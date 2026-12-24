// The step of a pass that ends claims on checks after merge (needs-you.mjs claim), so needs-you lists
// each check for the person again:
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
import { followChecks } from '../needs-you.mjs';
import {
  claimsIn,
  clearClaim,
  lapseClaim,
} from '../not-now.mjs';

// `register` is the pass's not-now register, `q` its queue, `state` its state folder and `hours` the §3b
// row (undefined where it does not read). A dry run writes nothing. Claims that lapse in one pass are one
// push, as a session can leave many.   -> { clears, push }: report lines, and pushes as { key, text }
export function endCheckClaims({ register, q, slug, state, hours, dry, now = Date.now() }) {
  const clears = [], push = [], lapsed = [];
  let listed = null;
  // Whether needs-you lists the check once its claim ends: not one put off, dropped, done or not yet due.
  const back = (key) => {
    try { listed ??= new Set(followChecks({ slug, stateDir: state, q }, register, now).map((f) => f.t.key)); } catch { return true; }
    return listed.has(key);
  };
  // Whether `write` ended claim `c`, said in the report; one already ended since `register` was read says nothing.
  const end = (c, why, again, write) => {
    const who = `${claimerText(c)}'s claim`;
    try { if (!dry && !write()) return false; } catch (e) {
      clears.push(`${c.item}: ${who} ${why}, but it could not be released (${e.message}); the next pass tries again`);
      return false;
    }
    clears.push(`${c.item}: ${dry ? 'would release' : 'released'} ${who}: it ${why}${again ? ', so needs-you lists the check for you again' : ''}`);
    return again && !dry;
  };
  for (const c of claimsIn(register)) {
    if (c.item.startsWith('follow:') && claimExpired(c, now)) {
      if (end(c, `lapsed unrun after ${CLAIM_MAX_DAYS} days`, back(c.item), () => lapseClaim(c, state, new Date(now).toISOString()))) lapsed.push(c);
      continue;
    }
    const holding = holdingOf(q, c.item);
    if (!heldPast(c, holding, hours, now)) continue;
    const why = `has held ${holding.flow} past ${hours}h (§3b ${CLAIM_ROW})`;
    if (end(c, why, true, () => clearClaim(c.item, state))) push.push({ key: `claim:${slug}:${c.item}:${c.at}`, text: `desk ${slug}: ${c.item} is yours again: ${claimerText(c)}'s claim ${why}` });
  }
  if (lapsed.length) {
    const one = lapsed.length === 1;
    push.push({ key: `claim-lapsed:${slug}:${lapsed.map((c) => `${c.item}@${c.at}`).join()}`,
      text: `desk ${slug}: ${lapsed.map((c) => c.item).join(', ')} ${one ? 'is' : 'are'} yours again: ${one ? 'its claim' : 'their claims'} lapsed unrun after ${CLAIM_MAX_DAYS} days` });
  }
  return { clears, push };
}
