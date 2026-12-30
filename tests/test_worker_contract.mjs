// suite: worker contract (a short core, and each stage's rules in its own file)
// layer: L1
// covers: skills/desk-autopilot/references/**
// tests/fixtures/worker-contract-before-split.md is the whole contract as one file. Every heading and
// every paragraph of it must still be in the core or a stage section, so an edit that drops a rule
// from the split files fails here.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const refs = join(root, 'skills/desk-autopilot/references');
const read = (f) => readFileSync(join(refs, f), 'utf8');
const CORE = 'autopilot-worker-contract.md';
const core = read(CORE);

// The stage sections on disk: spawn-worker.sh gives a task worker every worker-contract-stage-*.md.
const stages = readdirSync(refs).filter((f) => /^worker-contract-stage-.*\.md$/.test(f)).sort();
const sections = [...stages, 'worker-contract-task.md'];
const files = [CORE, ...sections];

// AC3: the core is at most 14KB.
const size = Buffer.byteLength(core);
t(`AC3 the core is at most 14KB (${size} bytes)`, size <= 14000, true);

// AC1: the core holds none of the stage sections.
for (const h of ['## 0. ', '## 3. ', '## 4. ', '## 5. ', '## 6. ', '### Self-review', '### Jira comments', '## Review-sweep', '**The design skills are files too.**']) {
  t(`AC1 the core does not carry "${h}"`, core.includes(h), false);
}

// AC5: every stage section the core names exists, spawn-worker knows the same set, and a missing one parks.
const named = [...core.matchAll(/^\| [^|]+ \| `(worker-contract-[\w-]+\.md)` \|/gm)].map((m) => m[1]);
t('the core names five stage sections, the Stage 3 command forms one of them', named.length, 5);
t('the stage sections on disk are the ones the core names', JSON.stringify(stages), JSON.stringify([...named].sort()));
for (const f of sections) t(`${f} exists beside the core`, existsSync(join(refs, f)), true);
t('the core says where the stage sections are, for spawn-worker to fill in', core.includes('`{{STAGE_DIR}}`'), true);
t('AC5 a stage section that cannot be read is a park naming it', core.includes('`AUTOPILOT_PARK: worker contract stage section missing: <its absolute path>`'), true);
t('AC5 and never a carry-on', /never a skip/.test(core), true);

// AC2: the Stage 4 section is read before any suite runs, whatever the stage.
t('AC2 the core sends the worker to the Stage 4 section before any suite', /about to run any suite, typecheck, lint or build, at any stage[^\n]*\n[^\n]*read the Stage 4 file first/.test(core), true);
t('DS-551 a worker asked to stop for a reboot, at any stage, is sent to the Stage 5 section, which holds the rule',
  /asked to stop for a reboot[^\n]*\n[^\n]*read the Stage 5 file first/.test(core) && read('worker-contract-stage-5.md').includes('`AUTOPILOT_REBOOT: <who asked, and when>`'), true);
t('AC2 the Stage 4 section holds verification and self-review', read('worker-contract-stage-4.md').includes('## 3. Verification must cover what CI covers') && read('worker-contract-stage-4.md').includes('### Self-review'), true);

// A lane D ticket admitted with its canvas saved builds without stopping, and only one with no saved
// canvas is a demotion that parks.
const stage3 = read('worker-contract-stage-3.md');
t('lane D: the Stage 3 section builds from the saved canvas and does not stop for agreement',
  stage3.includes('**A lane D ticket builds from its saved canvas, and does not stop for agreement.**') && stage3.includes('as a repo\nwith no design-build agent does'), true);
t('lane D: the PR holds each board beside the build, with every difference accepted', /board's render and the built screen\nat that board's width, with every difference you accepted/.test(stage3), true);
t('lane D: the core parks only a demotion to D with no saved canvas', core.includes('**A lane demotion to C, or to D with no saved canvas.**'), true);
// DS-374: a refusal no setting unlocks parks for an interactive session, never for a grant.
const commands = read('worker-contract-stage-3-commands.md');
const n3 = commands.replace(/\s+/g, ' ');
const fixed = n3.split('**Some refusals no setting unlocks.**')[1]?.split(' ## ')[0] ?? '';
for (const [what, text] of [['a .claude/ write', 'a write under your worktree\'s `.claude/`'], ['a Write(...)-only grant', 'a write granted only by a `Write(...)` rule'], ['the user\'s settings', '`--setting-sources ""`'], ['gh api', '`gh api`, in any form']]) {
  t(`DS-374 AC3 the fixed refusals list ${what}`, fixed.includes(text), true);
}
t('DS-374 AC2 a fixed refusal parks as lane C, recommending an interactive session', fixed.includes('park with a question that starts `lane C: `') && fixed.includes('recommend opening an interactive `/desk-ticket` session'), true);
t('DS-374 AC2/AC3 and never offers an allow rule or a settings change', fixed.includes('Never offer an allow rule, a grant or a settings change as an option'), true);
t('DS-374 AC4 a refusal a §3 row controls still parks naming that row', fixed.includes('A refusal a §3 row does control still parks naming that row'), true);
const grants = read('worker-grants.md').replace(/\s+/g, ' ');
t('DS-374 AC2 worker-grants answers a fixed-refusal park with a session, not an allow rule', grants.includes('**No grant unlocks the fixed refusals.**') && grants.includes('is answered by opening an interactive `/desk-ticket` session, never by adding an allow rule'), true);
const { needsSession, sessionPark } = await import('../desk/bin/batch-state.mjs');
const park = 'lane C: writing .claude/rules/api.md is refused to every worker, and no setting unlocks it';
t('DS-374 AC2 a park in that shape is offered only an interactive session', sessionPark(park) && needsSession({ lane: 'A', state: 'parked', park: { question: park } }), true);
const routing = readFileSync(join(root, 'skills/desk-ticket/references/desk-ticket-routing.md'), 'utf8');
t('lane D: the routing exempts an autopilot worker from stopping for agreement', routing.includes('**An autopilot worker does not stop**'), true);

// DS-328: a worker resolves its own rebase conflict, and parks only on one a product or design call settles.
const stage5 = read('worker-contract-stage-5.md');
const n5 = stage5.replace(/\s+/g, ' ');
t('DS-328 no file parks on any conflict unconditionally', files.some((f) => /Any conflict → park|Any\. Never resolve one/.test(read(f))), false);
t('DS-328 AC1 the Stage 5 section makes a conflict the worker\'s to resolve, keeping both sides', n5.includes('**A conflict is yours to resolve, not a park.** Resolve each conflicted file keeping both sides\' intent'), true);
t('DS-328 AC1 typecheck and specs re-run after the rebase', n5.includes('**Re-run typecheck and your specs**, under the lock'), true);
t('DS-328 AC2 a hand-written resolution gets a fresh desk-review before the push', n5.includes('**A fresh `desk-review` at the new head, before you push**'), true);
t('DS-328 AC3 it parks only when both sides cannot stand, naming the files and the decision', n5.includes('**Park only when the two sides cannot both stand**') && n5.includes('Park naming the files and the decision needed'), true);
t('issue-1530 AC2 a worker pushing a change under a hold path its PR did not touch prints the batch note', n5.includes('a comment or whitespace edit included') && n5.includes('Before you push one, print `AUTOPILOT_NOTE: PR #<n> now needs your merge: <path>`'), true);
t('issue-1530 AC3 a comment or whitespace fix to a finding names the hold path in the reply and leaves the ask to the pass', n5.includes('keep the fix and name the hold path in your reply to the finding, saying the merge is left to the person. Record no ask yourself: the pass\'s recommends keeping the fix.'), true);
t('DS-328 AC3 the core keeps only that park', core.includes('- **A merge conflict only a product or design call settles** (Stage 5 file, §4).'), true);
t('DS-571 AC1 a screenshot park checks the whole app with drift --app first', n5.includes('Before any park on it, run `desk-env drift --app <its directory>`: it prints every §4 row the app lacks, `NODEV` (Dev server), `NOENV` (Env files) and `NOSIGNIN` (Test sign-in), each with the value to add'), true);
t('DS-571 AC1 and parks once naming every row drift printed, each with its value', n5.includes('park once naming every row `drift --app` printed, and only those, each with its value') && n5.includes('one `"config:<row id>": "<what desk-env get <row id> prints>"` for each row it names (`dev-cmd`, `env-files`, `test-signin`), and no other row'), true);
// DS-804: a configured second app is never reported missing, and one with a sign-in user is captured locally.
t('DS-804 AC2 a row of several items is read whole, never with get', n5.includes('`desk-env cmds dev-cmd`, `desk-env list env-files` and `desk-env cmds test-signin` print every app\'s item; `desk-env get` prints only a row\'s first')
  && n5.includes('An app `drift --app` does not name for a row has that row: a park never says it is missing.'), true);
t('DS-804 AC1 an app with a Dev server and a Test sign-in item is captured locally, signed in, without parking', n5.includes('**A Dev server item and a Test sign-in item for the app?** Capture from your own dev server on your port, signed in as that user')
  && n5.includes('never park for a preview you cannot sign in to'), true);
t('DS-804 AC5 a key that is not a development instance\'s parks naming the env file and the reason', n5.includes('that is a park naming the env file and the reason') && n5.includes('holds a CLERK_SECRET_KEY that is not a development instance\'s (sk_test_)'), true);
t('DS-804 AC6 the one park names the Test sign-in row with its value', n5.includes('§4 Test sign-in "apps/portal: <email of an existing development user who holds the app\'s grant>"')
  && n5.includes('a page behind sign-in and no §4 Test sign-in item for it?'), true);
t('DS-571 AC2 an app missing only its env files names that row alone', n5.includes('parks the same way, naming the Env files row alone.'), true);
t('DS-328 AC4 without git-force-with-lease a pushed branch merges the default branch in', n5.includes('with `git-force-with-lease` not `yes` takes `git merge origin/<default>` instead: no rebase, no force push.'), true);

// Every stage file holding command forms is read early at any stage, so a worker resumed past it still
// reads the forms it may run. test_batch_e2e.sh checks the resumed worker's prompt names it.
const early = core.split(/read early when:\s*\n/)[1].split('\n\n')[0].split(/\n(?=- )/).map((b) => b.replace(/\s+/g, ' '));
const formFiles = stages.filter((f) => /^## \d+\. Command forms/m.test(read(f)));
t('DS-338 some stage file holds the command forms', formFiles.length > 0, true);
for (const f of formFiles) {
  const m = f.match(/stage-(\w+)(?:-(\w+))?\.md$/);
  const name = `the Stage ${m[1]}${m[2] ? ` ${m[2]}` : ''} file`;
  const to = early.filter((b) => b.includes(`read ${name} first`));
  t(`DS-338 AC3 the core routes to ${f} early`, to.length > 0, true);
  t(`DS-338 AC3 ${f} is read early at any stage, not only before it`, to.some((b) => b.includes('at any stage') && !/before Stage/.test(b)), true);
}
t('DS-338 AC1 the command forms hold the dev server\'s allowed form', formFiles.some((f) => /`nolock` for everything else \(build, codegen, dev server\)/.test(read(f).replace(/\s+/g, ' ')) && read(f).includes('pass the port as an argument')), true);
t('DS-338 AC1 the core\'s table says the Stage 3 file holds the dev server\'s form', core.includes('§6 the command forms you may run, a dev server\'s too'), true);
// DS-1437 AC5: the Stage 3 command forms are their own file, which the Stage 3 file points a fresh worker to,
// holding the forms Stage 3 §6 held (the split check below proves each paragraph moved word for word).
const cmds = read('worker-contract-stage-3-commands.md');
t('DS-1437 AC5 the command forms are in their own file, and no longer in the Stage 3 file',
  `${/^## 6\. Command forms/m.test(cmds)} ${/^## 6\. Command forms/m.test(stage3)}`, 'true false');
t('DS-1437 AC5 the Stage 3 file points a fresh worker to it', stage3.replace(/\s+/g, ' ').includes('**The command forms you may run, §6, are in their own file**, `worker-contract-stage-3-commands.md` beside this one'), true);
const FORMS = ['**The §4 toolchain rows, exactly as configured.**', '**The package manager**', '**`git push`: only these exact commands**', '**`gh`**: reads', '**`gh workflow run`**', '**`codex`**: only', '**Reading tools**', '**Files outside your worktree**', '**Some refusals no setting unlocks.**'];
t('DS-1437 AC5 its forms are the ones Stage 3 §6 held, each in that file alone',
  JSON.stringify(FORMS.filter((x) => !cmds.includes(x) || stage3.includes(x))), '[]');
t('DS-1437 the Stage 4 file sends a session starting at a stage to the commands file', read('worker-contract-stage-4.md').replace(/\s+/g, ' ').includes('the Stage 3 commands file (every command form you may run'), true);
// Where a worker reads how to park, the core states the allowed park inputs form.
t('DS-337 AC3 the core states park inputs are flat, lists allowed', core.includes('`AUTOPILOT_PARK_INPUTS: {…}` (flat; lists ok)'), true);

// DS-335: a round-3 P0 or P1 goes to a fix try where autopilot-judgement is yes, and parks otherwise.
const stage4 = read('worker-contract-stage-4.md').replace(/\s+/g, ' ');
t('DS-335 AC3 a round-3 P0 or P1 still parks by default', stage4.includes('**Round 3, a P0 or P1**: park, naming each finding and its `file:line`. No fourth round.'), true);
t('DS-335 AC1 under autopilot-judgement yes it opens the draft and posts the review for a fix try instead',
  stage4.includes('**Where config §3 `autopilot-judgement` is `yes`, do not park: it goes to a fix try.**') && stage4.includes('`AUTOPILOT_DONE: pr=<n> jira=<status> review=round 3 left <counts> for a fix try`'), true);
t('DS-368 AC1 from round 2 a round reads only the fix range since the previous round',
  stage4.includes('from round 2 a round reads **only the fix range**, the commits since the previous round\'s reviewed SHA') && stage4.includes('from round 2, the previous round\'s reviewed SHA'), true);
t('DS-368 AC1 only round 1 fixes a P2', stage4.includes('- **P0, P1 or P2 on round 1**: fix it'), true);
t('DS-368 AC2 round 2 carries its P2s as round 3 does', stage4.includes('- **Round 2 or 3, only P2s**: **carry them, do not park.**') && stage4.includes('only a P2 is carried, from round 2 or when split'), true);
t('DS-368 AC3 a round-2 P0 or P1 is fixed and round 3 runs on the fix range', stage4.includes('- **Round 2, a P0 or P1**: fix it, then run round 3 on the fix range since round 2\'s reviewed SHA.'), true);
t('DS-335 AC1 and parks when no review is posted for the pass to read', stage4.includes('Where §3 `pr-self-review-comment` is not `yes` there is no posted review for the pass to read, so it parks as above.'), true);

// A CI or end-to-end run a worker asks for is the narrowest that covers its change, with its reason.
t('DS-356 AC1 a requested run names its tag, spec or project and why it covers the change',
  stage4.includes('**A CI or end-to-end run you ask for is the narrowest one that covers your change.** Whether you park asking for a run or run one of the §4 Worker workflows commands your settings allow, the request names the tag, spec or project to run') && stage4.includes('gives one line on why that covers the change'), true);
t('DS-356 AC2 a request for every test says why nothing narrower covers it',
  stage4.includes('**Every test is the exception.** A request for everything (`all`, or no filter) states why nothing narrower covers the change'), true);
t('DS-356 AC3 a tag the workflow does not offer is named in the park, not widened to everything',
  stage4.includes('**A tag the workflow does not offer is said, not widened.**') && stage4.includes('never fall back to everything: say in the park that the workflow does not offer it, name the tag that would cover the change'), true);
t('DS-356 AC1 a started run chooses among the listed entries, and its why goes in the park on its run id',
  stage4.includes('narrowest means choosing among the §4 Worker workflows entries as listed, and the line on why goes in the park on its run id'), true);
t('DS-356 AC1 the Stage 5 file sends a Stage 7 session asking for a run to the Stage 4 rule',
  stage5.replace(/\s+/g, ' ').includes('a session that started at Stage 7 has not read it, so read it before you write that park.'), true);
t('DS-356 AC1 the Stage 3 workflow-dispatch rule points at the Stage 4 rule',
  n3.includes('follow the Stage 4 file\'s "A CI or end-to-end run you ask for is the narrowest one that covers your change": read it first.'), true);

// A run the busy test lock has not started in 20 minutes is skipped and logged, never parked.
const lockRule = stage4.split('**A run the lock has not started in 20 minutes is skipped; a busy lock is never a park.**')[1]?.split(' The typecheck takes the same lock')[0] ?? '';
t('DS-587 AC1 the Stage 4 file skips a run the lock has not started in 20 minutes, and never parks on it', lockRule !== '' && !/\bpark/.test(lockRule), true);
t('DS-587 AC1 it stops the queued run and records the suite as not run locally because the lock was busy',
  lockRule.includes('At 20 minutes waiting it stops the run and prints the line to record') && lockRule.includes('record each suite in your verification and the PR\'s Testing as `not run locally: test lock busy (<holder>); CI\'s required tests cover it`') && lockRule.includes('and carry on.'), true);
t('DS-587 AC2 it logs one engineering decision naming the suites and the lock holder',
  lockRule.includes('print one `engineering` `AUTOPILOT_DECISION` naming them and the holder'), true);
t('DS-587 AC3 it commits its work before carrying on', /commit all your work, record each suite/.test(lockRule), true);
t('DS-587 AC4 a run that started is not skipped: its failures are fixed', lockRule.includes('A started run is yours: fix what fails.'), true);
t('DS-705 AC1 a backgrounded run is waited on in one desk-wait call inside the Bash timeout, never a ps, tail or TaskStop loop',
  lockRule.includes('never a `ps`, `tail` or `TaskStop` loop: `~/.claude/desk/bin/desk-wait.mjs <its output file> --max 540`, `timeout` 600000.') && !lockRule.includes('`TaskStop` it'), true);
t('DS-1540 AC1 each run starts in the background with a timeout past a slot wait and the run deadline',
  lockRule.includes('Start each run with `run_in_background` and `timeout` 7200000.'), true);
t('DS-1540 AC2 the desk-wait call keeps 600000, and no run is told to start with it', lockRule.includes('--max 540`, `timeout` 600000.') && !lockRule.includes('Give each run the Bash `timeout` 600000') && !lockRule.includes('same `timeout`'), true);
t('DS-705 AC1 it names the three answers and calls again on the two that are not done',
  lockRule.includes('Call again on `started <pid>` or `waiting (<holder>) <min>`; `done ?` ends it with its last 30 lines.'), true);
t('DS-705 a run the tool timeout moved to the background is waited on with desk-wait, not stopped and rerun',
  stage4.includes('background is still yours: wait for it with `desk-wait.mjs`, above;') && !stage4.includes('stop it with `TaskStop` and run it again'), true);
t('DS-705 a server, which never ends, is still stopped with TaskStop',
  stage4.includes('above; stop a server with `TaskStop`.'), true);
t('DS-587 the typecheck and lint follow the same rule', lockRule.includes('A typecheck or lint does the same.'), true);
t('DS-587 AC5 the refused with-lock.sh rule is unchanged',
  stage4.includes('If `with-lock.sh` is refused, check headroom, drop to the lower cap, and **say in your output that you ran unlocked**.'), true);
t('DS-587 the Stage 4 file no longer only says to report a long wait', /Blocked (over|more than) ~20 minutes/.test(stage4), false);
const notes = read('batch-notes-header.md').replace(/\s+/g, ' ');
t('DS-587 batch-notes-header states the same rule, so the stricter-wins reading agrees',
  notes.includes('A busy lock is never a park: once your run has waited 20 minutes without starting, `desk-wait.mjs` stops it and prints the holder: commit your work, record the suite as "not run locally: test lock busy (<holder>); CI\'s required tests cover it", log an engineering decision naming the suite and the holder, and carry on. Wait on a backgrounded run with that one call, never a `ps`, `tail` or `TaskStop` loop.') && !/Blocked (over|more than) ~20 minutes/.test(notes), true);
t('DS-1149 AC1 batch-notes-header excepts a with-lock.sh exit 76 from it, as the Stage 4 file does',
  notes.includes('where `with-lock.sh` itself exits 76, end parked on the lock exactly as it prints.') && stage4.includes('`with-lock.sh` exit 76 parks on the lock, as it prints.'), true);
t('DS-855 AC1 the command forms run every lint item under the tsc lock, at the root too',
  formFiles.some((f) => read(f).replace(/\s+/g, ' ').includes('`tsc` for §4 Typecheck, §4 Lint and §4 Related lint (never bare, even at the root)')), true);
t('DS-855 a lint binary in node_modules runs under the tsc lock, not bare',
  formFiles.some((f) => read(f).replace(/\s+/g, ' ').includes('eslint, biome, oxlint, stylelint so under `with-lock.sh tsc`'))
  && !formFiles.some((f) => /A lint or format tool \(eslint/.test(read(f).replace(/\s+/g, ' '))), true);
t('DS-855 AC2 batch-notes-header names lint with suites and typechecks on the one lock',
  notes.includes('serialises suites, typechecks *and* lints on one lock') && notes.includes('run every §4 Lint item through `with-lock.sh tsc`**, at the root as well as in a directory, and a targeted run'), true);
t('DS-587 AC5 batch-notes-header keeps its refused with-lock.sh rule', notes.includes('**If `with-lock.sh` is itself refused, say so explicitly** ("ran unlocked") and drop to the lower cap.'), true);

t('DS-2099 AC5 the Stage 4 file says a turbo run takes no cap flag, and what caps Jest and Vitest there',
  stage4.includes('**A turbo run takes no cap flag** (`desk-env test-scope` names each): `with-lock.sh` passes the cap on where every task starts Jest or Vitest as one simple command. Elsewhere turbo\'s `--concurrency` and the repo\'s own config are the limits; a Jest config can read `JEST_WORKER_CAP`.'), true);
t('DS-2099 AC5 batch-notes-header says the same', notes.includes('nor to a turbo run, which refuses it too: `with-lock.sh` passes the cap to its tasks where it can'), true);

// DS-839: a park is the park file and the marker, with no step that messages the orchestrator, and a
// gated write's exact text goes in the park file's approve.
{
  const steps = core.split('When the call parks, or `desk-ticket` says stop and wait for anything else:')[1]?.split('**A park asking for a file**')[0] ?? '';
  t('DS-839 AC5 the park steps write the park file and end the turn', steps.includes('**Write the park file**') && steps.includes('**End your turn.**'), true);
  t('DS-839 AC5 and no step messages the orchestrator', /SendMessage|ListAgents|notify_when_idle/.test(steps), false);
  t('DS-839 AC5 no contract file tells a worker to message the orchestrator', files.some((f) => /SendMessage` the orchestrator|notify_when_idle/.test(read(f))), false);
  t('DS-839 AC1 the park file carries the approve object with kind, target and the exact body',
    steps.includes('"approve": {"kind": "jira-comment", "target": "<ticket or PR>", "body": "<exact text>"}'), true);
  const flat = steps.replace(/\s+/g, ' ');
  t('DS-887 AC1 and AC2 the park steps print the marker, and a re-invoked worker reads its answer file before it continues',
    flat.includes('`AUTOPILOT_PARK: <one-line question>`') && flat.includes('the answer file named in yours if you are invoked again: read it, continue'), true);
  t('DS-839 AC1 Stage 8 puts a comment it may not post in the park file\'s approve', read('worker-contract-stage-8.md').replace(/\s+/g, ' ').includes('write the park file with the same body as its `approve`'), true);
}

// DS-1651: a worker with no per-ticket database goes on to its draft PR and parks after it, on CI's
// integration run, rather than parking at Stage 4 before a review or PR exists.
{
  const s4 = read('worker-contract-stage-4.md').replace(/\s+/g, ' ');
  t('DS-1651 a blank database does not park at Stage 4', s4.includes('**With a blank database, a suite that needs one does not park you here**'), true);
  t('DS-1651 CI\'s required check is the evidence in the PR\'s Testing', s4.includes('`not run locally: no per-ticket database; CI\'s "<check>" covers it` (a §4 Required checks item) in the PR\'s Testing'), true);
  t('DS-1651 it parks last, after the draft PR, clearing on the CI check', s4.includes('open your draft PR, finish the rest and **park last**: `AUTOPILOT_PARK_CLEARS_WHEN: check "<check>" on pr <n> passes`'), true);
  t('DS-1651 with no required check running the suite, it parks at Stage 4', s4.includes('With no such check, park here naming the suite.'), true);
  t('DS-1651 the old park-before-PR rule is gone', s4.includes('a suite that needs one is a park naming the suite, not a skip'), false);
}

// DS-2124 AC7: the Stage 4 and Stage 5 files each state the search for another author's PR and what to do
// with each result.
for (const [name, text] of [['4', stage4], ['5', n5]]) {
  const at = text.indexOf('`node ~/.claude/desk/bin/competing-pr.mjs <TICKET>`');
  const rule = at < 0 ? '' : text.slice(at - 300, at + 600);
  t(`DS-2124 AC7 the Stage ${name} file runs the search, over every author's open PRs, before the first push`, rule.includes('every author\'s open PRs for the key') && /immediately before (it|your first push)/i.test(rule), true);
  t(`DS-2124 AC7 the Stage ${name} file carries on where there is no PR, or only its own`, rule.includes('Exit 0 (none, or only yours): carry on as it says.'), true);
  t(`DS-2124 AC7 the Stage ${name} file parks naming another author's PR, and pushes nothing`, rule.includes('Exit 3 (another author\'s): do not push or open a second; park on the line it prints, naming that PR, unless an answer settles it by number.'), true);
  t(`DS-2124 AC7 the Stage ${name} file reports a failed search, never as proof of none`, rule.includes('Exit 4 (the search failed): report it and park on its lines; it is never proof there is none.'), true);
}

// Other desk comments (a priority note) carry the bare marker, so Stage 8 skips its comment only
// where one carries the marker and the PR link, as desk-jira's Idempotency does.
{
  const flat = (s) => s.replace(/\s+/g, ' ');
  const stage8 = flat(read('worker-contract-stage-8.md'));
  const jira = flat(readFileSync(join(root, 'skills/desk-jira/SKILL.md'), 'utf8'));
  const style = flat(readFileSync(join(root, 'skills/desk-ticket/references/desk-ticket-working-style.md'), 'utf8'));
  const ticket = flat(readFileSync(join(root, 'skills/desk-ticket/SKILL.md'), 'utf8'));
  t('DS-1756 AC1 and AC3 Stage 8 skips only a comment carrying both the marker and the PR link',
    stage8.includes('skip only if one carries both the `<TICKET>/desk-ticket` marker and your PR\'s link'), true);
  t('DS-1756 AC4 Stage 8 writes the marker as the working style does, with no parentheses a search would miss',
    [stage8.includes('(<TICKET>/desk-ticket)'), style.includes('Then the `<TICKET>/desk-ticket` marker.')].join(' '), 'false true');
  t('DS-1756 AC2 and the marker alone is not the Stage 8 comment', stage8.includes('the marker alone is not this comment'), true);
  t('DS-1756 negative control: no Stage 8 check skips on the marker alone', stage8.includes('skip if the `(<TICKET>/desk-ticket)` marker is already there'), false);
  t('DS-1756 AC4 desk-jira, the working style and desk-ticket all match the PR link with the marker',
    [jira.includes('Skip the comment if one already carries the PR link'), style.includes('skips only a comment with both the marker and the same PR link'),
      ticket.includes('search for it with the PR link before posting')].join(' '), 'true true true');
}

// AC4: each heading and paragraph of the contract before the split is in exactly one of the new
// files, word for word: the static stage's check (tests/split_cases.mjs).

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
