// suite: gate (one definition of green)
// layer: L2
import { evaluateGate, isAdvisory, supersededRun, staleCrossEvent, offlineQueued, offlineRecord, OFFLINE_RUNNER_MS, normaliseRollup, parseHolds, matchHolds, keyChanged, readKeyedFiles, globToRegExp, latestPerCheck, branchMatches, untriggeredChecks, staleTriggers, baseUntriggered, readWorkflows, workflowsCache, jobsCache, cachedJob, JOB_TTL_MS, refCommit,parseStateChecks, stateFailing, parseFlaky, flakyWaiver, failureNotes, notesIn, parseCodeowners, codeOwnersOf, codeOwnerHolds, isCodeOwnerHold, holdKind, holdNeedsPerson, holdConfigGap, agentLast, NO_REASON, autoMergeHold, draftSkipped, draftSkips, readyAtOf, runsOnReady, unreported, countedIn, reviewFrom } from '../desk/bin/gate.mjs';
import { promotionHolds, promotionReadiness, unreadyWhy } from '../desk/bin/batch-state.mjs';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { collectAnswers, capNotes, ANSWER_HEAD, SIBLING_HEAD, MAX_NOTES } from '../desk/bin/briefing.mjs';
import { gateReviewersIn } from '../desk/bin/desk-env.mjs';
import { createRegistry } from '../desk/bin/host-actions.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const cr = (name, status, conclusion, runId) => ({ name, status, conclusion, detailsUrl: runId ? `https://github.com/o/r/actions/runs/${runId}/job/1` : '' });
const req = ['Lint, Type Check & Build', 'Verify script sign-off'];
const G = (nodes, o = {}) => evaluateGate(normaliseRollup(nodes), { required: req, ...o });
t('all required success', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS')]).state, 'pass');
t('DS-329 AC1 a required check skipped by its job\'s if: passes, as branch protection counts it', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SKIPPED')]).state, 'pass');
for (const c of ['FAILURE', 'CANCELLED', 'TIMED_OUT']) {
  t(`DS-329 AC2 a required check that ended ${c.toLowerCase()} is still not green`, G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', c)]).state, 'fail');
}
{
  // DS-1368: a required check skipped in a draft's run is not a pass once the PR is marked ready.
  const READY = '2026-12-04T10:00:00Z';
  const at = (n, conclusion, runId, startedAt, status = 'COMPLETED') => ({ ...cr(n, status, conclusion, runId), startedAt, completedAt: startedAt });
  const draftRun = [at(req[0], 'SKIPPED', 1, '2026-12-04T09:00:00Z'), at(req[1], 'SKIPPED', 1, '2026-12-04T09:00:00Z')];
  const ac4 = G(draftRun, { readyAt: READY });
  t('DS-1368 AC4 only draft-era skipped checks at the head: not merged, waiting', ac4.state, 'pending');
  t('DS-1368 AC4 its reason says it waits for the run marking it ready starts', ac4.reasons[0].includes('waiting for the run marking it ready starts'), true);
  t('DS-1368 AC4 nothing is running, so the driver holds no PR behind it', ac4.running.length, 0);
  const mixed = [at(req[0], 'SUCCESS', 1, '2026-12-04T09:00:00Z'), at(req[1], 'SKIPPED', 1, '2026-12-04T09:00:00Z')];
  t('DS-1368 AC4 a draft-era skip beside a draft-era success still waits', G(mixed, { readyAt: READY }).state, 'pending');
  t('DS-1368 AC4 the ready run started and running: pending on it', G([...draftRun, at(req[0], null, 2, '2026-12-04T10:01:00Z', 'IN_PROGRESS'), at(req[1], 'SKIPPED', 1, '2026-12-04T09:00:00Z')], { readyAt: READY }).state, 'pending');
  const ac5 = [...draftRun, at(req[0], 'SUCCESS', 2, '2026-12-04T10:01:00Z'), at(req[1], 'SUCCESS', 2, '2026-12-04T10:01:00Z')];
  t('DS-1368 AC5 the ready run\'s required checks green at the head: merges', G(ac5, { readyAt: READY }).state, 'pass');
  const ac6 = [at(req[0], 'SUCCESS', 2, '2026-12-04T10:01:00Z'), at(req[1], 'SKIPPED', 2, '2026-12-04T10:01:00Z')];
  t('DS-1368 AC6 a path-filtered skip in a run after ready still passes', G(ac6, { readyAt: READY }).state, 'pass');
  t('DS-1368 a PR never marked ready (opened ready) reads as before', G(mixed).state, 'pass');
  t('DS-1368 a skipped check with no time reads as before', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SKIPPED')], { readyAt: READY }).state, 'pass');
  t('DS-1368 draftSkipped: only a skipped check started before ready', `${draftSkipped(normaliseRollup([draftRun[0]])[0], READY)} ${draftSkipped(normaliseRollup([ac6[1]])[0], READY)} ${draftSkipped(normaliseRollup([mixed[0]])[0], READY)}`, 'true false false');
  t('DS-1368 readyAtOf: the last ready event\'s time', readyAtOf({ data: { repository: { pullRequest: { timelineItems: { nodes: [{ createdAt: 'a' }, { createdAt: READY }] } } } } }), READY);
  t('DS-1368 readyAtOf: none for a PR opened ready', readyAtOf({ data: { repository: { pullRequest: { timelineItems: { nodes: [] } } } } }), null);
  const flakyRed = [...normaliseRollup(mixed), ...normaliseRollup([cr('e2e', 'COMPLETED', 'FAILURE', 9)])];
  const waive = (readyAt) => flakyWaiver(flakyRed, { required: req, flaky: [{ name: 'e2e', paths: ['nope/**'] }], files: [], readyAt })?.applies;
  t('DS-1368 a known-flaky waiver does not merge past a draft-era skip (it would without one)', `${waive(READY)} ${waive(null)}`, 'false true');
  // An unread ready time holds the skip, marked unreadable so the driver keeps no verdict.
  const unread = G(mixed, { readyAt: 'unreadable' });
  t('DS-1368 AC4 a ready time that could not be read: waiting, not merged', `${unread.state} ${unread.reasons.some((r) => r.includes('(unreadable)'))}`, 'pending true');
  let threw = false;
  try { readyAtOf({ errors: [{ message: 'rate limited' }] }); } catch { threw = true; }
  t('DS-1368 readyAtOf: an answer with no timeline throws, never reads as opened ready', threw, true);
  // A workflow marking ready does not run never reports again, so its draft-era skip passes as before.
  t('DS-1368 a draft-era skip whose workflow does not run on ready_for_review passes as before', G(mixed, { readyAt: READY, onReady: () => false }).state, 'pass');
  const wf = (on) => [{ file: '.github/workflows/ci.yml', text: `name: ci\non:\n${on}\njobs:\n  verify:\n    name: ${req[1]}\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n` }];
  const actions = (name) => normaliseRollup([cr(name, 'COMPLETED', 'SKIPPED', 1)])[0];
  const onReadyOf = (on, c = actions(req[1])) => runsOnReady(c, wf(on));
  t('DS-1368 runsOnReady: pull_request with its default types does not', onReadyOf('  pull_request:\n    branches: [main]'), false);
  t('DS-1368 runsOnReady: types naming ready_for_review (flow list) does', onReadyOf('  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]'), true);
  t('DS-1368 runsOnReady: types naming ready_for_review (block list) does', onReadyOf('  pull_request:\n    types:\n      - synchronize\n      - ready_for_review'), true);
  t('DS-1368 runsOnReady: types under a quoted key in a flow mapping does', onReadyOf('  pull_request: {"types": [opened, ready_for_review]}'), true);
  t('DS-1368 runsOnReady: a commented-out ready_for_review does not', onReadyOf('  pull_request:\n    types:\n      - synchronize\n      # - ready_for_review'), false);
  t('DS-1368 runsOnReady: an app\'s check (no run) no workflow reports does not', onReadyOf('  pull_request:\n    types: [ready_for_review]', normaliseRollup([cr('Vercel', 'COMPLETED', 'SKIPPED')])[0]), false);
  t('DS-1368 runsOnReady: an Actions check whose workflow file did not read counts as running', onReadyOf('  pull_request:\n    branches: [main]', actions('e2e')), true);
  t('DS-1368 runsOnReady: no workflows read counts as running', runsOnReady(actions(req[1]), []), true);
}
{
  // DS-2114: which checks the workflows skip on a draft PR.
  const jobs = (...js) => [{ file: '.github/workflows/ci.yml', text: `name: ci\non:\n  pull_request:\njobs:\n${js.map(([id, cond, needs]) => `  ${id}:\n${cond ? `    if: ${cond}\n` : ''}${needs ? `    needs: ${needs}\n` : ''}    runs-on: ubuntu-latest\n    steps:\n      - run: true\n`).join('')}` }];
  const skipsB = (...js) => draftSkips(['b'], jobs(...js)).join() === 'b';
  const DRAFT = 'github.event.pull_request.draft';
  t('DS-2114 draftSkips: desk\'s own tests check', draftSkips(['tests', 'nope'], [{ file: 'tests.yml', text: readFileSync(new URL('../.github/workflows/tests.yml', import.meta.url), 'utf8') }]).join(), 'tests');
  for (const cond of [`${DRAFT} != true`, `${DRAFT} == false`, `\${{ !${DRAFT} }}`, `always() && ${DRAFT} != true`]) t(`DS-2114 draftSkips: if: ${cond}`, skipsB(['b', cond]), true);
  for (const cond of [null, `${DRAFT} == true`, "github.event_name == 'push'"]) t(`DS-2114 draftSkips: not if: ${cond}`, skipsB(['b', cond]), false);
  t('DS-2114 draftSkips: a job needing a skipped one is skipped with it', skipsB(['a', `${DRAFT} != true`], ['b', null, '[a]']), true);
  t('DS-2114 draftSkips: but not one that runs whatever its needs did', skipsB(['a', `${DRAFT} != true`], ['b', 'always()', '[a]']), false);
  t('DS-2114 draftSkips: none with no workflow read', draftSkips(['b'], []).length, 0);
}
t('every required check skipped, nothing succeeded', G([cr(req[0], 'COMPLETED', 'SKIPPED'), cr(req[1], 'COMPLETED', 'SKIPPED')]).state, 'fail');
t('every check skipped, none required', evaluateGate(normaliseRollup([cr('a', 'COMPLETED', 'SKIPPED'), cr('b', 'COMPLETED', 'SKIPPED')])).state, 'fail');
t('early pass before CI queues (required absent)', G([cr('Vercel', 'COMPLETED', 'SUCCESS')]).state, 'absent');
{
  // DS-1557: whether only a new head starts the required check that has not reported.
  const nodes = [cr(req[0], 'COMPLETED', 'SUCCESS')], checks = normaliseRollup(nodes);
  const un = (g, o = {}) => unreported(g, checks, { required: req, ...o });
  t('DS-1557 a required check that never reported needs a new head', un(G(nodes)), true);
  t('DS-1557 one that is a state check does not', un(G(nodes), { stateChecks: [{ name: req[1], kind: 'verdict' }] }), false);
  t('DS-1557 nor one no workflow runs on this base', un(G(nodes, { untriggered: { [req[1]]: 'never runs' } })), false);
  t('DS-1557 nor one still queued', un(G([...nodes, cr(req[1], 'QUEUED', null)])), false);
}
t('required queued',G([cr(req[0], 'QUEUED', null), cr(req[1], 'COMPLETED', 'SUCCESS')]).state, 'pending');
t('non-required failing blocks', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS'), cr('e2e', 'COMPLETED', 'FAILURE', 9)]).state, 'fail');
t('advisory failing allowed', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS'), cr('e2e', 'COMPLETED', 'FAILURE')], { advisory: ['e2e'] }).state, 'pass');
{
  const mac = (status, conclusion) => ({ ...cr('macOS related suites', status, conclusion, 77), workflowName: 'macOS PR' });
  const green = [cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS')];
  const macRun = { databaseId: 77, name: 'macOS PR', workflowName: 'macOS PR', event: 'pull_request', status: 'queued' };
  for (const advisory of [['macOS related suites', 'macOS PR'], ['macOS PR']]) {
    const as = `advisory ${advisory.join(' + ')}`;
    t(`DS-1310 AC1 Linux green, macOS queued: merges (${as})`, G([...green, mac('QUEUED', null)], { advisory, runs: [macRun] }).state, 'pass');
    const red = G([...green, mac('COMPLETED', 'FAILURE')], { advisory, runs: [{ ...macRun, status: 'completed', conclusion: 'failure' }] });
    t(`DS-1310 AC2 macOS red: merges (${as})`, red.state, 'pass');
    t(`DS-1310 AC2 a red advisory check is not a failing one to rerun (${as})`, red.failing.length, 0);
    t(`DS-1310 AC3 Linux red holds as before (${as})`, G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'FAILURE'), mac('QUEUED', null)], { advisory, runs: [macRun] }).state, 'fail');
  }
  t('DS-1310 a queued macOS check not listed advisory still holds', G([...green, mac('QUEUED', null)]).state, 'pending');
  const stuck = { jobOf: () => ({ status: 'queued', labels: ['self-hosted', 'macOS'], created_at: '2026-12-01T00:00:00Z' }), now: Date.parse('2026-12-02T00:00:00Z') };
  t('DS-1310 a check queued on an offline runner is offline when nothing names it', offlineQueued(normaliseRollup([mac('QUEUED', null)]), stuck).length, 1);
  t('DS-2012 so is one whose runner has only a label of its own', offlineQueued(normaliseRollup([mac('QUEUED', null)]), { ...stuck, jobOf: () => ({ ...stuck.jobOf(), labels: ['vera'] }) }).length, 1);
  t('DS-1310 a check in an advisory-named workflow is never offline', offlineQueued(normaliseRollup([mac('QUEUED', null)]), { ...stuck, advisory: ['macOS PR'] }).length, 0);
  // The fields pass.mjs readPrStatus keeps on pr_status, which desk-q and the fix tries gate on.
  const saved = latestPerCheck(normaliseRollup([...green, mac('COMPLETED', 'FAILURE')])).map((c) => ({ name: c.name, workflow: c.workflow ?? null, status: c.status, conclusion: c.conclusion }));
  t('DS-1310 AC2 a saved pr_status check keeps its workflow, so it reads advisory there too', evaluateGate(saved, { required: req, advisory: ['macOS PR'] }).state, 'pass');
  const adv = new Set(['macOS PR']);
  t('DS-1310 isAdvisory: a check by its workflow', isAdvisory({ name: 'macOS related suites', workflow: 'macOS PR' }, adv), true);
  t('DS-1310 isAdvisory: a run by its workflowName', isAdvisory({ name: 'mac', workflowName: 'macOS PR' }, adv), true);
  t('DS-1310 isAdvisory: a check with no workflow, by name only', isAdvisory({ name: 'macOS related suites', workflow: null }, adv), false);
  // A waived check (an offline runner's, a flake waiver's) named like its own workflow waives itself,
  // never its still-running sibling in that workflow.
  const wf = (c) => ({ ...c, workflowName: 'Integration' });
  const sib = [...green, wf(cr('Integration', 'COMPLETED', 'FAILURE', 5)), wf(cr('browser suite', 'IN_PROGRESS', null, 5))];
  t('DS-1310 a waived check named like its workflow leaves a running sibling holding', G(sib, { waived: ['Integration'] }).state, 'pending');
  t('DS-1310 the waived check itself no longer fails the gate', G([...green, wf(cr('Integration', 'COMPLETED', 'FAILURE', 5))], { waived: ['Integration'] }).state, 'pass');
}
t('non-required running blocks', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS'), cr('x', 'IN_PROGRESS', null)]).state, 'pending');
t('run in flight blocks', G([cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS')], { runs: [{ name: 'CI', status: 'queued' }] }).state, 'pending');
t('no checks at all', evaluateGate([]).state, 'absent');
t('status context success', evaluateGate(normaliseRollup([{ context: 'ci/x', state: 'SUCCESS' }])).state, 'pass');
t('status context pending', evaluateGate(normaliseRollup([{ context: 'ci/x', state: 'PENDING' }])).state, 'pending');
t('failing runId', G([cr(req[0], 'COMPLETED', 'FAILURE', 42), cr(req[1], 'COMPLETED', 'SUCCESS')]).failing[0].runId, '42');
t('neutral required', G([cr(req[0], 'COMPLETED', 'NEUTRAL'), cr(req[1], 'COMPLETED', 'SUCCESS')]).state, 'fail');
const holds = parseHolds(['backend/**: build and push Lambda images first (./scripts/build-lambda-images-local.sh)', 'claude.md: house rules', 'none']);
t('hold split on first ": "', holds[0].why, 'build and push Lambda images first (./scripts/build-lambda-images-local.sh)');
t('hold match', matchHolds(['backend/app/x.py', 'frontend/a.ts'], holds).map((h) => h.glob).join(','), 'backend/**');
t('hold basename any depth', matchHolds(['docs/claude.md'], holds).length, 1);
t('no hold', matchHolds(['backendish/x', 'frontend/backend.ts'], holds).length, 0);
t('a hold names no check unless the item does', JSON.stringify(holds.map((h) => [h.handler, h.refused])), '[[null,null],[null,null]]');
const holdReg = createRegistry([{ id: 'plan-read', capability: 'read', hold: true, bins: ['true'], params: { pr: { type: 'integer' } }, run: () => ({ bin: 'true', args: [] }) },
  { id: 'not-a-hold', capability: 'read', bins: ['true'], run: () => ({ bin: 'true', args: [] }) }]);
const checked = parseHolds(['prisma/migrations/**: apply it to staging and production first; desk checks: plan-read', 'db/**: ; desk checks: plan-read'], holdReg);
t('DS-1157 `; desk checks: <id>` names the hold check, and the reason stops before it', JSON.stringify(checked.map((h) => [h.why, h.handler, h.refused])),
  JSON.stringify([['apply it to staging and production first', 'plan-read', null], ['(no reason given in §4 Merge holds)', 'plan-read', null]]));
t('DS-1157 a matched hold keeps its check', matchHolds(['prisma/migrations/1/m.sql'], checked).map((h) => h.handler).join(), 'plan-read');
const refusedHolds = parseHolds(['db/**: apply it first; desk runs: ./scripts/apply.sh --both', 'x/**: read it; desk checks: nope', 'y/**: read it; desk checks: not-a-hold'], holdReg);
t('DS-1157 AC2 an item carrying command text is refused naming it and the handler-id form, and keeps its hold with no check',
  JSON.stringify(refusedHolds.map((h) => [h.glob, h.why, h.handler])), JSON.stringify([['db/**', 'apply it first', null], ['x/**', 'read it', null], ['y/**', 'read it', null]]));
t('DS-1157 AC2 the refusal names the item, the handler-id form and /desk-update', /^`db\/\*\*: apply it first; desk runs: \.\/scripts\/apply\.sh --both` carries command text.*`<glob>: <why>; desk checks: <handler id>`.*\/desk-update/.test(refusedHolds[0].refused), true);
t('DS-1157 an id that is no hold check desk ships is refused, naming what it ships', `${refusedHolds[1].refused.includes('`nope`, which is no merge hold check desk ships (it ships plan-read)')} ${refusedHolds[2].refused.includes('`not-a-hold`')}`, 'true true');
const kids = [
  { key: 'T-1', merged_at: '2026-10-01T10:00:00Z', result: { pr: 11 }, promotion_hold: 'deploys infra — infra/**, 1 file(s), e.g. infra/a.tf' },
  { key: 'T-2', merged_at: '2026-10-03T10:00:00Z', result: { pr: 12 }, promotion_hold: 'build the images first — backend/**, 2 file(s), e.g. backend/x.py' },
  { key: 'T-3', merged_at: '2026-10-03T11:00:00Z', result: { pr: 13 } },
  { key: 'T-4', result: { pr: 14 }, promotion_hold: 'not merged yet' },
];
t('DS-377 the holds children carried into the base name each child and its PR', promotionHolds(kids).join(' | '), 'T-1 (#11): deploys infra — infra/**, 1 file(s), e.g. infra/a.tf | T-2 (#12): build the images first — backend/**, 2 file(s), e.g. backend/x.py');
t('DS-377 only children merged since the last promotion merged carry a hold to the next', promotionHolds(kids, '2026-10-02T00:00:00Z').map((l) => l.split(' ')[0]).join(','), 'T-2');
// Holds on what CI checks things with. The defaults /desk-setup proposes, then fixture diffs.
const ciHolds = parseHolds(['.github/**: changes CI, which decides what a merge is checked against', '.githooks/**: changes the pre-push hook',
  'package.json#scripts: changes the commands CI runs', 'tsconfig*.json: changes the typecheck', 'eslint.config.*: changes lint', 'vitest.config.*: changes the tests']);
t('keyed hold parsed', JSON.stringify([ciHolds[2].glob, ciHolds[2].path, ciHolds[2].key]), '["package.json#scripts","package.json","scripts"]');
t('plain hold has no key', ciHolds[0].key, null);
const pkg = (scripts, deps) => JSON.stringify({ name: 'app', scripts, dependencies: deps }, null, 2);
const before = pkg({ test: 'vitest run', lint: 'eslint .' }, { react: '19.0.0' });
const heldBy = (files, contents, hs = ciHolds) => matchHolds(files, hs, contents).map((h) => h.glob).join(',');
t('workflow edit held', heldBy(['.github/workflows/ci.yml'], new Map()), '.github/**');
t('scripts edit held', heldBy(['package.json'], new Map([['package.json', { before, after: pkg({ test: 'vitest run --passWithNoTests', lint: 'eslint .' }, { react: '19.0.0' }) }]])), 'package.json#scripts');
const bump = new Map([['package.json', { before, after: pkg({ test: 'vitest run', lint: 'eslint .' }, { react: '19.1.0' }) }]]);
t('version-only bump with lockfile not held', heldBy(['package.json', 'pnpm-lock.yaml'], bump), '');
t('opt-in lockfile hold', heldBy(['package.json', 'pnpm-lock.yaml'], bump, [...ciHolds, ...parseHolds(['pnpm-lock.yaml: dependency changes need a person'])]), 'pnpm-lock.yaml');
t('nested package.json scripts held', heldBy(['apps/web/package.json'], new Map([['apps/web/package.json', { before, after: pkg({ test: 'jest' }, { react: '19.0.0' }) }]])), 'package.json#scripts');
t('scripts added to a new package.json held', heldBy(['package.json'], new Map([['package.json', { before: null, after: before }]])), 'package.json#scripts');
t('tsconfig, lint and test config held', heldBy(['tsconfig.base.json', 'eslint.config.mjs', 'packages/a/vitest.config.ts'], new Map()), 'tsconfig*.json,eslint.config.*,vitest.config.*');
const unread = matchHolds(['package.json'], ciHolds);
t('unread keyed file held, saying why', unread.length === 1 && unread[0].why.endsWith('(scripts could not be compared, so held)'), true);
t('unparseable JSON counts as changed', keyChanged('{', before, 'scripts'), true);
t('dotted key', keyChanged(before, pkg({ test: 'vitest run', lint: 'eslint . --fix' }, {}), 'scripts.test'), false);
// readKeyedFiles reads at the merge base and the head; a 404 is an absent file, any other failure leaves it unread.
const calls = [];
const fakeGh = (files) => (args) => {
  calls.push(args.join(' '));
  if (args[1].includes('/compare/')) return 'a'.repeat(40) + '\n';
  const m = /contents\/(.+)\?ref=(\w+)$/.exec(args.at(-1));
  const v = files[`${decodeURIComponent(m[1])}@${m[2] === 'a'.repeat(40) ? 'base' : 'head'}`];
  if (v === 404) throw Object.assign(new Error('x'), { stderr: 'gh: Not Found (HTTP 404)' });
  if (v === 500) throw Object.assign(new Error('x'), { stderr: 'gh: Server Error (HTTP 500)' });
  return v;
};
const read = await readKeyedFiles({ repo: 'o/r', base: 'main', head: 'b'.repeat(40), files: ['package.json', 'apps/x/package.json', 'src/a.ts'], holds: ciHolds,
  run: fakeGh({ 'package.json@base': before, 'package.json@head': before, 'apps/x/package.json@base': 404, 'apps/x/package.json@head': 500 }) });
t('read at merge base and head', JSON.stringify(read.get('package.json')), JSON.stringify({ before, after: before }));
t('server error leaves the file unread', read.has('apps/x/package.json'), false);
t('only keyed-hold files read', calls.some((c) => c.includes('src/a.ts')), false);
t('unchanged scripts not held', heldBy(['package.json'], read), '');
t('nothing to read, no gh call', (await readKeyedFiles({ repo: 'o/r', base: 'main', head: 'x', files: ['a.ts'], holds: ciHolds, run: () => { throw new Error('called'); } })).size, 0);
// A code-owner hold is met where the base's CODEOWNERS gives every held file to the merging account.
const own = (p, f) => codeOwnersOf(parseCodeowners(p), f).join(' ');
t('DS-413 CODEOWNERS last match wins', own('* @a\nsrc/ @b\n', 'src/x.ts'), '@b');
t('DS-413 CODEOWNERS a trailing / owns a directory anywhere', own('apps/ @a', 'web/apps/x.ts'), '@a');
t('DS-413 CODEOWNERS a leading / anchors', own('/docs/ @a', 'web/docs/x.md'), '');
t('DS-413 CODEOWNERS docs/* does not own nested files', own('docs/* @a', 'docs/a/b.md'), '');
t('DS-413 CODEOWNERS a bare name owns a directory of that name', own('frontend @a # note', 'frontend/src/a.ts'), '@a');
t('DS-413 CODEOWNERS a pattern with no owners leaves the path unowned', own('* @a\nsrc/gen/\n', 'src/gen/x.ts'), '');
const coHold = (files) => matchHolds(files, parseHolds(['frontend/**: CODEOWNERS path, needs your code-owner approval', 'content/legal/**: legal copy sign-off']));
const coGh = (text, seen = []) => (args) => {
  seen.push(args.at(-1));
  const m = /contents\/(.+)\?ref=main$/.exec(args.at(-1));
  if (text[m?.[1]] === undefined) throw Object.assign(new Error('x'), { stderr: 'gh: Not Found (HTTP 404)' });
  if (text[m[1]] === 500) throw Object.assign(new Error('x'), { stderr: 'gh: Server Error (HTTP 500)' });
  return text[m[1]];
};
const co = (files, text, merger = 'BigBenjoman', seen) => codeOwnerHolds(coHold(files), { repo: 'o/r', base: 'main', merger, run: coGh(text, seen) });
const seen413 = [];
const mine = await co(['frontend/a.ts', 'frontend/b/c.ts'], { CODEOWNERS: '* @bigbenjoman\n' }, 'BigBenjoman', seen413);
t('DS-413 AC1 every owner the merging account: the code-owner hold is met', `${mine.held.length} ${mine.satisfied.map((h) => h.glob).join()}`, '0 frontend/**');
t('DS-413 AC1 CODEOWNERS read from the base, .github/ first, then the root', seen413.join(' '), 'repos/o/r/contents/.github/CODEOWNERS?ref=main repos/o/r/contents/CODEOWNERS?ref=main');
const other = await co(['frontend/a.ts', 'frontend/b/c.ts'], { '.github/CODEOWNERS': '* @bigbenjoman\nfrontend/b/ @bigbenjoman @alice @acme/web\n' });
t('DS-413 AC2 another owner keeps it held, naming that owner\'s approval', `${other.satisfied.length} ${other.held[0]?.why}`,
  '0 CODEOWNERS path, needs your code-owner approval (code-owner approval from @alice, @acme/web)');
t('DS-413 a held file no pattern owns stays held', (await co(['frontend/a.ts'], { CODEOWNERS: 'backend/ @bigbenjoman' })).held[0]?.why,
  'CODEOWNERS path, needs your code-owner approval (CODEOWNERS names no owner for frontend/a.ts, so held)');
t('DS-413 an unreadable CODEOWNERS stays held', (await co(['frontend/a.ts'], { '.github/CODEOWNERS': 500, CODEOWNERS: '* @bigbenjoman' })).held[0]?.why,
  'CODEOWNERS path, needs your code-owner approval (CODEOWNERS could not be read, so held)');
t('DS-413 no CODEOWNERS stays held', (await co(['frontend/a.ts'], {})).held.length, 1);
const legal = await co(['content/legal/terms.md', 'frontend/a.ts'], { CODEOWNERS: '* @bigbenjoman' });
t('DS-413 negative control: a hold whose reason is not a code-owner approval is never met by CODEOWNERS', `${legal.held.map((h) => h.why).join()} | ${legal.satisfied.map((h) => h.glob).join()}`, 'legal copy sign-off | frontend/**');
t('DS-413 no merger, nothing read and nothing met', (await codeOwnerHolds(coHold(['frontend/a.ts']), { repo: 'o/r', base: 'main', merger: null, run: () => { throw new Error('called'); } })).held.length, 1);
t('DS-413 the reason is matched as a code-owner approval in any spelling', ['needs codeowner review', 'Code owner approval', 'code-owners'].every((why) => isCodeOwnerHold({ why })) && !isCodeOwnerHold({ why: 'owner sign-off' }), true);
// /desk-setup's Merge holds step, read against what the merge driver does with the holds it proposes.
const setup = readFileSync(new URL('../skills/desk-setup/references/step-1-detect.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const setupHold = (re) => parseHolds([re.exec(setup)?.[1] ?? 'missing: missing'])[0];
// AC7: the row setup proposes, read by the reader the reviewer check uses, is the workflow's login list.
const gateStep = /\*\*Gate reviewers\.\*\*(.*?)(?= - \*\*)/.exec(setup)?.[1] ?? '';
const workflowLogins = /`PULLBOT_REVIEWERS: "([^"]+)"`/.exec(gateStep)?.[1]?.split(/[\s,]+/) ?? [];
const proposed = [...gateStep.matchAll(/`` `([^`]+)` ``/g)].map((m) => m[1]);
t('DS-577 AC7 setup step 1 proposes §4 Gate reviewers that read as the verdict job\'s login list',
  JSON.stringify([workflowLogins, gateReviewersIn(proposed)]), JSON.stringify([['agent-pullbot'], ['agent-pullbot']]));
t('DS-577 a login that begins with any or todo is a login; a TODO note is not',
  JSON.stringify([gateReviewersIn(['anya-bot']), gateReviewersIn(['todo-bot']), gateReviewersIn(['TODO: ask']), gateReviewersIn(['Any'])]), '[["anya-bot"],["todo-bot"],null,null]');
const soleHeld = await codeOwnerHolds(matchHolds(['pricing/plans.ts'], parseHolds(['pricing/**: code-owner approval'])), { repo: 'o/r', base: 'main', merger: 'BigBenjoman', run: coGh({ CODEOWNERS: '* @bigbenjoman' }) });
t('DS-424 AC1 a code-owner approval hold on a path only the merging account owns holds nothing, so setup does not propose it', `${soleHeld.held.length} ${soleHeld.satisfied.map((h) => h.glob).join()}`, '0 pricing/**');
const policy = /ask what policy the path stands for \("([^"]+)"\)/.exec(setup)?.[1];
t('DS-424 AC2 the example policy reason is not read as a code-owner approval', Boolean(policy) && !isCodeOwnerHold({ why: policy }), true);
const policyHeld = await codeOwnerHolds(matchHolds(['pricing/plans.ts'], parseHolds([`pricing/**: ${policy}`])),{ repo: 'o/r', base: 'main', merger: 'BigBenjoman', run: coGh({ CODEOWNERS: '* @bigbenjoman' }) });
t('DS-424 AC2 so a policy hold on a path the merging account alone owns stays held', `${policyHeld.held.length} ${policyHeld.satisfied.length}`, '1 0');
const theirs = setupHold(/e\.g\. `` `([^`]+)` ``\. The merge driver holds it/);
t('DS-424 AC3 setup may still propose a code-owner approval hold on a path someone else owns', `${theirs.glob} | ${isCodeOwnerHold(theirs)}`, 'billing/** | true');
const theirsHeld = await codeOwnerHolds(matchHolds(['billing/x.ts'], [theirs]), { repo: 'o/r', base: 'main', merger: 'BigBenjoman', run: coGh({ CODEOWNERS: '* @bigbenjoman\nbilling/ @acme/finance' }) });
t('DS-424 AC3 and the merge driver holds it, naming that owner', theirsHeld.held[0]?.why, 'code-owner approval from @acme/finance (code-owner approval from @acme/finance)');
t('glob *', globToRegExp('apps/*/alembic/**').test('apps/api/alembic/versions/1.py'), true);
t('glob * no slash', globToRegExp('apps/*/x').test('apps/a/b/x'), false);
t('gh-checks bucket skipping', evaluateGate(normaliseRollup([{ name: 'a', bucket: 'skipping', state: 'SKIPPED' }]), { required: ['a'] }).state, 'fail');
// A check that failed, then passed in a later workflow run on the same head (bigbenjoman/pr-ninja#532:
// Diff Sanity Scan, run 37890847605 failed, 37891018360 passed after a close/reopen).
const run = (name, conclusion, runId, startedAt, workflowName = 'Validate PRs') => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, startedAt, workflowName, detailsUrl: `https://github.com/o/r/actions/runs/${runId}/job/1` });
const superseded = [
  run(req[0], 'SUCCESS', 37891018360, '2026-10-09T05:57:01Z'),
  run(req[1], 'FAILURE', 37890847605, '2026-10-09T05:54:55Z'),
  run(req[1], 'SUCCESS', 37891018360, '2026-10-09T05:57:01Z'),
];
t('superseded failure ignored', G(superseded).state, 'pass');
t('superseded run not listed to rerun', G(superseded).failing.length, 0);
const regressed = [run(req[0], 'SUCCESS', 2, '2026-10-09T05:57:01Z'), run(req[1], 'SUCCESS', 1, '2026-10-09T05:54:55Z'), run(req[1], 'FAILURE', 2, '2026-10-09T05:57:01Z')];
t('later failure still fails', G(regressed).state, 'fail');
t('later failure runId', G(regressed).failing[0].runId, '2');
const requeued = [run(req[0], 'SUCCESS', 2, '2026-10-09T05:57:01Z'), run(req[1], 'FAILURE', 1, '2026-10-09T05:54:55Z'), { name: req[1], status: 'QUEUED', conclusion: null, workflowName: 'Validate PRs', detailsUrl: 'https://github.com/o/r/actions/runs/3/job/1' }];
t('queued rerun supersedes old failure', G(requeued).state, 'pending');
// issue-1966: run A failed, run B (created later) passed, then A's attempt 2 failed after B. Ranked by
// when the run was created, not when its latest attempt ran, B stands.
const rerunOld = [run(req[0], 'SUCCESS', 46498092772, '2026-11-30T10:00:00Z'), run(req[1], 'FAILURE', 46494184344, '2026-11-30T09:00:00Z'), run(req[1], 'SUCCESS', 46498092772, '2026-11-30T10:00:00Z'), run(req[1], 'FAILURE', 46494184344, '2026-11-30T11:00:00Z')];
t('issue-1966 AC1 a re-run attempt of an older run does not outrank a newer run', G(rerunOld).state, 'pass');
t('issue-1966 AC1 the run created last is kept, not the attempt that ran last', latestPerCheck(normaliseRollup(rerunOld)).filter((c) => c.name === req[1]).map((c) => `${c.runId} ${c.conclusion}`).join(), '46498092772 success');
t('issue-1966 within one run the later attempt wins', latestPerCheck(normaliseRollup([run('b', 'FAILURE', 5, '2026-11-30T09:00:00Z'), run('b', 'SUCCESS', 5, '2026-11-30T11:00:00Z')])).map((c) => c.conclusion).join(), 'success');
t('same name, other workflow kept', latestPerCheck(normaliseRollup([run('build', 'SUCCESS', 1, '2026-10-09T05:00:00Z', 'A'), run('build', 'FAILURE', 2, '2026-10-09T05:01:00Z', 'B')])).length, 2);
// DS-1321: two Review Gate runs from an Actions outage still listed as queued at the head, while a
// newer run of the same check passed there: the newest completed run stands, and the PR is green.
const outage = [run(req[0], 'SUCCESS', 46930000000, '2026-12-02T19:40:00Z'), run(req[1], 'SUCCESS', 46930000000, '2026-12-02T19:40:00Z'),
  { name: req[1], status: 'QUEUED', conclusion: null, workflowName: 'Validate PRs', detailsUrl: 'https://github.com/o/r/actions/runs/46925083473/job/1' },
  { name: req[1], status: 'IN_PROGRESS', conclusion: null, workflowName: 'Validate PRs', startedAt: '2026-12-02T17:00:00Z', detailsUrl: 'https://github.com/o/r/actions/runs/46927959282/job/2' }];
const outageRuns = [{ databaseId: 46925083473, name: 'Validate PRs', workflowName: 'Validate PRs', event: 'pull_request', status: 'queued' },
  { databaseId: 46927959282, name: 'Validate PRs', workflowName: 'Validate PRs', event: 'pull_request', status: 'in_progress' },
  { databaseId: 46930000000, name: 'Validate PRs', workflowName: 'Validate PRs', event: 'pull_request', status: 'completed', conclusion: 'success' }];
t('DS-1321 AC1 an older run still queued or in progress gives way to the newest completed run: green', G(outage, { runs: outageRuns }).state, 'pass');
t('DS-1321 AC1 nothing is pending or running for the superseded runs', `${G(outage, { runs: outageRuns }).pending.length} ${G(outage, { runs: outageRuns }).running.length}`, '0 0');
t('DS-1321 a newer run still queued holds the PR', G(outage, { runs: [...outageRuns, { databaseId: 46940000000, name: 'Validate PRs', workflowName: 'Validate PRs', status: 'queued' }] }).state, 'pending');
t('DS-1321 an older run of another workflow still in flight holds the PR', G(outage, { runs: [...outageRuns, { databaseId: 46920000000, name: 'Deploy', workflowName: 'Deploy', status: 'waiting' }] }).state, 'pending');
t('DS-1321 an older run is superseded only by a completed one, whatever status it is listed in',
  ['queued', 'in_progress', 'waiting', 'requested', 'pending'].map((s) => supersededRun({ databaseId: 1, workflowName: 'W', status: s }, [{ databaseId: 2, workflowName: 'W', status: 'completed' }])).join(), 'true,true,true,true,true');
t('DS-1321 a newer run not yet completed supersedes nothing', supersededRun({ databaseId: 1, workflowName: 'W', status: 'queued' }, [{ databaseId: 2, workflowName: 'W', status: 'in_progress' }]), false);
t('DS-1321 a newer run of another event (a review, its jobs skipped) supersedes nothing: the PR waits for its own run',
  G([run(req[0], 'SUCCESS', 50, '2026-12-02T19:40:00Z'), { ...run(req[1], 'SKIPPED', 51, '2026-12-02T19:41:00Z') }],
    { runs: [{ databaseId: 50, workflowName: 'Validate PRs', event: 'pull_request', status: 'queued' }, { databaseId: 51, workflowName: 'Validate PRs', event: 'pull_request_review', status: 'completed', conclusion: 'skipped' }] }).state, 'pending');
t('DS-1321 a newer run of the same event supersedes', supersededRun({ databaseId: 1, workflowName: 'W', event: 'pull_request', status: 'queued' }, [{ databaseId: 2, workflowName: 'W', event: 'pull_request', status: 'completed' }]), true);
t('DS-1321 a run with no id is never superseded', supersededRun({ name: 'CI', status: 'queued' }, [{ databaseId: 2, name: 'CI', status: 'completed' }]), false);
// DS-1323: desk's gate runs on pull_request and pull_request_review. The PR's own run (60) is still listed
// as in progress at the head; a review's newer run (61) passed every required check there.
const cross = [run(req[0], 'SUCCESS', 61, '2026-12-02T19:40:00Z'), run(req[1], 'SUCCESS', 61, '2026-12-02T19:40:00Z')];
const crossRuns = (status = 'in_progress', newer = {}) => [{ databaseId: 60, name: 'Validate PRs', workflowName: 'Validate PRs', event: 'pull_request', status },
  { databaseId: 61, name: 'Validate PRs', workflowName: 'Validate PRs', event: 'pull_request_review', status: 'completed', conclusion: 'success', ...newer }];
const jobs = (...st) => (id) => (String(id) === '60' ? st.map((status) => ({ status })) : null);
t('DS-1323 AC1 the older run of another event with no job left to report gives way: green', G(cross, { runs: crossRuns(), jobsOf: jobs('completed', 'completed') }).state, 'pass');
t('DS-1323 AC1 so for a queued one', G(cross, { runs: crossRuns('queued'), jobsOf: jobs('completed') }).state, 'pass');
t('DS-1323 AC1 nothing pending or running for it', `${G(cross, { runs: crossRuns(), jobsOf: jobs('completed') }).pending.length} ${G(cross, { runs: crossRuns(), jobsOf: jobs('completed') }).running.length}`, '0 0');
t('DS-1323 AC2 a job that can still report holds the PR, whatever its status',
  ['queued', 'in_progress', 'waiting', 'requested', 'pending'].map((s) => G(cross, { runs: crossRuns(), jobsOf: jobs('completed', s) }).state).join(), 'pending,pending,pending,pending,pending');
t('DS-1323 AC2 jobs that cannot be read hold it', G(cross, { runs: crossRuns() }).state, 'pending');
t('DS-1323 AC2 a reader that throws holds it', G(cross, { runs: crossRuns(), jobsOf: () => { throw new Error('gh'); } }).state, 'pending');
t('DS-1323 AC1 a run that lists no job at all has none left to report: green', G(cross, { runs: crossRuns('queued'), jobsOf: jobs() }).state, 'pass');
t('DS-1323 AC2 a run waiting, requested or pending (an approval, a concurrency group) holds it, jobs or not',
  ['waiting', 'requested', 'pending', 'action_required'].map((s) => G(cross, { runs: crossRuns(s), jobsOf: jobs('completed') }).state).join(), 'pending,pending,pending,pending');
t('DS-1323 AC2 a newer run that skipped (a review run whose jobs were all skipped) passes over nothing',
  G(cross, { runs: crossRuns('in_progress', { conclusion: 'skipped' }), jobsOf: jobs('completed') }).state, 'pending');
t('DS-1323 AC2 a newer run still in flight passes over nothing', G(cross, { runs: crossRuns('in_progress', { status: 'in_progress', conclusion: null }), jobsOf: jobs('completed') }).state, 'pending');
t('DS-1323 a newer run of the same event is supersededRun\'s: it passes over the older run without reading its jobs', G(cross, { runs: crossRuns('in_progress', { event: 'pull_request' }), jobsOf: () => { throw new Error('read'); } }).state, 'pass');
t('DS-1323 staleCrossEvent itself passes over no run for a newer one of the same event', staleCrossEvent(crossRuns()[0], crossRuns('in_progress', { event: 'pull_request' }), () => [{ status: 'completed' }]), false);
t('DS-1323 an older passing run of another event passes over nothing', staleCrossEvent({ databaseId: 62, workflowName: 'Validate PRs', event: 'pull_request', status: 'queued' }, crossRuns(), () => [{ status: 'completed' }]), false);
t('DS-1323 another workflow\'s passing run passes over nothing', G(cross, { runs: crossRuns('in_progress', { workflowName: 'Deploy', name: 'Deploy' }), jobsOf: jobs('completed') }).state, 'pending');
t('DS-1323 a run with no event or id is never passed over',
  [staleCrossEvent({ databaseId: 60, workflowName: 'Validate PRs', status: 'queued' }, crossRuns(), () => [{ status: 'completed' }]),
    staleCrossEvent({ workflowName: 'Validate PRs', event: 'pull_request', status: 'queued' }, crossRuns(), () => [{ status: 'completed' }])].join(), 'false,false');
{
  // readRunJobs reads one page: a run GitHub counts more jobs for than that page holds reads as unread.
  const tmp = scratch('gate-run-jobs-');
  writeFileSync(join(tmp, 'gh'), '#!/bin/sh\nprintf \'%s\' "$JOBS_JSON"\n', { mode: 0o755 });
  const read = (json) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { readRunJobs } from ${JSON.stringify(new URL('../desk/bin/gate.mjs', import.meta.url).pathname)}; console.log(JSON.stringify(readRunJobs('o/r', 60)));`],
    { encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, JOBS_JSON: json } }).stdout.trim();
  t('DS-1323 every job on the page GitHub counts: read', read('{"total_count":1,"jobs":[{"status":"completed"}]}'), '[{"status":"completed"}]');
  t('DS-1323 more jobs than the page read: null, so the run holds', read('{"total_count":101,"jobs":[{"status":"completed"}]}'), 'null');
}

// A required check whose workflow never runs on the PR's base: ci.yml runs only on PRs into main and
// production, and on pushes to main.
const ciYml = (branches) => [
  'name: CI', '', 'on:', '  push:', '    branches: [main]', '  pull_request:', `    branches: ${branches} # PRs only`, '',
  'jobs:', '  lint:', '    name: "Lint, Type Check & Build"', '    runs-on: ubuntu-latest', '    steps:', '      - name: Checkout', '        uses: actions/checkout@v4',
].join('\n');
const signoff = ['name: Script Sign-off', 'on:', '  pull_request:', '    branches-ignore:', "      - 'release/**'", 'jobs:', '  verify-script-sign-off:', '    name: Verify script sign-off', '    runs-on: ubuntu-latest'].join('\n');
const FEAT = 'feat/VPL-626-voice-pa-on-off-contacts';
const wfs = (branches) => [{ file: '.github/workflows/ci.yml', text: ciYml(branches) }, { file: '.github/workflows/signoff.yml', text: signoff }];
const HEADB = 'feature/VPL-627-voice-pa-contacts-file';
const U = (required, base, workflows, branch = HEADB) => untriggeredChecks(required, base, workflows, { branch });
const lintOn = (on) => [{ file: 'w.yml', text: `${on}\njobs:\n  lint:\n    runs-on: x\n` }];
t('DS-410 branch filters: * stops at /, ** does not, ! takes back', [branchMatches(['feat/*'], FEAT), branchMatches(['feat/*'], 'feat/a/b'), branchMatches(['feat/**'], 'feat/a/b'), branchMatches(['**', '!feat/**'], FEAT), branchMatches(['main'], 'feat/main')].join(','), 'true,false,true,false,false');
t('DS-410 a pattern that does not compile counts as matching', branchMatches(['feat/[a'], FEAT), true);
const never = U(req, FEAT, wfs('[main, production]'));
t('DS-410 the check whose workflow runs only into main and production is untriggered on a feature base', JSON.stringify(Object.keys(never)), JSON.stringify([req[0]]));
t('DS-410 its reason names the workflow trigger', never[req[0]], `never runs on PRs into ${FEAT} (workflow trigger: .github/workflows/ci.yml runs on pull requests only into main, production)`);
t('DS-410 negative control: the same workflow on a PR into main is not untriggered', JSON.stringify(U(req, 'main', wfs('[main, production]'))), '{}');
t("DS-410 negative control: once the trigger takes 'feat/**', nothing is untriggered", JSON.stringify(U(req, FEAT, wfs("[main, production, 'feat/**']"))), '{}');
t('DS-410 a branches-ignore filter that leaves the base out runs there', JSON.stringify(U(['Verify script sign-off'], FEAT, wfs('[main]'))), '{}');
t('DS-410 a check no workflow reports (an app) is left out', JSON.stringify(U(['Vercel'], FEAT, wfs('[main]'))), '{}');
t('DS-410 a workflow with no pull_request trigger says so', U(['lint'], FEAT, lintOn('on:\n  push:\n    branches: [main]')).lint, `never runs on PRs into ${FEAT} (workflow trigger: w.yml has no pull_request trigger)`);
// Shapes it must not blame: each either runs on the base or does not read, so counts as running.
t('DS-410 a multi-line flow branch list is read, and does not throw', JSON.stringify([U(['lint'], FEAT, lintOn('on:\n  pull_request:\n    branches: [\n      main,\n      production\n    ]')), U(['lint'], 'main', lintOn('on:\n  pull_request:\n    branches: [\n      main,\n    ]'))]), JSON.stringify([{ lint: `never runs on PRs into ${FEAT} (workflow trigger: w.yml runs on pull requests only into main, production)` }, {}]));
t('DS-410 an indentless branch list is read', Object.keys(U(['lint'], 'main', lintOn('on:\n  pull_request:\n    branches:\n    - main'))).length, 0);
t('DS-410 an indentless on: event list counts pull_request as unfiltered', Object.keys(U(['lint'], FEAT, lintOn('on:\n- push\n- pull_request'))).length, 0);
t('DS-410 an inline on: list counts pull_request as unfiltered', Object.keys(U(['lint'], FEAT, lintOn('on: [push, pull_request]'))).length, 0);
t('DS-410 a flow-mapping on: does not read, so counts as running', Object.keys(U(['lint'], FEAT, lintOn('on: { pull_request: { branches: [main] } }'))).length, 0);
t('DS-410 a branch pattern with a [class] does not read, so counts as running', Object.keys(U(['lint'], FEAT, lintOn("on:\n  pull_request:\n    branches: ['release/v[0-9]', main]"))).length, 0);
t('DS-410 pull_request_target takes its trigger from the base, so counts as running', Object.keys(U(['lint'], FEAT, lintOn('on:\n  pull_request_target:\n    branches: [main]'))).length, 0);
t('DS-410 a reusable workflow runs on its caller\'s PRs', Object.keys(U(['lint'], FEAT, lintOn('on:\n  workflow_call:'))).length, 0);
t('DS-410 a push to the PR\'s branch reports on its head', Object.keys(U(['lint'], FEAT, lintOn('on:\n  push:\n    branches: [\'feature/**\']\n  pull_request:\n    branches: [main]'))).length, 0);
t('DS-410 with no head branch to test, a filtered push counts as running', Object.keys(U(['lint'], FEAT, lintOn('on:\n  push:\n    branches: [main]'), null)).length, 0);
t('DS-410 a matrix leg is its job\'s', Object.keys(U(['lint (node 20)'], FEAT, lintOn('on:\n  pull_request:\n    branches: [main]'))).join(), 'lint (node 20)');
const seen = [cr('Label PR', 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS'), cr('Vercel', 'COMPLETED', 'SUCCESS')];
const g410 = G(seen, { untriggered: never });
t('DS-410 AC1 the gate reason names the workflow trigger, not "has not reported"', g410.reasons[0], `required check "${req[0]}" ${never[req[0]]}`);
t('DS-410 AC1 the gate lists the untriggered check', JSON.stringify([g410.state, g410.untriggered]), JSON.stringify(['absent', [req[0]]]));
t('DS-410 negative control: with no untriggered map the reason is unchanged', G(seen).reasons[0], `required check "${req[0]}" has not reported`);
t('DS-410 AC2 once the check reports green, the gate passes as before', G([...seen, cr(req[0], 'COMPLETED', 'SUCCESS')], { untriggered: never }).state, 'pass');
const wcalls = [];
const wfGh = (args) => {
  wcalls.push(args.join(' '));
  if (args[1].endsWith('/contents/.github/workflows?ref=abc')) return '.github/workflows/ci.yml\n.github/workflows/README.md\n.github/workflows/gone.yaml';
  if (args.at(-1).includes('gone.yaml')) throw new Error('HTTP 500');
  return ciYml('[main]');
};
const readWf = readWorkflows({ repo: 'o/r', ref: 'abc', run: wfGh });
t('DS-410 readWorkflows reads the yaml files at the ref, leaving out one it cannot read', JSON.stringify(readWf.map((w) => w.file)), JSON.stringify(['.github/workflows/ci.yml']));
t('DS-410 readWorkflows reads nothing when the directory cannot be listed', readWorkflows({ repo: 'o/r', ref: 'x', run: () => { throw new Error('404'); } }).length, 0);

// DS-1331: workflow files are read once per repo and commit. The listing gives each file's blob SHA.
{
const SHA_A = 'a'.repeat(40), SHA_B = 'b'.repeat(40), BLOB_CI = '1'.repeat(40), BLOB_LINT = '2'.repeat(40);
const wfDir = scratch('gate-workflows-');
const wfCachePath = join(wfDir, 'workflows.json');
const wfCalls = [];
const blobs = { [SHA_A]: [BLOB_CI, BLOB_LINT], [SHA_B]: [BLOB_CI, '3'.repeat(40)] };
const wfApi = (args) => {
  wfCalls.push(args.join(' '));
  const listing = /contents\/\.github\/workflows\?ref=(.+)$/.exec(args[1]);
  const [ci, lint] = listing ? blobs[listing[1]] ?? blobs[SHA_A] : [];
  if (listing) return `${ci} .github/workflows/ci.yml\n${lint} .github/workflows/lint.yml`;
  return ciYml('[main]');
};
const wfRead = (ref, o = {}) => readWorkflows({ repo: 'O/R', ref, run: wfApi, cache: workflowsCache(() => wfDir), commit: (r) => (r === 'feat/x' ? SHA_A : r), ...o });
const first = wfRead(SHA_A);
const firstCalls = wfCalls.length;
const again = wfRead(SHA_A);
t('DS-1331 AC1 the first read at a commit reads the listing and each file', firstCalls, 3);
t('DS-1331 AC1 a second read at the same commit, from a newly opened cache, makes no GitHub call', wfCalls.length, firstCalls);
t('DS-1331 AC1 and gives the same files', JSON.stringify(again), JSON.stringify(first));
t('DS-1331 AC1 the entry is keyed by repo and commit', Object.hasOwn(JSON.parse(readFileSync(wfCachePath, 'utf8')), `workflows:o/r@${SHA_A}`), true);
wfCalls.length = 0;
wfRead(SHA_B);
t('DS-1331 a new commit reads its listing and only the file whose blob changed', wfCalls.length, 2);
wfCalls.length = 0;
const viaBranch = wfRead('feat/x');
t('DS-1331 AC2 a branch is read at the commit it resolves to, with no GitHub call', JSON.stringify([wfCalls.length, viaBranch.length]), JSON.stringify([0, 2]));
const gitCalls = [];
const fakeGit = (args) => { gitCalls.push(args.join(' ')); return `${SHA_A}\trefs/heads/feat/x\n${SHA_B}\trefs/heads/feat/x-2\n`; };
t('DS-1331 AC2 refCommit resolves a branch with git ls-remote on origin', refCommit('O/R', 'feat/x', { url: 'git@github.com:o/r.git\n', git: fakeGit }), SHA_A);
t('DS-1331 AC2 by git alone', gitCalls.join('; '), 'ls-remote origin refs/heads/feat/x');
t('DS-1331 AC2 a full SHA is its own commit, with no git call', refCommit('o/r', SHA_B.toUpperCase(), { url: 'https://github.com/o/r', git: () => { throw new Error('called'); } }), SHA_B);
t('DS-1331 AC2 negative control: an origin that is another repo resolves nothing', refCommit('o/r', 'feat/x', { url: 'https://github.com/o/other.git', git: fakeGit }), null);
t('DS-1331 AC2 negative control: a branch not on origin resolves nothing', refCommit('o/r', 'feat/none', { url: 'https://github.com/o/r', git: fakeGit }), null);
t('DS-1331 AC2 negative control: an unreadable origin resolves nothing', refCommit('o/r', 'feat/x', { url: null, git: fakeGit }), null);
wfCalls.length = 0;
wfRead('feat/unresolved', { commit: () => null });
wfRead('feat/unresolved', { commit: () => null });
t('DS-1331 an unresolved branch is read as it is, each time, as before', JSON.stringify([wfCalls.length, wfCalls[0]]), JSON.stringify([6, 'api repos/O/R/contents/.github/workflows?ref=feat%2Funresolved --jq .[] | select(.type == "file") | "\\(.sha) \\(.path)"']));
// AC3: an entry that does not read as one, then a cache file that is not JSON.
const kept = JSON.parse(readFileSync(wfCachePath, 'utf8'));
kept[`workflows:o/r@${SHA_A}`].value = 'garbage';
writeFileSync(wfCachePath, JSON.stringify(kept));
wfCalls.length = 0;
const reread = wfRead(SHA_A);
t('DS-1331 AC3 an unreadable entry is read again', JSON.stringify([wfCalls.length > 0, JSON.stringify(reread) === JSON.stringify(first)]), JSON.stringify([true, true]));
t('DS-1331 AC3 and rewritten', Array.isArray(JSON.parse(readFileSync(wfCachePath, 'utf8'))[`workflows:o/r@${SHA_A}`].value), true);
writeFileSync(wfCachePath, '{ not json');
wfCalls.length = 0;
wfRead(SHA_A);
const rewritten = wfCalls.length;
wfRead(SHA_A);
t('DS-1331 AC3 an unreadable cache file is read again, rewritten, and then serves the next read', JSON.stringify([rewritten, wfCalls.length]), JSON.stringify([3, 3]));
// A read that left a file out keeps no listing, so the next read tries that file again.
const failing = (args) => { if (args.at(-1).includes('lint.yml')) throw new Error('HTTP 500'); return wfApi(args); };
const fresh = scratch('gate-workflows-part-');
readWorkflows({ repo: 'o/r', ref: SHA_A, run: failing, cache: workflowsCache(() => fresh) });
wfCalls.length = 0;
readWorkflows({ repo: 'o/r', ref: SHA_A, run: wfApi, cache: workflowsCache(() => fresh) });
t('DS-1331 a partial read keeps no listing: the next read lists again and reads only the file it missed', wfCalls.length, 2);
const noDir = () => workflowsCache(() => { throw new Error('no state'); });
wfCalls.length = 0;
readWorkflows({ repo: 'o/r', ref: SHA_A, run: wfApi, cache: noDir() });
readWorkflows({ repo: 'o/r', ref: SHA_A, run: wfApi, cache: noDir() });
t('DS-1331 with no cache dir nothing is kept on disk for the next caller', wfCalls.length, 6);
}
{
  // A job the gate read by id is answered from disk for JOB_TTL_MS, across gate runs.
  const dir = scratch('gate-jobs-');
  const sent = [];
  const job = (args) => { sent.push(args[1]); if (args[1].endsWith('/9')) throw new Error('HTTP 502'); return JSON.stringify({ id: 7, status: 'queued', labels: ['self-hosted'], created_at: '2026-12-07T09:00:00Z', steps: [] }); };
  const at = Date.parse('2026-12-07T10:00:00Z');
  const run = (now) => { const c = jobsCache(() => dir, { now }); const j = [cachedJob(c, 'o/r', 7, job), cachedJob(c, 'o/r', 9, job)]; c.save(); return j; };
  const first = run(at);
  run(at + 4 * 60 * 1000);
  t('DS-1399 AC5 a job read under 5 minutes ago is answered from the cache with no request', sent.filter((p) => p.endsWith('/7')).length, 1);
  t('DS-1399 AC5 it keeps the fields the offline check reads', JSON.stringify(first[0]), '{"status":"queued","labels":["self-hosted"],"created_at":"2026-12-07T09:00:00Z","runner_name":null}');
  t('DS-1399 AC5 a job that could not be read is not kept', sent.filter((p) => p.endsWith('/9')).length, 2);
  run(at + JOB_TTL_MS + 60 * 1000);
  t('DS-1399 AC5 past 5 minutes the job is read again', sent.filter((p) => p.endsWith('/7')).length, 2);
}

// A base cut before main added 'feat/**' to the trigger: the head's copy and the base's copy lack it,
// main's has it.
const stale = (atBase, atDefault) => staleTriggers(never, FEAT, { branch: HEADB, defaultBranch: 'main', atBase, atDefault });
const s416 = stale(wfs('[main, production]'), wfs("[main, production, 'feat/**']"));
t('DS-416 a check only the default branch\'s workflow runs on the base is behind, not untriggered', JSON.stringify([Object.keys(s416.behind), s416.untriggered, s416.reopen]), JSON.stringify([[req[0]], {}, {}]));
const g416 = G(seen, { untriggered: { ...s416.untriggered, ...s416.behind } });
t('DS-416 AC1 the gate reason says the base is behind the default branch, which runs the check', g416.reasons[0],
  `required check "${req[0]}" has not reported because ${FEAT} is behind main, whose copy of its workflow runs it on PRs into ${FEAT}: syncing ${FEAT} with main and reopening the PR starts it`);
t('DS-416 AC1 the reason names no workflow change', /trigger|add /.test(g416.reasons[0]), false);
const r416 = stale(wfs("[main, production, 'feat/**']"), wfs("[main, production, 'feat/**']"));
t('DS-416 once the base has the trigger, the check is to reopen', JSON.stringify([Object.keys(r416.reopen), r416.behind, r416.untriggered]), JSON.stringify([[req[0]], {}, {}]));
const n416 = stale(wfs('[main, production]'), wfs('[main, production]'));
t('DS-416 AC5 a check neither copy runs keeps the DS-410 trigger reason', JSON.stringify(n416), JSON.stringify({ untriggered: never, behind: {}, reopen: {} }));
t('DS-416 AC5 its gate reason still names the workflow trigger', G(seen, { untriggered: n416.untriggered }).reasons[0], `required check "${req[0]}" ${never[req[0]]}`);
t('DS-416 a copy that does not read blames nothing on the base', JSON.stringify(stale([], [])), JSON.stringify({ untriggered: never, behind: {}, reopen: {} }));

// At a batch's admission there is no head yet: its children's branches are cut from the base.
const atAdmit = (atBase, atDefault, branches = [HEADB]) => baseUntriggered(req, FEAT, { branches, defaultBranch: 'main', atBase, atDefault });
t('DS-412 AC1 a check neither copy of its workflow runs on the base is named, with its workflow file', JSON.stringify(atAdmit(wfs('[main, production]'), wfs('[main, production]'))), JSON.stringify(never));
t('DS-412 a check only the default branch\'s copy runs is left to the base sync', JSON.stringify(atAdmit(wfs('[main, production]'), wfs("[main, production, 'feat/**']"))), '{}');
t('DS-412 AC3 negative control: a base the workflow triggers on names nothing', JSON.stringify(atAdmit(wfs("[main, 'feat/**']"), wfs("[main, 'feat/**']"))), '{}');
t('DS-412 a copy that does not read names nothing', JSON.stringify(atAdmit([], [])), '{}');
t('DS-412 a default branch copy that does not read refuses nothing, though the base\'s lacks the trigger', JSON.stringify(atAdmit(wfs('[main, production]'), [])), '{}');
t('DS-412 a default branch copy missing the check\'s workflow refuses nothing', JSON.stringify(atAdmit(wfs('[main, production]'), lintOn('on: [pull_request]'))), '{}');
t('DS-412 on the default branch itself, the base\'s copy alone decides', JSON.stringify(baseUntriggered(req, 'main', { branches: [HEADB], defaultBranch: 'main', atBase: wfs('[production]'), atDefault: [] })), JSON.stringify(untriggeredChecks(req, 'main', wfs('[production]'), { branch: HEADB })));
const lintPush = lintOn("on:\n  push:\n    branches: ['feature/**']\n  pull_request:\n    branches: [main]");
t('DS-412 a push trigger on one child\'s branch does not excuse another child', Object.keys(baseUntriggered(['lint'], FEAT, { branches: ['feature/a', 'fix/b'], atBase: lintPush, atDefault: lintPush })).join(), 'lint');

// Briefing answers survive a requeue: answer.mjs appends below the sibling-notes block.
const brief = ['Answer file to wait on: x', '', 'These questions were put to the user before you started.', '',
  `${ANSWER_HEAD} (2026-10-09T04:40Z)`, '', 'credits from the homepage list', '',
  `${SIBLING_HEAD} in this batch have found`, '', '## MEMORY', 'cap tests', '',
  `${ANSWER_HEAD} (2026-10-09T05:30Z)`, '', 'BINDING FIX ROUND: + VAT beside each price', ''].join('\n');
const kept = collectAnswers(brief);
t('first answer kept', kept.includes('credits from the homepage list'), true);
t('answer after sibling notes kept', kept.includes('BINDING FIX ROUND'), true);
t('sibling notes not folded in', kept.includes('## MEMORY'), false);
t('stable on respawn', collectAnswers(`${ANSWER_HEAD} (a)\n\nx\n\n${kept}\n\n${SIBLING_HEAD}\n\nnotes`).split(ANSWER_HEAD).length - 1, 3);
t('no answers', collectAnswers('just notes'), '');

// The sibling-notes block is capped: the header stays, the newest entries stay, the file is named.
const header = '# Batch notes\n\n## MEMORY — mandatory\n\nHEADER-RULE cap the runner\n\n';
const notesOf = (n) => header + Array.from({ length: n }, (_, i) => `- [X-${i + 1}] note ${i + 1} padded to a realistic length\n`).join('');
const P = '/state/batch-notes.md';
t('DS-362 AC3 notes below the cap unchanged', capNotes(notesOf(3), P, 1000), notesOf(3));
const at = notesOf(20);
t('DS-362 AC3 notes exactly at the cap unchanged', capNotes(at, P, Buffer.byteLength(at)), at);
const cut = capNotes(notesOf(600), P, 4000);
t('DS-362 AC1 notes above the cap cut within it', cut.length <= 4000, true);
t('DS-362 AC2 the header kept', cut.startsWith(header), true);
t('DS-362 AC2 the newest entry kept', cut.includes('- [X-600] note 600 '), true);
t('DS-362 AC2 the oldest entry cut', cut.includes('- [X-1] note 1 '), false);
t('DS-362 AC2 the full file named', cut.trimEnd().endsWith('every note is in batch-notes.md in the batch\'s state directory (desk-env paths prints it as DESK_STATE): grep it]'), true);
t('DS-362 a header over the cap is cut within it', Buffer.byteLength(capNotes(`${'x'.repeat(5000)}\n- [X-1] y\n`, P, 1000)) <= 1000, true);
t('DS-362 MAX_NOTES is the default cap', Buffer.byteLength(capNotes(notesOf(1000), P)) <= MAX_NOTES, true);
// issue-1833: notes with a multi-byte header, cut under paths of every length up to 260 characters.
const mbNotes = `# Batch notes\n\n## MEMORY — mandatory\n\n${Array.from({ length: 600 }, (_, i) => `- [X-${i + 1}] note ${i + 1} padded to a realistic length\n`).join('')}`;
const cutAt = (n) => capNotes(mbNotes, `/${'d'.repeat(n)}/state/batch-notes.md`, 4000);
const lens = Array.from({ length: 261 }, (_, n) => n);
t('issue-1833 AC1 the cut is the same whatever the path\'s length', lens.every((n) => cutAt(n) === cutAt(0)), true);
t('issue-1833 the cut is within the cap in bytes, not characters', Buffer.byteLength(cutAt(0)) <= 4000 && Buffer.byteLength(cutAt(0)) > 3900, true);
t('issue-1833 a cut never splits a character', capNotes(`${'é'.repeat(3000)}\n- [X-1] y\n`, P, 1001).includes('�'), false);

// DS-422: §4 State checks.
const sc = (items) => JSON.stringify(parseStateChecks(items));
t('DS-422 unset is desk-gate.yml\'s two state jobs', sc(null), JSON.stringify({ checks: [{ name: 'desk-review verdict', kind: 'verdict' }, { name: 'protected-path approval', kind: 'approval' }], errors: [] }));
t('DS-422 kinds and a bare check', sc(['🌿 Local Adversarial Code Review: verdict', '🔐 Review gate: approval', '🏁 CI gate']),
  JSON.stringify({ checks: [{ name: '🌿 Local Adversarial Code Review', kind: 'verdict' }, { name: '🔐 Review gate', kind: 'approval' }, { name: '🏁 CI gate', kind: null }], errors: [] }));
t('DS-422 a check name may hold ": "', sc(['Gate: title: approval']), JSON.stringify({ checks: [{ name: 'Gate: title', kind: 'approval' }], errors: [] }));
t('DS-422 none names none', sc(['none']), JSON.stringify({ checks: [], errors: [] }));
t('DS-422 an unknown kind is an error, never a guess', parseStateChecks(['Review gate: approve']).errors.join(), '`Review gate: approve`');
t('#737 external names the reviewer login', sc(['🔐 Review gate: external agent-pullbot']), JSON.stringify({ checks: [{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot' }], errors: [] }));
t('#737 external with no login is an error', parseStateChecks(['🔐 Review gate: external']).errors.length, 1);
t('#737 a failing external check carries its login', JSON.stringify(stateFailing([{ name: '🔐 Review gate' }], parseStateChecks(['🔐 Review gate: external agent-pullbot']).checks)), JSON.stringify([{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot' }]));
t('DS-422 stateFailing keeps only the state checks, with their kinds', JSON.stringify(stateFailing([{ name: 'tests', runId: '1' }, { name: '🔐 Review gate', runId: '2' }], parseStateChecks(['🔐 Review gate: approval']).checks)),
  JSON.stringify([{ name: '🔐 Review gate', runId: '2', kind: 'approval' }]));
{
  const gateRow = parseStateChecks(['🔐 Review gate: approval', '🏁 CI gate']).checks;
  const kindOf = (line, name = '🔐 Review gate') => stateFailing([{ name, runId: '2' }], gateRow, () => line)[0]?.kind ?? null;
  t('DS-583 AC1 a check listed as approval whose line says no review is at the head takes kind verdict', kindOf('No PullBot review at f93b2f8a0 yet'), 'verdict');
  t('DS-583 AC1 so does one whose verdict is for an older head', kindOf('The latest desk-review verdict is at 135ce1536, not the head f93b2f8a0. Review this head.'), 'verdict');
  t('DS-583 AC3 one asking an approval for protected files keeps kind approval',
    kindOf('Approval required — 2 protected file(s): `packages/db/prisma/schema.prisma`, `apps/web/package.json`'), 'approval');
  t('DS-583 AC3 so does one asking an approval at the head', kindOf('It touches `package.json` with a `feat` change. One approval at the head from someone with write access clears it.'), 'approval');
  t('DS-583 AC4 one whose line could not be read keeps its §4 kind', `${kindOf(null)} ${kindOf(undefined)}`, 'approval approval');
  t('DS-583 a verdict that is there and not clean keeps kind approval', kindOf('The desk-review verdict at f93b2f8a0 is not clean: p1=1.'), 'approval');
  const FINDING = '1 outstanding finding(s) at f93b2f8a0 (P0=0 P1=0 P2=1).', GAPS = '2 open requirement gap(s) at f93b2f8a0.';
  t('DS-2011 AC1 one whose line counts outstanding findings takes kind verdict', kindOf(FINDING), 'verdict');
  t('DS-2011 AC2 so does one whose line counts open requirement gaps', kindOf(GAPS), 'verdict');
  t('DS-2011 AC1 the line is read as its counts, by severity where it gives them', JSON.stringify([countedIn(FINDING), countedIn(GAPS), countedIn('3 outstanding findings and 1 open gap at the head')]),
    JSON.stringify([{ findings: 1, gaps: 0, p0: 0, p1: 0, p2: 1 }, { findings: 0, gaps: 2 }, { findings: 3, gaps: 1 }]));
  t('DS-2011 AC4 a line asking an approval counts nothing, whatever else it says', JSON.stringify(['Approval required — 2 protected file(s): `a`, `b`', '1 outstanding finding(s); approval required for 1 protected file(s): `a`'].map(countedIn)), '[null,null]');
  t('DS-2011 AC6 a line desk does not recognise, or one counting none, keeps the kind §4 gives it',
    ['The gate failed: see the log', 'It has 40 changed files', '0 outstanding finding(s) at f93b2f8a0 (P0=0 P1=0 P2=0).', '3 findings were refuted'].map((l) => kindOf(l)).join(), 'approval,approval,approval,approval');
  t('DS-2011 AC6 nor does a counting line give a bare state check a kind', kindOf(FINDING, '🏁 CI gate'), null);
  t('DS-2011 AC3 the account a line says a review is missing from', JSON.stringify(['No PullBot review from agent-pullbot at ee373afa2 yet.', 'No PullBot review at ee373afa2 yet', FINDING].map(reviewFrom)), '["agent-pullbot",null,null]');
  t('DS-583 a bare state check is never given a kind by its line',kindOf('No PullBot review at f93b2f8a0 yet', '🏁 CI gate'), null);
}
// ---- DS-503: a hold whose step an agent can check is told from one only a person takes.
const kinds = (items) => parseHolds(items).map(holdKind).join();
const dryRun = 'frontend/e2e/**: skim the Confluence Sync dry-run comment first (AGENTS.md)';
t('DS-503 AC1 a hold asking for a bot comment to be read is an agent\'s check', kinds([dryRun]), 'agent');
t('DS-1157 with a hold check desk ships named, it is a check hold', parseHolds([`${dryRun}; desk checks: plan-read`], holdReg).map(holdKind).join(), 'check');
t('DS-1157 with command text, it is refused', kinds([`${dryRun}; desk runs: bash ~/routines/confluence-dry-run.sh`]), 'refused');
const askClass = ['content/legal/**: legal copy sign-off', 'src/billing/**: touches billing', 'prisma/migrations/**: apply the migration to staging and production first',
  'infra/**: cdk deploy the stack', 'auth/**: rotate the OAuth client secret', 'pricing/**: pricing changes are signed off by finance', 'backend/**: build and push Lambda images first',
  'copy/**: customer emails, whose length is what they cost', 'pnpm-lock.yaml: dependency changes are merged by a person'];
t('DS-503 AC3 a hold in an ask class, or a sign-off, deploy or push, stays a person\'s', kinds(askClass), askClass.map(() => 'person').join());
t('DS-503 AC3 `person only` in the reason forces a person\'s hold', kinds(['docs/**: read the docs preview; person only']), 'person');
t('DS-503 AC3 so does a code-owner approval', holdNeedsPerson('CODEOWNERS path, needs your code-owner approval'), true);
t('DS-585 the ask-category words a hold reason names are decisions.mjs ASK_TERMS, none lost from before', JSON.stringify(['the stripe webhook', 'billing', 'payments page', 'invoices', 'refunds', 'prices', 'spending cap', 'budgets', 'costs', 'contract', 'legal copy', 'compliance', 'regulator', 'cookie policy', 'privacy', 'GDPR', 'licensing', 'production', 'prod', 'credentials', 'secrets', 'api-key', 'tokens', 'passwords', 'a paid plan'].map(holdNeedsPerson)), JSON.stringify(Array(25).fill(true)));
t('DS-585 and an agent check still is not a person\'s step', holdNeedsPerson('lint and unit tests must pass'), false);
const factsAndCopy = ['launch/**: Ben confirms the launch date first', 'marketing/**: the client signs off the wording', 'sms/**: SMS template text, each message is billed',
  'content/**: design review by Sam before merging', 'partners/**: ask the partner for their logo'];
t('DS-503 AC3 a fact only the person holds, or copy that costs, stays a person\'s', kinds(factsAndCopy), factsAndCopy.map(() => 'person').join());
t('DS-503 a reason desk wrote itself (no reason given) is a person\'s, never a config gap',
  `${kinds(['legacy/**'])} ${holdKind({ why: `${NO_REASON} (scripts could not be compared, so held)` })}`, 'person person');
const order = [{ glob: 'a', why: 'read the bot comment' }, { glob: 'b', why: 'legal sign-off' }, { glob: 'c', why: 'x', handler: 'c-check' }, { glob: 'd', why: 'read the dry-run' }, { glob: 'e', why: 'y', handler: 'e-check' }];
t('DS-503 agentLast puts a person\'s hold before an agent\'s, so the merge driver\'s note names the person\'s step', agentLast(order).map((h) => h.glob).join(''), 'bcead');
const ciRows = [...setup.matchAll(/\| `` `([^`]+)` `` \|/g)].map((m) => m[1]).filter((x) => /^[^:]+: changes /.test(x));
t('DS-503 AC3 every hold on the checks desk-setup proposes stays a person\'s', `${ciRows.length > 5} ${kinds(ciRows)}`, `true ${ciRows.map(() => 'person').join()}`);
t('DS-503 negative control: a check with no ask-class word is an agent\'s', kinds(['claude.md: house rules', 'e2e/**: read the dry-run comment the docs bot posts']), 'agent,agent');
t('DS-503 AC1 desk-setup sorts each proposed hold with hold-kind and gives an agent\'s a hold check', /gate\.mjs hold-kind/.test(setup) && /\*\*`agent`\*\*: .*propose the item as `` `<glob>: <why>; desk checks: <handler id>` ``/.test(setup), true);
// The CLI desk-setup and desk-update run: items given, else the config's §4 Merge holds.
const gtmp = scratch('gate-503-');
const gconf = join(gtmp, 'config.md');
writeFileSync(gconf, `## 4. Tracker, tools and team\n\n| Field | Value |\n|---|---|\n| Merge holds | \`${dryRun}\`, \`content/legal/**: legal copy sign-off\`, \`db/**: check the plan; desk runs: ./plan.sh\` |\n`);
const gcli = (args) => spawnSync(process.execPath, [new URL('../desk/bin/gate.mjs', import.meta.url).pathname, 'hold-kind', ...args], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: gconf } });
t('DS-503 AC2 hold-kind names the config\'s hold an agent can check but no check clears, and the one desk refuses', gcli([]).stdout,
  `agent\t${dryRun}\nperson\tcontent/legal/**: legal copy sign-off\nrefused\tdb/**: check the plan; desk runs: ./plan.sh\n`);
t('DS-503 AC1 hold-kind sorts the items it is given', gcli(['a/**: legal sign-off', 'b/**: read the bot comment']).stdout, 'person\ta/**: legal sign-off\nagent\tb/**: read the bot comment\n');
const update = readFileSync(new URL('../skills/desk-update/references/repo-drift.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
t('DS-503 AC2 desk-update proposes a hold check for each agent line hold-kind prints', /gate\.mjs hold-kind/.test(update) && /\*\*Each `agent` line gets a hold check proposed\*\*/.test(update), true);
// A held PR's hold that waits on a config change: only while desk ships a hold check the item could name.
const agentHold = { why: 'read the dry-run comment' };
t('DS-1157 a hold an agent can check is a config gap once desk ships a hold check', holdConfigGap(agentHold, holdReg), true);
t('DS-1157 while desk ships none, it is the person\'s step, never a config change nothing could make',
  `${holdConfigGap(agentHold, createRegistry([]))} ${holdConfigGap(agentHold)}`, 'false false');
t('DS-1157 a hold that names a check, whose check failed, or that is a person\'s, is never a config gap',
  [{ ...agentHold, handler: 'plan-read' }, { ...agentHold, failed: { sha: 'abc', step: 'x' } }, { why: 'legal sign-off' }, null].map((h) => holdConfigGap(h, holdReg)).join(), 'false,false,false,false');
rmSync(gtmp, { recursive: true, force: true });
// DS-1188 AC5: a §4 Merge extra checks check holds the merge until it completed with success on the head.
{
  const mac = 'macOS related suites';
  const run = (status, conclusion, id, startedAt) => ({ name: mac, workflowName: 'macOS PR', status, conclusion, startedAt,
    detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/${id}` });
  const ok = [cr(req[0], 'COMPLETED', 'SUCCESS'), cr(req[1], 'COMPLETED', 'SUCCESS')];
  const X = (nodes) => G([...ok, ...nodes], { extra: [mac] });
  t('DS-1188 AC5 an extra check that has not reported holds the merge', X([]).state, 'pending');
  t('DS-1188 AC5 and says which', X([]).reasons.join('; '), `merge extra check "${mac}" has not reported`);
  t('DS-1188 AC5 an extra check still running holds it', X([run('IN_PROGRESS', null, 5, '2026-11-29T10:00:00Z')]).state, 'pending');
  t('DS-1188 AC5 a failed extra check is red', X([run('COMPLETED', 'FAILURE', 5, '2026-11-29T10:00:00Z')]).state, 'fail');
  t('DS-1188 AC5 a cancelled extra check is red', X([run('COMPLETED', 'CANCELLED', 5, '2026-11-29T10:00:00Z')]).state, 'fail');
  t('DS-1188 AC5 an extra check skipped on a draft does not pass: the ready run is still to come', X([run('COMPLETED', 'SKIPPED', 5, '2026-11-29T10:00:00Z')]).state, 'pending');
  t('DS-1188 AC5 the ready run after the draft\'s skip passes', X([run('COMPLETED', 'SKIPPED', 5, '2026-11-29T10:00:00Z'), run('COMPLETED', 'SUCCESS', 6, '2026-11-29T10:05:00Z')]).state, 'pass');
  t('DS-1188 AC5 a ready run queued after the skip still holds it', X([run('COMPLETED', 'SKIPPED', 5, '2026-11-29T10:00:00Z'), run('QUEUED', null, 6, null)]).state, 'pending');
  t('DS-1188 AC5 a success passes', X([run('COMPLETED', 'SUCCESS', 6, '2026-11-29T10:05:00Z')]).state, 'pass');
  t('DS-1188 an empty row adds no wait', G(ok, { extra: [] }).state, 'pass');
  const waiver = flakyWaiver(normaliseRollup([...ok, run('COMPLETED', 'FAILURE', 5, '2026-11-29T10:00:00Z')]),
    { required: req, extra: [mac], flaky: [{ name: mac, paths: ['nothing/**'] }], files: ['src/x.ts'] });
  t('DS-1188 AC5 an extra check is never waived as a known flake', `${waiver?.applies} ${waiver?.reason}`, 'false required');
  // DS-1307: GitHub's auto-merge waits only for required checks, so no session arms it while the row
  // names a check, and the merge driver disarms one already armed; the session merges on gate.mjs pr.
  t('DS-1307 AC1 an extra check named: auto-merge is never armed, and the reason names the check', autoMergeHold({ required: req, extra: [mac] }),
    `§4 Merge extra checks names "${mac}", which GitHub's auto-merge does not wait for: the merge waits for that check to pass on the head`);
  // may-arm, the first step of a session's arming command, refuses on the config row alone.
  const armConf = (extraRow) => { const f = join(scratch('gate-1307-'), 'config.md');
    writeFileSync(f, `## 4. Tracker, tools and team\n\n| Field | Value |\n|---|---|\n| Required checks | \`${req[0]}\` |\n| Merge extra checks | ${extraRow} |\n`); return f; };
  const mayArm = (extraRow) => spawnSync(process.execPath, [new URL('../desk/bin/gate.mjs', import.meta.url).pathname, 'may-arm'], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: armConf(extraRow) } });
  const refused = mayArm(`\`${mac}\``);
  t('DS-1307 AC1 may-arm refuses to arm while the row names a check, naming it', `${refused.status} ${refused.stderr.includes(`names "${mac}"`)}`, '3 true');
  t('DS-1307 AC3 may-arm allows arming with the row none, as today', mayArm('`none`').status, 0);
  t('DS-1307 AC3 with no extra check, auto-merge is armed as today', autoMergeHold({ required: req, extra: [] }), null);
  t('DS-1307 AC3 an extra check that is also required adds no hold: auto-merge waits for it', autoMergeHold({ required: [mac], extra: [mac] }), null);
  t('DS-1307 AC2 a head as #2110 and #2151 merged at: tests green, the draft\'s macOS run skipped and the ready run queued, holds a session\'s merge and names the check',
    X([run('COMPLETED', 'SKIPPED', 47062444010, '2026-12-03T07:59:01Z'), run('QUEUED', null, 47077732844, '2026-12-03T09:36:40Z')]).reasons.join('; '),
    `merge extra check "${mac}" is queued`);
}
// An epic or promotion PR whose children are not all through is not ready (promotionReadiness), the one
// answer the merge driver's hold, its disarm of an armed auto-merge and may-arm read.
{
  const done = (key, o = {}) => ({ key, state: 'done', result: { pr: 1 }, merged_at: '2026-12-01T10:00:00Z', ...o });
  const feature = (tickets, p = {}) => ({ feature: true, base: 'feat/x', epic: 'SV-4164', promotion: { pr: 3326, ...p }, tickets });
  const epic = (tickets, p = {}) => ({ feature: false, base: 'feat/y', epic: 'SV-4928', promotion: { pr: 4064, ...p }, tickets });
  const R = (q) => { const r = promotionReadiness(q); return r && `${r.kind} ${r.ready} [${r.open.join(',')}] ${r.carried.length}`; };
  t('promotion PR: a child still building is not ready, and is named', R(feature({ 'SV-1': done('SV-1'), 'SV-2': { key: 'SV-2', state: 'building' } })), 'promotion false [SV-2] 0');
  t('promotion PR: a child done with its PR not yet merged into the base is not ready', R(feature({ 'SV-2': done('SV-2', { merged_at: null }) })), 'promotion false [SV-2] 0');
  t('promotion PR: every child merged into the base, or done with no PR, is ready', R(feature({ 'SV-1': done('SV-1'), 'SV-3': { key: 'SV-3', state: 'done', result: {} } })), 'promotion true [] 0');
  t('epic PR: a child not through is not ready', R(epic({ 'SV-1': done('SV-1'), 'SV-2': { key: 'SV-2', state: 'queued' } })), 'epic false [SV-2] 0');
  t('epic PR: a ticket held behind the epic key itself is no child it waits for', R(epic({ 'SV-1': done('SV-1'), 'SV-9': { key: 'SV-9', state: 'held', holds: ['SV-4928'] } })), 'epic true [] 0');
  t('epic PR: every child through is ready', R(epic({ 'SV-1': done('SV-1'), 'SV-2': done('SV-2') })), 'epic true [] 0');
  t('epic PR: children through but carrying §4 Merge holds into the base is not ready: a person merges it',
    R(epic({ 'SV-1': done('SV-1', { promotion_hold: 'infra/**: deploys' }) })), 'epic false [] 1');
  t('epic PR: a hold carried before the last epic PR merged does not hold the next', R(epic({ 'SV-1': done('SV-1', { promotion_hold: 'infra/**: deploys' }) }, { since: '2026-12-02T00:00:00Z' })), 'epic true [] 0');
  t('no promotion PR, or one merged, is none', `${promotionReadiness(feature({}, { pr: null }))} ${promotionReadiness(epic({}, { merged_at: '2026-12-02T00:00:00Z' }))}`, 'null null');
  t('the why names the open children and the base', unreadyWhy(promotionReadiness(feature({ 'SV-2': { key: 'SV-2', state: 'building' }, 'SV-5': { key: 'SV-5', state: 'queued' } }))),
    'child(ren) SV-2, SV-5 not yet merged into feat/x');
  t('the why names held children carried in', unreadyWhy(promotionReadiness(epic({ 'SV-1': done('SV-1', { promotion_hold: 'x' }) }))),
    'its children carried §4 Merge holds into feat/y, so a person merges it');

  // may-arm <n>: refuses (exit 3, the why on stderr) on a batch's promotion or epic PR not ready, read
  // from the batch's queue (DESK_QUEUE here); allows any other PR, and one whose children are all through.
  const dir = scratch('gate-may-arm-');
  const conf = join(dir, 'config.md');
  writeFileSync(conf, '## 4. Tracker, tools and team\n\n| Field | Value |\n|---|---|\n| Required checks | `test` |\n| Merge extra checks | `none` |\n');
  const qf = join(dir, 'queue.json');
  const mayArm = (q, ...args) => {
    writeFileSync(qf, JSON.stringify(q));
    return spawnSync(process.execPath, [new URL('../desk/bin/gate.mjs', import.meta.url).pathname, 'may-arm', ...args],
      { encoding: 'utf8', cwd: dir, env: { ...process.env, HOME: dir, DESK_CONFIG: conf, DESK_QUEUE: qf } });
  };
  const open = feature({ 'SV-1': done('SV-1'), 'SV-2': { key: 'SV-2', state: 'building' } });
  const no = mayArm(open, '3326');
  t('may-arm refuses to arm the promotion PR while a child is open, naming it', `${no.status} ${no.stderr.includes('#3326 is SV-4164\'s promotion PR, and child(ren) SV-2 not yet merged into feat/x')}`, '3 true');
  const noEpic = mayArm(epic({ 'SV-2': { key: 'SV-2', state: 'queued' } }), '4064');
  t('may-arm refuses to arm the epic PR while a child is open', `${noEpic.status} ${noEpic.stderr.includes('#4064 is SV-4928\'s epic PR, and child(ren) SV-2 not yet closed out')}`, '3 true');
  t('may-arm refuses to arm an epic PR its children carried holds into', mayArm(epic({ 'SV-1': done('SV-1', { promotion_hold: 'x' }) }), '4064').status, 3);
  t('may-arm allows arming the promotion PR once every child is through', mayArm(feature({ 'SV-1': done('SV-1') }), '3326').status, 0);
  t('may-arm allows arming a child\'s own PR of that batch', mayArm(open, '3327').status, 0);
  t('may-arm with no PR reads the config row alone, as before', mayArm(open).status, 0);
  t('may-arm refuses a PR that is no number', mayArm(open, 'abc').status, 1);
  // With no DESK_QUEUE, the repo's live batches are read (desk-env repoQueueFiles): a named batch's queue
  // under the desk home's repos/<slug>/batches/<name>/.
  const home = join(dir, 'desk-home');
  const named = join(home, 'repos', 'acme__widgets', 'batches', 'SV-4164');
  mkdirSync(named, { recursive: true });
  const { DESK_QUEUE: _q, DESK_BATCH: _b, DESK_AUTOPILOT_STATE: _s, ...bare } = process.env;
  const repoArm = (q, n) => {
    writeFileSync(join(named, 'queue.json'), JSON.stringify(q));
    return spawnSync(process.execPath, [new URL('../desk/bin/gate.mjs', import.meta.url).pathname, 'may-arm', n],
      { encoding: 'utf8', cwd: dir, env: { ...bare, HOME: dir, DESK_HOME: home, DESK_CONFIG: conf, DESK_REPO_OVERRIDE: 'acme/widgets' } });
  };
  const viaRepo = repoArm(open, '3326');
  t('may-arm with no DESK_QUEUE reads the repo\'s named batches, and refuses their unfinished promotion PR', `${viaRepo.status} ${viaRepo.stderr.includes('#3326 is SV-4164\'s promotion PR, and child(ren) SV-2')}`, '3 true');
  t('may-arm with no DESK_QUEUE allows it once that batch\'s children are through', repoArm(feature({ 'SV-1': done('SV-1') }), '3326').status, 0);
}
// DS-647: each pending check carries its run, so a check build's re-run waits only on its own run.
{
  const g = evaluateGate([
    { name: 'tests', status: 'completed', conclusion: 'success', runId: 1 },
    { name: 'Flows image', status: 'completed', conclusion: 'failure', runId: 21 },
    { name: 'Lint', status: 'in_progress', conclusion: null, runId: 31 },
    { name: 'e2e', status: 'queued', conclusion: null },
  ], { required: ['tests', 'Lint'], runs: [{ name: 'Deploy', status: 'in_progress', databaseId: 41 }] });
  t('DS-647 the gate lists each pending check with its run, null where none is named', JSON.stringify(g.running),
    '[{"name":"Lint","runId":31},{"name":"e2e","runId":null},{"name":"run Deploy","runId":41}]');
  t('DS-647 running matches pending one for one', g.running.map((r) => r.name).join(',') === g.pending.join(','), true);
}
// DS-662: the test lock's queue, counted machine-wide from a faked process list.
{
  const { lockWaiters, lockQueue } = await import('../desk/bin/suite-wait.mjs');
  const procs = [
    { pid: 11, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh' }, // a mkdir holder
    { pid: 12, ppid: 11, args: 'bash tests/run.sh' },
    { pid: 21, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck' }, // waits, polling
    { pid: 22, ppid: 21, args: 'sleep 2' },
    { pid: 31, ppid: 1, args: 'bash /other/repo/desk/bin/with-lock.sh test -- pnpm test' }, // another repo's, waiting
    { pid: 41, ppid: 1, args: 'flock /tmp/desk-test.lock bash tests/run.sh' }, // a flock holder: it has a child
    { pid: 42, ppid: 41, args: 'bash tests/run.sh' },
    { pid: 51, ppid: 1, args: 'flock /tmp/desk-test.lock pnpm test' }, // a flock waiter: no child yet
    { pid: 61, ppid: 1, args: 'claude -p Run ~/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh' }, // a prompt quoting it
    { pid: 71, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh browser -- node shot.mjs' }, // another lock
  ];
  const holders = new Set([11, 12]);
  t('DS-662 waiters: every unheld with-lock test|tsc wrapper and childless flock, whatever the worktree', lockWaiters({ procs, holders }), 3);
  t('DS-662 waiters: none when ps cannot be read', lockWaiters({ procs: null, holders }), null);
  // A light suite (§4 Suite weight) waits on the light lock, which holds no heavy run back: not counted.
  const light = [...procs, { pid: 81, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh light --cwd . -- bash tests/run.sh' },
    { pid: 91, ppid: 1, args: 'flock /tmp/desk-light.lock bash tests/run.sh' }];
  t('a run waiting on the light lock is no waiter on the test lock', lockWaiters({ procs: light, holders }), 3);
  // But a worker's suite on the light lock is still running or waiting: it is never taken for wedged.
  const { suiteWait } = await import('../desk/bin/suite-wait.mjs');
  const wt = '/w/T-1';
  const at = (procs, cwds) => suiteWait(wt, { procs, cwds, holders: new Set() });
  const runs = [{ pid: 100, ppid: 1, args: 'flock /tmp/desk-light.lock bash tests/run.sh' }, { pid: 101, ppid: 100, args: 'bash tests/run.sh' }];
  t('a light suite running in the worktree is its suite', at(runs, [{ pid: 100, cwd: wt }]), 'suite');
  t('one waiting for the light lock is waiting on its lock', at([{ pid: 110, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh light -- bash tests/run.sh' }], [{ pid: 110, cwd: wt }]), 'lock');
  t('DS-1695 an unread process-cwd list is said as unread, not as no wait', at(runs, null), 'cwds-unread');
  t('and a light holder its holder file names is its suite', suiteWait(wt, { procs: [{ pid: 120, ppid: 1, args: 'bash tests/run.sh' }], cwds: [{ pid: 120, cwd: wt }], holders: new Set([120]) }), 'suite');
  t('DS-662 AC1 a queue at slots x factor is deep, naming its depth', JSON.stringify(lockQueue({ waiting: 4, slots: 2, factor: 2, counts: new Map([['a', 4]]), self: 'a' })),
    JSON.stringify({ lock: 'test', deep: true, holds: true, room: 0, share: 4, own: 4, unread: false, waiting: 4, at: 4, slots: 2, factor: 2, active: 1, runsByRepo: [['a', 4]], holders: [], line:"test lock queue: 4 run(s) waiting on its 2 slot(s), at or over the hold at 2 x 2 = 4; runs by repo: a 4; this repo's share ceil(4 / 1) = 4, 4 its own" }));
  t('DS-662 AC3 a queue below it holds nothing', lockQueue({ waiting: 3, slots: 2, factor: 2, counts: new Map(), self: 'a' }).deep, false);
  const unread = lockQueue({ waiting: null, slots: 1, factor: 2 });
  t('DS-662 AC5 a queue not read holds nothing and says so', `${unread.deep} ${unread.unread} ${unread.line}`, 'false true test lock queue: not read (ps could not be read), so workers start as they would without it');
}
// Each repo gets a share of a deep queue on the test lock, so one busy repo cannot stall the rest.
{
  const { lockRunsByRepo, lockQueue } = await import('../desk/bin/suite-wait.mjs');
  const w = (pid) => ({ pid, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- pnpm test' });
  // Repo a: one holder in a worktree and 9 waiters; repo b: one waiter in a subdirectory; repo c: one
  // waiter in its main checkout; and one waiter in no configured repo.
  const procs = [w(11), ...[21, 22, 23, 24, 25, 26, 27, 28, 29].map(w), w(31), w(41), w(51)];
  const holders = new Set([11]);
  const cwds = [{ pid: 11, cwd: '/u/a-wt/A-1' }, ...[21, 22, 23, 24, 25, 26, 27, 28, 29].map((pid) => ({ pid, cwd: '/u/a-wt/A-2' })),
    { pid: 31, cwd: '/u/b-wt/B-1/src' }, { pid: 41, cwd: '/u/c' }, { pid: 51, cwd: '/tmp/x' }];
  const held = [{ pid: 11, cwd: '/u/a-wt/A-1', args: procs[0].args, seconds: 60 }];
  const repos = [{ name: 'a', dirs: ['/u/a', '/u/a-wt'] }, { name: 'b', dirs: ['/u/b', '/u/b-wt'] }, { name: 'c', dirs: ['/u/c', '/u/c-wt'] }];
  const counts = lockRunsByRepo(repos, { procs, holders, cwds, held });
  t('a repo\'s runs are those holding or waiting in its main checkout or worktrees; the rest are other\'s',
    JSON.stringify([...counts].sort()), JSON.stringify([['a', 10], ['b', 1], ['c', 1], ['other', 1]]));
  t('a checkout whose name starts another\'s is not inside it', lockRunsByRepo([{ name: 'a', dirs: ['/u/a'] }], { procs: [w(61)], holders: new Set(), cwds: [{ pid: 61, cwd: '/u/ab' }] }).get('a'), undefined);
  t('whose runs they are is unknown when working directories cannot be read', lockRunsByRepo(repos, { procs, holders, cwds: null, held }), null);
  // Three repos on the lock (a 10, b 1, c 1), so each one's share of a hold at 3 x 2 = 6 is 2.
  const three = new Map([['a', 10], ['b', 1], ['c', 1]]);
  const q = (self, c = three, waiting = 11) => lockQueue({ waiting, slots: 3, factor: 2, counts: c, self });
  const none = new Map([['a', 10], ['c', 1]]);
  t('DoD1 a repo with no run on a deep queue, three repos active, may start its share of 2',
    `${q('b', none).share} ${q('b', none).room} ${q('b', none).holds}`, '2 2 false');
  t('DoD2 the repo whose runs fill the queue is held', `${q('a').room} ${q('a').holds}`, '0 true');
  t('DoD3 a repo with one run under its share of 2 may start 1', `${q('b').room} ${q('b').holds}`, '1 false');
  t('DoD3 and one at its share is held', q('b', new Map([['a', 10], ['b', 2], ['c', 1]])).holds, true);
  t('DoD4 the line names each active repo\'s runs, most first, and the share', q('b').line,
    "test lock queue: 11 run(s) waiting on its 3 slot(s), at or over the hold at 3 x 2 = 6; runs by repo: a 10, b 1, c 1; this repo's share ceil(6 / 3) = 2, 1 its own");
  t('DoD5 below the hold, a pass may start the hold less those waiting', `${q('a', three, 4).room} ${q('a', three, 4).holds} ${q('a', three, 6).holds}`, '2 false true');
  t('a deep queue whose runs cannot be placed gives no room, and says so', `${q('b', null).room} ${q('b', null).line.includes('whose runs they are is unknown')}`, '0 true');
  t('below the hold, unplaced runs still give the hold less those waiting', q('b', null, 2).room, 4);
}
// The hold counts the workers waiting, not their queued runs. Three workers of repo a have ten
// runs waiting between them, one of which also holds a slot with an eleventh.
{
  const { lockWaiters, lockWaitingWorkers, lockRunsByRepo, lockQueue } = await import('../desk/bin/suite-wait.mjs');
  const w = (pid) => ({ pid, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- pnpm test' });
  const tree = { 1: [11, 21, 22, 23, 24], 2: [31, 32, 33], 3: [41, 42, 43] };
  const procs = Object.values(tree).flat().map(w);
  const cwds = Object.entries(tree).flatMap(([n, pids]) => pids.map((pid, i) => ({ pid, cwd: `/u/a-wt/A-${n}${i % 2 ? '/apps/api' : ''}` })));
  const holders = new Set([11]), held = [{ pid: 11, cwd: '/u/a-wt/A-1', args: procs[0].args, seconds: 60 }];
  const repos = [{ name: 'a', dirs: ['/u/a', '/u/a-wt'], worktrees: '/u/a-wt' }, { name: 'b', dirs: ['/u/b', '/u/b-wt'], worktrees: '/u/b-wt' }];
  const waiting = lockWaitingWorkers(repos, { procs, holders, cwds }), runs = lockWaiters({ procs, holders });
  const counts = lockRunsByRepo(repos, { procs, holders, cwds, held });
  t('DS-1618 AC4 ten runs waiting that belong to three workers are three waiting workers', `${runs} ${waiting}`, '10 3');
  t('DS-1618 AC4 a worker holding a slot with more runs waiting is one of its repo\'s', JSON.stringify([...counts]), JSON.stringify([['a', 3]]));
  const q = lockQueue({ waiting, runs, slots: 5, factor: 2, counts, self: 'a' });
  t('DS-1618 AC4 so a hold at 5 x 2 does not hold', `${q.holds} ${q.room} ${q.line}`,
    'false 7 test lock queue: 3 worker(s), with 10 run(s), waiting on its 5 slot(s), under the hold at 5 x 2 = 10; workers by repo: a 3');
  t('DS-1618 AC5 more waiting workers than the hold allows still holds, naming the queue', ((x) => `${x.holds} ${x.line}`)(lockQueue({ waiting, runs, slots: 1, factor: 2, counts, self: 'a' })),
    "true test lock queue: 3 worker(s), with 10 run(s), waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2; workers by repo: a 3; this repo's share ceil(2 / 1) = 2, 3 its own");
  const main = [{ pid: 51, cwd: '/u/a' }, { pid: 52, cwd: '/u/a' }];
  t('DS-1618 runs in a main checkout, which sessions share, each count', lockWaitingWorkers(repos, { procs: [w(51), w(52)], holders: new Set(), cwds: main }), 2);
  t('DS-1618 with no working directory read, every run counts', lockWaitingWorkers(repos, { procs, holders, cwds: null }), 10);
  t('DS-1618 and with ps unreadable, none can', lockWaitingWorkers(repos, { procs: null, holders, cwds }), null);
}
// A repo whose suites take the light lock is gated on the light lock's queue as well as the test lock's,
// each against its own current slots x factor; a heavy repo on the test lock's alone.
{
  const { lockWaiters, lockRunsByRepo, lockQueue, lockGate } = await import('../desk/bin/suite-wait.mjs');
  const heavyRun = (pid) => ({ pid, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- pnpm test' });
  const lightRun = (pid) => ({ pid, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh light --cwd . -- bash tests/run.sh' });
  const repos = [{ name: 'l', dirs: ['/u/l', '/u/l-wt'] }, { name: 'h', dirs: ['/u/h', '/u/h-wt'] }];
  // Repo l: two light runs waiting; repo h: one heavy run waiting, and one light run waiting.
  const procs = [lightRun(11), lightRun(12), heavyRun(21), lightRun(22)];
  const cwds = [{ pid: 11, cwd: '/u/l-wt/L-1' }, { pid: 12, cwd: '/u/l-wt/L-2' }, { pid: 21, cwd: '/u/h-wt/H-1' }, { pid: 22, cwd: '/u/h-wt/H-2' }];
  const none = new Set();
  const read = (locks, slots, self, ps = procs) => lockQueue({
    waiting: lockWaiters({ procs: ps, holders: none, locks }),
    counts: lockRunsByRepo(repos, { procs: ps, holders: none, cwds, locks }),
    slots, factor: 2, self, lock: locks,
  });
  t('light waiters are counted on the light lock, heavy ones on the test lock', `${lockWaiters({ procs, holders: none, locks: 'light' })} ${lockWaiters({ procs, holders: none })}`, '3 1');
  t('the light lock\'s runs are placed by repo', JSON.stringify([...lockRunsByRepo(repos, { procs, holders: none, cwds, locks: 'light' })].sort()), JSON.stringify([['h', 1], ['l', 2]]));
  const lOnly = procs.slice(0, 2);
  const ac1 = lockGate([read('test', 1, 'l', lOnly), read('light', 1, 'l', lOnly)]);
  t('AC1 a light repo with 2 light runs waiting on a light pool of 1 x 2 is held, naming the light lock queue',
    `${ac1.holds} ${ac1.room} ${ac1.line.startsWith('light lock queue: 2 run(s) waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2')}`, 'true 0 true');
  const one = [procs[0]];
  const ac2 = lockGate([read('test', 1, 'l', one), read('light', 1, 'l', one)]);
  t('AC2 with 1 light run waiting it may start 1, the hold of 2 less the 1 waiting', `${ac2.holds} ${ac2.room}`, 'false 1');
  const ac3 = lockGate([read('test', 1, 'h', [heavyRun(21), ...[31, 32, 33, 34].map(lightRun)]), null]);
  t('AC3 a heavy repo is not held by a deep light queue', `${ac3.holds} ${ac3.room} ${ac3.line.startsWith('test lock queue: 1 run(s)')}`, 'false 1 true');
  const ac4 = lockQueue({ waiting: 0, slots: 2, factor: 2, counts: new Map(), self: 'l', lock: 'light' });
  t('AC4 a light pool of 2 current slots holds at 2 x 2 = 4', `${ac4.at} ${ac4.line.includes('waiting on its 2 slot(s), under the hold at 2 x 2 = 4')}`, '4 true');
  const ac5 = lockGate([read('test', 1, 'l', one), lockQueue({ waiting: null, slots: 1, factor: 2, lock: 'light' })]);
  t('AC5 a light queue not read holds nothing on the light pool and says so; the test lock\'s room of 2 stands', `${ac5.holds} ${ac5.room} ${ac5.queues[1].line}`,
    'false 2 light lock queue: not read (ps could not be read), so workers start as they would without it');
  // Repo l's two runs waiting on each lock, so both queues are at their hold and l at its share of each.
  const both = lockGate([read('test', 1, 'l', [heavyRun(11), heavyRun(12)]), read('light', 1, 'l', lOnly)]);
  t('both pools holding name both queues', `${both.holds} ${both.line.startsWith('test lock queue: 2')} ${both.line.includes('; and light lock queue: 2')}`, 'true true true');
  t('no queue read is no gate', lockGate([null]), null);
}
// DS-984: with job tokens on, a light run holds tokens rather than a light slot, and a run waiting for a
// token is a light waiter: each run once, however many of its suites hold or wait.
{
  const { lockWaiters, lockRunsByRepo, lockHolderRuns, lockHolders, lockQueue } = await import('../desk/bin/suite-wait.mjs');
  const run = (pid, ppid = 1) => ({ pid, ppid, args: 'bash /u/l-wt/L-1/tests/run.sh' });
  const take = (pid, ppid) => ({ pid, ppid, args: `node /u/l-wt/L-2/desk/bin/job-token.mjs take --pid ${ppid} --worktree /u/l-wt/L-2 -- test_${pid}.sh` });
  const wrap = { pid: 320, ppid: 1, args: 'bash /h/.claude/desk/bin/with-lock.sh light --cwd . -- node x.mjs' };
  const procs = [
    run(300), run(301, 300), run(302, 300), run(303, 300), run(304, 300), // a full run, its four suites each holding a token
    { ...run(310), args: 'bash /u/l-wt/L-2/tests/run.sh' }, { ...run(311, 310), args: 'bash /u/l-wt/L-2/tests/run.sh' }, { ...run(312, 310), args: 'bash /u/l-wt/L-2/tests/run.sh' },
    take(313, 311), take(314, 312), // a second run, two suites waiting for a token
    wrap, { ...wrap, pid: 321, ppid: 320 }, { ...take(322, 321), args: 'node /h/.claude/desk/bin/job-token.mjs take --pid 320 --worktree /u/h -- x.mjs' }, // one command waiting for its token
  ];
  const holders = new Set([301, 302, 303, 304]);
  const cwds = [300, 301, 302, 303, 304].map((pid) => ({ pid, cwd: '/u/l-wt/L-1' })).concat([310, 311, 312, 313, 314].map((pid) => ({ pid, cwd: '/u/l-wt/L-2' })), [320, 321, 322].map((pid) => ({ pid, cwd: '/u/h' })));
  const now = Date.parse('2026-11-24T12:00:00Z');
  const stamps = new Map([301, 302, 303, 304].map((p, i) => [p, now - (60 + i) * 1000]));
  const ages = new Map(procs.map((p) => [p.pid, 600]));
  const held = lockHolderRuns({ procs, holders, cwds, ages, stamps, now, locks: 'light' });
  t('DS-984 AC5 runs waiting for job tokens are light waiters, each run once', `${lockWaiters({ procs, holders, locks: 'light' })} ${lockWaiters({ procs, holders })}`, '2 0');
  t('DS-984 AC5 a run whose suites hold job tokens is one light holder, held as long as its oldest token', JSON.stringify(held.map((r) => [r.pid, r.cwd, r.seconds])), JSON.stringify([[300, '/u/l-wt/L-1', 63]]));
  const counts = lockRunsByRepo([{ name: 'l', dirs: ['/u/l', '/u/l-wt'] }], { procs, holders, cwds, held, locks: 'light' });
  t('DS-984 AC5 and each is placed by repo', JSON.stringify([...counts].sort()), JSON.stringify([['l', 2], ['other', 1]]));
  // A run with one suite holding a token and another waiting for one both holds and waits: one run.
  const mixed = [run(330), run(331, 330), run(332, 330), take(333, 332)];
  const mixedHolders = new Set([331]);
  const mixedCwds = [330, 331, 332, 333].map((pid) => ({ pid, cwd: '/u/l-wt/L-3' }));
  const mixedHeld = lockHolderRuns({ procs: mixed, holders: mixedHolders, cwds: mixedCwds, ages: new Map(mixed.map((p) => [p.pid, 600])), stamps: new Map([[331, now - 5000]]), now, locks: 'light' });
  t('DS-984 AC5 a run both holding and waiting for job tokens is one of its repo\'s runs, not two',
    `${mixedHeld.map((r) => r.pid)} ${lockWaiters({ procs: mixed, holders: mixedHolders, locks: 'light' })} ${JSON.stringify([...lockRunsByRepo([{ name: 'l', dirs: ['/u/l-wt'] }], { procs: mixed, holders: mixedHolders, cwds: mixedCwds, held: mixedHeld, locks: 'light' })])}`,
    `330 1 ${JSON.stringify([['l', 1]])}`);
  const q = lockQueue({ waiting: lockWaiters({ procs, holders, locks: 'light' }), slots: 1, factor: 2, counts, self: 'l', lock: 'light' });
  t('DS-984 AC5 so the light gate, at 1 x 2, holds repo l at its share', `${q.deep} ${q.holds} ${q.line.startsWith('light lock queue: 2 run(s) waiting')}`, 'true true true');
  // The job pool's leases name the light lock's holders, and no heavy one.
  const tmp = scratch('gate-jobs-');
  const was = process.env.DESK_LEASE_DIR;
  process.env.DESK_LEASE_DIR = tmp;
  try {
    const lease = (pid) => ({ id: `L-${pid}`, kind: 'slot', key: 'job', pool: 'slot:job', units: 1, owner: { pid, start: 'x' }, label: `job test_${pid}.sh in ~/w`,
      ttl: 600, acquired: new Date(now).toISOString(), expires: new Date(now + 600_000).toISOString() });
    writeFileSync(join(tmp, 'leases.json'), JSON.stringify({ leases: [301, 302].map(lease) }));
    t('DS-984 AC5 a job token lease holds the light lock, and not the test lock', JSON.stringify([[...lockHolders(tmp, { locks: 'light' })], [...lockHolders(tmp)], [...lockHolders(tmp, { locks: 'both' })]]),
      JSON.stringify([[301, 302], [], [301, 302]]));
  } finally {
    if (was === undefined) delete process.env.DESK_LEASE_DIR; else process.env.DESK_LEASE_DIR = was;
    rmSync(tmp, { recursive: true, force: true });
  }
}
// Who holds the test lock is named, whatever the repo, so a batch held behind it shows what it waits on.
{
  const { lockHolderRuns, holdersText, lockQueue, etimeSeconds } = await import('../desk/bin/suite-wait.mjs');
  const procs = [
    { pid: 11, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh' }, // a mkdir holder and its command
    { pid: 12, ppid: 11, args: 'bash tests/run.sh' },
    { pid: 41, ppid: 1, args: 'flock /tmp/desk-test.lock pnpm test' }, // a flock holder, queued 20 min before its command started
    { pid: 42, ppid: 41, args: 'pnpm test' },
    { pid: 51, ppid: 1, args: 'flock /tmp/desk-test.lock pnpm test' }, // a waiter
    { pid: 61, ppid: 1, args: 'vim notes.md' }, // a reused pid a stale flock holder file still names
  ];
  const now = Date.parse('2026-11-20T12:00:00Z');
  const ages = new Map([[11, 2530], [12, 2529], [41, 3900], [42, 2700], [51, 30], [61, 60]]);
  const stamps = new Map([[11, now - 2529000], [12, now - 2529000], [61, now - 600000]]);
  const cwds = [{ pid: 11, cwd: '/home/u/code/repo-a' }, { pid: 41, cwd: '/home/u/code/wt/B-1' }, { pid: 61, cwd: '/home/u' }];
  const runs = lockHolderRuns({ procs, holders: new Set([11, 12, 61]), cwds, ages, stamps, now });
  t('a holder is named once, not with its command beside it; a waiter and a reused pid not at all', runs.map((r) => r.pid).join(','), '11,41');
  t('its age is from its holder file, or a flock\'s command, both made once the lock is taken, not its wait', runs.map((r) => r.seconds).join(','), '2529,2700');
  // A holder that exec'd into its command (a slotted flock): its file, not its youngest subprocess.
  const execd = [{ pid: 70, ppid: 1, args: 'bash tests/run.sh' }, { pid: 71, ppid: 70, args: 'bash tests/test_x.sh' }];
  t('an exec\'d holder with subprocesses is aged from its holder file', lockHolderRuns({ procs: execd, holders: new Set([70]), cwds: [], ages: new Map([[70, 2520], [71, 5]]), stamps: new Map([[70, now - 2400000]]), now })[0]?.seconds, 2400);
  const home = process.env.HOME;
  process.env.HOME = '/home/u';
  try {
    t('each with where it runs and how long its run has gone', holdersText(runs),
      '~/code/repo-a: /bin/bash /h/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh, held 42m; ~/code/wt/B-1: flock /tmp/desk-test.lock pnpm test, held 45m');
  } finally { process.env.HOME = home; }
  t('one whose directory and age cannot be read is named by its pid', holdersText(lockHolderRuns({ procs, holders: new Set(), cwds: null, ages: null, now }).slice(0, 1)), 'pid 41: flock /tmp/desk-test.lock pnpm test, held for an unknown time');
  t('a file-named pid whose age cannot be read names nobody', lockHolderRuns({ procs, holders: new Set([11, 12]), cwds, ages: null, stamps, now }).map((r) => r.pid).join(','), '41');
  t('no holders when ps cannot be read', lockHolderRuns({ procs: null, holders: new Set(), cwds, ages, stamps, now }).length, 0);
  t('the queue line names them', lockQueue({ waiting: 2, slots: 1, factor: 2, held: runs.slice(1), counts: new Map([['b', 3]]), self: 'b' }).line, `test lock queue: 2 run(s) waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2; runs by repo: b 3; this repo's share ceil(2 / 1) = 2, 3 its own; held by ${holdersText(runs.slice(1))}`);
  t('and with none held, says nothing of holders', lockQueue({ waiting: 0, slots: 1, factor: 2, counts: new Map(), self: 'b' }).line.includes('held by'), false);
  t('ps elapsed times read in seconds', [etimeSeconds('05:07'), etimeSeconds('01:00:00'), etimeSeconds('2-00:00:01'), etimeSeconds('x')].join(','), '307,3600,172801,');
  // DS-924: the light lock's holders apart from the test lock's, for a run waiting on the light lock.
  const light = [...procs, { pid: 80, ppid: 1, args: 'flock /tmp/desk-light.lock bash tests/related.sh' }, { pid: 81, ppid: 80, args: 'bash tests/related.sh' }];
  t('DS-924 a run waiting on the light lock is told its holders and not the test lock\'s',
    [lockHolderRuns({ procs: light, holders: new Set(), cwds, ages, now, locks: 'light' }).map((r) => r.pid).join(','),
      lockHolderRuns({ procs: light, holders: new Set(), cwds, ages, now }).map((r) => r.pid).join(',')].join(' '), '80 41');
  // DS-924: whether a run is already inside a slot, so tests/related.sh takes no second one.
  const { inSlot } = await import('../desk/bin/suite-wait.mjs');
  const slot = (pid, list = light) => inSlot(pid, { procs: list, holders: new Set([11, 12, 61]), ages, stamps, now });
  t('DS-924 a run a current holder file names is in its slot', slot(12), true);
  t('DS-924 a run a stale holder file names by a reused pid is not', slot(61), false);
  t('DS-924 a run a test or light flock(1) runs as its child is in its slot, though no file names it', [slot(42), slot(81)].join(','), 'true,true');
  t('DS-924 a waiting flock, a run beside the holders and an unlisted pid are not', [slot(51), slot(70, [...light, ...execd]), slot(99), inSlot(12, { procs: null, holders: new Set([12]) })].join(','), 'false,false,false,false');
  // DS-1173: the wrapper execs into locked-run.mjs, which the holder file names, and runs the command as
  // its child; a child of a holder that is not locked-run.mjs, or of a stale one, is not in a slot.
  const run = [{ pid: 90, ppid: 1, args: 'node /h/.claude/desk/bin/locked-run.mjs run test -- bash tests/related.sh' }, { pid: 91, ppid: 90, args: 'bash tests/related.sh' },
    { pid: 92, ppid: 1, args: 'bash tests/run.sh' }, { pid: 93, ppid: 92, args: 'bash tests/related.sh' }];
  const runSlot = (pid, stamp) => inSlot(pid, { procs: run, holders: new Set([90, 92]), ages: new Map([[90, 60], [92, 60]]), stamps: new Map([[90, stamp], [92, now - 30000]]), now });
  t('DS-1173 a command a current holder\'s locked-run.mjs runs is in its slot; a plain holder\'s child or a stale locked-run.mjs\'s is not',
    [runSlot(91, now - 30000), runSlot(93, now - 30000), runSlot(91, now - 600000)].join(','), 'true,false,false');
}
// DS-909 AC12: with the slot kind on, a suite holds a slot lease and leaves no holder file, and the pass
// reads the worktree as it did from the holder file with the kind off.
{
  const { lockHolders, lockHolderStamps, lockHolderRuns, suiteWait } = await import('../desk/bin/suite-wait.mjs');
  const tmp = scratch('gate-leases-');
  const was = process.env.DESK_LEASE_DIR;
  process.env.DESK_LEASE_DIR = join(tmp, 'leases');
  try {
    const off = join(tmp, 'off'), on = join(tmp, 'on');
    for (const d of [off, on, process.env.DESK_LEASE_DIR]) mkdirSync(d, { recursive: true });
    writeFileSync(join(off, 'desk-test.lock.pid'), '200\n');
    const wt = '/w/T-2', now = Date.now();
    const procs = [{ pid: 200, ppid: 1, args: 'bash tests/run.sh' }, // a suite: the command with-lock.sh exec'd into
      { pid: 210, ppid: 1, args: '/bin/bash /h/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck' }, // waits for a slot
      { pid: 211, ppid: 210, args: 'node /h/.claude/desk/bin/slot-lease.mjs take tsc --pid 210 -- pnpm typecheck' }];
    const read = (dir, list) => [String(suiteWait(wt,{ procs: list, cwds: list.map((p) => ({ pid: p.pid, cwd: wt })), holders: lockHolders(dir, { locks: 'both' }) })),
      lockHolderRuns({ procs: list, holders: lockHolders(dir), cwds: [], ages: new Map([[200, 60]]), stamps: lockHolderStamps(dir), now }).map((r) => r.pid).join(',')].join(' ');
    const lease = (key, pool, pid) => ({ id: `L-${pid}`, kind: 'slot', key, pool, units: 1, owner: { pid, start: 'x' }, label: `${key} ${wt}: bash tests/run.sh`,
      ttl: 600, acquired: new Date(now - 30_000).toISOString(), expires: new Date(now + 570_000).toISOString() });
    const kindOff = read(off, procs.slice(0, 1));
    writeFileSync(join(process.env.DESK_LEASE_DIR, 'leases.json'), JSON.stringify({ leases: [lease('test', 'slot:heavy', 200)] }));
    t('DS-909 AC12 a suite holding a slot lease reads as running its suite, as its holder file did', read(on, procs.slice(0, 1)), kindOff);
    t('DS-909 AC12 and it is that suite', kindOff, 'suite 200');
    t('DS-909 AC12 a wrapper waiting on the lease reads as waiting on the lock', suiteWait(wt, { procs: procs.slice(1), cwds: [{ pid: 210, cwd: wt }], holders: lockHolders(on, { locks: 'both' }) }), 'lock');
    writeFileSync(join(process.env.DESK_LEASE_DIR, 'leases.json'), JSON.stringify({ leases: [lease('browser', 'slot:browser', 200)] }));
    t('DS-909 AC12 a browser slot lease holds no test lock', read(on, procs.slice(0, 1)), 'null ');
    writeFileSync(join(process.env.DESK_LEASE_DIR, 'leases.json'), JSON.stringify({ leases: [lease('light', 'slot:light', 200)] }));
    t('DS-909 AC12 a light slot lease is its suite, though not a test lock holder', read(on, procs.slice(0, 1)), 'suite ');
    writeFileSync(join(process.env.DESK_LEASE_DIR, 'leases.json'), '{not json');
    t('DS-909 AC12 an unreadable store leaves the holder files read as before', read(off, procs.slice(0, 1)), kindOff);
  } finally {
    if (was === undefined) delete process.env.DESK_LEASE_DIR; else process.env.DESK_LEASE_DIR = was;
    rmSync(tmp, { recursive: true, force: true });
  }
}
// ---- #831: a §4 Known flaky checks item naming one test inside a check
{
  const row = parseFlaky(['`Integration: tests/orders.test.ts > retries a timed-out order`'.slice(1, -1), 'e2e: e2e/**', 'Unit: > no file', 'Unit: a b > two words']);
  t('#831 the per-test form parses to its check, its file as its path and its test', JSON.stringify(row.flaky[0]), JSON.stringify({ name: 'Integration', paths: ['tests/orders.test.ts'], test: { file: 'tests/orders.test.ts', title: 'retries a timed-out order' } }));
  t('#831 the whole-check form beside it is unchanged', JSON.stringify(row.flaky[1]), JSON.stringify({ name: 'e2e', paths: ['e2e/**'] }));
  t('#831 a per-test item with no file, or a file with a space, is an error', row.errors.join(' '), '`Unit: > no file` `Unit: a b > two words`');
  const whole = parseFlaky(['Run e2e tests: e2e/** playwright.config.ts', 'Lint:']);
  t('DS-869 AC1 a whole-check item reads as its check and both globs', JSON.stringify(whole.flaky), JSON.stringify([{ name: 'Run e2e tests', paths: ['e2e/**', 'playwright.config.ts'] }]));
  t('DS-869 AC2 an item with no glob is an error and waives nothing', `${whole.errors.join(' ')} ${whole.flaky.some((f) => f.name === 'Lint')}`, '`Lint:` false');
  const checks = normaliseRollup([cr('test', 'COMPLETED', 'SUCCESS', 1), cr('Integration', 'COMPLETED', 'FAILURE', 9)]);
  const listed = { path: 'tests/orders.test.ts', title: 'tests/orders.test.ts > retries a timed-out order', message: 'AssertionError: expected 200 to be 504' };
  const other = { path: 'tests/orders.test.ts', title: 'tests/orders.test.ts > totals an order', message: 'AssertionError: expected 3 to be 4' };
  const W = (notes, files = ['src/x.ts'], flaky = row.flaky.slice(0, 1)) => flakyWaiver(checks, { required: ['test'], flaky, files, notes: () => notes });
  t('#831 only the listed test failing: waived', W([listed])?.applies, true);
  t('DS-820 AC1 a waiver names the listed test it waives', JSON.stringify(W([listed])?.tests), JSON.stringify([{ check: 'Integration', file: 'tests/orders.test.ts', title: 'retries a timed-out order' }]));
  t('#831 the test as the whole title, its file as ./path, counts too', W([{ ...listed, path: './tests/orders.test.ts', title: 'retries a timed-out order' }])?.applies, true);
  t('#831 so does one after a describe path in another reporter\'s separator', W([{ ...listed, title: 'orders › retries a timed-out order' }])?.applies, true);
  t('#831 a sibling test whose name starts with the listed one is not it', W([listed, { ...listed, title: 'tests/orders.test.ts > retries a timed-out order twice' }])?.reason, 'tests');
  t('#831 nor is a test nested under it', W([{ ...listed, title: 'tests/orders.test.ts > retries a timed-out order > after a refund' }])?.reason, 'tests');
  t('#831 a message quoting the listed name names nothing', W([{ path: 'tests/orders.test.ts', title: 'tests/orders.test.ts > totals an order', message: 'expected retries a timed-out order to be called' }])?.reason, 'tests');
  t('#831 an annotation with no title names no test', W([{ path: 'tests/orders.test.ts', title: null, message: 'FAIL retries a timed-out order' }])?.reason, 'tests');
  const beside = W([listed, other]);
  t('#831 a listed test beside a failure in another test: not waived, naming it', `${beside?.applies} ${beside?.reason} ${beside?.lines}`, 'false tests tests/orders.test.ts > totals an order: AssertionError: expected 3 to be 4');
  t('#831 a longer test name holding the listed one does not count', W([{ ...listed, title: 'tests/orders.test.ts > retries a timed-out orders' }])?.reason, 'tests');
  t('#831 the listed title in another file does not count', W([{ ...listed, path: 'tests/carts.test.ts' }])?.reason, 'tests');
  const touched = W([listed], ['src/x.ts', 'tests/orders.test.ts']);
  t('#831 a PR changing the listed test\'s file: not waived', `${touched?.applies} ${touched?.reason}`, 'false paths');
  t('#831 a check with no failure annotation is never waived', W([])?.reason, 'tests');
  t('#831 annotations that could not be read: not waived', W(undefined)?.reason, 'annotations');
  t('#831 as many as GitHub keeps for a step, which may have dropped another test\'s: not waived', W(Array(10).fill(listed))?.reason, 'annotations');
  t('#831 one fewer is read as the whole list', W(Array(9).fill(listed))?.applies, true);
  t('#831 a whole-check item for the same check waives it without its annotations', W(undefined, ['src/x.ts'], [...row.flaky.slice(0, 1), { name: 'Integration', paths: ['src/integration/**'] }])?.applies, true);
  t('#831 failureNotes keeps path and title beside the line, exit-code lines aside', JSON.stringify(failureNotes([{ annotation_level: 'failure', path: 'a.ts', title: 'a > b', message: 'boom\nstack' }, { annotation_level: 'failure', message: 'Process completed with exit code 1.' }, { annotation_level: 'warning', message: 'w' }])),
    JSON.stringify([{ path: 'a.ts', title: 'a > b', message: 'boom' }]));
  const kept = checks.map((c) => (c.name === 'Integration' ? { ...c, error_notes: [listed] } : c));
  const f = { name: 'Integration', runId: '9' };
  t('#831 notesIn reads the error_notes the pass kept', JSON.stringify(notesIn(kept)(f)), JSON.stringify([listed]));
  t('#831 notesIn is undefined where a run kept none', notesIn(checks)(f), undefined);
}
{
  // DS-989 AC3 AC4: a PR's file list is read once per head SHA, and again for a new head or once it is
  // older than the cache's 30 minutes; a read that fails is not kept.
  const { prFilesAt } = await import('../desk/bin/gate.mjs');
  const { openCache, CACHE_MS } = await import('../desk/bin/read-cache.mjs');
  const path = join(scratch('gate-files-'), 'pr-files.json');
  let reads = 0, fail = false;
  const read = () => { reads++; if (fail) throw new Error('HTTP 502'); return ['a.ts', `b${reads}.ts`]; };
  const at = (now, head = 'h1') => prFilesAt({ cache: openCache(path, { now }), repo: 'Acme/Widgets', n: '7', head, read });
  const t0 = Date.parse('2026-11-22T10:00:00Z');
  const first = JSON.stringify(at(t0));
  t('DS-989 AC3 a PR\'s file list at an unchanged head is read once across loops', JSON.stringify([at(t0 + 60_000), at(t0 + CACHE_MS), reads]), JSON.stringify([JSON.parse(first), JSON.parse(first), 1]));
  t('DS-989 AC4 a new head reads afresh', JSON.stringify([at(t0 + 60_000, 'h2'), reads]), JSON.stringify([['a.ts', 'b2.ts'], 2]));
  t('DS-989 AC4 a list older than 30 minutes reads afresh', JSON.stringify([at(t0 + CACHE_MS + 1), reads]), JSON.stringify([['a.ts', 'b3.ts'], 3]));
  fail = true;
  let threw = false;
  try { at(t0 + 60_000, 'h3'); } catch { threw = true; }
  fail = false;
  t('DS-989 a failed read throws and keeps nothing, so the next loop reads again', JSON.stringify([threw, at(t0 + 60_000, 'h3').length, reads]), JSON.stringify([true, 2, 5]));
  t('DS-989 with no cache file every call reads', JSON.stringify([prFilesAt({ cache: openCache(null), repo: 'a/b', n: '7', head: 'h1', read }).length, prFilesAt({ cache: openCache(null), repo: 'a/b', n: '7', head: 'h1', read }).length, reads]), JSON.stringify([2, 2, 7]));
}
{
  // DS-1097: an unreadable PR file list is read again after each wait, then from git, and throws (no hold)
  // only when neither reads.
  const { readPrChanges, nameStatusChanges, changedFiles, FILES_RETRY_MS } = await import('../desk/bin/gate.mjs');
  const readPrFiles = (o) => changedFiles(readPrChanges(o));
  const { execFileSync } = await import('node:child_process');
  const dir = scratch('gate-git-');
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q', '-b', 'main']);
  g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'root']);
  writeFileSync(join(dir, 'old.txt'), 'a\nb\nc\nd\ne\n'); writeFileSync(join(dir, 'keep.txt'), 'k\n');
  g(['add', '.']); g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base']);
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  g(['checkout', '-q', '-b', 'pr']);
  g(['mv', 'old.txt', 'new.txt']); writeFileSync(join(dir, 'keep.txt'), 'k2\n');
  g(['add', '.']); g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'pr']);
  const head = g(['rev-parse', 'HEAD']).trim();
  g(['checkout', '-q', 'main']);
  writeFileSync(join(dir, 'main-only.txt'), 'm\n'); g(['add', '.']); g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'main moves']);
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const ghFailing = (times) => { const calls = { gh: 0 }; return { calls, run: () => { if (++calls.gh <= times) throw new Error('HTTP 502'); return '["modified","from-gh.ts",""]\n'; } }; };
  // The scratch repo has no remote: its fetch answers as a reached origin would, with origin/main set above.
  const fetched = (args) => (args[0] === 'fetch' ? '' : g(args));
  const read = (gh, git = fetched) => { const waits = []; const files = (() => { try { return readPrFiles({ repo: 'a/b', n: '7', base: 'main', head, run: gh.run, git, sleep: (ms) => waits.push(ms) }); } catch { return null; } })(); return { files, waits, calls: gh.calls.gh }; };
  t('DS-1097 the retries wait 2 then 8 seconds: three gh reads in all', JSON.stringify(FILES_RETRY_MS), '[2000,8000]');
  t('DS-1097 AC1 gh failing once then answering: the retry\'s list is used, after one 2s wait', JSON.stringify(read(ghFailing(1))), JSON.stringify({ files: ['from-gh.ts'], waits: [2000], calls: 2 }));
  t('DS-1097 AC2 gh failing three times: the files come from git\'s diff since the merge base, both sides of the rename, nothing main changed',
    JSON.stringify(read(ghFailing(3))), JSON.stringify({ files: ['keep.txt', 'new.txt', 'old.txt'], waits: [2000, 8000], calls: 3 }));
  t('DS-1097 AC3 gh and git both failing: readPrChanges throws, so prHolds gives no files and no hold',
    JSON.stringify(read(ghFailing(3), () => { throw new Error('not a git repository'); })), JSON.stringify({ files: null, waits: [2000, 8000], calls: 3 }));
  t('DS-1097 a head git does not have is not read as no files', read(ghFailing(3), (args) => (args[0] === 'fetch' ? '' : g(args.map((a) => (a === head ? 'f'.repeat(40) : a))))).files, null);
  t('DS-1097 a fetch that fails is git failing: no diff against a base that may be stale', read(ghFailing(3), g).files, null);
  t('DS-1097 git\'s name-status as files keeps both sides of a rename or copy, NUL-separated paths whole',
    JSON.stringify(changedFiles(nameStatusChanges('M\0a b.ts\0R087\0old/x.ts\0new/x.ts\0C100\0src.ts\0copy.ts\0D\0gone.ts\0'))), JSON.stringify(['a b.ts', 'new/x.ts', 'old/x.ts', 'copy.ts', 'src.ts', 'gone.ts']));
}
// ---- DS-1293: a diff adding or changing a file under §2 Design canvases directory is refused ---------
{
  const { designFiles, jsonChanges, nameStatusChanges, readPrChanges, localChanges, designRefusal, PR_CHANGES_JQ } = await import('../desk/bin/gate.mjs');
  const { designDirOf } = await import('../desk/bin/config-schema.mjs');
  t('DS-1293 the design dir: unset is docs/design, a trailing slash and ./ are dropped, none is null',
    JSON.stringify([designDirOf(null), designDirOf(['docs/design/']), designDirOf('./design//'), designDirOf(['none']), designDirOf('TODO'), designDirOf('docs/./design'), designDirOf('none/design')]),
    JSON.stringify(['docs/design', 'docs/design', 'design', null, 'docs/design', 'docs/design', 'none/design']));
  t('DS-1293 the DESK_DESIGN_DIR override wins over the row, as desk-design saves there', JSON.stringify([designDirOf('docs/design/', 'art/boards/'), designDirOf('none', 'art')]), JSON.stringify(['art/boards', 'art']));
  for (const bad of ['/abs/design', '../design', 'a/../../b', '.']) {
    let threw = false; try { designDirOf(bad); } catch { threw = true; }
    t(`DS-1293 a design dir outside the repo is refused: ${bad}`, threw, true);
  }
  const ch = (status, path, from = null) => ({ status, path, from });
  const dir = 'docs/design';
  t('DS-1293 AC2 an added and a changed file under the dir are refused, each named, sorted, nothing outside it',
    JSON.stringify(designFiles([ch('modified', 'src/a.ts'), ch('modified', 'docs/design/T-1/source.json'), ch('added', 'docs/design/T-2/board.html')], dir)),
    JSON.stringify(['docs/design/T-1/source.json', 'docs/design/T-2/board.html']));
  t('DS-1293 AC2 a file renamed or copied into the dir is refused', JSON.stringify(designFiles([ch('renamed', 'docs/design/x.html', 'notes/x.html'), ch('copied', 'docs/design/y.html', 'y.html')], dir)),
    JSON.stringify(['docs/design/x.html', 'docs/design/y.html']));
  t('DS-1293 AC4 a delete-only diff passes, a rename out of the dir with it',
    designFiles([ch('removed', 'docs/design/T-1/board.html'), ch('renamed', 'archive/board.html', 'docs/design/T-2/board.html')], dir).length, 0);
  t('DS-1293 a sibling path that only starts with the dir name is not under it', designFiles([ch('added', 'docs/designs.md'), ch('added', 'docs/design-notes/a.md')], dir).length, 0);
  t('DS-1293 with the dir none, nothing is refused', designFiles([ch('added', 'docs/design/a.html')], null).length, 0);
  t('DS-1293 jsonChanges reads gh\'s status, file and previous file, a name with a backslash or tab whole',
    JSON.stringify(jsonChanges('["added","docs/design/a b.html",""]\n["renamed","new.ts","old.ts"]\n["modified","infra/a\\\\b\\tc.tf",""]\n')),
    JSON.stringify([ch('added', 'docs/design/a b.html'), ch('renamed', 'new.ts', 'old.ts'), ch('modified', 'infra/a\\b\tc.tf')]));
  t('DS-1293 nameStatusChanges reads git\'s letters, a rename or copy as its new path from its old',
    JSON.stringify(nameStatusChanges('A\0docs/design/a.html\0M\0b.ts\0D\0docs/design/c.html\0R087\0old.ts\0new.ts\0C100\0s.ts\0copy.ts\0')),
    JSON.stringify([ch('added', 'docs/design/a.html'), ch('modified', 'b.ts'), ch('removed', 'docs/design/c.html'), ch('renamed', 'new.ts', 'old.ts'), ch('copied', 'copy.ts', 's.ts')]));
  t('DS-1293 the refusal names each file and the dir', designRefusal(['docs/design/a.html', 'docs/design/b.html'], dir),
    'adds or changes 2 file(s) under docs/design/, where design canvases are not committed (they live on refs/desk/designs): docs/design/a.html, docs/design/b.html');
  const { designCheck, readTrackedDesignFolders } = await import('../desk/bin/gate.mjs');
  const legacyDiff = [ch('modified', 'docs/design/T-1/board.html'), ch('added', 'docs/design/T-1/notes.md'), ch('added', 'docs/design/T-2/board.html'),
    ch('added', 'docs/design/T-3/board.html'), ch('removed', 'docs/design/T-4/board.html')];
  const checked = designCheck(legacyDiff, dir, { tracked: new Set(['docs/design/T-1', 'docs/design/T-4']), published: new Set(['T-3']) });
  t('DS-1293 AC5 files in a folder the default branch tracks are legacy, named by folder, and not refused',
    JSON.stringify([checked.files, checked.legacy]), JSON.stringify([['docs/design/T-2/board.html', 'docs/design/T-3/board.html'], ['docs/design/T-1']]));
  t('DS-1293 AC2 each refused folder gets its fix: publish then git rm for one committed on the branch, git rm -r --cached for a published one unpacked',
    JSON.stringify(checked.fixes.map((f) => [f.folder, f.kind, f.fix])),
    JSON.stringify([['docs/design/T-2', 'committed', 'desk-design publish docs/design/T-2, then git rm -r --cached docs/design/T-2'], ['docs/design/T-3', 'unpacked', 'git rm -r --cached docs/design/T-3']]));
  t('DS-1293 AC2 the refusal names the files and each fix', designRefusal(checked.files, dir, checked.fixes),
    'adds or changes 2 file(s) under docs/design/, where design canvases are not committed (they live on refs/desk/designs): docs/design/T-2/board.html, docs/design/T-3/board.html.'
    + ' Fix: for docs/design/T-2/, committed on the branch, run `desk-design publish docs/design/T-2` then `git rm -r --cached docs/design/T-2` (a worker runs only the git rm: admission publishes the design); for docs/design/T-3/, an unpacked design, run `git rm -r --cached docs/design/T-3`');
  let lazyCalls = 0;
  designCheck(legacyDiff.slice(0, 2), dir, { tracked: new Set(['docs/design/T-1']), published: () => { lazyCalls++; return new Set(); } });
  t('DS-1293 a lazy published list is not read when nothing is refused', lazyCalls, 0);
  t('DS-1293 and is read when a folder is refused',
    designCheck(legacyDiff, dir, { tracked: new Set(['docs/design/T-1']), published: () => { lazyCalls++; return new Set(['T-3']); } }).fixes.map((f) => f.kind).join(','), 'committed,unpacked');
  t('DS-1293 once', lazyCalls, 1);
  t('DS-1293 an unpacked folder with a space is quoted in its command',
    designCheck([ch('added', 'docs/design/my board/a.html')], dir, { published: new Set(['my board']) }).fixes[0].fix, "git rm -r --cached 'docs/design/my board'");
  t('DS-1293 AC5 a diff only in legacy folders refuses nothing',
    designCheck(legacyDiff.slice(0, 2), dir, { tracked: new Set(['docs/design/T-1']) }).files.length, 0);
  let contentsAsk = null;
  t('DS-1293 the folders the default branch tracks come from gh\'s contents of the dir at that branch',
    JSON.stringify([...readTrackedDesignFolders({ repo: 'a/b', dir, branch: 'main', run: (args) => { contentsAsk = args; return 'docs/design/T-1\ndocs/design/T-4\n'; }, git: () => { throw new Error('no git'); } })]),
    JSON.stringify(['docs/design/T-1', 'docs/design/T-4']));
  t('DS-1293 asked at the branch', contentsAsk[1], 'repos/a/b/contents/docs/design?ref=main');
  const notFound = Object.assign(new Error('Command failed'), { stderr: 'gh: Not Found (HTTP 404)' });
  t('DS-1293 a 404 is a dir the default branch does not track', readTrackedDesignFolders({ repo: 'a/b', dir, branch: 'main', run: () => { throw notFound; }, git: () => { throw new Error('no git'); } }).size, 0);
  let threwRead = false;
  try { readTrackedDesignFolders({ repo: 'a/b', dir, branch: 'main', run: () => { throw new Error('HTTP 502'); }, git: () => { throw new Error('no git'); } }); } catch { threwRead = true; }
  t('DS-1293 gh failing and git unreadable throws, so the driver reads the PR as not evaluated', threwRead, true);
  // gh asked with the status jq answers.
  let asked = null;
  t('DS-1293 readPrChanges asks gh for each file\'s status',
    JSON.stringify(readPrChanges({ repo: 'a/b', n: '7', base: 'main', head: 'h', run: (args) => { asked = args; return '["removed","docs/design/a.html",""]\n'; }, sleep: () => {} })),
    JSON.stringify([ch('removed', 'docs/design/a.html')]));
  t('DS-1293 with the jq that gives them', asked.includes(PR_CHANGES_JQ) && asked.join(' ').includes('repos/a/b/pulls/7/files'), true);
  // A real repo: the branch adds a canvas, changes one and deletes one, against a base that moved on.
  const { execFileSync } = await import('node:child_process');
  const repo = scratch('gate-design-');
  const g = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (m) => { g(['add', '-A']); g(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', m]); };
  g(['init', '-q', '-b', 'main']);
  mkdirSync(join(repo, 'docs/design/T-1'), { recursive: true }); mkdirSync(join(repo, 'docs/design/T-2'), { recursive: true });
  writeFileSync(join(repo, 'docs/design/T-1/board.html'), 'one\n'); writeFileSync(join(repo, 'docs/design/T-2/board.html'), 'two\n');
  commit('base'); g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  g(['checkout', '-q', '-b', 'delete-only']); g(['rm', '-q', '-r', 'docs/design/T-2']); commit('delete');
  const fetched = (args) => (args[0] === 'fetch' ? '' : g(args));
  t('DS-1293 AC4 a branch that only deletes canvases passes the local gate', designFiles(localChanges({ base: 'main', git: fetched }), dir).length, 0);
  g(['checkout', '-q', '-b', 'adds']);
  writeFileSync(join(repo, 'docs/design/T-1/board.html'), 'one, changed\n');
  mkdirSync(join(repo, 'docs/design/T-3'), { recursive: true }); writeFileSync(join(repo, 'docs/design/T-3/board.html'), 'three\n');
  commit('add and change');
  g(['checkout', '-q', 'main']); mkdirSync(join(repo, 'docs/design/T-9'), { recursive: true }); writeFileSync(join(repo, 'docs/design/T-9/board.html'), 'base moved\n'); commit('main moves');
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']); g(['checkout', '-q', 'adds']);
  t('DS-1293 AC2 a branch adding and changing canvases is refused naming each, never a file only the base changed',
    JSON.stringify(designFiles(localChanges({ base: 'main', git: fetched }), dir)), JSON.stringify(['docs/design/T-1/board.html', 'docs/design/T-3/board.html']));
  // gh failing every time: the PR's changes come from git's diff since the merge base, after fetching its head.
  const fetches = [];
  const fromGit = readPrChanges({ repo: 'a/b', n: '7', base: 'main', head: g(['rev-parse', 'HEAD']).trim(), run: () => { throw new Error('HTTP 502'); }, sleep: () => {},
    git: (args) => { if (args[0] === 'fetch') { fetches.push(args.join(' ')); return ''; } return g(args); } });
  t('DS-1293 AC3 gh failing, the merge driver\'s read falls back to git and still names each canvas', JSON.stringify(designFiles(fromGit, dir)), JSON.stringify(['docs/design/T-1/board.html', 'docs/design/T-3/board.html']));
  t('DS-1293 having fetched the base and the PR\'s head', fetches.join('|'), 'fetch -q origin main pull/7/head');
  t('DS-1293 a fetch that fails still compares with the last fetch', designFiles(localChanges({ base: 'main', git: (args) => { if (args[0] === 'fetch') throw new Error('offline'); return g(args); } }), dir).length, 2);
  // The command desk-pr runs before each push: exit 3 naming each file, exit 0 on a delete-only branch.
  const cfg = join(repo, '..', `${repo.split('/').pop()}-config.md`);
  let cliErr = '';
  const cli = (row, base = 'main') => {
    writeFileSync(cfg, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`a/b\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n${row}\n`);
    const env = { ...process.env, DESK_CONFIG: cfg }; delete env.DESK_DESIGN_DIR;
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '../desk/bin/gate.mjs'), 'design-files', '--local', '--base', base], { cwd: repo, encoding: 'utf8', env });
    cliErr = r.stderr;
    return `${r.status} ${r.stdout.trim().split('\n').join(',')}`;
  };
  t('DS-1293 a --base git would read as an option is refused before any git runs', cli('| Primary repo root | `/x` |', '--upload-pack=touch x'), '1 ');
  t('DS-1293 with the usage naming why', cliErr.includes('--base --upload-pack=touch x is not a branch name'), true);
  t('DS-1293 and git never ran the option', existsSync(join(repo, 'x')), false);
  g(['branch', '-q', 'rel+1', 'main']); g(['update-ref', 'refs/remotes/origin/rel+1', 'main']);
  t('DS-1293 a branch name git allows, + included, is a base, the folders main tracks legacy on it too', cli('| Primary repo root | `/x` |', 'rel+1'), '3 docs/design/T-3/board.html');
  t('DS-1293 AC2 gate.mjs design-files --local refuses with exit 3, printing each file outside the folders main tracks', cli('| Primary repo root | `/x` |'), '3 docs/design/T-3/board.html');
  t('DS-1293 AC2 and names the fix for a design committed on the branch', cliErr.includes('docs/design/T-3/board.html. Fix: for docs/design/T-3/, committed on the branch, run `desk-design publish docs/design/T-3` then `git rm -r --cached docs/design/T-3`'), true);
  t('DS-1293 AC5 and names the legacy folder it lets through', cliErr.includes('changes 1 legacy design folder(s) the default branch still tracks, which stay editable: docs/design/T-1/'), true);
  // T-3 published on refs/desk/designs: the folder in the tree was unpacked from it, so the fix untracks it.
  g(['update-ref', 'refs/desk/designs/T-3', 'HEAD']);
  t('DS-1293 AC2 an unpacked design is refused naming git rm -r --cached for its folder', cli('| Primary repo root | `/x` |') === '3 docs/design/T-3/board.html'
    && cliErr.includes('Fix: for docs/design/T-3/, an unpacked design, run `git rm -r --cached docs/design/T-3`'), true);
  g(['update-ref', '-d', 'refs/desk/designs/T-3']);
  // A branch changing only the folder main tracks: it passes, naming the folder as legacy.
  g(['checkout', '-q', '-b', 'legacy-only', 'main']);
  writeFileSync(join(repo, 'docs/design/T-1/board.html'), 'one, revised\n'); writeFileSync(join(repo, 'docs/design/T-1/notes.md'), 'n\n'); commit('revise legacy');
  t('DS-1293 AC5 a branch changing only a folder the default branch tracks passes', cli('| Primary repo root | `/x` |'), '0 ');
  t('DS-1293 AC5 naming that folder as legacy', cliErr.includes('docs/design/T-1/') && cliErr.includes('legacy'), true);
  t('DS-1293 with the row none it passes', cli('| Design canvases directory | `none` |'), '0 ');
  g(['checkout', '-q', 'delete-only']);
  t('DS-1293 AC4 on a delete-only branch it passes', cli('| Design canvases directory | `docs/design/` |'), '0 ');
}
// ---- DS-1213: a check queued on an offline self-hosted runner ---------------------------------------
{
  const now = Date.parse('2026-12-01T02:30:00Z');
  const q = (name, run, job) => ({ name, status: 'QUEUED', conclusion: null, detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/${job}` });
  const ok = (name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/actions/runs/1/job/1' });
  const jobs = {
    11: { status: 'queued', labels: ['self-hosted', 'vera'], created_at: '2026-12-01T01:10:00Z' },
    21: { status: 'queued', labels: ['ubuntu-latest'], created_at: '2026-12-01T01:10:00Z' },
    31: { status: 'queued', labels: ['self-hosted', 'vera'], created_at: new Date(now - OFFLINE_RUNNER_MS + 60000).toISOString() },
    41: { status: 'in_progress', labels: ['self-hosted', 'vera'], created_at: '2026-12-01T01:10:00Z' },
  };
  const nodes = [ok(req[0]), ok(req[1]), q('VERA walks the preview', 10, 11), q('hosted e2e', 20, 21), q('VERA fresh', 30, 31), q('VERA running', 40, 41)];
  const checks = normaliseRollup(nodes);
  const off = offlineQueued(checks, { required: req, jobOf: (id) => jobs[id] ?? null, now });
  t('DS-1213 AC1 only the check queued past the limit on a self-hosted runner is offline: not a hosted one, a fresh one, or one its runner started',
    JSON.stringify(off), JSON.stringify([{ name: 'VERA walks the preview', runId: '10', jobId: '11', labels: ['self-hosted', 'vera'], since: '2026-12-01T01:10:00.000Z' }]));
  t('DS-1213 a job that cannot be read is not offline', offlineQueued(checks, { required: req, jobOf: () => null, now }).length, 0);
  t('DS-1213 AC1 a required check is never offline, however long it queues', offlineQueued(normaliseRollup([q(req[0], 10, 11)]), { required: req, jobOf: (id) => jobs[id], now }).length, 0);
  t('DS-1213 AC1 an advisory check is never offline: it holds nothing already', offlineQueued(checks, { required: req, advisory: ['VERA walks the preview'], jobOf: (id) => jobs[id], now }).length, 0);
  const only = normaliseRollup([ok(req[0]), ok(req[1]), q('VERA walks the preview', 10, 11)]);
  const runs = [{ databaseId: 10, name: 'vera', workflowName: 'vera', status: 'queued' }];
  const g = evaluateGate(only, { required: req, runs, offline: off });
  t('DS-1213 AC1 it still holds the PR, pending, under its own reason and not as running', `${g.state} ${g.running.length} ${g.reasons.join('; ')}`,
    'pending 0 "VERA walks the preview" queued on an offline runner since 2026-12-01 01:10Z');
  t('DS-1213 AC1 left out, the required checks are green: the repair state is pass', g.repairState, 'pass');
  t('DS-1213 another run still in flight keeps the repair state pending',
    evaluateGate(only, { required: req, runs: [...runs, { databaseId: 99, name: 'build', status: 'in_progress' }], offline: off }).repairState, 'pending');
  t('DS-1213 a required check red keeps the repair state red',
    evaluateGate(normaliseRollup([ok(req[0]), { ...ok(req[1]), conclusion: 'FAILURE' }, q('VERA walks the preview', 10, 11)]), { required: req, offline: off }).repairState, 'fail');
  t('DS-1213 with no offline check the repair state is the state', JSON.stringify(evaluateGate(only, { required: req, runs }).repairState), '"pending"');
  const rec = offlineRecord([{ ...off[0], pr: 3968 }, { ...off[0], pr: 3970, since: '2026-12-01T01:05:00.000Z' }, { ...off[0], pr: 3968 }], { at: 'X' });
  t('DS-1213 AC2 one runner per label set, its runs listed once each, the earliest first',
    JSON.stringify(rec), JSON.stringify({ at: 'X', runners: [{ labels: 'self-hosted, vera', runs: [
      { pr: 3970, check: 'VERA walks the preview', runId: '10', since: '2026-12-01T01:05:00.000Z' },
      { pr: 3968, check: 'VERA walks the preview', runId: '10', since: '2026-12-01T01:10:00.000Z' }], since: '2026-12-01T01:05:00.000Z' }] }));
  t('DS-1213 AC2 no offline check, no record', offlineRecord([]), null);

  // DS-1154: a light loop's runs carry its base; its full read replaces that base's runs and keeps the rest.
  const od = scratch('ds1154-offline-');
  const run = (pr, base) => ({ pr, check: 'VERA walks the preview', runId: '10', since: '2026-12-01T01:10:00.000Z', ...(base ? { base } : {}) });
  writeFileSync(join(od, 'offline-runners.json'), JSON.stringify({ at: 'X', runners: [{ labels: 'self-hosted, vera', since: '2026-12-01T01:10:00.000Z',
    runs: [run(1, 'feat/z'), run(2), run(3, 'feat/w')] }] }));
  writeFileSync(join(od, 'seen'), `${JSON.stringify({ ...off[0], pr: 4, base: 'feat/z' })}\n`);
  const orec = (...a) => { spawnSync(process.execPath, [new URL('../desk/bin/gate.mjs', import.meta.url).pathname, 'offline-record', od, join(od, 'seen'), ...a]);
    return JSON.parse(readFileSync(join(od, 'offline-runners.json'), 'utf8')).runners[0].runs.map((u) => `${u.pr}${u.base ? `@${u.base}` : ''}`).sort().join(' '); };
  t('DS-1154 --replace-base drops that base\'s kept runs, keeps the batch\'s and other bases\', adds what it saw',
    orec('--keep', '--replace-base', 'feat/z'), '2 3@feat/w 4@feat/z');
  t('DS-1154 --keep alone keeps every run, its base with it', orec('--keep'), '2 3@feat/w 4@feat/z');
  writeFileSync(join(od, 'seen'), `${JSON.stringify({ ...off[0], pr: 5 })}\n`);
  t('DS-1154 a batch loop\'s full read keeps only the --keep-base bases\' runs, and replaces its own',
    orec('--keep-base', 'feat/w'), '3@feat/w 5');
  // A light loop keeps only the runs of loops the sweep still runs: a base whose last PR closed, or the
  // standing batch's loop when the sweep runs none, is not kept fresh by another base's light loop.
  const reset = () => writeFileSync(join(od, 'offline-runners.json'), JSON.stringify({ at: 'X', runners: [{ labels: 'self-hosted, vera',
    since: '2026-12-01T01:10:00.000Z', runs: [run(1, 'feat/z'), run(2), run(3, 'feat/w')] }] }));
  writeFileSync(join(od, 'seen'), `${JSON.stringify({ ...off[0], pr: 4, base: 'feat/z' })}\n`);
  reset();
  t('DS-1154 a light loop\'s full read drops a base no longer in the sweep, and the batch\'s runs with no standing loop',
    orec('--keep', '--replace-base', 'feat/z', '--keep-base', 'feat/z'), '4@feat/z');
  reset();
  t('DS-1154 a light loop keeps the standing batch\'s runs while its loop runs, and each light base\'s',
    orec('--keep', '--replace-base', 'feat/z', '--keep-batch', '--keep-base', 'feat/z', '--keep-base', 'feat/w'), '2 3@feat/w 4@feat/z');
  reset();
  t('DS-1154 a light loop\'s partial read keeps its own base\'s runs, and drops a base gone',
    orec('--keep', '--keep-batch', '--keep-base', 'feat/z'), '1@feat/z 2 4@feat/z');
}
process.exit(fails ? 1 : 0);
