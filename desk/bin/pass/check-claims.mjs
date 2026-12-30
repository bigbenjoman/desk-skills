// The step of a pass that ends claims on checks after merge (needs-you.mjs claim), so needs-you lists
// each check for the person again, or as its owner's where it is someone else's step (itemOwner):
//   a claim older than CLAIM_MAX_DAYS lapses, whatever §3b "Release idle claims after (hours)" says, and
//   its item says the claim lapsed unrun (needs-you-holds.mjs withLapsed);
//   a claim that has held the batch's archive past those hours is released, however active its session
//   is: one that runs every few minutes would otherwise hold it for good. 0 never releases it.
import { CLAIM_ROW } from '../claims.mjs';
import {
  CLAIM_MAX_DAYS,
  claimExpired,
  claimerText,
  heldPast,
  holdingOf,
} from '../needs-you-holds.mjs';
import { followChecks, itemOwner } from '../needs-you.mjs';
import {
  claimsIn,
  clearClaim,
  lapseClaim,
  withLapse,
} from '../not-now.mjs';

// `register` is the pass's not-now register, `q` its queue, `state` its state folder and `hours` the §3b
// row (undefined where it does not read). A dry run writes nothing. Claims that lapse in one pass are one
// push, as a session can leave many, and one on someone else's step is pushed to nobody.
// -> { clears, push }: report lines, and pushes as { key, text }
export function endCheckClaims({ register, q, slug, state, hours, dry, now = Date.now() }) {
  const clears = [], push = [], lapsed = [];
  let listed = null;
  // Whether needs-you lists the check once its claim ends: not one put off, dropped, done or not yet due.
  const back = (key) => {
    try { listed ??= new Set(followChecks({ slug, stateDir: state, q, live: true }, register, now).map((f) => f.t.key)); } catch { return true; }
    return listed.has(key);
  };
  // Ends claim `c` with `write`, said in the report; one already ended since `register` was read says nothing.
  // Whose the check is, is read once the claim has ended, as a lapse can change it: a dry run, which ends
  // none, reads it from `after`, the register as it would then be. -> whether it is the person's again.
  const end = (c, why, again, write, after) => {
    const who = `${claimerText(c)}'s claim`;
    try { if (!dry && !write()) return false; } catch (e) {
      clears.push(`${c.item}: ${who} ${why}, but it could not be released (${e.message}); the next pass tries again`);
      return false;
    }
    const whose = again ? itemOwner({ slug, stateDir: state, q }, c.item, dry ? after : undefined) : null;
    clears.push(`${c.item}: ${dry ? 'would release' : 'released'} ${who}: it ${why}${again ? `, so needs-you lists the check ${whose ? `as ${whose}'s` : 'for you'} again` : ''}`);
    return again && !dry && !whose;
  };
  for (const c of claimsIn(register)) {
    if (c.item.startsWith('follow:') && claimExpired(c, now)) {
      const at = new Date(now).toISOString();
      if (end(c, `lapsed unrun after ${CLAIM_MAX_DAYS} days`, back(c.item), () => lapseClaim(c, state, at), withLapse(register, c, at))) lapsed.push(c);
      continue;
    }
    const holding = holdingOf(q, c.item);
    if (!heldPast(c, holding, hours, now)) continue;
    const why = `has held ${holding.flow} past ${hours}h (§3b ${CLAIM_ROW})`;
    if (end(c, why, true, () => clearClaim(c.item, state), register)) push.push({ key: `claim:${slug}:${c.item}:${c.at}`, text: `desk ${slug}: ${c.item} is yours again: ${claimerText(c)}'s claim ${why}` });
  }
  if (lapsed.length) {
    const one = lapsed.length === 1;
    push.push({ key: `claim-lapsed:${slug}:${lapsed.map((c) => `${c.item}@${c.at}`).join()}`,
      text: `desk ${slug}: ${lapsed.map((c) => c.item).join(', ')} ${one ? 'is' : 'are'} yours again: ${one ? 'its claim' : 'their claims'} lapsed unrun after ${CLAIM_MAX_DAYS} days` });
  }
  return { clears, push };
}
