// The per-file budget, the places a file may be edited in at once, and the re-sort of the queue's order.
// pass.mjs calls these from its spawn section. Each takes the pass context (pass/ctx.mjs) first and
// reads from it, at the call, the pass's state by its pass.mjs name (MAIN, STATE and DRY as its main,
// state and dry). The one-pass lets (`priorityOrder`, `budgetSlug`, `blobLines`, `treesAt`) are on
// the context; the memo maps below are kept per context.
import { batchLabel } from '../borrow.mjs';
import { holdOn } from '../call-login.mjs';
import { DESK_SOURCE_REPO } from '../cloud-worker.mjs';
import { loweredBy } from '../conflict-record.mjs';
import {
  MIN_HISTORY,
  readHistory,
  recentHistory,
  sizeIn,
  typicalSlotHours,
} from '../desk-q-eta.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';
import * as MS from '../merge-stages.mjs';
import {
  FINISHED,
  blockersOf,
} from '../queue-states.mjs';
import { collisionFiles } from '../scope-report.mjs';
import {
  FALLBACK_SLOT_HOURS,
  FIRST_TIERS,
  firstTier,
  isSweep,
  moveThresholdMin,
  movesPlaced,
  placedMoves,
  plannedFiles,
  priorityRank,
  projectedFinish,
  resortQueue,
  syncTryNext,
  unblocksDesk,
} from '../spawn-order.mjs';
import { slugOf } from '../desk-env.mjs';
import {
  handoffCanStart,
  reviewOnlyTry,
  runsInCloud,
  startsInCloud,
  toHandoff,
} from './shared.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Each context's memo maps: a ticket's files in scope and its priority rank, each read once a pass, and
// each ref's tree and each file's length on the base, read again once a ref moves (linesOnBase).
const memos = new WeakMap();
const memo = (ctx) => {
  if (!memos.has(ctx)) memos.set(ctx, { scopeOf: new Map(), rankOfKey: new Map(), trees: new Map(), lineCounts: new Map() });
  return memos.get(ctx);
};
const GIT_BIG = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 };

// The files a triage record names that the budget counts: §4 Append-only paths and test files left out.
export const scopeFiles = (ctx, rec) => collisionFiles(rec, ctx.budgetAppendOnly);

export const budgetFiles = (ctx, key) => {
  const { scopeOf } = memo(ctx);
  if (!scopeOf.has(key)) scopeOf.set(key, scopeFiles(ctx, ctx.triageRec(key)));
  return scopeOf.get(key);
};

// A ticket's tracker priority, ranked by §4 Priority (ctx.priorityOrder).
export const priorityRankOf = (ctx, k) => {
  const { rankOfKey } = memo(ctx);
  if (!rankOfKey.has(k)) rankOfKey.set(k, priorityRank(ctx.triageRec(k), ctx.priorityOrder));
  return rankOfKey.get(k);
};

// The tier a ticket starts in (spawn-order.mjs firstTier): the sync try of the PR next to merge first, then
// desk's own health, read only in desk's own repo, then a fix try on its own PR.
const deskOwn = (ctx) => ctx.budgetSlug === slugOf(DESK_SOURCE_REPO);
export const firstTierOf = (ctx, k) => {
  const t = ctx.fresh.tickets[k];
  return t ? firstTier(t, ctx.triageRec(k), deskOwn(ctx)) : FIRST_TIERS.none;
};
// Whether ticket `t` of another batch of this repo, whose state directory is `dir`, unblocks desk's own
// health, or is the sync try of the PR next to merge: borrow.mjs otherBatches counts those, so the repo's
// shared slots go to them first.
export const deskTierIn = (ctx, dir, t) => {
  if (syncTryNext(t)) return true;
  if (!deskOwn(ctx)) return false;
  let rec = null;
  try { rec = JSON.parse(readFileSync(join(dir, 'triage', `${t.key}.json`), 'utf8')); } catch { /* no record: not urgent */ }
  return unblocksDesk(rec, true);
};
// Each queue ticket above the lowest tier, as { [key]: { tier, rank } }, `rank` its priority (`rankOf`):
// what spawn eligibility (pass/eligibility.mjs) reads to put them first.
export const firstsOf = (ctx, rankOf) => Object.fromEntries(Object.keys(ctx.fresh.tickets)
  .map((k) => [k, firstTierOf(ctx, k)]).filter(([, tier]) => tier > FIRST_TIERS.none)
  .map(([k, tier]) => [k, { tier, rank: rankOf(k) }]));

// The tickets running in this repo's other batches, those handed off there while they could start
// (handoffCanStart, under that batch's own usage hold), and those a pass there has claimed and may be
// starting now (borrow-claims.mjs, as otherQueues gives them), into ctx.elsewhereRunning; a queue that
// does not read into ctx.budgetUnread.
export const countElsewhere = (ctx, queues) => {
  const { E, elsewhereRunning, budgetUnread, budgetSlug, SWEEP, REPO_LOGIN, ownLogin } = ctx;
  elsewhereRunning.length = 0;
  budgetUnread.length = 0;
  for (const o of budgetSlug == null ? [] : queues) {
    if (o.slug !== budgetSlug) continue;
    if (o.error) { budgetUnread.push(o.error); continue; }
    const triageDir = join(E.batchPaths(budgetSlug, o.batch).state, 'triage');
    // Held as that batch's own passes record it: a usage_hold on this repo's login (holdOn; with no Claude
    // login for new work, none holds), or its last pass held on usage or pacing.
    const usageHeld = (!!REPO_LOGIN && !!holdOn([o.q], REPO_LOGIN, ownLogin, Date.now())) || o.q?.pass?.hold?.cause === 'usage';
    for (const t of Object.values(o.q.tickets ?? {})) {
      const handoff = t?.state === 'triaged' && toHandoff(t);
      const claimed = t?.state !== 'running' && !!o.claimedKeys?.includes(t?.key);
      if ((t?.state !== 'running' && !handoff && !claimed) || !t.key || reviewOnlyTry(t)) continue;
      if (handoff && !claimed && !handoffCanStart(t, usageHeld)) continue;
      let rec = null;
      try { rec = JSON.parse(readFileSync(join(triageDir, `${t.key}.json`), 'utf8')); } catch { /* no record: names no file */ }
      elsewhereRunning.push({ key: t.key, batch: o.batch, files: scopeFiles(ctx, rec), size: sizeIn(rec), ...(handoff && !claimed ? { handoff: true } : {}), ...(isSweep(rec, SWEEP.files) ? { sweep: true } : {}) });
    }
  }
};

// A file's length on the batch base, read once a pass; one the base does not have is 0 lines. Each ref's
// tree is listed once a pass (one git call, not one per file), and each blob's length is kept across
// passes by its id in the state's line-counts.json, so a pass reads only a blob it has not counted.
// ref -> Map(path -> blob id), or null when the ref cannot be listed.
export const treeOf = (ctx, ref) => {
  const { trees } = memo(ctx);
  if (!trees.has(ref)) {
    let t = null;
    try {
      t = new Map();
      for (const e of execFileSync('git', ['-C', ctx.main, 'ls-tree', '-r', '-z', ref], GIT_BIG).split('\0')) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(e);
        if (m) t.set(m[2], m[1]);
      }
    } catch { t = null; }
    trees.set(ref, t);
  }
  return trees.get(ref);
};

export const linesOfBlob = (ctx, sha) => {
  const { trees } = memo(ctx);
  const LINE_COUNTS_FILE = join(ctx.state, 'line-counts.json');
  if (!ctx.blobLines) { try { ctx.blobLines = JSON.parse(readFileSync(LINE_COUNTS_FILE, 'utf8')); } catch { /* none yet */ } if (!ctx.blobLines || typeof ctx.blobLines !== 'object') ctx.blobLines = {}; }
  const blobLines = ctx.blobLines;
  if (Number.isInteger(blobLines[sha])) return blobLines[sha];
  const n = execFileSync('git', ['-C', ctx.main, 'cat-file', 'blob', sha], GIT_BIG).split('\n').length - 1;
  blobLines[sha] = n;
  if (!ctx.dry) {
    // Only blobs still on a listed ref are kept, so the file holds about one entry per counted file.
    const live = new Set([...trees.values()].flatMap((t) => (t ? [...t.values()] : [])));
    const keep = Object.fromEntries(Object.entries(blobLines).filter(([s]) => live.has(s)));
    try { writeJsonAtomic(LINE_COUNTS_FILE, keep); } catch { /* counted again next pass */ }
  }
  return n;
};

// A fetch, push or sync since the trees were listed may have moved the base (ctx.refsMoved): they are
// listed again.
export const linesOnBase = (ctx, f) => {
  const { trees, lineCounts } = memo(ctx);
  if (ctx.treesAt !== ctx.refsMoved) { ctx.treesAt = ctx.refsMoved; trees.clear(); lineCounts.clear(); }
  if (!lineCounts.has(f)) {
    const base = ctx.E.batchBase() ?? ctx.DEFAULT_BRANCH;
    let n = 0;
    for (const ref of [`origin/${base}`, base]) {
      const sha = treeOf(ctx, ref)?.get(f);
      if (!sha) continue;
      try { n = linesOfBlob(ctx, sha); break; } catch { /* unreadable on that ref */ }
    }
    lineCounts.set(f, n);
  }
  return lineCounts.get(f);
};

export const configuredPlaces = (ctx, f) => {
  const { budgetSerial, FILE_BUDGET } = ctx;
  return budgetSerial.some((re) => re.test(f)) ? 1
    : FILE_BUDGET.big === FILE_BUDGET.small ? FILE_BUDGET.small
    : linesOnBase(ctx, f) > FILE_BUDGET.lines ? FILE_BUDGET.big : FILE_BUDGET.small;
};

// A file whose merge-time conflicts rise runs fewer places than configured (ctx.conflictsBy).
export const placesFor = (ctx, f) => {
  const { conflictsBy, PASS_MS } = ctx;
  const k = configuredPlaces(ctx, f);
  return conflictsBy.has(f) ? k - loweredBy(conflictsBy.get(f), k, PASS_MS) : k;
};

// The re-sort of the queue's order (pass.mjs says what it does and when), read once a pass:
// -> spawn-order.mjs resortQueue's result, with `placedMoved` (none when placed tickets stay put).
export function RESORT(ctx) {
  const { E, fresh, triageRec, state: STATE, concurrency, elsewhereRunning, configOr, PRIORITY, isSweepKey } = ctx;
  const resortOpts = { scope: (k) => budgetFiles(ctx, k), fileCount: (k) => plannedFiles(triageRec(k)), cloud: startsInCloud, rank: (k) => priorityRankOf(ctx, k), priority: PRIORITY.mode, sweep: isSweepKey, tier: (k) => firstTierOf(ctx, k) };
  if (!movesPlaced(configOr('placed-order'))) return { ...resortQueue(Object.values(fresh.tickets), resortOpts), placedMoved: [] };
  const now = Date.now();
  const history = (() => { try { return recentHistory(readHistory(STATE) ?? [], now); } catch { return []; } })();
  let stages = [];
  try { stages = MS.forecastStages(E.repoStateOf(STATE)); } catch { /* none read */ }
  const bySize = new Map();
  const sizeHours = (size) => {
    if (!bySize.has(size)) bySize.set(size, (history.length >= MIN_HISTORY ? typicalSlotHours({ history, stages, size, now }) : null) ?? FALLBACK_SLOT_HOURS[size] ?? FALLBACK_SLOT_HOURS.unknown);
    return bySize.get(size);
  };
  const hoursOf = (k) => sizeHours(sizeIn(triageRec(k)));
  const running = Object.values(fresh.tickets).filter((t) => t.state === 'running' && !reviewOnlyTry(t))
    .map((t) => ({ key: t.key, cloud: runsInCloud(t), hours: hoursOf(t.key) - Math.max(0, (now - (Date.parse(t.spawned_at) || now)) / 3_600_000) }));
  // Local slots and cloud sessions fill apart, as the spawn loop fills them; with no cloud session to
  // start, every ticket is projected into a local slot.
  const cloudWorkers = (() => { try { return E.cloudSessions().n; } catch { return 0; } })();
  const cloud = (k) => cloudWorkers > 0 && startsInCloud(fresh.tickets[k] ?? {});
  // The other batches' tickets fill this batch's places as spawning counts them (budgetHolds), each
  // for a whole slot time of its size: how long it has run is in its own batch's queue, not read here.
  const held = elsewhereRunning.filter((o) => !fresh.tickets[o.key]).map((o) => ({ key: o.key, hours: sizeHours(o.size), files: o.files }));
  const blockers = (k) => blockersOf(fresh.tickets[k] ?? {});
  return placedMoves(Object.values(fresh.tickets), {
    ...resortOpts,
    thresholdH: moveThresholdMin(configOr('move-threshold')) / 60,
    finished: (t) => FINISHED.includes(t.state),
    finish: (keys) => projectedFinish(keys, { workers: concurrency, cloudWorkers, cloud, hoursOf, scope: resortOpts.scope, blockers, running, held, places: (f) => placesFor(ctx, f) }),
  });
}

// Each file of r's at its budget: the file, its places, the running tickets of this batch that fill
// them (`by`), its handoffs that could start their next session (`handoff`, ctx.handoffFills; for a
// ticket not itself handed off, leaving out those below it where it is at the front), the tickets at
// the front above it that
// take the file first (`front`; for a handoff, each not itself held) and the repo's other batches'
// (`elsewhere`, { key, batch, handoff? }). A front ticket counts handoffs above it alone, and a handoff
// front tickets above it alone, so the two never hold each other.
// A running sweep (isSweepKey) fills no place for another ticket; a handed-off one keeps its places, as
// any handoff does. A new sweep waits instead while any of its files is named by anyone, sweeps
// included, each file having one place for it, until its wait is released (sweepGo).
// The sync try of the PR next to merge is held by none: it only brings the base into edits already made.
export const budgetHolds = (ctx, r) => {
  const { isSweepKey, sweepGo, atFront, above, runningKeys, reviewKeys, handedOffKeys, handoffFills, all, elsewhereRunning } = ctx;
  const holds = [];
  if (reviewOnlyTry(r) || syncTryNext(r)) return holds;
  const newTicket = !toHandoff(r);
  const quiet = newTicket && isSweepKey(r.key);
  if (quiet && sweepGo.has(r.key)) return holds;
  const counts = (k) => quiet || !isSweepKey(k);
  const placedNew = newTicket && atFront(r);
  for (const f of budgetFiles(ctx, r.key)) {
    const by = [...runningKeys].filter((k) => k !== r.key && !reviewKeys.has(k) && counts(k) && budgetFiles(ctx, k).includes(f));
    const handoff = newTicket ? [...handedOffKeys].filter((k) => k !== r.key && !runningKeys.has(k) && handoffFills(k) && budgetFiles(ctx, k).includes(f) && !(placedNew && above(r.key, k))) : [];
    const front = newTicket ? [] : all.filter((t) => t.key !== r.key && atFront(t) && above(t.key, r.key) && counts(t.key) && budgetFiles(ctx, t.key).includes(f) && budgetHolds(ctx, t).length === 0).map((t) => t.key);
    const elsewhere = elsewhereRunning.filter((o) => o.key !== r.key && !runningKeys.has(o.key) && (newTicket || !o.handoff) && (quiet || !o.sweep || o.handoff) && o.files.includes(f))
      .map(({ key, batch, handoff: h }) => ({ key, batch, ...(h ? { handoff: true } : {}) }));
    if (!by.length && !handoff.length && !front.length && !elsewhere.length) continue;
    const k = quiet ? 1 : placesFor(ctx, f);
    if (by.length + handoff.length + front.length + elsewhere.length >= k) holds.push({ file: f, k, by, handoff, front, elsewhere });
  }
  return holds;
};

// The files and tickets that hold a pending handoff back, as its handoff wait records them
// (pass/deadlines.mjs): [{ file, with: [key, or "key in batch <label>"] }], or null where none does.
// Only what fills a place counts: a file at its budget only with the front tickets above it (`front`),
// none of them started yet, is no collision hold, so the handoff's deadline keeps running (#1667).
export const collisionHolds = (ctx, r) => {
  const holds = budgetHolds(ctx, r).filter((h) => h.by.length + h.handoff.length + h.elsewhere.length >= h.k);
  return holds.length ? holds.map((h) => ({ file: h.file, with: [...h.by, ...h.handoff, ...h.elsewhere.map((o) => `${o.key} in ${batchLabel(o.batch)}`)] })) : null;
};
