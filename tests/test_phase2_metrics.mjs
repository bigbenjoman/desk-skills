// suite: phase 2 exit metrics (gate 2 to 3 decided from key exposures, promotion owners, standing lock wait, unledgered paid calls, host parks, hand merges and skipped local tests)
// layer: L2
// covers: desk/bin/phase2-metrics.mjs, desk/bin/test-skips.mjs, desk/bin/phase-gate.mjs, desk/bin/gates.json, desk/bin/pass/key-scan.mjs, desk/bin/step-label.mjs
// phase2-metrics.mjs over fixture records: each criterion's pass and fail (and too few where it divides),
// a key exposure failing the gate whatever the rest say, the records read from a repo's state folders,
// queues, host action log, spend ledger and merge log; then the Gate 2 to 3 row and phase-gate.mjs
// deciding it with a stubbed Jira.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as M from '../desk/bin/phase2-metrics.mjs';
import * as P from '../desk/bin/phase-gate.mjs';
import { scanSession } from '../desk/bin/pass/key-scan.mjs';
import { logHostPark } from '../desk/bin/step-label.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const DAY = 86_400_000;
const at = (m, d, h = 10) => new Date(Date.UTC(2026, m, d, h)).getTime();
const iso = (ms) => new Date(ms).toISOString();
const n = (k, f) => Array.from({ length: k }, (_, i) => f(i));
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

// Baseline Nov 2..6 (5 days), window Dec 1..15 (14 days).
const BASE = { from: at(10, 2, 0), to: at(10, 7, 0) };
const WIN = { from: at(11, 1, 0), to: at(11, 15, 0) };
// Baseline records sit mid-window, so a gate's baseline read as local days holds them in any time zone.
const MID = at(10, 4);
const wait = (ms, s) => ({ at: ms, wait_s: s, caller: 'standing', repo: 'o__r', broker: 'on', priority: 'on' });
// Records as phase2-metrics.mjs gather gives them; every criterion met by default.
const recs = (o = {}) => {
  const c = { exposures: 0, unowned: 0, baseWaits: 20, waits: 20, baseWait: 60, curWait: 60, paid: 2, unledgered: 0, parks: 3, merges: 20, hand: 1, went: 20, skipped: 1, began: WIN.from, ...o };
  return {
    slug: 'o__r',
    exposures: n(c.exposures, (i) => ({ at: WIN.from + DAY, session: `s${i}`, key: `K-${i}` })),
    promotions: [{ batch: 'standing', pr: 1, owned: true }, ...n(c.unowned, (i) => ({ batch: `E-${i}`, pr: 10 + i, owned: false }))],
    waits: [...n(c.baseWaits, (i) => wait(MID + i * 1000, c.baseWait)), ...n(c.waits, (i) => wait(WIN.from + i * 1000, c.curWait))],
    paid: n(c.paid, (i) => ({ at: WIN.from + i * 1000, key: `P-${i}`, handler: 'gateway-broker', reservation: `sp-${i}`, ledgered: i >= c.unledgered })),
    hostParks: n(c.parks, (i) => ({ at: WIN.from + i * 1000, ticket: `H-${i}`, id: `h${i}` })),
    merges: n(c.merges, (i) => ({ at: WIN.from + i * 1000, pr: 100 + i, by: i < c.hand ? 'session x' : 'merge-driver o__r', driver: i >= c.hand })),
    skips: { began: c.began, merges: n(c.went, (i) => ({ at: WIN.from + i * 1000, ticket: `W-${i}`, pr: 100 + i, ...(i < c.skipped ? { skipped: true, ci: ['ran', 'none', 'unread', 'red'][i % 4] } : { skipped: false }) })) },
  };
};
const judge = (o) => { const r = recs(o); return M.judge({ slug: r.slug, baseline: M.figuresOf(r, BASE), current: M.figuresOf(r, WIN) }); };
const verdictOf = (o, name) => judge(o).checks.find((c) => c.name === name).verdict;

// ---- AC1: each criterion with its threshold ---------------------------------------------------------
{
  const j = judge();
  t('AC1: every criterion met is a pass, each check its own', [j.verdict, j.checks.map((c) => [c.name, c.verdict])],
    ['pass', [['key exposures', 'pass'], ['promotion owners', 'pass'], ['standing lock wait', 'pass'], ['unledgered paid calls', 'pass'], ['host parks', 'pass'], ['hand merges', 'pass'], ['skipped local tests', 'pass']]]);
  const m = j.metrics.o__r;
  t('AC1: the metrics are the repo\'s, each with its threshold',
    [m.key_exposures.threshold, m.promotion_prs_unowned.threshold, m.standing_lock_wait_p90_s.threshold, m.paid_calls_unledgered.threshold, m.host_parks_per_14_days.threshold, m.hand_merge_share.threshold, m.hand_merge_share.value,
      m.skipped_local_test_share.threshold, m.skipped_local_test_share.value],
    [0, 0, 60, 0, 3, 0.1, 0.05, 0.1, 0.05]);
}
t('promotion owners: an open promotion PR with no owner record fails, naming it', [verdictOf({ unowned: 1 }, 'promotion owners'), judge({ unowned: 1 }).checks[1].text],
  ['fail', 'promotion PRs with no owner: 1 of 2 open (#10 (E-0))']);
t('standing lock wait: a p90 worse than the baseline fails, equal passes', [verdictOf({ curWait: 61 }, 'standing lock wait'), verdictOf({ curWait: 60 }, 'standing lock wait')], ['fail', 'pass']);
t('standing lock wait: fewer than 20 waits in either window is too few', [verdictOf({ waits: 19 }, 'standing lock wait'), verdictOf({ baseWaits: 19 }, 'standing lock wait')], ['too few', 'too few']);
t('unledgered paid calls: one paid call with no ledger row fails', [verdictOf({ unledgered: 1 }, 'unledgered paid calls'), judge({ unledgered: 1 }).checks[3].text],
  ['fail', 'paid calls with no ledger row: 1 of 2 (P-0 gateway-broker)']);
t('host parks: four in two weeks fails', verdictOf({ parks: 4 }, 'host parks'), 'fail');
t('hand merges: 2 of 20 (10%) fails, 1 of 20 passes', [verdictOf({ hand: 2 }, 'hand merges'), verdictOf({ hand: 1 }, 'hand merges')], ['fail', 'pass']);
t('hand merges: fewer than 20 desk PR merges is too few', verdictOf({ merges: 19, hand: 0 }, 'hand merges'), 'too few');
t('one fail makes the gate a fail, one too few with none failed too few to judge',
  [judge({ parks: 4, merges: 0 }).verdict, judge({ merges: 0 }).verdict], ['fail', 'too few to judge']);

// ---- DS-2078: tickets merged with local tests given up on and never run ---------------------------------
{
  const NAME = 'skipped local tests';
  const textOf = (o) => judge(o).checks.find((c) => c.name === NAME).text;
  t('DS-2078 AC4: 2 of 20 merged tickets (10%) fails, giving the number and naming the tickets, each with whether CI ran the full suites (AC7)', [verdictOf({ skipped: 2 }, NAME), textOf({ skipped: 2 })],
    ['fail', 'skipped local tests: 2 of 20 merged tickets went in with test suites given up on and never run locally (10%; pass under 10%): W-0 (CI ran the full suites on the merged commit), W-1 (CI did not run the full suites on the merged commit)']);
  t('DS-2078 AC7: it says so too where CI was red there or could not be read', [/W-2 \(whether CI ran the full suites on the merged commit could not be read\)/, /W-3 \(CI ran the full suites on the merged commit, red\)/].map((re) => re.test(textOf({ skipped: 4 }))), [true, true]);
  t('DS-2078 AC5: 1 of 20, and none, passes', [verdictOf({ skipped: 1 }, NAME), verdictOf({ skipped: 0 }, NAME)], ['pass', 'pass']);
  t('DS-2078 AC6: a window that began before the log did, a log with no line, or under 20 merged tickets is too few, however many skipped',
    [{ began: WIN.from + 1 }, { began: null }, { went: 19 }].map((o) => verdictOf({ skipped: 19, ...o }, NAME)), ['too few', 'too few', 'too few']);
  const twice = recs({ skipped: 0 });
  twice.skips.merges.push(...[1, 2].map((d) => ({ at: WIN.from + d * DAY, ticket: 'W-0', pr: 300 + d, skipped: true, ci: 'ran' })));
  t('DS-2078 AC3: a ticket that merged more than once counts once', [M.figuresOf(twice, WIN).skips.n, M.figuresOf(twice, WIN).skips.tickets.map((x) => x.ticket)], [20, ['W-0']]);

  // A checkout with a PR branch: c1, its own c2, then a merge of the base (head), squashed onto the base.
  const root = scratch('phase2-');
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (file) => { writeFileSync(join(root, file), file); git('add', '.'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  commit('base');
  git('checkout', '-qb', 'pr');
  const c1 = commit('one'), c2 = commit('two');
  git('checkout', '-q', 'main');
  commit('sibling');
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', 'main');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--squash', 'pr');
  const merge = commit('squashed');
  const T = WIN.from + DAY, H = 3_600_000;
  const pr = { state: 'MERGED', mergedAt: iso(T), baseRefName: 'main', headRefOid: head, mergeCommit: { oid: merge } };
  t('DS-2078 AC2: a commit is what merged where it is the PR\'s head or only the base came in after it; an earlier one, or one the checkout lacks, is not',
    [head, c2, c1, 'f'.repeat(40)].map((c) => M.atMerged(root, c, 1, pr)), [true, true, false, false]);
  // A checkout that has neither the PR's head nor its merge commit, as one that has not fetched since.
  const behind = scratch('phase2-behind-');
  git('update-ref', 'refs/pull/1/head', head);
  git('branch', 'old', c1);
  execFileSync('git', ['clone', '-q', '--no-local', '--single-branch', '--branch', 'old', root, behind], { stdio: 'pipe' });
  const threw = (f) => { try { return f(); } catch (err) { return err.message; } };
  t('DS-2078 AC2: a checkout that lacks the PR\'s head stops the read where it cannot fetch it, never reading a run as not one of what merged',
    /^PR #2's head could not be read/.test(threw(() => M.atMerged(behind, c1, 2, pr))), true);
  t('DS-2078 AC2: and fetches the head and the merge commit where it can', [c2, c1].map((c) => threw(() => M.atMerged(behind, c, 1, pr))), [true, false]);
  t('DS-2078 AC2: a merge commit it cannot fetch stops the read too',
    /^PR #1's merge commit could not be read/.test(threw(() => M.atMerged(behind, c2, 1, { ...pr, mergeCommit: { oid: 'e'.repeat(40) } }))), true);

  const row = (kind, o = {}) => ({ at: iso(T - 2 * H), kind, cls: 'test', repo: 'o__r', ticket: 'A-1', dir: '.', commit: c1, clean: true, suites: ['test_a.mjs'], cmd: 'bash tests/run.sh', items: 0, ...o });
  const merged = (ticket, n1, ms) => ({ event: 'merged', repo: 'o/r', pr: n1, by: 'merge-driver o__r', ticket, at: iso(ms) });
  const read = (skips, { log = [merged('A-1', 1, T), merged('B-1', 2, T)], tickets = [], runs = [{ status: 'completed', conclusion: 'success' }], checks = ['tests'], view = null } = {}) => {
    const asked = [];
    const r = M.gather({ slug: 'o__r', gh: 'o/r', root, base: 'main', states: [], repoState: root, tickets, checks }, { waits: [], mergeLog: log, ledger: [], skips, since: WIN.from, until: WIN.to,
      view: (k) => { asked.push(k); return view ? view(k) : pr; }, runsAt: (sha) => { asked.push(sha === merge ? 'ci' : sha); return runs; } });
    return { began: r.skips.began, asked, counted: r.skips.merges.filter((m) => m.skipped).map((m) => [m.ticket, m.pr, m.ci]), n: r.skips.merges.length };
  };
  const gave = row('gave-up');
  t('DS-2078 AC3: a ticket that gave up, more than once, and never ran is counted once; GitHub is asked about it alone', read([gave, row('gave-up', { at: iso(T - H) })]),
    { began: T - 2 * H, asked: [1, 'ci'], counted: [['A-1', 1, 'ran']], n: 2 });
  const counted = (...rows) => read([gave, ...rows]).counted.length;
  t('DS-2078 AC2: it is not counted once those suites ran at what merged, by name or as every suite',
    [counted(row('ran', { commit: head })), counted(row('ran', { commit: c2 })), counted(row('ran', { commit: head, suites: ['all'], cmd: 'all', items: 1 }))], [0, 0, 0]);
  t('DS-2078 AC2: it still is where they ran at an earlier commit, with files changed, other suites did, or another ticket\'s or repo\'s run did',
    [{ commit: c1 }, { commit: head, clean: false }, { commit: head, suites: ['test_b.mjs'] }, { commit: head, ticket: 'B-1' }, { commit: head, repo: 'o__other' }].map((o) => counted(row('ran', o))), [1, 1, 1, 1, 1]);
  t('DS-2078: a typecheck that gave up, another repo\'s give-up, and one after the merge count for nothing, and ask GitHub nothing',
    [{ cls: 'tsc' }, { cls: 'lint' }, { repo: 'o__other' }, { at: iso(T + H) }].map((o) => { const r = read([row('gave-up', o)]); return [r.counted.length, r.asked.length]; }), Array(4).fill([0, 0]));
  t('DS-2078: a give-up belongs to the merge it came before, not to a rework\'s later one',
    read([gave], { log: [merged('A-1', 1, T), merged('A-1', 3, T + DAY)] }).counted, [['A-1', 1, 'ran']]);
  t('DS-2078: a merge no log row names a ticket for is its queue ticket\'s',
    read([gave], { log: [], tickets: [{ key: 'A-1', result: { pr: 1 }, merge: { by: null, pr: 1, at: iso(T) } }] }).counted, [['A-1', 1, 'ran']]);
  const run = (conclusion, status = 'completed') => ({ status, conclusion });
  t('DS-2078 AC7: CI ran the suites where every required check finished on the merge commit, red or not; with none finished it did not; unread, or no check named, is unread',
    [read([gave], { runs: [run('failure')] }), read([gave], { runs: [] }), read([gave], { runs: [run(null, 'in_progress')] }), read([gave], { runs: null }), read([gave], { checks: [] })].map((r) => r.counted[0][2]),
    ['red', 'none', 'none', 'unread', 'unread']);
  t('DS-2078 AC7: a merge into a batch\'s branch is one CI did not run the full suites on, whatever checks its commit has', read([gave], { view: () => ({ ...pr, baseRefName: 'feat/epic' }) }),
    { began: T - 2 * H, asked: [1], counted: [['A-1', 1, 'none']], n: 2 });
  const home = scratch('phase2-home-'), config = join(home, 'config.md');
  writeFileSync(config, '# Config\n\n## 0. Repo\n\n| Field | Value |\n|---|---|\n| Default branch | `trunk` |\n');
  // No DESK_* variable of the caller's reaches it: one could name another config or checkout.
  const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DESK_')));
  const baseOf = (extra) => execFileSync(process.execPath, ['--input-type=module', '-e', `import { repoRecords } from ${JSON.stringify(new URL('../desk/bin/phase2-metrics.mjs', import.meta.url).href)}; console.log(repoRecords('o__r', 'o/r').base);`],
    { cwd: root, encoding: 'utf8', env: { ...bare, HOME: home, DESK_CONFIG: config, DESK_REPO_ROOT: root, DESK_REPO_OVERRIDE: 'o/r', ...extra } }).trim();
  t('DS-2078 AC7: the default branch is the repo\'s own, whatever batch the gate is decided for', [baseOf({}), baseOf({ DESK_DEFAULT_BRANCH: 'feat/epic' })], ['trunk', 'trunk']);
  let lost = '';
  try { read([gave], { view: () => null }); } catch (err) { lost = err.message; }
  t('DS-2078: a PR GitHub does not give stops the read, naming it', /^PR #1, which A-1 merged as, could not be read from GitHub/.test(lost), true);
}

// ---- AC4: a key exposure fails whatever the rest say ------------------------------------------------
{
  const j = judge({ exposures: 1, merges: 0, waits: 0 });
  t('AC4: a key exposure in the window fails the gate though every other ratio is too few to judge',
    [j.verdict, j.checks[0].verdict, j.checks[0].text], ['fail', 'fail', 'key exposures in worker sessions: 1 (s0 (K-0))']);
  const outside = recs({ exposures: 1 });
  outside.exposures[0].at = WIN.to + DAY;
  t('a key exposure after the window is not in it', M.judge({ slug: 'o__r', baseline: M.figuresOf(outside, BASE), current: M.figuresOf(outside, WIN) }).verdict, 'pass');
  const both = recs();
  both.exposures = [WIN.from - DAY, WIN.from + DAY, WIN.from + 2 * DAY].map((ms) => ({ at: ms, session: 's0', key: 'K-0' }));
  const jb = M.judge({ slug: 'o__r', baseline: M.figuresOf(both, BASE), current: M.figuresOf(both, WIN) });
  t('AC4: a session exposed before the window and again inside it fails the gate, counted once', [jb.verdict, jb.checks[0].text],
    ['fail', 'key exposures in worker sessions: 1 (s0 (K-0))']);
}

// ---- reading the records -------------------------------------------------------------------------------
{
  const root = scratch('phase2-');
  const state = join(root, 'state'), batch = join(root, 'batch'), queues = join(root, 'queues');
  for (const d of [state, batch, queues, join(state, 'host-actions')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(state, 'key-exposures.jsonl'), jsonl([
    { at: iso(WIN.from + 1000), key: 'K-1', session: 'sa', prefixes: ['sk-'], committed: false, times: [iso(WIN.from - DAY), iso(WIN.from + 500)], ask: 1 },
    { at: iso(WIN.from + 2000), key: 'K-2', session: 'sb', prefixes: ['private key'], committed: true }]));
  writeFileSync(join(batch, 'key-exposures.jsonl'), jsonl([{ at: iso(WIN.from + 5000), key: 'K-1', session: 'sa', prefixes: ['ghp_'], committed: false }]));
  writeFileSync(join(state, 'asks.json'), JSON.stringify({ next: 4, asks: [
    { id: 1, kind: 'security', at: iso(WIN.from + 3000), text: 'Security: worker session sa (K-1) has a key in its transcript, starting "sk-".' },
    { id: 2, kind: 'security', at: iso(WIN.from), text: 'desk stopped git in this repository: hooks' }],
  answered: [{ id: 3, kind: 'security', at: iso(WIN.from + 4000), text: 'Security: worker session sc (K-3) has a key in its transcript, starting "xoxb-".', chose: 'done' },
    { id: 5, kind: 'security', at: iso(WIN.from), text: 'Security: worker session sd (K-4) read a key committed in the repo, starting "private key".' }] }));
  const queue = (name, promotion) => { const f = join(queues, `${name}.json`); writeFileSync(f, JSON.stringify({ tickets: {}, promotion })); return { name, queue: f, state }; };
  const batches = [queue(null, null), queue('E-1', { pr: 7, owner: { pr: 7, owner: 'driver' } }), queue('E-2', { pr: 8, owner: { pr: 6 } }),
    queue('E-3', { pr: 9, merged_at: iso(WIN.from) }), { name: 'E-4', queue: join(queues, 'none.json'), state },
    queue('E-5', { pr: 20, owner: null }), queue('E-6', { pr: 21, owner: null }), queue('E-7', { pr: 22 })];
  // GitHub's promotion PRs: #20 closed, #21 merged with no pass having recorded it, #22 opened a minute ago;
  // and the PRs its reworked tickets kept: #12 and #15 merged, #13 open, #14 closed. #9 and #40 merged by hand.
  const NOW = WIN.to;
  const onGitHub = { 7: 'OPEN', 8: 'OPEN', 9: 'MERGED', 40: 'MERGED', 12: 'MERGED', 13: 'OPEN', 14: 'CLOSED', 15: 'MERGED', 20: 'CLOSED', 21: 'MERGED', 22: 'OPEN' };
  const view = (pr) => (onGitHub[pr] ? { state: onGitHub[pr], createdAt: iso(pr === 22 ? NOW - 60_000 : WIN.from), mergedAt: onGitHub[pr] === 'MERGED' ? iso(WIN.from + pr * 1000) : null } : null);
  writeFileSync(join(state, 'host-actions', 'host-actions.jsonl'), jsonl([
    { at: iso(WIN.from), key: 'P-1', handler: 'gateway-broker', capability: 'capped-call', outcome: 'ran', reservation: 'sp-1' },
    { at: iso(WIN.from), key: 'P-2', handler: 'gateway-broker', capability: 'capped-call', outcome: 'failed', reservation: 'sp-gone' },
    { at: iso(WIN.from), key: 'P-3', handler: 'gateway-broker', capability: 'capped-call', outcome: 'ran' },
    { at: iso(WIN.from), key: 'P-4', handler: 'gateway-broker', capability: 'capped-call', outcome: 'spend-refused' },
    { at: iso(WIN.from), key: 'P-5', handler: 'compare-pass', capability: 'test-lock', outcome: 'ran' }]));
  const ledger = [{ kind: 'reserve', id: 'sp-1', repo: 'r', cents: 5 }, { kind: 'settle', id: 'sp-gone', cents: 1 }];
  const relabel = (id, ticket, extra = {}) => ({ id, at: iso(WIN.from), ticket, source: 'pass', question: `Its park names x (${ticket})`, options: ['host', 'undo'], chose: 'host', category: 'engineering', ...extra });
  writeFileSync(join(state, 'decisions.jsonl'), jsonl([relabel('h1', 'H-1'), relabel('h2', 'H-2'), { override_of: 'h2', chose: 'undo' },
    relabel('h3', 'H-3', { source: 'worker' }), { id: 'x', at: iso(WIN.from), source: 'reconcile', ticket: 'T-1', chose: 'release' }]));
  writeFileSync(join(batch, 'decisions.jsonl'), jsonl([relabel('h1', 'H-1'), relabel('h4', 'H-4')]));
  // H-4 parked on one step before the window and twice inside it, the last harvested twice; H-2's was undone.
  const park = (ms, id, ticket) => logHostPark(batch, { at: ms, ticket, session: 's', id });
  for (const ms of [WIN.from - DAY, WIN.from + DAY, WIN.from + 2 * DAY, WIN.from + 2 * DAY]) park(ms, 'h4', 'H-4');
  park(WIN.from, 'h2', 'H-2');
  const mergeLog = [
    { event: 'merged', repo: 'o/r', pr: 1, by: 'merge-driver o__r', ticket: 'D-1', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 2, by: 'session abc', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 3, by: 'github someone', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 1, by: 'merge-driver o__r', ticket: 'D-1', at: iso(WIN.from + 1000) },
    { event: 'claim', repo: 'o/r', pr: 4, by: 'session abc', ticket: 'D-4', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/other', pr: 5, by: 'session abc', ticket: 'D-5', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 6, by: 'merge-driver o__r base=feat/x', ticket: 'D-6', at: iso(WIN.from) }];
  const tickets = [{ key: 'D-2', result: { pr: 2 } },
    // Done on another repo's #3: this repo's #3 is not a desk PR.
    { key: 'D-3', result: { pr: 3 }, pr_status: { pr: 3, state: 'MERGED', url: 'https://github.com/o/other/pull/3', merged_at: iso(WIN.from) } },
    // Merged in GitHub's UI, or by its auto-merge, with no merge log row.
    { key: 'D-7', result: { pr: 7 }, merged_at: iso(WIN.from), merge: { by: 'github-automerge', pr: 7, at: iso(WIN.from) } },
    // Merged by hand, then reworked and merged by hand again.
    { key: 'D-8', result: { pr: 9 }, merged_pr: 12, merged_at: iso(WIN.from), merge: { by: null, pr: 9, at: iso(WIN.from + DAY) } },
    { key: 'D-10', result: { pr: 10 }, pr_status: { pr: 10, state: 'OPEN', url: 'https://github.com/o/r/pull/10' } }];
  const repo = { slug: 'o__r', gh: 'o/r', states: [state, batch, state], repoState: state, batches, tickets };
  const r = M.gather(repo, { waits: [], mergeLog, ledger, view, now: NOW });
  t('key exposures: each time a key showed, from the exposure log, and the security asks no row names, open or answered; committed ones and other security asks left out',
    r.exposures.map((e) => [e.session, e.key, iso(e.at)]).sort(),
    [['sa', 'K-1', iso(WIN.from - DAY)], ['sa', 'K-1', iso(WIN.from + 500)], ['sa', 'K-1', iso(WIN.from + 5000)], ['sc', 'K-3', iso(WIN.from + 4000)]]);
  t('and a window counts each of its sessions once', M.figuresOf(r, WIN).exposures, { n: 2, sessions: ['sa (K-1)', 'sc (K-3)'] });
  t('promotions: each live batch\'s promotion PR GitHub shows open, owned only by an owner record for that PR; one closed, merged or in an unread queue left out',
    r.promotions, [{ batch: 'E-1', pr: 7, owned: true, fresh: false }, { batch: 'E-2', pr: 8, owned: false, fresh: false }, { batch: 'E-7', pr: 22, owned: false, fresh: true }]);
  t('promotions: one just opened is not yet unowned', M.figuresOf(r, WIN).promotions, { open: 3, unowned: ['#8 (E-2)'] });
  let unread = '';
  try { M.gather(repo, { waits: [], mergeLog, ledger, view: () => null, now: NOW }); } catch (e) { unread = e.message; }
  t('promotions: one GitHub does not give stops the read, naming it', /^promotion PR #7 could not be read/.test(unread), true);
  t('paid calls: capped calls that ran or failed, ledgered only where their reservation is a reserve row',
    r.paid.map((p) => [p.key, p.ledgered]), [['P-1', true], ['P-2', false], ['P-3', false]]);
  t('host parks: every park the pass relabelled host, a step parked on again included, less a step the person undid; a relabel with no park row is one',
    r.hostParks.map((p) => [p.ticket, iso(p.at)]).sort(),
    [['H-1', iso(WIN.from)], ['H-4', iso(WIN.from - DAY)], ['H-4', iso(WIN.from + DAY)], ['H-4', iso(WIN.from + 2 * DAY)]]);
  t('host parks: the window counts those parked inside it', M.figuresOf(r, WIN).hostParks.n, 3);
  t('hand merges: the repo\'s desk PR merges (naming a ticket, or a queue ticket\'s PR), each PR once, the driver\'s from any of its bases, then those only a queue ticket records; another repo\'s PR of the same number left out',
    r.merges.map((m) => [m.pr, m.driver]), [[1, true], [2, false], [6, true], [7, false], [9, false], [12, false]]);

  const merges = (...ts) => M.deskMerges(mergeLog, 'o/r', ts, view).filter((m) => ![1, 6].includes(m.pr)).map((m) => [m.pr, m.driver, iso(m.at)]);
  const elsewhere = (pr) => ({ pr, url: `https://github.com/o/other/pull/${pr}` });
  // Done on o/other's #3 (needs-you's elsewhereDone), then requeued onto a PR of this repo.
  const moved = { merged_at: iso(WIN.from), merge: { by: 'needs-you', pr: 3, at: iso(WIN.from) }, merged_pr: [elsewhere(3)] };
  t('hand merges: another repo\'s PR is not this repo\'s of that number once its ticket is reworked onto a PR here, whose own merge counts',
    [merges({ ...moved, result: { pr: 30 }, pr_status: { pr: 30, state: 'OPEN', url: 'https://github.com/o/r/pull/30' } }),
      merges({ ...moved, result: { pr: 30 }, pr_status: { pr: 30, state: 'MERGED', url: 'https://github.com/o/r/pull/30', merged_at: iso(WIN.from + DAY) } })],
    [[], [[30, false, iso(WIN.from + DAY)]]]);
  t('hand merges: where the PR it was reworked onto here has that same number, it counts only once it is read merged',
    [merges({ ...moved, merge: { ...moved.merge, pr: 31 }, merged_pr: [elsewhere(31)], result: { pr: 31 }, pr_status: { pr: 31, state: 'OPEN', url: 'https://github.com/o/r/pull/31' } }),
      merges({ ...moved, merge: { ...moved.merge, pr: 31 }, merged_pr: [elsewhere(31)], result: { pr: 31 }, pr_status: { pr: 31, state: 'MERGED', url: 'https://github.com/o/r/pull/31', merged_at: iso(WIN.from + DAY) } })],
    [[], [[31, false, iso(WIN.from + DAY)]]]);
  // keepPrs keeps a reworked ticket's open or closed PR beside its merged one.
  const reworked = (...kept) => ({ merged_at: iso(WIN.from), merge: { by: null, pr: 11, at: iso(WIN.from) }, merged_pr: kept });
  t('hand merges: a reworked ticket\'s kept PR counts only where it merged, at GitHub\'s time: one still open or closed is none',
    [merges({ ...reworked(11, 13), result: { pr: 13 } }), merges({ ...reworked(11, 14) }), merges({ ...reworked(11, 15) })],
    [[[11, false, iso(WIN.from)]], [[11, false, iso(WIN.from)]], [[11, false, iso(WIN.from)], [15, false, iso(WIN.from + 15_000)]]]);
  t('hand merges: a merge recorded with no PR is never taken for a reworked ticket\'s open one',
    merges({ ...reworked(15, 13), merge: { by: null, pr: null, at: iso(WIN.from) }, result: { pr: 13 } }), [[15, false, iso(WIN.from + 15_000)]]);
  // E-3's promotions: #40 recorded merged with the next one, #41 merged by the driver, #15 merged with no
  // pass having recorded it, #13 open; an epic batch's #42, with its merge on the record itself.
  const promotions = [{ pr: 15, merged: [{ pr: 40, slice: 1, merged_at: iso(WIN.from + 5000) }, { pr: 41, slice: 2, merged_at: iso(WIN.from + 6000) }] },
    { pr: 13 }, { pr: 42, merged_at: iso(WIN.from + 7000) }, null];
  const promoLog = [...mergeLog, { event: 'merged', repo: 'o/r', pr: 41, by: 'merge-driver o__r', at: iso(WIN.from + 6000) }];
  t('hand merges: each batch\'s promotion PRs count once each, by hand unless the merge log names the driver, one no pass recorded only where GitHub shows it merged',
    M.deskMerges(promoLog, 'o/r', [], view, promotions).filter((m) => m.pr > 6).map((m) => [m.pr, m.driver, iso(m.at)]),
    [[41, true, iso(WIN.from + 6000)], [40, false, iso(WIN.from + 5000)], [42, false, iso(WIN.from + 7000)], [15, false, iso(WIN.from + 15_000)]]);
  const found = (pr, ms) => ({ event: 'merged', repo: 'o/r', pr, by: 'github someone', at: iso(ms) });
  const lateLog = [found(50, WIN.to + DAY), found(51, WIN.to + DAY), found(52, WIN.to + DAY)];
  t('hand merges: one logged only when it was found is dated when it merged, as its ticket or promotion gives it, never by an earlier PR\'s merge',
    M.deskMerges(lateLog, 'o/r', [{ result: { pr: 50 }, pr_status: { pr: 50, state: 'MERGED', merged_at: iso(WIN.to - 1000) } },
      { merged_at: iso(WIN.from), result: { pr: 52 }, pr_status: { pr: 52, state: 'MERGED' } }], view, [{ pr: 51, merged_at: iso(WIN.to - 2000) }]).map((m) => [m.pr, m.by, iso(m.at)]),
    [[50, 'github someone', iso(WIN.to - 1000)], [51, 'github someone', iso(WIN.to - 2000)], [52, 'github someone', iso(WIN.to + DAY)]]);
  const keptLate = (...rows) => M.deskMerges(rows, 'o/r', [{ merged_at: iso(WIN.from), merge: { by: null, pr: 11, at: iso(WIN.from) }, merged_pr: [11, 15] }], view)
    .filter((m) => m.pr === 15).map((m) => [m.pr, m.by, iso(m.at)]);
  t('hand merges: a reworked ticket\'s kept PR logged only when it was found is dated when GitHub merged it, and one the driver logged is not asked',
    [keptLate(found(15, WIN.to + DAY)), keptLate({ event: 'merged', repo: 'o/r', pr: 15, by: 'merge-driver o__r', at: iso(WIN.to + DAY) })],
    [[[15, 'github someone', iso(WIN.from + 15_000)]], [[15, 'merge-driver o__r', iso(WIN.to + DAY)]]]);
  t('hand merges: a kept PR the merge log dates keeps that date where GitHub does not give it',
    M.deskMerges([found(99, WIN.to)], 'o/r', [{ merge: { by: null, pr: 11, at: iso(WIN.from) }, merged_pr: [11, 99] }], view).filter((m) => m.pr === 99).map((m) => iso(m.at)),
    [iso(WIN.to)]);
  const driven = n(19, (i) => ({ event: 'merged', repo: 'o/r', pr: 100 + i, by: 'merge-driver o__r', ticket: `M-${i}`, at: iso(WIN.from) }));
  const byHand = n(2, (i) => ({ event: 'merged', repo: 'o/r', pr: 200 + i, by: 'session x', ticket: `N-${i}`, at: iso(WIN.from) }));
  const shareOf = (ps) => {
    const g = M.gather({ ...repo, batches: [], tickets: [], promotions: ps }, { waits: [], mergeLog: [...driven, ...byHand], ledger, view, now: NOW });
    return M.judge({ slug: 'o__r', baseline: M.figuresOf(g, BASE), current: M.figuresOf(g, WIN) }).checks.find((c) => c.name === 'hand merges');
  };
  t('hand merges: a promotion PR a person merged can fail the check that 2 of 21 passes',
    [shareOf([]), shareOf([{ pr: 40, merged: [{ pr: 40, merged_at: iso(WIN.from) }] }])].map((c) => [c.verdict, / (\d+ of \d+) /.exec(c.text)[1]]), [['pass', '2 of 21'], ['fail', '3 of 22']]);
  t('hand merges: the promotions are read from every batch\'s queue, one with none or that cannot be read left out',
    M.promotionRecords(batches).map((p) => p.pr), [7, 8, 9, 20, 21, 22]);
  let noPromo = '';
  try { M.deskMerges([], 'o/r', [], view, [{ pr: 98 }]); } catch (e) { noPromo = e.message; }
  t('hand merges: a promotion PR GitHub does not give stops the read, naming it', /^PR #98, a batch's promotion PR, could not be read from GitHub/.test(noPromo), true);
  let lost = '';
  try { merges(reworked(11, 99)); } catch (e) { lost = e.message; }
  t('hand merges: a kept PR GitHub does not give stops the read, naming it', /^PR #99, .*could not be read from GitHub/.test(lost), true);
}

// ---- merges GitHub's auto-merge made ------------------------------------------------------------------
{
  const state = scratch('phase2-');
  const row = (event, pr, by, ms = WIN.from + pr * 1000) => ({ event, repo: 'o/r', pr: String(pr), by, at: iso(ms), ...(event === 'merged' ? { ticket: `T-${pr}` } : {}) });
  const ticket = (pr, by) => ({ key: `T-${pr}`, result: { pr }, merge: { by, pr, at: iso(WIN.from + pr * 1000) } });
  const span = (from, k) => n(k, (i) => from + i);
  // 251 merges: 213 the driver's; 18 auto-merges, 6 armed in the merge log, 6 GitHub shows armed, and 6 the
  // log names only a GitHub login for; 20 others, 8 a session's, 6 named github-automerge by the pass with
  // nothing to show auto-merge was on (one of them disarmed), 6 whose maker no record names.
  const driver = span(1, 213), armed = span(301, 6), shown = span(311, 6), login = span(321, 6), session = span(401, 8), clicked = span(411, 6), nobody = span(421, 6);
  const mergeLog = [...driver.map((pr) => row('merged', pr, 'merge-driver o__r')), ...armed.map((pr) => row('armed', pr, 'session s', WIN.from)),
    ...login.map((pr) => row('merged', pr, 'github someone')), ...session.map((pr) => row('merged', pr, 'session s')),
    row('armed', clicked[0], 'session s', WIN.from), row('disarmed', clicked[0], 'merge-driver o__r', WIN.from + 1)];
  const tickets = [...[...armed, ...shown, ...clicked].map((pr) => ticket(pr, 'github-automerge')), ...nobody.map((pr) => ticket(pr, null))];
  const asked = [];
  const view = (pr) => { asked.push(pr); return { state: 'MERGED', mergedAt: iso(WIN.from), autoMergeRequest: [...shown, ...login].includes(pr) ? { enabledAt: iso(WIN.from) } : null }; };
  const gather = (o = {}) => M.gather({ slug: 'o__r', gh: 'o/r', states: [state], repoState: state, tickets }, { waits: [], mergeLog, ledger: [], view, since: WIN.from, until: WIN.to, now: WIN.to, ...o });
  const judged = (g) => M.judge({ slug: 'o__r', baseline: M.figuresOf(g, BASE), current: M.figuresOf(g, WIN) });
  const j = judged(gather()), check = j.checks.find((c) => c.name === 'hand merges'), metric = j.metrics.o__r.hand_merge_share;
  t('AC1, AC2, AC3: 18 auto-merges and 20 others of 251 read 20 by hand, which passes, with the auto-merges given apart; a merge no record shows auto-merged is by hand, whatever the pass named it',
    [check.verdict, check.text, metric.hand, metric.auto], ['pass', 'hand merges 20 of 251 desk PR merges (7%; pass under 10%), 18 by GitHub\'s auto-merge, not counted as by hand', 20, 18]);
  t('GitHub is asked only about a merge no desk merger is named for and the log does not show armed', asked.sort((a, b) => a - b), [...shown, ...login, ...clicked, ...nobody]);
  asked.length = 0;
  gather({ since: WIN.to, until: WIN.to + DAY });
  t('and only for merges in the window', asked, []);
  let unread = '';
  try { gather({ view: () => null }); } catch (e) { unread = e.message; }
  t('one GitHub does not give stops the read, naming it', /^PR #\d+ could not be read from GitHub, so whether its auto-merge merged it is not known$/.test(unread), true);
}

// ---- the standing wait against a saved baseline, and days not kept --------------------------------------
{
  const row = P.loadGates().find((g) => g.id === '2-3');
  const j = (curWait, spans) => {
    const r = P.judge(row, { ...recs({ baseWaits: 0, curWait }), spans }, WIN, { s: 600 });
    return { ...r.checks.find((c) => c.name === 'standing lock wait'), metric: r.metrics.o__r.standing_lock_wait_p90_s };
  };
  const whole = [{ from: WIN.from - DAY, to: Infinity }];
  const at860 = j(860, whole);
  t('AC5: gate 2-3 judges the standing wait against 860 seconds from 1,611 waits, saying gate 0-1 saved it, with no wait left in its baseline\'s days',
    [at860.verdict, at860.text, at860.metric.threshold, at860.metric.baseline_waits, j(861, whole).verdict],
    ['pass', 'standing lock wait p90 14.3m against 14.3m in the baseline (860s from 1611 waits, saved by gate 0-1)', 860, 1611, 'fail']);
  const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const lost = j(60, [{ from: WIN.from - DAY, to: WIN.from + 3 * DAY }, { from: WIN.from + 3 * DAY + 1, to: Infinity }]);
  t('AC6: a day in the window whose waits were not kept makes it too few to judge, naming the day',
    [lost.verdict, lost.text], ['too few', `standing lock wait: 20 waits now, 1611 in the baseline, too few to judge: the waits of ${local(WIN.from + 3 * DAY)} were not kept`]);
}

// ---- worker logs no pass has scanned --------------------------------------------------------------------
{
  const state = scratch('phase2-');
  mkdirSync(join(state, 'logs'));
  // A fake key, built so no key-shaped literal sits in this file.
  const KEY = `sk-${['Q7', 'w2', 'E9', 'r4', 'T1', 'y6', 'U3', 'i8', 'O5', 'p0', 'A2', 's7'].join('')}`;
  const said = (session, ms, text) => `${JSON.stringify({ type: 'assistant', session_id: session, timestamp: iso(ms), message: { content: [{ type: 'text', text }] } })}\n`;
  const log = (name, text, ms = WIN.to) => { const f = join(state, 'logs', name); writeFileSync(f, name.endsWith('.gz') ? gzipSync(text) : text); utimesSync(f, ms / 1000, ms / 1000); return f; };
  const scan = (key, session, path) => scanSession({ stateDir: state, key, session, log: path, ask: () => ({ id: 9 }), now: WIN.to + DAY });
  const exposures = () => M.gather({ slug: 'o__r', gh: 'o/r', states: [state], repoState: state }, { waits: [], mergeLog: [], ledger: [], since: WIN.from }).exposures
    .map((e) => [e.session, e.key, iso(e.at)]);
  const live = log('L-1.log', said('live', WIN.to - 2000, KEY) + said('live', WIN.to + 1000, 'carrying on'));
  log('L-2.log.round1.gz', said('moved', WIN.from + 1000, KEY));
  log('L-3.log', said('old', WIN.from - DAY, KEY), WIN.from - DAY);
  log('L-4.log', said('clean', WIN.from + 1000, 'no keys'));
  log('base-gate.log', `${KEY}\n`);
  const want = [['live', 'L-1', iso(WIN.to - 2000)], ['moved', 'L-2', iso(WIN.from + 1000)]];
  t('key exposures: a key in a live worker\'s log, or a round moved aside, counts before any pass scans it; a log last written before the window, or no session\'s, is not read', exposures().sort(), want);
  scan('L-1', 'live', live);
  t('and once scanned after the window it keeps the time the key showed, counted from its row alone', exposures().sort(), want);
  appendFileSync(live, said('live', WIN.to + 5000, KEY));
  t('a key in lines written since the scan is read too', exposures().filter(([s]) => s === 'live').map((e) => e[2]), [iso(WIN.to - 2000), iso(WIN.to + 5000)]);
  const bad = scratch('phase2-');
  mkdirSync(join(bad, 'logs'));
  writeFileSync(join(bad, 'logs', 'L-5.log.round1.gz'), 'not gzip');
  let why = '';
  try { M.exposuresIn([bad], bad, { since: WIN.from, until: WIN.to }); } catch (e) { why = e.message; }
  t('a log that cannot be read stops the read, naming it',/^worker log L-5\.log\.round1\.gz could not be read/.test(why), true);
}

// ---- alerts the person answered ------------------------------------------------------------------------
{
  const root = scratch('phase2-');
  // Each case is a repo state folder of its own: exposure lines, one ask each, by default one showing inside the window.
  const gate = (name, lines) => {
    const state = join(root, name);
    mkdirSync(state);
    writeFileSync(join(state, 'key-exposures.jsonl'), jsonl(lines.map((l, i) => ({ at: iso(WIN.from + DAY), key: 'K-1', session: 's1', prefixes: ['sk-'], committed: false, ask: i + 1, ...l }))));
    try {
      const g = M.gather({ slug: 'o__r', gh: 'o/r', states: [state], repoState: state }, { waits: [], mergeLog: [], ledger: [], since: WIN.from, until: WIN.to });
      return M.judge({ slug: 'o__r', baseline: M.figuresOf(g, BASE), current: M.figuresOf(g, WIN) });
    } catch (e) { return { checks: [{ verdict: 'undecided', text: e.message }], notes: [] }; }
  };
  const said = (chose, by = 'person') => ({ answer: { chose, by, at: iso(WIN.from + 2 * DAY) } });
  const verdict = (...a) => gate(...a).checks[0].verdict;
  const cleared = gate('cleared', [said('false-alarm')]);
  t('DS-2002 AC1 an alert the person answered as a false alarm is not counted as an exposure', [cleared.checks[0].verdict, cleared.checks[0].text], ['pass', 'key exposures in worker sessions: 0']);
  t('DS-2002 AC2 the false alarms are a line of their own, each with its session and who answered',
    gate('two', [said('false-alarm'), { session: 's2', key: 'K-2', times: [iso(WIN.from + DAY), iso(WIN.from + DAY + 1000)], ...said('false-alarm') }, { session: 's3' }]).notes,
    ['key alerts answered as false alarms, not counted: 2 (s1 (K-1, ask:1), answered by the person on 2026-12-03; s2 (K-2, ask:2), answered by the person on 2026-12-03)']);
  t('DS-2002 AC2 one that showed outside the window is not listed', gate('outside', [{ times: [iso(WIN.from - DAY)], ...said('false-alarm') }]).notes, []);
  t('DS-2002 AC3 AC4 one answered as a real key, or not answered, is counted and fails', [verdict('real', [said('real-key')]), verdict('none', [{}])], ['fail', 'fail']);
  t('DS-2002 AC5 one the decider or a default answered is counted as if unanswered', [verdict('decider', [said('false-alarm', 'decider')]), verdict('default', [said('false-alarm', 'default')])], ['fail', 'fail']);
  t('DS-2002 AC7 a session with one alert marked false and another not is counted, whichever came first',
    [gate('mixed1', [said('false-alarm'), {}]), gate('mixed2', [{}, said('false-alarm')])].map((j) => [j.checks[0].text, j.notes.length]),
    [['key exposures in worker sessions: 1 (s1 (K-1))', 1], ['key exposures in worker sessions: 1 (s1 (K-1))', 1]]);
  const unsettled = { unchecked: 'printed by x, which no commit holds', times: [iso(WIN.from + DAY)] };
  t('DS-2002 one that could not be settled is decided by the person\'s answer, and by no one else\'s',
    [verdict('open', [unsettled]), verdict('openFalse', [{ ...unsettled, ...said('false-alarm') }]), verdict('openReal', [{ ...unsettled, ...said('real-key') }]), verdict('openDecider', [{ ...unsettled, ...said('false-alarm', 'decider') }])],
    ['undecided', 'pass', 'fail', 'undecided']);
  t('DS-2002 a false alarm does not decide the gate over another key not settled', verdict('beside', [said('false-alarm'), { session: 's2', ...unsettled }]), 'undecided');
  t('DS-2002 AC4 beside a leak that decides the gate, an unanswered alert not settled is counted too, unless marked false',
    [gate('leakOpen', [{}, { session: 's2', key: 'K-2', ...unsettled }]), gate('leakCleared', [{}, { session: 's2', key: 'K-2', ...unsettled, ...said('false-alarm') }])].map((j) => j.checks[0].text),
    ['key exposures in worker sessions: 2 (s1 (K-1), s2 (K-2))', 'key exposures in worker sessions: 1 (s1 (K-1))']);
}

// ---- a key read by a blind audit or shadow review whose log no pass scanned and whose worktree is gone ------
{
  const top = scratch('phase2-');
  const root = join(top, 'main'), wts = join(top, 'worktrees');
  mkdirSync(join(root, 'tests'), { recursive: true });
  // Every commit is from before the sessions, which begin in the window.
  const dates = { GIT_COMMITTER_DATE: iso(WIN.from - DAY), GIT_AUTHOR_DATE: iso(WIN.from - DAY) };
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe', env: { ...process.env, ...dates } });
  const worktree = (name) => git('worktree', 'add', '-q', '--detach', join(wts, name), 'refs/remotes/origin/main');
  const commit = (file, text) => { writeFileSync(join(root, file), text); git('add', '.'); git('commit', '-qm', file); };
  const fake = (...p) => `sk-${['Q7w2E9', ...p].join('')}`;
  const FIXTURE = fake('r4T1y6', 'U3i8O5', 'p0A2s7'), LOCAL = fake('z9X8c7', 'V6b5N4', 'm3L2k1'), LEAK = fake('j1H2g3', 'F4d5S6', 'a7P8o9');
  git('init', '-q');
  commit('tests/fixture.txt', `KEY=${FIXTURE}\n`);
  commit('tests/fixture.txt', 'KEY=gone since\n');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit('tests/local.txt', `KEY=${LOCAL}\n`);
  // Worker `name`'s log, in a state folder of its own: one Read of `file` that printed `key`.
  const read = (name, file, key, wt = join(wts, name)) => {
    const state = join(top, 'states', name);
    mkdirSync(join(state, 'logs'), { recursive: true });
    const line = (o) => `${JSON.stringify({ session_id: `s-${name}`, timestamp: iso(WIN.from + 1000), ...o })}\n`;
    writeFileSync(join(state, 'logs', `${name}.log`), line({ type: 'system', subtype: 'init', cwd: wt })
      + line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: file.startsWith('/') ? file : join(wt, file) } }] } })
      + line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: `     1→KEY=${key}` }] } }));
    return gathered(name);
  };
  const gathered = (name, since = WIN.from) => {
    const state = join(top, 'states', name);
    try {
      return M.gather({ slug: 'o__r', gh: 'o/r', root, states: [state], repoState: state }, { waits: [], mergeLog: [], ledger: [], since }).exposures.map((e) => e.session);
    } catch (e) { return e.message; }
  };
  t('key exposures: an unscanned audit\'s or shadow review\'s read of a committed key is none once its worktree is gone, though the file has changed since',
    [read('audit.A-1', 'tests/fixture.txt', FIXTURE), read('shadow.A-1', 'tests/fixture.txt', FIXTURE)], [[], []]);
  worktree('audit.A-2');
  t('nor once its worktree stands at another commit', read('audit.A-2', 'tests/fixture.txt', FIXTURE), []);
  const elsewhere = join(top, 'elsewhere.env');
  const undecided = (name, file, key) => /^worker log \S+ holds a key \(sk-\) printed by .*, which no commit that could be read holds, its worktree gone, .* add this line to \S+key-exposures\.jsonl, /.test(read(name, file, key));
  t('a key no pushed commit holds, its worktree gone, leaves the gate undecided: another key, one committed and never pushed, an untracked file, one outside the worktree',
    [undecided('audit.A-3', 'tests/fixture.txt', LEAK), undecided('audit.A-4', 'tests/local.txt', LOCAL), undecided('audit.A-5', '.env.local', LEAK), undecided('audit.A-6', elsewhere, LEAK)], [true, true, true, true]);
  worktree('audit.A-7');
  t('with its worktree standing a key in no commit is an exposure, read from inside the worktree or not',
    [read('audit.A-7', '.env.local', LEAK), read('audit.A-7', elsewhere, LEAK)], [['s-audit.A-7'], ['s-audit.A-7']]);

  // Settling an unscanned log records the answer, so a leak counts whatever becomes of the log.
  const settle = (name, committed) => {
    const state = join(top, 'states', name), path = join(state, 'logs', `${name}.log`);
    const row = JSON.parse(/ if one leaked: (\{.*\})$/.exec(read(name, '.env.local', LEAK))[1]);
    appendFileSync(join(state, 'key-exposures.jsonl'), `${JSON.stringify({ ...row, ...(committed ? { committed } : {}) })}\n`);
    return { state, path, text: readFileSync(path) };
  };
  const leaked = settle('audit.C-1'), own = settle('audit.C-2', true);
  t('the line the message gives settles the log: an exposure as written, none where it says the key is the repo\'s own', [gathered('audit.C-1'), gathered('audit.C-2')], [['s-audit.C-1'], []]);
  for (const c of [leaked, own]) { writeFileSync(`${c.path}.round1.gz`, gzipSync(c.text)); rmSync(c.path); }
  t('and still does once the round is moved aside, read by no pass', [gathered('audit.C-1'), gathered('audit.C-2')], [['s-audit.C-1'], []]);
  for (const c of [leaked, own]) rmSync(`${c.path}.round1.gz`);
  t('a settled leak still counts with its log gone', gathered('audit.C-1'), ['s-audit.C-1']);
  let asked = 0;
  const pass = () => scanSession({ stateDir: own.state, key: 'audit.C-2', session: 's-audit.C-2', log: own.path, repo: root, ask: () => { asked += 1; return { id: asked }; }, now: WIN.from + 3000 });
  writeFileSync(own.path, own.text);
  pass();
  t('a pass that then scans a settled log asks nothing about it', [asked, gathered('audit.C-2')], [0, []]);
  writeFileSync(own.path, Buffer.concat([own.text, Buffer.from(`${JSON.stringify({ type: 'assistant', session_id: 's-audit.C-2', timestamp: iso(WIN.from + 2000), message: { content: [{ type: 'text', text: LOCAL }] } })}\n`)]));
  t('but a key in lines written since is judged afresh', [/^worker log .* printed by the worker's own text/.test(gathered('audit.C-2')), pass() !== null, asked], [true, true, 1]);

  // The same once the pass has scanned the log: what it records is what the gate reads.
  const scanned = (name, file, key) => {
    read(name, file, key);
    const state = join(top, 'states', name);
    scanSession({ stateDir: state, key: name, session: `s-${name}`, log: join(state, 'logs', `${name}.log`), repo: root, ask: () => ({ id: 1 }), now: WIN.from + 2000 });
    return (since) => gathered(name, since);
  };
  worktree('B-1');
  t('a pass\'s scan of a committed file the worker then changed records no exposure', scanned('B-1', 'tests/fixture.txt', FIXTURE)(WIN.from), []);
  const open = scanned('B-2', '.env.local', LEAK);
  t('and one it could not settle keeps the gate undecided, naming the line to settle, until the key showed before the window',
    [/^worker session s-B-2 \(B-2\) showed a key \(sk-\) printed by .*, its worktree gone, .* line of \S+key-exposures\.jsonl take out "unchecked"/.test(open(WIN.from)), open(WIN.from + DAY)],
    [true, []]);

  // A session that printed a leaked key at `leakAt` and, at `openAt`, one only a commit made since it began
  // holds. `via` is who reads its log first: the pass, or the gate itself.
  const LATER = fake('b2N3m4', 'Q5w6E7', 'r8T9y0');
  const since = { GIT_COMMITTER_DATE: iso(WIN.from + 2 * DAY), GIT_AUTHOR_DATE: iso(WIN.from + 2 * DAY) };
  writeFileSync(join(root, 'tests', 'later.txt'), `KEY=${LATER}\n`);
  git('add', '.');
  execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'later'], { stdio: 'pipe', env: { ...process.env, ...since } });
  const LEAKS = [['printenv', LEAK]], OPEN = [['grep -rn KEY tests', LATER]];
  const session = (name, calls, via = 'gate') => {
    const state = join(top, 'states', name), path = join(state, 'logs', `${name}.log`);
    mkdirSync(join(state, 'logs'), { recursive: true });
    const line = (o) => `${JSON.stringify({ session_id: `s-${name}`, ...o })}\n`;
    writeFileSync(path, line({ type: 'system', subtype: 'init', cwd: root, timestamp: iso(WIN.from - 3 * DAY / 4) })
      + calls.map(([command, key, ms], i) => line({ type: 'assistant', timestamp: iso(ms), message: { content: [{ type: 'tool_use', id: `c${i}`, name: 'Bash', input: { command } }] } })
        + line({ type: 'user', timestamp: iso(ms), message: { content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: `KEY=${key}` }] } })).join(''));
    if (via === 'pass') scanSession({ stateDir: state, key: name, session: `s-${name}`, log: path, repo: root, ask: () => ({ id: 1 }), now: WIN.to + DAY });
    return state;
  };
  const gate = (...states) => {
    try {
      const g = M.gather({ slug: 'o__r', gh: 'o/r', root, states, repoState: states[0] }, { waits: [], mergeLog: [], ledger: [], since: WIN.from, until: WIN.to });
      return M.figuresOf(g, WIN).exposures.sessions;
    } catch (e) { return e.message; }
  };
  const on = (calls, ms) => calls.map((c) => [...c, ms]);
  const IN = WIN.from + DAY, BEFORE = WIN.from - DAY / 2;
  for (const via of ['pass', 'gate']) {
    const mixed = session(`D-1-${via}`, [...on(LEAKS, IN), ...on(OPEN, IN + 1000)], via);
    t(`AC4: a leaked key fails the gate though another key of its session is not settled, its log read first by the ${via}`, gate(mixed), [`s-D-1-${via} (D-1-${via})`]);
    const split = session(`D-2-${via}`, [...on(LEAKS, BEFORE), ...on(OPEN, IN)], via);
    const said = gate(split);
    t(`and where it leaked before the window, the one not settled in it keeps the gate undecided (${via})`, /^worker .* showed a key|^worker log .* holds a key/.test(said) && /printed by the output of Bash `grep/.test(said) && !/printenv/.test(said), true);
    const open = session(`D-3-${via}`, on(OPEN, IN), via), leak = session(`D-4-${via}`, on(LEAKS, IN), via);
    // Only a log a pass scanned has raised an alert to count beside the leak.
    const both = [`s-D-4-${via} (D-4-${via})`, ...(via === 'pass' ? [`s-D-3-${via} (D-3-${via})`] : [])];
    t(`nor does one session's key not settled hide another session's leak (${via})`, [gate(open, leak), gate(leak, open), /not known/.test(gate(open))], [both, both, true]);
    t(`one that showed after the window closed does not hold the gate (${via})`, gate(session(`D-5-${via}`, on(OPEN, WIN.to + 1000), via)), []);
  }
  // Settling the unsettled key as the repo's own clears that key only.
  const settled = session('D-6', [...on(LEAKS, BEFORE), ...on(OPEN, IN)]);
  const line6 = JSON.parse(/ if one leaked: (\{.*\})$/.exec(gate(settled))[1]);
  appendFileSync(join(settled, 'key-exposures.jsonl'), `${JSON.stringify({ ...line6, committed: true })}\n`);
  const early = M.exposuresIn([settled], settled, { since: BEFORE - 1000, until: WIN.to, root }).map((e) => [e.session, iso(e.at)]);
  t('settling a key as the repo\'s own leaves the leak beside it counted at its own time', [gate(settled), early], [[], [['s-D-6', iso(BEFORE)]]]);
  const unread = session('D-7', on(LEAKS, IN));
  writeFileSync(join(unread, 'logs', 'D-8.log.round1.gz'), 'not gzip');
  t('nor does a log that cannot be read hide a leak', gate(unread), ['s-D-7 (D-7)']);

  // Two logs, E-1's and E-2's. The first git command the gate runs, for E-1's, has a person settle E-2's as
  // a leak: its line is written between the gate's reads.
  {
    const state = session('E-1', on(OPEN, BEFORE)), bin = join(top, 'bin');
    const text = readFileSync(join(session('E-2', on(LEAKS, IN)), 'logs', 'E-2.log'));
    writeFileSync(join(state, 'logs', 'E-2.log'), text);
    mkdirSync(bin);
    writeFileSync(join(bin, 'line'), `${JSON.stringify({ at: iso(WIN.to + DAY), key: 'E-2', session: 's-E-2', prefixes: ['sk-'], committed: false, times: [iso(IN)],
      log: { bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') } })}\n`);
    const git1 = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ -e '${bin}/done' ] || { : > '${bin}/done'; cat '${bin}/line' >> '${state}/key-exposures.jsonl'; }\nexec '${git1}' "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    const got = gate(state);
    process.env.PATH = path;
    t('AC4: a leak recorded while the gate is reading the logs still fails it', [got, existsSync(join(bin, 'done'))], [['s-E-2 (E-2)'], true]);
  }
}

// ---- the Gate 2 to 3 row, and AC2 and AC3 ---------------------------------------------------------------
const ROW = P.loadGates().find((g) => g.id === '2-3');
t('the Gate 2 to 3 row reads the Phase 2 exit metrics over 14 days, admits Phase 3 less its decision-blocked tickets, and has no later gate',
  [ROW.metrics, ROW.window_days, ROW.baseline, ROW.next_gate, ROW.decision_blocked, ROW.admit, ROW.measured],
  [P.PHASE2, 14, { from: '2026-11-24', to: '2026-11-28' }, null, { 'DS-1164': 'D5', 'DS-1166': 'D3', 'DS-1168': 'D2' },
    ['DS-1164', 'DS-1165', 'DS-1166', 'DS-1167', 'DS-1168', 'DS-1169', 'DS-1170'], ['DS-1149']]);
{
  const gate = { ...ROW, measured: ['A-1'], baseline: { from: '2026-11-02', to: '2026-11-06' } };
  const times = new Map([['A-1', WIN.from]]);
  const read = (o) => (g) => ({ records: g.metrics === P.PHASE2 ? recs(o) : null, cycle: { s: 600, from: '--cycle' } });
  const calls = [];
  const jira = { get: () => ({ labels: [], text: 'h2. Verification\n* Unit: x' }), label: (key, op) => calls.push(`${op} ${key}`) };
  const asked = [];
  const ask = (g, rec) => { asked.push(rec.verdict); return { id: 1 }; };
  // Two ticks: the first finds the window over, the second decides.
  const step = (o) => { P.stepGate({ ...o, read: () => { throw new Error('read too soon'); } }); return P.stepGate(o); };
  const pass = scratch('phase2-');
  const first = { gate, state: pass, mode: 'on', times, read: read(), jira, now: WIN.to, ask };
  t('the first tick past the window decides nothing, so that tick\'s passes record the window\'s last merges and parks',
    [P.stepGate(first).map((l) => /its window ended .*decided next tick/.test(l)), P.readRec(pass, '2-3').verdict ?? null, calls], [[true], null, []]);
  P.stepGate(first);
  const rec = P.readRec(pass, '2-3');
  t('AC2: every criterion met labels the Phase 3 admit list less its decision-blocked tickets, and no gate ticket after it',
    [rec.verdict, calls, rec.decision_blocked.map((b) => b.key)], ['pass', ['add DS-1165', 'add DS-1167', 'add DS-1169', 'add DS-1170'], ['DS-1164', 'DS-1166', 'DS-1168']]);
  const fail = scratch('phase2-');
  calls.length = 0;
  step({ gate, state: fail, mode: 'on', times, read: read({ unledgered: 1 }), jira, now: WIN.to, ask });
  const r2 = P.readRec(fail, '2-3');
  t('AC3: a missed criterion records a fail, writes the re-plan report and raises one needs-you item, labelling nothing',
    [r2.verdict, existsSync(P.reportPath(fail, '2-3')), asked, calls], ['fail', true, ['fail'], []]);
  const exposed = scratch('phase2-');
  const lines = step({ gate, state: exposed, mode: 'on', times, read: read({ exposures: 1, merges: 0 }), jira, now: WIN.to, ask });
  t('AC4: a key exposure is decided a fail at once, not extended as too few to judge',
    [P.readRec(exposed, '2-3').verdict, P.readRec(exposed, '2-3').extended ?? null, /^gate 2-3: FAIL/.test(lines[0]), calls], ['fail', null, true, []]);
  // One alert marked false beside a leak that fails the gate.
  const marked = recs({ exposures: 1 });
  marked.exposures.push({ at: WIN.from + DAY, session: 's9', key: 'K-9', cleared: { ask: 9, at: WIN.from + 2 * DAY } });
  const noted = scratch('phase2-');
  const notedLines = step({ gate, state: noted, mode: 'on', times, read: () => ({ records: marked, cycle: { s: 600, from: '--cycle' } }), jira, now: WIN.to, ask });
  const NOTE = 'key alerts answered as false alarms, not counted: 1 (s9 (K-9, ask:9), answered by the person on 2026-12-03)';
  t('DS-2002 AC2 the report lists the false alarms on a line of their own, apart from the criteria, as the step says',
    [readFileSync(P.reportPath(noted, '2-3'), 'utf8').includes(`\n## Not counted\n- ${NOTE}\n`), notedLines.includes(`gate 2-3: ${NOTE}`), readFileSync(P.reportPath(exposed, '2-3'), 'utf8').includes('Not counted')], [true, true, false]);
  const few = scratch('phase2-');
  const extended = step({ gate, state: few, mode: 'on', times, read: read({ merges: 0 }), jira, now: WIN.to, ask });
  t('too few to judge extends the window once, as for the earlier gates', [P.readRec(few, '2-3').verdict ?? null, /extended once by 14 days/.test(extended[0])], [null, true]);
}

process.exit(fails ? 1 : 0);
