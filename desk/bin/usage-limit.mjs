// The usage limit, read from a worker's stream-json log. Whichever limit it is (5-hour, weekly or one
// Claude Code names some other way), a headless worker ends its session at it with nothing wrong with
// its work: pass.mjs asks this module whether that is why, and holds the batch rather than failing it.
//
// Every usage-limit decision is made here, in usageLimit(), and nowhere else. Two events say so: the
// `rate_limit_event` Claude Code writes when a call is rejected (tests/fixtures/usage-limit-five-hour.json
// is one recorded from a real worker, and usage-limit-allowed.json the traffic under the limit), and the `result` that ends the session with HTTP 429.
// A rate_limit_event that matches neither the traffic under the limit nor a rejection is reported as
// unrecognised and never parsed by guesswork, so the pass falls back to the stall check.
import { cutText } from './cut-text.mjs';
import { endpointRow, isEndpointKind } from './endpoint-subscriptions.mjs';
import { utc } from './utc.mjs';

const TYPE = 'rate_limit_event';
// The line worker-endpoint.mjs writes when an endpoint subscription's own limit ended its run.
const ENDPOINT_TYPE = 'endpoint_limit';
// A limit's type for endpoint subscription kind `kind`'s credit used up, and the kind such a type names
// (null for any other type). It is that subscription's limit, not the Claude login's.
const CREDIT = 'credit:';
export const creditType = (kind) => `${CREDIT}${kind}`;
export const creditKind = (type) => (typeof type === 'string' && type.startsWith(CREDIT) ? type.slice(CREDIT.length) : null); // cut-ok: a fixed prefix
// The line written for kind `kind`'s credit used up, resetting at `resetsAt` (epoch seconds, or null).
export const endpointLimitLine = (kind, resetsAt) => JSON.stringify({ type: ENDPOINT_TYPE, kind, limit: 'credit', resetsAt: resetsAt ?? null });
// Traffic under the limit: one of these follows most API calls and says nothing about a pause.
const UNDER = new Set(['allowed', 'allowed_warning']);
// An assistant line that is the model answering the worker itself. At the limit a real worker also
// writes the error Claude Code puts in the model's place (`is_api_error_message`, model `<synthetic>`)
// and a subagent's reply to a request already in flight (`parent_tool_use_id` set): neither means
// the limit lifted (tests/fixtures/usage-limit-five-hour-session.jsonl is that session's tail).
function modelAnswered(line) {
  let ev = null;
  try { ev = JSON.parse(line); } catch { return true; }
  return !ev?.is_api_error_message && !ev?.parent_tool_use_id;
}

// One parsed log event: the message Claude Code puts in the model's place at a usage limit, and the
// result that ends the session there. A reader that shows the log line by line marks both.
export const limitSaid = (ev) => ev?.type === 'assistant' && ev.is_api_error_message === true && ev.error === 'rate_limit';
export const limitEnded = (ev) => ev?.type === 'result' && ev.api_error_status === 429;

// -> { limits: [{ kind: 'limit', type, resetsAt, resumed }], unrecognised: [snippet],
//      last: <the latest limit> | { kind: 'unrecognised' } | null }
// `type` is the event's rateLimitType (`five_hour`, `seven_day`, …), or `unknown` where it names none.
// `resetsAt` is epoch seconds, or null where the limit carries no reset time. A limit has `resumed`
// once the model answered again after it. `last` is the latest usage-limit event of either kind, the
// one that describes the worker now; `limits` lists every recognised one, so each resume can be
// recorded, and `unrecognised` every other one.
export function usageLimit(text) {
  const limits = [];
  const unrecognised = [];
  let last = null;
  let accountWindowRejected = false;
  const reached = (type, resetsAt, accountRejected = false) => {
    accountWindowRejected = accountRejected;
    last = { kind: 'limit', type: type || 'unknown', resetsAt: Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt : null, resumed: false };
    limits.push(last);
  };
  const namedModel = (params) => {
    if (params?.limit_kind !== 'model' || !/^[a-z]+$/i.test(params.limit_model ?? '')) return;
    const type = `seven_day_${params.limit_model.toLowerCase()}`;
    if (!(last?.kind === 'limit' && !last.resumed)) reached(type, null);
    else if (!accountWindowRejected && !['five_hour', 'seven_day'].includes(last.type) && !limitModel(last.type)) last.type = type;
  };
  for (const line of String(text ?? '').split('\n')) {
    // The worker's own turns: an answer from the model after a limit means it lifted.
    if (line.startsWith('{"type":"assistant"')) {
      let ev;
      try { ev = JSON.parse(line); } catch { /* not an event */ }
      if (ev?.is_api_error_message && !ev.parent_tool_use_id) namedModel(ev.api_error_params);
      if (last?.kind === 'limit' && !last.resumed && modelAnswered(line)) last.resumed = true;
      continue;
    }
    // A session that ended on HTTP 429. Its rejection is usually recorded just before it; one that is
    // not is a limit of its own, with no type or reset time. Only a top-level result counts: the same
    // text quoted inside a tool result is escaped, and is not this worker reaching the limit.
    if (line.includes('"api_error_status":429')) {
      let ev = null;
      try { ev = JSON.parse(line); } catch { /* not an event */ }
      if (limitEnded(ev)) {
        namedModel(ev.api_error_params);
        if (!(last?.kind === 'limit' && !last.resumed)) reached('unknown', null);
      }
      continue;
    }
    // An endpoint subscription's own limit, which worker-endpoint.mjs writes after the run it ended
    // (endpointLimitLine): Token Pass's credit used up, with when it resets.
    if (line.startsWith(`{"type":"${ENDPOINT_TYPE}"`)) {
      let ev = null;
      try { ev = JSON.parse(line); } catch { /* unrecognised, below */ }
      if (isEndpointKind(ev?.kind) && ev.limit === 'credit') reached(creditType(ev.kind), ev.resetsAt);
      else {
        last = { kind: 'unrecognised' };
        unrecognised.push(line.length > 200 ? `${cutText(line, 200)}…` : line);
      }
      continue;
    }
    // Only a top-level event counts, for the same reason.
    if (!line.startsWith(`{"type":"${TYPE}"`)) continue;
    let ev = null;
    try { ev = JSON.parse(line); } catch { /* unrecognised, below */ }
    const info = ev?.rate_limit_info;
    if (info && UNDER.has(info.status)) continue;
    if (info?.status === 'rejected') {
      const models = Object.entries(info.unifiedWindows ?? {}).filter(([type, w]) => limitModel(type) && w.status === 'rejected');
      const open = ['five_hour', 'seven_day'].every((type) => UNDER.has(info.unifiedWindows?.[type]?.status));
      if (open && models.length === 1) reached(models[0][0], models[0][1].resetsAt);
      else reached(info.rateLimitType, info.resetsAt, ['five_hour', 'seven_day'].some((type) => info.unifiedWindows?.[type]?.status === 'rejected'));
    }
    else {
      last = { kind: 'unrecognised' };
      unrecognised.push(line.length > 200 ? `${cutText(line, 200)}…` : line);
    }
  }
  return { limits, unrecognised, last };
}

// A call the API refused outright, read from a stream-json log: the `result` that ends the session with
// HTTP 401 or 403 (a login the API no longer takes, or a Cloudflare block page in front of it), or with
// no status where Claude Code found the login expired and made no call. It is
// not a usage limit and does not lift at a reset time. Only a top-level result counts, as above.
//   -> { status (null where no call was made), why } | null, the last one
const REFUSED = new Set([401, 403]);
const NO_LOGIN = 'Failed to authenticate';
export function apiRefusal(text) {
  let found = null;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"api_error_status":40') && !line.includes(NO_LOGIN)) continue;
    let ev = null;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== 'result') continue;
    const msg = String(ev.result ?? '').replace(/\s+/g, ' ').trim();
    if (REFUSED.has(ev.api_error_status)) found = { status: ev.api_error_status, why: `the Claude API refused the call with HTTP ${ev.api_error_status}${msg ? ` (${cutText(msg, 160)})` : ''}` };
    else if (ev.api_error_status == null && ev.is_error === true && msg.startsWith(NO_LOGIN)) found = { status: null, why: `Claude Code refused the login before any call (${cutText(msg, 160)})` };
  }
  return found;
}

// The limit's window by name ("weekly"), null when the type names none.
const NAMES = { five_hour: '5-hour', seven_day: 'weekly' };
export const limitWord = (type) => (creditKind(type) ? `${endpointRow(creditKind(type))?.short ?? creditKind(type)} credit`
  : limitModel(type) ? `${modelTitle(limitModel(type))} ${type.startsWith('five_hour') ? '5-hour' : 'weekly'}`
    : NAMES[type] ?? (type && type !== 'unknown' ? type.replace(/_/g, ' ') : null));
const modelTitle = (model) => model[0].toUpperCase() + model.slice(1);
// Model rejections use a canonical window type, including those named by the 429's limit_model.
// `seven_day_opus` is opus; `seven_day_overage_included` alone names no model.
export const fableOnly = (limit) => limitModel(limit?.type) === 'fable';
export const limitModel = (type) => /^(?:five_hour|seven_day)_([a-z]+)$/.exec(type ?? '')?.[1] ?? null;
// The limit by name, as the report and desk-q print it: "the weekly usage limit".
export function limitName(type) {
  const n = limitWord(type);
  if (creditKind(type)) return `the ${n} limit`;
  return n ? `the ${n}${limitModel(type) ? '' : ' usage'} limit` : 'the usage limit';
}

// The reset time as the report prints it, in UTC so every reader sees the same instant.
export const resetText = (resetsAt) => utc(resetsAt * 1000);
