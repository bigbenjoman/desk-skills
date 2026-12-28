// suite: wait graph (roots across batches and repos, owners, dead roots, the pass's NOTIFY comparison, cycles reported once)
// layer: L2
// covers: desk/bin/wait-graph.mjs desk/bin/pass/ready-order.mjs desk/bin/pass/wait-graph-lines.mjs
// buildGraph over in-memory batches, and loadBatches over fixture queues, triage records and not-now
// registers under a throwaway HOME and DESK_HOME, and one block over a throwaway git repo. Nothing touches
// your real ~/.claude or state.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('wait-graph-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { buildGraph, compareLine, loadBatches, queueGraph, reportCycles: reportCyclesOf } = await import('../desk/bin/wait-graph.mjs');
const { inputsHash, putOffEntry } = await import('../desk/bin/not-now.mjs');
const { openQuestions } = await import('../desk/bin/digest.mjs');
const { buildView } = await import('../desk/bin/unblock-view.mjs');
const { NOBODY, prWhy: realPrWhy } = await import('../desk/bin/desk-q-model.mjs');
// Put-offs at fixed dates hide their park for ten years, so the 7-day deadline (DS-1110) never lapses mid-test.
const LONG = 3650;

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
// The map of the first repo of `batches`, whose roots and unexplained rows are read off the typed edges.
const view = (batches, opts = {}) => buildView(batches, { now: Date.parse('2026-12-20T14:00:00.000Z'), mergeOf: () => 'yes', ...opts }).repos[0];
const heldBy = (r) => `${r.id} ${r.frees.count}`;

const held = (by, extra = {}) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')} — starts once their PRs merge` }, ...extra });
const queue = (tickets) => ({ tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) });
// A batch as buildGraph takes it: triage records by key, and not-now entries.
const batch = (repo, stateDir, tickets, { triage = {}, register = [] } = {}) => ({
  repo, batch: null, stateDir, q: queue(tickets), triage: (k) => triage[k] ?? null, register: new Map(register.map((e) => [e.key, e])),
});
const rootLine = (r) => `${r.key} ${r.count} ${r.owner}${r.dead ? ` dead:${r.dead.why}` : ''}`;

// ---- AC1: one root outside every batch, holding a ticket in each of two repos' batches
{
  const outsideRec = (k) => ({ ticket: k, blockers: [{ key: 'KAN-1', category: 'new', assignee: 'Dana Ops' }] });
  const g = buildGraph([
    batch('acme__web', '/s/web', { 'WEB-1': held('KAN-1', { held_outside: 'KAN-1' }), 'WEB-2': { state: 'running' } }, { triage: { 'WEB-1': outsideRec('WEB-1') } }),
    batch('acme__api', '/s/api', { 'API-7': held('KAN-1', { held_outside: 'KAN-1' }) }, { triage: { 'API-7': outsideRec('API-7') } }),
  ]);
  t('DS-1139 AC1 a root holding a ticket in each of two repos is listed once, with a count of 2 and its owner', j(g.roots.map(rootLine)), j(['KAN-1 2 Dana Ops']));
  t('DS-1139 AC1 the root names the held tickets in both repos', j([...g.roots[0].behind].sort()), j(['/s/api\tAPI-7', '/s/web\tWEB-1']));
}

// A root that is a ticket in one repo's batch holds a ticket in another repo's batch, and one behind
// that ticket in its own batch: the chain crosses batches and ends at that ticket, owned by desk.
{
  const g = buildGraph([
    batch('acme__web', '/s/web', { 'KAN-2': { state: 'running' } }),
    batch('acme__api', '/s/api', { 'API-1': held('KAN-2', { held_outside: 'KAN-2' }), 'API-2': held('API-1') }),
  ]);
  t('a root in another repo\'s batch counts every ticket held behind it there, through a chain', j(g.roots.map(rootLine)), j(['KAN-2 2 desk']));
  t('its place is the batch that holds it', `${g.roots[0].repo} ${g.roots[0].outside}`, 'acme__web false');
}

// Owners: parked on the person, parked on a condition a pass checks, a date, an outside root no record
// read, one unassigned, and one assigned to the person.
{
  const g = buildGraph([
    batch('r', '/s/r', {
      Q: { state: 'parked', park: { question: 'which copy?' } },
      C: { state: 'parked', park: { question: 'waits on PR', clears_when: { kind: 'pr', pr: 4 } } },
      F: { state: 'failed' },
      'H-1': held('Q'), 'H-2': held('C'), 'H-3': held('F'), 'H-4': held('X-1', { held_outside: 'X-1' }),
      'H-5': held('X-2', { held_outside: 'X-2' }), 'H-6': held('X-3', { held_outside: 'X-3' }),
    }, { triage: {
      'H-5': { blockers: [{ key: 'X-2', category: 'new', assignee: null }] },
      'H-6': { blockers: [{ key: 'X-3', category: 'new', assignee: 'Pat Person' }] },
    } }),
  ], { person: 'Pat Person' });
  t('each root\'s owner: the person, desk, an assignee, unassigned or unknown', j(g.roots.map(rootLine).sort()),
    j(['C 1 desk', 'F 1 person', 'Q 1 person', 'X-1 1 unknown', 'X-2 1 unassigned', 'X-3 1 person']));
  t('a node keeps its park\'s condition', j(g.nodes.get('/s/r\tC').condition), j({ kind: 'pr', pr: 4 }));
}

// ---- AC2: a post-launch root, by its own triage record's priority or a label, or put off: dead
{
  const inputs = { 'config:x': '1' };
  const g = buildGraph([
    batch('r', '/s/r', {
      P: { state: 'parked', park: { question: 'later' } }, L: { state: 'triaged' }, N: { state: 'running' },
      B: { state: 'parked', park: { question: 'B question', inputs } }, CH: { state: 'parked', park: { question: 'CH question', inputs: { 'config:x': '2' } } },
      'H-1': held('P'), 'H-2': held('L'), 'H-3': held('O-1', { held_outside: 'O-1' }), 'H-4': held('N'), 'H-5': held('B'),
      'H-6': held('CH'), 'H-7': held('O-2', { held_outside: 'O-2' }), 'H-8': held('O-3', { held_outside: 'O-3' }),
    }, {
      triage: {
        P: { priority: 'Post-launch' }, L: { priority: 'P1', labels: ['post_launch'] }, N: { priority: 'P1', labels: ['autopilot'] },
        'H-3': { blockers: [{ key: 'O-1', category: 'new', labels: ['postlaunch'] }] },
        'H-7': { blockers: [{ key: 'O-2', category: 'new', priority: 'Post-launch' }] },
      },
      register: [
        putOffEntry({ question: 'B question', ticket: 'B', inputs, by: 'Ben', at: '2026-11-30T10:00:00Z', days: LONG }),
        putOffEntry({ question: 'CH question', ticket: 'CH', inputs, by: 'Ben', at: '2026-11-30T10:00:00Z', days: LONG }),
        putOffEntry({ question: 'O-3 waits', ticket: 'O-3', by: 'Ben' }),
        { key: 'k2', ticket: 'N', claim: { item: 'x', session: 's' } },
      ],
    }),
  ]);
  const dead = Object.fromEntries(g.roots.map((r) => [r.key, r.dead]));
  t('DS-1139 AC2 a root whose Launch Priority names post-launch is dead', j(dead.P), j({ why: 'post-launch', from: 'priority Post-launch' }));
  t('DS-1139 AC2 a root labelled post-launch is dead', j(dead.L), j({ why: 'post-launch', from: 'label post_launch' }));
  t('DS-1139 AC2 an outside root a held ticket\'s record labels post-launch is dead', j(dead['O-1']), j({ why: 'post-launch', from: 'label postlaunch' }));
  t('DS-1139 AC2 an outside root a held ticket\'s record gives a post-launch priority is dead', j(dead['O-2']), j({ why: 'post-launch', from: 'priority Post-launch' }));
  t('DS-1139 AC2 a root whose park the person put off, with the inputs it has now, is dead', j(dead.B), j({ why: 'put off', by: 'Ben', at: '2026-11-30T10:00:00Z' }));
  t('DS-1139 AC2 negative control: a put-off park whose inputs have changed since is not dead', dead.CH, null);
  t('DS-1139 AC2 negative control: an outside root has no park of its own to put off', dead['O-3'], null);
  t('DS-1139 AC2 negative control: a P1 root with only a needs-you claim is not dead', dead.N, null);
}

// Keys across repos: a tracker key names one ticket everywhere, any other key only within its repo.
// A hold on a ticket in another batch lasts after it merges, since the pass lifts it only once the code
// is on the held batch's base.
{
  const g = buildGraph([
    batch('acme__web', '/s/web', { 'issue-5': { state: 'running' }, 'KAN-3': { state: 'done', result: { pr: 9 }, pr_status: { pr: 9, state: 'MERGED' } } }),
    batch('acme__api', '/s/api', { 'API-4': held('issue-5', { held_outside: 'issue-5' }), 'API-3': held('KAN-3', { held_outside: 'KAN-3' }) }),
  ]);
  const by = Object.fromEntries(g.roots.map((r) => [r.key, r]));
  t('an issue-<n> key in another repo\'s batch is not the same ticket: it is outside, in the held ticket\'s repo',
    `${by['issue-5']?.outside} ${by['issue-5']?.repo}`, 'true acme__api');
  t('a merged blocker in another batch still holds its held ticket, a root owned by desk', by['KAN-3'] && rootLine(by['KAN-3']), 'KAN-3 1 desk');
}

// Owners of a parked or done root: a park whose clears-when is none is the person's, one still to be
// restated the decider's, and a done ticket's PR that needs the person (prWhy) is theirs.
{
  const g = buildGraph([
    batch('r', '/s/r', {
      N: { state: 'parked', park: { question: 'n?', clears_when: { kind: 'none' } } },
      U: { state: 'parked', park: { question: 'u?', clears_when: { kind: 'unreadable', at: '2026-12-01T00:00:00Z' } } },
      D: { state: 'done', result: { pr: 5 }, pr_status: { pr: 5, state: 'OPEN' } }, E: { state: 'done', result: { pr: 6 }, pr_status: { pr: 6, state: 'OPEN' } },
      'H-1': held('N'), 'H-2': held('U'), 'H-3': held('D'), 'H-4': held('E'),
    }),
  ], { prWhy: (_ctx, t) => (t.result?.pr === 5 ? 'needs your review' : null) });
  t('owners: clears-when none is the person\'s, a restate desk\'s, a done PR the person\'s only when prWhy says so',
    j(g.roots.map(rootLine).sort()), j(['D 1 person', 'E 1 desk', 'N 1 person', 'U 1 desk']));
}

// Edges: a merged blocker holds nothing, an archived one (read through the queue's tickets) is through,
// and a cycle with no way out has no root.
{
  const q = queue({ A: held('M|Z'), M: { state: 'done', result: { pr: 3 }, pr_status: { pr: 3, state: 'MERGED' } }, C1: held('C2'), C2: held('C1') });
  Object.setPrototypeOf(q.tickets, { Z: { key: 'Z', state: 'done', merged_at: '2026-11-01T00:00:00Z' } });
  const g = buildGraph([{ repo: 'r', batch: null, stateDir: '/s/r', q }]);
  t('a merged or archived blocker holds nothing, and a closed cycle has no root', j(g.roots.map(rootLine)), j([]));
  t('the cycle is reachable both ways', `${g.reaches(q, 'C1', 'C2')} ${g.reaches(q, 'C2', 'C1')} ${g.reaches(q, 'A', 'C1')}`, 'true true false');
}

// ---- AC4's walks: queueGraph over one queue gives desk-q's roots and reach.
{
  const q = queue({ R: { state: 'running' }, S: { state: 'parked', park: { question: 'stopped by the person' } }, A: held('B'), B: held('R|S'), D: held('A|E', { held_outside: 'E' }) });
  const g = queueGraph(q);
  t('queueGraph is built once per queue', queueGraph(q) === g, true);
  t('rootsFrom follows held blockers to the ends of their chains, outside ones included', j([...g.rootsFrom(q, ['A', 'E'], 'D')].sort()), j(['E', 'R', 'S']));
  t('rootsFrom never names the ticket it starts from', j([...g.rootsFrom(q, ['B'], 'R')]), j(['S']));
  t('reaches follows holds only', `${g.reaches(q, 'D', 'R')} ${g.reaches(q, 'R', 'D')}`, 'true false');
}

// ---- AC3: the pass's comparison line against NOTIFY
{
  const g = buildGraph([
    batch('acme__web', '/s/web', { 'WEB-1': held('KAN-1', { held_outside: 'KAN-1' }), Q: { state: 'parked', park: { question: 'copy?' } }, 'WEB-2': held('Q') }),
    batch('acme__api', '/s/api', { 'API-7': held('KAN-1', { held_outside: 'KAN-1' }) }),
  ]);
  const notify = [{ key: 'Q', behind: new Set(['WEB-2']) }];
  t('DS-1139 AC3 the line compares each root with NOTIFY: a root NOTIFY does not name is listed with its count across batches',
    compareLine(g, notify, '/s/web'),
    'WAIT-GRAPH (report only): 2 root(s) hold 3 ticket(s) across every batch; against NOTIFY: KAN-1 graph 2 / not in notify (unknown)');
  t('DS-1139 AC3 a count that differs is named with both counts', compareLine(g, [{ key: 'Q', behind: new Set(['WEB-2', 'WEB-9']) }], '/s/web').split('; ')[1],
    'against NOTIFY: Q graph 1 / notify 2, KAN-1 graph 2 / not in notify (unknown)');
  const same = buildGraph([batch('r', '/s/r', { Q: { state: 'parked', park: { question: 'copy?' } }, 'H-1': held('Q') })]);
  t('DS-1139 AC3 a graph that agrees with NOTIFY says so', compareLine(same, [{ key: 'Q', behind: new Set(['H-1']) }], '/s/r'),
    'WAIT-GRAPH (report only): 1 root(s) hold 1 ticket(s) across every batch; against NOTIFY: the same');
  t('DS-1139 AC3 nothing held and nothing in NOTIFY: no line', compareLine(buildGraph([batch('r', '/s/r', { A: { state: 'running' } })]), [{ key: 'A', behind: new Set() }], '/s/r'), null);
}

// ---- loadBatches: every batch of every repo from disk, the pass's own queue standing in for its file
{
  const repoDir = (slug, name = null) => ({
    queue: join(process.env.DESK_HOME, 'repos', slug, ...(name ? ['batches', name] : []), 'queue.json'),
    state: join(process.env.HOME, '.desk-autopilot', slug, ...(name ? ['batches', name] : [])),
  });
  const write = (p, tickets, files = {}) => {
    mkdirSync(join(p.queue, '..'), { recursive: true });
    mkdirSync(join(p.state, 'triage'), { recursive: true });
    writeFileSync(p.queue, JSON.stringify(queue(tickets)));
    for (const [f, body] of Object.entries(files)) writeFileSync(join(p.state, f), body);
  };
  const web = repoDir('acme__web'), epic = repoDir('acme__web', 'EP-1'), api = repoDir('acme__api');
  write(web, { 'WEB-1': held('KAN-1', { held_outside: 'KAN-1' }) },
    { 'triage/WEB-1.json': j({ blockers: [{ key: 'KAN-1', category: 'new', assignee: 'Dana Ops' }] }) });
  write(epic, { 'WEB-5': held('KAN-1', { held_outside: 'KAN-1' }) });
  write(api, { 'API-7': held('KAN-1', { held_outside: 'KAN-1' }), 'API-9': { state: 'parked', park: { question: 'API-9 copy?' } }, 'API-8': held('API-9') },
    { 'not-now.jsonl': `${j(putOffEntry({ question: 'API-9 copy?', ticket: 'API-9', by: 'Ben', at: '2026-11-29T09:00:00Z', days: LONG }))}\n` });
  const { batches, unread } = loadBatches({ slugs: ['acme__api', 'acme__web'] });
  t('loadBatches reads the standing and named batches of each repo', j(batches.map((b) => `${b.repo} ${b.batch}`)), j(['acme__api null', 'acme__web null', 'acme__web EP-1']));
  const g = buildGraph(batches);
  t('DS-1139 AC1 AC2 from disk: one root over three batches in two repos with its owner from triage, and a root put off in its batch\'s register',
    j(g.roots.map(rootLine).sort()), j(['API-9 1 person dead:put off', 'KAN-1 3 Dana Ops']));
  const own = loadBatches({ slugs: ['acme__api', 'acme__web'], own: { repo: 'acme__web', stateDir: web.state, q: queue({ 'WEB-1': { state: 'running' } }) } });
  t('the pass\'s own queue replaces its file', j(buildGraph(own.batches).roots.map(rootLine).sort()), j(['API-9 1 person dead:put off', 'KAN-1 2 unknown']));
  // DS-1110: the graph is read only. A register still holding legacy lines (real ones, scrubbed) is
  // read migrated in memory, yet left byte for byte as it was, with no legacy copy written beside it.
  const legacyText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'not-now-legacy-real.jsonl'), 'utf8');
  const epicReg = join(epic.state, 'not-now.jsonl');
  writeFileSync(epicReg, legacyText);
  const ro = loadBatches({ slugs: ['acme__web'] });
  t('DS-1110 loadBatches reads a legacy register migrated in memory', (ro.batches.find((b) => b.batch === 'EP-1')?.register.size ?? 0) > 0, true);
  t('DS-1110 loadBatches writes no migration into any batch\'s register', `${readFileSync(epicReg, 'utf8') === legacyText} ${existsSync(join(epic.state, 'not-now.legacy.json'))}`, 'true false');
  writeFileSync(api.queue, '{not json');
  const bad = loadBatches({ slugs: ['acme__api', 'acme__web'] });
  t('a queue that does not read is left out and named', `${bad.batches.length} ${bad.unread.length} ${bad.unread[0]?.startsWith(api.queue)}`, '2 1 true');
}

// ---- cycles across batches, condition edges included, are reported once
{
  const dir = join(T, 'cycles');
  // A pass that prints its verdict: its claims become reports made.
  const reportCycles = (graph, opts) => { const r = reportCyclesOf(graph, opts); r.delivered(); return r.lines; };
  const parkedOn = (cond) => ({ state: 'parked', park: { question: 'waits', clears_when: cond } });
  // WEB-1 in one batch is held behind API-1 in another, which is parked until WEB-1 is done.
  const crossing = () => buildGraph([
    batch('acme__web', '/s/web', { 'WEB-1': held('API-1', { held_outside: 'API-1' }) }),
    batch('acme__api', '/s/api', { 'API-1': parkedOn({ kind: 'ticket-done', ticket: 'WEB-1' }) }),
  ]);
  const g = crossing();
  t('DS-1141 the cycle runs through a condition edge across two batches', j(g.cycles.map((c) => c.edges.map((e) => `${e.from}>${e.to}${e.cond ? ' cond' : ''}`))),
    j([['/s/api\tAPI-1>/s/web\tWEB-1 cond', '/s/web\tWEB-1>/s/api\tAPI-1']]));
  t('DS-1141 a condition edge leaves the roots alone: the parked ticket is still the root', j(g.roots.map(rootLine)), j(['API-1 1 desk']));
  const first = reportCycles(g, { dir });
  t('DS-1141 AC1 the cycle is reported once', first.length, 1);
  t('DS-1141 AC1 the line names both tickets, their batches and the condition',
    /^WAIT-GRAPH CYCLE \(report only\): 2 ticket\(s\) across 2 batch\(es\).*API-1 \(acme__api\) waits on WEB-1 \(acme__web\) \(condition: WEB-1 done\)/.test(first[0] ?? ''), true);
  t('DS-1141 AC2 the same cycle on the next pass, another batch\'s included, is not reported again', reportCycles(crossing(), { dir }).length, 0);
  const none = buildGraph([
    batch('acme__web', '/s/web', { 'WEB-1': held('API-1', { held_outside: 'API-1' }) }),
    batch('acme__api', '/s/api', { 'API-1': parkedOn({ kind: 'ticket-done', ticket: 'OPS-9' }) }),
  ]);
  t('DS-1141 AC3 with no cycle nothing is reported', j(reportCycles(none, { dir })), j([]));
  t('DS-1141 once the cycle is gone and every queue read, it is reported again when it forms again', reportCycles(crossing(), { dir }).length, 1);
  t('DS-1141 with a queue not read, a missing cycle keeps its record', `${reportCycles(none, { dir, complete: false }).length} ${reportCycles(crossing(), { dir }).length}`, '0 0');

  // A pass that dies before its verdict leaves its claim undelivered: the cycle is reported again once
  // the claim lapses, never while that pass may still be running.
  const lapse = join(T, 'cycles-lapse');
  const at = Date.parse('2026-12-01T10:00:00Z');
  const min = 60 * 1000;
  t('DS-1141 a pass that dies after claiming the cycle reports it', reportCyclesOf(crossing(), { dir: lapse, now: at }).lines.length, 1);
  t('DS-1141 its undelivered claim holds the report back for 30 minutes', reportCycles(crossing(), { dir: lapse, now: at + 10 * min }).length, 0);
  t('DS-1141 after that the cycle is reported again', reportCycles(crossing(), { dir: lapse, now: at + 31 * min }).length, 1);
  t('DS-1141 a delivered report stands however old', reportCycles(crossing(), { dir: lapse, now: at + 600 * min }).length, 0);
  t('DS-1141 every marker is written whole: no temporary or moved-aside file is left', j(readdirSync(lapse).filter((f) => !f.endsWith('.json'))), j([]));

  // A pass that claims the cycle, then delivers after another pass dropped it as gone, records nothing.
  const late = join(T, 'cycles-late');
  const slow = reportCyclesOf(crossing(), { dir: late });
  reportCycles(none, { dir: late });
  slow.delivered();
  t('DS-1141 a late delivery does not record a cycle another pass dropped', reportCycles(crossing(), { dir: late }).length, 1);

  // A dry run lists the cycle and records nothing, so the next live pass still reports it.
  const dryDir = join(T, 'cycles-dry');
  t('DS-1141 a dry run lists the cycle and writes no marker', `${reportCycles(crossing(), { dir: dryDir, dry: true }).length} ${existsSync(dryDir)}`, '1 false');
  t('DS-1141 the live pass after a dry run reports it', reportCycles(crossing(), { dir: dryDir }).length, 1);

  // A PR condition reaches the ticket that owns the PR, in its repo; a merged one is no edge.
  const viaPr = (st) => buildGraph([
    batch('acme__web', '/s/web', { 'WEB-2': held('API-2', { held_outside: 'API-2' }) }),
    batch('acme__api', '/s/api', { 'API-2': parkedOn({ kind: 'pr-merged', pr: 7, repo: 'acme/web' }) }),
    batch('acme__web', '/s/web-ep', { 'WEB-3': { state: 'done', result: { pr: 7 }, ...st } }),
  ]);
  t('DS-1141 a PR condition is an edge to the ticket whose PR it is', j(viaPr({ pr_status: { pr: 7, state: 'OPEN' } }).nodes.get('/s/api\tAPI-2').conds), j(['/s/web-ep\tWEB-3']));
  t('DS-1141 once that PR merged it is no edge', j(viaPr({ pr_status: { pr: 7, state: 'MERGED' } }).nodes.get('/s/api\tAPI-2').conds), j([]));

  // Holds alone within one batch are plan-batch's cycle; across two batches they are reported here.
  const inOne = buildGraph([batch('r', '/s/r', { A: held('B'), B: held('A') })]);
  t('DS-1141 a hold cycle within one batch is left to plan-batch', inOne.cycles.length, 0);
  const acrossTwo = buildGraph([batch('r', '/s/r1', { 'R-1': held('R-2', { held_outside: 'R-2' }) }), batch('r', '/s/r2', { 'R-2': held('R-1', { held_outside: 'R-1' }) })]);
  t('DS-1141 a hold cycle across two batches is listed', j(acrossTwo.cycles.map((c) => c.ids)), j([['/s/r1\tR-1', '/s/r2\tR-2']]));
}

// ---- a ticket parked until a named account reviews a PR waits on that review
{
  const { readiness } = await import('../desk/bin/wait-graph.mjs');
  const parked = (login, extra = {}) => ({ state: 'parked', park: { question: 'Wait for the review', since: '2026-12-20T09:00:00.000Z', clears_when: { kind: 'pr-reviewed', pr: 7, login }, ...extra } });
  const edges = (tickets, more) => buildGraph([{ ...batch('acme__web', '/s/web', tickets, more), queue: '/q/web.json' }]).edges.map((e) => [e.from, e.kind, e.to, e.source, e.since]);
  const at = ['/q/web.json', '2026-12-20T09:00:00.000Z'];
  t('DS-2022 AC1 the ticket has an edge to the review, which names the PR and the account', j(edges({ A: parked('agent-pullbot') })), j([['/s/web\tA', 'pr-review', 'review:acme__web#7:agent-pullbot', ...at]]));
  t('DS-2022 readiness does not list it as something a person must settle', j(readiness(buildGraph([batch('acme__web', '/s/web', { A: parked('agent-pullbot') })])).reviews), j([]));
  t('DS-2022 an app with and without its [bot] suffix is one account', new Set(edges({ A: parked('Agent-Pullbot[bot]'), B: parked('agent-pullbot') }).map((e) => e[2])).size, 1);
  t('DS-2022 one the ask gate has put to the person waits on them, not on the review', j(edges({ A: parked('agent-pullbot', { gate: { asked: true } }) }).map((e) => e[1])), j(['person']));
  const off = putOffEntry({ question: 'Wait for the review', ticket: 'A', by: 'Ben', at: '2026-12-20T10:00:00Z', days: LONG });
  t('DS-2022 one the person put off keeps its put-off alone', j(edges({ A: parked('agent-pullbot') }, { register: [off] }).map((e) => e[1])), j(['put-off']));
  t('DS-2022 AC3 once a pass has settled the park there is no review to wait on', j(edges({ A: { ...parked('agent-pullbot'), state: 'triaged' } })), j([]));
}

// ---- DS-1140: the break a dead root's rule recommends, the shadow line, and the reads admit and reconcile make
{
  const { breakOf, deadLines, deadRootsMode, personMoves } = await import('../desk/bin/wait-graph.mjs');
  const g = buildGraph([
    batch('r', '/s/r', {
      P: { state: 'parked', park: { question: 'later' } }, Q: { state: 'parked', park: { question: 'which copy?' } }, F: { state: 'failed' }, R: { state: 'running' },
      'H-1': held('P'), 'H-2': held('H-1'), 'H-3': held('O-1', { held_outside: 'O-1' }), 'H-4': held('Q'),
    }, {
      triage: { P: { priority: 'Post-launch' }, 'H-3': { blockers: [{ key: 'O-1', category: 'new', priority: 'Post-launch', assignee: 'Pat Person' }] } },
    }),
  ], { person: 'Pat Person' });
  const root = (k) => g.roots.find((r) => r.key === k);
  t('DS-1140 AC1 a post-launch root\'s rule recommends releasing what waits on it', breakOf(root('P')).verb, 'release');
  t('DS-1140 AC1 a put-off root\'s rule recommends answering it', breakOf({ key: 'B', dead: { why: 'put off', by: 'Ben' } }).verb, 'answer');
  t('DS-1140 the break names the root', /from P\b/.test(breakOf(root('P')).text), true);
  t('DS-1140 at shadow the pass says, once per dead root holding its tickets, what needs-you would list',
    j(deadLines(g, '/s/r', 'shadow').map((l) => l.split('; its break')[0])),
    j(['WAIT-GRAPH DEAD ROOT (shadow wait-graph-dead-roots): needs-you would list P once, holding 2 ticket(s), post-launch (priority Post-launch)',
      'WAIT-GRAPH DEAD ROOT (shadow wait-graph-dead-roots): needs-you would list O-1 once, holding 1 ticket(s), post-launch (priority Post-launch)']));
  t('DS-1140 negative control: at off and on the pass says nothing', deadLines(g, '/s/r', 'on').length + deadLines(g, '/s/r', 'off').length, 0);
  {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const file = `${mkdtempSync(`${tmpdir()}/dead-lines-`)}/said.json`;
    const said = (gr, o = {}) => deadLines(gr, '/s/r', 'shadow', { file, ...o }).length;
    t('DS-1140 with its file, a dry run says each root and remembers none', `${said(g, { dry: true })} ${said(g, { dry: true })}`, '2 2');
    t('DS-1140 with its file, each dead root is said once, not on every pass', `${said(g)} ${said(g)}`, '2 0');
    const gone = buildGraph([batch('r', '/s/r', { 'H-3': held('O-1', { held_outside: 'O-1' }) }, { triage: { 'H-3': { blockers: [{ key: 'O-1', category: 'new', priority: 'Post-launch' }] } } })]);
    t('DS-1140 a root that cleared is said again once it is dead again', `${said(gone)} ${said(g)}`, '0 1');
  }
  t('DS-1140 the row reads off, shadow or on, anything else off', j(['on', ' Shadow ', 'yes', null].map(deadRootsMode)), j(['on', 'shadow', 'off', 'off']));

  // A ticket not yet admitted: its blockers, through a chain, end at a dead root; its own record names an outside one post-launch.
  t('DS-1140 AC2 a blocker whose chain ends at a dead root is found before admit', j(g.deadFrom('/s/r', ['H-2']).map((r) => `${r.key} ${r.dead.why}`)), j(['P post-launch']));
  t('DS-1140 AC2 an outside blocker its own record gives a post-launch priority is a dead root', j(g.deadFrom('/s/r', ['NEW-9'], [{ key: 'NEW-9', priority: 'Post-launch' }]).map((r) => r.key)), j(['NEW-9']));
  t('DS-1140 AC2 negative control: a blocker ending at a live root is no dead root', j(g.deadFrom('/s/r', ['H-4', 'F'])), j([]));
  {
    // A post-launch blocker of the same batch whose merge is recorded, its Jira still open: through, so no wait.
    const m = buildGraph([batch('r', '/s/r', {
      M: { state: 'done', merged_at: '2026-12-07T00:00:00Z' }, N: { state: 'queued' }, 'H-5': held('M'),
    }, { triage: { M: { priority: 'Post-launch' }, N: { priority: 'Post-launch' } } })]);
    t('DS-1140 AC2 a merged same-batch blocker is no dead root at admit, as buildGraph drops its edge', j(m.deadFrom('/s/r', ['M'])), j([]));
    t('DS-1140 AC2 a merged same-batch blocker behind a chain is no dead root either', j(m.deadFrom('/s/r', ['H-5'])), j([]));
    t('DS-1140 AC2 negative control: an unmerged post-launch same-batch blocker is still a dead root', j(m.deadFrom('/s/r', ['N']).map((r) => r.key)), j(['N']));
  }
  {
    // H-6 held on outside O-2, post-launch: an edge `lifts` drops is no wait at any hop, the joining ticket's or H-6's.
    const l = buildGraph([batch('r', '/s/r', { 'H-6': held('O-2', { held_outside: 'O-2' }) },
      { triage: { 'H-6': { blockers: [{ key: 'O-2', category: 'new', priority: 'Post-launch' }] } } })]);
    const asked = [];
    const lifts = (from, to, owner) => { asked.push(`${from?.key ?? '-'}>${to.key} ${owner().outside}`); return to.key === 'O-2'; };
    t('DS-1140 AC2 an edge lifted behind a held ticket is no wait: no dead root', j(l.deadFrom('/s/r', ['H-6'], [], { lifts })), j([]));
    t('DS-1140 AC2 lifts is asked at the first hop and at each later edge, with the node\'s owner', j(asked), j(['->H-6 false', 'H-6>O-2 true']));
    t('DS-1140 AC2 negative control: with no lifts the same chain ends at the dead root', j(l.deadFrom('/s/r', ['H-6']).map((r) => r.key)), j(['O-2']));
    t('DS-1140 AC2 an outside blocker lifted at the first hop is no wait either', j(l.deadFrom('/s/r', ['O-2'], [], { lifts })), j([]));
  }
  t('DS-1140 the person moves next only on a node of theirs in a batch',
    j([{ owner: 'person', outside: false }, { owner: 'person', outside: true }, { owner: 'desk', outside: false }].map(personMoves)), j([true, false, false]));

  // Who moves next on a blocker, as reconcile asks it of an edge.
  t('DS-1140 AC4 a blocker parked on the person is the person\'s edge', j(g.ownerFrom('/s/r', 'Q')), j({ owner: 'person', outside: false }));
  t('DS-1140 AC3 a blocker desk moves is desk\'s edge', j(g.ownerFrom('/s/r', 'R')), j({ owner: 'desk', outside: false }));
  t('DS-1140 an outside blocker assigned to the person reads as outside', j(g.ownerFrom('/s/r', 'O-1')), j({ owner: 'person', outside: true }));
}

// ---- DS-1805: typed edges for epic bases, PR state and merge drivers
{
  const { driverState } = await import('../desk/bin/wait-graph.mjs');
  const AT = '2026-12-18T09:00:00.000Z';
  const since = (x) => ({ ...x, park: { ...x.park, since: AT } });
  const openPr = (pr, status = {}, extra = {}) => ({ state: 'done', result: { pr }, added_at: AT, pr_status: { pr, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head_at: AT, at: AT, ...status }, ...extra });
  // The shape of an epic PR holding a long chain: an epic batch whose children have all merged into its
  // base and whose epic PR is open, a standing batch on main whose first ticket waits on one of those
  // children and 30 more chained behind it, one held on the epic key itself, and a child parked on a
  // commit already on the epic base.
  const epicChain = () => {
    // Its hold context never ages a park, so the child parked on a commit stays a Waiting row whatever today's date.
    const epic = {
      repo: 'acme__app', batch: 'ABC-1', stateDir: '/s/epic', queue: '/q/epic/queue.json', ctx: { ...NOBODY, clearsWhenMs: Infinity },
      q: { epic: 'ABC-1', base: 'epic/ABC-1', promotion: { pr: 901, at: AT }, tickets: {
        'ABC-2': { key: 'ABC-2', state: 'done', result: { pr: 902 }, merged_at: AT, pr_status: { pr: 902, state: 'MERGED' } },
        'ABC-3': since({ key: 'ABC-3', state: 'parked', promotion_wait: 'abc123', park: { question: 'waits for abc123 on main', clears_when: { kind: 'commit-on', sha: 'abc123', branch: 'main' } } }),
      } },
    };
    const chain = { 'ABC-10': since(held('ABC-2', { held_outside: 'ABC-2' })), 'ABC-50': since(held('ABC-1', { held_outside: 'ABC-1' })) };
    for (let i = 11; i <= 40; i++) chain[`ABC-${i}`] = since(held(`ABC-${i - 1}`));
    return [epic, { ...batch('acme__app', '/s/std', chain), queue: '/q/std/queue.json' }];
  };
  const g = buildGraph(epicChain());
  const [top] = view(epicChain()).roots;
  t('DS-1805 AC1 the epic PR is the root of the typed edges', `${top.id} ${top.key} ${top.kind}`, 'pr:acme__app#901 #901 epic-pr');
  t('DS-1805 AC1 it holds at least 30 tickets', top.frees.count >= 30, true);
  t('DS-1805 AC1 it holds the chain, the ticket on the epic key and the child on a commit already on the base', top.frees.count, 33);
  const kinds = (from) => j((g.nodes.get(from).edges).map((e) => `${e.kind}>${e.to}`));
  t('DS-1805 AC1 the chain\'s head waits on-base on the epic, not on the merged child', kinds('/s/std\tABC-10'), j(['on-base>epic:acme__app:ABC-1']));
  t('DS-1805 AC1 a ticket held on the epic key waits on-base on the epic', kinds('/s/std\tABC-50'), j(['on-base>epic:acme__app:ABC-1']));
  t('DS-1805 AC1 a child parked on a commit already on its base waits on-base on the epic', kinds('/s/epic\tABC-3'), j(['on-base>epic:acme__app:ABC-1']));
  t('DS-1805 AC1 the epic waits on its open epic PR', kinds('epic:acme__app:ABC-1'), j(['epic-merge>pr:acme__app#901']));
  t('DS-1805 AC1 the rest of the chain keeps its blocks edges', kinds('/s/std\tABC-11'), j(['blocks>/s/std\tABC-10']));
  t('DS-1805 existing callers unchanged: roots over waits still end at the merged child', j(g.roots.map((r) => `${r.key} ${r.count}`)), j(['ABC-2 31', 'ABC-1 1']));
  t('DS-1805 existing callers unchanged: waits stay ids', j(g.nodes.get('/s/std\tABC-10').waits), j(['/s/epic\tABC-2']));
  t('DS-1805 AC4 every edge carries its kind, source file and start time',
    g.edges.filter((e) => !e.kind || !e.source || !e.since).length, 0);
  t('DS-1805 AC4 an edge names the queue file it was read from', g.nodes.get('/s/std\tABC-10').edges[0].source, '/q/std/queue.json');
  t('DS-1805 AC4 an on-base edge starts when the blocker merged into its epic base', g.nodes.get('/s/std\tABC-10').edges[0].since, AT);

  // Once the epic PR has taken the child to main the chain is no longer on-base; before an epic PR is
  // open the epic waits on the children still holding it.
  const landed = epicChain();
  landed[0].q.promotion = { pr: 901, at: AT, merged_at: '2026-12-19T09:00:00.000Z' };
  t('DS-1805 a child the epic PR has promoted is a plain blocks edge again', j(buildGraph(landed).nodes.get('/s/std\tABC-10').edges.map((e) => e.kind)), j(['blocks']));
  const early = epicChain();
  early[0].q.promotion = null;
  early[0].q.tickets['ABC-4'] = { key: 'ABC-4', state: 'running', added_at: AT };
  const eg = buildGraph(early);
  t('DS-1805 before its epic PR opens, the epic waits on each child holding it', j(eg.nodes.get('epic:acme__app:ABC-1').edges.map((e) => `${e.kind}>${e.key} ${e.why}`)), j(['epic-merge>ABC-4 running']));
  t('DS-1805 so that child is the root', view(early).roots[0].key, 'ABC-4');

  // ---- AC2: a done ticket's open PR, and what stops it merging
  const prg = buildGraph([{ ...batch('acme__app', '/s/pr', {
    'P-1': openPr(11, { isDraft: true }),
    'P-2': openPr(12, { checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }] }),
    'P-3': openPr(13, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }),
    'P-4': openPr(14, { mergeState: 'BEHIND' }),
    'P-5': openPr(15, {}, { fix_tries: [1, 2, 3, 4].map((i) => ({ kind: 'review', at: AT, findings: [{ text: `a.mjs:${i} wrong` }] })) }),
    'P-6': openPr(16, {}, { fix_tries: [{ kind: 'red', at: AT }, { kind: 'red', at: AT }] }),
    'P-7': openPr(17),
    'P-8': { ...openPr(18), pr_status: { pr: 18, state: 'MERGED' } },
  }), queue: '/q/pr/queue.json' }]);
  const states = (k) => { const e = prg.nodes.get(`/s/pr\t${k}`).edges.find((x) => x.kind === 'pr-state'); return e ? e.states : null; };
  t('DS-1805 AC2 a draft PR\'s edge names draft', j(states('P-1')), j(['draft']));
  t('DS-1805 AC2 a red PR\'s edge names red', j(states('P-2')), j(['red']));
  t('DS-1805 AC2 a conflicted PR\'s edge names conflict', j(states('P-3')), j(['conflict']));
  t('DS-1805 AC2 a PR behind its base names behind', j(states('P-4')), j(['behind']));
  t('DS-1805 AC2 a PR out of review tries names review-tries', states('P-5').includes('review-tries'), true);
  t('DS-1805 AC2 a PR out of fix tries names fix-tries', j(states('P-6')), j(['fix-tries']));
  t('DS-1805 AC2 a mergeable open PR still has its edge, naming nothing', j(states('P-7')), j([]));
  t('DS-1805 AC2 a merged PR has no pr-state edge', states('P-8'), null);
  t('DS-1805 AC2 the edge goes to the PR node', prg.nodes.get('/s/pr\tP-1').edges[0].to, 'pr:acme__app#11');

  // ---- AC3: a batch whose driver is dead or archived
  const drvBatch = (driver) => [{ ...batch('acme__app', '/s/d', { 'D-1': openPr(21), 'D-2': openPr(22), 'D-3': { state: 'running' } }), batch: 'b1', driver }];
  const drv = (driver) => buildGraph(drvBatch(driver)), stopped = { state: 'dead', source: '/s/d/merge-driver.log', since: AT };
  const dead = drv(stopped);
  t('DS-1805 AC3 each unmerged PR of a batch whose driver is dead has an edge to that driver',
    j(['pr:acme__app#21', 'pr:acme__app#22'].map((id) => dead.nodes.get(id).edges.map((e) => `${e.kind}>${e.to} ${e.state}`))),
    j([['driver>driver:acme__app:b1 dead'], ['driver>driver:acme__app:b1 dead']]));
  t('DS-1805 AC3 so the dead driver is the root holding both tickets', view(drvBatch(stopped)).roots.map(heldBy).join(), 'driver:acme__app:b1 2');
  t('DS-1805 AC3 an archived batch\'s PRs wait on its driver too', drv({ state: 'archived', source: '/s/d/archive-driver-stopped.json', since: AT }).nodes.get('pr:acme__app#21').edges[0].state, 'archived');
  t('DS-1805 AC3 negative control: a live driver gives no driver edge', drv(null).nodes.get('pr:acme__app#21').edges.length, 0);
  // Whatever the ticket's state, and with no ticket at all: every PR the queue does not record merged.
  const waiting = buildGraph([{ ...batch('acme__app', '/s/u', {
    'U-1': { state: 'parked', draft_pr: 31, park: { question: 'copy?' } }, 'U-2': { state: 'done', result: { pr: 32 } },
    'U-3': { ...openPr(33), merged_at: '2026-12-01T09:00:00.000Z' }, 'U-4': { state: 'done', result: { pr: 34 }, pr_status: { pr: 34, state: 'MERGED' } },
    'U-5': { state: 'done', result: { pr: 35 }, pr_status: { pr: 35, state: 'CLOSED' } },
  }), driver: { state: 'dead', source: '/s/u/merge-driver.log', since: AT } }].map((b) => ({ ...b, q: { ...b.q, ticketless_prs: [{ pr: 36 }] } })));
  t('DS-1805 AC3 a parked ticket\'s draft, a PR with no status read yet, a reworked ticket\'s new PR and one no ticket owns all wait on the dead driver, a merged or closed one does not',
    j(waiting.edges.filter((e) => e.kind === 'driver').map((e) => e.from)), j([31, 32, 33, 36].map((n) => `pr:acme__app#${n}`)));
  // Read from disk: an archive marker, a handed-over batch with no driver holding its lock, and the
  // batches the driver's sweep runs no loop for on purpose (driver-sweep.mjs batchSkip).
  const sd = join(T, 'drv');
  mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, 'merge-driver.log'), 'stopped\n');
  // acme__granted lets desk merge (§3 standing-merge yes); acme__app has no config, so no merge grant.
  mkdirSync(join(T, 'config', 'repos', 'acme__granted'), { recursive: true });
  writeFileSync(join(T, 'config', 'repos', 'acme__granted', 'config.md'), '## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| `standing-merge` | `yes` |\n');
  const swept = { supervised: true, tickets: { 'D-1': { key: 'D-1' } } };
  const deadAt = driverState('acme__granted', sd, swept);
  t('DS-1805 AC3 a handed-over, granted batch whose driver holds no lock reads dead, from its log', `${deadAt?.state} ${deadAt?.source}`, `dead ${join(sd, 'merge-driver.log')}`);
  t('DS-1805 AC3 a batch not handed over has no driver to wait on', driverState('acme__granted', sd, { ...swept, supervised: false }), null);
  t('DS-1805 AC3 a handed-over batch with no merge grant has no driver to wait on: the person merges', driverState('acme__app', sd, swept), null);
  t('DS-1805 AC3 a named batch with no tickets has no driver to wait on', driverState('acme__granted', sd, { ...swept, tickets: {} }, { batch: 'b1' }), null);
  const sd2 = join(T, 'drv-nolog'), sq2 = join(sd2, 'queue.json');
  mkdirSync(sd2, { recursive: true });
  writeFileSync(sq2, '{}\n');
  const noLog = driverState('acme__granted', sd2, swept, { queue: sq2 });
  t('DS-1805 AC4 a dead driver with no log names the queue that hands it over, and that file\'s time', `${noLog?.source} ${!!noLog?.since}`, `${sq2} true`);
  writeFileSync(join(sd, 'archive-driver-stopped.json'), JSON.stringify({ at: AT }));
  t('DS-1805 AC3 a batch being archived reads archived, from its marker\'s time', j(driverState('acme__app', sd, {})), j({ state: 'archived', source: join(sd, 'archive-driver-stopped.json'), since: AT }));

  // ---- the zero-worker day, from disk: two made-up queues with the shape of that day's (nothing queued or
  // running, 32 tickets of the standing batch behind one open epic PR whose children have all merged)
  {
    const fixture = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wait-graph', f), 'utf8');
    const place = (slug, name, body) => {
      const sub = name ? ['batches', name] : [];
      const dir = join(process.env.DESK_HOME, 'repos', slug, ...sub), state = join(process.env.HOME, '.desk-autopilot', slug, ...sub);
      for (const d of [dir, state]) mkdirSync(d, { recursive: true });
      writeFileSync(join(dir, 'queue.json'), body);
      return { queue: join(dir, 'queue.json'), state };
    };
    const day = (slug) => ({ std: place(slug, null, fixture('standing-queue.json')), epic: place(slug, 'ABC-1', fixture('epic-queue.json')),
      graph: () => buildGraph(loadBatches({ slugs: [slug] }).batches), view: () => view(loadBatches({ slugs: [slug] }).batches) });
    // acme__shop has no merge grant, so no driver is owed.
    const shop = day('acme__shop'), z = shop.graph(), zv = shop.view();
    t('DS-1805 AC1 the fixture has no worker running and none to start', [...z.nodes.values()].filter((n) => ['running', 'queued', 'triaged'].includes(n.t?.state)).length, 0);
    t('DS-1805 AC1 its epic PR is the top root, holding 33 tickets: 32 of the standing batch and one of its own', heldBy(zv.roots[0]), 'pr:acme__shop#901 33');
    t('DS-1805 AC1 beside it, the parked ticket the person answers, holding itself and one more, and the draft PR are roots of their own', j(zv.roots.slice(1).map((r) => `${r.key} ${r.authority} ${r.frees.count}`)), j(['ABC-51 person:you 2', '#950 desk-auto 1']));
    // The person holds three: that ticket, the one behind it, and the epic's child whose wait on a commit has
    // aged past a day, which desk-q lists under Needs you.
    t('DS-1805 AC1 the person is waited on by that ticket and by the epic child whose park has aged', j(z.edges.filter((e) => e.to === 'person:you').map((e) => e.from.split('\t')[1]).sort()), j(['ABC-51', 'ABC-7']));
    t('DS-1806 AC3 a park aged into Needs you keeps its on-base edge and waits on the person too', j(z.nodes.get(`${shop.epic.state}\tABC-7`).edges.map((e) => e.kind)), j(['on-base', 'person']));
    t('DS-1805 AC4 every edge read from disk has its kind, source file and start time', z.edges.filter((e) => !e.kind || !existsSync(e.source ?? '') || !e.since).length, 0);
    t('DS-1805 AC4 the epic\'s wait starts when its PR was recorded', z.nodes.get('epic:acme__shop:ABC-1').edges[0].since, AT);
    // An archived epic batch: its driver would have merged the epic PR, so that driver is the root.
    writeFileSync(join(shop.epic.state, 'archive-driver-stopped.json'), JSON.stringify({ at: AT }));
    const arch = shop.graph();
    t('DS-1805 AC3 with every child merged, an archived epic batch\'s own open epic PR waits on its driver',
      j(arch.nodes.get('pr:acme__shop#901').edges.map((e) => `${e.kind}>${e.to} ${e.state} ${e.since}`)), j([`driver>driver:acme__shop:ABC-1 archived ${AT}`]));
    t('DS-1805 AC3 so that driver is the root holding all 33', heldBy(shop.view().roots[0]), 'driver:acme__shop:ABC-1 33');
    // acme__granted lets desk merge, and neither batch's driver holds its lock: both are dead.
    const dead = day('acme__granted').graph();
    t('DS-1805 AC3 a dead driver holds its batch\'s open PRs, the epic PR and the ticket PR alike',
      j(['901', '950'].map((n) => dead.nodes.get(`pr:acme__granted#${n}`).edges.map((e) => `${e.to} ${e.state}`))),
      j([['driver:acme__granted:ABC-1 dead'], ['driver:acme__granted:standing dead']]));
  }
  // A later epic PR's record: `since` is the merge before it, `at` its own start.
  {
    const again = epicChain();
    again[0].q.promotion = { pr: 910, since: '2026-12-10T09:00:00.000Z', merged: [{ pr: 901, merged_at: '2026-12-10T09:00:00.000Z' }], at: AT };
    const e = buildGraph(again).nodes.get('epic:acme__app:ABC-1').edges[0];
    t('DS-1805 AC4 a second epic PR\'s wait starts at its own record, not at the last one\'s merge', `${e.to} ${e.since}`, `pr:acme__app#910 ${AT}`);
    const drvOf = (q) => buildGraph([{ repo: 'acme__app', batch: 'f1', stateDir: '/s/f', queue: '/q/f/queue.json', q: { epic: 'ABC-1', base: 'feat/ABC-1', tickets: {}, ...q }, driver: { state: 'dead', source: '/q/f/queue.json', since: AT } }]).edges.map((x) => `${x.from}>${x.kind}`);
    t('DS-1805 AC3 a feature batch\'s open promotion PR waits on its dead driver too', j(drvOf({ feature: true, promotion: { pr: 920, at: AT } })), j(['pr:acme__app#920>driver']));
    t('DS-1805 AC3 negative control: a merged one, recorded either way, waits on nothing',
      j([drvOf({ promotion: { pr: 920, at: AT, merged_at: AT } }), drvOf({ feature: true, promotion: { pr: 920, at: AT, merged: [{ pr: 920, merged_at: AT }] } })]), j([[], []]));
  }

  // ---- red and the fix tries read as prNeed reads them, and every edge's source and time
  const { prStates } = await import('../desk/bin/wait-graph.mjs');
  const advisoryRed = openPr(31, { checks: [{ name: 'preview', status: 'completed', conclusion: 'failure' }, { name: 'tests', status: 'completed', conclusion: 'success' }] });
  t('DS-1805 AC2 a PR failing only an advisory check is not red', j(prStates(advisoryRed, advisoryRed.pr_status, { required: ['tests'], advisory: ['preview'] })), j([]));
  const twoRed = openPr(32, {}, { fix_tries: [{ kind: 'red', at: AT }, { kind: 'red', at: AT }] });
  t('DS-1805 AC2 under the progress budget two red tries leave tries, as prNeed counts them', j(prStates(twoRed, twoRed.pr_status, { levers: { on: ['progress-budget'], unknown: [] } })), j([]));
  const { onDisk } = await import('../desk/bin/wait-graph.mjs');
  const od = onDisk('acme__app', null, join(T, 'od'), { tickets: {} });
  t('DS-1805 AC4 a batch read with no queue path names the queue file its repo keeps', od.queue, join(process.env.DESK_HOME, 'repos', 'acme__app', 'queue.json'));
  t('DS-1805 AC2 a repo whose rows cannot be read gives prNeed\'s gate: no checks, every lever off', j(od.gate), j({ required: [], advisory: [], levers: { on: [], unknown: [] } }));
  const bare = buildGraph([{ ...batch('acme__app', '/s/bare', { 'B-1': { state: 'parked', held_by: 'B-2', park: { question: 'held by orchestrator: blocked by B-2 — starts once their PRs merge' } }, 'B-2': { state: 'running' } }), queue: '/q/bare/queue.json', queueAt: AT }]);
  t('DS-1805 AC4 a wait the queue keeps no time for starts at the queue file\'s last write', bare.nodes.get('/s/bare\tB-1').edges[0].since, AT);

  // ---- AC5: the same inputs give the same output, with no network call
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; throw new Error('no network'); };
  const out = () => { const x = buildGraph(epicChain()); return j({ edges: x.edges, view: view(epicChain()) }); };
  const first = out();
  t('DS-1805 AC5 building the graph twice gives identical output', out() === first, true);
  t('DS-1805 AC5 no network call is made', calls, 0);
  globalThis.fetch = realFetch;
}

// ---- DS-1806: typed edges for people, put-offs, machine holds, designs, an empty backlog and relayed approvals
{
  const AT = '2026-12-20T09:00:00.000Z';
  const kinds = (g, from) => j(g.nodes.get(from).edges.map((e) => `${e.kind}>${e.to}`));

  // ---- AC1: a made-up queue with the shape of that day's design holds, read from disk: 7 tickets parked
  // on designs no worker can read (5 design snapshots, 2 lane D canvases not saved) and 9 held behind them
  {
    const body = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wait-graph', 'design-queue.json'), 'utf8');
    const dir = join(process.env.DESK_HOME, 'repos', 'acme__ninja'), state = join(process.env.HOME, '.desk-autopilot', 'acme__ninja');
    for (const d of [dir, state]) mkdirSync(d, { recursive: true });
    writeFileSync(join(dir, 'queue.json'), body);
    const { batches } = loadBatches({ slugs: ['acme__ninja'] });
    const g = buildGraph(batches), v = view(batches), [top] = v.roots;
    t('DS-1806 AC1 the design root is the one root, cleared by a session', j(v.roots.map((r) => `${r.id} ${r.kind} ${r.authority}`)), j(['design:acme__ninja design session:an interactive session']));
    t('DS-1806 AC1 it holds the 7 design tickets and the 9 behind them', top.frees.count, 16);
    t('DS-1806 AC1 the 7 design tickets wait on it directly', j(g.edges.filter((e) => e.kind === 'design').map((e) => e.from.split('\t')[1])), j(['PN-1', 'PN-2', 'PN-3', 'PN-4', 'PN-5', 'PN-6', 'PN-7']));
    t('DS-1806 AC1 it names the designs to snapshot', j([...g.nodes.get(top.id).urls].sort()), j(['aaaa-1', 'bbbb-2', 'cccc-3'].map((x) => `https://claude.ai/public/artifacts/${x}`)));
    t('DS-1806 AC1 every edge read from disk has its kind, source file and start time', g.edges.filter((e) => !e.kind || !existsSync(e.source ?? '') || !e.since).length, 0);
    t('DS-1806 AC6 negative control: every parked row of the fixture is explained', v.unexplained.length, 0);
  }

  // ---- AC2: a failing health check that holds spawns
  {
    const h = { ...batch('acme__app', '/s/h', { 'H-1': { state: 'queued' }, 'H-2': { state: 'triaged' }, 'H-3': { state: 'running' } }),
      health: { at: AT, failing: ['gh', 'browser'], holding: ['gh'], since: { gh: '2026-12-20T08:00:00.000Z' }, fixes: { gh: 'gh auth login' } }, healthFile: '/s/h/health.json' };
    const repos = [h, batch('acme__app', '/s/h2', { 'H-5': { state: 'queued' } }), batch('acme__web', '/s/w', { 'W-1': { state: 'queued' } })];
    const g = buildGraph(repos);
    const hs = g.edges.filter((e) => e.kind === 'health');
    t('DS-1806 AC2 every ready ticket in that repo, in each of its batches, has an edge to the failing check', j(hs.map((e) => `${e.from}>${e.to}`)),
      j(['/s/h\tH-1', '/s/h\tH-2', '/s/h2\tH-5'].map((f) => `${f}>health:acme__app:gh`)));
    t('DS-1806 AC2 the edge names the health file and when the check began failing', `${hs[0].source} ${hs[0].since}`, '/s/h/health.json 2026-12-20T08:00:00.000Z');
    t('DS-1806 AC2 the check is the root of those tickets, with its fix', j(view(repos).roots.map((r) => `${heldBy(r)} ${r.action}`)), j(['health:acme__app:gh 3 fix health gh: gh auth login']));
    t('DS-1806 AC2 negative control: a failing check that holds nothing, a running ticket and another repo give no health edge',
      j(['/s/h\tH-3', '/s/w\tW-1'].map((id) => g.nodes.get(id).edges.length).concat(g.nodes.has('health:acme__app:browser'))), j([0, 0, false]));
    const newer = { ...batch('acme__app', '/s/h3', {}), health: { at: '2026-12-20T10:00:00.000Z', failing: [], holding: [] }, healthFile: '/s/h3/health.json' };
    t('DS-1806 AC2 negative control: an older batch\'s record is not read once a newer one holds nothing', buildGraph([h, newer]).edges.filter((e) => e.kind === 'health').length, 0);
  }

  // A lane D park with no canvas at all has nothing for a session to snapshot: no design edge.
  {
    const g = buildGraph([batch('acme__app', '/s/d', {
      'D-1': { state: 'parked', park: { question: 'lane D — it links no Claude Design canvas', since: AT } },
      'D-2': { state: 'parked', park: { question: 'lane D — its only design is a Figma frame, which a worker cannot read', since: AT } },
    })]);
    t('DS-1806 AC1 negative control: a lane D park with no canvas to snapshot waits on no design node', g.edges.filter((e) => e.kind === 'design').length, 0);
  }

  // ---- AC3: needs-you items and put-offs, each to the person or session that acts, from §4 People
  {
    const people = { designer: 'Dee Signer (dee)', 'product-owner': 'you', 'infra-owner': 'Ivan Ops', 'code-reviewer': 'none' };
    const pb = { ...batch('acme__app', '/s/p', {
      'N-1': { state: 'parked', park: { question: 'Which colour should the sample button be?', since: AT } },
      'N-2': { state: 'parked', park: { question: 'This needs production access to the AWS account. Not reached: the PR', since: AT } },
      'N-3': { state: 'parked', park: { question: 'lane C: agree the plan before any code', since: AT } },
      'N-4': { state: 'parked', park: { question: 'Which copy goes on the banner?', since: AT } },
      'N-5': { state: 'failed', added_at: AT },
      'N-6': { state: 'parked', park: { question: 'Needs a design decision on the header spacing', since: AT } },
      'N-7': { state: 'parked', held_by: 'N-1', park: { question: 'held by orchestrator: blocked by N-1 — starts once their PRs merge', since: AT } },
    }, { register: [putOffEntry({ ticket: 'N-4', question: 'Which copy goes on the banner?', by: 'Joni', at: AT, days: LONG })] }),
    people, me: 'Ben', queue: '/q/p/queue.json', registerFile: '/s/p/not-now.jsonl' };
    const g = buildGraph([pb]);
    t('DS-1806 AC3 a question no role owns goes to the person', kinds(g, '/s/p\tN-1'), j(['person>person:Ben']));
    t('DS-1806 AC3 an infrastructure step goes to the infra owner config §4 People names', kinds(g, '/s/p\tN-2'), j(['person>person:Ivan Ops']));
    t('DS-1806 AC3 the edge names the role', g.nodes.get('/s/p\tN-2').edges[0].role, 'infra-owner');
    t('DS-1806 AC3 a design call goes to the designer', kinds(g, '/s/p\tN-6'), j(['person>person:Dee Signer']));
    t('DS-1806 AC3 a step only a session takes goes to a session', kinds(g, '/s/p\tN-3'), j(['session>session:acme__app']));
    t('DS-1806 AC3 a put-off goes to the owner it names, read from the not-now register', j(g.nodes.get('/s/p\tN-4').edges.map((e) => `${e.kind}>${e.to} ${e.source} ${e.since}`)), j([`put-off>person:Joni /s/p/not-now.jsonl ${AT}`]));
    t('DS-1806 AC3 a failed ticket goes to the person', kinds(g, '/s/p\tN-5'), j(['person>person:Ben']));
    t('DS-1806 AC3 a ticket held behind one keeps its blocks edge alone, so the person is its root', kinds(g, '/s/p\tN-7'), j(['blocks>/s/p\tN-1']));
    const bens = view([pb]).roots.filter((r) => r.authority === 'person:Ben');
    t('DS-1806 AC3 so the person holds both, and the failed ticket', j([...new Set(bens.flatMap((r) => [...r.frees.startable, ...r.frees.closes]))].sort()), j(['N-1', 'N-5', 'N-7']));
    // The rows read from a repo's own config on disk.
    mkdirSync(join(T, 'config', 'repos', 'acme__people'), { recursive: true });
    writeFileSync(join(T, 'config', 'repos', 'acme__people', 'config.md'), '## 1. Who you are in this repo\n\n| Field | Value |\n|---|---|\n| Name | `Pat Person` |\n| Jira display name | `Patricia Person` |\n\n## 4. People\n\n| Field | Value |\n|---|---|\n| Infra and security owner | `Ivan Ops` |\n| Designer | `none` |\n| Product owner | `you` |\n');
    const od = (await import('../desk/bin/wait-graph.mjs')).onDisk('acme__people', null, join(T, 'people'), { tickets: {} });
    t('DS-1806 AC3 a batch read from disk carries its repo\'s People rows and the person\'s name, §1 Name first as the pass routes',`${od.people['infra-owner']} ${od.me}`, 'Ivan Ops Pat Person');
  }

  // ---- AC3: the other rows desk-q lists under Needs you, read with the batch's hold context
  {
    const ctx = { ...NOBODY, live: true, releases: true, unadmitted: (x) => x.key === 'M-1', printedDone: (k) => k === 'M-2' };
    const mb = { ...batch('acme__app', '/s/m', {
      'M-1': { state: 'queued', added_at: AT },
      'M-2': { state: 'triaged', handoff: 'pending', handoff_stage: '4b', updated_at: AT },
      'M-3': { state: 'triaged', outside_blockers: [{ key: 'OUT-1' }], open_questions: 1, updated_at: AT },
      'M-4': held('M-9', { open_questions: 2 }),
      'M-5': { state: 'triaged', worktree_busy: { why: 'uncommitted changes' }, updated_at: AT },
      'M-6': { state: 'triaged', open_questions: 1, updated_at: AT },
      'M-7': held('M-9'),
      'M-8': { state: 'triaged' },
      'M-9': { state: 'running' },
      'M-10': { state: 'queued', added_at: AT },
    }), ctx, me: 'Ben', queue: '/q/m/queue.json' };
    const g = buildGraph([mb]);
    const why = (key) => j(g.nodes.get(`/s/m\t${key}`).edges.map((e) => `${e.kind}>${e.to.split('\t').pop()}${e.why ? ` ${e.why}` : ''}`));
    t('DS-1806 AC3 a queued ticket no pass admits waits on the person', why('M-1'), j(['person>person:Ben unadmitted']));
    t('DS-1806 AC3 a stalled handoff waits on the person', why('M-2'), j(['person>person:Ben stalled-handoff']));
    t('DS-1806 AC3 a ticket stuck behind tickets outside the batch with a question open waits on the person', why('M-3'), j(['person>person:Ben stuck']));
    t('DS-1806 AC3 a held ticket with a triage question of its own waits on the person as well as its blocker', why('M-4'), j(['blocks>M-9', 'person>person:Ben triage-questions']));
    t('DS-1806 AC3 a ticket whose worktree is in use waits on the person', why('M-5'), j(['person>person:Ben worktree']));
    t('DS-1806 AC3 a triaged ticket with a question open waits on the person', why('M-6'), j(['person>person:Ben triage-questions']));
    t('DS-1806 AC3 every Needs-you row of the batch has its person edge, from the queue file', j(g.edges.filter((e) => e.kind === 'person').map((e) => `${e.from.split('\t')[1]} ${e.source}`)),
      j(['M-1', 'M-2', 'M-3', 'M-4', 'M-5', 'M-6'].map((k) => `${k} /q/m/queue.json`)));
    t('DS-1806 AC3 negative control: a held ticket that moves without the person, a ready one, a running one and one queued before any pass get no person edge',
      j(['M-7', 'M-8', 'M-9', 'M-10'].map(why)), j(['["blocks>M-9"]', '[]', '[]', '[]']));
    t('DS-1806 AC3 negative control: without the batch\'s hold context a queued ticket reads as waiting for its first pass', buildGraph([{ ...mb, ctx: undefined }]).nodes.get('/s/m\tM-1').edges.length, 0);
  }

  // ---- AC3: a done ticket's PR, open or closed unmerged, read by the batch's hold context
  {
    const pr = (n, status = {}) => ({ state: 'done', result: { pr: n }, added_at: AT, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head: `h${n}`, head_at: AT, at: AT, ...status } });
    const pb = (over = {}) => ({ ...batch('acme__app', '/s/c', { 'C-1': pr(1, { state: 'CLOSED' }), 'C-2': pr(2) }), me: 'Ben', queue: '/q/c/queue.json', ...over });
    const g = buildGraph([pb()], { prWhy: realPrWhy });
    t('DS-1806 AC3 a ticket whose PR was closed unmerged waits on the person', j(g.nodes.get('/s/c\tC-1').edges.map((e) => `${e.kind}>${e.to} ${e.why}`)), j(['person>person:Ben pr-closed']));
    t('DS-1806 AC3 an open PR nothing merges waits on the person', kinds(g, 'pr:acme__app#2'), j(['person>person:Ben']));
    const merging = buildGraph([pb({ ctx: { ...NOBODY, live: true, releases: true, merges: true } })], { prWhy: realPrWhy });
    t('DS-1806 AC3 negative control: the same PR in a batch whose driver merges it waits on nobody, as desk-q reads it', `${kinds(merging, 'pr:acme__app#2')} ${merging.nodes.get('/s/c\tC-2').row}`, '[] null');
  }

  // ---- AC3: a put-off of any kind goes to the owner it names, not to the person
  {
    const { worktreeBusyText } = await import('../desk/bin/desk-q-model.mjs');
    const off = (ticket, cause, inputs, by = 'Joni') => putOffEntry({ ticket, cause, subject: '', question: `${ticket} ${cause}`, inputs: { ticket, ...inputs }, by, at: AT, days: LONG });
    const busy = { why: 'uncommitted changes' }, design = 'design not snapshotted: https://claude.ai/public/artifacts/dddd-4';
    const tickets = {
      'O-1': { state: 'done', result: { pr: 71 }, added_at: AT, pr_status: { pr: 71, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head: 'aaa', head_at: AT, at: AT } },
      'O-2': { state: 'queued', added_at: AT },
      'O-3': { state: 'triaged', worktree_busy: busy, updated_at: AT },
      'O-4': { state: 'triaged', outside_blockers: [{ key: 'OUT-1', category: 'new' }], open_questions: 1, updated_at: AT },
      'O-5': { state: 'parked', park: { question: design, since: AT } },
      'O-6': { state: 'done', result: { pr: 76 }, added_at: AT, pr_status: { pr: 76, state: 'CLOSED', head: 'bbb', at: AT } },
      'O-7': { state: 'triaged', worktree_busy: busy, updated_at: AT },
    };
    const register = [
      off('O-1', 'pr', { 'pr-head': 'aaa' }),
      off('O-2', 'unadmitted', { need: 'not admitted: its queue entry has stayed queued past a pass, and no pass starts a queued ticket' }),
      off('O-3', 'worktree', { need: worktreeBusyText(busy) }),
      off('O-4', 'held', { need: 'held by OUT-1 (in no batch), outside this batch', blockers: 'OUT-1:new' }),
      putOffEntry({ ticket: 'O-5', question: design, by: 'Joni', at: AT, days: LONG }),
      off('O-6', 'pr', { 'pr-head': 'bbb' }),
      off('O-7', 'worktree', { need: 'worktree in use: something else' }),
    ];
    const ctx = { ...NOBODY, live: true, releases: true, unadmitted: (x) => x.key === 'O-2' };
    const g = buildGraph([{ ...batch('acme__app', join(T, 'offs'), tickets, { register }), ctx, me: 'Ben', registerFile: '/s/o/not-now.jsonl' }], { prWhy: realPrWhy });
    const at = (key) => kinds(g, `${join(T, 'offs')}\t${key}`);
    t('DS-1806 AC3 a PR put off waits on the put-off\'s owner, from the register', j(g.nodes.get('pr:acme__app#71').edges.map((e) => `${e.kind}>${e.to} ${e.source} ${e.since}`)), j([`put-off>person:Joni /s/o/not-now.jsonl ${AT}`]));
    t('DS-1806 AC3 so does an unadmitted ticket, a worktree in use, a ticket held outside the batch and a PR closed unmerged', j(['O-2', 'O-3', 'O-4', 'O-6'].map(at)), j(Array(4).fill('["put-off>person:Joni"]')));
    t('DS-1806 AC3 a design park put off keeps its design edge and waits on the owner too', at('O-5'), j(['design>design:acme__app', 'put-off>person:Joni']));
    t('DS-1806 AC3 negative control: one whose inputs changed since is asked again, so it waits on the person', at('O-7'), j(['person>person:Ben']));
    t('DS-1806 AC3 each put-off row reads Put off', j(['O-1', 'O-2', 'O-5', 'O-7'].map((k) => g.nodes.get(`${join(T, 'offs')}\t${k}`).row)), j(['Put off', 'Put off', 'Put off', 'Needs you']));
  }

  // ---- the graph never writes a register it reads: a legacy one stays as it was, row reads included
  {
    const { onDisk } = await import('../desk/bin/wait-graph.mjs');
    const dir = join(T, 'legacy'), file = join(dir, 'not-now.jsonl');
    mkdirSync(dir, { recursive: true });
    const legacy = `${j({ key: 'abc123abc123', question: 'Which tier?', ticket: 'L-1', at: AT, by: 'Ben', inputs: {}, hash: 'x' })}\n`;
    writeFileSync(file, legacy);
    const b = onDisk('acme__app', null, dir, queue({ 'L-1': { state: 'parked', park: { question: 'Which colour?', since: AT } } }));
    const g = buildGraph([b]);
    t('DS-1806 L1 a parked ticket\'s row is read', g.nodes.get(`${dir}\tL-1`).row, 'Needs you');
    t('DS-1806 L1 reading it writes no migration into the register, nor any file beside it', `${readFileSync(file, 'utf8') === legacy} ${readdirSync(dir).join()}`, 'true not-now.jsonl');
    // A triaged ticket with a question open and an entry of its own is looked up under its needs-you item,
    // whose words are the digest's open questions: they are read from the graph's own register too.
    const dir2 = join(T, 'legacy-triage'), file2 = join(dir2, 'not-now.jsonl');
    mkdirSync(dir2, { recursive: true });
    // A legacy line has no deadline and migrates with one 7 days after its date, so it is dated an hour ago.
    const inputs = { ticket: 'L-2', need: '1 triage question(s) open' };
    const legacy2 = `${legacy}${j({ key: 'def456def456', question: 'L-2 triage', ticket: 'L-2', at: new Date(Date.now() - 3600e3).toISOString(), by: 'Joni', inputs, hash: inputsHash(inputs) })}\n`;
    writeFileSync(file2, legacy2);
    const control = join(T, 'legacy-control');
    mkdirSync(control, { recursive: true });
    writeFileSync(join(control, 'not-now.jsonl'), legacy2);
    openQuestions({ slug: 'acme__app', state: control, queue: join(control, 'queue.json') });
    t('DS-1806 L1 control: the digest\'s own default read migrates that same register on disk', readFileSync(join(control, 'not-now.jsonl'), 'utf8') === legacy2, false);
    const same = () => `${readFileSync(file2, 'utf8') === legacy2} ${readdirSync(dir2).join()}`;
    const tickets = { 'L-2': { state: 'triaged', open_questions: 1, updated_at: AT } };
    const b2 = onDisk('acme__app', null, dir2, queue(tickets));
    const g2 = buildGraph([b2]);
    t('DS-1806 L1 a triaged ticket\'s put-off is found in a legacy register, so its item was built', `${g2.nodes.get(`${dir2}\tL-2`).row} ${kinds(g2, `${dir2}\tL-2`)}`, 'Put off ["put-off>person:Joni"]');
    t('DS-1806 L1 building it writes no migration either', same(), 'true not-now.jsonl');
    // The same with no desk-q listing on the batch, as a batch built in memory has none.
    const g3 = buildGraph([{ ...batch('acme__app', dir2, tickets), register: b2.register }]);
    t('DS-1806 L1 nor does a batch with no listing', `${g3.nodes.get(`${dir2}\tL-2`).row} ${same()}`, 'Put off true not-now.jsonl');
  }

  // ---- AC4: an approval relayed from another session
  {
    const g = buildGraph([{ ...batch('acme__app', '/s/r', {
      'R-1': { state: 'done', approved: true, approved_at: AT, approved_relayed_from: 'session-abc', result: { pr: 5 } },
      'R-2': { state: 'done', approved: true, approved_at: AT, result: { pr: 6 } },
    }), me: 'Ben', queue: '/q/r/queue.json' }]);
    t('DS-1806 AC4 a relayed approval carries a relay edge to that session, and still waits on the person', kinds(g, '/s/r\tR-1'), j(['relay>relay:session-abc', 'person>person:Ben']));
    t('DS-1806 AC4 so it does not count as the person\'s approval', g.nodes.get('/s/r\tR-1').edges.find((e) => e.kind === 'person').why, 'approval');
    t('DS-1806 AC4 negative control: the person\'s own approval has neither', kinds(g, '/s/r\tR-2'), '[]');
  }

  // ---- AC5: a free slot whose admit candidates were all refused
  {
    const intake = { last_run: AT, tickets: {
      'I-1': { at: AT, outcome: 'handed', text: 'lane C: needs a plan first' },
      'I-2': { at: AT, outcome: 'held', text: 'held until I-9 lands' },
      'I-0': { at: '2026-12-01T09:00:00.000Z', outcome: 'admitted', text: 'an earlier run' },
    } };
    const slotBatch = (tickets, i = intake) => [{ ...batch('acme__app', '/s/b', tickets), intake: i, intakeFile: '/s/b/intake.json' }];
    const slot = (...a) => buildGraph(slotBatch(...a)), backlogRoot = (...a) => view(slotBatch(...a)).roots.find((r) => r.kind === 'backlog');
    const g = slot({ 'B-1': { state: 'done', merged_at: AT } });
    const root = g.nodes.get(backlogRoot({ 'B-1': { state: 'done', merged_at: AT } })?.id);
    t('DS-1806 AC5 a backlog root lists each refused candidate\'s reason', j(root?.reasons), j([{ key: 'I-1', outcome: 'handed', why: 'lane C: needs a plan first' }, { key: 'I-2', outcome: 'held', why: 'held until I-9 lands' }]));
    t('DS-1806 AC5 the free slot waits on it, from the intake file at its last run', j(g.edges.map((e) => `${e.from}>${e.kind}>${e.to} ${e.source} ${e.since}`)), j([`slot:acme__app>backlog>backlog:acme__app /s/b/intake.json ${AT}`]));
    t('DS-1806 AC5 an intake run that found no candidates is an empty backlog', j([backlogRoot({}, { last_run: AT, tickets: {} })].map((r) => `${r?.id} ${r?.action}`)), j(['backlog:acme__app add work: no candidate was found']));
    t('DS-1806 AC5 negative control: no backlog root while a ticket runs, or once the last run admitted one',
      j([slot({ 'B-2': { state: 'running' } }), slot({}, { last_run: AT, tickets: { ...intake.tickets, 'I-3': { at: AT, outcome: 'admitted' } } })].map((x) => x.nodes.has('backlog:acme__app'))), j([false, false]));
    // What the run refused with no entry of its own (a ticket still held, one whose PRs could not be read) is
    // in its `refused` record, which names every one.
    const refused = { at: AT, tickets: { 'I-2': { outcome: 'held', text: 'still held: I-9 is not done' }, 'I-4': { outcome: null, text: 'whether another person already has a PR for it could not be read' }, 'I-5': { outcome: 'held', text: 'still held: I-9 is not done' } } };
    const older = { 'I-2': { at: '2026-12-01T09:00:00.000Z', outcome: 'held', text: 'held until I-9 lands' }, 'I-5': { at: '2026-12-21T09:00:00.000Z', outcome: 'admitted', text: 'by hand' } };
    const reasonsOf = (x) => j(x.nodes.get('backlog:acme__app')?.reasons.map((r) => `${r.key} ${r.why}`));
    const names = j(['I-2 still held: I-9 is not done', 'I-4 whether another person already has a PR for it could not be read']);
    t('DS-1806 AC5 the backlog root lists each candidate the run refused with no entry of its own, less one admitted by hand since', reasonsOf(slot({}, { last_run: AT, tickets: older, refused })), names);
    t('DS-1806 AC5 a run whose standing batch could not start counts for nothing else, and its refusals stand', reasonsOf(slot({}, { last_run: null, tickets: older, refused })), names);
    // A slot is free while fewer tickets run, or can start, than the repo's cap.
    const capped = (tickets, over = {}) => buildGraph([{ ...batch('acme__app', '/s/b', tickets), intake, intakeFile: '/s/b/intake.json', cap: 2, ...over }]).nodes.has('backlog:acme__app');
    t('DS-1806 AC5 one worker running with a slot free beside it has a backlog root; two running of two has none',
      j([capped({ 'B-1': { state: 'running' } }), capped({ 'B-1': { state: 'running' }, 'B-2': { state: 'running' } }), capped({ 'B-1': { state: 'running' }, 'B-2': { state: 'triaged' } })]), j([true, false, false]));
    t('DS-1806 AC5 a finished worker and a ticket that needs someone before it can start keep no slot busy',
      capped({ 'B-1': { state: 'running' }, 'B-2': { state: 'running' }, 'B-3': { state: 'triaged', open_questions: 1 } }, { ctx: { ...NOBODY, finished: (k) => k === 'B-2' } }), true);
    t('nor does a triaged ticket the pass will not start, as its last triage did not finish',
      j([capped({ 'B-1': { state: 'running' }, 'B-2': { state: 'triaged' } }, { unfinished: (k) => k === 'B-2' }), capped({ 'B-1': { state: 'running' }, 'B-2': { state: 'running' } }, { unfinished: () => true })]), j([true, false]));

    // The pass's own free-slot admit (candidate-admit.json) refuses candidates too, with or without intake.
    const LATER = '2026-12-20T09:30:00.000Z', EARLIER = '2026-12-20T08:30:00.000Z';
    const admit = { at: LATER, admitted: null, refused: [{ key: 'A-1', why: 'no Acceptance criteria' }, { key: 'I-2', why: 'blocker I-9 is not Done' }], why: null,
      passed_over: { 'A-2': { at: EARLIER, why: 'not admitted A-2: open questions' } } };
    const both = (over, tickets = {}) => buildGraph([{ ...batch('acme__app', '/s/b', tickets), intakeFile: '/s/b/intake.json', admitFile: '/s/b/candidate-admit.json', ...over }]);
    const from = (x) => x.edges.map((e) => `${e.source} ${e.since}`).join();
    const only = both({ admit });
    t('DS-1806 AC5 with no intake run, the root lists what the free-slot admit refused, those passed over in the last day included', reasonsOf(only),
      j(['A-2 not admitted A-2: open questions', 'A-1 no Acceptance criteria', 'I-2 blocker I-9 is not Done']));
    t('DS-1806 AC5 and the slot waits on it from the admit\'s own file and time', from(only), `/s/b/candidate-admit.json ${LATER}`);
    t('DS-1806 AC5 beside an intake run it lists both runs\' refusals, one both refused once by the newer', reasonsOf(both({ intake, admit })),
      j(['A-2 not admitted A-2: open questions', 'A-1 no Acceptance criteria', 'I-2 blocker I-9 is not Done', 'I-1 lane C: needs a plan first']));
    t('DS-1806 AC5 with the intake run the newer, its reason and file are the ones given', `${reasonsOf(both({ intake, admit: { ...admit, at: EARLIER } }))} ${from(both({ intake, admit: { ...admit, at: EARLIER } }))}`,
      `${j(['I-1 lane C: needs a plan first', 'I-2 held until I-9 lands', 'A-2 not admitted A-2: open questions', 'A-1 no Acceptance criteria'])} /s/b/intake.json ${AT}`);
    t('DS-1806 AC5 negative control: no root once the newest run admitted one', both({ intake, admit: { ...admit, admitted: { key: 'A-3' } } }).nodes.has('backlog:acme__app'), false);
    t('DS-1806 AC5 an older run that admitted one leaves the newer run\'s refusals standing', reasonsOf(both({ intake, admit: { ...admit, at: EARLIER, admitted: { key: 'A-3' } } })), j(['I-1 lane C: needs a plan first', 'I-2 held until I-9 lands']));
    t('DS-1806 AC5 a refused candidate since put in a batch of the repo is listed no longer', reasonsOf(both({ admit }, { 'A-1': { state: 'done', merged_at: AT } })), j(['A-2 not admitted A-2: open questions', 'I-2 blocker I-9 is not Done']));
    const none = { at: LATER, admitted: null, refused: [], passed_over: {} };
    t('DS-1806 AC5 an admit that found no candidates is an empty backlog; one whose listing failed says nothing of it',
      j([both({ admit: { ...none, why: 'no candidates' } }), both({ admit: { ...none, listed: false, why: 'Jira did not answer' } })].map(reasonsOf)), '["[]",null]');

    // From disk: a standing slot with no queue file, as before a repo's first batch or after move-batch.mjs.
    const bare = (slug, rows, files) => {
      const state = join(process.env.HOME, '.desk-autopilot', slug), conf = join(T, 'config', 'repos', slug);
      for (const d of [state, conf]) mkdirSync(d, { recursive: true });
      writeFileSync(join(conf, 'config.md'), `## 3b. Autopilot\n\n| Field | Value |\n|---|---|\n${rows.map(([k, v]) => `| ${k} | \`${v}\` |\n`).join('')}`);
      for (const [f, body] of Object.entries(files)) writeFileSync(join(state, f), j(body));
      const { batches, unread } = loadBatches({ slugs: [slug] });
      return `${batches.length} ${unread.length} ${j(buildGraph(batches).nodes.get(`backlog:${slug}`)?.reasons.map((r) => r.key))}`;
    };
    const QUERY = ['Intake query', 'project = ACME'], PROPOSE = ['Propose candidates for a free slot', 'on'], ADMITS = ['Admit candidates for a free slot', 'on'];
    t('DS-1806 AC5 a standing slot with no queue keeps its intake record\'s refusals', bare('acme__bare1', [QUERY], { 'intake.json': intake }), '1 0 ["I-1","I-2"]');
    t('DS-1806 AC5 and its free-slot admit\'s', bare('acme__bare2', [PROPOSE, ADMITS], { 'candidate-admit.json': admit }), '1 0 ["A-2","A-1","I-2"]');
    t('DS-1806 AC5 negative control: a record left by a row since turned off is no word on the backlog', bare('acme__bare3', [PROPOSE], { 'intake.json': intake, 'candidate-admit.json': admit }), '1 0 undefined');
    t('DS-1806 AC5 negative control: a repo with neither a queue nor a record has no batch', bare('acme__bare4', [QUERY], {}), '0 0 undefined');
  }

  // ---- AC6: a Waiting, Needs-you or Put-off row with no edge is listed as unexplained
  {
    const moving = { ...NOBODY, live: true, releases: true };
    const rows = [{ ...batch('acme__app', '/s/x', {
      'X-1': { state: 'parked', held_label: 'blocked-until-2099-01-01', park: { kind: 'date', question: 'held by orchestrator: blocked until 2099-01-01' } },
      'X-2': { state: 'parked', held_by: 'X-3', park: { question: 'held by orchestrator: blocked by X-3 — starts once their PRs merge' } },
      'X-3': { state: 'done', merged_at: AT, result: { pr: 1 }, pr_status: { pr: 1, state: 'MERGED' } },
      'X-4': { state: 'parked', park: { question: 'Which copy?' } },
      'X-5': { state: 'queued' },
    }), ctx: moving }];
    const g = buildGraph(rows);
    t('DS-1806 AC6 the rows with no edge are listed, each with its row', j(view(rows).unexplained.map((u) => `${u.key} ${u.row}`)), j(['X-1 Waiting', 'X-2 Waiting', 'X-5 Waiting']));
    t('DS-1806 AC6 negative control: a row with an edge is not listed', j(g.nodes.get('/s/x\tX-4').edges.map((e) => e.kind)), j(['person']));
    // A running ticket whose worker has finished or gone waits for the pass to record it, as desk-q lists it.
    const fin = view([{ ...batch('acme__app', '/s/f', { 'F-1': { state: 'running' }, 'F-2': { state: 'running' }, 'F-3': { state: 'running' } }),
      ctx: { ...NOBODY, finished: (k) => k === 'F-1', gone: (x) => x.key === 'F-2' } }]);
    t('DS-1806 AC6 a running ticket whose worker finished or has gone is listed as Waiting, one still working is not', j(fin.unexplained.map((u) => `${u.key} ${u.row}`)), j(['F-1 Waiting', 'F-2 Waiting']));
    // Waiting rows that are not parked: a handoff waiting for a slot, a ticket the pass held behind a
    // higher one by priority, and one queued before any pass has run.
    const ctx = { ...NOBODY, live: true, releases: true, priorityFor: (x) => (x.key === 'W-2' ? 'W-9' : null) };
    const waits = [{ ...batch('acme__app', '/s/w', {
      'W-1': { state: 'triaged', handoff: 'pending', waits: { handoff: { held_by: ['W-9'] } } },
      'W-2': { state: 'triaged' },
      'W-3': { state: 'queued' },
      'W-4': { state: 'triaged' },
      'W-5': { state: 'parked', park: { question: 'Which copy?' } },
      'W-9': { state: 'running' },
    }), ctx, me: 'Ben' }];
    const w = buildGraph(waits);
    t('DS-1806 AC6 a Waiting row that is not parked (a slot wait, a priority hold, queued before a pass) is listed too', j(view(waits).unexplained.map((u) => `${u.key} ${u.row}`)), j(['W-1 Waiting', 'W-2 Waiting', 'W-3 Waiting']));
    t('DS-1806 AC6 negative control: a ready or running ticket is in none of those rows, and a Needs-you row has its person edge',
      j(['W-4', 'W-5', 'W-9'].map((k) => `${w.nodes.get(`/s/w\t${k}`).row ?? 'none'} ${w.nodes.get(`/s/w\t${k}`).edges.length}`)), j(['none 0', 'Needs you 1', 'none 0']));
  }
}

// ---- DS-1892: edges name the version they were read at and what an approval on them covers; readiness is
// recomputed only where something changed; cycles and ambiguous keys go to a person with their evidence
{
  const { landedIn, onDisk, readiness, tipIn } = await import('../desk/bin/wait-graph.mjs');
  const AT = '2026-12-01T10:00:00Z';
  const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40), HEAD = 'c'.repeat(40);
  const merged = (pr, sha = OLD) => ({ state: 'done', result: { pr }, merged_at: AT, pr_status: { pr, state: 'MERGED', merge_commit: sha } });
  const todo = (extra = {}) => ({ state: 'triaged', added_at: AT, ...extra });
  // A batch on `base` with a live pass that releases its holds.
  const on = (b, base) => ({ ...b, q: { ...b.q, base }, ctx: { ...NOBODY, live: true, releases: true } });
  // `landed` as a fake adapter: the commits each base has now.
  const has = (bases) => ({ base, commits }) => commits.some((c) => (bases[base] ?? []).includes(c));
  const ready = (r) => j(Object.values(r.entries).filter((e) => e.ready).map((e) => e.key).sort());
  const why = (r, id) => j(r.entries[id].waits.map((w) => `${w.kind} ${w.why}`));

  {
    const g = buildGraph([{ ...on(batch('acme__app', '/s/e', {
      'E-1': held('E-2'), 'E-2': { state: 'running', draft_pr: 7, pr_status: { pr: 7, head: HEAD, state: 'OPEN' }, updated_at: AT },
      'E-3': { state: 'parked', updated_at: AT, draft_pr: 8, pr_status: { pr: 8, head: HEAD, state: 'OPEN' }, park: { question: 'Which copy?', since: AT } },
      'E-4': { state: 'done', result: { pr: 9 }, pr_status: { pr: 9, state: 'OPEN', head: NEW } },
      'E-5': held('E-6'), 'E-6': { state: 'running', updated_at: AT },
    }), 'feat/x'), queue: '/q/e/queue.json', me: 'Ben' }], { prWhy: (_r, x) => (x.key === 'E-4' ? 'needs your review' : null) });
    const edge = (from, kind) => g.nodes.get(from).edges.find((e) => e.kind === kind);
    t('DS-1892 a hold names its source and the head of the PR it waits on', j([edge('/s/e\tE-1', 'blocks').source, edge('/s/e\tE-1', 'blocks').revision]), j(['/q/e/queue.json', HEAD]));
    t('DS-1892 with no PR its revision is the blocker\'s last change', edge('/s/e\tE-5', 'blocks').revision, AT);
    t('DS-1892 a PR edge\'s revision is the PR\'s head', edge('/s/e\tE-4', 'pr-state').revision, NEW);
    t('DS-1892 an approval edge covers one ticket, base and head', j(edge('/s/e\tE-3', 'person').scope), j({ ticket: 'E-3', repo: 'acme__app', base: 'feat/x', head: HEAD }));
    t('DS-1892 a PR\'s approval edge covers its own ticket at that head', j(edge('pr:acme__app#9', 'person').scope), j({ ticket: 'E-4', repo: 'acme__app', base: 'feat/x', head: NEW }));
    t('DS-1892 negative control: a hold carries no approval scope', edge('/s/e\tE-1', 'blocks').scope, null);
  }

  // AC1: A-2 waits on A-1, merged; B-1 and B-2 in another repo have nothing to do with it.
  {
    const graph = (a = {}, b = {}) => buildGraph([
      on(batch('acme__app', '/s/a', { 'A-1': merged(1), 'A-2': held('A-1'), 'A-3': held('A-2'), ...a }), 'main'),
      on(batch('acme__web', '/s/b', { 'B-1': todo(), 'B-2': held('B-1'), ...b }), 'main'),
    ]);
    const first = readiness(graph(), { landed: has({ main: [OLD] }) });
    t('DS-1892 AC1 a merged blocker whose commit is on the base releases its ticket', ready(first), j(['A-2', 'B-1']));
    t('DS-1892 AC1 the critical path counts every ticket behind one', j(['/s/a\tA-2', '/s/a\tA-3', '/s/b\tB-1'].map((id) => first.entries[id].path)), j([4, 2, 4]));
    // The base is rewritten without A-1's commit.
    const moved = readiness(graph(), { prev: first, landed: has({ main: [NEW] }) });
    t('DS-1892 AC1 once the base no longer has that commit the ticket is held again', `${ready(moved)} ${why(moved, '/s/a\tA-2')}`, `${j(['B-1'])} ${j(['blocks not on the base'])}`);
    t('DS-1892 AC1 only the tickets it touches are computed again', j(moved.computed.sort()), j(['/s/a\tA-2', '/s/a\tA-3']));
    t('DS-1892 AC1 the rest keep the entries they had', ['/s/b\tB-1', '/s/b\tB-2'].every((id) => moved.entries[id] === first.entries[id]), true);
    // The hold was lifted before the base moved: the queue no longer names the blocker.
    const lifted = graph({ 'A-2': todo() });
    const after = readiness(lifted, { prev: JSON.parse(j(first)), landed: has({ main: [NEW] }) });
    t('DS-1892 AC1 a ticket already released is held again too, from a last result kept as JSON', ready(after), j(['B-1']));
    t('DS-1892 AC1 and stays held at the next read', ready(readiness(lifted, { prev: after, landed: has({ main: [NEW] }) })), j(['B-1']));
    t('DS-1892 AC1 until the base has the commit back', ready(readiness(lifted, { prev: after, landed: has({ main: [OLD] }) })), j(['A-2', 'B-1']));
    const again = readiness(graph({ 'A-1': { state: 'running' }, 'A-2': todo() }), { prev: first, landed: has({ main: [OLD] }) });
    t('DS-1892 AC1 a blocker gone round again holds the ticket it had released', why(again, '/s/a\tA-2'), j(['blocks not merged']));
    const gone = buildGraph([on(batch('acme__app', '/s/a', { 'A-2': todo() }), 'main')]);
    t('DS-1892 AC1 a blocker no batch holds any more is read by the commit kept of it',
      j([OLD, NEW].map((sha) => ready(readiness(gone, { prev: first, landed: has({ main: [sha] }) })))), j([j(['A-2']), j([])]));
    const noted = buildGraph([on(batch('acme__app', '/s/a', { 'A-1': merged(1), 'A-2': todo() }, { triage: { 'A-2': { blockers: [{ key: 'A-1' }] } } }), 'main')]);
    t('DS-1892 AC1 with no last result, a released ticket is checked against its triage record\'s blockers', ready(readiness(noted, { landed: has({ main: [NEW] }) })), j([]));
    const freed = buildGraph([on(batch('acme__app', '/s/a', { 'A-1': { state: 'running' }, 'A-2': todo() }, { triage: { 'A-2': { blockers: [{ key: 'A-1' }] } } }), 'main')]);
    t('DS-1892 negative control: an unmerged blocker the ticket is not held behind was let go, and holds nothing', ready(readiness(freed, { landed: has({}) })), j(['A-2']));
    // A blocker in no batch, let go already: the base must keep the commit it was at when that was first read.
    const out = (b = {}) => buildGraph([on(batch('acme__app', '/s/a', { 'A-2': todo(), ...b }, { triage: { 'A-2': { blockers: [{ key: 'OUT-1' }] } } }), 'main')]);
    const let1 = readiness(out(), { landed: has({ main: [OLD] }), tip: () => OLD });
    t('DS-1892 AC1 a ticket released from a blocker in no batch is ready, checked by the base\'s commit then', `${ready(let1)} ${j(let1.entries['/s/a\tA-2'].deps)}`,
      `${j(['A-2'])} ${j([{ key: 'OUT-1', repo: 'acme__app', base: 'main', commits: [OLD], tip: true, landed: true }])}`);
    // The base's commit then never shows the blocker landed: held behind it since, or admitted to a batch.
    const onOld = { landed: has({ main: [OLD] }), tip: () => OLD };
    const since = (b) => readiness(out(b), { prev: JSON.parse(j(let1)), ...onOld });
    const queued = readiness(out({ 'A-2': { state: 'queued' } }), onOld);
    const heldNow = [let1, queued].map((prev) => readiness(out({ 'A-2': held('OUT-1', { held_outside: 'OUT-1' }) }), { prev: JSON.parse(j(prev)), ...onOld }));
    t('DS-1892 AC1 held behind that blocker since, released or still queued before, it waits for the blocker itself', j(heldNow.map((r) => [ready(r), why(r, '/s/a\tA-2'), r.entries['/s/a\tA-2'].deps])), j(Array(2).fill([j([]), j(['blocks not merged']), []])));
    t('DS-1892 AC1 and let go again it is checked by the base\'s commit then', j(readiness(out(), { prev: heldNow[0], landed: has({ main: [NEW] }), tip: () => NEW }).entries['/s/a\tA-2'].deps[0].commits), j([NEW]));
    const covered = { state: 'parked', held_by: 'OUT-1', held_outside: 'OUT-1', park: { question: 'mostly covered by OUT-9: build it, or close it?' } };
    t('DS-1892 AC1 one parked on its own question, its hold beside it, keeps no such commit', j(readiness(out({ 'A-2': covered }), onOld).entries['/s/a\tA-2'].deps), j([]));
    t('DS-1892 a blocker let go, then admitted to a batch, holds nothing until it merges', j(['running', 'done'].map((state) => ready(since({ 'OUT-1': state === 'done' ? merged(3, NEW) : { state } })))), j([j(['A-2']), j([])]));
    const later = (sha) => readiness(out(), { prev: JSON.parse(j(let1)), landed: has({ main: [sha] }), tip: () => sha });
    t('DS-1892 AC1 and is held once the base is rewritten without it, not checked by the new tip', `${ready(later(NEW))} ${why(later(NEW), '/s/a\tA-2')}`, `${j([])} ${j(['blocks not on the base'])}`);
    t('DS-1892 AC1 with the base unread it is held, and nothing is kept to check it by', j([null, () => { throw new Error('git failed'); }].map((tip) => { const r = readiness(out(), { tip }); return [ready(r), r.entries['/s/a\tA-2'].deps.length]; })), j([[j([]), 0], [j([]), 0]]));
    // An epic child merged, was promoted, then went round again: its second PR is on the epic base alone.
    const P1 = 'd'.repeat(40);
    const epic = (second) => {
      const child = merged(2, NEW);
      const e = on(batch('acme__app', '/s/e', { 'E-1': { ...child, pr_status: { ...child.pr_status, merged_at: second } } }), 'feat/epic');
      return buildGraph([
        { ...e, q: { ...e.q, epic: 'E-0', promotion: { pr: 5, merged_at: '2026-12-02T10:00:00Z', merge_commit: P1 } } },
        on(batch('acme__app', '/s/m', { 'M-1': held('E-1', { held_outside: 'E-1' }) }), 'main'),
      ]);
    };
    const promoted = (second) => ready(readiness(epic(second), { landed: has({ main: [P1], 'feat/epic': [NEW] }) }));
    t('DS-1892 AC1 a promotion from before a reworked blocker\'s own merge does not land it', promoted('2026-12-03T10:00:00Z'), j([]));
    t('DS-1892 AC1 one after it does', promoted('2026-12-01T12:00:00Z'), j(['M-1']));
    t('DS-1892 AC1 and with that merge\'s time unread it stays held', promoted(null), j([]));
    // Another repo's epic child lands on that repo's default branch, not on its epic base.
    const away = buildGraph([
      on(batch('acme__api', '/s/api', { 'KAN-1': merged(1) }), 'feat/epic'), on(batch('acme__app', '/s/b', { 'KAN-2': held('KAN-1', { held_outside: 'KAN-1' }) }), 'main'),
    ]);
    const asked = [];
    const awayOn = (bases) => ready(readiness(away, { landed: ({ repo, base, commits }) => { asked.push(`${repo} ${base}`); return commits.some((c) => (bases[base ?? 'default'] ?? []).includes(c)); } }));
    t('DS-1892 AC1 another repo\'s blocker on its epic base alone holds; on that repo\'s default branch it does not', j([awayOn({ 'feat/epic': [OLD] }), awayOn({ default: [OLD] }), [...new Set(asked)]]), j([j([]), j(['KAN-2']), ['acme__api null']]));
    // Refusal and rollback: whatever cannot be verified stays held.
    const unread = (landed) => readiness(graph(), { prev: first, landed });
    t('DS-1892 rollback: with no ancestry reader a merged blocker still holds', `${ready(unread(null))} ${why(unread(null), '/s/a\tA-2')}`, `${j(['B-1'])} ${j(['blocks base not read'])}`);
    t('DS-1892 a reader that throws, or answers with anything but yes or no, holds too', j([() => { throw new Error('git failed'); }, () => 'yes'].map((f) => ready(unread(f)))), j([j(['B-1']), j(['B-1'])]));
    t('DS-1892 a last result of another version is not read', readiness(graph(), { prev: { ...first, v: 0 }, landed: has({ main: [OLD] }) }).computed.length, 4);
    const still = buildGraph([{ ...on(batch('acme__app', '/s/a', { 'A-1': merged(1), 'A-2': held('A-1') }), 'main'), ctx: NOBODY }]);
    t('DS-1892 in a batch no pass moves, a hold whose blockers have all landed is the person\'s to lift', why(readiness(still, { landed: has({ main: [OLD] }) }), '/s/a\tA-2'), j(['person hold']));
    // Another batch's blocker is checked on the base of the ticket it holds.
    const across = buildGraph([
      on(batch('acme__app', '/s/a', { 'KAN-1': merged(1) }), 'feat/epic'), on(batch('acme__app', '/s/b', { 'KAN-2': held('KAN-1', { held_outside: 'KAN-1' }) }), 'main'),
    ]);
    t('DS-1892 AC1 merged into another batch\'s base alone is not on this one\'s', j([{ 'feat/epic': [OLD] }, { main: [OLD] }].map((b) => ready(readiness(across, { landed: has(b) })))), j([j([]), j(['KAN-2'])]));
  }

  // What else holds a ticket: its own state, a question, a person.
  {
    const r = readiness(buildGraph([batch('acme__app', '/s/h', {
      'H-1': { state: 'running' }, 'H-2': { state: 'queued' }, 'H-3': todo({ open_questions: 1 }), 'H-4': todo({ cycle_link: 'H-1' }),
      'H-5': { state: 'parked', park: { question: 'Which copy?' } }, 'H-6': todo(), 'H-7': todo({ deferred: true }),
      'H-8': todo({ usage_paused: { type: 'credit:vercel-token-pass', resets_at: null } }),
    })]));
    t('DS-1892 a deferred child no pass starts here is not ready', why(r, '/s/h\tH-7'), j(['state deferred']));
    t('DS-1762 one waiting for its subscription\'s credit is not ready', why(r, '/s/h\tH-8'), j(['state out of credit']));
    t('DS-1892 only a triaged ticket with nothing open is ready', ready(r), j(['H-6']));
    // A ticket whose last triage did not finish, which the pass starts only on its own open PR.
    const dir = join(T, 'unfinished');
    mkdirSync(join(dir, 'triage'), { recursive: true });
    for (const k of ['U-1', 'U-3']) writeFileSync(join(dir, 'triage', `${k}.earlier.json`), '{}');
    const disk = onDisk('acme__app', null, dir, queue({ 'U-1': todo(), 'U-2': todo(), 'U-3': todo({ draft_pr: 5 }) }));
    const u = readiness(buildGraph([disk]));
    t('one whose last triage did not finish is not ready, but for a try on its own open PR', j([ready(u), why(u, `${dir}\tU-1`)]), j([j(['U-2', 'U-3']), j(['state triage unfinished'])]));
    t('DS-1892 an open question and a cycle in Jira\'s links are listed for a person', j(r.reviews.map((x) => `${x.id.split('\t')[1]} ${x.why}`)),
      j(['H-3 open question', 'H-4 linked in Jira as blocked by one held behind it']));
  }

  // AC2: a cycle, with a longer way round beside the short one, and a ticket behind it.
  {
    const dir = join(T, 'witness');
    const g = buildGraph([
      batch('acme__app', '/s/1', { 'C-1': held('C-2', { held_outside: 'C-2' }), 'C-9': held('C-1') }),
      batch('acme__app', '/s/2', { 'C-2': held('C-3|C-1', { held_outside: 'C-1' }), 'C-3': held('C-1', { held_outside: 'C-1' }) }),
    ]);
    const path = ['/s/1\tC-1', '/s/2\tC-2', '/s/1\tC-1'];
    t('DS-1892 AC2 a cycle has the shortest path that proves it', j(g.cycles.map((c) => c.witness)), j([path]));
    const r = readiness(g);
    t('DS-1892 AC2 nothing on it or behind it is ready', ready(r), j([]));
    t('DS-1892 AC2 it is listed once for a person, with that path', j(r.reviews), j([{ kind: 'cycle', path }]));
    const said = reportCyclesOf(g, { dir });
    t('DS-1892 AC2 the pass\'s line ends with the path', said.lines[0].endsWith('; witness path: C-1 > C-2 > C-1'), true);
    t('DS-1892 AC2 and its marker records it', j(JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')).witness), j(path));
    const own = readiness(buildGraph([batch('acme__app', '/s/3', { S: held('S'), A: held('B'), B: held('A') })]));
    t('DS-1892 AC2 a cycle within one batch, or of one ticket, has a witness too', j(own.reviews.map((x) => x.path.map((id) => id.split('\t')[1]).join('>'))), j(['A>B>A', 'S>S']));
  }

  // AC2: one key, live in two other batches.
  {
    const dir = join(T, 'ambiguous');
    const two = (one, other) => buildGraph([
      batch('acme__app', '/s/x', { 'X-1': held('KAN-5', { held_outside: 'KAN-5' }) }),
      batch('acme__web', '/s/y', { 'KAN-5': one }), batch('acme__api', '/s/z', { 'KAN-5': other }),
    ]);
    const g = two(merged(1), { state: 'running' });
    const candidates = ['/s/y\tKAN-5', '/s/z\tKAN-5'];
    const r = readiness(g, { landed: () => true });
    t('DS-1892 AC2 a key that names two tickets holds its ticket for a person, naming both', `${r.entries['/s/x\tX-1'].ready} ${j(r.reviews)}`,
      `false ${j([{ kind: 'review', id: '/s/x\tX-1', why: 'ambiguous', key: 'KAN-5', to: candidates }])}`);
    const said = reportCyclesOf(g, { dir });
    said.delivered();
    t('DS-1892 AC2 the pass says so once', j([said.lines, reportCyclesOf(two(merged(1), { state: 'running' }), { dir }).lines]),
      j([['WAIT-GRAPH AMBIGUOUS (report only): X-1 (acme__app) is held behind KAN-5, which names 2 tickets: KAN-5 (acme__web), KAN-5 (acme__api); a person says which it waits for'], []]));
    const marker = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8'));
    t('DS-1892 AC2 and records it for review', j([marker.review, marker.key, marker.candidates]), j(['ambiguous', 'KAN-5', candidates]));
    t('DS-1892 negative control: two that have both merged leave nothing unclear', j([two(merged(1), merged(2)).ambiguous.length, readiness(two(merged(1), merged(2)), { landed: () => true }).entries['/s/x\tX-1'].ready]), j([0, true]));
    const near = buildGraph([
      batch('acme__app', '/s/x', { 'X-1': held('KAN-5', { held_outside: 'KAN-5' }) }), batch('acme__app', '/s/y', { 'KAN-5': { state: 'running' } }), batch('acme__api', '/s/z', { 'KAN-5': { state: 'running' } }),
    ]);
    t('DS-1892 negative control: the one in its own repo is the one meant', near.ambiguous.length, 0);
  }

  // The file the pass keeps it in: read back by the next pass, and left alone by one that may not write.
  {
    const { keepReadyOrder, readyFile } = await import('../desk/bin/pass/ready-order.mjs');
    const file = join(T, 'ready', 'ready.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const graph = (a = {}) => buildGraph([on(batch('acme__app', '/s/a', { 'A-1': merged(1), 'A-2': held('A-1'), 'A-4': todo(), ...a }), 'main')]);
    const old = has({ main: [OLD] }), rewritten = has({ main: [NEW] });
    keepReadyOrder(graph(), { file, landed: old, dry: true });
    t('DS-1892 a dry pass keeps nothing', existsSync(file), false);
    keepReadyOrder(graph(), { file, landed: old });
    t('DS-1892 the ready tickets are kept in order', j(read().order), j(['/s/a\tA-2', '/s/a\tA-4']));
    const before = readFileSync(file, 'utf8');
    keepReadyOrder(buildGraph([]), { file, landed: old, complete: false });
    t('DS-1892 a pass that could not read every queue leaves what was kept', readFileSync(file, 'utf8') === before, true);
    keepReadyOrder(graph({ 'A-2': todo() }), { file, landed: rewritten });
    t('DS-1892 AC1 the next pass holds a released ticket whose blocker left the base, by the file alone', j([read().order, read().readiness.computed]), j([['/s/a\tA-4'], ['/s/a\tA-2']]));
    keepReadyOrder(graph({ 'A-2': todo(), 'A-4': { state: 'running' } }), { file, landed: rewritten });
    t('DS-1892 a ticket that started since is charged to its repo, once', j(read().share.used), j({ acme__app: 4 }));
    keepReadyOrder(graph({ 'A-2': todo(), 'A-4': { state: 'running' } }), { file, landed: rewritten });
    t('DS-1892 and not again while it runs', j(read().share.used), j({ acme__app: 4 }));
    // Another batch's pass, whose queues were read while the last one's were, saw A-4 before it started.
    const now = readFileSync(file, 'utf8');
    keepReadyOrder(graph({ 'A-2': todo() }), { file, landed: rewritten, from: read().read_at - 1 });
    t('DS-1892 a pass whose reading began before what is kept was read leaves it as it was', readFileSync(file, 'utf8') === now, true);
    writeFileSync(file, j({ ...read(), read_at: Date.now() + 3600e3 }));
    keepReadyOrder(graph({ 'A-2': todo(), 'A-4': { state: 'running' } }), { file, landed: rewritten });
    t('DS-1892 a time still to come, from a clock set back, keeps nothing out', read().read_at <= Date.now(), true);
    mkdirSync(`${file}.lock`);
    writeFileSync(join(`${file}.lock`, 'pid'), '999999999\n');
    keepReadyOrder(graph({ 'A-2': todo(), 'A-4': { state: 'running' } }), { file, landed: rewritten });
    t('DS-1892 the lock of a pass that died is cleared, and let go after', existsSync(`${file}.lock`), false);
    writeFileSync(file, '{not json');
    keepReadyOrder(graph(), { file, landed: null });
    t('DS-1892 rollback: a file that does not read, and no way to read the base, keep the merged blocker\'s ticket held', j(read().order), j(['/s/a\tA-4']));
    t('DS-1892 its own file is beside the cycle markers', readyFile(), join(process.env.HOME, '.desk-autopilot', 'wait-graph', 'ready.json'));
  }

  // What the pass says of the graph: the comparison, then each cycle, with the order kept beside them.
  {
    const { waitGraphLines } = await import('../desk/bin/pass/wait-graph-lines.mjs');
    const { readyFile } = await import('../desk/bin/pass/ready-order.mjs');
    const own = batch('acme__app', '/s/w', { 'W-1': held('W-2', { held_outside: 'W-2' }), 'W-3': todo(), 'W-4': held('W-3') });
    const graph = () => buildGraph([own, batch('acme__app', '/s/v', { 'W-2': held('W-1', { held_outside: 'W-1' }) })]);
    const said = (o = {}) => waitGraphLines({ build: () => ({ graph: graph(), unread: [] }), q: own.q,needsYou: ['W-3'], stateDir: '/s/w', deadRoots: 'off', from: Date.now(), dry: false, ...o });
    const heads = (r) => j(r.lines.map((l) => l.split(/[:(]/)[0].trim()));
    const first = said();
    first.delivered();
    t('DS-1892 the pass says the comparison and the cycle', heads(first), j(['WAIT-GRAPH', 'WAIT-GRAPH CYCLE']));
    t('DS-1892 and keeps what is ready', j(JSON.parse(readFileSync(readyFile(), 'utf8')).order), j(['/s/w\tW-3']));
    const partly = said({ build: () => ({ graph: graph(), unread: ['/s/u'] }) });
    t('DS-1892 a queue not read is said, and a delivered cycle is not said again', `${partly.lines.length} ${partly.lines[0].endsWith(' (1 queue(s) not read)')}`, '1 true');
    rmSync(readyFile());
    mkdirSync(join(readyFile(), 'in-the-way'), { recursive: true });
    t('DS-1892 an order that cannot be kept is a line, and the rest is still said', heads(said()), j(['WAIT-GRAPH', 'ready order']));
    rmSync(readyFile(), { recursive: true });
    const broken = said({ build: () => { throw new Error('no queue\nat x'); } });
    broken.delivered();
    t('DS-1892 a graph that cannot be built is one line, and nothing is thrown', j(broken.lines), j(['wait graph: not built (no queue)']));
  }

  // tipIn and landedIn over a real clone whose origin/main is rewritten.
  {
    const { spawnSync } = await import('node:child_process');
    const dir = join(T, 'clone');
    mkdirSync(dir, { recursive: true });
    const run = (args) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }); return { ok: r.status === 0, code: r.status, out: String(r.stderr || r.stdout || '') }; };
    const commit = (msg) => { run(['commit', '-q', '--allow-empty', '-m', msg]); return run(['rev-parse', 'HEAD']).out.trim(); };
    run(['init', '-q']);
    const root = commit('root'), work = commit('work');
    run(['update-ref', 'refs/remotes/origin/main', work]);
    const landed = landedIn(() => run, () => 'main'), tip = tipIn(() => run, () => 'main');
    const at = { repo: 'acme__app', base: null };
    t('DS-1892 over real git: the base\'s tip is read, and a commit on it has landed', j([tip(at), landed({ ...at, commits: [work] })]), j([work, true]));
    run(['update-ref', 'refs/remotes/origin/main', root]);
    t('DS-1892 over real git: once the base is reset without it, it has not', j([tip(at), landed({ ...at, commits: [work] }), landed({ ...at, commits: [root] })]), j([root, false, true]));
    t('DS-1892 a base that is not there has no tip', tip({ ...at, base: 'gone' }), null);
  }

  // landedIn over a fake git: main holds OLD, and the clone has never seen NEW.
  {
    const git = (args) => {
      if (args[0] === 'cat-file') return { ok: !args[2].startsWith(NEW), code: 1, out: '' };
      if (args[3] === 'origin/gone') return { ok: false, code: 128, out: 'fatal: not a valid object name' };
      return { ok: args[2] === OLD && args[3] === 'origin/main', code: 1, out: '' };
    };
    const landed = landedIn((repo) => (repo === 'acme__app' ? git : null), () => 'main');
    const ask = (commits, base = null, repo = 'acme__app') => landed({ repo, base, commits });
    t('DS-1892 landedIn: on the default branch, not on another, unread where the clone lacks the commit or there is no clone',
      j([ask([OLD]), ask([OLD], 'feat/x'), ask([HEAD]), ask([NEW]), ask([NEW, OLD]), ask([OLD], null, 'other__repo')]), j([true, false, false, null, true, null]));
    const g = buildGraph([on(batch('acme__app', '/s/a', { 'A-1': merged(1), 'A-2': held('A-1') }), 'gone')]);
    t('DS-1892 a base git cannot read holds the ticket', why(readiness(g, { landed }), '/s/a\tA-2'), j(['blocks base not read']));
  }
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
