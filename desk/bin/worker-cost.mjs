// Each worker's tokens, cost and wall time, from the result events in its stream-json logs: every
// round's in this batch, since a requeued ticket ran more than once. A worker with a run whose log
// has no result event is unknown, never zero: a killed or still-running worker spent something
// nobody recorded. The figures are what `claude -p` reports (total_cost_usd is notional on a
// subscription), and input counts cache reads and writes as well as fresh input.
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { remember } from './build-memo.mjs';
import { markersIn, saidIn, readLogFile } from './harvest.mjs';
import { cloudWall, ranInCloud, readEnded, CLOUD_COST_UNKNOWN, CLOUD_TOKENS_UNKNOWN, CLOUD_USAGE_WHY } from './cloud-worker.mjs';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { NO_EFFORT } from './desk-env.mjs';
import { archivedOf } from './queue-store.mjs';
import { readQueue } from './batch-state.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { runsScript, resultsIn } from './log-tool-calls.mjs';

export const START_UP = 'start-up';

// API list prices in USD per million tokens, for the current model of each family (Opus 5.5, Sonnet
// 5.5, Haiku 5.5): uncached input, a write to the 5-minute and the 1-hour prompt cache, a cache read,
// and output. Haiku's `over` prices a request whose prompt is past `above` tokens.
export const MODEL_PRICES = {
  opus: { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
  sonnet: { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
  haiku: { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5,
    over: { above: 100000, input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5 } },
};
// The family a model id belongs to (`claude-opus-5-5` is `opus`), or null for one MODEL_PRICES lacks.
export const modelFamily = (model) => Object.keys(MODEL_PRICES).find((f) => String(model ?? '').toLowerCase().includes(f)) ?? null;

// OpenAI's standard API list prices in USD per million tokens for the GPT-6 models Codex runs on
// (developers.openai.com/api/docs/pricing): input, cached input and output, and `long` for a request
// whose input is past `above` tokens.
const GPT6 = (input, read, output) => ({ input, read, output, long: { above: 272000, input: input * 2, read: read * 2, output: output * 1.5 } });
export const CODEX_PRICES = {
  'gpt-6.2-astra': GPT6(8, 0.4, 40),
  'gpt-6.2-sol': GPT6(2, 0.1, 10),
  'gpt-6.1-sol': GPT6(2, 0.1, 10),
  'gpt-6.1-terra': GPT6(1, 0.05, 5),
  'gpt-6-astra': GPT6(10, 1, 50),
  'gpt-6-sol': GPT6(2, 0.2, 10),
  'gpt-6-luna': GPT6(0.1, 0.01, 0.5),
};
// The prices of a Codex model id: a listed id, or one with a suffix after it (`gpt-6.1-sol-high` is
// gpt-6.1-sol), or null.
export const codexPrices = (model) => {
  const m = String(model ?? '').toLowerCase();
  const k = Object.keys(CODEX_PRICES).find((p) => m === p || m.startsWith(`${p}-`));
  return k ? CODEX_PRICES[k] : null;
};

// The Claude ids MODEL_PRICES states its prices for, dated or not. Another version of a family has its own.
const PRICED_CLAUDE = /^claude-(opus|sonnet|haiku)-5-5(?:-\d{8})?$/;

// The prices stated for exactly this model id, or null.
const statedPrices = (model) => MODEL_PRICES[PRICED_CLAUDE.exec(model ?? '')?.[1]] ?? codexPrices(model);
// Each kind of token a price is by, and its name in the tables above.
const PRICE_KEYS = Object.freeze({ input: 'input', cache_read: 'read', cache_write_5m: 'write5m', cache_write_1h: 'write1h', output: 'output' });

// The list prices above as a costs.mjs tariff holds them, whole millionths of a dollar per million tokens
// by kind, or null for a model with none. They carry no date and no tax basis: the caller, who knows when
// they stood and whether tax is on top, adds those.
//   -> { currency, prices, over: { above, prices } | null } | null
export function listPrices(model) {
  const p = statedPrices(model);
  if (!p) return null;
  const micros = (at) => Object.fromEntries(Object.entries(PRICE_KEYS).filter(([, k]) => at[k] != null).map(([kind, k]) => [kind, Math.round(at[k] * 1e6)]));
  const over = p.over ?? p.long;
  return { currency: 'USD', prices: micros(p), over: over ? { above: over.above, prices: micros(over) } : null };
}

// pass.mjs writes one of these into the ticket's log before each spawn: the permissions preflight is
// a claude -p call of its own, outside the worker's session, so its result event is not in the log.
// A null figure is one the preflight did not report. Its time is `at`, not `timestamp`, which
// firstSpawnFromLogs (desk-q-eta.mjs) reads as a worker's start.
const PREFLIGHT_EVENT = 'desk_preflight';
export const preflightLine = ({ usd, turns }, at = new Date()) =>
  `${JSON.stringify({ type: PREFLIGHT_EVENT, total_cost_usd: usd, num_turns: turns, at: at.toISOString() })}\n`;
// Adds a preflight's line to `<KEY>.log`, the log the worker is about to write, so the batch report
// counts it with that run; a failed one goes into the log as it stands, and the next spawn moves it aside
// with that round. A skipped one made no call, so it has no line. A log last written before the ticket
// joined this queue (`addedAt`) is an earlier admission's, and is moved aside first: a log is dated by its
// last write (workerLogs, token-log.mjs unrecorded), so a line added to it would date that spend as this
// admission's. Where that admission's worker still runs (`busy()`), it is left to that worker, whose later
// writes would go to the moved file and be lost. A `resume` carries on the session the log holds, so its
// log is never moved. Returns the log's size, the stall check's starting point: the line is not the
// worker's output.
export function logPreflight(state, key, cost, { addedAt = null, busy = () => false, resume = false } = {}) {
  const log = join(state, 'logs', `${key}.log`);
  mkdirSync(join(state, 'logs'), { recursive: true });
  if (!cost.skipped) {
    if (!resume && existsSync(log) && statSync(log).mtimeMs < Date.parse(addedAt ?? '') && !busy()) E.rotateRound(key, { state });
    appendFileSync(log, preflightLine(cost));
  }
  return existsSync(log) ? statSync(log).size : 0;
}
// Whether log text `text` holds anything but the preflight lines pass.mjs writes before a spawn: the
// spawn's own start line (spawn-worker.sh's desk_spawn), or a session's output, a line of stderr
// included: a worker that ran and died. A fresh round's log
// moved aside before the spawn holds none until spawn-worker.sh reaches its launch (pass/shared.mjs
// neverStarted).
export const workerWrote = (text) => String(text ?? '').split('\n').some((line) => {
  if (!line.trim()) return false;
  try { return JSON.parse(line)?.type !== PREFLIGHT_EVENT; } catch { return true; }
});

// spawn-worker.sh writes one of these into the log before each launch: what the session starts as, on
// which model and at which effort, `default` where it passes neither. Timed by `at` for the same reason.
const SPAWN_EVENT = 'desk_spawn';
export const startFields = ({ stage, model, effort }) => ({ stage: stage || '0', model: model || 'default', effort: effort || NO_EFFORT });
export const spawnEvent = ({ session, ...start }, at = new Date()) =>
  `${JSON.stringify({ type: SPAWN_EVENT, session, ...startFields(start), at: at.toISOString() })}\n`;

// codex-worker.mjs writes one of these into the log as its run ends: what the run used, read from Codex's
// own session log. It is no result event, which the pass reads as how a worker ended. `use` is
// { model, tokens: { input, output, cache_read, cache_write } | null, usd | null, why }, `why` saying why
// the tokens, or the dollars alone, are unknown. With them it says `started`, whether codex ran at all, and
// `end`, how the run ended (codex-worker.mjs exitReason).
const CODEX_USAGE_EVENT = 'desk_codex_usage';
export const codexUsageEvent = (use, at = new Date()) => JSON.stringify({ type: CODEX_USAGE_EVENT, ...use, at: at.toISOString() });
// The one its last start left, or null where that start left none (every Claude worker's).
export function codexUsage(logText) {
  let use = null;
  for (const line of String(logText ?? '').split('\n')) {
    if (!line.includes(CODEX_USAGE_EVENT) && !line.includes(SPAWN_EVENT)) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === SPAWN_EVENT) use = null;
    else if (d?.type === CODEX_USAGE_EVENT) use = d;
  }
  return use;
}

// It writes one of these too for each model that session log names, as it first names it, or one with a null
// model where it named none by the end of the start check's wait (codex-holds.mjs START_LIMIT_MS).
const CODEX_MODEL_EVENT = 'desk_codex_model';
export const codexModelEvent = (model, at = new Date()) => JSON.stringify({ type: CODEX_MODEL_EVENT, model, at: at.toISOString() });
// What a Codex run's log events (runStart's) say of its session: every model it named, whether it had named none
// once that wait was over, and its usage event's `started` and `end`, null while it runs.
export function codexSession(events) {
  const named = events.filter((d) => d.type === CODEX_MODEL_EVENT), models = [...new Set(named.map((d) => d.model).filter((m) => m != null))];
  const use = events.findLast((d) => d.type === CODEX_USAGE_EVENT);
  return { models, silent: named.length > 0 && !models.length, started: use?.started ?? null, end: use?.end ?? null };
}

// What a worker log (one run) says of its own start: its session, when it started and its first start's
// stage, each null unsaid, beside the log's `events` and the `spawn`, `init` and last `result` ones it was read from.
export function runStart(logText) {
  const said = (v) => (typeof v === 'string' && v !== '' ? v : null);
  const events = jsonEvents(logText);
  const spawn = events.find((d) => d.type === SPAWN_EVENT) ?? null;
  const init = events.find((d) => d.type === 'system' && d.subtype === 'init') ?? null;
  const result = events.filter((d) => d.type === 'result').at(-1) ?? null;
  return {
    events, spawn, init, result, session: said(init?.session_id) ?? said(result?.session_id) ?? said(spawn?.session),
    started: said(spawn?.at) ?? said(events.find((d) => said(d.timestamp))?.timestamp), start_stage: said(spawn?.stage),
  };
}

// A run's id: its session and the time its log first started it (runStart's).
export const runId = (f, file) => `${f.session ?? basename(file)}@${f.started ?? 'unknown'}`;

// Whether a worker wrote anything past byte `from` of its log: the lines desk writes there itself (the
// preflight, the start, the memory digest) are not its output, so they never read as it being live.
// Pass the log as read from disk: `from` is a file size, and text decoded from a log holding a byte
// that is not UTF-8 is longer than the file, which would read as output on every pass.
const writtenSince = (log, from) => Buffer.from(log).subarray(from).toString().split('\n')
  .filter((l) => l.trim() && !l.startsWith('{"type":"desk_'));
export const wroteSince = (log, from) => writtenSince(log, from).length > 0;

// Where everything a worker wrote past byte `from` is the harness's tool_progress heartbeat, the call it
// has run longest: { tool, id, secs }. Null where it wrote nothing, or anything else (a partial line
// included), since then the worker is doing more than waiting on one call.
export function heartbeatOnly(log, from) {
  const lines = writtenSince(log, from);
  let longest = null;
  for (const l of lines) {
    let e;
    try { e = JSON.parse(l); } catch { return null; }
    if (e?.type !== 'tool_progress' || !Number.isFinite(e.elapsed_time_seconds)) return null;
    if (!longest || e.elapsed_time_seconds > longest.secs) {
      longest = { tool: e.tool_name ?? 'tool', id: e.parent_tool_use_id ?? e.tool_use_id ?? null, secs: e.elapsed_time_seconds };
    }
  }
  return longest;
}

// Whether everything a worker wrote past byte `from` of its log is waiting: the harness's tool_progress
// heartbeat and its task and thinking-token bookkeeping, a turn of only thinking, a Bash call to
// desk-wait.mjs or with-lock.sh (thinking beside it, never text), or one such call's result. False where
// it wrote nothing, or anything else, a partial line included. A call made before `from` that returns
// after it is one of its own, so the calls are read from the whole log.
const HARNESS_SUBTYPES = new Set(['thinking_tokens', 'task_started', 'task_updated', 'task_notification', 'background_tasks_changed']);
const THINKING = new Set(['thinking', 'redacted_thinking']);
const waitCall = (c) => c?.type === 'tool_use' && c.name === 'Bash'
  && (runsScript(c.input?.command, 'desk-wait.mjs') || runsScript(c.input?.command, 'with-lock.sh'));
export function waitOnly(log, from) {
  const lines = writtenSince(log, from);
  if (!lines.length) return false;
  const waits = new Set();
  for (const l of Buffer.from(log).toString().split('\n')) {
    if (!l.includes('"tool_use"') || !(l.includes('desk-wait') || l.includes('with-lock'))) continue;
    try { for (const c of JSON.parse(l)?.message?.content ?? []) if (waitCall(c)) waits.add(c.id); } catch { /* not a call */ }
  }
  return lines.every((l) => {
    let e;
    try { e = JSON.parse(l); } catch { return false; }
    const content = Array.isArray(e?.message?.content) ? e.message.content : [];
    if (e?.type === 'tool_progress') return true;
    if (e?.type === 'system') return HARNESS_SUBTYPES.has(e.subtype);
    if (e?.type === 'assistant') return content.length > 0 && content.every((c) => waitCall(c) || THINKING.has(c?.type));
    if (e?.type === 'user') {
      const results = resultsIn(e);
      return results.length > 0 && results.length === content.length && results.every((r) => waits.has(r.id));
    }
    return false;
  });
}

// The starts in one log: a fresh session's, and each resume of it.
export function spawnStarts(logText) {
  const starts = [];
  for (const line of logText.split('\n')) {
    if (!line.includes(SPAWN_EVENT)) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === SPAWN_EVENT) starts.push({ stage: d.stage, model: d.model, effort: d.effort });
  }
  return starts;
}

// The last start in one log's bytes (a Buffer), as spawnStarts gives it, or null: read from the end, as
// a log runs to megabytes and only the lines naming a start are decoded.
export function lastSpawnStart(log) {
  for (let at = log.lastIndexOf(SPAWN_EVENT); at >= 0;) {
    const from = log.lastIndexOf(10, at) + 1, end = log.indexOf(10, at);
    const [start] = spawnStarts(log.toString('utf8', from, end < 0 ? log.length : end));
    if (start) return start;
    at = from ? log.lastIndexOf(SPAWN_EVENT, from - 1) : -1;
  }
  return null;
}

// The preflights in one log: how many, the cost of those that reported one, and how many did not.
export function preflightUsage(logText) {
  const p = { n: 0, cost: 0, unknown: 0 };
  for (const line of logText.split('\n')) {
    if (!line.includes(PREFLIGHT_EVENT)) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type !== PREFLIGHT_EVENT) continue;
    p.n += 1;
    if (typeof d.total_cost_usd === 'number') p.cost += d.total_cost_usd;
    else p.unknown += 1;
  }
  return p;
}

// Adds one stage's tokens into a Map of stages by name, keeping the order they were first reached.
const addStage = (stages, name, input, output) => {
  const s = stages.get(name) ?? { name, input: 0, output: 0 };
  s.input += input;
  s.output += output;
  stages.set(name, s);
};

// One log's tokens per stage, or null when no assistant event carries usage. claude -p writes one
// assistant event per content block, each repeating its message's usage, so a message counts once,
// in the stage it was in when it ended: a message that prints a stage marker opens that stage. The
// usage on those events has the full input but only an early snapshot of the output; the final
// output is on the message's message_delta stream event, which only a log written with partial
// messages on has. Workers now run without them, so the snapshot stands in there, as it always has
// for subagents' messages, which count in the stage that called them. The run's total output comes
// from its result event (logUsage), which is exact either way. `first` is the first model call's input (fresh, cache writes and cache
// reads), the prompt the worker starts on.
export function stageUsage(logText) {
  let stage = START_UP;
  const msgs = messageUsage(logText, (d) => {
    for (const c of d.message?.content ?? []) {
      const said = saidIn(c);
      if (said == null) continue;
      for (const [k, v] of markersIn([said])) if (k === 'AUTOPILOT_STAGE' && v.trim()) stage = v.trim().replace(/\s+/g, ' ');
    }
    return stage;
  });
  if (!msgs.size) return null;
  const stages = new Map();
  for (const m of msgs.values()) addStage(stages, m.tag, m.input, m.output);
  const first = [...msgs.values()].find((m) => m.main) ?? msgs.values().next().value;
  return { first: first.input, stages: [...stages.values()] };
}

// One assistant line's cache writes by how long they are kept, by the split its usage reports; without one
// they go under the TTL the line asked for, the 1-hour one where it names none.  -> { w5m, w1h }
export function cacheWrites(d) {
  const n = (v) => Number(v) || 0;
  const { cache_creation: split, cache_creation_input_tokens: write } = d.message.usage;
  if (split) return { w5m: n(split.ephemeral_5m_input_tokens), w1h: n(split.ephemeral_1h_input_tokens) };
  return d.promptCacheRequested === '5m' ? { w5m: n(write), w1h: 0 } : { w5m: 0, w1h: n(write) };
}

// One log's model messages, each once (stageUsage, seat-usage.mjs): input is fresh input plus cache
// writes and cache reads, output the message's final output where its message_delta is logged, else
// the most any of its events reports. `tagOf(d)` is called on every assistant event in order and
// names what the message counts toward; a message it tags undefined is left out. cache_write and
// cache_read are parts of input, and cache_write_1h the part of cache_write kept for an hour (cacheWrites).
//   -> Map(message id -> { tag, model, input, output, cache_write, cache_write_1h, cache_read, main })
export function messageUsage(logText, tagOf) {
  const n = (v) => Number(v) || 0;
  const msgs = new Map();
  const finalOut = new Map();
  for (const line of logText.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'stream_event' && d.event?.type === 'message_delta' && d.api_message_id && d.event.usage) {
      finalOut.set(d.api_message_id, n(d.event.usage.output_tokens));
      continue;
    }
    if (d?.type !== 'assistant') continue;
    const tag = tagOf(d);
    const u = d.message?.usage;
    if (!u || tag === undefined) continue;
    const id = d.message?.id ?? `line-${msgs.size}`;
    const cache_write = n(u.cache_creation_input_tokens);
    const cache_read = n(u.cache_read_input_tokens);
    msgs.set(id, {
      tag,
      model: d.message.model ?? null,
      input: n(u.input_tokens) + cache_write + cache_read,
      output: Math.max(msgs.get(id)?.output ?? 0, n(u.output_tokens)),
      cache_write,
      cache_write_1h: cacheWrites(d).w1h,
      cache_read,
      main: !d.parent_tool_use_id,
    });
  }
  for (const [id, m] of msgs) if (finalOut.has(id)) m.output = finalOut.get(id);
  return msgs;
}

// One result event's tokens by kind. Tokens come from modelUsage, which counts subagents' calls as
// the cost does; `usage` is the fallback for a result event without it.
export function resultTokens(d) {
  const n = (v) => Number(v) || 0;
  const models = Object.values(d.modelUsage ?? {});
  const sum = (k) => models.reduce((s, m) => s + n(m[k]), 0);
  return models.length
    ? { uncached: sum('inputTokens'), cacheWrite: sum('cacheCreationInputTokens'), cacheRead: sum('cacheReadInputTokens'), output: sum('outputTokens') }
    : { uncached: n(d.usage?.input_tokens), cacheWrite: n(d.usage?.cache_creation_input_tokens), cacheRead: n(d.usage?.cache_read_input_tokens), output: n(d.usage?.output_tokens) };
}

// The last result event of a log, or of a `claude -p --output-format json` reply, or null when it has none.
export function lastResult(logText) {
  let last = null;
  for (const line of String(logText ?? '').split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'result') last = d;
  }
  return last;
}

// One log's tokens by kind from its last result event, or null when it has none.
export function logTokens(logText) {
  const last = lastResult(logText);
  return last && resultTokens(last);
}

// A ticket's token use as its per-ticket row records it (phase0-report.mjs ticketRows `tokens`), and a
// cloud session's in the same shape (noTokens(CLOUD_USAGE_WHY)): fresh input, output, cache reads and
// cache writes, the model that ran most of them, and `why` the figures are null, or null when every one
// was read. A figure never read is null with its reason, never 0.
export const TOKEN_KINDS = ['input', 'output', 'cache_read', 'cache_write'];
export const tokenTotal = (t) => TOKEN_KINDS.reduce((n, k) => n + t[k], 0);
export const NO_RUN_WHY = 'no worker has run for it';
export const NO_RESULT_WHY = 'a run left no result event in its log';
export const noTokens = (why) => ({ input: null, output: null, cache_read: null, cache_write: null, model: null, why });
const MODEL_USAGE_KEYS = { input: 'inputTokens', output: 'outputTokens', cache_read: 'cacheReadInputTokens', cache_write: 'cacheCreationInputTokens' };
const MODEL_USAGE_KINDS = Object.values(MODEL_USAGE_KEYS);
// One log's tokens by model and kind, from its last result event's modelUsage, or a Codex run's from its
// usage event (codexUsage), or null when it has none.
//   -> { <model id>: { input, output, cache_read, cache_write } } | null
export function modelTokens(logText) {
  const codex = codexUsage(logText);
  if (codex) return codex.tokens && codex.model ? { [codex.model]: codex.tokens } : null;
  const last = lastResult(String(logText ?? ''));
  if (!last?.modelUsage || !Object.keys(last.modelUsage).length) return null;
  return Object.fromEntries(Object.entries(last.modelUsage).map(([m, u]) => [m, Object.fromEntries(TOKEN_KINDS.map((k) => [k, Number(u?.[MODEL_USAGE_KEYS[k]]) || 0]))]));
}
// One log's token use from its last result event, or a Codex run's from its usage event (codexUsage), with
// each model's tokens, or null when it has none.
//   -> { input, output, cache_read, cache_write, models: { <model id>: tokens } }
export function logTokenUse(logText) {
  const codex = codexUsage(logText);
  if (codex) return codex.tokens && { ...codex.tokens, models: codex.model ? { [codex.model]: tokenTotal(codex.tokens) } : {} };
  const last = lastResult(logText);
  if (!last) return null;
  const t = resultTokens(last);
  const models = Object.fromEntries(Object.entries(last.modelUsage ?? {})
    .map(([m, u]) => [m, MODEL_USAGE_KINDS.reduce((s, k) => s + (Number(u?.[k]) || 0), 0)]));
  return { input: t.uncached, output: t.output, cache_read: t.cacheRead, cache_write: t.cacheWrite, models };
}
// A ticket's runs' logTokenUse readings added into one record, a run with no result event null.
export function tokenRecord(runs) {
  if (!runs.length) return noTokens(NO_RUN_WHY);
  if (runs.some((r) => !r)) return noTokens(NO_RESULT_WHY);
  const sum = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  const models = {};
  for (const r of runs) {
    for (const k of TOKEN_KINDS) sum[k] += r[k];
    for (const [m, n] of Object.entries(r.models)) models[m] = (models[m] ?? 0) + n;
  }
  const model = Object.entries(models).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  return { ...sum, model, why: null };
}

// ---- a run's cost by token kind ---------------------------------------------------------------------
export const SPLIT_KINDS = Object.freeze(Object.keys(PRICE_KEYS));
const eachKind = (of) => Object.fromEntries(SPLIT_KINDS.map((k) => [k, of(k)]));
// Tokens by kind `t` at the prices `p` (an entry of the tables above), in dollars by kind; and a by-kind record's sum.
export const kindUsd = (p, t) => eachKind((k) => (t[k] ? (t[k] * p[PRICE_KEYS[k]]) / 1e6 : 0));
export const sumKinds = (x) => SPLIT_KINDS.reduce((n, k) => n + x[k], 0);

// Each model's cache writes in a log whose lifetime its usage records, each message once.
//   -> Map(model -> { w5m, w1h })
function recordedWrites(logText) {
  const byId = new Map();
  for (const d of jsonEvents(logText)) {
    if (d.type === 'assistant' && d.message?.usage?.cache_creation) byId.set(d.message.id ?? `line-${byId.size}`, { model: d.message.model, ...cacheWrites(d) });
  }
  const out = new Map();
  for (const { model, w5m, w1h } of byId.values()) {
    const had = out.get(model) ?? { w5m: 0, w1h: 0 };
    out.set(model, { w5m: had.w5m + w5m, w1h: had.w1h + w1h });
  }
  return out;
}
// `total` cache writes by lifetime, from the messages' `said`, and the rest `unsaid`. Messages holding more
// than the total cannot say which of it was which, unless they were all one lifetime.
function byLifetime(total, { w5m, w1h }) {
  if (w5m + w1h <= total) return { w5m, w1h, unsaid: total - w5m - w1h };
  if (!w1h) return { w5m: total, w1h: 0, unsaid: 0 };
  return w5m ? { w5m: 0, w1h: 0, unsaid: total } : { w5m: 0, w1h: total, unsaid: 0 };
}

// The prices of a run's tokens `t` on `model`, or null where none are known. A model listed at one price has
// its own. Another version of a listed family may have other prices, and one priced by request size may have
// been charged either, so those are taken only where they come to the dollars the run `recorded` for the
// model, its `unsaid` cache writes all at one lifetime or the other.
const SAME_USD = 0.01;
function runPrices(model, t, unsaid, recorded) {
  const stated = statedPrices(model);
  const p = stated ?? MODEL_PRICES[modelFamily(model)];
  if (!p) return null;
  const large = p.over ?? p.long;
  if (stated && !large) return p;
  const matches = (x) => ['cache_write_5m', 'cache_write_1h'].some((k) => Math.abs(sumKinds(kindUsd(x, { ...t, [k]: t[k] + unsaid })) - recorded) <= SAME_USD * recorded);
  return [p, large].find((x) => x && matches(x)) ?? null;
}

// One log's cost by token kind, each model's tokens at its own list prices, or null when its tokens by model
// were not read. A cache write whose lifetime the log does not record is in `no_lifetime`, and every token on
// a model with no known price in `no_price`: counted, never priced.
//   -> { tokens: { <kind>: n }, usd: { <kind>: n }, no_lifetime, no_price: { tokens, models } }
export function costSplit(logText) {
  const byModel = modelTokens(logText);
  if (!byModel) return null;
  const codex = codexUsage(logText);
  const usage = codex ? null : lastResult(logText).modelUsage;
  const said = recordedWrites(logText);
  // A message names its model without the context size the result's id may carry (`claude-opus-5-6[1m]`).
  const writesOf = (model) => {
    const bare = model.replace(/\[.*\]$/, '');
    return said.get(model) ?? (Object.hasOwn(byModel, bare) ? null : said.get(bare)) ?? { w5m: 0, w1h: 0 };
  };
  return addSplits(Object.entries(byModel).filter(([, t]) => tokenTotal(t)).map(([model, t]) => {
    const { w5m, w1h, unsaid } = byLifetime(t.cache_write, writesOf(model));
    const tokens = { input: t.input, cache_read: t.cache_read, cache_write_5m: w5m, cache_write_1h: w1h, output: t.output };
    const p = runPrices(model, tokens, unsaid, codex ? codex.usd : usage[model].costUSD);
    return p ? { tokens, usd: kindUsd(p, tokens), no_lifetime: unsaid, no_price: { tokens: 0, models: [] } }
      : { tokens: eachKind(() => 0), usd: eachKind(() => 0), no_lifetime: 0, no_price: { tokens: tokenTotal(t), models: [model] } };
  }));
}
// Splits (costSplit's) added up, or null where any was not read.
export function addSplits(splits) {
  if (splits.some((s) => !s)) return null;
  const sum = (of) => splits.reduce((n, s) => n + of(s), 0);
  return { tokens: eachKind((k) => sum((s) => s.tokens[k])), usd: eachKind((k) => sum((s) => s.usd[k])), no_lifetime: sum((s) => s.no_lifetime),
    no_price: { tokens: sum((s) => s.no_price.tokens), models: [...new Set(splits.flatMap((s) => s.no_price.models))].sort() } };
}

// One log (one worker process), or null when it has no result event. A process that is woken again
// after its turn ends writes a result event per turn: cost and modelUsage in each are running totals
// for the session, so they come from the last one, and only duration_ms, which is per turn, is
// summed.
export function logUsage(logText) {
  let last = null;
  let ms = 0;
  for (const line of logText.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type !== 'result') continue;
    last = d;
    ms += Number(d.duration_ms) || 0;
  }
  if (!last) return null;
  const t = resultTokens(last);
  return { input: t.uncached + t.cacheWrite + t.cacheRead, output: t.output, cost: Number(last.total_cost_usd) || 0, ms };
}

// The worker logs in a state dir's logs folder, by ticket key. The folder holds every ticket's, thousands of
// them, so one build (build-memo.mjs) lists it once however many tickets it asks about; outside a build each
// call lists it.
const logNames = (stateDir) => remember(['worker log names', stateDir], () => {
  const by = new Map();
  let names = [];
  try { names = readdirSync(join(stateDir, 'logs')); } catch { return by; }
  for (const n of names) {
    const key = WORKER_LOG.exec(n)?.[1];
    if (key == null) continue;
    if (by.has(key)) by.get(key).push(n); else by.set(key, [n]);
  }
  return by;
});

// A ticket's logs in this batch: the current `<KEY>.log` and every round a respawn or requeue moved
// aside (`<KEY>.log.round<n>`, gzipped or not), less
// any last written before the ticket joined this queue (`added_at`): the logs directory outlives a
// batch, so an earlier batch's rounds of the same ticket are still there. `until`, given, leaves out those
// last written from then on (shipments.mjs, a ticket that merged more than once).
export function workerLogs(stateDir, key, since = null, until = null) {
  const dir = join(stateDir, 'logs');
  const from = since ? Date.parse(since) : NaN;
  const to = until ? Date.parse(until) : NaN;
  const within = (at) => !(at < from) && !(at >= to);
  return (logNames(stateDir).get(String(key)) ?? [])
    .map((n) => join(dir, n))
    .filter((f) => { try { return (Number.isNaN(from) && Number.isNaN(to)) || within(statSync(f).mtimeMs); } catch { return false; } });
}

// A log holding nothing but preflights: the spawn after them was refused, so no worker ran in it. A
// line of stderr is a worker that ran and died, so it is a run.
export const preflightOnly = (text) => text.split('\n').every((l) => {
  if (!l.trim()) return true;
  try { return JSON.parse(l)?.type === PREFLIGHT_EVENT; } catch { return false; }
});

// -> { key, runs, unknown, usage, preflight, first, stages, sessions, tokens } for a queue ticket with a
// log, or null for one no worker ran. `tokens` is tokenRecord's, every run's added up. `unknown` counts the runs with no result event; any at all leaves `usage`
// null. `preflight` is every preflight's `{ n, cost, unknown }`, apart from `usage`. `first` and `stages`
// add every run's up, a stage seen in two runs once, and are null when any run's log has no
// assistant usage at all. `sessions` is each run's `{ starts, cost }`: a run is one session, so one
// log, and `starts` is empty for a log written before starts were recorded.
// A cloud worker writes no log here and nothing reports its tokens or cost: its row is its session
// URL and its wall time from session start to PR (`cloud`), and its usage stays null. Its one session
// starts at Stage 0 with no model or effort passed, which is what startFields gives for nothing.
// A worker log's file name, any ticket's: the current `<KEY>.log` or a round moved aside, gzipped or not.
// Its groups are the key and the round (none for the current log).
export const WORKER_LOG = /^(.+)\.log(?:\.round(\d+)(?:\.gz)?)?$/;
// A log's place in a ticket's round order: `.round<n>` by n, the current log last.
export const logRound = (f) => { const m = String(f).match(/\.log\.round(\d+)(\.gz)?$/); return m ? Number(m[1]) : Infinity; };

// A review try on its PR runs here and logs here: those runs are added to the same row, their
// usage the row's usage, with the cloud session kept first (`cloud: true`, no cost).
export function ticketCost(stateDir, ticket) {
  const local = localCost(stateDir, ticket);
  // A ticket moved local after its session went idle keeps that session's row, pinned or not (ranInCloud).
  if (!(ranInCloud(ticket) && ticket.cloud)) return local;
  const session = { starts: [startFields({})], cost: null, cloud: true };
  const cloud = { url: ticket.cloud.url ?? null, ms: cloudWall(ticket.cloud) };
  // The session's tokens as recorded when it ended, else as they read now: either way unread, so the
  // ticket's are too, whatever its local runs recorded.
  const tokens = readEnded(stateDir).get(ticket.cloud.session)?.usage ?? noTokens(CLOUD_USAGE_WHY);
  if (!local) {
    return { key: ticket.key, runs: 1, unknown: 0, usage: null, preflight: { n: 0, cost: 0, unknown: 0 }, first: null, stages: null,
      sessions: [session], cloud, tokens };
  }
  return { ...local, runs: local.runs + 1, sessions: [session, ...local.sessions], cloud, tokens };
}

function localCost(stateDir, ticket) {
  const logs = workerLogs(stateDir, ticket.key, ticket.added_at, ticket.counted_until).sort((a, b) => logRound(a) - logRound(b));
  if (!logs.length) return null;
  const total = { input: 0, output: 0, cost: 0, ms: 0 };
  const preflight = { n: 0, cost: 0, unknown: 0 };
  let runs = 0;
  let unknown = 0;
  let first = 0;
  let stagesKnown = true;
  const stages = new Map();
  const sessions = [];
  const readings = [];
  for (const f of logs) {
    let text = '';
    try { text = readLogFile(f); } catch { /* unreadable: unknown */ }
    const p = preflightUsage(text);
    for (const k of Object.keys(preflight)) preflight[k] += p[k];
    // Nothing but preflights: the spawn after them was refused, so no worker ran in it.
    if (p.n && !workerWrote(text)) continue;
    runs += 1;
    const s = stageUsage(text);
    if (!s) stagesKnown = false;
    else {
      first += s.first;
      for (const st of s.stages) addStage(stages, st.name, st.input, st.output);
    }
    const u = logUsage(text);
    sessions.push({ starts: spawnStarts(text), cost: u?.cost ?? null });
    readings.push(logTokenUse(text));
    if (!u) { unknown += 1; continue; }
    for (const k of Object.keys(total)) total[k] += u[k];
  }
  return {
    key: ticket.key, runs, unknown, usage: unknown ? null : total, preflight,
    first: stagesKnown ? first : null, stages: stagesKnown ? [...stages.values()] : null, sessions, tokens: tokenRecord(readings),
  };
}

// The dollars one log's run cost, from runStart's reading of it and codexUsage's. A result event that names no
// cost is unknown, never zero, and so is a log whose last start ended with none: the earlier start's total
// leaves out what it spent.
export function runDollars({ events, result }, codex) {
  if (codex) return codex.usd;
  return Number.isFinite(result?.total_cost_usd) && events.lastIndexOf(result) > events.findLastIndex((d) => d.type === SPAWN_EVENT) ? result.total_cost_usd : null;
}

// The time one Claude log's `events` took, or null where any start or woken turn left no result event that
// says its own: unlike the dollars, a killed one's time is in no later total.
function runTime(events) {
  let ms = null, open = false;
  for (const d of events) {
    if (d.type === SPAWN_EVENT && open) return null;
    if (d.type === SPAWN_EVENT || (d.type === 'system' && d.subtype === 'init')) open = true;
    if (d.type !== 'result') continue;
    if (!Number.isFinite(d.duration_ms)) return null;
    ms += d.duration_ms;
    open = false;
  }
  return open ? null : ms;
}

// What a ticket took in all: the dollars and the time of every run, with failed runs, retries and each
// preflight in them. Either is null where any part was not recorded, `why` saying what, never the sum of the
// rest. `model` is the one that ran most of its tokens.
// With `from`, an ISO time, only the runs started from then on.
//   -> { runs, usd, ms, model, why: [<reason>] }
export function taskCost(stateDir, ticket, { from = null } = {}) {
  if (ranInCloud(ticket) && ticket.cloud) return { runs: 1, usd: null, ms: null, model: null, why: ['cloud_run'] };
  const why = new Set(), readings = [];
  let usd = 0, ms = 0;
  for (const f of workerLogs(stateDir, ticket.key, ticket.added_at, ticket.counted_until)) {
    let text;
    try { text = readLogFile(f); } catch { why.add('log_unreadable'); readings.push(null); continue; }
    const run = runStart(text), codex = codexUsage(text);
    if (from && !(Date.parse(run.started) >= Date.parse(from))) continue;
    const p = preflightUsage(text);
    usd += p.cost;
    if (p.unknown) why.add('preflight_cost_unknown');
    if (p.n && !workerWrote(text)) continue;
    readings.push(logTokenUse(text));
    // A Codex run logs no turn times, and only its last start's use.
    const spent = codex && spawnStarts(text).length > 1 ? null : runDollars(run, codex);
    const took = codex ? Date.parse(codex.at) - Date.parse(run.spawn?.at) : runTime(run.events);
    if (Number.isFinite(spent)) usd += spent; else why.add('run_cost_unknown');
    if (Number.isFinite(took)) ms += took; else why.add('run_time_unknown');
  }
  if (!readings.length) why.add('no_run');
  const known = !why.size;
  return { runs: readings.length, usd: known ? usd : null, ms: known ? ms : null, model: tokenRecord(readings).model, why: [...why].sort() };
}

const tokens = (n) => n.toLocaleString('en-US');
const usd = (n) => `$${n.toFixed(2)}`;
export function wallTime(ms) {
  const s = Math.round(ms / 1000);
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}h ${two(m)}m` : `${m}m ${two(sec)}s`;
}

// The report's table, one row per worker and a total row. The total adds the known rows only and
// says how many it left out, so an unknown row never reads as a zero inside it.
export function costTable(rows) {
  const known = rows.filter((r) => r.usage);
  const sum = { input: 0, output: 0, cost: 0, ms: 0 };
  for (const r of known) for (const k of Object.keys(sum)) sum[k] += r.usage[k];
  const noPre = { n: 0, cost: 0, unknown: 0 };
  const pre = { ...noPre };
  for (const r of known) for (const k of Object.keys(pre)) pre[k] += (r.preflight ?? noPre)[k];
  const firstOf = (r) => (r.first == null ? 'unknown' : tokens(r.first));
  // A preflight with no result is unknown, never a zero: it is named beside the known ones' cost.
  const preOf = (p = noPre) => (!p.n ? 'none' : p.unknown === p.n ? 'unknown'
    : `${usd(p.cost)}${p.unknown ? ` + ${p.unknown} unknown` : ''}`);
  const cells = (r, u, p = r.preflight ?? noPre) => [r.key, String(r.runs), tokens(u.input), tokens(u.output), usd(u.cost + p.cost), preOf(p), wallTime(u.ms), firstOf(r)];
  // Tokens a cloud session never reports, and its cost: unknown (cloud), never $0.
  const NR = CLOUD_TOKENS_UNKNOWN;
  // A cloud row with nothing local: nothing in it was reported. One with a local run, or a local
  // preflight alone, shows what was.
  const cloudOnly = (r) => Boolean(r.cloud) && !r.usage && !(r.sessions ?? []).some((x) => !x.cloud);
  const table = rows.map((r) => (cloudOnly(r) ? [r.key, String(r.runs), NR, NR, CLOUD_COST_UNKNOWN, 'none', r.cloud.ms == null ? 'no PR yet' : wallTime(r.cloud.ms), NR]
    : r.usage ? cells(r, r.usage)
      : [r.key, String(r.runs), 'unknown', 'unknown', 'unknown', preOf(r.preflight), 'unknown', firstOf(r)]));
  const firstKnown = rows.filter((r) => r.first != null);
  table.push(cells({ key: 'total', runs: rows.reduce((n, r) => n + r.runs, 0), first: firstKnown.length ? firstKnown.reduce((n, r) => n + r.first, 0) : null }, sum, pre));
  const head = ['worker', 'runs', 'input tokens', 'output tokens', 'cost', 'preflight', 'wall time', 'first-turn input'];
  const width = head.map((h, i) => Math.max(h.length, ...table.map((row) => row[i].length)));
  const line = (row) => `  ${row.map((c, i) => (i < 2 ? c.padEnd(width[i]) : c.padStart(width[i]))).join('  ')}`.trimEnd();
  // Each worker's sessions sit under its row, then its stages in the order its runs reached them.
  const startOf = (s) => `start ${s.stage}, model ${s.model}, effort ${s.effort}`;
  const sessionLines = (r) => (r.sessions ?? []).map((s) =>
    `      session: ${s.starts.length ? s.starts.map(startOf).join('; ') : 'start, model and effort not recorded'}: ${s.cloud ? CLOUD_COST_UNKNOWN : s.cost == null ? 'cost unknown' : usd(s.cost)}`);
  const stageLines = (r) => {
    const url = r.cloud ? [`      cloud session: ${r.cloud.url ?? 'unknown'}`] : [];
    if (cloudOnly(r)) return url;
    if (!r.stages) return [...url, '      stages: unknown (no usage in the log)'];
    const w = Math.max(...r.stages.map((s) => s.name.length));
    const wi = Math.max(...r.stages.map((s) => tokens(s.input).length));
    return [...url, ...r.stages.map((s) => `      ${s.name.padEnd(w)}  ${tokens(s.input).padStart(wi)} in  ${tokens(s.output)} out`)];
  };
  const out = [`WORKER COST — ${rows.length} worker(s); input counts cache reads and writes, cost is as claude -p reports it and includes the permissions preflights before each spawn, which the preflight column shows apart, wall time is the time inside the worker's turns (a cloud worker's runs from session start to its PR), first-turn input is the prompt each run started on, each session line gives a run's start stage, model, effort (default where none was passed) and cost before its preflight, and each worker's stages list the tokens from one stage marker to the next (${START_UP} is before the first)`, line(head)];
  for (const [i, row] of table.entries()) {
    const r = rows[i];
    out.push(`${line(row)}${r && !r.usage && !cloudOnly(r) ? `   (${r.unknown} of ${r.runs} run(s) with no result event in the log)` : ''}`);
    if (r) out.push(...sessionLines(r), ...stageLines(r));
  }
  const notes = [];
  const cloud = rows.filter(cloudOnly).length;
  const partly = rows.filter((r) => r.cloud && r.usage).length;
  const leftFirst = rows.length - cloud - firstKnown.length;
  if (leftFirst) notes.push(`first-turn input leaves out ${leftFirst} worker(s) with no usage`);
  if (cloud) notes.push(`${cloud} cloud worker(s) not counted, ${CLOUD_COST_UNKNOWN}: Claude Code does not report a cloud session's tokens or cost, and no OpenTelemetry collector is set up for one`);
  if (partly) notes.push(`${partly} cloud worker(s) counted for their local review runs only, not their cloud session`);
  const left = rows.length - cloud - known.length;
  if (left) notes.push(`${left} unknown worker(s) not counted`);
  if (notes.length) out[out.length - 1] += `   (${notes.join('; ')})`;
  return out.join('\n');
}

// Every queue ticket a worker ran in this batch, local or cloud, in queue order.
export const batchCost = (stateDir, tickets) => tickets.map((t) => ticketCost(stateDir, t)).filter(Boolean);

// This batch's tickets, from queue `q`: its live ones, then those already archived (queue-store.mjs
// archiveDone), whose logs stay in the state directory. A new batch sets the old archive aside, so the
// archive holds only this batch's. A ticket admitted again after it was archived counts from its first
// admission in this batch (`first_added_at`, which archiveDone keeps), so no round of it is lost.
export const batchTickets = (q) => {
  const live = q?.tickets ?? {}, archived = archivedOf(q);
  const first = (t) => [t?.first_added_at, t?.added_at].filter(Boolean).sort()[0];
  const since = (t, a) => { const at = [first(t), first(a)].filter(Boolean).sort()[0]; return at ? { ...t, added_at: at } : t; };
  return [...Object.values(live).map((t) => since(t, Object.hasOwn(archived, t.key) ? archived[t.key] : null)),
    ...Object.entries(archived).filter(([k]) => !Object.hasOwn(live, k)).map(([, t]) => since(t, null))];
};

// `node worker-cost.mjs`: this batch's WORKER COST table, at any time, idle or not.
if (isMain(import.meta.url, process.argv[1])) {
  try {
    const rows = batchCost(E.stateDir(), batchTickets(readQueue(E.queueFile())));
    console.log(rows.length ? costTable(rows) : 'WORKER COST: no worker has run in this batch');
  } catch (e) {
    console.error(`worker-cost: ${e.message}`);
    process.exit(1);
  }
}
