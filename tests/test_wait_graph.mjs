// suite: wait graph (roots across batches and repos, owners, dead roots, the pass's NOTIFY comparison, cycles reported once)
// layer: L1
// covers: desk/bin/wait-graph.mjs
// buildGraph over in-memory batches, and loadBatches over fixture queues, triage records and not-now
// registers under a throwaway HOME and DESK_HOME. Nothing touches your real ~/.claude or state.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('wait-graph-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { buildGraph, compareLine, loadBatches, queueGraph, reportCycles: reportCyclesOf } = await import('../desk/bin/wait-graph.mjs');
const { putOffEntry } = await import('../desk/bin/not-now.mjs');
// Put-offs at fixed dates hide their park for ten years, so the 7-day deadline (DS-1110) never lapses mid-test.
const LONG = 3650;

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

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

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
