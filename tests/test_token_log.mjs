// suite: the token log (token-log.mjs), what phase0-report and the desk app read from it, and the Bills figures
// layer: L2
// covers: desk/bin/token-log.mjs desk/bin/worker-cost.mjs desk/bin/phase0-report.mjs desk/bin/desk-q-model.mjs desk/bin/desk-ui.mjs desk/bin/spawn-worker.sh
// Fixture stream-json logs for DS-606's two rounds (and DS-676's one, and an AIA-219 round with
// no result line) in a batch's state directory under a throwaway HOME: each round recorded into the
// token log as spawn-worker.sh records it when a session ends, then checked against worker-cost.mjs
// and phase0-report.mjs on the same logs. The Bills figures against tests/fixtures/costs-october on its
// fixed clock, beside desk-q's own Costs screen. Then the two desk-ui routes that serve them.
import { copyFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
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
// No preflight before it, so a round with no result line adds nothing to any total here.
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
t('AC1 the line has its round: one more than the rounds moved aside beside the log', L2.round, 2);
t('AC1 its round is 2 in the ticket\'s rounds', TL.ticketRounds(TL.readTokenLog(), { repo: SLUG, ticket: 'DS-606' }).rounds.map((r) => [r.round, r.session]),
  [[1, 's-606-1'], [2, 's-606-2']]);
// A ticket two rounds in when the log began: its first recorded round is its third, gzipped asides counted.
const LATE = join(T, 'late', 'logs');
mkdirSync(LATE, { recursive: true });
for (const f of ['L-1.log.round1.gz', 'L-1.log.round2', 'L-10.log.round1', 'L-1.log']) writeFileSync(join(LATE, f), '');
t('a round recorded part-way through a ticket keeps its own number', [TL.logRoundOf(join(LATE, 'L-1.log')), TL.logRoundOf(join(LATE, 'L-10.log')), TL.logRoundOf(join(LATE, 'L-1.log.round2'))], [3, 2, null]);
t('the Cost tab numbers rounds by the round each line recorded', TL.ticketRounds([{ repo: SLUG, ticket: 'L-1', session: 'x', at: new Date().toISOString(), round: 3, tokens: null, usd: null, ms: null }], { repo: SLUG, ticket: 'L-1' }).rounds[0].round, 3);
rec('DS-676', 's-676-1', 'DS-676.log');
rec('AIA-219', 's-219-1', 'AIA-219.log');
// A session resumed into the same log records again: the last line stands, in its first place.
rec('DS-606', 's-606-1', 'DS-606.log.round1');
t('a session recorded twice is one round, in its first place', TL.ticketRounds(TL.readTokenLog(), { repo: SLUG, ticket: 'DS-606' }).rounds.map((r) => r.session), ['s-606-1', 's-606-2']);
writeFileSync(join(STATE, 'logs', 'X-1.log'), j({ type: 'desk_preflight', total_cost_usd: 0.1, num_turns: 1, at: new Date().toISOString() }));
t('a log of only preflights (the spawn was refused) records nothing', [rec('X-1', 's-x', 'X-1.log').status, TL.readTokenLog().some((r) => r.ticket === 'X-1')], [0, false]);
// Another repo's, so desk-skills' window below is unchanged: worker-cost counts an empty log as an unknown run.
writeFileSync(join(STATE, 'logs', 'Y-1.log'), '');
spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', 'token-log.mjs'), 'record', '--state', STATE, '--ticket', 'Y-1', '--session', 's-y',
  '--log', join(STATE, 'logs', 'Y-1.log'), '--repo', 'acme__empty-log'], { encoding: 'utf8' });
const y = TL.readTokenLog().find((r) => r.ticket === 'Y-1');
t('an empty log records an unknown round, as worker-cost counts it', [y?.tokens, y?.usd, y?.ms, WC.ticketCost(STATE, { key: 'Y-1' })?.unknown ?? null], [null, null, null, 1]);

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
// A fixed late morning, for the checks that count or read local days: near a real midnight they differ.
const FIXED = new Date(2026, 9, 27, 11, 5).getTime();
const statesOf = (slug) => (slug === SLUG ? [STATE] : []);
const view = TL.tokensView({ rounds, repo: SLUG, days: 7, now: NOW, statesOf });
const out = P0.report({ slug: SLUG, batches: [{ name: 'DS-691', queue: QUEUE, state: STATE }], days: 7, now: NOW, ci: false, root: null, repo: null,
  installed: null, levers: { on: [], unknown: [] }, answered: {}, contract: null, memoryIndex: null, tokenLog: LOG });
const p0 = out.find((l) => l.trim().startsWith('token log,'))?.trim();
t('AC2 phase0-report\'s token log line is the Usage tab\'s 7-day total', p0, P0.tokenLogLine(view.total));
t('AC2 which reads its tokens, notional and rounds, X-1\'s refused preflight in the notional and named', p0,
  'token log, rounds recorded in the window: 4,774,000 tokens (4,100,000 cache read · 370,000 cache write · 215,000 input · 89,000 output) · $13.00 notional ($0.10 of it preflights that started no worker), over 4 round(s), 1 with no result line not counted');
const spent = out.find((l) => l.trim().startsWith('spent in the window:'))?.trim();
t('AC2 and agrees with what phase0-report reads from the logs themselves',
  spent?.startsWith(`spent in the window: ${(view.total.total - view.total.tokens.output).toLocaleString('en-US')} input tokens · ${view.total.tokens.output.toLocaleString('en-US')} output tokens · $${view.total.usd.toFixed(2)} API-equivalent`), true);
t('AC2 the chart\'s days add up to its total', view.by_day.reduce((n, d) => n + d.total, 0), view.total.total);
t('AC2 a 7-day window spans 8 local days, the first and last in part', TL.tokensView({ rounds, repo: SLUG, days: 7, now: FIXED }).by_day.length, 8);
t('another repo\'s rounds are not in desk-skills\' window', TL.tokensView({ rounds, repo: 'acme__other', days: 7, now: NOW }).total.rounds, 0);

// ---- sessions the token log never recorded (the exit wrapper's release removed, the machine stopped):
// phase0-report reads them from their logs, so Usage & costs does too. DS-700 left a result, DS-701 none,
// only its preflight's cost, which both count.
const R3 = { ms: 900000, usd: 2.25, input: 20000, write: 80000, read: 600000, output: 12000 };
writeFileSync(join(STATE, 'logs', 'DS-700.log'), roundLog({ session: 's-700-1', result: R3 }));
writeFileSync(join(STATE, 'logs', 'DS-701.log'), roundLog({ session: 's-701-1', result: null }));
// DS-703 was resumed into the same log after its first exit recorded it, and the resume's exit recorded
// nothing: the log holds the session's later, larger running total.
writeFileSync(join(STATE, 'logs', 'DS-703.log'), roundLog({ session: 's-703-1', result: R3, preflight: 0 }));
rec('DS-703', 's-703-1', 'DS-703.log');
writeFileSync(join(STATE, 'logs', 'DS-703.log'), roundLog({ session: 's-703-1', result: { ...R3, usd: 5.5, read: 1600000 }, preflight: 0 }));
// A round moved aside whose gzip was cut short cannot be read: it is left out, and stops no read.
writeFileSync(join(STATE, 'logs', 'DS-702.log.round1.gz'), 'not gzip');
writeFileSync(QUEUE, JSON.stringify({ ...JSON.parse(readFileSync(QUEUE, 'utf8')), tickets: { ...JSON.parse(readFileSync(QUEUE, 'utf8')).tickets,
  'DS-700': { key: 'DS-700', state: 'running', added_at: ADDED }, 'DS-701': { key: 'DS-701', state: 'failed', added_at: ADDED },
  'DS-703': { key: 'DS-703', state: 'running', added_at: ADDED } } }));
const NOW2 = Date.now() + 1000;
const filled = TL.tokensView({ rounds: TL.readTokenLog(), repo: SLUG, days: 7, now: NOW2, statesOf });
const out2 = P0.report({ slug: SLUG, batches: [{ name: 'DS-691', queue: QUEUE, state: STATE }], days: 7, now: NOW2, ci: false, root: null, repo: null,
  installed: null, levers: { on: [], unknown: [] }, answered: {}, contract: null, memoryIndex: null, tokenLog: LOG });
const spent2 = out2.find((l) => l.trim().startsWith('spent in the window:'))?.trim();
t('the token log alone falls short of what phase0-report reads from the logs', TL.tokensView({ rounds: TL.readTokenLog(), repo: SLUG, days: 7, now: NOW2 }).total.total < filled.total.total, true);
t('Usage & costs adds the sessions the token log lacks: its tokens, notional and unknown runs are phase0-report\'s', spent2,
  `spent in the window: ${(filled.total.total - filled.total.tokens.output).toLocaleString('en-US')} input tokens · ${filled.total.tokens.output.toLocaleString('en-US')} output tokens · $${filled.total.usd.toFixed(2)} API-equivalent (${filled.total.unknown} run(s) with no result event not counted)`);
t('which reads 7 rounds, the 2 with no result event counted as unknown', [filled.total.rounds, filled.total.unknown], [7, 2]);
t('a run with no result event still counts its preflight\'s cost, as phase0-report does',
  TL.totalOf([{ tokens: null, usd: null, preflight_usd: 0.12 }]).usd, 0.12);
t('a session resumed after its line was written reads its log\'s later total, once', filled.top.filter((x) => x.ticket === 'DS-703').map((x) => [x.rounds, x.usd.toFixed(2)]), [[1, '5.50']]);
utimesSync(join(STATE, 'logs', 'DS-676.log'), new Date(), new Date());
t('a recorded session whose log was touched later but holds no more keeps its line', TL.unrecorded(TL.readTokenLog(), { repo: SLUG, states: [STATE] }).some((r) => r.ticket === 'DS-676'), false);
t('every repo\'s view reads a repo the token log has no line for, once it is named', [TL.tokensView({ rounds: [], days: 7, now: NOW2, statesOf }).total.rounds,
  TL.tokensView({ rounds: [], days: 7, now: NOW2, statesOf, repos: [SLUG] }).total.rounds > 0], [0, true]);
t('the Cost tab reads one ticket\'s unrecorded round, as Usage & costs counts it',
  TL.ticketRounds(TL.withUnrecorded(TL.readTokenLog(), { repos: [SLUG], statesOf, ticket: 'DS-700' }), { repo: SLUG, ticket: 'DS-700' }).rounds.map((r) => [r.round, r.usd.toFixed(2)]), [[1, '2.37']]);
t('and no other ticket\'s logs', TL.unrecorded([], { repo: SLUG, states: [STATE], ticket: 'DS-700' }).map((r) => r.ticket), ['DS-700']);
t('phase0-report\'s token log line reads the same', out2.find((l) => l.trim().startsWith('token log,'))?.trim(), P0.tokenLogLine(filled.total));
t('a session read from its log counts its tokens and notional',TL.tokensView({ rounds: [], repo: SLUG, days: 7, now: NOW2, statesOf }).top.filter((x) => x.ticket === 'DS-700').map((x) => [x.total, x.usd.toFixed(2)]),
  [[712000, '2.37']]);
t('a session the token log holds is not read again from its log', TL.unrecorded(TL.readTokenLog(), { repo: SLUG, states: [STATE] }).map((r) => [r.ticket, r.session, r.round]).sort(),
  [['DS-700', 's-700-1', 1], ['DS-701', 's-701-1', 1], ['DS-703', 's-703-1', 1]]);
t('a log outside the window is left out', TL.unrecorded([], { repo: SLUG, states: [STATE], since: NOW2 }).length, 0);
// A preflight logged after the line was written (a resume held back), the session's own cost unchanged.
writeFileSync(join(STATE, 'logs', 'DS-676.log'), readFileSync(join(STATE, 'logs', 'DS-676.log'), 'utf8') + j({ type: 'desk_preflight', total_cost_usd: 0.2, num_turns: 2, at: new Date().toISOString() }));
t('a preflight logged after a session\'s line was written is counted, the session once', TL.tokensView({ rounds: TL.readTokenLog(), repo: SLUG, days: 7, now: Date.now() + 1000, statesOf }).top
  .filter((x) => x.ticket === 'DS-676').map((x) => [x.rounds, x.usd.toFixed(2)]), [[1, '1.70']]);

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
// The October cache with its Vercel teams under costs.md's team ids, as a real reading keys them.
const TEAM_IDS = { team_ben: 'team_KOo6OJNsSYLcB49QcY3hNJCc', team_prninja: 'team_YoeHAE4DdusnGIPLdmBGVmxh', team_voicepa: 'team_WgS8cmiltn5LhpHyiyBLNRxm' };
const october = () => {
  const o = JSON.parse(readFileSync(join(FIX, 'cache.json'), 'utf8'));
  o.vercel.teams = Object.fromEntries(Object.entries(o.vercel.teams).map(([id, team]) => [TEAM_IDS[id] ?? id, team]));
  return o;
};
writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify(october(), null, 2));
const Q = await import('../desk/bin/desk-q-model.mjs');
const bills = Q.billsJson({ now: FIXED });
t('AC7 the header reads the month\'s charge and each supplier\'s', bills.header, 'Charged $899.97 in October, 1-26 · GitHub $620.52 · AWS $175.88 · Vercel $103.57');
const charges = Q.costsJson([], {}, { now: FIXED }).charges;
t('AC7 the same figures desk-q\'s Costs screen shows for that cache (desk-q --json costs)', [bills.total, bills.suppliers.map((s) => [s.supplier, s.total])],
  [charges.total, charges.suppliers.map((s) => [s.supplier, s.total])]);
t('AC8 a supplier not read today says since when and how old its figures are', bills.stale.map((s) => s.text), ["AWS hasn't answered since 25 Oct, so 1 figure is 2 days old."]);
const noFail = JSON.parse(JSON.stringify(october(), null, 2).replace(/"failed": \{[^}]*\}/g, '"failed": null'));
t('with no failed reading recorded it says when the figure was last read, not that the supplier stopped answering',
  Q.billsJson({ now: FIXED, cache: noFail }).stale.map((s) => s.text), ['AWS was last read on 25 Oct, so 1 figure is 2 days old.']);
t('the rows are Costs\' rows, a stale one marked', bills.rows.filter((r) => ['forewatt', 'fansurge', 'shared', 'pranicuk'].includes(r.name)).map((r) => [r.name, r.total, r.note, r.stale]), [
  ['forewatt', 119.42, '◌ AWS last read 25 Oct, 2 days ago', true], ['fansurge', 55.19, 'AWS only, no repo in desk', false],
  ['pranicuk', null, "◌ can't read: billed to GitHub account pranichealinguk", false], ['shared', 19.61, 'Vercel Pro plan $17.05 · GitHub storage $2.56', false]]);
t('DS-1884 AC2 a bill nobody can read is marked unread with no amount, and a read one is not', bills.rows.filter((r) => ['forewatt', 'pranicuk'].includes(r.name)).map((r) => [r.name, r.total, r.unread ?? false]), [['forewatt', 119.42, false], ['pranicuk', null, true]]);
const noAws = october();
noAws.aws.profiles.forewatt = { at: FIXED, failed: { at: FIXED, why: 'timed out' } };
const short = Q.billsJson({ now: FIXED, cache: noAws });
t('DS-1884 AC2 a bill that failed is marked unread though the name has another supplier\'s figure', ((r) => [r.total > 0, r.unread, r.note])(short.rows.find((r) => r.name === 'forewatt')), [true, true, '◌ AWS bill not read']);
t('DS-1884 AC2 its supplier\'s sum is marked short, and one with every bill read is not', short.suppliers.filter((s) => ['aws', 'vercel'].includes(s.supplier)).map((s) => [s.supplier, s.unread ?? false]).sort(), [['aws', true], ['vercel', false]]);
const covered = october();
covered.aws.profiles.forewatt = { at: FIXED, covered: 'voicepa-admin', failed: null };
const inOther = Q.billsJson({ now: FIXED, cache: covered });
t('DS-1884 a bill counted in the profile that covers it is not unread', [inOther.rows.find((r) => r.name === 'forewatt').unread ?? false, inOther.suppliers.find((s) => s.supplier === 'aws').unread ?? false], [false, false]);
const forewattUnread = (cache) => Q.billsJson({ now: FIXED, cache }).rows.find((r) => r.name === 'forewatt').unread ?? false;
covered.aws.profiles['voicepa-admin'] = { at: FIXED, covered: 'prninja-admin', failed: null };
t('DS-1884 nor is one whose covering profile is itself covered by a third that was read', forewattUnread(covered), false);
covered.aws.profiles['prninja-admin'] = { at: FIXED, covered: 'voicepa-admin', failed: null };
t('DS-1884 AC2 profiles that only cover each other hold no bill, so it is unread', forewattUnread(covered), true);
const lastMonth = october();
lastMonth.vercel.period = { year: 2026, month: 9, from: '2026-09-01', to: '2026-09-30' };
for (const id of new Set(readFileSync(process.env.DESK_COSTS, 'utf8').match(/team_\w+/g))) lastMonth.vercel.teams[id] = { at: FIXED, lines: [], total: 0, failed: null };
const older = Q.billsJson({ now: FIXED, cache: lastMonth });
t('DS-1884 AC2 a Vercel bill last read for an earlier month is unread', [older.rows.filter((r) => ['pr-ninja', 'voicepa'].includes(r.name)).map((r) => r.unread ?? false), older.suppliers.find((s) => s.supplier === 'vercel')],
  [[true, true], { supplier: 'vercel', label: 'Vercel', total: null, unread: true }]);
lastMonth.vercel.period = { year: 2026, month: 10, from: '2026-10-01', to: '2026-10-26' };
t('DS-1884 control: read this month and charging nothing, it is not', Q.billsJson({ now: FIXED, cache: lastMonth }).rows.filter((r) => ['pr-ninja', 'voicepa'].includes(r.name)).map((r) => r.unread ?? false), [false, false]);
const newTeam = october();
delete newTeam.vercel.teams[TEAM_IDS.team_prninja];
t('DS-1884 AC2 a name whose Vercel team was never read is unread, though another team was', Q.billsJson({ now: FIXED, cache: newTeam }).rows.find((r) => r.name === 'pr-ninja').unread ?? false, true);
const never = Q.billsJson({ now: FIXED, cache: { ...noAws, aws: null } });
t('DS-1884 AC2 a supplier never read has no sum, and each name it bills is unread', [never.suppliers.find((s) => s.supplier === 'aws')?.total, ['fansurge', 'voicepa', 'desk-skills'].map((n) => never.rows.find((r) => r.name === n).unread ?? false)], [null, [true, true, false]]);
// Two names billed by one source alone: an AWS profile that forewatt's covers, and a Vercel team that charged nothing.
const { readCosts } = await import('../desk/bin/costs.mjs');
const { exists, entries, budget } = readCosts(join(FIX, 'costs.md'));
const more = { exists, budget, entries: [...entries, { supplier: 'aws', key: 'linked', name: 'linked', repo: null, credit: null }, { supplier: 'vercel', key: 'quiet', name: 'quiet', repo: null, teamId: 'team_quiet', team: 'quiet', plan: 'hobby' }] };
const lone = october();
lone.aws.profiles.linked = { profile: 'linked', name: 'linked', covered: 'forewatt', at: FIXED, failed: null };
lone.vercel.teams.team_quiet = { team: 'quiet', plan: 'hobby', owner: 'quiet', at: FIXED, total: 0, lines: [], failed: null };
for (const e of more.entries) if (e.name === 'pranicuk') e.readable = true;
lone.github.repos['pranichealinguk/pranicuk'] = { name: 'pranicuk', at: FIXED, total: 0, items: [], failed: null };
lone.github.shared.pranichealinguk = { at: FIXED, total: 0, items: [], failed: null };
const loneRows = (b) => b.rows.filter((r) => ['linked', 'quiet'].includes(r.name)).map((r) => [r.name, r.total, r.note, r.unread ?? false, r.uncharged ?? false]);
const allRead = Q.billsJson({ now: FIXED, cache: lone, costs: more });
t('DS-1884 AC2 a name whose only bill was read and gave it no figure is not unread, and says why it has none', loneRows(allRead), [['linked', null, 'AWS bill counted under forewatt', false, true], ['quiet', null, 'Nothing charged this month', false, true]]);
t('DS-1884 AC2 and with every bill read, nothing is marked unread', [allRead.rows.filter((r) => r.unread).map((r) => r.name), allRead.suppliers.filter((s) => s.unread).map((s) => s.supplier)], [[], []]);
lone.vercel.teams.team_quiet = { ...lone.vercel.teams.team_quiet, lines: undefined, failed: { at: FIXED, why: 'timed out' } };
lone.aws.profiles.forewatt = { ...lone.aws.profiles.forewatt, lines: undefined, total: undefined };
t('DS-1884 AC2 control: each is unread where its bill was not read', loneRows(Q.billsJson({ now: FIXED, cache: lone, costs: more })).map((r) => [r[0], r[3], r[4]]), [['linked', true, false], ['quiet', true, false]]);
// A name with two sources of one supplier, one of them just added and not read yet.
const twice = { exists, budget, entries: [...entries, { supplier: 'aws', key: 'fansurge-eu', name: 'fansurge', repo: null, credit: null }] };
t('DS-1884 AC2 a second profile not read yet leaves its name\'s sum unread', ((r) => [r.total, r.unread, r.note])(Q.billsJson({ now: FIXED, cache: october(), costs: twice }).rows.find((r) => r.name === 'fansurge')), [55.19, true, '◌ AWS bill not read']);
// GitHub's shared charge is a call of its own, which can fail with every repo's read.
const noShared = october();
noShared.github.shared.bigbenjoman = { failed: { at: FIXED, why: 'HTTP 502' } };
const sharedOf = (b) => { const { stale: _s, ...r } = b.rows.find((x) => x.name === 'shared'); return [r, b.suppliers.find((s) => s.supplier === 'github').unread ?? false]; };
t('DS-1884 AC2 GitHub\'s shared charge failing leaves the shared row and GitHub\'s sum unread', sharedOf(Q.billsJson({ now: FIXED, cache: noShared })), [{ name: 'shared', total: 17.05, note: '◌ GitHub shared bill not read · Vercel Pro plan $17.05', unread: true }, true]);
noShared.vercel.shared = null;
for (const team of Object.values(noShared.vercel.teams)) team.lines = team.lines.filter((l) => l.name != null);
t('DS-1884 AC2 and with nothing else shared, there is still a shared row, with no amount', sharedOf(Q.billsJson({ now: FIXED, cache: noShared })), [{ name: 'shared', total: null, note: '◌ GitHub shared bill not read', unread: true }, true]);
noShared.github.shared.bigbenjoman = { ...october().github.shared.bigbenjoman, failed: { at: FIXED, why: 'HTTP 502' } };
t('DS-1884 control: with this month\'s shared charge kept from an earlier reading it is not unread', sharedOf(Q.billsJson({ now: FIXED, cache: noShared }))[0], { name: 'shared', total: 2.56, note: 'GitHub storage $2.56' });
// A name whose GitHub bill cannot be read, on a Neon org whose use was read but holds a unit with no price.
const onNeon = (name, project, prices) => ({ supplier: 'neon', key: `org-x/${project}`, name, repo: null, orgId: 'org-x', plan: 'scale', fee: 5, prices, project });
const neonBills = (prices) => {
  const cache = october(), compute = { compute_unit_seconds: 7200 }, period = cache.github.period;
  cache.neon = { at: FIXED, period, orgs: { 'org-x': { at: FIXED, period, usage: { p1: compute, p2: compute }, cantRead: null, failed: null } } };
  return Q.billsJson({ now: FIXED, cache, costs: { exists, budget, entries: [...readCosts(join(FIX, 'costs.md')).entries, onNeon('pranicuk', 'p1', prices), onNeon('forewatt', 'p2', { compute: 0.14 })] } });
};
const neonSum = (b) => [b.suppliers.find((s) => s.supplier === 'neon'), b.rows.find((r) => r.name === 'pranicuk').unread ?? false, b.rows.find((r) => r.name === 'shared').unread ?? false];
t('DS-1884 AC2 Neon\'s sum is marked short where a name\'s use has no price, though its GitHub bill cannot be read either', neonSum(neonBills({ storage: 0.35 })), [{ supplier: 'neon', label: 'Neon', total: 5.28, unread: true }, true, false]);
t('DS-1884 control: with every unit priced Neon\'s sum is whole', neonSum(neonBills({ compute: 0.14 })), [{ supplier: 'neon', label: 'Neon', total: 5.56 }, true, false]);
t('the total says how many bills are old',[bills.total, bills.total_note], [899.97, 'includes 1 bill from 2 days ago']);
// The Bills tab folds the rows charged $0.00, `shared` aside (costs.jsx BillsTab; its fold is costs.test.jsx's AC8).
// No October project totals $0.00: yield-index's GitHub and AWS charges are $0.00 but Vercel charged it $0.48.
// With that one charge at $0.00 too, its row reads $0.00 (not "no figure"), which is the row the tab folds.
const zeroFold = (b) => b.rows.filter((r) => r.total === 0 && r.name !== 'shared').map((r) => r.name);
t('AC8 the October cache as read has no project at $0.00', zeroFold(bills), []);
const freeYield = october();
const benTeam = freeYield.vercel.teams[TEAM_IDS.team_ben];
Object.assign(benTeam.lines.find((l) => l.name === 'yield-index'), { build: 0, other: 0, charged: 0 });
benTeam.total = 17.16;
freeYield.vercel.names['yield-index'] = 0;
const freeBills = Q.billsJson({ now: FIXED, cache: freeYield });
t('AC8 a project every supplier charged $0.00 is a $0.00 row for the Bills tab to fold', zeroFold(freeBills), ['yield-index']);
t('AC8 the other rows are unchanged', freeBills.rows.filter((r) => r.name !== 'yield-index').map((r) => [r.name, r.total]),
  bills.rows.filter((r) => r.name !== 'yield-index').map((r) => [r.name, r.total]));
t('with no cost sources the Bills tab says how to add them', Q.billsJson({ now: FIXED, costs: { exists: false, entries: [] } }), { state: 'none', text: Q.NO_COST_SOURCES });

// ---- Try again's reading: one supplier, the last good figures kept where it fails, and the time it tried
const CC = await import('../desk/bin/cost-cache.mjs');
const RETRY = join(T, 'retry');
mkdirSync(RETRY, { recursive: true });
writeFileSync(join(RETRY, 'cache.json'), JSON.stringify(october()));
const NEXT_DAY = FIXED + 86400e3;
const others = [];
const tried = await CC.refresh({ dir: RETRY, costs: readCosts(join(FIX, 'costs.md')), now: NEXT_DAY, force: true, only: 'vercel',
  vercel: async () => { throw new Error('HTTP 503'); }, gh: async () => { others.push('github'); throw new Error('no'); }, aws: async () => { others.push('aws'); throw new Error('no'); } });
t('AC7 refresh --supplier reads that supplier only, and says it did not answer', [tried, others], [{ vercel: "didn't answer: HTTP 503" }, []]);
// The cache as that failed reading left it: each team's last good lines, and the failure's time.
const after = Q.billsJson({ now: NEXT_DAY, cache: JSON.parse(readFileSync(join(RETRY, 'cache.json'), 'utf8')) });
t('AC7 Vercel not answering keeps its last good figures', after.suppliers.find((s) => s.supplier === 'vercel').total, 103.57);
t('AC7 and its stale alert carries the time of the attempt', after.stale.filter((s) => s.supplier === 'vercel').map((s) => [s.text, s.tried_at]),
  [[after.stale.find((s) => s.supplier === 'vercel')?.text, new Date(NEXT_DAY).toISOString()]]);
t('AC7 which says Vercel hasn\'t answered', /^Vercel hasn't answered since/.test(after.stale.find((s) => s.supplier === 'vercel')?.text ?? ''), true);
t('a supplier whose last reading failed carries that reading\'s time', bills.stale.map((s) => typeof s.tried_at === 'string' && Date.parse(s.tried_at) <= FIXED), [true]);
t('AC7 with no failed reading recorded there is no attempt time', Q.billsJson({ now: FIXED, cache: noFail }).stale.map((s) => s.tried_at), [null]);

// ---- the Model split: each day's tokens by model group, on the fixed clock: within an hour of a real
// midnight, rounds dated back from now are the day before's
const mixed = [{ at: new Date(FIXED - 3600e3).toISOString(), model: 'claude-opus-5-5', tokens: { cache_read: 10, cache_write: 0, input: 0, output: 0 } },
  { at: new Date(FIXED - 3000e3).toISOString(), model: 'claude-sonnet-5-5', tokens: { cache_read: 5, cache_write: 1, input: 1, output: 1 } },
  { at: new Date(FIXED - 2000e3).toISOString(), model: null, tokens: { cache_read: 2, cache_write: 0, input: 0, output: 0 } },
  { at: new Date(FIXED - 1000e3).toISOString(), model: 'claude-opus-5-5', tokens: null }].map((r) => ({ repo: SLUG, ticket: 'M-1', session: r.at, ...r }));
const today = TL.tokensView({ rounds: mixed, repo: SLUG, days: 7, now: FIXED }).by_day.at(-1);
t('AC2 a day\'s tokens by model group, a round with no model as other and an unknown one left out', today.models, { opus: 10, sonnet: 8, other: 2 });
t('AC2 the models add up to the day\'s total', Object.values(today.models).reduce((n, v) => n + v, 0), today.total);
const split = { at: new Date(FIXED - 500e3).toISOString(), repo: SLUG, ticket: 'M-2', session: 's-split', model: 'claude-opus-5-5',
  tokens: { cache_read: 6, cache_write: 0, input: 2, output: 2 }, models: { 'claude-opus-5-5': 7, 'claude-haiku-5-5': 3 } };
t('AC2 a round that ran several models splits by each one\'s tokens', TL.tokensView({ rounds: [split], repo: SLUG, days: 7, now: FIXED }).by_day.at(-1).models, { opus: 7, haiku: 3 });
const result = JSON.stringify({ type: 'result', total_cost_usd: 1, duration_ms: 5, usage: {}, modelUsage: {
  'claude-opus-5-5': { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 0 },
  'claude-haiku-5-5': { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 2 } } });
const line = TL.roundLine({ text: `${result}\n`, repo: SLUG, ticket: 'M-3', session: 's-3' });
t('AC2 a round\'s line records each model\'s tokens, adding to its total', [line?.models, TL.tokenSum(line?.tokens)], [{ 'claude-opus-5-5': 6, 'claude-haiku-5-5': 4 }, 10]);

// ---- Budgets: each repo's batch budget and its current batch's spend, as the pass weighs them
const { budgetRows } = await import('../desk/bin/desk-ui.mjs');
const batch = (slug, name, b, { live = false, last = 0, costs = [], budget } = {}) => ({ slug, name, batch: b, live, last, q: { ...(budget == null ? {} : { budget_usd: budget }), tickets: Object.fromEntries(costs.map((c, i) => [`K-${i}`, { cost: c }])) } });
const raws = { 'acme__desk-skills': '400', 'acme__studia-web': 'none', 'acme__bad': 'lots' };
const budgets = budgetRows([
  batch('acme__desk-skills', 'desk-skills', 'old', { last: 9, costs: [999] }),
  batch('acme__desk-skills', 'desk-skills', 'DS-691', { live: true, last: 5, costs: [200, 44] }),
  batch('acme__studia-web', 'studia-web', 'W-1', { live: true, costs: [10] }),
  batch('acme__ai', 'ai-agents', 'A-1', { live: true, costs: [210], budget: 250 }),
  batch('acme__bad', 'bad', 'B-1', { costs: [1] }),
], (slug) => raws[slug] ?? null);
t('AC4 the live batch: $244 of a $400 batch budget is 61%', budgets[0], { slug: 'acme__desk-skills', name: 'desk-skills', batch: 'DS-691', budget_usd: 400, spent_usd: 244, used: 61 });
t('AC5 a repo with no budget set has none', budgets[1], { slug: 'acme__studia-web', name: 'studia-web', budget_usd: null });
t('the queue\'s own budget_usd stands over the config row, as the pass reads it', [budgets[2].budget_usd, budgets[2].used], [250, 84]);
t('a budget that does not read says why', budgets[3].error.includes('"lots"'), true);
const standing = budgetRows([batch('acme__desk-skills', 'desk-skills', null, { live: true, last: 9, costs: [100, 20], budget: 200 })], () => null);
t('a repo running its standing batch counts that batch\'s spend and budget', standing[0], { slug: 'acme__desk-skills', name: 'desk-skills', batch: null, budget_usd: 200, spent_usd: 120, used: 60 });
const E = await import('../desk/bin/desk-env.mjs');
process.env.AUTOPILOT_BATCH_BUDGET_USD = '300';
t('the budget with no queue\'s own is the pass\'s: $AUTOPILOT_BATCH_BUDGET_USD first', [E.batchBudgetRaw('acme__nowhere'), E.batchBudgetOf({}, () => E.batchBudgetRaw('acme__nowhere'))], ['300', { raw: '300', label: E.BATCH_BUDGET_LABEL }]);
delete process.env.AUTOPILOT_BATCH_BUDGET_USD;

// ---- the desk-ui routes
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
// The commands the routes run, stubbed: each records its argv and prints what the real one would.
const STUB = join(T, 'bin');
mkdirSync(STUB, { recursive: true });
const ARGV = join(T, 'argv.jsonl');
const stub = (name, out) => writeFileSync(join(STUB, name), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(ARGV)}, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + '\\n');\nconsole.log(${JSON.stringify(JSON.stringify(out))});\n`);
stub('cost-cache.mjs', { vercel: 'read' });
stub('cache-report.mjs', { days: 7, by_day: [], callers: [{ caller: 'worker', tokens: {}, total: 10, hit: 0.9, share: 100 }], total: 10 });
process.env.DESK_UI_TEST_BIN = STUB;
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
t('a top ticket no batch holds has no ticket page to open', c7.tokens.top.map((x) => [x.ticket, x.open]), [['DS-606', false]]);
const cost = await get(`/api/repos/${SLUG}/tickets/DS-606/cost`);
t('GET …/<KEY>/cost gives its rounds and total', [cost.status, cost.body.key, cost.body.rounds.map((r) => r.round), cost.body.total.usd], [200, 'DS-606', [1, 2], 2]);
t('a key that is not one is refused', (await get(`/api/repos/${SLUG}/tickets/DS..1/cost`)).status, 400);
t('GET /api/costs carries each repo\'s budget row', Array.isArray(c7.budgets), true);
const post = async (path, body, headers = signed) => { const r = await call('POST', path, { headers: { ...headers, Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: (() => { try { return JSON.parse(r.text); } catch { return null; } })() }; };
const argv = () => { try { return readFileSync(ARGV, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
t('Try again needs the window signed in', (await post('/api/costs/refresh', { supplier: 'vercel' }, {})).status, 401);
t('Try again takes only a supplier desk reads', [(await post('/api/costs/refresh', { supplier: 'stripe' })).status, (await post('/api/costs/refresh', { supplier: 'vercel', force: true })).status, argv().length], [400, 400, 0]);
const again = await post('/api/costs/refresh', { supplier: 'vercel' });
t('AC6 Try again runs cost-cache refresh for that supplier, forced, and answers when it ended', [again.status, again.body.result, again.body.at, argv().at(-1)],
  [200, 'read', new Date(FIXED).toISOString(), ['cost-cache.mjs', 'refresh', '--supplier', 'vercel', '--force']]);
await post('/api/costs/refresh', { supplier: 'aws' });
t('AWS is not forced: each Cost Explorer request is billed', argv().at(-1), ['cost-cache.mjs', 'refresh', '--supplier', 'aws']);
const audited = readFileSync(join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a.route === '/api/costs/refresh');
t('each Try again is in the audit log', audited.map((a) => a.argv.slice(2, 4)), [['--supplier', 'vercel'], ['--supplier', 'aws']]);
const cl = await get('/api/costs/callers?days=7');
t('GET /api/costs/callers runs cache-report --json for the window', [cl.status, cl.body.callers[0].caller, argv().at(-1)], [200, 'worker', ['cache-report.mjs', '--json', '--days', '7']]);
await get('/api/costs/callers?days=7');
t('and reads it once for a while, not on every open', argv().filter((a) => a[0] === 'cache-report.mjs').length, 1);
t('a callers window that is not 7 or 14 days is refused', (await get('/api/costs/callers?days=3')).status, 400);
server.close();

// ---- spawn-worker.sh's exit wrapper, run as it is written there with a stub in claude's place: it
// records the round when the worker exits, and when a stop signals its group
const sw = readFileSync(join(HERE, '..', 'desk', 'bin', 'spawn-worker.sh'), 'utf8');
// The wrapper is EXIT_WRAP, which both the Claude and the Codex worker run under.
const from = sw.indexOf("EXIT_WRAP='") + "EXIT_WRAP='".length;
const script = sw.slice(from, sw.indexOf("exit \"$rc\"'\n", from) + 'exit "$rc"'.length);
const { spawn } = await import('node:child_process');
const W = join(T, 'wrap');
mkdirSync(join(W, 'logs'), { recursive: true });
const wrapEnv = (key) => ({ ...process.env, DESK_REPO_OVERRIDE: 'bigbenjoman/desk-skills', DESK_TOKEN_LOG_MJS: join(HERE, '..', 'desk', 'bin', 'token-log.mjs'),
  DESK_TOKEN_STATE: STATE, DESK_EXIT_KEY: key, DESK_EXIT_SID: `s-${key}`, DESK_WORKER_LOG: join(W, 'logs', `${key}.log`),
  DESK_STOP_MJS: join(HERE, '..', 'desk', 'bin', 'worker-stop.mjs'), DESK_EXIT_FILE: join(W, `${key}.exit.json`), DESK_EXITS_DIR: join(W, 'exits') });
const runWrapper = (key, cmd, stop = false, env = {}) => new Promise((done) => {
  writeFileSync(join(W, 'logs', `${key}.log`), roundLog({ session: `s-${key}`, result: R2 }));
  const p = spawn('bash', ['-c', script, 'desk-worker', ...cmd], { env: { ...wrapEnv(key), ...env }, detached: true, stdio: 'ignore' });
  if (stop) setTimeout(() => process.kill(-p.pid, 'SIGTERM'), 500);
  p.on('exit', (code) => done(code));
});
const recorded = (key) => TL.readTokenLog().find((r) => r.ticket === key && r.session === `s-${key}`);
const exited = await runWrapper('W-1', ['sh', '-c', 'exit 3']);
t('the wrapper records the round as the worker exits, then the exit record, keeping its code',
  [exited, recorded('W-1')?.usd, readFileSync(join(W, 'W-1.exit.json'), 'utf8').includes('"code":3')], [3, 3.08, true]);
const stopped = await runWrapper('W-2', ['sleep', '30'], true);
t('a stop that signals the wrapper\'s group still records the round', [stopped, recorded('W-2')?.usd], [143, 3.08]);
// install.sh keeps the newest three releases, so a worker can outlive the one it started from.
const pruned = await runWrapper('W-3', ['sh', '-c', 'exit 0'], false,
  { DESK_TOKEN_LOG_MJS: join(T, 'pruned-release', 'token-log.mjs'), DESK_TOKEN_LOG_LIVE: join(HERE, '..', 'desk', 'bin', 'token-log.mjs') });
t('a worker whose release was removed while it ran records its round with the live release\'s', [pruned, recorded('W-3')?.usd], [0, 3.08]);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
