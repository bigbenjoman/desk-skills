// suite: pass report causes: every waiting line names a cause from a closed list, which picks its list
// layer: L1
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES, causedReport, listOf, reportAction, saidCause, yoursText, unknownFindings } from '../desk/bin/pass/causes.mjs';
import { decideReportLines } from '../desk/bin/pass/report.mjs';
import { stepOn, stepWait } from '../desk/bin/pass/shared.mjs';
import { passSource } from './static_checks.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const fresh = () => causedReport({ waiting: [], waits: [] });
const PERSON_CAUSES = Object.keys(CAUSES).filter((c) => CAUSES[c].whose === 'person');
const NOBODY_CAUSES = Object.keys(CAUSES).filter((c) => CAUSES[c].whose === 'nobody');

// ---- AC1: the closed list
t('DS-1192 AC1 the list is closed: three person causes and eight nobody causes, each one whose',
  j([PERSON_CAUSES, NOBODY_CAUSES]), j([['step', 'answer', 'grant'], ['timer', 'slot', 'priority', 'test-lock', 'usage-reset', 'rerun', 'handoff', 'others-step']]));
t('DS-1192 AC1 the list cannot be added to at run time', Object.isFrozen(CAUSES), true);
{
  const r = fresh();
  r.say('slot', 'A-1: waits for a slot');
  t('DS-1192 AC1 a line said is kept with its cause and the list it went on', j(r.causes), j([{ list: 'waits', cause: 'slot', line: 'A-1: waits for a slot' }]));
}

// ---- AC2: a timer, slot, priority, test lock, usage reset, outage re-run or pending handoff waits on nobody
for (const c of NOBODY_CAUSES) {
  const r = fresh();
  r.say(c, `X-1: ${c}`);
  t(`DS-1192 AC2 a ${c} line is listed as waiting on nobody, never under WAITING ON YOU`, j([r.waiting, r.waits, r.unknownCauses]), j([[], [`X-1: ${c}`], []]));
}

// ---- AC3: a person step, an answer or a §3 grant is the person's
for (const c of PERSON_CAUSES) {
  const r = fresh();
  r.say(c, `X-1: ${c}`);
  t(`DS-1192 AC3 a ${c} line is listed under WAITING ON YOU`, j([r.waiting, r.waits]), j([[`X-1: ${c}`], []]));
}

// ---- AC4: a cause outside the list goes to the person, and is a desk finding naming it
{
  const r = fresh();
  r.say('lunch', 'X-1: waits on lunch');
  r.say('lunch', 'X-2: waits on lunch too');
  r.say(undefined, 'X-3: named no cause');
  t('DS-1192 AC4 a cause outside the list, or none, is listed under WAITING ON YOU', j([r.waiting, r.waits]), j([['X-1: waits on lunch', 'X-2: waits on lunch too', 'X-3: named no cause'], []]));
  const f = unknownFindings(r, '2026-11-30T00:00:00Z');
  t('DS-1192 AC4 one desk finding per unknown cause, each naming it', j(f.map((x) => [x.source, /"lunch"|null/.exec(x.what)?.[0]])), j([['pass', '"lunch"'], ['pass', 'null']]));
  t('DS-1192 AC4 the finding is the same on the next pass, so the log keeps it once', unknownFindings(r, '2026-12-01T00:00:00Z')[0].id, f[0].id);
  const other = fresh();
  other.say('lunch', 'Y-9: a different ticket says lunch first');
  t('DS-1192 AC4 and the same when another ticket\'s line says the cause first', unknownFindings(other, '2026-12-01T00:00:00Z')[0].id, f[0].id);
  t('DS-1192 AC4 the line says its cause is not on the list', yoursText('lunch'), '(yours: its cause "lunch" is not on desk\'s list, so it is shown to you)');
  t('DS-1192 AC4 a known cause lists nothing to log', unknownFindings(fresh()).length, 0);
}

// ---- the report says why each WAITING ON YOU line is the person's
{
  const r = fresh();
  r.say('grant', 'G-1: config §3 pr-images is "ask"');
  r.say('timer', 'T-1: waits on its session');
  const acts = decideReportLines({ tickets: {}, now: 0, report: { ...r, advanced: [], parked: [], recovered: [], clears: [], inputs: [], putOff: [] }, drift: [], answerBin: 'answer.mjs', base: null, source: 'main',
    overrides: [], overridesSeen: [], reviewClash: null, reviewSeen: '', blocked: [], heldBack: [], resumeRows: [], register: { ok: true, entries: new Map() }, askedAgain: [] });
  const outs = acts.filter((a) => a.type === 'out').map((a) => a.line);
  t('DS-1192 each WAITING ON YOU line ends with why it is the person\'s, and a nobody line is listed apart', j(outs),
    j(['WAITING ON YOU:\n  G-1: config §3 pr-images is "ask" (yours: a config §3 row that is not yes)', 'waiting, nothing for you to do:\n  T-1: waits on its session']));
}

// ---- AC5: the pass's source puts no line on either list but through its cause. The scans of the
// source for a line put on a list other than by report.say, and for a cause not on the list, are the
// static stage's (tests/static_checks.mjs, its `causes` check).
const src = passSource(join(dirname(fileURLToPath(import.meta.url)), '..'));
{
  const r = fresh();
  r.say({ cause: 'others-step', who: 'Chris Anthony' }, 'A-3: READY TO MERGE');
  t('DS-1861 AC2 another person\'s step is said under waiting, naming them, and kept by its cause', j([r.waiting, r.waits, r.causes[0].cause, r.unknownCauses]), j([[], ['A-3: READY TO MERGE (Chris Anthony\'s step, not yours)'], 'others-step', []]));
}
t('DS-1192 AC5 every phase\'s report action goes through the cause router', /report: reportAction\(report, \(key, mine\) => whoseKey\(key, mine\)\)/.test(src['pass.mjs']), true);
t('DS-1861 AC1 the pass reads the batch PR\'s author and reviews, records them, and gives both of its lines whose step it is',
  j([/--json', `state,isDraft,headRefOid,author,reviews,\$\{extra\}`\]/.test(src['pass.mjs']), /SO\.keepReview\(p, v, /.test(src['pass.mjs']), src['pass.mjs'].split('approval: SO.batchPrStep(REPO_SLUG, qx)').length - 1]), j([true, true, 2]));
{
  const theirs = { 'A-1': { cause: 'others-step', who: 'Chris Anthony' } };
  const whose = (key, mine) => theirs[key] ?? mine;
  const r = causedReport({ waiting: [], waits: [] });
  const on = reportAction(r, whose);
  on(stepOn('A-1', 'A-1: move it to Done'));
  on(stepOn('B-1', 'B-1: move it to Done'));
  on(stepOn('B-2', 'B-2: grant it', 'grant'));
  on({ type: 'report', list: 'waiting', cause: 'step', key: 'A-1', line: 'A-1: a step on the machine' });
  t('DS-1861 AC2 a phase\'s line on a ticket goes to whoever takes that ticket\'s step, and one not said to be on it stays the person\'s',
    j([r.waiting, r.waits, r.unknownCauses]), j([['B-1: move it to Done', 'B-2: grant it', 'A-1: a step on the machine'], ['A-1: move it to Done (Chris Anthony\'s step, not yours)'], []]));
  t('DS-1861 AC2 so does a wait a phase says for a ticket', j([stepWait('A-1', 'x'), stepWait('B-1', 'x', 'grant')].map((a) => saidCause(a, whose))), j([theirs['A-1'], 'grant']));
}
{
  const r = causedReport({ waiting: [], waits: [], done: [] });
  const on = reportAction(r);
  on({ type: 'report', list: 'waiting', cause: 'timer', line: 'A-1: a timer named on the person list' });
  on({ type: 'report', list: 'waits', cause: 'grant', line: 'A-2: a grant named on the nobody list' });
  on({ type: 'report', list: 'waiting', line: 'A-3: no cause' });
  on({ type: 'report', list: 'done', line: 'A-4: done' });
  t('DS-1192 AC5 the router puts a waiting action where its cause says, whatever list it names; one with no cause is the person\'s and unknown; any other list as named',
    j([r.waiting, r.waits, r.done, r.unknownCauses.length]), j([['A-2: a grant named on the nobody list', 'A-3: no cause'], ['A-1: a timer named on the person list'], ['A-4: done'], 1]));
}
// A failed read, copy or write that no pass retries is the person's step, not a re-run: the fixtures
// copy happens only at spawn or resume, the Decisions check is not run again for the handed-off
// session, and an abandoned cloud session's head is dropped once its new writer starts, so no later
// pass can put it on watch or record its late push again.
{
  // Every pass source, not pass.mjs alone: a phase moved into pass/ (local starts are in pass/start-local.mjs) keeps its causes.
  const causeOf = (re) => /sayWait\('([a-z-]+)'/.exec(Object.values(src).flatMap((s) => s.split('\n')).find((l) => re.test(l)) ?? '')?.[1] ?? null;
  t('DS-1192 a fixtures copy that throws is said as a step, since nothing copies them again',
    causeOf(/its fixtures could not be copied into/), 'step');
  t('DS-1192 an unread PR in the Decisions check is said as a step, since nothing compares them again',
    causeOf(/were not compared with its last review/), 'step');
  t('DS-1192 an abandoned cloud session that could not be put on watch is said as a step, since its head is dropped once its new writer starts',
    causeOf(/recorded abandoned, could not be put on watch/), 'step');
  t('DS-1192 an abandoned cloud session\'s late push that could not be recorded is said as a step, for the same reason',
    causeOf(/after it was recorded abandoned could not be recorded/), 'step');
  // Ended sessions whose record file cannot be read: no pass can write it until the person fixes it.
  t('DS-1192 ended cloud sessions the pass could not record for an unreadable file are said as a step',
    causeOf(/if \(e\?\.unreadable\) sayWait/), 'step');
  t('DS-1192 and for anything else, such as a lock it could not take in time, as a re-run',
    causeOf(/sayWait\('rerun', `cloud sessions: what was ended could not be recorded/), 'rerun');
  // A worktree hold: the person's step, but a §3 row that is not yes (grant) and a wait on the preview slot.
  // null where no hold line matches; a hold naming no cause takes worktreeHold's default, step.
  const holdCause = (re) => {
    const l = src['pass.mjs'].split('\n').find((x) => /return worktreeHold\(/.test(x) && re.test(x));
    return l == null ? null : /, '([a-z-]+)'\);$/.exec(l)?.[1] ?? 'step';
  };
  t('DS-1192 worktreeHold\'s default cause is step', /const worktreeHold = \(why, cause = 'step'\)/.test(src['pass.mjs']), true);
  t('DS-1192 a worktree held by its last worker\'s commits that §3 git-push keeps the pass from pushing is said as a grant', holdCause(/config §3 git-push is/), 'grant');
  t('DS-1192 one whose push waits on the preview slot waits on nobody', holdCause(/the pass's push of them \$\{slot\.wait\}/), 'slot');
  // DS-749: a worktree another process works in is said by userHold (pass/talk-holds.mjs), whose why busyWorktree holds on.
  t('DS-1192 one another process works in is the person\'s step',
    [/is the working directory of \$\{usersText\(users\)\}/.test(src['pass/talk-holds.mjs']), /const talk = conversationHold\(wt\) \?\? userHold\(wt\);/.test(src['pass.mjs']), holdCause(/return worktreeHold\(talk\);/)].join(' '),
    'true true step');
  const refused = src['pass.mjs'].split('\n').filter((l) => /return worktreeHold\(.*was refused/.test(l));
  // Three: the lease push of a rebased head, the plain push of a rebased head with origin's automatic merges merged in (DS-1428), and the plain push.
  t('DS-1192 a refused push of its last worker\'s commits, with a lease or without, is said by why it was refused',
    j([refused.length, refused.every((l) => /, pushCause\((forced|plain|pushed)\)\);$/.test(l))]), j([3, true]));
  t('DS-1192 one that got no answer or a 5xx is a re-run, as the next pass pushes again; any other refusal is the person\'s step',
    /const pushCause = \(r\) => \(r\.unreached \|\| transientPush\(r\.out\) \? 'rerun' : 'step'\);/.test(src['pass.mjs']), true);
}
t('DS-1192 AC5 said through its cause, a timer line never reaches the person', listOf('timer'), 'waits');

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
