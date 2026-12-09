// suite: graduation: a new behaviour setting on for 7 days on an early machine, with no serious issue naming it, gets a PR flipping its default on
// layer: L2
// covers: desk/bin/graduation.mjs desk/bin/behaviours.mjs desk/bin/behaviour-change.mjs
// The on-record on fixture readings, the check on fixture records and issues, the registry flip and its
// CHANGELOG line, the PR made with --dry-run on a scratch desk-skills checkout with an origin, and the
// CLI's record and check on a copy of desk/bin whose registry marks two rows new, with a fake gh.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { registryProblems, resolveBehaviour } from '../desk/bin/behaviours.mjs';
import { LABEL, addedEntries, behaviourCheck, rowsOf } from '../desk/bin/behaviour-change.mjs';
import * as G from '../desk/bin/graduation.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'BAD '} ${name}${g === w ? '' : `: got ${g}, want ${w}`}`);
};
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
delete process.env.DESK_AUTOPILOT_WORKER;
// The shipped registry with every row not new, then borrow-idle (a repo row) and job-tokens (a machine
// row) marked new.
const registry = readFileSync(join(BIN, 'behaviours.mjs'), 'utf8').replace(/isNew: true,/g, 'isNew: false,');
const marked = registry
  .replace("{ name: 'borrow-idle', where: 'repo', shipped: '2026-10-21', default: 'off', isNew: false,", "{ name: 'borrow-idle', where: 'repo', shipped: '2026-10-21', default: 'off', isNew: true,")
  .replace("{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: false,", "{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: true,");
t('the fixture registry marks two rows new', (marked.match(/isNew: true,/g) ?? []).length, 2);
const ROWS = await rowsOf(marked);

// ---- the on-record
const early = { channel: 'early', host: 'box' };
let rec = G.observe({ settings: {} }, { 'job-tokens': 'on', 'borrow-idle': 'off' }, { ...early, day: '2026-12-01' });
t('early: a setting read on is recorded from today; one off is not', rec, { host: 'box', settings: { 'job-tokens': { since: '2026-12-01', last: '2026-12-01' } } });
rec = G.observe(rec, { 'job-tokens': 'on', 'borrow-idle': 'on' }, { ...early, day: '2026-12-05' });
t('a later reading keeps the first day and moves the last', rec.settings, { 'job-tokens': { since: '2026-12-01', last: '2026-12-05' }, 'borrow-idle': { since: '2026-12-05', last: '2026-12-05' } });
t('a setting read off loses its entry', Object.keys(G.observe(rec, { 'job-tokens': 'off', 'borrow-idle': 'on' }, { ...early, day: '2026-12-06' }).settings), ['borrow-idle']);
t('a machine off the early channel keeps nothing', G.observe(rec, { 'job-tokens': 'on' }, { channel: 'stable', host: 'box', day: '2026-12-06' }).settings, {});
t('days between two days', [G.daysBetween('2026-11-28', '2026-12-05'), G.daysBetween('2026-12-05', '2026-12-05')], [7, 0]);

// ---- serious issues naming a setting
const issues = [
  { number: 1, body: 'job-tokens leaked a token', labels: [{ name: 'serious' }] },
  { number: 2, body: 'borrow-idle shows wrong', labels: [{ name: 'display' }] },
  { number: 3, body: 'see job-tokens-extra', labels: [{ name: 'serious' }] },
  { number: 4, body: 'Stall with `borrow-idle` on', labels: [{ name: 'serious' }, { name: 'bug' }] },
];
t('a serious issue whose body contains the setting counts, inside a longer word too', G.seriousNaming(issues, 'job-tokens').map((i) => i.number), [1, 3]);
t('a display issue does not', G.seriousNaming(issues.slice(1, 2), 'borrow-idle').length, 0);
t('a name in backticks counts', G.seriousNaming(issues, 'borrow-idle').map((i) => i.number), [4]);

// ---- AC2 the check on fixture data
const DAY = '2026-12-08';
const record = (settings) => ({ host: 'box', settings });
let g = G.graduation(record({ 'job-tokens': { since: '2026-12-01', last: DAY } }), [], { day: DAY, rows: ROWS });
t('on 7 days and on today, with no serious issue: due', g.due.map(({ row, ...d }) => d), [{ name: 'job-tokens', since: '2026-12-01', days: 7 }]);
g = G.graduation(record({ 'job-tokens': { since: '2026-12-02', last: DAY } }), [], { day: DAY, rows: ROWS });
t('on 6 days: held, saying how long', [g.due.length, g.held], [0, [{ name: 'job-tokens', why: 'on for 6 of 7 days, since 2026-12-02' }]]);
g = G.graduation(record({ 'job-tokens': { since: '2026-11-01', last: '2026-12-07' } }), [], { day: DAY, rows: ROWS });
t('not read on today: held', g.held[0].why, 'not read on today (last on 2026-12-07)');
g = G.graduation(record({ 'job-tokens': { since: '2026-11-01', last: DAY }, 'borrow-idle': { since: '2026-11-01', last: DAY } }), issues.slice(0, 3), { day: DAY, rows: ROWS });
t('a serious issue naming it holds it, the other is due', [g.due.map((d) => d.name), g.held], [['borrow-idle'], [{ name: 'job-tokens', why: 'serious issues #1, #3 name it' }]]);
g = G.graduation(record({ 'job-tokens': { since: '2026-11-01', last: DAY }, 'borrow-idle': { since: '2026-11-01', last: DAY } }), issues, { day: DAY, rows: ROWS });
t('each held one names its own serious issue', [g.due.length, g.held.map((h) => h.why).sort()], [0, ['serious issue #4 names it', 'serious issues #1, #3 name it']]);
t('a setting that is not new is never due', G.graduation(record({ 'person-use': { since: '2026-11-01', last: DAY } }), [], { day: DAY, rows: ROWS }), { due: [], held: [] });

// ---- the flip and its CHANGELOG line
const flipped = G.flipRegistry(marked, 'job-tokens');
const after = await rowsOf(flipped);
const row = after.find((r) => r.name === 'job-tokens');
t('the flip reads default on and no longer new, and the registry still reads', [row.default, row.isNew, registryProblems(after)], ['on', false, []]);
t('the flip changes that row alone', after.filter((r, i) => JSON.stringify(r) !== JSON.stringify(ROWS[i])).map((r) => r.name), ['job-tokens']);
let threw = null;
try { G.flipRegistry(registry, 'job-tokens'); } catch (e) { threw = e.message; }
t('a row that is not new is not flipped', threw, 'job-tokens is not a new setting that ships off in desk/bin/behaviours.mjs');
// Stable machines that pinned the old value keep it; one that left it unset reads the new default.
t('after the flip a machine that set it off keeps off; unset reads on', [resolveBehaviour(row, { set: 'off', from: 'machine' }).value, resolveBehaviour(row, {}).value], ['off', 'on']);
const line = G.changelogLine(row, DAY);
t('the CHANGELOG line names the day and the setting', line.startsWith(`- ${DAY} \`job-tokens\`: now on by default, after 7 days on an early machine; `), true);
t('it goes above the newest entry', G.addChangelog('# Changelog\n\nOne line each.\n\n- 2026-11-30 first\n', line), `# Changelog\n\nOne line each.\n\n${line}\n- 2026-11-30 first\n`);
t('and is an entry the behaviour-change check counts', addedEntries('# Changelog\n\n- 2026-11-30 first\n', G.addChangelog('# Changelog\n\n- 2026-11-30 first\n', line)), [line]);

// ---- AC2 the PR, made with --dry-run on a scratch checkout of desk-skills with an origin
const T = scratch('desk-graduation-');
const gitEnv = { ...process.env, HOME: T, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const origin = join(T, 'origin.git'), root = join(T, 'desk-skills');
git(T, 'init', '-q', '--bare', '-b', 'main', origin);
git(T, 'clone', '-q', origin, root);
git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
mkdirSync(join(root, 'desk', 'bin'), { recursive: true });
writeFileSync(join(root, 'desk', 'bin', 'behaviours.mjs'), marked);
writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n- 2026-11-30 first\n');
git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'base'); git(root, 'push', '-q', '-u', 'origin', 'main');
const due = record({ 'job-tokens': { since: '2026-12-01', last: DAY } });
Object.assign(process.env, { HOME: T, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
let o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('open --dry-run commits the flip on its branch and pushes nothing', [o.code, o.lines[0], o.lines[1]], [0, 'committed feat(behaviours): job-tokens on by default on feat/graduate-job-tokens', 'not pushed (--dry-run). The PR body would be:']);
t('the body names the evidence: the days on, the machine, and no serious issue', [o.lines.join('\n').includes('On since 2026-12-01 (7 days, 7 needed) on box, an early-channel machine'), o.lines.join('\n').includes('No issue labelled `serious` in acme/desk-skills, open or closed, names `job-tokens`')], [true, true]);
t('the checkout is left clean, on main, with no worktree left', [git(root, 'status', '--porcelain'), git(root, 'branch', '--show-current').trim(), git(root, 'worktree', 'list').trim().split('\n').length], ['', 'main', 1]);
t('origin has no new branch', git(root, 'ls-remote', '--heads', 'origin', 'feat/graduate-job-tokens').trim(), '');
const headReg = git(root, 'show', 'feat/graduate-job-tokens:desk/bin/behaviours.mjs');
const headLog = git(root, 'show', 'feat/graduate-job-tokens:CHANGELOG.md');
const verdict = behaviourCheck({ before: ROWS, after: await rowsOf(headReg), labels: [LABEL], entries: addedEntries('# Changelog\n\n- 2026-11-30 first\n', headLog), problems: registryProblems(await rowsOf(headReg)) });
t('with the behaviour-change label the branch passes the behaviour-change check', [verdict.ok, verdict.lines[0]], [true, 'behaviour settings in desk/bin/behaviours.mjs: job-tokens changed']);
t('its commit changes the registry and CHANGELOG.md alone', git(root, 'show', '--name-only', '--format=', 'feat/graduate-job-tokens').trim().split('\n'), ['CHANGELOG.md', 'desk/bin/behaviours.mjs']);
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('a second open makes again a branch left only here', [o.code, o.lines[0], o.lines[1]], [0, 'feat/graduate-job-tokens was only here, left by an earlier open: made again', 'committed feat(behaviours): job-tokens on by default on feat/graduate-job-tokens']);
t('and leaves one branch with one commit on main', git(root, 'rev-list', '--count', 'main..feat/graduate-job-tokens').trim(), '1');
// A branch here holding a commit the open did not make is someone's work: kept, and nothing made.
git(root, 'checkout', '-q', 'feat/graduate-job-tokens');
writeFileSync(join(root, 'notes.txt'), 'mine');
git(root, 'add', 'notes.txt'); git(root, 'commit', '-q', '-m', 'my own work');
git(root, 'checkout', '-q', 'main');
const mine = git(root, 'rev-parse', 'feat/graduate-job-tokens').trim();
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('a branch here with commits the open did not make is kept, and nothing made', [o.code, o.lines[0], git(root, 'rev-parse', 'feat/graduate-job-tokens').trim() === mine],
  [1, 'feat/graduate-job-tokens is here with commits the open did not make: push it, or delete it yourself if it is not wanted. Nothing made.', true]);
git(root, 'branch', '-q', '-f', 'feat/graduate-job-tokens', 'feat/graduate-job-tokens~1');
// The open's own flip from another day is still its leftover: made again.
const amend = (path, edit) => {
  git(root, 'checkout', '-q', 'feat/graduate-job-tokens');
  writeFileSync(join(root, path), edit(readFileSync(join(root, path), 'utf8')));
  git(root, 'commit', '-q', '-a', '--amend', '--no-edit');
  git(root, 'checkout', '-q', 'main');
  return git(root, 'rev-parse', 'feat/graduate-job-tokens').trim();
};
amend('CHANGELOG.md', (s) => s.replace(`- ${DAY} \`job-tokens\``, '- 2026-12-02 `job-tokens`'));
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('a flip left by an open on another day is made again', [o.code, o.lines[0]], [0, 'feat/graduate-job-tokens was only here, left by an earlier open: made again']);
// A hand edit to that one commit, same subject and same two files, is someone's work: kept.
const good = git(root, 'rev-parse', 'feat/graduate-job-tokens').trim();
for (const [what, path, edit] of [
  ['the registry', 'desk/bin/behaviours.mjs', (s) => `${s}// my note\n`],
  ['the CHANGELOG line', 'CHANGELOG.md', (s) => s.replace('A machine or repo that sets it off keeps it off.', 'Mine.')],
  ['another CHANGELOG line', 'CHANGELOG.md', (s) => s.replace('- 2026-11-30 first', '- 2026-11-30 first, edited')],
]) {
  const edited = amend(path, edit);
  o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
  t(`a flip commit with ${what} edited by hand is kept, and nothing made`, [o.code, o.lines[0], git(root, 'rev-parse', 'feat/graduate-job-tokens').trim() === edited],
    [1, 'feat/graduate-job-tokens is here with commits the open did not make: push it, or delete it yourself if it is not wanted. Nothing made.', true]);
  git(root, 'branch', '-q', '-f', 'feat/graduate-job-tokens', good);
}
// A commit that fails leaves no branch: a pre-commit hook that refuses it, in a checkout of its own.
const hooked = join(T, 'hooked');
git(T, 'clone', '-q', origin, hooked);
mkdirSync(join(T, 'hooks'));
writeFileSync(join(T, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
git(hooked, 'config', 'core.hooksPath', join(T, 'hooks'));
threw = null;
try { await G.openFlip('job-tokens', { root: hooked, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] }); } catch (e) { threw = !!e; }
t('a commit that fails throws, and leaves no branch and no worktree', [threw, git(hooked, 'branch', '--list', 'feat/graduate-job-tokens').trim(), git(hooked, 'worktree', 'list').trim().split('\n').length], [true, '', 1]);
// A branch on origin: its PR, when there is one, stops the open; with none, the PR is opened from it.
git(root, 'push', '-q', 'origin', 'feat/graduate-job-tokens');
const fakeGh = (prs) => { const p = join(T, `gh-${Math.random().toString(36).slice(2)}`); writeFileSync(p, `#!/bin/sh\n[ "$2" = list ] && { echo '${JSON.stringify(prs)}'; exit 0; }\n[ "$2" = create ] && { echo https://github.com/acme/desk-skills/pull/9; exit 0; }\nexit 1\n`, { mode: 0o755 }); return p; };
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', day: DAY, record: due, issues: [], gh: fakeGh([]) });
t('a branch on origin with no PR gets its PR opened from it', [o.code, o.lines], [0, ['feat/graduate-job-tokens is on origin with no PR, so its PR is opened from it', 'opened https://github.com/acme/desk-skills/pull/9']]);
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', day: DAY, record: due, issues: [], gh: fakeGh([{ url: 'https://github.com/acme/desk-skills/pull/9' }]) });
t('a branch whose PR exists makes nothing, naming the PR', [o.code, o.lines[0]], [1, 'feat/graduate-job-tokens already has a PR, https://github.com/acme/desk-skills/pull/9: that is the one to merge. Nothing made.']);
o = await G.openFlip('borrow-idle', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('a setting that is not due makes nothing', [o.code, o.lines[0]], [1, 'borrow-idle is not due on origin/main: graduation.mjs check lists what is. Nothing made.']);
writeFileSync(join(root, 'stray.txt'), 'x');
o = await G.openFlip('job-tokens', { root, repo: 'acme/desk-skills', dryRun: true, day: DAY, record: due, issues: [] });
t('a checkout with uncommitted changes makes nothing', o.code, 1);

// ---- the CLI's record and check, on a copy of desk/bin with the fixture registry, with a fake gh
const bin = join(T, 'bin'), path = join(T, 'path');
mkdirSync(bin); mkdirSync(path);
for (const f of readdirSync(BIN)) if (f !== 'behaviours.mjs') symlinkSync(join(BIN, f), join(bin, f));
writeFileSync(join(bin, 'behaviours.mjs'), marked);
writeFileSync(join(path, 'gh'), `#!/bin/sh\n[ -f "${T}/gh-down" ] && { echo 'gh: not signed in' >&2; exit 1; }\ncat "${T}/issues.json"\n`, { mode: 0o755 });
writeFileSync(join(T, 'issues.json'), JSON.stringify(issues.slice(0, 2)));
const machine = (rows) => { const p = join(T, `m${Math.random().toString(36).slice(2)}.md`); writeFileSync(p, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${rows}\n`); return p; };
const deskHome = join(T, 'deskhome');
const run = (args, m) => {
  const r = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(bin, 'graduation.mjs'), ...args],
    { encoding: 'utf8', cwd: T, env: { ...process.env, HOME: T, DESK_HOME: deskHome, DESK_MACHINE: m, DESK_CONFIG: join(T, 'none.md'), PATH: `${path}:${process.env.PATH}` } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const today = (await import('../desk/bin/machine.mjs')).localDay();
const earlyM = machine('| `release-channel` | `early` | x |\n| `job-tokens` | `off` | x |');
t('record on an early machine: the new setting the machine leaves unset reads on and is recorded', [run(['record'], earlyM).out, JSON.parse(readFileSync(join(deskHome, 'behaviour-on.json'), 'utf8')).settings],
  ['1 new setting on here: borrow-idle', { 'borrow-idle': { since: today, last: today } }]);
t('record on a stable machine records nothing', [run(['record'], machine('')).out, JSON.parse(readFileSync(join(deskHome, 'behaviour-on.json'), 'utf8')).settings],
  ['this computer is not on the early channel, so it records nothing for graduation', {}]);
const eightAgo = new Date(Date.now() - 8 * 86400000);
const longAgo = `${eightAgo.getFullYear()}-${String(eightAgo.getMonth() + 1).padStart(2, '0')}-${String(eightAgo.getDate()).padStart(2, '0')}`;
writeFileSync(join(deskHome, 'behaviour-on.json'), JSON.stringify({ host: 'box', settings: { 'borrow-idle': { since: longAgo, last: longAgo } } }));
const both = machine('| `release-channel` | `early` | x |');
const c = run(['check', '--repo', 'acme/desk-skills'], both);
t('check: on 8 days, read on again today, no serious issue: GRADUATE; on today alone: HELD', [c.code, c.out.split('\n').map((l) => l.replace(/ on \S+; no serious/, ' on <host>; no serious'))],
  [0, [`GRADUATE  borrow-idle  on since ${longAgo} (8 days) on <host>; no serious issue names it`, `HELD      job-tokens  serious issue #1 names it`]]);
const j = JSON.parse(run(['check', '--repo', 'acme/desk-skills', '--json'], both).out);
t('check --json gives the same', [j.channel, j.due.map((d) => d.name), j.held.map((h) => h.name)], ['early', ['borrow-idle'], ['job-tokens']]);
writeFileSync(join(T, 'gh-down'), '');
const down = run(['check', '--repo', 'acme/desk-skills'], both);
t('check: issues that cannot be read list nothing as due, exit 3', [down.code, down.out, down.err], [3, '', 'the serious issues of acme/desk-skills could not be read (gh: not signed in), so nothing is listed as due']);
t('a bad use exits 2', run(['check'], both).code, 2);

// ---- DS-1463 AC3-AC5 the daily run, end to end: a fixture registry with one new row (job-tokens), eight
// days on an early computer with no serious issue, through `graduation.mjs daily` as the supervisor runs
// it, against a scratch desk-skills checkout with an origin and a fake gh that records each PR it opens.
const one = registry.replace("{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: false,", "{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: true,");
t('DS-1463 AC5 the fixture registry has one new row', (await rowsOf(one)).filter((r) => r.isNew).map((r) => r.name), ['job-tokens']);
const e2e = (serious) => {
  const E2 = join(T, `e2e-${serious ? 'serious' : 'clean'}`);
  const ebin = join(E2, 'bin'), epath = join(E2, 'path'), eorigin = join(E2, 'origin.git'), eroot = join(E2, 'desk-skills');
  mkdirSync(ebin, { recursive: true }); mkdirSync(epath);
  for (const f of readdirSync(BIN)) if (f !== 'behaviours.mjs') symlinkSync(join(BIN, f), join(ebin, f));
  writeFileSync(join(ebin, 'behaviours.mjs'), one);
  git(E2, 'init', '-q', '--bare', '-b', 'main', eorigin);
  git(E2, 'clone', '-q', eorigin, eroot);
  git(eroot, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  mkdirSync(join(eroot, 'desk', 'bin'), { recursive: true });
  writeFileSync(join(eroot, 'desk', 'bin', 'behaviours.mjs'), one);
  writeFileSync(join(eroot, 'CHANGELOG.md'), '# Changelog\n\n- 2026-11-30 first\n');
  git(eroot, 'add', '-A'); git(eroot, 'commit', '-q', '-m', 'base'); git(eroot, 'push', '-q', '-u', 'origin', 'main');
  writeFileSync(join(E2, 'issues.json'), JSON.stringify(serious ? [{ number: 7, body: 'a stall with job-tokens on', labels: [{ name: 'serious' }] }] : []));
  // gh: issue list reads the fixture; pr list finds none; pr create records its arguments and gives a URL.
  writeFileSync(join(epath, 'gh'), `#!/bin/sh\ncase "$1 $2" in\n'issue list') cat "${E2}/issues.json" ;;\n'pr list') echo '[]' ;;\n'pr create') printf '%s\\n' "$@" > "${E2}/pr-create"; echo https://github.com/acme/desk-skills/pull/42 ;;\n*) exit 1 ;;\nesac\n`, { mode: 0o755 });
  const m = join(E2, 'machine.md');
  writeFileSync(m, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `release-channel` | `early` | x |\n');
  const out = [];
  for (let i = 0; i < 8; i += 1) {
    const day = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    const r = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(ebin, 'graduation.mjs'), 'daily', '--json', '--root', eroot, '--repo', 'acme/desk-skills', '--day', day],
      { encoding: 'utf8', cwd: E2, env: { ...process.env, HOME: E2, DESK_HOME: join(E2, 'deskhome'), DESK_MACHINE: m, DESK_CONFIG: join(E2, 'none.md'), PATH: `${epath}:${process.env.PATH}` } });
    out.push({ day, code: r.status, res: JSON.parse(r.stdout.trim() || 'null'), err: r.stderr.trim() });
  }
  const again = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(ebin, 'graduation.mjs'), 'daily', '--json', '--root', eroot, '--repo', 'acme/desk-skills', '--day', out.at(-1).day],
    { encoding: 'utf8', cwd: E2, env: { ...process.env, HOME: E2, DESK_HOME: join(E2, 'deskhome'), DESK_MACHINE: m, DESK_CONFIG: join(E2, 'none.md'), PATH: `${epath}:${process.env.PATH}` } });
  let created = null;
  try { created = readFileSync(join(E2, 'pr-create'), 'utf8').split('\n'); } catch { /* none opened */ }
  return { out, again: JSON.parse(again.stdout.trim()), created, eroot };
};
const clean = e2e(false);
t('DS-1463 AC3 each day records the new setting, with no person running /desk-update', clean.out.map((o) => [o.code, o.res.ran, o.res.lines[0]]),
  clean.out.map(() => [0, true, '1 new setting on here: job-tokens']));
t('DS-1463 AC3 days one to seven hold it, counting up', clean.out.slice(0, 7).map((o) => o.res.lines[1]), [0, 1, 2, 3, 4, 5, 6].map((n) => `HELD job-tokens: on for ${n} of 7 days, since 2026-12-01`));
t('DS-1463 AC5 no PR is opened before the eighth day', clean.out.slice(0, 7).every((o) => o.res.opened.length === 0), true);
t('DS-1463 AC4 on the eighth day the flip PR is opened', clean.out[7].res.opened, [{ name: 'job-tokens', url: 'https://github.com/acme/desk-skills/pull/42', since: '2026-12-01', days: 7 }]);
const flag = (args, f) => args[args.indexOf(f) + 1];
t('DS-1463 AC4 labelled behaviour-change, from its own branch into main', clean.created && [flag(clean.created, '--label'), flag(clean.created, '--head'), flag(clean.created, '--base'), flag(clean.created, '--title')],
  [LABEL, 'feat/graduate-job-tokens', 'main', 'feat(behaviours): job-tokens on by default']);
const body = clean.created ? clean.created.slice(clean.created.indexOf('--body') + 1).join('\n') : '';
t('DS-1463 AC4 its body carries desk-pr\'s fence, so the merge driver merges it like any other desk PR', [body.startsWith('<!-- desk-pr: body -->\n'), body.trimEnd().endsWith('<!-- desk-pr: end -->')], [true, true]);
const pushed = git(clean.eroot, 'show', 'origin/feat/graduate-job-tokens:CHANGELOG.md');
t('DS-1463 AC4 the pushed branch carries its CHANGELOG line and the flipped row', [pushed.includes('- 2026-12-08 `job-tokens`: now on by default'), (await rowsOf(git(clean.eroot, 'show', 'origin/feat/graduate-job-tokens:desk/bin/behaviours.mjs'))).find((r) => r.name === 'job-tokens').default],
  [true, 'on']);
t('DS-1463 AC3 a second run the same day does nothing', [clean.again.ran, clean.again.lines], [false, ['graduation already ran here on 2026-12-08']]);
const held = e2e(true);
t('DS-1463 AC5 with a serious issue naming the row, no flip PR is opened on the eighth day', [held.out[7].res.opened, held.out[7].res.lines[1], held.created], [[], 'HELD job-tokens: serious issue #7 names it', null]);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
