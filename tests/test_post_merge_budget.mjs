// suite: post-merge watch under a time budget (a slow scan stops, records itself and lets the pass go on)
// layer: L2
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { postMergeScan, postMergeDue, readPostMerge, SCAN_EVERY_MS, SCAN_RETRY_MS, SCAN_MIN_MS } from '../desk/bin/post-merge.mjs';
import { ghDeploys, PastBudget } from '../desk/bin/ship-times.mjs';
import { graphqlDeploys } from './lib/gh_deploys.mjs';
import { postMergeStep } from '../desk/bin/pass/repo-watches.mjs';
import { softGate, deferredLine } from '../desk/bin/pass/soft-deadline.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-12-06T16:00:00Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const tmp = scratch('post-merge-budget-');
const sha = (n) => n.toString(16).padStart(40, '0');

// N merged tickets, each with its merge commit on the default branch.
const N = 60;
const queue = { tickets: Object.fromEntries(Array.from({ length: N }, (_, i) => [`T-${i + 1}`,
  { merged_at: iso(NOW - (i + 1) * H), pr_status: { pr: i + 1, merge_commit: sha(i + 1) } }])) };
const commits = Array.from({ length: N }, (_, i) => ({ sha: sha(i + 1), at: iso(NOW - (i + 1) * H), subject: `feat: ${i + 1} (#${i + 1})`, first: true }));

// A pass whose scan's GitHub reads take longer than the supervisor lets the pass run.
// Each pass is a process the "supervisor" kills at its timeout; a pass that gets past the scan prints
// `spawn`, as it would go on to start workers. The scan's reads each take 40ms, so the whole scan takes
// 2.4s against a 1.5s pass timeout; its budget is 300ms.
const passState = join(tmp, 'pass');
const pass = join(tmp, 'pass.mjs');
writeFileSync(join(tmp, 'queue.json'), JSON.stringify({ queue, commits }));
writeFileSync(pass, `
import { readFileSync } from 'node:fs';
import { postMergeScan } from ${JSON.stringify(fileURLToPath(new URL('../desk/bin/post-merge.mjs', import.meta.url)))};
const { queue, commits } = JSON.parse(readFileSync(${JSON.stringify(join(tmp, 'queue.json'))}, 'utf8'));
const slow = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
const r = postMergeScan({ state: ${JSON.stringify(passState)}, queue, log: () => commits, runs: () => { slow(); return []; },
  budgetMs: 300, now: Number(process.argv[2]) });
console.log(JSON.stringify({ ran: r.ran, line: r.line }));
console.log('spawn');
`);
const runPass = (at) => spawnSync(process.execPath, [pass, String(at)], { encoding: 'utf8', timeout: 1500 });
const first = runPass(NOW);
t('AC5 a pass whose scan would outrun the pass timeout is not killed', first.error?.code ?? first.status, 0);
t('AC1 it reaches the step after the scan', /^spawn$/m.test(first.stdout), true);
const scans = readPostMerge(passState).filter((r) => r.kind === 'scan');
t('AC2 the scan is recorded, incomplete', scans.at(-1)?.complete, false);
t('AC2 saying it stopped at its budget', /stopped at its time budget/.test(scans.at(-1)?.why), true);
const said = (() => { try { return JSON.parse(first.stdout.split('\n')[0]).line; } catch { return ''; } })();
t('AC6 the pass line names how many merges were read and how many are left', /\d+ of 60 merges read, \d+ left for the next scan/.test(said), true);
const second = runPass(NOW + 10 * 60_000);
t('AC5 the next pass does not rescan', (() => { try { return JSON.parse(second.stdout.split('\n')[0]).ran; } catch { return null; } })(), false);
t('AC5 and reaches the step after the scan', /^spawn$/m.test(second.stdout), true);

// The budget runs on the scan's clock: a fake one that each read moves on a minute.
const fake = () => { let at = NOW; return { clock: () => at, tick: (ms) => { at += ms; } }; };
const readsOf = (state, { clock, tick }, opts = {}) => {
  const asked = [];
  const r = postMergeScan({ state, queue, log: () => commits, runs: (s) => { asked.push(s); tick(60_000); return []; }, clock, budgetMs: 5 * 60_000, now: NOW, ...opts });
  return { ...r, asked, scan: readPostMerge(state).filter((x) => x.kind === 'scan').at(-1) };
};
const s1 = join(tmp, 'resume');
const a = readsOf(s1, fake());
t('AC1 a scan stops at its budget', a.asked.length, 5);
t('AC4 the scan record names the merges left', a.scan.left?.length, N - 5);
t('DS-1849 AC2 a scan cut short is not due again within the hour', `${postMergeDue({ state: s1, queue, now: NOW + SCAN_RETRY_MS - 1 })} ${readsOf(s1, fake(), { now: NOW + SCAN_RETRY_MS - 1 }).ran}`, 'false false');
t('DS-1849 AC1 and is due an hour after it', postMergeDue({ state: s1, queue, now: NOW + SCAN_RETRY_MS }), true);
const b = readsOf(s1, fake(), { now: NOW + SCAN_RETRY_MS });
t('DS-1849 AC1 the scan an hour later runs, from the merges the last one did not read', `${b.ran} ${b.asked.length} ${b.asked.some((s) => a.asked.includes(s))}`, 'true 5 false');
let state = s1, at = NOW + SCAN_RETRY_MS, seen = new Set([...a.asked, ...b.asked]), scansRun = 2;
while (seen.size < N && scansRun < 20) { at += SCAN_RETRY_MS; scansRun++; for (const s of readsOf(state, fake(), { now: at }).asked) seen.add(s); }
t('AC4 every merge is read within a few scans, an hour apart', `${seen.size} ${scansRun}`, `${N} 12`);

// A scan that completes puts the next a day off, whether or not the one before it was cut short.
{
  const one = { tickets: { 'T-C': { merged_at: iso(NOW - 2 * H), pr_status: { pr: 30, merge_commit: sha(30) } } } };
  const st = join(tmp, 'complete');
  const scanAt = (now) => postMergeScan({ state: st, queue: one, log: () => [{ sha: sha(30), at: iso(NOW - 2 * H), subject: 'c (#30)', first: true }], runs: () => [], now }).ran;
  t('DS-1849 AC4 a scan that completes is not run again within a day',
    [scanAt(NOW), scanAt(NOW + SCAN_RETRY_MS), postMergeDue({ state: st, queue: one, now: NOW + SCAN_RETRY_MS }), scanAt(NOW + SCAN_EVERY_MS - 1)].join(), 'true,false,false,false');
  t('DS-1849 AC4 and is run a day after it', scanAt(NOW + SCAN_EVERY_MS), true);
  // Two merges and a budget of one read: the first scan leaves one, and the scan an hour later reads it.
  const two = { tickets: { ...one.tickets, 'T-D': { merged_at: iso(NOW - 3 * H), pr_status: { pr: 31, merge_commit: sha(31) } } } };
  const log = () => [{ sha: sha(30), at: iso(NOW - 2 * H), subject: 'c (#30)', first: true }, { sha: sha(31), at: iso(NOW - 3 * H), subject: 'd (#31)', first: true }];
  const s2 = join(tmp, 'retried');
  const scan2 = (now, readMs = 0) => { const c = fake(); return postMergeScan({ state: s2, queue: two, log, runs: () => { c.tick(readMs); return []; }, clock: c.clock, budgetMs: 60_000, now }).ran; };
  const last = () => readPostMerge(s2).filter((x) => x.kind === 'scan').at(-1);
  scan2(NOW, 60_000);
  t('DS-1849 AC1 a scan cut short names the merge it left', last().left?.length, 1);
  scan2(NOW + SCAN_RETRY_MS);
  t('DS-1849 AC1 the scan an hour later reads it and completes', `${last().complete} ${last().left?.length ?? 0}`, 'true 0');
  t('DS-1849 AC4 and the next is a day after that one', [scan2(NOW + 2 * SCAN_RETRY_MS), scan2(NOW + SCAN_RETRY_MS + SCAN_EVERY_MS - 1), scan2(NOW + SCAN_RETRY_MS + SCAN_EVERY_MS)].join(), 'false,false,true');
}

// AC3: a scan due with less than two minutes before the pass's soft deadline is not started.
{
  const deadline = NOW + 10 * 60_000;
  const step = (st, at) => {
    const said = [];
    let started = 0;
    const soft = softGate({ deadline, now: () => at, say: (l) => said.push(l) });
    postMergeStep({ state: st, queue, soft, now: at,
      watch: (o) => { started++; return postMergeScan({ state: o.state, queue: o.queue, log: () => commits, runs: () => [], deadline: o.deadline, clock: () => at, now: at }).line; } });
    return { said, started, deferred: soft.deferred.length, scans: readPostMerge(st).filter((x) => x.kind === 'scan').length, due: postMergeDue({ state: st, queue, now: at }) };
  };
  const st = join(tmp, 'margin');
  const near = step(st, deadline - SCAN_MIN_MS + 1);
  t('DS-1849 AC3 a scan due with under two minutes before the soft deadline is not started', `${near.started} ${near.scans}`, '0 0');
  t('DS-1849 AC3 the pass says its deferred line, and records the deferral', `${near.said.join('|')} ${near.deferred}`,
    `${deferredLine('the post-merge watch: its scan needs two minutes before the soft deadline and stays due')} 1`);
  t('DS-1849 AC3 and the scan stays due', near.due, true);
  const past = step(st, deadline);
  t('a scan due past the soft deadline is deferred as before', `${past.started} ${past.said.join('|')} ${past.due}`, `0 ${deferredLine('the post-merge watch: its scan stays due')} true`);
  const room = step(st, deadline - SCAN_MIN_MS);
  t('DS-1849 AC3 with two minutes left the scan starts, and nothing is deferred', `${room.started} ${room.scans > 0} ${room.said.length} ${room.due}`, '1 true 0 false');
  const notDue = step(st, deadline - 1);
  t('a scan not due defers nothing', `${notDue.said.length} ${notDue.deferred}`, '0 0');
}

// A scan whose pass ends past its soft deadline: the deadline is the budget's end.
const d = readsOf(join(tmp, 'deadline'), fake(), { deadline: NOW + 2 * 60_000 });
t('AC1 a scan stops at the pass deadline when it comes before the budget', d.asked.length, 2);

// A scan that throws, or a pass killed mid-scan, still leaves a scan record: the next is a day off.
const thrown = join(tmp, 'thrown');
// A log that answers with no list is a bug the scan does not catch where it reads it.
const th = postMergeScan({ state: thrown, queue, log: () => null, runs: () => [], now: NOW });
t('AC2 a scan that throws still writes a scan record', readPostMerge(thrown).filter((r) => r.kind === 'scan').every((r) => r.complete === false), true);
t('AC2 and the next pass does not rerun it', postMergeScan({ state: thrown, queue, log: () => commits, runs: () => [], now: NOW + H }).ran, false);
t('AC2 the throw is said, not raised', typeof th.line, 'string');
const killed = join(tmp, 'killed');
const k = spawnSync(process.execPath, ['--input-type=module', '-e', `
import { postMergeScan } from ${JSON.stringify(fileURLToPath(new URL('../desk/bin/post-merge.mjs', import.meta.url)))};
postMergeScan({ state: ${JSON.stringify(killed)}, queue: ${JSON.stringify(queue)}, log: () => ${JSON.stringify(commits)}, runs: () => { process.kill(process.pid, 'SIGKILL'); }, now: ${NOW} });
`], { encoding: 'utf8' });
t('AC2 a pass killed mid-scan has its scan recorded, incomplete', `${k.signal} ${readPostMerge(killed).filter((r) => r.kind === 'scan').map((r) => r.complete).join()}`, 'SIGKILL false');
t('a scan killed or stopped by an error names no merge left, so the next is still a day off',
  [killed, thrown].map((st) => `${postMergeDue({ state: st, queue, now: NOW + SCAN_EVERY_MS - 1 })} ${postMergeDue({ state: st, queue, now: NOW + SCAN_EVERY_MS })}`).join(), 'false true,false true');

// AC3: a merge already recorded as shipped is not walked back through its deployments again; only the
// newest successful one is checked, which every merge shares.
{
  const one = { tickets: { 'T-S': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 7, merge_commit: sha(7) } } } };
  const deps = [5, 4, 3, 2, 1].map((id) => ({ id, sha: sha(7), environment: 'production', created_at: iso(NOW - (40 - id * 5) * H), url: `https://example.com/d/${id}` }));
  const asked = [];
  const deploys = { environments: () => ['production'], list: () => deps, contains: () => true,
    statuses: (id) => { asked.push(id); return [{ state: 'success', created_at: deps.find((d) => d.id === id).created_at, log_url: `https://example.com/d/${id}` }]; } };
  const st = join(tmp, 'shipped');
  const scanAt = (at) => { asked.length = 0; return postMergeScan({ state: st, queue: one, log: () => [{ sha: sha(7), at: iso(NOW - 40 * H), subject: 'feat (#7)', first: true }], runs: () => [], targets: ['prod'], deploys, now: at }); };
  const r1 = scanAt(NOW);
  t('AC3 the first scan walks back to the first deployment holding the merge', `${r1.written.map((r) => r.deployment?.id).join()} ${asked.length}`, '1 5');
  scanAt(NOW + SCAN_EVERY_MS);
  t('AC3 once shipped, a later scan reads only the newest deployment', asked.join(), '5');
  const runsAsked = [];
  postMergeScan({ state: st, queue: one, log: () => [{ sha: sha(7), at: iso(NOW - 40 * H), subject: 'feat (#7)', first: true }], runs: (x) => { runsAsked.push(x); return []; }, now: NOW + 2 * SCAN_EVERY_MS });
  t('AC3 and its runs, read once past their red window, are not read again', runsAsked.length, 0);
}
// A merge with a red run not yet recovered keeps having its runs read, so its recovery is still seen.
{
  const one = { tickets: { 'T-R': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 8, merge_commit: sha(8) } } } };
  const st = join(tmp, 'red');
  const log = () => [{ sha: sha(8), at: iso(NOW - 40 * H), subject: 'feat (#8)', first: true }];
  const red = [{ id: 1, name: 'CI', url: 'u', conclusion: 'failure', created_at: iso(NOW - 39 * H), event: 'push', workflow_id: 3 }];
  let asked = 0;
  postMergeScan({ state: st, queue: one, log, runs: () => { asked++; return red; }, now: NOW });
  postMergeScan({ state: st, queue: one, log, runs: () => { asked++; return red; }, latest: () => ({ id: 2, url: 'g', conclusion: 'success', created_at: iso(NOW) }), now: NOW + SCAN_EVERY_MS });
  t('a red merge\'s runs are read again until its recovery is recorded', `${asked} ${readPostMerge(st).filter((r) => r.kind !== 'scan').map((r) => r.kind).join()}`, '2 red_main,red_recovered');
}

// The budget holds inside one merge too: its walk back through deployments stops at it, and the merge is
// left for the next scan rather than half-read.
{
  const one = { tickets: { 'T-W': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 9, merge_commit: sha(9) } } } };
  const deps = Array.from({ length: 20 }, (_, i) => ({ id: 20 - i, sha: sha(9), environment: 'production', created_at: iso(NOW - (i + 1) * H), url: `https://example.com/d/${20 - i}` }));
  let at = NOW;
  const deploys = { environments: () => ['production'], list: () => deps, contains: () => true,
    statuses: (id) => { at += 60_000; return [{ state: 'success', created_at: deps.find((d) => d.id === id).created_at, log_url: 'https://example.com/d' }]; } };
  const st = join(tmp, 'walk');
  const r = postMergeScan({ state: st, queue: one, log: () => [{ sha: sha(9), at: iso(NOW - 40 * H), subject: 'feat (#9)', first: true }], runs: () => [],
    targets: ['prod'], deploys, clock: () => at, budgetMs: 5 * 60_000, now: NOW });
  const sc = readPostMerge(st).filter((x) => x.kind === 'scan').at(-1);
  t('AC1 a merge whose deployment walk outruns the budget stops inside it', `${at - NOW <= 5 * 60_000} ${r.written.length}`, 'true 0');
  t('AC4 and is left for the next scan', sc.left?.join(), 'T-W#9');
}
// A run still going when its window closes is read again until it ends.
{
  const one = { tickets: { 'T-G': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 10, merge_commit: sha(10) } } } };
  const log = () => [{ sha: sha(10), at: iso(NOW - 40 * H), subject: 'feat (#10)', first: true }];
  const st = join(tmp, 'going');
  let asked = 0;
  const run = (status, conclusion) => () => { asked++; return [{ id: 5, name: 'CI', url: 'u', status, conclusion, created_at: iso(NOW - 39 * H), event: 'push', workflow_id: 3 }]; };
  postMergeScan({ state: st, queue: one, log, runs: run('in_progress', null), now: NOW });
  postMergeScan({ state: st, queue: one, log, runs: run('completed', 'failure'), now: NOW + SCAN_EVERY_MS });
  t('a run still going when the window closed is read again, and its failure recorded', `${asked} ${readPostMerge(st).filter((x) => x.kind === 'red_main').length}`, '2 1');
}

// A merge whose walk alone outruns the budget goes behind the merges not started, so it holds none up.
{
  const two = { tickets: { 'T-X': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 11, merge_commit: sha(11) } },
    'T-Y': { merged_at: iso(NOW - 30 * H), pr_status: { pr: 12, merge_commit: sha(12) } } } };
  const log = () => [{ sha: sha(11), at: iso(NOW - 40 * H), subject: 'x (#11)', first: true }, { sha: sha(12), at: iso(NOW - 30 * H), subject: 'y (#12)', first: true }];
  const deps = Array.from({ length: 20 }, (_, i) => ({ id: 20 - i, sha: sha(11), environment: 'production', created_at: iso(NOW - (i + 1) * H), url: 'https://example.com/d' }));
  const st = join(tmp, 'starve');
  const scanOnce = (now) => {
    let at = NOW;
    const asked = [];
    postMergeScan({ state: st, queue: two, log, runs: (s) => { asked.push(s); return []; }, targets: ['prod'], now, clock: () => at, budgetMs: 5 * 60_000,
      deploys: { environments: () => ['production'], list: () => deps, contains: (shas, head) => shas.includes(head),
        statuses: (id) => { at += 60_000; return [{ state: 'success', created_at: deps.find((d) => d.id === id).created_at, log_url: 'https://example.com/d' }]; } } });
    return { asked, left: readPostMerge(st).filter((x) => x.kind === 'scan').at(-1).left };
  };
  const first = scanOnce(NOW);
  t('a merge stopped part-way is left behind the merges not started', first.left?.join(), 'T-Y#12,T-X#11');
  t('so the next scan reads the merge behind it', scanOnce(NOW + SCAN_EVERY_MS).asked.includes(sha(12)), true);
}
// Listing deployments starts no page once the budget has run out.
{
  let pagesRead = 0;
  const all = Array.from({ length: 300 }, (_, i) => ({ id: 1000 + i, sha: sha(1), environment: 'production', created_at: iso(NOW - i * 60_000), statuses: [] }));
  const gh = (args) => { pagesRead++; return graphqlDeploys(args, all); };
  let threw = null;
  try { ghDeploys('o/r', tmp, gh).list('production', iso(NOW - 100 * H), () => pagesRead >= 2); } catch (e) { threw = e; }
  t('AC1 a deployment listing stops between pages at the budget', `${threw instanceof PastBudget} ${pagesRead}`, 'true 2');
}
// A red run's recovery is looked up past the budget, but not past the pass's deadline.
{
  const one = { tickets: { 'T-Z': { merged_at: iso(NOW - 10 * H), pr_status: { pr: 13, merge_commit: sha(13) } } } };
  const log = () => [{ sha: sha(13), at: iso(NOW - 10 * H), subject: 'z (#13)', first: true }];
  const red = () => [{ id: 7, name: 'CI', url: 'u', status: 'completed', conclusion: 'failure', created_at: iso(NOW - 9 * H), event: 'push', workflow_id: 4 }];
  let looked = 0;
  const latest = () => { looked++; return null; };
  let at = NOW;
  postMergeScan({ state: join(tmp, 'rec-budget'), queue: one, log, runs: () => { at += 10 * 60_000; return red(); }, latest, clock: () => at, budgetMs: 5 * 60_000, now: NOW });
  t('a recovery lookup runs past the budget', looked, 1);
  at = NOW;
  postMergeScan({ state: join(tmp, 'rec-deadline'), queue: one, log, runs: () => { at += 10 * 60_000; return red(); }, latest, clock: () => at, deadline: NOW + 5 * 60_000, now: NOW });
  t('but not past the pass\'s deadline', `${looked} ${/workflow 4: past the pass's deadline/.test(readPostMerge(join(tmp, 'rec-deadline')).filter((x) => x.kind === 'scan').at(-1).why)}`, '1 true');
}

// A walk longer than one scan's budget goes on where the last scan stopped: a deployment read to a final
// outcome is kept between scans, and only the newest success is read again.
{
  // T-Q merged an hour ago, so its runs are still read in each of the next three scans.
  const two = { tickets: { 'T-Q': { merged_at: iso(NOW - H), pr_status: { pr: 22, merge_commit: sha(22) } },
    'T-L': { merged_at: iso(NOW - 40 * H), pr_status: { pr: 21, merge_commit: sha(21) } } } };
  const log = () => [{ sha: sha(21), at: iso(NOW - 40 * H), subject: 'l (#21)', first: true }, { sha: sha(22), at: iso(NOW - H), subject: 'q (#22)', first: true }];
  // Newest first: a failed deployment, then twelve successful ones each holding T-L's merge alone.
  const deps = [{ id: 13, sha: sha(21), environment: 'production', created_at: iso(NOW - H / 2), url: 'https://example.com/d' },
    ...Array.from({ length: 12 }, (_, i) => ({ id: 12 - i, sha: sha(21), environment: 'production', created_at: iso(NOW - (i + 1) * H), url: 'https://example.com/d' }))];
  const st = join(tmp, 'progress');
  mkdirSync(st, { recursive: true });
  writeFileSync(join(st, 'ship-deploys.json'), JSON.stringify({ 999: { created_at: iso(NOW - 900 * H), statuses: [{ state: 'failure', created_at: iso(NOW - 900 * H) }] } }));
  const asked = new Map();
  const scanOnce = (now, { queue = two, inactive = [] } = {}) => {
    let at = NOW;
    const runsAsked = [];
    const r = postMergeScan({ state: st, queue, log, runs: (s) => { runsAsked.push(s); return []; }, targets: ['prod'], now, clock: () => at, budgetMs: 5.5 * 60_000,
      deploys: { environments: () => ['production'], list: () => deps, contains: (shas, head) => shas.includes(head),
        statuses: (id) => { at += 60_000; asked.set(id, (asked.get(id) ?? 0) + 1); const d = deps.find((x) => x.id === id);
          const ended = { state: id === 13 ? 'failure' : 'success', created_at: d.created_at, log_url: 'https://example.com/d' };
          return inactive.includes(id) ? [{ state: 'inactive', created_at: iso(now) }, ended] : [ended]; } } });
    return { runsAsked, shipped: r.written.filter((x) => x.kind === 'shipped' && x.ticket === 'T-L'), rolledBack: r.written.filter((x) => x.kind === 'rolled_back' && x.ticket === 'T-L') };
  };
  const scans = [0, 1, 2].map((n) => scanOnce(NOW + n * SCAN_EVERY_MS));
  t('AC1 a walk longer than the budget records its ship time within three scans', `${scans.slice(0, 2).every((s) => !s.shipped.length)} ${scans[2].shipped.map((x) => x.deployment.id).join()}`, 'true 1');
  t('AC4 the other watched merge is read in every one of those scans', scans.map((s) => s.runsAsked.includes(sha(22))).join(), 'true,true,true');
  t('AC2 a failed deployment, or a success with a newer one, has its statuses read once', [13, ...Array.from({ length: 11 }, (_, i) => i + 1)].every((id) => asked.get(id) === 1), true);
  // T-L alone, so the read of the newest success is its rollback check's own, which finds it made inactive.
  const check = scanOnce(NOW + 3 * SCAN_EVERY_MS, { queue: { tickets: { 'T-L': two.tickets['T-L'] } }, inactive: [12] });
  t('AC3 the newest success is read again by a rollback check of the shipped merge, and the rollback found', `${asked.get(12)} ${check.rolledBack.map((x) => x.why).join()}`, '4 newest successful deployment was made inactive');
  const kept = JSON.parse(readFileSync(join(st, 'ship-deploys.json'), 'utf8'));
  t('the kept deployments are the final ones in the watch window', Object.keys(kept).sort((a, b) => a - b).join(), '1,2,3,4,5,6,7,8,9,10,11,13');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
