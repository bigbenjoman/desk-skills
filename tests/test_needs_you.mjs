// suite: needs-you, part 1 (every item desk-q counts as needing the person, and recording each answer)
// layer: L2
// budget: 135 DS-1858 (110 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers-file: tests/needs_you.covers
// Fixture repos, queues, heartbeats, triage records and decision logs under a throwaway HOME,
// DESK_HOME and DESK_CONFIG_ROOT. DESK_HOME/bin links the real scripts, except answer.mjs: a fake
// that logs each call and then runs the real one. Nothing touches your real ~/.claude or state.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, existsSync, rmSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { PULLBOT_APPROVAL } from './fixtures/pullbot-review.mjs';
import { scratch } from './scratch.mjs';
const require = createRequire(import.meta.url);
// This file runs as two CI suites, each with its own CPU budget. Both run its top-level setup and
// checks; part 1 (this suite) runs the blocks before DS-685's, and part 2 (test_needs_you_part2.mjs,
// which runs this file with NEEDS_YOU_PART=2) runs DS-685's and everything after it.
const PART = process.env.NEEDS_YOU_PART === '2' ? 2 : 1;
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REAL_BIN = join(ROOT, 'desk', 'bin');
const NOW = Date.now();
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();

const T = scratch('desk-needs-you-');
mkdirSync(join(T, 'bin'));
// A fake's rule, as a script's body: the fake in bin/ runs it as its own process, and the suite's in-process
// reads (launchctl's and STUB's, below) call the same function. Self-contained: it takes its paths as arguments.
const fakeScript = (fn, ...args) => `#!${process.execPath}\nconst r = (${fn})(${args.join(', ')});\nif (r.err) process.stderr.write(r.err + '\\n');\nprocess.stdout.write(r.out ?? '');\nprocess.exit(r.code);\n`;
// macOS, with a fake launchctl that has each label in bin/loaded loaded.
const LOADED = join(T, 'bin', 'loaded');
const launchctlPrint = (loaded, target) => {
  const { readFileSync } = require('node:fs');
  let labels = [];
  try { labels = readFileSync(loaded, 'utf8').split('\n'); } catch { /* none loaded */ }
  return { code: labels.includes(String(target ?? '').split('/').pop()) ? 0 : 1 };
};
writeFileSync(join(T, 'bin', 'launchctl'), fakeScript(launchctlPrint, JSON.stringify(LOADED), 'process.argv[3]'), { mode: 0o755 });
writeFileSync(LOADED, 'com.desk-skills.supervisor.acme__alpha\n');
// A fake gh that logs its arguments, and answers `pr view <n>` with prs/<n>.json, failing with none, and
// `pr list --repo <r> --state <s>` with prs/list-<s>.json, or nothing.
const GH_LOG = join(T, 'gh.log');
const GH_PRS = join(T, 'prs');
mkdirSync(GH_PRS);
const prView = (dir, pr) => {
  const { readFileSync, existsSync } = require('node:fs');
  const f = `${dir}/${pr}.json`;
  return existsSync(f) ? { code: 0, out: readFileSync(f, 'utf8') } : { code: 1, err: `GraphQL: Could not resolve to a PullRequest (${pr})` };
};
writeFileSync(join(T, 'bin', 'gh-pr-view'), fakeScript(prView, JSON.stringify(GH_PRS), 'process.argv[2]'), { mode: 0o755 });
writeFileSync(join(T, 'bin', 'gh'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(GH_LOG)}\n` +
  `if [ "$1 $2" = "pr view" ]; then exec "$(dirname "$0")/gh-pr-view" "$3"; fi\n` +
  `if [ "$1 $2 $5" = "pr list --state" ]; then f=${JSON.stringify(GH_PRS)}/list-"$6".json; [ -f "$f" ] && cat "$f"; fi\n` +
  // A review's inline comments: none, but for the review PRR_unread, whose read fails.
  `if [ "$1 $2" = "api graphql" ]; then case "$*" in *"comments(first: 100)"*PRR_unread*) echo "HTTP 502" >&2; exit 1;; *"comments(first: 100)"*) echo "[]";; esac; fi\n` +
  `if [ "$1 $2" = "pr create" ]; then echo "https://github.com/$4/pull/931"; fi\nexit 0\n`, { mode: 0o755 });
const onGitHub = (pr, v) => writeFileSync(join(GH_PRS, `${pr}.json`), JSON.stringify(v));
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), DESK_LOCK_DIR: join(T, 'locks'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k.startsWith('AUTOPILOT_')) delete process.env[k];
Object.assign(process.env, env);
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
// Every lease kind on trial, as before DS-919 made an unnamed kind on: the profile is read once a process.
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n| lease-kinds | `port=shadow,slot=shadow,preview-build=shadow,merge=shadow,mem=shadow` | x |\n');

const BIN = join(env.DESK_HOME, 'bin');
mkdirSync(BIN, { recursive: true });
for (const f of readdirSync(REAL_BIN)) if (f !== 'answer.mjs') symlinkSync(join(REAL_BIN, f), join(BIN, f));
const ANSWERS = join(T, 'answers.log');
// The fake answer.mjs logs its call, then runs the real one in its own process (one node, not two). Its
// launchctl prints are answered in that process by bin/launchctl's own rule, as the suite's are below:
// every repo load asks once per supervised batch, so a fake launchctl process per ask cost about 23
// node starts per answer once the fixture holds that many batches (DS-929 AC3).
writeFileSync(join(BIN, 'answer.mjs'), `import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
const require = createRequire(import.meta.url);
appendFileSync(${JSON.stringify(ANSWERS)}, JSON.stringify({ args: process.argv.slice(2), queue: process.env.DESK_QUEUE, by: process.env.DESK_ASK_BY }) + '\\n');
const launchctlPrint = ${launchctlPrint};
const cp = require('node:child_process');
const spawnSync = cp.spawnSync;
cp.spawnSync = function (cmd, args, ...rest) {
  if (String(cmd).split('/').pop() !== 'launchctl' || args?.[0] !== 'print') return spawnSync.call(this, cmd, args, ...rest);
  const { code } = launchctlPrint(${JSON.stringify(LOADED)}, args[1]);
  return { pid: 0, output: [null, '', ''], stdout: '', stderr: '', status: code, signal: null };
};
syncBuiltinESMExports();
process.argv[1] = ${JSON.stringify(join(REAL_BIN, 'answer.mjs'))};
await import(process.argv[1]);
`);
const answers = () => (existsSync(ANSWERS) ? readFileSync(ANSWERS, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

// One repo's checkout, config, queue, heartbeat, triage records and decision log.
function put(name, r) {
  const slug = `acme__${name}`;
  const root = join(T, 'repos', name);
  mkdirSync(root, { recursive: true });
  spawnSync('git', ['init', '-q', root]);
  spawnSync('git', ['-C', root, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`]);
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    (r.handle ? `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | \`${r.handle}\` |\n\n` : '') +
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n` +
    `## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`pr-ready\` | Undraft | \`ask\` | \`${r.prReady ?? 'no'}\` |\n` +
    `| \`autopilot-merge\` | The merge driver merges | \`ask\` | \`${r.merge ?? 'no'}\` |\n| \`pr-merge-green\` | Merge a green PR | \`ask\` | \`${r.merge ?? 'no'}\` |\n` +
    Object.entries(r.rows ?? {}).map(([k, v]) => `| \`${k}\` | ${k} | \`ask\` | \`${v}\` |\n`).join('') + '\n' +
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${r.port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n` +
    `| Batches run by | \`supervisor\` | \`${r.supervised ? 'supervisor' : 'session'}\` |\n` +
    // Plan-first work is listed at once unless a world sets its own wait.
    `| Plan-first wait before needs-you (hours) | \`4\` | \`${r.planFirstWait ?? 0}\` |\n` +
    (r.remindAfter ? `| Remind a colleague after (working days) | \`3\` | \`${r.remindAfter}\` |\n` : '') +
    (r.levers ? `| Phase 0 levers | \`none\` | \`${r.levers}\` |\n` : '') +
    (r.auto ? `| Auto-unblock | \`shadow\` | \`${r.auto}\` |\n| Unblock: untended Dependabot PRs | \`shadow\` | \`${r.auto}\` |\n` : '') +
    (r.deadRoots ? `| Wait graph: dead roots | \`shadow\` | \`${r.deadRoots}\` |\n` : '') +
    (r.required ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Required checks | ${r.required.map((c) => `\`${c}\``).join(', ')} |\n` : '') +
    (r.dependabot ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Dependabot merge | \`${r.dependabot}\` |\n` : '') +
    (r.holds ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Merge holds | ${r.holds.map((h) => `\`${h}\``).join(', ')} |\n` : '') +
    (r.clean ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Clean review verdict | \`${r.clean}\` |\n` : '') +
    (r.gateReviewers ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Gate reviewers | \`${r.gateReviewers}\` |\n` : '') +
    (r.evidence ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Evidence workflow | \`${r.evidence}\` |\n` : '') +
    (r.pattern ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`${r.pattern}\` |\n` : '') +
    (r.site ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Jira site | \`${r.site}\` |\n` : '') +
    (r.project ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Jira project | \`${r.project}\` |\n` : '') +
    (r.owner ? `\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | \`${r.owner}\` |\n` : '') +
    (r.liveReads ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Live reads | ${r.liveReads.map((x) => `\`${x}\``).join(' ')} |\n` : '') +
    (r.promotionRef ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Promotion ref | \`${r.promotionRef}\` |\n` : '') +
    (r.standing ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Promotion: standing item | \`${r.standing}\` |\n| Promotion command | \`true\` |\n` : '') +
    (r.deploysProd ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Main deploys production | \`${r.deploysProd}\` |\n` : '') +
    (r.localReview ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Local review command | \`${r.localReview}\` |\n` : '') +
    (r.inputLabels ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Person-input labels | \`${r.inputLabels}\` |\n` : '') +
    (r.stepLabels ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Person-step labels | \`${r.stepLabels}\` |\n` : '') +
    (r.lacks ? `\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Environments you cannot reach | ${r.lacks.map((x) => `\`${x}\``).join(' ')} |\n` : '') +
    (r.people ? `\n## 4. Repo\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n${Object.entries(r.people).map(([k, v]) => `| ${k} | ${v.cell ?? `\`${v}\``} | \`yes\` |`).join('\n')}\n` : ''));
  const state = join(env.HOME, '.desk-autopilot', slug);
  if (!r.tickets) return;
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  const tickets = Object.fromEntries(Object.entries(r.tickets).map(([k, v]) => [k, { key: k, added_at: minsAgo(600), ...v }]));
  writeFileSync(q, JSON.stringify({ version: 1, batch: `${name}-batch`, concurrency: 2, supervised: !!r.supervised, ...r.batch, tickets }));
  mkdirSync(join(state, 'orchestrators'), { recursive: true });
  writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: q, batch: `${name}-batch`, pid: 1, at: minsAgo(r.beat) }));
  for (const [k, v] of Object.entries(r.triage ?? {})) {
    mkdirSync(join(state, 'triage'), { recursive: true });
    writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, epic: null, ...v }));
  }
  if (r.decisions) writeFileSync(join(state, 'decisions.jsonl'), r.decisions.map((d) => JSON.stringify(d)).join('\n') + '\n');
}
const parked = (lane, m, question) => ({ state: 'parked', lane, park: { question, since: minsAgo(m) } });
put('alpha', { port: 3100, beat: 1, supervised: true, prReady: 'yes', tickets: {
  'A-1': parked('A', 180, 'Use the long copy or the short one?'),
  'A-2': parked('C', 120, 'lane C: the plan needs agreeing'),
  'A-3': { state: 'triaged', lane: 'A', open_questions: 2, added_at: minsAgo(60) },
  'A-4': { state: 'parked', lane: 'A', held_by: 'A-9', added_at: minsAgo(30), park: { question: 'held by orchestrator: blocked by A-9 — starts once their PRs merge' } },
  'A-5': { state: 'running', lane: 'A', stage: '3/9' },
  'A-6': parked('B', 10, 'PRODUCTION BROKEN: checkout returns 500'),
  'A-7': { ...parked('A', 20, 'spine awaiting approval: its acceptance specs passed'), result: { pr: 41 }, spine_check: { ok: true } },
  'A-8': parked('A', 50, 'size XL: split it before it is worked'),
}, triage: { 'A-3': { summary: 'Cap the list', unknowns: ['What is the cap?', 'Which page?'] } },
decisions: [{ id: 'd1', at: minsAgo(200), repo: 'acme/alpha', ticket: 'A-1', question: 'Which heading level?', options: ['h2', 'h3'], chose: 'h2', category: 'design' }] });
put('beta', { port: 3200, beat: 2, tickets: { 'B-1': parked('A', 300, 'Which endpoint?') } });
put('gamma', { port: 3300, beat: 120, tickets: { 'G-1': parked('A', 240, 'Retry or fail?') } });
put('delta', { port: 3400, beat: 3, tickets: { 'D-1': { state: 'running', lane: 'A' } } });
put('epsilon', { port: 3600 });

// ---- DS-929: an in-process collect or refresh starts no process. Every child process this suite's own
// process starts goes through these wrappers (syncBuiltinESMExports carries them into the modules' named
// imports). launchctl, which loadRepos asks once per supervised batch, is answered here by bin/launchctl's
// own rule (launchctlPrint). A gh, git, desk-jira or launchctl process started while a collect or refresh
// runs on the suite's stubs (onStubs, below) is recorded, and the last check reads that none was.
// The cli() runs still start needs-you.mjs and the fakes in bin/, end to end.
const cpCjs = require('node:child_process');
const FAKED = new Set(['gh', 'git', 'desk-jira', 'launchctl']);
let onStubDepth = 0;
const startedOnStubs = [];
const launchctlHere = (args) => {
  const { code } = launchctlPrint(LOADED, args[1]);
  return { pid: 0, output: [null, '', ''], stdout: '', stderr: '', status: code, signal: null };
};
for (const f of ['spawnSync', 'execFileSync', 'execSync', 'spawn', 'execFile', 'exec']) {
  const real = cpCjs[f];
  cpCjs[f] = function (cmd, ...rest) {
    const bin = String(cmd).trim().split(/\s+/)[0].split('/').pop();
    const args = Array.isArray(rest[0]) ? rest[0] : [];
    if (f === 'spawnSync' && bin === 'launchctl' && args[0] === 'print') return launchctlHere(args);
    if (onStubDepth > 0 && FAKED.has(bin)) startedOnStubs.push(`${bin} ${args.join(' ')}`.trim());
    return real.call(this, cmd, ...rest);
  };
}
syncBuiltinESMExports();

const NY = await import('../desk/bin/needs-you.mjs');
const { dayAndTime } = await import('../desk/bin/desk-q-eta.mjs');
const { loadRepos, repoScreen } = await import('../desk/bin/desk-q.mjs');
// The reads every in-process collect and refresh is given unless a case passes its own: GitHub's PRs from
// the fixtures the fake gh serves (onGitHub), and no ticket status, worktree, fetch, merged PR elsewhere or
// red-main issue, which is what the real reads find under this suite's fakes. A case that means to test a
// real read passes it (DS-546 AC3's git, the follow gates' git, DS-925's ciRed), and its starts are not counted.
const STUB = {
  pr: (_r, pr) => {
    const { code, out, err } = prView(GH_PRS, pr);
    return code === 0 ? { v: JSON.parse(out), err: '' } : { v: null, err };
  },
  ticket: () => null,
  git: () => null,
  fetch: () => false,
  merged: () => null,
  ciRed: () => [],
};
// collect and refresh as the suite calls them: on that batch's repos, loaded here as the CLI loads them, and
// on STUB, unless the case passes its own reads (null too).
const realReads = new Set(Object.values(NY.READS));
// Every item a collect built in the suite, of every kind, for DS-1521 AC5's recurrence check at its end.
const SEEN = [], NO_READS = new WeakSet();
const onStubs = (fn) => (o = {}) => {
  const reads = 'reads' in o ? o.reads : STUB;
  const counted = !Object.values(reads ?? {}).some((r) => realReads.has(r));
  if (counted) onStubDepth++;
  try {
    const out = fn({ ...o, repos: o.repos ?? loadRepos(o.now ?? Date.now(), o.word ?? null), reads });
    if (Array.isArray(out?.items)) { SEEN.push(...out.items, ...out.waiting); if (reads == null) out.items.forEach((i) => NO_READS.add(i)); }
    return out;
  } finally { if (counted) onStubDepth--; }
};
const N = { ...NY, collect: onStubs(NY.collect), refresh: onStubs(NY.refresh) };
const queueOf = (name) => JSON.parse(readFileSync(join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json'), 'utf8'));
const cliRan = new Set();
const cli = (...args) => { cliRan.add(args[0]); const r = spawnSync(process.execPath, [join(REAL_BIN, 'needs-you.mjs'), ...args], { encoding: 'utf8', env: process.env, cwd: T }); return { code: r.status, out: r.stdout, err: r.stderr }; };
// A CLI command run in this process through needs-you.mjs's own run(), which its entry prints, for a check
// that tests what the command decides rather than the script. list runs on STUB, as collect and refresh do
// here; record, left and ask on their own reads, as before. Each command keeps cli() runs too, end to end,
// and the last checks read that it did (DS-929 AC2).
const here = (cmd, ...rest) => {
  if (cmd !== 'list') return NY.run([cmd, ...rest]);
  onStubDepth++;
  try { return NY.run([cmd, ...rest], { reads: STUB }); } finally { onStubDepth--; }
};
// The four fields every recorded ask states (needs-you-contract.mjs), for checks about something else.
const CONTRACT = ['--blocked', 'the release', '--why', 'only you hold the account', '--recommendation', 'do it today', '--if-silent', 'the release waits'];
const TOLD = ' Blocked: the release. Why you: only you hold the account. Recommended: do it today. If you are silent: the release waits.';

// ---- AC1: every item desk-q counts, in every repo, and nothing it does not
const c = N.collect();
t('AC1 across both repos with items, and not the running ticket', `${c.items.map((i) => i.t.key).sort().join()}`, 'A-1,A-2,A-3,A-4,A-6,A-7,A-8,B-1,G-1');

// ---- AC2: a PRODUCTION BROKEN park first, then the oldest first
t('AC2 order', c.items.map((i) => i.t.key).join(), 'A-6,B-1,G-1,A-1,A-2,A-3,A-8,A-4,A-7');
const skill = readFileSync(join(ROOT, 'skills', 'desk-needs-you', 'SKILL.md'), 'utf8');

// ---- AC3, AC12: one compact line per item, naming repo, ticket, kind, need and options, recommendation first
const list = cli('list');
const itemLines = list.out.split('\n').filter((l) => / \| /.test(l));
t('AC12 the list is one script call that exits 0', list.code, 0);
t('AC12 one line per item', itemLines.length, c.items.length);
t('AC3 each line names its repo and ticket, then what is needed, then the recommendation first',
  itemLines.every((l) => /^[a-z]+ [A-Z]-\d+ (parked|session|triage|held|spine)\b[^|]* \| .+ \| 1\. [a-z-]+ \(recommended: [^)]+\)/.test(l)), true);
t('AC3 a triage item asks its unknowns', itemLines.some((l) => l.startsWith('alpha A-3 triage') && l.includes('| What is the cap? · Which page? |')), true);
t('AC3 (DS-279 AC16) a hold only you can let start recommends start, never release', itemLines.some((l) => l.startsWith('alpha A-4 held') && l.includes('A-9 is not in this queue') && l.includes('1. start (recommended:') && !/releas/.test(l)), true);
t('AC12 each repo with items says who runs it', ['@ alpha: run by the supervisor', '@ beta: run by a live session (beta-batch)', '@ gamma: passes stopped'].every((s) => list.out.includes(s)), true);
t('AC5 a parked item offers to override its worker\'s decision', itemLines.some((l) => l.startsWith('alpha A-1 parked') && l.includes('override d1 (took "h2" on "Which heading level?")')), true);

t('AC6 a park triage made recommends opening it, not a resume a requeue would refuse', itemLines.some((l) => l.startsWith('alpha A-8 session') && l.includes('1. open (recommended:') && !l.includes('resume')), true);

// ---- AC13: a small skill
t('AC13 the skill is at most 6 KB', Buffer.byteLength(skill) <= 6144, true);

// ---- AC5: an override goes through digest.mjs override
const ov = N.record({ word: 'alpha', ticket: 'A-1', action: 'override d1', text: 'h3' });
const log = readFileSync(join(env.HOME, '.desk-autopilot', 'acme__alpha', 'decisions.jsonl'), 'utf8');
t('AC5 the override is in the decision log', `${ov.ok} ${log.includes('"override_of":"d1"') && log.includes('"chose":"h3"')}`, 'true true');

// ---- AC4: a parked lane A, B or E item offers no bare answer, which would leave it parked and counted
t('AC4 a parked item offers resume, not answer', itemLines.some((l) => l.startsWith('alpha A-1 parked') && l.includes('1. resume (recommended:') && !/\d\. answer\b/.test(l)), true);
const an1 = N.record({ word: 'alpha', ticket: 'A-1', action: 'answer', text: 'the short one' });
t('AC4 answer on a parked item is refused and records nothing', `${an1.ok} ${answers().length} ${N.collect().items.some((i) => i.t.key === 'A-1')}`, 'false 0 true');

// ---- AC4, AC6, AC14: an answer goes through digest.mjs answer; a resume requeues; a supervised repo needs nothing more
const res = N.record({ word: 'alpha', ticket: 'A-1', action: 'resume', text: 'the short one' });
const a1 = queueOf('alpha').tickets['A-1'];
t('AC4 the answer went through answer.mjs for that repo', JSON.stringify(answers().at(-1)), JSON.stringify({ args: ['A-1', '--all', 'the short one'], queue: join(env.DESK_HOME, 'repos', 'acme__alpha', 'queue.json') }));
t('AC6 the resumed ticket is requeued, ready for the next pass', `${res.ok} ${a1.state} ${a1.open_questions} ${a1.park}`, 'true triaged 0 null');
t('AC14 under the supervisor nothing more is asked of the session', `${res.message} ${/requeued; the next pass can spawn it/.test(res.line)}`, 'null true');
t('AC4 desk-q no longer counts it', N.collect().items.some((i) => i.t.key === 'A-1'), false);
const a3 = N.record({ word: 'alpha', ticket: 'A-3', action: 'answer', text: '20, the search page' });
t('AC4 an answered triage item drops off desk-q', `${a3.ok} ${N.collect().items.some((i) => i.t.key === 'A-3')}`, 'true false');

// ---- AC7: a lane C or D park is never requeued, and is offered to desk-ticket
const c2 = N.record({ word: 'alpha', ticket: 'A-2', action: 'resume', text: 'go' });
const o2 = N.record({ word: 'alpha', ticket: 'A-2', action: 'open' });
t('AC7 resume is refused for a lane C park', `${c2.ok} ${queueOf('alpha').tickets['A-2'].state}`, 'false parked');
t('AC7 open names the desk-ticket session', /\/desk-ticket A-2/.test(o2.line), true);
t('AC7 its recommendation is to open it', itemLines.some((l) => l.startsWith('alpha A-2 session') && l.includes('1. open (recommended:')), true);
// DS-297 AC3: a lane C or D park offers open and not-now only; a bare answer would leave it counted.
t('DS-297 AC3 a lane C park offers open, done, drop and not-now, never resume', itemLines.find((l) => l.startsWith('alpha A-2 session'))?.split(' | ').slice(2).join(' | ').replace(/ \([^)]*\)/g, ''), '1. open | 2. done | 3. drop | 4. not-now');
const ca2 = N.record({ word: 'alpha', ticket: 'A-2', action: 'answer', text: 'go' });
t('DS-297 AC3 answer on a lane C park is refused', `${ca2.ok} ${/answer is not an action for a session item/.test(ca2.line)}`, 'false true');

// ---- AC8: "not now" goes in the not-now register
const n6 = N.record({ word: 'alpha', ticket: 'A-6', action: 'not-now' });
const reg = readFileSync(join(env.HOME, '.desk-autopilot', 'acme__alpha', 'not-now.jsonl'), 'utf8');
t('AC8 a parked item put off is in the register, through answer.mjs', `${n6.ok} ${reg.includes('PRODUCTION BROKEN: checkout returns 500')} ${answers().at(-1).args.join(' ')}`, 'true true A-6 --all not now');
const n4 = N.record({ word: 'alpha', ticket: 'A-4', action: 'not-now' });
t('AC8 a hold put off is in the register too, and stays held', `${n4.ok} ${readFileSync(join(env.HOME, '.desk-autopilot', 'acme__alpha', 'not-now.jsonl'), 'utf8').includes('"ticket":"A-4"')} ${queueOf('alpha').tickets['A-4'].held_by}`, 'true true A-9');
// DS-324 AC1, AC3: a put-off item is not listed again, on this run or a later one, and the count leaves it out.
const offList = here('list', 'alpha');
t('DS-324 AC1 a put-off park and hold are not listed', `${N.collect({ word: 'alpha' }).items.some((i) => ['A-4', 'A-6'].includes(i.t.key))} ${/^alpha A-[46] /m.test(offList.out)}`, 'false false');
t('DS-324 AC1 the count line leaves them out and says so', offList.out.trim().split('\n').at(-1), `${offList.out.split('\n').filter((l) => / \| /.test(l)).length} items in 1 repo. 2 put off with not-now, left out until they change.`);
t('DS-324 AC3 a later run with nothing changed still leaves them out', N.collect({ word: 'alpha', repos: loadRepos(NOW + 86400000) }).items.some((i) => ['A-4', 'A-6'].includes(i.t.key)), false);

// ---- A spine approval runs as its own repo, and what is left for the person is shown, not refused
const s7 = N.record({ word: 'alpha', ticket: 'A-7', action: 'approve' });
// The listings above read each repo's red-main issues (`issue list`); the approve's own call is the rest.
const gh = (existsSync(GH_LOG) ? readFileSync(GH_LOG, 'utf8') : '').split('\n').filter((l) => !l.startsWith('issue list ')).join('\n');
t('approve undrafts the PR in the spine\'s repo, under its config, not this checkout\'s', gh.trim(), 'pr ready 41 --repo acme/alpha');
t('approve that leaves the merge to the person is recorded, and says so', `${s7.ok} ${queueOf('alpha').tickets['A-7'].state} ${/merge PR #41 yourself/.test(s7.line)}`, 'true done true');

// ---- AC9: a named repo asks only about its own items
t('AC9 one repo', N.collect({ word: 'beta' }).items.map((i) => `${i.r.name} ${i.t.key}`).join(), 'beta B-1');

// ---- AC10: nothing needing the person is one line
t('AC10 nothing in a named repo', here('list', 'delta').out.trim(), 'Nothing needs you in delta.');
const quiet = loadRepos().filter((r) => ['delta', 'epsilon'].includes(r.name));
t('AC10 nothing anywhere', N.listText(N.collect({ repos: quiet })), 'Nothing needs you.');

// ---- AC15: a live session's batch is not requeued; the session is named to message
const b1 = cli('record', 'beta', 'B-1', 'resume', 'the v2 one');
t('AC15 answered, not requeued', `${b1.code} ${queueOf('beta').tickets['B-1'].state} ${answers().at(-1).args.join(' ')}`, '0 parked B-1 --all the v2 one');
t('AC15 the session to message is named, with the requeue', /^MESSAGE beta-batch: B-1 was answered .*queue\.mjs requeue B-1/m.test(b1.out), true);
// DS-737: a record that succeeds from the command line goes to the machine's records log, readable
// only by this user; one refused is not logged.
const recordsLog = join(env.HOME, '.desk-autopilot', 'needs-you-records.jsonl');
const logged737 = () => (existsSync(recordsLog) ? readFileSync(recordsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const b1Log = logged737().at(-1);
t('DS-737 the record is logged with its batch, key, action and first line', JSON.stringify([b1Log?.batch, b1Log?.key, b1Log?.action, b1Log?.line, !Number.isNaN(Date.parse(b1Log?.at))]),
  JSON.stringify(['beta', 'B-1', 'resume', b1.out.split('\n')[0], true]));
t('DS-737 the records log is chmod 600', (statSync(recordsLog).mode & 0o777).toString(8), '600');
t('DS-737 readRecords reads it back', N.readRecords({ path: recordsLog }).at(-1)?.key, 'B-1');
t('DS-737 readRecords leaves out entries before `since`', N.readRecords({ path: recordsLog, since: Date.now() + 60_000 }).length, 0);
const nLogged = logged737().length;
cli('record', 'nosuchrepo', 'Z-1', 'done');
t('DS-737 a refused record is not logged', logged737().length, nLogged);
// DS-297 AC1: marked answered, so desk-q shows it waiting on the session, and it is not asked again.
const betaRow = () => loadRepos().find((r) => r.name === 'beta').rows.find((x) => x.t.key === 'B-1');
t('DS-297 AC1 the park is marked answered', typeof queueOf('beta').tickets['B-1'].park?.answered, 'string');
t('DS-297 AC1 desk-q shows it waiting, not needing you', betaRow().k, 'waiting');
t('DS-297 AC1 desk-needs-you does not ask about it again', N.collect().items.some((i) => i.t.key === 'B-1'), false);
const { ticketScreen, shownState } = await import('../desk/bin/desk-q.mjs');
t('DS-297 AC1 with passes stopped, nothing will requeue it, so it needs you again', shownState(queueOf('beta'), queueOf('beta').tickets['B-1'], { live: false }), 'needs');
t('DS-297 AC1 its desk-q page says which session it waits on', ticketScreen(loadRepos().find((r) => r.name === 'beta'), 'B-1', { width: 160 }).includes('Moves without you: answered: waiting for session beta-batch to requeue it'), true);

// ---- AC16, AC6: passes stopped: the answer is recorded, requeued, and the end says how to resume
const g1 = N.record({ word: 'gamma', ticket: 'G-1', action: 'resume', text: 'retry' });
t('AC6 requeued in a stopped repo', `${g1.ok} ${queueOf('gamma').tickets['G-1'].state}`, 'true triaged');
t('AC16 the record line says passes are stopped', /Passes are stopped in gamma/.test(g1.line), true);

// ---- AC11: the end prints the desk-q count left, then each stopped repo and how to resume it
const left = cli('left').out.trim().split('\n');
// A-1, A-3, A-7, B-1 and G-1 are settled; A-4 and A-6 are put off; A-2 and A-8 still need you, and so do
// gamma's stopped passes (#911): G-1 requeued waits on a pass its session no longer runs.
t('AC11 (DS-324 AC4) the count left is what list prints', left[0], 'desk-q counts 3 items needing you. 2 put off with not-now, left out until they change.');
t('DS-324 AC4 left matches list', N.collect().items.map((i) => i.t.key).sort().join(), 'A-2,A-8,stalled');

// ---- desk-q's NEEDS YOU and left's count are one number, the put-off items said beside it
const { overview } = await import('../desk/bin/desk-q.mjs');
const home = () => overview(loadRepos(), { now: NOW, avail: 30 }).split('\n');
// The cell ends where its right-aligned header does.
const needsCell = () => {
  const h = home(), end = h.find((l) => l.includes('NEEDS YOU')).indexOf('NEEDS YOU') + 'NEEDS YOU'.length;
  return h.find((l) => l.startsWith('  alpha '))?.slice(0, end).match(/(\d+(?: \(\+\d+ put off\))?)$/)?.[1];
};
t('DS-376 AC1 the NEEDS YOU cell shows what needs you, then how many are put off', needsCell(), '2 (+2 put off)');
t('DS-376 AC1 the header counts what needs you, as the cell does', home().find((l) => !l.startsWith(' ✕ '))?.startsWith('◆ 3 tickets need you'), true);
t('DS-376 AC2 left attributes to desk-q the count its table shows', `${left[0].match(/^desk-q counts (\d+) /)?.[1]} ${N.needsCount(loadRepos().find((r) => r.name === 'alpha'))?.shown}`, '3 2');

// ---- DS-324 AC2: a put-off item comes back once its blocker or its inputs change
const aq = queueOf('alpha');
// Done with its PR closed unmerged: a blocker that finished with no PR is its own item (DS-897), not the hold's.
aq.tickets['A-9'] = { key: 'A-9', state: 'done', lane: 'A', added_at: minsAgo(600), result: { pr: 9 }, pr_status: { pr: 9, state: 'CLOSED' } };
aq.tickets['A-6'].park.inputs = { 'pr-head': 'bbb' };
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__alpha', 'queue.json'), JSON.stringify(aq));
const back = N.collect({ word: 'alpha' }).items;
t('DS-324 AC2 a hold whose blocker went done is listed again, saying what changed', /^#9 was closed unmerged: let it start \(Changed since it was put off on \d{4}-\d\d-\d\d: blockers A-9:none → A-9:done; need .*\.\)$/.test(back.find((i) => i.t.key === 'A-4')?.need ?? ''), true);
t('DS-324 AC2 a park whose inputs changed is listed again, saying what changed', /^PRODUCTION BROKEN: checkout returns 500 \(Changed since it was put off on \d{4}-\d\d-\d\d: pr-head \(new\) → bbb\.\)$/.test(back.find((i) => i.t.key === 'A-6')?.need ?? ''), true);
// A-9's own closed PR is one more item beside them.
t('DS-376 AC3, AC4 both count the changed ones as needing you, and the cell is the count alone with none put off',
  `${needsCell()} ${N.needsCount(loadRepos().find((r) => r.name === 'alpha')).shown} ${back.length} ${here('left', 'alpha').out.split('\n')[0]}`, '5 5 5 desk-q counts 5 items needing you in alpha.');
// DS-324 AC1, AC3: two holds with the same words are put off each on its own; the second does not bring the first back.
const held = (k) => ({ key: k, state: 'parked', lane: 'A', held_by: 'A-9', added_at: minsAgo(25), park: { question: `held by orchestrator: blocked by A-9 — starts once their PRs merge (${k})` } });
const tq = queueOf('alpha');
tq.tickets['A-10'] = held('A-10');
tq.tickets['A-11'] = held('A-11');
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__alpha', 'queue.json'), JSON.stringify(tq));
const twins = () => N.collect({ word: 'alpha' }).items.filter((i) => ['A-10', 'A-11'].includes(i.t.key));
t('DS-324 two holds share a need', twins().map((i) => i.need).join(' | '), '#9 was closed unmerged: let it start | #9 was closed unmerged: let it start');
N.record({ word: 'alpha', ticket: 'A-10', action: 'not-now' });
N.record({ word: 'alpha', ticket: 'A-11', action: 'not-now' });
t('DS-324 AC1 both are left out once both are put off', twins().length, 0);
delete tq.tickets['A-10'];
delete tq.tickets['A-11'];
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__alpha', 'queue.json'), JSON.stringify(tq));
t('AC16 the last line says passes are stopped in gamma and how to resume', /^Passes are stopped in gamma, .* To resume: run \/desk-autopilot in gamma\.$/.test(left.at(-1)), true);

// ---- DS-297 AC2: once the session requeues the answered ticket, it moves on as any requeued ticket does
const rq = spawnSync(process.execPath, [join(REAL_BIN, 'queue.mjs'), 'requeue', 'B-1'], { encoding: 'utf8',
  env: { ...process.env, DESK_QUEUE: join(env.DESK_HOME, 'repos', 'acme__beta', 'queue.json'), DESK_AUTOPILOT_STATE: join(env.HOME, '.desk-autopilot', 'acme__beta') } });
const b1q = queueOf('beta').tickets['B-1'];
t('DS-297 AC2 the session\'s requeue clears the answered park', `${rq.status} ${b1q.state} ${b1q.park}`, '0 triaged null');
t('DS-297 AC2 desk-q shows it ready', betaRow().k, 'ready');

// ---- DS-310 AC3: a park in a named batch names that batch, and its answer is recorded there
const xq = join(env.DESK_HOME, 'repos', 'acme__alpha', 'batches', 'X-1', 'queue.json');
const xs = join(env.HOME, '.desk-autopilot', 'acme__alpha', 'batches', 'X-1');
mkdirSync(dirname(xq), { recursive: true });
mkdirSync(join(xs, 'orchestrators'), { recursive: true });
writeFileSync(xq, JSON.stringify({ version: 1, batch: 'x1-batch', base: 'feat/x', concurrency: 1, supervised: true, tickets: {
  'X-2': { key: 'X-2', added_at: minsAgo(600), ...parked('A', 400, 'Which banner?') },
  'X-3': { key: 'X-3', added_at: minsAgo(600), ...parked('A', 5, 'Which footer?') } } }));
writeFileSync(join(xs, 'orchestrators', 'q.json'), JSON.stringify({ queue: xq, batch: 'x1-batch', pid: 1, at: minsAgo(1) }));
const xList = here('list', 'alpha');
t('DS-310 AC3 the item names the named batch, as record takes it', xList.out.split('\n').some((l) => l.startsWith('alpha:X-1 X-2 parked') && l.includes('| Which banner? |')), true);
t('DS-310 AC3 the repo\'s name lists its standing batch\'s items and the named batch\'s', `${xList.out.includes('\nalpha A-2 ')} ${/^@ alpha · X-1 \(feat\/x\): run by the supervisor/m.test(xList.out)}`, 'true true');
t('DS-310 AC3 the named batch on its own lists only its items', cli('list', 'alpha:X-1').out.split('\n').filter((l) => / \| /.test(l)).map((l) => l.split(' ')[1]).join(), 'X-2,X-3');
const x2 = cli('record', 'alpha:X-1', 'X-2', 'resume', 'the red one');
const xQueue = () => JSON.parse(readFileSync(xq, 'utf8'));
t('DS-310 AC3 the answer went through answer.mjs for the named batch', JSON.stringify(answers().at(-1)), JSON.stringify({ args: ['X-2', '--all', 'the red one'], queue: xq }));
t('DS-310 AC3 the ticket is requeued in the named batch', `${x2.code} ${xQueue().tickets['X-2'].state}`, '0 triaged');
const x3 = N.record({ word: 'alpha', ticket: 'X-3', action: 'resume', text: 'the plain one' });
t('DS-310 AC3 a repo\'s name finds the batch that holds the ticket', `${x3.ok} ${answers().at(-1).queue === xq} ${xQueue().tickets['X-3'].state} ${queueOf('alpha').tickets['X-3']}`, 'true true triaged undefined');
// DS-737: the records log names the batch the answer went to as list --json does, however the repo was typed.
writeFileSync(xq, JSON.stringify({ ...xQueue(), tickets: { ...xQueue().tickets, 'X-4': { key: 'X-4', added_at: minsAgo(600), ...parked('A', 5, 'Which header?') } } }));
const x4 = cli('record', 'ALPHA', 'X-4', 'resume', 'the tall one');
const x4Log = existsSync(join(env.HOME, '.desk-autopilot', 'needs-you-records.jsonl'))
  ? JSON.parse(readFileSync(join(env.HOME, '.desk-autopilot', 'needs-you-records.jsonl'), 'utf8').trim().split('\n').at(-1)) : null;
t('DS-737 a record typed with the repo\'s name logs the named batch that holds the ticket', `${x4.code} ${x4Log?.key} ${x4Log?.batch}`, '0 X-4 alpha:X-1');

// ---- DS-279: every row desk-q puts in Needs you is asked about: a worker that gave up, and a PR only you move.
put('eta', { port: 3700, beat: 1, supervised: true, tickets: {
  'E-1': { state: 'failed', lane: 'A', park: { question: 'tests red', since: minsAgo(15) } },
  'E-2': { state: 'done', lane: 'A', result: { pr: 61 }, pr_status: { pr: 61, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', checks: [{ name: 'build', status: 'completed', conclusion: 'success' }], at: minsAgo(1) } },
} });
put('theta', { port: 3800, beat: 1, supervised: true, project: 'X', tickets: {
  'H-1': { state: 'running', lane: 'A' },
  'H-2': { state: 'parked', lane: 'A', held_by: 'H-1', open_questions: 1, outside_blockers: [{ key: 'X-9', assignee: null }], park: { question: 'held by orchestrator: blocked by H-1 — starts once their PRs merge' } },
} });
const NN = await import('../desk/bin/not-now.mjs');
const { pushList } = await import('../desk/bin/needs-you-contract.mjs');
const thetaState = join(env.HOME, '.desk-autopilot', 'acme__theta');
// A put-off under the outside question's triage key, with its start-anyway need and no blocker input.
NN.addPutOff(NN.putOffEntry({ question: 'H-2 triage', ticket: 'H-2', cause: 'triage', subject: '', inputs: { ticket: 'H-2', need: 'held by X-9, outside this batch: start anyway?' } }), thetaState);
// A blocker another batch of the repo holds: something works it, so there is nothing to admit.
const yq = join(env.DESK_HOME, 'repos', 'acme__theta', 'batches', 'Y-B', 'queue.json');
mkdirSync(dirname(yq), { recursive: true });
writeFileSync(yq, JSON.stringify({ version: 1, batch: 'yb-batch', base: 'feat/y', concurrency: 1, supervised: true, tickets: { 'Y-1': { key: 'Y-1', state: 'running', lane: 'A', added_at: minsAgo(60) } } }));
const thq = queueOf('theta');
thq.tickets['H-3'] = { key: 'H-3', state: 'triaged', lane: 'A', open_questions: 1, added_at: minsAgo(50), outside_blockers: [{ key: 'Y-1', category: 'indeterminate' }] };
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__theta', 'queue.json'), JSON.stringify(thq));
const theta = () => Object.fromEntries(N.collect({ word: 'theta' }).items.map((i) => [i.t.key, i]));
const h2 = theta()['H-2'];
t('DS-401 AC3 (DS-279) a ticket held by an open ticket in no batch is a held row naming its state, recommending admitting it',
  `${h2?.kind} | ${h2?.need} | ${h2?.actions.map((a) => a[0]).join()} | ${h2?.actions[0][1]}`,
  'held | held by X-9 (to do, in no batch), outside this batch | admit,answer,not-now | X-9 is in no batch, so nothing works it: admitting queues it for a worker');
t('DS-401 its put-off as the old outside question no longer hides it (KAN-609)', h2 != null, true);
t('DS-401 AC3 a blocker another batch holds is named there, and offers no admit', `${theta()['H-3']?.kind} | ${theta()['H-3']?.need} | ${theta()['H-3']?.actions.map((a) => a[0]).join()}`,
  'held | held by Y-1 (in progress, in batch Y-B), outside this batch | answer,not-now');
const ad2 = N.record({ word: 'theta', ticket: 'H-2', action: 'admit' });
t('DS-401 AC3 admit records nothing and names the /desk-admit to run', `${ad2.ok} ${/nothing recorded\. Run \/desk-admit X-9 in .*; H-2 stays held until it is Done/.test(ad2.line)} ${queueOf('theta').tickets['H-2'].state}`, 'true true parked');
t('DS-401 admit is refused where no blocker is in no batch', N.record({ word: 'theta', ticket: 'H-3', action: 'admit' }).ok, false);
N.record({ word: 'theta', ticket: 'H-2', action: 'not-now' });
t('DS-401 AC4 put off as a held row, with nothing changed, it stays put off', theta()['H-2'], undefined);
const moveBlocker = (category) => { const q = queueOf('theta'); q.tickets['H-2'].outside_blockers = [{ key: 'X-9', category }]; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__theta', 'queue.json'), JSON.stringify(q)); };
moveBlocker('indeterminate');
t('DS-401 AC2 (DS-599) a blocker moving to In Progress is no longer yours to queue, so it is listed again, saying what changed',
  /\(Changed since it was put off on \d{4}-\d\d-\d\d: blockers H-1:open,X-9:open\+yours → H-1:open,X-9:open\.\)$/.test(theta()['H-2']?.need ?? ''), true);
N.record({ word: 'theta', ticket: 'H-2', action: 'not-now' });
moveBlocker('new');
t('DS-401 AC2 an outside blocker moving in flight (In Progress to To Do), still not yours, leaves it put off', theta()['H-2'], undefined);
moveBlocker('done');
t('DS-401 AC2 once its outside blocker is Done it is listed again, saying what changed',
  /\(Changed since it was put off on \d{4}-\d\d-\d\d: blockers H-1:open,X-9:open → H-1:open,X-9:done\.\)$/.test(theta()['H-2']?.need ?? ''), true);
// Admit is recommended only for a blocker in no batch that is the person's to queue: in To Do, in this
// repo's Jira project, and unassigned or theirs. Otherwise nothing is (DS-1113): admit is offered, and
// not-now, last, names why in its note.
const outsideOne = (b) => ({ state: 'triaged', lane: 'A', open_questions: 1, outside_blockers: [b] });
put('admit599', { port: 3860, beat: 1, supervised: true, project: 'P', owner: 'Ben Example', tickets: {
  'A-1': outsideOne({ key: 'P-1', category: 'new', assignee: 'Sam Other' }),
  'A-2': outsideOne({ key: 'P-2', category: 'new', assignee: 'Ben Example' }),
  'A-3': outsideOne({ key: 'P-3', category: 'indeterminate', assignee: 'Ben Example' }),
  'A-4': outsideOne({ key: 'Q-4', category: 'new', assignee: null }),
  'A-5': outsideOne({ key: 'P-5', category: 'new' }),
} });
const a599 = Object.fromEntries(N.collect({ word: 'admit599' }).items.map((i) => [i.t.key, i]));
// Its actions, then the recommended one's reason (none where nothing is), then not-now's note where it has one.
const lead599 = (k) => { const as = a599[k]?.actions ?? []; const nn = as.find(([n]) => n === 'not-now')?.[2]; return `${as.map((a) => a[0]).join()} | ${as.find((a) => a[1] != null)?.[1] ?? 'none'}${nn ? ` | ${nn}` : ''}`; };
const admit599 = (k) => { const a = a599[k]?.actions.find(([n]) => n === 'admit'); return a ? `${a[1]} | ${a[2] != null}` : 'none'; };
t('DS-599 AC1 DS-1113 AC2 a blocker in no batch assigned to someone else recommends nothing, and not-now, last, names the assignee', lead599('A-1'),
  'admit,answer,not-now | none | P-1: it is assigned to Sam Other. So it is not yours to queue here; not-now puts this off until a blocker moves');
t('DS-599 AC1 admit is still offered, without a recommendation', admit599('A-1'), 'null | true');
t('DS-599 AC2 a blocker in no batch in To Do assigned to the person recommends admit', lead599('A-2'),
  'admit,answer,not-now | P-2 is in no batch, so nothing works it: admitting queues it for a worker');
t('DS-599 AC3 a blocker in progress does not recommend admit', lead599('A-3'), 'admit,answer,not-now | none | P-3: it is in progress. So it is not yours to queue here; not-now puts this off until a blocker moves');
t('DS-599 AC4 a blocker in another Jira project does not recommend admit', lead599('A-4'), 'admit,answer,not-now | none | Q-4: it is in Jira project Q, not P. So it is not yours to queue here; not-now puts this off until a blocker moves');
t('DS-599 AC5 a blocker whose assignee was not read does not recommend admit', lead599('A-5'), 'admit,answer,not-now | none | P-5: its assignee could not be read. So it is not yours to queue here; not-now puts this off until a blocker moves');
t('DS-1113 AC2 every item lists not-now last, never recommended',
  Object.values(a599).every((i) => i.actions.at(-1)[0] === 'not-now' && i.actions.at(-1)[1] == null), true);
t('DS-1113 AC2 notNowLast moves not-now last and keeps a reason it gave as its note',
  JSON.stringify(N.notNowLast([['not-now', 'why'], ['done', 'x'], ['move']])), JSON.stringify([['done', 'x'], ['move'], ['not-now', null, 'why']]));
t('DS-599 admit, offered unrecommended, still names the /desk-admit to run', /Run \/desk-admit P-1 in /.test(N.record({ word: 'admit599', ticket: 'A-1', action: 'admit' }).line ?? ''), true);
const a599now = () => Object.fromEntries(N.collect({ word: 'admit599' }).items.map((i) => [i.t.key, i]));
const reassign599 = (assignee) => { const q = queueOf('admit599'); q.tickets['A-1'].outside_blockers = [{ key: 'P-1', category: 'new', assignee }]; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__admit599', 'queue.json'), JSON.stringify(q)); };
N.record({ word: 'admit599', ticket: 'A-1', action: 'not-now' });
t('DS-599 put off as someone else\'s, it stays put off while the blocker is still theirs', a599now()['A-1'], undefined);
t('DS-1113 AC1 a put-off ticket row, not only a repo-level item, is in putOffItems with its kind and date',
  N.putOffItems(loadRepos().find((r) => r.name === 'admit599')).map((i) => `${i.key} ${i.kind} ${typeof i.at} ${i.held}`).join(' | '), 'A-1 held string 0');
reassign599('Alex Else');
t('DS-599 a blocker passed to another person who is not you does not bring it back', a599now()['A-1'], undefined);
reassign599(null);
t('DS-599 once that blocker is unassigned it is listed again, recommending admit and saying what changed',
  `${a599now()['A-1']?.actions[0][0]} | ${/\(Changed since it was put off on \d{4}-\d\d-\d\d: blockers P-1:open → P-1:open\+yours\.\)$/.test(a599now()['A-1']?.need ?? '')}`, 'admit | true');
// DS-669: a ticket held inside its batch with a triage question of its own is asked that question.
put('zeta', { port: 3850, beat: 1, supervised: true, tickets: {
  'Z-1': { state: 'running', lane: 'A' },
  'Z-2': { state: 'parked', lane: 'A', held_by: 'Z-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by Z-1 — starts once their PRs merge' } },
  'Z-3': { state: 'parked', lane: 'A', held_by: 'Z-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by Z-1 — starts once their PRs merge' } },
}, triage: { 'Z-2': { summary: 'Audit runs', unknowns: ['What is the cost of one blind audit run?'] } } });
const zeta = () => Object.fromEntries(N.collect({ word: 'zeta' }).items.map((i) => [i.t.key, i]));
t('DS-669 AC1 a held, parked ticket\'s item is its triage question word for word', `${zeta()['Z-2']?.kind} | ${zeta()['Z-2']?.need}`, 'triage | What is the cost of one blind audit run?');
t('DS-669 AC3 with no triage record it still reads as a count', zeta()['Z-3']?.need, '1 triage question(s) open');
N.record({ word: 'zeta', ticket: 'Z-2', action: 'not-now' });
t('DS-669 put off, it stays put off while nothing changes', zeta()['Z-2'], undefined);
const zq = queueOf('zeta');
zq.tickets['Z-1'].state = 'parked';
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__zeta', 'queue.json'), JSON.stringify(zq));
t('DS-669 a blocker moving between in-flight stages leaves it put off', zeta()['Z-2'], undefined);
zq.tickets['Z-1'].state = 'done';
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__zeta', 'queue.json'), JSON.stringify(zq));
const { openQuestions: digestQuestions } = await import('../desk/bin/digest.mjs');
const zetaRepo = { slug: 'acme__zeta', state: join(env.HOME, '.desk-autopilot', 'acme__zeta'), queue: join(env.DESK_HOME, 'repos', 'acme__zeta', 'queue.json') };
const zDigest = digestQuestions(zetaRepo).find((q) => q.ticket === 'Z-2');
const zEntry = [...NN.readRegister(zetaRepo.state).entries.values()].find((x) => x.ticket === 'Z-2');
t('DS-669 AC4 once a blocker is done it comes back quoting the question', /^What is the cost of one blind audit run\? \(Changed since it was put off/.test(zeta()['Z-2']?.need ?? ''), true);
t('DS-669 AC4 its not-now entry is keyed to the digest\'s text for the same question', `${zDigest?.kind} | ${zEntry?.inputs?.need === zDigest?.text}`, 'triage | true');

const e = N.collect({ word: 'eta' });
const { needsRows } = await import('../desk/bin/desk-q.mjs');
t('DS-279 a stopped worker and a PR to merge are items, as many as desk-q counts', `${e.items.map((i) => `${i.t.key} ${i.kind} ${i.need}`).join(' | ')} | ${needsRows(e.named).length}`,
  'E-2 pr PR #61 has its check green, and desk may not merge in this repo. Merge it on GitHub; the ticket is then done. | E-1 stopped worker stopped: tests red | 2');
// DS-1015: where §3 grants merging and a session runs the batch's passes with no merge driver, a green
// PR waits on whoever merges for the batch, not on the person; without the grant it is still theirs.
const green1015 = { state: 'done', lane: 'A', result: { pr: 71 }, pr_status: { pr: 71, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', checks: [{ name: 'build', status: 'completed', conclusion: 'success' }], at: minsAgo(1) } };
put('granted1015', { port: 3710, beat: 1, merge: 'yes', tickets: { 'G-1': green1015 } });
put('ungranted1015', { port: 3720, beat: 1, tickets: { 'G-1': green1015 } });
const g1015 = N.collect({ word: 'granted1015' }), u1015 = N.collect({ word: 'ungranted1015' });
t('DS-1015 AC1 a green PR in a granted session-run batch with no merge driver is not the person\'s to merge',
  `${g1015.items.map((i) => i.need).join(' | ')}|${needsRows(g1015.named).length} ${g1015.named?.ctx?.batchMerges}`, '|0 true');
t('DS-1015 AC2 with the merge rows not yes, a green PR keeps today\'s wording', u1015.items.map((i) => i.need).join(' | '),
  'PR #71 has its check green, and desk may not merge in this repo. Merge it on GitHub; the ticket is then done.');
t('DS-1015 AC3 needs-you shows the PR as desk-q\'s Merging row does, outside the person\'s items, in the list and its JSON',
  `${N.listText(g1015)} | ${JSON.stringify(N.listItems({ word: 'granted1015', reads: null }).moving)} | ${/Moves without you/.test(N.listText(u1015))}`,
  'Nothing needs you in granted1015. Moves without you: PR #71 (G-1), 1 check passed · waits on whoever merges for the batch.'
  + ' | [{"batch":"granted1015","key":"G-1","pr":71,"text":"1 check passed · waits on whoever merges for the batch"}] | false');
// With §4 Merge holds set no driver has read the PR's files against them, so the words say a hold makes it the person's.
put('holds1015', { port: 3730, beat: 1, merge: 'yes', holds: ['backend/**: build the images first'], tickets: { 'G-1': green1015 } });
t('DS-1015 a granted batch with merge holds and no merge driver says a hold covering its files makes the PR the person\'s',
  N.listText(N.collect({ word: 'holds1015' })),
  'Nothing needs you in holds1015. Moves without you: PR #71 (G-1), 1 check passed · waits on whoever merges for the batch, or on a person where a merge hold covers its files.');
// A red-base repair kept for a flaky check says so, and names the attempts, whether or not it needs the person.
const flaky1943 = { flaky: { base: 'main', check: 'build', run: '9', url: null, sha: 'abc', failed: 1, passed: 2 } };
const words1943 = '"build" is a flaky check on main: attempt 1 of run 9 failed and attempt 2 passed, both at commit abc';
put('flaky1943', { port: 3740, beat: 1, merge: 'yes', tickets: {
  'base-red-main': { ...green1015, ...flaky1943 },
  'base-red-main-20261201000000': { state: 'parked', lane: 'A', park: { question: 'Which way?' }, ...flaky1943 },
} });
const f1943 = N.collect({ word: 'flaky1943' });
t('DS-1943 AC3 a repair kept for a flake says so where it moves without the person, and on its item where it is theirs',
  `${f1943.moving.map((m) => `${m.key} ${m.text}`).join(' | ')} || ${f1943.items.map((i) => `${i.t.key} ${i.note.endsWith(`${words1943}.`)}`).join(' | ')}`,
  `base-red-main 1 check passed · waits on whoever merges for the batch; ${words1943} || base-red-main-20261201000000 true`);
// One that no item or moving row covers is said on a line of its own: done with its push refused, or put off.
put('flakynopr1943', { port: 3750, beat: 1, merge: 'yes', tickets: {
  'base-red-main': { state: 'done', lane: 'A', result: { pr: null }, push_owed: 'yes', ...flaky1943 },
  'base-red-main-20261201000000': { state: 'parked', lane: 'A', park: { question: 'Which way?' }, ...flaky1943 },
} });
const n1943 = () => N.collect({ word: 'flakynopr1943' });
const flakyKeys = (c) => c.flaky.map((m) => m.key).join();
t('DS-1943 AC3 a kept repair with no PR is said to be flaky in the list and its JSON, and one with its own item only there',
  `${N.listText(n1943()).includes(` Kept for a flaky check: base-red-main, ${words1943}.`)} ${JSON.stringify(N.listItems({ word: 'flakynopr1943', reads: null }).flaky)}`,
  `true ${JSON.stringify([{ batch: 'flakynopr1943', key: 'base-red-main', pr: null, text: words1943 }])}`);
N.record({ word: 'flakynopr1943', ticket: 'base-red-main-20261201000000', action: 'not-now' });
t('DS-1943 AC3 a parked one put off, so no longer its own item, is said there too', `${n1943().items.length} ${flakyKeys(n1943())}`, '0 base-red-main,base-red-main-20261201000000');
const rq1 = N.record({ word: 'eta', ticket: 'E-1', action: 'requeue' });
t('DS-279 requeue sends a stopped worker\'s ticket back, under the supervisor', `${rq1.ok} ${queueOf('eta').tickets['E-1'].state !== 'failed'} ${N.collect({ word: 'eta' }).items.some((i) => i.t.key === 'E-1')}`, 'true true false');
// DS-554: a failed ticket's item quotes the reason the pass recorded on it, and one with none says so.
put('failwhy554', { port: 5554, beat: 1, supervised: true, tickets: {
  'F-1': { state: 'failed', lane: 'A', failed: { why: 'killed before it finished (its process died while the computer stayed up), with no marker and no open PR on fix/F-1 (ended after its preflight with no output, exit code 1). Resuming is off', exit: 1 } },
  'F-2': { state: 'failed', lane: 'A' },
} });
const fw = Object.fromEntries(N.collect({ word: 'failwhy554' }).items.map((i) => [i.t.key, `${i.kind} ${i.need}`]));
t('DS-554 AC1 a failed ticket\'s item gives its recorded reason and exit code', /^stopped worker stopped: .*ended after its preflight with no output, exit code 1\)\. Resuming is off · requeue it$/.test(fw['F-1'] ?? ''), true);
t('DS-554 AC3 a failed ticket with no reason recorded says so, never an empty one', fw['F-2'], 'stopped worker stopped: no reason was recorded: read its worker log, logs/F-2.log · requeue it');
onGitHub(61, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: null });
const d61 = N.record({ word: 'eta', ticket: 'E-2', action: 'done' });
t('DS-279 (DS-378 AC1) done on a PR only you move reads it on GitHub and says it is still unmerged', `${d61.ok} ${/GitHub still shows PR #61 unmerged, so it stays on your list/.test(d61.line)}`, 'false true');
// DS-324 AC1, AC2: a PR put off is left out until its head moves.
const eq = () => join(env.DESK_HOME, 'repos', 'acme__eta', 'queue.json');
const moveHead = (h) => { const q = queueOf('eta'); q.tickets['E-2'].pr_status.head = h; writeFileSync(eq(), JSON.stringify(q)); };
moveHead('aaa');
const pe2 = N.record({ word: 'eta', ticket: 'E-2', action: 'not-now' });
t('DS-324 AC1 a PR put off is not listed', `${pe2.ok} ${N.collect({ word: 'eta' }).items.some((i) => i.t.key === 'E-2')}`, 'true false');
// Its need's words change with its checks (a running check's age among them); its head has not moved.
const ckq = queueOf('eta');
ckq.tickets['E-2'].pr_status.checks = [{ name: 'build', status: 'in_progress', conclusion: null, startedAt: minsAgo(5) }];
writeFileSync(eq(), JSON.stringify(ckq));
t('DS-324 AC3 a PR whose checks moved but head did not stays left out', N.collect({ word: 'eta' }).items.some((i) => i.t.key === 'E-2'), false);
moveHead('bbb');
t('DS-324 AC2 a PR whose head moved is listed again, saying so', /pr-head aaa → bbb/.test(N.collect({ word: 'eta' }).items.find((i) => i.t.key === 'E-2')?.need ?? ''), true);

// The merge command every ask to merge PR `pr` of scratch repo `name` gives, which refuses while its clean review ran with
// no Codex seat.
const guardedMerge = (name, pr, { method = '', head = '<sha>' } = {}) => `node ~/.claude/desk/bin/gate.mjs may-arm ${pr} --merge --repo acme/${name} && gh pr merge ${pr} --repo acme/${name}${method} --match-head-commit ${head}`;

// ---- DS-323: a draft whose review left gaps takes the person's call on them; skipped checks on a draft read as CI not running there.
const draftPr = (pr, checks, undraft) => ({ state: 'done', lane: 'A', result: { pr }, undraft,
  pr_status: { pr, state: 'OPEN', url: null, isDraft: true, mergeable: 'MERGEABLE', head: `h${pr}`, checks, at: minsAgo(1) } });
const passed = [{ name: 'build', status: 'completed', conclusion: 'success' }];
put('iota', { port: 3900, beat: 1, supervised: true, tickets: {
  'I-1': draftPr(71, passed, { call: 'person', why: 'its review verdict at abc123456 is not clean (gaps=2)', action: 'settle the findings or gaps on #71' }),
  'I-2': draftPr(72, [{ name: 'test', status: 'completed', conclusion: 'skipped' }, ...passed],
    { call: 'person', why: 'its checks are not green: required check "test" is skipped (skipped does not count)', action: 'fix or re-run the checks on #72' }),
} });
const iota = N.collect({ word: 'iota' }).items;
const i1 = iota.find((i) => i.t.key === 'I-1');
t('DS-323 AC1 a draft with review gaps offers answer first, then done and not-now', `${i1?.need} | ${i1?.actions.map((a) => a[0]).join()}`, 'PR #71 is a draft, and its code review left 2 requirement gaps. The review could not be fetched from GitHub to quote the gaps, so desk sends no worker for them: read them on the PR. Say how to settle them; a worker on the PR carries out your call. | answer,done,resume,not-now');
t('DS-323 AC1 its listed line recommends the answer', here('list', 'iota').out.split('\n').some((l) => l.startsWith('iota I-1 pr') && l.includes('| 1. answer (recommended:')), true);
const i2 = iota.find((i) => i.t.key === 'I-2');
t('DS-323 AC3 a draft an older pass recorded as not green, whose only red checks were skipped, says CI does not run on a draft, and to undraft it', i2?.need, `PR #72 is a draft, and CI does not run on drafts, so its checks were skipped. Undraft it so they run; then merge it once its checks are green, pinned to its head (${guardedMerge('iota', 72)}).`);
t('DS-323 AC1 a PR with no review gaps takes no answer', `${i2?.actions.map((a) => a[0]).join()} ${N.record({ word: 'iota', ticket: 'I-2', action: 'answer', text: 'x' }).ok}`, 'done,resume,not-now false');
const call323 = 'Split gap 1 into its own ticket; fix gap 2 in this PR';
const gr = here('record', 'iota', 'I-1', 'answer', call323);
const i1q = queueOf('iota').tickets['I-1'];
const ghLog = readFileSync(GH_LOG, 'utf8');
t('DS-323 AC2 the answer is posted on the PR', `${gr.code} ${ghLog.includes('pr comment 71 --repo acme/iota --body') && ghLog.includes(`> ${call323}`)}`, '0 true');
t('DS-323 AC2 it is kept in the briefing for the next worker, as the person\'s ruling (issue-1801)', `${JSON.stringify(answers().at(-1).args)} ${readFileSync(join(env.HOME, '.desk-autopilot', 'acme__iota', 'briefings', 'I-1.md'), 'utf8').includes(call323)}`, `${JSON.stringify(['I-1', '--all', '--decision', call323])} true`);
t('DS-323 AC2 and requeued for a worker on the PR, carrying the call', `${i1q.state} ${i1q.fix?.kind} ${i1q.fix?.pr} ${i1q.fix?.head} ${i1q.fix?.answer === call323}`, 'triaged gaps 71 h71 true');
const { fixBrief, fixTask } = await import('../desk/bin/fix-tries.mjs');
t('DS-323 AC2 the fix worker\'s briefing quotes the call, and its task is to carry it out', `${fixBrief(i1q).includes(`> ${call323}`)} ${/carry out the person's call on the review gaps of PR #71/.test(fixTask(i1q))} ${/leave the PR in draft/.test(fixTask(i1q))}`, 'true true true');
t('DS-323 AC2 desk-q no longer counts it as needing you', N.collect({ word: 'iota' }).items.some((i) => i.t.key === 'I-1'), false);

// ---- A draft whose checks were skipped, as CI skips drafts, is no item where desk undrafts it.
{
  const skippedRun = (name) => ({ name, status: 'completed', conclusion: 'skipped' });
  const checks = [skippedRun('tests'), skippedRun('behaviour change')];
  const tickets = {
    'S-1': draftPr(3208, checks, { call: 'checks', failing: [], why: 'its checks are not green: required check "tests" has not reported; no check has completed with success', action: 'fix or re-run the checks on #3208' }),
    'S-2': draftPr(3209, [], { call: 'wait', why: 'checks not listed yet at h3209: required check "tests", which CI skips on a draft; the next pass reads them live', unlisted_since: minsAgo(1) }),
  };
  for (const [name, prReady] of [['skipyes', 'yes'], ['skipask', 'ask']]) put(name, { port: 3920, beat: 1, supervised: true, prReady, required: ['tests'], tickets });
  const items = (word) => N.collect({ word }).items.map((i) => `${i.t.key} ${i.need}`).join(' | ');
  t('DS-2114 AC2 under pr-ready yes neither the skipped nor the waiting draft is an item', items('skipyes'), '');
  t('DS-2114 under pr-ready ask the skipped one is still the person\'s to undraft', items('skipask').startsWith('S-1 PR #3208 is a draft, and CI does not run on drafts, so its checks were skipped. Undraft it') && !items('skipask').includes('S-2'), true);
}

// ---- DS-1241 AC3: the decider's take on a PR's gaps (record answer --by decider) is marked as desk's, not the person's.
put('dkr', { port: 3910, beat: 1, supervised: true, tickets: {
  'D-1': draftPr(81, passed, { call: 'person', why: 'its review verdict at abc123456 is not clean (gaps=1)', action: 'settle the findings or gaps on #81' }),
} });
const dkState = join(env.HOME, '.desk-autopilot', 'acme__dkr');
mkdirSync(join(dkState, 'tickets'), { recursive: true });
const dkTicket = '# D-1\n\n## Decisions\n\n* 2026-12-01 Avi: AC1 stays as written\n';
writeFileSync(join(dkState, 'tickets', 'D-1.md'), dkTicket);
const call1241 = 'AC3: drop the two extra routes from this ticket, as the narrowing comment reads';
t('DS-1241 AC3 --by takes decider only', `${here('record', 'dkr', 'D-1', 'answer', call1241, '--by', 'person').code} ${queueOf('dkr').tickets['D-1'].state}`, '11 done');
const dkr = here('record', 'dkr', 'D-1', 'answer', call1241, '--by', 'decider');
const dkLog = readFileSync(GH_LOG, 'utf8');
const dkComment = dkLog.slice(dkLog.lastIndexOf('pr comment 81 --repo acme/dkr --body'));
t('DS-1241 AC3 the PR comment says it is desk\'s take under autopilot-judgement, not the person\'s call', `${dkr.code} ${dkComment.includes("Desk's take on this PR's review gaps, not the person's call: the review's own recommendation, taken by the decider under config §3 autopilot-judgement")} ${dkComment.includes(`> ${call1241}`)} ${dkComment.includes("The person's call on this PR")}`, '0 true true false');
t('DS-1241 AC3 answer.mjs is told the decider answered', `${answers().at(-1).by} ${answers().at(-1).args.join(' ')}`, `decider D-1 --all --decision ${call1241}`);
t('DS-1241 AC3 the ticket\'s Decisions keep only the person\'s rulings: the decider\'s take is not written there', readFileSync(join(dkState, 'tickets', 'D-1.md'), 'utf8'), dkTicket);
const d1q = queueOf('dkr').tickets['D-1'];
t('DS-1241 AC3 its fix is marked as the decider\'s, and requeued for a worker on the PR', `${d1q.state} ${d1q.fix?.kind} ${d1q.fix?.by} ${d1q.fix?.answer === call1241}`, 'triaged gaps decider true');
t('DS-1241 AC3 the fix worker\'s briefing and task name it as desk\'s take, not the person\'s ruling', `${fixBrief(d1q).includes("Desk took the review's own recommendation on them for the person, under config §3 autopilot-judgement")} ${fixBrief(d1q).includes('The person has ruled')} ${/carry out the call desk took for the person on the review gaps of PR #81/.test(fixTask(d1q))}`, 'true false true');
t('DS-1241 AC3 the person\'s own answer still reads as theirs', `${fixBrief(i1q).includes('The person has ruled on them')} ${NY.prComment('x').startsWith("The person's call on this PR's review gaps")}`, 'true true');
// DS-1490: either comment is one desk wrote, with a fix try of its own, so it is never read as why a PR
// was put back to draft; the same words in a comment the person wrote themselves are.
{
  const { redraftAsk } = await import('../desk/bin/undraft.mjs');
  const after = (body) => redraftAsk({}, [{ at: '2026-12-09T13:00:00Z', by: 'ben' }], [{ author: { login: 'ben' }, createdAt: '2026-12-09T13:05:00Z', body }], { marked: '2026-12-01T00:00:00Z' })?.why ?? null;
  t('DS-1490 a gaps ruling desk-needs-you posted after a redraft, the person\'s or the decider\'s, is no reason for the redraft', `${after(NY.prComment('accept AC2'))} ${after(NY.prComment('accept AC2', 'decider'))} ${after('accept AC2')}`, 'null null accept AC2');
}

// ---- DS-327: a draft whose §4 Check builds build is running, or whose check was re-run after it, is not the person's.
const flowsRed = [{ name: 'Flows image', status: 'completed', conclusion: 'failure' }, ...passed];
put('flows', { port: 4777, beat: 1, supervised: true, tickets: {
  'FL-1': draftPr(81, flowsRed, { call: 'build', why: '"Flows image" red at h81, which §4 Check builds clears: `./scripts/ensure-flows-image.sh` runs at the head, then the check is re-run' }),
  'FL-2': draftPr(82, flowsRed, { call: 'wait', why: 'its check build `./scripts/ensure-flows-image.sh` is running at h82, then "Flows image" is re-run' }),
  'FL-3': draftPr(83, flowsRed, { call: 'rebuilt', why: 'its check build `./scripts/ensure-flows-image.sh` ran at h83, so "Flows image" is re-run' }),
  'FL-4': draftPr(84, flowsRed, { call: 'person', why: 'its check build `./scripts/ensure-flows-image.sh` exited 1 at 9f3c2a1b7: no Docker context', action: 'fix the build, run it at the head of #84, then re-run "Flows image"' }),
} });
const flows = N.collect({ word: 'flows' }).items.map((i) => i.t.key).join();
t('DS-327 AC1 a draft whose check build runs, or whose check was re-run after it, is not listed', flows.includes('FL-1') || flows.includes('FL-2') || flows.includes('FL-3'), false);
t('DS-327 AC2 one whose build failed is, with the command, its exit code and its output', N.collect({ word: 'flows' }).items.find((i) => i.t.key === 'FL-4')?.need,
  'PR #84 is a draft: check build `./scripts/ensure-flows-image.sh` exited 1: no Docker context. Fix the build, run it at the head of #84, then re-run "Flows image"; the next pass then picks it up.');

// ---- KAN-629: a draft whose held screenshots the pass is uploading (undraft.mjs cellCall `upload`) is not the person's.
put('shots', { port: 4779, beat: 1, supervised: true, tickets: {
  'SH-1': draftPr(86, passed, { call: 'upload', why: '1 screenshot cell(s) left: a.png, whose files desk holds in /s/images/SH-1, and the pass uploads them' }),
  'SH-2': draftPr(87, passed, { call: 'person', why: '1 screenshot cell(s) left: a.png, whose files desk holds but could not put in the body', action: 'edit the body of #87 so no `_drag <file>_` cell is left' }),
} });
const shotKeys = N.collect({ word: 'shots' }).items.map((i) => i.t.key).join();
t('KAN-629 a draft whose screenshots the pass is uploading is not listed', shotKeys.includes('SH-1'), false);
t('KAN-629 negative control: one whose cells nothing fills still is', shotKeys.includes('SH-2'), true);

// ---- DS-498: a draft whose check the runner ended (undraft.mjs rerunCall's person calls, as test_undraft.mjs pins them).
const oomRed = [{ name: 'Type-check', status: 'completed', conclusion: 'failure' }, ...passed];
put('runner', { port: 4778, beat: 1, supervised: true, tickets: {
  'RN-1': draftPr(91, oomRed, { call: 'person', why: 'its "Type-check" check was ended by the runner after desk re-ran it at this head: "Type-check" (exit code 137: the runner ran out of memory and killed it)', action: 'give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit), then re-run it on #91' }),
  'RN-4': draftPr(94, oomRed, { call: 'person', why: 'its "Type-check" check was ended by the runner, and GitHub refused desk\'s 2 reruns of it at this head: "Type-check" (exit code 137: the runner ran out of memory and killed it)', action: 're-run it on #94, and if it fails the same way, give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit)' }),
  'RN-2': draftPr(92, oomRed, { call: 'person', why: 'its "Type-check" check was ended by the runner, not its code: "Type-check" (the runner was lost: steps were left unfinished with no error line); config §3 ci-rerun is "no", so desk is not granted a rerun', action: 're-run it on #92, and if it fails the same way, give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit)' }),
  'RN-3': draftPr(93, oomRed, { call: 'rerun', why: 'its checks were ended by the runner, not their code, so they are re-run once: "Type-check" exit code 137: the runner ran out of memory and killed it' }),
} });
const runner = Object.fromEntries(N.collect({ word: 'runner' }).items.map((i) => [i.t.key, i]));
t('DS-498 AC3 killed again after its rerun: says the runner ran out of memory and names the infrastructure fix', runner['RN-1']?.need,
  'PR #91 is a draft, and its "Type-check" check was ended by the runner, not by its code: "Type-check" (exit code 137: the runner ran out of memory and killed it), after desk re-ran it once. Nothing on its branch fixes that: give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit), then re-run it; the next pass then picks it up.');
t('DS-498 AC3 every rerun refused: says so, and names the infrastructure fix', runner['RN-4']?.need,
  'PR #94 is a draft, and its "Type-check" check was ended by the runner, not by its code: "Type-check" (exit code 137: the runner ran out of memory and killed it). GitHub refused desk\'s reruns of it, so re-run it yourself, and if it fails the same way, give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit); the next pass then picks it up.');
t('DS-498 AC3 and never says to fix it on its branch', /fix (?:it|them) on its branch/i.test(`${runner['RN-1']?.need} ${runner['RN-2']?.need} ${runner['RN-4']?.need}`), false);
t('DS-498 AC4 ci-rerun not yes: says reruns are not granted', runner['RN-2']?.need,
  'PR #92 is a draft, and its "Type-check" check was ended by the runner, not by its code: "Type-check" (the runner was lost: steps were left unfinished with no error line). Desk is not granted reruns (config §3 ci-rerun is "no"), so re-run it yourself, and if it fails the same way, give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit); the next pass then picks it up.');
t('DS-498 AC1 a draft whose check is being re-run is not the person\'s', 'RN-3' in runner, false);

// ---- DS-345: a draft whose gaps outlast its fix tries keeps undraft.call `findings` (DS-342's record),
// and still takes the person's call on them; one with findings and no gaps does not.
put('mu', { port: 4200, beat: 1, supervised: true, tickets: {
  'M-1': draftPr(81, passed, { call: 'findings', why: 'its review verdict at 575fa8c5c is not clean (gaps=1)', action: 'settle the findings or gaps on #81' }),
  'M-2': draftPr(82, passed, { call: 'findings', why: 'its review verdict at 575fa8c5c is not clean (p1=1)', action: 'settle the findings on #82' }),
} });
const mu = Object.fromEntries(N.collect({ word: 'mu' }).items.map((i) => [i.t.key, i]));
t('DS-345 AC1 a findings draft with gaps offers answer first', mu['M-1']?.actions.map((a) => a[0]).join(), 'answer,done,resume,not-now');
const call345 = 'Drop the 7-day row for the old subscription; keep the rest';
const mr = here('record', 'mu', 'M-1', 'answer', call345);
const m1q = queueOf('mu').tickets['M-1'];
t('DS-345 AC2 the call is posted on the PR', `${mr.code} ${readFileSync(GH_LOG, 'utf8').includes('pr comment 81 --repo acme/mu --body')}`, '0 true');
t('DS-345 AC2 and a fix worker on the branch is queued with it', `${m1q.state} ${m1q.fix?.kind} ${m1q.fix?.pr} ${m1q.fix?.head} ${m1q.fix?.answer === call345}`, 'triaged gaps 81 h81 true');
t('DS-345 AC3 a findings draft with no gaps keeps its actions', mu['M-2']?.actions.map((a) => a[0]).join(), 'done,resume,not-now');

// ---- A park on a file the person is asked to make is listed; one a script makes is not
const fileQ = 'Please run bash tests/compare_pass.sh on the host and save its output to $DESK_STATE/fixtures/F-1/compare-pass.txt';
const filePark = (question, cond) => { const p = parked('A', 30, question); return { ...p, park: { ...p.park, clears_when: { kind: 'file-exists', root: 'state', ...cond } } }; };
put('file807', { port: 4807, beat: 1, supervised: true, tickets: {
  'F-1': filePark(fileQ, { path: 'fixtures/F-1/compare-pass.txt', person: true }),
  'F-2': filePark('waiting on the recall capture to write $DESK_STATE/fixtures/F-2/meet.json', { path: 'fixtures/F-2/meet.json' }),
} });
const f807 = Object.fromEntries(N.collect({ word: 'file807' }).items.map((i) => [i.t.key, i]));
t('DS-807 AC1 a park on a file its question asks the person to make is listed with its question and resume',
  `${f807['F-1']?.need === fileQ} ${f807['F-1']?.actions.map((a) => a[0])[0]}`, 'true resume');
t('DS-807 AC3 one a script makes is still left out', 'F-2' in f807, false);

// ---- DS-1005: a park stored before its question was read as the person's (no person flag) is listed
// from its question; a self-clearing one is not.
const q1005 = 'H-1\'s app needs its npm packages installed to make /w/H-1/desk/ui/package-lock.json, and npm is refused to workers. Please run `npm install` in /w/H-1/desk/ui (the next worker commits the lockfile and runs the tests). Not reached: the push, the draft PR.';
put('host1005', { port: 4905, beat: 1, supervised: true, tickets: {
  'H-1': filePark(q1005, { root: 'worktree', path: 'desk/ui/package-lock.json' }),
  'H-2': { ...parked('A', 30, q1005), park: { ...parked('A', 30, q1005).park, clears_when: { kind: 'pr-merged', pr: 12 } } },
} });
const h1005 = Object.fromEntries(N.collect({ word: 'host1005' }).items.map((i) => [i.t.key, i]));
t('DS-1005 AC2 a park asking for a host-side step on a file no pass makes is listed with the step, and resume',
  `${h1005['H-1']?.need} ${h1005['H-1']?.actions.map((a) => a[0])[0]}`, `${q1005.replace(/ Not reached:.*$/, '')} resume`);
t('DS-1005 AC3 one on a PR merging is still left out', 'H-2' in h1005, false);

// ---- DS-586: a draft whose review left gaps quotes them from that review, as a ready PR's item does.
const SHA586 = '65ad4e75a1b2c3d4e5f60718293a4b5c6d7e8f90';
const review586 = (login, sha, lines) => ({ author: { login }, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=0 p1=0 p2=0 deferred=0 gaps=${lines.length} unrefuted=0 partial=0 vendor=codex round=1 -->\n## desk-review: ${lines.length} requirement gaps\n\n### Requirement gaps\n${lines.map((l) => `- ${l}`).join('\n')}\n` });
const GAP1 = 'PERSON\'S CALL · AC1: "the export lists every order" — the ticket does not say whether refunded orders count.';
const GAP2 = 'PERSON\'S CALL · AC2: "totals match the invoice" — rounding differs by a cent on multi-currency orders.\n  Recommended: round per line, as the invoice does.';
// ---- A call on a PR's gaps, and an instruction on it, carry each gap's places from the review at its head.
{
  const PLACES = { gap: 'AC1', search: "git grep -n 'orders' -- src", places: ['src/a.mjs:4', 'src/b.mjs:9'] };
  const listed = review586('me', SHA586, [GAP1]);
  listed.body = listed.body.replace('\n## desk-review', `\n<!-- desk-review:places v=1 gaps=1 items=${JSON.stringify([PLACES])} -->\n## desk-review`);
  const held = (pr) => draftPr(pr, passed, { call: 'person', why: `its review verdict at ${SHA586.slice(0, 9)} is not clean (gaps=1)`, action: `settle the findings or gaps on #${pr}` });
  put('gpl', { handle: 'me', port: 4208, beat: 1, supervised: true, tickets: { 'GL-1': held(311), 'GL-2': held(312), 'GL-3': held(313), 'GL-4': held(314) } });
  for (const pr of [311, 312, 314]) onGitHub(pr, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: SHA586, reviews: [listed] });
  const sent = (ticket, action, more = {}) => { const got = N.record({ word: 'gpl', ticket, action, text: 'count refunded orders too', ...more }); return [got.ok, queueOf('gpl').tickets[ticket].fix]; };
  const want = JSON.stringify([{ gap: 'AC1', texts: [GAP1], search: PLACES.search, places: PLACES.places }]);
  const [ok1, f1] = sent('GL-1', 'answer');
  t('DS-2056 AC2 an answer on the gaps sends the worker each gap, its search and every place', `${ok1} ${f1?.kind} ${JSON.stringify(f1?.gap_lists) === want}`, 'true gaps true');
  const [ok2, f2] = sent('GL-2', 'resume');
  t('DS-2056 AC2 and so does an instruction on that PR', `${ok2} ${f2?.kind} ${JSON.stringify(f2?.gap_lists) === want}`, 'true instruction true');
  const [ok3, f3] = sent('GL-3', 'answer');
  t('DS-2056 AC3 a review GitHub does not give still sends the answer, the gaps marked unread', `${ok3} ${JSON.stringify(f3?.gap_lists)}`, 'true [{"unread":true}]');
  // The person's `fix` on a PR stuck on a finding and a gap: each goes as its own, the gap with its places.
  const AT = '7'.repeat(40), P1 = 'src/c.ts:4 drops a column', GAP = 'AC1: "the export lists every order" — src/a.mjs:4 skips refunds';
  const withP1 = review586('me', AT, [GAP]);
  withP1.body = withP1.body.replace('p1=0', 'p1=1').replace('\n## desk-review', `\n<!-- desk-review:places v=1 gaps=1 items=${JSON.stringify([PLACES])} -->\n## desk-review`).replace('### Requirement gaps', `### P1\n- ${P1}\n\n### Requirement gaps`);
  put('gpf', { handle: 'me', port: 4209, beat: 1, supervised: true, tickets: { 'GF-1': { state: 'done', lane: 'A', result: { pr: 315 },
    stuck: { pr: 315, head: AT, at: minsAgo(30), why: `review not clean after 2 fix tries (2 review): 1 P1, 1 gap — P1: ${P1}; ${GAP}` },
    pr_status: { pr: 315, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: AT, checks: passed, at: minsAgo(1) } } } });
  onGitHub(315, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: AT, reviews: [withP1], comments: [] });
  const gf = N.record({ word: 'gpf', ticket: 'GF-1', action: 'fix' }), ff = queueOf('gpf').tickets['GF-1'].fix;
  t('DS-2056 AC2 fix sends the finding and the gap apart, the gap with its search and every place', JSON.stringify([gf.ok, ff?.findings, ff?.gaps, ff?.gap_lists]),
    JSON.stringify([true, [{ sev: 'P1', text: P1 }], [GAP], [{ gap: 'AC1', texts: [GAP], search: PLACES.search, places: PLACES.places }]]));
  // The same three where the review is on an older commit it is carried from, or is a cloud session's own.
  const root = join(T, 'repos', 'gpc'), bare = join(T, 'gpc.git');
  const g = (...a) => { const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const doneOn = (pr, head, more = {}) => ({ ...draftPr(pr, passed, { call: 'person', why: 'its review verdict is not clean (gaps=1)', action: `settle the findings or gaps on #${pr}` }), ...more, pr_status: { pr, state: 'OPEN', url: null, isDraft: true, mergeable: 'MERGEABLE', head, checks: passed, at: minsAgo(1) } });
  const stuckAt = (pr, head) => ({ stuck: { pr, head, at: minsAgo(30), why: `review not clean after 2 fix tries (2 review): 1 P1, 1 gap — P1: ${P1}; ${GAP}` } });
  put('gpc', { handle: 'me', port: 4210, beat: 1, supervised: true });
  spawnSync('git', ['init', '-q', '--bare', bare]);
  g('remote', 'set-url', 'origin', bare);
  g('commit', '-q', '--allow-empty', '-m', 'base'); g('push', '-q', 'origin', 'HEAD:refs/heads/main');
  g('commit', '-q', '--allow-empty', '-m', 'reviewed'); const was = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'moved'); const now = g('rev-parse', 'HEAD');
  const cloudOn = (pr) => ({ location: 'cloud', cloud: { pr, opener: 'session' } });
  const readsAs = (review, sha, login) => ({ ...review, author: { login }, body: review.body.replace(/ sha=\S+/, ` sha=${sha}`) });
  const cases = { 'GC-1': [321, 'answer', listed, was, 'me'], 'GC-2': [322, 'resume', listed, was, 'me'], 'GC-3': [323, 'fix', withP1, was, 'me'],
    'GC-4': [324, 'answer', listed, now, 'session'], 'GC-5': [325, 'resume', listed, now, 'session'], 'GC-6': [326, 'fix', withP1, now, 'session'] };
  put('gpc', { handle: 'me', port: 4210, beat: 1, supervised: true, tickets: Object.fromEntries(Object.entries(cases).map(([k, [pr, action, , , login]]) => [k, doneOn(pr, now, { ...(login === 'session' ? cloudOn(pr) : {}), ...(action === 'fix' ? stuckAt(pr, now) : {}) })])) });
  for (const [key, [pr, action, review, sha, login]] of Object.entries(cases)) {
    g('push', '-q', 'origin', `HEAD:refs/pull/${pr}/head`);
    onGitHub(pr, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: now, baseRefName: 'main', reviews: [readsAs(review, sha, login)], comments: [] });
    const r = N.record({ word: 'gpc', ticket: key, action, text: action === 'fix' ? '' : 'count refunded orders too' });
    const lists = queueOf('gpc').tickets[key].fix?.gap_lists;
    t(`DS-2056 AC2 ${action} carries the gap, its search and every place from ${sha === was ? 'a review carried to a newer head' : 'a cloud session\'s own review'}`, JSON.stringify([r.ok, lists?.map((x) => [x.gap, x.search, x.places])]), JSON.stringify([true, [['AC1', PLACES.search, PLACES.places]]]));
  }
  // And where the gaps are another account's, whose review a red gate counts, desk's own at the head clean.
  const gateRed = [...passed, { name: 'gate', status: 'completed', conclusion: 'failure', runId: '9', errors: ['1 open requirement gap(s).'] }];
  const onGate = { 'GG-1': [331, 'answer', listed, `review gaps only you can settle: ${GAP1}`], 'GG-2': [332, 'resume', listed, 'its "gate" check says: 1 open requirement gap(s).'], 'GG-3': [333, 'fix', withP1, stuckAt(333, AT).stuck.why] };
  put('gpo', { handle: 'me', port: 4211, beat: 1, supervised: true, tickets: Object.fromEntries(Object.entries(onGate).map(([k, [pr, , , why]]) => [k, { state: 'done', lane: 'A', result: { pr }, stuck: { pr, head: AT, at: minsAgo(30), why },
    pr_status: { pr, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: AT, checks: gateRed, at: minsAgo(1) } }])) });
  const cg = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__gpo', 'config.md');
  writeFileSync(cg, `${readFileSync(cg, 'utf8')}\n## 4. Toolchain\n\n| Field | Value |\n|---|---|\n| Required checks | \`gate\` |\n| State checks | \`gate: approval\` |\n`);
  for (const [key, [pr, action, review]] of Object.entries(onGate)) {
    const clean = { author: { login: 'me' }, body: review586('me', AT, []).body };
    onGitHub(pr, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: AT, baseRefName: 'main', reviews: [clean, readsAs(review, AT, 'agent-pullbot')], comments: [] });
    const r = N.record({ word: 'gpo', ticket: key, action, text: action === 'fix' ? '' : 'count refunded orders too' });
    t(`DS-2056 AC2 ${action} carries them from another account's review a red gate counts`, JSON.stringify([r.ok, queueOf('gpo').tickets[key].fix?.gap_lists?.map((x) => [x.gap, x.search, x.places])]), JSON.stringify([true, [['AC1', PLACES.search, PLACES.places]]]));
  }
  const c = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__gpl', 'config.md');
  writeFileSync(c, `${readFileSync(c, 'utf8')}\n## 3b. Machine limits\n\n| Field | Value |\n|---|---|\n| Review: gap place lists | \`off\` |\n`);
  const [ok4, f4] = sent('GL-4', 'answer');
  t('DS-2056 AC7 with the row off the call names no places', `${ok4} ${f4?.kind} ${'gap_lists' in (f4 ?? {})}`, 'true gaps false');
}
put('gq', { handle: 'me', port: 4207, beat: 1, supervised: true, tickets: {
  'GQ-1': draftPr(301, passed, { call: 'person', why: `its review verdict at ${SHA586.slice(0, 9)} is not clean (gaps=2)`, action: 'settle the findings or gaps on #301' }),
  'GQ-2': draftPr(302, passed, { call: 'person', why: `its review verdict at ${SHA586.slice(0, 9)} is not clean (gaps=2)`, action: 'settle the findings or gaps on #302' }),
} });
onGitHub(301, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: SHA586, reviews: [
  review586('me', '1111111aaaaaaa', ['PERSON\'S CALL · AC9: an older round\'s gap']),
  review586('me', SHA586, [GAP1, GAP2]),
  review586('stranger', SHA586, ['PERSON\'S CALL · AC1: a gap someone else posted']),
] });
const gq = Object.fromEntries(N.collect({ word: 'gq' }).items.map((i) => [i.t.key, i]));
t('DS-586 AC1 a draft\'s two gaps are quoted, each criterion with what is open', /AC1: "the export lists every order" — the ticket does not say whether refunded orders count; PERSON'S CALL · AC2: "totals match the invoice" — rounding differs by a cent/.test(gq['GQ-1']?.need ?? ''), true);
t('DS-586 AC1 negative: an older round\'s gaps and another login\'s review are not quoted', /AC9|someone else/.test(gq['GQ-1']?.need ?? ''), false);
t('DS-586 AC2 a gap\'s recommendation is shown beside it', gq['GQ-1']?.need,
  'PR #301 is a draft, and its code review left 2 requirement gaps: PERSON\'S CALL · AC1: "the export lists every order" — the ticket does not say whether refunded orders count; PERSON\'S CALL · AC2: "totals match the invoice" — rounding differs by a cent on multi-currency orders. Recommended: round per line, as the invoice does. Say how to settle them; a worker on the PR carries out your call.');
t('DS-586 AC3 a review that cannot be read gives the count and says so', gq['GQ-2']?.need,
  'PR #302 is a draft, and its code review left 2 requirement gaps. The review could not be fetched from GitHub to quote the gaps, so desk sends no worker for them: read them on the PR. Say how to settle them; a worker on the PR carries out your call.');
t('DS-586 the item still offers answer first', gq['GQ-1']?.actions.map((a) => a[0]).join(), 'answer,done,resume,not-now');

// ---- DS-1233: a draft whose verdict lists its P0s at a path:line is never said to lack one. The body is
// PR #1944's round-9 verdict at 70f4ed5, as posted.
const R9 = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ds-1233-round9-verdict.md'), 'utf8');
const R9_HEAD = /sha=([0-9a-f]{40})/.exec(R9)[1];
const r9Draft = (pr, extra = {}) => ({ ...draftPr(pr, passed, { call: 'findings', why: `its review verdict at ${R9_HEAD.slice(0, 9)} is not clean (p0=2)`, action: `settle the findings on #${pr}` }), ...extra });
// DS-1133: once the review fix tries are spent, one diagnosis try runs before the person gets the PR, so
// the tries have run out only once it is on record too.
const spent1233 = [{ try: 1, head: 'b'.repeat(40), kind: 'review' }, { try: 2, head: 'e'.repeat(40), kind: 'review' }, { try: 1, head: 'f'.repeat(40), kind: 'diagnosis' }];
put('r1233', { handle: 'me', port: 4233, beat: 1, supervised: true, tickets: {
  'R-1': r9Draft(1944),
  'R-2': r9Draft(1945, { fix_tries: spent1233 }),
  'R-3': r9Draft(1946),
  'R-4': r9Draft(1947),
} });
onGitHub(1944, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: R9_HEAD, reviews: [{ author: { login: 'me' }, body: R9 }] });
onGitHub(1945, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: R9_HEAD, reviews: [{ author: { login: 'me' }, body: R9 }] });
// The same verdict with its findings' lines cut to prose: no finding line carries a file:line.
onGitHub(1946, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: R9_HEAD, reviews: [{ id: 'PRR_1946', author: { login: 'me' }, body: R9.split('\n').slice(0, 3).join('\n') }] });
const r1233 = Object.fromEntries(N.collect({ word: 'r1233' }).items.map((i) => [i.t.key, i]));
const NO_LINE = /does not list with a file:line/;
t('DS-1233 AC1 with a repair left, the draft is not said to lack a file:line, and the next pass sends a worker', r1233['R-1']?.need,
  'PR #1944 is a draft, and its code review found 2 P0 findings, which it lists with a file:line: P0 desk/bin/park-cause.mjs:94 the product-owner veto counts a user only as a possessive, after for/of, or before without; a user as a clause\'s subject, or before a comma, is missed, so product questions read as human capability; P0 desk/bin/park-cause.mjs:95 client and tenant in the possessive, and "from the … page", still veto the worker\'s own credential, so it reads as a product decision. Desk still has 2 of its 2 repairs left for them, so nothing is needed from you yet; the next pass sends them to a worker on its branch, and the review of its new head says whether they are gone.');
t('DS-1233 AC2 with no tries left, it says the tries ran out and names both findings, as stuckPlain does', r1233['R-2']?.need,
  'PR #1945\'s code review still has findings after desk\'s 2 repairs (2 review fixes) and its diagnosis try: P0 desk/bin/park-cause.mjs:94 the product-owner veto counts a user only as a possessive, after for/of, or before without; a user as a clause\'s subject, or before a comma, is missed, so product questions read as human capability; P0 desk/bin/park-cause.mjs:95 client and tenant in the possessive, and "from the … page", still veto the worker\'s own credential, so it reads as a product decision. Send it back to a worker for one more try, or fix them on its branch and post a fresh review; then merge it once its checks are green, pinned to its head (' + guardedMerge('r1233', 1945) + '). It holds no tickets behind R-2.');
t('DS-1233 AC2 negative: neither says the review lacks a file:line', `${NO_LINE.test(r1233['R-1']?.need ?? '')} ${NO_LINE.test(r1233['R-2']?.need ?? '')}`, 'false false');
t('DS-1233 AC3 a review read and found to list no finding at a file:line still says so', NO_LINE.test(r1233['R-3']?.need ?? ''), true);
t('DS-1233 AC3 a review desk could not read is not said to lack one', r1233['R-4']?.need,
  'PR #1947 is a draft, and its code review found 2 P0 findings, but the review could not be fetched from GitHub to see where it lists them, so desk sends no worker to them: read them on the PR. Fix them on its branch and post a fresh review; the next pass then takes it out of draft.');

// ---- DS-2016: a review counting what it lists nowhere desk can read. U-1's relist try is still to come;
// U-2's and U-3's (out of draft) ran and left it as it was.
const DR2016 = await import('../desk/bin/needs-you-draft.mjs');
const { UNFETCHED } = await import('../desk/bin/fix-tries.mjs');
const HEAD2016 ='475200000a1b2c3d4e5f60718293a4b5c6d7e8f9';
const unread2016 = { id: 'PRR_x', author: { login: 'me' }, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${HEAD2016} p0=0 p1=0 p2=4 deferred=0 gaps=1 unrefuted=0 partial=0 vendor=codex round=2 -->\n\n### Carried P2s\n| # | Where | What |\n| --- | --- | --- |\n| F1 | src/a.ts:12 | first |\n\n### Gaps and unproven premises\n- AC4: "plays on a phone" — a check for after the merge\n` };
const draft2016 = (pr, extra = {}) => ({ ...draftPr(pr, passed, { call: 'findings', why: `its review verdict at ${HEAD2016.slice(0, 9)} is not clean (p2=4 gaps=1)`, action: `settle the findings or gaps on #${pr}`, sha: HEAD2016 }), ...extra });
const relisted2016 = [{ try: 1, head: HEAD2016, kind: 'rereview', relist: true }];
const stuck2016 = draft2016(4754, { undraft: null, fix_tries: relisted2016, stuck: { why: 'its review was posted again and still lists nothing desk can read for 4 P2, 1 gap', act: 'settle', pr: 4754, head: HEAD2016, at: minsAgo(1) } });
put('u2016', { handle: 'me', port: 4216, beat: 1, supervised: true, tickets: {
  'U-1': draft2016(4752), 'U-2': draft2016(4753, { fix_tries: relisted2016 }), 'U-3': { ...stuck2016, pr_status: { ...stuck2016.pr_status, isDraft: false, head: HEAD2016 } },
  'U-4': draft2016(4755, { undraft: { ...draft2016(4755).undraft, why: `its review verdict at ${HEAD2016.slice(0, 9)} is not clean (p1=1)` } }), 'U-5': draft2016(4756, { fix_tries: relisted2016 }),
} });
// U-4's P1 is in neither the body nor, as GitHub did not give them, its inline comments. U-5's one gap is listed, and only the person accepts it.
onGitHub(4755, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD2016, reviews: [{ ...unread2016, id: 'PRR_unread', body: unread2016.body.replace('p1=0 p2=4 deferred=0 gaps=1', 'p1=1 p2=0 deferred=0 gaps=0') }] });
onGitHub(4756, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD2016, reviews: [{ ...unread2016, body: unread2016.body.replace(/### Gaps and[\s\S]*$/, '### Requirement gaps\n- PERSON\'S CALL · AC4: "plays on a phone" — only a phone shows it. Recommended: accept AC4 as built\n') }] });
for (const n of [4752, 4753, 4754]) onGitHub(n, { state: 'OPEN', mergedAt: null, isDraft: n !== 4754, headRefOid: HEAD2016, reviews: [unread2016] });
const u2016 = Object.fromEntries(N.collect({ word: 'u2016' }).items.map((i) => [i.t.key, i.need]));
// STUB reads no inline comments, so U-4 is collected on the real read of them, which fails on PRR_unread.
const unfetched2016 = N.collect({ word: 'u2016', reads: { ...STUB, reviewComments: NY.READS.reviewComments } }).items.find((i) => i.t.key === 'U-4')?.need ?? '';
t('DS-2016 AC1 before the review is posted again, nothing is asked of the person', /does not list .*4 P2, 1 gap its verdict counts: https:\/\/github\.com\/\S+\/pull\/4752\. Nothing is needed from you yet; the next pass sends one review worker to post it again/.test(u2016['U-1'] ?? ''), true);
t('DS-2016 AC3 after it, the item links the review and says it lists nothing desk can read', /^PR #4753 is a draft, .*The review lists nothing desk can read for 4 P2, 1 gap, even after a review worker posted it again: https:\/\/github\.com\/\S+\/pull\/4753\./.test(u2016['U-2'] ?? ''), true);
t('DS-2016 AC3 so does a ready PR\'s', /^PR #4754's code review is not clean\. The review lists nothing desk can read for 4 P2, 1 gap, .*\/pull\/4754\./.test(u2016['U-3'] ?? ''), true);
t('DS-2016 AC3 the link is the review\'s own page where GitHub gives it', DR2016.unreadableDraft({ slug: 'acme__widgets' }, draft2016(4753, { fix_tries: relisted2016 }), { reviewUrl: (_, id) => `https://github.com/acme/widgets/pull/4753#${id}` }, unread2016, 'x')?.need.includes('/pull/4753#PRR_x'), true);
t('DS-2016 AC3 or where the mirror\'s copy of it holds it', DR2016.unreadableDraft({ slug: 'acme__widgets' }, draft2016(4753, { fix_tries: relisted2016 }), { reviewUrl: null }, { ...unread2016, url: 'https://github.com/acme/widgets/pull/4753#pullrequestreview-9' }, 'x')?.need.includes('#pullrequestreview-9'), true);
// U-6 to U-8: a verdict on an older commit, carried to the PR's head, where its relist try was made, made
// after the fix tries were spent, or withdrawn.
const carried2016 = 'c'.repeat(40), at2016 = [{ ...relisted2016[0], head: carried2016 }];
const p1Carried = (pr, fix_tries) => draft2016(pr, { fix_tries, undraft: { ...draft2016(pr).undraft, sha: carried2016, why: `its review verdict at ${HEAD2016.slice(0, 9)} is not clean (p1=1)` } });
put('c2016', { handle: 'me', port: 4217, beat: 1, supervised: true, tickets: { 'U-6': p1Carried(4757, at2016), 'U-7': p1Carried(4758, [...spent1233, ...at2016]), 'U-8': p1Carried(4759, [{ ...at2016[0], withdrawn: true }]),
  // U-9 and U-10: U-7 and U-8 with the fix tries spent and no diagnosis try made yet, so reviewFix answers with that try, quoting no finding.
  'U-9': p1Carried(4760, [...spent1233.slice(0, 2), ...at2016]), 'U-10': p1Carried(4761, [...spent1233.slice(0, 2), { ...at2016[0], withdrawn: true }]) } });
for (const n of [4757, 4758, 4759, 4760, 4761]) onGitHub(n, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: carried2016, reviews: [{ ...unread2016, body: unread2016.body.replace('p1=0 p2=4 deferred=0 gaps=1', 'p1=1 p2=0 deferred=0 gaps=0') }] });
const c2016 = Object.fromEntries(N.collect({ word: 'c2016' }).items.map((i) => [i.t.key, i.need]));
t('DS-2016 AC3 a carried verdict\'s relist try is read at the PR\'s head, its fix tries spent or not', ['U-6', 'U-7'].map((k) => /lists nothing desk can read for 1 P1, even after .*\/pull\/475[78]\./.test(c2016[k] ?? '')).join(), 'true,true');
t('DS-2016 one withdrawn is listed as the person\'s, with no worker promised', /sends no worker to it/.test(c2016['U-8'] ?? ''), true);
t('DS-2016 AC3 so is one whose fix tries are spent with no diagnosis try made, and the list still builds', /lists nothing desk can read for 1 P1, even after .*\/pull\/4760\./.test(c2016['U-9'] ?? ''), true);
t('DS-2016 with the relist try withdrawn there, it says the diagnosis try is next and quotes no finding', /found 1 P1 finding, which it does not list with a file:line\. Desk still has 1 of its 1 repairs left for it, so nothing is needed from you yet/.test(c2016['U-10'] ?? ''), true);
// A ready PR stuck on the person's gap beside P2s desk cannot read (fix-tries.mjs withUnread).
const beside2016 = (pr, gap) => ({ ...draft2016(pr), undraft: null, fix_tries: relisted2016, pr_status: { ...draft2016(pr).pr_status, isDraft: false, head: HEAD2016 },
  stuck: { why: `its review was posted again and still lists nothing desk can read for 2 P2; review gaps only you can settle: ${gap}`, act: 'settle', pr, head: HEAD2016, at: minsAgo(1) } });
put('b2016', { handle: 'me', port: 4218, beat: 1, supervised: true, tickets: { 'U-1': beside2016(4762, 'PERSON\'S CALL · AC2: "x" — only the person can settle it'), 'U-2': beside2016(4763, 'PERSON\'S CALL · AC4: "plays on a phone" — only a phone shows it. Recommended: accept AC4 as built') } });
for (const n of [4762, 4763]) onGitHub(n, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: HEAD2016, reviews: [unread2016] });
const b2016 = Object.fromEntries(N.collect({ word: 'b2016' }).items.map((i) => [i.t.key, i]));
const says2016 = (k, pr, gap) => new RegExp(`^PR #${pr}'s code review is not clean\\. The review lists nothing desk can read for 2 P2, .*/pull/${pr}\\..* It also left ${gap}`).test((b2016[k]?.need ?? '').replace(/\n/g, ' '));
t('DS-2016 AC3 beside a gap only the person settles, a ready PR\'s item links the review, says what desk cannot read and asks the gap', says2016('U-1', 4762, 'requirement gaps only you can settle: PERSON\'S CALL · AC2'), true);
t('DS-2016 AC3 so does one whose gap only their comment accepts, and both take an answer', `${says2016('U-2', 4763, 'a requirement gap only you can accept: ')} ${['U-1', 'U-2'].map((k) => b2016[k]?.actions[0]?.[0]).join()}`, 'true answer,answer');
// A deferred P2 its review lists: said to be deferred only where that review was read (Q-8 below has one unread).
put('d2016', { handle: 'me', port: 4219, beat: 1, supervised: true, tickets: { 'U-1': draft2016(4764, { undraft: { ...draft2016(4764).undraft, why: `its review verdict at ${HEAD2016.slice(0, 9)} is not clean (p2=1 deferred=1)` } }) } });
onGitHub(4764, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD2016, reviews: [{ ...unread2016, body: `${unread2016.body.split('\n### ')[0].replace('p2=4 deferred=0 gaps=1', 'p2=1 deferred=1 gaps=0')}\n### P2 (1)\n- **P2** src/a.ts:12 first\n` }] });
t('DS-2016 AC4 a deferred P2 is said to be deferred where its review was read', N.collect({ word: 'd2016' }).items[0]?.need,
  'PR #4764 is a draft, and its code review found 1 P2 finding, which it marks deferred, so desk sends no worker to it. Fix it on its branch and post a fresh review; the next pass then takes it out of draft.');
t('DS-2016 AC4 inline comments GitHub did not give are said to be unfetched, with no worker sent', /The review's inline comments could not be fetched from GitHub, so desk sends no worker for what only they may list\. Read it on the PR, \S+\/pull\/4755, or wait; the next pass tries GitHub again\.$/.test(unfetched2016) && !/sends one review worker/.test(unfetched2016), true);
t('DS-2016 AC4 so are a ready PR\'s, in the same words', DR2016.unreadableStuck({ slug: 'acme__u2016' }, stuck2016, null, 'PR #4754', UNFETCHED),
  `PR #4754's code review is not clean. ${/The review's inline comments .*$/.exec(unfetched2016)?.[0].replace('/4755', '/4754')}`);
t('DS-2016 AC3 beside a gap only the person accepts, the item still says what could not be read, and how to accept it', /lists nothing desk can read for 4 P2, even after .*\/pull\/4756\..*The gap only you can accept: /.test((u2016['U-5'] ?? '').replace(/\n/g, ' ')), true);

// ---- DS-1782: a draft recorded as held on a verdict off its head is read again. PR #2810 on 19 Dec: the
// record said the verdict was off the head, while round 3's verdict at the head 782aeae had p0=1, and the
// item read "review is for its latest commit, not the head its latest commit", recommending done.
const HEAD1782 = '782aeaef9300c1d2e3f4a5b6c7d8e9f0a1b2c3d4', OLD1782 = '5f4a0b6120aa11bb22cc33dd44ee55ff66778899', NEW1782 = 'bab3774ce6bce97d982d8845cb0051ca364613fa';
const verdict1782 = (sha, counts, round, tail = 'unrefuted=0 partial=0') => ({ author: { login: 'me' }, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} ${counts.replace(' gaps=', ' deferred=0 gaps=')} ${tail} vendor=codex round=${round} -->\n## desk-review: round ${round}\n` });
const offHead1782 = (pr, why = `its review verdict is for ${OLD1782.slice(0, 9)}, not the head ${HEAD1782.slice(0, 9)}`) => draftPr(pr, passed, { call: 'person', why, action: `review #${pr} at its head` });
put('d1782', { handle: 'me', port: 4782, beat: 1, supervised: true, tickets: {
  'V-1': offHead1782(2810), 'V-2': offHead1782(2811), 'V-3': offHead1782(2812), 'V-4': offHead1782(2813), 'V-5': offHead1782(2814), 'V-6': offHead1782(2815),
  'V-7': offHead1782(2816, 'its latest review is for an unknown commit, not the head ?'),
} });
// A repo whose Clean review verdict row leaves P2s out: the pass undrafts a P2-only verdict there.
put('e1782', { handle: 'me', port: 4783, beat: 1, supervised: true, clean: 'p0=0 p1=0', tickets: { 'W-1': offHead1782(2817) } });
// V-1: the newest verdict is at the head, with a P0. V-2: at the head, with P0s, P1s and a gap.
onGitHub(2810, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD1782, reviews: [verdict1782(OLD1782, 'p0=0 p1=1 p2=0 gaps=0', 2), verdict1782(HEAD1782, 'p0=1 p1=0 p2=0 gaps=0', 3)] });
onGitHub(2811, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD1782, reviews: [verdict1782(HEAD1782, 'p0=2 p1=1 p2=0 gaps=1', 3)] });
// V-3: the head moved past the newest verdict. V-4: GitHub cannot be read, so the record's pair is named.
onGitHub(2812, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: NEW1782, reviews: [verdict1782(HEAD1782, 'p0=1 p1=0 p2=0 gaps=0', 3)] });
// V-5: at the head and clean.
onGitHub(2814, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD1782, reviews: [verdict1782(HEAD1782, 'p0=0 p1=0 p2=0 gaps=0', 4)] });
// V-6: at the head with no finding, but part of the review did not run, which the pass holds as not clean.
onGitHub(2815, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD1782, reviews: [verdict1782(HEAD1782, 'p0=0 p1=0 p2=0 gaps=0', 1, 'unrefuted=0 partial=1')] });
// W-1: P2s at the head, under a row that leaves them out.
onGitHub(2817, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: HEAD1782, reviews: [verdict1782(HEAD1782, 'p0=0 p1=0 p2=2 gaps=0', 2)] });
const d1782 = Object.fromEntries([...N.collect({ word: 'd1782' }).items, ...N.collect({ word: 'e1782' }).items].map((i) => [i.t.key, i]));
const recommended = (i) => (i?.actions ?? []).filter((a) => a[1]).map((a) => a[0]).join();
t('DS-1782 AC1 a draft whose newest verdict is at its head and not clean names its findings', d1782['V-1']?.need,
  'PR #2810 is a draft, and its code review at its head found 1 P0 finding. A worker on the PR can fix it: send it back to one with resume, saying what to fix; the review of its new head then says whether it is gone, and the next pass takes it out of draft once that review is clean.');
t('DS-1782 AC1 and recommends resume, a worker to fix it, not done', `${recommended(d1782['V-1'])} | ${d1782['V-1']?.actions.map((a) => a[0]).join()}`, 'resume | resume,done,not-now');
t('DS-1782 AC1 it names each count of P0, P1 and P2 findings, and a gap beside them', d1782['V-2']?.need,
  'PR #2811 is a draft, and its code review at its head found 2 P0 and 1 P1 findings and 1 requirement gap. A worker on the PR can fix them: send it back to one with resume, saying what to fix; the review of its new head then says whether they are gone, and the next pass takes it out of draft once that review is clean.');
t('DS-1782 AC1/AC2 negative: a verdict at the head is never said to be off it, nor a review asked for, nor a commit named', /not (?:its|the) head|its latest commit|[Rr]eview it at its head|review #28\d\d at its head|\b[0-9a-f]{7,40}\b/.test(`${d1782['V-1']?.need} ${d1782['V-2']?.need} ${d1782['V-5']?.need}`), false);
t('DS-1782 AC2 a verdict off the head, read on GitHub, names both commits', d1782['V-3']?.need,
  'PR #2812 is a draft, and its newest review is for commit 782aeae, not its head bab3774. Review #2812 at its head; the next pass then picks it up.');
t('DS-1782 AC2 with GitHub unread, the recorded commits are named, never "its latest commit" twice', d1782['V-4']?.need,
  'PR #2813 is a draft, and its newest review is for commit 5f4a0b6, not its head 782aeae. Review #2813 at its head; the next pass then picks it up.');
t('DS-1782 AC2 an off-head verdict keeps done as its step, recommending no worker', `${recommended(d1782['V-3'])} | ${recommended(d1782['V-4'])}`, 'done | done');
t('DS-1782 a clean verdict at the head asks for no review', d1782['V-5']?.need,
  'PR #2814 is a draft, and its review at its head is clean. Nothing is needed from you for it; the next pass takes it out of draft once nothing else holds it.');
t('DS-1782 a review at the head that did not finish is not called clean, and asks for a review, not a worker', `${d1782['V-6']?.need} | ${recommended(d1782['V-6'])}`,
  'PR #2815 is a draft, and its code review at its head did not finish: it left 1 part of the review that did not run. Review #2815 at its head; the next pass then picks it up. | done');
t('DS-1782 AC2 a record naming no commit is not garbled', d1782['V-7']?.need,
  'PR #2816 is a draft, and its newest review is for a commit desk cannot read, not its head. Review #2816 at its head; the next pass then picks it up.');
t('DS-1782 the verdict is judged by the repo\'s Clean review verdict row: P2s it leaves out read as clean', `${d1782['W-1']?.need} | ${recommended(d1782['W-1'])}`,
  'PR #2817 is a draft, and its review at its head is clean. Nothing is needed from you for it; the next pass takes it out of draft once nothing else holds it. | done');

// ---- An open PR takes the person's instruction for a worker on it; a merged or closed one says why not.
const readyPr = (pr, extra = {}) => { const d = draftPr(pr, passed); return { ...d, ...extra, pr_status: { ...d.pr_status, isDraft: false } }; };
// ---- DS-513: a ready PR stuck on gaps only the person can settle takes their call, as a draft does.
const PG_WHY = "review gaps only you can settle: PERSON'S CALL · AC2: only the person can accept it";
put('pg', { port: 4205, beat: 1, supervised: true, tickets: {
  'PG-1': readyPr(85, { stuck: { why: PG_WHY, pr: 85, head: 'h85' } }),
  'PG-2': readyPr(86, { stuck: { why: PG_WHY, pr: 86, head: 'older' } }),
  'PG-3': readyPr(87, { stuck: { why: "review not clean after 2 fix tries: 1 P1, 1 gap — P1: src/a.ts:1 drops a row; PERSON'S CALL · AC2: only the person can accept it", pr: 87, head: 'h87' } }),
  'PG-4': readyPr(88, { stuck: { why: "review not clean after 2 fix tries: 2 gaps — still open after the fix try that quoted it: AC3: no column; PERSON'S CALL · AC2: only the person can accept it", pr: 88, head: 'h88' } }),
} });
const pg = Object.fromEntries(N.collect({ word: 'pg' }).items.map((i) => [i.t.key, i]));
t('DS-513 AC1 a ready PR on the person\'s gaps offers answer first', `${pg['PG-1']?.need} | ${pg['PG-1']?.actions.map((a) => a[0]).join()}`, "PR #85's code review left requirement gaps only you can settle: PERSON'S CALL · AC2: only the person can accept it. Say how to settle them; a worker on the PR carries out your call. It holds no tickets behind PG-1. | answer,done,resume,not-now");
t('DS-513 AC1 negative: a reason from an older head offers no answer', pg['PG-2']?.actions.some((a) => a[0] === 'answer') ?? false, false);
t('DS-513 AC3 a finding that outlasted its tries beside the person\'s gap offers answer and fix, and names the gap', `${pg['PG-3']?.actions.map((a) => a[0]).join()} ${pg['PG-3']?.need.includes("only you can settle: PERSON'S CALL · AC2")}`, 'answer,fix,done,resume,not-now true');
t('DS-513 AC3 a code gap that outlasted its try beside the person\'s gap offers answer', `${pg['PG-4']?.actions.map((a) => a[0]).join()} ${pg['PG-4']?.need.includes("only you can settle: PERSON'S CALL · AC2")}`, 'answer,done,resume,not-now true');
const pgCall = 'Accept AC2 as built';
const pgr = here('record', 'pg', 'PG-1', 'answer', pgCall);
const pgq = queueOf('pg').tickets['PG-1'];
t('DS-513 AC1 the call is posted and a worker is queued on the ready PR', `${pgr.code} ${readFileSync(GH_LOG, 'utf8').includes('pr comment 85 --repo acme/pg --body')} ${pgq.state} ${pgq.fix?.kind} ${pgq.fix?.ready} ${pgq.fix?.answer === pgCall}`, '0 true triaged gaps true true');

// ---- #1434: a gap only the person's own comment accepts gets the ready comment, never a call desk posts.
const ACC_GAP = 'PERSON\'S CALL · AC3: "the pass requeues it" — only a live run can check it. Recommended: accept AC3 as built';
put('acc', { handle: 'me', port: 4211, beat: 1, supervised: true, tickets: {
  'AC-1': readyPr(71, { stuck: { why: `review gaps only you can settle: ${ACC_GAP}`, pr: 71, head: 'h71' } }),
  'AC-2': readyPr(72, { stuck: { why: `review gaps only you can settle: ${ACC_GAP}; PERSON'S CALL · AC4: "rows sort by date" — the ticket names no order`, pr: 72, head: 'h72' } }),
  'AC-3': draftPr(73, passed, { call: 'person', why: `its review verdict at ${SHA586.slice(0, 9)} is not clean (gaps=1)`, action: 'settle the gaps on #73' }),
} });
onGitHub(73, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: SHA586, reviews: [review586('me', SHA586, [ACC_GAP])] });
onGitHub(71, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h71', body: '## Testing\n\n- AC3: covered by the requeue test in tests/test_x.mjs\n- AC4: rows sort by name\n' });
const acc = Object.fromEntries(N.collect({ word: 'acc' }).items.map((i) => [i.t.key, i]));
const READY = `gh pr comment 71 --repo acme/acc --body 'I accept this requirement gap as it stands on this PR:\n- AC3: "the pass requeues it"'`;
t('#1434 AC2 a ready PR on a gap only the person accepts names the PR, the criterion, the evidence and the ready comment', acc['AC-1']?.need,
  `PR #71's code review left a requirement gap only you can accept: AC3 ("the pass requeues it"), where the review found: only a live run can check it, and the PR's evidence for it: "AC3: covered by the requeue test in tests/test_x.mjs". Only your own comment can accept it, so desk applies no default; the rest of the evidence is in the PR body's Testing and Evidence sections on https://github.com/acme/acc/pull/71 and its checks on https://github.com/acme/acc/pull/71/checks. Post this yourself: ${READY}; the next pass then sends the PR to a worker that records it. It holds no tickets behind AC-1.`);
t('#1434 AC1 it offers no answer desk would post, and no default', acc['AC-1']?.actions.map((a) => a[0]).join(), 'resume,not-now');
t('#1434 AC1 beside a gap the person settles another way, answer stays for that one and the ready comment is still given', `${acc['AC-2']?.actions.map((a) => a[0])[0]} ${acc['AC-2']?.need.includes('settle: PERSON\'S CALL · AC4')} ${acc['AC-2']?.need.includes('It also left a requirement gap only you can accept: AC3')} ${acc['AC-2']?.need.includes('gh pr comment 72 --repo acme/acc')}`, 'answer true true true');
t('#1434 AC2 where the PR body cannot be read, the need still says where the evidence is', `${acc['AC-2']?.need.includes('and the PR\'s evidence for it')} ${acc['AC-2']?.need.includes('Testing and Evidence sections on https://github.com/acme/acc/pull/72')}`, 'false true');
t('#1434 AC2 a draft on such a gap gives the ready comment too, and offers no answer', `${acc['AC-3']?.need.includes('The gap only you can accept: AC3 ("the pass requeues it")')} ${acc['AC-3']?.need.includes('gh pr comment 73 --repo acme/acc')} ${acc['AC-3']?.actions.map((a) => a[0]).join()} ${acc['AC-3']?.actions.some((a) => a[1] != null)}`, 'true true resume,not-now false');

// ---- DS-1937: a gap asking for a number whose command needs credentials the person lacks names who has them.
{
  const MG = (why) => `PERSON'S CALL · AC3: "under 300 rows" — MEASURE: \`node count.mjs\`: ${why}`;
  const STAGING = MG('it needs staging credentials'), ASK = '[no worker can run this measurement: run `node count.mjs` and reply with the number';
  const world = (people) => put('mg', { handle: 'me', port: 4212, beat: 1, supervised: true, owner: 'Avery Dev', lacks: ['staging'], people, tickets: {
    'MG-1': draftPr(74, passed, { call: 'person', why: `its review verdict at ${SHA586.slice(0, 9)} is not clean (gaps=2)`, action: 'settle the gaps on #74' }),
    'MG-2': readyPr(75, { stuck: { why: `review gaps only you can settle: ${STAGING} ${ASK}]; ${MG('refused for workers')} ${ASK}]`, pr: 75, head: 'h75' } }),
  } });
  onGitHub(74, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: SHA586, reviews: [review586('me', SHA586, [STAGING, MG('refused for workers')])] });
  // Each item: whether it is the person's, its first action, who it names, and that the other gap is asked as before.
  const seen = (words) => N.collect({ word: 'mg' }).items.map((i) => `${i.t.key} ${!i.fyi && !i.theirs} ${i.actions[0][0]} ${i.need.includes(words)} ${i.need.split(ASK).length - 1}`).sort().join(' | ');
  const counted = () => { const c = NY.needsCount(loadRepos(Date.now(), 'mg').find((r) => r.slug === 'acme__mg')); return [...c.rows, ...c.items].map((x) => x.t.key).sort().join(); };
  world({ 'Staging owner': 'Sam Ops' });
  t('DS-1937 AC1 a draft\'s gap and a ready PR\'s name the Staging owner to run the command, and stay the person\'s to answer', seen('so ask Sam Ops, the Staging owner, to run `node count.mjs`'), 'MG-1 true answer true 1 | MG-2 true answer true 1');
  t('DS-1937 AC1 and both are counted as theirs', counted(), 'MG-1,MG-2');
  world({ 'Staging owner': 'none' });
  t('DS-1937 AC2 with no owner named each says so and names the config row', seen('no owner is named for them: fill in the Staging owner row of config §4 People with /desk-setup'), 'MG-1 true answer true 1 | MG-2 true answer true 1');
}

put('instr', { port: 4210, beat: 1, supervised: true, tickets: {
  'SG-1': { ...draftPr(91, passed, { call: 'person', why: 'its review verdict at abc123456 is not clean (gaps=1)', action: 'settle the gaps on #91' }), branch: 'fix/SG-1-x' },
  'SG-2': readyPr(92, { branch: 'fix/SG-2-x' }),
  'SG-3': readyPr(93),
  'SG-4': readyPr(94),
  'SG-5': readyPr(95),
  'SG-6': { ...draftPr(96, passed), pr_status: { ...draftPr(96, passed).pr_status, state: 'CLOSED' } },
  'SG-7': { ...draftPr(97, passed), merged_at: minsAgo(5), pr_status: { ...draftPr(97, passed).pr_status, state: 'MERGED', isDraft: false } },
  'SG-8': readyPr(98),
  'SG-9': { ...readyPr(99), lane: 'C' },
} });
const instr = () => Object.fromEntries(N.collect({ word: 'instr' }).items.map((i) => [i.t.key, i]));
const sg0 = instr();
const sq = () => queueOf('instr').tickets;
t('DS-501 AC1 a PR with review gaps and a plain open PR both offer resume, with no recommendation of their own',
  `${sg0['SG-1']?.actions.map((a) => a[0]).join()} ${sg0['SG-2']?.actions.map((a) => a[0]).join()} ${sg0['SG-2']?.actions.find((a) => a[0] === 'resume')?.[1]}`,
  'answer,done,resume,not-now done,resume,not-now null');
t('DS-501 AC1 negative: a closed PR does not', sg0['SG-6']?.actions.map((a) => a[0]).join(), 'drop,requeue,not-now');
t('DS-501 AC1 its listed line says what resume does', here('list', 'instr').out.split('\n').some((l) => l.startsWith('instr SG-2 pr') && /\d\. resume \(resume "<instruction>" keeps it for the next worker/.test(l)), true);

// DS-1208: answer on a pr item that takes no answer is refused naming resume and the exact command.
const answersPre1208 = answers().length;
const sgAns = here('record', 'instr', 'SG-2', 'answer', 'Fix the issues');
t('DS-1208 AC1 AC3 answer on a pr item exits naming resume "<instruction>" and its exact command',
  `${sgAns.code} ${(sgAns.out + sgAns.err).includes('answer is not an action for a pr item (done, resume, not-now). To hand it an instruction, use resume "<instruction>": needs-you.mjs record instr SG-2 resume "<instruction>"')} ${answers().length === answersPre1208} ${sq()['SG-2'].state}`,
  '11 true true done');
const sgClosedAns = N.record({ word: 'instr', ticket: 'SG-6', action: 'answer', text: 'x' });
t('DS-1208 negative: a closed PR, which takes no resume, is not pointed at one', `${sgClosedAns.ok} ${/answer is not an action for a pr item \(drop, requeue, not-now\)\.$/.test(sgClosedAns.line)}`, 'false true');
t('DS-1208 AC2 every listed pr item that takes resume names its instruction form beside it',
  here('list', 'instr').out.split('\n').filter((l) => / pr\b/.test(l.split(' | ')[0]) && /\d\. resume\b/.test(l)).every((l) => l.includes('resume "<instruction>"')), true);

// AC2: GitHub is read first, then the instruction is kept and the ticket goes back on its branch.
const loggedBefore = readFileSync(GH_LOG, 'utf8').length;
const told = 'Fix the issues, then send it back\nand keep the title';
onGitHub(92, { state: 'OPEN', isDraft: false, headRefOid: 'live92' });
const resumed = here('record', 'instr', 'SG-2', 'resume', told);
const sg2 = sq()['SG-2'];
const sgBrief = readFileSync(join(env.HOME, '.desk-autopilot', 'acme__instr', 'briefings', 'SG-2.md'), 'utf8');
t('DS-501 AC2 the instruction is kept in the briefing for the next worker', `${resumed.code} ${JSON.stringify(answers().at(-1).args)} ${sgBrief.includes(told)}`, `0 ${JSON.stringify(['SG-2', '--all', told])} true`);
t('DS-501 AC2 and requeued on its branch, at the head GitHub shows', `${sg2.state} ${sg2.branch} ${sg2.fix?.kind} ${sg2.fix?.pr} ${sg2.fix?.head} ${sg2.fix?.ready} ${sg2.fix?.answer === told}`, 'triaged fix/SG-2-x instruction 92 live92 true true');
t('DS-501 AC2 it is not one of the pass\'s fix tries', `${(sg2.fix_tries ?? []).length} ${sg2.fix?.try} of ${sg2.fix?.of}`, '0 1 of 1');
t('DS-501 triage call: resume posts nothing on the PR (answer stays that path)', readFileSync(GH_LOG, 'utf8').slice(loggedBefore).includes('pr comment'), false);
t('DS-501 AC2 its worker\'s briefing quotes the instruction, and it stays out of draft and reviews its new head',
  `${fixBrief(sg2).includes('> and keep the title')} ${/open and out of draft/.test(fixBrief(sg2))} ${/carry out the person's instruction on PR #92/.test(fixTask(sg2))} ${/leave the PR out of draft/.test(fixTask(sg2))} ${/review the new head with desk-review/.test(fixTask(sg2))}`, 'true true true true true');
t('DS-501 AC2 desk-q no longer counts it as needing you', instr()['SG-2'], undefined);
const sgRepo = loadRepos().find((r) => r.name === 'instr');
t('DS-501 AC2 its desk-q page shows your instruction, not a numbered fix try', `${ticketScreen(sgRepo, 'SG-2', { width: 160 }).includes('Your call')} ${ticketScreen(sgRepo, 'SG-2', { width: 160 }).includes('Fix try')}`, 'true false');

// A draft goes back as a draft, and a review-gaps PR's resume is kept without being posted.
onGitHub(91, { state: 'OPEN', isDraft: true, headRefOid: 'h91' });
const sg1r = N.record({ word: 'instr', ticket: 'SG-1', action: 'resume', text: 'keep the gap as it is' });
t('DS-501 AC2 a draft stays in draft, and a gaps PR\'s resume is not posted', `${sg1r.ok} ${sq()['SG-1'].fix?.kind} ${/a draft/.test(fixBrief(sq()['SG-1']))} ${/leave the PR in draft/.test(fixTask(sq()['SG-1']))} ${readFileSync(GH_LOG, 'utf8').includes('pr comment 91')}`, 'true instruction true true false');

// A live session runs the batch: requeued all the same, with nothing left for the session to do.
onGitHub(98, { state: 'OPEN', isDraft: false, headRefOid: 'h98' });
const sg8 = N.record({ word: 'instr', ticket: 'SG-8', action: 'resume', text: 'go', repos: loadRepos().map((r) => (r.name === 'instr' ? { ...r, live: true, run: { by: 'session' } } : r)) });
t('DS-501 triage call: requeued whoever runs the batch, with no message to send', `${sg8.ok} ${sg8.message} ${sq()['SG-8'].state}`, 'true null triaged');

// AC3: the queue still says open, GitHub says otherwise.
const untouched = (k) => `${sq()[k].state} ${sq()[k].fix}`;
const answersBefore = answers().length;
onGitHub(93, { state: 'MERGED', isDraft: false, headRefOid: 'h93', mergedAt: minsAgo(1) });
const sMerged = here('record', 'instr', 'SG-3', 'resume', 'x');
t('DS-501 AC3 a PR merged since the last pass is refused, saying why', `${sMerged.code} ${/PR #93 is merged, so no worker can carry out an instruction on it/.test(sMerged.out + sMerged.err)} ${untouched('SG-3')}`, '11 true done undefined');
onGitHub(94, { state: 'CLOSED', isDraft: false, headRefOid: 'h94' });
const sClosed = N.record({ word: 'instr', ticket: 'SG-4', action: 'resume', text: 'x' });
t('DS-501 AC3 a PR closed since the last pass is refused, saying why', `${sClosed.ok} ${/PR #94 was closed without merging.*Drop the ticket, or requeue it/.test(sClosed.line)} ${untouched('SG-4')}`, 'false true done undefined');
const sUnread = N.record({ word: 'instr', ticket: 'SG-5', action: 'resume', text: 'x' });
t('DS-501 AC3 a PR GitHub cannot read is refused and stays listed', `${sUnread.ok} ${/could not read PR #95's state from GitHub .*nothing was recorded/.test(sUnread.line)} ${untouched('SG-5')} ${!!instr()['SG-5']}`, 'false true done undefined true');
// The queue already has it shut: it says why, not that the verb or the item is unknown.
const sShut = N.record({ word: 'instr', ticket: 'SG-6', action: 'resume', text: 'x' });
t('DS-501 AC3 a PR the queue has closed is refused, saying why', `${sShut.ok} ${/PR #96 was closed without merging/.test(sShut.line)} ${/is not an action/.test(sShut.line)}`, 'false true false');
const sDone = N.record({ word: 'instr', ticket: 'SG-7', action: 'resume', text: 'x' });
t('DS-501 AC3 a PR the queue has merged is refused, saying why', `${sDone.ok} ${/PR #97 is merged/.test(sDone.line)} ${/does not count it/.test(sDone.line)}`, 'false true false');
t('DS-501 AC3 no refused resume recorded an answer', answers().length, answersBefore);
// A requeue the queue refuses takes its fix back and says so.
onGitHub(99, { state: 'OPEN', isDraft: false, headRefOid: 'h99' });
const sLane = N.record({ word: 'instr', ticket: 'SG-9', action: 'resume', text: 'x' });
t('DS-501 a refused requeue leaves no fix behind, and says so', `${sLane.ok} ${/kept in its briefing, but the requeue was refused/.test(sLane.line)} ${sq()['SG-9'].state} ${sq()['SG-9'].fix}`, 'false true done null');

// ---- DS-322: a worker's park that names lane C, or lane D with no saved canvas, is offered open, never
// resume or requeue; any other park's resume names the ticket's own lane.
put('kappa', { port: 4000, beat: 1, supervised: true, tickets: {
  'K-1': parked('A', 50, 'Demoted to lane C, build it in an interactive desk-ticket session'),
  'K-2': parked('A', 40, 'demoted to lane D: its canvas is not saved on main'),
  'K-3': parked('D', 30, 'Which board is the empty state?'),
  // Stopped with no marker, so the queue holds no park: the question is in its park file.
  'K-4': { state: 'failed', lane: 'A' },
  'K-5': parked('?', 10, 'Which copy?'),
  'K-6': parked('A', 25, 'This is not lane C on its own: which endpoint should the export use?'),
  'K-7': parked('D', 15, 'Lane D, its canvas is saved on main, but the empty state is not on it: which board?'),
  'K-8': parked('A', 5, 'lane C, build it in an interactive desk-ticket session'),
  'K-9': { state: 'failed', lane: 'A' },
  'K-11': { state: 'failed', lane: 'A' },
  // DS-806: the SV-4017 park from 2026-11-19, as its ticket quotes it.
  'K-10': parked('A', 2, 'K-10 needs two new Merl dependencies and worker-dependency-install is not granted. Please run `bun add --cwd apps/merl @aws-sdk/client-s3` and requeue. Not reached: Merl\'s pipeline tools and tests (AC1–AC4), Stage 4 verify, 4b self-review, push, draft PR, review post, Jira comment, Jira transition to Review/QA.'),
}, triage: { 'K-5': { lane: 'B' } },
  // SV-4017's repo sets the row it parked on to no: an unset one would make it the repo's unset-row item.
  rows: { 'worker-dependency-install': 'no' } });
mkdirSync(join(env.HOME, '.desk-autopilot', 'acme__kappa', 'parks'), { recursive: true });
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__kappa', 'parks', 'K-4.json'), JSON.stringify({ question: 'Please take it out of the autopilot queue: lane C' }));
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__kappa', 'parks', 'K-9.json'), JSON.stringify({ question: 'Ben runs this step: there is no worker work left' }));
// DS-806: a stopped worker with no reason of its own shows its park file's question in plain words.
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__kappa', 'parks', 'K-11.json'), JSON.stringify({ question: 'Stage 5 needs worker-screenshots, which is not granted. Allow it, or skip the screenshots? Not reached: Stage 7 PR, Jira comment.' }));
const kappa = Object.fromEntries(N.collect({ word: 'kappa' }).items.map((i) => [i.t.key, i]));
const firstOf = (k) => `${kappa[k]?.actions[0][0]} (${kappa[k]?.actions[0][1]})`;
const offers = (k) => kappa[k]?.actions.map((a) => a[0]).join();
// DS-806 AC2: each reason in plain words, with no lane letter.
const SESSION_REASON = "it needs a plan or design agreed with a person first, which a worker can't do";
t('DS-322 AC1 a park naming lane C offers open, not resume', `${firstOf('K-1')} ${offers('K-1')}`, `open (${SESSION_REASON}) open,done,drop,not-now`);
t('DS-322 AC1 a lane D park without a saved canvas offers open, not resume', `${firstOf('K-2')} ${offers('K-2')}`, `open (${SESSION_REASON}) open,done,drop,not-now`);
t('DS-322 AC1 a park opening "lane C" on a lane A ticket gives the session reason (DS-806: in plain words)', firstOf('K-8'), `open (${SESSION_REASON})`);
t('DS-806 AC1 a lane C park\'s need names no lane letter', kappa['K-1']?.need, 'Demoted to plan-first work, build it in an interactive desk-ticket session');
t('DS-806 AC1 AC3 AC4 the SV-4017 park is listed in plain words, without its not-reached list', kappa['K-10']?.need,
  "K-10 needs two new Merl dependencies and workers can't install packages. Please run `bun add --cwd apps/merl @aws-sdk/client-s3` and send it back to a worker.");
t('DS-806 AC3 the queue keeps the raw question, not-reached list and all', /Not reached: Merl's pipeline tools/.test(kappa['K-10']?.t.park.question), true);
t('DS-806 AC1 AC3 AC4 a stopped worker\'s park, with no reason of its own, is listed in plain words', kappa['K-11']?.need,
  "worker stopped: screenshots needs the setting that lets workers take screenshots, which is not granted. Allow it, or skip the screenshots?");
t('DS-806 AC2 its resume reason is plain words, the "@aws-sdk" it names being no aws command', firstOf('K-10'), 'resume (a worker finishes it once it has your answer)');
const { presort } = await import('../desk/bin/decider.mjs');
t('DS-322 AC1 the decider hands the same park to a session, never a requeue', presort([{ kind: 'parked', lane: 'A', text: 'Demoted to lane C, build it in an interactive desk-ticket session' }]).hand.length, 1);
const accWait = presort([{ kind: 'waiting', ticket: 'K-1', text: 'K-1: STUCK — PR #9: review gaps only you can settle: PERSON\'S CALL · AC3: "x" — only a live run checks it. Recommended: accept AC3 as built' }]);
t('#1434 AC1 the decider hands on a gap only the person\'s own comment accepts, and takes nothing for it', `${accWait.hand.length} ${accWait.ask.length} ${/own GitHub handle/.test(accWait.hand[0]?.why ?? '')}`, '1 0 true');
t('#1434 AC1 so does a park marking acceptance as its recommendation', presort([{ kind: 'parked', lane: 'A', text: 'PR #9\'s review gap on AC3: accept it as built (recommended), or amend AC3?' }]).hand.length, 1);
t('#1434 a review gap whose pick is not to accept it goes to the decider as before', presort([{ kind: 'parked', lane: 'A', text: 'PR #9\'s review gap on AC3: amend AC3 to the shipped wording (recommended), or accept it?' }]).ask.length, 1);
if (PART === 1) {
  const gated = presort([{ kind: 'parked', lane: 'A', ticket: 'G-1', text: 'Which helper?', gate: { mode: 'on', asked: true, why: 'a purchase is always asked' } }]);
  t('DS-1168 the decider hands on a park the ask gate asks, naming why', `${gated.hand.length} ${/ask gate asks you.*purchase/.test(gated.hand[0]?.why ?? '')}`, '1 true');
  const free = presort([{ kind: 'parked', lane: 'A', ticket: 'G-2', text: 'It costs $1 (recommended: run it)', gate: { mode: 'on', asked: false, why: 'it names no host action handler with a gated capability' } }]);
  t('DS-1168 a park the gate does not ask goes to the session', free.ask.length, 1);
  const D0 = await import('../desk/bin/decider.mjs');
  const p = D0.deciderPrompt({ slug: 's', report: '', items: free.ask, rules: '', bin: '/b' });
  t('DS-1168 its prompt line says words alone do not make it the person\'s', /not the person's by the ask gate: it names no host action handler/.test(p) && /do not make it an ask category/.test(p), true);
  // A route recorded at on lapses once the gate is no longer on; an always-ask class stands.
  const gv = { parked: [{ key: 'G-3', question: 'It costs $1' }, { key: 'G-4', question: 'Push it to prod?' }] };
  const gq = { tickets: { 'G-3': { park: { gate: { mode: 'on', asked: false, why: 'w' } } }, 'G-4': { park: { gate: { mode: 'on', asked: true, why: 'w', cls: 'production-deploy' } } } } };
  const gates = (mode) => D0.deciderItems(gv, gq, null, { askGate: mode }).map((i) => i.gate?.asked ?? null);
  t('DS-1168 the decider carries a park\'s route only while it stands at the mode now', JSON.stringify([gates('on'), gates('shadow')]), JSON.stringify([[false, true], [null, true]]));
  // An asked park waiting on a host action or live read: no pass runs it, so once answered it goes to the
  // session, never to the waits a pass settles.
  const { saveAnswer } = await import('../desk/bin/briefing.mjs');
  const GS = join(T, 'ds1168-gate-state');
  mkdirSync(GS, { recursive: true });
  const since = '2026-12-06T10:00:00.000Z';
  const hostItem = (ticket) => ({ kind: 'parked', lane: 'A', ticket, text: 'host action gateway-broker {"model": "m"}', since, clears: JSON.stringify({ kind: 'host-action', handler: 'gateway-broker', head: 'abc' }), gate: { mode: 'on', asked: true, why: 'ac-change is asked' } });
  saveAnswer(GS, 'G-6', 'yes, run it', '2026-12-06T11:00:00.000Z');
  const hosts = presort([hostItem('G-5'), hostItem('G-6')], GS);
  t('DS-1168 an asked host-action park goes to the person until answered, then to the session, never to the waits',
    `${hosts.hand.map((h) => h.item.ticket)} ${hosts.ask.map((i) => i.ticket)} ${hosts.waits.length}`, 'G-5 G-6 0');
  // The session is told to release the gate on a yes (the pass then runs the step) and never to requeue
  // it, and may run that one command; a prompt with no such item says nothing of it.
  const gyItems = hosts.ask.map((i) => ({ ...i, id: 'i6', answers: [{ at: '2026-12-06T11:00:00.000Z', text: 'yes, run it' }] }));
  const gyPrompt = D0.deciderPrompt({ slug: 's', report: '', items: gyItems, rules: '', bin: '/b' });
  t('DS-1168 an answered asked host-action park: the prompt says gate-yes on a yes, clears-when none on a no, never a requeue',
    [/asked by the ask gate on a step only a pass runs/.test(gyPrompt), gyPrompt.includes('node /b/queue.mjs gate-yes <TICKET>'), gyPrompt.includes('node /b/queue.mjs clears-when <TICKET> none'), /never requeue it/.test(gyPrompt)].join(), 'true,true,true,true');
  t('DS-1168 a prompt with no such item names no gate-yes', D0.deciderPrompt({ slug: 's', report: '', items: free.ask, rules: '', bin: '/b' }).includes('gate-yes'), false);
  t('DS-1168 the decider may run queue.mjs gate-yes', D0.deciderSettings({ bin: '/b', state: GS }).permissions.allow.includes('Bash(node /b/queue.mjs gate-yes:*)'), true);
}
t('DS-322 AC2 a stopped worker whose park names lane C offers open, not requeue (DS-556: asking to leave the queue, it recommends drop)', `${kappa['K-4']?.kind} ${offers('K-4')} ${kappa['K-4']?.actions[1][2]}`, `stopped drop,open,not-now ${SESSION_REASON}`);
t('DS-556 AC3 a stopped worker whose park says it has no worker work, in no lane C, recommends drop over requeue', `${kappa['K-9']?.kind} ${firstOf('K-9')} ${offers('K-9')} ${kappa['K-9']?.actions[1][2]}`,
  `stopped drop (its worker says nothing is left for a worker to do, so sending it back would only stop it again: drop takes it out of the batch and removes its clean worktree, and leaves Jira as it is) drop,requeue,not-now its worker gave up; requeue sends it back for a new worker to start again`);
t('DS-322 AC2 its need shows the park, not "requeue it" (DS-806: in plain words)', kappa['K-4']?.need, 'worker stopped: Please take it out of the autopilot queue: plan-first work');
t('DS-322 AC2 requeue is refused for it', N.record({ word: 'kappa', ticket: 'K-4', action: 'requeue' }).ok, false);
// DS-806 AC2: a resume's reason names no lane letter, whichever lane the queue or triage record has.
t('DS-322 AC3 a lane D park resumes, naming no lane', firstOf('K-3'), 'resume (a worker finishes it once it has your answer)');
t('DS-322 AC3 a lane D park with its canvas saved resumes, naming no lane', firstOf('K-7'), 'resume (a worker finishes it once it has your answer)');
t('DS-322 AC3 a park that rules lane C out resumes', firstOf('K-6'), 'resume (a worker finishes it once it has your answer)');
t('DS-322 AC3 a resume on the triage record\'s lane names no lane', firstOf('K-5'), 'resume (a worker finishes it once it has your answer)');
// DS-806: a stopped worker's item is put off by its raw park, so a change of wording brings it back to no one.
N.record({ word: 'kappa', ticket: 'K-11', action: 'not-now' });
const k11Off = [...NN.readRegister(join(env.HOME, '.desk-autopilot', 'acme__kappa')).entries.values()].find((x) => x.ticket === 'K-11');
t('DS-806 a reworded stopped item is put off by its raw park, not its plain words', k11Off?.inputs?.need,
  'worker stopped: Stage 5 needs worker-screenshots, which is not granted. Allow it, or skip the screenshots? Not reached: Stage 7 PR, Jira comment.');

// ---- DS-344: a batch held on a usage limit. Its paused workers and held ticket are none of them
// stopped: needs-you lists one item for the hold, and desk-q shows each paused worker with the reset.
const wreset = Math.floor(NOW / 1000) + 3 * 86400;
const paused = { state: 'running', lane: 'A', stage: '4/9', usage_paused: { type: 'seven_day', resets_at: wreset } };
put('lambda', { port: 4100, beat: 1, supervised: true, batch: { usage_hold: { since: minsAgo(20), type: 'seven_day', resets_at: wreset, preflight: 'L-3', paused: ['L-1', 'L-2'] } }, tickets: {
  'L-1': paused, 'L-2': paused, 'L-3': { state: 'triaged', lane: 'A' },
} });
const lambdaC = N.collect({ word: 'lambda' });
const lambda = lambdaC.items;
t('DS-1300 AC1 a batch held on the usage limit is no item, and no ticket is one', lambda.length, 0);
t('DS-344 AC5 its note names the limit and how many workers wait', /^held on the weekly usage limit until .+: nothing new starts, and 2 paused workers wait\. It carries on by itself once the limit lifts$/.test(lambdaC.usage[0]?.text ?? ''), true);
const lambdaText = N.listText(lambdaC);
t(`DS-1300 AC1 the list says nothing needs you, and when the hold lifts (${lambdaText})`, /^Nothing needs you in lambda\. Lifts by itself: held on the weekly usage limit until .+\.$/.test(lambdaText), true);
t('DS-1300 AC3 desk-q\'s count agrees with needs-you\'s over the same state', `${N.needsCount(loadRepos().find((r) => r.name === 'lambda')).shown} ${lambda.filter((i) => !N.forSession(i)).length}`, '0 0');
// DS-737, carried onto DS-1300's note: the hold's JSON carries its reset as an ISO time.
t('DS-737 a usage hold\'s JSON carries its reset as an ISO time', N.listItems({ word: 'lambda' }).usage.find((u) => u.key === 'usage-limit')?.resets_at, new Date(wreset * 1000).toISOString());
t('DS-737 an item carries no resets_at', N.listItems({ word: 'beta' }).items.some((i) => 'resets_at' in i), false);
t('DS-1300 AC2 done on the hold is recorded', N.record({ word: 'lambda', ticket: 'usage-limit', action: 'done' }).ok, true);
t('DS-1300 AC2 once done, the same hold is not shown again', N.collect({ word: 'lambda' }).usage.length, 0);
put('lambda', { port: 4100, beat: 1, supervised: true, batch: { usage_hold: { since: minsAgo(1), type: 'seven_day', resets_at: wreset + 7 * 86400, paused: [] } }, tickets: {
  'L-1': paused, 'L-2': paused, 'L-3': { state: 'triaged', lane: 'A' },
} });
t('DS-1300 AC2 a new hold, with a new reset time, is shown once more', N.collect({ word: 'lambda' }).usage.length, 1);
// A repo pinned to a subscription since set off: its queued work starts nowhere, and that is one item.
put('studia', { port: 4110, beat: 1, supervised: true, batch: { subscription_off: { since: minsAgo(5), email: 'ops@studia.example', login: 'work-2' } }, tickets: { 'S-1': { state: 'triaged', lane: 'A' } } });
const studia = N.collect({ word: 'studia' }).items;
t('a repo pinned to an off subscription is one item, and its queued ticket is none', studia.map((i) => `${i.t.key} ${i.kind}`).join(), 'subscription-off subscription-off');
t('its need names the repo, the email and the command that moves it', studia[0]?.need,
  'acme__studia is pinned to ops@studia.example, which is off (claude work-2), so no new work starts for it: move it to another subscription (desk-env subscription set acme__studia <default|email>), or set work-2 unused (desk-env logins set claude work-2 unused)');
t('and desk-q\'s NEEDS YOU count, and left, count it', `${N.needsCount(loadRepos().find((r) => r.name === 'studia')).shown} ${here('left', 'studia').out.split('\n')[0]}`, '1 desk-q counts 1 item needing you in studia.');
t('it offers pin and unused, which desk-env carries out, then done and not-now, and done is recorded (DS-1521 AC3)', `${studia[0]?.actions.map((a) => a[0]).join()} ${N.record({ word: 'studia', ticket: 'subscription-off', action: 'done' }).ok}`, 'pin,unused,done,not-now true');
t('DS-1521 AC3 pin with no subscription named changes nothing', N.record({ word: 'studia', ticket: 'subscription-off', action: 'pin' }).line.endsWith('pin needs the text to record.'), true);
const { needText: rowText } = await import('../desk/bin/desk-q.mjs');
const lr = loadRepos().find((r) => r.name === 'lambda');
const l1 = rowText(lr, lr.rows.find((x) => x.t.key === 'L-1'));
t(`DS-344 AC1 desk-q shows a paused worker on the weekly limit with its reset day and time (${l1})`, /^paused on the weekly usage limit until \S+ \d+ \S+ \d\d:\d\d, then resumes by itself$/.test(l1), true);
put('lambda', { port: 4100, beat: 1, supervised: true, tickets: { 'L-1': { state: 'running', lane: 'A', stage: '4/9' } } });
t('DS-344 AC5 with no hold there is no usage item', N.collect({ word: 'lambda' }).items.length, 0);

// ---- DS-314 AC2: a PR the person put back to draft (the pass recorded `undraft` held) needs them
const landed = (n, more = {}) => ({ state: 'done', lane: 'A', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', checks: [], at: minsAgo(1), ...more } });
put('iota', { port: 3900, beat: 1, supervised: true, tickets: {
  'E-1': { ...landed(51), undraft: { call: 'held', why: 'it was put back to draft by ben', action: 'undraft #51 to release it', sha: 'a', pr: 51 } },
  'E-2': { ...landed(52), undraft: { call: 'wait', why: 'checks running', sha: 'a', pr: 52 } },
  'E-3': { ...landed(53, { isDraft: false }), undraft: { call: 'held', why: 'it was put back to draft', action: 'undraft #53 to release it', sha: 'a', pr: 53 } },
} });
const ce = N.collect({ word: 'iota' });
const e1 = ce.items.find((i) => i.t.key === 'E-1');
t('DS-314 AC2 only the PR the person put back to draft is held; one out of draft is an ordinary PR item, one being undrafted is none',
  ce.items.map((i) => `${i.t.key}:${i.kind}`).sort().join(), 'E-1:held,E-3:pr');
t('DS-314 AC2 it is held by them on its PR, undrafting it the release',
  `${e1?.kind} | ${e1?.need} | ${e1?.actions.map(([a]) => a).join()}`,
  'held | you put PR #51 back to draft, so nothing undrafts or merges it: undraft it to release it (gh pr ready 51 --repo acme/iota) | undraft,done,not-now');
// DS-1521 AC3: undraft runs gh pr ready, then reads the PR back from GitHub.
put('und1521', { port: 4303, beat: 1, supervised: true, tickets: {
  'U-1': { ...landed(61), undraft: { call: 'held', why: 'it was put back to draft by ben', action: 'undraft #61 to release it', sha: 'a', pr: 61 } },
  'U-2': { ...landed(62), undraft: { call: 'held', why: 'it was put back to draft by ben', action: 'undraft #62 to release it', sha: 'a', pr: 62 } } } });
const readyCalls = [];
const undraftReads = (ok) => ({ ...STUB, gh: (args) => { readyCalls.push(args.slice(0, 3).join(' ')); return ok ? { ok: true, out: '' } : { ok: false, out: 'HTTP 403' }; } });
onGitHub(61, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'a' });
const undrafted = N.record({ word: 'und1521', ticket: 'U-1', action: 'undraft', reads: undraftReads(true) });
t('DS-1521 AC3 undraft runs gh pr ready and reads the PR back out of draft', `${undrafted.ok} ${readyCalls.join()} ${undrafted.line}`,
  'true pr ready 61 und1521 U-1: GitHub shows PR #61 out of draft, so it is released; the next pass takes it on from there.');
const refusedReady = N.record({ word: 'und1521', ticket: 'U-2', action: 'undraft', reads: undraftReads(false) });
t('DS-1521 AC3 an undraft GitHub refuses says so and keeps the item', `${refusedReady.ok} ${refusedReady.line}`, 'false und1521 U-2: GitHub refused to undraft PR #62 (HTTP 403), so it stays a draft and on your list.');
const er = loadRepos().find((x) => x.slug === 'acme__iota');
t('DS-314 AC2 desk-q counts it as needing you, and the one being undrafted as merging', [...er.rows, ...er.prs].map((x) => `${x.t.key}:${x.k}`).join(), 'E-1:needs,E-2:merging,E-3:needs');
const eScreen = repoScreen(er);
t('DS-314 AC2 desk-q\'s Queue lists it under Needs you, held by them on its PR',
  /Needs you · 2/.test(eScreen) && /E-1 +◆ needs you +#51 · held by you in draft · undraft it to release/.test(eScreen), true);
t('DS-314 AC2 its ticket page says how to release it',
  /Held by you: you put its PR #51 back to draft/.test(ticketScreen(er, 'E-1')) && ticketScreen(er, 'E-1').includes('gh pr ready 51 --repo acme/iota'), true);
onGitHub(51, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: null });
const d51 = N.record({ word: 'iota', ticket: 'E-1', action: 'done' });
t('DS-314 AC2 (DS-378) done reads it on GitHub, and says it is still a draft', `${d51.ok} ${/GitHub still shows PR #51 unmerged, still a draft/.test(d51.line)}`, 'false true');
onGitHub(51, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: null });
const u51 = N.record({ word: 'iota', ticket: 'E-1', action: 'done' });
t('DS-378 done on a held draft once undrafted says it is released, and records it',
  `${u51.ok} ${u51.line} ${queueOf('iota').tickets['E-1'].pr_status.isDraft}`, 'true iota E-1: GitHub shows PR #51 out of draft, so it is released; the next pass takes it on from there. false');
t('DS-378 it is no longer held', N.collect({ word: 'iota' }).items.find((i) => i.t.key === 'E-1')?.kind ?? 'none', 'pr');

// ---- DS-2019: a PR put back to draft and held until another PR merges (draft-hold.mjs)
const at2019 = '2026-11-18T10:00:00.000Z';
const held2019 = (n, seen, more = {}) => ({ ...landed(n), undraft: { call: 'held', why: 'it was put back to draft by ben', action: `undraft #${n} to release it`, sha: 'a', pr: n, ...more },
  ...(seen === null ? {} : { draft_hold: { pr: n, repo: 'acme/web', n: 9, reason: 'web ships first', at: at2019, ...(seen ? { seen: { for: at2019, unread: null, ...seen } } : {}) } }) });
put('hold2019', { port: 4304, beat: 1, supervised: true, tickets: {
  'H-1': held2019(71),
  'H-2': held2019(72, { state: null, unread: 'HTTP 502' }),
  'H-3': held2019(73, { state: 'MERGED' }),
  'H-4': held2019(74, { state: 'CLOSED' }),
  'H-5': held2019(75, null, { first: 'acme/web#9' }),
  'H-6': held2019(76, null),
  'H-7': { ...held2019(77, { state: 'OPEN' }), stuck: { why: 'still in conflict', pr: 77 } },
  'H-8': (({ draft_hold: h, ...t8 }) => ({ ...t8, draft_hold: { ...h, past: at2019 } }))(held2019(78, { state: 'OPEN' })),
} });
const items2019 = N.collect({ word: 'hold2019' }).items, item2019 = (k) => items2019.find((i) => i.t.key === k);
t('DS-2019 AC1 AC5 one held on an open or unread PR is off the list; one whose hold is over, or with none, is on it', items2019.map((i) => i.t.key).sort().join(), 'H-3,H-4,H-5,H-6,H-8');
t('DS-2019 AC7 one put back to draft again since its hold reads as the person\'s, with no hold', item2019('H-8')?.need.startsWith('you put PR #78 back to draft, so nothing undrafts or merges it: undraft it'), true);
const r2019 = loadRepos().find((x) => x.slug === 'acme__hold2019'), page2019 = (k) => ticketScreen(r2019, k).replace(/\n▌ /g, ' ').replace(/\s+/g, ' ');
t('DS-2019 AC1 desk-q shows it waiting on that PR', r2019.prs.concat(r2019.rows).filter((x) => ['H-1', 'H-2', 'H-7'].includes(x.t.key)).map((x) => `${x.t.key}:${x.k}`).sort().join(), 'H-1:waiting,H-2:waiting,H-7:waiting');
t('DS-2019 AC1 its ticket page names the PR and the reason', page2019('H-1').includes('you held its PR #71 in draft until acme/web#9 merges. Your reason: web ships first.'), true);
t('DS-2019 AC5 one whose PR cannot be read says why', page2019('H-2').includes('until acme/web#9 merges, which could not be read (HTTP 502)'), true);
t('DS-2019 AC3 merged where desk may not undraft it, the item says the hold is over', item2019('H-3')?.need, 'your hold on PR #73 until acme/web#9 merged is over: acme/web#9 merged, and config §3 standing-undraft is not yes, so desk leaves the undraft to you: undraft it to release it (gh pr ready 73 --repo acme/hold2019)');
t('DS-2019 AC4 closed without merging, the item says so', item2019('H-4')?.need, 'your hold on PR #74 until acme/web#9 merged is over: acme/web#9 closed without merging, so nothing else releases it: undraft it to release it (gh pr ready 74 --repo acme/hold2019)');
t('DS-2019 AC6 a body naming a PR to merge first recommends that hold, with its command', `${item2019('H-5')?.actions.map(([a]) => a).join()} ${item2019('H-5')?.need.includes('queue.mjs hold H-5 --until "acme/web#9 merged" --reason "its body says not to merge it before then"')}`, 'hold,undraft,done,not-now true');
t('DS-2019 AC7 one with no such hold reads as before', `${item2019('H-6')?.actions.map(([a]) => a).join()} ${item2019('H-6')?.need}`, 'undraft,done,not-now you put PR #76 back to draft, so nothing undrafts or merges it: undraft it to release it (gh pr ready 76 --repo acme/hold2019)');
t('DS-2019 hold is no action where the body names no PR', N.record({ word: 'hold2019', ticket: 'H-6', action: 'hold' }).ok, false);
{
  // The ask to merge a PR a later push put under a merge hold (new-holds.mjs), and one about no merge.
  const { addAsk, removeAsk } = await import('../desk/bin/asks.mjs');
  const dir = r2019.stateDir, hold = 'merge hold: deploys — `infra/**`';
  const ids = Object.fromEntries([['waits', 'H-1', { hold }], ['over', 'H-3', { hold }], ['none', 'H-6', { hold }], ['other', 'H-1', {}]].map(([k, on, more]) => [k, addAsk(dir, `Step ${k} on ${on}`, Date.now(), { on, ...more }).id]));
  const asked = (l) => Object.keys(ids).filter((k) => l.some((i) => i.t.key === `ask:${ids[k]}`)).join();
  t('DS-2019 AC1 an ask to merge a draft held until another PR merges is off the list and its count while that waits',
    [N.collect({ word: 'hold2019' }).items, N.needsCount(loadRepos().find((x) => x.slug === 'acme__hold2019')).items].map(asked).join(' | '), 'over,none,other | over,none,other');
  for (const id of Object.values(ids)) removeAsk(dir, id);
}

// A PR no ticket owns, put to the person with the command to merge it.
const settleIt = (name, pr) => `review it, then merge it yourself, pinned to its head (${guardedMerge(name, pr)}), or close it`;

// ---- DS-347 AC3: a green PR the merge driver has held on two loops for an unresolved thread, with no
// fix try left (DS-419), is the person's, naming the thread; a green PR it merges is not, and nor is
// one held for a thread a fix try is still left for. Its head is the commit its merge note names, where it names one.
const greenPr = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, ...more,
  pr_status: { pr, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: /\bat ([0-9a-f]{9})\b/.exec(more.merge_blocked ?? '')?.[1] ?? `h${pr}`, checks: passed, at: minsAgo(1) } });
const held347 = 'review feedback: 1 unresolved thread on a green PR, first desk/bin/pass.mjs:970 "Why does this hold not show in desk-q?"';
const spentTries = [{ try: 1, head: 'h0', kind: 'feedback' }, { try: 2, head: 'h1', kind: 'feedback' }];
put('xi', { port: 4300, beat: 1, supervised: true, merge: 'yes', tickets: {
  'X-1': greenPr(91),
  'X-2': greenPr(92, { merge_blocked: held347, fix_tries: spentTries }),
  'X-3': greenPr(93, { merge_blocked: held347 }),
  'X-4': greenPr(94, { merge_blocked: 'approval: an approving review is required at a71111111: a person approves it before desk merges it' }),
  'X-5': greenPr(95, { fix_tries: spentTries, stuck: { why: 'review feedback still open after 2 fix tries: 1 unresolved thread — src/auth.ts:9 "P0 a hung DOB probe"', pr: 95, head: 'h95' } }),
} });
const xi = N.collect({ word: 'xi' }).items;
t('DS-419 AC7 a PR out of fix tries for its feedback is the person\'s, naming the thread', xi.find((i) => i.t.key === 'X-5')?.need, 'PR #95 still has review feedback open desk\'s own repairs did not fix: src/auth.ts:9 "P0 a hung DOB probe". Send it to a worker to fix, reply on it, or accept it as built; desk then merges it once its checks are green.');
t('DS-347 AC3 a green PR the driver merges is not an item, and one it holds for a thread with no try left is', xi.filter((i) => !['X-4', 'X-5'].includes(i.t.key)).map((i) => `${i.t.key} ${i.kind}`).join(), 'X-2 pr');
t('DS-347 AC3 its need names the PR, the thread\'s path and its first line', xi.find((i) => i.t.key === 'X-2')?.need, 'PR #92 is held for review: 1 unresolved thread on a green PR, first desk/bin/pass.mjs:970 "Why does this hold not show in desk-q?". Send it to a worker to fix, reply on it, or accept it as built; desk then merges it.');
t('DS-419 AC1 a held thread with a fix try left is not the person\'s: a worker takes it', xi.some((i) => i.t.key === 'X-3'), false);
t('DS-433 AC3 a green PR GitHub requires an approving review on asks the person for one', xi.find((i) => i.t.key === 'X-4')?.need, 'PR #94 waits on a person\'s approval: an approving review is required. Review and approve it on GitHub; desk then merges it.');
t('DS-433 AC1 a green PR with no merge note, the driver\'s to merge, lists nothing', xi.some((i) => i.t.key === 'X-1'), false);

// #752: a PR the merge driver found with no mergeability answer for past its limit is the person's.
put('wr', { port: 4301, beat: 1, supervised: true, merge: 'yes', tickets: {
  'W-1': greenPr(97, { merge_blocked: 'merge ref: GitHub has not worked out whether #97 conflicts with its base at d97777777 for 75 minutes, and starts no run for that head: push a new commit (an empty one will do) for a fresh merge ref, or open a new PR from its branch' }),
} });
t('#752 a wedged merge ref is the person\'s, saying how to give it a fresh one', N.collect({ word: 'wr' }).items.find((i) => i.t.key === 'W-1')?.need,
  'PR #97 looks stuck on GitHub: GitHub has not worked out whether #97 conflicts with its base for 75 minutes, and starts no run for that head. Push a new commit to its branch (an empty one will do) for a fresh merge ref, or open a new PR from it; desk then merges it once it is green.');

// ---- DS-420: a red PR the merge driver declined is the person's as its reason says, never called green.
const redPr = (pr, more = {}) => { const g = greenPr(pr, more); return { ...g, pr_status: { ...g.pr_status, checks: [{ name: 'build', status: 'completed', conclusion: 'failure' }] } }; };
put('xi420', { port: 4301, beat: 1, supervised: true, merge: 'yes', tickets: {
  'Y-1': redPr(96, { merge_blocked: 'approval: an approving review is required at b96666666: a person approves it before desk merges it' }),
  'Y-2': redPr(97, { merge_blocked: 'review feedback: 1 unresolved thread on a red PR, first src/a.ts:3 "P0 drops the row"', fix_tries: spentTries }),
} });
const xi420 = N.collect({ word: 'xi420' }).items;
t('DS-420 AC2 a red fix PR that needs an approving review asks for the approval, not calling it a green feature', xi420.find((i) => i.t.key === 'Y-1')?.need,
  'PR #96 waits on a person\'s approval: an approving review is required. Review and approve it on GitHub; desk then merges it.');
t('DS-420 AC1 a red PR held for a thread with no try left names the thread, not calling it green', xi420.find((i) => i.t.key === 'Y-2')?.need,
  'PR #97 is held for review: 1 unresolved thread on a red PR, first src/a.ts:3 "P0 drops the row". Send it to a worker to fix, reply on it, or accept it as built; desk then merges it.');

// ---- DS-1521: open review feedback the fix tries left says what the feedback is, and offers options
// desk carries out: fix, reply, accept, and hand to the person it waits on.
const waitBody = "Review gate: waiting on @carol's full review round before this can merge.";
const pullbotTry = (pr) => ({ try: 2, kind: 'feedback', pr, head: 'h1', external: { login: 'agent-pullbot', check: 'Review gate' }, threads: [{ id: null, body: true, whole: true, text: `agent-pullbot's review body: ${waitBody}` }] });
const labelOnly = "review feedback still open after 2 fix tries: agent-pullbot's review body — agent-pullbot's review body";
put('fb1521', { port: 4302, beat: 1, supervised: true, merge: 'yes', tickets: {
  'F-1': greenPr(98, { fix_tries: spentTries, fix: pullbotTry(98), stuck: { why: labelOnly, pr: 98, head: 'h98' } }),
  'F-2': greenPr(99, { fix_tries: spentTries, stuck: { why: labelOnly, pr: 99, head: 'h99' } }),
  'F-3': greenPr(100, { fix_tries: spentTries, stuck: { why: 'review feedback still open after 2 fix tries: 2 unresolved threads — src/a.ts:1 "P1 one"; src/b.ts:2 "P2 two"', pr: 100, head: 'h100' } }),
  'F-4': greenPr(101, { fix_tries: spentTries, merge_blocked: 'review feedback: 2 unresolved threads on a green PR, first src/a.ts:1 "P1 one"' }),
  // The last try was not a feedback one, so the findings are read from the reason: a thread whose first
  // line holds "; ", and a finding listed in a review body, whose own text holds one too.
  'F-5': greenPr(103, { fix_tries: spentTries, fix: { try: 2, kind: 'checks', pr: 103, head: 'h103' },
    stuck: { why: 'review feedback still open after 2 fix tries: 1 unresolved thread — src/c.ts:3 "P1 one; and two"; alice\'s review body: P1: drops rows; the rest', pr: 103, head: 'h103' } }),
  // Only a review requesting changes is left, and no §4 People code reviewer is set.
  'F-6': greenPr(104, { fix_tries: spentTries, stuck: { why: 'review feedback still open after 2 fix tries: changes requested, which only the reviewer clears, by reviewing it again', pr: 104, head: 'h104' } }),
} });
onGitHub(104, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h104', reviews: [{ author: { login: 'erin' }, state: 'CHANGES_REQUESTED', body: '', submittedAt: minsAgo(5) }] });
onGitHub(99,{ state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h99', reviews: [{ author: { login: 'agent-pullbot' }, body: waitBody, submittedAt: minsAgo(5) }] });
const fb = Object.fromEntries(N.collect({ word: 'fb1521' }).items.map((i) => [i.t.key, i]));
const names = (i) => i?.actions.map(([a, why]) => `${a}${why != null ? '*' : ''}`).join();
t('DS-1521 AC1 a review body the try quoted is said in its own words, never by its label', fb['F-1']?.need,
  `PR #98 still has review feedback open desk's own repairs did not fix: agent-pullbot's review: "${waitBody}". It waits on @carol: hand it to them, or fix, reply or accept it yourself; desk then merges it once its checks are green.`);
t('DS-1521 AC1 a stuck reason from before that names the body by its label reads the body from GitHub', fb['F-2']?.need.includes(`agent-pullbot's review: "${waitBody}"`), true);
t('DS-1521 AC2 a body that waits on another person recommends handing it to them, then fix, reply and accept', names(fb['F-1']), 'hand carol*,fix,reply,accept,resume,done,not-now');
t('a feedback item says reply needs text, as record refuses it without, and the other options do not',
  N.listItems({ word: 'fb1521', reads: null }).items.find((i) => i.key === 'F-3')?.actions.filter((a) => ['fix', 'reply', 'accept'].includes(a.action)).map((a) => `${a.action}=${a.needs_text}`).join(), 'fix=false,reply=true,accept=false');
t('DS-1521 AC4 the recommended hand says why, and what happens next', fb['F-1']?.actions[0][1],
  'the review waits on @carol, which no code change settles: hand posts a PR comment asking @carol for what is needed and requests their review on GitHub, and the PR stays here until their review clears it');
t('DS-1521 AC2 threads in the code recommend fix, and number each finding', `${names(fb['F-3'])} | ${fb['F-3']?.need}`,
  'fix*,reply,accept,resume,done,not-now | PR #100 still has review feedback open desk\'s own repairs did not fix: (1) src/a.ts:1 "P1 one"; (2) src/b.ts:2 "P2 two". Send it to a worker to fix, reply on it, or accept it as built; desk then merges it once its checks are green.');
t('DS-1521 AC2 changes requested with no code reviewer recommend handing it to whoever requested them', `${names(fb['F-6'])} | ${fb['F-6']?.actions[0][1]}`,
  'hand erin*,resume,done,not-now | @erin requested changes, which only their own review clears: hand posts a PR comment asking @erin for what is needed and requests their review on GitHub, and the PR stays here until their review clears it');
t('DS-1521 AC3 done is never recommended beside them, and says what it checks', fb['F-3']?.actions.find(([a]) => a === 'done').slice(1).join('|'),
  '|if you settled it on GitHub yourself, done reads the PR there and then: merged, it is off your list; otherwise it stays, noting what GitHub showed');
// Each option carried out, through reads that stand in for GitHub, and read back.
const ghCalls = [];
const fbReads = (o = {}) => ({ ...STUB,
  threads: () => o.threads ?? { threads: [{ id: 'TA', text: 'src/a.ts:1 "P1 one"' }, { id: 'TB', text: 'src/b.ts:2 "P2 two"' }], err: '' },
  gh: (args) => {
    ghCalls.push(args);
    if (args[0] === 'pr') return o.refuse === args[1] ? { ok: false, out: 'HTTP 422' } : { ok: true, out: args[1] === 'comment' ? 'https://github.com/acme/fb1521/pull/1#issuecomment-1' : '' };
    return { ok: true, out: args.some((a) => String(a).includes('resolveReviewThread')) ? 'true' : 'https://github.com/acme/fb1521/pull/100#discussion_r1' };
  } });
const many = N.record({ word: 'fb1521', ticket: 'F-3', action: 'reply', text: 'Kept on purpose.', reads: fbReads() });
t('DS-1521 AC2 a reply with two findings and none named posts nothing', `${many.ok} ${many.line} ${ghCalls.length}`, 'false fb1521 F-3: it names 2 findings, so say which: reply "<n>: <text>", so nothing was posted. 0');
const replied = N.record({ word: 'fb1521', ticket: 'F-3', action: 'reply', text: '2: Kept on purpose: the row is dropped by design.', reads: fbReads() });
t('DS-1521 AC2 reply posts on the finding\'s thread, resolves it, and reads it back', `${replied.ok} ${replied.line}`,
  'true fb1521 F-3: src/b.ts:2 "P2 two": replied (https://github.com/acme/fb1521/pull/100#discussion_r1), and GitHub reads its thread resolved. The next pass reads the PR again and drops this item once nothing holds it.');
t('DS-1521 AC2 the reply went on thread TB with the person\'s words, then TB was resolved', ghCalls.map((a) => `${a.find((x) => String(x).startsWith('id='))} ${a.find((x) => String(x).startsWith('body=')) ?? 'resolve'}`).join('; '),
  'id=TB body=Kept on purpose: the row is dropped by design.; id=TB resolve');
ghCalls.length = 0;
const accepted = N.record({ word: 'fb1521', ticket: 'F-1', action: 'accept', reads: fbReads({ threads: { threads: [], err: '' } }) });
t('DS-1521 AC2 accept on a review body with no thread posts a PR comment quoting it', `${accepted.ok} ${ghCalls[0]?.slice(0, 3).join(' ')} ${ghCalls[0]?.at(-1)}`,
  `true pr comment 98 > agent-pullbot's review: "${waitBody}"\n\nAccepted as built: the person read this finding and is keeping the code as it is. Recorded through desk-needs-you.`);
ghCalls.length = 0;
onGitHub(98, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h98', reviewRequests: [] });
const unasked = N.record({ word: 'fb1521', ticket: 'F-1', action: 'hand', text: 'carol', reads: fbReads() });
t('DS-1521 AC2 hand that GitHub does not read back as a review request says so, and keeps the item', `${unasked.ok} ${/does not list them as a requested reviewer/.test(unasked.line)}`, 'false true');
onGitHub(98, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h98', reviewRequests: [{ login: 'carol' }] });
ghCalls.length = 0;
const handed = N.record({ word: 'fb1521', ticket: 'F-1', action: 'hand', reads: fbReads() });
t('DS-1521 AC2 hand comments to the person and requests their review, read back from GitHub', `${handed.ok} ${ghCalls.map((a) => a.slice(0, 2).join(' ')).join(', ')} ${ghCalls[1]?.at(-1)} ${/GitHub lists them as a requested reviewer/.test(handed.line)}`,
  'true pr comment, pr edit carol true');
t('DS-1521 AC2 the hand comment @-mentions them with what is needed', ghCalls[0]?.at(-1), `@carol, PR #98 waits on you for its review feedback:\n\n> agent-pullbot's review: "${waitBody}"\n\nHanded to you through desk-needs-you: your review settles it.`);
t('DS-1521 AC2 once handed it waits on them, off the list', N.collect({ word: 'fb1521' }).items.some((i) => i.t.key === 'F-1'), false);
const fixed = N.record({ word: 'fb1521', ticket: 'F-3', action: 'fix', reads: fbReads() });
const f3 = queueOf('fb1521').tickets['F-3'];
t('DS-1521 AC2 fix sends the open findings to a worker as the person\'s feedback try, read back from the queue', `${fixed.ok} ${f3.state} ${f3.fix?.kind} ${f3.fix?.person} ${f3.fix?.threads.map((x) => x.id).join('+')}`, 'true triaged feedback true TA+TB');
const fixedAll = N.record({ word: 'fb1521', ticket: 'F-4', action: 'fix', reads: fbReads() });
t('DS-1521 AC2 fix on a merge note, which names its first thread only, sends every thread open now', `${fixedAll.ok} ${queueOf('fb1521').tickets['F-4'].fix?.threads.map((x) => x.id).join('+')}`, 'true TA+TB');
// Beside a red review gate, the person's extra try quotes the latest verdict that gate reads in full,
// and says no P2 is left out.
{
  const AT = 'e'.repeat(40), BOT = 'agent-pullbot', LEFT_OUT = 'P2 findings are not part of this try';
  const P1 = 'src/c.ts:4 drops a column', GAP = 'AC1: "the export lists every order" — src/a.mjs:4 skips refunds';
  const verdict = (login, counts, lines, at) => ({ id: `R-${login}-${at}`, author: { login }, state: 'COMMENTED', submittedAt: `2026-12-27T0${at}:00:00Z`, commit: { oid: AT },
    body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${AT} ${['p0', 'p1', 'p2', 'deferred', 'gaps', 'unrefuted', 'partial'].map((k) => `${k}=${counts[k] ?? 0}`).join(' ')} vendor=codex round=1 -->\n${lines.join('\n')}` });
  const mixed = (login, at = 2) => verdict(login, { p1: 1, p2: 1, deferred: 1, gaps: 1 }, ['### P1', `- ${P1}`, '### P2', '- src/a.ts:4 names the wrong row', 'Deferred: the retry cap is left for a later change', '### Requirement gaps', `- ${GAP}`], at);
  const why = `review not clean after 2 fix tries (2 review): 1 P1 — P1: ${P1}`, threadsWhy = 'review feedback still open after 2 fix tries: 1 unresolved thread — src/a.ts:1 "P1 one"';
  const clean = verdict('me', {}, [], 1);
  // key: [PR, the check red on it, its stuck reason, its reviews on GitHub (null: they cannot be read)]
  const on = { 'GQ7-1': [341, 'gate-v', why, [mixed('me')]], 'GQ7-2': [342, 'gate-a', why, [clean, mixed(BOT)]], 'GQ7-3': [343, 'gate-e', why, [clean, mixed(BOT)]],
    'GQ7-4': [344, 'gate-v', threadsWhy, [mixed('me')]], 'GQ7-5': [345, 'gate-v', why, null], 'GQ7-6': [346, null, why, [mixed('me')]], 'GQ7-7': [347, 'gate-v', threadsWhy, null] };
  const GATES = ['gate-v', 'gate-a', 'gate-e'];
  put('gq7', { handle: 'me', port: 4212, beat: 1, supervised: true, tickets: Object.fromEntries(Object.entries(on).map(([k, [pr, red, stuck]]) => [k, { ...greenPr(pr, { fix_tries: spentTries, stuck: { pr, head: AT, at: minsAgo(30), why: stuck } }),
    pr_status: { ...greenPr(pr).pr_status, head: AT, checks: [...passed, ...GATES.map((name) => ({ name, status: 'completed', conclusion: name === red ? 'failure' : 'success', runId: '9', ...(name === red ? { errors: ['The gate failed: see the log'] } : {}) }))] } }])) });
  const cg = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__gq7', 'config.md');
  writeFileSync(cg, `${readFileSync(cg, 'utf8')}\n## 4. Toolchain\n\n| Field | Value |\n|---|---|\n| Required checks | ${GATES.map((x) => `\`${x}\``).join(', ')} |\n| State checks | \`gate-v: verdict\`, \`gate-a: approval\`, \`gate-e: external ${BOT}\` |\n`);
  for (const [pr, , , reviews] of Object.values(on)) if (reviews) onGitHub(pr, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: AT, baseRefName: 'main', reviews, comments: [] });
  const send = (key) => { const r = N.record({ word: 'gq7', ticket: key, action: 'fix', ...(on[key][2] === threadsWhy ? { reads: { ...STUB, ...(on[key][3] ? { pr: () => ({ v: { state: 'OPEN', headRefOid: AT, baseRefName: 'main', reviews: on[key][3], comments: [] }, err: '' }) } : { pr: () => ({ v: null, err: 'HTTP 502' }) }), threads: () => ({ threads: [{ id: 'TA', text: 'src/a.ts:1 "P1 one"' }], err: '' }) } } : {}) }), tk = queueOf('gq7').tickets[key]; return { ...r, tk, brief: tk.fix ? fixBrief(tk) : '' }; };
  const whole = ({ ok, tk, brief }) => [ok, tk.fix?.kind, tk.fix?.person, ['drops a column', 'names the wrong row', 'the retry cap is left', 'skips refunds'].every((x) => brief.includes(x)), brief.includes(LEFT_OUT)];
  for (const [key, gate, whose] of [['GQ7-1', 'verdict', "desk's own"], ['GQ7-2', 'approval', "another account's"], ['GQ7-3', 'external', "the outside reviewer's"]]) {
    t(`DS-2076 AC7 fix beside a red ${gate} gate quotes ${whose} latest verdict in full, no P2 left out`, JSON.stringify(whole(send(key))), JSON.stringify([true, 'review', true, true, false]));
  }
  t('DS-2076 AC7 so does fix on its open threads', JSON.stringify(whole(send('GQ7-4'))), JSON.stringify([true, 'feedback', true, true, false]));
  const unread = ['GQ7-5', 'GQ7-7'].map(send);
  t('DS-2076 AC7 with that review unread nothing is sent, and it says so', JSON.stringify(unread.map((r) => [r.ok, r.tk.fix ?? null, r.tk.state, /its "gate-v" check is red, and the review it reads could not be read from GitHub.*nothing was sent and it stays on your list\.$/.test(r.line)])), JSON.stringify(Array(2).fill([false, null, 'done', true])));
  const ungated = send('GQ7-6');
  t('DS-2076 AC7 with no red review gate the try is as before', JSON.stringify([ungated.ok, ungated.tk.fix?.gate_verdicts ?? null, ungated.brief.includes(LEFT_OUT)]), JSON.stringify([true, null, true]));
}
t('DS-1521 AC1 findings read from a stuck reason keep a "; " inside their own text, and a body finding as the body\'s', fb['F-5']?.need.includes('(1) src/c.ts:3 "P1 one; and two"; (2) alice\'s review: P1: drops rows; the rest.'), true);
const fbC = { threads: { threads: [{ id: 'TC', text: 'src/c.ts:3 "P1 one; and two"' }], err: '' } };
ghCalls.length = 0;
const onThread = N.record({ word: 'fb1521', ticket: 'F-5', action: 'reply', text: '1: Fixed in a3.', reads: fbReads(fbC) });
t('DS-1521 AC2 a reply to a thread named in a stuck reason posts on that thread', `${onThread.ok} ${ghCalls.map((a) => a.find((x) => String(x).startsWith('id=')) ?? a[1]).join(',')}`, 'true id=TC,id=TC');
ghCalls.length = 0;
const onBody = N.record({ word: 'fb1521', ticket: 'F-5', action: 'accept', text: '2', reads: fbReads(fbC) });
t('DS-1521 AC2 accept "2" on a body finding from a stuck reason posts a PR comment quoting it', `${onBody.ok} ${ghCalls.length} ${ghCalls[0]?.slice(0, 3).join(' ')} ${ghCalls[0]?.at(-1).split('\n')[0]}`, 'true 1 pr comment 103 > alice\'s review: P1: drops rows; the rest');
const gone = N.record({ word: 'fb1521', ticket: 'F-5', action: 'reply', text: '1: Fixed.', reads: fbReads({ threads: { threads: [], err: '' } }) });
t('DS-1521 AC2 a thread GitHub no longer shows open is said as such, never as resolved for sure', `${gone.ok} ${/no open thread matching it now \(resolved, or its text changed\)/.test(gone.line)}`, 'false true');
const FO = await import('../desk/bin/feedback-options.mjs');
t('DS-1521 a first line holding one quote of its own keeps the next thread apart', FO.reasonParts('src/a.ts:3 "Use 6" here"; src/b.ts:9 "Null check missing"; src/c.ts:1 "one; two"').join(' | '),
  'src/a.ts:3 "Use 6" here" | src/b.ts:9 "Null check missing" | src/c.ts:1 "one; two"');
t('DS-1521 a closed quote then `; <word> "` inside a first line stays one thread', FO.reasonParts('src/a.ts:3 "Use "foo"; call "bar" instead"; src/b.ts:9 "x"').join(' | '),
  'src/a.ts:3 "Use "foo"; call "bar" instead" | src/b.ts:9 "x"');
t('DS-1521 a file-level thread, a PR-level thread and a body quote each open a finding', FO.reasonParts('docs/a.md "one"; a PR-level thread "two"; a PR-level thread; "three"; src/c.ts:4').join(' | '),
  'docs/a.md "one" | a PR-level thread "two" | a PR-level thread | "three" | src/c.ts:4');
t('DS-1521 AC2 changes requested are handed to whoever requested them, never to me', [
  FO.changesBy({ me: 'avr', reviews: () => [{ state: 'COMMENTED', author: { login: 'bob' } }, { state: 'CHANGES_REQUESTED', author: { login: 'carol' } }] }),
  FO.changesBy({ me: 'avr', reviewer: 'dave', reviews: () => [] }),
  FO.changesBy({ me: 'avr', reviews: () => [{ state: 'CHANGES_REQUESTED', author: { login: 'avr' } }] })].join(','), 'carol,dave,');
t('DS-1521 a line cut mid-quote keeps the next thread apart', FO.reasonParts('src/a.ts:3 "say \\"x…"; a PR-level thread "y"').join(' | '), 'src/a.ts:3 "say \\"x…" | a PR-level thread "y"');
ghCalls.length = 0;
const part = N.record({ word: 'fb1521', ticket: 'F-5', action: 'accept', reads: fbReads({ threads: { threads: [], err: '' } }) });
t('DS-1521 AC2 accept on findings of which GitHub shows only some open names the one it did not post on', `${part.ok} ${ghCalls.length} ${/Not posted on src\/c\.ts:3 "P1 one; and two": GitHub shows no open thread matching it now/.test(part.line)}`, 'true 1 true');
t('DS-1521 AC2 fix says what it sent and what happens next', fixed.line, 'fb1521 F-3: sent its 2 findings to a worker on PR #100 for one more try (the queue shows its feedback try recorded and the ticket requeued, triaged); desk replies on and resolves each thread it fixes, and the review of its new head says whether any is left.');

// ---- DS-1781 AC3: F-3 was at its fix-try limit (its own feedback route is stuck there); the person's
// `fix` above requeued it, and the next pass spawns that try rather than recording it stuck again.
{
  const FT = await import('../desk/bin/fix-tries.mjs');
  const { decidePrStatus } = await import('../desk/bin/pass/pr-status.mjs');
  const { decideSpawn } = await import('../desk/bin/pass/spawn-loop.mjs');
  const { readyToStart } = await import('../desk/bin/pass/shared.mjs');
  const { applyFix } = await import('../desk/bin/pass/fix-tries-run.mjs');
  const before = greenPr(100, { key: 'F-3', fix_tries: spentTries });
  const threads = [{ id: 'TA', text: 'src/a.ts:1 "P1 one"' }];
  t('DS-1781 AC3 before the fix, its own tries are spent: its feedback route is stuck', FT.feedbackFix(before, { pr: 100, head: 'h100', threads }).call, 'stuck');
  // Each decision driven with `answer` giving back what its handler would.
  const drive = (steps, answer) => { const acts = []; for (let r = steps.next(); !r.done; r = steps.next(answer(r.value))) acts.push(r.value); return acts; };
  const prActs = drive(decidePrStatus({ tickets: { 'F-3': f3 }, dry: false, passAt: minsAgo(0), base: 'main', gate: { required: [], advisory: [] },
    openPrs: () => [{ number: 100, headRefName: f3.branch ?? 'fix/F-3', baseRefName: 'main', title: 'F-3: fix' }] }), (a) => (a.type === 'read-pr' ? { ...f3.pr_status, pr: 100 } : undefined));
  t('DS-1781 AC3 the next pass\'s PR status step neither finishes its try, adopts it nor lists its PR for the fix tries',
    JSON.stringify([prActs.filter((a) => ['fix-finished', 'adopt'].includes(a.type)).length, prActs.at(-1).undrafted.length]), '[0,0]');
  t('DS-1781 AC3 it is ready to start, with the person\'s try on it', `${readyToStart(f3)} ${FT.personUnstarted(f3.fix)}`, 'true true');
  const reads = { 'file-budget': false, 'fix-try-stale': false, shipped: null, fresh: false, placement: null, 'rows-needed': null, busy: null, 'lock-queue': false,
    'claim-upload': { ok: true, up: null }, 'read-repos': [], login: { login: { name: 'a' }, vars: {}, row: 'login=null', line: '' },
    setup: { wt: '/wt/F-3', kept: true, renamed: '', ok: true, exitOk: true, out: '', retried: '' } };
  const spawnActs = drive(decideSpawn({ t: f3, at: minsAgo(0), dry: false, stop: false, attempts: 0, slots: 2, cloudAttempts: 0, cloudSlots: 0, cloudRunning: 0, cloudLimit: 0, cloudHeld: false,
    rerun: false, resume: false, handoff: false, dbDown: false, dbUp: false, fetchLimit: '60' }), (a) => (Object.hasOwn(reads, a.type) ? reads[a.type] : undefined));
  t('DS-1781 AC3 and the spawn starts its worker', `${spawnActs.at(-1).type} ${spawnActs.at(-1).how}`, 'start local');
  // A pass that read F-3 before the record, and reaches its fix tries after it, writes no stuck over it.
  const log = [];
  const ctx = { PASS_AT: minsAgo(0), out: [], queue: () => queueOf('fb1521'), q: (...a) => log.push(a), sayWait: (...a) => log.push(a) };
  applyFix(ctx, before, 100, 'h100', FT.feedbackFix(before, { pr: 100, head: 'h100', threads }));
  t('DS-1781 AC1 a pass that read it before the fix leaves it to the try, recording no stuck', `${log.length} ${/left to the fix try queued for it/.test(ctx.out[0])}`, '0 true');
}
// DS-1781 AC2: a person's try the queue does not read back as sent is said so, with why.
{
  const { notQueued } = await import('../desk/bin/fix-tries.mjs');
  const sent = { kind: 'feedback', person: true };
  t('DS-1781 AC2 triaged with the try on it, it is sent', notQueued({ state: 'triaged', fix: sent }, sent), null);
  t('DS-1781 AC2 parked behind a blocker, it says what holds it', notQueued({ state: 'parked', park: { question: 'held by orchestrator: blocked by F-9' }, fix: sent }, sent),
    'the queue shows it parked after the requeue (held by orchestrator: blocked by F-9), so its worker starts only once that clears');
  t('DS-1781 AC2 with the try finished, it is not sent', notQueued({ state: 'triaged', fix: { ...sent, finished: 'x' } }, sent), 'the queue shows a finished feedback try on it after the requeue, so no worker takes the one sent');
  t('DS-1781 AC2 an unread queue is not taken as sent', /could not be read back/.test(notQueued(null, sent)), true);
}

// ---- DS-351 AC2: an epic admitted with no session waits on its drafted plan as one item, and its
// children held behind it are not items of their own.
const planQ = 'feature plan awaiting your answer: the spine and owner table for P-1 are drafted, with 2 children held behind it: read /s/plan.md, then start, edit or discard it';
const behindP = { state: 'parked', lane: 'A', held_by: 'P-1', park: { question: 'held by orchestrator: blocked by P-1 — starts once their PRs merge' } };
put('omicron', { port: 4555, beat: 1, supervised: true, tickets: { 'P-1': { ...parked('epic', 5, planQ), type: 'Epic' }, 'P-2': behindP, 'P-3': behindP } });
const om = N.collect({ word: 'omicron' }).items;
t('DS-351 AC2 the plan is one needs-you item, of kind plan, its children waiting', om.map((i) => `${i.t.key} ${i.kind}`).join(), 'P-1 plan');
// DS-806: in plain words, "the spine" being the feature's acceptance specs.
t('DS-351 AC2 its need is the plan park, and its recommendation is to answer it', `${om[0]?.need === `${planQ.replace('the spine', 'the acceptance specs')} (2 tickets wait behind this)`} ${om[0]?.actions.map(([a]) => a).join()}`, 'true answer,not-now');
t('DS-351 AC2 an answer to it is recorded on the epic', `${N.record({ word: 'omicron', ticket: 'P-1', action: 'answer', text: 'start' }).ok} ${answers().at(-1)?.args.join(' ')}`, 'true P-1 --all start');

// ---- DS-375: a PR stuck after its fix tries is read against its checks now, names the step its run
// failed at, and recommends done only when the step is on GitHub.
const LINT = 'Lint, Type Check & Build';
const stuckPr = (pr, checks, stuck) => ({ state: 'done', lane: 'A', result: { pr }, stuck: { pr, head: `h${pr}`, at: minsAgo(30), ...stuck },
  pr_status: { pr, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: `h${pr}`, checks, at: minsAgo(1) } });
const lintRed = { name: LINT, status: 'completed', conclusion: 'failure' };
const flowsGreen = { name: 'Flows image', status: 'completed', conclusion: 'success' };
const flowsCmd = { name: 'Flows image', command: './scripts/ensure-flows-image.sh' };
const lead375 = 'still red after 1 fix try';
const why375 = (checks) => ({ lead: lead375, checks, why: 'as the pass wrote it' });
put('sigma', { port: 4600, beat: 1, supervised: true, merge: 'yes', tickets: {
  'S-1': stuckPr(101, [lintRed, flowsGreen, ...passed], why375([{ name: LINT, step: 'Run eslint' }, flowsCmd])),
  'S-2': stuckPr(102, [flowsRed[0], ...passed], why375([flowsCmd])),
  'S-3': stuckPr(103, [lintRed, ...passed], why375([{ name: LINT, step: 'Check portal schema mirror', command: 'apply the PR\'s migrations to staging first' }])),
  'S-4': stuckPr(104, [flowsGreen, ...passed], why375([flowsCmd])),
  'S-5': stuckPr(105, [lintRed, ...passed], { why: 'still red after 2 fix tries: Lint' }),
  'S-6': stuckPr(106, [lintRed, flowsRed[0], ...passed], why375([{ name: LINT, step: 'Run eslint' }, flowsCmd])),
} });
const sg = Object.fromEntries(N.collect({ word: 'sigma' }).items.map((i) => [i.t.key, i]));
const recommends = (i) => i?.actions[0]?.[1] != null;
put('ds494', { port: 4610, beat: 1, supervised: true, merge: 'yes', tickets: {
  'E-1': stuckPr(201, [lintRed, ...passed], why375([{ name: LINT, error: 'ReferenceError: React is not defined' }])),
  'E-2': stuckPr(202, [lintRed, ...passed], why375([{ name: LINT }])),
} });
const e494 = Object.fromEntries(N.collect({ word: 'ds494' }).items.map((i) => [i.t.key, i]));
// A PR held for the person is aged from when it became theirs (undraft.at), not from its admit.
put('ds897', { port: 4612, beat: 1, supervised: true, merge: 'yes', tickets: {
  'G-1': { ...stuckPr(301, [lintRed, ...passed], why375([{ name: LINT }])), undraft: { call: 'person', why: 'w', at: minsAgo(5) } },
} });
const g897 = N.collect({ word: 'ds897' }).items.find((i) => i.t.key === 'G-1');
t('#897 a PR item is aged from when it became the person\'s, not from its admit', Math.round((NOW - g897?.since) / 60000), 5);

t('DS-494 AC2 the item quotes the error line', e494['E-1']?.need, `PR #201: "${LINT}" is failing, and desk's own repairs did not fix it. "${LINT}" says: "ReferenceError: React is not defined". Fix it on its branch; desk then merges it once its checks are green.`);
// DS-1833 AC2: a fix try stopped as a repeat names every failing line and the tries spent, and recommends resume.
const repeat1833 = { checks: [LINT], lines: [{ name: LINT, line: 'a.test: expected 2 to equal 3' }, { name: LINT, line: 'b.test: timed out' }], try: 3, prev: 2, spent: 2 };
put('ds1833', { port: 4613, beat: 1, supervised: true, merge: 'yes', tickets: {
  'R-1': stuckPr(211, [lintRed, ...passed], { ...why375([{ name: LINT, error: 'a.test: expected 2 to equal 3' }]), repeat: repeat1833 }),
  'R-2': stuckPr(212, [{ ...lintRed, conclusion: 'success' }, { name: 'Other', status: 'completed', conclusion: 'failure' }, ...passed], { ...why375([{ name: LINT, error: 'x' }, { name: 'Other', error: 'y' }]), repeat: repeat1833 }),
} });
const r1833 = Object.fromEntries(N.collect({ word: 'ds1833' }).items.map((i) => [i.t.key, i]));
t('DS-1833 AC2 the stopped repeat names every failing line and the tries spent', r1833['R-1']?.need, `PR #211: "${LINT}" is failing, and desk's own repairs did not fix it. Desk made 2 repairs, and the last was sent at these same failing lines, so another would repeat it and none was sent: "${LINT}": "a.test: expected 2 to equal 3"; "${LINT}": "b.test: timed out". A resume with an instruction sends one more repair carrying it. Fix it on its branch; desk then merges it once its checks are green.`);
t('DS-1833 AC2 and recommends resume with an instruction', r1833['R-1']?.actions[0][0], 'resume');
t('DS-1833 a repeat whose check has since gone green is no longer said', /same failing lines/.test(r1833['R-2']?.need ?? ''), false);
t('DS-494 AC2 and is not worded as a step only the person can do', /only a person can/.test(e494['E-1']?.actions[0][1] ?? 'only a person can'), false);
t('DS-494 AC3 with no error line it is as today', `${e494['E-2']?.need} | ${e494['E-2']?.actions[0][1]}`, `PR #202: "${LINT}" is failing, and desk's own repairs did not fix it. Fix it on its branch; desk then merges it once its checks are green. | only a person can do this step; say done once it is done, and the PR is checked on GitHub there and then: unchanged, it stays on your list, noting what GitHub showed`);
t('DS-375 AC1 a check gone green on the same head is no longer named', sg['S-1']?.need, `PR #101: "${LINT}" (failed at "Run eslint") is failing, and desk's own repairs did not fix it. Fix it on its branch; desk then merges it once its checks are green.`);
t('DS-375 AC2 the item names the step the run failed at', sg['S-1']?.need.includes('(failed at "Run eslint")'), true);
t('DS-375 AC1 a step on GitHub left: done is still recommended', `${sg['S-1']?.actions[0][0]} ${recommends(sg['S-1'])}`, 'done true');
t('DS-375 AC1 once every check it named is green it is not stuck: a PR the driver merges is no item', 'S-4' in sg, false);
t('DS-375 AC3 a §4 Check builds check names its command as what unblocks it', sg['S-2']?.need, 'PR #102: "Flows image" needs a step outside GitHub: ./scripts/ensure-flows-image.sh. Do that step; desk then merges it once its checks are green.');
t('DS-375 AC4 a step outside GitHub: done is offered but not recommended, and says what the step is',
  `${sg['S-2']?.actions.map(([a]) => a).join()} ${recommends(sg['S-2'])} ${sg['S-2']?.actions[0][2]}`,
  'done,resume,not-now false the step is outside GitHub (./scripts/ensure-flows-image.sh), so only a person can run it. Afterwards desk reads the checks on each pass: once "Flows image" is green, the item drops off; while any is still red it stays on your list naming it. done reads the PR on GitHub there and then: unchanged, it stays on your list, noting what GitHub showed');
t('DS-375 AC4 its listed line carries no recommendation', here('list', 'sigma').out.split('\n').some((l) => l.startsWith('sigma S-2 pr') && !l.includes('recommended')), true);
t('DS-375 AC5 a §4 Pre-merge steps step is named from the config, with no done recommended',
  `${sg['S-3']?.need} | ${recommends(sg['S-3'])}`, `PR #103: "${LINT}" (failed at "Check portal schema mirror") needs a step outside GitHub: apply the PR's migrations to staging first. Do that step; desk then merges it once its checks are green. | false`);
t('DS-375 AC4 beside a check on GitHub, it drops off only once every check it is stuck on is green',
  sg['S-6']?.actions[0][2], `the step is outside GitHub (./scripts/ensure-flows-image.sh), so only a person can run it. Afterwards desk reads the checks on each pass: once "${LINT}", "Flows image" are green, the item drops off; while any is still red it stays on your list naming it. done reads the PR on GitHub there and then: unchanged, it stays on your list, noting what GitHub showed`);
t('DS-375 a reason recorded before the pass kept its checks still names them', sg['S-5']?.need, 'PR #105 has failing checks desk\'s own repairs did not fix: Lint. Fix them on its branch; desk then merges it once its checks are green.');
// DS-548: a ready PR whose check build desk ran failed (fix-tries.mjs buildStep) goes to a worker.
const flowsBuilt = { name: 'Flows image', build: './scripts/ensure-flows-image.sh', error: 'ECR denied the push' };
const premergeStep = { name: LINT, step: 'Check portal schema mirror', command: 'apply the PR\'s migrations to staging first' };
put('ds548', { port: 4615, beat: 1, supervised: true, merge: 'yes', tickets: {
  'B-1': stuckPr(301, [flowsRed[0], ...passed], { lead: 'its check build `./scripts/ensure-flows-image.sh` exited 1', checks: [flowsBuilt], why: 'as the pass wrote it' }),
  'B-2': stuckPr(302, [flowsRed[0], lintRed, ...passed], { lead: 'its check build `./scripts/ensure-flows-image.sh` exited 1', checks: [flowsBuilt, premergeStep], why: 'as the pass wrote it' }),
  'B-3': stuckPr(303, [lintRed, ...passed], why375([premergeStep])),
} });
const b548 = Object.fromEntries(N.collect({ word: 'ds548' }).items.map((i) => [i.t.key, i]));
t('DS-548 AC4 a failed check build quotes its last line and asks for a worker, not a step outside GitHub', b548['B-1']?.need,
  'PR #301: "Flows image"\'s check build `./scripts/ensure-flows-image.sh` failed, and its last line says: "ECR denied the push". Send it back to a worker on the PR with what to fix, or fix it on its branch; desk then merges it once its checks are green.');
t('DS-548 AC4 a worker on the PR is recommended, not done', `${b548['B-1']?.actions.map(([a]) => a).join()} ${b548['B-1']?.actions[0][0]} ${recommends(b548['B-1'])}`, 'resume,done,not-now resume true');
t('DS-548 AC4 beside a pre-merge step it names both, the step still the person\'s', b548['B-2']?.need,
  `PR #302: "Flows image"'s check build \`./scripts/ensure-flows-image.sh\` failed, and its last line says: "ECR denied the push"; "${LINT}" (failed at "Check portal schema mirror") needs a step outside GitHub: apply the PR's migrations to staging first. Send it back to a worker on the PR with what to fix, or fix it on its branch, and do that step; desk then merges it once its checks are green.`);
t('DS-548 AC5 negative control: a pre-merge step alone is the person\'s with nothing recommended, as today', `${b548['B-3']?.actions[0][0]} ${recommends(b548['B-3'])}`, 'done false');
// ---- A review gate that wants a person's approval, from error lines recorded on studia-web PRs
// #2555 and #2546, and the lines desk's own review-gate.mjs writes.
const { failureLines } = await import('../desk/bin/gate.mjs');
const failureLine = (notes) => failureLines(notes)[0] ?? null;
const { checkApproval } = await import('../desk/templates/scripts/desk/review-gate.mjs');
const GATE_NOTES = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'review-gate-annotations.json'), 'utf8'));
const GATE = '🔐 Review gate', GATE_STEP = 'Require an approval unless a small fix, docs or chore change';
const gateRed = (error) => ({ name: GATE, status: 'completed', conclusion: 'failure', error });
const gateStuck = (pr, error, more = {}) => stuckPr(pr, [gateRed(error), ...passed], why375([{ name: GATE, step: GATE_STEP }, ...(more.checks ?? [])]));
const protectedLine = failureLine(GATE_NOTES.protected), limitLine = failureLine(GATE_NOTES['file-limit']);
t('DS-499 the error line is the gate\'s, not GitHub\'s exit code line', protectedLine.startsWith('Approval required — 2 protected file(s)'), true);
const staleLine = 'Approval required — 1 protected file(s): `apps/web/package.json` — and mousedown\'s approval predates 9354a90.';
// Six protected paths as long as a real migration's, so the line is the longest shape the gate writes.
const longPath = (i) => `packages/db/prisma/migrations/2026110712000${i}_update_customer_preferences_and_settings/migration.sql`;
const gateFiles = Array.from({ length: 31 }, (_, i) => ({ filename: i < 6 ? longPath(i) : `src/${i}.ts`, additions: 1, deletions: 0 }));
const deskGate = checkApproval({ title: 'feat: preferences', head: 'new', author: 'me' }, gateFiles, [{ user: { login: 'mousedown' }, state: 'APPROVED', commit_id: 'old' }], new Set(['mousedown']),
  { protected: 'migrations/', generated: '^$', fileLimit: 30, exemptTypes: 'fix|docs|chore' });
const deskLine = failureLine([{ annotation_level: 'failure', message: deskGate.message }]);
const otherLine = 'Approval required — a `feat(messaging):` title, and only fix, docs, chore merge without an approval.';
const approved499 = { name: GATE, status: 'completed', conclusion: 'success' };
const gateTickets = {
  'V-1': gateStuck(121, protectedLine),
  'V-2': gateStuck(122, limitLine),
  'V-3': gateStuck(123, staleLine),
  'V-4': gateStuck(124, deskLine),
  'V-5': gateStuck(125, otherLine),
  'V-6': stuckPr(126, [lintRed, gateRed(protectedLine), ...passed], why375([{ name: LINT, step: 'Run eslint' }, { name: GATE, step: GATE_STEP }])),
  'V-7': { ...greenPr(127), merge_blocked: `approval: "${GATE}" needs approval from a human reviewer at abc123456: a person approves it before desk merges it`, pr_status: { ...greenPr(127).pr_status, head: 'abc123456127', checks: [gateRed(protectedLine), ...passed] } },
  'V-8': gateStuck(128, protectedLine),
};
put('phi', { port: 4620, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'Chris Anthony (@mousedown)', 'Product owner': 'Sam' }, tickets: gateTickets });
const vi = () => Object.fromEntries(N.collect({ word: 'phi' }).items.map((i) => [i.t.key, i]));
const v1 = vi();
// DS-701: items held by the same thing share a `cause`, so one answer can settle them together.
const phi701 = Object.fromEntries(N.listItems({ word: 'phi', reads: null }).items.map((i) => [i.key, i.cause]));
t('DS-701 two PRs held by the same approval share a cause', `${phi701['V-1'] != null} ${phi701['V-1'] === phi701['V-8']}`, 'true true');
t('DS-701 a different approval is another cause', phi701['V-2'] !== phi701['V-1'] && phi701['V-2'] != null, true);
t('DS-701 a PR held by a failing check beside the approval has no shared cause', phi701['V-6'], null);
t('DS-701 the cause is keyed to its repo', phi701['V-1']?.startsWith('acme__phi:approval:'), true);
// DS-1131 AC3: items sharing one root are listed as one item naming each of them.
if (PART === 1) {
  const lines = N.listText(N.collect({ word: 'phi' })).split('\n');
  const json = N.listItems({ word: 'phi', reads: null }).items;
  const head = json.find((i) => i.dependants?.includes('V-1') && i.dependants.includes('V-8'));
  const named = `(one root holds ${head?.dependants.length} items, ${head?.dependants.slice(0, -1).join(', ')} and ${head?.dependants.at(-1)}: each one's own step is below, and record takes each one's answer)`;
  t('DS-1131 AC3 PRs held by one approval are one listed line naming each, and the rest have no line of their own',
    `${lines.filter((l) => l.includes(named)).length} ${lines.filter((l) => head?.dependants.some((k) => l.startsWith(`phi ${k} `))).map((l) => l.split(' ')[1]).join()}`, `1 ${head?.key}`);
  const rest = head?.dependants.filter((k) => k !== head.key) ?? [];
  t('DS-1131 AC3 each other PR keeps its own need, PR number included, on a line under the item',
    rest.map((k) => lines.some((l) => l.startsWith(`  ${k}: `) && l.includes(json.find((i) => i.key === k)?.question))).join(), rest.map(() => 'true').join());
  t('DS-1131 AC3 the JSON keeps each item, the first naming its dependants and the rest pointing at it',
    `${!!head} ${json.filter((i) => i.root === head?.id).map((i) => i.key).sort().join()} ${json.length === N.collect({ word: 'phi' }).items.length}`, `true ${head?.dependants.filter((k) => k !== head.key).sort().join()} true`);
  t('DS-1131 a listed item carries its contract, its key, need and recommended action', ['blocked', 'why_you', 'if_silent'].every((k) => json.find((i) => i.key === 'V-1')?.contract?.[k]), true);
}
const TAIL = 'No code change clears it, only an approving review on GitHub at its latest commit; desk then merges it once its checks are green.';
t('DS-499 AC1 protected files: the reason in plain words and the approver, not "fix it on its branch"', v1['V-1']?.need, `PR #121 needs Chris Anthony's approval: it changes a database migration and the database schema. ${TAIL}`);
t('DS-499 AC1 the file limit', v1['V-2']?.need, `PR #122 needs Chris Anthony's approval: it has 37 changed files, over the 30-file limit. ${TAIL}`);
t('DS-499 AC1 another protected file is named, and an approval of an older commit is said', v1['V-3']?.need, `PR #123 needs Chris Anthony's approval: it changes \`apps/web/package.json\`. mousedown approved an earlier commit, so it needs approving again. ${TAIL}`);
t('DS-499 AC1 desk\'s own gate line reads the same', v1['V-4']?.need, `PR #124 needs Chris Anthony's approval: it changes a database migration and 1 more protected file, and it has 31 changed files, over the 30-file limit. mousedown approved an earlier commit, so it needs approving again. ${TAIL}`);
t('DS-499 AC3 a line naming neither cause is as today', `${v1['V-5']?.need} | ${v1['V-5']?.actions.map(([a]) => a).join()}`, `PR #125: "${GATE}" (failed at "${GATE_STEP}") is failing, and desk's own repairs did not fix it. Fix it on its branch; desk then merges it once its checks are green. | done,resume,not-now`);
t('DS-499 AC1 beside a check a person fixes, that check is asked for and the approval said after it', v1['V-6']?.need, `PR #126: "${LINT}" (failed at "Run eslint") is failing, and desk's own repairs did not fix it. Fix it on its branch; desk then merges it once its checks are green. It also needs Chris Anthony's approval: it changes a database migration and the database schema.`);
t('DS-499 AC2 beside another red check there is no waiting to do', v1['V-6']?.actions.map(([a]) => a).join(), 'done,resume,not-now');
t('DS-499 AC1 a §4 State check the driver noted reads the same', v1['V-7']?.need, `PR #127 needs Chris Anthony's approval: it changes a database migration and the database schema. ${TAIL}`);
// DS-1711 AC2: with a code reviewer to ask, handing it to them for the approval is offered after waiting.
t('DS-499 AC2 the item offers waiting first', `${v1['V-1']?.kind} ${v1['V-1']?.actions.map(([a]) => a).join()}`, 'pr waiting,hand mousedown,done,resume,not-now');
t('DS-499 AC2 waiting is not an action on any other PR', N.record({ word: 'phi', ticket: 'V-5', action: 'waiting' }).ok, false);
t('DS-499 AC2 waiting is recorded', N.record({ word: 'phi', ticket: 'V-1', action: 'waiting' }).ok, true);
N.record({ word: 'phi', ticket: 'V-8', action: 'waiting' });
t('DS-499 AC2 it is not listed again, and desk-q counts it put off', `${'V-1' in vi()} ${N.collect({ word: 'phi' }).putOff}`, 'false 2');
const again = (key, change) => { const q = queueOf('phi').tickets; put('phi', { port: 4620, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'Chris Anthony (@mousedown)' }, tickets: { ...q, [key]: change(q[key]) } }); };
again('V-1', (x) => ({ ...x, pr_status: { ...x.pr_status, approvals: ['mousedown'] } }));
t('DS-499 AC2 an approval brings it back, saying so', vi()['V-1']?.need.endsWith('approvals none → mousedown.)'), true);
again('V-8', (x) => ({ ...x, stuck: { ...x.stuck, head: 'h128b' }, pr_status: { ...x.pr_status, head: 'h128b' } }));
t('DS-499 AC2 a new head brings it back', vi()['V-8']?.need.includes('pr-head h128 → h128b'), true);
again('V-2', (x) => ({ ...x, pr_status: { ...x.pr_status, checks: [approved499, ...passed] } }));
t('DS-499 AC2 a gate gone green leaves nothing to ask', 'V-2' in vi(), false);
put('chi', { port: 4630, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'none', 'Product owner': 'Sam, @sam' }, tickets: { 'W-1': gateStuck(131, limitLine) } });
put('psi', { port: 4640, beat: 1, supervised: true, merge: 'yes', tickets: { 'W-2': gateStuck(132, limitLine) } });
put('omega499', { port: 4650, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'you' }, tickets: { 'W-3': gateStuck(133, limitLine) } });
t('DS-499 AC1 no reviewer falls back to the product owner', N.collect({ word: 'chi' }).items[0]?.need.startsWith('PR #131 needs Sam\'s approval:'), true);
t('DS-499 AC1 neither row: a person with approval rights', N.collect({ word: 'psi' }).items[0]?.need.startsWith('PR #132 needs approval from a person with approval rights:'), true);
t('DS-499 AC1 a row that is the user', N.collect({ word: 'omega499' }).items[0]?.need.startsWith('PR #133 needs your approval:'), true);
t('DS-1711 AC2 no hand is offered where no code reviewer other than you is named', ['chi', 'omega499'].map((w) => N.collect({ word: w }).items[0]?.actions.some(([a]) => a.startsWith('hand'))).join(), 'false,false');
// ---- DS-1711: a clean PullBot approval quoted in a review feedback stuck reason is no feedback. Beside a
// review gate asking a person's approval for protected files, that approval is the item, offered to the code reviewer.
const clean1711 = 'PullBot reviewed 90de3f6 and found no P0, P1 or P2 findings and nothing deferred. Approved. — PullBot';
const noSha1711 = clean1711.replace(' 90de3f6', ''); // an item still listed names no commit
const fbWhy1711 =`review feedback still open after 2 fix tries: agent-pullbot's review body — "${clean1711}"`;
const fbTry1711 = (pr) => ({ try: 2, kind: 'feedback', pr, head: `h${pr}`, external: { login: 'agent-pullbot', check: GATE }, threads: [{ id: null, body: true, whole: true, open_only: true, text: `agent-pullbot's review body: ${clean1711}` }] });
put('ds1711', { port: 4671, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'Chris Anthony (@mousedown)' }, tickets: {
  'K-1': stuckPr(141, [gateRed(protectedLine), ...passed], { why: fbWhy1711 }),
  'K-2': { ...stuckPr(142, [gateRed(protectedLine), ...passed], { why: fbWhy1711 }), fix_tries: spentTries, fix: fbTry1711(142) },
  'K-3': stuckPr(143, [gateRed('Review gate failed: no approval yet'), ...passed], { why: fbWhy1711 }),
  'K-4': stuckPr(144, [gateRed(protectedLine), ...passed], { why: `review feedback still open after 2 fix tries: agent-pullbot's review body — "Approved, but please rename the helper first: P1=1"` }),
  'K-5': stuckPr(145, [gateRed(protectedLine), ...passed], { why: `review feedback still open after 2 fix tries: agent-pullbot's review body — "This cannot be approved yet: the migration drops users.email with no backfill."` }),
  'K-6': stuckPr(146, [gateRed(protectedLine), ...passed], { why: `review feedback still open after 2 fix tries: agent-pullbot's review body, changes requested — "${noSha1711}"` }),
  'K-7': stuckPr(147, [gateRed(protectedLine), ...passed], { why: `review feedback still open after 2 fix tries: agent-pullbot's review body — "Approved. ${'Found no findings. '.repeat(14)}…"` }),
  'K-8': { ...stuckPr(148, [gateRed(protectedLine), ...passed], { why: fbWhy1711 }), fix_tries: spentTries,
    fix: { ...fbTry1711(148), decision: 'COMMENTED', threads: [{ id: null, body: true, whole: true, text: `agent-pullbot's review body: ${noSha1711}` }] } },
  'K-9': stuckPr(149, [gateRed(protectedLine), ...passed], { why: `review feedback still open after 2 fix tries: agent-pullbot's review body — "${PULLBOT_APPROVAL}"` }),
} });
const k1711 = Object.fromEntries(N.collect({ word: 'ds1711' }).items.map((i) => [i.t.key, i]));
t('DS-1711 AC1 AC2 a clean approval is not listed as feedback: the item asks the protected-path approval', k1711['K-1']?.need, `PR #141 needs Chris Anthony's approval: it changes a database migration and the database schema. ${TAIL}`);
t('DS-1711 AC1 AC2 the same for PullBot\'s own approval body', k1711['K-9']?.need, `PR #149 needs Chris Anthony's approval: it changes a database migration and the database schema. ${TAIL}`);
t('DS-1711 AC1 the same where the last feedback try quoted the approval',k1711['K-2']?.need, `PR #142 needs Chris Anthony's approval: it changes a database migration and the database schema. ${TAIL}`);
t('DS-1711 AC2 it offers waiting, then handing it to the code reviewer for that approval, and no fix, reply or accept', `${names(k1711['K-1'])} | ${k1711['K-1']?.actions.find(([a]) => a.startsWith('hand'))?.[2]}`,
  'waiting*,hand mousedown,done,resume,not-now | @mousedown is the code reviewer: hand posts a PR comment asking @mousedown for that approval and requests their review on GitHub, and the PR stays here until their approval clears it');
t('DS-1711 AC1 with no approval asked, the clean approval is still no feedback, and nothing is offered to fix', `${k1711['K-3']?.need} | ${names(k1711['K-3'])}`,
  `PR #143's review approved its latest commit with nothing left to fix, yet a check still holds it. Re-run a check that ran before that approval; desk then merges it once its checks are green. | done*,resume,not-now`);
t('DS-1711 a body counting a finding is feedback, as before', k1711['K-4']?.need.startsWith('PR #144 still has review feedback open'), true);
t('DS-1711 a refusal naming approval, changes requested, a cut quote or a try that read no approval is feedback', ['K-5', 'K-6', 'K-7', 'K-8'].map((k) => /^PR #14\d still has review feedback open/.test(k1711[k]?.need ?? '')).join(), 'true,true,true,true');
onGitHub(141, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h141', reviewRequests: [{ login: 'mousedown' }] });
ghCalls.length = 0;
const hand1711 = N.record({ word: 'ds1711', ticket: 'K-1', action: 'hand', reads: fbReads() });
t('DS-1711 AC3 hand comments asking the code reviewer for the approval and requests their review, read back', `${hand1711.ok} ${ghCalls.map((a) => a.slice(0, 2).join(' ')).join(', ')} ${ghCalls[1]?.at(-1)}`, 'true pr comment, pr edit mousedown');
t('DS-1711 AC3 the comment asks for the protected-path approval and quotes no review', ghCalls[0]?.at(-1),
  "@mousedown, PR #141 waits on your approval: it changes a database migration and the database schema. No code change clears it, only an approving review on GitHub at its latest commit. Please review and approve it.\n\nHanded to you through desk-needs-you: your review settles it.");
// A PR the pass sent to a protected-files try, as applyFix and queue.mjs requeue leave it (triaged, its
// stuck reason cleared), then running; and one back at done once its worker kept the file.
const pkgLine = 'Approval required — 1 protected file(s): `apps/portal/apps/web/package.json`.';
const protectedFix = (pr, more = {}) => ({ try: 1, of: 2, pr, head: `h${pr}`, kind: 'protected', ready: true, paths: ['apps/portal/apps/web/package.json'], what: 'protected files', at: minsAgo(1), ...more });
const onTry = (state) => ({ ...gateStuck(134, pkgLine), state, stuck: null, fix: protectedFix(134) });
put('psi500', { port: 4660, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'Chris Anthony (@mousedown)' },
  tickets: { 'X-1': onTry('triaged'), 'X-2': onTry('running'), 'X-3': { ...gateStuck(135, pkgLine), fix: protectedFix(135, { finished: true }) } } });
const psi500 = Object.fromEntries(N.collect({ word: 'psi500' }).items.map((i) => [i.t.key, i]));
t('DS-500 AC1 a PR on its protected-files try is no item while it waits to spawn or runs', 'X-1' in psi500 || 'X-2' in psi500, false);
t('DS-500 AC3 once its worker kept the file, the approval is the person\'s', psi500['X-3']?.need, `PR #135 needs Chris Anthony's approval: it changes \`apps/portal/apps/web/package.json\`. ${TAIL}`);

// ---- DS-410: a ready PR into a feature base held on a required check its workflow never runs there.
const why410 = 'never runs on PRs into feat/E-1 (workflow trigger: .github/workflows/ci.yml runs on pull requests into main, production)';
const ready410 = (pr, untriggered) => ({ state: 'done', lane: 'A', result: { pr },
  pr_status: { pr, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: `h${pr}`, base: 'feat/E-1', checks: passed, at: minsAgo(1), ...(untriggered ? { untriggered } : {}) } });
put('tau410', { port: 4610, beat: 1, supervised: true, merge: 'yes', required: [LINT], tickets: { 'U-1': ready410(111, { [LINT]: why410 }), 'U-2': ready410(112, null) } });
const u410 = Object.fromEntries(N.collect({ word: 'tau410' }).items.map((i) => [i.t.key, i]));
t('DS-410 AC1 a ready PR whose required check never runs on its base names the trigger, not a re-run',
  `${u410['U-1']?.need} | ${/re-run (it|them)\b/i.test(u410['U-1']?.need ?? '')}`,
  `PR #111 is not green: required check "${LINT}" ${why410}. Re-running cannot help, as no run exists: add feat/E-1 (or a pattern such as feat/**) to the pull_request branches of the workflow that runs "${LINT}", a change to the repo; its next push then runs the check, and desk then merges it once its checks are green. | false`);
t('DS-410 negative control: with no untriggered record it still says the check has not reported',
  u410['U-2']?.need, `PR #112 is not green: required check "${LINT}" has not reported. Fix that check, or §4 Required checks if it should not be required; desk then merges it once its checks are green.`);
// DS-1318 AC1: a ready PR whose only missing required check is the review gate, which the pass sent to a
// review try (applyFix and queue.mjs requeue leave it triaged, then running), is no item for the person.
const GATE1318 = '🔐 Review gate';
const ready1318 = (pr, more = {}) => ({ ...ready410(pr, null), pr_status: { ...ready410(pr, null).pr_status, base: 'main' }, ...more });
const review1318 = (pr) => ({ try: 1, of: 2, pr, head: `h${pr}`, kind: 'rereview', ready: true, what: `review its head: its required "${GATE1318}" check has not reported at its head, and no desk-review verdict is there`, at: minsAgo(1) });
put('tau1318', { port: 4720, beat: 1, supervised: true, merge: 'yes', required: [GATE1318],
  tickets: { 'U-1': ready1318(116), 'U-2': ready1318(117, { state: 'triaged', fix: review1318(117) }), 'U-3': ready1318(118, { state: 'running', fix: review1318(118) }) } });
const u1318 = Object.fromEntries(N.collect({ word: 'tau1318' }).items.map((i) => [i.t.key, i]));
t('DS-1318 AC1 negative control: before the pass reads it, the missing gate is an item', u1318['U-1']?.need?.startsWith(`PR #116 is not green: required check "${GATE1318}" has not reported.`), true);
t('DS-1318 AC1 once the pass sent it to a review worker, no person item while it waits to spawn or runs', 'U-2' in u1318 || 'U-3' in u1318, false);
// DS-701: a check no workflow triggers on a base is settled per base, so PRs into two bases are two causes.
const onBase701 = (pr, base) => ((x) => ({ ...x, pr_status: { ...x.pr_status, base } }))(ready410(pr, { [LINT]: why410 }));
put('tau701', { port: 4710, beat: 1, supervised: true, merge: 'yes', required: [LINT], tickets: { 'U-1': onBase701(113, 'feat/E-1'), 'U-2': onBase701(114, 'feat/E-1'), 'U-3': onBase701(115, 'feat/E-2') } });
const c701 = Object.fromEntries(N.listItems({ word: 'tau701', reads: null }).items.map((i) => [i.key, i.cause]));
t('DS-701 PRs whose check never runs on the same base share a cause; another base is another cause',
  `${c701['U-1'] != null} ${c701['U-1'] === c701['U-2']} ${c701['U-3'] != null && c701['U-3'] !== c701['U-1']}`, 'true true true');
const sr = loadRepos().find((x) => x.slug === 'acme__sigma');
t('DS-375 AC1 the ticket page reads it the same way', /For you +still red after 1 fix try: Lint, Type Check & Build \(failed step: Run eslint\)$/m.test(ticketScreen(sr, 'S-1')), true);

// ---- desk-q's Queue lists under Needs you only what needsCount counts: a row put off with not-now is
// under Put off, grey, until its inputs change.
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
put('rho', { port: 4700, beat: 1, supervised: true, tickets: { 'R-1': parked('A', 30, 'Which copy?'), 'R-2': parked('A', 20, 'Which colour?') } });
N.record({ word: 'rho', ticket: 'R-2', action: 'not-now' });
const rhoScreen = () => strip(repoScreen(loadRepos().find((x) => x.slug === 'acme__rho')));
t('a put-off row is not under Needs you, which counts what needsCount does', `${/Needs you · 1\b/.test(rhoScreen())} ${/Put off · 1\b/.test(rhoScreen())}`, 'true true');
t('a put-off row reads put off, the one asked about needs you',
  `${/R-1 +◆ needs you +Which copy\?/.test(rhoScreen())} ${/R-2 +◇ put off +Which colour\?/.test(rhoScreen())}`, 'true true');
t('Put off comes after Needs you, and the key says what it means',
  `${rhoScreen().indexOf('Needs you · 1') < rhoScreen().indexOf('Put off · 1')} ${rhoScreen().includes('◇ put off: you put it off with not-now; back in Needs you once it changes')}`, 'true true');
put('rho', { port: 4700, beat: 1, supervised: true, tickets: { 'R-1': parked('A', 30, 'Which copy?'), 'R-2': parked('A', 20, 'Which colour, red or blue?') } });
t('once its inputs change it is back under Needs you, and Put off is gone', `${/Needs you · 2\b/.test(rhoScreen())} ${rhoScreen().includes('Put off')}`, 'true false');

// ---- A PR closed unmerged: drop is recommended (desk-q says "requeue or drop it"), requeue offered.
const closedPr = (pr) => ({ state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'CLOSED', url: null, isDraft: false, head: `h${pr}`, checks: [], at: minsAgo(1) } });
put('tau', { port: 4800, beat: 1, supervised: true, tickets: { 'T-1': closedPr(111), 'T-2': closedPr(112) } });
const tau = Object.fromEntries(N.collect({ word: 'tau' }).items.map((i) => [i.t.key, i]));
t('a closed PR recommends drop, then requeue and not-now', `${tau['T-1']?.kind} ${tau['T-1']?.need} | ${tau['T-1']?.actions.map(([a]) => a).join()} ${tau['T-1']?.actions[0][1] != null}`,
  'pr PR #111 was closed without merging, so nothing will merge it. Drop the ticket, or requeue it; a requeued ticket gets a worker that opens a new PR. | drop,requeue,not-now true');
const dr = N.record({ word: 'tau', ticket: 'T-1', action: 'drop' });
t('drop takes the ticket out of its batch, through queue.mjs, and it is no longer listed',
  `${dr.ok} ${'T-1' in queueOf('tau').tickets} ${'T-2' in queueOf('tau').tickets} ${N.collect({ word: 'tau' }).items.map((i) => i.t.key).join()}`, 'true false true T-2');
t('an open PR offers no drop', N.record({ word: 'eta', ticket: 'E-2', action: 'drop' }).ok, false);

// ---- A parked or session ticket can be dropped: it leaves its batch and its clean worktree is removed,
// refused naming the worktree and what it holds while that has work origin lacks. Recommended first
// where the park says the ticket has no worker work, or that merged PRs already delivered it.
const { coveredPark } = await import('../desk/bin/covered.mjs');
const benStep = 'This is a Ben-step, so there is no worker work: will you take it off the autopilot queue and free its clean worktree?';
const dpRoot = join(T, 'repos', 'dropper'), dpWt = (k) => join(T, 'dropper-worktrees', k);
put('dropper', { port: 5010, beat: 1, supervised: true, tickets: {
  'P-1': { ...parked('A', 40, benStep), worktree: dpWt('P-1'), branch: 'fix/P-1' },
  'P-2': { ...parked('A', 30, 'Which copy?'), worktree: dpWt('P-2'), branch: 'fix/P-2' },
  'P-3': parked('C', 20, 'lane C: build it in an interactive desk-ticket session; no worker work is left'),
  'P-4': parked('C', 10, 'lane C: the plan needs agreeing'),
  'P-5': parked('A', 5, coveredPark({ ticket: 'P-5', existing_coverage: [{ path: 'src/a.spec.ts', target: 'criteria', covered: 1, total: 2 }],
    delivered: { by: [{ ticket: 'P-0', pr: 7, files: ['src/a.ts'] }], untested: ['AC2', 'AC3'] } }, join(T, 'no-asks'))),
} });
const dpGit = (...a) => spawnSync('git', ['-C', dpRoot, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
dpGit('commit', '-q', '--allow-empty', '-m', 'base'); dpGit('update-ref', 'refs/remotes/origin/main', 'HEAD');
dpGit('worktree', 'add', '-q', '-b', 'fix/P-1', dpWt('P-1')); dpGit('worktree', 'add', '-q', '-b', 'fix/P-2', dpWt('P-2'));
spawnSync('git', ['-C', dpWt('P-2'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'half a fix']);
writeFileSync(join(dpWt('P-2'), 'notes.txt'), 'x');
const dp = Object.fromEntries(N.collect({ word: 'dropper' }).items.map((i) => [i.t.key, i]));
const dpActs = (k) => dp[k]?.actions.map(([a, why]) => `${a}${why ? '*' : ''}`).join();
t('DS-556 AC3 a park saying it has no worker work recommends drop first, and resume stays on offer', `${dp['P-1']?.kind} ${dpActs('P-1')}`, 'parked drop*,resume,not-now');
t('DS-556 AC3 the resume it displaced keeps its reason as a note', dp['P-1']?.actions[1][2], 'a worker finishes it once it has your answer');
t('DS-556 any other park offers drop before not-now, unrecommended', dpActs('P-2'), 'resume*,drop,not-now');
t('DS-556 AC3 a session park saying it has no worker work recommends drop first', `${dp['P-3']?.kind} ${dpActs('P-3')}`, 'session drop*,open,done,not-now');
t('DS-556 any other session park offers drop too', dpActs('P-4'), 'open*,done,drop,not-now');
t('DS-2116 AC1 AC2 a park saying merged PRs delivered the ticket recommends drop first, and names the untested criteria',
  `${dpActs('P-5')} ${dp['P-5']?.actions[0][1].split(',')[0]} | ${dp['P-5']?.need.split('. Build it anyway')[0]}`,
  'drop*,resume,not-now merged PRs already delivered it | already delivered by P-0 #7: src/a.ts. Test gap: no test covers `AC2`; `AC3`. Desk recommends drop, and only you choose it');
const drop1 = N.record({ word: 'dropper', ticket: 'P-1', action: 'drop' });
t('DS-556 AC1 drop takes it out of its batch and removes its clean worktree and branch',
  `${drop1.ok} ${'P-1' in queueOf('dropper').tickets} ${existsSync(dpWt('P-1'))} ${dpGit('branch', '--list', 'fix/P-1').stdout.trim()}|`, 'true false false |');
t('DS-556 AC1 its line says the worktree went and Jira was left as it is', /worktree .*P-1, holding nothing origin lacks, was removed .*Jira is left as it is/.test(drop1.line), true);
const drop2 = N.record({ word: 'dropper', ticket: 'P-2', action: 'drop' });
t('DS-556 AC2 a worktree with unpushed commits and untracked files refuses the drop',
  `${drop2.ok} ${'P-2' in queueOf('dropper').tickets} ${existsSync(join(dpWt('P-2'), 'notes.txt'))}`, 'false true true');
t('DS-556 AC2 the refusal names the worktree and what is in it',
  drop2.line.includes(dpWt('P-2')) && /notes\.txt/.test(drop2.line) && /1 commit\(s\) not pushed: [0-9a-f]+ half a fix/.test(drop2.line), true);

// ---- A ticket the pass would not spawn because its worktree is in use (worktree_busy) needs you, in
// desk-q and here alike, until a pass finds it clean and drops the record.
const busyWhy = 'its worktree /w/U-1 has uncommitted changes (a.txt)';
const aheadWhy = 'its branch fix/U-3 is 2 commit(s) ahead of origin/fix/U-3, not pushed';
put('upsilon', { port: 4900, beat: 1, supervised: true, tickets: {
  'U-1': { state: 'triaged', lane: 'A', worktree_busy: { why: busyWhy, at: minsAgo(30) }, fix: { try: 1, of: 2, pr: 121, kind: 'rereview', what: 'review its head' } },
  'U-2': { state: 'running', lane: 'A', worktree_busy: { why: busyWhy, at: minsAgo(30) } },
  'U-3': { state: 'triaged', lane: 'A', worktree_busy: { why: aheadWhy, at: minsAgo(20) } },
} });
const ur = () => loadRepos().find((x) => x.slug === 'acme__upsilon');
const ups = N.collect({ word: 'upsilon' }).items;
t('uncommitted changes and unpushed commits are each an item naming the cause, offering done and not-now', ups.map((i) => `${i.t.key} ${i.kind} ${i.need} ${i.actions.map(([a]) => a).join()}`).join(' | '),
  `U-1 worktree worktree in use: ${busyWhy} · commit, push or discard it done,not-now | U-3 worktree worktree in use: ${aheadWhy} · commit, push or discard it done,not-now`);
t('desk-q groups both under Needs you with their reason, not Ready, and counts them', `${/Needs you · 2\b/.test(strip(repoScreen(ur())))} ${/U-1 +◆ needs you +worktree in use: its worktree/.test(strip(repoScreen(ur())))} ${/U-3 +◆ needs you +worktree in use: its branch/.test(strip(repoScreen(ur())))} ${strip(repoScreen(ur())).includes('Ready')} ${N.needsCount(ur()).shown}`,
  'true true true false 2');
t('its ticket page says what to do', /Needs you\. No worker starts on it: its worktree \/w\/U-1 has uncommitted changes/.test(ticketScreen(ur(), 'U-1')), true);
t('done records nothing', N.record({ word: 'upsilon', ticket: 'U-1', action: 'done' }).ok, true);
const uq = queueOf('upsilon'); delete uq.tickets['U-1'].worktree_busy; delete uq.tickets['U-3'].worktree_busy;
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__upsilon', 'queue.json'), JSON.stringify(uq));
t('once the pass drops the record it is ready again, and needs nobody', `${shownState(ur().q, ur().q.tickets['U-1'])} ${N.collect({ word: 'upsilon' }).items.length}`, 'ready 0');

// ---- A ticket with a park and unpushed commits is one item, carrying the park's reason: still parked,
// or requeued off the park and held by its worktree before any worker started.
const refused = 'git push was refused: remote rejected (Internal Server Error) after three tries';
const heldWhy = 'its branch fix/Y-1 is 1 commit(s) ahead of origin/fix/Y-1, not pushed';
const unpushed = 'its worktree /w/Y-2 has 1 commit(s) not on origin';
put('ypsilon', { port: 4950, beat: 1, supervised: true, tickets: {
  'Y-1': { state: 'triaged', lane: 'A', session_id: null, worktree_busy: { why: heldWhy, at: minsAgo(10) }, prev_park: { question: refused, since: minsAgo(40), round: 1 }, fix: { try: 1, of: 2, pr: 141, kind: 'review', what: 'a finding' } },
  'Y-2': { state: 'parked', lane: 'A', park: { question: refused, since: minsAgo(40), unpushed } },
  'Y-3': { state: 'triaged', lane: 'A', session_id: 'sess-y3', worktree_busy: { why: heldWhy, at: minsAgo(10) }, prev_park: { question: refused, since: minsAgo(40), round: 1 } },
  'Y-4': { state: 'parked', lane: 'A', park: { question: 'which plan?', since: minsAgo(40) } },
  'Y-5': { state: 'parked', lane: 'A', park: { question: 'post the comment below on ABC-9?', since: minsAgo(40), approve: { kind: 'jira-comment', target: 'ABC-9', body: 'Line one.\n"Quoted" line two.' } } },
} });
const yr = () => loadRepos().find((x) => x.slug === 'acme__ypsilon');
const yItems = () => Object.fromEntries(N.collect({ word: 'ypsilon' }).items.map((i) => [i.t.key, i]));
const yList = N.listText(N.collect({ word: 'ypsilon' })).split('\n');
const yLine = (k) => yList.find((l) => l.startsWith(`ypsilon ${k} `)) ?? '';
t('DS-497 AC1 a ticket requeued off its park and held by its worktree is one item with the park\'s reason, the worktree state as its note, and resume',
  `${yList.filter((l) => l.startsWith('ypsilon Y-1 ')).length} ${yItems()['Y-1'].need} | ${yItems()['Y-1'].note} | ${yItems()['Y-1'].actions.map(([a]) => a).join()}`,
  `1 ${refused} | Worktree in use: ${heldWhy} · commit, push or discard it. | resume,not-now`);
t('DS-497 AC1 a parked ticket with unpushed commits keeps its park\'s item, with them as its note',
  `${yList.filter((l) => l.startsWith('ypsilon Y-2 ')).length} ${yItems()['Y-2'].kind} ${yLine('Y-2').includes(`${refused} Its worktree /w/Y-2 has 1 commit(s) not on origin.`)} ${yItems()['Y-2'].actions[0][0]}`, '1 parked true resume');
t('a park with nothing unpushed has no note', yItems()['Y-4'].note, undefined);
// DS-1120 AC2: the person answered the same ticket, cause and subject on other evidence, so the pass did
// not apply it, and the item shows that earlier answer and why.
{
  const { recordAnswer } = await import('../desk/bin/recorded-answers.mjs');
  recordAnswer(join(env.HOME, '.desk-autopilot', 'acme__ypsilon'), { ticket: 'Y-4', park: { question: 'which plan?', inputs: { plan: 'v1' } }, text: 'the annual plan', by: 'person', at: '2026-12-01T09:00:00.000Z' });
  t('DS-1120 AC2 a park whose evidence changed since the person answered it shows their earlier answer, not applied', yItems()['Y-4'].note,
    'You answered this on 2026-12-01: "the annual plan". Not applied: its evidence has changed since.');
}

// ---- DS-864: a park waiting on a commit its branch has moved past is the person's, saying why.
if (PART === 1) {
  const stale = 'the branch origin/fix/S-1 has moved to 41736d45a, which 68c709f5a does not build on, so 68c709f5a can no longer land there: the push it waits on is stale';
  put('ds864', { port: 4951, beat: 1, supervised: true, tickets: {
    'S-1': { state: 'parked', lane: 'A', branch: 'fix/S-1', park: { question: 'push 68c709f5a onto fix/S-1', since: minsAgo(40), clears_when: { kind: 'none' }, stale } },
    'S-2': { state: 'parked', lane: 'A', branch: 'fix/S-2', park: { question: 'push 1234abcd onto fix/S-2', since: minsAgo(40), clears_when: { kind: 'commit-on', sha: '1234abcd', branch: 'fix/S-2' } } },
  } });
  const items = N.collect({ word: 'ds864' }).items;
  const line = N.listText(N.collect({ word: 'ds864' })).split('\n').find((l) => l.startsWith('ds864 S-1 ')) ?? '';
  t('DS-864 AC1 the stale park is listed in needs-you, its line naming the new head and that the commit can no longer land, and one still waiting on its commit is not',
    `${items.map((i) => i.t.key).join()} ${line.includes('The branch origin/fix/S-1 has moved to 41736d45a, which 68c709f5a does not build on, so 68c709f5a can no longer land there')}`, 'S-1 true');
  // Restated with a new condition, a park needs-you still lists (lane C needs a session) drops the old why.
  put('ds864b', { port: 4952, beat: 1, supervised: true, tickets: {
    'S-3': { state: 'parked', lane: 'C', branch: 'fix/S-3', park: { question: 'push 68c709f5a onto fix/S-3', since: minsAgo(40), clears_when: { kind: 'pr-merged', pr: 41 }, stale } },
  } });
  const restated = N.collect({ word: 'ds864b' }).items;
  t('DS-864 a stale park given a new condition no longer carries the old why',
    `${restated.map((i) => i.t.key).join()} ${String(restated[0]?.note ?? '').includes('moved to')}`, 'S-3 false');
}
t('#775 a park awaiting approval of a write carries its exact text, whole, under its line',
  yList.slice(yList.indexOf(yLine('Y-5')) + 2, yList.indexOf(yLine('Y-5')) + 4).join('\n'), 'Line one.\n"Quoted" line two.');
t('#775 and its one line, which the session asks from, points to that text',
  yLine('Y-5').includes('post the comment below on ABC-9? Its exact text awaiting approval follows this line: show it verbatim before you ask.'), true);
t('DS-497 AC2 a park older than the last worker to start says nothing of the worktree hold', `${yItems()['Y-3'].need} ${yItems()['Y-3'].actions.map(([a]) => a).join()}`,
  `worktree in use: ${heldWhy} · commit, push or discard it done,not-now`);
t('DS-497 AC1 desk-q leads the row and the ticket page with the reason', `${/Y-1 +◆ needs you +git push was refused/.test(strip(repoScreen(yr())))} ${strip(ticketScreen(yr(), 'Y-1')).includes('Its last worker parked: git push was refused')}`, 'true true');
const yResume = N.record({ word: 'ypsilon', ticket: 'Y-1', action: 'resume', text: 'pushed it by hand' });
const y1 = queueOf('ypsilon').tickets['Y-1'];
t('a resume on it records the note, and leaves it queued with its reason, not requeued again', `${yResume.ok} ${y1.state} ${y1.prev_park.question === refused}`, 'true triaged true');
t('not-now puts it off, and it leaves the list', `${N.record({ word: 'ypsilon', ticket: 'Y-1', action: 'not-now' }).ok} ${'Y-1' in yItems()}`, 'true false');
const yBusy = queueOf('ypsilon'); yBusy.tickets['Y-1'].worktree_busy.why = 'its worktree /w/Y-1 has uncommitted changes (a.txt)';
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__ypsilon', 'queue.json'), JSON.stringify(yBusy));
t('a put-off item comes back once its worktree is held for a new reason', 'Y-1' in yItems(), true);

// ---- A ready ticket held back by a collision with a running one says so, fix try or not.
put('phi', { port: 5000, beat: 1, supervised: true, tickets: {
  'F-1': { state: 'running', lane: 'A', stage: '4/9', collides_with: 'F-2|F-3' },
  'F-2': { state: 'triaged', lane: 'A', collides_with: 'F-1', fix: { try: 1, of: 2, pr: 131, kind: 'checks', what: 'red: Lint', checks: [{ name: 'Lint' }], not_mine: [] } },
  'F-3': { state: 'triaged', lane: 'A', collides_with: 'F-1' },
  'F-4': { state: 'triaged', lane: 'A', fix: { try: 1, of: 2, pr: 132, kind: 'checks', what: 'red: Lint', checks: [{ name: 'Lint' }], not_mine: [] } },
  // DS-1033: F-5's admission snapshot names F-1, but the pass did not hold it; F-6's names nothing, but
  // the pass held it on two files, one of them with another batch's ticket; F-7's pass line is from
  // before holds were recorded.
  'F-5': { state: 'triaged', lane: 'A', collides_with: 'F-1' },
  'F-6': { state: 'triaged', lane: 'A' },
  'F-7': { state: 'triaged', lane: 'A' },
  // F-8 was held on a file of two places behind F-1 and F-9, and F-9 has since finished.
  'F-8': { state: 'triaged', lane: 'A' },
  'F-9': { state: 'done', lane: 'A' },
  // F-11 is a handoff held on a file of two places behind F-1 and F-10, a ticket placed at the front
  // that has not started: the pass still holds it (budgetHolds `front`).
  'F-10': { state: 'triaged', lane: 'A', placed: true },
  'F-11': { state: 'triaged', lane: 'A', handoff: 'pending', handoff_stage: '4b' },
  // F-12 is the same, but its placed holder F-13 has since been moved below it, so the pass lets it start.
  'F-12': { state: 'triaged', lane: 'A', handoff: 'pending', handoff_stage: '4b' },
  'F-13': { state: 'triaged', lane: 'A', placed: true },
} });
// The last pass held F-2, F-3, F-6 and F-7 behind F-1 on a shared file's budget (pass.mjs budgetHolds).
const phiState = join(env.HOME, '.desk-autopilot', 'acme__phi');
mkdirSync(phiState, { recursive: true });
const phiHold = (key, holds) => ({ key, with: [...new Set(holds.flatMap((h) => h.with.map((w) => w.split(' in ')[0])))], files: holds.map((h) => h.file), holds });
writeFileSync(join(phiState, 'passes.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), collisions: [
  phiHold('F-2', [{ file: 'a.mjs', k: 1, with: ['F-1'] }]), phiHold('F-3', [{ file: 'a.mjs', k: 1, with: ['F-1'] }]),
  phiHold('F-6', [{ file: 'src/one.ts', k: 1, with: ['F-1'] }, { file: 'src/big.ts', k: 2, with: ['F-1', 'X-9 in batch X'] }]),
  { key: 'F-7', with: ['F-1'], files: ['a.mjs'] },
  phiHold('F-8', [{ file: 'src/two.ts', k: 2, with: ['F-1', 'F-9'] }]),
  phiHold('F-11', [{ file: 'src/three.ts', k: 2, with: ['F-1', 'F-10'] }]),
  phiHold('F-12', [{ file: 'src/four.ts', k: 2, with: ['F-1', 'F-13'] }]),
] })}\n`);
const phr = loadRepos().find((x) => x.slug === 'acme__phi');
// Free slots for every ready ticket here, so only a file hold keeps one back (a slot goes to those ahead first).
Object.assign(phr, { workers: 20, machine: { running: 1, cap: 20, others: [] } });
const phiText =(k) => rowText(phr, phr.rows.find((x) => x.t.key === k));
const phi = strip(repoScreen(phr));
const phiWait = 'waits for F-1 (collides on a.mjs, 1 of 1 place taken)';
t('a fix try held back by a collision waits for the running ticket, not the next free worker, in Ready',
  `${phiText('F-2')} ${/F-2 +○ ready +#131/.test(phi)}`, `#131 · 1 check failed · ${phiWait}, then a worker repairs it, try 1 of 2 true`);
t('a ticket held back by a collision names the holder, the file and its places', `${phiText('F-3')} ${/F-3 +○ ready +waits for F-1 \(collides/.test(phi)}`, `${phiWait} true`);
t('a fix try with nothing holding it back goes to a worker at the next pass', phiText('F-4'), '#132 · 1 check failed · a worker at the next pass repairs it, try 1 of 2');
t('its ticket page says the same', strip(ticketScreen(phr, 'F-2', { width: 200 })).replace(/\n▌ /g, ' ').includes(`${phiWait}, then a worker repairs it`), true);
t('DS-1033 AC2 a ready ticket whose collides_with names a running one, but which the pass did not hold, starts at the next pass',
  `${phiText('F-5')} ${/F-5 +○ ready +starts at the next pass/.test(phi)}`, 'starts at the next pass true');
t('DS-1033 AC1 a ready ticket the pass held names every file at its budget, its places and the holders, whatever its collides_with',
  phiText('F-6'), 'waits for F-1, X-9 in batch X (collides on src/one.ts, 1 of 1 place taken; src/big.ts, 2 of 2 places taken)');
t('DS-1033 a pass line from before holds were recorded still says the ticket shares files', phiText('F-7'), 'waits for F-1 (shared files)');
t('DS-1033 AC2 a ticket held on a file whose holder has since finished, freeing a place, starts at the next pass',
  `${phiText('F-8')} ${/F-8 +○ ready +starts at the next pass/.test(phi)}`, 'starts at the next pass true');
t('DS-1033 a handoff held on a file a running ticket and an unstarted front ticket fill still waits for both',
  phiText('F-11').includes('waits for F-1, F-10 (collides on src/three.ts, 2 of 2 places taken)'), true);
t('DS-1033 a handoff whose placed holder has since moved below it is not held by it',
  `${phiText('F-12').includes('collides')} ${phiText('F-12').includes('starts at the next pass')}`, 'false true');

// ---- DS-378: a PR item says in plain words what is wrong and what happens once the person acts, and
// done reads the PR on GitHub there and then.
const held378 = 'merge hold: touches billing — src/billing/**';
const psiPr = (pr, more = {}) => greenPr(pr, { merge_blocked: held378, ...more });
const sha = (pr) => `575fa8c5c${pr}aa`;
const withHead = (t) => ({ ...t, ...(t.stuck ? { stuck: { ...t.stuck, head: sha(t.result.pr) } } : {}), pr_status: { ...t.pr_status, head: sha(t.result.pr) } });
put('psi', { port: 5100, beat: 1, supervised: true, merge: 'yes', tickets: {
  'Q-1': withHead(psiPr(141)),
  'Q-2': withHead(psiPr(142)),
  'Q-3': withHead(psiPr(143)),
  'Q-4': withHead(stuckPr(144, passed, { why: `no review verdict readable at its head after 2 review tries at it: the verdict is at ${sha(1)}, not ${sha(144)}; the last try said: pr=144 jira=In Review review=NOT POSTED at ${sha(144)}` })),
  'Q-5': withHead(draftPr(145, passed, { call: 'findings', why: `its review verdict at ${sha(145)} is not clean (p1=2)`, action: 'settle the findings on #145' })),
  'Q-6': withHead({ ...stuckPr(146, passed, { why: 'still in conflict after 2 fix tries; the last try parked: which side wins?' }), fix_tries: [{ try: 1, head: 'b1', kind: 'conflict' }, { try: 2, head: 'b2', kind: 'conflict' }] }),
  'Q-7': withHead(stuckPr(147, passed, { why: 'review not clean after 3 fix tries (1 conflict, 1 rereview, 1 review): 1 P0 — P0: desk/bin/evidence.mjs:40 a code span splits the cell' })),
  'Q-8': withHead(draftPr(148, passed, { call: 'person', why: `its review verdict at ${sha(148)} is not clean (p0=0 p1=0 p2=1 deferred=1 gaps=0)`, action: 'settle the findings or gaps on #148' })),
  'Q-9': withHead(stuckPr(149, passed, { why: 'review not clean after 2 fix tries (2 review): 1 P2 — P2: src/pager.ts:1 no consumer outside its own story' })),
} });
const psi = () => Object.fromEntries(N.collect({ word: 'psi' }).items.map((i) => [i.t.key, i]));
const p0 = psi();
t('DS-378 every PR item is listed', Object.keys(p0).sort().join(), 'Q-1,Q-2,Q-3,Q-4,Q-5,Q-6,Q-7,Q-8,Q-9');
t('DS-384 AC3 a review stuck after its tries names how many repairs of which kind desk made', p0['Q-7']?.need,
  'PR #147\'s code review still has findings after desk\'s 3 repairs (1 conflict fix, 1 re-review, 1 review fix): P0 desk/bin/evidence.mjs:40 a code span splits the cell. Send it back to a worker for one more try, or fix them on its branch and post a fresh review; desk then merges it once its checks are green. It holds no tickets behind Q-7.');
t('DS-436 AC3 a P2 no fix try ran on does not say repairs failed', p0['Q-8']?.need,
  'PR #148 is a draft, and its code review found 1 P2 finding, but the review could not be fetched from GitHub to see where it lists it, so desk sends no worker to it: read it on the PR. Fix it on its branch and post a fresh review; the next pass then takes it out of draft.');
t('DS-436 AC4 a P2 left after the review fix tries names the finding and the tries made', p0['Q-9']?.need,
  'PR #149\'s code review still has findings after desk\'s 2 repairs (2 review fixes): P2 src/pager.ts:1 no consumer outside its own story. Send it back to a worker for one more try, or fix them on its branch and post a fresh review; desk then merges it once its checks are green. It holds no tickets behind Q-9.');
t('DS-436 AC4 and it can go back to a worker for one more try', p0['Q-9']?.actions[0][0], 'fix');
// A ticket's PR out of review tries names the tickets it holds, as the epic PR's item does, or that it holds none.
{
  const heldBy = (by) => ({ state: 'parked', lane: 'A', held_by: by, added_at: minsAgo(30), park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge` } });
  put('psi2', { port: 5101, beat: 1, supervised: true, merge: 'yes', tickets: {
    'S-1': withHead(stuckPr(151, passed, { why: 'review not clean after 2 fix tries (2 review): 1 P2 — P2: src/pager.ts:1 no consumer outside its own story' })),
    'S-2': heldBy('S-1'), 'S-3': heldBy('S-2'),
    'S-4': withHead(stuckPr(154, passed, { why: `no review verdict readable at its head after 2 review tries at it: the verdict is at ${sha(1)}, not ${sha(154)}` })),
  } });
  const s = Object.fromEntries(N.collect({ word: 'psi2' }).items.map((i) => [i.t.key, i]));
  t('DS-1796 AC1 a ticket PR out of review tries names the keys of the tickets it holds, once', [s['S-1']?.need.endsWith('It holds 2 tickets behind S-1: S-2 and S-3.'), /wait behind this/.test(s['S-1']?.need ?? ''), s['S-1']?.behind].join(), 'true,false,2');
  t('DS-1796 AC4 one that holds none says so', s['S-4']?.need.endsWith('the next pass then takes it on. It holds no tickets behind S-4.'), true);
  // Tickets held in the repo's named batch count too, one held behind another batch's held ticket included.
  const bq = join(env.DESK_HOME, 'repos', 'acme__psi2', 'batches', 'S-9', 'queue.json');
  const bs = join(env.HOME, '.desk-autopilot', 'acme__psi2', 'batches', 'S-9');
  mkdirSync(dirname(bq), { recursive: true });
  mkdirSync(join(bs, 'orchestrators'), { recursive: true });
  writeFileSync(bq, JSON.stringify({ version: 1, batch: 's9-batch', concurrency: 1, supervised: true,
    tickets: { 'S-91': { key: 'S-91', ...heldBy('S-4') }, 'S-92': { key: 'S-92', ...heldBy('S-3') } } }));
  writeFileSync(join(bs, 'orchestrators', 'q.json'), JSON.stringify({ queue: bq, batch: 's9-batch', pid: 1, at: minsAgo(1) }));
  const s2 = Object.fromEntries(N.collect({ word: 'psi2' }).items.map((i) => [i.t.key, i]));
  t('DS-1796 AC1 a ticket PR whose only waiting ticket is in another batch names it, and ranks by it',
    `${s2['S-4']?.need.endsWith('It holds 1 ticket behind S-4: S-91.')} ${/wait(s)? behind this/.test(s2['S-4']?.need ?? '')} ${s2['S-4']?.behind}`, 'true false 1');
  t('DS-1796 AC1 a chain that runs into another batch is followed', `${s2['S-1']?.need.endsWith('It holds 3 tickets behind S-1: S-2, S-3 and S-92.')} ${s2['S-1']?.behind}`, 'true 3');
  // desk-q's screen reads the listing back from desk-ui (modelRepos): the same tickets, in each batch's own view too.
  const { modelRepos, modelWire } = await import('../desk/bin/desk-q-model.mjs');
  const wired = modelRepos(JSON.parse(JSON.stringify(modelWire(loadRepos(), Date.now())))).filter((r) => r.slug === 'acme__psi2');
  t('DS-1796 AC1 a listing read back from desk-ui names them too', N.collect({ repos: wired, reads: null }).items.find((i) => i.t.key === 'S-4')?.need.endsWith('It holds 1 ticket behind S-4: S-91.'), true);
}
t('DS-406 AC3 a review stuck on findings in the code recommends a fix worker, never that only the person can do it',
  `${p0['Q-7']?.actions.map(([a]) => a).join()} ${/worker/.test(p0['Q-7']?.actions[0][1] ?? '')} ${p0['Q-7']?.actions.some(([, why]) => /only a person/.test(why ?? ''))}`, 'fix,done,resume,not-now true false');
t('DS-406 AC4 a step outside the code is still worded as only the person\'s', p0['Q-6']?.actions[0][1], 'only a person can do this step; say done once it is done, and the PR is checked on GitHub there and then: unchanged, it stays on your list, noting what GitHub showed');
t('DS-406 AC4 so is a review stuck reason that quotes no finding', (() => { const q = queueOf('psi'); const was = q.tickets['Q-7'].stuck.why; q.tickets['Q-7'].stuck.why = 'review not clean after 2 fix tries (2 review): 1 P0';
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); const a = psi()['Q-7']?.actions.map(([v]) => v).join(); q.tickets['Q-7'].stuck.why = was;
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); return a; })(), 'done,resume,not-now');
t('DS-375 AC4 the outside-GitHub step is unchanged by DS-406', sg['S-2']?.actions.map(([a]) => a).join(), 'done,resume,not-now');
const q7 = N.record({ word: 'psi', ticket: 'Q-7', action: 'fix' });
const q7t = queueOf('psi').tickets['Q-7'];
t('DS-406 AC3 fix sends it to a worker on the PR with its finding quoted, outside desk\'s tries',
  `${q7.ok} ${q7t.state} ${q7t.fix?.kind} ${q7t.fix?.person} ${q7t.fix?.pr} ${q7t.fix?.head === sha(147)} ${JSON.stringify(q7t.fix?.findings)}`,
  'true triaged review true 147 true [{"sev":"P0","text":"desk/bin/evidence.mjs:40 a code span splits the cell"}]');
t('DS-406 AC3 its line says what follows', q7.line, 'psi Q-7: sent back to a worker on PR #147 for one more try at its findings; the review of its new head says whether they are gone.');
t('DS-378 AC4 a merge hold says what holds it and what happens once it is merged', p0['Q-1']?.need,
  'PR #141 is under a merge hold, so desk never merges it itself: "touches billing" (src/billing/**). Its checks are green. Do what it asks first, then merge it on GitHub; the ticket is then done.');
t('DS-378 AC4 a PR with no readable review says what to do and what follows', p0['Q-4']?.need,
  'PR #144 has no code review desk can read for its latest commit: desk\'s review ran on it twice and posted none it can read, and the last one said "pr=144 jira=In Review review=NOT POSTED". Post one (run /desk-review on it); the next pass then takes it on. It holds no tickets behind Q-4.');
t('DS-558 AC3 a last review try that said "conflict" is still named as a review that did not post', (() => { const q = queueOf('psi'); const was = q.tickets['Q-4'].stuck.why; q.tickets['Q-4'].stuck.why = 'no review verdict readable at its head after 2 review tries at it: x; the last try said: pr=144 review=NOT POSTED, desk-review saw a conflict with main';
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); const need = psi()['Q-4']?.need; q.tickets['Q-4'].stuck.why = was;
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); return /^PR #144 has no code review desk can read for its latest commit: desk's review ran on it twice/.test(need ?? ''); })(), true);
t('DS-583 AC7 a gate listed as approval stuck on its verdict step names that step, not a person\'s approval', (() => { const q = queueOf('psi'); const was = q.tickets['Q-4'].stuck.why;
  q.tickets['Q-4'].stuck.why = 'no review verdict readable at its head after 2 review tries at it: its "🔐 Review gate" check says: No PullBot review at f93b2f8a0 yet';
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); const need = psi()['Q-4']?.need; q.tickets['Q-4'].stuck.why = was;
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(q)); return need; })(),
  'PR #144 has no code review desk can read for its latest commit: desk\'s review ran on it twice and posted none it can read. Its "🔐 Review gate" check failed its verdict step: "No PullBot review at f93b2f8a0 yet". Post one (run /desk-review on it); the next pass then takes it on. It holds no tickets behind Q-4.');
t('DS-378 AC4 a draft with findings counts them in words (DS-1233 AC3: its review unread, it is not said to lack a file:line)', p0['Q-5']?.need,
  'PR #145 is a draft, and its code review found 2 P1 findings, but the review could not be fetched from GitHub to see where it lists them, so desk sends no worker to them: read them on the PR. Fix them on its branch and post a fresh review; the next pass then takes it out of draft.');
t('DS-378 AC4 a conflict names the base', p0['Q-6']?.need,
  'PR #146 is in conflict with main, and desk\'s own repairs did not fix it. Resolve the conflict on its branch; desk then merges it once its checks are green.');
// ---- DS-435: a conflict says repairs failed only once a conflict try ran, and then what it said.
const gate435 = [{ try: 1, head: 'h1', kind: 'checks', what: 'red: 🔐 Review gate' }, { try: 2, head: 'h1', kind: 'checks', what: 'red: 🔐 Review gate' }];
const tried435 = [{ try: 1, head: 'b1', kind: 'conflict' }, { try: 2, head: 'b2', kind: 'conflict' }];
put('conflict435', { port: 5435, beat: 1, supervised: true, merge: 'yes', tickets: {
  'C-1': withHead({ ...stuckPr(171, passed, { why: 'still in conflict with main after 2 fix tries' }), fix_tries: gate435 }),
  'C-2': withHead({ ...stuckPr(172, passed, { why: 'still in conflict with main after 2 fix tries: src/class.ts; the last try said: pr=172 jira=In Progress said=src/class.ts left unresolved: both sides add a field' }), fix_tries: [...gate435, ...tried435] }),
  'C-3': { ...greenPr(173), fix_tries: tried435, fix: { try: 2, of: 2, pr: 173, kind: 'conflict', finished: '2026-11-07T10:00:00Z' }, result: { pr: 173, summary: 'pr=173 jira=In Progress said=main renamed the export both sides use' },
    pr_status: { pr: 173, state: 'OPEN', url: null, isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', head: 'h173', checks: passed, at: minsAgo(1) } },
  'C-4': withHead({ ...stuckPr(174, passed, { why: 'still in conflict with main after 5 repairs, the most one PR gets: src/a.ts, src/b.ts' }), fix_tries: tried435 }),
} });
const c435 = Object.fromEntries(N.collect({ word: 'conflict435' }).items.map((i) => [i.t.key, i]));
t('DS-435 AC3 a conflict no conflict try ran on does not say repairs failed', c435['C-1']?.need,
  'PR #171 is in conflict with main, and no repair by desk has tried it yet. Resolve the conflict on its branch; desk then merges it once its checks are green.');
t('DS-435 AC4 a failed conflict try names what it said', c435['C-2']?.need,
  'PR #172 is in conflict with main, and desk\'s own repairs did not fix it: its last repair said "src/class.ts left unresolved: both sides add a field". Resolve the conflict on its branch; desk then merges it once its checks are green.');
t('AC8 past the overall limit, the item names the conflicting files', /^PR #174 is in conflict with main in src\/a\.ts, src\/b\.ts, and /.test(c435['C-4']?.need ?? ''), true);
t('DS-435 AC4 so does one desk-q puts to the person with its tries spent', c435['C-3']?.need,
  'PR #173 is in conflict with main, and desk\'s own repairs did not fix it: its last repair said "main renamed the export both sides use". Resolve the conflict on its branch; desk then merges it once its checks are green.');

// ---- a merge hold's item quotes its reason as the step to take, never only "merge it on GitHub".
put('hold413', { port: 5413, beat: 1, supervised: true, merge: 'yes', tickets: {
  'H-1': greenPr(161, { merge_blocked: 'merge hold: legal copy sign-off — content/legal/**, 1 file(s), e.g. content/legal/terms.md' }),
  'H-2': greenPr(162, { merge_blocked: 'merge hold: CODEOWNERS path, needs your code-owner approval (code-owner approval from @alice) — src/api/**, 2 file(s), e.g. src/api/a.ts' }),
} });
const h413 = Object.fromEntries(N.collect({ word: 'hold413' }).items.map((i) => [i.t.key, i]));
t('DS-413 AC3 a hold that is not a code-owner approval quotes its reason as the step', h413['H-1']?.need,
  'PR #161 is under a merge hold, so desk never merges it itself: "legal copy sign-off" (content/legal/**, 1 file(s), e.g. content/legal/terms.md). Its checks are green. Do what it asks first, then merge it on GitHub; the ticket is then done.');
t('DS-413 AC3 negative control: it never says only "merge it on GitHub"', /^PR #161 [^"]*\. Merge it on GitHub/.test(h413['H-1']?.need ?? ''), false);
t('DS-413 AC2 a code-owner hold another person owns names that owner\'s approval', /"CODEOWNERS path, needs your code-owner approval \(code-owner approval from @alice\)"/.test(h413['H-2']?.need ?? ''), true);

// ---- a clean review Codex has not read (pr_status `unseated`): no item, row or ask offers its merge without saying so.
{
  const unread = (g) => ({ ...g, pr_status: { ...g.pr_status, unseated: 'its clean review at h ran with no Codex seat' } });
  const running = greenPr(173);
  const tickets = {
    'S-1': unread(greenPr(171)), 'S-2': unread(greenPr(172, { merge_blocked: 'merge hold: legal copy sign-off — content/legal/**, 1 file(s), e.g. content/legal/terms.md' })),
    'S-3': unread({ ...running, pr_status: { ...running.pr_status, checks: [{ name: 'tests', status: 'in_progress', conclusion: null }] } }),
  };
  put('unseated', { port: 5171, beat: 1, tickets });
  put('unseatedmerges', { port: 5174, beat: 1, supervised: true, merge: 'yes', tickets });
  const [own, desk] = ['unseated', 'unseatedmerges'].map((word) => Object.fromEntries(N.collect({ word }).items.map((i) => [i.t.key, i])));
  const guarded = (i, pr) => [i?.need.includes(`node ~/.claude/desk/bin/gate.mjs may-arm ${pr} --merge --repo `), /ran with no Codex seat/.test(i?.need ?? ''), /merge it on GitHub/i.test(i?.need ?? '')].join();
  t('a PR the person merges, green, held or running, gives the command that refuses until Codex has read it', [guarded(own['S-1'], 171), guarded(own['S-2'], 172), guarded(own['S-3'], 173)].join(' | '), Array(3).fill('true,true,false').join(' | '));
  t('and says to review it again, which desk does where it may merge', `${/run desk-review on it again/.test(own['S-1']?.need)} ${/desk has it reviewed again/.test(desk['S-2']?.need)} ${desk['S-1']?.need ?? 'none'}`, 'true true none');
  t('none is grouped with the merges to make', ['S-1', 'S-2', 'S-3'].map((k) => N.causeOf(own[k])).join(), ',,');
  const { prVerdictJson } = await import('../desk/bin/desk-q-json.mjs');
  const { prAsk, prWaits } = await import('../desk/bin/unblock-asks.mjs');
  const { prWhy } = await import('../desk/bin/desk-q-model.mjs');
  const w = N.collect({ word: 'unseated' }).named, m = N.collect({ word: 'unseatedmerges' }).named;
  const verdict = (r) => prVerdictJson(r, 'S-1', r.q.tickets['S-1'].pr_status).text;
  t('the desk app does not call it ready to merge', `${verdict(w)} | ${verdict(m)}`, `1 check passed, review its head with Codex, then merge it. Merge it pinned to its head (${guardedMerge('unseated', 171, { head: 'h171' })}). | 1 check passed, held until Codex has read its head.`);
  // Read from GitHub at a head no pass has read, so with nothing recorded of its Codex seat (desk-ui-ticket.mjs statusOf).
  const moved = (r, key) => { const { unseated: _, ...ps } = r.q.tickets[key].pr_status; return prVerdictJson(r, key, { ...ps, head: 'new' }).text; };
  t('at a head no pass has read, green, held or running, it still gives the command', JSON.stringify([['S-1', 171], ['S-2', 172], ['S-3', 173]].map(([k, pr]) => moved(w, k).includes(guardedMerge('unseated', pr, { head: 'new' })))), '[true,true,true]');
  t('and asks for no merge where desk makes it', /may-arm/.test(moved(m, 'S-1')), false);
  t('nor does the unblock map ask for its merge', JSON.stringify([...['S-1', 'S-3'].map((k) => prAsk('#7', w.q.tickets[k], prWhy(w, w.q.tickets[k]), w.slug).act), prAsk('#7', w.q.tickets['S-2'], prWhy(w, w.q.tickets['S-2']), w.slug).action.includes('no Codex seat'), prWaits(m, m.q.tickets['S-1'], '#171')]),
    JSON.stringify(['review', 'review', true, { by: 'desk', action: 'clear #171 (a review with a Codex seat)' }]));
}

// ---- DS-1503: a held PR's item states its head's check state, and is a merge step only while green;
// red with a fix try left, it is no item at all (a worker repairs it first).
const red1503 = [{ name: 'tests', status: 'completed', conclusion: 'failure' }];
const run1503 = [{ name: 'tests', status: 'in_progress', conclusion: null }];
const hold1503 = 'merge hold: legal copy sign-off — content/legal/**, 1 file(s), e.g. content/legal/terms.md';
const with1503 = (pr, checks, more = {}) => { const g = greenPr(pr, { merge_blocked: hold1503, ...more }); return { ...g, pr_status: { ...g.pr_status, checks } }; };
put('hold1503', { port: 5503, beat: 1, supervised: true, merge: 'yes', tickets: {
  'R-1': with1503(191, red1503),
  'R-2': with1503(192, red1503, { fix_tries: [{ try: 1, head: 'h0', kind: 'checks' }, { try: 2, head: 'h192', kind: 'checks' }] }),
  'R-3': with1503(193, run1503),
} });
const unread1503 = (pr) => `Do what it asks first, then merge it once its checks are green, pinned to its head (${guardedMerge('hold1503', pr)}); the ticket is then done.`;
const h1503 = Object.fromEntries(N.collect({ word: 'hold1503' }).items.map((i) => [i.t.key, i]));
t('DS-1503 AC1 a held PR red with a fix try left is not put to the person', h1503['R-1']?.need ?? 'none', 'none');
t('DS-1503 AC3 red with its tries spent: the item names the failing check and offers no merge yet', h1503['R-2']?.need,
  'PR #192 is under a merge hold, so desk never merges it itself: "legal copy sign-off" (content/legal/**, 1 file(s), e.g. content/legal/terms.md). Its checks are failing: "tests", and desk\'s own repairs did not fix it, so fix it first. ' + unread1503(192));
t('DS-1503 AC3 running: the item says so and offers no merge yet', h1503['R-3']?.need,
  'PR #193 is under a merge hold, so desk never merges it itself: "legal copy sign-off" (content/legal/**, 1 file(s), e.g. content/legal/terms.md). Its checks are still running. ' + unread1503(193));
{
  // No missing seat is recorded on any of these: the head that turns green can be a new one, which only the command reads.
  const checks1503 = (g, checks) => ({ ...g, pr_status: { ...g.pr_status, checks } });
  put('running2107', { port: 5504, beat: 1, tickets: { 'N-1': checks1503(greenPr(194), run1503), 'N-2': checks1503(greenPr(195), []), 'N-3': greenPr(196) } });
  const n = Object.fromEntries(N.collect({ word: 'running2107' }).items.map((i) => [i.t.key, i.need]));
  t('DS-2107 AC2 a PR whose checks have not passed gives the command too, not GitHub\'s button', [['N-1', 194], ['N-2', 195]].map(([k, pr]) => [n[k]?.includes(`Merge it once its checks are green, pinned to its head (${guardedMerge('running2107', pr)})`), /on GitHub/.test(n[k] ?? '')].join()).join(' '), 'true,false true,false');
  t('and one the last pass read green, with nothing missing, still says to merge it on GitHub', /Merge it on GitHub; the ticket is then done\.$/.test(n['N-3'] ?? ''), true);
}

// ---- A person's merge hold whose step reads done on GitHub (the PR changes the file its
// reason names, and its checks are green) says only the merge is left; otherwise the line is unchanged.
const why657 = 'call-script sign-off: Ben signs off in docs/signoff/call-script.md';
const hold657 = (why) => `merge hold: ${why} — prompts/**, 1 file(s), e.g. prompts/call.md`;
put('hold657', { port: 5657, beat: 1, supervised: true, merge: 'yes', tickets: {
  'S-1': greenPr(181, { merge_blocked: hold657(why657) }),
  'S-2': greenPr(182, { merge_blocked: hold657(why657) }),
  'S-3': greenPr(183, { merge_blocked: hold657(why657) }),
  'S-4': greenPr(184, { merge_blocked: hold657('a person runs `scripts/verify.sh` first') }),
  'S-5': greenPr(185, { merge_blocked: hold657('a person approves every change to `prompts/**`') }),
  'S-6': greenPr(186, { merge_blocked: hold657('Ben approves prompts/call.md before merge') }),
  'S-7': greenPr(187, { merge_blocked: 'merge hold: Ben approves package.json script changes — package.json#scripts, 1 file(s), e.g. package.json' }),
  'S-8': greenPr(188, { merge_blocked: `${hold657(why657)} (and 1 more merge hold(s))` }),
} });
const green657 = [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: minsAgo(1) }];
const signed657 = [{ path: 'prompts/call.md' }, { path: 'docs/signoff/call-script.md' }];
const gh657 = {
  181: { state: 'OPEN', files: signed657, statusCheckRollup: green657 },
  182: { state: 'OPEN', files: [{ path: 'prompts/call.md' }], statusCheckRollup: green657 },
  183: { state: 'OPEN', files: signed657, statusCheckRollup: [{ ...green657[0], status: 'IN_PROGRESS', conclusion: null }] },
  184: { state: 'OPEN', files: [{ path: 'prompts/call.md' }, { path: 'scripts/verify.sh' }], statusCheckRollup: green657 },
  185: { state: 'OPEN', files: [{ path: 'prompts/call.md' }], statusCheckRollup: green657 },
  186: { state: 'OPEN', files: [{ path: 'prompts/call.md' }], statusCheckRollup: green657 },
  187: { state: 'OPEN', files: [{ path: 'package.json' }], statusCheckRollup: green657 },
  188: { state: 'OPEN', files: signed657, statusCheckRollup: green657 },
};
const h657 = Object.fromEntries(N.collect({ word: 'hold657', reads: { ...STUB, pr: (r, pr) => ({ v: gh657[pr] ?? null, err: '' }) } }).items.map((i) => [i.t.key, i]));
const step657 = (pr, why = why657) => `PR #${pr} is under a merge hold, so desk never merges it itself: "${why}" (prompts/**, 1 file(s), e.g. prompts/call.md).`;
const ask657 = ' Its checks are green. Do what it asks first, then merge it on GitHub; the ticket is then done.';
t('DS-657 AC5 a sign-off hold whose file is changed and checks are green says its step is done and only the merge is left', h657['S-1']?.need,
  `${step657(181)} Its step is done: the PR changes \`docs/signoff/call-script.md\`, and its checks are green. Only the merge is left: merge it, pinned to its head (${guardedMerge('hold657', 181)}); the ticket is then done.`);
t('DS-657 AC6 the sign-off file not changed: the line is unchanged', h657['S-2']?.need, `${step657(182)}${ask657}`);
t('DS-657 AC6 a check still running: the line is unchanged', h657['S-3']?.need, `${step657(183)}${ask657}`);
t('DS-657 AC6 a script the reason names is a step to run, not a file the step changes: the line is unchanged', h657['S-4']?.need, `${step657(184, 'a person runs `scripts/verify.sh` first')}${ask657}`);
t('DS-657 AC6 a hold whose reason names no file is unchanged', h413['H-1']?.need.endsWith(ask657), true);
t('DS-657 AC6 a reason naming the glob the hold guards is no sign-off file: the line is unchanged', h657['S-5']?.need, `${step657(185, 'a person approves every change to `prompts/**`')}${ask657}`);
t('DS-657 AC6 a reason naming a file the hold guards is no sign-off file: the line is unchanged', h657['S-6']?.need, `${step657(186, 'Ben approves prompts/call.md before merge')}${ask657}`);
t('DS-657 AC6 a keyed hold (path#key) whose reason names its own file is no sign-off file: the line is unchanged', h657['S-7']?.need,
  `PR #187 is under a merge hold, so desk never merges it itself: "Ben approves package.json script changes" (package.json#scripts, 1 file(s), e.g. package.json).${ask657}`);
t('DS-657 AC6 a PR under another hold with no routine never reads as only the merge left: the line is unchanged', h657['S-8']?.need, `${step657(188)}${ask657}`);

// ---- A live item says how many held tickets wait behind it, directly or through
// another, and ranks by that after PRODUCTION BROKEN, ahead of one that has waited longer.
const behind657 = (by) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge` } });
put('wait657', { port: 5658, beat: 1, supervised: true, tickets: {
  'W-1': parked('A', 30, 'Which copy?'), 'W-2': parked('A', 300, 'Which endpoint?'), 'W-3': parked('A', 5, 'PRODUCTION BROKEN: login returns 500'),
  'W-4': behind657('W-1'), 'W-5': behind657('W-1'), 'W-6': behind657('W-4'), 'W-7': behind657('W-3'),
} });
const w657 = N.collect({ word: 'wait657' }).items;
const need657 = (k) => w657.find((i) => i.t.key === k)?.need;
t('DS-657 AC1 a live item says how many tickets wait behind it, the one behind another counted', need657('W-1'), 'Which copy? (3 tickets wait behind this)');
t('DS-657 AC1 one with a single ticket behind it says so', need657('W-3'), 'PRODUCTION BROKEN: login returns 500 (1 ticket waits behind this)');
t('DS-657 AC1 negative control: one with none behind it says nothing', need657('W-2'), 'Which endpoint?');
t('DS-657 AC2 PRODUCTION BROKEN first, then most tickets behind, ahead of one that has waited longer', w657.map((i) => i.t.key).join(), 'W-3,W-1,W-2');

// ---- DS-701: the list as data (listItems, list --json): each item with its question as listed, its
// actions, how many tickets wait behind it and its cause.
const j701 = N.listItems({ word: 'wait657', reads: null });
const ji701 = Object.fromEntries(j701.items.map((i) => [i.key, i]));
t('DS-701 listItems lists what collect does, in its order', j701.items.map((i) => i.key).join(), w657.map((i) => i.t.key).join());
t('DS-701 the "waiting behind" count is in the item', ['W-1', 'W-3', 'W-2'].map((k) => ji701[k]?.behind).join(), '3,1,0');
t('DS-701 its question is the listed need, word for word', ji701['W-1']?.question, need657('W-1'));
t('DS-701 a PRODUCTION BROKEN park is marked so', `${ji701['W-3']?.production_broken} ${ji701['W-1']?.production_broken}`, 'true false');
t('DS-701 the item names its batch, key, kind and ticket, and its actions with the recommendation', JSON.stringify((({ id, batch, key, kind, ticket, actions }) => ({ id, batch, key, kind, ticket, first: actions[0] }))(ji701['W-1'])),
  JSON.stringify({ id: 'wait657:W-1:parked', batch: 'wait657', key: 'W-1', kind: 'parked', ticket: 'W-1', first: { action: 'resume', recommended: true, why: 'a worker finishes it once it has your answer', note: null, needs_text: true } }));t('DS-701 an item waiting on its own has no cause', ji701['W-1']?.cause, null);
t('DS-701 without settling, it says so and settles nothing', `${j701.settled} ${j701.settled_lines.length} ${j701.v}`, 'false 0 1');
t('DS-701 its queue carries its age', j701.inputs.queues.map((x) => `${x.batch} ${typeof x.age_s}`).join(), 'wait657 number');
// A repo-level item counts and ranks the same: an unset row's group by the tickets held behind its
// parked tickets, a person's step by the tickets waiting on it and those held behind them.
put('nu657', { port: 5659, beat: 1, supervised: true, tickets: {
  'U-1': parked('A', 5, 'CONFIG_DENIED: worker-web-read (unset): needs the published rate'), 'U-2': parked('A', 300, 'Which copy?'),
  'U-3': behind657('U-1'), 'U-4': behind657('U-3'),
} });
const u657 = N.collect({ word: 'nu657' }).items;
t('DS-657 AC1 an unset row\'s item says how many tickets wait behind its parked tickets', /\(2 tickets wait behind this\)$/.test(u657.find((i) => i.kind === 'config')?.need ?? ''), true);
t('DS-657 AC2 and ranks ahead of one that has waited longer', u657.map((i) => i.t.key).join(), 'unset:worker-web-read,U-2');
put('kappa657', { port: 5660, beat: 1, supervised: true, tickets: {
  'K-1': { state: 'done', lane: 'A', result: { pr: 76 }, pr_status: { pr: 76, state: 'OPEN', isDraft: false, checks: [] }, merge_after: 'OPS-6' },
  'K-2': parked('A', 300, 'Which endpoint?'), 'K-3': behind657('K-1'),
} });
const k657 = N.collect({ word: 'kappa657' }).items;
t('DS-657 AC1 a person\'s step says how many tickets wait behind it, those held behind its waiting tickets counted', /\(2 tickets wait behind this\)$/.test(k657.find((i) => i.kind === 'step')?.need ?? ''), true);
t('DS-657 AC2 and ranks ahead of one that has waited longer', k657.map((i) => i.t.key).join(), 'step:OPS-6,K-2');

// ---- DS-415: drafts whose evidence run failed wait on one fix ticket: no PR item each, and the fix's
// park, naming a setting only the person holds, is the one item.
const evWhy = (n) => `its evidence workflow \`pr-evidence.yml\` failed at aaaaaaaaa and left 2 screenshot cell(s): "Error: did not set a _vercel_jwt cookie"; EV-9 fixes it for the repo, then the run is started again`;
put('evfix', { port: 5150, beat: 1, supervised: true, tickets: {
  'EV-1': draftPr(151, passed, { call: 'evidence-fix', why: evWhy(151), action: null, pr: 151 }),
  'EV-2': draftPr(152, passed, { call: 'evidence-fix', why: evWhy(152), action: null, pr: 152 }),
  'EV-3': draftPr(153, passed, { call: 'evidence-fix', why: evWhy(153), action: null, pr: 153 }),
  'EV-9': parked('A', 10, 'the Vercel protection bypass secret VERCEL_AUTOMATION_BYPASS_SECRET was rotated: set the new one in the repo secrets, as only you hold it'),
} });
const evItems = N.collect({ word: 'evfix' }).items;
t('DS-415 AC1 AC2 PRs waiting on the evidence fix are not listed', evItems.filter((i) => i.kind === 'pr').length, 0);
t('DS-415 AC5 the fix\'s park is one item for the repo, naming the setting', `${evItems.length} ${evItems[0]?.t.key} ${/bypass secret/.test(evItems[0]?.need ?? '')}`, '1 EV-9 true');
const evr = loadRepos().find((x) => x.slug === 'acme__evfix');
const ev1 = [...evr.rows, ...evr.prs].find((x) => x.t.key === 'EV-1');
t('DS-415 desk-q shows each waiting PR as moving, naming the fix', `${ev1?.k} ${rowText(evr, ev1).includes('evidence workflow broken, EV-9 fixes it, then screenshots are taken again')}`, 'merging true');

// AC3 and AC4 across every PR item any fixture repo lists.
const prItems =N.collect().items.filter((i) => i.kind === 'pr' || /PR #\d+/.test(i.need));
// Bar a draft's off-head review, which names both its commits (DS-1782 AC2, needs-you-draft.mjs offHeadNeed).
const OFF_HEAD_NEED = /its newest review is for (?:commit [0-9a-f]{7}|a commit desk cannot read), not its head(?: [0-9a-f]{7})?\./;
t('DS-378 AC3 no PR item names a commit SHA, a fix try or a review verdict', prItems.filter((i) => /\b[0-9a-f]{7,40}\b|fix tr(y|ies)|verdict readable/i.test(i.need.replace(OFF_HEAD_NEED, ''))).map((i) => `${i.t.key}: ${i.need}`).join(' | '), '');
t('DS-378 AC4 every PR item says what is wrong, then what to do and what happens next', prItems.filter((i) => i.kind === 'pr' && !/^PR #\d+[^]*\. [A-Z][^]*; [^]*?\.(?: \([^]*\))?$/.test(i.need)).map((i) => `${i.t.key}: ${i.need}`).join(' | '), '');
// AC1: done on a PR still open says so, and the item comes back with that note.
onGitHub(141, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: sha(141) });
const q1 = N.record({ word: 'psi', ticket: 'Q-1', action: 'done' });
t('DS-378 AC1 done on a PR still open says GitHub still shows it unmerged', `${q1.ok} ${q1.line}`, 'false psi Q-1: GitHub still shows PR #141 unmerged, so it stays on your list with that note.');
t('DS-378 AC1 it is read from the repo\'s GitHub', readFileSync(GH_LOG, 'utf8').includes('pr view 141 --repo acme/psi --json state,mergedAt,isDraft,headRefOid'), true);
t('DS-378 AC1 it is listed again with that note', /^\(You said done at \d{4}-\d\d-\d\d \d\d:\d\d UTC, and GitHub still showed it unmerged\.\)$/.test(psi()['Q-1']?.note ?? ''), true);
const q1Line = here('list', 'psi').out.split('\n').find((l) => l.startsWith('psi Q-1 pr')) ?? '';
t('DS-378 AC1 the listed line keeps the need and the note whole', q1Line.includes(`| ${psi()['Q-1'].need} ${psi()['Q-1'].note} |`), true);
// AC4 on the listed line: a long recorded text a need quotes never takes the next step off it.
const longHold = withHead(psiPr(147, { merge_blocked: `merge hold: ${'needs a sign-off on a very long list of held paths, '.repeat(6)}` }));
const qhl = queueOf('psi'); qhl.tickets['Q-7'] = { key: 'Q-7', ...longHold };
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qhl));
t('DS-378 AC4 a long merge hold still says what happens next on its listed line',
  (here('list', 'psi').out.split('\n').find((l) => l.includes('| PR #147 ')) ?? '').includes('Do what it asks first, then merge it on GitHub; the ticket is then done. |'), true);
delete qhl.tickets['Q-7']; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qhl));
// ---- DS-411, DS-1157: a merge hold's item names its step, the check desk did not run, or why it failed
const migr = 'merge hold: apply the migration to staging and production first — prisma/migrations/**, 1 file(s), e.g. prisma/migrations/2026_brand/migration.sql';
qhl.tickets['Q-7'] = { key: 'Q-7', ...withHead(psiPr(147, { merge_blocked: migr })) };
qhl.tickets['Q-8'] = { key: 'Q-8', ...withHead(psiPr(148, { merge_blocked: `${migr}; check \`migrations-applied\` not run: §3 merge-hold-routine is no` })) };
qhl.tickets['Q-9'] = { key: 'Q-9', ...withHead(psiPr(149, { merge_blocked: `${migr}; check \`migrations-applied\` failed at ${sha(149).slice(0, 9)}: handler migrations-applied exited 2: P3009 failed migration` })) };
qhl.tickets['Q-10'] = { key: 'Q-10', ...withHead(psiPr(150, { merge_blocked: `${migr}; check \`migrations-applied\` not run: it also touches a hold no check clears: deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf` })) };
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qhl));
const p411 = psi();
t('DS-411 AC3 a check hold beside a hold with no check keeps the check hold\'s step first, and the row is not offered',
  p411['Q-10']?.need, 'PR #150 touches files under a merge hold (prisma/migrations/**, 1 file(s), e.g. prisma/migrations/2026_brand/migration.sql), and its step comes before the merge: apply the migration to staging and production first. Its checks are green. desk can run its check, `migrations-applied`, but it also touches a hold no check clears: deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf. Take that step yourself, then merge it on GitHub; the ticket is then done.');
t('DS-411 AC3 a hold with no check names the step from its reason, not only a merge',
  p411['Q-7']?.need, 'PR #147 is under a merge hold, so desk never merges it itself: "apply the migration to staging and production first" (prisma/migrations/**, 1 file(s), e.g. prisma/migrations/2026_brand/migration.sql). Its checks are green. Do what it asks first, then merge it on GitHub; the ticket is then done.');
t('DS-411 AC3 with §3 merge-hold-routine off, it names the step, the check and the row',
  p411['Q-8']?.need, 'PR #148 touches files under a merge hold (prisma/migrations/**, 1 file(s), e.g. prisma/migrations/2026_brand/migration.sql), and its step comes before the merge: apply the migration to staging and production first. Its checks are green. desk can run its check, `migrations-applied`, but §3 merge-hold-routine is no. Take that step yourself, then merge it on GitHub (or set that row to yes with /desk-setup, and desk runs the check and merges); the ticket is then done.');
t('DS-1157 AC3 a check that failed is named with why, and the PR is the person\'s as before',
  p411['Q-9']?.need, 'PR #149 touches files under a merge hold (prisma/migrations/**, 1 file(s), e.g. prisma/migrations/2026_brand/migration.sql), and desk ran its check, `migrations-applied`, at 575fa8c5c: it failed: "handler migrations-applied exited 2: P3009 failed migration". Its checks are green. Settle that and take the hold\'s step yourself, then merge it on GitHub; the ticket is then done.');
t('DS-411 AC3 no hold item says only to merge it on GitHub', ['Q-7', 'Q-8', 'Q-9'].filter((k) => !/apply the migration|it failed:/.test(p411[k]?.need ?? '')).join(), '');
for (const k of ['Q-7', 'Q-8', 'Q-9', 'Q-10']) delete qhl.tickets[k];
// ---- DS-503: a hold with no routine whose step an agent can check is a gap in the config, not the person's step.
const dry = 'merge hold: skim the Confluence Sync dry-run comment first (AGENTS.md) — frontend/e2e/**, 1 file(s), e.g. frontend/e2e/auth.spec.ts';
qhl.tickets['Q-11'] = { key: 'Q-11', ...withHead(psiPr(151, { merge_blocked: dry })) };
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qhl));
const p503 = psi();
// DS-503 read it as a config gap; DS-1157 does so only once desk ships a hold check the item could name
// (gate.mjs holdConfigGap, tested in test_gate.mjs). Desk ships none yet, so the step is the person's.
t('DS-1157 (DS-503 AC4) while desk ships no hold check, a hold an agent can check is the person\'s step, with a way to merge',
  p503['Q-11']?.need, 'PR #151 is under a merge hold, so desk never merges it itself: "skim the Confluence Sync dry-run comment first (AGENTS.md)" (frontend/e2e/**, 1 file(s), e.g. frontend/e2e/auth.spec.ts). Its checks are green. Do what it asks first, then merge it on GitHub; the ticket is then done.');
t('DS-1157 (DS-503 AC4) it never asks for a check in the config that nothing could name',
  `${/needs a check in the config/.test(JSON.stringify(p503['Q-11']?.actions ?? []))} ${p503['Q-11']?.actions[0][1]}`,
  'false only a person can do this step; say done once it is done, and the PR is checked on GitHub there and then: unchanged, it stays on your list, noting what GitHub showed');
t('DS-503 AC4 negative control: a person\'s hold with no routine is still the person\'s step', /^PR #141 is under a merge hold, so desk never merges it itself: "touches billing"/.test(p503['Q-1']?.need ?? ''), true);
delete qhl.tickets['Q-11'];
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qhl));
t('DS-378 AC1 the CLI shows it to the person', cli('record', 'psi', 'Q-1', 'done').code, 11);
const qh = queueOf('psi'); qh.tickets['Q-1'].pr_status.head = sha(999);
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__psi', 'queue.json'), JSON.stringify(qh));
t('DS-378 AC1 once its head moves, the note goes', psi()['Q-1']?.note, '');
// AC2: done after merging it: said, recorded, and not listed again.
onGitHub(142, { state: 'MERGED', mergedAt: '2026-10-31T09:00:00Z', isDraft: false, headRefOid: sha(142) });
const q2 = N.record({ word: 'psi', ticket: 'Q-2', action: 'done' });
const q2t = queueOf('psi').tickets['Q-2'];
t('DS-378 AC2 done after merging says it merged', `${q2.ok} ${q2.line}`, 'true psi Q-2: GitHub shows PR #142 merged, so it is off your list.');
t('DS-378 AC2 the merge is recorded for the next pass', `${q2t.pr_status.state} ${q2t.pr_status.merged_at}`, 'MERGED 2026-10-31T09:00:00Z');
t('DS-378 AC2 it is not listed again, nor counted', `${'Q-2' in psi()} ${N.needsCount(loadRepos().find((x) => x.slug === 'acme__psi')).rows.some((x) => x.t.key === 'Q-2')}`, 'false false');
// AC5: GitHub cannot be read: said, and nothing claims the step done.
const q3 = N.record({ word: 'psi', ticket: 'Q-3', action: 'done' });
t('DS-378 AC5 an unreadable PR says its state could not be read, and is not marked done',
  `${q3.ok} ${/could not read PR #143's state from GitHub \(GraphQL: Could not resolve to a PullRequest \(143\)\), so it is not marked done and stays on your list\./.test(q3.line)} ${queueOf('psi').tickets['Q-3'].done_check} ${'Q-3' in psi()}`, 'false true undefined true');

// ---- DS-417: the list form the skill names prints every need whole, so the session asks it with its recommendation.
const skillList = /needs-you\.mjs (list <repo>)/.exec(skill)?.[1] ?? '';
const longNeed = `${'Accept 2 and 3 segments, or trim the copy and shorten the link path, as the SMS segment count sets the cost. '.repeat(6)}Recommend shortening the link path.`;
const runUrl = 'https://github.com/acme/long417/actions/runs/18234567890/job/51234567890';
const urlPr = { ...draftPr(161, passed, { call: 'person', why: `its evidence workflow failed, see ${runUrl}`, action: 'fix the evidence run on #161' }),
  done_check: { at: minsAgo(5), head: 'h161', state: 'OPEN', draft: true } };
put('long417', { port: 5170, beat: 1, supervised: true, tickets: {
  'L-1': parked('A', 30, longNeed),
  'L-2': parked('A', 20, `Which link? The preview is at ${runUrl}?q=${'a'.repeat(260)} and the docs disagree.`),
  'L-3': urlPr,
} });
const longLines = cli(...skillList.replace('<repo>', 'long417').split(' ')).out.split('\n');
const longLine = (k) => longLines.find((l) => l.startsWith(`long417 ${k} `)) ?? '';
t('DS-417 the skill names the list form', skillList, 'list <repo>');
t('DS-417 AC1 a 600-character need is listed whole, recommendation included', `${longNeed.length >= 600} ${longLine('L-1').includes(`| ${longNeed} |`)}`, 'true true');
t('DS-417 AC2 a URL in a parked need is printed whole', longLine('L-2').includes(`${runUrl}?q=${'a'.repeat(260)} and the docs disagree. |`), true);
t('DS-417 AC2 a URL in a PR item\'s recorded reason is printed whole', longLine('L-3').includes(runUrl), true);
// ---- DS-560: a SHA set off by commas leaves no double comma; an unwrapped SHA and a URL read as before.
const shaUrl = 'https://github.com/acme/comma560/commit/57e3a9253abcdef0';
put('comma560', { port: 5171, beat: 1, supervised: true, tickets: {
  'C-1': draftPr(181, passed, { call: 'person', why: 'its latest review, at 57e3a9253, does not open a line with "x" as its outcome', action: 'settle it on #181' }),
  'C-2': draftPr(182, passed, { call: 'person', why: 'its review at 3725bcebd states "x"', action: 'settle it on #182' }),
  'C-3': draftPr(183, passed, { call: 'person', why: `its run failed, see ${shaUrl}`, action: 'settle it on #183' }),
} });
const c560 = Object.fromEntries(N.collect({ word: 'comma560' }).items.map((i) => [i.t.key, i.need]));
t('DS-560 AC1 a comma-wrapped SHA is taken out with its commas', c560['C-1'], 'PR #181 is a draft: latest review does not open a line with "x" as its outcome. Settle it on #181; the next pass then picks it up.');
t('DS-560 AC2 an unwrapped SHA is taken out as before', c560['C-2'], 'PR #182 is a draft: review states "x". Settle it on #182; the next pass then picks it up.');
t('DS-560 AC3 a URL holding a hex run is left whole', c560['C-3']?.includes(shaUrl), true);
// ---- DS-854: a refused fix ticket's body file is quoted with its id; a SHA beside it still goes.
const bodyFile = '/home/me/.desk-autopilot/acme__p854/batches/VPL-861/evidence-runs/fix-338f2164.md';
put('path854', { port: 5172, beat: 1, supervised: true, tickets: {
  'P-1': draftPr(191, passed, { call: 'person', why: `its evidence workflow failed at 57e3a9253; no fix could be started for it for the repo (desk-jira create was refused (desk-jira: refusing to send ${bodyFile}: a body must be inside $DESK_STATE))`, action: 'settle it on #191' }),
} });
const p854 = N.collect({ word: 'path854' }).items.find((i) => i.t.key === 'P-1')?.need ?? '';
t('DS-854 AC3 a path holding a hex id is quoted whole', `${p854.includes(bodyFile)} ${p854.includes('its latest commit.md')}`, 'true false');
t('DS-854 AC3 a SHA on its own in the same reason is still taken out', /failed;/.test(p854) && !p854.includes('57e3a9253'), true);

t('DS-417 AC3 a done note still follows the need whole', /\| PR #161 [^|]*\. \(You said done at [^|]*, and GitHub still showed it unmerged, still a draft\.\) \|/.test(longLine('L-3')), true);

// ---- A review stuck recorded at a head the PR has since left is gone
// before the next pass: the draft's undraft reason at its head is what the person sees.
const undraft386 = { call: 'person', why: 'its body has a `_drag` cell with no screenshot', action: 'take it or take the cell out of #348' };
const stale386 = { why: 'review not clean after 2 fix tries (2 review): 1 P0 — P0: desk/bin/evidence.mjs:40 a code span splits the cell', pr: 348, head: '597a520', at: minsAgo(60) };
const draft386 = (stuck) => { const d = draftPr(348, passed, undraft386); return { ...d, ...(stuck ? { stuck } : {}), pr_status: { ...d.pr_status, head: 'a6e2ab4' } }; };
put('stale', { port: 5150, beat: 1, supervised: true, merge: 'yes', tickets: { 'K-1': draft386(stale386), 'K-2': draft386(null), 'K-3': draft386({ ...stale386, head: 'a6e2ab4' }) } });
const kap = Object.fromEntries(N.collect({ word: 'stale' }).items.map((i) => [i.t.key, i]));
t('DS-386 AC3 a review stuck at an older head is no item: the draft shows its undraft reason, as one never stuck does',
  `${kap['K-1']?.need === kap['K-2']?.need} ${/still has findings/.test(kap['K-1']?.need ?? '')}`, 'true false');
t('DS-386 AC2 a review stuck at the PR\'s head still asks for the fix', /code review still has findings/.test(kap['K-3']?.need ?? ''), true);

// ---- DS-379 AC3: a draft whose capture try could not take its screenshots names each screen and what
// its worker said, whole, however long, and says what to do.
const said379 = '[s-2-before.png: the settings route needs a signed-in admin and the seed has none; s-2-after.png: same, and the page 500s without one]';
const capturePr = (pr, files, said) => { const s = stuckPr(pr, passed, { why: `${files.length} screenshot(s) still not taken after a capture try: ${files.join(', ')}${said ? `; the capture try said: ${said}` : ''}` }); return { ...s, pr_status: { ...s.pr_status, isDraft: true } }; };
put('chi', { port: 5200, beat: 1, supervised: true, merge: 'yes', tickets: {
  'C-1': capturePr(151, ['s-2-before.png', 's-2-after.png'], said379),
  'C-2': capturePr(152, ['a-after.png'], null),
} });
const chi = Object.fromEntries(N.collect({ word: 'chi' }).items.map((i) => [i.t.key, i]));
t('DS-379 AC3 a stuck capture try says what to do', chi['C-1']?.need,
  'PR #151 is a draft, and desk\'s capture try could not take 2 of its screenshots, so nothing desk has can fill their cells. Edit the PR body so no cell is left; the next pass then takes it out of draft.');
t('DS-379 AC3 its note names each screen and the worker\'s reason, whole', chi['C-1']?.note, `(Not taken: s-2-before.png, s-2-after.png. The capture try said: ${said379})`);
const c1Line = here('list', 'chi').out.split('\n').find((l) => l.startsWith('chi C-1 pr')) ?? '';
t('DS-379 AC3 the listed line keeps the need and the note whole', c1Line.includes(`| ${chi['C-1'].need} ${chi['C-1'].note} |`), true);
t('DS-379 AC3 one screen with nothing said still names it', `${chi['C-2']?.need} ${chi['C-2']?.note}`,
  'PR #152 is a draft, and desk\'s capture try could not take one of its screenshots, so nothing desk has can fill its cell. Edit the PR body so no cell is left; the next pass then takes it out of draft. (Not taken: a-after.png.)');

// ---- DS-492: done on a screenshot item reads the PR's body, not its draft state, and the person is
// never asked to upload.
const shotDraft = (pr, why, extra = {}) => ({ state: 'done', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: true, head: 'h'.repeat(40), checks: [] },
  undraft: { call: 'person', why, action: `edit the body of #${pr} so no \`_drag <file>_\` cell is left`, sha: 'h'.repeat(40), pr }, ...extra });
const cellWhy = '1 screenshot cell(s) left: a.png, whose files desk holds but could not put in the body';
put('sigma', { port: 5300, beat: 1, supervised: true, merge: 'yes', prReady: 'yes', tickets: {
  'H-1': shotDraft(171, cellWhy),
  'H-2': capturePr(172, ['a-after.png'], 'needs a signed-in admin'),
  'H-3': shotDraft(173, cellWhy),
  'H-4': { ...capturePr(174, ['a-after.png'], 'needs a signed-in admin'), fix_tries: [{ try: 1, head: 'h'.repeat(40), kind: 'capture' }] },
  'H-5': { ...shotDraft(175, 'its review verdict at aaaaaaaaa is not clean (p2=1)'), undraft: { call: 'person', why: 'its review verdict at aaaaaaaaa is not clean (p2=1)', action: 'settle the findings or gaps on #175', pr: 175 } },
} });
const sig = () => Object.fromEntries(N.collect({ word: 'sigma' }).items.map((i) => [i.t.key, i]));
t('DS-492 AC3 a cell desk holds but could not place is named, with why, and no upload is asked for', sig()['H-1']?.need,
  'PR #171 is a draft: 1 screenshot cell(s) left: a.png, whose files desk holds but could not put in the body. Edit the body of #171 so no `_drag <file>_` cell is left; the next pass then picks it up.');
onGitHub(171, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: 'Before | After\n<img alt="a" src="https://x/a.png">\n\nA cell reads `_drag <file>_`.' });
const fine = N.record({ word: 'sigma', ticket: 'H-1', action: 'done' });
t('DS-492 AC4 done with no cell in the body is accepted, though the PR is a draft', `${fine.ok} ${fine.line}`,
  'true sigma H-1: GitHub shows no screenshot cell left in PR #171\'s body, so it is off your list; the next pass takes it out of draft.');
t('DS-492 AC4 and it leaves the list, as desk\'s to undraft', `${sig()['H-1']?.kind ?? 'none'} ${queueOf('sigma').tickets['H-1'].undraft.call}`, 'none filled');
onGitHub(172, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: 'done' });
const fine2 = N.record({ word: 'sigma', ticket: 'H-2', action: 'done' });
t('DS-492 AC4 a stuck capture try clears the same way', `${fine2.ok} ${queueOf('sigma').tickets['H-2'].stuck ?? null} ${sig()['H-2']?.kind ?? 'none'}`, 'true null none');
const stateSigma = loadRepos().find((x) => x.slug === 'acme__sigma').stateDir;
mkdirSync(join(stateSigma, 'images', 'H-3'), { recursive: true });
writeFileSync(join(stateSigma, 'images', 'H-3', 'held.png'), '');
onGitHub(173, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: '_drag held.png_ | _drag gone.png_ | _drag gone.png_' });
const three = N.record({ word: 'sigma', ticket: 'H-3', action: 'done' });
t('DS-492 AC5 done with cells left is refused, naming how many and what desk does about each', `${three.ok} ${three.line}`,
  'false sigma H-3: GitHub still shows 3 screenshot cell(s) in PR #173\'s body, so it stays on your list: held.png: desk holds its file but could not put it in the body; gone.png: a capture worker takes it at the next pass.');
t('DS-492 AC5 the item notes the cells, not the draft', /GitHub still showed it with 3 screenshot cell\(s\) left\.\)$/.test(sig()['H-3']?.note ?? ''), true);
onGitHub(174, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: '_drag a-after.png_' });
const spent = N.record({ word: 'sigma', ticket: 'H-4', action: 'done' });
t('DS-492 AC5 a cell the capture try could not take says so', spent.line.endsWith('a-after.png: desk\'s capture try could not take it.'), true);
onGitHub(175, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: 'no cells' });
const review5 = N.record({ word: 'sigma', ticket: 'H-5', action: 'done' });
t('DS-492 negative control: done on a draft held for another reason is still refused', `${review5.ok} ${/still shows PR #175 unmerged, still a draft/.test(review5.line)}`, 'false true');
// A repo whose §4 Evidence workflow fills the cells, and whose §3 pr-ready leaves undrafting to the person.
const noStart = (pr) => `its evidence workflow \`pr-evidence.yml\` could not start: HTTP 502 for #${pr}`;
const EVC = '_drag e-after.png_\n\n```evidence\ne-after.png | after | /x | 1280\n```\n';
put('tau', { port: 5310, beat: 1, supervised: true, merge: 'yes', prReady: 'no', evidence: 'pr-evidence.yml', tickets: {
  'U-1': shotDraft(181, noStart(181)),
  'U-2': shotDraft(182, noStart(182)),
  'U-3': { ...shotDraft(183, '1 screenshot cell(s) left: u.png, whose files are saved, but config §3 pr-images leaves their upload to a person'), images_reported: true },
} });
onGitHub(181, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: 'all in' });
const tau1 = N.record({ word: 'tau', ticket: 'U-1', action: 'done' });
t('DS-492 AC4 an evidence workflow that could not start is a screenshot item too, and done with no cell left is accepted', tau1.ok, true);
t('DS-492 AC4 with §3 pr-ready not yes, done says the undraft is the person\'s, not the next pass\'s', tau1.line.endsWith('so it is off your list; config §3 pr-ready is "no", so #181 waits for a person to undraft it.'), true);
onGitHub(182, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: EVC });
t('DS-492 AC5 a cell the evidence workflow fills: done names the workflow', N.record({ word: 'tau', ticket: 'U-2', action: 'done' }).line.endsWith('e-after.png: `pr-evidence.yml` takes it at the next pass.'), true);
const stateTau = loadRepos().find((x) => x.slug === 'acme__tau').stateDir;
mkdirSync(join(stateTau, 'evidence-runs'), { recursive: true });
writeFileSync(join(stateTau, 'evidence-runs', `182-${'h'.repeat(40)}.json`), JSON.stringify({ workflow: 'pr-evidence.yml', runId: null, url: null, at: minsAgo(60), cells: 1 }));
mkdirSync(join(stateTau, 'images', 'U-2'), { recursive: true });
writeFileSync(join(stateTau, 'images', 'U-2', 'e-after.png'), '');
t('DS-492 AC5 once it ran and left the cell, done says so', N.record({ word: 'tau', ticket: 'U-2', action: 'done' }).line.endsWith('e-after.png: `pr-evidence.yml` ran and could not take it.'), true);
mkdirSync(join(stateTau, 'images', 'U-3'), { recursive: true });
writeFileSync(join(stateTau, 'images', 'U-3', 'u.png'), '');
onGitHub(183, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: '_drag u.png_' });
t('DS-492 AC5 a file whose upload waits for approval: done says so', N.record({ word: 'tau', ticket: 'U-3', action: 'done' }).line.endsWith('u.png: its file is saved, and config §3 pr-images leaves its upload to a person.'), true);

// ---- DS-429: an upload that crashed on every try names the crash and its saved output.
// The why is the one the pass's undraft step records (undraft.mjs cellCall), not a copy of its wording.
const { cellCall } = await import('../desk/bin/undraft.mjs');
const crashLog = '/state/images/K-1.upload.log';
const k1Crash = { pr: 191, dir: '/state/images/K-1', tries: 2, log: crashLog };
const crashWhy = cellCall({ key: 'K-1', upload_crash: k1Crash }, { number: 191, body: '_drag k.png_' }, {}).why;
put('kappa429', { port: 5330, beat: 1, supervised: true, merge: 'yes', prReady: 'yes', tickets: {
  'K-1': { ...shotDraft(191, crashWhy), upload_crash: k1Crash },
} });
const stateK429 = loadRepos().find((x) => x.slug === 'acme__kappa429').stateDir;
mkdirSync(join(stateK429, 'images', 'K-1'), { recursive: true });
writeFileSync(join(stateK429, 'images', 'K-1', 'k.png'), '');
const k429 = Object.fromEntries(N.collect({ word: 'kappa429' }).items.map((i) => [i.t.key, i]));
t('DS-429 AC3 a crashed upload says it crashed and points at the saved log', /upload of them crashed on 2 tries; its output is saved in \/state\/images\/K-1\.upload\.log/.test(k429['K-1']?.need ?? ''), true);
t('DS-429 AC3 its done says desk\'s upload crashed, unrecommended beside resume (DS-1521 AC3)', `${k429['K-1']?.actions[0][1]} ${/^desk's upload crashed on every try it gets/.test(k429['K-1']?.actions[0][2] ?? '')}`, 'null true');
t('DS-429 AC3 and it is not put as a step only the person can do', /only a person can do this step/.test(k429['K-1']?.actions[0][2] ?? 'only a person can do this step'), false);
onGitHub(191, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h'.repeat(40), body: '_drag k.png_' });
t('DS-429 AC3 done with the cell left names the crash and the log', N.record({ word: 'kappa429', ticket: 'K-1', action: 'done' }).line.endsWith(`k.png: desk's upload of it crashed on every try (its output is in ${crashLog}).`), true);

// ---- DS-380: a parked ticket moved into the repo's other running batch, on that batch's base
put('omega', { port: 3900, beat: 1, supervised: true, tickets: {
  'M-1': parked('A', 30, 'a worker cannot change its own base: please move it to batch F-1'),
  'M-2': parked('A', 20, 'the file is on the feature branch'),
  'M-3': parked('A', 10, 'this one too'),
  'M-4': parked('A', 9, 'and this one'),
  'M-5': parked('A', 8, 'and this one'),
}, triage: { 'M-1': { lane: 'A', size: 'S', files_in_scope: ['src/m1.js'] }, 'M-2': { lane: 'A', size: 'S', files_in_scope: ['src/m2.js'] }, 'M-3': { lane: 'A', size: 'S' }, 'M-4': { lane: 'A', size: 'S' }, 'M-5': { lane: 'A', size: 'S' } } });
const omegaRoot = join(T, 'repos', 'omega');
const og = (...a) => spawnSync('git', ['-C', omegaRoot, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
og('commit', '-q', '--allow-empty', '-m', 'init'); og('branch', '-M', 'main'); og('update-ref', 'refs/remotes/origin/main', 'HEAD');
// M-1's last worker left a worktree cut from main with no work of its own; M-2's committed to its own.
const wt = (k) => join(`${omegaRoot}-worktrees`, k);
og('worktree', 'add', '-q', '-b', 'fix/M-1', wt('M-1'), 'main');
og('worktree', 'add', '-q', '-b', 'fix/M-2', wt('M-2'), 'main');
spawnSync('git', ['-C', wt('M-2'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work']);
const fq = join(env.DESK_HOME, 'repos', 'acme__omega', 'batches', 'F-1', 'queue.json');
const fs = join(env.HOME, '.desk-autopilot', 'acme__omega', 'batches', 'F-1');
mkdirSync(dirname(fq), { recursive: true });
writeFileSync(fq, JSON.stringify({ version: 1, batch: 'f1-batch', base: 'feat/f', concurrency: 1, supervised: true, tickets: { 'F-2': { key: 'F-2', state: 'running', lane: 'A', added_at: minsAgo(60) } } }));
const fQueue = () => JSON.parse(readFileSync(fq, 'utf8'));
const omegaList = here('list', 'omega').out.split('\n');
t('DS-380 a parked ticket offers move, naming the running batch and its base', omegaList.some((l) => l.startsWith('omega M-1 parked') && l.includes('move (move <batch> takes it out of this batch and queues it in another, its next worker on that base: F-1 (on feat/f))')), true);
const m1Added = queueOf('omega').tickets['M-1'].added_at;
const m1 = N.record({ word: 'omega', ticket: 'M-1', action: 'move', text: 'F-1' });
const mv1 = fQueue().tickets['M-1'];
t('DS-380 AC1 the ticket is out of the first queue and queued in the feature batch', `${m1.ok} ${'M-1' in queueOf('omega').tickets} ${mv1?.state} ${mv1?.moved_from?.base}`, 'true false triaged main');
t('the moved ticket keeps when it was first added, which its calls\' usage lines name', JSON.stringify(mv1?.moved_from?.admitted), JSON.stringify([m1Added]));
t('DS-380 AC1 its triage record goes with it, so the feature batch admits it', existsSync(join(fs, 'triage', 'M-1.json')), true);
t('DS-380 AC1 its next worker starts on the feature branch: the stale worktree and branch cut from main are gone', `${/its next worker starts on feat\/f\. Its worktree .*M-1, cut from main with no work of its own, was removed/.test(m1.line)} ${existsSync(wt('M-1'))} ${og('show-ref', '--verify', '--quiet', 'refs/heads/fix/M-1').status}`, 'true false 1');
const m2 = N.record({ word: 'omega', ticket: 'M-2', action: 'move', text: 'omega:F-1' });
t('DS-380 a worktree holding its own commits is never removed, and nothing moves', `${m2.ok} ${/holds work cut from main \(1 commit\(s\) not on origin\/main\)/.test(m2.line)} ${existsSync(wt('M-2'))} ${'M-2' in queueOf('omega').tickets} ${'M-2' in fQueue().tickets}`, 'false true true true false');
const m3 = N.record({ word: 'omega', ticket: 'M-3', action: 'move', text: 'G-9' });
t('DS-380 AC2 a move naming a batch that is not running is refused, naming those that are', `${m3.ok} ${m3.line}`, 'false omega M-3: G-9 is not a batch running in omega beside this one, so nothing was moved. The batches running are F-1 (on feat/f).');
t('DS-380 AC2 and nothing moved', `${'M-3' in queueOf('omega').tickets} ${'M-3' in fQueue().tickets}`, 'true false');
// A feature batch whose spine is not done holds a ticket moved into it behind that spine. M-4 also
// merges only after the person's step OPS-4, which goes with it.
writeFileSync(fq, JSON.stringify({ ...fQueue(), feature: true, spine: 'F-2' }));
const omegaQ = join(env.DESK_HOME, 'repos', 'acme__omega', 'queue.json');
const oq4 = queueOf('omega'); oq4.tickets['M-4'].merge_after = 'OPS-4'; writeFileSync(omegaQ, JSON.stringify(oq4));
const m4 = N.record({ word: 'omega', ticket: 'M-4', action: 'move', text: 'F-1' });
const mv4 = fQueue().tickets['M-4'];
t('DS-380 a ticket moved into a feature batch waits behind its unfinished spine', `${m4.ok} ${mv4?.state} ${mv4?.held_by}`, 'true parked F-2');
t('DS-407 a ticket moved to another batch keeps its merge hold on the person\'s step', mv4?.merge_after, 'OPS-4');
// New files nobody committed are work too: the worktree stays, and nothing moves.
og('worktree', 'add', '-q', '-b', 'fix/M-5', wt('M-5'), 'main');
writeFileSync(join(wt('M-5'), 'new.js'), 'work\n');
const m5 = N.record({ word: 'omega', ticket: 'M-5', action: 'move', text: 'F-1' });
t('DS-380 a worktree holding untracked files is never removed, and nothing moves', `${m5.ok} ${/holds work cut from main \(uncommitted changes or untracked files\)/.test(m5.line)} ${existsSync(join(wt('M-5'), 'new.js'))} ${'M-5' in queueOf('omega').tickets} ${'M-5' in fQueue().tickets}`, 'false true true true false');

// ---- DS-425: the decider moves an answered park into the batch its answer names, through needs-you's move
if (PART === 1) {
  const D = await import('../desk/bin/decider.mjs');
  const oState = join(env.HOME, '.desk-autopilot', 'acme__omega');
  const BASE_Q = 'M-8 needs src/feature.js, which is only on the feat/f base: which base should it build on?';
  const oq = queueOf('omega');
  oq.tickets['M-8'] = { key: 'M-8', added_at: minsAgo(600), ...parked('A', 5, BASE_Q) };
  oq.tickets['M-9'] = { key: 'M-9', added_at: minsAgo(600), ...parked('A', 4, 'M-9 needs the file on the feature base too') };
  oq.tickets['M-10'] = { key: 'M-10', added_at: minsAgo(600), ...parked('A', 3, 'which fixture for tests/m10.js?') };
  writeFileSync(omegaQ, JSON.stringify(oq));
  for (const k of ['M-8', 'M-9']) writeFileSync(join(oState, 'triage', `${k}.json`), JSON.stringify({ ticket: k, epic: null, lane: 'A', size: 'S' }));
  // As the supervisor finds them, in the standing batch's environment.
  const targets = D.runningBatches(BIN, { cwd: omegaRoot, env: { ...process.env, DESK_REPO_DIR: omegaRoot, DESK_REPO_ROOT: omegaRoot, DESK_QUEUE: omegaQ, DESK_AUTOPILOT_STATE: oState } });
  t('DS-425 the decider is given the batches running beside its own', JSON.stringify(targets), JSON.stringify([{ name: 'F-1', base: 'feat/f', word: 'F-1' }]));
  const answer = (item, text) => ({ ...item, answers: [{ at: minsAgo(1), text }] });
  const its = D.deciderItems({ parked: ['M-8', 'M-9', 'M-10'].map((key) => ({ key, question: queueOf('omega').tickets[key].park.question })) }, queueOf('omega'));
  const [i8, i9, i10] = its;
  const prompt = D.deciderPrompt({ slug: 'acme__omega', report: '', items: [answer(i8, 'run it in batch F-1'), i9], rules: '', bin: BIN, targets });
  const moveCmd = `node ${join(BIN, 'needs-you.mjs')} move`;
  t('DS-425 AC1 the prompt says to move an answer naming another batch, not requeue it, and names the batches running',
    `${prompt.includes(`${moveCmd} acme__omega <TICKET> <batch>`)} ${prompt.includes('The batches running beside this one: F-1 (on feat/f)')} ${prompt.includes('move it there instead (a requeue would respawn it here, on this base)')}`, 'true true true');
  const allow = D.deciderSettings({ bin: BIN, state: oState }).permissions.allow;
  t('DS-425 AC1 the decider may run needs-you\'s move and no other needs-you action', JSON.stringify(allow.filter((a) => a.includes('needs-you.mjs'))), JSON.stringify([`Bash(${moveCmd}:*)`]));
  t('DS-514 AC4 the decider cannot record an answer, so no grant comes from it', allow.filter((a) => a.includes('answer.mjs')).length, 0);
  // What the decider runs for M-8's answer, as its allow rule lets it.
  const run = (...a) => spawnSync(process.execPath, [join(BIN, 'needs-you.mjs'), 'move', ...a], { encoding: 'utf8', env: process.env, cwd: T });
  const mv8 = run('acme__omega', 'M-8', 'F-1');
  const o8 = D.outcome({ items: [i8], targets }, { cost: 0, settled: { [i8.id]: 'moved M-8 to batch F-1' } }, queueOf('omega'));
  t('DS-425 AC1 the ticket is moved to the feature batch and not requeued in the main batch',
    `${mv8.status} ${'M-8' in queueOf('omega').tickets} ${'M-8' in fQueue().tickets} ${fQueue().tickets['M-8']?.moved_from?.base}`, '0 false true main');
  t('DS-425 AC1 the decider\'s move counts as settled', `${o8.settled.map((x) => x.item.ticket).join()} ${o8.handed.length}`, 'M-8 0');
  // M-9's answer names a batch that is not running: the move is refused, and the decider hands it on with that.
  const mv9 = run('acme__omega', 'M-9', 'G-9');
  const o9 = D.outcome({ items: [i9], targets }, { cost: 0, handed: { [i9.id]: mv9.stdout.trim() } }, queueOf('omega'));
  t('DS-425 AC2 a move naming a batch that is not running is refused, and M-9 stays parked here',
    `${mv9.status} ${queueOf('omega').tickets['M-9']?.state} ${'M-9' in fQueue().tickets}`, '11 parked false');
  t('DS-425 AC2 its hand-on lists the batches that are running', o9.handed[0]?.why, 'omega M-9: G-9 is not a batch running in omega beside this one, so nothing was moved. The batches running are F-1 (on feat/f).; move <batch> takes it out of this batch and queues it in another, its next worker on that base: F-1 (on feat/f)');
  // Unanswered and handed on: a park about the ticket's base offers the move; one about anything else does not.
  const o3 = D.outcome({ items: [i8, i10], targets }, { cost: 0, handed: { [i8.id]: 'a call on the base only the person makes', [i10.id]: 'a product call' } }, oq);
  t('DS-425 AC3 a park asking to change the base is handed on offering move <batch> with the running batches', o3.handed[0]?.why, 'a call on the base only the person makes; move <batch> takes it out of this batch and queues it in another, its next worker on that base: F-1 (on feat/f)');
  t('DS-425 AC3 a park about something else offers no move', o3.handed[1]?.why, 'a product call');
  // Taken back out, so the omega lists below read as before.
  const oqb = queueOf('omega'); delete oqb.tickets['M-9']; delete oqb.tickets['M-10']; writeFileSync(omegaQ, JSON.stringify(oqb));
}
// ---- A put-off item comes back once it offers an action it did not offer when put off.
const omegaState = join(env.HOME, '.desk-autopilot', 'acme__omega');
// M-3 put off offering resume and not-now; M-2 by answer.mjs before entries recorded actions, so with
// none; M-5 since, with none either, as an entry whose item no batch listed when it was put off.
NN.addPutOff(NN.putOffEntry({ question: 'this one too', ticket: 'M-3', inputs: {}, actions: ['resume', 'not-now'] }), omegaState);
NN.addPutOff(NN.putOffEntry({ question: 'the file is on the feature branch', ticket: 'M-2', inputs: {}, at: '2026-10-31T16:54:00.000Z', days: 3650 }), omegaState);
NN.addPutOff(NN.putOffEntry({ question: 'and this one', ticket: 'M-5', inputs: {} }), omegaState);
const omega = () => Object.fromEntries(N.collect({ word: 'omega' }).items.map((i) => [i.t.key, i]));
t('DS-401 AC1 an item put off offering resume and not-now is listed again once it offers move, saying so',
  /^this one too \(Changed since it was put off on \d{4}-\d\d-\d\d: actions resume, not-now → resume, drop, not-now, move\.\)$/.test(omega()['M-3']?.need ?? ''), true);
t('DS-401 AC1 a put-off from before entries recorded actions (KAN-1291) is listed again once, saying so',
  /\(Changed since it was put off on \d{4}-\d\d-\d\d: actions \(not recorded\) → resume, drop, not-now, move\.\)$/.test(omega()['M-2']?.need ?? ''), true);
t('DS-401 AC1 desk-q counts them as needing you', N.needsCount(loadRepos().find((r) => r.name === 'omega')).rows.some((x) => x.t.key === 'M-3'), true);
t('DS-401 AC4 a put-off written since with no actions stays put off in the list and in desk-q\'s count',
  `${'M-5' in omega()} ${N.needsCount(loadRepos().find((r) => r.name === 'omega')).rows.some((x) => x.t.key === 'M-5')}`, 'false false');
N.record({ word: 'omega', ticket: 'M-3', action: 'not-now' });
N.record({ word: 'omega', ticket: 'M-2', action: 'not-now' });
const m3Entry = NN.readRegister(omegaState).entries.get(NN.entryKey({ ticket: 'M-3', question: 'this one too' }));
t('DS-401 a park put off again records the actions it offers', m3Entry?.actions?.join(), 'resume,drop,not-now,move');
t('DS-401 the actions are no input: the pass and the digest read the park as put off', NN.lookup(NN.readRegister(omegaState), { ticket: 'M-3', question: 'this one too', inputs: {} }).status, 'put_off');
t('DS-401 AC4 with its question, inputs and actions unchanged, it stays put off, on this run and a later one',
  `${'M-3' in omega()} ${'M-2' in omega()} ${N.collect({ word: 'omega', repos: loadRepos(NOW + 86400000) }).items.some((i) => ['M-2', 'M-3'].includes(i.t.key))}`, 'false false false');
// A park put off straight through answer.mjs (the orchestrator, the digest) or not-now.mjs add records
// its item's actions too, so one it gains brings it back as M-3 came back.
const oq = queueOf('omega');
oq.tickets['M-6'] = { key: 'M-6', ...parked('A', 7, 'which copy for M-6?') };
oq.tickets['M-7'] = { key: 'M-7', ...parked('A', 6, 'which copy for M-7?') };
writeFileSync(omegaQ, JSON.stringify(oq));
const runIn = (script, ...args) => spawnSync(process.execPath, [join(REAL_BIN, script), ...args], { encoding: 'utf8', cwd: T, env: { ...process.env, DESK_AUTOPILOT_STATE: omegaState, DESK_QUEUE: omegaQ } });
const ans6 = runIn('answer.mjs', 'M-6', 'not now');
const entryOf = (ticket, q) => NN.readRegister(omegaState).entries.get(NN.entryKey({ ticket, question: q }));
t('DS-401 AC1 a park put off through answer.mjs records the actions it offers', `${ans6.status} ${entryOf('M-6', 'which copy for M-6?')?.actions?.join()}`, '0 resume,drop,not-now,move');
const add7 = runIn('not-now.mjs', 'add', 'M-7', 'which copy for M-7?');
t('DS-401 AC1 a park put off through not-now.mjs add records them too', `${add7.status} ${entryOf('M-7', 'which copy for M-7?')?.actions?.join()}`, '0 resume,drop,not-now,move');
t('DS-401 AC4 and both stay put off', `${'M-6' in omega()} ${'M-7' in omega()}`, 'false false');
NN.addPutOff(NN.putOffEntry({ question: 'this one too', ticket: 'M-3', inputs: {}, actions: ['resume', 'not-now'] }), omegaState);
runIn('not-now.mjs', 'add', 'M-3', 'some other question');
t('DS-401 a put-off of another question never stamps the item\'s own older entry, which still comes back', `${entryOf('M-3', 'this one too')?.actions?.join()} ${'M-3' in omega()}`, 'resume,not-now true');
// ---- DS-390: an approved force-push becomes a one-off grant on the ticket; a step no worker is ever
// allowed is a session item, never a requeue.
const grWt = join(T, 'grantee-wt');
spawnSync('git', ['init', '-q', '-b', 'main', grWt]);
spawnSync('git', ['-C', grWt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
const leaseSha = spawnSync('git', ['-C', grWt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
spawnSync('git', ['-C', grWt, 'update-ref', 'refs/remotes/origin/fix/GR-1', leaseSha]);
// KAN-636 round 6, in the shape it parked.
const KAN636 = 'Rebased onto origin/main to clear the conflict; the branch is already on origin, so it needs `git push --force-with-lease origin fix/GR-1`, which my settings deny (§3 git-force-with-lease is ask). Approve the force-push?';
const AWS = 'Reading the voicepa-ci account needs the aws CLI, which is refused by my worker settings. Can you read it?';
put('grantee', { port: 5300, beat: 1, supervised: true, tickets: {
  'GR-1': { ...parked('A', 30, KAN636), park: { ...parked('A', 30, KAN636).park, inputs: { lease: leaseSha } }, branch: 'fix/GR-1', worktree: grWt },
  'GR-2': { ...parked('A', 20, KAN636), park: { ...parked('A', 20, KAN636).park, inputs: { lease: leaseSha } }, branch: 'fix/GR-1', worktree: grWt },
  'GR-3': parked('B', 10, AWS),
} });
const BS = await import('../desk/bin/batch-state.mjs');
t('DS-390 the KAN-636 round 6 park names a force-push a grant covers', JSON.stringify(BS.refusedStep(KAN636)), '{"step":"force-push","grantable":true}');
t('DS-390 a park needing curl and aws ssm names a step no worker is allowed', BS.neverStep('needs curl + aws ssm to read the parameter'), 'aws');
t('DS-390 a park that only mentions aws in passing is not a session park', BS.neverStep('Should the copy say AWS or Amazon Web Services?'), null);
t('DS-390 approvals: a yes approves, a no, not or wait does not', ['Yes, force-push it', 'approved', 'no, merge instead', 'yes but wait for CI', 'Use the short copy'].map(BS.approves).join(), 'true,true,false,false,false');
t('DS-390 approvals: an answer that opens with a yes and asks for something else approves nothing',
  ['Sure, merge origin/main instead', 'OK, merge instead', 'Go with a merge instead.', 'Fine, use merge', 'Yes, read it yourself'].map(BS.approves).join(), 'false,false,false,false,false');
t('DS-390 approvals: a bare yes, with or without naming the push', ['ok', 'Yes.', 'Approved, go ahead!', 'yes please', 'Force-push it'].map(BS.approves).join(), 'true,true,true,true,true');
t('DS-390 a question that only says need near aws is not a session park', [BS.neverStep('Which AWS region does the new bucket need: eu-west-1 or eu-west-2?'), BS.neverStep('The env var needs reading from SSM in prod; what is the parameter name?')].join(), ',');
t('DS-390 a refused write under an absolute .claude/ path is a session park', [BS.neverStep('Writing /repo/.claude/desk-ticket-X.json was denied'), BS.neverStep('Writing ~/.claude/rules/x.md is refused')].join(), '.claude/ write,.claude/ write');
const gr1 = N.record({ word: 'grantee', ticket: 'GR-1', action: 'resume', text: 'Yes, force-push it' });
const grT1 = queueOf('grantee').tickets['GR-1'];
t('DS-390 AC1 an approving answer records a grant for that branch and lease SHA, and requeues it',
  `${gr1.ok} ${grT1.state} ${grT1.grant?.step} ${grT1.grant?.branch} ${grT1.grant?.lease === leaseSha}`, 'true triaged force-push fix/GR-1 true');
const grEnv = { ...process.env, DESK_AUTOPILOT_STATE: join(env.HOME, '.desk-autopilot', 'acme__grantee'), DESK_QUEUE: join(env.DESK_HOME, 'repos', 'acme__grantee', 'queue.json') };
const grLater = spawnSync(process.execPath, [join(REAL_BIN, 'answer.mjs'), 'GR-1', 'Sure, merge origin/main instead'], { encoding: 'utf8', env: grEnv });
t('DS-390 AC5 a later answer that approves nothing withdraws an earlier grant', `${grLater.status} ${queueOf('grantee').tickets['GR-1'].grant ?? null} ${/grant is withdrawn/.test(grLater.stdout)}`, '0 null true');
const gr2 = N.record({ word: 'grantee', ticket: 'GR-2', action: 'resume', text: 'Use the short copy instead' });
const grT2 = queueOf('grantee').tickets['GR-2'];
t('DS-390 AC5 an answer that approves nothing records no grant', `${gr2.ok} ${grT2.state} ${grT2.grant ?? null}`, 'true triaged null');
const grI3 = N.collect({ word: 'grantee' }).items.find((i) => i.t.key === 'GR-3');
t('DS-390 AC3 a park on a step no worker is allowed is a session item, offering open, done, drop and not-now, never resume',
  `${grI3?.kind} ${grI3?.actions.map((a) => a[0]).join()} ${grI3?.actions[0][1]}`, "session open,done,drop,not-now a worker can't run aws commands, so it needs a person");
const gr3 = N.record({ word: 'grantee', ticket: 'GR-3', action: 'resume', text: 'Yes, read it yourself' });
t('DS-390 AC3 an answer approving it is not requeued to a worker', `${gr3.ok} ${queueOf('grantee').tickets['GR-3'].state} ${queueOf('grantee').tickets['GR-3'].grant ?? null}`, 'false parked null');
t('DS-390 AC3 open names the session and says why', /not requeued \(a step no worker is allowed\).*\/desk-ticket GR-3/.test(N.record({ word: 'grantee', ticket: 'GR-3', action: 'open' }).line), true);
// DS-1168: a resume on a park the ask gate asked on, waiting on a host action a pass runs, releases its
// gate (queue.mjs gate-yes) and leaves it parked for the pass; a requeue would only park on it again.
const GATED = 'AUTOPILOT_PARK: host action gateway-broker {"model": "m"}';
put('gated', { port: 5310, beat: 1, supervised: true, tickets: {
  'GY-1': { ...parked('A', 30, GATED), park: { ...parked('A', 30, GATED).park, clears_when: { kind: 'host-action', handler: 'gateway-broker', head: 'abc' }, gate: { mode: 'on', asked: true, why: 'a purchase is always asked', cls: 'purchase' } } },
} });
const gy1 = N.record({ word: 'gated', ticket: 'GY-1', action: 'resume', text: 'yes, run it' });
const gyT = queueOf('gated').tickets['GY-1'];
t('DS-1168 resume on an asked host-action park releases its gate and leaves it parked for the pass, never requeued',
  `${gy1.ok} ${gyT.state} ${gyT.park?.gate?.asked} ${gyT.park?.clears_when?.kind} ${/ask gate released/.test(gy1.line)}`, 'true parked false host-action true');
const BSg = BS.grantFor({ t: { state: 'parked', branch: 'fix/GR-9', park: { question: KAN636, inputs: { lease: 'a'.repeat(40) } } }, text: 'ok' });
t('DS-390 a lease the park names wins over the worktree read', BSg.grant?.lease, 'a'.repeat(40));
t('DS-390 --approve grants with an answer that does not open with a yes', BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: KAN636, inputs: { lease: 'b'.repeat(40) } } }, text: 'Push it over abc', approve: true }).grant?.lease, 'b'.repeat(40));
t('DS-390 no lease named: no grant, saying why', /no lease SHA/.test(BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: KAN636 } }, text: 'yes' }).why), true);
// DS-496 AC2: only a grant whose park named the SHA lets a pass make the lease push unattended.
const a40 = 'a'.repeat(40), b40 = 'b'.repeat(40);
t('DS-496 a park naming the lease in its inputs gives a pinned grant', BSg.grant?.pinned, true);
t('DS-496 and one naming the exact push in its question',
  BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: `GitHub refused git push --force-with-lease=b:${b40} origin b, force-push refused` } }, text: 'yes' }).grant?.pinned, true);
t('DS-514 AC1 a yes to a park naming no SHA grants nothing, whatever origin holds', BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: KAN636 } }, text: 'yes' }).grant ?? null, null);
t('DS-514 a lease in the question for another branch is not named for this one', BS.namedLease({ question: `needs git push --force-with-lease=c:${b40} origin c` }, 'b'), null);
t('DS-514 AC3 asking for a force-push, from a refusal, a command or an approval',
  [KAN636, 'GitHub refused the force-push of feat/x with a 5xx', 'Needs `git push --force-with-lease origin b`.', 'May I force-push this branch?', 'Rebasing would also need a force-with-lease push, which config §3 git-force-with-lease does not grant', 'Should I force-push this branch?', 'Force-push feat/x?', 'Force-push of feat/x. Please approve.', 'Can I force-push without losing the remote changes?', 'Rebased instead of merging, so the branch needs a force-push. Approve?'].map(BS.asksForcePush).join(), Array(10).fill('true').join());
t('DS-514 AC3 a park that only mentions a force-push is not asking for one',
  ['should I merge rather than force-push?', 'Should I force-push or merge?', 'I merged instead of a force-push, since §3 git-force-with-lease is ask.', 'Needs a product call; git-force-with-lease is not yes.', 'Which copy?', 'force-push is not allowed, so I merged instead.', 'No force-push needed; which copy should the banner use?', 'My force-push was refused, so I merged the base in. Which copy?', 'The force-push was denied, so I merged origin/main. Which copy should the banner use?', 'Is a force-push needed or merge?'].map(BS.asksForcePush).join(), Array(10).fill('false').join());
t('DS-514 AC3 a yes to a park that only mentions a force-push grants nothing, even naming a SHA', BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: 'should I merge rather than force-push?', inputs: { lease: a40 } } }, text: 'yes' }).grant ?? null, null);
t('DS-514 a lease in the inputs that differs from the one the question names is no lease', BS.namedLease({ question: `needs git push --force-with-lease=b:${b40} origin b`, inputs: { lease: a40 } }, 'b'), null);
t('DS-514 a question naming two different leases for its branch is no lease; the same one twice is', [BS.namedLease({ question: `was --force-with-lease=b:${a40} now --force-with-lease=b:${b40}` }, 'b'), BS.namedLease({ question: `--force-with-lease=b:${a40} and --force-with-lease=b:${a40}` }, 'b')].join(), `,${a40}`);
t('DS-514 AC1 the refused worker is told why, the round after and no later',
  [BS.leaseRefusedBrief({ branch: 'b', lease_refused: { question: 'q1' }, prev_park: { question: 'q1' } })?.includes('--force-with-lease=b:<sha> origin b'), BS.leaseRefusedBrief({ branch: 'b', lease_refused: { question: 'q1' }, prev_park: { question: 'q2' } })].join(), 'true,');
t('DS-514 AC1 unnamedForcePush: asked with no SHA; not with one in inputs or question; not a mention',
  [BS.unnamedForcePush({ question: KAN636 }, 'b'), BS.unnamedForcePush({ question: KAN636, inputs: { lease: a40 } }, 'b'), BS.unnamedForcePush({ question: `${KAN636} --force-with-lease=b:${b40}` }, 'b'), BS.unnamedForcePush({ question: 'should I merge rather than force-push?' }, 'b')].join(), 'true,false,false,false');
const RA = await import('../desk/bin/recoveries.mjs');
t('DS-514 AC4 a pass answering with a recommended option approves nothing, even one that says yes', BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: KAN636, inputs: { lease: a40 } } }, text: RA.recommendedAnswer({ chose: 'yes', category: 'engineering' }) }).why, 'the answer approves nothing');
const unpinned = { step: 'force-push', branch: 'b', lease: b40 };
// DS-496 AC2: a lease park's clears-when names its SHA, which the pass keeps on its inputs, so its grant is pinned.
const leased = BS.withLeaseInput({ step: 'push' }, { kind: 'push-ok', branch: 'b', lease: a40 });
t('DS-496 withLeaseInput: a lease push condition adds its SHA to inputs naming none', JSON.stringify(leased), JSON.stringify({ step: 'push', lease: a40 }));
t('DS-496 withLeaseInput: the inputs\' own lease, a plain push, a short SHA and none are left as they are',
  [BS.withLeaseInput({ lease: b40 }, { kind: 'push-ok', branch: 'b', lease: a40 }).lease, JSON.stringify(BS.withLeaseInput({}, { kind: 'push-ok', branch: 'b' })),
    JSON.stringify(BS.withLeaseInput({}, { kind: 'push-ok', branch: 'b', lease: 'abc' })), JSON.stringify(BS.withLeaseInput(undefined, { kind: 'none' }))].join(' '), `${b40} {} {} {}`);
const leasedGrant = BS.grantFor({ t: { state: 'parked', branch: 'b', park: { question: KAN636, inputs: leased, clears_when: { kind: 'none' } } }, text: 'yes' }).grant;
t('DS-496 AC2 a yes to that park, its condition since cleared, is a pinned grant the pass may push',
  `${leasedGrant?.lease === a40} ${leasedGrant?.pinned} ${BS.passLeaseGrant(leasedGrant, { kind: 'push-ok', branch: 'b', lease: a40 })}`, 'true true true');
t('DS-496 passLeaseGrant: a pinned grant for that branch and SHA', BS.passLeaseGrant({ step: 'force-push', branch: 'b', lease: a40, pinned: true }, { kind: 'push-ok', branch: 'b', lease: a40 }), true);
t('DS-496 passLeaseGrant: not unpinned, another SHA or another branch',
  [BS.passLeaseGrant(unpinned, { branch: 'b', lease: b40 }), BS.passLeaseGrant({ step: 'force-push', branch: 'b', lease: a40, pinned: true }, { branch: 'b', lease: b40 }),
    BS.passLeaseGrant({ step: 'force-push', branch: 'b', lease: a40, pinned: true }, { branch: 'c', lease: a40 }), BS.passLeaseGrant(null, { branch: 'b', lease: a40 })].join(' '), 'false false false false');

// ---- DS-389 AC3: tickets parked on one §3 row the config lacks are one repo item; done requeues them once it is set
put('nu', { port: 5300, beat: 1, supervised: true, tickets: {
  'N-1': parked('A', 40, 'CONFIG_DENIED: worker-web-read (unset): the ticket needs the published rate; look it up for me'),
  'N-2': parked('A', 30, 'needs worker-web-read to read the vendor terms page'),
  'N-3': parked('A', 20, 'Which copy?'),
  'N-4': parked('A', 10, 'pr-ready is set, so this is an ordinary park'),
  'N-5': parked('A', 5, 'CONFIG_DENIED: ci-rerun (no): the row is TODO, which /desk-update cannot ask'),
} });
{ const c = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__nu', 'config.md'); writeFileSync(c, readFileSync(c, 'utf8').replace(/(\| `pr-merge-green` [^\n]*\n)/, '$1| `ci-rerun` | Re-run CI | `yes` | TODO |\n')); }
const nu = () => N.collect({ word: 'nu' }).items;
t('DS-389 AC3 two parks on one unset row are one item for the repo; the others stay their own', nu().map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'N-3 parked,N-4 parked,N-5 parked,unset:worker-web-read config');
const nuRow = nu().find((i) => i.kind === 'config');
// DS-806 AC1: it says what the row lets workers do, not the row's id.
t('DS-389 AC3 its need names the row and both tickets, and recommends done', `${nuRow?.need.startsWith("2 tickets (N-1 and N-2) parked because nu's desk config does not say whether workers may read web pages, so they can't. Answer it once with /desk-update in ")} ${nuRow?.actions.map((x) => x[0]).join()}`, 'true done,not-now');
t('DS-806 AC2 its done reason is plain words', nuRow?.actions[0][1], 'once you have answered it, done sends all 2 tickets parked on it back to a worker');
t('DS-389 AC3 the list shows it as one line', here('list', 'nu').out.split('\n').filter((l) => l.startsWith('nu unset:worker-web-read config')).length, 1);
const stillUnset = N.record({ word: 'nu', ticket: 'unset:worker-web-read', action: 'done' });
t('DS-389 AC3 done while the row is still unset requeues nothing', `${stillUnset.ok} ${queueOf('nu').tickets['N-1'].state} ${/still not set/.test(stillUnset.line)}`, 'false parked true');
const nuConfig = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__nu', 'config.md');
writeFileSync(nuConfig, readFileSync(nuConfig, 'utf8').replace(/(\| `pr-merge-green` [^\n]*\n)/, '$1| `worker-web-read` | Read the web | `ask` | `yes` |\n'));
const setNow = N.record({ word: 'nu', ticket: 'unset:worker-web-read', action: 'done' });
t('DS-389 AC3 once it is set, done requeues every ticket parked on it, and only those', `${setNow.ok} ${['N-1', 'N-2', 'N-3'].map((k) => queueOf('nu').tickets[k].state).join()}`, 'true triaged,triaged,parked');
t('DS-389 AC3 and the item leaves the list', nu().some((i) => i.kind === 'config'), false);

// DS-1112: an unset row's item holding a ticket, put off with an owner, still needs one when put off again.
put('nuo', { port: 5309, beat: 1, supervised: true, tickets: {
  'N-1': parked('A', 40, 'CONFIG_DENIED: worker-web-read (unset): the ticket needs the published rate; look it up for me'),
  'N-2': parked('A', 30, 'needs worker-web-read to read the vendor terms page'),
  'H-1': { state: 'parked', lane: 'A', held_by: 'N-1', park: { question: 'held by orchestrator: blocked by N-1 — starts once their PRs merge (H-1)' } },
} });
if (PART === 1) {
  const owned = N.record({ word: 'nuo', ticket: 'unset:worker-web-read', action: 'not-now', text: 'Ben Lavender' });
  const again = N.record({ word: 'nuo', ticket: 'unset:worker-web-read', action: 'not-now' });
  const register = readFileSync(NN.notNowPath(loadRepos().find((r) => r.name === 'nuo').stateDir), 'utf8').trim().split('\n');
  t('DS-1112 AC1 an unset row\'s item put off with an owner is refused a second put-off with none, and keeps its owner',
    `${owned.ok} ${again.ok} ${again.line.includes('it holds 1 ticket')} ${register.at(-1).includes('"by":"Ben Lavender"')}`, 'true false true true');
}

// ---- DS-1134: parks on one refused §3 row the config has but not at yes are one item proposing the row
// G-1 and G-2 carry the `none` clears-when harvest stores on a park with no condition (pass/advance.mjs);
// G-2 also names git-push, a row already yes, so it groups under the row it was refused on.
const harvested = (p) => ({ ...p, park: { ...p.park, clears_when: { kind: 'none' } } });
put('gp', { port: 5301, beat: 1, supervised: true, rows: { 'git-push': 'yes', 'worker-local-services': 'no', 'ci-rerun': 'no' }, tickets: {
  'G-1': harvested(parked('A', 40, 'CONFIG_DENIED: worker-local-services (no): I need the typesense service started. Not reached: the PR')),
  'G-2': harvested(parked('A', 30, 'git-push is yes, but worker-local-services is `no`, so I could not start mailpit, awaiting approval')),
  'G-3': parked('A', 20, 'Starting the queue service was refused: it needs worker-local-services'),
  'G-4': parked('A', 10, 'CONFIG_DENIED: ci-rerun (no): rerun the flaky e2e check'),
  'G-5': parked('A', 5, 'Which copy? worker-local-services is not relevant here'),
  'G-6': harvested(parked('A', 3, 'PRODUCTION BROKEN: search is down; CONFIG_DENIED: worker-local-services (no) so I could not start typesense')),
  'G-7': harvested(parked('A', 2, 'CONFIG_DENIED: worker-local-services (no): I need the redis service started')),
} });
const gp = () => N.collect({ word: 'gp' }).items;
// G-7 parks on the same row, but the person puts it off: the list leaves it out before grouping.
const gpOff = N.record({ word: 'gp', ticket: 'G-7', action: 'not-now' });
const CG = await import('../desk/bin/config-gaps.mjs');
const gpRow = () => gp().find((i) => i.gap);
const GP_LINE = '| `worker-local-services` | Let a worker start a §4 Local services entry in the main checkout\'s compose project (`docker compose -f <main checkout>/compose.yaml up -d --no-recreate --no-deps <service>`); stopping, removing or recreating one stays refused | `ask` | `yes` |';
t('DS-1134 AC1 three parks on one refused row are one item; one alone, one only naming the row, or a live outage, stays its own',
  gp().map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'G-4 parked,G-5 parked,G-6 parked,gap:worker-local-services config');
t('DS-1134 AC1 the item lists the three tickets and the exact row proposed',
  `${gpRow()?.need.startsWith("3 tickets (G-1, G-2 and G-3) parked on the same refused step: gp's desk config has §3 worker-local-services at \"no\"")} ${gpRow()?.need.includes(`Proposed row: ${GP_LINE}.`)} ${gpRow()?.actions.map((x) => x[0]).join()}`,
  'true true approve,done,not-now');
t('DS-1134 the signature is the refused §3 row; a step no row unlocks, a force-push, or a row already yes has none',
  JSON.stringify([CG.gapRow('CONFIG_DENIED: worker-local-services (no)', () => 'no'), CG.gapRow('curl was refused; worker-local-services is `no`', () => 'no'),
    CG.gapRow('force-push refused under git-force-with-lease (no)', () => 'no'), CG.gapRow('CONFIG_DENIED: worker-local-services (no)', () => 'yes')]),
  '["worker-local-services",null,null,null]');
t('DS-1134 the signature skips a row the config already has at yes',
  CG.gapRow('git-push is yes, but worker-local-services is `no`', (k) => (k === 'git-push' ? 'yes' : 'no')), 'worker-local-services');
t('DS-1134 the list shows it as one line', here('list', 'gp').out.split('\n').filter((l) => l.startsWith('gp gap:worker-local-services config')).length, 1);

const gpConfig = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__gp', 'config.md');
const gpBefore = readFileSync(gpConfig, 'utf8');
const gpApprove = N.record({ word: 'gp', ticket: 'gap:worker-local-services', action: 'approve' });
const gpQueued = CG.queuedRows('acme__gp');
t('DS-1134 AC3 approve queues the proposed row for the next /desk-setup, naming its tickets',
  `${gpApprove.ok} ${gpQueued.length} ${gpQueued[0]?.row} ${gpQueued[0]?.value} ${gpQueued[0]?.line === GP_LINE} ${gpQueued[0]?.tickets.join()}`, 'true 1 worker-local-services yes true G-1,G-2,G-3');
t('DS-1134 AC3 and the pass writes nothing to the config', readFileSync(gpConfig, 'utf8') === gpBefore, true);
t('DS-1134 AC3 the item then says it is queued, and offers no second approve',
  `${/It is queued for your next \/desk-setup/.test(gpRow()?.need)} ${gpRow()?.actions.map((x) => x[0]).join()}`, 'true done,not-now');
N.record({ word: 'gp', ticket: 'gap:worker-local-services', action: 'approve' });
t('DS-1134 AC3 approving again queues it once', CG.queuedRows('acme__gp').length, 1);
const gpCli = spawnSync(process.execPath, [join(REAL_BIN, 'config-gaps.mjs'), 'queued', 'acme__gp'], { env: process.env, encoding: 'utf8' });
t('DS-1134 desk-setup reads the queue', `${gpCli.status} ${JSON.parse(gpCli.stdout)[0]?.row}`, '0 worker-local-services');
const gpStill = N.record({ word: 'gp', ticket: 'gap:worker-local-services', action: 'done' });
t('DS-1134 AC2 done while the row is still no arms nothing',
  `${gpStill.ok} ${/still "no"/.test(gpStill.line)} ${queueOf('gp').tickets['G-1'].park.clears_when?.kind ?? 'none'}`, 'false true none');
writeFileSync(gpConfig, gpBefore.replace('| `worker-local-services` | worker-local-services | `ask` | `no` |', '| `worker-local-services` | worker-local-services | `ask` | `yes` |'));
const gpDone = N.record({ word: 'gp', ticket: 'gap:worker-local-services', action: 'done' });
const gpCw = ['G-1', 'G-2', 'G-3', 'G-4', 'G-6', 'G-7'].map((k) => JSON.stringify(queueOf('gp').tickets[k].park.clears_when ?? null));
t('DS-1134 AC2 once the row says yes, done arms each of the three to clear on it, and only those, not the outage listed on its own nor one put off',
  `${gpOff.ok} ${gpDone.ok} ${gpCw.join(' ')}`, 'true true {"kind":"row-granted","row":"worker-local-services"} {"kind":"row-granted","row":"worker-local-services"} {"kind":"row-granted","row":"worker-local-services"} null {"kind":"none"} {"kind":"none"}');
t('DS-1134 AC2 and the item leaves the list for the next pass to settle', gp().map((i) => i.t.key).sort().join(), 'G-4,G-5,G-6');
const CW = await import('../desk/bin/clears-when.mjs');
const rowCond = CW.parseClearsWhen('row worker-local-services yes').cond;
t('DS-1134 AC2 the next pass reads the row again: it holds once the config says yes',
  JSON.stringify([CW.checkCond(rowCond, { row: () => 'no' }), CW.checkCond(rowCond, { row: () => 'yes' }), CW.describeCond(rowCond)]),
  '[{"holds":false,"note":"§3 worker-local-services is still no"},{"holds":true},"config §3 worker-local-services reads yes"]');
CG.clearRow('acme__gp', 'worker-local-services');
t('DS-1134 desk-setup clears a row once written', CG.queuedRows('acme__gp').length, 0);

// ---- DS-389 AC7: committed copies of desk's templates the supervisor found behind are one repo item
const nuTemplates = join(env.HOME, '.desk-autopilot', 'acme__nu', 'templates.json');
writeFileSync(nuTemplates, JSON.stringify({ at: minsAgo(5), installed: null, ref: 'origin/main', root: join(T, 'repos', 'nu'), files: [
  { path: '.githooks/pre-push', status: 'CURRENT' },
  { path: 'scripts/desk/pre-push.sh', status: 'BEHIND', base: '4050984aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', base_date: '2026-10-17T10:00:00Z', since: minsAgo(50) },
  { path: '.github/workflows/desk-gate.yml', status: 'EDITED' },
] }));
const nuT = nu().filter((i) => i.kind === 'templates');
t('DS-389 AC7 one item for the repo, naming the behind file and the PR desk-update opens', `${nuT.length} ${nuT[0]?.t.key} ${nuT[0]?.need.startsWith("nu's committed scripts/desk/pre-push.sh is behind desk's template")} ${/opens one PR, off main, that applies the template's changes and keeps this repo's own edits/.test(nuT[0]?.need)}`, '1 templates true true');
t('DS-2107 AC2 and how to merge that PR', nuT[0]?.need.includes('Merge it, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge --repo '), true);
t('DS-389 AC7 it has waited since the copy was first found behind', Math.round((NOW - nuT[0]?.since) / 60000), 50);
// done checks again, here with no committed copy left behind (the fixture repo has none): off the list.
const tDone = N.record({ word: 'nu', ticket: 'templates', action: 'done' });
t('DS-389 AC7 done checks the copies again, and clears once none is behind', `${tDone.ok} ${tDone.line} ${nu().some((i) => i.kind === 'templates')}`, 'true nu templates: no copy is behind on origin/main now, so it is off your list. false');

// ---- issue-1381 AC3: tickets a headless admit parked on claude.ai artifacts no session has read are one repo item
const ART1 = 'https://claude.ai/design/p/art-one';
const ART2 = 'https://claude.ai/public/artifacts/spec-two';
const artPark = (urls) => BS.designPark({ design: { canvases: urls.map((url) => ({ url, saved: null, snapshot: null })) } });
// DS-1291: R-4's design is published on a design ref only, in na's origin: a local repository, so
// reading the design refs reaches no network.
const ART3 = 'https://claude.ai/design/p/art-three';
const naOrigin = join(T, 'na-origin.git');
spawnSync('git', ['init', '-q', '--bare', naOrigin]);
const naPub = join(T, 'na-pub');
mkdirSync(naPub, { recursive: true });
spawnSync('git', ['init', '-q', naPub]);
writeFileSync(join(naPub, 'source.json'), JSON.stringify({ url: ART3, version: '1', kind: 'canvas' }));
spawnSync('git', ['-C', naPub, 'add', '-A']);
spawnSync('git', ['-C', naPub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'design']);
spawnSync('git', ['-C', naPub, 'push', '-q', naOrigin, 'HEAD:refs/desk/designs/R-4']);
put('na', { port: 5400, beat: 1, supervised: true, tickets: {
  'R-1': parked('A', 40, artPark([ART1])),
  'R-2': parked('A', 30, artPark([ART1, ART2])),
  'R-3': parked('A', 20, 'Which copy?'),
  'R-4': parked('A', 10, artPark([ART3])),
} });
spawnSync('git', ['-C', join(T, 'repos', 'na'), 'remote', 'set-url', 'origin', naOrigin]);
// The copies are read through needs-you's own read (READS.copies), which runs git on na's clone: these
// collects are not on the stubs alone, so DS-929 AC1 does not count them.
const na = (copies = NY.READS.copies) => N.collect({ word: 'na', reads: { ...STUB, copies } }).items;
t('DS-1291 AC1 a collect given no copies read takes every artifact as unread',
  na(null).find((i) => i.kind === 'artifacts')?.need.includes(ART3), true);
t('issue-1381 AC3 the tickets parked on unread artifacts are one item; another park stays its own', na().map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'R-3 parked,artifacts artifacts');
const naRow = na().find((i) => i.kind === 'artifacts');
t('issue-1381 AC3 its need lists every artifact with the tickets it holds, and the one admit that reads them all',
  [naRow?.need.startsWith('2 tickets (R-1 and R-2) link 2 claude.ai artifacts no session has read'), naRow?.need.includes(`${ART1} (R-1 and R-2); ${ART2} (R-2)`), naRow?.need.includes('/desk-admit R-1 R-2'), naRow?.actions.map((x) => x[0]).join()].join(), 'true,true,true,done,not-now');
t('DS-1291 AC1 a design published only on a ref is not listed as unsaved; done sends its ticket back',
  `${naRow?.need.includes(ART3)} ${naRow?.need.includes('R-4 has a copy of each artifact now, and done sends it back too')}`, 'false true');
t('issue-1381 AC3 the list shows it as one line', here('list', 'na').out.split('\n').filter((l) => l.startsWith('na artifacts artifacts')).length, 1);
const naState = join(env.HOME, '.desk-autopilot', 'acme__na');
mkdirSync(join(naState, 'designs', 'R-1'), { recursive: true });
writeFileSync(join(naState, 'designs', 'R-1', 'source.json'), JSON.stringify({ url: ART1, version: '1', kind: 'page' }));
const naDone = N.record({ word: 'na', ticket: 'artifacts', action: 'done' });
t('issue-1381 AC3 done requeues each ticket whose artifacts all have a snapshot, and names what is still unread',
  `${naDone.ok} ${['R-1', 'R-2', 'R-3'].map((k) => queueOf('na').tickets[k].state).join()} ${naDone.line.includes(`still no copy of R-2 (${ART2})`)}`, 'false triaged,parked,parked true');
t('DS-1291 AC1 done requeues a ticket whose design is published on a ref', queueOf('na').tickets['R-4'].state, 'triaged');
// A copy saved on the base (desk-design save or propose, merged) counts as a snapshot does.
const naRoot = join(T, 'repos', 'na');
mkdirSync(join(naRoot, 'docs', 'design', 'R-2'), { recursive: true });
writeFileSync(join(naRoot, 'docs', 'design', 'R-2', 'source.json'), JSON.stringify({ url: ART2, version: '1', kind: 'page' }));
spawnSync('git', ['-C', naRoot, 'add', '-A']);
spawnSync('git', ['-C', naRoot, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'spec']);
spawnSync('git', ['-C', naRoot, 'branch', '-M', 'main']);
const naDone2 = N.record({ word: 'na', ticket: 'artifacts', action: 'done' });
t('issue-1381 AC3 done requeues a ticket whose artifact is saved on the base, with no snapshot',
  `${naDone2.ok} ${queueOf('na').tickets['R-2'].state}`, 'true triaged');
// Lane D: a saved canvas is buildable; an unread spec page parks on designPark, which the artifacts item groups.
const laneD = { lane: 'D', design: { ref: 'origin/main', canvases: [{ url: ART1, saved: 'docs/design/R-1/', snapshot: null }], artifacts: [{ url: ART2, saved: null, snapshot: null }] } };
t('issue-1381 AC3 lane D with its canvas saved needs no person; its unread spec page is a design park',
  `${BS.needsPersonLane(laneD)} ${JSON.stringify(BS.designParkUrls(BS.designPark(laneD)))}`, `false ${JSON.stringify([ART2])}`);
// A not-now on the artifacts item is keyed on the need the listing words, copies included: with one
// ticket's design published, the next listing and the queued list still have it put off, and a copy
// landing for the other brings it back.
put('nc', { port: 5410, beat: 1, supervised: true, tickets: { 'R-4': parked('A', 10, artPark([ART3])), 'R-5': parked('A', 20, artPark([ART1])) } });
spawnSync('git', ['-C', join(T, 'repos', 'nc'), 'remote', 'set-url', 'origin', naOrigin]);
const nc = () => N.collect({ word: 'nc', reads: { ...STUB, copies: NY.READS.copies } });
const ncQueued = () => N.queuedText({ word: 'nc', repos: loadRepos(Date.now(), 'nc') });
t('DS-1291 AC1 the artifacts item is on the session-end queued list before it is put off, its published design not worded as unread',
  `${ncQueued().includes(ART1)} ${ncQueued().includes(ART3)} ${ncQueued().includes('R-4 has a copy of each artifact now')}`, 'true false true');
const ncOff = N.record({ word: 'nc', ticket: 'artifacts', action: 'not-now' });
t('DS-1291 a not-now on the artifacts item with a published copy holds on the next listing and the queued list',
  `${ncOff.ok} ${nc().items.some((i) => i.kind === 'artifacts')} ${nc().putOff} ${ncQueued().includes(ART1)}`, 'true false 1 false');
writeFileSync(join(naPub, 'source.json'), JSON.stringify({ url: ART1, version: '1', kind: 'canvas' }));
spawnSync('git', ['-C', naPub, 'add', '-A']);
spawnSync('git', ['-C', naPub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'design R-5']);
spawnSync('git', ['-C', naPub, 'push', '-q', naOrigin, 'HEAD:refs/desk/designs/R-5']);
t('DS-1291 a copy landing since the not-now brings the artifacts item back, saying done sends both',
  /^2 tickets \(R-[45] and R-[45]\) parked on a claude\.ai artifact that now has a copy/.test(nc().items.find((i) => i.kind === 'artifacts')?.need ?? ''), true);

// ---- DS-1170: a browser read or design snapshot is queued for the next interactive session, never pushed;
// a browser write is asked per action, as today
const BR_READ = 'No worker has a browser: open the Zendesk ticket SV-2295 in Chrome and read what the customer asked.';
const BR_WRITE = 'No worker has a browser: click Publish on the help-centre article in Chrome, once you approve.';
t('DS-1170 a park asking for a page read in a browser is a read; one to click or post is a write; one naming no browser is neither',
  [BR_READ, BR_WRITE, 'Use the long copy or the short one?', 'The browser profile needs you to sign in to GitHub again', 'Check the page in Chrome, then save the setting'].map((q) => BS.browserStep(q)).join(),
  'read,write,,write,write');
t('DS-1170 a design snapshot park is a read', BS.browserStep(artPark([ART1])), 'read');
t('DS-1170 AC3 it fails closed: a write in a sentence naming no browser, a setting, a confirmation, or no read word at all is not a read', [
  'Open the Stripe dashboard in Chrome. Click Delete on the old webhook endpoint.',
  'Open the Zendesk article in Chrome. May I publish it?',
  'Open the GitHub settings in Chrome and add the deploy key.',
  'Open Vercel in the browser and set the webhook secret.',
  'Use the browser to confirm the plan upgrade on the billing page.',
  'No worker has a browser, so it needs you.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'write,write,write,write,write,none');
t('DS-1170 AC3 a request opening with a verb that is no read is never a read, and a tail that asks is still read for writes', [
  'Open the Stripe dashboard in Chrome and refund the duplicate charge.',
  'Open the PR in Chrome and close it.',
  'Use the signed-in profile in Chrome to look at the Jira board and mark DS-12 as done.',
  'Open the Stripe dashboard in Chrome. Not reached: the Jira transition, so click Confirm in Chrome.',
  'No worker has a browser: open https://example.com/a.b/c in Chrome and say what it shows.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,write,read');
t('DS-1170 AC3 a request is read whole, not by its first word: a write after a preposition, pronoun, modal or "where you", or "open" making something, is never a read', [
  'No worker has a browser: in Chrome refund the duplicate charge on the Stripe dashboard.',
  'Open the Stripe dashboard in Chrome; it needs refunding.',
  'Open the PR in Chrome; you should close it.',
  'Check the dashboard in Chrome where you refund the charge.',
  'Open the Stripe dashboard in Chrome. Could you refund the duplicate charge?',
  'Open a pull request from the feature branch in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none');
t('DS-1170 AC3 a read verb takes only its own endings, and a write after a connective, an -ing verb or a capital AND is never a read', [
  'Open the DocuSign envelope in Chrome and countersign the contract.',
  'Open the Stripe dashboard in Chrome and seed the staging database.',
  'In Chrome, checkout the cart with the company card.',
  'Open the PR in Chrome before closing it.',
  'Open the Stripe dashboard in Chrome after refunding the duplicate charge.',
  'Check the Stripe dashboard in Chrome before refunding the duplicate charge.',
  'Open the Stripe dashboard in Chrome for a refund of the duplicate charge.',
  'Open the spam account in Chrome and report it.',
  'Open the repo in Chrome and watch it.',
  'Open the Stripe dashboard in Chrome AND refund the duplicate charge.',
  'Open the Stripe dashboard in Chrome TO REFUND the duplicate charge.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,none,none,none,none,none');
t('DS-1170 AC3 a read\'s object is one noun phrase: a dash, "&" or bracket joining an action, a capital verb after "to", a verb with its object, "check … in" or "open two" is never a read', [
  'Open the duplicate charge in Chrome — refund it.',
  'Open the duplicate charge in Chrome & refund it.',
  'Open the duplicate charge in Chrome (refund it if it is a duplicate).',
  'Open the Stripe invoice in Chrome to Void it.',
  'Open the Stripe dashboard in Chrome to Refund the duplicate charge.',
  'Check the guest in on the hotel dashboard in Chrome.',
  'Open the GitHub dashboard in Chrome AND please open two pull requests from the release branches.',
  'Open the Stripe invoice in Chrome, the duplicate one void it.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,none,none');
t('DS-1170 AC3 a copy with a destination, "open" without a definite object, and an arrow joining an action are never a read', [
  'No worker has a browser: copy the webhook secret from the Stripe dashboard to the Vercel environment variables in Chrome.',
  'Copy the Google Drive spreadsheet to the Finance folder in Chrome.',
  'Copy the invoice in Chrome into the Finance folder.',
  'Open the GitHub dashboard in Chrome and open draft pull requests from the release branches.',
  'Open the duplicate charge in Chrome → refund $25.',
  'Open the duplicate charge in Chrome => refund $25.',
  'Open the duplicate charge in Chrome -> refund $25.',
  'Open the duplicate charge in Chrome ~ refund it.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,none,none');
t('DS-1170 AC3 a copy is never a read, and a read\'s object holds only listed words, a verb-noun only as its head', [
  'Copy the Google Drive spreadsheet as Budget-2027 in Chrome.',
  'No worker has a browser: copy the Stripe webhook secret in Chrome as STRIPE_WEBHOOK_SECRET in the Vercel project settings.',
  'Copy the error message from the Sentry issue in Chrome.',
  'Open the pull request from the feature branch in Chrome.',
  'Open the duplicate charge in Chrome↪refund $25.',
  'Open the duplicate charge in Chrome refund $25.',
  'Open the Stripe dashboard in Chrome email customers.',
  'Open the Stripe dashboard email customers in Chrome.',
  'Open the Zendesk ticket in Chrome answer.',
  'Open the Stripe dashboard duplicate charges in Chrome.',
  'Open the Vercel dashboard in Chrome and go live with the latest deployment.',
  'Open https://dashboard.stripe.com/charges/ch_1↪refund in Chrome.',
  'No worker has a browser: https://dashboard.stripe.com/charges/ch_1↪refund in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,none,none,none,none,none,none,none');
t('DS-1170 AC1 "open" with a possessive, a URL or a ticket key is a read, as is a verb-noun heading its phrase', [
  "Open Stripe's dashboard in Chrome and read the last charge.",
  'Open SV-2295 in Chrome and read what the customer asked.',
  'Open https://example.com/a in Chrome and say what it shows.',
  'Read the duplicate charge on the Stripe dashboard in Chrome.',
  'Read the Zendesk help centre article in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'read,read,read,read,read');
t('DS-1170 AC1 "ticket" is no tick, and a place after "to" is no request', [
  'Open the Zendesk ticket in Chrome and read what the customer asked.',
  'No worker has a browser: go to the Stripe dashboard in Chrome and read the last charge.',
  'Use the signed-in profile in Chrome to look at ticket SV-12 and tell me its status.',
  'Untick the box in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'read,read,read,write');
t('DS-1170 AC3 a capture moves money, so it is a write in every form', [
  'In Chrome, capture the Stripe charge.',
  'Open the Stripe dashboard in Chrome and capture the authorised charge.',
  'Capture the Shopify order in Chrome.',
  'No worker has a browser: the charge needs capturing in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'write,write,write,write');
t('DS-1170 AC3 "say" or "tell us" naming a place is a post there, never a read; answering here still is', [
  'Read the Zendesk ticket in Chrome and tell us in Slack what the customer asked.',
  'Read the Zendesk ticket in Chrome and say on the ticket what it shows.',
  'Read the Zendesk ticket in Chrome and tell desk via email what the customer asked.',
  'Read the Zendesk ticket in Chrome and summarise in Slack what the customer asked.',
  'Read the Zendesk ticket in Chrome and show us in Slack what the customer asked.',
  'Read the Zendesk ticket in Chrome and describe on the ticket what it shows.',
  'Read the Zendesk ticket in Chrome and tell us what the customer asked.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,read');
t('DS-1170 AC3 a screenshot, snapshot or render makes a file that goes somewhere, and a read sending its object to a place writes it there: never a read', [
  'Read the Zendesk ticket in Chrome and screenshot it to the Slack thread.',
  'Snapshot the Figma board in Chrome to the Notion page.',
  'Render the Storybook story in Chrome to the Figma board.',
  'Find the Stripe invoice in Chrome to the customer.',
  'Screenshot the Zendesk ticket in Chrome onto the Jira ticket.',
  'Read the Zendesk ticket in Chrome and screenshot it in the Slack thread.',
  'Read the Zendesk ticket in Chrome and screenshot it on the Jira ticket.',
  'Screenshot the Zendesk ticket in Chrome via Slack.',
  'Screenshot the Zendesk ticket in Chrome.',
  'Screenshot the Zendesk ticket in Chrome to DS-1170.',
  'Find the Zendesk ticket in Chrome to DS-1170.',
  'Read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked, on DS-1170.',
  'Read the Zendesk ticket in Chrome and tell us what it shows, via https://hooks.slack.com/x.',
  'Find the Zendesk ticket in Chrome, into DS-1170.',
  'Read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked, on DS-1170 in Chrome.',
  'Read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked, on DS-1170 via the browser.',
  'Read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked, on DS-1170 for the workers.',
  'Read the Zendesk ticket in Chrome and tell us what it shows, via https://hooks.slack.com/x in Chrome.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,none,none,none,none,none,none,none,none,none,none,none,none,none');
t('DS-1170 AC3 a statement stands only before the first read request, never after one', [
  'No worker has a browser: read the Zendesk ticket in Chrome.',
  'Read the Zendesk ticket in Chrome. No worker has a browser.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'read,none');
t('DS-1170 AC3 a read after "to" counts as the first read, and a statement naming a key or URL is a destination wherever it sits', [
  'Use Chrome to read the Zendesk ticket SV-2295 to summarise what the customer asked, on DS-1170 in Chrome.',
  'Use Chrome to read the Zendesk ticket and use Chrome to summarise what the customer asked, on DS-1170 in Chrome.',
  'No worker has a browser to read the Zendesk ticket SV-2295 to summarise what the customer asked, on DS-1170 for the workers.',
  'On DS-1170 in Chrome: read the Zendesk ticket SV-2295 and summarise what the customer asked.',
  'Via https://hooks.slack.com/x in Chrome: read the Zendesk ticket and tell us what it shows.',
  'Use the signed-in profile in Chrome to look at ticket SV-12 and tell me its status.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,read');
t('DS-1170 AC3 a statement says something with a verb, so a piece that is only a place, or names a channel, is where a later request writes', [
  'In #desk: read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked.',
  'In desk: read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked.',
  'In @desk via Chrome: read the Zendesk ticket and tell us what it shows.',
  'No #desk worker has a browser: read the Zendesk ticket in Chrome.',
  'No worker has a browser: read the Zendesk ticket in Chrome and say what the customer asked.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,read');
t('DS-1170 AC3 a statement is one of an exact list of shapes: a place carrying "use" or "using" is still where a later request writes', [
  'In desk using Chrome: read the Zendesk ticket SV-2295 in Chrome and summarise what the customer asked.',
  'On the board in Chrome use: read the Zendesk ticket and say what it shows.',
  'In the Slack thread, use Chrome: read the Zendesk ticket and tell us what it shows.',
  'Using Chrome in desk: read the Zendesk ticket in Chrome and say what the customer asked.',
  'Desk workers use the browser in the Slack thread: read the Zendesk ticket in Chrome.',
  'Workers cannot use the browser: read the Zendesk ticket in Chrome.',
  'Only an interactive session has Chrome: read the Zendesk ticket in Chrome.',
  'Using the signed-in profile in Chrome: read the Zendesk ticket.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none,none,none,read,read,read');
t('DS-1170 AC1 moving to a page, a "to" inside a URL and a read after "to" still read', [
  'Navigate to the Stripe dashboard in Chrome and read the last charge.',
  'Open https://example.com/how-to-read-invoices in Chrome and say what it shows.',
  'Use the signed-in profile in Chrome to look at ticket SV-12 and tell me its status.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'read,read,read');
t('DS-1170 AC3 a request in another script is a word, never trimmed away into a statement', [
  'Read the Stripe dashboard in Chrome and 返金して。',
  'No worker has a browser: 返金して in Chrome.',
  'Read the Stripe dashboard in Chrome, затем верни деньги.',
].map((q) => BS.browserStep(q) ?? 'none').join(), 'none,none,none');
t('DS-1170 the not-reached tail is not read for write words', BS.browserStep('No worker has a browser: read the Zendesk ticket in Chrome and say what the customer asked. Not reached: the PR, post the review comment, the Jira transition.'), 'read');
const laneDGap = { lane: 'D', lane_reason: 'a new screen', design: { ref: 'origin/main', canvases: [{ url: ART1, saved: null, snapshot: null }] } };
t('DS-1170 AC1 a lane D park waiting only on its canvas being saved or snapshotted is a design snapshot; one asking to confirm its lane is not',
  [BS.lanePark(laneDGap), BS.lanePark({ ...laneDGap, lane_challenge: { verdict: 'INCONCLUSIVE' } })].map((q) => BS.browserStep(q) ?? 'none').join(), 'read,none');
put('br', { port: 5500, beat: 1, supervised: true, tickets: {
  'BR-1': parked('A', 40, BR_READ),
  'BR-2': parked('A', 30, BR_WRITE),
  'BR-3': parked('A', 20, artPark([ART1])),
  'BR-4': parked('D', 10, BS.lanePark(laneDGap)),
} });
const brLaneD = N.collect({ word: 'br' }).items.find((i) => i.t.key === 'BR-4');
t('DS-1170 AC1 the lane D canvas park stays a session item, and is queued', `${brLaneD?.kind} ${brLaneD?.queued} ${brLaneD?.need.startsWith('queued for your next interactive session')}`, 'session browser-read true');
const br = () => N.collect({ word: 'br' }).items;
const brRead = br().find((i) => i.t.key === 'BR-1');
t('DS-1170 AC1 a browser read is queued for the next interactive session, its need says so, and resume takes it',
  `${brRead?.queued} ${brRead?.need.startsWith('queued for your next interactive session, a browser read no worker can do: ')} ${brRead?.actions.map((x) => x[0]).join()}`, 'browser-read true resume,drop,not-now');
const brWrite = br().find((i) => i.t.key === 'BR-2');
t('DS-1170 AC3 a browser write is an ordinary park, asked as today', `${brWrite?.kind} ${brWrite?.queued} ${brWrite?.need.startsWith('queued')}`, 'parked undefined false');
t('DS-1170 AC1 the design snapshot park is still the artifacts item, queued too', br().find((i) => i.kind === 'artifacts')?.queued, 'browser-read');
const { openQuestions: brQuestions } = await import('../desk/bin/digest.mjs');
const brState = join(env.HOME, '.desk-autopilot', 'acme__br');
t('DS-1170 AC1 the check-in digest asks only the browser write, so neither read is pushed',
  brQuestions({ slug: 'acme__br', state: brState, queue: join(env.DESK_HOME, 'repos', 'acme__br', 'queue.json') }).map((q) => q.ticket).join(), 'BR-2');
const brLeft = N.queuedText({ word: 'br', repos: loadRepos(Date.now(), 'br') });
t('DS-1170 AC2 the queued items no session took are listed, the write not among them',
  [brLeft.split('\n')[0], brLeft.includes('- br BR-1: queued for your next interactive session'), brLeft.includes('- br artifacts: A ticket (BR-3)'), brLeft.includes('- br BR-4: queued for your next interactive session'), brLeft.includes('BR-2')].join('|'),
  'desk: 3 items queued for an interactive session were not taken in this one, so they wait for the next; /desk-needs-you lists them:|true|true|true|false');
t('DS-1170 AC2 the queued command lists them end to end', cli('queued', 'br').out.split('\n')[0].startsWith('desk: 3 items queued'), true);
t('DS-1170 AC2 with nothing queued it prints nothing', cli('queued', 'beta').out, '');

// ---- DS-577 AC8: the repo's failing reviewer check is one item, naming every PR the pass holds on it
const rvWhy = 'the review gate counts agent-pullbot; desk posts verdicts as bigbenjoman';
const gated = (pr) => redPr(pr, { gate_hold: { item: 'health:acme__rv:reviewer', head: `h${pr}`, why: rvWhy, at: minsAgo(30 + pr - 300) } });
put('rv', { port: 4302, beat: 1, supervised: true, gateReviewers: 'agent-pullbot', tickets: {
  'RV-1': gated(301), 'RV-2': gated(302), 'RV-3': gated(303), 'RV-4': gated(304), 'RV-5': gated(305),
  // Their fix tries are spent, so their red checks need a person (issue-1747 comment 19:52).
  'RV-6': redPr(306, { fix_tries: spentTries }),
  'RV-7': { ...gated(307), fix_tries: spentTries, pr_status: { ...gated(307).pr_status, head: 'h307-moved' } },
} });
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__rv', 'health.json'), JSON.stringify({ at: minsAgo(2), results: {}, failing: [], streak: {},
  reviewer: { ok: false, kind: 'mismatch', gate: ['agent-pullbot'], login: 'bigbenjoman', why: rvWhy, fix: 'set §4 Review account to agent-pullbot with its gh config directory, or add bigbenjoman to the gate\'s reviewer list and to §4 Gate reviewers', told: true } }));
const rv = () => N.collect({ word: 'rv' }).items;
const rvItem = rv().find((i) => i.kind === 'reviewer');
t('DS-577 AC8 one item for the repo, and no per-PR item for the PRs it holds', rv().map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'RV-6 pr,RV-7 pr,reviewer reviewer');
t('DS-577 AC8 its note names the five PRs it holds', rvItem?.note, 'Held on it: PR #301 (RV-1), PR #302 (RV-2), PR #303 (RV-3), PR #304 (RV-4) and PR #305 (RV-5).');
t('DS-577 AC8 its need names both logins and what it holds', `${rvItem?.need.includes(rvWhy)} ${/no PR red only on that gate gets a review or fix try; build workers still start$/.test(rvItem?.need)} ${rvItem?.actions.map((a) => a[0]).join()}`, 'true true done,not-now');
t('DS-577 AC8 desk-q counts it once, beside the PRs it does not hold', N.needsCount(N.collect({ word: 'rv' }).scope[0]).shown, 3);
t('DS-577 AC8 the list shows it as one line', here('list', 'rv').out.split('\n').filter((l) => l.startsWith('rv reviewer reviewer')).length, 1);
const rvDone = N.record({ word: 'rv', ticket: 'reviewer', action: 'done' });
t('DS-577 AC8 done records nothing and says the next pass checks again', `${rvDone.ok} ${/next pass checks the account again/.test(rvDone.line)}`, 'true true');
if (PART === 1) {
  const c = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__rv', 'config.md');
  const was = readFileSync(c, 'utf8');
  writeFileSync(c, was.replace('| Gate reviewers | `agent-pullbot` |', '| Gate reviewers | `any` |'));
  t('DS-577 a failure recorded before Gate reviewers became any lists no item', rv().some((i) => i.kind === 'reviewer'), false);
  writeFileSync(c, was);
}
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__rv', 'health.json'), JSON.stringify({ at: minsAgo(2), results: {}, failing: [], streak: {}, reviewer: { ok: true, gate: ['agent-pullbot'], login: 'agent-pullbot' } }));
t('DS-577 AC4 a passing reviewer check lists no item', rv().some((i) => i.kind === 'reviewer'), false);

// ---- DS-675: the browser profile's login failing is one item for the machine, whatever waits on it
if (PART === 1) {
  const rvState = join(env.HOME, '.desk-autopilot', 'acme__rv');
  const { signinId } = await import('../desk/bin/health.mjs');
  const signinDir = join(env.HOME, '.desk-autopilot', 'health-browser-signin');
  const signinFile = join(signinDir, `${signinId('/p.github-session.json')}.json`);
  mkdirSync(signinDir, { recursive: true });
  const uq = join(env.DESK_HOME, 'upload-queue.json');
  const why = 'the GitHub login in /p.github-session.json expired at 2026-11-16T08:00:00.000Z';
  const stall = `health: browser profile failed: ${why} — fix: node ~/.claude/desk/bin/github-signin.mjs, in a terminal on this machine's screen; every repo's screenshot uploads with that login wait in the machine's upload queue until it passes, and new workers still start`;
  const { openQuestions } = await import('../desk/bin/digest.mjs');
  const rvBatch = () => N.collect({ word: 'rv' }).scope[0];
  const alphaBatch = () => N.collect({ word: 'alpha' }).scope[0];
  const [rvBefore, alphaBefore] = [N.needsCount(rvBatch()).shown, N.needsCount(alphaBatch()).shown];
  writeFileSync(signinFile, JSON.stringify({ at: minsAgo(20), why, state: rvState, slug: 'acme__rv', file: '/p.github-session.json' }));
  writeFileSync(uq, JSON.stringify({ jobs: [{ repo: 'acme/rv', pr: 301, key: 'RV-1', profile: '/p' }, { repo: 'acme/rv', pr: 302, key: 'RV-2' }, { repo: 'acme/alpha', pr: 9, key: 'A-9', profile: '/p' }, { repo: 'acme/beta', pr: 4, key: 'B-4', profile: '/own' }] }));
  writeFileSync(join(rvState, 'handed.json'), JSON.stringify({ 'wait-x': { id: 'wait-x', ticket: 'health', kind: 'batch', text: stall, why: 'a sign-in', at: minsAgo(20) } }));
  const items = N.collect().items.filter((i) => i.kind === 'browser-signin');
  t('DS-675 AC1 one sign-in item for every repo that waits on it', `${items.length} ${items[0]?.r.slug}`, '1 acme__rv');
  t('DS-675 AC1 it names the sign-in command and every upload waiting', `${items[0]?.need.endsWith('Sign it in, in a terminal on this machine\'s screen: node ~/.claude/desk/bin/github-signin.mjs')} ${items[0]?.note}`, 'true Waiting in the upload queue: acme/rv #301, acme/rv #302 and acme/alpha #9.');
  const xWas = Object.fromEntries(['DESK_PLATFORM', 'DESK_WSL', 'DISPLAY', 'WAYLAND_DISPLAY', 'DESK_X11_DIR'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { DESK_PLATFORM: 'linux', DESK_WSL: '0', DISPLAY: '', WAYLAND_DISPLAY: '', DESK_X11_DIR: join(T, 'no-x') });
  const noX = N.collect().items.find((i) => i.kind === 'browser-signin')?.need ?? '';
  for (const [k, v] of Object.entries(xWas)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t('DS-1541 AC3 with no X display it names the display fix rather than the sign-in', `${noX.endsWith("The sign-in window has no X display (DISPLAY is not set), so first open a terminal on a computer with a screen (not over SSH) and run the sign-in there")} ${noX.includes('github-signin')}`, 'true false');
  t('DS-675 AC1 desk-q counts it once, in the repo whose pass tells it', `${N.needsCount(rvBatch()).shown - rvBefore} ${N.needsCount(alphaBatch()).shown - alphaBefore}`, '1 0');
  t('DS-675 AC1 a repo named that does not tell it lists no sign-in item', N.collect({ word: 'alpha' }).items.some((i) => i.kind === 'browser-signin'), false);
  t('DS-675 AC1 the digest lists the handed sign-in item while it fails', openQuestions({ slug: 'acme__rv', state: rvState, queue: join(env.DESK_HOME, 'repos', 'acme__rv', 'queue.json') }).some((q) => q.text.startsWith(stall)), true);
  t('DS-675 an upload with another login is not named as waiting on it', items[0]?.note.includes('acme/beta'), false);
  t('DS-675 the item is keyed by its login', items[0]?.t.key, `browser-signin:${signinId('/p.github-session.json')}`);
  const done = N.record({ word: 'rv', ticket: items[0]?.t.key, action: 'done' });
  t('DS-675 done records nothing and says the next pass checks again', `${done.ok} ${/next pass checks the login again/.test(done.line)}`, 'true true');
  rmSync(signinFile);
  t('DS-675 AC2 signed in again, the item is gone from needs-you', `${N.collect().items.some((i) => i.kind === 'browser-signin')} ${N.needsCount(rvBatch()).shown - rvBefore}`, 'false 0');
  t('DS-675 AC2 and from the digest, though the slot that handed it has run no pass since', openQuestions({ slug: 'acme__rv', state: rvState, queue: join(env.DESK_HOME, 'repos', 'acme__rv', 'queue.json') }).some((q) => q.text.startsWith(stall)), false);
  rmSync(uq); rmSync(join(rvState, 'handed.json')); rmSync(signinDir, { recursive: true });
}

// ---- DS-790: GitHub's PR page changing pauses the upload queue: one desk item, not one per PR -------
if (PART === 1) {
  const uq = join(env.DESK_HOME, 'upload-queue.json');
  const rvBatch = () => N.collect({ word: 'rv' }).scope[0];
  const alphaBatch = () => N.collect({ word: 'alpha' }).scope[0];
  const [rvBefore, alphaBefore] = [N.needsCount(rvBatch()).shown, N.needsCount(alphaBatch()).shown];
  const why = "GitHub's PR page changed: no comment composer found by role, placeholder or legacy id";
  writeFileSync(uq, JSON.stringify({ jobs: [{ repo: 'acme/rv', pr: 301, key: 'RV-1' }, { repo: 'acme/alpha', pr: 9, key: 'A-9' }],
    page: { at: minsAgo(20), why, repo: 'acme/rv', pr: 301, install: '/desk/releases/aaa/bin' } }));
  const pageOf = (word) => N.collect({ word }).items.filter((i) => i.kind === 'upload-page');
  for (const word of ['rv', 'alpha']) {
    const items = pageOf(word);
    t(`DS-790 AC2 listing ${word}: one item saying the uploader is broken by a GitHub page change, naming how many PRs wait`,
      `${items.length} ${items[0]?.need.startsWith(`desk's screenshot uploader is broken by a GitHub page change (${why}), so no repo's screenshot upload runs and 2 PR(s) wait for their screenshots. `)}`, '1 true');  }
  const all = N.collect().items.filter((i) => i.kind === 'upload-page');
  t('DS-790 AC2 one item for the machine, in the repo whose upload found it, naming every upload waiting', `${all.length} ${all[0]?.r.slug} ${all[0]?.note}`, '1 acme__rv Waiting in the upload queue: acme/rv #301 and acme/alpha #9.');
  t('DS-790 AC2 desk-q counts it once, in that repo', `${N.needsCount(rvBatch()).shown - rvBefore} ${N.needsCount(alphaBatch()).shown - alphaBefore}`, '1 0');
  const done = N.record({ word: 'rv', ticket: 'upload-page', action: 'done' });
  t('DS-790 done records nothing and says an upload after desk is installed again clears it', `${done.ok} ${/once desk is installed again/.test(done.line)}`, 'true true');
  // Put off from the other repo, where it is listed in alpha's batch, it is put off for the machine.
  const off = N.record({ word: 'alpha', ticket: 'upload-page', action: 'not-now' });
  const offFile = join(env.DESK_HOME, 'not-now.jsonl');
  t('DS-790 put off from alpha, it is in the machine\'s register, and off both lists and rv\'s count', `${off.ok} ${off.line.endsWith(`put off (${offFile}).`)} ${pageOf('alpha').length} ${pageOf('rv').length} ${N.needsCount(rvBatch()).shown - rvBefore}`, 'true true 0 0 0');
  rmSync(offFile, { force: true });
  t('DS-790 its put-off cleared, it is listed again', pageOf('alpha').length, 1);
  // The queue holds the repo as the pass's origin spells it, which GitHub does not care about.
  writeFileSync(uq, JSON.stringify({ jobs: [{ repo: 'Acme/RV', pr: 301, key: 'RV-1' }],
    page: { at: minsAgo(20), why, repo: 'Acme/RV', pr: 301, install: '/desk/releases/aaa/bin' } }));
  const cased = N.collect().items.filter((i) => i.kind === 'upload-page');
  t('DS-790 a repo spelled in other case is still its repo: listed and counted there', `${cased.length} ${cased[0]?.r.slug} ${N.needsCount(rvBatch()).shown - rvBefore}`, '1 acme__rv 1');
  writeFileSync(uq, JSON.stringify({ jobs: [], page: null }));
  t('DS-790 AC4 the pause cleared, the item is gone', `${N.collect().items.some((i) => i.kind === 'upload-page')} ${N.needsCount(rvBatch()).shown - rvBefore}`, 'false 0');
  rmSync(uq);
}

// ---- uploads that fail at the upload queue are one item for the repo ---------------------------------
if (PART === 1) {
  const { settleUploadFault } = await import('../desk/bin/upload-queue.mjs');
  const rvState = join(env.HOME, '.desk-autopilot', 'acme__rv');
  const rvBatch = () => N.collect({ word: 'rv' }).scope[0];
  const faults = (word) => N.collect(word ? { word } : {}).items.filter((i) => i.kind === 'upload-fault');
  const before = N.needsCount(rvBatch()).shown;
  const locked = (pid) => `RV-1: image upload to PR #301 did not join the machine's upload queue: the upload queue is locked by pid ${pid} past the 10s wait`;
  settleUploadFault(rvState, [{ key: 'RV-1', pr: 301, why: locked(41) }]);
  const [item] = faults();
  t('DS-1603 AC2 an upload that did not join the queue is listed with its cause and its PR', `${faults().length} ${item?.r.slug} ${item?.need.includes(locked(41))} ${item?.note}`, '1 acme__rv true Waiting for their screenshots: PR #301 (RV-1).');
  t('DS-1603 AC2 desk-q counts it once, and another repo lists none', `${N.needsCount(rvBatch()).shown - before} ${faults('alpha').length}`, '1 0');
  const done = N.record({ word: 'rv', ticket: 'upload-fault', action: 'done' });
  t('DS-1603 AC2 done records nothing and says the next pass tries again', `${done.ok} ${/next pass tries the uploads again/.test(done.line)} ${faults('rv').length}`, 'true true 1');
  const off = N.record({ word: 'rv', ticket: 'upload-fault', action: 'not-now' });
  settleUploadFault(rvState, [{ key: 'RV-1', pr: 301, why: locked(42) }]);
  t('DS-1603 AC2 put off, it stays off while the same fault names another pid', `${off.ok} ${faults('rv').length}`, 'true 0');
  settleUploadFault(rvState, [{ key: null, pr: null, why: 'the machine\'s upload queue did not run: ENOSPC: no space left on device' }]);
  t('DS-1603 AC2 another cause in the same outage is listed', faults('rv').length, 1);
  // Done on the put-off item drops it for good, but only for the outage it was put off in.
  settleUploadFault(rvState, [{ key: 'RV-1', pr: 301, why: locked(43) }]);
  const dropped = N.record({ word: 'rv', ticket: 'upload-fault', action: 'done' });
  t('DS-1603 AC2 dropped, it stays off for the rest of that outage', `${dropped.ok} ${faults('rv').length}`, 'true 0');
  settleUploadFault(rvState, []);
  settleUploadFault(rvState, [{ key: 'RV-1', pr: 301, why: locked(44) }], { now: () => Date.now() + 60_000 });
  t('DS-1603 AC2 the same cause in a later outage is listed', faults('rv').length, 1);
  rmSync(join(rvState, 'not-now.jsonl'), { force: true });
  settleUploadFault(rvState, []);
  t('DS-1603 AC2 a pass with no fault drops it', `${faults('rv').length} ${N.needsCount(rvBatch()).shown - before}`, '0 0');
  // A second batch of the repo: its outage is its own, and counts only while its passes run.
  const bq = join(env.DESK_HOME, 'repos', 'acme__rv', 'batches', 'RV-B', 'queue.json');
  const bs = join(rvState, 'batches', 'RV-B');
  const beat = (m) => writeFileSync(join(bs, 'orchestrators', 'q.json'), JSON.stringify({ queue: bq, batch: 'rvb-batch', pid: 1, at: minsAgo(m) }));
  mkdirSync(dirname(bq), { recursive: true });
  mkdirSync(join(bs, 'orchestrators'), { recursive: true });
  writeFileSync(bq, JSON.stringify({ version: 1, batch: 'rvb-batch', concurrency: 1, supervised: true, tickets: {} }));
  beat(1);
  const full = [{ key: null, pr: null, why: 'the machine\'s upload queue did not run: ENOSPC: no space left on device' }];
  settleUploadFault(bs, full, { now: () => Date.now() - 3600_000 });
  t('DS-1603 AC2 another batch\'s fault is listed for the repo', faults('rv').length, 1);
  N.record({ word: 'rv', ticket: 'upload-fault', action: 'not-now' });
  const bOff = faults('rv').length;
  settleUploadFault(rvState, full);
  t('DS-1603 AC2 put off for one batch, the same cause starting later in another is listed', `${bOff} ${faults('rv').length}`, '0 1');
  settleUploadFault(rvState, []);
  rmSync(join(rvState, 'not-now.jsonl'), { force: true });
  const running = faults('rv').length;
  beat(600);
  t('DS-1603 AC2 a batch whose passes have stopped leaves no fault listed', `${running} ${faults('rv').length}`, '1 0');
  rmSync(dirname(bq), { recursive: true, force: true });
  rmSync(bs, { recursive: true, force: true });
}

// ---- DS-2013: PRs a platform outage holds while §3 lets desk re-run nothing are one item, naming the row
if (PART === 1) {
  const NR = await import('../desk/bin/narrowed-rows.mjs');
  const HEAD = '2013'.repeat(10), slug = 'acme__out2013', state = join(env.HOME, '.desk-autopilot', slug);
  const fail = (name, runId) => ({ name, status: 'completed', conclusion: 'failure', runId });
  const pr = (n, checks, more = {}, ps = {}) => ({ state: 'done', lane: 'A', result: { pr: n }, ...more, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', base: 'main', head: HEAD, checks, ...ps } });
  put('out2013', { port: 3812, beat: 1, supervised: true, rows: { 'ci-rerun': 'yes', 'standing-ci-rerun': 'no' }, triage: { 'O-1': { priority: 'Highest' } }, tickets: {
    'O-1': pr(277, [fail('Deploy preview', '11')], {}, { red_since: minsAgo(600), red_why: 'red on "Deploy preview"' }),
    'O-2': pr(279, [fail('Deploy preview', '12')]),
    'O-3': pr(280, [fail('Deploy preview', '13')], { undraft: { call: 'checks', act: 'checks', why: 'its checks are not green: "Deploy preview" failure', action: 'fix or re-run the checks on #280', failing: [{ name: 'Deploy preview' }] } }, { isDraft: true }),
    'O-4': pr(281, [fail('Deploy preview', '14'), fail('tests', '15')], { fix_tries: [{ kind: 'checks', try: 1, head: HEAD }, { kind: 'checks', try: 2, head: HEAD }] }),
    'O-5': pr(282, [{ ...fail('Deploy preview', '16'), conclusion: 'cancelled' }], { undraft: { call: 'person', act: 'checks', held_by: 'ci-rerun', why: '"Deploy preview" was cancelled', action: 're-run the check on #282' } }, { isDraft: true }),
  } });
  const cfg = join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md');
  const row = (was, now) => writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(`\`standing-ci-rerun\` | standing-ci-rerun | \`ask\` | ${was} |`, `\`standing-ci-rerun\` | standing-ci-rerun | \`ask\` | ${now} |`));
  const hold = (prs) => writeFileSync(join(state, 'outage-hold.json'), JSON.stringify({ 'Deploy preview': { line: 'x', text: 'x', prs, since: '2026-12-15T09:00:00.000Z', reruns: [], seen: prs.map((n) => ({ pr: n, head: HEAD, run: '1' })) } }));
  hold([277, 279, 280, 281, 282]);
  const items = () => N.collect({ word: 'out2013' }).items;
  const held = () => items().filter((i) => i.kind === 'outage-hold');
  t('DS-2013 AC6 the PRs held on it alone, one of them urgent and two drafts, one red on a cancelled run, are one item; one red on a check of its own too is its own', items().map((i) => i.t.key).sort().join(), 'O-4,outage-hold');
  t('DS-2013 AC6 it names each PR and the row, and no line says the pass keeps re-running', `${['#277 (O-1)', '#279 (O-2)', '#280 (O-3)', '#282 (O-5)', 'since 2026-12-15', 'config §3 standing-ci-rerun is "no"'].every((x) => held()[0].need.includes(x))} ${items().some((i) => /keeps re-running|re-runs it/.test(i.need))}`, 'true false');
  const batch = () => loadRepos(Date.now(), 'out2013').find((b) => b.q);
  t('DS-2013 desk-q counts it once', N.needsCount(batch()).shown, 2);
  const noted = N.record({ word: 'out2013', ticket: 'outage-hold', action: 'done' });
  t('DS-2013 done records nothing and says what is read next', `${noted.ok} ${/the next pass reads §3 standing-ci-rerun/.test(noted.line)} ${held().length}`, 'true true 1');

  // The row carries the old release's note: the ask to restore it, which the held PRs' item names.
  row('`no`', `\`no\` (set by desk: ${NR.READS_AS_NO}, so this widens nothing workers may do)`);
  const said = NR.askNarrowed({ slug, config: cfg, state });
  const ask = items().find((i) => i.kind === 'ask');
  t('DS-2013 the held PRs\' item names the question that settles its row', `${said.length} ${held()[0].need.includes(`${ask?.t.key} asks whether to restore it`)} ${held()[0].actions[0][1].startsWith(`answer ${ask?.t.key} with restore`)}`, '1 true true');
  t('DS-2013 AC1 the question offers restore first, then keep, each saying what it does', `${ask.actions.map(([a]) => a).join()} ${/never applies by itself.*desk sets each row listed to yes/.test(ask.actions[0][1])} ${/not asked again/.test(ask.actions[1][2])}`, 'restore,keep,not-now true true');
  const off = N.record({ word: 'out2013', ticket: ask.t.key, action: 'not-now' });
  hold([277, 279]);
  NR.askNarrowed({ slug, config: cfg, state });
  t('DS-2013 put off, it stays off while the PRs it names change', `${off.ok} ${items().some((i) => i.kind === 'ask')}`, 'true false');
  rmSync(join(state, 'not-now.jsonl'), { force: true });
  const kept = readFileSync(cfg, 'utf8'), asWorker = process.env.DESK_AUTOPILOT_WORKER;
  delete process.env.DESK_AUTOPILOT_WORKER; // a suite a worker runs still answers as the person here
  const decided = N.record({ word: 'out2013', ticket: ask.t.key, action: 'restore', by: 'decider' });
  t('DS-2013 the decider cannot restore it: nothing is written and it stays listed', `${decided.ok} ${/only the person/.test(decided.line)} ${readFileSync(cfg, 'utf8') === kept} ${items().some((i) => i.kind === 'ask')}`, 'false true true true');
  const done = N.record({ word: 'out2013', ticket: ask.t.key, action: 'restore' });
  t('DS-2013 AC2 restore on the list writes the row, and says so', `${done.ok} ${/§3 standing-ci-rerun is now yes, noted as your answer/.test(done.line)} ${/`standing-ci-rerun` [^\n]*`yes` \(set \d{4}-\d\d-\d\d by you on needs-you: restored, as ci-rerun is yes\)/.test(readFileSync(cfg, 'utf8'))}`, 'true true true');
  t('DS-2013 with re-runs granted again neither item is left', items().some((i) => ['ask', 'outage-hold'].includes(i.kind)), false);
  writeFileSync(cfg, kept);
  NR.askNarrowed({ slug, config: cfg, state });
  const no = N.record({ word: 'out2013', ticket: items().find((i) => i.kind === 'ask').t.key, action: 'keep' });
  t('DS-2013 AC3 keep notes the row as the person\'s, and the held PRs stay one item with no question', `${no.ok} ${/kept at no, though ci-rerun is yes/.test(readFileSync(cfg, 'utf8'))} ${NR.askNarrowed({ slug, config: cfg, state }).length} ${items().filter((i) => i.kind === 'ask').length} ${held()[0].need.includes('ask:')}`, 'true true 0 0 false');
  if (asWorker !== undefined) process.env.DESK_AUTOPILOT_WORKER = asWorker;
}

// ---- DS-396: an idle batch the loaded supervisor runs is not stopped; one with no agent is
// Each last passed 20 minutes ago. omicron's supervisor has ticked idle since, refreshing its heartbeat as
// supervisor.mjs idleBeat does (test_supervisor.sh proves the tick writes it); pi's agent is not loaded.
put('omicron', { port: 3810, beat: 20, supervised: true, tickets: {
  'O-1': parked('A', 30, 'Which copy?'),
  'O-2': { ...parked('A', 30, 'Which colour?'), park: { question: 'Which colour?', since: minsAgo(30), answered: minsAgo(5) } },
} });
put('pi', { port: 3820, beat: 20, supervised: true, tickets: { 'P-1': parked('A', 30, 'Which size?') } });
writeFileSync(join(T, 'bin', 'loaded'), 'com.desk-skills.supervisor.acme__alpha\ncom.desk-skills.supervisor.acme__omicron\n');
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__omicron', 'orchestrators', 'q.json'), JSON.stringify({ queue: join(env.DESK_HOME, 'repos', 'acme__omicron', 'queue.json'),
  batch: 'omicron-batch', pid: 2, at: minsAgo(1), pass: minsAgo(20), next: new Date(NOW + 2 * 60000).toISOString() }));
const runOf = (word) => N.listText(N.collect({ word })).split('\n').find((l) => l.startsWith('@ '));
t('DS-396 AC1 an idle supervised batch says the supervisor runs it and an answer wakes it, not passes stopped',
  `${runOf('omicron')} ${/passes stopped/i.test(here('left', 'omicron').out)}`, '@ omicron: run by the supervisor; an answer wakes it, and its next pass picks the answer up false');
t('DS-396 AC3 a batch with no supervisor agent loaded and no pass for 20 minutes still says passes stopped',
  /^@ pi: passes stopped; answers wait until they resume\. To resume: /.test(runOf('pi') ?? ''), true);
t('DS-396 AC4 desk-q counts the idle supervised batch live, so its answered park waits rather than needing you',
  loadRepos().find((r) => r.name === 'omicron').rows.find((x) => x.t.key === 'O-2').k, 'waiting');
t('DS-396 desk-q dates the idle supervised batch by its last pass, not by the idle tick that refreshed its beat',
  `${(r => [r.live, r.last])(loadRepos().find((x) => x.name === 'omicron')).join(' ')}`, `true ${Date.parse(minsAgo(20))}`);

// ---- DS-399: a lane C or D session item whose step the person has done is handed back to a worker
// that starts at self-review. KAN-1280's shape: a lane D park with its worktree kept, ten held behind it.
const sgWt = join(T, 'sigma-wt');
spawnSync('git', ['init', '-q', '-b', 'fix/S-1', sgWt]);
spawnSync('git', ['-C', sgWt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
const LANE_D_PARK = 'lane D: the canvas-vs-build screenshots for PR #911 need an interactive session';
put('sigma', { port: 5400, beat: 1, supervised: true, tickets: {
  'S-1': { ...parked('D', 60, LANE_D_PARK), branch: 'fix/S-1', worktree: sgWt },
  'S-2': parked('C', 50, 'lane C: the plan needs agreeing'),
  'S-3': { state: 'parked', lane: 'A', held_by: 'S-1', added_at: minsAgo(40), park: { question: 'held by orchestrator: blocked by S-1 — starts once their PRs merge', since: minsAgo(40) } },
  'S-4': { ...parked('B', 30, AWS), branch: 'fix/S-1', worktree: sgWt },
  'S-5': { ...parked('C', 20, 'lane C: the plan needs agreeing'), branch: 'fix/S-1', worktree: sgWt },
} });
const sigmaState = join(env.HOME, '.desk-autopilot', 'acme__sigma');
const sigmaQ = () => readFileSync(join(env.DESK_HOME, 'repos', 'acme__sigma', 'queue.json'), 'utf8');
const sgItems = () => N.collect({ word: 'sigma' }).items;
const verbs = (k) => sgItems().find((i) => i.t.key === k)?.actions.map((a) => a[0]).join();
t('DS-399 AC1 a lane D session item with its worktree offers resume beside open and not-now', `${sgItems().find((i) => i.t.key === 'S-1')?.kind} ${verbs('S-1')}`, 'session open,resume,done,drop,not-now');
t('DS-399 AC1 the list line says what resume does', here('list', 'sigma').out.split('\n').some((l) => l.startsWith('sigma S-1 session') && l.includes('2. resume (once its step is done, resume "<what you did>" hands it back to a worker that starts at self-review, or from the beginning if nothing was built yet)')), true);
t('DS-399 a lane C park no worker ever worked has no worktree to start in, so no resume', verbs('S-2'), 'open,done,drop,not-now');
t('DS-399 a park on a step no worker is allowed is not offered resume, worktree or not', verbs('S-4'), 'open,done,drop,not-now');
const sgBefore = sigmaQ();
const sgOpen = N.record({ word: 'sigma', ticket: 'S-1', action: 'open' });
t('DS-399 AC4 open still only names the session, and the queue is unchanged', `${sgOpen.ok} ${/\/desk-ticket S-1/.test(sgOpen.line)} ${sigmaQ() === sgBefore}`, 'true true true');
t('DS-399 resume with no note is refused', N.record({ word: 'sigma', ticket: 'S-1', action: 'resume' }).ok, false);
t('DS-399 resume on a session item with no worktree is refused, and it stays parked', `${N.record({ word: 'sigma', ticket: 'S-2', action: 'resume', text: 'done' }).ok} ${queueOf('sigma').tickets['S-2'].state}`, 'false parked');
const BSs = await import('../desk/bin/batch-state.mjs');
t('DS-399 AC3 before: the ticket held behind it waits on a park', JSON.stringify(BSs.waitingOnPark(queueOf('sigma'), queueOf('sigma').tickets['S-3'])), '["S-1"]');
const NOTE = 'screenshots captured and uploaded to PR #911, and 9 of the 11 diffs fixed';
const sgRes = N.record({ word: 'sigma', ticket: 'S-1', action: 'resume', text: NOTE });
const s1 = queueOf('sigma').tickets['S-1'];
t('DS-399 AC2 resume hands it back: requeued to start at Stage 4b in its worktree', `${sgRes.ok} ${s1.state} ${s1.handoff} ${s1.handoff_stage} ${s1.park} ${s1.worktree === sgWt}`, 'true triaged pending 4b null true');
t('DS-399 AC2 the line says it starts at self-review', /handed back to a worker that starts at self-review/.test(sgRes.line), true);
const H = await import('../desk/bin/handoff.mjs');
const sgHand = H.readHandoff(sigmaState, 'S-1');
t('DS-399 AC2 its handoff briefing reads, carrying the note', `${sgHand.ok} ${sgHand.data?.handedBack?.note === NOTE}`, 'true true');
const sgRendered = H.renderHandoff({ key: 'S-1', stage: '4b', data: sgHand.data, branch: 'fix/S-1', worktree: sgWt, base: 'origin/main', commits: [] });
t('DS-399 AC2 the session briefing starts at Stage 4b with what the person did', `${sgRendered.includes('starts at Stage 4b')} ${sgRendered.includes(`> ${NOTE}`)} ${sgRendered.includes('Self-review the branch as it stands')}`, 'true true true');
t('DS-399 AC2 the note is a binding answer in its briefing too', readFileSync(join(sigmaState, 'briefings', 'S-1.md'), 'utf8').includes(NOTE), true);
t('DS-399 AC3 after: the ticket held behind it no longer waits on a park, but on S-1 going on to merge', `${BSs.waitingOnPark(queueOf('sigma'), queueOf('sigma').tickets['S-3'])} ${BSs.waitingOnMerge(queueOf('sigma'), queueOf('sigma').tickets['S-3'])}`, 'null true');
t('DS-399 and it is off the list', sgItems().some((i) => i.t.key === 'S-1'), false);
const sgNever = spawnSync(process.execPath, [join(REAL_BIN, 'queue.mjs'), 'handback', 'S-4', 'done'], { env: { ...process.env, DESK_QUEUE: join(env.DESK_HOME, 'repos', 'acme__sigma', 'queue.json'), DESK_AUTOPILOT_STATE: sigmaState }, encoding: 'utf8' });
t('DS-399 queue.mjs handback itself refuses a park on a step no worker is allowed, and it stays parked', `${sgNever.status !== 0} ${/no worker is allowed/.test(sgNever.stderr)} ${queueOf('sigma').tickets['S-4'].state} ${queueOf('sigma').tickets['S-4'].handoff_stage ?? null}`, 'true true parked null');
const sgC = N.record({ word: 'sigma', ticket: 'S-5', action: 'resume', text: 'plan agreed with Ben' });
const s5 = queueOf('sigma').tickets['S-5'];
t('DS-399 a lane C ticket handed back goes on as lane B, so a later requeue or park treats it as a worker\'s', `${sgC.ok} ${s5.state} ${s5.lane} ${BSs.needsSession(s5)}`, 'true triaged B false');
t('DS-399 its handoff briefing still names the lane it was', H.readHandoff(sigmaState, 'S-5').data?.lane.startsWith('C, handed back'), true);

// ---- DS-1198: a lane C park asked before anything was built is requeued from the start, not handed
// back at self-review, and resume's line says so.
if (PART === 1) {
  const uWt = join(T, 'ds1198-wt');
  spawnSync('git', ['init', '-q', '-b', 'fix/U-1', uWt]);
  spawnSync('git', ['-C', uWt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  put('ds1198', { port: 5410, beat: 1, supervised: true, tickets: {
    'U-1': { ...parked('C', 30, 'lane C: agree a 3-PR split before building. Not reached: implement, verify, self-review, PR'), branch: 'fix/U-1', worktree: uWt },
  } });
  const uRes = N.record({ word: 'ds1198', ticket: 'U-1', action: 'resume', text: 'split agreed: three PRs' });
  const u1 = queueOf('ds1198').tickets['U-1'];
  t('DS-1198 AC1 resume on a park asked before the build requeues it from the start', `${uRes.ok} ${u1.state} ${u1.handoff_stage ?? null} ${u1.handoff ?? null} ${u1.lane}`, 'true triaged null null B');
  t('DS-1198 AC3 the line says it starts from the beginning, not at self-review', `${/nothing was built yet, so it was sent back to a worker that starts from the beginning/.test(uRes.line)} ${/starts at self-review/.test(uRes.line)}`, 'true false');
  t('DS-1198 AC1 the answer is in its briefing', readFileSync(join(env.HOME, '.desk-autopilot', 'acme__ds1198', 'briefings', 'U-1.md'), 'utf8').includes('split agreed: three PRs'), true);
}

// ---- A resume on a parked ticket a session claimed hands it back as on an unclaimed park,
// drops the claim and says so; needs-you list shows the claim with that resume.
if (PART === 1) {
  const kWt = join(T, 'ds1687-wt');
  spawnSync('git', ['init', '-q', '-b', 'fix/K-1', kWt]);
  spawnSync('git', ['-C', kWt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const kTr = (s) => { const p = join(env.HOME, '.claude', 'projects', '-x', `${s}.jsonl`); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '{}\n'); };
  ['sess-k1', 'sess-k2', 'sess-k4', 'sess-k5'].forEach(kTr);
  const claimedPark = (session, extra = {}) => ({ ...parked('C', 30, 'lane C: the plan needs agreeing'), branch: 'fix/K-1', worktree: kWt, ...extra,
    park: { question: 'lane C: the plan needs agreeing', since: minsAgo(30), claim: { session, at: minsAgo(10) } } });
  put('ds1687', { port: 5420, beat: 1, supervised: true, tickets: {
    'K-1': claimedPark('sess-k1'),
    'K-2': claimedPark('sess-k2'),
    'K-3': { ...claimedPark('sess-k2'), branch: null, worktree: null },
    'K-4': { ...parked('C', 30, 'lane C: the plan needs agreeing'), branch: 'fix/K-1', worktree: kWt },
  } });
  const kq = () => queueOf('ds1687').tickets;
  const kState = join(env.HOME, '.desk-autopilot', 'acme__ds1687');
  t('DS-1687 AC4 a claimed park is no item of the person\'s', N.collect({ word: 'ds1687' }).items.some((i) => ['K-1', 'K-2', 'K-3'].includes(i.t.key)), false);
  const kClaim = N.claim({ word: 'ds1687', item: 'K-4', session: 'sess-k4' });
  t('DS-1687 a needs-you claim on a park is taken', `${kClaim.ok} ${N.collect({ word: 'ds1687' }).items.some((i) => i.t.key === 'K-4')}`, 'true false');
  // AC3: list shows each claim, with the resume its item offers.
  const kJson = N.listItems({ word: 'ds1687', reads: null }).claimed;
  t('DS-1687 AC3 list --json names each claimed park, its session and its resume',
    kJson.map((c) => `${c.key}:${c.session}:${c.actions.map((a) => a.action).join('')}`).join(), 'K-1:sess-k1:resume,K-2:sess-k2:resume,K-3:sess-k2:,K-4:sess-k4:resume');
  t('a claimed park\'s resume says it needs text and is not recommended, as an item\'s would',
    kJson[0].actions.map((a) => `${a.needs_text} ${a.recommended}`).join(), 'true false');
  const kList = here('list', 'ds1687').out;
  t('DS-1687 AC3 list prints the claim with the resume that hands it back',
    `${/Claimed by session sess-k1: K-1, parked on "lane C: the plan needs agreeing"; once its step is done, record ds1687 K-1 resume "<what was done>" hands it back to a worker and drops the claim\./.test(kList)} ${/Claimed by session sess-k2: K-3, parked on "[^"]*"\./.test(kList)}`, 'true true');
  // AC1: the claiming session's own resume hands it back and clears its claim.
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-k1';
  const k1 = N.record({ word: 'ds1687', ticket: 'K-1', action: 'resume', text: 'PR #12 built and reviewed' });
  if (was == null) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = was;
  t('DS-1687 AC1 the claiming session\'s resume hands it back to a worker at self-review, its claim gone',
    `${k1.ok} ${kq()['K-1'].state} ${kq()['K-1'].handoff_stage} ${kq()['K-1'].park} ${kq()['K-1'].lane}`, 'true triaged 4b null B');
  t('DS-1687 AC1 the line says it was handed back and its claim dropped',
    `${/handed back to a worker that starts at self-review/.test(k1.line)} ${/Its claim by this session was dropped\./.test(k1.line)}`, 'true true');
  t('DS-1687 AC1 the note is in its briefing', readFileSync(join(kState, 'briefings', 'K-1.md'), 'utf8').includes('PR #12 built and reviewed'), true);
  // AC2: the person, or another session, resumes it: the same, naming the session whose claim was dropped.
  delete process.env.CLAUDE_CODE_SESSION_ID;
  const k2 = N.record({ word: 'ds1687', ticket: 'K-2', action: 'resume', text: 'plan agreed with Ben' });
  t('DS-1687 AC2 the person\'s resume hands it back and says whose claim it dropped',
    `${k2.ok} ${kq()['K-2'].state} ${kq()['K-2'].park} ${/Its claim by session sess-k2 was dropped\./.test(k2.line)}`, 'true triaged null true');
  const k4 = N.record({ word: 'ds1687', ticket: 'K-4', action: 'resume', text: 'plan agreed' });
  t('DS-1687 AC2 a needs-you claim is cleared too',
    `${k4.ok} ${kq()['K-4'].state} ${/Its claim by session sess-k4 was dropped\./.test(k4.line)} ${NN.claimOf(NN.readRegister(kState), 'K-4')}`, 'true triaged true null');
  // A claimed park its item offers no resume (no worktree to start in) is refused, and keeps its claim.
  const k3 = N.record({ word: 'ds1687', ticket: 'K-3', action: 'resume', text: 'done' });
  if (was != null) process.env.CLAUDE_CODE_SESSION_ID = was;
  t('DS-1687 a claimed park with no resume to offer is refused and stays claimed',
    `${k3.ok} ${/resume is not an action/.test(k3.line)} ${kq()['K-3'].state} ${kq()['K-3'].park?.claim?.session}`, 'false true parked sess-k2');
  // A claimed park also queued in another repo on the same site: the resume list offers is its own row's,
  // not the duplicate item's, so it is taken.
  const site = 'acme1687.atlassian.net';
  put('ds1687d', { port: 5430, beat: 1, supervised: true, site, tickets: { 'K-5': claimedPark('sess-k5') } });
  put('ds1687e', { port: 5440, beat: 1, supervised: true, site, tickets: { 'K-5': { state: 'triaged', lane: 'A' } } });
  t('a claimed park queued in another repo too lists its own resume',
    N.listItems({ word: 'ds1687d', reads: null }).claimed.map((c) => `${c.key}:${c.actions.map((a) => a.action).join()}`).join(), 'K-5:resume');
  const k5 = N.record({ word: 'ds1687d', ticket: 'K-5', action: 'resume', text: 'plan agreed' });
  t('a resume on it hands it back and drops the claim, its duplicate notwithstanding',
    `${k5.ok} ${queueOf('ds1687d').tickets['K-5'].state} ${/Its claim by session sess-k5 was dropped\./.test(k5.line)}`, 'true triaged true');
  // A claim marked dirty (its idle session left uncommitted work) is the person's park again, as desk-q
  // reads it (batch-state.mjs sessionClaim): no claimed line, and a resume is taken as on any park of
  // theirs, with no session's claim said to be dropped.
  const k6park = claimedPark('sess-k1');
  put('ds1687f', { port: 5450, beat: 1, supervised: true, tickets: { 'K-6': { ...k6park,
    park: { ...k6park.park, claim: { session: 'sess-k1', at: minsAgo(10), dirty_at: minsAgo(5), was: 'lane C: the plan needs agreeing' } } } } });
  t('a dirty-claimed park is not listed as claimed', N.listItems({ word: 'ds1687f', reads: null }).claimed.length, 0);
  const k6 = N.record({ word: 'ds1687f', ticket: 'K-6', action: 'resume', text: 'plan agreed' });
  t('a resume on a dirty-claimed park is taken as the person\'s, naming no claim dropped',
    `${k6.ok} ${queueOf('ds1687f').tickets['K-6'].state} ${/claim by .* was dropped/.test(k6.line)}`, 'true triaged false');
  // A session that claims the park after the resume read it keeps its claim: only the claim read is
  // cleared, checked under the queue lock (queue.mjs set --if), so the resume is refused and nothing moves.
  put('ds1687g', { port: 5460, beat: 1, supervised: true, tickets: { 'K-7': claimedPark('sess-k1') } });
  const kStale = loadRepos(Date.now(), 'ds1687g');
  const k7now = queueOf('ds1687g');
  k7now.tickets['K-7'].park.claim = { session: 'sess-k2', at: minsAgo(1) };
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__ds1687g', 'queue.json'), JSON.stringify(k7now));
  const k7 = N.record({ word: 'ds1687g', ticket: 'K-7', action: 'resume', text: 'plan agreed', repos: kStale });
  const k7t = queueOf('ds1687g').tickets['K-7'];
  t('a resume racing a newer claim is refused, and the newer claim stays',
    `${k7.ok} ${/dropping its claim was refused/.test(k7.line)} ${k7t.state} ${k7t.park?.claim?.session}`, 'false true parked sess-k2');
  // A park that replaced the one read (parked again on another question) is not the claim's: the resume
  // read the old one, so it is refused and the new park keeps no claim it never had.
  put('ds1687h', { port: 5470, beat: 1, supervised: true, tickets: { 'K-8': claimedPark('sess-k1') } });
  const kStale8 = loadRepos(Date.now(), 'ds1687h');
  const k8now = queueOf('ds1687h');
  k8now.tickets['K-8'].park = { question: 'size XL: split it first', since: minsAgo(1) };
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__ds1687h', 'queue.json'), JSON.stringify(k8now));
  const k8 = N.record({ word: 'ds1687h', ticket: 'K-8', action: 'resume', text: 'plan agreed', repos: kStale8 });
  const k8t = queueOf('ds1687h').tickets['K-8'];
  t('a resume read from a park since replaced is refused, and the new park stays unclaimed',
    `${k8.ok} ${k8t.state} ${k8t.park?.question} ${k8t.park?.claim ?? null}`, 'false parked size XL: split it first null');
}

// ---- DS-566: approving a step a park says no worker can run makes a session item naming it, never a
// requeue; done on it sends the ticket back to a worker with the step recorded done. VPL-759's shape.
const VPL = 'Ben approved building the Grader image, but `ensure-grader-image.sh` is refused to this worker, and so are the staging deletes. Can you run it?';
const PROD = 'Ben approved the provisioning, but this worker cannot run it: it needs staging credentials no worker is given. Can you do it?';
put('stepper', { port: 5500, beat: 1, supervised: true, tickets: {
  'V-1': parked('A', 30, VPL),
  'V-2': parked('A', 30, 'Which copy for the banner?'),
  'V-3': parked('A', 30, PROD),
  'V-4': parked('A', 30, VPL),
} });
const D = await import('../desk/bin/decider.mjs');
const stQ = () => queueOf('stepper').tickets;
const stItem = (k) => N.collect({ word: 'stepper' }).items.find((i) => i.t.key === k);
t('DS-566 a park saying a named script is refused to its worker names that step', BS.workerRefusedStep(VPL), 'ensure-grader-image.sh');
t('DS-566 one with no code span names the refusing sentence', BS.workerRefusedStep(PROD), 'Ben approved the provisioning, but this worker cannot run it: it needs staging credentials no worker is given.');
t('DS-566 not one: a grantable force-push, a refused push or draft PR, a step no worker is ever allowed, a plain question',
  [KAN636, 'git push origin fix/x was refused (§3 git-push is ask); the PR body is above', 'Opening the draft PR was denied: `gh pr create --draft` is refused', AWS, 'Which copy?'].map(BS.workerRefusedStep).join('|'), '||||');
t('DS-566 approving a step: a yes, or a yes that holds nothing back',
  ['yes', 'Approved, go ahead and build it and delete the rows', 'ok do it', 'Yes, but only the image', 'No, skip the deletes', 'Sure, merge instead', 'Use the short copy'].map(BS.approvesStep).join(), 'true,true,true,false,false,false,false');
const st1 = N.record({ word: 'stepper', ticket: 'V-1', action: 'resume', text: 'Approved, go ahead and build it' });
const stV1 = stQ()['V-1'];
t('DS-566 AC1 approving the refused step is not requeued: it stays parked with the step recorded', `${st1.ok} ${stV1.state} ${stV1.park.session_step?.step}`, 'true parked ensure-grader-image.sh');
t('DS-566 AC1 the line says why and what comes next', /not requeued, because no worker can run the step you approved \(ensure-grader-image\.sh\).*say done/.test(st1.line), true);
const stI1 = stItem('V-1');
t('DS-566 AC1 it is a session item naming the approved step, offering open, done, answer, drop and not-now', `${stI1?.kind} | ${stI1?.need} | ${stI1?.actions.map((a) => a[0]).join()}`, 'session | you approved a step no worker can run: ensure-grader-image.sh | open,done,answer,drop,not-now');
t('DS-566 AC1 no worker is spawned: the pass and the decider take it for a session', `${BS.needsSession(stV1)} ${D.presort(D.deciderItems({ parked: [{ key: 'V-1', question: VPL }] }, queueOf('stepper'))).hand.length}`, 'true 1');
const stRq = spawnSync(process.execPath, [join(REAL_BIN, 'queue.mjs'), 'requeue', 'V-1'], { env: { ...process.env, DESK_QUEUE: join(env.DESK_HOME, 'repos', 'acme__stepper', 'queue.json'), DESK_AUTOPILOT_STATE: join(env.HOME, '.desk-autopilot', 'acme__stepper') }, encoding: 'utf8' });
t('DS-566 AC1 queue.mjs requeue itself refuses it, naming step-done', `${stRq.status !== 0} ${/queue\.mjs step-done V-1/.test(stRq.stderr)} ${stQ()['V-1'].state}`, 'true true parked');
t('DS-566 open names the session and says why', /not requeued \(a step you approved that no worker can run\).*\/desk-ticket V-1/.test(N.record({ word: 'stepper', ticket: 'V-1', action: 'open' }).line), true);
const st3 = N.record({ word: 'stepper', ticket: 'V-3', action: 'resume', text: 'yes' });
t('DS-566 AC1 a refused credential, approved, is a session item too', `${st3.ok} ${stQ()['V-3'].state} ${stItem('V-3')?.kind}`, 'true parked session');
const st3b = N.record({ word: 'stepper', ticket: 'V-3', action: 'answer', text: 'No, leave the provisioning to the next ticket' });
t('DS-566 answering such an item again with no approval makes it an ordinary park again', `${st3b.ok} ${stQ()['V-3'].state} ${stQ()['V-3'].park?.session_step ?? null} ${stItem('V-3')?.kind}`, 'true parked null parked');
const SEED = 'The worker was refused `scripts/seed-staging.sh`, a staging write. Shall I leave the seed out of this PR?';
t('DS-566 not one: a park offering to go on without the refused step', BS.workerRefusedStep(SEED), null);
t('DS-566 still one: a park that says "without" but offers no way round the step',
  BS.workerRefusedStep('`ensure-grader-image.sh` is refused to this worker, and the specs cannot pass without the image. Can you run it?'), 'ensure-grader-image.sh');
t('DS-566 still one: a park asking to continue once the person has run the step',
  ['Once you have built it, shall I continue?', 'Can we continue after you run it?', 'Shall I carry on when it is done?'].map((s) => BS.workerRefusedStep(`\`ensure-grader-image.sh\` is refused to this worker. ${s}`)).join(), 'ensure-grader-image.sh,ensure-grader-image.sh,ensure-grader-image.sh');
t('DS-566 not one: a park offering to carry on without the step', BS.workerRefusedStep('`ensure-grader-image.sh` is refused to this worker. Shall I carry on without it?'), null);
put('stepper2', { port: 5510, beat: 1, supervised: true, tickets: { 'V-5': parked('A', 30, SEED) } });
const st5 = N.record({ word: 'stepper2', ticket: 'V-5', action: 'resume', text: 'ok, leave it out' });
t('DS-566 AC2 a yes to leaving the refused step out is requeued as today', `${st5.ok} ${queueOf('stepper2').tickets['V-5'].state}`, 'true triaged');
const st2 = N.record({ word: 'stepper', ticket: 'V-2', action: 'resume', text: 'Use the short copy' });
t('DS-566 AC2 an ordinary park answered is requeued as today', `${st2.ok} ${stQ()['V-2'].state} ${stQ()['V-2'].park ?? null}`, 'true triaged null');
const st4 = N.record({ word: 'stepper', ticket: 'V-4', action: 'resume', text: 'No, skip the image and leave staging alone' });
t('DS-566 AC2 an answer that approves nothing on such a park is requeued as today', `${st4.ok} ${stQ()['V-4'].state}`, 'true triaged');
const stDone = N.record({ word: 'stepper', ticket: 'V-1', action: 'done' });
const stV1d = stQ()['V-1'];
t('DS-566 AC3 done sends it back to a worker', `${stDone.ok} ${stV1d.state} ${stV1d.park ?? null} ${stV1d.prev_park?.question === VPL}`, 'true triaged null true');
t('DS-566 AC3 with the step recorded done in its briefing', /The person ran the step you approved and no worker can run, and it is done: ensure-grader-image\.sh/.test(readFileSync(join(env.HOME, '.desk-autopilot', 'acme__stepper', 'briefings', 'V-1.md'), 'utf8')), true);
t('DS-566 AC3 and it is off the list', stItem('V-1') === undefined, true);

// ---- A supervised batch whose base sync waits on §3 batch-base-push `ask` is one item for the
// batch, and its approve records the approval on the queue the supervisor passes to each later pass.
put('rho2', { port: 3830, beat: 1, supervised: true, batch: { base: 'feat/x', base_push_ask: { since: minsAgo(40), base: 'feat/x', source: 'main' } },
  tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const rho2 = () => N.collect({ word: 'rho2' }).items;
const bp = rho2();
t('DS-403 AC1 one base-push item for the batch, and no ticket is one', bp.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-push base-push');
t('DS-403 AC1 its need names the base, the source and the row, and approve is recommended',
  `${bp[0]?.need} | ${bp[0]?.actions.map((a) => a[0]).join()} ${!!bp[0]?.actions[0][1]}`,
  'feat/x is behind main, and config §3 batch-base-push is "ask", so no pass merges main into it: approve it once for this batch | approve,not-now true');
put('rho964', { port: 3964, beat: 1, supervised: true, batch: { base: 'feat/x', base_push_ask: { since: minsAgo(40), base: 'feat/x', source: 'main', recreate: true } },
  tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const bpGone = N.collect({ word: 'rho964' }).items[0];
t('a base-push item for a merged, deleted base asks to recreate it',
  `${bpGone?.need} | ${bpGone?.actions[0][1]}`,
  'feat/x is missing on origin (merged into main, then deleted), and config §3 batch-base-push is "ask", so no pass recreates it: approve it once for this batch | it is only code: the next pass pushes main\'s head back as feat/x, and every later sync in this batch runs without asking');
t('DS-403 AC1 it has waited since the pass first asked',Math.round((NOW - bp[0]?.since) / 60000), 40);
// DS-1158 AC2/AC4: green PRs the merge driver holds for the batch's tap are one item, with one action,
// listing only the heads the approval does not cover (#122's approved head is not asked again).
put('tap1158', { port: 3858, beat: 1, supervised: true, merge: 'ask', rows: { 'standing-merge': 'tap' },
  batch: { merge_tap: { since: minsAgo(30), target: 'main', heads: { 121: 'a'.repeat(40), 122: 'b'.repeat(40) } }, approved: { merge: { target: 'main', heads: { 122: 'b'.repeat(40) } } } },
  tickets: { 'R-1': { state: 'done', lane: 'A' } } });
const tap = N.collect({ word: 'tap1158' }).items.filter((i) => i.kind === 'approve-batch');
t('DS-1158 AC2 one approve-batch item for the batch, with one action', tap.map((i) => `${i.t.key.replace(/:[0-9a-f]{8}$/, ':<pin>')} ${i.actions.map((a) => a[0]).join()}`).join('|'), 'approve-batch:<pin> approve');
t('DS-1158 AC4 it shows the head and target to approve, and not a head already approved', `${/into main/.test(tap[0]?.need)} ${/#121 at aaaaaaaaa/.test(tap[0]?.need)} ${/#122/.test(tap[0]?.need)} ${tap[0]?.shown}`, `true true false main:121@${'a'.repeat(40)}`);
// The item's key pins what it showed: an approve naming the key read before #121's head moved finds no
// item and approves nothing, and the item asks again under a new key.
put('tap1158', { port: 3858, beat: 1, supervised: true, merge: 'ask', rows: { 'standing-merge': 'tap' },
  batch: { merge_tap: { since: minsAgo(30), target: 'main', heads: { 121: 'c'.repeat(40), 122: 'b'.repeat(40) } }, approved: { merge: { target: 'main', heads: { 122: 'b'.repeat(40) } } } },
  tickets: { 'R-1': { state: 'done', lane: 'A' } } });
const stale = N.record({ word: 'tap1158', ticket: tap[0]?.t.key ?? 'none', action: 'approve' });
const tapAgain = N.collect({ word: 'tap1158' }).items.filter((i) => i.kind === 'approve-batch');
t('DS-1158 AC4 an approve of the item read before a head moved approves nothing, and one item asks again at the new head',
  `${stale.ok} ${Object.keys(queueOf('tap1158').approved?.merge?.heads ?? {}).join()} ${tapAgain.length} ${tapAgain[0]?.t.key !== tap[0]?.t.key} ${tapAgain[0]?.shown}`, `false 122 1 true main:121@${'c'.repeat(40)}`);
const rho2Count = () => N.needsCount(loadRepos().find((r) => r.name === 'rho2')).shown;
t('DS-403 AC1 desk-q counts it as needing you, since it never lifts by itself', rho2Count(), 1);
const bpOk = N.record({ word: 'rho2', ticket: 'base-push', action: 'approve' });
t('DS-403 AC2 approve records approved.base_push on the batch queue', `${bpOk.ok} ${queueOf('rho2').approved?.base_push}`, 'true true');
t('DS-403 AC3 with the approval recorded there is no item, and desk-q counts none', `${rho2().length} ${rho2Count()}`, '0 0');
put('rho2', { port: 3830, beat: 1, supervised: true, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-403 AC4 with no ask recorded there is no item', `${rho2().length} ${N.record({ word: 'rho2', ticket: 'base-push', action: 'approve' }).ok}`, '0 false');
// ---- DS-808: a base sync that merged but could not push, while the base lags too far for anything to
// spawn, is one item for the batch, listed first, naming the base, how many tickets it freezes and the command.
const CMD808 = 'git -C /wt/base-feat-x fetch -q origin && git -C /wt/base-feat-x merge --no-edit origin/main && git -C /wt/base-feat-x push origin HEAD:refs/heads/feat/x || git -C /wt/base-feat-x reset -q --hard origin/feat/x';
const stuck808 = { since: minsAgo(20), base: 'feat/x', source: 'main', behind: 61, frozen: 3, why: 'the push to feat/x was refused: ! [remote rejected] feat/x -> feat/x (protected branch hook declined)', path: '/wt/base-feat-x', cmd: CMD808 };
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x', base_sync_stuck: stuck808 },
  tickets: { 'R-1': { state: 'triaged', lane: 'A' }, 'R-2': { state: 'parked', lane: 'A', park: { question: 'which plan?', since: minsAgo(90) } } } });
const bs = N.collect({ word: 'rho808' }).items;
t('DS-808 AC4 the base-sync item is first, ahead of an older park', bs.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-sync base-sync,R-2 parked');
t('DS-808 AC4 it names the base, the tickets frozen and the one command that fixes it', bs[0]?.need,
  `the base sync of feat/x could not push, so 3 tickets ready to spawn are frozen until feat/x takes main: the push to feat/x was refused: ! [remote rejected] feat/x -> feat/x (protected branch hook declined). Run it by hand to see the hook's full output and push it: ${CMD808}`);
t('DS-808 AC4 its age is the freeze\'s', Math.round((NOW - bs[0]?.since) / 60000), 20);
t('DS-808 AC4 desk-q counts it', N.needsCount(loadRepos().find((r) => r.name === 'rho808')).shown, 2);
t('DS-808 done records nothing, and says the next pass reads the base again', N.record({ word: 'rho808', ticket: 'base-sync', action: 'done' }).line.includes('the next pass reads the base again'), true);
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x' }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-808 with no stuck sync recorded there is no item', N.collect({ word: 'rho808' }).items.length, 0);
// ---- A base sync that could not fetch the base, while that holds every spawn, is the same item,
// naming the failure and what clears it rather than a push command.
const stuck965 = { since: minsAgo(20), base: 'feat/x', source: 'main', behind: null, frozen: 1, why: "could not fetch feat/x and main from origin: fatal: couldn't find remote ref refs/heads/feat/x", path: '/wt/base-feat-x' };
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x', base_sync_stuck: stuck965 }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const bs965 = N.collect({ word: 'rho808' }).items;
t('DS-965 AC1 one base-sync item for the batch', bs965.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-sync base-sync');
t('DS-965 AC1 it names the base, the fetch failure and what clears it', bs965[0]?.need,
  "the base sync of feat/x failed, so 1 ticket ready to spawn is frozen until feat/x takes main: could not fetch feat/x and main from origin: fatal: couldn't find remote ref refs/heads/feat/x. It clears once a pass syncs feat/x: fix what stopped it (a base missing on origin is restored or recreated there)");
t('DS-965 AC1 the list prints it', here('list', 'rho808').out.split('\n').some((l) => l.startsWith('rho808 base-sync base-sync')), true);
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x' }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-965 AC2 once a pass clears the record the item is gone', N.collect({ word: 'rho808' }).items.length, 0);
// ---- DS-1186 AC4: a conflict whose fix tries are spent, while that holds every spawn, is the same one
// item for the batch, naming the conflicting files.
const why1186 = 'merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts, src/b.ts. Still in conflict after 2 fix tries; the last try parked: x: resolve it by hand in /wt/base-feat-x and push';
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x', base_sync_stuck: { since: minsAgo(5), base: 'feat/x', source: 'main', behind: 4, frozen: 2, why: why1186, path: '/wt/base-feat-x' } }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const bs1186 = N.collect({ word: 'rho808' }).items;
t('DS-1186 AC4 one base-sync item for the batch', bs1186.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-sync base-sync');
t('DS-1186 AC4 it names the conflicting files', bs1186[0]?.need.includes('Conflicting files: src/a.ts, src/b.ts'), true);
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x', base_sync_stuck: { since: minsAgo(5), base: 'feat/x', source: 'main', behind: 4, frozen: 0, holds: false, why: why1186, path: '/wt/base-feat-x' } }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const free1186 = N.collect({ word: 'rho808' }).items;
t('DS-1186 AC4 one that holds no spawn is still one item, saying nothing is frozen', `${free1186.length} ${free1186[0]?.need.includes('spawning carries on from it as it stands')} ${free1186[0]?.need.includes('frozen until')}`, '1 true false');
put('rho808', { port: 3832, beat: 1, supervised: true, batch: { base: 'feat/x' }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-1186 AC5 once the base syncs and a pass clears the record, the item is gone', N.collect({ word: 'rho808' }).items.length, 0);
// ---- DS-1034: a base conflict fix whose worker could not be started in 3 tries is one item for the
// batch, naming it, the files and the last reason.
const start1034 = (failed) => ({ tries: [], running: null, port: null, start: { try: 1, files: ['a.txt', 'b.txt'], since: minsAgo(30), passes: 4, failed, why: 'failed its spawn: spawn refused: no seat' } });
put('rho1034', { port: 4534, beat: 1, supervised: true, batch: { base: 'feat/x', base_fix: start1034(3) }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
const bf1034 = N.collect({ word: 'rho1034' }).items;
t('DS-1034 AC2 one base-fix-start item for the batch', bf1034.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-fix-start base-fix-start');
t('DS-1034 AC2 it names the batch, the base, the files and the reason', bf1034[0]?.need,
  'the conflict fix worker for feat/x in rho1034 could not be started in 3 tries, so feat/x stays in conflict with main (a.txt, b.txt). The last try: failed its spawn: spawn refused: no seat. Resolve the conflict by hand in the base worktree and push feat/x');
t('DS-1034 AC2 its age is the first wait\'s', Math.round((NOW - bf1034[0]?.since) / 60000), 30);
t('DS-1034 AC2 desk-q counts it', N.needsCount(loadRepos().find((r) => r.name === 'rho1034')).shown, 1);
t('DS-1034 done records nothing', N.record({ word: 'rho1034', ticket: 'base-fix-start', action: 'done' }).line.includes('drops this item once it is current'), true);
const check1034 = start1034(3); check1034.start = { ...check1034.start, files: [], check: 'make check' };
put('rho1034', { port: 4534, beat: 1, supervised: true, batch: { base: 'feat/x', base_fix: check1034 }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-1034 a merged-tree fix that could not start names its check, not a conflict', N.collect({ word: 'rho1034' }).items[0]?.need,
  'the merged-tree fix worker for feat/x in rho1034 could not be started in 3 tries, so merging main into feat/x still fails §4 Merged-tree check (make check). The last try: failed its spawn: spawn refused: no seat. Merge it by hand in the base worktree, fix what the check fails and push feat/x');
put('rho1034', { port: 4534, beat: 1, supervised: true, batch: { base: 'feat/x', base_fix: start1034(2) }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
t('DS-1034 under 3 failed starts there is no item', N.collect({ word: 'rho1034' }).items.length, 0);

// ---- DS-416: a child PR whose required check only the default branch's workflow runs on the base is
// no item of its own under ask: the base-push item says syncing the base starts its CI.
const behind416 = { [LINT]: 'has not reported because feat/x is behind main, whose copy of its workflow runs it on PRs into feat/x: syncing feat/x with main and reopening the PR starts it' };
const child416 = (pr) => ({ ...ready410(pr, null), pr_status: { ...ready410(pr, null).pr_status, base: 'feat/x', behind: behind416 } });
put('rho416', { port: 3831, beat: 1, supervised: true, required: [LINT], batch: { base: 'feat/x', base_push_ask: { since: minsAgo(40), base: 'feat/x', source: 'main' } },
  tickets: { 'V-1': child416(121), 'V-2': child416(122) } });
const bp416 = N.collect({ word: 'rho416' }).items;
t('DS-416 AC3 one base-push item and no pr item for the child PRs', bp416.map((i) => `${i.t.key} ${i.kind}`).join(), 'base-push base-push');
t('DS-416 AC3 its text says syncing the base starts CI on its child PRs', bp416[0]?.need,
  'feat/x is behind main, and config §3 batch-base-push is "ask", so no pass merges main into it: approve it once for this batch. Syncing feat/x starts CI on its child PRs PR #121 and PR #122, whose required checks only main\'s workflow runs on feat/x; the pass then reopens them.');

// ---- DS-407: the person's step is one item, naming every PR and ticket waiting to merge on it
const waitsOn = (pr) => ({ state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: false, checks: [] }, merge_after: 'OPS-9' });
put('kappa407', { port: 5407, beat: 1, supervised: true, tickets: { 'K-1': waitsOn(71), 'K-2': waitsOn(72), 'K-3': { state: 'running', lane: 'A', merge_after: 'OPS-9' } },
  triage: { 'K-1': { blockers: [{ key: 'OPS-9', category: 'new', type: 'Task', summary: 'Apply the billing migration' }] } } });
const kp = () => N.collect({ word: 'kappa407' }).items;
t('DS-407 AC2 one item for the step, and none for each PR waiting on it', kp().map((i) => `${i.t.key} ${i.kind}`).join(), 'step:OPS-9 step');
t('DS-407 AC2 it names the step and every PR and ticket waiting on it', kp()[0].need.startsWith('OPS-9 ("Apply the billing migration") is a step only you can take, and 3 tickets wait to merge on it: PR #71 (K-1), PR #72 (K-2) and K-3 (being built). Do it and move OPS-9 to Done in Jira'), true);
t('DS-407 its actions are done and not-now', kp()[0].actions.map((a) => a[0]).join(), 'done,not-now');
t('DS-407 the list prints it as a line of its batch', here('list', 'kappa407').out.split('\n').some((l) => l.startsWith('kappa407 step:OPS-9 step')), true);
const kpCount = () => N.needsCount(loadRepos().find((r) => r.name === 'kappa407'));
t('DS-407 desk-q counts the step as needing you, as the list shows it', `${kpCount().shown} ${kpCount().putOff}`, '1 0');
const kpDone = N.record({ word: 'kappa407', ticket: 'step:OPS-9', action: 'done' });
t('DS-407 done records nothing: the pass reads the step from Jira', `${kpDone.ok} ${/next pass that reads OPS-9 from Jira lifts the hold/.test(kpDone.line)}`, 'true true');
// It holds tickets, so its put-off names an owner (DS-1112).
const kpOff = N.record({ word: 'kappa407', ticket: 'step:OPS-9', action: 'not-now', text: 'Ben Lavender' });
t('DS-407 not-now puts it off, in the list and in desk-q\'s count', `${kpOff.ok} ${kp().length} ${kpCount().shown} ${kpCount().putOff}`, 'true 0 0 1');
// DS-687: a blocker triage called needed only to merge is another ticket's code, not the person's step, so
// it is no item; a step triage also called merge still is one.
const gate687 = (k, b, needs = 'merge') => ({ blockers: [b], blocker_needs: { [b.key]: { needs, why: 'lands the flag it ships behind' } } });
put('kappa687', { port: 5687, beat: 1, supervised: true, tickets: { 'K-7': { ...waitsOn(77), merge_after: 'OUT-7' }, 'K-8': { ...waitsOn(78), merge_after: 'OPS-8' }, 'K-9': { ...waitsOn(79), merge_after: 'OPS-9' } },
  triage: { 'K-7': gate687('K-7', { key: 'OUT-7', category: 'new', type: 'Story', summary: 'Add the export endpoint' }),
    'K-8': gate687('K-8', { key: 'OPS-8', category: 'new', type: 'Task', summary: 'Apply the billing migration' }),
    'K-9': gate687('K-9', { key: 'OPS-9', category: 'new', type: 'Task', summary: 'Apply the search migration' }, 'build') } });
t('DS-687 a merge-only gate triage called is no step item; a step called merge or build still is', N.collect({ word: 'kappa687' }).items.filter((i) => i.kind === 'step').map((i) => i.t.key).sort().join(), 'step:OPS-8,step:OPS-9');
// DS-1221: a merge_after key that is a ticket in any of the repo's batches is merge order, built by a
// worker, so it is no step item; one parked there on a Person-step label no worker builds still is.
if (PART === 1) {
  const { labelPark } = BSs;
  const stepPark = { question: labelPark({ labels: ['ben-step'] }, ['ben-step']) };
  put('sigma1221', { port: 5221, beat: 1, supervised: true, stepLabels: 'ben-step', tickets: {
    'SV-4163': { state: 'triaged', lane: 'A' },
    'SV-4172': { state: 'triaged', lane: 'A', merge_after: 'SV-4163' },
    'SV-4180': { state: 'triaged', lane: 'A', merge_after: 'SV-4190' },
    'SV-4185': { state: 'triaged', lane: 'A', merge_after: 'SV-4170' },
    'SV-4170': { state: 'parked', lane: 'A', park: stepPark },
    'SV-4195': { state: 'triaged', lane: 'A', merge_after: 'SV-4199' } },
    triage: { 'SV-4195': { blockers: [{ key: 'SV-4199', category: 'new', type: 'Story', summary: 'Add the export endpoint' }] } } });
  const sq = join(env.DESK_HOME, 'repos', 'acme__sigma1221', 'batches', 'SB', 'queue.json');
  const ss = join(env.HOME, '.desk-autopilot', 'acme__sigma1221', 'batches', 'SB');
  mkdirSync(dirname(sq), { recursive: true });
  mkdirSync(join(ss, 'orchestrators'), { recursive: true });
  writeFileSync(sq, JSON.stringify({ version: 1, batch: 'sb-batch', base: 'feat/s', concurrency: 1, supervised: true, tickets: { 'SV-4190': { key: 'SV-4190', added_at: minsAgo(600), state: 'triaged', lane: 'A' } } }));
  writeFileSync(join(ss, 'orchestrators', 'q.json'), JSON.stringify({ queue: sq, batch: 'sb-batch', pid: 1, at: minsAgo(1) }));
  const steps = N.collect({ word: 'sigma1221' }).items.filter((i) => i.kind === 'step').map((i) => i.t.key);
  t('DS-1221 AC1+AC3 a ticket merging after a queued ticket of its batch lists no step item for it', steps.includes('step:SV-4163'), false);
  t('DS-1221 AC1 nor after a ticket queued in another of the repo\'s batches', steps.includes('step:SV-4190'), false);
  t('DS-1221 AC2 a ticket parked in the batch on a Person-step label is still a step item', steps.filter((k) => k !== 'step:SV-4199').join(), 'step:SV-4170');
  // AC2: a merge_after key in no batch that is no step of the person's (a dropped code ticket) is offered as admit.
  const adm = N.collect({ word: 'sigma1221' }).items.find((i) => i.t.key === 'step:SV-4199');
  t('DS-1221 AC2 a code ticket in no batch is offered as admit, not as a step only you can take',
    `${adm?.admit} ${adm?.actions.map((a) => a[0]).join()} ${/is in no batch, so nothing builds it, and one ticket waits to merge on it: SV-4195 \(not built yet\)\. Admit it with \/desk-admit SV-4199 in /.test(adm?.need)} ${/step only you can take/.test(adm?.need)}`,
    'true admit,not-now true false');
  const admAns = N.record({ word: 'sigma1221', ticket: 'step:SV-4199', action: 'admit' });
  t('DS-1221 AC2 admit records nothing and names /desk-admit', `${admAns.ok} ${/Run \/desk-admit SV-4199 in /.test(admAns.line)}`, 'true true');
}
// A step two of the repo's batches wait on is still one item, naming the PRs in both.
const kfq = join(env.DESK_HOME, 'repos', 'acme__kappa407', 'batches', 'KF', 'queue.json');
const kfs = join(env.HOME, '.desk-autopilot', 'acme__kappa407', 'batches', 'KF');
mkdirSync(dirname(kfq), { recursive: true });
mkdirSync(join(kfs, 'orchestrators'), { recursive: true });
writeFileSync(kfq, JSON.stringify({ version: 1, batch: 'kf-batch', base: 'feat/k', concurrency: 1, supervised: true, tickets: { 'K-4': { key: 'K-4', added_at: minsAgo(600), ...waitsOn(74) } } }));
writeFileSync(join(kfs, 'orchestrators', 'q.json'), JSON.stringify({ queue: kfq, batch: 'kf-batch', pid: 1, at: minsAgo(1) }));
const { repoRow } = await import('../desk/bin/desk-q.mjs');
const kRow = () => repoRow(loadRepos().filter((r) => r.slug === 'acme__kappa407'));
const kAll = kp().filter((i) => i.kind === 'step');
t('DS-407 AC2 a step two batches wait on is one item, listing the PRs in both', `${kAll.length} ${kAll[0]?.t.key} ${/4 tickets wait to merge on it: PR #71 \(K-1\), PR #72 \(K-2\), K-3 \(being built\) and PR #74 \(K-4\)/.test(kAll[0]?.need)}`, '1 step:OPS-9 true');
t('DS-407 AC2 it is keyed in the standing batch', kAll[0]?.r.batch ?? null, null);
t('DS-407 AC2 desk-q counts it once for the repo, with its tickets now changed since the not-now', `${kRow().batches.length} ${N.needsCount(kRow()).shown}`, '2 1');
t('DS-407 AC2 the feature batch on its own lists the same one item', N.collect({ word: 'kappa407:KF' }).items.filter((i) => i.kind === 'step').map((i) => i.t.key).join(), 'step:OPS-9');
const kfOff = N.record({ word: 'kappa407:KF', ticket: 'step:OPS-9', action: 'not-now', text: 'Ben Lavender' });
const kfBatch = () => loadRepos().find((r) => r.slug === 'acme__kappa407' && r.batch != null);
const kfOnly = () => N.needsCount(repoRow([kfBatch()]));
t('DS-407 AC2 put off from the feature batch, it is put off in the standing batch\'s register', `${kfOff.ok} ${kfOff.line.includes(join('.desk-autopilot', 'acme__kappa407', 'not-now'))}`, 'true true');
t('DS-407 AC2 and every count reads it put off: the repo, the feature batch alone, and the list', `${N.needsCount(kRow()).shown} ${N.needsCount(kfBatch()).putOff} ${kfOnly().shown} ${kp().filter((i) => i.kind === 'step').length}`, '0 1 0 0');

// ---- DS-1842: list --json lists each put-off item apart from the shown ones, with its entry's dates.
if (PART === 1) {
  const q = (k) => `${k}: start it?`;
  put('ds1842', { port: 5842, beat: 1, supervised: true, tickets: Object.fromEntries(['P-1', 'P-2', 'P-3', 'P-4', 'P-5', 'P-6'].map((k) => [k, parked('A', 30, q(k))])) });
  const pState = join(env.HOME, '.desk-autopilot', 'acme__ds1842');
  const off = (k, at, days) => NN.addPutOff(NN.putOffEntry({ ticket: k, question: q(k), inputs: {}, by: 'Ben', at, days }), pState);
  const p1 = off('P-1', minsAgo(3 * 1440), 7), p2 = off('P-2', minsAgo(60), 30);
  off('P-6', minsAgo(10 * 1440), 7);
  const j = N.listItems({ word: 'ds1842', reads: null });
  t('DS-1842 AC1 the two put off are listed apart from the shown ones, and put_off is still 2',
    `${j.put_off} ${j.put_off_items.map((i) => i.key).sort().join()} | ${j.items.map((i) => i.key).sort().join()}`, '2 P-1,P-2 | P-3,P-4,P-5,P-6');
  t('DS-1842 AC2 each carries its key, kind, question, repo, when it was put off and when that ends',
    JSON.stringify(j.put_off_items.find((i) => i.key === 'P-1'), ['key', 'kind', 'question', 'repo', 'put_off_at', 'until']),
    JSON.stringify({ key: 'P-1', kind: j.items.find((i) => i.key === 'P-3')?.kind, question: q('P-1'), repo: j.items[0]?.repo, put_off_at: p1.at, until: p1.deadline }));
  t('DS-1842 AC2 its until is the deadline its put-off was given', j.put_off_items.find((i) => i.key === 'P-2')?.until, p2.deadline);
  t('DS-1842 each names the key the register keeps its entry under, which bring-back clears', j.put_off_items.map((i) => i.entry_key).sort().join(), [p1.key, p2.key].sort().join());
  t('DS-1842 list --item lists only that key\'s put-off item', N.listItems({ word: 'ds1842', reads: null, only: 'P-1' }).put_off_items.map((i) => i.key).join(), 'P-1');
  t('DS-1842 AC5 one whose put-off has ended is with the shown items, not the put-off ones',
    `${j.items.some((i) => i.key === 'P-6')} ${j.put_off_items.some((i) => i.key === 'P-6')}`, 'true false');
  put('ds1842e', { port: 5843, beat: 1, supervised: true, tickets: { 'E-1': parked('A', 30, q('E-1')) } });
  const e = N.listItems({ word: 'ds1842e', reads: null });
  t('DS-1842 AC6 with nothing put off the list is empty and put_off is 0', `${JSON.stringify(e.put_off_items)} ${e.put_off}`, '[] 0');
}

// ---- DS-2030: a follow step marked as needing a desk session is desk's where one may run (boxHere, with §3
// autopilot-workers yes), and listed as any other step where none may.
if (PART === 1) {
  const S = { step: 'stop a running worker and check the next pass resumes it', row: null, session: true };
  const merged = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, follow_on: [S], ...more });
  const live = { step: S.step, session: true, pr: 72, result: 'live', touches: 'the running supervisor', found: 'only it shows this', evidence: '/x', at: minsAgo(1) };
  const list = (word, grant, port) => {
    put(word, { port, beat: 1, supervised: true, rows: { 'autopilot-workers': grant }, tickets: { 'E-1': merged(71), 'E-2': merged(72, { follow_checks: [live] }), 'E-3': merged(73, { follow_on: [{ ...S, type: 'person' }] }) } });
    return Object.fromEntries(N.collect({ word }).items.filter((i) => i.kind === 'follow').map((i) => [i.t.key.split(':')[1], i]));
  };
  const { boxHere } = await import('../desk/bin/follow-scratch.mjs');
  const on = list('sess2030', 'yes', 4796), off = list('sessoff2030', 'ask', 4797);
  t('DS-2030 AC1 a step a session is to run is not listed', 'E-1' in on, !boxHere());
  t('DS-2030 AC8 where §3 autopilot-workers is not yes it is listed as today', /\. Check: stop a running worker and check the next pass resumes it\. Then say done\.$/.test(off['E-1']?.need ?? ''), true);
  t('DS-2030 AC5 a step typed person is listed', 'E-3' in on, true);
  t('DS-2030 AC4 one needing live work is the person\'s, saying what it would touch', `${on['E-2']?.who} ${/A desk session read it and changed nothing: checking it would touch the running supervisor \(only it shows this\)\. Then say done\.$/.test(on['E-2']?.need ?? '')}`, 'person true');
}

// ---- DS-2029: a step a checker failed waits on the ticket that fixes it, and is the person's only where no
// ticket was filed or it failed again after its fix.
if (PART === 1) {
  const CI = { step: 'the CI run on main is green', row: null };
  const merged = (pr, more) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(3000), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(3000) }, follow_on: [CI], ...more });
  const failed = (pr, n) => ({ follow_checks: [{ ...CI, pr, result: 'fail', found: `run ${n} failed lint`, evidence: `https://github.com/acme/x/actions/runs/${n}`, at: minsAgo(5) }] });
  const fix = (pr, more) => ({ follow_fixes: [{ step: CI.step, pr, at: minsAgo(60), ...more }] });
  const FIXED = { key: 'K-90', first: { found: 'run 9 failed lint', evidence: 'https://github.com/acme/x/actions/runs/9', at: minsAgo(60) } };
  const wait = (pr, result) => ({ follow_waits: [{ step: CI.step, pr, cond: { kind: 'ticket-done', ticket: 'K-90' }, result, at: minsAgo(10) }] });
  put('fix2029', { port: 4229, beat: 1, supervised: true, merge: 'yes', tickets: {
    'K-1': merged(91, { ...fix(91, FIXED), ...wait(91, 'waiting') }),
    'K-2': merged(92, { ...fix(92, FIXED), ...wait(92, 'met') }),
    'K-3': merged(93, { ...fix(93, FIXED), ...wait(93, 'met'), ...failed(93, 12) }),
    'K-4': merged(94, { ...failed(94, 9) }),
    'K-5': merged(95, { ...failed(95, 9), ...fix(95, { refused: 'desk-jira create was refused (400 Size is required)' }) }),
  } });
  const json = N.listItems({ word: 'fix2029' });
  const need = (k) => json.items.filter((i) => i.key.startsWith(`follow:${k}`)).map((i) => i.question).join(' ');
  t('DS-2029 AC2 a step whose fix is filed is not listed, and its ticket is named among what is waiting',
    `${need('K-1')}|${JSON.stringify(json.waiting_steps.map((w) => [w.key, w.on]))}`, '|[["K-1","K-90 done"]]');
  t('DS-2029 AC2 the printed list names that ticket too, and only for the step still waiting on it',
    JSON.stringify(N.listText(N.collect({ word: 'fix2029' })).match(/Waiting on a fix: [^.]*\./g)), '["Waiting on a fix: K-1, whose check after merge failed, on K-90."]');
  t('DS-2029 AC3 nor is it while its second check is still to come', need('K-2'), '');
  t('DS-2029 AC4 one that failed again after its fix is listed with both results',
    /it failed: run 12 failed lint \(evidence: \S+runs\/12\)\. It failed once before K-90, the ticket to fix it: run 9 failed lint \(evidence: \S+runs\/9\)\./.test(need('K-3')), true);
  t('DS-2029 AC6 one with no ticket is listed as before', /it failed: run 9 failed lint \(evidence: \S+runs\/9\)\. Then say done\.$/.test(need('K-4')), true);
  t('DS-2029 AC9 one whose filing was refused is listed with the reason', /runs\/9\)\. desk filed no ticket for it: desk-jira create was refused \(400 Size is required\)\. Then say done\.$/.test(need('K-5')), true);
}

// ---- DS-2027: a follow step naming a §4 Live reads entry is desk's for 14 days, and the person's where the row
// does not let desk make the read.
if (PART === 1) {
  const DAY = 24 * 60;
  const S = { step: "the nightly job's log shows the first run", row: null, live_read: 'nightly-log' };
  const at = minsAgo(30);
  const check = (pr, result) => ({ step: S.step, pr, result, found: 'it does not show it yet', evidence: '/x/out', at, read: { name: 'nightly-log', at, since: minsAgo(13 * DAY) } });
  const merged = (pr, mins, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(mins), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(mins) }, follow_on: [S], ...more });
  put('reads2027', { port: 4798, beat: 1, supervised: true, liveReads: ['nightly-log: ./log.sh', 'chat [£0.10/call, £2/day]: ./chat.sh'], tickets: {
    'E-1': merged(81, 5), 'E-2': merged(82, 13 * DAY, { follow_checks: [check(82, 'pending')] }), 'E-3': merged(83, 14 * DAY + 5, { follow_checks: [check(83, 'pending')] }),
    'E-4': merged(84, 5, { follow_on: [{ ...S, live_read: 'gone' }] }), 'E-5': merged(85, 5, { follow_on: [{ ...S, live_read: 'chat' }] }), 'E-6': merged(86, 5, { follow_checks: [check(86, 'pass')] }),
  } });
  const on = Object.fromEntries(N.collect({ word: 'reads2027' }).items.filter((i) => i.kind === 'follow').map((i) => [i.t.key.split(':')[1], i]));
  t('DS-2027 AC2 AC3 a step still to be read, one pending inside its 14 days and one that passed are not listed', ['E-1', 'E-2', 'E-6'].filter((k) => k in on).join(), '');
  t('DS-2027 AC4 one still pending 14 days after it fell due is listed for the person, saying what was read and when',
    `${on['E-3']?.who} ${(on['E-3']?.need ?? '').replace(/^.*?\. (?=Live read)/, '')}`,
    `person Live read \`nightly-log\` was last read ${at.slice(0, 16).replace('T', ' ')} UTC and does not show it yet (what it printed is in /x/out). Check: the nightly job's log shows the first run. Then say done.`);
  t('DS-2027 AC5 one naming an entry the config lacks is listed for the person, naming it',
    `${on['E-4']?.who} ${/\. It names live read `gone`, which config §4 Live reads does not have, so nothing was run\. Check: /.test(on['E-4']?.need ?? '')}`, 'person true');
  t('DS-2027 AC6 and so is one naming a paid call', `${on['E-5']?.who} ${/\. It names live read `chat`, a paid call, which desk makes for no follow step, so nothing was run\. Check: /.test(on['E-5']?.need ?? '')}`, 'person true');
}

// ---- DS-929 AC1 for part 1: its collects and refreshes started no gh, git, desk-jira or launchctl process.
// Part 2 checks its own at its end, with DS-929 AC2.
if (PART === 1) t('DS-929 AC1 (part 1) no collect or refresh on the stubs started a gh, git, desk-jira or launchctl process', startedOnStubs.join(' | '), '');

// ---- part 2 (test_needs_you_part2.mjs) runs from here to the summary --------------------------------
if (PART === 2) {
// ---- DS-685: a step only the person takes that holds a ticket's build (held_outside) is a step item too
{
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, held_outside: by, park: { question: `held by orchestrator: blocked by ${by}` } });
  const input = { key: 'OPS-7', category: 'new', type: 'Task', summary: 'Record the webhook payload', labels: ['ben-input'] };
  const code = { key: 'CODE-1', category: 'indeterminate', type: 'Story', summary: 'Build the gateway' };
  put('lambda685', { port: 5685, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: { 'H-1': held('OPS-7'), 'H-3': held('CODE-1') },
    triage: { 'H-1': { blockers: [input] }, 'H-3': { blockers: [code] } } });
  const la = () => N.collect({ word: 'lambda685' }).items;
  t('DS-685 AC1 one step item for the input step holding a ticket\'s build, and none for the ticket itself', la().map((i) => `${i.t.key} ${i.kind}`).join(), 'step:OPS-7 step');
  t('DS-685 AC1 it names the ticket as waiting to start on it', la()[0]?.need,
    'OPS-7 ("Record the webhook payload") is a step only you can take, and one ticket waits to start on it: H-1. Do it and move OPS-7 to Done in Jira; the next pass that reads it lifts the hold, and H-1 can start');
  t('DS-685 AC3 a ticket held behind a code ticket in no batch gets no step item (nor any item: it waits on that ticket)', la().some((i) => /CODE-1|H-3/.test(`${i.t.key} ${i.need}`)), false);
  const laCount = () => N.needsCount(loadRepos().find((r) => r.name === 'lambda685'));
  t('DS-685 AC5 desk-q counts the step once, as needing you, and not the ticket waiting on it as a second', `${laCount().shown} ${laCount().rows.length}`, '1 0');
  // AC4: the triage record now reads the step Done, so it holds nothing as a step and leaves the list.
  writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__lambda685', 'triage', 'H-1.json'), JSON.stringify({ ticket: 'H-1', epic: null, blockers: [{ ...input, category: 'done' }] }));
  t('DS-685 AC4 once the triage record reads the step Done, its item leaves needs-you', `${la().filter((i) => i.kind === 'step').length} ${laCount().shown}`, '0 0');
  // AC2: the same step also holds a second ticket's merge.
  put('nu685', { port: 5686, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: { 'H-1': held('OPS-7'),
    'H-2': { state: 'done', lane: 'A', result: { pr: 91 }, pr_status: { pr: 91, state: 'OPEN', isDraft: false, checks: [] }, merge_after: 'OPS-7' } },
    triage: { 'H-1': { blockers: [input] }, 'H-2': { blockers: [input] } } });
  const nu = N.collect({ word: 'nu685' }).items;
  t('DS-685 AC2 one item for a step holding one ticket\'s build and another\'s merge', nu.map((i) => `${i.t.key} ${i.kind}`).join(), 'step:OPS-7 step');
  t('DS-685 AC2 it names one ticket waiting to start and the other waiting to merge', nu[0]?.need,
    'OPS-7 ("Record the webhook payload") is a step only you can take, and one ticket waits to start on it: H-1, and one waits to merge on it: PR #91 (H-2). Do it and move OPS-7 to Done in Jira; the next pass that reads it lifts the hold, and H-1 can start, and you merge them, each pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge --repo acme/nu685 && gh pr merge <n> --repo acme/nu685 --match-head-commit <sha>)');
  t('DS-685 AC2 its put-off inputs name both tickets waiting on it', nu[0]?.waiting.join(), 'H-1,H-2');
  // Held behind the step and behind a blocker that needs its own action, the ticket keeps its own item
  // for that blocker; released from the step by hand (held_outside left behind) and held again, the
  // step no longer holds it.
  put('mu685', { port: 5687, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: {
    'B-9': { state: 'done', lane: 'A', result: { pr: 99 }, pr_status: { pr: 99, state: 'CLOSED' } },
    'H-4': { ...held('OPS-7'), held_by: 'OPS-7|B-9' },
    'H-5': { ...held('OPS-7'), held_by: 'B-9', park: { question: 'held by orchestrator: blocked by B-9' } } },
    triage: { 'H-4': { blockers: [input] }, 'H-5': { blockers: [input] } } });
  const mu = N.collect({ word: 'mu685' }).items;
  t('DS-685 a step never hides another blocker that needs you: the ticket keeps its own item for it', mu.some((i) => i.t.key === 'H-4' && /#99 was closed unmerged: let it start/.test(i.need)), true);
  t('DS-685 the step item names only the ticket its held_by still holds behind it', mu.find((i) => i.kind === 'step')?.waiting.join(), 'H-4');
  // The ticket the step holds is drawn behind the step: under Waiting while the step needs the person
  // (DS-1376: Needs you lists the step, counted once), and behind what was put off once the step is put off with not-now.
  put('xi685', { port: 5688, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: { 'H-6': held('OPS-7') }, triage: { 'H-6': { blockers: [input] } } });
  const xi = () => loadRepos().find((r) => r.name === 'xi685');
  const xiGroup = () => { let g = null; for (const l of strip(repoScreen(xi())).split('\n')) { const h = l.match(/^ {2}(Needs you|Put off|Behind what you put off|Waiting|Ready|Running|Merging) · \d+$/); if (h) g = h[1]; else if (/^ +\S+ {2}H-6 /.test(l)) return g; } return null; };
  t('DS-685 AC5 DS-1376 AC3 the held ticket is a step row, drawn under Waiting', `${N.needsCount(xi()).stepRows.map((x) => x.t.key).join()} ${xiGroup()}`, 'H-6 Waiting');
  const xiOff = N.record({ word: 'xi685', ticket: 'step:OPS-7', action: 'not-now', text: 'Ben Lavender' });
  t('DS-685 AC5 the step put off, the ticket it holds is drawn behind it and counted nowhere', `${xiOff.ok} ${N.needsCount(xi()).stepRows.length} ${N.needsCount(xi()).shown} ${N.needsCount(xi()).putOff} ${xiGroup()}`, 'true 0 0 1 Behind what you put off');
  // Put off counts one per put-off, however many lines the register held for it, and a ticket held
  // behind one is headed apart.
  {
    const dir = join(env.HOME, '.desk-autopilot', 'acme__xi685');
    const line = `${JSON.stringify([...NN.readRegister(dir).entries.values()][0])}\n`;
    writeFileSync(NN.notNowPath(dir), line.repeat(3));
    const lines = strip(repoScreen(xi())).split('\n');
    const headed = (name) => Number(lines.find((l) => l.startsWith(`  ${name} · `))?.split(' · ')[1] ?? 0);
    const unique = NN.readRegister(dir).entries.size;
    const { repoJson } = await import('../desk/bin/desk-q-json.mjs');
    t('DS-1802 AC3 desk-q\'s Put off heading and count equal the register\'s unique entries', `${unique} ${headed('Put off')} ${N.needsCount(xi()).putOff}`, '1 1 1');
    t('DS-1802 AC3 the ticket held behind it is under a heading of its own', headed('Behind what you put off'), 1);
    t('DS-1802 the ticket\'s group in the JSON is still putoff', repoJson(loadRepos(), xi()).tickets.map((x) => `${x.key} ${x.group}`).join(), 'H-6 putoff');
    // The entries that hide nothing are not put off: a claim, the step's own entry once the item is
    // dropped (neither counted nor listed), and one past its deadline or whose inputs changed, which
    // Needs you lists again.
    const own = JSON.parse(line);
    const others = [{ key: NN.questionKey('follow:H-6 claim'), question: 'follow:H-6 claim', ticket: 'H-6', at: own.at, claim: { item: 'follow:H-6', session: 's1' } }];
    const seen = (e) => {
      writeFileSync(NN.notNowPath(dir), [e, e, ...others].map((l) => `${JSON.stringify(l)}\n`).join(''));
      const nc = N.needsCount(xi());
      return `${NN.readRegister(dir).entries.size} ${nc.putOff} ${nc.shown}`;
    };
    t('DS-1802 AC3 of two entries, only the one in force counts as put off', seen(own), '2 1 0');
    t('DS-1802 AC3 dropped, the step\'s entry is neither counted as put off nor listed', seen({ ...own, dismissed: true }), '2 0 0');
    t('DS-1802 AC3 past its deadline it is asked again, not counted', seen({ ...own, deadline: '2026-01-08T09:00:00.000Z' }), '2 0 1');
    t('DS-1802 AC3 and so is one whose inputs changed', seen({ ...own, inputs: { was: 'other' }, hash: NN.inputsHash({ was: 'other' }) }), '2 0 1');
    writeFileSync(NN.notNowPath(dir), line);
  }
  // DS-1113 AC1: the digest lists it from putOffItems, with who put it off, when, and what it holds.
  t('DS-1113 AC1 putOffItems lists the put-off step with its key, kind, owner, date and held count',
    N.putOffItems(xi()).map((i) => `${i.key} ${i.kind} ${i.by} ${typeof i.at} ${i.held}`).join(' | '), 'OPS-7 step Ben Lavender string 1');
}

// The pass undrafted a PR on the desk-review a worker posted, so nothing is left for the person.
put('tau', { port: 4300, beat: 1, supervised: true, tickets: {
  'V-1': { ...landed(61), undraft: { call: 'ready', sha: 'a', pr: 61 } },
  'V-2': { ...landed(62), undraft: { call: 'person', why: 'no review stating "no findings" is posted on it', action: 'review #62', sha: 'a', pr: 62 } },
} });
t('DS-439 AC3 needs-you lists nothing for a PR the pass undrafted; negative control: one the pass left to the person is listed',
  N.collect({ word: 'tau' }).items.map((i) => i.t.key).join(), 'V-2');

// DS-509 AC5: a merged ticket's follow-on steps are the person's, listed once its PR has merged.
{
  const merged = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, ...more });
  const STEP509 = { step: 'run provision-telnyx-assistant.ts --env staging', row: 'staging-write' };
  put('upsilon509', { port: 4400, beat: 1, supervised: true, merge: 'yes', tickets: {
    'F-1': merged(81, { follow_on: [STEP509] }),
    'F-2': merged(82, { follow_on: [STEP509], follow_on_done: minsAgo(1) }),
    'F-3': { state: 'done', lane: 'A', result: { pr: 83 }, follow_on: [STEP509] },
    'F-4': merged(84),
  } });
  const fi = () => N.collect({ word: 'upsilon509' }).items.filter((i) => i.kind === 'follow');
  const f1 = fi();
  t('DS-509 AC5 only the merged ticket with steps not yet run is listed', f1.map((i) => i.t.key).join(), 'follow:F-1');
  t('DS-509 AC5 DS-788 AC2 AC4 AC6 it says the code is on the default branch since the merge, and names the step and its §3 row and value once',
    `${/^F-1 is on main since \d{4}-\d\d-\d\d\. Check: run provision-telnyx-assistant\.ts --env staging \(§3 staging-write is "[a-z]+"\)\. Then say done\.$/.test(f1[0]?.need ?? '')} ${(f1[0]?.need ?? '').split('§3').length - 1}`, 'true 1');
  const nc509 = N.needsCount(loadRepos().find((r) => r.slug === 'acme__upsilon509'));
  t('DS-509 AC5 issue-1936 AC1 a step naming a §3 row is the person\'s: desk-q counts it as needing them, not as a check for a session',
    `${f1[0]?.who} ${nc509.shown} ${nc509.items.map((f) => f.t.key).join()} ${nc509.follows.length} ${nc509.checking.length}`, 'person 1 follow:F-1 0 0');
  const done509 = N.record({ word: 'upsilon509', ticket: 'follow:F-1', action: 'done' });
  t('DS-509 AC5 done records it run and takes it off the list', `${done509.ok} ${typeof queueOf('upsilon509').tickets['F-1'].follow_on_done} ${fi().length}`, 'true string 0');
}

// issue-1936 AC1 AC3: needs-you list puts the person's follow item first, then a For a session line and
// the item a session can do; with only a session's item it says Nothing needs you, then For a session.
{
  const merged = (pr, step) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, follow_on: [{ step, row: null }] });
  put('split1936', { port: 4936, beat: 1, supervised: true, merge: 'yes', tickets: {
    'S-1': merged(81, 'check `node desk/bin/export.mjs` writes the export'),
    'S-2': merged(82, 'check the invoice totals look right'),
  } });
  const c = N.collect({ word: 'split1936' });
  t('issue-1936 AC1 each follow item records who can do it',
    c.items.filter((i) => i.kind === 'follow').map((i) => `${i.t.key} ${i.who}`).sort().join(), 'follow:S-1 agent,follow:S-2 person');
  const ls = N.listText(c).split('\n');
  const personAt = ls.findIndex((l) => /follow:S-2 .*invoice totals/.test(l)), sessionAt = ls.findIndex((l) => l.startsWith('For a session: 1 check ')),
    agentAt = ls.findIndex((l) => /follow:S-1 .*export\.mjs/.test(l)), countAt = ls.findIndex((l) => /^1 item in 1 repo\./.test(l));
  t('issue-1936 AC1 the person\'s item, its count, then the For a session line and the session\'s item',
    `${personAt >= 0} ${countAt > personAt} ${sessionAt > countAt} ${agentAt > sessionAt}`, 'true true true true');
  const json = N.listItems({ word: 'split1936', reads: null });
  t('issue-1936 AC1 AC2 list --json counts only the person\'s item, and gives who and the for_session count',
    `${json.count} ${json.for_session} ${json.items.filter((i) => i.kind === 'follow').map((i) => `${i.key} ${i.who}`).sort().join()}`, '1 1 follow:S-1 agent,follow:S-2 person');
  put('solo1936', { port: 4937, beat: 1, supervised: true, merge: 'yes', tickets: { 'S-1': merged(81, 'check `node desk/bin/export.mjs` writes the export') } });
  const solo = N.listText(N.collect({ word: 'solo1936' })).split('\n');
  t('issue-1936 AC1 only a session\'s item: Nothing needs you, then For a session and the item',
    `${solo[0]} | ${solo[1]?.startsWith('For a session: 1 check after merge a session can run or read;')} ${/follow:S-1 /.test(solo[2] ?? '')}`, 'Nothing needs you in solo1936. | true true');
}

// Every item desk-q counts has a Queue row, even when every ticket is done.
{
  const merged = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, ...more });
  put('phi934', { port: 4410, beat: 1, supervised: true, merge: 'yes', tickets: {
    'P-1': merged(71, { follow_on: [{ step: 'check `node desk/bin/totals.mjs` prints the invoice totals', row: null }] }),
  } });
  const scr = () => strip(repoScreen(loadRepos().find((r) => r.slug === 'acme__phi934')));
  t('DS-934 issue-1687 AC1 every ticket done: the follow item is a For a session row, not counted as needing you, and the Queue does not say there is nothing',
    `${N.needsCount(loadRepos().find((r) => r.slug === 'acme__phi934')).shown} ${/For a session · 1\b/.test(scr())} ${/Needs you ·/.test(scr())} ${/P-1 +▹ check +(\d+[dhm]( \d+[hm])? +)?Check: check `?node desk\/bin\/totals/.test(scr())} ${scr().includes('No unfinished tickets')}`, '0 true false true false');
  N.record({ word: 'phi934', ticket: 'follow:P-1', action: 'not-now' });
  t('DS-934 put off, it is a grey Put off row, and the Queue still does not say there is nothing',
    `${/Put off · 1\b/.test(scr())} ${/P-1 +◇ put off/.test(scr())} ${/Needs you ·/.test(scr())} ${scr().includes('No unfinished tickets')}`, 'true true false false');
  const phiCount = () => N.needsCount(loadRepos().find((r) => r.slug === 'acme__phi934'));
  const dropP1 = N.record({ word: 'phi934', ticket: 'P-1', action: 'drop' });
  t('issue-1419 AC3 a put-off follow check drops by the ticket key its Put off row shows',
    `${dropP1.ok} ${/^\S+ follow:P-1: dropped \(.*not-now\.jsonl\)/.test(dropP1.line)} ${/Put off/.test(scr())} ${phiCount().offItems.length} ${phiCount().shown}`, 'true true false 0 0');
  put('phi934', { port: 4410, beat: 1, supervised: true, merge: 'yes', tickets: {
    'P-1': merged(71, { follow_on: [{ step: 'check `node desk/bin/refunds.mjs` prints the refund totals', row: null }] }),
  } });
  t('issue-1419 a dropped item comes back once what it keys to changes, as a put-off one does',
    `${phiCount().follows.length} ${/P-1 +▹ check .*Check: check `?node desk\/bin\/refunds/.test(scr())}`, '1 true');
  // issue-1687 AC2: a session takes the check on (claim <item> --by <session>): it shows as checking
  // (<session>), counted in `checking`, not `follows`; it lapses once the session's transcript is gone or
  // idle past §3b Release idle claims after (12 hours unset), and done clears it.
  const TR1687 = join(env.HOME, '.claude', 'projects', '-x', 'sess-1687.jsonl');
  const badId = N.claim({ word: 'phi934', item: 'follow:P-1', session: 'not a session' });
  t('issue-1687 AC2 claim refuses a --by that is not a session id', `${badId.ok} ${/--by wants a session id/.test(badId.line)}`, 'false true');
  const noTr = N.claim({ word: 'phi934', item: 'follow:P-1', session: 'sess-1687' });
  t('issue-1687 AC2 claim refuses a session with no transcript here, and claims nothing',
    `${noTr.ok} ${/no transcript for session sess-1687/.test(noTr.line)} ${phiCount().checking.length} ${phiCount().follows.length}`, 'false true 0 1');
  const noItem = N.claim({ word: 'phi934', item: 'follow:P-9', session: 'sess-1687' });
  t('issue-1687 AC2 claim refuses an item that is not a listed check after merge', `${noItem.ok} ${/no check after merge or parked ticket in \S+ is listed as follow:P-9/.test(noItem.line)}`, 'false true');
  mkdirSync(dirname(TR1687), { recursive: true });
  writeFileSync(TR1687, '{}\n');
  const claimed = cli('claim', 'phi934', 'follow:P-1', '--by', 'sess-1687');
  t('issue-1687 AC2 claim <item> --by <session> records it, and says it is out of the count until done or idle',
    `${claimed.code} ${/follow:P-1: claimed by session sess-1687\. desk-q shows it as checking \(sess-1687\) and leaves it out of your count until it is done, or session sess-1687 has been idle past §3b Release idle claims after \(12 hours\), and for 7 days at most\.$/.test(claimed.out.trim())}`, '0 true');
  t('issue-1687 AC2 claimed, it is in checking, not follows, and not shown',
    `${phiCount().shown} ${phiCount().follows.length} ${phiCount().checking.map((f) => `${f.t.key} ${f.item.claim.session}`).join()}`, '0 0 follow:P-1 sess-1687');
  t('issue-1687 AC2 its Queue row says checking (<session>), still under For a session',
    `${/For a session · 1\b/.test(scr())} ${/P-1 +▹ check .*checking \(sess-1687\) · Check: /.test(scr())}`, 'true true');
  const listed1687 = here('list', 'phi934');
  t('issue-1687 AC2 needs-you list leaves a claimed check out of the items and names who is checking it',
    `${N.collect({ word: 'phi934' }).items.some((i) => i.t.key === 'follow:P-1')} ${/Checking \(sess-1687\): follow:P-1/.test(listed1687.out)}`, 'false true');
  t('issue-1687 AC2 the not-now list leaves the claim entry out', spawnSync(process.execPath, [join(REAL_BIN, 'not-now.mjs'), 'list'], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_STATE: join(env.HOME, '.desk-autopilot', 'acme__phi934') } }).stdout.includes('claim'), false);
  // Idle past 12 hours, the claim lapses: the check needs the person again.
  const old = (NOW - 13 * 3600e3) / 1000;
  NN.addClaim({ item: 'follow:P-1', session: 'sess-1687', ticket: 'P-1', at: new Date(NOW - 13 * 3600e3).toISOString() }, join(env.HOME, '.desk-autopilot', 'acme__phi934'));
  utimesSync(TR1687, old, old);
  t('issue-1687 AC2 a claim whose session is idle past §3b Release idle claims after lapses', `${phiCount().checking.length} ${phiCount().follows.length}`, '0 1');
  // A fresh claim, live while its transcript is there, lapses once the transcript is gone, whatever its age.
  writeFileSync(TR1687, '{}\n');
  NN.addClaim({ item: 'follow:P-1', session: 'sess-1687', ticket: 'P-1', at: new Date().toISOString() }, join(env.HOME, '.desk-autopilot', 'acme__phi934'));
  t('issue-1687 AC2 a fresh claim with its transcript there is live', phiCount().checking.length, 1);
  rmSync(TR1687);
  t('issue-1687 AC2 a claim whose session has no transcript lapses', `${phiCount().checking.length} ${phiCount().follows.length}`, '0 1');
  writeFileSync(TR1687, '{}\n');
  t('issue-1687 AC2 claimed again', N.claim({ word: 'phi934', item: 'P-1', session: 'sess-1687' }).ok && phiCount().checking.length, 1);
  // DS-1502 AC1: a check claimed for a person (claim <item> --for <person>) shows as checking (<person>),
  // and lapses §3b Release idle claims after (hours) from the claim, as it has no transcript.
  const badPerson = N.claim({ word: 'phi934', item: 'P-1', person: 'two words' });
  t('DS-1502 AC1 claim refuses a --for that is not one word', `${badPerson.ok} ${/--for wants a person's name as one word/.test(badPerson.line)}`, 'false true');
  const forAvi = cli('claim', 'phi934', 'follow:P-1', '--for', 'avi');
  t('DS-1502 AC1 claim <item> --for <person> records it for that person, out of the count for 12 hours',
    `${forAvi.code} ${/follow:P-1: claimed for avi\. desk-q shows it as checking \(avi\) and leaves it out of your count until it is done, or for 12 hours \(§3b Release idle claims after\), and for 7 days at most\.$/.test(forAvi.out.trim())}`, '0 true');
  t('DS-1502 AC1 claimed for a person, it is in checking with the person, and its Queue row says checking (<person>)',
    `${phiCount().checking.map((f) => `${f.t.key} ${f.item.claim.person}`).join()} ${/P-1 +▹ check .*checking \(avi\) · Check: /.test(scr())} ${/Checking \(avi\): follow:P-1.*claimed for them/.test(here('list', 'phi934').out)}`, 'follow:P-1 avi true true');
  NN.addClaim({ item: 'follow:P-1', person: 'avi', ticket: 'P-1', at: new Date(NOW - 13 * 3600e3).toISOString() }, join(env.HOME, '.desk-autopilot', 'acme__phi934'));
  t('DS-1502 AC1 a person\'s claim lapses 12 hours after it was made', `${phiCount().checking.length} ${phiCount().follows.length}`, '0 1');
  t('DS-1502 claimed by the session again', N.claim({ word: 'phi934', item: 'P-1', session: 'sess-1687' }).ok && phiCount().checking.length, 1);
  const done1687 = N.record({ word: 'phi934', ticket: 'follow:P-1', action: 'done' });
  t('issue-1687 AC2 done on a claimed check records it and clears the claim',
    `${done1687.ok} ${phiCount().checking.length} ${phiCount().follows.length} ${NN.claimOf(NN.readRegister(join(env.HOME, '.desk-autopilot', 'acme__phi934')), 'follow:P-1')}`, 'true 0 0 null');
  // A batch's base-push item is the repo's, not a ticket's, and is a Needs you row all the same.
  put('chi934', { port: 4411, beat: 1, supervised: true, batch: { base: 'feat/x', base_push_ask: { since: minsAgo(40), base: 'feat/x', source: 'main' } },
    tickets: { 'C-1': { state: 'triaged', lane: 'A' } } });
  const bpScr = () => strip(repoScreen(loadRepos().find((r) => r.slug === 'acme__chi934')));
  t('DS-934 a base-push item is a Needs you row, matching the count',
    `${N.needsCount(loadRepos().find((r) => r.slug === 'acme__chi934')).shown} ${/Needs you · 1\b/.test(bpScr())} ${/base-push +◆ needs you +feat\/x is behind main/.test(bpScr())}`, '1 true true');
  const chiOff = N.record({ word: 'chi934', ticket: 'base-push', action: 'not-now' });
  t('issue-1419 a put-off base-push hold sits under Put off', `${chiOff.ok} ${/Put off · 1\b/.test(bpScr())}`, 'true true');
  const chiDrop = N.record({ word: 'chi934', ticket: 'base-push', action: 'drop' });
  t('issue-1419 AC3 a put-off base-push hold drops too, and leaves Put off',
    `${chiDrop.ok} ${/Put off/.test(bpScr())} ${N.needsCount(loadRepos().find((r) => r.slug === 'acme__chi934')).offItems.length}`, 'true false 0');
  N.record({ word: 'chi934', ticket: 'base-push', action: 'not-now' });
  t('DS-934 put off, the base-push item is a Put off row', `${/Put off · 1\b/.test(bpScr())} ${/base-push +◇ put off/.test(bpScr())} ${/Needs you ·/.test(bpScr())}`, 'true true false');
  const chiDone = N.record({ word: 'chi934', ticket: 'base-push', action: 'done' });
  t('issue-1494 done on a put-off base-push approve, which has no done action, is refused naming what it takes and that drop closes it',
    `${chiDone.ok} ${/ base-push: done is not an action for a put-off base-push item, so nothing was recorded\. It takes approve, and drop closes it\.$/.test(chiDone.line)} ${/Put off · 1\b/.test(bpScr())}`, 'false true true');
}

// DS-1552 AC1 AC2: a claimed check the batch's archive waits on (its ticket stamped promoted_at by the
// archive check) names that wait and its age, comes first in the claiming session's own list, and lapses
// once the claim has held the wait past §3b Release idle claims after, however active the session is.
{
  const state = join(env.HOME, '.desk-autopilot', 'acme__hold1552');
  const TR = join(env.HOME, '.claude', 'projects', '-x', 'sess-1552.jsonl');
  mkdirSync(dirname(TR), { recursive: true });
  writeFileSync(TR, '{}\n');
  put('hold1552', { port: 4552, beat: 1, supervised: true, merge: 'yes', tickets: {
    'H-1': { state: 'done', lane: 'A', result: { pr: 91 }, merged_at: minsAgo(30 * 60), promoted_at: minsAgo(20 * 60), pr_status: { pr: 91, state: 'MERGED', merged_at: minsAgo(30 * 60) },
      follow_on: [{ step: 'check the Sentry cron reports ok', row: null }] },
  } });
  const r1552 = () => loadRepos().find((r) => r.slug === 'acme__hold1552');
  NN.addClaim({ item: 'follow:H-1', session: 'sess-1552', ticket: 'H-1', at: new Date(NOW - 60 * 60e3).toISOString() }, state);
  t('DS-1552 holdingOf names the batch archive and when it began waiting', N.holdingOf(r1552().q, 'follow:H-1')?.flow, 'batch hold1552-batch\'s archive');
  t('DS-1552 nothing waits on a check whose ticket the archive check has not stamped', N.holdingOf({ batch: 'b', tickets: { X: { merged_at: minsAgo(5), follow_on: [{ step: 's' }] } } }, 'follow:X'), null);
  const c = N.collect({ word: 'hold1552' });
  t('DS-1552 AC1 a claim held for an hour is live, and its checking entry carries what it holds',
    c.checking.map((i) => `${i.t.key} ${i.claim.session} ${i.holding?.flow}`).join(), 'follow:H-1 sess-1552 batch hold1552-batch\'s archive');
  const other = N.listText(c, Date.now(), 'sess-other');
  t('DS-1552 AC1 the claim\'s line in needs-you names what waits on it and for how long',
    /Checking \(sess-1552\): follow:H-1, a check after merge that session took on, holding batch hold1552-batch's archive for 20h\./.test(other), true);
  const mine = N.listText(N.collect({ word: 'hold1552' }), Date.now(), 'sess-1552').split('\n');
  t('DS-1552 AC1 the claiming session\'s list shows it first, under claimed by you, holding the archive',
    `${mine[0]} | ${/ follow:H-1 follow 20h \| .*Sentry cron.* \| holding batch hold1552-batch's archive for 20h: check it, then record \S+ follow:H-1 done/.test(mine[1])} | ${mine.slice(2).some((l) => l.includes('Checking (sess-1552)'))}`,
    'Claimed by you, holding batch hold1552-batch\'s archive: | true | false');
  // Held 13 hours, with the session still writing its transcript: released to the person all the same.
  NN.addClaim({ item: 'follow:H-1', session: 'sess-1552', ticket: 'H-1', at: new Date(NOW - 13 * 3600e3).toISOString() }, state);
  writeFileSync(TR, '{}\n');
  const late = N.collect({ word: 'hold1552' });
  t('DS-1552 AC2 a claim that has held the archive past 12 hours lapses though its session is active: the check is the person\'s again',
    `${late.checking.length} ${late.items.some((i) => i.t.key === 'follow:H-1')}`, '0 true');
  t('DS-1552 AC2 heldPast counts from the claim or the start of the wait, whichever is later, and 0 never releases',
    [N.heldPast({ at: new Date(NOW - 13 * 3600e3).toISOString() }, { since: NOW - 20 * 3600e3 }, 12, NOW), N.heldPast({ at: new Date(NOW - 13 * 3600e3).toISOString() }, { since: NOW - 3600e3 }, 12, NOW),
      N.heldPast({ at: new Date(NOW - 13 * 3600e3).toISOString() }, { since: NOW - 20 * 3600e3 }, 0, NOW), N.heldPast({ at: new Date(NOW - 13 * 3600e3).toISOString() }, null, 12, NOW)].join(),
    'true,false,false,false');
}

// DS-1862: a claimed check can be read whole (list --item, list --json, claimed), and one whose claim a pass
// lapsed (pass/check-claims.mjs) is the person's again, saying so, though a session could run it.
{
  const state = join(env.HOME, '.desk-autopilot', 'acme__read1862');
  for (const s of ['sess-a1862', 'sess-b1862']) { mkdirSync(join(env.HOME, '.claude', 'projects', '-x'), { recursive: true }); writeFileSync(join(env.HOME, '.claude', 'projects', '-x', `${s}.jsonl`), '{}\n'); }
  const merged = (pr, step) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(9 * 1440), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(9 * 1440) }, follow_on: [{ step, row: null }] });
  put('read1862', { port: 4862, beat: 1, supervised: true, merge: 'yes', tickets: {
    'R-1': merged(61, 'check `node desk/bin/export.mjs` writes the export'), 'R-2': merged(62, 'check `node desk/bin/totals.mjs` prints the totals'),
    'R-3': merged(63, 'check `node desk/bin/refunds.mjs` prints the refunds'),
  } });
  const newer = minsAgo(2 * 1440), older = minsAgo(3 * 1440), oldest = minsAgo(8 * 1440);
  NN.addClaim({ item: 'follow:R-1', session: 'sess-a1862', ticket: 'R-1', at: newer }, state);
  NN.addClaim({ item: 'follow:R-2', session: 'sess-b1862', ticket: 'R-2', at: older }, state);
  const one = N.run(['list', '--no-settle', '--item', 'follow:R-1', 'read1862'], { reads: null }).out;
  t('DS-1862 AC1 list --item on a claimed check prints its text, its repo, who claimed it and when, and no other check',
    `${/ follow:R-1 \([^)]*read1862\) /.test(one.split('\n')[0])} ${one.includes(`claimed by session sess-a1862 2d ago, at ${newer}`)} ${one.includes('Check: check `node desk/bin/export.mjs` writes the export.')} ${one.includes('R-2')}`, 'true true true false');
  const json = JSON.parse(N.run(['list', '--json', '--no-settle', 'read1862'], { reads: null }).out).checking ?? [];
  const j1 = json.find((i) => i.key === 'follow:R-1') ?? {};
  t('DS-1862 AC1 list --json gives every claimed check with the same',
    `${json.length} ${/read1862/.test(j1.repo)} ${j1.session} ${j1.claimed_at === newer} ${!!j1.question?.includes('desk/bin/export.mjs')}`, '2 true sess-a1862 true true');
  NN.addClaim({ item: 'follow:R-3', session: 'sess-a1862', ticket: 'R-3', at: oldest }, state);
  const claimed = (...a) => N.run(['claimed', ...a]).out.trim().split('\n');
  t('DS-1862 AC3 claimed lists each claimed check with its text and age, oldest first',
    claimed('read1862').map((l) => `${/follow:(R-\d)/.exec(l)?.[1]} ${/ (\d+d) ago/.exec(l)?.[1]} ${/Check: check `node desk\/bin\/(\w+)/.exec(l)?.[1]}`).join(), 'R-3 8d refunds,R-2 3d totals,R-1 2d export');
  t('DS-1862 AC3 --by keeps only that session\'s, with or without a repo',
    `${claimed('read1862', '--by', 'sess-b1862').map((l) => /follow:(R-\d)/.exec(l)?.[1]).join()} ${claimed('--by', 'sess-b1862').map((l) => /follow:(R-\d)/.exec(l)?.[1]).join()} ${claimed('read1862', '--by', 'sess-none')[0]}`,
    'R-2 R-2 No check after merge is claimed by sess-none in read1862.');
  t('DS-1862 AC3 an argument it does not take is refused with the usage', N.run(['claimed', 'read1862', '--by']).code, 11);
  // A put-off check stays put off when a claim on it lapses.
  const c3 = NN.claimsIn(NN.readRegister(state)).find((c) => c.item === 'follow:R-3');
  t('DS-1862 AC2 before a pass lapses it, it is still claimed and not the person\'s', N.needsCount(loadRepos().find((r) => r.slug === 'acme__read1862')).shown, 0);
  t('DS-1862 AC2 a claim made since it was read is not lapsed', `${NN.lapseClaim({ ...c3, at: newer }, state)} ${NN.claimOf(NN.readRegister(state), 'follow:R-3')?.session}`, 'false sess-a1862');
  t('DS-1862 AC2 a lapse is recorded once', `${NN.lapseClaim(c3, state)} ${NN.lapseClaim(c3, state)}`, 'true false');
  const nc = N.needsCount(loadRepos().find((r) => r.slug === 'acme__read1862'));
  t('DS-1862 AC2 lapsed, it is counted as the person\'s, not under For a session', `${nc.shown} ${nc.items.map((f) => f.t.key).join()} ${nc.follows.length} ${nc.checking.length}`, '1 follow:R-3 0 2');
  const list = N.listText(N.collect({ word: 'read1862' }));
  t('DS-1862 AC2 the list gives its text and says the claim lapsed unrun',
    new RegExp(`follow:R-3 follow .*desk/bin/refunds\\.mjs.*Session sess-a1862 claimed it on ${oldest.slice(0, 10)}, and the claim lapsed unrun after 7 days\\. Then say done\\.`).test(list) && !list.includes('For a session:'), true);
  t('DS-1862 claimed again, it is that session\'s to check and no longer says a claim lapsed',
    `${N.claim({ word: 'read1862', item: 'follow:R-3', session: 'sess-b1862' }).ok} ${N.collect({ word: 'read1862' }).checking.find((i) => i.t.key === 'follow:R-3')?.need.includes('lapsed')}`, 'true false');
  N.record({ word: 'read1862', ticket: 'follow:R-3', action: 'not-now' });
  NN.addClaim({ item: 'follow:R-3', session: 'sess-b1862', ticket: 'R-3', at: oldest }, state);
  t('DS-1862 AC3 a claimed check that is put off is listed too', claimed('read1862')[0].includes('follow:R-3'), true);
  // What list --item prints for claimed check `key` first, and list --json's `checking` entry for it.
  const listed = (key, ...word) => ({ text: N.run(['list', '--no-settle', '--item', key, ...word], { reads: null }).out.split('\n')[0],
    json: JSON.parse(N.run(['list', '--json', '--no-settle', ...word], { reads: null }).out).checking.find((i) => i.key === key) ?? {} });
  const off3 = listed('follow:R-3', 'read1862');
  t('DS-1862 AC1 put off, a claimed check still prints its text, who claimed it and when, in both forms',
    `${off3.text.includes(`claimed by session sess-b1862 8d ago, at ${oldest}`)} ${off3.text.includes('desk/bin/refunds.mjs')} ${off3.json.session} ${off3.json.claimed_at === oldest} ${!!off3.json.question?.includes('desk/bin/refunds.mjs')}`, 'true true sess-b1862 true true');
  // A quiet repo, which an unscoped list does not show: its claimed checks are read all the same.
  put('quiet1862', { port: 4863, beat: 120, tickets: { 'Q-1': merged(64, 'check `node desk/bin/quiet.mjs` prints the quiet total') } });
  NN.addClaim({ item: 'follow:Q-1', session: 'sess-a1862', ticket: 'Q-1', at: newer }, join(env.HOME, '.desk-autopilot', 'acme__quiet1862'));
  const q1 = listed('follow:Q-1');
  t('DS-1862 AC1 with no repo named, a claimed check in a repo the home screen does not show is printed in both forms',
    `${N.collect().scope.some((r) => r.name === 'quiet1862')} ${/quiet1862\) claimed by session sess-a1862 2d ago/.test(q1.text)} ${q1.text.includes('desk/bin/quiet.mjs')} ${/quiet1862/.test(q1.json.repo)} ${q1.json.session} ${q1.json.claimed_at === newer} ${!!q1.json.question?.includes('desk/bin/quiet.mjs')}`,
    'false true true true sess-a1862 true true');
  NN.lapseClaim(NN.claimsIn(NN.readRegister(state)).find((c) => c.item === 'follow:R-3'), state);
  t('DS-1862 a put-off check stays put off when a claim on it lapses', N.collect({ word: 'read1862' }).items.some((i) => i.t.key === 'follow:R-3'), false);
  const doneR3 = N.record({ word: 'read1862', ticket: 'follow:R-3', action: 'done' });
  t('DS-1862 done ends the lapsed claim\'s record', `${doneR3.ok} ${NN.lapsedClaimOf(NN.readRegister(state), 'follow:R-3')}`, 'true null');
}

// issue-1745 AC2: a parked ticket's question a batch session claims (claim <KEY> --by <session>) is a
// Waiting row, "being handled by <session>", out of the count; parked again after the claim, it needs
// the person again.
{
  put('kappa1745', { port: 4745, beat: 1, supervised: true, tickets: { 'K-1': parked('A', 30, 'Dispatch e2e.yml and answer with the run id') } });
  const repo = () => loadRepos().find((r) => r.slug === 'acme__kappa1745');
  const scr = () => strip(repoScreen(repo()));
  const groupOfK1 = () => { let g = null; for (const l of scr().split('\n')) { const h = l.match(/^ {2}(Needs you|Waiting|Ready|Running|Merging) · \d+$/); if (h) g = h[1]; else if (/^ +\S+ {2}K-1 /.test(l)) return g; } return null; };
  t('issue-1745 AC3 unclaimed, the parked ticket needs you: counted, under Needs you, and the header says so',
    `${N.needsCount(repo()).shown} ${groupOfK1()} ${/◆ 1 ticket needs you/.test(scr())}`, '1 Needs you true');
  const TR1745 = join(env.HOME, '.claude', 'projects', '-x', 'sess-1745.jsonl');
  mkdirSync(dirname(TR1745), { recursive: true });
  writeFileSync(TR1745, '{}\n');
  const claimed = N.claim({ word: 'kappa1745', item: 'K-1', session: 'sess-1745' });
  t('issue-1745 AC2 claim takes a parked ticket\'s key, and says where desk-q shows it',
    `${claimed.ok} ${/ K-1: claimed by session sess-1745\. desk-q shows it under Waiting as being handled by sess-1745 and leaves it out of your count until it is answered, or session sess-1745 has been idle past §3b Release idle claims after \(12 hours\)\.$/.test(claimed.line)}`, 'true true');
  t('issue-1745 AC2 AC3 claimed, it leaves the count and the header, and is a Waiting row being handled by the session',
    `${N.needsCount(repo()).shown} ${groupOfK1()} ${/◆ nothing needs you/.test(scr())} ${/Needs you ·/.test(scr())} ${/K-1 +· waiting +(\S+ +)?being handled by sess-1745/.test(scr())}`, '0 Waiting true false true');
  t('issue-1745 AC2 needs-you list leaves it out too', N.collect({ word: 'kappa1745' }).items.some((i) => i.t.key === 'K-1'), false);
  t('issue-1745 AC2 claimed again while handled, it stays claimed', `${N.claim({ word: 'kappa1745', item: 'K-1', session: 'sess-1745' }).ok} ${groupOfK1()}`, 'true Waiting');
  const kappaDigest = { slug: 'acme__kappa1745', state: join(env.HOME, '.desk-autopilot', 'acme__kappa1745'), queue: join(env.DESK_HOME, 'repos', 'acme__kappa1745', 'queue.json') };
  t('issue-1745 AC2 the check-in digest does not ask a claimed park either', digestQuestions(kappaDigest).some((q) => q.ticket === 'K-1'), false);
  const pushHeld = () => N.pushClaim({ slug: kappaDigest.slug, stateDir: kappaDigest.state }, repo().q)('K-1');
  t('DS-1131 AC4 a push for a ticket a live session claimed is left out of the push list',
    `${pushHeld()} ${pushList([{ key: 'urgent:acme__kappa1745:K-1', text: 'K-1: PRODUCTION BROKEN' }], N.pushClaim({ slug: kappaDigest.slug, stateDir: kappaDigest.state }, repo().q)).left.map((l) => l.session).join()}`, 'sess-1745 sess-1745');
  // DS-1110: handed a read-only register (a dry-run pass's), pushClaim reads the claim from it and writes
  // nothing: a register still holding real legacy lines (scrubbed) is left byte for byte, no legacy copy made.
  {
    const kReg = join(kappaDigest.state, 'not-now.jsonl');
    const kQ = repo().q;
    const kWas = readFileSync(kReg, 'utf8');
    const kText = kWas + readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'not-now-legacy-real.jsonl'), 'utf8');
    writeFileSync(kReg, kText);
    const roHeld = N.pushClaim({ slug: kappaDigest.slug, stateDir: kappaDigest.state }, kQ, NN.readRegister(kappaDigest.state, { write: false }))('K-1');
    t('DS-1110 pushClaim handed a read-only register finds the claim and writes no migration',
      `${roHeld} ${readFileSync(kReg, 'utf8') === kText} ${existsSync(join(kappaDigest.state, 'not-now.legacy.json'))}`, 'sess-1745 true false');
    writeFileSync(kReg, kWas);
  }
  // Parked again after the claim (a fresh park.since), it is the person's again.
  put('kappa1745', { port: 4745, beat: 1, supervised: true, tickets: { 'K-1': parked('A', -60, 'Which price?') } });
  t('issue-1745 AC2 a park after the claim needs the person again', `${N.needsCount(repo()).shown} ${groupOfK1()}`, '1 Needs you');
  t('DS-1131 AC4 negative control: parked again after the claim, its push is sent again', pushHeld(), null);
  t('issue-1745 AC2 and the check-in digest asks it again', digestQuestions(kappaDigest).some((q) => q.ticket === 'K-1' && q.kind === 'parked'), true);
  // A park the orchestrator holds is settled only by its release: a claim would leave it in Needs you.
  put('kappa1745', { port: 4745, beat: 1, supervised: true, tickets: { 'K-2': { state: 'parked', lane: 'A', park: { question: 'stopped: the person stopped it', kind: 'stopped', since: minsAgo(30) } } } });
  const heldClaim = N.claim({ word: 'kappa1745', item: 'K-2', session: 'sess-1745' });
  const heldShown = () => { const r = repo(); return r.rows.find((x) => x.t.key === 'K-2')?.k; };
  t('issue-1745 AC2 claim refuses a held park it cannot move out of Needs you, and claims nothing',
    `${heldShown()} ${heldClaim.ok} ${/ K-2 needs you for a reason a claim does not settle \(only its release or approval settles it\), so nothing was claimed\.$/.test(heldClaim.line)} ${!!NN.claimOf(NN.readRegister(kappaDigest.state), 'K-2')}`, 'needs false true false');
  // Idle past §3b Release idle claims after, the claim lapses.
  put('kappa1745', { port: 4745, beat: 1, supervised: true, tickets: { 'K-1': parked('A', 30, 'Dispatch e2e.yml and answer with the run id') } });
  rmSync(TR1745);
  t('issue-1745 AC2 a claim whose session has no transcript lapses: it needs the person again', `${N.needsCount(repo()).shown} ${groupOfK1()}`, '1 Needs you');
}

// An item put off with not-now is still settled by done, as a listed one is, and leaves Put off.
{
  const merged = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, ...more });
  put('omega1494', { port: 4494, beat: 1, supervised: true, merge: 'yes', tickets: {
    'W-1': merged(41, { follow_on: [{ step: 'check the a11y run passes on /calendar', row: null }] }),
    'W-2': merged(42, { follow_on: [{ step: 'check the export opens in Excel', row: null }] }),
  } });
  const count = () => N.needsCount(loadRepos().find((r) => r.slug === 'acme__omega1494'));
  N.record({ word: 'omega1494', ticket: 'follow:W-1', action: 'not-now' });
  N.record({ word: 'omega1494', ticket: 'follow:W-2', action: 'not-now' });
  t('issue-1494 both follow checks are put off', `${count().putOff} ${count().shown}`, '2 0');
  const d1 = N.record({ word: 'omega1494', ticket: 'follow:W-1', action: 'done' });
  t('issue-1494 AC1 done on a put-off follow check records it run, and it leaves Put off',
    `${d1.ok} ${/^\S+ follow:W-1: recorded done, so it is off your list\. It leaves Put off \(.*not-now\.jsonl\)\.$/.test(d1.line)} ${typeof queueOf('omega1494').tickets['W-1'].follow_on_done} ${count().putOff} ${count().shown}`, 'true true string 1 0');
  const d2 = N.record({ word: 'omega1494', ticket: 'W-2', action: 'done' });
  t('issue-1494 AC1 done finds one by the ticket key its Put off row shows, as drop does',
    `${d2.ok} ${typeof queueOf('omega1494').tickets['W-2'].follow_on_done} ${count().putOff}`, 'true string 0');
  const never = N.record({ word: 'omega1494', ticket: 'follow:W-9', action: 'done' });
  t('issue-1494 AC4 done on an item never recorded still records nothing, as before',
    `${never.ok} ${never.line}`, 'false omega1494 follow:W-9: desk-q does not count it as needing you, so nothing was recorded.');

  // A put-off ask: done takes it off, and drop and a pass settle it as they do a live one.
  put('ask1494', { port: 4495 });
  const standing = () => loadRepos(Date.now(), 'ask1494').find((r) => r.slug === 'acme__ask1494' && r.batch == null);
  const off = () => N.collect({ word: 'ask1494' }).putOff;
  for (const text of ['Send the Slack draft asking for PullBot on #3530 to #3534', 'Set the §3 row once #1461 merges', 'Tidy the old branch']) here('ask', 'ask1494', text, ...CONTRACT);
  for (const id of [1, 2, 3]) N.record({ word: 'ask1494', ticket: `ask:${id}`, action: 'not-now' });
  t('issue-1494 three asks are put off', `${off()} ${N.needsCount(standing()).shown}`, '3 0');
  const a1 = N.record({ word: 'ask1494', ticket: 'ask:1', action: 'done' });
  t('issue-1494 AC1 done on a put-off ask takes it off the list, and it leaves Put off',
    `${a1.ok} ${/^ask1494 ask:1: done, so it is off your list\. It leaves Put off/.test(a1.line)} ${off()}`, 'true true 2');
  t('issue-1494 AC2 drop on a put-off ask takes it, and it leaves Put off', `${N.record({ word: 'ask1494', ticket: 'ask:3', action: 'drop' }).ok} ${off()}`, 'true 1');
  const { addAsk, pruneAsks } = await import('../desk/bin/asks.mjs');
  addAsk(standing().stateDir, 'Set the §3 row once #1461 merges', Date.now(), { until: ['W-1'] });
  const pruned = pruneAsks(standing().stateDir, { known: (k) => k === 'W-1', finished: () => true });
  t('issue-1494 AC3 a put-off ask whose tickets have merged is pruned as a live one is, and its leftover not-now entry leaves Put off at 0',
    `${pruned.map((a) => a.id).join()} ${off()} ${/Put off/.test(strip(repoScreen(standing())))}`, '2 0 false');
}

// A put-off step's done records nothing, so it is dismissed to leave Put off.
{
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, held_outside: by, park: { question: `held by orchestrator: blocked by ${by}` } });
  const input = { key: 'OPS-8', category: 'new', type: 'Task', summary: 'Record the webhook payload', labels: ['ben-input'] };
  put('psi1494', { port: 4496, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: { 'H-8': held('OPS-8') }, triage: { 'H-8': { blockers: [input] } } });
  const psi = () => N.needsCount(loadRepos().find((r) => r.name === 'psi1494'));
  N.record({ word: 'psi1494', ticket: 'step:OPS-8', action: 'not-now', text: 'Ben Lavender' });
  const s = N.record({ word: 'psi1494', ticket: 'step:OPS-8', action: 'done' });
  t('issue-1494 AC1 done on a put-off step is noted as a listed one is, and it leaves Put off',
    `${s.ok} ${/: noted: the next pass that reads OPS-8 from Jira .* It leaves Put off \(/.test(s.line)} ${psi().putOff} ${psi().shown}`, 'true true 0 0');
}

// Done on a put-off batch-wide hold is answered as the listed one is, and it leaves Put off; a put-off
// ticket row refuses done, naming what it takes, and drop closes it (issue-1494 decision of 2026-11-26).
{
  const stuck = { since: minsAgo(20), base: 'feat/x', source: 'main', behind: null, frozen: 1, why: 'could not fetch feat/x from origin', path: '/wt/base-feat-x' };
  put('rho1494', { port: 4497, beat: 1, supervised: true, batch: { base: 'feat/x', base_sync_stuck: stuck }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
  const rho = () => N.needsCount(loadRepos().find((r) => r.slug === 'acme__rho1494'));
  N.record({ word: 'rho1494', ticket: 'base-sync', action: 'not-now' });
  t('issue-1494 the base-sync hold is put off', `${rho().putOff} ${rho().shown} ${N.collect({ word: 'rho1494' }).putOff}`, '1 0 1');
  const bs = N.record({ word: 'rho1494', ticket: 'base-sync', action: 'done' });
  t('issue-1494 AC1 done on a put-off base-sync hold is noted as a listed one is, and it leaves Put off',
    `${bs.ok} ${/^\S+ base-sync: noted: the next pass reads the base again.* It leaves Put off \(.*not-now\.jsonl\)\.$/.test(bs.line)} ${rho().putOff} ${rho().shown} ${N.collect({ word: 'rho1494' }).putOff}`, 'true true 0 0 0');

  const busy = (k) => ({ state: 'triaged', lane: 'A', worktree_busy: { why: `its worktree /w/${k} has uncommitted changes (a.txt)`, at: minsAgo(30) } });
  put('ups1494', { port: 4498, beat: 1, supervised: true, tickets: { 'U-1': busy('U-1'), 'U-2': busy('U-2') } });
  const ups = () => N.needsCount(loadRepos().find((r) => r.slug === 'acme__ups1494'));
  N.record({ word: 'ups1494', ticket: 'U-1', action: 'not-now' });
  t('issue-1494 the worktree row is put off', `${ups().putOff} ${ups().shown}`, '1 1');
  const wt = N.record({ word: 'ups1494', ticket: 'U-1', action: 'done' });
  t('issue-1494 done on a put-off ticket row is refused, naming that drop closes it, and it stays put off',
    `${wt.ok} ${wt.line} ${ups().putOff}`, 'false ups1494 U-1: done is not an action for a put-off worktree item, so nothing was recorded. Drop closes it. 1');
  const wtDrop = N.record({ word: 'ups1494', ticket: 'U-1', action: 'drop' });
  t('issue-1494 AC2 drop on a put-off ticket row closes it, and it leaves Put off', `${wtDrop.ok} ${ups().putOff}`, 'true 0');
  const listed = N.record({ word: 'ups1494', ticket: 'U-2', action: 'done' });
  const u2Entry = [...NN.readRegister(join(env.HOME, '.desk-autopilot', 'acme__ups1494')).entries.values()].some((x) => x.ticket === 'U-2');
  t('issue-1494 a listed row\'s done is noted as before, says nothing about Put off, and writes nothing to the not-now register',
    `${listed.ok} ${/: noted: the next pass that finds the worktree clean/.test(listed.line)} ${/put off/i.test(listed.line)} ${u2Entry}`, 'true true false false');
}

// DS-798: a follow step that only reads CI, desk's logs or desk's state is a follow-step checker's.
{
  const merged = (pr, mins, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(mins), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(mins) }, ...more });
  const CI = { step: "on the merge commit's tests run on main, check the slowest shard takes about 300 s or less", row: null };
  const LOG = { step: 'read audit.jsonl for the worker cost', row: null };
  const failed = (pr, more = {}) => ({ ...CI, pr, result: 'fail', found: 'the slowest shard took 412 s', evidence: 'https://github.com/acme/x/actions/runs/9', at: minsAgo(1), ...more });
  const run = (mins) => ({ id: 'K-x', pid: 1, started: minsAgo(mins), out: '/x', steps: [CI] });
  put('follow798', { port: 4798, beat: 1, supervised: true, merge: 'yes', stepLabels: 'needs-ben', tickets: {
    'K-1': merged(91, 5, { follow_on: [CI] }),
    'K-2': merged(92, 5, { follow_on: [CI], follow_checks: [failed(92)] }),
    'K-3': merged(93, 5, { follow_on: [{ step: 'needs-ben: read audit.jsonl for the worker cost', row: null }] }),
    'K-4': merged(94, 5, { follow_on: [{ step: 'check the invoice totals look right', row: null }] }),
    'K-5': merged(95, 5, { follow_on: [CI], follow_checks: [failed(95, { result: 'pass' })] }),
    'K-6': merged(96, 300, { follow_on: [CI] }),
    'K-7': merged(97, 300, { follow_on: [CI], follow_run: run(1) }),
    'K-8': merged(98, 300, { follow_on: [CI], follow_run: run(60) }),
    'K-9': merged(99, 5, { follow_on: [CI], follow_checks: [failed(90, { result: 'pass' })] }),
    'K-10': merged(100, 5, { follow_on: [CI], follow_checks: [failed(100, { result: 'pending' })] }),
    'K-11': merged(101, 300, { follow_on: [CI], follow_checks: [failed(101, { result: 'pending', found: 'run 9 in progress' })] }),
    'K-12': merged(102, 5, { follow_on: [CI, { step: 'check the invoice totals look right', row: null }] }),
    'K-13': merged(103, 5, { follow_on: [CI, LOG], follow_checks: [failed(103), { ...LOG, pr: 103, result: 'pending', found: 'run 9 in progress', at: minsAgo(1) }] }),
    // A label added after the checker failed the step: it is the checker's still.
    'K-14': merged(104, 5, { follow_on: [{ step: 'needs-ben: read audit.jsonl for the worker cost', row: null }, { step: 'check the invoice totals look right', row: null }],
      follow_checks: [{ step: 'needs-ben: read audit.jsonl for the worker cost', row: null, pr: 104, result: 'fail', found: 'no cost line', evidence: '/x/audit.jsonl', at: minsAgo(1) }] }),
    // #1318: the run passed, but the step that makes the evidence crashed and scanned nothing.
    'K-15': merged(105, 5, { follow_on: [CI], follow_checks: [failed(105, { result: 'broken', found: 'ERR_REQUIRE_ESM while loading, 0 pages scanned', source: 'E2E (advisory) › a11y scan', issue: 812 })] }),
    'K-16': merged(106, 5, { follow_on: [CI], follow_checks: [failed(106, { result: 'broken', found: 'collected 0 tests', source: 'E2E (advisory) › a11y scan', issue: null })] }),
    // #1599: a checker that could not read the evidence; once, it waits on the next pass's retry.
    'K-17': merged(107, 5, { follow_on: [CI], follow_checks: [failed(107, { result: 'unchecked', found: 'could not read the run', tried: 'gh run view 9: denied' })] }),
    'K-18': merged(108, 5, { follow_on: [CI], follow_checks: [failed(108, { result: 'unchecked', found: 'could not read the run', tried: 'gh run view 9: denied', retried: true })] }),
    // DS-2024: no verdict once (long after it fell due), no verdict twice, and a report still running.
    'K-19': merged(109, 300, { follow_on: [CI], follow_checks: [failed(109, { result: 'unchecked', found: 'the follow-step checker gave no output', tried: 'x' })] }),
    'K-20': merged(110, 300, { follow_on: [CI], follow_checks: [failed(110, { result: 'unchecked', found: 'the follow-step checker gave no FOLLOW_RESULT: line', tried: 'a checker started 2026-12-21T10:00:00.000Z, which ended saying "Step 0 is not judged yet"', retried: true })] }),
    'K-21': merged(111, 300, { follow_on: [CI], follow_run: { ...run(50), report: 'phase0-report --days 7' } }),
    'K-22': merged(112, 300, { follow_on: [CI], follow_checks: [failed(112, { found: 'the follow-step checker gave no FOLLOW_RESULT: line' })] }),
  } });
  const byKey = () => Object.fromEntries(N.collect({ word: 'follow798' }).items.filter((i) => i.kind === 'follow').map((i) => [i.t.key, i]));
  // A checker's step is an item of its own, keyed by the ticket and the step.
  const checked = (g, k) => Object.entries(g).filter(([key]) => key.startsWith(`follow:${k}:checked:`)).map(([, i]) => i);
  const g = byKey();
  t('DS-798 AC1 a step that only reads CI is not listed while a checker is still to run it, nor once one passed it, nor while one runs, nor while one found it pending',
    ['K-1', 'K-5', 'K-7', 'K-9', 'K-10'].filter((k) => `follow:${k}` in g || checked(g, k).length).join(), '');
  t('DS-798 once the wait is over, a run past its time or a step still pending is listed for the person',
    ['K-8', 'K-11'].map((k) => /No follow-step checker has passed or failed it yet\. Check: on the merge commit/.test(checked(g, k)[0]?.need ?? '')).join(), 'true,true');
  t('DS-798 AC2 a step a checker failed is one item naming the step, what it found and the run URL',
    `${checked(g, 'K-2').length} ${/Check: on the merge commit's tests run on main, check the slowest shard takes about 300 s or less\. A follow-step checker ran it and it failed: the slowest shard took 412 s \(evidence: https:\/\/github\.com\/acme\/x\/actions\/runs\/9\)\./.test(checked(g, 'K-2')[0]?.need ?? '')}`, '1 true');
  t('DS-798 AC2 a failed step is listed at once beside a step of the same ticket still pending',
    `${checked(g, 'K-13').map((i) => i.steps.map((s) => s.step).join()).join('|')} ${'follow:K-13' in g}`, `${CI.step} false`);
  t('DS-798 a step a checker failed stays its own item though a person-step label now names it',
    `${checked(g, 'K-14').length} ${JSON.stringify(g['follow:K-14']?.steps.map((s) => s.step))}`, '1 ["check the invoice totals look right"]');
  t('#1318 a step whose evidence source ran and produced nothing says so, names the broken step and the issue it waits on',
    (checked(g, 'K-15')[0]?.need ?? '').replace(/^.*? or less\. /, ''),
    "A follow-step checker found its evidence source broken, so it could not be checked: E2E (advisory) › a11y scan ran and produced nothing to judge (ERR_REQUIRE_ESM while loading, 0 pages scanned; evidence: https://github.com/acme/x/actions/runs/9). It waits on #812, which tracks that; a follow-step checker runs it again every 6 hours, and it leaves this list once the source works. Then say done.");
  t('#1318 with no issue tracking it, the item drafts one to file and wait on',
    /No open issue tracks that: file one, "E2E \(advisory\) › a11y scan produces nothing to judge on main", quoting "collected 0 tests" and the run \(https:\/\/github\.com\/acme\/x\/actions\/runs\/9\), and it waits on that;/.test(checked(g, 'K-16')[0]?.need ?? ''), true);
  t('#1599 AC3 a step a checker could not check once is not listed: the next pass runs it again', checked(g, 'K-17').length, 0);
  t('#1599 AC3 could not check a second time, it is listed as that, with what was tried, not as failed',
    (checked(g, 'K-18')[0]?.need ?? '').replace(/^.*? or less\. /, ''),
    'A follow-step checker could not check it, twice: could not read the run (tried: gh run view 9: denied; evidence: https://github.com/acme/x/actions/runs/9). Then say done.');
  t('DS-2024 a step with no verdict once, or whose report is running, stays desk\'s', ['K-19', 'K-21'].map((k) => checked(g, k).length).join(), '0,0');
  t('DS-2024 AC6 a step with no verdict twice is listed as could not check, with what was tried, never as failed',
    (checked(g, 'K-20')[0]?.need ?? '').replace(/^.*? or less\. /, ''),
    'A follow-step checker could not check it, twice: the follow-step checker gave no FOLLOW_RESULT: line (tried: a checker started 2026-12-21T10:00:00.000Z, which ended saying "Step 0 is not judged yet"; evidence: https://github.com/acme/x/actions/runs/9). Then say done.');
  t('DS-2024 AC7 one an older release recorded as failed for want of a verdict is not said to have failed', /it failed/.test(checked(g, 'K-22')[0]?.need ?? ''), false);
  t('DS-798 AC3 a step carrying a person-step label is listed as today', /Check: needs-ben: read audit\.jsonl/.test(g['follow:K-3']?.need ?? ''), true);
  t('DS-798 AC4 a step the classifier cannot tell is runnable is listed as today', /Check: check the invoice totals look right\. Then say done\.$/.test(g['follow:K-4']?.need ?? ''), true);
  t('DS-798 a runnable step no checker ran once the wait is over is listed, saying so',
    /No follow-step checker has passed or failed it yet\. Check: on the merge commit/.test(checked(g, 'K-6')[0]?.need ?? ''), true);
  t('DS-798 a person\'s step is listed at once beside a checker\'s step still to run, which its item does not hold',
    `${checked(g, 'K-12').length} ${/Check: check the invoice totals look right\. Then say done\.$/.test(g['follow:K-12']?.need ?? '')} ${JSON.stringify(g['follow:K-12']?.steps.map((s) => s.step))}`,
    '0 true ["check the invoice totals look right"]');
  // The checker fails the step once the person was shown the item: done on it settles only the step it showed.
  const q798 = queueOf('follow798');
  q798.tickets['K-12'].follow_checks = [failed(102)];
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__follow798', 'queue.json'), JSON.stringify(q798));
  const g12 = byKey();
  t('DS-798 a step a checker failed after the person\'s item was shown is an item of its own',
    `${JSON.stringify(g12['follow:K-12']?.steps.map((s) => s.step))} ${/it failed: the slowest shard took 412 s/.test(checked(g12, 'K-12')[0]?.need ?? '')}`, '["check the invoice totals look right"] true');
  const done12 = N.record({ word: 'follow798', ticket: 'follow:K-12', action: 'done' });
  t('DS-798 so done on the person\'s item leaves the failed step listed',
    `${done12.ok} ${JSON.stringify(queueOf('follow798').tickets['K-12'].follow_on.map((s) => s.step))} ${'follow:K-12' in byKey()} ${checked(byKey(), 'K-12').length}`,
    `true ${JSON.stringify([CI.step])} false 1`);
  const k2 = Object.keys(g).find((k) => k.startsWith('follow:K-2:checked:'));
  const done = N.record({ word: 'follow798', ticket: k2, action: 'done' });
  t('DS-798 AC2 done on the failed step settles it', `${done.ok} ${typeof queueOf('follow798').tickets['K-2'].follow_on_done} ${k2 in byKey()}`, 'true string false');
}

// DS-966: a step reading desk's reports is the checker's, and a step that waits a set time after the
// merge is not listed until then.
{
  const DAY = 24 * 60;
  const merged = (pr, mins, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(mins), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(mins) }, ...more });
  const REPORT = { step: "compare wait calls per session (phase0-report --per-ticket's wait_calls) in DS-692's report", row: null };
  const LATER = { step: 'two weeks after the merge, compare wait calls per session (phase0-report --per-ticket\'s wait_calls)', row: null };
  const LATER_PERSON = { step: 'two weeks after the merge, check the invoice totals look right', row: null };
  const STAGING = { step: 'phase0-report --per-ticket on staging shows the wait calls down', row: null };
  put('follow966', { port: 4966, beat: 1, supervised: true, merge: 'yes', tickets: {
    'K-1': merged(91, 5, { follow_on: [REPORT] }),
    'K-2': merged(92, 5, { follow_on: [LATER, LATER_PERSON] }),
    'K-3': merged(93, 14 * DAY + 5, { follow_on: [LATER_PERSON] }),
    'K-4': merged(94, 14 * DAY + 300, { follow_on: [LATER], follow_checks: [{ ...LATER, pr: 94, result: 'fail', found: 'no wait_calls column', evidence: '/x', at: minsAgo(1) }] }),
    'K-5': merged(95, 5, { follow_on: [STAGING] }),
    'K-6': merged(96, 14 * DAY + 5, { follow_on: [LATER] }),
    'K-7': merged(97, 14 * DAY + 5, { follow_on: [{ step: 'check the invoice totals look right', row: null }, LATER_PERSON] }),
  } });
  const items = N.collect({ word: 'follow966' }).items.filter((i) => i.kind === 'follow');
  const listed = (k) => items.filter((i) => i.t.key === `follow:${k}` || i.t.key.startsWith(`follow:${k}:`));
  t('DS-966 AC1 a step reading a desk report with a --flag is the checker\'s, not listed while one is still to run', listed('K-1').length, 0);
  t('DS-966 AC2 steps two weeks after the merge are not listed before then, the checker\'s nor the person\'s', listed('K-2').length, 0);
  t('DS-966 a person\'s delayed step is listed once due', /Check: two weeks after the merge, check the invoice totals look right\./.test(listed('K-3')[0]?.need ?? ''), true);
  t('DS-966 AC3 a delayed step the checker failed is listed with its evidence', /it failed: no wait_calls column \(evidence: \/x\)/.test(listed('K-4')[0]?.need ?? ''), true);
  t('DS-966 AC3 a delayed step just due is held for the checker', listed('K-6').length, 0);
  t('DS-966 AC4 a report step naming staging is still the person\'s', /Check: phase0-report --per-ticket on staging/.test(listed('K-5')[0]?.need ?? ''), true);
  // A delayed step falls due after the person may have been shown the ticket's other steps: done on that
  // item must not settle it unseen, so it is an item of its own.
  const k7 = Object.fromEntries(listed('K-7').map((i) => [i.t.key.replace(/:later:[0-9a-f]+$/, ':later'), i.steps.map((s) => s.step)]));
  t('DS-966 a person\'s delayed step, once due, is an item of its own beside the ticket\'s other steps',
    JSON.stringify(k7), JSON.stringify({ 'follow:K-7': ['check the invoice totals look right'], 'follow:K-7:later': [LATER_PERSON.step] }));
}

// An ops step that only reads a run is the checker's; one that acts, or is typed person, is the person's.
{
  const RUN = 'confirm the base tests run on the push of this merge to feat/x concludes green on every shard';
  const merged = (pr, step, type) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, follow_on: [{ step, row: null, ...(type ? { type } : {}) }] });
  put('follow2023', { port: 4967, beat: 1, supervised: true, merge: 'yes', tickets: {
    'K-1': merged(91, 'read the base tests run that the merge push to feat/x starts, and confirm its check concluded success'),
    'K-2': merged(92, RUN, 'ops'),
    'K-3': merged(93, RUN, 'person'),
    'K-4': merged(94, 'add `base tests` to the required checks', 'ops'),
  } });
  const keys = N.collect({ word: 'follow2023' }).items.filter((i) => i.kind === 'follow').map((i) => `${i.t.key} ${i.who}`);
  t('DS-2023 AC1 AC2 AC6 AC7 a step that reads a run is not listed, and a person step or one that acts is, for the person', JSON.stringify(keys.sort()), '["follow:K-3 person","follow:K-4 person"]');
}

// A step waiting on a date or a condition is off the list until it is due, and is given in
// waiting_steps with what it waits on.
{
  const DAY = 24 * 60;
  const merged = (pr, mins, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(mins), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(mins) }, ...more });
  const DAYS14 = { step: 'after 14 days at report, read fix-repeat.jsonl and check whether each try turned its PR green', row: null, type: 'ops' };
  const MIGRATE = { step: 'Once DS-1287 is on main, run /desk-design migrate', row: null, type: 'ops' };
  const ON_PR = { step: 'check the export opens in Excel', row: null, clears_when: { kind: 'pr-merged', pr: 12 } };
  const ODD = { step: 'check the invoice totals look right', row: null, clears_when: { kind: 'unreadable', text: 'when it rains' } };
  const WITHIN = { step: 'within 14 days of the merge, check the invoice totals look right', row: null };
  const rec = (s, pr, cond, result, mins, more = {}) => ({ follow_waits: [{ step: s.step, pr, cond, result, at: minsAgo(mins), ...more }] });
  const TICKET = { kind: 'ticket-done', ticket: 'DS-1287' };
  put('wait2025', { port: 4225, beat: 1, supervised: true, merge: 'yes', tickets: {
    'K-1': merged(91, 3 * DAY, { follow_on: [DAYS14] }),
    'K-2': merged(92, 15 * DAY, { follow_on: [DAYS14] }),
    'K-3': merged(93, 3 * DAY, { follow_on: [MIGRATE], ...rec(MIGRATE, 93, TICKET, 'waiting', 30) }),
    'K-4': merged(94, 3 * DAY, { follow_on: [MIGRATE], ...rec(MIGRATE, 94, TICKET, 'met', 30) }),
    'K-5': merged(95, 3 * DAY, { follow_on: [ON_PR], ...rec(ON_PR, 95, ON_PR.clears_when, 'never', 30, { note: 'PR #12 closed without merging, and this step waited on PR #12 merged' }) }),
    'K-6': merged(96, 5, { follow_on: [ODD] }),
    'K-7': merged(97, 5, { follow_on: [WITHIN] }),
    'K-8': merged(98, 5, { follow_on: [{ step: 'check the invoice totals look right', row: null }, ON_PR] }),
  } });
  const json = N.listItems({ word: 'wait2025' });
  const need = (k) => json.items.filter((i) => i.key === `follow:${k}` || i.key.startsWith(`follow:${k}:`)).map((i) => i.question).join(' ');
  t('DS-2025 AC1 AC3 a step waiting on 14 days, or on an open ticket, is not listed', `${need('K-1')}|${need('K-3')}`, '|');
  t('DS-2025 AC2 AC4 each is listed once the days have passed, or the ticket is done',
    `${need('K-2').includes('Check: after 14 days at report')} ${need('K-4').includes('Check: Once DS-1287 is on main')}`, 'true true');
  t('DS-2025 AC5 a step waiting on a PR that closed unmerged is listed, saying so', /\. PR #12 closed without merging, and this step waited on PR #12 merged\. Check: check the export opens in Excel\./.test(need('K-5')), true);
  t('DS-2025 AC6 a step whose condition desk cannot read is listed', /Check: check the invoice totals look right\./.test(need('K-6')), true);
  t('DS-2025 AC7 a deadline is listed the same day', /Check: within 14 days of the merge/.test(need('K-7')), true);
  t('DS-2025 a step beside a waiting one is listed without it', `${/invoice totals/.test(need('K-8'))} ${/Excel/.test(need('K-8'))}`, 'true false');
  t('DS-2025 AC8 list --json gives each waiting step with its date or condition, outside the count',
    `${json.count} ${JSON.stringify(json.waiting_steps.map((w) => [w.key, w.step.slice(0, 13), w.due === null ? null : Math.round((Date.parse(w.due) - Date.now()) / 864e5), w.on]))}`,
    `6 ${JSON.stringify([['K-1', 'after 14 days', 11, null], ['K-3', 'Once DS-1287 ', null, 'DS-1287 done'], ['K-8', 'check the exp', null, 'PR #12 merged']])}`);
}

// A follow step's gate: `main` waits on the merge commit reaching origin/<default>, `production` on it
// reaching config §4 Promotion ref. Each repo root holds a real origin/main and origin/production.
{
  const git = (root, ...a) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).stdout.trim();
  // The repo root with a deployed commit and, on top, PR #95's merge commit: origin/main at the merge,
  // origin/production at the deployed commit, and a merge commit no remote ref reaches.
  const commits = (name) => {
    const root = join(T, 'repos', name);
    git(root, 'commit', '-q', '--allow-empty', '-m', 'deployed');
    const deployed = git(root, 'rev-parse', 'HEAD');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'Merge pull request #95 from acme/x');
    const merge = git(root, 'rev-parse', 'HEAD');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'Merge pull request #96 from acme/y');
    const unpushed = git(root, 'rev-parse', 'HEAD');
    git(root, 'update-ref', 'refs/remotes/origin/main', merge);
    git(root, 'update-ref', 'refs/remotes/origin/production', deployed);
    return { root, merge, unpushed };
  };
  const merged = (pr, sha, follow_on) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5), merge_commit: sha }, follow_on });
  const PROD = { step: 'open Osteopaths in the production portal', row: null, after: 'production' };
  const STAGING = { step: 'place a test call on staging', row: null, after: 'main' };
  const PLAIN = { step: 'start the staging crons', row: null };
  const cfg = { port: 4785, beat: 1, supervised: true, merge: 'yes', promotionRef: 'origin/production' };
  put('prod785', { ...cfg, tickets: {} });
  const c = commits('prod785');
  put('prod785', { ...cfg, tickets: {
    'G-1': merged(95, c.merge, [PROD, STAGING, PLAIN]),
    'G-2': merged(95, c.merge, [PROD]),
    'G-3': merged(96, c.unpushed, [STAGING]),
  } });
  // The gates are read from those refs with real git, the one real read these collects are given.
  const fi = (word) => N.collect({ word, reads: { ...STUB, git: N.READS.git } }).items.filter((i) => i.kind === 'follow');
  const byKey = (word) => Object.fromEntries(fi(word).map((i) => [i.t.key, i]));
  let g = byKey('prod785');
  t('DS-785 AC3 a production step whose merge is on main but not on the production ref is not listed; the merge and main steps are, one item per gate',
    Object.keys(g).join(), 'follow:G-1,follow:G-1:main');
  t('DS-785 AC3 the merge item names its merge step, and the main item its main step, neither the production one',
    / Check: start the staging crons\./.test(g['follow:G-1']?.need ?? '') && /^G-1 is on main since \d{4}-\d\d-\d\d\. Check: place a test call on staging\. Then say done\.$/.test(g['follow:G-1:main']?.need ?? '') && !/Osteopaths/.test(`${g['follow:G-1']?.need}${g['follow:G-1:main']?.need}`), true);
  t('DS-785 AC3 it says the production step waits until production runs the merge',
    (g['follow:G-1']?.need ?? '').endsWith('Check: start the staging crons. Another step waits until production runs its merge, and is listed then. Then say done.'), true);
  t('#808 the done action names the merged PR, whose checks a session reads before asking (references/follow.md)',
    g['follow:G-1']?.actions.find(([a]) => a === 'done')?.[1].includes("PR #95's own checks"), true);
  t('DS-788 AC3 a step with no §3 row says nothing about a §3 row', /§3/.test(`${g['follow:G-1']?.need}${g['follow:G-1:main']?.need}`), false);
  t('DS-785 negative: a main step whose merge commit origin/main does not reach is not listed', 'follow:G-3:main' in g, false);
  const gateDirs = new Set();
  N.collect({ word: 'prod785', reads: { ...STUB, git: (dir) => { gateDirs.add(dir); return null; } } });
  t('DS-929 AC1 a collect reads the gates through the git read it is given, in the repo root', [...gateDirs].join(), c.root);
  t('DS-785 issue-1936 desk-q counts only the listed items, staging steps as needing the person', ((n) => `${n.shown} ${n.follows.length}`)(N.needsCount(loadRepos().find((r) => r.slug === 'acme__prod785'))), '2 0');
  const done785 = N.record({ word: 'prod785', ticket: 'follow:G-1', action: 'done' });
  const g1 = queueOf('prod785').tickets['G-1'];
  t('DS-785 done on the merge item records its step run and keeps the main and production ones',
    `${done785.ok} ${g1.follow_on_done ?? 'unset'} ${JSON.stringify(g1.follow_on)} ${Object.keys(byKey('prod785')).join()}`, `true unset ${JSON.stringify([PROD, STAGING])} follow:G-1:main`);
  // Production moves after the main item was listed: done on that item records only the step it showed.
  git(c.root, 'update-ref', 'refs/remotes/origin/production', c.merge);
  const doneMain = N.record({ word: 'prod785', ticket: 'follow:G-1:main', action: 'done' });
  t('DS-785 done on the main item, once production has moved, keeps the production step it never showed',
    `${doneMain.ok} ${queueOf('prod785').tickets['G-1'].follow_on_done ?? 'unset'} ${JSON.stringify(queueOf('prod785').tickets['G-1'].follow_on)}`, `true unset ${JSON.stringify([PROD])}`);
  g = byKey('prod785');
  t('DS-785 AC4 once the production ref reaches the merge commit, the production steps are listed', Object.keys(g).sort().join(), 'follow:G-1:production,follow:G-2:production');
  t('DS-785 AC4 DS-788 the listed production step says nothing about an unchecked gate, nor a date production fast-forwarded on, which git does not keep',
    /^G-2 is on production\. Check: open Osteopaths in the production portal\. Then say done\.$/.test(g['follow:G-2:production']?.need ?? ''), true);
  const doneProd = N.record({ word: 'prod785', ticket: 'follow:G-1:production', action: 'done' });
  t('DS-785 done on the last step records the ticket\'s follow-on run', `${doneProd.ok} ${typeof queueOf('prod785').tickets['G-1'].follow_on_done}`, 'true string');

  // DS-2027: production fast-forwarded to a merge of three days ago, which git gives no date for.
  const ff = { ...cfg, liveReads: ['nightly-log: ./log.sh'] };
  const listedFf = (name, port, beat) => {
    put(name, { ...ff, port, tickets: {} });
    const { root, merge } = commits(name);
    git(root, 'update-ref', 'refs/remotes/origin/production', merge);
    put(name, { ...ff, port, beat, tickets: { 'F-1': { ...merged(95, merge, [{ step: "the nightly job's log shows the first run", row: null, after: 'production', live_read: 'nightly-log' }]), merged_at: minsAgo(3 * 24 * 60) } } });
    const listed = N.collect({ word: name, now: NOW, reads: { ...STUB, git: N.READS.git } }).items.filter((i) => i.kind === 'follow').map((i) => i.t.key.split(':').slice(0, 3).join(':'));
    put(name, { ...ff, port, beat, tickets: {} }); // later collects read every repo, and no git
    return listed.join();
  };
  t('DS-2027 a live read of a release just out is the next pass\'s to make, not the person\'s, unless no batch is live to make it',
    `${listedFf('ff2027', 4787, 1)}|${listedFf('ffdead2027', 4788, 600)}`, '|follow:F-1:production');

  // AC5: no Promotion ref, so production is judged by the default branch and says it was not checked.
  const unset = { port: 4786, beat: 1, supervised: true, merge: 'yes' };
  put('noprod785', { ...unset, tickets: {} });
  const u = commits('noprod785');
  put('noprod785', { ...unset, tickets: { 'H-1': merged(95, u.merge, [PROD]), 'H-2': merged(96, u.unpushed, [PROD]) } });
  const h = byKey('noprod785');
  t('DS-785 AC5 with the Promotion ref row unset, a production step on the default branch is listed, and one not on it is not', Object.keys(h).join(), 'follow:H-1:production');
  t('DS-785 AC5 the item says production could not be checked because the row is unset, and claims only the default branch',
    /^H-1 is on main since \d{4}-\d\d-\d\d\. Production could not be checked: config §4 "Promotion ref" is unset\. Check: open Osteopaths in the production portal\. Then say done\.$/.test(h['follow:H-1:production']?.need ?? ''), true);

  // A merge commit not read yet waits, never listed early: none recorded (the pass reads the PR again for
  // it), or one the repo root has not fetched (the pass fetches origin while a gated step waits).
  put('nosha785', { ...cfg, port: 4787, tickets: {} });
  commits('nosha785');
  put('nosha785', { ...cfg, port: 4787, tickets: { 'J-1': merged(97, null, [PROD, STAGING]), 'J-2': merged(98, 'f'.repeat(40), [PROD, STAGING]) } });
  t('DS-785 a gated step whose merge commit is not recorded, or not fetched, waits', Object.keys(byKey('nosha785')).join(), '');

  // A feature batch child promoted by a squash: its own merge commit is on no remote ref, so its main
  // gate is the promotion and production is judged by the default branch's commit from the promotion.
  const feat = { ...cfg, port: 4788 };
  put('feat785', { ...feat, tickets: {} });
  const f = commits('feat785');
  const promoted = { batch: { base: 'feat/VPL-842', feature: true, epic: 'VPL-842', promotion: { pr: 1002, merged_at: new Date().toISOString() } } };
  // origin/production already has origin/main's head, but not the promotion, which origin/main lacks too.
  git(f.root, 'update-ref', 'refs/remotes/origin/production', f.merge);
  put('feat785', { ...feat, tickets: { 'K-1': merged(97, f.unpushed, [PROD, STAGING]) }, ...promoted });
  t('DS-785 a squash-promoted child lists its main step and holds its production step while the promotion is not on the default branch it read',
    Object.keys(byKey('feat785')).join(), 'follow:K-1:main');
  // The promotion squashed: its commit sits on origin/main's head, without the child's own merge commit.
  const promo = git(f.root, 'commit-tree', `${f.merge}^{tree}`, '-p', f.merge, '-m', 'Merge pull request #1002 from acme/feat/VPL-842');
  git(f.root, 'update-ref', 'refs/remotes/origin/main', promo);
  t('DS-785 and while production does not have the promotion', Object.keys(byKey('feat785')).join(), 'follow:K-1:main');
  git(f.root, 'update-ref', 'refs/remotes/origin/production', promo);
  t('DS-785 and lists its production step once production has the promotion PR\'s commit, saying nothing unchecked',
    `${Object.keys(byKey('feat785')).join()} ${/^K-1 is on production\. Check: open Osteopaths in the production portal\. Then say done\.$/.test(byKey('feat785')['follow:K-1:production']?.need ?? '')}`, 'follow:K-1:main,follow:K-1:production true');

  // A promotion rebase-merged: its commit names no PR, and the child's own merge commit is rewritten, so
  // production is judged by the promotion's merge commit as recorded, which list's refresh reads.
  const reb = { ...cfg, port: 4792 };
  put('reb785', { ...reb, tickets: {} });
  const rb = commits('reb785');
  const rebased = git(rb.root, 'commit-tree', `${rb.merge}^{tree}`, '-p', rb.merge, '-m', 'VPL-842: add the portal page');
  git(rb.root, 'update-ref', 'refs/remotes/origin/main', rebased);
  git(rb.root, 'update-ref', 'refs/remotes/origin/production', rebased);
  const rebBatch = (merge_commit) => ({ batch: { base: 'feat/VPL-842', feature: true, epic: 'VPL-842', promotion: { pr: 1003, merged_at: new Date(Date.now() + 1000).toISOString(), ...(merge_commit ? { merge_commit } : {}) } } });
  put('reb785', { ...reb, tickets: { 'R-1': merged(97, rb.unpushed, [PROD]) }, ...rebBatch(null) });
  t('DS-785 fix try: a rebase-promoted child with no promotion merge commit recorded waits', Object.keys(byKey('reb785')).join(), '');
  const promoReads = [];
  N.refresh({ word: 'reb785', reads: { ...STUB, fetch: () => true, pr: (r, pr, more) => { promoReads.push(`${pr}${more}`); return { v: pr === 1003 && more === ',mergeCommit' ? { mergeCommit: { oid: rebased } } : null, err: '' }; } } });
  t('DS-785 fix try: list\'s refresh reads the promotion PR\'s merge commit and records it, and the production step is listed unqualified',
    `${promoReads.includes('1003,mergeCommit')} ${queueOf('reb785').promotion_commits?.['1003'] === rebased} ${Object.keys(byKey('reb785')).join()} ${/^R-1 is on production\. Check: open Osteopaths in the production portal\. Then say done\.$/.test(byKey('reb785')['follow:R-1:production']?.need ?? '')}`,
    'true true follow:R-1:production true');
  git(rb.root, 'update-ref', 'refs/remotes/origin/production', rb.merge);
  put('reb785', { ...reb, tickets: { 'R-1': merged(97, rb.unpushed, [PROD]) }, ...rebBatch(rebased) });
  t('DS-785 fix try negative: with the recorded promotion commit not on production, the step waits', Object.keys(byKey('reb785')).join(), '');

  // The same words under two gates are two steps: done on one keeps the other.
  put('dup785', { ...cfg, port: 4789, tickets: {} });
  const d = commits('dup785');
  const twice = [{ step: 'check the portal', row: null, after: 'main' }, { step: 'check the portal', row: null, after: 'production' }];
  put('dup785', { ...cfg, port: 4789, tickets: { 'L-1': merged(95, d.merge, twice) } });
  const doneDup = N.record({ word: 'dup785', ticket: 'follow:L-1:main', action: 'done' });
  t('DS-785 done on a main step keeps a production step worded the same', `${doneDup.ok} ${JSON.stringify(queueOf('dup785').tickets['L-1'].follow_on)}`, `true ${JSON.stringify([twice[1]])}`);

  // Criteria its review left for after the merge that the pass has not made steps yet hold the item
  // off the list, so they never join it after the person saw it.
  const owed = (read) => ({ ...merged(95, d.merge, [PLAIN]), pr_status: { pr: 95, state: 'MERGED', merged_at: minsAgo(5), merge_commit: d.merge, post_merge: [{ step: 'x', needs: 'device' }] }, ...(read ? { post_merge_read: 95 } : {}) });
  put('owe785', { ...cfg, port: 4790, tickets: { 'M-1': owed(false), 'M-2': owed(true) } });
  t('DS-785 a merged PR still owed its review\'s post-merge steps is not listed until the pass adds them', Object.keys(byKey('owe785')).join(), 'follow:M-2');

  // list's refresh fetches origin once in the repo root and reads a merge commit no record has, so an
  // idle batch, which runs no pass, still moves its gated steps on.
  put('idle785', { ...cfg, port: 4791, tickets: {} });
  const i7 = commits('idle785');
  put('idle785', { ...cfg, port: 4791, tickets: { 'N-1': merged(97, null, [STAGING]), 'N-2': merged(98, i7.merge, [PROD]) } });
  const fetches = [];
  N.refresh({ word: 'idle785', reads: { ...STUB, fetch: (dir) => { fetches.push(dir); return true; }, pr: (r, pr, more) => ({ v: pr === 97 && more === ',mergeCommit' ? { mergeCommit: { oid: i7.merge } } : null, err: '' }) } });
  t('DS-785 list\'s refresh fetches the repo root once and records the merge commit no record had',
    `${fetches.length} ${queueOf('idle785').tickets['N-1'].pr_status?.merge_commit === i7.merge} ${Object.keys(byKey('idle785')).join()}`, '1 true follow:N-1:main');

  // The date a follow item gives is when production first had the merge: the production line's merge of
  // it, dated 2026-11-03, not the PR's merge on main two days before.
  put('dated788', { ...cfg, port: 4793, tickets: {} });
  const root788 = join(T, 'repos', 'dated788');
  const dated = (when, ...a) => spawnSync('git', ['-C', root788, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a],
    { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } }).stdout.trim();
  dated('2026-10-30T12:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'deployed');
  const base788 = git(root788, 'rev-parse', 'HEAD');
  dated('2026-11-01T12:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'Merge pull request #95 from acme/x');
  const merge788 = git(root788, 'rev-parse', 'HEAD');
  const prod788 = dated('2026-11-03T12:00:00Z', 'commit-tree', `${merge788}^{tree}`, '-p', base788, '-p', merge788, '-m', 'release');
  git(root788, 'update-ref', 'refs/remotes/origin/main', merge788);
  git(root788, 'update-ref', 'refs/remotes/origin/production', prod788);
  const LEGACY = { step: 'Check after the merge: Verification: manual production run (needs production): open the relay log', row: null, after: 'production' };
  put('dated788', { ...cfg, port: 4793, tickets: { 'Q-1': merged(95, merge788, [PROD, LEGACY]) } });
  t('DS-788 AC1 a production item opens with the day production first had the merge, one Check per step, an older review prefix dropped',
    byKey('dated788')['follow:Q-1:production']?.need,
    'Q-1 is on production since 2026-11-03. Check: open Osteopaths in the production portal. Check: open the relay log. Then say done.');
  // A step's own closing period gives way to the line's, but a command's last `.` is kept.
  const DOTS = [{ step: 'open the relay log.', row: null }, { step: 'run git add .', row: null }];
  put('dated788', { ...cfg, port: 4793, tickets: { 'Q-2': merged(95, merge788, DOTS) } });
  t('DS-788 a step ending a sentence gets one period, and one ending in a command keeps its dot',
    byKey('dated788')['follow:Q-2']?.need?.replace(/^.*?\. Check/, 'Check'), 'Check: open the relay log. Check: run git add . Then say done.');
  // DS-1159: a step made from a review's criterion names the criterion and the PR that left it, which the
  // check-in digest shows from its Check on (followCheckText).
  const CRIT = [{ step: 'delete the Slack DM', row: null, from: 'review', gap: 'AC2', pr: 94 }, { step: 'Ben signs off the copy', row: null, from: 'review', gap: 'AC3' }];
  put('dated788', { ...cfg, port: 4793, tickets: { 'Q-3': merged(95, merge788, CRIT) } });
  t('DS-1159 AC4 a follow item from a criterion names the PR and the criterion',
    N.followCheckText(byKey('dated788')['follow:Q-3'] ?? {}), 'Check: AC2 of PR #94: delete the Slack DM. Check: AC3 of PR #95: Ben signs off the copy. Then say done.');
}

// A feature batch's promotion PR still red once its check tries are spent (pass.mjs
// promotion.red) is one pr item naming the children whose follow items wait on it. DS-784 holds those
// follow items off the list until the promotion merges, so nothing waiting on it is listed above it.
{
  const merged = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(900), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(900) }, ...more });
  const STEP786 = { step: 'build the Flows image', row: 'staging-write' };
  const red = { pr: 1001, head: 'e'.repeat(40), checks: ['flows-image', 'portal (1/3)'], tried: 2, since: minsAgo(30),
    why: `still failing flows-image, portal (1/3) at ${'e'.repeat(12)} after 2 check tries; the last try parked: the Flows image is missing` };
  const batch = (promotion) => ({ batch: { base: 'feat/VPL-842', feature: true, epic: 'VPL-842', promotion } });
  const kids = { 'P-1': merged(91, { follow_on: [STEP786] }), 'P-2': merged(92, { follow_on: [STEP786] }) };
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1001, red }) });
  const items = () => N.collect({ word: 'chi786' }).items;
  const ci = items();
  const pi = ci.find((i) => i.t.key === 'promotion:1001');
  t('DS-786 AC2 a promotion PR red once its tries are spent is listed as a pr item', pi?.kind, 'pr');
  t('DS-786 AC2 it names the failing checks and what desk tried',
    /^promotion PR #1001 \(feat\/VPL-842 into the default branch\) is red, failing flows-image and portal \(1\/3\); it is still failing flows-image, portal \(1\/3\) after 2 check tries; the last try parked: the Flows image is missing, so no more workers go to it\. /.test(pi?.need ?? ''), true);
  t('and gives the merge that refuses until Codex has read its head', pi?.need.includes(`merging it stays yours, pinned to its head (${guardedMerge('chi786', 1001)})`), true);
  t('DS-786 AC3 it names the follow items waiting on it',(pi?.need ?? '').endsWith('The follow steps of P-1 and P-2 wait on it reaching the default branch'), true);
  t('DS-786 AC3 the follow items waiting on it stay held, so nothing waiting on it is listed above it', ci.map((i) => i.t.key).join(), 'promotion:1001');
  t('DS-727 list --json gives a promotion item its promotion PR', N.listItems({ word: 'chi786', reads: null }).items.find((i) => i.key === 'promotion:1001')?.pr, 1001);
  t('DS-786 AC2 desk-q counts it', N.needsCount(loadRepos().find((r) => r.slug === 'acme__chi786')).shown, 1);
  const done786 = N.record({ word: 'chi786', ticket: 'promotion:1001', action: 'done' });
  t('DS-786 done records nothing: the next pass reads its checks again', `${done786.ok} ${queueOf('chi786').promotion.red.pr} ${items().length}`, 'true 1001 1');
  const off786 = N.record({ word: 'chi786', ticket: 'promotion:1001', action: 'not-now', text: 'Ben Lavender' });
  t('DS-786 not-now puts it off', `${off786.ok} ${items().some((i) => i.t.key === 'promotion:1001')}`, 'true false');
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1001, red: { ...red, head: 'f'.repeat(40) } }) });
  t('DS-786 a new head brings it back', items().some((i) => i.t.key === 'promotion:1001'), true);
  // AC4 and AC5: the pass records no red while the PR is draft waiting on children, or green; nor once it merged.
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1001 }) });
  t('DS-786 AC4 AC5 negative: no red recorded, no item', items().map((i) => i.t.key).join(), '');
  // A child promoted by an earlier slice is out: its follow item is listed, and it does not wait on this PR.
  // Its own repo, so the not-now above does not reach it.
  put('omega786', { port: 4797, beat: 1, supervised: true, ...batch({ pr: 1001, red, since: minsAgo(600) }),
    tickets: { 'P-1': kids['P-1'], 'P-2': merged(92, { follow_on: [STEP786], merged_at: minsAgo(60) }) } });
  const split = N.collect({ word: 'omega786' }).items;
  t('DS-786 AC3 only the child merged since the last promotion is named as waiting, and it ranks above a listed follow item',
    `${split.map((i) => i.t.key).join()} ${split[0]?.need.endsWith('The follow steps of P-2 wait on it reaching the default branch')}`, 'promotion:1001,follow:P-1 true');
  // A head the not-now above never saw, so only each guard can keep the item off the list.
  const redD = { ...red, head: 'd'.repeat(40) };
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1001, red: redD }) });
  t('DS-786 control: that red record on the open promotion PR is listed', items().some((i) => i.t.key === 'promotion:1001'), true);
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1001, red: redD, merged_at: minsAgo(1) }) });
  t('DS-786 negative: a merged promotion PR is not listed', items().some((i) => i.t.key === 'promotion:1001'), false);
  put('chi786', { port: 4796, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 1002, red: redD }) });
  t('DS-786 negative: a red record for an earlier promotion PR is not listed', items().some((i) => i.t.key.startsWith('promotion:')), false);
}

// DS-1151: a promotion PR whose owner has not moved its step for a day is one item naming owner and
// step; none once the PR is merged, and none beside a promotion:<n> item for the same PR.
{
  const owner = { pr: 1151, owner: 'driver', next: 'the base gate passes at its head', owned: true, head: 'a'.repeat(40), since: minsAgo(25 * 60), mode: 'on' };
  const batch = (promotion) => ({ batch: { base: 'feat/VPL-1151', feature: true, epic: 'VPL-1151', promotion } });
  const keys = () => N.collect({ word: 'own1151' }).items.map((i) => i.t.key).join();
  put('own1151', { port: 4151, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1151, owner }) });
  const it = N.collect({ word: 'own1151' }).items.find((i) => i.t.key === 'promotion-owner:1151');
  t('DS-1151 AC6 a day unmoved is one item naming the owner and the step', /Its owner is the merge driver, and its next step is: the base gate passes at its head/.test(it?.need ?? ''), true);
  put('own1151', { port: 4151, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1151, owner, merged: [{ pr: 1151 }] }) });
  t('DS-1151 AC6 negative: none once feature mode records it merged', keys(), '');
  const red = { pr: 1151, head: 'a'.repeat(40), checks: ['Unit tests'], tried: 2, since: minsAgo(30), why: 'still red after 2 check tries' };
  put('own1151', { port: 4151, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1151, owner, red }) });
  t('DS-1151 AC6 negative: a PR with a promotion item gets no second one', keys(), 'promotion:1151');
}

// A draft epic PR out of review tries (pass/promotion-pr.mjs, promotion.review_stuck) is one pr
// item naming the tickets held behind its epic key, in its own batch and the repo's others, or that it
// holds none; desk-q counts it; it goes once the pass records the person's acceptance. Synthetic shape of
// the case that found it: an epic PR holding a chain of 31 tickets, one of them in another batch.
{
  const head = '7'.repeat(40);
  const stuck = { pr: 7001, head, why: `no clean review at ${head.slice(0, 12)} after 2 review tries; the last try finished: pr=7001 jira=none`, tried: 2, since: minsAgo(45) };
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, park: { kind: 'hold', question: `held behind ${by}`, since: minsAgo(300) } });
  const chain = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`ABC-${10 + i}`, held(i ? `ABC-${9 + i}` : 'ABC-1')]));
  const batch = (promotion) => ({ batch: { base: 'feat/ABC-1', epic: 'ABC-1', promotion } });
  const kids = { 'ABC-2': { state: 'done', lane: 'A', result: { pr: 7002 }, merged_at: minsAgo(600) } };
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: { ...kids, ...chain }, ...batch({ pr: 7001, review_stuck: stuck }) });
  // A ticket in a named batch of the same repo held behind the epic key is held by it too.
  const sq = join(env.DESK_HOME, 'repos', 'acme__epic1796', 'batches', 'S-1', 'queue.json');
  const ss = join(env.HOME, '.desk-autopilot', 'acme__epic1796', 'batches', 'S-1');
  mkdirSync(dirname(sq), { recursive: true });
  mkdirSync(join(ss, 'orchestrators'), { recursive: true });
  writeFileSync(sq, JSON.stringify({ version: 1, batch: 's1-batch', concurrency: 1, supervised: true, tickets: { 'ABC-90': { key: 'ABC-90', added_at: minsAgo(600), ...held('ABC-1') } } }));
  writeFileSync(join(ss, 'orchestrators', 'q.json'), JSON.stringify({ queue: sq, batch: 's1-batch', pid: 1, at: minsAgo(1) }));
  const items = () => N.collect({ word: 'epic1796' }).items;
  const it = items().find((i) => i.t.key === 'epic-review:7001');
  t('DS-1796 AC1 an epic PR out of review tries is listed as a pr item', it?.kind, 'pr');
  t('DS-1796 AC1 it names the PR, why, and how many tickets it holds',
    /^epic PR #7001 \(feat\/ABC-1 into the default branch\) stays in draft: no clean review after 2 review tries; the last try finished: pr=7001 jira=none, so desk sends it no more review tries\. It holds 31 tickets behind ABC-1: /.test(it?.need ?? ''), true);
  const named = (it?.need ?? '').match(/ABC-\d+/g)?.filter((k) => k !== 'ABC-1') ?? [];
  t('DS-1796 AC1 it names every ticket in the chain, the other batch\'s included', `${new Set(named).size} ${named.includes('ABC-39')} ${named.includes('ABC-90')} ${named.includes('ABC-2')}`, '31 true true false');
  t('DS-1796 AC1 list --json gives it its PR', N.listItems({ word: 'epic1796', reads: null }).items.find((i) => i.key === 'epic-review:7001')?.pr, 7001);
  const count = () => N.needsCount(loadRepos().find((r) => r.slug === 'acme__epic1796'));
  t('DS-1796 AC2 desk-q\'s Needs you count includes it', count().items.some((s) => s.t.key === 'epic-review:7001'), true);
  const done = N.record({ word: 'epic1796', ticket: 'epic-review:7001', action: 'done' });
  t('DS-1796 done records nothing: the next pass reads the PR again', `${done.ok} ${queueOf('epic1796').promotion.review_stuck.pr} ${items().some((i) => i.t.key === 'epic-review:7001')}`, 'true 7001 true');
  // AC3: the pass records the person's acceptance on the record, and the item goes.
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: { ...kids, ...chain }, ...batch({ pr: 7001, review_stuck: { ...stuck, accepted: { by: 'bigben', at: minsAgo(5), url: null, gaps: ['AC2'] } } }) });
  t('DS-1796 AC3 once the acceptance is recorded it leaves Needs you', `${items().some((i) => i.t.key === 'epic-review:7001')} ${count().items.some((s) => s.t.key === 'epic-review:7001')}`, 'false false');
  // Nor does it come back as its owner's item, the step a day unmoved, while the acceptance waits on its
  // review try or that try runs; it does once neither holds.
  const owner = { pr: 7001, owner: 'pass', next: 'a clean review stands at its head', owned: true, head, since: minsAgo(25 * 60), mode: 'on' };
  const accepted = { by: 'bigben', at: minsAgo(5), url: null, gaps: ['AC2'] };
  const promo = (promotion, base_fix = null) => {
    const b = batch({ pr: 7001, owner, ...promotion });
    put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: { ...kids, ...chain }, batch: { ...b.batch, base_fix } });
    const mine = (k) => /^(epic-review|promotion-owner):/.test(k);
    return `${items().map((i) => i.t.key).filter(mine).join()}|${count().items.map((i) => i.t.key).filter(mine).join()}`;
  };
  const tryOf = (x) => ({ kind: 'review', try: 3, head, pr: 7001, at: minsAgo(3), ...x });
  t('DS-1796 AC3 control: a stale owner and no acceptance is listed', promo({}), 'promotion-owner:7001|promotion-owner:7001');
  t('DS-1796 AC3 a recorded acceptance hides the stale owner item too', promo({ review_stuck: { ...stuck, accepted } }), '|');
  t('DS-1796 AC3 and so does the review try it started, running', promo({}, { running: 'sess-1', tries: [tryOf({ accepted: accepted.at })] }), '|');
  t('DS-1796 AC3 negative: that try over, the owner item is back', promo({}, { running: null, tries: [tryOf({ accepted: accepted.at })] }), 'promotion-owner:7001|promotion-owner:7001');
  t('DS-1796 AC3 negative: a running review try that carries no acceptance hides nothing', promo({}, { running: 'sess-1', tries: [tryOf({})] }), 'promotion-owner:7001|promotion-owner:7001');
  t('DS-1796 AC3 negative: nor does an acceptance recorded for an earlier epic PR', promo({ review_stuck: { ...stuck, pr: 6999, accepted } }), 'promotion-owner:7001|promotion-owner:7001');
  // AC4: one holding nothing is still listed, saying so.
  writeFileSync(sq, JSON.stringify({ version: 1, batch: 's1-batch', concurrency: 1, supervised: true, tickets: {} }));
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 7001, review_stuck: stuck }) });
  const none = items().find((i) => i.t.key === 'epic-review:7001');
  t('DS-1796 AC4 an epic PR out of review tries that holds no tickets is still listed, saying it holds none', / It holds no tickets behind ABC-1\. /.test(none?.need ?? ''), true);
  t('DS-1796 AC4 and desk-q counts it', count().items.some((s) => s.t.key === 'epic-review:7001'), true);
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 7001, review_stuck: stuck, merged_at: minsAgo(1) }) });
  t('DS-1796 negative: a merged epic PR is not listed', items().some((i) => i.t.key.startsWith('epic-review:')), false);
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: kids, ...batch({ pr: 7003, review_stuck: stuck }) });
  t('DS-1796 negative: a record for an earlier epic PR is not listed', items().some((i) => i.t.key.startsWith('epic-review:')), false);
  put('epic1796', { port: 4179, beat: 1, supervised: true, tickets: kids, batch: { base: 'feat/ABC-1', epic: 'ABC-1', feature: true, promotion: { pr: 7001, review_stuck: stuck } } });
  t('DS-1796 negative: a feature batch has no epic PR review item', items().some((i) => i.t.key.startsWith('epic-review:')), false);
}

// DS-1152: a green promotion PR waiting on the person's approval is one item from the start, keyed by its
// head, naming the approve command; a void approval is named; no stale-owner item beside it.
{
  const head = 'b'.repeat(40), old = 'c'.repeat(40);
  const owner = { pr: 1152, owner: 'driver', next: 'a person approves merging it at its head', owned: true, head, since: minsAgo(25 * 60), mode: 'on', gate: 'prod', target: 'main' };
  const batch = (promotion, extra = {}) => ({ batch: { base: 'feat/VPL-1152', feature: true, epic: 'VPL-1152', promotion, ...extra } });
  const items = () => N.collect({ word: 'app1152' }).items;
  put('app1152', { port: 4152, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1152, owner }) });
  const it = items().find((i) => i.t.key === `promotion-approve:1152@${head}`);
  t('DS-1152 AC5 one prod-gate item, keyed by its head', items().map((i) => i.t.key).join(), `promotion-approve:1152@${head}`);
  t('DS-1152 AC5 it names the approve command (the standing batch: no DESK_BATCH)', new RegExp(`by running \`node ~/\\.claude/desk/bin/promotion-owner\\.mjs approve 1152 ${head} main\` in `).test(it?.need ?? ''), true);
  t('DS-2107 AC2 the merge of their own it offers asks for the Codex seat first', new RegExp(`or merge it yourself there \\(node ~/\\.claude/desk/bin/gate\\.mjs may-arm 1152 --merge --repo \\S+/\\S+ && gh pr merge 1152 --repo \\S+/\\S+ --merge --match-head-commit ${head}\\)$`).test(it?.need ?? ''), true);
  t('DS-1152 AC5 it says the merge is only on the approval of that commit and target', /is green at bbbbbbbbbbbb, but merging it into main deploys production .*only on your approval of that commit and target/.test(it?.need ?? ''), true);
  put('app1152', { port: 4152, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1152, owner }, { promotion_approval: { pr: 1152, head: old, target: 'main' } }) });
  t('DS-1152 AC4 a void approval is named, and asked again', /^Your approval at cccccccccccc into main is void: its head or target has moved since\. promotion PR #1152/.test(items().find((i) => i.t.key === `promotion-approve:1152@${head}`)?.need ?? ''), true);
  put('app1152', { port: 4152, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1152, owner: { ...owner, gate: undefined, next: 'a person merges it' } }) });
  t('DS-1152 AC6 negative: without the gate it is the stale-owner item, as before', items().map((i) => i.t.key).join(), 'promotion-owner:1152');
  t('whose merge refuses until Codex has read its head', items()[0]?.need.includes(`its next step is: a person merges it, pinned to its head (${guardedMerge('app1152', 1152, { method: ' --merge', head })}).`), true);
  put('app1152', { port: 4152, beat: 1, supervised: true, tickets: {}, ...batch({ pr: 1152, owner: { ...owner, mode: 'shadow' } }) });
  t('DS-1152 negative: in shadow no item', items().map((i) => i.t.key).join(), '');
}

// DS-784: a child of a feature batch merged into the batch base is out only once a promotion PR that
// merged after it has taken it to the default branch, and its follow item is held until then.
{
  const STEP = { step: 'check delete-and-Undo on staging', row: 'staging-write' };
  const child = (pr, m) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(m), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(m) }, follow_on: [STEP] });
  const feature = (word, port, promotion, tickets) => put(word, { port, beat: 1, supervised: true,
    batch: { base: 'feat/P-1-portal', feature: true, epic: 'P-1', promotion }, tickets });
  const follows = (word) => N.collect({ word }).items.filter((i) => i.kind === 'follow');
  // A follow item counts in `shown` where it needs a person, else as a check for a session (issue-1936).
  const count = (word) => ((n) => n.shown + n.follows.length)(N.needsCount(loadRepos().find((r) => r.slug === `acme__${word}`)));

  feature('psi784', 4784, { pr: 101, slice: 1, at: minsAgo(1300) }, { 'P-2': child(97, 1200), 'P-3': child(100, 1000) });
  t('DS-784 AC1 no follow item while the promotion PR is open', follows('psi784').length, 0);
  t('DS-784 AC5 a held follow item counts towards nothing', count('psi784'), 0);

  feature('psi784b', 4785, { pr: 101, slice: 1, at: minsAgo(1300), merged: [{ pr: 101, slice: 1, merged_at: minsAgo(60) }] },
    { 'P-2': child(97, 1200), 'P-3': child(100, 1000) });
  const out = follows('psi784b');
  t('DS-784 AC2 each child is listed once the promotion PR holding its merge has merged', out.map((i) => i.t.key).sort().join(), 'follow:P-2,follow:P-3');
  t('DS-784 AC2 aged from the promotion merge, not the child\'s', out.map((i) => i.since).join(), `${Date.parse(minsAgo(60))},${Date.parse(minsAgo(60))}`);
  t('DS-784 AC5 once listed, it counts', count('psi784b'), 2);

  feature('psi784c', 4786, { pr: 102, slice: 2, since: minsAgo(500), at: minsAgo(500), merged: [{ pr: 101, slice: 1, merged_at: minsAgo(500) }] },
    { 'P-2': child(97, 1200), 'P-4': child(103, 300) });
  t('DS-784 AC3 a child merged after the first promotion stays held until a later one merges',
    follows('psi784c').map((i) => i.t.key).join(), 'follow:P-2');

  // A base desk opens no promotion PR for (set-batch base= with neither feature mode nor an epic) holds
  // nothing: the person lands that branch, and nothing would ever release the hold.
  put('psi784e', { port: 4788, beat: 1, supervised: true, batch: { base: 'feat/plain' }, tickets: { 'P-6': child(106, 40) } });
  const plain = follows('psi784e');
  t('DS-784 a plain base batch lists the item, aged from its own merge', `${plain.map((i) => i.t.key).join()} ${plain[0]?.since === Date.parse(minsAgo(40))}`, 'follow:P-6 true');
  // An epic batch: the epic PR's merge releases it, and a reopen that failed keeps it released.
  const epic = (word, port, promotion) => put(word, { port, beat: 1, supervised: true,
    batch: { base: 'feat/E-1', epic: 'E-1', promotion }, tickets: { 'P-7': child(107, 1200) } });
  epic('psi784f', 4789, { pr: 108, merged_at: minsAgo(90) });
  t('DS-784 an epic batch lists it once the epic PR merged, aged from that merge', follows('psi784f').map((i) => `${i.t.key} ${i.since === Date.parse(minsAgo(90))}`).join(), 'follow:P-7 true');
  epic('psi784g', 4790, { pr: null, why: 'refused', since: minsAgo(90), merged: [{ pr: 108, merged_at: minsAgo(90) }] });
  t('DS-784 and still after a reopen of the next epic PR failed', follows('psi784g').map((i) => i.t.key).join(), 'follow:P-7');
  epic('psi784h', 4791, { pr: 108, at: minsAgo(1300) });
  t('DS-784 an epic batch holds it while the epic PR is open', follows('psi784h').length, 0);
  // The archive check stamps a child promoted before it archives the batch (batch.mjs), and the stamp wins.
  feature('psi784i', 4792, { pr: 101, slice: 1, at: minsAgo(1300) }, { 'P-8': { ...child(109, 1200), promoted_at: minsAgo(20) } });
  t('DS-784 a child stamped promoted is listed, aged from the stamp', follows('psi784i').map((i) => `${i.t.key} ${i.since === Date.parse(minsAgo(20))}`).join(), 'follow:P-8 true');

  put('psi784d', { port: 4787, beat: 1, supervised: true, tickets: { 'P-5': child(105, 30) } });
  const own = follows('psi784d');
  t('DS-784 AC4 a ticket merged into the default branch is listed, aged from its own merge',
    `${own.map((i) => i.t.key).join()} ${own[0]?.since === Date.parse(minsAgo(30))}`, 'follow:P-5 true');
}

// A link to a blocker in no batch closed as Won't Do (pass.mjs wont_do_link) is one triage
// item naming both tickets, beside the ticket's own hold or park, until the pass clears the marker.
{
  const held = { state: 'parked', lane: 'A', held_by: 'X-1', held_outside: 'X-1', wont_do_link: 'X-1', park: { question: 'held by orchestrator: blocked by X-1 — starts once X-1 is Done and on the base', since: minsAgo(30) } };
  put('phi717', { port: 4717, beat: 1, supervised: true, pattern: 'W-[0-9]+', tickets: {
    'W-1': held,
    'W-2': { ...parked('C', 20, 'lane C: the plan needs agreeing'), wont_do_link: 'X-2' },
  }, triage: {
    'W-1': { blockers: [{ key: 'X-1', category: 'done', status: "Won't Do", resolution: "Won't Do", summary: 'Ship the old flag' }] },
    'W-2': { blockers: [{ key: 'X-2', category: 'done', status: 'Closed', resolution: 'Duplicate' }] },
  } });
  const li = () => N.collect({ word: 'phi717' }).items.filter((i) => i.blocker);
  const l1 = li();
  t('DS-717 AC1/AC5 each link is one triage item, the held ticket and the lane C park alike', l1.map((i) => `${i.t.key} ${i.kind}`).join(), 'link:W-1:X-1 triage,link:W-2:X-2 triage');
  t('DS-717 AC1 the item names both tickets, the resolution, and asks whether the link is still right',
    /^W-1 is blocked by X-1 \("Ship the old flag"\), which is in no batch and was closed as Won't Do without landing, so W-1 is held behind it.*Is the link still right\?/.test(l1[0]?.need ?? ''), true);
  t('DS-717 AC5 the lane C park is still listed as its own item', N.collect({ word: 'phi717' }).items.some((i) => i.t.key === 'W-2' && i.kind === 'session'), true);
  const rec717 = N.record({ word: 'phi717', ticket: 'link:W-1:X-1', action: 'done' });
  t('DS-717 done records nothing: the pass clears it once the link goes', `${rec717.ok} ${li().length}`, 'true 2');
  const q717 = queueOf('phi717'); delete q717.tickets['W-1'].wont_do_link;
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__phi717', 'queue.json'), JSON.stringify(q717));
  t('DS-717 AC3 once the pass clears the marker the item leaves the list', li().map((i) => i.t.key).join(), 'link:W-2:X-2');
  // The pass reads a done ticket waiting on no step no more, so it would never clear the marker.
  const q2 = queueOf('phi717'); q2.tickets['W-2'] = { ...q2.tickets['W-2'], state: 'done', park: null, result: {} };
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__phi717', 'queue.json'), JSON.stringify(q2));
  t('DS-717 a ticket finished with no PR lists no link item, since nothing waits on the link', li().length, 0);
  q2.tickets['W-2'].merge_after = 'X-2'; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__phi717', 'queue.json'), JSON.stringify(q2));
  t('DS-717 a done ticket whose merge waits on the link still lists it', li().map((i) => i.t.key).join(), 'link:W-2:X-2');
}

// DS-1107 AC4: a blocker in no batch Done in Jira with its PR still open (pass.mjs open_blocker_pr) is
// one triage item naming that PR, while the ticket is still held behind it.
{
  const held = (b, more = {}) => ({ state: 'parked', lane: 'A', held_by: b, held_outside: b, park: { question: `held by orchestrator: blocked by ${b} — starts once ${b} is Done and on the base`, since: minsAgo(30) }, ...more });
  put('omega1107', { port: 4107, beat: 1, supervised: true, pattern: 'U-[0-9]+', tickets: {
    // An older PR of X-1's merged into another branch is recorded too: the open PR is what is asked.
    'U-1': held('X-1', { open_blocker_pr: { 'X-1': [12] }, unpromoted: { 'X-1': { branch: 'feat/other', pr: null, state: 'none', since: minsAgo(3000) } } }),
    // Released from X-2 by hand since: the record left behind lists nothing.
    'U-2': { state: 'triaged', lane: 'A', open_blocker_pr: { 'X-2': [14] } },
  }, triage: { 'U-1': { blockers: [{ key: 'X-1', category: 'done', status: 'Done', resolution: 'Done', summary: 'Add the flag' }] } } });
  const all = N.collect({ word: 'omega1107' }).items;
  const li = all.filter((i) => i.blocker);
  t('DS-1107 AC4 one item, for the ticket still held behind it', li.map((i) => `${i.t.key} ${i.kind}`).join(), 'link:U-1:X-1 triage');
  t('DS-1107 AC4 and no promote item beside it for the same blocker', all.filter((i) => i.t.key.startsWith('unpromoted:')).map((i) => i.t.key).join(), '');
  t('DS-1107 AC4 it names the open PR', /^U-1 is held behind X-1 \("Add the flag"\), which is Done in Jira, but PR #12 naming it is still open, so its code is not on main and U-1 does not start\. Merge it/.test(li[0]?.need ?? ''), true);
  t('and gives the merge that refuses until Codex has read its head', li[0]?.need.includes(`Merge it, pinned to its head (${guardedMerge('omega1107', 12)}), or close it if X-1 shipped without it`), true);
}

// DS-811: a DS-705-shaped hold. The blocker is Done, and its PR merged into a feature base with no
// promotion PR, recorded by the pass (unpromoted). Once it has been Done a day it is one held item,
// offering promote or start.
{
  const BASE = 'feat/DS-631-levers-auto-trial-adopt';
  const heldOn = (b, hours, more = {}) => ({ state: 'parked', lane: 'A', held_by: b, held_outside: b, park: { question: `held by orchestrator: blocked by ${b} — starts once ${b} is Done and on the base`, since: minsAgo(3000) },
    unpromoted: { [b]: { branch: BASE, pr: null, state: 'none', since: minsAgo(hours * 60), ...more } } });
  put('ds811', { port: 4811, beat: 1, supervised: true, pattern: 'DS-[0-9]+', tickets: {
    'DS-705': heldOn('DS-692', 48), 'DS-706': heldOn('DS-693', 23), 'DS-707': heldOn('DS-694', 48), 'DS-708': heldOn('DS-695', 48),
  }, triage: { 'DS-705': { blockers: [{ key: 'DS-692', category: 'done', resolution: 'Done', summary: 'Adopt the lever' }] } } });
  const items = () => N.collect({ word: 'ds811' }).items;
  const keys = () => items().map((i) => i.t.key).sort().join();
  const i705 = items().find((i) => i.t.key === 'unpromoted:DS-705:DS-692');
  t('DS-811 AC1 DS-1319 AC3 one held item for the hold, naming the base and its promotion PR, offering promote first, then onto the base, then start',
    `${i705?.kind} ${/^DS-705 is held behind DS-692 \("Adopt the lever"\), Done since \d{4}-\d\d-\d\d, whose code merged into feat\/DS-631-levers-auto-trial-adopt, not main\. No PR promotes feat\/DS-631-levers-auto-trial-adopt into main, so nothing lands it\. Promote feat\/DS-631-levers-auto-trial-adopt, move DS-705 onto feat\/DS-631-levers-auto-trial-adopt, or start DS-705 without DS-692/.test(i705?.need ?? '')} ${i705?.actions.map(([a]) => a).join()}`,
    'held true promote,onto,start,not-now');
  t('DS-1319 AC3 onto says it moves the ticket onto the branch its blocker merged into',
    i705?.actions.find(([a]) => a === 'onto')?.[2], 'moves DS-705 onto feat/DS-631-levers-auto-trial-adopt, where DS-692 merged, into the batch running there or one started there for it alone; its PR then targets feat/DS-631-levers-auto-trial-adopt, and that batch\'s next pass lifts the hold');
  t('DS-811 AC2 a blocker Done under a day lists nothing, and no held ticket is listed on its own', keys(), 'unpromoted:DS-705:DS-692,unpromoted:DS-707:DS-694,unpromoted:DS-708:DS-695');
  t('DS-811 AC5 listed again with nothing answered, it is still one item', items().filter((i) => i.t.key === 'unpromoted:DS-705:DS-692').length, 1);
  const before = readFileSync(GH_LOG, 'utf8');
  const p = N.record({ word: 'ds811', ticket: 'unpromoted:DS-705:DS-692', action: 'promote' });
  const made = readFileSync(GH_LOG, 'utf8').slice(before.length);
  const q705 = queueOf('ds811').tickets['DS-705'];
  t('DS-811 AC3 promote with none open opens one from the base into main, ready for review',
    `${p.ok} ${made.includes(`pr create --repo acme/ds811 --base main --head ${BASE} --title DS-631: promote ${BASE} to main`)} ${made.includes('--draft')}`, 'true true false');
  t('DS-811 AC3 the dependant stays held, with the PR recorded as asked for', `${q705.state} ${q705.held_by} ${q705.unpromoted['DS-692'].pr} ${q705.unpromoted['DS-692'].promote}`, 'parked DS-692 931 931');
  t('DS-811 AC3 and its item leaves the list while that PR is open', keys(), 'unpromoted:DS-707:DS-694,unpromoted:DS-708:DS-695');
  const q2 = queueOf('ds811'); q2.tickets['DS-705'].unpromoted['DS-692'].state = 'red';
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__ds811', 'queue.json'), JSON.stringify(q2));
  t('DS-811 it comes back once that PR goes red', /Promotion PR #931, feat\/DS-631-levers-auto-trial-adopt into main, is red, and DS-705 waits until it merges\./.test(items().find((i) => i.t.key === 'unpromoted:DS-705:DS-692')?.need ?? ''), true);
  writeFileSync(join(GH_PRS, 'list-open.json'), JSON.stringify([{ number: 640, isDraft: true }]));
  const mark = readFileSync(GH_LOG, 'utf8').length;
  const named = N.record({ word: 'ds811', ticket: 'unpromoted:DS-707:DS-694', action: 'promote' });
  rmSync(join(GH_PRS, 'list-open.json'));
  t('DS-811 AC3 promote with one open names it and opens none',
    `${named.ok} ${/promotion PR #640 \(.*\) is already open, as a draft; DS-707 stays held/.test(named.line)} ${readFileSync(GH_LOG, 'utf8').slice(mark).includes('pr create')}`, 'true true false');
  const s = N.record({ word: 'ds811', ticket: 'unpromoted:DS-708:DS-695', action: 'start' });
  const q708 = queueOf('ds811').tickets['DS-708'];
  t('DS-811 AC4 start lifts that hold and queues it', `${s.ok} ${q708.state} ${q708.held_by ?? null} ${q708.held_outside ?? null} ${q708.unpromoted ?? null} ${q708.freed_from}`, 'true triaged null null null DS-695');
  t('DS-811 AC4 and its item leaves the list', items().some((i) => i.t.key === 'unpromoted:DS-708:DS-695'), false);
}

// DS-1319 AC3: onto moves the held ticket onto the branch its blocker merged into: a batch is started
// there for it alone, named after the branch and handed to the supervisor, and the standing queue lets
// it go. The repo's origin is a local bare repo holding that branch. Without §3 autopilot-workers yes no
// batch is started for it, as admit --base starts none.
{
  const BASE = 'feat/SV-4153-exit-survey';
  const world = (name, grant, before = () => {}) => {
    put(name, { port: { yes: 5319, ask: 5320 }[grant] ?? 5321, beat: 1, supervised: true, pattern: 'SV-[0-9]+', rows: grant ? { 'autopilot-workers': grant } : {}, tickets: {
      'SV-4155': { state: 'parked', lane: 'A', held_by: 'SV-4154', held_outside: 'SV-4154', park: { question: 'held by orchestrator: blocked by SV-4154 — starts once SV-4154 is Done and on the base', since: minsAgo(3000) },
        unpromoted: { 'SV-4154': { branch: BASE, pr: null, state: 'none', since: minsAgo(48 * 60) } } },
    }, triage: { 'SV-4155': { ticket: 'SV-4155', lane: 'A', blockers: [{ key: 'SV-4154', category: 'done', resolution: 'Done', summary: 'The survey' }] } } });
    const root = join(T, 'repos', name);
    // A file URL whose path ends acme/<name>.git, so the repo's slug, read from its origin, stays acme__<name>.
    const bare = join(T, 'origins', 'acme', `${name}.git`);
    const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('init', '-q', '--bare', bare);
    g('-C', root, 'remote', 'set-url', 'origin', `file://localhost${bare}`);
    g('-C', root, 'commit', '-q', '--allow-empty', '-m', 'init');
    g('-C', root, 'push', '-q', 'origin', 'HEAD:refs/heads/main', `HEAD:refs/heads/${BASE}`);
    const fq = join(env.DESK_HOME, 'repos', `acme__${name}`, 'batches', 'feat-SV-4153-exit-survey', 'queue.json');
    before(fq);
    const r = N.record({ word: name, ticket: 'unpromoted:SV-4155:SV-4154', action: 'onto' });
    return { r, fq, moved: existsSync(fq) ? JSON.parse(readFileSync(fq, 'utf8')) : {} };
  };
  const { r, moved } = world('ds1319', 'yes');
  t('DS-1319 AC3 onto moves it into a batch started on that branch for it alone, handed to the supervisor',
    `${r.ok} ${moved.base} ${moved.epic ?? null} ${moved.supervised} ${Object.keys(moved.tickets ?? {}).join()} ${moved.tickets?.['SV-4155']?.held_outside}`,
    `true ${BASE} null true SV-4155 SV-4154`);
  t('DS-1319 AC3 and says so', /^ds1319 unpromoted:SV-4155:SV-4154: SV-4155 moved from the standing batch to batch feat-SV-4153-exit-survey: .*; batch feat-SV-4153-exit-survey was started on feat\/SV-4153-exit-survey for it and handed to the supervisor \(queue\.mjs transfer --base\); that batch's next pass lifts the hold on SV-4154 once it reads it on feat\/SV-4153-exit-survey\./.test(r.line), true);
  t('DS-1319 AC3 the standing queue no longer holds it, and its item leaves the list',
    `${queueOf('ds1319').tickets['SV-4155'] ?? null} ${N.collect({ word: 'ds1319' }).items.some((i) => i.t.key === 'unpromoted:SV-4155:SV-4154')}`, 'null false');
  const no = world('ds1319b', 'ask');
  t('DS-1319 onto starts no batch without §3 autopilot-workers yes, and leaves the ticket where it was',
    `${no.r.ok} ${existsSync(no.fq)} ${queueOf('ds1319b').tickets['SV-4155']?.state} ${/onto refused: SV-4155 not moved onto feat\/SV-4153-exit-survey: no batch runs on feat\/SV-4153-exit-survey, and starting one without a plan approval needs config §3 autopilot-workers to be "yes" \(it is "ask"\)/.test(no.r.line)}`,
    'false false parked true');
  // A batch a --base start left on the branch unsupervised (that run cut off before it handed over) is
  // taken over and handed to the supervisor, not joined as it is: no supervisor would run the ticket.
  const cut = world('ds1319c', 'no', (fq) => {
    mkdirSync(dirname(fq), { recursive: true });
    writeFileSync(fq, `${JSON.stringify({ version: 1, batch: 'feat-SV-4153-exit-survey', base: BASE, tickets: {} })}\n`);
  });
  t('DS-1319 onto takes over a batch a cut-off start left unsupervised on the branch, and hands it to the supervisor',
    `${cut.r.ok} ${cut.moved.supervised} ${Object.keys(cut.moved.tickets ?? {}).join()} ${/batch feat-SV-4153-exit-survey was left unsupervised by a cut-off start, taken over and handed to the supervisor/.test(cut.r.line)}`,
    'true true SV-4155 true');
}

// DS-1102: a promotion PR that conflicts with its base or fails a check does not answer the promote
// question, whether the pass recorded it so or promote found it so; one that is clean and green does.
{
  const BASE = 'feat/DS-631-levers-auto-trial-adopt';
  const heldOn = (b, more = {}) => ({ state: 'parked', lane: 'A', held_by: b, held_outside: b, park: { question: `held by orchestrator: blocked by ${b} — starts once ${b} is Done and on the base`, since: minsAgo(3000) },
    unpromoted: { [b]: { branch: BASE, pr: null, state: 'none', since: minsAgo(48 * 60), ...more } } });
  put('ds1102', { port: 5102, beat: 1, supervised: true, pattern: 'DS-[0-9]+', tickets: {
    'DS-901': heldOn('DS-801', { pr: 1697, state: 'conflicting', promote: 1697 }),
    'DS-902': heldOn('DS-802', { pr: 1697, state: 'red', failing: ['tests'], promote: 1697 }),
    'DS-903': heldOn('DS-803'), 'DS-904': heldOn('DS-804'), 'DS-905': heldOn('DS-805'),
  } });
  const items = () => N.collect({ word: 'ds1102' }).items;
  const need = (k) => items().find((i) => i.t.key === k)?.need ?? '';
  t('DS-1102 AC1 a promotion PR recorded in conflict stays listed, naming the conflict',
    /Promotion PR #1697, feat\/DS-631-levers-auto-trial-adopt into main, is in conflict with its base, and DS-901 waits until it merges\./.test(need('unpromoted:DS-901:DS-801')), true);
  t('DS-1102 AC2 a promotion PR recorded red stays listed, naming the failed check',
    /Promotion PR #1697, feat\/DS-631-levers-auto-trial-adopt into main, is red with tests failing, and DS-902 waits until it merges\./.test(need('unpromoted:DS-902:DS-802')), true);
  const promoteOn = (ticket, pr) => {
    writeFileSync(join(GH_PRS, 'list-open.json'), JSON.stringify([{ number: 1697, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [], ...pr }]));
    try { return N.record({ word: 'ds1102', ticket, action: 'promote' }); } finally { rmSync(join(GH_PRS, 'list-open.json')); }
  };
  const rec = (k, b) => queueOf('ds1102').tickets[k].unpromoted[b];
  const c = promoteOn('unpromoted:DS-903:DS-803', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
  t('DS-1102 AC1 promote naming an open PR that conflicts records it so, and says the item stays',
    `${c.ok} ${rec('DS-903', 'DS-803').state} ${/is already open, and in conflict with its base; DS-903 stays held behind DS-803 until it merges, and this item stays until it merges cleanly into main\./.test(c.line)}`, 'true conflicting true');
  t('DS-1102 AC1 and its item stays listed, naming the conflict', /is in conflict with its base, and DS-903 waits/.test(need('unpromoted:DS-903:DS-803')), true);
  const red = promoteOn('unpromoted:DS-904:DS-804', { isDraft: true, statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  t('DS-1102 AC2 promote naming a draft that fails a check records it red with that check, not as a draft',
    `${red.ok} ${rec('DS-904', 'DS-804').state} ${JSON.stringify(rec('DS-904', 'DS-804').failing)} ${/and red with tests failing; .* this item stays until it is green\./.test(red.line)}`, 'true red ["tests"] true');
  t('DS-1102 AC2 and its item stays listed, naming the failed check', /is red with tests failing, and DS-904 waits/.test(need('unpromoted:DS-904:DS-804')), true);
  const ok = promoteOn('unpromoted:DS-905:DS-805', { statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  t('DS-1102 AC3 promote naming a clean, green PR records it open and answered, as before',
    `${ok.ok} ${rec('DS-905', 'DS-805').state} ${rec('DS-905', 'DS-805').failing ?? null} ${items().some((i) => i.t.key === 'unpromoted:DS-905:DS-805')}`, 'true open null false');
}

// A hold on a ticket dropped from the batch (dropped_link), a blocker in this batch closed as
// Won't Do with its PR unmerged (wont_do_link) and two tickets linked as blocking each other (cycle_link)
// are each one triage item, and the ticket held behind the dropped one is not listed again.
{
  const heldOn = (k) => ({ state: 'parked', lane: 'A', held_by: k, park: { question: `held by orchestrator: blocked by ${k} — starts once their PRs merge`, since: minsAgo(30) } });
  put('psi718', { port: 4718, beat: 1, supervised: true, pattern: 'V-[0-9]+', tickets: {
    'V-1': { ...heldOn('V-9'), dropped_link: 'V-9' },
    'V-2': { ...heldOn('V-3'), wont_do_link: 'V-3' },
    'V-3': { state: 'triaged', lane: 'A' },
    'V-4': { state: 'triaged', lane: 'A', cycle_link: 'V-5' },
    'V-5': heldOn('V-4'),
  }, triage: {
    'V-2': { blockers: [{ key: 'V-3', category: 'done', resolution: "Won't Do" }] },
    'V-4': { blockers: [{ key: 'V-5', category: 'new' }] },
  } });
  const items = N.collect({ word: 'psi718' }).items;
  const link = (k) => items.find((i) => i.t.key === k);
  t('DS-718 AC3/AC5/AC6 each link is one triage item', items.filter((i) => i.blocker).map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'link:V-1:V-9 triage,link:V-2:V-3 triage,link:V-4:V-5 triage');
  t('DS-718 AC3 the dropped one asks whether the link is still right',
    /^V-1 is held behind V-9, which is no longer in this batch, so nothing releases it\. Is the link still right\?/.test(link('link:V-1:V-9')?.need ?? ''), true);
  t('DS-718 AC5 the one in this batch says so',
    /^V-2 is blocked by V-3, which is in this batch with its PR unmerged and was closed as Won't Do without landing, so V-2 is held behind it/.test(link('link:V-2:V-3')?.need ?? ''), true);
  t('DS-718 AC5 the one in this batch says its hold outlives the link, so the ticket is released by hand',
    /nothing releases it\. Is the link still right\? If not, remove it in Jira, then release V-2 from it \(queue\.mjs set V-2 state=triaged park=null held_by=null, then queue\.mjs front V-2\), as its hold outlives the link;/.test(link('link:V-2:V-3')?.need ?? ''), true);
  t('DS-718 AC6 the cycle names both tickets', /^V-4 and V-5 are linked in Jira as blocking each other/.test(link('link:V-4:V-5')?.need ?? ''), true);
  t('DS-718 AC6 the cycle says how to settle it either way, the held one by release and hold, as its hold outlives its link',
    /If V-4, remove its "is blocked by V-5" link in Jira; .* If V-5, removing V-5's link leaves its hold, so release V-5 \(queue\.mjs set V-5 state=triaged park=null held_by=null, then queue\.mjs front V-5\), then hold V-4 behind it \(queue\.mjs hold V-4 V-5\), and this clears \(1 ticket waits behind this\)$/.test(link('link:V-4:V-5')?.need ?? ''), true);
  t('DS-718 AC3 the ticket held behind the dropped one is not listed a second time', items.some((i) => i.t.key === 'V-1'), false);
}
// DS-1031: a cycle through a merge order is settled by taking the ticket out of that merge order, not only
// by a release, or each would wait for the other to merge.
{
  put('psi1031', { port: 4731, beat: 1, supervised: true, pattern: 'W-[0-9]+', tickets: {
    'W-1': { state: 'triaged', lane: 'A', cycle_link: 'W-2' },
    'W-2': { state: 'triaged', lane: 'A', merge_order: 'W-1|W-3' },
    'W-3': { state: 'triaged', lane: 'A' },
    'W-4': { state: 'triaged', lane: 'A', cycle_link: 'W-5' },
    'W-5': { state: 'running', lane: 'A', merge_order: 'W-6' },
    'W-6': { state: 'parked', lane: 'A', held_by: 'W-4', park: { question: 'held by orchestrator: blocked by W-4 — starts once their PRs merge', since: minsAgo(30) } },
    'W-7': { state: 'triaged', lane: 'A', cycle_link: 'W-8' },
    'W-8': { state: 'parked', lane: 'A', held_by: 'W-7|W-9|W-10', park: { question: 'held by orchestrator: blocked by W-7, W-9, W-10 — starts once their PRs merge', since: minsAgo(30) } },
    'W-9': { state: 'parked', lane: 'A', held_by: 'W-7', park: { question: 'held by orchestrator: blocked by W-7 — starts once their PRs merge', since: minsAgo(30) } },
    'W-10': { state: 'triaged', lane: 'A' },
  }, triage: { 'W-1': { blockers: [{ key: 'W-2', category: 'new' }] }, 'W-4': { blockers: [{ key: 'W-5', category: 'new' }] }, 'W-7': { blockers: [{ key: 'W-8', category: 'new' }] } } });
  const items1031 = N.collect({ word: 'psi1031' }).items;
  const need = items1031.find((i) => i.t.key === 'link:W-1:W-2')?.need ?? '';
  const through = items1031.find((i) => i.t.key === 'link:W-4:W-5')?.need ?? '';
  const both = items1031.find((i) => i.t.key === 'link:W-7:W-8')?.need ?? '';
  t('DS-1031 a release from two holds that lead back names both as freed, so the merge driver holds it behind neither',
    /If W-8, removing W-8's link leaves its hold, so release W-8 from W-7 and W-9 \(queue\.mjs set W-8 held_by=W-10 'freed_from=W-7\|W-9'\), then hold W-7 behind it \(queue\.mjs hold W-7 W-8\), and this clears/.test(both), true);
  t('DS-1031 a cycle through a third ticket cuts the wait that leads back, and releases nothing it does not hold',
    /If W-5, removing W-5's link leaves its hold, so take W-6 out of W-5's merge order \(queue\.mjs set W-5 merge_order=null\), then hold W-4 behind it \(queue\.mjs hold W-4 W-5\), and this clears/.test(through), true);
  t('DS-1031 a cycle through a merge order takes the ticket out of it before the hold, and releases nothing it does not hold',
    /If W-2, removing W-2's link leaves its hold, so take W-1 out of W-2's merge order \(queue\.mjs set W-2 merge_order=W-3\), then hold W-1 behind it \(queue\.mjs hold W-1 W-2\), and this clears/.test(need), true);
}

// A cycle through a ticket on hold until its release: its blockers are in the hold's park, which no set
// ends, so the command printed takes the one that leads back out of there, and the queue accepts it.
{
  const laid = (by) => ({ state: 'parked', lane: 'A', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', from: 'triaged', until_release: true, held_by: by, since: minsAgo(30) } });
  put('psi1865', { port: 4765, beat: 1, supervised: true, pattern: 'U-[0-9]+', tickets: {
    'U-1': { state: 'triaged', lane: 'A', cycle_link: 'U-2' }, 'U-2': laid('U-1|U-3'), 'U-3': { state: 'triaged', lane: 'A' },
  }, triage: { 'U-1': { blockers: [{ key: 'U-2', category: 'new' }] } } });
  const need = N.collect({ word: 'psi1865' }).items.find((i) => i.t.key === 'link:U-1:U-2')?.need ?? '';
  t('DS-1865 a cycle through a hold until release takes the blocker out of that hold',
    /If U-2, removing U-2's link leaves its hold, so take U-1 out of U-2's hold, which stays until its release \(queue\.mjs set U-2 park\.held_by=U-3 freed_from=U-1\), then hold U-1 behind it \(queue\.mjs hold U-1 U-2\), and this clears/.test(need), true);
  const { applySet } = await import('../desk/bin/queue-writer.mjs');
  const u2 = { key: 'U-2', ...laid('U-1|U-3') };
  applySet(u2, (/queue\.mjs set U-2 ([^)]*)\)/.exec(need)?.[1] ?? 'state=triaged').split(' '));
  t('DS-1865 and the queue takes that command, keeping the hold', `${u2.state} ${u2.park.kind} ${u2.park.held_by}`, 'parked capacity U-3');
}

// DS-657 AC1/AC2: a link item counts the ticket on the link and every ticket held behind that one, and
// ranks by it, as the link is the only item the held chain is listed under.
{
  const heldOn = (k) => ({ state: 'parked', lane: 'A', held_by: k, park: { question: `held by orchestrator: blocked by ${k} — starts once their PRs merge`, since: minsAgo(30) } });
  put('link657', { port: 4757, beat: 1, supervised: true, pattern: 'V-[0-9]+', tickets: {
    'V-1': { ...heldOn('V-9'), dropped_link: 'V-9' }, 'V-2': heldOn('V-1'), 'V-3': heldOn('V-2'),
    'V-4': parked('A', 300, 'Which endpoint?'),
    // Held behind V-4, so it waits on V-4, not on its Won't Do link to X-9.
    'V-5': { ...heldOn('V-4'), wont_do_link: 'X-9' },
  }, triage: { 'V-5': { blockers: [{ key: 'X-9', category: 'done', resolution: "Won't Do" }] } } });
  const items = N.collect({ word: 'link657' }).items;
  t('DS-657 AC1 a dropped link counts the ticket on it and those held behind that one',
    /\(3 tickets wait behind this\)$/.test(items.find((i) => i.t.key === 'link:V-1:V-9')?.need ?? ''), true);
  t('DS-657 AC1 a link on a ticket held on another blocker counts nothing: nothing waits on that link',
    /wait(s)? behind this/.test(items.find((i) => i.t.key === 'link:V-5:X-9')?.need ?? 'missing wait behind this'), false);
  t('DS-657 AC2 and ranks ahead of one that has waited longer', items.map((i) => i.t.key).join(), 'link:V-1:V-9,V-4,link:V-5:X-9');
}

// A lane C park held behind a dropped ticket is freed from that hold alone: a release would drop its park
// and send it to a worker.
{
  put('psi718c', { port: 4719, beat: 1, supervised: true, pattern: 'V-[0-9]+', tickets: {
    'V-6': { state: 'parked', lane: 'C', held_by: 'V-8', dropped_link: 'V-8', park: { question: 'lane C — needs the person', since: minsAgo(30) } },
  } });
  const need = N.collect({ word: 'psi718c' }).items.find((i) => i.t.key === 'link:V-6:V-8')?.need ?? '';
  t('DS-718 AC3 a lane C park held behind a dropped ticket is freed from that hold and keeps its park',
    need.includes('release V-6 from it (queue.mjs set V-6 held_by=null freed_from=V-8)') && !need.includes('park=null'), true);
}

// A ticket held behind several blockers, freed from a dropped one: the rest of held_by is quoted, as a
// shell reads `|` as a pipe, and freed_from names the dropped one so the merge driver's --deps skip it.
{
  put('psi718m', { port: 4720, beat: 1, supervised: true, pattern: 'V-[0-9]+', tickets: {
    'V-10': { state: 'parked', lane: 'A', held_by: 'V-9|V-11|V-12', dropped_link: 'V-9', park: { question: 'held by orchestrator: blocked by V-9, V-11, V-12 — starts once their PRs merge', since: minsAgo(30) } },
    'V-11': { state: 'triaged', lane: 'A' }, 'V-12': { state: 'triaged', lane: 'A' },
  } });
  const need = N.collect({ word: 'psi718m' }).items.find((i) => i.t.key === 'link:V-10:V-9')?.need ?? '';
  t('DS-718 AC3 freeing one of several holds quotes the rest and records the freed one',
    need.includes("release V-10 from it (queue.mjs set V-10 'held_by=V-11|V-12' freed_from=V-9)"), true);
}

// DS-800: one ticket queued in two repos on the same Jira site. The copy held behind a ticket the other
// repo's batch has is the extra one, listed as a duplicate with drop recommended in place of its dropped
// link; the other copy lists nothing, and dropping the extra one leaves it as it is.
{
  const heldOn = (k) => ({ state: 'parked', lane: 'A', held_by: k, park: { question: `held by orchestrator: blocked by ${k} — starts once their PRs merge`, since: minsAgo(30) } });
  const site = 'acme.atlassian.net';
  put('zen800', { port: 4800, beat: 1, supervised: true, site, tickets: { 'SV-84': { state: 'running', lane: 'A' }, 'SV-91': heldOn('SV-84') } });
  put('web800', { port: 4810, beat: 1, supervised: true, site, tickets: { 'SV-91': { ...heldOn('SV-84'), dropped_link: 'SV-84' }, 'SV-70': { state: 'triaged', lane: 'A' } } });
  const web = N.collect({ word: 'web800' }).items;
  const dup = web.find((i) => i.t.key === 'SV-91');
  t('DS-800 AC2 the copy whose blocker is in the other repo is listed as a duplicate', dup?.kind, 'duplicate');
  t('DS-800 AC2 drop is recommended for it', `${dup?.actions.map(([a]) => a).join()} ${!!dup?.actions[0][1]}`, 'drop,not-now true');
  t('DS-800 AC2 its need names the other repo\'s copy and the blocker there',
    /^SV-91 is queued here and in acme\/zen800's standing batch \(parked\), .* held behind SV-84, which is in that batch and not this one/.test(dup?.need ?? ''), true);
  t('DS-800 AC2 the dropped link item is not listed beside it', web.some((i) => i.t.key === 'link:SV-91:SV-84'), false);
  t('DS-800 AC2 the other copy is not listed as a duplicate', N.collect({ word: 'zen800' }).items.some((i) => i.kind === 'duplicate'), false);
  const zenBefore = JSON.stringify(queueOf('zen800'));
  const rec = N.record({ word: 'web800', ticket: 'SV-91', action: 'drop' });
  t('DS-800 AC3 drop on the duplicate is recorded', rec.ok, true);
  t('DS-800 AC3 the copy in repo B is removed, and the rest of its batch stays', `${'SV-91' in queueOf('web800').tickets} ${'SV-70' in queueOf('web800').tickets}`, 'false true');
  t('DS-800 AC3 the copy in repo A is unchanged', JSON.stringify(queueOf('zen800')), zenBefore);
  t('DS-800 AC3 and nothing is listed for it any more', N.collect({ word: 'zen800' }).items.concat(N.collect({ word: 'web800' }).items).some((i) => i.ticket === 'SV-91'), false);

  // Neither copy waits on the other's batch: each lists the other, with drop offered but not recommended.
  put('zen800b', { port: 4820, beat: 1, supervised: true, site, tickets: { 'SV-95': { state: 'triaged', lane: 'A' } } });
  put('web800b', { port: 4830, beat: 1, supervised: true, site, tickets: { 'SV-95': { state: 'triaged', lane: 'A' } } });
  for (const w of ['zen800b', 'web800b']) {
    const it = N.collect({ word: w }).items.find((i) => i.t.key === 'SV-95');
    t(`DS-800 neither copy held on the other: ${w} lists it, drop not recommended`, `${it?.kind} ${it?.actions.map(([a]) => a).join()} ${it?.actions[0][1]}`, 'duplicate drop,not-now null');
  }
  // A copy parked on its own question lists that park beside its duplicate item; not-now puts off both.
  put('zen800n', { port: 4870, beat: 1, supervised: true, site, tickets: { 'SV-97': { state: 'triaged', lane: 'A' } } });
  put('web800n', { port: 4880, beat: 1, supervised: true, site, tickets: { 'SV-97': { state: 'parked', lane: 'A', park: { question: 'Which colour is the button?', since: minsAgo(30) } } } });
  const kinds = () => N.collect({ word: 'web800n' }).items.filter((i) => i.t.key === 'SV-97').map((i) => i.kind).sort().join();
  t('a parked copy lists its park and its duplicate item', kinds(), 'duplicate,parked');
  const nn = N.record({ word: 'web800n', ticket: 'SV-97', action: 'not-now' });
  t('not-now on it puts off its park and its duplicate item', `${nn.ok} ${kinds()}`, 'true ');
  // The same key on another Jira site, or a repo with no tracker, is another ticket.

  put('other800', { port: 4840, beat: 1, supervised: true, site: 'other.atlassian.net', tickets: { 'SV-96': { state: 'triaged', lane: 'A' } } });
  put('none800', { port: 4850, beat: 1, supervised: true, tickets: { 'SV-96': { state: 'triaged', lane: 'A' } } });
  put('zen800c', { port: 4860, beat: 1, supervised: true, site, tickets: { 'SV-96': { state: 'triaged', lane: 'A' } } });
  t('DS-800 a key on another Jira site or in a repo with no tracker is no duplicate',
    ['other800', 'none800', 'zen800c'].some((w) => N.collect({ word: w }).items.some((i) => i.kind === 'duplicate')), false);
  // Their items are these checks' alone: later ones list every repo.
  for (const w of ['zen800', 'web800', 'zen800b', 'web800b', 'zen800n', 'web800n', 'other800', 'none800', 'zen800c']) {
    for (const d of [join(env.DESK_CONFIG_ROOT, 'repos', `acme__${w}`), join(env.DESK_HOME, 'repos', `acme__${w}`)]) rmSync(d, { recursive: true, force: true });
  }
}

// A lane C park whose hold the pass lifted once its sibling merged is listed, as the batch's plan-first
// item (issue-1384), recommending open.
{
  put('chi715', { port: 4715, beat: 1, supervised: true, tickets: {
    'L-1': { ...parked('C', 20, 'lane C — spans layers'), held_by: null, held_outside: null },
    'L-0': { state: 'done', lane: 'A', result: { pr: 70 }, merged_at: minsAgo(30), pr_status: { pr: 70, state: 'MERGED' } },
  } });
  const it = N.collect({ word: 'chi715' }).items.find((i) => i.t.key === 'L-1' || i.planFirst?.includes('L-1'));
  t('DS-715 AC2 a lane C park whose hold lifted is listed recommending open', `${it?.kind} ${it?.actions[0][0]}`, 'plan-first open');
}

// ---- DS-546: list settles what finished outside desk, reading GitHub, Jira and git again (stubbed here),
// and done on a session item reads its PR and ticket.
{
  const CURL = 'Posting the fixture needs curl, which is denied to every worker. Can you post it?';
  put('mu546', { port: 5546, beat: 1, supervised: true, pattern: 'M-[0-9]+', tickets: {
    // Done once with its PR open, then requeued: the last pass's PR status still reads it open.
    'M-1': { ...parked('B', 60, CURL), draft_pr: 911, pr_status: { pr: 911, state: 'OPEN', isDraft: true } },
    'M-2': { ...parked('C', 50, 'lane C: the plan needs agreeing'), draft_pr: 912 },
    'M-3': { ...parked('A', 40, 'Which endpoint?'), draft_pr: 913 },
    'M-4': parked('C', 30, 'lane C: the plan needs agreeing'),
    'M-5': { ...parked('B', 20, CURL), draft_pr: 915 },
    'M-6': { ...parked('A', 10, 'Retry or fail?'), draft_pr: 916 },
    // Its PR merged, then it was requeued for more work and parked again with no new PR.
    'M-7': { ...parked('B', 5, CURL), merged_at: '2026-11-01T10:00:00Z', result: { pr: 917 } },
  } });
  const prs = { 911: 'MERGED', 912: 'MERGED', 913: 'OPEN', 915: 'OPEN', 916: 'MERGED', 917: 'MERGED' };
  const jira = { 'M-1': 'done', 'M-2': 'indeterminate', 'M-4': 'indeterminate', 'M-6': 'done', 'M-7': 'done' };
  const reads = { pr: (_r, n) => ({ v: prs[n] ? { state: prs[n], mergedAt: '2026-11-09T19:40:54Z', isDraft: prs[n] === 'OPEN' } : null, err: prs[n] ? '' : 'no such PR' }),
    ticket: (_r, k) => jira[k] ?? null, git: () => null };
  const mu = () => Object.fromEntries(N.collect({ word: 'mu546' }).items.map((i) => [i.t.key, i]));
  t('DS-546 AC4 a session item on a step no worker is allowed offers done, and never resume', mu()['M-1']?.actions.map((a) => a[0]).join(), 'open,done,drop,not-now');
  const settled = N.refresh({ word: 'mu546', reads });
  t('DS-546 AC1 list closes a session item and a parked item whose PR merged and whose ticket is done, and says so',
    settled.join(' | '), 'mu546 M-1: PR #911 merged at 2026-11-09 19:40 UTC, and M-1 is done in Jira, so it is recorded done and off your list. | mu546 M-6: PR #916 merged at 2026-11-09 19:40 UTC, and M-6 is done in Jira, so it is recorded done and off your list.');
  const m1 = queueOf('mu546').tickets['M-1'];
  t('DS-546 AC1 it is recorded done as the pass records a ticket shipped elsewhere', `${m1.state} ${m1.park} ${m1.result?.pr} ${/^shipped outside its worker: PR #911 merged/.test(m1.result?.summary)}`, 'done null 911 true');
  t('DS-546 AC1 its PR status is marked merged too, so it is not listed as an open PR', `${m1.pr_status?.state} ${m1.pr_status?.merged_at}`, 'MERGED 2026-11-09T19:40:54Z');
  t('DS-546 AC1 neither is listed; a merged PR on a ticket not done, an open PR, no PR and a PR merged before a requeue stay',
    Object.keys(mu()).sort().join(), 'M-2,M-3,M-4,M-5,M-7');
  t('DS-546 AC1 a ticket requeued after its PR merged is not closed on that PR', queueOf('mu546').tickets['M-7'].state, 'parked');
  t('DS-546 AC1 a second list closes nothing more', N.refresh({ word: 'mu546', reads }).length, 0);
  const d5 = N.record({ word: 'mu546', ticket: 'M-5', action: 'done', reads });
  t('DS-546 AC2 done on a session item whose PR is unmerged refuses, saying so, and it stays parked',
    `${d5.ok} ${d5.line} ${queueOf('mu546').tickets['M-5'].state}`, 'false mu546 M-5: GitHub shows PR #915 unmerged, still a draft, so it is not recorded done and stays on your list. Say done once it has merged. parked');
  const d2 = N.record({ word: 'mu546', ticket: 'M-2', action: 'done', reads });
  t('DS-546 AC2 done on a session item whose PR merged records it done with the reason, and it leaves the list',
    `${d2.ok} ${d2.line} ${queueOf('mu546').tickets['M-2'].state} ${'M-2' in mu()}`,
    'true mu546 M-2: recorded done (you said done; PR #912 merged at 2026-11-09 19:40 UTC; M-2 is not done in Jira yet), so it is off your list. done false');
  const d4 = N.record({ word: 'mu546', ticket: 'M-4', action: 'done', reads });
  t('DS-546 AC2 done on a session item with no PR records it done', `${d4.ok} ${queueOf('mu546').tickets['M-4'].state} ${queueOf('mu546').tickets['M-4'].result?.pr ?? null}`, 'true done null');
  t('DS-546 AC2 done on a parked item is still not an action', N.record({ word: 'mu546', ticket: 'M-3', action: 'done', reads }).ok, false);
  const unread = { ...reads, pr: () => ({ v: null, err: 'HTTP 502' }) };
  put('mu546b', { port: 5549, beat: 1, supervised: true, tickets: { 'MB-1': { ...parked('B', 60, CURL), draft_pr: 931 } } });
  const db1 = N.record({ word: 'mu546b', ticket: 'MB-1', action: 'done', reads: unread });
  t('DS-546 AC2 done on a session item whose PR cannot be read refuses, naming why', `${db1.ok} ${db1.line} ${queueOf('mu546b').tickets['MB-1'].state}`,
    "false mu546b MB-1: could not read PR #931's state from GitHub (HTTP 502), so it is not recorded done and stays on your list. parked");

  // Done on a session item reads its PR from pr_status, then from GitHub by its key, before recording it
  // done with no PR.
  put('mu817', { port: 5817, beat: 1, supervised: true, pattern: 'AA-[0-9]+', tickets: {
    // AA-88's shape: its open PR is known only from the last pass's pr_status.
    'AA-88': { ...parked('B', 60, CURL), pr_status: { pr: 192, state: 'OPEN', isDraft: true } },
    'AA-89': parked('B', 50, CURL),
    'AA-90': parked('B', 40, CURL),
    'AA-91': parked('B', 30, CURL),
    // Its PR merged, then it was requeued and parked again: that merged PR is not its PR now.
    'AA-92': { ...parked('B', 20, CURL), merged_at: '2026-11-01T10:00:00Z', result: { pr: 180 }, pr_status: { pr: 180, state: 'MERGED' } },
    // An earlier round's PR closed unmerged, and a respawn cleared result and draft_pr but not pr_status.
    'AA-93': { ...parked('B', 15, CURL), pr_status: { pr: 181, state: 'CLOSED' } },
    'AA-94': { ...parked('B', 10, CURL), pr_status: { pr: 182, state: 'CLOSED' } },
  } });
  const gh817 = { 192: 'OPEN', 193: 'OPEN', 194: 'OPEN', 180: 'MERGED', 181: 'CLOSED', 182: 'CLOSED' };
  const searched = [];
  const reads817 = { ...reads, ticket: () => 'indeterminate',
    pr: (_r, n) => ({ v: gh817[n] ? { state: gh817[n], mergedAt: gh817[n] === 'MERGED' ? '2026-11-01T10:00:00Z' : null, isDraft: gh817[n] === 'OPEN' } : null, err: gh817[n] ? '' : 'no such PR' }),
    open: (_r, key) => { searched.push(key); return key === 'AA-91' ? { pr: null, err: 'HTTP 502' } : { pr: key === 'AA-89' ? 193 : key === 'AA-94' ? 194 : null, err: '' }; } };
  const q817 = () => queueOf('mu817').tickets;
  const a1 = N.record({ word: 'mu817', ticket: 'AA-88', action: 'done', reads: reads817 });
  t('DS-817 AC1 done on a ticket whose open PR is only in pr_status refuses, naming it, and it stays on the list',
    `${a1.ok} ${a1.line} ${q817()['AA-88'].state} ${q817()['AA-88'].result?.pr ?? null}`,
    'false mu817 AA-88: GitHub shows PR #192 unmerged, still a draft, so it is not recorded done and stays on your list. Say done once it has merged. parked null');
  t('DS-817 AC1 a PR in pr_status is read, not searched for', searched.includes('AA-88'), false);
  const a2 = N.record({ word: 'mu817', ticket: 'AA-89', action: 'done', reads: reads817 });
  t('DS-817 AC2 done on a ticket with no PR recorded and an open PR naming its key refuses, naming that PR',
    `${a2.ok} ${a2.line} ${q817()['AA-89'].state}`,
    'false mu817 AA-89: GitHub shows PR #193 unmerged, still a draft, so it is not recorded done and stays on your list. Say done once it has merged. parked');
  const a3 = N.record({ word: 'mu817', ticket: 'AA-90', action: 'done', reads: reads817 });
  t('DS-817 AC3 done on a ticket with no PR anywhere and none naming its key records it done with no PR',
    `${a3.ok} ${a3.line} ${q817()['AA-90'].state} ${q817()['AA-90'].result?.pr ?? null}`,
    'true mu817 AA-90: recorded done (you said done; it has no PR; AA-90 is not done in Jira yet), so it is off your list. done null');
  const a4 = N.record({ word: 'mu817', ticket: 'AA-91', action: 'done', reads: reads817 });
  t('DS-817 done when GitHub cannot be searched for its key refuses, naming why',
    `${a4.ok} ${a4.line} ${q817()['AA-91'].state}`,
    'false mu817 AA-91: could not look on GitHub for an open PR naming AA-91 (HTTP 502), so it is not recorded done and stays on your list. parked');
  const a5 = N.record({ word: 'mu817', ticket: 'AA-92', action: 'done', reads: reads817 });
  t('DS-817 a PR merged before a requeue is not taken from pr_status: it searches, and records no PR',
    `${a5.ok} ${searched.includes('AA-92')} ${q817()['AA-92'].state} ${/it has no PR/.test(q817()['AA-92'].result?.summary)}`, 'true true done true');
  const a6 = N.record({ word: 'mu817', ticket: 'AA-93', action: 'done', reads: reads817 });
  t('DS-817 a PR in pr_status that GitHub shows closed unmerged is passed over: it searches, and records no PR',
    `${a6.ok} ${searched.includes('AA-93')} ${q817()['AA-93'].state} ${/it has no PR/.test(q817()['AA-93'].result?.summary)}`, 'true true done true');
  const a7 = N.record({ word: 'mu817', ticket: 'AA-94', action: 'done', reads: reads817 });
  t('DS-817 AC2 a closed PR in pr_status does not hide the open one naming its key',
    `${a7.ok} ${a7.line} ${q817()['AA-94'].state}`,
    'false mu817 AA-94: GitHub shows PR #194 unmerged, still a draft, so it is not recorded done and stays on your list. Say done once it has merged. parked');
  // Every open PR is read, not a text search, which never reads a branch; only a PR whose title or
  // branch names the key itself counts.
  const ghLogAt = existsSync(GH_LOG) ? readFileSync(GH_LOG, 'utf8').length : 0;
  writeFileSync(join(GH_PRS, 'list-open.json'), JSON.stringify([
    { number: 201, title: 'AA-890 something else', headRefName: 'fix/AA-890-other' },
    { number: 202, title: 'Fix the widget (AA-89)', headRefName: 'fix/widget' },
    { number: 200, title: 'Unrelated', headRefName: 'fix/AA-89-widget' },
  ]));
  t('DS-817 AC2 the open PR found by key is the newest whose title or branch names the key', JSON.stringify(N.READS.open({ slug: 'acme__mu817' }, 'AA-89')), '{"pr":202,"err":""}');
  t('DS-817 AC2 the open PRs are listed whole, not searched by text', /pr list .*--state open/.test(readFileSync(GH_LOG, 'utf8').slice(ghLogAt)) && !/--search/.test(readFileSync(GH_LOG, 'utf8').slice(ghLogAt)), true);
  t('DS-817 AC2 a PR whose title and branch name another key is not taken', N.READS.open({ slug: 'acme__mu817' }, 'AA-88').pr, null);
  writeFileSync(join(GH_PRS, 'list-open.json'), JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ number: i + 1, title: 'x', headRefName: `b${i}` }))));
  t('DS-817 an open-PR list that may be cut short is a failure, not no PR', /cut short/.test(N.READS.open({ slug: 'acme__mu817' }, 'AA-89').err), true);
  writeFileSync(join(GH_PRS, 'list-open.json'), JSON.stringify([{ number: 200, title: 'Unrelated', headRefName: 'fix/AA-89-widget' }]));
  t('DS-817 AC2 a PR whose branch alone names the key is found', N.READS.open({ slug: 'acme__mu817' }, 'AA-89').pr, 200);
  rmSync(join(GH_PRS, 'list-open.json'));
  t('DS-817 AC3 none open on GitHub reads as no PR, not a failure', JSON.stringify(N.READS.open({ slug: 'acme__mu817' }, 'AA-89')), '{"pr":null,"err":""}');

  // A park waiting on issue links only the person makes keeps them in clears_when alone: its PR merging
  // and its ticket going done close neither it nor its links, which the pass reads on Jira.
  const linked = (lane, m, question, pr) => { const p = parked(lane, m, question);
    return { ...p, result: { pr }, park: { ...p.park, clears_when: { kind: 'links-made', links: [{ key: `ML-${pr - 940}`, type: 'Relates', other: 'ML-9' }], pr } } }; };
  put('mu546c', { port: 5550, beat: 1, supervised: true, pattern: 'ML-[0-9]+', tickets: {
    'ML-1': linked('A', 60, 'Issue links not made: ML-1 Relates ML-9', 941),
    'ML-2': linked('B', 50, CURL, 942),
  } });
  const mergedDone = { pr: () => ({ v: { state: 'MERGED', mergedAt: '2026-11-09T19:40:54Z', isDraft: false }, err: '' }), ticket: () => 'done', git: () => null };
  t('DS-546 AC1 list leaves a park waiting on issue links open, its PR merged and its ticket done',
    `${N.refresh({ word: 'mu546c', reads: mergedDone }).length} ${queueOf('mu546c').tickets['ML-1'].park?.clears_when?.links?.length}`, '0 1');
  const dl2 = N.record({ word: 'mu546c', ticket: 'ML-2', action: 'done', reads: mergedDone });
  t('DS-546 AC2 done on a session item waiting on issue links refuses, naming them, and keeps them',
    `${dl2.ok} ${dl2.line} ${queueOf('mu546c').tickets['ML-2'].park?.clears_when?.links?.length}`,
    'false mu546c ML-2: it waits on issue links ML-2 Relates ML-9 made, so it is not recorded done and stays on your list: the next pass records it done once each is on Jira. 1');

  // A repo with no tracker: a merged PR is enough, and the CLI list reads it from GitHub (the fake gh).
  put('nu546', { port: 5547, beat: 1, supervised: true, tickets: { 'NU-1': { ...parked('B', 60, CURL), draft_pr: 921 }, 'NU-2': { ...parked('B', 50, CURL), draft_pr: 922 } } });
  onGitHub(921, { state: 'MERGED', mergedAt: '2026-11-09T19:40:54Z', isDraft: false });
  onGitHub(922, { state: 'OPEN', mergedAt: null, isDraft: true });
  // DS-701 AC2: list --json --no-settle writes nothing, though a settling list would close NU-1.
  const stamps = () => {
    const dirs = [join(env.DESK_HOME, 'repos', 'acme__nu546'), join(env.HOME, '.desk-autopilot', 'acme__nu546')];
    const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [`${join(d, e.name)} ${statSync(join(d, e.name)).mtimeMs}`])) : []);
    return [...dirs.flatMap(walk), existsSync(ANSWERS) ? `answers ${statSync(ANSWERS).mtimeMs}` : 'answers none'].sort().join('\n');
  };
  const before701 = stamps();
  const ns701 = cli('list', '--json', '--no-settle', 'nu546');
  const nj701 = JSON.parse(ns701.out || '{}');
  t('DS-701 AC2 list --json --no-settle changes no queue, state or answer file (by mtime)', `${ns701.code} ${stamps() === before701} ${before701.includes('queue.json')}`, '0 true true');
  t('DS-701 AC2 and lists the item a settle would have closed', `${nj701.settled} ${nj701.items?.map((i) => i.key).join()} ${queueOf('nu546').tickets['NU-1'].state}`, 'false NU-1,NU-2 parked');
  t('DS-701 list --no-settle without --json prints the list unsettled', cli('list', '--no-settle', 'nu546').out.split('\n').filter((l) => / \| /.test(l)).map((l) => l.split(' ')[1]).join(), 'NU-1,NU-2');
  t('DS-701 an unknown flag still refuses', cli('list', '--nope').code, 11);
  const nuList = cli('list', 'nu546');
  t('DS-546 AC1 the CLI list closes it with no tracker, says so first, and lists only what is left',
    `${nuList.code} ${nuList.out.split('\n')[0]} ${nuList.out.split('\n').filter((l) => / \| /.test(l)).map((l) => l.split(' ')[1]).join()} ${queueOf('nu546').tickets['NU-1'].state}`,
    '0 nu546 NU-1: PR #921 merged at 2026-11-09 19:40 UTC, so it is recorded done and off your list. NU-2 done');
  // DS-701: list --json settles first, as list does, and carries the lines that say what it settled.
  put('nu701', { port: 5701, beat: 1, supervised: true, tickets: { 'NV-1': { ...parked('B', 60, CURL), draft_pr: 925 }, 'NV-2': { ...parked('B', 50, CURL), draft_pr: 926 } } });
  onGitHub(925, { state: 'MERGED', mergedAt: '2026-11-09T19:40:54Z', isDraft: false });
  onGitHub(926, { state: 'OPEN', mergedAt: null, isDraft: true });
  const sj701 = JSON.parse(cli('list', '--json', 'nu701').out || '{}');
  t('DS-701 list --json settles first and says what it settled', `${sj701.settled} ${sj701.settled_lines?.join(' | ')} | ${sj701.items?.map((i) => i.key).join()} ${queueOf('nu701').tickets['NV-1'].state}`,
    'true nu701 NV-1: PR #925 merged at 2026-11-09 19:40 UTC, so it is recorded done and off your list. | NV-2 done');

  // DS-573: a parked item whose PR merged with its ticket not done in Jira goes back to a worker for its
  // after-merge steps, and leaves the list; one whose PR is open stays as it was.
  put('mt573', { port: 5573, beat: 1, supervised: true, pattern: 'MT-[0-9]+', tickets: {
    'MT-1': { ...parked('A', 60, 'Which fixture should win?'), draft_pr: 961, handoff_stage: 7 },
    'MT-2': { ...parked('A', 50, 'Which copy?'), draft_pr: 962 },
  } });
  const mtPrs = { 961: 'MERGED', 962: 'OPEN' };
  const mtReads = { pr: (_r, n) => ({ v: { state: mtPrs[n], mergedAt: mtPrs[n] === 'MERGED' ? '2026-11-12T09:01:00Z' : null, isDraft: false }, err: '' }), ticket: () => 'indeterminate', git: () => null };
  const mtList = () => N.collect({ word: 'mt573' }).items.map((i) => i.t.key).sort().join();
  t('DS-573 both are listed before list reads GitHub', mtList(), 'MT-1,MT-2');
  t('DS-573 AC1 list requeues the merged one for its after-merge steps and says so',
    N.refresh({ word: 'mt573', reads: mtReads }).join(' | '), 'mt573 MT-1: PR #961 merged at 2026-11-12 09:01 UTC, and MT-1 is not done in Jira yet, so it is back with a worker for its after-merge steps only, and off your list.');
  const mt1 = queueOf('mt573').tickets['MT-1'];
  t('DS-573 AC1 it is requeued with its briefing told the PR merged, from Stage 0, and is not listed',
    `${mt1.state} ${mt1.park} ${mt1.merged_tail} ${mt1.cleared?.tail?.pr} ${mt1.handoff_stage ?? null} ${mtList()}`, 'triaged null 961 961 null MT-2');
  t('DS-573 AC3 the one whose PR is open stays parked, its question unchanged', `${queueOf('mt573').tickets['MT-2'].state} ${queueOf('mt573').tickets['MT-2'].park?.question}`, 'parked Which copy?');
  t('DS-573 a second list requeues nothing more', N.refresh({ word: 'mt573', reads: mtReads }).length, 0);

  // AC3: a worktree held for uncommitted changes is read again, and released once committed and pushed.
  const origin = join(T, 'xi546-origin.git'), wt = join(T, 'xi546-wt');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'fix/X-1', origin]);
  spawnSync('git', ['clone', '-q', origin, wt]);
  const g = (...a) => spawnSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('checkout', '-q', '-b', 'fix/X-1');
  writeFileSync(join(wt, 'a.txt'), 'one\n');
  g('add', 'a.txt'); g('commit', '-q', '-m', 'one'); g('push', '-q', 'origin', 'fix/X-1');
  writeFileSync(join(wt, 'a.txt'), 'two\n');
  const procWhy = `its worktree ${wt} is the working directory of pid 4242 (claude), which the pass did not start`;
  put('xi546', { port: 5548, beat: 1, supervised: true, tickets: {
    'X-1': { state: 'triaged', lane: 'A', worktree: wt, worktree_busy: { why: `its worktree ${wt} has uncommitted changes (a.txt)`, at: minsAgo(30) } },
    'X-2': { state: 'triaged', lane: 'A', worktree: wt, worktree_busy: { why: procWhy, at: minsAgo(30) } },
  } });
  const xi = () => N.collect({ word: 'xi546' }).items.map((i) => i.t.key).join();
  const live = { ...reads, git: N.READS.git };
  t('DS-546 AC3 a worktree still dirty stays held and listed', `${N.refresh({ word: 'xi546', reads: live }).length} ${xi()}`, '0 X-1,X-2');
  g('commit', '-q', '-am', 'two');
  t('DS-546 AC3 committed but not pushed: still held', `${N.refresh({ word: 'xi546', reads: live }).length} ${xi()}`, '0 X-1,X-2');
  g('push', '-q', 'origin', 'fix/X-1');
  const xs = N.refresh({ word: 'xi546', reads: live });
  t('DS-546 AC3 clean and matching origin: its hold is dropped, it says so, and it is not listed',
    `${xs.join()} ${queueOf('xi546').tickets['X-1'].worktree_busy ?? null} ${xi()}`,
    'xi546 X-1: its worktree is clean and its branch matches origin, so it is off your list; the next pass can start it. null X-2');
  t('DS-546 a worktree held by another process is left to the pass', queueOf('xi546').tickets['X-2'].worktree_busy?.why, procWhy);
}

// ---- A ticket held on its blocked-until label is not listed; one whose label's date cannot be read is, once.
{
  const until = (label) => ({ state: 'parked', lane: 'A', held_label: label, park: { question: `held by orchestrator: ${label}` } });
  put('ds555', { port: 4640, beat: 1, supervised: true, tickets: { 'U-1': until('blocked-until-2026-11-14'), 'U-2': until('blocked-until-soon'), 'U-3': { state: 'parked', lane: 'A', held_by: 'U-1', park: { question: 'held by orchestrator: blocked by U-1 — starts once their PRs merge' } } } });
  const items = N.collect({ word: 'ds555' }).items;
  t('DS-555 AC4 a ticket held until a date is not listed, nor one held behind it', items.filter((i) => ['U-1', 'U-3'].includes(i.t.key)).length, 0);
  const bad = items.filter((i) => i.t.key === 'U-2');
  t('DS-555 AC3 a label whose date cannot be read is one held item naming the label, offering start',
    `${bad.length} ${bad[0]?.kind} ${/blocked-until-soon/.test(bad[0]?.need ?? '')} ${bad[0]?.actions.map((a) => a[0]).join()}`, '1 held true start,not-now');
}

// ---- A park a script settles waits on it, not on the person; one only the person settles is still listed.
{
  const waits = (question, cw) => ({ ...parked('A', 30, question), park: { question, since: minsAgo(30), clears_when: cw } });
  const claimed = (t, claim) => ({ ...t, park: { ...t.park, claim } });
  put('ds562', { port: 4650, beat: 1, supervised: true, tickets: {
    'W-1': waits('Should W-1 be held until PR #991 merges, then requeued?', { kind: 'pr-merged', pr: 991 }),
    'W-2': waits('Which price?', { kind: 'none' }),
    'W-3': waits('Make the issue links', { kind: 'links-made', links: [{ key: 'W-3', type: 'Relates', other: 'W-9' }], pr: 12 }),
    // A claimed park keeps its clears-when, but no pass settles it: it stays the session's (issue-1384: not
    // listed while the claim stands), and once its uncommitted work is named, the person's.
    'W-4': claimed(waits('Should W-4 wait for PR #992?', { kind: 'pr-merged', pr: 992 }), { session: 'sess-562', at: minsAgo(30) }),
    'W-5': claimed(waits('its worktree has uncommitted changes (a.txt)', { kind: 'pr-merged', pr: 993 }), { session: 'sess-562', at: minsAgo(60), dirty_at: minsAgo(30) }),
    'W-7': waits('Wait for the Actions run', { kind: 'run-completed', run: 44719886024 }),
  } });
  const keys = N.collect({ word: 'ds562' }).items.map((i) => i.t.key).sort().join();
  t('DS-562 AC1, AC3, AC4 a park waiting on a PR merging is not listed; one on none, on links only the person makes, or with a dirty claim is', keys, 'W-2,W-3,W-5');
  const r562 = () => loadRepos().find((r) => r.name === 'ds562');
  t('DS-562 AC2 desk-q shows it waiting, not needing you', r562().rows.find((x) => x.t.key === 'W-1').k, 'waiting');
  t('DS-852 AC1 desk-q shows a park on an Actions run waiting, not needing you', r562().rows.find((x) => x.t.key === 'W-7').k, 'waiting');
  t('DS-562 AC2 its row says it waits on PR #991', repoScreen(r562(), { width: 200 }).includes('waiting on PR #991 merged'), true);
  t('DS-562 AC2 its page says it moves without you, on PR #991', ticketScreen(r562(), 'W-1', { width: 200 }).includes('Moves without you: Waiting on PR #991 merged: a pass requeues it then.'), true);
  t('DS-562 AC2 desk-q counts only the ones the person settles', N.needsCount(r562()).shown, 3);
  t('issue-1384 a claimed park with a clears-when is its live session\'s; a dirty one needs the person', ['W-4', 'W-5'].map((k) => r562().rows.find((x) => x.t.key === k).k).join(), 'waiting,needs');
  t('DS-562 a claimed park reads as worked in its session, not as moving on its clears-when', ticketScreen(r562(), 'W-4', { width: 200 }).includes('Being worked in session sess-562'), true);
  // With passes stopped nothing settles it: its page says so and gives the resume step.
  put('ds562off', { port: 4651, beat: 120, tickets: { 'W-6': waits('Hold W-6 for PR #994?', { kind: 'pr-merged', pr: 994 }) } });
  const off = ticketScreen(loadRepos().find((r) => r.name === 'ds562off'), 'W-6', { width: 200 });
  t('DS-562 passes stopped: its page says it will not move until they resume, waiting on PR #994', off.includes('Will not move until passes resume: waiting on PR #994 merged: a pass requeues it then.'), true);
}

// #925: a park waiting on an outside reviewer's review of the PR names no step of the person's, so it
// waits and needs-you does not count it.
{
  const rv = { ...parked('A', 30, 'Wait for agent-pullbot to review PR #3468 at the head'), park: { question: 'Wait for agent-pullbot to review PR #3468 at the head', since: minsAgo(30), clears_when: { kind: 'pr-reviewed', pr: 3468, login: 'agent-pullbot' } } };
  put('i925', { port: 4652, beat: 1, supervised: true, tickets: { 'R-1': rv, 'R-2': { ...parked('A', 30, 'Which price?'), park: { question: 'Which price?', since: minsAgo(30), clears_when: { kind: 'none' } } } } });
  const r925 = loadRepos().find((r) => r.name === 'i925');
  t('#925 a park cleared by a PR review is not listed by needs-you', N.collect({ word: 'i925' }).items.map((i) => i.t.key).join(), 'R-2');
  t('#925 desk-q shows it waiting, and counts only the one the person settles', `${r925.rows.find((x) => x.t.key === 'R-1').k} ${N.needsCount(r925).shown}`, 'waiting 1');
}

// A fix try's worker parked on a person's sign-off, waiting on that check passing on its red PR.
// Only the person turns that check green, so the park is theirs; one waiting on a merge alone still waits,
// though its question mentions an approval in passing, and its row names the park, not the fix try's repair.
{
  const checks = ['Verify script sign-off', 'unit', 'lint'];
  const fixPark = (question, cw) => ({ ...parked('A', 30, question), branch: 'fix/F-1', result: { pr: 1098 },
    fix: { try: 1, of: 2, pr: 1098, head: 'a'.repeat(40), checks, started: minsAgo(90) }, park: { question, since: minsAgo(30), clears_when: cw } });
  const signOff = "Waiting on Ben's v37 call-script sign-off: the Verify script sign-off check stays red until he approves the script";
  put('i1540', { port: 4697, beat: 1, supervised: true, tickets: {
    'F-1': fixPark(signOff, { kind: 'checks-pass', pr: 1098, checks: ['Verify script sign-off'] }),
    'F-2': fixPark('Should F-2 wait for PR #995 to merge first?', { kind: 'pr-merged', pr: 995 }),
    'F-3': fixPark('PR #995 is approved; waiting for it to merge', { kind: 'pr-merged', pr: 995 }),
  } });
  const r1540 = () => loadRepos().find((r) => r.name === 'i1540');
  const groupOf1540 = (key) => { let g = null; for (const l of strip(repoScreen(r1540(), { width: 200 })).split('\n')) { const h = l.match(/^ {2}(Needs you|Put off|Waiting|Ready|Running|Merging) · \d+$/); if (h) g = h[1]; else if (new RegExp(`^ +\\S+ {2}${key} `).test(l)) return g; } return null; };
  t('#1540 AC1 needs-you lists the fix try parked on a sign-off, and not the one waiting on a merge', N.collect({ word: 'i1540' }).items.map((i) => i.t.key).join(), 'F-1');
  const row = strip(repoScreen(r1540(), { width: 200 })).split('\n').find((l) => / F-1 /.test(l)) ?? '';
  t('#1540 AC2 desk-q shows it under Needs you with its question, not as a worker repair',
    `${r1540().rows.find((x) => x.t.key === 'F-1').k} ${groupOf1540('F-1')} ${row.includes("Waiting on Ben's v37")} ${/repairs it/.test(row)}`, 'needs Needs you true false');
  const waitRow = strip(repoScreen(r1540(), { width: 200 })).split('\n').find((l) => / F-2 /.test(l)) ?? '';
  t('#1540 a parked fix try waiting on a merge names that wait, not a worker repairing it', `${groupOf1540('F-2')} ${waitRow.includes('waiting on PR #995 merged')} ${/repairs it/.test(waitRow)}`, 'Waiting true false');
  const rec = N.record({ word: 'i1540', ticket: 'F-1', action: 'resume', text: 'signed off, carry on' });
  t('#1540 a parked fix try that only mentions an approval in passing still waits', `${N.collect({ word: 'i1540' }).items.some((i) => i.t.key === 'F-3')} ${groupOf1540('F-3')}`, 'false Waiting');
  t('#1540 AC3 a resume on it answers the park, not "no longer waiting on an answer"', `${rec.ok} ${/no longer waiting on an answer/.test(rec.line)} ${queueOf('i1540').tickets['F-1'].state}`, 'true false triaged');
}

// A ticket held behind `by`, and the keys needs-you lists for batch `name`, for the blocks below.
const behind = (k, by) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge (${k})` } });
const keysIn = (name) => N.collect({ word: name }).items.map((i) => i.t.key);

// The not-now register's text for batch `name`.
const registerOf = (name) => { const f = NN.notNowPath(loadRepos().find((r) => r.name === name).stateDir); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };

// ---- A put-off item with any held ticket behind it, directly or through another, is listed first,
// and is put off only with an owner named.
{
  put('ds600a', { port: 4650, beat: 1, supervised: true, tickets: { 'O-1': parked('A', 300, 'Older question?'), 'P-1': parked('A', 60, 'Which price?'),
    'H-1': behind('H-1', 'P-1'), 'H-2': behind('H-2', 'P-1'), 'H-3': behind('H-3', 'P-1') } });
  const unowned = N.record({ word: 'ds600a', ticket: 'P-1', action: 'not-now' });
  t('DS-1112 AC1 a not-now with no owner on an item holding 3 is refused, naming the 3',
    `${unowned.ok} ${unowned.line.includes('it holds 3 tickets, so putting it off names who owns it: not-now "<owner>". Nothing was recorded.')} ${registerOf('ds600a').includes('P-1')}`, 'false true false');
  const answeredOff = N.record({ word: 'ds600a', ticket: 'P-1', action: 'resume', text: 'not now' });
  t('DS-1112 AC1 a resume of "not now" on it is refused the same way, naming the 3',
    `${answeredOff.ok} ${answeredOff.line} ${registerOf('ds600a').includes('P-1')}`, 'false ds600a P-1: it holds 3 tickets, so putting it off names who owns it: not-now "<owner>". Nothing was recorded. false');
  const off1 = N.record({ word: 'ds600a', ticket: 'P-1', action: 'not-now', text: 'Ben Lavender' });
  t('DS-600 AC4 not-now on it says it stays listed while any wait behind it', `${off1.ok} ${off1.line.includes('It is still listed while any ticket waits behind it (3 do now).')}`, 'true true');
  t('DS-1112 AC1 the owner named is written as the put-off\'s owner', registerOf('ds600a').includes('"by":"Ben Lavender"'), true);
  const a = N.collect({ word: 'ds600a' });
  t('DS-600 AC1 a put-off park with 3 held behind it is listed first, saying so',
    `${a.items[0]?.t.key} ${a.items[0]?.need} ${a.putOff}`, 'P-1 Which price? (3 tickets wait behind it, so it is listed though you put it off) 0');
  t('DS-600 AC1 desk-q counts it as needing you', N.needsCount(loadRepos().find((r) => r.slug === 'acme__ds600a')).putOff, 0);
  const off2 = N.record({ word: 'ds600a', ticket: 'P-1', action: 'not-now', text: 'Ben Lavender' });
  t('DS-600 AC4 put off again, it is still listed on the next run, and the answer says so', `${off2.ok} ${/still listed/.test(off2.line)} ${keysIn('ds600a')[0]}`, 'true true P-1');
  const free = N.record({ word: 'ds600a', ticket: 'O-1', action: 'not-now' });
  t('DS-1112 AC2 a not-now with no owner on an item holding none is taken, as today',
    `${free.ok} ${N.collect({ word: 'ds600a' }).items.some((i) => i.t.key === 'O-1')}`, 'true false');

  // A PR's resume hands a worker an instruction and puts nothing off, so one starting "not now" is not refused.
  put('ds1112p', { port: 4659, beat: 1, supervised: true, tickets: { 'P-1': readyPr(97, { branch: 'fix/P-1-x' }), 'H-1': behind('H-1', 'P-1') } });
  onGitHub(97, { state: 'OPEN', isDraft: false, headRefOid: 'live97' });
  const prResumed = N.record({ word: 'ds1112p', ticket: 'P-1', action: 'resume', text: 'not now the title, fix the failing test first' });
  t('DS-1112 AC1 a PR\'s resume starting "not now" is an instruction, not a put-off, and is not refused for an owner',
    /names who owns it/.test(prResumed.line), false);

  // A worktree item's resume answers a park already taken back off the queue (triaged, prev_park), so
  // answer.mjs puts nothing off: one starting "not now" is not refused for an owner.
  put('ds1112w', { port: 4660, beat: 1, supervised: true, tickets: {
    'W-1': { state: 'triaged', lane: 'A', session_id: null, worktree_busy: { why: 'its branch fix/W-1 is 1 commit(s) ahead of origin/fix/W-1, not pushed', at: minsAgo(10) }, prev_park: { question: 'git push was refused', since: minsAgo(40), round: 1 } },
    'H-1': behind('H-1', 'W-1') } });
  const wtItem = N.collect({ word: 'ds1112w' }).items.find((i) => i.t.key === 'W-1');
  const wtResumed = N.record({ word: 'ds1112w', ticket: 'W-1', action: 'resume', text: 'not now, I pushed it myself' });
  t('DS-1112 AC1 a worktree item\'s resume starting "not now", with a ticket held behind it, is not refused for an owner',
    `${wtItem?.kind} ${/names who owns it/.test(wtResumed.line)}`, 'worktree false');

  // A session item's answer goes to answer.mjs as any park's does, which puts it off on "not now", so
  // with a ticket held behind it one with no owner is refused. Only its resume (a handback) is exempt.
  put('ds1112s', { port: 4661, beat: 1, supervised: true, tickets: { 'S-1': parked('A', 30, VPL), 'H-1': behind('H-1', 'S-1') } });
  N.record({ word: 'ds1112s', ticket: 'S-1', action: 'resume', text: 'Approved, go ahead and build it' });
  const sItem = N.collect({ word: 'ds1112s' }).items.find((i) => i.t.key === 'S-1');
  const sAnswered = N.record({ word: 'ds1112s', ticket: 'S-1', action: 'answer', text: 'not now' });
  t('DS-1112 AC1 a session item\'s answer of "not now", with a ticket held behind it, is refused naming the 1',
    `${sItem?.kind} ${sAnswered.ok} ${sAnswered.line.includes('it holds 1 ticket, so putting it off names who owns it')} ${registerOf('ds1112s').includes('S-1')}`, 'session false true false');

  put('ds600b', { port: 4651, beat: 1, supervised: true, tickets: { 'O-1': parked('A', 300, 'Older question?'), 'P-1': parked('A', 60, 'Which price?'), 'H-1': behind('H-1', 'P-1') } });
  const off3 = N.record({ word: 'ds600b', ticket: 'P-1', action: 'not-now', text: 'Ben Lavender' });
  const b = N.collect({ word: 'ds600b' });
  t('DS-1112 AC3 put off with 1 held behind it, it is listed first as holding back work',
    `${off3.line.includes('(1 does now)')} ${b.items[0]?.t.key} ${b.items[0]?.need} ${b.putOff}`, 'true P-1 Which price? (1 ticket waits behind it, so it is listed though you put it off) 0');

  put('ds600c', { port: 4652, beat: 1, supervised: true, tickets: { 'P-1': parked('A', 60, 'Which price?'), 'H-1': behind('H-1', 'P-1'), 'H-2': behind('H-2', 'H-1'), 'H-3': behind('H-3', 'H-1') } });
  N.record({ word: 'ds600c', ticket: 'P-1', action: 'not-now', text: 'Ben Lavender' });
  const c = N.collect({ word: 'ds600c' }).items.find((i) => i.t.key === 'P-1');
  t('DS-600 AC3 one held ticket holding 2 more counts 3 behind it, and it is listed', `${c?.behind} ${/3 tickets wait behind it/.test(c?.need ?? '')}`, '3 true');

  put('ds600d', { port: 4653, beat: 1, supervised: true, merge: 'yes', people: { 'Code reviewer': 'Chris Anthony (@mousedown)' },
    tickets: { 'V-1': gateStuck(121, protectedLine), 'H-1': behind('H-1', 'V-1'), 'H-2': behind('H-2', 'V-1'), 'H-3': behind('H-3', 'V-1') } });
  const unownedWait = N.record({ word: 'ds600d', ticket: 'V-1', action: 'waiting' });
  t('DS-1112 AC1 a waiting with no owner on a PR holding 3 is refused', `${unownedWait.ok} ${unownedWait.line.includes('it holds 3 tickets')}`, 'false true');
  const wait = N.record({ word: 'ds600d', ticket: 'V-1', action: 'waiting', text: 'Ben Lavender' });
  t('DS-600 AC4 waiting on a PR with 3 held behind it says it stays listed, and it is', `${wait.ok} ${wait.line.includes('It is still listed while any ticket waits behind it (3 do now).')} ${keysIn('ds600d')[0]}`, 'true true V-1');
}

// ---- A park whose own blockers are open is not listed, put off or not; the put-off override
// moves to the ticket first in its chain, and a count behind a ticket counts each ticket once.
{
  const nine = (by) => Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`H-${i + 1}`, behind(`H-${i + 1}`, by)]));
  const laneC = (by) => ({ ...parked('C', 90, 'lane C — spans layers'), held_by: by });
  const qPath = (name) => join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json');
  const edit = (name, f) => { const q = queueOf(name); f(q.tickets); writeFileSync(qPath(name), JSON.stringify(q)); };

  // AC6 first: with no open blockers, put off with nine behind it, it is listed with the count, as today.
  put('ds716a', { port: 4716, beat: 1, supervised: true, tickets: { 'S-1': { state: 'running', lane: 'A' }, 'C-1': laneC(null), ...nine('C-1') } });
  // A lane C park is its batch's plan-first item (issue-1384), which keeps this rule.
  const unowned = N.record({ word: 'ds716a', ticket: 'plan-first', action: 'not-now' });
  t('DS-1112 AC1 a repo-level item holding 9, put off with no owner, is refused naming the 9', `${unowned.ok} ${unowned.line.includes('it holds 9 tickets')}`, 'false true');
  const off = N.record({ word: 'ds716a', ticket: 'plan-first', action: 'not-now', text: 'Ben Lavender' });
  const c1 = N.collect({ word: 'ds716a' }).items.find((i) => i.planFirst?.includes('C-1'));
  t('DS-716 AC6 a lane C park with no open blockers, put off with 9 behind it, is listed with the count',
    `${off.ok} ${c1?.kind} ${c1?.behind} ${/9 tickets wait behind it, so it is listed though you put it off/.test(c1?.need ?? '')} ${off.line.includes('It is still listed while any ticket waits behind it (9 do now).')}`, 'true plan-first 9 true true');
  t('DS-1112 AC1 a repo-level item\'s owner is written', registerOf('ds716a').includes('"by":"Ben Lavender"'), true);
  // AC1 and AC2: held behind its unmerged sibling, it is not listed, and desk-q shows it waiting behind it.
  edit('ds716a', (ts) => { ts['C-1'].held_by = 'S-1'; });
  const a = N.collect({ word: 'ds716a' });
  t('DS-716 AC1/AC2 put off with 9 behind it and held behind an unmerged sibling, it is not listed',
    a.items.some((i) => i.t.key === 'C-1' || (i.planFirst ?? []).includes('C-1')), false);
  const ra = loadRepos().find((r) => r.name === 'ds716a');
  t('DS-716 AC1 desk-q shows it waiting, not needing you', ra.rows.find((x) => x.t.key === 'C-1')?.k, 'waiting');
  t('DS-716 AC1 its page says it moves without you, behind the sibling', ticketScreen(ra, 'C-1', { width: 200 }).includes('Moves without you: behind S-1 (running, stage'), true);
  t('DS-716 AC1 desk-q counts nothing for it', N.needsCount(ra).shown, 0);
  // Never put off, it is not listed either.
  put('ds716b', { port: 4726, beat: 1, supervised: true, tickets: { 'S-1': { state: 'triaged', lane: 'A' }, 'C-1': laneC('S-1') } });
  t('DS-716 AC1 a lane C park behind a sibling waiting to spawn is not listed', keysIn('ds716b').join(), '');

  // AC3: the ticket first in its chain parks on a question only the person answers: it is listed, and put off it is
  // still listed, with every ticket waiting behind it counted (the put-off park and its nine).
  put('ds716c', { port: 4718, beat: 1, supervised: true, tickets: { 'S-1': parked('A', 60, 'Which price?'), 'C-1': laneC('S-1'), ...nine('C-1') } });
  N.record({ word: 'ds716c', ticket: 'C-1', action: 'not-now', text: 'Ben Lavender' });
  t('DS-716 AC3 the chain head is listed in place of the put-off park', keysIn('ds716c').join(), 'S-1');
  N.record({ word: 'ds716c', ticket: 'S-1', action: 'not-now', text: 'Ben Lavender' });
  const s1 = N.collect({ word: 'ds716c' }).items;
  t('DS-716 AC3 put off too, the head is still listed with the count of tickets waiting behind it',
    `${s1.map((i) => i.t.key).join()} ${s1[0]?.behind} ${/10 tickets wait behind it/.test(s1[0]?.need ?? '')}`, 'S-1 10 true');

  // AC4: the head is a PR running its checks, which merges without the person: nothing is listed for the chain.
  put('ds716d', { port: 4719, beat: 1, supervised: true, merge: 'yes', tickets: {
    'S-1': { state: 'done', lane: 'A', result: { pr: 716 }, pr_status: { pr: 716, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: [{ name: 'build', status: 'in_progress', conclusion: null, startedAt: minsAgo(5) }] } },
    'C-1': laneC('S-1'), ...nine('C-1') } });
  N.record({ word: 'ds716d', ticket: 'C-1', action: 'not-now' });
  t('DS-716 AC4 a chain whose head is a PR running CI lists nothing', keysIn('ds716d').join(), '');

  // AC5: a fork to two heads that both need the person, both put off: both are listed, in build order
  // (S-2 is queued first, so not key order), the same every run.
  put('ds716e', { port: 4720, beat: 1, supervised: true, tickets: { 'S-2': parked('A', 60, 'Which copy?'), 'S-1': parked('A', 60, 'Which price?'), 'C-1': laneC('S-2|S-1'), ...nine('C-1') } });
  for (const k of ['C-1', 'S-1', 'S-2']) N.record({ word: 'ds716e', ticket: k, action: 'not-now' });
  const runs = [keysIn('ds716e').join(), keysIn('ds716e').join()];
  t('DS-716 AC5 both heads are listed in build order, and the put-off park is not', runs[0], 'S-2,S-1');
  t('DS-716 AC5 in the same order every run', runs[1], runs[0]);

  // A lane C park held only behind a step only the person takes, in no batch: the step is listed, with
  // the park waiting on it, and the park is not listed as well, put off or not.
  const input = { key: 'OPS-7', category: 'new', type: 'Task', summary: 'Record the webhook payload', labels: ['ben-input'] };
  put('ds716g', { port: 4722, beat: 1, supervised: true, inputLabels: 'ben-input', tickets: { 'C-1': { ...laneC('OPS-7'), held_outside: 'OPS-7' }, ...nine('C-1') },
    triage: { 'C-1': { blockers: [input] } } });
  N.record({ word: 'ds716g', ticket: 'C-1', action: 'not-now' });
  const g = N.collect({ word: 'ds716g' }).items;
  t('DS-716 a lane C park behind a person\'s step is listed once, as the step, which names it waiting',
    `${g.map((i) => i.t.key).join()} ${g[0]?.waiting.join()}`, 'step:OPS-7 C-1');
  t('DS-716 desk-q counts the step once and not the park behind it', N.needsCount(loadRepos().find((r) => r.name === 'ds716g')).shown, 1);

  // Two lane C parks held behind each other: a cycle nothing releases, so both are listed for their questions.
  put('ds716h', { port: 4723, beat: 1, supervised: true, tickets: { 'C-1': laneC('C-2'), 'C-2': laneC('C-1') } });
  t('DS-716 two lane C parks held behind each other are both listed, not both waiting', keysIn('ds716h').join(), 'C-1,C-2');

  // AC7: lane C parks held in a chain, and a held ticket behind two of them: each is counted once.
  put('ds716f', { port: 4721, beat: 1, supervised: true, tickets: { 'S-1': parked('A', 60, 'Which price?'), 'C-1': laneC('S-1'), 'C-2': laneC('S-1|C-1'),
    'H-1': behind('H-1', 'C-1|C-2'), 'H-2': behind('H-2', 'C-2') } });
  N.record({ word: 'ds716f', ticket: 'S-1', action: 'not-now', text: 'Ben Lavender' });
  const f = N.collect({ word: 'ds716f' }).items;
  t('DS-716 AC7 the count behind the head counts each ticket once, and neither lane C park is listed',
    `${f.map((i) => i.t.key).join()} ${f[0]?.behind} ${/4 tickets wait behind it/.test(f[0]?.need ?? '')}`, 'S-1 4 true');
}

// ---- DS-580: a park on a step only a person or another account takes recommends nothing, and its resume
// reads the PR on GitHub (stubbed here) and requeues only once it changed since the park.
{
  const PO = 'There is no review from agent-pullbot at all. No worker can run it: only a person with Mac mini or org access can do this.';
  const STEP = 'No worker can run it: only a person with Mac mini or org access can do this.';
  const HEAD = 'a'.repeat(40);
  // As a worker leaves it: a draft PR and a park, and no PR state recorded (pass.mjs records that only once done).
  const po = (m, pr) => ({ ...parked('B', m, PO), draft_pr: pr });
  const DECIDE = 'Only you can decide between A and B. Which should I use? I recommend A.';
  put('ds580', { port: 4580, beat: 1, supervised: true, tickets: {
    'PO-1': po(60, 951), 'PO-2': po(50, 952), 'PO-3': po(40, 953), 'PO-4': po(30, 954),
    'Q-1': parked('B', 20, 'Retry or fail? I recommend retry.'), 'Q-2': { ...parked('B', 15, DECIDE), draft_pr: 955 },
  } });
  const before = minsAgo(600);
  const later = new Date(NOW).toISOString();
  const red = (at) => [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE', completedAt: at }];
  const green = (at) => [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: at }];
  const old = { commits: [{ oid: HEAD, committedDate: before }], reviews: [{ state: 'COMMENTED', submittedAt: before }] };
  const gh = {
    951: { state: 'OPEN', isDraft: true, headRefOid: HEAD, ...old, statusCheckRollup: red(before) },
    952: { state: 'OPEN', isDraft: true, headRefOid: HEAD, ...old, reviews: [{ state: 'COMMENTED', author: { login: 'agent-pullbot' }, submittedAt: later }], statusCheckRollup: red(before) },
    954: { state: 'OPEN', isDraft: true, headRefOid: 'b'.repeat(40), commits: [{ oid: 'b'.repeat(40), committedDate: later }], reviews: [], statusCheckRollup: [] },
    955: { state: 'OPEN', isDraft: true, headRefOid: HEAD, ...old, statusCheckRollup: [] },
  };
  const reads = { pr: (_r, n, more) => (gh[n] ? { v: more.includes('commits') ? gh[n] : { state: gh[n].state }, err: '' } : { v: null, err: 'HTTP 502' }), ticket: () => null, git: () => null };
  const items = () => Object.fromEntries(N.collect({ word: 'ds580' }).items.map((i) => [i.t.key, i]));
  const p1 = items()['PO-1'];
  t('DS-580 AC3 a person-only park marks no action recommended', `${p1?.kind} ${p1?.actions.map((a) => a[0]).join()} ${p1?.actions.some((a) => a[1])}`, 'parked resume,drop,not-now false');
  t('DS-580 AC3 its need names the step only a person or another account takes', p1?.need, `a step only a person or another account takes: ${STEP} (${PO})`);
  t('DS-580 AC7 a park asking the worker a question still recommends resume', `${items()['Q-1']?.actions[0][0]} ${!!items()['Q-1']?.actions[0][1]}`, 'resume true');
  t('DS-580 AC7 a call only the person makes ("only you can decide") still recommends resume', `${items()['Q-2']?.actions[0][0]} ${!!items()['Q-2']?.actions[0][1]}`, 'resume true');
  const rq = N.record({ word: 'ds580', ticket: 'Q-2', action: 'resume', text: 'use A', reads });
  t('DS-580 AC7 its answer requeues it with its PR unchanged', `${rq.ok} ${queueOf('ds580').tickets['Q-2'].state}`, 'true triaged');

  const r1 = N.record({ word: 'ds580', ticket: 'PO-1', action: 'resume', text: 'agent-pullbot has run /pullbot', reads });
  t('DS-580 AC4 resume on a PR unchanged since the park requeues nothing, and names what GitHub shows',
    `${r1.ok} ${r1.line} ${queueOf('ds580').tickets['PO-1'].state}`,
    'false ds580 PO-1: GitHub shows PR #951 unchanged since the park (head aaaaaaa, no commit, review or passing check since it parked, and a failing check, "ci"), so nothing was recorded or requeued: a worker would park again. Resume once the step shows on the PR. parked');
  const r2 = N.record({ word: 'ds580', ticket: 'PO-2', action: 'resume', text: 'agent-pullbot has run /pullbot', reads });
  t('DS-580 AC5 resume on a PR with a review since the park requeues it as today', `${r2.ok} ${queueOf('ds580').tickets['PO-2'].state}`, 'true triaged');
  const r3 = N.record({ word: 'ds580', ticket: 'PO-3', action: 'resume', text: 'done', reads });
  t('DS-580 AC6 resume on a PR GitHub cannot read requeues nothing, saying so', `${r3.ok} ${r3.line} ${queueOf('ds580').tickets['PO-3'].state}`,
    'false ds580 PO-3: could not read PR #953 from GitHub (HTTP 502), so nothing was recorded or requeued, and it stays on your list. parked');
  const r4 = N.record({ word: 'ds580', ticket: 'PO-4', action: 'resume', text: 'pushed the fix', reads });
  t('DS-580 a draft PR with no recorded state and a commit since the park is requeued', `${r4.ok} ${queueOf('ds580').tickets['PO-4'].state}`, 'true triaged');
  const since = (rollup) => N.prSincePark(po(10, 9), { headRefOid: HEAD, ...old, statusCheckRollup: rollup }).changed;
  t('DS-580 a red check gone green since the park counts as a change', since(green(later)), true);
  t('DS-580 a check rerun since the park and still red does not', since(red(later)), false);
  t('DS-580 a park with no time to compare against resumes as before', N.prSincePark({ park: {} }, gh[951]).changed, true);
  const { personOnlyStep } = await import('../desk/bin/batch-state.mjs');
  t('DS-580 each branch alone reads as person-only', [personOnlyStep('No worker can run it.'), personOnlyStep('Only agent-pullbot can post its review.')].join('|'),
    'No worker can run it.|Only agent-pullbot can post its review.');
  t('DS-580 a call, a product role or a passing "only" is not person-only',
    [DECIDE, 'The diff touches only user-facing copy, so could I skip the E2E run?', 'Only admins can delete invoices today. Should managers also be able to?',
      'It touches only the bot config, which could break CI. Proceed?', 'The only user-facing option I could find is a toggle. Toggle or modal?', 'Only you can decide whether I can push this change. Should I proceed?'].map(personOnlyStep).join(), ',,,,,');
}

// DS-1864 AC3: a park on a triage that did not finish offers no resume or answer, and takes none; a drop
// followed by /desk-admit triages it afresh.
{
  const { unfinishedParkText } = await import('../desk/bin/batch-state.mjs');
  put('ds1864ny', { port: 3911, beat: 1, supervised: true, tickets: {
    'V-1': { state: 'parked', lane: 'A', open_questions: 0, park: { question: unfinishedParkText('V-1'), since: minsAgo(30) } },
  } });
  const i = N.collect({ word: 'ds1864ny' }).items.find((x) => x.t.key === 'V-1');
  t('DS-1864 AC3 needs-you offers drop, then /desk-admit, on a triage that did not finish, never resume',
    `${i?.kind} | ${i?.actions.map((a) => a[0]).join()} | ${i?.actions[0][1]?.includes('/desk-admit V-1')}`, 'session | drop,not-now | true');
  const r = N.record({ word: 'ds1864ny', ticket: 'V-1', action: 'resume', text: 'go ahead' });
  t('DS-1864 AC3 a resume recorded on it anyway is refused and leaves it parked', `${r.ok} ${queueOf('ds1864ny').tickets['V-1'].state}`, 'false parked');
}

// DS-1408: a queued ticket with a triage record, queued since before the last pass, is not admitted:
// its item says so and offers the drop that /desk-admit follows, never an answer that leaves it queued.
{
  put('ds1408ny', { port: 3910, beat: 1, supervised: true, tickets: {
    'U-1': { state: 'queued', lane: '?', added_at: minsAgo(8 * 24 * 60) },
    'U-2': { state: 'queued', lane: '?', added_at: minsAgo(0) },
  }, triage: { 'U-1': { summary: 'left queued', lane: 'A' }, 'U-2': { summary: 'just added', lane: 'A' } } });
  const items = Object.fromEntries(N.collect({ word: 'ds1408ny' }).items.map((i) => [i.t.key, i]));
  t('DS-1408 needs-you an unadmitted ticket says it is not admitted and offers drop, then /desk-admit, not answer',
    `${items['U-1']?.kind} | ${/^not admitted/.test(items['U-1']?.need ?? '')} | ${items['U-1']?.actions.map((a) => a[0]).join()} | ${items['U-1']?.actions[0][1]?.includes('/desk-admit U-1')} | ${items['U-2']}`,
    'unadmitted | true | drop,not-now | true | undefined');
  t('DS-1460 AC4 its reason names what only the person supplies: the admission', items['U-1']?.contract?.why_you, 'admitting a ticket is yours: no pass admits one, so only you drop it and admit it again with /desk-admit');
}

// A held ticket's triage item put off comes back when a blocker is added, removed or done, not when one
// moves between in-flight stages.
{
  put('iota', { port: 3900, beat: 1, supervised: true, tickets: {
    'I-1': { state: 'running', lane: 'A' },
    'I-2': { state: 'parked', lane: 'A', held_by: 'I-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by I-1 — starts once their PRs merge' } },
    'I-4': { state: 'parked', lane: 'A', held_by: 'I-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by I-1 — starts once their PRs merge' } },
    'I-5': { state: 'queued', lane: 'A' },
  }, triage: {
    'I-2': { summary: 'levers', unknowns: ['What is the cost of one blind audit run? Its Verification says to keep it out of batches until recorded.'] },
    'I-4': { summary: 'old entry', unknowns: ['Which colour?'] },
  } });
  const iq = join(env.DESK_HOME, 'repos', 'acme__iota', 'queue.json');
  const iotaState = join(env.HOME, '.desk-autopilot', 'acme__iota');
  const iota = () => Object.fromEntries(N.collect({ word: 'iota' }).items.map((i) => [i.t.key, i]));
  const setQ = (f) => { const q = JSON.parse(readFileSync(iq, 'utf8')); f(q.tickets); writeFileSync(iq, JSON.stringify(q)); };
  // An entry written before blockers were settled: each blocker recorded by its batch stage.
  NN.addPutOff(NN.putOffEntry({ question: 'I-4 triage', ticket: 'I-4', cause: 'triage', subject: '', at: new Date(NOW).toISOString(), actions: ['answer', 'not-now'],
    inputs: { ticket: 'I-4', need: 'Which colour?', blockers: 'I-1:parked' } }), iotaState);
  const i0 = iota();
  t('needs-you a held ticket\'s triage item names its question, not a count', `${i0['I-2']?.kind} | ${i0['I-2']?.need}`,
    'triage | What is the cost of one blind audit run? Its Verification says to keep it out of batches until recorded.');
  t('needs-you an entry put off the old way (blocker stage) stays put off while its blockers are the same', i0['I-4'], undefined);
  const listed = cli('list', 'iota').out.split('\n').find((l) => l.startsWith('iota I-2 triage'));
  t('needs-you the list line carries the question itself', listed?.includes('| What is the cost of one blind audit run?'), true);
  N.record({ word: 'iota', ticket: 'I-2', action: 'not-now' });
  t('needs-you not-now hides the triage item', iota()['I-2'], undefined);
  for (const st of ['parked', 'triaged', 'running', 'failed', 'queued']) setQ((ts) => { ts['I-1'].state = st; });
  t('needs-you a blocker moving between in-flight stages leaves it put off', `${iota()['I-2']} ${iota()['I-4']}`, 'undefined undefined');
  setQ((ts) => { ts['I-2'].held_by = 'I-1|I-5'; });
  t('needs-you a blocker added brings it back, saying what changed',
    /\(Changed since it was put off on \d{4}-\d\d-\d\d: blockers I-1:open → I-1:open,I-5:open\.\)$/.test(iota()['I-2']?.need ?? ''), true);
  N.record({ word: 'iota', ticket: 'I-2', action: 'not-now' });
  setQ((ts) => { ts['I-5'].state = 'running'; });
  t('needs-you put off again, the new blocker starting leaves it put off', iota()['I-2'], undefined);
  setQ((ts) => { ts['I-2'].held_by = 'I-1'; });
  t('needs-you a blocker removed brings it back', /blockers I-1:open,I-5:open → I-1:open\.\)$/.test(iota()['I-2']?.need ?? ''), true);
  N.record({ word: 'iota', ticket: 'I-2', action: 'not-now' });
  setQ((ts) => { ts['I-1'].state = 'done'; });
  t('needs-you a blocker done brings it back', /blockers I-1:open → I-1:done\.\)$/.test(iota()['I-2']?.need ?? ''), true);
  t('needs-you the old-style entry comes back too once its blocker is done, in the settled form', /blockers I-1:open → I-1:done\.\)$/.test(iota()['I-4']?.need ?? ''), true);
  setQ((ts) => { ts['I-1'].state = 'running'; });
  NN.addPutOff(NN.putOffEntry({ question: 'I-4 triage', ticket: 'I-4', cause: 'triage', subject: '', at: new Date(NOW).toISOString(), actions: ['answer', 'not-now'],
    inputs: { ticket: 'I-4', need: 'Which colour?', blockers: 'I-1:running,I-9:parked' } }), iotaState);
  t('needs-you an old-style entry whose blocker set differs is asked again', iota()['I-4'] != null, true);
}

// DS-601: an answer for a ticket a pass moved on since it was listed is kept for its next worker.
{
  // A running worker with a session, and a queued ticket requeued with a one-off grant: answer.mjs
  // would write the mailbox and take the grant back.
  const grant = { branch: 'fix/m-2', lease: 'abc123', at: minsAgo(10) };
  put('moved', { port: 3601, beat: 1, supervised: true, tickets: {
    'M-1': { state: 'running', lane: 'A', stage: '3/9', session_id: 'sess-m1' },
    'M-2': { state: 'queued', lane: 'A', grant },
    'M-3': { state: 'done', lane: 'A', merged_at: minsAgo(5), result: { pr: 70 }, pr_status: { pr: 70, state: 'MERGED' } },
  } });
  const dir = join(env.HOME, '.desk-autopilot', 'acme__moved');
  const brief = (k) => { const f = join(dir, 'briefings', `${k}.md`); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  const queueText = () => JSON.stringify(queueOf('moved'));
  const q0 = queueText(), before = answers().length;
  const m1 = N.record({ word: 'moved', ticket: 'M-1', action: 'answer', text: 'keep the gap as it is' });
  t('DS-601 AC1 an answer for a ticket no longer listed is saved in its briefing, and the reply says so',
    `${m1.ok} ${m1.line} ${brief('M-1').includes('## Answer from the user') && brief('M-1').includes('keep the gap as it is')}`,
    'true moved M-1: no longer waiting on an answer; yours is saved in its briefing for its next worker. true');
  t('DS-601 AC1 a running worker gets no mailbox answer for a park it has not made', existsSync(join(dir, 'answers', 'M-1.txt')), false);
  const m2 = N.record({ word: 'moved', ticket: 'M-2', action: 'resume', text: 'use the short copy' });
  t('DS-601 AC2 a resume with text is saved the same way, and its queue entry is unchanged, grant included',
    `${m2.ok} ${brief('M-2').includes('## Answer from the user') && brief('M-2').includes('use the short copy')} ${queueText() === q0} ${answers().length - before}`, 'true true true 0');
  const b1 = brief('M-1');
  const m3 = N.record({ word: 'moved', ticket: 'M-1', action: 'requeue', text: 'try again' });
  t('DS-601 AC3 requeue is refused as today and writes nothing',
    `${m3.ok} ${m3.line} ${brief('M-1') === b1} ${queueText() === q0}`, 'false moved M-1: desk-q does not count it as needing you, so nothing was recorded. true true');
  const m4 = N.record({ word: 'moved', ticket: 'M-9', action: 'answer', text: 'x' });
  t('DS-601 AC4 a ticket in no queue of the repo is refused as today and writes nothing', `${m4.ok} ${brief('M-9')} ${queueText() === q0}`, 'false  true');
  const m5 = N.record({ word: 'moved', ticket: 'M-3', action: 'answer', text: 'x' });
  t('DS-601 a ticket whose PR merged can spawn no worker, so it is refused and writes nothing', `${m5.ok} ${brief('M-3')} ${queueText() === q0}`, 'false  true');
  t('DS-601 an answer with no text is refused', `${N.record({ word: 'moved', ticket: 'M-1', action: 'answer', text: ' ' }).ok} ${brief('M-1') === b1}`, 'false true');
}

// issue-1724: an answer or resume on a park a pass settles by its clears-when check is recorded and
// requeued, never left parked behind a check only the answered worker can turn green.
{
  const cw = { kind: 'checks-pass', pr: 1144, checks: ['Backend tests'] };
  const onCheck = (m) => ({ state: 'parked', lane: 'A', park: { question: 'Do you sign off call script v37?', since: minsAgo(m), clears_when: cw } });
  put('cw', { port: 3724, beat: 1, supervised: true, tickets: { 'W-1': onCheck(60), 'W-2': onCheck(60), 'W-3': onCheck(60) } });
  const st = (k) => queueOf('cw').tickets[k];
  const before = answers().length;
  const r1 = N.record({ word: 'cw', ticket: 'W-1', action: 'resume', text: 'signed off: approved_by Avi' });
  t('issue-1724 AC1 a resume on a clears-when park goes through answer.mjs and requeues it',
    `${r1.ok} ${st('W-1').state} ${st('W-1').park} ${answers().length - before} ${answers().at(-1)?.args?.[0]}`, 'true triaged null 1 W-1');
  t('issue-1724 AC3 its line says it was requeued, not "no longer waiting on an answer"',
    `${/answer recorded and requeued/.test(r1.line)} ${/no longer waiting on an answer/.test(r1.line)}`, 'true false');
  const r2 = N.record({ word: 'cw', ticket: 'W-2', action: 'answer', text: 'yes, sign it off' });
  t('issue-1724 AC1 an answer is recorded and requeued the same way', `${r2.ok} ${st('W-2').state}`, 'true triaged');
  const r3 = N.record({ word: 'cw', ticket: 'W-3', action: 'answer', text: 'not now' });
  t('issue-1724 a not-now is no answer: it stays parked on its check', `${r3.ok && /requeued/.test(r3.line)} ${st('W-3').state}`, 'false parked');
  t('issue-1724 AC3 its line says it stays parked on its check, not "no longer waiting on an answer"',
    `${/stays parked on .*Backend tests/.test(r3.line)} ${/no longer waiting on an answer/.test(r3.line)}`, 'true false');
}

// ---- DS-1458: a park routed to another person waits on them, listed for information in no count; a
// park desk did not route names who could take its step.
{
  const routed = { to: 'Joni Park', role: 'designer', account: 'acc-joni', at: minsAgo(90), ask: 'Which layout for the pricing card?' };
  put('route1458', { port: 4158, beat: 1, supervised: true, tickets: {
    'RT-1': { state: 'parked', lane: 'A', park: { question: 'Which layout for the pricing card?', since: minsAgo(120), routed } },
    'RT-2': { state: 'parked', lane: 'A', park: { question: 'Which wording for the empty state?', since: minsAgo(120), could_do: { to: 'Ben Lavender', role: 'product-owner' } } },
  } });
  const standing = () => loadRepos(Date.now(), 'route1458').find((r) => r.slug === 'acme__route1458' && r.batch == null);
  const nc = N.needsCount(standing());
  t('DS-1458 AC2 a routed park is not counted as the person\'s: it is listed for information', `${nc.rows.map((x) => x.t.key)} ${nc.fyi.map((s) => s.t.key)}`, 'RT-2 routed:RT-1');
  const c = N.collect({ word: 'route1458' });
  t('DS-1458 AC2 its line names who it waits on and since when', /^RT-1 waits on Joni Park \(Designer\) since \d{4}-\d\d-\d\d \d\d:\d\d UTC: desk routed it to them in Jira with the ask "Which layout for the pricing card\?"/.test(c.waiting.find((i) => i.kind === 'routed')?.need ?? ''), true);
  const j = N.listItems({ word: 'route1458', reads: null });
  t('DS-2020 AC2 list --json has it in waiting, with who and since when, and not in items', `${j.items.map((i) => i.key)} | ${JSON.stringify(j.waiting.map(({ key, pr, waiting_on, since }) => ({ key, pr, waiting_on, since })))}`,
    `RT-2 | ${JSON.stringify([{ key: 'routed:RT-1', pr: null, waiting_on: ['Joni Park'], since: routed.at }])}`);
  t('DS-2020 AC2 and list says whom it waits on', / Waiting on Joni Park: RT-1, a step routed to them in Jira since \d{4}-\d\d-\d\d \d\d:\d\d UTC; yours again once they answer on the ticket\./.test(N.listText(c)), true);
  t('DS-1458 AC4 a park desk did not route names who could take its step', c.items.find((i) => i.t.key === 'RT-2')?.note?.includes('Ben Lavender (Product owner) could take this step; desk did not route it'), true);
  t('DS-1458 AC2 done on the routed item records nothing and is accepted', N.record({ word: 'route1458', ticket: 'routed:RT-1', action: 'done' }).ok, true);
}

// ---- DS-1861: a step the person cannot take is its owner's: listed for information, naming them, in no
// count. Each world holds the same step once as the person's own, which stays counted.
{
  const world = (name) => loadRepos(Date.now(), name).find((r) => r.slug === `acme__${name}` && r.batch == null);
  // What the list and desk-q's count each make of a world: the keys that need the person, then the rest.
  const split = (name) => {
    const c = N.collect({ word: name }), nc = N.needsCount(world(name));
    const keys = (xs) => xs.map((i) => i.t.key).sort().join();
    return { mine: keys(c.items.filter((i) => !i.fyi)), fyi: keys(c.items.filter((i) => i.fyi)), waits: keys(c.waiting), shown: nc.shown,
      counted: keys([...nc.rows, ...nc.items]), theirs: keys([...nc.fyiRows.keys(), ...nc.fyi]), of: (k) => c.items.find((i) => i.t.key === k) };
  };
  const by = (author, x) => ({ ...x, pr_status: { ...x.pr_status, author } });
  // AC1: PRs the person's account (acme-dev) opened, held on a protected path's approval, by the gate's red
  // check or by the driver's note alone; one another account opened; one red on a lint of its own too.
  const noted = (pr) => ({ ...greenPr(pr), merge_blocked: 'approval: GitHub needs an approving review: a person approves it before desk merges it' });
  const tickets = {
    'O-1': by('acme-dev', gateStuck(201, protectedLine)), 'O-2': by('Acme-Dev', noted(202)), 'O-3': by('someone-else', gateStuck(203, protectedLine)),
    'O-4': by('acme-dev', stuckPr(204, [lintRed, gateRed(protectedLine), ...passed], why375([{ name: LINT, step: 'Run eslint' }, { name: GATE, step: GATE_STEP }]))),
  };
  const own = (more = {}) => put('own1861', { port: 4861, beat: 1, supervised: true, merge: 'yes', handle: 'acme-dev', people: { 'Code reviewer': 'Avery Dev (@acme-dev), Chris Anthony (@mousedown), Joni Park (@joni-p)' }, tickets, ...more });
  own();
  const o = split('own1861');
  t('DS-1861 AC1 an approval on a PR the person opened is not on their list, by its gate check or by the driver\'s note', `${o.mine} | ${o.fyi}`, 'O-3,O-4 | O-1,O-2');
  t('DS-1861 AC1 and desk-q counts what the list does', `${o.shown} ${o.counted} | ${o.theirs}`, '2 O-3,O-4 | O-1,O-2');
  t('DS-1861 AC1 it goes to the code reviewers who did not open it', `${o.of('O-1')?.owner} | ${o.of('O-1')?.actions.map(([a]) => a).join()}`, 'Chris Anthony and Joni Park | waiting,hand mousedown,hand joni-p,done,resume,not-now');
  t('DS-1861 AC1 its line names them, says why it is not the person\'s and who has asked', o.of('O-1')?.need,
    `PR #201 needs Chris Anthony's or Joni Park's approval: it changes a database migration and the database schema. ${TAIL} It is not yours to approve: your account opened the PR. Desk has not asked them, as config §3 pr-request-review is "no": hand asks them.`);
  t('DS-1861 AC1 nothing on it is recommended to the person', o.of('O-1')?.actions.some(([, why]) => why != null), false);
  t('DS-1861 AC1 beside a check the person fixes, the PR stays theirs and names the reviewers for the approval', o.of('O-4')?.need.endsWith("It also needs Chris Anthony's or Joni Park's approval: it changes a database migration and the database schema."), true);
  own({ rows: { 'pr-request-review': 'yes' }, tickets: { 'O-1': { ...tickets['O-1'], approval_asked: { pr: 201, head: 'h201', to: ['mousedown', 'joni-p'], at: minsAgo(3) } }, 'O-2': tickets['O-2'] } });
  t('DS-1861 AC1 before desk has requested their review it says the next pass will; DS-2020 AC1 once it has, the PR is in waiting', `${split('own1861').of('O-2')?.need.endsWith('The next pass requests their review on GitHub.')} ${split('own1861').waits} ${split('own1861').of('O-1')}`, 'true O-1 undefined');
  own({ people: { 'Code reviewer': 'you' } });
  t('DS-1861 AC1 with no other reviewer named it is still not the person\'s, and says to name one', `${split('own1861').mine} ${split('own1861').of('O-1')?.need.includes('Config §4 Code reviewer names no one but you, so no one is asked')}`, 'O-3,O-4 true');
  // desk-q draws it under For your information, never Put off, and its count is the rows it shows.
  const screen = strip(repoScreen(world('own1861')));
  const under = (key) => { let g = null; for (const l of screen.split('\n')) { const h = l.match(/^ {2}(Needs you|Put off|Waiting|Merging|For your information) · \d+$/); if (h) g = h[1]; else if (new RegExp(`^ +\\S+ {2}${key} `).test(l)) return g; } return null; };
  t('DS-1861 AC1 desk-q draws it under For your information', `${under('O-1')} ${under('O-3')}`, 'For your information Needs you');

  // Once the reviewer desk asked has submitted a review that is no approval of the head, the PR is asked about
  // again after a dismissal or an outdated approval, and is the person's after changes requested or a comment.
  const answered = (state, at, head = 'h261', behind = false) => put('answered1861', { port: 4872, beat: 1, supervised: true, merge: 'yes', handle: 'acme-dev', rows: { 'pr-request-review': 'yes' }, people: { 'Code reviewer': 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)' }, tickets: Object.fromEntries(
    [['V-1', 'approval: GitHub needs an approving review: a person approves it before desk merges it'], ['V-2', 'merge hold: a code owner must approve it — `db/**`']].map(([k, note]) => {
      const x = greenPr(261);
      return [k, { ...x, merge_blocked: note, approval_asked: { pr: 261, head: 'h261', to: ['mousedown'], at: minsAgo(60) }, pr_status: { ...x.pr_status, author: 'acme-dev', head, answers: state ? [{ by: 'mousedown', state, at: minsAgo(at) }] : [] } }];
    }).concat((behind ? [['V-3', 'V-1'], ['V-4', 'V-2']] : []).map(([k, b]) => [k, { state: 'parked', lane: 'A', held_by: b, park: { question: `held by orchestrator: blocked by ${b}`, since: minsAgo(30) } }]))) });
  let now1861 = null;
  const both = () => { const s = now1861 = split('answered1861'); return `${s.mine} | ${s.fyi} | ${s.shown}`; };
  // Of the split `both` last read.
  const saysAll = (words) => ['V-1', 'V-2'].every((key) => now1861.of(key)?.need.includes(words));
  answered(null);
  t('DS-1861 AC1 a PR whose review request stands is its reviewer\'s, in waiting', `${both()} | ${now1861.waits} | ${now1861.theirs}`, ' |  | 0 | V-1,V-2 | V-1,V-2');
  answered('CHANGES_REQUESTED', 30);
  t('DS-1861 AC1 after changes requested it is the person\'s, counted, and says what was answered', `${both()} ${saysAll('Your account opened it, so its approval is not yours to give: @mousedown requested changes, so settle them, then ask @mousedown to review it again.')}`, 'V-1,V-2 |  | 2 true');
  // desk-q and the desk app say it wherever they say what the PR needs, never to approve or merge it: its page, its
  // rows, listed or put off, the PR's verdict, and the page of a ticket held behind it.
  const { prVerdictJson } = await import('../desk/bin/desk-q-json.mjs');
  answered('CHANGES_REQUESTED', 30, 'h261', true);
  const wa = world('answered1861'), SAID = /@mousedown requested\s+changes/, WRONG = /approve it|then merge it|your merge/;
  const pages = { page: ticketScreen(wa, 'V-1', { width: 400 }), verdict: prVerdictJson(wa, 'V-1', wa.q.tickets['V-1'].pr_status).text, behind: ticketScreen(wa, 'V-3', { width: 400 }), 'behind a hold': ticketScreen(wa, 'V-4', { width: 400 }) };
  t('DS-1861 AC1 and so do its desk-q page, its verdict and the page of a ticket behind it', JSON.stringify(Object.entries(pages).filter(([, s]) => !SAID.test(strip(s)) || WRONG.test(strip(s)))), '[]');
  const rowsOf = () => { const s = strip(repoScreen(world('answered1861'))); return `${s.split('#261 · @mousedown requested changes').length - 1} ${WRONG.test(s)}`; };
  answered('CHANGES_REQUESTED', 30);
  t('DS-1861 AC1 and its rows', rowsOf(), '2 false');
  for (const key of ['V-1', 'V-2']) N.record({ word: 'answered1861', ticket: key, action: 'not-now' });
  t('DS-1861 AC1 put off, it is off the list, and its rows say the same', `${both()} | ${rowsOf()}`, ' |  | 0 | 2 false');
  answered('COMMENTED', 20);
  t('DS-1861 AC1 a later answer brings it back, saying what it was', `${both()} ${saysAll('@mousedown answered with a comment and no approval, so settle what it says')}`, 'V-1,V-2 |  | 2 true');
  answered('DISMISSED', 20, 'h262');
  t('DS-1861 AC1 dismissed by a push, it is the reviewer\'s, asked again by the next pass', `${both()} ${saysAll('The review from @mousedown was dismissed, so the next pass requests their review again on GitHub.')}`, ' | V-1,V-2 | 0 true');
  answered('OUTDATED', 20, 'h262');
  t('DS-1861 AC1 and so is one whose approval a push outdated', `${both()} ${saysAll('A push outdated the approval from @mousedown, so the next pass requests their review again on GitHub.')}`, ' | V-1,V-2 | 0 true');

  // A review the person's hand requested is a request too, with no grant for the pass to ask: what the reviewer
  // answers brings the PR back to the person as it does for one the pass requested.
  {
    const handWorld = (approval_asked, answers = [], head = 'h281') => {
      const x = greenPr(281);
      put('hand1861', { port: 4874, beat: 1, supervised: true, merge: 'yes', handle: 'acme-dev', rows: { 'pr-request-review': 'ask' }, people: { 'Code reviewer': 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)' },
        tickets: { 'H-1': { ...x, merge_blocked: 'approval: GitHub needs an approving review: a person approves it before desk merges it', approval_asked, pr_status: { ...x.pr_status, author: 'acme-dev', head, answers } } } });
    };
    const seen = () => { const s = split('hand1861'); return [s.mine, s.fyi, s.of('H-1')?.need ?? '']; };
    onGitHub(281, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h281', reviewRequests: [{ login: 'mousedown' }] });
    // As the pass had it refused before, which the hand's request replaces.
    handWorld({ pr: 281, head: 'h281', to: ['mousedown'], at: minsAgo(60), why: 'not a collaborator' });
    const before = seen(), ran = N.record({ word: 'hand1861', ticket: 'H-1', action: 'hand', reads: fbReads() });
    const kept = world('hand1861').q.tickets['H-1'].approval_asked;
    t('DS-1861 AC1 hand asks the reviewer and keeps the request as the pass does, and the item is off the list', `${before[1]} | ${ran.ok} ${kept?.pr} ${kept?.head} ${kept?.to} ${kept?.why} | ${seen().join()}`, 'H-1 | true 281 h281 mousedown undefined | ,,');
    const late = (state) => [{ by: 'mousedown', state, at: new Date(Date.parse(kept.at) + 60_000).toISOString() }];
    const after = (...a) => { handWorld(kept, ...a); const [mine, fyi, need] = seen(); return [mine, fyi, need.split('is not yours to give: ')[1]?.split('.')[0]]; };
    t('DS-1861 AC1 the reviewer\'s comment, or changes requested, brings it back as the person\'s', JSON.stringify([after(late('COMMENTED')), after(late('CHANGES_REQUESTED'))]), JSON.stringify([
      ['H-1', '', '@mousedown answered with a comment and no approval, so settle what it says, then ask @mousedown to review it again'],
      ['H-1', '', '@mousedown requested changes, so settle them, then ask @mousedown to review it again']]));
    t('DS-1861 AC1 and so does a push that outdates their approval, as the pass may not ask again', JSON.stringify(after(late('OUTDATED'), 'h282')), JSON.stringify(['H-1', '', 'a push outdated the approval from @mousedown, so ask @mousedown to review it again']));
  }

  // The reviewer's login in each form the Code reviewer row is written in (`cell`, as the config file has
  // it), on a PR of the person's own whose head a bot approved.
  {
    const forms = ['Sam Reviewer (GitHub `sam-reviewer`)', '`Sam Reviewer` (GitHub `sam-reviewer`)', '`Sam Reviewer (GitHub `sam-reviewer`)`', '`Sam Reviewer (GitHub sam-reviewer)`', 'Sam Reviewer (`sam-reviewer`)',
      'Sam Reviewer \\(sam-reviewer)', '`Sam Reviewer (sam-reviewer)`', '`Sam Reviewer (@sam-reviewer)`', 'Sam Reviewer (GitHub `sam-reviewer`) (set 2026-12-27 by Avery and you)', 'Avery Dev (GitHub `acme-dev`), Sam Reviewer (GitHub `sam-reviewer`)'];
    const asks = (cell, may, more = {}) => {
      put('form2010', { port: 4876, beat: 1, supervised: true, merge: 'yes', handle: 'acme-dev', rows: { 'pr-request-review': may }, people: { 'Code reviewer': { cell } }, tickets: { 'F-1': { ...by('acme-dev', gateStuck(291, protectedLine)), ...more } } });
      const q = world('form2010').q.tickets['F-1'], file = join(env.DESK_HOME, 'repos', 'acme__form2010', 'queue.json'), whole = JSON.parse(readFileSync(file, 'utf8'));
      whole.tickets['F-1'].pr_status = { ...q.pr_status, approvals: ['review-bot'] };
      writeFileSync(file, JSON.stringify(whole));
      const s = split('form2010'), i = s.of('F-1');
      return { mine: s.mine, fyi: s.fyi, waits: s.waits, shown: s.shown, owner: i?.owner ?? null, need: i?.need ?? '', hands: i?.actions.map(([a]) => a).filter((a) => a.startsWith('hand')).join(), advised: i?.actions.some(([, why]) => why != null) };
    };
    for (const cell of forms) {
      const { owner, hands, need } = asks(cell, 'yes');
      t(`DS-2010 AC1 the login is read from: ${cell}`, `${owner} | ${hands} | ${need.endsWith('The next pass requests their review on GitHub.')}`, 'Sam Reviewer | hand sam-reviewer | true');
    }
    const may = asks(forms[0], 'ask');
    t('DS-2010 AC2 at ask, the item says which row stopped the request, a bot\'s approval or not', `${may.fyi} | ${may.need.endsWith('Desk has not asked them, as config §3 pr-request-review is "ask": hand asks them.')}`, 'F-1 | true');
    const found = asks(forms[0], 'ask', { approval_asked: { pr: 291, head: 'h291', to: ['sam-reviewer'], at: minsAgo(3), found: true } });
    t('DS-2010 AC3 AC5 a review already requested on GitHub is the reviewer\'s step, in waiting and in no count', `${found.mine} | ${found.fyi} | ${found.waits} | ${found.shown}`, ' |  | F-1 | 0');
    for (const cell of ['`Sam Reviewer`', '`Sam Reviewer` (confirmed)', '`Sam Reviewer` (GitHub)']) {
      const none = asks(cell, 'yes');
      t(`DS-2010 AC4 with no login in ${cell}, it is the person's to add one, and says how`, `${none.mine} | ${none.shown} | ${none.hands} | ${none.advised} | ${none.need.split('is not yours to give: ')[1]}`,
        'F-1 | 1 |  | false | config §4 Code reviewer gives no GitHub login for Sam Reviewer, so add it there with /desk-setup, written "Sam Reviewer (login)", for desk to ask them.');
    }
    const toAdd = (cell) => { const n = asks(cell, 'yes'); return `${n.mine} | ${n.need.split('is not yours to give: ')[1]}`; };
    t('DS-2010 AC4 a row naming no one desk can read, a bare login or a team, is quoted', ['`sam-reviewer`', '`the platform team`'].map(toAdd).join('\n'),
      ['sam-reviewer', 'the platform team'].map((v) => `F-1 | config §4 Code reviewer gives no GitHub login for "${v}", so add it there with /desk-setup, written "Name (login)", for desk to ask them.`).join('\n'));
    t('DS-2010 AC4 and one naming no one, or only the person, says to name a reviewer', ['`none`', '`you`'].map(toAdd).join('\n'), Array(2).fill('F-1 | name another reviewer in config §4 Code reviewer with /desk-setup and ask them.').join('\n'));
    asks('`Sam Reviewer`', 'yes');
    const drawn = world('form2010');
    t('DS-2010 AC4 and desk-q\'s row says it too', [...drawn.rows, ...drawn.prs].map((x) => rowText(drawn, x)).join('\n').includes('config §4 Code reviewer gives no GitHub login for Sam Reviewer'), true);
  }

  // AC2: the step ticket the person's work waits on, and a parked ticket, each assigned to someone else, to
  // the person, to no one, or never read.
  const waits = (pr, key) => ({ ...waitsOn(pr), merge_after: key });
  const step = (key, more) => ({ blockers: [{ key, category: 'new', type: 'Task', summary: 'Add the agent to the help desk', ...more }] });
  put('assigned1861', { port: 4862, beat: 1, supervised: true, owner: 'Avery Dev', stepLabels: 'ops-step', tickets: {
    'S-8': waits(218, 'OPS-8'), 'S-1': waits(211, 'OPS-1'), 'S-2': waits(212, 'OPS-2'), 'S-3': waits(213, 'OPS-3'), 'S-4': waits(214, 'OPS-4'), 'S-5': { ...waits(215, 'OPS-5'), outside_blockers: [{ key: 'OPS-5', category: 'new', assignee: 'Avery Dev' }] },
    'S-6': parked('A', 30, 'Which plan name goes on the invoice?'), 'S-7': parked('A', 30, 'Which plan name goes on the receipt?'),
  }, triage: { 'S-8': step('OPS-8', { assignee: 'Chris Anthony' }), 'S-1': step('OPS-1', { assignee: 'Chris Anthony', labels: ['ops-step'] }), 'S-2': step('OPS-2', { assignee: 'Avery Dev' }), 'S-3': step('OPS-3', { assignee: null }), 'S-4': step('OPS-4'),
    'S-5': step('OPS-5', { assignee: 'Chris Anthony' }), 'S-6': { assignee: 'Chris Anthony' }, 'S-7': { assignee: 'avery dev' } } });
  const a = split('assigned1861');
  t('DS-1861 AC2 a step on a ticket assigned to someone else is not the person\'s; theirs, no one\'s and one unread are', `${a.mine} | ${a.fyi}`, 'S-7,step:OPS-2,step:OPS-3,step:OPS-4,step:OPS-5 | S-6,step:OPS-1,step:OPS-8');
  t('DS-1861 AC2 and it is not counted as theirs', `${a.shown} ${a.theirs}`, '5 S-6,step:OPS-1,step:OPS-8');
  const pinned = 'each pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge --repo acme/assigned1861 && gh pr merge <n> --repo acme/assigned1861 --match-head-commit <sha>)';
  t('DS-1861 AC2 the step names its assignee as its owner', `${a.of('step:OPS-1')?.owner} | ${a.of('step:OPS-1')?.need}`,
    `Chris Anthony | OPS-1 ("Add the agent to the help desk") is a step only Chris Anthony can take, and one ticket waits to merge on it: PR #211 (S-1). Once they do it and move OPS-1 to Done in Jira, the next pass that reads it lifts the hold, and you merge them, ${pinned}. This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira.`);
  t('DS-1861 AC2 a ticket of theirs in no batch is not offered to the person to admit', a.of('step:OPS-8')?.need,
    `OPS-8 ("Add the agent to the help desk") is in no batch, so desk does not build it, and one ticket waits to merge on it: PR #218 (S-8). Once Chris Anthony has it Done in Jira, the next pass lifts the hold, and you merge them, ${pinned}. This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira.`);
  // Each row's text whole: with no merge driver running it says so first (DS-1797), which the drawn cell has room for and little more.
  const r2 = world('assigned1861'), rows2 = r2.prs.map((x) => rowText(r2, x)).join('\n');
  t('DS-1861 AC2 desk-q\'s rows for the PRs behind each name them too', ['OPS-1', 'OPS-8'].filter((k) => rows2.includes(`waits on Chris Anthony's step ${k}`)).join(), 'OPS-1,OPS-8');
  // What the app, the pushes, the digest and the pass read of it: theirs on the item, and theirTicket.
  const listed2 = N.listItems({ word: 'assigned1861' }).items;
  t('DS-1861 AC2 the list marks each of theirs for the app to leave out', listed2.filter((i) => i.theirs).map((i) => i.key).sort().join(), 'S-6,step:OPS-1,step:OPS-8');
  const isTheirs = (key, more = {}) => N.theirTicket(world('assigned1861'), { ...world('assigned1861').q.tickets[key], ...more });
  const park = (more) => ({ park: { question: 'Which plan name goes on the invoice?', since: minsAgo(30), ...more } });
  t('DS-1861 AC2 a park is another person\'s by its assignee, never one of the person\'s, a live outage or a write awaiting their approval',
    [isTheirs('S-6'), isTheirs('S-7'), isTheirs('S-6', park({ question: 'PRODUCTION BROKEN: checkout is down' })), isTheirs('S-6', park({ approve: { kind: 'jira-comment', target: 'S-6', body: 'x' } }))].join(), 'true,false,false,false');
  // A repo with no live pass whose only ticket left is another person's says so, in the ships view and in its finish time.
  const { shipsScreen, queueDone } = await import('../desk/bin/desk-q-model.mjs');
  const last = (name, port, assignee) => put(name, { port, beat: 20, supervised: true, owner: 'Avery Dev', tickets: { 'S-6': parked('A', 30, 'Which plan name goes on the invoice?') }, triage: { 'S-6': { assignee } } });
  last('others1861', 4864, 'Chris Anthony');
  last('mine1861', 4865, 'Avery Dev');
  const done = (name) => queueDone(world(name), Date.now());
  const ships = (name) => strip(shipsScreen([world(name)], `acme__${name}`));
  t('DS-1861 AC2 the last ticket left being someone else\'s, the repo waits on others, not on the person', `${done('others1861')} | ${done('mine1861')}`, 'waits on others | waits on you');
  t('DS-1861 AC2 and the ships view counts it apart', `${ships('others1861').includes('Nothing left for autopilot: 1 waits on someone else.')} ${ships('mine1861').includes('Nothing left for autopilot: 1 ticket needs you.')}`, 'true true');
  // A GitHub issue's assignee is a login, so it is compared with the person's own login and not their name.
  put('issues1861', { port: 4866, beat: 1, supervised: true, handle: 'acme-dev', owner: 'Avery Dev', tickets: { 'issue-1': parked('A', 30, 'Which plan name goes on the invoice?'), 'issue-2': parked('A', 30, 'Which plan name goes on the receipt?') },
    triage: { 'issue-1': { assignee: 'acme-dev' }, 'issue-2': { assignee: 'mousedown' } } });
  const g = split('issues1861');
  t('DS-1861 AC2 an issue assigned to the person\'s login is theirs, and one assigned to another login is that person\'s', `${g.mine} | ${g.fyi} | ${g.of('issue-2')?.need.endsWith("This is mousedown's step, not yours: its ticket is assigned to them on GitHub.")}`, 'issue-1 | issue-2 | true');

  // A P1's PR stuck for hours is handed as its ticket's own item is: not listed again where only the approval
  // of the person's own PR holds it, the assignee's where the ticket is someone else's, and the person's where
  // it is in conflict too, is on their own ticket, or is held by them.
  const stuckFor = (x, more = {}) => ({ ...x, pr_status: { ...x.pr_status, red_since: minsAgo(240), red_why: 'red on a check', ...more } });
  const lintStuck = (pr) => stuckFor(by('acme-dev', stuckPr(pr, [lintRed, ...passed], why375([{ name: LINT, step: 'Run eslint' }]))));
  const heldPr = { state: 'parked', lane: 'A', held_by: 'U-3', park: { question: 'held by orchestrator: blocked by U-3', kind: 'hold' }, stuck_pr: { ...lintStuck(234).pr_status, left: 'held', held: true } };
  const high = (assignee) => ({ priority: 'High', assignee });
  put('stuck1861', { port: 4867, beat: 1, supervised: true, merge: 'yes', handle: 'acme-dev', owner: 'Avery Dev', people: { 'Code reviewer': 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)' }, tickets: {
    'U-1': stuckFor(by('acme-dev', gateStuck(231, protectedLine))), 'U-2': lintStuck(232), 'U-3': lintStuck(233), 'U-4': heldPr, 'U-5': stuckFor(by('acme-dev', gateStuck(235, protectedLine)), { mergeable: 'CONFLICTING' }),
  }, triage: { 'U-1': high('Avery Dev'), 'U-2': high('Chris Anthony'), 'U-3': high('Avery Dev'), 'U-4': high('Chris Anthony'), 'U-5': high('Avery Dev') } });
  const st = split('stuck1861'), prs = (keys) => keys.split(',').filter((k) => k.startsWith('stuck-pr:')).map((k) => k.slice(9)).join();
  t('DS-1861 AC1 AC2 a stuck PR waiting on another\'s approval or on another\'s ticket is not the person\'s', `${prs(st.mine)} | ${prs(st.fyi)}`, 'U-3,U-4,U-5 | U-2');
  t('DS-1861 AC1 AC2 and desk-q counts the same', `${prs(st.counted)} | ${prs(st.theirs)}`, 'U-3,U-4,U-5 | U-2');
  t('DS-1861 AC1 the PR waiting on an approval is still listed once, for its reviewer', `${st.of('U-1')?.fyi} ${st.of('U-1')?.owner}`, 'true Chris Anthony');
  t('DS-1861 AC2 the stuck PR names its assignee as its owner', `${st.of('stuck-pr:U-2')?.owner} ${st.of('stuck-pr:U-2')?.need.endsWith("This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira.")}`, 'Chris Anthony true');

  // A ticket not done on its PR, that PR in conflict with its conflict try spent: its park and its stuck PR each name the file.
  put('spent2145', { port: 4877, beat: 1, supervised: true, merge: 'yes', owner: 'Avery Dev', tickets: {
    'C-1': { ...parked('A', 30, 'Which plan name goes on the invoice?'), fix_tries: [{ try: 1, head: 'h236', kind: 'conflict' }], conflict_now: { pr: 236, head: 'h236', files: ['src/cart.ts'] },
      stuck_pr: { pr: 236, state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', head: 'h236', checks: [], at: minsAgo(1), red_since: minsAgo(240), left: 'held', held: true } },
  } });
  const spent = split('spent2145'), IN_CART = 'PR #236 is in conflict with its base in src/cart.ts.';
  t('a parked ticket\'s PR in conflict with no conflict try left: both its items name the file', ['C-1', 'stuck-pr:C-1'].map((k) => spent.of(k)?.need.endsWith(IN_CART)).join(), 'true,true');

  // So is a PR the merge driver left unmerged (merge_stall), but for one no ticket has, kept on a ticket waiting behind it.
  const headOf = (pr) => String(pr).repeat(13); // sameHead compares no head under 7 characters
  const stalledPr = (pr, more = {}) => ({ ...greenPr(pr), pr_status: { ...greenPr(pr).pr_status, head: headOf(pr) }, merge_stall: { pr, head: headOf(pr), why: 'read live it is clean and green', said: null, since: Date.parse(minsAgo(240)), at: minsAgo(1), ...more } });
  put('stalls1861', { port: 4875, beat: 1, supervised: true, merge: 'yes', owner: 'Avery Dev', tickets: { 'V-1': stalledPr(281), 'V-2': stalledPr(282), 'V-3': stalledPr(283, { pr: 299, head: headOf(299), ticketless: true }) },
    triage: { 'V-1': { assignee: 'Chris Anthony' }, 'V-2': { assignee: 'Avery Dev' }, 'V-3': { assignee: 'Chris Anthony' } } });
  const sv = split('stalls1861'), stallsOf = (keys) => keys.split(',').filter((k) => k.startsWith('merge-stall:')).map((k) => k.slice(12)).join();
  t('DS-1861 AC2 a stalled PR on someone else\'s ticket is theirs, in the list and in desk-q\'s count', [sv.mine, sv.fyi, sv.counted, sv.theirs].map(stallsOf).join(' | '), 'V-2,V-3 | V-1 | V-2,V-3 | V-1');
  t('DS-1861 AC2 and names its assignee as its owner', sv.of('merge-stall:V-1')?.need.endsWith("This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira."), true);

  // A draft waiting on one fix for the whole repo (repo_step) is the person's, whoever has its ticket.
  const evidenceDraft = (pr, more) => ({ state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: true, head: `h${pr}`, checks: passed }, undraft: { call: 'person', why: 'its evidence run failed', action: 'look at its run', sha: `h${pr}`, pr, ...more } });
  put('repostep1861', { port: 4868, beat: 1, supervised: true, owner: 'Avery Dev', tickets: { 'R-1': evidenceDraft(241, { repo_step: true }), 'R-2': evidenceDraft(242) }, triage: { 'R-1': { assignee: 'Chris Anthony' }, 'R-2': { assignee: 'Chris Anthony' } } });
  t('DS-1861 AC2 a draft on someone else\'s ticket is theirs, but not the repo\'s fix it leads', `${split('repostep1861').mine} | ${split('repostep1861').fyi}`, 'R-1 | R-2');

  // An ask for a step on a ticket, and the open PR of a blocker Done in Jira, go to that ticket's assignee.
  const behind = (b, pr) => ({ state: 'parked', lane: 'A', held_by: b, held_outside: b, park: { question: `held by orchestrator: blocked by ${b} — starts once ${b} is Done and on the base`, since: minsAgo(30) }, open_blocker_pr: { [b]: [pr] } });
  const shut = (key, assignee) => ({ assignee: 'Avery Dev', blockers: [{ key, category: 'done', status: 'Done', resolution: 'Done', assignee }] });
  put('asks1861', { port: 4869, beat: 1, supervised: true, owner: 'Avery Dev', tickets: {
    'K-1': { ...greenPr(251), merge_after: 'OPS-9' }, 'K-2': { ...greenPr(252), merge_after: 'OPS-9' }, 'K-3': behind('X-1', 12), 'K-4': behind('X-2', 13),
    'K-5': parked('A', 30, 'Which plan name goes on the invoice?'), 'K-6': { state: 'parked', lane: 'A', held_by: 'K-5', park: { question: 'held by orchestrator: blocked by K-5', since: minsAgo(30) } },
  }, triage: { 'K-1': { assignee: 'Chris Anthony' }, 'K-2': { assignee: 'Avery Dev' }, 'K-3': shut('X-1', 'Chris Anthony'), 'K-4': shut('X-2', 'Avery Dev'), 'K-5': { assignee: 'Chris Anthony' }, 'K-6': { assignee: 'Avery Dev' } } });
  const { addAsk } = await import('../desk/bin/asks.mjs');
  const theirAsk = addAsk(world('asks1861').stateDir, 'Merge #251 yourself once it is green', Date.now(), { on: 'K-1', hold: 'merge hold: deploys — `infra/**`' }).id;
  const myAsk = addAsk(world('asks1861').stateDir, 'Merge #252 yourself once it is green', Date.now(), { on: 'K-2', hold: 'merge hold: deploys — `infra/**`' }).id;
  const k = split('asks1861'), has = (keys, key) => keys.split(',').includes(key);
  t('DS-1861 AC2 an ask for a step on another person\'s ticket is theirs by name, and one on the person\'s stays', `${has(k.fyi, `ask:${theirAsk}`)} ${k.of(`ask:${theirAsk}`)?.owner} ${has(k.mine, `ask:${myAsk}`)}`, 'true Chris Anthony true');
  t('DS-1861 AC2 so is the open PR of their blocker Done in Jira', `${has(k.fyi, 'link:K-3:X-1')} ${k.of('link:K-3:X-1')?.owner} ${has(k.mine, 'link:K-4:X-2')}`, 'true Chris Anthony true');
  t('DS-1861 AC2 and desk-q counts neither as the person\'s', `${has(k.counted, 'link:K-3:X-1')} ${has(k.theirs, 'link:K-3:X-1')} ${has(k.counted, 'link:K-4:X-2')}`, 'false true true');
  const row6 = strip(repoScreen(world('asks1861'))).split('\n').find((l) => /\bK-6 /.test(l)) ?? '';
  t('DS-1861 AC2 desk-q names whose step a ticket waits behind', row6.includes('behind K-5, which needs Chris Anthony'), true);

  // A Jira link to remove is on its ticket, so its assignee's; where settling it may take a queue command too, the
  // item stays the person's and says whose the link is. Plan-first work of someone else's is not in the person's item.
  const wont = (key) => ({ blockers: [{ key, category: 'done', status: "Won't Do", resolution: "Won't Do", assignee: null }] });
  const outside = (b) => ({ state: 'parked', lane: 'A', held_by: b, held_outside: b, wont_do_link: b, park: { question: `held by orchestrator: blocked by ${b} — starts once ${b} is Done and on the base`, since: minsAgo(30) } });
  put('links1861', { port: 4870, beat: 1, supervised: true, owner: 'Avery Dev', tickets: {
    'L-1': outside('X-1'), 'L-2': outside('X-2'), 'L-3': { state: 'triaged', lane: 'A', cycle_link: 'L-4' }, 'L-4': { state: 'parked', lane: 'A', held_by: 'L-3', park: { question: 'held by orchestrator: blocked by L-3', since: minsAgo(30) } },
    'P-1': parked('C', 600, 'lane C — spans layers'), 'P-2': parked('C', 600, 'lane C — spans layers'),
  }, triage: { 'L-1': { assignee: 'Chris Anthony', ...wont('X-1') }, 'L-2': { assignee: 'Avery Dev', ...wont('X-2') }, 'L-3': { assignee: 'Chris Anthony' }, 'P-1': { assignee: 'Chris Anthony' }, 'P-2': { assignee: 'Avery Dev' } } });
  const l = split('links1861');
  t('DS-1861 AC2 a link to remove on someone else\'s ticket is theirs, and one on the person\'s is the person\'s', `${has(l.fyi, 'link:L-1:X-1')} ${l.of('link:L-1:X-1')?.owner} ${has(l.mine, 'link:L-2:X-2')} ${has(l.counted, 'link:L-1:X-1')}`, 'true Chris Anthony true false');
  t('DS-1861 AC2 a cycle, which may take a queue command, stays the person\'s and says whose the link is', `${has(l.mine, 'link:L-3:L-4')} ${l.of('link:L-3:L-4')?.note}`,
    "true Removing L-3's link in Jira is Chris Anthony's step, not yours: its ticket is assigned to them in Jira. The queue commands here are yours.");
  t('DS-1861 AC2 plan-first work assigned to someone else is theirs, and left out of the person\'s plan-first item', `${l.of('plan-first')?.planFirst.join()} ${has(l.fyi, 'P-1')} ${l.of('P-1')?.owner} ${has(l.theirs, 'P-1')}`, 'P-2 true Chris Anthony true');
  const asDigest = (name) => ({ slug: `acme__${name}`, state: join(env.HOME, '.desk-autopilot', `acme__${name}`), queue: join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json') });
  t('DS-1861 AC2 and the digest asks the person about theirs alone', digestQuestions(asDigest('links1861')).filter((x) => x.kind === 'plan-first').map((x) => /: (.*?)\. Start/.exec(x.text)?.[1]).join(), 'P-2');

  // AC1: a promotion PR of the person's own, held for an approval for a day, is its reviewers' once they are asked,
  // and until then the person's, saying whom to ask.
  const stale = (more) => put('stale1861', { port: 4871, beat: 1, supervised: true, handle: 'acme-dev', people: { 'Code reviewer': 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)' }, tickets: {}, batch: { base: 'feat/x', feature: true, epic: 'VPL-9', promotion: {
    pr: 1861, merge_blocked: 'merge hold: a code owner must approve it — `db/**`', owner: { pr: 1861, owner: 'driver', next: 'a person merges it', owned: true, head: 'e1', since: minsAgo(25 * 60), mode: 'on' },
    review: { pr: 1861, state: 'OPEN', draft: false, head: 'e1', author: 'acme-dev', approvals: [] }, ...more } } });
  const staleItem = () => { const s = split('stale1861'), i = s.of('promotion-owner:1861'); return [has(s.mine, 'promotion-owner:1861'), has(s.counted, 'promotion-owner:1861'), i?.owner ?? null, i?.need.split('its next step is: ')[1]]; };
  const theirMerge = `a person merges it, pinned to its head (${guardedMerge('stale1861', 1861, { method: ' --merge', head: 'e1' })})`;
  stale({});
  t('DS-1861 AC1 a promotion PR stale on an approval nobody was asked for is the person\'s, to ask', JSON.stringify(staleItem()),
    JSON.stringify([true, true, 'driver', `${theirMerge}. Your account opened it, so its approval is not yours to give: ask Chris Anthony to review it. Then say done`]));
  stale({ approval_asked: { pr: 1861, head: 'e1', to: ['mousedown'] } });
  t('DS-1861 AC1 and once they are asked it is the reviewer\'s, in no count', JSON.stringify(staleItem()),
    JSON.stringify([false, false, 'Chris Anthony', `${theirMerge}. Your account opened it, so its approval is not yours to give. Desk requested a review from @mousedown on GitHub.`]));
  // An expired put-off's line is given its owner by itemOwner, as the item is.
  const promotionOwner = () => N.itemOwner({ slug: 'acme__stale1861', stateDir: world('stale1861').stateDir, q: world('stale1861').q }, 'promotion-owner:1861');
  const whenAsked = promotionOwner();
  stale({ approval_asked: { pr: 1861, head: 'e1', to: ['mousedown'], at: minsAgo(60) }, review: { pr: 1861, state: 'OPEN', draft: false, head: 'e1', author: 'acme-dev', approvals: [], answers: [{ by: 'mousedown', state: 'COMMENTED', at: minsAgo(30) }] } });
  t('DS-1861 AC1 and once the reviewer answers with a comment it is the person\'s again, saying so', JSON.stringify(staleItem()),
    JSON.stringify([true, true, 'driver', `${theirMerge}. Your account opened it, so its approval is not yours to give: @mousedown answered with a comment and no approval, so settle what it says, then ask @mousedown to review it again. Then say done`]));
  t('DS-1861 AC1 a pass\'s line about that item names the reviewer while they are asked, and is the person\'s after', JSON.stringify([whenAsked, promotionOwner()]), JSON.stringify(['Chris Anthony', null]));

  // AC3: a step needing credentials config says the person lacks, as a check after merge, a park and a step.
  const after = (pr, ...steps) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: minsAgo(5), pr_status: { pr, state: 'MERGED', merged_at: minsAgo(5) }, follow_on: steps.map((s) => ({ step: s, row: null })) });
  const env3 = (more = {}) => put('env1861', { port: 4863, beat: 1, supervised: true, owner: 'Avery Dev', lacks: ['staging', 'production'], people: { 'Infra and security owner': 'Sam Ops', 'Production owner': 'Pat Prod (pat-prod)', 'Staging owner': 'none' }, tickets: {
    'E-1': after(221, 'run the caption backfill against production', 'open the billing page and look at the total'), 'E-2': parked('A', 30, 'The dry run on staging needs AWS credentials: run it and paste its output'),
    'E-3': waits(223, 'OPS-6'), 'E-4': parked('A', 30, 'Which colour should the production banner be?'),
  }, triage: { 'E-3': step('OPS-6', { summary: 'Run the production backfill', assignee: null }) }, ...more });
  env3();
  const e = split('env1861'), access = e.fyi.split(',').find((k) => k.startsWith('follow:E-1'));
  t('DS-1861 AC3 each goes to the environment\'s owner, the infra owner where that row names no one', `${e.of(access)?.owner} | ${e.of('E-2')?.owner} | ${e.of('step:OPS-6')?.owner}`, 'Pat Prod | Sam Ops | Pat Prod');
  t('DS-1861 AC3 none is the person\'s, and the rest of the same ticket\'s checks and an unrelated question are', `${e.mine} | ${e.fyi === `E-2,${access},step:OPS-6`}`, 'E-4,follow:E-1 | true');
  t('DS-1861 AC3 and desk-q counts the same', `${e.shown} ${e.counted} | ${e.theirs === e.fyi}`, '2 E-4,follow:E-1 | true');
  t('DS-1861 AC3 its line says whose it is and why', e.of('E-2')?.need.endsWith("This is Sam Ops's step, not yours: it needs staging credentials, which config §4 says you do not have, and gives to them as Infra and security owner."), true);
  // What a pass says and pushes about one item by its key (a put-off that expired, a check's claim that lapsed).
  const itemOwners = (name, ...ks) => { const { stateDir, q } = world(name); return ks.map((key) => N.itemOwner({ slug: `acme__${name}`, stateDir, q }, key)); };
  t('DS-1861 AC3 a pass\'s line about an item names the same owner as the item', JSON.stringify(itemOwners('env1861', 'E-2', 'E-4', access, 'follow:E-1', 'step:OPS-6', 'gone:1')), JSON.stringify(['Sam Ops', null, 'Pat Prod', null, 'Pat Prod', null]));
  t('DS-1861 AC2 a link, an ask and a park by their assignee too', JSON.stringify([...itemOwners('links1861', 'link:L-1:X-1', 'link:L-2:X-2'), ...itemOwners('asks1861', `ask:${theirAsk}`, `ask:${myAsk}`, 'K-5')]), JSON.stringify(['Chris Anthony', null, 'Chris Anthony', null, 'Chris Anthony']));
  t('DS-1861 AC1 and a PR of the person\'s own waiting on an approval, by its reviewers', JSON.stringify(itemOwners('stuck1861', 'U-1', 'U-3')), JSON.stringify(['Chris Anthony', null]));
  t('DS-1861 AC1 AC2 a stuck PR\'s item by its assignee, by its reviewers where only an approval holds it, and the person\'s on their own ticket or one they hold',
    JSON.stringify(itemOwners('stuck1861', 'stuck-pr:U-2', 'stuck-pr:U-1', 'stuck-pr:U-3', 'stuck-pr:U-4')), JSON.stringify(['Chris Anthony', 'Chris Anthony', null, null]));
  t('DS-1861 AC2 a stalled PR\'s item by its assignee', JSON.stringify(itemOwners('stalls1861', 'merge-stall:V-1', 'merge-stall:V-2', 'merge-stall:V-3')), JSON.stringify(['Chris Anthony', null, null]));
  {
    const { stateDir, q } = world('stalls1861'), v = q.tickets['V-1'], stop = { pr: v.pr_status.pr, head: v.pr_status.head, holds: [], tried: [], at: v.pr_status.at };
    const stopped = { slug: 'acme__stalls1861', stateDir, q: { ...q, tickets: { ...q.tickets, 'V-1': { ...v, unblock_stop: stop } } } };
    t('DS-1813 AC3 and by its assignee once desk stops trying it, as is the stop\'s own item', JSON.stringify(['merge-stall:V-1', 'unblock-stop:V-1'].map((k) => N.itemOwner(stopped, k))), JSON.stringify(['Chris Anthony', 'Chris Anthony']));
  }
  // A step only a named batch's ticket waits on, and an ask about a named batch's ticket, are both put off in the
  // standing batch's folder, so its pass reads the repo's other batches for whose each is.
  put('named1861', { port: 4873, beat: 1, supervised: true, owner: 'Avery Dev', lacks: ['production'], people: { 'Production owner': 'Pat Prod (pat-prod)' }, tickets: { 'M-1': parked('A', 30, 'Which plan name goes on the invoice?') } });
  const nq = join(env.DESK_HOME, 'repos', 'acme__named1861', 'batches', 'N-1', 'queue.json'), ns = join(env.HOME, '.desk-autopilot', 'acme__named1861', 'batches', 'N-1');
  mkdirSync(dirname(nq), { recursive: true });
  mkdirSync(join(ns, 'triage'), { recursive: true });
  writeFileSync(nq, JSON.stringify({ version: 1, batch: 'n1-batch', base: 'feat/n', concurrency: 1, supervised: true, tickets: Object.fromEntries([['N-2', waits(271, 'OPS-11')], ['N-3', waits(272, 'OPS-12')], ['N-4', waits(273, 'OPS-13')]].map(([key, v]) => [key, { key, added_at: minsAgo(600), ...v }])) }));
  for (const [key, v] of Object.entries({ 'N-2': { assignee: 'Chris Anthony', ...step('OPS-11', { assignee: 'Chris Anthony' }) }, 'N-3': { assignee: 'Avery Dev', ...step('OPS-12', { assignee: 'Avery Dev' }) }, 'N-4': step('OPS-13', { assignee: null, summary: 'Run the production backfill' }) })) writeFileSync(join(ns, 'triage', `${key}.json`), JSON.stringify({ ticket: key, epic: null, ...v }));
  const askOn = (on) => `ask:${addAsk(world('named1861').stateDir, `Rename the plan for ${on}`, Date.now(), { on }).id}`;
  const [askTheirs, askMine] = [askOn('N-2'), askOn('N-3')];
  t('DS-1861 AC2 AC3 a step waited on only from a named batch, by its assignee or the environment\'s owner', JSON.stringify(itemOwners('named1861', 'step:OPS-11', 'step:OPS-12', 'step:OPS-13')), JSON.stringify(['Chris Anthony', null, 'Pat Prod']));
  t('DS-1861 AC2 an ask about a named batch\'s ticket, by its assignee', JSON.stringify(itemOwners('named1861', askTheirs, askMine)), JSON.stringify(['Chris Anthony', null]));
  // For every item of these worlds, of whatever kind, that lookup and the item's own handing agree.
  const disagree = ['own1861', 'answered1861', 'assigned1861', 'issues1861', 'stuck1861', 'repostep1861', 'asks1861', 'links1861', 'stale1861', 'env1861', 'named1861']
    .flatMap((name) => { const items = N.collect({ word: name }).items.filter((i) => i.r.batch == null), said = itemOwners(name, ...items.map((i) => i.t.key)); return items.map((i, n) => [name, i.t.key, i.theirs ? i.owner ?? 'someone else' : null, said[n]]); }).filter(([, , is, said]) => is !== said);
  t('DS-1861 the owner a pass\'s line names is the one each listed item is handed to, whatever its kind', JSON.stringify(disagree), '[]');
  env3({ lacks: ['none'] });
  t('DS-1861 AC3 with no environment recorded as out of reach every step is the person\'s, as before', `${split('env1861').mine} | ${split('env1861').fyi}`, 'E-2,E-4,follow:E-1,step:OPS-6 | ');
  env3({ people: { 'Infra and security owner': 'you' } });
  t('DS-1861 AC3 with no one else named for it the step stays the person\'s and says to name one', `${split('env1861').fyi} | ${split('env1861').of('E-2')?.note?.includes('names no one else for: name who has them on the Staging owner row with /desk-setup')}`, ' | true');
}

// DS-609: a file an answer names is copied into the ticket's fixtures before the requeue.
{
  const { openSync, ftruncateSync, closeSync } = await import('node:fs');
  put('ds609', { port: 3609, beat: 1, supervised: true, tickets: Object.fromEntries(['F-1', 'F-2', 'F-3', 'F-4', 'F-5'].map((k) => [k, parked('A', 30, 'I need a real capture from a test Meet')])) });
  const fx = (k) => join(env.HOME, '.desk-autopilot', 'acme__ds609', 'fixtures', k);
  const ls = (d) => (existsSync(d) ? readdirSync(d).sort().join() : '-');
  // A copied file's text, or '-' where it was not copied, so its check fails and the suite carries on.
  const cat = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '-');
  // In the suite's home, as the copier refuses any other path with a dot-folder above it, and a worker's temp dir has one.
  const saved = join(env.HOME, 'Downloads');
  const cap = join(saved, 'AA-48-recall-capture');
  mkdirSync(join(cap, 'sub'), { recursive: true });
  writeFileSync(join(cap, 'capture.json'), '{"a":1}');
  writeFileSync(join(cap, 'notes.txt'), 'meet');
  writeFileSync(join(cap, '.DS_Store'), 'x');
  const f1 = N.record({ word: 'ds609', ticket: 'F-1', action: 'resume', text: `Saved the capture in ${cap}/.` });
  t('DS-609 AC1 the named folder\'s files are in fixtures/<TICKET>/ and the ticket is requeued', `${f1.ok} ${ls(fx('F-1'))} ${queueOf('ds609').tickets['F-1'].state}`, 'true capture.json,notes.txt triaged');
  t('DS-609 AC1 the reply names what was copied', f1.line.includes(`Copied ${cap} into ${fx('F-1')}/ for its next worker: capture.json, notes.txt.`), true);
  t('DS-609 the answer is recorded as written', answers().at(-1).args.join('|'), `F-1|--all|Saved the capture in ${cap}/.`);

  const gone = join(saved, 'no-such-capture');
  const f2 = N.record({ word: 'ds609', ticket: 'F-2', action: 'resume', text: `It is in ${gone}` });
  t('DS-609 AC2 a path not found copies nothing, records the answer, and says so', `${f2.ok} ${ls(fx('F-2'))} ${answers().at(-1).args[0]} ${f2.line.includes(`${gone} was not found, so nothing was copied from it.`)}`, 'true - F-2 true');

  mkdirSync(fx('F-3'), { recursive: true });
  writeFileSync(join(fx('F-3'), 'capture.json'), '{}');
  const f3 = N.record({ word: 'ds609', ticket: 'F-3', action: 'resume', text: `Saved it at ${join(fx('F-3'), 'capture.json')}` });
  t('DS-609 AC3 a path already under fixtures/<TICKET>/ copies nothing', `${f3.ok} ${ls(fx('F-3'))} ${/Copied|not copied|not found/.test(f3.line)}`, 'true capture.json false');

  const big = join(saved, 'big-capture');
  mkdirSync(big);
  const fd = openSync(join(big, 'recording.bin'), 'w');
  ftruncateSync(fd, 51 * 1024 * 1024);
  closeSync(fd);
  const f4 = N.record({ word: 'ds609', ticket: 'F-4', action: 'resume', text: `see ${big}` });
  t('DS-609 AC4 a folder over 50 MB copies nothing, records the answer, and says it is too large', `${f4.ok} ${ls(fx('F-4'))} ${answers().at(-1).args[0]} ${f4.line.includes(`${big} is too large to copy (51 MB, over 50 MB), so nothing was copied from it.`)}`, 'true - F-4 true');

  const hidden = join(env.HOME, '.ssh');
  mkdirSync(hidden);
  writeFileSync(join(hidden, 'id_rsa'), 'secret');
  const f5 = N.record({ word: 'ds609', ticket: 'F-5', action: 'resume', text: `the key is ${join(hidden, 'id_rsa')}, and ~/ is home` });
  const { pathsIn } = await import('../desk/bin/live-read.mjs');
  t('DS-609 a slash command or URL in an answer is not a path', pathsIn('ran /pullbot and /desk-ticket A-1, see https://x.io/a/b or (/tmp/cap/a.json).', '/h').join(), '/tmp/cap/a.json');
  t('DS-609 a file in a hidden folder, or home itself, is never copied', `${f5.ok} ${ls(fx('F-5'))} ${f5.line.includes('was not copied: it is in a hidden folder.')} ${f5.line.includes('was not copied: it is your home folder or above it.')}`, 'true - true true');
  t('DS-609 a quoted or escaped path keeps its spaces', JSON.stringify(pathsIn('In "/tmp/Meet capture" and `/tmp/b c/d.json`, /tmp/Screen\\ Recording.mov, and it\'s at \'/tmp/x y\'.', '/h')), JSON.stringify(['/tmp/Meet capture', '/tmp/b c/d.json', '/tmp/Screen Recording.mov', '/tmp/x y']));

  const spaced = join(saved, 'Meet capture');
  mkdirSync(spaced);
  writeFileSync(join(spaced, 'meet.json'), '{}');
  const lib = join(env.HOME, 'Library', 'Cookies');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'Cookies.binarycookies'), 'secret');
  put('ds609b', { port: 3610, beat: 1, supervised: true, tickets: Object.fromEntries(['F-6', 'F-7', 'F-9'].map((k) => [k, parked('A', 30, 'I need a real capture from a test Meet')])) });
  const fxb = (k) => join(env.HOME, '.desk-autopilot', 'acme__ds609b', 'fixtures', k);
  const f7 = N.record({ word: 'ds609b', ticket: 'F-7', action: 'resume', text: `It is in "${spaced}", not ~/Library/Cookies` });
  t('DS-609 a quoted folder with a space is copied, and ~/Library never is', `${f7.ok} ${ls(fxb('F-7'))} ${f7.line.includes('/Library/Cookies was not copied: it is in ~/Library')}`, 'true meet.json true');
  if (['darwin', 'win32'].includes(process.platform)) {
    const { saveNamedFixtures } = await import('../desk/bin/live-read.mjs');
    const odd = saveNamedFixtures({ state: join(T, 'ds609-case-state'), key: 'F-8', text: `~/library/cookies and ${join(env.HOME, 'Library', 'Cookies').toUpperCase()}`, home: env.HOME });
    t('DS-609 ~/Library spelled in another case is never copied either', `${odd.copied.length} ${odd.refused.filter((x) => x.why.startsWith('it is in ~/Library')).length}`, '0 2');
  }

  const [ca, cb] = [join(saved, 'cap-a'), join(saved, 'cap-b')];
  for (const d of [ca, cb]) { mkdirSync(d); writeFileSync(join(d, 'data.csv'), d); }
  writeFileSync(join(ca, 'notes.txt'), 'new');
  mkdirSync(fxb('F-6'), { recursive: true });
  writeFileSync(join(fxb('F-6'), 'notes.txt'), 'old');
  const f6 = N.record({ word: 'ds609b', ticket: 'F-6', action: 'resume', text: `old is ${ca} and new is ${cb}` });
  t('DS-609 a second file of the same name is not copied over the first, and says so', `${cat(join(fxb('F-6'), 'data.csv')) === ca} ${f6.line.includes(`${join(cb, 'data.csv')} was not copied: a file named data.csv was already copied from ${ca}`)} ${f6.line.includes(`Copied ${cb}`)}`, 'true true false');
  t('DS-609 a file already in the fixtures folder that a copy replaces is named', `${cat(join(fxb('F-6'), 'notes.txt'))} ${f6.line.includes('That replaced the copies already there of notes.txt.')}`, 'new true');

  const cc = join(saved, 'cap-c');
  mkdirSync(cc); writeFileSync(join(cc, 'kept'), 'incoming');
  mkdirSync(join(fxb('F-9'), 'kept'), { recursive: true });
  writeFileSync(join(fxb('F-9'), 'kept', 'mine.txt'), 'person');
  const f9 = N.record({ word: 'ds609b', ticket: 'F-9', action: 'resume', text: `see ${cc}` });
  t('DS-609 a folder in the fixtures folder is never removed for a same-named file', `${f9.ok} ${cat(join(fxb('F-9'), 'kept', 'mine.txt'))} ${f9.line.includes(`${join(cc, 'kept')} was not copied: ${join(fxb('F-9'), 'kept')} is a folder, which is never replaced.`)}`, 'true person true');
}

// With the row reading failure-class, the park of a ticket pinned without it is listed as
// with the lever off: the same line, word for word, as the same park under a row of none.
{
  const pinOff = { ...parked('A', 45, 'Which reviewer handle goes in the PR body?'), levers: { set: [], at: minsAgo(60) } };
  put('pinoff', { port: 3910, beat: 1, tickets: { 'P-1': pinOff } });
  put('pinon', { port: 3911, beat: 1, tickets: { 'P-1': pinOff } });
  const cfg = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__pinon', 'config.md');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('| Batches run by |', '| Phase 0 levers | `none` | `failure-class` |\n| Batches run by |'));
  // One clock for both reads, so a slow run cannot put a minute between the two ages.
  const now = Date.now();
  const lineOf = (word) => N.listText(N.collect({ word, now }), now).split('\n').find((l) => l.startsWith(`${word} P-1 `))?.split(word).join('<repo>');
  t('DS-639 AC6 the park is listed', !!lineOf('pinon'), true);
  t('DS-639 AC6 a row reading failure-class lists a ticket pinned without it as with the lever off', lineOf('pinon'), lineOf('pinoff'));
}

// ---- DS-742: a ticket queue.mjs stop held is listed held, and start lets the next pass start it.
put('ds742', { port: 5742, beat: 1, tickets: {
  'P-1': { state: 'parked', lane: 'A', held_by: null, branch: 'fix/P-1', last_round: { stage: '5/9', question: 'stopped', at: minsAgo(5) },
    park: { question: 'held by orchestrator: stopped by queue.mjs stop at 2026-11-17T10:00:00.000Z; its work so far is committed as 0123456789ab on fix/P-1. Starts again only once you let it', since: minsAgo(5) } },
  // Stopped as queue.mjs stop now records it, its park's kind named, and its question since reworded.
  'P-2': { state: 'parked', lane: 'A', held_by: null, branch: 'fix/P-2', last_round: { stage: '5/9', question: 'stopped', at: minsAgo(5) },
    park: { question: 'its worker was stopped; it starts again once you let it', kind: 'stopped', since: minsAgo(5) } },
} });
{
  const it = N.collect({ word: 'ds742' }).items.find((i) => i.t.key === 'P-1');
  t('DS-742 AC2 a stopped ticket is listed held, with start recommended', `${it?.kind} ${it?.need} ${it?.actions.map((a) => a[0]).join()}`, 'held its worker was stopped: let it start start,not-now');
  const it2 = N.collect({ word: 'ds742' }).items.find((i) => i.t.key === 'P-2');
  t('DS-895 AC2 a park of kind stopped is listed stopped, offering start, whatever its question says', `${it2?.kind} ${it2?.need} ${it2?.actions.map((a) => a[0]).join()}`, 'held its worker was stopped: let it start start,not-now');
  const st = N.record({ word: 'ds742', ticket: 'P-1', action: 'start' });
  const p1 = queueOf('ds742').tickets['P-1'];
  t('DS-742 AC3 start makes it triaged with its branch and stage kept, so the next pass starts it there', `${st.ok} ${p1.state} ${p1.park} ${p1.branch} ${p1.last_round?.stage}`, 'true triaged null fix/P-1 5/9');
}

// ---- issue-1955: a park names the stage a requeue resumes at, past the stage its handoff began.
put('i1955', { port: 5955, beat: 1, tickets: {
  'V-1': { state: 'parked', lane: 'A', held_by: null, branch: 'fix/V-1', handoff_stage: '4b', last_round: { stage: '5/9', question: 'which colour does the badge take?', at: minsAgo(5) },
    park: { question: 'which colour does the badge take?', since: minsAgo(5) } },
} });
{
  const now = Date.now();
  const it = N.collect({ word: 'i1955', now }).items.find((i) => i.t.key === 'V-1');
  t('issue-1955 AC2 a park handed off at 4b and parked at 5 names Stage 5 as where a requeue resumes', `${it?.kind} ${it?.note}`, 'parked A requeue resumes it at Stage 5.');
  const line = N.listText(N.collect({ word: 'i1955', now }), now).split('\n').find((l) => l.startsWith('i1955 V-1 '));
  t('issue-1955 AC2 the needs-you line carries it', /A requeue resumes it at Stage 5\./.test(line ?? ''), true);
}

// A batch held as a chain of 30, each ticket behind every one before it as plan-batch holds tickets
// sharing a file, lists in under a second more than the same 30 tickets unheld. What `needs-you list` runs, in
// this process, timed against the unheld batch so the many fixture repos above are not counted.
{
  const listMs = (tickets) => {
    put('ds793', { port: 4793, beat: 1, supervised: true, tickets });
    const start = Date.now();
    const repos = loadRepos();
    N.refresh({ word: 'ds793', repos });
    N.listText(N.collect({ word: 'ds793', repos }));
    return Date.now() - start;
  };
  const flat = { 'H-0': { state: 'running', lane: 'A' } };
  const chain = { ...flat };
  for (let i = 1; i <= 30; i++) {
    flat[`H-${i}`] = { state: 'triaged', lane: 'A' };
    chain[`H-${i}`] = behind(`H-${i}`, Array.from({ length: i }, (_, j) => `H-${j}`).join('|'));
  }
  const unheld = listMs(flat);
  const held = listMs(chain);
  t('DS-793 AC3 needs-you list on a batch held as a chain of 30 takes under a second more than unheld', held - unheld < 1000, true);
}

// Refusals.
t('an item desk-q does not count records nothing', N.record({ word: 'alpha', ticket: 'A-5', action: 'requeue', text: 'try again' }).ok, false);
t('an unknown repo exits 11', cli('record', 'nosuchrepo', 'Z-1', 'done').code, 11);

// ---- DS-795 AC1: one needs-you listing reads each triage record from disk once, however many step items
// scan the held tickets and however many triage questions ask for their text.
{
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fsCjs = createRequire(import.meta.url)('node:fs');
  const realReadFileSync = fsCjs.readFileSync;
  const reads = new Map();
  const dir = join('acme__omicron795', 'triage');
  const tickets = {}, triage = {};
  for (let i = 1; i <= 4; i++) {
    tickets[`H-${i}`] = { state: 'parked', lane: 'A', held_by: `OPS-${i}`, held_outside: `OPS-${i}`, park: { question: `held by orchestrator: blocked by OPS-${i}` } };
    triage[`H-${i}`] = { blockers: [{ key: `OPS-${i}`, category: 'new', type: 'Task', summary: `Step ${i}`, labels: ['ben-input'] }] };
    tickets[`Q-${i}`] = { state: 'triaged', lane: 'A', open_questions: 1, added_at: minsAgo(60) };
    triage[`Q-${i}`] = { unknowns: [`Which way for Q-${i}?`] };
  }
  put('omicron795', { port: 5795, beat: 1, supervised: true, inputLabels: 'ben-input', tickets, triage });
  fsCjs.readFileSync = function (p, ...rest) {
    const s = String(p);
    if (s.includes(dir)) reads.set(s, (reads.get(s) ?? 0) + 1);
    return realReadFileSync.call(this, p, ...rest);
  };
  syncBuiltinESMExports();
  let items;
  try { items = N.collect({ word: 'omicron795' }).items; } finally { fsCjs.readFileSync = realReadFileSync; syncBuiltinESMExports(); }
  t('DS-795 AC1 the listing has the four step items and the four triage questions',
    items.map((i) => `${i.t.key} ${i.kind}`).sort().join(), 'Q-1 triage,Q-2 triage,Q-3 triage,Q-4 triage,step:OPS-1 step,step:OPS-2 step,step:OPS-3 step,step:OPS-4 step');
  t('DS-795 AC1 a triage question still reads its text from the record', items.find((i) => i.t.key === 'Q-2')?.need, 'Which way for Q-2?');
  t('DS-795 AC1 one needs-you listing reads every triage record', reads.size, 8);
  t('DS-795 AC1 and reads each from disk once', Math.max(...reads.values()), 1);
}

// ---- DS-799: a ticket stopped or held outside its batch in repo A whose own PR merged in repo B is done.
{
  const { prStatusOf } = await import('../desk/bin/batch-state.mjs');
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge` } });
  put('web799', { port: 5801, beat: 1, supervised: true, pattern: 'S-[0-9]+', tickets: {
    'S-1': { state: 'done', lane: 'A', result: { pr: 3324 }, merged_at: minsAgo(90) },
    'S-2': { state: 'done', lane: 'A', result: { pr: 12 }, pr_status: { pr: 12, state: 'OPEN' } },
    'S-3': { state: 'done', lane: 'A', result: { pr: 3117 }, pr_status: { pr: 3117, state: 'MERGED', merged_at: minsAgo(80) } },
    'S-6': { state: 'done', lane: 'A', result: { pr: 3330 }, merged_at: minsAgo(90) },
  } });
  // issue-<n> keys name a different ticket in each repo, so neither repo's issue-3 is the other's.
  put('own799', { port: 5802, beat: 1, supervised: true, tickets: { 'issue-3': { state: 'done', lane: 'A', result: { pr: 20 }, merged_at: minsAgo(60) } } });
  put('mine799', { port: 5803, beat: 1, supervised: true, tickets: { 'issue-3': { state: 'failed', lane: 'A' } } });
  put('zen799', { port: 5800, beat: 1, supervised: true, project: 'S', pattern: 'S-[0-9]+', tickets: {
    'S-1': { state: 'failed', lane: 'A' },
    'S-2': { state: 'failed', lane: 'A' },
    'S-3': { ...held('S-9'), held_outside: 'S-9', open_questions: 1, outside_blockers: [{ key: 'S-9', category: 'new', assignee: null }] },
    'S-4': { state: 'failed', lane: 'A' },
    'S-5': held('S-1'),
    // Requeued for more work after it merged here, then stopped: repo B's earlier merge is not this round's.
    'S-6': { state: 'failed', lane: 'A', merged_at: minsAgo(20) },
    // DS-1109 AC5: its PR here (#55) still open beside the one merged in another repo.
    'S-7': { state: 'failed', lane: 'A', draft_pr: 55 },
  } });
  // GitHub knows S-4's merged PR in web799 only; no repo's queue records it.
  const reads = { ...STUB, merged: (slug, key) => (slug === 'acme__web799' && key === 'S-4' ? { pr: 77, mergedAt: minsAgo(30) } : null) };
  const zen = () => Object.fromEntries(N.collect({ word: 'zen799', reads }).items.map((i) => [i.t.key, i]));
  const items = zen();
  const first = (i) => `${i?.kind} | ${i?.actions[0][0]} | ${i?.actions[0][1]}`;
  t('DS-799 AC1 a stopped ticket whose PR merged in another repo recommends done, naming that PR', first(items['S-1']),
    'stopped | done | its PR #3324 merged in acme/web799: done records it done here from that PR, and the tickets held behind it can start');
  t('DS-799 AC1 its other actions stay on offer, none of them recommended', items['S-1']?.actions.slice(1).map((a) => `${a[0]}:${a[1] ?? ''}`).join(), 'requeue:,not-now:');
  t('DS-799 AC1 a PR found only on GitHub is named the same way', first(items['S-4']),
    'stopped | done | its PR #77 merged in acme/web799: done records it done here from that PR, and the tickets held behind it can start');
  t('DS-799 AC3 a ticket held outside its batch whose PR merged in another repo recommends done', `${first(items['S-3'])} | ${items['S-3']?.actions.map((a) => a[0]).join()}`,
    'held | done | its PR #3117 merged in acme/web799: done records it done here from that PR, and the tickets held behind it can start | done,admit,answer,not-now');
  t('DS-799 AC4 a stopped ticket whose PR in another repo is unmerged offers no done', items['S-2']?.actions.map((a) => a[0]).includes('done'), false);
  t('DS-799 AC4 a merge in another repo before this ticket\'s own merge here offers no done', items['S-6']?.actions.map((a) => a[0]).includes('done'), false);
  const issueReads ={ ...STUB, merged: () => ({ pr: 21, mergedAt: minsAgo(30) }) };
  const mine = N.collect({ word: 'mine799', reads: issueReads }).items.find((i) => i.t.key === 'issue-3');
  t('DS-799 AC4 an issue key merged in another repo is that repo\'s own issue, so offers no done', `${mine?.kind} ${mine?.actions.map((a) => a[0]).includes('done')}`, 'stopped false');

  const zq = () => queueOf('zen799').tickets;
  const d1 = N.record({ word: 'zen799', ticket: 'S-1', action: 'done', reads });
  const s1 = zq()['S-1'];
  t('DS-799 AC2 done records it done in repo A with repo B\'s PR', `${d1.ok} ${s1.state} ${s1.result.pr} ${/PR #3324 merged in acme\/web799/.test(s1.result.summary)}`, 'true done 3324 true');
  t('DS-799 AC2 its PR reads merged, as the pass reads it, so no pass reads #3324 as one of repo A\'s PRs',
    `${prStatusOf(s1)?.state} ${s1.pr_status.pr === s1.result.pr} ${Date.parse(s1.merged_at) === Date.parse(queueOf('web799').tickets['S-1'].merged_at)}`, 'MERGED true true');
  t('DS-799 AC2 it is off the list', zen()['S-1'], undefined);
  t('DS-899 AC3 the merge it records names needs-you as the recorder, and the PR', `${s1.merge?.by} ${s1.merge?.pr} ${Date.parse(s1.merge?.at) === Date.parse(s1.merged_at)}`, 'needs-you 3324 true');
  const d3 = N.record({ word: 'zen799', ticket: 'S-3', action: 'done', reads });
  t('DS-799 AC3 done on the held item records it as in AC2', `${d3.ok} ${zq()['S-3'].state} ${zq()['S-3'].result.pr} ${prStatusOf(zq()['S-3'])?.state} ${!!zq()['S-3'].merged_at}`, 'true done 3117 MERGED true');
  const d4 = N.record({ word: 'zen799', ticket: 'S-4', action: 'done', reads });
  t('DS-799 AC2 a PR found on GitHub is recorded the same way', `${d4.ok} ${zq()['S-4'].result.pr} ${prStatusOf(zq()['S-4'])?.state}`, 'true 77 MERGED');
  const d2 = N.record({ word: 'zen799', ticket: 'S-2', action: 'done', reads });
  t('DS-799 AC4 done on a stopped ticket with no merged PR anywhere is refused, naming its actions', `${d2.ok} ${/done is not an action for a stopped item \(requeue, not-now/.test(d2.line)} ${zq()['S-2'].state}`, 'false true failed');
  // DS-1109 AC5: one with a PR of this repo still open is refused, naming that PR, though another repo's merged.
  const open55 = { ...reads, merged: (slug, key) => (slug === 'acme__web799' && key === 'S-7' ? { pr: 78, mergedAt: minsAgo(30) } : null), pr: (r, n) => (n === 55 ? { v: { state: 'OPEN' }, err: '' } : STUB.pr(r, n)) };
  t('DS-1109 AC5 its item still offers done', zen()['S-7'] ? 'listed' : 'missing', 'listed');
  const d7 = N.record({ word: 'zen799', ticket: 'S-7', action: 'done', reads: open55 });
  t('DS-1109 AC5 done on a ticket whose PR here is still open is refused, naming the PR', `${d7.ok} ${/S-7 is not recorded done: its PR #55 is still open/.test(d7.line)} ${zq()['S-7'].state}`, 'false true failed');
}

// ---- an action a session hands the person is recorded with `ask`, and listed until done
{
  put('ask811', { port: 4811 });
  const asks = () => N.collect({ word: 'ask811' }).items.filter((i) => i.kind === 'ask');
  const a1 = cli('ask', 'ask811', 'File the follow-up issue drafted in the handoff', ...CONTRACT);
  t('#811 ask records it and says so', `${a1.code} ${a1.out.trim()}`, '0 ask811 ask:1: recorded; /desk-needs-you and desk-q list it until you say done.');
  here('ask', 'ask811', 'File the follow-up issue drafted in the handoff', ...CONTRACT);
  here('ask', 'ask811', 'Merge PR #12 once its checks are green', ...CONTRACT);
  const items = asks();
  t('#811 a repo with no batch lists each ask once, as its own item', items.map((i) => `${i.t.key}|${i.need}|${i.actions.map((a) => a[0]).join()}`).join(' ; '),
    `ask:1|File the follow-up issue drafted in the handoff${TOLD}|answer,done,not-now ; ask:2|Merge PR #12 once its checks are green${TOLD}|answer,done,not-now`);
  // DS-1131: an ask states what is blocked, why it needs the person, the recommendation and what desk
  // does if they are silent; one missing any is refused, naming each missing field.
  const bare = cli('ask', 'ask811', 'Rotate the deploy key', '--blocked', 'the deploy');
  t('DS-1131 AC1 an ask missing fields is refused, naming each one and its flag, and nothing is recorded',
    `${bare.code} ${bare.out.trim().startsWith('refused: it does not say why it needs you, the recommendation and what desk does if you are silent (--why, --recommendation and --if-silent), so nothing was recorded: needs-you.mjs ask ')} ${asks().length}`, '11 true 2');
  t('DS-1131 AC1 an ask with none of them names all four', /^refused: it does not say what is blocked, why it needs you, the recommendation and what desk does if you are silent /.test(cli('ask', 'ask811', 'Rotate the deploy key').out), true);
  const rev = cli('ask', 'ask811', 'Write the launch email copy', '--blocked', 'the launch email', '--why', 'the copy is yours to write', '--recommendation', 'write it before Friday', '--reversible');
  const revItem = asks().find((i) => i.need.startsWith('Write the launch email copy'));
  t('DS-1131 AC2 a reversible blocker with no if-silent line is recorded, and says desk builds without it',
    `${rev.code} ${revItem?.need.endsWith('If you are silent: build now without it, and wire it in when you answer.')} ${revItem?.contract.if_silent}`, '0 true build now without it, and wire it in when you answer');
  N.record({ word: 'ask811', ticket: revItem?.t.key, action: 'done' });
  // DS-1521 AC3: answer records the person's words for the session that asked, and the ask leaves the list.
  here('ask', 'ask811', 'Say which region the bucket lives in', ...CONTRACT);
  const regionAsk = asks().find((i) => i.need.startsWith('Say which region'));
  const noWords = N.record({ word: 'ask811', ticket: regionAsk?.t.key, action: 'answer' });
  const said1521 = N.record({ word: 'ask811', ticket: regionAsk?.t.key, action: 'answer', text: 'eu-west-2' });
  const { answerOf } = await import('../desk/bin/asks.mjs');
  const kept = answerOf(loadRepos(Date.now(), 'ask811').find((r) => r.slug === 'acme__ask811' && r.batch == null).stateDir, regionAsk?.id);
  t('DS-1521 AC3 answer records the words for the session that asked, read back from the asks file, and refuses none',
    `${noWords.ok} ${said1521.ok} ${said1521.line.endsWith('recorded as your answer; the session that asked reads it (needs-you.mjs ask-status), and it is off your list.')} ${kept?.chose} ${asks().some((i) => i.t.key === regionAsk?.t.key)}`, 'false true true eu-west-2 false');
  {
    // An ask desk's own callers record (asks.mjs addAsk, no contract) is listed all the same, and the
    // list names each field it leaves out.
    const { addAsk } = await import('../desk/bin/asks.mjs');
    const st = loadRepos(Date.now(), 'ask811').find((r) => r.slug === 'acme__ask811' && r.batch == null);
    const { id } = addAsk(st.stateDir, 'Rotate the gate reviewer key', Date.now());
    const line = here('list', 'ask811').out.split('\n').find((l) => l.startsWith(`ask811 ask:${id} `)) ?? '';
    t('DS-1131 AC1 an ask recorded without its contract is listed, naming each field it leaves out',
      `${line.includes('Rotate the gate reviewer key (it does not say what is blocked, why it needs you, the recommendation and what desk does if you are silent)')} ${asks().find((i) => i.t.key === `ask:${id}`)?.contract.missing.join()}`, 'true blocked,why_you,recommendation,if_silent');
    t('DS-1131 AC1 negative control: an ask recorded with all four names nothing missing', here('list', 'ask811').out.includes('File the follow-up issue drafted in the handoff Blocked: the release. Why you: only you hold the account. Recommended: do it today. If you are silent: the release waits. |'), true);
    N.record({ word: 'ask811', ticket: `ask:${id}`, action: 'done' });
  }
  t('#811 the list shows it', here('list', 'ask811').out.split('\n').filter((l) => l.startsWith('ask811 ask:')).length, 2);
  const standing = loadRepos(Date.now(), 'ask811').find((r) => r.slug === 'acme__ask811' && r.batch == null);
  t('#811 desk-q counts both', N.needsCount(standing).shown, 2);
  const askScreen = strip(repoScreen(standing));
  t('DS-934 with no batch, the repo Queue has a row for each ask, not "Nothing to show"',
    `${/Needs you · 2\b/.test(askScreen)} ${/ask:1 +◆ needs you +(\d+[dhm]( \d+[hm])? +)?File the follow-up issue/.test(askScreen)} ${/ask:2 +◆ needs you +(\d+[dhm]( \d+[hm])? +)?Merge PR #12/.test(askScreen)} ${askScreen.includes('Nothing to show')}`, 'true true true false');
  const { shownRepos } = await import('../desk/bin/desk-q.mjs');
  t('#811 desk-q shows a repo whose only items are asks', shownRepos(loadRepos(Date.now()), false).some((r) => r.slug === 'acme__ask811'), true);
  t('#811 left counts them', here('left', 'ask811').out.split('\n')[0], 'desk-q counts 2 items needing you in ask811.');
  const off = N.record({ word: 'ask811', ticket: 'ask:2', action: 'not-now' });
  t('#811 not-now puts one off', `${off.ok} ${asks().map((i) => i.t.key).join()}`, 'true ask:1');
  // issue-1419: a put-off ask is listed under Put off, its time in WAITING and STARTS empty, until it is dropped.
  const offScreen = strip(repoScreen(standing));
  t('issue-1419 AC2 a put-off ask sits under Put off, its time in WAITING, and STARTS holds no time',
    `${/Put off · 1\b/.test(offScreen)} ${/TICKET +STATE +WAITING +WHAT IT NEEDS +STARTS/.test(offScreen)} ${/ask:2 .* \d+m +Merge PR #12 .* — +— +a session asked you$/m.test(offScreen)} ${/ for \d/.test(offScreen)}`, 'true true true false');
  const dropped = N.record({ word: 'ask811', ticket: 'ask:2', action: 'drop' });
  t('issue-1419 AC3 drop on a put-off ask takes it, and it leaves Put off',
    `${dropped.ok} ${/^ask811 ask:2: dropped \(.*not-now\.jsonl\), so it leaves Put off and is not listed again until it changes\.$/.test(dropped.line)} ${N.needsCount(standing).offItems.length} ${N.collect({ word: 'ask811' }).putOff} ${/Put off/.test(strip(repoScreen(standing)))}`, 'true true 0 0 false');
  t('issue-1419 AC3 a dropped item is not listed again while it stands, and a second drop finds nothing',
    `${asks().map((i) => i.t.key).join()} ${N.record({ word: 'ask811', ticket: 'ask:2', action: 'drop' }).ok}`, 'ask:1 false');
  t('issue-1419 drop is still refused on an item that is not put off', N.record({ word: 'ask811', ticket: 'ask:1', action: 'drop' }).ok, false);
  const done = N.record({ word: 'ask811', ticket: 'ask:1', action: 'done' });
  t('#811 done takes it off the list', `${done.ok} ${done.line} ${asks().length}`, 'true ask811 ask:1: done, so it is off your list. 0');
  t('#811 an empty ask is refused', cli('ask', 'ask811', '  ').code, 11);
  // #1366: a choice offers each option, recommended first, says when it applies by itself, and keeps the answer.
  const c1 = cli('ask', 'ask811', 'Merge PR #12 now, or hold it for the release?', '--options', 'merge|hold', '--recommend', 'hold', '--apply-by', '2099-01-01T17:00:00Z', '--blocked', 'PR #12', '--why', 'the release date is yours', '--if-silent', 'desk holds it');
  const cid = /ask:(\d+)/.exec(c1.out)?.[1];
  t('#1366 a choice is recorded, saying what to choose and when its recommendation applies', `${c1.code} ${c1.out.includes('until you choose (merge, hold)')} ${/it applies hold at .* unless you choose\.$/.test(c1.out.trim())}`, '0 true true');
  const ci = asks().find((i) => i.t.key === `ask:${cid}`);
  t('#1366 its item offers each option, the recommended one first, then done and not-now', ci.actions.map((a) => a[0]).join(), 'hold,merge,done,not-now');
  // DS-1521 fix try 2: free text is never recorded as a choice ask's option, which its readers map to one.
  const freeText = N.record({ word: 'ask811', ticket: `ask:${cid}`, action: 'answer', text: 'whatever you think' });
  t('DS-1521 answer on a choice ask is refused and the ask stays open', `${freeText.ok} ${asks().some((i) => i.t.key === `ask:${cid}`)}`, 'false true');
  t('#1366 and its need says when it applies', /^Merge PR #12 now, or hold it for the release\? \(applies hold at .* unless you choose\) Blocked: PR #12\. Why you: the release date is yours\. Recommended: hold\. If you are silent: desk holds it\.$/.test(ci.need), true);
  t('#1366 before anyone chooses, ask-status says it is open and when it applies', /^ask811 ask:\d+: open; it applies hold at /.test(cli('ask-status', 'ask811', cid).out), true);
  const chose = N.record({ word: 'ask811', ticket: `ask:${cid}`, action: 'merge' });
  t('#1366 choosing an option records it and takes the item off the list', `${chose.ok} ${asks().some((i) => i.t.key === `ask:${cid}`)}`, 'true false');
  t('#1366 the session that asked reads the choice', /^ask811 ask:\d+: merge, chosen by the person at /.test(cli('ask-status', 'ask811', cid).out), true);
  {
    const { addAsk: add, answerAsk: answer } = await import('../desk/bin/asks.mjs');
    const d = add(standing.stateDir, 'Squash the branch, or keep its commits?', Date.parse('2026-11-24T10:00:00Z'), { choice: { options: ['squash', 'keep'], recommended: 'squash', apply_by: '2026-11-24T17:00:00.000Z' } }).ask;
    answer(standing.stateDir, d.id, { chose: 'squash', by: 'default', at: Date.parse('2026-11-24T17:00:05Z'), due: true });
    t('#1366 a default nobody overrode reads as applied by default', /: squash, chosen by default, nobody having chosen,/.test(cli('ask-status', 'ask811', d.id).out), true);
    writeFileSync(join(standing.stateDir, 'decisions.jsonl'), `${JSON.stringify({ id: 'o1', override_of: 'x1', at: '2026-11-24T18:00:00.000Z', ticket: `ask:${d.id}`, was: 'squash', chose: 'keep', by: 'person' })}\n`, { flag: 'a' });
    t('#1366 the person overriding it from the check-in digest is what ask-status reports', cli('ask-status', 'ask811', d.id).out.trim(), `ask811 ask:${d.id}: keep, chosen by the person at 2026-11-24T18:00:00.000Z, overriding squash, which desk applied by default at 2026-11-24T17:00:05.000Z`);
  }
  {
    // A key alert as a pass asks it, with its exposure line.
    const { addAsk: add, answerOf: answerFor } = await import('../desk/bin/asks.mjs');
    const { addExposure, exposureLog } = await import('../desk/bin/pass/key-scan.mjs');
    const alert = (key) => {
      const { id } = add(standing.stateDir, `Security: worker session s-${key} (${key}) has a key in its transcript, starting "sk-".`, Date.now(), { kind: 'security', choice: { options: ['real-key', 'false-alarm'] } });
      addExposure(standing.stateDir, { at: new Date().toISOString(), key, session: `s-${key}`, prefixes: ['sk-'], committed: false, ask: id });
      return id;
    };
    const kept = () => readFileSync(exposureLog(standing.stateDir), 'utf8').trim().split('\n').map((l) => JSON.parse(l).answer?.chose ?? null).join();
    const [x, y] = [alert('X-1'), alert('X-2')];
    t('DS-2002 a key alert\'s item offers both answers and recommends neither', asks().find((i) => i.t.key === `ask:${x}`)?.actions.map((a) => a[0]).join(), 'real-key,false-alarm,done,not-now');
    const answered = cli('record', 'ask811', `ask:${x}`, 'false-alarm');
    t('DS-2002 AC1 record keeps the person\'s false alarm on its line', `${answered.code} ${answered.out.includes('The phase gate leaves this alert out.')} ${kept()}`, '0 true false-alarm,');
    const taken = cli('record', 'ask811', `ask:${y}`, 'false-alarm', '--by', 'decider');
    t('DS-2002 AC5 the decider\'s is its own, on the ask and in ask-status, and not kept on the line',
      `${taken.code} ${answerFor(standing.stateDir, y)?.by} ${/false-alarm, chosen by desk's decider at /.test(cli('ask-status', 'ask811', y).out)} ${kept()}`, '0 decider true false-alarm,');
    const mark = cli('false-alarm', 'ask811', y);
    t('DS-2002 AC6 false-alarm marks an answered alert by its number, and refuses one that is none', `${mark.code} ${kept()} ${cli('false-alarm', 'ask811', 9999).code} ${cli('false-alarm', 'ask811').code}`, '0 false-alarm,false-alarm 11 11');
  }
  const money = cli('ask', 'ask811', 'Upgrade the CI plan to the paid tier?', '--options', 'upgrade|stay', '--recommend', 'upgrade', ...CONTRACT);
  t('#1366 a recommendation that spends money never applies by itself, and says so', money.out.includes('it never applies by itself: it is a money call'), true);
  t('#1366 a choice needs two one-word options, and a recommendation among them', `${cli('ask', 'ask811', 'x', '--options', 'merge', ...CONTRACT).code} ${cli('ask', 'ask811', 'x', '--options', 'merge|two words', ...CONTRACT).code} ${cli('ask', 'ask811', 'x', '--options', 'merge|hold', '--recommend', 'ship', ...CONTRACT).code}`, '11 11 11');
  cli('ask', 'ask811', 'Reject the vendor build, or keep it?', '--options', 'reject|keep', ...CONTRACT);
  const rk = N.listItems({ word: 'ask811', reads: null }).items.find((i) => i.question?.startsWith('Reject the vendor build'));
  t('DS-727 an ask whose options are named like ticket actions needs no text with any of them', rk?.actions.map((a) => `${a.action}=${a.needs_text}`).join(), 'reject=false,keep=false,done=false,not-now=false');
  const a3 = cli('ask', 'ask811', 'Say whether to admit F-8', '--until', 'F-8, G-9', ...CONTRACT);
  t('a plain ask\'s answer needs text', N.listItems({ word: 'ask811', reads: null }).items.find((i) => i.question?.startsWith('Say whether to admit F-8'))?.actions.map((a) => `${a.action}=${a.needs_text}`).join(), 'answer=true,done=false,not-now=false');
  t('#1341 ask --until records the tickets it waits on, and says a pass drops it once they finish',
    `${a3.code} ${a3.out.includes('or a pass finds F-8, G-9 merged or done')} ${JSON.stringify(JSON.parse(readFileSync(join(standing.stateDir, 'asks.json'), 'utf8')).asks.find((a) => a.text === 'Say whether to admit F-8')?.until)}`,
    '0 true ["F-8","G-9"]');
  t('#1341 ask --until refuses a value that is not ticket keys', cli('ask', 'ask811', 'Merge it', '--until', 'F-8;rm', ...CONTRACT).code, 11);
  // #1380: a gate-reviewer-down ask keeps its id and its not-now while the outage is the same one.
  {
    const GR = await import('../desk/bin/gate-reviewer.mjs');
    const { addAsk: add, readAsks } = await import('../desk/bin/asks.mjs');
    const { addPutOff, putOffEntry } = await import('../desk/bin/not-now.mjs');
    const at = (min) => Date.parse('2026-11-24T10:00:00Z') + min * 60000, iso = (min) => new Date(at(min)).toISOString();
    const bot = 'agent-pullbot', w = (pr) => ({ login: bot, pr, head: `h${pr}`, line: `PR #${pr} waits` });
    const S = standing.stateDir;
    GR.writeRecord(S, { reviewers: { [bot]: { last: iso(0), lags: [5, 6, 7], waiting: { 3: { head: 'h3', since: iso(10) }, 4: { head: 'h4', since: iso(30) } } } } });
    GR.reviewerStep(S, { waits: [w(3), w(4)], now: at(80), repo: 'acme/ask811' });
    const first = asks().find((i) => i.need.startsWith('gate reviewer down'));
    N.record({ word: 'ask811', ticket: first.t.key, action: 'not-now' });
    GR.reviewerStep(S, { waits: [w(3), w(4), w(5)], now: at(90), repo: 'acme/ask811' });
    const kept = readAsks(S).filter((a) => a.settles === 'reviewer');
    t('#1380 AC1 refreshing the outage\'s text and waiting PRs keeps its id', `${kept.length} ${kept[0]?.id === first.id} ${kept[0]?.text.includes('(#3, #4, #5)')}`, `1 true true`);
    t('#1380 AC1 and its not-now holds: it does not come back to the list', asks().some((i) => i.need.startsWith('gate reviewer down')), false);
    // A not-now recorded while an ask's text was one of its inputs still holds once the text changes.
    const legacy = add(S, 'config drift: desk abc added a config row this repo\'s config lacks that need you: §4 Staging. Run /desk-setup', Date.now(), { settles: 'drift', rows: ['§4 Staging'] });
    addPutOff(putOffEntry({ question: `ask:${legacy.id} ask`, ticket: `ask:${legacy.id}`, cause: 'ask', subject: '', inputs: { ticket: `ask:${legacy.id}`, need: 'config drift: an older wording' } }), S);
    t('#1380 AC1 a drift ask put off under its older text stays put off', asks().some((i) => i.t.key === `ask:${legacy.id}`), false);
    // The reviewer reviews again, then goes quiet past its threshold before the next pass: a new outage.
    GR.reviewerStep(S, { seen: [{ login: bot, pr: 3, head: 'h3', reviewedAtHead: true, last: iso(95) }], waits: [w(4), w(5)], now: at(200), repo: 'acme/ask811' });
    const fresh = readAsks(S).filter((a) => a.settles === 'reviewer');
    t('#1380 AC2 an outage after the reviewer reviewed again is a fresh ask, back on the list',
      `${fresh.length} ${fresh[0]?.id !== first.id} ${asks().some((i) => i.t.key === `ask:${fresh[0]?.id}`)}`, '1 true true');
    // Its only PR's head moves mid-outage, so its wait restarts and it stops reading as down a while, with no review.
    const bot2 = 'agent-gatebot', w2 = (head) => ({ login: bot2, pr: 7, head, line: 'PR #7 waits' });
    GR.writeRecord(S, { reviewers: { [bot2]: { last: iso(0), lags: [5, 6, 7], waiting: { 7: { head: 'h7', since: iso(10) } } } } });
    GR.reviewerStep(S, { waits: [w2('h7')], now: at(80), repo: 'acme/ask811' });
    const quiet = readAsks(S).find((a) => a.login === bot2);
    t('#1380 a second reviewer\'s outage is on the list before its not-now', asks().some((i) => i.t.key === `ask:${quiet.id}`), true);
    N.record({ word: 'ask811', ticket: `ask:${quiet.id}`, action: 'not-now' });
    GR.reviewerStep(S, { waits: [w2('h7b')], now: at(90), repo: 'acme/ask811' });
    GR.reviewerStep(S, { waits: [w2('h7b')], now: at(160), repo: 'acme/ask811' });
    const still = readAsks(S).filter((a) => a.login === bot2);
    t('#1380 AC1 an outage whose wait restarts on a new head, with no review, keeps its id and its not-now',
      `${still.length} ${still[0]?.id === quiet.id} ${asks().some((i) => i.t.key === `ask:${quiet.id}`)}`, '1 true false');
  }
}

// A flow of desk's own that stopped, as the hourly promises check raises it, is a session's to look
// into: listed under For a session and claimed as a check after merge is, never counted as the person's.
{
  const { addAsk, readAsks } = await import('../desk/bin/asks.mjs');
  const { liveWatchDeps, watchTick } = await import('../desk/bin/promises.mjs');
  const { checkin } = await import('../desk/bin/digest.mjs');
  const { pickUnblock } = await import('../desk/bin/unblock-pass.mjs');
  put('flow2001', { port: 4201, beat: 1, supervised: true, tickets: { 'F-1': { state: 'triaged', lane: 'A' } } });
  put('bare2001', { port: 4202 });
  const stateOf = (name) => join(env.HOME, '.desk-autopilot', `acme__${name}`);
  const T0 = NOW - 5 * 3600e3, H = 3600e3;
  const flows = [{ id: 'm-flow', what: 'the m flow runs', source: 'docs', window: '1h', evidence: { kind: 'file', path: '<state>/m.json' } }];
  const late = { id: 'm-flow', what: 'the m flow runs', window: '1h', ticket: null, state: 'late', last: new Date(T0 - 3 * H).toISOString(), age: 3 * H, why: null, due: 'desk promises it on every machine' };
  const tick = async (name, rows, at) => watchTick(stateOf(name), { ...(await liveWatchDeps({ repoStateOf: (x) => x, permission: () => 'no' }, stateOf(name))), machineDir: null, flows, rows: () => rows }, { now: at });
  for (const name of ['flow2001', 'bare2001']) { mkdirSync(stateOf(name), { recursive: true }); await tick(name, [late], T0); }
  const row = (name = 'flow2001') => loadRepos().find((r) => r.slug === `acme__${name}` && r.batch == null);
  const counts = (name) => { const c = N.needsCount(row(name)); return `${c.shown} ${c.follows.map((f) => f.t.key).join()} ${c.checking.map((f) => `${f.t.key} ${f.item.claim.session}`).join()}`; };
  const text = here('list', 'flow2001').out.trim().split('\n');
  t('DS-2001 AC1 the stopped flow is listed under For a session, with nothing needing the person',
    `${text[0]} | ${text[1]} | ${/^flow2001 ask:1 ask \S+ \| desk's promised flow m-flow has stopped .*config §3 desk-file-findings is "no".* \| 1\. done \(.*\) \| 2\. not-now/.test(text[2])}`,
    'Nothing needs you in flow2001. | For a session: 1 stopped flow of desk\'s own to look into; claim one (claim <item> --by <session>). | true');
  t('DS-2001 AC1 desk-q leaves it out of the person\'s count too, with a batch or without', `${counts()} | ${counts('bare2001')}`, '0 ask:1  | 0 ask:1 ');
  const json = N.listItems({ word: 'flow2001', reads: null });
  t('DS-2001 AC1 list --json counts it for a session', `${json.count} ${json.for_session} ${json.items.map((i) => `${i.key} ${i.who} ${i.for_session}`).join()}`, '0 1 ask:1 agent true');
  const screens = () => ['flow2001', 'bare2001'].map((n) => strip(repoScreen(row(n))));
  t('DS-2001 AC1 its Queue row is under For a session, with a batch or without',
    screens().map((x) => `${/For a session · 1\b/.test(x)} ${/ask:1 +▹ check .*desk's promised flow m-flow/.test(x)} ${/a desk flow stopped/.test(x)} ${/Needs you ·/.test(x)}`).join(' | '), 'true true true false | true true true false');
  t('DS-2001 AC1 the idle push never puts it to the person', pickUnblock(N.collect({ word: 'flow2001' }).items, 'acme__flow2001', NOW), null);
  const sent = await checkin({ times: ['00:00'], now: new Date(NOW), dir: join(T, 'digest2001'), list: [{ slug: 'acme__flow2001', batch: null, state: stateOf('flow2001'), queue: join(env.DESK_HOME, 'repos', 'acme__flow2001', 'queue.json') }],
    bin: BIN, self: 'acme__flow2001', promote: () => null, checkJira: () => null });
  t('DS-2001 AC6 the check-in digest has no question about it, nor any mention', `${sent.status} ${sent.questions} ${readFileSync(sent.page, 'utf8').includes('m-flow')}`, 'sent 0 false');

  const other = addAsk(stateOf('flow2001'), 'Rotate the gate reviewer key', NOW - H).id;
  t('DS-2001 AC5 any other recorded ask is still the person\'s, beside it', `${counts()} ${N.collect({ word: 'flow2001' }).items.filter((i) => !N.forSession(i)).map((i) => i.t.key).join()}`, `1 ask:1  ask:${other}`);
  t('DS-2001 AC5 and a session cannot claim it', N.claim({ word: 'flow2001', item: `ask:${other}`, session: 'sess-2001' }).ok, false);

  const TR = join(env.HOME, '.claude', 'projects', '-x', 'sess-2001.jsonl');
  mkdirSync(dirname(TR), { recursive: true });
  writeFileSync(TR, '{}\n');
  const claimed = ['flow2001', 'bare2001'].map((n) => N.claim({ word: n, item: 'ask:1', session: 'sess-2001' }));
  t('DS-2001 AC2 a session claims it', claimed.map((x) => `${x.ok} ${/ask:1: claimed by session sess-2001\./.test(x.line)}`).join(), 'true true,true true');
  t('DS-2001 AC2 the list names the session on it, and lists it to nobody else',
    `${/Checking \(sess-2001\): ask:1, a stopped flow that session took on\./.test(here('list', 'flow2001').out)} ${N.collect({ word: 'flow2001' }).items.some((i) => i.t.key === 'ask:1')} ${counts()}`, `true false 1  ask:1 sess-2001`);
  t('DS-2001 AC2 its Queue row says who is on it', screens().map((x) => /checking \(sess-2001\) · desk's promised flow/.test(x)).join(), 'true,true');
  t('DS-2001 AC2 claimed, list --item and list --json give it whole',
    `${here('claimed', 'bare2001', '--by', 'sess-2001').out.includes('desk\'s promised flow m-flow')} ${here('list', '--no-settle', '--item', 'ask:1', 'flow2001').out.includes('claimed by session sess-2001')} ${N.listItems({ word: 'flow2001', reads: null }).checking.map((i) => `${i.key} ${i.session}`).join()}`, 'true true ask:1 sess-2001');
  // A claim over 7 days old, its session still active, leaves it a session's: never the person's.
  NN.addClaim({ item: 'ask:1', session: 'sess-2001', at: minsAgo(8 * 1440) }, stateOf('bare2001'));
  t('DS-2001 AC1 AC2 a claim past 7 days ends, and it is for a session again', counts('bare2001'), '0 ask:1 ');

  // AC4: its evidence back, the hourly check clears it, claimed (flow2001) or not (bare2001).
  for (const name of ['flow2001', 'bare2001']) await tick(name, [{ ...late, state: 'ok', last: new Date(T0 + H).toISOString(), age: 0 }], T0 + 2 * H);
  t('DS-2001 AC4 once the flow runs again it is cleared, claimed or not',
    `${['flow2001', 'bare2001'].map((n) => readAsks(stateOf(n)).filter((a) => a.settles === 'promise').length).join()} ${counts()} ${counts('bare2001')}`, '0,0 1   0  ');
}

// DS-796: a done blocker whose merge is recorded, with no PR, is through, so a ticket held behind it and
// an open one waits on the open one; a done blocker with neither a merge nor a PR still needs the person.
{
  const { holdOf } = await import('../desk/bin/desk-q.mjs');
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge` } });
  put('th796', { port: 5796, beat: 1, supervised: true, tickets: {
    'M-1': { state: 'done', lane: 'A', merged_at: minsAgo(60), result: { summary: 'shipped outside its worker: done in Jira with no PR' } },
    'M-2': { state: 'done', lane: 'A', result: { pr: 72 }, pr_status: { pr: 72, state: 'OPEN', isDraft: false, checks: [] } },
    'M-3': { state: 'done', lane: 'A', result: {} },
    'H-1': held('M-1|M-2'),
    'H-2': held('M-3'),
  } });
  const items = N.collect({ word: 'th796' }).items;
  const q796 = queueOf('th796');
  t('DS-796 AC3 desk-q: held behind a merged blocker with no PR and an open one, it waits on the open one', `${holdOf(q796, q796.tickets['H-1']).k} ${holdOf(q796, q796.tickets['H-1']).text.startsWith('behind #72')}`, 'waiting true');
  t('DS-796 AC3 needs-you list: no "finished with no PR" item for the merged blocker', items.some((i) => i.t.key === 'nopr:M-1' || (/M-1 finished with no PR/.test(i.need ?? ''))), false);
  t('DS-796 AC3 needs-you list (the CLI) says no blocker finished with no PR for it', /M-1 finished with no PR/.test(cli('list', 'th796').out), false);
  t('DS-796 AC4 a done blocker with neither a merge nor a PR still needs you', items.find((i) => i.t.key === 'nopr:M-3')?.waiting.join(), 'H-2');
  // The shared predicate, as desk-q reads it (the last pass's pr_status) and as the pass does (GitHub read now).
  const { blockerThrough } = await import('../desk/bin/batch-state.mjs');
  const gh = (s) => () => s;
  t('DS-796 blockerThrough: merged, recorded or read', [
    blockerThrough(q796.tickets['M-1']), blockerThrough(q796.tickets['M-1'], gh(null)),
    blockerThrough({ state: 'done', result: { pr: 5 } }), blockerThrough({ state: 'done', result: { pr: 5 } }, gh('MERGED')),
  ].join(), 'true,true,true,true');
  t('DS-796 blockerThrough: not done, no PR and no merge, open, closed, or unread by the pass', [
    blockerThrough({ state: 'triaged', merged_at: minsAgo(5) }), blockerThrough(q796.tickets['M-3']), blockerThrough(q796.tickets['M-2']),
    blockerThrough({ state: 'done', result: { pr: 5 }, pr_status: { pr: 5, state: 'CLOSED' } }), blockerThrough({ state: 'done', result: { pr: 5 } }, gh(null)), blockerThrough(undefined),
  ].join(), 'false,false,false,false,false,false');
  // Requeued after its first PR merged: merged_at stays, and its new PR is still open, so what is held
  // behind it waits on that PR, as the pass reads it (GitHub) and as desk-q does (the kept status).
  const requeued = { state: 'done', merged_at: minsAgo(600), result: { pr: 11 }, pr_status: { pr: 11, state: 'OPEN' } };
  t('DS-796 blockerThrough: a requeued blocker whose new PR is open or unread is not through on its old merge', [
    blockerThrough(requeued), blockerThrough(requeued, gh('OPEN')), blockerThrough({ ...requeued, pr_status: { pr: 10, state: 'MERGED' } }, gh(null)),
  ].join(), 'false,false,false');
  t('DS-796 blockerThrough: a requeued blocker is through once its new PR merges, or was done on another repo\'s PR', [
    blockerThrough(requeued, gh('MERGED')),
    blockerThrough({ state: 'done', merged_at: minsAgo(60), result: { pr: 7 }, pr_status: { pr: 7, state: 'MERGED', url: 'https://github.com/other/repo/pull/7' } }, gh('OPEN')),
  ].join(), 'true,true');
  t('DS-796 blockerThrough: a requeued blocker whose new PR closed unmerged is not through on its old merge', [
    blockerThrough(requeued, gh('CLOSED')), blockerThrough({ ...requeued, pr_status: { pr: 11, state: 'CLOSED' } }),
  ].join(), 'false,false');
  // The pass's release: a ticket held behind the requeued blocker stays held while its new PR is open.
  put('rq796', { port: 5797, beat: 1, supervised: true, tickets: { 'R-1': requeued, 'H-3': held('R-1') } });
  const qrq = queueOf('rq796');
  t('DS-796 desk-q: held behind a requeued blocker whose new PR is open, it waits on that PR', `${holdOf(qrq, qrq.tickets['H-3']).k} ${holdOf(qrq, qrq.tickets['H-3']).text.startsWith('behind #11')}`, 'waiting true');
}

// DS-897: a blocker that finished with no PR is one item naming every ticket held behind it, and start
// lifts that blocker alone: a ticket also held behind another stays held behind it, one held behind it
// alone is released. A ticket's own start lifts only the blocker its hold names.
{
  const { holdOf } = await import('../desk/bin/desk-q.mjs');
  const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, added_at: minsAgo(30), park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge` } });
  put('ds897', { port: 5897, beat: 1, supervised: true, tickets: {
    'A-1': { state: 'done', lane: 'A', result: {} },
    'B-1': { state: 'triaged', lane: 'A' },
    'H-1': held('A-1'), 'H-2': held('A-1|B-1'), 'H-3': held('A-1'),
  } });
  const items = () => N.collect({ word: 'ds897' }).items;
  const nopr = () => items().filter((i) => i.t.key.startsWith('nopr:'));
  t('DS-897 AC1 one item for the blocker that finished with no PR', nopr().map((i) => `${i.t.key} ${i.kind} ${i.actions.map((a) => a[0]).join()}`).join(' | '), 'nopr:A-1 held start,not-now');
  t('DS-897 AC1 it names its three dependants', nopr()[0]?.need,
    'A-1 finished with no PR, so nothing of it lands, and 3 tickets are held behind it: H-1, H-2 and H-3. Start lifts the hold on A-1 alone, and H-1 and H-3 can start, and H-2 stays held behind B-1');
  t('DS-897 AC1 no dependant is an item of its own', items().filter((i) => /^H-/.test(i.t.key)).length, 0);
  const count = () => N.needsCount(loadRepos().find((r) => r.name === 'ds897'));
  t('DS-897 AC1 desk-q counts the blocker once, and draws its dependants as needing you', `${count().shown} ${count().rows.length} ${count().stepRows.map((x) => x.t.key).sort().join()}`, '1 0 H-1,H-2,H-3');
  const st = N.record({ word: 'ds897', ticket: 'nopr:A-1', action: 'start' });
  const q = queueOf('ds897');
  t('DS-897 start on it says what it lifted', `${st.ok} ${st.line}`, 'true ds897 nopr:A-1: hold on A-1 lifted from H-1, H-2 and H-3: H-1 is queued at the front, so the next pass can start it; H-2 stays held behind B-1; H-3 is queued at the front, so the next pass can start it.');
  t('DS-897 AC2 held behind A-1 and B-1, start against A-1 leaves it held behind B-1 alone', `${q.tickets['H-2'].state} ${q.tickets['H-2'].held_by} ${holdOf(q, q.tickets['H-2']).text}`, 'parked B-1 behind B-1');
  t('DS-897 AC3 held behind A-1 alone, start against A-1 releases it as before', ['H-1', 'H-3'].map((k) => `${q.tickets[k].state} ${q.tickets[k].held_by} ${q.tickets[k].park}`).join(' | '), 'triaged null null | triaged null null');
  t('DS-897 once lifted, the blocker is no longer an item', nopr().length, 0);
  // A ticket's own start, where its hold names one blocker, lifts that one.
  put('ds897b', { port: 5898, beat: 1, supervised: true, tickets: {
    'C-1': { state: 'done', lane: 'A', result: { pr: 41 }, pr_status: { pr: 41, state: 'CLOSED' } },
    'B-1': { state: 'triaged', lane: 'A' },
    'H-4': held('C-1|B-1'), 'H-5': held('C-1'),
  } });
  const own = N.collect({ word: 'ds897b' }).items.find((i) => i.t.key === 'H-4');
  t('DS-897 a ticket\'s own start names the one blocker it lifts', `${own?.need} · ${own?.actions[0].join(': ')}`, '#41 was closed unmerged: let it start · start: lifts its hold on C-1 alone; it stays held behind B-1');
  const s4 = N.record({ word: 'ds897b', ticket: 'H-4', action: 'start' });
  const s5 = N.record({ word: 'ds897b', ticket: 'H-5', action: 'start' });
  const qb = queueOf('ds897b');
  t('DS-897 a ticket\'s own start lifts only the blocker its hold names', `${s4.line} ${qb.tickets['H-4'].state} ${qb.tickets['H-4'].held_by}`, 'ds897b H-4: hold on C-1 lifted; H-4 stays held behind B-1. parked B-1');
  t('DS-897 one held behind that blocker alone is released as before', `${s5.ok} ${qb.tickets['H-5'].state} ${qb.tickets['H-5'].held_by}`, 'true triaged null');
  // A blocker already through (done with its merge recorded) is not a hold: start against the one that
  // finished with no PR releases the ticket, from the blocker's item and from the ticket's own.
  put('ds897c', { port: 5899, beat: 1, supervised: true, tickets: {
    'A-1': { state: 'done', lane: 'A', result: {} },
    'C-1': { state: 'done', lane: 'A', result: { pr: 42 }, pr_status: { pr: 42, state: 'CLOSED' } },
    'M-1': { state: 'done', lane: 'A', merged_at: minsAgo(60), result: {} },
    'H-6': held('A-1|M-1'), 'H-7': held('C-1|M-1'),
  } });
  const ci = N.collect({ word: 'ds897c' }).items;
  t('DS-897 behind a merged blocker too, the blocker item says it can start', ci.find((i) => i.t.key === 'nopr:A-1')?.need, 'A-1 finished with no PR, so nothing of it lands, and one ticket is held behind it: H-6. Start lifts the hold on A-1 alone, and H-6 can start');
  t('DS-897 behind a merged blocker too, the ticket\'s own start says nothing else holds it', ci.find((i) => i.t.key === 'H-7')?.actions[0][1], 'nothing else lets it start, and once you do the next pass can start it');
  const s6 = N.record({ word: 'ds897c', ticket: 'nopr:A-1', action: 'start' });
  const s7 = N.record({ word: 'ds897c', ticket: 'H-7', action: 'start' });
  const qc = queueOf('ds897c');
  t('DS-897 behind a merged blocker too, start releases it as before', ['H-6', 'H-7'].map((k) => `${qc.tickets[k].state} ${qc.tickets[k].held_by}`).join(' | '), 'triaged null | triaged null');
  t('DS-897 and says so', `${s6.ok} ${s7.ok} ${/H-6 is queued at the front/.test(s6.line)} ${/H-7 is queued at the front/.test(s7.line)}`, 'true true true true');
  // A co-blocker done on a PR the pass has not read yet still holds: start keeps the ticket held behind it.
  put('ds897e', { port: 5902, beat: 1, supervised: true, tickets: {
    'A-1': { state: 'done', lane: 'A', result: {} },
    'U-1': { state: 'done', lane: 'A', result: { pr: 43 } },
    'H-9': held('A-1|U-1'),
  } });
  const s9 = N.record({ word: 'ds897e', ticket: 'nopr:A-1', action: 'start' });
  const qe = queueOf('ds897e');
  t('DS-897 behind a PR the pass has not read, start keeps it held behind that one', `${s9.ok} ${qe.tickets['H-9'].state} ${qe.tickets['H-9'].held_by} ${/H-9 stays held behind U-1/.test(s9.line)}`, 'true parked U-1 true');
  // Behind two blockers that finished with no PR, the ticket is drawn as needing you while either
  // blocker's item is listed, so putting off one leaves it there.
  put('ds897d', { port: 5901, beat: 1, supervised: true, tickets: {
    'A-1': { state: 'done', lane: 'A', result: {} }, 'A-2': { state: 'done', lane: 'A', result: {} },
    'H-8': held('A-1|A-2'),
  } });
  const dRepo = () => loadRepos().find((r) => r.name === 'ds897d');
  t('DS-897 behind two such blockers, each is an item naming the ticket', N.collect({ word: 'ds897d' }).items.filter((i) => i.t.key.startsWith('nopr:')).map((i) => `${i.t.key} ${i.waiting.join()}`).join(' | '), 'nopr:A-1 H-8 | nopr:A-2 H-8');
  // It holds H-8, so putting it off names who owns it (DS-1112).
  N.record({ word: 'ds897d', ticket: 'nopr:A-1', action: 'not-now', text: 'Ben' });
  t('DS-897 one put off, the ticket is still drawn as needing you', `${N.needsCount(dRepo()).stepRows.map((x) => x.t.key).join()} ${N.needsCount(dRepo()).items.map((s) => s.t.key).join()}`, 'H-8 nopr:A-2');
}

// ---- #911: a session-run batch whose passes stopped, with work autopilot could move, is one item
{
  put('stall911', { port: 4911, beat: 90, tickets: { 'S-1': { state: 'triaged', lane: 'A' }, 'S-2': { state: 'running', lane: 'A', stage: '3/9' } } });
  put('stallsup911', { port: 4912, beat: 90, supervised: true, tickets: { 'U-1': { state: 'triaged', lane: 'A' } } });
  put('stallpark911', { port: 4913, beat: 90, tickets: { 'P-1': parked('A', 60, 'Which one?') } });
  put('stalllive911', { port: 4914, beat: 1, tickets: { 'L-1': { state: 'triaged', lane: 'A' } } });
  const beatAt = (name, m) => writeFileSync(join(env.HOME, '.desk-autopilot', `acme__${name}`, 'orchestrators', 'q.json'),
    JSON.stringify({ queue: join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json'), batch: `${name}-batch`, pid: 1, at: minsAgo(m) }));
  const stalled = (w) => N.collect({ word: w }).items.filter((i) => i.kind === 'stalled');
  const s = stalled('stall911');
  t('#911 one item for the batch, naming its last pass and how to resume it', s.length === 1 && s[0].t.key === 'stalled'
    && /^passes stopped in stall911, a batch a session runs, so nothing new starts or merges there: its last pass ran at \d{4}-\d\d-\d\d \d\d:\d\d UTC\. The loop lost its next tick, and the session could not re-arm it: it has taken no turn since \d{4}-\d\d-\d\d \d\d:\d\d UTC, when it was due to: resume the session, or run \/desk-autopilot in stall911$/.test(s[0].need), true);
  t('#911 its note says how long, and that its running worker carries on', s[0]?.note, 'Passes stopped 1h ago. Running workers carry on.');
  t('#911 it offers done and not-now', s[0]?.actions.map((a) => a[0]).join(), 'done,not-now');
  const standing = () => loadRepos(Date.now(), 'stall911').find((r) => r.slug === 'acme__stall911' && r.batch == null);
  t('#911 desk-q counts it', N.needsCount(standing()).shown, N.collect({ word: 'stall911' }).items.length);
  t('#911 a supervised batch is not one: its supervisor starts passes', stalled('stallsup911').length, 0);
  t('#911 nor a batch whose tickets all wait on the person', stalled('stallpark911').length, 0);
  t('#911 nor a live one', stalled('stalllive911').length, 0);
  const done = N.record({ word: 'stall911', ticket: 'stalled', action: 'done' });
  t('#911 done records nothing and says what clears it', `${done.ok} ${done.line} ${stalled('stall911').length}`, 'true stall911 stalled: noted: this item goes once a pass runs again; done records nothing. 1');
  const off = N.record({ word: 'stall911', ticket: 'stalled', action: 'not-now' });
  t('#911 not-now puts it off', `${off.ok} ${stalled('stall911').length}`, 'true 0');
  t('#911 put off where it is listed, it is put off in every scope: the whole list and desk-q\'s count', `${N.collect().items.some((i) => i.kind === 'stalled' && i.r.slug === 'acme__stall911')} ${N.needsCount(standing()).putOff}`, 'false 1');
  beatAt('stall911', 30);
  t('#911 a later stall, after a pass that ran, brings it back', stalled('stall911').length, 1);
  beatAt('stall911', 0);
  t('#911 the next pass drops it', stalled('stall911').length, 0);
}

// ---- DS-1462: a health check holding every spawn for 10 minutes, or a batch passes stopped moving, is
// one item naming the check, what desk tried and the one fix; listed in every repo's listing too.
{
  put('hold1462', { port: 4962, beat: 1, supervised: true, tickets: { 'D-1': { state: 'triaged', lane: 'A' } } });
  put('calm1462', { port: 4963, beat: 1, supervised: true, tickets: { 'C-1': { state: 'triaged', lane: 'A' } } });
  const stateOf = (name) => join(env.HOME, '.desk-autopilot', `acme__${name}`);
  // Dated from Date.now(), the collector's clock: NOW ages by however long the suite has run.
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const health = (name, mins) => writeFileSync(join(stateOf(name), 'health.json'), JSON.stringify({
    at: ago(0), failing: ['database'], holding: ['database'], since: { database: ago(mins) },
    results: { database: { ok: false, why: 'docker not found', tried: ['docker did not answer (docker not found), and Docker Desktop.exe was not found under /win/c/ to start it'] } },
    fixes: { database: 'start Docker and the container acme-pg; the queued tickets spawn on the first pass it answers' } }));
  const items = (w) => N.collect({ word: w }).items.filter((i) => i.kind === 'repo-stalled');
  health('hold1462', 5);
  t('DS-1462 AC2 held under 10 minutes: no item yet', items('hold1462').length, 0);
  health('hold1462', 12);
  const h = items('hold1462');
  t('DS-1462 AC2 held 10 minutes: one item, naming the check, what desk tried and the fix', h.length === 1
    && /^acme__hold1462: the local database health check has failed since \S+ \(docker not found\), so no new worker has started there for \d+(m|h \d+m)\. Desk tried: docker did not answer \(docker not found\), and Docker Desktop\.exe was not found under \/win\/c\/ to start it\. Fix: start Docker and the container acme-pg; the queued tickets spawn on the first pass it answers$/.test(h[0].need), true);
  t('DS-1462 AC2 its contract recommends the fix', h[0]?.recommendation, 'start Docker and the container acme-pg; the queued tickets spawn on the first pass it answers');
  t('DS-1462 AC5 another repo\'s listing names it too', N.collect().items.some((i) => i.kind === 'repo-stalled' && i.r.slug === 'acme__hold1462'), true);
  t('DS-1462 a repo with no hold has none', items('calm1462').length, 0);
  const standing = () => loadRepos(Date.now(), 'hold1462').find((r) => r.slug === 'acme__hold1462' && r.batch == null);
  t('DS-1462 desk-q counts it', N.needsCount(standing()).items.some((i) => i.item?.kind === 'repo-stalled' || i.kind === 'repo-stalled'), true);
  const done = N.record({ word: 'hold1462', ticket: 'repo-stalled', action: 'done' });
  t('DS-1462 done records nothing and says what clears it', `${done.ok} ${/goes once what stopped the batch clears/.test(done.line)} ${items('hold1462').length}`, 'true true 1');
  writeFileSync(join(stateOf('hold1462'), 'health.json'), JSON.stringify({ at: ago(0), failing: [], holding: [], results: {} }));
  t('DS-1462 once the check passes, it goes', items('hold1462').length, 0);
}

// ---- DS-1798: a stalled clean PR the driver still holds is a Needs-you root, with its own reason.
{
  const head = 'a'.repeat(40);
  put('mergestall1798', { port: 4971, beat: 1, tickets: { 'M-1': {
    state: 'done', result: { pr: 1798 },
    pr_status: { pr: 1798, state: 'OPEN', isDraft: false, mergeState: 'CLEAN', head, checks: [{ name: 'tests', conclusion: 'success' }] },
    merge_stall: { pr: 1798, head, why: 'read live it is clean and green, with its base current and a review at its head, and the merge driver still does not merge it', said: '#1798 green at aaaaaaaaa — confirming', since: Date.parse(minsAgo(240)), at: minsAgo(1) },
  } } });
  const items = () => N.collect({ word: 'mergestall1798' }).items.filter((i) => i.kind === 'merge-stall');
  t('DS-1798 AC3 the clean stalled PR is listed in Needs you with the driver\'s own reason', items().length === 1
    && items()[0].t.key === 'merge-stall:M-1' && items()[0].need.includes('#1798 green at aaaaaaaaa — confirming'), true);
  const standing = () => loadRepos(Date.now(), 'mergestall1798').find((r) => r.slug === 'acme__mergestall1798' && r.batch == null);
  t('DS-1798 AC3 desk-q counts the same Needs-you root', N.needsCount(standing()).items.some((i) => i.item?.kind === 'merge-stall' || i.kind === 'merge-stall'), true);
  const answer = (action) => N.record({ word: 'mergestall1798', ticket: 'merge-stall:M-1', action });
  const done = answer('done');
  t('DS-1798 AC3 done on it is answered as its own item\'s, and it stays until the PR moves', done.ok && done.line.includes('done records nothing') && items().length === 1, true);
  t('DS-1798 AC3 not-now puts it off', answer('not-now').ok && items().length === 0, true);
}

// ---- DS-839: a park on a write awaiting approval shows its exact text under the question.
{
  const body = 'Fixed in PR #12: the park file carries the text.\n\n* AC1 met\n(AP-1/desk-ticket)';
  const question = 'JIRA COMMENT on AP-1 awaiting approval. Not reached: the Jira comment';
  put('approve839', { port: 4839, beat: 1, supervised: true, tickets: {
    'AP-1': { state: 'parked', lane: 'A', park: { question, since: minsAgo(5), approve: { kind: 'jira-comment', target: 'AP-1', body } } },
    'AP-2': { state: 'parked', lane: 'A', park: { question: 'which colour?', since: minsAgo(5) } },
  } });
  const list = N.listText(N.collect({ word: 'approve839' })).split('\n');
  const at = list.findIndex((l) => l.startsWith('approve839 AP-1 '));
  t('DS-839 AC2 the question comes first, then the kind and target', list[at + 1], '--- AP-1 awaiting approval: jira-comment on AP-1, the exact text ---');
  t('DS-839 AC2 then the body, verbatim', list.slice(at + 2, at + 2 + body.split('\n').length).join('\n'), body);
  t('DS-839 AC2 and an end line', list[at + 2 + body.split('\n').length], '--- end of AP-1\'s text awaiting approval ---');
  const other = list.findIndex((l) => l.startsWith('approve839 AP-2 '));
  t('DS-839 a park with nothing to approve has no block under it', /awaiting approval/.test(list[other + 1] ?? ''), false);
}

// ---- DS-925: an open ci-main-red issue assigned to the person is one item, read through gh on listing
{
  put('red925', { port: 4925, beat: 1, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
  const issue = { number: 12, title: 'main is red: a CI lane on main is failing, cancelled or stale', url: 'https://github.com/acme/red925/issues/12', createdAt: minsAgo(30) };
  const reads = { ...STUB, ciRed: (r) => (r.slug === 'acme__red925' ? [issue] : []) };
  const reds = () => N.collect({ word: 'red925', reads }).items.filter((i) => i.kind === 'ci-red');
  const s = reds();
  t('DS-925 one item an issue, on the standing batch', s.map((i) => `${i.t.key} ${i.r.batch ?? 'standing'}`).join(), 'ci-red:12 standing');
  t('DS-925 its need names the issue and what to do', s[0]?.need, 'main is red in acme/red925: issue #12 (main is red: a CI lane on main is failing, cancelled or stale, https://github.com/acme/red925/issues/12) says which CI lane on main failed, was cancelled or went stale. Fix it on main, or rerun a lane that only flaked');
  t('DS-925 it offers done and not-now', s[0]?.actions.map((a) => a[0]).join(), 'done,not-now');
  writeFileSync(GH_LOG, '');
  N.needsCount(loadRepos(Date.now(), 'red925').find((r) => r.slug === 'acme__red925' && r.batch == null));
  t('DS-925 desk-q\'s count reads no gh', readFileSync(GH_LOG, 'utf8').includes('issue list'), false);
  writeFileSync(GH_LOG, '');
  N.collect({ word: 'red925', reads: { ...STUB, ciRed: N.READS.ciRed } });
  t('DS-925 listing asks gh for the open issues assigned to the person', readFileSync(GH_LOG, 'utf8').includes('issue list --repo acme/red925 --label ci-main-red --state open --assignee @me'), true);
  put('quiet925', { port: 4926 });
  const quiet = { ...STUB, ciRed: (r) => (r.slug === 'acme__quiet925' ? [{ ...issue, url: 'https://github.com/acme/quiet925/issues/12' }] : []) };
  t('DS-925 the whole list reads a quiet repo the home screen does not show', N.collect({ reads: quiet }).items.filter((i) => i.kind === 'ci-red').map((i) => `${i.r.slug} ${i.t.key}`).join(), 'acme__quiet925 ci-red:12');
  t('DS-925 no read, no item', N.collect({ word: 'red925', reads: null }).items.filter((i) => i.kind === 'ci-red').length, 0);
  const done = N.record({ word: 'red925', ticket: 'ci-red:12', action: 'done', reads });
  t('DS-925 done records nothing and says what clears it', `${done.ok} ${done.line} ${reds().length}`, 'true red925 ci-red:12: noted: this item goes once the alarm closes the issue, when every CI lane on main is green and fresh; done records nothing. 1');
  const off = N.record({ word: 'red925', ticket: 'ci-red:12', action: 'not-now', reads });
  t('DS-925 not-now puts it off', `${off.ok} ${reds().length}`, 'true 0');
}
// ---- DS-1273 AC3 AC4: with mirror reads on, the ci-main-red issues come from the mirror's list
{
  const E = await import('../desk/bin/desk-env.mjs');
  const S = await import('../desk/bin/mirror/store.mjs');
  put('mir1273', { port: 5273, beat: 1, handle: 'Ben', tickets: { 'M-1': { state: 'triaged', lane: 'A' } } });
  const root = join(T, 'mirror1273'), now = Date.now(), at = new Date(now).toISOString();
  const was = readFileSync(env.DESK_MACHINE, 'utf8');
  writeFileSync(env.DESK_MACHINE, `${was}| github-mirror-reads | \`on\` | x |\n`);
  E.forgetMachineProfile();
  process.env.DESK_MIRROR_DIR = root;
  S.writeMirror({ pid: process.pid, started_at: at, cycle_at: at, on: true }, root);
  const issue = { number: 7, title: 'main is red: a CI lane on main is failing, cancelled or stale', url: 'https://github.com/acme/mir1273/issues/7', createdAt: minsAgo(20) };
  const reds = () => N.collect({ word: 'mir1273', reads: { ...STUB, ciRed: N.READS.ciRed } }).items.filter((i) => i.kind === 'ci-red').map((i) => i.t.key).join();
  S.writeIssues('acme__mir1273', { at, login: 'ben', etag: '"e1"', list: [issue] }, root);
  writeFileSync(GH_LOG, '');
  t('DS-1273 AC3 the issues the mirror lists for the configured handle are the items, with no gh call', `${reds()} ${readFileSync(GH_LOG, 'utf8').includes('issue list')}`, 'ci-red:7 false');
  S.writeIssues('acme__mir1273', { at, login: 'someone-else', etag: '"e2"', list: [issue] }, root);
  writeFileSync(GH_LOG, '');
  t('DS-1273 AC4 a list the mirror made for another login is not taken: it is read live', `${reds()}|${readFileSync(GH_LOG, 'utf8').includes('issue list --repo acme/mir1273 --label ci-main-red --state open --assignee @me')}`, '|true');
  S.writeIssues('acme__mir1273', { at: new Date(now - 21 * 60000).toISOString(), login: 'ben', etag: '"e3"', list: [issue] }, root);
  writeFileSync(GH_LOG, '');
  reds();
  t('DS-1273 a list the mirror has not confirmed in two reconciles is read live', readFileSync(GH_LOG, 'utf8').includes('issue list'), true);
  writeFileSync(env.DESK_MACHINE, was);
  E.forgetMachineProfile();
  delete process.env.DESK_MIRROR_DIR;
}

// ---- DS-1156: other authors' approved-and-clean or conflicting PRs are one item a repo, with ages
{
  const world = (others) => put('oth1156', { port: 5156, beat: 1, handle: 'Me', rows: { 'read-others': others }, tickets: { 'O-1': { state: 'triaged', lane: 'A' } } });
  world('yes');
  const pr = (number, login, mergeStateStatus, reviewDecision, mins) => ({ number, author: { login }, createdAt: minsAgo(mins), reviewDecision, mergeStateStatus });
  let open = [pr(14, 'bob', 'DIRTY', '', 300), pr(12, 'alice', 'CLEAN', 'APPROVED', 3 * 1440), pr(15, 'me', 'DIRTY', '', 60),
    pr(16, 'carol', 'CLEAN', 'REVIEW_REQUIRED', 60), pr(17, 'dan', 'BLOCKED', 'APPROVED', 60)];
  const reads = { ...STUB, othersPrs: () => open };
  const items = () => N.collect({ word: 'oth1156', reads }).items.filter((i) => i.kind === 'others-prs');
  const s = items();
  t('DS-1156 AC1/AC2 one item lists the approved-and-clean and the conflicting PR, each with its age, and no other', s.map((i) => i.need).join(' | '),
    'other people\'s PRs in acme/oth1156 that are ready or stuck, for you to see (desk does not merge, push to or rebase them): #12 by alice, approved and clean, open 3 days; #14 by bob, in conflict with its base, open 5 hours');
  t('DS-1156 it offers done and not-now, and silence leaves them', `${s[0]?.actions.map((a) => a[0]).join()} ${s[0]?.contract.if_silent}`, 'done,not-now desk leaves them as they are');
  writeFileSync(GH_LOG, '');
  N.needsCount(loadRepos(Date.now(), 'oth1156').find((r) => r.slug === 'acme__oth1156' && r.batch == null));
  t('DS-1156 desk-q\'s count reads no gh', readFileSync(GH_LOG, 'utf8').includes('pr list'), false);
  writeFileSync(GH_LOG, '');
  N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: N.READS.othersPrs } });
  t('DS-1156 listing reads the open PRs on every base', readFileSync(GH_LOG, 'utf8').includes('pr list --repo acme/oth1156 --state open --limit 200 --json number,title,author,baseRefName,createdAt,reviewDecision,mergeStateStatus'), true);
  const done = N.record({ word: 'oth1156', ticket: 'others-prs', action: 'done', reads });
  t('DS-1156 done records nothing', `${done.ok} ${items().length}`, 'true 1');
  const off = N.record({ word: 'oth1156', ticket: 'others-prs', action: 'not-now', reads });
  const later = N.collect({ word: 'oth1156', reads, now: Date.now() + 7 * 86400e3 }).items.filter((i) => i.kind === 'others-prs').length;
  t('DS-1156 not-now holds as the PRs age', `${off.ok} ${items().length} ${later}`, 'true 0 0');
  open = [...open, pr(18, 'erin', 'DIRTY', '', 10)];
  t('DS-1156 a PR joining the list brings it back', items().length, 1);
  let asked = 0;
  world('ask');
  N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: () => { asked++; return open; } } });
  t('DS-1156 without §3 read-others yes, nothing is read', asked, 0);
  world('yes');
  const full = Array.from({ length: 200 }, (_, n) => pr(100 + n, 'zed', 'BLOCKED', 'REVIEW_REQUIRED', 60));
  t('DS-1156 a read cut at 200 PRs says so even when none of them is listed', N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: () => full } }).items.filter((i) => i.kind === 'others-prs').map((i) => ['none among those read; only 200 open PRs were read, so there may be more'].every((s) => i.need.includes(s))).join(),
    'true');
  // Dependabot PRs the merge driver tries are left out; one it only logs is listed.
  put('oth1156', { port: 5156, beat: 1, handle: 'Me', dependabot: 'patch', rows: { 'read-others': 'yes' }, tickets: { 'O-1': { state: 'triaged', lane: 'A' } } });
  const dep = (number, title, base = 'main') => ({ ...pr(number, 'app/dependabot', 'CLEAN', 'APPROVED', 60), title, baseRefName: base });
  const depOpen = [dep(21, 'Bump x from 1.2.3 to 1.2.4'), dep(22, 'Bump y from 1.2.3 to 2.0.0'), dep(23, 'Bump z from 1.2.3 to 1.3.0'), dep(24, 'Bump w from 1.2.3 to 1.2.4', 'release')];
  t('DS-1156 AC3 a Dependabot PR the row admits is left out; a major bump, a minor at patch and one on another base are listed',
    N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: () => depOpen } }).items.filter((i) => i.kind === 'others-prs').flatMap((i) => i.need.match(/#2\d(?= by)/g) ?? []).filter((x, n, a) => a.indexOf(x) === n).join(), '#22,#23,#24');
  // DS-1816: one the untended rule has the driver try, open over 7 days, is left out too; a younger one is listed.
  put('oth1156', { port: 5156, beat: 1, handle: 'Me', dependabot: 'patch', auto: 'on', rows: { 'read-others': 'yes' }, tickets: { 'O-1': { state: 'triaged', lane: 'A' } } });
  const old = (p) => ({ ...p, createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() });
  t('DS-1816 AC3 a minor Dependabot PR open over 7 days is the driver\'s where the rule is on',
    N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: () => [old(dep(25, 'Bump z from 1.2.3 to 1.3.0')), dep(26, 'Bump z from 1.2.3 to 1.3.0'), old(dep(27, 'Bump y from 1.2.3 to 2.0.0'))] } }).items.filter((i) => i.kind === 'others-prs').flatMap((i) => i.need.match(/#2\d(?= by)/g) ?? []).filter((x, n, a) => a.indexOf(x) === n).join(), '#26,#27');
  // A queue whose base differs from the default branch: the driver tries Dependabot PRs into that base.
  put('oth1156', { port: 5156, beat: 1, handle: 'Me', dependabot: 'patch', rows: { 'read-others': 'yes' }, batch: { base: 'integration' }, tickets: { 'O-1': { state: 'triaged', lane: 'A' } } });
  const baseOpen = [dep(31, 'Bump x from 1.2.3 to 1.2.4', 'integration'), dep(32, 'Bump y from 1.2.3 to 1.2.4', 'main')];
  t('DS-1156 AC3 a Dependabot PR is left out for the queue\'s base, not the default branch',
    N.collect({ word: 'oth1156', reads: { ...STUB, othersPrs: () => baseOpen } }).items.filter((i) => i.kind === 'others-prs').flatMap((i) => i.need.match(/#3\d(?= by)/g) ?? []).filter((x, n, a) => a.indexOf(x) === n).join(), '#32');
}

// ---- #756: a base red under the batch's PRs is one item, naming the checks, the PRs held and the last merges
{
  const hold = (checks, since, held = true) => ({ class: 'base red', head: 'h', merge_base: 'm', checks, cleared: [], since, held });
  const st = (pr, red, o = {}) => ({ pr, state: 'OPEN', head: 'h', checks: red.map((name) => ({ name, status: 'completed', conclusion: 'failure' })), ...o });
  const ticket = (pr, base_red, o = {}) => ({ state: 'done', result: { pr }, base_red, pr_status: st(pr, base_red?.checks ?? []), ...o });
  put('red756', { port: 4756, beat: 1, tickets: {
    'B-1': ticket(31, hold(['tests'], minsAgo(40))),
    'B-2': ticket(32, hold(['lint', 'tests'], minsAgo(20))),
    // Held on two checks, one of them green since: only the red one is named.
    'B-3': ticket(37, hold(['tests', 'typecheck'], minsAgo(10)), { pr_status: st(37, ['tests']) }),
    // Two workflows' checks of one name, the later run green: the other is still red, so it is still held.
    'B-4': ticket(38, hold(['e2e'], minsAgo(10)), { pr_status: st(38, [], { checks: [{ name: 'e2e', status: 'completed', conclusion: 'failure', runId: '5' }, { name: 'e2e', status: 'completed', conclusion: 'success', runId: '9' }] }) }),
    'M-1': { state: 'done', result: { pr: 29 }, merged_at: '2026-11-20T17:58:00.000Z' },
    'M-2': { state: 'done', result: { pr: 30 }, merged_at: '2026-11-20T18:10:00.000Z', base_red: hold(['tests'], minsAgo(90)) },
    // Records that are not holds now: a PR closed unmerged, one green at the head the hold read, one at
    // a new head, and one taking a fix try beside its base red check.
    'X-1': ticket(33, hold(['tests'], minsAgo(120)), { pr_status: st(33, ['tests'], { state: 'CLOSED' }) }),
    'X-2': ticket(34, hold(['tests'], minsAgo(120)), { pr_status: st(34, []) }),
    'X-3': ticket(35, hold(['tests'], minsAgo(120)), { pr_status: st(35, ['tests'], { head: 'h2' }) }),
    'X-4': ticket(36, hold(['tests'], minsAgo(120), false)),
  } });
  const reds = () => N.collect({ word: 'red756' }).items.filter((i) => i.kind === 'base-red');
  const s = reds();
  t('#756 one item for the base, on the standing batch', s.map((i) => `${i.t.key} ${i.r.batch ?? 'standing'}`).join(), 'base-red:default standing');
  t('#756 its need names the checks, the open PRs held and the last merges desk made, newest first', s[0]?.need,
    `the default branch is red on "e2e", "lint" and "tests", so #31 (B-1), #32 (B-2), #37 (B-3) and #38 (B-4) hold with no fix try and no worker repairs the default branch. The last merges desk made: #30 (M-2) on ${dayAndTime('2026-11-20T18:10:00.000Z')} and #29 (M-1) on ${dayAndTime('2026-11-20T17:58:00.000Z')}. Fix it on the default branch, or revert the merge that turned it red, then say done`);
  t('#756 it is aged from the earliest open hold', s[0]?.since, Date.parse(minsAgo(40)));
  t('#756 desk-q\'s count lists it', N.needsCount(loadRepos(Date.now(), 'red756').find((r) => r.slug === 'acme__red756' && r.batch == null)).items.some((i) => i.item.kind === 'base-red'), true);
  // DS-1206: the base as it reads now, per check name; one that passes there is not the base's any more.
  const base = (now) => ({ ...STUB, baseState: () => (head, name) => now[name] ?? null });
  const listed = (now) => N.collect({ word: 'red756', reads: base(now) }).items.filter((i) => i.kind === 'base-red');
  t('DS-1206 AC2 a base green on every check it names: no item', listed({ e2e: 'pass', lint: 'pass', tests: 'pass' }).length, 0);
  const part = listed({ e2e: 'pass', lint: 'pass', tests: 'fail' })[0];
  t('DS-1206 AC2 one green on some names only the others, and the PRs held on them', `${JSON.stringify(part?.checks)} ${/red on "tests", so #31 \(B-1\), #32 \(B-2\) and #37 \(B-3\) hold/.test(part?.need ?? '')}`, '["tests"] true');
  const done = N.record({ word: 'red756', ticket: 'base-red:default', action: 'done', reads: base({ tests: 'fail', e2e: 'pass' }) });
  t('DS-1206 AC3 done reads the base again and says why the item stays', `${done.ok} ${done.line}`,
    'false red756 base-red:default: the default branch was read again and the item stays: no passing run of "lint" on the default branch could be read and "tests" still fails on its latest run on the default branch. A hold clears once its check passes there; done records nothing.');
  const green = base({ e2e: 'pass', lint: 'pass', tests: 'pass' });
  const gone = N.record({ word: 'red756', ticket: 'base-red:default', action: 'done', reads: green });
  t('DS-1206 AC3 done on a base now green says it is off the list', `${gone.ok} ${/every check it named passes there/.test(gone.line)}`, 'true true');
  const counted = () => N.needsCount(loadRepos(Date.now(), 'red756').find((r) => r.slug === 'acme__red756' && r.batch == null)).items.filter((i) => i.item.kind === 'base-red').length;
  t('#756 neither done records anything: a base still red on one check lists it', `${listed({ tests: 'fail' }).length} ${counted()}`, '1 1');
  // The put-off is made on the list's narrower item, and desk-q, which reads no base, finds it too.
  // It holds the batch's PRs, so putting it off names who owns it (DS-1112).
  const off = N.record({ word: 'red756', ticket: 'base-red:default', action: 'not-now', text: 'Ben', reads: base({ tests: 'fail', e2e: 'pass', lint: 'pass' }) });
  t('#756 not-now puts it off, in the list and in desk-q\'s count', `${off.ok} ${listed({ tests: 'fail', e2e: 'pass', lint: 'pass' }).length} ${counted()}`, 'true 0 0');
  put('green756', { port: 4757, beat: 1, tickets: { 'G-1': { state: 'done', result: { pr: 40 } }, 'G-2': { state: 'done', result: { pr: 41 }, merged_at: '2026-11-20T18:00:00.000Z', base_red: hold(['tests'], minsAgo(5)) },
    'G-3': ticket(42, hold(['tests'], minsAgo(5)), { pr_status: st(42, []) }) } });
  t('#756 no PR held now, no item: a merged one, or one green at the head its hold read', N.collect({ word: 'green756' }).items.filter((i) => i.kind === 'base-red').length, 0);
  // A check the batch's promotion PR has in hand. One child's own tries are spent on it (stuck), one is a draft.
  const mid = (promotion) => {
    put('mid2014', { port: 4758, beat: 1, supervised: true, batch: { base: 'feat/x', feature: true, epic: 'E-1', promotion: { pr: 500, ...promotion } }, tickets: {
      'C-1': ticket(51, hold(['tests'], minsAgo(300)), { lane: 'A', stuck: { act: 'checks', why: 'still red after 2 fix tries: tests', lead: 'still red after 2 fix tries', checks: [{ name: 'tests' }] } }),
      'C-2': ticket(52, hold(['tests'], minsAgo(300)), { lane: 'A', pr_status: st(52, ['tests'], { isDraft: true }), undraft: { call: 'checks', why: 'its checks are not green', failing: [{ name: 'tests' }] } }),
      'C-3': ticket(53, hold(['tests'], minsAgo(300)), { lane: 'A', pr_status: st(53, ['tests', 'lint']), stuck: { act: 'checks', why: 'still red after 2 fix tries: lint', lead: 'still red after 2 fix tries', checks: [{ name: 'lint' }] } }) } });
    return N.collect({ word: 'mid2014', reads: { ...STUB, baseState: () => () => 'fail' } }).items;
  };
  const keysOf = (items) => items.map((i) => i.t.key).sort().join();
  const rec = { pr: 500, head: 'e'.repeat(40), checks: ['tests'], since: minsAgo(20) };
  t('DS-2014 control: with no repair, the base and the stuck children are listed', keysOf(mid({})), 'C-1,C-3,base-red:feat/x');
  t('DS-2014 AC4 while its repair runs or is due, only the child red on its own check is', keysOf(mid({ repair: rec })), 'C-3');
  const cannot = mid({ repair: { ...rec, held: 'the base worktree /w has uncommitted changes' } });
  t('DS-2014 a repair that cannot start leaves one item, saying why', `${keysOf(cannot)} ${/the worker due to repair feat\/x cannot start, since the base worktree \/w has uncommitted changes/.test(cannot.find((i) => i.kind === 'base-red')?.need ?? '')}`, 'C-3,base-red:feat/x true');
  const spent = mid({ red: { ...rec, tried: 2, why: 'still failing tests at eeeeeeeeeeee after 2 check tries; the last try parked: the document is 1 token over' } });
  t('DS-2014 AC5 with the tries used up, one item covers the branch and the PRs it holds', keysOf(spent), 'C-3,promotion:500');
  t('DS-2014 AC5 naming what the last try found and each PR held',
    /after 2 check tries; the last try parked: the document is 1 token over, .* It holds #51 \(C-1\), #52 \(C-2\) and #53 \(C-3\), which the pass updates from feat\/x once feat\/x passes$/.test(spent.find((i) => i.t.key === 'promotion:500')?.need ?? ''), true);
  const ungranted = mid({ red: { ...rec, tried: 0, why: 'tests fails, and config §3 standing-base-push is "no", so no worker may push a fix to the base' } });
  t('DS-2014 AC3 without the grant, the one item names the row', `${keysOf(ungranted)} ${/failing tests; tests fails, and config §3 standing-base-push is "no"/.test(ungranted.find((i) => i.t.key === 'promotion:500')?.need ?? '')}`, 'C-3,promotion:500 true');
}

// ---- DS-1514: while the base is red, a draft whose base-testing jobs fail with it is held, not the person's,
// and a draft red on a check §4 Required checks does not name is never offered §4 Advisory checks.
{
  const fails = (names) => names.map((name) => ({ name, status: 'completed', conclusion: 'failure', runId: '7' }));
  const advisory = (n, names) => ({ call: 'checks', why: `its checks are not green: ${names.map((c) => `"${c}" failed`).join('; ')}; none of them is a §4 Required check`,
    action: `list ${names.map((c) => `"${c}"`).join(', ')} under §4 Advisory checks (/desk-setup) to let #${n} through without them, or fix them on #${n}: any red check holds the draft unless that row names it` });
  const own = ['base tests / plan', 'base tests / tests'];
  // The repo's workflows: base-tests.yml's job `base tests` calls tests.yml, which main runs on its pushes,
  // so its checks run the base's own jobs; security.yml's job `security` calls scan.yml, only ever called.
  const workflows = (word) => {
    const dir = join(T, 'repos', word, '.github', 'workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tests.yml'), 'name: tests\non:\n  push:\n    branches: [main]\n  workflow_call:\njobs:\n  plan:\n    runs-on: ubuntu-latest\n  tests:\n    runs-on: ubuntu-latest\n');
    writeFileSync(join(dir, 'base-tests.yml'), 'name: base tests\non:\n  push:\njobs:\n  base:\n    name: base tests\n    uses: ./.github/workflows/tests.yml\n');
    writeFileSync(join(dir, 'security.yml'), 'name: security\non: [pull_request]\njobs:\n  security:\n    uses: ./.github/workflows/scan.yml\n');
    writeFileSync(join(dir, 'scan.yml'), 'name: scan\non: workflow_call\njobs:\n  tests:\n    runs-on: ubuntu-latest\n');
  };
  const world = (word, port, baseRed, extra = {}, driverHolds = ['tests', 'plan']) => {
    put(word, { port, beat: 1, ...(baseRed ? { batch: { base_red: { branch: 'main', check: 'tests', since: minsAgo(30) } } } : {}), tickets: {
      'D-1': { ...draftPr(91, fails(own), { ...advisory(91, own), failing: fails(own) }), base_red: { class: 'base red', head: 'h91', merge_base: 'm', checks: own, cleared: [], latest: own, since: minsAgo(20), held: true } },
      'D-2': draftPr(92, fails(own), advisory(92, own)),
      'D-3': { ...draftPr(93, fails(own), { call: 'person', why: 'it has a merge conflict with its base', action: 'resolve the conflict on #93' }), base_red: { class: 'base red', head: 'h93', merge_base: 'm', checks: own, cleared: [], since: minsAgo(20), held: true } },
      // Held on one base-testing check, and red on an independent check of its own beside it.
      'D-4': { ...draftPr(94, fails(['base tests / tests', 'lint']), { ...advisory(94, ['base tests / tests', 'lint']), failing: fails(['base tests / tests', 'lint']) }),
        base_red: { class: 'base red', head: 'h94', merge_base: 'm', checks: ['base tests / tests'], cleared: [], since: minsAgo(20), held: true } },
      // Held on one base-testing check, its status also red on checks the gate leaves out: a §4 Advisory
      // check and a once-failed check whose re-run passed. The undraft call's `failing` holds only the held one.
      'D-5': { ...draftPr(95, [...fails(['base tests / tests', 'macOS related suites', 'plan']), { name: 'plan', status: 'completed', conclusion: 'success', runId: '8' }],
        { ...advisory(95, ['base tests / tests']), failing: fails(['base tests / tests']) }),
        base_red: { class: 'base red', head: 'h95', merge_base: 'm', checks: ['base tests / tests'], cleared: [], since: minsAgo(20), held: true } },
      // Held, its checks call red on no code check (a missing required check, or a §4 State check): the person's.
      'D-6': { ...draftPr(96, fails(['base tests / tests']), { ...advisory(96, ['base tests / tests']), failing: [] }),
        base_red: { class: 'base red', head: 'h96', merge_base: 'm', checks: ['base tests / tests'], cleared: [], since: minsAgo(20), held: true } },
      // Held, its record kept before the pass kept `failing`: the person's until the next pass rewrites it.
      'D-7': { ...draftPr(97, fails(['base tests / tests']), advisory(97, ['base tests / tests'])),
        base_red: { class: 'base red', head: 'h97', merge_base: 'm', checks: ['base tests / tests'], cleared: [], since: minsAgo(20), held: true } },
      // Held, and red beside it on a §4 State check a person clears, which its undraft call records.
      'D-10': { ...draftPr(100, fails(['base tests / tests', 'PR title']), { ...advisory(100, ['base tests / tests', 'PR title']), failing: fails(['base tests / tests', 'PR title']) }),
        base_red: { class: 'base red', head: 'h100', merge_base: 'm', checks: ['base tests / tests'], cleared: [], since: minsAgo(20), held: true } },
      ...extra,
    } });
    workflows(word);
    if (baseRed) writeFileSync(join(env.HOME, '.desk-autopilot', `acme__${word}`, 'base-red.json'), JSON.stringify({ branch: 'main', since: minsAgo(30), at: minsAgo(1), checks: driverHolds.map((name) => ({ name })) }));
    return N.collect({ word, reads: { ...STUB, baseState: () => () => 'fail' } }).items;
  };
  const red = world('red1514', 4514, true);
  t('DS-1514 AC1 a draft held as BASE RED is not on needs-you', red.some((i) => i.t.key === 'D-1'), false);
  t('DS-1514 AC1 nor is a base red item, as its checks run the check the merge driver holds the base on', red.filter((i) => i.kind === 'base-red').length, 0);
  t('DS-1514 AC1 a held draft whose step is the person\'s (a conflict) is still listed', red.some((i) => i.t.key === 'D-3'), true);
  t('DS-1514 AC1 a held draft red on a check the hold does not name beside the base\'s is still listed, its own failure not hidden', red.some((i) => i.t.key === 'D-4'), true);
  t('DS-1514 AC1 a held draft whose other red checks are ones the gate leaves out (advisory, re-run green) is still held, not listed', red.some((i) => i.t.key === 'D-5'), false);
  t('DS-1514 AC1 a held draft whose checks call names no code-red check, or that has no failing record yet, is still listed', `${red.some((i) => i.t.key === 'D-6')} ${red.some((i) => i.t.key === 'D-7')}`, 'true true');
  t('DS-1567 AC5 a held draft red beside it on a check a person clears is still listed', red.some((i) => i.t.key === 'D-10'), true);
  // A PR held on `security / tests`, whose job calls none of the base's own workflows: not the check the
  // merge driver holds the base on, so the base red item names it rather than leaving it to the driver.
  const sec = world('sec1514', 4516, true, { 'D-8': { state: 'done', lane: 'A', result: { pr: 98 },
    pr_status: { pr: 98, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: 'h98', checks: fails(['security / tests']), at: minsAgo(1) },
    base_red: { class: 'base red', head: 'h98', merge_base: 'm', checks: ['security / tests'], cleared: [], since: minsAgo(20), held: true } } });
  const secItem = sec.filter((i) => i.kind === 'base-red');
  t('DS-1514 AC1 a hold on `security / tests` beside a red base is not taken for the driver\'s `tests`: one base red item names it', `${secItem.length} ${JSON.stringify(secItem[0]?.checks ?? [])}`, '1 ["security / tests"]');
  // The driver holds the base on `tests` alone, and a PR is held on `base tests / plan`: it runs the base's
  // own workflow, but a job the driver does not hold, so it is not the driver's and the item names it.
  const plan = world('plan1514', 4517, true, { 'D-9': { state: 'done', lane: 'A', result: { pr: 99 },
    pr_status: { pr: 99, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', head: 'h99', checks: fails(['base tests / plan']), at: minsAgo(1) },
    base_red: { class: 'base red', head: 'h99', merge_base: 'm', checks: ['base tests / plan'], cleared: [], since: minsAgo(20), held: true } } }, ['tests']);
  const planItem = plan.filter((i) => i.kind === 'base-red');
  t('DS-1514 AC1 with only `tests` held by the driver, a PR red on `base tests / plan` is not taken for the driver\'s: one base red item names it',
    `${planItem.length} ${JSON.stringify(planItem[0]?.checks ?? [])}`, '1 ["base tests / plan"]');
  const d2 = red.find((i) => i.t.key === 'D-2');
  t('DS-1514 AC3 while the base is red, a draft red on checks no §4 Required check names is not offered §4 Advisory checks', `${/Advisory/.test(d2?.need ?? '')} ${/or wait: main is red, so they may be red only because main is/.test(d2?.need ?? '')}`, 'false true');
  const green = world('green1514', 4515, false);
  t('DS-1514 AC3 on a green base the offer stands as before', /under §4 Advisory checks/.test(green.find((i) => i.t.key === 'D-2')?.need ?? ''), true);
  const { needText } = await import('../desk/bin/desk-q-model.mjs');
  // desk-q's row for D-2, as needs-you counts it.
  const row = (word) => {
    const r = loadRepos(Date.now(), word).find((x) => x.slug === `acme__${word}` && x.batch == null);
    const x = N.needsCount(r).rows.find((y) => y.t?.key === 'D-2');
    return x ? needText(r, x) : '';
  };
  t('DS-1514 AC3 nor does desk-q\'s needs-you row while the base is red, which it offers on a green base', `${/Advisory/.test(row('red1514'))} ${/or wait: main is red/.test(row('red1514'))} ${/Advisory/.test(row('green1514'))}`, 'false true true');
}

// ---- DS-1184 AC5: a feature base with no CI on its head is one item, while the driver's record is current
{
  const noCi = (word, port, rec) => {
    put(word, { port, beat: 1, batch: { base: 'feat/x' }, tickets: { 'N-1': { state: 'running', lane: 'A', stage: '3/9' } } });
    if (rec) writeFileSync(join(env.HOME, '.desk-autopilot', `acme__${word}`, 'base-no-ci.json'), JSON.stringify(rec));
    return N.collect({ word }).items.filter((i) => i.kind === 'base-no-ci');
  };
  const since = minsAgo(45);
  const rec = { branch: 'feat/x', sha: 'c'.repeat(40), since, checks: ['base tests / tests'], at: minsAgo(1) };
  const s = noCi('noci1184', 4184, rec);
  t('DS-1184 AC5 one item for the feature base', s.map((i) => i.t.key).join(), 'base-no-ci:feat/x');
  t('DS-1184 AC5 its need names the head, the base check and since when', s[0]?.need,
    `feat/x has no CI on its head cccccccccccc: no run of "base tests / tests" since ${dayAndTime(since)}, so the merge driver cannot tell whether it is red. Check the workflow that runs on pushes to feat/x (§4 Base checks names its check), then say done`);
  t('DS-1184 AC5 it is aged from when the head was first read', s[0]?.since, Date.parse(since));
  t('DS-1184 a stale record, one for another base, or none, is no item',
    [noCi('noci1184b', 4185, { ...rec, at: minsAgo(40) }), noCi('noci1184c', 4186, { ...rec, branch: 'feat/y' }), noCi('noci1184d', 4187, null)].map((x) => x.length).join(), '0,0,0');
  const done = N.record({ word: 'noci1184', ticket: 'base-no-ci:feat/x', action: 'done' });
  t('DS-1184 done records nothing and says what clears it', `${done.ok} ${done.line.includes('this item goes once its head has a run')} ${noCi('noci1184', 4184, rec).length}`, 'true true 1');
}

// ---- DS-1213 AC2: a self-hosted runner that takes no job is one item, with the runs queued on it
{
  const offline = (word, port, rec) => {
    put(word, { port, beat: 1, tickets: { 'V-1': { state: 'running', lane: 'A', stage: '3/9' } } });
    if (rec) writeFileSync(join(env.HOME, '.desk-autopilot', `acme__${word}`, 'offline-runners.json'), JSON.stringify(rec));
    return N.collect({ word }).items.filter((i) => i.kind === 'offline-runner');
  };
  const a = minsAgo(80), b = minsAgo(50);
  const rec = { at: minsAgo(1), runners: [{ labels: 'self-hosted, vera', since: a, runs: [
    { pr: 3968, check: 'VERA walks the preview', runId: '77', since: a }, { pr: 3970, check: 'VERA walks the preview', runId: null, since: b }] }] };
  const s = offline('vera1213', 4213, rec);
  t('DS-1213 AC2 one item for the runner, keyed by its labels', s.map((i) => i.t.key).join(), 'offline-runner:self-hosted, vera');
  const m = (x) => `${x.slice(0, 16).replace('T', ' ')}Z`;
  t('DS-1213 AC2 its need names the runner once, with the runs queued on it', s[0]?.need,
    `the self-hosted runner labelled self-hosted, vera has started none of the jobs queued on it since ${m(a)}: "VERA walks the preview" on #3968 (run 77), queued since ${m(a)} and "VERA walks the preview" on #3970, queued since ${m(b)}. Whoever runs that runner brings it back online, or the workflow stops asking for it; each of those PRs holds until then, but the red base's repair. Then say done`);
  t('DS-1213 AC2 it is aged from the earliest run queued there', s[0]?.since, Date.parse(a));
  t('DS-1213 a stale record, or none, is no item', [offline('vera1213b', 4214, { ...rec, at: minsAgo(40) }), offline('vera1213c', 4215, null)].map((x) => x.length).join(), '0,0');
  const done = N.record({ word: 'vera1213', ticket: 'offline-runner:self-hosted, vera', action: 'done' });
  t('DS-1213 done records nothing and says what clears it', `${done.ok} ${done.line.includes('this item goes once none waits on that runner')} ${offline('vera1213', 4213, rec).length}`, 'true true 1');
}

// ---- DS-2012 AC4, AC5: one item per runner, from the health check, the merge driver and the drafts
{
  const HEAD = 'a'.repeat(40), a = minsAgo(3000), b = minsAgo(50), m = (x) => `${x.slice(0, 16).replace('T', ' ')}Z`;
  const world = (word, port, { required, unread, offlineAt = minsAgo(1), offline = true, driver = false, ps = {} } = {}) => {
    put(word, { port, beat: 1, tickets: { 'V-1': { state: 'done', lane: 'A', result: { pr: 4933 }, pr_status: { pr: 4933, state: 'OPEN', isDraft: true, head: HEAD, checks: [], ...ps },
      undraft: { call: 'wait', why: 'waits', pr: 4933, sha: HEAD, offline: [{ name: 'VERA', runId: '77', labels: 'self-hosted, vera', since: b, status: 'cancelled', rerun: true }] } } } });
    const dir = join(env.HOME, '.desk-autopilot', `acme__${word}`);
    if (offline) writeFileSync(join(dir, 'runner.json'), JSON.stringify({ ok: !required, checked: offlineAt, offline_at: offlineAt, offline: [{ labels: 'self-hosted, vera', required, runner: 'vera-1 (offline)', names: ['vera-1'], since: a, unread, jobs: [{ job: 'VERA', workflow: 'CI', run: 90, prs: [4940], since: b }, { job: 'VERA', workflow: 'CI', run: 91, prs: [], since: b }] }] }));
    if (driver) writeFileSync(join(dir, 'offline-runners.json'), JSON.stringify({ at: minsAgo(1), runners: [{ labels: 'self-hosted, VERA', since: b, runs: [{ pr: 4940, check: 'VERA', runId: '90', since: b }] }] }));
    return N.collect({ word }).items;
  };
  const items = world('vera2012', 4312, { required: false, driver: true });
  t('DS-2012 AC4 AC5 one item for the runner, and none for the draft waiting on it', items.map((i) => i.t.key).join(), 'offline-runner:self-hosted, vera');
  t('DS-2012 AC4 it names the runner, since when, and each PR waiting once', items[0]?.need,
    `the self-hosted runner labelled self-hosted, vera (vera-1) has started none of the jobs queued on it since ${m(a)}: "VERA" on #4940 (run 90), queued since ${m(b)}, "VERA" on #4933 (run 77), queued since ${m(b)} and now cancelled and "VERA" (run 91), queued since ${m(b)}. Whoever runs that runner brings it back online, or the workflow stops asking for it; each of those PRs holds until then, but the red base's repair. desk re-runs each draft's ended check once the runner is online. Then say done`);
  t('DS-2012 AC4 desk-q counts it once too', N.needsCount(loadRepos().find((r) => r.slug === 'acme__vera2012')).shown, 1);
  t('DS-2012 AC4 a runner a required check needs says every merge is paused', world('vera2012b', 4313, { required: true })[0]?.need.includes('a §4 Required check needs it, so every merge in the repo is paused until then'), true);
  t('DS-2012 AC4 runs whose jobs were not read are named as ones that may wait on it', world('vera2012e', 4316, { required: true, unread: { runs: 3, prs: [4950, 4951] } })[0]?.need.includes('. 3 more waiting runs, for #4950 and #4951, may wait on it too: desk has not read their jobs. Whoever runs that runner'), true);
  t('DS-2012 AC5 the draft alone still names its runner', world('vera2012c', 4314, { offline: false }).map((i) => i.t.key).join(), 'offline-runner:self-hosted, vera');
  t('DS-2012 a health record over 30 minutes old, and a draft out of draft, name none', world('vera2012d', 4315, { offlineAt: minsAgo(40), ps: { isDraft: false } }).filter((i) => i.kind === 'offline-runner').length, 0);
}

// ---- DS-959 AC9: the end of the lease trial is one machine item, whose answer sets lease-kinds
{
  const DAY = 86_400_000;
  const dir = join(T, 'leases-trial');
  mkdirSync(dir, { recursive: true });
  const machine = join(T, 'machine-trial.md');
  // Every kind on trial: with no lease-kinds row every kind is on (DS-919), so the trial is a row.
  const onTrial = '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n| lease-kinds | `port=shadow,slot=shadow,preview-build=shadow,merge=shadow,mem=shadow` | x |\n';
  writeFileSync(machine, onTrial);
  const was = { dir: process.env.DESK_LEASE_DIR, machine: process.env.DESK_MACHINE };
  Object.assign(process.env, { DESK_LEASE_DIR: dir, DESK_MACHINE: machine });
  // The trial's clock is the latest local noon, so each clash an hour or two after its day's start
  // stays on that day whatever time the suite runs; never ahead of the real clock, which list reads.
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  if (noon.getTime() > Date.now()) noon.setDate(noon.getDate() - 1);
  const now = noon.getTime(), start = now - 8 * DAY;
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = (t) => { const d = new Date(t); return { dow: DOW[d.getDay()], d: d.getDate(), m: MON[d.getMonth()] }; };
  const [s0, s7] = [day(start), day(start + 7 * DAY)];
  const span = s0.m === s7.m ? `${s0.d} to ${s7.d} ${s7.m}` : `${s0.d} ${s0.m} to ${s7.d} ${s7.m}`;
  const on = (n) => `${day(start + n * DAY + 3600_000).dow} ${day(start + n * DAY + 3600_000).d}`;
  const refuse = (kind, t) => JSON.stringify({ at: new Date(t).toISOString(), event: 'would-refuse', kind, key: 'suite', units: 2, label: 'a', holders: [{ kind, label: 'b' }] });
  const log = (...extra) => writeFileSync(join(dir, 'leases.log.jsonl'), `${[JSON.stringify({ at: new Date(start).toISOString(), event: 'grant', kind: 'port' }),
    refuse('mem', start + 3 * DAY + 3600_000), refuse('mem', start + 5 * DAY + 3600_000), refuse('mem', start + 5 * DAY + 7200_000), ...extra].join('\n')}\n`);
  log();
  // Read with no stubs (so not N.collect, which counts any process a stubbed read starts), and kept for
  // DS-1521 AC5's recurrence check.
  const trialItems = (at = now) => { const l = NY.collect({ now: at, reads: null }).items.filter((i) => i.kind === 'lease-trial'); SEEN.push(...l); return l; };
  t('DS-959 AC9 before 7 days have passed there is no item', trialItems(start + 6 * DAY).length, 0);
  const items = trialItems();
  const i = items[0];
  t('DS-959 AC9 7 days in with every kind on trial: one machine item, listed under the first batch the home screen shows',
    `${items.length} ${i?.repoLevel} ${i?.r.slug === NY.leaseTrialHome(NY.collect({ now, reads: null }).scope)}`, '1 true true');
  // A list for one repo loads only that repo, so the home is still taken from every repo.
  const other = NY.collect({ now, reads: null }).scope.find((b) => !b.error && b.q && b.slug !== i?.r.slug);
  const inList = (word) => `${NY.collect({ word, now, reads: null }).items.some((x) => x.kind === 'lease-trial')} ${NY.listItems({ word, now, reads: null }).items.some((x) => x.kind === 'lease-trial')}`;
  t('DS-1418 a list for a repo other than its home leaves the trial out, as text and as JSON; its home\'s lists it',
    `${!!other} ${inList(other?.word)} ${inList(i?.r.word)}`, 'true false false true true');
  t('DS-959 AC9 it asks whether to turn the kinds on, for the trial\'s dates', i?.need,
    `Leases finished their 7-day trial (${span}). Turn them on, so a second session is turned away from a port, test slot, build or merge someone else holds, instead of let through?`);
  t('DS-959 AC9 it counts each kind\'s clashes over the trial, and says how a kind goes back on trial', i?.note,
    `Clashes caught: port 0, slot 0, preview-build 0, merge 0, mem 3 (${on(3)} and ${on(5)}; desk-env lease list --clashes --days 8 shows them). Any kind goes back to trial with one command: desk-env machine set lease-kinds=port=shadow,slot=on,preview-build=on,merge=on,mem=shadow`);
  t('DS-959 AC9 the recommended answer turns on the kinds with no clashes; the others turn all on or keep the trial',
    i?.actions.map(([a, why, note]) => `${a}:${why ? 'recommended' : 'other'}`).join(' '), 'on-clean:recommended on-all:other keep:other');
  t('DS-959 AC9 the recommendation names what stays on trial', i?.actions[0][1],
    'turn on the 4 with no clashes: nothing they would refuse happened all week, so turning them on blocks nothing that works today. mem stays on trial while its 3 clashes are looked at');
  const r = N.record({ word: i.r.word, ticket: 'lease-trial', action: 'on-clean', now });
  const row = readFileSync(machine, 'utf8').split('\n').find((l) => l.includes('lease-kinds')) ?? '';
  t('DS-959 AC9 answering sets lease-kinds in the machine profile', `${r.ok} ${row.includes('`port=on,slot=on,preview-build=on,merge=on,mem=shadow`')}`, 'true true');
  t('DS-959 AC9 and says what stays on trial', r.line.replace(/^\S+ lease-trial: /, ''),
    'lease-kinds is now port=on,slot=on,preview-build=on,merge=on,mem=shadow; mem stays on trial for 7 more days. To put one back on trial: desk-env machine set lease-kinds=port=shadow,slot=on,preview-build=on,merge=on,mem=shadow');
  const restarted = readFileSync(join(dir, 'leases.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  t('DS-959 AC9 the answer restarts the trial for the kind left on it, so no item until 7 more days pass',
    `${restarted.event} ${trialItems(Date.parse(restarted.at) + DAY).length} ${trialItems(Date.parse(restarted.at) + 7 * DAY + 1).length}`, 'trial 0 1');
  // Every kind clashed: keep is recommended, and the command reads as one for after a turn-on.
  // The answer above turned four kinds on in the file, and a load reads a changed profile again, so
  // this case puts every kind back on trial there first, then restores the answered row.
  const answered = readFileSync(machine, 'utf8');
  writeFileSync(machine, onTrial);
  log(...['port', 'slot', 'preview-build', 'merge'].map((k) => refuse(k, start + DAY)));
  const all = trialItems()[0];
  t('DS-959 AC9 with every kind clashed, keep is recommended and the command is for after turning them on',
    `${all?.actions.map(([a, why]) => `${a}:${why ? 'recommended' : 'other'}`).join(' ')} | ${/If you turn them on, any kind goes back to trial with one command: desk-env machine set lease-kinds=port=shadow,slot=on,preview-build=on,merge=on,mem=on$/.test(all?.note ?? '')}`,
    'keep:recommended on-all:other | true');
  writeFileSync(machine, answered);
  log();
  const listed = () => /\blease-trial\b/.test(cli('list', '--no-settle').out);
  t('DS-959 AC9 the list command shows it while mem is on trial', listed(), true);
  writeFileSync(machine, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `port=on slot=on preview-build=on merge=on mem=on` | x |\n');
  // The list command is a fresh process, which reads the row just written.
  t('DS-959 AC9 with no kind in shadow there is no item', listed(), false);
  Object.assign(process.env, { DESK_LEASE_DIR: was.dir ?? '', DESK_MACHINE: was.machine });
  if (was.dir == null) delete process.env.DESK_LEASE_DIR;
}

// ---- DS-1429 AC3: desk behind main past 12 hours waiting on macOS is one machine item, naming the shard
{
  const mdir = join(env.HOME, '.desk-autopilot', 'maintenance');
  mkdirSync(mdir, { recursive: true });
  const rel = join(mdir, 'release.json');
  const base = (() => { try { return JSON.parse(readFileSync(join(env.DESK_HOME, 'installed.json'), 'utf8')).commit; } catch { return null; } })() ?? 'a'.repeat(40);
  const wait = (hours) => writeFileSync(rel, JSON.stringify({ macos_wait: { base, head: 'c'.repeat(40), since: new Date(Date.now() - hours * 3600e3).toISOString(),
    fault: { run: '702', sha: 'd'.repeat(40), shards: [{ name: 'macOS shard 1/4', why: 'timed out at 40 min' }] } } }));
  const waits = () => { const l = NY.collect({ reads: null }).items.filter((i) => i.kind === 'macos-wait'); SEEN.push(...l); return l; };
  wait(11);
  t('DS-1429 AC3 behind main 11 hours waiting on macOS: no item yet', waits().length, 0);
  wait(13);
  const items = waits(), i = items[0];
  const scope = NY.collect({ reads: null }).scope;
  t('DS-1429 AC3 past 12 hours: one machine item, listed where the lease trial is', `${items.length} ${i?.repoLevel} ${i?.r.slug === NY.leaseTrialHome(scope)}`, '1 true true');
  t('DS-1429 AC3 it says how long, the reason and the shard', i?.need,
    `desk is 13h 0m behind main, installed at ${base.slice(0, 12)} and waiting on macOS: the macOS lane failed: macOS shard 1/4 timed out at 40 min in run 702 on dddddddddddd, so merged fixes do not run on this machine. Fix what stops that shard, then run it again (gh workflow run nightly-macos.yml --ref main), and say done`);
  t('DS-1429 AC3 desk-q counts it once, in that row', JSON.stringify(NY.macosWaitCount(scope)), JSON.stringify({ slug: i?.r.slug, shown: 1, putOff: 0 }));
  // A list for one repo loads only that repo, so the home is still taken from every repo, as the trial's is.
  const other = scope.find((b) => !b.error && b.q && b.slug !== i?.r.slug);
  const inList = (word) => `${NY.collect({ word, reads: null }).items.some((x) => x.kind === 'macos-wait')} ${NY.listItems({ word, reads: null }).items.some((x) => x.kind === 'macos-wait')}`;
  t('DS-1429 AC3 a list for a repo other than its home leaves the item out, as text and as JSON; its home\'s lists it',
    `${!!other} ${inList(other?.word)} ${inList(i?.r.word)}`, 'true false false true true');
  // desk-q's own audit counts home on a one-repo load: another repo's home has no row there, so no count.
  t('DS-1429 AC3 a one-repo load of a repo other than its home counts nothing there, and does not throw',
    `${NY.macosWaitCount(loadRepos(Date.now(), other?.word))} ${JSON.stringify(NY.macosWaitCount(loadRepos(Date.now(), i?.r.word)))}`, `null ${JSON.stringify({ slug: i?.r.slug, shown: 1, putOff: 0 })}`);
  const done = N.record({ word: i.r.word, ticket: 'macos-wait', action: 'done' });
  t('DS-1429 AC3 done records nothing and says the next release that installs a newer commit clears it', `${done.ok} ${/goes once the macOS lane passes a newer commit/.test(done.line)} ${waits().length}`, 'true true 1');
  rmSync(rel);
  t('DS-1429 AC3 with no wait recorded there is no item', waits().length, 0);
}

// ---- DS-1981: a model the free feed newly lists, and coding scores due a refresh, are listed for information
{
  const { modelsDir } = await import('../desk/bin/usage-files.mjs');
  const { FEEDS, refresh } = await import('../desk/bin/models-catalogue.mjs');
  const { importBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
  const DAY = 86_400_000, FEED = 'artificial-analysis', keyFile = join(env.DESK_CONFIG_ROOT, 'artificial-analysis-key');
  writeFileSync(keyFile, 'made-up\n', { mode: 0o600 });
  mkdirSync(modelsDir('acme'), { recursive: true });
  writeFileSync(join(modelsDir('acme'), 'sources.json'), JSON.stringify({ v: 1, sources: [{ id: FEED, url: FEEDS[FEED].url, licence: 'Example terms', attribution: 'Example', rights_until: null }] }));
  const source = { url: 'https://artificialanalysis.ai/', licence: 'Example terms', attribution: 'Example', rights_until: null };
  // Scores read `days` UTC days ago.
  const scores = (days, more = {}) => importBenchmarks('acme', JSON.stringify({ v: 1, source: { ...source, ...more }, as_of: `${new Date(Date.now() - days * DAY).toISOString().slice(0, 10)}T00:00:00Z`,
    models: [{ publisher: 'glint', release: 'Glint 1', lifecycle: 'active', weights: 'closed', licence: null }],
    results: [{ publisher: 'glint', release: 'Glint 1', basis: 'independent', version: '2.1', harness: 'claude', harness_version: null, effort: 'high', missing: { harness_version: 'not_published' }, figures: [{ metric: 'coding_index', value: 60, unit: 'points' }] }] }));
  const model = (n) => ({ id: `id-${n}`, name: `Glint ${n}`, release_date: null, model_creator: { name: 'Glintworks' }, pricing: null, performance: null, evaluations: null });
  const feed = (...ns) => refresh('acme', FEED, { fetch: async () => new Response(JSON.stringify({ intelligence_index_version: 5, pagination: { page: 1, page_size: 200, total_pages: 1, has_more: false }, data: ns.map(model) })) });
  const of = (kind) => { const l = NY.collect({ reads: null }).items.filter((i) => i.kind === kind); SEEN.push(...l); return l; };
  const needs = () => NY.listItems({ reads: null }).count;
  const counted = needs();
  scores(6);
  await feed(1);
  t('DS-1981 AC10 AC11 the first copy, and scores 6 days old, list nothing', `${of('new-model').length} ${of('scores-due').length}`, '0 0');
  await feed(1, 2, 3);
  const [two, three] = of('new-model').sort((x, y) => x.need.localeCompare(y.need));
  t('DS-1981 AC9 each newly listed model is one line naming it and its creator', [two, three].map((i) => i?.need.split(',')[0]).join('; '), 'new model: Glint 2 from Glintworks; new model: Glint 3 from Glintworks');
  t('DS-1981 AC9 dated by the read that listed it', two.need.endsWith(`, in Artificial Analysis's list since ${new Date().toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })}`), true);
  const text = NY.listText(NY.collect({ reads: null }));
  t('DS-1981 AC9 under For your information, and counted nowhere', `${text.indexOf(two.need) > text.indexOf('For your information: ')} ${text.includes('For your information: ')} ${needs() - counted}`, 'true true 0');
  const say = (i, action) => NY.record({ word: i.r.word, ticket: i.t.key, action });
  t('DS-1981 AC9 done clears one and leaves the other', `${say(two, 'done').ok} ${of('new-model').map((i) => i.t.key === three.t.key)}`, 'true true');
  await feed(1, 2, 3);
  t('DS-1981 AC9 which the next read does not bring back, and gone clears the other', `${of('new-model').length} ${say(three, 'gone').ok} ${of('new-model').length}`, '1 true 0');

  // The older scores go in where no newer ones are.
  rmSync(join(modelsDir('acme'), 'current.json'));
  scores(7);
  const [due] = of('scores-due');
  const read = new Date(Date.now() - 7 * DAY).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
  t('DS-1981 AC11 scores read 7 days ago are one line with their date and the command', due?.need, `the coding scores are due a refresh: they were read on ${read}. Save a new reading, then run: node ~/.claude/desk/bin/models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD> --owner acme`);
  t('DS-1981 AC11 for information too', `${due?.fyi} ${needs() - counted}`, 'true 0');
  t('DS-1981 done takes it off the list', `${say(due, 'done').ok} ${of('scores-due').length}`, 'true 0');
  rmSync(join(modelsDir('acme'), 'current.json'));
  scores(8);
  t('DS-1981 scores of another date that are due are listed', of('scores-due').length, 1);
  rmSync(join(modelsDir('acme'), 'current.json'));
  scores(9, { archive: 'https://data.commoncrawl.org/crawl-data/example.warc.gz' });
  t('DS-1981 scores from an archived copy are dated by the day it was archived', / they were archived on /.test(of('scores-due')[0]?.need), true);
  scores(0);
  t('DS-1981 AC12 once newer scores are imported the line is gone', of('scores-due').length, 0);
  rmSync(keyFile);
  rmSync(modelsDir('acme'), { recursive: true });
}

// ---- DS-836: a PR a desk session opened that no ticket owns is one item, listed once for its repo
{
  const rec = { pr: 77, title: 'fix(tests): steady the flaky upload spec', branch: 'fix/flaky-upload', since: minsAgo(90) };
  // Into main where a merge deploys production, so the merge is the person's and it is an item (DS-1460).
  put('stray836', { port: 4836, beat: 1, merge: 'yes', deploysProd: 'yes', batch: { ticketless_prs: [rec] }, tickets: { 'S-1': { state: 'triaged', lane: 'A' } } });
  // A named batch of the same repo that records the same PR: still one item, on the standing batch.
  const nq = join(env.DESK_HOME, 'repos', 'acme__stray836', 'batches', 'N-1', 'queue.json');
  mkdirSync(dirname(nq), { recursive: true });
  mkdirSync(join(env.HOME, '.desk-autopilot', 'acme__stray836', 'batches', 'N-1'), { recursive: true });
  writeFileSync(nq, JSON.stringify({ version: 1, batch: 'n1-batch', concurrency: 1, ticketless_prs: [rec], tickets: {} }));
  const strays = () => N.collect({ word: 'stray836' }).items.filter((i) => i.kind === 'ticketless');
  const s = strays();
  t('DS-836 AC1/AC5 one item a PR, on the standing batch, however many batches record it', s.map((i) => `${i.t.key} ${i.r.batch ?? 'standing'}`).join(), 'ticketless:77 standing');
  t('DS-836 AC1 its need names the PR, that no ticket owns it, and what makes the merge the person\'s', s[0]?.need,
    `PR #77 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but merging it into main deploys production (§4 Main deploys production is yes), so desk does not merge it: ${settleIt('stray836', 77)}`);
  put('bare1121', { port: 4838, beat: 1, batch: { ticketless_prs: [{ ...rec, pr: 78, fence: false }] }, tickets: { 'B-1': { state: 'triaged', lane: 'A' } } });
  t('DS-1460 AC3 a PR with no desk fence and no §3 grant to merge it is the person\'s, naming the rows', N.collect({ word: 'bare1121' }).items.find((i) => i.kind === 'ticketless')?.need,
    `PR #78 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main is under your handle with no desk fence, and no ticket owns it, but config §3 autopilot-merge and pr-merge-green are not both yes, so desk does not merge it: ${settleIt('bare1121', 78)}`);
  // DS-1460 AC2: one the merge driver merges by itself (§3 grants it, a merge into main deploys nothing),
  // fenced or not, is no needs-you item: nothing in it waits on what only the person has.
  for (const [name, port, fence] of [['adopt1460', 7460, {}], ['bare1460', 7461, { fence: false }]]) {
    put(name, { port, beat: 1, supervised: true, merge: 'yes', deploysProd: 'no', localReview: '/desk-review', batch: { ticketless_prs: [{ ...rec, pr: 80, ...fence }] }, tickets: { 'A-1': { state: 'triaged', lane: 'A' } } });
    const c = N.collect({ word: name });
    t(`DS-1460 AC2 a ${fence.fence === false ? 'fence-less' : 'fenced'} PR the merge driver merges under §3's grant is no needs-you item`, c.items.filter((i) => i.kind === 'ticketless').length, 0);
    t(`DS-1460 AC2 and it is shown as moving without you, so one held red or unreviewed stays in sight`, c.moving.filter((m) => m.key === 'ticketless:80').map((m) => m.pr).join(), '80');
  }
  // With no §4 Local review command no review can be read at its head, so the driver holds it for a
  // person (merge-driver.sh REVIEW_HOLD): the review is the person's, and it stays an item naming the row.
  put('norev1460', { port: 7462, beat: 1, merge: 'yes', deploysProd: 'no', batch: { ticketless_prs: [{ ...rec, pr: 81, fence: false }] }, tickets: { 'A-1': { state: 'triaged', lane: 'A' } } });
  const norev = N.collect({ word: 'norev1460' });
  t('DS-1460 AC3 with no §4 Local review command, a PR the driver can never merge stays the person\'s, naming the row', `${norev.items.find((i) => i.kind === 'ticketless')?.need} | ${norev.moving.filter((m) => m.key === 'ticketless:81').length}`,
    `PR #81 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main is under your handle with no desk fence, and no ticket owns it, but no review can be read at its head (§4 Local review command is unset) and no worker reviews a PR no ticket owns, so desk does not merge it: ${settleIt('norev1460', 81)} | 0`);
  // A PR only a named batch with no tickets records. The driver's sweep skips that batch
  // (merge-driver-repo.sh batches), so it is never shown as moving without you: it is the person's item.
  const named1482 = (name, batch, q) => {
    const at = join(env.DESK_HOME, 'repos', `acme__${name}`, 'batches', batch, 'queue.json');
    mkdirSync(dirname(at), { recursive: true });
    mkdirSync(join(env.HOME, '.desk-autopilot', `acme__${name}`, 'batches', batch), { recursive: true });
    writeFileSync(at, JSON.stringify({ version: 1, batch: `${batch.toLowerCase()}-batch`, concurrency: 1, ticketless_prs: [{ ...rec, pr: 12 }], ...q }));
  };
  const empty1482 = (name, port, r, named, standingPrs = [], second = null) => {
    put(name, { port, beat: 1, ...r, batch: { ticketless_prs: standingPrs }, tickets: { 'A-1': { state: 'triaged', lane: 'A' } } });
    named1482(name, 'E-1', named);
    if (second) named1482(name, 'E-2', second);
    return N.collect({ word: name });
  };
  const granted1482 = { merge: 'yes', deploysProd: 'no', localReview: '/desk-review' };
  const e1 = empty1482('empty1482', 7482, granted1482, { tickets: {} });
  const e1Item = e1.items.find((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12');
  t('DS-1482 AC1/AC3 a PR only a named batch with no tickets records is listed, naming why desk does not merge it',
    `${e1Item?.need} | ${e1.moving.filter((m) => m.key === 'ticketless:12').length}`,
    `PR #12 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but no batch the merge driver sweeps records it (it skips batch E-1: not handed over (queue.mjs set-batch supervised=true)), so no batch's loop merges it: ${settleIt('empty1482', 12)} | 0`);
  const e2 = empty1482('nogrant1482', 7483, { merge: 'ask', deploysProd: 'no', localReview: '/desk-review' }, { tickets: {} });
  t('DS-1482 AC2 with merges not granted it is listed too', e2.items.filter((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12').length, 1);
  const e3 = empty1482('ticketed1482', 7484, granted1482, { supervised: true, tickets: { 'E-9': { state: 'triaged', lane: 'A' } } });
  t('DS-1482 a named batch handed over with a ticket is swept, so its PR still moves without you',
    `${e3.items.filter((i) => i.kind === 'ticketless').length} ${e3.moving.filter((m) => m.key === 'ticketless:12').length}`, '0 1');
  // Recorded by two named batches the sweep skips: E-1 with no tickets (no batch approval), and E-2 with
  // ticket E-9 and merging approved but not handed over. Neither batch's loop merges it, so it stays the person's.
  const e5 = empty1482('skipped1482', 7486, granted1482, { tickets: {} }, [],
    { supervised: false, approved: { merge: true }, tickets: { 'E-9': { state: 'triaged', lane: 'A' } } });
  const e5Item = e5.items.find((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12');
  t('DS-1482 a PR an empty batch and a batch not handed over both record is listed once, naming the batch it skips',
    `${e5.items.filter((i) => i.kind === 'ticketless').length} ${e5.moving.filter((m) => m.key === 'ticketless:12').length} ${/it skips batch E-[12]: not handed over/.test(e5Item?.need ?? '')}`, '1 0 true');
  // The person's case: with §3 merges not granted, E-1 (no tickets) has no merge grant at all, and E-2
  // (ticket E-9, not handed over) has one only through its batch approval. The sweep runs neither, so
  // the PR goes to no swept batch and stays on needs-you, once.
  const e8 = empty1482('nogrant2b1482', 7490, { merge: 'ask', deploysProd: 'no', localReview: '/desk-review' }, { tickets: {} }, [],
    { supervised: false, approved: { merge: true }, tickets: { 'E-9': { state: 'triaged', lane: 'A' } } });
  t('DS-1482 an empty batch with no merge grant and a batch not handed over with E-9 and a grant: listed once, not moving',
    `${e8.items.filter((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12').length} ${e8.moving.filter((m) => m.key === 'ticketless:12').length}`, '1 0');
  const e6 = empty1482('handed1482', 7487, granted1482, { tickets: {} }, [],
    { supervised: true, approved: { merge: true }, tickets: { 'E-9': { state: 'triaged', lane: 'A' } } });
  t('DS-1482 and once that batch is handed over, its loop merges it: no item',
    `${e6.items.filter((i) => i.kind === 'ticketless').length} ${e6.moving.filter((m) => m.key === 'ticketless:12').length}`, '0 1');
  const e4 = empty1482('both1482', 7485, { ...granted1482, supervised: true }, { tickets: {} }, [{ ...rec, pr: 12 }]);
  t('DS-1482 where the standing batch, handed over, records it too, its loop merges it: no item',
    `${e4.items.filter((i) => i.kind === 'ticketless').length} ${e4.moving.filter((m) => m.key === 'ticketless:12').length}`, '0 1');
  // The sweep judges the standing batch as it judges a named one: one never handed over runs no loop.
  const e7 = empty1482('standoff1482', 7488, granted1482, { tickets: {} }, [{ ...rec, pr: 12 }]);
  const e7Item = e7.items.find((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12');
  t('DS-1482 where only a standing batch not handed over records it with the empty batch, it is listed, naming the standing batch',
    `${e7.items.filter((i) => i.kind === 'ticketless').length} ${e7.moving.filter((m) => m.key === 'ticketless:12').length} ${/it skips (the standing batch|batch E-1): not handed over/.test(e7Item?.need ?? '')}`, '1 0 true');
  put('standalone1482', { port: 7489, beat: 1, ...granted1482, batch: { ticketless_prs: [{ ...rec, pr: 13 }] }, tickets: { 'A-1': { state: 'triaged', lane: 'A' } } });
  t('DS-1482 a standing batch not handed over that alone records a PR lists it, naming the standing batch',
    N.collect({ word: 'standalone1482' }).items.find((i) => i.kind === 'ticketless')?.need,
    `PR #13 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but no batch the merge driver sweeps records it (it skips the standing batch: not handed over (queue.mjs set-batch supervised=true)), so no batch's loop merges it: ${settleIt('standalone1482', 13)}`);
  // Scoped to the empty batch alone, the standing batch that records the same PR still counts.
  const e4b = N.collect({ word: 'both1482:E-1' });
  t('DS-1482 a view scoped to the empty batch reads the standing batch\'s record too: no item',
    `${e4b.items.filter((i) => i.kind === 'ticketless').length} ${e4b.moving.filter((m) => m.key === 'ticketless:12').length}`, '0 1');
  const e1b = N.collect({ word: 'empty1482:E-1' });
  t('DS-1482 and where no swept batch records it, the scoped view lists it as well',
    e1b.items.filter((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12').length, 1);
  t('DS-1482 desk-q\'s count for the empty batch alone counts it',
    N.needsCount(loadRepos(Date.now(), 'empty1482:E-1').find((r) => r.slug === 'acme__empty1482' && r.batch === 'E-1')).items.filter((i) => i.item.kind === 'ticketless').length, 1);
  t('DS-1482 and for the empty batch beside a standing record, counts nothing',
    N.needsCount(loadRepos(Date.now(), 'both1482:E-1').find((r) => r.slug === 'acme__both1482' && r.batch === 'E-1')).items.filter((i) => i.item.kind === 'ticketless').length, 0);
  // E-1, with no tickets unless `e1` gives it some, records #12 into its own feature base, which no batch
  // keeps: the driver's light loop merges it there, so it is no item. `e2` is a second batch's queue,
  // `standingLock` the pid holding the standing batch's own lock.
  const state1564 = (name, ...rest) => join(env.HOME, '.desk-autopilot', `acme__${name}`, ...rest);
  const write1564 = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const world1564 = (name, port, { base = 'feat/e', lightBases = null, driver = false, standingLock = null, e1 = {}, e2 = null, standingPrs = [], archived = null } = {}) => {
    if (lightBases) write1564(state1564(name, 'merge-driver', 'light-bases'), lightBases);
    if (driver) write1564(state1564(name, 'merge-driver', 'repo.lock.d', 'pid'), `${process.pid}\n`);
    if (standingLock) write1564(state1564(name, 'merge-driver.lock.d', 'pid'), `${standingLock}\n`);
    if (archived) write1564(state1564(name, 'batches', archived, 'archive-driver-stopped.json'), '{"pid":1}');
    const c = empty1482(name, port, granted1482, { supervised: true, tickets: {}, ...(base ? { base } : {}), ...e1 }, standingPrs, e2);
    return `${c.items.filter((i) => i.kind === 'ticketless' && i.t.key === 'ticketless:12').length} ${c.moving.filter((m) => m.key === 'ticketless:12').length}`;
  };
  const T9 = { 'E-9': { state: 'triaged', lane: 'A' } };
  t('DS-1564 AC1/AC2 a PR an empty batch records into its own feature base moves without you: a running driver\'s light loop merges it',
    world1564('light1564', 7500, { driver: true }), '0 1');
  t('DS-1564 AC1/AC2 and with no driver running, where its last sweep kept that base for the supervisor to start it',
    world1564('lightbases1564', 7501, { lightBases: 'feat/d\nfeat/e' }), '0 1');
  t('DS-1564 with no driver running and the base in no sweep\'s record, nothing merges it: listed',
    world1564('nodriver1564', 7502, { lightBases: 'feat/d' }), '1 0');
  t('DS-1564 the running driver\'s own pid in the standing batch\'s lock stops no light loop: moving',
    world1564('pointed1564', 7511, { driver: true, standingLock: process.pid }), '0 1');
  t('DS-1564 a session\'s own driver holding the standing batch\'s lock stops every light loop: listed',
    world1564('session1564', 7512, { driver: true, lightBases: 'feat/e', standingLock: process.ppid }), '1 0');
  t('DS-1564 a PR from the default branch into that base, which a light loop leaves alone, is listed',
    world1564('fromhome1564', 7513, { driver: true, e1: { ticketless_prs: [{ ...rec, pr: 12, branch: 'main' }] } }), '1 0');
  t('DS-1564 AC2 where another batch with tickets, not handed over, keeps that base, no light loop runs it: listed',
    world1564('owned1564', 7503, { driver: true, e2: { supervised: false, base: 'feat/e', tickets: T9, ticketless_prs: [] } }), '1 0');
  t('DS-1564 AC2 into a production branch, no light loop runs it: listed', world1564('prod1564', 7504, { driver: true, base: 'release' }), '1 0');
  t('DS-1564 AC2 into the default branch, no light loop runs it: listed', world1564('main1564', 7505, { driver: true, base: null }), '1 0');
  t('DS-1564 AC3 a batch with a ticket not handed over keeps its feature base and is not swept, so its PR is listed',
    world1564('unhanded1564', 7506, { driver: true, e1: { supervised: false, tickets: T9 } }), '1 0');
  t('DS-1564 AC4 a batch left to be archived into the default branch is not swept, so its PR is listed',
    world1564('archiving1564', 7507, { driver: true, base: null, e1: { tickets: T9 }, archived: 'E-1' }), '1 0');
  t('DS-1564 AC4 and on a feature base it keeps that base no longer, so the light loop merges it',
    world1564('archivedlight1564', 7508, { driver: true, e1: { tickets: T9 }, archived: 'E-1' }), '0 1');
  t('DS-1564 AC5 the standing batch not handed over and an empty batch both record a PR into main: listed, not moving',
    world1564('standing1564', 7509, { driver: true, base: null, standingPrs: [{ ...rec, pr: 12 }] }), '1 0');
  write1564(join(env.DESK_HOME, 'repos', 'acme__unread1564', 'batches', 'E-2', 'queue.json'), '{ not json');
  t('DS-1564 a batch queue that cannot be read stops every light loop, so the PR is listed', world1564('unread1564', 7510, { driver: true }), '1 0');
  const need1121 = (name, port, r) => {
    put(name, { port, beat: 1, ...r, batch: { ticketless_prs: [{ ...rec, pr: 79 }] }, tickets: { 'P-1': { state: 'triaged', lane: 'A' } } });
    return N.collect({ word: name }).items.filter((i) => i.kind === 'ticketless').map((i) => i.need);
  };
  t('DS-1121 AC3 into main with Main deploys production yes, its one item says desk does not merge it, as production deploys', need1121('prod1121', 7121, { merge: 'yes', deploysProd: 'yes' }).join(' | '),
    `PR #79 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but merging it into main deploys production (§4 Main deploys production is yes), so desk does not merge it: ${settleIt('prod1121', 79)}`);
  t('DS-1121 AC3 with the row unset it is held the same way, saying how to set the row', need1121('unset1121', 7122, { merge: 'yes' }).join(' | '),
    `PR #79 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but merging it into main deploys production (§4 Main deploys production is unset), so desk does not merge it: ${settleIt('unset1121', 79)}; if a merge into main deploys nothing, set the row to no with /desk-setup`);
  t('DS-1121 with §3 merging only by a batch approval, its item says desk does not merge it', need1121('ask1121', 7123, { merge: 'ask', deploysProd: 'no' }).join(' | '),
    `PR #79 ("fix(tests): steady the flaky upload spec") from fix/flaky-upload into main was opened by a desk session, and no ticket owns it, but config §3 autopilot-merge and pr-merge-green are not both yes, so desk does not merge it: ${settleIt('ask1121', 79)}`);
  t('DS-836 AC1 it is aged from when the PR was opened, and offers done and not-now', `${s[0]?.since === Date.parse(rec.since)} ${s[0]?.actions.map((a) => a[0]).join()}`, 'true done,not-now');
  t('DS-727 list --json gives a ticketless item its PR', N.listItems({ word: 'stray836', reads: null }).items.find((i) => i.key === 'ticketless:77')?.pr, 77);
  t('DS-836 AC1 desk-q\'s count lists it once', N.needsCount(loadRepos(Date.now(), 'stray836').find((r) => r.slug === 'acme__stray836' && r.batch == null)).items.filter((i) => i.item.kind === 'ticketless').length, 1);
  const done = N.record({ word: 'stray836', ticket: 'ticketless:77', action: 'done' });
  t('DS-836 done records nothing and says what clears it', `${done.ok} ${done.line} ${strays().length}`, 'true stray836 ticketless:77: noted: the next pass that finds PR #77 merged or closed drops this item; done records nothing. 1');
  const off = N.record({ word: 'stray836', ticket: 'ticketless:77', action: 'not-now' });
  t('DS-836 not-now puts it off', `${off.ok} ${strays().length}`, 'true 0');
  put('gone836', { port: 4837, beat: 1, batch: { ticketless_prs: null }, tickets: { 'G-1': { state: 'triaged', lane: 'A' } } });
  t('DS-836 AC2 once the pass drops the record, no item', N.collect({ word: 'gone836' }).items.filter((i) => i.kind === 'ticketless').length, 0);
}

// ---- DS-1235: a PR no ticket owns waiting on its requested reviewer is theirs, not the person's
{
  const { pickUnblock } = await import('../desk/bin/unblock-pass.mjs');
  // #3907 as recorded on studia-web: the person's own PR, no desk fence, a review requested from mousedown.
  const rec = { pr: 3907, title: 'feat(home): the new hero', branch: 'feat/home-hero', since: minsAgo(3 * 24 * 60), fence: false, waiting_on: ['mousedown'] };
  put('review1235', { port: 4935, beat: 1, batch: { ticketless_prs: [rec] }, tickets: { 'R-1': { state: 'triaged', lane: 'A' } } });
  const c = N.collect({ word: 'review1235' });
  const standing = () => loadRepos(Date.now(), 'review1235').find((r) => r.slug === 'acme__review1235' && r.batch == null);
  t('DS-1235 AC1 a ticketless PR waiting on its requested reviewer is not the person\'s item', c.items.filter((i) => i.kind === 'ticketless').length, 0);
  t('DS-1235 AC1 it is listed as waiting on that reviewer', c.waiting.map((i) => `${i.t.key} ${i.waitingOn.join()} | ${i.need}`).join(),
    'ticketless:3907 mousedown | PR #3907 ("feat(home): the new hero") from feat/home-hero into main waits on mousedown, its requested reviewer: it is yours again once the review is answered');
  t('DS-1235 AC1 the list says it waits on the reviewer, not that it needs the person', N.listText(c),
    'Nothing needs you in review1235. Waiting on mousedown: PR #3907, a review requested from them; yours again once it is answered.');
  t('DS-1235 AC1 desk-q\'s count leaves it out', `${N.needsCount(standing()).items.filter((i) => i.item.kind === 'ticketless').length} ${N.needsCount(standing()).shown}`, '0 0');
  const j1235 = N.listItems({ word: 'review1235', reads: null });
  t('DS-1235 AC1 list --json counts it out and lists it under waiting', `${j1235.items.filter((i) => i.kind === 'ticketless').length} ${JSON.stringify(j1235.waiting.map(({ key, pr, waiting_on }) => ({ key, pr, waiting_on })))}`,
    '0 [{"key":"ticketless:3907","pr":3907,"waiting_on":["mousedown"]}]');
  t('DS-1235 AC2 the idle unblock push does not choose it, waiting three days', pickUnblock(c.items, 'acme__review1235', Date.now()), null);
  // The review answered (approved or changes requested): GitHub drops the request, so the next pass records none.
  const { waiting_on: _, ...answered } = rec;
  put('answered1235', { port: 4936, beat: 1, batch: { ticketless_prs: [answered] }, tickets: { 'A-1': { state: 'triaged', lane: 'A' } } });
  const a = N.collect({ word: 'answered1235' });
  t('DS-1235 AC3 once the review is answered it is the person\'s item again', `${a.items.filter((i) => i.kind === 'ticketless').map((i) => i.t.key).join()} ${a.waiting.length}`, 'ticketless:3907 0');
  t('DS-1235 AC3 and desk-q counts it again', N.needsCount(loadRepos(Date.now(), 'answered1235').find((r) => r.slug === 'acme__answered1235' && r.batch == null)).items.filter((i) => i.item.kind === 'ticketless').length, 1);
  t('DS-1235 AC3 and the idle unblock push may choose it again', pickUnblock(a.items, 'acme__answered1235', Date.now())?.t.key, 'ticketless:3907');
}

// ---- desk's own housekeeping PRs are one item (test_needs_you_housekeeping.mjs checks it whole)
{
  const rec = { pr: 11, title: 'chore: desk scripts', branch: 'chore/desk-templates-2026-01-01', since: minsAgo(60), head: 'a'.repeat(40), checks: { state: 'green', why: [] } };
  put('house2018', { port: 7611, beat: 1, supervised: true, deploysProd: 'no', rows: { 'standing-merge': 'tap' }, batch: { ticketless_prs: [rec] }, tickets: { 'H-1': { state: 'triaged', lane: 'A' } } });
  t('DS-2018 a housekeeping PR is in the housekeeping item, which offers one approval', N.collect({ word: 'house2018' }).items.filter((i) => /^(housekeeping|ticketless)$/.test(i.kind)).map((i) => `${i.kind} ${i.actions.map(([a]) => a).join()}`).join(' | '), 'housekeeping approve,not-now');
  put('house2018', { port: 7611, beat: 1, supervised: true, deploysProd: 'yes', rows: { 'standing-merge': 'tap' }, batch: { ticketless_prs: [rec] }, tickets: { 'H-1': { state: 'triaged', lane: 'A' } } });
  t('DS-2018 and one a person merges by hand offers done', N.collect({ word: 'house2018' }).items.find((i) => i.kind === 'housekeeping')?.actions.map(([a]) => a).join(), 'done,not-now');
  put('house2018', { port: 7611, beat: 1, batch: { ticketless_prs: null }, tickets: { 'H-1': { state: 'triaged', lane: 'A' } } });
}

// ---- #1311: a batch's finished cloud sessions are one item, naming each with its URL, until done
{
  const cloud = (id, extra = {}) => ({ session: `session_${id}`, url: `https://claude.ai/code/session_${id}?from=cli`, started: minsAgo(300), ...extra });
  put('cloud1311', { port: 4911, beat: 1, tickets: {
    'C-1': { state: 'done', location: 'cloud', merged_at: minsAgo(30), result: { pr: 5 }, cloud: cloud('a', { name: 'cloud1311-ticket-C-1' }) },
    'C-2': { state: 'running', location: 'cloud', cloud: cloud('b', { name: 'cloud1311-ticket-C-2' }) },
    'C-4': { state: 'done', location: 'cloud', result: { pr: 7 }, cloud: cloud('d', { name: 'cloud1311-ticket-C-4' }) },
    'L-1': { state: 'done', merged_at: minsAgo(20), result: { pr: 6 } },
  } });
  const q = join(env.DESK_HOME, 'repos', 'acme__cloud1311', 'queue.json');
  // The queue archives a done ticket once its PR has merged or closed; this one predates session names.
  writeFileSync(join(dirname(q), 'queue.archive.json'), JSON.stringify({ tickets: { 'C-3': { key: 'C-3', state: 'done', location: 'cloud', merged_at: minsAgo(600), result: { pr: 3 }, cloud: cloud('c') } } }));
  const items = () => N.collect({ word: 'cloud1311' }).items.filter((i) => i.kind === 'cloud-archive');
  const state = join(env.HOME, '.desk-autopilot', 'acme__cloud1311');
  const archivedFile = join(state, 'cloud-archived.json');
  const putArchived = (change) => {
    let f = {};
    try { f = JSON.parse(readFileSync(archivedFile, 'utf8')); } catch { /* none yet */ }
    writeFileSync(archivedFile, JSON.stringify(change(f)));
  };
  // issue-1621: the pass ends a done ticket's session itself, so C-1 (merged 30 minutes ago) and C-3
  // (archived 10 hours ago), which no pass has ended yet, wait for it rather than going on needs-you.
  t('issue-1621 AC2 done sessions no pass has ended yet are not asked about', items().length, 0);
  // C-3's archive fails: it is asked about, with why.
  putArchived((f) => ({ ...f, ended: [{ key: 'C-3', session: 'session_c', url: 'https://claude.ai/code/session_c?from=cli', branch: null, head: null, at: minsAgo(60), via: 'archive', error: 'denied (exit 1)' }] }));
  let c = items();
  t('one item for the batch, naming the finished session whose end failed, with its URL and why',
    `${c.length} ${/^cloud-archive:[0-9a-f]{8}$/.test(c[0]?.t.key)} ${c[0]?.need}`,
    '1 true 1 cloud session has finished in cloud1311 and is still open: archive it in claude.ai/code: C-3 https://claude.ai/code/session_c?from=cli on an account desk did not record (desk could not archive it: denied (exit 1))');
  t('a running session, one whose PR has not merged, a local ticket and one the pass has still to end are not listed', ['session_a', 'session_b', 'session_d'].some((x) => c[0]?.need.includes(x)), false);
  const nc1311 = N.needsCount(loadRepos(Date.now(), 'cloud1311').find((r) => r.slug === 'acme__cloud1311' && r.batch == null));
  t('desk-q lists it once, for information only (DS-1430), and counts it nowhere', `${nc1311.fyi.filter((i) => i.item.kind === 'cloud-archive').length} ${nc1311.items.filter((i) => i.item.kind === 'cloud-archive').length}`, '1 0');
  const shown = c[0].t.key;
  // C-1's closing follow-up fails after the list was shown: it joins the list, and the shown item's done no longer answers it.
  putArchived((f) => ({ ...f, ended: [...f.ended, { key: 'C-1', session: 'session_a', name: 'cloud1311-ticket-C-1', url: 'https://claude.ai/code/session_a?from=cli', branch: 'feat/c-1', head: 'a'.repeat(40), at: minsAgo(25), via: 'follow-up', error: 'no answer in 60s' }] }));
  c = items();
  t('issue-1621 a session whose closing follow-up failed is listed, saying so', c[0]?.need.includes("cloud1311-ticket-C-1 https://claude.ai/code/session_a?from=cli on an account desk did not record (desk's closing follow-up failed: no answer in 60s)"), true);
  const stale = N.record({ word: 'cloud1311', ticket: shown, action: 'done' });
  t('a done on a list another session has since joined is refused, and records nothing', `${stale.ok} ${items()[0]?.sessions.length}`, 'false 2');
  c = items();
  const done = N.record({ word: 'cloud1311', ticket: c[0].t.key, action: 'done' });
  t('done on the list as it stands records every session it named, and the item goes', `${done.ok} ${done.line.endsWith('recorded all 2 sessions archived, so it is off your list.')} ${items().length}`, 'true true 0');
  // C-4's PR merges and the pass ends its session cleanly: nothing to ask. Then it pushes after it: it is asked about.
  const qq = JSON.parse(readFileSync(q, 'utf8'));
  qq.tickets['C-4'].merged_at = minsAgo(600);
  writeFileSync(q, JSON.stringify(qq));
  const endedD = { key: 'C-4', session: 'session_d', name: 'cloud1311-ticket-C-4', url: 'https://claude.ai/code/session_d?from=cli', branch: 'feat/c-4', head: 'd'.repeat(40), at: minsAgo(590), via: 'follow-up' };
  putArchived((f) => ({ ...f, ended: [...f.ended, endedD] }));
  t('issue-1621 a session the pass ended cleanly is not listed', items().length, 0);
  putArchived((f) => ({ ...f, ended: f.ended.map((e) => (e.session === 'session_d' ? { ...e, pushed_at: minsAgo(0), pushed_head: 'e'.repeat(40) } : e)) }));
  c = items();
  t('issue-1621 a session that pushed after the pass ended it is listed, saying so', c[0]?.need, '1 cloud session has finished in cloud1311 and is still open: archive it in claude.ai/code: cloud1311-ticket-C-4 https://claude.ai/code/session_d?from=cli on an account desk did not record (it pushed to feat/c-4 after desk ended it)');
  N.record({ word: 'cloud1311', ticket: c[0].t.key, action: 'done' });
  // A named batch archived with a session not recorded hands it to the standing batch's list. One
  // recorded abandoned rather than done (no `done`) is not ended by the pass, so it is listed at once.
  putArchived((f) => ({ ...f, pending: [{ key: 'E-1', session: 'session_e', name: 'cloud1311-ticket-E-1', url: 'https://claude.ai/code/session_e', at: minsAgo(5) }] }));
  c = items();
  t('the standing batch lists a session an archived batch handed it', c[0]?.need, '1 cloud session has finished in cloud1311 and is still open: archive it in claude.ai/code: cloud1311-ticket-E-1 https://claude.ai/code/session_e on an account desk did not record');
  N.record({ word: 'cloud1311', ticket: c[0].t.key, action: 'done' });
  t('and its done takes it off the handed list', `${items().length} ${JSON.parse(readFileSync(join(state, 'cloud-archived.json'), 'utf8')).pending.length}`, '0 0');

  // issue-1743 (comment): not-now and drop mark sessions, not the regrouped item.
  const handed = (id, at) => ({ key: `E-${id}`, session: `session_e${id}`, name: `cloud1311-ticket-E-${id}`, url: `https://claude.ai/code/session_e${id}?from=cli`, at: minsAgo(at) });
  const hand = (...rows) => putArchived((f) => ({ ...f, pending: [...(f.pending ?? []), ...rows] }));
  const named = () => (items()[0]?.sessions ?? []).join();
  const readKeptOf = () => new Map((JSON.parse(readFileSync(archivedFile, 'utf8')).kept ?? []).map((k) => [k.session, k]));
  hand(handed(2, 9), handed(3, 8));
  const off1743 = N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'not-now' });
  t('issue-1743 not-now on an archive item puts it off and marks each session it named', `${off1743.ok} ${items().length} ${[...readKeptOf().values()].map((k) => `${k.session}:${k.mark}`).join()}`, 'true 0 session_e2:not-now,session_e3:not-now');
  hand(handed(4, 7));
  t('issue-1743 a session joining regroups the item without bringing back the sessions put off', named(), 'session_e4');
  hand(handed(5, 6));
  const shown1743 = items()[0].t.key;
  hand(handed(6, 5));
  t('issue-1743 the item lists the three unmarked sessions under a new key', `${named()} ${items()[0].t.key === shown1743}`, 'session_e4,session_e5,session_e6 false');
  t('issue-1743 it offers drop beside done and not-now', items()[0].actions.map((a) => a[0]).join(), 'done,gone,drop,not-now');
  const none1743 = N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'drop', text: 'session_zz' });
  t('issue-1743 a drop naming no session the item lists is refused, and records nothing', `${none1743.ok} ${none1743.line.includes('"session_zz" is none of them')} ${named()}`, 'false true session_e4,session_e5,session_e6');
  // Dropped by its URL on the key shown before E-6 joined: a drop names one session, so the stale key still finds it.
  const drop1743 = here('record', 'cloud1311', shown1743, 'drop', 'https://claude.ai/code/session_e5?from=cli');
  t('issue-1743 drop <session> on a key since regrouped takes that one session off, and the rest stay', `${drop1743.code} ${drop1743.out.trim()} | ${named()}`,
    `0 cloud1311 ${shown1743}: dropped cloud1311-ticket-E-5 (session_e5) as still live: it is not listed again unless it is listed for a new reason. 2 sessions stay on the item, under a new key. | session_e4,session_e6`);
  t('issue-1743 the drop is kept as a live mark on its session', readKeptOf().get('session_e5')?.mark, 'live');
  N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'drop', text: 'cloud1311-ticket-E-6' });
  t('issue-1743 drop also takes the session by its name', named(), 'session_e4');
  // E-2, put off as abandoned, pushes after it was recorded abandoned: a new reason lists it again.
  putArchived((f) => ({ ...f, ended: [...(f.ended ?? []), { key: 'E-2', session: 'session_e2', url: 'https://claude.ai/code/session_e2?from=cli', branch: 'feat/e-2', head: 'f'.repeat(40), at: minsAgo(9), via: 'abandoned', pushed_at: minsAgo(1) }] }));
  t('issue-1743 a marked session listed for a new reason comes back', named(), 'session_e2,session_e4');
  N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'done' });
  t('issue-1743 done records them archived and clears their marks', `${items().length} ${readKeptOf().has('session_e2')} ${readKeptOf().has('session_e3')}`, '0 false true');
  // Two sessions of one ticket share its key and name: a drop by either names both, so it is refused
  // naming each by id and URL, and a drop by id still takes the one it names.
  const twin = (s, at) => ({ key: 'E-7', session: `session_e7${s}`, name: 'cloud1311-ticket-E-7', url: `https://claude.ai/code/session_e7${s}?from=cli`, at: minsAgo(at) });
  hand(twin('a', 4), twin('b', 3));
  const both1743 = N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'drop', text: 'E-7' });
  t('issue-1743 a drop by a ticket key two listed sessions share is refused, naming each id and URL, and records nothing',
    `${both1743.ok} ${both1743.line.includes('"E-7" names 2 sessions it lists (session_e7a https://claude.ai/code/session_e7a?from=cli; session_e7b https://claude.ai/code/session_e7b?from=cli)')} ${readKeptOf().has('session_e7a')} ${named()}`,
    'false true false session_e7a,session_e7b');
  t('issue-1743 so is a drop by the name they share', N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'drop', text: 'cloud1311-ticket-E-7' }).ok, false);
  N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'drop', text: 'session_e7b' });
  t('issue-1743 a drop by one of their session ids takes that one alone', `${named()} ${readKeptOf().get('session_e7b')?.mark}`, 'session_e7a live');
  N.record({ word: 'cloud1311', ticket: items()[0].t.key, action: 'done' });
}

// ---- DS-1430: an archive item names each session's account, is housekeeping listed for information
// only, never counted or pushed, and takes "already gone" in one answer.
{
  const { pickUnblock } = await import('../desk/bin/unblock-pass.mjs');
  const url = 'https://claude.ai/code/session_g1?from=cli';
  put('cloud1430', { port: 4930, beat: 1, tickets: {
    'G-1': { state: 'done', location: 'cloud', merged_at: minsAgo(120), result: { pr: 8 },
      cloud: { session: 'session_g1', url, name: 'cloud1430-ticket-G-1', started: minsAgo(300), login: { name: 'b', email: 'b@example.com', config_dir: '/logins/b' } } },
  } });
  const state = join(env.HOME, '.desk-autopilot', 'acme__cloud1430');
  const file = join(state, 'cloud-archived.json');
  const putArchived = (change) => { let f = {}; try { f = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ } writeFileSync(file, JSON.stringify(change(f))); };
  putArchived((f) => ({ ...f, ended: [{ key: 'G-1', session: 'session_g1', url, branch: null, head: null, at: minsAgo(110), via: 'archive', error: 'denied (exit 1)' }] }));
  const c = () => N.collect({ word: 'cloud1430' });
  const items = () => c().items.filter((i) => i.kind === 'cloud-archive');
  const standing = () => loadRepos(Date.now(), 'cloud1430').find((r) => r.slug === 'acme__cloud1430' && r.batch == null);
  t('DS-1430 AC1 the item names the account each session ran on', items()[0]?.need.includes(`cloud1430-ticket-G-1 ${url} on b@example.com (desk could not archive it`), true);
  const nc = N.needsCount(standing()), j = N.listItems({ word: 'cloud1430', reads: null });
  t('DS-1430 AC2 it is never in the needs-you count, however new', `${nc.shown} ${nc.fyi.length} ${j.count} ${j.fyi} ${j.items.find((i) => i.kind === 'cloud-archive')?.fyi}`, '0 1 0 1 true');
  const lines1430 = N.listText(c()).split('\n');
  t('DS-1430 AC2 and stays visible as an FYI line', `${lines1430.slice(0, 2).join('\n')}\n${/^cloud1430 cloud-archive:[0-9a-f]{8} cloud-archive .*\| 1 cloud session has finished/.test(lines1430[2])}`,
    'Nothing needs you in cloud1430.\nFor your information: 1 item desk counts as nothing for you to do; done or gone clears one.\ntrue');
  t('DS-1430 AC2 desk-q shows it under For your information, not Needs you', `${/For your information · 1\b/.test(strip(repoScreen(standing())))} ${/Needs you · /.test(strip(repoScreen(standing())))}`, 'true false');
  {
    const { queuePageJson } = await import('../desk/bin/desk-q-model.mjs');
    const rows = queuePageJson(standing()).rows.filter((x) => x.kind === 'cloud-archive');
    t('DS-1430 the desk app lists it under For your information too, not Needs you', rows.map((x) => `${x.group} ${x.state}`).join(), 'fyi fyi');
  }
  t('DS-1430 AC2 the idle unblock push never chooses it', pickUnblock(c().items, 'acme__cloud1430', Date.now()), null);
  // A session recorded abandoned, its ticket not done, is housekeeping too.
  putArchived((f) => ({ ...f, pending: [{ key: 'G-2', session: 'session_g2', name: 'cloud1430-ticket-G-2', url: 'https://claude.ai/code/session_g2', login: { name: 'c', email: null, config_dir: '/logins/c' }, at: minsAgo(26 * 60) }] }));
  t('DS-1430 AC2 a session whose ticket is not done is never counted either', `${!!items()[0]?.fyi} ${N.needsCount(standing()).shown}`, 'true 0');
  t('DS-1430 AC1 an account no email was recorded for is named by its login', items()[0]?.need.includes('cloud1430-ticket-G-2 https://claude.ai/code/session_g2 on login c'), true);
  t('DS-1430 AC3 "already gone" is one of its options, recorded with no text', items()[0]?.actions.some(([a]) => a === 'gone'), true);
  const gone = N.record({ word: 'cloud1430', ticket: items()[0].t.key, action: 'gone' });
  t('DS-1430 AC3 gone closes it, recording its sessions archived as done does',
    `${gone.ok} ${gone.line.endsWith('recorded all 2 sessions already gone, so it is off your list.')} ${items().length} ${JSON.parse(readFileSync(file, 'utf8')).sessions.sort().join()}`, 'true true 0 session_g1,session_g2');
}

// ---- DS-896: a ticket's blockers, read by desk-q, needs-you and queue.mjs watch from one helper, in the
// order they were added, whether the queue keeps them as the pipe-joined held_by or as the list holds.
{
  // H-1 was held behind Z-3, then Z-2, then Z-1 (added in that order, so not sorted); Z-3 has since left
  // the batch, so needs-you's item offers to free H-1 from it, naming the two blockers left.
  const running = { state: 'running', lane: 'A', stage: '3/9' };
  const park = { question: 'held by orchestrator: blocked by Z-3, Z-2, Z-1 — starts once their PRs merge', since: minsAgo(30) };
  const held = { state: 'parked', lane: 'A', dropped_link: 'Z-3', park };
  const zKeys = (s) => [...new Set(String(s ?? '').match(/Z-[12]/g) ?? [])].join();
  const readers = (name, ticket) => {
    put(name, { port: 5896, beat: 1, supervised: true, tickets: { 'Z-2': running, 'Z-1': running, 'H-1': { ...held, ...ticket } } });
    const r = loadRepos().find((x) => x.name === name);
    const deskQ = strip(ticketScreen(r, 'H-1'));
    const ny = N.collect({ word: name }).items.filter((i) => i.t.key === 'link:H-1:Z-3').map((i) => i.need).join(' ');
    const watch = spawnSync(process.execPath, [join(REAL_BIN, 'queue.mjs'), 'render'], { encoding: 'utf8',
      env: { ...process.env, ...env, DESK_QUEUE: join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json'), DESK_CONFIG: join(env.DESK_CONFIG_ROOT, 'repos', `acme__${name}`, 'config.md') } });
    const row = watch.stdout.split('\n').filter((l) => l.includes('H-1')).join(' ');
    return { deskQ: zKeys(deskQ), ny: zKeys(ny), watch: zKeys(row) };
  };
  const str = readers('str896', { held_by: 'Z-3|Z-2|Z-1' });
  const list = readers('list896', { holds: ['Z-3', 'Z-2', 'Z-1'] });
  t('DS-896 AC1 desk-q names the two blockers in the order they were added', str.deskQ, 'Z-2,Z-1');
  t('DS-896 AC2 needs-you names the same two, in the same order as desk-q', str.ny, str.deskQ);
  t('DS-896 AC3 queue.mjs watch names the same two, in the same order as desk-q', str.watch, str.deskQ);
  t('DS-896 AC4 blockers kept as the pipe-joined held_by read the same as the list', JSON.stringify(str), JSON.stringify(list));
}

// ---- issue-1384: plan-first work a session claimed is that session's; unclaimed past the wait, one item
{
  const lane = (m, extra = {}) => ({ ...parked('C', m, 'lane C — Feature with no Size, spans layers'), ...extra });
  const claim = (session, m) => ({ claim: { session, at: minsAgo(m) } });
  put('pf1384', { port: 4700, beat: 1, planFirstWait: 4, tickets: {
    'F-1': lane(600), 'F-2': lane(500), 'F-3': lane(30),
    'F-4': { ...lane(700), park: { ...lane(700).park, ...claim('sess-1384', 60) } },
    'F-5': parked('A', 300, 'Use the long copy or the short one?'),
    // A claimed park in any other lane is that session's too; once its uncommitted work is named, it is not.
    'F-6': { ...parked('A', 300, 'Which price?'), park: { ...parked('A', 300, 'Which price?').park, ...claim('sess-a', 60) } },
    'F-7': { ...parked('D', 300, 'lane D — its canvas is not on main'), park: { ...parked('D', 300, 'lane D — its canvas is not on main').park, ...claim('sess-d', 60) } },
    'F-8': { ...parked('A', 300, 'Which size?'), park: { ...parked('A', 300, 'Which size?').park, claim: { session: 'sess-x', at: minsAgo(900), dirty_at: minsAgo(10) } } },
  } });
  const r = () => loadRepos().find((x) => x.name === 'pf1384');
  const items = N.collect({ word: 'pf1384' }).items;
  const pf = items.find((i) => i.kind === 'plan-first');
  t('issue-1384 AC1 a plan-first ticket a session claimed is not listed', items.some((i) => i.t.key === 'F-4' || i.planFirst?.includes('F-4')), false);
  t('issue-1384 AC1 desk-q shows it as being worked in that session, not needing you', `${r().rows.find((x) => x.t.key === 'F-4').k} ${ticketScreen(r(), 'F-4', { width: 200 }).includes('Being worked in session sess-1384')}`, 'waiting true');
  t('issue-1384 AC1 its row says the session', repoScreen(r(), { width: 200 }).includes('being worked in session sess-1384'), true);
  t('issue-1384 AC2 unclaimed plan-first tickets past the wait are one item naming the count and the next step',
    `${items.filter((i) => ['F-1', 'F-2'].includes(i.t.key)).length} ${pf?.t.key} ${pf?.planFirst.join()} ${/^2 plan-first tickets wait for a session: F-1 and F-2/.test(pf?.need ?? '')} ${pf?.actions.map((a) => a[0]).join()} ${/start \/desk-ticket F-1 in /.test(pf?.actions[0][1] ?? '')}`,
    '0 plan-first F-1,F-2 true open,not-now true');
  t('issue-1384 AC2 one parked under the wait is not listed, and desk-q shows it waiting for a session',
    `${items.some((i) => i.t.key === 'F-3') || pf?.planFirst.includes('F-3')} ${r().rows.find((x) => x.t.key === 'F-3').k} ${ticketScreen(r(), 'F-3', { width: 200 }).includes('Waits for a session')}`, 'false waiting true');
  t('issue-1384 AC2 any other park is still its own item', items.some((i) => i.t.key === 'F-5'), true);
  t('issue-1384 AC1 a claimed park in lane A or D is not listed, so no resume is recommended on it',
    items.filter((i) => ['F-6', 'F-7'].includes(i.t.key) || (i.planFirst ?? []).some((k) => ['F-6', 'F-7'].includes(k))).length, 0);
  t('issue-1384 AC1 desk-q shows a claimed lane A or D park as worked in its session',
    ['F-6', 'F-7'].map((k) => `${r().rows.find((x) => x.t.key === k).k} ${ticketScreen(r(), k, { width: 200 }).includes(`Being worked in session sess-${k === 'F-6' ? 'a' : 'd'}`)}`).join(), 'waiting true,waiting true');
  t('issue-1384 a claimed park whose uncommitted work its question names is listed again', items.some((i) => i.t.key === 'F-8'), true);
  const c = N.needsCount(r());
  t('issue-1384 AC2 desk-q counts the plan-first item once, and draws both rows as needing you',
    `${c.shown} ${c.stepRows.map((x) => x.t.key).sort().join()}`, '3 F-1,F-2');
  const open = N.record({ word: 'pf1384', ticket: 'plan-first', action: 'open' });
  t('issue-1384 AC2 open says to run /desk-ticket on the first in a session, and records nothing', `${open.ok} ${/run \/desk-ticket F-1: it claims F-1/.test(open.line)} ${r().q.tickets['F-1'].state}`, 'true true parked');
  N.record({ word: 'pf1384', ticket: 'plan-first', action: 'not-now' });
  t('issue-1384 not-now puts the plan-first item off', N.collect({ word: 'pf1384' }).items.some((i) => i.kind === 'plan-first'), false);
  // AC3: once a pass drops the claim (claims.sh), the ticket is unclaimed again and joins the item.
  const qf = join(env.DESK_HOME, 'repos', 'acme__pf1384', 'queue.json');
  const q = JSON.parse(readFileSync(qf, 'utf8'));
  q.tickets['F-4'].park.claim = null;
  writeFileSync(qf, JSON.stringify(q));
  const back = N.collect({ word: 'pf1384' }).items.find((i) => i.kind === 'plan-first');
  t('issue-1384 AC3 a dropped claim returns the ticket to the unclaimed rule, bringing the put-off item back', back?.planFirst.join(), 'F-1,F-2,F-4');
  // One alone past the wait is the same item, naming the count of one and the next step.
  put('pf1384b', { port: 4701, beat: 1, planFirstWait: 4, tickets: { 'G-1': lane(600), 'G-2': lane(20) } });
  const one = N.collect({ word: 'pf1384b' }).items;
  const pf1 = one.find((i) => i.kind === 'plan-first');
  t('issue-1384 AC2 one unclaimed plan-first ticket past the wait is the plan-first item, naming the count and the next step',
    `${one.map((i) => i.t.key).join()} ${/^1 plan-first ticket waits for a session: G-1\. No session has claimed it /.test(pf1?.need ?? '')} ${pf1?.actions[0][1].replace(/ in .*;/, ';')}`,
    'plan-first true start /desk-ticket G-1; it claims G-1');
  const open1 = N.record({ word: 'pf1384b', ticket: 'plan-first', action: 'open' });
  t('issue-1384 AC2 open on one names no others', /it claims G-1\.$/.test(open1.line), true);
  // The digest asks what needs-you lists, and a not-now there puts the digest's question off too.
  const { putOffQuestions, askAgain } = await import('../desk/bin/digest.mjs');
  const dr = { slug: 'acme__pf1384b', state: join(env.HOME, '.desk-autopilot', 'acme__pf1384b'), queue: join(env.DESK_HOME, 'repos', 'acme__pf1384b', 'queue.json') };
  const asked = () => digestQuestions(dr).filter((x) => x.kind === 'plan-first' || ['G-1', 'G-2'].includes(x.ticket)).map((x) => `${x.kind}:${x.text.split(':')[0]}`).join();
  t('issue-1384 the digest asks the one plan-first question needs-you lists', asked(), 'plan-first:1 plan-first ticket waits for a session');
  N.record({ word: 'pf1384b', ticket: 'plan-first', action: 'not-now' });
  t('issue-1384 a not-now in needs-you puts the digest\'s plan-first question off, and lists it as put off',
    `${asked() || 'none'} ${putOffQuestions(dr).map((x) => `${x.question}=${x.tickets.join()}`).join()}`, 'none 1 plan-first ticket waits for a session=G-1');
  t('issue-1384 the digest\'s ask-again on it brings the plan-first item back in both',
    `${askAgain({ slug: 'acme__pf1384b', ticket: 'G-1', list: [dr] }).ok} ${asked()} ${N.collect({ word: 'pf1384b' }).items.some((i) => i.kind === 'plan-first')}`,
    'true plan-first:1 plan-first ticket waits for a session true');
  // Every unclaimed one past the wait is in the one item, a ticket holding others behind it included.
  put('pf1384c', { port: 4702, beat: 1, planFirstWait: 4, tickets: { 'H-1': lane(600), 'H-2': lane(500), 'H-9': behind('H-9', 'H-2') } });
  const three = N.collect({ word: 'pf1384c' }).items;
  t('issue-1384 AC2 a plan-first ticket with one held behind it is in the one item, which counts it',
    `${three.map((i) => i.t.key).join()} ${three[0]?.planFirst?.join()} ${three[0]?.behind} ${/1 ticket waits behind this/.test(three[0]?.need ?? '')}`, 'plan-first H-1,H-2 1 true');
}
// ---- an action recorded on a park answers its ask in that repo's ticket ledger, by the person, in the
// session named where one is; with that repo's ledger lever off, nothing is written.
{
  const { fold, ledgerPaths } = await import('../desk/bin/ticket-ledger.mjs');
  const { readAsks } = await import('../desk/bin/ask-ledger.mjs');
  // From the clock now, not NOW: this block runs minutes into the suite, and the latency it checks
  // is measured against the real time of the answer.
  const since = new Date(Date.now() - 90 * 60000).toISOString();
  const repoDir = (name) => join(env.DESK_HOME, 'repos', `acme__${name}`);
  put('asked', { port: 5910, beat: 1, supervised: true, levers: 'ledger', tickets: { 'K-1': { state: 'parked', lane: 'A', park: { question: 'Which tier?', since } } } });
  put('unasked', { port: 5920, beat: 1, supervised: true, tickets: { 'U-1': { state: 'parked', lane: 'A', park: { question: 'Which tier?', since } } } });
  const had = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-ny';
  const k = N.record({ word: 'asked', ticket: 'K-1', action: 'resume', text: 'the free tier' });
  const u = N.record({ word: 'unasked', ticket: 'U-1', action: 'resume', text: 'the free tier' });
  if (had === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = had;
  const ask = readAsks(fold(repoDir('asked'))).find((a) => a.key === 'K-1');
  t('a resume on a park answers its ask, by the person, in the session it came from', `${k.ok} ${ask?.ask} ${ask?.answered?.by} ${ask?.answered?.session}`, `true K-1:${since} person sess-ny`);
  t('its latency runs from the park', Math.abs(ask?.answered?.latency_s - 90 * 60) < 120, true);
  t('the line says nothing of the ledger when it was written', `${!!ask?.answered} ${k.line.includes('ask ledger')}`, 'true false');
  t('a repo whose ledger lever is off gets no ask from it', `${u.ok} ${existsSync(ledgerPaths(repoDir('unasked')).events)} ${!!ask?.answered}`, 'true false true');
}

// ---- DS-1063: the person-use mode held past person-use-max-h is one item for the repo
{
  const lifted = { on: true, since: minsAgo(150), calm_since: null, gb: 14, cpu: 2, floor: 1, lifted: true, max_h: 2, why: 'keyboard or mouse input 40 s ago, within person-idle-min 5' };
  put('pu1063', { port: 5930, beat: 1, supervised: true, batch: { person_use: lifted }, tickets: { 'P-1': { state: 'triaged', lane: 'A' } } });
  put('pu1063b', { port: 5931, beat: 1, supervised: true, batch: { person_use: { ...lifted, since: minsAgo(30), lifted: undefined, max_h: undefined } }, tickets: { 'P-1': { state: 'triaged', lane: 'A' } } });
  const holds = (w, now = NOW) => N.collect({ word: w, now }).items.filter((i) => i.kind === 'person-use-hold');
  // This process read the machine profile once, before this block, so the row is set on that read.
  const { machineProfile } = await import('../desk/bin/desk-env.mjs');
  const sizing = machineProfile().sizing;
  sizing['person-use'] = { value: 'on', why: 'x' };
  const h = holds('pu1063');
  const shown = loadRepos().find((r) => r.slug === 'acme__pu1063').repo;
  t('DS-1063 AC2 one item names the repo, the hours held and the reason', `${h.length} ${h[0]?.need.split(', so desk')[0]} ${h[0]?.need.includes('keyboard or mouse input 40 s ago')}`,
    `1 "you're using this computer" held ${shown}'s local cap at 1 for 2.5 h, past person-use-max-h 2 true`);
  t('DS-1063 AC2 it offers the baseline rows and person-use=off', ['desk-env machine set person-baseline-gb=<GB> person-baseline-cpu=<cores>', 'desk-env machine set person-use=off'].every((c) => h[0]?.need.includes(c)), true);
  t('DS-1063 AC4 a mode on for less than person-use-max-h raises no item', holds('pu1063b').length, 0);
  const counted = () => N.leftText({ repos: loadRepos() }).match(/^desk-q counts (\d+) /)?.[1];
  const one = counted();
  const pq = join(env.DESK_HOME, 'repos', 'acme__pu1063', 'batches', 'PU-2', 'queue.json');
  mkdirSync(dirname(pq), { recursive: true });
  mkdirSync(join(env.HOME, '.desk-autopilot', 'acme__pu1063', 'batches', 'PU-2'), { recursive: true });
  // The named batch went on at a later pass than the standing one, so its record has its own since.
  writeFileSync(pq, JSON.stringify({ version: 1, batch: 'pu2-batch', concurrency: 1, person_use: { ...lifted, since: minsAgo(140) }, tickets: {} }));
  t('DS-1063 two lifted batches of one repo: one item, counted once in left',
    `${N.needsCount(loadRepos().find((r) => r.slug === 'acme__pu1063' && !r.batch)).items.some((s) => s.item.kind === 'person-use-hold')} ${holds('pu1063').length} ${counted() === one}`, 'true 1 true');
  const done = N.record({ word: 'pu1063', ticket: 'person-use-hold', action: 'done' });
  t('DS-1063 done records nothing and says what clears it', `${done.ok} ${/once it is off; done records nothing/.test(done.line)} ${holds('pu1063').length}`, 'true true 1');
  delete sizing['person-use'];
  t('DS-1063 with person-use off on this machine, a stale lifted record raises nothing', holds('pu1063').length, 0);
  sizing['person-use'] = { value: 'on', why: 'x' };
  const putOff = (w) => Number(N.leftText({ word: w, repos: loadRepos() }).match(/ (\d+) put off with not-now/)?.[1] ?? 0);
  const off = putOff('pu1063');
  N.record({ word: 'pu1063:PU-2', ticket: 'person-use-hold', action: 'not-now' });
  t('DS-1063 not-now in the named batch holds while the hours tick on, there and in the repo\'s list, and left counts it put off once',
    `${holds('pu1063', NOW + 30 * 60000).length} ${holds('pu1063:PU-2', NOW + 30 * 60000).length} ${Number(counted()) === Number(one) - 1} ${putOff('pu1063') - off}`, '0 0 true 1');
  // The reverse: not-now in the repo's list, whose record is the standing batch's, holds in the named batch.
  const pv = { ...lifted, since: minsAgo(160) };
  put('pv1063', { port: 5932, beat: 1, supervised: true, batch: { person_use: pv }, tickets: { 'P-1': { state: 'triaged', lane: 'A' } } });
  const vq = join(env.DESK_HOME, 'repos', 'acme__pv1063', 'batches', 'PV-3', 'queue.json');
  mkdirSync(dirname(vq), { recursive: true });
  mkdirSync(join(env.HOME, '.desk-autopilot', 'acme__pv1063', 'batches', 'PV-3'), { recursive: true });
  writeFileSync(vq, JSON.stringify({ version: 1, batch: 'pv3-batch', concurrency: 1, person_use: { ...pv, since: minsAgo(140) }, tickets: {} }));
  const pvOff = putOff('pv1063');
  t('DS-1063 the repo with two batches of different since lists the hold in both scopes', `${holds('pv1063').length} ${holds('pv1063:PV-3').length}`, '1 1');
  N.record({ word: 'pv1063', ticket: 'person-use-hold', action: 'not-now' });
  t('DS-1063 not-now in the repo\'s list holds in its named batch, put off once',
    `${holds('pv1063').length} ${holds('pv1063:PV-3').length} ${putOff('pv1063') - pvOff}`, '0 0 1');
  delete sizing['person-use'];
}

// ---- issue-1933: a conflict desk already resolved is no step of the person's, and done clears one once it is gone.
{
  const conflicted = 'it has a merge conflict with its base';
  const draftAt = (pr, head, undraft, more = {}) => { const d = draftPr(pr, passed, { action: `resolve the conflict on #${pr}; it then needs a fresh review`, pr, ...undraft }); return { ...d, ...more, pr_status: { ...d.pr_status, head, ...(more.pr_status ?? {}) } }; };
  const dirty = { mergeable: 'CONFLICTING', mergeState: 'DIRTY' };
  const spent = [{ try: 1, head: 'h0', kind: 'conflict' }, { try: 2, head: 'h1', kind: 'conflict' }];
  put('c1933', { port: 5933, beat: 1, supervised: true, merge: 'yes', tickets: {
    // The fixture PR: conflict try 1 of 2 pushed a new head, which GitHub reads MERGEABLE.
    'C-1': draftAt(191, 'h191new', { call: 'conflict', why: conflicted, sha: 'h191old' }, { fix_tries: [{ try: 1, of: 2, pr: 191, head: 'h191old', kind: 'conflict' }] }),
    // In conflict at its recorded head, §3 letting a conflict try go and none made yet.
    'C-2': draftAt(192, 'h192', { call: 'conflict', why: conflicted, sha: 'h192' }, { pr_status: dirty }),
    // In conflict where §3 lets no conflict try go: the person's.
    'C-3': draftAt(193, 'h193', { call: 'person', why: conflicted, sha: 'h193' }, { pr_status: dirty }),
    'C-4': draftAt(194, 'h194', { call: 'person', why: conflicted, sha: 'h194' }, { pr_status: dirty }),
    // Out of draft and out of conflict tries.
    'C-5': { ...greenPr(195, { fix_tries: spent }), pr_status: { ...greenPr(195).pr_status, ...dirty } },
    // merge-tree found a conflict at the very head GitHub calls MERGEABLE.
    'C-6': draftAt(196, 'h196', { call: 'person', why: conflicted, sha: 'h196' }, { pr_status: { ...dirty, base_head: 'b', tree_merge: { head: 'h196', base_head: 'b', files: ['a.js'] } } }),
    // Its conflict try spent, the head moved and still in conflict: the person's still.
    'C-7': draftAt(197, 'h197new', { call: 'conflict', why: conflicted, sha: 'h197' }, { pr_status: dirty, fix_tries: spent }),
    // A record carrying a clean merge-tree read at its new head is read as resolved whatever GitHub's answer:
    // the pass writes one only beside a MERGEABLE it confirms (fix-tries.mjs confirmMergeable), and this
    // holds conflictGoneAt to merge-tree's answer rather than to that MERGEABLE.
    'C-8': draftAt(198, 'h198new', { call: 'conflict', why: conflicted, sha: 'h198' }, { pr_status: { mergeable: 'UNKNOWN', mergeState: 'UNKNOWN', base_head: 'b', tree_merge: { head: 'h198new', base_head: 'b', files: [] } }, fix_tries: [{ try: 1, of: 2, pr: 198, head: 'h198', kind: 'conflict' }] }),
  } });
  const c1933 = () => Object.fromEntries(N.collect({ word: 'c1933' }).items.map((i) => [i.t.key, i]));
  const listed = c1933();
  t('issue-1933 AC1 a draft whose conflict a try resolved, its new head mergeable, is no item', 'C-1' in listed, false);
  const cr = loadRepos().find((x) => x.slug === 'acme__c1933');
  const row = (k) => { const x = [...cr.rows, ...cr.prs].find((y) => y.t.key === k); return `${x?.k} ${rowText(cr, x)}`; };
  t('issue-1933 AC1 desk-q shows it moving, a review try next', row('C-1'), 'merging #191 · no merge driver is running · draft · conflict resolved at its new head, a review try is next');
  t('issue-1933 AC1 one whose new head merge-tree read clean onto its base is no item, on merge-tree\'s answer alone', `${'C-8' in listed} ${row('C-8')}`, 'false merging #198 · no merge driver is running · draft · conflict resolved at its new head, a review try is next');
  t('issue-1933 AC2 a draft in conflict with a conflict try left and allowed is no item', 'C-2' in listed, false);
  t('issue-1933 AC2 desk-q shows the try going to a worker', row('C-2').startsWith('merging #192 · no merge driver is running · merge conflict with') && row('C-2').endsWith('the next pass sends it to a worker, try 1 of 2'), true);
  t('issue-1933 AC2 none of its items says only you can do this step for a conflict while a try is left',
    Object.values(listed).filter((i) => ['C-1', 'C-2'].includes(i.t.key) || (i.actions ?? []).some((a) => /only a person can do this step/.test(a[1] ?? ''))).map((i) => i.t.key).sort().join(), 'C-3,C-4,C-5,C-6,C-7');
  t('issue-1933 negative control: one §3 gives no conflict try, or whose tries are spent, is still the person\'s', ['C-3', 'C-5', 'C-7'].map((k) => `${k}:${listed[k]?.kind}`).join(), 'C-3:pr,C-5:pr,C-7:pr');
  // AC3: done once the conflict is gone clears it, unmerged.
  onGitHub(193, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h193new', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', body: '' });
  const d193 = N.record({ word: 'c1933', ticket: 'C-3', action: 'done' });
  const q193 = queueOf('c1933').tickets['C-3'];
  t('issue-1933 AC3 done on a draft whose conflict is gone clears it while the PR is unmerged', `${d193.ok} ${d193.line}`,
    'true c1933 C-3: GitHub reads PR #193 mergeable at h193new, so its conflict is gone and it is off your list; the next pass gives it a review try at its new head.');
  t('issue-1933 AC3 it records the mergeable head and the resolved conflict', `${q193.pr_status.mergeable} ${q193.pr_status.head} ${q193.undraft.call} ${q193.undraft.sha}`, 'MERGEABLE h193new resolved h193new');
  t('issue-1933 AC3 it is listed no more', 'C-3' in c1933(), false);
  onGitHub(195, { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: 'h195b', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', body: '' });
  const d195 = N.record({ word: 'c1933', ticket: 'C-5', action: 'done' });
  t('issue-1933 AC3 done on a ready PR out of conflict tries clears it once GitHub reads it mergeable', `${d195.ok} ${'C-5' in c1933()}`, 'true false');
  onGitHub(194, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h194', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', body: '' });
  const d194 = N.record({ word: 'c1933', ticket: 'C-4', action: 'done' });
  t('issue-1933 negative control: done while GitHub still reads a conflict is refused', `${d194.ok} ${/GitHub still shows PR #194 unmerged/.test(d194.line)} ${'C-4' in c1933()}`, 'false true true');
  onGitHub(196, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h196', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', body: '' });
  const d196 = N.record({ word: 'c1933', ticket: 'C-6', action: 'done' });
  t('issue-1933 negative control: done where merge-tree found a conflict at that head is refused', `${d196.ok} ${'C-6' in c1933()}`, 'false true');
  // A draft §3 lets a conflict try go for, its one try made at this head, and one the person holds in draft until another PR merges.
  const atHead = [{ try: 1, head: 'h199', kind: 'conflict', files: ['src/cart.ts'] }];
  put('c2087', { port: 5987, beat: 1, supervised: true, merge: 'yes', tickets: {
    'C-9': draftAt(199, 'h199', { call: 'conflict', why: conflicted, sha: 'h199' }, { pr_status: dirty, fix_tries: atHead }),
    'C-10': draftAt(200, 'h199', { call: 'held', why: 'it was put back to draft', sha: 'h199' }, { pr_status: dirty, fix_tries: atHead, draft_hold: { pr: 200, repo: 'acme/web', n: 9, reason: 'web ships first', at: at2019 } }),
  } });
  const c2087 = () => Object.fromEntries(N.collect({ word: 'c2087' }).items.map((i) => [i.t.key, i.need]));
  t('DS-2087 a draft with no conflict try left is the person\'s, held until another PR or not', ['C-9', 'C-10'].map((k) => /^PR #\d+ is in conflict with main/.test(c2087()[k])).join(), 'true,true');
  // The files it conflicts on now are named at any try count, and after whatever other reason leads.
  const now2087 = (pr) => ({ fix_tries: [{ try: 1, head: `h${pr}`, kind: 'conflict' }], conflict_now: { pr, head: `h${pr}`, files: ['src/a.ts', 'src/b.ts'] } });
  const inConflict = (x, more = {}) => ({ ...x, ...now2087(x.result.pr), pr_status: { ...x.pr_status, head: `h${x.result.pr}`, ...dirty, ...more } });
  put('c2087n', { port: 5988, beat: 1, supervised: true, merge: 'yes', tickets: {
    'N-1': inConflict(greenPr(301)),
    'N-2': inConflict(stuckPr(302, passed, { why: 'still in conflict with main after 1 fix try: src/a.ts, src/b.ts' })),
    'N-3': inConflict(stuckPr(303, passed, { why: 'review not clean after 2 fix tries: 1 P1 — P1: src/a.ts:4 the total is wrong' })),
    'N-4': inConflict(stuckPr(304, passed, { why: 'review feedback still open after 2 fix tries: 1 unresolved thread — src/a.ts:9 "P1 rename this"' })),
    'N-5': inConflict(draftAt(305, 'h305', { call: 'held', why: 'it was put back to draft', sha: 'h305' })),
    'N-6': { ...inConflict(stuckPr(306, passed, { why: 'review not clean after 2 fix tries' })), fix_tries: [] },
    'N-7': { ...inConflict(stuckPr(307, passed, { why: 'review not clean after 2 fix tries: 1 P1 — P1: web/package.json:4 conflicts with its lockfile' })), conflict_now: { pr: 307, head: 'h307', files: ['package.json', 'web/package.json'] } },
    'N-8': { ...inConflict(stuckPr(308, passed, { why: 'review not clean after 2 fix tries (1 conflict, 1 review): 1 P1 — P1: src/a.ts:9 the total is wrong' })), conflict_now: { pr: 308, head: 'h308', files: ['src/a.ts'] } },
  } });
  const n2087 = Object.fromEntries(N.collect({ word: 'c2087n' }).items.map((i) => [i.t.key, i.need]));
  t('DS-2087 AC5 a conflict spent below the repair cap names its files, its reason the conflict\'s or none recorded',
    ['N-1', 'N-2'].map((k) => /^PR #\d+ is in conflict with main in src\/a\.ts, src\/b\.ts, and /.test(n2087[k]) && n2087[k].match(/src\/a\.ts/g).length === 1).join(), 'true,true');
  t('DS-2087 AC5 so does an item another reason leads: its review, its feedback, a draft the person holds',
    ['N-3', 'N-4', 'N-5'].map((k) => /[.] It is also in conflict with main in src\/a\.ts, src\/b\.ts: resolve that on its branch too\.$/.test(n2087[k])).join(), 'true,true,true');
  t('DS-2087 a file whose path is part of a longer one the item names is still named', /web\/package\.json:4 conflicts.* It is also in conflict with main in package\.json, web\/package\.json: resolve that/.test(n2087['N-7']) || n2087['N-7'], true);
  t('DS-2087 a review whose tries count a conflict fix, its finding in the only conflicting file, still says the conflict',
    /\(1 conflict fix, 1 review fix\).*src\/a\.ts:9 the total is wrong.* It is also in conflict with main in src\/a\.ts: resolve that on its branch too\.$/.test(n2087['N-8']) || n2087['N-8'], true);
  t('DS-2087 negative control: with a conflict try left, the item does not name it', /conflict/.test(n2087['N-6'] ?? 'conflict'), false);
  // A held draft is put off by its words, so its conflict moving to another file, or going, brings nothing back.
  const heldWith = (conflict_now) => { const q = queueOf('c2087n'); q.tickets['N-5'].conflict_now = conflict_now; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__c2087n', 'queue.json'), JSON.stringify(q)); return N.collect({ word: 'c2087n' }).items.some((i) => i.t.key === 'N-5'); };
  const files2087 = (...files) => ({ pr: 305, head: 'h305', files });
  const off2087 = N.record({ word: 'c2087n', ticket: 'N-5', action: 'not-now' });
  t('DS-2087 a held draft put off stays off while its conflicting files change', `${off2087.ok} ${[files2087('src/a.ts', 'src/b.ts'), files2087('src/c.ts'), null].map(heldWith).join()}`, 'true false,false,false');
  onGitHub(199, { state: 'OPEN', mergedAt: null, isDraft: true, headRefOid: 'h199new', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', body: '' });
  const d199 = N.record({ word: 'c2087', ticket: 'C-9', action: 'done' });
  t('DS-2087 done once it is resolved clears it, for a review try at its new head', `${d199.ok} ${queueOf('c2087').tickets['C-9'].undraft.call} ${'C-9' in c2087()}`, 'true resolved false');
}

// ---- DS-929 AC1: every in-process collect and refresh above ran on injected repos and reads, and started
// no gh, git, desk-jira or launchctl process.
t('DS-929 AC1 no collect or refresh on the stubs started a gh, git, desk-jira or launchctl process', startedOnStubs.join(' | '), '');
t('DS-929 AC2 every CLI command still has a run end to end', [...cliRan].sort().join(), 'ask,ask-status,claim,false-alarm,left,list,queued,record');

// DS-1164: the standing promotion item, as the pass left it in the standing batch's promotion.json.
{
  const SHA = '1'.repeat(40);
  const standing = (name, port, row, rec) => {
    put(name, { port, beat: 1, promotionRef: 'origin/production', standing: row, tickets: { 'P-1': { state: 'triaged', lane: 'A' } } });
    writeFileSync(join(env.HOME, '.desk-autopilot', `acme__${name}`, 'promotion.json'), JSON.stringify(rec));
    return N.collect({ word: name }).items.filter((i) => ['promote', 'promotion-refused'].includes(i.kind));
  };
  const rec = { standing: { sha: SHA, from: '2'.repeat(40), target: 'origin/production', prs: 3, loose: 0, oldest_at: new Date(Date.now() - 5 * 3600000).toISOString(), at: new Date().toISOString() } };
  const on = standing('promo1164', 7164, 'on', rec);
  t('DS-1164 AC1 one standing item reads Promote: N PRs, oldest X h, with the main SHA', on.map((i) => `${i.t.key} ${i.need}`).join(' | '),
    `promote:acme__promo1164:${SHA}@origin/production Promote: 3 PRs, oldest 5 h, main ${SHA.slice(0, 12)} to origin/production. main is green at that commit, and only that commit is promoted`);
  t('DS-1164 AC1 it offers go and not-now', on[0]?.actions.map((a) => a[0]).join(), 'go,not-now');
  t('DS-1164 with the row off there is no item', standing('promooff1164', 7165, 'off', rec).length, 0);
  t('DS-1164 AC7 with no standing record (main red) there is no item', standing('promored1164', 7166, 'on', { standing: null }).length, 0);
  t('DS-1164 a SHA already promoted lists no item', standing('promodone1164', 7167, 'on', { ...rec, approvals: [{ repo: 'acme__promodone1164', sha: SHA, target: 'origin/production', by: 'Ben', at: 'x', promoted_at: 'y' }] }).length, 0);
  // go on a SHA the repo root does not have: the go is recorded, and the promotion refused.
  const go = N.record({ word: 'promo1164', ticket: `promote:acme__promo1164:${SHA}@origin/production`, action: 'go' });
  t('DS-1164 AC5 go on a SHA not on main is recorded and refused', `${go.ok} ${/go recorded for 111111111111 to origin\/production by .*, and the promotion was refused: 111111111111 is no longer on origin\/main/.test(go.line)}`, 'false true');
  const after = N.collect({ word: 'promo1164' }).items.filter((i) => ['promote', 'promotion-refused'].includes(i.kind));
  t('DS-1164 AC5 one item says why, in place of the standing item', after.map((i) => i.t.key).join(), 'promote:acme__promo1164:refused');
  const done = N.record({ word: 'promo1164', ticket: 'promote:acme__promo1164:refused', action: 'done' });
  t('DS-1164 done clears the refusal', `${done.ok} ${N.collect({ word: 'promo1164' }).items.filter((i) => i.kind === 'promotion-refused').length}`, 'true 0');
  // A pass moved the item on to a newer SHA between the list and the go: the go finds nothing to promote.
  const NEWER = '3'.repeat(40);
  standing('promomoved1164', 7168, 'on', { standing: { ...rec.standing, sha: NEWER } });
  const stale = N.record({ word: 'promomoved1164', ticket: `promote:acme__promomoved1164:${SHA}@origin/production`, action: 'go' });
  const kept = JSON.parse(readFileSync(join(env.HOME, '.desk-autopilot', 'acme__promomoved1164', 'promotion.json'), 'utf8'));
  t('DS-1164 AC2 a go on the SHA shown, after a pass moved the item on, records and promotes nothing', `${stale.ok} ${(kept.approvals ?? []).length}`, 'false 0');
  // The same SHA, but a pass rewrote the item for another target: the go on the target shown finds nothing.
  standing('promoretarget1164', 7169, 'on', { standing: { ...rec.standing, target: 'origin/release' } });
  const moved = N.record({ word: 'promoretarget1164', ticket: `promote:acme__promoretarget1164:${SHA}@origin/production`, action: 'go' });
  const keptT = JSON.parse(readFileSync(join(env.HOME, '.desk-autopilot', 'acme__promoretarget1164', 'promotion.json'), 'utf8'));
  t('DS-1164 AC6 a go on the target shown, after a pass moved the item to another target, records and promotes nothing', `${moved.ok} ${(keptT.approvals ?? []).length}`, 'false 0');
}
}

// ---- DS-1140 AC1: a dead root of the wait graph holding tickets is one item, with the break its rule recommends
// Last, so no check above counts its world among every repo's.
{
  const heldOn = (by, m, more = {}) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge`, since: minsAgo(m) }, ...more });
  const world = (deadRoots) => put('deadroot', { port: 4120, beat: 1, supervised: true, deadRoots, tickets: {
    'DR-1': heldOn('LATE-1', 30, { held_outside: 'LATE-1' }), 'DR-2': heldOn('LATE-1', 20, { held_outside: 'LATE-1' }), 'DR-3': heldOn('DR-1', 10),
  }, triage: { 'DR-1': { blockers: [{ key: 'LATE-1', category: 'new', priority: 'Post-launch', summary: 'Ship the archive' }] } } });
  world('on');
  const dead = N.collect({ word: 'deadroot' }).items.filter((i) => i.kind === 'dead-root');
  t('DS-1140 AC1 a dead root holding three tickets is one item', dead.map((i) => `${i.t.key} ${i.behind}`).join(), 'dead-root:LATE-1 3');
  t(`DS-1140 AC1 it names the root, why it is dead and what waits on it (${dead[0]?.need})`,
    dead[0]?.need.startsWith('LATE-1 ("Ship the archive") will not clear by itself: it is post-launch (priority Post-launch), and DR-1, DR-2 and DR-3 wait behind it.'), true);
  t('DS-1140 AC1 with the break its rule recommends, and the command that frees each ticket held on it directly',
    /Recommended break: release the tickets behind it from LATE-1, or bring LATE-1 before launch if they truly need it \(queue\.mjs [^;]*DR-1[^;]*; queue\.mjs [^)]*DR-2/.test(dead[0]?.need ?? ''), true);
  t('DS-1140 AC1 its contract carries the break as the recommendation', dead[0]?.contract?.recommendation, 'release the tickets behind it from LATE-1, or bring LATE-1 before launch if they truly need it');
  t('DS-1140 AC1 desk-q counts it once', N.needsCount(loadRepos().find((r) => r.name === 'deadroot')).items.filter((s) => s.item.kind === 'dead-root').length, 1);
  t('DS-1140 AC1 done records nothing, and says when it goes', N.record({ word: 'deadroot', ticket: 'dead-root:LATE-1', action: 'done' }).ok, true);
  // not-now is kept for the root while it stays dead, in the standing batch's register, so the list and the
  // count both leave it out, even once the free command for a held ticket reads differently. It holds
  // tickets, so the not-now names its owner (DS-1112), and without one nothing is recorded.
  t('DS-1140 not-now on a dead root with no owner is refused, as on any item holding tickets',
    /it holds 3 tickets, so putting it off names who owns it/.test(N.record({ word: 'deadroot', ticket: 'dead-root:LATE-1', action: 'not-now' }).line), true);
  t('DS-1140 not-now on a dead root naming its owner is recorded', N.record({ word: 'deadroot', ticket: 'dead-root:LATE-1', action: 'not-now', text: 'Ben Lavender' }).ok, true);
  const q =queueOf('deadroot'); q.tickets['DR-2'].held_outside = null; writeFileSync(join(env.DESK_HOME, 'repos', 'acme__deadroot', 'queue.json'), JSON.stringify(q));
  t('DS-1140 not-now on a dead root holds in the list and the count',
    `${N.collect({ word: 'deadroot' }).items.some((i) => i.kind === 'dead-root')} ${N.needsCount(loadRepos().find((r) => r.name === 'deadroot')).items.some((s) => s.item.kind === 'dead-root')}`, 'false false');
  // A ticket in another repo held behind DR-3 waits on the same root: answering it there, a scope that
  // loads only that repo, still finds the root through the first repo's batch on disk.
  put('deadroot2', { port: 4121, beat: 1, supervised: true, deadRoots: 'on', tickets: { 'DQ-1': heldOn('DR-3', 5, { held_outside: 'DR-3' }) } });
  t('DS-1140 a dead root reached through another repo is listed there, and an answer in that repo finds it',
    `${N.collect({ word: 'deadroot2' }).items.filter((i) => i.kind === 'dead-root').map((i) => i.t.key).join()} ${N.record({ word: 'deadroot2', ticket: 'dead-root:LATE-1', action: 'done' }).ok}`, 'dead-root:LATE-1 true');
  world('shadow');
  t('DS-1140 at shadow needs-you lists no dead root', N.collect({ word: 'deadroot' }).items.some((i) => i.kind === 'dead-root'), false);
}


// ---- DS-1521 AC5, the recurrence check: every item the suite built, of every kind, states the thing to
// resolve rather than a placeholder label; open review feedback offers an option desk carries out, and
// done is never recommended beside one; and every done says what desk checks once it is said.
// Each part lists the kinds it builds, and every kind needs-you.mjs returns must be in one part's list, so a
// kind added to the code, or one a part stops building, fails here.
{
  // The kinds no other block lists, built here so either part reads them.
  put('kinds1521', { port: 4799, beat: 1, supervised: true, remindAfter: '1',
    batch: { ticketless_prs: [{ pr: 9, title: 'x', branch: 'feat/x', since: null, waiting_on: ['mousedown'], asked_at: { mousedown: minsAgo(30 * 1440) } }], base_red: { branch: 'main', since: minsAgo(120), repair_wait: { key: 'base-red-main', since: minsAgo(60), every_ms: 60000, why: 'no slot is free' } } },
    tickets: { 'K-1': { state: 'triaged', lane: 'A' } }, triage: { 'K-1': { priority_proposal: { label: 'urgent', line: 'Priority: P1', to: 'High' } } } });
  N.collect({ word: 'kinds1521' });
  // A login yet to trust a checkout needs a signed-in login folder to list, so its item is built from its
  // builder, as trustItems builds it for each login untrustedByLogin names.
  const kr = loadRepos(Date.now(), 'kinds1521').find((b) => b.q);
  if (kr) { const ti = NY.trustItem(kr, { name: 'work' }, [{ slug: 'acme__kinds1521', fix: 'claude --trust' }]); SEEN.push({ r: ti.r, t: ti.t, ...ti.item }); }
  if (kr) { const oi = NY.loginOwnerItem(kr, [{ n: 2, name: 'work', tool: 'claude', account: 'work@example.test' }]); SEEN.push({ r: oi.r, t: oi.t, ...oi.item }); }
  // So is a stopped Codex login's, which needs a login folder too: blocked, and held after slow starts.
  if (kr) for (const stop of [{ kind: 'mismatch', reason: 'startup model mismatch', at: 1, file: '/l/x' }, { kind: 'slow', count: 3, until: 2, at: 1, file: '/l/y' }]) {
    const ci = NY.codexStopItem(kr, { name: 'work' }, stop); SEEN.push({ r: ci.r, t: ci.t, ...ci.item });
  }
  if (kr) { const ri = NY.codexRefusedItem(kr, { at: null, policy: 'p.mjs', why: 'w', fix: null, text: 'p.mjs refused the Codex call: w; arguments: exec' }); SEEN.push({ r: ri.r, t: ri.t, ...ri.item }); }
  if (kr) { const fi = NY.codexFallbackItem(kr, { at: null, subs: { 'gpt-5.6-sol': 'gpt-6.1-sol' }, models: ['gpt-6.1-sol'] }); SEEN.push({ r: fi.r, t: fi.t, ...fi.item }); }
  if (kr) { const hi = NY.triageRouteItem(kr, { at: null, route: 'Claude work', why: 'it is signed out', fix: 'Sign it in' }); SEEN.push({ r: hi.r, t: hi.t, ...hi.item }); }
  if (kr) { const pi = NY.admissionPairItem(kr, { slug: 'acme__kinds1521', n: 5, since: '2026-12-29T00:00:00.000Z', last: { ticket: 'K-1', kind: 'scope', codex: { verdict: null, why: 'w' } } }); SEEN.push({ r: pi.r, t: pi.t, ...pi.item }); }
  if (kr) { const oi = NY.routeHoldItem(kr, 'claude-1', { label: 'Claude work', reason: 'w', since: null }, [['K-1', { batch: null }]]); SEEN.push({ r: oi.r, t: oi.t, ...oi.item }); }
  const PLACEHOLDER = /(\S+'s|\bthe) review body(?=[.;,]|$| —)|its text was not recorded/;
  const SETTLES = ['fix', 'reply', 'accept', 'hand'];
  // done names what desk reads, or that it reads nothing, and what follows when the step does not show.
  const CHECKS = /\b(reads?|checks?|checked|finds?|records?|notes?|drops?|leaves?|goes|lifts?|clears?|starts?|sends?)\b/;
  const AFTER = /\b(stays?|until|once|while|again|unless|not caught|nothing reads|off your list|no longer|otherwise|comes? back|new reason)\b/;
  // The options that only record or put off: an item offering nothing else has no action desk carries out.
  // drop is an action (it takes the ticket out of its batch); resume carries only the person's own
  // instruction, so a done recommended beside it, for a step only the person takes on GitHub, stands.
  const BOOKKEEPING = ['done', 'not-now', 'waiting', 'gone'];
  const ON_THEIR_WORD = ['resume'];
  // The kinds whose step only the person can take outside desk, so done (on its stated check) and
  // not-now are rightly all they offer: a kind not named here that offers only those fails, so a new
  // kind is offered an action desk carries out or is named here, with the step that keeps it outside.
  const OUTSIDE = {
    'base-sync': 'a push its hook refused, or a base missing on origin, fixed by hand',
    'base-fix-start': 'a conflict or merged-tree check resolved by hand in the base worktree',
    'browser-signin': 'signing the shared browser profile in to GitHub',
    'upload-page': 'installing desk again after GitHub changed the upload page',
    'upload-fault': 'making the upload queue\'s folder writable, where the next pass does not clear it',
    'outage-hold': 'setting the §3 row that lets desk re-run checks, or re-running one by hand',
    'dead-root': 'deciding what waits on a post-launch or put-off root',
    stalled: 'restarting the passes',
    'repo-stalled': 'clearing what stopped the batch',
    'merge-stall': 'reviewing or merging a stalled PR the driver still holds',
    'person-use-hold': 'turning the person-use mode off',
    'offline-runner': 'bringing a self-hosted runner back online',
    'base-no-ci': 'starting CI on the base head',
    'ci-red': 'fixing main\'s CI, which the alarm issue tracks',
    'others-prs': 'reviewing or merging other people\'s PRs',
    'macos-wait': 'the macOS lane passing a newer commit',
    'new-model': 'nothing: it is for information only',
    'scores-due': 'saving a new reading of the coding scores, which the source gives no program',
    'login-trust': 'answering a login\'s first-run prompt in its checkout',
    'login-owner': 'saying whose each Claude account is, which only the person knows',
    'codex-stop': 'checking a Codex login\'s settings and removing the file that blocks it',
    'triage-route': 'signing a coding login in, or choosing another subscription',
    'admission-pairs': 'putting right what stops Codex, or setting the lever back by hand',
    'route-hold': 'putting a subscription, its model or its config row right',
    'repair-wait': 'a repair slot freeing, which desk waits on',
    reviewer: 'fixing the review account',
    ticketless: 'merging or closing a PR desk did not open',
    housekeeping: 'fixing the red check on a PR already approved, or merging one desk may not merge',
    routed: 'another person answering on the ticket',
    'cloud-archive': 'archiving a session in claude.ai/code',
    step: 'a Jira step another team owns',
    config: 'answering a config row in an interactive /desk-update or /desk-setup',
    artifacts: 'reading a claude.ai artifact in an interactive session',
    templates: 'merging the PR that copies the templates',
    worktree: 'committing, pushing or discarding what a worktree holds',
    follow: 'running a step once the PR has merged',
    'base-red': 'fixing a red base desk\'s own repairs could not',
    'stuck-pr': 'fixing a PR no fix try is on, or sending it one by the command its need gives',
    'promotion-refused': 'reading why a promotion was refused, which done clears',
    // Named by key, as their kind is pr: a promotion PR's checks, its owner's merge, and the person's own
    // production approval, which desk leaves to their command by design.
    'promotion:': 'fixing a promotion PR\'s checks',
    'epic-review:': 'reviewing an epic PR out of desk\'s review tries, or accepting its gaps in a PR comment',
    'promotion-owner:': 'the promotion PR\'s owner merging it',
    'promotion-approve:': 'the person approving a production promotion with their own command',
    'link:': 'fixing a Jira link, which desk never edits',
  };
  // An ask is outside only where it is a session's: a flow of desk's that stopped, whose cause the session finds.
  const outside = (i) => (i.kind === 'ask' && NY.forSession(i)) || OUTSIDE[i.kind] || OUTSIDE[`${String(i.t.key).split(':')[0]}:`];
  const verb = ([a]) => a.split(' ')[0];
  const bad = [], kinds = new Set();
  for (const i of SEEN) {
    kinds.add(i.kind);
    const acts = i.actions.map(verb), done = i.actions.find(([a]) => a === 'done');
    // A review body an old stuck reason named by its label alone is read from GitHub; a listing with no
    // reads at all (READS null) cannot, and says so, which is the one place that wording stands.
    if (PLACEHOLDER.test(i.need ?? '') && !(NO_READS.has(i) && /its text was not recorded/.test(i.need))) bad.push(`${i.t.key} ${i.kind}: its need holds a placeholder: ${i.need}`);
    if (i.kind === 'pr' && /still has review feedback open|is held for review/.test(i.need ?? '') && !/changes requested|requested changes/.test(i.need) && !acts.some((a) => SETTLES.includes(a))) bad.push(`${i.t.key}: open review feedback with no option that settles it`);
    const acting = acts.filter((a) => !BOOKKEEPING.includes(a));
    if (acts.length && !acting.length && !outside(i)) bad.push(`${i.t.key} ${i.kind}: no option desk carries out, only ${[...new Set(acts)].join(', ')}`);
    // A done on a ticket whose PR merged in another repo is itself desk's action: it records that merge.
    const own = acting.filter((a) => !ON_THEIR_WORD.includes(a));
    if (done?.[1] != null && own.length && !i.elsewhere) bad.push(`${i.t.key} ${i.kind}: done recommended beside ${own.join(', ')}, which desk carries out`);
    const said = done?.[1] ?? done?.[2] ?? '';
    if (done && !i.elsewhere && !(CHECKS.test(said) && AFTER.test(said))) bad.push(`${i.t.key} ${i.kind}: done does not say what desk checks and what follows: ${said || '(nothing)'}`);
    if (acts.length && acts.every((a) => a === 'not-now')) bad.push(`${i.t.key} ${i.kind}: not-now is its only option`);
  }
  t('DS-1521 AC5 every item built says what to resolve, offers what settles it, and says what done checks', [...new Set(bad)].join('\n'), '');
  const BOTH = ['proposal', 'remind', 'repair-wait'];
  const BUILT = {
    1: [...BOTH, 'approve-batch', 'artifacts', 'base-fix-start', 'base-push', 'base-sync', 'browser-signin', 'config', 'dead-root', 'held', 'outage-hold', 'parked', 'plan', 'pr', 'reviewer', 'session', 'spine',
      'stalled', 'step', 'stopped', 'subscription-off', 'templates', 'triage', 'upload-fault', 'upload-page', 'worktree'],
    2: [...BOTH, 'ask', 'base-no-ci', 'base-red', 'ci-red', 'duplicate', 'follow', 'offline-runner', 'promote', 'promotion-refused', 'routed', 'ticketless', 'unadmitted',
      'plan-first', 'others-prs', 'cloud-archive', 'repo-stalled', 'merge-stall', 'person-use-hold', 'lease-trial', 'macos-wait', 'new-model', 'scores-due', 'stuck-pr', 'housekeeping'],
  };
  // login-trust, login-owner, codex-stop, triage-route, admission-pairs and route-hold are built from their builders above, in either part.
  BUILT[PART].push('login-trust', 'login-owner', 'codex-stop', 'triage-route', 'admission-pairs', 'route-hold');
  // A usage hold is the list's note, never an item (DS-1300), so collect lists no item of its kind.
  const NOT_LISTED = ['usage'];
  t(`DS-1521 AC5 part ${PART} builds every kind it lists (it built ${[...kinds].sort().join(', ')})`, BUILT[PART].filter((k) => !kinds.has(k)).join(), '');
  // Every kind the code returns, written out (`kind: 'x'`) or through a constant (`kind: NAME`, with
  // `const NAME = 'x'`): a constant the scan cannot resolve fails rather than being passed over. The
  // modules that build items of their own are read with it.
  const code = ['needs-you', 'needs-you-logins', 'needs-you-models', 'needs-you-outage', 'needs-you-ticketless', 'needs-you-uploads', 'needs-you-waiting'].map((f) => readFileSync(new URL(`../desk/bin/${f}.mjs`, import.meta.url), 'utf8')).join('\n');
  const consts = new Map([...code.matchAll(/\bconst ([A-Z][A-Z\d_]*) = '([a-z-]+)'/g)].map((m) => [m[1], m[2]]));
  const named = [...code.matchAll(/\bkind: ([A-Z][A-Z\d_]*)\b/g)].map((m) => m[1]);
  t('DS-1521 AC5 every kind a constant names is read', named.filter((n) => !consts.has(n)).join(), '');
  const source = new Set([...[...code.matchAll(/\bkind: '([a-z-]+)'/g)].map((m) => m[1]), ...named.map((n) => consts.get(n)).filter(Boolean)]);
  t('DS-1521 AC5 every kind needs-you.mjs returns is built by one part', [...source].filter((k) => ![...BUILT[1], ...BUILT[2], ...NOT_LISTED].includes(k)).join(), '');
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
