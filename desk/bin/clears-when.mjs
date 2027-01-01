// What clears a park, as a script can read it: the park's `clears_when`, recorded when the ticket
// parks (a worker's `AUTOPILOT_PARK_CLEARS_WHEN:` line, or `queue.mjs clears-when`). Each pass checks
// it for every parked ticket, and a park whose condition holds is settled without a model or a person.
//
// The forms, one per park:
//   pr <n> merged          the PR merged
//   pr <n> ready           the PR is out of draft (open and not a draft, or merged)
//   ticket <KEY> done      the Jira ticket is in a done status category
//   variable <NAME> set    the repo has an Actions variable of that name
//   run <id> completed     the GitHub Actions run finished, whatever its conclusion
//   git push origin <branch> succeeds
//                          the push GitHub refused with a 5xx goes through; the check is the push
//                          itself, and `--force-with-lease=<branch>:<sha>` may come before `origin`.
//                          A lease with no SHA is not read: a pass pushes long after the worker did,
//                          so it must name what it may overwrite
//   base contains <branch> origin's batch base has every commit on origin's <branch> (with no batch
//                          base, the default branch has): "base contains main" is a park waiting for
//                          main to be merged into the base. The pass syncs a base behind the default
//                          branch first, and checks this after that sync, in the same pass
//   pr <n> reviewed by <login> at head
//                          that account has a review on the commit that is the PR's head now; one
//                          only on an older commit does not count
//   file <path> exists     the file is there: an absolute path, one relative to the ticket's worktree,
//                          or one under the state directory written $DESK_STATE/<path>. `<path> exists`
//                          with no `file` reads the same where the path cannot be anything else: an
//                          absolute or $DESK_STATE path, or one whose last part has an extension. A host
//                          action's result file is refused (hostResultOf): only its run writes it
//   ticket <KEY> in <repo> batch
//                          the ticket is in the queue of a batch of that repo on this computer (its
//                          name or owner/name), other than this one, whose orchestrator has a live beat
//   check "<name>" on pr <n> passes
//                          the latest run of that check on the PR's head commit succeeded; several names,
//                          each quoted, joined by commas or "and" (`checks "a" and "b" on pr 9 pass`)
//   commit <sha> on <branch>
//                          origin's <branch> holds that commit ("is an ancestor of origin/<branch>" too).
//                          Once a branch other than the default branch or a batch base has moved to a
//                          head the commit does not build on, it can never land there by a plain push,
//                          and the park is the person's (commitOnBranch)
//   gh pr view <n> [--repo <owner/name>] … reports MERGED
//                          the command a worker would run, read as pr <n> merged (in that repo)
//   after <ISO time>       that time has passed: a timer, for a usage reset. The time names its zone
//                          (`Z` or an offset); one harvest records is at most AFTER_CAP_MS away (capAfter)
//   row <key> yes          the repo's config §3 row reads `yes`, read from the config again each pass:
//                          what needs-you's done on a gap item arms (config-gaps.mjs)
//   lock <class> free      the ticket's resumable lock request for that class's pool (test, tsc, lint
//                          or light) is offered a slot, or no longer waits: what with-lock.sh tells a
//                          worker to park on under lock-exit-resume (pass/lock-requests.mjs lockFree)
//   none                   nothing a script can read; the park waits for a person
// Stored on the park as {kind, pr | ticket | name | run | branch | login | path | repo | at}: kind is
// pr-merged (with repo: <owner/name> for another repo's PR), pr-ready, ticket-done, variable-set,
// run-completed, push-ok (with lease: <sha> for a lease push), base-contains, pr-reviewed {pr, login},
// file-exists {path, root: abs | worktree | state, person?}, ticket-queued {ticket, repo}, checks-pass
// {pr, checks}, commit-on {sha, branch}, after {at: an ISO time in UTC}, row-granted {row}, lock {pool: the class} or none. A file-exists is read against its park's question as it
// is recorded (withQuestion): it looks where the question says, and is person where the question asks
// the person to make the file, so that park is still put to them (personClears) while a pass checks it.
// A worker's line that reads as none of them is stored as unreadable {text, why, at}: the decider
// restates it once (decider.mjs; in a batch a session runs, that session), and it waits for a person
// only once the decider has seen it, or once RESTATE_MS has passed with no restate.
// The pass records one more itself, live-read {reads, head}, for a park waiting on §4 Live reads it
// runs (live-read.mjs), and settles it in its own section; host-action {handler, params, head} likewise
// for a §4 Host actions request (host-actions.mjs). And links-made {links, pr}, for a ticket that
// ended on DONE parked on issue links the pass did not make (pass.mjs parkLinks): it holds once each
// {key, type, other} is on Jira, and the ticket goes back to done on PR `pr`. Only the person's step
// makes that one hold, so its park is still put to them (personClears), not left to wait unseen.

import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import { cutText } from './cut-text.mjs';
import { isMain } from './is-main.mjs';
import { isRealDay } from './machine.mjs';

// A check's name, quoted: names hold spaces.
const QUOTED = '(?:"[^"]+"|\'[^\']+\'|`[^`]+`)';
// A time with its zone, so every pass reads the same instant.
export const ISO_TIME = '\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d+)?)?(?:Z|[+-]\\d\\d:\\d\\d)';
// ms, or NaN for a date no calendar has: Date.parse rolls 2026-02-30 over into March.
const realTime = (iso) => (isRealDay(iso.slice(0, 10)) ? Date.parse(iso.toUpperCase()) : NaN);
// A park on the test lock's slot (`lock <class> free`): pass/lock-requests.mjs keeps the ticket's request
// in the queue while it is parked on this kind, and queue.mjs requeue counts it as no round.
export const LOCK_KIND = 'lock';
export function afterCond(raw) {
  const ms = realTime(raw);
  return Number.isNaN(ms) ? { why: `"${raw}" is not a real time` } : { kind: 'after', at: new Date(ms).toISOString() };
}
const FORMS = [
  [/^pr\s+#?(\d+)\s+merged$/i, (m) => ({ kind: 'pr-merged', pr: Number(m[1]) })],
  [/^pr\s+#?(\d+)\s+(?:ready|out of draft)$/i, (m) => ({ kind: 'pr-ready', pr: Number(m[1]) })],
  [/^ticket\s+([A-Za-z][A-Za-z0-9_]*-\d+)\s+done$/i, (m) => ({ kind: 'ticket-done', ticket: m[1].toUpperCase() })],
  [/^(?:repo\s+)?variable\s+([A-Za-z_][A-Za-z0-9_]*)\s+set$/i, (m) => ({ kind: 'variable-set', name: m[1] })],
  [/^run\s+#?(\d+)\s+completed$/i, (m) => ({ kind: 'run-completed', run: Number(m[1]) })],
  [/^git\s+push\s+(?:(?:-u|--set-upstream)\s+)?origin\s+([\w./-]+)\s+succeeds$/i, (m) => ({ kind: 'push-ok', branch: m[1] })],
  [/^git\s+push\s+--force-with-lease=([\w./-]+):([0-9a-f]{40})\s+origin\s+\1\s+succeeds$/, (m) => ({ kind: 'push-ok', branch: m[1], lease: m[2] })],
  [/^(?:the\s+)?(?:batch\s+)?base\s+contains\s+(?:origin\/)?([\w.-]+(?:\/[\w.-]+)*)$/i, (m) => ({ kind: 'base-contains', branch: m[1] })],
  [/^pr\s+#?(\d+)\s+reviewed\s+by\s+@?([A-Za-z0-9][\w-]*(?:\[bot\])?)\s+at\s+(?:its\s+|the\s+)?head$/i, (m) => ({ kind: 'pr-reviewed', pr: Number(m[1]), login: m[2] })],
  [/^file\s+(.+?)\s+exists$/i, (m) => fileCond(m[1])],
  // A bare path: only one that reads as a file, so a branch or a ticket that "exists" is not taken as one.
  [/^(\/\S+|\$(?:DESK_STATE|\{DESK_STATE\})\/\S+|\S*[^\s/]\.[A-Za-z0-9]+)\s+exists$/, (m) => fileCond(m[1])],
  [/^(?:ticket\s+)?([A-Za-z][A-Za-z0-9_]*-\d+)\s+(?:is\s+)?(?:queued\s+)?in\s+(?:an?\s+|the\s+)?([\w.-]+(?:\/[\w.-]+)?)\s+batch$/i,
    (m) => ({ kind: 'ticket-queued', ticket: m[1].toUpperCase(), repo: m[2] })],
  [new RegExp(`^checks?\\s+(${QUOTED}(?:\\s*(?:,\\s*and|,|and)\\s*${QUOTED})*)\\s+(?:on|of)\\s+pr\\s+#?(\\d+)\\s+(?:pass(?:es|ed)?|succeed(?:s|ed)?|(?:is|are)\\s+green)(?:\\s+at\\s+(?:its\\s+|the\\s+)?head)?$`, 'i'),
    (m) => ({ kind: 'checks-pass', pr: Number(m[2]), checks: [...m[1].matchAll(new RegExp(QUOTED, 'g'))].map((x) => x[0].slice(1, -1).trim()) })],
  [/^commit\s+([0-9a-f]{7,40})\s+(?:is\s+)?(?:on|in|an\s+ancestor\s+of|reachable\s+from)\s+(?:origin\/)?([\w.-]+(?:\/[\w.-]+)*)$/i,
    (m) => ({ kind: 'commit-on', sha: m[1].toLowerCase(), branch: m[2] })],
  [/^gh\s+pr\s+view\s+#?(\d+)((?:\s+\S+)*?)\s+(?:reports|returns|prints|shows|says|is|==?)\s+["'`]?merged["'`]?\.?$/i, (m, here) => {
    // gh takes [HOST/]OWNER/REPO: the repo is the last two parts.
    const repo = /(?:^|\s)(?:--repo|-R)[=\s]+["']?(?:[\w.-]+\/)?([\w.-]+\/[\w.-]+)(?=["']?(?:\s|$))/.exec(m[2])?.[1];
    return { kind: 'pr-merged', pr: Number(m[1]), ...(repo && repo.toLowerCase() !== String(here ?? '').toLowerCase() ? { repo } : {}) };
  }],
  [new RegExp(`^after\\s+(${ISO_TIME})$`, 'i'), (m) => afterCond(m[1])],
  [/^(?:config\s+)?(?:§3\s+)?row\s+`?([a-z][a-z0-9-]*)`?\s+(?:is\s+|reads\s+)?`?yes`?$/i, (m) => ({ kind: 'row-granted', row: m[1].toLowerCase() })],
  [/^(?:the\s+)?(test|tsc|lint|light)\s+lock\s+(?:slot\s+)?(?:is\s+)?free$|^lock\s+(test|tsc|lint|light)\s+(?:is\s+)?free$/i, (m) => ({ kind: LOCK_KIND, pool: (m[1] ?? m[2]).toLowerCase() })],
  [/^none$/i, () => ({ kind: 'none' })],
];
// Each form a pass reads, beside a line written in it: the one list of them. The table of forms in
// desk-autopilot's ask-or-take.md gives them, which tests/test_clears_when.sh keeps in step.
export const CLEARS_WHEN_EXAMPLES = [
  ['pr <n> merged', 'pr 812 merged'], ['pr <n> ready', 'pr 812 ready'], ['ticket <KEY> done', 'ticket ABC-41 done'],
  ['variable <NAME> set', 'variable DEPLOY_TOKEN set'], ['run <id> completed', 'run 18842117 completed'],
  ['git push origin <branch> succeeds', 'git push origin fix/ABC-42-totals succeeds'], ['base contains <branch>', 'base contains main'],
  ['pr <n> reviewed by <login> at head', 'pr 812 reviewed by octocat at head'], ['file <path> exists', 'file docs/exports/ABC-42.csv exists'],
  ['ticket <KEY> in <repo> batch', 'ticket ABC-43 in acme/web batch'], ['check "<name>" on pr <n> passes', 'check "e2e" on pr 812 passes'],
  ['commit <sha> on <branch>', 'commit 4f2a9c1 on main'], ['gh pr view <n> [--repo <owner/name>] reports MERGED', 'gh pr view 812 --repo acme/web reports MERGED'],
  ['after <ISO time>', 'after 2026-12-01T10:00:00Z'], ['lock <class> free', 'lock test free'], ['none', 'none'],
];
const FORM_LIST = CLEARS_WHEN_EXAMPLES.map(([f]) => f).filter((f) => f !== 'none');
export const CLEARS_WHEN_FORMS = `${FORM_LIST.join(', ')}, or none`;
// One form a line, for a worker checking its line before it ends (queue.mjs clears-when --check).
export const CLEARS_WHEN_FORM_LINES = [...FORM_LIST, 'none'];

// A line no form reads, kept for the decider to restate (decider.mjs): a pass neither checks it nor
// asks the person until the decider has seen it.
export const UNREADABLE = 'unreadable';
export const restating = (c) => c?.kind === UNREADABLE;
// How long a pass leaves one for a restate before recording it none, so it reaches the person: several
// of the supervisor's deciders (decider.mjs DECIDER_TIMEOUT_MS), or of a session's passes.
export const RESTATE_MS = 60 * 60 * 1000;
export const restateLapsed = (c, now = Date.now()) => restating(c) && !(Date.parse(c.at ?? '') > now - RESTATE_MS);
// Whether `c` is a condition a pass checks: neither none nor one still to be restated.
export const recorded = (c) => !!c?.kind && c.kind !== 'none' && c.kind !== UNREADABLE;

// The furthest off an after condition harvest records: a later time is recorded this far from `now`
// (ms), so a reset misread as days away is tried again within a day rather than left unseen.
const AFTER_CAP_MS = 24 * 60 * 60 * 1000;
export const capAfter = (c, now) => (c?.kind === 'after' && Date.parse(c.at) - now > AFTER_CAP_MS
  ? { ...c, at: new Date(now + AFTER_CAP_MS).toISOString() } : c);

// A park that only waits out something that finishes by itself, read from its question when the worker
// recorded no condition: a usage or rate limit's reset time, still ahead, is after that time, and a CI
// run waited on is that run completed. A reset reads as ISO with its zone, or as usage-limit.mjs
// resetText prints it ("2026-12-01 10:00 UTC"). null for any other park, or one that asks the person
// for a step or a choice: asksStep, ASKS_CHOICE, a later step named for someone (then Ben needs to run …, then run …), or an
// approval (the person's to give, whatever finishes first). A GitHub rate limit a gh command hit, with
// no reset named, takes the one `ghReset` reads (health.mjs ghLimitResetNow: gh api rate_limit, an ISO
// time or null). Only a limit hit, in any wording ("exceeded", "hit", "blocked updating PR #9",
// "stopped by GitHub's API rate limit"): a question that merely names GitHub's rate limit is the
// person's. Where gh gives no reset still ahead, or a GitHub call failed with a server error (HTTP 500,
// 502, 503 or 504), it waits `backoffMs` from now (pass.mjs steps it along health.mjs serverDelay).
const LIMIT_WORDS = /\b(?:usage|rate)[- ]limits?\b|\bquota\b|\bout of (?:usage|credits)\b/i;
const GH_WORD = String.raw`\b(?:gh|GitHub|GraphQL)\b`;
const GH_LIMIT_NAME = String.raw`\b(?:(?:API|GraphQL|secondary|core|REST)\s+)?rate[- ]limits?\b`;
const STOPPED = String.raw`(?:block(?:ed|s|ing)?|stop(?:ped|s|ping)?|prevent(?:ed|s|ing)?|cut\s+(?:\w+\s+)?off|refus(?:ed|es|ing)|reject(?:ed|s|ing)|denied|halt(?:ed|s)?|interrupt(?:ed|s)?|exhausted|reached|ran out|kicked in)\b`;
const GH_RATE = new RegExp(String.raw`\bAPI rate limit (?:already )?exceeded for (?:user|installation)\b|${GH_WORD}[^.;\n?]{0,60}?(?:\brate[- ]limited\b|\brate[- ]limits? (?:(?:is|was|has been|got) )?(?:already )?(?:exceeded|hit|used up)\b|\b(?:hit|exceeded|used up) (?:the |its |a |our )?(?:API |GraphQL |secondary )?rate[- ]limits?\b|${GH_LIMIT_NAME}[^.;\n?]{0,40}?\b${STOPPED})|\b${STOPPED}[^.;\n?]{0,30}?\b(?:by|on)\b[^.;\n?]{0,30}?${GH_WORD}[^.;\n?]{0,30}?${GH_LIMIT_NAME}`, 'i');
// A host that answered with a server error (`HTTP 502`, `503 Service Unavailable`, `status 500`);
// health.mjs reads a failed check's output with it too.
export const SERVER_ERROR = /\bHTTP(?:\/[\d.]+)?:? 5\d\d\b|\b5\d\d (?:Bad Gateway|Service Unavailable|Gateway Time-?out|Internal Server Error)\b|\bstatus(?: code)?:? 5\d\d\b/i;
// A GitHub call that failed with a server error: GitHub (gh and its command, GraphQL, api.github.com)
// is what answered it, straight before the error ("GitHub returned HTTP 502", "gh pr create failed:
// 503 Service Unavailable", "gh pr ready failed (HTTP 500)", "a GitHub server error") or named after it
// ("HTTP 503 from GitHub"). Only
// 500, 502, 503 and 504. Not GitHub Actions, and not a sentence that only mentions GitHub beside
// another host's error ("GitHub PR is ready, but Jira returned HTTP 503", "gh run view shows HTTP 503
// from staging").
const GH_HOST = String.raw`(?:\bgh(?:\s+(?!(?:but|and|while|shows?|says?)\b)[a-z][\w-]*){0,2}(?:\s+#?\d+)?|\bGitHub(?!\s+Actions)(?:['’]s)?(?:\s+(?:REST|GraphQL))?(?:\s+API)?|\bGraphQL(?:\s+API)?|\bapi\.github\.com)`;
const GH_ANSWERED = String.raw`\s+(?:again\s+)?(?:returned|answered|gave|sent|responded(?:\s+with)?|failed(?:\s+with)?|errored(?:\s+with)?|threw)`;
const GH_5XX = new RegExp(String.raw`${GH_HOST}(?:${GH_ANSWERED})?\s*:?\s*[([]?\s*(?:(?:an?|with)\s+)?(?:${SERVER_ERROR.source}|(?:internal\s+)?server\s+error\b)|${GH_HOST}${GH_ANSWERED}\s+[([]?(?:an?\s+)?50[0234]\b|(?:${SERVER_ERROR.source})\s+from\s+(?:the\s+)?(?:GitHub(?!\s+Actions)|gh|GraphQL|(?:https?://)?api\.github\.com)\b`, 'i');
const ghServerError = (q) => {
  const m = GH_5XX.exec(q);
  return !!m && (!/\b5\d\d\b/.test(m[0]) || /\b50[0234]\b/.test(m[0]));
};
// Whether a park's question names a GitHub rate limit hit or a GitHub server error: the waits pass.mjs
// bounds along the backoff ladder.
export const githubWait = (question) => GH_RATE.test(String(question ?? '')) || ghServerError(String(question ?? ''));
const RESET_AT = new RegExp(`\\b(?:resets?|lifts?)\\b[^.;\\n]{0,40}?(?:(${ISO_TIME})|(\\d{4}-\\d\\d-\\d\\d)[ T](\\d\\d:\\d\\d(?::\\d\\d)?)\\s*UTC\\b)`, 'i');
const CI_RUN = /\b(?:wait(?:s|ing)?\s+(?:on|for)|until)\s+(?:the\s+)?(?:(?:CI|GitHub Actions|Actions|workflow|e2e|evidence)\s+)?run\s+#?(\d+)\b/i;
// A question that waits on someone's approval or sign-off ("until he approves", "waiting on Ben's
// sign-off", "awaiting approval", "waiting on Ben approving it", "until it is approved"), not one that only mentions it ("PR #9 is
// approved", "waiting on PR #9, which is approved", "waiting on the approved PR to merge", "no approval
// needed"): the words between stop at a comma, and approved or signed off counts only as what is waited
// for ("until it is approved", "until Ben has signed off", "once signed off", "waiting for PR #9 to be
// approved", "needs to be approved", "until it's approved", "until Ben signs it off"), never as an adjective.
const WORDS_TO = String.raw`(?:(?!(?:no|not|without)\b)[^\s.,;:!?]+\s+){0,4}?`;
// Between sign and off: a hyphen, a space, or a short object ("sign it off", "signed the script off"),
// never another phrase ("sign up and kick off").
const SEP = String.raw`(?:[- ]|\s+(?:(?!(?:up|in|out|and|or|then|to)\b)[^\s.,;:!?]+\s+){1,4}?)`;
const SIGN_OFF = String.raw`(?:approv(?:al|e|es|ing)|sign(?:s|ing)?${SEP}?off|sign-?off)\b`;
// The participle, after another it is joined to ("reviewed and approved").
const SIGNED_OFF = String.raw`(?:[^\s.,;:!?]+\s+(?:and|&)\s+)?(?:approved|signed${SEP}?off)\b`;
// A be or have: its own word, or contracted onto a pronoun ("it's", "they've"), never onto a noun,
// where 's is as often a possessive ("until Ben's approved PR merges").
const BE = String.raw`(?:(?:is|are|was|were|be|been|gets?|got)\s+|(?:has|have|had)\s+(?:been\s+)?|(?:it|he|she|they|we|you|i)['’](?:s|re|ve|d)\s+(?:been\s+)?)`;
const TO_BE = String.raw`(?:to\s+(?:be|get)\s+|being\s+)`;
// The subject before that be: no relative clause ("until the PR that was approved merges").
const SUBJECT = String.raw`(?:(?!(?:no|not|without|that|which|who)\b)[^\s.,;:!?]+\s+){0,4}?`;
// Straight after until or once, the subject may be that or this ("until that's approved"), and a bare
// participle must end its clause ("once approved, it merges", "until approved by Ben"), or it is an
// adjective ("until approved PR #9 merges").
const THAT_BE = String.raw`(?:that|this)(?:['’]s|\s+(?:is|was|has))\s+(?:been\s+)?`;
// Another participle joined after it is part of the clause ("once approved and merged, it ships"), and
// the clause must end after it ("once approved and tested builds ship" describes the builds).
const CLAUSE_END = String.raw`(?:\s+(?:and|or)\s+[^\s.,;:!?]+)?(?=\s*(?:$|[.,;:!?)]|(?:by|then|before|so|it|they)\b))`;
// Pending and blocked on wait too ("pending the owner's sign-off", as desk-config's product-calls row
// words it, "blocked on Ben's approval"), and so does a sign-off said to be pending after it ("Ben's
// sign-off is still pending"), unless no, not or without comes shortly before ("no approval pending").
const WAITS_ON = String.raw`(?:wait(?:s|ing)?\s+(?:on|for)|awaiting|needs?|requires?|(?:blocked\s+)?pending|blocked\s+(?:on|by))\s+`;
const PENDING = String.raw`(?<!\b(?:no|not|without)\s+(?:[^\s.,;:!?]+\s+){0,2})${SIGN_OFF}\s+(?:(?:is|are)\s+)?(?:still\s+)?(?:pending|outstanding)\b`;
const WAITS_ON_SIGN_OFF = new RegExp(String.raw`\b(?:(?:until|till|once)\s+(?:${WORDS_TO}(?:gives?\s+${WORDS_TO})?${SIGN_OFF}|(?:${SUBJECT}${BE}|${THAT_BE})${SIGNED_OFF}|${SIGNED_OFF}${CLAUSE_END})|${WAITS_ON}${WORDS_TO}${SIGN_OFF}|(?:${WAITS_ON}${SUBJECT}|wait(?:s|ing)?\s+)${TO_BE}${SIGNED_OFF}|${PENDING})`, 'i');
const waitsOnSignOff = (q) => WAITS_ON_SIGN_OFF.test(String(q ?? ''));
// A question that asks the person to choose (a sentence ending "?", should we, do you want, please
// advise whether): theirs, whatever limit or run it also names, so it reaches needs-you rather than
// waiting out a reset. "tell me whether" asks unless a run is its subject ("run 991 to tell me
// whether", "its results will automatically tell me which"); any other subject (you, Ben, the repo
// owner, the owner of the run, the maintainer of the nightly build, a job named in quotes, someone
// asked to run `a command` to tell me) asks, since a misread here should fall to the person: a run-like
// word with an "of" anywhere before it in its clause is not the subject, so "the owner of the release
// workflow to tell me" asks. A full stop does not end that clause, since an abbreviation ("the owner of
// the U.S. release workflow") carries one; only ; ! ? or a line break does. The same clause bounds
// "let me know" and its whether, which or if, at any distance and across full stops (Dr. Smith),
// so no name or aside between them hides the ask. GitHub or Actions is a run's subject only opening
// its sentence before a finite modal (will, can, …, never to), so "GitHub will let me know when it
// finishes. If all checks pass" is still a run wait, while "Reply on GitHub to let me know whether" and
// "someone from GitHub to tell me whether" ask. Read twice, with code
// spans and quoted names (a test, check or job named in double or single quotes, straight or curly)
// once blanked and once with only their "?" taken out; either reading asking makes it the person's.
// So a "?" in a test's name is not one, a long name between "let me know" and "whether" does not hide
// the ask, and the name's words still count: a quoted "Should we rerun?" after "step" asks, and a
// quoted question anywhere else keeps its "?". An apostrophe inside a single-quoted name ('Doesn't
// load?') stays in it.
const ASKS_CHOICE = /\?(?=[\s"'`)\]”’*]|$)|\b(?:should|shall) (?:we|I)\b|\bdo you (?:want|prefer)\b|\bwould you (?:like|rather|prefer)\b|\bplease advise\b|(?<!(?<!\bof\b[^;!?\n]*)\b(?:run|CI|it|results?|jobs?|workflows?|checks?|logs?|builds?|tests?|suites?|#?\d+)\s+(?:to|will|would|should|can|could|may|might|must)\s+(?:\w+ly\s+)?)(?<!(?:^|[.;!?\n]\s*)(?:GitHub\s+Actions|GitHub|Actions)\s+(?:will|would|should|can|could|may|might|must)\s+(?:\w+ly\s+)?)\b(?:advise|let me know|tell me)\b[^;!?\n]*?\b(?:whether|which|if)\b/i;
const QUOTED_SPAN = /`[^`\n]*`|(?<=\b(?:tests?|specs?|checks?|jobs?|steps?|workflows?|named|titled|called)\s+)(?:"[^"\n]*"|“[^”\n]*”|'(?:[^'\n]|'(?=\w))*'(?!\w)|‘(?:[^’\n]|’(?=\w))*’(?!\w))/gi;
// { cond, why }: the timer, and for a backoff why no reset was used; null where there is none.
// `ghJitter(resetMs)`, where given, is added to the reset a GitHub rate limit waits for (ms).
export function transientTimer(question, now, { ghReset, backoffMs, ghJitter = null } = {}) {
  const q = String(question ?? '');
  if (asksStep(q) || [q.replace(QUOTED_SPAN, '""'), q.replace(QUOTED_SPAN, (s) => s.replaceAll('?', ''))].some((t) => ASKS_CHOICE.test(t)) || /\bapprov(?:e|al|ed)\b/i.test(q) || new RegExp(`\\b(?:needs? to|has to|must|then)\\s+(?:${ASK_VERB}|(?:merge|review|confirm|decide)\\b|(?:sign|log)\\s+in\\b)`, 'i').test(q)) return null;
  const after = (at) => ({ kind: 'after', at: new Date(at).toISOString() });
  const reset = LIMIT_WORDS.test(q) ? RESET_AT.exec(q) : null;
  let at = reset ? realTime(reset[1] ?? `${reset[2]}T${reset[3]}Z`) : NaN;
  const ghRate = !(at > now) && GH_RATE.test(q);
  const read = ghRate && ghReset ? ghReset() ?? null : null;
  if (ghRate && ghReset) at = Date.parse(read ?? '');
  if (at > now && ghJitter && GH_RATE.test(q)) at += ghJitter(at);
  if (at > now) return { cond: capAfter(after(at), now) };
  const run = CI_RUN.exec(q);
  if (run) return { cond: { kind: 'run-completed', run: Number(run[1]) } };
  if (!(backoffMs > 0)) return null;
  const why = ghRate
    ? (read ? `the reset gh api rate_limit gave, ${read}, is not after now` : 'gh api rate_limit gave no reset it could read')
    : ghServerError(q) ? 'a GitHub server error names no reset' : null;
  return why ? { cond: after(now + backoffMs), why } : null;
}

// A worker's own `after <time>` on a park GitHub's rate limit stopped (the form ask-or-take.md tells it to
// write) waits `ghJitter(atMs)` past that time too, as transientTimer's reset does; any other `cond` as it is.
export function withGhJitter(cond, question, ghJitter) {
  const at = cond?.kind === 'after' ? Date.parse(cond.at) : NaN;
  if (!ghJitter || !Number.isFinite(at) || !GH_RATE.test(String(question ?? ''))) return cond;
  return { ...cond, at: new Date(at + ghJitter(at)).toISOString() };
}

const STATE_PREFIX = /^\$(?:DESK_STATE|\{DESK_STATE\})(?:\/|$)/;
// A relative path that climbs out of where it is read from (`..`) names somewhere else.
const climbs = (p) => posix.normalize(p).split('/')[0] === '..';
function fileCond(raw) {
  const p = raw.replace(/^["'`]|["'`]$/g, '');
  const refuse = { why: `"${p}" is outside the ticket's worktree and $DESK_STATE: name an absolute path, a path relative to the ticket's worktree, or $DESK_STATE/<path>` };
  if (p.startsWith('/')) return { kind: 'file-exists', path: posix.normalize(p), root: 'abs' };
  if (STATE_PREFIX.test(p)) {
    const rest = p.replace(STATE_PREFIX, '') || '.';
    return climbs(rest) ? refuse : { kind: 'file-exists', path: posix.normalize(rest), root: 'state' };
  }
  return p.startsWith('~') || p.startsWith('$') || climbs(p) ? refuse : { kind: 'file-exists', path: posix.normalize(p), root: 'worktree' };
}

// The host action result a file-exists condition names (host-actions.mjs hostFixtureName, in a ticket's
// fixtures folder): { key, handler, head }, or null for any other condition.
const HOST_RESULT = /(?:^|\/)fixtures\/([^/]+)\/host-([a-z][a-z0-9-]*)-([0-9a-f]{7,40})\.json$/;
export function hostResultOf(c) {
  const m = c?.kind === 'file-exists' ? HOST_RESULT.exec(String(c.path ?? '')) : null;
  return m ? { key: m[1], handler: m[2], head: m[3] } : null;
}

// {ok: true, cond} or {ok: false, why}. Nothing given is none. `here` is this repo's owner/name: a PR
// named in it is this repo's, so no repo is stored for it.
export function parseClearsWhen(raw, { here = null } = {}) {
  const s = String(raw ?? '').trim().replace(/^["'`]|["'`]$/g, '').trim();
  if (!s) return { ok: true, cond: { kind: 'none' } };
  for (const [re, make] of FORMS) {
    const m = re.exec(s);
    if (!m) continue;
    const cond = make(m, here);
    const host = hostResultOf(cond);
    if (host) return { ok: false, why: `"${filePath(cond)}" is the result of host action ${host.handler}, which only a pass running that action writes: a park it runs for waits on the action itself, and no other park ever gets the file` };
    return cond.why ? { ok: false, why: cond.why } : { ok: true, cond };
  }
  const file = /^(.+?)\s+exists$/i.exec(s)?.[1];
  const hint = file && !/^file\s/i.test(s) ? ` (for a file, write "file ${file} exists")` : '';
  return { ok: false, why: `"${s}" is not one of: ${CLEARS_WHEN_FORMS}${hint}` };
}

// A follow step's `clears_when` as written (harvest.mjs followOnIn), in the forms a park takes: { cond,
// why }. cond is null for none given, and { kind: unreadable, text } with `why` for one no pass can check
// for a merged ticket: not a form, or one that needs the ticket's worktree or a parked worker's lock.
const NOT_A_STEPS = { 'push-ok': 'a pass pushes only a parked ticket\'s branch', [LOCK_KIND]: 'only a parked worker waits on a lock slot' };
export function stepCond(raw) {
  if (raw == null) return { cond: null };
  const text = cutText(typeof raw === 'string' ? raw.trim() : JSON.stringify(raw), 200);
  const p = typeof raw === 'string' ? parseClearsWhen(raw) : { ok: false, why: `${text} is not a line of text` };
  if (p.ok && p.cond.kind === 'none') return { cond: null };
  const why = !p.ok ? p.why : NOT_A_STEPS[p.cond.kind]
    ?? (p.cond.kind === 'file-exists' && p.cond.root === 'worktree' ? 'a merged ticket\'s worktree is removed: name an absolute path or $DESK_STATE/<path>' : null);
  return why ? { cond: { kind: UNREADABLE, text }, why } : { cond: p.cond };
}

// The check a worker runs on its line before it ends: {ok, text}, the text naming what it reads as, or
// that it reads as no form, one form a line, or that it names a check no pass can see pass (checksWhy,
// given the PR's `checks` and §4 Pre-merge steps as `preMerge`). `node clears-when.mjs --check
// "<condition>"` (a worker's, below) and `queue.mjs clears-when --check` print it, exiting 0 or 1.
export function checkLine(raw, { here = null, checks = null, preMerge = [] } = {}) {
  const p = parseClearsWhen(raw, { here });
  const bad = p.ok ? checksWhy(p.cond, { checks, preMerge }) : null;
  if (bad) return { ok: false, text: bad.why };
  if (p.ok) return { ok: true, text: `reads as: ${describeCond(p.cond)}` };
  const hint = / \(for a file, write "[^"]*"\)$/.exec(p.why)?.[0] ?? '';
  return { ok: false, text: `${p.why.replace(/ is not one of: [\s\S]*$/, ' is not a form a pass reads')}${hint}. The forms:\n${CLEARS_WHEN_FORM_LINES.map((f) => `  ${f}`).join('\n')}` };
}

// A file-exists condition's path as it is written.
const filePath = (c) => (c.root === 'state' ? `$DESK_STATE/${c.path}` : c.path);

// Where a file-exists condition looks: worktree and state are the ticket's worktree and $DESK_STATE.
export function condPath(c, { worktree, state }) {
  if (c.root === 'abs') return c.path;
  const dir = c.root === 'state' ? state : worktree;
  if (!dir) throw new Error(c.root === 'state' ? 'no state directory' : 'the ticket has no worktree recorded');
  return join(dir, c.path);
}

// The one account a GitHub login names: case aside, and with or without an app's [bot] suffix.
export const accountOf = (login) => String(login ?? '').toLowerCase().replace(/\[bot\]$/, '');
const sameLogin = (a, want) => accountOf(a) === accountOf(want);
// Whether a desk slug (owner__name) is the repo a condition names, as name or owner/name. A GitHub
// owner holds no underscore, so the slug's first `__` ends the owner and the rest is the whole name:
// `web` is not the repo `foo__web`, nor `acme/web` the repo `other/acme__web`. A name with no `/` is
// the whole name, which may itself hold `__`, or the whole slug.
const sameRepo = (slug, repo) => {
  const s = String(slug).toLowerCase();
  const r = String(repo).toLowerCase().replace('/', '__');
  const at = s.indexOf('__');
  return s === r || (!String(repo).includes('/') && at > 0 && s.slice(at + 2) === r);
};
// A check on a PR's head, as gate.mjs normaliseRollup gives it: by its name, or its workflow's
// "<workflow> / <name>", case aside.
const sameCheck = (r, name) => [r?.name, r?.workflow && r?.name ? `${r.workflow} / ${r.name}` : null]
  .some((n) => n != null && String(n).toLowerCase() === String(name).toLowerCase());
// success for a passed one; otherwise its conclusion, or how far it has got.
const checkState = (r) => String((r?.status === 'completed' ? r.conclusion : r?.status) || 'unknown').toLowerCase();
const queueLabel = (o) => `${o.slug}${o.batch ? ` batch ${o.batch}` : ''}`;

// Whether `ticket` is in a running batch of `repo`. queues: otherQueues() less this batch's own;
// live(o): its orchestrator has a live beat. A queue of that repo that cannot be read throws, unless
// another of its batches already holds the ticket.
export function queuedIn(ticket, repo, queues, live) {
  const mine = queues.filter((o) => sameRepo(o.slug, repo));
  if (!mine.length) return { holds: false, note: `no ${repo} queue was found on this computer` };
  const holding = mine.filter((o) => !o.error && o.q?.tickets?.[ticket]);
  const running = holding.find(live);
  if (running) return { holds: true, note: `in ${queueLabel(running)}` };
  const bad = mine.find((o) => o.error);
  if (bad) throw new Error(`${queueLabel(bad)}'s queue cannot be read (${bad.error})`);
  return holding.length
    ? { holds: false, note: `in ${holding.map(queueLabel).join(', ')}, whose orchestrator is not running` }
    : { holds: false, note: `not in any ${repo} queue` };
}

// Whether only a step of the person's makes condition `c` hold, so a park waiting on it still asks them:
// issue links, or a file its park's question asks them to make (withQuestion marks it person). A file is
// also the person's where `question`, the park's, asks them for a step in any sentence (asksStep): no pass
// or worker makes a file for a parked ticket, so a host-side step the person is asked for (`npm install`
// writing a lockfile) is what makes it. And a file under the state directory's answers/, whatever the
// question says: only an answer (answer.mjs) writes there. Read here rather than only as recorded, so a
// park stored before the question was read this way is put to the person too. Any condition a pass checks
// is the person's where the question waits on an approval or sign-off (waitsOnSignOff): a check that
// passes only once they sign off, or a PR that merges only then, waits on them, though a pass still reads it.
// A row-granted waits on no sign-off: the approval its park awaited is that row, which done arms it
// only once the person has set.
export const personClears = (c, question) => c?.kind === 'links-made'
  || (c?.kind === 'file-exists' && (c.person === true || answerFile(c) || asksStep(question)))
  || (recorded(c) && c.kind !== 'row-granted' && waitsOnSignOff(question));
// Whether a file-exists condition names a file under $DESK_STATE/answers/.
const answerFile = (c) => c.root === 'state' && /^answers\//.test(c.path);

// The words of a park's question: one in quotes or backticks runs to the closing one, spaces and all;
// any other runs to the first unescaped space (`Screen\ Recording.mov`, as a dragged-in path is written).
const QUESTION_WORD = /(?<=^|[\s(<[{])(["'`])([^\n]+?)\1(?=$|[\s.,;:!?)>\]}])|(?:\\ |\S)+/g;
// The files a park's question names, each {cond, at, placeholder}: a word holding a slash that reads as
// a path fileCond takes, ~/ read from the home directory, `at` where it starts in the question, and
// placeholder where it still holds a <name> or {name} to fill in, so it names no real place (${DESK_STATE}
// aside), and source where the word before it is "from", so it is what a copy reads, not what it makes.
const questionFiles = (question, home) => [...String(question ?? '').matchAll(QUESTION_WORD)]
  .map((m) => ({ at: m.index, w: m[2] ?? m[0].replace(/^[("'`<[]+|[)"'`>\].,;:!?]+$/g, '').replace(/\\ /g, ' ') }))
  .filter(({ w }) => w.includes('/') && !/^[a-z]+:\/\//i.test(w))
  .map(({ at, w }) => ({
    at,
    placeholder: /[<>{}]/.test(w.replace(STATE_PREFIX, '')),
    source: /\bfrom\W*$/i.test(String(question).slice(0, at)),
    cond: fileCond(w.startsWith('~/') ? posix.join(home, w.slice(2)) : w),
  }))
  .filter((f) => f.cond.kind === 'file-exists');
// An absolute path under the state directory, as one under $DESK_STATE.
const inState = (c, state) => {
  const dir = state ? posix.normalize(state).replace(/\/$/, '') : null;
  return c.root === 'abs' && dir && c.path.startsWith(`${dir}/`) ? { ...c, path: c.path.slice(dir.length + 1), root: 'state' } : c;
};
const sameFile = (a, b) => a.root === b.root && a.path === b.path;
// A request of the person to make, save or run something, not a description of a step. The verbs and
// their lead-ins read in either case; a name before "to" (needs Ben to) and a sentence's own first
// word (Save it to …) only capitalised, so "needs it to write" and "CI: run 991 writes" are not asks.
const VERBS = ['run', 'save', 'put', 'write', 'copy', 'drop', 'place', 'create', 'make', 'store', 'upload', 'attach', 'export', 'download', 'capture', 'paste'];
const ASK_VERB = `(?:${VERBS.join('|')})\\b`;
const ASKS = [
  new RegExp(`(?:\\b(?:please|kindly)\\s+|\\b(?:can|could|would|will) you\\s+(?:please\\s+)?|\\byou (?:need to|have to|must|should)\\s+|\\b(?:asks?|asking|needs?|wants?) (?:you|the (?:person|user)) to\\s+|^\\s*)${ASK_VERB}`, 'gi'),
  new RegExp(`\\b(?:asks?|asking|needs?|wants?) [A-Z][a-z]+ to\\s+${ASK_VERB}`, 'g'),
  new RegExp(`[;:]\\s+(?:${VERBS.map((v) => v[0].toUpperCase() + v.slice(1)).join('|')})\\b`, 'g'),
];
// A further step of the same request, after an ask: "… and save", "…, then save", "after it finishes, save".
const AND_VERB = new RegExp(`(?:\\band\\s+(?:then\\s+)?|\\bthen\\s+|,\\s*)${ASK_VERB}`, 'gi');
// Whether the question asks the person to make the file named at `at`: an ask earlier in that
// sentence, with no clause after it that hands the making to someone else (once the worker saves …).
function askedAt(question, at) {
  const before = question.slice(0, at);
  const from = Math.max(0, ...[...before.matchAll(/[.?!]\s+/g)].map((m) => m.index + m[0].length));
  const sentence = before.slice(from);
  const asks = ASKS.flatMap((re) => [...sentence.matchAll(re)].map((m) => [m.index, m.index + m[0].length]));
  if (!asks.length) return false;
  const first = Math.min(...asks.map(([s]) => s));
  const ends = [...asks.map(([, e]) => e), ...[...sentence.matchAll(AND_VERB)].filter((m) => m.index > first).map((m) => m.index + m[0].length)];
  return !/\b(?:once|when|after|until|while|before|if|unless|since)\b/i.test(sentence.slice(Math.max(...ends)));
}

// A clause after an ask that waits on someone else first (once the worker saves …, after run 991 finishes):
// the actor is the when-clause's subject: straight after its word (after workers save), or after an
// article and at most two more words (once a worker, once the recall capture script). So neither "once
// it is in, the next worker commits" nor "after stopping the worker" is one, and CI only capitalised, so
// "if npm ci fails" is not either. Only words that wait for the actor first: "since", "before", "while"
// and "unless" give a reason or an order (since workers cannot install), never a handoff.
const anyCase = (w) => w.replace(/[a-z]/g, (ch) => `[${ch}${ch.toUpperCase()}]`);
const words = (list) => list.map(anyCase).join('|');
const WHEN_WORD = words(['once', 'when', 'after', 'until', 'if']);
const ARTICLE = words(['the', 'a', 'an', 'this', 'that', 'its', 'our', 'your', 'all', 'both', 'each', 'every']);
const ACTOR = [words(['workers?', 'pass(?:es)?', 'jobs?', 'scripts?', 'orchestrators?', 'bots?']), 'CI', `${anyCase('run')}\\s+#?\\d+`].join('|');
const HANDOFF = new RegExp(`\\b(?:${WHEN_WORD})\\s+(?:(?:${ARTICLE})\\s+(?:[A-Za-z][\\w'-]*\\s+){0,2}?)?(?:${ACTOR})\\b`);
// Whether question `q` asks the person for a step in any of its sentences. Unlike askedAt, a clause after
// the ask that only says when (… before resuming) leaves it an ask; one waiting on another actor does not.
export function asksStep(q) {
  return String(q ?? '').split(/[.?!]\s+/).some((s) => {
    const ends = ASKS.flatMap((re) => [...s.matchAll(re)].map((m) => m.index + m[0].length));
    return ends.length > 0 && !HANDOFF.test(s.slice(Math.min(...ends)));
  });
}

// A file-exists condition read against the question of the park it clears: {ok: true, cond} or
// {ok: false, why}. The question names the file by its name. Where a relative condition names it
// somewhere the question does not, it looks where the question says when that is one absolute or
// $DESK_STATE path ($DESK_STATE first, and never one a copy reads from), and is refused when it is not. An absolute or $DESK_STATE condition is kept. Where the question asks the person to
// make it, or it is under the state directory's answers/ (an absolute path there too), the condition is
// marked person (personClears). Any other condition, or a question naming no such file, is kept as given.
export function withQuestion(cond, question, { state = null, home = homedir() } = {}) {
  if (cond?.kind !== 'file-exists') return { ok: true, cond };
  const answered = (c) => (answerFile(inState(c, state)) ? { ...c, person: true } : c);
  const q = String(question ?? '');
  const name = posix.basename(cond.path);
  const named = questionFiles(q, home).map((f) => ({ ...f, cond: inState(f.cond, state) })).filter((f) => posix.basename(f.cond.path) === name);
  if (!named.length) return { ok: true, cond: answered(cond) };
  const own = inState(cond, state);
  let at = cond;
  if (own.root === 'worktree' && !named.some((f) => sameFile(f.cond, own))) {
    const places = named.filter((f) => f.cond.root !== 'worktree' && !f.placeholder && !f.source).map((f) => f.cond)
      .filter((c, i, all) => all.findIndex((d) => sameFile(c, d)) === i);
    const inStateDir = places.filter((c) => c.root === 'state');
    const pick = inStateDir.length ? inStateDir : places;
    if (pick.length !== 1) {
      const why = pick.length ? 'it names more than one place for the file' : 'the two paths differ, so a file saved where the question says would never clear it';
      return { ok: false, why: `the question names ${named.map((f) => `"${filePath(f.cond)}"`).join(', ')} and the clears-when "${filePath(own)}": ${why}. Name the path the question gives, as an absolute path or $DESK_STATE/<path>` };
    }
    [at] = pick;
  }
  const { person, ...file } = at;
  return { ok: true, cond: named.some((f) => askedAt(q, f.at)) ? { ...file, person: true } : answered(file) };
}

// Why condition `c` can never hold while parked ticket `t` stays parked, or null. That is the ticket's
// own PR leaving draft or merging while the last recorded pr_status says it is a draft: no pass undrafts
// a parked ticket's PR, so the condition waits on the person the park would no longer ask.
// A commit-on naming the ticket's own branch, or a checks-pass on its own PR, is one too while the commit
// it waits for is not on origin yet (ownCommitWhy): no pass pushes a parked ticket's branch. `read` gives
// the facts for those two, each throwing when it cannot tell, which leaves the condition as written:
//   commitOn(sha, branch) → {holds}, origin's branch as fetched now (commitOnBranch)
//   unpushed(pr) → the number of commits the ticket's worktree holds past the PR's head
export function ownDraftWhy(c, t, read = {}) {
  if (c?.kind === 'commit-on' || c?.kind === 'checks-pass') return ownCommitWhy(c, t, read);
  if ((c?.kind !== 'pr-ready' && c?.kind !== 'pr-merged') || c.repo) return null;
  const s = t?.pr_status;
  if (s?.pr == null || Number(s.pr) !== Number(c.pr) || s.isDraft !== true || s.state !== 'OPEN') return null;
  return `PR #${c.pr} is ${t.key ?? 'this ticket'}'s own draft, and the park itself keeps it in draft: no pass undrafts a parked ticket's PR, so "${describeCond(c)}" holds only once a person acts, and the park waiting on it would ask nobody`;
}

// The PRs that are ticket `t`'s own.
const ownPrs = (t) => [t?.result?.pr, t?.draft_pr, t?.pr_status?.pr].filter((n) => n != null).map(Number);
function ownCommitWhy(c, t, read) {
  const who = t?.key ?? 'this ticket';
  const tail = `no pass pushes a parked ticket's branch, so "${describeCond(c)}" holds only once a person acts, and the park waiting on it would ask nobody`;
  try {
    if (c.kind === 'commit-on') {
      if (!t?.branch || c.branch !== t.branch || !read.commitOn) return null;
      if (read.commitOn(c.sha, c.branch)?.holds) return null;
      return `it waits on ${who}'s own future commit (an own-draft wait): ${c.sha} is not on origin/${c.branch}, ${who}'s own branch, and only ${who}'s own push puts it there: ${tail}`;
    }
    if (!ownPrs(t).includes(Number(c.pr)) || !read.unpushed) return null;
    const n = Number(read.unpushed(c.pr));
    if (!(n > 0)) return null;
    return `it waits on ${who}'s own future commit (an own-draft wait): PR #${c.pr} is ${who}'s own, and its worktree holds ${n} commit(s) not pushed to the PR's head, so the checks waited on are of a commit not on origin yet: ${tail}`;
  } catch { return null; }
}

// Why a checks-pass condition names a check no pass can see pass, or null: {why, person}. A check a §4
// Pre-merge step names (`preMerge`, [{name, command}]) goes green only once a person does that host
// action, so the park is theirs (person). Any other name must be one of the PR's checks (`checks`, as
// checkCond's reader gives them: [{name, workflow}]), by its name or "<workflow> / <name>"; with no
// checks read, or none on the PR yet, nothing is refused.
export function checksWhy(c, { checks = null, preMerge = [] } = {}) {
  if (c?.kind !== 'checks-pass') return null;
  const names = c.checks ?? [];
  const lc = (s) => String(s).toLowerCase();
  // A name the PR's checks resolve is judged by those checks; only one they do not is read by its suffix.
  const isStep = (n, step) => {
    const hits = (checks ?? []).filter((r) => sameCheck(r, n));
    return lc(n) === lc(step) || (hits.length ? hits.some((r) => sameCheck(r, step)) : lc(n).endsWith(` / ${lc(step)}`));
  };
  const steps = (preMerge ?? []).filter((s) => names.some((n) => isStep(n, s?.name)));
  if (steps.length) {
    return { person: true, why: `${steps.map((s) => `"${s.name}" is a §4 Pre-merge step: it goes green only once a person does its host action, ${s.command}`).join('; ')}. So "${describeCond(c)}" waits on that step, and the park waiting on the check would ask nobody: park naming the host action, with clears-when none` };
  }
  if (!checks?.length) return null;
  const missing = names.filter((n) => !checks.some((r) => sameCheck(r, n)));
  if (!missing.length) return null;
  const real = [...new Set(checks.map((r) => r?.name).filter(Boolean))].map((n) => `"${n}"`).join(', ');
  return { person: false, why: `${missing.map((n) => `"${n}"`).join(', ')} ${missing.length === 1 ? 'is not a check' : 'are not checks'} on PR #${c.pr}: its checks are ${real}. Name one of those` };
}

// The condition as it is written, for the report.
export function describeCond(c) {
  switch (c?.kind) {
    case 'pr-merged': return `PR ${c.repo ?? ''}#${c.pr} merged`;
    case 'pr-ready': return `PR #${c.pr} out of draft`;
    case 'ticket-done': return `${c.ticket} done`;
    case 'variable-set': return `repo variable ${c.name} set`;
    case 'run-completed': return `Actions run ${c.run} completed`;
    case 'push-ok': return `git push ${c.lease ? `--force-with-lease=${c.branch}:${c.lease} ` : ''}origin ${c.branch} succeeds`;
    case 'base-contains': return `the batch base contains ${c.branch}`;
    case 'pr-reviewed': return `PR #${c.pr} reviewed by ${c.login} at its head`;
    case 'file-exists': return `file ${filePath(c)} exists`;
    case 'ticket-queued': return `${c.ticket} in a running ${c.repo} batch`;
    case 'checks-pass': return `${(c.checks ?? []).map((n) => `"${n}"`).join(' and ')} passing on PR #${c.pr}'s head`;
    case 'commit-on': return `commit ${c.sha} on origin/${c.branch}`;
    case 'after': return `${c.at} passed`;
    case 'row-granted': return `config §3 ${c.row} reads yes`;
    case LOCK_KIND: return `a ${c.pool} lock slot free for its request`;
    case UNREADABLE: return `"${c.text}", for the decider to restate as a form a pass reads`;
    case 'live-read': return `live read ${(c.reads ?? []).join(', ')} finished`;
    case 'host-action': return `host action ${c.handler} finished`;
    case 'links-made': return `issue links ${(c.links ?? []).map((l) => `${l.key} ${l.type} ${l.other}`).join(', ')} made`;
    default: return 'none';
  }
}

// Whether commit `a` is an ancestor of `b` in the clone `git(args)` runs in; throws where git cannot say.
export const isAncestor = (git, a, b) => {
  const r = git(['merge-base', '--is-ancestor', a, b]);
  if (r.ok) return true;
  if (r.code === 1) return false;
  throw new Error(`git merge-base ${a} ${b}: ${String(r.out).split('\n').pop()}`);
};
export const hasCommit = (git, sha) => git(['cat-file', '-e', `${sha}^{commit}`]).ok;

// Whether `sha` is on origin/<branch>, from a clone that has just fetched it. `git(args)` runs git there
// and returns {ok, code, out}. A commit the branch lacks can still land while the branch head is an
// ancestor of it (a push fast-forwards); once the branch has moved to a head that is not, it never can,
// and `never` says so, naming that head. Not on a branch that takes commits by merging PRs (`merges`:
// the default branch, a batch base), whose head moving on is how the commit arrives. The head is read
// once, so a fetch moving the ref between the two checks cannot read as neither.
export function commitOnBranch(git, sha, branch, { merges = false } = {}) {
  const not = { holds: false, note: `${sha} is not on origin/${branch} yet` };
  if (!hasCommit(git, sha)) return not;
  const ref = `origin/${branch}`;
  const tip = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!tip.ok) throw new Error(`git rev-parse ${ref}: ${String(tip.out).split('\n').pop() || 'no such ref'}`);
  const head = String(tip.out).trim();
  if (isAncestor(git, sha, head)) return { holds: true };
  if (merges || isAncestor(git, head, sha)) return not;
  return { holds: false, never: `the branch ${ref} has moved to ${head.slice(0, 9)}, which ${sha} does not build on, so ${sha} can no longer land there: the push it waits on is stale` };
}

// Whether origin's <base> has every commit on origin's <branch>, fetching both into the clone `git(args)`
// runs in ({ok, code, out}). A branch deleted after its PR merged is resolved through that PR instead:
// `merged(branch)` gives the PRs merged from it ([{number, mergeCommit: {oid}, headRefOid}], throwing
// where GitHub cannot be read), and the base holds the branch once it has one's merge commit or head.
// Neither need be fetched: one the base reached came with the base's own fetch. `why` is added to a
// note saying the base is behind. Throws where a fetch fails for any reason but the branch being gone.
export function baseHasBranch(git, base, branch, { merged, why = '' } = {}) {
  const fetch = (name) => git(['fetch', '-q', 'origin', `refs/heads/${name}:refs/remotes/origin/${name}`]);
  const last = (r) => String(r.out ?? '').trim().split('\n').pop();
  const b = fetch(base);
  if (!b.ok) throw new Error(`git fetch ${base}: ${last(b)}`);
  const f = fetch(branch);
  if (f.ok) {
    const r = git(['rev-list', '--count', `origin/${base}..origin/${branch}`]);
    if (!r.ok) throw new Error(`git rev-list origin/${base}..origin/${branch}: ${last(r)}`);
    const n = Number(String(r.out).trim());
    return n ? { holds: false, note: `${base} is ${n} commit(s) behind ${branch}${why}` } : { holds: true };
  }
  if (!/couldn't find remote ref/i.test(String(f.out))) throw new Error(`git fetch ${branch}: ${last(f)}`);
  const prs = merged(branch) ?? [];
  const has = (sha) => !!sha && hasCommit(git, sha) && isAncestor(git, sha, `origin/${base}`);
  for (const p of prs) {
    const sha = [p?.mergeCommit?.oid, p?.headRefOid].find(has);
    if (sha) return { holds: true, note: `${branch} is gone from origin, and ${base} has its merged PR #${p.number} (${sha.slice(0, 9)})` };
  }
  return {
    holds: false,
    note: prs.length
      ? `${branch} could not be found on origin, and ${base} has none of its merged PRs (${prs.map((p) => `#${p.number}`).join(', ')})`
      : `${branch} could not be found on origin, and no PR from it merged`,
  };
}

// Does it hold now? {holds: bool, note?} or {error}. `note` is what the next worker or the report
// needs beside the answer: a finished run's conclusion, or an unfinished one's status. The readers do
// the reading and throw on any failure, so a check that could not run is never read as cleared:
//   pr(n) → {state, isDraft}   ticket(key) → the status category key   variable(name) → bool
//   run(id) → {status, conclusion}   push(c) → {holds, note?}, having tried the push
//   baseContains(branch) → {holds, note?}, the note saying how far behind the base is and why
//   link({key, type, other}) → bool, the link is on Jira
//   reviews(n) → {headRefOid, reviews: [{author: {login}, commit: {oid}}]}
//   file(c) → bool, the file condPath names is there
//   queued(ticket, repo) → {holds, note?}, queuedIn over this computer's other queues
//   checks(n) → {headRefOid, checks: [{name, workflow, status, conclusion, runId, jobId}]}, the latest
//              run of each check on the head (gate.mjs latestPerCheck over normaliseRollup); or
//              {unread: why} where the GitHub mirror's copy is too old to decide on and a fresh one is
//              asked (pass/pr-read.mjs checksView): the condition does not hold this pass, and nothing
//              is read live in its place
//   attempt?(jobId) → the run attempt that job belongs to, or null when it cannot be read: a passing
//              checks-pass note names it beside the run id
//   commitOn(sha, branch) → {holds, note?, never?}, having fetched origin's branch (commitOnBranch)
//   row(key) → the repo's config §3 setting for that row, read from the config file now
//   now?() → ms, the clock an after condition reads (Date.now where none is given)
// A result with `never` can never hold: the pass gives the park to the person, saying why.
export function checkCond(c, read) {
  try {
    switch (c?.kind) {
      case 'pr-merged': return { holds: read.pr(c.pr, c.repo).state === 'MERGED' };
      case 'pr-ready': { const p = read.pr(c.pr); return { holds: p.state === 'MERGED' || (p.state === 'OPEN' && p.isDraft === false) }; }
      case 'ticket-done': return { holds: read.ticket(c.ticket) === 'done' };
      case 'variable-set': return { holds: read.variable(c.name) === true };
      case 'run-completed': {
        const r = read.run(c.run);
        if (!r?.status) throw new Error(`gh run view ${c.run}: no status`);
        return r.status === 'completed'
          ? { holds: true, note: `conclusion ${r.conclusion || 'none'}` }
          : { holds: false, note: `still ${r.status}` };
      }
      case 'push-ok': return read.push(c);
      case 'base-contains': return read.baseContains(c.branch);
      case 'pr-reviewed': {
        const p = read.reviews(c.pr);
        if (!p?.headRefOid) throw new Error(`gh pr view ${c.pr}: no head commit`);
        const theirs = (p.reviews ?? []).filter((r) => sameLogin(r?.author?.login, c.login));
        if (theirs.some((r) => r?.commit?.oid === p.headRefOid)) return { holds: true };
        return { holds: false, note: theirs.length ? `${c.login}'s review is on an older commit than the head ${p.headRefOid.slice(0, 9)}` : `no review by ${c.login} yet` };
      }
      case 'file-exists': return { holds: read.file(c) === true };
      case 'ticket-queued': return read.queued(c.ticket, c.repo);
      case 'checks-pass': {
        const p = read.checks(c.pr);
        if (p?.unread) return { holds: false, note: `PR #${c.pr}'s checks are unread this pass: ${p.unread}; a fresh copy was asked of the GitHub mirror` };
        if (!p?.headRefOid) throw new Error(`gh pr view ${c.pr}: no head commit`);
        const head = p.headRefOid.slice(0, 9);
        // A skipped check stays skipped at its head (CI that skips drafts): only an undraft or a push runs it.
        const skipped = (c.checks ?? []).filter((name) => (p.checks ?? []).some((r) => sameCheck(r, name) && checkState(r) === 'skipped'));
        if (skipped.length) return { holds: false, never: `${skipped.map((n) => `"${n}"`).join(', ')} skipped at ${head}, as CI does on a draft: it runs only once the PR is undrafted or pushed to` };
        const behind = (c.checks ?? []).flatMap((name) => {
          const runs = (p.checks ?? []).filter((r) => sameCheck(r, name));
          if (!runs.length) return [`"${name}" has not run`];
          const bad = runs.find((r) => checkState(r) !== 'success');
          return bad ? [`"${name}" is ${checkState(bad)}`] : [];
        });
        if (behind.length) return { holds: false, note: `${behind.join(', ')} at ${head}` };
        const by = (c.checks ?? []).flatMap((name) => (p.checks ?? []).filter((r) => sameCheck(r, name) && r.runId).map((r) => {
          const n = r.jobId ? read.attempt?.(r.jobId) : null;
          return `"${name}" run ${r.runId}${n ? ` attempt ${n}` : ''}`;
        }));
        return { holds: true, note: `at ${head}${by.length ? `, by ${by.join(', ')}` : ''}` };
      }
      case 'commit-on': return read.commitOn(c.sha, c.branch);
      case 'after': {
        const at = Date.parse(c.at ?? '');
        if (Number.isNaN(at)) throw new Error(`"${c.at}" is not a time`);
        return { holds: (read.now?.() ?? Date.now()) >= at };
      }
      case 'links-made': return { holds: (c.links ?? []).length > 0 && c.links.every((l) => read.link(l) === true) };
      case 'row-granted': { const v = read.row(c.row); return v === 'yes' ? { holds: true } : { holds: false, note: `§3 ${c.row} is still ${v}` }; }
      case LOCK_KIND: return read.lock(c.pool);
      default: return { holds: false };
    }
  } catch (e) { return { error: String(e?.message ?? e).trim().split('\n').pop() || 'the check failed' }; }
}

// The --check command, for this file and queue.mjs clears-when --check: checkLine on `args` against
// this repo, printed, exiting 0 or 1. A checks-pass line is checked against the PR's checks as gh reads
// them and §4 Pre-merge steps; either that cannot be read is left out, so it refuses nothing.
export async function runCheck(args) {
  let here = null;
  let env = null;
  try { env = await import('./desk-env.mjs'); here = env.ghRepo(); } catch { /* outside a desk repo: no repo is this one */ }
  const line = args.join(' ');
  const p = parseClearsWhen(line, { here });
  let checks = null;
  let preMerge = [];
  if (p.ok && p.cond.kind === 'checks-pass') {
    try { preMerge = (await import('./config-schema.mjs')).parseOperatorChecks(env?.configValues('pre-merge-steps') ?? []).checks; } catch { /* no row read */ }
    try {
      const { execFileSync } = await import('node:child_process');
      const { normaliseRollup } = await import('./gate.mjs');
      const out = execFileSync('gh', ['pr', 'view', String(p.cond.pr), ...(here ? ['--repo', here] : []), '--json', 'headRefOid,statusCheckRollup'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 });
      checks = normaliseRollup(JSON.parse(out)?.statusCheckRollup);
    } catch { /* the PR's checks could not be read */ }
  }
  const r = checkLine(line, { here, checks, preMerge });
  (r.ok ? console.log : console.error)(r.text);
  process.exit(r.ok ? 0 : 1);
}

// A worker's check: its settings allow this, and never queue.mjs. Never a top-level await: runCheck imports
// gate.mjs, which reaches this file again (desk-ci.mjs, moved-out.mjs), so it would wait on itself and the
// command would exit 13.
if (isMain(import.meta.url, process.argv[1])) {
  if (process.argv[2] !== '--check') { console.error('usage: clears-when.mjs --check "<condition>"'); process.exit(2); }
  runCheck(process.argv.slice(3));
}
