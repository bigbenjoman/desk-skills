// Coding models run on a computer of the person's own: what one is assessed on, and the contract an
// adapter to its inference host must keep. It is offline. Only an adapter marked `synthetic` is ever
// called, so nothing here opens a connection, starts a model or turns a local route on, and
// model-router.mjs keeps every local route out of both its arms.
//
// The assessment (localVerdict) is of one measured run (models-store.mjs RUN) against LOCAL.
//
// A simulated job reserves twice (worker-cap.mjs jobReservations): on the computer running its worker
// and on the inference host. A book holds both, as plain JSON:
//   { v: 1, epoch, pools: { worker, inference }, jobs: { <id>: { epoch, host_key, state, holds: { worker, inference } } } }
// A hold is a reservation, or null once released. `state` is `reserved` (nothing sent but `identify`),
// `starting`, `running`, `stopping`, `stopped`, or `uncertain`: the host may still be running it, so its
// inference hold stays until the host says that epoch has stopped. No time that passes releases one,
// and recovery never starts a job.
//
// An adapter is { synthetic: true, timeout_ms?, call(command, body) -> reply }. It takes the commands in
// COMMANDS, with those fields and no others: never a shell line, a path or a ticket's key. Every reply
// carries the `host_key` the host showed on that connection and the `epoch` it answers for; one with
// another key or epoch, or none in time, is no answer. A host that has answered `stopped` for an epoch
// must refuse a start of it that arrives later.
//
//   node local-inference.mjs assess <run.json>         one run's verdict: { observation, scored }, `scored` whether
//                                                      its model has a coding score
//   node local-inference.mjs simulate <scenario.json>  { worker, host, steps } played on a made-up host (playScenario)
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { NO_LICENCE } from './models-catalogue.mjs';
import { isFable, isObject, site, text } from './models-common.mjs';
import { jobReservations, reservationWhy } from './worker-cap.mjs';

// ---- the assessment ------------------------------------------------------------------------------------
export const LOCAL = { agents: 8, memory_gb: 256, min_tokens_per_second: 20 };
export const sourceOf = (o) => ({ site: site(o.source.url), licence: o.source.licence, attribution: o.source.attribution ?? null });

// The memory of the Mac a run's `host` names, in GB, or null where it gives none.
export const hostMemory = (host) => Number(/(\d+) GB\b/.exec(host ?? '')?.[1]) || null;

// One local run's verdict. A test with more agents than asked for gives the most each of the fewer could
// have, which can show it too slow and never that it passes, and its context counts for their share alone;
// one with fewer shows nothing. A run that does not name its build, its context per agent and its source
// never passes. `size` is the observation that gives its build's published size, where the run itself does not.
export function localVerdict(o, scored, size = null) {
  const { agents, build, context_per_agent, host } = o.run, sized = o.run.weights_gb == null ? size : o;
  const weights_gb = sized?.run.weights_gb ?? null;
  const context_gb = o.run.context_gb != null && agents > LOCAL.agents ? o.run.context_gb * LOCAL.agents / agents : o.run.context_gb;
  const memory = weights_gb == null ? null : weights_gb + (context_gb ?? 0);
  const total = o.value, source = sourceOf(o);
  const each = total != null && agents >= LOCAL.agents ? total / LOCAL.agents : null;
  const fast = each != null && agents === LOCAL.agents && each >= LOCAL.min_tokens_per_second;
  const named = build != null && context_per_agent != null && source.site != null;
  const verdict = memory > LOCAL.memory_gb ? 'too_big'
    : each != null && each < LOCAL.min_tokens_per_second ? 'too_slow'
      : !fast ? 'not_tested'
        : !scored ? 'fast_no_score' : weights_gb == null || context_gb == null || !named ? 'not_tested' : 'passes';
  return { verdict, memory_gb: memory, weights_gb, context_gb, total_tokens_per_second: total, tokens_per_second_each: each, at_most: each != null && agents > LOCAL.agents,
    tested_agents: total == null ? null : agents, context_per_agent, build, host, host_gb: hostMemory(host), as_of: o.as_of, source, size_source: weights_gb == null ? null : sourceOf(sized) };
}

// ---- a local route's own facts -------------------------------------------------------------------------
// Where a prompt sent to the host may go. Any other boundary is not known to be safe.
const BOUNDARIES = ['owner-network'];
const HOST_KEY = /^SHA256:[A-Za-z0-9+/]{43}$/;
// Why nothing may be sent to the route `local` describes ({ licence, host, host_key, boundary }), none
// where its weights' licence, its host's pinned key and its data boundary are all known.
export function localProblems(local) {
  return [
    ...(text(local?.licence) && !NO_LICENCE.test(local.licence) ? [] : ['licence_unknown']),
    ...(text(local?.host) && HOST_KEY.test(local.host_key ?? '') ? [] : ['host_unpinned']),
    ...(BOUNDARIES.includes(local?.boundary) ? [] : ['boundary_unknown']),
  ];
}

// ---- the adapter contract ------------------------------------------------------------------------------
const COMMANDS = { identify: ['epoch'], start: ['epoch', 'model', 'context_tokens', 'prompt'], observe: ['epoch'], stop: ['epoch'] };
const TIMEOUT_MS = 5000;

// The host's answer to `command` for `job`, or null where there is none to trust.
async function ask(adapter, job, command, facts = {}) {
  const all = { ...facts, epoch: job.epoch };
  const body = Object.fromEntries(COMMANDS[command].map((k) => [k, all[k]]));
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(resolve, adapter.timeout_ms ?? TIMEOUT_MS, null); });
    const reply = await Promise.race([adapter.call(command, body), late]);
    return isObject(reply) && reply.host_key === job.host_key && reply.epoch === job.epoch ? reply : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

// ---- the book ------------------------------------------------------------------------------------------
// A book for one worker computer ({ host, slots, memory_gb }) and one inference host ({ host, slots,
// memory_gb, weights_gb }), whose memory for contexts is what the one copy of the weights leaves.
export function newBook({ worker, host }) {
  const free = Number.isFinite(host.memory_gb) && Number.isFinite(host.weights_gb) ? host.memory_gb - host.weights_gb : null;
  return { v: 1, epoch: 0, pools: { worker: { on: worker.host, slots: worker.slots, memory_gb: worker.memory_gb }, inference: { on: host.host, slots: host.slots, memory_gb: free } }, jobs: {} };
}
// A saved book, for a process that did not make those calls itself: every job still holding a place on the
// host is uncertain. One that cannot be read throws, as an empty book would free what the saved one held.
export function restoreBook(saved) {
  const book = JSON.parse(saved);
  if (book?.v !== 1 || !Number.isSafeInteger(book.epoch) || !isObject(book.pools) || !isObject(book.jobs)) throw new Error('local-inference: the saved book cannot be read, so nothing it held is released');
  for (const job of Object.values(book.jobs)) if (job.holds.inference) job.state = 'uncertain';
  return book;
}
const holding = (job) => !!(job?.holds.worker || job?.holds.inference);
const heldOn = (book, side) => Object.values(book.jobs).map((j) => j.holds[side]).filter(Boolean);
const said = (id, job) => ({ id, state: job.state, worker_held: !!job.holds.worker, inference_held: !!job.holds.inference });

// Settles `job`'s inference hold by the host's answer: released only once it says the epoch has stopped.
function settle(job, reply) {
  if (reply?.state === 'stopped') Object.assign(job, { state: 'stopped', holds: { ...job.holds, inference: null } });
  else if (job.holds.inference) job.state = 'uncertain';
}

// Reserves job `id`'s two places, checks the host is the one pinned, then starts it there.
//   job: { id, model, local, worker_gb, context_gb, context_tokens, prompt }
//   -> { id, state, worker_held, inference_held } | { id, refused: [why] }, where this start holds nothing
//      and none of the job was sent, bar a `cancelled` one, whose places are the cancel's to settle
export async function startJob(book, { id, model, local, worker_gb, context_gb, context_tokens, prompt }, adapter) {
  const { worker, inference } = book.pools;
  const no = (...refused) => ({ id, refused });
  if (adapter.synthetic !== true) return no('local_inactive');
  if (isFable(model)) return no('prohibited_model');
  const problems = localProblems(local);
  if (problems.length) return no(...problems);
  if (holding(book.jobs[id])) return no('already_held');
  if (local.host !== inference.on) return no('another_host');
  if (worker.on === inference.on) return no('shared_host');
  const want = jobReservations({ worker: { host: worker.on, memory_gb: worker_gb }, inference: { host: inference.on, memory_gb: context_gb } });
  const full = ['worker', 'inference'].map((side) => [side, reservationWhy(want[side], book.pools[side], heldOn(book, side))]).filter(([, why]) => why);
  if (full.length) return no(...full.map(([side, why]) => `${side}_${why}`));

  // Both places are taken before the first wait, so two starts never share one.
  const job = { epoch: ++book.epoch, host_key: local.host_key, state: 'reserved', holds: want };
  book.jobs[id] = job;
  const known = await ask(adapter, job, 'identify');
  if (job.state !== 'reserved') return no('cancelled');
  if (!known) { Object.assign(job, { state: 'stopped', holds: { worker: null, inference: null } }); return no('host_unverified'); }
  job.state = 'starting';
  const reply = await ask(adapter, job, 'start', { model, context_tokens, prompt });
  // A cancel that came while the start was out has its own answer, which this one never overrides.
  if (job.state !== 'starting') return no('cancelled');
  if (reply?.state === 'running') job.state = 'running'; else settle(job, reply);
  return said(id, job);
}

// Cancels job `id`. Its worker's place is released once the caller has seen that worker exit
// (`workerExited`), its inference place once the host says so.
export async function cancelJob(book, id, adapter, { workerExited = false } = {}) {
  const job = book.jobs[id];
  if (!holding(job)) return { id, state: 'absent' };
  if (job.state === 'reserved') { Object.assign(job, { state: 'stopped', holds: { worker: null, inference: null } }); return said(id, job); }
  if (workerExited) job.holds.worker = null;
  if (job.holds.inference) { job.state = 'stopping'; settle(job, await ask(adapter, job, 'stop')); }
  return said(id, job);
}

// Asks the host about every uncertain job, and releases those it says have stopped. One it says is still
// running stays uncertain until a person cancels it. `workersExited` names the jobs whose worker is seen to be gone.
export async function recoverBook(book, adapter, { workersExited = [] } = {}) {
  const jobs = Object.entries(book.jobs).filter(([, j]) => holding(j) && ['uncertain', 'stopped'].includes(j.state));
  return Promise.all(jobs.map(async ([id, job]) => {
    if (workersExited.includes(id)) job.holds.worker = null;
    if (job.holds.inference) settle(job, await ask(adapter, job, 'observe'));
    return said(id, job);
  }));
}

// ---- a scenario ----------------------------------------------------------------------------------------
// Plays `steps` in order on a made-up host showing `host.shows_key` and running what it is sent:
//   { start: <job> } | { cancel: <id>, worker_exited? } | { recover: [<id whose worker is gone>] }
//   { partition: true | false }   whether the host's answers are lost; it still gets each command
//   { restart: true }             the book is saved and read back, as after a crash
//   -> { steps: [each start, cancel and recover's answer], sent: [the commands the host got], book }
export async function playScenario({ worker, host, steps }) {
  let book = newBook({ worker, host }), cut = false;
  const out = [], sent = [], states = new Map();
  const adapter = { synthetic: true, async call(command, { epoch }) {
    sent.push(command);
    if (command === 'start' && states.get(epoch) !== 'stopped') states.set(epoch, 'running');
    if (command === 'stop') states.set(epoch, 'stopped');
    if (cut) throw new Error('partitioned');
    return { host_key: host.shows_key, epoch, state: states.get(epoch) ?? 'unknown' };
  } };
  for (const s of steps) {
    /* eslint-disable no-await-in-loop */
    if (s.partition !== undefined) cut = s.partition;
    else if (s.restart) book = restoreBook(JSON.stringify(book));
    else if (s.start) out.push(await startJob(book, s.start, adapter));
    else if (s.cancel) out.push(await cancelJob(book, s.cancel, adapter, { workerExited: s.worker_exited === true }));
    else if (s.recover) out.push(await recoverBook(book, adapter, { workersExited: s.recover }));
    else throw new Error(`local-inference: no such step: ${JSON.stringify(s)}`);
    /* eslint-enable no-await-in-loop */
  }
  return { steps: out, sent, book };
}

// What each subcommand answers, given the JSON its file holds.
export const SUBCOMMANDS = {
  assess: (input) => localVerdict(input.observation, input.scored === true),
  simulate: (input) => playScenario(input),
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, file, ...rest] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !file || rest.length) { console.error('usage: local-inference.mjs assess <run.json> | simulate <scenario.json>'); process.exit(2); }
  try {
    const input = JSON.parse(readFileSync(file, 'utf8'));
    console.log(JSON.stringify(await SUBCOMMANDS[cmd](input), null, 2));
  } catch (e) { console.error(`local-inference: ${e.message}`); process.exit(1); }
}
