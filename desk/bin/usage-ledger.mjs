#!/usr/bin/env node
// The usage ledger: one line per ended local worker session, kept in the ticket ledger beside the
// queue (ticket-ledger.mjs, a `session_usage` event on the ticket), so a shipped PR's usage outlives
// the transcripts it was read from. It is not a third source of truth: the line is read from the
// session's worker log (its last result event, worker-cost.mjs logTokenUse) and its start record
// (spawn-worker.sh's phase0-report.mjs spawn-line), and `reconcile` checks it against both the worker
// log and the use cache (cost-cache.mjs use.json, subscription-use.mjs readUse's `sessions`).
//
// Its shape keeps to the token log's boundary (DS-691's costs/tokens.jsonl): repo, batch, ticket,
// session, caller, model and `tokens` { input (fresh input only), output, cache_read, cache_write }, or
// null tokens with `why` where the session's log has no result event, never zero. Beside those:
//   run            the session's id and the time its log first started it, so a session resumed in
//                  another log is another run; one line per ticket and run, written once (AC7)
//   started_at, ended_at, start (fresh | resume | task), start_stage, stage (its last stage marker)
//   finders        the desk-review finder agents it ran, or null with none
//   effort, runner (claude | codex | opencode-go), subscription, login, account
//   windows        the 5-hour and 7-day usage window readings its log holds at its start and its end
//   arms           its pin's trial arms (lever-pin.mjs), null with none; arm_applied whether its start
//                  ran on them, arm_why why not: stage7-text-model, escalation, model-fallback or cloud
//   escalated, escalation   the escalation step a fix try started as (fix-tries.mjs escalationStep)
//   stopped_mid    the session ended part way through a stage: it said neither done nor parked
//   allowance      for a Codex review or start, each Codex login's reading; for an OpenCode Go start,
//                  each Go subscription's: the share of each window its own reading shows used
// A session is ended once its log is moved aside as a round, or its ticket is no longer running.
//
// Ledger figures stay on this computer: they are read here and in the terminal only, never in a PR
// body, a commit message or a Jira comment (tests/test_usage_ledger.mjs checks no such composer reads
// this module).
//
//   node usage-ledger.mjs record                 write this batch's ended sessions' lines
//   node usage-ledger.mjs rollup [--pr <n>]      one JSON row per ticket's PR, every session of the ticket
//                                                in it, those before the PR opened included
//   node usage-ledger.mjs reconcile [--month <YYYY-MM>] [--no-month]  each line of this batch against its worker log,
//                                                and the month's lines against the use reading, within 1%;
//                                                exit 1 naming each session or month that is not, 2 on usage
import { readQueue } from './batch-state.mjs';
import { ranInCloud } from './cloud-worker.mjs';
import { MODEL_BASELINE } from './desk-env.mjs';
import {
  lastStage,
  readLogFile,
  saidDone,
  workerMarkers,
} from './harvest.mjs';
import { codexCalls } from './log-tool-calls.mjs';
import { spawnRecords } from './phase0-report.mjs';
import {
  ledgerOn,
  ledgerTarget,
} from './queue-ledger.mjs';
import {
  LOCK_WAIT_MS,
  append,
  fold,
} from './ticket-ledger.mjs';
import { windowEvents } from './usage-pace.mjs';
import { REVIEW_AGENTS } from './worker-agents.mjs';
import {
  TOKEN_KINDS,
  batchTickets,
  logRound,
  logTokenUse,
  tokenTotal,
  workerLogs,
} from './worker-cost.mjs';
import {
  realpathSync,
  statSync,
} from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CALLER = 'worker';
const START_KINDS = ['fresh', 'resume', 'task'];
export const TOLERANCE = 0.01;
export const GO_PROVIDER = 'opencode-go';
// desk-review's finder seats: every named agent but Bea and the refuter (worker-agents.mjs).
export const FINDERS = REVIEW_AGENTS.filter((a) => !['bea-business-analyst', 'ada-devils-advocate'].includes(a));
export const NO_RESULT_WHY = 'its log has no result event';

const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
const parsed = (t) => t.split('\n').flatMap((l) => { if (!l.trim()) return []; try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } });

// ---- one run -------------------------------------------------------------------------------------
// What one worker log (one run) shows: its session, when it started, its first start's stage, model and
// effort, its tokens, its last stage, the finders it ran, its Codex review calls, and the usage window
// readings it holds first and last.
export function runFacts(logText) {
  const events = parsed(logText);
  const spawn = events.find((d) => d.type === 'desk_spawn') ?? null;
  const init = events.find((d) => d.type === 'system' && d.subtype === 'init') ?? null;
  const result = events.filter((d) => d.type === 'result').at(-1) ?? null;
  const session = text(init?.session_id) ?? text(result?.session_id) ?? text(spawn?.session);
  const started = text(spawn?.at) ?? text(events.find((d) => text(d.timestamp))?.timestamp);
  const use = logTokenUse(logText);
  const tokens = use ? Object.fromEntries(TOKEN_KINDS.map((k) => [k, use[k]])) : null;
  const top = use ? Object.entries(use.models).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] : null;
  const finders = new Set();
  for (const d of events) {
    if (d.type !== 'assistant') continue;
    for (const c of d.message?.content ?? []) if (c?.type === 'tool_use' && FINDERS.includes(c.input?.subagent_type)) finders.add(c.input.subagent_type);
  }
  const readings = windowEvents(logText).map(({ five_hour, seven_day }) => ({ five_hour, seven_day }));
  const said = workerMarkers(logText).map(([k]) => k);
  return {
    session, started, start_stage: text(spawn?.stage), effort: text(spawn?.effort), model: top ?? text(init?.model) ?? (spawn?.model !== 'default' ? text(spawn?.model) : null),
    tokens, stage: lastStage(logText)?.stage ?? null, finders: finders.size ? [...finders].sort() : null,
    codex_calls: codexCalls(logText).length,
    windows: { start: readings[0] ?? null, end: readings.at(-1) ?? null },
    stopped_mid: !saidDone(logText) && !said.includes('AUTOPILOT_PARK'),
  };
}

// The start kind of a run's first start, from its stage as spawn-worker.sh records it: `task` for a
// fix or base try, `resume` for a resumed session, otherwise a fresh one at that stage.
export const startKind = (stage) => (START_KINDS.includes(stage) ? stage : 'fresh');

// Whether a start on a ticket drawn on lever arms ran on them, or why not, for ticket `t` (its queue
// entry) and its start record `rec`: { arms, applied, why }. A ticket with no arms is { arms: null,
// applied: null, why: null }. A start not on the drawn arm: a cloud session (no lever reaches one), an
// escalation step (its own model and effort), a model fallback (the drawn model could not start), or a
// Stage 7 start on a ticket whose worker-model lever drew a model, which ran on another: §3b Worker
// models' text model, where one is set, runs a Stage 7 session whatever the lever drew (pass/start-local.mjs).
export function armOf(t, rec, { cloud = false, startStage = null } = {}) {
  const arms = t?.levers?.arms && typeof t.levers.arms === 'object' && Object.keys(t.levers.arms).length ? { ...t.levers.arms } : null;
  if (!arms) return { arms: null, applied: null, why: null };
  const stage = String(rec?.stage ?? startStage ?? '');
  const drew = text(t.levers.values?.['worker-model']);
  const textModel = /^7\b/.test(stage) && drew != null && drew !== MODEL_BASELINE && rec?.model !== drew;
  const why = cloud ? 'cloud' : rec?.escalate ? 'escalation' : rec?.model_fallback ? 'model-fallback' : textModel ? 'stage7-text-model' : null;
  return { arms, applied: why == null, why };
}

// The start record of a run: the ticket's record for its session started closest to the run's start.
export function recordOf(records, key, session, started) {
  const at = Date.parse(started ?? '');
  const mine = records.filter((r) => r.ticket === key && r.session === session);
  if (!mine.length) return null;
  return mine.reduce((a, r) => (Math.abs(Date.parse(r.at) - at) < Math.abs(Date.parse(a.at) - at) ? r : a));
}

// The runner a start record names: claude, codex, or the OpenCode Go provider for a start through its endpoint.
export const runnerOf = (rec) => (rec?.endpoint?.provider === GO_PROVIDER ? GO_PROVIDER : text(rec?.runner) ?? 'claude');

// The allowance a session's subscriptions show used, from their own readings, or null where it used none
// but Claude: each Codex login's (codex(): [{ login: { name }, reading }], codex-usage.mjs) for a Codex
// review or a Codex start, each Go subscription's (go(): goUsageBySubscription) for a Go start, each
// window the percent used, null with no reading.
const pct = (w) => (w && Number.isFinite(w.used) ? w.used : null);
const allowanceRow = (name, r) => ({ name, five_hour: pct(r?.five_hour), seven_day: pct(r?.seven_day), ...(r && 'monthly' in r ? { monthly: pct(r.monthly) } : {}), at: r?.at ?? null });
export function allowanceOf({ runner, subscription, codexCalls: calls }, { codex, go }) {
  const out = {};
  if (runner === 'codex' || calls > 0) {
    const rows = codex().filter((x) => runner !== 'codex' || !subscription || x.login?.name === subscription);
    out.codex = rows.map((x) => allowanceRow(x.login?.name ?? null, x.reading));
  }
  if (runner === GO_PROVIDER) out[GO_PROVIDER] = go().map((x) => allowanceRow(x.login?.name ?? null, x.reading));
  return Object.keys(out).length ? out : null;
}

// One ended run's line. `file` is its worker log, `t` its ticket's queue entry, `rec` its start record,
// `login` its login ({ name, account }), `readers` the allowance readers (allowanceOf).
export function sessionLine({ repo, batch, t, file, logText, rec, login, endedAt, readers }) {
  const f = runFacts(logText);
  const session = f.session ?? basename(file);
  const startStage = text(rec?.stage) ?? f.start_stage;
  const runner = runnerOf(rec);
  const arm = armOf(t, rec, { startStage });
  return {
    v: 1, repo, batch, ticket: t.key, session, run: `${session}@${f.started ?? 'unknown'}`, started_at: f.started, ended_at: endedAt,
    caller: CALLER, start: startKind(startStage), start_stage: startStage, stage: f.stage, finders: f.finders,
    model: f.model ?? (rec?.model && rec.model !== 'default' ? rec.model : null), effort: text(rec?.effort) ?? f.effort,
    runner, subscription: text(rec?.subscription), login: login?.name ?? null, account: login?.account ?? null,
    tokens: f.tokens, why: f.tokens ? null : NO_RESULT_WHY, windows: f.windows,
    arms: arm.arms, arm_applied: arm.applied, arm_why: arm.why,
    escalated: !!rec?.escalate, escalation: text(rec?.escalate), stopped_mid: f.stopped_mid,
    allowance: allowanceOf({ runner, subscription: text(rec?.subscription), codexCalls: f.codex_calls }, readers),
  };
}

// ---- the writer ------------------------------------------------------------------------------------
// A run is ended once its log is moved aside as a round, or its ticket is not running.
const ended = (file, t) => logRound(file) !== Infinity || t.state !== 'running';

// The login a worker log ran on, { name, account }, from the login file spawn-worker.sh keeps beside it.
async function defaultLogin() {
  const { logLoginDir, loginOf } = await import('./claude-logins.mjs');
  const { claudeAccount } = await import('./logins.mjs');
  return (stateDir, file) => {
    try {
      const l = loginOf(logLoginDir(stateDir, basename(file)));
      return { name: l?.name ?? null, account: (l && claudeAccount(l).email) ?? null };
    } catch { return { name: null, account: null }; }
  };
}
async function defaultReaders() {
  const once = (fn) => { let v; return () => (v ??= (() => { try { return fn(); } catch { return []; } })()); };
  const { codexUsageByLogin } = await import('./codex-usage.mjs');
  const { goUsageBySubscription } = await import('./go-usage.mjs');
  return { codex: once(() => codexUsageByLogin()), go: once(() => goUsageBySubscription()) };
}

// Whether event `ev` is left out of the folded `state`: a run its ticket holds a line for already, or
// any line in a batch the log has never named (its first queue write seeds it, as ask-ledger.mjs holds).
const held = (state, ev) => !Object.hasOwn(state.batches, ev.batch ?? '') || state.ids.includes(ev.id) || state.tickets[ev.key]?.usage?.[ev.data.run] != null;

// Writes a line for every ended run of queue `queue`'s batch that has none, from batch state folder
// `stateDir`, in one append. `on` is the ledger lever. -> the report lines: what could not be written,
// never a figure. Never throws.
export async function recordSessions(stateDir, { queue, on = ledgerOn(), by = 'pass', now = new Date(), loginFor = null, readers = null, waitMs = LOCK_WAIT_MS } = {}) {
  if (!on) return [];
  try {
    const { repoDir, batch } = ledgerTarget(queue);
    const repo = basename(repoDir);
    const state = fold(repoDir);
    const q = readQueue(queue);
    const records = spawnRecords(stateDir);
    const login = loginFor ?? await defaultLogin();
    let rd = readers;
    const lazy = { codex: () => [], go: () => [] };
    const events = [];
    for (const t of batchTickets(q)) {
      // A cloud session leaves no log here and records no usage (its capture is its own ticket).
      if (ranInCloud(t) && !workerLogs(stateDir, t.key, t.added_at).length) continue;
      for (const file of workerLogs(stateDir, t.key, t.added_at)) {
        if (!ended(file, t)) continue;
        let logText = '';
        try { logText = readLogFile(file); } catch { continue; }
        if (!logText.split('\n').some((l) => l.trim() && !l.startsWith('{"type":"desk_preflight"'))) continue;
        const f = runFacts(logText);
        const run = `${f.session ?? basename(file)}@${f.started ?? 'unknown'}`;
        if (state.tickets[t.key]?.usage?.[run]) continue;
        const rec = recordOf(records, t.key, f.session, f.started);
        const needs = runnerOf(rec) !== 'claude' || f.codex_calls > 0;
        if (needs && !rd) rd = await defaultReaders();
        let endedAt = null;
        try { endedAt = new Date(statSync(file).mtimeMs).toISOString(); } catch { /* moved since */ }
        const line = sessionLine({ repo, batch, t, file, logText, rec, login: login(stateDir, file), endedAt, readers: rd ?? lazy });
        events.push({ type: 'session_usage', batch, key: t.key, id: `usage:${t.key}:${run}`, at: endedAt ?? now.toISOString(), data: line });
      }
    }
    if (events.length) append(repoDir, events, { by, waitMs, skip: held });
    return [];
  } catch (e) {
    return [`usage ledger: this batch's session lines could not be written (${String(e?.message ?? e).split('\n')[0]})`];
  }
}

// ---- reading it ------------------------------------------------------------------------------------
// Every line a folded ledger state holds, by ticket then start.
export const readLines = (state) => Object.values(state?.tickets ?? {})
  .flatMap((t) => Object.values(t.usage ?? {}).map(({ at: _, ...l }) => ({ ...l, pr: t.pr ?? null })))
  .sort((a, b) => a.ticket.localeCompare(b.ticket) || String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));

const zero = () => Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0]));
const addTokens = (into, t) => { for (const k of TOKEN_KINDS) into[k] += t[k]; };

// The PR roll-up: one row per ticket that has a PR, every session line of the ticket in it whatever
// its time, so the sessions before the PR opened count to it. Tokens by type, by model, by caller and by
// login; `unknown` counts the sessions whose tokens were not read, left out of the sums, never zero.
// With `pr`, only that PR's rows.  -> [{ repo, ticket, pr, sessions, unknown, tokens, by_model, by_caller, by_login }]
export function rollup(state, { pr = null } = {}) {
  const rows = new Map();
  for (const l of readLines(state)) {
    if (l.pr == null || (pr != null && l.pr !== pr)) continue;
    const k = `${l.ticket}#${l.pr}`;
    const r = rows.get(k) ?? { repo: l.repo, ticket: l.ticket, pr: l.pr, sessions: 0, unknown: 0, tokens: zero(), by_model: {}, by_caller: {}, by_login: {} };
    rows.set(k, r);
    r.sessions += 1;
    if (!l.tokens) { r.unknown += 1; continue; }
    addTokens(r.tokens, l.tokens);
    for (const [map, name] of [[r.by_model, l.model ?? 'unknown'], [r.by_caller, l.caller], [r.by_login, l.login ?? 'default']]) {
      map[name] ??= zero();
      addTokens(map[name], l.tokens);
    }
  }
  return [...rows.values()];
}

// ---- reconciliation ---------------------------------------------------------------------------------
const within = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(a, b);

// Each line against its run's worker log now, and the month's lines against the use reading, in tokens
// of every type. `logs` maps a line's run to its worker log's text (a run with none is not checked).
// `use` is a readUse reading for `month` ({ year, month }); its sessions of the lines' repos run by a
// worker are the month's use total. -> { ok, sessions: [{ ticket, session, run, ledger, log }], month:
// { ledger, use } | null, problems: [line] }, each problem naming the session or month and both totals.
export function reconcile({ lines, logs = new Map(), use = null, month = null, tolerance = TOLERANCE }) {
  const problems = [];
  const sessions = [];
  for (const l of lines) {
    const text = logs.get(l.run);
    if (text == null) continue;
    const got = logTokenUse(text);
    const log = got ? tokenTotal(got) : null;
    const ledger = l.tokens ? tokenTotal(l.tokens) : null;
    sessions.push({ ticket: l.ticket, session: l.session, run: l.run, ledger, log });
    if (ledger == null && log == null) continue;
    if (ledger == null || log == null || !within(ledger, log, tolerance)) {
      problems.push(`session ${l.session} (${l.ticket}, run ${l.run}): ledger ${ledger ?? 'unread'} tokens, worker log ${log ?? 'unread'} tokens, more than ${tolerance * 100}% apart`);
    }
  }
  let m = null;
  if (use && month) {
    const inMonth = (iso) => { const d = new Date(iso ?? NaN); return d.getUTCFullYear() === month.year && d.getUTCMonth() + 1 === month.month; };
    const repos = new Set(lines.map((l) => l.repo));
    const ledger = lines.filter((l) => l.tokens && inMonth(l.ended_at ?? l.started_at)).reduce((n, l) => n + tokenTotal(l.tokens), 0);
    const total = Object.values(use.sessions ?? {}).filter((s) => s.caller === CALLER && repos.has(s.slug)).reduce((n, s) => n + tokenTotal(s), 0);
    m = { ledger, use: total };
    if (!within(ledger, total, tolerance)) {
      problems.push(`month ${month.year}-${String(month.month).padStart(2, '0')}: ledger ${ledger} tokens, subscription use reading ${total} worker tokens, more than ${tolerance * 100}% apart`);
    }
  }
  return { ok: problems.length === 0, sessions, month: m, problems };
}

// The worker logs of queue `queue`'s batch by run, for reconcile.
export function logsByRun(stateDir, queue) {
  const out = new Map();
  for (const t of batchTickets(readQueue(queue))) {
    for (const file of workerLogs(stateDir, t.key)) {
      let logText = '';
      try { logText = readLogFile(file); } catch { continue; }
      const f = runFacts(logText);
      out.set(`${f.session ?? basename(file)}@${f.started ?? 'unknown'}`, logText);
    }
  }
  return out;
}

// ---- CLI -------------------------------------------------------------------------------------------
const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const USAGE = 'usage: usage-ledger.mjs record | rollup [--pr <n>] | reconcile [--month <YYYY-MM>] [--no-month]';
  const [cmd, ...args] = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1] ?? ''; };
  try {
    const E = await import('./desk-env.mjs');
    const queue = E.queueFile();
    const { repoDir, batch } = ledgerTarget(queue);
    if (cmd === 'record') {
      const lines = await recordSessions(E.stateDir(), { queue, on: true, by: 'usage-ledger.mjs' });
      for (const l of lines) console.error(l);
      process.exit(lines.length ? 1 : 0);
    } else if (cmd === 'rollup') {
      const pr = opt('--pr') == null ? null : Number(opt('--pr'));
      if (pr != null && !Number.isInteger(pr)) { console.error(USAGE); process.exit(2); }
      for (const r of rollup(fold(repoDir), { pr })) console.log(JSON.stringify(r));
    } else if (cmd === 'reconcile') {
      const m = opt('--month') ?? new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) { console.error(USAGE); process.exit(2); }
      const [year, month] = m.split('-').map(Number);
      const all = readLines(fold(repoDir));
      // The use reading takes seconds over every login's transcripts; --no-month leaves it out.
      let use = null, why = '--no-month';
      if (!args.includes('--no-month')) {
        try { use = (await import('./subscription-use.mjs')).readUse({ now: Date.UTC(year, month - 1, 15) }); }
        catch (e) { why = `the use reading failed: ${String(e?.message ?? e).split('\n')[0]}`; }
      }
      const own = all.filter((l) => l.batch === batch);
      const r = reconcile({ lines: all, logs: logsByRun(E.stateDir(), queue), use, month: { year, month } });
      console.log(`usage ledger reconcile ${m}: ${r.sessions.length} of ${own.length} session line(s) in this batch read against their worker logs; month ${r.month ? `ledger ${r.month.ledger} tokens, use reading ${r.month.use} worker tokens` : `not read (${why})`}`);
      for (const p of r.problems) console.log(`  MISMATCH ${p}`);
      process.exit(r.ok ? 0 : 1);
    } else { console.error(USAGE); process.exit(2); }
  } catch (e) {
    console.error(`usage-ledger: ${e.message ?? e}`);
    process.exit(1);
  }
}
