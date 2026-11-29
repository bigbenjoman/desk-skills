// suite: step label (a worker's park naming a step desk runs is relabelled host or follow at harvest, with undo)
// layer: L1
// covers: desk/bin/step-label.mjs desk/bin/batch-state.mjs desk/bin/desk-q.mjs desk/bin/queue-states.mjs desk/bin/pass/report.mjs
// DS-1104's table: a park naming a §4 command, Check builds or Live reads entry is host, one naming a §4
// Merge holds routine is follow, any other keeps its label, and an undo in the digest puts the label back
// for good. The KAN-1503 step (pr-ninja, 2026-11-28: a host step parked as the person's, which held 16
// tickets 9 deep) is a fixture rebuilt from DS-1104's description, as that ticket is not readable here.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const { deskSteps, stepLabel, namesCommand, relabelCall, relabelUndone, undoOf, UNDO } = await import(join(BIN, 'step-label.mjs'));
const { parseDecision } = await import(join(BIN, 'decisions.mjs'));
const { deskStepPark, parkKind, settlesByScript } = await import(join(BIN, 'batch-state.mjs'));
const { shownState } = await import(join(BIN, 'desk-q.mjs'));
const { verdictOf } = await import(join(BIN, 'pass', 'report.mjs'));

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
  ['Lint: pnpm lint', 'Unit tests: bash tests/run.sh', 'Typecheck: uv run mypy .', 'Check builds: ./scripts/ensure-flows-image.sh', 'Live reads: ./scripts/fetch-gateway-models.sh staging']);
t('a Merge holds item with a routine is a follow step; one with none is not',
  steps.follow.map((s) => s.cmd), ['./scripts/build-lambda-images-local.sh']);
t('a row that does not read gives nothing', deskSteps(() => { throw new Error('bad row'); }), { host: [], follow: [] });

// The KAN-1503 step, as a worker parked it: a host command, labelled the person's input.
const KAN1503 = 'Ben: the flows image is stale on this machine, run `./scripts/ensure-flows-image.sh` on the host, then requeue (ben-input). Not reached: Stage 4 verify, the PR, the Jira comment';
const cases = [
  ['AC1 KAN-1503: a host step naming a §4 Check builds command', KAN1503, 'host'],
  ['AC1 a park naming a §4 Unit tests command', 'Please run `bash tests/run.sh` yourself and tell me what failed', 'host'],
  ['AC1 a Live reads command with its arguments', 'need ./scripts/fetch-gateway-models.sh staging run on the host', 'host'],
  ['AC1 a command whose spacing differs', 'run `uv  run   mypy .` in apps/api', 'host'],
  ['AC2 a park naming a Merge holds routine', 'Before merge, run ./scripts/build-lambda-images-local.sh for the backend change', 'follow'],
  ['AC3 a park naming nothing in §4', 'Which copy should the empty state use: "No results" or "Nothing here yet"?', null],
  ['AC3 a Merge holds item with no routine names nothing', 'infra/** changed: cdk changes need a deploy, who deploys?', null],
  ['AC3 a longer command than the row is not the row', 'run `pnpm lint:fix` on the branch', null],
  ['AC3 a path that only ends in the command is not it', 'run vendor/scripts/ensure-flows-image.sh.bak', null],
  ['AC3 a row of none names nothing', 'none of the checks ran', null],
];
for (const [name, q, want] of cases) t(name, label(q), want);
t('a one-word command names nothing: it reads as prose', namesCommand('make sure the image exists', 'make'), false);

// AC1: the digest's one line, the relabel logged as a decision whose override is undo.
const hit = stepLabel(KAN1503, steps);
const call = relabelCall(hit, 'question');
t('AC1 the relabel is a decision the log takes', parseDecision(JSON.stringify(call)).ok, true);
t('AC1 its options are the new label and undo, and it chose the label', [call.options, call.chose], [['host', UNDO], 'host']);
t('AC1 its line names the command, its row, the old label and the undo reply',
  /`\.\/scripts\/ensure-flows-image\.sh` \(config §4 Check builds\).*relabelled host from question.*Reply undo/.test(call.question), true);

// A ticket parked on the relabelled step, as the pass records it.
const parked = (kind, over = {}) => ({ key: 'KAN-1503', state: 'parked', park: { question: KAN1503, since: '2026-11-28T10:00:00Z', kind, clears_when: { kind: 'none' },
  relabel: { id: 'abc123', was: 'question', cmd: hit.cmd, row: hit.row, step: KAN1503 } }, ...over });
const host = parked('host');
t('AC1 the park reads as host', parkKind(host), 'host');
t('AC1 it is desk\'s own step, not one a script settles', [deskStepPark(host), settlesByScript(host)], [true, false]);
t('AC1 desk-q and needs-you show it waiting, off the person\'s list', shownState({ tickets: { [host.key]: host } }, host), 'waiting');
const verdictParked = (tk) => verdictOf({ report: { failed: [], waiting: [], personStalls: [] }, blocked: [], queue: { tickets: { [tk.key]: tk } }, putOff: new Set(), parkNotes: new Map(), prStates: {} }).parked.map((p) => p.key);
t('AC1 the pass verdict leaves it off the person\'s parks', verdictParked(host), []);
t('AC3 the pass verdict still lists an unlabelled park', verdictParked({ ...host, park: { ...host.park, kind: 'question', relabel: null } }), ['KAN-1503']);
t('AC2 a follow park is desk\'s own step too', deskStepPark(parked('follow')), true);
t('AC3 an unlabelled park stays the person\'s', shownState({ tickets: { X: { ...host, park: { ...host.park, kind: 'question', relabel: null } } } }, { ...host, park: { ...host.park, kind: 'question', relabel: null } }), 'needs');
t('a claimed relabelled park is its session\'s, not desk\'s', deskStepPark(parked('host', { park: { ...host.park, claim: { session: 's1' } } })), false);

// AC4: undo in the digest restores the label and the step is never relabelled again.
const undo = [{ override_of: 'abc123', chose: 'undo', ticket: 'KAN-1503' }];
t('AC4 no override, no undo', undoOf(host, []), null);
t('AC4 an override keeping host is no undo', undoOf(host, [{ override_of: 'abc123', chose: 'host' }]), null);
t('AC4 another decision\'s undo is not this one\'s', undoOf(host, [{ override_of: 'other', chose: 'undo' }]), null);
const u = undoOf(host, undo);
t('AC4 undo puts the original label back and records the step', u, { was: 'question', undone: [KAN1503.replace(/\s+/g, ' ')] });
const after = { ...host, park: { ...host.park, kind: u.was, relabel: null }, relabel_undone: u.undone };
t('AC4 once undone it is the person\'s again', [deskStepPark(after), undoOf(after, undo)], [false, null]);
t('AC4 the same step is not relabelled again', relabelUndone(after, KAN1503), true);
t('AC4 a different step on the same ticket still is', relabelUndone(after, 'run `bash tests/run.sh` yourself'), false);

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all passed');
