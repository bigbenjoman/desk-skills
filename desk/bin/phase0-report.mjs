#!/usr/bin/env node
// The Phase 0 baseline: what a repo's workers cost and needed over the last days, per batch and in
// total, with the desk version and levers each run used, so a change in the numbers can be put down
// to a change in desk.
//
//   node phase0-report.mjs [--days <n>] [--no-ci]     the report (7 days unless --days says)
//   node phase0-report.mjs --per-ticket [--json] [--days <n> | --since <iso> [--until <iso>]] [--no-ci]
//       one JSON row per ticket admitted in the window, across every batch, archived ones included,
//       each costing the ticket's whole spend; `carried_in` is the in-window spend of tickets
//       admitted earlier; these cover queue tickets, excluding spend with no queue row or before current admission, and
//       `rework` is the rows' cost-weighted rework share by cause (rework.mjs)
//   node phase0-report.mjs spawn-line --ticket <KEY> --session <id> [--attempt <id>] [--runner <claude|codex>] [--subscription <name>] [--stage <s>] [--model <m>] [--endpoint <provider> --endpoint-url <url>] [--model-fallback <m> [--model-fallback-why <why>]] [--finder-fallback <m>]
//       [--router-trial <pilot|control|live>] [--escalate <step>] [--text-step <yes|no>] [--effort <e>] [--system-bytes <n>] [--prompt-bytes <n>] [--agents-bytes <n>] [--log <worker log>]
//       one JSON line for spawn-worker.sh to append to $DESK_STATE/workers/<KEY>.runs.jsonl, and with
//       --log the desk_spawn line worker-cost.mjs reads appended to that log
//
// The report is read-only: it reads queues, logs, worker records, the digest's answers and git refs
// as they are, and asks GitHub only for its failed workflow runs. It never fetches, resets, checks out
// or writes anything, and runs git with --no-optional-locks so not even the index is refreshed. A
// figure a run never recorded (a quota reading, a desk commit, the levers) is "not recorded", never a
// zero or a guess.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { batchIdentity } from './stuck-time.mjs';
import { archivedBatches, allBatches } from './batches.mjs';
import { readLogFile, saidIn, markersIn } from './harvest.mjs';
import { workerLogs, ticketCost, addSplits, codexUsage, costSplit, logUsage, runStart, spawnEvent, startFields, noTokens, NO_RUN_WHY } from './worker-cost.mjs';
import { ranInCloud, readEnded } from './cloud-worker.mjs';
import { logsPrint } from './log-fingerprints.mjs';
import { windowEvents, probeLog } from './usage-pace.mjs';
import { readInstalled } from './installed.mjs';
import { digestDir } from './digest.mjs';
import { byPerson, madeTries, triesMade } from './fix-tries.mjs';
import { leverFingerprints, REGISTRY } from './lever-registry.mjs';
import { parkClass } from './failure-class.mjs';
import { sizeOf } from './desk-q-eta.mjs';
import { pinDisagrees } from './lever-pin.mjs';
import { initModel, startModels } from './launched-model.mjs';
import { checkEligibility, cliVersion, codexCliFault, hostEvidence, readRights } from './host-eligibility.mjs';
import { ticketRework, ticketStarts, stage7Of, reworkSummary } from './rework.mjs';
import { toolOutcomes, codexCalls, waitCalls, deskReads, startOpener } from './log-tool-calls.mjs';
import { everyTicket } from './queue-store.mjs';
import { isBaseRedRepair } from './queue-states.mjs';
import { quantile } from './quantile.mjs';
import { pick } from './subcommands.mjs';
import { readQueue as readQueueFile, reworked } from './batch-state.mjs';
import { readTokenLog, tokenLogPath, withUnrecorded, inWindow as roundsInWindow, totalWithPreflights, batchOf, sessionKey } from './token-log.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const NR = 'not recorded';

// ---- what spawn-worker.sh records ----------------------------------------------------------------
// The first line `claude --version` prints, or null when it fails or prints nothing (host-eligibility.mjs cliVersion).
export const claudeVersion = (run) => cliVersion('claude', run);

// One worker start: when, which session and stage, its model and effort, the desk commit installed,
// the levers on, the claude version, a hash of each lever's installed code (and any listed file that
// was missing), and the bytes of the system prompt, first message and --agents file it was handed.
// `host` is the host's worker policy and CLI eligibility (host-eligibility.mjs hostEvidence), where read.
export function spawnLine({ ticket, session, attempt = null, runner = null, subscription = null, stage = null, model = null, effort = null, endpoint = null, endpointUrl = null, modelFallback = null, modelFallbackWhy = null, finderFallback = null, routerTrial = null, escalate = null, textStep = null, systemBytes = null, promptBytes = null, agentsBytes = null, now = new Date(),
  installed = readInstalled(), levers = E.levers(), claude = claudeVersion(), fingerprints = leverFingerprints(), host = null }) {
  const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return JSON.stringify({
    at: now.toISOString(), ticket, session,
    // The pass's launch attempt this start is (model-router-evidence.mjs launchAttempt), what runs it
    // (claude, or codex for a Codex build), and a Codex build's subscription by its stable name, so its
    // exit and stop rows are read against the subscription it started on.
    ...(attempt ? { attempt } : {}), ...(runner ? { runner } : {}), ...(subscription ? { subscription } : {}),
    ...startFields({ stage, model, effort }),
    // The endpoint a start on an endpoint model ran through (worker-endpoint.mjs): its provider and URL.
    ...(endpoint ? { endpoint: { provider: endpoint, base_url: endpointUrl ?? null } } : {}),
    // The model the worker-model or text-model lever drew that the CLI could not start on, or whose endpoint refused
    // the start (with why), so `model` ran instead; and the finder model the finder-model lever drew, so
    // its finders ran on §3b Worker models' finder.
    ...(modelFallback ? { model_fallback: modelFallback } : {}),
    ...(modelFallback && modelFallbackWhy ? { model_fallback_why: modelFallbackWhy } : {}),
    ...(finderFallback ? { finder_fallback: finderFallback } : {}),
    // Which side of the router trial it is, or `live` for live routing (pass/router-live-run.mjs), whose model that chose.
    ...(routerTrial ? { router_trial: routerTrial } : {}),
    // The escalation step a fix try started as (fix-tries.mjs escalationStep), from pass.mjs's
    // AUTOPILOT_ESCALATE, for the usage ledger's escalated flag (usage-ledger.mjs).
    ...(escalate ? { escalate } : {}),
    // Whether §3b's text model, or the text-model lever, chose the model (pass.mjs's AUTOPILOT_TEXT_STEP).
    ...(textStep ? { text_step: textStep === 'yes' } : {}),
    desk_commit: installed?.commit ?? null, levers: levers.on, unknown_levers: levers.unknown,
    claude_version: claude, lever_fp: fingerprints.fp, lever_fp_missing: fingerprints.missing,
    system_bytes: n(systemBytes), prompt_bytes: n(promptBytes), agents_bytes: n(agentsBytes),
    ...(host ? { host } : {}),
  });
}

// Every start recorded in a batch's state directory. The report matches them to the starts its
// window's logs show, by session, rather than by their own time.
export function spawnRecords(state) {
  const dir = join(state, 'workers');
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.runs.jsonl')); } catch { return []; }
  const out = [];
  for (const f of names) {
    let text = '';
    try { text = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (r?.ticket && r.session) out.push(r);
    }
  }
  return out;
}

// ---- one log -------------------------------------------------------------------------------------
// The words a denial is counted under: a Bash command's program, with its subcommand for the
// programs that have one, or the tool's name.
const HAS_SUBCOMMANDS = new Set(['git', 'gh', 'node', 'npm', 'pnpm', 'yarn', 'uv', 'docker', 'codex', 'desk-jira', 'desk-env', 'bash', 'sh', 'python', 'python3']);
export function commandKey(tool, input) {
  if (tool !== 'Bash' || typeof input?.command !== 'string') return tool ?? 'unknown';
  const cmd = input.command.trim().replace(/^cd\s+\S+\s*&&\s*/, '');
  const words = cmd.split(/\s+/).filter(Boolean);
  const prog = (words[0] ?? '').replace(/^.*\//, '');
  if (!HAS_SUBCOMMANDS.has(prog)) return prog || 'Bash';
  const sub = words.slice(1).find((w) => !w.startsWith('-'));
  return sub ? `${prog} ${sub.replace(/^.*\//, '')}` : prog;
}

// What one worker log shows: parks it printed, Stage 4b entries, permission denials by command, its
// usage readings and the rate_limit_event lines that could not be read as one, each start it holds
// (log-tool-calls.mjs startOpener, a resume's under the same session), and whether anything but
// preflights ran in it at all.
export function logFacts(text) {
  const out = { parks: 0, parkClasses: {}, parkRecords: [], reviewRounds: 0, stage7Runs: 0, denials: {}, readings: windowEvents(text), badReadings: 0, starts: [], ran: false, codexCalls: 0, codexDead: 0, waitCalls: {} };
  const opens = startOpener();
  // The calls spent waiting on its own runs, by kind (desk-wait, ps, tail, TaskStop).
  for (const c of waitCalls(text)) out.waitCalls[c.kind] = (out.waitCalls[c.kind] ?? 0) + 1;
  // The review's desk-codex calls, and those whose seat died (the codex lever's dead-seat trip's exits).
  const deadExits = REGISTRY.codex.trips.find((x) => x.id === 'codex-dead-seats')?.exits ?? [];
  for (const c of codexCalls(text)) {
    if (c.exit == null) continue;
    out.codexCalls += 1;
    if (deadExits.includes(c.exit)) out.codexDead += 1;
  }
  for (const o of toolOutcomes(text)) {
    if (!o.denied) continue;
    const k = commandKey(o.tool, o.input);
    out.denials[k] = (out.denials[k] ?? 0) + 1;
  }
  let events = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('{"type":"rate_limit_event"')) events += 1;
    let d;
    try { d = JSON.parse(line); } catch { if (line.trim()) out.ran = true; continue; }
    if (d?.type !== 'desk_preflight') out.ran = true;
    const start = opens(d);
    if (start) out.starts.push(start);
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        const said = saidIn(c);
        if (said == null) continue;
        for (const [k, v] of markersIn([said])) {
          if (k === 'AUTOPILOT_PARK') {
            out.parks += 1;
            const cls = parkClass(v).class;
            out.parkClasses[cls] = (out.parkClasses[cls] ?? 0) + 1;
            out.parkRecords.push({ at: Number.isFinite(Date.parse(d.timestamp ?? '')) ? d.timestamp : null, class: cls });
          }
          if (k === 'AUTOPILOT_STAGE' && /^4b\b/i.test(v.trim())) out.reviewRounds += 1;
          if (k === 'AUTOPILOT_STAGE' && /^7\b/.test(v.trim())) out.stage7Runs += 1;
        }
      }
    }
  }
  out.badReadings = Math.max(0, events - out.readings.length);
  return out;
}

// ---- time per ticket ------------------------------------------------------------------------------
// Hours from a ticket's first recorded worker start (each start's `at`) to its merge: null with no
// merge, no start with a time, or a first start after the merge, never 0.
function hoursToMerge(starts, mergedAt) {
  const merged = Date.parse(mergedAt ?? '');
  const ats = (starts ?? []).map((s) => Date.parse(s?.at ?? '')).filter(Number.isFinite);
  if (!Number.isFinite(merged) || !ats.length) return null;
  const first = Math.min(...ats);
  return first <= merged ? (merged - first) / 3_600_000 : null;
}
// Why a per-ticket row has no time: requeued after merging (its round is not finished, and merged_at
// keeps only its first merge), not merged, or no recorded start. Null when it has one.
export function timeMissing(r) {
  if (r.reworked) return 'reworked';
  if (!Number.isFinite(Date.parse(r.merged_at ?? ''))) return 'not_merged';
  return hoursToMerge(r.start_records, r.merged_at) == null ? 'no_start' : null;
}
export const ticketHours = (r) => (timeMissing(r) ? null : hoursToMerge(r.start_records, r.merged_at));

// ---- one batch -----------------------------------------------------------------------------------
const add = (into, from) => { for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v; };
const addQuota = (into, readings) => {
  for (const e of readings) {
    const w = e.seven_day;
    if (!w) continue;
    const q = into[w.resetsAt] ?? { min: w.utilization, max: w.utilization };
    into[w.resetsAt] = { min: Math.min(q.min, w.utilization), max: Math.max(q.max, w.utilization) };
  }
};

// `input` `output` `cost` add up every run that recorded its spend, whatever else its ticket did, and
// `left*` those no per-ticket figure can count (setSpend);
// `acc*` only the accepted tickets whose every run did, which is what the per-ticket figure divides.
const emptyFigures = () => ({
  tickets: 0, accepted: 0, runs: 0, unknownRuns: 0, usdOnly: 0, unpriced: 0, input: 0, output: 0, cost: 0, leftInput: 0, leftOutput: 0, leftCost: 0,
  accKnown: 0, accInput: 0, accOutput: 0, accCost: 0, accHours: [], fixTries: 0, repairs: {},
  parks: 0, answered: 0, denials: {}, reviewRounds: 0, quota: {}, badReadings: 0, starts: 0, spawns: [], ci: {},
});

// What one queue ticket's logs from `from` show: its spend (`cost` is every run that left a result
// event or a Codex usage event plus every preflight, `unpriced` the Codex runs that ended with no known
// dollars), parks, review rounds, denials and readings, and each start as its
// session (empty when its log names none), the record of that session, or null for none, the desk skill
// bytes it read and the model its session named. The batch figures and the per-ticket
// rows both read a ticket through this; spend without a queue row is counted separately.
function ticketFacts(state, t, from, records) {
  const logs = workerLogs(state, t.key, from, t.counted_until);
  const c = logs.length ? ticketCost(state, { ...t, added_at: from }) : null;
  const x = { logs, c, input: 0, output: 0, cost: c?.preflight.cost ?? 0, unpriced: 0, parks: 0, parkClasses: {}, parkRecords: [], reviewRounds: 0, stage7Runs: 0, denials: {},
    readings: [], badReadings: 0, starts: [], codexCalls: 0, codexDead: 0, waitCalls: {}, runCosts: [], splits: [] };
  // Each session's starts, in log order.
  const bySession = new Map();
  const found = (sid, start) => bySession.set(sid, [...(bySession.get(sid) ?? []), start]);
  for (const file of logs) {
    let text = '';
    try { text = readLogFile(file); } catch { continue; }
    const u = logUsage(text);
    if (u) for (const k of ['input', 'output']) x[k] += u[k];
    // A Codex run's dollars are its usage event's, as its rework's are (rework.mjs logStarts).
    const codex = codexUsage(text);
    const usd = (codex ? codex.usd : u?.cost) ?? null;
    x.cost += usd ?? 0;
    if (u && codex && codex.usd == null) x.unpriced += 1;
    const l = logFacts(text);
    if (l.ran) {
      x.runCosts.push({ session: runStart(text).session ?? basename(file), usd });
      x.splits.push(costSplit(text));
    }
    const reads = deskReads(text);
    l.starts.forEach((s, i) => found(s.session ?? '', { read: reads[i].bytes, launched: initModel(s.init) }));
    // A log that ran with no start in it (one cut off at once) is still a start, of no known session.
    if (!l.starts.length && l.ran) found('', { read: null, launched: null });
    x.parks += l.parks;
    add(x.parkClasses, l.parkClasses);
    x.parkRecords.push(...l.parkRecords);
    x.reviewRounds += l.reviewRounds;
    x.stage7Runs += l.stage7Runs;
    x.codexCalls += l.codexCalls;
    x.codexDead += l.codexDead;
    add(x.waitCalls, l.waitCalls);
    add(x.denials, l.denials);
    x.readings.push(...l.readings);
    x.badReadings += l.badReadings;
  }
  // A start counts as recorded only against a record of its own session, one record per start.
  for (const [sid, own] of bySession) {
    const mine = sid ? records.filter((r) => r.ticket === t.key && r.session === sid).slice(-own.length) : [];
    x.starts.push(...own.map((s, i) => ({ sid, record: mine[i] ?? null, ...s })));
  }
  return x;
}
// A ticket's starts as its per-ticket row records them, from ticketFacts' session-matched starts, each with
// the model its session named beside the one the worker-model arm of `pin` gave it (launched-model.mjs).
const startRecords = (x, pin = null) => {
  const models = startModels(x.starts, pin);
  return x.starts.map(({ sid, record: s, read }, i) => ({
    at: s?.at ?? null, session: sid || null, stage: s?.stage ?? null, desk_commit: s?.desk_commit ?? null,
    levers: Array.isArray(s?.levers) ? s.levers : null, claude_version: s?.claude_version ?? null,
    lever_fp: s?.lever_fp ?? null, system_bytes: s?.system_bytes ?? null, prompt_bytes: s?.prompt_bytes ?? null,
    agents_bytes: s?.agents_bytes ?? null, desk_read_bytes: read ?? null,
    // The model and effort it was launched with, as its spawn line names them (`default`: none passed).
    ...(s?.model != null ? { model: s.model } : {}), ...(s?.effort != null ? { effort: s.effort } : {}), ...(s?.escalate ? { escalate: s.escalate } : {}),
    ...(s?.model_fallback ? { model_fallback: s.model_fallback } : {}),
    ...(s?.finder_fallback ? { finder_fallback: s.finder_fallback } : {}),
    ...(s?.router_trial ? { router_trial: s.router_trial } : {}),
    // The host it started on and the worker policy installed there.
    ...(s?.host ? { host: s.host.name ?? null, policy_revision: s.host.policy_revision ?? null } : {}),
    ...models[i],
  }));
};
// Whether start `s` of ticket `t` is off its pin: it recorded levers other than the pin's set, or ran on
// another model than the one its worker-model, text-model or finder-model lever drew.
const offPin = (t, s) => pinDisagrees(t.levers?.set, s.levers, t.levers?.rollbacks) || !!s.model_fallback || !!s.finder_fallback;
// Only a live ticket goes round again: reworked is never for an archived one (batch-state.mjs).
const liveReworked = (q, t) => Object.hasOwn(q.tickets ?? {}, t.key) && reworked(t);

// One batch's figures for the window from `since` (epoch ms). `answered` is the digest's answered
// record ({ "<slug>/<ticket>/<hash>": ISO time }). `spend` is what the batch spent
// (windowSpend `of`), queue row or none. A queue that cannot be read is { unreadable }.
export function batchFigures({ queue, state, slug, since, answered = {}, spend }) {
  let q;
  try { q = readQueueFile(queue); } catch (e) { return { unreadable: e.message }; }
  const f = emptyFigures();
  const sinceIso = new Date(since).toISOString();
  const inWindow = (at) => at != null && Date.parse(at) >= since;
  const keys = new Set();
  const records = spawnRecords(state);
  // Archived tickets too (queue-store.mjs): every merged ticket is archived within a pass of its merge.
  for (const t of Object.values(everyTicket(q))) {
    const from = t.added_at && Date.parse(t.added_at) > since ? t.added_at : sinceIso;
    const merged = inWindow(t.merged_at);
    const x = ticketFacts(state, t, from, records);
    const { c } = x;
    if (!x.logs.length && !merged) continue;
    keys.add(t.key);
    f.tickets += 1;
    if (merged) f.accepted += 1;
    const tries = (t.fix_tries ?? []).filter((y) => inWindow(y.at));
    for (const y of tries) add(f.repairs, { [y.kind ?? 'unknown']: 1 });
    // Per accepted ticket counts only accepted tickets' tries, as fix-tries.mjs counts a try.
    if (merged) f.fixTries += triesMade(tries);
    // Time as the per-ticket rows read it (ticketRows): the session-matched starts since the ticket's
    // admission, to its merge. A ticket with no readable admission has no row, so no time.
    if (merged && Number.isFinite(Date.parse(t.added_at ?? ''))) {
      const own = from === t.added_at ? x : ticketFacts(state, t, t.added_at, records);
      const hours = ticketHours({ reworked: liveReworked(q, t), merged_at: t.merged_at, start_records: startRecords(own) });
      if (hours != null) f.accHours.push(hours);
    }
    f.parks += x.parks;
    f.reviewRounds += x.reviewRounds;
    add(f.denials, x.denials);
    addQuota(f.quota, x.readings);
    f.badReadings += x.badReadings;
    f.starts += x.starts.length;
    f.spawns.push(...x.starts.map((s) => s.record).filter(Boolean));
    // Spend fully recorded: a worker ran here, every run left a result event and known dollars, and it is
    // not a cloud worker, which reports none. Anything less leaves the ticket out of the per-ticket figure.
    if (merged && c && costComplete(x)) {
      f.accKnown += 1;
      f.accInput += x.input;
      f.accOutput += x.output;
      f.accCost += x.cost;
    }
    if (t.branch) f.branches = [...(f.branches ?? []), t.branch];
  }
  for (const [k, at] of Object.entries(answered)) {
    const [s, ticket] = k.split('/');
    if (s === slug && keys.has(ticket) && inWindow(at)) f.answered += 1;
  }
  setSpend(f, spend);
  return f;
}

// `f`'s spend figures from windowSpend's { spent, leftOut }.
function setSpend(f, { spent, leftOut }) {
  f.input = spent.total - spent.tokens.output;
  f.output = spent.tokens.output;
  f.cost = spent.usd;
  f.runs = spent.rounds;
  f.unknownRuns = spent.unknown;
  f.usdOnly = spent.usd_only;
  f.unpriced = spent.unpriced;
  f.leftInput = leftOut.total - leftOut.tokens.output;
  f.leftOutput = leftOut.tokens.output;
  f.leftCost = leftOut.usd;
}

// What repo `slug` spent in [since, now]: every round, and every preflight that started no worker, each
// given to the one batch it ran in. `all` of it, that of no known batch included, and `of(batch)`, each as
// { spent, leftOut }, each a token-log.mjs totalWithPreflights.
// `leftOut` is what no per accepted ticket figure counts: the ticket has no row in that batch, or joined
// it after the round or preflight ended.
export function windowSpend({ slug, batches, since, now, tokenLog }) {
  const rows = batches.map((b) => {
    let tickets = {};
    try { tickets = everyTicket(readQueueFile(b.queue)); } catch { /* unreadable queue */ }
    return { b, tickets, name: b.archived ?? batchOf(b.state), created: Date.parse(b.created ?? batchIdentity(b.state)?.created) };
  });
  const sources = new Map();
  let every = readTokenLog(tokenLog);
  const place = (x, ticket, at) => {
    const t = x?.tickets[ticket];
    return { b: x?.b, left: !t || at < Date.parse(t.added_at) };
  };
  const refused = [];
  for (const x of rows) {
    every = withUnrecorded(every, {
      repos: [slug], statesOf: () => [x.b.state], since, until: now + 1, onSession: (r) => sources.set(sessionKey(r), x),
      onPreflights: (p) => refused.push({ usd: p.usd, ...place(x, p.ticket, p.at) }),
    });
  }
  const owner = (r) => {
    // A moved batch keeps its logs, even when its recorded name or queue rows changed.
    const source = sources.get(sessionKey(r));
    if (source) return source;
    const matching = rows.filter((x) => x.name === r.batch);
    const holders = (matching.length ? matching : rows).filter((x) => Object.hasOwn(x.tickets, r.ticket));
    const candidates = holders.length ? holders : matching;
    if (!matching.length && candidates.length === 1) return candidates[0];
    // Creation times distinguish successive archives and a new live batch of the same name.
    const dated = candidates.filter((x) => x.created <= Date.parse(r.at)).sort((a, b) => b.created - a.created);
    return dated[0] ?? candidates.find((x) => !Number.isFinite(x.created));
  };
  const ran = roundsInWindow(every, { repo: slug, since, until: now + 1 }).map((r) => ({ r, ...place(owner(r), r.ticket, Date.parse(r.at)) }));
  const sum = (keep) => totalWithPreflights(ran.filter(keep).map((p) => p.r), refused.filter(keep));
  const spendOf = (mine) => ({ spent: sum(mine), leftOut: sum((p) => mine(p) && p.left) });
  return { all: spendOf(() => true), of: (b) => spendOf((p) => p.b === b) };
}

// The batches' figures added up, but for their spend, which the report sets from every round (setSpend).
export function totalOf(list) {
  const f = emptyFigures();
  for (const b of list) {
    if (b.unreadable) continue;
    for (const k of ['tickets', 'accepted', 'accKnown', 'accInput', 'accOutput', 'accCost',
      'fixTries', 'parks', 'answered', 'reviewRounds', 'badReadings', 'starts']) f[k] += b[k];
    for (const k of ['repairs', 'denials', 'ci']) add(f[k], b[k]);
    for (const [r, q] of Object.entries(b.quota)) {
      const had = f.quota[r];
      f.quota[r] = had ? { min: Math.min(had.min, q.min), max: Math.max(had.max, q.max) } : { ...q };
    }
    f.spawns.push(...b.spawns);
    f.accHours.push(...b.accHours);
  }
  return f;
}

// ---- red CI --------------------------------------------------------------------------------------
const runGh = (args) => spawnSync('gh', args, { encoding: 'utf8' });

// The most failed runs failedRuns lists, so a list this long may have left some out.
export const FAILED_RUNS_MAX = 500;
// Failed workflow runs created since `since`, each with its failed jobs' names: { runs: [{ branch,
// jobs }] } or { unreadable }. With `jobs` false, only the list is read and `jobs` is null.
export function failedRuns({ repo, since, gh = runGh, jobs: withJobs = true }) {
  const day = new Date(since).toISOString().slice(0, 10);
  const list = gh(['run', 'list', '--repo', repo, '--status', 'failure', '--created', `>=${day}`, '--limit', String(FAILED_RUNS_MAX), '--json', 'databaseId,headBranch,workflowName']);
  if (list.status !== 0) return { unreadable: `gh run list failed: ${String(list.stderr ?? '').trim().split('\n').pop() || `exit ${list.status}`}` };
  let runs;
  try { runs = JSON.parse(list.stdout); } catch { return { unreadable: 'gh run list printed something that is not JSON' }; }
  return {
    runs: runs.map((r) => {
      if (!withJobs) return { branch: r.headBranch, jobs: null };
      const v = gh(['run', 'view', String(r.databaseId), '--repo', repo, '--json', 'jobs']);
      let jobs = null;
      try { jobs = JSON.parse(v.stdout).jobs.filter((j) => j.conclusion === 'failure').map((j) => j.name); } catch { /* read below */ }
      return { branch: r.headBranch, jobs: jobs?.length ? jobs : [`${r.workflowName} (jobs not read)`] };
    }),
  };
}

const ciCounts = (runs) => { const c = {}; for (const r of runs) for (const j of r.jobs) add(c, { [j]: 1 }); return c; };

// Red CI for the window, as the report and the per-ticket rows both read it: { ciRuns, ciNote },
// `ciRuns` failedRuns()'s list or null, and `ciNote` why it is null (null when it was read).
function readCi({ ci, repo, since, gh }) {
  if (!ci) return { ciRuns: null, ciNote: 'not read (--no-ci)' };
  if (!repo) return { ciRuns: null, ciNote: 'unreadable: no GitHub repo for this checkout' };
  const r = failedRuns({ repo, since, gh });
  return r.unreadable ? { ciRuns: null, ciNote: `unreadable: ${r.unreadable}` } : { ciRuns: r.runs, ciNote: null };
}
const repoOrNull = () => { try { return E.ghRepo(); } catch { return null; } };

// ---- one row per admitted ticket -----------------------------------------------------------------
// The levers pin a ticket was admitted with (its queue `levers` object), as the set, arm per trial,
// trial ids, the value it runs each valued lever on and the levers it was rolled back off (where it has any)
// and the lever code fingerprints at admission; null for a ticket admitted with no pin.
const pinOf = (l) => (l && typeof l === 'object' && !Array.isArray(l)
  ? { set: l.set ?? null, arms: l.arms ?? null, trial_ids: l.trial_ids ?? null, ...(l.values ? { values: l.values } : {}), ...(l.rollbacks ? { rollbacks: l.rollbacks } : {}), fp: l.fp ?? null } : null);

// An admitted ticket's facts from its joining the queue on. A cloud worker leaves no log here, so its run
// is read from the queue entry; a ticket moved local after its session went idle keeps that session's
// row, pinned or not (ranInCloud).
function admittedFacts(state, t, records) {
  const x = ticketFacts(state, t, t.added_at, records);
  x.c ??= ranInCloud(t) && t.cloud ? ticketCost(state, t) : null;
  return x;
}
const costComplete = (x) => !x.c || (!x.c.cloud && !x.c.unknown && !x.unpriced);

// One admitted queue ticket's spend as its per-ticket row records it: { cost, cost_complete }.
export function ticketSpend(state, t) {
  const x = admittedFacts(state, t, []);
  return { cost: x.cost, cost_complete: costComplete(x) };
}

// A ticket's queue entry and the names, sizes and times of its worker logs, hashed with `more` where
// given: what its spend and row are read from.
export function ticketSig(state, t, more = null) {
  const h = createHash('sha256').update(JSON.stringify(t)).update(logsPrint(workerLogs(state, t.key, t.added_at, t.counted_until)));
  return (more == null ? h : h.update(JSON.stringify(more))).digest('hex').slice(0, 16);
}
// The modules that read a worker log into a row, or class what one says, hashed: a row read by one version
// of these rules is never set beside rows read by another. A module that starts to do either is added here.
const ROW_READERS = ['phase0-report', 'worker-cost', 'rework', 'harvest', 'marked-lines', 'log-tool-calls', 'jsonl-rows', 'failure-class', 'fix-tries', 'usage-limit', 'launched-model', 'lever-pin'];
let rowCode = null;
export const rowReaders = () => (rowCode ??= ROW_READERS.reduce((h, m) => h.update(readFileSync(new URL(`./${m}.mjs`, import.meta.url))), createHash('sha256')).digest('hex').slice(0, 16));
// The ticketRow of `x` ({ q, state, slug, batch, t, records }), its logs read only where `memo`
// (log-fingerprints.mjs logMemo) keeps no row read from the same logs, queue entry and records. `part` names
// which of a ticket's rows it is, where it has several (shipments.mjs).
export function keptRow(memo, x, part = '') {
  const { q, state, slug, batch, t, records } = x;
  const sig = ticketSig(state, t, [rowReaders(), Object.hasOwn(q.tickets ?? {}, t.key), sizeOf(state, t.key), records.filter((r) => r.ticket === t.key),
    ranInCloud(t) ? readEnded(state).get(t.cloud?.session)?.usage ?? null : null]);
  const id = `${slug}|${batch ?? ''}|${t.key}${part}`;
  return memo.get(id, sig) ?? memo.put(id, sig, ticketRow(x));
}

// One row per ticket in a batch whose `added_at` falls in [since, until) (epoch ms), with every run
// it made since, runs after `until` included: a row is the ticket's whole outcome. `cost` is what its
// runs recorded plus its preflights, never an estimate: `cost_complete` is false when a run left no
// result event, a Codex run has no known dollars, or it ran in the cloud. `ciRuns` is failedRuns()'s list, or null when red CI was not
// read, which leaves `ci_reds` null. -> { rows, carriedIn }: `carriedIn` is each ticket admitted
// before `since` (or with no readable `added_at`) that spent in the window, with that spend as
// batchFigures() counts it, so the rows' costs plus these equal the batch's `cost` for a window
// ending now. A queue that cannot be read is { unreadable }. With `memo` (keptRow; red CI not read), a row
// is read from its logs only once they change, and `carriedIn` is left empty, unread.
export function ticketRows({ queue, state, slug, batch = null, since, until = Infinity, ciRuns = null, memo = null }) {
  let q;
  try { q = readQueueFile(queue); } catch (e) { return { unreadable: e.message }; }
  const records = spawnRecords(state);
  const rows = [];
  const carriedIn = [];
  const sinceIso = new Date(since).toISOString();
  // Archived tickets too (queue-store.mjs): every merged ticket is archived within a pass of its merge.
  for (const t of Object.values(everyTicket(q))) {
    const at = Date.parse(t.added_at);
    if (!(at >= since)) {
      if (memo) continue;
      const x = ticketFacts(state, t, sinceIso, records);
      if (x.logs.length) carriedIn.push({ batch, key: t.key, cost: x.cost });
      continue;
    }
    if (!(at < until)) continue;
    rows.push(memo ? keptRow(memo, { q, state, slug, batch, t, records }) : ticketRow({ q, state, slug, batch, t, records, ciRuns }));
  }
  return { rows, carriedIn };
}

// One admitted ticket `t` of queue `q` as ticketRows gives it, its batch's spawn records in `records`. A
// `counted_until` on it (shipments.mjs) leaves out the logs last written from then on.
export function ticketRow({ q, state, slug, batch = null, t, records, ciRuns = null }) {
  const x = admittedFacts(state, t, records);
  const size = sizeOf(state, t.key);
  const ran = ticketStarts(x.logs);
  const rework = ticketRework(ran, t, x.cost);
  const stage7 = stage7Of(ran);
  const reds = ciRuns && t.branch ? ciRuns.filter((r) => r.branch === t.branch) : [];
  const starts = startRecords(x, pinOf(t.levers));
  const off = starts.filter((s) => offPin(t, s));
  return {
    slug, batch, key: t.key, type: t.type ?? null, lane: t.lane ?? null, size: size === 'unknown' ? null : size,
    admitted_at: t.added_at, merged_at: t.merged_at ?? null, state: t.state ?? null,
    // When it was first admitted, where it has since moved between batches (queue.mjs transfer).
    ...(t.moved_from?.admitted?.[0] ? { first_admitted_at: t.moved_from.admitted[0] } : {}),
    reworked: liveReworked(q, t),
    // When it last failed, null once a requeue has cleared that.
    failed_at: t.failed?.at ?? null,
    // A red base's repair: work on the base, not a ticket, so no lever's sample counts it.
    ...(isBaseRedRepair(t) ? { base_red_repair: true } : {}),
    cost: x.cost, cost_complete: costComplete(x), input: x.input, output: x.output,
    // Where it ran, and its tokens by kind with the model, a cloud session's unread (worker-cost.mjs tokenRecord).
    location: ranInCloud(t) ? 'cloud' : 'local', tokens: x.c?.tokens ?? noTokens(NO_RUN_WHY),
    // Each run's session and dollars before its preflights, and their cost by token kind (worker-cost.mjs addSplits).
    run_costs: x.runCosts, cost_split: addSplits(x.splits),
    preflight_cost: x.c?.preflight.cost ?? 0, runs: x.c?.runs ?? 0, unknown_runs: x.c?.unknown ?? 0,
    starts: starts.length, fix_tries: triesMade(t.fix_tries), parks: x.parks, parks_by_class: x.parkClasses,
    // Each fix try counted in fix_tries as { at, kind, person }: `person` where the person started it (a
    // needs-you answer, an instruction, a review they sent back: fix-tries.mjs byPerson), for the release
    // watch, which charges a release only the tries made on it and not the person's.
    fix_try_records: madeTries(t.fix_tries).map((y) => ({ at: y.at ?? null, kind: y.kind ?? null, person: byPerson(y) })),
    // What the levers evaluation reads as non-convergence (levers-evaluate.mjs nonConverged): the fix tries
    // a model could change (conflict and the person's own left out), a stuck mark, now or ever (pass.mjs
    // was_stuck), and one naming the progress budget spent.
    model_tries: triesMade((t.fix_tries ?? []).filter((y) => y.kind !== 'conflict' && !byPerson(y))),
    stuck: !!t.stuck || !!t.was_stuck,
    budget_spent: !!t.was_stuck?.budget || /progress budget:/.test(`${t.stuck?.why ?? ''} ${t.park?.question ?? ''}`),
    // The times Stage 7 ran again on it, a Stage 7 lever's redo guardrail.
    stage7_redos: Math.max(0, x.stage7Runs - 1),
    // Its Stage 7 starts, their cost and models, and the later starts that wrote their text again
    // (rework.mjs stage7Of): what the text-model lever is weighed on, with the edits its workers made.
    stage7_starts: stage7.starts, stage7_cost: stage7.cost, stage7_models: stage7.models, text_redos: stage7.redos, text_edits: stage7.edits,
    // Each park as { at, class }: `at` the time its log line carries, null where it carries none.
    park_records: x.parkRecords,
    // The handoffs that started a fresh session, as the pass counted them (pass.mjs handedOff).
    handoffs: Number(t.handoffs) || 0,
    review_rounds: x.reviewRounds, codex_calls: x.codexCalls, codex_dead: x.codexDead, wait_calls: x.waitCalls, denials: Object.values(x.denials).reduce((n, v) => n + v, 0), denials_by_command: x.denials,
    ci_reds: ciRuns ? reds.length : null, ci_reds_by_job: ciRuns ? ciCounts(reds) : null,
    desk_commits: [...new Set(starts.map((s) => s.desk_commit).filter(Boolean))],
    start_records: starts, login: t.login?.name ?? null, pin: pinOf(t.levers),
    // Whether any start was off its pin: false with no pin. `worker_fallback_only` where each that was is off
    // it for nothing but a worker model that could not start, which a worker lever's evaluation keeps in the
    // arm it drew.
    pin_mismatch: off.length > 0,
    ...(off.length && off.every((s) => s.worker_fallback && !offPin(t, { ...s, model_fallback: null })) ? { worker_fallback_only: true } : {}),
    // `model_fallback_only` where each is off it for nothing but a model fallback of any lever, which a
    // same_model lever's evaluation keeps in the arm it drew and counts as a launch on another model.
    ...(off.length && off.every((s) => !offPin(t, { ...s, model_fallback: null })) ? { model_fallback_only: true } : {}),
    // What the starts after the first cost, as a share of `cost`, by cause and failure class (rework.mjs).
    rework_share: rework.share, rework_cost: rework.cost, rework_by_cause: rework.by_cause, rework_by_class: rework.by_class,
    rework_starts: rework.starts,
  };
}

// Each start in the window whose recorded levers differ from its ticket's pin, oldest first:
// [{ key, session, at, pin, levers }]. A ticket with no pin, a start that recorded no levers, and a
// queue that cannot be read give none.
export function pinMismatches({ queue, state, since }) {
  let q;
  try { q = readQueueFile(queue); } catch { return []; }
  return spawnRecords(state)
    .filter((r) => Date.parse(r.at) >= since && pinDisagrees(q.tickets?.[r.ticket]?.levers?.set, r.levers, q.tickets?.[r.ticket]?.levers?.rollbacks))
    .map((r) => ({ key: r.ticket, session: r.session, at: r.at, pin: q.tickets[r.ticket].levers.set, levers: r.levers }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
const pinMismatchLines = (batches, since) => {
  const found = batches.flatMap((b) => (existsSync(b.queue) ? pinMismatches({ queue: b.queue, state: b.state, since }) : []).map((m) => ({ b, m })));
  if (!found.length) return ['pin mismatch: none (every start recorded its ticket\'s pinned levers)'];
  const set = (l) => (l.length ? l.join(', ') : 'none');
  return ['pin mismatch: starts whose levers differ from their ticket\'s pin',
    ...found.map(({ b, m }) => `  ${m.key}${b.name ? ` (batch ${b.name})` : ''}: started ${m.at}, session ${m.session}, with ${set(m.levers)}; pinned ${set(m.pin)}`)];
};

// Every batch's rows for the window, and how red CI was read: { slug, since, until, ci, rows,
// carried_in: { cost, tickets: [{ batch, key, cost }] }, unreadable: [{ batch, why }] }. Each input
// is a parameter so a test can point it at fixtures. `memo` is ticketRows', and reads no red CI.
export function perTicket({
  slug = E.repoSlug(), batches = allBatches(slug), since, until = Date.now(), ci = true, gh = runGh, repo = repoOrNull(), memo = null,
} = {}) {
  const { ciRuns, ciNote } = readCi({ ci: ci && !memo, repo, since, gh });
  const rows = [];
  const carried = [];
  const unreadable = [];
  for (const b of batches) {
    const got = existsSync(b.queue)
      ? ticketRows({ queue: b.queue, state: b.state, slug, batch: b.name ?? null, since, until, ciRuns, memo })
      : { unreadable: `no queue at ${b.queue}` };
    if (got.unreadable) unreadable.push({ batch: b.name ?? null, why: got.unreadable });
    else { rows.push(...got.rows); carried.push(...got.carriedIn); }
  }
  return {
    slug, since: new Date(since).toISOString(), until: new Date(until).toISOString(), ci: ciNote ?? 'read', rows,
    carried_in: { cost: carried.reduce((n, c) => n + c.cost, 0), tickets: carried }, unreadable, rework: reworkSummary(rows),
  };
}

// The rework share of the tickets admitted in the window, by cause and failure class, with the tickets
// whose cost or rework was not recorded named apart.
function reworkLines(s) {
  const head = 'rework share, tickets admitted in the window';
  if (!s.tickets) return [`${head}: no ticket admitted`];
  const out = [s.share == null
    ? `${head}: ${NR}: no admitted ticket has its cost and rework recorded`
    : `${head}: ${pct(s.share)}, ${usd(s.rework_cost)} of ${usd(s.cost)} over ${s.known} ticket(s) with their cost recorded (what each ticket's starts after its first cost, over all it cost)`];
  const causes = Object.entries(s.by_cause);
  out.push(`  by cause: ${causes.length ? causes.map(([c, v]) => `${c} ${usd(v.cost)} (${pct(v.share)})`).join(' · ') : 'none'}`);
  const classes = byCount(s.by_class);
  out.push(`  by failure class: ${classes.length ? classes.map(([c, v]) => `${c} ${usd(v)}`).join(' · ') : 'none'}`);
  out.push(`  unknown cost, counted apart: ${s.unknown.length ? `${s.unknown.length} ticket(s): ${s.unknown.join(', ')}` : 'none'}`);
  return out;
}

// ---- versions and the checkout -------------------------------------------------------------------
const git = (dir, ...args) => {
  const r = spawnSync('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const short = (sha) => (sha ? sha.slice(0, 12) : 'unknown');

// The main checkout and every other worktree of it, as git last saw origin: nothing is fetched.
export function checkoutLines({ root, defaultBranch }) {
  const out = [];
  const head = git(root, 'rev-parse', 'HEAD');
  if (!head) return [`main checkout: ${root} cannot be read as a git checkout`];
  const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD');
  const upstream = `origin/${defaultBranch}`;
  const behind = git(root, 'rev-list', '--count', `HEAD..${upstream}`);
  const ahead = git(root, 'rev-list', '--count', `${upstream}..HEAD`);
  const dirty = git(root, 'status', '--porcelain');
  const changed = dirty == null ? 'uncommitted files unknown' : dirty ? `${dirty.split('\n').length} uncommitted file(s)` : 'no uncommitted files';
  const rel = behind == null ? `${upstream} unknown here` : `${behind} behind and ${ahead} ahead of ${upstream} as last fetched`;
  out.push(`main checkout: ${root} at ${short(head)} on ${branch}, ${rel}, ${changed} (reported only: nothing is fetched, reset or checked out)`);
  const list = git(root, 'worktree', 'list', '--porcelain') ?? '';
  const trees = list.split('\n\n').map((b) => ({
    path: /^worktree (.*)$/m.exec(b)?.[1], branch: /^branch refs\/heads\/(.*)$/m.exec(b)?.[1] ?? 'detached',
  })).filter((w) => w.path && w.path !== root && (() => { try { return realpathSync(w.path) !== realpathSync(root); } catch { return false; } })());
  if (!trees.length) out.push('worktrees: none besides the main checkout');
  for (const w of trees) {
    if (!existsSync(w.path)) { out.push(`  worktree ${w.path} (${w.branch}): missing on disk`); continue; }
    const base = git(w.path, 'merge-base', 'HEAD', upstream);
    const behindBase = base && git(w.path, 'rev-list', '--count', `${base}..${upstream}`);
    out.push(`  worktree ${w.path} (${w.branch}): base ${short(base)}${behindBase != null && base ? `, ${behindBase} behind ${upstream}` : ''}`);
  }
  return out;
}

const fileBytes = (p) => { try { return statSync(p).size; } catch { return null; } };

// ---- rendering -----------------------------------------------------------------------------------
const num = (n) => Math.round(n).toLocaleString('en-US');
const usd = (n) => `$${n.toFixed(2)}`;
const pct = (u) => `${Math.round(u * 100)}%`;
const byCount = (m) => Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const listOf = (m, none = 'none') => (Object.keys(m).length ? byCount(m).map(([k, v]) => `${k} ${v}`).join(' · ') : none);
const resetIso = (s) => new Date(Number(s) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');

function quotaLines(f, { missing }) {
  const windows = Object.entries(f.quota).sort((a, b) => Number(a[0]) - Number(b[0]));
  const bad = f.badReadings ? ` (${f.badReadings} more reading(s) could not be read)` : '';
  if (!windows.length) return [`quota, the signed-in login: ${missing}${bad}`];
  return windows.map(([r, q]) => `quota, the signed-in login's 7-day window resetting ${resetIso(r)}: ${pct(q.min)} to ${pct(q.max)}, ${Math.round((q.max - q.min) * 100)} point(s) used in the readings seen${bad}`);
}

// The spread of one recorded field over the starts that recorded it, and the starts that did not.
function recorded(f, label, valueOf) {
  const counts = {};
  for (const s of f.spawns) add(counts, { [valueOf(s)]: 1 });
  const unrecorded = Math.max(0, f.starts - f.spawns.length);
  const parts = byCount(counts).map(([k, v]) => `${k} (${v} start(s))`);
  if (unrecorded || !parts.length) parts.push(`${NR}${unrecorded ? ` (${unrecorded} start(s))` : ''}`);
  return `${label}: ${parts.join(' · ')}`;
}

const commitOf = (s) => (s.desk_commit ? short(s.desk_commit) : NR);
const leversOf = (s) => (Array.isArray(s.levers) ? (s.levers.length ? s.levers.join(',') : 'none') : NR);
const bytesOf = (s) => (s.system_bytes != null && s.prompt_bytes != null ? `${num(s.system_bytes + s.prompt_bytes)} bytes loaded` : `bytes loaded ${NR}`);
// Each recorded start on its own line: which session ran on which desk commit, and what it loaded.
const startLines = (f) => [...f.spawns].sort((a, b) => String(a.at).localeCompare(String(b.at)))
  .map((s) => `  start ${s.ticket} session ${String(s.session).slice(0, 8)} at ${s.at} (stage ${s.stage}, effort ${s.effort ?? NR}): desk ${commitOf(s)}, levers ${leversOf(s)}, ${bytesOf(s)}`); // cut-ok: a session id

function bytesLine(f) {
  const s = f.spawns.filter((x) => x.system_bytes != null && x.prompt_bytes != null);
  if (!s.length) return `instructions loaded at start: ${NR}`;
  const avg = (k) => s.reduce((n, x) => n + x[k], 0) / s.length;
  return `instructions loaded at start: ${num(avg('system_bytes') + avg('prompt_bytes'))} bytes on average over ${s.length} start(s) (system prompt ${num(avg('system_bytes'))}, first message ${num(avg('prompt_bytes'))})`;
}

const exceptDollars = (n) => (n ? `, except the cost of ${n} Codex run(s)` : '');
export function figureLines(f, { ci, quotaMissing, perStart = false }) {
  if (f.unreadable) return [`queue unreadable: ${f.unreadable}`];
  const lines = [`tickets with work or a merge in the window: ${f.tickets}, accepted (PR merged): ${f.accepted}`];
  const unknown = f.unknownRuns ? ` (${f.unknownRuns} run(s) with no result event not counted${exceptDollars(f.usdOnly)})` : '';
  const unpriced = f.unpriced ? ` (${f.unpriced} Codex run(s) with no known cost)` : '';
  lines.push(`spent in the window: ${num(f.input)} input tokens · ${num(f.output)} output tokens · ${usd(f.cost)} API-equivalent${unknown}${unpriced}`);
  if (f.leftInput || f.leftOutput || f.leftCost) lines.push(`left out of per accepted ticket figures (no queue row or before current admission): ${num(f.leftInput)} input tokens · ${num(f.leftOutput)} output tokens · ${usd(f.leftCost)} API-equivalent`);
  const left = f.accepted - f.accKnown;
  const leftOut = left ? `; ${left} accepted ticket(s) left out, their spend not fully recorded (a run with no result event, a Codex run with no known cost, no log in the window, or a cloud worker)` : '';
  lines.push(!f.accepted ? 'per accepted ticket: no ticket accepted'
    : !f.accKnown ? `per accepted ticket: ${NR}: no accepted ticket has its spend fully recorded${leftOut}`
      : `per accepted ticket: ${num(f.accInput / f.accKnown)} input tokens · ${num(f.accOutput / f.accKnown)} output tokens · ${usd(f.accCost / f.accKnown)} API-equivalent, over ${f.accKnown} of ${f.accepted}${leftOut}`);
  lines.push(`fix tries per accepted ticket: ${f.accepted ? (f.fixTries / f.accepted).toFixed(2) : 'no ticket accepted'} (${f.fixTries} made by accepted tickets)`);
  const timed = f.accHours.length;
  lines.push(!f.accepted ? 'time per accepted ticket: no ticket accepted'
    : !timed ? `time per accepted ticket: ${NR}: no accepted ticket has a recorded start`
      : `time per accepted ticket: median ${quantile(f.accHours, 0.5).toFixed(2)} hours from first start to merge, over ${timed} of ${f.accepted}${timed < f.accepted ? `; ${f.accepted - timed} left out, with no recorded start or requeued after merging` : ''}`);
  lines.push(`repair cycles by kind: ${listOf(f.repairs)}`);
  lines.push(`needs-you items: ${f.parks} raised (worker parks) · ${f.answered} answered (from the digest)`);
  const denials = Object.values(f.denials).reduce((n, v) => n + v, 0);
  lines.push(`permission denials by command: ${denials ? `${denials} in all: ${listOf(f.denials)}` : 'none'}`);
  lines.push(`Stage 4b review rounds: ${f.reviewRounds}`);
  lines.push(`red CI runs by failing job: ${ci ?? listOf(f.ci)}`);
  lines.push(...quotaLines(f, { missing: quotaMissing }));
  lines.push(recorded(f, 'desk commit workers ran on', commitOf));
  lines.push(recorded(f, 'levers on', leversOf));
  lines.push(bytesLine(f));
  if (perStart) lines.push(...startLines(f));
  return lines;
}

// Each host workers started on, as its own newest recorded start there saw it: its worker policy, desk
// release and CLI, what that start could not verify, and whether the route is eligible at `now` against
// the rights ledger `rights` (host-eligibility.mjs checkEligibility, which probes nothing).
function hostLines(spawns, { rights, now }) {
  const newest = new Map();
  for (const s of spawns) {
    const had = s.host?.name && newest.get(s.host.name);
    if (s.host?.name && (!had || String(s.at) >= String(had.at))) newest.set(s.host.name, s);
  }
  if (!newest.size) return [`hosts: ${NR} (no start recorded its host)`];
  return ['hosts, each as its newest start recorded it:', ...[...newest.values()].sort((a, b) => a.host.name.localeCompare(b.host.name)).map(({ host: h, at, desk_commit: c }) => {
    const e = checkEligibility(h, { rights, now });
    return `  ${h.name}: worker policy ${h.policy_revision ?? NR} on desk ${c ? short(c) : NR}, ${h.cli ?? 'cli'} ${h.cli_version ?? NR}, sign-in ${h.sign_in ?? NR}, `
      + `model ${h.model_selection ?? NR}, started ${at}; unverified: ${h.unverified?.length ? h.unverified.join(', ') : 'none'}; now ${e.eligible ? 'eligible' : `held (${e.held.join(', ')})`}`;
  })];
}

// The token log's rounds in the window (token-log.mjs), as Usage & costs totals them for the same
// days: what desk recorded as each worker session ended, counted from when the log began, and each
// session it lacks read from its worker log. Its notional has the preflights that started no worker too
// (totalWithPreflights), which are no round, so the line says how much they are.
export function tokenLogLine(t) {
  if (!t.rounds && !t.preflights) return 'token log, rounds recorded in the window: none';
  const kinds = `${num(t.tokens.cache_read)} cache read · ${num(t.tokens.cache_write)} cache write · ${num(t.tokens.input)} input · ${num(t.tokens.output)} output`;
  const unknown = t.unknown ? `, ${t.unknown} with no result line not counted${exceptDollars(t.usd_only)}` : '';
  const unpriced = t.unpriced ? `, ${t.unpriced} Codex round(s) with no known cost` : '';
  const refused = t.preflights ? ` (${usd(t.preflights)} of it preflights that started no worker)` : '';
  return `token log, rounds recorded in the window: ${num(t.total)} tokens (${kinds}) · ${usd(t.usd)} notional${refused}, over ${t.rounds} round(s)${unknown}${unpriced}`;
}

export { archivedBatches, allBatches };

// The whole report, as lines. Every input is a parameter so a test can point it at fixtures.
export function report({
  slug = E.repoSlug(), batches = allBatches(slug), days = 7, now = Date.now(), ci = true, gh = runGh,
  repo = repoOrNull(),
  root = (() => { try { return E.repoRoot(); } catch { return null; } })(),
  defaultBranch = (() => { try { return E.defaultBranch(); } catch { return 'main'; } })(),
  installed = readInstalled(), levers = E.levers(), answered = readJson(join(digestDir(), 'answered.json')),
  usageFiles = [], tokenLog = tokenLogPath(), contract = join(E.skillsDir(), 'desk-autopilot', 'references', 'autopilot-worker-contract.md'),
  memoryIndex = (() => { try { return join(E.memoryDir(), 'MEMORY.md'); } catch { return null; } })(),
  rights = readRights(),
} = {}) {
  const since = now - days * DAY_MS;
  const out = [`PHASE 0 BASELINE: ${slug}, the ${days} day(s) from ${new Date(since).toISOString()} to ${new Date(now).toISOString()}. Read-only: nothing is fetched, reset, checked out or written.`];
  out.push(...(root ? checkoutLines({ root, defaultBranch }) : ['main checkout: config §2 Primary repo root is not set']));
  out.push(`installed desk: ${installed?.commit ? `${short(installed.commit)}${installed.dirty ? ' (with uncommitted changes)' : ''}, installed ${installed.at ?? 'at an unknown time'}` : NR}`);
  const cb = contract && fileBytes(contract);
  const mb = memoryIndex && fileBytes(memoryIndex);
  out.push(`instructions a worker loads now: worker contract core ${cb == null ? 'not found' : `${num(cb)} bytes`}, memory index ${mb == null ? 'none' : `${num(mb)} bytes`}`);
  out.push(`levers row now: on ${levers.on.join(', ') || 'none'}${levers.unknown.length ? `; unknown, read as off: ${levers.unknown.join(', ')}` : ''}`);

  const { ciRuns, ciNote } = readCi({ ci, repo, since, gh });

  const spend = windowSpend({ slug, batches, since, now, tokenLog });
  const figures = batches.map((b) => {
    const f = existsSync(b.queue) ? batchFigures({ queue: b.queue, state: b.state, slug, since, answered, spend: spend.of(b) }) : { unreadable: `no queue at ${b.queue}` };
    if (!f.unreadable && ciRuns) { const mine = new Set(f.branches ?? []); f.ci = ciCounts(ciRuns.filter((r) => mine.has(r.branch))); }
    return { b, f };
  });
  for (const { b, f } of figures) {
    if (!f.unreadable && !f.tickets && !f.runs && !f.cost) continue;
    out.push('', `batch ${b.name ?? '(standing)'}:`);
    out.push(...figureLines(f, { ci: ciNote, quotaMissing: `unreadable: ${NR} in this batch's logs`, perStart: true }).map((l) => `  ${l}`));
  }
  const total = totalOf(figures.map((x) => x.f));
  setSpend(total, spend.all);
  if (ciRuns) total.ci = ciCounts(ciRuns);
  for (const file of usageFiles) {
    let text = '';
    try { if (statSync(file).mtimeMs >= since) text = readLogFile(file); } catch { continue; }
    addQuota(total.quota, windowEvents(text));
  }
  const missing = total.badReadings
    ? 'unreadable: every reading in the window failed to parse'
    : `unreadable: no 7-day usage reading in any worker log or usage probe output since ${new Date(since).toISOString()}`;
  out.push('', `total${ciRuns ? ' (red CI counts every failed run in the repo, not only batch branches)' : ''}:`);
  out.push(...figureLines(total, { ci: ciNote, quotaMissing: missing }).map((l) => `  ${l}`));
  out.push(`  ${tokenLogLine(spend.all.spent)}`);
  const admitted = batches.flatMap((b) => {
    const got = existsSync(b.queue) ? ticketRows({ queue: b.queue, state: b.state, slug, batch: b.name ?? null, since, until: now }) : { rows: [] };
    return got.rows ?? [];
  });
  out.push('', ...reworkLines(reworkSummary(admitted)));
  out.push('', ...pinMismatchLines(batches, since));
  out.push('', ...hostLines(total.spawns, { rights, now }));
  out.push('', 'Usage readings name no login, so a 7-day window stands for the login it belongs to. Needs-you raised counts AUTOPILOT_PARK lines workers printed; answered counts answers recorded through the digest. Starts before workers recorded their desk commit and levers show as not recorded.');
  return out;
}

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return {}; } };

// ---- CLI -----------------------------------------------------------------------------------------
// What each subcommand runs, given its arguments and a reader of their options; '' with none named.
export const SUBCOMMANDS = {
    'spawn-line'(args, opt) {
      const ticket = opt('--ticket');
      const session = opt('--session');
      if (!ticket || !session) { console.error('usage: phase0-report.mjs spawn-line --ticket <KEY> --session <id> [--attempt <id>] [--runner <claude|codex> [--codex-home <login folder>]] [--subscription <name>] [--stage <s>] [--model <m>] [--endpoint <provider> --endpoint-url <url>] [--model-fallback <m> [--model-fallback-why <why>]] [--finder-fallback <m>] [--router-trial <pilot|control|live>] [--escalate <step>] [--text-step <yes|no>] [--effort <e>] [--system-bytes <n>] [--prompt-bytes <n>] [--agents-bytes <n>] [--log <worker log>]'); process.exit(2); }
      const start = { session, stage: opt('--stage'), model: opt('--model'), effort: opt('--effort') };
      if (opt('--log')) { try { appendFileSync(opt('--log'), spawnEvent(start)); } catch { /* a record that cannot be written never stops a spawn */ } }
      // A Codex start's sign-in is its own login folder's, never the default ~/.codex.
      const codex = opt('--runner') === 'codex';
      let host = null;
      try { host = hostEvidence({ runner: codex ? 'codex' : 'claude', model: start.model, env: codex ? { ...process.env, AUTOPILOT_CODEX_HOME: opt('--codex-home') ?? '' } : process.env }); if (codex) codexCliFault(); } catch { /* recorded as not read */ }
      const claude = host?.cli === 'claude' ? host.cli_version : claudeVersion();
      console.log(spawnLine({ ticket, ...start, claude, host, attempt: opt('--attempt'), runner: opt('--runner'), subscription: opt('--subscription'), endpoint: opt('--endpoint'), endpointUrl: opt('--endpoint-url'), modelFallback: opt('--model-fallback'), modelFallbackWhy: opt('--model-fallback-why'),
        finderFallback: opt('--finder-fallback'), routerTrial: opt('--router-trial'), escalate: opt('--escalate'), textStep: opt('--text-step'), systemBytes: opt('--system-bytes'), promptBytes: opt('--prompt-bytes'), agentsBytes: opt('--agents-bytes') }));
    },
    ''(args, opt) {
      if (!args.includes('--per-ticket')) return reportDays(args, opt);
      const usage ='usage: phase0-report.mjs --per-ticket [--json] [--days <n> | --since <iso> [--until <iso>]] [--no-ci]';
      const until = opt('--until') == null ? Date.now() : Date.parse(opt('--until'));
      const days = opt('--days') == null ? 7 : Number(opt('--days'));
      const since = opt('--since') == null ? until - days * DAY_MS : Date.parse(opt('--since'));
      if (!(days > 0) || !Number.isFinite(since) || !Number.isFinite(until) || since >= until || (opt('--since') != null && opt('--days') != null)) {
        console.error(usage); process.exit(2);
      }
      console.log(JSON.stringify(perTicket({ since, until, ci: !args.includes('--no-ci') }), null, 2));
    },
};
function reportDays(args, opt) {
  const days = opt('--days') == null ? 7 : Number(opt('--days'));
  if (!(days > 0) || args.some((a) => ['--json', '--since', '--until'].includes(a))) {
    console.error('usage: phase0-report.mjs [--days <n>] [--no-ci]   (--json, --since and --until go with --per-ticket)'); process.exit(2);
  }
  for (const l of report({ days, ci: !args.includes('--no-ci'), usageFiles: [probeLog()] })) console.log(l);
}
if (isMain(import.meta.url, process.argv[1])) {
  const { run, rest } = pick(SUBCOMMANDS, process.argv.slice(2));
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
  try {
    run(rest, opt);
  } catch (e) {
    console.error(`phase0-report: ${e.message}`);
    process.exit(e instanceof E.DeskConfigError ? 4 : 1);
  }
}
