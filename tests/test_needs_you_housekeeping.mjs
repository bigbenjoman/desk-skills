// suite: needs-you housekeeping: the PRs desk opened for its own housekeeping, in every repo, as one item with one approval
// layer: L2
// covers: desk/bin/needs-you-ticketless.mjs desk/bin/housekeeping.mjs desk/bin/pass/housekeeping-checks.mjs
// Three scratch repos whose queues record the PRs as a pass does, and a scratch desk checkout, under a
// throwaway HOME. The answers go through needs-you.mjs record; no pass, merge driver or GitHub is reached.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

const T = scratch('needs-you-housekeeping-');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin', PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CLAUDE_CONFIG_DIR$|CODEX_HOME$)/.test(k)) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.DESK_LOCK_DIR, join(env.HOME, '.claude'), env.DESK_HOME]) mkdirSync(d, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

const NY = await import('../desk/bin/needs-you.mjs');
const { loadRepos } = await import('../desk/bin/desk-q.mjs');
const { homeNeeds, shownRepos } = await import('../desk/bin/desk-q-model.mjs');
const { approve, carry, covers, readApprovals } = await import('../desk/bin/housekeeping.mjs');

// One repo's config and queue: its open PRs no ticket owns, as a pass records them, and what merging needs.
// A `quiet` one is run by a session that stopped, with no ticket left.
const stateOf = (name) => join(env.HOME, '.desk-autopilot', `acme__${name}`);
const PORTS = { alpha: 7611, beta: 7612, gamma: 7613 };
function world(name, prs, { merge = 'tap', prod = 'no', quiet = false } = {}) {
  const slug = `acme__${name}`, root = join(T, 'repos', name), queue = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  for (const d of [root, dirname(queue), join(env.DESK_CONFIG_ROOT, 'repos', slug), join(stateOf(name), 'orchestrators')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n`
    + `## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`autopilot-merge\` | Merge | \`ask\` | \`yes\` |\n| \`pr-merge-green\` | Merge | \`ask\` | \`yes\` |\n| \`standing-merge\` | Merge | \`ask\` | \`${merge}\` |\n\n`
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${PORTS[name]}\` |\n| Batches run by | \`supervisor\` | \`${quiet ? 'session' : 'supervisor'}\` |\n\n`
    + `## 4. Repo\n\n| Field | Value |\n|---|---|\n| Main deploys production | \`${prod}\` |\n`);
  writeFileSync(queue, JSON.stringify({ version: 1, batch: `${name}-batch`, concurrency: 1, supervised: !quiet, ticketless_prs: prs, tickets: quiet ? {} : { 'H-1': { key: 'H-1', state: 'triaged', lane: 'A', added_at: minsAgo(600) } } }));
  writeFileSync(join(stateOf(name), 'orchestrators', 'q.json'), JSON.stringify({ queue, batch: `${name}-batch`, pid: 1, at: minsAgo(quiet ? 6000 : 1) }));
}
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40));
const green = { state: 'green', why: [] }, red = { state: 'red', why: ['"tests" failure'] };
const design = (pr, head, checks) => ({ pr, title: 'chore(design): move them', branch: 'desk-design-migrate/main', since: minsAgo(120), fence: false, head, checks });
const scripts = { pr: 12, title: 'chore: desk scripts', branch: 'chore/desk-templates-2026-01-01', since: minsAgo(60), head: B, checks: red };
const queued = design(21, C, { state: 'waiting', why: ['required check "tests" is queued'] });
const all = (word = null) => NY.collect({ word, reads: null });
const list = (word) => all(word).items.filter((i) => i.kind === 'housekeeping');
const say = (i, action) => NY.record({ word: i.r.word, ticket: i.t.key, action });

// The desk checkout this computer's desk was installed from: its second commit is the first to read design refs.
const src = join(T, 'desk-src'), reader = join(src, 'desk', 'bin', 'desk-design.mjs');
const git = (...a) => spawnSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).stdout.trim();
mkdirSync(dirname(reader), { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', src]);
const commit = (text) => { writeFileSync(reader, text); git('add', '-A'); git('commit', '-q', '-m', text); return git('rev-parse', 'HEAD'); };
const older = commit('no refs'), first = commit('reads refs/desk/designs/');
// Stamped apart, so this process's cached read of the file sees each write.
const installed = (sha) => writeFileSync(join(env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: sha, from: src, at: `x${' '.repeat(sha === older ? 1 : 2)}` }));

world('alpha', [design(11, A, green), scripts]);
world('beta', [queued]);
world('gamma', null);
installed(first);
writeFileSync(join(stateOf('alpha'), 'templates.json'), JSON.stringify({ at: minsAgo(5), ref: 'origin/main', files: [{ path: '.githooks/pre-push', status: 'BEHIND', base: 'x', since: minsAgo(5) }] }));

const [one, ...more] = list();
t('AC1 housekeeping PRs in two repos are one item, and none is an item of its own', `${!!one} ${more.length} ${all().items.filter((i) => i.kind === 'ticketless').length}`, 'true 0 0');
t('AC1 it counts them by repo and says which are green, which are red and why', [
  '3 pull requests desk opened for its own housekeeping in 2 repos (1 green, 1 red, 1 waiting on checks)',
  'acme/alpha, 2: #11 (moves design folders to design refs) at aaaaaaaaa, green; #12 (updates the repo\'s desk scripts) at bbbbbbbbb, red: "tests" failure',
  'acme/beta, 1: #21 (moves design folders to design refs) at ccccccccc, waiting on its checks: required check "tests" is queued'].filter((x) => !one?.need.includes(x)).join(' | '), '');
t('AC2 at tap it names standing-merge as why the person is asked', one?.need.includes('You are asked because config §3 standing-merge is "tap" in acme/alpha and acme/beta'), true);
t('AC3 it names the release, that this computer has it, and asks the person to confirm the others',
  one?.need.includes(`Each design-folder one needs desk release ${git('rev-parse', '--short', first)} or later`) && /This computer has it\. Confirm the other computers have it before you approve/.test(one.need), true);
t('AC7 with a PR open for them, the item asking for the desk scripts\' update is not listed', all('alpha').items.filter((i) => i.kind === 'templates').length, 0);
t('a list for either repo shows the item whole, and one for another repo does not', `${list('alpha')[0]?.need === one?.need} ${list('beta')[0]?.need === one?.need} ${list('gamma').length}`, 'true true 0');
{
  const repos = loadRepos(), count = homeNeeds(repos, Date.now());
  t('desk-q counts it once, in the row it is listed in', `${JSON.stringify(NY.housekeepingCount(repos))} ${count(one.r).shown - NY.needsCount(one.r).shown}`, `${JSON.stringify({ slug: one.r.slug, shown: 1, putOff: 0 })} 1`);
}

installed(older);
t('AC3 it says when this computer does not have the release, and approving then leaves the design-folder ones out',
  `${/This computer does not have it, so run \/desk-update here first/.test(list()[0].need)} ${list()[0].approves.map((a) => a.pr).join()}`, 'true 12');
installed(first);

const said = say(one, 'approve');
const kept = (name) => JSON.stringify(Object.entries(readApprovals(stateOf(name))).map(([pr, a]) => [pr, a.head, a.target]));
t('AC4 approving records each PR in its own repo at the head and target shown', `${said.ok} ${kept('alpha')} ${kept('beta')}`, `true ${JSON.stringify([['11', A, 'main'], ['12', B, 'main']])} ${JSON.stringify([['21', C, 'main']])}`);
t('AC4 and wakes each repo\'s merge driver', ['alpha', 'beta'].every((n) => existsSync(join(stateOf(n), 'merge-driver', 'wake'))), true);
const [after] = list();
t('AC6 the item stays with the red one alone, its check named, and offers no second approval',
  `${/^1 pull request .*#12 .* red: "tests" failure; approved, and merged once green at that commit/.test(after?.need ?? '')} ${/#11|#21/.test(after?.need ?? '')} ${after?.actions.map(([a]) => a).join()}`, 'true false done,not-now');
t('AC4 the approved ones are shown as moving without the person', all().moving.filter((m) => /which you approved at/.test(m.text)).map((m) => m.pr).sort().join(), '11,21');
t('an answer naming the item as it was before finds none', say(one, 'approve').ok, false);

world('alpha', [design(11, D, green), { ...scripts, checks: green }]);
t('AC5 a PR whose head moved after the approval is asked again at its new head, and the rest are not',
  `${list()[0]?.approves.map((a) => `${a.pr} ${a.head === D}`).join()} ${/#12|#21/.test(list()[0]?.need ?? '')}`, '11 true false');
t('the item can be put off, and desk-q counts it so', `${say(list()[0], 'not-now').ok} ${list().length} ${NY.housekeepingCount(loadRepos())?.putOff}`, 'true 0 1');

world('alpha', [{ ...design(11, A, green), waiting_on: ['mousedown'] }, design(13, C, green)]);
t('approving one leaves the approval of another that waits on its reviewer', `${say(list('alpha')[0], 'approve').ok} ${['11', '13'].every((n) => n in readApprovals(stateOf('alpha')))}`, 'true true');
world('alpha', [design(11, D, green)], { prod: 'yes' });
t('where merging deploys production the item says that PR is merged by hand, and approving does not cover it',
  `${/#11 .*; merge this one yourself: merging it into main deploys production \(§4 Main deploys production is yes\)/.test(list('alpha')[0]?.need ?? '')} ${list('alpha')[0]?.approves.length}`, 'true 0');
const guardedMerge = (pr) => `node ~/.claude/desk/bin/gate.mjs may-arm ${pr} --merge --repo acme/alpha && gh pr merge ${pr} --repo acme/alpha --match-head-commit <sha>`;
t('and gives the merge that refuses until Codex has read its head', list('alpha')[0]?.need.includes(`(§4 Main deploys production is yes); pinned to its head (${guardedMerge(11)})`), true);
t('AC3 and still names the release and asks the person to confirm the other computers', /needs desk release \w+ or later .*This computer has it\. Confirm the other computers have it before you approve or merge one/.test(list('alpha')[0]?.need ?? ''), true);
world('alpha', [{ ...design(11, D, green), hold: { at: 'x', why: 'a person checks it (scripts/**)' } }]);
t('one under a merge hold is listed as the person\'s to merge before any approval, and approving does not cover it',
  `${/#11 .*; merge this one yourself: it is under §4 Merge holds \(a person checks it \(scripts\/\*\*\)\)/.test(list('alpha')[0]?.need ?? '')} ${list('alpha')[0]?.approves.length}`, 'true 0');
world('alpha', [{ ...design(11, C, green), hold: { at: 'x', why: null } }]);
t('one the holds were read for and leave to desk is not', list('alpha')[0]?.approves.length, 1);
world('alpha', [design(11, D, green)], { merge: 'ask' });
t('nor where §3 lets desk merge nothing', `${/merge this one yourself: config §3 standing-merge is "ask", so desk merges nothing there/.test(list('alpha')[0]?.need ?? '')} ${list('alpha')[0]?.approves.length}`, 'true 0');
world('alpha', [design(11, B, green)], { merge: 'yes' });
t('under §3\'s own grant it is still asked, as nobody has reviewed it', `${list('alpha')[0]?.need.includes('You are asked because no one has reviewed them in acme/alpha')} ${list('alpha')[0]?.approves.length}`, 'true 1');
world('alpha', [{ ...design(11, D, green), waiting_on: ['mousedown'] }]);
t('one waiting on its requested reviewer is theirs, as any other is', `${list('alpha').length} ${all('alpha').waiting.map((w) => w.t.key).join()}`, '0 ticketless:11');
{
  // GitHub's answer for a PR whose reviewer has reviewed it since the last pass, at a head not put off above.
  world('alpha', [{ ...design(11, C, green), waiting_on: ['mousedown'] }]);
  const waits = { pr: () => ({ v: { state: 'OPEN', reviewRequests: [], reviews: [] } }) };
  const fresh = NY.collect({ word: 'alpha', reads: null, waits });
  const item = fresh.items.find((i) => i.kind === 'housekeeping');
  t('one whose reviewer has just answered is back in the item before the next pass', `${item?.approves.map((a) => a.pr).join()} ${fresh.waiting.length}`, '11 0');
  t('and an answer naming that item finds it', NY.record({ word: 'alpha', ticket: item.t.key, action: 'not-now', reads: { ...NY.READS, ...waits } }).ok, true);
}
world('alpha', [{ pr: 14, title: 'fix: x', branch: 'fix/desk-templates', since: minsAgo(9), fence: false }]);
t('any other PR no ticket owns stays its own item, naming standing-merge as why at tap', all('alpha').items.find((i) => i.t.key === 'ticketless:14')?.need,
  `PR #14 ("fix: x") from fix/desk-templates into main is under your handle with no desk fence, and no ticket owns it, but config §3 standing-merge is "tap", so desk does not merge it: review it, then merge it yourself, pinned to its head (${guardedMerge(14)}), or close it`);
t('AC7 with no such PR open the desk scripts\' item is listed again', all('alpha').items.filter((i) => i.kind === 'templates').length, 1);
{
  world('beta', [design(21, D, green)], { quiet: true });
  const home = () => { const repos = loadRepos(), rows = shownRepos(repos, false), count = homeNeeds(repos, Date.now()); return rows.filter((r) => r.slug === 'acme__beta').map((r) => count(r).shown).join(); };
  const seen = home(), [item] = list();
  t('one only in a repo with no live batch is on desk-q\'s home, counted under the repo it is listed in', `${item?.r.slug} ${seen}`, 'acme__beta 1');
  t('and put off, it no longer brings that repo onto home', `${say(item, 'not-now').ok} "${home()}"`, 'true ""');
}
world('beta', null);
t('with none open there is no item', list().length, 0);

// ---- an approval carried over clean updates from the base, on a scratch origin that keeps the PR's head
{
  const origin = join(T, 'origin.git'), wt = join(T, 'pr'), state = join(T, 'carry-state');
  const run = (dir, ...a) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout.trim() }; };
  const at = (...a) => run(wt, ...a), inRepo = (args) => run(wt, ...args);
  mkdirSync(state);
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  spawnSync('git', ['init', '-q', '-b', 'main', wt]);
  at('remote', 'add', 'origin', origin);
  const write = (file, text) => { writeFileSync(join(wt, file), text); at('add', '-A'); at('commit', '-q', '-m', text); return at('rev-parse', 'HEAD').out; };
  const push = () => { at('push', '-q', '-f', 'origin', 'main', 'pr:refs/pull/7/head'); return at('rev-parse', 'pr').out; };
  const onMain = (file, text) => { at('checkout', '-q', 'main'); write(file, text); at('checkout', '-q', 'pr'); };
  write('a', 'one'); at('checkout', '-q', '-b', 'pr');
  const shown = write('b', 'the PR'); push();
  const reset = () => { at('reset', '-q', '--hard', shown); approve(state, [{ pr: 7, head: shown, target: 'main' }]); };
  // Whether it carried there, and whether the approval covers that head after.
  const to = (sha, target = 'main') => `${carry(state, 7, sha, target, inRepo)} ${covers(readApprovals(state), 7, sha, target).ok}`;
  reset();
  t('AC5 an approval at the head it was given at has nothing to carry', to(shown), 'false true');
  onMain('c', 'main moved'); at('merge', '-q', '--no-edit', 'main'); const once = push();
  t('AC5 a clean update from main carries it', to(once), 'true true');
  t('AC5 and the head approved, which a queue records until the next pass, stays covered', covers(readApprovals(state), 7, shown, 'main').ok, true);
  t('AC5 and it covers the new head, saying where it was given', covers(readApprovals(state), 7, once, 'main').why, `approved at ${shown.slice(0, 9)}, before only clean updates from main, into main`);
  onMain('d', 'main moved again'); at('merge', '-q', '--no-edit', 'main'); const twice = push();
  t('AC5 so does a second one', to(twice), 'true true');
  t('AC5 into another target it does not', to(once, 'feat/x'), 'false false');
  at('commit', '-q', '--allow-empty', '-m', 'empty'); const empty = push();
  t('AC5 an empty commit of the PR\'s own is asked again', to(empty), 'false false');
  const own = write('b', 'the PR changed'); push();
  t('AC5 and so is one that changes it', to(own), 'false false');
  reset(); onMain('b', 'main took the same file'); at('merge', '-q', 'main'); const settled = write('b', 'settled by hand'); push();
  t('AC5 and so is a merge that resolved a conflict', `${at('rev-list', '--parents', '-1', settled).out.split(' ').length} ${to(settled)}`, '3 false false');
  reset(); at('merge', '-q', '--no-commit', '--no-ff', 'main~1'); const slipped = write('e', 'slipped into the merge'); push();
  t('AC5 and one that adds a change of its own', `${at('rev-list', '--parents', '-1', slipped).out.split(' ').length} ${to(slipped)}`, '3 false false');
  at('remote', 'set-url', 'origin', join(T, 'gone.git'));
  t('AC5 with GitHub unread nothing is carried', to(once), 'false false');
}
rmSync(join(stateOf('alpha'), 'templates.json'));

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
