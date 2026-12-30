#!/usr/bin/env node
// The usage ledger: one line per ended local worker session in costs/usage.jsonl, beside the use cache
// (cost-cache.mjs usePath), across every repo, so a shipped PR's usage outlives the transcripts it was
// read from. It is no third source of truth: each line is read from the session's worker log (its last
// result event, worker-cost.mjs logTokenUse) and its start record (spawn-worker.sh's phase0-report.mjs
// spawn-line), and `reconcile` checks it against both the worker log and the use cache's reading
// (subscription-use.mjs readUse's `sessions`). Its line is a superset of the token log's line (PR #1697
// token-log.mjs roundLine), so the token log can read it: v, at (when the session ended), repo, batch
// (null for a repo's standing batch), ticket, session, round (its log's round, the current log one past
// those moved aside), caller, model, `tokens` { input (fresh input only), output, cache_read,
// cache_write } with `models` (its tokens by model id, where the log says) and `model_tokens` (each
// model's tokens by kind, worker-cost.mjs modelTokens, which the quota figures weigh), or null tokens with `why`
// where the session's log has no result event, never zero, and usd (its session's total_cost_usd,
// notional on a subscription), preflight_usd and ms, as worker-cost.mjs reads them. A Codex run's tokens and
// usd (its turns at API list prices) are its usage event's (worker-cost.mjs codexUsage), and a run on a
// model with no price keeps its tokens, with null usd and `why` naming the model. Beside those:
//   id             the line's own id: its ticket, its run and a hash of what it read
//   run            the session's id and the time its log first started it, so a session resumed in
//                  another log is another run; one line per repo, ticket and run. A session resumed in
//                  the same log (a stop at the usage limit, the budget, a reboot) keeps its run, and its
//                  line is written again once the log has grown, the later read in place of the earlier
//   pr             the ticket's PR when the line was written, null before one opened
//   started_at, ended_at, start (fresh | resume | task), start_stage, stage (its last stage marker)
//   launch         fresh, resume, or for a task start fix or review (launchOf), task where no try is recorded
//   spent          { five_hour, seven_day, others }: the points of each window its readings saw used (null
//                  where they cannot say), and how many other runs on its login were live meanwhile, as
//                  the ledger stood when it was written (spentOf)
//   finders        the desk-review finder seats it ran (runFacts), or null with none
//   effort, runner (claude | codex | an endpoint's provider, opencode-go among them), subscription,
//   login, account
//   windows        the 5-hour and 7-day usage window readings its log holds at its start and its end, and
//                  how many readings it holds (`readings`)
//   arms           its pin's trial arms (lever-pin.mjs), null with none; arm_applied whether its start
//                  ran on them, arm_why why not: stage7-text-model, escalation or model-fallback
//   location       cloud on a cloud session's line (cloud-worker.mjs cloudLedgerLine), written once its
//                  usage hook's ref is collected (recordCloudUsage): it leaves no log here, so what it
//                  does not report (effort, stage, windows) is null, and its usd is its requests at API list
//                  prices; none on a local worker's. One whose usage push the remote refused has null tokens
//                  and usd, with the refusal in `why`
//   attempt        the pass's launch attempt it started as (model-router-evidence.mjs), null where its start
//                  names none
//   actual_model   the model its init event named, null with none: `model` may be only the one asked for
//   seats          its desk-review finder seats' tokens (seat-usage.mjs seatRows), absent with none; a line
//                  written before a seat's cache figures, tool calls and model were recorded lacks those fields
//   escalated, escalation   the escalation step a fix try started as (fix-tries.mjs escalationStep)
//   stopped_mid    the session ended part way through a stage: it said neither done nor parked
//   allowance      for a Codex review or start, the reading of the Codex login it ran on (every Codex
//                  login's where its log names none); for an OpenCode Go start, its Go subscription's:
//                  the share of each window its own reading shows used
//   claude_reviews the Claude logins its review calls ran on, null for one its log does not name, absent
//                  where none ran on one: no allowance is recorded for those
// A session is ended once its log is moved aside as a round, or its ticket is no longer running.
//
// The same file holds a line for each headless call desk makes outside those sessions, and one for each
// review seat a worker ran in shadow (readCallLog). Neither has a `run`, so nothing that reads sessions
// (readUsageLog) sees one: { v, id, at (when it began), repo, batch, ticket, caller, call (its own id),
// session, model, tokens, usd, why }.
//   caller         decider, follow-steps or triage for a call (cache-report.mjs CALLERS); `worker` for a seat
//   ticket         the one ticket the call was about, null for a call about none or several
//   admitted_at    on a call's line, when that ticket's queue entry was added: the admission it was made in,
//                  null for a triage made before one
//   stage, seat, of_run   on a seat's line alone: `shadow`, its desk-review role, and the run it ran in, whose
//                  dollars already hold the seat's (ticketRunCost); a Codex seat's line has no dollars
// A call that left no result event has null tokens and dollars with `why`, as a session does.
//
// And a line for each claim that has ended (recordDebits), with neither a `run` nor a `call`: { v, id, at (when
// it ended), debit (its token), repo, ticket, activity, session, pool, reserved, spent, outcome }, `reserved` and
// `spent` the units of each of its pool's windows, `spent` null where nobody knows it.
//
// Ledger figures stay on this computer: they are read here and in the terminal only, never in a PR
// body, a commit message or a Jira comment.
//
//   node usage-ledger.mjs record                 write this batch's ended sessions' lines
//   node usage-ledger.mjs rollup [--pr <n>]      one JSON row per ticket's PR in this repo, every session of
//                                                the ticket in it, those before the PR opened included
//   node usage-ledger.mjs reconcile [--month <YYYY-MM>] [--no-month]  each line of this batch against its worker log,
//                                                and the month's Claude-login lines against the use reading's
//                                                same sessions, within 1%; exit 1 naming each session or
//                                                month that is not, 2 on usage
//   node usage-ledger.mjs reconcile --week [<YYYY-MM-DD>]  every repo's ledger dollars against its transcripts'
//                                                for the seven UTC days to that one, yesterday without one
//                                                (usage-week.mjs); exit 1 on any coverage gap or a repo over
//                                                5% apart, 2 on usage or a day not yet over
//   node usage-ledger.mjs outcomes <TICKET>      each routing decision of the ticket in this batch joined with
//                                                what it cost and how it ended, as JSON (attemptOutcomes)
//   node usage-ledger.mjs plan-cost <YYYY-MM> [--rates <file.json>]  what each subscription's plan cost that UTC
//                                                month per verified task, across every repo here, as JSON
//                                                (planCosts); the file's `fx` gives the rates to GBP
//   node usage-ledger.mjs admission <TICKET>     when the ticket's queue entry was added, nothing for one that
//                                                is not in the queue or has finished (triage.sh, before its calls)
//   node usage-ledger.mjs triage <TICKET> <log> <started> [<admitted>]  write the line of each call a triage's
//                                                log holds, made in the admission of <admitted> (triage.sh, as
//                                                it exits)
import { readQueue } from './batch-state.mjs';
import { collectCloudUsage, ranInCloud } from './cloud-worker.mjs';
import { costDir } from './cost-cache.mjs';
import { splitPlanFee } from './costs.mjs';
import { DAY_MS, addMonths, keyMs, monthOf } from './day-keys.mjs';
import {
  MODEL_BASELINE,
  configValues,
  sameRepo,
} from './desk-env.mjs';
import {
  lastStage,
  readLogFile,
  saidDone,
  workerMarkers,
} from './harvest.mjs';
import { withDirLock } from './dir-lock.mjs';
import { SAME_WINDOW_S } from './bench-quota.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { initModel, modelStep } from './launched-model.mjs';
import { fingerprintOf, fingerprintPath, logMemo } from './log-fingerprints.mjs';
import { codexReviews, codexSeat, resultsIn } from './log-tool-calls.mjs';
import { GO, lineAccount, onClaude } from './logins.mjs';
import { rowReaders, spawnRecords } from './phase0-report.mjs';
import { ticketStarts, ticketTries } from './rework.mjs';
import {
  STANDING,
  ledgerTarget,
} from './queue-ledger.mjs';
import { FINISHED } from './queue-states.mjs';
import { INSUFFICIENT, capacityEstimate, keyOf, monthUse, readingsOf } from './quota-snapshot.mjs';
import { readClaims, tokenOf } from './run-claims.mjs';
import { seatRows } from './seat-usage.mjs';
import { callEvents } from './triage-log.mjs';
import { windowEvents } from './usage-pace.mjs';
import { REVIEW_AGENTS, REVIEW_ROLES } from './worker-agents.mjs';
import {
  NO_RESULT_WHY,
  TOKEN_KINDS,
  batchTickets,
  codexUsage,
  lastResult,
  logUsage,
  logRound,
  logTokenUse,
  modelTokens,
  preflightUsage,
  runDollars,
  runId,
  runStart,
  tokenRecord,
  tokenTotal,
  workerLogs,
} from './worker-cost.mjs';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import {
  basename,
  join,
} from 'node:path';
import { isMain } from './is-main.mjs';

export const CALLER = 'worker';
const START_KINDS = ['fresh', 'resume', 'task'];
export const TOLERANCE = 0.01;
// desk-review's named finder seats: every named agent but Bea and the refuter (worker-agents.mjs).
export const FINDERS = REVIEW_AGENTS.filter((a) => !['bea-business-analyst', 'ada-devils-advocate'].includes(a));

const text = (v) => (typeof v === 'string' && v !== '' ? v : null);

// ---- one run -------------------------------------------------------------------------------------
// The finder seat an Agent call `input` dispatched, or null: a named finder; a general-purpose call
// running a named finder's brief (its fallback, desk-review's `"fallback": true`); the simplicity seat
// (desk-kiss's brief); a domain seat (a skill §4 Review domain experts names, in `experts`).
const named = (p, name) => new RegExp(`(?:^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(p);
function finderOf(input, experts) {
  if (FINDERS.includes(input?.subagent_type)) return input.subagent_type;
  if (input?.subagent_type && input.subagent_type !== 'general-purpose') return null;
  // A line naming several finders is the review bar's, which every seat's prompt carries, not this seat's.
  const p = `${input?.description ?? ''}\n${input?.prompt ?? ''}`.split('\n').filter((l) => FINDERS.filter((a) => named(l, a)).length < 2).join('\n');
  const finder = FINDERS.find((a) => named(p, a));
  if (finder) return finder;
  if (named(p, 'desk-kiss')) return 'simplicity';
  const skill = experts.find((x) => named(p, x));
  return skill ? `domain:${skill}` : null;
}

// The skills §4 Review domain experts names (`<glob>: <skill>` rows), [] where none can be read.
export function reviewExperts(rows = (() => { try { return configValues('review-experts'); } catch { return []; } })()) {
  return [...new Set((rows ?? []).map((r) => String(r).split(':').at(-1).trim()).filter((x) => x && x !== 'none'))];
}

// ---- the seats a run had in shadow ---------------------------------------------------------------------
// The role `desk-env seats` names an Agent call's seat by, or null for a call that is no seat's.
function seatRole(input, experts) {
  if (REVIEW_ROLES[input?.subagent_type]) return REVIEW_ROLES[input.subagent_type];
  const finder = finderOf(input, experts);
  if (finder) return REVIEW_ROLES[finder] ?? finder.split(':')[0];
  return input?.subagent_type === 'general-purpose' && named(String(input.prompt ?? ''), 'bea-business-analyst') ? 'requirements' : null;
}

// The seats a worker log's review rounds ran in shadow: each role `desk-env seats` printed on its `shadow:`
// line, by the first Agent call after it that dispatched that role, and the `codex` role by the first Codex
// finder call after it (codexSeat). A later call for the role is no seat of the round's (a shadow seat that
// dies is not run again). A Codex seat is no subagent: its dollars are on no Claude session, so it has no
// agent and its line no dollars (CODEX_SEAT_WHY).
//   -> [{ id (its tool call), role, session, agent (its subagent's id, null where the log names none) }]
const SEATS_CALL = /(?:^|[\s/;&|])desk-env(?:\.mjs)?\s+seats(?:\s|$)/;
const SHADOW_LINE = /^shadow: (.+)$/m;
const CODEX_ROLE = 'codex';
export function shadowSeats(logText, { experts = [] } = {}) {
  const asked = new Set();
  const sent = new Map();
  let due = new Set();
  for (const d of jsonEvents(logText)) {
    if (d.parent_tool_use_id) continue;
    if (d.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        if (c?.type !== 'tool_use') continue;
        if (c.name === 'Bash' && SEATS_CALL.test(String(c.input?.command ?? ''))) asked.add(c.id);
        else if (c.name === 'Bash') {
          if (codexSeat(c.input?.command) === 'finder' && due.delete(CODEX_ROLE)) sent.set(c.id, { id: c.id, role: CODEX_ROLE, session: text(d.session_id), agent: null });
        } else if (['Agent', 'Task'].includes(c.name)) {
          const role = seatRole(c.input, experts);
          if (due.delete(role)) sent.set(c.id, { id: c.id, role, session: text(d.session_id), agent: null });
        }
      }
      continue;
    }
    for (const r of resultsIn(d)) {
      if (asked.has(r.id)) due = new Set((SHADOW_LINE.exec(r.text)?.[1] ?? 'none').trim().split(/\s+/).filter((x) => x !== 'none'));
      else if (sent.has(r.id)) sent.get(r.id).agent = text(d.tool_use_result?.agentId);
    }
  }
  return [...sent.values()];
}

// What one worker log (one run) shows: its session, when it started, its first start's stage, model and
// effort, its tokens, its last stage, the finder seats it ran (finderOf, `experts` the domain skills, and
// `codex` for a Codex finder call), its Codex review calls, and the usage window readings it holds first
// and last.
export function runFacts(logText, { experts = [] } = {}) {
  const { events, spawn, init, result, session, started, start_stage } = runStart(logText);
  const use = logTokenUse(logText);
  const usage = logUsage(logText);
  const codexUse = codexUsage(logText);
  const tokens = use ? Object.fromEntries(TOKEN_KINDS.map((k) => [k, use[k]])) : null;
  const top = use ? tokenRecord([use]).model : null;
  const finders = new Set();
  for (const d of events) {
    if (d.type !== 'assistant') continue;
    for (const c of d.message?.content ?? []) {
      const f = c?.type === 'tool_use' && ['Agent', 'Task'].includes(c.name) ? finderOf(c.input, experts) : null;
      if (f) finders.add(f);
    }
  }
  const codex = codexReviews(logText);
  if (codex.some((c) => c.seat === 'finder')) finders.add('codex');
  // An event of other windows alone (windowEvents keeps those) is no 5-hour or 7-day reading.
  const readings = windowEvents(logText).filter((e) => e.five_hour || e.seven_day).map(({ five_hour, seven_day }) => ({ five_hour, seven_day }));
  const said = workerMarkers(logText).map(([k]) => k);
  return {
    session, started, start_stage, effort: text(spawn?.effort), model: top ?? text(init?.model) ?? (spawn?.model !== 'default' ? text(spawn?.model) : null),
    tokens, stage: lastStage(logText)?.stage ?? null, finders: finders.size ? [...finders].sort() : null,
    actual_model: initModel(init), seats: seatRows(logText),
    reviews: codex, models: use?.models ?? null, model_tokens: modelTokens(logText), why: text(codexUse?.why),
    usd: runDollars({ events, result }, codexUse), ms: usage ? usage.ms : null, preflight_usd: preflightUsage(logText).cost,
    windows: { start: readings[0] ?? null, end: readings.at(-1) ?? null, readings: readings.length },
    stopped_mid: !saidDone(logText) && !said.includes('AUTOPILOT_PARK'),
  };
}

// The start kind of a run's first start, from its stage as spawn-worker.sh records it: `task` for a
// fix or base try, `resume` for a resumed session, otherwise a fresh one at that stage.
export const startKind = (stage) => (START_KINDS.includes(stage) ? stage : 'fresh');
// A run's launch kind: fresh or resume as its start kind says, and for a task start opened at `startedAt`
// the fix try it ran or carried on, among its ticket's matches `tries` (rework.mjs ticketTries): review for
// a review try (kind rereview), fix for any other; task where it ran none.
export function launchOf(start, tries, startedAt) {
  if (start !== 'task') return start;
  const at = Date.parse(startedAt ?? '');
  const near = (s) => Math.abs(Date.parse(s?.at ?? '') - at) <= START_SLACK_MS;
  const m = (tries ?? []).find((x) => near(x.start) || x.carried.some(near));
  return !m ? 'task' : m.fix.kind === 'rereview' ? 'review' : 'fix';
}

// Whether a start on a ticket drawn on lever arms ran on them, or why not, for ticket `t` (its queue
// entry) and its start record `rec`: { arms, applied, why }. A ticket with no arms is { arms: null,
// applied: null, why: null }. A start not on the drawn arm: a model fallback (the drawn model could not
// start), a Fable escalation or a router trial's start (each its own model and effort), or, on a ticket whose
// worker-model lever drew a model, a Stage 7 start the text model ran (launched-model.mjs modelStep). A cloud
// session, the fifth, gets no line here (the header).
export function armOf(t, rec, { startStage = null } = {}) {
  const arms = t?.levers?.arms && typeof t.levers.arms === 'object' && Object.keys(t.levers.arms).length ? { ...t.levers.arms } : null;
  if (!arms) return { arms: null, applied: null, why: null };
  const drew = text(t.levers.values?.['worker-model']);
  const step = modelStep(rec, rec?.stage ?? startStage);
  const onArm = step === 'stage7-text-model' && (drew == null || drew === MODEL_BASELINE);
  const why = rec?.model_fallback ? 'model-fallback' : onArm ? null : step;
  return { arms, applied: why == null, why };
}

// The start record of a run: the ticket's record for its session started closest to the run's start.
export function recordOf(records, key, session, started) {
  const at = Date.parse(started ?? '');
  const mine = records.filter((r) => r.ticket === key && r.session === session);
  if (!mine.length) return null;
  return mine.reduce((a, r) => (Math.abs(Date.parse(r.at) - at) < Math.abs(Date.parse(a.at) - at) ? r : a));
}

// The runner a start record names: claude, codex, or the provider of the endpoint a start ran through
// (worker-endpoint.mjs), the OpenCode Go one among them. Only `claude` runs on a Claude login's folder.
export const runnerOf = (rec) => text(rec?.endpoint?.provider) ?? text(rec?.runner) ?? 'claude';

// The allowance a session's subscriptions show used, from their own readings, or null where it used none
// but Claude: for a Codex start, its subscription's (codex(): [{ login: { name }, reading }],
// codex-usage.mjs); for a Go start, its own (`goSub`, the queue entry's login.go name; go():
// goUsageBySubscription). A review call (`reviews`, codexReviews') counts to the vendor that ran it: one
// Codex ran, the Codex login it names, every Codex login's where none of them names one; one a Go
// subscription ran, that subscription's (by its number), every Go one's where it names none; one a
// Claude login ran, none but Claude. Each window the percent used, null with no reading.
const pct = (w) => (w && Number.isFinite(w.used) ? w.used : null);
const allowanceRow = (name, r) => ({ name, five_hour: pct(r?.five_hour), seven_day: pct(r?.seven_day), ...(r && 'monthly' in r ? { monthly: pct(r.monthly) } : {}), at: r?.at ?? null });
export function allowanceOf({ runner, subscription, reviews = [], goSub = null }, { codex, go }) {
  const out = {};
  const byCodex = reviews.filter((r) => r.vendor === 'codex');
  if (runner === 'codex' || byCodex.length) {
    const names = new Set([...(runner === 'codex' && subscription ? [subscription] : []), ...byCodex.map((r) => r.login).filter(Boolean)]);
    out.codex = codex().filter((x) => !names.size || names.has(x.login?.name)).map((x) => allowanceRow(x.login?.name ?? null, x.reading));
  }
  const byGo = reviews.filter((r) => r.vendor === GO);
  if (runner === GO || byGo.length) {
    const all = byGo.some((r) => r.n == null);
    const ns = new Set(byGo.map((r) => r.n));
    const mine = (x) => (runner === GO && (!goSub || x.login?.name === goSub)) || all || ns.has(x.login?.n);
    out[GO] = go().filter(mine).map((x) => allowanceRow(x.login?.name ?? null, x.reading));
  }
  return Object.keys(out).length ? out : null;
}

// One ended run's line. `f` is its runFacts, `file` its worker log, `t` its ticket's queue entry, `rec` its
// start record, `login` its login ({ name, account }), `readers` the allowance readers (allowanceOf),
// `triesOf()` its ticket's fix tries matched to their starts (launchOf).
export function sessionLine({ repo, batch, t, f, file, round = null, rec, login, endedAt, readers, triesOf = () => [] }) {
  const session = f.session ?? basename(file);
  const startStage = text(rec?.stage) ?? f.start_stage;
  const start = startKind(startStage);
  const runner = runnerOf(rec);
  const arm = armOf(t, rec, { startStage });
  const onLogins = [...new Set(f.reviews.filter((r) => r.vendor === 'claude').map((r) => readers.claude?.(r.n) ?? null))];
  return {
    v: 1, at: endedAt, repo, batch: batch === STANDING ? null : batch, ticket: t.key, round, pr: t.result?.pr ?? null, session, run: runId(f, file), started_at: f.started, ended_at: endedAt,
    caller: CALLER, start, launch: launchOf(start, start === 'task' ? triesOf() : [], f.started), start_stage: startStage, stage: f.stage, finders: f.finders,
    model: f.model ?? (rec?.model && rec.model !== 'default' ? rec.model : null), effort: text(rec?.effort) ?? f.effort,
    runner, subscription: text(rec?.subscription), login: login?.name ?? null, account: login?.account ?? null,
    attempt: text(rec?.attempt), actual_model: f.actual_model, ...(f.seats.length ? { seats: f.seats } : {}),
    tokens: f.tokens, ...(f.models && Object.keys(f.models).length ? { models: f.models } : {}), ...(f.model_tokens ? { model_tokens: f.model_tokens } : {}), why: f.why ?? (f.tokens ? null : NO_RESULT_WHY),
    usd: f.usd, preflight_usd: f.preflight_usd, ms: f.ms, windows: f.windows,
    arms: arm.arms, arm_applied: arm.applied, arm_why: arm.why,
    escalated: !!rec?.escalate, escalation: text(rec?.escalate), stopped_mid: f.stopped_mid,
    allowance: allowanceOf({ runner, subscription: text(rec?.subscription), reviews: f.reviews, goSub: text(t.login?.go?.name) }, readers),
    ...(onLogins.length ? { claude_reviews: onLogins } : {}),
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
  const L = await import('./logins.mjs');
  const { readSubs } = await import('./desk-env.mjs');
  const subs = once(() => L.numbered(readSubs(L)));
  return { codex: once(() => codexUsageByLogin()), go: once(() => goUsageBySubscription({ held: false })), claude: (n) => subs().find((s) => s.n === n && s.tool === 'claude')?.name };
}

// What a run's line read from its log, which a later reading of the same run must match for the line
// to stand: its tokens, its dollars, its last stage, whether it stopped mid-stage and its last window
// reading (sessionOf), and its preflights' dollars. A start refused after the run ended (a failed
// preflight, a memory hold) leaves its preflight in the ended run's log (pass.mjs logPreflight).
const sessionOf = (l) => [l.tokens, l.usd, l.stage, l.stopped_mid, l.windows?.end ?? null];
const readOf = (l) => JSON.stringify([...sessionOf(l), l.preflight_usd ?? 0]);
const lineId = (key, run, l) => `usage:${key}:${run}:${createHash('sha256').update(readOf(l)).digest('hex').slice(0, 12)}`;
const lineIdOf = (l, key, run) => (l ? lineId(key, run, l) : null);
// This writer's section of the batch's log fingerprints (log-fingerprints.mjs): by log file name, under
// its fingerprint and the review experts, { key, run (null for a log with nothing but preflights), id (the
// line its read gives, lineId), started, seats (shadowSeats') }.
const PRINTS = 'sessions';

// The ledger file, beside the use cache.
export const usageLogPath = (dir = costDir()) => join(dir, 'usage.jsonl');
const lockOf = (path) => `${path}.lock`;
export const LOCK_WAIT_MS = 10_000;

const fileRows = (path) => {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  return jsonEvents(text).filter((l) => l.v === 1);
};
// Every session line the ledger file holds, as written, oldest first; [] where there is none.
export const readUsageLog = (path = usageLogPath()) => fileRows(path).filter((l) => typeof l.run === 'string' && typeof l.ticket === 'string');
// Every call's and shadow seat's line (the header), each `call` once at its latest reading.
export const readCallLog = (path = usageLogPath()) => [...new Map(fileRows(path).filter((l) => typeof l.call === 'string').map((l) => [l.call, l])).values()];

// What one shadow seat used, from its own transcript under its login's `projects` folder
// (<project>/<session>/subagents/agent-<id>.jsonl), since the worker log holds only an early count of a
// subagent's output: { model, tokens, usd }, or null where the transcript is gone or the log names none.
async function shadowUse(projects, { session, agent }) {
  if (!session || !/^[\w-]+$/.test(agent ?? '')) return null;
  const { requestOf, sumRequests } = await import('./cache-report.mjs');
  let dirs = [];
  try { dirs = readdirSync(projects); } catch { return null; }
  for (const d of dirs) {
    let events = [];
    try { events = jsonEvents(readFileSync(join(projects, d, session, 'subagents', `agent-${agent}.jsonl`), 'utf8')); } catch { continue; }
    const { usd, ...tokens } = sumRequests(events);
    return tokenTotal(tokens) ? { model: events.map(requestOf).find(Boolean)?.model ?? null, tokens, usd } : null;
  }
  return null;
}
// The folder a worker log's session kept its transcripts in, from its login (defaultLogin).
async function defaultProjects() {
  const { logLoginDir, loginOf } = await import('./claude-logins.mjs');
  return (stateDir, file) => join(loginOf(logLoginDir(stateDir, basename(file))).dir, 'projects');
}
const NO_SEAT_WHY = 'its transcript was not found, or names a model with no price';
const CODEX_CALL_WHY = 'a Codex call reports no dollars';
const CODEX_SEAT_WHY ='a Codex seat runs outside any Claude session, and its call reports no dollars';

// One call's or seat's line, its `id` a hash of what it read so a reading is written once.
const callLine = (l) => ({ id: `${l.call}:${createHash('sha256').update(JSON.stringify([l.tokens, l.usd])).digest('hex').slice(0, 12)}`, v: 1, ...l });

// Writes a line for every ended run of queue `queue`'s batch that has none, or whose log has grown
// since its line (a session resumed in the same log), from batch state folder `stateDir`, appended to
// the ledger file `path` under its lock, and one for each seat such a run had in shadow. -> the report
// lines: what could not be written, never a figure. Never throws.
// A log whose size and mtime are as the last call read them (the batch's log fingerprints,
// log-fingerprints.mjs), read with the same review experts, and whose run's line the ledger still holds
// as read then, is not read again: its seats still waiting for a transcript are looked for from what that
// call kept. `readLog` reads a log (a test counts them).
export async function recordSessions(stateDir, { queue, path = usageLogPath(), now = new Date(), loginFor = null, readers = null, projectsFor = null, experts = reviewExperts(), waitMs = LOCK_WAIT_MS,
  readLog = readLogFile } = {}) {
  try {
    const { repoDir, batch } = ledgerTarget(queue);
    const repo = basename(repoDir);
    const all = readLines(readUsageLog(path));
    const held = new Map(all.filter((l) => l.repo === repo).map((l) => [`${l.ticket}\0${l.run}`, l]));
    const heldCalls = new Map(readCallLog(path).map((l) => [l.call, l]));
    let projects = projectsFor;
    const q = readQueue(queue);
    const records = spawnRecords(stateDir);
    const login = loginFor ?? await defaultLogin();
    let rd = readers;
    const lazy = { codex: () => [], go: () => [] };
    const out = [];
    const memo = logMemo(fingerprintPath(stateDir), PRINTS);
    // The experts decide which seats a log shows, so a log read with others is read again.
    const sigOf = (print) => (print ? `${print}|${JSON.stringify(experts)}` : null);
    // The line of each seat run `run` (of ticket `key`, its log `file`, started `started`) had in shadow
    // that has none, or none with dollars where its transcript now gives them.
    const seatLines = async (seats, { key, run, started, file }) => {
      for (const s of seats) {
        const call = `shadow:${run}:${s.id}`;
        const was = heldCalls.get(call);
        if (was?.usd != null) continue;
        const codex = s.role === CODEX_ROLE;
        if (!codex) projects ??= await defaultProjects();
        const use = codex ? null : await shadowUse(projects(stateDir, file), s);
        if (was && use?.usd == null) continue;
        out.push(callLine({ at: started, repo, batch: batch === STANDING ? null : batch, ticket: key, caller: CALLER, stage: 'shadow', seat: s.role, of_run: run, call, session: s.session,
          model: use?.model ?? null, tokens: use?.tokens ?? null, usd: use?.usd ?? null, why: use?.usd == null ? (codex ? CODEX_SEAT_WHY : NO_SEAT_WHY) : null }));
      }
    };
    for (const t of batchTickets(q)) {
      // A cloud session leaves no log here and records no usage (its capture is its own ticket).
      if (ranInCloud(t) && !workerLogs(stateDir, t.key, t.added_at).length) continue;
      const logs = workerLogs(stateDir, t.key, t.added_at);
      let tries = null;
      const triesOf = () => (tries ??= ticketTries(ticketStarts(logs), t));
      for (const file of logs) {
        if (!ended(file, t)) continue;
        // Taken before the read, so a log written to between the two is read again next time.
        const sig = sigOf(fingerprintOf(file));
        const was = sig && memo.get(basename(file), sig, (m) => m.key === t.key && (m.run == null || lineIdOf(held.get(`${t.key}\0${m.run}`), t.key, m.run) === m.id));
        if (was) {
          if (was.run != null) await seatLines(was.seats ?? [], { key: t.key, run: was.run, started: was.started, file });
          continue;
        }
        let logText = '';
        try { logText = readLog(file); } catch { continue; }
        if (!logText.split('\n').some((l) => l.trim() && !l.startsWith('{"type":"desk_preflight"'))) {
          if (sig) memo.put(basename(file), sig, { key: t.key, run: null });
          continue;
        }
        const f = runFacts(logText, { experts });
        const run = runId(f, file);
        const seats = shadowSeats(logText, { experts });
        await seatLines(seats, { key: t.key, run, started: f.started, file });
        if (sig) memo.put(basename(file), sig, { key: t.key, run, id: lineId(t.key, run, f), started: f.started, seats });
        const had = held.get(`${t.key}\0${run}`);
        if (had && readOf(had) === readOf(f)) continue;
        // Only a later preflight was added: the session itself ended when its line says, on what it says.
        if (had && JSON.stringify(sessionOf(had)) === JSON.stringify(sessionOf(f))) {
          const line = { ...had, preflight_usd: f.preflight_usd };
          out.push({ ...line, id: lineId(t.key, run, line) });
          continue;
        }
        const rec = recordOf(records, t.key, f.session, f.started);
        const needs = runnerOf(rec) !== 'claude' || f.reviews.length > 0;
        if (needs && !rd) rd = await defaultReaders();
        let endedAt = null;
        try { endedAt = new Date(statSync(file).mtimeMs).toISOString(); } catch { /* moved since */ }
        // Its round as the token log numbers it: a moved-aside log's own, the current one's one past them.
        const round = logRound(file) !== Infinity ? logRound(file) : logs.filter((x) => logRound(x) !== Infinity).length + 1;
        const line = sessionLine({ repo, batch, t, f, file, round, rec, login: login(stateDir, file), endedAt: endedAt ?? now.toISOString(), readers: rd ?? lazy, triesOf });
        out.push({ id: lineId(t.key, run, line), ...line });
      }
    }
    // Each run line's allowance, against every repo's runs on the ledger and those written now.
    const runs = [...all, ...out.filter((l) => typeof l.run === 'string')];
    for (const l of out) if (typeof l.run === 'string') l.spent = spentOf(l, runs);
    appendOnce(path, out, waitMs);
    // Only once the lines are in: a store kept for lines that were not would skip their logs.
    memo.save();
    return [];
  } catch (e) {
    return [`usage ledger: this batch's session lines could not be written (${String(e?.message ?? e).split('\n')[0]})`];
  }
}

// Appends ledger `lines` to the file `path` under its lock. Another writer may have written the same
// reading since: each id once.
function appendOnce(path, lines, waitMs) {
  if (!lines.length) return;
  withDirLock(lockOf(path), () => appendNew(path, lines), { waitMs });
}
function appendNew(path, lines) {
  mkdirSync(join(path, '..'), { recursive: true });
  const ids = new Set(fileRows(path).map((l) => l.id));
  const fresh = lines.filter((l) => !ids.has(l.id));
  if (fresh.length) appendFileSync(path, fresh.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

// Writes the line of each headless call the output file `out` holds, made by `caller` (the header) from
// queue `queue`'s batch at `at`, about the one ticket `ticket` or none. With `id`, the file is one call's
// `--output-format json` result, and a file with none is that call's line all the same, its cost unknown.
// Without one it is a stream-json log, a call for each session it starts; one that died before its session
// began sent nothing and has no line. Each of desk's own `desk_call` lines (triage-log.mjs) is a Codex
// call's: a line for each, a failed one too, its dollars unknown since Codex reports none. Its caller reads the file this once, with no later pass to write a
// line a held lock refused, so it takes no lock: one append never splits a line, and a line two writers
// both wrote is read once (readCallLog). -> the report lines, never a figure. Never throws.
export function recordCalls({ queue, caller, ticket = null, admitted_at = null, id = null, out, at, path = usageLogPath() }) {
  try {
    const { repoDir, batch } = ledgerTarget(queue);
    const repo = basename(repoDir);
    let log = '';
    try { log = readFileSync(out, 'utf8'); } catch { /* the call left no output */ }
    const codex = id ? [] : callEvents(log);
    appendNew(path, codex.map((c) => callLine({ at, repo, batch: batch === STANDING ? null : batch, ticket, admitted_at, caller, call: `${caller}:${c.session_id ?? c.call_id}`,
      session: c.session_id, runner: c.runner, login: c.login, model: c.model, tokens: c.tokens, usd: null, why: CODEX_CALL_WHY })));
    const calls = new Map();
    if (id) {
      const result = lastResult(log);
      calls.set(`${caller}:${repo}:${batch}:${id}`, { session: text(result?.session_id), result });
    } else {
      for (const d of jsonEvents(log)) {
        const session = d.type === 'desk_call' ? null : text(d.session_id);
        if (session) calls.set(`${caller}:${session}`, { session, result: d.type === 'result' ? d : calls.get(`${caller}:${session}`)?.result ?? null });
      }
    }
    appendNew(path, [...calls].map(([call, { session, result }]) => {
      const use = result && logTokenUse(JSON.stringify(result));
      return callLine({ at, repo, batch: batch === STANDING ? null : batch, ticket, admitted_at, caller, call, session, model: use ? tokenRecord([use]).model : null,
        tokens: use ? Object.fromEntries(TOKEN_KINDS.map((k) => [k, use[k]])) : null, usd: Number.isFinite(result?.total_cost_usd) ? result.total_cost_usd : null, why: use ? null : NO_RESULT_WHY });
    }));
    return [];
  } catch (e) {
    return [`usage ledger: a ${caller} call's line could not be written (${String(e?.message ?? e).split('\n')[0]})`];
  }
}

// Collects this batch's cloud sessions' usage refs (cloud-worker.mjs collectCloudUsage) from the checkout
// at `cwd` into their ended records and the ledger file `path`, each line's id once. -> its report lines.
// Never throws.
export function recordCloudUsage(stateDir, { queue, cwd, path = usageLogPath(), waitMs = LOCK_WAIT_MS, ...opts } = {}) {
  try {
    const { repoDir, batch } = ledgerTarget(queue);
    const tickets = Object.fromEntries(batchTickets(readQueue(queue)).map((t) => [t.key, t]));
    const append = (lines) => appendOnce(path, lines, waitMs);
    return collectCloudUsage({ cwd, stateDir, repo: basename(repoDir), batch: batch === STANDING ? null : batch, tickets, append, ...opts });
  } catch (e) {
    return [`cloud usage: this batch's usage refs could not be collected (${String(e?.message ?? e).split('\n')[0]})`];
  }
}

// Writes the line of each ended claim (run-claims.mjs) in lease folder `dir`: what it held of its pool and
// what it spent, once for each claim and epoch, and again once a spend nobody knew is given. A write that
// fails is made by the next call, as an ended claim is kept until its spend is known and for a week after.
// -> the report lines, never a figure. Never throws.
export function recordDebits({ dir, path = usageLogPath(), waitMs = LOCK_WAIT_MS } = {}) {
  try {
    appendOnce(path, readClaims(dir).claims.filter((c) => c.state === 'ended').map((c) => ({
      id: `debit:${tokenOf(c)}:${c.spend === null ? 'unknown' : 'spent'}`, v: 1, at: c.ended_at, debit: tokenOf(c), repo: basename(c.repo_dir), ticket: c.ticket, activity: c.activity, session: c.session,
      pool: c.pool, reserved: c.debit, spent: c.spend, outcome: c.outcome })), waitMs);
    return [];
  } catch (e) {
    return [`usage ledger: the ended claims' lines could not be written (${String(e?.message ?? e).split('\n')[0]})`];
  }
}

// ---- reading it ------------------------------------------------------------------------------------
// The ledger's lines as they stand: each repo, ticket and run's latest reading, by repo, ticket then
// start, each with its ticket's PR, the latest any of its lines recorded, so a line written before the
// PR opened counts to it too.
export function readLines(entries) {
  const latest = new Map();
  for (const l of entries) latest.set(`${l.repo}\0${l.ticket}\0${l.run}`, l);
  const prs = new Map();
  for (const l of entries) if (l.pr != null) prs.set(`${l.repo}\0${l.ticket}`, l.pr);
  return [...latest.values()].map((l) => ({ ...l, pr: prs.get(`${l.repo}\0${l.ticket}`) ?? null }))
    .sort((a, b) => String(a.repo).localeCompare(String(b.repo)) || a.ticket.localeCompare(b.ticket) || String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));
}

const zero = () => Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0]));
const addTokens = (into, t) => { for (const k of TOKEN_KINDS) into[k] += t[k]; };

// The PR roll-up of ledger lines `lines` (readLines'): one row per repo and ticket that has a PR, every
// session line of the ticket in it whatever its time, so the sessions before the PR opened count to it.
// Tokens by type, by model, by caller and by login; `unknown` counts the sessions whose tokens were not
// read, left out of the sums, never zero. With `pr`, only that PR's rows; with `repo`, only that repo's.
//   -> [{ repo, ticket, pr, sessions, unknown, tokens, by_model, by_caller, by_login }]
export function rollup(lines, { pr = null, repo = null } = {}) {
  const rows = new Map();
  for (const l of lines) {
    if (l.pr == null || (pr != null && l.pr !== pr) || (repo != null && l.repo !== repo)) continue;
    const k = `${l.repo}\0${l.ticket}#${l.pr}`;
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

// ---- what one ticket cost ---------------------------------------------------------------------------
// How far apart a start's own record and its log's times may be and still be one start: spawn-worker.sh
// writes both at once, and a session that ended at once leaves its log's last write just before the record.
const START_SLACK_MS = 5000;
const timeOf = (iso) => Date.parse(iso ?? '');
// Whether run `l` (a ledger line) holds start `s` ({ session, at }): a start of its session made while it
// ran. A start with no time is held by any run of its session, and one with no session by any run.
export function holdsStart(l, s) {
  if (s.session == null) return true;
  if (l.session !== s.session) return false;
  return !(timeOf(s.at) < timeOf(l.started_at) - START_SLACK_MS || timeOf(s.at) > timeOf(l.ended_at) + START_SLACK_MS);
}

// A run's dollars before its preflights, and with them, or null where they are not known. A Codex build's line
// written before runFacts read a result event with no cost as unknown holds 0.
const ownUsd = (l) => (Number.isFinite(l.usd) && !(l.runner === 'codex' && l.usd === 0) ? l.usd : null);
export const runUsd = (l) => { const usd = ownUsd(l); return usd == null ? null : usd + (l.preflight_usd ?? 0); };

// Each run's reading among ledger entries `entries`, by run: its latest line, whose place the use cache's
// reading of it (tokens with no `usd` field) never takes.
function latestRuns(entries) {
  const byRun = new Map();
  for (const l of entries) if ('usd' in l || !byRun.has(l.run)) byRun.set(l.run, l);
  return byRun;
}

// Whether ticket `key`'s runs in `entries` hold the dollars, and the preflights' dollars, that its worker
// logs in batch state folders `stateDirs` give now. A log can grow after its line is written (a resume in
// it, a refused start's preflight), and the line is written again only as that batch's pass ends
// (recordSessions), so a reader before then finds the old figure. A run whose log is gone stands on its
// line; a log that cannot be read is no match. With `memo` (log-fingerprints.mjs journalMemo), a log is read
// again only once it, or the code that reads it, changes.
export function matchesLogs(entries, stateDirs, key, { memo = null } = {}) {
  const byRun = latestRuns(entries);
  return stateDirs.flatMap((dir) => workerLogs(dir, key)).every((file) => {
    let f;
    try { f = memo ? keptDollars(memo, file) : dollarsOf(file); } catch { return false; }
    const l = byRun.get(f.run);
    return !l || ((l.usd ?? null) === f.usd && (l.preflight_usd ?? 0) === f.preflight_usd);
  });
}
// Worker log `file`'s run and what it gives as that run's dollars, by the readers runFacts takes them from.
function dollarsOf(file) {
  const log = readLogFile(file);
  const start = runStart(log);
  return { run: runId(start, file), usd: runDollars(start, codexUsage(log)), preflight_usd: preflightUsage(log).cost };
}
function keptDollars(memo, file) {
  // Taken before the read, so a log written to between the two is read again next time.
  const print = fingerprintOf(file);
  if (!print) return dollarsOf(file);
  const sig = `${print}|${rowReaders()}`;
  return memo.get(`log|${file}`, sig) ?? memo.put(`log|${file}`, sig, dollarsOf(file));
}

// What a ticket cost, from every reading `entries` of its runs, oldest first: each run identity once,
// whatever number of readings name it (latestRuns), its dollars and its preflights'. `starts` are the
// starts expected among them ({ session, at }), and `runs` how many runs its worker logs hold. A run with
// no dollars recorded, or one expected with no line, leaves the cost null, never the sum of the rest.
// `by_stage` is each stage the runs started at (a fresh session's stage, `resume`, or `task` for a fix try),
// or `escalation` for a Fable try's run, which starts on its own model, in the order first reached, its
// dollars null where a run of it has none. `calls` are the ticket's call and
// shadow seat lines (readCallLog), each once: a call adds its dollars under its caller, or leaves the cost
// null where they are not known; a seat's dollars are in its run's already, so they move from the run's
// stage to `shadow` and the cost stays, and a seat with none known stays in its run's stage.
//   -> { cost, by_stage: [{ stage, runs, usd }] }
export function ticketRunCost(entries, { starts = [], runs = 0, calls = [] } = {}) {
  const held = [...latestRuns(entries).values()].sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));
  const absent = runs > held.length || starts.some((s) => !held.some((l) => holdsStart(l, s)));
  const stages = new Map();
  let cost = absent ? null : 0;
  const plus = (n, usd) => (n == null || usd == null ? null : n + usd);
  const put = (stage, usd) => {
    const s = stages.get(stage) ?? { stage, runs: 0, usd: 0 };
    stages.set(stage, { stage, runs: s.runs + 1, usd: plus(s.usd, usd) });
  };
  for (const l of held) {
    const usd = runUsd(l);
    const seats = calls.filter((c) => c.of_run === l.run);
    put(runStage(l), plus(usd, -seats.reduce((n, c) => n + (c.usd ?? 0), 0)));
    for (const c of seats) put(c.stage, c.usd);
    cost = plus(cost, usd);
  }
  for (const c of calls) {
    if (c.of_run != null) continue;
    put(c.caller, c.usd);
    cost = plus(cost, c.usd);
  }
  return { cost, by_stage: [...stages.values()] };
}

// ---- each routing decision's outcome ----------------------------------------------------------------
// A sum, or null where any part of it, or every part, is not known.
const known = (list) => (list.length && list.every(Number.isFinite) ? list.reduce((n, x) => n + x, 0) : null);

// The PRs of ticket `ticket` among merge log `events` (merge-log.mjs) that merged in GitHub repo `ghRepo`,
// each once as first recorded: a merger that reads it merged again records it at that later time. A line
// naming no ticket is the ticket's by its PR, one of `prs`.
function acceptedHeads(events, { ghRepo, ticket, prs }) {
  const byPr = new Map();
  for (const e of events) {
    if (e?.event !== 'merged' || !sameRepo(e.repo, ghRepo)) continue;
    if (!byPr.has(String(e.pr)) && (e.ticket ? e.ticket === ticket : prs.has(String(e.pr)))) byPr.set(String(e.pr), { pr: Number(e.pr), head: e.sha, at: e.at });
  }
  return [...byPr.values()];
}

// Ticket `ticket`'s routing decisions in repo `repo` (a slug, which names its owner), each joined once with
// its reservation, the model it is proven to have run, its stages, time and cost, its review seats and its
// result.
// Every source is narrowed to that repo and ticket here, and a row is built field by field, so nothing else
// a source holds (an account, a login, a prompt, another repo's ticket of the same key) reaches it.
//   attempts   the ticket's (model-router-evidence.mjs attemptEvidence), from `repo`'s own state folder
//   entries    the ledger's session lines (readUsageLog), and `calls` its call and seat lines (readCallLog)
//   merges     the merge log's events (merge-log.mjs readLog), `ghRepo` the repo's GitHub name
//   -> { repo, ticket, cost, by_kind, accepted, attempts }
//   cost       ticketRunCost's: each run at its latest reading, and each call, once; null while any is unknown
//   by_kind    { <kind>: { attempts, usd } } of the attempts that started, so `fix` and `restarted` are what
//              retries cost
//   accepted   each merged PR once: { pr, head, at, attempt, session, held }, `attempt` the one that had the
//              ticket when it merged
//   attempts   `held` says why one may not be counted as verified work, empty only where nothing is missing:
//              not_started, no_decision (no launch evidence), model_unverified, cost_unknown, superseded,
//              stale_result, no_result. `in_ledger` is whether its `lines` hold every one of its starts
export function attemptOutcomes({ repo, ghRepo, ticket, attempts, entries, calls = [], merges = [] }) {
  if (!repo || !ghRepo || !ticket) throw new Error('outcomes are read for one repo and one ticket');
  const own = (l) => l.repo === repo && l.ticket === ticket;
  const mine = entries.filter(own);
  // Each session's runs, in the order they started: an attempt starts one session, which a resume carries on.
  const bySession = Map.groupBy([...latestRuns(mine).values()].sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? ''))), (l) => l.session);
  // Runs whose start left no evidence here still cost what they cost.
  const seen = new Set(attempts.map((a) => a.session).filter(Boolean));
  const unlaunched = [...bySession].filter(([session]) => !seen.has(session))
    .map(([session, [first]]) => ({ attempt: first.attempt ?? null, session, at: first.started_at, decision: false, started: true }));
  const all = [...attempts, ...unlaunched];
  const startsOf = (a) => (a.starts?.length ? a.starts : [null]).map((at) => ({ session: a.session, at }));
  // A session's runs are its first attempt's: a fix sent to a live cloud session adds to the same run, whose
  // cost cannot be split, so the fix's own is unknown.
  const taken = new Set();
  const rows = all.map((a) => {
    const its = (a.decision && !a.session) || taken.has(a.session) ? [] : bySession.get(a.session) ?? [];
    if (a.session) taken.add(a.session);
    const actual = a.actual_model ?? its.map((l) => l.actual_model).find(Boolean) ?? null;
    // A start no run holds, such as a resume still going, has a cost not known yet.
    const in_ledger = startsOf(a).every((s) => its.some((l) => holdsStart(l, s)));
    const usd = in_ledger ? known(its.map(runUsd)) : null;
    const fence = a.fence ?? null;
    const held = !a.started ? ['not_started'] : [
      ...(a.decision ? [] : ['no_decision']), ...(actual ? [] : ['model_unverified']), ...(usd == null ? ['cost_unknown'] : []),
      ...(fence ? [fence] : a.result ? [] : ['no_result']),
    ];
    return {
      attempt: a.attempt, session: a.session ?? null, at: a.at ?? null, kind: a.kind ?? 'unknown', path: a.path ?? null, outcome: a.outcome ?? null,
      case_revision: a.case_revision ?? null, configured: a.configured ?? null, drawn: a.drawn ?? null, preflight: a.preflight ?? null, fallback: a.fallback ?? null,
      reservation: a.reservation ?? null, actual_model: actual, model_proof: actual ? 'init' : 'unverified',
      start_stage: its[0]?.start_stage ?? null, stage: its.at(-1)?.stage ?? null,
      launch_ms: a.elapsed_ms ?? null, started_at: its[0]?.started_at ?? null, ended_at: its.at(-1)?.ended_at ?? null, ms: known(its.map((l) => l.ms)),
      usd, tokens: its.length && its.every((l) => l.tokens) ? its.reduce((sum, l) => { addTokens(sum, l.tokens); return sum; }, zero()) : null,
      seats: its.flatMap((l) => l.seats ?? []).map(({ review, role, input, output }) => ({ review, role, input, output })),
      result: a.result ? { class: a.result.class, at: a.result.at, cut: a.result.cut ?? null } : null, held, lines: its.map((l) => l.id), in_ledger,
    };
  }).sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  const started = rows.filter((r) => !r.held.includes('not_started'));
  const by_kind = {};
  for (const kind of new Set(started.map((r) => r.kind))) {
    const its = started.filter((r) => r.kind === kind);
    by_kind[kind] = { attempts: its.length, usd: known(its.map((r) => r.usd)) };
  }
  const accepted = acceptedHeads(merges, { ghRepo, ticket, prs: new Set(mine.filter((l) => l.pr != null).map((l) => String(l.pr))) }).map((m) => {
    const by = started.findLast((r) => Date.parse(r.at) <= Date.parse(m.at));
    return { ...m, attempt: by?.attempt ?? null, session: by?.session ?? null, held: by?.held ?? ['no_attempt'] };
  });
  const { cost } = ticketRunCost(mine, { starts: all.filter((a) => a.started).flatMap(startsOf), calls: calls.filter(own) });
  return { repo, ticket, cost, by_kind, accepted, attempts: rows };
}

// ---- what a month's plans cost per verified task ------------------------------------------------------
const FORECAST_DAYS = 7;
const sumOf = (list) => list.reduce((n, x) => n + x, 0);
const reasons = (list) => [...new Set(list)].sort();
const UNREAD_POINTS = Object.freeze({ five_hour: null, seven_day: null });
// The subscriptions a run spent, as quota-snapshot.mjs keyOf names them (null for one its line does not name),
// each with the points of its windows the run used: `points` of the one it ran on, and unread for one only its
// review calls ran on. A line that shows such a call and no plan for it was written before `claude_reviews` was.
export function spendsOf(l, points) {
  const runner = l.runner ?? 'claude', name = onClaude(l) ? l.login : l.subscription;
  const named = Object.entries(l.allowance ?? {}).flatMap(([kind, rows]) => (rows.length ? rows : [{}]).map((r) => (r.name ? `${kind} ${r.name}` : null)));
  const reviewed = (l.claude_reviews ?? []).map((login) => (login ? `claude ${login}` : null));
  const others = [...named, ...reviewed, ...(l.finders?.includes('codex') && !named.length && !reviewed.length ? [null] : [])];
  const own = name ? `${runner} ${name}` : null;
  const spends = new Map(others.map((pool) => [pool, UNREAD_POINTS]));
  // A run whose own subscription is named only in `allowance`, as an OpenCode Go one's is, is there already.
  if (own || !l.allowance?.[runner]) spends.set(own, points);
  return spends;
}

// What each plan cost in UTC month `month` over the tasks whose work was verified and accepted in it: its whole
// fee, the unused part and the runs that came to nothing included. A fee is split once, by the points of the
// 7-day limit each workload's runs used, the unused part following them; what the readings saw used beyond
// those runs (a person's own sessions) is `other_use` and is charged to no task. What no reading shows as used
// or as unused is `unread`: it may be idle or other use, so a task's cost is a range, its `low` without that part
// and its `high` with it. Four things are kept apart: the plan fee, the marginal cash (the overage), the quota in
// points, and the attempts with what their tokens would have cost at API prices, beside the accepted tasks.
//   entries     the ledger's session lines (readUsageLog)
//   outcomes    attemptOutcomes' answer for each of their tickets. A task counts once, in the month its first
//               merge with nothing `held` against it falls in; a merge with anything held is `unverified`
//   workloadOf  (repo, ticket) -> the name of the workload its tasks compare within, or null
//   pointsOf    (line) -> { five_hour, seven_day }: the points of each window the run used, null where unread
//   snapshots, billing   quota-snapshot.mjs readSnapshots and readBilling; `fx` as costs.mjs takes it
// Money is in whole millionths, `usd` as billed and `gbp` null where no rate covers it (`gbp_why`).
//   -> { v, month, pools: [{ pool, status, why, runs, unread_runs, fee, overage, quota, split, capacity }],
//        workloads: [{ workload, status, why, tasks, attempts, points, plan, per_task }], overall }
//   per_task    { usd: { low, high }, gbp: { low, high } | null, points }
//   status      `measured`, `estimated` where `unread` makes the cost a range, or `insufficient_evidence` with a
//               null figure and its reasons in `why`:
//               month_not_over, fee_not_entered, too_few_readings, run_use_unread, no_measured_use,
//               pool_unknown, workload_unknown, no_accepted_task, incompatible_workload
export function planCosts({ month, now = Date.now(), entries, outcomes, workloadOf, pointsOf, snapshots, billing, fx = [] }) {
  const from = keyMs(`${month}-01`), to = keyMs(`${addMonths(month, 1)}-01`);
  const inMonth = (iso) => timeOf(iso) >= from && timeOf(iso) < to;
  const taskOf = (x) => `${x.repo}\0${x.ticket}`;
  const runs = readLines(entries).filter((l) => inMonth(l.ended_at ?? l.at))
    .map((l) => ({ l, task: taskOf(l), workload: workloadOf(l.repo, l.ticket) ?? null, spends: spendsOf(l, pointsOf(l)) }));
  const { cash: cashOf } = readingsOf({ snapshots, billing });
  const statusOf = (why, ranged) => (why.length ? INSUFFICIENT : ranged ? 'estimated' : 'measured');
  const verdictOf = (o) => {
    const first = (list) => list.map((a) => a.at).sort((a, b) => timeOf(a) - timeOf(b))[0];
    const verified = first(o.accepted.filter((a) => !a.held.length));
    if (verified) return inMonth(verified) ? 'accepted' : null;
    return o.accepted.some((a) => inMonth(a.at)) ? 'unverified' : null;
  };
  const merged = new Map(outcomes.map((o) => [taskOf(o), { workload: workloadOf(o.repo, o.ticket) ?? null, verdict: verdictOf(o) }]).filter(([, m]) => m.verdict));

  const names = [...new Set([...runs.flatMap((r) => [...r.spends.keys()]), ...billing.rows.filter((r) => r.month === month).map(keyOf), ...snapshots.filter((r) => monthOf(r.day) === month).map(keyOf)])].filter(Boolean).sort();
  const pools = names.map((pool) => {
    const its = runs.filter((r) => r.spends.has(pool)).map((r) => ({ ...r, points: r.spends.get(pool) }));
    const unread = its.filter((r) => !Number.isFinite(r.points.seven_day)).length;
    const cash = cashOf(pool, month);
    const use = monthUse(snapshots, pool, month);
    const groups = [...Map.groupBy(its, (r) => r.workload)].map(([workload, rs]) => ({ workload, points: sumOf(rs.map((r) => r.points.seven_day ?? 0)) }));
    const tasks = sumOf(groups.map((g) => g.points));
    const why = reasons([...(now < to ? ['month_not_over'] : []), ...(cash?.fee == null ? ['fee_not_entered'] : []), ...(use.why ? [use.why] : []),
      ...(unread ? ['run_use_unread'] : []), ...(its.length && !unread && !tasks ? ['no_measured_use'] : [])]);
    // Both what the readings show used and what the runs show used are the least that was.
    const used = Math.max(use.low ?? 0, tasks), capacity = Math.max(use.capacity ?? 0, used);
    const unused = Math.max(0, capacity - Math.max(use.high ?? 0, used)), unseen = capacity - used - unused;
    const latest = snapshots.filter((r) => keyOf(r) === pool && timeOf(r.at) <= now).reduce((a, r) => (a && timeOf(a.at) >= timeOf(r.at) ? a : r), null);
    const row = { pool, status: statusOf(why, unseen > 0), why, runs: its.length, unread_runs: unread, fee: usdMicros(cash?.fee), overage: usdMicros(cash?.overage),
      quota: use.why ? null : { capacity: points2(capacity), tasks: unread ? null : points2(tasks), other_use: unread ? null : points2(used - tasks), unused: { low: points2(unused), high: points2(unused + unseen) }, readings: use.readings },
      split: null, capacity: capacityEstimate({ row: latest, samples: its.map((r) => ({ points: r.points, ms: r.l.ms })), slots: 1 + Math.max(0, ...its.map((r) => Number(r.l.spent?.others) || 0)), now, until: now + FORECAST_DAYS * DAY_MS }) };
    if (why.length) return row;
    const got = splitPlanFee({ fee: { name: pool, at: new Date(from).toISOString(), until: new Date(to - 1).toISOString(), amount: row.fee, currency: 'USD', tax: null, tax_rate: null }, fx,
      weights: [...groups.flatMap((g) => [g.points, unused * g.points / tasks, unseen * g.points / tasks]), used - tasks, tasks ? 0 : unused + unseen] });
    const part = (i) => ({ usd: got.amount[i], gbp: got.gbp?.[i] ?? null });
    return { ...row, split: { workloads: groups.map((g, i) => ({ ...g, points: points2(g.points), used: part(3 * i), unused: part(3 * i + 1), unread: part(3 * i + 2) })), other_use: part(3 * groups.length), unallocated: part(3 * groups.length + 1), gbp_why: got.missing.gbp ?? null } };
  });

  const byName = new Map(pools.map((p) => [p.pool, p]));
  const plus = (list) => ({ usd: known(list.map((m) => m.usd)), gbp: known(list.map((m) => m.gbp)) });
  const workloads = [...new Set([...runs.map((r) => r.workload), ...[...merged.values()].map((m) => m.workload)])].sort((a, b) => String(a).localeCompare(String(b))).map((workload) => {
    const its = runs.filter((r) => r.workload === workload);
    const count = (verdict) => [...merged.values()].filter((m) => m.workload === workload && m.verdict === verdict).length;
    const tasks = { worked: new Set(its.map((r) => r.task)).size, accepted: count('accepted'), unverified: count('unverified') };
    const spent = [...new Set(its.flatMap((r) => [...r.spends.keys()]))];
    const quota = known(its.flatMap((r) => [...r.spends.values()].map((p) => p.seven_day)));
    const costWhy = reasons([...spent.flatMap((p) => byName.get(p)?.why ?? ['pool_unknown']), ...(its.length && quota !== 0 ? [] : ['no_measured_use'])]);
    const parts = costWhy.length ? [] : spent.map((p) => byName.get(p).split).map((s) => ({ s, w: s.workloads.find((x) => x.workload === workload) }));
    const [used, unused, unread] = ['used', 'unused', 'unread'].map((k) => plus(parts.map((x) => x.w[k])));
    const low = plus([used, unused]), high = plus([low, unread]);
    const why = reasons([...costWhy, ...(workload == null ? ['workload_unknown'] : []), ...(tasks.accepted ? [] : ['no_accepted_task'])]);
    const each = (k) => (low[k] == null ? null : { low: Math.round(low[k] / tasks.accepted), high: Math.round(high[k] / tasks.accepted) });
    return { workload, status: statusOf(why, unread.usd > 0), why, tasks,
      attempts: { runs: its.length, retries: its.filter((r) => r.l.start !== 'fresh').length, api_equivalent_usd: known(its.map((r) => runUsd(r.l))), ms: known(its.map((r) => r.l.ms)) },
      points: points2(quota), plan: parts.length ? { used, unused, unread, gbp_why: low.gbp == null ? parts.map((x) => x.s.gbp_why).find(Boolean) ?? null : null } : null,
      per_task: why.length ? null : { usd: each('usd'), gbp: each('gbp'), points: points2(quota / tasks.accepted) } };
  });
  const only = workloads.length === 1 ? workloads[0] : null;
  const overallWhy = only ? only.why : workloads.length ? ['incompatible_workload'] : ['no_accepted_task'];
  return { v: 1, month, pools, workloads, overall: { status: only?.status ?? INSUFFICIENT, why: overallWhy, per_task: only?.per_task ?? null } };
}
const usdMicros = (n) => (n == null ? null : Math.round(n * 1e6));
const points2 = (n) => (n == null ? null : Math.round(n * 100) / 100);

// The account each login among ledger lines `lines` spends, as a line naming both gives it, for
// logins.mjs lineAccount: (name) -> account | null.
export function accountsOf(lines) {
  const m = new Map();
  for (const o of lines ?? []) if (o?.login && typeof o.account === 'string' && o.account.trim()) m.set(o.login, o.account.trim().toLowerCase());
  return (name) => m.get(name) ?? null;
}
// The other Claude runs among ledger lines `lines` live on run `l`'s account (lineAccount, a login-only line
// taking its login's account) while it ran: each repo, ticket and run once, its own left out. A line with
// no times, or naming neither login nor account, overlaps none.
export function othersLive(l, lines) {
  const accountOf = accountsOf(lines);
  const keyOf = (x) => (x?.login || (typeof x?.account === 'string' && x.account.trim()) ? lineAccount(x, accountOf).key : null);
  const who = keyOf(l), from = timeOf(l?.started_at), to = timeOf(l?.ended_at ?? l?.at);
  if (!who || !onClaude(l) || !Number.isFinite(from) || !Number.isFinite(to)) return 0;
  const seen = new Set([`${l.repo}\0${l.ticket}\0${l.run}`]);
  let n = 0;
  for (const o of lines) {
    const k = `${o.repo}\0${o.ticket}\0${o.run}`;
    if (o.location === 'cloud' || !onClaude(o) || typeof o.run !== 'string' || seen.has(k) || keyOf(o) !== who) continue;
    if (timeOf(o.started_at) < to && timeOf(o.ended_at ?? o.at) > from) { seen.add(k); n += 1; }
  }
  return n;
}
// What a run's line records it spent of its login's allowance: each window's points (windowPoints, null
// where unreadable) and how many other runs were live on the login meanwhile (othersLive).
export const spentOf = (l, lines) => ({ five_hour: windowPoints(l, 'five_hour'), seven_day: windowPoints(l, 'seven_day'), others: othersLive(l, lines) });

// The stage a run is costed under in ticketRunCost's `by_stage`.
export const runStage = (l) => (l.escalation === 'fable' ? 'escalation' : l.start_stage ?? 'not recorded');
// The points of its login's 7-day window (or `window`, five_hour) a run's own readings saw used, from its
// first reading to its last (`windows`), or null where it holds no reading at either end, only one reading
// (both ends are that one; a line written before `readings` was recorded counts as one where its ends are
// the same reading), or they fall in different windows (bench-quota.mjs SAME_WINDOW_S). Any other session
// on the login in that time is counted with it.
export function windowPoints(l, window = 'seven_day') {
  const [a, b] = [l?.windows?.start?.[window], l?.windows?.end?.[window]];
  const one = l?.windows?.readings == null ? a?.utilization === b?.utilization && a?.resetsAt === b?.resetsAt : l.windows.readings < 2;
  if (one || !Number.isFinite(a?.utilization) || !Number.isFinite(b?.utilization)
    || !(Math.abs(a.resetsAt - b.resetsAt) <= SAME_WINDOW_S) || b.utilization < a.utilization) return null;
  return Math.round((b.utilization - a.utilization) * 1e4) / 100;
}
// Each stage's runs among readings `entries` (each run once, as ticketRunCost reads them) and the 7-day
// points they saw used (windowPoints), null where a run of it has none.
//   -> [{ stage, runs, points }]
export function pointsByStage(entries) {
  const stages = new Map();
  for (const l of latestRuns(entries).values()) {
    const k = runStage(l);
    const s = stages.get(k) ?? { stage: k, runs: 0, points: 0 };
    const p = windowPoints(l);
    stages.set(k, { stage: k, runs: s.runs + 1, points: s.points == null || p == null ? null : Math.round((s.points + p) * 100) / 100 });
  }
  return [...stages.values()];
}

// ---- reconciliation ---------------------------------------------------------------------------------
const within = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(a, b);

// Each line against its run's worker log now, and the month's lines against the use reading, in tokens
// of every type. `logs` maps a line's run to its worker log's text (a run with none is not checked).
// `use` is a readUse reading for `month` ({ year, month }): the month's ledger total is its lines that
// ended in the month and ran on a Claude login (runner `claude`), and its use total those same sessions'
// tokens in the reading. The reading reads the Claude logins' transcripts only, so a Codex start's or an
// endpoint start's line (its config folder is read only while it runs, claude-logins.mjs) is left out of
// both sides; and a worker session with no line (a start's preflight, a session still running) is not
// one of the lines, so it is in neither. -> { ok, sessions: [{ ticket, session, run, ledger, log }], month:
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
    // A cloud session's tokens are on no login's transcripts here, so the use reading never holds them.
    const mine = lines.filter((l) => l.tokens && l.runner === 'claude' && l.location !== 'cloud' && inMonth(l.ended_at ?? l.started_at));
    const ledger = mine.reduce((n, l) => n + tokenTotal(l.tokens), 0);
    const total = [...new Set(mine.map((l) => l.session))].map((sid) => use.sessions?.[sid]).filter(Boolean).reduce((n, s) => n + tokenTotal(s), 0);
    m = { ledger, use: total };
    if (!within(ledger, total, tolerance)) {
      problems.push(`month ${month.year}-${String(month.month).padStart(2, '0')}: ledger ${ledger} tokens, subscription use reading ${total} worker tokens, more than ${tolerance * 100}% apart`);
    }
  }
  return { ok: problems.length === 0, sessions, month: m, problems };
}

// The sessions the worker logs of shipments `rows` (shipments.mjs shippedRows) hold against those of ledger
// lines `lines` (readLines'), matched by repo, ticket and session, in dollars before preflights. A ledger
// session counts where a row holds it or it ended in the span a row's logs are counted over, so work on a
// ticket that has not merged is on neither side. `unread` sessions have no dollars recorded, on either side for
// one in both, and are left out of the dollars; `cloud` ones leave no worker log.
//   -> { both: { sessions, unread, log_usd, ledger_usd, difference, differ, apart_usd },
//        log_only: { sessions, unread, usd }, ledger_only: { sessions, unread, usd, cloud } }
//   `difference` is the ledger's dollars less the logs', `differ` how many sessions are a cent or more apart
//   and `apart_usd` what those add up to, whichever side is higher
export function matchSessions(rows, lines) {
  const logs = new Map(), held = new Map(), spans = new Map();
  const put = (map, k, usd, cloud = false) => {
    const had = map.get(k);
    map.set(k, { usd: had ? known([had.usd, usd]) : usd, cloud });
  };
  for (const r of rows) {
    const ticket = `${r.slug}\0${r.key}`;
    for (const c of r.run_costs ?? []) put(logs, `${ticket}\0${c.session}`, c.usd);
    if (r.counted) spans.set(ticket, [...(spans.get(ticket) ?? []), r.counted]);
  }
  for (const l of lines) {
    const ticket = `${l.repo}\0${l.ticket}`, k = `${ticket}\0${l.session}`, at = timeOf(l.ended_at ?? l.at);
    if (logs.has(k) || spans.get(ticket)?.some((s) => at >= timeOf(s.from) && !(at >= timeOf(s.until)))) put(held, k, ownUsd(l), l.location === 'cloud');
  }
  const cents = (list) => Math.round(sumOf(list) * 100) / 100;
  const alone = (map, other) => {
    const its = [...map].filter(([k]) => !other.has(k)).map(([, s]) => s);
    const read = its.filter((s) => s.usd != null);
    return { sessions: its.length, unread: its.length - read.length, usd: cents(read.map((s) => s.usd)), cloud: its.filter((s) => s.cloud).length };
  };
  const both = [...logs].filter(([k]) => held.has(k)).map(([k, s]) => ({ log: s.usd, ledger: held.get(k).usd }));
  const read = both.filter((s) => s.log != null && s.ledger != null);
  const apart = read.map((s) => Math.abs(s.ledger - s.log)).filter((d) => Math.round(d * 100) >= 1);
  const [log_usd, ledger_usd] = [cents(read.map((s) => s.log)), cents(read.map((s) => s.ledger))];
  const { cloud: _none, ...log_only } = alone(logs, held);
  return { both: { sessions: both.length, unread: both.length - read.length, log_usd, ledger_usd, difference: cents([ledger_usd, -log_usd]), differ: apart.length, apart_usd: cents(apart) },
    log_only, ledger_only: alone(held, logs) };
}

// The worker logs of queue `queue`'s batch by run, for reconcile.
export function logsByRun(stateDir, queue) {
  const out = new Map();
  for (const t of batchTickets(readQueue(queue))) {
    for (const file of workerLogs(stateDir, t.key)) {
      let logText = '';
      try { logText = readLogFile(file); } catch { continue; }
      out.set(runId(runFacts(logText), file), logText);
    }
  }
  return out;
}

// planCosts for UTC month `month` from this computer's records, across every repo set up on it. Tasks compare
// within one repo and one triaged size, unless `workloadOf` groups them otherwise.
export async function readPlanCosts(E, { month, fx = [], now = Date.now(), workloadOf = null }) {
  const { planPoints, ticketReader } = await import('./ticket-records.mjs');
  const { readLog } = await import('./merge-log.mjs');
  const { allBatches } = await import('./batches.mjs');
  const { SHARED_ACCOUNTS_KEY, sharedAccountsOf } = await import('./machine.mjs');
  const { readBilling, readSnapshots } = await import('./quota-snapshot.mjs');
  const { accounts: shared, problem } = sharedAccountsOf(E.machineValue(SHARED_ACCOUNTS_KEY));
  // Read as none, another computer's use would be charged to this one's tasks.
  if (problem) throw new Error(problem);
  const entries = readUsageLog(), calls = readCallLog(), merges = readLog();
  const repos = new Map(E.configuredRepos().map((r) => [r.slug, { ghRepo: r.ghRepo, tickets: ticketReader(allBatches(r.slug).map((b) => b.state)) }]));
  const inMonth = merges.filter((m) => m?.event === 'merged' && String(m.at).startsWith(month));
  // Each ticket with every PR its lines recorded, as attemptOutcomes matches a merge to it.
  const worked = [...Map.groupBy(entries, (l) => `${l.repo}\0${l.ticket}`).values()].map((ls) => ({ repo: ls[0].repo, ticket: ls[0].ticket, entries: ls, prs: new Set(ls.map((l) => String(l.pr))) }));
  const outcomes = worked.filter((t) => repos.has(t.repo) && inMonth.some((m) => (m.ticket ? m.ticket === t.ticket : t.prs.has(String(m.pr)))))
    .map(({ repo, ticket, entries: ls }) => { const { ghRepo, tickets } = repos.get(repo); return tickets.outcome({ repo, ghRepo, ticket, entries: ls, calls, merges }); });
  const bySize = (repo, ticket) => {
    const size = repos.get(repo)?.tickets.size(ticket) ?? null;
    return size && `${repo} ${size}`;
  };
  return planCosts({ month, now, entries, outcomes, workloadOf: workloadOf ?? bySize, pointsOf: planPoints(readLines(entries), shared), snapshots: readSnapshots(), billing: readBilling(), fx });
}

// ---- CLI -------------------------------------------------------------------------------------------
const USAGE = 'usage: usage-ledger.mjs record | rollup [--pr <n>] | reconcile [--month <YYYY-MM>] [--no-month] | reconcile --week [<YYYY-MM-DD>] | outcomes <TICKET> | plan-cost <YYYY-MM> [--rates <file.json>] | admission <TICKET> | triage <TICKET> <log> <started> [<admitted>]';
const usage = () => { console.error(USAGE); process.exit(2); };
// What each subcommand runs, given its arguments, a reader of its options, desk-env's exports, and the
// queue's file, repo and batch.
export const SUBCOMMANDS = {
    async record({ E, queue }) {
      const lines = await recordSessions(E.stateDir(), { queue });
      for (const l of lines) console.error(l);
      process.exit(lines.length ? 1 : 0);
    },
    triage({ args, queue }) {
      const [ticket, out, at, admitted] = args;
      if (!ticket || !out || !Number.isFinite(Date.parse(at ?? ''))) usage();
      const lines = recordCalls({ queue, caller: 'triage', ticket, admitted_at: admitted || null, out, at });
      for (const l of lines) console.error(l);
      process.exit(lines.length ? 1 : 0);
    },
    admission({ args, queue }) {
      const [ticket] = args;
      if (!ticket) usage();
      // One that has finished is triaged for its next admission.
      let t = null;
      try { t = readQueue(queue).tickets[ticket]; } catch { /* no queue yet: in no admission */ }
      if (t && !FINISHED.includes(t.state)) console.log(t.added_at ?? '');
    },
    rollup({ opt, repo }) {
      const pr = opt('--pr') == null ? null : Number(opt('--pr'));
      if (pr != null && !Number.isInteger(pr)) usage();
      for (const r of rollup(readLines(readUsageLog()), { pr, repo })) console.log(JSON.stringify(r));
    },
    async outcomes({ args, E, repo }) {
      const [ticket] = args;
      if (args.length !== 1 || !E.SAFE_ID.test(ticket)) usage();
      const { attemptEvidence } = await import('./model-router-evidence.mjs');
      const { readLog } = await import('./merge-log.mjs');
      console.log(JSON.stringify(attemptOutcomes({ repo, ghRepo: E.ghRepo(), ticket, attempts: attemptEvidence(E.stateDir(), ticket), entries: readUsageLog(), calls: readCallLog(), merges: readLog() }), null, 2));
    },
    async 'plan-cost'({ args, opt, E }) {
      const [month] = args, rates = opt('--rates');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '') || rates === '' || args.length !== (rates == null ? 1 : 3)) usage();
      const fx = rates == null ? [] : JSON.parse(readFileSync(rates, 'utf8')).fx ?? [];
      console.log(JSON.stringify(await readPlanCosts(E, { month, fx }), null, 2));
    },
    async reconcile({ args, opt, E, queue, repo, batch }) {
      if (args.includes('--week')) return reconcileWeek(args);
      const m = opt('--month') ?? new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) usage();
      const [year, month] = m.split('-').map(Number);
      const all = readLines(readUsageLog());
      // The use reading takes seconds over every login's transcripts; --no-month leaves it out.
      let use = null, why = '--no-month';
      if (!args.includes('--no-month')) {
        try { use = (await import('./subscription-use.mjs')).readUse({ now: Date.UTC(year, month - 1, 15) }); }
        catch (e) { why = `the use reading failed: ${String(e?.message ?? e).split('\n')[0]}`; }
      }
      const own = all.filter((l) => l.repo === repo && (l.batch ?? STANDING) === batch);
      const r = reconcile({ lines: all, logs: logsByRun(E.stateDir(), queue), use, month: { year, month } });
      console.log(`usage ledger reconcile ${m}: ${r.sessions.length} of ${own.length} session line(s) in this batch read against their worker logs; month ${r.month ? `ledger ${r.month.ledger} tokens, use reading ${r.month.use} worker tokens` : `not read (${why})`}`);
      for (const p of r.problems) console.log(`  MISMATCH ${p}`);
      process.exit(r.ok ? 0 : 1);
    },
};
async function reconcileWeek(args) {
  const W = await import('./usage-week.mjs');
  const week = args[0] === '--week' && args.length <= 2 ? W.weekTo(args[1]) : null;
  if (!week) usage();
  if (week.to > Date.now()) { console.error(`usage-ledger: ${args[1]} is not over yet (UTC), so its sessions are still running`); process.exit(2); }
  const rows = readLines(readUsageLog());
  const r = W.weekReport({ lines: rows, spend: W.readSpend(W.readWindow(rows, week)), week });
  console.log(W.weekText(r));
  process.exit(r.ok ? 0 : 1);
}
// Never awaited at the top level: a module `outcomes` imports imports this one, and would wait on it for ever.
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1] ?? ''; };
  try {
    const E = await import('./desk-env.mjs');
    const queue = E.queueFile();
    const { repoDir, batch } = ledgerTarget(queue);
    if (!Object.hasOwn(SUBCOMMANDS, cmd)) usage();
    await SUBCOMMANDS[cmd]({ args, opt, E, queue, repo: basename(repoDir), batch });
  } catch (e) {
    console.error(`usage-ledger: ${e.message ?? e}`);
    process.exit(1);
  }
}
if (isMain(import.meta.url, process.argv[1])) main();
