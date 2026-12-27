// suite: local inference offline (its two reservations, the refusals before any transfer, the fenced slot, the 8-agent assessment)
// layer: L1
// covers: desk/bin/local-inference.mjs desk/bin/worker-cap.mjs
// A made-up 256 GB host and hand-written adapters. Nothing opens a connection or starts a model.
import {
  LOCAL,
  cancelJob,
  hostMemory,
  localProblems,
  localVerdict,
  newBook,
  playScenario,
  recoverBook,
  restoreBook,
  startJob,
} from '../desk/bin/local-inference.mjs';

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const KEY = `SHA256:${'A'.repeat(43)}`, OTHER_KEY = `SHA256:${'B'.repeat(43)}`;
const LOCAL_FACTS = { licence: 'MIT', host: 'studio', host_key: KEY, boundary: 'owner-network' };
const WORKER = { host: 'laptop', slots: 2, memory_gb: 12 };
const HOST = { host: 'studio', slots: 8, memory_gb: 256, weights_gb: 150, shows_key: KEY };
const PROMPT = 'the prompt itself';
const job = (id, more = {}) => ({ id, model: 'open-coder', local: LOCAL_FACTS, worker_gb: 3, context_gb: 10, context_tokens: 100000, prompt: PROMPT, ...more });
// An adapter that logs each call and answers by `answers[command]`, a reply's state or a function of the body.
const fake = (answers = {}, more = {}) => {
  const calls = [];
  const states = { identify: 'unknown', start: 'running', observe: 'running', stop: 'stopped', ...answers };
  return { calls, adapter: { synthetic: true, timeout_ms: 20, ...more, async call(command, body) {
    calls.push([command, body]);
    const a = states[command];
    return typeof a === 'function' ? a(body) : { host_key: KEY, epoch: body.epoch, state: a };
  } } };
};
const book = (worker = {}, host = {}) => newBook({ worker: { ...WORKER, ...worker }, host: { ...HOST, ...host } });
const lost = () => { throw new Error('partitioned'); };
const never = () => new Promise(() => {});
const held = (b) => Object.fromEntries(Object.entries(b.jobs).map(([id, j]) => [id, [!!j.holds.worker, !!j.holds.inference]]));

// ---- AC1: two reservations
{
  const b = book(), { adapter, calls } = fake();
  t('AC1 a job on a remote inference host starts', await startJob(b, job('one'), adapter), { id: 'one', state: 'running', worker_held: true, inference_held: true });
  t('AC1 it reserves on each computer, the model\'s memory never on the worker\'s', b.jobs.one.holds,
    { worker: { on: 'laptop', slots: 1, memory_gb: 3 }, inference: { on: 'studio', slots: 1, memory_gb: 10 } });
  t('AC1 the host has for contexts what one copy of the weights leaves', b.pools.inference, { on: 'studio', slots: 8, memory_gb: 106 });
  t('the host is identified first, and only the start carries any of the job', calls, [['identify', { epoch: 1 }], ['start', { epoch: 1, model: 'open-coder', context_tokens: 100000, prompt: PROMPT }]]);
  t('a job already held is not started twice', await startJob(b, job('one'), adapter), { id: 'one', refused: ['already_held'] });
  await startJob(b, job('two'), adapter);
  const sent = calls.length;
  t('AC1 a full worker computer refuses, with room on the host', await startJob(b, job('three'), adapter), { id: 'three', refused: ['worker_slots_full'] });
  const full = book({}, { slots: 1 });
  await startJob(full, job('one'), adapter);
  t('AC1 a full host refuses, with room for the worker', await startJob(full, job('two'), adapter), { id: 'two', refused: ['inference_slots_full'] });
  t('AC1 and a refused job holds neither', held(full), { one: [true, true] });
  t('the contexts must fit beside the weights', (await startJob(book({}, { weights_gb: 250 }), job('one'), adapter)).refused, ['inference_memory_full']);
  t('weights nobody measured are no room', (await startJob(book({}, { weights_gb: null }), job('one'), adapter)).refused, ['inference_capacity_unknown']);
  t('one computer for both is refused, as its memory would be counted twice', (await startJob(book({ host: 'studio' }), job('one'), adapter)).refused, ['shared_host']);
  const last = book({ slots: 1 });
  const race = await Promise.all([startJob(last, job('a'), adapter), startJob(last, job('b'), adapter)]);
  t('AC1 two starts racing for the last place: one has it', [race.map((r) => r.refused ?? r.state), held(last)], [['running', ['worker_slots_full']], { a: [true, true] }]);
  t('no refusal on capacity called the host', calls.length - sent, 4);
}

// ---- AC2: refused before any transfer
{
  t('AC2 known facts have no problem', localProblems(LOCAL_FACTS), []);
  for (const [name, more, want] of [
    ['an unknown licence', { licence: null }, 'licence_unknown'], ['a licence that names none', { licence: 'unknown' }, 'licence_unknown'],
    ['an unpinned host', { host_key: null }, 'host_unpinned'], ['a key that is no fingerprint', { host_key: 'studio.local' }, 'host_unpinned'], ['a host with no name', { host: null }, 'host_unpinned'],
    ['an unknown boundary', { boundary: null }, 'boundary_unknown'], ['a boundary nobody has allowed', { boundary: 'anywhere' }, 'boundary_unknown'],
  ]) {
    const b = book(), { adapter, calls } = fake();
    t(`AC2 ${name} is refused with no call and nothing held`, [await startJob(b, job('one', { local: { ...LOCAL_FACTS, ...more } }), adapter), calls.length, b.jobs], [{ id: 'one', refused: [want] }, 0, {}]);
  }
  const none = fake();
  t('AC2 every unknown is named', (await startJob(book(), job('one', { local: undefined }), none.adapter)).refused, ['licence_unknown', 'host_unpinned', 'boundary_unknown']);
  t('no local route runs Fable', [(await startJob(book(), job('one', { model: 'claude-fable-5-2' }), none.adapter)).refused, none.calls.length], [['prohibited_model'], 0]);
  for (const [name, identify] of [['showing another key', (b) => ({ host_key: OTHER_KEY, epoch: b.epoch })], ['that does not answer', lost], ['that never answers', never]]) {
    const b = book(), { adapter, calls } = fake({ identify });
    t(`AC2 a host ${name} is sent nothing of the job, and nothing stays held`, [await startJob(b, job('one'), adapter), calls, held(b)], [{ id: 'one', refused: ['host_unverified'] }, [['identify', { epoch: 1 }]], { one: [false, false] }]);
  }
}

// ---- AC3: cancelled, partitioned, recovered
{
  const clean = book(), ok = fake();
  await startJob(clean, job('one'), ok.adapter);
  t('a cancel the host confirms releases its place, the worker\'s once that has exited', [await cancelJob(clean, 'one', ok.adapter), await recoverBook(clean, ok.adapter, { workersExited: ['one'] })],
    [{ id: 'one', state: 'stopped', worker_held: true, inference_held: false }, [{ id: 'one', state: 'stopped', worker_held: false, inference_held: false }]]);

  for (const [name, stop] of [['lost', lost], ['late', never], ['from another key', (b) => ({ host_key: OTHER_KEY, epoch: b.epoch, state: 'stopped' })], ['for another epoch', (b) => ({ host_key: KEY, epoch: b.epoch + 1, state: 'stopped' })], ['of still running', 'running']]) {
    const b = book(), { adapter } = fake({ stop });
    await startJob(b, job('one'), adapter);
    t(`AC3 a cancel with an answer ${name} leaves the host's place fenced`, await cancelJob(b, 'one', adapter, { workerExited: true }), { id: 'one', state: 'uncertain', worker_held: false, inference_held: true });
  }

  const b = book({}, { slots: 1 }), cut = fake({ start: lost, observe: lost });
  t('AC3 a start whose answer is lost is uncertain, not failed', await startJob(b, job('one'), cut.adapter), { id: 'one', state: 'uncertain', worker_held: true, inference_held: true });
  t('AC3 recovery through a partition keeps it fenced', await recoverBook(b, cut.adapter, { workersExited: ['one'] }), [{ id: 'one', state: 'uncertain', worker_held: false, inference_held: true }]);
  const back = fake();
  t('AC3 its place is given to no other job', (await startJob(b, job('two'), back.adapter)).refused, ['inference_slots_full']);
  t('AC3 a host that says it is running keeps it fenced', (await recoverBook(b, back.adapter))[0].state, 'uncertain');
  t('AC3 recovery only asks: it starts nothing', back.calls.map(([c]) => c), ['observe']);
  t('AC3 the host saying it stopped releases it', (await recoverBook(b, fake({ observe: 'stopped' }).adapter))[0], { id: 'one', state: 'stopped', worker_held: false, inference_held: false });
  t('and the place can be used again, under a later epoch', [(await startJob(b, job('two'), back.adapter)).state, b.jobs.two.epoch], ['running', 2]);

  // A cancel while the start is still out.
  let answer;
  const slow = fake({ start: (x) => new Promise((r) => { answer = () => r({ host_key: KEY, epoch: x.epoch, state: 'running' }); }) }, { timeout_ms: 1000 });
  const mid = book(), starting = startJob(mid, job('one'), slow.adapter);
  while (!answer) await new Promise((r) => { setImmediate(r); }); // eslint-disable-line no-await-in-loop
  await cancelJob(mid, 'one', slow.adapter);
  answer();
  t('AC3 a start answering after its cancel does not bring the job back', [(await starting).refused, mid.jobs.one.state], [['cancelled'], 'stopped']);
  const early = book(), known = fake(), first = startJob(early, job('one'), known.adapter);
  await cancelJob(early, 'one', known.adapter);
  t('a cancel before the host is known sends nothing of the job', [(await first).refused, known.calls.map(([c]) => c), held(early)], [['cancelled'], ['identify'], { one: [false, false] }]);

  const live = fake({}, { synthetic: undefined });
  t('AC3 an adapter that is not a simulation is never called', [(await startJob(book(), job('one'), live.adapter)).refused, live.calls.length], [['local_inactive'], 0]);

  // Rollback, or a crash: the saved book comes back with its unverified work held.
  const saved = book(), run = fake();
  await startJob(saved, job('one'), run.adapter);
  const again = restoreBook(JSON.stringify(saved));
  t('a book read back holds its unverified work', [again.jobs.one.state, held(again)], ['uncertain', { one: [true, true] }]);
  await cancelJob(saved, 'one', run.adapter);
  const done = restoreBook(JSON.stringify(saved));
  t('one the host said had stopped comes back stopped, its worker\'s place held until that exits', [done.jobs.one.state, held(done), await recoverBook(done, run.adapter, { workersExited: ['one'] })],
    ['stopped', { one: [true, false] }, [{ id: 'one', state: 'stopped', worker_held: false, inference_held: false }]]);
  let threw = '';
  try { restoreBook('{"v":1}'); } catch (e) { threw = e.message; }
  t('one that cannot be read is refused, never empty', threw.includes('nothing it held is released'), true);
}

// ---- the same as a scenario
{
  const r = await playScenario({ worker: WORKER, host: HOST, steps: [{ start: job('one') }, { partition: true }, { cancel: 'one', worker_exited: true }, { restart: true }, { recover: [] }, { partition: false }, { recover: [] }] });
  t('AC3 played: fenced through the partition and a restart, released by the host\'s own word', r.steps.map((s) => { const x = [s].flat()[0]; return [x.state, x.inference_held]; }),
    [['running', true], ['uncertain', true], ['uncertain', true], ['stopped', false]]);
  t('and nothing was started again', r.sent, ['identify', 'start', 'stop', 'observe', 'observe']);
}

// ---- AC4: eight coding agents on 256 GB
{
  const run = (more = {}, value = 160, url = 'https://bench.example/run') => ({ value, as_of: '2026-12-23T10:38:00Z', source: { url, licence: 'CC-BY-4.0' },
    run: { host: 'M5 Ultra 256 GB', build: '4-bit', agents: 8, context_per_agent: 100000, weights_gb: 150, context_gb: 106, ...more } });
  const verdict = (...a) => localVerdict(run(...a), true).verdict;
  t('AC4 the bar', LOCAL, { agents: 8, memory_gb: 256, min_tokens_per_second: 20 });
  const pass = localVerdict(run(), true);
  t('AC4 exactly 256 GB and 20 tokens a second each passes, naming its build, context and source', [pass.verdict, pass.memory_gb, pass.tokens_per_second_each, pass.build, pass.context_per_agent, pass.source.site],
    ['passes', 256, 20, '4-bit', 100000, 'bench.example']);
  t('AC4 weights that fit with contexts that do not', verdict({ context_gb: 106.5 }), 'too_big');
  t('AC4 under 20 each', verdict({}, 159.9), 'too_slow');
  t('AC4 fewer than 8 agents show nothing', verdict({ agents: 4 }), 'not_tested');
  t('AC4 contexts nobody measured never pass', verdict({ context_gb: null }), 'not_tested');
  t('AC4 nor a build, a context per agent or a source not named', [verdict({ build: null }), verdict({ context_per_agent: null }), verdict({}, 160, 'a note')], ['not_tested', 'not_tested', 'not_tested']);
  t('AC4 nor a model with no coding score', localVerdict(run(), false).verdict, 'fast_no_score');
  t('DS-2043 AC6 whatever is known of its memory', localVerdict(run({ weights_gb: null, context_gb: null }), false).verdict, 'fast_no_score');
  const size = { ...run({ weights_gb: 100 }), source: { url: 'https://sizes.example/x', licence: 'MIT' } }, sized = localVerdict(run({ weights_gb: null, context_gb: 10 }), true, size);
  t('DS-2043 a build\'s size may come from another source, which is credited for it', [sized.verdict, sized.memory_gb, sized.source.site, sized.size_source.site], ['passes', 110, 'bench.example', 'sizes.example']);
  t('DS-2043 a run\'s own size comes first', localVerdict(run(), true, size).size_source.site, 'bench.example');
  t('DS-2043 the Mac a run names says its memory', ['Mac Studio M5 Ultra 512 GB', 'M5 Ultra', null].map(hostMemory), [512, null, null]);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
