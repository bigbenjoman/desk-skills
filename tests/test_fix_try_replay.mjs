// suite: fix-try replay (which inventoried fix tries look avoidable, and their dollars a day by cause and repo)
// layer: L2
// covers: desk/bin/fix-try-replay.mjs desk/bin/fix-try-inventory.mjs desk/bin/base-reads.mjs
// The same tickets in two archives, tests/fixtures/fix-try-replay: `old` as queues wrote a red-check try
// before 2026-11-30 (its checks only in its `what`), `new` as they do now. Both name commits of the scratch
// repo built here, whose dates and authors are fixed so its commits are the same each run.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../desk/bin/fix-try-inventory.mjs';
import { runReplay } from '../desk/bin/fix-try-replay.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fix-try-replay');
const dir = scratch('fix-try-replay-test-');
// The replay's throwaway checkouts go here, so one left behind is seen.
const temp = join(dir, 'tmp');
mkdirSync(temp);
process.env.TMPDIR = temp;

// ---- the repo the archives' commits are in ----
//   main    start - red - green - merged    `red` fails unit, and `merged` is clean's merge, made after every try
//   clean   from red, a change `green` merges with; clash, from red, one it does not; late, from green
//   feat    from red, a long-lived branch; onfeat from it
const origin = join(dir, 'origin'), root = join(dir, 'root');
mkdirSync(origin);
const git = (cwd, args, at = '2026-12-01T00:00:00Z') => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).trim();
const SHA = {};
const commit = (name, day, files) => {
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(origin, f)), { recursive: true }); writeFileSync(join(origin, f), text); }
  git(origin, ['add', '-A']);
  git(origin, ['commit', '-q', '-m', name], `2026-12-${day}T00:00:00Z`);
  SHA[name] = git(origin, ['rev-parse', 'HEAD']);
};
const lines = (first, last) => `${first}\n2\n3\n4\n5\n6\n7\n8\n9\n${last}\n`;
git(origin, ['init', '-q', '-b', 'main']);
commit('start', '01', { 'a.txt': lines('1', '10'),
  '.github/workflows/unit.yml': 'name: unit\non:\n  push:\n  workflow_call:\njobs:\n  unit:\n    runs-on: ubuntu-latest\n',
  '.github/workflows/pr.yml': 'name: pr\non: pull_request\njobs:\n  pr:\n    uses: ./.github/workflows/unit.yml\n' });
commit('red', '02', { 'red.txt': 'red\n' });
git(origin, ['checkout', '-q', '-b', 'clean']);
commit('clean', '03', { 'a.txt': lines('one', '10') });
git(origin, ['checkout', '-q', '-b', 'clash', SHA.red]);
commit('clash', '03', { 'a.txt': lines('1', 'ten') });
git(origin, ['checkout', '-q', '-b', 'feat', SHA.red]);
commit('feat', '04', { 'feat.txt': 'feat\n' });
git(origin, ['checkout', '-q', '-b', 'onfeat']);
commit('onfeat', '05', { 'feat.txt': 'more\n' });
git(origin, ['checkout', '-q', 'main']);
commit('green', '05', { 'a.txt': lines('1', 'last') });
git(origin, ['checkout', '-q', '-b', 'late']);
commit('late', '06', { 'late.txt': 'late\n' });
git(origin, ['checkout', '-q', 'main']);
git(origin, ['merge', '-q', '--no-ff', '-m', 'merged', 'clean'], '2026-12-11T00:00:00Z');
git(dir, ['clone', '-q', '--single-branch', origin, root]);
const before = git(root, ['status', '--porcelain', '--branch']);

// ---- GitHub: where a head stands, and each base commit's check runs ----
const run = (name, conclusion) => ({ name, status: 'completed', conclusion, details_url: null });
const RUNS = { red: [run('unit', 'failure'), run('lint', 'success'), run('flaky', 'cancelled')], green: [run('unit', 'success')], feat: [run('unit', 'failure')] };
const asked = [];
const gh = (args) => {
  asked.push(args[1]);
  const [, tip, head] = /\/compare\/(\w+)\.\.\.(\w+)$/.exec(args[1]) ?? [];
  if (head) return { ok: true, out: JSON.stringify({ base_commit: { sha: tip }, merge_base_commit: { sha: git(origin, ['merge-base', tip, head]) } }) };
  const at = Object.keys(RUNS).find((n) => args[1].includes(`/commits/${SHA[n]}/check-runs?filter=latest`));
  return at ? { ok: true, out: RUNS[at].map((r) => JSON.stringify(r)).join('\n') } : { ok: false, out: 'HTTP 404' };
};

const archive = (name) => ({ slug: 'acme__shop', gh: 'acme/shop', branch: 'main', batches: [{ queue: join(FIX, name, 'queue.json'), state: join(FIX, 'state') }] });
const now = Date.parse('2026-12-12T12:00:00Z');
const replay = (repos, o = {}) => runReplay(parseArgs([]), { now, repos, entries: [], github: { prs: () => [], commits: () => [] }, gh, rootOf: () => root, ...o });
const { rows, text } = replay([archive('new')]);
const of = (key, rs = rows) => rs.filter((r) => r.ticket === key).map((r) => [r.kind, r.marks, r.unread]);

// X-3 names a commit that is nowhere. Any other stray means the archives' commits need setting to these.
const strays = [...new Set(rows.flatMap((r) => [r.head, r.from.x.base_sha]).filter(Boolean))].filter((s) => !Object.values(SHA).includes(s));
t('the archives name the scratch repo\'s commits', strays.join() === 'deadbeef'.repeat(5) ? 'named' : SHA, 'named');

// ---- AC1 ----
t('AC1 a conflict a plain merge resolves is a candidate', of('C-1'), [['conflict', ['clean plain merge'], null]]);
t('AC1 one it does not is not, and a second at the same head and base is a repeat', of('C-2'), [['conflict', [], null], ['conflict', ['repeat'], null]]);
t('AC1 the merges left nothing behind, and the checkout as it was', [readdirSync(temp), git(root, ['worktree', 'list']).split('\n').length, git(root, ['status', '--porcelain', '--branch'])], [[], 1, before]);

// ---- AC2 ----
t('AC2 a check red at the merge base as it was then is base red, though main has since merged the head', of('R-1'), [['checks', ['base red (main)'], null], ['checks', ['base red (main)', 'repeat'], null]]);
t('AC2 one red on a feature branch is that branch\'s own cause', of('F-1'), [['checks', ['base red (feature branch)'], null]]);
t('AC2 a called workflow\'s job is read as the job the base runs', of('R-3'), [['checks', ['base red (main)'], null]]);
t('AC2 a try for a check the base passed beside one it failed is not', of('R-4'), [['checks', [], null]]);
t('AC2 a base not read, or with no finished run of the check, leaves a try unmarked, and says why', [...of('X-1'), ...of('X-2')], [
  ['checks', [], 'the base at the time could not be read'], ['checks', [], 'its check neither passed nor failed on the base']]);
t('AC2 so does GitHub refusing the check runs', of('R-4', replay([archive('new')], { gh: (a) => (a[1].includes('/compare/') ? gh(a) : { ok: false, out: 'HTTP 502' }) }).rows), [['checks', [], 'the base\'s check runs could not be read']]);
t('AC2 a commit\'s check runs are asked for once', asked.filter((a) => a.includes(`/commits/${SHA.red}/check-runs`)).length, 1);
t('a conflict whose commits are gone is unread', of('X-3'), [['conflict', [], 'its commits could not be read']]);
t('with no checkout of the repo, only a repeat can be told', replay([archive('new')], { rootOf: () => null }).rows.filter((r) => r.marks.length).map((r) => [r.ticket, r.marks]), [['R-1', ['repeat']], ['C-2', ['repeat']], ['R-2', ['repeat']]]);

// ---- AC3 ----
t('AC3 the second try for the same checks at one head is a repeat; other checks there, or after a withdrawn try, are not', of('R-2'), [
  ['checks', [], null], ['checks', ['repeat'], null], ['checks', [], null],
  ['checks', [], 'its check neither passed nor failed on the base'], ['checks', [], 'its check neither passed nor failed on the base']]);

// ---- AC4 ----
t('AC4 an unknown try is not marked, though it merges clean or another was for the same conflict', rows.filter((r) => r.cause === 'unknown').map((r) => [r.ticket, r.missing, r.marks]), [['U-1', ['head'], []], ['U-1', ['merge_base'], []], ['U-1', ['merge_base'], []]]);
t('AC4 and is counted as unknown', text.includes('\n  unknown, a field missing from its record: 3 tries, $3.00\n'), true);

// ---- AC5 ----
const table = (s) => { const ls = s.split('\n'), i = ls.findIndex((l) => l.startsWith('Candidate savings')); return ls.slice(i, ls.findIndex((l) => l.startsWith('Not marked'))).filter(Boolean).map((l) => l.trim().replace(/ {2,}/g, ' | ')); };
const two = replay([archive('new'), { ...archive('old'), slug: 'acme__web' }]);
t('AC5 candidate dollars a day by cause and repo, a try once, labelled candidate savings', table(two.text), [
  'Candidate savings in dollars a day, over 21 days, by cause and repo (a try counts once, under its first cause):',
  'Repo | base red (main) | base red (feature branch) | clean plain merge | repeat | All causes',
  'acme__shop | $1.20 | $0.10 | $0.50 | $0.30 | $2.10',
  'acme__web | $1.20 | $0.10 | $0.50 | $0.30 | $2.10',
  'All repos | $2.40 | $0.20 | $1.00 | $0.60 | $4.20',
]);
t('AC5 a candidate is said to be no proof', text.split('\n').slice(0, 2), ['Candidate avoidable fix tries, 2026-11-22 to 2026-12-12 (UTC): 7 of 19 CI and conflict tries',
  'A candidate is a possible saving, not proof: a clean replay does not show the fix would have been right.']);
t('AC5 no candidate prints a total of nothing', table(replay([]).text).slice(2), ['All repos | $0.00 | $0.00 | $0.00 | $0.00 | $0.00']);

// ---- AC6 ----
const old = replay([archive('old')]);
t('AC6 the old format names no checks but in `what`', old.rows.filter((r) => r.from.x.checks).length, 0);
t('AC6 both formats are classified the same', old.text, text);

t('arguments', [['--x'], ['--days', '0']].map((a) => { try { return parseArgs(a, 'fix-try-replay.mjs'); } catch (e) { return e.message; } }), Array(2).fill('usage: fix-try-replay.mjs [--days <n>]'));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
