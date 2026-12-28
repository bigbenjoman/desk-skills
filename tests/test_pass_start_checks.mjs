// suite: pass start checks: the port, memory share, model and preflight a start takes before its worker runs
// layer: L1
// covers: desk/bin/pass/start-checks.mjs
import * as E from '../desk/bin/desk-env.mjs';
import { memLeases } from '../desk/bin/mem-lease.mjs';
import {
  actedOn,
  freePort,
  leaseToWorker,
  logPreflight,
  memHeld,
  portLeaseLines,
  preflightStart,
  spawnRefusal,
  startModel,
  textModel,
  unreadableQueues,
} from '../desk/bin/pass/start-checks.mjs';
import { append, read as readLedger } from '../desk/bin/ticket-ledger.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-start-checks-');
let n = 0;
const PASSED = '[preflight] pass\n[preflight] cost=0.01 turns=1';

// The context pass.mjs builds, with every process, port, lease and queue read stubbed and recorded.
// `outs` is what each preflight in turn prints.
function checksCtx({ tickets = {}, base_fix = null, others = [], outs = [PASSED], ...extra } = {}) {
  const state = join(T, `state-${++n}`);
  mkdirSync(state, { recursive: true });
  const rec = { picks: [], claims: [], reserved: [], handed: [], calls: [] };
  const ctx = {
    state, dry: false, main: '/main', bin: '/release/bin', ownLogin: { dir: '/login' }, modelLimits: [],
    E: { ...E, batchName: () => 'batch-1', portInUse: async () => false, workerPortFloor: () => 3201, readQueueOrNull: () => ({ tickets }) },
    GH_REPO: 'o/r', QUEUE_FILE: '/queue.json', BASE_FIX_KEY: 'BASE-FIX', WORKTREES: '/worktrees', askLines: [],
    MEM_POOL: { share: 3, ceiling: 24, mode: 'on' }, models: { finder: null, text: null, standard: 'sonnet', high: 'opus' },
    queue: () => ({ tickets, base_fix }),
    otherQueues: () => others,
    passClaims: (o) => { rec.claims.push(o); return { ports: [3205], lines: ['ports: a stale claim was dropped'] }; },
    pickPort: async (o) => { rec.picks.push(o); return { port: 3210, lease: 'lease-port', notes: ['ports: 3209 is leased to a peer'] }; },
    reserveForWorker: (o) => { rec.reserved.push(o); return { id: 'lease-mem' }; },
    handMemToWorker: (o) => { rec.handed.push(['mem', o.id, o.key, o.share, o.workerPid, o.label]); return null; },
    handToWorker: (o) => { rec.handed.push(['port', o.id, o.port, o.workerPid, o.label]); return null; },
    userHold: () => null,
    shOut: (cmd, args, opts) => { rec.calls.push({ cmd, args, env: opts.env }); return { ok: true, out: outs[Math.min(rec.calls.length, outs.length) - 1] }; },
    ...extra,
  };
  return { ctx, rec };
}
const pin = (values, arms) => ({ key: 'DS-1', levers: { set: [], values, ...(arms ? { arms } : {}) } });

// A port: every one held in this queue, another batch's, a claim or the base fix is passed over.
{
  const { ctx, rec } = checksCtx({
    tickets: { 'DS-1': { key: 'DS-1', port: 3201 }, 'DS-2': { key: 'DS-2', port: 3202 }, 'DS-3': { key: 'DS-3' } }, base_fix: { port: 3203 },
    others: [{ q: { tickets: { 'X-1': { state: 'running', port: 3204 }, 'X-2': { state: 'done', port: 3299 } }, base_fix: { running: true, port: 3206 } } }, { error: '/other/queue.json does not parse' }],
  });
  t('AC3 a resumed worker\'s port is the one picked', await freePort(ctx, { key: 'DS-1', port: 3201 }), 3210);
  const [p] = rec.picks;
  t('AC3 the ports held elsewhere are taken, and its own and a finished worker\'s are not', j([...p.taken].filter(Boolean).sort()), j([3202, 3203, 3204, 3205, 3206]));
  t('AC3 it is leased for its ticket, repo and batch, above the floor', j([p.own, p.floor, p.repo, p.batch, p.key, p.take]), j([3201, 3201, 'o/r', 'batch-1', 'DS-1', true]));
  t('AC3 what the claims and leases did goes in the report\'s port lines', j([...portLeaseLines]), j(['ports: a stale claim was dropped', 'ports: 3209 is leased to a peer']));
  t('AC3 a queue that does not parse is named, never a hold', j([...unreadableQueues]), j(['/other/queue.json does not parse']));
  await freePort(ctx);
  t('AC3 with no ticket the lease is the base fix\'s', rec.picks[1].key, 'BASE-FIX');
}
{
  const { ctx, rec } = checksCtx({ dry: true });
  await freePort(ctx, null, 'DS-9');
  t('AC3 a dry run takes no lease and drops no claim', j([rec.picks[0].take, rec.claims[0].drop]), j([false, false]));
}

// A memory share: reserved, refused, or a broker that failed.
{
  const { ctx, rec } = checksCtx();
  t('AC3 a share that fits holds nothing', memHeld(ctx, 'DS-1'), null);
  t('AC3 its reservation is kept for the worker', j([memLeases.get('DS-1'), rec.reserved[0].key, rec.reserved[0].label]), j(['lease-mem', 'DS-1', 'o/r batch-1 DS-1']));
}
{
  portLeaseLines.clear();
  const { ctx } = checksCtx({ reserveForWorker: () => ({ refused: 'DS-7 holds 21G' }) });
  const why = 'memory: DS-1 not started, its 3G share no longer fits under the 24G ceiling: DS-7 holds 21G';
  t('AC3 a start refused for memory says why', memHeld(ctx, 'DS-1'), why);
  t('AC3 and so does the report, with no reservation kept', j([[...portLeaseLines], memLeases.get('DS-1')]), j([[why], null]));
}
{
  portLeaseLines.clear();
  const { ctx } = checksCtx({ reserveForWorker: () => ({ why: 'the store is locked' }) });
  t('AC3 a broker that failed holds nothing, and is said', j([memHeld(ctx, 'DS-1'), [...portLeaseLines]]), j([null, ['memory: DS-1 starts with no memory reservation: the store is locked']]));
  const dry = checksCtx({ dry: true });
  t('AC3 a dry run reserves nothing', j([memHeld(dry.ctx, 'DS-1'), dry.rec.reserved.length]), '[null,0]');
}

// Both leases move to the worker once it has started; one that cannot is said.
{
  portLeaseLines.clear();
  const { ctx, rec } = checksCtx();
  memHeld(ctx, 'DS-4');
  const port = await freePort(ctx, null, 'DS-4');
  leaseToWorker(ctx, 'DS-4', port, '[spawn] ticket=DS-4 pid=4242');
  t('AC3 the worker is handed its memory share and its port', j(rec.handed), j([['mem', 'lease-mem', 'DS-4', 3, 4242, 'o/r batch-1 DS-4'], ['port', 'lease-port', 3210, 4242, 'o/r batch-1 DS-4']]));
  leaseToWorker(ctx, 'DS-4', 3999, '[spawn] ticket=DS-4 pid=4242');
  t('AC3 a port it was not leased is not handed on', rec.handed.length, 3);
  portLeaseLines.clear();
  leaseToWorker({ ...ctx, handMemToWorker: () => 'gone', handToWorker: () => 'expired' }, 'DS-4', port, '');
  t('AC3 a lease that stays with the pass is said', j([...portLeaseLines]), j(['memory: DS-4\'s reservation stays with this pass, which returns it on exit: gone',
    'ports: DS-4\'s lease on port 3210 stays with this pass, which frees it on exit: expired']));
}

// The models the levers draw.
{
  const { ctx } = checksCtx();
  t('AC3 the worker-model lever\'s draw is the start\'s model, and its baseline, no pin or a mangled one the row\'s',
    j([pin({ 'worker-model': 'sonnet' }), pin({ 'worker-model': E.MODEL_BASELINE }), { key: 'DS-1' }, pin({ 'worker-model': 7 })].map((x) => startModel(ctx, x, 'opus'))), j(['sonnet', 'opus', 'opus', 'opus']));
  t('AC3 the text-model lever\'s draw runs at high effort', j(textModel(ctx, pin({ 'text-model': 'sonnet' }), 'opus')), j({ env: { AUTOPILOT_MODEL: 'sonnet', AUTOPILOT_EFFORT: 'high' }, base: 'opus', text: 'sonnet' }));
  t('AC3 its drawn baseline runs the row\'s text model', j(textModel({ ...ctx, models: { text: 'haiku' } }, pin({ 'text-model': E.MODEL_BASELINE }, { 'text-model': E.MODEL_BASELINE }), 'opus')),
    j({ env: { AUTOPILOT_MODEL: 'haiku' }, base: 'haiku', text: E.MODEL_BASELINE }));
  t('AC3 a baseline with no arm drawn is no text model', textModel(ctx, pin({ 'text-model': E.MODEL_BASELINE }), 'opus'), null);
}

// The preflight, and the fall back from a drawn model the CLI cannot start on.
{
  const { ctx, rec } = checksCtx();
  const env = { AUTOPILOT_MODEL: 'opus' };
  const pre = await preflightStart(ctx, { key: 'DS-1' }, '/wt', env, 'opus');
  t('AC3 a start on the row\'s model is preflighted once', j([pre.failure, pre.cost.usd, rec.calls.map((c) => [c.cmd, ...c.args])]), j([null, 0.01, [['bash', '/release/bin/spawn-worker.sh', 'DS-1', '/wt', 'preflight']]]));
}
{
  const { ctx, rec } = checksCtx({ outs: ['  MODEL     FAIL: no such model\n[preflight] cost=0.02 turns=1', PASSED] });
  const env = { AUTOPILOT_MODEL: 'sonnet' };
  const pre = await preflightStart(ctx, pin({ 'worker-model': 'sonnet' }), '/wt', env, 'opus');
  t('AC3 a drawn model the CLI rejects falls back to the row\'s', j([pre.failure, pre.fellBack, env.AUTOPILOT_MODEL, env.AUTOPILOT_MODEL_FALLBACK]), j([null, 'sonnet', 'opus', 'sonnet']));
  t('AC3 only the first call is told the model was drawn, and both calls are paid for', j([rec.calls.map((c) => c.env.AUTOPILOT_MODEL_DRAWN ?? null), pre.cost.turns, Math.round(pre.cost.usd * 100)]), j([['1', null], 2, 3]));
}
{
  const { ctx, rec } = checksCtx({ outs: ['  MODEL     FAIL: no such model\n[preflight] cost=0.02 turns=1'] });
  const pre = await preflightStart(ctx, { key: 'DS-1' }, '/wt', { AUTOPILOT_MODEL: 'opus' }, 'opus');
  t('AC3 a row\'s model that fails is not retried', j([/MODEL\s+FAIL/.test(pre.failure), pre.fellBack ?? null, rec.calls.length]), j([true, null, 1]));
}
{
  const { ctx } = checksCtx();
  const env = { AUTOPILOT_MODEL: 'kimi', AUTOPILOT_GO_KEY: '/key' };
  await preflightStart(ctx, pin({ 'worker-model': 'sonnet' }), '/wt', env, 'opus');
  t('AC3 a start on the repo\'s Go subscription is recorded as fallen back from the drawn arm', j([env.AUTOPILOT_MODEL, env.AUTOPILOT_MODEL_FALLBACK, env.AUTOPILOT_MODEL_FALLBACK_WHY]),
    j(['kimi', 'sonnet', 'this repo codes on its OpenCode Go subscription, whose model kimi runs instead']));
}

// What a start records.
{
  const { ctx } = checksCtx({ tickets: { 'DS-1': { added_at: '2020-01-01T00:00:00Z' } } });
  const size = logPreflight(ctx, 'DS-1', { usd: 0.01, turns: 1, skipped: false });
  t('AC3 a preflight goes in its worker\'s log, its size given back', size, readFileSync(join(ctx.state, 'logs', 'DS-1.log')).length);
  t('AC3 a skipped one adds nothing', logPreflight(ctx, 'DS-1', { usd: null, turns: null, skipped: true }), size);
  t('AC3 a spawn that printed its start line was not refused', spawnRefusal('x\n[spawn] ticket=DS-1 pid=1'), null);
  t('AC3 one that did not is, with its last three lines', spawnRefusal('a\nb\nc\nd'), 'spawn refused — b c d');
}
// An answer acted on goes in the ticket ledger, with the ledger lever on and the batch named there.
{
  process.env.DESK_LEVERS = 'ledger';
  const { ctx } = checksCtx();
  ctx.QUEUE_FILE = join(ctx.state, 'queue.json');
  append(ctx.state, { type: 'admitted', batch: 'standing', key: 'DS-1', data: {} }, { by: 'test' });
  const acted = () => readLedger(ctx.state).events.filter((e) => e.type === 'ask_acted').map((e) => [e.key, e.data.ask, e.data.round]);
  const back = { key: 'DS-1', prev_park: { since: '2026-12-01T00:00:00Z', round: 1 } };
  actedOn(ctx, { key: 'DS-1' });
  actedOn({ ...ctx, dry: true }, back);
  t('AC3 no park behind it, or a dry run, records no answer acted on', j(acted()), '[]');
  actedOn(ctx, back);
  t('AC3 a start after a park\'s requeue records its answer acted on', j([acted(), ctx.askLines]), j([[['DS-1', 'DS-1:2026-12-01T00:00:00Z', 1]], []]));
  delete process.env.DESK_LEVERS;
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
