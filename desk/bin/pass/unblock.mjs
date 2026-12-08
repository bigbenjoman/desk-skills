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
// Whether a blocker merged elsewhere reads GitHub, so a ticket's blockers are read at most once every
// IDLE_RECHECK_MS (base_move.read), as the outside holds are, and each blocker once a pass.
//
// A generator (run-phase.mjs runSteps), pure: it yields each read and write as an action. Actions ("->"
// is what the handler returns):
//   unpromoted {key, into}       -> intake.mjs unpromotedBase(key, into): {branch, state, ...}, or null
//   running {}                   -> the repo's other running batches, [{name, base}], name null for standing
//   transfer {key, to, retarget} -> queue.mjs transfer's {ok, out}
//   epic-line {line}             a line of the report's epic list
// beside the shared `set` and `report`.
import { holdsKept, stoppedHold, capacityHold, IDLE_RECHECK_MS } from '../batch-state.mjs';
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

// The exact command that moves `key` from this batch (`batch`, null for standing) into `to`.
export const moveCommand = (queueBin, batch, key, to, retarget) =>
  `node ${queueBin}${batch ? ` --batch ${batch}` : ''} transfer ${key} ${to ?? 'standing'}${retarget ? ' --retarget' : ''}`;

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
  for (const t of Object.values(s.tickets)) {
    // A child of this feature batch's epic stays in it (DS-1138 Decisions, 2026-12-08): a move it would
    // make is named in the report, never made.
    const child = !!s.epic && s.triage[t.key]?.epic?.key === s.epic;
    // A condition the person set (hold --until) does not go with a move: it stays here under it.
    if (t.held_until) continue;
    const waits = outsideWaits(t, s.triage[t.key] ?? null, s.tickets);
    if (!waits.length) continue;
    // Read within the interval, the blocker and branch it found stand, if it still waits on exactly the
    // blockers that read covered: one added since may sit on another base, which the read never weighed.
    const kept = t.base_move;
    const same = Array.isArray(kept?.waits) && kept.waits.length === waits.length && waits.every((k) => kept.waits.includes(k));
    let found = null;
    if (kept?.read && same && s.now - Date.parse(kept.read) < IDLE_RECHECK_MS) {
      if (!kept.blocker || !waits.includes(kept.blocker)) continue;
      found = { blocker: kept.blocker, branch: kept.branch };
    } else {
      const elsewhere = new Map();
      for (const p of waits) {
        if (!asked.has(p)) asked.set(p, yield { type: 'unpromoted', key: p, into: s.defaultBranch });
        const u = asked.get(p);
        // A branch already promoted into this base brings the code here: the outside holds lift it. So
        // does the repo's default branch, which a feature base syncs from.
        const synced = u?.branch === s.repoDefault && s.defaultBranch !== s.repoDefault;
        if (u?.branch && u.state !== 'merged' && !synced && !elsewhere.has(u.branch)) elsewhere.set(u.branch, p);
      }
      // Blockers on two other bases: no one batch has them all, and a move to either would move it back.
      if (elsewhere.size === 1) { const [[branch, blocker]] = elsewhere; found = { blocker, branch }; }
      if (!s.dry) yield set(t.key, `base_move=${JSON.stringify({ read: new Date(s.now).toISOString(), waits, ...(found ?? {}) })}`);
    }
    if (!found) continue;
    running ??= (yield { type: 'running' }) ?? [];
    const dest = running.find((b) => b.base === found.branch);
    if (!dest) continue;
    const withPr = t.state === 'done';
    const why = `${found.blocker}, which ${withPr ? 'its PR waits on' : 'holds it'}, merged into ${found.branch}, the base of ${where(dest)}, and is not on ${s.defaultBranch}`;
    if (child) { yield epicLine(`base move: ${t.key}: ${why}, but it is a child of this batch's epic ${s.epic}, so it stays here`); continue; }
    if (withPr) {
      const foreign = notDeskPr(t, s.logins);
      if (foreign) { yield epicLine(`base move: ${t.key}: ${why}, but ${foreign}, so it is left alone`); continue; }
    }
    const cmd = moveCommand(s.queueBin, s.batch, t.key, dest.name, withPr);
    if (shadow) { yield epicLine(`base move (${s.dry ? 'dry run' : 'shadow'}): ${t.key}: ${why}: would run ${cmd}`); continue; }
    const r = yield { type: 'transfer', key: t.key, to: dest.name ?? 'standing', retarget: withPr };
    if (r?.ok) yield epicLine(`base move: ${t.key}: ${why}: ${r.out}`);
    else yield waitOn(t.key, 'step',`${t.key}: ${why}, so it waits here until that reaches ${s.defaultBranch}; moving it there was refused (${String(r?.out ?? 'no output').split('\n').pop()}): settle that, then run ${cmd}`);
  }
}
