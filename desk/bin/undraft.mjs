// Stage 7's undraft rule, scripted, so a batch nobody is watching undrafts exactly what a session would
// (desk-autopilot references/merging.md, Stage 7, "Undraft only once the PR is done and reviewed with no findings").
// pass.mjs reads each done ticket's open draft PR and asks undraftCall what to do with it:
//
//   ready   every fact holds and config §3 pr-ready allows it: gh pr ready, then the merge driver
//           merges it once it is green
//   wait    nothing for anyone to do yet: checks still running, or GitHub has not worked out whether
//           the head conflicts with its base (it reports UNKNOWN until it has, after every base move), or
//           only checks waiting on an offline self-hosted runner, and review gates, are not green
//           (runnerChecks): a queued one is left queued and a cancelled one re-run once the runner is
//           back. Any call names those checks as `offline`, for needs-you's item on the runner
//   rerun   every red check was cancelled, timed out or ended by the runner (out of memory, killed or
//           lost), so it never tested the code: where §3 ci-rerun is yes the pass reruns `runs` through
//           rerun.sh, within the merge driver's per-head cap and cooldown, once for one the runner ended
//           (`gate` is what rerun.sh reads); or a check stuck pending whose run has
//           completed, re-run as that one job (stuckCall)
//   repair  GitHub has had no mergeability answer past UNKNOWN_LIMIT_MS and §3 pr-update-branch is yes:
//           the pass updates its branch from its base once (gh pr update-branch) for a fresh merge ref,
//           and records the try as the undraft record's `unknown_repair` (repairSaid says it)
//   cancel  a check pending past PENDING_LIMIT_MS while its run is still in progress: the pass cancels
//           the run, once per check per head, so the next pass re-runs it as a cancelled check
//   build  every red check is one §4 Check builds names, and no build has run at this head: the pass
//           starts its command on the host, from its clean checkout of the default branch, with the
//           head as DESK_CHECK_HEAD and DESK_CHECK_TREE (check-build.mjs)
//   rebuilt that build succeeded: the pass re-runs the checks' runs with --failed, once per head
//   sync    that build failed at a head behind its base (cfg.behind): the pass sends it to a fix worker
//           that merges the base (fix-tries.mjs syncFix), and to the person once no try is left
//   evidence  screenshot cells are left and §4 Evidence workflow names the workflow that fills them:
//           the pass starts it, once per head (evidence.mjs), and the next pass reads the body again
//   evidence-failed  that run failed, or filled no cell: the pass groups the same failure across PRs
//           and starts one fix for the repo, which the PRs wait on (evidence.mjs evidenceFixPlan)
//   person  it stays draft until the person acts; `action` is what they do, `why` says why
//   held    (personHold, read by the pass before acting on any other call) a person put it back to
//           draft: it stays draft, and nothing undrafts it or sends it to a worker until they undraft it
//   review  no review verdict the pass can read is at its head (none posted, one it cannot read, or
//           one for an older head that more than merges of the base have moved past), or desk-gate's
//           verdict check alone is red, as it is on a carried verdict: the pass sends
//           it to a review worker (fix-tries.mjs reviewTry), and to the person once no try is left.
//           `targeted`, when set, is what an older clean review that did not carry still needs
//           read at the head (reviewScope), so that review worker reads only that
//   checks  a required check is red: the pass sends it to a fix worker (fix-tries.mjs draftChecksFix),
//           and to the person once no try is left; `failing` is the gate's failing checks
//   findings  the review at its head found a P0, a P1 or a listed P2 not deferred, or a requirement gap where §3
//           autopilot-judgement is yes (cfg.judgement): the pass sends those to a fix worker
//           (fix-tries.mjs reviewFix), and only once no try is left, or the review lists none of them
//           (a P0 or P1 by file:line in its body or inline comments, a gap under its gaps heading), does
//           it put them to the person (`why` and `action` say what for). A count the review lists nowhere
//           goes once to a review worker first, which posts it again (fix-tries.mjs relistFix)
//   conflict  the head conflicts with its base and §3 pr-conflict-unreviewed (no one but the person's
//           handle has reviewed or commented) or pr-conflict-reviewed (someone has) is `yes`: the pass
//           sends it to a fix worker (fix-tries.mjs conflictFix), and to the person once no try is left
//
// The facts, in order: the review verdict on the PR's current head reads as §4 Clean review verdict
// (none with §4 Local review command `none`, so reviewing is the person's call; a row of plain text such
// as `no findings` reads as plainVerdictAt says, and an unset row is the person's), the head has no merge
// conflict (GitHub says MERGEABLE), the checks are green (gate.mjs's one definition; checks a workflow
// skips on a draft leave the undraft to the person once the rest holds), the screenshots are in the body (none
// the pass could not upload, no `_drag <file>_` placeholder left), and only then the grant: §3 pr-ready `yes`, or `ask` with the
// batch's Stage 3 approval (queue approved.undraft). A feature spine is never undrafted here:
// queue.mjs approve does that once the person has approved its specs. A `ready` call carries the
// verdict it read, for the comment the PR gets on leaving draft (undraftComment), and `carried`, the
// commit that verdict was posted on when it was carried to the head (verdictCarries, or with the
// review-reuse lever on restsOnCarries, whose base range checked is `range`).
// The review gate's own parser, so the pass and a repo's desk-gate read a verdict the same way.
// install.sh installs it at this same relative path; /desk-setup copies it into each repo.
import {
  COUNTS,
  LOCAL_MARKER,
  LOCAL_MARKERS,
  parseVerdict as gateVerdict,
} from '../templates/scripts/desk/review-gate.mjs';
import {
  ACCEPT_TEXT,
  AGENT_SETTLED,
  GRANTED,
  HAND_END,
  VIA_NEEDS_YOU,
} from './accept-gaps.mjs';
import {
  cleanMerge,
  isBaseMerge,
  treeOf,
} from './base-merge.mjs';
import { pairs } from './desk-env.mjs';
import { draftReleased } from './draft-hold.mjs';
import {
  dragCells,
  dragFiles,
  hasEvidenceBlock,
  runFailed,
} from './evidence.mjs';
import {
  RERUNS_MAX,
  VERDICT_CHECK,
  absentReviewGates,
  captureTry,
  markerItems,
  openFindings,
  prInConflict,
  relistFix,
  rerunGate,
  reviewGates,
  runnerRerunsSpent,
  syncSaid,
} from './fix-tries.mjs';
import {
  OFFLINE_RUNNER_MS,
  PENDING_LIMIT_MS,
  SKIPPED_ON_DRAFT,
  evaluateGate,
  ghTime,
  isAdvisory,
  isHuman,
  latestPerCheck,
  loginIn,
  requiredPasses,
  since,
  skippedOnly,
  utcMinute,
} from './gate.mjs';
import {
  parkClauses,
  tailSteps,
} from './park-words.mjs';
import {
  leftOver,
  saysNothingLeft,
  statesPhrase,
} from './review-plain.mjs';
import {
  isConfig,
  isLockfile,
} from './test-scope.mjs';
// The name of desk-gate.yml's verdict job, the check that runs review-gate.mjs verdict.
export { VERDICT_CHECK };

// A posted desk-review's verdict as the review gate reads it, or null. Values are strings, in
// marker order, as the §4 Clean review verdict row compares them; the heading and form are left out.
export function parseVerdict(body) {
  const v = gateVerdict(String(body ?? ''));
  if (!v) return null;
  const { heading, kind, ...marker } = v;
  return Object.fromEntries(Object.entries(marker).map(([k, x]) => [k, String(x)]));
}

// The reviews among `reviews` (gh pr view --json reviews: oldest first) that `handle` posted: on a
// public repo anyone can post a review, and only the person's own attests it. `handle` may list
// logins (loginIn), as verdictLogins gives the §1 handle with the §4 Review account.
function ownReviews(reviews, handle) {
  return (reviews ?? []).filter((r) => loginIn(r.author?.login, handle));
}

// The latest review carrying a verdict among the reviews `handle` posted, as { verdict, body, id }, or
// null. The body and the id (its GraphQL node id, for its inline comments) are for the findings it lists.
export function latestReview(reviews, handle) {
  return ownReviews(reviews, handle).map((r) => ({ verdict: parseVerdict(r.body), body: r.body, id: r.id ?? null })).filter((r) => r.verdict).pop() ?? null;
}

// A cloud ticket's verdict is read as a local one is: whoever ran desk-review, it is the handle's
// desk-format review at the head. `cloudHead` (pass/shared.mjs cloudHead) is the head its cloud session
// left, which no local review try has reviewed: a verdict at it is the session's own, so `location`
// says `cloud`, and any other verdict `local`. A verdict `carried` to the head from an older commit
// (verdictAtHead's `carried`, that commit's SHA) is read where it was reviewed, at that commit.
export function verdictReadAt(reviews, handle, head, cloudHead = null, carried = null) {
  const sha = carried || latestReview(reviews, handle)?.verdict?.sha;
  if (!sha || !head || (!carried && !head.startsWith(sha))) return null;
  return { sha, location: cloudHead && cloudHead.startsWith(sha) ? 'cloud' : 'local' };
}

// What a finished ticket's done line says of its review, read from its PR (gh pr view --json
// headRefOid,reviews) rather than from its worker's marker: the round, SHA and counts of the latest
// verdict `handle` posted when it is at the head, else that the head has none.
export function doneVerdictLine(view, handle) {
  const head = String(view?.headRefOid ?? '');
  const v = latestReview(view?.reviews, handle)?.verdict;
  if (!v || !head || !head.startsWith(v.sha)) {
    return `review read from the PR: the head ${head.slice(0, 9) || '(unread)'} has no review verdict${v ? ` (the latest, round ${v.round}, is at ${v.sha.slice(0, 9)})` : ''}`;
  }
  return `review read from the PR: round ${v.round} at ${v.sha.slice(0, 9)}, ${COUNTS.filter((k) => k in v).map((k) => `${k}=${v[k]}`).join(' ')}`;
}

// What the verdict says about this head: { clean, why, settle } (settle: the verdict is at the head,
// so what is left is its findings or gaps, not a review). Nothing deferred and no requirement gaps,
// whatever the §4 row lists.
export function verdictAt(v, head, clean) {
  if (!v) return { clean: false, why: 'no desk-review verdict is posted on it' };
  if (!head || !head.startsWith(v.sha)) return { clean: false, why: `its review verdict is for ${v.sha.slice(0, 9)}, not the head ${String(head ?? '?').slice(0, 9)}` };
  const want = { ...pairs(clean), deferred: '0', gaps: '0' };
  const off = Object.entries(want).filter(([k, x]) => v[k] !== x).map(([k]) => `${k}=${v[k] ?? '?'}`);
  if (off.length) return { clean: false, settle: true, why: `its review verdict at ${v.sha.slice(0, 9)} is not clean (${off.join(' ')})` };
  return { clean: true, why: null };
}

// A §4 Clean review verdict that is plain text (`no findings`, as the config template offers) names no
// counts. A verdict marker, desk-review's or PullBot's, is then read against every count it writes. A review
// with no marker is clean when it is the latest at the head, a line of it opens with the value as its
// outcome, it states that nothing is deferred or carried, and no line defers, carries or counts an item.
export const DESK_REVIEW_CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
// DESK_REVIEW_CLEAN cut to the counts a parsed marker writes: a PullBot verdict has no unrefuted or partial.
export const markerClean = (v) => Object.keys(pairs(DESK_REVIEW_CLEAN)).filter((k) => k in (v ?? {})).map((k) => `${k}=0`).join(' ') || DESK_REVIEW_CLEAN;
// A plain review's lines that leave an item open, deferred or carried, as the pass reads them (review-plain.mjs).
export { leftOver };

// What the latest of `handle`'s reviews says about this head, under a plain-text §4 row (`clean`):
// { clean, why, settle, verdict, review }, `review` the review read when it is clean or carries a marker.
// A review with an empty body (GitHub records one for a reply to an inline comment) says nothing and is
// passed over.
export function plainVerdictAt(reviews, handle, head, clean) {
  const r = ownReviews(reviews, handle).filter((x) => String(x.body ?? '').trim()).pop();
  if (!r) return { clean: false, why: `no review stating "${clean}" is posted on it` };
  const v = parseVerdict(r.body);
  if (v) return { ...verdictAt(v, head, markerClean(v)), verdict: v, review: r };
  // A local review whose marker the review gate cannot read is no verdict, never a plain review.
  const opener = String(r.body).split(/\r?\n/)[0].trim();
  if (LOCAL_MARKERS.includes(opener)) return { clean: false, why: `its ${opener === LOCAL_MARKER ? 'desk-review' : 'PullBot'} verdict marker is not one the review gate reads` };
  const at = r.commit?.oid ?? '';
  if (!at || !head || !head.startsWith(at)) return { clean: false, why: `its latest review is for ${at ? at.slice(0, 9) : 'an unknown commit'}, not the head ${String(head ?? '?').slice(0, 9)}` };
  const stated = statesPhrase(r.body, clean);
  if (!stated) return { clean: false, settle: true, why: `its latest review, at ${at.slice(0, 9)}, does not open a line with "${clean}" as its outcome` };
  const left = leftOver(r.body);
  if (left.length) return { clean: false, settle: true, why: `its review at ${at.slice(0, 9)} states "${clean}" but leaves items open, deferred or carried: ${left.map((l) => `"${l}"`).join('; ')}` };
  if (!saysNothingLeft(r.body)) return { clean: false, settle: true, why: `its review at ${at.slice(0, 9)} states "${clean}" but not that nothing is deferred or carried` };
  return { clean: true, why: null, verdict: stated, review: r };
}

// Whether a §4 row is set to something: not empty, a TODO or none.
export const rowSet = (row) => { const s = String(row ?? '').trim(); return !!s && !/^(todo|none)\b/i.test(s); };

// Whether the handle's latest review verdict on a PR (`reviews`, gh pr view's) is clean at `head` itself
// under §4 Clean review verdict (`row`), as undraftCall reads it. No verdict is carried from an older head.
export function cleanAtHead(reviews, handle, head, row) {
  const clean = String(row ?? '').trim();
  if (!handle || !head || !rowSet(clean)) return false;
  return verdictAtHead(reviews ?? [], handle, head, clean).v.clean === true;
}

// The review verdict the handle has at this head, under a set §4 Clean review verdict row (`clean`), as
// the undraft and the merge driver both read it: { plain, review, verdict, found, carried, range, v }, v
// being what verdictAt or plainVerdictAt says. A verdict for an older head that still holds at this one
// (carry(sha, body), given the review's body: verdictCarries, or restsOnCarries with the review-reuse
// lever on) is read as at the head; `carried` names its commit, and `range` the base range checked when
// carry returns one. A clean one that does not hold there gets `targeted`, what scope(sha, body) says
// the head still needs read (reviewScope), when it says one.
export function verdictAtHead(reviews, handle, head, clean, carry, scope = null) {
  const plain = !Object.keys(pairs(clean)).length;
  const review = latestReview(reviews, handle);
  const verdict = plain ? null : review?.verdict ?? null;
  let v = plain ? plainVerdictAt(reviews, handle, head, clean) : verdictAt(verdict, head, clean);
  const found = plain ? (typeof v.verdict === 'object' ? v.verdict : null) : verdict;
  let carried = null, range = null, targeted = null;
  const older = !v.clean && !v.settle && found?.sha && head && !head.startsWith(found.sha);
  const held = older ? carry?.(found.sha, review?.body) : null;
  const was = older ? verdictAt(found, found.sha, plain ? markerClean(found) : clean) : null;
  if (held) {
    v = { ...was, ...(plain ? { verdict: found } : {}) };
    carried = found.sha;
    range = held.range ?? null;
  } else if (older && was.clean) targeted = scope?.(found.sha, review?.body) || null;
  // The older head a clean verdict that does not hold here was posted for.
  const cleanAt = !held && older && was.clean ? found.sha : null;
  return { plain, review, verdict, found, carried, range, targeted, cleanAt, v };
}

// Whether a review verdict posted on `from` still holds at `head`: `head` is reached from `from` by
// merges of the base and empty commits alone. Each merge is a two-parent merge whose second parent is
// on `base` and whose tree is exactly the one git merges the two to (git merge-tree), so it resolved
// no conflict and added nothing; each empty commit has one parent and that parent's tree. The PR's own
// commits are the ones reviewed. git(args) runs git and returns { ok, out }; false whenever git cannot
// say.
export function verdictCarries({ from, head, base, git }) {
  const chain = firstParentChain({ from, head, base, git });
  return !!chain && chain.every((c) => (c.length === 2
    ? isEmptyCommit(c, git)
    : isBaseMerge(c, base, git) && cleanMerge(c, git)));
}
// A one-parent commit with its parent's tree: it changes nothing.
const isEmptyCommit = ([c, parent], git) => { const t = treeOf(c, git); return !!t && t === treeOf(parent, git); };

// The first-parent chain from `from` down to `head`, newest first, as [commit, ours, theirs, …] each;
// null when `head` does not descend from `from` that way, or whenever git cannot say.
export function firstParentChain({ from, head, base, git }) {
  if (!from || !head || !base) return null;
  const at = git(['rev-parse', '--verify', '--quiet', `${from}^{commit}`]);
  if (!at.ok || !git(['merge-base', '--is-ancestor', at.out, head]).ok) return null;
  const r = git(['rev-list', '--first-parent', '--parents', `${at.out}..${head}`]);
  const chain = r.ok ? r.out.split('\n').filter(Boolean).map((l) => l.split(' ')) : [];
  // The first-parent chain must come down to `from` itself, not pass it on a side branch.
  return chain.length && chain[chain.length - 1][1] === at.out ? chain : null;
}

// Whether a merge from the base, conflicts resolved or not, last moved `head` since `from`: the newest
// commit on the chain is one. Commits of the PR's own before it (a fix try's worker's) do not matter:
// the head it leaves is what the base merge moved.
export const movedByBase = ({ from, head, base, git }) => {
  const chain = firstParentChain({ from, head, base, git });
  return !!chain && isBaseMerge(chain[0], base, git);
};
// Whether merges from the base are all that moved `head` since `from`: it descends from
// `from` by a merge from the base, and has no commit of its own since (`git rev-list --no-merges
// <from>..<head> ^<base>` is empty), so what the PR changes is what was reviewed at `from`. false
// whenever git cannot say.
export const mergedOnly = ({ from, head, base, git }) => {
  const chain = firstParentChain({ from, head, base, git });
  if (!chain || !chain.some((c) => isBaseMerge(c, base, git))) return false;
  const own = git(['rev-list', '--no-merges', `${chain[chain.length - 1][1]}..${head}`, `^${base}`]);
  return own.ok && !own.out.trim();
};
// Whether `head` descends from `from` by one-parent commits alone: no merge, from the base or anywhere,
// moved it, so what changed since is the PR's own commits. false whenever git cannot say.
export const ownCommitsOnly = ({ from, head, base, git }) => {
  const chain = firstParentChain({ from, head, base, git });
  return !!chain && chain.every((c) => c.length === 2);
};

// lever-part: review reuse start
// The files a desk-review rests on, as verdict.mjs records them on a line of their own after the method
// marker: the files its seats read. null when the body records none, or not in that form.
const RESTS_ON = /^<!-- desk-review:rests-on v=1 files=(\[.*\]) -->$/m;
export function restsOn(body) {
  const m = RESTS_ON.exec(String(body ?? ''));
  if (!m) return null;
  try {
    const files = JSON.parse(m[1]);
    return Array.isArray(files) && files.length && files.every((f) => typeof f === 'string' && f) ? files : null;
  } catch { return null; }
}
// lever-part: review reuse end

// The criteria a desk-review leaves for after the merge, as verdict.mjs records them on a
// line of their own after the accepted line: { gap, needs, step } each, which verdict.mjs checked
// before posting. [] when the body records none, or not in that form.
const oneLine = (s) => typeof s === 'string' && !!s.trim() && !/[\r\n]/.test(s);
export function postMergeIn(body) {
  const { count, items } = markerItems('post-merge', 'gaps', body) ?? { count: 0, items: [] };
  const ok = items.length === count && items.every((p) => oneLine(p?.gap) && oneLine(p.needs) && oneLine(p.step));
  return ok ? items.map((p) => ({ gap: p.gap.trim(), needs: p.needs.trim(), step: p.step.trim() })) : [];
}
// Those criteria as the follow-on steps a merged ticket keeps for the person (pass.mjs follow_on,
// needs-you followItems): no §3 row runs them, since nothing of desk's checks a live system. What a
// criterion needs is its gate (harvest.mjs FOLLOW_GATES): production waits on the production ref,
// staging and a deploy on the default branch, anything else on the merge. Each keeps the criterion's
// own step as written, marked `from: 'review'` so the pass tells it from a step the worker declared,
// and its `gap` (the criterion's label, `AC7`), so the person's list names the criterion it checks.
// A criterion the ticket typed ops or person keeps that `type`: a checker runs an ops step only where
// its text just reads, and a person step never (follow-steps.mjs followKind), and a worker's own step
// stands in for it only as the same check, taking its type (pass/pr-status.mjs joinCriteria).
// POST_MERGE_STEP opens a step an older pass recorded with the criterion's name and needs before it,
// which reviewStep drops.
const POST_MERGE_STEP = 'Check after the merge: ';
const OLD_PREFIX = new RegExp(`^${POST_MERGE_STEP}.*? \\(needs [^)]*\\): `);
export const fromReview = (s) => s?.from === 'review' || String(s?.step ?? '').startsWith(POST_MERGE_STEP);
export const reviewStep = (step) => String(step ?? '').replace(OLD_PREFIX, '');
const NEEDS_GATE = { production: 'production', staging: 'main', deployed: 'main' };
export const STEP_TYPES = ['ops', 'person'];
// What a step keeps of its `needs`, which neither its type nor its gate says: where the person checks it.
export const NEEDS_KEPT = ['device', 'staging'];
export const postMergeSteps = (body) => postMergeIn(body).map((p) => ({ step: p.step, row: null, from: 'review', gap: p.gap,
  ...(STEP_TYPES.includes(p.needs) ? { type: p.needs } : {}),
  ...(NEEDS_GATE[p.needs] ? { after: NEEDS_GATE[p.needs] } : {}),
  ...(NEEDS_KEPT.includes(p.needs) ? { needs: p.needs } : {}) }));

// lever-part: review reuse start
// Whether a path is a dependency manifest, a lockfile or repo configuration, which every review rests
// on whatever its seats read: a change to one can change what the code does without touching it.
// test-scope.mjs owns lockfiles and test or build config, any root file but documentation included;
// these are the manifests and build files it does not name, wherever they sit, and any `*.config.*`.
// The same paths make a head that a base move reached need a whole review, not a targeted one.
const MANIFESTS = /^(?:requirements.*\.txt|go\.mod|Cargo\.toml|Gemfile|Pipfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|Makefile|Dockerfile.*|(?:docker-)?compose(?:\.[^.]+)?\.ya?ml|vercel\.json|.+\.lockb?|.+\.config\..+)$/;
export function restsOnAlways(path) {
  const p = String(path);
  const parts = p.split('/');
  const name = parts.at(-1);
  // Anything under a top-level dot directory (.github/**, .claude/**), or a dotfile anywhere.
  if (parts[0].startsWith('.') || name.startsWith('.')) return true;
  if (parts[0] === 'scripts' && parts[1] === 'desk') return true;
  return isLockfile(p) || isConfig(p) || MANIFESTS.test(name);
}

// How the base moved under a PR between a review posted on `from` and `head`, after a rebase or any
// merge of the base: { tip, range, now, moved }, `moved` the files the base changed between the two
// merge bases (`range`) and `now` the head's. null when the PR's own diff against the base changed (a
// file of the PR's own the base moved does too: its blob before the PR's change differs), or whenever
// git cannot say. git(args) runs git and returns { ok, out }.
function baseMove({ from, head, base, git }) {
  if (!from || !head || !base) return null;
  let at = git(['rev-parse', '--verify', '--quiet', `${from}^{commit}`]);
  // A rebased-away commit may not be local yet: GitHub serves it by its full SHA.
  if (!at.ok && /^[0-9a-f]{40}$/.test(from) && git(['fetch', '-q', 'origin', from]).ok) at = git(['rev-parse', '--verify', '--quiet', `${from}^{commit}`]);
  const tip = git(['rev-parse', '--verify', '--quiet', `${head}^{commit}`]);
  if (!at.ok || !tip.ok) return null;
  const was = git(['merge-base', at.out, base]);
  const now = git(['merge-base', tip.out, base]);
  if (!was.ok || !now.ok || !git(['merge-base', '--is-ancestor', was.out, now.out]).ok) return null;
  // Each changed file's modes and blobs, before and after: exact, and small on any size of PR.
  const own = (mb, tipSha) => git(['diff', '--raw', '--no-renames', '--no-abbrev', mb, tipSha]);
  const before = own(was.out, at.out);
  const after = own(now.out, tip.out);
  if (!before.ok || !after.ok || before.out !== after.out) return null;
  // NUL-separated, as git would otherwise quote a non-ASCII path and it would match no recorded file.
  const moved = git(['diff', '-z', '--no-renames', '--name-only', was.out, now.out]);
  if (!moved.ok) return null;
  return { tip: tip.out, now: now.out, range: `${was.out.slice(0, 12)}..${now.out.slice(0, 12)}`, moved: moved.out.split('\0').filter(Boolean) }; // cut-ok: a sha
}

// Whether a review posted on `from` still holds at `head`, after a rebase or any merge of the base:
// the PR's own diff against the base is unchanged (baseMove), and the base moved past none of the
// files the review rests on (`files`, restsOn's list, and every restsOnAlways path). Returns { range }
// naming the base range checked, or null whenever any of that fails or git cannot say.
export function restsOnCarries({ from, head, base, files, git }) {
  if (!Array.isArray(files)) return null;
  const m = baseMove({ from, head, base, git });
  const rests = new Set(files);
  if (!m || m.moved.some((f) => rests.has(f) || restsOnAlways(f))) return null;
  return { range: m.range };
}

// The name a file is used by: its own less its extension, or for an index file its directory's.
const stemOf = (path) => {
  const parts = path.split('/');
  const name = parts.at(-1).replace(/\.[^.]*$/, '');
  return name === 'index' && parts.length > 1 ? parts.at(-2) : name;
};

// What a review posted on `from` that does not carry to `head` still needs read there: where the PR's
// own diff is unchanged and the base moved some of the files the review rests on (`files`) but no
// restsOnAlways path, only those files (`files`) and the PR's changed files that name one by its stem
// (`users`), the rest of the review holding. { from, range, files, users }, or null when the head
// needs a whole review: the PR's own diff changed, the base moved a lockfile, manifest or
// configuration file, the review records no files, or git cannot say.
export function targetedReview({ from, head, base, files, git }) {
  if (!Array.isArray(files)) return null;
  const m = baseMove({ from, head, base, git });
  if (!m || m.moved.some(restsOnAlways)) return null;
  const rests = new Set(files);
  const changed = m.moved.filter((f) => rests.has(f));
  if (!changed.length) return null;
  const own = git(['diff', '-z', '--no-renames', '--name-only', m.now, m.tip]);
  if (!own.ok) return null;
  const mine = own.out.split('\0').filter(Boolean);
  const stems = [...new Set(changed.map(stemOf).filter(Boolean))];
  let users = [];
  if (mine.length && stems.length) {
    // Literal pathspecs, as a PR file named `[id].tsx` would otherwise be read as a glob.
    const hit = git(['--literal-pathspecs', 'grep', '-z', '-l', '-I', '-F', ...stems.flatMap((s) => ['-e', s]), m.tip, '--', ...mine]);
    // git grep exits 1 when nothing matches, and says fatal or error only when it could not search.
    if (!hit.ok && /^(?:fatal|error):/m.test(hit.out)) return null;
    if (hit.ok) users = hit.out.split('\0').filter(Boolean).map((l) => l.slice(m.tip.length + 1));
  }
  return { from, range: m.range, files: changed, users };
}

// The narrowed review a head needs in place of a whole one, as the pass asks it beside the carry: only
// with the review-reuse lever on (`reuse`), from the files the review's `body` records; null otherwise.
export const reviewScope = ({ reuse, from, head, base, body, git }) => (reuse
  ? targetedReview({ from, head, base, files: restsOn(body), git })
  : null);

// Whether a review posted on `from` holds at `head`, as every carry reads it, so the pass and the merge
// driver never disagree: with the review-reuse lever on (`reuse`), only while the files it rests on
// (from the review's `body`) are unchanged (restsOnCarries); off, across clean merges of the base and empty commits alone
// (verdictCarries).
export const reviewCarries = ({ reuse, from, head, base, body, git }) => (reuse
  ? restsOnCarries({ from, head, base, files: restsOn(body), git })
  : verdictCarries({ from, head, base, git }));

const short = (sha) => `\`${String(sha ?? '').slice(0, 12)}\``;
// What a carry under the review-reuse lever tells the PR, so that nothing reads as a review of the head.
const carriedTo = (head, range) => `carried to this head (${short(head)}), which no review has read: the PR's own diff is unchanged, and the base range \`${range}\` changed none of the files the review rests on, no dependency manifest, lockfile or configuration file`;
// The merge driver's comment on such a carry, for a PR that left draft before its head moved. redraftAsk
// knows it by its opening (CARRIED).
export const carryComment = (from, head, range) => `The review posted on ${short(from)} is ${carriedTo(head, range)}.`;
// lever-part: review reuse end

// The comment on a PR the pass took out of draft: why, and the verdict it read, quoted (a plain
// review's line stating the §4 value, as a string). `carried` is the commit the verdict was posted on
// when it was carried to this head, and `range` the base range restsOnCarries checked to carry it.
const UNDRAFT_LEAD = 'Out of draft:';
export function undraftComment(verdict, head, clean, carried = null, range = null) {
  const line = typeof verdict === 'string' ? verdict : Object.entries(verdict ?? {}).map(([k, x]) => `${k}=${x}`).join(' ');
  const what = typeof verdict === 'string' ? 'review' : 'desk-review verdict';
  if (carried && range) {
    return `${UNDRAFT_LEAD} the ${what} posted on ${short(carried)} is clean under §4 Clean review verdict (\`${clean}\`), and it is ${carriedTo(head, range)}.\n\n> \`${line}\``;
  }
  if (carried) {
    return `${UNDRAFT_LEAD} the ${what} posted on ${short(carried)} is clean under §4 Clean review verdict (\`${clean}\`), and it holds on this head (${short(head)}): every commit since is a clean merge of the base or an empty commit.\n\n> \`${line}\``;
  }
  return `${UNDRAFT_LEAD} the ${what} posted on this head (${short(head)}) is clean under §4 Clean review verdict (\`${clean}\`).\n\n> \`${line}\``;
}

// A red gate whose every failing check never tested the code: failed or cancelled because the runner
// killed or lost it (cfg.fault, read first, whatever the conclusion), or else cancelled or timed out. A
// `rerun` call while §3 ci-rerun is yes and a rerun is left at this head (RERUNS_MAX tried for a cancelled
// or timed-out check; RUNNER_RERUNS run for one the runner ended, counting only reruns GitHub accepted,
// cfg.rerunsOk), `wait` while other checks still run or through the last rerun's cooldown, else null (a
// check that failed, or no rerun left, is not green as ever, and its why says how many reruns were spent).
// A check the runner ended is the person's once its rerun ran, once RERUNS_MAX were tried and refused, or
// with ci-rerun not yes, since no change on its branch clears it. A rerun call carries the gate as
// rerun.sh reads it.
// A red review gate beside them reads the review, not the code, so it is left out; `idle` names the
// failed checks no runner ever took, which tested nothing either. GitHub refuses to re-run a run still in
// progress, so the checks of one with a job queued on an offline runner (`off`) wait for that runner.
const INTERRUPTED = new Set(['cancelled', 'timed_out']);
export const RUNNER_FIX = 'give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit)';
function rerunCall(gate, cfg, n, { off, idle }) {
  const gates = reviewGates(cfg.stateChecks);
  const red = gate.failing.filter((f) => !gates.has(f.name));
  if (!red.length) return null;
  const faults = new Map();
  for (const f of red) {
    const why = cfg.fault?.(f) ?? null;
    if (why) faults.set(f.name, why);
    else if (!INTERRUPTED.has(f.conclusion) && !idle.has(checkId(f))) return null;
  }
  const open = new Set([...off.values()].filter((o) => o.status === 'queued' && o.runId).map((o) => String(o.runId)));
  const failing = red.filter((f) => !open.has(String(f.runId)));
  if (!failing.length) return { call: 'wait', why: offlineSaid(off) };
  const ended = failing.filter((f) => faults.has(f.name));
  const endedWhat = ended.map((f) => `"${f.name}" (${faults.get(f.name)})`).join('; ');
  const endedNames = ended.map((f) => `"${f.name}"`).join(', ');
  if (cfg.rerun !== 'yes') {
    return ended.length ? { call: 'person', act: 'checks', why: `its ${endedNames} check was ended by the runner, not its code: ${endedWhat}; config §3 ci-rerun is "${cfg.rerun ?? 'no'}", so desk is not granted a rerun`, action: `re-run it on #${n}, and if it fails the same way, ${RUNNER_FIX}` } : null;
  }
  const tried = (f) => cfg.reruns?.(f.name) ?? 0;
  const ran = (f) => (cfg.rerunsOk ?? cfg.reruns)?.(f.name) ?? 0;
  const used = runnerRerunsSpent(ended, ran, tried);
  if (used === 'ran') {
    return { call: 'person', act: 'checks', why: `its ${endedNames} check was ended by the runner after desk re-ran it at this head: ${endedWhat}`, action: `${RUNNER_FIX}, then re-run it on #${n}` };
  }
  if (used === 'refused') {
    return { call: 'person', act: 'checks', why: `its ${endedNames} check was ended by the runner, and GitHub refused desk's ${RERUNS_MAX} reruns of it at this head: ${endedWhat}`, action: `re-run it on #${n}, and if it fails the same way, ${RUNNER_FIX}` };
  }
  if (failing.some((f) => tried(f) >= RERUNS_MAX)) return null;
  const rerun = rerunGate(failing, gate.reasons);
  if (!rerun) return null;
  const how = ended.length ? 'ended by the runner' : 'cancelled or timed out';
  if (gate.pending.length) return { call: 'wait', why: `checks still running (${gate.pending.join(', ')}) beside ${ended.length ? 'ones ended by the runner' : 'cancelled or timed-out ones'}, re-run once they finish` };
  const what = failing.map((f) => (faults.has(f.name) ? `"${f.name}" ${faults.get(f.name)}` : `"${f.name}" ${f.conclusion}`)).join('; ');
  if (cfg.cooledDown === false) return { call: 'wait', why: `checks re-run after they were ${how} (${what}), waiting out the rerun's cooldown` };
  return {
    call: 'rerun', why: ended.length ? `its checks were ended by the runner, not their code, so they are re-run once: ${what}` : `its checks were cancelled or timed out, so they are re-run: ${what}`, runs: rerun.runs, gate: rerun.gate,
  };
}

// The checks of a draft that wait on an offline self-hosted runner, by cfg.runnerWait(check)
// (offline-runners.mjs runnerWait), as `off` (check -> { name, runId, labels, since, status, rerun, after }): one
// queued OFFLINE_RUNNER_MS or longer, or one that ended with no runner ever taking it while the repo has
// that runner registered, offline. Any other ended one is re-run now, since a runner that boots for each
// job is online only once a job is queued for it: with none, the rerun waits here as a queued one.
// `idle` holds the failed ones no runner took that are re-run now (checkId). A check that failed after one
// of these in its run (cfg.runsAfter(head, job, check, workflow), as a gate job reading the others' results
// does) failed for it, not for the code: it is that one's `after` while it waits, and else in `idle`.
// `aside` is every check that waits, those `after` one too. Each is told from another of its name, as two
// workflows may each have one.
const checkId = (c) => `${c.runId ?? ''} ${c.name}`;
function runnerChecks(checks, cfg, head) {
  const off = new Map(), idle = new Set(), aside = new Set();
  if (!cfg.runnerWait) return { off, idle, aside };
  const now = cfg.now ?? Date.now(), adv = new Set(cfg.advisory ?? []);
  const latest = latestPerCheck(checks ?? []).filter((c) => !isAdvisory(c, adv)), own = [];
  for (const c of latest) {
    const queued = c.status === 'queued', failed = c.conclusion === 'failure';
    if (!c.jobId || !(queued || failed || INTERRUPTED.has(c.conclusion))) continue;
    if (queued && now - (isoMs(c.startedAt) ?? 0) < OFFLINE_RUNNER_MS) continue;
    const w = cfg.runnerWait(c);
    if (!w || (failed && w.ran) || (queued && now - Date.parse(w.since) < OFFLINE_RUNNER_MS)) continue;
    if (w.offline && (queued || (w.registered && !w.ran))) off.set(c, { name: c.name, runId: c.runId ?? null, labels: w.labels, since: w.since, status: queued ? 'queued' : c.conclusion, ...(queued ? {} : { rerun: cfg.rerun === 'yes' }) });
    else if (queued) continue;
    else if (failed) idle.add(checkId(c));
    if (off.has(c)) aside.add(c);
    own.push(c);
  }
  for (const c of latest) {
    if (c.conclusion !== 'failure' || !c.runId || own.includes(c)) continue;
    const before = own.filter((o) => String(o.runId) === String(c.runId) && cfg.runsAfter?.(head, o.name, c.name, c.workflow ?? null));
    const waits = before.map((o) => off.get(o)).find(Boolean);
    if (waits) { waits.after = [...(waits.after ?? []), c.name]; aside.add(c); }
    else if (before.length) idle.add(checkId(c));
  }
  return { off, idle, aside };
}
const offlineSaid = (off) => [...off.values()].map((o) => `"${o.name}" waits on the self-hosted runner labelled ${o.labels}, which has taken no job since ${utcMinute(o.since)}, so it ${o.status === 'queued' ? 'stays queued' : o.rerun ? 'is re-run once that runner is online' : 'waits for that runner'}`).join('; ');

// A pending check that will never finish on its own: its run completed without it (an orphaned job, no
// runner), or it has been pending past PENDING_LIMIT_MS. cfg.runOf(runId) -> { status, startedAt, jobs:
// [{ databaseId, name, status, startedAt }] } or null (gh run view), cfg.now, and cfg.reruns(name) and
// cfg.cancels(name), what was tried for it at this head. The first stuck check gives a `rerun` of its job
// (an orphan) or a `cancel` of its run (still in progress), and the person once one was tried at this
// head or §3 ci-rerun is not yes. Null while every pending check may yet finish. With cfg.mirrored (the
// PR was read from the GitHub mirror, which holds no runs) no run is read for a check whose own start is
// inside PENDING_LIMIT_MS, so an orphaned one is found once that passes.
const isoMs = (s) => (ghTime(s) ? Date.parse(s) || null : null);
function stuckCall(gate, checks, cfg, n) {
  if (!cfg.runOf || !gate.pending.length) return null;
  const now = cfg.now ?? Date.now();
  const open = latestPerCheck(checks ?? []).filter((c) => c.status !== 'completed' && c.runId && gate.pending.includes(c.name));
  for (const c of open) {
    const began = isoMs(c.startedAt);
    if (cfg.mirrored && began != null && now - began < PENDING_LIMIT_MS) continue;
    const run = cfg.runOf(String(c.runId));
    if (!run) continue;
    const job = (run.jobs ?? []).find((j) => j.name === c.name);
    // The run's own record of the job is newer than the PR's rollup: finished there, it is not stuck.
    if (String(job?.status ?? '').toLowerCase() === 'completed') continue;
    const orphan = String(run.status ?? '').toLowerCase() === 'completed';
    const from = isoMs(job?.startedAt) ?? isoMs(c.startedAt) ?? isoMs(run.startedAt);
    const age = from == null ? null : now - from;
    if (!orphan && !(age >= PENDING_LIMIT_MS)) continue;
    const what = orphan ? `"${c.name}" is still ${c.status} though its run ${c.runId} has completed`
      : `"${c.name}" has been ${c.status} for ${since(age)} with its run ${c.runId} still in progress, past the ${since(PENDING_LIMIT_MS)} limit`;
    const person = (why) => ({ call: 'person', act: 'checks', why, action: `re-run job "${c.name}" of run ${c.runId} on #${n} once a runner can take it`, job: c.name });
    if (cfg.rerun !== 'yes') return person(`${what}, and config §3 ci-rerun is "${cfg.rerun ?? 'no'}"`);
    // A run still in progress counts only its own cancels: a rerun of the check for an earlier cancel
    // is not this expiry's one try. An orphan's job rerun is recorded as a rerun, so it counts those.
    const tried = (cfg.cancels?.(c.name) ?? 0) + (orphan ? (cfg.reruns?.(c.name) ?? 0) : 0);
    if (tried > 0) return person(`${what}, after it was re-run once at this head`);
    if (!orphan) return { call: 'cancel', why: `${what}, so the run is cancelled and its checks re-run`, runs: [String(c.runId)], checks: [c.name] };
    if (job?.databaseId == null) return person(`${what}, and its job id could not be read to re-run it`);
    return {
      call: 'rerun', why: `${what}, so that job is re-run`, runs: [String(c.runId)],
      gate: { pending: [], failedRuns: [], failedJobs: [{ runId: String(c.runId), jobId: String(job.databaseId), name: c.name, why: 'whose run completed without it' }], reasons: gate.reasons, failing: [{ name: c.name, runId: String(c.runId) }] },
    };
  }
  return null;
}

// A red gate whose every failing check §4 Check builds names (cfg.builds, [{ name, command }]), while
// §3 ci-rerun is yes: the build that clears it, once per head (cfg.built(head), check-build.mjs
// buildRecord). `build` starts it at once, whatever else is still running, `wait` while it runs, or
// while a check in a failing check's own run does once it succeeded (gate.running; a pending check whose run
// is unknown counts as one), `rebuilt` re-runs the checks with --failed once
// it succeeded, `sync` when it failed at a head behind its base (cfg.behind(head) -> the base's name, or
// null when the head has it or git cannot say), and `person` when it failed at a head up to date with its base,
// its re-run was refused, or the checks are still red after it. Anything else is null, handled as any red check.
// `person` and `sync` carry `lead`, what failed, and `each`, what a ready PR's stuck record keeps on each
// check: a failed build's `build` and last output line (`error`), a refused re-run's `command` (a person's
// step), and nothing for a check still red after it (a plain red check).
// A ready PR's fix tries (fix-tries.mjs fixCall) ask it about its §4 Check builds checks alone.
export function buildCall(gate, cfg, n, head, t) {
  const named = cfg.rerun === 'yes' ? buildsNamed(gate, cfg) : null;
  if (!named) return null;
  const { failing, names, checks } = named;
  const at = String(head ?? '?').slice(0, 9);
  const rec = cfg.built?.(head) ?? null;
  const command = rec?.command ?? named.command;
  const runs = [...new Set(failing.map((f) => f.runId).filter(Boolean).map(String))];
  // The build needs nothing else to finish: it starts on the first pass that sees the check red.
  if (!rec) return { call: 'build', why: `${checks} red at ${at}, which §4 Check builds clears: \`${command}\` runs at the head, then the check is re-run`, command, checks: names, runs };
  if (rec.state === 'running') return { call: 'wait', why: `its check build \`${command}\` is running at ${at}, then ${checks} is re-run` };
  // GitHub refuses `gh run rerun --failed` on a run still in progress, so the re-run waits on the failing
  // checks' own runs alone; a pending check in another workflow's run does not hold it.
  const toRerun = rec.code === 0 && !rec.reran;
  if (toRerun) {
    const own = new Set(runs);
    const busy = (gate.running ?? gate.pending.map((name) => ({ name, runId: null })))
      .filter((p) => !own.size || p.runId == null || own.has(String(p.runId))).map((p) => p.name);
    if (busy.length) return { call: 'wait', why: `its check build \`${command}\` ran at ${at}; ${checks} is re-run once ${busy.join(', ')} finishes, as GitHub re-runs no run still in progress` };
  } else if (gate.pending.length) return { call: 'wait', why: `checks still running (${gate.pending.join(', ')}) beside ${checks}, which §4 Check builds clears once they finish` };
  if (rec.code !== 0) {
    const exit = rec.code == null ? 'stopped before it finished' : `exited ${rec.code}`;
    const failed = `its check build \`${command}\` ${exit} at ${at}${rec.tail ? `: ${rec.tail}` : ''}`;
    const said = { lead: `its check build \`${command}\` ${exit}`, each: { build: command, ...(rec.tail ? { error: rec.tail.split(' / ').at(-1) } : {}) } };
    const base = cfg.behind?.(head) ?? null;
    if (base) return { call: 'sync', act: 'checks', why: `${failed}; its head is behind ${base}`, action: `merge ${base} into #${n}'s branch, fix what the merge breaks and push; its check build then runs at the new head`, base, ...said };
    return { call: 'person', act: 'checks', why: `${failed}${syncSaid(t ?? {})}`, action: `fix the build, run it at the head of #${n}, then re-run ${checks}`, ...said };
  }
  if (toRerun) return { call: 'rebuilt', why: `its check build \`${command}\` ran at ${at}, so ${checks} is re-run`, command, checks: names, runs };
  if (!rec.reran.ok) return { call: 'person', act: 'checks', why: `its check build \`${command}\` ran at ${at}, but the re-run of ${checks} was refused: ${rec.reran.out}`, action: `re-run ${checks} on #${n}`, lead: `its check build \`${command}\` ran, but the re-run was refused: ${rec.reran.out}`, each: { command: `re-run ${checks} on #${n}` } };
  return { call: 'person', act: 'checks', why: `${checks} is still red at ${at} after its check build \`${command}\` ran and the check was re-run`, action: `fix ${checks} on #${n}`, lead: `still red after its check build \`${command}\` ran and the check was re-run`, each: {} };
}

// The red gate's failing checks, their quoted names and their §4 Check builds command, when that row
// names every one of them; null otherwise.
function buildsNamed(gate, cfg) {
  const builds = new Map((cfg.builds ?? []).map((b) => [b.name, b.command]));
  const failing = gate.failing;
  if (!builds.size || !failing.length || failing.some((f) => !builds.has(f.name))) return null;
  const names = [...new Set(failing.map((f) => f.name))];
  return { failing, names, checks: names.map((x) => `"${x}"`).join(', '), command: [...new Set(names.map((x) => builds.get(x)))].join(' && ') };
}

// A red gate whose every failing check §4 Check builds names, while §3 ci-rerun is not yes: the pass
// builds none and re-runs none, and no change on the branch builds it, so it is the person's, with the
// command and why it was not built, and whatever else holds the gate. A cancelled or timed-out check
// tested nothing, so no build is blamed for it. Null otherwise.
export function unbuiltCall(gate, cfg, n, head) {
  const named = cfg.rerun === 'yes' ? null : buildsNamed(gate, cfg);
  if (!named || named.failing.some((f) => INTERRUPTED.has(f.conclusion))) return null;
  const { names, checks, command } = named;
  const others = (gate.reasons ?? []).filter((r) => !names.some((x) => r.includes(`"${x}"`)));
  return {
    call: 'person', act: 'checks',
    why: `${checks} red at ${String(head ?? '?').slice(0, 9)} was not built, though §4 Check builds clears it: config §3 ci-rerun is "${cfg.rerun ?? 'no'}", so the pass neither runs \`${command}\` nor re-runs the check${others.length ? `; its checks are not green besides: ${others.join('; ')}` : ''}`,
    action: `run \`${command}\` at the head of #${n}, then re-run ${checks}`,
  };
}

// The words a park's not-reached tail may hold after its marker: the steps the worker contract has it
// name (PR, review comment, Jira comment, transition, tracker state) and their glue.
const TAIL_WORDS = new Set(['the', 'a', 'its', 'and', 'or', 'then', 'to', 'on', 'of', 'in', 'is', 'are', 'yet', 'stage', 'stages',
  'pr', 'draft', 'body', 'self-review', 'review', 'reviews', 'desk-review', 'comment', 'comments', 'post', 'posting', 'posted',
  'jira', 'tracker', 'ticket', 'transition', 'transitions', 'state', 'status', 'progress', 'done', 'screenshots', 'images', 'upload']);

// Whether a park asks for nothing but what `names(clause)` matches: some clause matches, and every
// other one lists the steps it did not reach (the tail the worker contract has every park name). A
// park that asks anything else beside it stays a park.
export function parkOnlyNames(question, names) {
  const clauses = parkClauses(String(question ?? '').toLowerCase());
  // A tail clause starts with its marker, is no question (park-words.mjs tailSteps, which needs-you
  // reads too), and holds nothing but the tail's own steps after it, so a question that only mentions
  // the tail ("before the remaining steps, should we…", "not reached: the Jira comment, so confirm the
  // fee") still parks.
  const tail = (s) => {
    const steps = tailSteps(s);
    return steps !== null && steps.split(/[\s,:()]+/).map((w) => w.replace(/^[-–—]+|[-–—]+$/g, '')).filter(Boolean).every((w) => TAIL_WORDS.has(w) || /^#?\d+$/.test(w));
  };
  return clauses.some(names) && clauses.every((s) => names(s) || tail(s));
}

// A worker's park whose only blocker is a red check §4 Check builds names: every clause of the park
// names one of those checks or its command, or is the not-reached tail (parkOnlyNames), and the
// ticket's open draft PR is red on such checks and nothing else, with nothing still
// running. buildCall then runs the build once the ticket is done, so the pass records it done rather
// than parked. readPr() -> { state, isDraft, checks } is read only once the park names a build. cfg:
// { builds, rerun (§3 ci-rerun), required, advisory }. Returns { checks: [name], command } or null, and
// null leaves the park as it is.
export function buildPark(question, readPr, cfg) {
  const builds = cfg.builds ?? [];
  const namesBuild = (s) => builds.some((b) => s.includes(b.name.toLowerCase()) || s.includes(b.command.toLowerCase()));
  if (cfg.rerun !== 'yes' || !parkOnlyNames(question, namesBuild)) return null;
  const pr = readPr();
  if (pr?.state !== 'OPEN' || pr.isDraft !== true) return null;
  const gate = evaluateGate(pr.checks ?? [], { required: cfg.required ?? [], advisory: cfg.advisory ?? [] });
  if (gate.state !== 'fail' || gate.pending.length || !gate.failing.length) return null;
  const names = [...new Set(gate.failing.map((f) => f.name))];
  const used = names.map((x) => builds.find((b) => b.name === x));
  if (used.some((b) => !b)) return null;
  return { checks: names, command: [...new Set(used.map((b) => b.command))].join(' && ') };
}

// A worker's park that waits only on its own PR merging (clears_when pr-merged on the ticket's open PR),
// where that PR is green at its head with a clean review there: nothing but a merge holds it, so it is
// no park. Its wording is not read: post-merge steps in it depend on the merge and never block it.
// readPr() -> { state, number, head, checks }; cfg: { required, advisory, verdict(pr) -> { clean },
// ready (§3 pr-ready, or `yes` with the batch's approval), merge (desk-env mergeGrant) }. Returns null
// to leave the park as it is; { call: 'done', pr, head } where desk may undraft and merge it, so the
// ticket is recorded done on that PR; { call: 'ask', act, pr, head, question } where a row keeps desk from
// it, the merge question for the person naming that row, `act` its code (step-acts.mjs).
export function mergePark(cond, readPr, cfg) {
  if (cond?.kind !== 'pr-merged' || cond.repo) return null;
  const pr = readPr();
  if (pr?.state !== 'OPEN' || Number(pr.number) !== Number(cond.pr)) return null;
  const gate = evaluateGate(pr.checks ?? [], { required: cfg.required ?? [], advisory: cfg.advisory ?? [] });
  if (gate.state !== 'pass' || !cfg.verdict?.(pr)?.clean) return null;
  const at = String(pr.head ?? '?').slice(0, 9);
  const said = { pr: pr.number, head: pr.head };
  const off = [...(cfg.ready === 'yes' ? [] : [`config §3 pr-ready is "${cfg.ready ?? 'unset'}"`]), ...(cfg.merge?.by ? [] : [cfg.merge?.why ?? 'no merge grant was read'])];
  if (!off.length) return { call: 'done', ...said };
  return { call: 'ask', act: cfg.ready === 'yes' ? 'merge' : 'undraft', ...said, question: `PR #${pr.number} is green at ${at} with a clean review, and desk does not merge it because ${off.join(', and ')}: undraft and merge it on GitHub, or set that row to yes with /desk-setup, and desk merges it; the ticket is then done` };
}

// A body with `_drag <file>_` cells left and a fenced ```evidence block, where §4 Evidence workflow
// names the workflow that fills them (cfg.evidence, evidence.mjs), once per head (cfg.evidenceRun(head)):
// `evidence` starts it, `wait` while it runs, `evidence-failed` once it failed or filled no cell (the pass
// groups those into one fix for the repo, evidence.mjs evidenceFixPlan), and `person` once it has run and
// cells are still left, which undraftCall sends to a capture worker first where their files are missing.
// Anything else is null: no workflow fills them.
function evidenceCall(pr, cfg) {
  const wf = cfg.evidence?.workflow;
  if (!wf || !hasEvidenceBlock(pr.body)) return null;
  const n = pr.number;
  const at = String(pr.head ?? '?').slice(0, 9);
  const left = dragCells(pr.body);
  const rec = cfg.evidenceRun?.(pr.head) ?? null;
  if (!rec) return { call: 'evidence', why: `${left} screenshot cell(s) left at ${at}, which §4 Evidence workflow \`${wf}\` fills`, workflow: wf, cells: left };
  if (rec.state === 'running') return { call: 'wait', why: `its evidence workflow \`${wf}\` is taking the screenshots at ${at}${rec.url ? ` (${rec.url})` : ''}` };
  const action = `fix its \`evidence\` block and re-run \`gh workflow run ${wf} -f pr=${n}\`, or ${noCellsLeft(n)}`;
  // A run that failed, or filled no cell, is the repo's to fix, not cells only the person can reach.
  if (runFailed(rec, left)) {
    const how = rec.conclusion === 'failure' ? 'failed' : 'filled none of its cells';
    return { call: 'evidence-failed', act: 'shots', why: `its evidence workflow \`${wf}\` ${how} at ${at}${rec.url ? ` (${rec.url})` : ''} and left ${left} screenshot cell(s)`, action, workflow: wf, runId: rec.runId, url: rec.url ?? null, conclusion: rec.conclusion, at: rec.at ?? null };
  }
  return { call: 'person', act: 'shots', why: `its evidence workflow \`${wf}\` ran at ${at} (${rec.conclusion}${rec.url ? `, ${rec.url}` : ''}) and left ${left} screenshot cell(s): ${dragFiles(pr.body).join(', ')}`, action };
}
// What a person does about cells nothing of desk's can fill. They are never asked to upload.
const noCellsLeft = (n) => `edit the body of #${n} so no \`_drag <file>_\` cell is left`;

// What a draft leaving with its screenshots still in the upload queue is said with, and the note its
// body gets naming them (withQueuedNote adds it once, after QUEUED_MARK).
const QUEUED = 'screenshots queued: upload broken';
export const QUEUED_MARK = '<!-- desk:screenshots-queued -->';
const queuedNote = ({ why, files }) => [
  QUEUED_MARK,
  `**Screenshots queued: upload broken** (${why}). desk's upload queue holds these files and puts each in its cell once its uploader works again:`,
  ...files.map((f) => `- \`${f}\``),
].join('\n');
export const withQueuedNote = (body, queued) => (String(body).includes(QUEUED_MARK) ? body : `${String(body).replace(/\s+$/, '')}\n\n${queuedNote(queued)}\n`);

// The uploads a PR's screenshots get that exit with no result line and fill no cell before they are
// the person's: the pass's own and one retry. The ticket's upload_crash is { pr, dir, tries, log, busy,
// throttled, filled }, log its whole output, busy when the last try found the shared browser profile in
// use, throttled (its retry_after, or true) when GitHub's rate limit stopped it, and filled the cells a
// crash filled, which spent no try.
export const UPLOAD_TRIES = 2;
export const UPLOAD_CRASHED = /, and desk's upload of them crashed on \d+ tr(?:y|ies); its output is saved in /;
export const crashOf = (t, n) => (t.upload_crash && Number(t.upload_crash.pr) === Number(n) ? t.upload_crash : null);

// The call for a draft's `_drag <file>_` cells, or null with none left: only the cells hold it here,
// however its upload ended. Each goes to what can fill it: §4 Evidence workflow, then for any it left
// with no file a capture worker (fix-tries.mjs captureTry), then for files desk holds the §3 pr-images
// upload, and the person only once none can. cfg as undraftCall's (evidence, evidenceRun, missingShots,
// upload, shotDir).
export function cellCall(t, pr, cfg) {
  const cells = dragCells(pr.body);
  if (!cells) return null;
  const n = pr.number;
  const person = (why, action) => ({ call: 'person', act: 'shots', why, action });
  const evidence = evidenceCall(pr, cfg);
  if (evidence && evidence.call !== 'person') return evidence;
  const missing = cfg.missingShots?.(pr.body) ?? [];
  if (missing.length) {
    return { ...person(`${missing.length} screenshot(s) in its body were never taken: ${missing.join(', ')}`, noCellsLeft(n)), call: 'capture', files: missing };
  }
  const left = `${cells} screenshot cell(s) left: ${dragFiles(pr.body).join(', ')}`;
  // Files whose job waits in the machine's upload queue while the release this pass runs finds GitHub's
  // PR page taking no file (cfg.uploadBroken(names), upload-queue.mjs uploadBroken): the PR leaves draft
  // without them, its body naming each file queued, and the job puts them in once a release with a fix
  // runs it.
  const broken = cfg.uploadBroken?.(dragFiles(pr.body)) ?? null;
  if (broken) {
    return { call: 'past', why: `${QUEUED} (${broken.why})`, action: `nothing: the upload queue puts them in once desk is installed with a fix for its uploader, or ${noCellsLeft(n)}`, queued: { why: broken.why, files: broken.files } };
  }
  const crash = crashOf(t, n);
  if (crash?.busy) {
    return { call: 'wait', why: `${left}: desk's upload of them found the shared browser profile in use, and the next pass tries it again`, crashed: crash };
  }
  if (crash?.throttled) {
    const after = typeof crash.throttled === 'string' ? ` after ${crash.throttled}` : '';
    return { call: 'wait', why: `${left}: GitHub's rate limit throttled desk's upload of them, and a pass${after} tries it again`, crashed: crash };
  }
  if (crash && crash.tries < UPLOAD_TRIES) {
    const how = crash.filled ? `crashed after filling ${crash.filled} cell(s), which spends no try (${crash.tries} of ${UPLOAD_TRIES} spent)` : `crashed (try ${crash.tries} of ${UPLOAD_TRIES})`;
    return { call: 'wait', why: `${left}: desk's upload of them ${how}, and the next pass tries it again; its output is saved in ${crash.log}`, crashed: crash };
  }
  if (crash) {
    const said = `${left}, and desk's upload of them crashed on ${crash.tries} ${crash.tries === 1 ? 'try' : 'tries'}; its output is saved in ${crash.log}`;
    const fix = `read that output, then put them in with \`node ~/.claude/desk/bin/upload-images.mjs ${n} ${crash.dir}\` or ${noCellsLeft(n)}`;
    // A PR that changes no UI (cfg.nonUi: its triage record's `renders` is not true), in a repo whose §4
    // Evidence workflow is unset, does not wait in draft on its screenshots: `past` lets undraftCall go on
    // to undraft it, and the pass keeps their upload as a follow-on step (pass/undraft.mjs).
    if (cfg.nonUi === true && !cfg.evidence?.workflow) return { call: 'past', why: said, action: fix, crashed: crash };
    return { ...person(said, fix), crashed: crash };
  }
  // Reported while the upload row was not yes. Once it is, the pass's own upload below takes them.
  if (cfg.upload !== 'yes' && t.images_reported === true && t.images_uploaded !== true) {
    return { ...person(`${left}, whose files are saved, but config §3 pr-images leaves their upload to a person`, `approve it with \`DESK_UPLOAD_APPROVED=1 node ~/.claude/desk/bin/upload-images.mjs ${n} <its screenshot directory>\``), unapproved: true };
  }
  // Files desk holds for every cell (cfg.missingShots found none missing) that no upload was tried for:
  // the pass's own upload puts them in (KAN-629: a worker that captured but never printed
  // AUTOPILOT_IMAGES left its cells to the person while desk held every file). cfg.upload is §3
  // pr-images as the pass reads it, cfg.shotDir the ticket's screenshot directory (evidence.mjs
  // ticketShotDir). Only `none` of the recorded outcomes allows it: `none` is recorded where the
  // directory held no screenshot, so no asset of these files exists on GitHub and one upload duplicates
  // nothing. `true` and `partial` mean the uploader already put assets on GitHub, which it cannot list
  // or reuse, so uploading the directory again would duplicate them (uploadShots); those cells stay
  // the person's, as before. A spawn clears the flag, so a later round's own screenshots are not held back.
  if (cfg.upload === 'yes' && cfg.shotDir && cfg.missingShots && (t.images_uploaded == null || t.images_uploaded === 'none')) {
    return { call: 'upload', why: `${left}, whose files desk holds in ${cfg.shotDir}, and the pass uploads them`, action: null, dir: cfg.shotDir };
  }
  if (evidence) return evidence;
  return person(`${left}, whose files desk holds but could not put in the body`, noCellsLeft(n));
}

// What desk does about each file a draft's cells name, read off the call cellCall makes for it, so the
// person who says done is told what the pass will do: [{ file, doing }].
export function cellPlan(t, pr, cfg) {
  const c = cellCall(t, pr, cfg);
  if (!c) return [];
  const wf = `\`${cfg.evidence?.workflow}\``;
  const spent = c.call === 'capture' && captureTry(t, { pr: pr.number, head: pr.head, files: c.files })?.call === 'stuck';
  const doing = (file) => {
    if (c.crashed?.throttled && c.call === 'wait') return `GitHub's rate limit throttled desk's upload of it, and a pass${typeof c.crashed.throttled === 'string' ? ` after ${c.crashed.throttled}` : ''} tries it again`;
    if (c.queued) return `it waits in desk's upload queue, as its uploader is broken (${c.queued.why}), so the PR leaves draft without it and the queue puts it in once desk is installed with a fix`;
    if (c.call === 'past') return `desk's upload of it crashed on every try (its output is in ${c.crashed.log}), so the PR leaves draft without it and putting it in is a step for after the merge`;
    if (c.crashed) return c.call === 'wait' ? `desk's upload of it ${c.crashed.busy ? 'found the shared browser profile in use' : 'crashed'}, and the next pass tries it again` : `desk's upload of it crashed on every try (its output is in ${c.crashed.log})`;
    if (c.call === 'evidence') return `${wf} takes it at the next pass`;
    if (c.call === 'wait') return `${wf} is taking it now`;
    if (c.call === 'evidence-failed') return `${wf} ${c.conclusion === 'failure' ? 'failed' : 'filled none of its cells'}, so desk fixes the workflow for the repo and runs it again`;
    if (c.call === 'capture' && c.files.includes(file)) return spent ? "desk's capture try could not take it" : 'a capture worker takes it at the next pass';
    if (c.unapproved) return 'its file is saved, and config §3 pr-images leaves its upload to a person';
    if (c.call === 'upload') return 'desk holds its file and uploads it at the next pass';
    if (/^its evidence workflow/.test(c.why ?? '')) return `${wf} ran and could not take it`;
    return 'desk holds its file but could not put it in the body';
  };
  return dragFiles(pr.body).map((file) => ({ file, doing: doing(file) }));
}

// Whether anyone but `handle`, and not a bot, has reviewed or commented on the PR: the line between
// §3 pr-conflict-unreviewed and pr-conflict-reviewed. With no handle to tell them apart, everyone counts.
export function humanReviewed(pr, handle) {
  return [...(pr.reviews ?? []), ...(pr.comments ?? [])].some((x) => isHuman(x.author, handle));
}

// Whether a person holds a ticket's draft PR #n by having put it back to draft: { why, action }, or
// null. The pass's own undraft of #n (the ticket's `undraft` record says `ready`), or a hold already
// recorded, settles it with no read. Otherwise `redrafts` is the PR's convert_to_draft events,
// [{ at, by }] oldest first: nothing in a batch converts a ticket's PR back, so any one is a person's.
// REDRAFT_JQ reads them from the PR's issue events, one `<at>\t<by>` line each.
export const REDRAFT_JQ = '.[] | select(.event == "convert_to_draft") | [.created_at, (.actor.login // "")] | @tsv';
// How long a draft may go with no mergeability answer from GitHub before desk repairs it once, and
// again after that repair before it is the person's. DESK_UNKNOWN_SECS overrides it.
export const UNKNOWN_LIMIT_MS = (Number(process.env.DESK_UNKNOWN_SECS) > 0 ? Number(process.env.DESK_UNKNOWN_SECS) : 30 * 60) * 1000;
// The one repair tried for a head with no mergeability answer, `{ at, head, ok, out }`, in words.
export function repairSaid(r) {
  const at = `at ${String(r.head ?? '?').slice(0, 12)}, ${r.at}`;
  return r.ok ? `desk already updated its branch from its base once (gh pr update-branch ${at}), and GitHub still has no answer`
    : `desk's one repair, updating its branch from its base (gh pr update-branch ${at}), was refused: ${r.out ?? 'no reason given'}`;
}
// The spell with no mergeability answer that undraft record `was` keeps for PR #n at `head`: the record,
// or null where it is not this spell (another PR, a call not waiting on that answer, or another head with
// no repair tried, as the repair is itself a new head).
export function unknownSpell(was, n, head) {
  const ours = ['wait', 'person'].includes(was?.call) && was.pr === n && was.unknown_since;
  return ours && (was.sha === head || was.unknown_repair) ? was : null;
}
// A redraft with its reason posted asks for a fix try, not a hold only the person releases.
// `redrafts` are the PR's convert_to_draft events (personHold's), `posts` its conversation comments and
// review bodies together (gh pr view --json comments,reviews: a comment's createdAt, a review's
// submittedAt). The latest redraft is answered once a fix try records its time (instructionFix
// `redraft_at`, on the ticket's fix or its fix_tries): its worker has had it, so it holds nothing more.
// Unanswered, its reason is the newest post after it by anyone but desk's worker: the person who
// redrafted it may leave the reason to the orchestrator, or post it as a review. A post of desk's is
// never a reason, and a silent redraft followed by one stays the person's hold. Its login cannot say
// which those are, as desk may post from the person's own handle, so each is known by what it carries:
//   - a worker's own words (a reply to a review, a note on what it changed) open with a desk marker,
//     which desk's gh wrapper puts on every PR comment and review a worker posts (gh-calls.mjs
//     WORKER_POST), whatever the worker wrote;
//   - what desk's own code writes is known by its text (deskPost): a desk marker (the ledger) or a local
//     review's (a report, which the wrapper sends with its own first line: review-gate.mjs
//     LOCAL_MARKERS), the undraft comment, the carried-review comment, an acceptance of review gaps (how
//     accept-gaps.mjs grantComment ends), a ruling on them recorded through desk-needs-you, which has
//     a fix try of its own, and desk-needs-you's acceptance of a finding as built or hand-off to a
//     reviewer (feedback-options.mjs: ACCEPT_TEXT, HAND_END). A reply the person posts through it is
//     their own words, read as theirs.
// A cloud ticket's session runs outside that wrapper and writes as the login that opened its PR
// (`session`, pass/shared.mjs sessionLogin: null where that login is the person's too), so on its PR a
// post by that login is the session's.
// A worker started before the wrapper marked posts wrote unmarked, and one still running may yet. So a
// redraft is read for a reason only where it was made more than UNMARKED_WORKER_MS, longer than any
// worker runs, after this machine's workers began posting marked (`marked`, gh-calls.mjs
// workerPostsMarkedSince): an earlier one, and any with no such time kept, stays the person's hold, as
// every redraft was before. -> { at, by, why }, or null with none posted.
const UNMARKED_WORKER_MS = 24 * 3_600_000;
const CARRIED = /^The review posted on `[0-9a-f]+` is carried to this head /;
const deskPost = (body, opener = body.split('\n', 1)[0].trim()) => /^<!--\s*desk/.test(body) || LOCAL_MARKERS.includes(opener) || body.startsWith(UNDRAFT_LEAD)
  || CARRIED.test(body) || body.endsWith(GRANTED) || body.endsWith(AGENT_SETTLED) || opener.endsWith(`${VIA_NEEDS_YOU}:`)
  || body.endsWith(ACCEPT_TEXT) || body.endsWith(HAND_END);
export const redraftAnswered = (t, redrafts) => {
  const last = (redrafts ?? []).at(-1);
  return !!last?.at && [t?.fix, ...(t?.fix_tries ?? [])].some((x) => x?.redraft_at === last.at);
};
export function redraftAsk(t, redrafts, posts, { session = null, marked = null } = {}) {
  const last = (redrafts ?? []).at(-1);
  const at = Date.parse(last?.at ?? '');
  if (!(at > Date.parse(marked ?? '') + UNMARKED_WORKER_MS) || redraftAnswered(t, redrafts)) return null;
  const theirs = (c) => !session || String(c.author?.login ?? '').toLowerCase() !== String(session).toLowerCase();
  const said = (posts ?? []).filter(theirs).map((c) => ({ body: String(c.body ?? '').trim(), when: Date.parse(c.createdAt ?? c.submittedAt ?? '') }))
    .filter(({ body, when }) => when > at && body && !deskPost(body))
    .sort((a, b) => a.when - b.when);
  return said.length ? { at: last.at, by: last.by || null, why: said.at(-1).body } : null;
}
// What the person does for PR #n once a fresh merge ref is all that is left to try.
export const freshMergeRef = (n) => `push a new commit to #${n} (an empty one will do) for a fresh merge ref; if it still has no answer, open a new PR from its branch`;
// A hold the person recorded until another PR merges, which a pass has released (draft-hold.mjs), holds nothing more.
export function personHold(t, n, redrafts = []) {
  if (draftReleased(t, n, redrafts)) return null;
  const was = t.undraft?.pr == null || t.undraft.pr === n ? t.undraft ?? {} : {};
  if (was.call === 'held') return { why: was.why, action: was.action };
  const last = redrafts.at(-1);
  if (was.call !== 'ready' && !last) return null;
  const how = last ? `${last.by ? ` by ${last.by}` : ''}${last.at ? ` at ${last.at}` : ''}` : ' after the pass undrafted it';
  return { why: `it was put back to draft${how}`, action: `undraft #${n} to release it; the merge driver then merges it once it is green` };
}

// t: the queue ticket. pr: { number, head, base, branch, mergeState, mergeable, body, reviews, comments, checks, carry, scope }
// (checks as pr_status keeps them; carry(sha), when given, says whether a verdict posted on sha holds at
// the head, as verdictCarries does, and scope(sha, body) what a head it does not hold at still needs
// read, as reviewScope does). cfg: { spine, perm, approved, localReview, clean, handle, required,
// advisory, stateChecks (§4 State checks, gate.mjs parseStateChecks's checks), permKey, judgement, rerun (§3 ci-rerun), reruns(name) -> reruns tried at the head,
// cooledDown (the last rerun has had its gap), builds (§4 Check builds, parsed), built(head) -> the
// check build recorded at that head, behind(head) -> the base's name when the head is behind it, evidence (§4 Evidence workflow, parsed), evidenceRun(head) -> the
// evidence run recorded at that head, missingShots(body) -> the files its `_drag <file>_` cells name that
// the ticket's screenshot directory does not hold, upload (§3 pr-images, `yes` where the pass may
// upload) and shotDir (that directory) for cellCall's `upload` call, nonUi (the PR changes no UI, so cells
// its upload crashed on every try leave draft with it: cellCall `past`), conflictUnreviewed, conflictReviewed (§3
// pr-conflict-unreviewed and -reviewed), untriggered(base, head, branch) -> gate.mjs untriggeredChecks's map
// for a required check that never reported, stale(base, head, branch, baseHead) -> staleTriggers's
// { behind, reopen } for one the pass's base sync or reopen starts, runOf(runId), cancels(name) and now
// for a check stuck pending (stuckCall), fault(check) -> gate.mjs runnerFault's why for a red check the
// runner killed or lost, or null, rerunsOk(name), the reruns GitHub accepted at this head, and passAt,
// the pass's ISO time, from which a head with no mergeability answer is aged, and updateBranch (§3
// pr-update-branch), whether that head may be repaired once, and runnerWait(check), whether a check's
// self-hosted runner is offline, and runsAfter(head, job, check, workflow), whether that check of the
// job's run finishes only after it (runnerChecks) }. Beside `offline`, `untested` names the checks whose
// tries at this head do not count, kept by name: none that a check not waiting on a runner shares.
export function undraftCall(t, pr, cfg) {
  if (cfg.spine) return null;
  const waits = runnerChecks(pr.checks, cfg, pr.head);
  const call = draftCall(t, pr, cfg, waits);
  const cls = call?.call === 'person' ? classHolding(t, pr, cfg) : null;
  const c = cls ? { ...call, held_by: cls } : call;
  if (!c || !waits.off.size) return c;
  const others = new Set(latestPerCheck(pr.checks ?? []).filter((x) => !waits.aside.has(x)).map((x) => x.name));
  const untested = [...new Set([...waits.aside].map((x) => x.name))].filter((name) => !others.has(name));
  return { ...c, offline: [...waits.off.values()], untested };
}

// The standing class (standing.mjs CLASSES) whose §3 row alone leaves a draft's `person` call to the
// person, kept on the call as `held_by`: the one that, at yes, makes the same call desk's own act of that
// class. Null where no row would move it.
const CLASS_ACTS = {
  undraft: { at: 'perm', calls: ['ready'] },
  'ci-rerun': { at: 'rerun', calls: ['rerun', 'cancel', 'build', 'rebuilt', 'wait'] },
  upload: { at: 'upload', calls: ['upload'] },
};
function classHolding(t, pr, cfg) {
  return Object.keys(CLASS_ACTS).find((cls) => {
    const { at, calls } = CLASS_ACTS[cls];
    if (cfg[at] === 'yes') return false;
    const trial = { ...cfg, [at]: 'yes' };
    return calls.includes(draftCall(t, pr, trial, runnerChecks(pr.checks, trial, pr.head))?.call);
  }) ?? null;
}

function draftCall(t, pr, cfg, { off, idle, aside }) {
  const n = pr.number;
  // `act`: what the person does, as its code (step-acts.mjs), which the unblock map joins steps by.
  const person = (act, why, action) => ({ call: 'person', act, why, action });
  if (/^none$/i.test(String(cfg.localReview ?? '').trim())) {
    return person('review', '§4 Local review command is none, so there is no review verdict to read', `review #${n}, then undraft it`);
  }
  const clean = String(cfg.clean ?? '').trim();
  if (!rowSet(clean)) {
    return person('setup', '§4 Clean review verdict is not set, so no review can be read as clean', 'set it with /desk-setup');
  }
  if (!cfg.handle) return person('setup', '§1 GitHub handle is not set, so no review verdict can be attested', 'set it with /desk-setup');
  // A review at the head that found a P0 or a P1 is a code change for a fix worker, whatever else is
  // wrong with the PR: the pass sends it back (fix-tries.mjs reviewFix) with the review's body and
  // the inline comments it reads by the review's id.
  // Under a plain-text row the latest review may still be a desk-review verdict (plainVerdictAt reads
  // it against desk-review's own counts), and its P0s and P1s go the same way.
  // `verdictHandle`, where given, is the logins whose verdict counts on this PR (pass/shared.mjs verdictHandle).
  const atHead = verdictAtHead(pr.reviews, cfg.verdictHandle ?? cfg.handle, pr.head, clean, pr.carry, pr.scope);
  const { plain, review, verdict, found, range, targeted } = atHead;
  // Under §3 autopilot-judgement yes, its requirement gaps go the same way: a worker makes the call.
  const gaps = cfg.judgement === 'yes' && Number(found?.gaps) > 0;
  // A P2 it lists is a fix worker's too; one deferred, or listed nowhere, is the person's.
  const p2s = Number(found?.p2) > 0 && !(Number(found?.deferred) > 0) && openFindings(review?.body, ['P2']).length > 0;
  // A gap fix try settles its gaps with an empty commit, which carries the verdict it answered: a verdict
  // whose only open items are gaps, carried to the head, is not at it, so the head goes to a review try.
  const gapsCarried = !!atHead.carried && gaps && !(Number(found?.p0) > 0 || Number(found?.p1) > 0 || p2s);
  const v = gapsCarried ? verdictAt(found, pr.head, clean) : atHead.v;
  const carried = gapsCarried ? null : atHead.carried;
  const withCarried = (c) => (carried ? { ...c, carried, ...(range ? { range } : {}) } : c);
  // One counting a P2, deferred or not, or a gap it lists nowhere desk can read goes there once too, to be
  // posted again (relistFix).
  const relist = !!v.settle && !!found && relistFix(t, { pr: n, head: pr.head, verdict: found, body: review?.body }) != null;
  if (v.settle && found && (Number(found.p0) > 0 || Number(found.p1) > 0 || p2s || gaps || relist)) {
    return { ...person('settle', v.why, `settle the ${gaps ? 'findings or gaps' : 'findings'} on #${n}`), call: 'findings', verdict: found, review: review.body, reviewId: review.id };
  }
  if (prInConflict(pr)) {
    const c = person('conflict', 'it has a merge conflict with its base', `resolve the conflict on #${n}; it then needs a fresh review`);
    return (humanReviewed(pr, cfg.handle) ? cfg.conflictReviewed : cfg.conflictUnreviewed) === 'yes' ? { ...c, call: 'conflict' } : c;
  }
  if (pr.mergeable !== 'MERGEABLE') {
    // A merge ref can wedge: no answer for hours, and no run started for the head. Aged from when this
    // head first had no answer (kept on the undraft record), past UNKNOWN_LIMIT_MS its branch is
    // updated from its base once where §3 pr-update-branch is yes (`repair`), and past the limit again
    // after that it is the person's. The repair is a new head, so once tried the age carries across heads.
    const spell = unknownSpell(t.undraft, n, pr.head);
    const repair = spell?.unknown_repair ?? null;
    const since = spell ? spell.unknown_since : cfg.passAt ?? null;
    const minsFrom = (at) => (at && cfg.passAt ? Math.floor((Date.parse(cfg.passAt) - Date.parse(at)) / 60000) : 0);
    const mins = minsFrom(since);
    const keep = { unknown_since: since, ...(repair ? { unknown_repair: repair } : {}) };
    const wait = { call: 'wait', why: `GitHub has not yet worked out whether it conflicts with its base (${pr.mergeable ?? 'no answer'})`, ...keep };
    if (mins * 60000 < UNKNOWN_LIMIT_MS) return wait;
    const stuck = `GitHub has not worked out whether it conflicts with its base (${pr.mergeable ?? 'no answer'}) at ${String(pr.head).slice(0, 12)} for ${mins} minutes: its merge ref looks wedged, and GitHub starts no run for that head`;
    const fresh = freshMergeRef(n);
    if (!repair) {
      if (cfg.updateBranch !== 'yes') return { ...person('push', `${stuck}; no repair was permitted, as config §3 pr-update-branch is "${cfg.updateBranch ?? 'no'}"`, fresh), ...keep };
      return { call: 'repair', why: `${stuck}, so its branch is updated from its base once (gh pr update-branch) for a fresh merge ref`, stuck, action: fresh, ...keep };
    }
    if (repair.ok && minsFrom(repair.at) * 60000 < UNKNOWN_LIMIT_MS) return { ...wait, why: `${wait.why}, after desk updated its branch from its base for a fresh merge ref` };
    return { ...person('push', `${stuck}; ${repairSaid(repair)}`, fresh), ...keep };
  }
  // §4 State checks read the PR's reviews or approvals, not its code, so no fix turns them green.
  const stateNames = reviewGates(cfg.stateChecks);
  // Those a clean draft does not wait for: all but desk's own verdict check, which reads that draft's verdict.
  const parkable = new Set([...stateNames].filter((x) => x !== VERDICT_CHECK));
  // A check waiting on an offline runner is set aside: alone, or with review gates, it is the runner's to
  // clear, and beside anything else not green, the rest is what the draft waits on now. While one is still
  // queued, a check that never reported may be one that runs after it.
  let checks = latestPerCheck(pr.checks ?? []);
  let required = cfg.required ?? [];
  const setAside = (gone) => {
    checks = checks.filter((c) => !gone.has(c));
    const names = new Set([...gone].map((c) => c.name).filter((name) => !checks.some((c) => c.name === name)));
    required = required.filter((c) => !names.has(c));
  };
  setAside(aside);
  const gateOf = (o = {}) => evaluateGate(checks, { required, advisory: cfg.advisory ?? [], ...o });
  // A review gate pending as a status with no Actions run may wait on a reviewer that skips drafts, and
  // stuckCall can time out only a run, so a clean draft that waited for it could wait for ever. It holds
  // that draft no more than a red one does (below), so it is set aside: the draft's other checks are
  // re-run, built or answered without it, and the merge driver waits for it once the PR is ready. Where
  // nothing else has reported, or a required code check has not, CI may only not have started, so the
  // draft waits as it was.
  const parked = v.clean ? checks.filter((c) => c.status !== 'completed' && !c.runId && parkable.has(c.name)) : [];
  if (parked.length) {
    const was = { checks, required };
    setAside(new Set(parked));
    if (gateOf({ required: required.filter((c) => !parkable.has(c)) }).state === 'absent') ({ checks, required } = was);
  }
  const unread = parked.filter((c) => !checks.includes(c)).map((c) => c.name);
  const runnerWait = { call: 'wait', why: offlineSaid(off) };
  if (off.size) {
    const rest = gateOf({ required: required.filter((c) => !stateNames.has(c)), waived: [...stateNames] });
    const queued = [...off.values()].some((o) => o.status === 'queued') && !rest.failing.length && !rest.pending.length;
    if (queued || rest.reasons.length === (rest.succeeded ? 0 : 1)) return runnerWait;
  }
  let gate = gateOf();
  // A required check that never reported may be one its workflow never runs on this PR's base.
  if (gate.state === 'absent' && pr.base && cfg.untriggered) {
    const untriggered = cfg.untriggered(pr.base, pr.head, pr.branch ?? null) ?? {};
    if (Object.keys(untriggered).length) gate = gateOf({ untriggered });
  }
  // A wait on a check that will never finish is no wait: it is re-run, or put to the person.
  const stuck = () => stuckCall(gate, checks, cfg, n);
  const running = () => stuck() ?? { call: 'wait', why: `checks still running (${gate.pending.join(', ')})` };
  if (gate.state === 'pending') return running();
  // One the base's or the default branch's copy of the workflow runs waits for the pass, which syncs the
  // base and reopens the PR so it gets a run.
  if (gate.state === 'absent' && !gate.failing.length && pr.base && cfg.stale) {
    const s = cfg.stale(pr.base, pr.head, pr.branch ?? null, pr.baseHead ?? null) ?? {};
    const why = { ...s.behind, ...s.reopen };
    if (Object.keys(why).length) return { call: 'wait', why: `its base ${pr.base} is to be synced or the PR reopened before CI runs: ${Object.entries(why).map(([c, w]) => `required check "${c}" ${w}`).join('; ')}` };
  }
  // Checks a workflow skips on a draft never go green there, so only an undraft runs them.
  // An advisory check, whatever its result, does not change that: one not passing is left out, and one
  // skipped still counts as skipped. One §4 Required checks names is judged as the gate judges it, advisory or not.
  const adv = new Set(cfg.advisory ?? []);
  const excused = (c) => isAdvisory(c, adv) && !requiredPasses(c) && !(cfg.required ?? []).includes(c.name);
  const skippedBeside = (names) => skippedOnly([...checks, ...aside].filter((c) => !names.has(c.name) && !excused(c)));
  const skipped = gate.state !== 'pass' && skippedBeside(new Set());
  // A red check is a code change for a fix worker, and a head with no verdict to read is a review for a
  // review worker: the pass sends them there (fix-tries.mjs), and to the person once no try is left.
  // Cancelled, timed-out or runner-ended checks are re-run and §4 Check builds ones built first (above
  // them here).
  // desk-gate's verdict check reads the review on the head, not the code, so no fix turns it green:
  // red alone, it is a review worker's (below), and beside other red checks the fix worker's review
  // after its fix clears it.
  // Held only by a review gate that never reported, with no verdict at the head to read, the
  // review is owed: it goes to a review worker (below), not to the person as a check that is not green.
  const reviewOwed = !v.clean && !v.settle && absentReviewGates({ checks: pr.checks, untriggered: Object.fromEntries((gate.untriggered ?? []).map((c) => [c, true])) }, cfg).length > 0;
  const red = gate.state !== 'pass' && !skipped && !reviewOwed;
  const codeRed = gate.failing.filter((f) => !stateNames.has(f.name));
  const stateRed = gate.failing.filter((f) => stateNames.has(f.name)).map((f) => f.name);
  // Whether nothing but `names` keeps the gate from passing, or from a pass once marking it ready runs the
  // checks CI skipped on the draft.
  const onlyLacks = (names) => {
    const g = gateOf({ required: required.filter((c) => !names.has(c)), waived: [...names] });
    return g.state === 'pass' || (!g.succeeded && g.reasons.length === 1 && skippedBeside(names));
  };
  // Whether the red code checks are all that holds it: this same call, made with them listed as advisory and
  // out of the required row, lets the draft go. So the way on the pass offers is always one that frees it,
  // whatever its review gates, other checks and screenshot cells are doing. -> what the call says of it:
  // `alone`, and `bare` where it takes another check passing too; else null. Workflows that cannot be read
  // name no trigger.
  const heldAlone = () => {
    if (!codeRed.length || !v.clean || off.size) return null;
    const names = new Set(codeRed.map((f) => f.name));
    const read = (f) => f && ((...a) => { try { return f(...a); } catch { return {}; } });
    const listed = { ...cfg, required: (cfg.required ?? []).filter((c) => !names.has(c)), advisory: [...(cfg.advisory ?? []), ...names], untriggered: read(cfg.untriggered), stale: read(cfg.stale) };
    const goes = (more = []) => {
      const c = draftCall(t, { ...pr, checks: [...(pr.checks ?? []), ...more] }, listed, { off, idle, aside });
      return c?.call === 'ready' || c?.act === 'undraft';
    };
    if (goes()) return { alone: true };
    return goes([{ name: 'another check', status: 'completed', conclusion: 'success', runId: null }]) ? { alone: true, bare: true } : null;
  };
  // A §4 Check builds answer for a draft they alone hold, `own` as its action is what clears the check.
  const ownAlone = (c) => {
    const alone = heldAlone();
    return alone ? { ...c, failing: codeRed, ...alone, own: true } : c;
  };
  if (red) {
    const rr = rerunCall(gate, cfg, n, { off, idle });
    const alone = rr?.call === 'person' ? heldAlone() : null;
    if (alone) return { ...rr, failing: codeRed, ...alone };
    if (rr) return (rr.call === 'wait' && stuck()) || rr;
    const bc = buildCall(gate, cfg, n, pr.head, t);
    if (bc) return (bc.call === 'wait' && stuck()) || ownAlone(bc);
  }
  // Past the reruns and builds, which start at once, checks still running are a wait, whatever is red so
  // far: a gate that reads the others (a review or CI gate) is red until they finish, so a fix worker or
  // the person gets the draft only once every check has finished. Only a check with an Actions run, which
  // stuckCall can time out, holds it: a status or app check with no run could pend forever unseen.
  const watched = checks.some((c) => c.status !== 'completed' && c.runId && gate.pending.includes(c.name));
  if (red && watched) return running();
  const unbuilt = red ? unbuiltCall(gate, cfg, n, pr.head) : null;
  if (unbuilt) return ownAlone(unbuilt);
  // Red on state checks alone: the gate passes once they are set aside as advisory, with nothing else
  // missing or failing but the checks CI skipped on the draft. A green one still counts as the gate's one success.
  // Red only on checks the merge driver waives (§4 Known flaky checks, cfg.waived): no fix worker, and the
  // draft goes on as a green one does, for the driver to rerun them and waive them as it would out of draft.
  const waived = red && codeRed.length > 0 && !stateRed.length && !codeRed.some((f) => required.includes(f.name))
    && !!cfg.waived?.([...new Set(codeRed.map((f) => f.name))]);
  if (waived && off.size) return runnerWait;
  // So is a clean one lacking only its review gates, whatever each one lacks: red, never reported, or
  // completed neutral. A reviewer that skips drafts may not pass one until the PR is ready.
  const stateOnly = (stateRed.length > 0 && onlyLacks(stateNames)) || (v.clean && onlyLacks(parkable));
  // No run exists to re-run: the workflow's trigger has to take the base, a change to the repo.
  if (red && gate.untriggered?.length && !codeRed.length) {
    return person('trigger', `its checks are not green: ${gate.reasons.join('; ')}`,
      `add ${pr.base} (or a pattern such as feat/**) to the pull_request branches of the workflow that runs ${gate.untriggered.map((c) => `"${c}"`).join(', ')}, a change to the repo; once #${n}'s branch has it, its next push runs the check (re-running cannot, as no run exists)`);
  }
  if (red && !waived && (codeRed.length || (!stateOnly && !stateRed.includes(VERDICT_CHECK)))) {
    const spent = cfg.rerun === 'yes' && gate.failing.some((f) => (cfg.reruns?.(f.name) ?? 0) >= RERUNS_MAX) ? `, still after ${RERUNS_MAX} reruns at this head` : '';
    // Red only on code checks §4 Required checks does not name: the gate passes once §4 Advisory checks names them.
    const optional = codeRed.length === gate.failing.length && gateOf({ advisory: [...(cfg.advisory ?? []), ...codeRed.map((f) => f.name)] }).state === 'pass'
      ? [...new Set(codeRed.map((f) => `"${f.name}"`))] : [];
    const one = optional.length === 1;
    const notGreen = optional.length
      ? person('checks', `its checks are not green: ${gate.reasons.join('; ')}${spent}; ${one ? 'it is not' : 'none of them is'} a §4 Required check`,
        `list ${optional.join(', ')} under §4 Advisory checks (/desk-setup) to let #${n} through without ${one ? 'it' : 'them'}, or fix ${one ? 'it' : 'them'} on #${n}: any red check holds the draft unless that row names it`)
      : person('checks', `its checks are not green: ${gate.reasons.join('; ')}${spent}`, `fix or re-run the checks on #${n}`);
    const alone = heldAlone();
    // A cancelled or timed-out run tested no code, so a fix worker has nothing to fix until its reruns are spent.
    if (!spent && codeRed.length && codeRed.every((f) => INTERRUPTED.has(f.conclusion))) return { ...notGreen, ...(alone ? { failing: codeRed, ...alone } : {}) };
    // Beside a red code check, the red §4 State checks go with it, for the fix try to name as not its
    // worker's. With none, what holds the draft is in the gate's reasons, which its why already names.
    const state = codeRed.length ? gate.failing.filter((f) => (cfg.stateChecks ?? []).some((x) => x.name === f.name)) : [];
    return { ...notGreen, call: 'checks', failing: codeRed, ...(state.length ? { state } : {}), ...alone };
  }
  if (!v.clean && !v.settle) return { ...person('review', v.why, `review #${n} at its head`), call: 'review', ...(targeted ? { targeted } : {}) };
  if (!v.clean) return person('settle', v.why, `settle the findings or gaps on #${n}`);
  // Held by any other state check alone, red, neutral or never reported, a clean draft leaves draft as a green one
  // does: the reviewer that turns it green reads only ready PRs, and the merge driver holds a ready PR until it is green.
  if (red && stateRed.includes(VERDICT_CHECK)) {
    const why = `its ${VERDICT_CHECK} check reads only a verdict posted on the head${carried ? `, and its verdict is carried from ${carried.slice(0, 9)}` : ''}`;
    return withCarried({ ...person('review', why, `review #${n} at its head`), call: 'review' });
  }
  const shots = cellCall(t, pr, cfg);
  if (shots && shots.call !== 'past') return shots;
  // Cells a crashed upload left on a PR that changes no UI go with it out of draft (cellCall `past`):
  // `past` carries them, on the ready call and the person's alike, for the pass to keep as a follow-on step.
  // Cells whose files wait in a paused upload queue (cellCall `past` with `queued`) go with it too, the
  // body naming the files queued.
  const past = !shots ? {} : shots.queued ? { past: { why: shots.why, action: shots.action, queued: shots.queued } }
    : { past: { why: shots.why, action: shots.action, log: shots.crashed.log } };
  // Worded apart from cellCall's crash text (UPLOAD_CRASHED) and with no "screenshot": needs-you reads
  // those as a draft waiting on its cells, and this one waits only on the person's undraft.
  const cells = !shots ? '' : shots.queued ? `; the images in its cells wait in desk's upload queue while its uploader is broken (${shots.queued.why}), named in its body`
    : `; the cells desk's upload could not put in (its output is saved in ${shots.crashed.log}) are a follow-on step for after it merges`;
  // Skipped on a draft, the pass undrafts it only where §3 pr-ready is yes, and the person otherwise:
  // the undraft starts the run, and the merge driver waits for that run (gate.mjs evaluateGate's readyAt).
  // A review gate is not CI, so whatever one is doing, green included, never hides that CI was skipped.
  const ciSkipped = skipped || (skippedBeside(stateNames)
    && evaluateGate(checks.filter((c) => !stateNames.has(c.name)), { required: required.filter((c) => !stateNames.has(c)), advisory: cfg.advisory ?? [] }).state !== 'pass');
  if (ciSkipped && cfg.perm !== 'yes') return { ...person('undraft', `${SKIPPED_ON_DRAFT}${cells}`, `undraft #${n}`), ...past };
  const read = plain ? v.verdict : verdict;
  if (cfg.perm === 'yes') return withCarried({ call: 'ready', why: null, note: null, verdict: read, ...past });
  if (cfg.perm === 'ask' && cfg.approved) {
    return withCarried({ call: 'ready', why: null, verdict: read, note: `- [${t.key}] undrafted #${n} at ${pr.head}: §3 ${cfg.permKey} is ask, batch approval given at Stage 3`, ...past });
  }
  // The review gates it leaves draft without: pending with no run, required and never reported, or neutral.
  const open = [...unread, ...required.filter((c) => parkable.has(c) && !checks.some((x) => x.name === c)),
    ...(red ? new Set(checks.filter((c) => parkable.has(c.name) && !requiredPasses(c)).map((c) => c.name)) : [])];
  const state = waived ? `clean, red only on §4 Known flaky checks the merge driver waives (${[...new Set(codeRed.map((f) => f.name))].join(', ')})`
    : stateRed.length ? `clean, red only on §4 State checks (${stateRed.join(', ')})`
      : open.length ? `clean, waiting only on §4 State checks (${open.join(', ')})` : 'clean and green';
  return withCarried({ ...person('undraft', `it is ${state}, and config §3 ${cfg.permKey} is "${cfg.perm}"${cfg.perm === 'ask' ? ' with no batch approval' : ''}${cells}`, `undraft #${n}`), ...past });
}
