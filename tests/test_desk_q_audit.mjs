// suite: desk-q audit, each invariant broken by a fixture is named, a clean fixture passes, and a pass logs a break once a day
// layer: L2
// budget: 105 DS-1858 (86 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// desk-q audit against fixture repo configs, queues, passes.jsonl and a fake `claude agents`
// registry under a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT; then the pure checks
// (desk-q-audit.mjs auditViews) fed a fixture per invariant, pass-metrics.mjs's held_by and cap, and
// logBreaks's once-a-day desk finding. Nothing touches your real ~/.claude, ~/.config/desk or state.
import { readAsks } from '../desk/bin/asks.mjs';
import { batchConcurrency } from '../desk/bin/batch-state.mjs';
import {
  findingsPath,
  parseFinding,
} from '../desk/bin/desk-findings.mjs';
import {
  INVARIANTS,
  auditLine,
  auditOutcome,
  auditViews,
  headerCounts,
  homeNeedsOf,
  liveWorkers,
  logBreaks,
  parseBreaks,
  passWorkers,
  ranAtPass,
  sectionsOf,
  shownHold,
} from '../desk/bin/desk-q-audit.mjs';
import { addClaim } from '../desk/bin/not-now.mjs';
import {
  capExceeded,
  effectiveCap,
  heldBy,
  latestLine,
} from '../desk/bin/pass-metrics.mjs';
import { STAGE7_CONFLICT } from '../desk/bin/fix-tries.mjs';
import { decideSlots } from '../desk/bin/pass/eligibility.mjs';
import { conflictNowStep } from '../desk/bin/pass/fix-tries-run.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { fixTryQuote } from '../desk/bin/pass/shared.mjs';
import { FLOWS } from '../desk/bin/promises.mjs';
import { scratch } from './scratch.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-q.mjs');
const CLOCK = join(dirname(fileURLToPath(import.meta.url)), 'lib', 'clock_moves.mjs');
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

// ---- the fixture world: one repo, `acme__shop`, its queue, its last pass's line and the registry ----
// `history` merged size M tickets give the batch a ship history, so Ships, Timeline and By day draw its rows.
function world({ tickets, line = null, agents = [], next = null, machine = '5 / 10', rows = '', other = null, pass = null, concurrency = 2, history = 0 }) {
  const T = scratch('desk-q-audit-');
  const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
    DESK_PLATFORM: 'linux', DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
  mkdirSync(join(T, 'bin'), { recursive: true });
  // The default login's folder, so the registry reads it, and a fake `claude agents --json` printing
  // bin/agents.json, failing where there is none.
  mkdirSync(join(env.HOME, '.claude'), { recursive: true });
  writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\nd=${0%/*}\n[ -f "$d/agents.json" ] || exit 1\nwhile IFS= read -r x || [ -n "$x" ]; do printf \'%s\\n\' "$x"; done < "$d/agents.json"\n', { mode: 0o755 });
  if (agents) writeFileSync(join(T, 'bin', 'agents.json'), JSON.stringify(agents));
  // A page opener and a clipboard command on PATH, so the tools invariant holds on any runner.
  for (const tool of ['xdg-open', 'xclip']) writeFileSync(join(T, 'bin', tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`${machine}\` | x |\n`);
  const slug = 'acme__shop';
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3700\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n${rows}`);
  // Another repo's live batch, `acme__other`, with `other` its tickets: its first claim on the machine's free slots.
  if (other) {
    mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__other'), { recursive: true });
    writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__other', 'config.md'),
      '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3800` |\n| Autopilot worker concurrency | `1 / 1` | `1 / 1` |\n');
    const oq = join(env.DESK_HOME, 'repos', 'acme__other', 'queue.json');
    mkdirSync(dirname(oq), { recursive: true });
    writeFileSync(oq, JSON.stringify({ version: 1, batch: 'other', concurrency: 1, tickets: Object.fromEntries(Object.entries(other).map(([k, v]) => [k, { key: k, ...v }])) }));
    const os = join(env.HOME, '.desk-autopilot', 'acme__other', 'orchestrators');
    mkdirSync(os, { recursive: true });
    writeFileSync(join(os, 'q.json'), JSON.stringify({ queue: oq, batch: 'other', pid: 1, at: minsAgo(1) }));
  }
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'shop', concurrency, ...(pass ? { pass } : {}), tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }));
  const state = join(env.HOME, '.desk-autopilot', slug);
  mkdirSync(join(state, 'orchestrators'), { recursive: true });
  writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: q, batch: 'shop', pid: 1, at: minsAgo(1), ...(next ? { next } : {}) }));
  if (line) writeFileSync(join(state, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(1), repo: slug, batch: null, ...line })}\n`);
  if (history) writeFileSync(join(state, 'eta-history.jsonl'), Array.from({ length: history }, (_, i) =>
    `${JSON.stringify({ key: `H-${i}`, size: 'M', spawned_at: minsAgo((i + 5) * 60), merged_at: minsAgo((i + 1) * 60), hours: 4 })}\n`).join(''));
  const run = (...args) => { const r = spawnSync('node', [BIN, ...args], { encoding: 'utf8', env, cwd: T }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  return { T, env, run, state };
}

const RUNNING = { state: 'running', stage: '4/9', session_id: 'sid-1' };
const READY = { state: 'triaged', open_questions: 0 };
const LIVE = [{ sessionId: 'sid-1', pid: 4242 }];
const CAP = { config: 3, effective: 3, why: null };

// ---- AC3: a clean fixture passes
{
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  const r = W.run('audit', 'shop');
  t('AC3 a clean fixture exits 0', r.code, 0);
  t('AC3 a clean fixture says so', r.out.trim(), 'desk-q audit: shop clean');
  t('AC1 the help names desk-q audit', /desk-q audit \[<repo>\]/.test(W.run('--help').out), true);
  // With no repo it audits every place with a batch.
  t('AC1 desk-q audit with no repo audits every batch', W.run('audit').out.trim(), 'desk-q audit: shop clean');
}

// ---- DS-1376 AC1 AC2 AC4: a blocker row naming a PR under a merge hold with a long reason, and a
// "Never runs with" list of 40 tickets, each fit the audit's 175 columns on the ticket's own screen
{
  const why = `run the production migration for the orders table by hand first, ${'then check every replica has caught up before anything else merges, '.repeat(2)}`.trim();
  const held = { state: 'done', result: { pr: 1384 }, pr_status: { pr: 1384, state: 'OPEN', url: null, isDraft: false, mergeable: 'MERGEABLE', checks: [], at: minsAgo(1) },
    merge_blocked: `merge hold: ${why} — db/migrations/**, 1 file(s), e.g. db/migrations/0042.sql` };
  const collides = Array.from({ length: 40 }, (_, i) => `SH-${100 + i}`).join('|');
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': held, 'SH-3': { state: 'parked', held_by: 'SH-2', park: { question: 'held by orchestrator: blocked by SH-2' } },
    'SH-4': { ...READY, collides_with: collides } }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  const r = W.run('audit', 'shop');
  t('DS-1376 AC4 the long blocker row and the long collision list audit with no width break', `${r.code} ${parseBreaks(r.out).filter((b) => b.invariant === 'width').map((b) => b.text).join(' | ')}`, '0 ');
  const page = (key) => W.run('shop', 'show', key, '--plain').out.split('\n');
  const blocker = page('SH-3').find((l) => /^ {2}◆ SH-2 /.test(l)) ?? '';
  // Drawn with no width (--plain) the row is whole, and wider than the audit's 175 columns, so the clean
  // audit above is the row cut with … at the screen's width.
  t('DS-1376 AC1 the blocker row names the merge hold, and whole it is wider than the audit\'s screen',
    `${blocker.includes('#1384: only a person merges it: run the production migration')} ${blocker.length > 175}`, 'true true');
  const never = page('SH-4').filter((l) => /^(Never runs with| {16}\S)/.test(l));
  t('DS-1376 AC2 the 40-ticket list wraps onto lines of at most 96 columns, every ticket on them',
    `${never.length > 1} ${Math.max(...never.map((l) => l.length)) <= 96} ${never.join(' ').match(/SH-1\d\d/g)?.length}`, 'true true 40');
}

// ---- DS-1376 AC4: a ticket holding up 14 others, a Holding up list wider than the audit's 175
// columns written on one line, wraps between tickets onto lines within the page's width
{
  const waiting = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`SH-${200 + i}`, { state: 'parked', held_by: 'SH-2', park: { question: 'held by orchestrator: blocked by SH-2' } }]));
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY, ...waiting }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  const r = W.run('audit', 'shop');
  t('DS-1376 AC4 the 14-ticket Holding up list audits with no width break', `${r.code} ${parseBreaks(r.out).filter((b) => b.invariant === 'width').map((b) => b.text).join(' | ')}`, '0 ');
  const page = W.run('shop', 'show', 'SH-2', '--plain').out.split('\n');
  const at = page.findIndex((l) => l.startsWith('Holding up  '));
  const held = at < 0 ? [] : page.slice(at, page.indexOf('', at));
  t('DS-1376 AC4 Holding up wraps onto lines of at most 96 columns, every waiting ticket on them, the last saying they wait',
    `${held.length > 1} ${Math.max(...held.map((l) => l.length)) <= 96} ${held.join(' ').match(/SH-2\d\d/g)?.length} ${held.at(-1)?.endsWith('wait on this ticket')}`, 'true true 14 true');
}

// ---- the worker cap notices, the free-slot admission notice and the line on the findings last filed,
// each cut with … at the screen's width where it is longer, and a notice printed whole where it fits
{
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  writeFileSync(W.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n| worker-cap-adjust | `on` | x |\n');
  const SCREEN = `const m = await import(process.argv[1]); const now = Date.now(); const repos = m.loadOrRefuse(now, 'shop');
    const v = m.auditInput(repos, m.repoPlace(repos, m.resolveRepo(repos, 'shop').id), { now, width: Number(process.argv[2]) });
    console.log(JSON.stringify(v.lines.filter((l) => l.view === 'queue').map((l) => l.text)));`;
  const MODEL = join(dirname(BIN), 'desk-q-model.mjs');
  const NOTICE = /^(worker cap: |free-slot admit )/;
  const queueAt = (width) => {
    const r = spawnSync('node', ['--input-type=module', '-e', SCREEN, MODEL, String(width)], { encoding: 'utf8', env: W.env, cwd: W.T });
    return r.status === 0 ? JSON.parse(r.stdout) : [r.stderr];
  };
  const notices = (why, refusal) => {
    writeFileSync(join(W.T, 'worker-cap.json'), JSON.stringify({ last: { at: minsAgo(90), from: 3, to: 2, why, figures: '2/3 busy' }, held: `raise held: ${why}`, seen_at: minsAgo(3) }));
    writeFileSync(join(W.state, 'candidate-admit.json'), JSON.stringify({ at: minsAgo(5), admitted: null, refused: [{ key: 'SH-77', why: refusal }], why: 'the one candidate tried was refused' }));
  };
  notices(Array.from({ length: 6 }, (_, i) => `3.${i} GB of swap in use, over 2.3 GB; 1.${i} GB available, under 2 GB`).join('; '), 'triage failed: no approved model; '.repeat(40));
  for (const width of [175, 80]) {
    const lines = queueAt(width), cut = lines.filter((l) => NOTICE.test(l));
    t(`DS-1960 AC1 AC2 AC5 no queue line is wider than ${width} columns`, lines.filter((l) => l.length > width).join(' | '), '');
    t(`DS-1960 AC3 at ${width} columns each cut notice keeps its start and ends with …`,
      cut.map((l) => `${/^worker cap: lowered 3 → 2, 3\.0 GB|^worker cap: raise held: 3\.0 GB|^free-slot admit 5m ago: refused SH-77 \(triage failed/.test(l)} ${l.endsWith('…')}`).join(), 'true true,true true,true true');
  }
  const r = W.run('audit', 'shop');
  t('DS-1960 AC6 the audit of a queue with both notices is clean', `${r.code} ${r.out.trim()}`, '0 desk-q audit: shop clean');
  notices('low memory', 'not Done');
  t('DS-1960 AC4 a notice that fits is printed whole', queueAt(175).filter((l) => NOTICE.test(l)).map((l) => l.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/, 'AT')).join(' | '),
    'worker cap: lowered 3 → 2, low memory (2/3 busy) · AT | worker cap: raise held: low memory · AT | free-slot admit 5m ago: refused SH-77 (not Done) · admitted nothing: the one candidate tried was refused');
  // The line on the findings last filed, listing 40 ticket keys.
  const keys = Array.from({ length: 40 }, (_, i) => `SH-${300 + i}`);
  writeFileSync(join(W.state, 'findings-runs.jsonl'), [...keys.map((key) => ({ kind: 'filed', run: 'r1', key, ids: [key] })), { kind: 'run', run: 'r1', at: minsAgo(180), tracker: 'jira', project: 'SH' }]
    .map((e) => `${JSON.stringify(e)}\n`).join(''));
  const FILED = 'Desk findings: last filed 3h ago to Jira SH: filed SH-300, ';
  for (const width of [175, 80]) {
    const lines = queueAt(width), filed = lines.filter((l) => l.startsWith('Desk findings: '));
    t(`DS-1964 AC1 AC3 with 40 keys filed no queue line is wider than ${width} columns`, lines.filter((l) => l.length > width).join(' | '), '');
    t(`DS-1964 AC2 at ${width} columns the line on them keeps its start and ends with …`, filed.map((l) => `${l.startsWith(FILED)} ${l.endsWith('…')}`).join(), 'true true');
  }
  const f = W.run('audit', 'shop');
  t('DS-1964 AC4 the audit of that queue is clean', `${f.code} ${f.out.trim()}`, '0 desk-q audit: shop clean');
}

// ---- AC1/AC3: workers running against the live worker sessions
{
  // issue-1785: a registry with 0 live sessions and 1 stale running row shows 0 running, so the
  // invariant holds; the pure fixtures below still break it.
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: {}, cap: CAP }, agents: [] });
  const r = W.run('audit', 'shop');
  t('issue-1785 AC3 a stale running row with no live session audits clean', `${r.code} ${r.out.trim()}`, '0 desk-q audit: shop clean');
  const j = JSON.parse(W.run('--json', 'repo', 'shop').out);
  t('issue-1785 AC4 and the repo shows 0 running', j.repo?.running, 0);
  t('issue-1785 AC4 its row reads finishing', /SH-1\s+◑ finishing/.test(W.run('shop', '--plain').out), true);
  // A cloud row whose session was abandoned counts no cloud worker either; one whose session id was
  // not recorded is still watched for its PR, so it counts on both sides.
  const C = world({ tickets: { 'SH-1': { state: 'running', stage: 'cloud', location: 'cloud', cloud: { session: 's1', abandoned_at: minsAgo(2) } },
    'SH-3': { state: 'running', stage: 'cloud', location: 'cloud', cloud: { started: minsAgo(5) } } }, line: { held_by: {}, cap: CAP }, agents: [] });
  t('issue-1785 AC3 an abandoned cloud session and an unrecorded one audit clean', `${C.run('audit', 'shop').code} ${JSON.parse(C.run('--json', 'repo', 'shop').out).repo?.running}`, '0 1');
  // An unread registry skips the check and says so, never reading as nothing running.
  const U = world({ tickets: { 'SH-1': RUNNING }, line: { held_by: {}, cap: CAP }, agents: null });
  const u = U.run('audit', 'shop');
  t('AC1 an unread registry skips workers, exit 0', u.code, 0);
  t('AC1 and says workers were not checked', /clean \(workers not checked: /.test(u.out), true);
  // With another break, the skip is still said, on a line no pass reads as a break.
  // The break: a PR in conflict with both its tries spent, whose files no pass has recorded (the conflict check).
  const spent = { state: 'done', result: { pr: 55 }, pr_status: { pr: 55, state: 'OPEN', url: null, isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', checks: [], at: minsAgo(1) },
    fix_tries: [{ try: 1, kind: 'conflict', head: 'h1', files: null }, { try: 2, kind: 'conflict', head: 'h2', files: null }] };
  const B = world({ tickets: { 'SH-1': RUNNING, 'SH-5': spent }, line: { held_by: {}, cap: CAP }, agents: null });
  const b = B.run('audit', 'shop');
  t('AC1 an unread registry beside a break still says workers were not checked', /\ndesk-q audit: workers not checked: /.test(b.out), true);
  t('AC2 and a pass reads only the breaks from it', parseBreaks(b.out).map((x) => x.invariant).join(), 'conflict');
}

// ---- issue-1785 AC1/AC4: a free slot with no hold says no "no free slot", and names the next pass
{
  const next = new Date(Date.now() + 7 * 60000);
  const hhmm = `${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}`;
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: {}, cap: CAP }, agents: LIVE, next: next.toISOString() });
  const home = W.run('--plain').out;
  t('issue-1785 AC4 a free slot with no hold has no "no free slot" note', /no free slot/.test(home), false);
  t('issue-1785 AC1 home names the next pass instead', home.includes(`1 ready with a free slot: it starts at the next pass at ${hhmm}.`), true);
  t('issue-1785 AC1 the ready row starts at the next pass', /SH-2\s+○ ready\s+starts at the next pass/.test(W.run('shop', '--plain').out), true);
  // Both slots taken: the note is the slot's.
  const F = world({ tickets: { 'SH-1': RUNNING, 'SH-3': { ...RUNNING, session_id: 'sid-3' }, 'SH-2': READY }, line: { held_by: {}, cap: CAP },
    agents: [...LIVE, { sessionId: 'sid-3', pid: 4243 }], next: next.toISOString() });
  t('issue-1785 AC1 with every slot taken the note says no free slot', /1 ready with no free slot/.test(F.run('--plain').out), true);
  // With borrowing on and the machine's one free slot unclaimed, the ready ticket borrows it at the next
  // pass; once another live batch has a ready ticket for it, that batch's first claim leaves none to borrow
  // (borrow.mjs borrowPlan), so the note says no free slot again.
  const full = { tickets: { 'SH-1': RUNNING, 'SH-3': { ...RUNNING, session_id: 'sid-3' }, 'SH-2': READY }, line: { held_by: {}, cap: CAP },
    agents: [...LIVE, { sessionId: 'sid-3', pid: 4243 }], next: next.toISOString(), machine: '3 / 3', rows: '| Borrow idle workers | `off` | `on` |\n' };
  const B = world(full).run('--plain').out;
  t('issue-1785 AC1 a slot borrowing frees starts at the next pass', `${/no free slot/.test(B)} ${B.includes('1 ready with a free slot: it starts at the next pass at')}`, 'false true');
  const K = world({ ...full, other: { 'O-1': READY } }).run('--plain').out;
  t('issue-1785 AC1 another live batch\'s first claim leaves no slot to borrow', /1 ready with no free slot/.test(K), true);
}

// ---- issue-1785 AC3: a running local row with no session recorded holds a worker on both sides
t('issue-1855 AC1 liveWorkers counts an unlisted session whose log is fresh, as the pass does',
  JSON.stringify(liveWorkers([{ tickets: [{ key: 'A', state: 'running', session_id: 's-a' }, { key: 'B', state: 'running', session_id: 's-b' }], fresh: new Set(['A']) }], new Set())), '{"local":1,"cloud":0}');
t('DS-1534 AC1 liveWorkers leaves out a listed session whose worker said it finished',
  JSON.stringify(liveWorkers([{ tickets: [{ key: 'A', state: 'running', session_id: 's-a' }, { key: 'B', state: 'running', session_id: 's-b' }], fresh: new Set(['B']), finished: new Set(['B']) }], new Set(['s-a', 's-b']))), '{"local":1,"cloud":0}');
t('issue-1785 AC3 liveWorkers counts a worker for a running local row with no session', JSON.stringify(liveWorkers([{ tickets: [{ state: 'running', stage: '4/9' }] }], new Set(['sid-1']))), '{"local":1,"cloud":0}');
{
  const W = world({ tickets: { 'SH-1': { state: 'running', stage: '4/9' }, 'SH-2': READY }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('issue-1785 AC3 and desk-q shows it running, so the audit is clean', `${/SH-1\s+● running/.test(W.run('shop', '--plain').out)} ${W.run('audit', 'shop').code}`, 'true 0');
}

// ---- issue-1855: 7 tickets resumed after a handoff, each with no pid on its row and a session the
// registry does not list (its spawn found no pid), but a log still being written. The pass leaves such a
// worker running (pass/advance.mjs FRESH_LOG_MS) and counts it, so desk-q counts all 7 too.
{
  const resumed = (i) => ({ state: 'running', stage: i % 2 ? '4b' : '7', session_id: `sid-${i}`, pid: null, handoff: null });
  const keys = [1, 2, 3, 4, 5, 6, 7];
  const tickets = Object.fromEntries(keys.map((i) => [`SH-${i}`, resumed(i)]));
  // The registry lists one of the 7, the "machine 1 of 7" desk-q showed.
  const agents = [{ sessionId: 'sid-1', pid: 5001 }];
  // Each worker's log, last written `ms` back.
  const logs = (W, ago) => {
    mkdirSync(join(W.state, 'logs'), { recursive: true });
    for (const [k, ms] of Object.entries(ago)) {
      const f = join(W.state, 'logs', `${k}.log`);
      writeFileSync(f, `${JSON.stringify({ type: 'desk_spawn', session: `sid-${k.slice(3)}`, stage: '4b', at: minsAgo(ms / 60000) })}\n`);
      utimesSync(f, new Date(Date.now() - ms), new Date(Date.now() - ms));
    }
  };
  const fresh = Object.fromEntries(keys.map((i) => [`SH-${i}`, 5_000]));
  const W = world({ tickets, line: { held_by: {}, cap: CAP, running: 7 }, agents, machine: '7 / 7' });
  logs(W, fresh);
  const queue = W.run('shop', '--plain').out;
  t('issue-1855 AC4 the Queue shows machine 7 of 7', /· machine 7 of 7\b/.test(queue), true);
  t('issue-1855 AC4 every resumed row reads running', keys.every((i) => new RegExp(`SH-${i}\\s+● running`).test(queue)), true);
  t('issue-1855 AC1 the repo JSON counts 7 running, as the pass did', JSON.parse(W.run('--json', 'repo', 'shop').out).repo?.running, 7);
  t('issue-1855 AC1 and the audit against the pass\'s 7 is clean', ((r) => `${r.code} ${r.out.trim()}`)(W.run('audit', 'shop')), '0 desk-q audit: shop clean');
  // issue-1785 kept: a row whose session the registry does not list and whose log stopped is finishing.
  const S = world({ tickets: { ...tickets, 'SH-8': resumed(8) }, line: { held_by: {}, cap: CAP, running: 8 }, agents, machine: '8 / 8' });
  logs(S, { ...fresh, 'SH-8': 10 * 60_000 });
  t('issue-1855 a row unlisted whose log stopped 10 minutes ago still reads finishing', /SH-8\s+◑ finishing/.test(S.run('shop', '--plain').out), true);
  // AC3: a header count apart from the last pass's is named. The pass counted SH-8, which went before
  // that pass began, so the pass should have harvested it.
  t('issue-1855 AC3 a header count unlike the last pass\'s running breaks pass-running', ((r) => `${r.code} ${r.out.trim()}`)(S.run('audit', 'shop')),
    '1 pass-running: shop shows 7 local workers running, but its last pass counted 8 running');
  // A row that went as the pass ran (its log last written 2.5 minutes ago, the pass's line 1 minute ago)
  // was still running when that pass counted it, so it is no break.
  const R = world({ tickets: { ...tickets, 'SH-8': resumed(8) }, line: { held_by: {}, cap: CAP, running: 8 }, agents, machine: '8 / 8' });
  logs(R, { ...fresh, 'SH-8': 150_000 });
  t('issue-1855 AC3 a row that went finishing as the pass ran audits clean', ((r) => `${/SH-8\s+◑ finishing/.test(R.run('shop', '--plain').out)} ${r.code} ${r.out.trim()}`)(R.run('audit', 'shop')), 'true 0 desk-q audit: shop clean');
  // A named batch beside the standing one: the repo's audit holds each batch against its own pass's
  // line, the named one included; a pass auditing itself (--own-batch) holds only its own.
  const N = world({ tickets, line: { held_by: {}, cap: CAP, running: 7 }, agents, machine: '8 / 8' });
  logs(N, fresh);
  const named = (running) => {
    const nq = join(N.env.DESK_HOME, 'repos', 'acme__shop', 'batches', 'fast', 'queue.json');
    mkdirSync(dirname(nq), { recursive: true });
    writeFileSync(nq, JSON.stringify({ version: 1, batch: 'fast', concurrency: 1, tickets: { 'FA-1': { key: 'FA-1', ...resumed(9) } } }));
    const ns = join(N.state, 'batches', 'fast');
    mkdirSync(join(ns, 'logs'), { recursive: true });
    writeFileSync(join(ns, 'logs', 'FA-1.log'), `${JSON.stringify({ type: 'desk_spawn', session: 'sid-9', stage: '4b', at: minsAgo(1) })}\n`);
    writeFileSync(join(ns, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(1), repo: 'acme__shop', batch: 'fast', held_by: {}, cap: CAP, running })}\n`);
  };
  named(1);
  t('issue-1855 AC3 a named batch matching its own pass\'s running audits clean at the repo', ((r) => `${r.code} ${r.out.trim()}`)(N.run('audit', 'shop')), '0 desk-q audit: shop clean');
  named(2);
  t('issue-1855 AC3 a named batch unlike its own pass\'s running breaks pass-running at the repo', ((r) => `${r.code} ${r.out.trim()}`)(N.run('audit', 'shop')),
    '1 pass-running: shop · fast shows 1 local worker running, but its last pass counted 2 running');
  t('issue-1855 AC3 and with no repo named', ((r) => `${r.code} ${r.out.trim()}`)(N.run('audit')),
    '1 pass-running: shop · fast shows 1 local worker running, but its last pass counted 2 running');
  t('issue-1855 AC3 the standing batch\'s pass (--own-batch) holds only its own line', ((r) => `${r.code} ${r.out.trim()}`)(N.run('audit', 'shop', '--own-batch')), '0 desk-q audit: shop clean');
  t('issue-1855 AC3 the named batch\'s own audit breaks on its line', N.run('audit', 'shop:fast', '--own-batch').out.trim(),
    'pass-running: shop · fast shows 1 local worker running, but its last pass counted 2 running');
  // A worker whose log ended (its session's last `result`) 5 seconds ago holds no worker, fresh or not:
  // the pass harvests it rather than leaving it running, so the screen and the workers check both
  // leave it out, and the pass that counted it before it ended is matched by the raced row.
  const E = world({ tickets: { ...tickets, 'SH-8': resumed(8) }, line: { held_by: {}, cap: CAP, running: 8 }, agents, machine: '8 / 8' });
  logs(E, fresh);
  mkdirSync(join(E.state, 'logs'), { recursive: true });
  writeFileSync(join(E.state, 'logs', 'SH-8.log'), `${JSON.stringify({ type: 'desk_spawn', session: 'sid-8', stage: '7', at: minsAgo(3) })}\n${JSON.stringify({ type: 'result', subtype: 'success', result: 'AUTOPILOT_DONE: pr=88 jira=none' })}\n`);
  t('issue-1855 a fresh log that ended reads finishing, and the audit is clean', ((r) => `${/SH-8\s+◑ finishing/.test(E.run('shop', '--plain').out)} ${r.code} ${r.out.trim()}`)(E.run('audit', 'shop')), 'true 0 desk-q audit: shop clean');
  // The same worker said DONE, but its session is still exiting, so the registry lists it. desk-q shows
  // it finishing and counts no worker for it, and the workers check leaves it out too.
  const D = world({ tickets: { ...tickets, 'SH-8': resumed(8) }, line: { held_by: {}, cap: CAP, running: 8 }, agents: [...agents, { sessionId: 'sid-8', pid: 5008 }], machine: '8 / 8' });
  logs(D, fresh);
  writeFileSync(join(D.state, 'logs', 'SH-8.log'), `${JSON.stringify({ type: 'desk_spawn', session: 'sid-8', stage: '7', at: minsAgo(3) })}\n${JSON.stringify({ type: 'result', subtype: 'success', result: 'AUTOPILOT_DONE: pr=88 jira=none' })}\n`);
  t('DS-1534 AC1 a worker that said DONE with its session still listed reads finishing, and the audit is clean', ((r) => `${/SH-8\s+◑ finishing/.test(D.run('shop', '--plain').out)} ${r.code} ${r.out.trim()}`)(D.run('audit', 'shop')), 'true 0 desk-q audit: shop clean');
  // A worker paused at a usage limit has exited (unlisted, its log ended 10 minutes ago), but the pass
  // keeps it running, and counts it, until the limit lifts (pass/advance.mjs decideUsageLimit).
  const P = world({ tickets: { ...tickets, 'SH-8': { ...resumed(8), usage_paused: { type: 'five_hour', resets_at: null } } }, line: { held_by: {}, cap: CAP, running: 8 }, agents, machine: '8 / 8' });
  logs(P, { ...fresh, 'SH-8': 10 * 60_000 });
  writeFileSync(join(P.state, 'logs', 'SH-8.log'), `${JSON.stringify({ type: 'desk_spawn', session: 'sid-8', stage: '7', at: minsAgo(12) })}\n${JSON.stringify({ type: 'result', subtype: 'success', result: 'limit' })}\n`);
  utimesSync(join(P.state, 'logs', 'SH-8.log'), new Date(Date.now() - 10 * 60_000), new Date(Date.now() - 10 * 60_000));
  t('issue-1855 a worker paused at a usage limit reads running and paused, and the audit against the pass\'s 8 is clean', ((r) => `${/SH-8\s+● running.*paused on/.test(P.run('shop', '--plain').out)} ${r.code} ${r.out.trim()}`)(P.run('audit', 'shop')), 'true 0 desk-q audit: shop clean');
  // The pass stamps each ticket's group from groupsNow, which reads the registry itself: a running
  // ticket with a session is grouped, never thrown on.
  const g = spawnSync('node', ['--input-type=module', '-e',
    `import { groupsNow } from ${JSON.stringify(join(dirname(BIN), 'desk-q-model.mjs'))}; const q = JSON.parse((await import('node:fs')).readFileSync(process.argv[1], 'utf8')); console.log(JSON.stringify(groupsNow({ slug: 'acme__shop', stateDir: process.argv[2], queuePath: process.argv[1], q })));`,
    join(W.env.DESK_HOME, 'repos', 'acme__shop', 'queue.json'), W.state], { encoding: 'utf8', env: W.env, cwd: W.T });
  t('issue-1855 groupsNow groups running tickets with a session as running', `${g.status} ${((o) => o && Object.values(o).every((v) => v === 'running') && Object.keys(o).length)(JSON.parse(g.stdout || 'null'))}`, '0 7');
}

// ---- DS-1369: a worker that starts or stops between a pass and the render is no pass-running break
{
  const out = (r) => `${r.code} ${r.out.trim()}`;
  const two = { 'SH-1': RUNNING, 'SH-2': { ...RUNNING, session_id: 'sid-2' } };
  const agents = [...LIVE, { sessionId: 'sid-2', pid: 4243 }];
  // The last pass counted 1 running; a later pass, still under way (it holds orchestrator.lock), has
  // started SH-2 since, so the view shows 2.
  const W = world({ tickets: two, line: { held_by: {}, cap: CAP, running: 1 }, agents });
  t('DS-1369 with no pass under way, a count unlike the last pass\'s still breaks pass-running', out(W.run('audit', 'shop')),
    '1 pass-running: shop shows 2 local workers running, but its last pass counted 1 running');
  const pass = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    writeFileSync(join(W.state, 'orchestrator.lock'), JSON.stringify({ pid: pass.pid, since: minsAgo(0) }));
    t('DS-1369 AC3 a worker started by a pass under way is no break, and the audit says the pass figure is older', out(W.run('audit', 'shop')),
      '0 desk-q audit: shop clean (pass-running not checked for shop: a pass is under way, so its last pass\'s 1 running is older than the 2 shown)');
    t('DS-1369 AC3 so with no repo named', W.run('audit').code, 0);
  } finally { pass.kill(); }
  // The pass auditing itself holds the lock as the audit's parent (pass.mjs spawns desk-q audit while it
  // holds orchestrator.lock): its own line is not older, so the check still runs.
  writeFileSync(join(W.state, 'orchestrator.lock'), JSON.stringify({ pid: process.pid, since: minsAgo(0) }));
  t('DS-1369 a lock held by the audit\'s own parent (the pass auditing itself) still holds the view to its line', out(W.run('audit', 'shop')),
    '1 pass-running: shop shows 2 local workers running, but its last pass counted 1 running');
  // A lock its holder left behind on dying is no pass under way.
  writeFileSync(join(W.state, 'orchestrator.lock'), JSON.stringify({ pid: 2 ** 22 + 7, since: minsAgo(5) }));
  t('DS-1369 a lock whose holder is gone still holds the view to the last pass', W.run('audit', 'shop').code, 1);
  // AC2: once that pass completes, its line counts SH-2 and the audit is clean.
  writeFileSync(join(W.state, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(0.5), repo: 'acme__shop', batch: null, held_by: {}, cap: CAP, running: 2 })}\n`);
  t('DS-1369 AC2 once the next pass has completed, the audit is clean', out(W.run('audit', 'shop')), '0 desk-q audit: shop clean');
  // A worker queue.mjs stop parked after the pass wrote its line was counted by that pass.
  const stopped = (since) => ({ ...RUNNING, state: 'parked', session_id: null, park: { question: `stopped by queue.mjs stop at ${since}`, since, kind: 'stopped' } });
  const S = world({ tickets: { 'SH-1': RUNNING, 'SH-2': stopped(minsAgo(0.5)) }, line: { held_by: {}, cap: CAP, running: 2, duration_ms: 5000 }, agents: LIVE });
  t('DS-1369 AC1 a worker stopped since the last pass wrote its line is no break', out(S.run('audit', 'shop')), '0 desk-q audit: shop clean');
  const B = world({ tickets: { 'SH-1': RUNNING, 'SH-2': stopped(minsAgo(3)) }, line: { held_by: {}, cap: CAP, running: 2, duration_ms: 5000 }, agents: LIVE });
  t('DS-1369 one stopped before that pass began still breaks pass-running', out(B.run('audit', 'shop')),
    '1 pass-running: shop shows 1 local worker running, but its last pass counted 2 running');
  // A cloud fix try on a PR handled here, out to its session, is no local worker: queue.mjs stopCloud
  // parks it and records its session abandoned at the stop, which the shown side must not count.
  const cs = minsAgo(0.5);
  const cloudStop = { state: 'parked', location: 'cloud', session_id: null, stage: 'cloud', result: { pr: 77 },
    cloud: { session: 'cs-1', pr_at: minsAgo(30), fix: { kind: 'review' }, abandoned_at: cs }, park: { question: `stopped by queue.mjs stop at ${cs}`, since: cs, kind: 'stopped' } };
  const C = world({ tickets: { 'SH-1': RUNNING, 'SH-2': cloudStop }, line: { held_by: {}, cap: CAP, running: 1, duration_ms: 5000 }, agents: LIVE });
  t('DS-1369 a cloud fix try stopped since the line is not counted as a local worker', out(C.run('audit', 'shop')), '0 desk-q audit: shop clean');
}

// ---- DS-1387: one live local worker, held against the pass that wrote its line just now, as a pass
// auditing itself (--own-batch) reads it once its queue changes are written before the audit
{
  const out = (r) => `${r.code} ${r.out.trim()}`;
  const one = (running) => world({ tickets: { 'SH-1': RUNNING }, line: { held_by: {}, cap: CAP, running }, agents: LIVE });
  t('DS-1387 AC3 one live local worker and a fresh pass counting it audits clean', out(one(1).run('audit', 'shop', '--own-batch')), '0 desk-q audit: shop clean');
  t('DS-1387 AC4 one live local worker and a pass counting zero breaks pass-running', out(one(0).run('audit', 'shop', '--own-batch')),
    '1 pass-running: shop shows 1 local worker running, but its last pass counted 0 running');
}

// ---- the audit holds the count shown to the workers running as the last pass ended, which its
// line names (`workers`), and desk-q judges a worker live by the read the pass does
{
  const out = (r) => `${r.code} ${r.out.trim()}`;
  const clean = '0 desk-q audit: shop clean';
  const SECOND = { ...RUNNING, session_id: 'sid-2' }, BOTH = [...LIVE, { sessionId: 'sid-2', pid: 4243 }];
  // One ticket against a line written 55 seconds ago, naming it or not.
  const ran = (ticket, named, row = {}) => ranAtPass({ key: 'SH-2', ...ticket }, { at: minsAgo(1), duration_ms: 5000, workers: named ? ['SH-2'] : [] }, row);
  const up = { running: true }, gone = { finishing: true };
  t('DS-1581 AC3 a worker started since the pass is left out', ran({ ...SECOND, running_at: minsAgo(0.5) }, null, up), false);
  t('DS-1581 AC4 one started before it that it did not count stays in', ran({ ...SECOND, running_at: minsAgo(20) }, null, up), true);
  t('DS-1581 AC4 so does one with no start recorded', ran(SECOND, null, up), true);
  t('DS-1581 AC3 a counted worker resumed since still counts', ran({ ...SECOND, running_at: minsAgo(0.5) }, true, up), true);
  t('DS-1581 AC3 one started and finished since is left out', ran({ ...SECOND, running_at: minsAgo(0.5) }, null, { ...gone, done: true }), false);
  const halted = { state: 'parked', updated_at: minsAgo(0.2), park: { since: minsAgo(0.2), kind: 'stopped' } };
  t('DS-1581 AC3 so is one started and stopped since', ran({ ...halted, running_at: minsAgo(0.5) }, null), false);
  t('DS-1581 AC4 one started before it, not counted and stopped since stays in', ran({ ...halted, running_at: minsAgo(20) }, null), true);
  t('DS-1581 AC3 one the pass saw live that has gone since counts', ran(SECOND, true, gone), true);
  t('DS-1581 AC2 one that had finished by then, which neither counts, does not', ran({ ...SECOND, running_at: minsAgo(20) }, false, { ...gone, done: true }), false);
  t('DS-1581 AC3 one whose ticket moved on since counts', ran({ ...READY, updated_at: minsAgo(0.5) }, true), true);
  t('DS-1581 AC4 one that had moved on before it does not', ran({ ...READY, updated_at: minsAgo(20) }, true), false);
  // The audit itself: SH-2 started since, SH-3 moved on since, SH-4 left the queue, and the base conflict
  // fix runs, which the line names too.
  const line = (...workers) => ({ held_by: {}, cap: CAP, duration_ms: 5000, running: 9, workers });
  const A = world({ tickets: { 'SH-1': RUNNING, 'SH-2': { ...SECOND, running_at: minsAgo(0.5) }, 'SH-3': { ...READY, updated_at: minsAgo(0.5) } },
    line: line('SH-1', 'SH-3', 'SH-4', 'base-base'), agents: [...BOTH, { sessionId: 'bf', pid: 4244 }] });
  const aq = join(A.env.DESK_HOME, 'repos', 'acme__shop', 'queue.json');
  writeFileSync(aq, JSON.stringify({ ...JSON.parse(readFileSync(aq, 'utf8')), base_fix: { running: 'bf', tries: [{ try: 1, at: minsAgo(20) }] } }));
  t('DS-1581 AC3 workers started and ended since the last pass are no break', out(A.run('audit', 'shop')), clean);
  const B = world({ tickets: { 'SH-1': RUNNING, 'SH-2': { ...SECOND, running_at: minsAgo(20) } }, line: line('SH-1'), agents: BOTH });
  t('DS-1581 AC4 a worker running at the pass that it did not count still breaks', out(B.run('audit', 'shop')),
    '1 pass-running: shop shows 2 local workers running, but its last pass counted 1 running');
  // A live, B gone, C in the cloud, D not started, E live but done.
  const logsDir = join(B.state, 'logs');
  mkdirSync(logsDir, { recursive: true });
  writeFileSync(join(logsDir, 'E.log'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_STAGE: 9/9 done' }] } })}\n`);
  const named = (sids) => JSON.stringify(passWorkers({ base: 'epic/x', base_fix: { running: 'bf' }, tickets: { A: { key: 'A', ...RUNNING }, B: { key: 'B', ...SECOND },
    C: { key: 'C', state: 'running', location: 'cloud', cloud: { session: 's' } }, D: { key: 'D', ...READY }, E: { key: 'E', ...RUNNING } } }, B.state, () => sids));
  t('DS-1581 AC2 a pass names the workers desk-q shows running: not one gone or done, and the base conflict fix', named(new Set(['sid-1', 'bf'])), '["A","base-epic-x"]');
  t('DS-1581 AC2 nor a base conflict fix that has gone', named(new Set(['sid-1'])), '["A"]');
  t('DS-1581 AC2 with the registry unread, none is gone', named(null), '["A","B","base-epic-x"]');
  // A Codex worker is in no Claude registry: the pass and desk-q both find it in the process table.
  const sid = `cx-${process.pid}-ds1581`;
  const W = world({ tickets: { 'SH-1': { ...RUNNING, session_id: sid } }, line: { held_by: {}, cap: CAP, running: 1, workers: ['SH-1'] }, agents: [] });
  const fake = join(W.T, 'codex-worker.mjs');
  writeFileSync(fake, 'setTimeout(() => {}, 120000);\n');
  const cx = spawn('node', [fake, 'run', '--ticket', 'SH-1', '--session-id', sid], { stdio: 'ignore' });
  try {
    t('DS-1581 AC2 desk-q counts a quiet Codex worker running, as the pass does', JSON.parse(W.run('--json', 'repo', 'shop').out).repo?.running, 1);
    t('DS-1581 AC2 and the audit is clean', out(W.run('audit', 'shop')), clean);
  } finally { cx.kill(); }
}

// ---- AC1/AC3: a ready row's hold against the last pass's held reason
{
  const S = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: { 'SH-2': 'slots' }, cap: CAP }, agents: LIVE });
  t('AC1 a slot hold matches a row shown with no hold (a slot frees between them)', S.run('audit', 'shop').code, 0);
  const C = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: { 'SH-2': 'collision' }, cap: CAP }, agents: LIVE });
  const c = C.run('audit', 'shop');
  t('AC3 a collision the screen does not show names ready-hold', c.out.trim(), 'ready-hold: SH-2 shows no hold, but the last pass held it on collision');
  t('AC1 it exits 1', c.code, 1);
  const O = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { cap: CAP }, agents: LIVE });
  t('AC1 a pass line from before held_by skips ready-hold', O.run('audit', 'shop').code, 0);
}

// ---- DS-1533: the views name the hold the last pass recorded on each ready ticket (memory, the machine
// budget, another hold, or none), and the audit run right after that pass reads no ready-hold break
{
  const hold = (cause, detail) => ({ cause, scope: 'machine', numbers: null, holders: [], tickets: [], action: null, detail });
  const MACHINE = "machine budget: 7 of the machine's 7 worker(s) running across every repo, 14G of the 15G memory ceiling by worker weight";
  // The Queue is rendered once per world, each ticket's screen once.
  const queues = new Map(), screens = new Map();
  const views = (W, key) => {
    if (!queues.has(W)) queues.set(W, W.run('shop', '--plain').out.split('\n'));
    if (!screens.has(`${W.T} ${key}`)) screens.set(`${W.T} ${key}`, W.run('shop', 'show', key, '--plain').out);
    const page = screens.get(`${W.T} ${key}`);
    // `whole`: the screen with its wrapped lines read as one.
    return { row: queues.get(W).find((l) => l.includes(`${key} `)) ?? '', screen: page.split('\n').find((l) => /Moves without you|Will not start/.test(l)) ?? '', whole: page.replace(/\s*\n[▌\s]*/g, ' ') };
  };
  const agree = (name, W, key, want) => {
    const v = views(W, key);
    t(`DS-1533 AC1 ${name}: its Queue row names it`, want.test(v.row) || v.row, true);
    t(`DS-1533 AC1 ${name}: its ticket screen names it`, want.test(v.screen) || v.screen, true);
  };
  // One pass held the machine budget over every spawn: SH-2 on memory, SH-3 on slots and SH-4 on another hold.
  const M = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY, 'SH-3': READY, 'SH-4': READY },
    line: { held_by: { 'SH-2': 'memory', 'SH-3': 'slots', 'SH-4': 'other' }, cap: CAP }, pass: { hold: hold('machine', MACHINE) }, agents: LIVE });
  agree('memory held', M, 'SH-2', /waits for memory \(the last pass held it there\)/);
  agree('slots held under the machine budget', M, 'SH-3', /held with every spawn by the machine budget: mach/);
  agree('another hold held', M, 'SH-4', /waits for a hold on every spawn \(the last pass/);
  const L = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: { 'SH-2': 'slots' }, cap: CAP },
    pass: { hold: hold('load', 'load 73 on 18 cores (4.1 a core), over the limit of 2 a core (load-limit-per-core) in the last two samples: no new local worker starts') }, agents: LIVE });
  t('DS-1914 AC2 a ticket the load holds says so on its screen, with the load, the cores and the limit',
    /held with every spawn by load 73 on 18 cores \(4\.1 a core\), over the limit of 2 a core/.test(views(L, 'SH-2').whole) || views(L, 'SH-2').whole, true);
  // A pass that started a cloud session records no hold on every spawn, so the views read the load themselves.
  const live = (tickets) => {
    const W = world({ tickets, line: { held_by: { 'SH-2': 'slots' }, cap: CAP }, agents: LIVE });
    appendFileSync(W.env.DESK_MACHINE, '| load-limit-per-core | `2` | x |\n');
    mkdirSync(join(W.env.HOME, '.desk-autopilot', 'machine'), { recursive: true });
    writeFileSync(join(W.env.HOME, '.desk-autopilot', 'machine', 'load.jsonl'), [6, 1].map((m) => `${JSON.stringify({ at: minsAgo(m), load_1m: 73, cores: 18 })}\n`).join(''));
    return W;
  };
  agree('DS-1914 AC2 the load held with no hold recorded', live({ 'SH-1': RUNNING, 'SH-2': READY }), 'SH-2', /waits for this computer's load to drop/);
  const P = live({ 'SH-1': { ...RUNNING, usage_paused: { type: 'seven_day', resets_at: 4e9 } }, 'SH-2': READY });
  t('DS-1914 AC5 with the only running worker paused at a usage limit, no ticket waits on the load', views(P, 'SH-2').whole.includes('load to drop'), false);
  const m = M.run('audit', 'shop');
  t('DS-1533 AC3 the audit after that pass reads no ready-hold break', `${m.code} ${m.out.includes('ready-hold')}`, '0 false');
  // A pass held on memory harm over every spawn: SH-2 held on memory shows that hold's words, and SH-3,
  // which the pass did not hold, names no memory hold, only the worker slot the lowered cap leaves full.
  const H = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY, 'SH-3': READY }, line: { held_by: { 'SH-2': 'memory' }, cap: CAP },
    pass: { hold: hold('harm', 'memory harm: VMMEM-HIGH within the last 10m (VMMEM-HIGH: vmmem 17.0G over 15.0G)') }, agents: LIVE });
  agree('memory held under memory harm', H, 'SH-2', /held with every spawn by memory: vmmem 17\.0G/);
  agree('not held', H, 'SH-3', /ready\s+waits for a worker \(1 of 1 busy\)|it waits for a worker \(1 of 1 busy\)\./);
  t('DS-1533 AC3 the audit after the harm pass reads no ready-hold break', H.run('audit', 'shop').code, 0);
  // A pass held on the batch budget over every spawn: SH-2 held on another hold shows that budget.
  const B = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY }, line: { held_by: { 'SH-2': 'other' }, cap: CAP },
    pass: { hold: { ...hold('budget', 'the batch budget of $5 is spent: holds every spawn'), scope: 'batch' } }, agents: LIVE });
  agree('another hold held under the batch budget', B, 'SH-2', /held with every spawn by the batch budget of \$5 i/);
  t('DS-1533 AC3 the audit after the budget pass reads no ready-hold break', B.run('audit', 'shop').code, 0);
  // A ticket that starts in a cloud session, held on usage by the pass, shows that hold too.
  const U = world({ tickets: { 'SH-1': RUNNING, 'SH-2': { ...READY, cloud_ok: true } }, line: { held_by: { 'SH-2': 'usage' }, cap: CAP }, agents: LIVE });
  agree('a cloud start held on usage', U, 'SH-2', /waits for the usage limit \(the last pass held/);
  t('DS-1533 AC3 the audit after the cloud usage pass reads no ready-hold break', U.run('audit', 'shop').code, 0);
  // A batch with workers set to 0: the hold the pass recorded is named before that count, a spawn hold
  // and a collision alike, and a ticket the pass held only on slots shows the count. So does SH-6, which
  // the pass left out of its eligible tickets (linked as blocked by a ticket held behind it) and recorded
  // no hold on: the count is no hold the pass missed. SH-7 to SH-9 start in a cloud session, with none left
  // for them (§3b "Cloud sessions at once" 0), so no date is forecast for them either.
  const onFile = (key) => ({ key, with: ['SH-1'], files: ['src/a.ts'], holds: [{ file: 'src/a.ts', k: 1, with: ['SH-1'] }] });
  const Z = world({ tickets: { 'SH-1': RUNNING, 'SH-2': READY, 'SH-3': READY, 'SH-4': READY, 'SH-5': READY, 'SH-6': { ...READY, cycle_link: 'SH-5' },
    'SH-7': { ...READY, cloud_ok: true }, 'SH-8': { ...READY, cloud_ok: true }, 'SH-9': { ...READY, cloud_ok: true } }, concurrency: 0, agents: LIVE, history: 12,
    rows: '| Cloud sessions at once | `4` | `0` |\n',
    line: { held_by: { 'SH-2': 'memory', 'SH-3': 'collision', 'SH-4': 'usage', 'SH-5': 'slots', 'SH-7': 'memory', 'SH-8': 'collision' }, cap: CAP, collisions: [onFile('SH-3'), onFile('SH-8')] } });
  agree('memory held with workers set to 0', Z, 'SH-2', /waits for memory \(the last pass held it there\)/);
  agree('a collision held with workers set to 0', Z, 'SH-3', /waits for SH-1 \(collides on src\/a\.ts/);
  agree('usage held with workers set to 0', Z, 'SH-4', /waits for the usage limit \(the last pass held/);
  agree('slots held with workers set to 0', Z, 'SH-5', /workers set to 0|workers are set to 0\. Raise/);
  agree('no hold recorded with workers set to 0', Z, 'SH-6', /workers set to 0|workers are set to 0\. Raise/);
  const z = Z.run('audit', 'shop');
  t('DS-1533 AC2 AC3 the audit after a pass with workers set to 0 is clean, the ticket it recorded no hold on too', `${z.code} ${z.out.trim()}`, '0 desk-q audit: shop clean');
  // Ships, Timeline and By day name the same recorded hold on each of those rows, and the worker count
  // only where the pass recorded slots or nothing.
  const undated = { Ships: Z.run('ships', 'shop', '--plain').out, Timeline: Z.run('ships', 'shop').out, 'By day': Z.run('shop', 'days').out };
  for (const [view, out] of Object.entries(undated)) {
    const row = (key) => out.split('\n').find((l) => l.trimStart().startsWith(`${key} `)) ?? '';
    const names = (key, want) => want.test(row(key)) || row(key) || out.slice(0, 600);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the memory hold the pass recorded`, names('SH-2', /waits for memory/i), true);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the collision the pass recorded`, names('SH-3', /waits for SH-1/i), true);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the usage hold the pass recorded`, names('SH-4', /waits for the usage/i), true);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the worker count for a ticket held on slots`, names('SH-5', /workers set to 0/i), true);
    t(`DS-1533 AC2 ${view} with workers set to 0 names the worker count for a ticket the pass recorded no hold on`, names('SH-6', /workers set to 0/i), true);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the memory hold the pass recorded on a cloud start`, names('SH-7', /waits for memory/i), true);
    t(`DS-1533 AC1 ${view} with workers set to 0 names the collision the pass recorded on a cloud start`, names('SH-8', /waits for SH-1/i), true);
    t(`DS-1533 AC2 ${view} with workers set to 0 names the cloud session a cloud start the pass recorded no hold on waits for`, names('SH-9', /waits for a cloud session/i), true);
  }
  // A cloud PR's fix try waiting for the person to archive its session, on a full file too: the pass
  // records the collision (tests/test_pass_spawns_files.sh runs that pass), so the views name the file
  // first and the archive after it. SH-3 waits on its archive alone, which the pass records as that.
  const archive = (pr, session) => ({ ...READY, location: 'cloud', result: { pr }, cloud: { session, pr_at: minsAgo(60), abandoned_at: minsAgo(1) },
    fix: { try: 1, of: 2, pr, kind: 'checks', what: 'red: Lint', checks: [{ name: 'Lint', url: null }], not_mine: [], at: minsAgo(1) } });
  const A = world({ tickets: { 'SH-1': RUNNING, 'SH-2': archive(40, 'session_01X'), 'SH-3': archive(41, 'session_01Y') }, agents: LIVE,
    line: { held_by: { 'SH-2': 'collision', 'SH-3': 'archive' }, cap: CAP, collisions: [onFile('SH-2')] } });
  agree('a collision beside an archive wait', A, 'SH-2', /waits for SH-1 \(collides o/);
  const { whole } = views(A, 'SH-2');
  t('DS-1533 AC1 a collision beside an archive wait: its ticket screen names the archive after the file',
    /collides on src\/a\.ts, 1 of 1 place taken\), then for you to archive cloud session \S*session_01X \(needs-you\)/.test(whole) || whole.slice(0, 900), true);
  agree('an archive wait alone', A, 'SH-3', /waits for you to archive c/);
  t('DS-1533 AC3 the audit after that pass, which recorded the collision and the archive wait, is clean', A.run('audit', 'shop').out.trim(), 'desk-q audit: shop clean');
}

// ---- issue comment: a DIRTY PR with no conflict tries left shows as needs you, naming its file
{
  // Conflict try `n` as the pass records it (pass/shared.mjs fixTryQuote).
  const tried = (n, head, at = {}) => ({ try: n, head, kind: 'conflict', what: 'conflicts with main', ...fixTryQuote({ kind: 'conflict', pr: 55, base: 'main', files: ['src/cart.ts'], ...at }) });
  // The files the last pass read the PR in conflict on at `head` (pass/fix-tries.mjs decideConflictNow).
  const now = (head, files = ['src/cart.ts']) => ({ conflict_now: { pr: 55, head, files } });
  const dirty = (more = {}) => ({ state: 'done', result: { pr: 55 }, pr_status: { pr: 55, state: 'OPEN', url: null, isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', checks: [], at: minsAgo(1) },
    fix_tries: [tried(1, 'h1'), tried(2, 'h2')], ...now(null), ...more });
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty() }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  const audited = (w) => { const a = w.run('audit', 'shop'); return `${a.code} ${a.out.trim()}`; };
  t('DS-2087 a conflict with both tries made, its file named on its screen, audits clean', audited(W), '0 desk-q audit: shop clean');
  // Each view of SH-5: the audit, its Queue row's state, the repo JSON's counts and its own screen.
  const shown = (w) => {
    const { needs_you, merging } = JSON.parse(w.run('--json', 'repo', 'shop').out).repo;
    const row = w.run('shop', '--plain').out.split('\n').find((l) => l.includes('#55 ')) ?? '';
    return `${audited(w)} | ${/needs you|merging/.exec(row)?.[0]} | ${needs_you} needs you, ${merging} merging | ${/Needs you: PR #55, [^.]*src\/cart\.ts/.exec(w.run('shop', 'show', 'SH-5', '--plain').out.replace(/[\s▌]+/g, ' '))?.[0]}`;
  };
  const S = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ stuck: { why: 'still in conflict with main after 2 fix tries: src/cart.ts' } }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  // The Queue's need column cuts the reason short, so the ticket's own screen names the file.
  const s = S.run('audit', 'shop');
  t('AC1 one shown stuck naming its file on its screen passes', `${s.code} ${s.out.trim()}`, '0 desk-q audit: shop clean');
  // Spent by the pass's own test (fix-tries.mjs conflictSpent), not by try count alone: a try already
  // made at the PR's head, or the repair cap reached by tries that each worked.
  const atHead = { fix_tries: [tried(1, 'h1')] };
  const H = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...atHead, ...now('h1'), pr_status: { ...dirty().pr_status, head: 'h1' } }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('DS-2087 one conflict try made at the PR\'s head leaves none: it needs you in every view', shown(H),
    '0 desk-q audit: shop clean | needs you | 1 needs you, 0 merging | Needs you: PR #55, still in conflict with main after 1 fix try: src/cart.ts');
  const N = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...atHead, pr_status: { ...dirty().pr_status, head: 'h2' } }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('AC1 one conflict try made at an older head leaves a try', N.run('audit', 'shop').code, 0);
  const worked = ['a', 'b', 'c', 'd', 'e'].map((x, i) => tried(i + 1, `h${x}`, { base_sha: `b${x}`, merge_base: `m${x}` }));
  const R = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ fix_tries: worked, ...now('hf'), pr_status: { ...dirty().pr_status, head: 'hf' } }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('DS-2087 the repair cap reached, shown as needs you, audits clean', audited(R), '0 desk-q audit: shop clean');
  // Five tries sent for src/a.ts that each worked, then a conflict only in src/b.ts.
  const forA = { fix_tries: worked.map((x) => ({ ...x, files: ['src/a.ts'] })), fix: { try: 1, of: 2, pr: 55, kind: 'conflict', files: ['src/a.ts'], finished: minsAgo(5) }, pr_status: { ...dirty().pr_status, head: 'hf' } };
  const capped = { why: 'still in conflict with main after 5 repairs, the most one PR gets: src/b.ts', act: 'conflict', pr: 55, head: 'hf' };
  for (const [what, stuck] of [['its stuck reason', capped], ['no stuck reason', null]]) {
    const M = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...forA, ...now('hf', ['src/b.ts']), stuck }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
    const seen = `${M.run('shop', '--plain').out}\n${M.run('shop', 'show', 'SH-5', '--plain').out}`;
    t(`DS-2087 five repairs of src/a.ts, then a conflict in src/b.ts, with ${what}: src/b.ts only, and the audit is clean`,
      `${audited(M)} | ${['src/a.ts', 'src/b.ts'].filter((f) => seen.includes(f))}`, '0 desk-q audit: shop clean | src/b.ts');
  }
  // A ticket assigned to someone else, its ready PR's conflict spent below the repair cap: the row and the
  // screen give that person's step, which names the files whichever reason leads.
  const theirs = (more) => {
    const w = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...now('h2', ['a.ts', 'b.ts']), pr_status: { ...dirty().pr_status, head: 'h2' }, ...more }) }, line: { held_by: {}, cap: CAP }, agents: LIVE,
      rows: '\n## 1. Identity\n\n| Field | Your setting |\n|---|---|\n| Name | `Avery Dev` |\n| Jira display name | `Avery Dev` |\n' });
    mkdirSync(join(w.state, 'triage'), { recursive: true });
    writeFileSync(join(w.state, 'triage', 'SH-5.json'), JSON.stringify({ ticket: 'SH-5', epic: null, assignee: 'Chris Anthony' }));
    const screen = w.run('shop', 'show', 'SH-5', '--plain').out.replace(/[\s▌]+/g, ' ');
    const row = w.run('shop', '--plain').out.split('\n').find((l) => /^\s+(\d+|-)\s+SH-5\s/.test(l)) ?? '';
    return `${audited(w)} | ${/waiting on Chris/.test(screen)} | ${[row, /Not yours: .*? assigned to them in Jira/.exec(screen)?.[0] ?? ''].map((s) => /in conflict with (?:main|its base) in a\.ts, b\.ts/.test(s)).join()}`;
  };
  const review = { why: 'review not clean after 2 fix tries', act: 'review', pr: 55, head: 'h2' };
  for (const [what, more] of [['no stuck reason', {}], ['the conflict its stuck reason', { stuck: { why: 'still in conflict with main after 2 fix tries: a.ts, b.ts', act: 'conflict', pr: 55, head: 'h2' } }]]) {
    t(`DS-2087 AC5 someone else's ticket, a conflict spent below the cap, ${what}: its row and screen name the files, and it audits clean`, theirs(more), '0 desk-q audit: shop clean | true | true,true');
  }
  // The row's need column is cut short before the files where the review's reason comes first, as on the person's own ticket.
  t('DS-2087 AC5 its review leading: its screen names the files after it, and it audits clean', theirs({ stuck: review }), '0 desk-q audit: shop clean | true | false,true');
  // Negative control: with no files read by a pass, the audit still breaks.
  const Z = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...forA, conflict_now: null }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('DS-2087 the tries\' own files never stand in for the ones in conflict now', audited(Z), "1 conflict: SH-5's PR #55 is in conflict with no conflict tries left, and no pass recorded its conflicting files to name");
  // That ticket once a pass has run on it, its read of the files failing: no list, but why, and no try added.
  const saved = [], spent = { key: 'SH-5', branch: 'feat/x', ...dirty({ ...forA, conflict_now: null }) };
  runSteps(conflictNowStep({ dry: false, main: '/none', DEFAULT_BRANCH: 'main', CONFLICT_TREES: new Map(), shOut: () => ({ ok: false, out: "fatal: couldn't find remote ref feat/x" }) },
    { queue: () => ({ tickets: { 'SH-5': spent } }), handlers: { set: (a) => saved.push(...a.fields) }, report: { failed: [] } }));
  const after = { ...spent, ...Object.fromEntries(saved.map((x) => [x.slice(0, x.indexOf('=')), JSON.parse(x.slice(x.indexOf('=') + 1))])) };
  const Y = world({ tickets: { 'SH-1': RUNNING, 'SH-5': after }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('no tries left and no files saved: the next pass saves why, its screen says it, and it audits clean',
    `${audited(Y)} | ${saved.map((x) => x.split('=')[0])} | ${/conflicting files not listed: git could not fetch its branch and main \(fatal: couldn't find remote ref feat\/x\)/i.test(Y.run('shop', 'show', 'SH-5', '--plain').out.replace(/[\s▌]+/g, ' '))}`,
    '0 desk-q audit: shop clean | conflict_now | true');
  // A ticket not done on that PR, which the pass keeps as stuck_pr: parked by its Stage 7 session's conflict, or held by a person.
  const { pr_status: atH2, result: _, ...rest } = dirty({ ...now('h2'), pr_status: { ...dirty().pr_status, head: 'h2', red_since: minsAgo(240) } });
  for (const [what, park] of [['a Stage 7 conflict park', { question: `${STAGE7_CONFLICT} PR #55 conflicts with main` }], ['a hold', { question: 'held by orchestrator: waiting for the price list', kind: 'hold' }]]) {
    const P = world({ tickets: { 'SH-1': RUNNING, 'SH-5': { ...rest, state: 'parked', lane: 'A', park: { ...park, since: minsAgo(30) }, stuck_pr: { ...atH2, left: 'held', held: true } } }, line: { held_by: {}, cap: CAP }, agents: LIVE });
    t(`${what}, its PR's conflict tries spent: its screen names the file, and it audits clean`,
      `${audited(P)} | ${/PR #55 is in conflict with its base in src\/cart\.ts/.test(P.run('shop', 'show', 'SH-5', '--plain').out.replace(/[\s▌]+/g, ' '))}`, '0 desk-q audit: shop clean | true');
  }
  // The PR last read before its try's worker finished: the conflict that status shows is the one the try was sent for.
  const U = world({ tickets: { 'SH-1': RUNNING, 'SH-5': dirty({ ...atHead, fix: { try: 1, of: 2, pr: 55, kind: 'conflict', finished: minsAgo(0.5) }, pr_status: { ...dirty().pr_status, head: 'h1' } }) }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  t('DS-2128 a conflict try finished since the PR was read: merging in every view, and it audits clean', shown(U),
    '0 desk-q audit: shop clean | merging | 0 needs you, 1 merging | undefined');
}

// ---- AC1: the cap shown, on the Queue's head and home's row, is the cap the last pass ran under
{
  // desk-q shows the cap the last pass ran under, and why (issue-1747 capNow), on the Queue and home.
  const W = world({ tickets: { 'SH-1': RUNNING }, line: { held_by: {}, cap: { config: 3, effective: 1, why: 'machine cap' } }, agents: LIVE });
  const r = W.run('audit', 'shop');
  t('AC1 (issue-1747) a pass under a lowered cap the screens show, with why, audits clean', `${r.code} ${r.out.trim()}`, '0 desk-q audit: shop clean');
  const home = W.run('--plain');
  t('AC3 (issue-1747) home shows the lowered cap and why', /cap 1 \(set 3; machine cap\)/.test(home.out), true);
  // A config cap changed since the pass shows beside the cap that pass ran under.
  const caps = (w) => [w.run('acme__shop', '--plain'), w.run('--plain')].map((x) => /\bcap (?:\d+|unknown)(?: \([^)]*\))?/g.exec(x.out.split('\n').find((l) => /workers .* · cap |^ {2}shop /.test(l)) ?? '')?.[0]).join(' | ');
  const S = world({ tickets: { 'SH-1': RUNNING }, line: { held_by: {}, cap: { config: 7, effective: 7, why: null } }, agents: LIVE });
  t('DS-1580 AC1 AC2 both views show the cap a pass ran under, config\'s new one beside it', caps(S), 'cap 7 (set 3) | cap 7 (set 3)');
  t('DS-1580 and that audits clean', S.run('audit', 'shop').out.trim(), 'desk-q audit: shop clean');
  const U = world({ tickets: { 'SH-1': RUNNING }, line: { held_by: {} }, agents: LIVE });
  t('DS-1580 AC3 with no cap recorded both views say it is unknown', caps(U), 'cap unknown (set 3) | cap unknown (set 3)');
  t('DS-1580 AC3 and that audits clean', U.run('audit', 'shop').out.trim(), 'desk-q audit: shop clean');
  // A named batch with no pass yet leads the Queue's merge, and home leaves it out.
  const M = world({ tickets: {}, line: { held_by: {}, cap: { config: 3, effective: 2, why: 'machine cap' } } });
  const mq = join(M.env.DESK_HOME, 'repos', 'acme__shop', 'batches', 'feat', 'queue.json');
  mkdirSync(dirname(mq), { recursive: true });
  writeFileSync(mq, JSON.stringify({ version: 1, batch: 'feat', base: 'feat/x', concurrency: 2, tickets: { 'FA-1': { key: 'FA-1', ...READY } } }));
  t('DS-1580 AC2 a repo\'s two views show one cap whichever batch leads', caps(M), 'cap 2 (set 3; machine cap) | cap 2 (set 3; machine cap)');
  t('DS-1580 AC4 and the audit finds no cap break', M.run('audit', 'shop').out.split('\n').filter((l) => l.startsWith('cap: ')).join(), '');
  // That batch's own pass, later and under another cap, is then the repo's last.
  const ms = join(M.state, 'batches', 'feat');
  mkdirSync(ms, { recursive: true });
  writeFileSync(join(ms, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(0), batch: 'feat', held_by: {}, cap: CAP })}\n`);
  t('DS-1580 AC1 the later of two batches\' passes gives the cap', caps(M), 'cap 3 | cap 3');
}

// ---- DS-1684: a check after merge only a person can run, claimed for a person, is under For a session
// while the claim holds and under Needs you once it lapses. Claimed 30 s short of §3b Release idle
// claims after (12 hours unset), with the clock moving a minute on as desk-q draws the repo JSON after
// the Queue, it lapses between the two: each header count still equals the rows of its section.
{
  const merged = { state: 'done', lane: 'A', result: { pr: 91 }, merged_at: minsAgo(5), pr_status: { pr: 91, state: 'MERGED', merged_at: minsAgo(5) },
    follow_on: [{ step: 'confirm the refund totals on the live dashboard', row: 'staging-write' }] };
  const W = world({ tickets: { 'SH-1': RUNNING, 'SH-9': merged }, line: { held_by: {}, cap: CAP }, agents: LIVE });
  addClaim({ item: 'follow:SH-9', person: 'avi', ticket: 'SH-9', at: new Date(Date.now() - 12 * 3600e3 + 30e3).toISOString() }, W.state);
  const sections = (out) => ['Needs you', 'For a session'].map((s) => `${s} ${new RegExp(`^ {2}${s} · (\\d+)$`, 'm').exec(out)?.[1] ?? 0}`).join(', ');
  t('DS-1684 the claimed check is under For a session while its claim holds', sections(W.run('shop', '--plain').out), 'Needs you 0, For a session 1');
  const late = (...args) => { const r = spawnSync('node', ['--import', CLOCK, BIN, ...args], { encoding: 'utf8', env: { ...W.env, DESK_TEST_CLOCK_AT: 'repoJson', DESK_TEST_CLOCK_STEP_MS: '60000' }, cwd: W.T }); return { code: r.status, out: r.stdout }; };
  const lapsed = JSON.parse(late('--json', 'repo', 'shop').out).repo ?? {};
  t('DS-1684 and needs you once it has lapsed', `${lapsed.needs_you} ${lapsed.for_session}`, '1 0');
  const r = late('audit', 'shop');
  t('DS-1684 AC2 AC3 a claim lapsing between the Queue and the repo JSON leaves no counts break', `${r.code} ${parseBreaks(r.out).filter((b) => b.invariant === 'counts').map((b) => b.text).join(' | ')}`, '0 ');
}

// ---- AC3: one fixture per invariant, fed to the pure checks
const base = () => ({
  repo: 'shop', width: 175, renders: [], lines: [{ view: 'queue', text: 'x'.repeat(175) }],
  queueRows: ['  Running · 1', '  1  SH-1  ● running', '  Ready · 1', '  2  SH-2  ○ ready'],
  repoJson: { repo: { running: 1, ready: 1, merging: 0, waiting: 0, needs_you: 0, for_session: 0 } },
  workers: { local: 1, cloud: 0 }, liveSids: new Set(['sid-1']), passRunning: [{ name: 'shop', pass: 1, shown: 1 }],
  batches: [{ tickets: [{ key: 'SH-1', ...RUNNING }, { key: 'SH-2', ...READY }], base_fix: null }],
  ready: [{ key: 'SH-2', wait: null, heldBy: {} }], finishing: [], spent: [],
  countsLine: '● 1 running  ○ 1 ready │ ✓ 0 done, not shown',
  capLines: [{ view: 'queue', line: 'idle  last pass 1m ago  │  workers 1 of 2 · cap 3' }, { view: 'home', line: '  shop  1m ago  1 of 2 · cap 3' }],
  passCap: CAP, configCap: 3,
  homeNeeds: { header: 1, cells: [{ name: 'shop', n: 1 }], key: 1 },
});
const names = (v) => [...new Set(auditViews(v).map((b) => b.invariant))].join(',');
t('AC3 the clean pure fixture has no break', names(base()), '');
const broken = {
  render: (v) => { v.renders = [{ view: 'costs JSON', error: 'boom' }]; },
  counts: (v) => { v.queueRows = ['  Running · 2', '  1  SH-1  ● running', '  Ready · 1', '  2  SH-2  ○ ready']; },
  workers: (v) => { v.workers = { local: 2, cloud: 0 }; },
  'pass-running': (v) => { v.passRunning = [{ name: 'shop', pass: 2, shown: 1 }]; },
  'ready-hold': (v) => { v.ready = [{ key: 'SH-2', wait: 'waits for SH-1 (collides on src/a.ts, 1 of 1 place taken)', heldBy: { 'SH-2': 'slots' } }]; },
  finishing: (v) => { v.finishing = [{ key: 'SH-1', fix: { reason: 'red checks', queued_at: minsAgo(3) } }]; },
  conflict: (v) => { v.spent = [{ key: 'SH-3', pr: 33, group: 'merging', files: ['src/a.ts'], row: '  SH-3  ▸ merging  #33 · merge conflict with main' }]; },
  cap: (v) => { v.passCap = { config: 3, effective: 2, why: 'memory reservations' }; },
  needs: (v) => { v.homeNeeds = { header: 1, cells: [{ name: 'shop', n: 2 }], key: 2 }; },
  width: (v) => { v.lines.push({ view: 'timeline', text: 'y'.repeat(176) }); },
  tools: (v) => { v.tools = ['v, o and g open nothing here: the page opener cannot run (xdg-open is not on PATH, and nothing else here opens it).']; },
};
t('AC3 a fixture breaks each invariant', Object.keys(broken).sort().join(), [...INVARIANTS].sort().join());
for (const [inv, breakIt] of Object.entries(broken)) {
  const v = base();
  breakIt(v);
  t(`AC3 a fixture breaking ${inv} is named ${inv}, and only that`, names(v), inv);
}
{
  const v = base();
  v.repoJson.repo.ready = 2;
  t('AC1 a header count unlike its section\'s rows breaks counts', auditViews(v)[0]?.text, 'the header counts 2 ready but Ready shows 1 row');
  const h = base();
  h.countsLine = '● 2 running  ○ 1 ready │ ✓ 0 done, not shown';
  t('AC1 the header line\'s count unlike its section\'s rows breaks counts', auditViews(h)[0]?.text, 'the header line shows 2 running but Running shows 1 row');
  h.countsLine = '● 1 running  ○ 1 ready │ ✓ 3 done, not shown │ ▸ merge driver up 2m · last: 5 waiting';
  t('AC1 the header line is read only up to its first bar', auditViews(h).length, 0);
  t('headerCounts adds local and cloud running', headerCounts('◆ 1 ticket needs you  ● 1 local · ☁ 2 cloud  ▸ 1 merging').Running, 3);
  const c = base();
  c.passCap = { config: 3, effective: 2, why: 'machine cap' };
  c.capLines = [{ view: 'queue', line: 'workers 1 of 2 · cap 2' }];
  t('AC1 a lowered cap shown without why breaks cap', auditViews(c)[0]?.text, "queue shows cap 2 without why it differs from config's 3");
  c.capLines = [{ view: 'queue', line: 'workers 1 of 2 · cap 2 (machine cap; config 3)' }, { view: 'home', line: '  shop  1/2 cap 3' }];
  t('AC1 a lowered cap shown with why passes, home\'s row is checked too', auditViews(c).map((b) => b.text).join(), 'home shows cap 3, but the last pass ran under 2');
  const s = base();
  s.passCap = null;
  t('DS-1580 AC3 a cap shown with none recorded breaks cap', auditViews(s)[0]?.text, 'queue shows cap 3, but no pass recorded one');
  const n = base();
  n.capLines = [{ view: 'home', line: '  shop  1m ago' }];
  t('AC1 a cap left off a line breaks cap', auditViews(n)[0]?.text, "the cap is not on home's line:   shop  1m ago");
  // ready-hold: a named hold must match on both sides, and another spawn hold is not no hold.
  const hold = (wait, last) => auditViews({ ...base(), ready: [{ key: 'SH-2', wait, heldBy: { 'SH-2': last } }] }).length;
  t('ready-hold: memory shown, usage held, breaks', hold('waits for memory (3.1 GiB free)', 'usage'), 1);
  t('ready-hold: memory shown, memory held, passes', hold('waits for memory (3.1 GiB free)', 'memory'), 0);
  t('ready-hold: the test lock shown, lock held, passes', hold('waits for the test lock', 'lock'), 0);
  t('ready-hold: another hold held, none shown, breaks', hold(null, 'other'), 1);
  t('ready-hold: none held, another hold shown, breaks', hold('waits for a hold on every spawn (the last pass held it there)', 'none'), 1);
  t('ready-hold: slots held, workers set to 0 shown, passes', hold('workers set to 0', 'slots'), 0);
  // DS-1533: the worker count is no hold the pass missed on a ready row it recorded nothing on, and
  // still breaks against a hold it did record.
  t('DS-1533 AC3 ready-hold: none held, workers set to 0 shown, passes', hold('workers set to 0', 'none'), 0);
  t('DS-1533 ready-hold: memory held, workers set to 0 shown, breaks', hold('workers set to 0', 'memory'), 1);
  // DS-1533: a fix try held on a file that also waits on an archive names the file first, the collision
  // the pass records.
  const both = 'waits for SH-1 (collides on src/a.ts, 1 of 1 place taken), then for you to archive cloud session session_01X (needs-you)';
  t('DS-1533 ready-hold: a collision then an archive shown, collision held, passes', hold(both, 'collision'), 0);
  t('DS-1533 ready-hold: a collision then an archive shown, archive held, breaks', hold(both, 'archive'), 1);
  // issue-1785: a fix try held on its cloud PR's session archive is that hold on both sides.
  const arch = 'waits for you to archive cloud session https://claude.ai/code/session_01X (needs-you)';
  t('issue-1785 ready-hold: archive shown, archive held, passes', hold(arch, 'archive'), 0);
  t('issue-1785 ready-hold: archive shown, slots held, breaks', hold(arch, 'slots'), 1);
  t('issue-1785 ready-hold: archive held, none shown, breaks', hold(null, 'archive'), 1);
  const f = base();
  f.finishing = [{ key: 'SH-1', fix: { started: minsAgo(1) } }];
  t('AC1 a finishing row whose try has started passes', auditViews(f).length, 0);
  // conflict (issue comment): a PR in conflict with no conflict tries left shows as needs you, naming a file.
  const spent = (group, files, row) => auditViews({ ...base(), spent: [{ key: 'SH-3', pr: 33, group, files, row }] }).map((b) => b.text).join();
  t('conflict: needs you naming its file passes', spent('needs', ['src/a.ts'], '  SH-3  ◆ needs you  #33 · still in conflict with main after 2 fix tries: src/a.ts'), '');
  t('conflict: shown merging breaks', spent('merging', ['src/a.ts'], '  #33 · merge conflict'), "SH-3's PR #33 is in conflict with no conflict tries left, but shows merging");
  t('conflict: needs you without its file breaks', spent('needs', ['src/a.ts'], '  #33 · still in conflict with main after 2 fix tries'),
    "SH-3's PR #33 is in conflict with no conflict tries left, but neither its row nor its screen names its conflicting files (src/a.ts)");
  t('conflict: no file recorded breaks', spent('needs', [], '  #33 · still in conflict'), "SH-3's PR #33 is in conflict with no conflict tries left, and no pass recorded its conflicting files to name");
  const w = base();
  w.liveSids = null;
  w.workers = { local: 5, cloud: 0 };
  t('AC1 workers is skipped with the registry unread', auditViews(w).length, 0);
  const pl = base();
  pl.passRunning = [{ name: 'shop', pass: null, shown: 4 }];
  t('issue-1855 AC3 pass-running is skipped for a pass line without running', auditViews(pl).length, 0);
  pl.passRunning = [{ name: 'shop', pass: 1, shown: 2, older: true }];
  t('DS-1369 pass-running is skipped for a batch whose last pass is older than the count shown', auditViews(pl).length, 0);
}
// needs: the header, the sum of the NEEDS YOU cells and the key line are one figure.
{
  const needs = (homeNeeds) => auditViews({ ...base(), homeNeeds }).map((b) => b.text).join();
  t('issue-1783 AC2 three figures apart are one break naming each', needs({ header: 2, cells: [{ name: 'desk-skills', n: 2 }, { name: 'studia-web', n: 1 }], key: 3 }),
    "home's needs-you counts disagree: the header counts 2, the NEEDS YOU cells add up to 3 (desk-skills 2, studia-web 1), the key line asks you about 3");
  t('issue-1783 AC2 a key line alone apart breaks', needs({ header: 2, cells: [{ name: 'a', n: 1 }, { name: 'b', n: 1 }], key: 3 }),
    "home's needs-you counts disagree: the header counts 2, the NEEDS YOU cells add up to 2 (a 1, b 1), the key line asks you about 3");
  t('issue-1783 AC2 no key line shown checks the header against the cells', needs({ header: 0, cells: [{ name: 'a', n: 0 }], key: null }), '');
  const line = (name, ready, needs, done) => `  ${name.padEnd(8)}${ready.padStart(7)}${needs.padStart(16)}${done.padStart(6)}`;
  const head = ['◆ 2 tickets need you  oldest 3h │ shop 1 · web 1', '', line('REPO', 'READY', 'NEEDS YOU', 'DONE')];
  const rows = [line('shop', '0', '1 (+1 put off)', '3'), line('web', '0', '1', '0'), '  gone    queue unreadable: bad 7'];
  t('issue-1783 homeNeedsOf reads the header, each cell up to its heading and the key line',
    JSON.stringify(homeNeedsOf({ head, rows, foot: ['  ◆ needs you  /desk-needs-you, in a Claude session, asks you about all 2.'] })),
    '{"header":2,"cells":[{"name":"shop","n":1},{"name":"web","n":1}],"key":2}');
  t('issue-1783 homeNeedsOf reads nothing needing you as 0, with no key line', JSON.stringify(homeNeedsOf({ head: ['◆ nothing needs you'], rows: [], foot: [] })), '{"header":0,"cells":[],"key":null}');
}
t('sectionsOf counts the rows under each heading', JSON.stringify(sectionsOf(['  Ready · 2', 'a', 'b', '  Put off · 1', 'c'])), '{"Ready":{"n":2,"rows":2},"Put off":{"n":1,"rows":1}}');
t('shownHold reads a collision', shownHold('waits for X-1 (shared files)'), 'collision');
t('DS-1762 shownHold reads a wait for credit as none: the pass never made the ticket a candidate', ['', ', which resets Thu 14 Jan 12:57', ' (the last pass held it there)'].map((x) => shownHold(`waits for the Token Pass credit limit${x}`)).join(), 'none,none,other');
t('shownHold reads a full batch as slots', shownHold('waits for a worker (2 of 2 busy)'), 'slots');
t('DS-1533 shownHold reads workers set to 0 as slots, the batch having none', shownHold('workers set to 0'), 'slots');
// DS-1533: a hold on every spawn is read by its cause, never by its detail's words.
t('DS-1533 shownHold reads the machine budget naming the memory ceiling as slots',
  shownHold("held with every spawn by the machine budget: machine budget: 7 of the machine's 7 worker(s) running across every repo, 14G of the 15G memory ceiling"), 'slots');
t("DS-1533 shownHold reads the repo's shared cap as slots", shownHold("held with every spawn by the repo's shared cap: repo workers: 3 of 3"), 'slots');
t('DS-1533 shownHold reads memory harm as memory', shownHold('held with every spawn by memory: vmmem 17.0G over 15.0G'), 'memory');
t('DS-1533 shownHold reads another hold naming a usage limit as other', shownHold('held with every spawn by config §3b usage limit is "x"'), 'other');
t('DS-1533 shownHold reads the borrow lock as lock', shownHold('waits for the borrow lock (the last pass held it there)'), 'lock');
t('liveWorkers counts a live base conflict fix and a cloud session in use',
  JSON.stringify(liveWorkers([{ tickets: [{ state: 'running', location: 'cloud', cloud: { session: 's' } }], base_fix: { running: 'bf' } }], new Set(['bf']))), '{"local":1,"cloud":1}');
// A pass's run of the audit: an exit 1 naming no break is a run that failed (a module that did not load).
t('auditOutcome: exit 0 is clean', JSON.stringify(auditOutcome({ status: 0, stdout: 'desk-q audit: shop clean' }, 60000)), '{"breaks":[]}');
t('auditOutcome: exit 1 with breaks', JSON.stringify(auditOutcome({ status: 1, stdout: 'cap: x\n' }, 60000)), '{"breaks":[{"invariant":"cap","text":"x"}]}');
t('auditOutcome: exit 1 naming no break did not run', auditOutcome({ status: 1, stdout: '', stderr: 'SyntaxError: x\n' }, 60000).why, 'exited 1: SyntaxError: x');
t('auditOutcome: a timeout did not run', auditOutcome({ status: null, signal: 'SIGTERM' }, 60000).why, 'no answer within 60s');
t('auditOutcome: exit 2 did not run', auditOutcome({ status: 2, stderr: 'usage' }, 60000).why, 'exited 2: usage');
t('parseBreaks reads only known invariants', JSON.stringify(parseBreaks('cap: x\nnoise: y\ndesk-q audit: shop clean')), '[{"invariant":"cap","text":"x"}]');

// ---- DS-1665: every audit a pass runs prints the line promises.mjs's desk-q-audit flow reads as its
// evidence, a clean one included; one that did not run prints a line the flow does not count
{
  const ev = FLOWS.find((f) => f.id === 'desk-q-audit').evidence;
  const line = (outcome, log = () => []) => auditLine('acme__shop', outcome, log);
  const lines = {
    clean: line({ breaks: [] }),
    logged: line({ breaks: [{ invariant: 'cap', text: 'x' }] }, () => ['cap']),
    already: line({ breaks: [{ invariant: 'cap', text: 'x' }, { invariant: 'cap', text: 'y' }] }),
    unlogged: line({ breaks: [{ invariant: 'cap', text: 'x' }] }, () => { throw new Error('disk full\nmore'); }),
    'did not run': line({ why: 'no answer within 60s' }),
  };
  t('DS-1665 each outcome prints its line', JSON.stringify(lines), JSON.stringify({
    clean: 'desk-q audit: acme__shop clean',
    logged: 'desk-q audit: 1 break in acme__shop, cap logged as a desk finding',
    already: 'desk-q audit: 2 breaks in acme__shop, each logged as a desk finding already today',
    unlogged: 'desk-q audit: 1 break(s) in acme__shop not logged as a desk finding (disk full)',
    'did not run': 'desk-q audit: did not run for acme__shop (no answer within 60s)',
  }));
  const re = new RegExp(ev.pattern);
  t('DS-1665 the flow reads the supervisor log', ev.path, '<state>/supervisor.log');
  t('DS-1665 every audit that ran, a clean one included, is the flow\'s evidence, and one that did not run is not',
    JSON.stringify(Object.fromEntries(Object.entries(lines).map(([k, l]) => [k, re.test(l)]))),
    JSON.stringify({ clean: true, logged: true, already: true, unlogged: true, 'did not run': false }));
}

// ---- pass-metrics: held_by and the effective cap the pass records
t('heldBy: a collision keeps its reason, the rest take the spawn hold',
  JSON.stringify(heldBy({ collisions: ['A'], unspawned: ['A', 'B'], why: 'memory' })), '{"A":"collision","B":"memory"}');
t('heldBy: another spawn hold is other', JSON.stringify(heldBy({ unspawned: ['B'], held: true })), '{"B":"other"}');
t('heldBy: no hold is full slots', JSON.stringify(heldBy({ unspawned: ['B'] })), '{"B":"slots"}');
t('issue-1785 heldBy: a fix try waiting on its cloud session archive is archive, over slots',
  JSON.stringify(heldBy({ unspawned: ['A', 'B'], archive: ['A'] })), '{"A":"archive","B":"slots"}');
t('issue-1785 shownHold reads the archive wait', shownHold('waits for you to archive cloud session session_01X (needs-you)'), 'archive');
t('effectiveCap: config when nothing lowers it', JSON.stringify(effectiveCap({ config: 3 })), '{"config":3,"effective":3,"why":null,"running":0,"started":0}');
t('effectiveCap: the machine cap lowers it', JSON.stringify(effectiveCap({ config: 3, machineCap: 2 })), '{"config":3,"effective":2,"why":"machine cap","running":0,"started":0}');
t('effectiveCap: memory reservations lower it', JSON.stringify(effectiveCap({ config: 3, machineCap: 5, memRoom: 0, running: 1 })), '{"config":3,"effective":1,"why":"memory reservations","running":1,"started":0}');

// ---- DS-1324: the cap a pass records is the cap it ran under, read once as it started, and the audit
// holds the pass and the screens to that cap
{
  // AC2: the recorded cap is the one every start honours, with the workers running and the starts made;
  // the person-use floor and a hold on every spawn are desk-q's to show, not part of it.
  t('DS-1324 AC2 the recorded cap carries running and started', JSON.stringify(effectiveCap({ config: 7, running: 1, started: 2 })),
    '{"config":7,"effective":7,"why":null,"running":1,"started":2}');
  const base = () => ({ capLines: [{ view: 'queue', line: 'workers 1 of 7 · cap 7' }],
    passCap: { config: 7, effective: 7, why: null, running: 1, started: 0 }, configCap: 7 });
  const low = base(); low.capLines = [{ view: 'queue', line: "workers 1 of 7 · cap 1 (set 7; you're using this computer)" }];
  t('DS-1580 a screen cap below the pass\'s breaks, even with why', auditViews(low)[0]?.text, 'queue shows cap 1, but the last pass ran under 7');
  const high = base(); high.passCap = { config: 7, effective: 1, why: 'machine cap', running: 1, started: 0 };
  high.capLines = [{ view: 'queue', line: 'workers 1 of 7 · cap 7' }];
  t('DS-1324 a screen cap above the pass\'s still breaks', auditViews(high)[0]?.text, 'queue shows cap 7, but the last pass ran under 1');

  // A resume or handoff goes past the person-use floor by design: under a floor of 1 with 1 running, the
  // pass that resumed one ran within its cap of 7, and the screen showing that 7 is clean.
  const resumed = base(); resumed.passCap = { config: 7, effective: 7, why: null, running: 1, started: 1 };
  t('DS-1324 a resume past the person-use floor is no break', auditViews(resumed).length, 0);
  // AC3/AC5: a queue cap of 1 (§3b `1 / 1`) with the queue's own number at 7: the runner clamps to 1.
  t('DS-1324 AC5 the queue\'s 7 is clamped to the §3b cap of 1', batchConcurrency({ concurrency: 7 }, { def: 1, cap: 1 }).n, 1);
  const slotsAt = (running, borrowOn = false) => decideSlots({
    borrowOn, concurrency: 7, cap: 1, running, spawnable: 7, others: [], machineCap: null, memory: { avail: 20, start: 4 }, spawnHeld: null, lockWhy: null,
    ownBaseFix: 0, auditWorkers: 0, baseWanted: false, machineProfiled: false, repoCaps: {}, otherRepos: [], repoBatches: [], batch: null, lastStart: null, maintHold: false,
  })[0].slots;
  t('DS-1324 AC3 a pass under a cap of 1 starts at most 1, though the queue asks 7', slotsAt(0), 1);
  t('DS-1324 AC3 borrowing does not lift it past the cap', slotsAt(0, true), 1);
  t('DS-1324 AC3 with 1 running it starts none', slotsAt(1), 0);
  // AC5: the audit breaks only where the pass really started past the cap it ran under.
  const run = (cap, configCap = 1) => auditViews({ capLines: [{ view: 'queue', line: 'workers 1 of 1 · cap 1' }], passCap: cap, configCap }).map((b) => b.text).join(' | ');
  t('DS-1324 AC5 a pass that started 1 under a cap of 1 audits clean', run({ config: 1, effective: 1, why: null, running: 0, started: 1 }), '');
  t('DS-1324 AC5 a pass that started past its cap of 1 breaks cap', run({ config: 1, effective: 1, why: null, running: 1, started: 1 }),
    'the last pass started 1 worker(s) beside 1 running, past the cap of 1 it ran under');
  t('DS-1324 AC5 workers left running over a cap lowered since, nothing started, is no break', capExceeded({ config: 1, effective: 1, running: 3, started: 0 }), false);
  t('DS-1324 a line from before running and started were recorded says nothing', capExceeded({ config: 1, effective: 1 }), false);
  // DS-1691 AC2: a red base's repair takes one slot above a full cap by design (DS-1512): that one is no
  // break, a start past it is, and so is the repair's slot above a cap of 0, which is a pause.
  t('DS-1691 AC2 a repair in its own slot above a full cap is no break', capExceeded({ config: 2, effective: 2, running: 2, started: 1, repair: 1 }), false);
  t('DS-1691 AC2 a start past the repair\'s slot still breaks cap', capExceeded({ config: 2, effective: 2, running: 2, started: 2, repair: 1 }), true);
  t('DS-1691 AC3 a repair started under a cap of 0 still breaks cap', capExceeded({ config: 0, effective: 0, running: 0, started: 1, repair: 1 }), true);
  t('DS-1691 effectiveCap records the repair only where one started', JSON.stringify([effectiveCap({ config: 2, running: 2, started: 1, repair: 1 }).repair, 'repair' in effectiveCap({ config: 2, running: 1, started: 1 })]), '[1,false]');
  // AC4: a pass that ran under 7, then the cap changed to 1: the screens are held to that
  // pass's 7, with config's 1 beside it.
  const since = (line) => auditViews({ capLines: [{ view: 'queue', line }], passCap: { config: 7, effective: 7, why: null, running: 3, started: 3 }, configCap: 1 }).map((b) => b.text).join(' | ');
  t('DS-1324 AC4 a cap changed since the pass breaks nothing', since('workers 1 of 1 · cap 7 (set 1)'), '');
  t('DS-1324 AC4 and a screen showing the new 1 breaks', since('workers 1 of 1 · cap 1'), 'queue shows cap 1, but the last pass ran under 7');
  t('DS-1324 AC4 and so does the 7 without config\'s 1', since('workers 1 of 1 · cap 7'), 'queue shows cap 7 without why it differs from config\'s 1');
}
{
  const S = scratch('desk-q-audit-lines-');
  writeFileSync(join(S, 'passes.jsonl'), '{"at":"a","cap":{"effective":2}}\n{"at":"b","cap":{"eff');
  t('latestLine falls back past a torn last line', latestLine(S)?.at, 'a');
}

// ---- AC2 (issue-1747): a pass logs each break as a desk finding, never a needs-you ask, at most
// once per invariant per day
{
  const S = scratch('desk-q-audit-log-'), F = join(S, 'batch');
  const breaks = [{ invariant: 'cap', text: 'the cap shows 3, but the last pass ran under 2' }, { invariant: 'width', text: 'a' }, { invariant: 'width', text: 'b' }];
  t('AC2 the first pass of the day logs each invariant', logBreaks(S, breaks, { repo: 'acme__shop', day: '2026-11-28', findingsDir: F }).join(), 'cap,width');
  t('AC2 a second pass that day logs none', logBreaks(S, breaks, { repo: 'acme__shop', day: '2026-11-28', findingsDir: F }).join(), '');
  t('AC2 the next day logs again', logBreaks(S, breaks.slice(0, 1), { repo: 'acme__shop', day: '2026-11-29', findingsDir: F }).join(), 'cap');
  const found = readFileSync(findingsPath(F), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // The same break the next day is the finding already logged (its id is its content), not a second one.
  t('AC2 each is one desk finding from desk-q audit', found.map((f) => f.source).join(), 'desk-q-audit,desk-q-audit');
  t('AC2 naming the invariant, each break its evidence', JSON.stringify([found[1].what, found[1].evidence]), JSON.stringify(["desk-q audit found acme__shop's width invariant broken 2 times", ['a', 'b']]));
  t('AC2 every finding reads as a DESK_FINDING would, a fix included', found.every((f) => parseFinding(JSON.stringify(f)).ok), true);
  t('AC2 and nothing goes to needs-you', readAsks(S).length + readAsks(F).length, 0);
  t('DS-1492 AC4 a view break is logged with no label, for the filing to judge', found.some((f) => 'label' in f), false);
  logBreaks(S, [{ invariant: 'tools', text: 'v, o and g open nothing here' }], { repo: 'acme__shop', day: '2026-11-29', findingsDir: F });
  const tools = readFileSync(findingsPath(F), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((f) => f.what.includes('tools'));
  t('DS-1492 AC4 a page opener that cannot run is logged as a serious desk finding', `${tools?.what} | ${tools?.label}`, "desk-q audit found acme__shop's tools invariant broken | serious");
}

// ---- DS-1549: a branch queue whose pass ran under cap 2 with 1 running, shown with no worker running:
// its one worker said "9/9 done" without the DONE the pass harvests on. A memory hold on every spawn
// leaves the cap shown at that pass's 2
{
  const N = world({ tickets: {}, line: { held_by: {}, cap: CAP, running: 0 }, agents: [{ sessionId: 'sid-9', pid: 4249 }] });
  const nq = join(N.env.DESK_HOME, 'repos', 'acme__shop', 'batches', 'feat', 'queue.json');
  mkdirSync(dirname(nq), { recursive: true });
  const harm = 'memory harm: vmmem 17.0G over 15G, swap 3.1G over 2G, and the host reported 1.2 GiB free against a 4 GiB spawn gate for 3 passes running';
  writeFileSync(nq, JSON.stringify({ version: 1, batch: 'feat', base: 'feat/x', concurrency: 2, pass: { hold: { cause: 'harm', detail: harm } },
    tickets: { 'FA-1': { key: 'FA-1', state: 'running', stage: '9/9', session_id: 'sid-9' } } }));
  const ns = join(N.state, 'batches', 'feat');
  mkdirSync(join(ns, 'logs'), { recursive: true });
  mkdirSync(join(ns, 'orchestrators'), { recursive: true });
  writeFileSync(join(ns, 'orchestrators', 'q.json'), JSON.stringify({ queue: nq, batch: 'feat', pid: 1, at: minsAgo(1) }));
  const log = join(ns, 'logs', 'FA-1.log');
  writeFileSync(log, `${JSON.stringify({ type: 'desk_spawn', session: 'sid-9', stage: '8', at: minsAgo(20) })}\n${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_STAGE: 9/9 done' }] } })}\n`);
  utimesSync(log, new Date(Date.now() - 5 * 60_000), new Date(Date.now() - 5 * 60_000));
  writeFileSync(join(ns, 'passes.jsonl'), `${JSON.stringify({ at: minsAgo(1), repo: 'acme__shop', batch: 'feat', held_by: {},
    cap: { config: 3, effective: 2, why: 'machine cap', running: 1, started: 0 }, running: 1, duration_ms: 5000 })}\n`);
  const view = N.run('acme__shop:feat', '--plain').out;
  t('DS-1549 AC4, DS-1580 AC4 the view shows the pass\'s cap 2, not the hold\'s 0, and the worker finishing', `${view.includes('· cap 2 (set 3; machine cap)')} ${/FA-1\s+◑ finishing/.test(view)}`, 'true true');
  t('DS-1549 AC4 and no worker running', JSON.parse(N.run('--json', 'repo', 'acme__shop:feat').out).repo?.workers?.running, 0);
  t('DS-1549 AC3 the pass\'s own audit of that queue is clean', ((r) => `${r.code} ${r.out.trim()}`)(N.run('audit', 'acme__shop:feat', '--own-batch')), '0 desk-q audit: shop:feat clean');
  // AC1: the reason cut at the audit's width still closes, so the lowered cap reads with its why.
  const line = auditViews({ capLines: [{ view: 'queue', line: 'workers 0 of 2 · cap 2 (set 3; machine…)' }], passCap: { config: 3, effective: 2, why: 'machine cap' }, configCap: 3 });
  t('DS-1549 AC1 a cut reason that keeps its bracket is no cap break', line.length, 0);
  // AC2: the same worker gone from the registry, its log stale, is one the pass should have harvested.
  writeFileSync(log, `${JSON.stringify({ type: 'desk_spawn', session: 'sid-9', stage: '8', at: minsAgo(20) })}\n`);
  utimesSync(log, new Date(Date.now() - 10 * 60_000), new Date(Date.now() - 10 * 60_000));
  writeFileSync(join(N.T, 'bin', 'agents.json'), '[]');
  t('DS-1549 AC2 a worker gone with no word of finishing still breaks pass-running', N.run('audit', 'acme__shop:feat', '--own-batch').out.trim(),
    'pass-running: shop · feat (feat/x) shows 0 local workers running, but its last pass counted 1 running');
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
