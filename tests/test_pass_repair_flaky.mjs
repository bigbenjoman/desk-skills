// suite: pass phase: a red-base repair kept because the red check is flaky (its read, the PR note, needs-you's rows)
// layer: L2
// covers: desk/bin/pass/repair-flaky.mjs desk/bin/pass/repair-reads.mjs
// A real scratch repo with an origin; gh is stubbed through the pass context's shOut.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GREEN_FILE } from '../desk/bin/base-red.mjs';
import { attemptsDisagree, FLAKY_MARK, flakyKept, flakyMoving, flakyWords, holdsRed, withFlakyNote } from '../desk/bin/pass/repair-flaky.mjs';
import { noteFlakyPr, noteFlakyTicket, supersededRead } from '../desk/bin/pass/repair-reads.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-repair-flaky-');
const at = (h) => `2026-12-20T0${h}:00:00Z`;
const run = (cmd, args, h = 0) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: process.env.PATH, HOME: T, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com',
    GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com', GIT_AUTHOR_DATE: at(h), GIT_COMMITTER_DATE: at(h) } }).trim();

// A repo whose main went red at `red` (01:00), a repair admitted at 02:00 with `change` committed on its
// branch, and, with `landed`, a later commit on main from PR #77 changing that file. main reads green at 05:00.
let n = 0;
function repo({ change = 'tests/panel.txt', landed = null } = {}) {
  const dir = join(T, `r${++n}`), origin = join(dir, 'origin.git'), main = join(dir, 'main'), state = join(dir, 'state');
  mkdirSync(join(state, 'tickets'), { recursive: true });
  const git = (args, h) => run('git', ['-C', main, ...args], h);
  const commit = (file, text, msg, h) => { mkdirSync(join(main, 'tests'), { recursive: true }); writeFileSync(join(main, file), text); git(['add', '.'], h); git(['commit', '-qm', msg], h); };
  run('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  run('git', ['init', '-q', '-b', 'main', main]);
  git(['remote', 'add', 'origin', origin]);
  commit('tests/panel.txt', 'flaky\n', 'red commit (#70)', 1);
  const red = git(['rev-parse', 'HEAD']);
  git(['push', '-q', 'origin', 'main']);
  git(['checkout', '-qb', 'fix/base-red']);
  if (change) commit(change, 'waits\n', 'fix the flake', 3);
  git(['push', '-q', 'origin', 'fix/base-red']);
  git(['checkout', '-q', 'main']);
  if (landed) { commit(landed, 'another fix\n', 'fix the panel (#77)', 4); git(['push', '-q', 'origin', 'main']); }
  const tip = git(['rev-parse', 'HEAD']);
  const green = (sha) => writeFileSync(join(state, GREEN_FILE), j({ branch: 'main', at: at(5), sha }));
  green(tip);
  return { main, state, red, tip, green };
}
const RUN = 'https://github.com/acme/web/actions/runs/900';
const RERUN = { attempt: 2, headSha: null, url: RUN, attempts: { 1: [{ name: 'unit tests', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }], 2: [{ name: 'unit tests', conclusion: 'success' }] } };
// The pass context over repo `r`, whose gh answers `gh run view` with `view`: a run, or { fails: its words }.
function ctxFor(r, view) {
  const calls = [];
  const shOut = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    try {
      if (cmd === 'git') return { ok: true, out: run('git', args) };
      if (args[0] !== 'run') return { ok: true, out: '' };
      if (view.fails) return { ok: false, out: view.fails };
      const i = args.indexOf('--attempt');
      return { ok: true, out: j(i < 0 ? { attempt: view.attempt, headSha: view.headSha ?? r.red, url: view.url } : { jobs: view.attempts[args[i + 1]] }) };
    } catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() }; }
  };
  return { calls, shOut, mainGit: (args) => shOut('git', ['-C', r.main, ...args]), state: r.state, main: r.main, GH_REPO: 'acme/web', DEFAULT_BRANCH: 'main' };
}
const repair = (more = {}) => ({ key: 'base-red-main', state: 'done', added_at: at(2), branch: 'fix/base-red', result: { pr: 95 }, red_sig: ['unit tests||'], red_runs: ['900'], ...more });

{
  const r = repo();
  const read = supersededRead(ctxFor(r, RERUN), repair());
  const flaky = { base: 'main', check: 'unit tests', failed: 1, passed: 2, run: '900', url: RUN, sha: r.red };
  t('AC1 main green only on a rerun of the red commit: the repair is kept as flaky, with the attempts that disagree', j(read), j({ why: 'flaky', flaky }));
  t('AC3 the words name the check, the run and both attempts', flakyWords(flaky),
    `"unit tests" is a flaky check on main: attempt 1 (${RUN}/attempts/1) of run 900 failed and attempt 2 (${RUN}/attempts/2) passed, both at commit ${r.red.slice(0, 12)}`);
  const kept = ctxFor(r, RERUN);
  t('a repair kept already stays kept, and its run is not read again',
    `${supersededRead(kept, repair({ flaky })).why} ${kept.calls.some((c) => c.startsWith('gh run'))}`, 'flaky false');
  t('a run that cannot be read closes nothing', /^run 900 could not be read \(HTTP 502\)$/.test(supersededRead(ctxFor(r, { fails: 'HTTP 502' }), repair()).error ?? ''), true);
  t('a run GitHub no longer has shows no flake, so it closes as before', supersededRead(ctxFor(r, { fails: 'HTTP 404: Not Found' }), repair()).why, 'green');
  t('a run with one attempt shows no flake', supersededRead(ctxFor(r, { ...RERUN, attempt: 1 }), repair()).why, 'green');
}
{
  const r = repo({ landed: 'tests/panel.txt' });
  const read = supersededRead(ctxFor(r, { ...RERUN, attempt: 1 }), repair());
  t('AC2 a later commit whose PR is named closes the repair as superseded, naming the PR', `${read.why} #${read.by?.pr} ${read.mark === r.tip}`, 'green #77 true');
  t('AC2 it closes so where the red run passed on a rerun too', supersededRead(ctxFor(r, RERUN), repair()).by?.pr, 77);
  const flaky = supersededRead(ctxFor(repo(), RERUN), repair()).flaky;
  const kept = repair({ flaky: { ...flaky, sha: r.red } });
  const later = ctxFor(r, RERUN);
  const closed = supersededRead(later, kept);
  t('AC2 a repair kept as flaky already is closed by a later PR too, its run not read again', `${closed.why} #${closed.by?.pr} ${later.calls.some((c) => c.startsWith('gh run'))}`, 'green #77 false');
  r.green(r.red);
  t('one kept already stays kept while the green read is still of the red commit', supersededRead(ctxFor(r, RERUN), kept).why, 'flaky');
  t('AC1 where the green read is of the red commit itself, a later PR did not turn main green: kept', supersededRead(ctxFor(r, RERUN), repair()).why, 'flaky');
}
{
  const read = supersededRead(ctxFor(repo({ landed: 'tests/other.txt' }), RERUN), repair());
  t('a later commit that changed none of the repair\'s files names no PR, so a rerun that passed keeps it', read.why, 'flaky');
  const none = supersededRead(ctxFor(repo({ change: null }), RERUN), repair({ state: 'triaged', result: null }));
  t('a repair with no change of its own closes as before', none.why, 'green');
}

t('a check no attempt both failed and passed is not flaky; a cancelled one is no failure', j([
  attemptsDisagree(['a'], [{ n: 1, jobs: [{ name: 'a', conclusion: 'failure' }] }, { n: 2, jobs: [{ name: 'b', conclusion: 'success' }] }]),
  attemptsDisagree(['a'], [{ n: 1, jobs: [{ name: 'a', conclusion: 'cancelled' }] }, { n: 2, jobs: [{ name: 'a', conclusion: 'success' }] }]),
  attemptsDisagree(['a'], [{ n: 1, jobs: undefined }]),
]), '[null,null,null]');

// The PR's body and the ticket file.
const flaky = { base: 'main', check: 'unit tests', failed: 1, passed: 2, run: '900', url: RUN, sha: 'a'.repeat(40) };
{
  const pr = (body, perm = 'yes') => {
    const edits = [];
    const ctx = { E: { permission: () => perm, permissionKey: (k) => k }, GH_REPO: 'acme/web', prBody: () => ({ body, why: 'HTTP 502' }),
      shOut: (cmd, args, o) => { edits.push(`${args.slice(0, 3).join(' ')}|${o.input}`); return { ok: true, out: '' }; } };
    return { r: noteFlakyPr(ctx, { pr: '95', flaky }), edits };
  };
  const noted = pr('What it does.');
  t('AC3 the PR body says the check is flaky and names both attempts, above what it said',
    `${noted.r.ok} ${noted.edits[0] === `pr edit 95|${withFlakyNote('What it does.', flaky)}`} ${noted.edits[0].includes(flakyWords(flaky))} ${noted.edits[0].endsWith('\n\nWhat it does.')}`, 'true true true true');
  const again = pr(`${FLAKY_MARK}\nsaid`);
  t('a body that says so already is not edited', `${again.r.ok} ${again.edits.length}`, 'true 0');
  const opened = pr(`${FLAKY_MARK}\nsaid`, 'ask');
  t('a body that says so already needs no pr-edit', `${opened.r.ok} ${opened.edits.length}`, 'true 0');
  const denied = pr('x', 'ask');
  t('with §3 pr-edit not yes, nothing is edited and the row is named', `${denied.r.denied} ${denied.edits.length} ${denied.r.out}`, 'true 0 config §3 pr-edit is "ask"');
  const unread = pr(null);
  t('a body that cannot be read is not written over', `${unread.r.ok} ${unread.edits.length} ${unread.r.out}`, 'false 0 HTTP 502');
  mkdirSync(join(T, 'st', 'tickets'), { recursive: true });
  noteFlakyTicket({ state: join(T, 'st') }, { key: 'base-red-main', flaky });
  t('the repair\'s ticket file tells a later worker the same', readFileSync(join(T, 'st', 'tickets', 'base-red-main.md'), 'utf8').includes(flakyWords(flaky)), true);
}

// Which later red an open repair holds: `red` names each check with its failed jobs and test files.
{
  const red = (...checks) => ({ checks: checks.map(([name, files]) => ({ name, jobs: ['j'], files })) });
  const A = ['unit tests', ['panel.txt']], B = ['lint', ['x.txt']];
  const both = repair({ flaky, red_sig: ['lint|j|x.txt', 'unit tests|j|panel.txt'] });
  t('a kept repair holds its whole failure again, or its flaky check failing alone the same way', [holdsRed(both, red(A, B)), holdsRed(both, red(A))].join(), 'true,true');
  t('it holds back no repair of another check, of its flaky check with another, or of that check failing on another test',
    [holdsRed(both, red(B)), holdsRed(both, red(A, ['types', []])), holdsRed(both, red(['unit tests', ['other.txt']]))].join(), 'false,false,false');
  const noted = repair({ flaky, red_sig: ['lint|j|x.txt'], red_again: { checks: [{ name: 'unit tests', url: null }] } });
  t('where its flaky check comes from a later red noted on it, it holds that check however it fails', [holdsRed(noted, red(A)), holdsRed(noted, red(['types', []]))].join(), 'true,false');
  t('a repair not kept for a flake holds any red, as before', holdsRed(repair(), red(B)), true);
}

// needs-you's `moving` rows.
{
  const kept = repair({ flaky });
  const r = (...ts) => ({ slug: 'acme__web', q: { tickets: Object.fromEntries(ts.map((x) => [x.key, x])) } });
  const rows = (b, moving = [], listed = []) => flakyMoving(moving, [b], listed).map((m) => `${m.key} #${m.pr} ${m.text}`).join(' | ');
  t('AC3 a kept repair with an open PR is a moving row in the words', rows(r(kept)), `base-red-main #95 ${flakyWords(flaky)}`);
  const b = r(kept);
  t('one moving already gains the words on its own row', rows(b, [{ r: b, key: kept.key, pr: 95, text: '1 check passed' }]), `base-red-main #95 1 check passed; ${flakyWords(flaky)}`);
  t('one that needs the person, or is merged, closed, parked or not flaky, adds no row', [
    rows(b, [], [{ r: b, t: kept }]), rows(r({ ...kept, merged_at: at(6) })), rows(r({ ...kept, pr_status: { pr: 95, state: 'CLOSED' } })), rows(r({ ...kept, state: 'parked' })), rows(r(repair())),
  ].join(''), '');
  const none = { ...kept, result: { pr: null } };
  const said = (...ts) => ts.map((x) => flakyKept([r(x)], []).map((m) => `${m.pr} ${m.text === flakyWords(flaky)}`).join()).join('|');
  t('AC3 a kept repair with no PR says the words whether done, queued, running or parked',
    said(none, { ...none, state: 'triaged' }, { ...none, state: 'running' }, { ...none, state: 'parked' }), 'null true|null true|null true|null true');
  t('one parked with its PR open names it', said({ ...kept, state: 'parked' }), '95 true');
  t('one merged, done by another PR, done with its PR closed, or not flaky is not listed',
    said({ ...kept, merged_at: at(6) }, { ...none, done_by: { pr: 7 } }, { ...kept, pr_status: { pr: 95, state: 'CLOSED' } }, repair()), '|||');
  t('one an item or a moving row says already is not listed twice', flakyKept([b], [{ r: b, key: kept.key }]).length, 0);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
