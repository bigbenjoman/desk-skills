// The fixture world the desk-q plain output suites (test_desk_q.mjs, test_desk_q_interactive.mjs) run
// desk/bin/desk-q.mjs against: fixture repo configs, queues, heartbeats and triage records under a
// throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT, and the helpers both read its output with. Importing
// it makes one scratch directory, the shared compile cache, which scratch.mjs removes when the suite
// exits; each world() makes its own the same way. Nothing touches your real ~/.claude, ~/.config/desk or state.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

export const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-q.mjs');
// The local clock reads 12:MM whenever a suite starts, here and in every desk-q a world runs, so
// "today" never ends between a fixture's time and the check that reads it.
process.env.TZ = execFileSync('bash', ['-c', '. "$1" && tz_at 12', 'bash', join(dirname(fileURLToPath(import.meta.url)), 'tz_at.sh')], { encoding: 'utf8' }).trim();
export const NOW = Date.now();
export const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();
// The same, from the clock now: for a fixture read by something that takes no `now` (a desk-q run, or a
// call reading Date.now()), so a slow runner minutes past NOW does not age it by those minutes.
export const clockAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
// A time check a slow runner does not fail: the work timed takes at most QUICK_TIMES what the same work
// takes on a small world, timed just before it on the same runner, and need never beat QUICK_FLOOR_MS.
// Walking a dense batch it should skip is tens of times slower than that, so it still fails.
const QUICK_TIMES = 5;
const QUICK_FLOOR_MS = 1000;
export const quick = (ms, baseline) => ms < Math.max(QUICK_FLOOR_MS, QUICK_TIMES * baseline) || `${ms} ms (same work on a small world: ${baseline} ms)`;
// Every desk-q a suite starts shares one V8 compile cache, so only the first compiles desk-q's
// megabyte of modules: the rest load them from the cache, and the suite's CPU is mostly what desk-q does.
const COMPILE_CACHE = scratch('desk-q-compile-');

// One fixture world: seven repos by default, or `repos` to override, each { port, conc, queue, beat, triage }.
export function world(overrides = {}) {
  const T = scratch('desk-q-');
  // macOS, with a fake launchctl: `print gui/<uid>/<label>` exits 0 for each label in bin/loaded,
  // printing bin/print-<label> where there is one. Shell builtins only: desk-q runs it for every
  // supervised batch on every load, and a grep, dirname and cat per call were much of this suite's CPU.
  mkdirSync(join(T, 'bin'));
  writeFileSync(join(T, 'bin', 'launchctl'), [
    '#!/bin/sh',
    'd=${0%/*}; l=${2##*/}',
    'while IFS= read -r x || [ -n "$x" ]; do',
    '  [ "$x" = "$l" ] || continue',
    '  [ -f "$d/print-$l" ] && while IFS= read -r y || [ -n "$y" ]; do printf \'%s\\n\' "$y"; done < "$d/print-$l"',
    '  exit 0',
    'done 2>/dev/null < "$d/loaded"',
    'exit 1',
    '',
  ].join('\n'), { mode: 0o755 });
  const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
    TZ: process.env.TZ, DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), NODE_COMPILE_CACHE: COMPILE_CACHE, PATH: `${join(T, 'bin')}:${process.env.PATH}` };
  writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
  const held = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')} — starts once their PRs merge` } });
  const repos = {
    voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp-batch', concurrency: 3, tickets: {
      'VPL-1': { state: 'running', stage: '4/9' },
      'VPL-2': { state: 'running', stage: '2/9' },
      'VPL-3': { ...held('VPL-1|VPL-0'), lane: 'A', type: 'Task', branch: 'feat/VPL-3-gaps' },
      'VPL-0': { state: 'done', result: { pr: 10 } },
      'VPL-8': { state: 'done', result: { pr: 11 } },
      'VPL-9': { state: 'done', result: { pr: 12 } },
    } }, triage: {
      'VPL-1': { summary: 'Running-late sheet', lane: 'A' },
      'VPL-2': { summary: 'Check-in text', lane: 'A' },
      'VPL-3': { summary: 'Long gaps between bookings', lane: 'A', size: 'M', lane_reason: 'mechanical once the gap rule is read', files_in_scope: ['src/gaps.ts', 'src/gaps.test.ts'] },
    } },
    'desk-skills': { port: 3500, conc: '2 / 3', beat: 1, queue: { batch: 'ds', concurrency: 2, tickets: { 'DS-1': { state: 'triaged', open_questions: 0 } } } },
    'pr-ninja': { port: 3200, conc: '2 / 3', beat: 120, otherQueueBeat: 1, queue: { batch: 'pn', concurrency: 2, tickets: { 'PN-1': { state: 'parked', park: { question: 'which copy?' } } } } },
    pranicuk: { port: 3502, conc: '1 / 2', beat: 60, queue: { batch: 'pk', concurrency: 2, tickets: {
      'KAN-1': { state: 'done', result: { pr: 5 } }, 'KAN-2': held('KAN-1'),
    } } },
    forewatt: { port: 3300, conc: '2 / 3' },
    'yield-index': { port: 3400, conc: '2 / 3' },
    'gygg-platform': { port: 3600, conc: '2 / 3' },
    ...overrides,
  };
  for (const [name, r] of Object.entries(repos)) if (r) put(T, env, name, r);
  const run = (...args) => { const r = spawnSync('node', [BIN, ...args], { encoding: 'utf8', env, cwd: T }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  // The supervisor agents launchd has loaded, by repo name.
  const loaded = (...names) => writeFileSync(join(T, 'bin', 'loaded'), names.map((n) => `com.desk-skills.supervisor.acme__${n}\n`).join(''));
  return { T, env, run, loaded };
}

// One repo's config, queue, heartbeats and triage records, written over whatever was there.
export function put(T, env, name, r) {
  const slug = `acme__${name}`;
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${r.port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`${r.conc}\` |\n` +
    (r.runBy ? `| Batches run by | \`supervisor\` | \`${r.runBy}\` |\n` : '') +
    (r.gate ? `| Spawn gate (available memory) | \`start work > 8 GiB\` | \`${r.gate}\` |\n` : '') +
    (r.weight ? `| Worker memory weight (GB) | \`none\` | \`${r.weight}\` |\n` : '') +
    (r.levers ? `| Phase 0 levers | \`none\` | \`${r.levers}\` |\n` : '') +
    (r.jira ? `\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Jira site | \`${r.jira}\` |\n` : '') +
    (r.perms ? `\n## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n${Object.entries(r.perms).map(([k, v]) => `| \`${k}\` | \`${v}\` |\n`).join('')}` : ''));
  const state = join(env.HOME, '.desk-autopilot', slug);
  if (r.queue) {
    const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
    mkdirSync(dirname(q), { recursive: true });
    const tickets = Object.fromEntries(Object.entries(r.queue.tickets).map(([k, v]) => [k, { key: k, ...v }]));
    writeFileSync(q, JSON.stringify({ version: 1, ...r.queue, tickets }));
    if (r.beat != null) {
      mkdirSync(join(state, 'orchestrators'), { recursive: true });
      writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: q, batch: r.queue.batch, pid: 1, at: minsAgo(r.beat) }));
      // The cap that pass ran under: config's, nothing lowering it.
      const cap = Number(r.conc.split('/').at(-1));
      writeFileSync(join(state, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(r.beat), cap: { config: cap, effective: cap, why: null } })}\n`);
    }
    if (r.otherQueueBeat != null) {
      mkdirSync(join(state, 'orchestrators'), { recursive: true });
      writeFileSync(join(state, 'orchestrators', 'other.json'), JSON.stringify({ queue: join(T, 'other-queue.json'), batch: 'other', pid: 2, at: minsAgo(r.otherQueueBeat) }));
    }
  }
  for (const [k, v] of Object.entries(r.triage ?? {})) {
    mkdirSync(join(state, 'triage'), { recursive: true });
    writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, epic: null, ...v }));
  }
}

// ---- Large worlds, for the suites that measure memory or time over long queues.
export const STATES = [{ state: 'running', stage: '4/9' }, { state: 'parked', park: { question: 'which copy?' } }, { state: 'triaged', open_questions: 0 },
  { state: 'done', result: { pr: 7 } }, { state: 'failed' }];
// world()'s overrides for `names`, each a repo of `n` tickets keyed <prefix><repo>-<i> in every one of
// `states`, each with a triage record; `ticket` and `triage` are fields every ticket and record also holds.
export function ticketRepos(names, n, { prefix, states = STATES, ticket = {}, triage = {} }) {
  return Object.fromEntries(names.map((name, r) => {
    const keys = Array.from({ length: n }, (_, i) => `${prefix}${r}-${i}`);
    return [name, { port: 4000 + r * 10, conc: '3 / 5', beat: 1,
      queue: { batch: name, concurrency: 3, tickets: Object.fromEntries(keys.map((k, i) => [k, { session_id: `S-${k}`, ...ticket, ...states[i % states.length] }])) },
      triage: Object.fromEntries(keys.map((k) => [k, { summary: `${k} title`, size: 'M', lane: 'A', ...triage }])) }];
  }));
}
// A worker log for each ticket of those repos, `count(i)` lines long for a repo's i-th ticket.
export function withLogs(W, rs, count, text = 'AUTOPILOT_STAGE: 4/9 verify') {
  const line = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })}\n`;
  for (const [name, r] of Object.entries(rs)) {
    const logs = join(W.env.HOME, '.desk-autopilot', `acme__${name}`, 'logs');
    mkdirSync(logs, { recursive: true });
    Object.keys(r.queue.tickets).forEach((k, i) => writeFileSync(join(logs, `${k}.log`), line.repeat(count(i))));
  }
  return W;
}
// The usage ledger's i-th row (costs/usage.jsonl), for a worker's round on ticket `key`.
export const usageRow = (i, { at, repo, key }) => ({ v: 1, id: `${key}:${i}`, at, repo: `acme__${repo}`, batch: null, ticket: key, session: `S-${i}`, run: `S-${i}@0`, round: 0, caller: 'worker', model: 'claude-opus',
  tokens: { input: 1000, output: 2000, cache_read: 300000, cache_write: 4000 }, usd: 1.5, ms: 600000 });
// A process's resident memory in bytes, as ps reports it (Linux and macOS alike).
export const rssOf = (pid) => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) * 1024;

export const lines = (s) => s.split('\n');
// The lines under the red bands, which open home above what needs you.
export const unbanded = (s) => lines(s).filter((l) => !l.startsWith(' ✕ '));
// The text of each amber note tagged `▲ <tag>` in the rendered lines, its tag stripped.
export const notesIn = (ls, tag, mark = '▲') => ls.filter((l) => new RegExp(`^(note| {4}) {2}${mark} ${tag} +`).test(l)).map((l) => l.replace(new RegExp(`^(note| {4}) {2}${mark} ${tag} +`), ''));
// A repo's grey notes: what clears by itself.
export const greyIn = (ls, tag) => notesIn(ls, tag, '·');
export const rowOf = (out, name) => lines(out).find((l) => l.startsWith(`  ${name} `));
// A world's queue file for a repo, and a queue's unfinished tickets in queue order.
export const qPath = (w, name) => join(w.env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json');
export const unfinishedKeys = (q) => Object.keys(q.tickets).filter((k) => !['done', 'failed'].includes(q.tickets[k].state));
// Each run reads the clock itself, so a minute can tick between two of them: compare with the
// breadcrumb's clock ("desk-q › voicepa · 09:31") and the relative times ("4m ago", "1h 0m ago",
// "just now") masked, and runs of spaces closed up.
export const unclocked = (s) => s.replace(/^(desk-q › .* · )\d\d:\d\d$/m, '$1HH:MM')
  .replace(/(?:\d+[dhm] )*\d+[dhm] ago|just now/g, 'AGO').replace(/ +/g, ' ');
// A ticket a worker is running, as the supervised batches of both suites hold it.
export const run215 = { state: 'running', stage: '4/9' };
