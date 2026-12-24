// suite: every line, ask, push and needs-you item that puts a step to the person reads whose step it is, or says here why it is always theirs
// layer: L2
// covers: desk/bin/step-owner.mjs desk/bin/pass/causes.mjs desk/bin/asks.mjs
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
    ['host actions: none run this pass', MACHINE], ['waits on the person accepting review gaps', GAP], ['but the PR does not show it from', GAP],
    ['its push was refused at', HERE], ["cause: 'grant' };", HERE], ["return { why: r.why, cause: 'step' };", HERE],
    ['queued beside its triage record and never admitted', QUEUE], ['no claim is released until it is fixed', MACHINE], ['cloud sessions: none starts this pass', MACHINE], ["wait: (l) => sayWait('step', l)", BASE],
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
  'pass/promotion-pr.mjs': [
    ['was closed without merging', BASE], ['stays draft: ${step.why}', BASE], ['has a clean review at its head, but config', BASE], ['stays draft: ${c.why}. Review it yourself', BASE], ['is back in draft', BASE], ['but no merge driver merges it', BASE],
    ["waiting(s.approval ?? 'step'", HERE], ['no merge driver is running to merge it', BASE],
  ],
  'pass/reconcile.mjs': [['its worktree ${d.path} is kept', MACHINE], ["type: 'failed', key: t.key, cause: 'step'", QUEUE]],
  'pass/repair-superseded.mjs': [['its worker left a fix while', BASE]],
  'pass/report.mjs': [["waitOn(key ?? null, 'step', l)", QUEUE]],
  'pass/shared.mjs': [],
  'pass/spawn-loop.mjs': [['may still push to', QUEUE]],
  'pass/start-cloud.mjs': [['since its ${past} and new work starts on login', MACHINE], ['since ${desk.why}. It stays queued', MACHINE], ['adapter to be qualified', MACHINE]],
  'pass/start-local.mjs': [['its fixtures could not be copied', MACHINE], ['fixture ${name} was not copied', MACHINE], ['Decisions were not compared', MACHINE], ["talkCause = 'step'", QUEUE]],
  'pass/talk-holds.mjs': [["cause = 'step'", QUEUE], ['function claimCause(', QUEUE]],
  'pass/tracker-done.mjs': [['config §4 Done state is not set', MACHINE]],
  'pass/unblock.mjs': [['moving it there was refused', QUEUE]],
  'pass/undraft-run.mjs': [[': GATE — ', MACHINE], ["catch { return 'step'; }", HERE]],
  'pass/undraft.mjs': [['HELD — PR #${n} stays draft: ${hold.why}', QUEUE]],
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
  'needs-you.mjs': [['addAsk(r.stateDir, what, now', TEXT]],
  'pass.mjs': [['addAsk(E.repoStateOf(STATE), text);', BASE], ['function scanTranscript(', MACHINE], ['ENV_HOLD.ask', MACHINE], ["until: [key], settles: 'admit'", ADMIT], ['ask: (text) => addAsk(E.repoStateOf(STATE), text),', 'filing a follow-up under a §3 grant the person holds']],
  'phase-gate.mjs': [['addAsk(state, text, now, { contract', ADMIT]],
  'promises.mjs': [["settles: 'promise'", MACHINE]],
  'queue.mjs': [['Close PR #${original.number}', 'closing another author\'s PR, which the person approves']],
  'release-watch.mjs': [['addAsk(state, text, now)', MACHINE]],
  'roadmap-sync.mjs': [['Roadmap: ${words}', MACHINE], ['measures table', MACHINE]],
  'tmp-sweep.mjs': [["settles: 'tmpfs'", MACHINE]],
};
const PUSHES = {
  'pass.mjs': [
    ['claimPush.push({ key: `claim:${E.repoSlug()}:${t.key}', 'news that a worker has the ticket again, no step'], ['dbDown.push', MACHINE], ['push: (a) => push.push(a.push)', HERE], ['if (u) push.push(u.push)', 'promoting to production, which the person decides for the repo'],
    ['...HEALTH.push, ...claimPush, ...uploadPush(', HERE], ['MAINT.push', MACHINE], ['ENV_PUSH', MACHINE], ['stall.push', MACHINE],
  ],
};
const REPO = 'the repo\'s default branch or its production, which no ticket\'s assignee has';
const ITEMS = {
  'needs-you-logins.mjs': [['signinItems(', MACHINE], ['trustItem(', MACHINE]],
  'needs-you-uploads.mjs': [['pageItems(', MACHINE], ['faultItems(', MACHINE]],
  'needs-you.mjs': [
    ['unsetItem(', MACHINE], ['gapItem(', MACHINE], ['artifactsItem(', 'a design only the person\'s session can read'], ['templatesItem(', MACHINE], ['noPrItem(', QUEUE],
    ['planFirstItems(', 'only the person\'s own: planFirstHeld leaves another person\'s to its own row'], ['followItem(', 'handed on by ownedFollow, which makes every one'], ['itemFor(', 'handed on by itemOf, its only caller'],
    ['promotionItems(', BASE], ['prodGateItems(', BASE], ['standingPromotionItems(', REPO], ['baseRedItems(', REPO], ['baseNoCiItems(', REPO], ['repairWaitItems(', REPO], ['offlineRunnerItems(', MACHINE],
    ['duplicateItem(', QUEUE], ['unpromotedItem(', QUEUE], ['reviewerItems(', MACHINE], ['macosWaitItems(', MACHINE], ['leaseTrialItems(', MACHINE], ['proposalItems(', 'the priority of the person\'s own queue'],
    ['ciRedItems(', 'an issue assigned to the person'], ['ticketlessItems(', 'a PR no ticket owns, under the person\'s account'], ['othersPrItems(', 'for information: no step'], ['cloudItems(', MACHINE], ['routedItems(', 'names who it was routed to'],
    ['stalledItems(', QUEUE], ['repoStalledItems(', QUEUE], ['personHoldItems(', MACHINE], ['deadRootItems(', QUEUE],
  ],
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
  ['needs-you item', read(mjs('').filter((f) => f.startsWith('needs-you'))), itemMakers, ITEMS],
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
t('DS-1861 AC4 a listed place passes, and its entry fails once the place is gone', [one(saidLines, "sayWait('step', 'config');", { 'x.mjs': [["'config'", 'x']] }), one(saidLines, '', { 'x.mjs': [["'config'", 'x']] })], [[0, 0], [0, 1]]);

console.log(fails ?`\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
