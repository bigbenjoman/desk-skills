// suite: post-merge watch bulk reads (deployments with their statuses, and push runs, a page a gh call)
// layer: L2
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { postMergeScan, readPostMerge, ghRunsBulk, ghLatest, FILE, SCAN_BUDGET_MS, SCAN_EVERY_MS } from '../desk/bin/post-merge.mjs';
import { ghDeploys, PastBudget } from '../desk/bin/ship-times.mjs';
import { graphqlDeploys } from './lib/gh_deploys.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-12-20T18:00:00Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const tmp = scratch('post-merge-bulk-');
const sha = (n) => n.toString(16).padStart(40, '0');

// 105 watched merges, one every three hours, each with three push runs on its merge commit; merge 50's
// first run failed. 270 deployments since the oldest merge: 170 to production, 100 to staging.
const N = 105;
const mergedAt = (i) => NOW - i * 3 * H;
const queue = { tickets: Object.fromEntries(Array.from({ length: N }, (_, k) => [`T-${k + 1}`,
  { merged_at: iso(mergedAt(k + 1)), pr_status: { pr: k + 1, merge_commit: sha(k + 1) } }])) };
const commits = Array.from({ length: N }, (_, k) => ({ sha: sha(k + 1), at: iso(mergedAt(k + 1)), subject: `feat: ${k + 1} (#${k + 1})`, first: true }));
const run = (id, head, at, conclusion = 'success') => ({ id, name: 'CI', html_url: `https://example.com/r/${id}`, status: 'completed', conclusion, run_attempt: 1,
  created_at: iso(at).replace('.000Z', 'Z'), event: 'push', workflow_id: 7 + (id % 3), head_sha: head, head_branch: 'main' });
const runs = Array.from({ length: N }, (_, k) => [0, 1, 2].map((j) => run((k + 1) * 10 + j, sha(k + 1), mergedAt(k + 1) + (j + 1) * 60_000, k + 1 === 50 && j === 0 ? 'failure' : 'success'))).flat();
const deployed = new Map();
const dep = (id, environment, at, states = ['in_progress', 'success']) => {
  deployed.set(sha(100_000 + id), at);
  return { id, sha: sha(100_000 + id), environment, created_at: iso(at),
    statuses: states.map((state, j) => ({ state, created_at: iso(at + (j + 1) * 60_000), log_url: `https://example.com/deploy/${id}` })) };
};
const deployments = [...Array.from({ length: 170 }, (_, k) => dep(1000 + k, 'production', NOW - k * 2 * H)),
  ...Array.from({ length: 100 }, (_, k) => dep(2000 + k, 'staging', NOW - k * 3 * H - H / 2))];
// A deployment holds every merge made before it.
const contains = (shas, head) => shas.some((s) => mergedAt(parseInt(s, 16)) <= deployed.get(head));

// The default branch's push runs as GitHub lists them: newest first, a `created` filter, and no more
// than 1,000 results of the filtered list however many there are.
const runList = (all, u) => {
  if (u.searchParams.get('branch') !== 'main' || u.searchParams.get('event') !== 'push') throw new Error('not the default branch\'s push runs');
  const head = u.searchParams.get('head_sha');
  if (head) { const on = all.filter((r) => r.head_sha === head); return JSON.stringify({ total_count: on.length, workflow_runs: on }); }
  const created = u.searchParams.get('created');
  const [from, to] = created.startsWith('>=') ? [created.slice(2), null] : created.split('..');
  const hit = all.filter((r) => Date.parse(r.created_at) >= Date.parse(from) && (!to || Date.parse(r.created_at) <= Date.parse(to)))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
  const per = Number(u.searchParams.get('per_page')), page = Number(u.searchParams.get('page'));
  if (page * per > 1000) return JSON.stringify({ total_count: 0, workflow_runs: [] });
  return JSON.stringify({ total_count: hit.length, workflow_runs: hit.slice((page - 1) * per, page * per) });
};
// gh over that world. `calls` takes each call's kind, and `onCall` runs before each is answered.
const ghOf = ({ all = runs, deps = deployments, calls = [], onCall = () => {} } = {}) => (args) => {
  if (args[1] === 'graphql') { calls.push('deployments'); onCall('deployments'); return graphqlDeploys(args, deps); }
  const u = new URL(`https://api.github.com/${args[1]}`);
  const st = /\/deployments\/(\d+)\/statuses$/.exec(u.pathname);
  const kind = st ? `statuses ${st[1]}` : u.pathname.endsWith('/environments') ? 'environments' : /\/workflows\/\d+\/runs$/.test(u.pathname) ? 'latest' : 'runs';
  calls.push(kind);
  onCall(kind, u);
  if (st) {
    const per = Number(u.searchParams.get('per_page')), page = Number(u.searchParams.get('page'));
    return JSON.stringify([...deps.find((d) => d.id === Number(st[1])).statuses].reverse().map((s, j) => ({ ...s, id: 1000 - j })).slice((page - 1) * per, page * per));
  }
  if (kind === 'environments') return JSON.stringify({ environments: [...new Set(deps.map((d) => d.environment))].map((name) => ({ name })) });
  if (kind === 'latest') return JSON.stringify({ workflow_runs: [] });
  return runList(all, u);
};
const scanWith = (name, gh, opts = {}) => {
  const state = join(tmp, name);
  const r = postMergeScan({ state, queue, now: NOW, branch: 'main', log: () => commits, runs: ghRunsBulk('o/r', 'main', gh), latest: (id) => ghLatest('o/r', 'main', id, gh),
    targets: ['prod', 'staging'], deploys: { ...ghDeploys('o/r', null, gh), contains }, ...opts });
  const recs = readPostMerge(state);
  return { ...r, state, recs, scan: recs.filter((x) => x.kind === 'scan').at(-1) };
};

// AC1: the reads do not grow with the merges or the deployments.
{
  const calls = [];
  const r = scanWith('count', ghOf({ calls }));
  const of = (k) => calls.filter((c) => c === k).length;
  t('AC1 105 merges and 270 deployments are read in no more than 20 gh calls', calls.length <= 20, true);
  t('AC1 a call a page: the environments, three pages of deployments, four of push runs, one workflow\'s newest run',
    `${of('environments')} ${of('deployments')} ${of('runs')} ${of('latest')} ${calls.length}`, '1 3 4 1 9');
  t('AC1 no deployment\'s statuses are read on their own', calls.some((c) => c.startsWith('statuses')), false);
  t('AC1 the scan is complete, with no merge left', `${r.scan.complete} ${r.scan.left}`, 'true undefined');
  t('AC1 every merge has its production and staging time', ['prod', 'staging'].map((x) => r.written.filter((w) => w.kind === 'shipped' && w.target === x).length).join(), `${N},${N}`);
  t('AC1 a merge ships at the first deployment made after it', r.written.find((w) => w.ticket === 'T-3' && w.target === 'prod').deployment.id, 1004);
  t('AC1 the failed push run is recorded against its merge', r.written.filter((w) => w.kind === 'red_main').map((w) => `${w.ticket} ${w.run.id}`).join(), 'T-50 500');
  t('AC1 the merges past their red window are not read again', r.scan.runs_done.length, N - 11);
}

// AC2: every gh call takes seven seconds on the scan's clock.
{
  let at = NOW;
  const r = scanWith('slow', ghOf({ onCall: () => { at += 7_000; } }), { clock: () => at });
  t('AC2 with a 7 s gh call the scan ends inside its budget', at - NOW <= SCAN_BUDGET_MS, true);
  t('AC2 having read every merge', `${r.scan.complete} ${r.scan.left} ${r.written.filter((w) => w.kind === 'shipped').length}`, `true undefined ${2 * N}`);
}

// AC4: a deployment with more statuses than its listing held has them read on their own, as before.
{
  const long = dep(3000, 'production', NOW - H, ['queued', 'in_progress', 'success', 'inactive', 'success', 'inactive', 'success', 'inactive', 'success', 'inactive', 'success', 'failure']);
  const short = dep(3001, 'production', NOW - 2 * H);
  const calls = [];
  const d = ghDeploys('o/r', null, ghOf({ deps: [long, short], calls }));
  d.list('production', iso(NOW - 10 * H));
  const got = d.statuses(3000);
  d.statuses(3001);
  t('AC4 only the deployment with more statuses than the page is read on its own', calls.filter((c) => c.startsWith('statuses')).join(), 'statuses 3000');
  t('AC4 and all of its statuses are read, newest first', `${got.length} ${got[0].state} ${got.at(-1).state}`, '12 failure queued');
  // One with more statuses than a REST page holds: no second page starts past the budget.
  const many = dep(3002, 'production', NOW - 3 * H, Array.from({ length: 150 }, (_, j) => (j % 2 ? 'success' : 'in_progress')));
  const paged = [];
  const m = ghDeploys('o/r', null, ghOf({ deps: [many], calls: paged }));
  m.list('production', iso(NOW - 10 * H));
  let threw = null;
  try { m.statuses(3002, () => true); } catch (e) { threw = e; }
  t('AC4 a status read stops between pages at the budget', `${threw instanceof PastBudget} ${paged.filter((c) => c.startsWith('statuses')).length}`, 'true 1');
  t('AC4 and inside it reads every page', m.statuses(3002).length, 150);
}

// A reworked ticket, first merged 200 days back: its runs are read on their own, and the list of the
// rest starts no earlier than it would without it.
{
  const asked = [];
  const tickets = { ...queue.tickets, 'T-900': { merged_at: iso(NOW - 200 * 24 * H), pr_status: { pr: 900, merge_commit: sha(900), merged_at: iso(NOW - 2 * H) } } };
  const r = scanWith('reworked', ghOf({ onCall: (kind, u) => { if (kind === 'runs') asked.push(u.searchParams.get('head_sha') ? 'own' : u.searchParams.get('created')); } }),
    { targets: [], queue: { tickets }, log: () => [...commits, { sha: sha(900), at: iso(NOW - 2 * H), subject: 'fix: rework (#900)', first: true }] });
  t('a merge that landed before the watch is read by its own commit', asked.filter((a) => a === 'own').length, 1);
  t('and the run list starts an hour before the earliest merge inside the watch', asked.find((a) => a !== 'own'), `>=${iso(mergedAt(N) - H).replace('.000Z', 'Z')}`);
  t('and every merge is read', `${r.scan.complete} ${asked.length}`, 'true 5');
}

// The answers recorded from GitHub: a listing read through GraphQL gives the rows and statuses the REST
// reads gave for the same deployments.
{
  const rec = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/github-deployments/recorded.json', import.meta.url)), 'utf8'));
  const asked = [];
  const gh = (args) => {
    if (args[1] === 'graphql') return JSON.stringify(rec.graphql[args.find((a) => a.startsWith('env=')).slice(4)]);
    const id = /\/deployments\/(\d+)\/statuses/.exec(args[1])[1];
    asked.push(id);
    return JSON.stringify(rec.rest.statuses[id]);
  };
  const d = ghDeploys('o/r', null, gh);
  const since = '2026-12-21T16:00:00Z';
  const rows = [...d.list('Production – staging', since), ...d.list('staging', since)];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  t('recorded: a deployment read through GraphQL is the REST row, a bot\'s login included', rec.rest.deployments.every((want) => same(rows.find((x) => x.id === want.id), want)), true);
  const plain = (list) => list.map(({ state, created_at, log_url, target_url }) => ({ state, created_at, log_url, target_url }));
  t('recorded: its statuses are the REST statuses', same(d.statuses(8735199505), plain(rec.rest.statuses[8735199505])), true);
  t('recorded: and are read with the listing, not on their own', asked.join(), '');
  t('recorded AC4: four statuses where the page held two are read over REST', `${same(plain(d.statuses(8735200657)), plain(rec.rest.statuses[8735200657]))} ${asked.join()}`, 'true 8735200657');
}

// AC5: a merge whose push runs the list was not read back to is unread, never taken for green.
{
  // The third page of runs fails: the list holds the runs of the newest 66 merges only.
  let pages = 0;
  const failing = ghOf({ onCall: (kind) => { if (kind === 'runs' && ++pages === 3) throw new Error('gh: HTTP 502'); } });
  const r = scanWith('short', failing, { targets: [] });
  t('AC5 a run list cut short leaves the scan incomplete', r.scan.complete, false);
  t('AC5 naming each merge it was not read back to', /default-branch runs not read: #67 at [0-9a-f]{12}: push runs not read back to its merge \(gh: HTTP 502\); #68 /.test(r.scan.why), true);
  t('AC5 the merges it did cover are read', /#66 at/.test(r.scan.why), false);
  t('AC5 a merge not covered is not closed as read', `${r.scan.runs_done.includes(`T-66#66@${sha(66)}`)} ${r.scan.runs_done.some((k) => k.startsWith('T-67#'))} ${r.scan.runs_done.length}`, 'true false 55');
  t('AC5 the list is not asked for again for each merge', pages, 3);
  // The red run of merge 50 was covered; one on merge 80 was not, and the next scan records it.
  const red80 = [...runs, run(9999, sha(80), mergedAt(80) + 5 * 60_000, 'failure')];
  let n = 0;
  const first = scanWith('late', ghOf({ all: red80, onCall: (kind) => { if (kind === 'runs' && ++n === 3) throw new Error('gh: HTTP 502'); } }), { targets: [] });
  t('AC5 a failed run on a merge not covered is not recorded, nor its merge closed', first.written.map((w) => w.ticket).join(), 'T-50');
  const next = scanWith('late', ghOf({ all: red80 }), { targets: [], now: NOW + SCAN_EVERY_MS });
  t('AC5 the next scan reads it', next.written.map((w) => `${w.ticket} ${w.run.id}`).join(), 'T-80 9999');
}
{
  // The budget ends after the second page of runs.
  let pages = 0;
  const read = ghRunsBulk('o/r', 'main', ghOf({ onCall: (kind) => { if (kind === 'runs') pages++; } }));
  const ask = { wanted: commits.map((c) => ({ sha: c.sha, at: c.at })), over: () => pages >= 2 };
  const of = (i) => { try { return read(sha(i), ask).length; } catch (e) { return e.message; } };
  t('AC5 no page of runs starts past the budget, and the merges before it are unread', `${of(1)} ${of(66)} ${of(67)} ${pages}`, '3 3 push runs not read back to its merge (the scan reached its time budget) 2');
}
{
  // A busy branch: 2,400 push runs since the watched merge, which GitHub lists 1,000 at a time.
  const busy = Array.from({ length: 2400 }, (_, k) => run(50_000 + k, sha(900_000 + k), NOW - 100 * H + k * 60_000, 'success'));
  const old = [run(1, sha(5), NOW - 100 * H - 60_000, 'failure'), run(2, sha(5), NOW - 100 * H - 30_000, 'success')];
  const calls = [];
  const read = ghRunsBulk('o/r', 'main', ghOf({ all: [...busy, ...old], calls }));
  const got = read(sha(5), { wanted: [{ sha: sha(5), at: iso(NOW - 100 * H - 120_000) }] });
  t('AC5 a list past GitHub\'s 1,000 results goes on from the oldest run read', `${got.map((x) => `${x.id} ${x.conclusion}`).join()} ${calls.length}`, '2 success,1 failure 25');
  // 5,200 runs: more than the pages a scan reads.
  const more = Array.from({ length: 5200 }, (_, k) => run(60_000 + k, sha(900_000 + k), NOW - 100 * H + k * 60_000, 'success'));
  const far = ghRunsBulk('o/r', 'main', ghOf({ all: [...more, ...old] }));
  const ask = { wanted: [{ sha: sha(5), at: iso(NOW - 100 * H - 120_000) }, { sha: sha(900_000 + 5199), at: iso(NOW - 100 * H + 5199 * 60_000 - 1000) }] };
  const of = (s) => { try { return far(s, ask).length; } catch (e) { return e.message; } };
  t('AC5 a merge behind more runs than a scan pages through is unread, while a newer one is read', `${of(sha(900_000 + 5199))} | ${of(sha(5))}`, '1 | push runs not read back to its merge (more than 50 pages of push runs)');
}
{
  // A branch with more push runs in the watch than half a scan's budget pages through at 7 s a call:
  // the list stops there, and the deployments and the merges it reached are still read.
  const filler = Array.from({ length: 6000 }, (_, k) => run(70_000 + k, sha(800_000 + k), NOW - k * 189_000, 'success'));
  let at = NOW, pages = 0;
  const r = scanWith('busy', ghOf({ all: [...runs, ...filler], onCall: (kind) => { at += 7_000; if (kind === 'runs') pages++; } }), { clock: () => at });
  t('a run list longer than half the budget stops there', pages * 7_000 <= SCAN_BUDGET_MS / 2 + 7_000 && pages > 1, true);
  t('and the scan still ends inside its budget with no merge left', `${at - NOW <= SCAN_BUDGET_MS} ${r.scan.left}`, 'true undefined');
  t('and every merge has its production and staging time', r.written.filter((w) => w.kind === 'shipped').length, 2 * N);
  t('and the merges the list reached have their runs read', r.scan.runs_done.includes(`T-12#12@${sha(12)}`), true);
  t('AC5 and the ones it did not are unread, not closed', `${/#105 at [0-9a-f]{12}: push runs not read back to its merge \(the scan reached its time budget\)/.test(r.scan.why)} ${r.scan.runs_done.some((k) => k.startsWith('T-105#'))}`, 'true false');
}
{
  // The merges an earlier scan closed come first, and their deployments take over half the budget to
  // list: the run list, started after them, still has half of what is left.
  const state = join(tmp, 'late-list');
  mkdirSync(state, { recursive: true });
  const done = Array.from({ length: N - 11 }, (_, k) => `T-${k + 12}#${k + 12}@${sha(k + 12)}`);
  writeFileSync(join(state, FILE), `${JSON.stringify({ kind: 'scan', at: iso(NOW - 2 * SCAN_EVERY_MS), complete: true, runs_done: done })}\n`);
  const oldestFirst = { tickets: Object.fromEntries(Object.entries(queue.tickets).reverse()) };
  const filler = Array.from({ length: 6000 }, (_, k) => run(70_000 + k, sha(800_000 + k), NOW - k * 189_000, 'success'));
  let at = NOW, pages = 0;
  const r = scanWith('late-list', ghOf({ all: [...runs, ...filler], onCall: (kind) => { at += kind === 'runs' ? 7_000 : 40_000; if (kind === 'runs') pages++; } }), { clock: () => at, queue: oldestFirst });
  t('a run list started after half the budget went on deployments is still read back to its merges', `${r.scan.complete} ${pages > 1} ${at - NOW <= SCAN_BUDGET_MS}`, 'true true true');
}
{
  // GitHub counts more runs than a short page lists: the list is not taken as read whole.
  const gh = ghOf();
  const short = (args) => {
    const a = JSON.parse(gh(args));
    return JSON.stringify(/[?&]page=2&/.test(args[1]) ? { ...a, workflow_runs: a.workflow_runs.slice(0, 50) } : a);
  };
  const read = ghRunsBulk('o/r', 'main', short);
  const ask = { wanted: commits.map((c) => ({ sha: c.sha, at: c.at })) };
  const of = (i) => { try { return read(sha(i), ask).length; } catch (e) { return e.message; } };
  t('AC5 a short page with more runs counted than listed leaves the merges before it unread', `${of(1)} | ${of(105)}`, '3 | push runs not read back to its merge (315 push runs counted and 150 listed)');
}
// A commit the scan did not name is read on its own, as ghRuns reads it.
{
  const asked = [];
  const read = ghRunsBulk('o/r', 'main', (args) => { asked.push(args[1]); return JSON.stringify({ total_count: 0, workflow_runs: [] }); });
  read(sha(9));
  t('a commit not among the wanted is read by its own SHA', asked.join(), `repos/o/r/actions/runs?head_sha=${sha(9)}&branch=main&event=push&per_page=100`);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
