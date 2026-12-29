// The needs-you item for the PRs a platform outage holds (pass/fix-tries.mjs decideOutage) while config §3
// lets desk re-run nothing: one for the repo, naming the row and every PR desk-q leaves to it
// (desk-q-model.mjs prNeed, `on` OUTAGE_HOLD). The hold ends only when a re-run passes, so it is the row's to
// settle, not each PR's. done records nothing: the item goes once desk may re-run them or none is held.
import { readAsks } from './asks.mjs';
import { prStatusOf } from './batch-state.mjs';
import { heldFile } from './build-memo.mjs';
import { repoClassKey, repoClassPerm } from './desk-env.mjs';
import {
  WARN,
  prNeed,
} from './desk-q-model.mjs';
import {
  OUTAGE_HOLD_FILE,
  heldByOutage,
  outageHoldAt,
} from './fix-tries.mjs';
import { failedLatest } from './gate.mjs';
import { andList } from './needs-you-contract.mjs';
import { standingDir } from './needs-you-shared.mjs';
import { join } from 'node:path';

// The ask that settles that row (narrowed-rows.mjs), as needs-you.mjs words and answers it.
export { OPTION_SAYS, answerNarrowed } from './narrowed-rows.mjs';

export const OUTAGE_HOLD = 'outage-hold';

// The checks an outage holds in batch `r`, which desk-q-model.mjs holdContext reads as `outageHold` only where
// config §3 lets the pass re-run none, or null with no state folder.
export const outageHoldOf = (r) => (r.stateDir ? heldFile(['outage hold', r.stateDir], () => outageHoldAt(join(r.stateDir, OUTAGE_HOLD_FILE))) : null);

// A PR red only on checks an outage holds while config §3 lets the pass re-run none (`ctx.outageHold`), as
// prNeed's `merging`: the row holds it, so it is no step of its own. Else null.
export function outageHeld(ctx, ps, red, merging) {
  const h = ctx.outageHold && heldByOutage(ctx.outageHold, ps?.pr, ps?.head, red);
  return h && { ...merging([`${h.names.join(', ')} red in a platform outage`, WARN], [' · held while config §3 lets desk re-run nothing, one item for the repo', null]), on: OUTAGE_HOLD, names: h.names, since: h.since };
}

// The same for ticket `t`'s draft, `red` the checks its undraft record says a code fix is wanted for. One red on
// a cancelled or ended run is left to the person by the re-run row alone (undraft.mjs `held_by`), with no
// such list, so its failed checks are read from the PR. One held on checks GitHub does not require is the
// person's choice (pass/undraft.mjs optionalOutage), an item of its own.
export function outageHeldDraft(ctx, t, red, merging) {
  const u = t.undraft, ps = prStatusOf(t);
  if (u?.not_required) return null;
  const names = u?.call === 'checks' ? red : u?.call === 'person' && u.held_by === 'ci-rerun' ? failedLatest(ps?.checks ?? []).map((c) => c.name) : null;
  return names?.length ? outageHeld(ctx, ps, names, merging) : null;
}

// What the hold keeps ticket `t` of batch `b`'s open PR on, as prNeed gives it, or null where it holds none of it.
export function outageHolds(b, t) {
  if (!b.ctx?.outageHold || prStatusOf(t)?.state !== 'OPEN') return null;
  const n = prNeed(b.q, t, b.ctx, null);
  return n.on === OUTAGE_HOLD ? n : null;
}

export function outageHoldItems(batches) {
  const held = batches.flatMap((b) => Object.values(b.q.tickets ?? {}).flatMap((t) => {
    const n = outageHolds(b, t);
    return n ? [{ b, key: t.key, pr: prStatusOf(t).pr, names: n.names, since: n.since }] : [];
  }));
  if (!held.length) return [];
  const r = batches.find((b) => b.batch == null) ?? held[0].b, dir = standingDir(r);
  const row = repoClassKey(r.slug, 'ci-rerun'), perm = repoClassPerm(r.slug, 'ci-rerun');
  const names = [...new Set(held.flatMap((h) => h.names))].sort(), one = held.length === 1;
  const since = held.map((h) => h.since).filter(Boolean).sort()[0] ?? null;
  const ask = readAsks(dir).find((a) => a.settles === 'standing' && a.rows?.includes(row));
  const said = `config §3 ${row} is "${perm}"`;
  return [{ r, dir, t: { key: OUTAGE_HOLD }, item: { kind: OUTAGE_HOLD, repoLevel: true,
    need: `${andList(held.map((h) => `PR #${h.pr} (${h.key})`))} ${one ? 'is' : 'are'} held on ${andList(names.map((n) => `"${n}"`))}, red with one platform error on several PRs${since ? ` since ${since.split('T')[0]}` : ''}, and desk re-runs nothing while ${said}`
      + (ask ? `. An earlier desk release wrote that value, and ask:${ask.id} asks whether to restore it` : ''),
    putOffNeed: `held on ${names.join(', ')} since ${since ?? 'unknown'} while ${said}`,
    actions: [['done', `${ask ? `answer ask:${ask.id} with restore` : `set §3 ${row} to yes with /desk-setup, or re-run one of the checks yourself once the platform is back`}, then say done: the next pass reads the row and the checks again, and this item goes once desk may re-run them or they pass`], ['not-now']],
    doneSays: `noted: the next pass reads §3 ${row} and the checks again, and this item goes once desk may re-run them or they pass; done records nothing.`,
    since: Date.parse(since) || null } }];
}
