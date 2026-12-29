// The Phase 0 lever registry: for each lever desk may trial, its layer, its mechanism metric and the
// minimum benefit an adopt needs, the guardrail margins, the hard trips that revert it at once, the
// code files its fingerprint covers, its exposure ramp and the repo preconditions it needs. A lever
// this file does not declare is never trialled. Loading checks every entry and throws, naming the
// lever and the key, rather than letting a half-declared lever reach a trial. The lever names are
// desk-env's LEVERS: the registry declares an entry for each of them and no other.
//
//   import { REGISTRY, trialable, preconditions, repoValues, REASON_CODES, reasonWording,
//            leverFingerprints, codeFingerprint, hashWhole, partOf, isValued, armOn, armOff } from './lever-registry.mjs'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workerLocation, workerLocalShare, workerModels, parseWorkerModels, parseWorkerLocation, parseLocalShare, repoConfigValue, repoConfigValues, configValues, LEVERS, MODEL_BASELINE, parseLevers, HOME, deskHome, skillsDir } from './desk-env.mjs';
import { ALIAS, ROWS, WORKER_STARTS, legacyModelValue } from './config-schema.mjs';
import { SIZES } from './desk-q-eta.mjs';
import { ARMS as REREVIEW_ARMS } from './rereview-seats.mjs';
import { OPENCODE_GO } from './endpoint-subscriptions.mjs';

export const LAYERS = Object.freeze(['low-risk', 'quality-risk', 'factorial']);
// The evaluation states in which a lever has been kept.
export const KEPT_STATES = Object.freeze(['adopted', 'settled']);
// The states in which a lever is being tested, and those in which desk has turned it off.
export const TESTING_STATES = Object.freeze(['trial']);
export const OFF_STATES = Object.freeze(['reverted', 'frozen']);

// The epic's decision rule, shared by every lever: an adopt needs the mechanism metric better by at
// least the lever's minimum with this probability, the cost ratio's upper bound below `cost_ratio_max`,
// the time per ticket ratio's (median hours, first start to merge) below `time_ratio_max`, and every
// guardrail within its margin, on at least the layer's `min_per_arm` tickets per arm and at
// most `max_per_arm`. A lever changes state at most once per repo every `cooldown_days`, and a revert
// on a guardrail may come before the minimum sample but not below `revert_min_per_arm`.
export const DECISION_RULE = Object.freeze({
  probability: 0.9,
  cost_ratio_max: 1,
  time_ratio_max: 1.05,
  min_per_arm: Object.freeze({ 'low-risk': 30, 'quality-risk': 40, factorial: 40 }),
  max_per_arm: 150,
  cooldown_days: 7,
  revert_min_per_arm: 10,
});
// The rule's time test, picked per repo by config §3b "Lever time test". `current` needs the time ratio's
// upper bound below `time_ratio_max`; `balanced` holds a lever for time only where the ratio is above
// `slower_ratio` with at least this probability. Either needs the layer's minimum of timed tickets per arm.
export const BALANCED_TIME = Object.freeze({ slower_ratio: 1.25, probability: 0.9 });

// Guardrails, judged per repo. A rate-ratio margin is the lever arm's rate over the off arm's.
export const GUARDRAILS = Object.freeze({
  acceptance: Object.freeze({ metric: 'acceptance rate', margin: Object.freeze({ max_drop_points: 5 }) }),
  'fix-tries-parks': Object.freeze({ metric: 'fix tries and parks per ticket', excludes: Object.freeze(['quota', 'dependency wait']), margin: Object.freeze({ max_rate_ratio: 1.25 }) }),
  'ci-reds': Object.freeze({ metric: 'CI reds on the branch per ticket', margin: Object.freeze({ max_rate_ratio: 1.25 }) }),
  'review-p0-p1': Object.freeze({ metric: 'review P0 and P1 findings per ticket', margin: Object.freeze({ max_rate_ratio: 1.25 }) }),
  'post-merge': Object.freeze({ metric: 'post-merge reverts or red main within 24 hours per ticket', margin: Object.freeze({ max_rate_ratio: 1.25 }) }),
  'parked-hours': Object.freeze({ metric: 'parked hours per ticket', margin: Object.freeze({ max_rate_ratio: 1.25 }) }),
});
// A lever that runs at Stage 7 (`stage: 7`) is also weighed on how often Stage 7 has to run again.
export const REDO_GUARDRAIL = Object.freeze({ metric: 'Stage 7 redos per ticket', margin: Object.freeze({ max_rate_ratio: 1.25 }) });
// A finder lever, or one declaring `shadow`, is judged on its shadow sample, the dropped seats run beside it: of the confirmed findings
// they found, the share the arm missed, tested at `p1` (the share the review P0/P1 margin allows the arm to
// lose, 1 - 1 / 1.25) against `p0`. Its review P0/P1 guardrail does not apply: fewer findings is not better.
export const SHADOW_MISSES = Object.freeze({ metric: 'confirmed findings the arm missed in its shadow sample', p0: 0.05, p1: 0.2 });
// Each band's non-convergence on a worker model lever, tested against the band's break-even multiplier, never
// under this ratio.
export const NON_CONVERGENCE = Object.freeze({ metric: 'non-converged tickets per ticket', min_ratio: 1.25, max_model_tries: 2 });

// How much of a repo's tickets a lever reaches. The low-risk layer is a factorial, each lever drawn on
// for half the tickets; the quality-risk layer is exclusive (one such lever per ticket), steps through
// `ramp` and never reaches more than `cap` of a repo's tickets in flight while unproven. A trial steps
// to the ramp's next share once `step_after` tickets have carried it at its current share with no hard
// trip. After an adopt, `holdback` of tickets stay off for `holdback_weeks`. The factorial layer draws
// beside the exclusive one: a ticket carrying a quality-risk arm may carry a factorial arm too, each
// factorial lever drawn on for `on_share` of tickets independently, while the tickets in flight carrying
// an unproven factorial lever stay within its own `cap`.
const RAMPS = Object.freeze({
  'low-risk': Object.freeze({ on_share: 0.5, exclusive: false, holdback: 0.1, holdback_weeks: 4 }),
  'quality-risk': Object.freeze({ ramp: Object.freeze([0.1, 0.25, 0.5]), step_after: 15, cap: 0.3, exclusive: true, holdback: 0.1, holdback_weeks: 4 }),
  factorial: Object.freeze({ on_share: 0.5, cap: 0.3, exclusive: false, holdback: 0.1, holdback_weeks: 4 }),
});
// A ticket's band, as a band-scoped lever (`bands`) names it: its triage size, or `unsized`.
export const BANDS = Object.freeze([...SIZES, 'unsized']);
// The most a lever's fixed `share` may be: above one half its off arm would be the smaller.
export const MAX_SHARE = 0.5;

// Hard trips: a condition that reverts the lever in that repo within one pass, with no statistics.
// `step` names the lever's own command, whose non-zero exit on an on-arm start is a trip.
export const POST_MERGE_REVERT = Object.freeze({ id: 'post-merge-revert', when: 'a post-merge revert is recorded for a ticket on the lever\'s arm' });
// A trip declared `hard: true` reverts its lever on one event, as `audit-p0` does, rather than holding
// it for the person's call (levers-trips.mjs tripEvents). start-text's post-merge revert is one (DS-1437
// AC6): its diet arm only drops desk text a worker reads, so turning it off costs nothing.
const POST_MERGE_REVERT_HARD = Object.freeze({ ...POST_MERGE_REVERT, hard: true });
// A quality-risk lever's blind post-merge audits finding P0s on its on-arm PRs. `by` names the module that
// applies it, where it is not one of levers-trips.mjs's detectors.
export const AUDIT_P0 = Object.freeze({ id: 'audit-p0', by: 'levers-audit.mjs', when: 'blind audits of merged PRs find a P0 on two more tickets with the lever than without, or, once it is kept, on one with it' });
// The codex lever's dead seats: a desk-codex review call that timed out (exit 124), found no Codex
// login to take it (75) or ran a model other than the one config §3b Codex review names (77). More than
// `rate` of the last `calls` such calls on on-arm tickets trips it.
const CODEX_DEAD_SEATS = Object.freeze({ id: 'codex-dead-seats', exits: Object.freeze([124, 75, 77]), calls: 10, rate: 0.2, when: 'more than 20% of the last 10 desk-codex calls on on-arm tickets died (exit 124, 75 or 77)' });
const ownStepError = (step) => Object.freeze({ id: 'own-step-error', step, when: `a start on an on-arm ticket records ${step} exiting non-zero` });

// A round that ran a light reviewer on both models (light-reviewers.mjs) and whose Opus run alone confirmed
// a P0 or P1. One is enough: the rule is that one missed bug ends the trial.
export const SONNET_MISS = Object.freeze({ id: 'sonnet-miss', hard: true, when: 'the Opus run of a reviewer run on both models confirms a P0 or P1 its Sonnet run did not' });

// The models each model lever tries against its baseline.
const FINDER_MODELS = Object.freeze(['sonnet', 'haiku']);
// The finder-model value that moves only the simplicity and tests reviewers, to Sonnet (light-reviewers.mjs).
export const LIGHT_VALUE = 'sonnet-light';
// An endpoint model (`<provider>/<model>`) among them is drawn only once its bench row passes and while
// its allowance has room (bench-gate.mjs), and its workers run through the endpoint (worker-endpoint.mjs).
const WORKER_MODELS = Object.freeze(['sonnet', `${OPENCODE_GO.kind}/kimi-k3.1-pro`]);
const TEXT_MODELS = Object.freeze(['sonnet']);
const TRIAGE_MODELS = Object.freeze(['sonnet']);
const MODEL_KINDS = Object.freeze(['finder', 'worker', 'text', 'triage']);

// A lever's code: a whole file, or with `part` only the lines its file marks for that part (partBlocks),
// where the file is shared with code that is not the lever's.
const code = (path, part) => Object.freeze(part ? { path, part } : { path });
const metric = (name, minimum) => Object.freeze({ metric: name, direction: 'down', minimum, minimum_set: minimum != null });

// `minimum` is the relative decrease an adopt needs (0.3 is down 30%); null is not yet set, and no
// lever with an unset minimum can be adopted. `trialled: false` is declared but not yet put on trial.
// A lever with more than an on and an off arm declares `values`, two or more arm names, and which of
// them is its `baseline`, the arm a ticket runs on outside a trial. A low-risk one is drawn one of its
// values in blocks; a quality-risk one is drawn on for its trial by exposure, as any quality-risk lever
// is, and a ticket drawn on carries one of its other values (levers-auto.mjs). Every other value is
// weighed against the baseline (levers-evaluate.mjs). A lever with no `values` is on or off. A valued
// lever may name a `row_value`, the value a levers row naming it runs it on (and a pin from when it had
// two arms, on), where any other is refused since the row names no value, or declare `row_set: true`,
// where a row naming it puts it in the pin's set with no value (a setting of its own the lever reads
// then, as effort reads §3b Worker effort); and in `after_evaluation` the
// values a low-risk one is drawn on only once it has an evaluation on record in the repo
// (leverEvaluated). A model
// lever names in `model` the §3b Worker models model it moves (`worker`, every start's, `finder`,
// desk-review's Claude finders', `text`, the Stage 7 start's, or `triage`, the lane call's): its baseline is `config`, that model as the row names it, and each
// other value is a model to run instead (a finder's an Agent tool alias). A lever weighed on
// only some of its tickets names them in `rows`; one with a guardrail of its own declares it in
// `guardrails`, beside the shared ones, its breach code `guardrail_` and its key in snake_case. A lever
// that acts at one desk-ticket stage names it in `stage`; one at Stage 7 gets REDO_GUARDRAIL as `redo`.
// A model lever that names one moves that stage's start alone (startScoped), so it shares a ticket with
// any lever but another model lever on the same start (levers-auto.mjs qualityDraw).
// A quality-risk or factorial lever may name the `bands` (BANDS) whose tickets alone draw it and a fixed
// `share` (at most MAX_SHARE) it is drawn on for in place of its layer's ramp or on share (scopeOf).
// A valued lever whose arms must all run on one model declares `same_model: true`: a ticket carrying a
// worker-model value but its baseline draws no arm of it and carries no value of it (levers-auto.mjs).
// It also carries a value only where its arm, a kept or hand-set state or the set puts it there, never
// as a bare baseline on a ticket that drew no arm, since its baseline is a launch setting of its own.
// A lever whose dropped review seats run in shadow beside it declares `shadow: true`, and like a finder
// model lever is loaded with SHADOW_MISSES as its `shadow` guardrail. One that may adopt only once enough
// of its arm's rounds ran in shadow names how many in `shadow_rounds`.
// A quality-risk lever whose trial changes how a review runs declares `review: true`, but for the
// finder-model lever, whose sonnet-light value runs beside no such trial (levers-auto.mjs reviewTrials). A
// valued lever names in `named_only` the values its trial draws only where the levers row names them.
export const ENTRIES = Object.freeze({
  // How a start's preflight runs: `config` runs every check on the worker's model at its default effort;
  // `fingerprint` skips a preflight whose inputs passed before (preflight-fingerprint.mjs) and runs the
  // rest at low effort, as the lever's on arm did while it had two arms (`row_value`, below); `haiku` is
  // that, with the permission checks on Haiku and one short check that the worker's own model and login
  // start (spawn-worker.sh). `haiku` is drawn only once the lever has an evaluation on record in the
  // repo (`after_evaluation`).
  preflight: {
    layer: 'low-risk', trialled: true, values: ['config', 'fingerprint', 'haiku'], baseline: 'config', row_value: 'fingerprint', after_evaluation: ['haiku'],
    mechanism: metric('preflight dollars per start', 0.3),
    trips: [Object.freeze({ id: 'skipped-preflight-failure', when: 'a worker that skipped its preflight fails on a tool or permission the preflight checks' }), POST_MERGE_REVERT, ownStepError('the preflight')],
    code: [code('desk/bin/spawn-worker.sh', 'preflight block'), code('desk/bin/preflight-fingerprint.mjs')],
    preconditions: [],
  },
  wrappers: {
    layer: 'low-risk', trialled: true,
    mechanism: metric('permission denials per start', 0.25),
    trips: [POST_MERGE_REVERT, ownStepError('desk-env lines')],
    code: [code('hooks/desk-worker-hints.py', 'wrappers'), code('desk/bin/worker-settings.mjs', 'wrappers')],
    preconditions: [],
  },
  memory: {
    layer: 'low-risk', trialled: true,
    mechanism: metric('start bytes', 0.2),
    trips: [POST_MERGE_REVERT, ownStepError('memory-digest.mjs')],
    code: [code('desk/bin/memory-digest.mjs')],
    preconditions: [],
  },
  'failure-class': {
    layer: 'low-risk', trialled: true,
    mechanism: metric('fix tries per ticket', null),
    trips: [Object.freeze({ id: 'stale-wait', hours: 48, when: 'a ticket waits more than 48 hours in a waiting class after its blocker settled' }), POST_MERGE_REVERT, ownStepError('failure-class.mjs')],
    code: [code('desk/bin/failure-class.mjs')],
    preconditions: [],
  },
  // The review's Codex calls through desk-codex, on the model config §3b Codex review names for each role.
  // Its own guardrails watch the Codex seat itself, against the off arm's Codex seat: what it finds and
  // confirms per run, and the share of a review's confirmed findings that only it raised. Either falling
  // past its margin is worse.
  codex: {
    layer: 'quality-risk', trialled: true, review: true,
    mechanism: metric('codex seats died per review', 0.2),
    guardrails: {
      'codex-p0-p1': { metric: 'confirmed P0 and P1 findings per Codex run', margin: { min_rate_ratio: 0.8 } },
      'codex-unique-share': { metric: 'the Codex seat\'s share of confirmed findings only it raised', margin: { min_rate_ratio: 0.8 } },
    },
    trips: [POST_MERGE_REVERT, ownStepError('desk-codex'), CODEX_DEAD_SEATS, AUDIT_P0],
    code: [code('desk/bin/desk-codex.mjs')],
    preconditions: [],
  },
  // It acts at Stage 7, where the undraft and the merge driver read a review carried to a moved head.
  'review-reuse': {
    layer: 'quality-risk', trialled: true, review: true, stage: 7,
    mechanism: metric('review runs per ticket', null),
    trips: [POST_MERGE_REVERT, ownStepError('undraft.mjs'), AUDIT_P0],
    code: [code('desk/bin/undraft.mjs', 'review reuse'), code('desk/bin/review-threads.mjs', 'review reuse')],
    preconditions: [],
  },
  // The effort a worker start launches at, on the same model either way: `medium`, the baseline, against
  // `low`, set on the worker starts alone (WORKER_STARTS); a review round's and Stage 7's start launch as
  // they do with the lever off. Only XS and S tickets draw it, and never one carrying a worker-model value
  // but its baseline (`same_model`). Weighed on worker-stage dollars per worker start, with each arm's
  // starts checked against the effort and model they launched with (levers-evaluate.mjs effortProof).
  effort: {
    layer: 'quality-risk', trialled: true, values: ['medium', 'low'], baseline: 'medium', bands: ['XS', 'S'], same_model: true, row_set: true,
    mechanism: Object.freeze({ ...metric('worker-stage dollars per start', 0.1), starts: WORKER_STARTS }),
    trips: [POST_MERGE_REVERT, ownStepError('desk-env effort'), AUDIT_P0],
    code: [code('desk/bin/desk-env.mjs', 'effort'), code('desk/bin/desk-env-cli.mjs', 'effort')],
    preconditions: [Object.freeze({ id: 'worker-location', want: 'local', status: 'needs local workers', why: 'effort is set on the local claude launch; a cloud worker never takes it' })],
  },
  // desk-review's Claude finder seats on each model against §3b Worker models' finders (`config`). Bea,
  // the refuters, codex and the audit keep theirs. `sonnet-light` moves the simplicity and tests reviewers
  // alone, each only once its replay passed and Ben approved it (light-reviewers.mjs).
  'finder-model': {
    layer: 'quality-risk', trialled: true, model: 'finder', values: [MODEL_BASELINE, ...FINDER_MODELS, LIGHT_VALUE], baseline: MODEL_BASELINE, named_only: [LIGHT_VALUE],
    mechanism: metric('dollars per start', null),
    trips: [SONNET_MISS, POST_MERGE_REVERT, ownStepError('desk-env model finder'), AUDIT_P0],
    code: [code('desk/bin/desk-env.mjs', 'model finder'), code('desk/bin/desk-env-cli.mjs', 'model finder'), code('desk/bin/light-reviewers.mjs'), code('desk/bin/light-seats.mjs')],
    preconditions: [
      Object.freeze({ id: 'worker-finder-model', not: FINDER_MODELS, status: `finders already on ${FINDER_MODELS.join('/')}`, why: `§3b Worker models already runs its finders on one of ${FINDER_MODELS.join(', ')}, so that value would be the baseline` }),
      Object.freeze({ id: 'worker-location', want: 'local', status: 'review runs in the cloud', why: 'a cloud session\'s review never gets the pin, and runs its finders on §3b Worker models\' finder=' }),
    ],
  },
  // desk-review's seats per round (rereview-seats.mjs): `config` runs the whole panel every round;
  // `narrow` runs only the routed ones of correctness, security, requirements and codex from round 2, with
  // each seat holding an open finding; `narrow+small` also runs a small diff's round 1 on correctness and
  // requirements alone. The seats an arm drops run in shadow on a sample of its rounds. It is weighed on
  // what review costs (levers-evaluate.mjs reviewCost), and adopts only once `shadow_rounds` of its arm's
  // rounds have run their dropped seats in shadow.
  'rereview-seats': {
    layer: 'quality-risk', trialled: true, review: true, values: REREVIEW_ARMS, baseline: 'config', shadow: true, shadow_rounds: 20,
    mechanism: metric('review-stage dollars per merged ticket', 0.15),
    trips: [POST_MERGE_REVERT, ownStepError('desk-env seats'), AUDIT_P0],
    code: [code('desk/bin/rereview-seats.mjs'), code('desk/bin/desk-env-cli.mjs', 'seats')],
    preconditions: [],
  },
  // Every start of a ticket on each model in place of §3b Worker models' standard and high models
  // (`config`), its Stage 7 text model and its finders' left as they are (pass.mjs startModel). A model
  // the CLI cannot start on, or an endpoint model whose endpoint refuses the start, runs the start on the
  // row's model instead, recorded as model_fallback. Its mechanism weighs the worker starts it governs,
  // by the stage each started at (`starts`: every start a worker makes, the build, a fresh session at any
  // stage, a resume and a fix try), fallbacks included; a review round's start (4b), Stage 7 and calls
  // outside a run are not in it. Only XS and S tickets draw it: a larger one stays on config.
  'worker-model': {
    layer: 'quality-risk', trialled: true, model: 'worker', values: [MODEL_BASELINE, ...WORKER_MODELS], baseline: MODEL_BASELINE, bands: ['XS', 'S'],
    mechanism: Object.freeze({ ...metric('worker-stage dollars per merged ticket', 0.15), starts: WORKER_STARTS }),
    trips: [POST_MERGE_REVERT, AUDIT_P0],
    code: [code('desk/bin/pass.mjs', 'startModel')],
    preconditions: [
      Object.freeze({ id: 'worker-location', want: 'local', status: 'needs local workers', why: 'the model is set on the local claude launch; a cloud worker never takes it' }),
      Object.freeze({ id: 'worker-model', not: WORKER_MODELS, status: 'workers already on a tried model', why: `§3b Worker models already runs its standard workers on one of ${WORKER_MODELS.join(', ')}, so that value would be the baseline` }),
    ],
  },
  // A ticket's Stage 7 start, which writes its PR and ticket comment, on each model in place of §3b
  // Worker models' `text=` (`config`; the start's own tier with none), at `high` effort, every other start
  // left as it is (pass.mjs textModel). A model the CLI cannot start on runs the start on the row's
  // instead, recorded as model_fallback. Weighed on the Stage 7 starts' dollars, with the redo guardrail
  // counting each later start that wrote the PR's text or a ticket comment again (rework.mjs stage7Of).
  'text-model': {
    layer: 'quality-risk', trialled: true, model: 'text', stage: 7, values: [MODEL_BASELINE, ...TEXT_MODELS], baseline: MODEL_BASELINE,
    mechanism: metric('Stage 7 dollars per ticket', null),
    rows: 'tickets that ran Stage 7',
    trips: [POST_MERGE_REVERT, AUDIT_P0],
    code: [code('desk/bin/pass.mjs', 'textModel')],
    preconditions: [
      Object.freeze({ id: 'worker-location', want: 'local', status: 'Stage 7 runs in the cloud', why: 'the model is set on the local claude launch; a cloud session runs Stage 7 on its own model' }),
      Object.freeze({ id: 'worker-text-model', not: TEXT_MODELS, status: 'Stage 7 already on a tried model', why: `§3b Worker models already runs Stage 7 on one of ${TEXT_MODELS.join(', ')}, so that value would be the baseline` }),
    ],
  },
  // One line after each of a worker's tool calls with its session's turn count, context size,
  // API-equivalent cost so far and elapsed time (hooks/desk-worker-hints.py --meter). It only reports;
  // the trial asks whether a worker that sees its spend costs less per merged ticket. It has no step of
  // its own that can fail a start: a figure it cannot read shows as unknown.
  meter: {
    layer: 'quality-risk', trialled: true,
    mechanism: metric('dollars per ticket', 0.1),
    trips: [POST_MERGE_REVERT, AUDIT_P0],
    code: [code('hooks/desk-worker-hints.py', 'meter'), code('desk/bin/worker-settings.mjs', 'meter'), code('desk/bin/meter-cost.mjs')],
    preconditions: [Object.freeze({ id: 'worker-location', want: 'local', status: 'needs local workers', why: 'the meter is a hook in a local worker; a cloud worker never takes it' })],
  },
  // How a parked ticket's question reaches the person (question-arms.mjs): `batched` waits for the
  // check-in digest, where a recommended call applies by default; `one-at-a-time` pushes each ask as it
  // is handed on; `mixed` pushes only a blocking one. Weighed only on the tickets that raised an ask
  // (`rows`), its cost the shared one, worker dollars per ticket, and an arm notifying the person 25%
  // more than batched per ticket is refused (levers-evaluate.mjs weighs each).
  'question-handling': {
    layer: 'low-risk', trialled: true, values: ['batched', 'one-at-a-time', 'mixed'], baseline: 'batched',
    mechanism: metric('ask dollars per asking ticket', 0.1),
    rows: 'tickets that raised an ask',
    guardrails: { interruptions: { metric: 'interruptions per ticket (each push, and each digest push shared among the asks it listed)', margin: { max_rate_ratio: 1.25 } } },
    trips: [POST_MERGE_REVERT, ownStepError('question-arms.mjs')],
    code: [code('desk/bin/question-arms.mjs')],
    preconditions: [Object.freeze({ id: 'ledger', want: 'on', status: 'needs ledger on', why: 'its asks and what they cost are read from the ticket ledger' })],
  },
  // The context share at which a worker hands off mid-stage (hooks/desk-handoff.py's worker mode): `config`
  // hands off at config §2's Handoff at context % rows, one for a 200k window and one for 1M; any other
  // value is that percentage on both windows. Weighed on dollars per ticket; the levers page shows the
  // handoffs per ticket beside it. Cloud workers run no hooks, so only local workers take it.
  'handoff-threshold': {
    layer: 'low-risk', trialled: true, values: ['config', '20', '30', '45'], baseline: 'config',
    mechanism: metric('dollars per ticket', 0.1),
    trips: [POST_MERGE_REVERT, ownStepError('handoff.mjs write')],
    code: [code('hooks/desk-handoff.py'), code('desk/bin/handoff.mjs')],
    preconditions: [Object.freeze({ id: 'worker-location', want: 'local', status: 'needs local workers', why: 'the handoff hook runs in a local worker; a cloud worker never takes it' })],
  },
  // What a worker start loads of desk's own text: `config` tells a session resumed at a stage to read
  // its stage's file and the whole Stage 3 file; `diet` its stage's file and the Stage 3 command-forms
  // file alone, and starts a fix or review try (AUTOPILOT_TASK) with the Stage 4 section alone of the
  // stage sections, where `config` inlines every one. Weighed on desk text bytes per start (levers-evaluate.mjs deskBytes).
  'start-text': {
    layer: 'low-risk', trialled: true, values: ['config', 'diet'], baseline: 'config',
    mechanism: metric('desk text bytes loaded per start', 0.1),
    trips: [POST_MERGE_REVERT_HARD],
    code: [code('desk/bin/spawn-worker.sh', 'start text')],
    preconditions: [],
  },
  // Whether a worker's system prompt carries the contract's chaining section (worker-contract-chaining.md):
  // dependent commands it can write out in advance go in one Bash call joined with `&&`. Off, the section
  // is not in the prompt at all. A cloud session never gets the contract, so only local workers take it.
  'command-chaining': {
    layer: 'quality-risk', trialled: true,
    mechanism: metric('dollars per ticket', null),
    trips: [POST_MERGE_REVERT, AUDIT_P0],
    code: [code('desk/bin/spawn-worker.sh', 'command chaining'), code('skills/desk-autopilot/references/worker-contract-chaining.md')],
    preconditions: [Object.freeze({ id: 'worker-location', want: 'local', status: 'needs local workers', why: 'the rule is in the local worker\'s system prompt; a cloud worker never takes it' })],
  },
  // The ticket ledger only records queue writes beside queue.json, which stays the truth, so it is not
  // trialled: it is pinned on where a repo wants the log.
  ledger: {
    layer: 'low-risk', trialled: false,
    mechanism: metric('missed ledger appends per pass', null),
    trips: [POST_MERGE_REVERT, ownStepError('queue-ledger.mjs')],
    code: [code('desk/bin/queue-ledger.mjs')],
    preconditions: [],
  },
  // Record mode: the log is written first and queue.json restored from it. It has an effect only with
  // the ledger lever on, and is pinned on once the shadow difference has stayed at zero, never trialled.
  'ledger-record': {
    layer: 'low-risk', trialled: false,
    mechanism: metric('queue.json restores from the log per pass', null),
    trips: [POST_MERGE_REVERT, ownStepError('queue-ledger.mjs')],
    code: [code('desk/bin/queue-ledger.mjs'), code('desk/bin/queue-store.mjs')],
    preconditions: [],
  },
  // A worker that only waits on its suite or the test lock is not flagged NOT PROGRESSING. Off, the pass
  // reports where it would not have flagged one, and the lever is pinned on from those lines, never trialled.
  'liveness-lock-aware': {
    layer: 'low-risk', trialled: false,
    mechanism: metric('NOT PROGRESSING flags per ticket', null),
    trips: [POST_MERGE_REVERT, ownStepError('the pass')],
    code: [code('desk/bin/pass/advance.mjs'), code('desk/bin/worker-cost.mjs')],
    preconditions: [],
  },
  // A ticket's red checks and review findings get fix tries while each makes progress, up to a ceiling
  // of 6 (fix-tries.mjs budgetSpent), in place of the fixed caps, a stalled try escalated by its kind
  // (escalationStep, issue-1924). Pinned on by hand, never trialled, until the replay proof (part 3) lands.
  'progress-budget': {
    layer: 'low-risk', trialled: false,
    mechanism: metric('fix tries and parks per ticket', null),
    trips: [POST_MERGE_REVERT, ownStepError('the pass')],
    code: [code('desk/bin/fix-tries.mjs'), code('desk/bin/diagnose.mjs')],
    preconditions: [],
  },
  // The model of triage's lane call on a Claude coding route, in place of §3b Worker models' high model
  // (`config`), one ticket in five also triaged on that model (triage-lane.mjs). It is a repo's setting,
  // read before a ticket is admitted, so no ticket draws it: `levers decide` alone sets it, never trialled.
  'triage-model': {
    layer: 'low-risk', trialled: false, model: 'triage', values: [MODEL_BASELINE, ...TRIAGE_MODELS], baseline: MODEL_BASELINE,
    mechanism: metric('dollars per lane call', null),
    trips: [POST_MERGE_REVERT],
    code: [code('desk/bin/triage-lane.mjs')],
    preconditions: [],
  },
  // Which model answers triage's semantic checks (admission-model.mjs): `config`, the coding subscription;
  // `paired`, Codex too, both answers recorded; `codex`, Codex in its place. Read from the repo's lever log
  // before a ticket is admitted, so no ticket draws it: set by hand, never trialled, and `codex` is refused
  // until its recorded pairs allow it.
  'admission-model': {
    layer: 'low-risk', trialled: false, values: ['config', 'paired', 'codex'], baseline: 'config',
    mechanism: metric('admission check dollars per ticket', null),
    trips: [POST_MERGE_REVERT],
    code: [code('desk/bin/admission-model.mjs')],
    preconditions: [],
  },
});

// The closed list of reason codes a lever log event may carry (lever-log.mjs refuses any other), each
// with the sentence fragment the Levers page, the digest and desk-q word it from. A trip's code is its
// trip id above in snake_case, a guardrail breach's is `guardrail_` and its key in snake_case.
export const REASON_CODES = Object.freeze({
  adopt_all_conditions: 'every adopt condition held',
  below_min_sample: 'too few tickets on an arm to decide',
  window_tight: 'the usage window was tight, so the audit waited',
  weekly_cap: 'this week\'s audit budget was spent, so the audit waits for next week',
  skipped_preflight_failure: 'a worker that skipped its preflight failed on something the preflight checks',
  stale_wait: 'a ticket waited more than 48 hours after its blocker settled',
  post_merge_revert: 'a ticket on the lever\'s arm was reverted after merging',
  own_step_error: 'the lever\'s own step exited non-zero on an on-arm start',
  guardrail_acceptance: 'acceptance dropped past its margin',
  guardrail_fix_tries_parks: 'fix tries and parks per ticket rose past their margin',
  guardrail_ci_reds: 'CI reds per ticket rose past their margin',
  guardrail_review_p0_p1: 'review P0 and P1 findings per ticket rose past their margin',
  guardrail_post_merge: 'post-merge reverts or red main rose past their margin',
  guardrail_parked_hours: 'parked hours per ticket rose past their margin',
  guardrail_interruptions: 'interruptions per ticket rose past their margin',
  guardrail_codex_p0_p1: 'confirmed P0 and P1 findings per Codex run fell past their margin',
  guardrail_codex_unique_share: 'the Codex seat\'s share of findings only it raised fell past its margin',
  ben_override: 'Ben set it by hand',
  freeze: 'trials were frozen',
  thaw: 'trials were thawed',
  row_change: 'the repo\'s levers row changed',
  assigned_at_admission: 'the ticket was given its arms when it was admitted',
  adopt_conditions_unmet: 'not every adopt condition holds yet',
  no_benefit_max_sample: 'no benefit at maximum sample',
  max_sample_no_adopt: 'the maximum sample was reached without every adopt condition holding',
  change_cooldown: 'the lever changed state in this repo less than 7 days ago',
  holdback_ended: 'the holdback ended with no guardrail breached',
  holdback_running: 'the lever is adopted and its holdback is still running',
  not_evaluated: 'the lever is settled, frozen, overridden or off here, so it is not weighed',
  fp_reset: 'the lever\'s own code changed, so evidence from before the change was dropped',
  recount: 'the evidence already recorded was counted again on the code each ticket ran on',
  recount_review: 'counting the lever\'s evidence again changed it (one turned off) or left a trial under half its tickets, so Ben decides',
  evidence_incomplete: 'some outcomes the evaluation reads weren’t recorded',
  frozen_second_revert: 'the lever was reverted a second time in this repo, so it is frozen there',
  no_figure_yet: 'a guardrail has no figure yet, so the maximum sample holds rather than reverts',
  revert_no_figure: 'the lever was reverted on a guardrail with no figure, so that revert no longer counts',
  revert_held_no_bound: 'a guardrail read worse than its margin but its interval has no upper bound, so the lever is held and Ben decides',
  trip_held: 'a single event tripped the lever, which is not firm enough to turn it off, so it is held and Ben decides',
  audit_recorded: 'a blind audit of a merged PR was recorded',
  audit_p0: 'a blind audit found a P0 in a merged PR drawn on for the lever',
  audit_p0_held: 'a blind audit found a P0 in a merged PR drawn on for the lever, too few to turn it off, so its trial is at its smallest share',
  sonnet_miss: 'a reviewer run on both models confirmed a P0 or P1 on Opus that its Sonnet run missed',
  replay_recorded: 'a reviewer\'s replay on Opus and Sonnet was recorded',
  ben_approved: 'Ben approved running the reviewers whose replay passed on Sonnet',
  state_unreadable: 'the repo\'s lever log could not be read, so its tickets cannot be assigned arms',
  codex_dead_seats: 'more than 20% of the last 10 codex calls on its tickets died',
  ramp_clean: 'its tickets so far ran with no hard trip, so it reaches more tickets',
  audit_missing: 'no blind audit has been recorded in this repo yet',
  audits_pending: 'blind audits are due and not yet recorded',
  shadow_rounds_short: 'too few of its arm\'s review rounds have run its dropped seats in shadow to judge what they would miss',
  value_missing: 'a lever with more than two arms is kept or set by hand with no value of its own recorded, so its tickets cannot be assigned arms',
  pair_revert_no_figure: 'the pair trial was ended on a guardrail with no figure, so that end no longer counts',
  held_for_harm: 'a signal crossed its sequential test\'s boundary, so the lever is held for harm and Ben decides',
  arm_stopped_for_harm: 'a signal crossed its sequential test\'s boundary on one arm, so that arm alone is stopped and the others keep drawing',
  arm_cleared: 'Ben cleared an arm\'s stop, so it draws again',
  arms_all_stopped: 'every arm but the baseline is stopped for harm, so its tickets run on the baseline and Ben decides',
  arm_model_unproven: 'too few of an arm\'s starts are proven to have run the model it assigned, so the arms cannot be judged',
  arm_launch_mismatch: 'more than 10% of an arm\'s worker starts launched at another effort or model than the arm gave them, so the arms cannot be judged',
  lane_differences: 'its model chose another lane than the usual one on too many of the tickets both triaged, so triage is back on the usual model until Ben decides',
  instrument_trial_open: 'a worker model lever\'s trial is open in the repo, so a finder lever does not adopt until it adopts or stops',
});

// The wording for a reason code, or null for a code not in the list.
export const reasonWording = (code) => (Object.hasOwn(REASON_CODES, code) ? REASON_CODES[code] : null);

// The needs-you item's text for repo `repo`, whose lever log stops its tickets being assigned arms
// because of `why`: written by the assignment (levers-auto.mjs), and shown by the levers view when
// the log cannot be read as far as that item.
export const unassignableText = (repo, why) => `${repo} cannot be assigned trial arms: ${why}; tickets get the levers row's named levers alone until it is fixed`;

export class LeverRegistryError extends Error {}

// A valued lever's arm name: one word, as DESK_LEVER_VALUES carries it (`+` joins two, as
// `narrow+small`), and none of the names the on/off arms and the holdback use.
const VALUE = /^[a-z0-9][a-z0-9.+_-]*$/;
// A worker model lever may also name an endpoint model, `<provider>/<model>` (bench-gate.mjs).
const ENDPOINT_VALUE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const RESERVED_ARMS = Object.freeze(['on', 'off', 'adopted', 'holdback']);
// A valued lever's `values` and `baseline`, checked: {} for a lever with neither.
function valuesOf(name, e) {
  if (!('values' in e) && !('baseline' in e)) return {};
  const bad = (why) => new LeverRegistryError(`lever-registry: lever "${name}" ${why}`);
  const v = e.values;
  if (!Array.isArray(v) || v.length < 2 || new Set(v).size !== v.length) throw bad('has "values" that are not two or more distinct arm names');
  // An endpoint (non-Claude) model runs only where the worker-model lever starts a worker on it.
  const endpoint = e.model !== 'worker' && v.find((x) => typeof x === 'string' && ENDPOINT_VALUE.test(x));
  if (endpoint) throw bad(`has value "${endpoint}", an endpoint model; only the worker-model lever runs on an endpoint, and ${name} runs on Claude alone`);
  const word = (x) => VALUE.test(x) || (e.model === 'worker' && ENDPOINT_VALUE.test(x));
  const wrong = v.find((x) => typeof x !== 'string' || !word(x) || RESERVED_ARMS.includes(x));
  if (wrong !== undefined) throw bad(`has value "${wrong}"; want a lower-case word other than ${RESERVED_ARMS.join(', ')}`);
  if (!v.includes(e.baseline)) throw bad(`has baseline "${e.baseline}"; want one of its values (${v.join(', ')})`);
  if ('model' in e) {
    if (e.baseline !== MODEL_BASELINE) throw bad(`has model "${e.model}" and baseline "${e.baseline}"; a model lever's baseline is ${MODEL_BASELINE}`);
    const alias = e.model === 'finder' && v.find((x) => ![MODEL_BASELINE, LIGHT_VALUE].includes(x) && !ALIAS.test(x));
    if (alias) throw bad(`has finder model "${alias}"; want an Agent tool alias`);
  }
  const onValue = (x) => typeof x === 'string' && x !== e.baseline && v.includes(x);
  if ('named_only' in e && !(Array.isArray(e.named_only) && e.named_only.length && e.named_only.every(onValue) && v.some((x) => onValue(x) && !e.named_only.includes(x)))) throw bad('has "named_only" that is not a list of some of its values but the baseline');
  if ('row_value' in e && !onValue(e.row_value)) throw bad(`has row_value "${e.row_value}"; want one of its values but the baseline`);
  if ('row_set' in e && !(e.row_set === true && !('row_value' in e))) throw bad(`has row_set "${e.row_set}"; want true on a lever with no row_value, or no row_set key`);
  if ('after_evaluation' in e) {
    const a = e.after_evaluation;
    if (!Array.isArray(a) || !a.length || !a.every(onValue)) throw bad('has "after_evaluation" that is not a list of its values but the baseline');
    if (e.layer !== 'low-risk') throw bad('has "after_evaluation", which only the low-risk block draw reads');
    if (!v.some((x) => onValue(x) && !a.includes(x))) throw bad('has "after_evaluation" naming every value but the baseline, so none could be drawn before an evaluation');
  }
  return { values: Object.freeze([...v]), baseline: e.baseline, ...('row_value' in e ? { row_value: e.row_value } : {}), ...(e.row_set ? { row_set: true } : {}),
    ...('named_only' in e ? { named_only: Object.freeze([...e.named_only]) } : {}),
    ...('after_evaluation' in e ? { after_evaluation: Object.freeze([...e.after_evaluation]) } : {}) };
}

// The shared guardrails, with a lever's own beside them: each a metric and a rate-ratio margin, under a
// key the shared ones do not use. The margin is `max_rate_ratio` (above 0) where more is worse, or
// `min_rate_ratio` (between 0 and 1) where less is worse, never both.
const ratioMargin = (m) => (m && 'max_rate_ratio' in m) !== (m && 'min_rate_ratio' in m)
  && ('max_rate_ratio' in m ? m.max_rate_ratio > 0 : m.min_rate_ratio > 0 && m.min_rate_ratio < 1);
function ownGuardrails(name, e) {
  const shared = e.stage === 7 ? Object.freeze({ ...GUARDRAILS, redo: REDO_GUARDRAIL }) : GUARDRAILS;
  if (!('guardrails' in e)) return shared;
  const bad = (why) => new LeverRegistryError(`lever-registry: lever "${name}" ${why}`);
  const own = e.guardrails;
  if (!own || typeof own !== 'object' || Array.isArray(own) || !Object.keys(own).length) throw bad('has "guardrails" that are not an object of its own guardrails');
  for (const [k, g] of Object.entries(own)) {
    if (Object.hasOwn(shared, k)) throw bad(`has guardrail "${k}", which is a shared one`);
    if (!g?.metric || !ratioMargin(g.margin)) throw bad(`has guardrail "${k}" with no metric or rate-ratio margin`);
  }
  return Object.freeze({ ...shared, ...Object.fromEntries(Object.entries(own).map(([k, g]) => [k, Object.freeze({ metric: g.metric, margin: Object.freeze({ ...g.margin }) })])) });
}

// A lever's band scope and fixed share, checked: {} for a lever with neither. `bands` names the bands
// (BANDS) whose tickets alone draw it; `share` is the share of those it is drawn on for, in place of its
// layer's ramp or on share, never above MAX_SHARE. Only a layer with an in-flight cap (quality-risk or
// factorial) takes either, and the cap still applies.
function scopeOf(name, e) {
  if (!('bands' in e) && !('share' in e)) return {};
  const bad = (why) => new LeverRegistryError(`lever-registry: lever "${name}" ${why}`);
  if (!Number.isFinite(RAMPS[e.layer].cap)) throw bad(`is ${e.layer} and declares a band scope or share; only a quality-risk or factorial lever takes one`);
  const out = {};
  if ('bands' in e) {
    if (!Array.isArray(e.bands) || !e.bands.length || e.bands.some((b) => !BANDS.includes(b)) || new Set(e.bands).size !== e.bands.length) throw bad(`has "bands" that are not distinct bands from ${BANDS.join(', ')}`);
    out.bands = Object.freeze([...e.bands]);
  }
  if ('share' in e) {
    if (!(typeof e.share === 'number' && e.share > 0)) throw bad(`has share "${e.share}"; want a share above 0 and at most ${MAX_SHARE}`);
    if (e.share > MAX_SHARE) throw bad(`has share ${e.share}, above ${MAX_SHARE}: its off arm would be the smaller`);
    out.share = e.share;
  }
  return out;
}

// Every entry, checked and frozen, with its layer's ramp and the shared guardrails filled in. Throws
// LeverRegistryError naming the first lever and key that is missing or malformed, and naming every
// lever in `names` with no entry or every entry not in `names`.
export function loadRegistry(entries = ENTRIES, names = LEVERS) {
  const declared = Object.keys(entries ?? {});
  const undeclared = names.filter((n) => !declared.includes(n));
  if (undeclared.length) throw new LeverRegistryError(`lever-registry: no entry for ${undeclared.map((n) => `"${n}"`).join(', ')}, which desk-env knows as a lever`);
  const unknown = declared.filter((n) => !names.includes(n));
  if (unknown.length) throw new LeverRegistryError(`lever-registry: entry ${unknown.map((n) => `"${n}"`).join(', ')} is not a lever desk-env knows (add it to LEVERS in desk-env.mjs)`);
  const out = {};
  for (const [name, e] of Object.entries(entries ?? {})) {
    const missing = (key) => new LeverRegistryError(`lever-registry: lever "${name}" is missing "${key}"`);
    if (!e || typeof e !== 'object') throw missing('layer');
    if (!LAYERS.includes(e.layer)) throw e.layer == null ? missing('layer') : new LeverRegistryError(`lever-registry: lever "${name}" has layer "${e.layer}"; want ${LAYERS.slice(0, -1).join(', ')} or ${LAYERS.at(-1)}`);
    if (!e.mechanism || typeof e.mechanism !== 'object') throw missing('mechanism');
    if (!e.mechanism.metric) throw missing('mechanism.metric');
    if (!('minimum' in e.mechanism)) throw missing('mechanism.minimum');
    if (!Array.isArray(e.code) || !e.code.length || e.code.some((c) => !c?.path)) throw missing('code');
    for (const key of ['trips', 'preconditions']) if (!Array.isArray(e[key])) throw missing(key);
    if (typeof e.trialled !== 'boolean') throw missing('trialled');
    if ('model' in e && !MODEL_KINDS.includes(e.model)) throw new LeverRegistryError(`lever-registry: lever "${name}" has model "${e.model}"; want ${MODEL_KINDS.slice(0, -1).join(', ')} or ${MODEL_KINDS.at(-1)}`);
    if ('model' in e && !('values' in e)) throw missing('values');
    if ('rows' in e && !(typeof e.rows === 'string' && e.rows)) throw missing('rows');
    if ('stage' in e && !(Number.isInteger(e.stage) && e.stage >= 0 && e.stage <= 9)) throw new LeverRegistryError(`lever-registry: lever "${name}" has stage "${e.stage}"; want a desk-ticket stage from 0 to 9`);
    const scope = scopeOf(name, e);
    if ('same_model' in e && !(e.same_model === true && 'values' in e && !('model' in e))) throw new LeverRegistryError(`lever-registry: lever "${name}" has same_model "${e.same_model}"; want true on a valued lever that is no model lever, or no same_model key`);
    if ('shadow' in e && e.shadow !== true) throw new LeverRegistryError(`lever-registry: lever "${name}" has shadow "${e.shadow}"; want true, or no shadow key`);
    const shadow = e.shadow === true || e.model === 'finder';
    if ('shadow_rounds' in e && !(shadow && Number.isInteger(e.shadow_rounds) && e.shadow_rounds > 0)) throw new LeverRegistryError(`lever-registry: lever "${name}" has shadow_rounds "${e.shadow_rounds}"; want a whole number above 0 on a lever judged on its shadow sample`);
    out[name] = Object.freeze({
      name, layer: e.layer, trialled: e.trialled, ...('model' in e ? { model: e.model } : {}), ...('stage' in e ? { stage: e.stage } : {}), ...(shadow ? { shadow: SHADOW_MISSES } : {}),
      ...(e.same_model ? { same_model: true } : {}), ...(e.review ? { review: true } : {}),
      ...('shadow_rounds' in e ? { shadow_rounds: e.shadow_rounds } : {}), ...valuesOf(name, e), mechanism: Object.freeze({ ...e.mechanism }),
      ...('rows' in e ? { rows: e.rows } : {}), guardrails: ownGuardrails(name, e), trips: Object.freeze([...e.trips]), code: Object.freeze([...e.code]),
      ramp: RAMPS[e.layer], ...scope, preconditions: Object.freeze([...e.preconditions]),
    });
  }
  return Object.freeze(out);
}

export const REGISTRY = loadRegistry();
// A repo's daily evaluation rows (levers-evaluate.mjs), in its state folder ~/.desk-autopilot/<slug>/.
export const evalsFile = (state) => join(state, 'lever-evals.jsonl');
// The rows that weigh nothing: a lever off, settled or set by hand here, or a log that cannot be read.
const UNWEIGHED = Object.freeze(['not_evaluated', 'state_unreadable']);
// Whether `lever` has an evaluation on record among `rows` (a repo's lever-evals.jsonl rows): one that
// weighed it, not one that only said why it was not weighed.
export const evaluatedIn = (rows, lever) => (rows ?? []).some((r) => r?.lever === lever && !UNWEIGHED.includes(r.reason_code));
// The same, read from repo state folder `state`; a file that cannot be read holds no evaluation.
export function leverEvaluated(state, lever) {
  let text = '';
  try { text = readFileSync(evalsFile(state), 'utf8'); } catch { return false; }
  const rows = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { rows.push(JSON.parse(l)); } catch { /* a torn line */ }
  }
  return evaluatedIn(rows, lever);
}
// The values of registry lever `l` held back from the draw, given whether it has an evaluation on
// record, and the reason the lever shows for them: { values, why } | null.
export function heldValues(l, evaluated) {
  const values = evaluated ? [] : [...(l?.after_evaluation ?? [])];
  return values.length ? { values, why: `${values.join(', ')} ${values.length === 1 ? 'is' : 'are'} not drawn until ${l.name} has an evaluation on record in this repo` } : null;
}
export const lever = (name, registry = REGISTRY) => registry[name] ?? null;
// Whether a registry lever has more than two arms, each a value.
export const isValued = (l) => Array.isArray(l?.values);
// Whether registry lever `l` stops a harmed arm alone on trial (levers-auto.mjs armStops), rather than
// holding the whole lever: a worker model lever with more than two arms.
export const stopsArms = (l) => l?.model === 'worker' && isValued(l);
// Whether registry lever `l` moves the model of one stage's start alone.
export const startScoped = (l) => !!l?.model && l.stage != null;
// Whether a ticket's trial arm `arm` for registry lever `l` (undefined for a pair key) is its on arm:
// `on`, or for a lever with more than two arms any of its values but the baseline; and its off arm:
// `off`, or the baseline. A pin or event from when a valued lever had two arms names `on` or `off`,
// which read as config-schema.mjs `MODEL_LEGACY_ON` says.
const valueOf = (l, arm) => legacyModelValue(l.name, arm);
export const armOn = (l, arm) => (isValued(l) ? valueOf(l, arm) !== l.baseline && l.values.includes(valueOf(l, arm)) : arm === 'on');
export const armOff = (l, arm) => (isValued(l) ? valueOf(l, arm) === l.baseline : arm === 'off');
// Whether a ticket of triage size `size` (null when unsized) is in lever `l`'s bands: always, for a
// lever with no band scope.
export const inBand = (l, size) => !l?.bands || l.bands.includes(size ?? 'unsized');
// The choices `levers decide` takes for a lever: off or trial, or a lever with more than two arms'
// values but any `named_only`, and trial where it is trialled.
export const decideChoices = (name, registry = REGISTRY) => (isValued(registry[name]) ? [...trialValues(registry[name]), ...(registry[name].trialled ? ['trial'] : [])] : ['off', 'trial']);
// The choices it takes for an ended pair trial (levers.mjs decidePair): off leaves it ended, trial tests it again.
export const PAIR_CHOICES = Object.freeze(['off', 'trial']);

// The arms a levers row names for each valued lever's trial (`trial:<lever>=<arm>[,<arm>]`, desk-env
// leverStates `arms`), checked: the trial draws the lever's baseline and those arms alone. A row naming
// a value the lever does not have, or arms of a lever with none, is refused, and that lever reads as
// off (`states`, its `trial` dropped). One naming the very values the trial draws with none named draws so.
//   -> { states, trial, arms: { <lever>: [arm but the baseline] }, refused: { <lever>: message } }
export function trialArms({ states = {}, trial = [], arms = {} } = {}, registry = REGISTRY) {
  const out = { arms: {}, refused: {} };
  for (const [name, named] of Object.entries(arms ?? {})) {
    const l = registry[name];
    if (!l) continue;
    const row = `trial:${name}=${named.join(',')}`;
    if (!isValued(l)) { out.refused[name] = `${row} names arms, but ${name} has none, only on and off; ${name} reads as off`; continue; }
    const others = l.values.filter((v) => v !== l.baseline);
    const bad = named.filter((v) => !l.values.includes(v));
    const drawn = others.filter((v) => named.includes(v));
    if (bad.length || !drawn.length) {
      out.refused[name] = `${row} names ${bad.length ? `${bad.join(', ')}, not ${bad.length === 1 ? 'one' : 'any'} of ${name}'s values` : `no value of ${name}'s but its baseline`} (${others.join(', ')}, beside its baseline ${l.baseline}); ${name} reads as off`;
      continue;
    }
    if (drawn.join() !== trialValues(l).filter((v) => v !== l.baseline).join()) out.arms[name] = drawn;
  }
  const off = Object.keys(out.refused);
  return { states: Object.fromEntries(Object.entries(states ?? {}).map(([n, s]) => [n, off.includes(n) ? 'off' : s])), trial: (trial ?? []).filter((n) => !off.includes(n)), ...out };
}
// The values a valued lever's trial draws: its values but any `named_only`, or with arms named (trialArms)
// its baseline and those.
export const trialValues = (l, arms) => l.values.filter((v) => (arms?.length ? v === l.baseline || arms.includes(v) : !l.named_only?.includes(v)));

// Whether lever `l`, in `state` in a repo whose levers row leaves it to `auto`, is eligible for a trial
// but draws no ticket: a quality-risk lever on trial that the row's `trial:` names (`trial`) leave out.
// With `trial` unset, every lever on trial counts as named.
export const notDrawing = (l, state, trial) => l?.layer === 'quality-risk' && state === 'trial' && Array.isArray(trial) && !trial.includes(l.name);
export const NOT_DRAWING = 'eligible, not drawing';
// What a lever draws in a repo, as desk-env levers and the Levers page word it, or null with nothing to
// add. `arms` is the arms the row names for its trial (trialArms).
export const drawWords = (l, { state, trial, arms } = {}) => (notDrawing(l, state, trial) ? NOT_DRAWING : arms?.length ? `drawing ${trialValues(l, arms).join(' and ')}` : null);
// A lever's state as desk-env levers prints it: `auto` resolves a lever the registry has not trialled
// to off (levers-auto.mjs leverStatesIn), so it prints as that, with how to turn it on; one
// the row can give no value prints the value `levers decide` set (`value`), or that it sets it.
export const stateWord = (l, state, value = null) => (state !== 'auto' || !l || l.trialled ? state
  : !isValued(l) || l.row_value || l.row_set ? 'off (pin to enable)'
    : value && value !== l.baseline ? `${value}, set by hand` : 'set with levers decide');

// Which levers in a repo's levers row (its items, read as desk-env's parseLevers reads them) may be
// trialled: the ones the registry declares. Every other name is refused, and `message` names each
// one; it is null when nothing is refused.
//   -> { ok: [name], refused: [name], message }
export function trialable(items, registry = REGISTRY) {
  const { on, unknown } = parseLevers(items);
  const all = [...on, ...unknown];
  const ok = all.filter((n) => Object.hasOwn(registry, n));
  const refused = all.filter((n) => !Object.hasOwn(registry, n));
  const message = refused.length ? `lever-registry: refusing to trial ${refused.map((n) => `"${n}"`).join(', ')}: not declared in the lever registry (declared: ${Object.keys(registry).join(', ')})` : null;
  return { ok, refused, message };
}

// The config values the preconditions read, from this repo's config; `repoValuesOf` reads another
// repo's (the levers view). `worker-finder-model` is §3b Worker models' `finder=`, `none` when unset,
// and null when the row cannot be read (a malformed row holds spawns on its own).
const finderOf = (read) => { try { return read().finder ?? 'none'; } catch { return null; } };
// `worker-model` is its standard model, null when unreadable.
const standardOf = (read) => { try { return read().standard; } catch { return null; } };
// `worker-text-model` is the model its Stage 7 starts run on: `text=`, else its tier's, named where either
// tier is one the text-model lever tries; null when unreadable.
const textOf = (read) => {
  try { const m = read(); return m.text ?? [m.standard, m.high].find((x) => TEXT_MODELS.includes(x)) ?? m.high; } catch { return null; }
};
// `ledger` is `on` where the Phase 0 levers row names the ledger lever, as the ledger's writers read it
// (queue-ledger.mjs ledgerOn), else `off`; null when the row cannot be read.
const ledgerOf = (read) => { try { return parseLevers(read()).on.includes('ledger') ? 'on' : 'off'; } catch { return null; } };
// `local-share` is the share of a `cloud local=<n>%` Worker location, 0 without one.
export const repoValues = () => ({ 'worker-location': workerLocation(), 'local-share': workerLocalShare(), 'worker-finder-model': finderOf(workerModels), 'worker-model': standardOf(workerModels), 'worker-text-model': textOf(workerModels), ledger: ledgerOf(() => configValues('levers')) });
export function repoValuesOf(slug, root) {
  const raw = (id) => repoConfigValue(slug, id, root) ?? ROWS.find((e) => e.id === id).default;
  let location = null;
  let share = 0;
  try { location = parseWorkerLocation(raw('worker-location')); share = parseLocalShare(raw('worker-location')); } catch { /* unreadable: left null */ }
  const models = () => parseWorkerModels(raw('worker-models'));
  return { 'worker-location': location, 'local-share': share, 'worker-finder-model': finderOf(models), 'worker-model': standardOf(models), 'worker-text-model': textOf(models), ledger: ledgerOf(() => repoConfigValues(slug, 'levers', root)) };
}

// Where install.sh puts a registry code path: `desk/<rest>` under DESK_HOME, `skills/<rest>` under the
// skills folder, anything else (`hooks/…`) under ~/.claude.
export const installedPath = (path) => (path.startsWith('desk/') ? join(deskHome(), path.slice(5))
  : path.startsWith('skills/') ? join(skillsDir(), path.slice(7)) : join(HOME, '.claude', path));

// A code entry's part is marked in its file by a comment line naming `lever-part: <part> start` and one
// naming `lever-part: <part> end`, in the file's own comment syntax. A file may mark a part in more than
// one place: its text is every marked block's lines, in order, without the marker lines (any part's).
const MARKER = /lever-part:\s+(.+?)\s+(start|end)\s*(?:\*\/)?\s*$/;
// The part's blocks, each an array of lines, or null where its markers are missing, unpaired or nested.
export function partBlocks(text, part) {
  const blocks = [];
  let open = null;
  for (const line of String(text).split('\n')) {
    const m = MARKER.exec(line);
    if (m && m[1] === part) {
      if ((m[2] === 'start') === (open != null)) return null;
      if (m[2] === 'start') open = [];
      else { blocks.push(open); open = null; }
    } else if (open && !m) open.push(line);
  }
  return open || !blocks.length ? null : blocks;
}
export const partText = (blocks) => blocks.map((b) => b.join('\n')).join('\n');
export const partOf = (text, part) => { const b = partBlocks(text, part); return b ? partText(b) : null; };

// A whole file's bytes added to a lever's hash `h`, as every fingerprint was taken before parts were.
export const hashWhole = (h, path, body) => h.update(`${path}\0${body.length}\0`).update(body);
// A declared part's text added to a lever's hash `h`, as fingerprints are taken since parts.
export const hashPart = (h, path, part, text) => h.update(`${path}\0${part}\0${Buffer.byteLength(text)}\0`).update(text);

// One lever's hash over its `code` entries in registry order: a whole file's bytes, or a part's text
// alone, so an edit outside a declared part leaves it unchanged. `read(path)` gives a file's bytes (null
// when it cannot be read). A file that cannot be read is left out of the hash; a part that cannot be
// found makes the lever null, never a hash of the whole file. Either is named in `missing`.
//   -> { fp: hex | null, missing: [path] }
export function codeFingerprint(code, read) {
  const h = createHash('sha256');
  const missing = [];
  let hashed = 0;
  let lost = false;
  for (const c of code) {
    const body = read(c.path);
    if (body == null) { missing.push(c.path); if (c.part) lost = true; continue; }
    if (c.part) {
      const text = partOf(body.toString('utf8'), c.part);
      if (text == null) { missing.push(c.path); lost = true; continue; }
      hashPart(h, c.path, c.part, text);
    } else hashWhole(h, c.path, body);
    hashed++;
  }
  return { fp: lost || !hashed ? null : h.digest('hex').slice(0, 16), missing };
}

// A hash per lever of the installed copies of the code it declares (codeFingerprint), so evidence from
// before a lever's own code changed can be told from evidence after.
//   -> { fp: { <lever>: hex | null }, missing: [path] }
export function leverFingerprints(registry = REGISTRY, resolve = installedPath) {
  const fp = {};
  const missing = [];
  const read = (path) => { try { return readFileSync(resolve(path)); } catch { return null; } };
  for (const [name, l] of Object.entries(registry)) {
    const r = codeFingerprint(l.code, read);
    fp[name] = r.fp;
    for (const p of r.missing) if (!missing.includes(p)) missing.push(p);
  }
  return { fp, missing };
}

// Whether a lever is eligible in a repo, given its config values (repoValues() for this one). A lever
// the registry does not declare is never eligible. A precondition holds where the value is its `want`,
// or, for one declaring `not` instead (a value or a list of them), where the value is none of `not`.
//   -> { eligible, reasons: [text], failed: [precondition], notes: [text] }
const notOf = (p) => [p.not].flat();
export function preconditions(name, values = repoValues(), registry = REGISTRY) {
  const l = registry[name];
  if (!l) return { eligible: false, reasons: [`"${name}" is not declared in the lever registry`], failed: [] };
  const byShare = l.preconditions.filter((p) => localShareMeets(p, values));
  const failed = l.preconditions.filter((p) => !byShare.includes(p) && ('not' in p ? notOf(p).includes(values?.[p.id]) : values?.[p.id] !== p.want));
  const reasons = failed.map((p) => ('not' in p ? `${name} is ineligible: config "${p.id}" is already ${values?.[p.id]} (${p.why})`
    : `${name} is ineligible: config "${p.id}" is ${values?.[p.id] ?? 'unset'}, want ${p.want} (${p.why})`));
  return { eligible: reasons.length === 0, reasons, failed, notes: byShare.length && !reasons.length ? [LOCAL_SHARE_ONLY] : [] };
}
// A lever needing local workers is eligible in a repo whose Worker location keeps a local share
// (`cloud local=<n>%`), for the tickets that run here only: levers-auto.mjs draws it for those alone.
export const LOCAL_SHARE_ONLY = 'local share only';
const localShareMeets = (p, values) => p.id === 'worker-location' && p.want === 'local'
  && values?.['worker-location'] === 'cloud' && values?.['local-share'] > 0;
