// A worker's park question as needs-you shows it to the person: in plain words, without the list of
// steps the worker did not reach. The raw question stays on the queue's park.question, since the
// classifiers in batch-state.mjs (sessionPark, neverStep, personOnlyStep, noWorkerWork) match on desk's
// own terms there, and the worker log keeps the whole AUTOPILOT_PARK line, not-reached list and all.
//
//   parkWords(question) -> the question in plain words, its not-reached list left out
//   plainTerms(text)    -> the text with desk's internal terms in plain words
//   tailSteps(clause)   -> what a not-reached clause lists after its marker, or null (undraft.mjs reads it too)
//   withoutNotReached(question) -> the question with its "Not reached:" lists cut, whatever they hold
//   notReached(question) -> every step the question's not-reached tails list (queue.mjs handback reads it)
//
// Desk's terms are lane letters, config §3 grant ids, stage numbers, AC numbers, requeue, the spine
// check and § row references. Text in backticks is a command or a path, and is never reworded.
import { PERMISSION_KEYS } from './config-schema.mjs';
import { INSTALL_ID, packagesText } from './dep-install.mjs';
import { hostActionPark } from './host-actions.mjs';

// ---- the not-reached tail
// A park's clauses: each ends at . ? ! ; followed by a space, or at a line break, so a command's own dots
// stay whole, and each keeps its own end mark, so a tail clause can tell a question from a list.
export const parkClauses = (question) => String(question ?? '').split(/(?<=[.?!;])(?:\s+|$)|\n+/).map((s) => s.trim()).filter(Boolean);

const MARKER = String.raw`(?:the )?(?:steps? )?(?:not (?:yet )?reached|remaining steps?|steps? remaining)`;
const TAIL_START = new RegExp(String.raw`^\(?${MARKER}\b`, 'i');
// What a clause opening with the tail's marker lists after it, or null where it does not open with one
// or asks something (a "?"). undraft.mjs then checks every word is a step's; needs-you checks no item
// is a request (listTail).
export function tailSteps(clause) {
  const s = String(clause ?? '').trim();
  if (s.includes('?')) return null;
  const m = TAIL_START.exec(s);
  return m ? s.slice(m[0].length).replace(/[.!;)]*$/, '') : null;
}

// A park without its "Not reached:" lists, whatever each holds. Where the rest of a park is a request desk
// answers itself (host-actions-run.mjs), such a list is the worker's own note of later steps. It is in
// brackets, or opens a clause, follows a comma or dash, or comes straight after the host action, and runs
// to the end of its sentence or line, or to a ";" before words that speak to the person.
const NOTE = String.raw`(?:the )?(?:steps? )?not (?:yet )?reached\s*(?:[:—–]|-\s)`;
const NOTE_BRACKETED = new RegExp(String.raw`\(${NOTE}(?:\([^()\n]*\)|[^().?!\n]|[.?!](?!\s))*\)`, 'gi');
const NOTE_OPEN = new RegExp(String.raw`(?:^|\n|(?<=[.?!]\s+)|(?<=host action [a-z][a-z0-9-]*\s+)|[,;—–]\s*|\s-\s+)\(?${NOTE}[^\n]*?(?=[.?!](?:\s|$)|;[^.?!;\n]*(?:\bplease\b|\byou\b|\?)|\n|$)`, 'gi');
export const withoutNotReached = (question) => String(question ?? '').replace(NOTE_BRACKETED, '').replace(NOTE_OPEN, '');

// The words that open a request to the person.
export const REQUEST_VERBS = 'please|confirm|choose|pick|decide|approve|answer|tell|say|send|add|set|give|provide|run|check|should';

// A tail item is a step only when it names one (STEP) and opens with no request (ASK): "Not reached:
// the PR, so confirm the fee" and "…, provide the fee to use" still ask for the fee, so they stay.
const STEP = /\b(?:prs?|draft|reviews?|self-review|desk-review|comments?|post|jira|tracker|ticket|transitions?|state|status|done|screenshots?|images?|upload|evidence|push|commit|merge|rebase|branch|tests?|verify|verification|typecheck|lint|build|implement\w*|tools?|stages?|hygiene|cleanup|handoff|deploy\w*|preview|qa|changelog|docs?|codex|specs?)\b/i;
// An item that speaks to the person ("I need you to approve the Jira transition") asks too.
const ASK = new RegExp(String.raw`^(?:so|but|${REQUEST_VERBS}|which|what|can|could|would)\b|\byou\b`, 'i');
// Whether a clause is only the list of steps its worker did not reach: the marker, a colon or dash,
// then steps, every one of them a step.
const tailItems = (steps) => steps.split(/[,;]|\band\b|\bthen\b/i).map((s) => s.trim()).filter(Boolean);
const isStep = (item) => STEP.test(item) && !ASK.test(item);
export function listTail(clause) {
  const steps = tailSteps(clause);
  if (steps === null || !/^\s*(?:[:—–]|-\s)/.test(steps)) return false;
  return tailItems(steps.replace(/^\s*[:—–-]\s*/, '')).every(isStep);
}
// A tail inside a clause: a bracketed aside, "(not reached: the PR, the Jira comment)", or one after a
// comma or dash, "Please add the row — not reached: the PR".
const ASIDE = new RegExp(String.raw`\s*\((${MARKER}\s*(?:[:—–]|-\s)[^()]*)\)`, 'gi');
const AFTER = new RegExp(String.raw`(?:[,;—–]|\s-)\s+(?=${MARKER}\s*(?:[:—–]|-\s))`, 'i');
function cutInner(clause) {
  let c = clause.replace(ASIDE, (m, inner) => (listTail(inner) ? '' : m));
  const at = AFTER.exec(c);
  if (at && listTail(c.slice(at.index + at[0].length))) {
    const end = /[.?!;]$/.exec(c)?.[0] ?? '';
    c = c.slice(0, at.index) + end;
  }
  return c;
}

// Every step a park's not-reached tails list, wherever each sits: its own clause, a bracketed aside, or
// after a comma or dash. Each tail ends at a closing bracket, a sentence's end mark or a line break. An
// item that asks for something ("so confirm the implementation") is a request, not a step, and is left out.
const TAIL_ANY = new RegExp(String.raw`(?:^|[\s(,;—–-])${MARKER}\s*(?:[:—–]|-\s)\s*([^\n]*?)(?=\)|[.?!](?:\s|$)|\n|$)`, 'gi');
export const notReached = (question) => [...String(question ?? '').matchAll(TAIL_ANY)]
  .flatMap((m) => tailItems(m[1]).filter(isStep));

// ---- desk's terms in plain words
// What each config §3 grant lets a worker do (test_park_words.mjs holds every config grant to a
// line here). needs-you words a row the config lacks with it too.
export const GRANT_WORDS = {
  'read-own-work': 'read your tickets and PRs',
  'read-local-git': 'read local git history',
  'read-others': "read other people's work",
  'read-slack-public': 'read public Slack channels',
  'read-figma': 'read Figma designs',
  'read-vercel': 'read Vercel',
  'read-confluence': 'read Confluence',
  'read-transcripts': 'read meeting transcripts',
  'read-calendar': 'read your calendar',
  'read-slack-own': 'read your Slack messages',
  'ask-peer-sessions': 'ask your other live Claude sessions what they did for you',
  'sentry-read': 'read Sentry issues',
  'investigator-run': 'start a Sentry investigator',
  'jira-close-own-merged': 'close tickets whose PR merged',
  'jira-close': 'close tickets',
  'jira-route': 'route tickets',
  'jira-others': "change other people's tickets",
  'pr-review-others': "review other people's PRs",
  'pr-request-review': 'request reviews',
  'merge-feedback-first': 'merge before review feedback is answered',
  'pr-conflict-unreviewed': 'resolve conflicts on unreviewed PRs',
  'pr-conflict-reviewed': 'resolve conflicts on reviewed PRs',
  'ci-protection': 'change CI protection',
  'gh-close-linked-issue': 'close linked GitHub issues',
  'gh-issue-close': 'close GitHub issues their merged PRs did not close',
  'gh-issue-create': 'create GitHub issues',
  'gh-issue-comment': 'comment on GitHub issues',
  'gh-issue-edit': 'edit GitHub issue bodies',
  'autopilot-workers': 'run at all',
  'autopilot-worker-mode': 'run in that permission mode',
  'autopilot-merge': 'merge PRs',
  'merge-hold-routine': 'merge a PR under a merge hold once its check passes',
  'autopilot-reclaim': 'reclaim stuck work',
  'worktree-remove': 'remove worktrees',
  'branch-delete': 'delete branches',
  'server-stop': 'stop servers',
  'skills-edit': 'edit skills',
  'slack-draft': 'draft Slack messages',
  'slack-send': 'send Slack messages',
  'merge-bypass': 'bypass merge rules',
  'others-prs': "change other people's PRs",
  'product-calls': 'make product calls',
  'legal-content': 'write legal content',
  'worker-dependency-install': 'install packages',
  'worker-local-services': 'start local services',
  'worker-screenshots': 'take screenshots',
  'worker-web-read': 'read web pages',
  'worker-workflow-dispatch': 'start GitHub workflows',
  'worker-preview-db': 'make a preview database for its PR',
  'git-commit': 'commit',
  'git-push': 'push',
  'git-force-with-lease': 'force-push',
  'pr-open': 'open a PR',
  'pr-edit': 'edit a PR',
  'pr-images': 'add screenshots to a PR',
  'pr-self-review-comment': 'post their review on a PR',
  'pr-reply': 'reply on a PR',
  'pr-ready': 'mark a PR ready',
  'pr-auto-merge': 'turn on auto-merge',
  'pr-merge-green': 'merge a green PR',
  'pr-update-branch': 'update a PR branch',
  'pr-close-superseded': 'close a superseded PR',
  'ci-rerun': 'rerun CI',
  'codex-review': 'run a Codex review',
  'opencode-go': 'send repo content to an OpenCode Go model',
  'vercel-token-pass': 'send repo content to a Vercel Token Pass model',
  'jira-comment': 'comment on the ticket',
  'jira-transition': 'move the ticket',
  'jira-edit': 'edit the ticket',
  'jira-create': 'create tickets',
  'jira-assign-self': 'assign the ticket',
  'staging-write': 'write to staging',
  'local-reindex': 'rebuild a shared index',
  'tests-shared-db': 'run tests on a shared database',
  'db-per-ticket': 'make a database',
  'db-clone-staging': 'copy the staging database',
  'vercel-env': 'change Vercel settings',
  'machine-reboot': 'reboot the machine',
  'batch-base-push': 'push the batch base',
  'autopilot-judgement': 'make product, design and wording calls',
  'accept-review-gaps': 'accept review gaps for you',
  'desk-file-findings': "file desk's own defects as issues",
  // The standing answers (standing.mjs): what desk may take for you without asking each time.
  'standing-merge': 'merge PRs without asking each time',
  'standing-undraft': 'mark PRs ready without asking each time',
  'standing-base-push': 'push the batch base without asking each time',
  'standing-ci-rerun': 'rerun CI without asking each time',
  'standing-upload': 'add screenshots to PRs without asking each time',
  'standing-prod-deploy': 'deploy to production',
  'standing-prod-migration': 'run a production migration',
};

// Edges a grant id or a desk word must not touch, so one inside a path, a branch or a package name
// ("fix/DS-604-requeue-parked", "@acme/worker-screenshots") is left alone.
const OPEN = String.raw`(?<![\w/.@-])`;
const CLOSE = String.raw`(?![\w/-])`;
// CLOSE, and no file extension either ("docs/AC1.md", "AC1-desktop.png"), while a full stop ends it.
const NAME_END = String.raw`(?![\w/-]|\.\w)`;
// A grant id as the worker writes it: optionally "config §3", optionally in quotes.
const grantRe = (key) => String.raw`(?:(?:the )?(?:config )?§3 )?["']?${key.replace(/[-]/g, '\\-')}["']?`;
// "… is not granted", "… is "no"", "… is "ask"", "… is not yes", "… is off".
const NOT_GRANTED = String.raw`\s+(?:is|was)\s+(?:not\s+granted|not\s+["']?yes["']?|["']?(?:no|ask|off|unset)["']?(?:\s+for\s+workers)?)(?:\s+in\s+(?:the|this repo's|your)\s+config)?`;
// Any §3-style grant id the config does not define either.
const ANY_GRANT = /(?:(?:the )?(?:config )?§3 )["']?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)["']?/g;

function grantsPlain(s) {
  let out = s, low = s.toLowerCase();
  for (const key of Object.keys(PERMISSION_KEYS)) {
    // Neither pattern matches a text without the id in it, and few texts name even one.
    if (!low.includes(key.toLowerCase())) continue;
    const words = GRANT_WORDS[key];
    out = out.replace(new RegExp(OPEN + grantRe(key) + NOT_GRANTED, 'gi'), words ? `workers can't ${words}` : 'your desk config does not allow it');
    out = out.replace(new RegExp(OPEN + grantRe(key) + CLOSE, 'gi'), words ? `the setting that lets workers ${words}` : 'a setting in your desk config');
    low = out.toLowerCase();
  }
  if (!low.includes('§3 ')) return out;
  return out.replace(new RegExp(ANY_GRANT.source + NOT_GRANTED, 'gi'), 'your desk config does not allow it')
    .replace(ANY_GRANT, 'a setting in your desk config');
}

// The stages of desk-ticket, as the step each one is. "Stage 2" is desk's; a lower-case "stage 2" is
// only when its name or "/9" follows, so "stage 2 of the migration" is the ticket's own.
const STAGES = { 0: 'triage', 1: 'branching', 2: 'investigation', 3: 'the build', 4: 'testing', '4b': 'self-review',
  5: 'screenshots', 6: 'tidy-up', 7: 'the PR', 8: 'the Jira update', 9: 'cleanup' };
const STAGE_NAMES = 'triage|branch|understand|implement|verify|self-review|evidence|hygiene|PR|Jira|jira|cleanup';
const stageWords = (m, n, b) => STAGES[`${n}${b}`] ?? 'a later step';

// Each internal term and its plain words, applied in order. Lane letters, stages and ACs are matched
// in desk's own case, so "lanes a driver sees" is a product's.
const TERMS = [
  [new RegExp(String.raw`\bStage\s+(\d)(b?)(?:\/9)?(?:\s+(?:${STAGE_NAMES})\b)?`, 'g'), stageWords],
  [new RegExp(String.raw`\bstage\s+(\d)(b?)(?:\/9(?:\s+(?:${STAGE_NAMES})\b)?|\s+(?:${STAGE_NAMES})\b)`, 'g'), stageWords],
  [/\b4b\s+self-review\b/g, 'self-review'],
  // AC numbers: a bracketed list says nothing the person needs, so it goes; otherwise the requirement.
  [/\s*\((?:AC\s?\d+(?:\s*(?:[–—/-]|to|,|and|&)\s*(?:AC\s?)?\d+)*)\)/g, ''],
  [new RegExp(String.raw`${OPEN}ACs?\s?\d+\s*(?:[–—-]|to)\s*(?:AC\s?)?\d+${NAME_END}`, 'g'), "the ticket's requirements"],
  [new RegExp(String.raw`${OPEN}AC\s?\d+(?:\s*(?:,|\/|and|&)\s*(?:AC\s?)?\d+)+${NAME_END}`, 'g'), "the ticket's requirements"],
  [new RegExp(String.raw`${OPEN}AC\s?\d+${NAME_END}`, 'g'), "one of the ticket's requirements"],
  [/\b[Ll]anes?\s+(?:C\s*\/\s*D|C or D|D or C)\b/g, 'plan- or design-first work'],
  [/\b[Ll]ane\s+C\b/g, 'plan-first work'],
  [/\b[Ll]ane\s+D\b/g, 'design-first work'],
  [/\b[Ll]anes?\s+(?:A\s*\/\s*B|A or B|[AB])\b/g, 'routine work'],
  [new RegExp(String.raw`${OPEN}a requeue${CLOSE}`, 'gi'), 'sending it back to a worker'],
  [new RegExp(String.raw`${OPEN}requeu(?:e|ing)\s+(it|this|them)\b`, 'gi'), (m, o) => `${/^requeuing/i.test(m) ? 'sending' : 'send'} ${o} back to a worker`],
  [new RegExp(String.raw`${OPEN}requeued${CLOSE}`, 'gi'), 'sent back to a worker'],
  [new RegExp(String.raw`${OPEN}requeu(?:e|ing)${CLOSE}`, 'gi'), (m) => (/^requeuing/i.test(m) ? 'sending it back to a worker' : 'send it back to a worker')],
  // "The spine" alone is the feature's acceptance specs (an epic plan drafts "the spine and owner
  // table"), not its check.
  [new RegExp(String.raw`${OPEN}the spine check${CLOSE}`, 'gi'), 'the acceptance-spec check'],
  [new RegExp(String.raw`${OPEN}the spine${CLOSE}`, 'gi'), 'the acceptance specs'],
  [new RegExp(String.raw`${OPEN}spine(?= (?:check|review|park))`, 'gi'), 'acceptance-spec'],
  // Any other config row: "§4 Package manager" is the config's Package manager.
  [/(?:\bconfig\s+)?§\s?\d+b?\s+/g, "the desk config's "],
  [/(?:\bconfig\s+)?§\s?\d+b?\b/g, 'the desk config'],
];

function proseTerms(s) {
  let out = grantsPlain(s);
  for (const [re, to] of TERMS) out = out.replace(re, to);
  return out.replace(/[ \t]+([,.;:?!])/g, '$1').replace(/\s{2,}/g, ' ');
}

// A code span holding only a grant id or a grant's value ("`staging-write` is `no`") is desk's term, not
// a command, so it is quoted instead and reworded with the prose.
const termSpan = (m, w) => (Object.hasOwn(PERMISSION_KEYS, w) || /^(?:yes|no|ask|off|unset)$/.test(w) ? `"${w}"` : m);

// A desk script run with its subcommand, written without backticks ("queue.mjs requeue DS-1", as the
// pass's own environment and wedged parks write it): a command, so its words are never reworded.
const BARE_COMMAND = String.raw`(?<![\w/.~-])[\w./~-]*\w\.(?:mjs|sh|py) [a-z][\w-]*(?: [A-Z][A-Z0-9]*-\d+)?`;

// The text in plain words, or the empty string for none. Other code spans, and bare desk commands,
// pass through as written.
export function plainTerms(text) {
  return String(text ?? '').replace(/`([a-z0-9-]+)`/g, termSpan).split(new RegExp(String.raw`(\`[^\`\n]*\`|${BARE_COMMAND})`))
    .map((part, i) => (i % 2 ? part : proseTerms(part))).join('').trim();
}

// A request for desk to add packages (dep-install.mjs), its JSON as the packages it names.
function installWords(question) {
  const p = hostActionPark(question);
  return p?.handler === INSTALL_ID && !p.error ? p.rest.replace(`host action ${INSTALL_ID}`, () => `its worker asks desk to add ${packagesText(p.params)}`) : String(question ?? '');
}

// Code spans are set aside while the tail is cut, so a command's own ". " or "(remaining steps: …)"
// is never taken for the park's.
export function parkWords(question) {
  const spans = [];
  const masked = installWords(question).replace(/\s+/g, ' ').trim().replace(/`[^`]*`/g, (m) => `\u0000${spans.push(m) - 1}\u0000`);
  const kept = parkClauses(masked).filter((c) => !listTail(c)).map(cutInner).join(' ');
  return plainTerms(kept.replace(/\u0000(\d+)\u0000/g, (m, i) => spans[Number(i)]));
}
