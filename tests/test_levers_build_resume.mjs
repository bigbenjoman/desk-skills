// suite: levers build resume (a Levers build stopped at its time limit, carried on by the next)
// layer: L1
// covers: desk/bin/levers-refresh.mjs desk/bin/levers-view.mjs desk/bin/log-fingerprints.mjs
// Each build is a process of its own running refresh() on a clock that moves only when it lists a logs folder
// or reads a worker log, and ends itself with SIGKILL, as the supervisor does, once that clock passes the limit.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';
let fails = 0;
const j = (v) => JSON.stringify(v);
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const base = scratch('levers-resume-');
const w = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
const HOUR = 3_600_000, DAY = 24 * HOUR, NOW = Date.now(), SLUG = 'acme__app', TICKETS = 30;
const LIMIT_MS = 40_000, LIST_MS = 1000, READ_MS = 400;
const iso = (ms) => new Date(ms).toISOString();

const repo = join(base, 'repo');
const git = (...args) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: iso(NOW - HOUR), GIT_COMMITTER_DATE: iso(NOW - HOUR) } }); if (r.status !== 0) throw new Error(r.stderr); };
w(join(repo, 'skills', 'a.md'), 'one\n');
git('init', '-q');
git('add', '.');
git('commit', '-q', '-m', 'fix(skills): T-1 a change to how a worker behaves (#1001)');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');

// A machine with one repo and TICKETS merged tickets, each with a worker log and one from an earlier round.
const usage = { input_tokens: 1200, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 800, output_tokens: 300 };
const log = (i, r) => `${[
  { type: 'desk_spawn', session: `s${i}-${r}`, stage: '0', model: 'opus', effort: 'high' },
  { type: 'system', subtype: 'init', session_id: `s${i}-${r}`, model: 'claude-opus-5-5' },
  { type: 'assistant', message: { id: `m${i}-${r}`, model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'working' }] } },
  { type: 'result', total_cost_usd: 3 + i, duration_ms: 600_000, modelUsage: { 'claude-opus-5-5': { inputTokens: 48_000, outputTokens: 12_000 } } },
].map(j).join('\n')}\n`;
function machine(name) {
  const home = join(base, name), state = join(home, '.desk-autopilot', SLUG), tickets = {};
  w(join(home, '.config/desk/repos', SLUG, 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/app\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n## 3b. Cost\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | \`auto\` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Ticket key pattern | \`T-\\d+\` |\n`);
  w(join(state, 'supervisor.json'), '{}\n');
  for (let i = 1; i <= TICKETS; i++) {
    const key = `T-${i}`, added = NOW - 6 * DAY + i * HOUR;
    tickets[key] = { key, state: 'done', added_at: iso(added), merged_at: iso(added + 6 * HOUR), result: { pr: 1000 + i }, merge: { pr: 1000 + i, at: iso(added + 6 * HOUR) } };
    [`${key}.log`, `${key}.log.round1`].forEach((n, r) => { const f = join(state, 'logs', n); w(f, log(i, r)); utimesSync(f, new Date(added + HOUR), new Date(added + HOUR)); });
  }
  w(join(home, '.claude/desk/repos', SLUG, 'queue.json'), j({ tickets }));
  return home;
}

const child = join(base, 'build.mjs');
w(child, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { limit, cutSave, events } = JSON.parse(process.env.BUILD);
const real = { ...fs };
let clock = ${NOW}, phase = 'rows';
Date.now = () => clock;
const die = () => process.kill(process.pid, 'SIGKILL');
const spend = (ms) => { clock += ms; if (limit && clock - ${NOW} > limit) die(); };
fs.readdirSync = (p, ...a) => { if (String(p).endsWith('/logs')) spend(${LIST_MS}); return real.readdirSync(p, ...a); };
fs.readFileSync = (p, ...a) => {
  if (String(p).endsWith('/change-spend.json')) phase = 'spend';
  const key = /\\/logs\\/(T-\\d+)\\.log/.exec(String(p))?.[1];
  if (key) { real.appendFileSync(events, phase + ' ' + key + '\\n'); spend(${READ_MS}); }
  return real.readFileSync(p, ...a);
};
fs.writeFileSync = (p, text, ...a) => {
  if (cutSave && String(p).includes('/measured-rows.json.tmp')) { real.writeFileSync(p, text.slice(0, text.length / 2)); die(); }
  return real.writeFileSync(p, text, ...a);
};
syncBuiltinESMExports();
const { refresh } = await import(${j(new URL('../desk/bin/levers-refresh.mjs', import.meta.url).href)});
console.log(JSON.stringify(refresh()));
`);

const levers = (home, f) => join(home, '.desk-autopilot', 'levers', f);
// The ticket keys a store holds.
const kept = (home, f) => { try { return Object.keys(JSON.parse(readFileSync(levers(home, f), 'utf8')).tickets ?? {}).map((id) => id.split('|')[2]); } catch { return []; } };
const both = (home) => ({ rows: kept(home, 'measured-rows.json'), spend: kept(home, 'change-spend.json') });
// One build -> { signal, ok, before, after: what each store held, again: the logs read of tickets its store held }.
function build(home, { limit = LIMIT_MS, cutSave = false } = {}) {
  const events = join(home, 'events.txt');
  writeFileSync(events, '');
  const before = both(home);
  const r = spawnSync(process.execPath, [child], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, BUILD: j({ limit, cutSave, events }) } });
  let ok = false;
  try { ok = JSON.parse(r.stdout.trim().split('\n').at(-1)).ok === true; } catch { /* stopped */ }
  if (r.signal !== 'SIGKILL' && !ok) console.log(`     ${r.stdout}${r.stderr}`);
  const read = readFileSync(events, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' '));
  return { signal: r.signal, ok, before, after: both(home), again: read.filter(([phase, key]) => before[phase].includes(key)).map((x) => x.join(' ')) };
}
const figures = (home) => { const { trends, data_quality, change_log } = JSON.parse(readFileSync(levers(home, 'view.json'), 'utf8')).panels; return { trends, data_quality, change_log }; };

const stopped = machine('stopped');
const builds = [];
while (builds.length < 15 && !builds.at(-1)?.ok) builds.push(build(stopped));
const cut = builds.slice(0, -1);
const count = (x) => x.rows.length + x.spend.length;
console.log(`     kept after each build: ${builds.map((b) => `${b.after.rows.length}+${b.after.spend.length}`).join(', ')}`);
t('AC1 the first build is stopped at the limit with tickets still unread', `${builds[0].signal} ${builds[0].after.rows.length < TICKETS}`, 'SIGKILL true');
t('AC1 every stopped build keeps tickets the one before did not reach', cut.length > 1 && cut.every((b) => b.signal === 'SIGKILL' && count(b.after) > count(b.before)), true);
t('AC1 a later build finishes', builds.at(-1).ok, true);
t('AC1 the finished build holds every ticket', j([new Set(builds.at(-1).after.rows).size, new Set(builds.at(-1).after.spend).size]), j([TICKETS, TICKETS]));
t('AC2 no build reads the logs of a ticket already kept', builds.flatMap((b) => b.again).join(), '');

const whole = machine('whole');
t('AC4 one build with no limit finishes', build(whole, { limit: 0 }).ok, true);
if (existsSync(levers(stopped, 'view.json'))) {
  const got = figures(stopped), want = figures(whole);
  t('AC4 the trends count every ticket and the change log its spend', j([want.trends.coverage.shipments, want.change_log.entries.length, want.change_log.entries[0]?.before.costed > 0]), j([TICKETS, 1, true]));
  for (const p of Object.keys(want)) t(`AC4 ${p} is the same built over several tries`, j(got[p]) === j(want[p]), true);
} else t('AC4 the build over several tries wrote its figures', false, true);

const saving = machine('saving');
build(saving);
const had = readFileSync(levers(saving, 'measured-rows.json'), 'utf8');
const mid = build(saving, { cutSave: true });
const half = readdirSync(dirname(levers(saving, 'x'))).filter((f) => f.startsWith('measured-rows.json.tmp'));
t('AC3 a build is stopped with its save half written', `${mid.signal} ${half.length}`, 'SIGKILL 1');
t('AC3 the last complete save is untouched', readFileSync(levers(saving, 'measured-rows.json'), 'utf8') === had, true);
const next = build(saving);
t('AC3 the next build reads its rows: none of those tickets\' logs is read, and more are kept', j([next.before.rows.length > 0, next.again, next.after.rows.length > next.before.rows.length]), j([true, [], true]));

rmSync(base, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
