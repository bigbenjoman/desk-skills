// suite: the token log (token-log.mjs), what phase0-report and the desk app read from it, and the Bills figures
// layer: L2
// covers: desk/bin/token-log.mjs desk/bin/worker-cost.mjs desk/bin/phase0-report.mjs desk/bin/desk-q-model.mjs desk/bin/desk-ui.mjs desk/bin/spawn-worker.sh
// DS-750. Fixture stream-json logs for DS-606's two rounds (and DS-676's one, and an AIA-219 round with
// no result line) in a batch's state directory under a throwaway HOME: each round recorded into the
// token log as spawn-worker.sh records it when a session ends, then checked against worker-cost.mjs
// and phase0-report.mjs on the same logs. The Bills figures against tests/fixtures/costs-october on its
// fixed clock, beside desk-q's own Costs screen. Then the two desk-ui routes that serve them.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('token-log-');
const HOME = join(T, 'home');
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_BATCH']) delete process.env[k];
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_COST_DIR: join(T, 'costs'), DESK_COSTS: join(T, 'costs.md'), DESK_LOCK_DIR: join(T, 'locks'), DESK_SKILLS_DIR: join(T, 'skills') });
for (const d of [HOME, process.env.DESK_CONFIG_ROOT, process.env.DESK_LOCK_DIR]) mkdirSync(d, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

const TL = await import('../desk/bin/token-log.mjs');
const WC = await import('../desk/bin/worker-cost.mjs');
const P0 = await import('../desk/bin/phase0-report.mjs');
const LOG = TL.tokenLogPath();

const SLUG = 'bigbenjoman__desk-skills';
const STATE = join(HOME, '.desk-autopilot', SLUG, 'batches', 'DS-691');
mkdirSync(join(STATE, 'logs'), { recursive: true });
const QUEUE = join(T, 'queue.json');
const ADDED = new Date(Date.now() - 3 * 86400e3).toISOString();
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'DS-691', concurrency: 2, tickets: {
  'DS-606': { key: 'DS-606', state: 'running', added_at: ADDED }, 'DS-676': { key: 'DS-676', state: 'running', added_at: ADDED },
  'AIA-219': { key: 'AIA-219', state: 'failed', added_at: ADDED } } }));

// One round's log as claude -p --output-format stream-json writes it, with the preflight pass.mjs logs
// first. `result` null is a run killed before its result event.
const j = (o) => `${JSON.stringify(o)}\n`;
function roundLog({ session, model = 'claude-opus-5-5', result, preflight = 0.12 }) {
  return (preflight == null ? '' : j({ type: 'desk_preflight', total_cost_usd: preflight, num_turns: 3, at: new Date().toISOString() }))
    + j({ type: 'desk_spawn', session, stage: '0', model: 'default', effort: 'high', at: new Date().toISOString() })
    + j({ type: 'system', subtype: 'init', session_id: session, model, cwd: '/w' })
    + j({ type: 'assistant', message: { id: `m-${session}`, model, content: [{ type: 'text', text: 'AUTOPILOT_STAGE: 3/9 implement' }],
      usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 30000, output_tokens: 50 } } })
    + (result ? j({ type: 'result', subtype: 'success', session_id: session, duration_ms: result.ms, total_cost_usd: result.usd,
      modelUsage: { [model]: { inputTokens: result.input, cacheCreationInputTokens: result.write, cacheReadInputTokens: result.read, outputTokens: result.output } } }) : '');
}
const R1 = { ms: 6060000, usd: 8.08, input: 140000, write: 220000, read: 2700000, output: 40000 };
const R2 = { ms: 1980000, usd: 3.08, input: 70000, write: 90000, read: 900000, output: 40000 };
writeFileSync(join(STATE, 'logs', 'DS-606.log.round1'), roundLog({ session: 's-606-1', result: R1 }));
writeFileSync(join(STATE, 'logs', 'DS-606.log'), roundLog({ session: 's-606-2', result: R2 }));
writeFileSync(join(STATE, 'logs', 'DS-676.log'), roundLog({ session: 's-676-1', result: { ms: 600000, usd: 1.5, input: 5000, write: 60000, read: 500000, output: 9000 }, preflight: 0 }));
// No preflight before it: phase0-report's log reading counts an unknown run's preflights, while the
// token log, as worker-cost's total does, leaves out everything of a round with no result line.
writeFileSync(join(STATE, 'logs', 'AIA-219.log'), roundLog({ session: 's-219-1', result: null, preflight: null }));

// ---- AC1: a round's line, appended as its session ends (the record command spawn-worker.sh runs)
const { spawnSync } = await import('node:child_process');
const rec = (ticket, session, log) => spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', 'token-log.mjs'), 'record', '--state', STATE,
  '--ticket', ticket, '--session', session, '--log', join(STATE, 'logs', log), '--repo', SLUG], { encoding: 'utf8' });
rec('DS-606', 's-606-1', 'DS-606.log.round1');
const second = rec('DS-606', 's-606-2', 'DS-606.log');
t('AC1 the record command prints nothing and exits 0', [second.status, second.stdout, second.stderr], [0, '', '']);
const lines = readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const L2 = lines.at(-1);
t('AC1 DS-606\'s second round appends one line', lines.length, 2);
t('AC1 the line has its repo, ticket, batch, session, model and caller', [L2.repo, L2.ticket, L2.batch, L2.session, L2.model, L2.caller],
  [SLUG, 'DS-606', 'DS-691', 's-606-2', 'claude-opus-5-5', 'worker']);
t('AC1 its tokens by kind, notional USD (and preflight) and wall time', [L2.tokens, L2.usd, L2.preflight_usd, L2.ms],
  [{ cache_read: 900000, cache_write: 90000, input: 70000, output: 40000 }, 3.08, 0.12, 1980000]);
t('AC1 its round is 2 in the ticket\'s rounds', TL.ticketRounds(TL.readTokenLog(), { repo: SLUG, ticket: 'DS-606' }).rounds.map((r) => [r.round, r.session]),
  [[1, 's-606-1'], [2, 's-606-2']]);
rec('DS-676', 's-676-1', 'DS-676.log');
rec('AIA-219', 's-219-1', 'AIA-219.log');
// A session resumed into the same log records again: the last line stands, in its first place.
rec('DS-606', 's-606-1', 'DS-606.log.round1');
t('a session recorded twice is one round, in its first place', TL.ticketRounds(TL.readTokenLog(), { repo: SLUG, ticket: 'DS-606' }).rounds.map((r) => r.session), ['s-606-1', 's-606-2']);
writeFileSync(join(STATE, 'logs', 'X-1.log'), j({ type: 'desk_preflight', total_cost_usd: 0.1, num_turns: 1, at: new Date().toISOString() }));
t('a log of only preflights (the spawn was refused) records nothing', [rec('X-1', 's-x', 'X-1.log').status, TL.readTokenLog().some((r) => r.ticket === 'X-1')], [0, false]);

// ---- AC3: the Cost tab's figures are worker-cost's for DS-606
const rounds = TL.readTokenLog();
const mine = TL.ticketRounds(rounds, { repo: SLUG, ticket: 'DS-606' });
const wc = WC.ticketCost(STATE, { key: 'DS-606', added_at: ADDED });
t('AC3 two rounds, one row each', mine.rounds.length, 2);
t('AC3 its tokens are worker-cost\'s input and output', [mine.total.tokens.cache_read + mine.total.tokens.cache_write + mine.total.tokens.input, mine.total.tokens.output],
  [wc.usage.input, wc.usage.output]);
t('AC3 its notional is worker-cost\'s cost column (runs plus preflights)', mine.total.usd.toFixed(2), (wc.usage.cost + wc.preflight.cost).toFixed(2));
t('AC3 its wall is worker-cost\'s', WC.wallTime(mine.total.ms), WC.wallTime(wc.usage.ms));
t('AC3 worker-cost\'s report row reads the same', WC.costTable([wc]).split('\n')[2].includes(`$${mine.total.usd.toFixed(2)}`) && WC.costTable([wc]).split('\n')[2].includes(WC.wallTime(mine.total.ms)), true);

// ---- AC4: a round with no result line is unknown, never $0.00
const aia = TL.ticketRounds(rounds, { repo: SLUG, ticket: 'AIA-219' });
t('AC4 the round reads unknown: no tokens, cost or wall', [aia.rounds[0].tokens, aia.rounds[0].usd, aia.rounds[0].ms], [null, null, null]);
t('AC4 worker-cost counts it unknown too', WC.ticketCost(STATE, { key: 'AIA-219', added_at: ADDED }).unknown, 1);

// ---- AC2: the Usage tab's 7 days equal phase0-report --days 7
const NOW = Date.now() + 1000;
const view = TL.tokensView({ rounds, repo: SLUG, days: 7, now: NOW });
const out = P0.report({ slug: SLUG, batches: [{ name: 'DS-691', queue: QUEUE, state: STATE }], days: 7, now: NOW, ci: false, root: null, repo: null,
  installed: null, levers: { on: [], unknown: [] }, answered: {}, contract: null, memoryIndex: null, tokenLog: LOG });
const p0 = out.find((l) => l.trim().startsWith('token log,'))?.trim();
t('AC2 phase0-report\'s token log line is the Usage tab\'s 7-day total', p0, P0.tokenLogLine(view.total));
t('AC2 which reads its tokens, notional and rounds', p0,
  'token log, rounds recorded in the window: 4,774,000 tokens (4,100,000 cache read · 370,000 cache write · 215,000 input · 89,000 output) · $12.90 notional, over 4 round(s), 1 with no result line not counted');
const spent = out.find((l) => l.trim().startsWith('spent in the window:'))?.trim();
t('AC2 and agrees with what phase0-report reads from the logs themselves',
  spent?.startsWith(`spent in the window: ${(view.total.total - view.total.tokens.output).toLocaleString('en-US')} input tokens · ${view.total.tokens.output.toLocaleString('en-US')} output tokens · $${view.total.usd.toFixed(2)} API-equivalent`), true);
t('AC2 the chart\'s days add up to its total', view.by_day.reduce((n, d) => n + d.total, 0), view.total.total);
t('AC2 a 7-day window spans 8 local days, the first and last in part', view.by_day.length, 8);
t('another repo\'s rounds are not in desk-skills\' window', TL.tokensView({ rounds, repo: 'acme__other', days: 7, now: NOW }).total.rounds, 0);

// ---- AC5: top tickets by tokens, highest first; an unrecorded run reads unknown
t('AC5 tickets by tokens, highest first, with notional and rounds, unknown last', view.top.map((x) => [x.ticket, x.total, x.usd == null ? null : x.usd.toFixed(2), x.rounds]),
  [['DS-606', 4200000, '11.40', 2], ['DS-676', 574000, '1.50', 1], ['AIA-219', null, null, 1]]);

// ---- AC6: no worker has finished since the log began
t('AC6 an empty token log reads empty', TL.tokensView({ rounds: [], days: 14, now: NOW }).empty, true);
t('AC6 a missing token log is empty too', TL.readTokenLog(join(T, 'nowhere.jsonl')), []);

// ---- AC7, AC8: the Bills figures, from the October fixture cost cache on its clock
const FIX = join(HERE, 'fixtures', 'costs-october');
mkdirSync(process.env.DESK_COST_DIR, { recursive: true });
copyFileSync(join(FIX, 'costs.md'), process.env.DESK_COSTS);
copyFileSync(join(FIX, 'cache.json'), join(process.env.DESK_COST_DIR, 'cache.json'));
const FIXED = new Date(2026, 9, 27, 11, 5).getTime();
const Q = await import('../desk/bin/desk-q-model.mjs');
const bills = Q.billsJson({ now: FIXED });
t('AC7 the header reads the month\'s charge and each supplier\'s', bills.header, 'Charged $899.97 in October, 1-26 · GitHub $620.52 · AWS $175.88 · Vercel $103.57');
const costs = Q.costsParts([], { now: FIXED, use: null, subs: { logins: [] } });
const charged = costs.head[0].replace(/\x1b\[[0-9;]*m/g, '');
t('AC7 the same figures desk-q\'s Costs screen shows for that cache', charged, 'charged $899.97 in October, 1–26 │ GitHub $620.52 · AWS $175.88 · Vercel $103.57');
t('AC8 a supplier not read today says since when and how old its figures are', bills.stale.map((s) => s.text), ["AWS hasn't answered since 25 Oct, so 1 figure is 2 days old."]);
t('the rows are Costs\' rows, a stale one marked', bills.rows.filter((r) => ['forewatt', 'fansurge', 'shared', 'pranicuk'].includes(r.name)).map((r) => [r.name, r.total, r.note, r.stale]), [
  ['forewatt', 119.42, '◌ AWS last read 25 Oct, 2 days ago', true], ['fansurge', 55.19, 'AWS only, no repo in desk', false],
  ['pranicuk', null, "◌ can't read: billed to GitHub account pranichealinguk", false], ['shared', 19.61, 'Vercel Pro plan $17.05 · GitHub storage $2.56', false]]);
t('the total says how many bills are old', [bills.total, bills.total_note], [899.97, 'includes 1 bill from 2 days ago']);
t('with no cost sources the Bills tab says how to add them', Q.billsJson({ now: FIXED, costs: { exists: false, entries: [] } }), { state: 'none', text: Q.NO_COST_SOURCES });

// ---- the desk-ui routes
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => FIXED } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const get = async (path) => { const r = await call('GET', path, { headers: signed }); return { status: r.status, body: (() => { try { return JSON.parse(r.text); } catch { return null; } })() }; };
// Rounds recorded on the fixed clock's day, for the route's window.
writeFileSync(LOG, [{ at: new Date(FIXED - 3600e3).toISOString(), session: 'a' }, { at: new Date(FIXED - 2 * 86400e3).toISOString(), session: 'b' }]
  .map((x) => JSON.stringify({ v: 1, repo: SLUG, batch: 'DS-691', ticket: 'DS-606', caller: 'worker', model: 'claude-opus-5-5', tokens: { cache_read: 900, cache_write: 90, input: 7, output: 3 }, usd: 1, preflight_usd: 0, ms: 1000, ...x })).join('\n') + '\n');
t('the costs read needs the window signed in', (await call('GET', '/api/costs')).status, 401);
t('a window that is not 7 or 14 days is refused', (await get('/api/costs?days=30')).status, 400);
const c7 = (await get(`/api/costs?days=7&repo=${SLUG}`)).body;
t('GET /api/costs gives the token window and the bills', [c7.tokens.days, c7.tokens.total.rounds, c7.tokens.total.total, c7.infra.header],
  [7, 2, 2000, 'Charged $899.97 in October, 1-26 · GitHub $620.52 · AWS $175.88 · Vercel $103.57']);
const cost = await get(`/api/repos/${SLUG}/tickets/DS-606/cost`);
t('GET …/<KEY>/cost gives its rounds and total', [cost.status, cost.body.key, cost.body.rounds.map((r) => r.round), cost.body.total.usd], [200, 'DS-606', [1, 2], 2]);
t('a key that is not one is refused', (await get(`/api/repos/${SLUG}/tickets/DS..1/cost`)).status, 400);
server.close();

// ---- spawn-worker.sh records the round once claude exits, before the exit record
const sw = readFileSync(join(HERE, '..', 'desk', 'bin', 'spawn-worker.sh'), 'utf8');
const wrapper = sw.slice(sw.indexOf("desk_detach bash -c '"), sw.indexOf("exit \"$rc\"' desk-worker"));
t('spawn-worker.sh records the round before writing the exit record', wrapper.indexOf('"$DESK_TOKEN_LOG_MJS" record') > 0 && wrapper.indexOf('"$DESK_TOKEN_LOG_MJS" record') < wrapper.indexOf('"$DESK_STOP_MJS" exit'), true);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
