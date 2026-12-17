// @ts-check
// desk-q --json: the same views as data, beside the screens' plain lines; desk-q-model.mjs re-exports
// all of it. The view builders read the model's own functions, so this module imports them from it.
import {
  approveOf,
  failedWhy,
  prStatusOf,
  routedOpen,
} from './batch-state.mjs';
import { machineCap } from './borrow.mjs';
import { holdOn } from './call-login.mjs';
import { loginOf } from './claude-logins.mjs';
import {
  chargesByName,
  forCosts,
  readCache,
  readUseFile,
  startRefresh,
} from './cost-cache.mjs';
import {
  SUPPLIERS,
  readCosts,
} from './costs.mjs';
import {
  availableGiB,
  codingPinOf,
  costsPath,
  ghRepoOfSlug,
  isNone,
  readSubs,
  repoConfigValue,
  subscriptionsPath,
} from './desk-env.mjs';
import { passCap } from './desk-q-cap.mjs';
import {
  AFTER,
  FAIL,
  FYI,
  GROUPS,
  NOBODY,
  PUT_OFF,
  Usage,
  WARN,
  accountOf,
  batchMergesText,
  byRepo,
  checksOf,
  clock,
  cloudCosts,
  cloudEnded,
  costCheck,
  costsParts,
  count,
  doneTodayEntries,
  fallbackOut,
  fixOn,
  forecastOf,
  gateGiB,
  groupOf,
  hasBatch,
  headroom,
  heldAsks,
  holdShown,
  holdersOf,
  homeNeeds,
  itemTexts,
  laneOf,
  lastPass,
  leversFault,
  leversText,
  lockHeldReady,
  logPath,
  loginLabel,
  machineLockHeld,
  machineMemory,
  machineRunning,
  needSegs,
  needsGroups,
  oldestNeed,
  onFallback,
  overviewParts,
  parseHoldNote,
  personHeld,
  placeless,
  portLeaseOf,
  prNeed,
  prRow,
  prUrl,
  queueDone,
  repoParts,
  repoPlace,
  resolveRepo,
  routedText,
  rowLane,
  segText,
  sentence,
  shipsText,
  shownRepos,
  shownState,
  startWait,
  startsText,
  stoppedBy,
  stuckOf,
  subLabel,
  summaryOf,
  supervisorOff,
  supplierParts,
  target,
  textOf,
  ticketParts,
  timingFields,
  triageOf,
  unmergedBlockers,
  unreadableText,
  unslotted,
  usageOf,
  usageParts,
  usageTable,
  useThisMonth,
  waitCause,
  waitingCount,
  waitingFor,
  weightedRoom,
  withOthers,
  workerGB,
  workersRunning,
} from './desk-q-model.mjs';
import { badgeOf } from './desk-ui-settings.mjs';
import * as Full from './full-use.mjs';
import {
  evaluateGate,
  requiredPasses,
} from './gate.mjs';
import { fallbackChain, newestFallbackState } from './fallback-chain.mjs';
import { failingChecks } from './health.mjs';
import { pageState } from './levers-refresh.mjs';
import {
  readSubscriptions,
  repoSubscription,
} from './logins.mjs';
import * as L from './logins.mjs';
import { andList } from './needs-you-contract.mjs';
import {
  itemKey,
  needsCount,
} from './needs-you.mjs';
import { keysOf } from './pass/shared.mjs';
import { PRODUCTION_BROKEN } from './promotion.mjs';
import { blockersOf } from './queue-states.mjs';
import { mergedPrs } from './queue-store.mjs';
import {
  fullWindow,
  pacingSetting,
  usagePace,
  windowUse,
} from './usage-pace.mjs';
import { PROBE_EVERY_MS } from './usage-probe.mjs';
import { spawnStarts } from './worker-cost.mjs';
import {
  readFileSync,
  statSync,
} from 'node:fs';

// ---- --json: the same views as data ------------------------------------------------------------
// Each view's figures, read by the same functions its screen draws them with, beside the screen's
// plain lines (`lines`). Every input carries its age, as levers-view.mjs's view.json does.
// The typedefs below are the views' JSON as desk-ui reads it; CI's type check holds the code to them.

/** @typedef {{ as_of: string | null, age_s: number | null }} InputAge */
/** @typedef {InputAge & { batch: string }} QueueAge */
/** @typedef {{ kind: string, [k: string]: unknown }} RowOpen */
/** @typedef {{ head: string[], rows: { id: string | null, line: string, open: RowOpen | null }[], foot: string[] }} PlainLines */
/**
 * Every view's envelope: the format version, the view's name, when it was built, each input's age and
 * the screen's plain lines.
 * @template {string} V
 * @template I
 * @typedef {{ v: number, view: V, generated_at: string, inputs: I, lines: PlainLines }} JsonEnvelope
 */
/** @typedef {{ utilization: number, resetsAt: number }} UsageWindow */
/** @typedef {{ five_hour: UsageWindow | null, seven_day: UsageWindow | null, at: number | null, none: string[] }} UsageReading */
/** @typedef {{ reading: UsageReading, running: number, held: boolean, held_by: string[], pct: { five_hour: number | null, seven_day: number | null } | null }} UsageFigures */
/** @typedef {{ id: string, slug: string, name: string }} RepoIdentity */
/**
 * A repo row (repoRow) as homeJson and repoFigures read it: only the fields their JSON copies, so a
 * field computed from the wrong one, or from one not listed here, fails the check.
 * @typedef {RepoIdentity & { error: string | null, live: boolean, last: number | null, done: number,
 *   workers: number | null, cap: number, batch?: string | null, word?: string, batches?: Batch[] }} Batch
 */
/**
 * Any loaded batch or repo row, as usageOf reads it: its name typed, the rest open.
 * @typedef {{ slug: string, name: string, [k: string]: any }} RowRef
 */
/**
 * @typedef {RepoIdentity & { codes_on: CodesOn, error: null, live: boolean, last_pass_at: string | null, last_pass: string,
 *   running: number, ready: number, merging: number, waiting: number, needs_you: number, put_off: number, for_session: number, done: number,
 *   workers: { running: number, allowed: number | null, cap: number, cap_now: number | null, cap_why: string | null, ready_no_slot: number, ready_no_place: number, ready_test_lock: number },
 *   all_done_by: string, wait_cause: string | null,
 *   batches: { id: string, name: string, running: number, needs_you: number }[], production_broken: string[],
 *   jira_browse: string | null, supervisor_off: boolean, run_by: string | null, no_slot_holders: { key: string, ready: number, state: string | null }[] }} RepoFigures
 */
/** @typedef {'claude' | 'go' | 'codex'} CodesOn */
/** @typedef {RepoIdentity & { codes_on: CodesOn, error: string }} RepoFault */
/**
 * @typedef {{ state: string, text: string, fault: string | null, page: string | null, built: InputAge,
 *   figures: Record<string, unknown> | null }} LeversFigures
 */
/**
 * @typedef {JsonEnvelope<'home', { queues: QueueAge[], usage: InputAge, levers: InputAge, memory: InputAge }> & {
 *   needs_you: { count: number, put_off: number, for_session: number, oldest_at: string | null },
 *   machine: { running: number, cap: number | null, room: number, ready_held_test_lock: number, avail_gib: number },
 *   health: { failing: string[] },
 *   levers: LeversFigures, usage: UsageFigures, repos: (RepoFigures | RepoFault)[], no_batch: string[],
 *   fallback_chain: ReturnType<typeof fallbackChain> | null }} HomeView
 */
/**
 * @typedef {{ key: string, group: string | null, state: string | null, pos: number | null, placed: boolean,
 *   lane: string | null, pr: number | null, pr_url: string | null, line: string }} RepoTicket
 */
/**
 * @typedef {JsonEnvelope<'repo', { queues: QueueAge[], usage: InputAge }> & {
 *   repo: RepoFigures | (RepoIdentity & { error: string | null }), tickets: RepoTicket[], usage: UsageFigures }} RepoView
 */
/**
 * @typedef {JsonEnvelope<'ticket', { queues: QueueAge[] }> & { ticket: { key: string, repo: string, state: string | null,
 *   group: string | null, pos: number | null, lane: string | null, stage: number | string | null, pr: number | null } }} TicketView
 */
/**
 * @typedef {{ tool: string, label: string | null, name: string | null, off: boolean, plan: string | null, default: boolean, fallback: boolean,
 *   pinned: string[], workers: number | null, reading: UsageReading | null, read: InputAge, limit: { type: string, at: number | null } | null }} UsageLogin
 */
/**
 * @typedef {JsonEnvelope<'usage', { usage: (InputAge & { login: string | null })[] }> & {
 *   logins: UsageLogin[], following: string[] }} UsageView
 */
/**
 * @typedef {{ name: string, total: number | null, by: Record<string, number>, credits: number,
 *   cantRead: { account?: string, supplier?: string, text?: string } | null, free: boolean, freePlan: boolean,
 *   reads: { supplier: string, at: string | number | null, failedAt: string | number | null }[] }} CostName
 */
/**
 * The month the charges are for (cost-cache.mjs fullMonth): `from` and `to` are YYYY-MM-DD.
 * @typedef {{ year: number, month: number, from: string, to: string }} CostPeriod
 */
/**
 * @typedef {{ period: CostPeriod, total: number, suppliers: { supplier: string, total: number }[], names: CostName[],
 *   shared: number | null, credits: number }} CostCharges
 */
/**
 * @typedef {JsonEnvelope<'costs', { costs: (InputAge & { supplier: string })[] }> & {
 *   name: string | null, charges: CostCharges | { period: CostPeriod, name: CostName | null } | null,
 *   listPrice?: { period: any, repos: Record<string, { claude: number, codex: number }>, other: { claude: number, codex: number },
 *     unpriced: { claude: number, codex: number } } | null,
 *   fees?: { tool: string, name: string, plan: string | null, usd: number | null }[] }} CostsView
 * `listPrice` and `fees` are on the all-names view only: each repo's Claude and Codex use this month at
 * list prices (cost-cache.mjs use.json), and each login's subscription fee as subscriptions.md records it.
 */

export const JSON_VERSION = 1;
const JSON_VIEWS = ['home', 'repo', 'ticket', 'usage', 'costs'];
const msOf = (t) => (typeof t === 'number' ? (Number.isFinite(t) ? t : null) : t == null ? null : ((n) => (Number.isNaN(n) ? null : n))(Date.parse(t)));
const isoOf = (t) => ((ms) => (ms == null ? null : new Date(ms).toISOString()))(msOf(t));
// When an input was read, and how many seconds old that is now.
/** @type {(t: number | string | null | undefined, now: number) => InputAge} */
export const inputAge = (t, now) => ((ms) => ({ as_of: isoOf(ms), age_s: ms == null ? null : Math.max(0, Math.round((now - ms) / 1000)) }))(msOf(t));
export const mtimeOf = (f) => { try { return statSync(f).mtimeMs; } catch { return null; } };
/** @type {(s: any) => PlainLines} */
const plainParts = (s) => ({ head: s.head.map(textOf), rows: s.rows.map((x) => ({ id: x.id ?? null, line: textOf(x), open: x.open ?? null })), foot: s.foot.map(textOf) });
/**
 * @template {string} V
 * @template I
 * @template B
 * @param {V} view
 * @param {number} now
 * @param {I} inputs
 * @param {B} body
 * @param {any} parts
 * @returns {JsonEnvelope<V, I> & B}
 */
const envelope = (view, now, inputs, body, parts) => ({ v: JSON_VERSION, view, generated_at: new Date(now).toISOString(), inputs, ...body, lines: plainParts(parts) });
// Each batch's queue, by its file's last write.
/** @type {(list: any[], now: number) => QueueAge[]} */
const queueAges = (list, now) => list.flatMap((r) => r.batches ?? [r]).filter((b) => b.queuePath).map((b) => ({ batch: b.word ?? b.name, ...inputAge(mtimeOf(b.queuePath), now) }));

// A repo row's figures, each the home table's column of the same name.
/** @param {Batch} r @param {ReturnType<typeof needsCount>} needs @param {number} now @param {boolean} checkin @returns {RepoFigures | RepoFault} */
function repoFigures(r, needs, now, checkin, subs = subsOrNull()) {
  const id = { id: r.id, slug: r.slug, name: r.name, codes_on: codesOn(subs, r.slug) };
  if (r.error) return { ...id, error: r.error };
  return { ...id, error: null, live: !!r.live, last_pass_at: isoOf(r.last), last_pass: lastPass(r, now)[0],
    running: count(r, 'running'), ready: count(r, 'ready'), merging: count(r, 'merging'), waiting: waitingCount(r, needs),
    needs_you: needs.shown, put_off: needs.putOff, for_session: checksOf(needs), done: r.done,
    workers: { running: workersRunning(r), allowed: r.workers, cap: r.cap, cap_now: passCap(r)?.effective ?? null, cap_why: passCap(r)?.why ?? null, ready_no_slot: Math.max(0, unslotted(r)),
      ready_no_place: placeless(r), ready_test_lock: lockHeldReady(r) },
    all_done_by: queueDone(r, now, checkin), wait_cause: waitCause(r, needs) ?? null,
    batches: (r.batches ?? []).filter((b) => b.batch).map((b) => ({ id: b.id, name: b.word, running: count(b, 'running'), needs_you: needsCount(b).shown })),
    production_broken: needs.rows.filter((x) => PRODUCTION_BROKEN.test(x.t.park?.question ?? '')).map((x) => x.t.key),
    jira_browse: jiraBrowseOf(r.slug),
    supervisor_off: supervisorOff(r), run_by: /** @type {any} */ (r).run?.by ?? null, no_slot_holders: slotHolders(r) };
}
// The tickets holding ready ones back on a shared file's budget (holdersOf), over every batch of the
// repo: each holder's key, how many ready tickets it holds, most first, and its state key in the repo's
// Queue (running, a handoff's waiting, …), null for a holder no batch of the repo lists (another batch's).
/** @param {Batch} r @returns {{ key: string, ready: number, state: string | null }[]} */
function slotHolders(r) {
  const held = new Map(), state = new Map();
  for (const b of /** @type {any[]} */ (r.batches ?? [r])) {
    for (const x of [...(b.rows ?? []), ...(b.prs ?? [])]) state.set(x.t.key, x.k);
    for (const x of b.rows ?? []) if (x.k === 'ready') for (const k of holdersOf(b, x.t)) held.set(k, (held.get(k) ?? 0) + 1);
  }
  return [...held].map(([key, ready]) => ({ key, ready, state: state.get(key) ?? null })).sort((a, c) => c.ready - a.ready || a.key.localeCompare(c.key));
}
// Where a repo's ticket pages live on its §4 Jira site, `https://<site>/browse/`, the key to append;
// null where it has no site.
export function jiraBrowseOf(slug) {
  const s = String(repoConfigValue(slug, 'jira-site') ?? '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return s && !isNone(s) ? `https://${s}/browse/` : null;
}

// The Levers line's figures: `state` is the line's (`fault`, `unbuilt`, `stale`, else the view's own),
// `figures` the view.json line it reads, `text` the line as home shows it (`opts` as leversLine's).
/** @returns {LeversFigures} */
export function leversJson(p, now, opts) {
  const fault = leversFault(p);
  const state = fault ? 'fault' : !p.page ? 'unbuilt' : p.stale ? 'stale' : p.view.line.state;
  return { state, text: leversText(p, now, opts), fault: fault ?? null,
    page: p.page ? p.file : null, built: inputAge(p.builtAt, now), figures: p.view?.line ?? null };
}

// The health watchdog's checks failing in any shown batch, by id, as each batch's last health run
// recorded them.
/** @type {(list: any[]) => { failing: string[] }} */
function healthJson(list) {
  const failing = new Set(list.flatMap((r) => r.batches ?? [r]).filter((b) => b.stateDir).flatMap((b) => failingChecks(b.stateDir)));
  return { failing: [...failing].sort() };
}

// `pct`: each window's use at `now`, null for one the reading has none of, and null with no reading.
/** @type {(u: ReturnType<typeof usageOf>, now: number) => UsageFigures} */
const usageJson = (u, now) => {
  const r = u.reading;
  const pct = r?.at == null ? null : { five_hour: null, seven_day: null };
  for (const k of pct ? Object.keys(pct) : []) if (r[k] && !r.none?.includes(k)) pct[k] = windowUse(r[k], now).pct;
  return { reading: r, running: u.running, held: u.held, held_by: u.heldBy, pct };
};

/**
 * @param {Batch[]} repos
 * @param {{ all?: boolean, now?: number, avail?: number, cap?: number | null, gate?: number, perWorker?: number, checkin?: boolean }} [opts]
 * @returns {HomeView}
 */
export function homeJson(repos, { all = false, now = Date.now(), avail = availableGiB(), cap = machineCap(), gate = gateGiB(repos), perWorker = workerGB(), checkin = false } = {}) {
  const shown = shownRepos(repos, all), list = /** @type {Batch[]} */ (byRepo(shown));
  const ok = list.filter((r) => !r.error);
  const count = homeNeeds(repos, now);
  /** @type {Map<Batch, ReturnType<typeof needsCount>>} */
  const needs = new Map(ok.map((r) => /** @type {[Batch, ReturnType<typeof needsCount>]} */ ([r, count(r)])));
  const running = machineRunning(repos);
  const levers = pageState({ now });
  const usage = usageOf(repos, now, list);
  const none = repos.filter((r) => !repos.some((x) => x.slug === r.slug && hasBatch(x)));
  const parts = overviewParts(repos, { all, now, avail, cap, gate, perWorker, checkin, count });
  const subs = subsOrNull();
  return envelope('home', now, { queues: queueAges(list, now), usage: inputAge(usage.reading?.at, now), levers: inputAge(levers.builtAt, now), memory: inputAge(now, now) }, {
    needs_you: { count: ok.reduce((a, r) => a + needs.get(r).shown, 0), put_off: ok.reduce((a, r) => a + needs.get(r).putOff, 0), for_session: ok.reduce((a, r) => a + checksOf(needs.get(r)), 0), oldest_at: isoOf(oldestNeed(ok, needs)) },
    machine: (() => {
      const mem = machineMemory(repos, { cap });
      const w = weightedRoom(headroom({ running, cap, avail, gate, perWorker }), mem);
      return { running, cap: cap ?? null, room: w.room, ready_held_test_lock: machineLockHeld(repos), avail_gib: avail, ...(mem ? { gb_used: mem.used, gb_ceiling: mem.ceiling, room_light: w.light } : {}) };
    })(),
    health: healthJson(ok),
    levers: leversJson(levers, now, { personHeld: shown.some(personHeld) }),
    usage: usageJson(usage, now),
    repos: list.map((r) => repoFigures(r, needs.get(r), now, checkin, subs)),
    no_batch: none.map((r) => r.name),
    fallback_chain: chain(repos, subs, now),
  }, parts);
}

// What a repo's new coding work starts on, as a vendor word: its subscription as the pass resolves it
// (its coding pin, else its config's Subscription row, else the coding default). Unread subscriptions
// read as claude.
const subsOrNull = () => { try { return readSubs(L); } catch { return null; } };
function codesOn(subs, slug) {
  if (!subs) return 'claude';
  try {
    const r = repoSubscription(subs, codingPinOf(L, subs, slug));
    return r.go ? 'go' : r.codex ? 'codex' : 'claude';
  } catch { return 'claude'; }
}
// The vendor fallback chain (fallback-chain.mjs) the Desk app's snapshot and PUT /api/fallback send, with the pass's newest fallback state over every
// batch's state folder; null where it cannot be read.
export function chain(repos, subs = subsOrNull(), now = Date.now()) {
  if (!subs) return null;
  try {
    const dirs = withOthers(repos).flatMap((x) => (x.batches ?? [x]).map((b) => b.stateDir));
    return fallbackChain({ subs, state: newestFallbackState(dirs), now });
  } catch { return null; }
}

// One repo's or batch's Queue: its home figures, and each ticket row under the group the screen shows it in.
/** @returns {RepoView} */
export function repoJson(repos, r, { now = Date.now(), checkin = false } = {}) {
  const usage = usageOf(repos, now, [r]);
  const parts = repoParts(r, { now, usage, title: true });
  const groupKey = new Map(GROUPS.map(([name, k]) => [name, k]));
  const all = [...(r.rows ?? []), ...(r.prs ?? [])];
  const tickets = [];
  let group = null;
  for (const row of parts.rows) {
    if (row.open?.kind !== 'ticket') { group = groupKey.get(String(row.segs?.[0]?.[0] ?? '').trim()) ?? group; continue; }
    const x = all.find((y) => y.t.key === row.id);
    const pr = x ? prLinkOf(r, x.t) : null;
    tickets.push({ key: row.id, group, state: x?.k ?? null, pos: x?.pos ?? null, placed: !!x?.t.placed, lane: x ? rowLane(x.b ?? r, x.t) : null, pr: pr?.number ?? null, pr_url: pr?.url ?? null, line: row.line });
  }
  const repo = r.error || !r.q ? { id: r.id, slug: r.slug, name: r.name, error: r.error ?? null } : repoFigures(r, needsCount(r), now, checkin);
  return envelope('repo', now, { queues: queueAges([r], now), usage: inputAge(usage.reading?.at, now) }, { repo, tickets, usage: usageJson(usage, now) }, parts);
}

// What the desk app's Queue reads (desk-ui GET /api/repos/<id>): the repo's or batch's home figures, who
// runs its passes, and every row desk-q's Queue draws, under the group the app shows it in (desk-q's
// state keys): ticket rows in queue order, then each counted item that is not a ticket row (a step, an
// ask, a sign-in, …; `kind` says which) as desk-q adds them, so a count never names more than the rows
// show: needs, follow (For a session), fyi (For your information, counted nowhere), putoff (put off with not-now, which no count includes), the
// rest, and done (what the header's done figure counts: done today, archived ones included), newest merge first. `need` is desk-q's WHAT IT NEEDS and `starts` / `ships` its STARTS
// and SHIPS; `holders` are the tickets a ready one waits for on a shared file's budget, and `behind` its
// unmerged blockers. A repo with no batch yet has only its items, and figures only while a session's ask
// gives it a home row.
export function queuePageJson(r, { now = Date.now(), checkin = false } = {}) {
  // `unreadable`: each batch of a merged row whose queue cannot be read, said as desk-q's Queue head says it.
  const id = { v: JSON_VERSION, generated_at: new Date(now).toISOString(), id: r.id, slug: r.slug, name: r.name, repo: r.repo ?? r.name, jira_browse: jiraBrowseOf(r.slug),
    unreadable: (r.unreadable ?? []).map(unreadableText) };
  if (r.error) return { ...id, error: r.error, figures: null, passes: null, rows: [] };
  const { nc, gk } = needsGroups(r);
  // A row put off reads as put off, and a step-held one as waiting, as desk-q labels them (LABEL[gk(x)]).
  const item = (k) => (it) => {
    const { need, what } = itemTexts(r, it);
    return { key: itemKey(it.t, it.item), kind: it.item.kind ?? 'item', group: k, state: k === AFTER || k === FYI || k === PUT_OFF ? k : 'needs', pos: null, need,
      holders: [], behind: [], starts: '—', ships: '—', title: what || null, lane: null, size: null };
  };
  // An item for information only (needs-you.mjs forInfo) is in fyi, For your information, as desk-q draws it.
  const items = [...nc.items.map(item('needs')), ...[...nc.follows, ...nc.checking].map(item(AFTER)), ...(nc.fyi ?? []).map(item(FYI)), ...nc.offItems.map(item(PUT_OFF))];
  // A repo with no batch but a session's ask has home's row for it (hasBatch), so its header counts what its rows show.
  // A merged row's lead may have no queue while another of its batches has one, so every batch is asked.
  if (!(r.batches ?? [r]).some((b) => b.q)) return { ...id, error: null, figures: r.asks?.length ? repoFigures(r, nc, now, checkin) : null, passes: null, rows: items };
  const bs = r.batches ?? [r];
  const Fs = new Map(bs.map((b) => [b, forecastOf(b, { now, checkin })]));
  const of = (x) => x.b ?? r;
  const row = (x) => {
    const b = of(x), F = Fs.get(b), t = x.t, tr = triageOf(b, t.key) ?? {};
    return { key: t.key, group: groupOf(gk(x)), state: gk(x), pos: x.pos ?? null, need: segText(needSegs(b, x, now)),
      holders: x.k === 'ready' ? holdersOf(b, t) : [], behind: unmergedBlockers(b.q, t),
      starts: startsText(b, F, x, now), ships: shipsText(F, x, now), title: summaryOf({ r: b, x }) || null,
      lane: rowLane(b, t), size: tr.size ?? null, batch: b.batch ?? null };
  };
  // The tickets the header's done figure counts (doneToday): done today, archived ones included.
  const done = bs.flatMap((b) => (b.q ? doneTodayEntries(b.q, now) : []).map(([key, t]) => {
    const tr = triageOf(b, key) ?? {};
    return [String(isoOrNull(t.merged_at) ?? ''), { key, group: 'done', state: 'done', pos: null, need: '', holders: [], behind: [],
      starts: '—', ships: '—', title: tr.summary ?? null, lane: rowLane(b, t), size: tr.size ?? null }];
  })).sort(([a], [c]) => c.localeCompare(a)).map(([, x]) => x);
  return { ...id, error: null, figures: repoFigures(r, nc, now, checkin),
    passes: { live: !!r.live, last: isoOrNull(r.last), next: isoOrNull(r.next), run_by: r.run?.by ?? null, supervisor_off: supervisorOff(r) },
    rows: [...[...r.rows, ...r.prs].map(row), ...items, ...done] };
}

/** @returns {TicketView} */
export function ticketJson(r, key, { now = Date.now() } = {}) {
  const x = [...(r.rows ?? []), ...(r.prs ?? [])].find((y) => y.t.key === key);
  const t = x?.t ?? r.q?.tickets?.[key] ?? null;
  const ticket = { key, repo: r.name, state: x?.k ?? t?.state ?? null, group: x ? groupOf(x.k) : null, pos: x?.pos ?? null, lane: t?.lane ?? null, stage: t?.stage ?? null, pr: t ? prNumberOf(t) : null };
  return envelope('ticket', now, { queues: queueAges([r], now) }, { ticket }, ticketParts(r, key, { now }));
}

// The last start in a worker's log (worker-cost.mjs spawnStarts): the model and effort its session started on, or null.
function spawnOf(file) {
  try { return spawnStarts(readFileSync(file, 'utf8')).at(-1) ?? null; } catch { return null; }
}
// The repo a ticket's PR is in: the one its status names (a ticket done on a PR in another repo), else
// the repo's §0 GitHub repo, else its slug's.
export const prRepoOf = (r, ps) => String(ps?.url ?? '').match(/github\.com\/([^/]+\/[^/]+)\/pull\//)?.[1] ?? ghRepoOf(r);
// Batch `r`'s repo on GitHub, where its own issues are: its §0 GitHub repo, else its slug's.
export const ghRepoOf = (r) => ghRepoOfSlug(r.slug);
// Ticket `t`'s PR number, or null. A ticket on a fix try is running again on the PR it opened, which the
// last pass recorded only while it was done.
const prNumberOf = (t) => t.result?.pr ?? t.fix?.pr ?? null;
// Ticket `t`'s PR as the desk app links it, { number, url, ps: its pr_status (prStatusOf) or null }, or null
// with none.
function prLinkOf(r, t) {
  const number = prNumberOf(t);
  if (number == null) return null;
  const ps = prStatusOf(t);
  return { number, ps, url: ps ? prUrl(r, t) : `https://github.com/${prRepoOf(r, ps)}/pull/${number}` };
}

// The PR & CI tab's verdict on ticket `key`'s PR as GitHub has it now, `ps` shaped as the pass records
// pr_status (pass.mjs readPrStatus), read as prNeed reads the last pass's copy: { tone, text }.
export function prVerdictJson(r, key, ps, { now = Date.now() } = {}) {
  const t0 = r.q.tickets[key], ctx = r.ctx ?? NOBODY;
  if (ps.state === 'MERGED') {
    const at = Date.parse(ps.merged_at ?? t0.merged_at ?? '');
    return { tone: 'done', text: `Merged${Number.isFinite(at) ? ` ${clock(at)}` : ''}${t0.merge?.by ? ` by ${t0.merge.by}` : ''}.` };
  }
  const red = [...new Set(evaluateGate(ps.checks ?? [], { required: ctx.required ?? [], advisory: ctx.advisory ?? [] }).failing.map((c) => c.name))];
  const f = fixOn(t0);
  if (red.length && f && t0.state === 'running') return { tone: 'warn', text: `Blocked: ${andList(red)} ${red.length === 1 ? 'is' : 'are'} red. Fix try ${f.try} of ${f.of} is running.` };
  // prNeed reads the status the last pass recorded on a done ticket, so it is handed this read as that.
  const pr = prNumberOf(t0);
  const need = prNeed(r.q, { ...t0, state: 'done', result: { ...t0.result, pr }, pr_status: { ...ps, pr } }, ctx, now);
  if (!need.green) {
    const tone = need.k === 'needs' ? 'person' : need.segs.some(([, c]) => c === FAIL || c === WARN) ? 'warn' : 'info';
    return { tone, text: sentence(segText(need.segs).replaceAll(' · ', ', ')) };
  }
  const req = ctx.required ?? [];
  const n = (ps.checks ?? []).filter((c) => (!req.length || req.includes(c.name)) && requiredPasses(c)).length;
  const which = `${n === 1 ? 'the 1' : `all ${n}`} ${req.length ? 'required ' : ''}check${n === 1 ? '' : 's'} green`;
  if (['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(ps.reviewDecision)) return { tone: 'warn', text: `Waiting for review: ${which}, and it needs an approving review.` };
  const when = need.k === 'needs' ? ' It waits for you to merge it.' : need.byBatch ? ` It ${batchMergesText(ctx)}.`
    : r.live && r.next != null ? ` The merge driver merges it at the next pass (${clock(r.next)}).` : ' The merge driver merges it once passes resume.';
  return { tone: 'ok', text: `Ready to merge: ${which}${ps.reviewDecision === 'APPROVED' ? ' and approved' : ''}.${when}` };
}
// The email a repo's new workers start on (its §3 Subscription row, `default` the computer's), or null.
export function subscriptionEmail(slug) {
  try { return repoSubscription(readSubscriptions(subscriptionsPath()), { value: repoConfigValue(slug, 'subscription'), source: 'row' }).email ?? null; } catch { return null; }
}
export const isoOrNull = (t) => (t == null ? null : isoOf(t));
// When ticket `t`'s PR #`pr` merged, or null. merged_at keeps a first PR's merge once a ticket is requeued,
// so it is not read for a later PR. The PR's own status (`ps`, prStatusOf) gives GitHub's time once a pass
// has read it merged; before that, the merge driver's record (queue.mjs merged) of that PR, whose time can be
// the driver's clock. merged_at alone is read only where no merge record and no kept merged PR
// (merged_pr, mergedPrs) names another PR.
function mergedAtOf(t, pr, ps) {
  if (ps?.state === 'MERGED' && ps.merged_at) return ps.merged_at;
  if (pr != null && t.merge?.pr != null && Number(t.merge.pr) === Number(pr)) return t.merge.at ?? t.merged_at ?? null;
  const kept = mergedPrs(t).map((x) => x.pr);
  const own = t.merge?.pr == null && (!kept.length || kept.includes(Number(pr)));
  if (ps) return ps.state === 'MERGED' && own ? t.merged_at ?? null : null;
  return t.pr_status == null && own ? t.merged_at ?? null : null;
}

// What the desk app's ticket page reads (desk-ui GET /api/repos/<slug>/tickets/<KEY>): the facts its
// state line, Overview, PR & CI and Jira tabs are drawn from, each as the queue and the last pass hold it.
// null where batch `r` has no ticket `key`.
export function ticketPageJson(r, key, { now = Date.now(), checkin = false } = {}) {
  const t = r.q?.tickets?.[key];
  if (!t) return null;
  const x = r.rows.find((y) => y.t.key === key) ?? r.prs.find((y) => y.t.key === key) ?? null;
  const k = x?.k ?? shownState(r.q, t, r.ctx);
  const tr = triageOf(r, key) ?? {};
  const h = holdShown(r.q, t, r.ctx);
  const link = prLinkOf(r, t);
  const prN = link?.number ?? null;
  const ps = link?.ps ?? null;
  const stageOf = (row) => (row?.st?.label ? { label: row.st.label, at: isoOrNull(row.st.at) } : null);
  const rowOf = (b) => r.rows.find((y) => y.t.key === b) ?? r.prs.find((y) => y.t.key === b) ?? null;
  const behind = unmergedBlockers(r.q, t).map((b) => ({ key: b, state: r.q.tickets[b] ? shownState(r.q, r.q.tickets[b], r.ctx) : null, stage: stageOf(rowOf(b))?.label ?? r.q.tickets[b]?.stage ?? null }));
  const f = fixOn(t);
  const stuck = t.stuck && !t.merged_at ? stuckOf(t, r.ctx) : null;
  const port = portLeaseOf(r, key, now);
  const spawn = spawnOf(logPath(r, key));
  const gh = prRepoOf(r, ps);
  const field = ([label, segs]) => ({ label, text: segText(segs.slice(0, 1)), note: segText(segs.slice(1)).trim() || null }); // cut-ok: a list
  return {
    key, repo: r.repo ?? r.name, gh_repo: gh, jira_browse: jiraBrowseOf(r.slug),
    state: k, group: groupOf(k), type: t.type ?? tr.type ?? null, size: tr.size ?? null, lane: laneOf(t, tr),
    pos: x?.pos ?? null, places: r.places ?? null, title: tr.summary ?? null,
    stage: k === 'running' ? stageOf(x) : null,
    question: t.state === 'parked' ? t.park?.question ?? null : null, open_questions: t.open_questions ?? 0,
    approve: approveOf(t), routed: routedOpen(t) ? routedText(routedOpen(t)) : null,
    hold: h ? { text: h.text } : null, stopped: stoppedBy(r, k, t, heldAsks(t) ? null : h), behind, wait: k === 'ready' ? startWait(r, t) : null,
    collides: keysOf(t.collides_with),
    fix: f ? { try: f.try ?? null, of: f.of ?? null } : null,
    stuck: stuck ? { why: stuck.why } : null,
    failed_why: k === 'failed' ? failedWhy(t) : null,
    merged_at: isoOrNull(mergedAtOf(t, prN, ps)), merged_by: t.merge?.by ?? null,
    pr: link ? { number: prN, url: link.url, state: ps?.state ?? null, draft: ps?.isDraft === true,
      head: ps?.head ?? null, at: isoOrNull(ps?.at), need: ps && prRow(t) ? segText(prNeed(r.q, t, r.ctx, now).segs) : null, hold: parseHoldNote(t.merge_blocked)?.why ?? null } : null,
    passes: { live: !!r.live, last: isoOrNull(r.last), next: isoOrNull(r.next), merges: !!r.ctx?.merges, workers: r.workers ?? null },
    schedule: x && !x.pr ? timingFields(r, forecastOf(r, { now, checkin }), x, h, now).map(field) : [],
    lane_reason: tr.lane_reason ?? null, files: tr.files_in_scope ?? [],
    blocks: r.rows.filter((y) => y.t.key !== key && blockersOf(y.t).includes(key)).map((y) => y.t.key),
    worker: { branch: t.branch ?? tr.branch ?? null, worktree: t.worktree ?? null, port: port ? String(port.key) : t.port ?? null,
      subscription: subscriptionEmail(r.slug), model: spawn?.model ?? null, effort: spawn?.effort ?? null, session_id: t.session_id ?? null, log: logPath(r, key) },
  };
}

// Every Claude and Codex login on this computer, as the Usage view lists them.
/** @returns {UsageView} */
export function usageViewJson(repos, { now = Date.now() } = {}) {
  const u = usageTable(repos, now);
  const login = (x) => ({ tool: x.tool, label: loginLabel(x.login), name: x.login?.name ?? null, off: x.login?.rule === 'off',
    plan: x.plan ?? null, default: !!x.use?.isDefault, fallback: !!x.use?.isFallback, pinned: x.use?.pinned ?? [],
    workers: x.workers == null ? null : x.workers.local + x.workers.cloud, reading: x.reading ?? null, read: inputAge(x.reading?.at, now), limit: x.limit ?? null });
  return envelope('usage', now, { usage: [...u.claude, ...u.codex].map((x) => ({ login: loginLabel(x.login), ...inputAge(x.reading?.at, now) })) },
    { logins: [...u.claude, ...u.codex].map(login), following: u.following }, usageParts(repos, { now }));
}

// The subscriptions desk-ui's Usage & costs screen draws, as figures and no clock text: each
// Claude and Codex subscription with its rule, the repos pinned to it and both windows; each repo with the
// account it runs on and whether a subscription here is signed in to it (`off`: the login set off that
// is, where only one set off is); each subscription at its limit with the repos waiting for it. Every
// time is epoch ms. A window is { pct, resets_at } (pct 0 once it has reset), null with no reading of it.
// Nothing here names a standby, a rotation or the most room: the only switch desk makes is new work of
// the repos following the default starting on Claude's fallback while the default is at its limit.
const secMs = (s) => (s == null ? null : s * 1000);
export const limitJson = (l) => (l ? { type: l.type ?? null, at: secMs(l.at) } : null);
const windowJson = (w, now) => (w ? ((u) => ({ pct: u.pct, resets_at: w.resetsAt * 1000 }))(windowUse(w, now)) : null);
const readingJson = (r, now) => (r?.at == null ? null : { five_hour: windowJson(r.five_hour, now), seven_day: windowJson(r.seven_day, now), at: r.at, none: r.none ?? [] });
// One repo of usageTable's `repos` as the screen reads it. `known`: it has a login to start work on (a
// repo on the default while the default is off has none, logins.mjs repoSubscription). `unread`: its
// Subscription row could not be read (`sub` null: the rows failed), so nothing is known about where it
// runs, and the screen draws a dash, as desk-q's Usage table does, never an account named null.
export const repoSubJson = (r) => ({ slug: r.slug, name: r.name, email: subLabel(r.sub), source: r.sub?.source ?? null, known: !!r.sub?.login, unread: !r.sub,
  on: r.sub?.login?.name ?? null, off: r.sub?.off ? loginLabel(r.sub.off) : null, workers: r.workers, ready: r.ready });
export function subscriptionsJson(repos, { now = Date.now() } = {}) {
  const u = usageTable(repos, now);
  const email = (x) => accountOf(x.login).email ?? x.login.account ?? null;
  const use = (x) => ({ default: !!x.use?.isDefault, off: x.login.rule === 'off', fallback: !!x.use?.isFallback, pinned: x.use?.pinned ?? [] });
  const sub = (x) => ({ name: x.login.name, email: email(x), label: loginLabel(x.login), plan: x.plan ?? null, folder: x.login.folder ?? null, badge: badgeOf(use(x)),
    is_default: use(x).default, is_fallback: use(x).fallback, off: use(x).off, pinned: use(x).pinned, workers: x.workers ?? null, reading: readingJson(x.reading, now),
    limit: limitJson(x.limit ?? (x.tool === 'codex' ? x.out : null)) });
  const def = u.claude.find((x) => x.use?.isDefault && x.login.rule !== 'off') ?? null;
  const fb = u.claude.find((x) => x.use?.isFallback) ?? null;
  // The repos following the default whose last pass started new local work on the fallback (onFallback):
  // what the pass did, never what it might do, so a fallback it could not use is never shown as taking work.
  const switches = new Map(fb ? u.repos.filter((r) => r.sub?.source === 'default').map((r) => /** @type {[string, ReturnType<typeof onFallback>]} */ ([r.slug, onFallback(repos, r.slug, now, fb.login.name)])).filter(([, f]) => f) : []);
  const moved = new Set(switches.keys());
  // While work is on the fallback, a limit the pass keeps in login_fallback alone (usage_hold cleared by
  // the switch) is the default's limit here too (loginLimit), so the screen reads the limit the pass
  // honours. A record left for a login that is no longer the fallback is none.
  if (def && moved.size) def.limit ??= fallbackOut(repos, def.login, now);
  // Why the pass moved: the default at a limit (a limitSwitch record); else a window past the switch share
  // but short of its limit ('share': a `share` record, or one written before records said which, which the
  // pass judges afresh); else only past its usage pacing headroom (a 'pace' record, fallback-login.mjs
  // defaultFull). With 'share' or 'pace' the default has room left and no limit holds.
  const sw = [...switches.values()];
  const why = !moved.size ? null : def?.limit || sw.some((f) => f.type !== 'pace' && Full.limitSwitch(f)) ? 'limit' : sw.some((f) => f.type !== 'pace') ? 'share' : 'pace';
  // A repo whose new work moved waits on the fallback, should that reach its own limit, never the default.
  const runsOn = u.repos.map((r) => (moved.has(r.slug) ? { ...r, sub: { ...r.sub, login: fb.login } } : r));
  const entry = (w, back = null) => ({ email: email(w.x) ?? loginLabel(w.x.login), name: w.x.login.name, type: w.limit.type, at: secMs(w.limit.at),
    repos: w.repos.map((r) => ({ name: r.name, ready: r.ready })), back: back != null, via: back });
  // A moved repo waiting on the fallback's limit starts again at whichever limit lifts first: the
  // fallback's, or the default's, when the pass sends new work back to the default (pass.mjs FALLBACK).
  // Where the default's lifts first those repos wait on it, `back`, `via` the fallback that is full too.
  // A repo whose pass would find the default past its usage pacing headroom when that limit lifts
  // (fallback-login.mjs defaultFull, on the repo's own pacing row, judged at the lift as the pass judges
  // it, so a 7-day reading that resets then holds nothing) keeps new work on the fallback, so it waits on
  // the fallback.
  // The default's limit lifts for a moved repo only once its own pass finds it with room (pass.mjs
  // FALLBACK): every limit that pass holds the default on has lifted (its batches' own usage hold on the
  // default and its own switch record, never another repo's, with the default's limit here as a floor),
  // and then the default's reading has no window still full (fallback-login.mjs defaultFull). So a repo's
  // lift is the latest of those limits, or the reset of a window the reading has full past it.
  const lifts = (l) => l.at ?? Infinity;
  const ownHold = (slug) => holdOn(withOthers(repos).filter((x) => x.slug === slug).flatMap((x) => (x.batches ?? [x]).map((b) => b.q)),
    def.login, loginOf(process.env.CLAUDE_CONFIG_DIR), now);
  const liftOf = (r) => {
    const f = switches.get(r.slug);
    const h = ownHold(r.slug);
    const held = [def.limit, ...(f?.type && f.type !== 'pace' && Full.limitSwitch(f) ? [{ type: f.type, at: f.resets_at ?? null }] : []),
      ...(h ? [{ type: h.type ?? def.limit.type, at: h.resets_at ?? null }] : [])];
    const last = held.reduce((a, b) => (lifts(b) > lifts(a) ? b : a));
    const w = last.at == null ? null : fullWindow(def.reading, last.at * 1000);
    return w ? { type: w.type, at: w.resetsAt } : last;
  };
  // Pacing is lifted while the default is used to full at the lift (full-use.mjs pacedFor), as the pass lifts it.
  const paced = (r, l) => ((p) => p.hold && !p.bad)(Full.pacedFor(usagePace({ setting: pacingSetting(repoConfigValue(r.slug, 'usage-pacing')), usage: def.reading?.seven_day ?? null, now: l.at * 1000 }),
    { fullUntil: Full.untilOf(def.login, l.at * 1000) }));
  const waiting = waitingFor(u, runsOn, null).flatMap((w) => {
    const back = w.x === fb && def?.limit ? w.repos.filter((r) => moved.has(r.slug)).map((r) => ({ r, l: liftOf(r) }))
      .filter(({ r, l }) => lifts(l) < lifts(w.limit) && !paced(r, l)) : [];
    if (!back.length) return [entry(w)];
    const stay = w.repos.filter((r) => !back.some((b) => b.r === r));
    // Repos going back at the same limit's lift wait together.
    const groups = [...back.reduce((m, b) => m.set(`${b.l.type} ${b.l.at}`, [...(m.get(`${b.l.type} ${b.l.at}`) ?? []), b]), new Map()).values()];
    return [...(stay.length ? [entry({ ...w, repos: stay })] : []),
      ...groups.map((g) => entry({ x: def, limit: g[0].l, repos: g.map(({ r }) => r) }, email(fb) ?? loginLabel(fb.login)))];
  }).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return {
    claude: u.claude.map(sub),
    codex: u.codex.map(sub),
    default_email: def ? email(def) ?? loginLabel(def.login) : null,
    // Claude's fallback, `active` while any repo's new local work starts on it, and `why` it moved there.
    fallback: fb ? { name: fb.login.name, email: email(fb) ?? loginLabel(fb.login), active: moved.size > 0, why } : null,
    repos: u.repos.map((r) => ({ ...repoSubJson(r), on_fallback: moved.has(r.slug) })),
    waiting,
    probe_every_ms: PROBE_EVERY_MS,
  };
}

// This month's charges by name, or one name's by supplier, from the cost cache.
/** @returns {CostsView} */
export function costsJson(repos, v, { now = Date.now(), costs = readCosts(costsPath()), cache = readCache() } = {}) {
  const c = costs.exists && costs.entries.length ? chargesByName({ cache: forCosts(cache, costs), names: [...new Set(costs.entries.map((e) => e.name))] }) : null;
  const inputs = { costs: SUPPLIERS.filter((s) => cache?.[s]).map((s) => ({ supplier: s, ...inputAge(cache[s].at, now) })) };
  const parts = v.name !== undefined ? supplierParts(repos, v.name, { now, costs, cache, label: v.label ?? v.name }) : costsParts(repos, { now, costs, cache });
  const charges = !c ? null : v.name !== undefined ? { period: c.period, name: c.names.find((x) => x.name === v.name) ?? null }
    : { period: c.period, total: c.total, suppliers: c.suppliers, names: c.names, shared: c.shared, credits: c.credits };
  const use = v.name !== undefined ? null : useThisMonth(readUseFile(), now);
  const fees = v.name !== undefined ? null : readSubscriptions(subscriptionsPath()).logins.map((l) => ({ tool: l.tool, name: l.name, plan: l.fee?.plan ?? null, usd: l.fee?.usd ?? null }));
  return envelope('costs', now, inputs, { name: v.name ?? null, charges, ...(v.name !== undefined ? {} : { listPrice: use && { period: use.period, repos: use.repos, other: use.other, unpriced: use.unpriced }, fees, cloud: cloudCosts(repos), cloudEnded: cloudEnded(repos, now) }) }, parts);
}

const JSON_USAGE = 'Which view? desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>].';
export function jsonCommand(repos, argv, now, costWith = startRefresh) {
  const [view, ...rest] = argv.filter((a) => !a.startsWith('--'));
  const k = view?.toLowerCase();
  if (!JSON_VIEWS.includes(k)) throw new Usage(JSON_USAGE);
  const arity = { home: [0, 0], repo: [1, 1], ticket: [2, 2], usage: [0, 0], costs: [0, 1] }[k];
  if (rest.length < arity[0] || rest.length > arity[1]) throw new Usage(JSON_USAGE);
  let out;
  if (k === 'home') out = homeJson(repos, { all: argv.includes('--all'), now });
  else if (k === 'repo') out = repoJson(repos, repoPlace(repos, resolveRepo(repos, rest[0]).id), { now });
  else if (k === 'ticket') {
    const t = target(repos, [rest[0], 'show', rest[1]]);
    if (t.kind !== 'ticket') throw new Usage(JSON_USAGE);
    out = ticketJson(repos.find((x) => x.id === t.slug), t.key, { now });
  }
  else if (k === 'usage') out = usageViewJson(repos, { now });
  else {
    const v = target(repos, ['costs', ...rest]);
    costCheck(costWith, now);
    out = costsJson(repos, v, { now });
  }
  return JSON.stringify(out, null, 2);
}
