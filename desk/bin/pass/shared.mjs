// The pure helpers more than one phase of a pass uses, and the snapshot every phase starts from. Each
// takes what it reads as arguments: none starts a process, calls git, gh or Jira, or writes the queue.
// A helper that does any of those stays in pass.mjs as an action handler.
import { keyFamily, keyPattern, onOpenPr } from '../batch-state.mjs';
import { cutText } from '../cut-text.mjs';
import { isNone, CONFIG_ROWS, configValues } from '../desk-env.mjs';
import { creditKind, resetText, limitName } from '../usage-limit.mjs';
import { HANDOFF_STAGES, requeueStage } from '../handoff.mjs';
import { FOLLOW_ON_MAX, UPLOAD_STEP, uploadPr, staleUpload } from '../harvest.mjs';

export { UPLOAD_STEP, gateListsOf, uploadPr, staleUpload };
import { FINISHED } from '../queue-states.mjs';
import { ownedIds } from '../spine-check.mjs';
import { evaluateGate, pinnedMerge, stateFailing, loginIn, FAILED } from '../gate.mjs';
import { LIVE_READ_FORMS, LOCAL_SHARE, LOCAL_SHARE_WHY, gateListsOf } from '../config-schema.mjs';
import { blockersOf } from '../queue-states.mjs';
import { openFindings, otherTries } from '../fix-tries.mjs';
import { pendingDisputes, standingRulings, withRulings } from '../dispute-judge.mjs';
import { syncTryNext } from '../spawn-order.mjs';
import { verdictReadAt } from '../undraft.mjs';
import { parseVerdict } from '../../templates/scripts/desk/review-gate.mjs';

// ---- the snapshot ---------------------------------------------------------
// The session registry (claude-logins.mjs readRegistry) as a phase reads it. A failed read must never
// look like "everything finished", which would re-spawn work already in flight, so it reads as
// unread: `read` false, and `sessions` and `liveSids` null, never empty.
export function registryView(registry) {
  const read = Array.isArray(registry?.live);
  return {
    read,
    why: read ? null : registry?.why ?? null,
    sessions: read ? registry.live : null,
    liveSids: read ? new Set(registry.live.map((a) => a.sessionId)) : null,
  };
}

// What every phase's snapshot holds: the queue's tickets as the phase starts, the pass's one registry
// read (registryView), and the time. A phase adds what else it reads.
export const phaseSnapshot = ({ tickets, registry, now }) => ({ tickets, registry, now });
// The stage a ticket's PR is opened at, and a worker finishes with its review posted.
export const PR_STAGE = 7;
// How the park of a worker that finished short of PR_STAGE starts (pass/advance.mjs stoppedShort), so the
// PR status step leaves that ticket to the worker it was sent back to (pass/stuck-prs.mjs routeOf).
export const STOPPED_SHORT = 'STOPPED SHORT —';
export const stoppedShortPark = (q) => String(q ?? '').startsWith(STOPPED_SHORT);

// ---- the shared actions --------------------------------------------------------
// The two actions every phase may return, each run by pass.mjs PHASE_HANDLERS: queue fields to set on a
// ticket, and a line for the pass's report list `list` (with no key where the line is the batch's). A
// waiting line names its cause instead of a list (waitOn): pass/causes.mjs picks the list from it.
export const set = (key, ...fields) => ({ type: 'set', key, fields });
export const say = (key, list, line) => ({ type: 'report', ...(key ? { key } : {}), list, line });
export const waitOn = (key, cause, line) => ({ type: 'report', ...(key ? { key } : {}), list: 'waiting', cause, line });
// A waiting line for a step on ticket `key`: another person's where the ticket is theirs, else the person's,
// with cause `mine` (pass/causes.mjs saidCause).
export const stepOn = (key, line, mine = 'step') => ({ ...waitOn(key, mine, line), whose: true });
// The same as the `wait` action of the clears and reconcile steps, which pass.mjs says once a pass by its line.
export const stepWait = (key, line, mine = 'step') => ({ type: 'wait', key, cause: mine, line, whose: true });
// Whether two tracker status or state names are the same, as Jira compares them: case and spaces aside.
export const sameState = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
// The transition (from a { id, to } list, as the transitions action gives it) that leads to `state`, or
// null: how both Done steps pick the move.
export const transitionTo = (list, state) => (list ?? []).find((x) => sameState(x.to, state)) ?? null;

// How long a base sync waits for the preview-build slot before it claims the next free unit
// (pass/batch-base.mjs), as desk-q's note on the wait says.
export const SLOT_FRONT_MS = 30 * 60 * 1000;

// ---- disputed review findings --------------------------------------------------
// A review fix answer `rf` (fix-tries.mjs reviewFix) for PR `pr` at `head`, with each dispute on the
// ticket whose finding the review still lists ruled on (dispute-judge.mjs): the `judge` action -> the
// ruling, recorded on the ticket's `rulings` and applied by withRulings, with the earlier rulings whose
// finding the review still lists: those stand on every pass, so an escalation stays with the person
// and an upheld finding's reasoning stays on the next try. `body` is the review's, read for its findings
// where `rf` is stuck; `gate` marks a §4 Gate reviewer's review. A dry run asks no judge.
// `refix(t)` reads the review fix again for the ticket with this pass's rulings on it (reviewFix): a try
// that disputed every finding pushed nothing, so `rf` is stuck at its own head, and an all-uphold ruling
// sends the next try that must address them, not the person. A requeue is read again too: `rf` was read
// before the ruling, so it took that try for a stall and may carry its escalation step, which the uphold
// excuses.
export function* judgeDisputes(t, rf, { pr, head, body = '', gate = false, dry = false, refix = null }) {
  if (!rf || !(t?.disputes?.length || t?.rulings?.length)) return rf;
  // A stuck answer's `listed` holds the inline findings reviewFix read too; else only the body's are known.
  // A requeue's findings carry the check each was frozen with (withChecks), which is no part of the finding
  // a judge rules on.
  const listed = rf.call === 'requeue' ? (rf.fix?.findings ?? []).map(({ check: _c, semantic: _s, ...f }) => f) : rf.listed ?? openFindings(body, ['P0', 'P1', 'P2']);
  const standing = standingRulings(t, listed);
  const open = pendingDisputes(t, listed);
  if (!open.length) return withRulings(rf, standing);
  if (dry) { yield waitOn(t.key, 'rerun', `${t.key} (dry run): would ask a judge on ${open.length} disputed review finding(s) on PR #${pr}`); return withRulings(rf, standing); }
  const rulings = [];
  for (const x of open) {
    const r = yield { type: 'judge', key: t.key, pr, head, gate, dispute: x.dispute, finding: x.finding };
    if (r) rulings.push(r);
  }
  if (!rulings.length) return withRulings(rf, standing);
  const all = [...(t.rulings ?? []), ...rulings];
  yield set(t.key, `rulings=${JSON.stringify(all)}`);
  const upheld = refix && rulings.every((r) => r.outcome === 'uphold');
  return withRulings((upheld && refix({ ...t, rulings: all })) || rf, [...standing, ...rulings]);
}

// ---- logins, subscriptions and usage holds ----------------------------------
// A paused worker whose session is still live is quiet, not wedged, until this long after the reset.
export const LIMIT_GRACE_MS = 30 * 60 * 1000;
// Passes with no log growth before a worker is reported quiet, and before it is stopped as wedged. Workers
// log no partial messages, so a long model turn or a suite behind the test lock writes nothing until it ends.
export const QUIET_PASSES = 3;
export const WEDGE_PASSES = 6;
// A worker past WEDGE_PASSES that is running its own suite under the test lock, or queued for it, is
// quiet, not wedged, until it has been held that way for this long.
export const SUITE_WAIT_CEILING_MS = 30 * 60 * 1000;
// A worker whose log grew only by the harness's tool_progress heartbeat, for one tool call running
// longer than this, is hung in that call and stopped as wedged.
export const TOOL_CALL_CEILING_MS = 30 * 60 * 1000;

// Whether `login` is the repo's own login `repoLogin`: only a limit there holds the batch.
export const sameLogin = (repoLogin, login) => !!repoLogin && !!login && login.dir === repoLogin.dir;
// How a limit lifted, once it has: its reset passed, else the probe call succeeded.
export const liftedHow = (l, now = Date.now()) => (l.resetsAt != null && now >= l.resetsAt * 1000 ? `its reset at ${resetText(l.resetsAt)} passed` : 'a probe call succeeded');
export const untilText = (l) => (l.resetsAt != null ? ` until ${resetText(l.resetsAt)}` : '');
// When a paused worker resumes: at its limit's reset, which no probe is made before (pass.mjs lifted),
// or, with no reset time known, once a probe call succeeds.
export const resumeText = (l) => (l.resetsAt != null ? 'then it resumes' : 'then it resumes, or sooner once a probe call succeeds');
// A worker waiting at a usage limit until it lifts (or the grace after its reset) is paused, not quiet.
// The limit passed in is one the worker has not answered since (usageLimit's `resumed` is false).
export const pausedOn = (limit, now = Date.now()) => !!limit && !limit.resumed && (limit.resetsAt == null || now < limit.resetsAt * 1000 + LIMIT_GRACE_MS);
// The batch's usage hold `h` ({ type, resetsAt }), in a line.
export const usageHeldText = (h) => `${limitName(h.type)}${untilText(h)} holds every spawn and resume, until it lifts${h.resetsAt != null ? '' : ' or a probe call succeeds'}`;

// ---- base fix tries -----------------------------------------------------------
// What a base_fix try is for: a conflict, a merge §4 Merged-tree check failed, the epic PR's review
// (kind `review`), or the promotion PR's red checks (kind `checks`).
export const tryWhat = (x) => (x?.kind === 'review' ? 'epic PR review' : x?.kind === 'checks' ? 'promotion PR check' : x?.check ? 'merged-tree fix' : 'conflict fix');
// The last try's number, which a try that waited only on the test lock leaves for the next one too.
export const tryNo = (rec) => rec.tries[rec.tries.length - 1]?.try ?? rec.tries.length;

// Why PR `p` ({ pr, branch, author }) is not ticket `t`'s own, or null when it is: a PR on a branch
// other than the one its worker made, or one opened by an account other than desk's (`logins`, the §1
// GitHub handle and its review account, comma-joined, as E.verdictLogins gives them, read by gate.mjs
// loginIn). A field not read is not held against it.
export function notOwnPr(t, p, logins) {
  const at = p?.branch, mine = t?.branch;
  if (at && mine && at !== mine) return `PR #${p.pr} is on branch ${at}, not ${t.key}'s branch ${mine}`;
  if (p?.author && String(logins ?? '').trim() && !loginIn(p.author, logins)) return `PR #${p.pr} was opened by ${p.author}, not by ${String(logins).split(',').map((x) => x.trim()).join(' or ')}`;
  return null;
}
// The other tickets PR `p` ({ branch, title, body }) names, where it names none of ticket `t`: it did their
// work, and `t` only builds on it. [] where it names `t`, or is on its branch, or names no ticket at all.
// `pattern` is §4 Ticket key pattern, or null where it is unset, for t's own family alone.
export function namesOthers(t, p, pattern) {
  const text = [p?.branch, p?.title, p?.body].map((x) => String(x ?? '')).join('\n');
  if ((t.branch && p?.branch === t.branch) || new RegExp(keyPattern(t.key)).test(text)) return [];
  const any = [pattern && `(?<![A-Za-z0-9-])(?:${pattern})(?![A-Za-z0-9])`, keyFamily(t.key)].filter(Boolean).join('|');
  return any ? [...new Set(text.match(new RegExp(any, 'g')) ?? [])] : [];
}
// Why ticket `t`'s recorded PR (`t.result.pr`, read into `t.pr_status`) was not opened by desk, or null:
// adopted, or not its own (notOwnPr).
export const notDeskPr = (t, logins) => (t.adopted ? `PR #${t.result?.pr} was adopted, not opened by desk`
  : notOwnPr(t, { pr: t.result?.pr, branch: t.pr_status?.branch, author: t.pr_status?.author }, logins));
// How a not-its-own park's question starts: foreignQuestion writes it, foreignParkPr reads it back.
const foreignLead = (n) => `its PR #${n} is not its own: `;
// The lead holds no character a pattern reads specially but the group put in for the number.
const FOREIGN_LEAD = new RegExp(`^${foreignLead('(\\d+)')}`);
// The PR a not-its-own park (foreignQuestion) names, or null for any other question.
export const foreignParkPr = (question) => Number(FOREIGN_LEAD.exec(String(question ?? ''))?.[1]) || null;
// The park a ticket gets when PR #n, not its own (notOwnPr's `why`), was taken or reported as its result.
export const foreignQuestion = (n, why) => `${foreignLead(n)}${why}. desk takes as a ticket's result only a PR on the branch its worker made, opened by desk's account, so nothing is done to #${n}: no fix or review try, undraft, reopen or merge. If #${n} already holds this ticket's work, take the ticket out of the batch; otherwise requeue it so a worker makes it on its own branch`;
// The one item for ticket `key`, Done in Jira while its PR #n is still open: nothing waiting on it closes.
// The clears step and the reconcile step both say it in these words, so the pass says it once.
export const openPrLine = (key, n, repo) => `${key} is Done in Jira, but its PR #${n} is still open, so nothing about it is closed: merge #${n}, ${pinnedMerge(n, repo)}, close it, or move ${key} out of Done`;
// The waiting line for ticket `key`'s PR `s`, out of draft and green, where no merge driver merges it (`rows`
// says why) and nothing else holds it. `whose` is whoseStep's answer; `sent` is the try this pass sent it, or
// 'stuck' where its owed review could not be posted; `owed` is whether its head still owes a review.
export function greenPrWait(key, s, { whose, sent = null, owed = false, feedbackFirst = true, rows, repo }) {
  const taker = whose.who ?? 'you', merges = whose.who ? `${whose.who} merges it` : 'merge it yourself', pinned = pinnedMerge(s.pr, repo);
  const held = `${key}: MERGE HELD — PR #${s.pr} is out of draft and green, but`;
  // Changes requested are put to the person first, a try sent or not, and the line keeps whichever hold
  // applies: they are told to merge only where no try was sent and no review is owed. A stuck owed review
  // is said as its own hold.
  if (feedbackFirst && s.reviewDecision === 'CHANGES_REQUESTED' && sent !== 'stuck') {
    const then = sent ? `, and this pass sent it a ${sent} try: do not merge it yet; once that try is done, the pass puts it to ${taker} to merge`
      : owed ? ', and a fix try pushed its head with no review of its own, and this pass read no clean review at it: do not merge it until a clean desk-review is posted at its head'
        : `, and no merge driver merges it (${rows}): work the feedback first, then ${merges}, ${pinned}`;
    return waitOn(key, whose, `${key}: CHANGES REQUESTED — PR #${s.pr} is out of draft and green, but changes are requested on it${then}`);
  }
  // A stuck owed review is the person's step; a try this pass sent moves on its own once it is done.
  if (sent === 'stuck') return waitOn(key, whose, `${held} a fix try pushed its head with no review of its own, and no clean review could be posted at it: do not merge it until a clean desk-review is posted at its head`);
  if (sent) return waitOn(key, 'handoff', `${held} this pass sent it a ${sent} try: do not merge it yet; once that try is done, the pass puts it to ${taker} to merge`);
  if (owed) return waitOn(key, 'rerun', `${held} a fix try pushed its head with no review of its own, and this pass read no clean review at it: do not merge it until a clean desk-review is posted at its head`);
  return waitOn(key, whose, `${key}: READY TO MERGE — PR #${s.pr} is out of draft and green, and no merge driver merges it (${rows}): ${merges}${feedbackFirst ? ' once no review thread is left unresolved' : ''}, ${pinned}`);
}
// A merged PR's merge commit as gh reads it (`mergeCommit`), or null where GitHub names none.
export const mergeOid = (v) => (/^[0-9a-f]{40}$/.test(String(v?.mergeCommit?.oid ?? '')) ? v.mergeCommit.oid : null);

// The queue's subscription_off value to write, or null when it stands as `was`: the repo's row pinned
// to a subscription set off (`repoSub`, desk-env thisRepoSubscription) is recorded from `at`, and
// dropped once the pin resolves again. DESK_SUBSCRIPTION naming one is not recorded: the row is what
// the person is told to move.
export function subscriptionOffWrite(was, repoSub, at) {
  const off = repoSub.off && repoSub.fix === 'the row' ? { email: repoSub.email, login: repoSub.off.name } : null;
  if (!(off ? was?.email !== off.email || was?.login !== off.login : was)) return null;
  return off ? JSON.stringify({ since: at, ...off }) : 'null';
}

// ---- scope and specs ---------------------------------------------------------
// A feature spine is the queue's `spine` in feature mode.
export const isSpineOf = (q, t) => q.feature === true && q.spine === t.key;
// A feature child that owns criteria (the queue's `owners`, recorded when plan-batch seeds).
export const ownsSpecsOf = (q, t) => q.feature === true && !isSpineOf(q, t) && ownedIds(q.owners, t.key).length > 0;
// The time an owned-spec run may take.
export const SPEC_RUN_MS = 30 * 60 * 1000;
// §4 Acceptance specs, from the row's values: the spec directory and the command taking {ids}. Unset,
// both are null, and each check names what is missing.
export function acceptanceSpecsOf(row) {
  if (row && !isNone(row)) return { specDir: row[0], cmd: row.find((x) => x.includes('{ids}')) ?? null };
  return { specDir: null, cmd: null };
}

// ---- link and build parks ----------------------------------------------------
export const LINKS_HEAD = 'Issue links not made: ';
export const linksLine = (needs) => `${LINKS_HEAD}${needs.map((n) => n.why ?? n).join('; ')}`;
// The clears-when kind of a park that waits only on links a person can make.
export const LINKS_MADE = 'links-made';
// A park question without the links line the pass adds to it, which its link steps already hold.
export const ownWords = (question) => String(question ?? '').split(`. ${LINKS_HEAD}`)[0];
// A link the pass could not make, kept as a follow-on step under §3 jira-edit.
export const LINK_STEP = 'Issue link not made: ';
// The follow-on steps desk made itself (link and upload steps): a worker's own steps are added to them,
// never in place of them, and they are not the worker declaring steps of its own.
export const deskStep = (s) => [LINK_STEP, UPLOAD_STEP].some((p) => String(s?.step ?? '').startsWith(p));
// Desk's own steps, less any upload step for a PR other than `pr` where it is given.
export const deskSteps = (steps, pr = null) => (Array.isArray(steps) ? steps : []).filter((s) => deskStep(s) && !staleUpload(s, pr));
// A park's own words, kept as the one follow-on step a merge-only park leaves for after its merge, after
// any steps desk made in an earlier round (`had`, the ticket's follow_on).
export const parkFollowOn = (park, had) => `follow_on=${JSON.stringify([...deskSteps(had), { step: cutText(park.trim(), FOLLOW_ON_MAX), row: null }])}`;
// Config §4 Merge extra checks: unset or `none` is none. Not in gateListsOf, which undrafting reads as green.
export function mergeExtra() {
  const row = configValues('merge-extra-checks');
  return row && !isNone(row) ? row : [];
}
// Whether PR status s is held by a failing reviewer check (`reviewer`, health.mjs: the account desk posts
// verdicts from is not one §4 Gate reviewers counts, or cannot be read): red only on a §4 State check of
// kind verdict (`stateChecks`), with nothing pending, under `gate` (gateListsOf). A review or fix try
// there posts a verdict the gate does not count. Undraft and the fix tries both read it.
export function reviewerGated(s, { reviewer, gate, stateChecks }) {
  if (!reviewer || s?.state !== 'OPEN') return false;
  const g = evaluateGate(s.checks ?? [], gate);
  if (g.state !== 'fail' || g.pending.length) return false;
  const verdict = new Set(stateFailing(g.failing, stateChecks).filter((f) => f.kind === 'verdict').map((f) => f.name));
  return verdict.size > 0 && g.failing.every((f) => verdict.has(f.name));
}

// ---- fix tries ---------------------------------------------------------------
// The files a PR conflicts on, from `git merge-tree --write-tree --name-only` output `o` (its first line
// is the tree), or null when git could not say (o null) or named none.
export function conflictFilesIn(o) {
  const files = o?.split('\n').slice(1).filter(Boolean) ?? [];
  return files.length ? files : null;
}
// What a fix try's record on the ticket keeps beside its try, kind and head: a review try what it quoted,
// so a later review can tell a finding it cleared from one that survived it; a protected-files try the
// files it judged, so none is sent to a worker twice; a renames try its renames; a conflict try its PR and
// base, whether it was a merged-tree failure (`check`) and the base it was read against, so the review after
// it can be told from any other (conflict-carry.mjs); a red-checks try the checks it was sent for (and, as `own`, those failing tests
// of the PR's own where the base is red too, and, as `seen` and `base_sha`, the failing lines it was sent at
// and the base's tip, so the next try can tell a repeat: fix-tries.mjs repeatOf), and a feedback try on an outside
// reviewer's review that reviewer (and, one the person sent, `person`, as a review try keeps it), so a try failed while the base was red on those checks, or while that
// reviewer was down, can be given back (fix-tries.mjs refundsFor). Under the progress budget a try also
// keeps the failing checks it was sent at (`failing`), so the next try's can be compared with them
// (fix-tries.mjs budgetSpent), and an escalation try its step (`escalate`), so a step is made once
// (fix-tries.mjs escalationStep).
export const fixTryQuote = (f) => ({ ...tryQuote(f), ...(Array.isArray(f.failing) ? { failing: f.failing } : {}), ...(f.escalate ? { escalate: f.escalate } : {}) });
// The gaps a review try is recorded as sent for: less those the person's `fix` took along with tries of
// their own left (fix-tries.mjs gapsBeside), which it does not spend.
const gapsTried = (f) => (f.gaps ?? []).filter((g) => !f.gaps_untried?.includes(g));
const tryQuote = (f) => (f.kind === 'review' ? { ...(f.findings?.length ? { findings: f.findings } : {}), ...(gapsTried(f).length ? { gaps: gapsTried(f) } : {}), ...(f.taken?.length ? { taken: f.taken } : {}), ...(f.item_tries?.length ? { item_tries: f.item_tries } : {}), ...(f.person ? { person: true } : {}) }
  : f.kind === 'protected' ? { paths: f.paths } : f.kind === 'renames' ? { renames: f.renames }
    : f.kind === 'conflict' ? { pr: f.pr, base: f.base, ...(f.check ? { check: true } : {}), ...(f.base_sha ? { base_sha: f.base_sha, merge_base: f.merge_base } : {}) }
      : f.kind === 'checks' && f.checks?.length ? { checks: f.checks.map((c) => c.name), ...(f.checks.some((c) => c.own_tests?.length || c.own_steps?.length) ? { own: f.checks.filter((c) => c.own_tests?.length || c.own_steps?.length).map((c) => c.name) } : {}), ...(f.seen ? { seen: f.seen } : {}), ...(f.base_sha ? { base_sha: f.base_sha } : {}) }
        : f.kind === 'feedback' ? { ...(f.external?.login ? { external: { login: f.external.login } } : {}), ...(f.person ? { person: true } : {}) }
          : f.kind === 'instruction' ? { ...(f.from ? { from: f.from } : {}), ...(f.sources?.length ? { sources: f.sources } : {}), ...(f.redraft_at ? { redraft_at: f.redraft_at } : {}) } : {});

// ---- handoffs and resumes --------------------------------------------------
// What a session stopped at the per-worker budget gets on top of that budget, once, to commit, push
// and finish its stage (resume=budget).
export const BUDGET_RESUME_USD = 5;
export const WORKER_BUDGET_ROW = `config §${CONFIG_ROWS['worker-budget'].section} "${CONFIG_ROWS['worker-budget'].row}"`;
// The stages a session hands off to, in stage order: Object.keys lists an integer-like key (7) before '4b'.
export const HANDOFF_ORDER = Object.keys(HANDOFF_STAGES).sort((a, b) => parseFloat(a) - parseFloat(b));
// The commands that start a ticket again from Stage 0, for FROM_ZERO and RESUME_OR_ZERO.
const RESTART_ZERO = (t) => `queue.mjs set ${t.key} handoff_stage=null, then queue.mjs requeue ${t.key}`;
export const FROM_ZERO = (t) => `To start it again from Stage 0 instead: ${RESTART_ZERO(t)}`;
// A park after repeated mid-stage handoffs: resuming at `stage` with handoff_pct `next` first, and Stage
// 0, which throws the branch's work away, second. `cap` is the threshold when it cannot be raised any
// further: an interactive session at the stage is recommended then. `next` null names no value.
export const RESUME_OR_ZERO = (t, stage, { next = null, cap = null } = {}) => `${cap != null
  ? `Its handoff threshold is already at the cap (${cap}%), so a higher one cannot help. Recommended: carry Stage ${stage} on in an interactive session in its worktree${t.worktree ? ` ${t.worktree}` : ''}`
  : `Recommended: resume it at Stage ${stage} with a higher handoff threshold: queue.mjs set ${t.key} handoff_pct=${next ?? '<higher %>'}, then queue.mjs requeue ${t.key}`}. `
  + `Or start it again from Stage 0, which discards the work on its branch and open PR: ${RESTART_ZERO(t)}`;
// Config §3b "Resume a killed worker (times)", from its raw value and row name: unset is 2; anything but
// a whole number is said (`bad`) and read as 0, which marks a killed worker failed.
export function resumeSetting(raw, row) {
  if (raw == null || isNone(raw)) return { row, limit: raw == null ? 2 : 0, bad: null };
  if (/^\d+$/.test(String(raw).trim())) return { row, limit: Number(raw), bad: null };
  return { row, limit: 0, bad: `config §3b "${row}" is "${raw}" — want a whole number; read as 0, so a killed worker is marked failed` };
}
// Where a killed worker's resume stops, under `resume` (resumeSetting): off, or this ticket has had as
// many as the row allows. Null when it may resume.
export function resumeRefusal(resume, t, why) {
  const n = t.resumes ?? 0;
  if (resume.limit <= 0) return { fail: `Resuming is off (${resume.bad ?? `config §3b "${resume.row}" is 0`}), so it is marked failed` };
  if (n >= resume.limit) {
    return { park: `killed again (${why}) after ${n} resume(s), the most config §3b "${resume.row}" allows (${resume.limit}), so it is not resumed. ` +
      `Session ${t.session_id}, worktree ${t.worktree}. Requeue it for a fresh worker with queue.mjs requeue ${t.key}` };
  }
  return null;
}
// When this computer last started, in ms: `stamp` (DESK_BOOT_TIME, ISO or epoch seconds, which stands
// in for it in tests), else `now` less `uptimeS` seconds.
export function bootTime(stamp, now, uptimeS) {
  if (stamp) return /^\d+$/.test(stamp) ? Number(stamp) * 1000 : Date.parse(stamp);
  return now - uptimeS * 1000;
}
// A worker stopped for a planned reboot (resume=reboot) waits for the computer to restart after its
// stop, or, when none comes, for `drainMins` (config §3b "Maintenance drain limit (minutes)", `drainRow`)
// from the stop, then resumes anyway. -> {why} once it may resume, else {wait}.
export function rebootReady(t, { bootMs, drainMins, drainRow, now = Date.now() }) {
  const at = Date.parse(t.reboot_stop_at ?? '');
  const stop = (t.resume_why ?? 'stopped for a planned reboot').replace(/^stopped/, 'it stopped');
  if (!Number.isFinite(at) || bootMs > at) {
    return { why: `the computer restarted at ${new Date(bootMs).toISOString().replace(/\.\d+Z$/, 'Z')} after ${stop}` };
  }
  const until = at + drainMins * 60000;
  if (now >= until) return { why: `no reboot was seen within ${drainMins} min (config §3b "${drainRow}") of when ${stop}` };
  return { wait: `${stop.replace(/^it /, '')}, resumed after the computer restarts, or at ${new Date(until).toISOString().replace(/\.\d+Z$/, 'Z')} if it does not` };
}

// ---- live reads --------------------------------------------------------------
// The report's waiting line for a config §4 Live reads row that does not parse (live-read.mjs
// parseLiveReads), or null when it parses.
export const liveReadsUnparsed = (readRow) => (readRow.errors.length
  ? `live reads: none run this pass, since config §4 Live reads does not parse: ${readRow.errors.join(', ')} (want ${LIVE_READ_FORMS}). Run /desk-setup`
  : null);

// A review try (kind rereview) reviews its PR's head and changes no file.
export const reviewOnlyTry = (t) => Boolean(t?.fix && !t.fix.finished && t.fix.kind === 'rereview');
// Set on the spawn that starts a ticket's unfinished fix try, so fixTryStale tells a try whose worker ran
// from one still waiting for its first: the queue fields to set, none when it has started or finished.
export const fixStartSets = (t, at) => (t.fix && !t.fix.finished && !t.fix.started ? [`fix.started=${at}`] : []);
// A cloud ticket runs in the cloud until its PR is read (advanceCloud records result.pr and
// cloud.pr_at), and its branch is then on origin. A fix try of a kind the session can work from what
// the PR shows (cloudTakes) goes back to that session (cloudFixRoute), or to a new cloud session
// on the PR's branch where it is gone, and runs in the cloud while it is out (`cloud.fix`, fixInCloud).
// Any other work after the PR, another kind of fix try or a rework, is a local worker's on that branch
// at origin's tip (setup-worktree.sh with DESK_BRANCH_FROM_ORIGIN), which pushes there. cloud.pr_at
// outlives the local spawn, which clears result; a new cloud start resets it.
export const cloudPrHere = (t) => t?.location === 'cloud' && (t.result?.pr != null || t.cloud?.pr_at != null);
// The head a cloud ticket's session left on its PR (advanceCloud records cloud.head), where its own
// desk-review posted the verdict; null for a local ticket, for one recorded before the head was kept, and
// once a local try of any kind has started at that head: a review try reviews it, and a gaps or
// instruction try may post the verdict again there, so a verdict at it may then be the local worker's.
// (A try that fixes something pushes a new head, which this one never is, and one the pass ended before
// any worker ran it, `no_worker`, posted nothing.)
export const cloudHead = (t) => {
  const head = t?.location === 'cloud' ? t.cloud?.head : null;
  if (typeof head !== 'string' || !head) return null;
  const tries = [...(t.fix_tries ?? []), ...(t.fix && !t.fix.no_worker ? [t.fix] : [])];
  return tries.some((f) => f?.head === head) ? null : head;
};
// Review authors GitHub ties to the repo. Anyone can post a review on a public repo, so a verdict
// from any other author, or from a review read without authorAssociation, never counts.
const REPO_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
// On a cloud ticket's own PR `pr`, the login that posted the latest desk-format verdict at the head its
// session left (cloudHead) among `reviews` (gh pr view's), counting only authors tied to the repo: its
// session's review, whichever login it wrote as. null for any other PR, a local ticket, or no such verdict.
export const cloudPoster = (t, pr, reviews) => {
  const head = cloudHead(t);
  if (!head || pr == null || t.cloud.pr == null || Number(t.cloud.pr) !== Number(pr)) return null;
  const login = (reviews ?? []).filter((r) => {
    if (!REPO_ASSOCIATIONS.has(String(r?.authorAssociation ?? '').toUpperCase())) return false;
    const sha = parseVerdict(String(r?.body ?? ''))?.sha;
    return sha && head.startsWith(String(sha));
  }).at(-1)?.author?.login;
  return typeof login === 'string' && login.trim() ? login.trim() : null;
};
// The logins whose desk-format verdict counts on PR `pr`: `handle` (verdictLogins), plus, on a cloud
// ticket's own PR, the login that opened it (cloud.opener, kept with cloud.pr when the pass adopts the
// PR), as its session posted its review under that login, and, given the PR's `reviews`, the login that
// posted the verdict at its cloud head (cloudPoster). Any other PR, and a ticket with no handle, reads
// `handle` alone.
export const verdictHandle = (t, pr, handle, reviews = null) => {
  const c = t?.location === 'cloud' ? t.cloud : null;
  if (!handle || c?.pr == null || pr == null || Number(c.pr) !== Number(pr)) return handle;
  const opener = typeof c.opener === 'string' ? c.opener.trim() : '';
  const extra = [...new Set([opener, reviews ? cloudPoster(t, pr, reviews) : null].filter((l) => l && !loginIn(l, handle)))];
  if (!extra.length) return handle;
  return [...(Array.isArray(handle) ? handle : String(handle).split(',').map((l) => l.trim()).filter(Boolean)), ...extra];
};
// Whether ticket t's review try `f` has its verdict already: a desk-format one, clean or not, at the head
// `v` (a live gh pr view) gives. A try no worker `ran` does not count as one made at that head, so the
// login a cloud session posted its verdict as is still read (cloudPoster). A `fresh` one (fix-tries.mjs
// freshReviewFix) goes to a head that has a verdict by design, so none there ends it.
export const verdictPosted = (t, f, v, handle, ran = false) => {
  if (f?.kind !== 'rereview' || f.fresh) return false;
  const before = ran ? t : { ...t, fix: null, fix_tries: otherTries(t, f) };
  return verdictReadAt(v?.reviews, verdictHandle(before, f.pr, handle, v?.reviews), v?.headRefOid) !== null;
};
// The login a cloud ticket's session writes as on its own PR `pr`, where that is no login of `handle`'s,
// so a post by it is the session's and never the person's: else null (any other PR, a local ticket, or a
// session writing as the person's own login, whose posts no login tells apart).
export const sessionLogin = (t, pr, handle) => {
  const logins = verdictHandle(t, pr, handle);
  return logins === handle ? null : logins.at(-1);
};
// The fix tries a cloud session takes on its own PR: review findings and gaps, red checks and a
// reviewer's threads, each of which the PR shows it; and a conflict with the base (cloudTakes). A sync,
// a person's call, a merged-tree check and the review and capture tries need this computer.
export const CLOUD_FIX_KINDS = ['review', 'checks', 'feedback'];
// A conflict try goes to the session too: merging the base into the PR's branch needs only
// that branch. One the §4 Merged-tree check holds (`check`) runs that check's command, which only this
// computer has, and stays a local worker's.
export const cloudTakes = (f) => CLOUD_FIX_KINDS.includes(f?.kind) || (f?.kind === 'conflict' && !f.check);
// A fix try out to a cloud session: `cloud.fix`, on a session not recorded abandoned. A stopped session
// (queue.mjs stopCloud) keeps its `cloud.fix`, which a requeue keeps too, and a local worker started on
// the try after it must not count as running in the cloud.
export const fixInCloud = (t) => t?.location === 'cloud' && Boolean(t.cloud?.fix) && !t.cloud.abandoned_at;
export const runsInCloud = (t) => t?.location === 'cloud' && (!cloudPrHere(t) || fixInCloud(t));
// A cloud session that may still push to its PR's branch: recorded, and not recorded abandoned.
export const cloudSessionLive = (t) => Boolean(t?.cloud?.session) && !t.cloud.abandoned_at;
// The session a local start of ticket `t` must wait on, or null: an unfinished fix try that writes to its
// cloud PR's branch (any but a review or capture try), while that PR's session is not among `archived`
// (cloud-worker.mjs readArchived). Recorded abandoned is not enough: nothing here can end a cloud
// session, so until the person archives it, it may still push to the branch. The one exception is a
// conflict try (any: cloudFixRoute sends each to a live session first) on a session recorded abandoned after a fix try was sent to
// it (`abandoned_after_send`: no push and no reply in its window, cloud-worker.mjs cloudFixWait, or a
// send that failed): it starts elsewhere at once, and the archive item on needs-you is housekeeping. Its
// new writer guards against a late push from it instead (pass.mjs lateCloudPush, and a new session's
// leased pushes, cloud-worker.mjs cloudFixPrompt). A session recorded abandoned any other way (a stop,
// or the archive wait's own abandoning) was sent nothing, so it is still waited on. -> its URL or id
export function cloudArchiveWait(t, archived) {
  const f = t?.fix, s = t?.cloud?.session;
  if (!cloudPrHere(t) || !f || f.finished || ['rereview', 'capture'].includes(f.kind) || !s || archived.has(s)) return null;
  if (f.kind === 'conflict' && t.cloud.abandoned_at && t.cloud.abandoned_after_send) return null;
  return t.cloud.url ?? s;
}
// How long a fix try waits on that archive before it runs on this computer anyway (DS-1296): archiving
// has no API, so only the person can do it, and an away person would otherwise stall the try for good.
export const ARCHIVE_WAIT_LOCAL_MS = 30 * 60 * 1000;
// When ticket `t`'s archive wait began, in ms, or null where nothing says: the later of its session's
// recorded abandon (the wait abandons a live session on its first pass, pass/start-cloud.mjs abandonCloud; queue.mjs
// stopCloud abandons one too) and its fix try's queueing (`fix.at`), since a session abandoned long
// before this try was queued held nothing until then.
export function archiveWaitSince(t) {
  const at = [t?.cloud?.abandoned_at, t?.fix?.at].map((x) => (typeof x === 'string' ? Date.parse(x) : NaN)).filter(Number.isFinite);
  return at.length && Number.isFinite(Date.parse(t?.cloud?.abandoned_at ?? '')) ? Math.max(...at) : null;
}
// Whether ticket `t`'s archive wait has lasted longer than `ms` at `now` (an ISO string or ms). A wait
// whose start is not recorded never lapses: it waits on the archive as before.
export function archiveWaitLapsed(t, now, ms = ARCHIVE_WAIT_LOCAL_MS) {
  const since = archiveWaitSince(t);
  const n = typeof now === 'number' ? now : Date.parse(now ?? '');
  return since != null && Number.isFinite(n) && n - since > ms;
}
// Whether ticket `t`'s archive-held fix try runs on this computer now (DS-1296): its wait has lapsed
// (archiveWaitLapsed at `now`), and it may run here. One whose try is placed as a cloud-able ticket
// (`cloudFix` 'new') while the person is using this computer (`personUse`) may go only to the cloud
// (placeAtStart), which the archive still bars, so it keeps waiting on the archive as before. The
// session stays on needs-you's archive list either way.
export const archiveRunsHere = (t, { now, cloudFix = null, personUse = false } = {}) =>
  archiveWaitLapsed(t, now) && !(cloudFix === 'new' && personUse);
// Where a cloud ticket's unfinished fix try on its PR goes, decided as its turn in the spawn loop comes:
// 'send' to its live session (cloud-worker.mjs sendCloud), 'new' for a new cloud session on the PR's
// branch where it has none, or null for a local worker: not a cloud PR's, a kind no session takes, a
// resume or handoff (which run here), an escalation try (fix-tries.mjs escalationStep), whose model, effort
// and Codex diagnosis are set at a local start, or with the effort lever on (`effort`), which no cloud
// session can be given. Any other conflict try on a live session is sent to it (issue-1743 AC1):
// one the merged-tree check holds, a resume or handoff, or with the effort lever on. Otherwise it would
// wait on the archive and its session be abandoned with nothing sent; sent, it is given up on only once
// its window passes or the send fails (`abandoned_after_send`), and then runs here as before.
// A ticket on a PR built on this computer (no cloud PR) whose unfinished fix try is a conflict try
// goes 'new' too where localConflictCloud holds, `unpushed` its worktree's read. One that
// conflict try put on the cloud (`cloud.local_pr`) sends only a conflict try there again, on the same
// test: its review, checks and feedback tries stay a local worker's, as on any locally built PR.
// The effort lever counts as on, too, for a ticket whose pin carries an effort arm's value (effortDrawn).
export function cloudFixRoute(t, { effort: on = false, unpushed = () => null } = {}) {
  const effort = on || effortDrawn(t);
  const f = t?.fix;
  if (!f || f.finished || f.escalate) return null;
  if (!cloudPrHere(t)) return !effort && localConflictCloud(t, unpushed) ? 'new' : null;
  if (t.cloud?.local_pr && !(conflictOnly(t) && unpushed() === 0)) return null;
  if (f.kind === 'conflict' && cloudSessionLive(t)) return 'send';
  if (!cloudTakes(f) || toResume(t) || toHandoff(t) || effort) return null;
  if (cloudSessionLive(t)) return 'send';
  return endpointHere(t) ? null : 'new';
}
// Whether ticket t's pin carries a value of the effort lever: an arm of its trial, its baseline `medium`
// included, which is not in the pin's set, or a kept or hand-set value. Every one is a launch effort.
export const effortDrawn = (t) => typeof t?.levers?.values?.effort === 'string';
// A conflict-only fix try: a conflict try a cloud session takes (cloudTakes: not one the
// §4 Merged-tree check holds), on a PR whose last read (pr_status) shows no change requested by a review
// and no check failed (gate.mjs FAILED, the gate's own set, on the conclusions readPrStatus normalised).
// A conflict try is chosen whenever the PR conflicts, so a red check or a review asking for changes
// beside it would go to a try of its own after this one: those PRs stay local.
export const conflictOnly = (t) => {
  const f = t?.fix, s = t?.pr_status;
  if (!f || f.finished || f.kind !== 'conflict' || !cloudTakes(f)) return false;
  if (s?.reviewDecision === 'CHANGES_REQUESTED') return false;
  return !(s?.checks ?? []).some((c) => c?.status === 'completed' && FAILED.has(c.conclusion));
};
// What worktree `wt` holds that origin lacks: its commits on no origin ref, counted as a
// park's note counts them, so a stale ref only counts more and keeps the try local, plus its uncommitted
// files. `git(args)` -> { ok, out }, run in wt; `exists(wt)`. No worktree holds none; null where git
// could not say.
export function unpushedIn(wt, { git, exists }) {
  if (!wt || !exists(wt)) return 0;
  const ahead = git(['rev-list', '--count', 'HEAD', '--not', '--remotes=origin']);
  const dirty = git(['status', '--porcelain']);
  return ahead.ok && dirty.ok ? Number(ahead.out) + String(dirty.out).split('\n').filter(Boolean).length : null;
}
// Ticket t's place at start, as the spawn loop's `place` step records it, mutating t to match (pass.mjs):
// location says where it runs from here on (a pin to this computer, pinnedLocal, stays until location=auto
// clears it), cloud_ok keeps that it could run in the cloud, for a requeue, and start_place what desk-q
// shows, with why. A conflict try on a PR built here placed in the cloud (cloudFix 'new' on a ticket with
// no cloud PR) makes the ticket that PR's cloud ticket: `cloud.pr_at`, so cloudPrHere and
// fromCloudPr hold (a start that stops before its session runs is never a fresh cloud start, and a later
// local try works from the pushed branch), and `cloud.local_pr`, so its PR's later tries other than a
// conflict's stay local (cloudFixRoute). -> the `queue.mjs set` fields to write.
// A try placed there by the pushed-branch row (pushedCloud, `pushed`) already says why in `why`.
export function placeTicket(t, { where, why, cloudFix, at, pushed = false }) {
  const cloudOk = startsInCloud(t);
  const localPr = where === 'cloud' && cloudFix === 'new' && !cloudPrHere(t);
  if (localPr) t.cloud = { ...(t.cloud ?? {}), pr_at: t.cloud?.pr_at ?? at, local_pr: true };
  t.location = where === 'cloud' ? 'cloud' : (cloudPrHere(t) || pinnedLocal(t) ? t.location : null);
  if (cloudOk) t.cloud_ok = true;
  t.start_place = { where, why: localPr && !pushed ? `${why}; a conflict-only try, from PR #${t.fix.pr}'s pushed branch` : why, at };
  return [`location=${t.location ?? 'auto'}`, ...(cloudOk ? ['cloud_ok=true'] : []), `start_place=${JSON.stringify(t.start_place)}`,
    ...(localPr ? [`cloud=${JSON.stringify(t.cloud)}`] : [])];
}
// A ticket whose last session ran on an endpoint subscription stays on this computer: no cloud session runs
// there (start-login.mjs subscriptionCloudGap), whatever the repo codes on now.
const endpointHere = (t) => t?.login?.go ?? null;
// A conflict-only try on a PR built on this computer that may run in a new cloud session, from the PR's
// pushed branch: the ticket may run in the cloud by its triage record (cloud_ok, written at
// admission under §3b "Worker location" `cloud`), is not pinned here, has no cloud PR of its own and was
// never moved here from one (cloud.pr_at: such a ticket never goes back), is no resume or handoff
// (which run here), did not run on an endpoint subscription (endpointHere), and its worktree holds nothing
// origin lacks: `unpushed()` -> the count of its commits not on origin and files not committed, or null
// where that could not be read. Anything else in that worktree would be forked, so the try stays local.
export const localConflictCloud = (t, unpushed = () => null) => t?.cloud_ok === true && !pinnedLocal(t) && !cloudPrHere(t)
  && !endpointHere(t) && t.cloud?.pr_at == null && t.fix?.pr != null && conflictOnly(t) && !toResume(t) && !toHandoff(t) && unpushed() === 0;
// The §3b row that lets a handoff or a fix try of a ticket worked on this computer go to a cloud session
// from its pushed branch while no local slot is free and a cloud session is. Off by default.
export const PUSHED_CLOUD_ROW = 'pushed-cloud';
// Whether ticket `t`'s next start is a handoff or a fix try that may run in a new cloud session from its
// pushed branch, read before the spawn loop knows its slots (decideSpawn weighs those): -> null where the
// row is off (`on`) or it is neither, else { kind: 'handoff' | 'fix', ok, why }, `ok` where it may and
// `why` why not. A resume of a killed worker is neither: its session is on this computer. A fix try goes
// so only where cloudFixRoute (`route`) gave it no cloud route of its own, its kind is one a cloud
// session takes (cloudTakes), its PR is one built here (one a cloud session opened is cloudFixRoute's),
// and it is no escalation step (fix-tries.mjs escalationStep), which sets its model and effort at a local start.
// A handoff goes so only with no PR yet (`pr()` -> its open PR's number, or null), since a new cloud
// session opens its own and the pass adopts the PR opened after it started (so no Decisions restart,
// which needs a PR, reaches one). Nor one whose last round parked past the stage it handed off to
// (requeueStage): spawnHandoff resumes that round, with its park and the person's answer in the
// briefing, and a cloud session would be given neither. Nor one the person has spoken on: a saved
// answer (`answered()` -> true where the ticket's answer file or briefing holds one), a park it was
// requeued from (`prev_park`) or a park a pass cleared (`cleared`). writeBrief carries each of those,
// binding, into every local handoff's briefing, and the cloud handoff's brief carries none. Either needs a ticket the
// triage record lets run in the cloud (cloud_ok), not pinned here (location=auto), with no effort lever
// (no cloud session can be given an effort), and a worktree holding nothing origin lacks (`unpushed()`,
// unpushedIn's count, or null where git could not say).
export function pushedCloud(t, { on = false, route = null, effort = false, unpushed = () => null, pr = () => null, answered = () => false } = {}) {
  if (!on || !t || toResume(t)) return null;
  const f = t.fix && !t.fix.finished ? t.fix : null;
  const kind = toHandoff(t) ? 'handoff' : f && f.pr != null && !f.escalate && !route && cloudTakes(f) && (!cloudPrHere(t) || t.cloud?.local_pr) ? 'fix' : null;
  if (!kind) return null;
  const no = (why) => ({ kind, ok: false, why });
  // Its triage record lets it run in the cloud, but the local share keeps it here, pinned.
  if (pinnedLocal(t) && t.pinned === LOCAL_SHARE) return no(`it is ${LOCAL_SHARE_WHY}, pinned to this computer`);
  if (t.cloud_ok !== true) return no('its triage record says it needs this computer');
  if (pinnedLocal(t)) return no('it is pinned to this computer (location=local)');
  if (effort || effortDrawn(t)) return no('the effort lever is on, and a cloud session cannot be given an effort');
  const go = endpointHere(t);
  if (go) return no(`it started on ${go.label ?? go.name}, and no cloud session runs there`);
  if (!t.branch) return no('it has no branch recorded');
  const n = unpushed();
  if (n == null) return no('its worktree could not be read for work origin lacks');
  if (n > 0) return no(`its worktree holds ${n} commit(s) or file(s) origin lacks`);
  if (kind === 'handoff') {
    const open = t.result?.pr ?? t.draft_pr ?? (t.cloud?.pr_at != null ? null : pr());
    if (open != null || t.cloud?.pr_at != null) return no(`it has a PR already${open != null ? ` (#${open})` : ''}, which a new cloud session would not take over`);
    const next = requeueStage(t);
    if (next?.from === 'round') return no(`its last round parked at Stage ${next.stage}, past the Stage ${t.handoff_stage} it handed off to, so it resumes that round here with the answer it was given`);
    const heard = t.prev_park?.question ? 'it was requeued from a park' : t.cleared?.what ? 'a pass cleared its last park' : answered() ? 'it has an answer from you' : null;
    if (heard) return no(`${heard}, which its briefing here carries as binding and a cloud session would not be given`);
  }
  return { kind, ok: true, why: null };
}
// Where a pushed-branch candidate (pushedCloud's `p`) starts, as decideSpawn reads its slots: -> the
// placeAtStart place it keeps, with why the row did not move it said, or a cloud place. `place` is
// placeAtStart's for it; `localRoom`, `cloudRoom` and `count` (the cloud count placeAtStart says) this pass's.
export function pushedPlace(p, { place, localRoom, cloudRoom, untrusted = null, count = '', branch = null }) {
  const what = p.kind === 'handoff' ? 'handoff' : 'fix try';
  const row = `§3b "Cloud for pushed handoffs and fix tries"`;
  if (localRoom) return { ...place, why: `a local slot is free, so its ${what} runs on this computer (${row} sends one to the cloud only while none is)` };
  const stay = !p.ok ? p.why : untrusted ? untrusted : !cloudRoom ? `the cloud is full too${count}` : null;
  if (stay) return { ...place, why: `${place.why}; not to the cloud (${row}): ${stay}` };
  return { where: 'cloud', why: `no local slot is free and a cloud session is${count}, and ${branch ? `\`${branch}\`` : 'its branch'} is pushed with nothing unpushed, so its ${what} runs in a new cloud session from it (${row})` };
}
// Pinned to this computer (queue.mjs set <KEY> location=local, or `local <KEY>`; the pass pins a cloud
// ticket whose session went idle on a WIP PR, pass.mjs cloudUnfinished): placement at start never
// sends it to the cloud. Its work goes on from its cloud PR's branch where it has one (fromCloudPr).
export const pinnedLocal = (t) => t?.location === 'local';
// A local worker's branch is checked out from origin, never cut afresh from the base: a cloud ticket's
// PR is read (cloudPrHere), or its cloud session opened one (cloud.pr_at) before it was moved local,
// whether or not the pin has been cleared since (location=auto).
export const fromCloudPr = (t) => cloudPrHere(t) || t?.cloud?.pr_at != null;
// A worker running on this computer. A cloud session (cloud-worker.mjs) runs away from it, so it holds
// no local slot and the maintenance window neither waits for one nor stops it, in any repo, a fix try
// sent to one included; a review try on a cloud ticket's PR runs here.
export const runningHere = (t) => t?.state === 'running' && !runsInCloud(t);
// Whether ticket `t` is recorded running, paused at a usage limit in a local session (a local worker
// on a cloud-origin PR included, as the pass reads it: runsInCloud).
export const pausedOnLimit = (t) => runningHere(t) && !!t.usage_paused && !!t.session_id;
// A worker whose log was written this recently is one the session registry has not caught up with, not a
// dead one: the pass leaves it running (advance.mjs), and desk-q counts it running too (desk-q-audit.mjs
// workerLive), so neither drops a live worker the registry does not list yet.
export const FRESH_LOG_MS = 120_000;
// Whether running ticket `t` is a local start that never came up (DS-1553): the pass writes state=running
// (recordRunning) before spawn-worker.sh starts the worker, and a spawn that failed between the two left
// a record no exit ever reconciles, holding a worker slot. It is one only where every sign of a worker is
// missing: no recorded pid, no worker output in its log (`wrote`, worker-cost.mjs workerWrote: false with
// no log), the registry read and not listing its session (`live` false), no process running its session
// (`procs` 0; null unread), the caller holding the pass lock (`locked`), so no pass is mid-spawn on it,
// and its running write (`running_at`) at least FRESH_LOG_MS old. A record from before running_at was
// written has none and counts as old: under the pass lock, no spawn of it is under way.
export function neverStarted(t, { wrote, live, procs, locked, now }) {
  if (!runningHere(t) || !t.session_id || t.pid != null || !locked) return false;
  if (wrote !== false || live !== false || procs !== 0) return false;
  const at = Date.parse(t.running_at ?? '');
  return Number.isNaN(at) || now - at >= FRESH_LOG_MS;
}
// A killed worker waiting to resume, and a session handed off to its next stage (both run here).
export const toResume = (r) => ['pending', 'usage', 'maintenance', 'reboot', 'budget', 'repair-pr'].includes(r.resume);
export const toHandoff = (r) => r.handoff === 'pending';
// Whether ticket `t`'s next session waits for its endpoint subscription's used-up credit, as its row records
// (credit-waits.mjs): its own pass still asks for the credit, and clears the row on the first pass that can
// start it, but it holds no slot, and none is kept for it.
export const waitsForCredit = (t, now = Date.now()) => t?.state === 'triaged' && creditAhead(t.usage_paused, now);
// Whether `paused` ({ type, resets_at }) is a used-up credit whose recorded reset is still ahead, or not known.
export const creditAhead = (paused, now = Date.now()) => creditKind(paused?.type) != null && (paused.resets_at == null || now < paused.resets_at * 1000);
// A used-up credit of limit type `type` as a queue row records it: its reset in epoch seconds, or null where
// none is known, or the one known has passed and the subscription still refuses a start.
export const creditMark = (type, resetsAt, now = Date.now()) => ({ type, resets_at: resetsAt != null && now < resetsAt * 1000 ? resetsAt : null });
// `paused` once its credit is back: the same limit, its reset now, so what waited for it counts as able to start.
export const creditBack = (paused, now = Date.now()) => (creditAhead(paused, now) ? { ...paused, resets_at: Math.floor(now / 1000) } : paused);
// Whether base fix record `bf`'s running try holds a worker slot: not one whose session exited at its used-up
// credit, which pass/batch-base.mjs marks with that credit and its reset, and which waits to resume.
export const baseFixHolds = (bf) => !!bf?.running && creditKind(bf.usage_paused?.type) == null;
export const baseFixWaits = (bf) => !!bf?.running && !baseFixHolds(bf);
// The tickets a `|`-separated queue field names.
export const keysOf = (s) => String(s ?? '').split('|').filter(Boolean);
// A ticket placed at the front of the queue that is a new start, as far as its own record says: the pass's
// atFront adds what only the pass knows (not running, its worker not finished, its last triage finished),
// and desk-q reads the rest. One a person placed (`--front`, or queue.mjs move or order --placed) above a
// pending handoff in the spawn order goes first for a file they both need at its budget, and the handoff
// waits with its briefing kept (#1667); below it, or unplaced, it does not, and the handoff keeps its
// place. That wait is no collision hold: the front ticket fills no place until it starts, and the spawn
// loop can still skip it (a busy worktree, no login), so the handoff's deadline keeps running and a front
// ticket that never starts escalates it.
export const placedFront = (t) => !!t?.placed && readyToStart(t) && !toHandoff(t) && !toResume(t) && !reviewOnlyTry(t);
// What spawn eligibility (pass/eligibility.mjs) reads off a ticket's own record before its collision
// check: triaged, with no open question and no blocker cycle to settle, and not an epic batch's deferred
// child the pass may move, which waits for its move to the standing batch (pass/parks.mjs decideDeferred
// says each try). One that started before (its worktree or PR kept, a resume or handoff due) carries on.
export const readyToStart = (t) => t?.state === 'triaged' && (t.open_questions ?? 0) === 0 && keysOf(t.cycle_link).length === 0
  && (!t.deferred || !!t.worktree || t.result?.pr != null || toResume(t) || toHandoff(t));
// Whether a ticket would start on a triage that did not finish (`unfinished(key)`, batch-state.mjs
// triageUnfinished), so on a record nobody verified. Read where a worker is about to start, whatever
// released the ticket. Work begun on a triage that finished carries on: a session resuming or handed on, or
// a try on the ticket's own open PR. One sent back to start over (queue.mjs requeue --fresh, requeued_fresh)
// is a new start, whatever PR it has open.
export const unverifiedStart = (t, unfinished) => !toResume(t) && !toHandoff(t) && (!onOpenPr(t) || !!t.requeued_fresh) && unfinished(t.key);
// A new start moved to the front of the spawn order: queue.mjs front, or a requeue, marks it `fronted`
// until it starts (queue-writer.mjs toFront), and nothing of its own record holds it. A person's placing
// alone (`move`, `order --placed`) does not mark it, as that can put a ticket anywhere in the order.
const frontedStart = (t) => !!t?.fronted && placedFront({ ...t, placed: true });
// A fronted start held for a free local slot at this many passes in a row (its `front_waits`) goes ahead
// of every pending resume and handoff from the next pass, which wait a pass with their worktrees kept:
// else resumes that take every freed slot in turn starve it.
// The sync try of the PR next to merge (spawn-order.mjs syncTryNext) is promised that slot with no wait.
export const FRONT_WAITS_FIRST = 2;
const syncStart = (t) => syncTryNext(t) && readyToStart(t) && !toHandoff(t) && !toResume(t);
export const frontFirst = (t) => syncStart(t) || (frontedStart(t) && (Number(t.front_waits) || 0) >= FRONT_WAITS_FIRST);
const heldAtFront = (t) => (syncStart(t) ? 'as the sync try of the PR next to merge' : `after ${t.front_waits} passes held at the front of the spawn order`);
// The spawn loop's bookkeeping for fronted starts promised the next free local slot (frontFirst), one per
// loop (issue-1975). A resume or handoff takes a slot past the person-use floor that caps a new ticket's
// (`localSlots` against the batch's `ticketSlots`); a fronted start takes one of those in its place, a
// swap: only where the floor alone would hold it, and only while a pending resume or handoff it has not
// already swapped with is still to read (`ahead`). A swap counts once that start took a local slot (not a
// cloud session), and the next pending resume or handoff the loop reads has its exemption spent: it is
// capped as a new ticket and waits a pass with its worktree kept, as the pass line promised. So every
// start past the floor is a distinct pending resume's or handoff's, and the floor never carries more than
// it does when every pending resume and handoff starts. Which of them the swap displaces is the first
// one read, whether or not it would have started: the loop cannot know that before it reads it.
// A resume or handoff that takes no local slot (`slotless`: in the pass, a fix try sent to its live cloud
// session, or one waiting on that session's archive) neither backs a swap nor spends one.
//   slots(t, ahead, {ticketSlots, localSlots, attempts}) -> the slots decideSpawn reads for t
//   priorityExempt(t)  whether a priority hold may hold t: never a resume, a handoff or a fronted start
//   verdict(t, v)      record the loop's verdict on t: a fronted start not started is passed over
//   gaveBack(key)      that ticket's start was held and its slot given back: a swap it made is undone
//   owes               whether settle waits on the last start to name a fronted one passed over
//   settle(running)    once the ticket last given a local start verdict is running (in `running`): the
//                      lines naming each fronted start passed over before it, and they are cleared; one
//                      that never ran (a preflight or its memory share refused) leaves them for the next
export function frontSlotLedger({ slotless = () => false } = {}) {
  let swaps = 0;
  let swapping = false;
  const swapped = new Set();
  const passed = new Map();
  let taker = null;
  const pendingAhead = (t, ahead) => ahead.filter((x) => x.key !== t.key && (toResume(x) || toHandoff(x)) && !slotless(x)).length;
  return {
    slots(t, ahead, { ticketSlots, localSlots, attempts }) {
      swapping = false;
      if (toResume(t) || toHandoff(t)) {
        if (swaps === 0 || slotless(t)) return ticketSlots;
        swaps -= 1;
        return localSlots;
      }
      if (frontFirst(t) && attempts >= localSlots && attempts < ticketSlots && pendingAhead(t, ahead) > swaps) {
        swapping = true;
        return ticketSlots;
      }
      return localSlots;
    },
    priorityExempt: (t) => toResume(t) || toHandoff(t) || frontFirst(t),
    verdict(t, v) {
      const local = v?.type === 'start' && v.how !== 'cloud' && v.how !== 'send';
      if (local && swapping) { swapped.add(t.key); swaps += 1; }
      swapping = false;
      if (frontFirst(t) && v?.type !== 'start') passed.set(t.key, { t, why: frontHeldWhy(v) });
      if (local) taker = t.key;
    },
    gaveBack(key) {
      if (swapped.delete(key)) swaps -= 1;
    },
    // Whether settle has a line to say once the last start given a local verdict runs or fails to.
    get owes() { return taker != null && passed.size > 0; },
    settle(running) {
      if (taker == null || !running.has(taker)) { taker = null; return []; }
      const lines = [...passed.values()].filter((p) => p.t.key !== taker).map((p) => passedOverLine(p.t, taker, p.why));
      passed.clear();
      taker = null;
      return lines;
    },
  };
}
// The line a pass says when a fronted start promised the next free local slot (frontFirst) is passed
// over and `taker` takes a local slot after it: `why` what held it (pass/spawn-loop.mjs skip's `why`).
export const passedOverLine = (t, taker, why) =>
  `${t.key}: passed over for a free local slot ${heldAtFront(t)} (${why ?? 'the spawn loop did not say why'}); ${taker} took it`;
// What held a ticket the spawn loop gave a verdict other than `start` (pass/spawn-loop.mjs decideSpawn).
// Given `spawnHeld`, a hold on every spawn that stood (pass/eligibility.mjs's words), a slot the ticket
// found full was that hold's doing, so the hold is named, with its own end where it gives one, not
// "waits for a local slot" (pass.mjs REPAIR_HELD, a red base's repair).
export const frontHeldWhy = (v, spawnHeld = null) => (v?.type === 'skip' ? (v.full && spawnHeld ? spawnHeld : v.why)
  : v?.type === 'park' ? 'it was parked' : v?.type === 'park-ask' ? 'it was parked with a question'
  : v?.type === 'hand-away' ? 'it was handed to the repo its code is in'
  : v?.type === 'record-done' ? 'it was recorded done, shipped outside its worker' : null);
// What a pass writes of a fronted start's waits, once its spawn loop is done: `started` its worker runs,
// `tried` the loop picked it to start, `slotHeld` it was held for a free local slot, `everyHeld` a hold
// on every spawn held the pass. A start, or a ticket running or finished, clears the mark and the count;
// a slot hold adds one; a start the loop tried and could not make (a preflight refused, its memory share
// refused) and a pass that held every spawn leave it; any other pass starts the count again, as does a
// park or a question. -> { sets, waits } where `waits` is the new count of a slot hold, else null.
export function frontWaitsAfter(t, { started = false, tried = false, slotHeld = false, everyHeld = false } = {}) {
  if (!t?.fronted && t?.front_waits == null) return { sets: [], waits: null };
  if (started || t.state === 'running' || FINISHED.includes(t.state)) return { sets: ['fronted=null', 'front_waits=null'], waits: null };
  const again = t.front_waits != null ? ['front_waits=null'] : [];
  if (!frontedStart(t)) return { sets: again, waits: null };
  if (tried) return { sets: [], waits: null };
  if (slotHeld) {
    const waits = (Number(t.front_waits) || 0) + 1;
    return { sets: [`front_waits=${waits}`], waits };
  }
  return { sets: everyHeld ? [] : again, waits: null };
}
// The writes and report lines a pass makes of its fronted starts once its spawn loop is done, over the
// queue's `tickets` as the loop began: `spawnable` its candidates in order, `slotStopAt` where in them it
// stopped for want of a local slot (null for none), `slotsHeld` whether that stop held them for slots
// (every slot it took became a running worker), `everyHeld` a hold on every spawn, `running` the keys
// running once it is done, `tried` those it picked to start, `holders` what fills the slots, as said.
//   -> { writes: [{ key, sets }], lines }: one line for each fronted start held for a slot, with its count,
//      and one for each that went ahead of pending resumes and handoffs and started, naming them.
export function frontWaitsPass(tickets, { spawnable = [], slotStopAt = null, slotsHeld = false, everyHeld = false, running = new Set(), tried = new Set(), holders = '' }) {
  const held = new Set(slotsHeld && !everyHeld && slotStopAt != null ? spawnable.slice(slotStopAt).map((t) => t.key) : []);
  const behind = spawnable.filter((t) => (toResume(t) || toHandoff(t)) && !running.has(t.key)).map((t) => t.key);
  const ahead = behind.length ? `the pending resume or handoff of ${behind.join(', ')}` : 'any pending resume or handoff';
  const writes = [];
  const lines = [];
  for (const t of Object.values(tickets)) {
    const started = running.has(t.key) && t.state !== 'running';
    const { sets, waits } = frontWaitsAfter(t, { started, tried: tried.has(t.key), slotHeld: held.has(t.key), everyHeld });
    if (sets.length) writes.push({ key: t.key, sets });
    if (started && frontFirst(t) && behind.length) {
      lines.push(`${t.key}: took a free local slot ahead of ${ahead} ${heldAtFront(t)}; they wait a pass with their worktrees kept`);
    }
    if (waits == null) continue;
    const goes = `it takes the next free local slot ahead of ${ahead}`;
    lines.push(`${t.key}: at the front of the spawn order, held for a free local slot ${waits} pass${waits === 1 ? '' : 'es'} in a row (${holders} hold the slots); ${frontFirst({ ...t, front_waits: waits }) ? goes : `from ${FRONT_WAITS_FIRST} in a row ${goes}`}`);
  }
  return { writes, lines };
}
// A ticket that can run in a cloud session: its triage record needs nothing this computer has (admission
// writes cloud_ok; a ticket admitted before that carries location=cloud), no PR of its is read yet, and
// it has not started on this computer (its work is then in a local worktree, and stays there). Where it
// runs is decided when it starts (placeAtStart), not at admission. One pinned to this computer
// (pinnedLocal) is not, whatever triage's `runs:` said, until `location=auto` clears the pin. Nor is one
// carrying an effort arm's value (effortDrawn), its baseline included: a cloud session takes no effort.
export const cloudAble = (t) => (t?.cloud_ok === true || t?.location === 'cloud') && !cloudPrHere(t)
  && !pinnedLocal(t) && t.cloud?.pr_at == null && t.result?.pr == null && t.start_place?.where !== 'local' && !effortDrawn(t);
// ---- trust pins ----
// The reason a pin to this computer carries when it was made only because `login` (the one cloud
// sessions start on) had not trusted this checkout: queue.mjs local <KEY> --reason login-trust:<name>.
export const trustPinReason = (login) => (login?.name ? `login-trust:${login.name}` : null);
// Not started: waiting or parked, with no session, no cloud record and no start placement (a requeued
// ticket that ran before keeps its start_place, so it stays where it is).
export const unstartedForPin = (t) => ['queued', 'triaged', 'parked'].includes(t?.state) && !t.session_id && !t.cloud && !t.start_place;
// A pin the pass clears once `reason`'s login trusts the checkout.
export const trustPinned = (t, reason) => !!reason && t?.pinned === reason && t.location === 'local' && unstartedForPin(t);
// The guard on that clear (`set <KEY> location=auto pinned=null`), which queue-writer.mjs checks on
// the ticket before the clear and again, with it applied, under the lock: before, the trust pin;
// after, still unstarted with exactly the clear's own values (pinned null, no location). Another
// writer's pin since keeps its own value through the merge (queue-store.mjs mergeFields), and fails
// it: a pin with no reason leaves pinned absent, not null; another reason or location differs.
export const trustPinClearHolds = (reason) => (t) => trustPinned(t, reason)
  || (unstartedForPin(t) && t.pinned === null && t.location == null);

// A ticket the spawn loop may start in a cloud session, taking one of §3b "Cloud sessions at once" and
// no local slot: a resume or handoff of one runs here.
export const startsInCloud = (t) => cloudAble(t) && !toResume(t) && !toHandoff(t);

// Where a ticket starts, decided as its turn in the spawn loop comes: -> { where, why }, where 'cloud',
// 'local' or null (it waits; `full` then says which kind it waits for).
//   able        it may start in the cloud (startsInCloud)
//   cloudRoom   a cloud session is free this pass; cloudRunning / cloudLimit the count it says, of the
//               cloud cap adjusted from data where cloudAdjusted, else of §3b "Cloud sessions at once"
//   localRoom   a local slot is free this pass
//   localSpare  a local slot stayed free for the whole of the last pass (the batch's local_free_at)
//   reserve     local-only tickets still to come in this pass's order: the local slots they would take
//   free        local slots still free this pass (slots - attempts)
//   personUse   the person is using this computer (person-use.mjs)
//   untrusted   why a ticket that could start in the cloud may not this pass (`able` is then false), or null
// Cloud first: a cloud-able ticket goes to the cloud while its cap has room. Local slots go first to
// local-only tickets: a cloud-able one takes one only with the cloud full, a local slot free for the
// whole last pass, one free now beyond those the local-only tickets still to come want, and the person
// not using the computer.
// The cloud count a placement line says, ` (N of M running, <whose cap>)`, or '' with no limit read.
export const cloudCount = ({ cloudRunning, cloudLimit = null, cloudAdjusted = false }) =>
  (cloudLimit != null ? ` (${cloudRunning} of ${cloudLimit} running, ${cloudAdjusted ? 'the cloud cap, adjusted from data' : '§3b "Cloud sessions at once"'})` : '');
export function placeAtStart({ able, untrusted = null, cloudRoom, localRoom, localSpare = false, reserve = 0, free = 0, personUse = false, cloudRunning = null, cloudLimit = null, cloudAdjusted = false }) {
  if (!able) return localRoom ? { where: 'local', why: untrusted ? `${untrusted}, so it runs on this computer` : 'it must run on this computer' } : { where: null, why: 'waits for a local slot', full: 'local' };
  const count = cloudCount({ cloudRunning, cloudLimit, cloudAdjusted });
  if (cloudRoom) return { where: 'cloud', why: `cloud first: a cloud session is free${count}` };
  if (personUse) return { where: null, why: `you're using this computer, so it goes only to the cloud, which is full${count}`, full: 'cloud' };
  if (localRoom && localSpare && free > reserve) return { where: 'local', why: `the cloud is full${count}, and a local slot stayed free all last pass` };
  return { where: null, why: `waits for a cloud session${count}; local slots go first to tickets that must run here`, full: 'cloud' };
}
// The slot a fresh ticket's priority hold weighs (spawn-order.mjs priorityHold), as placeAtStart places
// it now: -> { where, free, pending }, or null where it starts nowhere this pass (decideSpawn says so, and
// priority holds nothing that would not start anyway). `ahead` the tickets the spawn loop has still to
// read; `local` and `cloud` the local slots and cloud sessions still free; `localSpare` and `personUse`
// as placeAtStart's. `pending` the fresh tickets ahead that may want that slot: for a cloud start the
// cloud-able ones, for a local start any, as a cloud-able one may fall back to it. One counted that then
// goes elsewhere costs only a deferral (spawn-order.mjs deferringOrder). `able` and `slotless` are the
// pass's own reads, as decideSpawn's: `able` a ticket placed as cloud-able (startsInCloud, and in the pass
// a fix try whose cloud session is gone), `slotless` one that takes no slot of either kind (in the pass a
// fix try sent to its live session, or one waiting on that session's archive), so neither the reserve nor
// `pending` counts it, and a slotless `t` weighs no slot.
export function priorityPool(t, ahead, { local, cloud, localSpare = false, personUse = false, able = startsInCloud, slotless = () => false }) {
  if (slotless(t)) return null;
  const place = placeAtStart({ able: able(t), cloudRoom: cloud > 0, localRoom: local > 0, localSpare,
    reserve: ahead.filter((x) => !able(x) && !slotless(x)).length, free: local, personUse });
  if (place.where == null) return null;
  const toCloud = place.where === 'cloud';
  const pending = ahead.filter((x) => x.key !== t.key && !toResume(x) && !toHandoff(x) && !slotless(x) && (!toCloud || able(x)));
  return { where: place.where, free: toCloud ? cloud : local, pending: new Set(pending.map((x) => x.key)) };
}
// Whether a higher ticket `t` held anyway may start soon, so it holds a lower one for a shared file
// (spawn-order.mjs priorityHold `soon`): eligible to spawn (readyToStart, and `collides(t)`, the pass's
// collision with a running ticket, false), with no unmerged blocker, and not waiting for its
// subscription's credit. A park is not triaged.
export const startsSoon = (t, collides) => readyToStart(t) && !waitsForCredit(t) && !blockersOf(t).length && !collides(t);
// Whether a handed-off ticket could start this pass, so its files' places stay filled against new
// tickets (pass.mjs budgetHolds): ready by its own record, no unmerged blocker, and its batch not held
// on a usage limit (`usageHeld`). One that cannot start fills none until it can.
export const handoffCanStart = (t, usageHeld) => toHandoff(t) && readyToStart(t) && !blockersOf(t).length && !usageHeld;
// The pairs that put back what a start's recordRunning wrote (`running`, plus the state and clocks it adds,
// pass.mjs), from ticket `t` as it was read, when an environment outage, its route's hold or a changed coding
// default keeps the start from being the ticket's failure. No stored location is location=auto (queue-writer.mjs
// locationOf takes no null), and a pin's reason, which a location write drops, goes back with it.
export function runningBack(t, running) {
  const keys = ['state', ...running.map((p) => p.slice(0, p.indexOf('='))), 'progress_at', 'progress_sha', 'output_at', 'running_at'];
  const was = (k) => k.split('.').reduce((v, part) => v?.[part], t);
  return [...keys.map((k) => (k === 'location' ? `location=${t.location ?? 'auto'}`
    : `${k}=${was(k) == null ? 'null' : typeof was(k) === 'object' ? JSON.stringify(was(k)) : String(was(k))}`)),
  ...(t.pinned != null ? [`pinned=${t.pinned}`] : [])];
}
// The `failed=` field pass.mjs markFailed sets on a failed ticket: why, when, and the error subtype its
// session ended with where there is one, which the ticket ledger's failed event records.
export const failedField = (why, { subtype = null, at = new Date().toISOString() } = {}) =>
  `failed=${JSON.stringify({ why: cutText(String(why).replace(/\s+/g, ' ').trim(), 600), at, ...(subtype ? { subtype } : {}) })}`;
