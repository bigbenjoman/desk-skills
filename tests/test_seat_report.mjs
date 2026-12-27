// suite: finder seat report (each review seat's tokens, findings and out-of-route input)
// layer: L2
// covers: desk/bin/seat-report.mjs desk/bin/seat-usage.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seatRounds, seatFigures, renderReport, replayRecall, MIN_REVIEWS } from '../desk/bin/seat-report.mjs';
import { seatRows, seatUsage } from '../desk/bin/seat-usage.mjs';
import { recordFindings } from '../desk/bin/findings.mjs';
import { scratch } from './scratch.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'seat-report.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'NOT OK'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// The CLI reads the clock, so the rounds are dated from it.
const NOW = Date.now();
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();
const SHA = 'abc1234';
let r = 0;
// One recorded round: correctness on every one, security on a few.
const round = (at, seats) => ({ ticket: `DS-${r % 3}`, round: ++r, reviewer: 'pr', head: SHA, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null, seats, run: 's', at });
const correctness = (i) => ({ role: 'correctness', surviving: i % 4 === 0 ? 1 : 0, read: 4, outside: 1, input: 100000, output: 2000 });
const security = { role: 'security', surviving: 1, read: 3, outside: 3, input: 50000, output: 1000 };

const state = scratch('seat-report-');
mkdirSync(join(state, 'workers'));
const rows = [];
for (let i = 0; i < 24; i++) rows.push(round(daysAgo(i * 0.5), [correctness(i), ...(i < 5 ? [security] : [])]));
rows.push(round(daysAgo(20), [correctness(1)])); // outside the 14 days
rows.push({ ...round(daysAgo(1), [correctness(1)]), from: 'f'.repeat(40) }); // a carried verdict: no round ran
rows.push({ ticket: 'DS-0', round: 99, reviewer: 'self', head: SHA, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null, at: daysAgo(1) }); // no seats recorded
const byTicket = {};
for (const x of rows) (byTicket[x.ticket] ??= []).push(x);
for (const [key, list] of Object.entries(byTicket)) writeFileSync(join(state, 'workers', `${key}.findings.jsonl`), list.map((x) => JSON.stringify(x)).join('\n') + '\n');

// ---- AC2: 14 days of records, per seat
const rounds = seatRounds(state, 14, NOW);
t('AC2 the rounds of the last 14 days that list their seats, carried verdicts left out', rounds.length, 24);
const figs = seatFigures(rounds);
const c = figs.find((x) => x.role === 'correctness');
t('AC2 correctness: reviews, input and output tokens per review', [c.reviews, c.input, c.output].join(), '24,100000,2000');
t('AC2 correctness: the share of reviews with a surviving finding', c.found, 6 / 24);
t('AC2 correctness: the share of its input outside the paths Phase 2 routed it', c.outside, 0.25);
const text = renderReport({ rounds, days: 14 });
t('AC2 the report prints the seat\'s row', /correctness\s+24\s+100k\s+2000\s+(?:not recorded\s+){3}25%\s+25%/.test(text), true);

// ---- AC3: a seat with fewer than 20 reviews
const s = figs.find((x) => x.role === 'security');
t('AC3 security ran in 5 reviews, under the floor', [s.reviews, s.enough, s.found, s.outside].join(), `5,false,,`);
t('AC3 the report says too few to estimate', /security\s+5\s+50k\s+1000\s+(?:not recorded\s+){3}too few to estimate/.test(text), true);
t('AC3 the floor is 20', MIN_REVIEWS, 20);

// Tokens not read for some rounds: averaged over those read, and said so.
const part = seatFigures([...rounds, round(daysAgo(1), [{ role: 'correctness', surviving: 0, input: null, output: null }])]).find((x) => x.role === 'correctness');
t('tokens are per review over the rounds whose tokens were read', [part.reviews, part.tokened, part.input].join(), '25,24,100000');

// ---- AC4: a saved finder-eval run on the DS-1455 replay set
const out = join(state, 'finder-eval-out');
mkdirSync(out);
const known = (id) => ({ id, severity: 'P1', file: 'a.ts', line: 1 });
const main = [{ id: 'pr1', known: [known('k1'), known('k2')] }, { id: 'pr2', known: [known('k3')] }, { id: 'pr3', known: [] }];
const ok = (hits) => ({ status: 'ok', hits, extra: [], findings: [] });
writeFileSync(join(out, 'results.json'), JSON.stringify({
  evalFile: 'evals/finders/ds-1455.json',
  seats: [{ label: 'lena-code-reviewer@opus:high', seat: 'lena-code-reviewer' }, { label: 'codex', seat: 'codex' }],
  picked: { main, misses: [], leftOut: [] },
  results: {
    'lena-code-reviewer@opus:high': { pr1: ok(['k1', 'k2']), pr2: ok([]), pr3: ok([]) },
    codex: { pr1: ok(['k1']), pr2: { status: 'failed', why: 'timed out' }, pr3: ok([]) },
  },
}));
const replay = replayRecall(out);
t('AC4 each finder-eval seat is read under its review role', [...replay.recall.keys()].join(), 'correctness,codex');
const withReplay = renderReport({ rounds, days: 14, replay });
t('AC4 each seat\'s recall on the replay set is printed beside its token figure', /correctness\s+24\s+100k\s+2000\s+(?:not recorded\s+){3}25%\s+25%\s+2\/3 67% \(lena-code-reviewer@opus:high\)/.test(withReplay), true);
t('AC4 a seat in the replay with no recorded round is still listed, with its recall and runs not finished', /codex\s+0\s+(?:not recorded\s+){5}too few to estimate.*1\/2 50%, 1 not finished \(codex\)/.test(withReplay), true);
t('AC4 a recorded seat the replay did not run says so', /security .*not in the replay/.test(withReplay), true);
t('AC4 a file that is not a finder-eval result is refused', (() => { try { replayRecall(join(state, 'workers', 'DS-0.findings.jsonl')); return 'read'; } catch (e) { return /not a finder-eval results\.json|cannot read/.test(e.message); } })(), true);

// The CLI, on the same state.
const cli = spawnSync(process.execPath, [SCRIPT, '--state', state, '--days', '30', '--replay', join(out, 'results.json')], { encoding: 'utf8' });
t('the CLI prints the report and exits 0', [cli.status, cli.stdout.includes('Finder seats over the last 30 days: 25 review rounds')].join(), '0,true');
t('the CLI refuses an unknown flag', spawnSync(process.execPath, [SCRIPT, '--weeks', '2'], { encoding: 'utf8' }).status, 2);

// ---- seat-usage: what the log shows of one review's seats, and nothing of another's
const ev = (o) => JSON.stringify(o);
const log = [
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { description: 'desk-review abc1234-run111 security' } }] } }),
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a2', name: 'Agent', input: { description: 'desk-review abc1234-run111 security' } }] } }), // re-run after it died
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a3', name: 'Agent', input: { description: 'review the diff' } }] } }), // not a desk-review seat
  ev({ type: 'assistant', parent_tool_use_id: 'a1', message: { id: 'x1', usage: { input_tokens: 5, output_tokens: 7 } } }),
  ev({ type: 'assistant', parent_tool_use_id: 'a2', message: { id: 'x2', usage: { input_tokens: 6, cache_read_input_tokens: 4, output_tokens: 3 } } }),
  ev({ type: 'assistant', parent_tool_use_id: 'a3', message: { id: 'x3', usage: { input_tokens: 999, output_tokens: 999 } } }),
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: "desk-codex finder --base origin/main 'Read the review brief in desk-review-codex-brief-abc1234-run111.txt and do exactly what it says.'" } }] } }),
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c2', name: 'Bash', input: { command: "desk-codex refuter 'Refute src/a.ts:3, named in desk-review-codex-brief-abc1234-run111.txt'" } }] } }),
  ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: 'desk-codex: tokens input=900 output=80' }] }] } }),
  ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c2', content: 'desk-codex: tokens input=5 output=5' }] } }),
  'not json',
].join('\n');
const u = seatUsage(log);
t('seat-usage sums a seat\'s calls, re-runs included, by its review and role', JSON.stringify([...u.get('abc1234-run111')].sort(([a], [b]) => a.localeCompare(b))),
  JSON.stringify([['codex', { input: 900, output: 80 }], ['security', { input: 15, output: 10, cache_write: 0, cache_write_1h: 0, cache_read: 4, tool_calls: 0, model: null }]]));
t('DS-1874 seat-usage gives the same seats as rows, for the usage ledger\'s line', JSON.stringify(seatRows(log).sort((a, b) => a.role.localeCompare(b.role))),
  JSON.stringify([{ review: 'abc1234-run111', role: 'codex', input: 900, output: 80 }, { review: 'abc1234-run111', role: 'security', input: 15, output: 10, cache_write: 0, cache_write_1h: 0, cache_read: 4, tool_calls: 0, model: null }]));
t('seat-usage credits no call outside a desk-review seat, nor a codex refuter', u.size, 1);

// ---- DS-2038 AC1: a round's Claude seats keep their cache writes, cache reads and tool calls
const HEAD = 'a'.repeat(40);
const seatCall = (id, role) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description: `desk-review aaaaaaa-run222 ${role}` } }] } });
// One message of seat `parent`, logged once per content block with the same usage, as claude -p writes it.
const seatSays = (parent, id, usage, blocks, model = 'claude-opus-5-6') => blocks.map((c) => ev({ type: 'assistant', parent_tool_use_id: parent, message: { id, model, usage, content: [c] } }));
const read = (id) => ({ type: 'tool_use', id, name: 'Read', input: {} });
const usage = (fresh, w5m, w1h, cached, output) => ({ input_tokens: fresh, cache_creation_input_tokens: w5m + w1h, cache_creation: { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h }, cache_read_input_tokens: cached, output_tokens: output });
const line = { round: 1, reviewer: 'self', head: HEAD, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null, review_run: 'aaaaaaa-run222',
  seats: ['correctness', 'tests', 'codex'].map((role) => ({ role, surviving: 0 })) };
const seatLog = join(state, 'seat.log');
writeFileSync(seatLog, [
  seatCall('s1', 'correctness'),
  ...seatSays('s1', 'y1', usage(10, 100, 1000, 0, 5), [{ type: 'text', text: 'reading' }, read('r1'), read('r2')]),
  ...seatSays('s1', 'y2', usage(20, 0, 500, 1100, 7), [read('r3')]),
  ...seatSays('s1', 'y3', usage(0, 0, 0, 0, 0), [{ type: 'text', text: 'API Error' }], '<synthetic>'),
  ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c9', name: 'Bash', input: { command: "desk-codex finder 'Read desk-review-codex-brief-aaaaaaa-run222.txt'" } }] } }),
  ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c9', content: 'desk-codex: tokens input=900 output=80' }] } }),
  ev({ type: 'assistant', message: { id: 'z1', content: [{ type: 'text', text: `AUTOPILOT_FINDINGS: ${JSON.stringify(line)}` }] } }),
].join('\n'));
const recordState = join(state, 'recorded');
const seatsOf = recordFindings(recordState, 'DS-9', seatLog).added[0]?.seats;
const nothing = { cache_write: null, cache_write_1h: null, cache_read: null, tool_calls: null, model: null };
t('DS-2038 AC1 a recorded round keeps each Claude seat\'s cache writes, cache reads and tool calls beside its input and output', JSON.stringify(seatsOf?.[0]),
  JSON.stringify({ role: 'correctness', surviving: 0, input: 2730, output: 12, cache_write: 1600, cache_write_1h: 1500, cache_read: 1100, tool_calls: 3, model: 'claude-opus-5-6' }));
t('DS-2038 AC1 a seat not found in the log, and a Codex one\'s cache, are null and never 0', JSON.stringify(seatsOf?.slice(1)),
  JSON.stringify([{ role: 'tests', surviving: 0, input: null, output: null, ...nothing }, { role: 'codex', surviving: 0, input: 900, output: 80, ...nothing }]));
t('DS-2038 a seat whose messages name two models has none', seatUsage([seatCall('s1', 'tests'), ...seatSays('s1', 'y1', usage(1, 0, 0, 0, 1), [read('r1')]), ...seatSays('s1', 'y2', usage(1, 0, 0, 0, 1), [read('r2')], 'claude-sonnet-5-6')].join('\n')).get('aaaaaaa-run222').get('tests').model, null);
const unsplit = (o) => seatUsage([seatCall('s1', 'tests'), ev({ type: 'assistant', parent_tool_use_id: 's1', ...o, message: { id: 'y1', model: 'claude-opus-5-6', usage: { cache_creation_input_tokens: 70 }, content: [] } })].join('\n')).get('aaaaaaa-run222').get('tests').cache_write_1h;
t('DS-2038 cache writes with no split are kept for the time the request asked for, an hour where it names none', [unsplit({ promptCacheRequested: '5m' }), unsplit({})].join(), '0,70');

// ---- DS-2038 AC2: a round recorded before says not recorded
const columns = (rs, role) => renderReport({ rounds: rs, days: 14 }).split('\n').find((l) => l.startsWith(role)).split(/ {2,}/).slice(4, 7).join();
t('DS-2038 AC2 rounds recorded before the cache figures say so in each new column', columns(rounds, 'correctness'), 'not recorded,not recorded,not recorded');
const kept = (i) => round(daysAgo(1), [{ ...correctness(1), cache_write: 40000 + i * 20000, cache_write_1h: 0, cache_read: 3000, tool_calls: 0 }]);
t('DS-2038 AC1 they are averaged over the rounds that recorded them, and a recorded 0 is 0', columns([kept(0), kept(1)], 'correctness'), '50k,3000,0');
t('DS-2038 AC2 beside older rounds, the older ones are no 0 in the average, and the count recorded is said', columns([...rounds, kept(0), kept(1)], 'correctness'), '50k (2 recorded),3000 (2 recorded),0 (2 recorded)');

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall checks passed');
