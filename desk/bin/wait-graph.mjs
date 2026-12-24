// One read-only graph of what waits on what, across every batch of every repo: each ticket that keeps
// holds (holdsKept) has an edge to each blocker it still waits on, resolved by key to that blocker's
// ticket in its own batch first, then in another batch of its repo, then (a tracker key only, which
// names one ticket everywhere) in any batch, else to a node outside every batch. An edge within a batch
// ends once its blocker is through (blockerThrough); one to another batch lasts while the hold does,
// since the pass lifts it only once the code is on this batch's base. Following edges to where they
// end gives the roots: each with the held
// tickets behind it, who owns its next move, and whether it is dead (post-launch, or put off by the
// person), so nothing will clear it soon. Each node keeps its park's condition (clears_when). A cycle
// with no way out has no root; `cycles` lists those across batches or through a condition edge.
//
// Read only: the pass logs it against its NOTIFY line (compareLine) and each cycle once (reportCycles,
// which keeps only its own markers), and desk-q's hold view reads its walks (queueGraph). buildGraph is
// pure; loadBatches reads every batch from disk for it.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import * as E from './desk-env.mjs';
import {
  blockerThrough,
  childDone,
  designHold,
  designParkUrls,
  epicBatch,
  epicHolders,
  holdsKept,
  isHeld,
  needsSession,
  openTicketPrs,
  ownPr,
  parkKind,
  promotedAt,
  prStatusOf,
  readQueueSeen,
  readTriageSeen,
  settlesByScript,
} from './batch-state.mjs';
import { fixTriesLeft, prInConflict, repoGate, reviewTriesSpent } from './fix-tries.mjs';
import { evaluateGate } from './gate.mjs';
import { archiveMarker, listBatches, recordedPromotion } from './batches.mjs';
import { batchSkip } from './driver-sweep.mjs';
import { describeCond, restating } from './clears-when.mjs';
import { blockersOf } from './queue-states.mjs';
import { lookup, notNowPath, readRegister } from './not-now.mjs';
import { ownerOf as roleOwner, peopleRows, personName, stepRole } from './route-step.mjs';
import { strongGroups } from './spawn-order.mjs';
import { DESK_STEP_KINDS } from './step-label.mjs';
import { beatSeen, liveBeat, repoCap } from './borrow.mjs';
import { NOBODY, groupOf, heldAsks, holdContext, liveSessions, prRow, prWhy, shownState, worktreeBusy } from './desk-q-model.mjs';
import { passLineSeen } from './desk-q-seen.mjs';
import { rowPutOff } from './needs-you.mjs';
import { ADMIT_FILE, admitCandidatesOn, slotCandidatesOn } from './candidates.mjs';
import { intakeQuery } from './intake.mjs';

// Intake's register in a standing slot's state folder (intake.mjs intakePath).
const INTAKE_FILE = 'intake.json';
// A Launch Priority value or a label naming post-launch.
const POST_LAUNCH = /\bpost[\s_-]?launch\b/i;
// Park kinds desk clears by itself: a date, or a step desk runs.
const DESK_KINDS = ['date', ...DESK_STEP_KINDS];
// A tracker key (PROJ-123) names one ticket in every repo; an issue-<n> or a work id only within its own.
const TRACKER_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

const OUTSIDE = '';
const idOf = (batch, key) => `${batch}\t${key}`;

// batches: [{ repo, batch, stateDir, q, register?: Map of not-now entries, triage?: (key) => record | null }].
// `person`: the person's name as the tracker shows it, so an outside root assigned to them is theirs.
// `prWhy(r, t)`: why a done ticket's open PR needs the person, or null (desk-q-model.mjs prWhy).
// -> { nodes: Map(id -> node), edges: [typed edge] (typedEdges), roots: [root], edgeRoots: [root of the
// typed edges] (edgeRootsOf), unexplained: [row with no typed edge] (unexplainedOf), cycles: [cycle]
// (cyclesOf), rootsFrom(q, keys), reaches(q, from, key) }
// `rows: false`: no ticket's desk-q row is read (rowKey), for a graph read only for its walks.
// A root: { id, key, repo, batch, outside, owner, dead, behind: Set of held node ids, count }. `roots`
// and the walks read `waits` alone; the typed edges stand beside them.
export function buildGraph(batches, { person = null, prWhy = null, rows = true } = {}) {
  const nodes = new Map();
  const where = new Map(); // key -> [ids], in batch order
  for (const b of batches) {
    for (const [key, t] of Object.entries(b.q?.tickets ?? {})) {
      const id = idOf(b.stateDir, key);
      nodes.set(id, { id, key, repo: b.repo, batch: b.batch, stateDir: b.stateDir, t, b, waits: [], condition: t?.park?.clears_when ?? null });
      where.set(key, [...(where.get(key) ?? []), id]);
    }
  }
  const byState = new Map(batches.map((b) => [b.stateDir, b]));
  // A key as seen from the batch at `stateDir`: its own ticket there (an archived one included, which
  // the queue's tickets read through to), else the first batch of its repo holding it live, else (a
  // tracker key only) the first of any repo, else outside: one node per tracker key, one per repo for
  // any other key.
  const resolveKey = (stateDir, key) => {
    const own = idOf(stateDir, key);
    if (nodes.has(own)) return own;
    const b = byState.get(stateDir);
    const archived = b?.q?.tickets?.[key];
    if (archived) {
      nodes.set(own, { id: own, key, repo: b.repo, batch: b.batch, stateDir, t: archived, b, waits: [], condition: null });
      return own;
    }
    const shared = TRACKER_KEY.test(key);
    const ids = where.get(key) ?? [];
    const other = ids.find((id) => nodes.get(id).repo === b?.repo) ?? (shared ? ids[0] : undefined);
    if (other) return other;
    const out = idOf(shared ? OUTSIDE : `${OUTSIDE}${b?.repo ?? ''}\t`, key);
    if (!nodes.has(out)) nodes.set(out, { id: out, key, repo: shared ? null : b?.repo ?? null, outside: true, waits: [], condition: null, seenFrom: [] });
    return out;
  };
  for (const n of [...nodes.values()]) {
    if (!holdsKept(n.t)) continue;
    n.waits = blockersOf(n.t).map((k) => resolveKey(n.stateDir, k))
      .filter((id) => nodes.get(id).stateDir !== n.stateDir || !blockerThrough(nodes.get(id).t));
    for (const w of n.waits) if (nodes.get(w).outside) nodes.get(w).seenFrom.push(n);
  }
  // Condition edges: a parked ticket whose condition is another ticket done, or a PR a batched ticket
  // owns merged, waits on that ticket too. Roots leave them out (a pass settles the park itself), but
  // a cycle through one never clears, so cycles read them.
  for (const n of [...nodes.values()]) {
    if (n.outside || n.t?.state !== 'parked') continue;
    const c = n.condition;
    let to = [];
    if (c?.kind === 'ticket-done' && c.ticket) to = [resolveKey(n.stateDir, c.ticket)];
    else if (c?.kind === 'pr-merged' && c.pr != null) {
      const repo = c.repo ? E.slugOf(String(c.repo)) : String(n.repo ?? '').toLowerCase();
      to = [...nodes.values()].filter((m) => !m.outside && String(m.repo ?? '').toLowerCase() === repo
        && [ownPr(m.t), m.t?.result?.pr].some((p) => p != null && Number(p) === Number(c.pr))).map((m) => m.id);
    }
    n.conds = [...new Set(to)].filter((id) => id !== n.id && !blockerThrough(nodes.get(id).t));
  }
  const { edges, standIn, promotion } = typedEdges(nodes, batches, { person, prWhy, rows });

  const memo = new Map();
  // The ids a chain of waits from `start` ends at, each id read once, so a dense graph stays linear.
  // Those in `seen` to begin with are never roots. With `lifts(from, to)`, an edge it lifts is no wait.
  const ends = (start, seen = new Set(), lifts = null) => {
    const roots = new Set();
    for (let edge = start; edge.length;) {
      const next = [];
      for (const id of edge) {
        if (seen.has(id)) continue;
        seen.add(id);
        const from = nodes.get(id);
        const w = (from?.waits ?? []).filter((to) => !lifts?.(from, nodes.get(to)));
        if (w.length) next.push(...w); else roots.add(id);
      }
      edge = next;
    }
    return roots;
  };
  const rootsOf = (id) => {
    if (!memo.has(id)) memo.set(id, ends(nodes.get(id)?.waits ?? []));
    return memo.get(id);
  };

  // Read on first use: desk-q's walks within one queue never need them.
  let roots = null;
  const allRoots = () => {
    const rootMap = new Map();
    for (const n of [...nodes.values()]) {
      if (!n.waits.length) continue;
      for (const r of rootsOf(n.id)) {
        if (!rootMap.has(r)) rootMap.set(r, rootOf(nodes.get(r), batches, person, prWhy));
        rootMap.get(r).behind.add(n.id);
      }
    }
    return [...rootMap.values()].map((r) => ({ ...r, count: r.behind.size })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  };

  // Who moves next on node `n`: { owner, outside } (ownerOf).
  const ownerAt = (n) => ({ owner: ownerOf(n, batches, person, prWhy), outside: !!n.outside });

  let cycles = null, edgeRoots = null, unexplained = null;
  return {
    nodes,
    edges,
    get roots() { return (roots ??= allRoots()); },
    get edgeRoots() { return (edgeRoots ??= edgeRootsOf(nodes)); },
    get unexplained() { return (unexplained ??= unexplainedOf(nodes)); },
    get cycles() { return (cycles ??= cyclesOf(nodes)); },
    // The keys a chain of waits from `keys` in queue `q`'s batch ends at, never `self`.
    rootsFrom: (q, keys, self = null) => {
      const s = stateOfQ(batches, q);
      return new Set([...ends(keys.map((k) => resolveKey(s, k)), new Set(self == null ? [] : [idOf(s, self)]))].map((id) => nodes.get(id).key));
    },
    // Who moves next on the node `key` names from the batch at `stateDir`: { owner, outside } (ownerOf).
    ownerFrom: (stateDir, key) => ownerAt(nodes.get(resolveKey(stateDir, key))),
    // The dead roots a chain of waits from `keys` in the batch at `stateDir` ends at, as roots are listed:
    // a ticket not yet in the batch reads them so before it is admitted. `entries` are its own triage
    // record's blockers, which name an outside blocker's priority and labels as a held ticket's would.
    // A blocker of its own batch already through is no wait, as buildGraph reads a held ticket's edges.
    // `lifts(from, to, owner)` says whether the pass lifts the hold of `from` (null: the ticket not yet in
    // the batch) on node `to`, whose { owner, outside } is `owner()`; it is asked at every edge of the walk,
    // so a hold the pass lifts is no wait at the first hop or behind a ticket already held.
    deadFrom: (stateDir, keys, entries = [], { lifts = null } = {}) => {
      const lift = lifts && ((from, to) => lifts(from, to, () => ownerAt(to)));
      return [...ends(keys.map((k) => resolveKey(stateDir, k))
        .filter((id) => nodes.get(id).stateDir !== stateDir || !blockerThrough(nodes.get(id).t))
        .filter((id) => !lift?.(null, nodes.get(id))), new Set(), lift)].flatMap((id) => {
        const n = nodes.get(id);
        const dead = deadOf(n, batches, (Array.isArray(entries) ? entries : []).filter((e) => e?.key === n.key));
        return dead ? [{ ...rootOf(n, batches, person, prWhy), dead }] : [];
      });
    },
    // What a wait of ticket node `n` on `key` ends at, as its holds are resolved: { to, kind: 'on-base' for
    // the epic, or the feature batch's open promotion PR, that takes the key to `n`'s base, else 'blocks' for
    // its own node, blocker: that own node, whichever it ends at }. The node is made where
    // no hold named it, and `n` is kept on it as one that waits for it (`seenFrom`).
    waitOn: (n, key) => {
      const m = nodes.get(resolveKey(n.stateDir, key));
      m.kind ??= m.outside ? 'outside' : 'ticket';
      m.edges ??= [];
      if (!(m.seenFrom ??= []).includes(n)) m.seenFrom.push(n);
      const pr = promotion(n, m), { to, kind } = pr ? { to: pr.id, kind: 'on-base' } : standIn(n, m);
      return { to, kind, blocker: m };
    },
    // Whether following waits from `from` in queue `q`'s batch reaches `key` there.
    reaches: (q, from, key) => {
      if (from === key) return true;
      const s = stateOfQ(batches, q);
      const target = idOf(s, key);
      const seen = new Set();
      const walk = (id) => {
        if (id === target) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        return (nodes.get(id)?.waits ?? []).some(walk);
      };
      return walk(resolveKey(s, from));
    },
  };
}
const stateOfQ = (batches, q) => batches.find((b) => b.q === q)?.stateDir ?? OUTSIDE;

// ---- typed edges -------------------------------------------------------------------------------
// Beside the waits the walks above read, which they leave as they are, every node gets `edges`: each
// { from, to, kind, source, since, ... } names what it waits on, why, the file that says so and when the
// wait began (where the file keeps no time for it, the file's own last write; null only where neither is
// known, a batch built in memory). The kinds:
//   blocks      a hold on a key, as `waits` has it (`key`)
//   on-base     a hold that waits for a key to reach the holder's base, which only an epic batch's epic
//               PR takes there: a sibling merged into an epic base not yet promoted, the epic's own key,
//               or a child parked on a commit already on the epic base (promotion_wait); to the epic node
//   epic-merge  an epic node waits on its open epic PR, or, before one is open, on each child holding it
//   pr-state    a done ticket waits on its open PR; `states` names what stops it merging: draft, red,
//               conflict, behind (its base), review-tries or fix-tries (spent), none while it is mergeable
//   driver      an unmerged PR of a batch (a ticket's, one no ticket owns, or the batch's own epic or
//               promotion PR) waits on the batch's merge driver while that driver is dead or archived
//   condition   a parked ticket waits on the ticket its condition names done, or owns the PR it names
//   design      a ticket parked on a design no worker can read (designHold) waits on its repo's design
//               node, which a session with the artifact clears (`urls`: the designs it names)
//   person      a ticket desk-q lists under Needs you (rowKey: parked on someone, failed, queued but not
//               admitted, a stalled handoff, stuck behind tickets outside the batch, held with a triage
//               question or a hold only the person lifts, its worktree in use), whatever else holds it,
//               or one in another row parked on someone with nothing else to wait on, or holding an
//               approval only relayed, waits on the person who acts: the §4 People row its step's role
//               names (route-step.mjs stepRole), else the person (`role`, `why`); a done ticket's open PR
//               that needs the person (prWhy, by the batch's hold context) waits on them too, and a done
//               ticket whose PR was closed unmerged waits on them itself
//   session     such a ticket whose step only an interactive session takes (needsSession)
//   put-off     a row or PR that is put off, whatever its kind (offOf), waits on the owner the put-off
//               names (`by`), else the person, in place of its person or session edge, whose `why` it
//               keeps; its source is the not-now register. A design park put off keeps its design edge
//               beside it (`why` design)
//   relay       a ticket approved (`approved`) where the approval only came relayed from another session
//               (`approved_relayed_from`) waits on that session, and on the person for their own
//   health      each ready ticket (queued or triaged) of a repo waits on each check holding new spawns
//               in the newest health.json of its batches (`holding`), since that check began failing
//   backlog     a repo's free slot (fewer tickets of its batches running or able to start than its `cap`)
//               waits on its backlog where its last intake run and the pass's last free-slot admit
//               admitted none of their candidates (`reasons`: each one's key, outcome and why,
//               repoRefusals), or found none
// Needs-you items that are no ticket's row (a step, a check after merge, an ask of a batch or repo) have
// no node: needs-you.mjs builds them from the queues and this graph (deadRootItems), and the tickets
// they hold have their own edges here.
// Typed nodes: `pr:<repo>#<n>`, `epic:<repo>:<batch>` and `driver:<repo>:<batch>` (`standing` for the
// standing batch), `design:<repo>`, `person:<name>`, `session:<repo>`, `relay:<session>`,
// `health:<repo>:<check>`, `slot:<repo>` and `backlog:<repo>`, each with its `kind`; a ticket node's kind
// is ticket, or outside.
// A batch may carry `queue` (its queue.json, each edge's source) and `queueAt` (that file's last write),
// `driver` ({ state: dead | archived, source, since }, driverState), `gate` ({ required, advisory,
// levers }: §4 Required and Advisory checks and §3b levers, as desk-q-model.mjs prNeed reads them),
// `people` (§4 People rows by role, route-step.mjs peopleRows) and `me` (the person's name),
// `health` (its health.json) and `healthFile`, `intake` (its intake.json) and `intakeFile`, `admit` (its
// candidate-admit.json) and `admitFile`, `cap` (its repo's §3b worker cap; 1 without one), and `ctx` (its hold context, desk-q-model.mjs holdContext, by
// which desk-q sorts its tickets into rows; without one a ticket's row is read as if nothing moved the
// batch, NOBODY).
const EPIC_ID = (b) => `epic:${b.repo ?? ''}:${b.batch ?? 'standing'}`;
const qSource = (b) => b?.queue ?? null;
// When ticket `t` of batch `b` began to wait: its park's start, else its last change, else when it was added.
const startOf = (t, b) => t?.park?.since ?? t?.updated_at ?? t?.added_at ?? b?.queueAt ?? null;
// Batch queue `q`'s epic or promotion PR while the queue does not record it merged, as { pr, at: when it was
// recorded }, else null. Its `since` is the merge of the one before it, never this one's start.
const openPromotion = (q) => (q?.promotion?.pr != null && !recordedPromotion(q) ? q.promotion : null);

// What stops done ticket `t`'s open PR (status `ps`) merging, as pr-state edges name it. Red and the fix
// tries are read as prNeed reads them, from `gate` (a batch's `gate`).
export function prStates(t, ps, gate = {}) {
  const read = evaluateGate(ps.checks ?? [], { required: gate.required ?? [], advisory: gate.advisory ?? [], untriggered: ps.untriggered ?? {} });
  return [
    ps.isDraft === true && 'draft',
    read.failing.length > 0 && 'red',
    prInConflict(ps) && 'conflict',
    ps.mergeState === 'BEHIND' && 'behind',
    reviewTriesSpent(t.fix_tries) && 'review-tries',
    !fixTriesLeft(t, gate.levers ?? null) && 'fix-tries',
  ].filter(Boolean);
}

// Adds the typed nodes to `nodes` and every node's `edges`; returns { edges: every edge, in a stable order,
// standIn(n, m): what ticket node `n`'s hold on node `m` waits on, as { to, kind, since? }, promotion(n, m):
// the feature batch's open promotion PR that takes `m` to `n`'s base, or null }.
function typedEdges(nodes, batches, { person = null, prWhy = null, rows = true } = {}) {
  const tickets = [...nodes.values()];
  for (const n of tickets) { n.kind = n.outside ? 'outside' : 'ticket'; n.edges = []; }
  const all = [], seen = new Set();
  const add = (from, e) => {
    const sig = `${from.id}\n${e.to}\n${e.kind}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    const edge = { from: from.id, ...e };
    from.edges.push(edge);
    all.push(edge);
  };
  const typed = (id, node) => { if (!nodes.has(id)) nodes.set(id, { id, waits: [], edges: [], condition: null, ...node }); return nodes.get(id); };
  const prNode = (b, n) => typed(`pr:${b.repo ?? ''}#${n}`, { kind: 'pr', key: `#${n}`, repo: b.repo ?? null, batch: b.batch ?? null, pr: Number(n) });
  const epicNode = (b) => {
    const id = EPIC_ID(b);
    if (nodes.has(id)) return nodes.get(id);
    const node = typed(id, { kind: 'epic', key: b.q.epic, repo: b.repo ?? null, batch: b.batch ?? null, base: b.q.base });
    const p = openPromotion(b.q);
    if (p) add(node, { to: prNode(b, p.pr).id, kind: 'epic-merge', source: qSource(b), since: p.at ?? b.queueAt ?? null, pr: Number(p.pr) });
    else {
      for (const h of epicHolders(b.q)) {
        const to = idOf(b.stateDir, h.key);
        if (nodes.has(to)) add(node, { to, kind: 'epic-merge', source: qSource(b), since: startOf(nodes.get(to).t, b), key: h.key, why: h.why });
      }
    }
    return node;
  };
  const epics = batches.filter((b) => epicBatch(b.q));
  // The epic batch whose epic key `key` is, as seen from a ticket of repo `repo`.
  const epicOfKey = (key, repo) => epics.find((b) => b.q.epic === key && (b.repo === repo || TRACKER_KEY.test(key)));
  // Whether held ticket `n`'s blocker `m` is through in another batch whose epic or promotion PR has not
  // yet taken it to the base `n` waits for it on.
  const unpromoted = (n, m) => !m.outside && m.stateDir !== n.stateDir && childDone(m.t) && !!m.t.merged_at
    && promotedAt(m.b?.q, m.t) == null && m.b?.q?.base !== n.b?.q?.base;
  const offBase = (n, m) => epicBatch(m.b?.q) && unpromoted(n, m);
  // The open promotion PR's node that takes `m` there from a feature batch's base, or null.
  const promotion = (n, m) => {
    const p = m.b?.q?.feature === true && unpromoted(n, m) ? openPromotion(m.b.q) : null;
    return p ? prNode(m.b, p.pr) : null;
  };
  const standIn = (n, m) => {
    const e = epicOfKey(m.key, n.repo);
    if (e) return { to: epicNode(e).id, kind: 'on-base' };
    return offBase(n, m) ? { to: epicNode(m.b).id, kind: 'on-base', since: m.t.merged_at } : { to: m.id, kind: 'blocks' };
  };
  const prsOf = new Map();
  for (const n of tickets) {
    if (n.outside) continue;
    const t = n.t, src = qSource(n.b);
    for (const w of n.waits) {
      const m = nodes.get(w);
      const { to, kind, since = startOf(t, n.b) } = standIn(n, m);
      add(n, { to, kind, source: src, since, key: m.key });
    }
    const c = t?.state === 'parked' ? t.park?.clears_when : null;
    if (t?.promotion_wait != null && epicBatch(n.b?.q) && c?.kind === 'commit-on' && String(c.sha) === String(t.promotion_wait)) {
      add(n, { to: epicNode(n.b).id, kind: 'on-base', source: src, since: startOf(t, n.b), sha: String(c.sha) });
    }
    const ps = prStatusOf(t);
    if (ps?.state === 'OPEN') {
      const pr = prNode(n.b, t.result.pr);
      add(n, { to: pr.id, kind: 'pr-state', source: src, since: ps.head_at ?? ps.at ?? n.b?.queueAt ?? null, pr: pr.pr, states: prStates(t, ps, n.b?.gate) });
      prsOf.set(n.b, [...(prsOf.get(n.b) ?? []), pr]);
    }
  }
  for (const b of batches) {
    const d = b.driver;
    if (!['dead', 'archived'].includes(d?.state)) continue;
    // Every PR its driver sees through that the queue does not record merged: each ticket's, whatever the
    // ticket's state (openTicketPrs reads no new PR of one that merged before, which its pr-state edge
    // has), those no ticket owns, and the batch's own epic or promotion PR.
    const listed = [...openTicketPrs([b.q]), ...(b.q?.ticketless_prs ?? []).map((p) => p?.pr), openPromotion(b.q)?.pr].filter((n) => n != null);
    const prs = [...(prsOf.get(b) ?? []), ...listed.map((n) => prNode(b, n))];
    if (!prs.length) continue;
    const driver = typed(`driver:${b.repo ?? ''}:${b.batch ?? 'standing'}`, { kind: 'driver', key: `driver ${b.batch ?? 'standing'}`, repo: b.repo ?? null, batch: b.batch ?? null, state: d.state });
    for (const pr of prs) add(pr, { to: driver.id, kind: 'driver', source: d.source ?? null, since: d.since ?? null, state: d.state });
  }
  holdEdges(tickets, batches, { add, typed, prNode, person, prWhy, rows });
  return { edges: all.sort((a, b) => a.from.localeCompare(b.from) || a.kind.localeCompare(b.kind) || a.to.localeCompare(b.to)), standIn, promotion };
}

// States a ticket waits for a worker in, and those that keep a repo's slot busy, unless its row says its
// worker has finished or gone, or that it needs someone before it can start.
const READY = ['queued', 'triaged'];
const BUSY = [...READY, 'running'];

// The edges to whoever or whatever holds a ticket other than another ticket or PR: design, condition,
// person, session, put-off, relay, health and backlog (typedEdges lists each).
function holdEdges(tickets, batches, { add, typed, prNode, person, prWhy, rows }) {
  const meOf = (b) => b?.me ?? person ?? 'you';
  const personNode = (name) => typed(`person:${name}`, { kind: 'person', key: name, repo: null, batch: null });
  // Who takes ticket `n`'s parked step: the §4 People row of the role it needs, else the person.
  const actor = (n) => {
    const people = n.b?.people ?? {}, me = n.b?.me ?? person;
    const role = stepRole({ needsRole: n.t.park?.needs_role ?? null, text: n.t.park?.question ?? '', people, me });
    const o = role ? roleOwner(role, people, { me }) : null;
    return o ? { name: o.name, role: o.role } : { name: meOf(n.b), role: 'you' };
  };
  const vacant = new Set(); // ids of tickets in a BUSY state that keep no slot busy
  for (const n of tickets) {
    if (n.outside || !n.t) continue;
    const t = n.t, b = n.b, src = qSource(b), since = startOf(t, b);
    const q = String(t.park?.question ?? '');
    // The row desk-q lists it in, and its put-off.
    const k = rows ? rowKey(n) : null, needs = groupOf(k) === 'needs';
    const off = offOf(n, k);
    n.row = needs ? (off ? 'Put off' : 'Needs you') : groupOf(k) === 'waiting' ? 'Waiting' : null;
    if (needs || k === 'finishing') vacant.add(n.id);
    const why = () => (needs ? needsWhy(t, k) : t.state);
    const putOff = (from, at, asks) => add(from, { to: personNode(off.by ?? meOf(b)).id, kind: 'put-off', source: b?.registerFile ?? src, since: off.at ?? at, by: off.by, why: asks });
    if (t.state === 'parked' && designHold(q)) {
      const urls = designParkUrls(q) ?? [];
      const d = typed(`design:${n.repo ?? ''}`, { kind: 'design', key: `designs${n.repo ? ` ${n.repo}` : ''}`, repo: n.repo ?? null, batch: null, actor: 'session', urls: [] });
      for (const u of urls) if (!d.urls.includes(u)) d.urls.push(u);
      add(n, { to: d.id, kind: 'design', source: src, since, urls });
      if (off) putOff(n, since, 'design');
      continue;
    }
    for (const c of n.conds ?? []) add(n, { to: c, kind: 'condition', source: src, since, condition: t.park?.clears_when?.kind ?? null });
    const from = t.approved === true && typeof t.approved_relayed_from === 'string' ? t.approved_relayed_from.trim() : '';
    if (from) {
      n.approval = 'relayed';
      const at = t.approved_at ?? since;
      add(n, { to: typed(`relay:${from}`, { kind: 'session', key: from, repo: null, batch: null, relay: true }).id, kind: 'relay', source: src, since: at });
      add(n, { to: personNode(meOf(b)).id, kind: 'person', source: src, since: at, role: 'you', why: 'approval' });
    }
    const ps = prStatusOf(t);
    // An open PR waits on the person itself, by the same context desk-q reads it with.
    if (t.state === 'done' && ps?.state === 'OPEN') {
      const pr = prNode(b, t.result.pr), at = ps.head_at ?? ps.at ?? b?.queueAt ?? null;
      if (off) putOff(pr, at, 'pr');
      else if (prWhy?.({ q: b?.q, ctx: b?.ctx }, t)) add(pr, { to: personNode(meOf(b)).id, kind: 'person', source: src, since: at, role: 'you', why: 'pr' });
      continue;
    }
    // A Needs-you row waits on whoever acts, whatever else holds it; a parked or failed ticket in another
    // row does only with nothing else to wait on, as a held one with nothing left is the pass's to
    // release and one with waits is explained by them.
    if (!needs && (!['parked', 'failed'].includes(t.state) || n.edges.length || n.waits.length || isHeld(t))) continue;
    if (off) { putOff(n, since, why()); continue; }
    if (!needs && ownerOf(n, batches, person, prWhy) !== 'person') continue;
    if (n.edges.some((e) => e.kind === 'person')) continue;
    if (t.state === 'parked' && needsSession(t)) {
      add(n, { to: typed(`session:${n.repo ?? ''}`, { kind: 'session', key: 'an interactive session', repo: n.repo ?? null, batch: null }).id, kind: 'session', source: src, since });
      continue;
    }
    const a = actor(n);
    add(n, { to: personNode(a.name).id, kind: 'person', source: src, since, role: a.role, why: why() });
  }

  const byRepo = new Map();
  for (const b of batches) byRepo.set(b.repo ?? '', [...(byRepo.get(b.repo ?? '') ?? []), b]);
  for (const [repo, bs] of byRepo) {
    const mine = tickets.filter((n) => !n.outside && n.t && (n.repo ?? '') === repo);
    // The repo's newest health record across its batches, as desk-ui-health reads it: an older batch's
    // record may still hold a check that has passed since.
    const hb = bs.filter((b) => Number.isFinite(Date.parse(b.health?.at ?? ''))).sort((a, b) => Date.parse(b.health.at) - Date.parse(a.health.at))[0];
    const rec = hb?.health;
    for (const id of new Set(Array.isArray(rec?.holding) ? rec.holding.filter((x) => typeof x === 'string') : [])) {
      const h = typed(`health:${repo}:${id}`, { kind: 'health', key: `health ${id}`, repo: repo || null, batch: null, check: id, fix: rec.fixes?.[id] ?? null });
      for (const n of mine) if (READY.includes(n.t.state)) add(n, { to: h.id, kind: 'health', source: hb.healthFile ?? null, since: rec.since?.[id] ?? rec.at, check: id });
    }
    if (mine.filter((n) => BUSY.includes(n.t.state) && !vacant.has(n.id)).length >= Math.max(...bs.map((b) => b.cap ?? 1))) continue;
    const refused = repoRefusals(bs);
    if (!refused) continue;
    const { at: last, source, reasons } = refused;
    const slot = typed(`slot:${repo}`, { kind: 'slot', key: `free slot${repo ? ` ${repo}` : ''}`, repo: repo || null, batch: null });
    const backlog = typed(`backlog:${repo}`, { kind: 'backlog', key: `backlog${repo ? ` ${repo}` : ''}`, repo: repo || null, batch: null, reasons });
    add(slot, { to: backlog.id, kind: 'backlog', source, since: last, reasons });
  }
}

// What the last runs that fill a free slot of the repo with batches `bs` refused: intake's (`intake`) and
// the pass's own free-slot admit's (`admit`), as { at, source: the newest run's file, reasons }, or null
// where neither is recorded or the newest admitted a ticket. An older run that admitted one is left out.
// A ticket both refused is listed once, by the newer, and one in a batch of the repo since is refused no longer.
function repoRefusals(bs) {
  const runs = bs.flatMap((b) => [{ run: intakeRefusals(b.intake), source: b.intakeFile ?? null }, { run: admitRefusals(b.admit), source: b.admitFile ?? null }])
    .filter((x) => x.run).sort((a, b) => Date.parse(b.run.at) - Date.parse(a.run.at));
  if (!runs.length || runs[0].run.admitted) return null;
  const reasons = new Map();
  for (const r of runs.filter((x) => !x.run.admitted).flatMap((x) => x.run.reasons)) {
    if (!reasons.has(r.key) && !bs.some((b) => b.q?.tickets?.[r.key])) reasons.set(r.key, r);
  }
  return { at: runs[0].run.at, source: runs[0].source, reasons: [...reasons.values()] };
}

// What the pass's last free-slot admit `run` (candidate-admit.json, candidates.mjs admitRun) refused, as
// intakeRefusals gives it: each candidate its checks or its admit refused in that run, and each passed over
// since its admit refused it in the last day, which later runs do not try and so do not name. null where no
// run is recorded, or its listing failed and nothing is passed over, which says nothing of the backlog.
function admitRefusals(run) {
  if (!Number.isFinite(Date.parse(run?.at ?? ''))) return null;
  if (run.admitted) return { at: run.at, admitted: true, reasons: [] };
  const why = new Map([...Object.entries(run.passed_over ?? {}).map(([key, e]) => [key, e?.why]), ...(run.refused ?? []).map((x) => [x.key, x.why])]);
  if (!why.size && run.listed === false) return null;
  return { at: run.at, admitted: false, reasons: [...why].map(([key, w]) => ({ key, outcome: 'refused', why: w ?? null })) };
}

// What intake register `reg` (intake.mjs readIntake) says its last run refused: { at, admitted: whether it
// admitted a ticket, reasons: [{ key, outcome, why }] }, or null where no run is recorded. A run's `refused`
// names each ticket it found and did not admit; a register from before it was kept names only those with
// an entry of that run's own. A start that failed leaves last_run null, and its refusals stand.
function intakeRefusals(reg) {
  const kept = reg?.refused?.at != null && (reg.last_run == null || reg.refused.at === reg.last_run) ? reg.refused : null;
  const at = kept?.at ?? reg?.last_run ?? null;
  if (at == null) return null;
  const mine = Object.entries(reg.tickets ?? {}).filter(([, e]) => e?.at === at);
  if (mine.some(([, e]) => e.outcome === 'admitted')) return { at, admitted: true, reasons: [] };
  // One admitted since that run, by hand or by a push, is refused no longer.
  const list = kept ? Object.entries(kept.tickets ?? {}).filter(([key]) => reg.tickets?.[key]?.outcome !== 'admitted') : mine.filter(([, e]) => e.outcome !== 'done');
  return { at, admitted: false, reasons: list.map(([key, e]) => ({ key, outcome: e.outcome ?? null, why: e.text ?? null })) };
}

// The state key desk-q draws ticket node `n` with (desk-q-model.mjs shownState), read with its batch's
// hold context (`ctx`), so its row here is its row there: a running ticket's is `finishing` once its
// worker has finished or gone, and a done one's is its unmerged PR's. A done ticket with none is in no
// row, and one no queue lists is not read.
function rowKey(n) {
  if (!n.t || !n.b?.q?.tickets || (n.t.state === 'done' && !prRow(n.t))) return null;
  try { return shownState(n.b.q, n.t, n.b.ctx ?? NOBODY); } catch { return null; }
}
// Why Needs-you ticket `t`, drawn with state key `k`, needs someone, as a person edge's `why`: the reason
// desk-q's row gives where the ticket is not simply parked on a question or failed.
function needsWhy(t, k) {
  if (['unadmitted', 'stuck', 'failed'].includes(k)) return k;
  if (t.state === 'done') return 'pr-closed'; // an open PR's row is explained by its PR node's own edge
  if (t.state === 'parked' && !isHeld(t)) return 'parked';
  if (heldAsks(t)) return 'triage-questions';
  if (isHeld(t)) return 'hold';
  if (worktreeBusy(t)) return 'worktree';
  if ((t.open_questions ?? 0) > 0) return 'triage-questions';
  return t.handoff === 'pending' ? 'stalled-handoff' : t.state;
}

// Every Waiting, Needs-you or Put-off row with no typed edge: a ticket desk-q lists in one of those rows
// (`row`, as holdEdges read it) that waits on nothing the graph reads. -> [{ id, key, repo, batch, row }].
function unexplainedOf(nodes) {
  return [...nodes.values()].filter((n) => n.kind === 'ticket' && n.row && !n.edges.length)
    .map((n) => ({ id: n.id, key: n.key, repo: n.repo ?? null, batch: n.batch ?? null, row: n.row }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

// What a root of each kind names beside its key.
const ROOT_DETAIL = ['actor', 'urls', 'check', 'fix', 'reasons', 'relay'];

// The roots of the typed edges: each node a chain of edges ends at, with every node behind it and the
// count of tickets among them, most held first. A cycle with no way out has none.
// -> [{ id, kind, key, repo, batch, ...ROOT_DETAIL the node has, behind: Set of node ids, count }]
function edgeRootsOf(nodes) {
  const ends = (start) => {
    const roots = new Set(), seen = new Set();
    for (let edge = start; edge.length;) {
      const next = [];
      for (const id of edge) {
        if (seen.has(id)) continue;
        seen.add(id);
        const out = nodes.get(id)?.edges ?? [];
        if (out.length) next.push(...out.map((e) => e.to)); else roots.add(id);
      }
      edge = next;
    }
    return roots;
  };
  const rootMap = new Map();
  for (const n of nodes.values()) {
    if (!n.edges?.length) continue;
    for (const r of ends(n.edges.map((e) => e.to))) {
      const x = nodes.get(r);
      if (!rootMap.has(r)) {
        const detail = Object.fromEntries(ROOT_DETAIL.filter((k) => x[k] != null).map((k) => [k, x[k]]));
        rootMap.set(r, { id: r, kind: x.kind, key: x.key, repo: x.repo ?? null, batch: x.batch ?? null, ...detail, behind: new Set() });
      }
      rootMap.get(r).behind.add(n.id);
    }
  }
  return [...rootMap.values()].map((r) => ({ ...r, count: [...r.behind].filter((id) => nodes.get(id).kind === 'ticket').length }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

// Every cycle of waits and condition edges no batch's own plan reports: each strongly connected group of
// two or more (strongGroups, as plan-batch.mjs parks a batch's hold cycles) that spans two or more batches
// or goes through a condition edge. A cycle within one batch of holds alone is plan-batch's to park.
// -> [{ sig, ids (sorted), edges: [{ from, to, cond }] }], each edge within the group.
function cyclesOf(nodes) {
  const out = (id) => [...(nodes.get(id)?.waits ?? []), ...(nodes.get(id)?.conds ?? [])];
  const cycles = [];
  for (const g of strongGroups(nodes.keys(), out)) {
    const ids = [...g].sort();
    const inG = new Set(ids);
    const edges = ids.flatMap((from) => [
      ...(nodes.get(from).waits ?? []).filter((to) => inG.has(to)).map((to) => ({ from, to, cond: false })),
      ...(nodes.get(from).conds ?? []).filter((to) => inG.has(to)).map((to) => ({ from, to, cond: true })),
    ]);
    if (new Set(ids.map((id) => nodes.get(id).stateDir)).size < 2 && !edges.some((e) => e.cond)) continue;
    cycles.push({ sig: ids.join('\n'), ids, edges });
  }
  return cycles;
}

// Where reportCycles records each cycle it has reported, for every batch of every repo on this computer:
// one pass's report stands for all of them.
const cyclesDir = () => join(E.HOME, '.desk-autopilot', 'wait-graph', 'cycles');
// A claim still undelivered this long after it was taken is a pass's that died before printing its
// verdict (supervisor.mjs ends a pass at 20 minutes, PASS_TIMEOUT_MS), so the cycle is reported again.
const CLAIM_MS = 30 * 60 * 1000;

// The pass's report-only lines for cycles not reported before: one per cycle, on the first pass of any
// batch that sees it, never again while it stands. A marker file per cycle, created exclusively, is the
// claim, so two passes building the graph at once report it once between them; `delivered()`, called
// once the pass has printed its verdict, makes each claim a report made. With `complete` (every queue
// read), a marker whose cycle is gone is dropped, so a cycle that forms again is reported again. A `dry`
// pass lists the cycles with no marker and writes nothing.
// -> { lines, delivered() }
export function reportCycles(graph, { dir = cyclesDir(), complete = true, dry = false, now = Date.now() } = {}) {
  const cycles = graph.cycles;
  const file = (c) => join(dir, `${createHash('sha256').update(c.sig).digest('hex').slice(0, 24)}.json`); // cut-ok: a hash
  // This pass's own claims carry its token, so it never marks delivered a marker another pass has since
  // dropped (its cycle gone) or taken over.
  const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const record = (c, delivered) => `${JSON.stringify({ ids: c.ids, at: new Date(now).toISOString(), delivered, token })}\n`;
  if (!dry) mkdirSync(dir, { recursive: true });
  const claimed = cycles.filter((c) => (dry ? !existsSync(file(c)) : claim(file(c), record(c, false), now)));
  if (complete && !dry) {
    const keep = new Set(cycles.map((c) => basename(file(c))));
    for (const f of readdirSync(dir)) if (f.endsWith('.json') && !keep.has(f)) rmSync(join(dir, f), { force: true });
  }
  const ours = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')).token === token; } catch { return false; } };
  return {
    lines: claimed.map((c) => cycleLine(graph, c)),
    delivered: () => { if (!dry) for (const c of claimed) if (ours(file(c))) publish(file(c), record(c, true), true); },
  };
}

// Writes `body` to `f` whole: to a file of its own first, then linked in place (`exclusive`: only where
// nothing is, which only one pass can do) or renamed over it, so no pass ever reads half a marker.
function publish(f, body, replace = false) {
  const tmp = `${f}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, body);
  try {
    if (replace) { renameSync(tmp, f); return true; }
    try { linkSync(tmp, f); return true; } catch (e) { if (e?.code === 'EEXIST') return false; throw e; }
  } finally { rmSync(tmp, { force: true }); }
}

// Takes the marker at `f`: a new one, or one a dead pass left undelivered, by moving it aside, which only
// one pass can do; a pass that moved a fresh claim instead puts it back.
function claim(f, body, now) {
  if (publish(f, body)) return true;
  const stale = (text) => { try { const m = JSON.parse(text); return m.delivered === false && now - Date.parse(m.at) > CLAIM_MS; } catch { return false; } };
  let text = '';
  try { text = readFileSync(f, 'utf8'); } catch { return false; }
  if (!stale(text)) return false;
  const aside = `${f}.${process.pid}.aside`;
  try { renameSync(f, aside); } catch { return false; }
  if (readFileSync(aside, 'utf8') !== text) { try { renameSync(aside, f); } catch { /* another claim is in place */ } return false; }
  rmSync(aside, { force: true });
  return publish(f, body);
}

function cycleLine(graph, c) {
  const at = (id) => { const x = graph.nodes.get(id); return `${x.key} (${[x.repo, x.batch].filter(Boolean).join(' ') || 'outside'})`; };
  const edge = (e) => `${at(e.from)} waits on ${at(e.to)}${e.cond ? ` (condition: ${describeCond(graph.nodes.get(e.from).condition)})` : ''}`;
  const batches = new Set(c.ids.map((id) => graph.nodes.get(id).stateDir)).size;
  return `WAIT-GRAPH CYCLE (report only): ${c.ids.length} ticket(s) across ${batches} batch(es) wait on each other, so none can clear: ${c.edges.map(edge).join('; ')}`;
}

// Whether the person moves a node next, from ownerFrom's { owner, outside }: one in a batch that is theirs.
// One outside every batch is desk's once it has landed, as it has no move left. Under config §3b
// wait-graph-dead-roots the pass never lifts a landed hold on such a node (pass/parks.mjs personKept,
// pass/reconcile.mjs personEdge), and admit reads the walk by the same rule (intake.mjs deadWait).
export const personMoves = (o) => o.owner === 'person' && !o.outside;

// buildGraph's options: the person's tracker name and desk-q-model.mjs prWhy. The pass (pass.mjs
// passGraph) and admit (intake.mjs deadWait) both build with them, so who moves a node next (ownerFrom)
// reads the same in each. desk-q-model.mjs imports this module too; prWhy is read only when called.
export const graphOptions = () => {
  let person = null;
  try { person = E.jiraName(); } catch { /* no name set: an outside root assigned to the person shows their name */ }
  return { person, prWhy };
};

// A root node as the graph lists it.
function rootOf(n, batches, person, prWhy) {
  return { id: n.id, key: n.key, repo: n.repo ?? null, batch: n.batch ?? null, outside: !!n.outside,
    owner: ownerOf(n, batches, person, prWhy), dead: deadOf(n, batches), behind: new Set() };
}

// Who makes a root's next move: 'desk' for one a worker, the merge driver, a pass or the decider moves
// (running, queued, done with a PR that does not need the person, parked on a date, a desk step, a
// condition a pass settles or one still to be restated), 'person' for one failed, parked on them, or
// done with a PR that needs them (prWhy), and for one outside every batch its assignee as triage
// recorded it ('person' where that is `person`, 'unassigned', or 'unknown' where no record read it).
function ownerOf(n, batches, person, prWhy) {
  if (n.outside) {
    const a = blockerEntries(n).map((e) => e.assignee).find((x) => x !== undefined);
    if (a === undefined) return 'unknown';
    if (a === null) return 'unassigned';
    return person && a === person ? 'person' : a;
  }
  const t = n.t;
  if (t?.state === 'failed') return 'person';
  if (t?.state === 'done') return prWhy?.({ q: n.b.q }, t) ? 'person' : 'desk';
  if (t?.state !== 'parked') return 'desk';
  return DESK_KINDS.includes(parkKind(t)) || settlesByScript(t) || restating(t.park?.clears_when) ? 'desk' : 'person';
}

// The triage records' entries for a node's key, from each ticket known to wait for it (`seenFrom`).
export const blockerEntries = (n) => (n.seenFrom ?? []).flatMap((h) => {
  const rec = h.b.triage?.(h.key);
  return (Array.isArray(rec?.blockers) ? rec.blockers : []).filter((e) => e?.key === n.key);
});

// The batches a node's key means the same ticket in: its own first, then its repo's, and every repo's
// for a tracker key.
const nearBatches = (n, batches) => [...new Set([n.b, ...batches.filter((b) => TRACKER_KEY.test(n.key) || b.repo === n.repo)])].filter(Boolean);

// Why a root will not clear by itself, or null: { why: 'post-launch', from } where its own triage
// record's priority or labels, or a held ticket's record of it as a blocker, name post-launch;
// { why: 'put off', by, at } where its park's question is put off with the inputs it has now, as the
// pass reads it (pass.mjs putOff).
function deadOf(n, batches, extra = []) {
  const own = nearBatches(n, batches).map((b) => b.triage?.(n.key)).find(Boolean);
  const entries = [...blockerEntries(n), ...extra];
  const list = (x) => (Array.isArray(x) ? x : []);
  const labels = [...list(own?.labels), ...entries.flatMap((e) => list(e.labels))].map(String);
  const prio = [own?.priority, ...entries.map((e) => e.priority)].find((p) => p != null);
  if (prio != null && POST_LAUNCH.test(String(prio))) return { why: 'post-launch', from: `priority ${prio}` };
  const label = labels.find((l) => POST_LAUNCH.test(l));
  if (label) return { why: 'post-launch', from: `label ${label}` };
  return putOffOf(n);
}

// { why: 'put off', by, at } where node `n`'s park question is put off with the inputs it has now, else null.
function putOffOf(n) {
  const t = n.t;
  if (t?.state !== 'parked' || !t.park?.question || !n.b?.register) return null;
  const r = lookup({ ok: true, entries: n.b.register }, { ticket: n.key, question: t.park.question, inputs: t.park.inputs ?? {} });
  return r.status === 'put_off' ? { why: 'put off', by: r.entry.by ?? null, at: r.entry.at ?? null } : null;
}
// The put-off of node `n`, drawn with state key `k`, of whatever kind, as { by, at }, or null: its park
// question's (putOffOf), else, on a Needs-you row, the entry its needs-you item is kept under (needs-you.mjs
// rowPutOff: a PR's, an outside hold's, an unadmitted ticket's, a worktree's). The item is built only where
// the register holds an entry of its ticket's that is no park's. Only putOffOf's makes a root dead (deadOf).
function offOf(n, k) {
  const park = putOffOf(n);
  if (park || groupOf(k) !== 'needs') return park;
  const reg = n.b?.register;
  if (![...(reg?.values() ?? [])].some((e) => e.ticket === n.key && e.cause !== 'park' && !e.claim)) return null;
  const b = n.b, r = b.listing ?? { slug: b.repo, batch: b.batch, stateDir: b.stateDir, q: b.q, ctx: b.ctx ?? NOBODY, register: { ok: true, entries: reg } };
  try {
    const e = rowPutOff(r, { t: n.t, k, ...(n.t.state === 'done' ? { pr: true } : {}) }, { ok: true, entries: reg });
    return e && { by: e.by ?? null, at: e.at ?? null };
  } catch { return null; }
}

// Config §3b "Wait graph: dead roots": off, shadow or on, unset off. At on, needs-you lists each dead root
// holding tickets once with its break, admit sends back a ticket that would wait on one, and the pass
// never releases a hold from a blocker whose next move is the person's. At shadow each only says it would.
export const DEAD_ROOTS_ROW = 'wait-graph-dead-roots';
export const deadRootsMode = (raw) => { const v = String(raw ?? '').trim().toLowerCase(); return ['off', 'shadow', 'on'].includes(v) ? v : 'off'; };

// The break each dead rule recommends. A post-launch blocker lands after the tickets waiting on it are
// due, so the wait is the thing to drop; a put-off question is the person's own to take up again.
export const BREAKS = Object.freeze({
  'post-launch': { verb: 'release', text: (r) => `release the tickets behind it from ${r.key}, or bring ${r.key} before launch if they truly need it` },
  'put off': { verb: 'answer', text: (r) => `answer ${r.key}'s put-off question, or release the tickets behind it from ${r.key} if they do not need it` },
});
// Why root `r` is dead, in words.
export const deadWords = (r) => (r.dead?.why === 'post-launch' ? `post-launch (${r.dead.from})`
  : `put off${r.dead?.by ? ` by ${r.dead.by}` : ''}${r.dead?.at ? ` at ${r.dead.at}` : ''}`);
// The break root `r`'s dead rule recommends: { verb, text }.
export const breakOf = (r) => { const b = BREAKS[r.dead?.why] ?? BREAKS['post-launch']; return { verb: b.verb, text: b.text(r) }; };

// The dead roots holding tickets of the batch at `stateDir`, most held first.
export const deadRoots = (graph, stateDir) => graph.roots.filter((r) => r.dead && [...r.behind].some((id) => graph.nodes.get(id)?.stateDir === stateDir));
// The pass's lines for them at shadow: what needs-you would list. Nothing at off or on. With `file`, each
// root is said once while it stays dead for the same reason: the roots said are kept there, and one that
// clears is dropped, so it is said again if it dies again. A dry run writes nothing.
export function deadLines(graph, stateDir, mode, { file = null, dry = false } = {}) {
  if (mode !== 'shadow') return [];
  const roots = deadRoots(graph, stateDir).map((r) => ({ r, id: `${r.key}|${deadWords(r)}` }));
  let said = [];
  if (file) try { said = JSON.parse(readFileSync(file, 'utf8')).said ?? []; } catch { /* none said yet */ }
  const now = roots.map((x) => x.id);
  if (file && !dry && JSON.stringify(now) !== JSON.stringify(said)) try { writeFileSync(file, `${JSON.stringify({ said: now })}\n`); } catch { /* said again next pass */ }
  return roots.filter((x) => !said.includes(x.id)).map(({ r }) =>
    `WAIT-GRAPH DEAD ROOT (shadow ${DEAD_ROOTS_ROW}): needs-you would list ${r.key} once, holding ${r.count} ticket(s), ${deadWords(r)}; its break: ${breakOf(r).text}`);
}

// Every batch of every configured repo read from disk, as buildGraph takes them. `own` ({ repo,
// stateDir, q }) stands in for the batch read at `own.stateDir`, as a pass holds its queue in memory.
// A queue that does not read is left out and named in `unread`. A standing slot with no queue is read as an
// empty one where intake or a free-slot admit left its record there: intake runs before the repo has a
// batch, and move-batch.mjs moves the queue away and leaves both.
export function loadBatches({ slugs = E.configuredRepos().map((r) => r.slug), own = null } = {}) {
  const out = [], unread = [];
  const ownDir = own ? resolve(own.stateDir) : null;
  for (const slug of slugs) {
    let list = [];
    try { list = listBatches(slug); } catch (e) { unread.push(`${slug}: ${String(e?.message ?? e).split('\n')[0]}`); continue; }
    for (const b of list) {
      if (ownDir && resolve(b.state) === ownDir) continue;
      if (!existsSync(b.queue)) {
        if (b.name == null && [INTAKE_FILE, ADMIT_FILE].some((f) => existsSync(join(b.state, f)))) out.push(onDisk(slug, null, b.state, { tickets: {} }, { queue: b.queue }));
        continue;
      }
      let q;
      try { q = readQueueSeen(b.queue); } catch (e) { unread.push(`${b.queue}: ${String(e?.message ?? e).split('\n')[0]}`); continue; }
      out.push(onDisk(slug, b.name, b.state, q, { queue: b.queue }));
    }
  }
  if (own) out.unshift(onDisk(own.repo, own.batch ?? null, own.stateDir, own.q, { queue: own.queue ?? null }));
  return { batches: out, unread };
}

const mtime = (f) => { try { return f ? statSync(f).mtime.toISOString() : null; } catch { return null; } };
// The merge driver of batch `batch` (null: the standing one) of repo `repo`, at `stateDir` with queue `q`
// read from `queue`, where it has stopped, as typed driver edges read it: { state: 'archived', source,
// since } where the batch is being archived (the marker's `at`, else its time); { state: 'dead', source,
// since } where the driver's sweep should run a loop for it (driver-sweep.mjs batchSkip: handed over, with
// tickets and a merge grant) and neither its own driver nor the repo's holds its lock (the driver log and
// its last write, else the queue's); else null.
export function driverState(repo, stateDir, q, { batch = null, queue = null } = {}) {
  const marker = archiveMarker(stateDir);
  if (existsSync(marker)) {
    let at = null;
    try { at = JSON.parse(readFileSync(marker, 'utf8'))?.at ?? null; } catch { /* no time in it */ }
    return { state: 'archived', source: marker, since: at ?? mtime(marker) };
  }
  if (batchSkip(repo, batch, q, stateDir) != null || E.mergeDriverHolder(stateDir) != null) return null;
  if (repo && E.mergeDriverHolder(E.batchPaths(repo, null).state, E.REPO_DRIVER_LOCK) != null) return null;
  const log = join(stateDir, 'merge-driver.log');
  const source = existsSync(log) ? log : queue;
  return { state: 'dead', source, since: mtime(source) };
}

// `queue`: the batch's queue file, else the one its repo and name keep it at.
export function onDisk(repo, batch, stateDir, q, { queue = null } = {}) {
  if (!queue && repo) { try { queue = E.batchPaths(repo, batch).queue; } catch { /* no path known */ } }
  // Read only, like the rest of the graph: never write a migration into any batch's register, even
  // the pass's own, which a dry run must leave untouched. The entries still come back migrated.
  const reg = readRegister(stateDir, { write: false });
  const recs = new Map();
  const triage = (key) => {
    if (!recs.has(key)) {
      // Parsed once while the file is unchanged (batch-state.mjs readTriageSeen, desk-q's reader too).
      let rec = null;
      try { if (existsSync(join(stateDir, 'triage', `${key}.json`))) rec = readTriageSeen(stateDir, key); } catch { /* unreadable: none triaged here */ }
      recs.set(key, rec);
    }
    return recs.get(key);
  };
  const json = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
  const healthFile = join(stateDir, 'health.json'), intakeFile = join(stateDir, INTAKE_FILE), admitFile = join(stateDir, ADMIT_FILE);
  // Intake's register and the free-slot admit's record count only while the repo's config still runs them:
  // once a row is off, the last run it left is no word on the backlog now.
  const row = (id) => { try { return (repo && E.repoConfigValue(repo, id)) || ''; } catch { return ''; } };
  const me = repo ? personName((id) => E.repoConfigValue(repo, id)) : null;
  // The batch as desk-q's listing holds it (desk-q-model.mjs loadBatch), with its hold context, read on
  // first use: a batch with no ticket in a row never needs it. A context that cannot be read is nobody's.
  // `register` is the read above, so nothing the context asks of the register writes to it either.
  let listing;
  const listed = () => {
    if (listing) return listing;
    let sids;
    listing = { slug: repo, batch, stateDir, queuePath: queue, q, register: reg, sids: () => (sids === undefined ? (sids = liveSessions()) : sids), ctx: NOBODY };
    if (q) {
      try {
        const beat = beatSeen(stateDir, queue);
        Object.assign(listing, { last: beat?.pass ?? null, live: liveBeat(beat), passLine: passLineSeen(stateDir) });
        listing.ctx = holdContext(listing);
      } catch { /* left as nobody's */ }
    }
    return listing;
  };
  return { repo, batch, stateDir, q, queue, queueAt: mtime(queue), driver: driverState(repo, stateDir, q, { batch, queue }), gate: repoGate(repo),
    register: reg.ok ? reg.entries : new Map(), registerFile: notNowPath(stateDir), triage,
    people: repo ? peopleRows((id) => E.repoConfigValue(repo, id)) : {}, me,
    health: json(healthFile), healthFile, intake: intakeQuery(row('intake-query')) ? json(intakeFile) : null, intakeFile,
    admit: slotCandidatesOn(row('slot-candidates')) && admitCandidatesOn(row('admit-candidates')) ? json(admitFile) : null, admitFile,
    cap: repo ? repoCap(repo) : 1, get listing() { return listed(); }, get ctx() { return listed().ctx; } };
}

// The graph of one queue alone, built once per queue object: desk-q's walks within a batch.
const single = new WeakMap();
export function queueGraph(q) {
  // No rows: desk-q reads a ticket's row through these walks, so reading rows here would never end.
  if (!single.has(q)) single.set(q, buildGraph([{ repo: null, batch: null, stateDir: 'q', q }], { rows: false }));
  return single.get(q);
}

// The pass's report-only line: the roots holding tickets of the batch at `stateDir`, or named by its
// NOTIFY line (`notify`: pass/report.mjs heldRoots, [{ key, behind: Set }]), each with the count the
// graph gives across every batch beside the one NOTIFY gives within this batch. null when neither has any.
export function compareLine(graph, notify, stateDir) {
  const own = graph.roots.filter((r) => [...r.behind].some((id) => graph.nodes.get(id)?.stateDir === stateDir));
  const told = new Map(notify.map((r) => [r.key, r.behind.size]));
  if (!own.length && ![...told.values()].some(Boolean)) return null;
  // NOTIFY names keys of this batch's repo, so only roots that key can mean are summed.
  const repo = [...graph.nodes.values()].find((n) => n.stateDir === stateDir)?.repo ?? null;
  const byKey = new Map();
  for (const r of graph.roots) if (TRACKER_KEY.test(r.key) || r.repo === repo) byKey.set(r.key, (byKey.get(r.key) ?? 0) + r.count);
  const diffs = [];
  for (const [key, n] of told) if ((byKey.get(key) ?? 0) !== n) diffs.push(`${key} graph ${byKey.get(key) ?? 0} / notify ${n}`);
  for (const r of own) if (!told.has(r.key)) diffs.push(`${r.key} graph ${r.count} / not in notify (${r.owner}${r.dead ? `, dead: ${r.dead.why}` : ''})`);
  const held = new Set(own.flatMap((r) => [...r.behind]));
  const dead = own.filter((r) => r.dead).length;
  return `WAIT-GRAPH (report only): ${own.length} root(s) hold ${held.size} ticket(s) across every batch${dead ? `, ${dead} dead` : ''}; against NOTIFY: ${diffs.length ? diffs.join(', ') : 'the same'}`;
}
