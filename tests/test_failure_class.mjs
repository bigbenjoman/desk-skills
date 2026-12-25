// suite: failure class (every park and fix try records one class; a red check is read against the base)
// layer: L1
import {
  driverHolds,
  makeBaseReads,
} from '../desk/bin/base-reads.mjs';
import { setupOnly } from '../desk/bin/base-red.mjs';
import { workflowCallers } from '../desk/bin/desk-ci.mjs';
import {
  CLASSES,
  FIX_RULES,
  PARK_RULES,
  WAITING_CLASSES,
  baseSplit,
  failingSuites,
  failingTestNames,
  fixClass,
  keptHold,
  parkClass,
  releasedHold,
  runsState,
} from '../desk/bin/failure-class.mjs';
import {
  draftChecksFix,
  fixBrief,
  fixCall,
  parseOperatorChecks,
  staleCall,
  staleChecks,
  workerChecks,
} from '../desk/bin/fix-tries.mjs';
import { failureLines } from '../desk/bin/gate.mjs';
import { openCache } from '../desk/bin/read-cache.mjs';
import { scratch } from './scratch.mjs';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

// Each class's rule, as a park record keeps it: the class a park gets is the first rule its text matches.
//   dependency wait     held behind a blocker until its PR merges, or waiting on another PR, ticket, run or live read
//   missing decision    a spine or plan waiting on the person; a ruling, approval, product/design/copy call,
//                       a lane C or D plan, a size or link to fix, a step the config does not grant, a question
//   application defect  specs left undone or failing; a P0 or P1, a red check or failing test, a conflict
//   quota               a usage limit, a budget or a spend cap
//   runner or resource  a wedged or killed worker, a worktree that would not set up, a cloud session that did
//                       not start, memory, disk, an unreachable service
//   base red            a check red on the default branch too
//   agent mistake       no marker, stray commits or files, a stage section missing, never posted what it had to
//   unclassified        none of the above; the text is kept as its evidence
const PARKS = [
  // Real park texts: pass.mjs and queue.mjs's own, and workers' AUTOPILOT_PARK lines from batch logs.
  ['dependency wait', 'held by orchestrator: blocked by DS-444 — starts once their PRs merge'],
  ['dependency wait', 'waiting on PR #41, the shared helper'],
  ['missing decision', 'which reviewer handle goes in the PR body?'],
  ['missing decision', 'spine awaiting approval: PR #12 has one strict expected-fail spec per criterion and stays draft. Check each spec means what its criterion says, then approve it (queue.mjs approve T-1) or send it back with a note (queue.mjs reject T-1 "<note>")'],
  ['missing decision', 'PR #159 conflicts with main in tests/test_pass.sh (DS-191, #160, changed the lines around the DS-155 checks), and workers never resolve a conflict. Rebasing would also need a force-with-lease push, which config §3 git-force-with-lease does not grant'],
  ['application defect', 'DS-192 self-review round 3 found a P1 (tests/test_harness.sh:203), fixed in 2e564d7 but not reviewed, and AC1 is narrowed'],
  ['application defect', 'acceptance specs not done: tests/spec/ac2.spec.ts still fails. PR #31 stays draft: send it back with what to fix (answer.mjs T-2 "<note>", then queue.mjs requeue T-2)'],
  ['runner or resource', 'wedged — no output for 6 passes, worker stopped (session 0b0c). Requeue it with queue.mjs requeue DS-301 (desk-autopilot\'s orchestrator-recovery.md); never resume the session by hand, which would run it without the worker sandbox'],
  ['runner or resource', 'worktree setup failed, not spawned — [setup-worktree] FAIL: .claude/agents is empty after the subagents sync'],
  ['agent mistake', 'its worker ended with no marker, so your instruction on PR #88 may not be carried out, and the PR stays held from merging. Requeue it for a new worker on the same instruction — check /x/logs/T-3.log'],
  // No park on record has these two yet: the usage limit holds a batch rather than parking it, and base
  // red is new. Each is a worker's park in the form the contract has it write.
  ['quota', 'stopped at the worker budget ($25.00 of $25): the self-review and the PR are not reached'],
  ['base red', 'CI Lint is red on main too (run 9001), so it is not this branch\'s: the PR, the review comment and the Jira comment are not reached'],
  // gh's own replies to a used-up rate limit and to a server error, quoted by a worker's park.
  ['quota', 'gh pr create failed: HTTP 403: API rate limit exceeded for user ID 111733264. Not reached: the PR, the Jira comment'],
  ['runner or resource', 'gh pr create failed: HTTP 502: 502 Bad Gateway (https://api.github.com/graphql). Not reached: the PR, the Jira comment'],
  ['runner or resource', 'GitHub refused the push of feat/DS-9 with a 5xx'],
];
PARKS.forEach(([want, text], i) => t(`AC1 park fixture ${i + 1} is ${want}`, parkClass(text).class, want));
t('AC1 every class but unclassified has a park rule', CLASSES.filter((c) => c !== 'unclassified' && !PARK_RULES.some((r) => r.class === c)).join(', '), '');
t('AC1 a park records exactly one class, from the list', PARKS.every(([, x]) => CLASSES.includes(parkClass(x).class)), true);
t('AC1 and the rule that gave it', parkClass(PARKS[0][1]).class_rule, 'held behind a blocker until its PR merges');
// AC5: a park no rule matches (a real one from a batch log).
const odd = parkClass('waiting on the weather');
t('AC5 a park no rule matches is unclassified', odd.class, 'unclassified');
t('AC5 and its evidence is kept with it', odd.evidence, 'waiting on the weather');
t('AC5 a classified park carries no evidence field', 'evidence' in parkClass(PARKS[0][1]), false);
t('AC5 an empty park is unclassified', parkClass('').class, 'unclassified');

// AC2 and AC4: a fix try's class, read from its kind, what it quotes and its ticket.
t('AC2 a red-checks try is an application defect', fixClass({ kind: 'checks', what: 'red: Lint' }, { key: 'T-1' }).class, 'application defect');
t('AC2 a review try with findings is an application defect', fixClass({ kind: 'review', findings: [{ sev: 'P1', text: 'a.ts:3 null deref' }] }, {}).class, 'application defect');
t('AC2 a review try for a missing verdict is an agent mistake', fixClass({ kind: 'rereview' }, {}).class, 'agent mistake');
t('AC2 a capture try is an agent mistake', fixClass({ kind: 'capture', files: ['a.png'] }, {}).class, 'agent mistake');
t('AC2 every fix rule names a class from the list', FIX_RULES.every((r) => CLASSES.includes(r.class)), true);
const dep = fixClass({ kind: 'checks' }, { held_by: 'DS-1|DS-2' });
t('AC4 a try whose ticket is held behind a blocker is a dependency wait', `${dep.class} · ${dep.waiting}`, 'dependency wait · waiting for DS-1, DS-2 to merge');
const released = fixClass({ kind: 'checks' }, { held_by: null, held_outside: 'X-7' });
t('AC4 a ticket released by hand, its held_outside left behind, does not wait', released.class, 'application defect');
const outside = fixClass({ kind: 'checks' }, { held_by: 'X-7|DS-1', held_outside: 'X-7' });
t('AC4 a blocker outside the batch is named once', outside.waiting, 'waiting for X-7, DS-1 to merge');
const dec = fixClass({ kind: 'review', gaps: ['AC3: the empty state needs a product decision on its wording'] }, {});
t('AC4 a try whose every gap asks for a product call is a missing decision', `${dec.class} · ${dec.waiting}`, "missing decision · waiting for a person's call on what it quotes");
t('AC4 one gap a worker can close beside it makes it an application defect', fixClass({ kind: 'review', gaps: ['AC3: needs a product decision', 'AC4: the retry is not capped'] }, {}).class, 'application defect');
t('AC4 the classes that wait', WAITING_CLASSES.join(', '), 'missing decision, dependency wait');

// The base's state for a job at one commit.
t('base: a failed run is red', runsState([{ status: 'completed', conclusion: 'failure' }]), 'fail');
t('base: a passing run is green', runsState([{ status: 'completed', conclusion: 'success' }]), 'pass');
t('base: no run is unknown', runsState([]), null);
t('base: a run still going is unknown', runsState([{ status: 'in_progress', conclusion: null }]), null);
t('base: a cancelled run is unknown, not red', runsState([{ status: 'completed', conclusion: 'cancelled' }]), null);
t('base: unread is unknown', runsState(null), null);

const HEAD = 'a'.repeat(40), MB = 'b'.repeat(40);
const red = (name, runId = '9') => ({ name, status: 'completed', conclusion: 'failure', runId });
const ok = (name) => ({ name, status: 'completed', conclusion: 'success', runId: '1' });
const pr = (checks) => ({ pr: 700, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: HEAD, checks });
// As the pass reads it, the latest state on the base is the merge base's when no run came since.
const read = (atMb, latest = {}) => ({ mergeBase: () => MB, atMergeBase: (n) => atMb[n] ?? null, latestOnBase: (n) => (n in latest ? latest[n] : atMb[n] ?? null) });
// The jq base-reads.mjs gives gh for a job's id and the steps it failed at.
const STEPS_JQ = '[.id, ((.steps // [])[] | select(.conclusion == "failure" or .conclusion == "timed_out") | .name)] | @tsv';
const ctx = (o = {}) => ({ repo: 'acme/widgets', base: 'main', required: ['tests'], advisory: [], operator: [], reruns: () => 2, cooledDown: true, waived: () => false, ...o });

// AC3: red on the base at the merge base too: base red, held, no try.
const held = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }) }));
t('AC3 red on the base at the merge base: held, no try', `${held?.call} ${held?.class} ${held?.fix}`, 'held base red undefined');
t('AC3 the hold is kept for this head and merge base', JSON.stringify(held?.base_red), JSON.stringify({ class: 'base red', head: HEAD, merge_base: MB, checks: ['Lint'], cleared: [] }));
t('AC3 and says why', held?.why, 'base red: Lint is red on main at the merge base bbbbbbbbbbbb too, so no fix try is spent on it; it goes to a fix try once that job passes on main');
const draftHeld = draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: [red('Lint')] }, { repo: 'acme/widgets', base: 'main', baseRead: read({ Lint: 'fail' }) });
t('AC3 a draft red on the base too is held the same way', `${draftHeld?.call} ${draftHeld?.base_red?.checks}`, 'held Lint');
// One red on the base beside one that is not: the try proceeds, the base red one named as not the worker's.
const mixed = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint'), red('Unit', '8')]), ctx({ baseRead: read({ Lint: 'fail', Unit: 'pass' }) }));
t('AC3 one red on the base beside one that is not: the try takes the other', `${mixed?.call} ${mixed?.fix.what}`, 'requeue red: Unit');
t('AC3 and its brief names the base red check as not the worker\'s', fixBrief({ fix: mixed.fix }).includes('- Lint is red too, and on main at your merge base as well, so it is not yours to fix: leave it red.'), true);

// AC6: no run at the merge base: not base red, the try proceeds, and says the base state is unknown.
const unknown = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({}) }));
t('AC6 no run at the merge base: the try proceeds', unknown?.call, 'requeue');
t('AC6 and says the base state is unknown', unknown?.fix.what, 'red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)');
t('AC6 no hold is kept', unknown?.base_red, null);
const noMb = baseSplit([red('Lint')], HEAD, null, { mergeBase: () => null, atMergeBase: () => null, latestOnBase: () => null });
t('AC6 a merge base that cannot be read is unknown too', `${noMb.unknown.length} ${noMb.red.length}`, '1 0');

// The base went red after the PR's merge base. A check that passed there, or had no run there,
// but whose latest run on the base fails is base red too.
const late = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: 'fail' }) }));
t('DS-614 AC1 passed at the merge base, red on the base\'s latest run: held, no try', `${late?.call} ${late?.class} ${late?.fix}`, 'held base red undefined');
t('DS-614 AC1 the hold records the check as red on the latest run', JSON.stringify(late?.base_red), JSON.stringify({ class: 'base red', head: HEAD, merge_base: MB, checks: ['Size'], cleared: [], latest: ['Size'] }));
t('DS-614 AC1 and says why', late?.why, 'base red: Size is red on main\'s latest run of that job since the merge base bbbbbbbbbbbb, so no fix try is spent on it; it goes to a fix try once that job passes on main');
t('DS-614 AC1 no run at the merge base, red on the latest: held too', fixCall({ key: 'T-1' }, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({}, { Size: 'fail' }) }))?.call, 'held');
const lateDraft = draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: [red('Size')] }, { repo: 'acme/widgets', base: 'main', baseRead: read({ Size: 'pass' }, { Size: 'fail' }) });
t('DS-614 AC1 a draft is held the same way', `${lateDraft?.call} ${lateDraft?.base_red?.latest}`, 'held Size');
const both = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint'), red('Size', '8')]), ctx({ baseRead: read({ Lint: 'fail', Size: 'pass' }, { Size: 'fail' }) }));
t('DS-614 AC1 one red at the merge base and one on the latest run: each named for where', both?.why, 'base red: Lint is red on main at the merge base bbbbbbbbbbbb too, and Size is red on main\'s latest run of that job since the merge base bbbbbbbbbbbb, so no fix try is spent on it; it goes to a fix try once that job passes on main');
const lateMixed = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Size'), red('Unit', '8')]), ctx({ baseRead: read({ Size: 'pass', Unit: 'pass' }, { Size: 'fail', Unit: 'pass' }) }));
t('DS-614 AC1 beside a check of its own, the try takes the other', `${lateMixed?.call} ${lateMixed?.fix.what} ${JSON.stringify(lateMixed?.fix.base_latest)}`, 'requeue red: Unit ["Size"]');
t('DS-614 AC1 and its brief says where the base red check is red', fixBrief({ fix: lateMixed.fix }).includes('- Size is red too, and on main in its latest run of that job as well, so it is not yours to fix: leave it red.'), true);
// AC2: the hold stays while the base's latest run is red, and clears once it passes.
const lateTk = { key: 'T-1', base_red: late.base_red };
const lateStill = fixCall(lateTk, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: 'fail' }) }));
t('DS-614 AC2 while the job is still red on the base, the hold stays and still says where', `${lateStill?.call} ${JSON.stringify(lateStill?.base_red?.latest)} ${/latest run of that job/.test(lateStill?.why)}`, 'held ["Size"] true');
t('DS-614 AC2 while the base\'s latest run cannot be read, the hold stays', fixCall(lateTk, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: null }) }))?.call, 'held');
const asked = [];
fixCall(lateTk, pr([ok('tests'), red('Size')]), ctx({ baseRead: { ...read({ Size: 'pass' }, { Size: 'fail' }), latestOnBase: (n, o) => { asked.push(o?.held === true); return 'fail'; } } }));
t('DS-614 AC2 a held check asks for the base\'s latest run as held, which may read further back', JSON.stringify(asked), '[true]');
const lateCleared = fixCall(lateTk, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: 'pass' }) }));
t('DS-614 AC2 once it passes on the base, the hold clears and a fix try proceeds as today', `${lateCleared?.call} ${lateCleared?.fix.what} ${JSON.stringify(lateCleared?.base_red?.cleared)} ${'latest' in (lateCleared?.base_red ?? {})}`, 'requeue red: Size ["Size"] false');
// AC3: green on the base's latest run and at the merge base: a fix try as today, with no unknown note.
const mineAll = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: 'pass' }) }));
t('DS-614 AC3 green on the base at the merge base and since: a fix try as today', `${mineAll?.call} ${mineAll?.fix.what} ${mineAll?.base_red}`, 'requeue red: Size null');
const greenLater = baseSplit([red('Size')], HEAD, null, read({}, { Size: 'pass' }));
t('DS-614 AC3 no run at the merge base but green since: the worker\'s, and not unknown', `${greenLater.mine.length} ${greenLater.unknown.length} ${greenLater.red.length}`, '1 0 0');
// AC5: neither read: a fix try, which says the base state is unknown.
const unread = baseSplit([red('Size')], HEAD, null, { mergeBase: () => null, atMergeBase: () => null, latestOnBase: () => null });
t('DS-614 AC5 the base\'s runs cannot be read: the worker\'s, and unknown', `${unread.mine.length} ${unread.unknown.length} ${unread.red.length} ${unread.record}`, '1 1 0 null');
const unreadLatest = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: null }) }));
t('DS-614 AC5 green at the merge base, but its latest run on the base unread: a fix try that says the base state is unknown', `${unreadLatest?.call} ${unreadLatest?.fix.what}`, 'requeue red: Size; base state unknown for Size (no run of it read on main at the merge base or since)');

// AC8: a held check clears once the job passes on the base, and stays cleared at that head.
const tk = { key: 'T-1', base_red: held.base_red };
const still = fixCall(tk, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'fail' }) }));
t('AC8 while the job is still red on the base, the hold stays', still?.call, 'held');
const cleared = fixCall(tk, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }));
t('AC8 once it passes on the base, a fix try proceeds as today', `${cleared?.call} ${cleared?.fix.what}`, 'requeue red: Lint');
t('AC8 and the check is kept cleared at that head', JSON.stringify(cleared?.base_red?.cleared), '["Lint"]');
const after = fixCall({ key: 'T-1', base_red: cleared.base_red }, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }) }));
t('AC8 a later pass at that head does not hold it again', after?.call, 'requeue');
const moved = fixCall({ key: 'T-1', base_red: cleared.base_red }, { ...pr([ok('tests'), red('Lint')]), head: 'c'.repeat(40) }, ctx({ baseRead: read({ Lint: 'fail' }) }));
t('AC8 a new head reads its own merge base again', moved?.call, 'held');

// Tries spent: the extra error-line try, and the stuck call after it, read the base as a numbered try does.
const LINE = 'ReferenceError: React is not defined';
const quoted = (name) => ({ ...red(name), errors: [LINE] });
const spentTries = [{ try: 1, head: 'd'.repeat(40), kind: 'checks' }, { try: 2, head: 'e'.repeat(40), kind: 'checks' }];
const allTried = [...spentTries, { try: 2, head: 'f'.repeat(40), kind: 'checks', extra: true }];
const heldRec = { class: 'base red', head: HEAD, merge_base: MB, checks: ['Lint'], cleared: [] };
const extra = fixCall({ key: 'T-1', fix_tries: spentTries, base_red: heldRec }, pr([ok('tests'), quoted('Lint')]), ctx({ baseRead: read({}, { Lint: 'pass' }) }));
t('AC8 a hold cleared on the extra try is kept', `${extra?.fix.extra} ${JSON.stringify(extra?.base_red?.cleared)}`, 'true ["Lint"]');
const extraAfter = fixCall({ key: 'T-1', fix_tries: spentTries, base_red: extra.base_red }, pr([ok('tests'), quoted('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'fail' }) }));
t('AC8 so it stays cleared at that head when the base flips red', extraAfter?.fix?.extra, true);
const stuckCleared = fixCall({ key: 'T-1', fix_tries: allTried, base_red: heldRec }, pr([ok('tests'), quoted('Lint')]), ctx({ baseRead: read({}, { Lint: 'pass' }) }));
t('AC8 and on the stuck call after it', `${stuckCleared?.call} ${JSON.stringify(stuckCleared?.base_red?.cleared)}`, 'stuck ["Lint"]');
const draftExtra = draftChecksFix({ key: 'T-1', fix_tries: spentTries, base_red: heldRec }, { pr: 701, head: HEAD, failing: [red('Lint')], checks: [ok('tests'), quoted('Lint')] }, ctx({ baseRead: read({}, { Lint: 'pass' }) }));
t('AC8 and on a draft\'s extra try', `${draftExtra?.fix.extra} ${draftExtra?.fix.draft} ${JSON.stringify(draftExtra?.base_red?.cleared)}`, 'true true ["Lint"]');
const extraUnknown = fixCall({ key: 'T-1', fix_tries: spentTries }, pr([ok('tests'), quoted('Lint')]), ctx({ baseRead: read({}) }));
t('AC6 the extra try says the base state is unknown', extraUnknown?.fix.what, 'red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)');
t('AC6 with nothing held, it clears no record', 'base_red' in extraUnknown && extraUnknown.base_red, null);
const extraMixed = fixCall({ key: 'T-1', fix_tries: spentTries }, pr([ok('tests'), quoted('Lint'), quoted('Unit')]), ctx({ baseRead: read({ Lint: 'fail', Unit: 'pass' }) }));
t('AC3 the extra try names a base red check once, as the numbered try does', `${JSON.stringify(extraMixed?.fix.base_red)} ${JSON.stringify(extraMixed?.fix.not_mine)}`, '["Lint"] []');
const offExtra = fixCall({ key: 'T-1', fix_tries: spentTries }, pr([ok('tests'), quoted('Lint')]), ctx());
t('AC7 no base read: the extra try carries no base fields', ['base_red', 'base'].some((k) => k in offExtra.fix) || 'base_red' in offExtra, false);

// AC7: with no base read (no baseRead), routing is exactly as before it.
const off = fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), ctx());
t('AC7 no base read: requeued as today', `${off?.call} ${off?.fix.what}`, 'requeue red: Lint');
t('AC7 no base read: no base fields on the try or the call', ['base_red', 'base'].some((k) => k in off.fix) || 'base_red' in off, false);
const { checks: operator } = parseOperatorChecks(['Flows image missing: build it: ensure-flows-image.sh']);
t('AC7 no base read: a draft as today', JSON.stringify(draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: [red('Lint')] }, { repo: 'acme/widgets', operator })), JSON.stringify({ call: 'requeue', fix: { try: 1, of: 2, pr: 701, head: HEAD, kind: 'checks', what: 'red: Lint', checks: [{ name: 'Lint', url: 'https://github.com/acme/widgets/actions/runs/9' }], not_mine: [], draft: true } }));

// ---- a draft's red check classed runner or resource is re-run once before a fix try
const NOSPACE = 'ENOSPC: no space left on device, write';
const spaced = (name, runId) => ({ ...red(name, runId), errors: [NOSPACE] });
const crun = (o = {}) => ({ perm: 'yes', reruns: () => 0, rerunsOk: () => 0, ...o });
const draftOf = (failing, checks, classRerun, more = {}, tk2 = {}) => draftChecksFix({ key: 'T-1', ...tk2 }, { pr: 701, head: HEAD, failing, checks }, { repo: 'acme/widgets', base: 'main', ...(classRerun ? { classRerun } : {}), ...more });
const once = draftOf([red('Lint', '9')], [ok('tests'), spaced('Lint', '9')], crun());
t('DS-488 AC1 a draft\'s only red check classed runner or resource is re-run, with no fix try', `${once?.call} ${once?.fix} ${once?.gate?.failedRuns}`, 'rerun undefined 9');
t('DS-488 AC1 and says why, in words the board reads as a runner rerun', once?.why, 'its "Lint" check is classed runner or resource, ended by the runner or a resource and not the code, so it is re-run once before any fix worker');
const NOW = Date.parse('2026-11-08T12:00:00Z');
const running = (name, runId, hoursAgo = 1) => ({ name, status: 'in_progress', conclusion: null, runId, started: new Date(NOW - hoursAgo * 3600e3).toISOString() });
const waits = draftOf([red('Lint', '9')], [spaced('Lint', '9'), running('Unit', '9')], crun(), { now: NOW });
t('DS-488 AC1 a run past the pending limit is not waited for: a job that never finishes cannot hold it', draftOf([red('Lint', '9')], [spaced('Lint', '9'), running('Unit', '9', 7)], crun(), { now: NOW })?.call, 'rerun');
t('DS-488 AC1 another job of its run still going: it waits, with no rerun and no fix try', `${waits?.call} ${waits?.gate} ${waits?.fix} | ${waits?.why}`, 'wait undefined undefined | checks still running (Unit) in the run of ones classed runner or resource, re-run once they finish');
t('DS-488 AC1 a check still going in another run does not hold the rerun', draftOf([red('Lint', '9')], [spaced('Lint', '9'), running('Unit', '8')], crun())?.call, 'rerun');
t('DS-488 AC1 the rerun\'s gate is as rerun.sh reads it', JSON.stringify(once?.gate), JSON.stringify({ pending: [], failedRuns: ['9'], reasons: [], failing: [{ name: 'Lint', runId: '9' }] }));
t('DS-488 AC1 two such checks across runs are both re-run', draftOf([red('Lint', '9'), red('Unit', '8')], [spaced('Lint', '9'), spaced('Unit', '8')], crun())?.gate.failedRuns.join(), '9,8');
const againBoth = (o) => draftOf([red('Lint', '9')], [spaced('Lint', '9')], crun(o));
const again = againBoth({ reruns: () => 1, rerunsOk: () => 1 });
t('DS-488 AC3 red again after its rerun: the fix try proceeds', `${again?.call} ${again?.fix.try}`, 'requeue 1');
t('DS-488 AC3 and its item says one rerun was already tried', again?.fix.what, 'red: Lint; classed runner or resource; one rerun was already tried at this head and it failed again');
t('DS-488 AC3 its brief says so too', fixBrief({ fix: again.fix }).includes('Their errors name the runner or a resource rather than the code: classed runner or resource; one rerun was already tried at this head and it failed again.'), true);
t('DS-488 AC3 the try keeps the class it has today', fixClass(again.fix, { key: 'T-1' }).class, 'application defect');
t('DS-488 a refused rerun is tried again', againBoth({ reruns: () => 1 })?.call, 'rerun');
t('DS-488 both reruns refused: the fix try goes ahead and says so', againBoth({ reruns: () => 2 })?.fix.what, 'red: Lint; classed runner or resource; GitHub refused desk\'s 2 reruns at this head');
const spentAgain = draftOf([red('Lint', '9')], [spaced('Lint', '9')], crun({ reruns: () => 1, rerunsOk: () => 1 }), {}, { fix_tries: [...allTried] });
t('DS-488 AC3 with no try left, the stuck reason says so too', spentAgain?.why, `still red after 3 fix tries: Lint says "${NOSPACE}"; classed runner or resource; one rerun was already tried at this head and it failed again`);
const appDefect = draftOf([red('Lint', '9')], [{ ...red('Lint', '9'), errors: [LINE] }], crun());
t('DS-488 AC4 classed anything else: no rerun, the fix try as today', `${appDefect?.call} ${appDefect?.fix.what}`, 'requeue red: Lint');
const beside = draftOf([red('Lint', '9'), red('Unit', '8')], [spaced('Lint', '9'), { ...red('Unit', '8'), errors: [LINE] }], crun());
t('DS-488 AC4 one such check beside a code error: no rerun', `${beside?.call} ${beside?.fix.what}`, 'requeue red: Lint, Unit');
t('DS-488 AC4 a check with no error line: no rerun', draftOf([red('Lint', '9')], [red('Lint', '9')], crun())?.call, 'requeue');
for (const perm of ['no', 'ask', undefined]) {
  const c = draftOf([red('Lint', '9')], [spaced('Lint', '9')], { perm, reruns: () => 0, rerunsOk: () => 0 });
  t(`DS-488 AC5 ci-rerun ${perm}: no rerun, and the item says reruns are not granted`, `${c?.call} | ${c?.fix.what}`, `requeue | red: Lint; classed runner or resource; config §3 ci-rerun is "${perm ?? 'no'}", so reruns are not granted`);
}
t('DS-488 AC6 lever off: exactly as today', JSON.stringify(draftOf([red('Lint', '9')], [spaced('Lint', '9')], null)), JSON.stringify({ call: 'requeue', fix: { try: 1, of: 2, pr: 701, head: HEAD, kind: 'checks', what: 'red: Lint', checks: [{ name: 'Lint', url: 'https://github.com/acme/widgets/actions/runs/9' }], not_mine: [], draft: true } }));
const heldFirst = draftOf([red('Lint', '9')], [spaced('Lint', '9')], crun(), { baseRead: read({ Lint: 'fail' }) });
t('DS-488 red on the base too stays held rather than re-run', heldFirst?.call, 'held');
const beatsRecord = draftOf([red('Lint', '9'), red('Unit', '8')], [spaced('Lint', '9'), spaced('Unit', '8')], crun(), { baseRead: read({ Lint: 'fail' }) });
t('DS-488 beside a base red check, only its own run is re-run and the hold is kept', `${beatsRecord?.call} ${beatsRecord?.gate.failedRuns} ${beatsRecord?.base_red?.checks}`, 'rerun 8 Lint');

// ---- DS-1554: a draft's red check whose run failed only setting up its runner is re-run once, lever on or off.
{
const APT = ['Failed to install browsers', 'Error: Installation process exited with code: 100'];
const job = (name, step, o = {}) => ({ name, conclusion: 'failure', startedAt: '2026-12-10T18:46:02Z', completedAt: '2026-12-10T18:46:22Z', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: step, conclusion: 'failure' }], ...o });
const gate = job('tests', 'Every shard passed', { startedAt: '2026-12-10T19:04:41Z', completedAt: '2026-12-10T19:04:59Z' });
const green = { name: 'shard 1/8', conclusion: 'success', startedAt: '2026-12-10T18:46:02Z', completedAt: '2026-12-10T19:04:00Z', steps: [] };
const broken = job('shard 5/8', "Install desk's Playwright");
t('DS-1554 AC2 a summary check over a shard that failed at browser setup reads as that step', setupOnly({ jobs: [green, broken, gate] }, 'tests').join(), "Install desk's Playwright");
t('DS-1554 AC2 so does the shard where it is the check itself', setupOnly({ jobs: [green, broken, gate] }, 'shard 5/8').join(), "Install desk's Playwright");
t('DS-1554 AC2 another shard failing its tests: not the setup alone', setupOnly({ jobs: [broken, job('shard 2/8', 'Run tests'), gate] }, 'tests').length, 0);
t('DS-1554 AC2 a test job that ran beside the failed setup is no summary of it', setupOnly({ jobs: [green, broken, job('unit', 'Run tests')] }, 'unit').length, 0);
t('DS-1554 AC2 a job that failed its tests and then a cache step failed its tests', setupOnly({ jobs: [job('unit', 'Run tests', { steps: [{ name: 'Run tests', conclusion: 'failure' }, { name: 'Save cache', conclusion: 'failure' }] })] }, 'unit').length, 0);
t('DS-1554 AC2 nothing else failed, or no run read: none', `${setupOnly({ jobs: [green, gate] }, 'tests').length} ${setupOnly(null, 'tests').length}`, '0 0');
const view = { jobs: [green, broken, gate] };
const draft = (o = {}, v = view) => draftOf([red('tests', '9')], [{ ...red('tests', '9'), errors: APT }], crun({ classes: false, ...o }), { setup: (f) => setupOnly(v, f.name) });
const env = draft();
t('DS-1554 AC2 the draft is re-run, lever off, with no fix try', `${env?.call} ${env?.fix} ${env?.gate?.failedRuns}`, 'rerun undefined 9');
t('DS-1554 AC2 and it says why', env?.why, 'its "tests" check is classed runner or resource (failed setting up its runner, at "Install desk\'s Playwright"), ended by the runner or a resource and not the code, so it is re-run once before any fix worker');
t('DS-1554 AC2 even where the log names a file the PR changes', draft({ changed: ['desk/bin/install-playwright.sh'] })?.call, 'rerun');
t('DS-1554 AC2 red again after its one rerun: the fix try goes ahead and says so', draft({ reruns: () => 1, rerunsOk: () => 1 })?.fix?.what, 'red: tests; classed runner or resource (failed setting up its runner, at "Install desk\'s Playwright"); one rerun was already tried at this head and it failed again');
t('DS-1554 AC2 a shard failing its tests too: a fix try', draft({}, { jobs: [broken, job('shard 2/8', 'Run tests'), gate] })?.call, 'requeue');
// Out of draft: the driver's rerun comes first, named with its class; with no driver the pass re-runs it itself.
const ready = (o = {}, v = view) => fixCall({ key: 'T-1' }, pr([red('tests', '9')]), ctx({ rerunPerm: 'yes', reruns: () => 0, rerunsOk: () => 0, setup: (f) => setupOnly(v, f.name), ...o }));
t('DS-1554 AC2 a ready PR waits on the driver\'s rerun, classed, with no fix try', `${ready()?.call} ${ready()?.why === env.why}`, 'wait true');
t('DS-1554 AC2 a ready PR failing its tests too: the driver\'s rerun as before', ready({}, { jobs: [broken, job('shard 2/8', 'Run tests'), gate] }), null);
const alone = ready({ rerunsRun: false });
t('DS-1554 AC2 with no driver to rerun it the pass does, with no fix try', `${alone?.call} ${alone?.ready} ${alone?.gate?.failedRuns} ${alone?.fix}`, 'rerun true 9 undefined');
t('DS-1554 AC2 with no driver and its one rerun had: a fix try', ready({ rerunsRun: false, reruns: () => 1, rerunsOk: () => 1 })?.call, 'requeue');
t('DS-1554 AC2 with no driver and no ci-rerun grant: a fix try', ready({ rerunsRun: false, rerunPerm: 'no' })?.call, 'requeue');
}

// ---- DS-1958: a draft whose shard failed only on CPU budgets is re-run once, lever on or off. The lines are
// tests/run.sh's error lines, and the summary check's own log line, as run 51750234338 gave them.
{
const job = (name, mins, o = {}) => ({ ...red(name, '9'), started: `2026-12-25T08:${mins[0]}:00Z`, completed: `2026-12-25T08:${mins[1]}:00Z`, ...o });
const OVER = ['only CPU budgets failed: test_batch.mjs', 'test_batch.mjs used 365.965 CPU seconds, over its budget of 350'];
const shard = job('shard 6/6', ['10', '40'], { errors: OVER });
const summary = job('tests', ['41', '42'], { errors: [], log_errors: ['shard 6/6 failed: test_batch.mjs', 'shards: failure'] });
const over = [shard, summary];
const changed = ['desk/bin/batch.mjs', 'tests/test_batch.mjs'];
const draft = (checks, o = {}) => draftOf(checks.map((c) => red(c.name, '9')), checks, crun({ classes: false, changed, ...o }));
const c = draft(over);
t('DS-1958 AC4 a shard failed only on CPU budgets, and the summary check over it: re-run, with no fix try', `${c?.call} ${c?.fix} ${c?.gate?.failedRuns}`, 'rerun undefined 9');
t('DS-1958 AC4 and it says why', c?.why, 'its "shard 6/6", "tests" checks are classed runner or resource (every test passed, only CPU budgets failed), ended by the runner or a resource and not the code, so they are re-run once before any fix worker');
t('DS-1958 AC4 the summary check alone reads as its shard, its log read or not', [summary, { ...summary, log_errors: [] }].map((s) => draftOf([red('tests', '9')], [shard, s], crun({ classes: false, changed }))?.call).join(), 'rerun,rerun');
t('DS-1958 a shard that says a suite is over budget but not that only budgets failed: a fix try', draft([{ ...shard, errors: OVER.slice(1) }, summary])?.call, 'requeue');
t('DS-1958 another shard failing its tests: a fix try', draft([...over, job('shard 5/6', ['10', '30'], { errors: [], log_errors: ['FAIL cart: got 0'] })])?.call, 'requeue');
t('DS-1958 the summary check alone, with another shard failing its tests: a fix try', draftOf([red('tests', '9')], [...over, job('shard 5/6', ['10', '30'], { errors: [], log_errors: ['FAIL cart: got 0'] })], crun({ classes: false, changed }))?.call, 'requeue');
t('DS-1958 a check that ran beside the shard is no summary of it', draft([shard, job('unit', ['10', '42'], { errors: [], log_errors: ['FAIL cart: got 0'] })])?.call, 'requeue');
t('DS-1958 over budget again after its one rerun: the fix try goes ahead and says so', draft(over, { reruns: () => 1, rerunsOk: () => 1 })?.fix?.what, 'red: shard 6/6, tests; classed runner or resource (every test passed, only CPU budgets failed); one rerun was already tried at this head and it failed again');
const ready = (o = {}) => fixCall({ key: 'T-1' }, pr(over), ctx({ rerunPerm: 'yes', reruns: () => 0, rerunsOk: () => 0, ...o }));
t('DS-1958 AC4 a ready PR waits on the driver\'s rerun with no fix try, and with no driver the pass re-runs it', `${ready()?.call} ${ready()?.fix} ${ready({ rerunsRun: false })?.call}`, 'wait undefined rerun');
}

// ---- #805: a draft's red check whose failed log names no file the PR changes is re-run once at its head,
// every job of its run, before a fix try, with the failure-class lever on or off.
{
const CHANGED = ['apps/web/src/cart.ts', 'apps/web/src/cart.test.ts'];
const flaky = (name, runId, errors) => ({ ...red(name, runId), errors });
const away = flaky('Integration', '9', ['FAIL src/orders.test.ts > retries a timed-out order', 'AssertionError: expected 200 to be 504']);
const off805 = (o = {}) => crun({ classes: false, changed: CHANGED, ...o });
const out = draftOf([red('Integration', '9')], [ok('tests'), away], off805());
t('#805 a red check naming no changed file is re-run, lever off, with no fix try', `${out?.call} ${out?.fix} ${out?.gate?.failedRuns}`, 'rerun undefined 9');
t('#805 its whole run is re-run, so a job reading other jobs\' results reads the new ones', out?.gate?.full, true);
t('#805 and it says why', out?.why, 'its "Integration" check\'s failed log names no file this PR changes, so its run is re-run once at this head, every job, before any fix worker');
const crashed = draftOf([red('Test report', '9')], [ok('tests'), flaky('Test report', '9', ['TypeError: Cannot read properties of undefined (reading \'suites\')'])], off805());
t('#805 a job that crashed with no failed test is re-run too', crashed?.call, 'rerun');
t('#805 so is one with no error line at all', draftOf([red('Lint', '9')], [red('Lint', '9')], off805())?.call, 'rerun');
const inDiff = draftOf([red('Unit', '9')], [flaky('Unit', '9', ['FAIL src/cart.test.ts > totals the cart'])], off805());
t('#805 a failure naming a changed file, as the package runner prints it, goes to a fix try', `${inDiff?.call} ${inDiff?.fix?.what}`, 'requeue red: Unit');
t('#805 so does one whose annotation points at a changed file', draftOf([red('Unit', '9')], [{ ...flaky('Unit', '9', ['expected 3 to be 4']), error_paths: ['apps/web/src/cart.ts'] }], off805())?.call, 'requeue');
t('#805 one check naming a changed file beside one that does not: a fix try', draftOf([red('Unit', '9'), red('Integration', '8')], [flaky('Unit', '9', ['FAIL src/cart.test.ts']), { ...away, runId: '8' }], off805())?.call, 'requeue');
t('#805 the PR\'s files unread: as before', draftOf([red('Integration', '9')], [away], off805({ changed: null }))?.call, 'requeue');
// A log naming a changed file by its name less the extension (a dbt model or unit test), not its path.
const DBT = ['models/marts/fct_orders.sql', 'models/marts/schema.yml', 'models/marts/index.sql'];
const dbtFail = flaky('dbt build', '9', ['Failure in unit_test fct_orders::fct_orders_counts_refunds (models/marts/_unit_tests.yml)', '  actual differs from expected']);
const dbt = draftOf([red('dbt build', '9')], [dbtFail], off805({ changed: DBT }));
t('a dbt failure naming a changed model by name, with no .sql path, is the PR\'s own: a fix try, no rerun', `${dbt?.call} ${dbt?.fix?.what}`, 'requeue red: dbt build');
t('so is one naming it as dbt\'s node id', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Database Error in model.shop.fct_orders'])], off805({ changed: DBT }))?.call, 'requeue');
t('a name only inside a longer word is not that file', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Failure in test fct_orders_daily_unique_id'])], off805({ changed: DBT }))?.call, 'rerun');
t('nor is a generic name every log prints (schema, index)', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Compilation Error in schema test: index out of range'])], off805({ changed: DBT }))?.call, 'rerun');
t('a changed file named after a dbt node type is no evidence: model.sql against model.shop.dim_customers is rerun', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Database Error in model.shop.dim_customers'])], off805({ changed: ['models/model.sql'] }))?.call, 'rerun');
t('so is one named after any other dbt resource type: semantic_model.yml against semantic_model.shop.revenue', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Parsing Error in semantic_model.shop.revenue'])], off805({ changed: ['models/semantic_model.yml'] }))?.call, 'rerun');
t('a dbt failure naming nothing the PR changed is still rerun as environmental', draftOf([red('dbt build', '9')], [flaky('dbt build', '9', ['Failure in unit_test dim_customers::dim_customers_dedupes'])], off805({ changed: DBT }))?.call, 'rerun');
const after = draftOf([red('Integration', '9')], [away], off805({ reruns: () => 1, rerunsOk: () => 1 }));
t('#805 red again after its rerun: the fix try goes ahead and says so', after?.fix?.what, 'red: Integration; its failed log names no file this PR changes; one rerun was already tried at this head and it failed again');
t('#805 its brief says so too', fixBrief({ fix: after.fix }).includes('Their failed logs name no file this PR changes: its failed log names no file this PR changes; one rerun was already tried at this head and it failed again.'), true);
t('#805 ci-rerun not yes: no rerun, and the item says so', draftOf([red('Integration', '9')], [away], off805({ perm: 'ask' }))?.fix?.what, 'red: Integration; its failed log names no file this PR changes; config §3 ci-rerun is "ask", so reruns are not granted');
const runnerToo = draftOf([red('Lint', '9')], [spaced('Lint', '9')], crun({ changed: CHANGED }));
t('#805 with the lever on, a runner fault keeps its words and reruns only the failed jobs', `${runnerToo?.why} | ${runnerToo?.gate?.full}`, `${once.why} | undefined`);
t('#805 with the lever off, a runner fault naming no changed file is re-run as such a check', draftOf([red('Lint', '9')], [spaced('Lint', '9')], off805())?.gate?.full, true);

// issue-1899: a page-level check names the route it failed on, not a file (SV-4820's PR #3908 Accessibility run).
const SV4820 = ['packages/studia-web/src/server/repositories/calendar-agenda.ts', 'packages/studia-web/src/server/repositories/calendar-agenda.spec.ts'];
const a11y = flaky('Accessibility', '9', ['/legal/cookie-notice @ mobile (scrollable-region-focusable)']);
const routeOnly = draftOf([red('Accessibility', '9')], [ok('tests'), a11y], off805({ changed: SV4820 }));
t('issue-1899 AC1 a route-only failure on a server-only diff is re-run, with no fix try', `${routeOnly?.call} ${routeOnly?.fix} ${routeOnly?.gate?.failedRuns}`, 'rerun undefined 9');
t('issue-1899 AC1 so is one on a tooling-only diff', draftOf([red('Accessibility', '9')], [a11y], off805({ changed: ['scripts/release.mjs', '.github/workflows/ci.yml'] }))?.call, 'rerun');
t('issue-1899 AC2 a route-only failure on a diff touching a page goes to a fix try', draftOf([red('Accessibility', '9')], [a11y], off805({ changed: ['packages/studia-web/src/app/legal/cookie-notice/page.tsx'] }))?.call, 'requeue');
t('issue-1899 AC2 so does one on a diff touching a component\'s styles', draftOf([red('Accessibility', '9')], [a11y], off805({ changed: ['packages/ui/src/components/notice.module.css'] }))?.call, 'requeue');
t('issue-1899 a failure naming a file beside the route is read by its files, as #805', draftOf([red('Accessibility', '9')], [flaky('Accessibility', '9', ['e2e/a11y.spec.ts:12 /legal/cookie-notice @ mobile (scrollable-region-focusable)'])], off805({ changed: ['packages/studia-web/src/app/legal/page.tsx'] }))?.call, 'rerun');
}

// ---- Every path the failed log names is matched against the PR's files, not only its first five error
// lines, which a runner's headings can fill.
{
const CHANGED = ['tests/test_new_holds.mjs', 'desk/bin/holds.mjs'];
const shard = (n, o = {}) => ({ ...red(`CI (shard ${n}/6)`, '9'), errors: [], log_errors: ['failed=$(grep -c FAIL out.txt)', '== suite: merge errors ==', '== suite: fix tries failed ==', '== suite: queue errors ==', '== suite: pass failed =='], ...o });
const off1640 = (o = {}) => crun({ classes: false, changed: CHANGED, ...o });
const added = draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['tests/run.sh', 'tests/test_new_holds.mjs'], log_fail_paths: [] })], off1640());
t('#1640 AC1 an added file named only past the first five error lines is related: a fix try', `${added?.call} ${added?.fix?.what}`, 'requeue red: CI (shard 6/6)');
t('#1640 AC1 an edited file named only by its file name is related', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['dist/holds.mjs'] })], off1640())?.call, 'requeue');
t('#1640 AC1 a file name the log prints for many files (index.mjs) still counts by its name', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['dist/index.mjs'] })], off1640({ changed: ['desk/bin/index.mjs'] }))?.call, 'requeue');
t('#1640 AC1 negative control: a different file name in the log is not related', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['dist/main.mjs'] })], off1640({ changed: ['desk/bin/index.mjs'] }))?.call, 'rerun');
t('#1640 AC1 a renamed file counts by its new path, as the log prints it from a package folder', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['bin/holds.mjs'] })], off1640())?.call, 'requeue');
t('#1640 AC2 a repo-wide check naming a file the PR touches is related', draftOf([red('Size caps', '9')], [{ ...shard(1, { log_paths: ['desk/bin/holds.mjs'] }), name: 'Size caps' }], off1640())?.call, 'requeue');
t('#1640 AC2 a failure naming a path in a changed file\'s own folder is related', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['desk/bin/queue.mjs'] })], off1640())?.call, 'requeue');
t('#1640 AC2 so is one on an error line, as the package runner prints it', draftOf([red('Unit', '9')], [{ ...red('Unit', '9'), errors: ['FAIL desk/bin/queue.test.mjs > totals the queue'] }], off1640({ changed: ['pkg/desk/bin/holds.mjs'] }))?.call, 'requeue');
t('#1640 AC2 so is one printed under the runner\'s workspace folder', draftOf([red('Unit', '9')], [{ ...red('Unit', '9'), errors: ['Error: totals at /home/runner/work/r/r/desk/bin/queue.mjs:12'] }], off1640())?.call, 'requeue');
t('#1640 AC2 a sibling folder is not', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['desk/lib/queue.mjs'] })], off1640())?.call, 'rerun');
t('#1640 AC2 nor an ancestor folder', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['desk/queue.mjs'] })], off1640())?.call, 'rerun');
t('#1640 AC2 a file directly in tests/ has tests/ as its own folder', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['tests/test_queue.mjs'] })], off1640())?.call, 'requeue');
t('#1640 AC2 nor a subfolder of it', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['desk/bin/pass/queue.mjs'] })], off1640())?.call, 'rerun');
t('#1640 AC2 nor a folder of the same name elsewhere', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_fail_paths: ['apps/admin/tests/queue.spec.ts', 'packages/desk/bin/queue.mjs'] })], off1640())?.call, 'rerun');
t('#1640 AC2 nor a dependency\'s stack frame through a folder named like a changed file\'s', draftOf([red('Unit', '9')], [{ ...red('Unit', '9'), errors: ['TypeError: x at /home/runner/work/r/r/node_modules/zod/src/types.js:12'] }], off1640({ changed: ['src/holds.ts'] }))?.call, 'rerun');
t('#1640 AC2 nor a path in the folder printed only on a passing line', draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['desk/bin/queue.mjs'], log_fail_paths: [] })], off1640())?.call, 'rerun');
const away = draftOf([red('CI (shard 6/6)', '9')], [shard(2, { conclusion: 'success' }), shard(6, { log_paths: ['tests/test_queue.mjs', 'desk/lib/queue.mjs'], log_fail_paths: ['tests/test_queue.mjs'] })], off1640({ changed: ['desk/bin/holds.mjs'] }));
t('#1640 AC1 a failure naming only untouched files is re-run', away?.call, 'rerun');
t('#1640 AC3 the rerun names the shard that failed, not one that passed', `${away?.why.includes('"CI (shard 6/6)"')} ${away?.why.includes('shard 2/6')}`, 'true false');
const held = draftOf([red('CI (shard 6/6)', '9')], [shard(6, { log_paths: ['desk/lib/queue.mjs'], log_fail_paths: [] }), running('CI (shard 5/6)', '9')], off1640({ changed: ['desk/bin/holds.mjs'] }), { now: NOW });
t('#1640 AC4 before its rerun, while the run\'s other jobs go on, its wait says why as the rerun does', `${held?.call} | ${held?.why}`, 'wait | checks still running (CI (shard 5/6)) in the run of "CI (shard 6/6)", whose failed log names no file this PR changes, re-run once they finish');
const rerunRed = draftOf([red('CI (shard 2/6)', '9')], [shard(6, { conclusion: 'success' }), shard(2, { log_paths: ['desk/lib/queue.mjs'], log_fail_paths: ['desk/lib/queue.mjs'] })], off1640({ changed: ['desk/bin/holds.mjs'] }));
t('#1640 AC3 and when another shard fails at the next attempt, it names that one', `${rerunRed?.why.includes('"CI (shard 2/6)"')} ${rerunRed?.why.includes('shard 6/6')}`, 'true false');
}

// The base red record a fix call leaves: when its hold began, and whether the call holds the PR.
{
  const rec = (checks) => ({ class: 'base red', head: 'h', merge_base: 'm', checks, cleared: [] });
  const A = '2026-11-20T10:00:00.000Z', B = '2026-11-20T11:00:00.000Z';
  t('keptHold: a new hold begins at this pass, held', JSON.stringify(keptHold(null, { call: 'held', base_red: rec(['Lint']) }, A)), JSON.stringify({ ...rec(['Lint']), since: A, held: true }));
  t('keptHold: a hold still open keeps when it began', keptHold({ ...rec(['Lint']), since: A }, { call: 'held', base_red: rec(['Lint']) }, B).since, A);
  t('keptHold: one after a cleared hold begins anew', keptHold({ ...rec([]), cleared: ['Lint'], since: A }, { call: 'held', base_red: rec(['Lint']) }, B).since, B);
  t('keptHold: a fix try beside it does not hold the PR', keptHold(null, { call: 'requeue', base_red: rec(['Lint']) }, A).held, false);
  t('keptHold: a call that clears it clears it', keptHold({ ...rec(['Lint']), since: A }, { call: 'requeue', base_red: null }, B), null);
}

// #1327: a PR red where its base was red when it branched, the base green since, is updated from the
// base, where §3 pr-update-branch lets the pass, rather than re-run or given a fix try.
{
  const up = (o = {}) => ctx({ refreshBase: true, ...o });
  const bare = { key: 'T-1' };
  const rf = fixCall(bare, pr([ok('tests'), red('Lint')]), up({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }));
  t('#1327 a check red at the merge base and passed on the base since: its branch is updated, with no fix try', `${rf?.call} ${JSON.stringify(rf?.checks)} ${rf?.fix}`, 'refresh ["Lint"] undefined');
  t('#1327 and says why', rf?.why, 'Lint was red on main too and has passed on main since, so its branch is updated from main for a run on the green base, with no re-run and no fix try');
  t('#1327 before the driver\'s reruns are spent, so no rerun replays the red merge', fixCall(bare, pr([ok('tests'), red('Lint')]), up({ cooledDown: false, reruns: () => 0, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'refresh');
  const outage = new Map([['Lint', { line: 'x', text: 'x', prs: [700, 702], runnable: true }]]);
  t('#1327 and before an outage hold that names it', fixCall(bare, pr([ok('tests'), red('Lint')]), up({ outage, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'refresh');
  // DS-1206 AC1: a held check that passes on the base is released. DS-1514 AC2: where §3 pr-update-branch
  // lets the pass, its branch is updated from the repaired base (a re-run replays the red merge); where it
  // does not, it is the PR's own and gets its fix try at that head.
  const own = fixCall(tk, pr([ok('tests'), red('Lint')]), up({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }));
  t('DS-1514 AC2 a held check that has passed on the base since: its branch is updated from the base, with no fix try', `${own?.call} ${JSON.stringify(own?.checks)} ${own?.fix}`, 'refresh ["Lint"] undefined');
  const ownNoUpdate = fixCall(tk, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }));
  t('DS-1206 AC1 with no branch update allowed: a fix try at the same head', `${ownNoUpdate?.call} ${ownNoUpdate?.fix?.head === HEAD} ${JSON.stringify(ownNoUpdate?.base_red?.cleared)}`, 'requeue true ["Lint"]');
  t('DS-1514 AC2 and that try\'s worker merges the repaired base first, so the PR is still updated from it', `${JSON.stringify(ownNoUpdate?.fix?.base_repaired)} ${fixBrief({ fix: ownNoUpdate?.fix }).includes('Lint was red on main when it ran here and has passed on main since. Before anything else, merge origin/main into this branch')}`, '["Lint"] true');
  t('DS-1514 AC2 a try for a check never held asks no such merge', 'base_repaired' in (fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'pass' }, { Lint: 'pass' }) }))?.fix ?? {}), false);
  t('DS-1514 AC2 so is one held as red on the base\'s latest run', fixCall(lateTk, pr([ok('tests'), red('Size')]), up({ baseRead: read({ Size: 'pass' }, { Size: 'pass' }) }))?.call, 'refresh');
  t('DS-1206 AC1 which with no update allowed gets its fix try', fixCall(lateTk, pr([ok('tests'), red('Size')]), ctx({ baseRead: read({ Size: 'pass' }, { Size: 'pass' }) }))?.call, 'requeue');
  t('DS-1514 AC2 and it waits for no rerun of that check', fixCall(tk, pr([ok('tests'), red('Lint')]), up({ reruns: () => 0, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'refresh');
  t('DS-1206 AC1 nor with no update allowed', fixCall(tk, pr([ok('tests'), red('Lint')]), ctx({ reruns: () => 0, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'requeue');
  t('DS-1514 AC2 a draft held on it is updated too', draftChecksFix(tk, { pr: 701, head: HEAD, failing: [red('Lint')] }, up({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'refresh');
  t('DS-1514 AC2 and so is one the release step already cleared', staleCall({ key: 'T-1', base_red: { class: 'base red', head: HEAD, merge_base: MB, checks: [], cleared: ['Lint'] } }, HEAD, ['Lint'], read({ Lint: 'fail' }, { Lint: 'fail' }), { base: 'main' })?.call, 'refresh');
  t('DS-1514 AC2 once per head: a released check updated at this head already is not updated again', staleCall({ key: 'T-1', base_red: { head: HEAD, checks: [], cleared: ['Lint'] }, base_refresh: { head: HEAD, at: '2026-11-01T00:00:00Z', ok: true } }, HEAD, ['Lint'], read({}, {}), { base: 'main' }), null);
  t('DS-1206 AC1 a draft held on it gets the try where no update is allowed', draftChecksFix(tk, { pr: 701, head: HEAD, failing: [red('Lint')] }, ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'requeue');
  const classRerun = { perm: 'yes', changed: ['src/a.ts'], reruns: () => 0, rerunsOk: () => 0 };
  const draftOf = (t0) => draftChecksFix(t0, { pr: 701, head: HEAD, failing: [red('Lint')], checks: [red('Lint')] }, ctx({ classRerun, baseRead: read({ Lint: 'pass' }, { Lint: 'pass' }) }))?.call;
  t('DS-1206 AC1 nor is a released draft check re-run first, as one never held would be', `${draftOf(tk)} ${draftOf(bare)}`, 'requeue rerun');
  const beside = (reruns) => fixCall(tk, pr([ok('tests'), red('Lint'), red('Size')]), ctx({ cooledDown: false, reruns, baseRead: read({ Lint: 'fail', Size: 'pass' }, { Lint: 'pass', Size: 'pass' }) }))?.call ?? null;
  t('DS-1206 AC1 beside a released check no rerun or cooldown is waited on, so a spent one cannot strand the PR', beside((n) => (n === 'Lint' ? 2 : 0)), 'requeue');
  t('DS-1206 AC1 a check still red on the base releases nothing, so its hold stands while reruns cool', fixCall(tk, pr([ok('tests'), red('Lint')]), up({ cooledDown: false, baseRead: read({ Lint: 'fail' }, { Lint: 'fail' }) })), null);
  const record = { class: 'base red', head: HEAD, merge_base: MB, checks: ['Lint', 'Size'], cleared: [], latest: ['Size'], since: '2026-11-23T10:00:00Z', held: true };
  const some = releasedHold(record, HEAD, read({}, { Lint: 'fail', Size: 'pass' }));
  t('DS-1206 AC1 a released hold keeps only the checks still red on the base', JSON.stringify([some?.checks, some?.cleared, some?.held, 'latest' in some, some?.since]), JSON.stringify([['Lint'], ['Size'], true, false, '2026-11-23T10:00:00Z']));
  const all = releasedHold(record, HEAD, read({}, { Lint: 'pass', Size: 'pass' }));
  t('DS-1206 AC1 and ends with the last', JSON.stringify([all?.checks, all?.cleared, all?.held]), JSON.stringify([[], ['Lint', 'Size'], false]));
  t('DS-1206 AC1 nothing passed, unread, or another head: the record stays', [releasedHold(record, HEAD, read({}, { Lint: 'fail' })), releasedHold(record, 'c'.repeat(40), read({}, { Lint: 'pass' })), releasedHold(null, HEAD, read({}))].join(), ',,');
  t('#1327 still red on the base: held as before', fixCall(tk, pr([ok('tests'), red('Lint')]), up({ baseRead: read({ Lint: 'fail' }, { Lint: 'fail' }) }))?.call, 'held');
  t('#1327 green at the merge base: the PR\'s own, a fix try as before', fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), up({ baseRead: read({ Lint: 'pass' }, { Lint: 'pass' }) }))?.call, 'requeue');
  // DS-1799: the base merge a red PR behind its base gets comes after these routes, never before them.
  const behind = () => 'main';
  t('DS-1799 behind its base, a check passed on the base since is still updated', fixCall(bare, pr([ok('tests'), red('Lint')]), up({ behind, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'refresh');
  t('DS-1799 behind its base, a check still red on the base is still held', fixCall(tk, pr([ok('tests'), red('Lint')]), up({ behind, baseRead: read({ Lint: 'fail' }, { Lint: 'fail' }) }))?.call, 'held');
  t('DS-1799 behind its base, its own red check gets the base merge first', fixCall({ key: 'T-1' }, pr([ok('tests'), red('Lint')]), up({ behind, baseRead: read({ Lint: 'pass' }, { Lint: 'pass' }) }))?.fix?.kind, 'sync');
  t('#1327 once per head: updated at this head already, no second update: held on its merge base, which the next pass releases', fixCall({ ...bare, base_refresh: { head: HEAD, ok: false } }, pr([ok('tests'), red('Lint')]), up({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'held');
  t('#1327 with §3 pr-update-branch not yes, the same with no update', fixCall(bare, pr([ok('tests'), red('Lint')]), ctx({ baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'held');
  const NOW = Date.parse('2026-11-23T12:00:00Z');
  const done = (at, ok = true) => ({ ...bare, base_refresh: { head: HEAD, at, ok } });
  const waits = fixCall(done('2026-11-23T11:50:00Z'), pr([ok('tests'), red('Lint')]), up({ now: NOW, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }));
  t('#1330 updated at this head minutes ago (by the pass or the merge driver): it waits for the new head, no fix try', `${waits?.call} ${/updated from main at 2026-11-23 11:50 UTC.*waits for the run at its new head/.test(waits?.why ?? '')}`, 'wait true');
  t('#1330 past the wait, it goes its usual way', fixCall(done('2026-11-23T11:00:00Z'), pr([ok('tests'), red('Lint')]), up({ now: NOW, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) }))?.call, 'held');
  t('#1330 the wait is the merge driver\'s too (stale-base.mjs reads staleCall)', staleCall(done('2026-11-23T11:50:00Z'), HEAD, ['Lint'], read({ Lint: 'fail' }, { Lint: 'pass' }), { base: 'main', now: NOW })?.call, 'wait');
  t('#1330 and so is the refresh', JSON.stringify(staleCall({ key: 'T-1' }, HEAD, ['Lint'], read({ Lint: 'fail' }, { Lint: 'pass' }), { base: 'main' })?.checks), '["Lint"]');
  const d = draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: [red('Lint')] }, { repo: 'acme/widgets', base: 'main', refreshBase: true, baseRead: read({ Lint: 'fail' }, { Lint: 'pass' }) });
  t('#1327 a draft is updated the same way', `${d?.call} ${JSON.stringify(d?.checks)}`, 'refresh ["Lint"]');
}

// A PR that branched before its base went red, never classed base red, red on the check the base
// has since repaired at a commit it lacks, is updated from the base rather than re-run or given a fix try.
{
  const up = (o = {}) => ctx({ refreshBase: true, ...o });
  const R = 'acme/widgets', TIP = 'd'.repeat(40), REPAIR = 'e'.repeat(40), BROKE = 'f'.repeat(40);
  const runs = (c) => c ? JSON.stringify({ status: 'completed', conclusion: c }) : '';
  // main, newest first: TIP (green), REPAIR (green, the fix), BROKE (red), then the PR's merge base (green).
  const reads = (states, line = [TIP, REPAIR, BROKE]) => {
    const parents = [...line.slice(1), MB];
    const answers = {
      [`repos/${R}/compare/main...${HEAD}`]: JSON.stringify({ base_commit: { sha: TIP }, merge_base_commit: { sha: MB } }),
      [`repos/${R}/compare/${MB}...main?per_page=100`]: line.map((c, i) => `${c}\t${parents[i]}`).join('\n'),
    };
    for (const [sha, c] of Object.entries(states)) answers[`repos/${R}/commits/${sha}/check-runs?check_name=verify&filter=latest&per_page=100`] = runs(c);
    return makeBaseReads({ gh: (args) => (args[1] in answers ? { ok: true, out: answers[args[1]] } : { ok: false, out: '' }), repo: R, branch: 'main' }).forHead(HEAD);
  };
  const repaired = reads({ [TIP]: 'success', [REPAIR]: 'success', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1215 the repair commit is the oldest of the newest green streak after a red run since the merge base', repaired.repairedOnBase('verify'), REPAIR);
  t('DS-1215 the merge base itself was green, so the merge-base read alone saw nothing stale', `${repaired.atMergeBase('verify')} ${repaired.latestOnBase('verify')}`, 'pass pass');
  const call = staleCall({ key: 'T-1' }, HEAD, ['verify'], repaired, { base: 'main' });
  t('DS-1215 AC1/AC3 a PR never classed base red, red on the check the base repaired since, is updated, not re-run', `${call?.call} ${JSON.stringify(call?.checks)}`, 'refresh ["verify"]');
  const viaFix = fixCall({ key: 'T-1' }, pr([ok('tests'), red('verify')]), up({ baseRead: repaired }));
  t('DS-1215 AC1 the pass\'s fix tries update it too, with no fix try', `${viaFix?.call} ${JSON.stringify(viaFix?.checks)}`, 'refresh ["verify"]');
  const neverRed = reads({ [TIP]: 'success', [REPAIR]: 'success', [BROKE]: 'success', [MB]: 'success' });
  t('DS-1215 never red on the base since it branched: the PR\'s own, a fix try as before', `${neverRed.repairedOnBase('verify')} ${fixCall({ key: 'T-1' }, pr([ok('tests'), red('verify')]), up({ baseRead: neverRed }))?.call}`, 'null requeue');
  const stillRed = reads({ [TIP]: 'failure', [REPAIR]: 'success', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1215 still red on the base\'s newest run: no repair to update to', stillRed.repairedOnBase('verify'), null);
  const skipped = reads({ [TIP]: null, [REPAIR]: 'success', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1215 a commit with no completed run is passed over, not read as a break', skipped.repairedOnBase('verify'), REPAIR);
  const unread = reads({ [TIP]: 'success', [MB]: 'success' });
  t('DS-1215 a run that cannot be read: unknown, so nothing is updated on it', unread.repairedOnBase('verify'), null);
  t('DS-1215 a check its base red hold names at this head goes the hold\'s way, not this one', staleCall({ key: 'T-1', base_red: { head: HEAD, checks: ['verify'], cleared: [] } }, HEAD, ['verify'], stillRed, { base: 'main' }), null);
  t('DS-1514 AC2 and once the base passes it, the hold\'s way is the update', staleCall({ key: 'T-1', base_red: { head: HEAD, checks: ['verify'], cleared: [] } }, HEAD, ['verify'], repaired, { base: 'main' })?.call, 'refresh');
  const before = { key: 'T-1', base_refresh: { head: 'c'.repeat(40), at: '2026-11-01T00:00:00Z', ok: true, checks: ['verify'] } };
  t('DS-1215 P0 updated from the base for this check at an earlier head, red again on it after a base flake: no second update', staleCall(before, HEAD, ['verify'], repaired, { base: 'main' }), null);
  t('DS-1215 P0 so it goes its usual way, a fix try, not update after update', fixCall(before, pr([ok('tests'), red('verify')]), up({ baseRead: repaired }))?.call, 'requeue');
  t('DS-1215 P0 nor after an update for another check, so two checks flaking in turn cannot alternate updates', staleCall({ ...before, base_refresh: { ...before.base_refresh, checks: ['a11y'] } }, HEAD, ['verify'], repaired, { base: 'main' }), null);
  t('DS-1215 P0 an earlier update that was refused leaves it its update', JSON.stringify(staleCall({ ...before, base_refresh: { ...before.base_refresh, ok: false } }, HEAD, ['verify'], repaired, { base: 'main' })?.checks), '["verify"]');
  t('DS-1215 P0 red at its merge base as before, an earlier update does not stop that reading', JSON.stringify(staleCall(before, HEAD, ['verify'], read({ verify: 'fail' }, { verify: 'pass' }), { base: 'main' })?.checks), '["verify"]');
  t('DS-1215 once per head: updated at this head already and past the wait, the usual way',staleCall({ key: 'T-1', base_refresh: { head: HEAD, at: '2026-11-01T00:00:00Z', ok: true } }, HEAD, ['verify'], repaired, { base: 'main' }), null);
}

// DS-1514: while the base is red, a PR's checks that test the base under another workflow's name (a called
// workflow's jobs, `base tests / tests` for tests.yml's `tests`, which the base runs under its own name) fail
// with it. They are read against the base's run of that job: classed BASE RED and held, with nothing for the
// person, and once the base is repaired the PR is updated from it. This is the recurrence check (AC4).
{
  const up = (o = {}) => ctx({ refreshBase: true, ...o });
  const R = 'acme/widgets', BROKE = 'f'.repeat(40), TIP = 'd'.repeat(40), FIX = 'e'.repeat(40);
  const runs = (c) => c ? JSON.stringify({ status: 'completed', conclusion: c }) : '';
  // The base's workflows: base-tests.yml's job `base tests` calls tests.yml, which main runs on its pushes;
  // security.yml's job `security` calls scan.yml, only ever called, whose job is also named `tests`.
  // tests.yml's `shard` is a matrix job named with expressions, reported as `shard 2/4`.
  const TESTS_JOBS = 'jobs:\n  plan:\n    runs-on: ubuntu-latest\n  shard:\n    name: shard ${{ matrix.shard }}/${{ matrix.of }}\n    strategy:\n      matrix:\n        shard: [1, 2, 3, 4]\n        of: [4]\n  tests:\n    runs-on: ubuntu-latest\n';
  const testsYml = (on) => ({ file: '.github/workflows/tests.yml', text: `name: tests\n${on}${TESTS_JOBS}` });
  const WORKFLOWS = [
    testsYml('on:\n  pull_request:\n  push:\n    branches: [main]\n  workflow_call:\n'),
    { file: '.github/workflows/base-tests.yml', text: 'name: base tests\non:\n  push:\n    branches: [\'feat/**\']\njobs:\n  base:\n    name: base tests\n    uses: ./.github/workflows/tests.yml\n' },
    { file: '.github/workflows/security.yml', text: 'name: security\non: [pull_request]\njobs:\n  security:\n    uses: ./.github/workflows/scan.yml\n' },
    { file: '.github/workflows/scan.yml', text: 'name: scan\non: workflow_call\njobs:\n  tests:\n    runs-on: ubuntu-latest\n' },
  ];
  // main, newest first, over the PR's merge base (green): the base runs `tests` and `plan`, never `base tests / …`.
  const reads = (line, states, workflows = WORKFLOWS) => {
    const parents = [...line.slice(1), MB];
    const answers = {
      [`repos/${R}/compare/main...${HEAD}`]: JSON.stringify({ base_commit: { sha: line[0] }, merge_base_commit: { sha: MB } }),
      [`repos/${R}/compare/${MB}...main?per_page=100`]: line.map((c, i) => `${c}\t${parents[i]}`).join('\n'),
    };
    for (const sha of [...line, MB]) {
      for (const job of ['tests', 'plan', 'shard 2/4']) answers[`repos/${R}/commits/${sha}/check-runs?check_name=${encodeURIComponent(job)}&filter=latest&per_page=100`] = runs(states[sha]);
      for (const job of ['base tests / tests', 'base tests / plan', 'base tests / shard 2/4', 'security / tests']) answers[`repos/${R}/commits/${sha}/check-runs?check_name=${encodeURIComponent(job)}&filter=latest&per_page=100`] = runs(null);
    }
    return makeBaseReads({ gh: (args) => (args[1] in answers ? { ok: true, out: answers[args[1]] } : { ok: false, out: '' }), repo: R, branch: 'main', workflows: () => workflows }).forHead(HEAD);
  };
  const failing = [red('tests'), red('base tests / plan'), red('base tests / tests')];
  const redBase = reads([TIP, BROKE], { [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1514 AC1 a called job the base never runs by its name is read as the job it calls', `${redBase.atMergeBase('base tests / tests')} ${redBase.latestOnBase('base tests / tests')} ${redBase.latestOnBase('base tests / plan')}`, 'pass fail fail');
  const held = fixCall({ key: 'T-1' }, pr(failing), up({ baseRead: redBase }));
  t('DS-1514 AC1 a PR failing the base\'s base-testing jobs while the base is red is classed BASE RED and held, with no fix try', `${held?.call} ${held?.class} ${JSON.stringify(held?.base_red?.checks)}`, 'held base red ["tests","base tests / plan","base tests / tests"]');
  const draft = draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing }, up({ baseRead: redBase }));
  t('DS-1514 AC1 a draft the same', `${draft?.call} ${JSON.stringify(draft?.base_red?.checks)}`, 'held ["tests","base tests / plan","base tests / tests"]');
  const tk1514 = { key: 'T-1', base_red: { ...held.base_red, since: '2026-12-09T20:50:00Z', held: true } };
  t('DS-1514 AC1 still red on the base: it stays held', fixCall(tk1514, pr(failing), up({ baseRead: reads([TIP, BROKE], { [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' }) }))?.call, 'held');
  const repaired = reads([FIX, TIP, BROKE], { [FIX]: 'success', [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' });
  const after = fixCall(tk1514, pr(failing), up({ baseRead: repaired }));
  t('DS-1514 AC2/AC4 once the base is repaired, the held PR is updated from it, with no fix try and no rerun', `${after?.call} ${JSON.stringify(after?.checks)}`, 'refresh ["tests","base tests / plan","base tests / tests"]');
  t('DS-1514 AC2 and a held draft too', draftChecksFix(tk1514, { pr: 701, head: HEAD, failing }, up({ baseRead: repaired }))?.call, 'refresh');
  t('DS-1514 AC2 the merge driver reads it the same way (stale-base.mjs staleCall)', staleCall(tk1514, HEAD, failing.map((f) => f.name), repaired, { base: 'main' })?.call, 'refresh');
  const greenBase = reads([TIP], { [TIP]: 'success', [MB]: 'success' });
  t('DS-1514 a base-testing job red on a green base is the PR\'s own, a fix try as before', fixCall({ key: 'T-1' }, pr([ok('tests'), red('base tests / tests')]), up({ baseRead: greenBase }))?.call, 'requeue');
  // A ` / ` check from a job that calls none of the base's own workflows is the PR's, whatever its job is named:
  // `security / tests` failing beside a red base is not the base's `tests`, and goes to a fix try.
  t('DS-1514 AC1 a check named `<caller> / <job>` whose caller runs none of the base\'s workflows is never read as the base\'s job', `${redBase.atMergeBase('security / tests')} ${redBase.latestOnBase('security / tests')} ${redBase.repairedOnBase('security / tests')}`, 'null null null');
  const own = [...failing, red('security / tests')];
  const mixed = fixCall({ key: 'T-1' }, pr(own), up({ baseRead: redBase }));
  t('DS-1514 AC1 `security / tests` failing beside a red base is the PR\'s own: a fix try, not held as base red', `${mixed?.call} ${mixed?.base_red?.held === true}`, 'requeue false');
  t('DS-1514 AC1 a draft the same', draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: own }, up({ baseRead: redBase }))?.call, 'requeue');
  const secOnly = pr([ok('tests'), red('security / tests')]);
  t('DS-1514 AC2 once the base is repaired, a PR red on `security / tests` is not updated from the base: a fix try repairs it', fixCall({ key: 'T-1' }, secOnly, up({ baseRead: repaired }))?.call, 'requeue');
  t('DS-1514 AC2 nor does the merge driver update it, and a held PR updated for its base checks is not updated for it', `${staleCall({ key: 'T-1' }, HEAD, ['security / tests'], repaired, { base: 'main' })} ${JSON.stringify(staleCall(tk1514, HEAD, own.map((f) => f.name), repaired, { base: 'main' })?.checks)}`, 'null ["tests","base tests / plan","base tests / tests"]');
  const unread = reads([TIP, BROKE], { [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' }, []);
  t('DS-1514 with the base\'s workflows unread, no `<caller> / <job>` check is read as the base\'s job', unread.latestOnBase('base tests / tests'), null);
  // A called job named with expressions (a matrix leg) is read as the leg GitHub reports on the base.
  const shards = [...failing, red('base tests / shard 2/4')];
  const heldShard = fixCall({ key: 'T-1' }, pr(shards), up({ baseRead: redBase }));
  t('DS-1514 AC1 a called matrix job, `base tests / shard 2/4`, is read as the base\'s `shard 2/4` and held with the rest', `${redBase.latestOnBase('base tests / shard 2/4')} ${heldShard?.call} ${heldShard?.class}`, 'fail held base red');
  // The called workflow's `on:` as a sequence or a flow mapping runs on pushes as much as a block mapping does.
  const swap = (on) => [testsYml(on), ...WORKFLOWS.slice(1)];
  const shapes = ['on:\n  - push\n  - pull_request\n', 'on: {push: {branches: [main]}, workflow_call: {}}\n']
    .map((on) => reads([TIP, BROKE], { [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' }, swap(on)).latestOnBase('base tests / tests'));
  t('DS-1514 AC1 a called workflow whose `on:` is a sequence or a flow mapping is still the base\'s', shapes.join(' '), 'fail fail');
  // Each base commit's runs read in one call (runsByName), as the pass reads them: `base tests / tests` is
  // not among them, which is no run under that name, so it is still read as the base's `tests`.
  const listed = (line, states) => {
    const parents = [...line.slice(1), MB];
    const answers = {
      [`repos/${R}/compare/main...${HEAD}`]: JSON.stringify({ base_commit: { sha: line[0] }, merge_base_commit: { sha: MB } }),
      [`repos/${R}/compare/${MB}...main?per_page=100`]: line.map((c, i) => `${c}\t${parents[i]}`).join('\n'),
    };
    for (const sha of [...line, MB]) answers[`repos/${R}/commits/${sha}/check-runs?filter=latest&per_page=100`] = ['tests', 'plan']
      .map((name) => JSON.stringify({ name, status: 'completed', conclusion: states[sha], details_url: null })).join('\n');
    return makeBaseReads({ gh: (args) => (args[1] in answers ? { ok: true, out: answers[args[1]] } : { ok: false, out: '' }), repo: R, branch: 'main', workflows: () => WORKFLOWS }).forHead(HEAD);
  };
  const oneCall = listed([TIP, BROKE], { [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1514 AC1 with the base\'s runs read in one call, `base tests / tests` is read as the base\'s `tests`', `${oneCall.atMergeBase('base tests / tests')} ${oneCall.latestOnBase('base tests / tests')} ${oneCall.latestOnBase('base tests / plan')}`, 'pass fail fail');
  const heldOneCall = fixCall({ key: 'T-1' }, pr(failing), up({ baseRead: oneCall }));
  t('DS-1514 AC1 and a PR red on it with the base\'s `tests` red is classed BASE RED, not sent to a fix try', `${heldOneCall?.call} ${heldOneCall?.class}`, 'held base red');
  const repairedOneCall = listed([FIX, TIP, BROKE], { [FIX]: 'success', [TIP]: 'failure', [BROKE]: 'failure', [MB]: 'success' });
  t('DS-1514 AC2 and once the base is repaired, read in one call, the held PR is updated from it', `${repairedOneCall.repairedOnBase('base tests / tests')} ${fixCall(tk1514, pr(failing), up({ baseRead: repairedOneCall }))?.call}`, `${FIX} refresh`);
  // checkRunsAt itself keeps [] for a name with no run in the commit's one read, for a caller that needs a list.
  const lister = makeBaseReads({ gh: (args) => (args[1] === `repos/${R}/commits/${TIP}/check-runs?filter=latest&per_page=100` ? { ok: true, out: JSON.stringify({ name: 'tests', status: 'completed', conclusion: 'failure', details_url: null }) } : { ok: false, out: '' }), repo: R, branch: 'main', workflows: () => WORKFLOWS });
  t('DS-1514 checkRunsAt gives [] for a name the commit\'s one read has no run of', JSON.stringify(lister.checkRunsAt(TIP, 'base tests / tests')), '[]');
  // Which of a PR's checks the driver's red covers, one rule for needs-you and the pass.
  let callersRead = 0;
  const holds = driverHolds(['tests', 'shard 2/4', 'ci / lint'], () => { callersRead += 1; return workflowCallers(WORKFLOWS); });
  t('DS-1567 the callers are not read for a check with no caller in its name, or one the driver holds by name', `${holds('tests')} ${holds('lint')} ${holds('ci / lint')} ${callersRead}`, 'true false true 0');
  t('DS-1567 AC3 AC4 a called job is the driver\'s only where the driver holds the job it runs', ['base tests / tests', 'base tests / shard 2/4', 'base tests / plan', 'base tests / shard 1/4', 'security / tests', 'ci / build'].map(holds).join(' '), 'true true false false false false');
  t('DS-1567 and the callers are read once', callersRead, 1);
  t('DS-1567 a driver holding nothing covers nothing', driverHolds([], () => workflowCallers(WORKFLOWS))('base tests / tests'), false);
  // A hold beside a red check a person clears names it, and says it is theirs.
  const stateChecks = [{ name: 'PR title' }, { name: 'approval', kind: 'approval' }, { name: 'verdict', kind: 'verdict' }, { name: 'bot', kind: 'external', login: 'b' }];
  const beside = (more, o = {}) => draftChecksFix({ key: 'T-1' }, { pr: 701, head: HEAD, failing: [red('base tests / tests'), ...more.map((n) => red(n))] }, up({ baseRead: redBase, operator: [{ name: 'Flows image', command: 'rebuild it' }], stateChecks, ...o }));
  const theirs = beside(['Flows image', 'PR title', 'approval', 'verdict', 'bot']);
  t('DS-1567 AC6 a draft held on the base names the checks beside it that a person clears, not one a review does', `${theirs?.call} ${JSON.stringify(theirs?.theirs)}`, 'held ["Flows image","PR title","approval"]');
  t('DS-1567 AC6 and its reason gives the person\'s step', /yours to clear now: Flows image · rebuild it; PR title · /.test(theirs?.why ?? ''), true);
  t('DS-1861 AC2 and gives that step apart from the base\'s, for a ticket that is someone else\'s', `${theirs?.why === `${theirs?.beside?.base}. Red beside it and yours to clear now: ${theirs?.beside?.why}`} ${/yours/.test(theirs?.beside?.base ?? 'yours')} ${theirs?.beside?.checks.map((c) => `${c.name}: ${c.command}`)[0]}`, 'true false Flows image: rebuild it');
  t('DS-1567 AC6 the hold itself names only the base\'s check', JSON.stringify(theirs?.base_red?.checks), '["base tests / tests"]');
  t('DS-1567 AC6 held on the base alone, or beside a review\'s check, it names none', `${beside([])?.theirs} ${beside(['verdict', 'bot'])?.theirs}`, 'undefined undefined');
  const ready = fixCall({ key: 'T-1' }, pr([ok('tests'), ...['base tests / tests', 'PR title', 'approval', 'verdict', 'bot'].map((n) => red(n))]), up({ baseRead: redBase, stateChecks }));
  t('DS-1567 AC6 a ready PR names the state checks a person clears too, not one a review does', `${ready?.call} ${JSON.stringify(ready?.theirs)}`, 'held ["PR title","approval"]');
  t('DS-1567 AC6 and gives their step', /yours to clear now: PR title · a §4 State check/.test(ready?.why ?? ''), true);
  t('DS-1567 AC6 a ready PR beside an operator\'s check the same', JSON.stringify(fixCall({ key: 'T-1' }, pr([ok('tests'), red('base tests / tests'), red('Flows image')]), up({ baseRead: redBase, operator: [{ name: 'Flows image', command: 'rebuild it' }] }))?.theirs), '["Flows image"]');
}

// issue-1605: base red is judged by the failing tests inside a check, not by its name alone.
{
  const tests = (prT, baseT) => ({ failingTests: (f) => prT[f.name] ?? null, baseTests: (n, where) => baseT[`${n}@${where}`] ?? null });
  const SHARD = 'shard 1/6';
  // The job's latest run on the base passes: the merge base's failing set alone is compared.
  const GREEN_NOW = { [SHARD]: 'pass' };
  // AC4: the same check name with a different failing set: not base red, the fix try targets its own tests.
  const diff = fixCall({ key: 'T-1' }, pr([ok('tests'), red(SHARD)]), ctx({ baseRead: { ...read({ [SHARD]: 'fail' }, GREEN_NOW), ...tests(
    { [SHARD]: ['DS-226 AC1 FileVault on is reported', 'DS-226 AC4 fdesetup missing is unknown'] },
    { [`${SHARD}@merge-base`]: ['DS-763 AC4 the whole pass shell suite', 'DS-763 AC4 the stub that never exits is ended by the watch'] }) } }));
  t('issue-1605 AC1 same check red on the base, different failing tests: not base red, a fix try', `${diff?.call} ${diff?.base_red}`, 'requeue null');
  t('issue-1605 AC3 the pass line names the PR\'s own failing tests', diff?.fix.what, 'red: shard 1/6; red on main too, but failing its own tests there: shard 1/6 (DS-226 AC1 FileVault on is reported, DS-226 AC4 fdesetup missing is unknown)');
  t('issue-1605 AC1 the try\'s brief names them as the worker\'s', fixBrief({ fix: diff.fix }).includes('these of its failing tests are not failing there, so they are yours: DS-226 AC1 FileVault on is reported, DS-226 AC4 fdesetup missing is unknown'), true);
  // One shared test beside one of its own is still not base red; only the own one is named.
  const some = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }, GREEN_NOW), ...tests({ [SHARD]: ['A', 'B'] }, { [`${SHARD}@merge-base`]: ['A'] }) });
  t('issue-1605 AC1 any test not failing at the merge base makes it the PR\'s, naming only that one', `${some.red.length} ${JSON.stringify(some.mine.map((f) => f.own))} ${some.record}`, '0 [["B"]] null');
  // AC2/AC4: the same failing set: base red, held, as today.
  const same = fixCall({ key: 'T-1' }, pr([ok('tests'), red(SHARD)]), ctx({ baseRead: { ...read({ [SHARD]: 'fail' }, GREEN_NOW), ...tests({ [SHARD]: ['A', 'B'] }, { [`${SHARD}@merge-base`]: ['B', 'A', 'C'] }) } }));
  t('issue-1605 AC2 the same failing tests (or fewer) as the base: base red, held', `${same?.call} ${same?.class} ${JSON.stringify(same?.base_red?.checks)}`, 'held base red ["shard 1/6"]');
  // The base went red after the merge base: compared with the base's latest failing run of that job.
  const late2 = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'pass' }, { [SHARD]: 'fail' }), ...tests({ [SHARD]: ['X'] }, { [`${SHARD}@latest`]: ['Y'] }) });
  t('issue-1605 AC1 red on the base\'s latest run with other tests: the PR\'s', `${late2.red.length} ${JSON.stringify(late2.mine[0]?.own)}`, '0 ["X"]');
  // Either side unread, or naming no test: read by check name, as before.
  for (const [label, prT, baseT] of [['the PR\'s tests unread', {}, { [`${SHARD}@merge-base`]: ['A'] }], ['the base\'s tests unread', { [SHARD]: ['A'] }, {}],
    ['the base\'s log names no test', { [SHARD]: ['A'] }, { [`${SHARD}@merge-base`]: [] }]]) {
    const r = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }, GREEN_NOW), ...tests(prT, baseT) });
    t(`issue-1605 ${label}: base red by check name, as before`, `${r.red.length} ${r.mine.length}`, '1 0');
  }
  // The FAIL lines a job log gives, as the test names compared.
  const log = ['2026-11-27T10:00:00.1234567Z \x1b[31mFAIL\x1b[0m DS-226 AC1 FileVault on is reported: got on (want off)',
    '2026-11-27T10:00:01.0000000Z FAIL DS-226 AC1 FileVault on is reported: got 12 (want off)', 'FAIL src/a.test.ts (5.2 s)', 'ok   DS-1 passes', 'FAILURES above (3 checks passed)'].join('\n');
  t('issue-1605 AC1 a log\'s runner failure lines give its failing tests, once each, without what differs between runs', JSON.stringify(failingTestNames(log)), '["DS-226 AC1 FileVault on is reported","src/a.test.ts"]');
  t('issue-1605 an unread log names none', JSON.stringify(failingTestNames(null)), '[]');
  // Red at the merge base and on the base's latest run since: both failing sets are the base's.
  const both = { [`${SHARD}@merge-base`]: ['A'], [`${SHARD}@latest`]: ['A', 'X'] };
  const later = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }), ...tests({ [SHARD]: ['A', 'X'] }, both) });
  t('issue-1605 red at the merge base, a test the base broke since fails in the PR\'s run too: base red, held', `${later.red.length} ${later.mine.length} ${JSON.stringify(later.record?.checks)}`, '1 0 ["shard 1/6"]');
  const laterOwn = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }), ...tests({ [SHARD]: ['A', 'X', 'B'] }, both) });
  t('issue-1605 red at the merge base and since, a test neither fails: the PR\'s, naming only that one', `${laterOwn.red.length} ${JSON.stringify(laterOwn.mine[0]?.own)}`, '0 ["B"]');
  const latestUnread = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }), ...tests({ [SHARD]: ['A', 'X'] }, { [`${SHARD}@merge-base`]: ['A'] }) });
  t('issue-1605 red at the merge base, the latest run\'s tests unread: base red by check name', `${latestUnread.red.length} ${latestUnread.mine.length}`, '1 0');
  const latestNone = baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }, { [SHARD]: null }), ...tests({ [SHARD]: ['A', 'X'] }, { [`${SHARD}@merge-base`]: ['A'] }) });
  t('issue-1605 red at the merge base, the latest run on the base unread: base red by check name', `${latestNone.red.length} ${latestNone.mine.length}`, '1 0');
  // A suite tests/run.sh retried: its first run's failures are not this run's.
  const retried = ['== tests/test_a.mjs', 'ok: 3', 'retried: failed its first run, passed its retry', '-- first run', 'FAIL flaky one: got x', 'FAIL 1 check(s) failed',
    '== tests/test_b.mjs', 'ok: 2', '-- first run', 'FAIL b first only: got y', '-- retry', 'FAIL b both: got z', '2026-11-27T10:00:00.1Z FAIL 3 check(s) failed', 'FAIL 2 check(s)', 'FAIL: 4 checks failed'].join('\n');
  t('issue-1605 P0 a retried suite\'s first run and a suite\'s count line name no failing test', JSON.stringify(failingTestNames(retried)), '["b both"]');
  const counts = (n) => baseSplit([red(SHARD)], HEAD, null, { ...read({ [SHARD]: 'fail' }, GREEN_NOW), failingTests: () => failingTestNames(`FAIL A: x\nFAIL ${n} check(s) failed`), baseTests: () => failingTestNames('FAIL A: x\nFAIL B: y\nFAIL 2 check(s) failed') });
  t('issue-1605 P0 a PR failing fewer of the base\'s tests, with its own count line: base red', `${counts(1).red.length} ${counts(1).mine.length}`, '1 0');
  // Other runners' failure lines, and junit cases a log prints.
  const runners = ['2026-11-27T10:00:00.1Z FAILED tests/test_x.py::test_one - AssertionError: no', '--- FAIL: TestParse (0.01s)', 'FAIL\tgithub.com/acme/parse\t0.012s',
    '@acme/web:test: FAIL src/b.test.ts (2.1 s)', '<testsuite name="s"><testcase classname="pkg.Mod" name="it works" time="0.1"><failure message="x"/></testcase>',
    '<testcase classname="pkg.Mod" name="passes" time="0.1"/><testcase classname="pkg.Mod" name="errs" time="0.2">', '<error message="boom"/></testcase></testsuite>'].join('\n');
  t('issue-1605 gap pytest, go, task-prefixed Jest lines and junit failure and error cases give failing tests', JSON.stringify(failingTestNames(runners)),
    '["tests/test_x.py::test_one","TestParse","github.com/acme/parse","src/b.test.ts","pkg.Mod.it works","pkg.Mod.errs"]');
  // DS-1537: the suites a failed log names failing, with the FAIL lines naming them, for the diagnosis.
  const ghLine = (l) => `CI (shard 3/6)\tRun tests\t2026-12-10T10:00:00.1234567Z ${l}`;
  const shardLog = [ghLine('== tests/test_a.mjs'), ghLine('ok: 4'), ghLine('== timezone'), ghLine('FAIL DS-9 AC1 midnight rolls over: got 23 (want 0)'), ghLine('FAIL 1 check(s) failed'),
    ghLine('== tests/test_b.mjs'), ghLine('-- first run'), ghLine('FAIL b flaked: got x'), ghLine('-- retry'), ghLine('ok: 2'), ghLine(''), ghLine('FAILURES above (6 checks passed)'), ghLine('failed suites: test_tz.sh')].join('\n');
  // Compared as a boolean: tests/run.sh fails a suite whose output prints a FAIL line.
  t('DS-1537 AC1 a tests/run.sh log gives the heading each failing line sits under and its failed suites line, a retried first run aside',
    JSON.stringify(failingSuites(shardLog)) === JSON.stringify({ lines: ['FAIL DS-9 AC1 midnight rolls over: got 23 (want 0)', 'failed suites: test_tz.sh'], lineSuites: ['timezone', null], suites: ['timezone', 'test_tz.sh'] }), true);
  const twoSuites = [ghLine('== test_tz.sh'), ghLine('FAIL tz broke: got 23'), ghLine('== test_cart.sh'), ghLine('FAIL cart broke: got 0'), ghLine('failed suites: test_tz.sh test_cart.sh')].join('\n');
  t('DS-1669 each failing line keeps the suite it sits under, and the failed suites line none', JSON.stringify(failingSuites(twoSuites).lineSuites), '["test_tz.sh","test_cart.sh",null]');
  const overCap = failingSuites([ghLine('== test_tz.sh'), ...Array.from({ length: 15 }, (_, i) => ghLine(`FAIL tz ${i}: got 23`)), ghLine('== test_cart.sh'),
    ...Array.from({ length: 10 }, (_, i) => ghLine(`FAIL cart ${i}: got 0`)), ghLine('failed suites: test_tz.sh test_cart.sh')].join('\n'));
  t('DS-1669 P1 past the line cap the failed suites line is still kept, last, after the first 20 test lines',
    `${overCap.lines.length} ${overCap.lines.at(-1)} ${overCap.lineSuites.at(-1)} ${overCap.lineSuites.filter((s) => s === 'test_cart.sh').length}`, '21 failed suites: test_tz.sh test_cart.sh null 5');
  const cutWhole = failingSuites([ghLine('== test_tz.sh'), ...Array.from({ length: 25 }, (_, i) => ghLine(`FAIL tz ${i}: got 23`)), ghLine('== test_cart.sh'),
    ...Array.from({ length: 3 }, (_, i) => ghLine(`FAIL cart ${i}: got 0`)), ghLine('failed suites: test_tz.sh test_cart.sh')].join('\n'));
  t('DS-1669 P1 a suite past the line cap keeps its first line, so its heading still pairs with its file',
    `${cutWhole.lines.length} ${JSON.stringify([...new Set(cutWhole.lineSuites)])} ${cutWhole.lines.at(-2) === 'FAIL cart 0: got 0'}`, '22 ["test_tz.sh","test_cart.sh",null] true');
  const sameText = failingSuites([ghLine('== test_tz.sh'), ghLine('FAIL broke: got 0'), ghLine('== test_cart.sh'), ghLine('FAIL broke: got 0'), ghLine('failed suites: test_tz.sh test_cart.sh')].join('\n'));
  t('DS-1669 P1 the same line under two suites is kept for each', JSON.stringify(sameText.lineSuites), '["test_tz.sh","test_cart.sh",null]');
  t('DS-1537 AC1 Jest, pytest and go lines give their file, file and test', JSON.stringify(failingSuites(runners).suites), '["tests/test_x.py","TestParse","github.com/acme/parse","src/b.test.ts"]');
  const lastFlaked = [ghLine('== tests/test_c.mjs'), ghLine('FAIL c broke: got y'), ghLine('== tests/test_d.mjs'), ghLine('-- first run'), ghLine('FAIL d flaked: got z'),
    ghLine(''), ghLine('flaked: test_d.mjs'), ghLine('failed suites: test_c.mjs')].join('\n');
  t('DS-1537 the failed suites line after a last suite that flaked is still read', JSON.stringify(failingSuites(lastFlaked).suites), '["tests/test_c.mjs","test_c.mjs"]');
  t('DS-1537 a Vitest failure line gives its file, not the test path after it', JSON.stringify(failingSuites(' FAIL  src/x.test.ts > clock > rolls over').suites), '["src/x.test.ts"]');
  t('DS-1537 an unread log names none', JSON.stringify(failingSuites(undefined)), '{"lines":[],"lineSuites":[],"suites":[]}');
  // The reads, through gh: the PR's job by name in its failed run, the base's by the job in its check run's URL.
  const R = 'acme/widgets', JOB_PR = '140393593637', JOB_BASE = '777';
  const answers = {
    [`repos/${R}/compare/main...${HEAD}`]: JSON.stringify({ base_commit: { sha: 'c'.repeat(40) }, merge_base_commit: { sha: MB } }),
    [`repos/${R}/commits/${MB}/check-runs?check_name=${encodeURIComponent(SHARD)}&filter=latest&per_page=100`]: JSON.stringify({ status: 'completed', conclusion: 'failure', details_url: `https://github.com/${R}/actions/runs/1/job/${JOB_BASE}` }),
    [`repos/${R}/compare/${MB}...main?per_page=100`]: '',
    [`repos/${R}/actions/runs/45965634008/jobs?per_page=100`]: JOB_PR,
    [`repos/${R}/actions/jobs/${JOB_PR}/logs`]: 'FAIL DS-226 AC1 FileVault on is reported: got x\n',
    [`repos/${R}/actions/jobs/${JOB_BASE}/logs`]: 'FAIL DS-763 AC4 the whole pass shell suite: got y\n',
    [`repos/${R}/actions/runs/1/jobs?per_page=100`]: `${JOB_BASE}\n888\n889\n`,
    [`repos/${R}/actions/jobs/888/logs`]: 'FAIL DS-9 another shard\'s test: got z\n',
    [`repos/${R}/actions/jobs/889/logs`]: 'one or more shards failed\n',
  };
  const calls = [];
  const gh = (args) => { calls.push(args); const out = answers[args[1]]; return out == null ? { ok: false, out: '' } : { ok: true, out }; };
  const br = makeBaseReads({ gh, repo: R, branch: 'main' }).forHead(HEAD);
  t('issue-1605 the PR\'s failing tests are read from its job of that name', JSON.stringify(br.failingTests(red(SHARD, '45965634008'))), '["DS-226 AC1 FileVault on is reported"]');
  t('issue-1605 the job is picked by its name, with the steps it failed at', calls.find((a) => a[1].includes('/runs/45965634008/jobs'))?.[3], `[.jobs[] | select(.name == "${SHARD}") | ${STEPS_JQ}][0] // empty`);
  t('issue-1605 the base\'s failing tests are read from every failed job of its failed run at the merge base', JSON.stringify(br.baseTests(SHARD, 'merge-base')), '["DS-763 AC4 the whole pass shell suite","DS-9 another shard\'s test"]');
  t('issue-1605 the run\'s failed jobs are picked by conclusion, each with the steps it failed at', calls.find((a) => a[1] === `repos/${R}/actions/runs/1/jobs?per_page=100`)?.[4], `.jobs[] | select(.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure") | ${STEPS_JQ}`);
  // A test the base fails in another shard of that run is the base's, whichever shard the PR ran it in.
  const moved = baseSplit([red(SHARD, '45965634008')], HEAD, null, { ...br, failingTests: () => ['DS-9 another shard\'s test'] });
  t('issue-1605 a base test that ran in another shard on the base: base red, held', `${moved.red.length} ${moved.mine.length}`, '1 0');
  const crashed = makeBaseReads({ gh: (args) => (args[1] === `repos/${R}/actions/jobs/${JOB_BASE}/logs` ? { ok: true, out: 'Error: the runner lost its connection\n' } : gh(args)), repo: R, branch: 'main' }).forHead(HEAD);
  t('issue-1605 the base\'s job of that name naming no test (a crash): none, so read by name', JSON.stringify(crashed.baseTests(SHARD, 'merge-base')), '[]');
  const split = baseSplit([red(SHARD, '45965634008')], HEAD, null, br);
  t('issue-1605 AC1 end to end through the reads: not base red', `${split.red.length} ${JSON.stringify(split.mine[0]?.own)}`, '0 ["DS-226 AC1 FileVault on is reported"]');
}

// DS-1676: a check whose log names no test (a line budget, a gate job) is judged by the step its job fails
// at. Fixture: PR #2626's plan and tests jobs, and main's tests job red on a shard (ds1676_pr2626_checks.json).
{
  const FX = JSON.parse(readFileSync(new URL('./fixtures/ds1676_pr2626_checks.json', import.meta.url), 'utf8'));
  const R = 'acme/widgets', PR_RUN = FX.pr.run, MAIN_RUN = FX.main.run;
  // Main's plan red at its static checks (a run of its own: main never runs the line-budget step).
  const MAIN_PLAN = { run: '9000', job: { name: 'plan', databaseId: 9001, conclusion: 'failure', steps: [{ name: 'Static checks', conclusion: 'failure' }] } };
  const failedOf = (j) => j.steps.filter((s) => s.conclusion === 'failure').map((s) => s.name);
  // gh's answer to STEPS_JQ for a job: its id, then the steps it failed at.
  const tsv = (j) => [j.databaseId, ...failedOf(j)].join('\t');
  const baseRuns = (plan) => [
    { name: 'tests', status: 'completed', conclusion: 'failure', details_url: `https://github.com/${R}/actions/runs/${MAIN_RUN}/job/${FX.main.jobs[1].databaseId}` },
    { name: 'plan', status: 'completed', conclusion: plan, details_url: plan === 'failure' ? `https://github.com/${R}/actions/runs/${MAIN_PLAN.run}/job/${MAIN_PLAN.job.databaseId}` : null },
  ];
  const reads = (plan) => makeBaseReads({ repo: R, branch: 'main', gh: (args) => {
    const path = args[1];
    if (path === `repos/${R}/compare/main...${HEAD}`) return { ok: true, out: JSON.stringify({ base_commit: { sha: MB }, merge_base_commit: { sha: MB } }) };
    if (path === `repos/${R}/compare/${MB}...main?per_page=100`) return { ok: true, out: '' };
    if (path === `repos/${R}/commits/${MB}/check-runs?filter=latest&per_page=100`) return { ok: true, out: baseRuns(plan).map((r) => JSON.stringify(r)).join('\n') };
    if (path === `repos/${R}/actions/runs/${PR_RUN}/jobs?per_page=100`) {
      const name = /select\(\.name == "([^"]+)"\)/.exec(args[3])?.[1];
      const j = FX.pr.jobs.find((x) => x.name === name);
      return { ok: true, out: j ? tsv(j) : '' };
    }
    if (path === `repos/${R}/actions/runs/${MAIN_RUN}/jobs?per_page=100`) return { ok: true, out: FX.main.jobs.map(tsv).join('\n') };
    if (path === `repos/${R}/actions/runs/${MAIN_PLAN.run}/jobs?per_page=100`) return { ok: true, out: tsv(MAIN_PLAN.job) };
    // Every job log here names no failing test (a line budget, a gate job): only the steps can tell.
    if (/\/actions\/jobs\/\d+\/logs$/.test(path)) return { ok: true, out: '##[error]Process completed with exit code 1.\n' };
    return { ok: false, out: '' };
  } }).forHead(HEAD);
  const prCheck = (name) => ({ ...red(name, PR_RUN), errors: failureLines(FX.pr.annotations[name]) });
  const LINE_BUDGET = 'desk/bin/pass.mjs grows from 10851 lines at the base to 10880, and the base is already over its recorded 10520: new code goes in a module under desk/bin/pass/ or beside the script';

  // AC1: the same step red on main: main's red, held as today.
  const sameStep = reads('failure');
  t('DS-1676 AC1 the PR\'s and main\'s failing steps are read from their jobs', `${JSON.stringify(sameStep.failingSteps(red('tests', PR_RUN)))} ${JSON.stringify(sameStep.baseSteps('tests', 'merge-base'))}`, '["Every shard passed"] ["Every shard passed"]');
  const ac1 = fixCall({ key: 'T-1' }, pr([prCheck('tests')]), ctx({ baseRead: sameStep }));
  t('DS-1676 AC1 red on main at the same step: held as main\'s, no fix try', `${ac1?.call} ${ac1?.class} ${JSON.stringify(ac1?.base_red?.checks)}`, 'held base red ["tests"]');

  // AC2: red on main at another step: the PR's own, sent to a fix try with the failing step's error line.
  const otherStep = reads('failure');
  const split = baseSplit([red('plan', PR_RUN), red('tests', PR_RUN)], HEAD, null, otherStep);
  t('DS-1676 AC2 red on main at another step: the PR\'s own, naming its step; the gate job at main\'s step stays main\'s',
    `${split.mine.map((f) => `${f.name}:${JSON.stringify(f.own_steps)}`).join(',')} ${split.red.map((f) => f.name).join(',')}`, 'plan:["The script line counts do not rise"] tests');
  const ac2 = fixCall({ key: 'T-1' }, pr([prCheck('plan'), prCheck('tests')]), ctx({ baseRead: otherStep }));
  t('DS-1676 AC2 it goes to a fix try, not to the person', `${ac2?.call} ${ac2?.stuck} ${fixClass(ac2?.fix, { key: 'T-1' }).class}`, 'requeue undefined application defect');
  t('DS-1676 AC2 AC3 the reason names the step and quotes its error line, the file and its line counts', ac2?.fix.what,
    `red: plan; failing on its own change: plan (at "The script line counts do not rise", a step main does not fail at): ${LINE_BUDGET}`);
  t('DS-1676 AC2 the try keeps the step as the check\'s own', JSON.stringify(ac2?.fix.checks.map((c) => c.own_steps)), '[["The script line counts do not rise"]]');
  t('DS-1676 AC2 the brief tells the worker that failure is theirs', fixBrief({ fix: ac2.fix }).includes('It is red on main too, but at another step: it fails at "The script line counts do not rise", which main does not, so that failure is yours'), true);

  // AC2: passing on main: a fix try with the error line, as the PR's own.
  const ac2Green = fixCall({ key: 'T-1' }, pr([prCheck('plan')]), ctx({ baseRead: reads('success') }));
  t('DS-1676 AC2 AC3 passing on main: a fix try whose reason quotes the file and its line counts', `${ac2Green?.call} ${ac2Green?.fix.what}`,
    `requeue red: plan; failing on its own change: plan (main passes it): ${LINE_BUDGET}`);

  // AC2: #2626 itself. Its tests gate was red on main where it branched and green there since (stale),
  // beside its own plan: an update or a sync try moves nothing, so no refresh; the fix try takes plan.
  const stale = { ...read({ tests: 'fail', plan: 'pass' }, { tests: 'pass', plan: 'pass' }), repairedOnBase: () => null };
  const both = [{ name: 'tests', runId: PR_RUN }, { name: 'plan', runId: PR_RUN }];
  t('DS-1676 AC2 the stale gate alone is still updated from main', staleCall({ key: 'T-1' }, HEAD, ['tests'], stale)?.call, 'refresh');
  t('DS-1676 AC2 beside a check that passes on main: no update, no sync try', staleCall({ key: 'T-1' }, HEAD, both, stale), null);
  const sync = fixCall({ key: 'T-1' }, pr([prCheck('tests'), prCheck('plan')]), ctx({ baseRead: stale, refreshBase: true, formatBase: true }));
  t('DS-1676 AC2 so the pass sends a fix try, not the sync try that left #2626 stuck', `${sync?.call} ${sync?.fix?.kind} ${/^red: tests, plan|^red: plan/.test(sync?.fix?.what ?? '')}`, 'requeue checks true');
  // A check red on main where it branched, but at another step there, is not stale: the PR's own.
  // As base-reads.mjs reads them: the PR's steps from its run, so none for a check with no run id.
  const steps = { failingSteps: (f) => (f.name === 'plan' && f.runId ? ['The script line counts do not rise'] : null), baseSteps: (n) => (n === 'plan' ? ['Static checks'] : null) };
  const staleSteps = { ...read({ plan: 'fail' }, { plan: 'pass' }), repairedOnBase: () => null, ...steps };
  t('DS-1676 AC2 red where it branched at another step than main\'s: not stale, no update', `${JSON.stringify(staleChecks({ key: 'T-1' }, HEAD, [{ name: 'plan', runId: PR_RUN }], staleSteps))} ${staleCall({ key: 'T-1' }, HEAD, [{ name: 'plan', runId: PR_RUN }], staleSteps)}`, '[] null');
  t('DS-1676 AC2 by name alone (no run to read its steps) it is stale, as before', JSON.stringify(staleChecks({ key: 'T-1' }, HEAD, ['plan'], staleSteps)), '["plan"]');
  // Either side's steps unread: by the check's name, as before.
  for (const [label, o] of [['the PR\'s steps unread', { failingSteps: () => null, baseSteps: () => ['Static checks'] }], ['main\'s steps unread', { failingSteps: () => ['x'], baseSteps: () => null }]]) {
    const r = baseSplit([red('plan', PR_RUN)], HEAD, null, { ...read({ plan: 'fail' }), ...o });
    t(`DS-1676 AC1 ${label}: main's red by check name, as before`, `${r.red.length} ${r.mine.length}`, '1 0');
  }
  // Its failing tests read on both sides and all failing on main too: main's, whatever step it also fails at.
  const sameTests = { failingTests: () => ['tests/a.mjs'], baseTests: () => ['tests/a.mjs'], failingSteps: () => ['Run tests', 'Upload results'], baseSteps: () => ['Run tests'] };
  const tied = baseSplit([red('tests', PR_RUN)], HEAD, null, { ...read({ tests: 'fail' }), ...sameTests });
  t('DS-1676 AC1 the same failing tests as main\'s: main\'s red, its other failing step not read as its own', `${tied.red.length} ${tied.mine.length}`, '1 0');
  // The stale reading decides as baseSplit does: red where it branched on the same tests as main, at a
  // step of its own too, and green on main since, it is stale (updated from main), not the PR's own.
  const tiedStale = { ...read({ tests: 'fail' }, { tests: 'pass' }), repairedOnBase: () => null, ...sameTests };
  const tiedSplit = baseSplit([red('tests', PR_RUN)], HEAD, null, tiedStale);
  t('DS-1676 AC1 the same failing tests as main where it branched: stale, and main\'s red to baseSplit alike',
    `${JSON.stringify(staleChecks({ key: 'T-1' }, HEAD, [{ name: 'tests', runId: PR_RUN }], tiedStale))} ${staleCall({ key: 'T-1' }, HEAD, [{ name: 'tests', runId: PR_RUN }], tiedStale)?.call} ${tiedSplit.red.length} ${tiedSplit.mine.length}`, '["tests"] refresh 1 0');

  // The merge driver hands stale-base.mjs every red check but the state checks; it keeps the ones a worker
  // fixes (workerChecks), as the pass hands staleBase, so a red check build, operator check or pre-merge
  // step beside the stale gate does not hold the update off.
  const opCtx = { builds: [{ name: 'preview', command: 'build it' }], operator: [{ name: 'deploy', command: 'ask ops' }], premerge: [{ name: 'migrate', command: 'run it' }], steps: () => null };
  const driverRed = [{ name: 'tests', runId: PR_RUN }, { name: 'preview', runId: PR_RUN }, { name: 'deploy', runId: PR_RUN }, { name: 'migrate', runId: PR_RUN }];
  const kept = workerChecks(driverRed, opCtx);
  const opPass = { ...read({ tests: 'fail', preview: 'pass', deploy: 'pass', migrate: 'pass' }, { tests: 'pass' }), repairedOnBase: () => null };
  t('DS-1676 AC2 the driver keeps only the checks a worker fixes', kept.map((f) => f.name).join(','), 'tests');
  t('DS-1676 AC2 so a red build, operator or pre-merge check (green on main) beside the stale gate leaves the update to the driver as to the pass',
    `${staleCall({ key: 'T-1' }, HEAD, kept, opPass)?.call} ${staleCall({ key: 'T-1' }, HEAD, driverRed, opPass)}`, 'refresh null');
}

// Each base commit's check runs are read once and every job answered from that read, so a walk for a
// job the base never runs costs one call per commit, shared by every job and PR, not one per job per
// commit. With that read failing, each job is read by its name as before.
{
  const R = 'acme/widgets', TIP = 'd'.repeat(40), C2 = 'e'.repeat(40);
  const line = [TIP, C2], parents = [C2, MB];
  const all = (rows) => rows.map(([name, conclusion]) => JSON.stringify({ name, status: 'completed', conclusion, details_url: null })).join('\n');
  const answers = {
    [`repos/${R}/compare/main...${HEAD}`]: JSON.stringify({ base_commit: { sha: TIP }, merge_base_commit: { sha: MB } }),
    [`repos/${R}/compare/${MB}...main?per_page=100`]: line.map((c, i) => `${c}\t${parents[i]}`).join('\n'),
    [`repos/${R}/commits/${TIP}/check-runs?filter=latest&per_page=100`]: all([['plan', 'success']]),
    [`repos/${R}/commits/${C2}/check-runs?filter=latest&per_page=100`]: all([['plan', 'success'], ['shard 1/2', 'success']]),
    [`repos/${R}/commits/${MB}/check-runs?filter=latest&per_page=100`]: all([['shard 1/2', 'failure']]),
  };
  const byName = (sha, name, c) => { answers[`repos/${R}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`] = c ? JSON.stringify({ status: 'completed', conclusion: c }) : ''; };
  for (const sha of [...line, MB]) byName(sha, 'tests', null);
  byName(TIP, 'shard 1/2', null); byName(C2, 'shard 1/2', 'success'); byName(MB, 'shard 1/2', 'failure');
  const make = (drop = () => false) => {
    const calls = [];
    const gh = (args) => { calls.push(args[1]); return args[1] in answers && !drop(args[1]) ? { ok: true, out: answers[args[1]] } : { ok: false, out: '' }; };
    return { br: makeBaseReads({ gh, repo: R, branch: 'main' }).forHead(HEAD), calls };
  };
  const { br, calls } = make();
  const got = `${br.latestOnBase('tests')} ${br.latestOnBase('tests', { held: true })} ${br.repairedOnBase('tests')} ${br.latestOnBase('shard 1/2')} ${br.repairedOnBase('shard 1/2')} ${br.atMergeBase('shard 1/2')}`;
  t('every job is answered from one read per base commit, as the by-name reads answered it', got, `null null null pass ${C2} fail`);
  t('a job the base never runs and one it runs cost one call per commit in all', calls.filter((c) => c.includes('/check-runs')).length, 3);
  t('no job is read by its name while the commit read works', calls.filter((c) => c.includes('check_name=')).length, 0);
  const unread = make((u) => /check-runs\?filter=latest/.test(u));
  const old = `${unread.br.latestOnBase('tests')} ${unread.br.latestOnBase('shard 1/2')} ${unread.br.repairedOnBase('shard 1/2')}`;
  t('with the commit read failing, each job is read by its name as before', `${old} ${unread.calls.filter((c) => c.includes('check_name=tests&')).length}`, `null pass ${C2} 3`);
}

// With `disk`, what does not change is kept from one reader (a pass) to the next: a commit's completed
// check runs, the ETag of one still running, a log GitHub failed, and a check the base never ran; and
// the ETag of where a head stands, the base's commits up to the tip it read, a finished job's tests.
{
  const R = 'acme/widgets', TIP = 'd'.repeat(40), C2 = 'e'.repeat(40);
  const file = join(scratch('base-disk-'), 'base-reads.json');
  const http = (status, body = '', etag = null) => `HTTP/2.0 ${status} ${status === 304 ? 'Not Modified' : 'OK'}\r\n${etag ? `Etag: ${etag}\r\n` : ''}\r\n${body}`;
  const page = (rows) => JSON.stringify({ total_count: rows.length, check_runs: rows.map(([name, status, conclusion]) => ({ name, status, conclusion, details_url: null })) });
  const runsAt = (sha) => `repos/${R}/commits/${sha}/check-runs?filter=latest&per_page=100`;
  const standsAt = `repos/${R}/compare/main...${HEAD}`, sinceMb = `repos/${R}/compare/${MB}...main?per_page=100`;
  const stands = (tip) => JSON.stringify({ base_commit: { sha: tip }, merge_base_commit: { sha: MB, commit: { committer: { date: '2026-12-01T00:00:00Z' } } } });
  const answers = {
    [standsAt]: { ok: true, out: http(200, stands(TIP), '"b1"') },
    [sinceMb]: { ok: true, out: `${TIP}\t${C2}\n${C2}\t${MB}` },
    [`repos/${R}/actions/runs/7/jobs?per_page=100`]: { ok: true, out: '3' },
    [`repos/${R}/actions/jobs/3/logs`]: { ok: true, out: '--- FAIL: TestWidget\n' },
    [runsAt(TIP)]: { ok: true, out: http(200, page([['plan', 'completed', 'success']]), '"t1"') },
    [runsAt(C2)]: { ok: true, out: http(200, page([['plan', 'in_progress', null]]), '"c1"') },
    [runsAt(MB)]: { ok: true, out: http(200, page([['plan', 'completed', 'success']]), '"m1"') },
    [`repos/${R}/actions/runs/9/jobs?per_page=100`]: { ok: true, out: '1' },
    [`repos/${R}/actions/runs/8/jobs?per_page=100`]: { ok: true, out: '2' },
    [`repos/${R}/actions/jobs/1/logs`]: { ok: false, out: 'gh: Not Found (HTTP 404)' },
    [`repos/${R}/actions/jobs/2/logs`]: { ok: false, code: 75, out: 'desk gh wrapper: this worker read was not sent' },
  };
  const pass = () => {
    const calls = [], disk = openCache(file);
    const gh = (args) => {
      calls.push(args);
      // A conditional read whose ETag is still the answer's is a 304, as gh gives it (a non-zero exit).
      const sentTag = args.find((a) => a.startsWith('If-None-Match: '))?.slice('If-None-Match: '.length);
      if (sentTag && answers[args[1]]?.out?.includes(`Etag: ${sentTag}\r\n`)) return { ok: false, out: http(304) };
      return answers[args[1]] ?? { ok: false, out: '' };
    };
    const reads = makeBaseReads({ gh, repo: R, branch: 'main', disk });
    return { reads, br: reads.forHead(HEAD), calls, disk, n: (path) => calls.filter((a) => a[1] === path).length };
  };
  const one = pass();
  const first = `${one.br.latestOnBase('plan')} ${one.br.latestOnBase('lint')} ${JSON.stringify(one.reads.checkRunsAt(C2, 'plan'))} ${one.br.failingTests({ runId: '9', name: 'x' })} ${one.br.failingTests({ runId: '8', name: 'x' })}`;
  t('DS-1399 the first pass reads as before', first, 'pass null [{"status":"in_progress","conclusion":null,"details_url":null}] null null');
  t('DS-1399 AC4 a check no base commit ran is recorded on the repo\'s disk with the commits walked', JSON.stringify(one.disk.get('never-on-base:lint')), `{"walked":3,"tip":"${TIP}"}`);
  const oneTests = JSON.stringify(one.br.failingTests({ runId: '7', name: 'x' }));
  one.disk.save();
  const two = pass();
  t('DS-1399 AC4 the next walk for that check is skipped: no commit\'s check runs read', `${two.br.latestOnBase('lint')} ${two.calls.filter((a) => a[1].includes('/check-runs')).length}`, 'null 0');
  t('DS-1399 AC2 a commit whose runs were all completed comes from disk with no request', `${two.br.latestOnBase('plan')} ${two.n(runsAt(TIP))}`, 'pass 0');
  const c2 = JSON.stringify(two.reads.checkRunsAt(C2, 'plan'));
  const sent = two.calls.find((a) => a[1] === runsAt(C2));
  t('DS-1399 AC3 a commit with a run in progress is read again, conditionally with its stored ETag', `${sent?.includes('-i')} ${sent?.includes('If-None-Match: "c1"')}`, 'true true');
  t('DS-1399 AC3 its 304 is answered with the runs kept', c2, '[{"status":"in_progress","conclusion":null,"details_url":null}]');
  two.br.failingTests({ runId: '9', name: 'x' }); two.br.failingTests({ runId: '8', name: 'x' });
  t('DS-1399 AC1 a job log GitHub failed is not asked for again within the day', two.n(`repos/${R}/actions/jobs/1/logs`), 0);
  t('DS-1399 AC1 one the budget held (never sent) is asked for again', two.n(`repos/${R}/actions/jobs/2/logs`), 1);
  const later = openCache(file, { now: Date.now() + 25 * 60 * 60 * 1000 });
  t('DS-1399 AC1 a failure is remembered for a day only', later.get('failed:job-log:1'), undefined);
  t('DS-1251 the first pass read a finished job\'s failing tests', oneTests, '["TestWidget"]');
  t('DS-1251 it read where the head stands with -i, to keep the ETag, and the base\'s commits up to the tip it read', `${one.calls.find((a) => a[1] === standsAt)?.includes('-i')} ${one.n(sinceMb)} ${JSON.stringify(one.reads.baseAtOf(HEAD))}`,
    `true 1 {"base_sha":"${TIP}","merge_base":"${MB}","merge_base_at":"2026-12-01T00:00:00Z"}`);
  const stood = two.calls.find((a) => a[1] === standsAt);
  t('DS-1251 the next pass reads where the head stands with its kept ETag, and its 304 gives the same answer', `${stood?.includes('If-None-Match: "b1"')} ${two.reads.mergeBaseOf(HEAD)}`, `true ${MB}`);
  t('DS-1251 the base\'s commits since the merge base to that same tip come from disk with no request', two.n(sinceMb), 0);
  t('DS-1251 a finished job\'s failing tests come from disk with no request', `${JSON.stringify(two.br.failingTests({ runId: '7', name: 'x' }))} ${two.n(`repos/${R}/actions/jobs/3/logs`)}`, '["TestWidget"] 0');
  two.disk.save();
  t('DS-1251 a finished job\'s failing tests are kept by job id past a week', JSON.stringify(openCache(file, { now: Date.now() + 30 * 24 * 60 * 60 * 1000 }).get('job-tests:3')), '["TestWidget"]');
  // The base gains a commit that runs the check: a record from the old tip, however long its walk, skips nothing.
  const C3 = 'f'.repeat(40), d = openCache(file);
  d.set('never-on-base:lint', { walked: 25, tip: TIP }, { ttl: 6 * 60 * 60 * 1000 }); d.save();
  answers[standsAt] = { ok: true, out: http(200, stands(C3), '"b2"') };
  answers[sinceMb] = { ok: true, out: `${C3}\t${TIP}\n${TIP}\t${C2}\n${C2}\t${MB}` };
  answers[runsAt(C3)] = { ok: true, out: http(200, page([['lint', 'completed', 'failure']]), '"f1"') };
  const three = pass();
  t('DS-1399 AC4 once the base gains a commit the walk runs again and sees the check fail there', `${three.br.latestOnBase('lint')} ${three.n(runsAt(C3))} ${three.n(runsAt(TIP))}`, 'fail 1 0');
  t('DS-1251 once the base tip moves, its new ETag answers in full and the commits are read again up to the new tip', `${three.n(standsAt)} ${three.n(sinceMb)} ${JSON.stringify(three.disk.get(`base-commits:${MB}`)?.tip)}`, `1 1 "${C3}"`);
  three.disk.save();
  // A green list whose last run finished moments ago may still gain a run GitHub creates late.
  const C4 = '9'.repeat(40);
  answers[runsAt(C4)] = { ok: true, out: http(200, JSON.stringify({ total_count: 1, check_runs: [{ name: 'plan', status: 'completed', conclusion: 'success', details_url: null, completed_at: new Date().toISOString() }] }), '"n1"') };
  const four = pass(); four.reads.checkRunsAt(C4, 'plan'); four.disk.save();
  const five = pass(); five.reads.checkRunsAt(C4, 'plan');
  t('DS-1399 AC2 a list whose last run finished under 10 minutes ago is read again, with its ETag', five.calls.find((a) => a[1] === runsAt(C4))?.includes('If-None-Match: "n1"'), true);
  // The disk deleted: everything is read again, unconditionally, and the answers are the same.
  const kept = pass(), keptAnswers = `${kept.br.latestOnBase('lint')} ${kept.br.latestOnBase('plan')} ${JSON.stringify(kept.br.failingTests({ runId: '7', name: 'x' }))}`;
  rmSync(file, { force: true });
  const six = pass(), sixAnswers = `${six.br.latestOnBase('lint')} ${six.br.latestOnBase('plan')} ${JSON.stringify(six.br.failingTests({ runId: '7', name: 'x' }))}`;
  t('DS-1251 AC6 with the disk deleted a pass gives the same answers', sixAnswers, keptAnswers);
  t('DS-1251 AC6 and reads them again, with no ETag to send', `${six.n(standsAt)} ${six.n(sinceMb)} ${six.n(runsAt(TIP))} ${six.n(`repos/${R}/actions/jobs/3/logs`)} ${six.calls.some((a) => a.some((x) => String(x).startsWith('If-None-Match')))}`, '1 1 1 1 false');
}

{
  const rows = Array.from({ length: 124 }, (_, i) => ({ name: `watcher ${i}`, status: 'completed', conclusion: 'success' }));
  rows.push({ name: 'tests', status: 'completed', conclusion: 'success' });
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args.includes('-i')) return { ok: true, out: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({ total_count: 125, check_runs: rows.slice(0, 100) })}` };
    return { ok: true, out: rows.map((r) => JSON.stringify(r)).join('\n') };
  };
  const reads = makeBaseReads({ gh, repo: 'acme/widgets', branch: 'main', disk: openCache(null) });
  t('DS-1860 a disk read with more check runs reads all 125, including tests on page two', reads.checkRunsAt(MB, 'tests')?.[0]?.conclusion, 'success');
  t('DS-1860 more triggers a paginated read', calls[1]?.includes('--paginate'), true);
  let namedOk = true;
  const fallback = makeBaseReads({ repo: 'acme/widgets', branch: 'main', gh: (args) => {
    if (!args[1].includes('check_name=')) return { ok: false, out: '' };
    t('DS-1860 a read by check name also pages', args.includes('--paginate') && args.includes('--jq') && !args.includes('--slurp'), true);
    return { ok: namedOk, out: '{"status":"completed","conclusion":"success"}\n{"status":"completed","conclusion":"success"}\n' };
  } });
  t('DS-1860 a successful named read collects projected runs across pages', fallback.checkRunsAt(MB, 'tests')?.length, 2);
  namedOk = false;
  t('DS-1860 an incomplete named read discards partial output', fallback.checkRunsAt(HEAD, 'tests'), null);
}

if (fails) { console.log(`${fails} check(s) failed`); process.exit(1); }
