#!/usr/bin/env node
// The Sentry watcher: where §3 sentry-read is `yes`, the supervisor runs it each tick, and at most
// every POLL_EVERY_MS it lists the issues in §4 Sentry projects and §4 Sentry environment that match
// §3b Sentry anomaly rule's query (`desk-env sentry api`, which hands curl the token). Each issue is
// recorded once in the register, <state>/sentry.json, keyed by its Sentry id, so a restart never
// starts a second investigator for it:
//   - below the rule's least events or users: `below`, and checked again each poll until it crosses
//     or BELOW_FOR_MS has passed since it was recorded (then `expired`);
//   - at or above both, with §3 investigator-run not `yes`: `handed` to the check-in digest with its
//     Sentry link, the line naming the row;
//   - at or above both with today's investigations already at §3b Investigations per day: `capped`,
//     handed to the digest the same way;
//   - at or above both while an investigator is still running: `waiting`, started on a later tick, as
//     at most one investigator runs per repo;
//   - otherwise `investigated`: one investigator is started for it, detached, as
//     `node <this directory>/investigator.mjs <issue id>`, its output in
//     <state>/investigators/<issue id>.log. With no investigator installed, it is `handed` instead,
//     saying so.
// An issue already recorded as anything but `below` or `waiting` is left alone. A Sentry call that
// fails (an API error, a rate limit, a bad token) records nothing, says why in the report, and the
// next tick polls again. With §3 sentry-read not `yes`, no Sentry call is made; with it `yes` but a
// §4 Sentry row or the rule unset, none either, and the report says which, once a poll interval.
//
// Every tick, before any poll and whatever §3 sentry-read says, each investigator started is settled
// (settleInvestigators): the result it wrote in <state>/investigators/<issue id>.result.json (it never
// writes the register) is recorded on the issue as its `result` (filed, existing, no cause, failed);
// one still running past INVESTIGATOR_TIMEOUT_MS is stopped, its whole process group, and recorded
// `timed out`, with any ticket it had already created; one that ended with no result is `failed`.
// Each settled one adds a row to <state>/investigator.jsonl and a line to the batch notes with its
// session's cost, as the decider's sessions do. One whose result carries a `digest` text (no cause, a
// case for a higher priority, a failure or a time-out) is listed by the check-in digest until cleared.
// One that started no work (no cause, a failure, a time-out, or a Bug filed and not admitted) also
// records why as `unstarted`, which the supervisor notifies once (supervisor.mjs investigationsUnstarted).
//
//   node sentry-watch.mjs run [--json] [--force]   one poll now (--force: whether or not one is due)
//   node sentry-watch.mjs clear <issue id>         take an issue off the digest
import { existsSync, readFileSync, mkdirSync, openSync, closeSync, appendFileSync, rmSync } from 'node:fs';
import { clipText, cutText } from './cut-text.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { alive, tryLockFile, unlockFile, writeTextAtomic } from './dir-lock.mjs';
import { localDay } from './machine.mjs';
import { expediteLabel } from './queue-writer.mjs';
import { appendRows, costText } from './session-cost.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const POLL_EVERY_MS = 5 * 60 * 1000;
const BELOW_FOR_MS = 24 * 60 * 60 * 1000;
// Sentry's largest page of issues; one page is read a poll, newest first.
const PAGE = 100;
const CALL_TIMEOUT_MS = 60 * 1000;
const INVESTIGATOR = 'investigator.mjs';
// How long an investigator may run before a tick stops it. The investigator's own session limit and
// its last moment to start a Jira write sit inside this (investigator.mjs).
export const INVESTIGATOR_TIMEOUT_MS = 20 * 60 * 1000;
// How soon after its stop a tick may still kill an investigator's group outright.
const KILL_WITHIN_MS = 5 * 60 * 1000;
// Outcomes a later poll looks at again; every other one is settled.
const OPEN = new Set(['below', 'waiting']);
const HANDED = new Set(['handed', 'capped']);

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const enc = encodeURIComponent;

// ---- the register ------------------------------------------------------------------------------
// {last_poll, issues: {ID: {at, outcome, issue: {short_id, title, permalink, count, users,
//  first_seen}, checked_at, handed_at, why, started_at, pid, log, ended_at, result, ticket, reason,
//  cost, digest, unstarted, stopped_at, cleared_at}}} (pid dropped once a stopped one is killed)
const sentryPath = (state) => join(state, 'sentry.json');
function readSentry(state) {
  const r = readJson(sentryPath(state), null);
  return { last_poll: r?.last_poll ?? null, issues: r?.issues ?? {} };
}
const writeSentry = (state, r) => writeTextAtomic(sentryPath(state), `${JSON.stringify(r, null, 2)}\n`);

// Where an investigator writes what it found, and how far it got: {stage, created?} while it runs,
// then {done: true, result, summary, ticket?, admitted?, reason?, digest?, session, cost, ended_at}.
export const resultPath = (state, id) => join(state, 'investigators', `${id}.result.json`);
// The stages an investigator reaches only once its session has started.
const SESSION_STAGES = new Set(['investigating', 'creating', 'pushing']);

// An investigated issue the digest lists: its result carries a digest text not yet cleared.
const listedInvestigation = (e) => e.outcome === 'investigated' && !!e.digest && !e.cleared_at;
// What the digest lists: every issue handed on or capped, with why and its Sentry link, then every
// investigation whose result the person should see.
export const handedBySentry = (state) => Object.entries(readSentry(state).issues)
  .filter(([, e]) => HANDED.has(e.outcome) || listedInvestigation(e))
  .map(([id, e]) => ({
    id, ticket: e.issue?.short_id ?? id, lead: HANDED.has(e.outcome) ? 'no investigator started' : 'investigated',
    text: `${e.issue?.title ?? 'Sentry issue'}: ${HANDED.has(e.outcome) ? e.why : e.digest} (${e.issue?.permalink ?? 'no link'})`,
    at: HANDED.has(e.outcome) ? e.handed_at ?? e.at : e.ended_at ?? e.started_at ?? e.at,
  }));

// Every investigation that started no work, for the supervisor's one notification each: `short` its
// Sentry short id, `ticket` the Bug it filed or null, `cleared` once the person took it off the digest.
const WHY_MAX = 300;
export const unstartedInvestigations = (state) => Object.entries(readSentry(state).issues)
  .filter(([, e]) => e.outcome === 'investigated' && e.unstarted)
  .map(([id, e]) => ({
    id, short: e.issue?.short_id ?? id, ticket: e.ticket ?? null, at: e.ended_at, cleared: !!e.cleared_at,
    text: `Sentry ${e.issue?.short_id ?? id}${e.issue?.title ? ` "${clipText(e.issue.title, 100)}"` : ''} was investigated and no work started: ${clipText(e.unstarted, WHY_MAX)}`,
  }));

// ---- Sentry ------------------------------------------------------------------------------------
// One GET through `desk-env sentry api`, which checks §3 sentry-read and keeps the token off argv.
// -> { json } or { error }
export function sentryApi(path) {
  const r = spawnSync(process.execPath, [join(HERE, 'desk-env.mjs'), 'sentry', 'api', path],
    { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: CALL_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) {
    const said = [String(r.stderr ?? '').trim().split('\n').pop(), cutText(String(r.stdout ?? '').trim(), 200)].filter(Boolean).join(': ');
    return { error: said || (r.error ? r.error.code ?? r.error.message : `exited ${r.status ?? r.signal}`) };
  }
  try { return { json: JSON.parse(r.stdout) }; } catch { return { error: `Sentry's answer to ${path.split('?')[0]} is not JSON` }; }
}

const factsOf = (i) => ({
  short_id: String(i.shortId ?? i.id), title: String(i.title ?? ''), permalink: String(i.permalink ?? ''),
  count: Number(i.count) || 0, users: Number(i.userCount) || 0, first_seen: i.firstSeen ?? null,
});

// ---- the investigator --------------------------------------------------------------------------
// Started detached, so it outlives this poll. -> { pid, log } or { error }
function startInvestigator(state, id) {
  const bin = join(HERE, INVESTIGATOR);
  if (!existsSync(bin)) return { error: `no investigator is installed (${bin}), so none started` };
  const dir = join(state, 'investigators');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${id}.log`);
  const fd = openSync(log, 'a');
  try {
    const c = spawn(process.execPath, [bin, id], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', fd, fd] });
    c.on('error', () => {});
    c.unref();
    return c.pid ? { pid: c.pid, log } : { error: `the investigator (${bin}) did not start` };
  } catch (e) {
    return { error: `the investigator (${bin}) did not start: ${e.message}` };
  } finally { closeSync(fd); }
}

// The short id of the issue whose investigator is still running, or null. settleInvestigators has
// already settled every one that ended.
function runningInvestigator(reg) {
  for (const e of Object.values(reg.issues)) {
    if (e.outcome === 'investigated' && e.pid && !e.ended_at && alive(e.pid)) return e.issue?.short_id ?? String(e.pid);
  }
  return null;
}

// Stops an investigator's process group: it was started detached, so it leads one, and the session it
// runs is in it. A pid that no longer leads a group is not it.
const stopGroup = (pid, signal) => { try { process.kill(-pid, signal); } catch { /* gone */ } };

// Records each investigator's result on its issue, and stops one past INVESTIGATOR_TIMEOUT_MS (module
// header). In place on `reg`. -> { lines, changed }
export function settleInvestigators(state, reg, now = new Date()) {
  const at = now.toISOString();
  const lines = [];
  const rows = [];
  let changed = false;
  for (const [id, e] of Object.entries(reg.issues)) {
    if (e.outcome !== 'investigated') continue;
    // One this watcher stopped at its limit is killed outright on the next tick, if that comes soon
    // enough that its pid is still its own, and then forgets the pid, so a reused one is never signalled.
    if (e.stopped_at && e.pid) {
      if (now - Date.parse(e.stopped_at) < KILL_WITHIN_MS && alive(e.pid)) stopGroup(e.pid, 'SIGKILL');
      delete e.pid;
      changed = true;
    }
    if (e.result || !e.started_at) continue;
    const r = readJson(resultPath(state, id), null);
    // One that ended before investigators wrote results has nothing to record.
    if (!r && e.ended_at) continue;
    const short = e.issue?.short_id ?? id;
    const ran = SESSION_STAGES.has(r?.stage);
    let got;
    if (r?.done) {
      got = { result: String(r.result ?? 'failed'), summary: String(r.summary ?? r.result ?? ''), ticket: r.ticket ?? null, reason: r.reason ?? null,
        digest: r.digest ?? null, session: r.session === true, cost: Number.isFinite(r.cost) ? r.cost : null, ended_at: r.ended_at ?? at };
    } else if (e.pid && alive(e.pid)) {
      if (now - Date.parse(e.started_at) < INVESTIGATOR_TIMEOUT_MS) continue;
      stopGroup(e.pid, 'SIGTERM');
      const made = r?.created ? `; it had created ${r.created}, which was not pushed` : r?.stage ? `; it was ${r.stage}` : '';
      const mins = Math.round(INVESTIGATOR_TIMEOUT_MS / 60000);
      got = { result: 'timed out', summary: `timed out after ${mins} minutes and was stopped${made}`, ticket: r?.created ?? null, session: ran, cost: null, ended_at: at, stopped_at: at,
        digest: `the investigator ran past ${mins} minutes and was stopped, nothing pushed${made}; its log is ${e.log ?? 'missing'}` };
    } else {
      const made = r?.created ? `; it had created ${r.created}, which was not pushed` : '';
      got = { result: 'failed', summary: `ended without a result${made}`, ticket: r?.created ?? null, session: ran, cost: null, ended_at: at,
        digest: `the investigator ended without a result${made}; its log is ${e.log ?? 'missing'}` };
    }
    if (got.result !== 'existing' && (got.result !== 'filed' || r.admitted === false)) got.unstarted = got.summary;
    // One stopped or crashed never removed the code it exported.
    if (!r?.done) rmSync(join(state, 'investigators', `${id}.tree`), { recursive: true, force: true });
    Object.assign(e, Object.fromEntries(Object.entries(got).filter(([k, v]) => v != null && k !== 'summary' && k !== 'session')));
    changed = true;
    lines.push(`sentry: ${short} investigated: ${got.summary}`);
    rows.push({ at, kind: 'session', id, short_id: short, result: got.result, ticket: got.ticket, ran: got.session, cost: got.cost });
  }
  recordSessions(state, rows);
  return { lines, changed };
}

// Each settled investigation's cost, as the decider's sessions record theirs: a row in
// <state>/investigator.jsonl and a line in the batch notes. Unknown, never zero, where none was read.
function recordSessions(state, rows) {
  if (!rows.length) return;
  appendRows(join(state, 'investigator.jsonl'), rows);
  appendFileSync(join(state, 'batch-notes.md'), rows.map((r) => `- [investigator] ${r.at} ${r.short_id}: ${r.ran ? `a session ran: ${costText(r.cost)}` : 'no session ran'}; ${r.result}${r.ticket ? ` ${r.ticket}` : ''}\n`).join(''));
}

// ---- one poll ----------------------------------------------------------------------------------
function runWatch({ state = E.stateDir(), force = false, now = new Date() } = {}) {
  const grant = E.permission('sentry-read');
  // Investigators already started are settled whatever the grant says now.
  if (grant !== 'yes' && !existsSync(sentryPath(state))) return { ran: false, lines: [] };
  mkdirSync(state, { recursive: true });
  const lockFile = join(state, 'sentry-watch.lock');
  const got = tryLockFile(lockFile);
  if (got !== true) return { ran: false, lines: [`sentry: skipped, another poll is running (pid ${got ?? '?'})`] };
  try {
    const reg = readSentry(state);
    const settled = settleInvestigators(state, reg, now);
    const done = () => { if (settled.changed) writeSentry(state, reg); return { ran: false, lines: settled.lines }; };
    if (grant !== 'yes') return done();
    if (!force && reg.last_poll && now - Date.parse(reg.last_poll) < POLL_EVERY_MS) return done();
    const s = E.sentryConfig();
    if (!s.on || !s.rule) {
      reg.last_poll = now.toISOString();
      writeSentry(state, reg);
      const why = [...s.problems, ...(s.rule ? [] : ['§3b "Sentry anomaly rule" is unset, none or not `<query>; events >= <n>; users >= <n>`'])];
      return { ran: false, lines: [...settled.lines, `sentry: not polled, though §3 sentry-read is yes: ${why.join('; ')}`] };
    }
    const r = poll(state, reg, s, now);
    if (r.failed && settled.changed) writeSentry(state, reg);
    return { ...r, lines: [...settled.lines, ...r.lines] };
  } finally { unlockFile(lockFile); }
}

function poll(state, reg, s, now) {
  const failed = (why) => ({ ran: true, failed: true, lines: [`sentry: poll failed, nothing recorded, the next tick tries again: ${why}`] });
  // The issue list takes project slugs, so the token needs only event:read (a project lookup would need project:read).
  const query = [...s.projects.map((slug) => `project=${enc(slug)}`), `environment=${enc(s.environment)}`, `query=${enc(s.rule.query)}`,
    'statsPeriod=24h', 'sort=new', `limit=${PAGE}`].join('&');
  const r = sentryApi(`organizations/${enc(s.org)}/issues/?${query}`);
  if (r.error) return failed(r.error);
  if (!Array.isArray(r.json)) return failed('Sentry\'s answer is not a list of issues');

  const at = now.toISOString();
  const lines = [];
  const found = new Map(r.json.filter((i) => i?.id != null).map((i) => [String(i.id), factsOf(i)]));
  // Issues waiting on a running investigator go first, oldest first, from what was recorded if this
  // page no longer lists them; then this page's, as Sentry ordered them.
  const waiting = Object.entries(reg.issues).filter(([, e]) => e.outcome === 'waiting').sort(([, a], [, b]) => String(a.at).localeCompare(String(b.at)));
  const order = [...waiting.map(([id, e]) => [id, found.get(id) ?? e.issue]), ...[...found].filter(([id]) => reg.issues[id]?.outcome !== 'waiting')];
  let running = runningInvestigator(reg);
  const today = localDay(now);
  let startedToday = Object.values(reg.issues).filter((e) => e.started_at && localDay(new Date(e.started_at)) === today).length;
  const grant = E.permission('investigator-run');
  const { events, users } = s.rule;

  for (const [id, f] of order) {
    const e = reg.issues[id];
    if (e && !OPEN.has(e.outcome)) continue;
    const first = e?.at ?? at;
    if (f.count < events || f.users < users) {
      if (now - Date.parse(first) >= BELOW_FOR_MS) {
        reg.issues[id] = { ...e, outcome: 'expired', checked_at: at, issue: f };
        lines.push(`sentry: ${f.short_id} stayed below the rule for 24 hours and is no longer checked`);
      } else {
        reg.issues[id] = { at: first, outcome: 'below', checked_at: at, issue: f };
        if (!e) lines.push(`sentry: ${f.short_id} recorded below the rule (${f.count} events, ${f.users} users; it asks ${events} and ${users}), checked again each poll for 24 hours`);
      }
      continue;
    }
    const hand = (outcome, why) => {
      reg.issues[id] = { at: first, outcome, handed_at: at, why, issue: f };
      lines.push(`sentry: ${f.short_id} handed to the digest: ${why} (${f.permalink})`);
    };
    if (grant !== 'yes') { hand('handed', `§3 investigator-run is ${grant}, so no investigator starts`); continue; }
    if (startedToday >= s.perDay) { hand('capped', `today's investigations are at §3b "Investigations per day" (${s.perDay})`); continue; }
    if (running) {
      if (e?.outcome !== 'waiting') lines.push(`sentry: ${f.short_id} crossed the rule and waits for the next tick: the investigator for ${running} is still running`);
      reg.issues[id] = { at: first, outcome: 'waiting', issue: f };
      continue;
    }
    const st = startInvestigator(state, id);
    if (st.error) { hand('handed', st.error); continue; }
    reg.issues[id] = { at: first, outcome: 'investigated', started_at: at, pid: st.pid, log: st.log, issue: f };
    running = f.short_id;
    startedToday += 1;
    lines.push(`sentry: ${f.short_id} crossed the rule (${f.count} events, ${f.users} users): investigator started, pid ${st.pid}, log ${st.log}`);
  }
  // A below issue this page no longer lists still stops being checked once its 24 hours are up.
  for (const [id, e] of Object.entries(reg.issues)) {
    if (e.outcome === 'below' && !found.has(id) && now - Date.parse(e.at) >= BELOW_FOR_MS) reg.issues[id] = { ...e, outcome: 'expired', checked_at: at };
  }
  if (grant === 'yes' && !expediteLabel(E.configValue('expedite-label'))) lines.push('sentry: §3b "Expedite label" is unset or none, so a Bug the investigator files will not be expedited');
  reg.last_poll = at;
  writeSentry(state, reg);
  return { ran: true, lines };
}

// Take a handed or capped issue, or an investigation's result, off the digest; it stays in the
// register, so it is not started later.
// Under the poll's lock, waiting out a running poll, so neither write loses the other's.
// -> 'cleared', 'not handed', or 'busy' (a poll held the lock past CLEAR_WAIT_MS)
const CLEAR_WAIT_MS = 2 * CALL_TIMEOUT_MS;
function clear(id, state = E.stateDir()) {
  const lockFile = join(state, 'sentry-watch.lock');
  const until = Date.now() + CLEAR_WAIT_MS;
  let got = tryLockFile(lockFile);
  while (got !== true && Date.now() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    got = tryLockFile(lockFile);
  }
  if (got !== true) return 'busy';
  try {
    const reg = readSentry(state);
    const key = reg.issues[id] ? id : Object.keys(reg.issues).find((k) => reg.issues[k].issue?.short_id === id);
    const e = key ? reg.issues[key] : null;
    if (!e || !(HANDED.has(e.outcome) || listedInvestigation(e))) return 'not handed';
    // An investigated issue keeps its outcome and result; only its digest line goes.
    reg.issues[key] = { ...e, ...(HANDED.has(e.outcome) ? { outcome: 'cleared' } : {}), cleared_at: new Date().toISOString() };
    writeSentry(state, reg);
    return 'cleared';
  } finally { unlockFile(lockFile); }
}

const usage = () => { console.error('usage: sentry-watch.mjs run [--json] [--force] | sentry-watch.mjs clear <issue id>'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  run(rest) {
    if (!rest.every((a) => ['--json', '--force'].includes(a))) usage();
    const json = rest.includes('--json');
    let r;
    try { r = runWatch({ force: rest.includes('--force') }); } catch (e) { r = { ran: false, failed: true, lines: [`sentry: failed, the next tick tries again: ${e.message}`] }; }
    if (json) console.log(JSON.stringify(r));
    else console.log(r.lines.length ? r.lines.join('\n') : r.ran ? 'sentry: nothing new' : 'sentry: not polled (§3 sentry-read is not yes, or not due)');
    if (r.failed) process.exitCode = 1;
  },
  clear(rest) {
    if (rest.length !== 1 || !E.SAFE_ID.test(rest[0])) usage();
    const r = clear(rest[0]);
    if (r === 'cleared') console.log(`sentry: ${rest[0]} taken off the digest`);
    else if (r === 'not handed') console.log(`sentry: ${rest[0]} is not handed on in the register`);
    else { console.error(`sentry: a poll is still running, so ${rest[0]} was not cleared; try again`); process.exitCode = 1; }
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);
}
