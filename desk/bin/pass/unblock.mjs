// The unblock step: waits on a blocker that code can end by moving the ticket, ended so. pass.mjs calls it
// right after the outside holds, with its handlers.
//
// Config §3b "Auto-unblock" (auto-unblock: off, shadow, on; unset is off) and one row per rule (unset is
// on); a rule runs at the lower of the two (reconcile-modes.mjs modesUnder). At shadow it reads what the rule
// needs and logs what it would do, moving nothing; off, it reads nothing.
//
// The rule, "Unblock: move to the blocker's base" (unblock-base-move): a ticket held behind a blocker in
// no batch (held_outside), or one whose open PR's merge waits on one (merge_after), where that blocker's
// code merged into the base of another running batch and has not reached this batch's base (every such
// blocker on that one base), joins that batch (queue.mjs transfer), where its hold lifts once that batch's pass reads it landed. An open PR
// goes with it (transfer --retarget), moved onto that base pinned to its recorded head, but only a PR desk
// opened: one adopted, on another branch or by another account is left alone, and said so. A move the
// transfer refuses (a worktree holding work origin lacks, a hold that cannot go) is handed to the person
// with the exact command, every pass until it moves or the wait ends: a PR whose head carries its feature
// base's own commits among them, with a note to rebase it first. A child of a feature batch's own epic
// stays in that batch: the move it would make is named in the report, every pass, and not made.
//
// The tickets held behind it, directly or through one another, go with it in the one move (transfer
// --chain). So a chain is tried once, from its front, and moves whole or not at all: one of them that
// cannot go keeps them all, and is named with why. A front the person or a session holds keeps its chain too,
// as does a ticket behind it with a blocker whose code is on this base and not on the other: the move would
// start it without that code (base_move.leaves, {TICKET: [its blockers]}, or null for a ticket one of whose
// blockers could not be read).
//
// A ticket whose blockers' code is split over two bases stays where it is: two blockers on two other
// bases, or one on another base and one on this base that the other lacks. So a move only goes to a base
// holding every blocker this one holds and one more, and no later pass moves the ticket back. Its hold
// then names each blocker still to come and the branch it has to reach (base_move.split, {BLOCKER: the
// branch it is on}, which desk-q reads too), until no blocker is split so.
//
// Whether a blocker merged elsewhere reads GitHub, so a ticket's blockers are read at most once every
// IDLE_RECHECK_MS (base_move.read), as the outside holds are, and each blocker once a pass.
//
// A generator (run-phase.mjs runSteps), pure: it yields each read and write as an action. Actions ("->"
// is what the handler returns):
//   unpromoted {key, into}       -> intake.mjs unpromotedBase(key, into): {branch, state, ...}, or null
//   on-base {key, base}          -> whether key's code is on branch base (intake.mjs blockerTruth onBase), null unread
//   running {}                   -> the repo's other running batches, [{name, base}], name null for standing
//   transfer {key, to, retarget} -> queue.mjs transfer --chain's {ok, out}
//   epic-line {line}             a line of the report's epic list
// beside the shared `set` and `report`.
import { holdsKept, stoppedHold, capacityHold, parkKind, blockedQuestion, chainBehind, personHeld, IDLE_RECHECK_MS } from '../batch-state.mjs';
import { closedUnlanded, isEpic } from '../desk-q-eta.mjs';
import { keysOf } from '../desk-q-model.mjs';
import { blockersOf } from '../queue-states.mjs';
import { set, notDeskPr, waitOn } from './shared.mjs';
import { modesUnder } from '../reconcile-modes.mjs';

export const MASTER_ROW = 'auto-unblock';
export const BASE_MOVE = 'unblock-base-move';
export const RULES = Object.freeze([BASE_MOVE]);
export const unblockModes = (read) => modesUnder(read, MASTER_ROW, RULES);

const epicLine = (line) => ({ type: 'epic-line', line });

// The blockers in no batch that hold ticket `t` here, each linked in its triage record `rec`: those
// holding a held ticket's start (held_outside, while still among its holds: a release leaves it behind),
// or an open PR's merge (merge_after). Never an epic, which lands only through its epic PR, nor one
// closed without landing.
export function outsideWaits(t, rec, tickets) {
  if (t.state === 'running' || t.park?.claim?.session) return [];
  const linked = (k) => (Array.isArray(rec?.blockers) ? rec.blockers : []).find((b) => b?.key === k);
  const open = t.state === 'done' && t.result?.pr != null && t.pr_status?.state === 'OPEN';
  const keys = open ? keysOf(t.merge_after)
    : holdsKept(t) && !stoppedHold(t) && !capacityHold(t) ? keysOf(t.held_outside).filter((k) => blockersOf(t).includes(k)) : [];
  return keys.filter((k) => !tickets[k] && linked(k) && !closedUnlanded(linked(k)) && !isEpic({ name: linked(k).type }));
}

// The exact command that moves `key`, with what is held behind it, from this batch (`batch`, null for
// standing) into `to`.
export const moveCommand = (queueBin, batch, key, to, retarget) =>
  `node ${queueBin}${batch ? ` --batch ${batch}` : ''} transfer ${key} ${to ?? 'standing'} --chain${retarget ? ' --retarget' : ''}`;

// Ticket `t` as it would read were nothing but its blockers holding it: a hold until release keeps them in
// its park.
const onlyBlocked = (t) => ({ ...t, held_by: t.park?.held_by ?? t.held_by, held_outside: t.park?.held_outside ?? t.held_outside, park: { kind: 'hold' } });

// The tickets, each after those it is held behind.
function frontFirst(tickets) {
  const out = new Set();
  const seen = new Set();
  const visit = (t) => {
    if (seen.has(t)) return;
    seen.add(t);
    for (const k of blockersOf(t)) if (Object.hasOwn(tickets, k)) visit(tickets[k]);
    out.add(t);
  };
  Object.values(tickets).forEach(visit);
  return out;
}

const sameKeys = (kept, keys) => Array.isArray(kept) && kept.length === keys.length && keys.every((k) => kept.includes(k));

// Each blocker of `split` ({BLOCKER: the branch it is on}), and the branch `base` it still has to reach.
const reachWords = (split, base) => Object.entries(split).map(([p, on]) => `${p} is merged into ${on} and still has to reach ${base}`).join('; ');
// The write that words ticket `t`'s hold for `split`, or as any hold on its blockers where nothing is split
// (null), where it is a hold on blockers that does not read so already.
function* nameHold(t, split, base) {
  const question = blockedQuestion(blockersOf(t), split ? reachWords(split, base) : undefined);
  if (t.state === 'parked' && parkKind(t) === 'hold' && blockersOf(t).length && t.park.question !== question) yield set(t.key, `park.question=${question}`);
}

// The snapshot: tickets, epic (this batch's epic, if a feature batch), triage (each ticket's record),
// defaultBranch (this batch's base), repoDefault (the repo's default branch), modes
// (unblockModes), now (in ms), dry, logins (E.verdictLogins), queueBin, batch (this batch's name, null
// for standing).
export function* decideBaseMoves(s) {
  const mode = s.modes?.[BASE_MOVE] ?? 'off';
  if (mode === 'off') return;
  const shadow = mode !== 'on' || s.dry;
  const where = (b) => (b.name ? `batch ${b.name}` : 'the standing batch');
  const asked = new Map();
  let running;
  const placed = new Map();
  function* onBase(key, base) {
    const k = `${key}\t${base}`;
    if (!placed.has(k)) placed.set(k, yield { type: 'on-base', key, base });
    return placed.get(k);
  }
  // The linked blockers of a ticket (its triage record `rec`), those it still waits on included, whose code
  // is on this base and not on `branch`: a move there would leave it behind. `on` holds the ones already
  // found on another branch and not here. Null when one could not be read. Every base takes the default
  // branch in, so a move off it leaves nothing behind.
  function* onlyHere(rec, on, branch) {
    if (s.defaultBranch === s.repoDefault) return [];
    const only = [];
    let unread = false;
    for (const b of Array.isArray(rec?.blockers) ? rec.blockers : []) {
      if (!b?.key || on[b.key] || closedUnlanded(b) || isEpic({ name: b.type })) continue;
      const here = yield* onBase(b.key, s.defaultBranch);
      if (here === false) continue;
      const there = here ? yield* onBase(b.key, branch) : null;
      if (there === false) only.push(b.key);
      else if (there !== true) unread = true;
    }
    return only.length || !unread ? only : null;
  }
  // The tickets of each chain already tried, moved or not.
  const tried = new Set();
  for (const t of frontFirst(s.tickets)) {
    if (tried.has(t.key)) continue;
    const behind = chainBehind(s.tickets, t.key);
    // A child of this feature batch's epic stays in it: a move it would make is named in the report,
    // never made.
    const child = s.epic ? [t.key, ...behind].find((k) => s.triage[k]?.epic?.key === s.epic) : undefined;
    // A condition the person set (hold --until) does not go with a move: it stays here under it. So does
    // any ticket a person holds, and with it what waits behind it, which the report says.
    if (t.held_until && !behind.length) continue;
    const person = personHeld(t);
    const waits = outsideWaits(person && behind.length && t.state === 'parked' ? onlyBlocked(t) : t, s.triage[t.key] ?? null, s.tickets);
    const kept = t.base_move;
    if (!waits.length) {
      // The last blocker to come has landed here: the hold no longer names a branch to reach.
      if (kept?.split && !shadow) { yield* nameHold(t, null, s.defaultBranch); yield set(t.key, 'base_move=null'); }
      continue;
    }
    // Read within the interval, the blocker and branch it found stand, if it still waits on exactly the
    // blockers that read covered, with the same tickets behind it on the same blockers: one added since may
    // sit on another base, or have a blocker that does, and one lifted since landed here, which the read
    // never weighed.
    const chain = behind.map((k) => [k, ...blockersOf(s.tickets[k])].join(' '));
    const same = sameKeys(kept?.waits, waits) && sameKeys(kept.chain ?? [], chain);
    let found = null;
    let split = null;
    let leaves = null;
    if (kept?.read && same && s.now - Date.parse(kept.read) < IDLE_RECHECK_MS) {
      split = kept.split ?? null;
      leaves = kept.leaves ?? null;
      if (kept.blocker && waits.includes(kept.blocker)) found = { blocker: kept.blocker, branch: kept.branch };
    } else {
      const elsewhere = new Map();
      const on = {};
      let unread = false;
      for (const p of waits) {
        if (!asked.has(p)) asked.set(p, yield { type: 'unpromoted', key: p, into: s.defaultBranch });
        // A merged PR stays merged, so no answer for a blocker last found on a branch is a read that failed.
        const u = asked.get(p) ?? (kept?.split?.[p] ? { branch: kept.split[p], state: 'none' } : null);
        // A branch already promoted into this base brings the code here: the outside holds lift it. So
        // does the repo's default branch, which a feature base syncs from.
        const synced = u?.branch === s.repoDefault && s.defaultBranch !== s.repoDefault;
        if (!u?.branch || u.state === 'merged' || synced) continue;
        // One whose code is on this base too is no reason to leave it.
        const here = yield* onBase(p, s.defaultBranch);
        if (here) continue;
        if (here !== false) unread = true;
        on[p] = u.branch;
        if (!elsewhere.has(u.branch)) elsewhere.set(u.branch, p);
      }
      // Blockers on two bases, two others or this one and another: no one batch has them all, and a move
      // to either would move it back.
      let only = [];
      if (elsewhere.size === 1) {
        const [[branch, blocker]] = elsewhere;
        only = yield* onlyHere(s.triage[t.key], on, branch);
        if (only === null) unread = true;
        if (!unread && !only.length) found = { blocker, branch };
        // What the move would leave behind for the tickets that go with it, the blockers moving too aside.
        const moving = Object.fromEntries([t.key, ...behind].map((k) => [k, branch]));
        for (const k of found ? behind : []) {
          const left = yield* onlyHere(s.triage[k], moving, branch);
          if (left === null || left.length) leaves = { ...leaves, [k]: left };
        }
      }
      // A read that failed keeps a split already recorded.
      if (elsewhere.size > 1 || only?.length || (elsewhere.size && unread && kept?.split)) {
        split = on;
        yield epicLine(`base move: ${t.key}: stays in this batch: ${reachWords(split, s.defaultBranch)}${only?.length ? `; ${only.join(', ')} ${only.length === 1 ? 'is' : 'are'} on ${s.defaultBranch} and not on ${[...elsewhere.keys()][0]}` : ''}`);
      }
      if (!s.dry) yield set(t.key, `base_move=${JSON.stringify({ read: new Date(s.now).toISOString(), waits, ...(chain.length ? { chain } : {}), ...(found ?? {}), ...(split ? { split } : {}), ...(leaves ? { leaves } : {}) })}`);
    }
    if (!shadow && !person && (split || kept?.split)) yield* nameHold(t, split, s.defaultBranch);
    if (!found) continue;
    running ??= (yield { type: 'running' }) ?? [];
    const dest = running.find((b) => b.base === found.branch);
    if (!dest) continue;
    const withPr = t.state === 'done';
    const why = `${found.blocker}, which ${withPr ? 'its PR waits on' : 'holds it'}, merged into ${found.branch}, the base of ${where(dest)}, and is not on ${s.defaultBranch}`;
    for (const k of behind) tried.add(k);
    const stay = behind.length ? `so it stays here, with ${behind.join(', ')} held behind it` : 'so it stays here';
    if (person) { yield epicLine(`base move: ${t.key}: ${why}, but it is ${person}, ${stay}`); continue; }
    if (child) { yield epicLine(`base move: ${t.key}: ${why}, but ${child === t.key ? 'it' : child} is a child of this batch's epic ${s.epic}, ${stay}`); continue; }
    if (leaves) {
      const words = Object.entries(leaves).map(([k, on]) => (on ? `${k} needs ${on.join(', ')}, on ${s.defaultBranch} and not on ${found.branch}` : `a blocker of ${k} could not be read`)).join('; ');
      yield epicLine(`base move: ${t.key}: ${why}, but ${words}, ${stay}`);
      continue;
    }
    if (withPr) {
      const foreign = notDeskPr(t, s.logins);
      if (foreign) { yield epicLine(`base move: ${t.key}: ${why}, but ${foreign}, so it is left alone`); continue; }
    }
    const cmd = moveCommand(s.queueBin, s.batch, t.key, dest.name, withPr);
    if (shadow) { yield epicLine(`base move (${s.dry ? 'dry run' : 'shadow'}): ${t.key}: ${why}: would run ${cmd}${behind.length ? `, which takes ${behind.join(', ')} held behind it too` : ''}`); continue; }
    const r = yield { type: 'transfer', key: t.key, to: dest.name ?? 'standing', retarget: withPr };
    if (r?.ok) yield epicLine(`base move: ${t.key}: ${why}: ${r.out}`);
    else yield waitOn(t.key, 'step',`${t.key}: ${why}, so it waits here until that reaches ${s.defaultBranch}; moving it there was refused (${String(r?.out ?? 'no output').split('\n').pop()}): settle that, then run ${cmd}`);
  }
}
