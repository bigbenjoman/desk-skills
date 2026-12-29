// The needs-you items for the open PRs under the person's handle that no ticket owns (pass.mjs
// ticketless_prs): one a PR, but one in all for those desk opened for its own housekeeping, in every repo.
// needs-you.mjs lists, counts and answers both.
import { createHash } from 'node:crypto';
import { deskHome, mergeGrant, repoConfigValue, repoPermissionOrUnset, repoStandingAnswer, repoStateOf, wakeMergeDriver } from './desk-env.mjs';
import { andList, ghRepoOf, timeOf } from './desk-q-model.mjs';
import { batchSkip, lightLoopRuns, sweptRecords } from './driver-sweep.mjs';
import { mergeCommand } from './gate.mjs';
import { approve, covers, housekeepingKind, readApprovals, refsRelease } from './housekeeping.mjs';
import { baseOf, defaultOf } from './needs-you-reads.mjs';
import { finite, one, readable, standingDir } from './needs-you-shared.mjs';
import * as WT from './needs-you-waiting.mjs';
import { plural } from './page-words.mjs';

// ---- a PR no ticket owns: one item a PR ----------------------------------------------------------
// desk adopts it, with its body fence or without (DS-1460): the merge driver merges it once green and
// clean-reviewed at its head, and it is no item at all, since nothing in it waits on what only the
// person has. Only where §3 does not grant merging outright, it goes into §0 Default branch and §4
// Main deploys production is not `no`, or §4 Local review command is unset (no review can be read at its
// head), is the merge the person's: then it is an item, naming that row,
// until a person merges or closes it. Each one a
// pass records is one item, listed once for its repo however many of its batches record it, on the
// standing batch where that one does. done records nothing: the next pass that finds the PR merged or
// closed drops it. One with a review requested from someone else (`waiting_on`, pass/ticketless-prs.mjs
// waitingOn) waits on that reviewer, not the person: `waitingOn` names them, and collect and needsCount
// keep it out of the person's items (so out of desk-q's count and the idle unblock push) until the
// review is answered and the next pass drops the request.
export const TICKETLESS = 'ticketless:';
const reviewersOf = (p) => (Array.isArray(p.waiting_on) ? p.waiting_on.filter(Boolean).map(String) : []);
// Whose word merges for batch `r`: 'config' (§3's own grant), 'batch' (the person's approval) or null.
const grantOf = (r) => { try { return mergeGrant(r.q, (id) => repoPermissionOrUnset(r.slug, id)).by; } catch { return null; /* a grant that cannot be read is none */ } };
// §4 Main deploys production where merging into batch `r`'s base would deploy it, `unset` with no row, else null.
function prodRow(r) {
  if (baseOf(r) !== defaultOf(r)) return null;
  const row = String(repoConfigValue(r.slug, 'main-deploys-prod') ?? '').trim().toLowerCase().split(/\s+/)[0] || 'unset';
  return row === 'no' ? null : row;
}
// Why no loop of the merge driver reaches PR `p` of batch `r`, or null where one does. The driver's sweep
// skips any batch, the standing one too, not handed over, with no tickets (a named one), being archived or
// with no merge grant (merge-driver-repo.sh batches), so a PR that no batch it sweeps records, read across
// all of the repo's batches whatever the view's scope, waits on no batch loop, unless the driver's light loop
// runs its base. That loop leaves a PR from the default branch alone (merge-driver.sh base_prs).
function unsweptWhy(r, p) {
  const skip = batchSkip(r.slug, r.batch, r.q, r.stateDir);
  if (!skip || sweptRecords(r.slug, p.pr)) return null;
  if (grantOf(r) === 'config' && p.branch !== defaultOf(r) && lightLoopRuns(r.slug, baseOf(r), defaultOf(r))) return null;
  return `no batch the merge driver sweeps records it (it skips ${r.batch == null ? 'the standing batch' : `batch ${r.batch}`}: ${skip})`;
}
// The person's merge of PR `p`, by the command that refuses while its clean review ran with no Codex seat.
const pinned = (r, p) => `pinned to its head (${mergeCommand(p.pr, ghRepoOf(r))})`;
// Why the merge is the person's, or null where the merge driver merges it (DS-1460 AC2, AC4): `need` in
// full, and `why` in words every batch that records the PR shares, which its put-off is keyed on.
function ticketlessHold(r, p) {
  const opened = p.fence === false ? 'is under your handle with no desk fence' : 'was opened by a desk session';
  const settle = `review it, then merge it yourself, ${pinned(r, p)}, or close it`;
  // A batch's Stage 3 approval covers its own PRs only: the driver merges this one only under §3's own grant.
  if (grantOf(r) !== 'config') {
    let row = 'config §3 autopilot-merge and pr-merge-green are not both yes';
    try { const a = repoStandingAnswer(r.slug, 'merge'); if (a.by === 'row') row = a.why; } catch { /* the rows it reads when unset */ }
    return { why: 'config §3 does not grant its merge', need: `${opened}, and no ticket owns it, but ${row}, so desk does not merge it: ${settle}` };
  }
  const prod = prodRow(r);
  if (prod) {
    return { why: 'its merge deploys production', need: `${opened}, and no ticket owns it, but merging it into ${baseOf(r)} deploys production (§4 Main deploys production is ${prod}), so desk does not merge it: ${settle}${prod !== 'unset' ? '' : `; if a merge into ${baseOf(r)} deploys nothing, set the row to no with /desk-setup`}` };
  }
  // With no §4 Local review command, no review can be read at its head and no worker is sent to it, so
  // the driver holds it for a person (merge-driver.sh REVIEW_HOLD): the review is the person's.
  const review = String(repoConfigValue(r.slug, 'local-review') ?? '').trim().toLowerCase().split(/\s+/)[0];
  if (!review || review === 'todo' || review === 'none') {
    return { why: 'no review can be read at its head', need: `${opened}, and no ticket owns it, but no review can be read at its head (§4 Local review command is ${review || 'unset'}) and no worker reviews a PR no ticket owns, so desk does not merge it: ${settle}` };
  }
  // Last, as the holds above stand whichever batch records it.
  const unswept = unsweptWhy(r, p);
  return unswept && { why: 'no batch the merge driver sweeps records it', need: `${opened}, and no ticket owns it, but ${unswept}, so no batch's loop merges it: ${settle}` };
}
// Each recorded PR once for its repo, on a batch the driver sweeps where one records it, else on one it
// skips, so a PR a swept batch also records is not held for one it skips: [{ r, p }]. Among either, the
// standing batch comes first, then the named ones by name, whatever order `batches` is in.
function ticketlessOnce(batches) {
  const seen = new Set();
  const rank = (x) => (batchSkip(x.slug, x.batch, x.q, x.stateDir) != null ? 2 : 0) + (x.batch == null ? 0 : 1);
  return batches.filter((r) => !r.error && Array.isArray(r.q?.ticketless_prs)).map((r) => ({ r, at: rank(r) }))
    .sort((a, b) => a.at - b.at || String(a.r.batch).localeCompare(String(b.r.batch)))
    .flatMap(({ r }) => r.q.ticketless_prs.filter((p) => p?.pr != null && !seen.has(`${r.slug}#${p.pr}`) && seen.add(`${r.slug}#${p.pr}`)).map((p) => ({ r, p })));
}
// Whether PR `p` is in the one housekeeping item: one waiting on its requested reviewer is theirs, as any is.
const isHousekeeping = (p) => !!housekeepingKind(p?.branch) && !reviewersOf(p).length;
// The adopted ones the merge driver merges by itself (DS-1460 AC2): no item, only a line among the PRs
// that move without the person, so one held red, in conflict or with no clean review at its head is
// still in sight. So is a housekeeping PR the person approved. -> [{ r, key, pr, text }], as `moving` lists them.
const ADOPTED = 'no ticket owns it, so desk adopted it: the merge driver merges it once it is green and clean-reviewed at its head, outside §4 Merge holds (no worker is sent, so a red check, a conflict or no clean review there holds it; its log says which)';
export function adoptedTicketless(prs) {
  const moves = ({ r, p }, text) => ({ r, key: `${TICKETLESS}${p.pr}`, pr: p.pr, text });
  return [
    ...prs.filter(({ r, p }) => !isHousekeeping(p) && !reviewersOf(p).length && ticketlessHold(r, p) == null).map((x) => moves(x, ADOPTED)),
    ...housekeepingPrs(prs).filter((e) => !asked(e)).map((e) => moves(e, `desk's own housekeeping, which you approved at ${short(e.p.head)}: the merge driver takes it out of draft and merges it once it is green at that commit (its log says what holds it)`)),
  ];
}
// It is put off for the repo, in the standing batch's register, on words that name no batch, title or
// base, so a put-off holds whichever of its batches a list reads it from.
// `prs`, here and in adoptedTicketless, is ticketlessNow's, so one whose reviewer has just answered is in one list or the other.
export const ticketlessNow = (batches, readsOf = () => null) => ticketlessOnce(batches).map(({ r, p }) => ({ r, p: WT.freshTicketless(readsOf(`${TICKETLESS}${p.pr}`), r, p) })).filter(({ p }) => p);
export function ticketlessItems(prs) {
  return prs.filter(({ p }) => !isHousekeeping(p))
    .map(({ r, p }) => ({ r, p, hold: ticketlessHold(r, p) }))
    // One the merge driver merges by itself needs nothing of the person: no item (DS-1460 AC2).
    .filter(({ p, hold }) => reviewersOf(p).length || hold)
    .map(({ r, p, hold }) => ({ r, dir: standingDir(r), t: { key: `${TICKETLESS}${p.pr}` }, item: { kind: 'ticketless', repoLevel: true, pr: p.pr,
      ...(reviewersOf(p).length ? { waitingOn: reviewersOf(p), requests: WT.ticketlessRequests(r, p) } : {}),
      need: `PR #${p.pr}${p.title ? ` ("${one(p.title)}")` : ''} from ${p.branch} into ${baseOf(r)} ${reviewersOf(p).length ? `waits on ${andList(reviewersOf(p))}, its requested reviewer${reviewersOf(p).length === 1 ? '' : 's'}: it is yours again once the review is answered` : hold.need}`,
      ...(hold ? { putOffNeed: `PR #${p.pr} is yours to merge or close: ${hold.why}` } : {}),
      actions: [['done', 'once it is merged or closed, the next pass drops this item; done records nothing'], ['not-now']],
      since: reviewersOf(p).length ? WT.askedSince(p) : timeOf(p.since) } }));
}

// ---- desk's own housekeeping PRs (housekeeping.mjs): one item for every repo ------------------------
// Each is shown at the head and with the checks the last pass read. Approving pins every one shown at that
// head: the merge driver takes it out of draft and merges it once green there. One approved leaves the item
// unless a check is red, and one whose head moves since is back in it, unless only clean updates from its base
// moved it (housekeeping.mjs carry). One desk may not merge whatever the
// person approves (`hand`) stays, saying why, until a person merges it.
export const HOUSEKEEPING = 'housekeeping:';
const WHAT = { designs: 'moves design folders to design refs', templates: 'updates the repo\'s desk scripts' };
const short = (sha) => String(sha ?? '').slice(0, 9); // cut-ok: a sha
// Why only a person can merge PR `p` of batch `r`, whatever they approve here, or null.
function byHand(r, p) {
  if (!grantOf(r)) {
    let row = 'its merge grant cannot be read';
    try { row = repoStandingAnswer(r.slug, 'merge').why; } catch { /* said as unread */ }
    return `${row}, so desk merges nothing there`;
  }
  const prod = prodRow(r);
  if (prod) return `merging it into ${baseOf(r)} deploys production (§4 Main deploys production is ${prod})`;
  // The pass reads its holds when it records it; the merge driver's own record adds a hold check that failed.
  const held = r.q.ticketless_hold_green?.[p.pr];
  const hold = p.hold?.why ?? (held?.head === p.head ? held.hold : null);
  if (hold) return `it is under §4 Merge holds (${one(hold).replace(/^merge hold: /, '')})`;
  return unsweptWhy(r, p);
}
// Every housekeeping PR of `prs` (ticketlessNow's): [{ r, p, kind, target, approved, hand }].
function housekeepingPrs(prs) {
  const kept = new Map();
  const approvals = (r) => {
    if (!kept.has(r.slug)) { try { kept.set(r.slug, readApprovals(repoStateOf(r.stateDir))); } catch { kept.set(r.slug, {}); /* asked again, and approve says why it is refused */ } }
    return kept.get(r.slug);
  };
  return prs.filter(({ p }) => isHousekeeping(p)).map(({ r, p }) => ({ r, p, kind: housekeepingKind(p.branch), target: baseOf(r),
    approved: covers(approvals(r), p.pr, p.head, baseOf(r)).ok, hand: byHand(r, p) }));
}
const isRed = (e) => e.p.checks?.state === 'red';
const asked = (e) => !e.approved || isRed(e) || !!e.hand;
const checksText = ({ p }) => (!p.checks ? 'its checks not read yet' : p.checks.state === 'green' ? 'green'
  : `${p.checks.state === 'red' ? 'red' : 'waiting on its checks'}: ${p.checks.why.map(one).join(', ')}`);
const prText = (e) => `#${e.p.pr} (${WHAT[e.kind]}) at ${short(e.p.head) || 'a commit not read yet'}, ${checksText(e)}${e.hand ? `; merge this one yourself: ${e.hand}; ${pinned(e.r, e.p)}` : e.approved ? '; approved, and merged once green at that commit' : ''}`;

// The release sentence for the design-folder PRs, given refsRelease's answer.
function releaseText({ release, here }) {
  const what = release ? `desk release ${release} or later` : 'the first desk release that reads design refs (its description names it, as this computer could not)';
  const mine = here ? 'This computer has it' : here === false ? 'This computer does not have it, so run /desk-update here first; until then approving leaves them out' : 'Desk could not tell whether this computer has it';
  return `Each design-folder one needs ${what} on every computer that runs desk on its repo, which finds no designs without it once the pull request merges. ${mine}. Confirm the other computers have it before you approve or merge one`;
}
// Why the person is asked, naming the row that says so and its repos.
function askedText(entries) {
  const why = new Map();
  for (const { r } of entries) {
    const a = repoStandingAnswer(r.slug, 'merge');
    const row = a.answer === 'yes' ? 'no one has reviewed them' : a.why;
    why.set(row, new Set([...(why.get(row) ?? []), ghRepoOf(r)]));
  }
  return why.size ? `You are asked because ${[...why].map(([row, repos]) => `${row} in ${andList([...repos])}`).join(', and ')}` : null;
}

// The item, or none. `repos` are the batches a list loaded, `named` the repo it is scoped to or null, and
// `every()` every repo's batches. It is listed under a repo one of its PRs is in, the named one or the first
// `shown(repos)` gives, whose row is `row(repos, slug)`, and put off in desk's home. `release()` is refsRelease and `readsOf` ticketlessNow's.
export function housekeepingItems(repos, named, { every, shown, row, release = refsRelease, readsOf }) {
  if (!repos.some((b) => readable(b) && (!named || b.slug === named.slug) && (b.q.ticketless_prs ?? []).some((p) => housekeepingKind(p?.branch)))) return [];
  const entries = housekeepingPrs(ticketlessNow(every(), readsOf)).filter(asked);
  const has = (b) => entries.some((e) => e.r.slug === b.slug);
  const home = named ? [named].find(has) : shown(repos).find(has) ?? repos.find(has);
  const r = home && row(repos, home.slug);
  if (!r) return [];
  const byRepo = new Map();
  for (const e of entries) byRepo.set(ghRepoOf(e.r), [...(byRepo.get(ghRepoOf(e.r)) ?? []), e]);
  const open = entries.filter((e) => !e.approved && !e.hand && e.p.head);
  const refs = entries.some((e) => e.kind === 'designs' && (e.hand || !e.approved)) ? release() : null;
  const approves = open.filter((e) => e.kind !== 'designs' || refs.here !== false);
  const pins = entries.map((e) => `${e.r.slug}#${e.p.pr}@${e.p.head ?? ''}${e.approved ? ' approved' : ''}${e.hand ? ' by hand' : ''}`).sort().join(', ');
  const count = (n, word) => (n ? [`${n} ${word}`] : []);
  const green = entries.filter((e) => e.p.checks?.state === 'green').length, red = entries.filter(isRed).length;
  const lines = [
    `${plural(entries.length, 'pull request')} desk opened for its own housekeeping in ${plural(byRepo.size, 'repo')} (${[...count(green, 'green'), ...count(red, 'red'), ...count(entries.length - green - red, 'waiting on checks')].join(', ')})`,
    ...[...byRepo].map(([repo, es]) => `${repo}, ${es.length}: ${es.map(prText).join('; ')}`),
    askedText(entries.filter((e) => !e.approved && grantOf(e.r))), refs && releaseText(refs),
  ].filter(Boolean);
  return [{ r, dir: deskHome(), t: { key: `${HOUSEKEEPING}${createHash('sha256').update(pins).digest('hex').slice(0, 8)}` }, item: { kind: 'housekeeping', repoLevel: true, // cut-ok: a digest
    need: lines.join('. '), putOffNeed: pins,
    approves: approves.map(({ r: b, p, target }) => ({ slug: b.slug, repo: ghRepoOf(b), stateDir: b.stateDir, pr: p.pr, head: p.head, target })),
    actions: [...(approves.length ? [['approve', `takes ${approves.length === 1 ? 'it' : 'each'} out of draft and merges it once its required checks are green, only at the commit shown or after clean updates of it from its base; one that is red stays here until it is green, and one changed in any other way is asked again`]]
      : [['done', 'the next pass that finds each one merged, closed or green drops it from this item; until then it stays, and done records nothing']]), ['not-now']],
    since: finite(Math.min(...entries.map((e) => timeOf(e.p.since) ?? Infinity))) } }];
}
// Approve or done on the item: approve records each PR it covers for its repo and wakes that repo's merge driver.
export function housekeepingAnswer(i, verb, say) {
  if (verb === 'done') return say(true, 'noted: the next pass that finds each one merged, closed or green drops it from this item; done records nothing.');
  const done = [], refused = [];
  for (const slug of new Set(i.approves.map((a) => a.slug))) {
    const prs = i.approves.filter((a) => a.slug === slug), names = `${prs[0].repo} ${andList(prs.map((a) => `#${a.pr} at ${short(a.head)}`))}`;
    try { approve(repoStateOf(prs[0].stateDir), prs); done.push(names); } catch (e) { refused.push(`${names} (${one(e.message)})`); continue; }
    for (const dir of new Set(prs.map((a) => a.stateDir))) wakeMergeDriver(dir);
  }
  return say(!refused.length, `${[...(done.length ? [`approved ${done.join('; ')}: the merge driver takes each out of draft and merges it once green at that commit`] : []),
    ...(refused.length ? [`the approval could not be recorded for ${refused.join('; ')}`] : [])].join('. ')}.`);
}
// Whether an open PR in `batches`, one repo's, brings that repo's desk scripts up to date.
export const templatesPrOpen = (batches) => batches.some((b) => readable(b) && (b.q.ticketless_prs ?? []).some((p) => housekeepingKind(p?.branch) === 'templates'));
