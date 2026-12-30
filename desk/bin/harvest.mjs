#!/usr/bin/env node
// Read a worker's stream-json log and print what the orchestrator needs: the
// AUTOPILOT_* markers and the final result. Never print the whole log — that is
// how the orchestrator's context stops being O(1).
import {
  clipText,
  cutText,
} from './cut-text.mjs';
import {
  resultsIn,
  toolResults,
} from './log-tool-calls.mjs';
import {
  markedLines,
  tailBytes,
} from './marked-lines.mjs';
import { parsedFile } from './parse-cache.mjs';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { stepCond } from './clears-when.mjs';
import { isMain } from './is-main.mjs';
import { gunzipSync } from 'node:zlib';

// A desk-review round's results file, as a worker leaves it at its worktree root (desk-review's core,
// *The verdict*): kept past the worker's session under <state>/reviews/<KEY>/, by the pass once the
// worker has exited (keepReviewResults), so a later worker can post that round's accepted re-verdict.
const REVIEW_RESULTS = /^desk-review-results-[A-Za-z0-9-]+\.json$/;
// Copies each results file at `worktree`'s root into <state>/reviews/<KEY>/, under its own name. A
// worktree that is gone or unreadable keeps nothing, and a copy that fails keeps that file only: it
// never throws, so the pass goes on to record how the worker ended.
export function keepReviewResults(worktree, stateDir, key) {
  let names;
  try { names = readdirSync(worktree, { withFileTypes: true }).filter((d) => d.isFile() && REVIEW_RESULTS.test(d.name)).map((d) => d.name); } catch { return; }
  if (!names.length) return;
  const dir = join(stateDir, 'reviews', key);
  try { mkdirSync(dir, { recursive: true }); } catch { return; }
  // Opened without following a link, so a worker cannot swap a file for a link to one it may not read.
  for (const n of names) {
    let fd;
    try { fd = openSync(join(worktree, n), constants.O_RDONLY | constants.O_NOFOLLOW); writeFileSync(join(dir, n), readFileSync(fd)); }
    catch { /* that file is not kept */ }
    finally { if (fd !== undefined) closeSync(fd); }
  }
}

// A worker log's text: a finished round is moved aside gzipped (`<KEY>.log.round<n>.gz`).
export const readLogFile = (path) => (path.endsWith('.gz') ? gunzipSync(readFileSync(path)) : readFileSync(path)).toString('utf8');

// Workers wrap markers in backticks, bullets or headings often enough that a strict
// line-start grep silently finds nothing. Be tolerant about the decoration, strict
// about the marker itself. DESK_FINDING (desk-findings.mjs) is read the same way.
export const MARKER = /^[\s`>*#-]*(AUTOPILOT_[A-Z_]+|DESK_FINDING):[ \t]*(.*?)[\s`]*$/gm;

// A Bash command that opens by echoing a stage: `echo "AUTOPILOT_STAGE: 4/9 verify"; <command>`.
// STAGE only, and only as the command's start: DONE, PARK and IMAGES must stay in the worker's text.
const ECHO_STAGE = /^\s*echo\s+(["'])AUTOPILOT_STAGE:[ \t]*([^"'\n]*?)\s*\1/;

// What one content block of an assistant message says: a text block's text, a stage echoed at the
// start of a Bash command as its marker line, or nothing.
export function saidIn(c) {
  if (c?.type === 'text' && typeof c.text === 'string') return c.text;
  const m = c?.type === 'tool_use' && c.name === 'Bash' && typeof c.input?.command === 'string'
    && c.input.command.match(ECHO_STAGE);
  return m ? `AUTOPILOT_STAGE: ${m[2]}` : null;
}

// A session's final result text with a DONE marker that ends it, as a sentence of its own after other
// words on its line, moved to a line of its own: its last word is that it finished. A marker that is
// quoted, mentioned mid-sentence or followed by more text is left where it is, and is not read.
const resultSaid = (s) => s.trimEnd().replace(/([.!?])[ \t]+(?=AUTOPILOT_DONE:[^\n`]*$)/, '$1\n');

// What one parsed log event said: an assistant message's blocks through saidIn, or a result's text.
const saidBy =(d) => (d?.type === 'assistant' ? (d.message?.content ?? []).map(saidIn).filter((s) => s != null)
  : d?.type === 'result' && typeof d.result === 'string' ? [resultSaid(d.result)] : []);

// Only what the worker itself said: its text blocks and its final result (`texts`). Tool inputs
// and tool results are never read, so a grep for a marker, or a file that quotes one, is not the
// worker printing it. The one exception is a stage the worker echoed at the start of a Bash
// command: `said` is `texts` with those stages interleaved in log order, for reading markers, and `times`
// when each of `said` was said, in epoch ms: an event with no time of its own takes the last one's.
// `prints(command)`, where a caller gives it, names the worker's Bash calls whose output is read too: each
// such result is in `said` at its place in the log, and `tools` holds the indexes of those.
export function readLog(logText, prints = null) {
  const texts = [];
  const said = [];
  const times = [];
  const tools = new Set();
  const calls = new Set();
  let at = NaN;
  let result = null;
  for (const line of logText.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.type === 'assistant') {
      for (const c of d.message?.content ?? []) if (c.type === 'text') texts.push(c.text);
    } else if (d.type === 'result') {
      result = d;
      if (typeof d.result === 'string') texts.push(d.result);
    }
    at = Date.parse(d.timestamp ?? '') || at;
    for (const s of saidBy(d)) { said.push(s); times.push(at); }
    if (!prints) continue;
    if (d.type === 'assistant') {
      for (const c of d.message?.content ?? []) if (c?.type === 'tool_use' && c.name === 'Bash' && prints(c.input?.command)) calls.add(c.id);
    }
    for (const r of resultsIn(d)) if (calls.has(r.id)) { tools.add(said.length); said.push(r.text); times.push(at); }
  }
  return { texts, said, times, tools, result };
}

// [name, value] for every marker the worker printed, in order. The one reading of markers:
// harvest prints these, and pass.mjs's respawn check tests them, so the two cannot disagree.
export function markersIn(texts) {
  const markers = [];
  for (const t of texts) for (const m of t.matchAll(MARKER)) markers.push([m[1], m[2]]);
  return markers;
}

export const workerMarkers = (logText) => markersIn(readLog(logText).said);

// The last marker the worker said that ends its turn, as [name, value], or undefined.
const ENDINGS = ['AUTOPILOT_DONE', 'AUTOPILOT_PARK', 'AUTOPILOT_HANDOFF', 'AUTOPILOT_REBOOT'];
export const lastEnding = (logText) => workerMarkers(logText).findLast(([k]) => ENDINGS.includes(k));

// Whether one parsed log or transcript event is an assistant message that marks a stage, in its text
// or echoed at the start of a Bash command.
export const marksStage = (d) => d?.type === 'assistant' && (d.message?.content ?? []).some((c) => markersIn([saidIn(c) ?? '']).some(([k, v]) => k === 'AUTOPILOT_STAGE' && v.trim()));

// The last stage the worker said, through saidBy and markersIn as readLog's `said` is, so desk-q and
// pass.mjs never disagree: `stage` is the marker's first word, as pass.mjs stores it ("4/9"),
// `label` the whole marker ("4/9 verify"), `at` the time of the event that said it (or null).
// Only lines naming a stage are parsed, so a log's tail reads in a few milliseconds.
export function lastStage(logText) {
  let last = null;
  for (const line of logText.split('\n')) {
    if (!line.includes('AUTOPILOT_STAGE')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    for (const [k, v] of markersIn(saidBy(d))) {
      // The stage is the first run of non-space, pass.mjs's `AUTOPILOT_STAGE:\s*(\S+)`.
      const stage = k === 'AUTOPILOT_STAGE' ? /\S+/.exec(v)?.[0] : null;
      if (stage) last = { stage, label: v.trim(), at: Date.parse(d.timestamp ?? '') || null };
    }
  }
  return last;
}

// How much of a worker log's end is read for its stage: a log runs to several MB, and a marker
// further back than this is one the last pass has already put on the queue.
export const STAGE_TAIL = 256 * 1024;
const logStages = new Map();

// A file's last `bytes` as text, read at `size` (its length now unless given). Throws with no file.
export function tailText(path, bytes, size = statSync(path).size) {
  const fd = openSync(path, 'r');
  try {
    const t = tailBytes(fd, size, bytes);
    try { return t.bytes.toString('utf8'); } finally { t.done(); }
  } finally { closeSync(fd); }
}

// Whether the worker said it finished, read as lastStage reads stages: an AUTOPILOT_DONE marker.
// pass.mjs's respawn guard and desk-q's stalled handoff read the whole log through it.
export function saidDone(logText) {
  for (const line of logText.split('\n')) {
    if (!line.includes('AUTOPILOT_DONE')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (markersIn(saidBy(d)).some(([k]) => k === 'AUTOPILOT_DONE')) return true;
  }
  return false;
}
// Whether ticket `key`'s worker said it finished (saidDone), from its log in batch state folder `state`:
// false where it has no log, null where the log could not be read. Scanned once while the log is
// unchanged (parse-cache.mjs).
export function workerSaidDone(state, key) {
  const log = join(state, 'logs', `${key}.log`);
  return parsedFile('said done', log, () => {
    if (!existsSync(log)) return false;
    try { return saidDone(markedLines(log, 'AUTOPILOT_DONE').join('\n')); } catch { return null; }
  });
}
// A last stage that is the final one and says it is done: "9/9 done".
const finalStageDone = (s) => /^(\d+)\/\1\s+done\b/i.test(s?.label ?? '');

// A worker log's last stage marker (lastStage) since its last spawn (the desk_spawn line written
// before each spawn or resume), with `done: true` once the worker said it finished (saidDone, or a
// final stage marked done), from its last STAGE_TAIL bytes only, or null with no log and neither
// there: an earlier round's stage is not where this worker is. Kept until the log grows, so a
// refresh rereads nothing. desk-q's status table and queue.mjs get both read a worker's stage here.
export function logStage(path) {
  let st;
  try { st = statSync(path); } catch { return null; }
  const hit = logStages.get(path);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.s;
  let text;
  try { text = tailText(path, STAGE_TAIL, st.size); } catch { return null; }
  // A read that starts mid-file starts mid-line: that line is not whole, so it is dropped.
  if (st.size > STAGE_TAIL) text = text.slice(text.indexOf('\n') + 1);
  const spawned = text.lastIndexOf('{"type":"desk_spawn"');
  const round = spawned < 0 ? text : text.slice(spawned);
  const last = lastStage(round);
  const done = saidDone(round) || finalStageDone(last);
  const s = done ? { stage: null, label: null, at: null, ...last, done } : last;
  if (logStages.size > 256) logStages.clear();
  logStages.set(path, { size: st.size, mtimeMs: st.mtimeMs, s });
  return s;
}

// A session that ended on its own closes its last turn with a result event; one that was killed (a
// reboot, a crash, a kill) stops mid-turn. Bookkeeping the CLI writes after a result (a
// command_lifecycle event, say) is not a turn, so only turn events after the last result count.
// Lines that are not JSON (stderr) are skipped.
const TURN_EVENTS = new Set(['assistant', 'user', 'stream_event', 'system']);
// A fault of the computer, not the ticket: a tool call that failed (is_error) on ENOSPC, no space or no
// inodes left, among the worker's last HOST_RESULTS tool results. The text naming it, cut to 200
// characters, or null. Only a failed call counts: a file read, a grep or a passing run that merely
// prints the words, and the prompt or the worker's own prose, never do. A worker that hits one cannot
// run commands, so whatever it said or parked on then is no judgement on its ticket.
const HOST_RESULTS = 12;
const HOST_FAULT = /\bENOSPC\b|No space left on device/;
export function hostFault(logText) {
  for (const { failed, text } of toolResults(logText).slice(-HOST_RESULTS).reverse()) {
    if (!failed) continue;
    const m = HOST_FAULT.exec(text);
    if (!m) continue;
    const at = Math.max(0, m.index - 80);
    return cutText(text.slice(at).toWellFormed(), 200).replace(/\s+/g, ' ').trim();
  }
  return null;
}

// The result event that closed the log's last session, or null where it stopped mid-turn. With
// `launch`, a launch boundary (desk_spawn, written before each spawn or resume) ends the search too:
// a launch that wrote nothing since has no result of its own, whatever an earlier run ended with.
function lastResult(logText, { launch = false } = {}) {
  const lines = logText.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let d;
    try { d = JSON.parse(lines[i]); } catch { continue; }
    if (d?.type === 'result') return d;
    if (TURN_EVENTS.has(d?.type) || (launch && d?.type === 'desk_spawn')) return null;
  }
  return null;
}
// The subtype of a session claude -p ended at its --max-budget-usd, the per-worker budget.
const BUDGET_SUBTYPE = 'error_max_budget_usd';
// Whether the log's last launch ended at its per-worker budget: its own result event says so. With the
// budget (desk-env.mjs workerBudget) off, no ceiling was passed, so that subtype is any other error.
export const budgetStop = (logText, budget) => !budget?.off && lastResult(logText, { launch: true })?.subtype === BUDGET_SUBTYPE;
// The subtype of the error that ended the log's last launch, or null where it ended without one or was killed.
export const errorSubtype = (logText) => {
  const r = lastResult(logText, { launch: true });
  return r?.is_error && typeof r.subtype === 'string' && r.subtype ? r.subtype : null;
};

export const endedNormally = (logText) => lastResult(logText) != null;

// How a worker that printed no marker ended, in a phrase: that its session wrote nothing after desk's
// own lines (`desk_*` events, before and around the launch), else its session's error, else the last
// line it said, else the last line of its log that was not an event (the CLI's own error).
export const NO_OUTPUT = 'ended after its preflight with no output';
// The line claude printed as it refused to start a session: the first line of a round's log text
// `text` (from its log_bytes) that is not an event, where that text holds no session event at all,
// only desk's own and lines that are not one (claude's own error, written to the log with its stderr,
// its stack frames after it), else null. The first, as the probe start's (usage-probe.mjs probeAnswer)
// and the preflight's `said` are, so a multi-line error matches the probe's.
export function startFailure(text) {
  let stray = null;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { stray ??= line.trim(); continue; }
    if (!String(d?.type ?? '').startsWith('desk_')) return null;
  }
  return stray ? cutText(stray, 200) : null;
}
export function workerEnd(logText) {
  let events = 0, said = null, result = null, stray = null;
  for (const line of logText.split('\n')) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { stray = line.trim(); continue; }
    if (String(d?.type ?? '').startsWith('desk_')) continue;
    events += 1;
    if (d?.type === 'result') result = d;
    for (const s of saidBy(d)) if (s.trim()) said = s;
  }
  const quote = (s) => { const l = s.trim().split('\n').filter((x) => x.trim()).pop().trim(); return `"${clipText(l, 200)}"`; };
  if (!events) return stray ? `${NO_OUTPUT} from its session; the last line of its log: ${quote(stray)}` : NO_OUTPUT;
  const last = said ? `its last line: ${quote(said)}` : stray ? `the last line of its log: ${quote(stray)}` : 'it said nothing';
  return result?.is_error ? `its session ended in error (${result.subtype ?? 'error'}); ${last}` : last;
}

// The last PR body a worker wrote between AUTOPILOT_PR_BODY_BEGIN: and AUTOPILOT_PR_BODY_END:, in its
// own text (readLog's `texts`), without a code fence around it, or null when it wrote none.
export function prBodyIn(texts) {
  const re = /AUTOPILOT_PR_BODY_BEGIN:[^\n]*\n([\s\S]*?)\n[\s`>*#-]*AUTOPILOT_PR_BODY_END:/g;
  let body = null;
  for (const m of texts.join('\n').matchAll(re)) body = m[1];
  return body == null ? null : body.replace(/^```[a-z]*\n/, '').replace(/\n```\s*$/, '');
}

// The steps a DONE marker names as waiting on its PR's merge: `follow_on=` then a one-line JSON array of
// {"step": "<one line>", "row": "<the §3 key it needs>", "after": "<gate>", "wait_days": <n>,
// "clears_when": "<a park's condition>", "gap": "<AC7>", "session": true, "live_read": "<entry>"}
// (session where the check needs a desk session but no person: follow-session.mjs; live_read, the config
// §4 Live reads entry whose output shows it: follow-reads.mjs; row null where none says; wait_days, the days
// after the merge it falls due, and clears_when, what must hold first, only where it waits: one no pass can
// check is kept as unreadable, so the step is listed at once, and `unread` says why each is; gap, the
// review criterion it covers, only where it covers one: pass/pr-status.mjs joinCriteria),
// before any said=, which runs to the line's end. -> { steps, error, repaired, raw }: steps [] with no
// follow_on=, and with an error naming why where one is there but does not read. A bare word or a
// comma-separated list of them in place of the array is kept as one step per name with no row,
// `repaired` saying so; an empty field or a word for nothing (`none`, `null`, `n/a`, `-`) keeps no step,
// `repaired` saying that; `raw` is the field as written wherever there is one.
export const FOLLOW_ON_MAX = 500;
// What a step waits on before needs-you lists it: the merge (the default, kept as no `after`), its merge
// commit on the default branch (`main`), or on config §4 "Promotion ref" (`production`).
const FOLLOW_GATES = ['merge', 'main', 'production'];
const gateOf = (after) => (after == null || after === 'merge' ? {} : { after });
const unquote = (x) => x.trim().replace(/^(["'`])(.*)\1$/s, '$2').trim();
// The names a field that is not an array lists, or null where it is not plain names (a JSON object, say).
// Each name may carry its own quotes (`"a", "b"`), or the whole list one pair (`"a, b"`).
const namesIn = (raw) => {
  const plain = (x) => {
    const names = x.split(',').map(unquote).filter(Boolean);
    return names.length && names.every((n) => !/[[\]{}"'`]/.test(n)) ? names : null;
  };
  return plain(raw) ?? plain(unquote(raw));
};
const NOTHING = /^(none|null|n\/a|-)?$/i;
export function followOnIn(done) {
  const s = String(done ?? '');
  const at = s.search(/\bfollow_on=/);
  if (at < 0) return { steps: [], error: null, repaired: null, raw: null };
  const rest = s.slice(at + 'follow_on='.length);
  const fail = (error, raw) => ({ steps: [], error, repaired: null, raw });
  const checked = (steps, raw, repaired = null) => {
    // A step is known by its text and gate (sameStep), so two alike would be settled and checked as one.
    const twin = steps.find((x, i) => steps.findIndex((y) => sameStep(x, y)) !== i);
    if (twin !== undefined) return fail(`two entries have the same "step" and "after": ${JSON.stringify(twin.step)}`, raw);
    return { steps, error: null, repaired, raw };
  };
  if (!rest.startsWith('[')) {
    // A plain field runs to the next ` <name>=` (said= and the rest) or the line's end.
    const raw = rest.split(/\s+[a-z_]+=/)[0].trim();
    if (NOTHING.test(unquote(raw))) return { steps: [], error: null, repaired: `${JSON.stringify(raw)} names no step, read as none`, raw };
    const names = namesIn(raw);
    if (!names) return fail('not a JSON array', raw);
    const steps = names.map((n) => ({ step: cutText(n, FOLLOW_ON_MAX), row: null }));
    return checked(steps, raw, `not a JSON array, read as ${JSON.stringify(steps)}`);
  }
  let list = null, raw = rest.replace(/\s+said=.*$/s, '').trim();
  // The array ends at the first `]` that closes a whole JSON value.
  for (let i = rest.indexOf(']'); i >= 0 && list == null; i = rest.indexOf(']', i + 1)) {
    try { list = JSON.parse(rest.slice(0, i + 1)); raw = rest.slice(0, i + 1); } catch { /* not closed yet */ }
  }
  if (!Array.isArray(list)) return fail('not a JSON array', raw);
  const bad = list.find((x) => typeof x?.step !== 'string' || !x.step.trim() || (x.row != null && typeof x.row !== 'string'));
  if (bad !== undefined) return fail(`an entry is not {"step": "…", "row": "…"}: ${JSON.stringify(bad)}`, raw);
  const badGate = list.find((x) => x.after != null && !FOLLOW_GATES.includes(x.after));
  if (badGate !== undefined) return fail(`an entry's "after" is not one of ${FOLLOW_GATES.join(', ')}: ${JSON.stringify(badGate)}`, raw);
  const badWait = list.find((x) => x.wait_days != null && !(typeof x.wait_days === 'number' && x.wait_days > 0 && Number.isFinite(x.wait_days)));
  if (badWait !== undefined) return fail(`an entry's "wait_days" is not a positive number: ${JSON.stringify(badWait)}`, raw);
  const badGap = list.find((x) => x.gap != null && (typeof x.gap !== 'string' || !x.gap.trim() || /[\r\n]/.test(x.gap)));
  if (badGap !== undefined) return fail(`an entry's "gap" is not a criterion's name on one line: ${JSON.stringify(badGap)}`, raw);
  const badSession = list.find((x) => x.session != null && typeof x.session !== 'boolean');
  if (badSession !== undefined) return fail(`an entry's "session" is not true or false: ${JSON.stringify(badSession)}`, raw);
  const badRead = list.find((x) => x.live_read != null && !(typeof x.live_read === 'string' && /^[\w.-]+$/.test(x.live_read.trim())));
  if (badRead !== undefined) return fail(`an entry's "live_read" is not the name of a config §4 Live reads entry: ${JSON.stringify(badRead)}`, raw);
  const badBoth = list.find((x) => x.live_read != null && x.session);
  if (badBoth !== undefined) return fail(`an entry has both "live_read" and "session", and a desk session makes no live read: ${JSON.stringify(badBoth)}`, raw);
  const conds = list.map((x) => stepCond(x.clears_when));
  const read = checked(list.map((x, i) => ({ step: cutText(x.step.trim(), FOLLOW_ON_MAX), row: x.row?.trim() || null, ...gateOf(x.after),
    ...(x.wait_days != null ? { wait_days: x.wait_days } : {}), ...(conds[i].cond ? { clears_when: conds[i].cond } : {}),
    ...(x.gap != null ? { gap: x.gap.trim() } : {}), ...(x.session ? { session: true } : {}), ...(x.live_read != null ? { live_read: x.live_read.trim() } : {}) })), raw);
  const unread = conds.flatMap((c, i) => (c.why ? [`step ${JSON.stringify(list[i].step)} has a "clears_when" no pass can check: ${c.why}`] : []));
  return unread.length && !read.error ? { ...read, unread } : read;
}
// What a DONE marker says already fixed its ticket on the default branch (already_fixed=#<pr> or
// already_fixed=<commit>), before any said=: { pr }, { commit }, { unread: the field as written } for
// anything else, or null with no such field.
export function alreadyFixedIn(done) {
  const raw = /(?:^|\s)already_fixed=(.*?)(?=\s+[a-z_]+=|$)/.exec(String(done ?? '').replace(/(^|\s)said=.*$/s, '').trim())?.[1]?.trim();
  if (raw == null) return null;
  const pr = /^(?:PR )?#(\d+)$/i.exec(raw)?.[1];
  if (pr) return { pr: Number(pr) };
  return /^[0-9a-f]{7,40}$/i.test(raw) ? { commit: raw.toLowerCase() } : { unread: raw };
}
// What the status table and the digest say of a follow-on field no step could be read from.
export const unreadableFollowOn = (raw) => `follow-on unreadable: ${raw}`;
// A queue entry whose follow-on steps wait on the person: its PR merged, steps kept, none said run yet.
// Two follow-on steps are the same step by their text and gate (`after`, none for the merge).
export const sameStep = (a, b) => a?.step === b?.step && (a?.after ?? 'merge') === (b?.after ?? 'merge');
// Settling steps `ran` of follow-on list `followOn` at time `at`: { left, fields }, `left` the steps
// kept and `fields` the queue set that records it (follow_on=<left>, or follow_on_done=<at> once none
// is left; none where no step of `ran` is there).
export function settleSteps(followOn, ran, at) {
  const all = followOn ?? [];
  const left = all.filter((s) => !ran.some((x) => sameStep(s, x)));
  const fields = left.length === all.length ? [] : left.length ? [`follow_on=${JSON.stringify(left)}`] : [`follow_on_done=${at}`];
  return { left, fields };
}
export const followOnPending = (t) => !!t?.merged_at && !t.follow_on_done && Array.isArray(t.follow_on) && t.follow_on.length > 0;
// Screenshots desk's upload crashed on, kept as a follow-on step under §3 pr-edit for a PR that changes
// no UI (pass/undraft.mjs crashedPast).
export const UPLOAD_STEP = "put the screenshots desk's upload crashed on into #";
// The PR an upload step names, or null for any other step.
export const uploadPr = (s) => {
  const step = String(s?.step ?? '');
  const m = step.startsWith(UPLOAD_STEP) ? /^\d+/.exec(step.slice(UPLOAD_STEP.length)) : null;
  return m ? Number(m[0]) : null;
};
// An upload step for a PR other than `pr` (one closed unmerged, its ticket since done on another): that
// PR never merges, so its step is never due. Every path that records a ticket done on a new PR keeps
// follow_on as it was, so readers skip these against the ticket's own result.pr.
export const staleUpload = (s, pr) => pr != null && uploadPr(s) != null && uploadPr(s) !== Number(pr);
// A kept PR status naming criteria its review left for after the merge that the pass has not made
// follow-on steps of yet for PR `n` (pass.mjs post_merge_read).
export const postMergeOwed = (t, n = t?.result?.pr) => (t?.pr_status?.post_merge ?? []).length > 0 && String(t.post_merge_read ?? '') !== String(n);
// A merged ticket the pass still owes those steps: its batch is not finished, nor is it archived or
// dropped by a new batch, until the pass has added them. Only a done ticket's PR is read (pass.mjs), so
// a requeued one owes nothing until it is done again. One the merge driver recorded shipped on a PR
// (shipped_pr) that no pass has read yet may owe them: they are on that PR's review.
export const postMergeUnmade = (t) => t?.state === 'done' && !!t.merged_at && t.result?.pr != null
  && (Number(t.pr_status?.pr) === Number(t.result.pr) ? postMergeOwed(t) : Number(t.shipped_pr) === Number(t.result.pr));

const asCommand = isMain(import.meta.url, process.argv[1]);

if (asCommand && process.argv[2] === '--check-done') {
  // A worker's check on its DONE line before printing it: its follow_on= must be the exact JSON array,
  // since a field the pass has to repair or cannot read loses each step's row and gate, and a step a
  // follow-step checker runs must name only desk files that exist or that desk writes
  // (follow-steps.mjs followFilesUnknown), or the checker finds nothing to read. Exit 0 or 1; a step that
  // reads a log or a bucket and names no live read is said on stderr and passes, as it may be the person's.
  const line = process.argv.slice(3).join(' ');
  const f = followOnIn(line);
  const why = f.error ?? (!f.repaired ? null : f.steps.length ? `follow_on= is ${f.repaired}; write it as the JSON array`
    : `follow_on= ${f.repaired}; with no steps leave follow_on= out, else write it as the JSON array`);
  if (why) { console.error(`${why}: follow_on=[{"step": "<one line>", "row": "<§3 key or null>"}]`); process.exit(1); }
  if (f.unread) { console.error(`follow_on= ${f.unread.join('; ')}`); process.exit(1); }
  const fixed = alreadyFixedIn(line);
  if (fixed?.unread != null) { console.error(`already_fixed= is ${JSON.stringify(fixed.unread)}; write the pull request or commit that fixed it: already_fixed=#<pr> or already_fixed=<commit sha>`); process.exit(1); }
  // follow-steps.mjs imports this file, so it is loaded once this one has finished evaluating: awaited
  // here, at the top level, the two would wait on each other. It sets exitCode rather than calling
  // process.exit: exiting just after that import can deadlock Node's shutdown against V8's background
  // compiling the code it loaded, leaving the process alive at no CPU (mostly on macOS pipes).
  Promise.all([import('./follow-steps.mjs'), import('./follow-reads.mjs'), import('./config-schema.mjs'), import('./desk-env.mjs')]).then(([{ followKind, followFilesUnknown }, { NO_READS, readCheck }, { parseLiveReads }, { configValues }]) => {
    // A step that names a live read this repo has none of is refused, and one that reads a log or a bucket
    // and names none is said, each with the entries there are (follow-reads.mjs readCheck).
    const reads = (() => { try { return parseLiveReads(configValues('live-reads')); } catch { return NO_READS; } })();
    const checks = f.steps.map((x) => [x, readCheck(x, followKind(x, [], { reads }), reads)]).filter(([, c]) => c);
    for (const [x, c] of checks) console.error(`follow_on= step ${JSON.stringify(x.step)} ${c.fault ?? c.note}`);
    if (checks.some(([, c]) => c.fault)) { process.exitCode = 1; return; }
    const missing = f.steps.map((x) => [x, followKind(x) === 'runnable' ? followFilesUnknown(x) : []]).filter(([, m]) => m.length);
    const notSession = f.steps.filter((x) => x.session && followKind(x) !== 'session');
    if (notSession.length) {
      for (const x of notSession) console.error(`follow_on= step ${JSON.stringify(x.step)} is marked "session", but a desk session takes no step with a "row", gated "after" production, or that deploys: leave "session" out and it is listed for the person`);
      process.exitCode = 1;
      return;
    }
    if (missing.length) {
      for (const [x, m] of missing) console.error(`follow_on= step ${JSON.stringify(x.step)} names ${m.join(', ')}, which no desk file is and desk does not write: a follow-step checker would find nothing to read. Reword it by the file, command or log desk writes that holds what it checks, or give it a row for the person`);
      process.exitCode = 1;
      return;
    }
    console.log(f.steps.length ? `reads as ${f.steps.length} follow-on step(s)` : 'no follow_on=');
  });
}

if (asCommand && process.argv[2] !== '--check-done') {
  const log = process.argv[2];
  const wantBody = process.argv.includes('--pr-body');
  if (!log) { console.error('usage: harvest.mjs <worker.log> [--pr-body]'); process.exit(1); }

  const logText = readLogFile(log);
  const { texts, said, result } = readLog(logText);

  // --pr-body prints only the last body a worker wrote between AUTOPILOT_PR_BODY_BEGIN: and
  // AUTOPILOT_PR_BODY_END:, verbatim, and exits 3 when there is none.
  if (wantBody) {
    const body = prBodyIn(texts);
    if (body == null) { console.error('no AUTOPILOT_PR_BODY_BEGIN:/END: block in the log'); process.exit(3); }
    process.stdout.write(`${body}\n`);
    process.exit(0);
  }

  const markers = markersIn(said);

  if (markers.length) {
    console.log('markers:');
    for (const [k, v] of markers) console.log(`  ${k}: ${v}`);
  } else {
    console.log('markers: none found');
  }

  if (result) {
    console.log(`\nresult: error=${result.is_error} turns=${result.num_turns} notional=$${(result.total_cost_usd ?? 0).toFixed(2)}`);
    const park = markers.find(([k]) => k === 'AUTOPILOT_PARK');
    const done = markers.find(([k]) => k === 'AUTOPILOT_DONE');
    let budget = null;
    if (!park && !done && result.subtype === BUDGET_SUBTYPE) {
      try { budget = (await import('./desk-env.mjs')).workerBudget(); } catch { /* unreadable: read as the pass reads it */ }
    }
    const stopped = !park && !done && budgetStop(logText, budget);
    console.log(`state:  ${park ? 'PARKED' : done ? 'DONE' : stopped ? 'BUDGET STOP' : result.is_error ? 'FAILED' : 'ENDED (no marker)'}`);
  } else {
    // No result event yet is the NORMAL state for a live worker. Exiting non-zero here made
    // pass.mjs (which runs this tolerantly) discard every marker until the worker finished,
    // so a running ticket sat at stage 0/9 and then jumped to done.
    console.log('\nresult: none yet — worker still running');
    console.log('state:  RUNNING');
  }
}
