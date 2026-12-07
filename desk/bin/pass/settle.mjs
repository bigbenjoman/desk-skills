// Settle verbs: mechanical fixes the pass makes itself, each behind preconditions code checks, each
// logged with how to undo it. The reconcile step (pass/reconcile.mjs) gathers each verb's reads and calls
// it; a verb starts no process and reads nothing itself. No settle verb is a command a decider is given.
//
// A verb is { id, preconditions(state) -> { ok, why }, act(state) -> the settle action's fields,
// undo(state) -> the command that undoes it }. `why` names the first precondition that failed.
//
// Config §3b has one row per verb (its id): off, shadow or on, unset off. At shadow the verb changes
// nothing and logs one would-do line. A PR close is also under config §3 pr-close-superseded: at yes
// the PR is closed, at ask the person is given one item for it and it stays open, at no it is left. A
// mirrored link is under config §3 jira-edit the same way.
import { DESK_PR_FENCE } from './ticketless-prs.mjs';
import { loginIn } from '../gate.mjs';
import { mergedPrs, recordedPr } from '../queue-store.mjs';
import { HELD_PREFIX, keyPattern } from '../batch-state.mjs';
import { repoOfPr } from './pr-status.mjs';
import { blockersFact } from '../desk-q-eta.mjs';
import { projectOf } from '../link-requests.mjs';
import { hasCommit, isAncestor } from '../clears-when.mjs';

export const RELEASE_LANDED = 'settle-release-landed';
export const CLOSE_SUPERSEDED = 'settle-close-superseded';
export const LINK_MIRROR = 'settle-link-mirror';
export const ADOPT_PR = 'settle-adopt-pr';
export const SETTLE_ROWS = Object.freeze([RELEASE_LANDED, CLOSE_SUPERSEDED, LINK_MIRROR, ADOPT_PR]);
// The §3 row a PR close is asked under.
export const CLOSE_GRANT = 'pr-close-superseded';
// The §3 row a mirrored link is made or removed under.
export const LINK_GRANT = 'jira-edit';

const MODES = ['off', 'shadow', 'on'];
// Each verb's mode, from `read(rowId)`: unset or unknown is off.
export function settleModes(read) {
  return Object.fromEntries(SETTLE_ROWS.map((r) => {
    const v = String(read(r) ?? '').trim().toLowerCase();
    return [r, MODES.includes(v) ? v : 'off'];
  }));
}

// What a verb remembers it did, so the same verb on the same target at the same head runs once.
export const ranId = (verb, target, head) => `${verb}|${target}|${head ?? ''}`;

const ok = { ok: true, why: null };
const no = (why, more = {}) => ({ ok: false, why, ...more });

// Why open PR `p` may not be one desk closes: it lacks desk's body fence, another account opened it, or it
// is into another base than `s.base`. Null where it is desk's. `s.handle` is desk's logins, comma-joined.
export function notDeskPr(p, s) {
  const n = p.number;
  if (!String(p.body ?? '').includes(DESK_PR_FENCE)) return `PR #${n} carries no desk fence, so a person may have opened it`;
  const author = p.author?.login ?? null;
  if (!author || !loginIn(author, s.handle)) return `PR #${n} was opened by ${author ?? 'an unread account'}, not by desk's account`;
  if (p.baseRefName !== s.base) return `PR #${n} is into ${p.baseRefName}, not ${s.base}`;
  return null;
}
const fixPending = (t, n) => !!t.fix && !t.fix.finished && Number(t.fix.pr) === Number(n);

// A held ticket whose every blocker has landed on its base is released.
//   state: { key, blockers: [{ key, landed }], outside, base }, `landed` true, false or null where it was not
//   read, `outside` the blockers held in no batch (held_outside), which queue.mjs hold refuses
export const releaseLanded = Object.freeze({
  id: RELEASE_LANDED,
  preconditions(s) {
    if (!s.blockers?.length) return no(`${s.key} is held behind no blocker`);
    const unmet = s.blockers.find((b) => b.landed !== true);
    if (unmet) return no(`${unmet.key} has not landed on ${s.base}${unmet.landed == null ? ' (not read)' : ''}`);
    return ok;
  },
  act: () => ({ verb: 'release' }),
  undo: (s) => {
    const by = s.blockers.map((b) => b.key);
    if (!s.outside?.length) return `queue.mjs hold ${s.key} ${by.join(' ')}`;
    return `queue.mjs set ${s.key} state=parked "held_by=${by.join('|')}" "held_outside=${s.outside.join('|')}" park.kind=hold "park.question=${HELD_PREFIX}: blocked by ${by.join(', ')}"`;
  },
});

// An open desk PR of a ticket whose work another PR for the same ticket has merged is closed unmerged.
//   state: { pr: { number, body, author, baseRefName, createdAt }, ticket, by: { pr, state, mergedAt } (the
//   superseding PR as read now; state null where unread), handle (desk's logins, comma-joined), base, repo }
export const closeSuperseded = Object.freeze({
  id: CLOSE_SUPERSEDED,
  preconditions(s) {
    const n = s.pr.number;
    const theirs = notDeskPr(s.pr, s);
    if (theirs) return no(theirs);
    if (s.by.state !== 'MERGED') return no(`PR #${s.by.pr}, which would supersede it, has not merged (${s.by.state ? `it is ${s.by.state.toLowerCase()}` : 'it could not be read'})`);
    const opened = Date.parse(s.pr.createdAt ?? ''), merged = Date.parse(s.by.mergedAt ?? '');
    if (!Number.isFinite(opened) || !Number.isFinite(merged)) return no(`when PR #${n} opened or PR #${s.by.pr} merged could not be read`);
    if (opened >= merged) return no(`PR #${n} was opened after PR #${s.by.pr} merged, so it is later work`);
    if (s.ticket.state === 'running') return no(`a worker is running on ${s.ticket.key}`);
    if (fixPending(s.ticket, n)) return no(`a fix try on PR #${n} is still to run`);
    return ok;
  },
  act: (s) => ({
    verb: 'close', pr: s.pr.number,
    comment: `desk is closing this PR unmerged: PR #${s.by.pr} for ${s.ticket.key} merged${s.by.mergedAt ? ` at ${s.by.mergedAt}` : ''} and supersedes it.`
      + ` To reopen it: \`${closeSuperseded.undo(s)}\`, or the Reopen button below.\n(${s.ticket.key}/desk-autopilot ${CLOSE_SUPERSEDED})`,
  }),
  undo: (s) => `gh pr reopen ${s.pr.number}${s.repo ? ` --repo ${s.repo}` : ''}`,
});

// A ticket's dependency written as a line of its description, mirrored as the Blocks link autopilot reads.
// Only a line reading exactly "Blocked by <KEY>" counts, any case, one key, an optional leading bullet.
const BLOCKED_BY_LINE = /^\s*(?:[-*•]+\s+)?blocked by\s+([A-Za-z][A-Za-z0-9_]*-[0-9]+)\s*$/i;
// The keys `text`'s "Blocked by <KEY>" lines name, uppercased, once each, in order.
export function blockedByLines(text) {
  const keys = String(text ?? '').split(/\r?\n/).map((l) => BLOCKED_BY_LINE.exec(l.replace(/\\-/g, '-'))?.[1]?.toUpperCase()).filter(Boolean);
  return [...new Set(keys)];
}
// What the link mirror reads of an issue, from `desk-jira get <KEY> --json`: its description and the keys
// it is blocked by, as the rest of desk reads them.
export const issueOf = (raw) => ({
  exists: true,
  description: String(raw?.fields?.description ?? ''),
  blockedBy: blockersFact(raw).map((b) => b.key),
});
// The desk-jira arguments that make and remove the link "key is blocked by other".
export const linkArgs = (key, other) => ['link', key, 'blocked-by', other];
export const unlinkArgs = (key, other) => ['unlink', key, other, 'Blocks'];
const command = (args) => `desk-jira ${args.join(' ')}`;

// A "Blocked by <KEY>" line with no Blocks link to KEY gets one; a link the mirror made whose line has gone
// is removed. A link a person made is never the mirror's: it is neither recorded nor removed.
//   state: { key, other, line (the line is in key's description), linked (key is blocked by other in Jira),
//   mirrored (the mirror made that link), exists (other read as an issue: true, false, or null unread),
//   cycle (the chain other -> ... -> key a link would close, or null), walked (the cycle check finished) }
export const linkMirror = Object.freeze({
  id: LINK_MIRROR,
  preconditions(s) {
    if (!s.line) {
      if (!s.mirrored) return no(`the Blocks link from ${s.other} was not made by desk`);
      if (!s.linked) return no(`${s.key} is no longer blocked by ${s.other}`);
      return ok;
    }
    if (s.linked) return no(`${s.key} is already blocked by ${s.other}`);
    if (projectOf(s.other) !== projectOf(s.key)) return no(`${s.other} is in another project than ${s.key}`);
    if (s.exists === false) return no(`${s.other} does not exist`);
    if (s.exists !== true) return no(`${s.other} could not be read`);
    if (s.cycle) return { ok: false, why: `linking it would make a cycle: ${s.cycle.join(' is blocked by ')}`, cycle: s.cycle };
    if (!s.walked) return no(`whether linking ${s.other} makes a cycle could not be read`);
    return ok;
  },
  act: (s) => (s.line ? { verb: 'link', other: s.other } : { verb: 'unlink', other: s.other }),
  command: (s) => command((s.line ? linkArgs : unlinkArgs)(s.key, s.other)),
  undo: (s) => command((s.line ? unlinkArgs : linkArgs)(s.key, s.other)),
});
// How often one ticket's description and links are read again, and how many issues one cycle check reads.
export const MIRROR_EVERY_MS = 15 * 60 * 1000;
export const MIRROR_WALK_MAX = 30;

// Of two open desk PRs for one ticket, the one whose head holds the other's is adopted as the ticket's
// PR, and the other is closed unmerged. Neither holding the other is the person's (`apart` on the result).
//   state: { ticket, prs: [p, q] (as closeSuperseded reads a PR, lower number first), holds: [p's head
//   holds q's, q's head holds p's] (true, false or null unread), handle, base, repo }
// With both heads the same, the one the ticket records is kept, else the one on its branch, else p.
export function adoptedOf(s) {
  const [p, q] = s.prs;
  const t = s.ticket;
  const mine = (x) => [t.result?.pr, t.draft_pr].some((n) => n != null && Number(n) === Number(x.number));
  let keep = s.holds[0] ? p : q;
  if (s.holds[0] && s.holds[1]) keep = mine(q) && !mine(p) ? q : mine(p) ? p : q.headRefName === t.branch && p.headRefName !== t.branch ? q : p;
  return { keep, drop: keep === p ? q : p };
}
// The queue fields adopting `keep` writes on ticket `t`, each as [field, value now, value adopted].
const adoptFields = (t, keep, drop) => [
  ['result.pr', t.result?.pr ?? null, keep.number],
  ['branch', t.branch ?? null, keep.headRefName],
  ['draft_pr', t.draft_pr ?? null, Number(t.draft_pr) === Number(drop.number) ? null : t.draft_pr ?? null],
].filter(([, was, to]) => String(was ?? '') !== String(to ?? ''));
export const adoptPr = Object.freeze({
  id: ADOPT_PR,
  preconditions(s) {
    for (const p of s.prs) { const theirs = notDeskPr(p, s); if (theirs) return no(theirs); }
    if (s.ticket.state === 'running') return no(`a worker is running on ${s.ticket.key}`);
    const fixing = s.prs.find((p) => fixPending(s.ticket, p.number));
    if (fixing) return no(`a fix try on PR #${fixing.number} is still to run`);
    const [p, q] = s.prs;
    if (s.holds.some((h) => h == null)) return no(`whether PR #${p.number} or PR #${q.number} holds the other's head could not be read`);
    if (!s.holds[0] && !s.holds[1]) return no(`neither PR #${p.number} nor PR #${q.number} holds the other's commits`, { apart: true });
    const { keep } = adoptedOf(s);
    // A fix try runs in the ticket's worktree, on the branch it holds, so the branch moves only with none.
    if (s.ticket.worktree && keep.headRefName !== s.ticket.branch) return no(`its worktree holds ${s.ticket.branch ?? 'another branch'}, not PR #${keep.number}'s ${keep.headRefName}, so a fix try there would miss it`);
    return ok;
  },
  act: (s) => {
    const { keep, drop } = adoptedOf(s);
    return {
      verb: 'adopt', pr: drop.number, adopt: keep.number,
      fields: adoptFields(s.ticket, keep, drop).map(([f, , to]) => `${f}=${to ?? 'null'}`),
      comment: `desk is closing this PR unmerged: PR #${keep.number} for ${s.ticket.key} holds every commit of its head (${String(drop.headRefOid ?? '').slice(0, 9)}), and is ${s.ticket.key}'s PR now.`
        + ` To reopen it: \`${adoptPr.undo(s)}\`, or the Reopen button below.\n(${s.ticket.key}/desk-autopilot ${ADOPT_PR})`,
    };
  },
  undo: (s) => {
    const { keep, drop } = adoptedOf(s);
    const back = adoptFields(s.ticket, keep, drop).map(([f, was]) => `${f}=${was ?? 'null'}`);
    const reopen = `gh pr reopen ${drop.number}${s.repo ? ` --repo ${s.repo}` : ''}`;
    return back.length ? `${reopen}, then queue.mjs set ${s.ticket.key} ${back.join(' ')}` : reopen;
  },
});

// Whether the clone `git(args)` runs in ({ok, code, out}) has commit `sha`, PR #`pr`'s head, fetching the
// PR's ref first where it does not.
export const havePrHead = (git, sha, pr) => hasCommit(git, sha) || (git(['fetch', '-q', 'origin', `refs/pull/${pr}/head`]).ok && hasCommit(git, sha));

// Whether the head `head` of PR `pr` holds commit `of`, the head of PR `ofPr`, in the clone `git(args)`
// runs in. A head the clone lacks is fetched from its PR's ref. Null where git cannot say.
export function headContains(git, { head, pr, of, ofPr }) {
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(String(head ?? '')) || !sha.test(String(of ?? ''))) return null;
  try { return havePrHead(git, of, ofPr) && havePrHead(git, head, pr) ? isAncestor(git, of, head) : null; } catch { return null; }
}

// The ticket of `tickets` whose PR `p` (in `repo`, §0 GitHub repo) is, by its head branch or a PR it
// recorded, never by a title that names a key (another ticket's PR may); null where none is, or more than
// one is. A recorded number its PR status names in another repo is that repo's PR, not `p`.
export function prTicket(p, tickets, repo) {
  const n = Number(p.number);
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const recorded = (t, x) => { const r = recordedPr(t, x); return !r.url || repoOfPr(r.url) === here; };
  const own = tickets.filter((t) => (t.branch && t.branch === p.headRefName)
    || [t.result?.pr, t.draft_pr, t.pr_status?.pr].some((x) => x != null && Number(x) === n && recorded(t, x))
    || new RegExp(keyPattern(String(t.key))).test(String(p.headRefName ?? '')));
  return own.length === 1 ? own[0] : null;
}

// The PR in `repo` (§0 GitHub repo) that may supersede open PR `n` of ticket `t`, whose merge the caller
// reads: the PR it was recorded done by, else its own PR (result.pr, as a replacement shipped outside its
// worker is recorded) where its PR status names it in this repo, else its latest kept merge, where that is
// another PR. A merge kept with another repo's url is that repo's PR, whose number here is some other PR,
// so it is never one. Null where none is.
export function supersedingPr(t, n, repo) {
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const current = t?.result?.pr != null ? recordedPr(t, t.result.pr) : null;
  const kept = mergedPrs(t).filter((m) => !m.url || repoOfPr(m.url) === here).map((m) => m.pr).reverse();
  const own = [t?.done_by?.pr, current?.url && repoOfPr(current.url) === here ? current.pr : null, ...kept]
    .filter((x) => x != null && Number(x) !== Number(n));
  return own.length ? Number(own[0]) : null;
}
