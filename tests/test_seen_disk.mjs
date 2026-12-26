// suite: warm desk-q builds (an unchanged queue archive, triage log or old log folder is not read again, by this process or the next)
// layer: L2
// covers: desk/bin/seen-disk.mjs desk/bin/desk-q-seen.mjs desk/bin/desk-q-prime.mjs desk/bin/queue-store.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const SELF = fileURLToPath(import.meta.url);
const T = process.env.SEEN_DISK_T ?? scratch('seen-disk-');
Object.assign(process.env, { HOME: T, DESK_CONFIG_ROOT: join(T, 'config'), DESK_HOME: join(T, 'desk') });

// Every whole-file read, open and stat of a path under T, by its name, while `reads` is set.
let reads = null;
for (const op of ['readFileSync', 'openSync', 'statSync']) {
  const real = fs[op];
  fs[op] = function (p, ...rest) {
    if (reads && typeof p === 'string' && p.startsWith(T)) reads.push(`${op} ${p.slice(T.length + 1)}`);
    return real.call(this, p, ...rest);
  };
}
syncBuiltinESMExports();
const readsOf = (fn, name) => { reads = []; try { const v = fn(); return [v, reads.filter((r) => name.test(r)).length]; } finally { reads = null; } };

const { heldRead, holdReads, newBuild, readsLanded, releaseReads } = await import('../desk/bin/build-memo.mjs');
const { otherQueues } = await import('../desk/bin/borrow.mjs');
const { modelRepos } = await import('../desk/bin/desk-q-model.mjs');
const { primeFiles } = await import('../desk/bin/desk-q-prime.mjs');
const { readBatchQueue, readTriageLogs } = await import('../desk/bin/desk-q-seen.mjs');
const { logListing } = await import('../desk/bin/log-listings.mjs');
const { readArchiveSeen } = await import('../desk/bin/queue-store.mjs');
const { lastRun, recentLines } = await import('../desk/bin/stall-sentinel.mjs');
const { metricsPath } = await import('../desk/bin/pass-metrics.mjs');

const state = join(T, 'state'), triage = join(state, 'triage'), old = join(T, 'sessions');
const OPENED = /^openSync .*\.log$/, STATTED = /^statSync sessions\//;
const ends = () => readTriageLogs(triage).map((x) => [x.key, x.end]);
const listed = () => newBuild(() => logListing(join(T, 'sessions'), { recursive: true }).map(({ path, st }) => [path.slice(old.length + 1), st.size, st.isFile()]));

// Another desk process: what it answers and how many files it read for it.
if (process.env.SEEN_DISK_T) {
  console.log(JSON.stringify({ ends: readsOf(ends, OPENED), listed: readsOf(listed, STATTED) }));
} else {
  let fails = 0;
  const t = (name, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
  };
  const other = () => {
    const r = spawnSync(process.execPath, [SELF], { encoding: 'utf8', env: { ...process.env, SEEN_DISK_T: T } });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout);
  };
  const put = (path, text, agoMs = 0) => {
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, text);
    const at = (Date.now() - agoMs) / 1000;
    fs.utimesSync(path, at, at);
  };
  const HOUR = 3600_000, line = (o) => `${JSON.stringify(o)}\n`;

  // AC3: a queue and its archive, found by key from every place a build asks.
  const slug = 'acme__web', queuePath = join(T, 'desk', 'repos', slug, 'queue.json'), archive = queuePath.replace(/json$/, 'archive.json');
  put(join(T, 'config', 'repos', slug, 'config.md'), '# desk config\n');
  put(queuePath, JSON.stringify({ tickets: { 'A-2': { key: 'A-2', state: 'ready' } } }));
  put(archive, JSON.stringify({ tickets: { 'A-1': { key: 'A-1', state: 'done' } } }));
  const wire = () => modelRepos({ v: 1, repos: [{ slug, id: slug, stateDir: state, queuePath, q: JSON.parse(JSON.stringify({ tickets: { 'A-2': { key: 'A-2', state: 'ready' } } })), rows: [], prs: [] }] });
  const build = () => newBuild(() => [readBatchQueue(queuePath).tickets['A-1'].state, wire()[0].q.tickets['A-1'].state,
    otherQueues({ seen: true })[0].q.tickets['A-1'].state, readArchiveSeen(queuePath).tickets['A-1'].state]);
  const JSONS = /^readFileSync desk\/repos\/.*\.json$/;
  t('AC3 a build reads a queue and its archive once each, however many places ask', readsOf(build, JSONS), [['done', 'done', 'done', 'done'], 2]);
  t('AC3 the next build reads neither again', readsOf(build, JSONS), [['done', 'done', 'done', 'done'], 0]);
  put(archive, JSON.stringify({ tickets: { 'A-1': { key: 'A-1', state: 'moved' } } }));
  t('a changed archive is read again', readsOf(build, JSONS), [['moved', 'moved', 'moved', 'moved'], 2]);

  // A needs-you listing asks each ticket its open triage questions, all from the queue it already read.
  const { collect } = await import('../desk/bin/needs-you.mjs');
  put(archive, JSON.stringify({ tickets: { 'A-1': { key: 'A-1', state: 'done' } } }));
  put(queuePath, JSON.stringify({ tickets: Object.fromEntries(['A-2', 'A-3', 'A-4'].map((key) => [key, { key, state: 'triaged', open_questions: 1 }])) }));
  const list = () => newBuild(() => collect().items.filter((i) => i.kind === 'triage').map((i) => i.t.key).sort());
  const QUEUE = /^readFileSync desk\/repos\/acme__web\/queue\.json$/;
  const [listedKeys] = readsOf(list, QUEUE);
  t('three tickets with open questions are listed', listedKeys, ['A-2', 'A-3', 'A-4']);
  t('AC3 their questions read the queue no more than a listing with none', readsOf(list, QUEUE)[1], 0);

  // AC3: triage logs, across processes.
  put(join(triage, 'A-1.log'), line({ type: 'desk_triage_end', outcome: 'finished' }), HOUR);
  put(join(triage, 'A-2.log'), line({ type: 'desk_triage_limit', resets_at: 99 }) + line({ type: 'desk_triage_end', outcome: 'limit' }), HOUR);
  put(join(triage, 'A-3.log'), line({ type: 'assistant' }), HOUR);
  put(join(triage, 'A-4.log'), line({ type: 'assistant' }));
  const want = [['A-1', { limit: false }], ['A-2', { limit: true, resetsAt: 99 }], ['A-3', null], ['A-4', null]];
  // Old session logs: a folder a day, as Codex keeps them.
  for (let i = 0; i < 20; i++) put(join(old, '2026', '01', `rollout-${i}.jsonl`), 'x'.repeat(i + 1), 48 * HOUR);
  put(join(old, '2026', '02', 'rollout-live.jsonl'), 'live');
  const ago = (Date.now() - HOUR) / 1000;
  fs.utimesSync(join(old, '2026', '01'), ago, ago);
  const first = other();
  t('a first process opens each triage log', first.ends, [want, 4]);
  t('and stats each session log', [first.listed[0].length, first.listed[1]], [21, 21 + 3]);
  const second = other();
  t('AC3 the next process opens only the log that has not settled', second.ends, [want, 1]);
  t('and answers the same listing, with only the live folder\'s log stat\'d', [JSON.stringify(second.listed[0]) === JSON.stringify(first.listed[0]), second.listed[1]], [true, 1 + 3]);

  fs.appendFileSync(join(triage, 'A-3.log'), line({ type: 'desk_triage_end', outcome: 'finished' }));
  put(join(old, '2026', '01', 'rollout-new.jsonl'), 'new', 48 * HOUR);
  const third = other();
  t('a triage log that grew is read again', [third.ends[0][2], third.ends[1]], [['A-3', { limit: false }], 2]);
  t('a folder with a new log is stat\'d whole again', [third.listed[0].length, third.listed[1]], [22, 22 + 3]);

  const endsFile = join(T, '.desk-autopilot', 'machine', 'seen-triage-ends.json');
  const kept = JSON.parse(fs.readFileSync(endsFile, 'utf8'));
  fs.writeFileSync(endsFile, JSON.stringify({ ...kept, code: 'another release', answers: Object.fromEntries(Object.entries(kept.answers).map(([k, [s]]) => [k, [s, { limit: true, resetsAt: 1 }]])) }));
  t('ends another release worked out are not taken', other().ends[0].slice(0, 2), want.slice(0, 2));
  fs.writeFileSync(endsFile, '{"torn');
  t('an unreadable store is no answers', other().ends[0].slice(0, 2), want.slice(0, 2));
  const oldFile = join(T, '.desk-autopilot', 'machine', 'seen-old-log-folders.json');
  const folders = JSON.parse(fs.readFileSync(oldFile, 'utf8'));
  for (const a of Object.values(folders.answers)) a[1].at -= 11 * 60_000;
  fs.writeFileSync(oldFile, JSON.stringify(folders));
  fs.utimesSync(join(old, '2026', '01'), ago, ago);
  t('a listing over 10 minutes old is checked in full again', other().listed[1], 22 + 3);
  // The same in one process that took the listing from disk after a write the listing does not have.
  const day = join(old, '2026', '01'), grown = join(day, 'rollout-0.jsonl');
  fs.appendFileSync(grown, 'x'.repeat(12));
  const sizeAt = (ms) => newBuild(() => logListing(day, { now: Date.now() + ms }).find((l) => l.path === grown).st.size);
  t('a process still running after those 10 minutes checks a listing it took from disk again too', [0, 11 * 60_000].map(sizeAt), [1, 13]);

  // The run of pass lines a stall is read from: the end of the file only, the same lines either way.
  const pad = 'p'.repeat(1000), at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const goes = (e) => e.n >= 150;
  const lines = (from) => { for (let i = from; i < 300; i++) fs.appendFileSync(metricsPath(state), line({ at: at(i), n: i, pad })); };
  lines(0);
  fs.appendFileSync(metricsPath(state), '{"at":"torn');
  const back = (state2) => { const all = recentLines(state2); let i = all.length; while (i > 0 && goes(all[i - 1])) i -= 1; return all.slice(i); };
  t('a run longer than the first read is found whole', [lastRun(state, 'test', goes).length, JSON.stringify(lastRun(state, 'test', goes)) === JSON.stringify(back(state))], [150, true]);
  t('a run of none is none', lastRun(state, 'none', () => false), []);
  t('with no metrics file there is no run', lastRun(join(T, 'none'), 'test', goes), []);

  // Priming: only while a held read is out, and what it parsed is what the build is given.
  const primed = async () => { reads = []; try { await primeFiles('web'); return reads.filter((r) => JSONS.test(r)).length; } finally { reads = null; } };
  put(archive, JSON.stringify({ tickets: { 'A-1': { key: 'A-1', state: 'primed' } } }));
  holdReads();
  t('with no read out, priming reads nothing', await primed(), 0);
  let land;
  newBuild(() => heldRead(['slow'], () => null, () => new Promise((res) => { land = res; })));
  t('while a read is out it parses the queue and its archive', await primed(), 2);
  t('and the build then reads neither', readsOf(build, JSONS), [['primed', 'primed', 'primed', 'primed'], 0]);
  land('done');
  await readsLanded();
  releaseReads();
  console.log(fails ? `${fails} FAILED` : 'all checks passed');
  process.exitCode = fails ? 1 : 0;
}
