// Splits tests/run.sh's suites into the tests workflow's parallel shards, balanced by each suite's
// recorded duration. This is the one place the shard layout comes from, its shard count (SHARDS)
// included, so a later workflow that reads it gets the layout tests ran.
//
// The durations are those main's latest push run recorded (its suite-durations artifact), or, where
// none can be fetched, the committed tests/suite_durations.json. A shard that runs j suites at once
// is j lanes: longest suite first, each into the lane with the least predicted time so far, and lane
// i into shard i mod n, so the n longest suites land in different shards. A shard predicts its
// slowest lane, which is no more than the even split over every lane plus the longest single suite.
// A suite with no recorded duration (one added since) is planned at the 75th percentile of the
// recorded ones. A suite named with --alone gets one of the n shards to itself, numbered after the
// others: one that cannot share a runner and still finish inside the job's timeout. The macOS lane
// plans from its own recorded timings (--macos), tests/suite_durations_macos.json.
//
// CLI (from anywhere in the repo):
//   node tests/plan_shards.mjs [--shards <n>] [--jobs <j>] [--durations <file>] [--macos] [--suites '<test_a.sh ...>'] [--alone '<test_a.sh ...>'] [--local-gate <sha>] [--cpu <file>] [--json | --github-output]
//     plans the named suites (every suite without --suites) into at most n shards (SHARDS without
//     --shards) of j lanes each (1 without --jobs), from the durations in <file> where it can be read
//     (else the committed file, the macOS one with --macos, saying so), and prints each shard's suites and predicted minutes;
//     --github-output appends matrix= to $GITHUB_OUTPUT, one entry per shard: { shard, of, suites,
//     hook, cpu }, where hook is the shard that also runs run.sh's attribution hook self-test, and cpu,
//     with --cpu <file> (--fetch's suite_cpu.json), its suites' recorded CPU for run.sh's DESK_SUITE_CPU.
//     With --macos it also says when those durations were recorded over STALE_DAYS days ago, or lack a
//     planned suite, naming the command that refreshes them (staleNotice); --github-output puts that in
//     the job's summary ($GITHUB_STEP_SUMMARY) too.
//     With --local-gate <head sha> (tests.yml passes it on a pull request only), the suites a
//     desk/local-gate status on that commit says passed on the tree checked out are left out and
//     named as passed locally (localGate below); with no sha, or any doubt, every suite is planned.
//   node tests/plan_shards.mjs --order <suite>...
//     prints the named suites one per line in the order shards are planned in (longestFirst), which
//     tests/run.sh starts them in.
//   node tests/plan_shards.mjs --fetch <dir>
//     saves the suite-durations artifact of the newest push run on main that has one into <dir>
//     (gh, with GH_REPO set); says so, and still exits 0, when none of the last FETCH_RUNS runs has one.
//     Also writes suite_cpu.json there: each suite's median CPU seconds over the newest CPU_RUNS of them.
//   node tests/plan_shards.mjs --merge <dir> --of <n> --out <file>
//     merges the durations-<k>.json files run.sh wrote (DESK_SUITE_DURATIONS) for shards 1 to n
//     in <dir> into <file>, as { seconds, cpu }; writes nothing when a shard has none.
//   gh run view <run id> --log | node tests/plan_shards.mjs --record [--macos]
//     refreshes tests/suite_durations.json (with --macos, tests/suite_durations_macos.json from a
//     nightly-macos.yml run) from a run's log: a suite's seconds are its
//     `took: <s> s` line, or, in a log without one, run from its `== <label>` line to the next line
//     of that job that starts a suite or ends the run. The file's `recorded` is the day the log ended,
//     kept as it was where the log lacks a suite the file already times, so it never dates an older timing.
import { readFileSync, writeFileSync, appendFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoMap } from './scope_sections.mjs';
import { quantile } from '../desk/bin/quantile.mjs';

// The number of CI runners the suites are spread over; tests/test_plan_shards.mjs holds it to 6 to 8.
export const SHARDS = 6;
export const DURATIONS = join(dirname(fileURLToPath(import.meta.url)), 'suite_durations.json');
export const MACOS_DURATIONS = join(dirname(fileURLToPath(import.meta.url)), 'suite_durations_macos.json');
// The artifact a push run on main uploads its suites' durations in, and how many runs back to look.
export const ARTIFACT = 'suite-durations';
export const FETCH_RUNS = 10;

// The suites longest recorded first, name order between equals, a suite with no recorded duration
// at the 75th percentile of the recorded ones. Shards are planned in this order, and tests/run.sh
// starts its suites in it by the committed durations (--order), which may differ from the ones a CI
// plan read. -> { order, cost, guess, known }
export function longestFirst(suites, seconds) {
  const names = [...new Set(suites)];
  const valid = (v) => Number.isFinite(v) && v >= 0;
  const known = (s) => valid(seconds[s]);
  const guess = quantile(Object.values(seconds).filter(valid), 0.75) || 60;
  const cost = (s) => (known(s) ? seconds[s] : guess);
  return { order: names.sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0)), cost, guess, known };
}

// -> { shards: [{ shard, suites, seconds }], lanes, total, longest, guess, unknown }
export function plan(suites, seconds, n, jobs = 1, alone = []) {
  const { order, cost, guess, known } = longestFirst(suites, seconds);
  const solo = order.filter((s) => alone.includes(s));
  const rest = order.filter((s) => !alone.includes(s));
  const count = Math.min(Math.max(1, (Math.floor(n) || 1) - solo.length), rest.length);
  const each = Math.max(1, Math.floor(jobs) || 1);
  const lanes = Array.from({ length: count * each }, () => ({ suites: [], seconds: 0 }));
  for (const s of rest) {
    // Between equal times the lane with fewer suites, so suites recorded at 0 s still fill every shard.
    const least = lanes.reduce((m, x) => (x.seconds < m.seconds || (x.seconds === m.seconds && x.suites.length < m.suites.length) ? x : m));
    least.suites.push(s);
    least.seconds += cost(s);
  }
  const shards = Array.from({ length: count }, (_, i) => {
    const mine = lanes.filter((_, l) => l % count === i);
    return { shard: i + 1, suites: mine.flatMap((x) => x.suites).sort(), seconds: Math.max(...mine.map((x) => x.seconds)) };
  });
  shards.push(...solo.map((s, i) => ({ shard: count + i + 1, suites: [s], seconds: cost(s) })));
  const total = order.reduce((sum, s) => sum + cost(s), 0);
  return { shards, lanes: shards.length * each, total, longest: order.length ? cost(order[0]) : 0, guess, unknown: order.filter((s) => !known(s)).sort() };
}

// cpu: { <suite>: recorded CPU seconds }, given to each shard for its own suites, in milliseconds, as run.sh reads
// DESK_SUITE_CPU; a shard with none recorded has no `cpu`.
export const matrix = (p, cpu = {}) => ({ include: p.shards.map((x) => {
  const known = x.suites.filter((s) => Number.isFinite(cpu[s])).map((s) => `${s}=${Math.round(cpu[s] * 1000)}`).join(' ');
  return { shard: x.shard, of: p.shards.length, suites: x.suites.join(' '), hook: x.shard === 1, ...(known ? { cpu: known } : {}) };
}) });

const min = (s) => (s / 60).toFixed(1);
export function describe(p) {
  const per = p.lanes > p.shards.length ? ` of ${p.lanes / p.shards.length} lanes each` : '';
  const lines = [`${p.shards.length} shard(s)${per}, ${min(p.total)} min in all, even split ${min(p.total / (p.lanes || 1))} min, longest suite ${min(p.longest)} min`];
  for (const x of p.shards) lines.push(`shard ${x.shard}/${p.shards.length}: ${min(x.seconds)} min predicted: ${x.suites.join(' ')}`);
  if (p.unknown.length) lines.push(`no recorded duration, planned at ${min(p.guess)} min each: ${p.unknown.join(' ')}`);
  return lines.join('\n');
}

// How old the macOS lane's recorded durations may be before its plan says so, and what refreshes them.
export const STALE_DAYS = 7;
export const REFRESH_MACOS = 'gh run view <run id> --log | node tests/plan_shards.mjs --record --macos';
// What the macOS plan says of its durations, `recorded` on a day (YYYY-MM-DD) and lacking the `unknown`
// suites, or null when they are fresh and complete.
export function staleNotice({ recorded, unknown, now = Date.now() }) {
  const day = Date.parse(recorded ?? '');
  const age = Math.floor((now - day) / 86400e3);
  const why = [];
  if (Number.isNaN(day)) why.push('the macOS timings carry no recorded date');
  else if (now - day > STALE_DAYS * 86400e3) why.push(`the macOS timings were recorded on ${recorded}, ${age} days ago (over ${STALE_DAYS})`);
  if (unknown.length) why.push(`${unknown.length} suite(s) have no recorded macOS time: ${unknown.join(' ')}`);
  return why.length ? `stale timings: ${why.join('; ')}. Refresh them from a macOS run in which every shard finished: ${REFRESH_MACOS}` : null;
}

// The durations a plan reads: <file>'s where it holds any, else the committed file's.
// -> { seconds, recorded, from }
export function chooseDurations(file, committed = DURATIONS) {
  if (file) {
    try {
      const { seconds, recorded } = JSON.parse(readFileSync(file, 'utf8'));
      if (seconds && typeof seconds === 'object' && Object.keys(seconds).length) return { seconds, recorded, from: `main's ${ARTIFACT} artifact (${Object.keys(seconds).length} suites)` };
    } catch { /* not fetched, or unreadable */ }
  }
  return { seconds: readDurations(committed), recorded: readRecorded(committed), from: `the committed tests/${basename(committed)}${file ? `: no ${ARTIFACT} artifact from main could be fetched` : ''}` };
}

// Shards 1 to n's durations files in <dir> -> { seconds, cpu }, or { missing: [k] } when any shard has none.
export function mergeDurations(dir, n) {
  const seconds = {}; const cpu = {}; const missing = [];
  for (let k = 1; k <= n; k++) {
    let d;
    try { d = JSON.parse(readFileSync(join(dir, `durations-${k}.json`), 'utf8')); } catch { missing.push(k); continue; }
    Object.assign(seconds, d.seconds); Object.assign(cpu, d.cpu);
  }
  if (missing.length) return { missing };
  const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
  return { seconds: sorted(seconds), cpu: sorted(cpu) };
}

const DURATIONS_FILE = 'suite_durations.json';
const CPU_FILE = 'suite_cpu.json';
const CPU_RUNS = 5;
const CPU_RUNS_MIN = 3;
// Saves the artifact of each of main's newest CPU_RUNS push runs that have one, in a run-<id> directory
// of its own under dir. -> [{ id, seconds, cpu }], newest first.
function fetchDurations(dir, gh) {
  const got = [];
  for (const { databaseId: id } of JSON.parse(gh(['run', 'list', '--workflow', 'tests.yml', '--branch', 'main', '--event', 'push', '--status', 'completed', '--limit', String(FETCH_RUNS), '--json', 'databaseId']))) {
    if (got.length >= CPU_RUNS) break;
    const at = join(dir, `run-${id}`);
    try {
      gh(['run', 'download', String(id), '--name', ARTIFACT, '--dir', at]);
      got.push({ id, ...JSON.parse(readFileSync(join(at, DURATIONS_FILE), 'utf8')) });
    } catch { /* that run has none, or it does not read */ }
  }
  return got;
}

// Each suite's CPU on a normal runner: its median over the runs that recorded it. One run's figure is no
// measure, as GitHub's runners differ in speed by about two times, so a suite fewer than CPU_RUNS_MIN
// of them recorded has none. records: each run's { <suite>: CPU seconds }.
function medianCpu(records) {
  const all = {};
  for (const r of records) for (const [k, v] of Object.entries(r ?? {})) if (Number.isFinite(v) && v >= 0) (all[k] ??= []).push(v);
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v.length >= CPU_RUNS_MIN).map(([k, v]) => [k, quantile(v, 0.5)]));
}

// A run's log, as `gh run view --log` prints it (`<job>\t<step>\t<timestamp> <text>`) or as one job's
// raw log (`<timestamp> <text>`) -> { seconds: { file: s }, unmatched: [label], day }, `day` its latest
// line's, YYYY-MM-DD.
export function durationsFromLog(text, fileOf) {
  const open = new Map();
  const seconds = {};
  let day = '';
  const unmatched = new Set();
  for (const line of String(text).split('\n')) {
    const f = line.split('\t');
    const m = f.at(-1).match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?Z (.*)$/);
    if (!m) continue;
    if (m[1].slice(0, 10) > day) day = m[1].slice(0, 10);
    const job = f.length > 1 ? f[0] : '';
    const at = Date.parse(`${m[1]}${(m[2] ?? '').slice(0, 4)}Z`);
    const start = m[3].match(/^== (.+)$/);
    const took = m[3].match(/^took: (\d+) s$/);
    if (took) { const cur = open.get(job); if (cur) cur.took = Number(took[1]); continue; }
    if (!start && !/^(all passed: |FAILURES above)/.test(m[3])) continue;
    const cur = open.get(job);
    if (cur) {
      const file = fileOf(cur.label);
      if (file) seconds[file] = Math.max(1, cur.took ?? Math.round((at - cur.at) / 1000));
      else unmatched.add(cur.label);
    }
    if (start) open.set(job, { label: start[1].trim(), at });
    else open.delete(job);
  }
  return { seconds, unmatched: [...unmatched], day };
}

// A durations file `was` ({ seconds, recorded }) with a log's times (durationsFromLog) over it, for the
// suites in `files`; `kept` are those the log lacks, whose older times stay, and with them the date.
// -> { recorded, seconds, kept }
export function mergeRecorded(was, got, files) {
  const merged = { ...was.seconds, ...got.seconds };
  const seconds = Object.fromEntries(Object.keys(merged).filter((k) => files.has(k)).sort().map((k) => [k, merged[k]]));
  const kept = Object.keys(seconds).filter((k) => !(k in got.seconds));
  return { recorded: kept.length ? was.recorded : got.day, seconds, kept };
}

// ---- the local gate ----------------------------------------------------------------------------
// desk/bin/local-gate.mjs posts a `desk/local-gate` success status on a pushed commit, described
// `tree=<tree> suites=<a,b>`, naming the suites a worker passed in full on that tree. Its names are
// §4 Local gate attestation's, which take only lowercase letters, digits and `-`, so a suite here is
// named by its file with `_` and `.` as `-` (test_ci.mjs is test-ci-mjs). A pull request's
// plan leaves those suites out, only where the newest such status on its head is a success, was posted
// by desk's GitHub App (its bot user: type Bot, id DESK_APP_BOT_ID, and the App that bot belongs to has
// id DESK_APP_ID; both repo variables), and names the tree CI checked out. Any token with status write
// can post one, so nothing else counts. Suites whose result depends on the machine's tools never
// count: the lint suite (shellcheck), the browser suites (Playwright) and the relay suite (cfn-lint),
// the ones the shard job requires those tools for.
export const NEVER_LOCAL = ['test_lint.sh', 'test_stitch.mjs', 'test_design.mjs', 'test_approved_boards.mjs', 'test_desk_app_check.mjs', 'test_github_relay.mjs'];

// context: local-gate.mjs's CONTEXT; statuses: the head commit's statuses as GitHub lists them;
// appIdOf(slug): the id of the App with that slug, or null. -> { suites, why }: the suites passed
// locally, or none with why.
export function localGate({ context, statuses, tree, botId, appId, appIdOf }) {
  const none = (why) => ({ suites: [], why });
  if (!botId || !appId) return none('no desk App is configured (the DESK_APP_ID and DESK_APP_BOT_ID repo variables)');
  const mine = [].concat(statuses ?? []).filter((s) => s?.context === context);
  if (!mine.length) return none(`no ${context} status on the head`);
  const s = mine.reduce((a, b) => (String(b.created_at ?? '') > String(a.created_at ?? '') ? b : a));
  if (s.state !== 'success') return none(`the newest ${context} status is ${s.state}`);
  const c = s.creator ?? {};
  const slug = /^(.+)\[bot\]$/.exec(String(c.login ?? ''))?.[1];
  if (c.type !== 'Bot' || String(c.id) !== String(botId) || !slug || String(appIdOf(slug)) !== String(appId)) return none(`the newest ${context} status was posted by ${c.login ?? 'an unknown identity'}, not desk's App`);
  const m = /^tree=([0-9a-f]{40}) suites=(\S+)$/.exec(String(s.description ?? ''));
  if (!m) return none(`the ${context} status does not read as tree=<tree> suites=<a,b>`);
  if (m[1] !== tree) return none(`the ${context} status is for tree ${m[1].slice(0, 9)}, not the tree tested here (${String(tree).slice(0, 9)})`);
  return { suites: [...new Set(m[2].split(',').filter(Boolean))].sort(), why: `${context} from ${c.login} on tree ${m[1].slice(0, 9)}` };
}

// The chosen suites less those passed locally, never a NEVER_LOCAL one. -> { run, local }
const gateName = (s) => String(s).replace(/[_.]/g, '-');
export function dropLocal(names, gate) {
  const never = new Set(NEVER_LOCAL.map(gateName));
  const passed = new Set(gate.suites.map(gateName).filter((s) => !never.has(s)));
  const local = (s) => passed.has(gateName(s));
  return { run: names.filter((s) => !local(s)), local: names.filter(local) };
}

// Reads what localGate needs through gh and git; any failure reads as no status. -> { suites, why }
function readLocalGate(sha, { context, gh, git }) {
  const botId = process.env.DESK_APP_BOT_ID; const appId = process.env.DESK_APP_ID;
  if (!botId || !appId) return localGate({ context, botId, appId });
  let statuses;
  try { statuses = JSON.parse(gh(['api', `repos/${process.env.GH_REPO}/commits/${sha}/statuses?per_page=100`])); } catch (e) { return { suites: [], why: `could not read the head's statuses: ${String(e.stderr || e.message).trim().split('\n')[0]}` }; }
  let tree = null;
  try { tree = git(['rev-parse', 'HEAD^{tree}']).trim(); } catch { /* no tree: nothing matches */ }
  const appIdOf = (slug) => { try { return JSON.parse(gh(['api', `apps/${slug}`])).id ?? null; } catch { return null; } };
  return localGate({ context, statuses, tree, botId, appId, appIdOf });
}

const readFile = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
export const readDurations = (path = DURATIONS) => readFile(path).seconds ?? {};
export const readRecorded = (path = DURATIONS) => readFile(path).recorded;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args[0] === '--order') { console.log(longestFirst(args.slice(1), readDurations()).order.join('\n')); process.exit(0); }
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  if (args[0] === '--fetch') {
    const dir = opt('--fetch');
    if (!dir) { console.error('usage: plan_shards.mjs --fetch <dir>'); process.exit(2); }
    mkdirSync(dir, { recursive: true });
    const gh = (a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    let got = [];
    try { got = fetchDurations(dir, gh); } catch (e) { console.log(`could not list main's runs: ${String(e.stderr || e.message).trim().split('\n')[0]}`); }
    if (got.length) copyFileSync(join(dir, `run-${got[0].id}`, DURATIONS_FILE), join(dir, DURATIONS_FILE));
    const cpu = medianCpu(got.map((r) => r.cpu));
    writeFileSync(join(dir, CPU_FILE), `${JSON.stringify(cpu, null, 2)}\n`);
    console.log(`recorded CPU for ${Object.keys(cpu).length} suite(s), the median of ${got.length} run(s) on main`);
    // None is not a failure: the plan then reads the committed file and says so.
    console.log(got.length ? `fetched the ${ARTIFACT} artifact of run ${got[0].id} on main` : `no ${ARTIFACT} artifact in the last ${FETCH_RUNS} push runs on main`);
    process.exit(0);
  }
  if (args[0] === '--merge') {
    const dir = opt('--merge'); const n = Number(opt('--of')); const out = opt('--out');
    if (!dir || !out || !Number.isInteger(n) || n < 1) { console.error('usage: plan_shards.mjs --merge <dir> --of <n> --out <file>'); process.exit(2); }
    const m = mergeDurations(dir, n);
    if (m.missing) { console.log(`no durations from shard(s) ${m.missing.join(' ')} of ${n}: nothing recorded`); process.exit(0); }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(m, null, 2)}\n`);
    console.log(`recorded ${Object.keys(m.seconds).length} suite(s) from ${n} shard(s) in ${out}`);
    process.exit(0);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const all = repoMap(root).suites;
  const committed = args.includes('--macos') ? MACOS_DURATIONS : DURATIONS;
  if (args.includes('--record')) {
    const byLabel = new Map(all.map((s) => [s.label, s.file]));
    const got = durationsFromLog(readFileSync(0, 'utf8'), (l) => byLabel.get(l));
    for (const l of got.unmatched) if (l !== 'attribution hook self-test') console.error(`no suite is labelled: ${l}`);
    const files = new Set(all.map((s) => s.file));
    const { recorded, seconds, kept } = mergeRecorded(readFile(committed), got, files);
    writeFileSync(committed, `${JSON.stringify({ recorded, seconds }, null, 2)}\n`);
    console.log(`recorded ${Object.keys(got.seconds).length} suite(s); ${Object.keys(seconds).length} in ${committed}`);
    if (kept.length) console.log(`not in this log, so their older times and the file's date (${recorded ?? 'none'}) are kept: ${kept.join(' ')}`);
    process.exit(0);
  }
  const n = args.includes('--shards') ? Number(opt('--shards')) : SHARDS;
  const j = args.includes('--jobs') ? Number(opt('--jobs')) : 1;
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(j) || j < 1) { console.error('usage: plan_shards.mjs [--shards <n>] [--jobs <j>] [--durations <file>] [--macos] [--suites \'<suite> ...\'] [--alone \'<suite> ...\'] [--local-gate <sha>] [--cpu <file>] [--json | --github-output] | --order <suite>... | --fetch <dir> | --merge <dir> --of <n> --out <file> | --record [--macos] < log'); process.exit(2); }
  const names = args.includes('--suites') ? (opt('--suites') ?? '').split(/\s+/).filter(Boolean).map((s) => s.replace(/^.*\//, '')) : all.map((s) => s.file);
  const bad = names.filter((s) => !all.some((x) => x.file === s));
  if (bad.length) { console.error(`not a suite: ${bad.join(' ')}`); process.exit(2); }
  if (!names.length) { console.error('no suites to plan'); process.exit(2); }
  const d = chooseDurations(args.includes('--durations') ? opt('--durations') : null, committed);
  let run = names; let local = []; let gateLine = null;
  if (args.includes('--local-gate')) {
    const sha = opt('--local-gate') ?? '';
    const exec = (cmd) => (a) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // Loaded here only: run.sh's own tests copy this file into scratch repos without desk/bin's config modules.
    const { CONTEXT } = await import('../desk/bin/local-gate.mjs');
    const gate = /^[0-9a-f]{40}$/.test(sha) ? readLocalGate(sha, { context: CONTEXT, gh: exec('gh'), git: exec('git') }) : { suites: [], why: `${sha || 'no sha'} is not a head commit` };
    ({ run, local } = dropLocal(names, gate));
    // A plan of no shards is no matrix at all; with the lint suite always chosen, only a hand-run plan meets this.
    if (!run.length) { run = names; local = []; gate.why = 'every chosen suite passed locally, so all run rather than none'; }
    gateLine = local.length ? `passed locally (${gate.why}), so left out: ${local.join(' ')}` : `every chosen suite runs: ${gate.why}`;
  }
  const alone = (opt('--alone') ?? '').split(/\s+/).filter(Boolean);
  const p = plan(run, d.seconds, n, j, alone);
  // Unread, no shard is told any recorded CPU, and its run.sh holds every budget as written.
  let cpu = {};
  if (opt('--cpu')) { try { cpu = JSON.parse(readFileSync(opt('--cpu'), 'utf8')) ?? {}; } catch { console.log('no recorded CPU from main could be read: a slow runner is not allowed for'); } }
  const notice = args.includes('--macos') ? staleNotice({ recorded: d.recorded, unknown: p.unknown }) : null;
  if (args.includes('--json')) console.log(JSON.stringify({ ...p, from: d.from, notice, local, matrix: matrix(p, cpu) }, null, 2));
  else console.log(`planned from ${d.from}${gateLine ? `\n${gateLine}` : ''}\n${describe(p)}${notice ? `\n${notice}` : ''}`);
  if (args.includes('--github-output')) {
    const out = process.env.GITHUB_OUTPUT;
    if (!out || !existsSync(dirname(out))) { console.error('GITHUB_OUTPUT is not set'); process.exit(2); }
    appendFileSync(out, `matrix=${JSON.stringify(matrix(p, cpu))}\n`);
    if (notice && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${notice.replace(REFRESH_MACOS, `\`${REFRESH_MACOS}\``)}\n`);
  }
}
