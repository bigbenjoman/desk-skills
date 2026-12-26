// A repo's batches: its standing batch, then one named batch per epic in `batches/<name>/` beside its
// queue. An archived batch sits under `batches/.done/` and is not listed. A ticket's key finds the one
// batch that holds it.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { heldFile } from './build-memo.mjs';
import { cutText } from './cut-text.mjs';
import { fileHolder } from './dir-lock.mjs';
import * as E from './desk-env.mjs';
import { IDLE_RECHECK_MS, epicBatch, personStep, personStepPark, prStatusOf, readQueue, readQueueSeen, ticketFinished, triageGate } from './batch-state.mjs';
import { archivedOf, closedByOther, everyTicket, owesReopen } from './queue-store.mjs';
import { batchIdentity } from './stuck-time.mjs';

// The named batches' folders under a standing batch's queue or state folder `dir`, sorted. A name that
// is not a safe id, `.done` included, is not a batch.
export function namedBatches(dir) {
  try {
    return readdirSync(join(dir, E.BATCHES_DIR), { withFileTypes: true })
      .filter((d) => d.isDirectory() && E.SAFE_ID.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch { return []; /* no named batches */ }
}

// -> [{ name: null | '<epic key>', queue, state }], the standing batch first, then named ones by name.
export function listBatches(slug = E.repoSlug()) {
  const standing = E.batchPaths(slug);
  const dir = dirname(standing.queue);
  const names = namedBatches(dir).filter((n) => existsSync(join(dir, E.BATCHES_DIR, n, 'queue.json')));
  return [{ name: null, ...standing }, ...names.map((name) => ({ name, ...E.batchPaths(slug, name) }))];
}

// Whether the merge driver's sweep runs a loop for a batch as far as its tickets go (merge-driver-repo.sh
// batches): the standing batch (`name` null) always, a named one only while its queue `q` holds a ticket.
export const sweptByTickets = (name, q) => name == null || Object.keys(q?.tickets ?? {}).length > 0;
// Why the merge driver's sweep runs no loop for batch `b` ({ name, state }) with queue `q` and merge grant
// `grant` (desk-env.mjs mergeGrant), or null where it runs one (merge-driver-repo.sh batches).
export function sweepSkip(b, q, grant) {
  if (q?.supervised !== true) return 'not handed over (queue.mjs set-batch supervised=true)';
  if (!sweptByTickets(b.name, q)) return 'no tickets';
  if (beingArchived(b)) return 'left to be archived';
  if (!grant?.by) return `no merge grant: ${grant?.why}`;
  return null;
}
// The marker `batch.mjs archive` leaves in state folder `state` once it has stopped the batch's driver.
export const archiveMarker = (state) => join(state, 'archive-driver-stopped.json');
const beingArchived = (b) => existsSync(archiveMarker(b.state));
// The base that batch `b` with queue `q` keeps from the driver's light loops, handed over or not, or null
// where it keeps none: it has no tickets, or is being archived. `home` is the repo's default branch.
export const liveBase = (b, q, home) => (Object.keys(q?.tickets ?? {}).length && !beingArchived(b)
  ? (typeof q.base === 'string' && q.base.trim() ? q.base.trim() : home) : null);
// Whether the driver's sweep runs a light loop for `base`, given the repo's `batches` (listBatches), as
// merge-driver-repo.sh decides it: not the default branch `home`, a production branch or a base a batch
// keeps. A queue that cannot be read stops every light loop from merging (merge-driver.sh base_prs). The
// caller reads the merge grant.
export function lightLooped(base, batches, home) {
  if (base === home || E.PRODUCTION_BRANCH.test(base)) return false;
  try {
    return batches.filter((b) => existsSync(b.queue)).every((b) => liveBase(b, readQueueSeen(b.queue), home) !== base);
  } catch { return false; }
}

// The archived named batches: batch.mjs moves a batch's queue folder and its state folder into
// batches/.done/ under the same name, so a batch archived inside the window still counts. Each carries
// its identity (stuck-time.mjs batchIdentity: the name its passes ran under, as `archived`, and `created`)
// and its repo's state folder as `repoState`, which its path no longer gives. One with no identity is
// named by its folder, less the time batch.mjs adds to a second archive of one name.
const DONE_SUFFIX = /\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;
const archivedEntry = (folder, queue, state, repoState) => {
  const id = batchIdentity(state);
  return { name: `${folder} (archived)`, queue, state, archived: id?.name || folder.replace(DONE_SUFFIX, ''), created: id?.created ?? null, repoState };
};
export function archivedBatches({ queueRoot, stateRoot }) {
  const qdone = join(queueRoot, E.BATCHES_DIR, '.done');
  let names = [];
  try { names = readdirSync(qdone, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
  return names.filter((n) => existsSync(join(qdone, n, 'queue.json')))
    .map((n) => archivedEntry(n, join(qdone, n, 'queue.json'), join(stateRoot, E.BATCHES_DIR, '.done', n), stateRoot));
}
// The archived batches' state folders under a repo's state folder `dir`, by name: every one, or each one
// the batch `name` left.
export function archivedStates(dir, name = null) {
  const done = join(dir, E.BATCHES_DIR, '.done');
  try { return readdirSync(done).sort().filter((n) => name == null || n.replace(DONE_SUFFIX, '') === name).map((n) => join(done, n)); } catch { return []; }
}
// Every batch of the repo, archived named ones last.
export const allBatches = (slug) => {
  const standing = E.batchPaths(slug);
  return [...listBatches(slug), ...archivedBatches({ queueRoot: dirname(standing.queue), stateRoot: standing.state })];
};

// Every queue ticket of the repo's batches, archived ones included (a pass archives every done ticket
// whose PR merged, queue-store.mjs archiveDone), each with its key.
export function repoTickets(slug, batches = allBatches(slug)) {
  return batches.flatMap((b) => {
    try { return Object.entries(everyTicket(readQueueSeen(b.queue))).map(([key, t]) => ({ ...t, key: t?.key ?? key })); } catch { return []; }
  });
}

// Each `b` of `read` ([{ b, q }], a batch and its queue) whose queue holds `key`: those holding it live,
// else those holding it archived.
export function holdersOf(read, key) {
  const live = read.filter(({ q }) => q.tickets && Object.hasOwn(q.tickets, key));
  return (live.length ? live : read.filter(({ q }) => q.tickets?.[key])).map(({ b }) => b);
}

// The keys of the tickets in repo `slug`'s live batches (read from disk, each unreadable queue skipped)
// and in `queues` (ones the caller holds in memory) that a worker builds: every ticket but one parked as
// the person's step (personStepPark: a Person-step or Person-input label), which no worker builds. A
// merge_after key among them is another ticket's code that the plan or a move ordered a merge behind,
// lifted as that ticket is done (pass/parks.mjs decideMergeHolds), so never the person's step (DS-1221).
export function builtKeys(slug, queues = []) {
  return batchKeys(slug, queues).built;
}
// builtKeys' read, with the keys it leaves out as the person's steps (`parked`).
function batchKeys(slug, queues) {
  let disk = [];
  try { disk = slug ? repoTickets(slug, listBatches(slug)) : []; } catch { /* no batches listed: the queues passed */ }
  const tickets = [...queues.flatMap((q) => Object.entries(q?.tickets ?? {}).map(([key, t]) => ({ ...t, key: t?.key ?? key }))), ...disk];
  const parked = new Set(tickets.filter((t) => personStepPark(t)).map((t) => t.key));
  return { built: new Set(tickets.filter((t) => !personStepPark(t)).map((t) => t.key)), parked };
}
// Ticket `t`'s merge_after keys by what holds them, so needs-you, the pass, desk-q and the merge driver
// word each alike (DS-1221): `order`, a ticket a worker builds in one of the repo's batches; `gate`,
// another ticket's code in no batch that triage called needed only to merge (triageGate); `steps`, the
// person's step (parked in a batch on a Person-step label, read as one from `t`'s triage record `rec` by
// personStep, as plan-batch and intake read it, or a key the record does not list: one queue.mjs admit
// --hold-merge was told is a step, or one the pass lifts as unlinked); `admit`, a blocker the record
// lists that is none of these: a ticket in no batch that nothing builds, which the person admits.
// `keys` (repo `slug`, in-memory `queues`) is batchKeys' read where the caller has one.
export function mergeAfterKinds(t, { slug = null, queues = [], rec = null, stepLabels = [], inputLabels = [], keys = null } = {}) {
  const out = { order: [], gate: [], steps: [], admit: [] };
  const after = String(t?.merge_after ?? '').split('|').filter(Boolean);
  if (!after.length) return out;
  const { built, parked } = keys ?? batchKeys(slug, queues);
  const blockers = Array.isArray(rec?.blockers) ? rec.blockers : [];
  for (const k of after) {
    const bl = blockers.find((x) => x?.key === k);
    if (built.has(k)) out.order.push(k);
    else if (bl && triageGate(bl, rec, stepLabels, inputLabels)) out.gate.push(k);
    else if (parked.has(k) || !bl || personStep(bl, rec, stepLabels, inputLabels)) out.steps.push(k);
    else out.admit.push(k);
  }
  return out;
}
// batchKeys for callers that read several tickets' kinds in one go.
export const repoBatchKeys = (slug, queues = []) => batchKeys(slug, queues);

// The batch whose queue holds `key`: its entry from listBatches, or null when none does. A key in two
// batches is a broken invariant, and refused naming both rather than picking one.
// A batch holding it live wins over one holding it archived (queue-store.mjs), done there before.
export function batchHolding(key, slug = E.repoSlug()) {
  const holding = holdersOf(listBatches(slug).filter((b) => existsSync(b.queue)).map((b) => ({ b, q: readQueueSeen(b.queue) })), key);
  if (holding.length > 1) {
    throw new E.DeskConfigError(`desk: ${key} is in more than one batch (${holding.map(label).join(', ')}). A ticket belongs to one batch; remove it from the others.`);
  }
  return holding[0] ?? null;
}

export const label = (b) => b.name ?? 'the standing batch';

// A named slot `p` (E.batchPaths) left by an epic start discarded with its children's triage records
// kept (batch.mjs discard --keep-triage): no queue, and a state folder holding only triage/. Nothing
// runs there, so a discard or a move into the slot clears it.
export const onlyKeptTriage = (p) => !existsSync(p.queue) && existsSync(p.state) && readdirSync(p.state).every((f) => f === 'triage');

// The named slot a standing batch on a base moves to (move-batch.mjs): its epic's, or, where its queue
// names no epic (its tickets come from several), one named after its base branch, with each run of
// characters a batch name cannot hold made a '-'. -> {name, by: 'epic' | 'branch'} or {why}.
export function slotFor(q) {
  if (q.epic != null && q.epic !== '') {
    const epic = String(q.epic);
    return E.SAFE_ID.test(epic) && !epic.includes('..') ? { name: epic, by: 'epic' } : { why: `its epic "${epic}" is not a batch name (letters, digits, . _ - only; no ..)` };
  }
  const name = cutText(String(q.base ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.'), 100).replace(/^[^A-Za-z0-9]+|[-.]+$/g, '');
  return E.SAFE_ID.test(name) ? { name, by: 'branch' } : { why: `its queue names no epic, and its base "${q.base}" makes no batch name` };
}

// Whether the environment already pins one batch: a batch named (--batch, DESK_BATCH), or an explicit
// queue or state path.
export const batchPinned = (env = process.env) => Boolean(env.DESK_BATCH || env.DESK_QUEUE || env.DESK_AUTOPILOT_STATE);
// The batches a supervisor tick, or the repo's one merge driver, runs: the one batch named explicitly,
// else every batch the repo holds, the standing first. -> [{ name, queue, state }]
export const runBatches = (named = batchPinned()) => (named ? [{ name: E.batchName(), queue: E.queueFile(), state: E.stateDir() }] : listBatches());

// Points a command about one ticket, and every child it starts, at the batch holding `key` by setting
// DESK_BATCH. A batch already pinned wins, and the key is not looked up. A key in the standing batch
// or in none changes nothing, and a key in two batches throws, naming both, before the command writes
// anything. -> the batch name, or null.
export function useTicketBatch(key, env = process.env) {
  if (!key || batchPinned(env)) return null;
  let slug;
  try { slug = E.repoSlug(); } catch { return null; /* outside a repo there are no batches */ }
  const b = batchHolding(key, slug);
  if (!b?.name) return null;
  env.DESK_BATCH = b.name;
  return b.name;
}

// A PR's state: OPEN, MERGED or CLOSED, or null when it cannot be read. A merged or closed one stays so,
// and is not asked again.
const shut = new Map();
// The kept PR reads that answer every PR read here: a pass's own (viewPrsBy, `view(n, fields)` -> the PR's
// fields, throwing where unread), or, for a script a pass started, that pass's (readAsPass,
// pass/child-reads.mjs). Null for any other script, which reads GitHub itself.
let passView = null;
export const viewPrsBy = (view) => { passView = view; };
export async function readAsPass() {
  if (!process.env.DESK_PASS_READS) return null;
  const { childReads } = await import('./pass/child-reads.mjs');
  const reads = childReads(E.ghRepo);
  passView = reads?.view ?? null;
  return reads;
}
// One field of PR `n`, or '' when it cannot be read.
function prField(n, field, path = field) {
  if (passView) { try { return passView(n, 'state,mergedAt')[field] ?? ''; } catch { return ''; } }
  let repo;
  try { repo = E.ghRepo(); } catch { return ''; }
  const r = spawnSync('gh', ['pr', 'view', String(n), '--repo', repo, '--json', field, '--jq', `.${path}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}
export function prState(n) {
  if (shut.has(String(n))) return shut.get(String(n));
  const s = prField(n, 'state');
  if (s === 'MERGED' || s === 'CLOSED') shut.set(String(n), s);
  return ['OPEN', 'MERGED', 'CLOSED'].includes(s) ? s : null;
}
// A PR whose state cannot be read counts as open.
export const prOpen = (n) => !['MERGED', 'CLOSED'].includes(prState(n));
// When PR `n` merged, or null.
export const prMergedAt = (n) => prField(n, 'mergedAt') || null;
// The commit PR `n` merged as, or null. A pass's kept reads do not hold it, so there it is null.
export const prMergeCommit = (n) => { const oid = prField(n, 'mergeCommit', 'mergeCommit.oid'); return /^[0-9a-f]{40}$/.test(oid) ? oid : null; };
// Ticket t's own PR as the queue records it, asking GitHub nothing: 'MERGED' or 'CLOSED' once the
// ticket is finished on record (batch-state.mjs ticketFinished), else null and the caller reads it. A
// PR the pass still owes a reopen is read: it may be open again. Only t's own record answers, so a
// ticket done on another repo's PR of the same number never speaks for this repo's.
export const recordedState = (t) => {
  if (t?.result?.pr == null || !ticketFinished(t) || owesReopen(t)) return null;
  return prStatusOf(t)?.state === 'CLOSED' ? 'CLOSED' : 'MERGED';
};
// Whether ticket t's PR is open, read from GitHub (`state`, prState's shape) only where the queue does
// not record it merged or closed.
export const ticketPrOpen = (t, state = prState) => t?.result?.pr != null && !recordedState(t)
  && !['MERGED', 'CLOSED'].includes(state(t.result.pr));
// Batch q's promotion PR as the queue records it merged, { mergedAt }, or null and the caller reads it:
// a pass recorded it in promotion.merged, or the merge driver set an epic PR's promotion.merged_at.
export function recordedPromotion(q) {
  const p = q?.promotion;
  if (p?.pr == null) return null;
  const m = (p.merged ?? []).find((x) => String(x?.pr) === String(p.pr));
  if (m) return { mergedAt: m.merged_at ?? p.merged_at ?? null };
  return p.merged_at ? { mergedAt: p.merged_at } : null;
}

// Whether epic `key`'s batch, `own` (a queue, or null) or the repo's batch named for it, recorded its epic
// PR merged. The epic itself is never transitioned, so this is how a hold on an epic not Done in Jira lifts
// (the pass's outside holds, and intake's rule holds, holdStill). The supervisor archives a batch whose
// epic PR merged before its own pass runs, so a merge nothing recorded (a person merged it) is read from
// GitHub in the archived copy, under batches/.done/. Each read is kept beside that copy
// (promotion-read.json): a merged PR is not asked again, and an open or closed one (the person may reopen
// it, as the epic PR step asks) only once IDLE_RECHECK_MS has passed since `now`.
export function epicMerged(key, { own = null, slug, now = Date.now(), state = prState } = {}) {
  const merged = (x) => epicBatch(x) && x.epic === key && !!x.promotion?.merged_at;
  if (own?.epic === key) return merged(own);
  if (slug === null) return false; // outside a repo there are no batches
  let standing, named;
  try { [standing, ...named] = listBatches(slug ?? E.repoSlug()); } catch { return false; }
  const b = named.find((x) => x.name === key);
  try { if (b && existsSync(b.queue)) return merged(readQueue(b.queue)); } catch { return false; }
  const done = join(dirname(standing.queue), E.BATCHES_DIR, '.done');
  let dirs = [];
  try { dirs = readdirSync(done).filter((d) => d === key || d.startsWith(`${key}.`)); } catch { return false; }
  const archived = (dir, pr) => {
    const file = join(dir, 'promotion-read.json');
    let kept = null;
    try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none kept yet */ }
    if (kept && String(kept.pr) === String(pr) && (kept.state === 'MERGED' || now - Date.parse(kept.at) < IDLE_RECHECK_MS)) return kept.state;
    const s = state(pr);
    if (s) try { writeFileSync(file, `${JSON.stringify({ pr, state: s, at: new Date(now).toISOString() })}\n`); } catch { /* asked again next time */ }
    return s;
  };
  return dirs.some((d) => {
    try {
      const x = readQueue(join(done, d, 'queue.json'));
      return merged(x) || (epicBatch(x) && x.epic === key && x.promotion?.pr != null && archived(join(done, d), x.promotion.pr) === 'MERGED');
    } catch { return false; }
  });
}

// Whether a promotion PR that merged at `mergedAt` was a feature batch's last: every ticket had merged
// into the base before it. A child merged after it still has to be promoted.
export function lastPromotion(tickets, mergedAt) {
  const at = mergedAt ? Date.parse(mergedAt) : null;
  return Object.values(tickets ?? {}).every((t) => t.merged_at && at != null && Date.parse(t.merged_at) <= at);
}

// Whether a feature batch's last promotion PR has merged, so it takes no more tickets: as a pass
// recorded it (pass/promotion-pr.mjs nextPromotion), or with every ticket merged before it. GitHub is asked only
// when no pass has recorded it, through `state(n)` and `mergedAt(n)`.
export const lastPromotionRecorded = (q) => q?.promotion?.pr != null && (q.promotion.merged ?? []).some((m) => String(m.pr) === String(q.promotion.pr));
function promoted(q, { state = prState, mergedAt = prMergedAt } = {}) {
  const p = q?.promotion?.pr;
  if (p == null) return false;
  if (lastPromotionRecorded(q)) return true;
  const r = recordedPromotion(q);
  return (r ? true : state(p) === 'MERGED') && lastPromotion(q.tickets, r?.mergedAt ?? mergedAt(p));
}

// The environment that points queue.mjs and triage.sh at named batch `b` (listBatches), whatever this
// one pins: the batch's base comes from its queue, never this process's default branch.
export const batchEnv = (b) => {
  const { DESK_DEFAULT_BRANCH: _pinned, ...env } = process.env;
  return { ...env, DESK_BATCH: b.name, DESK_QUEUE: b.queue, DESK_AUTOPILOT_STATE: b.state };
};

// The pid holding a batch's pass lock, or its supervisor lock other than this process's own, or null.
// A holder that has exited, or whose pid another process has since taken, holds nothing (fileHolder).
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export const orchestratorHolder = (state) => fileHolder(join(state, 'orchestrator.lock'));
export function supervisorHolder(state) {
  const pid = fileHolder(join(state, 'supervisor.lock'));
  return pid !== process.pid ? pid : null;
}
// Finished: every ticket done with no PR still open. A failed ticket waits on the person, a queue with no
// tickets is a session's between `queue.mjs init` and its plan, and a batch on a base still has its gate
// and promotion to come: none of those is finished. Only a batch on a base is archived (batch.mjs), so a
// finished batch's queue stays listed, and must not keep its keys or its epic's children out of every
// other batch. A ticket carried in from an earlier batch for its follow-on (queue.mjs init) is not one of
// this batch's.
export const ownRows = (q) => Object.values(q?.tickets ?? {}).filter((t) => !('carried_from' in t));
// Its archived tickets (queue-store.mjs) are done with their PRs merged or closed, so they count as rows.
const finishedBy = (q, open) => {
  const rows = ownRows(q);
  const any = rows.length > 0 || Object.keys(archivedOf(q)).length > 0;
  return !q.base && any && rows.every((t) => t.state === 'done') && !rows.some((t) => t.result?.pr != null && open(t));
};
export const finished = (q, state = prState) => finishedBy(q, (t) => ticketPrOpen(t, state));
// The PRs of queue `q`'s done tickets still open as far as its record says, asking GitHub nothing: no
// merge or close recorded on the ticket (recordedState) or in the pass's last read of the PR. -> ['#12', …]
const unmergedOnRecord = (q) => ownRows(q)
  .filter((t) => t.state === 'done' && t.result?.pr != null && !recordedState(t) && !['MERGED', 'CLOSED'].includes(prStatusOf(t)?.state))
  .map((t) => `#${t.result.pr}`);
// What makes a batch the same batch: its name and every ticket's state. A new batch, or a ticket
// admitted or requeued into an idle one, changes it.
export function batchFingerprint(q) {
  const rows = Object.values(q?.tickets ?? {}).map((t) => `${t.key}=${t.state}`).sort();
  return createHash('sha1').update(JSON.stringify([q?.batch ?? null, rows])).digest('hex');
}
// Whether the last pass of the batch at `state`, with queue `q`, found it idle, and it has not changed since
// (supervisor.json `idle`). That pass read each of its tickets' PRs merged or closed on GitHub, which the
// queue may not record yet, so nothing there waits on the merge driver.
export function foundIdle(state, q) {
  try { return idleAs(JSON.parse(readFileSync(join(state, 'supervisor.json'), 'utf8')), q); } catch { return false; }
}
// foundIdle's rule, for a caller that holds the batch's supervisor.json, `s`.
export const idleAs = (s, q) => Boolean(s.idle) && s.idle === batchFingerprint(q);
// The PRs of batch `b` (queue `q`, merge grant `grant`) that wait on the repo's merge driver: the unmerged
// ones on its record, where the driver's sweep covers it (sweepSkip) and its last pass did not find it idle
// (foundIdle). A batch the sweep leaves out has no driver promised it. -> ['#12', …]
export const driverOwed = (b, q, grant) => (sweepSkip(b, q, grant) || foundIdle(b.state, q) ? [] : unmergedOnRecord(q));
// finished as the queue records it, asking GitHub nothing, for a caller that runs on every refresh: a PR
// the queue does not record as merged or closed counts as open.
export const finishedOnRecord = (q) => finishedBy(q, (t) => !ticketFinished(t));

// The repo's batches other than the one whose queue is `own` that are running: listed, readable and not
// finished, as `isFinished` judges. `defaultBase()` names the base of a batch that sets none.
export function otherRunningBatches(slug, own, defaultBase, isFinished = finished) {
  return listBatches(slug).filter((b) => resolve(b.queue) !== resolve(own) && existsSync(b.queue)).flatMap((b) => {
    try { const q = readQueueSeen(b.queue); return isFinished(q) ? [] : [{ ...b, base: q.base ?? defaultBase() }]; } catch { return []; }
  });
}
const peek = (b) => { try { return { q: readQueueSeen(b.queue) }; } catch (e) { return { unreadable: e.message }; } };
const where = (b) => (b.name ? `batch ${b.name}` : 'the standing batch');

// The tracker a repo's keys name tickets in: its §4 Jira site, where §4 Tracker is jira, else null. A
// key is one ticket across repos only on the same site; an issue number or slug is the repo's own.
// Read again only once the config file changes.
// `get` reads a config row by id: this repo's, or another's by its slug.
function siteFrom(get) {
  try {
    const s = String(get('jira-site') ?? '').trim().toLowerCase();
    return get('tracker') === 'jira' && s ? s : null;
  } catch { return null; /* an unreadable config names no tracker */ }
}
const sites = new Map();
function siteOf(slug) {
  const path = join(E.deskConfigRoot(), 'repos', slug, 'config.md');
  let at;
  try { at = heldFile(['mtime', path], () => statSync(path).mtimeMs); } catch { return null; /* no config: no tracker */ }
  if (sites.get(path)?.at === at) return sites.get(path).site;
  const site = siteFrom((id) => E.repoConfigValue(slug, id));
  sites.set(path, { at, site });
  return site;
}

// Every configured repo's copy of each ticket queued and not done, read from its batches' queues on
// disk: key -> [{ slug, ghRepo, site, name, queue, state, q, t }], at most one copy per repo, from repos
// on a Jira site only. A batch finished on its record, or whose queue cannot be read, holds none. Read
// again only once a queue file changes.
let copiesSeen = null;
export function queuedCopies() {
  const batches = E.configuredRepos().flatMap((r) => {
    const site = siteOf(r.slug);
    if (!site) return [];
    try { return listBatches(r.slug).map((b) => ({ ...b, slug: r.slug, ghRepo: r.ghRepo, site })); } catch { return []; }
  });
  const stamp = batches.map((b) => heldFile(['queue stamp', b.queue], () => { try { const s = statSync(b.queue); return `${s.mtimeMs}:${s.size}`; } catch { return null; } }))
    .map((s, i) => (s == null ? '' : `${batches[i].site}:${batches[i].queue}:${s}`)).join('\n');
  if (copiesSeen?.stamp === stamp) return copiesSeen.copies;
  const copies = new Map();
  for (const b of batches) {
    const { q } = existsSync(b.queue) ? peek(b) : {};
    if (!q || finishedOnRecord(q)) continue;
    for (const t of ownRows(q)) {
      if (t.state === 'done' || t.merged_at) continue;
      const had = copies.get(t.key) ?? [];
      if (!had.some((c) => c.slug === b.slug)) copies.set(t.key, [...had, { ...b, q, t }]);
    }
  }
  copiesSeen = { stamp, copies };
  return copies;
}
// The copies of `key` queued in configured repos other than `slug`, on its Jira site `site`.
export function copiesElsewhere(key, slug, copies = queuedCopies(), site = slug ? siteOf(slug) : null) {
  return site ? (copies.get(key) ?? []).filter((c) => c.slug !== slug && c.site === site) : [];
}
export const copyWhere = (c) => (c.name ? `batch ${c.name} of ${c.ghRepo}` : `${c.ghRepo}'s standing batch`);

// Whether the named batch `name` is listed, readable, not finished, and not past its last promotion.
// `reads` ({ state(n), mergedAt(n) }, prState's and prMergedAt's shapes) is a caller's own PR reads.
export function liveBatch(name, reads = {}) {
  let b;
  try { b = listBatches().find((x) => x.name === name); } catch { return false; }
  const { q } = b ? peek(b) : {};
  return !!q && !finished(q, reads.state) && !promoted(q, reads);
}

// The live named batch on branch `branch`, where a ticket is admitted alone onto a feature base (intake.mjs
// admit --base, queue.mjs transfer --base): the one already running there, or one started there for it
// (batch.mjs start --no-epic) unless `mayStart` is false (`cannot` then says why not), named after the
// branch as slotFor names one and not yet handed to the supervisor. The branch must be on origin, and is fetched so its blockers are read against it. ->
// {name, queue, state, base, started, adopted} or {why}. One started here carries a start mark
// until the caller hands it over (clearStartMark) or settles it with settleStarted, which leaves the
// branch alone; one a cut-off run left unsupervised is taken over (adopted) on the same terms, and one a
// live run is still starting is refused.
export function batchOnBase(branch, { mayStart = true, cannot = '' } = {}) {
  const def = E.configValue('default-branch') || 'main';
  if (!branch || branch === def) return { why: `${branch || 'no branch'} is not a feature branch: --base names a branch other than the default branch ${def}` };
  const root = E.repoRoot();
  const ls = spawnSync('git', ['-C', root, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { encoding: 'utf8' });
  if (ls.status !== 0) return { why: `whether ${branch} is on origin could not be read (${String(ls.stderr || ls.error?.message || '').trim().split('\n').pop()})` };
  if (!ls.stdout.trim()) return { why: `${branch} is not on origin: push it, or name a branch that is` };
  spawnSync('git', ['-C', root, 'fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { stdio: 'ignore' });
  const on = listBatches().filter((b) => existsSync(b.queue)).map((b) => ({ b, ...peek(b) })).filter((x) => x.q?.base === branch);
  const live = on.find((x) => x.b.name && liveBatch(x.b.name));
  if (live) {
    if (live.q.supervised === true || (live.q.epic != null && live.q.epic !== '')) return { ...live.b, base: branch, started: false };
    // One a --base start left unsupervised: taken over while the start that made it is still running
    // would race its hand-over or its removal, so it is refused then; once that start has gone (cut off
    // before it handed over), this run takes it as its own, to hand over or take back.
    const m = startMark(live.b);
    if (m?.pid && m.pid !== process.pid && alive(m.pid)) return { why: `batch ${live.b.name} on ${branch} is being started by another run (pid ${m.pid}) and is not handed to the supervisor yet: try again once that run has finished` };
    markStart(live.b);
    return { ...live.b, base: branch, started: true, adopted: true };
  }
  if (on[0]) return { why: `${on[0].b.name ? `batch ${on[0].b.name}` : 'the standing batch'} is on ${branch}, ${on[0].b.name ? 'past its last promotion and waiting to be archived' : 'in the standing slot: move it to its own slot (move-batch.mjs)'}, so no batch is started there` };
  if (!mayStart) return { why: `no batch runs on ${branch}${cannot ? `, and ${cannot}` : ''}` };
  const slot = slotFor({ base: branch });
  if (slot.why) return { why: slot.why };
  const st = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'batch.mjs'), 'start', slot.name, branch, '--no-epic'], { encoding: 'utf8' });
  if (st.status !== 0) return { why: `${st.stderr}${st.stdout}`.trim().split('\n').pop().replace(/^batch: /, '') || `batch.mjs start exited ${st.status}` };
  const b = listBatches().find((x) => x.name === slot.name);
  if (!b) return { why: `batch ${slot.name} was started on ${branch} but is not listed` };
  markStart(b);
  return { ...b, base: branch, started: true };
}
// The start mark: in a batch's state ({pid, at}) from its start until it is handed to the supervisor, so
// a start cut off in between (the supervisor's intake timeout, a killed run) leaves it behind by a pid
// that has exited. What becomes of a cut-off one (epic-plan.mjs clearAbandoned) follows from whose start
// it was, which its queue says: an epic's feature batch (epic-plan.mjs startEpic) names its epic, and is
// discarded with the branch and children its start brought; one batchOnBase started or took over names
// none, and is never discarded, since its ticket and its branch were there before it (settleStarted).
const START_MARK = 'epic-start.json';
export function markStart(b) {
  mkdirSync(b.state, { recursive: true });
  writeFileSync(join(b.state, START_MARK), `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`);
}
// That mark, or null where the batch carries none that can be read.
export function startMark(b) { try { return JSON.parse(readFileSync(join(b.state, START_MARK), 'utf8')); } catch { return null; } }
// Clears it once the batch is handed to the supervisor.
export function clearStartMark(b) { if (b?.state) rmSync(join(b.state, START_MARK), { force: true }); }
// Settles a batch batchOnBase started or took over that is not handed over with a ticket of this run's:
// one the run admitted nothing into, and one a cut-off --base start left behind. One that holds a ticket
// (admitted or moved in before the cut-off) is handed to the supervisor rather than left to none; one
// that holds none is taken back, its queue and state folders removed. Its branch was there before it and
// stays. -> {handed: [keys]}, {removed: true}, or {why} with nothing changed.
export function settleStarted(b) {
  let q;
  try { q = readQueue(b.queue); } catch (e) { return { why: `its queue cannot be read (${e.message})` }; }
  const keys = Object.keys(q.tickets ?? {});
  if (keys.length) {
    const h = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'queue.mjs'), 'set-batch', 'supervised=true'], { encoding: 'utf8', env: batchEnv(b) });
    if (h.status !== 0) return { why: `${h.stderr}${h.stdout}`.trim().split('\n').pop().replace(/^queue: /, '') || `queue.mjs set-batch exited ${h.status}` };
    clearStartMark(b);
    return { handed: keys };
  }
  rmSync(dirname(b.queue), { recursive: true, force: true });
  rmSync(b.state, { recursive: true, force: true });
  return { removed: true };
}

// The feature batch of the epic that triage record `rec` names, when it is listed but its last
// promotion has merged: {batch, pr}, or null. Its children go to the standing batch.
export function promotedEpicBatch(rec) {
  const epic = rec?.epic?.key;
  if (!epic) return null;
  let b;
  try { b = listBatches().find((x) => x.name === epic); } catch { return null; }
  const { q } = b ? peek(b) : {};
  return q && promoted(q) ? { batch: epic, pr: q.promotion.pr } : null;
}

// The sibling epic batch holding `key`: another named batch of the repo than the one whose queue is
// `own`, whose queue names an epic, that is not finished and not past its last promotion, and that has
// `key` as a row of its own. A ticket there merges to that epic's base, so it reaches any other base only
// through the default branch. -> { name, epic, base }, or null. Never throws: one unreadable queue is
// no sibling, and outside a repo there are none.
export function siblingEpicBatch(key, own = E.queueFile()) {
  let batches;
  try { batches = listBatches().filter((b) => b.name && resolve(b.queue) !== resolve(own) && existsSync(b.queue)); } catch { return null; }
  for (const b of batches) {
    const { q } = peek(b);
    if (!q?.epic || !q.tickets || !Object.hasOwn(q.tickets, key) || 'carried_from' in q.tickets[key]) continue;
    if (finished(q) || promoted(q)) continue;
    return { name: b.name, epic: String(q.epic), base: q.base ?? null };
  }
  return null;
}

// Why `key` may not join the batch whose queue is `own`, or null: another unfinished batch holds it
// (`held` then names that batch, its state directory and the ticket's state there), a batch of another
// configured repo has it queued (`repo` then names that repo), or its triage record `rec` names an epic whose feature batch is unfinished and not past its last
// promotion. -> {batch, why},
// with `epic` set to that epic for its child, and `unreadable` set when another batch's queue cannot be
// read, so the key cannot be checked. Never
// throws: callers check one key of many. Outside a repo there are no batches to list.
// One another ticket's PR closed (closedByOther) is held there only where no batch has it at work, and
// not at all with `startOver`, which an admit starting it over passes.
export function belongsElsewhere(key, rec = null, own = E.queueFile(), { startOver = false } = {}) {
  let others;
  try { others = listBatches().filter((b) => resolve(b.queue) !== resolve(own) && existsSync(b.queue)); } catch { return null; }
  const read = others.map((b) => ({ b, ...peek(b) }));
  const bad = read.find((x) => x.unreadable);
  if (bad) return { batch: label(bad.b), unreadable: true, why: `${key} cannot be checked against ${where(bad.b)}, whose queue cannot be read (${bad.unreadable})` };
  const live = read.filter((x) => !finished(x.q));
  const holding = live.filter((x) => x.q.tickets?.[key]);
  const held = holding.find((x) => closedByOther(x.q.tickets[key]) == null) ?? (startOver ? null : holding[0]);
  if (held) {
    const move = `if it belongs elsewhere, move it from /desk-needs-you once it is parked or stopped (move "<batch>")`;
    const t = held.q.tickets[key];
    return { batch: label(held.b), held: { name: held.b.name, state: held.b.state, ticket: t.state, done_by: closedByOther(t) },
      why: `${key} is in ${where(held.b)}: a ticket is in one batch at most; ${move}` };
  }
  // A ticket is queued in one repo at most. The repo handing it here (DESK_ADMIT_FROM, admitInRepo)
  // drops its own copy once this admit is made.
  let slug = null;
  try { slug = E.repoSlug(); } catch { /* outside a repo: no Jira site to match a key on */ }
  const there = slug && copiesElsewhere(key, slug, queuedCopies(), siteFrom(E.configValue)).find((c) => c.slug !== process.env.DESK_ADMIT_FROM);
  if (there) {
    return { batch: `${there.ghRepo}:${label(there)}`, repo: there.ghRepo,
      why: `${key} is already queued in ${copyWhere(there)} (${there.t.state}): a ticket is queued in one repo at most; if it belongs here, drop it there first (queue.mjs drop ${key}, in ${there.ghRepo}'s checkout)` };
  }
  // A child of another epic moved into this queue to sit behind its blocker (queue.mjs transfer
  // --sibling), or to land on the default branch first (--main-first), belongs here, while its own
  // epic's batch still runs.
  const movedIn = existsSync(own) ? peek({ queue: own }).q?.tickets?.[key]?.moved_from : null;
  if (movedIn?.sibling || movedIn?.main_first) return null;
  const epic = rec?.epic?.key;
  const feature = epic && live.find((x) => x.b.name === epic && !promoted(x.q));
  if (feature) return { batch: epic, epic, why: `${key} is a child of epic ${epic}, whose feature batch ${epic} is running: it joins that batch, never another` };
  return null;
}
