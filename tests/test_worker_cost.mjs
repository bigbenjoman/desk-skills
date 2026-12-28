// suite: worker cost (tokens, cost and wall time per worker in the batch report)
// layer: L2
// worker-cost.mjs on stub stream-json logs in a scratch state directory: a finished worker, one woken
// again after its turn ended, a requeued one whose rounds add up, one with no result event, a round
// left by an earlier batch, and a ticket no worker ran; and per-stage tokens from logs with
// stage markers, tokens before the first marker, two rounds and no usage; and preflights beside the
// runs, with a round moved aside compressed. The idle pass that prints the table runs in the test_pass_*.sh suites.
import { mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { addSplits, codexUsageEvent, costSplit, logUsage, ticketCost, batchCost, batchTickets, costTable, wallTime, preflightLine, lastSpawnStart, spawnEvent, spawnStarts, taskCost, wroteSince } from '../desk/bin/worker-cost.mjs';
import { attachArchive, archivePath, archiveDone } from '../desk/bin/queue-store.mjs';
import { execFileSync } from 'node:child_process';
import { parseWorkerLocation } from '../desk/bin/desk-env.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const S = scratch('desk-cost-');
mkdirSync(join(S, 'logs'));
const say = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
// A result event as claude -p writes it: cost and modelUsage are the session's running totals,
// duration_ms and usage are this turn's.
const result = ({ cost, ms, input = 0, output = 0, cacheW = 0, cacheR = 0, models = true, turnOut = 1 }) => JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, duration_ms: ms, num_turns: 3, total_cost_usd: cost,
  usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: turnOut },
  ...(models ? { modelUsage: { 'claude-opus-5-5': { inputTokens: input, outputTokens: output, cacheReadInputTokens: cacheR, cacheCreationInputTokens: cacheW, costUSD: cost } } } : {}),
});
const log = (name, ...lines) => writeFileSync(join(S, 'logs', name), `${lines.join('\n')}\n`);
const tk = (key, added_at) => ({ key, added_at });

log('T-1.log', say('AUTOPILOT_STAGE: 4/9 verify'), result({ cost: 1.5, ms: 125000, input: 1000, output: 2000, cacheW: 300, cacheR: 40000 }));
log('T-2.log', say('AUTOPILOT_DONE: pr=2 jira=none'), result({ cost: 0.25, ms: 3600000, input: 10, output: 20 }));
log('T-2.log.round1', say('AUTOPILOT_PARK: which?'), result({ cost: 0.75, ms: 60000, input: 5, output: 7 }));
log('T-3.log', say('AUTOPILOT_STAGE: 3/9 implement'));
log('T-4.log.round1', result({ cost: 9, ms: 1000, input: 1, output: 1 }));  // T-4's current log is missing
log('T-30.log', result({ cost: 100, ms: 1, input: 1, output: 1 }));       // a key that starts with T-3
// T-5: one process woken twice after its turn ended, so three result events with running totals.
log('T-5.log', result({ cost: 2, ms: 60000, input: 100, output: 10 }), say('woken'),
  result({ cost: 3, ms: 30000, input: 150, output: 15 }), result({ cost: 4, ms: 30000, input: 200, output: 20 }));
// T-6: this batch's round, and a round an earlier batch left behind, last written before T-6 joined.
log('T-6.log', result({ cost: 1, ms: 1000, input: 1, output: 1 }));
log('T-6.log.round1', say('killed'));
utimesSync(join(S, 'logs', 'T-6.log.round1'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
const joined = '2026-06-01T00:00:00Z';

t('a result event: tokens from modelUsage, input counting cache reads and writes',
  JSON.stringify(logUsage(`${result({ cost: 1.5, ms: 125000, input: 1000, output: 2000, cacheW: 300, cacheR: 40000 })}\n`)),
  '{"input":41300,"output":2000,"cost":1.5,"ms":125000}');
t('no modelUsage falls back to usage', JSON.stringify(logUsage(`${result({ cost: 0.1, ms: 5, models: false, turnOut: 7 })}\n`)),
  '{"input":1,"output":7,"cost":0.1,"ms":5}');
t('no result event is null, not zeros', logUsage(`${say('hi')}\nnot json\n`), null);
t('several result events in one process: cost and tokens are the last running total, time adds up',
  JSON.stringify(ticketCost(S, tk('T-5')).usage), '{"input":200,"output":20,"cost":4,"ms":120000}');

const costOf = (k, since) => { const c = ticketCost(S, tk(k, since)); return c && JSON.stringify({ key: c.key, runs: c.runs, unknown: c.unknown, usage: c.usage }); };
t('rounds add up', costOf('T-2'), '{"key":"T-2","runs":2,"unknown":0,"usage":{"input":15,"output":27,"cost":1,"ms":3660000}}');
t('a log with no result event is unknown', costOf('T-3'), '{"key":"T-3","runs":1,"unknown":1,"usage":null}');
t('a ticket no worker ran has no row', ticketCost(S, tk('T-9')), null);
t('a ticket whose only log was moved aside still has its round', ticketCost(S, tk('T-4'))?.usage?.cost, 9);
t('a round an earlier batch left is not counted', costOf('T-6', joined), '{"key":"T-6","runs":1,"unknown":0,"usage":{"input":1,"output":1,"cost":1,"ms":1000}}');
t('with no added_at every round counts', ticketCost(S, tk('T-6'))?.runs, 2);
t('wall time under an hour', wallTime(125000), '2m 05s');
t('wall time over an hour', wallTime(3660000), '1h 01m');

const rows = batchCost(S, ['T-1', 'T-2', 'T-3', 'T-9'].map((k) => tk(k)));
t('the batch rows are the workers that ran, in queue order', rows.map((r) => r.key).join(' '), 'T-1 T-2 T-3');
const table = costTable(rows).split('\n');
console.log(table.join('\n'));
const cols = (line) => line.trim().split(/\s{2,}/);
const row = (lines, key) => cols(lines.find((l) => l.startsWith(`  ${key} `)) ?? '').join('|');
t('AC3 a header names each figure', cols(table[1]).join('|'), 'worker|runs|input tokens|output tokens|cost|preflight|wall time|first-turn input');
t('AC3 a worker row', row(table, 'T-1'), 'T-1|1|41,300|2,000|$1.50|none|2m 05s|unknown');
t('AC3 a requeued worker row sums its rounds', row(table, 'T-2'), 'T-2|2|15|27|$1.00|none|1h 01m|unknown');
t('AC4 a worker with no result event reads unknown, not zero', row(table, 'T-3'), 'T-3|1|unknown|unknown|unknown|none|unknown|unknown|(1 of 1 run(s) with no result event in the log)');
t('AC3 the total row adds the known workers and names what it left out', row(table, 'total'), 'total|4|41,315|2,027|$2.50|none|1h 03m|unknown|(first-turn input leaves out 3 worker(s) with no usage; 1 unknown worker(s) not counted)');
t('a table of known workers has no left-out note', costTable(batchCost(S, [tk('T-1')])).split('\n').at(-1).includes('not counted'), false);

// DS-158: preflights, written into the log of the run they came before, and rounds moved aside
// gzipped. P-1's earlier round is compressed and its preflight reported no result; P-2's earlier
// round holds only a preflight, whose spawn was refused, so no worker ran in it.
log('P-1.log', preflightLine({ usd: 0.3, turns: 5 }).trim(), say('AUTOPILOT_DONE: pr=3 jira=none'), result({ cost: 1, ms: 1000, input: 10, output: 1 }));
writeFileSync(join(S, 'logs', 'P-1.log.round1.gz'), gzipSync(`${preflightLine({ usd: null, turns: null })}${result({ cost: 2, ms: 2000, input: 20, output: 2 })}\n`));
log('P-2.log.round1', preflightLine({ usd: 0.1, turns: 2 }).trim());
log('P-2.log', preflightLine({ usd: 0.2, turns: 4 }).trim(), result({ cost: 1, ms: 1000, input: 1, output: 1 }));
// P-3's worker died with a line of stderr after its preflight: a run with no result, so unknown.
log('P-3.log', preflightLine({ usd: 0.1, turns: 2 }).trim(), 'Error: Credit balance is too low');
const preOf = (k) => { const c = ticketCost(S, tk(k)); return JSON.stringify({ runs: c.runs, unknown: c.unknown, cost: c.usage?.cost, preflight: c.preflight }); };
t('DS-158 AC6 a compressed round is read like any other', preOf('P-1'), '{"runs":2,"unknown":0,"cost":3,"preflight":{"n":2,"cost":0.3,"unknown":1}}');
t('DS-158 a round holding only a preflight is not a run, but its cost counts', preOf('P-2'), '{"runs":1,"unknown":0,"cost":1,"preflight":{"n":2,"cost":0.30000000000000004,"unknown":0}}');
t('DS-158 a worker that wrote only stderr after its preflight is a run with no result, not a preflight-only log', preOf('P-3'), '{"runs":1,"unknown":1,"preflight":{"n":1,"cost":0.1,"unknown":0}}');
const pTable = costTable(batchCost(S, [tk('P-1'), tk('P-2')])).split('\n');
console.log(pTable.join('\n'));
t('DS-158 AC2 a worker\'s cost includes its preflights, shown apart, an unknown one named', row(pTable, 'P-1'), 'P-1|2|30|3|$3.30|$0.30 + 1 unknown|0m 03s|unknown');
t('DS-158 AC2 a worker whose preflights all reported', row(pTable, 'P-2'), 'P-2|1|1|1|$1.30|$0.30|0m 01s|unknown');
t('DS-158 AC2 the total adds them', row(pTable, 'total').split('|').slice(0, 6).join('|'), 'total|3|31|4|$4.60|$0.60 + 1 unknown');
t('DS-158 AC3 a preflight with no result is unknown, not zero', costTable([{ key: 'X', runs: 1, unknown: 0, usage: { input: 0, output: 0, cost: 0, ms: 0 }, preflight: { n: 1, cost: 0, unknown: 1 }, first: null, stages: null }]).split('\n').find((l) => l.startsWith('  X ')).includes(' unknown '), true);

// Each run's start, model and effort, from the desk_spawn lines spawn-worker.sh writes. E-1 ran a
// Stage 0 session with the lever off, then a resumed Stage 4b session at high in the next round.
const start = (o) => spawnEvent({ session: 's', ...o }).trim();
{
  const last = (...lines) => JSON.stringify(lastSpawnStart(Buffer.from(lines.join('\n'))));
  const a = start({ model: 'opus', effort: 'low' }), b = start({ model: 'opus', effort: 'high' });
  const want = JSON.stringify(spawnStarts(b)[0]);
  t('the last start in a log is found from its end', last(a, say('é'), b, say('done'), ''), want);
  t('a later line that only quotes one is passed over', last(a, b, say(a)), want);
  t('the first line of a log counts', last(b), want);
  t('a log with no start has none', last(say('desk_spawn')), 'null');
}
log('E-1.log.round1', preflightLine({ usd: 0.1, turns: 2 }).trim(), start({ stage: '0', model: 'default', effort: 'default' }), result({ cost: 1, ms: 1000, input: 1, output: 1 }));
log('E-1.log', start({ stage: '4b', model: 'opus', effort: 'high' }), result({ cost: 2, ms: 1000, input: 1, output: 1 }),
  start({ stage: 'resume', model: 'opus', effort: 'low' }), result({ cost: 3, ms: 1000, input: 1, output: 1 }));
log('E-2.log', result({ cost: 1, ms: 1000, input: 1, output: 1 }));
log('E-3.log', preflightLine({ usd: 0.1, turns: 2 }).trim(), start({ stage: 'task', effort: 'medium' }));
const sessionsOf = (k) => JSON.stringify(ticketCost(S, tk(k)).sessions);
t('effort AC3 each run records its start, model and effort, and its cost', sessionsOf('E-1'),
  '[{"starts":[{"stage":"0","model":"default","effort":"default"}],"cost":1},{"starts":[{"stage":"4b","model":"opus","effort":"high"},{"stage":"resume","model":"opus","effort":"low"}],"cost":3}]');
t('effort a log from before starts were recorded has none', sessionsOf('E-2'), '[{"starts":[],"cost":1}]');
t('effort a launched worker that wrote nothing is a run with no result', JSON.stringify([ticketCost(S, tk('E-3')).runs, ticketCost(S, tk('E-3')).unknown, ticketCost(S, tk('E-3')).sessions[0].cost]), '[1,1,null]');
t('effort a start line is not read as a worker\'s first timestamp', 'timestamp' in JSON.parse(start({})), false);
t('effort no model or effort passed reads default', `${JSON.parse(start({})).model} ${JSON.parse(start({})).effort} ${JSON.parse(start({})).stage}`, 'default default 0');
const eTable = costTable(batchCost(S, ['E-1', 'E-2', 'E-3'].map((k) => tk(k)))).split('\n');
console.log(eTable.join('\n'));
const sessionRows = eTable.filter((l) => l.startsWith('      session: ')).map((l) => l.trim());
t('effort AC3 the table shows default where no effort was passed', sessionRows[0], 'session: start 0, model default, effort default: $1.00');
t('effort AC3 and a resume beside the start it continues', sessionRows[1], 'session: start 4b, model opus, effort high; start resume, model opus, effort low: $3.00');
t('effort a run with no record says so, never a default', sessionRows[2], 'session: start, model and effort not recorded: $1.00');
t('effort a run with no result is cost unknown, not zero', sessionRows[3], 'session: start task, model default, effort medium: cost unknown');

// The stall check's reading of a log: desk's own lines past the baseline are not the worker's output.
const head = `${preflightLine({ usd: 0.1, turns: 2 })}`;
const from = Buffer.byteLength(head);
const digest = '{"type":"desk_memory_digest","bytes":1}\n';
t('a start line past the baseline is not output', wroteSince(`${head}${start({})}\n`, from), false);
t('nor is a digest line', wroteSince(`${head}${digest}${start({})}\n`, from), false);
t('a worker\'s line past the baseline is', wroteSince(`${head}${start({})}\n${say('hello')}\n`, from), true);
t('a line of stderr is', wroteSince(`${head}${start({})}\nError: died\n`, from), true);
t('nothing past the baseline is not', wroteSince(head, from), false);
t('the baseline counts bytes, not characters', wroteSince(`${say('é — é')}\n${start({})}\n`, Buffer.byteLength(`${say('é — é')}\n`)), false);
t('a byte that is not UTF-8 moves nothing in a log read from disk', wroteSince(Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(`${start({})}\n`)]), 2), false);

// Tokens per stage. One model call as a worker's log holds it: an assistant event per content
// block, each repeating the message's id and usage, whose output_tokens is an early snapshot; then,
// for the worker's own calls, a message_delta stream event carrying the final output. Subagents'
// calls have no message_delta.
let seq = 0;
const blockOf = (b) => (b === 'think' ? { type: 'thinking', thinking: '…' }
  : b.startsWith('$ ') ? { type: 'tool_use', name: 'Bash', input: { command: b.slice(2) } } : { type: 'text', text: b });
const call = ({ id = `m${++seq}`, blocks = ['$ ls'], input = 0, cacheW = 0, cacheR = 0, snap = 1, final = null, parent = null, usage = true }) => {
  const u = { input_tokens: input, cache_creation_input_tokens: cacheW, cache_read_input_tokens: cacheR };
  const lines = blocks.map((b) => JSON.stringify({
    type: 'assistant', parent_tool_use_id: parent,
    message: { id, content: [blockOf(b)], ...(usage ? { usage: { ...u, output_tokens: snap } } : {}) },
  }));
  if (final != null) lines.push(JSON.stringify({ type: 'stream_event', api_message_id: id, parent_tool_use_id: parent, event: { type: 'message_delta', usage: { ...u, output_tokens: final } } }));
  return lines.join('\n');
};
const done = result({ cost: 1, ms: 1000, input: 1, output: 1 });
// S-1: start-up work, then two stages, one printed and one echoed, and a subagent's call in the second.
log('S-1.log',
  call({ blocks: ['think', '$ desk-env where'], input: 2, cacheW: 30000, cacheR: 20000, snap: 6, final: 127 }),
  call({ blocks: ['AUTOPILOT_STAGE: 0/9 intake'], input: 1, cacheR: 50000, snap: 3, final: 10 }),
  call({ blocks: ['$ git log'], input: 1, cacheR: 51000, snap: 3, final: 5 }),
  call({ blocks: ['$ echo "AUTOPILOT_STAGE: 4/9 verify"; bash tests/run.sh'], input: 1, cacheW: 1000, cacheR: 52000, snap: 4, final: 20 }),
  call({ blocks: ['reading'], parent: 'toolu_1', input: 7000, snap: 300 }),
  done);
// S-2: two rounds. The earlier round reached 2/9 and 3/9; the current one starts again, picks up
// at 3/9 and goes on, so only the earlier round puts 2/9 before 3/9.
log('S-2.log.round1', call({ input: 100, final: 1 }), call({ blocks: ['- `AUTOPILOT_STAGE: 2/9 plan`'], input: 150, final: 1 }),
  call({ blocks: ['AUTOPILOT_STAGE: 3/9 implement'], input: 200, final: 2 }), done);
log('S-2.log', call({ input: 400, final: 4 }), call({ blocks: ['AUTOPILOT_STAGE: 3/9 implement'], input: 800, final: 8 }),
  call({ blocks: ['AUTOPILOT_STAGE: 4/9 verify'], input: 1600, final: 16 }), done);
// S-3: a finished run whose assistant events carry no usage.
log('S-3.log', call({ blocks: ['AUTOPILOT_STAGE: 0/9 intake'], usage: false }), done);
const stages = (k) => ticketCost(S, tk(k)).stages?.map((s) => `${s.name}=${s.input}/${s.output}`).join(' ');

t('DS-152 AC1 the first turn is the first call\'s input: fresh, cache writes and cache reads', ticketCost(S, tk('S-1')).first, 50002);
t('DS-152 AC2 each stage holds the tokens from its marker to the next, a call counted once, output from its message_delta (a subagent\'s from its snapshot)',
  stages('S-1'), 'start-up=50002/127 0/9 intake=101002/15 4/9 verify=60001/320');
t('DS-152 AC3 tokens before the first marker are a start-up stage', ticketCost(S, tk('S-1')).stages[0].name, 'start-up');
t('DS-152 AC4 two rounds add up, a stage both reached once, in the order the rounds ran',
  stages('S-2'), 'start-up=500/5 2/9 plan=150/1 3/9 implement=1000/10 4/9 verify=1600/16');
t('DS-152 AC4 two rounds: first-turn input adds each round\'s start', ticketCost(S, tk('S-2')).first, 500);
t('DS-152 AC5 a log with no usage figures is unknown, not zero', JSON.stringify([ticketCost(S, tk('S-3')).first, ticketCost(S, tk('S-3')).stages]), '[null,null]');

const sTable = costTable(batchCost(S, ['S-1', 'S-2', 'S-3'].map((k) => tk(k)))).split('\n');
console.log(sTable.join('\n'));
const under = (key) => { const i = sTable.findIndex((l) => l.startsWith(`  ${key} `)); const out = []; for (let j = i + 1; sTable[j]?.startsWith('      '); j++) if (!sTable[j].startsWith('      session: ')) out.push(sTable[j].trim().replace(/\s+/g, ' ')); return out.join(' | '); };
t('DS-152 AC1 a worker row shows its first-turn input', row(sTable, 'S-1').split('|').at(-1), '50,002');
t('DS-152 AC2 a per-stage line for each stage, under the worker\'s row', under('S-1'), 'start-up 50,002 in 127 out | 0/9 intake 101,002 in 15 out | 4/9 verify 60,001 in 320 out');
t('DS-152 AC4 a two-round worker says its rounds', row(sTable, 'S-2').split('|')[1], '2');
t('DS-152 AC5 a worker with no usage reads unknown in its first-turn cell and its stages', `${row(sTable, 'S-3').split('|').at(-1)} / ${under('S-3')}`, 'unknown / stages: unknown (no usage in the log)');
t('DS-152 the total first-turn input adds the known workers and names what it left out', row(sTable, 'total'), 'total|4|4|4|$4.00|none|0m 04s|50,502|(first-turn input leaves out 1 worker(s) with no usage)');

const loc = (v) => { try { return parseWorkerLocation(v); } catch (e) { return `refused: ${/Worker location/.test(e.message) ? 'names the row' : e.message}`; } };
t('local reads as local', loc('local'), 'local');
t('cloud reads as cloud, in any case', loc('Cloud'), 'cloud');
t('anything else is refused', loc('remote'), 'refused: names the row');

// The batch's tickets already moved to the archive still have their logs, so they keep their rows,
// and the table can be printed at any time, not only by an idle pass.
{
  const qf = join(S, 'queue.json');
  writeFileSync(qf, JSON.stringify({ version: 1, batch: 'b', tickets: { 'T-1': tk('T-1') } }));
  writeFileSync(archivePath(qf), JSON.stringify({ tickets: { 'T-2': { ...tk('T-2'), archived_at: 'x' }, 'T-1': { ...tk('T-1'), archived_at: 'y' } } }));
  const q = attachArchive(JSON.parse(JSON.stringify({ version: 1, batch: 'b', tickets: { 'T-1': tk('T-1') } })), qf);
  t('a batch\'s tickets are its live ones, then its archived ones, each once', batchTickets(q).map((x) => x.key).join(' '), 'T-1 T-2');
  t('a queue read without its archive is its live tickets', batchTickets({ tickets: { 'T-3': tk('T-3') } }).map((x) => x.key).join(' '), 'T-3');
  const cli = (q) => execFileSync('node', [new URL('../desk/bin/worker-cost.mjs', import.meta.url).pathname], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_STATE: S, DESK_QUEUE: q } });
  const printed = cli(qf).split('\n');
  t('the CLI prints the table, archived tickets in it', [row(printed, 'T-1').split('|')[0], row(printed, 'T-2').split('|')[0], printed[0].startsWith('WORKER COST — 2 worker(s)')].join(' '), 'T-1 T-2 true');
  const none = join(S, 'none.json');
  writeFileSync(none, JSON.stringify({ version: 1, batch: 'n', tickets: { 'T-9': tk('T-9') } }));
  t('and says so when no worker ran', cli(none).trim(), 'WORKER COST: no worker has run in this batch');
  // Admitted again after it was archived: it counts from its first admission, and a second archive keeps that.
  const again = attachArchive({ version: 1, batch: 'b', tickets: { 'T-6': tk('T-6', joined) } }, (() => {
    const f = join(S, 'again.json');
    writeFileSync(archivePath(f), JSON.stringify({ tickets: { 'T-6': { ...tk('T-6', '2025-01-01T00:00:00Z'), archived_at: 'x' } } }));
    return f;
  })());
  t('a ticket admitted again counts from its first admission', batchTickets(again).map((x) => `${x.key}@${x.added_at}`).join(' '), 'T-6@2025-01-01T00:00:00Z');
  const af = join(S, 'twice.json');
  writeFileSync(archivePath(af), JSON.stringify({ tickets: { 'T-6': { ...tk('T-6', '2025-01-01T00:00:00Z'), archived_at: 'x' } } }));
  const twice = { version: 1, tickets: { 'T-6': { ...tk('T-6', joined), state: 'done', result: { pr: 6 }, merged_at: 'm' } } };
  t('archiving it again moves it', archiveDone(af, twice).join(' '), 'T-6');
  const kept = JSON.parse(readFileSync(archivePath(af), 'utf8')).tickets['T-6'];
  t('and keeps when it was first admitted', `${kept.added_at} ${kept.first_added_at}`, `${joined} 2025-01-01T00:00:00Z`);
  const later = '2027-01-01T00:00:00Z';
  archiveDone(af, { version: 1, tickets: { 'T-6': { ...tk('T-6', later), state: 'done', result: { pr: 7 }, merged_at: 'm' } } });
  const third = JSON.parse(readFileSync(archivePath(af), 'utf8')).tickets['T-6'];
  t('a third archive keeps when each admission before it was made', `${third.added_at} ${third.first_added_at} ${third.earlier_added_at}`, `${later} 2025-01-01T00:00:00Z 2025-01-01T00:00:00Z,${joined}`);
  t('which the batch\'s tickets then count from', batchTickets(attachArchive({ version: 1, tickets: {} }, af))[0]?.added_at, '2025-01-01T00:00:00Z');
}
// A run's cost by token kind. A message's cache writes carry their lifetime in `cache_creation`; the
// result has only their total. The first run's figures are in the shape of a real worker's: its own turns write
// for an hour, its subagents' for five minutes, and the last few writes are in no message.
{
  const wrote = (id, model, { w5m = 0, w1h = 0, split = true }) => JSON.stringify({ type: 'assistant', message: { id, model, content: [],
    usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: w5m + w1h, ...(split ? { cache_creation: { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h } } : {}) } } });
  const ended = (models) => JSON.stringify({ type: 'result', total_cost_usd: 1, modelUsage: Object.fromEntries(Object.entries(models).map(([m, u]) => [m,
    { inputTokens: u.input ?? 0, outputTokens: u.output ?? 0, cacheReadInputTokens: u.read ?? 0, cacheCreationInputTokens: u.write ?? 0, costUSD: u.usd }])) });
  const split = (...lines) => costSplit(`${lines.join('\n')}\n`);
  const cents = (x) => Object.entries(x.usd).filter(([, v]) => v).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ');
  const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';

  const run = { input: 132, output: 64122, read: 5877489, write: 778454, usd: 6.8884198 };
  const messages = (m) => [wrote('a', m, { w1h: 100000 }), wrote('a', m, { w1h: 100000 }), wrote('b', m, { w1h: 79228 }), wrote('c', m, { w5m: 546459 })];
  const real = split(...messages(OPUS), ended({ [OPUS]: run }));
  t('DS-2036 AC4 5-minute and 1-hour cache writes apart, each message once and each at its own rate', `${real.tokens.cache_write_5m} ${real.tokens.cache_write_1h} | ${cents(real)}`,
    '546459 179228 | input 0.00, cache_read 1.18, cache_write_5m 2.73, cache_write_1h 1.43, output 1.28');
  t('DS-2036 AC5 the writes no message holds are counted and never priced', real.no_lifetime, 52767);
  const bare = split(wrote('a', OPUS, { w1h: 500, split: false }), ended({ [OPUS]: { write: 500, usd: 1 } }));
  t('DS-2036 AC5 a write with no recorded lifetime is unknown, whatever its message would default to', `${bare.no_lifetime} ${cents(bare)}`, '500 ');
  const over = (...w) => { const x = split(...w, ended({ [OPUS]: { write: 1000, usd: 1 } })); return [x.tokens.cache_write_5m, x.tokens.cache_write_1h, x.no_lifetime].join(); };
  t('DS-2036 AC5 messages past the result\'s total say its lifetime only where they hold one', `${over(wrote('a', OPUS, { w1h: 3000 }))} ${over(wrote('a', OPUS, { w1h: 800 }), wrote('b', OPUS, { w5m: 800 }))}`, '0,1000,0 0,0,1000');

  const opusRun = split(ended({ [OPUS]: { output: 1e6, usd: 20 } })), sonnetRun = split(ended({ [SONNET]: { output: 1e6, usd: 10 } }));
  t('DS-2036 AC3 a ticket on two models: each run at its own model\'s rates', cents(addSplits([opusRun, sonnetRun])), 'output 30.00');
  t('DS-2036 AC3 and a run that used both', cents(split(ended({ [OPUS]: { output: 1e6, usd: 20 }, [SONNET]: { output: 1e6, usd: 10 } }))), 'output 30.00');

  const unpriced = split(ended({ 'claude-fable-5': { output: 1000, usd: 9 }, [OPUS]: { output: 1e6, usd: 20 } }));
  t('DS-2036 AC5 a model with no price is unknown beside one that has one', `${JSON.stringify(unpriced.no_price)} ${cents(unpriced)}`, '{"tokens":1000,"models":["claude-fable-5"]} output 20.00');
  const version = (usd) => split(...messages('claude-opus-5-6'), ended({ 'claude-opus-5-6[1m]': { ...run, usd } }));
  t('DS-2036 AC5 another version of a listed model takes its rates only where they come to what the run recorded', [6.8884198, 9, undefined].map((usd) => version(usd).no_price.tokens).join(), `0,${132 + 64122 + 5877489 + 778454},${132 + 64122 + 5877489 + 778454}`);
  const haiku = (usd) => split(ended({ 'claude-haiku-5-5': { output: 1e6, usd } }));
  t('DS-2036 AC5 a model priced by request size: the rate that fits, and none where neither does', [0.5, 2.5, 1].map((usd) => cents(haiku(usd))).join(' | '), 'output 0.50 | output 2.50 | ');
  const codex = (usd) => costSplit(codexUsageEvent({ model: 'gpt-6.1-sol', tokens: { input: 1e6, output: 0, cache_read: 0, cache_write: 0 }, usd }));
  t('DS-2036 AC3 a Codex run at its model\'s rates, unknown with no dollars to check its tier by', `${cents(codex(2))} ${codex(null).no_price.tokens}`, 'input 2.00 1000000');
  t('DS-2036 a run whose tokens by model were not read has no split, nor has a ticket with one', `${split(say('hi'))} ${addSplits([opusRun, null])}`, 'null null');
}
// DS-1899: what a ticket took in all, or unknown where any run of it did not say.
{
  const all = (k, more = {}) => { const { runs, usd, ms, why } = taskCost(S, { ...tk(k), ...more }); return `${runs} ${usd} ${ms} ${why.join(',')}`; };
  t('DS-1899 AC1 a retried ticket\'s cost and time are every round\'s', all('T-2'), '2 1 3660000 ');
  t('DS-1899 AC1 a preflight counts, one whose spawn was refused too', all('P-2'), `1 ${0.1 + 0.2 + 1} 1000 `);
  t('DS-1899 AC1 a preflight that named no cost leaves the ticket\'s unknown', all('P-1'), '2 null null preflight_cost_unknown');
  t('DS-1899 AC1 a round that was killed leaves it unknown, never the sum of the rest', all('T-6'), '2 null null run_cost_unknown,run_time_unknown');
  t('DS-1899 a ticket nothing ran has no cost, not a zero one', all('T-9'), '0 null null no_run');
  log('R-1.log', result({ cost: 1, ms: 1000 }), spawnEvent({ session: 's', stage: '4' }).trim(), say('killed'));
  t('DS-1899 nor is a resume that died counted at what its session had cost before', all('R-1'), '1 null null run_cost_unknown,run_time_unknown');
  const start = () => spawnEvent({ session: 's', stage: '4' }).trim();
  log('R-2.log', start(), say('killed'), start(), result({ cost: 3, ms: 1000 }));
  t('DS-1899 AC1 a killed start\'s time is not in the total of the resume that finished', all('R-2'), '1 null null run_time_unknown');
  log('R-3.log', start(), result({ cost: 1, ms: 1000 }), start(), result({ cost: 3, ms: 2000 }));
  t('DS-1899 AC1 two starts that each ended add up', all('R-3'), '1 3 3000 ');
  log('R-4.log', start(), result({ cost: 1 }));
  t('DS-1899 a run that names no duration took an unknown time, not none', all('R-4'), '1 null null run_time_unknown');
  const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s));
  const used = (usd) => codexUsageEvent({ model: 'gpt-6.1-sol', tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 }, usd }, at(90));
  log('X-1.log', spawnEvent({ session: 's' }, at(0)).trim(), used(2));
  t('DS-1899 a Codex run\'s cost is its usage event\'s, and its time from its start to that', `${all('X-1')}${taskCost(S, tk('X-1')).model}`, '1 2 90000 gpt-6.1-sol');
}
rmSync(S, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'worker cost: all checks passed');
process.exit(fails ? 1 : 0);
