// suite: desk-q screens say what is true (needs-you count, cap, holds, finishing, forecast, wraps)
// layer: L1
// budget: 40 GH-1747 (desk-q's six tabs drawn three times each, in process)
// desk-q's interactive screen, in process, against fixed queue, pass and needs-you fixtures under a
// throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT: tabs 1 to 6 at 120, 175 and 200 columns, under
// NO_COLOR, checked for each case issue-1747 names and for a header line that wraps.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-screens-');
const H = join(T, 'home');
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_PLATFORM: 'none',
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_SKILLS_DIR: join(T, 'skills'), NO_COLOR: '1' };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH', 'DESK_QUEUE',
  'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_MIN_AVAIL_GB']) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude')]) mkdirSync(d, { recursive: true });
// Every lease kind on trial, as before DS-919 made an unnamed kind on: the lease trial's ask below needs one in shadow.
const machine = (cap) => writeFileSync(env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`2 / ${cap}\` | x |\n| lease-kinds | \`port=shadow,slot=shadow,preview-build=shadow,merge=shadow,mem=shadow\` | x |\n`);
machine(7);

const NOW = Date.now();
const MIN = 60_000, HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// One repo: its config, queue, heartbeat (the last pass 2 minutes ago, the next in 8), triage records,
// ship history and any state file given as { name: text }.
function repo(name, { conc, tickets, pass = {}, files = {} }) {
  const slug = `acme__${name}`;
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3${name.length}00\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`${conc}\` |\n`);
  const qp = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(qp), { recursive: true });
  writeFileSync(qp, JSON.stringify({ version: 1, batch: name, concurrency: 2, pass, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }));
  const state = join(H, '.desk-autopilot', slug);
  for (const d of ['triage', 'orchestrators', 'logs']) mkdirSync(join(state, d), { recursive: true });
  writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: qp, batch: name, pid: 1, at: iso(NOW - 2 * MIN), pass: iso(NOW - 2 * MIN), next: iso(NOW + 8 * MIN) }));
  for (const k of Object.keys(tickets)) writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, summary: `${k} title`, size: 'M', epic: null }));
  writeFileSync(join(state, 'eta-history.jsonl'), range(12, (i) => {
    const merged = NOW - (i + 1) * HOUR, hours = 2 + (i % 5);
    return `${JSON.stringify({ key: `H-${i}`, size: 'M', spawned_at: iso(merged - hours * HOUR), merged_at: iso(merged), hours })}\n`;
  }).join(''));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(state, f), text);
  return state;
}
const jsonl = (xs) => xs.map((x) => `${JSON.stringify(x)}\n`).join('');

// screens: a local worker and a cloud session running; a fix try whose worker said it finished; a
// ready fix try held on a file a running ticket holds; a ready fix try on a cloud PR whose session is
// not archived; two plain ready tickets, the second behind the first for the one free slot; a
// cloud-able one; a parked ticket; a merged one with a check after merge; a requeued ticket whose first
// estimate passed before its requeue.
const said = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const conflict = (pr) => ({ try: 1, of: 2, pr, kind: 'conflict', base: 'main' });
const stuck = (key, cause, hours) => ({ key, batch: null, created: null, cause, start: iso(NOW - hours * HOUR), end: null, recorded: iso(NOW - hours * HOUR) });
const misses = [-30, -20, -12, -8, -4, -2, 1, 2, 3, 5, 6, 9];
repo('screens', {
  conc: '2 / 3',
  tickets: {
    'S-1': { state: 'running', stage: '4/9' },
    'S-2': { state: 'running', stage: '3/9', location: 'cloud', cloud: { session: 'session_2', url: 'https://claude.ai/code/session_2', started: iso(NOW - HOUR) } },
    'S-3': { state: 'running', stage: 'task', result: { pr: 903 }, fix: conflict(903) },
    'S-4': { state: 'triaged', result: { pr: 904 }, fix: conflict(904) },
    'S-6': { state: 'triaged', requeued_at: iso(NOW - 20 * MIN) },
    'S-7': { state: 'triaged' },
    'S-8': { state: 'triaged', cloud_ok: true },
    // Behind the plain ready tickets: since issue-1743 a conflict try on a cloud PR whose session is gone
    // no longer waits for the session's archive, so it would take S-6's free slot.
    'S-5': { state: 'triaged', location: 'cloud', result: { pr: 905 }, cloud: { session: 'session_5', url: 'https://claude.ai/code/session_5', pr_at: iso(NOW - 3 * HOUR) }, fix: conflict(905) },
    'S-9': { state: 'parked', park: { question: 'which copy?', since: iso(NOW - HOUR) } },
    'S-10': { state: 'done', lane: 'A', result: { pr: 910 }, merged_at: iso(NOW - 5 * MIN), pr_status: { pr: 910, state: 'MERGED', merged_at: iso(NOW - 5 * MIN) }, follow_on: [{ step: 'check `node desk/bin/totals.mjs` prints the invoice totals', row: null }] },
  },
  files: {
    'logs/S-3.log': `${JSON.stringify({ type: 'desk_spawn', session: 's3', stage: 'task', at: iso(NOW - 40 * MIN) })}\n${said('AUTOPILOT_DONE: pr=903 jira=none')}\n`,
    'passes.jsonl': jsonl([{ at: iso(NOW - 2 * MIN), collisions: [{ key: 'S-4', with: ['S-1'], files: ['desk/bin/x.mjs'], holds: [{ file: 'desk/bin/x.mjs', k: 1, with: ['S-1'] }] }] }]),
    'eta.jsonl': jsonl([
      ...misses.flatMap((late, i) => {
        const merged = NOW - (misses.length - i) * HOUR;
        return [{ key: `E-${i}`, at: iso(merged - 9 * HOUR), starts: iso(merged - 9 * HOUR), ships: iso(merged - late * HOUR), could_run_to: iso(merged - late * HOUR + HOUR), model: 2 }, { key: `E-${i}`, merged_at: iso(merged) }];
      }),
      { key: 'S-6', at: iso(NOW - 9 * HOUR), starts: iso(NOW - 9 * HOUR), ships: iso(NOW - 2 * HOUR), could_run_to: iso(NOW - HOUR), model: 2 },
    ]),
    'stuck-intervals.jsonl': jsonl([...range(37, (i) => stuck(`X-${i}`, 'suite starts this pass', 3)), ...range(9, (i) => stuck(`Y-${i}`, 'collision', 2)), ...range(4, (i) => stuck(`Z-${i}`, 'park: question', 5))]),
  },
});
// held: the last pass ran under a cap of 5, held every spawn on a memory harm signal with one worker running,
// and recorded M-2 held on memory (DS-1533: the ready row names the hold its held_by gives).
repo('held', {
  conc: '2 / 7',
  pass: { hold: { cause: 'harm', scope: 'machine', numbers: null, holders: [], tickets: [], action: null, detail: 'memory harm: VMMEM-HIGH within the last 10m (VMMEM-HIGH: vmmem 17.0G over 15.0G)' } },
  tickets: { 'M-1': { state: 'running', stage: '5/9' }, 'M-2': { state: 'triaged' } },
  files: { 'passes.jsonl': jsonl([{ at: iso(NOW - 2 * MIN), held_by: { 'M-2': 'memory' }, cap: { config: 7, effective: 5, why: 'memory reservations' } }]) },
});

const Q = await import(join(BIN, 'desk-q.mjs'));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// The interactive screen on repo `slug` at `columns`, each tab drawn in turn: { tab: [lines] }.
async function tabs(slug, columns) {
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns, rows: 80, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'repo', slug }, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000,
    probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })) });
  const frame = () => plain(output.buf.split('\x1b[H').at(-1)).split('\r\n');
  const out = {};
  for (const [n, name] of [['1', 'Queue'], ['2', 'Timeline'], ['3', 'By day'], ['4', 'Epics'], ['5', 'Costs'], ['6', 'Usage']]) {
    input.write(n);
    await sleep(60);
    out[name] = frame();
  }
  ui.finish(0);
  return out;
}
// A frame's header: the lines after the first blank line under the crumbs and tabs (a parked note too
// long for the tab line sits between), up to the next blank one.
const headOf = (f) => { const rest = f.slice(f.indexOf('', 2) + 1); const end = rest.indexOf(''); return end < 0 ? rest : rest.slice(0, end); };
const rowOf = (f, key) => f.find((l) => new RegExp(`^\\S?\\s+\\S*\\d*\\s+${key}\\s`).test(l)) ?? '';

const WIDTHS = [120, 175, 200];
const screens = {}, held = {};
for (const w of [...WIDTHS, 1000]) { screens[w] = await tabs('acme__screens', w); held[w] = await tabs('acme__held', w); }

// ---- AC6, AC8: no header line wraps, at any of the widths, on any tab: each tab's header has as many
// lines as it has where nothing need wrap, and none is wider than the screen.
for (const [label, world] of [['screens', screens], ['held', held]]) {
  for (const w of WIDTHS) {
    const wrapped = Object.keys(world[w]).filter((tab) => headOf(world[w][tab]).length !== headOf(world[1000][tab]).length || headOf(world[w][tab]).some((l) => l.length > w));
    t(`AC6 AC8 ${label} at ${w} columns: no tab's header wraps or runs past the edge`, wrapped, []);
  }
}
const q175 = screens[175].Queue;
t('AC6 the time parked names the suite wait as a person knows it, shortened rather than wrapped at 175',
  [headOf(q175).some((l) => l.startsWith('time parked by cause') && l.includes('waiting for the test suite')), headOf(q175).some((l) => l.includes('suite starts this pass'))], [true, false]);

for (const w of WIDTHS) {
  const q = screens[w].Queue, h = headOf(q);
  // ---- AC1: the check for a session is its own group and never counted as needing you, beside the
  // parked ticket and the cloud session to archive, which do need you
  const [, you] = /^◆ (\d+) tickets? needs? you · 1 check for a session/.exec(h[0]) ?? [];
  const needsAt = q.findIndex((l) => l === `  Needs you · ${you}`), afterAt = q.findIndex((l) => l === '  For a session · 1');
  t(`AC1 at ${w}: the counts line counts what needs you and names the check for a session apart, as the groups do`, [you != null, needsAt > 0, afterAt > needsAt], [true, true, true]);
  t(`AC1 at ${w}: the check is under For a session and reads ▹ check`, /▹ check/.test(q[afterAt + 1] ?? ''), true);
  // ---- AC2: the cap is the one the last pass ran under, with the cap set and why, and no hold
  // on every spawn since lowers it
  t(`AC2 at ${w}: the last pass's cap reads with the cap set and its reason, not the memory hold's 1`,
    headOf(held[w].Queue).some((l) => l.includes('cap 5 (set 7; memory reservations)')), true);
  t(`AC2 at ${w}: and the ready ticket there names that hold`, /○ ready\s+held with every spawn by memory: vmmem/.test(rowOf(held[w].Queue, 'M-2')), true);
  // ---- AC4: a ready ticket with a free slot starts at the next pass; the hit rate's two figures differ
  const next = new Date(NOW + 8 * MIN), at = `${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}`;
  t(`AC4 at ${w}: on the Timeline a ready ticket with a free slot starts at the next pass`, rowOf(screens[w].Timeline, 'S-6').includes(at), true);
  const rate = screens[w]['By day'].find((l) => l.includes('median error')) ?? '';
  const [, median, p80] = /median error [-+]([\d.]+) h \w+ · 80% within ([\d.]+) h/.exec(rate) ?? [];
  t(`AC4 at ${w}: By day's hit rate gives the median error and the p80 miss as two figures`, [median != null, p80 != null && p80 !== median], [true, true]);
  // ---- AC7: the Queue's header splits the running workers into local and cloud, as Usage does
  t(`AC7 at ${w}: the Queue's header splits the running workers into local and cloud`, h[0].includes('● 1 local · ☁ 1 cloud'), true);
  // The WHAT IT NEEDS cells below are read where the column has room for them; the ticket page has all.
  if (w < 175) continue;
  // ---- AC3: a ready row says what holds it; only a slot hold says it waits for a worker
  t(`AC3 at ${w}: a fix try held on a running ticket's file names the ticket`, /○ ready\s+#904 · merge conflict with main · waits for S-1/.test(rowOf(q, 'S-4')), true);
  t(`AC3 at ${w}: a conflict try on a cloud PR whose session is gone waits for no archive (issue-1743)`, /○ ready\s+#905 · merge conflict with main · (?!waits for you)/.test(rowOf(q, 'S-5')), true);
  t(`AC3 at ${w}: a ready ticket nothing holds starts at the next pass`, /○ ready\s+starts at the next pass/.test(rowOf(q, 'S-6')), true);
  t(`AC3 at ${w}: one behind it for the one free slot waits for a worker`, /○ ready\s+waits for a worker \(1 of 2 busy, 1 ahead\)/.test(rowOf(q, 'S-7')), true);
  t(`AC3 at ${w}: a cloud-able one with a cloud session free starts at the next pass`, /○ ready\s+starts at the next pass/.test(rowOf(q, 'S-8')), true);
  // ---- AC5: a fix try whose worker finished reads finishing and says so; a queued one reads ready
  t(`AC5 at ${w}: a finished fix try reads finishing and that its try is done`, /◑ finishing\s+#903 · merge conflict with main · try 1 of 2 done/.test(rowOf(q, 'S-3')), true);
  t(`AC5 at ${w}: a ticket requeued since its first estimate passed is not marked overdue`, /▲/.test(rowOf(q, 'S-6')), false);
}
const shown = Q.loadRepos(NOW).filter((r) => r.name === 'screens');
// A ticket page's lead, its rail lines joined.
const lead = (key) => Q.ticketScreen(shown[0], key, { now: NOW, width: 200 }).replace(/\n▌ /g, ' ');
t('AC3 the ticket page gives the whole hold: the file and its places; a gone cloud session\'s conflict try asks no archive (issue-1743)',
  [lead('S-4').includes('waits for S-1 (collides on desk/bin/x.mjs, 1 of 1 place taken)'), lead('S-5').includes('archive cloud session')], [true, false]);
t('AC7 the workers on a login split into the local one and the cloud session', Q.runningOn(shown, { configDir: null }, { split: true }), { local: 1, cloud: 1 });
// The default login runs held's worker and screens' local one and cloud session; screens' row has its own two.
// The login's row opens with its subscription number (DS-1280's # column).
t('AC7 the Usage tab splits WORKERS into local and cloud, on the login and on the repo',
  [screens[175].Usage.some((l) => /^. \d+\s+default\s.*\s2 · ☁ 1$/.test(l)), screens[175].Usage.some((l) => /^ {2}screens\s.*\s1 · ☁ 1\s+5$/.test(l))], [true, true]);

// ---- AC3: home counts as having no free slot only the ready tickets a slot alone holds
const home = Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30 }).split('\n');
// S-7 and, since issue-1743 lifted its archive wait, S-5's conflict try: both held by the one slot alone.
t('AC3 home names the two ready tickets with no free slot in screens', (home.find((l) => l.startsWith('  screens ')) ?? '').split(' · ').at(-1), '2 ready with no free slot');
// issue-1785 AC1: the ones a free slot starts at the next pass are named so, in a note of their own.
t('issue-1785 AC1 home names the ready tickets a free slot starts at the next pass', home.some((l) => /screens +\d+ ready with a free slot: (it starts|they start) at the next pass/.test(l)), true);
// issue-1785 AC2/AC4: and the forecast's STARTS for those tickets is that next pass, read from the loaded batch.
{
  const sr = Q.loadRepos(NOW).find((r) => r.name === 'screens');
  const F = Q.forecastOf(sr, { now: NOW });
  const starts = sr.rows.filter((x) => x.k === 'ready').map((x) => F.T[x.t.key]?.start);
  t('issue-1785 AC2 a free-slot ready ticket in a loaded batch starts at the next pass', starts.includes(sr.next), true);
}

// ---- issue-1747 comments: borrowed workers in words, today's done count, and a PR only a person merges.
// borrow: 5 running against its own 2 (cap 7); done today, one archived and one live, and one done
// yesterday that does not count; a draft PR whose files the pass read under §4 Merge holds. Drawn after
// the checks above, as its workers fill the machine.
repo('borrow', {
  conc: '2 / 7',
  tickets: {
    ...Object.fromEntries(range(5, (i) => [`B-${i}`, { state: 'running', stage: '4/9' }])),
    'B-8': { state: 'done', result: { pr: 818 }, merged_at: iso(NOW), pr_status: { pr: 818, state: 'MERGED' } },
    'B-7': { state: 'done', result: { pr: 817 }, merged_at: iso(NOW - 30 * HOUR), pr_status: { pr: 817, state: 'MERGED' } },
    'B-9': { state: 'done', result: { pr: 919 }, pr_status: { pr: 919, state: 'OPEN', isDraft: true, checks: [{ name: 'Review gate', status: 'in_progress', started_at: iso(NOW - 5 * MIN) }] },
      undraft: { call: 'wait', why: 'checks still running (Review gate)' }, hold_read: { pr: 919, head: 'abc', files: ['.github/workflows/ci.yml'], asked: [], asks: [] } },
  },
  files: { 'passes.jsonl': jsonl([{ at: iso(NOW - 2 * MIN), cap: { config: 7, effective: 7, why: null } }]) },
});
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__borrow', 'queue.archive.json'),
  JSON.stringify({ tickets: { 'B-6': { key: 'B-6', state: 'done', result: { pr: 816 }, merged_at: iso(NOW), pr_status: { pr: 816, state: 'MERGED' } } } }));
const borrow = {};
for (const w of [175, 1000]) borrow[w] = await tabs('acme__borrow', w);
const bq = borrow[175].Queue, bh = headOf(bq);
t('comment 18:44: workers above the batch\'s own number read as borrowing in words, never "5 of 2"',
  [bh.some((l) => l.includes('workers 5 (2 own + 3 borrowed) · cap 7')), bh.some((l) => /workers 5 of 2/.test(l))], [true, false]);
t('comment 18:30: the done count is today\'s, an archived ticket merged today counted and yesterday\'s not',
  bh[0].includes('✓ 2 done today, not shown'), true);
t('comment 19:10: a draft PR under a merge hold says first that only a person merges it, at 175 too',
  [175, 1000].map((w) => /▸ merging\s+#919 · only a person merges it, no driver running/.test(rowOf(borrow[w].Queue, 'B-9'))), [true, true]);
t('comment 19:10: and the key no longer promises that every Merging row merges by itself',
  [bq.some((l) => l.includes('▸ merging: merges by itself once green, unless it says only a person merges it')), bq.some((l) => /▸ merging: merges by itself once green(?!,)/.test(l))], [true, false]);
const bshown = Q.loadRepos(NOW).filter((r) => r.name === 'borrow');
t('comment 19:10: its ticket page says the merge is the person\'s',
  Q.ticketScreen(bshown[0], 'B-9', { now: NOW, width: 200 }).replace(/\n▌ /g, ' ').includes('Moves without you until its merge, which is yours: PR #919, only a person merges it, no driver running: .github/workflows/ci.yml · draft'), true);
t('comment 18:44: no header line wraps with the longer workers text at 175', headOf(bq).every((l) => l.length <= 175) && headOf(bq).length === headOf(borrow[1000].Queue).length, true);

// ---- DS-1797 AC3: a merging PR only a person merges, its held files a long list, with a ticket behind it:
// its queue row, that ticket's blocker row and home's note each say no driver runs, at any width that
// has room for the words, and say nothing of one while a driver holds the batch's lock.
{
  const files = range(6, (i) => `infra/stacks/production/service-${i}.ts`);
  const state = repo('nodriver', { conc: '2 / 3', tickets: {
    'N-1': { state: 'done', result: { pr: 2860 }, pr_status: { pr: 2860, state: 'OPEN', isDraft: true, checks: [{ name: 'Review gate', status: 'in_progress', started_at: iso(NOW - 5 * MIN) }] },
      undraft: { call: 'wait', why: 'checks still running (Review gate)' }, hold_read: { pr: 2860, head: 'abc', files, asked: [], asks: [] } },
    'N-2': { state: 'parked', held_by: 'N-1', park: { question: 'held by orchestrator: blocked by N-1' } },
  } });
  const load = () => Q.loadRepos(NOW).filter((r) => r.name === 'nodriver');
  const queueRow = async (w) => rowOf((await tabs('acme__nodriver', w)).Queue, 'N-1');
  const blocker = (w) => plain(Q.ticketScreen(load()[0], 'N-2', { now: NOW, width: w })).split('\n').find((l) => /^\W*▸ N-1 /.test(l)) ?? '';
  const home = () => plain(Q.overview(load(), { now: NOW, avail: 30 })).split('\n').find((l) => l.includes('wait') && l.includes('N-1')) ?? '';
  const wide = await queueRow(175);
  t('DS-1797 AC3 the queue row says both, whole, before the files', /#2860 · only a person merges it, no driver running/.test(wide), true);
  const rows = [];
  for (const w of [80, 100, 110, 120, 140, 175, 200]) rows.push([w, /no driver running/.test(await queueRow(w))]);
  t('DS-1797 AC3 so does it at each width, the cell at its narrowest too', rows.filter(([, ok]) => !ok), []);
  t('DS-1797 AC3 the blocker row says both before the files', /#2860 · only a person merges it, no driver running/.test(blocker(120)), true);
  t('DS-1797 AC3 a blocker row too narrow for both puts the driver first', /#2860 · no driver running, only/.test(blocker(66)), true);
  t('DS-1797 AC3 home\'s note on the one PR every ticket waits on says it', home().includes('1 waits on N-1 (PR #2860, merging, no merge driver is running).'), true);
  mkdirSync(join(state, 'merge-driver.lock.d'), { recursive: true });
  writeFileSync(join(state, 'merge-driver.lock.d', 'pid'), String(process.pid));
  t('DS-1797 AC3 with a live driver none of the three says so, and the files follow the person\'s merge',
    [/#2860 · only a person merges it: infra/.test(await queueRow(175)), /#2860 · only a person merges it: infra/.test(blocker(120)), home().includes('(PR #2860, merging).')], [true, true, true]);
}

// ---- AC3, AC8: a cloud-able ready ticket with every cloud session §3b allows busy waits for a cloud
// session, never a worker, though a local slot is free; and it counts in no "ready with no free slot".
repo('cloudfull', {
  conc: '2 / 3',
  tickets: {
    'C-1': { state: 'running', stage: '3/9', location: 'cloud', cloud: { session: 'session_c1', url: 'https://claude.ai/code/session_c1', started: iso(NOW - HOUR) } },
    'C-2': { state: 'triaged', cloud_ok: true },
  },
});
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__cloudfull', 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3900` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n| Cloud sessions at once | `4` | `1` |\n');
const cloudfull = {};
for (const w of [...WIDTHS, 1000]) cloudfull[w] = await tabs('acme__cloudfull', w);
for (const w of WIDTHS) {
  const wrapped = Object.keys(cloudfull[w]).filter((tab) => headOf(cloudfull[w][tab]).length !== headOf(cloudfull[1000][tab]).length || headOf(cloudfull[w][tab]).some((l) => l.length > w));
  t(`AC6 AC8 cloudfull at ${w} columns: no tab's header wraps or runs past the edge`, wrapped, []);
}
for (const w of [175, 200]) {
  t(`AC3 AC8 at ${w}: a cloud-able ready ticket with the cloud cap full waits for a cloud session, not a worker`,
    [/○ ready\s+waits for a cloud session \(1 of 1 busy\)/.test(rowOf(cloudfull[w].Queue, 'C-2')), /waits for a worker|next free worker/.test(rowOf(cloudfull[w].Queue, 'C-2'))], [true, false]);
}
const cfShown = Q.loadRepos(NOW).filter((r) => r.name === 'cloudfull');
t('AC3 AC8 its ticket page names the cloud cap that holds it',
  Q.ticketScreen(cfShown[0], 'C-2', { now: NOW, width: 200 }).replace(/\n▌ /g, ' ').includes('waits for a cloud session (1 of 1 busy)'), true);
const cfHome = Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30 }).split('\n').find((l) => l.startsWith('  cloudfull ')) ?? '';
t('AC3 AC8 home does not count the cloud-held ticket as ready with no free slot', [cfHome !== '', /ready with no free slot/.test(cfHome)], [true, false]);

// ---- AC6: the ticket view fits the screen too: a long "Never runs with" list (issue-1711's ran to 194
// columns, issue-1593's to 206) wraps to the width, every ticket it names still on the page.
const MANY = range(30, (i) => `issue-${1700 + i}`);
repo('collide', { conc: '2 / 3', tickets: { 'N-1': { state: 'triaged', collides_with: MANY.join('|') } } });
const nShown = Q.loadRepos(NOW).filter((r) => r.name === 'collide');
for (const w of WIDTHS) {
  const page = plain(Q.ticketScreen(nShown[0], 'N-1', { now: NOW, width: w })).split('\n');
  const never = page.slice(page.findIndex((l) => l.startsWith('Never runs with ')));
  const end = never.findIndex((l, i) => i > 0 && !l.startsWith(' '.repeat(16)));
  const listed = (end < 0 ? never : never.slice(0, end)).join(' ');
  t(`AC6 ticket view at ${w}: no line runs past the edge, the "Never runs with" list wrapped and whole`,
    [page.filter((l) => l.length > w), never.length > 1 && never[1].startsWith(' '.repeat(16)), MANY.every((k) => listed.includes(k))], [[], true, true]);
}

// ---- AC6: a stopped batch's sentences (the lost loop, naming a long session, and how to resume) are
// cut with … rather than wrapped; the comment 18:00 case of an overdue pass names the session.
const stoppedState = repo('stopped', { conc: '2 / 3', tickets: { 'P-1': { state: 'triaged' } } });
const LOOP = 'autopilot-loop-session-with-a-rather-long-name-0123456789abcdef';
writeFileSync(join(stoppedState, 'orchestrators', 'q.json'), JSON.stringify({ queue: join(env.DESK_HOME, 'repos', 'acme__stopped', 'queue.json'), batch: 'stopped', pid: 1,
  at: iso(NOW - 2 * HOUR), pass: iso(NOW - 2 * HOUR), next: iso(NOW - HOUR), loop: LOOP }));
const stopped = {};
for (const w of [...WIDTHS, 1000]) stopped[w] = await tabs('acme__stopped', w);
for (const w of WIDTHS) {
  const sh = headOf(stopped[w].Queue);
  t(`AC6 stopped at ${w}: no header line wraps or runs past the edge`, sh.length === headOf(stopped[1000].Queue).length && sh.every((l) => l.length <= w), true);
}
const lostAt = (w) => headOf(stopped[w].Queue).find((l) => l.startsWith('The next pass was due at')) ?? '';
t('AC6 stopped: the lost-loop sentence names its session in full at 200 and is cut with … at 120',
  [lostAt(200).includes(`in session ${LOOP} stopped, so restart that session.`), lostAt(120).length === 120 && lostAt(120).endsWith('…')], [true, true]);

// ---- comment 19:52: with no merge driver, a red PR with a fix try left waits on a worker, not on you;
// one whose tries are spent needs you.
const redCheck = [{ name: 'build', status: 'completed', conclusion: 'failure' }];
repo('redpr', { conc: '2 / 3', tickets: {
  'D-1': { state: 'done', result: { pr: 501 }, pr_status: { pr: 501, state: 'OPEN', head: 'h501', checks: redCheck } },
  'D-2': { state: 'done', result: { pr: 502 }, pr_status: { pr: 502, state: 'OPEN', head: 'h502', checks: redCheck }, fix_tries: [{ try: 1, head: 'h0', kind: 'checks' }, { try: 2, head: 'h1', kind: 'checks' }] },
} });
const red = {};
for (const w of [...WIDTHS, 1000]) red[w] = await tabs('acme__redpr', w);
for (const w of WIDTHS) {
  const rq = red[w].Queue, rh = headOf(rq);
  t(`comment 19:52 at ${w}: no header line wraps`, rh.every((l) => l.length <= w) && rh.length === headOf(red[1000].Queue).length, true);
  t(`comment 19:52 at ${w}: only the PR with its tries spent counts as needing you`, /^◆ 1 ticket needs you/.test(rh[0]), true);
  if (w < 175) continue;
  t(`comment 19:52 at ${w}: the red PR with a try left is merging, saying no driver runs`, /▸ merging\s+#501 · no merge driver is running · 1 check failed/.test(rowOf(rq, 'D-1')), true);
  t(`comment 19:52 at ${w}: the one with its tries spent needs you to fix or re-run it`, /◆ needs you\s+#502 · 1 check failed · fix or re-run it/.test(rowOf(rq, 'D-2')), true);
}
const rshown = Q.loadRepos(NOW).filter((r) => r.name === 'redpr');
t('comment 19:52: the ticket page names the try the worker makes',
  Q.ticketScreen(rshown[0], 'D-1', { now: NOW, width: 200 }).replace(/\n▌ /g, ' ').includes('1 check failed · a worker repairs it next, try 1 of 2'), true);

// ---- comment 19:50: home's NEEDS YOU cell "0 (+1 put off)" stays inside its column, so DONE and the
// columns after it line up with their headers at every width.
const NN = await import(join(BIN, 'not-now.mjs'));
const offState = repo('putoff', { conc: '2 / 3', tickets: { 'O-1': { state: 'parked', park: { question: 'which font?', since: iso(NOW - HOUR) } }, 'O-2': { state: 'done', merged_at: iso(NOW), result: { pr: 1 }, pr_status: { pr: 1, state: 'MERGED' } } } });
NN.addPutOff(NN.putOffEntry({ question: 'which font?', ticket: 'O-1', inputs: {}, at: iso(NOW) }), offState);
for (const w of WIDTHS) {
  const L = Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30, width: w }).split('\n');
  const hdr = L.find((l) => /NEEDS YOU/.test(l)) ?? '', row = L.find((l) => l.startsWith('  putoff ')) ?? '';
  // DONE's own column, not ALL DONE BY's; narrow widths drop it.
  const needsEnd = hdr.indexOf('NEEDS YOU') + 'NEEDS YOU'.length, doneAt = hdr.search(/ DONE(?! BY)/), doneEnd = doneAt + 5;
  t(`comment 19:50 at ${w}: the put-off cell ends under NEEDS YOU${doneAt >= 0 ? ' and DONE\'s count under DONE' : ''}`,
    [row.slice(0, needsEnd).endsWith('0 (+1 put off)'), doneAt < 0 || /\d$/.test(row.slice(0, doneEnd))], [true, true]);
}

// ---- home's header, its NEEDS YOU cells and its key line are one count, the live items,
// with put-off ones shown only beside a cell. Each case is home drawn over its own repos alone.
const A = await import(join(BIN, 'desk-q-audit.mjs'));
mkdirSync(join(env.DESK_SKILLS_DIR, 'desk-needs-you'), { recursive: true });
writeFileSync(join(env.DESK_SKILLS_DIR, 'desk-needs-you', 'SKILL.md'), '---\nname: desk-needs-you\n---\n');
const parked = (question) => ({ state: 'parked', park: { question, since: iso(NOW - HOUR) } });
const oneOff = repo('oneoff', { conc: '2 / 3', tickets: { 'N-1': parked('which colour?'), 'N-2': parked('which size?') } });
NN.addPutOff(NN.putOffEntry({ question: 'which size?', ticket: 'N-2', inputs: {}, at: iso(NOW) }), oneOff);
repo('pairone', { conc: '2 / 3', tickets: { 'P-1': parked('which logo?') } });
repo('pairtwo', { conc: '2 / 3', tickets: { 'Q-1': parked('which icon?') } });
const home1783 = (names) => {
  const j = Q.homeJson(Q.loadRepos(NOW).filter((r) => names.includes(r.name)), { now: NOW, avail: 30 });
  const parts = { head: j.lines.head, rows: j.lines.rows.map((r) => r.line), foot: j.lines.foot };
  const hdr = parts.head.find((l) => l.includes('NEEDS YOU')) ?? '', end = hdr.indexOf('NEEDS YOU') + 'NEEDS YOU'.length;
  const cell = (name) => parts.rows.find((l) => l.startsWith(`  ${name} `))?.slice(0, end).match(/(\d+(?: \(\+\d+ put off\))?)$/)?.[1] ?? null;
  const key = parts.foot.map((l) => /asks you about (the 1 ticket|all \d+)\./.exec(l)?.[1]).find(Boolean) ?? null;
  return { parts, cell, key, header: parts.head.find((l) => l.startsWith('◆ ')) ?? '', json: j.needs_you.count,
    audit: A.auditViews({ homeNeeds: A.homeNeedsOf(parts) }).map((b) => b.text).join() };
};

// ---- DS-1242: what the home row says waits on the person is NEEDS YOU's count, the repo screen's
// Needs you count, never the last pass's WAITING ON YOU lines, which count an item put off with not-now.
const passSaid = (n) => ({ 'passes.jsonl': jsonl([{ at: iso(NOW - MIN), waiting_on_you: n }]) });
const offOnly = repo('offonly', { conc: '2 / 3', files: passSaid(1), tickets: { 'F-1': parked('which tone?') } });
NN.addPutOff(NN.putOffEntry({ question: 'which tone?', ticket: 'F-1', inputs: {}, at: iso(NOW) }), offOnly);
const liveOne = repo('liveone', { conc: '2 / 3', files: passSaid(3), tickets: { 'L-1': parked('which shade?'), 'L-2': parked('which width?') } });
NN.addPutOff(NN.putOffEntry({ question: 'which width?', ticket: 'L-2', inputs: {}, at: iso(NOW) }), liveOne);
// A repo's home row: its NEEDS YOU count, and whether the row says "waiting on you".
const home1242 = (name) => {
  const h = home1783([name]);
  return { cell: h.cell(name)?.replace(/ \(\+\d+ put off\)$/, '') ?? null, says: /waiting on you/.test(h.parts.rows.find((l) => l.startsWith(`  ${name} `)) ?? '') };
};
// The repo screen's Needs you count, from its header: 0 for "nothing needs you".
const screen1242 = async (name) => {
  const top = headOf((await tabs(`acme__${name}`, 200)).Queue)[0] ?? '';
  return top.startsWith('◆ nothing needs you') ? '0' : /^◆ (\d+) tickets? needs? you/.exec(top)?.[1] ?? null;
};
const off1242 = home1242('offonly');
t('DS-1242 AC1 a repo whose only person item is put off, though its last pass listed it: home counts 0 and says nothing waits on you, as its screen does',
  [off1242.cell, off1242.says, await screen1242('offonly')], ['0', false, '0']);
const live1242 = home1242('liveone');
t('DS-1242 AC2 one live and one put off: the home row counts what the repo screen\'s Needs you does, not the pass\'s 3',
  [live1242.cell, live1242.says, await screen1242('liveone')], ['1', false, '1']);
const H1 = home1783(['oneoff']);
t('issue-1783 AC3 one live and one put off: the cell shows 1, the put-off one beside it', H1.cell('oneoff'), '1 (+1 put off)');
t('issue-1783 AC3 and the header and the key line count 1', [/^◆ 1 ticket needs you │ oneoff 1$/.test(H1.header.replace(/  oldest .*? │/, ' │')), H1.key], [true, 'the 1 ticket']);
t('issue-1783 AC1 the JSON counts what the header does', H1.json, 1);
t('issue-1783 AC2 the audit reads the three figures equal', JSON.stringify(A.homeNeedsOf(H1.parts)), '{"header":1,"cells":[{"name":"oneoff","n":1}],"key":1}');
t('issue-1783 AC2 and finds no needs break', H1.audit, '');
const H2 = home1783(['pairone', 'pairtwo']);
t('issue-1783 AC3 two repos with one item each: the header counts 2', /^◆ 2 tickets need you\b/.test(H2.header), true);
t('issue-1783 AC3 each cell 1, and the key line 2', [H2.cell('pairone'), H2.cell('pairtwo'), H2.key], ['1', '1', 'all 2']);
t('issue-1783 AC2 and the audit finds no needs break', `${H2.json} ${H2.audit}`, '2 ');
// A lease trial past its days, every kind in shadow (the profile's lease-kinds row), asks one more question, in
// the first row home shows: live, it counts there in every figure, the ships tabs' header too.
mkdirSync(join(H, '.desk-autopilot', 'machine'), { recursive: true });
writeFileSync(join(H, '.desk-autopilot', 'machine', 'leases.log.jsonl'), `${JSON.stringify({ at: iso(NOW - 8 * 24 * HOUR), event: 'grant', kind: 'port' })}\n`);
const NY = await import(join(BIN, 'needs-you.mjs'));
const T1 = home1783(['oneoff']);
const tabNeeds = () => Q.timelineScreen(Q.loadRepos(NOW).filter((r) => r.name === 'oneoff'), null, { now: NOW }).split('\n').find((l) => l.startsWith('◆ ')) ?? '';
t('issue-1783 AC1 a due lease trial counts once in its row: cell, header, key line, JSON and audit',
  [T1.cell('oneoff'), /^◆ 2 tickets need you\b/.test(T1.header), T1.key, T1.json, T1.audit], ['2 (+1 put off)', true, 'all 2', 2, '']);
t('issue-1783 AC1 and the ships tabs\' header counts it too', /^◆ 2 tickets need you\b.*│ oneoff 2$/.test(tabNeeds()), true);
// Put off, needs-you lists it as put off, so home shows it only beside the cell.
const trialItem = NY.collect({ now: NOW, reads: null }).items.find((i) => i.kind === 'lease-trial');
NN.addPutOff(NN.putOffEntry({ ...trialItem.putOffKey, ticket: 'lease-trial', at: iso(NOW) }), trialItem.putOffDir);
const T2 = home1783(['oneoff']);
t('issue-1783 AC1 a put-off lease trial is shown beside the cell and never added in',
  [T2.cell('oneoff'), /^◆ 1 ticket needs you\b/.test(T2.header), T2.key, T2.json, T2.audit], ['1 (+2 put off)', true, 'the 1 ticket', 1, '']);
t('issue-1783 AC1 and the ships tabs\' header leaves it out', /^◆ 1 ticket needs you\b.*│ oneoff 1$/.test(tabNeeds()), true);

// ---- home's machine figures count the workers paused at a usage limit, among its running ones.
// One paused in a cloud session holds no worker here, so it is in neither count.
{
  const limit = { type: 'five_hour', resets_at: null };
  repo('limited', { conc: '2 / 3', tickets: { 'U-1': { state: 'running', session_id: 's-u1', usage_paused: limit }, 'U-2': { state: 'running' },
    'U-3': { state: 'running', location: 'cloud', session_id: 's-u3', usage_paused: limit } } });
  const before = Q.homeJson(Q.loadRepos(NOW).filter((r) => r.name !== 'limited'), { now: NOW, avail: 30 }).machine;
  const m = Q.homeJson(Q.loadRepos(NOW), { now: NOW, avail: 30 }).machine;
  t('DS-1850 AC3 home counts a worker paused at a usage limit apart, among the running ones', [before.paused, m.paused, m.running >= 2], [0, 1, true]);
}

console.log(fails ? `${fails} FAILED` : 'all desk-q screens checks passed');
process.exit(fails ? 1 : 0);
