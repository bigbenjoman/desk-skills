// A PR the person put back to draft, held until another PR merges: `queue.mjs hold <TICKET> --until
// "<owner/name>#<n> merged" --reason "<why>"` on a ticket whose PR the last pass recorded as held
// (`undraft` held). Each pass reads the named PR (pass/undraft.mjs): merged, the held one goes on as any
// draft does where config §3 standing-undraft is yes, else it comes back to the person; closed without
// merging, it comes back too; not readable, it stays held. Only the person records one: a PR body that
// says not to merge before another PR (mergeFirstIn) is only what needs-you recommends a hold from.
//
// The ticket's `draft_hold`:
//   { pr, repo, n, reason, at,                 its own PR, the PR waited for, why, and when it was recorded
//     seen: { for, state, unread },            what the last pass read of the PR waited for
//     released,                                the pass let the held PR go on
//     past }                                   its PR was put back to draft again since, so it holds nothing
// `seen.for`, `released` and `past` name the hold they are about by its `at`, so one a pass writes just as
// the person records another says nothing of the new one.
import { prStatusOf } from './batch-state.mjs';
import { sameRepo } from './desk-env.mjs';
import { tapWaiting } from './standing.mjs';

export const MERGED_FORM = '"<owner/name>#<n> merged"';
const MERGED = /^([A-Za-z0-9][\w.-]*\/[\w.-]+)#(\d+)\s+merged$/i;

// `raw` as { repo, n }, or null where it is not that form.
export function parseMerged(raw) {
  const m = MERGED.exec(String(raw ?? '').trim());
  return m ? { repo: m[1], n: Number(m[2]) } : null;
}

export const refOf = (h) => `${h.repo}#${h.n}`;

// A PR the person put back to draft, which the last pass recorded as their hold (`undraft` held):
// nothing undrafts or merges it until they undraft it, or a hold they recorded on it ends.
export const heldDraft = (t) => {
  const ps = prStatusOf(t);
  return ps?.state === 'OPEN' && ps.isDraft === true && t.undraft?.call === 'held' && (t.undraft.pr == null || t.undraft.pr === ps.pr);
};

// The hold recorded on ticket t's PR #n, released or not, or null: one a pass found past is none.
const holdOn = (t, n) => {
  const h = t?.draft_hold;
  return h?.repo && h.n && h.at && h.past !== h.at && Number(h.pr) === Number(n) ? h : null;
};
// Whether that hold is about the PR's last move to draft: one put back again since is a new hold of the
// person's. `redrafts` are its convert_to_draft events, oldest first (undraft.mjs personHold).
const covers = (h, redrafts) => !(Date.parse(redrafts?.at(-1)?.at ?? '') > Date.parse(h.at));
// The hold on PR #n a later redraft has put past, or null. The pass records it `past`, for the readers
// with no events: desk-q, needs-you, and personHold before its events are read.
export function draftHoldPast(t, n, redrafts) {
  const h = holdOn(t, n);
  return h && !covers(h, redrafts) ? h : null;
}
// The hold on PR #n still in force, or null.
export function draftHoldOn(t, n, redrafts = []) {
  const h = holdOn(t, n);
  return h && h.released !== h.at && covers(h, redrafts) ? h : null;
}
// Whether a pass released PR #n from the hold on it, and nobody has put it back to draft since: neither
// by an event, nor since desk itself took it out of draft (`undraft` ready).
export function draftReleased(t, n, redrafts = []) {
  const h = holdOn(t, n);
  return !!h && h.released === h.at && covers(h, redrafts) && t.undraft?.call !== 'ready';
}

// What a held draft's recorded hold says now, for desk-q and needs-you: { hold, over, unread }, `over`
// 'MERGED' or 'CLOSED' once the last pass read the PR waited for so, or null for one with no hold.
export function draftHoldNow(t) {
  const hold = heldDraft(t) ? draftHoldOn(t, prStatusOf(t).pr) : null;
  if (!hold) return null;
  const seen = hold.seen?.for === hold.at ? hold.seen : null;
  return { hold, over: ['MERGED', 'CLOSED'].includes(seen?.state) ? seen.state : null, unread: seen?.unread ?? null };
}
// The same, only while it still waits: nothing of it is the person's.
export const draftWaits = (t) => { const d = draftHoldNow(t); return d && !d.over ? d : null; };
// The PRs queue `q` keeps for the person's tap to merge (standing.mjs tapWaiting), less those so held.
export const tapDue = (q) => tapWaiting(q).filter((h) => !Object.values(q.tickets ?? {}).some((t) => draftWaits(t) && Number(prStatusOf(t).pr) === h.pr));

export const unreadWords = (why) => (why ? `, which could not be read (${why})` : '');
export const overWords = (d) => `${refOf(d.hold)} ${d.over === 'MERGED' ? 'merged' : 'closed without merging'}`;

export const holdCmd = (key, ref) => `node ~/.claude/desk/bin/queue.mjs hold ${key} --until "${ref} merged" --reason "${BODY_REASON}"`;
export const BODY_REASON = 'its body says not to merge it before then';

// Whether a hold of ticket `key`'s PR on { repo, n } would wait, through the holds other tickets of
// `tickets` carry, on that PR itself: neither would ever be released. `here` is this repo.
export function holdLoops(tickets, key, ref, here) {
  const seen = new Set([key]);
  for (let at = ref; at && sameRepo(at.repo, here);) {
    const t = Object.values(tickets ?? {}).find((x) => Number(prStatusOf(x)?.pr) === at.n);
    if (!t) return false;
    if (seen.has(t.key)) return t.key === key;
    seen.add(t.key);
    at = heldDraft(t) ? draftHoldOn(t, at.n) : null;
  }
  return false;
}

// ---- what a PR body says ---------------------------------------------------------------------------
// "Do not merge (this) before …", "must not be merged until …", "merge only after …".
const NOT_BEFORE = /\b(?:do\s+not|don['’]t|must\s+not|mustn['’]t|should\s+not|shouldn['’]t|cannot|can['’]t|never|not\s+to)\b[^;]*?\bmerg(?:e|ed|ing)\b[^;]*?\b(?:before|until|till)\b/i;
const ONLY_AFTER = /\b(?:only\s+(?:be\s+)?merged?|merged?\b[^;]*?\bonly)\b[^;]*?\b(?:after|once)\b/i;
// A PR as a body names one: its URL, `acme/web#12`, `acme/web 12`, `web PR #12`, `PR 12` or `#12`.
const PR_NAMED = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)|(?<![\w./#-])(?:([\w.-]+(?:\/[\w.-]+)?)(?:['’]s)?(\s+(?:(?:PR|pull\s+request)\s*)?#?|#)|#)(\d+)\b/gi;

// The PR one match names, as { repo, n }: null for one in a repo desk cannot read (not configured, or a
// name two of them have), undefined for a number that names no PR. A repo is one of `repos`
// ([owner/name], the configured ones), by its full name or by its name alone.
function namedPr([whole, urlRepo, urlN, name, gap, num], { here, repos }) {
  const n = Number(urlN ?? num), saysPr = whole.includes('#') || /\b(?:PR|request)\s*$/i.test(gap ?? '');
  if (urlRepo || name?.includes('/')) {
    const repo = repos.find((x) => sameRepo(x, urlRepo ?? name));
    return repo ? { repo, n } : urlRepo || saysPr ? null : undefined;
  }
  const short = name ? repos.filter((x) => sameRepo(x.split('/')[1], name)) : [];
  if (short.length) return short.length === 1 ? { repo: short[0], n } : null;
  // `#12` straight after a word is that word's, a repo desk does not know; standing alone it is this repo's.
  if (gap === '#') return null;
  return saysPr || /^(?:PR|request)$/i.test(name ?? '') ? { repo: here, n } : undefined;
}

// The PR a body says its own must not merge before, as { repo, n }, or null: the first one named in such
// a sentence after its "before". `own` is the PR the body is of.
export function mergeFirstIn(body, { here, own = null, repos = [] }) {
  const known = { here, repos: repos.some((x) => sameRepo(x, here)) ? repos : [here, ...repos] };
  const text = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/^```[\s\S]*?^```/gm, '');
  for (const s of text.split(/(?<=[.!?])\s+|\n\s*\n|\n(?=\s*(?:[-*#>|]|\d+\.)\s)/)) {
    const m = NOT_BEFORE.exec(s) ?? ONLY_AFTER.exec(s);
    if (!m) continue;
    for (const x of s.slice(m.index + m[0].length).matchAll(PR_NAMED)) {
      const ref = namedPr(x, known);
      if (ref === null) break;
      if (ref && !(sameRepo(ref.repo, here) && ref.n === Number(own))) return ref;
    }
  }
  return null;
}
