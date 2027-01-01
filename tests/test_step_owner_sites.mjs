// suite: every line, ask, push and needs-you item that puts a step to the person reads whose step it is, or says here why it is always theirs
// layer: L1
// covers: desk/bin/step-owner.mjs desk/bin/pass/causes.mjs desk/bin/asks.mjs desk/bin/desk-q-owner.mjs desk/bin/step-label.mjs
// Whose step it is (step-owner.mjs) is asked where each line, ask, push and item is made, so one that does not
// ask puts another person's step to the person and nothing else notices. This reads the source for every such
// place. Each either asks (ASKS) or is listed below with why it is the person's whoever has the ticket. A new
// one fails until it does one or the other, and so does an entry here that matches nothing any more.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
let fails = 0;
const t = (name, got, want) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'FAIL'} ${name}: ${g}${g === w ? '' : ` (want ${w})`}`);
};

const QUEUE = 'a command on this batch\'s queue or its workers, which nobody else runs';
const MACHINE = 'this computer, its config, its logins or its files';
const BASE = 'the batch\'s own base, gate or PR, which no ticket\'s assignee has';
const GAP = 'accepting a review gap, which only the person running the batch does';
const HERE = 'says a cause for a caller: whose step it is, is asked there or was already';

// ---- the source, as the places that put a step to the person ----------------------------------------
const code = (text) => text.split('\n').map((l, i) => ({ n: i + 1, l })).filter(({ l }) => !/^\s*\/\//.test(l));
// A pass line said with a cause of the person's (pass/causes.mjs), but not one whose owner is looked up.
const LOOKS_UP = /\b(?:stepOn|stepWait|whoseStep|whoseKey|stepCause|ownedCause|causeOf)\b/;
const saidLines = (text) => code(text).filter(({ l }) => /'(?:step|answer|grant)'/.test(l) && !LOOKS_UP.test(l));
// An ask recorded without the ticket whose step it is.
const askLines = (text) => code(text).filter(({ l }) => /\baddAsk\(/.test(l) && !/\bon: /.test(l) && !/^export function addAsk/.test(l));
// A push the pass sends.
const pushLines = (text) => code(text).filter(({ l }) => /type: 'push'|\b\w*[pP]ush\.push\(/.test(l) && !/\bisTheirs\(|\bheldWait\b|!whose\b/.test(l));
// A top-level function of needs-you's making an item, but not one that hands it to its owner.
const HANDS = /\bSO\.hand(?:Item|Ask|ed)\(/;
const itemMakers = (text) => text.split(/^(?=(?:export )?(?:async )?(?:const|function) \w)/m)
  .map((x) => ({ name: /^(?:export )?(?:async )?(?:const|function) (\w+)/.exec(x)?.[1], x }))
  .filter(({ name, x }) => name && /\{ kind: (?:'|[A-Z_]+\b)/.test(x) && !HANDS.test(x)).map(({ name }) => ({ l: `function ${name}(`, n: name }));

// A line of code whose words put something to the person ("for you", "the person's step"), but not one that
// names an owner it looked up. A comment, whole or at a line's end, says nothing to anyone.
const PUTS = /\bonly you\b|\bagreed with you\b|\bfor (?:you|the person)\b|\byours\b|\bneeds? your?\b|\bwait(?:s|ing)? (?:on|for) (?:you|the person)\b|\b(?:the person's|your) (?:own |input )?(?:step|merge)\b|\bis the person's\b|\bto the person\b|\bthe person (?:pushes|merges|approves|answers|takes)\b/i;
const NAMES = /\b(?:who|whose|owner|other)\b|\bownedCause\b/;
const wordLines = (text) => text.split('\n').map((l, i) => ({ n: i + 1, l: l.replace(/(?:^|\s)(?:\/\/|#) .*$/, '') })).filter(({ l }) => PUTS.test(l) && !NAMES.test(l));

// The places in `files` ({ path: text }) `find` gives that `known` ({ path: [[words, why]] }) does not list, and
// the entries of `known` that match none.
function unlisted(files, find, known) {
  const missing = [], gone = [];
  for (const [path, text] of Object.entries(files)) {
    const found = find(text), entries = known[path] ?? [];
    missing.push(...found.filter(({ l }) => !entries.some(([words]) => l.includes(words))).map(({ n, l }) => `${path}:${n} ${l.trim().slice(0, 110)}`));
    gone.push(...entries.filter(([words]) => !found.some(({ l }) => l.includes(words))).map(([words]) => `${path}: ${words}`));
  }
  gone.push(...Object.keys(known).filter((p) => !(p in files)));
  return { missing, gone };
}

// ---- why each of the rest is the person's -----------------------------------------------------------
const LINES = {
  'pass.mjs': [
    [': LEVERS — ', MACHINE], ['not-now register: unreadable', MACHINE], ['unreadable ${u.what}', QUEUE], ['unreadable AUTOPILOT_DISPUTE', QUEUE], ["sayWait('step', unparsed)", MACHINE],
    ['HOST_ACTIONS.unparsed', MACHINE], ['waits on the person accepting review gaps', GAP], ['but the PR does not show it from', GAP],
    ['its push was refused at', HERE], ["cause: 'grant' };", HERE], ["return { why: r.why, cause: 'step' };", HERE],
    ['queued beside its triage record and never admitted', QUEUE], ['no idle claim is released until it is fixed', MACHINE], ['cloud sessions: none starts this pass', MACHINE], ["wait: (l) => sayWait('step', l)", BASE],
    ['could not be put on watch for a push', QUEUE], ['after it was recorded abandoned could not be recorded', QUEUE], ['function holdForTalk(', QUEUE], ['const worktreeHold = ', QUEUE], ['const pushCause = ', QUEUE],
    ['so the pass does not push them', QUEUE], ['function scanTranscript(', MACHINE], ['cloud sessions: what was ended could not be recorded', MACHINE], ['was not pushed to the PR', QUEUE],
    ['HELD — ${badLabelText(', QUEUE], ['${admitWords(w.admit)}', QUEUE], ['${admitWords(admit)}', QUEUE], ['RELEASE DUE', QUEUE], ['HELD — ${bareHoldText(', QUEUE], ['stoppedHold(t)', QUEUE], [': CYCLE — ', QUEUE], [': FAILED (', QUEUE],
    ['PROMOTION PR: #${n} is red: ', BASE], ['its check try ${c.fix.try}', BASE], ['read its worker as hung', QUEUE], ['stopped its hung worker', QUEUE],
  ],
  'pass/advance.mjs': [['screenshots for PR #${prNo} are in', MACHINE]],
  'pass/base-gate.mjs': [
    ['the last slice is ', BASE], ['cannot merge into ${BASE}', BASE], ['BASE GATE: waits on', BASE], ['has no promotion PR to mark ready', BASE], ['is still draft', BASE], ["s.conflict.said ? out(line) : waiting('step', line)", BASE],
    ['`BASE GATE: ${f}`', BASE], ['BASE GATE: failed on', BASE], ["if (line) acts.push(waiting('step', line))", BASE], ['s.repairWait', BASE],
  ],
  'pass/batch-base.mjs': [['s.sliceBad)', MACHINE], ['s.mainFirstBad)', MACHINE], ['function* blocked(', BASE], ['base worktree: ', BASE], ['yield* blocked(held', BASE], ['main first: syncing', BASE]],
  'pass/causes.mjs': [],
  'pass/cloud-advance.mjs': [['screenshots for PR #${pr.number} are in', MACHINE]],
  'pass/deadlines.mjs': [["actions: [waitOn(t.key, 'step', line)", QUEUE]],
  'pass/evidence-failures.mjs': [['fail the same way and wait on this', BASE]],
  'pass/fix-tries-run.mjs': [['${apart ? c.beside.base : ','the base\'s red alone, or beside it only what stepCause read as the person\'s'], ['a worker on the PR posts the verdict again', GAP], ["own === 'step' ? 'answer' : own", HERE]],
  'pass/fix-tries.mjs': [['OUTAGE — ', BASE], ["if (line) yield waitOn(null, 'step', line)", BASE]],
  'pass/pr-unread.mjs': [['PR UNREAD — ', MACHINE]],
  'pass/promotion-pr.mjs': [
    ['was closed without merging', BASE], ['stays draft: ${step.why}', BASE], ['has a clean review at its head, but config', BASE], [': ${why}. Review it yourself', BASE], ['is back in draft', BASE], ['but no merge driver merges it', BASE],
    ["waiting(s.approval ?? 'step'", HERE], ['no merge driver is running to merge it', BASE],
  ],
  'pass/reconcile.mjs': [['its worktree ${d.path} is kept', MACHINE], ["type: 'failed', key: t.key, cause: 'step'", QUEUE]],
  'pass/repair-superseded.mjs': [['its worker left a fix while', BASE], ["'s body does not say its check is flaky yet", BASE]],
  'pass/report.mjs': [["waitOn(key ?? null, 'step', l)", QUEUE]],
  'pass/shared.mjs': [],
  'pass/spawn-loop.mjs': [['may still push to', QUEUE]],
  'pass/start-basefix.mjs': [['its last session is not known to have ended', MACHINE]],
  'pass/start-cloud.mjs': [['since ${desk.why}. It stays queued', MACHINE], ['adapter to be qualified', MACHINE]],
  'pass/start-local.mjs': [['but its session is not known to have ended', MACHINE], ['its fixtures could not be copied', MACHINE], ['fixture ${name} was not copied', MACHINE], ['Decisions were not compared', MACHINE], ["talkCause = 'step'", QUEUE]],
  'pass/talk-holds.mjs': [["cause = 'step'", QUEUE], ['function claimCause(', QUEUE]],
  'pass/tracker-done.mjs': [['config §4 Done state is not set', MACHINE]],
  'pass/unblock.mjs': [['moving it there was refused', QUEUE]],
  'pass/undraft-run.mjs': [[': GATE — ', MACHINE]],
  'pass/undraft.mjs': [['HELD — PR #${n} stays draft: ${hold.why}', QUEUE], ['stays draft, and its hold is over', QUEUE]],
};
const ADMIT = 'admitting a ticket to a batch, or starting its session, which only the person does';
const TEXT = 'its words are read for the credentials they need when it is listed (handAsk)';
const ASKS = {
  'base-quarantine.mjs': [["kind: 'security'", MACHINE]],
  'candidates.mjs': [['add: (text, keys)', ADMIT], ['ask = (text, key)', ADMIT]],
  'covered.mjs': [['COVERED_CHOICES', ADMIT]],
  'dependabot.mjs': [['choice, contract', 'a merge only the person allows, of a PR no ticket owns']],
  'design-migrate.mjs': [['c.contract', TEXT]],
  'desk-findings.mjs': [['addAsk(repoState, text)', MACHINE], ['until: [key]', ADMIT]],
  'drift-asks.mjs': [["settles: 'drift'", MACHINE]],
  'gate-reviewer.mjs': [["settles: 'reviewer', login, contract", MACHINE], ['repairAsk(', MACHINE]],
  'intake.mjs': [['could not join batch', ADMIT], ['start /desk-autopilot', ADMIT]],
  'maintenance.mjs': [['addAsk(state, text, +at)', MACHINE]],
  'narrowed-rows.mjs': [['addAsk(state, text, now, {', MACHINE]],
  'needs-you.mjs': [['addAsk(r.stateDir, what, now', TEXT]],
  'pass.mjs': [['addAsk(E.repoStateOf(STATE), text);', BASE], ['function scanTranscript(', MACHINE], ['ENV_HOLD.ask', MACHINE], ["until: [key], settles: 'admit'", ADMIT], ['ask: (text) => addAsk(E.repoStateOf(STATE), text),', 'filing a follow-up under a §3 grant the person holds'], ['...keptPark(a, ', 'fills in the PR of an ask already on the list: it raises none, and leaves whose step it is as recorded']],
  'phase-gate.mjs': [['addAsk(state, text, now, { contract', ADMIT]],
  'promises.mjs': [["settles: 'promise'", MACHINE]],
  'queue.mjs': [['Close PR #${original.number}', 'closing another author\'s PR, which the person approves']],
  'release-watch.mjs': [['addAsk(state, text, now)', MACHINE]],
  'roadmap-sync.mjs': [['Roadmap: ${words}', MACHINE], ['measures table', MACHINE]],
  'tmp-sweep.mjs': [["settles: 'tmpfs'", MACHINE]],
  'unblock-backlog.mjs': [["settles: 'admit', contract", ADMIT]],
};
const ENDED = 'a check its `end` just read as the person\'s: one with another owner is pushed to nobody';
const PUSHES = {
  'pass.mjs': [
    ['claimPush.push({ key: `claim:${E.repoSlug()}:${t.key}', 'news that a worker has the ticket again, no step'], ['dbDown.push', MACHINE], ['push: (a) => push.push(a.push)', HERE], ['if (u) push.push(u.push)', 'promoting to production, which the person decides for the repo'],
    ['...HEALTH.push, ...claimPush, ...uploadPush(', HERE], ['...CHECK_CLAIMS.push', HERE], ['MAINT.push', MACHINE], ['ENV_PUSH', MACHINE], ['stall.push', MACHINE],
  ],
  'pass/check-claims.mjs': [['key: `claim:${slug}:', ENDED], ['key: `claim-lapsed:${slug}:', ENDED]],
};
const REPO = 'the repo\'s default branch or its production, which no ticket\'s assignee has';
const ITEMS = {
  'needs-you-checkpoint.mjs': [['checkpointItem(', 'handed on by needs-you.mjs itemOf, through itemFor, its only caller']],
  'needs-you-draft.mjs': [['heldItem(', 'handed on by needs-you.mjs itemOf, through itemFor, its only caller']],
  'needs-you-logins.mjs': [['signinItems(', MACHINE], ['trustItem(', MACHINE], ['loginOwnerItem(', MACHINE], ['codexCliItem(', MACHINE], ['codexRefusedItem(', MACHINE], ['codexFallbackItem(', MACHINE],['triageRouteItem(', MACHINE], ['admissionPairItem(', MACHINE], ['routeHoldItem(', MACHINE],['codexStopItem(', MACHINE]],
  'needs-you-models.mjs': [['newModel(', 'for information: no step'], ['scoresDue(', MACHINE]],
  'needs-you-outage.mjs': [['outageHoldItems(', MACHINE]],
  'needs-you-promotion.mjs': [['promotionItems(', BASE], ['epicReviewItems(', BASE]],
  'needs-you-runners.mjs': [['runnerItem(', MACHINE]],
  'needs-you-ticketless.mjs': [['ticketlessItems(', 'a PR no ticket owns, under the person\'s account'], ['housekeepingItems(', 'PRs desk opened under the person\'s account, which no ticket owns']],
  'needs-you-unblock.mjs': [['stopItems(', 'handed on by needs-you.mjs unblockStops, its only caller']],
  'needs-you-uploads.mjs': [['pageItems(', MACHINE], ['faultItems(', MACHINE]],
  'needs-you-waiting.mjs': [['reminderItems(', 'a message in the person\'s name, which only they send']],
  'needs-you.mjs': [
    ['unsetItem(', MACHINE], ['gapItem(', MACHINE], ['artifactsItem(', 'only the person\'s own: collect lists one handed to its assignee on its own row'], ['templatesItem(', MACHINE], ['noPrItem(', QUEUE],
    ['planFirstItems(', 'only the person\'s own: planFirstHeld leaves another person\'s to its own row'], ['followItem(', 'handed on by ownedFollow, which makes every one'], ['itemFor(', 'handed on by itemOf, its only caller'],
    ['prodGateItems(', BASE], ['standingPromotionItems(', REPO], ['baseRedItems(', REPO], ['baseNoCiItems(', REPO], ['repairWaitItems(', REPO],
    ['duplicateItem(', QUEUE], ['unpromotedItem(', QUEUE], ['reviewerItems(', MACHINE], ['macosWaitItems(', MACHINE], ['leaseTrialItems(', MACHINE], ['proposalItems(', 'the priority of the person\'s own queue'],
    ['ciRedItems(', 'an issue assigned to the person'], ['othersPrItems(', 'for information: no step'], ['cloudItems(', MACHINE], ['routedItems(', 'names who it was routed to'],
    ['stalledItems(', QUEUE], ['repoStalledItems(', QUEUE], ['personHoldItems(', MACHINE], ['deadRootItems(', QUEUE],
  ],
  'desk-q-owner.mjs': [['stalledItem(', QUEUE]],
};
// The scripts whose lines about a ticket the person reads. Not fix-tries.mjs, whose words are nearly all a worker's briefing.
const WORDED = ['answer.mjs', 'batch-state.mjs', 'codex-attempt.mjs', 'dispute-judge.mjs', 'intake.mjs', 'link-requests.mjs', 'merge-driver.sh', 'needs-you.mjs', 'needs-you-moving.mjs', 'needs-you-promotion.mjs', 'needs-you-ticketless.mjs', 'needs-you-waiting.mjs', 'new-holds.mjs', 'plan-batch.mjs',
  'queue.mjs', 'recorded-answers.mjs', 'step-label.mjs', 'step-owner.mjs', 'stuck-time.mjs', 'supervisor.mjs', 'undraft.mjs'];
const TOTAL = 'heads or counts a list each of whose lines was looked up';
const WORKER = 'words to a worker, not the person';
const BATCH_PR = 'the promotion or epic PR, which no ticket\'s assignee has';
const GAPS = 'review gaps, which only the person settles, whoever has the ticket (step-owner.mjs onlyMine)';
const VARIABLE = 'a variable\'s name, which nothing shows';
const NO_TICKET = 'a PR no ticket owns, under the person\'s account';
const REPLY = 'a reply to the person on what they just recorded';
const PLAN = 'a plan of the person\'s own tickets: one assigned to someone else is left out of it';
const WORDS = {
  'pass.mjs': [['Change no acceptance spec you do not own', WORKER], ["'leave the gap to the person'", GAP], ['waits on the person accepting review gaps', GAP], ['listed under Taken for you', TOTAL], ['PROMOTION PR: #${n} is red: ', BATCH_PR]],
  'pass/base-gate.mjs': [['Promotion PR #${g.pr} is ready for review', BATCH_PR]],
  'pass/causes.mjs': [['yoursText = ', HERE], ['(yours: its cause', HERE], ['a pass report line was said with the cause', HERE]],
  'pass/check-claims.mjs': [['${c.item} is yours again: ', ENDED], ["'are'} yours again: ", ENDED]],
  'pass/follow-fixes.mjs': [['desk: a check that failed after its merge goes to a worker as a Bug', WORKER]],
  'pass/host-actions-run.mjs': [['const LEAD = ', 'a pattern a worker\'s park is read with, which nothing shows']],
  'pass/promotion-pr.mjs': [['no merge driver merges it', BATCH_PR]],
  'pass/reconcile.mjs': [['|yours`, key: t.key', 'an id, which nothing shows']],
  'pass/report.mjs': [['WAITING ON YOU:', TOTAL], ['waiting, nothing for you to do', TOTAL], ['item(s) need you', TOTAL], ["const urgent = id !== 'epic'", BATCH_PR], ['NOTIFY: nothing needs you', TOTAL], ['to archive its cloud PR', MACHINE]],
  'pass/route-steps.mjs': [['left parked for you', 'a ticket just read as assigned to the person (`mine`)'], ['its gaps are yours again', 'a ticket just assigned back to the person']],
  'pass/start-basefix.mjs': [['it goes to the person', BASE]],
  'pass/start-local.mjs': [['Your merge is held, not your build', WORKER]],
  'pass/ticketless-prs.mjs': [['no ticket owns it', 'a PR no ticket owns, under the person\'s account']],
  'merge-driver.sh': [["for the person's instruction", 'an instruction the person gave'], ["the person's merge or leave on ask", 'a Dependabot PR no ticket owns']],
  'needs-you.mjs': [
    ['only you can accept: ', GAPS], ['only you can settle: ', GAPS], ['const yours = [settleYours', GAPS], ['code review left ${yours}', GAPS], ['It also left ${yours}', GAPS], ['DR.unreadableStuck(', GAPS],
    ["yours = str.endsWith('+yours')", VARIABLE], ['str.length - yours.length', VARIABLE], ['}${yours}`;', VARIABLE], ["? '+yours' : ''", VARIABLE], ['${yours(o)}', VARIABLE],
    ['The queue commands here are yours', QUEUE], ['const ASK_USAGE', 'a command\'s usage'],
    ['desk-env subscription set ${r.slug} for you', MACHINE], ['unused for you and shows', MACHINE], ['not yours to queue here', QUEUE], ["['done', 'only you can do this step; once you have", QUEUE],
    ['admitting a ticket is yours', ADMIT], ['nothing for you to do', TOTAL], ['Nothing needs you', TOTAL], ['yours was not saved', REPLY], ['yours is saved in its briefing', REPLY], ['once your step shows', REPLY],
  ],
  'needs-you-waiting.mjs': [['yours again once they answer on the ticket', 'a ticket the pass assigns back to the person once they answer']],
  'needs-you-promotion.mjs': [['merging it stays yours', BATCH_PR]],
  'needs-you-ticketless.mjs': [['it is yours again once the review', NO_TICKET], ['is yours to merge or close', NO_TICKET]],
  'step-label.mjs': [['id_as: ', 'an id, which nothing shows']],
  'step-owner.mjs': [["'your'} step ${k}", HERE], ['its approval is not yours to give', HERE], ['`Its approval is not yours to give: ${i.askNext}`', HERE], ["is ${o.name}'s step, not yours: ${o.why}`;", HERE]],
  'plan-batch.mjs': [['your input step: the build reads', PLAN], ['NOT YOURS', PLAN], ['  ! your step: ', PLAN], ['YOUR STEPS (', PLAN]],
  'queue.mjs': [["closing someone else's PR is yours", 'closing another author\'s PR, which the person approves'], ['it is yours to approve', 'closing another author\'s PR, which the person approves'], ['with no ticket, no worker takes it', 'a PR no ticket owns, under the person\'s account']],
  'recorded-answers.mjs': [['never takes for you', 'why desk takes no default, on an answer the person gave']],
  'supervisor.mjs': [['green PRs wait for you', TOTAL]],
};

// ---- the checks -------------------------------------------------------------------------------------
const read = (paths) => Object.fromEntries(paths.map((p) => [p, readFileSync(join(BIN, p), 'utf8')]));
const mjs = (dir) => readdirSync(join(BIN, dir)).filter((f) => f.endsWith('.mjs')).map((f) => (dir ? `${dir}/${f}` : f)).sort();
const passFiles = read(['pass.mjs', ...mjs('pass')]);
const HOW = 'read whose step it is where it is made (step-owner.mjs: stepOn, stepWait, whoseStep, whoseKey; an ask\'s `on`; handItem), or list it in this suite with why it is always the person\'s';
for (const [what, files, find, known] of [
  ['pass line', passFiles, saidLines, LINES],
  ['ask', read(mjs('')), askLines, ASKS],
  ['push', passFiles, pushLines, PUSHES],
  ['needs-you item', read([...mjs('').filter((f) => f.startsWith('needs-you')), 'desk-q-owner.mjs']), itemMakers, ITEMS],
  // One class of site a file: the pass's report, the supervisor's log, the merge driver's, and the lines the
  // Queue's head, the digest, a plan, an intake and a queue command print.
  ['line that says in words it is', { ...passFiles, ...read(WORDED) }, wordLines, WORDS],
]) {
  const { missing, gone } = unlisted(files, find, known);
  t(`DS-1861 AC2 every ${what} put to the person reads whose step it is, or is listed as always theirs`, missing, []);
  t(`DS-1861 no ${what} is listed that is not there any more`, gone, []);
  if (missing.length) console.log(`     ${HOW}`);
}

// ---- each check can fail: one new place of each kind, and an entry whose place has gone ---------------
const one = (find, text, known = {}) => { const r = unlisted({ 'x.mjs': text }, find, known); return [r.missing.length, r.gone.length]; };
t('DS-1861 AC4 a line on a ticket said with a fixed cause fails, and one that looks its owner up or is a comment does not',
  [one(saidLines, "sayWait('step', `${t.key}: merge it`);"), one(saidLines, "yield waitOn(t.key, 'grant', line);"), one(saidLines, "sayWait(whoseStep(t, 'answer'), line);"), one(saidLines, "// sayWait('step', line)")], [[1, 0], [1, 0], [0, 0], [0, 0]]);
t('DS-1861 AC4 so does an ask that names no ticket, a push, and an item handed to no one',
  [one(askLines, 'addAsk(dir, `close ${key}`, now);'), one(askLines, 'addAsk(dir, text, now, { on: key });'), one(pushLines, "acts.push({ type: 'push', push: p });"), one(itemMakers, "function xItem(t) {\n  return { kind: 'x', need };\n}\n"), one(itemMakers, "function xItem(t) {\n  return SO.handItem({ kind: 'x', need }, o);\n}\n")],
  [[1, 0], [0, 0], [1, 0], [1, 0], [0, 0]]);
t('DS-1861 AC2 a line that says a ticket is the person\'s fails, in each class of site the reviews found one',
  ["report.clears.push(`${t.key}: recorded as none, for the person: ${why}`);", "yield say(t.key, 'clears', `${t.key}: left for the person`);", "`Reply ${UNDO} to put it back as yours.`", "isHeld(t) ? 'held' : 'parked for you';",
    'log "#$1 looks wedged; the person pushes a new commit"', "log \"#$n HELD until the person's step $steps is Done\""].map((l) => one(wordLines, l)[0]), Array(6).fill(1));
t('DS-1861 AC2 one that names an owner it looked up does not, nor a comment',
  ["`parked for ${owner(t) ?? 'you'}: yours`", "whose ? `as ${whose.who}'s` : 'for you'", '  # left for the person', 'const x = 1; // it is yours'].map((l) => one(wordLines, l)[0]), [0, 0, 0, 0]);
t('DS-1861 AC4 a listed place passes, and its entry fails once the place is gone', [one(saidLines, "sayWait('step', 'config');", { 'x.mjs': [["'config'", 'x']] }), one(saidLines, '', { 'x.mjs': [["'config'", 'x']] })], [[0, 0], [0, 1]]);

console.log(fails ?`\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
