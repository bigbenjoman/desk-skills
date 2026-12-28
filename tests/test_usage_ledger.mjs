// suite: usage ledger (each ended worker session's line in costs/usage.jsonl, the PR roll-up, and the reconciliation across the ledger, the worker log and the use cache)
// layer: L2
// covers: desk/bin/usage-ledger.mjs desk/bin/subscription-use.mjs desk/bin/phase0-report.mjs desk/bin/log-tool-calls.mjs desk/bin/log-fingerprints.mjs
// recordSessions in process against fixture batches: worker logs (a moved-aside round, a gzipped one, a
// running one, one resumed in the same log), start records, and a month of fixture transcripts under a
// login's projects folder, each batch with its own ledger file. Scratch state only.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { scratch } from './scratch.mjs';

const T = scratch('desk-usageledger-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k) || k === 'CLAUDE_CODE_SESSION_ID') delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const U = await import('../desk/bin/usage-ledger.mjs');
const { ticketOfItems } = await import('../desk/bin/decider.mjs');
const { ledgerPaths } = await import('../desk/bin/ticket-ledger.mjs');
const { readUse } = await import('../desk/bin/subscription-use.mjs');
const { spawnLine: phase0SpawnLine } = await import('../desk/bin/phase0-report.mjs');
const { NO_RESULT_WHY } = await import('../desk/bin/worker-cost.mjs');
const { readLogFile } = await import('../desk/bin/harvest.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const write = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const jsonl = (events) => events.map((e) => `${JSON.stringify(e)}\n`).join('');
const at = (d, hm) => `2026-11-${d}T${hm}:00.000Z`;
const setTime = (f, iso) => utimesSync(f, new Date(iso), new Date(iso));
const OPUS = 'claude-opus-5-5';

// A worker log's events: its start, init, a rate-limit reading, what it says or calls, and its result.
const spawnEv = (session, iso, stage = '0', effort = 'high') => ({ type: 'desk_spawn', session, stage, model: 'default', effort, at: iso });
const initEv = (session) => ({ type: 'system', subtype: 'init', session_id: session, model: OPUS });
const rateEv = (five, seven) => ({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: five, resetsAt: 1795000000 }, seven_day: { utilization: seven, resetsAt: 1795500000 } } } });
const say = (id, text) => ({ type: 'assistant', message: { id, model: OPUS, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } } });
const call = (id, tool) => ({ type: 'assistant', message: { id, model: OPUS, content: [tool], usage: { input_tokens: 1, output_tokens: 1 } } });
const finderCall = { type: 'tool_use', id: 'tu1', name: 'Task', input: { subagent_type: 'lena-code-reviewer', prompt: 'review' } };
const codexCall = { type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'node ~/.claude/desk/bin/desk-codex.mjs finder --pr 42' } };
const codexDone = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'no findings' }] } };
const resultEv = (session, { input = 100, output = 200, read = 3000, write: w = 700 } = {}) => ({ type: 'result', subtype: 'success', session_id: session, total_cost_usd: 1, duration_ms: 1000,
  modelUsage: { [OPUS]: { inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: w } } });

// A batch: its queue, its state folder and its own ledger file (the use cache's folder).
let n = 0;
const batch = (tickets, slug = 'q') => {
  const dir = join(T, `b${++n}`);
  const queue = join(dir, slug, 'queue.json');
  write(queue, JSON.stringify({ version: 1, tickets }));
  return { queue, state: join(dir, 'state'), ledger: dirname(queue), usage: join(dir, 'costs', 'usage.jsonl') };
};
const log = (b, name, events, iso, gz = false) => {
  const f = join(b.state, 'logs', name);
  write(f, gz ? gzipSync(jsonl(events)) : jsonl(events));
  setTime(f, iso);
  return f;
};
// A start record as spawn-worker.sh appends it (phase0-report.mjs spawnLine), less what the ledger never reads.
const record = (b, key, fields) => {
  const f = join(b.state, 'workers', `${key}.runs.jsonl`);
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${JSON.stringify({ ticket: key, model: 'default', effort: 'high', ...fields })}\n`);
};
const login = () => ({ name: 'work', account: 'worker@example.com' });
const codexReads = () => [{ login: { name: 'codex-a' }, reading: { five_hour: { used: 12 }, seven_day: { used: 40 }, at: 1 } },
  { login: { name: 'codex-b' }, reading: { five_hour: { used: 3 }, seven_day: { used: 9 }, at: 1 } }];
const goReads = () => [{ login: { name: 'go-1' }, reading: { five_hour: { used: 50 }, seven_day: { used: 70 }, monthly: { used: 90 }, at: 2 } },
  { login: { name: 'go-2' }, reading: { five_hour: { used: 5 }, seven_day: { used: 20 }, monthly: { used: 61 }, at: 2 } }];
const readers = { codex: codexReads, go: goReads };
const recordAll = (b, o = {}) => U.recordSessions(b.state, { queue: b.queue, path: b.usage, loginFor: login, readers, experts: ['energy-trader'], ...o });
const lines = (b) => U.readLines(U.readUsageLog(b.usage));
const usageEvents = (b) => U.readUsageLog(b.usage).length;

// ---- AC1, AC2: one line per ended session, with what it ran on ----------------------------------
const b1 = batch({
  'DS-1': { key: 'DS-1', lane: 'A', state: 'done', result: { pr: 42 } },
  'DS-2': { key: 'DS-2', lane: 'A', state: 'running' },
});
log(b1, 'DS-1.log.round1.gz', [spawnEv('s-a', at('10', '08:00')), initEv('s-a'), rateEv(0.1, 0.4), say('m1', 'AUTOPILOT_STAGE: 2/9 plan'), call('m2', finderCall),
  say('m3', 'AUTOPILOT_STAGE: 4/9 verify'), rateEv(0.2, 0.42), resultEv('s-a')], at('10', '09:00'), true);
log(b1, 'DS-1.log', [spawnEv('s-b', at('10', '10:00'), '5'), initEv('s-b'), say('m4', 'AUTOPILOT_STAGE: 9/9 done'), say('m5', 'AUTOPILOT_DONE: shipped'), resultEv('s-b', { input: 10 })], at('10', '11:00'));
// DS-2's earlier round ended; its current one is still running and gets no line yet.
log(b1, 'DS-2.log.round1', [spawnEv('s-c', at('10', '08:00')), initEv('s-c'), say('m6', 'AUTOPILOT_PARK: which way?'), resultEv('s-c')], at('10', '08:30'));
log(b1, 'DS-2.log', [spawnEv('s-d', at('10', '09:00'), 'resume'), initEv('s-d'), say('m7', 'working')], at('10', '09:30'));
record(b1, 'DS-1', { at: at('10', '08:00'), session: 's-a', stage: '0', effort: 'high' });
record(b1, 'DS-1', { at: at('10', '10:00'), session: 's-b', stage: '5', effort: 'medium' });
record(b1, 'DS-2', { at: at('10', '08:00'), session: 's-c', stage: '0' });
t('the writer reports nothing when it writes', j(await recordAll(b1)), '[]');
const l1 = lines(b1);
t('AC1: one line per ended session, by repo, ticket and session; a running session has none yet', j(l1.map((l) => [l.repo, l.ticket, l.session])), j([['q', 'DS-1', 's-a'], ['q', 'DS-1', 's-b'], ['q', 'DS-2', 's-c']]));
const a = l1[0];
t('AC2: the line names its batch, caller, start kind, start stage and the stage it reached', j([a.batch, a.caller, a.start, a.start_stage, a.stage]), j([null, 'worker', 'fresh', '0', '4/9']));
// The token log's line (PR #1697 token-log.mjs roundLine): { v, at, repo, batch, ticket, session, round,
// caller, model, tokens, models?, usd, preflight_usd, ms }, a standing batch null, read only with an `at`.
const TOKEN_LOG_KEYS = ['v', 'at', 'repo', 'batch', 'ticket', 'session', 'round', 'caller', 'model', 'tokens', 'usd', 'preflight_usd', 'ms'];
t('the line is a superset of the token log\'s, with a readable `at`', j([TOKEN_LOG_KEYS.filter((k) => !(k in a)), Number.isFinite(Date.parse(a.at))]), j([[], true]));
t('its round, cost, time and tokens by model as the token log reads them', j([a.round, l1[1].round, a.usd, a.ms, a.preflight_usd, a.models]), j([1, 2, 1, 1000, 0, { [OPUS]: 4000 }]));
t('AC2: the finder agents it ran, the model and effort that ran, and its login and account', j([a.finders, a.model, a.effort, a.login, a.account]), j([['lena-code-reviewer'], OPUS, 'high', 'work', 'worker@example.com']));
t('AC2: its tokens by type, fresh input apart from the cache', j(a.tokens), j({ input: 100, output: 200, cache_read: 3000, cache_write: 700 }));
t('DS-1446 each model\'s tokens by type, which the quota figures weigh', j(a.model_tokens), j({ [OPUS]: { input: 100, output: 200, cache_read: 3000, cache_write: 700 } }));
t('AC2: the usage windows at its start and its end', j([a.windows.start.five_hour.utilization, a.windows.start.seven_day.utilization, a.windows.end.five_hour.utilization, a.windows.end.seven_day.utilization]), j([0.1, 0.4, 0.2, 0.42]));
t('AC2: a session with no finders and no reading says so as null', j([l1[1].finders, l1[1].windows.start, l1[1].effort, l1[1].start_stage]), j([null, null, 'medium', '5']));
// DS-1830 AC1: s-a (08:00-09:00) overlaps DS-2's s-c (08:00-08:30) on the same login, written in the same call.
t('DS-1830 AC1: the line carries each window\'s points and the other runs live on its login', j([a.spent, l1[1].spent, l1[2].spent.others]),
  j([{ five_hour: 10, seven_day: 2, others: 1 }, { five_hour: null, seven_day: null, others: 0 }, 1]));
t('DS-1830 AC1: a run of another login is not live on this one', U.othersLive(a, [...l1.slice(1), { ...l1[2], run: 'x', login: 'other', account: 'other@example.com' }]), 1);
t('DS-1830 AC1: a Codex run on the same login spends another subscription, so is not live on this one, nor has others itself',
  j([U.othersLive(a, [...l1.slice(1, 2), { ...l1[2], runner: 'codex' }]), U.othersLive({ ...a, runner: 'codex' }, l1)]), j([0, 0]));
// A login-only line overlapping `a`, and an earlier line naming that login's account.
const loginOnly = { ...l1[2], run: 'y', login: 'second', account: null };
const named = { ...loginOnly, run: 'z', started_at: at('01', '00:00'), ended_at: at('01', '01:00'), account: a.account };
t('DS-1830 AC1: a line naming only its login is on the account another line names for that login',
  j([U.othersLive(a, [loginOnly, named]), U.othersLive(a, [loginOnly])]), j([1, 0]));
const matched = [{ fix: { kind: 'rereview' }, start: { at: at('12', '11:00') }, carried: [] }, { fix: { kind: 'checks' }, start: { at: at('11', '11:00') }, carried: [{ at: at('11', '12:00') }] }];
t('DS-1830 AC2: a launch kind from the start kind, and for a task the try it ran or carried on', j([U.launchOf('fresh', matched, at('12', '11:00')), U.launchOf('resume', matched, at('12', '11:00')),
  U.launchOf('task', matched, at('12', '11:00')), U.launchOf('task', matched, at('11', '11:00')), U.launchOf('task', matched, at('11', '12:00')), U.launchOf('task', matched, at('13', '11:00'))]),
  j(['fresh', 'resume', 'review', 'fix', 'fix', 'task']));
const { ticketTries } = await import('../desk/bin/rework.mjs');
const taskStart = { at: at('12', '11:00'), stage: 'task', first: true, opened: { at: at('12', '11:00'), stage: 'task' } };
t('DS-1830 AC2: a review try withdrawn before the task start ran none of it', U.launchOf('task', ticketTries([taskStart], { fix_tries: [{ kind: 'rereview', at: at('12', '10:00'), withdrawn: at('12', '10:30') }] }), taskStart.at), 'task');
t('DS-1830 AC2: the line names its launch kind', j([a.launch, l1[1].launch]), j(['fresh', 'fresh']));
// DS-1448: windowEvents also keeps an event of other windows alone (the overage window); it is no
// 5-hour or 7-day reading, so it never stands as a run's start or end window.
const overageEv = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day_overage_included: { utilization: 0.5, resetsAt: 1795500000 } } } };
const ends = U.runFacts(jsonl([overageEv, rateEv(0.1, 0.4), rateEv(0.2, 0.42), overageEv])).windows;
t('DS-1448: an event of other windows alone is not a run\'s start or end reading', j([ends.start?.five_hour?.utilization, ends.end?.seven_day?.utilization]), j([0.1, 0.42]));
t('the lines are kept in the ledger file beside the use cache, not in the ticket ledger', j([existsSync(b1.usage), existsSync(ledgerPaths(b1.ledger).events)]), j([true, false]));

// ---- AC7: the writer run again adds nothing --------------------------------------------------------
const before = usageEvents(b1);
await recordAll(b1);
await recordAll(b1);
t('AC7: run again over the same logs, no second line is added', `${before} ${usageEvents(b1)}`, '3 3');
// The running session ends: the next run writes its line, and only that one.
log(b1, 'DS-2.log', [spawnEv('s-d', at('10', '09:00'), 'resume'), initEv('s-d'), say('m7', 'working'), resultEv('s-d')], at('10', '10:30'));
const q1 = JSON.parse(readFileSync(b1.queue, 'utf8'));
q1.tickets['DS-2'].state = 'parked';
write(b1.queue, JSON.stringify(q1));
await recordAll(b1);
t('AC1: once a session ends its line is written, the others not again', `${usageEvents(b1)} ${lines(b1).find((l) => l.session === 's-d')?.start}`, '4 resume');

// A session stopped at the usage limit waits to resume in the same log: its line is written at the stop,
// and once the resumed session ends again the line is read again, one line still, with all of its usage.
{
  const b = batch({ 'DS-9': { key: 'DS-9', lane: 'A', state: 'triaged', resume: 'usage' } });
  const first = [spawnEv('s-r', at('13', '08:00')), initEv('s-r'), say('r1', 'AUTOPILOT_STAGE: 3/9 build'), resultEv('s-r', { input: 100 })];
  log(b, 'DS-9.log', first, at('13', '09:00'));
  await recordAll(b);
  t('AC1: a session stopped to resume later has its line at the stop', j(lines(b).map((l) => [l.run, l.tokens.input, l.stopped_mid])), j([['s-r@2026-11-13T08:00:00.000Z', 100, true]]));
  log(b, 'DS-9.log', [...first, spawnEv('s-r', at('13', '14:00'), 'resume'), initEv('s-r'), say('r2', 'AUTOPILOT_DONE: shipped'), resultEv('s-r', { input: 400 })], at('13', '15:00'));
  const q = JSON.parse(readFileSync(b.queue, 'utf8'));
  Object.assign(q.tickets['DS-9'], { state: 'done', resume: null });
  write(b.queue, JSON.stringify(q));
  await recordAll(b);
  await recordAll(b);
  t('AC1: resumed in the same log and ended again, its one line is read again, then not again', j([lines(b).map((l) => [l.tokens.input, l.stopped_mid]), usageEvents(b)]), j([[[400, false]], 2]));
  const r = U.reconcile({ lines: lines(b), logs: U.logsByRun(b.state, b.queue) });
  t('AC9: the resumed session\'s line matches its worker log', r.ok, true);
}

// ---- a line whose dollars were read wrong is written again --------------------------------------------
{
  const b = batch({ 'DS-3': { key: 'DS-3', lane: 'A', state: 'done' } });
  log(b, 'DS-3.log', [spawnEv('s-z', at('10', '08:00')), { type: 'result', subtype: 'codex_failed', is_error: true }], at('10', '08:30'));
  await recordAll(b);
  // The line as it was written while a result event naming no cost read as 0.
  writeFileSync(b.usage, jsonl(U.readUsageLog(b.usage).map((l) => ({ ...l, id: 'before', usd: 0 }))));
  await recordAll(b);
  await recordAll(b);
  t('DS-1622: a run\'s line is written again, once, where its log now gives another cost', j(U.readUsageLog(b.usage).map((l) => l.usd)), j([0, null]));
}

// ---- a Codex run's line comes from its usage event, whichever way it ended ---------------------------------
{
  const b = batch({ 'DS-6': { key: 'DS-6', lane: 'A', state: 'done' } });
  const used = (input) => ({ type: 'desk_codex_usage', model: 'gpt-6.1-sol', tokens: { input, output: 5, cache_read: 20, cache_write: 0 }, usd: 0.5, why: null });
  log(b, 'DS-6.log.round1', [spawnEv('x-1', at('10', '08:00')), used(100), { type: 'result', subtype: 'codex_failed', is_error: true }], at('10', '08:30'));
  log(b, 'DS-6.log.round2', [spawnEv('x-2', at('10', '09:00')), used(300), say('x2', 'AUTOPILOT_PARK: codex patch')], at('10', '09:30'));
  // Killed before it could say what it used.
  log(b, 'DS-6.log', [spawnEv('x-3', at('10', '10:00')), { type: 'system', subtype: 'codex_progress' }], at('10', '10:30'));
  for (const [s, hm] of [['x-1', '08:00'], ['x-2', '09:00'], ['x-3', '10:00']]) record(b, 'DS-6', { at: at('10', hm), session: s, stage: '0', runner: 'codex', subscription: 'codex-a' });
  await recordAll(b);
  t('DS-1912 AC6: each Codex run\'s line holds its own tokens and dollars, and one that left none is unknown', j(lines(b).map((l) => [l.session, l.model, l.tokens?.input ?? null, l.usd, l.why])),
    j([['x-1', 'gpt-6.1-sol', 100, 0.5, null], ['x-2', 'gpt-6.1-sol', 300, 0.5, null], ['x-3', null, null, null, NO_RESULT_WHY]]));
  t('DS-1912: and each matches its worker log', U.reconcile({ lines: lines(b), logs: U.logsByRun(b.state, b.queue) }).ok, true);
}

// ---- a start refused after the run ended leaves its preflight in that run's log -------------------------
{
  const b = batch({ 'DS-3': { key: 'DS-3', lane: 'A', state: 'triaged' } });
  const pre = (iso) => ({ type: 'desk_preflight', total_cost_usd: 0.25, num_turns: 1, at: iso });
  const ran = [pre(at('10', '07:59')), spawnEv('s-p', at('10', '08:00')), initEv('s-p'), say('p1', 'AUTOPILOT_PARK: which way?'), resultEv('s-p')];
  log(b, 'DS-3.log', ran, at('10', '08:30'));
  await recordAll(b);
  log(b, 'DS-3.log', [...ran, pre(at('11', '08:00'))], at('11', '08:00'));
  await recordAll(b);
  await recordAll(b);
  // Moved aside as the next start's round, once another was refused.
  rmSync(join(b.state, 'logs', 'DS-3.log'));
  log(b, 'DS-3.log.round1.gz', [...ran, pre(at('11', '08:00')), pre(at('11', '09:00'))], at('11', '09:00'), true);
  await recordAll(b);
  t('DS-1622: each later preflight writes the run\'s line again, once, when it ended unchanged', j(U.readUsageLog(b.usage).map((l) => [l.run, l.preflight_usd, l.ended_at])),
    j([0.25, 0.5, 0.75].map((usd) => [`s-p@${at('10', '08:00')}`, usd, at('10', '08:30')])));
  t('DS-1622: the ticket\'s cost holds them all', U.ticketRunCost(U.readUsageLog(b.usage)).cost, 1.75);
}

// ---- AC3, AC4: a ticket on lever arms, an escalation, a model fallback, Stage 7, stopping mid-stage ----
const arms = { set: ['worker-model'], arms: { 'worker-model': 'on' }, values: { 'worker-model': 'sonnet' } };
const b2 = batch({ 'DS-3': { key: 'DS-3', lane: 'A', state: 'done', levers: arms } });
// s-2 is a Stage 7 session on §3b's text model; s-5 one with no text model set, so on the drawn model.
const runs = [['s-1', '0', { model: 'sonnet' }], ['s-2', '7', { model: 'opus', text_step: true }], ['s-3', 'task', { escalate: 'fable' }], ['s-4', '0', { model_fallback: 'sonnet', model_fallback_why: 'the CLI rejected it' }], ['s-5', '7', { model: 'sonnet', text_step: false }]];
runs.forEach(([s, stage, extra], i) => {
  const hh = String(8 + i).padStart(2, '0');
  // s-1 says done; s-2 parks; s-3 and s-4 end part way through a stage (a handoff, a kill).
  const end = i === 0 ? [say(`d${i}`, 'AUTOPILOT_DONE: ok')] : i === 1 ? [say(`d${i}`, 'AUTOPILOT_PARK: ask')] : [];
  log(b2, `DS-3.log.round${i + 1}`, [spawnEv(s, at('11', `${hh}:00`), stage), initEv(s), say(`x${i}`, 'AUTOPILOT_STAGE: 3/9 build'), ...end, ...(i === 3 ? [] : [resultEv(s)])], at('11', `${hh}:30`));
  record(b2, 'DS-3', { at: at('11', `${hh}:00`), session: s, stage, ...extra });
});
await recordAll(b2);
const by = Object.fromEntries(lines(b2).map((l) => [l.session, l]));
t('AC3: a start on its drawn arm records it applied', j([by['s-1']?.arms, by['s-1']?.arm_applied, by['s-1']?.arm_why]), j([{ 'worker-model': 'on' }, true, null]));
t('AC3: a Stage 7 start runs on the text model, not the arm', j([by['s-2']?.arm_applied, by['s-2']?.arm_why]), j([false, 'stage7-text-model']));
t('AC3: a Stage 7 start with no text model set ran on the arm', j([by['s-5']?.arm_applied, by['s-5']?.arm_why]), j([true, null]));
t('AC3: an escalation step runs on its own model, not the arm', j([by['s-3']?.arm_applied, by['s-3']?.arm_why]), j([false, 'escalation']));
t('DS-1634 a rebuild or clean try starts on the ticket\'s own model, so it ran on the arm', j(['rebuild', 'clean'].map((escalate) => U.armOf({ levers: arms }, { stage: 'task', model: 'sonnet', escalate }).applied)), j([true, true]));
t('DS-1634 a Stage 7 start on the text model is not the arm\'s, though both name sonnet; on a ticket worker-model drew nothing for, its arms stand',
  j([arms, { arms: { 'text-model': 'sonnet' }, values: { 'worker-model': 'config' } }].map((levers) => U.armOf({ levers }, { stage: '7', model: 'sonnet', text_step: true }).why)), j(['stage7-text-model', null]));
t('AC3: a model fallback ran the row\'s model, not the arm', j([by['s-4']?.arm_applied, by['s-4']?.arm_why]), j([false, 'model-fallback']));
t('AC3: a ticket on no arm records none', j(U.armOf({ levers: { set: [] } }, null)), j({ arms: null, applied: null, why: null }));
t('AC4: an escalation sets the escalated flag and names its step', j([by['s-3']?.escalated, by['s-3']?.escalation, by['s-1']?.escalated]), j([true, 'fable', false]));
t('AC4: a session that said neither done nor parked stopped mid-stage', j(['s-1', 's-2', 's-3', 's-4', 's-5'].map((s) => by[s]?.stopped_mid)), j([false, false, true, true, true]));
t('AC4: a session killed with no result event has null tokens and why, never 0', j([by['s-4']?.tokens, by['s-4']?.why]), j([null, NO_RESULT_WHY]));
t('AC4: a start record carries the escalation step spawn-worker.sh passes', JSON.parse(phase0SpawnLine({ ticket: 'DS-3', session: 's', escalate: 'fable', installed: null, levers: { on: [], unknown: [] }, claude: null, fingerprints: { fp: null, missing: [] } })).escalate, 'fable');

// A cloud session leaves no log here and gets no line: no lever reaches it, and its capture is DS-1445's.
{
  const b = batch({ 'DS-8': { key: 'DS-8', lane: 'A', state: 'done', levers: arms, cloud: { session: 'cse_1' } } });
  await recordAll(b);
  t('AC3: a cloud session gets no line here', lines(b).length, 0);
}

// ---- AC2: every finder seat a review dispatched ---------------------------------------------------------
{
  const b = batch({ 'DS-7': { key: 'DS-7', lane: 'A', state: 'done' } });
  const agent = (id, input) => call(id, { type: 'tool_use', id: `t-${id}`, name: 'Agent', input });
  log(b, 'DS-7.log.round1', [spawnEv('f-1', at('14', '08:00')), initEv('f-1'),
    agent('a1', { subagent_type: 'general-purpose', description: 'Correctness finder', prompt: 'You run the brief of lena-code-reviewer: read agents/lena-code-reviewer.md.' }),
    agent('a2', { subagent_type: 'general-purpose', prompt: 'Read desk-kiss Phases 2-5 and report what should not exist.' }),
    agent('a3', { subagent_type: 'general-purpose', prompt: 'Invoke the energy-trader skill and review the diff.' }),
    agent('a4', { subagent_type: 'bea-business-analyst', prompt: 'requirements' }),
    agent('a5', { subagent_type: 'general-purpose', prompt: 'Explore the repo.' }),
    call('c9', codexCall), codexDone, resultEv('f-1')], at('14', '08:30'));
  await recordAll(b);
  t('AC2: a fallback, the simplicity seat, a domain seat and the Codex finder are finders too; Bea and other agents are not', j(lines(b)[0]?.finders), j(['codex', 'domain:energy-trader', 'lena-code-reviewer', 'simplicity']));
  t('AC2: the domain skills are §4 Review domain experts\' rows', j(U.reviewExperts(['apps/api/pricing/**: energy-trader', 'none'])), j(['energy-trader']));
}

// ---- AC5: a Codex review, a Codex start, an OpenCode Go start --------------------------------------
const b3 = batch({ 'DS-4': { key: 'DS-4', lane: 'A', state: 'done', login: { name: 'work', go: { n: 2, name: 'go-2' } } } });
const codexOn = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'desk-codex: on Codex login codex-b\nno findings' }] } };
log(b3, 'DS-4.log.round1', [spawnEv('g-1', at('12', '08:00')), initEv('g-1'), call('c1', codexCall), codexOn, resultEv('g-1')], at('12', '08:30'));
log(b3, 'DS-4.log.round2', [spawnEv('g-2', at('12', '09:00')), initEv('g-2'), resultEv('g-2')], at('12', '09:30'));
log(b3, 'DS-4.log.round3', [spawnEv('g-3', at('12', '10:00')), initEv('g-3'), resultEv('g-3')], at('12', '10:30'));
log(b3, 'DS-4.log.round4', [spawnEv('g-4', at('12', '11:00')), initEv('g-4'), resultEv('g-4')], at('12', '11:30'));
record(b3, 'DS-4', { at: at('12', '08:00'), session: 'g-1', stage: '4b', runner: 'claude' });
record(b3, 'DS-4', { at: at('12', '09:00'), session: 'g-2', stage: '0', runner: 'claude', endpoint: { provider: 'opencode-go', base_url: 'https://opencode.ai/inference/go/anthropic' } });
record(b3, 'DS-4', { at: at('12', '10:00'), session: 'g-3', stage: '0', runner: 'codex', subscription: 'codex-a' });
record(b3, 'DS-4', { at: at('12', '11:00'), session: 'g-4', stage: '0', runner: 'claude' });
await recordAll(b3);
const g = Object.fromEntries(lines(b3).map((l) => [l.session, l]));
t('AC5: a Codex review records the allowance used of the Codex login it ran on', j(g['g-1']?.allowance), j({ codex: [{ name: 'codex-b', five_hour: 3, seven_day: 9, at: 1 }] }));
t('AC5: an OpenCode Go start records its own subscription\'s allowance used, the monthly window too', j([g['g-2']?.runner, g['g-2']?.allowance]), j(['opencode-go', { 'opencode-go': [{ name: 'go-2', five_hour: 5, seven_day: 20, monthly: 61, at: 2 }] }]));
t('AC5: a Codex review whose log names no login records every Codex login\'s', j(U.allowanceOf({ runner: 'claude', reviews: [{ seat: 'finder', vendor: 'codex', login: null, n: null }] }, readers).codex.map((x) => x.name)), j(['codex-a', 'codex-b']));
// A review's seat runs on a Go subscription or a Claude login too, through desk-codex or, with the codex
// lever off, codex-exec.mjs, and says which.
{
  const b = batch({ 'DS-5': { key: 'DS-5', lane: 'A', state: 'done' } });
  const said = (id, text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const viaGo = { ...codexCall, id: 'tg' };
  const viaClaude = { ...codexCall, id: 'tc' };
  log(b, 'DS-5.log.round1', [spawnEv('v-1', at('12', '12:00')), initEv('v-1'), call('vg', viaGo), said('tg', 'desk-codex: on subscription #2 Go Lite\ndesk-codex: vendor opencode-go\nNO FINDINGS'), resultEv('v-1')], at('12', '12:30'));
  log(b, 'DS-5.log.round2', [spawnEv('v-2', at('12', '13:00')), initEv('v-2'), call('vc', viaClaude), said('tc', 'codex-exec: on subscription #4 Claude Max\ncodex-exec: vendor claude\nNO FINDINGS'), resultEv('v-2')], at('12', '13:30'));
  record(b, 'DS-5', { at: at('12', '12:00'), session: 'v-1', stage: '4b', runner: 'claude' });
  record(b, 'DS-5', { at: at('12', '13:00'), session: 'v-2', stage: '4b', runner: 'claude' });
  const goSubs = () => [{ login: { name: 'go-1', n: 1 }, reading: { five_hour: { used: 50 }, at: 2 } }, { login: { name: 'go-2', n: 2 }, reading: { five_hour: { used: 5 }, at: 2 } }];
  await recordAll(b, { readers: { codex: codexReads, go: goSubs, claude: (n2) => ({ 4: 'spare' })[n2] } });
  const v = Object.fromEntries(lines(b).map((l) => [l.session, l.allowance]));
  t('DS-1876: a review seat a Claude login ran records that login, and a Go one none', j(lines(b).map((l) => [l.session, l.claude_reviews ?? null])), j([['v-1', null], ['v-2', ['spare']]]));
  t('AC5: a review seat a Go subscription ran records that subscription\'s allowance, no Codex one', j(v['v-1']), j({ 'opencode-go': [{ name: 'go-2', five_hour: 5, seven_day: null, at: 2 }] }));
  t('AC5: a review seat a Claude login ran records no other allowance', v['v-2'], null);
}
t('AC5: a Codex start records its own subscription\'s allowance', j([g['g-3']?.runner, g['g-3']?.subscription, g['g-3']?.allowance?.codex?.[0]?.name]), j(['codex', 'codex-a', 'codex-a']));
t('AC5: a Claude-only session records no other allowance', g['g-4']?.allowance, null);

// ---- AC6: the PR roll-up counts the sessions before the PR opened ------------------------------------
const rows = U.rollup(lines(b1), { pr: 42 });
t('AC6: the PR\'s row holds every session of its ticket, those before the PR opened included', j(rows.map((r) => [r.ticket, r.pr, r.sessions, r.unknown])), j([['DS-1', 42, 2, 0]]));
t('AC6: its tokens add up its sessions\', by type and by model', j([rows[0]?.tokens, rows[0]?.by_model?.[OPUS]?.input, rows[0]?.by_caller?.worker?.output]), j([{ input: 110, output: 400, cache_read: 6000, cache_write: 1400 }, 110, 400]));
t('AC6: a ticket with no PR has no row', U.rollup(lines(b1)).some((r) => r.ticket === 'DS-2'), false);

// ---- AC9, AC10: each session against its worker log -------------------------------------------------
const logs1 = U.logsByRun(b1.state, b1.queue);
const ok1 = U.reconcile({ lines: lines(b1), logs: logs1 });
t('AC9: each session\'s ledger total matches its worker log result', j([ok1.ok, ok1.sessions.length, ok1.sessions.every((s) => s.ledger === s.log)]), j([true, 4, true]));
// The log moves on (a session written past its line, or a line read wrong): over 1% apart.
appendFileSync(join(b1.state, 'logs', 'DS-1.log'), jsonl([resultEv('s-b', { input: 10, read: 3500 })]));
const bad = U.reconcile({ lines: lines(b1), logs: U.logsByRun(b1.state, b1.queue) });
t('AC10: a session over 1% apart fails, naming the session and both totals', j([bad.ok, bad.problems.length, /session s-b \(DS-1, run s-b@[^)]+\): ledger 3910 tokens, worker log 4410 tokens/.test(bad.problems[0] ?? '')]), j([false, 1, true]));
t('within 1% is a match', U.reconcile({ lines: [{ ticket: 'X', session: 's', run: 'r', tokens: { input: 1000, output: 0, cache_read: 0, cache_write: 0 } }], logs: new Map([['r', jsonl([resultEv('s', { input: 1005, output: 0, read: 0, write: 0 })])]]) }).ok, true);
// The command exits non-zero and names the session and both totals.
const BIN = fileURLToPath(new URL('../desk/bin/usage-ledger.mjs', import.meta.url));
const cli = spawnSync(process.execPath, [BIN, 'reconcile', '--month', '2026-11', '--no-month'], { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: b1.queue, DESK_AUTOPILOT_STATE: b1.state, DESK_COST_DIR: dirname(b1.usage) } });
t('AC10: reconcile exits non-zero naming the session and both totals', j([cli.status, /MISMATCH session s-b .*ledger 3910 tokens, worker log 4410 tokens/.test(cli.stdout)]), j([1, true]));
const cliOk = spawnSync(process.execPath, [BIN, 'reconcile', '--month', '2026-11', '--no-month'], { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: b2.queue, DESK_AUTOPILOT_STATE: b2.state, DESK_COST_DIR: dirname(b2.usage) } });
const roll = spawnSync(process.execPath, [BIN, 'rollup', '--pr', '42'], { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: b1.queue, DESK_AUTOPILOT_STATE: b1.state, DESK_COST_DIR: dirname(b1.usage) } });
t('AC6: the rollup command prints the PR\'s row from the ledger file', j([roll.status, roll.stdout.trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.ticket, r.pr, r.sessions])]), j([0, [['DS-1', 42, 2]]]));
t('reconcile exits 0 where every session matches', `${cliOk.status} ${cliOk.stdout.includes('MISMATCH')}`, '0 false');

// ---- AC8: a month of fixture transcripts against the use reading --------------------------------------
{
  const b = batch({});
  const wt = join(T, 'repo-worktrees');
  const home = join(T, 'login');
  const projects = join(home, 'projects');
  const keys = [];
  const q = { version: 1, tickets: {} };
  const transcriptOf = (sid, day, k, { input, output, read, write: w }) => {
    const iso = at(String(day).padStart(2, '0'), '10:00');
    const lines = [{ type: 'user', sessionId: sid, entrypoint: 'sdk-cli', cwd: join(wt, k), timestamp: iso, message: { role: 'user', content: 'Work the ticket.' } },
      // Each request logged once per content block, the output growing: counted once, its largest output.
      { type: 'assistant', requestId: `${sid}-r1`, cwd: join(wt, k), timestamp: iso, message: { id: `${sid}-m1`, model: OPUS, content: [{ type: 'text', text: 'a' }], usage: { input_tokens: input, output_tokens: 1, cache_read_input_tokens: read, cache_creation_input_tokens: w, cache_creation: { ephemeral_1h_input_tokens: w, ephemeral_5m_input_tokens: 0 } } } },
      { type: 'assistant', requestId: `${sid}-r1`, cwd: join(wt, k), timestamp: iso, message: { id: `${sid}-m1`, model: OPUS, content: [{ type: 'text', text: 'b' }], usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: w, cache_creation: { ephemeral_1h_input_tokens: w, ephemeral_5m_input_tokens: 0 } } } }];
    const f = join(projects, `-wt-${k}`, `${sid}.jsonl`);
    write(f, jsonl(lines));
    setTime(f, iso);
  };
  // Twenty sessions over November, a ticket each, every one a worker in the repo's worktrees folder.
  for (let d = 1; d <= 20; d++) {
    const k = `M-${d}`, sid = `m-${d}`;
    const u = { input: 100 * d, output: 50 * d, read: 4000 + d, write: 900 };
    keys.push(k);
    q.tickets[k] = { key: k, lane: 'A', state: 'done' };
    log(b, `${k}.log.round1`, [spawnEv(sid, at(String(d).padStart(2, '0'), '10:00')), initEv(sid), resultEv(sid, u)], at(String(d).padStart(2, '0'), '11:00'));
    transcriptOf(sid, d, k, u);
  }
  // An interactive session in the repo is no worker's: the reading counts it apart.
  const fi = join(projects, '-repo', 'i-1.jsonl');
  write(fi, jsonl([{ type: 'user', entrypoint: 'cli', cwd: join(T, 'repo'), timestamp: at('05', '10:00'), message: { role: 'user', content: 'hi' } },
    { type: 'assistant', requestId: 'i-r1', cwd: join(T, 'repo'), timestamp: at('05', '10:00'), message: { id: 'i-m1', model: OPUS, content: [], usage: { input_tokens: 99999, output_tokens: 1 } } }]));
  setTime(fi, at('05', '10:00'));
  write(b.queue, JSON.stringify(q));
  await recordAll(b);
  const repo = lines(b)[0]?.repo;
  const use = readUse({ now: Date.parse(at('25', '12:00')), places: [{ slug: repo, dirs: [join(T, 'repo'), wt] }], claudeDirs: [{ dir: home, projects }], codexDirs: [], worktrees: [wt] });
  const month = { year: 2026, month: 11 };
  const r = U.reconcile({ lines: lines(b), logs: U.logsByRun(b.state, b.queue), use, month });
  t('AC8: the use reading keeps each session\'s tokens and caller', j([Object.keys(use.sessions).length, use.sessions['m-3']?.caller, use.sessions['i-1']?.caller]), j([21, 'worker', 'interactive']));
  t('AC8: a month of sessions: the ledger\'s total matches the subscription use reading within 1%', j([r.ok, r.month?.ledger > 0, r.month && Math.abs(r.month.ledger - r.month.use) <= 0.01 * r.month.ledger]), j([true, true, true]));
  t('AC9: every fixture session matches its worker log', j([r.sessions.length, r.sessions.every((s) => s.ledger === s.log)]), j([20, true]));
  // An OpenCode Go session's transcript sits in its endpoint folder, which the use reading no longer
  // reads once it has ended: its line is left out of the month, which still matches.
  const go = { ...lines(b)[0], session: 'go-x', run: 'go-x@1', runner: 'opencode-go', tokens: { input: 50000, output: 0, cache_read: 0, cache_write: 0 } };
  t('AC8: an endpoint session is not counted against the Claude logins\' reading', U.reconcile({ lines: [...lines(b), go], use, month }).ok, true);
  // A worker session with no line (a start's preflight, a session still running) is in neither total.
  transcriptOf('m-99', 21, 'M-99', { input: 90000, output: 0, read: 0, write: 0 });
  const use2 = readUse({ now: Date.parse(at('25', '12:00')), places: [{ slug: repo, dirs: [join(T, 'repo'), wt] }], claudeDirs: [{ dir: home, projects }], codexDirs: [], worktrees: [wt] });
  t('AC8: a worker session with no ledger line is in neither month total', j([use2.sessions['m-99']?.caller, U.reconcile({ lines: lines(b), use: use2, month }).ok]), j(['worker', true]));
  // A session whose transcripts hold more than its line (a line read wrong) leaves the month over 1% apart.
  transcriptOf('m-5', 5, 'M-5', { input: 90000, output: 250, read: 4005, write: 900 });
  const use3 = readUse({ now: Date.parse(at('25', '12:00')), places: [{ slug: repo, dirs: [join(T, 'repo'), wt] }], claudeDirs: [{ dir: home, projects }], codexDirs: [], worktrees: [wt] });
  const r3 = U.reconcile({ lines: lines(b), use: use3, month });
  t('AC8: a month over 1% apart fails, naming the month and both totals', j([r3.ok, /^month 2026-11: ledger \d+ tokens, subscription use reading \d+ worker tokens/.test(r3.problems[0] ?? '')]), j([false, true]));
}

// ---- the calls desk makes outside worker sessions ---------------------------------------------
{
  const b = batch({ 'DS-11': { key: 'DS-11', lane: 'A', state: 'parked' } });
  const out = join(b.state, 'decider', 'd1.json');
  write(out, `${j({ ...resultEv('c-1'), total_cost_usd: 0.25 })}\n`);
  const call = (o) => U.recordCalls({ queue: b.queue, path: b.usage, caller: 'decider', out, at: at('16', '08:00'), ...o });
  const item = (ticket, kind = 'parked') => ({ ticket, kind });
  t('AC1 AC5: a decider\'s ticket is the one every item is about, none for several or the batch\'s own', j([[item('DS-11'), item('DS-11', 'waiting')], [item('DS-11'), item('DS-12')], [item('base sync', 'batch')], [item('DS-11'), item('DS-11', 'batch')], []].map(ticketOfItems)), j(['DS-11', null, null, null, null]));
  call({ ticket: 'DS-11', id: 'd1' });
  call({ ticket: 'DS-11', id: 'd1' });
  call({ ticket: null, id: 'd2' });
  call({ ticket: 'DS-11', id: 'd3', out: join(b.state, 'decider', 'none.json') });
  const got = U.readCallLog(b.usage);
  t('AC1: a call about one ticket carries its key, its caller and its dollars, once however often it is written', j(got.filter((c) => c.session && c.ticket).map((c) => [c.repo, c.ticket, c.caller, c.session, c.usd, c.model, c.tokens.output])), j([['q', 'DS-11', 'decider', 'c-1', 0.25, OPUS, 200]]));
  t('AC5: a call about no single ticket carries its caller and no key', j(got.filter((c) => !c.ticket).map((c) => [c.ticket, c.caller, c.usd])), j([[null, 'decider', 0.25]]));
  t('a call that left no result has a line with no dollars and why, never 0', j(got.filter((c) => !c.session).map((c) => [c.usd, c.tokens, c.why])), j([[null, null, NO_RESULT_WHY]]));
  t('no reader of sessions sees a call', U.readUsageLog(b.usage).length, 0);

  // A triage log: the first pass, its challenge, and a pass ended before it gave a result.
  const tlog = join(b.state, 'triage', 'DS-11.log');
  write(tlog, `warning: not an event\n${jsonl([initEv('t-1'), { ...resultEv('t-1'), total_cost_usd: 0.5 }, initEv('t-2'), { ...resultEv('t-2'), total_cost_usd: 0.125 }, initEv('t-3')])}`);
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../desk/bin/usage-ledger.mjs', import.meta.url)), 'triage', 'DS-11', tlog, at('16', '09:00')],
    { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: b.queue, DESK_AUTOPILOT_STATE: b.state, DESK_COST_DIR: dirname(b.usage) } });
  t('AC2: each triage call\'s line carries the ticket key and the caller triage', j([cli.status, U.readCallLog(b.usage).filter((c) => c.caller === 'triage').map((c) => [c.ticket, c.session, c.usd, c.at])]),
    j([0, [['DS-11', 't-1', 0.5, at('16', '09:00')], ['DS-11', 't-2', 0.125, at('16', '09:00')], ['DS-11', 't-3', null, at('16', '09:00')]]]));

  // DS-1864: a triage on Codex leaves desk's own line for each call (triage-log.mjs), one that failed too.
  // Its dollars are unknown, so the ticket's cost is, never what its other runs alone add up to.
  const clog = join(b.state, 'triage', 'DS-12.log');
  const codexCall = (call_id, session_id, tokens) => ({ type: 'desk_call', call_id, session_id, runner: 'codex', login: 'codex-a', model: 'gpt-6.1-sol', effort: 'medium', tokens });
  write(clog, jsonl([codexCall('c-a', 's-a', { input: 10, output: 5, cache_read: 2, cache_write: 0 }), codexCall('c-b', null, null)]));
  for (let i = 0; i < 2; i++) U.recordCalls({ queue: b.queue, caller: 'triage', ticket: 'DS-12', out: clog, at: at('16', '09:30'), path: b.usage });
  t('DS-1864: each Codex triage call has one line, its dollars unknown', j(U.readCallLog(b.usage).filter((c) => c.ticket === 'DS-12').map((c) => [c.call, c.runner, c.tokens?.input ?? null, c.usd])),
    j([['triage:s-a', 'codex', 10, null], ['triage:c-b', 'codex', null, null]]));
  // A triage on Claude with Codex asked beside it leaves both kinds in one log.
  write(clog, jsonl([initEv('m-1'), resultEv('m-1'), codexCall('c-m', 'm-2', { input: 10, output: 5, cache_read: 2, cache_write: 0 })]));
  U.recordCalls({ queue: b.queue, caller: 'triage', ticket: 'DS-13', out: clog, at: at('16', '09:40'), path: b.usage });
  t('DS-2062: a log of both kinds has a line for the Claude call, with its dollars, and one for the Codex call', j(U.readCallLog(b.usage).filter((c) => c.ticket === 'DS-13').map((c) => [c.call, c.usd]).sort()),
    j([['triage:m-1', 1], ['triage:m-2', null]]));

  // The admission a triage starts in: a live entry's, none for one that has finished or is not there.
  const triaged = (tickets) => {
    const x = batch(tickets);
    const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../desk/bin/usage-ledger.mjs', import.meta.url)), ...args],
      { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: x.queue, DESK_AUTOPILOT_STATE: x.state, DESK_COST_DIR: dirname(x.usage) } });
    write(join(x.state, 'triage', 'DS-11.log'), jsonl([initEv('t-9'), resultEv('t-9')]));
    run('triage', 'DS-11', join(x.state, 'triage', 'DS-11.log'), at('16', '09:00'), run('admission', 'DS-11').stdout.trim());
    return U.readCallLog(x.usage).map((c) => c.admitted_at);
  };
  const added_at = at('15', '08:00');
  t('AC4: a triage names the admission it started in, and none for a ticket not admitted or finished', j([triaged({ 'DS-11': { key: 'DS-11', state: 'parked', added_at } }), triaged({ 'DS-11': { key: 'DS-11', state: 'done', added_at } }), triaged({})]), j([[added_at], [null], [null]]));

  // The ledger's lock held by another live process for as long as the call takes.
  write(join(`${b.usage}.lock`, 'pid'), `${process.ppid}\n`);
  const said = call({ ticket: 'DS-11', id: 'd4', caller: 'follow-steps' });
  t('a call\'s line is written while another process holds the ledger\'s lock, as no later pass writes it', j([said, U.readCallLog(b.usage).filter((c) => c.caller === 'follow-steps').map((c) => c.usd)]), j([[], [0.25]]));
}

// ---- the seats a review round ran in shadow ----------------------------------------------------
{
  const b = batch({ 'DS-12': { key: 'DS-12', lane: 'A', state: 'done' } });
  // Every seat's prompt carries the review bar, which names finders.
  const bar = readFileSync(new URL('../skills/desk-review/references/review-bar.md', import.meta.url), 'utf8');
  const agent = (id, input) => ({ ...call(`m-${id}`, { type: 'tool_use', id, name: 'Agent', input }), session_id: 'r-1' });
  const launched = (id, agentId) => ({ type: 'user', session_id: 'r-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'launched' }] }, tool_use_result: { isAsync: true, agentId } });
  const seats = (id, shadow) => [call(`m-${id}`, { type: 'tool_use', id, name: 'Bash', input: { command: 'desk-env seats --round 2 --panel correctness,tests,simplicity,requirements,codex --key abc' } }),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `arm: narrow\nrun: correctness codex\nshadow: ${shadow}\nskip: none` }] } }];
  log(b, 'DS-12.log', [spawnEv('r-1', at('17', '08:00'), '4b'), initEv('r-1'),
    ...seats('q1', 'tests simplicity requirements'),
    agent('a1', { subagent_type: 'lena-code-reviewer', prompt: 'review' }), launched('a1', 'ag1'),
    agent('a2', { subagent_type: 'mira-playwright-expert', prompt: 'review' }), launched('a2', 'ag2'),
    agent('a3', { subagent_type: 'general-purpose', prompt: `${bar}\nRead desk-kiss Phases 2-5.` }), launched('a3', 'ag3'),
    agent('a4', { subagent_type: 'bea-business-analyst', prompt: 'requirements' }), launched('a4', 'ag4'),
    agent('a5', { subagent_type: 'mira-playwright-expert', prompt: 'Refute this' }), launched('a5', 'ag5'),
    ...seats('q2', 'none'),
    agent('a6', { subagent_type: 'mira-playwright-expert', prompt: 'review' }), launched('a6', 'ag6'),
    resultEv('r-1')], at('17', '09:00'));
  // Each seat's own transcript, a request logged twice as its output grows; ag3's is gone.
  const projects = join(T, 'shadow-login', 'projects');
  const line = (output) => ({ type: 'assistant', requestId: 'rq', isSidechain: true, timestamp: at('17', '08:10'), message: { id: 'x', model: OPUS, content: [], usage: { input_tokens: 0, output_tokens: output, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 } } });
  for (const a of ['ag1', 'ag2', 'ag4', 'ag5', 'ag6']) write(join(projects, '-wt-DS-12', 'r-1', 'subagents', `agent-${a}.jsonl`), jsonl([line(1), line(40_000)]));
  let reads = 0;
  const rec = () => recordAll(b, { projectsFor: () => projects, readLog: (f) => { reads += 1; return readLogFile(f); } });
  await rec();
  await rec();
  const run = `r-1@${at('17', '08:00')}`;
  const got = U.readCallLog(b.usage);
  t('AC3: each seat run in shadow has one line with the ticket key and the stage shadow, no other seat', j(got.map((c) => [c.ticket, c.stage, c.seat, c.of_run])), j(['tests', 'simplicity', 'requirements'].map((s) => ['DS-12', 'shadow', s, run])));
  t('AC3: priced from its own transcript, unknown where that is gone', j(got.map((c) => [c.usd, c.tokens?.output ?? null])), j([[1, 40000], [null, null], [1, 40000]]));
  t('AC3: run again, nothing is written twice', readFileSync(b.usage, 'utf8').trim().split('\n').length, 4);
  write(join(projects, '-wt-DS-12', 'r-1', 'subagents', 'agent-ag3.jsonl'), jsonl([line(40_000)]));
  reads = 0;
  await rec();
  t('a seat whose transcript was not there yet is priced once it is, its unchanged log not read again', j([U.readCallLog(b.usage).map((c) => c.usd), reads]), j([[1, 1, 1], 0]));
}

// ---- a Codex seat run in shadow ---------------------------------------------------------------------
{
  const b = batch({ 'DS-13': { key: 'DS-13', lane: 'A', state: 'done' } });
  const bash = (id, command, content = 'ok') => [{ ...call(`m-${id}`, { type: 'tool_use', id, name: 'Bash', input: { command } }), session_id: 'r-2' },
    { type: 'user', session_id: 'r-2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } }];
  log(b, 'DS-13.log', [spawnEv('r-2', at('18', '08:00'), '4b'), initEv('r-2'),
    // A Codex call before the seats are named is no shadow seat's.
    ...bash('c0', "desk-codex finder 'look'"),
    ...bash('q1', 'desk-env seats --round 1 --panel correctness,requirements,codex --key def', 'arm: narrow+small\nrun: correctness requirements\nshadow: codex\nskip: none'),
    ...bash('c1', "desk-codex refuter 'Refute this'"),
    ...bash('c2', "desk-codex finder 'look'"),
    ...bash('c3', "desk-codex finder 'look again'"),
    resultEv('r-2')], at('18', '09:00'));
  await recordAll(b, { projectsFor: () => join(T, 'no-such-login', 'projects') });
  await recordAll(b, { projectsFor: () => join(T, 'no-such-login', 'projects') });
  const got = U.readCallLog(b.usage);
  t('AC3: a Codex seat run in shadow has one line, by its first finder call, with the ticket key and the stage shadow', j(got.map((c) => [c.ticket, c.stage, c.seat, c.call, c.of_run])),
    j([['DS-13', 'shadow', 'codex', `shadow:r-2@${at('18', '08:00')}:c2`, `r-2@${at('18', '08:00')}`]]));
  t('AC3: its dollars are unknown, saying why, and it is written once', j([got[0]?.usd, got[0]?.tokens, /Codex seat/.test(got[0]?.why ?? ''), readFileSync(b.usage, 'utf8').trim().split('\n').length]), j([null, null, true, 2]));
  const run = { run: `r-2@${at('18', '08:00')}`, start_stage: '4b', usd: 2 };
  t('AC3: the ticket\'s cost keeps its run\'s dollars, its shadow stage unknown', j(U.ticketRunCost([run], { calls: got })), j({ cost: 2, by_stage: [{ stage: '4b', runs: 1, usd: 2 }, { stage: 'shadow', runs: 1, usd: null }] }));
}

// ---- DS-1874: each routing decision joined once with its cost, its proven model and its accepted head ----
{
  const { attemptEvidence, evidencePath, launchAttempt } = await import('../desk/bin/model-router-evidence.mjs');
  const { writeStopRow } = await import('../desk/bin/worker-stop.mjs');
  const KEY = 'DS-30';
  const SECRET = ['sk', 'synthetic', 'credential'].join('-');
  const PROMPT = 'Work the confidential widget ticket';
  const HEAD = 'b'.repeat(40);
  // One owner's batch: a first attempt whose log has no init event, then a fix try that review seats read.
  const owner = (slug, s) => {
    const b = batch({ [KEY]: { key: KEY, lane: 'A', state: 'done', result: { pr: 42 } } }, slug);
    const start = (kind, hm, session, outcome = 'spawned', reservation = null) => {
      const a = launchAttempt(b.state, { key: KEY }, { kind, configured: 'opus', drawn: 'opus', now: () => Date.parse(at('20', hm)) });
      a.end(outcome, { preflight: 'opus', session, reservation });
      if (session) record(b, KEY, { at: at('20', hm), session, stage: kind === 'fix' ? 'task' : '0', attempt: a.attempt });
      return a.attempt;
    };
    const stop = (session, hm) => writeStopRow(join(b.state, 'workers', `${KEY}.exit.json`), session, { class: 'done', note: PROMPT, at: at('20', hm) });
    const first = start('fresh', '08:00', `${s}-1`);
    const refused = start('fix', '08:50', null, 'memory_held');
    const fix = start('fix', '09:00', `${s}-2`, 'spawned', 'lease-2');
    const said = { type: 'user', message: { role: 'user', content: `${PROMPT} ${SECRET}` } };
    const seat = [call('a1', { type: 'tool_use', id: 'seat1', name: 'Agent', input: { description: 'desk-review abc-1 correctness', prompt: PROMPT } }),
      { type: 'assistant', parent_tool_use_id: 'seat1', message: { id: 'sm1', model: OPUS, content: [], usage: { input_tokens: 5, output_tokens: 7 } } }];
    log(b, `${KEY}.log.round1`, [spawnEv(`${s}-1`, at('20', '08:00')), said, resultEv(`${s}-1`)], at('20', '08:30'));
    log(b, `${KEY}.log`, [spawnEv(`${s}-2`, at('20', '09:00'), 'task'), initEv(`${s}-2`), said, ...seat, resultEv(`${s}-2`)], at('20', '09:30'));
    // Each exit recorded twice.
    for (const [n2, hm] of [[1, '08:31'], [1, '08:32'], [2, '09:31'], [2, '09:32']]) stop(`${s}-${n2}`, hm);
    return { b, first, refused, fix, start, stop };
  };
  const mine = owner('acme__app', 'mine'), theirs = owner('beta__app', 'theirs');
  // One ledger file for the machine, as costs/usage.jsonl is, written twice, and a run's line read once more.
  const usage = mine.b.usage;
  for (const b of [mine.b, theirs.b, mine.b, theirs.b]) await recordAll({ ...b, usage });
  appendFileSync(usage, jsonl(U.readUsageLog(usage).filter((l) => l.session === 'mine-2').map((l) => ({ ...l, id: 'again', prompt: PROMPT, api_key: SECRET }))));
  const out = join(mine.b.state, 'decider', 'x.json');
  write(out, `${j({ ...resultEv('c-30'), total_cost_usd: 0.25 })}\n`);
  for (const b of [mine.b, mine.b, theirs.b]) U.recordCalls({ queue: b.queue, path: usage, caller: 'decider', ticket: KEY, id: 'x', out, at: at('20', '07:00') });
  const merge = (repo, event, sha, hm, extra = {}) => ({ at: at('20', hm), repo, pr: '42', sha, by: 'merger', event, ...extra });
  const merges = [merge('acme/app', 'claim', 'a'.repeat(40), '08:40'), merge('acme/app', 'failed', 'a'.repeat(40), '08:41', { ticket: KEY }),
    merge('acme/app', 'merged', HEAD, '10:00', { ticket: KEY }), merge('acme/app', 'merged', HEAD, '10:01'), merge('beta/app', 'merged', 'c'.repeat(40), '10:02', { ticket: KEY })];
  const read = (o = {}) => U.attemptOutcomes({ repo: 'acme__app', ghRepo: 'acme/app', ticket: KEY, attempts: attemptEvidence(mine.b.state, KEY), entries: U.readUsageLog(usage), calls: U.readCallLog(usage), merges, ...o });
  const got = read();
  const rowOf = (r, id) => r.attempts.find((a) => a.attempt === id);

  t('DS-1874 AC1: with each exit, line and call recorded twice, each debit is counted once', j([got.cost, got.by_kind]), j([2.25, { fresh: { attempts: 1, usd: 1 }, fix: { attempts: 1, usd: 1 } }]));
  t('DS-1874 AC1: only the merged head is accepted, once, by the attempt that had the ticket then', j(got.accepted.map((a) => [a.pr, a.head, a.attempt, a.held])), j([[42, HEAD, mine.fix, []]]));
  const f = rowOf(got, mine.fix);
  t('DS-1874: the decision carries its reservation, proven model, timing, seats, cost and result',
    j([f.drawn, f.reservation, f.actual_model, f.started_at, f.ended_at, f.seats, f.usd, f.tokens.output, f.result.class, f.lines.length]),
    j(['opus', 'lease-2', OPUS, at('20', '09:00'), at('20', '09:30'), [{ review: 'abc-1', role: 'correctness', input: 5, output: 7 }], 1, 200, 'done', 1]));
  t('DS-1874: a start refused before it ran is kept as a decision that cost nothing known', j([rowOf(got, mine.refused).outcome, rowOf(got, mine.refused).usd, rowOf(got, mine.refused).held]), j(['memory_held', null, ['not_started']]));
  const f1 = rowOf(got, mine.first);
  t('DS-1874 AC2: with no init event the actual model is unverified, though the ledger line names one', j([U.readUsageLog(usage).find((l) => l.session === 'mine-1').model, f1.actual_model, f1.model_proof, f1.held]), j([OPUS, null, 'unverified', ['model_unverified']]));

  // The other owner shares the ticket key, the PR number, the login and the model.
  const text = JSON.stringify(got);
  t('DS-1874 AC3: no prompt, credential, login or account, and nothing of the other owner\'s, is in the answer',
    j([PROMPT, SECRET, 'worker@example.com', '"login"', 'theirs-', theirs.first, theirs.fix, 'c'.repeat(40), 'beta'].filter((s) => text.includes(s))), '[]');
  t('DS-1874 AC3: the other owner\'s query is as separate', j([read({ repo: 'beta__app', ghRepo: 'beta/app', attempts: attemptEvidence(theirs.b.state, KEY) })].map((r) => [r.cost, r.accepted.map((a) => a.head), JSON.stringify(r).includes('mine-')])), j([[2.25, ['c'.repeat(40)], false]]));
  t('DS-1874 AC3: a query that names no repo is refused', (() => { try { read({ repo: null }); return 'read'; } catch (e) { return e.message; } })(), 'outcomes are read for one repo and one ticket');

  const cli = (...args) => spawnSync(process.execPath, [BIN, 'outcomes', ...args], { cwd: T, encoding: 'utf8', env: { ...process.env, DESK_QUEUE: mine.b.queue, DESK_AUTOPILOT_STATE: mine.b.state, DESK_COST_DIR: dirname(usage), DESK_GH_REPO: 'acme/app', DESK_MERGE_LOG: join(T, 'merges.jsonl') } });
  write(join(T, 'merges.jsonl'), jsonl(merges));
  const ran = cli(KEY);
  t('DS-1874: the command prints the same join', `${ran.status} ${ran.stdout.trim() === JSON.stringify(got, null, 2)}${ran.stderr}`, '0 true');
  t('DS-1874: and refuses a key that is not one', j([cli('../x').status, cli().status]), j([2, 2]));

  // Rolled back: no launch evidence, and ledger lines as the release before wrote them.
  const old = U.readUsageLog(usage).map(({ attempt: _a, actual_model: _m, seats: _s, ...l }) => l);
  const back = read({ attempts: [], entries: old });
  t('DS-1874: rolled back, every debit is still counted once and the accepted head once, but nothing reads as verified',
    j([back.cost, back.accepted.map((a) => [a.head, a.attempt, a.held]), back.attempts.every((a) => a.held.includes('no_decision') && a.held.includes('model_unverified'))]),
    j([2.25, [[HEAD, null, ['no_decision', 'model_unverified', 'no_result']]], true]));

  // A third attempt starts, then the second one's result arrives again.
  const third = mine.start('fix', '09:40', 'mine-3');
  mine.stop('mine-2', '09:45');
  const late = read();
  t('DS-1874 AC2: a result that arrives after a later start is fenced, and the head is not credited to it',
    j([rowOf(late, mine.fix).result, rowOf(late, mine.fix).held, late.accepted.map((a) => [a.head, a.attempt])]), j([null, ['stale_result'], [[HEAD, third]]]));
  t('DS-1874: a started attempt with no ledger line yet leaves the cost unknown, never the sum of the rest', j([late.cost, rowOf(late, third).held]), j([null, ['model_unverified', 'cost_unknown', 'no_result']]));
  const again = [merge('acme/app', 'merged', HEAD, '09:35', { ticket: KEY }), merge('acme/app', 'merged', HEAD, '10:01', { ticket: KEY })];
  t('DS-1874 AC1: a merge recorded again after a later start stays with the attempt that had the ticket when it merged', j(read({ merges: again }).accepted.map((a) => [a.at, a.attempt])), j([[at('20', '09:35'), mine.fix]]));

  // The second session is resumed in its own log, whose ledger line is still the one from before.
  const solo = async (slug, s) => {
    const o = owner(slug, s);
    await recordAll({ ...o.b, usage: o.b.usage });
    const ask = () => U.attemptOutcomes({ repo: slug, ghRepo: slug.replace('__', '/'), ticket: KEY, attempts: attemptEvidence(o.b.state, KEY), entries: U.readUsageLog(o.b.usage), merges: [merge(slug.replace('__', '/'), 'merged', HEAD, '10:00', { ticket: KEY })] });
    return { ...o, ask };
  };
  const res = await solo('gamma__app', 'res');
  t('DS-1874: each attempt gives the stages its runs started and ended at', j(res.ask().attempts.filter((a) => a.lines.length).map((a) => a.start_stage)), j(['0', 'task']));
  t('DS-1874: before the resume its cost and result are known', j([res.ask().cost, rowOf(res.ask(), res.fix).held]), j([2, []]));
  record(res.b, KEY, { at: at('20', '09:50'), session: 'res-2', stage: 'resume' });
  const going = rowOf(res.ask(), res.fix);
  t('DS-1874: a session resumed and still going has no cost or result yet', j([res.ask().cost, res.ask().by_kind.fix.usd, going.usd, going.result, going.held]), j([null, null, null, null, ['cost_unknown', 'no_result']]));
  t('DS-1888: and says its one line does not hold every start it had, where the attempt before it does', j([going.lines.length, going.in_ledger, rowOf(res.ask(), res.first).in_ledger]), j([1, false, true]));

  // A fix sent to the first session, live in the cloud, after the second attempt ended.
  const sent = await solo('delta__app', 'sent');
  const fixSent = launchAttempt(sent.b.state, { key: KEY }, { kind: 'fix', path: 'cloud', configured: '', drawn: '', effective: 'unobserved', now: () => Date.parse(at('20', '09:40')) });
  fixSent.end('spawned', { session: 'sent-1' });
  const s = sent.ask();
  t('DS-1874: a head merged after a fix sent to an earlier session is that fix\'s, its model unverified', j(s.accepted.map((a) => [a.attempt, a.session, a.held])), j([[fixSent.attempt, 'sent-1', ['model_unverified', 'cost_unknown', 'no_result']]]));
  t('DS-1874 AC1: and the session\'s run is counted once, under the attempt that started it', j([s.cost, s.attempts.map((a) => a.lines.length)]), j([2, [1, 0, 1, 0]]));

  rmSync(evidencePath(mine.b.state, KEY));
  t('DS-1874: with the launch evidence gone, starts are still told apart by session', j(read().attempts.map((a) => [a.session, a.held.includes('no_decision')])), j([['mine-1', true], ['mine-2', true], ['mine-3', true]]));
}

// ---- DS-1876: what a month's plans cost per verified task -----------------------------------------------
{
  const REPO = 'acme__plan';
  const NOW = Date.parse('2026-12-02T00:00:00Z');
  // A run of `ticket` that used `points` of the 7-day limit of login `login` (null: no reading).
  const run = (ticket, d, points, more = {}) => ({ v: 1, id: `${ticket}-${d}`, repo: REPO, ticket, run: `${ticket}-${d}`, session: `${ticket}-${d}`, started_at: at(d, '08:00'), ended_at: at(d, '09:00'), start: 'fresh', runner: 'claude', login: 'plan',
    usd: 1, ms: 3_600_000, windows: { readings: points == null ? 1 : 2, start: { seven_day: { utilization: 0.1, resetsAt: 1795500000 } }, end: { seven_day: { utilization: 0.1 + (points ?? 0) / 100, resetsAt: 1795500000 } } }, ...more });
  // DS-41 merged after a retry, DS-42 merged first time, DS-43 never did.
  const entries = [run('DS-41', '10', 20), run('DS-41', '11', 10, { start: 'task' }), run('DS-42', '12', 15), run('DS-43', '13', 30)];
  const merges = [41, 42].map((n2) => ({ at: at('14', '10:00'), repo: 'acme/plan', pr: String(n2), sha: 'd'.repeat(40), by: 'merger', event: 'merged', ticket: `DS-${n2}` }));
  const evidence = (l) => ({ attempt: `a-${l.id}`, session: l.session, at: l.started_at, starts: [l.started_at], decision: true, started: true, kind: 'fresh', actual_model: OPUS, result: { class: 'done', at: l.ended_at } });
  const outcomesOf = (ls, { ms: m = merges, evidenceOf = evidence } = {}) => [...new Set(ls.map((l) => l.ticket))].map((ticket) => U.attemptOutcomes({ repo: REPO, ghRepo: 'acme/plan', ticket,
    attempts: evidenceOf ? ls.filter((l) => l.ticket === ticket).map(evidenceOf) : [], entries: ls, merges: m }));
  const snap = (read_at, used, resets_at) => ({ v: 1, day: read_at.split('T')[0], at: read_at, kind: 'claude', name: 'plan', read_at, windows: { seven_day: { used, resets_at } }, why: null });
  // 100 points read used of the month's 428.6, at most 400.
  const snapshots = [snap(at('01', '00:00'), 0, at('08', '00:00')), snap(at('07', '23:00'), 60, at('08', '00:00')), snap(at('15', '00:30'), 0, at('22', '00:00')), snap(at('21', '00:00'), 40, at('22', '00:00')), snap('2026-12-01T00:00:00Z', 0, '2026-12-06T00:00:00Z')];
  const billing = { rows: [{ kind: 'claude', name: 'plan', month: '2026-11', fee: 200, overage: 12.5 }], errors: [] };
  const fx = [{ currency: 'USD', gbp: '0.75', from: '2026-11-01T00:00:00Z', to: null, source: 'made up' }];
  const pointsOf = (l) => ({ five_hour: U.windowPoints(l, 'five_hour'), seven_day: U.windowPoints(l) });
  const costs = (o = {}) => { const ls = o.entries ?? entries; return U.planCosts({ month: '2026-11', now: NOW, entries: ls, outcomes: outcomesOf(ls), workloadOf: () => `${REPO} M`, pointsOf, snapshots, billing, fx, ...o }); };
  const total = (split, k) => [...split.workloads.flatMap((w) => [w.used, w.unused, w.unread]), split.other_use, split.unallocated].reduce((n2, m) => n2 + m[k], 0);
  const planUsd = ({ plan }) => plan.used.usd + plan.unused.usd + plan.unread.usd;

  const got = costs();
  const [pool] = got.pools, [w] = got.workloads;
  // 25 of the 100 points read are no run's: 25 / 428.6 of $200 is $11.665889. The 300 points nobody read are
  // the tasks' idle time or somebody else's use, so a task cost from (75 + 28.6) / 428.6 of $200, over two, up.
  t('DS-1876 AC1: the whole fee is split once, in dollars and in pounds', j([total(pool.split, 'usd'), total(pool.split, 'gbp'), pool.split.other_use.usd, planUsd(w)]), j([200_000_000, 150_000_000, 11_665_889, 188_334_111]));
  t('DS-1876 AC1: over the two accepted tasks, the retry, the failed task and the idle time all in it', j([w.status, w.tasks, w.attempts.retries, w.per_task]),
    j(['estimated', { worked: 3, accepted: 2, unverified: 0 }, 1, { usd: { low: 24_171_722, high: 94_167_056 }, gbp: { low: 18_128_792, high: 70_625_292 }, points: 37.5 }]));
  const busy = costs({ entries: ['10', '11', '12', '13'].map((d) => run('DS-41', d, 100)), outcomes: outcomesOf(entries) }).workloads[0];
  t('DS-1876 AC1: with nothing left unread the cost is one measured figure', j([busy.status, busy.per_task.usd.low === busy.per_task.usd.high, busy.plan.unread.usd]), j(['measured', true, 0]));
  t('DS-1876: marginal cash, quota, attempts and accepted tasks are kept apart', j([pool.fee, pool.overage, pool.quota, w.attempts, got.overall.per_task]), j([200_000_000, 12_500_000, { capacity: 428.6, tasks: 75, other_use: 25, unused: { low: 28.6, high: 328.6 }, readings: 5 }, { runs: 4, retries: 1, api_equivalent_usd: 4, ms: 14_400_000 }, w.per_task]));
  t('DS-1876 AC1: a run read twice, and a merge recorded twice, change nothing', j(costs({ entries: [...entries, ...entries], outcomes: outcomesOf(entries, { ms: [...merges, ...merges] }) })), j(got));
  t('DS-1876: with no rate the pounds are unknown and the dollars stand', j([costs({ fx: [] }).workloads[0]].map((x) => [x.per_task.usd.high, x.per_task.gbp, x.plan.gbp_why])), j([[94_167_056, null, 'no_fx']]));
  const two = costs({ entries: [...entries, run('DS-41', '16', 5, { login: 'spare' })], snapshots: [...snapshots, ...snapshots.map((s) => ({ ...s, name: 'spare' }))], billing: { rows: [...billing.rows, { ...billing.rows[0], name: 'spare', fee: 100 }] } });
  t('DS-1876 AC1: a task worked on two plans is one task, and carries its part of each', j([two.workloads[0].tasks.accepted, planUsd(two.workloads[0]) === two.pools.reduce((n2, p) => n2 + total(p.split, 'usd') - p.split.other_use.usd, 0)]), j([2, true]));
  t('DS-1876: a plan nothing ran on is unallocated, never a task\'s', j(costs({ entries: [], outcomes: [] }).pools.map((p) => [p.status, p.split.workloads, p.split.other_use.usd, p.split.unallocated.usd])), j([['estimated', [], 46_663_556, 153_336_444]]));
  // A plan a run's reviews spent is that run's too, and what they used of it is on no line.
  const work = { kind: 'codex', name: 'work' };
  const both = { billing: { rows: [...billing.rows, { ...billing.rows[0], ...work }] }, snapshots: [...snapshots, ...snapshots.map((s) => ({ ...s, ...work }))] };
  const reviewed = costs({ ...both, entries: [...entries, run('DS-41', '16', 5, { allowance: { codex: [{ name: 'work', five_hour: 3, seven_day: 80, at: 1 }] } })] });
  t('DS-1876 AC1: a task whose reviews ran on a second plan has no cost without that plan\'s part', j([reviewed.pools.map((p) => [p.pool, p.why, !!p.split]), reviewed.workloads[0].why, reviewed.workloads[0].per_task]),
    j([[['claude plan', [], true], ['codex work', ['run_use_unread'], false]], ['run_use_unread'], null]));
  t('DS-1876: a review whose plan has no reading at all is on no known plan', j(costs({ entries: [...entries, run('DS-41', '16', 5, { allowance: { codex: [] } })] }).workloads[0].why), j(['pool_unknown']));
  const claudeReview = (more) => costs({ entries: [...entries, run('DS-41', '16', 5, more)] });
  const spare = claudeReview({ claude_reviews: ['spare'] });
  t('DS-1876 AC1: nor has one whose reviews ran on a second Claude login', j([spare.pools.find((p) => p.pool === 'claude spare').why.includes('run_use_unread'), spare.workloads[0].why.includes('run_use_unread'), spare.workloads[0].per_task]), j([true, true, null]));
  t('DS-1876: a review on the run\'s own login is in its own reading', j(claudeReview({ claude_reviews: ['plan'] }).workloads[0].why), j([]));
  t('DS-1876: a review whose line names no plan is on no known one', j([{ claude_reviews: [null] }, { finders: ['codex'], allowance: null }].map((x) => claudeReview(x).workloads[0].why)), j([['pool_unknown'], ['pool_unknown']]));
  const onGo = costs({ entries: [run('DS-41', '10', null, { runner: 'opencode-go', login: null, subscription: null, allowance: { 'opencode-go': [{ name: 'go-2', seven_day: 20 }] } })] });
  t('DS-1876: an OpenCode Go run is on the plan its allowance names', j([onGo.pools.find((p) => p.pool === 'opencode-go go-2').runs, onGo.workloads[0].why.includes('run_use_unread'), onGo.workloads[0].why.includes('pool_unknown')]), j([1, true, false]));

  // Refusals: no figure, and the reason.
  const refused = (o) => { const r = costs(o).workloads[0]; return [r.status, r.per_task, r.why]; };
  const no = (...why) => ['insufficient_evidence', null, why];
  t('DS-1876 AC2: with no accepted task there is no cost per task, though the plan cost is known', j([refused({ outcomes: outcomesOf(entries, { ms: [] }) }), planUsd(costs({ outcomes: outcomesOf(entries, { ms: [] }) }).workloads[0])]), j([no('no_accepted_task'), 188_334_111]));
  const sized = costs({ workloadOf: (_r, ticket) => `${REPO} ${ticket === 'DS-42' ? 'S' : 'M'}` });
  t('DS-1876 AC2: unlike workloads get a figure each and none together', j([sized.overall, sized.workloads.map((x) => [x.workload, x.tasks.accepted, x.status])]), j([{ status: 'insufficient_evidence', why: ['incompatible_workload'], per_task: null }, [[`${REPO} M`, 1, 'estimated'], [`${REPO} S`, 1, 'estimated']]]));
  const still = costs({ workloadOf: (_r, ticket) => `${REPO} ${ticket === 'DS-42' ? 'S' : 'M'}`, entries: [run('DS-41', '10', 20), run('DS-42', '12', 0)] });
  t('DS-1876 AC2: a workload whose runs moved no reading has no cost, not a cost of nothing, beside one that did', j(still.workloads.map((x) => [x.workload, x.status, x.why])), j([[`${REPO} M`, 'estimated', []], [`${REPO} S`, 'insufficient_evidence', ['no_measured_use']]]));
  t('DS-1876 AC1: and the fee is still split once between them', sized.workloads.reduce((n2, x) => n2 + planUsd(x), 0) + sized.pools[0].split.other_use.usd, 200_000_000);
  t('DS-1876 AC2: a task of no known workload is compared with nothing', j(refused({ workloadOf: () => null })), j(no('workload_unknown')));
  t('DS-1876 AC2: a run with no reading, a fee nobody entered, too few readings, a month not over and a run on no known plan', j([
    refused({ entries: [...entries, run('DS-43', '15', null)] }), refused({ billing: { rows: [] } }), refused({ snapshots: snapshots.slice(0, 1) }), // cut-ok: a list
    refused({ now: Date.parse('2026-11-30T00:00:00Z') }), refused({ entries: [...entries, run('DS-43', '15', 1, { login: null })] })]),
  j([no('run_use_unread'), no('fee_not_entered'), no('too_few_readings'), no('month_not_over'), no('pool_unknown')]));
  t('DS-1876 AC2: runs that used nothing measurable share no fee', j(refused({ entries: [run('DS-41', '10', 0)] })), j(no('no_measured_use')));
  const back = costs({ outcomes: outcomesOf(entries, { evidenceOf: null }) }).workloads[0];
  t('DS-1876: rolled back to no launch evidence, the merges stay unverified and count as no accepted work', j([back.tasks, back.per_task, back.why]), j([{ worked: 3, accepted: 0, unverified: 2 }, null, ['no_accepted_task']]));
  const again = [...merges, { ...merges[0], at: '2026-12-01T10:00:00.000Z', pr: '99' }];
  t('DS-1876 AC1: a task merged again the month after is accepted in the first alone', j(['2026-11', '2026-12'].map((month) => costs({ month, now: Date.parse('2027-01-02T00:00:00Z'), outcomes: outcomesOf(entries, { ms: again }) }).workloads.map((x) => x.tasks.accepted))), j([[2], []]));

  // AC3: the forecast beside the plan, from twenty runs and a snapshot with no 5-hour reading. At 2
  // points each, 50 fit before the 7-day window resets on 6 December and 50 after.
  const many = Array.from({ length: 20 }, (_, i) => run('DS-41', '10', 2, { run: `m${i}`, session: `m${i}`, id: `m${i}`, windows: { readings: 2, start: { five_hour: { utilization: 0, resetsAt: 1 }, seven_day: { utilization: 0, resetsAt: 1 } }, end: { five_hour: { utilization: 0.1, resetsAt: 1 }, seven_day: { utilization: 0.02, resetsAt: 1 } } } }));
  const room = costs({ entries: many }).pools[0].capacity;
  t('DS-1876 AC3: partial readings give the limiting window, the assumptions and the uncertainty with the estimate', j([room.status, room.limiting.window, room.attempts, room.assumptions.length > 0, room.uncertainty.some((x) => x.startsWith('five_hour has no reading'))]), j(['estimated', 'seven_day', { low: 100, mid: null, high: 100 }, true, true]));
  t('DS-1876 AC3: with four runs there is no estimate', j([pool.capacity.status, pool.capacity.why]), j(['insufficient_evidence', ['too_few_attempts']]));

  // The command, on the records on disk.
  const { batchPaths } = await import('../desk/bin/desk-env.mjs');
  const { launchAttempt } = await import('../desk/bin/model-router-evidence.mjs');
  const { writeStopRow } = await import('../desk/bin/worker-stop.mjs');
  const b = { ...batchPaths(REPO), usage: join(T, 'plan-costs', 'usage.jsonl') };
  write(b.queue, j({ version: 1, tickets: { 'DS-41': { key: 'DS-41', lane: 'A', state: 'done', result: { pr: 41 } } } }));
  write(join(T, 'cfg', 'repos', REPO, 'config.md'), '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/plan` |\n| Default branch | `main` |\n');
  write(join(b.state, 'triage', 'DS-41.json'), j({ size: 'M' }));
  const a = launchAttempt(b.state, { key: 'DS-41' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now: () => Date.parse(at('10', '08:00')) });
  a.end('spawned', { preflight: 'opus', session: 'p-1' });
  record(b, 'DS-41', { at: at('10', '08:00'), session: 'p-1', stage: '0', attempt: a.attempt });
  log(b, 'DS-41.log', [spawnEv('p-1', at('10', '08:00')), initEv('p-1'), rateEv(0.1, 0.1), say('p1', 'AUTOPILOT_DONE: shipped'), rateEv(0.2, 0.4), resultEv('p-1')], at('10', '09:00'));
  writeStopRow(join(b.state, 'workers', 'DS-41.exit.json'), 'p-1', { class: 'done', at: at('10', '09:01') });
  await recordAll(b, { loginFor: () => ({ name: 'plan', account: null }) });
  // The merge names no ticket, as a backfilled line does, and the ticket has since opened another PR.
  write(b.usage, jsonl([...U.readUsageLog(b.usage), run('DS-41', '30', 1, { id: 'later', run: 'later', session: 'p-2', pr: 99, started_at: '2026-12-01T08:00:00.000Z', ended_at: '2026-12-01T09:00:00.000Z' })]));
  write(join(T, 'plan-costs', 'merges.jsonl'), jsonl(merges.map(({ ticket: _t, ...m }) => m)));
  write(join(T, 'plan-usage', 'quota-snapshots.jsonl'), jsonl(snapshots));
  write(join(T, 'plan-costs', 'billing.md'), '| Tool | Name | Month | Fee (USD) | Overage (USD) |\n|---|---|---|---|---|\n| claude | plan | 2026-11 | 200 | 12.50 |\n');
  write(join(T, 'plan-costs', 'rates.json'), j({ fx }));
  const cli = (...args) => spawnSync(process.execPath, [BIN, 'plan-cost', ...args], { cwd: T, encoding: 'utf8', env: { ...process.env, DESK_QUEUE: b.queue, DESK_AUTOPILOT_STATE: b.state, DESK_COST_DIR: dirname(b.usage), DESK_USAGE_DIR: join(T, 'plan-usage'), DESK_BILLING: join(T, 'plan-costs', 'billing.md'), DESK_MERGE_LOG: join(T, 'plan-costs', 'merges.jsonl') } });
  const ran = cli('2026-11', '--rates', join(T, 'plan-costs', 'rates.json'));
  const out = ran.status === 0 ? JSON.parse(ran.stdout) : null;
  // 70 of the 100 points read are no run's: at most $200 less 70 / 428.6 of it, and at least 58.6 / 428.6 of it.
  t('DS-1876: the command reads the same records and prints the cost per verified task', j([ran.status, ran.stderr, out?.workloads.map((x) => [x.workload, x.tasks, x.why, x.per_task])]), j([0, '', [[`${REPO} M`, { worked: 1, accepted: 1, unverified: 0 }, [], { usd: { low: 27_344_844, high: 167_335_511 }, gbp: { low: 20_508_633, high: 125_501_633 }, points: 30 }]]]));
  t('DS-1876: and refuses what is no month', j([cli().status, cli('2026-13').status, cli('2026-11', '--rates').status]), j([2, 2, 2]));
}

// ---- the line of each ended claim -------------------------------------------------------------------
{
  const dir = join(T, 'claims-lease'), path = join(T, 'claims-costs', 'usage.jsonl');
  const claim = (id, o) => ({ id, epoch: 1, repo: 'acme/widgets', repo_dir: join(T, 'acme__widgets'), branch: id, ticket: 'DS-30', activity: 'build', head: 'a'.repeat(40), session: `s-${id}`, pool: 'p-1', debit: { week: 5 },
    slots: { process: 1, test: 0 }, state: 'ended', owner: { pid: 1, start: 'x' }, expires_at: at('19', '08:00'), ended_at: at('19', '08:00'), outcome: 'done', spend: { week: 3 }, ...o });
  const put = (claims) => write(join(dir, 'claims', 'claims.json'), JSON.stringify({ v: 1, epoch: 1, claims }));
  const debits = () => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((l) => [l.debit, l.repo, l.reserved.week, l.spent?.week ?? null]);
  t('DS-1893 with no claims nothing is written', j([U.recordDebits({ dir, path }), existsSync(path)]), j([[], false]));
  put([claim('A'), claim('B', { spend: null }), claim('C', { state: 'held' })]);
  U.recordDebits({ dir, path });
  t('DS-1893 AC1 each ended claim is written once, however often it is read', j([U.recordDebits({ dir, path }), debits()]), j([[], [['A:1', 'acme__widgets', 5, 3], ['B:1', 'acme__widgets', 5, null]]]));
  put([claim('A'), claim('B', { spend: { week: 4 } })]);
  U.recordDebits({ dir, path });
  t('DS-1893 a spend given later is written once more', j(debits().at(-1)), j(['B:1', 'acme__widgets', 5, 4]));
  t('DS-1893 no reader of sessions or calls sees one', j([U.readUsageLog(path).length, U.readCallLog(path).length]), j([0, 0]));
  write(join(dir, 'claims', 'claims.json'), '{');
  t('DS-1893 claims that cannot be read are said, and nothing is written', j([U.recordDebits({ dir, path }).length, debits().length]), j([1, 3]));
}

// ---- AC11: no ledger figure reaches a PR body, a commit message or a Jira comment ---------------------
{
  // The PR body, commit messages and Jira comments are composed by the skills a worker runs and the
  // scripts they call, none of which can be run here against a ledger: so every tracked file but the
  // tests, of any kind (skills, agents, hooks, bin/desk-jira, templates), is read for what could carry a
  // ledger figure. Only the pass, the follow steps, the supervisor and triage, which write the lines, the levers
  // evaluation, whose rows stay in the repo's state folder and whose printed lines, in the pass report, give shares
  // of tickets and the spend in no arm, never a ticket's cost, the Levers view, whose Trends page renders on this
  // computer alone (test_levers_page.mjs checks only the local Levers writers render it), the admission weeks, whose
  // figures only that view imports, the weekly cohort score
  // and the allowance per run report, which print to the terminal alone, and the fix-try inventory, which prints to the terminal of whoever runs it
  // and which only its replay, as local, imports or runs, and the Models store, which takes the model names of its
  // lines and no figure (test_models_store.mjs checks what it keeps and prints), and the measured chance, which takes
  // which attempt merged and prints counts of tickets to the terminal, and the app's Models reads, which give the signed-in
  // window on this computer a month's cost per verified task and no run's own (test_desk_ui_models.mjs), and the route
  // performance, whose figures only those reads and the frozen routing evidence import, import or run the usage ledger, and
  // only the ticket ledger names its event; the writer's report lines carry no figure. The frozen evidence keeps each ticket's
  // cost, under no key, in the replay.json of the folder its one caller, the trial command, is given; that command prints
  // counts of tickets alone, and the report on the file prints rates by cohort to the terminal, never a ticket's cost.
  // The weekly review cost report prints a mean per review run to the terminal alone, and only a person runs it.
  const root = fileURLToPath(new URL('..', import.meta.url));
  const tracked = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  const all = tracked.stdout.split('\0').filter((f) => f && !f.startsWith('tests/') && f !== 'desk/bin/usage-ledger.mjs')
    .flatMap((f) => { try { const s = readFileSync(join(root, f), 'utf8'); return s.includes('\0') ? [] : [[f, s]]; } catch { return []; } });
  t('AC11: the scan reads the tracked files, the Jira client and the skills among them', j([tracked.status, all.some(([f]) => f === 'bin/desk-jira'), all.some(([f]) => f.startsWith('skills/'))]), j([0, true, true]));
  const users = (name) => all.filter(([f, s]) => f !== `desk/bin/${name}.mjs` && new RegExp(`(?:from\\s+|import\\(\\s*)['"][^'"]*${name}\\.mjs|\\bnode\\s+['"]?\\S*${name}\\.mjs`).test(s)).map(([f]) => f);
  const importers = users('usage-ledger');
  t('AC11: only what writes its lines, the levers evaluation, the local Levers view and its admission weeks, the cohort score, the allowance report, the fix-try inventory, the Models store and reads, the measured chance, the review cost report, the route performance and the ticket records it shares with the plan costs import or run the usage ledger',j(importers.sort()),
    j(['desk/bin/admission-weeks.mjs','desk/bin/allowance-runs.mjs', 'desk/bin/cohort-score.mjs', 'desk/bin/desk-ui-models.mjs', 'desk/bin/fix-try-inventory.mjs', 'desk/bin/follow-steps.mjs', 'desk/bin/levers-evaluate.mjs', 'desk/bin/levers-view.mjs', 'desk/bin/model-router-chance.mjs', 'desk/bin/models-store.mjs', 'desk/bin/pass.mjs', 'desk/bin/review-cost-report.mjs', 'desk/bin/route-performance.mjs', 'desk/bin/supervisor.mjs', 'desk/bin/ticket-records.mjs', 'desk/bin/triage.sh']));
  t('AC11: only the local Levers view imports the admission weeks, whose answer holds ledger figures', j(users('admission-weeks')), j(['desk/bin/levers-view.mjs']));
  t('AC11: nothing imports or runs the review cost report but the page that tells a person how to', j(users('review-cost-report')), j(['skills/desk-autopilot/references/stalls-and-spend.md']));
  t('AC11: only the app\'s Models reads and the frozen routing evidence import the route performance, whose answer holds ledger figures, and only it and the usage ledger the reader they share', j([users('route-performance'), users('desk-ui-models'), users('ticket-records')]), j([['desk/bin/desk-ui-models.mjs', 'desk/bin/model-router-freeze.mjs'], [], ['desk/bin/route-performance.mjs']]));
  t('AC11: nothing imports or runs the fix-try inventory, whose output holds ledger figures, but the two replays, which print to the same terminal and which nothing imports or runs but the pages that tell a person how to', j([users('fix-try-inventory').sort(), users('fix-try-replay'), users('shared-cause-replay').sort()]), j([['desk/bin/fix-try-replay.mjs', 'desk/bin/shared-cause-replay.mjs'], [], ['desk-config.md', 'skills/desk-autopilot/references/stalls-and-spend.md']]));
  // The model trial's inputs quote past review findings word for word, and run nothing.
  const readers2 = all.filter(([f, s]) => f !== 'evals/model-trial/inputs.json' && s.includes('usage.jsonl')).map(([f]) => f);
  t('AC11: nothing but the usage ledger names its file', j(readers2), '[]');
  const failing = await U.recordSessions(join(T, 'none'), { queue: join(T, 'none', 'queue.json'), path: join(T, 'none', 'usage.jsonl'), loginFor: login, readers });
  t('AC11: a write that fails says so in a fixed line, with no figure of its own', j([failing.length, /^usage ledger: this batch's session lines could not be written \(/.test(failing[0] ?? ''), (failing[0] ?? '').includes('3910')]), j([1, true, false]));
}

// ---- a log unchanged since the last call is not read again ------------------------------------------
{
  const b = batch({ 'DS-20': { key: 'DS-20', lane: 'A', state: 'done' } });
  log(b, 'DS-20.log.round1.gz', [spawnEv('f-1', at('19', '08:00')), initEv('f-1'), resultEv('f-1')], at('19', '08:30'), true);
  const second = [spawnEv('f-2', at('19', '09:00')), initEv('f-2'), say('f2', 'AUTOPILOT_DONE: shipped'), resultEv('f-2')];
  log(b, 'DS-20.log', second, at('19', '09:30'));
  // Only preflights: nothing to record, and not read again either.
  log(b, 'DS-20.log.round2', [{ type: 'desk_preflight', total_cost_usd: 0, at: at('19', '08:45') }], at('19', '08:45'));
  let reads = [];
  const rec = () => recordAll(b, { readLog: (f) => { reads.push(basename(f)); return readLogFile(f); } });
  await rec();
  const first = readFileSync(b.usage, 'utf8');
  reads = [];
  await rec();
  t('DS-1707 AC1: logs unchanged since the last call are not read, and the ledger is as it was', j([reads, readFileSync(b.usage, 'utf8') === first]), j([[], true]));
  log(b, 'DS-20.log', [...second, spawnEv('f-2', at('19', '10:00'), 'resume'), initEv('f-2'), resultEv('f-2', { input: 400 })], at('19', '10:30'));
  reads = [];
  await rec();
  await rec();
  t('DS-1707 AC2: a log that grew is the only one read, its new reading written once', j([reads, lines(b).map((l) => l.tokens.input), usageEvents(b)]), j([['DS-20.log'], [100, 400], 3]));
  // The ledger no longer holds the line a log's read gave (a ledger rewritten, say): read again.
  writeFileSync(b.usage, jsonl(U.readUsageLog(b.usage).filter((l) => l.session !== 'f-1')));
  reads = [];
  await rec();
  t('DS-1707: a log whose line the ledger lost is read again and its line written again', j([reads, lines(b).map((l) => l.session)]), j([['DS-20.log.round1.gz'], ['f-1', 'f-2']]));
  const whole = readFileSync(b.usage, 'utf8');
  write(join(b.state, 'log-fingerprints.json'), '{"v": 1, "sessions": ');
  reads = [];
  await rec();
  t('DS-1707 AC4: a store that cannot be read reads every log, and the ledger is unchanged', j([reads.sort(), readFileSync(b.usage, 'utf8') === whole]), j([['DS-20.log', 'DS-20.log.round1.gz', 'DS-20.log.round2'], true]));
  // The experts decide which seats a log shows (an unreadable config gives none): other experts, read again.
  reads = [];
  await recordAll(b, { experts: [], readLog: (f) => { reads.push(basename(f)); return readLogFile(f); } });
  t('DS-1707: logs read with other review experts are read again, and the ledger is unchanged', j([reads.sort(), readFileSync(b.usage, 'utf8') === whole]), j([['DS-20.log', 'DS-20.log.round1.gz', 'DS-20.log.round2'], true]));
}

// ---- the review seats a session ran, on its line --------------------------------------------------
{
  const b = batch({ 'DS-7': { key: 'DS-7', lane: 'A', state: 'done' } });
  const seat = (id, content, u) => ({ type: 'assistant', parent_tool_use_id: 'seat1', message: { id, model: OPUS, content, usage: { input_tokens: 3, output_tokens: 5, ...u } } });
  log(b, 'DS-7.log', [spawnEv('v-1', at('16', '08:00'), '4b'), initEv('v-1'),
    call('v1', { type: 'tool_use', id: 'seat1', name: 'Agent', input: { subagent_type: 'lena-code-reviewer', description: 'desk-review abc1234-seat11 correctness', prompt: 'review' } }),
    seat('v2', [{ type: 'tool_use', id: 'r1', name: 'Read', input: {} }], { cache_creation_input_tokens: 900, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 700 }, cache_read_input_tokens: 40 }),
    resultEv('v-1')], at('16', '08:30'));
  await recordAll(b);
  t('DS-2038 AC1: a session\'s line keeps each Claude seat\'s cache writes, cache reads, tool calls and model', j(lines(b)[0].seats),
    j([{ review: 'abc1234-seat11', role: 'correctness', input: 943, output: 5, cache_write: 900, cache_write_1h: 700, cache_read: 40, tool_calls: 1, model: OPUS }]));
}

// ---- the worker logs' sessions against the ledger's ------------------------------------------------
{
  const row = (key, run_costs, from = at('10', '00:00'), until = null) => ({ slug: 'q', key, run_costs, counted: { from, until } });
  const line = (ticket, session, usd, o = {}) => ({ repo: 'q', ticket, session, run: `${session}@x`, usd, ended_at: at('11', '08:00'), ...o });
  const rows = [
    row('DS-1', [{ session: 'same', usd: 1 }, { session: 'more', usd: 2 }, { session: 'less', usd: 3 }, { session: 'twice', usd: 1 }, { session: 'twice', usd: 2 }, { session: 'dead', usd: null }]),
    row('DS-2', [{ session: 'log', usd: 4 }], at('10', '00:00'), at('12', '00:00')),
  ];
  const held = [line('DS-1', 'same', 1, { preflight_usd: 9 }), line('DS-1', 'more', 2.5), line('DS-1', 'less', 2.75), line('DS-1', 'twice', 1), line('DS-1', 'twice', 2, { run: 'twice@y' }), line('DS-1', 'dead', null),
    line('DS-2', 'ledger', 5), line('DS-2', 'cloud', null, { location: 'cloud' }), line('DS-2', 'log', 8, { ticket: 'DS-3' }), line('DS-2', 'later', 7, { ended_at: at('13', '08:00') }), line('DS-1', 'other', 6, { repo: 'r' })];
  const m = U.matchSessions(rows, held);
  t('DS-2036 AC1: sessions in both are matched, a resumed one once, and what differs is not netted away', j(m.both), j({ sessions: 5, unread: 1, log_usd: 9, ledger_usd: 9.25, difference: 0.25, differ: 2, apart_usd: 0.75 }));
  t('DS-2036 AC2: one in the worker logs alone, with its dollars', j(m.log_only), j({ sessions: 1, unread: 0, usd: 4 }));
  t('DS-2036 AC2: one in the ledger alone, a cloud one named; a later round\'s and another ticket\'s or repo\'s are not these tickets\'', j(m.ledger_only), j({ sessions: 2, unread: 1, usd: 5, cloud: 1 }));
  t('DS-2036: with nothing on either side, nothing is matched', j(U.matchSessions([], held).ledger_only.sessions), '0');
}

// ---- the PR a ticket opened after some of its sessions ended -------------------------------------
{
  const b = batch({ 'DS-6': { key: 'DS-6', lane: 'A', state: 'parked' } });
  log(b, 'DS-6.log.round1', [spawnEv('u-1', at('15', '08:00')), initEv('u-1'), resultEv('u-1')], at('15', '08:30'));
  await recordAll(b);
  const q = JSON.parse(readFileSync(b.queue, 'utf8'));
  Object.assign(q.tickets['DS-6'], { state: 'done', result: { pr: 77 } });
  write(b.queue, JSON.stringify(q));
  log(b, 'DS-6.log.round2', [spawnEv('u-2', at('15', '10:00')), initEv('u-2'), resultEv('u-2')], at('15', '10:30'));
  await recordAll(b);
  t('AC6: a session that ended before the PR opened counts to the PR\'s row', j(U.rollup(lines(b)).map((r) => [r.ticket, r.pr, r.sessions])), j([['DS-6', 77, 2]]));
  t('AC1: lines need no ledger lever: the ticket ledger is never written', existsSync(ledgerPaths(b.ledger).events), false);
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
