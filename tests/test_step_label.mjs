// suite: step label (a worker's park naming a step desk runs is relabelled host at harvest, with undo)
// layer: L1
// covers: desk/bin/step-label.mjs desk/bin/queue-states.mjs
// A park naming a §4 command, Check builds or Live reads entry is host, any other keeps its label (a
// merge hold names a handler id, never a command, so none is follow now), and an undo in the digest
// puts the label back for good. The first case is a host step a worker parked as the person's.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const { deskSteps, stepLabel, namesCommand, relabelCall, relabelUndone, undoOf, undoSets, UNDO } = await import(join(BIN, 'step-label.mjs'));
const { parseDecision, decisionEntry } = await import(join(BIN, 'decisions.mjs'));
const { parkKind } = await import(join(BIN, 'batch-state.mjs'));
const { PARK_KINDS } = await import(join(BIN, 'queue-states.mjs'));

// A repo's config rows, as desk-env.mjs configValues returns them.
const CONFIG = {
  'test-cmd': ['bash tests/run.sh'],
  'typecheck-cmd': ['apps/api: uv run mypy .'],
  'lint-cmd': ['pnpm lint'],
  'build-cmd': ['none'],
  'check-builds': ['Flows image: ./scripts/ensure-flows-image.sh'],
  'live-reads': ['gateway-models: ./scripts/fetch-gateway-models.sh staging'],
  'merge-holds': ['backend/**: build and push Lambda images first; desk runs: ./scripts/build-lambda-images-local.sh', 'infra/**: cdk changes need a deploy'],
};
const values = (id) => CONFIG[id] ?? null;
const steps = deskSteps(values);
const label = (q) => stepLabel(q, steps)?.kind ?? null;

t('every §4 command row, Check builds and Live reads entry is a host command, by its command text',
  steps.host.map((s) => `${s.row}: ${s.cmd}`),
  ['Typecheck: uv run mypy .', 'Lint: pnpm lint', 'Unit tests: bash tests/run.sh', 'Check builds: ./scripts/ensure-flows-image.sh', 'Live reads: ./scripts/fetch-gateway-models.sh staging']);
t('a row that does not read gives nothing', deskSteps(() => { throw new Error('bad row'); }), { host: [] });

// A host command, parked by a worker as the person's input.
const STEP = 'Ben: the flows image is stale on this machine, run `./scripts/ensure-flows-image.sh` on the host, then requeue (ben-input). Not reached: Stage 4 verify, the PR, the Jira comment';
const cases = [
  ['AC1 a host step naming a §4 Check builds command', STEP, 'host'],
  ['AC1 a park naming a §4 Unit tests command', 'Please run `bash tests/run.sh` yourself and tell me what failed', 'host'],
  ['AC1 a Live reads command with its arguments', 'need ./scripts/fetch-gateway-models.sh staging run on the host', 'host'],
  ['AC1 a command whose spacing differs', 'run `uv  run   mypy .` in apps/api', 'host'],
  ['AC1 a command at the end of a sentence', 'Run ./scripts/ensure-flows-image.sh.', 'host'],
  ['a park naming the command text of a Merge holds item desk refuses names nothing desk runs', 'Before merge, run ./scripts/build-lambda-images-local.sh for the backend change', null],
  ['AC3 a park naming nothing in §4', 'Which copy should the empty state use: "No results" or "Nothing here yet"?', null],
  ['AC3 a Merge holds item with no routine names nothing', 'infra/** changed: cdk changes need a deploy, who deploys?', null],
  ['AC3 a longer command than the row is not the row', 'run `pnpm lint:fix` on the branch', null],
  ['AC3 a path that only ends in the command is not it', 'run vendor/scripts/ensure-flows-image.sh', null],
  ['AC3 a path that only starts with the command is not it', 'run ./scripts/ensure-flows-image.sh.bak', null],
  ['AC3 a row of none names nothing', 'none of the checks ran', null],
];
for (const [name, q, want] of cases) t(name, label(q), want);
t('a one-word command names nothing: it reads as prose', namesCommand('make sure the image exists', 'make'), false);

// AC1: the digest's one line, the relabel logged as a decision whose override is undo.
const hit = stepLabel(STEP, steps);
const call = relabelCall(hit, 'question', STEP);
t('AC1 the relabel is a decision the log takes', parseDecision(JSON.stringify(call)).ok, true);
t('AC1 its options are the new label and undo, and it chose the label', [call.options, call.chose], [['host', UNDO], 'host']);
t('AC1 its line names the command, its row, the old label and the undo reply',
  /`\.\/scripts\/ensure-flows-image\.sh` \(config §4 Check builds\).*relabelled host from question.*Reply undo/.test(call.question), true);
t('DS-1861 AC2 the line, which the digest shows for anyone\'s ticket, says whose the park is to no one', /\byours?\b|\bthe person\b/.test(call.question), false);
const id = (step, run = null) => decisionEntry({ decision: relabelCall(hit, 'question', step), ticket: 'KAN-1', run, repo: 'o/r', pr: null, source: 'pass' }).id;
{
  // The sentence as it was worded when the undos already in a decision log were recorded, written out here.
  const first = 'Its park "' + STEP.replace(/\s+/g, ' ').trim() + '" names `./scripts/ensure-flows-image.sh` (config §4 Check builds), a command desk runs on this computer, so it was relabelled host from question: desk\'s own step. Reply undo to put it back as yours.';
  const logged = decisionEntry({ decision: { question: first, options: ['host', 'undo'], chose: 'host', category: 'engineering' }, ticket: 'KAN-1', run: null, repo: 'o/r', pr: null, source: 'pass' });
  t('DS-1861 an undo logged under the sentence\'s first wording still stops the relabel', [logged.id === id(STEP), relabelUndone(id(STEP), [{ override_of: logged.id, chose: 'undo' }])], [true, true]);
  t('DS-1861 the logged decision does not keep the first wording', 'id_as' in decisionEntry({ decision: call, ticket: 'KAN-1', run: null, repo: 'o/r', pr: null, source: 'pass' }), false);
}
t('AC1 each step of a ticket is its own decision', id(STEP) === id(`${STEP} again`), false);

// A ticket parked on the relabelled step, as the harvest records it (test_pass_advance.mjs).
const parked = (kind, over = {}) => ({ key: 'KAN-1', state: 'parked', park: { question: STEP, since: '2026-11-28T10:00:00Z', kind, clears_when: { kind: 'none' },
  relabel: { id: id(STEP), was: 'question' } }, ...over });
const host = parked('host');
t('host and follow are park kinds the queue takes', ['host', 'follow'].every((k) => PARK_KINDS.includes(k)), true);
t('AC1 the park reads as host', parkKind(host), 'host');

// AC4: undo in the digest restores the label and the step is never relabelled again.
const undo = [{ override_of: id(STEP), chose: 'undo', ticket: 'KAN-1' }];
t('AC4 no override, no undo', undoOf(host, []), null);
t('AC4 an override keeping host is no undo', undoOf(host, [{ override_of: id(STEP), chose: 'host' }]), null);
t('AC4 another decision\'s undo is not this one\'s', undoOf(host, [{ override_of: 'other', chose: 'undo' }]), null);
t('AC4 undo puts the original label back', undoOf(parked('follow'), undo), 'question');
t('AC4 the pass sets the label back and drops the relabel', undoSets(undoOf(host, undo)), ['park.kind=question', 'park.relabel=null']);
t('AC4 a park already put back is not undone twice', undoOf(parked('question'), undo), null);
t('AC4 the same step is not relabelled again, even once its ticket was requeued', relabelUndone(id(STEP), undo), true);
t('AC4 a different step on the same ticket still is', relabelUndone(id('run `bash tests/run.sh` yourself'), undo), false);

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all passed');
