// The lines desk itself writes to a ticket's triage log ($DESK_STATE/triage/<TICKET>.log), beside what
// each call printed. A Claude call's stream-json is read as it stands (usage-ledger.mjs recordCalls), and
// has no `desk_call` line. Codex's own session is kept in its login's folder, so these are what the readers of the log go by: the usage ledger and runs.jsonl a call (usage-ledger.mjs recordCalls,
// triage-runs.mjs sessionsIn), desk-q how the triage ended (desk-q-seen.mjs triageEnd).
//
//   {"type": "desk_call", call_id, session_id, runner, login, model, effort, tokens}   each Codex call, failed or not
//   {"type": "desk_triage_limit", resets_at}   a usage limit that stopped it, epoch seconds or null
//   {"type": "desk_triage_goes_on"}            a call that ended, at a limit or not, without ending the triage
//   {"type": "desk_triage_end", outcome}       finished | failed | limit, as triage.sh exits
//
//   triage-log.mjs end <log> <exit status>     writes the last of those (triage.sh)
//
// The writers below write to $DESK_TRIAGE_LOG, which triage.sh sets, and nowhere without it.
import { appendFileSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';

// Well inside desk-q-model.mjs TRIAGE_LIVE_MS, past which an untouched log reads as a triage that ended.
const FRESH_MS = 60_000;
const logPath = () => process.env.DESK_TRIAGE_LOG || null;
const add = (path, event) => { try { appendFileSync(path, `${JSON.stringify(event)}\n`); } catch { /* unwritten: the call goes on */ } };

// Starts this triage's log afresh, before its first call.
export function startLog() { if (logPath()) writeFileSync(logPath(), ''); }
export function logCall(call) { if (logPath()) add(logPath(), { type: 'desk_call', ...call }); }
// What a Claude call printed, its stream-json: whole lines, so the event desk writes next stands on its own.
export function logStream(text) {
  if (logPath() && text) try { appendFileSync(logPath(), text.endsWith('\n') ? text : `${text}\n`); } catch { /* unwritten: the call goes on */ }
}
export function logLimit(resetsAt) { if (logPath()) add(logPath(), { type: 'desk_triage_limit', resets_at: resetsAt ?? null }); }
const GOES_ON = 'desk_triage_goes_on';
export function logGoesOn() { if (logPath()) add(logPath(), { type: GOES_ON }); }
// The part of a log's text that can say how the triage ended: what follows the last call it went on after.
export const sinceGoesOn = (text) => String(text).split(`\n{"type":"${GOES_ON}"}\n`).at(-1);

// Touches the log every minute while a call runs, as Codex writes nothing to it until it ends.
//   -> a function that stops it
export function keepFresh(everyMs = FRESH_MS) {
  const path = logPath();
  if (!path) return () => {};
  const timer = setInterval(() => { try { utimesSync(path, new Date(), new Date()); } catch { /* no log yet */ } }, everyMs);
  return () => clearInterval(timer);
}

// The events of one type in a log's text: only whole lines desk wrote, never the same text quoted in one.
const eventsOf = (text, type) => String(text).split('\n').filter((l) => l.startsWith(`{"type":"${type}"`))
  .flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
export const callEvents = (text) => eventsOf(text, 'desk_call');
// How the triage whose log ends in `text` ended, or null with no end written.
//   -> { limit: false } | { limit: true, resetsAt: epoch seconds | null } | null
export function triageEnded(text) {
  const end = eventsOf(text, 'desk_triage_end').at(-1);
  if (!end) return null;
  return end.outcome === 'limit' ? { limit: true, resetsAt: eventsOf(text, 'desk_triage_limit').at(-1)?.resets_at ?? null } : { limit: false };
}

const usage = () => { console.error('usage: triage-log.mjs end <log> <exit status>'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  end(path, rc) {
    if (!path || !/^\d+$/.test(rc ?? '')) usage();
    // A last line codex left without its newline would swallow the event.
    let text = '';
    try { text = readFileSync(path, 'utf8'); } catch { /* a limit met before any call: the log starts here */ }
    if (text && !text.endsWith('\n')) appendFileSync(path, '\n');
    add(path, { type: 'desk_triage_end', outcome: rc === '0' ? 'finished' : rc === '3' ? 'limit' : 'failed' });
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
