// suite: post-merge watch (reverts and a red default branch within the watch, recorded once)
// layer: L2
import { rmSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergedTickets, postMergeScan, postMergeDue, readPostMerge, revertedPr, landedPr, gitLog, ghRuns, ghLatest, postMergePath } from '../desk/bin/post-merge.mjs';
import { shipTargets, shipTimes, ghDeploys, shipReader, vercelProduction } from '../desk/bin/ship-times.mjs';
import { withOutcomes } from '../desk/bin/levers-evaluate.mjs';
import { scratch } from './scratch.mjs';
const shipRecords = (a) => { const r = shipReader(a); a.merges.forEach(r.judge); return r.done(); };
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-11-13T12:00:00Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const tmp = scratch('post-merge-');

// A fixture repo whose main holds each ticket's merge and, later, the reverts.
const repo = join(tmp, 'repo');
const git = (args, when) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', repo, ...args],
  { encoding: 'utf8', env: { ...process.env, ...(when ? { GIT_AUTHOR_DATE: `@${when / 1000} +0000`, GIT_COMMITTER_DATE: `@${when / 1000} +0000` } : {}) } });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
let n = 0;
const commit = (subject, when) => { writeFileSync(join(repo, 'f'), String(n++)); git(['add', 'f']); git(['commit', '-q', '-m', subject], when); return git(['rev-parse', 'HEAD']).trim(); };
const mergedA = NOW - 3 * 24 * H;
const mergedD = NOW - 15 * 24 * H;
const shaD = commit('feat: D (#4)', mergedD);
const shaC = commit('Merge pull request #3 from o/c', NOW - 80 * H);
const shaA = commit('feat: A (#1)', mergedA);
const revertA = commit('Revert "feat: A (#1)" (#9)', NOW - 2 * 24 * H);
const SHA_B = commit('Merge pull request #2 from o/b', NOW - 40 * H);
const shaP = commit('Merge pull request #50 from o/epic', NOW - 20 * H);
const revertD = commit('Revert "feat: D (#4)"', NOW - H);

const queue = { tickets: {
  'T-A': { merged_at: iso(mergedA), result: { pr: 1 } },
  'T-B': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 2, merge_commit: SHA_B } },
  'T-C': { merged_at: iso(NOW - 80 * H), result: { pr: 3 } },
  'T-D': { merged_at: iso(mergedD), result: { pr: 4 } },
  'T-E': { result: { pr: 5 } },
} };
// Each merge commit's runs: `runs(sha)` as the scan asks for them.
const runsAt = {
  [SHA_B]: [
    { id: 101, name: 'CI', url: 'https://example.com/r/101', conclusion: 'failure', created_at: iso(NOW - 30 * H), event: 'push', workflow_id: 9 },   // T-B +10h
    { id: 102, name: 'CI', url: 'https://example.com/r/102', conclusion: 'success', created_at: iso(NOW - 35 * H), event: 'push', workflow_id: 9 },   // T-B +5h, green
  ],
  [shaC]: [{ id: 103, name: 'CI', url: 'https://example.com/r/103', conclusion: 'failure', created_at: iso(NOW - 50 * H), event: 'push', workflow_id: 9 }],   // T-C +30h
};
const runs = (sha) => runsAt[sha] ?? [];
const log = (since) => gitLog(repo, 'main', since);

t('subject: a squash revert names its PR', revertedPr('Revert "feat: A (#1)" (#9)'), 1);
t('subject: a merge-commit revert names its PR', revertedPr('Revert "Merge pull request #12 from o/b"'), 12);
t('subject: a revert of a revert reverts nothing', revertedPr('Revert "Revert "feat: A (#1)""'), null);
t('subject: an ordinary commit reverts nothing', revertedPr('feat: A (#1)'), null);
t('subject: a squash merge lands its PR', landedPr('feat: A (#1)'), 1);
t('subject: a merge commit lands its PR', landedPr('Merge pull request #12 from o/b'), 12);
t('subject: a revert lands no PR', landedPr('Revert "feat: A (#1)" (#9)'), null);

const state = join(tmp, 'state');
const r1 = postMergeScan({ state, queue, log, runs, now: NOW });
const recs = readPostMerge(state);
const of = (ticket, kind) => recs.filter((r) => r.ticket === ticket && r.kind === kind);
t('AC1 ticket A gets one revert record', of('T-A', 'revert').length, 1);
t('AC1 naming the reverting commit', of('T-A', 'revert')[0]?.commit, revertA);
t('AC2 ticket B gets one red_main record', of('T-B', 'red_main').length, 1);
t('AC2 naming the run', of('T-B', 'red_main')[0]?.run?.id, 101);
t('AC3 a run failing 30 hours after ticket C merged records nothing', of('T-C', 'red_main').length, 0);
t('AC4 a PR merged 15 days ago and reverted today records nothing', recs.filter((r) => r.ticket === 'T-D').length, 0);
t('AC4 though the revert is on main', log(iso(mergedD)).some((c) => c.sha === revertD), true);
t('a ticket with no merge time is not watched', recs.filter((r) => r.ticket === 'T-E').length, 0);
// A scan writes an incomplete line as it starts, so a pass killed mid-scan still records it, and its result as it ends.
t('the scan is recorded complete', recs.filter((r) => r.kind === 'scan').map((r) => r.complete).join(), 'false,true');
t('the pass line names what was recorded', /T-A reverted by .*T-B red main in run 101/.test(r1.line), true);

const again = postMergeScan({ state, queue, log, runs, now: NOW + H });
t('a scan within a day of the last does not run', again.ran, false);
const before = readFileSync(postMergePath(state), 'utf8');
const r2 = postMergeScan({ state, queue, log, runs, now: NOW + 25 * H });
t('AC5 the next day\'s scan writes no second record', r2.written.length, 0);
t('AC5 only its scan lines are added', readFileSync(postMergePath(state), 'utf8').slice(before.length).trim().split('\n').map((l) => JSON.parse(l).kind).join(), 'scan,scan');

const state6 = join(tmp, 'state6');
const r6 = postMergeScan({ state: state6, queue, log, runs: () => { throw new Error('gh: HTTP 502'); }, now: NOW });
const recs6 = readPostMerge(state6);
t('AC6 an unreadable run list writes no red_main record', recs6.filter((r) => r.kind === 'red_main').length, 0);
t('AC6 and records the scan as incomplete', recs6.findLast((r) => r.kind === 'scan')?.complete, false);
t('AC6 saying why', /runs not read: #\d+ at [0-9a-f]{12}: gh: HTTP 502/.test(recs6.findLast((r) => r.kind === 'scan')?.why), true);
t('AC6 the revert is still recorded from the log', recs6.filter((r) => r.kind === 'revert').length, 1);
t('AC6 the pass line says the scan was incomplete', /scan incomplete/.test(r6.line), true);

let asked = null; const shas = [];
postMergeScan({ state: join(tmp, 'state7'), queue, log: (since) => { asked = since; return log(since); }, runs: (sha) => { shas.push(sha); return []; }, now: NOW });
t('the log is read from an hour before the earliest watched merge', asked, iso(mergedD - H));
t('each watched merge\'s runs are read on its merge commit: recorded, or found in the log by its PR', shas.sort().join(), [SHA_B, shaA, shaC, shaD].sort().join());

// A merge whose merge commit is neither recorded nor on the default branch: its runs are not read, and the scan says so.
const state10 = join(tmp, 'state10');
const lost = { tickets: { ...queue.tickets, 'T-F': { merged_at: iso(NOW - 10 * H), result: { pr: 6 } } } };
const r10 = postMergeScan({ state: state10, queue: lost, log, runs, now: NOW });
t('a merge with no merge commit found leaves the scan incomplete, naming its PR', readPostMerge(state10).findLast((r) => r.kind === 'scan')?.why, 'default-branch runs not read: #6: no merge commit on the default branch');
t('the other merges\' runs are still read', r10.written.filter((r) => r.kind === 'red_main').map((r) => r.ticket).join(), 'T-B');
// A ticket done by another ticket's PR keeps that merge's time beside its own PR, which closed unmerged:
// it has no merge commit to find, whether or not its status was read since the close.
const closed = (key, pr_status) => {
  const at = join(tmp, key);
  postMergeScan({ state: at, queue: { tickets: { ...queue.tickets, 'T-G': { merged_at: iso(NOW - 10 * H), done_by: { pr: 1 }, pr_status } } }, log, runs, now: NOW });
  return readPostMerge(at).findLast((r) => r.kind === 'scan')?.complete;
};
t('DS-1619 AC7 a ticket done by another PR, its own closed, leaves the scan complete', closed('closed', { pr: 6, state: 'CLOSED' }), true);
t('DS-1619 AC7 and so does one whose status was last read open', closed('open', { pr: 6, state: 'OPEN' }), true);
// A ticket whose own PR merged keeps that merge watched whatever its current PR's status last read.
const mergeOf = (t) => mergedTickets({ tickets: { 'T-H': { merged_at: iso(mergedA), ...t } } }).map((m) => [m.pr, m.own, m.base]);
const shut = (pr) => ({ pr, state: 'CLOSED', base: 'main' });
t('DS-1619 a reworked ticket whose later PR closed unmerged is watched on the PR that merged', JSON.stringify([mergeOf({ merged_pr: [1], result: { pr: 9 }, pr_status: shut(9) }), mergeOf({ merged_pr: [1, 8], merge: { pr: 1, base: 'main' }, pr_status: shut(9) })]), JSON.stringify([[[1, null, null]], [[1, null, 'main']]]));
t('DS-1619 and so is a PR read closed before its recorded merge', JSON.stringify(mergeOf({ merge: { pr: 1 }, result: { pr: 1 }, pr_status: shut(1) })), JSON.stringify([[1, null, 'main']]));
t('DS-1619 one closed with no merge of its own recorded is still looked for, so the scan says it is not found', JSON.stringify(mergeOf({ result: { pr: 6 }, pr_status: shut(6) })), JSON.stringify([[6, null, 'main']]));
t('DS-1619 a ticket done by another PR after an earlier merge of its own is watched on its own', JSON.stringify(mergeOf({ merged_pr: [1], done_by: { pr: 3 }, pr_status: shut(9) })), JSON.stringify([[1, null, null]]));
const rework = join(tmp, 'rework');
const afterRework = postMergeScan({ state: rework, queue: { tickets: { 'T-A': { merged_at: iso(mergedA), merged_pr: [1], result: { pr: 9 }, pr_status: shut(9) } } }, log, runs, now: NOW });
t('DS-1619 a revert of its merge is still recorded after the rework PR closed', afterRework.written.filter((r) => r.kind === 'revert').map((r) => `${r.ticket}#${r.pr}`).join(), 'T-A#1');
// The scan after one that could not read a source is complete, and the batch's rows read it so.
const rowsAt = () => withOutcomes([{ key: 'T-A', batch: 'b', state: 'done', merged_at: iso(mergedA) }], [{ name: 'b', state: state6 }], NOW).rows[0];
const names = (r) => (r.outcome_missing ?? []).filter((m) => m.includes('post-merge.jsonl')).length;
t('DS-1619 AC7 a batch whose latest scan could not read a source is named missing', [names(rowsAt()), rowsAt().post_merge].join(), '1,');
postMergeScan({ state: state6, queue, log, runs, now: NOW + 25 * H });
t('DS-1619 AC7 the next scan reads every source and is recorded complete', readPostMerge(state6).findLast((r) => r.kind === 'scan')?.complete, true);
t('DS-1619 AC7 and the batch\'s rows are no longer named missing for post-merge', [names(rowsAt()), rowsAt().post_merge].join(), '0,1');
const state11 = join(tmp, 'state11');
postMergeScan({ state: state11, queue, log, runs: (sha) => { if (sha === shaC) throw new Error('gh: HTTP 502'); return runs(sha); }, now: NOW });
t('one merge\'s runs not read is said with its PR and commit', readPostMerge(state11).findLast((r) => r.kind === 'scan')?.why, `default-branch runs not read: #3 at ${shaC.slice(0, 12)}: gh: HTTP 502`);

// A batch child merged into its epic branch: its own merge commit is not on the default branch, so its runs
// are read on the promotion PR's merge commit, from when that merged.
const EPIC = 'e'.repeat(40);
const child = (promotion) => ({ promotion, tickets: { 'T-K': { merged_at: iso(NOW - 30 * H), pr_status: { pr: 7, base: 'epic', merge_commit: EPIC } } } });
const atP = { [shaP]: [{ id: 701, name: 'CI', url: 'https://example.com/r/701', conclusion: 'failure', created_at: iso(NOW - 19 * H), event: 'push', workflow_id: 9 }] };
const asked13 = [];
const r13 = postMergeScan({ state: join(tmp, 'state13'), queue: child({ pr: 50, merged_at: iso(NOW - 20 * H), merge_commit: shaP }), log, runs: (sha) => { asked13.push(sha); return atP[sha] ?? []; }, branch: 'main', now: NOW });
t('a promoted batch child\'s runs are read on the promotion\'s merge commit, not its own', asked13.join(), shaP);
t('and a failure there within a day of the promotion is the child\'s', r13.written.map((r) => `${r.ticket} ${r.run.id}`).join(), 'T-K 701');
const asked14 = [];
postMergeScan({ state: join(tmp, 'state14'), queue: child({ pr: 50, merged_at: iso(NOW - 20 * H) }), log, runs: (sha) => { asked14.push(sha); return []; }, branch: 'main', now: NOW });
t('with no promotion merge commit recorded, it is found in the log by the promotion PR', asked14.join(), shaP);
const state15 = join(tmp, 'state15');
const r15 = postMergeScan({ state: state15, queue: child(undefined), log, runs: () => { throw new Error('read'); }, branch: 'main', now: NOW });
t('a batch child not promoted yet is not on the default branch: nothing read, the scan complete', `${r15.written.length} ${readPostMerge(state15).findLast((r) => r.kind === 'scan')?.complete}`, '0 true');
const state16 = join(tmp, 'state16');
postMergeScan({ state: state16, queue: { tickets: { 'T-M': { merged_at: iso(NOW - 10 * H), pr_status: { pr: 8, base: 'main', merge_commit: EPIC } } } }, log, runs: () => [], branch: 'main', now: NOW });
t('a recorded merge commit that is not on the default branch is not read as one: the scan says so', readPostMerge(state16).findLast((r) => r.kind === 'scan')?.why, 'default-branch runs not read: #8: no merge commit on the default branch');

// A merge-commit promotion: main reaches the child's own epic-branch commit through the merge, but the
// child's code landed on main with the promotion's merge commit, so that is where its runs are read.
const repo2 = join(tmp, 'repo2');
const g2 = (args, when) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', repo2, ...args],
  { encoding: 'utf8', env: { ...process.env, ...(when ? { GIT_AUTHOR_DATE: `@${when / 1000} +0000`, GIT_COMMITTER_DATE: `@${when / 1000} +0000` } : {}) } });
execFileSync('git', ['init', '-q', '-b', 'main', repo2]);
const c2 = (subject, when, file = 'f') => { writeFileSync(join(repo2, file), String(n++)); g2(['add', file]); g2(['commit', '-q', '-m', subject], when); return g2(['rev-parse', 'HEAD']).trim(); };
c2('base', NOW - 40 * H);
g2(['checkout', '-q', '-b', 'epic']);
const kOwn = c2('feat: K (#7)', NOW - 30 * H);
c2('Revert "feat: Z (#3)"', NOW - 29 * H);
g2(['checkout', '-q', 'main']);
g2(['merge', '-q', '--no-ff', '-m', 'Merge pull request #50 from o/epic', 'epic'], NOW - 20 * H);
const kPromo = g2(['rev-parse', 'HEAD']).trim();
const log2 = (since) => gitLog(repo2, 'main', since);
t('the log reaches the child\'s own commit, not marked as main\'s own', log2(iso(NOW - 41 * H)).find((c) => c.sha === kOwn)?.first, false);
const asked17 = [];
postMergeScan({ state: join(tmp, 'state17'), queue: { promotion: { pr: 50, merged_at: iso(NOW - 20 * H), merge_commit: kPromo }, tickets: { 'T-K': { merged_at: iso(NOW - 30 * H), pr_status: { pr: 7, base: 'epic', merge_commit: kOwn } } } }, log: log2, runs: (sha) => { asked17.push(sha); return []; }, branch: 'main', now: NOW });
t('so the runs are read on the promotion\'s merge commit', asked17.join(), kPromo);
// A batch with its own base, scanned on the repo's default branch as the pass scans it. A sync that merged
// the base into a HEAD cut from main, pushed as the base, has put the base's PR merges off its first-parent
// line. Before the promotion they are not on main yet, so nothing is read and the scan is complete; after
// it, each is read on the promotion's merge commit. A ticket merged straight to main is read as before.
g2(['checkout', '-q', '-b', 'feat']);
g2(['checkout', '-q', '-b', 'pr60']);
c2('feat: L', NOW - 12 * H, 'feat-file');
g2(['checkout', '-q', 'feat']);
g2(['merge', '-q', '--no-ff', '-m', 'Merge pull request #60 from o/pr60', 'pr60'], NOW - 11 * H);
const lOwn = g2(['rev-parse', 'HEAD']).trim();
g2(['checkout', '-q', '-b', 'pr61']);
c2('feat: N', NOW - 10 * H, 'feat-file');
g2(['checkout', '-q', 'feat']);
g2(['merge', '-q', '--no-ff', '-m', 'Merge pull request #61 from o/pr61', 'pr61'], NOW - 9 * H);
g2(['checkout', '-q', 'main']);
const oOwn = c2('fix: on main (#70)', NOW - 8 * H);
g2(['checkout', '-q', '-b', 'sync']);
g2(['merge', '-q', '--no-ff', '-m', "Merge remote-tracking branch 'origin/feat' into HEAD", 'feat'], NOW - 7 * H);
g2(['branch', '-q', '-f', 'feat', 'sync']);
g2(['checkout', '-q', 'main']);
t('the base\'s own PR merge is off its first-parent line after the sync', gitLog(repo2, 'feat', iso(NOW - 13 * H)).find((c) => c.sha === lOwn)?.first, false);
const baseTickets = {
  'T-L': { merged_at: iso(NOW - 11 * H), pr_status: { pr: 60, base: 'feat', merge_commit: lOwn } },
  'T-N': { merged_at: iso(NOW - 9 * H), pr_status: { pr: 61, base: 'feat' } },
  'T-O': { merged_at: iso(NOW - 8 * H), pr_status: { pr: 70, base: 'main' } },
};
const asked25 = [];
const state25 = join(tmp, 'state25');
postMergeScan({ state: state25, queue: { tickets: baseTickets }, log: log2, runs: (sha) => { asked25.push(sha); return []; }, branch: 'main', now: NOW });
t('DS-1326 AC1 a batch base\'s unpromoted merges are not read on main, and the scan is recorded complete', `${asked25.join()} ${readPostMerge(state25).findLast((r) => r.kind === 'scan')?.complete}`, `${oOwn} true`);
g2(['merge', '-q', '--no-ff', '-m', 'Merge pull request #80 from o/feat', 'feat'], NOW - 6 * H);
const fPromo = g2(['rev-parse', 'HEAD']).trim();
const asked26 = [];
const state26 = join(tmp, 'state26');
postMergeScan({ state: state26, queue: { promotion: { pr: 80, merged_at: iso(NOW - 6 * H) }, tickets: baseTickets }, log: log2, runs: (sha) => { asked26.push(sha); return []; }, branch: 'main', now: NOW });
t('DS-1326 AC1 once promoted, each is read on the promotion\'s merge commit, and the scan is complete', `${asked26.join()} ${readPostMerge(state26).findLast((r) => r.kind === 'scan')?.complete}`, `${fPromo},${fPromo},${oOwn} true`);
t('DS-1326 AC2 a ticket merged to the default branch is read on its own commit there', asked26.at(-1), oOwn);
const r18 = postMergeScan({ state: join(tmp, 'state18'), queue: { tickets: { 'T-Z': { merged_at: iso(NOW - 35 * H), result: { pr: 3 } } } }, log: log2, runs: () => [], now: NOW });
t('a revert inside a merged branch is still read', r18.written.filter((r) => r.kind === 'revert').map((r) => r.ticket).join(), 'T-Z');

// A busy default branch: 1,200 runs in the window, two of them on the watched merge's commit. The API is
// asked for that commit's runs only, so the watch reads them whole and records the failure.
const busy = Array.from({ length: 1200 }, (_, i) => ({ id: 5000 + i, name: 'CI', html_url: `https://example.com/r/${5000 + i}`, conclusion: 'failure', created_at: iso(NOW - 30 * H + i * 1000), event: 'push', head_sha: i % 600 === 7 ? SHA_B : 'f'.repeat(40), head_branch: 'main' }));
const calls = [];
const api = (args) => {
  calls.push(args.join(' '));
  const u = new URL(`https://api.github.com/${args[1]}`);
  const hit = busy.filter((r) => r.head_sha === u.searchParams.get('head_sha') && r.head_branch === u.searchParams.get('branch') && r.event === u.searchParams.get('event'));
  const per = Number(u.searchParams.get('per_page'));
  return JSON.stringify({ total_count: hit.length, workflow_runs: hit.slice(0, per) });
};
const state12 = join(tmp, 'state12');
const r12 = postMergeScan({ state: state12, queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs: (sha) => ghRuns('o/r', 'main', sha, api), now: NOW });
t('with 1,200 runs on the branch, the watched merge\'s failed runs are recorded', r12.written.map((r) => r.run.id).join(), '5007,5607');
t('and the scan is complete', readPostMerge(state12).findLast((r) => r.kind === 'scan')?.complete, true);
t('the pass line names them', r12.line, 'post-merge watch: T-B red main in run 5007, T-B red main in run 5607');
t('one API call, for that commit\'s push runs on the default branch', calls.join('|'), `api repos/o/r/actions/runs?head_sha=${SHA_B}&branch=main&event=push&per_page=100`);
const many = (args) => JSON.stringify({ total_count: 150, workflow_runs: busy.slice(0, 100) });
let threw = null; try { ghRuns('o/r', 'main', SHA_B, many); } catch (e) { threw = e.message; }
t('a commit with more runs than one page throws rather than read as complete', threw, `150 runs on ${SHA_B.slice(0, 12)}, more than one page read`);

// Only a push run on the merge commit is the merge's: a scheduled job, a workflow_run deploy, or a push
// run from before the merge landed on that commit is not.
const atS = { [SHA_B]: [
  { id: 801, name: 'parity', url: 'https://example.com/r/801', conclusion: 'failure', created_at: iso(NOW - 30 * H), event: 'schedule', workflow_id: 21 },
  { id: 802, name: 'deploy', url: 'https://example.com/r/802', conclusion: 'failure', created_at: iso(NOW - 30 * H), event: 'workflow_run', workflow_id: 22 },
  { id: 803, name: 'CI', url: 'https://example.com/r/803', conclusion: 'failure', created_at: iso(NOW - 41 * H), event: 'push', workflow_id: 9 },
] };
const r19 = postMergeScan({ state: join(tmp, 'state19'), queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs: (sha) => atS[sha] ?? [], now: NOW });
t('a scheduled red run, a workflow_run red run and a push run from before the merge are not the merge\'s', r19.written.length, 0);

// A failure its workflow has since gone green on, in a later push run on the default branch, is recovered.
const green = (id, ago) => ({ id, url: `https://example.com/r/${id}`, conclusion: 'success', created_at: iso(NOW - ago * H) });
const asked20 = [];
const r20 = postMergeScan({ state: join(tmp, 'state20'), queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, latest: (wf) => { asked20.push(wf); return green(150, 20); }, now: NOW });
t('a red run whose workflow is green on a later push run is recorded as recovered, not red', r20.written.map((r) => `${r.kind} ${r.run.id} ${r.green?.id}`).join(), 'red_recovered 101 150');
t('the newest run is asked for on the failed run\'s workflow', asked20.join(), '9');
t('the pass line says it has since gone green', r20.line, 'post-merge watch: T-B red main in run 101, since green in run 150');
const r21 = postMergeScan({ state: join(tmp, 'state21'), queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, latest: () => green(99, 31), now: NOW });
t('a green run from before the failure is no recovery', r21.written.map((r) => r.kind).join(), 'red_main');
const r22 = postMergeScan({ state: join(tmp, 'state22'), queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, latest: () => ({ ...green(151, 20), conclusion: 'failure' }), now: NOW });
t('a later run that is red too is no recovery', r22.written.map((r) => r.kind).join(), 'red_main');
// The next day's scan finds the workflow green since: the red_main already recorded gets its recovery.
const state23 = join(tmp, 'state23');
postMergeScan({ state: state23, queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, now: NOW });
const r23 = postMergeScan({ state: state23, queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, latest: () => green(152, 2), now: NOW + 25 * H });
t('a red main recorded before its workflow went green gets a recovered record later', `${readPostMerge(state23).filter((r) => r.kind !== 'scan').map((r) => r.kind).join()} ${r23.written.length}`, 'red_main,red_recovered 1');
const state24 = join(tmp, 'state24');
const r24 = postMergeScan({ state: state24, queue: { tickets: { 'T-B': queue.tickets['T-B'] } }, log, runs, latest: () => { throw new Error('gh: HTTP 502'); }, now: NOW });
t('a workflow whose later runs cannot be read keeps the red record and leaves the scan incomplete', `${r24.written.map((r) => r.kind).join()} ${readPostMerge(state24).findLast((r) => r.kind === 'scan')?.why}`, 'red_main later runs not read: workflow 9: gh: HTTP 502');
const latestCalls = [];
const l25 = ghLatest('o/r', 'main', 9, (args) => { latestCalls.push(args.join(' ')); return JSON.stringify({ workflow_runs: [{ id: 160, html_url: 'u', conclusion: 'success', created_at: iso(NOW) }] }); });
t('the newest run is read as one completed push run of that workflow on the default branch', `${latestCalls.join()} ${l25.id}`, 'api repos/o/r/actions/workflows/9/runs?branch=main&event=push&status=completed&per_page=1 160');

// A page of runs larger than spawnSync's 1 MiB default is read whole through gh.
const ghDir = join(tmp, 'gh-bin');
mkdirSync(ghDir);
writeFileSync(join(ghDir, 'gh'), `#!/bin/sh\nexec node -e 'const r = Array.from({ length: 100 }, (_, i) => ({ id: i, name: "CI", html_url: "u", conclusion: "success", created_at: "2026-11-12T00:00:00Z", event: "push", workflow_id: 9, pad: "x".repeat(30000) })); process.stdout.write(JSON.stringify({ total_count: 100, workflow_runs: r }))'\n`);
chmodSync(join(ghDir, 'gh'), 0o755);
const pathWas = process.env.PATH;
process.env.PATH = `${ghDir}:${pathWas}`;
let big = null; try { big = ghRuns('o/r', 'main', SHA_B).length; } catch (e) { big = e.code ?? e.message; }
process.env.PATH = pathWas;
t('a 3 MB page of runs is read, not ended by ENOBUFS', big, 100);

// The supervisor runs a pass on an idle batch when a scan falls due, so the watch outlives the batch's last pass.
t('a scan is due with no scan yet and a merge watched', postMergeDue({ state: join(tmp, 'state8'), queue, now: NOW }), true);
t('a scan is not due within a day of the last', postMergeDue({ state, queue, now: NOW + 26 * H }), false);
t('a scan is due a day after the last', postMergeDue({ state, queue, now: NOW + 50 * H }), true);
t('a scan is not due once every merge is past the watch', postMergeDue({ state, queue, now: mergedA + 17 * 24 * H }), false);
const childQ = (promotion) => ({ base: 'epic/x', ...(promotion ? { promotion } : {}), tickets: { 'T-C': { key: 'T-C', state: 'done', merged_at: iso(mergedA), result: { pr: 3 } } } });
t('DS-1166: a batch child promoted late is watched from its promotion', postMergeDue({ state: join(tmp, 'state8c'), queue: childQ({ pr: 50, merged_at: iso(mergedA + 16 * 24 * H) }), now: mergedA + 20 * 24 * H }), true);
t('DS-1166: and an unpromoted one past its merge\'s watch is not', postMergeDue({ state: join(tmp, 'state8d'), queue: childQ(null), now: mergedA + 20 * 24 * H }), false);
const reworked = childQ({ pr: 51, merged_at: iso(mergedA + 30 * 24 * H), merged: [{ pr: 50, merged_at: iso(mergedA + 24 * H) }] });
reworked.tickets['T-C'].pr_status = { pr: 3, merged_at: iso(mergedA + 25 * 24 * H) };
t('DS-1166: a child reworked after an old promotion is watched from the promotion that carried its rework', postMergeDue({ state: join(tmp, 'state8e'), queue: reworked, now: mergedA + 35 * 24 * H }), true);
// A ticket on the default branch whose later PR merged long after its first: watched from that PR's merge.
const later = { tickets: { 'T-L': { key: 'T-L', state: 'done', merged_at: iso(mergedA), result: { pr: 4 }, merge: { pr: 4, at: iso(mergedA + 30 * 24 * H) } } } };
t('DS-1166: a later PR merged straight to the default branch is watched from its own merge', postMergeDue({ state: join(tmp, 'state8f'), queue: later, now: mergedA + 35 * 24 * H }), true);
const earlier = { tickets: { 'T-L': { ...later.tickets['T-L'], merge: { pr: 3, at: iso(mergedA + 30 * 24 * H) } } } };
t('DS-1166: but not from a merge recorded for another PR', postMergeDue({ state: join(tmp, 'state8g'), queue: earlier, now: mergedA + 35 * 24 * H }), false);

// A merged ticket is archived within a pass of its merge (queue-store.mjs archiveDone): it is still watched.
const { attachArchive, archiveDone } = await import('../desk/bin/queue-store.mjs');
const qf = join(tmp, 'queue.json');
const live = { tickets: { 'T-A': { key: 'T-A', state: 'done', merged_at: iso(mergedA), result: { pr: 1 } } } };
const movedA = archiveDone(qf, live);
writeFileSync(qf, JSON.stringify(live));
const archivedQueue = attachArchive(JSON.parse(readFileSync(qf, 'utf8')), qf);
t('the ticket was archived, out of the live tickets', `${movedA} ${Object.keys(archivedQueue.tickets).length}`, 'T-A 0');
t('a scan is due for an archived merge', postMergeDue({ state: join(tmp, 'state9'), queue: archivedQueue, now: NOW }), true);
postMergeScan({ state: join(tmp, 'state9'), queue: archivedQueue, log, runs: () => [], now: NOW });
t('an archived ticket\'s revert inside the watch is recorded', readPostMerge(join(tmp, 'state9')).filter((r) => r.kind === 'revert').map((r) => r.ticket).join(), 'T-A');

// A PR recorded on two tickets (a shipped-elsewhere PR and the merge driver's record): its revert is each one's.
const shared = { tickets: { 'T-A': { merged_at: iso(mergedA), result: { pr: 1 } }, 'T-F': { merged_at: iso(mergedA), pr_status: { pr: 1 } } } };
// Each scan below has its own state directory (`own-*`): a scan runs once a day per directory.
const revertsOf = (s) => readPostMerge(join(tmp, s)).filter((r) => r.kind === 'revert').map((r) => r.ticket).sort().join();
const scanOf = (s) => readPostMerge(join(tmp, s)).findLast((r) => r.kind === 'scan');
postMergeScan({ state: join(tmp, 'own-shared'), queue: shared, log, runs: () => [], now: NOW });
t('a revert of a PR on two tickets is recorded on both', revertsOf('own-shared'), 'T-A,T-F');

// A ticket done on another repo's PR #1 (needs-you's elsewhereDone keeps that PR's url) is not this repo's #1.
const foreign = { tickets: { ...shared.tickets, 'T-G': { merged_at: iso(mergedA), result: { pr: 1 }, pr_status: { pr: 1, state: 'MERGED', url: 'https://github.com/o/other/pull/1' } } } };
postMergeScan({ state: join(tmp, 'own-foreign'), queue: foreign, repo: 'O/Here', log, runs: () => [], now: NOW });
t('another repo\'s PR of the same number gets no revert record', revertsOf('own-foreign'), 'T-A,T-F');
const local = { tickets: { 'T-H': { merged_at: iso(mergedA), pr_status: { pr: 1, url: 'https://github.com/o/here/pull/1' } } } };
postMergeScan({ state: join(tmp, 'own-local'), queue: local, repo: 'O/Here', log, runs: () => [], now: NOW });
t('this repo\'s PR, its url spelt in another case, still gets its revert record', revertsOf('own-local'), 'T-H');

// Renamed from O/Old to O/Here: T-I's #1 merged before the rename (its url names O/Old), T-H's after it
// (O/Here), and T-G's #1 is another repo's. GitHub resolves either name of this repo to O/Here.
const renamed = { tickets: { ...local.tickets, 'T-G': foreign.tickets['T-G'],
  'T-I': { merged_at: iso(mergedA), pr_status: { pr: 1, url: 'https://github.com/O/Old/pull/1' } } } };
const github = { 'o/old': 'https://github.com/O/Here\n', 'o/here': 'https://github.com/O/Here\n', 'o/other': 'https://github.com/o/other\n' };
const lookedUp = [];
const resolveRepo = (name) => { lookedUp.push(name); return github[name.toLowerCase()]; };
const rOld = postMergeScan({ state: join(tmp, 'own-renamed-old'), queue: renamed, repo: 'O/Old', resolveRepo, log, runs: () => [], now: NOW });
t('after a rename with origin on the old name, both names\' tickets get their revert record, another repo\'s #1 none', revertsOf('own-renamed-old'), 'T-H,T-I');
t('after a rename, the scan is complete', scanOf('own-renamed-old')?.complete, true);
t('after a rename, the pass line names the revert', /T-H reverted by/.test(rOld.line), true);
t('each name is looked up on GitHub once a scan', lookedUp.map((n) => n.toLowerCase()).sort().join(), 'o/here,o/old,o/other');
postMergeScan({ state: join(tmp, 'own-renamed-new'), queue: renamed, repo: 'O/Here', resolveRepo, log, runs: () => [], now: NOW });
t('after a rename with origin moved to the new name, a ticket merged under the old name keeps its revert record', revertsOf('own-renamed-new'), 'T-H,T-I');
const rUnread = postMergeScan({ state: join(tmp, 'own-unread'), queue: renamed, repo: 'O/Old', resolveRepo: () => { throw new Error('gh: HTTP 502'); }, log, runs: () => [], now: NOW });
t('with GitHub unread, a ticket is judged by its url\'s spelling', revertsOf('own-unread'), 'T-I');
t('with GitHub unread, the scan is incomplete', scanOf('own-unread')?.complete, false);
t('saying which name was judged by its spelling', /not looked up on GitHub, so judged by that name: gh: HTTP 502/.test(scanOf('own-unread')?.why), true);
t('and the pass line says so', /scan incomplete/.test(rUnread.line), true);
const notAsked = [];
postMergeScan({ state: join(tmp, 'own-spelt'), queue: local, repo: 'O/Here', resolveRepo: (n) => { notAsked.push(n); return github[n.toLowerCase()]; }, log, runs: () => [], now: NOW });
t('with every url on origin\'s spelling, GitHub is not asked', notAsked.join(), '');

// When a merge shipped, from deployment records alone (ship-times.mjs). `gh` answers as GitHub's API does:
// `world` is { <environment>: [deployments, each with its statuses oldest first] }.
const dep = (id, sha, hoursAgo, states, extra = {}) => ({ id, sha, created_at: iso(NOW - hoursAgo * H), url: `https://api.github.com/repos/o/r/deployments/${id}`,
  statuses: states.map((state, i) => ({ id: id * 10 + i, state, created_at: iso(NOW - hoursAgo * H + (i + 1) * 60_000), log_url: `https://example.com/deploy/${id}`, ...extra })) });
const ghOf = (world) => (args) => {
  const u = new URL(`https://api.github.com/${args[1]}`);
  const all = Object.entries(world).flatMap(([env, list]) => list.map((d) => ({ ...d, environment: env })));
  if (u.pathname.endsWith('/environments')) return JSON.stringify({ environments: Object.keys(world).map((name) => ({ name })) });
  const one = /\/deployments\/(\d+)\/statuses$/.exec(u.pathname);
  if (one) return JSON.stringify([...all.find((d) => d.id === Number(one[1])).statuses].reverse());
  return JSON.stringify(all.filter((d) => d.environment === u.searchParams.get('environment')).map(({ statuses, ...d }) => d));
};
const shipped = { tickets: { 'T-B': queue.tickets['T-B'] } };
const shipScan = (name, world, { at = NOW, gh = ghOf(world), targets = ['prod', 'staging'], production = null } = {}) => {
  const state = join(tmp, name);
  const r = postMergeScan({ state, queue: shipped, log, runs: () => [{ id: 900, name: 'Deploy', url: 'u', conclusion: 'success', created_at: iso(NOW - 39 * H), event: 'push', workflow_id: 5 }],
    targets, deploys: ghDeploys('o/r', repo, gh, { production }), now: at });
  const recs = readPostMerge(state);
  return { ...r, recs, scan: recs.filter((x) => x.kind === 'scan').at(-1), times: shipTimes(recs, 'T-B', 2), ships: r.written.filter((x) => x.kind === 'shipped') };
};

// GitHub deployments, as a workflow writes them.
const gha = { production: [dep(1, SHA_B, 38, ['in_progress', 'success'])], staging: [dep(2, shaP, 19, ['success'])] };
const s1 = shipScan('ship-github', gha);
t('DS-1165 AC1 a successful production deployment holding the merge records prod_at', s1.times.prod_at, iso(NOW - 38 * H + 120_000));
t('DS-1165 AC1 with a link to that deployment', s1.times.prod_url, 'https://example.com/deploy/1');
t('DS-1165 AC2 the staging one records staging_at', s1.times.staging_at, iso(NOW - 19 * H + 60_000));
t('DS-1165 AC2 with its link', s1.times.staging_url, 'https://example.com/deploy/2');
t('DS-1165 the pass line names both', /T-B on production at .*T-B on staging at /.test(s1.line), true);
t('DS-1165 a later scan records neither again', shipScan('ship-github', gha, { at: NOW + 25 * H }).ships.length, 0);
t('DS-1165 a time recorded for one PR is not another PR\'s', JSON.stringify(shipTimes(s1.recs, 'T-B', 77)), '{}');

// Vercel's GitHub integration: its environment names, a link in target_url, and superseded deployments made inactive.
const vercel = (list) => ({ 'Production – web': list, Preview: [dep(30, SHA_B, 39, ['success'])] });
const link = { log_url: '', target_url: 'https://web-abc.vercel.app' };
const s2 = shipScan('ship-vercel', vercel([dep(12, revertD, 0.5, ['success'], link), dep(11, SHA_B, 38, ['success', 'inactive'], link), dep(10, shaC, 50, ['success', 'inactive'], link)]));
t('DS-1165 AC1 a Vercel production deployment records prod_at at the first that held the merge', s2.times.prod_at, iso(NOW - 38 * H + 60_000));
t('DS-1165 AC1 with the Vercel link', s2.times.prod_url, 'https://web-abc.vercel.app');
t('DS-1165 a preview deployment is neither target', s2.times.staging_at, undefined);
t('DS-1165 and the missing staging record is logged', /no staging time for T-B: no deployment record on a staging environment/.test(s2.line), true);

const s3 = shipScan('ship-none', {});
t('DS-1165 AC3 a green deploy run with no deployment record records nothing', s3.ships.length, 0);
t('DS-1165 AC3 and the reason is logged', s3.scan.unshipped?.map((u) => `${u.target} ${u.tickets} ${u.why}`).join('; '),
  'prod T-B no deployment record on a production environment (a workflow run is not one); staging T-B no deployment record on a staging environment (a workflow run is not one)');
t('DS-1165 AC3 on the pass line too', /no production time for T-B: .*workflow run is not one/.test(s3.line), true);

const prodOnly = (name, list, o) => shipScan(name, { production: list }, { targets: ['prod'], ...o });
t('DS-1165 AC4 a failed deployment does not count', prodOnly('ship-failed', [dep(1, SHA_B, 38, ['in_progress', 'failure'])]).ships.length, 0);
t('DS-1165 AC4 nor one that failed after succeeding', prodOnly('ship-failed-late', [dep(1, SHA_B, 38, ['success', 'failure'])]).ships.length, 0);
const rolled = [dep(2, shaC, 10, ['success']), dep(1, SHA_B, 38, ['success', 'inactive'])];
t('DS-1165 AC4 a deployment rolled back to an older commit does not count', prodOnly('ship-rolled', rolled).ships.length, 0);
t('DS-1165 AC4 nor one made inactive with nothing newer', prodOnly('ship-inactive', [dep(1, SHA_B, 38, ['success', 'inactive'])]).ships.length, 0);
t('DS-1165 a failed deploy after a good one leaves the good one live', prodOnly('ship-then-failed', [dep(2, shaP, 10, ['failure']), dep(1, SHA_B, 38, ['success'])]).times.prod_url, 'https://example.com/deploy/1');
t('DS-1165 a redeploy after a rollback ships at the redeploy', prodOnly('ship-again', [dep(3, shaP, 5, ['success']), ...rolled]).times.prod_url, 'https://example.com/deploy/3');
prodOnly('ship-later-rolled', [dep(1, SHA_B, 38, ['success'])]);
const s4 = prodOnly('ship-later-rolled', rolled, { at: NOW + 25 * H });
t('DS-1165 AC4 a recorded time is withdrawn when the deployment is rolled back', `${s4.written.map((r) => r.kind)} ${s4.times.prod_at}`, 'rolled_back undefined');
t('DS-1165 AC4 saying so', /T-B rolled back from production/.test(s4.line), true);
const s5 = prodOnly('ship-later-rolled', [], { at: NOW + 50 * H });
t('DS-1165 a read with no deployment records nothing further', s5.written.length, 0);
prodOnly('ship-redeployed', [dep(1, SHA_B, 38, ['success'])]);
const redeployed = [dep(3, shaP, 5, ['success']), ...rolled];
const s9 = prodOnly('ship-redeployed', redeployed, { at: NOW + 25 * H });
// A shipped merge is not walked back again (DS-1405 AC3): a rollback no scan saw, redeployed, keeps the first evidence.
t('DS-1405 AC3 a rollback and redeploy between two scans keeps the kept evidence', `${s9.written.length} ${s9.times.prod_url}`, '0 https://example.com/deploy/1');
t('DS-1165 and nothing is recorded later either', prodOnly('ship-redeployed', redeployed, { at: NOW + 50 * H }).ships.length, 0);

// Vercel's instant rollback and promote leave GitHub as it was: only the project's production target,
// read from Vercel (stubbed here), says where it points.
{
  const bot = (d) => ({ ...d, creator: { login: 'vercel[bot]' } });
  const onVercel = { 'Production – staging': [bot(dep(40, SHA_B, 38, ['success']))] };
  let target = { id: 'dpl_new', sha: SHA_B };
  const asked = [];
  const vScan = (name, o = {}) => shipScan(name, onVercel, { targets: ['staging'], production: (env) => { asked.push(env); return target; }, ...o });
  const v1 = vScan('ship-vercel-rollback');
  t('DS-1745 a Vercel production target holding the merge records staging_at', v1.times.staging_at, iso(NOW - 38 * H + 60_000));
  t('DS-1745 the target is asked for by the environment\'s name', asked.join(), 'Production – staging');
  target = { id: 'dpl_old', sha: shaC };
  const v2 = vScan('ship-vercel-rollback', { at: NOW + 25 * H });
  t('DS-1745 AC1 a rollback past the merge, with no new GitHub record, withdraws staging_at', `${v2.written.map((r) => r.kind)} ${v2.times.staging_at}`, 'rolled_back undefined');
  t('DS-1745 AC1 saying which deployment it was rolled back to', /T-B rolled back from staging \(Vercel's production target was rolled back to dpl_old/.test(v2.line), true);
  target = { id: 'dpl_new', sha: SHA_B };
  const v3 = vScan('ship-vercel-rollback', { at: NOW + 50 * H });
  t('DS-1745 AC2 promoted back to a deployment holding the merge, it reads as shipped again', `${v3.written.map((r) => r.kind)} ${v3.times.staging_at}`, `shipped ${iso(NOW - 38 * H + 60_000)}`);
  const v4 = vScan('ship-vercel-unread', { production: () => { throw new Error('not signed in to Vercel: run vercel login'); } });
  t('DS-1745 a production target that cannot be read leaves the GitHub answer', v4.times.staging_at, iso(NOW - 38 * H + 60_000));
  t('DS-1745 and says the read was not done', v4.scan.deploys_unread, 'Production – staging: Vercel\'s production target not read: not signed in to Vercel: run vercel login');
  asked.length = 0;
  vScan('ship-vercel-plain', { targets: ['staging'] });
  shipScan('ship-not-vercel', { staging: [dep(41, SHA_B, 30, ['success'])] }, { targets: ['staging'], production: (env) => { asked.push(env); return target; } });
  t('DS-1745 an environment Vercel did not deploy to asks Vercel nothing', asked.join(), 'Production – staging');
  // A workflow's own `staging` environment, and Vercel's previews, beside a Vercel production environment.
  const mixed = { 'Production – staging': [bot(dep(40, shaC, 38, ['success']))], staging: [dep(41, SHA_B, 30, ['success'])], 'Preview – staging': [bot(dep(42, shaP, 20, ['success']))] };
  const v5 = shipScan('ship-vercel-mixed', mixed, { targets: ['staging'] });
  t('DS-1745 AC3 where Vercel deploys a target, a workflow-made environment is not evidence for it, nor a preview', `${v5.ships.length} ${v5.times.staging_at}`, '0 undefined');
  const v6 = shipScan('ship-workflow-only', { staging: [dep(41, SHA_B, 30, ['success'])] }, { targets: ['staging'] });
  t('DS-1745 AC3 a repo with no Vercel environment keeps counting its workflow-made one', v6.times.staging_url, 'https://example.com/deploy/41');
}
{
  const calls = [];
  const project = (production) => ({ targets: { production } });
  const reply = { '/v9/projects/staging': project({ id: 'dpl_a', meta: { githubCommitSha: SHA_B } }), '/v9/projects/web': project({ id: 'dpl_b', meta: {} }),
    '/v13/deployments/dpl_b': { id: 'dpl_b', gitSource: { type: 'github', sha: shaP } }, '/v9/projects/bare': project({ id: 'dpl_c' }), '/v13/deployments/dpl_c': { id: 'dpl_c' } };
  const get = (path, token) => {
    calls.push(`${path} ${token}`);
    const r = reply[path.split('?')[0]];
    if (!r) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return r;
  };
  const read = (env, o = {}) => { try { return JSON.stringify(vercelProduction('voice-pa', { token: () => 'tok', get, ...o })(env)); } catch (e) { return e.message; } };
  t('DS-1745 Vercel\'s production target is read for the project the environment names', read('Production – staging'), JSON.stringify({ id: 'dpl_a', sha: SHA_B }));
  t('DS-1745 under §4 Vercel\'s team', calls[0], '/v9/projects/staging?slug=voice-pa tok');
  t('DS-1745 a target with no commit on it is looked up as a deployment', read('Production – web'), JSON.stringify({ id: 'dpl_b', sha: shaP }));
  t('DS-1745 a deployment naming no commit is not guessed at', read('Production – bare'), 'Vercel deployment dpl_c of bare names no git commit');
  t('DS-1745 a project not under the team says so', read('Production – gone'), 'no Vercel project gone under team voice-pa');
  t('DS-1745 with no Vercel login, nothing is asked', `${read('Production – staging', { token: () => null })} ${calls.length}`, 'not signed in to Vercel: run vercel login 6');
  t('DS-1745 with no §4 Vercel team, nothing is asked', (() => { try { return vercelProduction(null, { token: () => 'tok', get })('Production – staging'); } catch (e) { return e.message; } })(),
    '§4 Vercel names no team to find project staging under');
}

const s6 = prodOnly('ship-502', [], { gh: () => { throw new Error('gh: HTTP 502'); } });
t('DS-1165 unread deployments are said, and record nothing', `${s6.ships.length} ${s6.scan.deploys_unread}`, '0 production deployments: gh: HTTP 502');
t('DS-1165 without marking the revert and red-run watch incomplete', s6.scan.complete, true);
const s7 = prodOnly('ship-unknown-sha', [dep(1, 'f'.repeat(40), 38, ['success'])]);
t('DS-1165 a deployed commit that cannot be read records nothing', `${s7.ships.length} ${/ffffffffffff of deployment 1 could not be read/.test(s7.scan.deploys_unread)}`, '0 true');
// A reworked ticket: merged_at is its first PR's merge, and promotion #50 carried that one. Its second
// PR, merged into the batch branch after #50, is on no default-branch commit yet.
const promotedShip = (name, ownMerged) => postMergeScan({ state: join(tmp, name), log, runs: () => [], now: NOW, targets: ['prod'],
  queue: { promotion: { pr: 50, merged_at: iso(NOW - 20 * H), merge_commit: shaP }, tickets: { 'T-K': { merged_at: iso(NOW - 30 * H),
    pr_status: { pr: 7, base: 'epic', merge_commit: 'e'.repeat(40), ...(ownMerged ? { merged_at: ownMerged } : {}) } } } },
  deploys: ghDeploys('o/r', repo, ghOf({ production: [dep(1, shaP, 19, ['success'])] })) }).written.filter((x) => x.kind === 'shipped').length;
t('DS-1165 a promotion older than the PR\'s own merge does not ship it', promotedShip('ship-rework', iso(NOW - 10 * H)), 0);
t('DS-1165 nor does one where the PR\'s own merge time was not read', promotedShip('ship-unread-merge', null), 0);
t('DS-1165 the promotion after the PR\'s own merge ships it', promotedShip('ship-promoted', iso(NOW - 30 * H)), 1);
// The PR's merge as queue.mjs merged recorded it dates its promotion too, as the held Done move's does.
const recordedShip = postMergeScan({ state: join(tmp, 'ship-recorded-merge'), log, runs: () => [], now: NOW, targets: ['prod'],
  queue: { promotion: { pr: 50, merged_at: iso(NOW - 20 * H), merge_commit: shaP }, tickets: { 'T-K': { merged_at: iso(NOW - 30 * H), merge: { pr: 7, at: iso(NOW - 30 * H) },
    pr_status: { pr: 7, base: 'epic', merge_commit: 'e'.repeat(40) } } } },
  deploys: ghDeploys('o/r', repo, ghOf({ production: [dep(1, shaP, 19, ['success'])] })) }).written.filter((x) => x.kind === 'shipped').length;
t('DS-1166 a recorded merge of the PR, with no merge time on its status, finds the promotion that ships it', recordedShip, 1);
// DS-1166 round 7 P0: a reworked ticket whose first merge is long gone lists and walks deployments only
// from its current PR's merge, so its old first merge neither sends the listing past the page cap nor
// dates its ship time from a deployment made before that PR merged.
{
  const sinces = [];
  const prodList = [dep(2, SHA_B, 5, ['success']), dep(1, SHA_B, 50, ['success'])];
  const reader = { environments: () => ['production'], list: (_, since) => { sinces.push(since); return prodList; },
    statuses: (id) => [...prodList.find((d) => d.id === id).statuses].reverse(), contains: () => true };
  const r = shipRecords({ merges: [{ ticket: 'T-R', pr: 9, merged_at: iso(NOW - 60 * 24 * H), from: iso(NOW - 10 * H), shas: [SHA_B] }],
    have: [], targets: ['prod'], deploys: reader, at: iso(NOW) });
  t('DS-1166 a reworked ticket\'s deployments are listed from its watch\'s start, not its first merge', sinces.join(), iso(NOW - 11 * H));
  t('DS-1166 and a deployment before that is not its ship time', r.written.map((x) => x.deployment.id).join(), '2');
  const plain = [];
  shipRecords({ merges: [{ ticket: 'T-P', pr: 9, merged_at: iso(NOW - 10 * H), shas: [SHA_B] }], have: [], targets: ['prod'],
    deploys: { ...reader, list: (_, since) => { plain.push(since); return []; } }, at: iso(NOW) });
  t('DS-1166 with no watch start given, the listing starts from merged_at', plain.join(), iso(NOW - 11 * H));
  // Through the scan: a child whose own PR merged months ago, promoted lately, is watched from its
  // promotion, and its deployments are listed from there too.
  const late = [];
  postMergeScan({ state: join(tmp, 'ship-late-child'), log, runs: () => [], now: NOW, targets: ['prod'],
    queue: { promotion: { pr: 50, merged_at: iso(NOW - 20 * H), merge_commit: shaP }, tickets: { 'T-L': { merged_at: iso(NOW - 90 * 24 * H),
      pr_status: { pr: 7, base: 'epic', merge_commit: 'e'.repeat(40), merged_at: iso(NOW - 90 * 24 * H) } } } },
    deploys: { ...reader, list: (_, since) => { late.push(since); return []; } } });
  t('DS-1166 a late-promoted child\'s deployments are listed from its promotion, not its own merge', late.join(), iso(NOW - 21 * H));
}
const s8 = shipScan('ship-off',gha, { targets: [], gh: () => { throw new Error('asked'); } });
t('DS-1165 with no target configured, GitHub\'s deployments are not asked', `${s8.ships.length} ${s8.scan.deploys_unread}`, '0 undefined');
const rows = (production, staging) => shipTargets((id) => ({ production, staging })[id]).join();
t('DS-1165 the targets are the configured §4 rows', [rows('https://x.test', 'web: https://s.test'), rows('https://x.test', 'none'), rows(null, 'TODO')].join(' | '), 'prod,staging | prod | ');

rmSync(tmp, { recursive: true, force: true });
if (fails) { console.log(`${fails} failed`); process.exit(1); }
