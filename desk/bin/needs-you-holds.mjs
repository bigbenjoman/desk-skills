// Who holds a parked ticket or a check after merge, for needs-you.mjs: a session's live claim on an item
// (liveClaim, parkClaim), its claim in the queue (queue.mjs park --claimed-by), what a check's claim holds
// up (holdingOf, heldPast), and the claim a resume drops and, once refused, puts back (parkHolder,
// claimAfter). needs-you.mjs exports each of these as its own.
import {
  isHeld,
  sessionClaim,
  spinePark,
} from './batch-state.mjs';
import {
  claimHoursOf,
  claimLive,
  transcriptOf,
} from './claims.mjs';
import { followOnPending } from './harvest.mjs';
import { since } from './needs-you-shared.mjs';
import {
  claimOf,
  claimsIn,
  clearClaim,
  lapsedClaimOf,
  readRegister,
} from './not-now.mjs';

const FOLLOW = 'follow:', ASK = 'ask:';

// Whether item `i` is a session's to take, listed under For a session and never counted as the person's: a
// follow item every check of which a session can run or read (needs-you.mjs followWho), unless a claim on it
// lapsed unrun (withLapsed), or an ask saying one of desk's own flows stopped (stoppedFlow).
export const forSession = (i) => ['follow', 'ask'].includes(i.kind) && i.who === 'agent' && !i.lapsed;
// Item `item` of ask `a` in repo row `r`, a session's where the promises check raised it (asks.mjs `settles:
// 'promise'`): a fault in desk, which the person cannot answer. It carries `claim` while a session has a
// live one on it. Any other ask's item is returned as it is.
export function stoppedFlow(r, a, item, now = Date.now()) {
  if (a.settles !== 'promise') return item;
  const claim = liveClaim(r, `${ASK}${a.id}`, readRegister(r.stateDir), now);
  return { ...item, who: 'agent', ...(claim ? { claim } : {}),
    actions: [['done', null, 'it leaves the list by itself once the flow runs again; done takes it off now, and it is not raised again until the flow has run and stopped again'], ['not-now']] };
}
// The line heading the items `c` a session can take.
export function sessionText(c) {
  const flows = c.filter((i) => i.kind === 'ask').length, checks = c.length - flows;
  const what = [checks && `${checks} check${checks === 1 ? '' : 's'} after merge a session can run or read`, flows && `${flows} stopped flow${flows === 1 ? '' : 's'} of desk's own to look into`];
  return `For a session: ${what.filter(Boolean).join(' and ')}; claim one (claim <item> --by <session>)${checks ? ', or say done once it has run' : ''}.`;
}

// A session's claim on follow item `key` (needs-you.mjs claim), { item, session, at }, while it is live:
// the session's transcript has changed within the repo's §3b "Release idle claims after (hours)", counted
// from the claim at the latest (claimLive, as pass.mjs releases a ticket's claim). 0 never lapses while a
// transcript is there; with none the claim has lapsed, and the item needs the person again. Null where
// none is live. A claim for a person (claim --for) has no transcript, so it lapses that many hours after
// it was made, and with 0 never. A claim on a check something waits on (holdingOf) lapses once it has
// held that wait past those hours, however active its session is (heldPast). A claim on an ask ends after
// CLAIM_MAX_DAYS here, as the pass lapses only a check's.
export function liveClaim(r, key, register = readRegister(r.stateDir), now = Date.now()) {
  const c = claimOf(register, key);
  if (!c || (key.startsWith(ASK) && claimExpired(c, now))) return null;
  const { hours } = claimHoursOf(r.slug);
  if (heldPast(c, holdingOf(r.q, key), hours, now)) return null;
  if (c.person) return !(hours > 0) || now - (Date.parse(c.at) || 0) <= hours * 3600e3 ? c : null;
  return claimLive(transcriptOf(c.session), c.at, hours, now) ? c : null;
}
// What waits on follow item `key` of queue `q`, { flow, since } (ms), or null: the batch's archive, once
// the archive check has stamped the item's ticket promoted_at as it logs that the batch waits on its
// follow-on steps (batch.mjs archiveCheck). The archive can run from that time, so it has waited since.
export function holdingOf(q, key) {
  if (!String(key ?? '').startsWith(FOLLOW)) return null;
  const t = q?.tickets?.[String(key).slice(FOLLOW.length).split(':')[0]];
  const at = Date.parse(t?.promoted_at ?? '');
  return followOnPending(t) && Number.isFinite(at) ? { flow: `batch ${q.batch ?? 'standing'}'s archive`, since: at } : null;
}
// Whether claim `c` has held what waits on its item (`holding`, holdingOf) past `hours`, counted from the
// claim or the start of the wait, whichever is later. 0 never releases it.
export const heldPast = (c, holding, hours, now = Date.now()) => !!c && !!holding && hours > 0
  && now - Math.max(Date.parse(c.at) || 0, holding.since) > hours * 3600e3;
// How long a claim on a check after merge can last, however active its session is and whatever §3b
// "Release idle claims after (hours)" says: the next pass lapses an older one (pass/check-claims.mjs).
export const CLAIM_MAX_DAYS = 7;
export const claimExpired = (c, now = Date.now()) => now - (Date.parse(c.at) || 0) > CLAIM_MAX_DAYS * 24 * 3600e3;
export const claimerText = (c) => (c.session ? `session ${c.session}` : c.person);
// Follow item `f`, { r, t, item }, with `item.lapsed` and a line saying so where its last claim lapsed
// unrun. `rawNeed` keeps its need as it was, so an item put off stays put off when a claim on it lapses.
export function withLapsed(f, register) {
  const lapsed = lapsedClaimOf(register, f.t.key);
  if (!lapsed) return f;
  const { need } = f.item, end = ' Then say done.', who = claimerText(lapsed);
  const line = ` ${lapsed.session ? `Session ${lapsed.session}` : who} claimed it on ${String(lapsed.at).slice(0, 10)}, and the claim lapsed unrun after ${CLAIM_MAX_DAYS} days.`;
  return { ...f, item: { ...f.item, lapsed, rawNeed: need, need: need.endsWith(end) ? `${need.slice(0, -end.length)}${line}${end}` : `${need}${line}` } };
}
// Every check after merge or stopped flow under a live claim, put off or not, oldest claim first: those of
// the batches `scope` holds where `named`, else of every configured repo, a quiet one's included, and only
// the one keyed `only` where given. `sessionItems` is needs-you.mjs's own read of a batch's, as (r, reads,
// register). `list --item`, `list --json` and `claimed` read a claimed item through this.
export function claimedChecks({ named, scope, repos, only = null }, sessionItems, now) {
  return (named ? scope : repos).filter((x) => !x.error && (x.q || x.asks?.length)).flatMap((r) => {
    const register = readRegister(r.stateDir);
    if (!claimsIn(register).some((c) => (only ? c.item === only : c.item.startsWith(FOLLOW) || c.item.startsWith(ASK)))) return [];
    return sessionItems(r, null, register).map((f) => ({ ...f, ...f.item, claim: liveClaim(r, f.t.key, register, now), holding: holdingOf(r.q, f.t.key) }));
  }).filter((i) => i.claim && (!only || i.t.key === only)).sort((a, b) => Date.parse(a.claim.at) - Date.parse(b.claim.at));
}
// The words for claim `c` holding `holding` at `now`: "holding batch X's archive for 2d".
export const holdingText = (holding, now = Date.now()) => `holding ${holding.flow} for ${since(now - holding.since)}`;
// A check the listing session claimed that something waits on, under a line naming what it holds, so the
// session that took it on sees what its claim keeps waiting.
export const heldByText = (i, now) => [`Claimed by you, holding ${i.holding.flow}:`,
  `${i.r.word} ${i.t.key} ${i.kind} ${since(now - i.holding.since)} | ${i.need} | ${holdingText(i.holding, now)}: check it, then record ${i.r.word} ${i.t.key} done, and it goes ahead`];
// A claimed check `i` as a line: its repo, who claimed it, when and how long ago, then its whole text and,
// where something waits on it, what and for how long.
export const claimedText = (i, now) => `${i.r.word} ${i.t.key} (${i.r.repo}) claimed by ${claimerText(i.claim)} ${since(now - Date.parse(i.claim.at))} ago, at ${i.claim.at} | ${i.need}${i.holding ? ` | ${holdingText(i.holding, now)}` : ''}`;
// The same as data, for list --json's `checking`.
export const claimedJson = (i) => ({ repo: i.r.repo, batch: i.r.word, key: i.t.key, ticket: i.ticket ?? null, question: i.need,
  session: i.claim.session ?? null, person: i.claim.person ?? null, claimed_at: i.claim.at, holding: i.holding?.flow ?? null });

// A session's live claim on parked ticket `t` (claim <KEY> --by <session>), made since it last parked:
// desk-q's Waiting row "being handled by <session>". A park after the claim needs the person again.
export function parkClaim(r, t, register = readRegister(r.stateDir), now = Date.now()) {
  if (t?.state !== 'parked' || !t.key) return null;
  const c = liveClaim(r, t.key, register, now);
  return c && !(Date.parse(c.at) < Date.parse(t.park?.since ?? '')) ? c : null;
}
// The interactive session holding ticket `key` of the batch `r` (its slug and stateDir) whose queue is
// `q`, or null: its claim on the parked ticket (queue.mjs park --claimed-by), or its live claim made
// since the ticket last parked (parkClaim). A push for a ticket so held is left out (needs-you-contract.mjs
// pushList), the session being already on it. `register` is the not-now register to read claims from: a
// caller that must not write (a dry-run pass) hands its own read-only read, since parkClaim's default reads
// with writes on and so would append a pending migration.
export const pushClaim = (r, q, register = undefined) => (key) => {
  const t = q?.tickets?.[key];
  return sessionClaim(t)?.session ?? parkClaim(r, t, register)?.session ?? null;
};

// The session holding parked ticket `t` of batch `r`, or null: { session, queue, register, since },
// `queue` its claim in the queue (queue.mjs park --claimed-by) and `register` its live needs-you claim
// (claim --by), either null, and `since` the park's own, which tells it from a park that replaced it.
// A held park or a spine has neither, as no claim is taken on one. A claim marked dirty (its idle
// session left uncommitted work) is no queue claim here, as in desk-q: that park is the person's
// again, and its claim keeps the note a pass restores if the session comes back.
export function parkHolder(r, t, now = Date.now()) {
  if (t?.state !== 'parked' || isHeld(t) || spinePark(t)) return null;
  const queue = sessionClaim(t);
  let register = null;
  try { register = r.stateDir ? parkClaim(r, t, readRegister(r.stateDir), now) : null; } catch { /* an unreadable register holds no claim */ }
  return queue || register ? { session: queue?.session ?? register.session, queue, register, since: t.park?.since ?? '' } : null;
}

// Drops the queue claim of holder `h` (parkHolder) from ticket `ticket` of batch `r` before a resume
// acts, through `queueCmd` (needs-you.mjs's, as (r, args) -> { ok, out }): only the claim read, checked
// under the queue lock, so one taken since is never cleared. The refusal's text, or null once dropped.
export function dropHold(r, ticket, h, queueCmd) {
  if (!h.queue) return null;
  const c = queueCmd(r, ['set', ticket, 'park.claim=null', '--if', 'state=parked', '--if', `park.since=${h.since}`,
    '--if', `park.claim.session=${h.queue.session}`, '--if', `park.claim.at=${h.queue.at ?? ''}`, '--if', 'park.claim.dirty_at=']);
  return c.ok ? null : c.out || 'queue.mjs gave no reason';
}

// What became of claim `h`, dropped from ticket `ticket` for a resume, as a sentence led by a space. A
// resume taken leaves it dropped, its needs-you claim cleared too; one refused puts the queue's claim
// back on a ticket still parked, so its session keeps it, through `queueCmd` as in dropHold.
export function claimAfter(r, ticket, h, ok, now, queueCmd) {
  const who = h.session === process.env.CLAUDE_CODE_SESSION_ID ? 'this session' : `session ${h.session}`;
  if (ok) {
    if (h.register) { try { clearClaim(ticket, r.stateDir, new Date(now).toISOString()); } catch { /* the claim lapses once the ticket is no longer parked (parkClaim) */ } }
    return ` Its claim by ${who} was dropped.`;
  }
  if (!h.queue) return '';
  // Put back only on the same park, still unclaimed, checked under the queue lock: one no longer parked,
  // parked again since on another question, or claimed since by another session, is left as it now is.
  const c = queueCmd(r, ['set', ticket, `park.claim=${JSON.stringify(h.queue)}`, '--if', 'state=parked', '--if', `park.since=${h.since}`, '--if', 'park.claim=']);
  if (c.ok) return ` It stays claimed by ${who}.`;
  return /so it is not written \(--if /.test(c.out) ? '' : ` Its claim by ${who} was dropped and could not be put back (${c.out}).`;
}
