// suite: release watch (a self-merged release weighed against the one before it, rolled back on a hard trip, and by hand)
// layer: L2
// covers: desk/bin/release-watch.mjs desk/bin/maintenance.mjs desk/bin/installed.mjs desk/bin/desk-q.mjs desk/bin/lever-registry.mjs desk/bin/stuck-time.mjs
// Scratch git repos, a scratch desk home and a stand-in gh only.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { checkDue, compare, windowOf, figures, watchRelease, pinBlocks, recordRelease, readWatch, readReleases, fyiState, chargedRows, liveSpans, liveChanges, releaseCaused, rollbackPush, manualRollback, WINDOW_TICKETS, MIN_TICKETS } from '../desk/bin/release-watch.mjs';
import { parkedHours } from '../desk/bin/stuck-time.mjs';
import { readAsks } from '../desk/bin/asks.mjs';
import { heldCommits, pruneReleases } from '../desk/bin/installed.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const S = scratch('release-watch-');

// A ticket row as machineRows gives one: its outcome in, its last start on `commit`.
let seq = 0;
const row = (commit, over = {}) => {
  seq += 1;
  return { slug: 'o__app', key: `T-${seq}`, state: 'done', merged_at: iso(T0 + seq * 60_000), fix_tries: 1, parked_hours: 2, park_records: [], reverts: 0,
    start_records: [{ at: iso(T0 + seq * 30_000), desk_commit: commit }], ...over };
};
const many = (n, commit, over = {}) => Array.from({ length: n }, () => row(commit, over));

// ---- AC1: when the window ends, the four metrics are compared with the previous release's ----------------
const P = 'a'.repeat(40);
const R = 'b'.repeat(40);
const rel = { at: iso(T0), from: P, to: R, merges: 2 };
const before = many(10, P);

let w = windowOf(rel, [...before, ...many(5, R)], T0 + H);
t('AC1 window: 5 tickets on the release an hour in is still open', [w.closed, w.tickets.length], [false, 5]);
w = windowOf(rel, [...before, ...many(5, R)], T0 + 72 * H);
t('AC1 window: 72 hours closes it whatever the count', w.closed, true);
w = windowOf(rel, [...before, ...many(12, R)], T0 + H);
t(`AC1 window: ${WINDOW_TICKETS} tickets close it early, and only the first ${WINDOW_TICKETS} count`, [w.closed, w.tickets.length], [true, WINDOW_TICKETS]);
t('AC1 window: a ticket still running is not finished', windowOf(rel, [...many(10, R, { state: 'running', merged_at: null })], T0 + H).closed, false);
t('DS-1517 AC1 window: a ticket whose worker first started on another release is not this one\'s',
  windowOf(rel, many(10, R, { start_records: [{ at: iso(T0 - H), desk_commit: P }, { at: iso(T0 + H), desk_commit: R }] }), T0 + H).closed, false);

let c = compare(rel, [...before, ...many(10, R)]);
t('AC1 compare: each metric is measured on both releases', Object.keys(c.now), ['tickets', 'keys', 'fix_tries', 'person_tries', 'parked_hours', 'reverts', 'error_parks']);
t('AC1 compare: the same figures trip nothing', [c.now.fix_tries, c.before.fix_tries, c.now.parked_hours, c.trips], [1, 1, 2, []]);
c = compare(rel, [...before, ...many(10, R, { fix_tries: 2 })]);
t('AC1 compare: fix tries doubled trip past the fix-tries margin', c.trips.map((x) => x.metric), ['fix-tries']);
c = compare(rel, [...before, ...many(10, R, { parked_hours: 5 })]);
t('AC1 compare: parked hours up 2.5x trip past the parked-hours margin', c.trips.map((x) => x.metric), ['parked-hours']);
const parked = (...classes) => ({ park_records: classes.map((cls) => ({ at: iso(T0 + H), class: cls })) });
c = compare(rel, [...many(10, P, parked('application defect')), ...many(10, R, parked('agent mistake', 'application defect', 'quota', 'quota', 'quota'))]);
t('AC1 compare: a park in an error class the release before never had trips; quota is no error', [c.trips.map((x) => x.metric), c.now.error_parks], [['new-error-class-parks'], { 'agent mistake': 10, 'application defect': 10 }]);
c = compare(rel, [...before, ...many(MIN_TICKETS - 1, R, { fix_tries: 5 })]);
t(`AC1 compare: under ${MIN_TICKETS} tickets the guardrails are not weighed, and it says so`, [c.trips, /not weighed/.test(c.note)], [[], true]);
c = compare(rel, [...before, row(R, { reverts: 1 }), ...many(2, R)]);
t('AC1 compare: a post-merge revert is a hard trip on any sample', [c.trips.map((x) => x.metric), c.now.reverts.length], [['post-merge-revert'], 1]);
t('AC1 figures: an empty release has no means', figures([]), { tickets: 0, keys: [], fix_tries: null, person_tries: null, parked_hours: null, reverts: [], error_parks: {} });

// ---- DS-1471: only what a release could have caused is charged to it ----------------------------------------
// A scratch repo state's stuck intervals, read the way machineRows reads them (stuckReader), for the
// standing batch.
const stuckState = (name, intervals) => {
  const dir = join(S, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'stuck-intervals.jsonl'), intervals.map(([key, cause, start, end]) => JSON.stringify({ key, batch: null, cause, start: iso(start), end: end == null ? null : iso(end), recorded: iso(start) })).join('\n') + '\n');
  return dir;
};
const readerOf = (dir, now) => { const f = parkedHours(dir, { now }); return (r, from, opts) => f(null, null, r.key, from, opts); };

t('DS-1471 AC2: an error-class park is the release\'s; holds, waits on a person, decision or dependency, usage and spawn holds are not',
  ['park: question (application defect)', 'park: failure (runner or resource)', 'park: question (agent mistake)', 'park: hold (base red)', 'park: hold (dependency wait)',
    'park: question (missing decision)', 'park: question', 'park: person-step (agent mistake)', 'park: failure (quota)', 'person-wait', 'put-off', 'unpromoted', 'usage', 'memory: low available']
    .filter(releaseCaused), ['park: question (application defect)', 'park: failure (runner or resource)', 'park: question (agent mistake)']);

const I = Date.parse('2026-12-08T12:00:00Z');
const recs1 = [{ at: iso(I - 96 * H), from: 'f'.repeat(40), to: P, merges: 1 }, { at: iso(I), from: P, to: R, merges: 3 }, { at: iso(I + 50 * H), from: R, to: 'c'.repeat(40), merges: 1 }];
const live1 = liveChanges(recs1);
t('DS-1471 AC1 liveSpans: from a release\'s install to the next install recorded', [liveSpans(live1, R), liveSpans(live1, 'c'.repeat(40))[0][1], liveSpans(live1, 'd'.repeat(40))], [[[I, I + 50 * H]], Infinity, [[-Infinity, Infinity]]]);
t('DS-1471 AC1 liveSpans: the first recorded install\'s predecessor was live until it', liveSpans(live1, 'f'.repeat(40)), [[-Infinity, I - 96 * H]]);
t('DS-1471 AC1 liveSpans: rolled back to, that predecessor keeps its first tenure too', liveSpans(liveChanges([recs1[1]], [{ at: iso(I + 10 * H), to: P }]), P), [[-Infinity, I], [I + 10 * H, Infinity]]);
// A rollback to P at I + 10h, then an install of 'c' at I + 50h: P was live again between them.
const changes1 = liveChanges(recs1, [{ at: iso(I + 10 * H), to: P }]);
t('DS-1471 AC1 liveSpans: a rollback makes the release it pins live again until the next change', [liveSpans(changes1, P), liveSpans(changes1, R)], [[[I - 96 * H, I], [I + 10 * H, I + 50 * H]], [[I, I + 10 * H]]]);
const st1 = stuckState('ac1-stuck', [
  // admitted long before R: an error park from 10h before its install to 5h after it, and one after the next install
  ['W-1', 'park: question (application defect)', I - 10 * H, I + 5 * H], ['W-1', 'park: failure (runner or resource)', I + 60 * H, I + 62 * H],
  // waiting the whole time R was live
  ['W-2', 'park: hold (dependency wait)', I - 100 * H, I + 20 * H], ['W-2', 'park: question (missing decision)', I + H, I + 30 * H], ['W-2', 'usage', I + 2 * H, I + 4 * H], ['W-2', 'person-wait', I + 3 * H, I + 6 * H],
]);
const ch1 = chargedRows([row(R, { key: 'W-1', admitted_at: iso(I - 200 * H) }), row(R, { key: 'W-2', admitted_at: iso(I - 200 * H) })], live1, readerOf(st1, I + 70 * H), I + 70 * H);
t('DS-1471 AC1: a ticket admitted before the release is charged only the time parked while it was live', ch1[0].parked_hours, 5);
t('DS-1471 AC2: time in a waiting class is not charged', ch1[1].parked_hours, 0);
const stRb = stuckState('ac1-rollback', [['W-3', 'park: question (application defect)', I - 2 * H, I + 20 * H]]);
const chRb = chargedRows([row(P, { key: 'W-3', admitted_at: iso(I - 50 * H) })], changes1, readerOf(stRb, I + 70 * H), I + 70 * H);
t('DS-1471 AC1: a release live again after a rollback is charged its parked time in both spans', chRb[0].parked_hours, 12);

// AC3: a park made before the release went in is not its error park; one made after is.
const dated = (cls, at) => ({ park_records: [{ at: iso(at), class: cls }] });
c = compare(recs1[1], [...many(10, P), ...many(9, R), row(R, dated('application defect', I - 16 * H))]);
t('DS-1471 AC3: a park from before the install does not count against the release', [c.trips, c.now.error_parks], [[], {}]);
c = compare(recs1[1], [...many(10, P), ...many(9, R), row(R, dated('application defect', I + H))]);
t('DS-1471 AC3: a park after the install still trips a new class', [c.trips.map((x) => x.metric), c.now.error_parks], [['new-error-class-parks'], { 'application defect': 1 }]);
c = compare(recs1[1], [...many(10, P), ...many(9, R), row(R, { park_records: [{ at: null, class: 'application defect' }] })]);
t('DS-1471 AC3: a park with no time cannot be shown to be the release\'s, so it is not counted', c.now.error_parks, {});

// AC4: medians, so one or two long-lived tickets do not move the figure.
c = compare(rel, [...before, ...many(8, R), row(R, { parked_hours: 300 }), row(R, { parked_hours: 200 })]);
t('DS-1471 AC4: two long-lived tickets do not trip parked hours', [c.now.parked_hours, c.trips], [2, []]);

// AC4: the 2026-12-08 trip replayed. 63f7f6d (R) went in at I, after 0e820d (P) four days earlier. Its ten
// tickets' parked hours were mostly holds logged before it existed, and SV-4844's application-defect park
// was made and answered under the release before; P's tickets held 80h and failed on a runner 8.5h each.
const LONG = [['DS-1082', 242], ['SV-4860', 147], ['DS-1197', 126], ['DS-1109', 118], ['DS-1251', 102]];
const st4 = stuckState('ac4-stuck', [
  ...LONG.map(([k, h]) => [k, 'park: hold (dependency wait)', I - h * H, I]),
  ...['SV-4870', 'DS-1290', 'DS-1301', 'SV-4881'].map((k) => [k, 'park: question (missing decision)', I - 139 * H, I + H]),
  ['SV-4844', 'park: hold (dependency wait)', Date.parse('2026-12-05T19:19:00Z'), Date.parse('2026-12-07T20:07:00Z')],
  ['SV-4844', 'park: question (application defect)', Date.parse('2026-12-07T20:07:00Z'), Date.parse('2026-12-08T10:01:00Z')],
  ...Array.from({ length: 10 }, (_, i) => [[`B-${i}`, 'park: hold (dependency wait)', I - 90 * H, I - 10 * H], [`B-${i}`, 'park: failure (runner or resource)', I - 9 * H, I - 0.5 * H]]).flat(),
]);
const at4 = I + 2.5 * H;
const after4 = [...LONG.map(([k]) => k), 'SV-4870', 'DS-1290', 'DS-1301', 'SV-4881', 'SV-4844'];
const rows4 = [
  ...Array.from({ length: 10 }, (_, i) => row(P, { key: `B-${i}`, admitted_at: iso(I - 200 * H), ...dated('runner or resource', I - 9 * H) })),
  ...after4.map((k) => row(R, { key: k, admitted_at: iso(I - 300 * H), ...(k === 'SV-4844' ? dated('application defect', Date.parse('2026-12-07T20:07:00Z')) : {}) })),
];
const raw4 = rows4.map((r) => ({ ...r, parked_hours: readerOf(st4, at4)(r, Date.parse(r.admitted_at)) }));
const avg = (side) => side.reduce((n, r) => n + r.parked_hours, 0) / side.length;
const rawRatio = avg(raw4.filter((r) => r.start_records[0].desk_commit === R)) / avg(raw4.filter((r) => r.start_records[0].desk_commit === P));
t('DS-1471 AC4 replay: counted the old way, every hour from admission averaged, it is the 1.53x that tripped', [rawRatio.toFixed(2), figures(raw4.filter((r) => r.start_records[0].desk_commit === R)).error_parks], ['1.53', { 'application defect': 1 }]);
c = compare(recs1[1], chargedRows(rows4, live1, readerOf(st4, at4), at4));
t('DS-1471 AC4 replay: charged only what the release could cause, it does not trip', [c.trips, c.now.parked_hours, c.before.parked_hours, c.now.error_parks], [[], 0, 8.5, {}]);
t('DS-1471 AC5: the figures name the tickets on each side', [c.now.keys.length, c.now.keys.includes('o__app DS-1082'), c.before.keys.includes('o__app B-0')], [10, true, true]);

// The pass's step: judged once its window closes, never before, and only once.
const d1 = join(S, 'maint1');
const h1 = join(S, 'home1');
recordRelease(d1, { at: T0, from: P, to: R, merges: 2 }, h1);
t('AC1 hold: the release before an unjudged one is held from pruning', [...heldCommits(h1)], [P]);
let reads = 0;
const clean = () => { reads += 1; return [...before, ...many(10, R)]; };
let out = watchRelease({ dir: d1, src: S, home: h1, at: new Date(T0 + H), rowsFor: () => { reads += 1; return [...before, ...many(4, R)]; } });
t('AC1 step: an open window judges nothing', [out.lines, readWatch(d1).judged?.[R] ?? null, reads], [[], null, 1]);
out = watchRelease({ dir: d1, src: S, home: h1, at: new Date(T0 + H + 60_000), rowsFor: clean });
t('AC1 step: the rows are read at most once an hour', reads, 1);
mkdirSync(join(d1, 'release.lock.d'));
writeFileSync(join(d1, 'release.lock.d', 'pid'), String(process.pid));
out = watchRelease({ dir: d1, src: S, home: h1, at: new Date(T0 + 3 * H), rowsFor: clean });
t('AC1 step: while the auto-release holds its lock, nothing is judged', [out.lines, reads], [[], 1]);
rmSync(join(d1, 'release.lock.d'), { recursive: true });
let since = null;
out = watchRelease({ dir: d1, src: S, home: h1, at: new Date(T0 + 3 * H), rowsFor: (o) => { since = o.since; return clean(); } });
t('AC1 step: a closed window is judged and said', [readWatch(d1).judged[R].verdict, out.lines.length, /clean: 10 ticket\(s\), fix tries 1\.00, median parked hours 2\.0/.test(out.lines[0])], ['clean', 1, true]);
t('AC1 step: the rows reach back as far as the lever evaluation reads, for tickets that queued long before', (T0 + 3 * H - since) / (24 * H), 180);
const v1 = readWatch(d1).judged[R];
t('DS-1471 AC5: the stored verdict names the tickets on each side, so it can be replayed', [v1.now.keys.length, v1.before.keys.length, v1.before.keys.every((k) => before.some((r) => `o__app ${r.key}` === k))], [10, 10, true]);
t('AC1 hold: a judged release holds nothing', [...heldCommits(h1)], []);
out = watchRelease({ dir: d1, src: S, home: h1, at: new Date(T0 + 5 * H), rowsFor: clean });
t('AC1 step: a judged release is not read again', [out.lines, reads], [[], 2]);

// ---- DS-1928: the check runs apart from the pass, on a lock of its own -------------------------------------
const lockAt = (dir, name) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'pid'), String(process.pid)); };
const dropLock = (dir, name) => rmSync(join(dir, name), { recursive: true });
const d8 = join(S, 'maint1928');
const h8 = join(S, 'home1928');
const step8 = (hours, over = {}) => watchRelease({ dir: d8, src: S, home: h8, at: new Date(T0 + hours * H), rowsFor: clean, ...over });
const due8 = (hours) => checkDue({ dir: d8, src: S, at: new Date(T0 + hours * H) });
recordRelease(d8, { at: T0, from: P, to: R, merges: 2 }, h8);
t('DS-1928 due: a release not yet judged is due a check', due8(1), true);
lockAt(d8, 'release-check.lock.d');
reads = 0;
out = step8(1);
t('DS-1928 AC2: while one check runs, no second is due and one started anyway reads nothing', [due8(1), out.lines, reads], [false, [], 0]);
dropLock(d8, 'release-check.lock.d');
const during = [];
out = step8(1, { rowsFor: () => { during.push(existsSync(join(d8, 'release-check.lock.d')), existsSync(join(d8, 'release.lock.d'))); lockAt(d8, 'release.lock.d'); return clean(); } });
t('DS-1928: while the logs are read the check holds its own lock and not the release\'s', during, [true, false]);
t('DS-1928: an install still going when the rows are read leaves the release for the next check', [/nothing judged/.test(out.lines[0]), readWatch(d8).judged?.[R] ?? null, existsSync(join(d8, 'release-check.lock.d'))], [true, null, false]);
dropLock(d8, 'release.lock.d');
// A check killed while it reads: its lock names a process that is gone.
const dead = spawnSync(process.execPath, ['-e', '']).pid;
mkdirSync(join(d8, 'release-check.lock.d'));
writeFileSync(join(d8, 'release-check.lock.d', 'pid'), String(dead));
t('DS-1928 AC4: a killed check is due again an hour after it began, not before', [due8(1.5), due8(3)], [false, true]);
let threw = null;
try { step8(3, { rowsFor: () => { throw new Error('crashed'); } }); } catch (e) { threw = e.message; }
t('DS-1928 AC4: a check that crashes leaves no lock held', [threw, existsSync(join(d8, 'release-check.lock.d')), existsSync(join(d8, 'release.lock.d'))], ['crashed', false, false]);
out = step8(5);
t('DS-1928 AC4: the next one due judges the release', [readWatch(d8).judged[R].verdict, out.lines.length], ['clean', 1]);
// The watch state is read again before judging: a rollback by hand while the logs were read stands.
const d9 = join(S, 'maint1928b');
recordRelease(d9, { at: T0, from: P, to: R, merges: 2 }, h8);
out = watchRelease({ dir: d9, src: S, home: h8, at: new Date(T0 + 3 * H), rowsFor: () => {
  writeFileSync(join(d9, 'release-watch.json'), JSON.stringify({ ...readWatch(d9), pinned: { commit: P, tripped: R, pr: 5 } }));
  return [...before, ...many(10, R, { fix_tries: 2 })];
} });
t('DS-1928: a release rolled back by hand while the logs were read is not judged over it', [out.lines, readWatch(d9).pinned.pr, readWatch(d9).judged ?? null], [[], 5, null]);

// AC5 and AC6: one configured repo, with finished tickets on both releases and a park in one's log.
const keptBase = join(S, 'kept');
const keptState = join(keptBase,'.desk-autopilot', 'o__app');
mkdirSync(join(keptBase,'.config/desk/repos/o__app'), { recursive: true });
writeFileSync(join(keptBase,'.config/desk/repos/o__app/config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `o/app` |\n| Default branch | `main` |\n');
mkdirSync(join(keptBase,'desk/repos/o__app'), { recursive: true });
for (const x of ['logs', 'workers']) mkdirSync(join(keptState, x), { recursive: true });
const logOf = (k) => join(keptState, 'logs', `${k}.log`);
const logText = (k, park) => [
  { type: 'desk_spawn', session: `s-${k}`, stage: '0', model: 'opus', effort: 'high', at: iso(T0 + H) }, { type: 'system', subtype: 'init', session_id: `s-${k}`, model: 'claude-opus-5-6' },
  { type: 'assistant', timestamp: iso(T0 + 2 * H), message: { id: `m-${k}`, content: [{ type: 'text', text: `AUTOPILOT_PARK: ${park}` }] } }, { type: 'result', subtype: 'success', session_id: `s-${k}`, total_cost_usd: 1.5, usage: { input_tokens: 5, output_tokens: 5 } },
].map((x) => JSON.stringify(x)).join('\n') + '\n';
const tickets8 = {};
for (const [i, commit] of [P, P, R, R].entries()) {
  const k = `K-${i}`;
  tickets8[k] = { key: k, state: 'done', branch: `fix/${k}`, added_at: iso(T0 + i * 60_000), merged_at: iso(T0 + 3 * H + i * 60_000), fix_tries: [{ at: iso(T0 + 2 * H), kind: 'checks' }] };
  writeFileSync(join(keptState, 'workers', `${k}.runs.jsonl`), `${JSON.stringify({ at: iso(T0 + H), ticket: k, session: `s-${k}`, desk_commit: commit, levers: [] })}\n`);
  writeFileSync(logOf(k), logText(k, 'the base is red'));
  utimesSync(logOf(k), new Date(T0 + 3 * H), new Date(T0 + 3 * H));
}
writeFileSync(join(keptBase,'desk/repos/o__app/queue.json'), JSON.stringify({ version: 1, tickets: tickets8 }));
writeFileSync(join(keptState, 'post-merge.jsonl'), `${JSON.stringify({ kind: 'revert', ticket: 'K-3', at: iso(T0 + 4 * H) })}\n${JSON.stringify({ kind: 'scan', complete: true, at: iso(T0 + 5 * H) })}\n`);
const savedRows = join(keptBase,'rows.json');
const rowsNow = (saved) => {
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', `const { machineRows } = await import(${JSON.stringify(join(ROOT, 'desk/bin/release-watch.mjs'))}); console.log(JSON.stringify(machineRows({ since: ${T0 - H}, now: ${T0 + 6 * H}, saved: ${JSON.stringify(saved)} })));`],
    { encoding: 'utf8', env: { ...process.env, HOME: keptBase,DESK_HOME: join(keptBase,'desk'), DESK_CONFIG_ROOT: join(keptBase,'.config/desk') } });
  try { return JSON.parse(p.stdout); } catch { return p.stderr; }
};
const plain = rowsNow(null);
const first8 = rowsNow(savedRows);
const second8 = rowsNow(savedRows);
const parksIn = (rows) => rows.map((x) => x.parks_by_class);
t('DS-1928 AC6: the rows read four tickets and their parks', [plain.length, parksIn(plain)[0], plain[3].reverts], [4, { 'base red': 1 }, 1]);
t('DS-1928 AC6: with saved readings, written or read back, the rows are the same', [JSON.stringify(first8) === JSON.stringify(plain), JSON.stringify(second8) === JSON.stringify(plain)], [true, true]);
t('DS-1928 AC6: and so are the verdict and the figures', [JSON.stringify(compare(rel, second8)) === JSON.stringify(compare(rel, plain)), compare(rel, plain).trips.map((x) => x.metric), compare(rel, plain).before.tickets], [true, ['post-merge-revert'], 2]);
// A log's text changed under the same size and time shows whether it was read: only a reader would see it.
const swap = (k, later) => {
  writeFileSync(logOf(k), logText(k, 'usage limit....'));
  utimesSync(logOf(k), new Date(T0 + 3 * H), new Date(T0 + 3 * H + later));
};
swap('K-0', 0);
swap('K-1', 5_000);
const third8 = rowsNow(savedRows);
t('DS-1928 AC5: a finished ticket\'s logs are not read again until they change', parksIn(third8).slice(0, 2), [{ 'base red': 1 }, { quota: 1 }]);
t('DS-1928 AC5: a queue entry that changed is read again', (() => {
  tickets8['K-0'].state = 'parked';
  writeFileSync(join(keptBase,'desk/repos/o__app/queue.json'), JSON.stringify({ version: 1, tickets: tickets8 }));
  const got = rowsNow(savedRows)[0];
  return [got.state, got.parks_by_class];
})(), ['parked', { quota: 1 }]);

// ---- DS-1517: the 9 Dec shape ----------------------------------------------------------------------------
// R went in at 19:55Z and was judged at 21:34Z on ten tickets a side: the "now" ten were desk-skills
// tickets mostly started on P before 19:55 (fix tries 1.20), the "before" ten mixed desk-skills and app
// tickets (0.80): 1.50x, past the 1.25x margin, so it rolled back and pinned P.
const D9 = Date.parse('2026-12-09T19:55:00Z');
const rel9 = { at: iso(D9), from: P, to: R, merges: 4 };
const tries = (n, at, person = false) => Array.from({ length: n }, () => ({ at: iso(at), kind: person ? 'instruction' : 'checks', person }));
const t9 = (repo, starts, over = {}) => row(starts[0][1], { slug: repo, merged_at: iso(starts.at(-1)[0] + H / 2), start_records: starts.map(([at, desk_commit]) => ({ at: iso(at), desk_commit })), ...over });
// "before": five desk-skills and five app tickets started and finished on P; desk-skills averaged 1.0 try, app 0.6.
const before9 = [
  ...Array.from({ length: 5 }, () => t9('o__desk-skills', [[D9 - 30 * H, P]], { fix_tries: 1, fix_try_records: tries(1, D9 - 29 * H) })),
  ...Array.from({ length: 5 }, (_, i) => t9('o__app', [[D9 - 30 * H, P]], { fix_tries: i < 3 ? 1 : 0, fix_try_records: tries(i < 3 ? 1 : 0, D9 - 29 * H) })),
];
// "now": eight desk-skills tickets started on P before 19:55 and resumed on R, each with a try on P and
// one on R (two of them a person's resume with an instruction); two started on R with one try each.
const now9 = [
  ...Array.from({ length: 8 }, (_, i) => t9('o__desk-skills', [[D9 - 5 * H, P], [D9 + H / 2, R]], {
    fix_tries: i < 2 ? 2 : (i < 4 ? 1 : 1), fix_try_records: [...tries(1, D9 - 4 * H), ...(i < 2 ? tries(1, D9 + H / 2, true) : [])] })),
  ...Array.from({ length: 2 }, () => t9('o__desk-skills', [[D9 + H / 4, R]], { fix_tries: 1, fix_try_records: tries(1, D9 + H / 2) })),
];
// The old way: the last ten finished on R against the last ten on P, whatever their repo or start.
const old9 = (side, commit) => side.filter((r) => r.start_records.at(-1).desk_commit === commit).reduce((n, r) => n + r.fix_tries, 0) / 10;
t('DS-1517 AC5 replay: counted the old way, the 9 Dec samples are the 0.80 -> 1.20 that tripped', [old9(before9, P).toFixed(2), old9(now9, R).toFixed(2), old9(now9, R) / old9(before9, P) > 1.25], ['0.80', '1.20', true]);
c = compare(rel9, [...before9, ...now9]);
t('DS-1517 AC1: only the tickets whose worker started on the release are its sample', [c.now.tickets, c.now.keys.every((k) => now9.slice(8).some((r) => `${r.slug} ${r.key}` === k))], [2, true]);
t('DS-1517 AC1+AC2: the 9 Dec shape trips nothing, and says which repo was not judged', [c.trips, /o__desk-skills \(2 started on it, 5 on the one before\)/.test(c.note), /o__app \(0 started on it, 5 on the one before\)/.test(c.note)], [[], true, true]);
const spanning = now9.slice(0, 8).map((r) => `${r.slug} ${r.key}`);
t('DS-1517 AC1: a ticket begun on the release before and finished on this one is neither\'s sample',
  [c.repos?.['o__desk-skills']?.before.tickets, [...(c.repos?.['o__desk-skills']?.before.keys ?? []), ...c.now.keys].filter((k) => spanning.includes(k))], [5, []]);
// AC1: a ticket started on the release counts only its tries from the release's install on.
c = compare(rel9, [...many(10, P, { slug: 'o__desk-skills', fix_tries: 1 }),
  ...many(10, R, { slug: 'o__desk-skills', start_records: [{ at: iso(D9 + H), desk_commit: R }], fix_tries: 2, fix_try_records: [...tries(1, D9 - H), ...tries(1, D9 + 2 * H)] })]);
t('DS-1517 AC1: tries made before the release went in are not its own', [c.trips, c.now.fix_tries], [[], 1]);
const startedOnR = (over = {}) => ({ start_records: [{ at: iso(D9 + H / 4), desk_commit: R }], merged_at: iso(D9 + 2 * H), ...over });
// AC2: matched per repo. Each repo's own before: desk-skills 1.00 -> 1.20 (1.2x, inside the margin), but
// the mixed before the old way read had the app's 0.40 in it.
const ds = (n, commit, f, over = {}) => many(n, commit, { slug: 'o__desk-skills', fix_tries: f, ...over });
const app = (n, commit, f, over = {}) => many(n, commit, { slug: 'o__app', fix_tries: f, ...over });
const perRepo = [...app(10, P, 0.4), ...ds(10, P, 1), ...ds(8, R, 1, startedOnR()), ...ds(2, R, 2, startedOnR()), ...app(3, R, 4, startedOnR())];
c = compare(rel9, perRepo);
t('DS-1517 AC2: each repo is compared with its own before', [c.trips, c.repos?.['o__desk-skills']?.now.fix_tries?.toFixed(2), c.repos?.['o__desk-skills']?.before.fix_tries?.toFixed(2), c.repos?.['o__desk-skills']?.judged], [[], '1.20', '1.00', true]);
t('DS-1517 AC2: a repo with fewer than the minimum on a side is not judged', [c.repos?.o__app?.judged, c.repos?.o__app?.now.tickets, /o__app \(3 started on it, 10 on the one before\)/.test(c.note)], [false, 3, true]);
c = compare(rel9, [...app(10, P, 0.4), ...ds(10, P, 1), ...ds(10, R, 2, startedOnR())]);
t('DS-1517 AC2: a repo that rose past the margin against its own before still trips, named', [c.trips.map((x) => [x.metric, x.repo ?? null]), /^o__desk-skills: fix tries per ticket rose from 1\.00 to 2\.00/.test(c.trips[0]?.why ?? '')], [[['fix-tries', 'o__desk-skills']], true]);
// AC2: the window closes once one repo has its tickets in, so a release whose first ten span two repos
// is not judged on samples no repo can be judged on.
const split = [...ds(6, R, 1, startedOnR()), ...app(4, R, 1, startedOnR())];
t('DS-1517 AC2 window: ten tickets over two repos leave it open; ten in one repo close it',
  [windowOf(rel9, split, D9 + 3 * H).closed, windowOf(rel9, [...split, ...ds(4, R, 1, startedOnR())], D9 + 3 * H).closed, windowOf(rel9, split, D9 + 72 * H).closed], [false, true, true]);
// AC3: a try the person started (a needs-you answer, a resume with an instruction) is not the release's.
const withPerson = ds(10, R, 2, startedOnR({ fix_try_records: [...tries(1, D9 + H), ...tries(1, D9 + H, true)] }));
c = compare(rel9, [...ds(10, P, 1, { fix_try_records: tries(1, D9 - 10 * H) }), ...withPerson]);
t('DS-1517 AC3: the person\'s fix tries are counted apart, not as the release\'s', [c.trips, c.now.fix_tries, c.now.person_tries, c.before.person_tries], [[], 1, 1, 0]);
// AC3 on the 9 Dec shape: the mixed-repo before with five more desk-skills tickets, the now begun mostly
// on the release before, and ten desk-skills tickets started on the release, three of them resumed by
// the person with an instruction (counted 1.30 a ticket the old way, against desk-skills' 1.00).
const now9r = ds(10, R, 1, startedOnR()).map((r, i) => ({ ...r, fix_tries: i < 3 ? 2 : 1, fix_try_records: [...tries(1, D9 + H), ...(i < 3 ? tries(1, D9 + 2 * H, true) : [])] }));
c = compare(rel9, [...before9, ...ds(5, P, 1, { fix_try_records: tries(1, D9 - 29 * H), start_records: [{ at: iso(D9 - 30 * H), desk_commit: P }] }), ...now9, ...now9r]);
t('DS-1517 AC3 on the 9 Dec shape: the person\'s resumes are not the release\'s, so nothing trips',
  [c.trips, c.repos?.['o__desk-skills']?.now.fix_tries, c.repos?.['o__desk-skills']?.now.person_tries?.toFixed(2), c.repos?.['o__desk-skills']?.judged], [[], 1, '0.30', true]);
const fx = figures(withPerson, D9);
t('DS-1517 AC3: the figures and the verdict line say how many the person started', [fx.fix_tries, fx.person_tries], [1, 1]);

// ---- a desk-skills checkout whose main went P -> two merges -> R, and a desk home keeping both releases ----
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const ghBin = join(S, 'bin');
mkdirSync(ghBin);
// Its PR list answers only a confirming read, as desk's gh wrapper does where direct background reads are denied.
writeFileSync(join(ghBin, 'gh'), '#!/bin/sh\necho "$*" >> "$GH_LOG"\ncase "$1 $2" in\n  "pr create") echo "https://github.com/o/desk-skills/pull/77" ;;\n  "pr view") cat "$GH_VIEW" ;;\n  "pr list") [ "$DESK_GH_CONFIRM" = 1 ] || exit 1; [ -z "$GH_LIST" ] || cat "$GH_LIST" ;;\nesac\n');
chmodSync(join(ghBin, 'gh'), 0o755);
process.env.PATH = `${ghBin}:${process.env.PATH}`;

function fixture(name) {
  const base = join(S, name);
  const origin = join(base, 'origin.git');
  const src = join(base, 'src');
  const g = (...a) => sh('git', ['-C', src, ...a]);
  sh('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  sh('git', ['init', '-q', '-b', 'main', src]);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['remote.origin.url', 'https://github.com/o/desk-skills'],
    ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], [`url.${origin}.insteadOf`, 'https://github.com/o/desk-skills']]) g('config', k, v);
  const put = (f, body, msg) => { writeFileSync(join(src, f), body); g('add', f); g('commit', '-q', '-m', msg); };
  put('a.txt', 'one\n', 'chore: start');
  const p = g('rev-parse', 'HEAD');
  g('switch', '-q', '-c', 'feat/x');
  put('x.txt', 'x\n', 'feat: x');
  g('switch', '-q', 'main');
  g('merge', '-q', '--no-ff', '-m', 'Merge pull request #5 from o/feat-x', 'feat/x');
  put('y.txt', 'y\n', 'feat: y (#6)');
  const r = g('rev-parse', 'HEAD');
  g('push', '-q', 'origin', 'main');
  g('fetch', '-q', 'origin');
  const home = join(base, 'desk');
  for (const [n, commit, at] of [['p1', p, T0 - 24 * H], ['r1', r, T0]]) {
    mkdirSync(join(home, 'releases', n, 'bin'), { recursive: true });
    writeFileSync(join(home, 'releases', n, 'release.json'), JSON.stringify({ commit, at: iso(at), release: n }));
  }
  symlinkSync(join('releases', 'r1'), join(home, 'current'));
  return { base, origin, src, g, p, r, home, dir: join(base, 'maint'), state: join(base, 'state') };
}

// ---- AC2: a hard trip pins the previous release, opens the revert PR and raises one needs-you item --------
const f = fixture('ac2');
process.env.GH_LOG = join(f.base, 'gh.log');
recordRelease(f.dir, { at: T0, from: f.p, to: f.r, merges: 2 }, f.home);
t('AC2 hold: install.sh\'s prune keeps the release a rollback may need', [pruneReleases(1, f.home), existsSync(join(f.home, 'releases', 'p1'))], [[], true]);
let restarts = 0;
// The 9 Dec shape (DS-1517 AC5): a mixed-repo before, a now started mostly on the previous release, and
// ten desk-skills tickets started on the release itself, one app ticket among them reverted.
const startsAt = (...s) => ({ start_records: s.map(([at, desk_commit]) => ({ at: iso(at), desk_commit })) });
const trip9 = [
  ...many(5, f.p, { slug: 'o__desk-skills', ...startsAt([T0 - 30 * H, f.p]) }), ...many(5, f.p, startsAt([T0 - 30 * H, f.p])),
  ...many(8, f.p, { slug: 'o__desk-skills', ...startsAt([T0 - 5 * H, f.p], [T0 + H / 2, f.r]) }),
  row(f.r, { key: 'T-REV', reverts: 1, ...startsAt([T0 + H / 4, f.r]) }), ...many(10, f.r, { slug: 'o__desk-skills', ...startsAt([T0 + H / 4, f.r]) }),
];
const tripRows = () => trip9;
out = watchRelease({ dir: f.dir, src: f.src, at: new Date(T0 + 2 * H), rowsFor: tripRows, home: f.home, state: f.state, restart: () => { restarts += 1; return ['merge driver restarted']; } });
const installed = JSON.parse(readFileSync(join(f.home, 'installed.json'), 'utf8'));
t('AC2 pin: the previous release is current and recorded as installed', [readlinkSync(join(f.home, 'current')), installed.commit, installed.release], ['releases/p1', f.p, 'p1']);
t('AC2 pin: what runs is moved onto it', restarts, 1);
const branch = `revert/desk-release-${f.r.slice(0, 12)}`;
const reverted = sh('git', ['-C', f.origin, 'log', '--format=%s', `main..${branch}`]).split('\n');
// git log lists the last revert first: the newest merge was reverted first.
t('AC2 revert PR: one branch reverts every merge between the releases, newest first', reverted, ['Revert "Merge pull request #5 from o/feat-x"', 'Revert "feat: y (#6)"']);
t('AC2 revert PR: the branch undoes the release exactly', sh('git', ['-C', f.origin, 'diff', '--stat', f.p, branch]), '');
const gh = readFileSync(process.env.GH_LOG, 'utf8');
t('AC2 revert PR: opened against main from that branch', [/^pr create --base main --head revert\/desk-release-/m.test(gh), /title revert: roll back desk release/.test(gh)], [true, true]);
const asks = readAsks(f.state);
t('AC2 needs-you: exactly one item', asks.length, 1);
t('AC2 needs-you: it names the merges, the metric and the evidence',
  ['Merge pull request #5 from o/feat-x', 'feat: y (#6)', 'post-merge-revert', 'o__app T-REV was reverted after merging', 'revert PR #77', f.p.slice(0, 12)].filter((s) => !asks[0].text.includes(s)), []);
t('DS-2107 AC2 the item and the revert PR\'s own body give the merge command that checks for a Codex seat', [asks[0].text, gh].map((s) => /Merge (?:it|this), pinned to its head \(node ~\/\.claude\/desk\/bin\/gate\.mjs may-arm (\S+) --merge --repo \S+ && gh pr merge \1 /.exec(s)?.[1]), ['77', '<n>']);
t('AC2 state: the trip and the pin are kept', [readWatch(f.dir).judged[f.r].verdict, readWatch(f.dir).pinned?.pr, readWatch(f.dir).pinned?.commit], ['tripped', 77, f.p]);
t('DS-1471 AC1 state: the rollback is kept as the pinned release going live again', readWatch(f.dir).rollbacks, [{ at: iso(T0 + 2 * H), to: f.p }]);
t('AC2 lines: the pass says what it did', ['tripped', 'pinned the previous release', 'opened revert PR #77', 'raised a needs-you item'].filter((s) => !out.lines.some((l) => l.includes(s))), []);
out = watchRelease({ dir: f.dir, src: f.src, at: new Date(T0 + 4 * H), rowsFor: tripRows, home: f.home, state: f.state, restart: () => [] });
t('AC2 once: a later pass raises nothing more', [out.lines, readAsks(f.state).length], [[], 1]);

const tripKeys = (side) => trip9.filter((x) => x.start_records.every((st) => st.desk_commit === side)).map((x) => `${x.slug} ${x.key}`).sort();
t('DS-1517 AC4 needs-you: it names both samples\' tickets and the command to unpin',
  [asks[0].text.includes(`Weighed on the tickets started on ${f.r.slice(0, 12)}: o__app T-REV`), /against those started on [0-9a-f]{12}: o__app T-\d+, o__app T-\d+/.test(asks[0].text), asks[0].text.includes('desk-q rollback --unpin'), /next release past it that passes the auto-release's check is installed and watched/.test(asks[0].text)],
  [true, true, true, true]);
t('DS-1517 AC4 needs-you: each side lists every ticket it was weighed on', [[...readWatch(f.dir).judged[f.r].now.keys].sort(), [...readWatch(f.dir).judged[f.r].before.keys].sort()], [tripKeys(f.r), tripKeys(f.p)]);
t('DS-1517 AC4 needs-you: on the 9 Dec shape the tickets begun on the release before are on neither side', trip9.slice(10, 18).map((x) => `${x.slug} ${x.key}`).filter((k) => asks[0].text.includes(`${k},`) || asks[0].text.endsWith(k)), []);
const pushed = rollbackPush({ dir: f.dir, self: 'o__desk-skills', pushRow: () => 'yes' });
t('DS-1517 AC4 push: the rollback is pushed once under its own key, with the needs-you text', [pushed.length, pushed[0]?.key, pushed[0]?.text === asks[0].text], [1, `release-rollback-${f.r.slice(0, 12)}`, true]);
t('DS-1517 AC4 push: none where the push row says no; an unset row reads as yes', [rollbackPush({ dir: f.dir, self: 'o__desk-skills', pushRow: () => 'no' }), rollbackPush({ dir: f.dir, self: 'o__desk-skills', pushRow: () => null }).length, rollbackPush({ dir: join(S, 'no-rollback'), self: 'o__desk-skills', pushRow: () => 'yes' })], [[], 1, []]);
t('DS-1517 AC4 push: only the repo the needs-you item went to sends it, as every repo\'s pass reads the watch', [readWatch(f.dir).notice?.by, rollbackPush({ dir: f.dir, self: 'o__app', pushRow: () => 'yes' })], ['o__desk-skills', []]);

// DS-1928 AC4: a check killed after its verdict, before its rollback was done, is finished by the next one.
const g5 = fixture('ds1928-killed');
recordRelease(g5.dir, { at: T0, from: g5.p, to: g5.r, merges: 2 }, g5.home);
const trip5 = () => [...many(10, g5.p), row(g5.r, { reverts: 1 }), ...many(9, g5.r)];
const at5 = (hours, over = {}) => watchRelease({ dir: g5.dir, src: g5.src, at: new Date(T0 + hours * H), rowsFor: trip5, home: g5.home, state: g5.state, restart: () => [], ...over });
writeFileSync(join(g5.dir, 'release-watch.json'), JSON.stringify({ checked_at: iso(T0 + 2 * H), judged: { [g5.r]: { at: iso(T0 + 2 * H), from: g5.p, verdict: 'tripped' } },
  rolling_back: { tripped: g5.r, previous: g5.p, metric: 'post-merge-revert', evidence: 'T-X was reverted after merging', samples: { now: ['o__app T-X'], before: ['o__app T-Y'] } } }));
out = at5(4, { rowsFor: () => { throw new Error('read the logs'); } });
t('DS-1928 AC4: the next check finishes a rollback one was killed in, reading no logs',
  [readlinkSync(join(g5.home, 'current')), readWatch(g5.dir).pinned?.pr, readAsks(g5.state).length, readWatch(g5.dir).rolling_back ?? null], ['releases/p1', 77, 1, null]);
// Killed once the pin and its PR were written, it only has the needs-you item left to raise.
writeFileSync(join(g5.dir, 'release-watch.json'), JSON.stringify({ ...readWatch(g5.dir), notice: undefined, rolling_back: { tripped: g5.r, previous: g5.p, metric: 'm', evidence: 'e', samples: null, pinned: true } }));
out = at5(6);
t('DS-1928 AC4: one killed after its revert PR was opened keeps that PR', [out.lines.some((l) => /revert PR #77 was opened before/.test(l)), readWatch(g5.dir).pinned?.pr, readWatch(g5.dir).notice?.key], [true, 77, `release-rollback-${g5.r.slice(0, 12)}`]);
// A pin lifted since (desk-q rollback --unpin, a newer install) ends it.
writeFileSync(join(g5.dir, 'release-watch.json'), JSON.stringify({ judged: readWatch(g5.dir).judged, rolling_back: { tripped: g5.r, previous: g5.p, metric: 'm', evidence: 'e', samples: null, pinned: true } }));
t('DS-1928 AC4: a rollback whose pin was lifted since is not made again', checkDue({ dir: g5.dir, src: g5.src, at: new Date(T0 + 8 * H) }), false);

// DS-1928 AC4: killed part way through the rollback itself. The pin is written before the previous release
// goes live, so an install in between is held, and the next check is due at once.
const g6 = fixture('ds1928-midway');
recordRelease(g6.dir, { at: T0, from: g6.p, to: g6.r, merges: 2 }, g6.home);
const trip6 = () => [...many(10, g6.p), row(g6.r, { reverts: 1 }), ...many(9, g6.r)];
const at6 = (hours, over = {}) => watchRelease({ dir: g6.dir, src: g6.src, at: new Date(T0 + hours * H), rowsFor: trip6, home: g6.home, state: g6.state, restart: () => [], ...over });
let midway = null;
at6(2, { restart: () => { midway = readWatch(g6.dir); return []; } });
t('DS-1928 AC4: as the previous release goes live the pin is already written, with no PR yet',
  [midway?.pinned?.commit, midway?.pinned?.tripped, midway?.pinned?.pr, midway?.rolling_back?.pinned], [g6.p, g6.r, null, true]);
const branch6 = `revert/desk-release-${g6.r.slice(0, 12)}`;
const head6 = () => sh('git', ['-C', g6.origin, 'rev-parse', branch6]);
const pushed6 = head6();
// The state such a kill leaves, the revert branch pushed. Main moves on, so a branch made again differs.
const killed6 = () => writeFileSync(join(g6.dir, 'release-watch.json'), JSON.stringify(midway));
killed6();
t('DS-1928 AC4: a rollback killed part way is due at once, not an hour later, and holds the tripped release',
  [checkDue({ dir: g6.dir, src: g6.src, at: new Date(T0 + 2 * H + 60_000) }), /^desk is pinned to/.test(pinBlocks({ dir: g6.dir, src: g6.src, to: g6.r }) ?? '')], [true, true]);
writeFileSync(join(g6.src, 'more.txt'), 'more\n');
g6.g('add', 'more.txt');
g6.g('commit', '-q', '-m', 'feat: more (#8)');
const more6 = g6.g('rev-parse', 'HEAD');
g6.g('push', '-q', 'origin', 'main');
process.env.GH_LIST = join(g6.base, 'list.json');
writeFileSync(process.env.GH_LIST, JSON.stringify([{ number: 41, url: 'https://github.com/o/desk-skills/pull/41' }]));
out = at6(2.1);
t('DS-1928 AC4: killed once its revert PR was open but not noted, it finds that PR and leaves the branch alone',
  [readWatch(g6.dir).pinned?.pr, out.lines.some((l) => /revert PR #41 was opened before/.test(l)), head6() === pushed6, readWatch(g6.dir).rolling_back ?? null], [41, true, true, null]);
t('DS-1928 AC4: finished later, it covers main as it was at the trip, and went live once',
  [readWatch(g6.dir).pinned?.covers === g6.r, pinBlocks({ dir: g6.dir, src: g6.src, to: more6 }), readWatch(g6.dir).rollbacks.length], [true, null, 1]);
killed6();
writeFileSync(process.env.GH_LIST, '[]');
out = at6(2.2);
t('DS-1928 AC4: killed between the push and the PR, it makes the branch again and opens the PR',
  [readWatch(g6.dir).pinned?.pr, out.lines.some((l) => /opened revert PR #77/.test(l)), head6() === pushed6], [77, true, false]);
// Its PR closed and its branch deleted on GitHub, a later rollback of the release pushes the branch anew.
killed6();
sh('git', ['-C', g6.origin, 'branch', '-q', '-D', branch6]);
out = at6(2.3);
t('DS-1928: a revert branch deleted on GitHub is pushed again', [readWatch(g6.dir).pinned?.pr, out.lines.some((l) => /opened revert PR #77/.test(l)), !!head6()], [77, true, true]);
// One somebody else pushed to since is left as it is.
killed6();
sh('git', ['-C', g6.origin, 'update-ref', `refs/heads/${branch6}`, more6]);
out = at6(2.4);
t('DS-1928: a revert branch somebody pushed to since is not overwritten', [readWatch(g6.dir).pinned?.pr, out.lines.some((l) => /no revert PR opened: git push of/.test(l)), head6() === more6], [null, true, true]);
delete process.env.GH_LIST;
// By hand (desk-q rollback) the same holds: killed part way, the next check or the command run again finishes it.
const g7 = fixture('ds1928-by-hand');
recordRelease(g7.dir, { at: T0 - 24 * H, from: 'd'.repeat(40), to: g7.p, merges: 1 }, g7.home);
recordRelease(g7.dir, { at: T0, from: g7.p, to: g7.r, merges: 2 }, g7.home);
const hand7 = (over = {}) => manualRollback([g7.r], { dir: g7.dir, src: g7.src, home: g7.home, state: g7.state, now: T0 + 2 * H, restart: () => [], ...over });
let midway7 = null;
hand7({ restart: () => { midway7 = readWatch(g7.dir); return []; } });
t('DS-1928: a rollback by hand that finished leaves none to finish, and is refused a second time',
  [readWatch(g7.dir).rolling_back ?? null, checkDue({ dir: g7.dir, src: g7.src, at: new Date(T0 + 4 * H) }), /already rolled back/.test(hand7().text)], [null, false, true]);
const killed7 = () => writeFileSync(join(g7.dir, 'release-watch.json'), JSON.stringify(midway7));
killed7();
const other7 = manualRollback([g7.p], { dir: g7.dir, src: g7.src, home: g7.home, state: g7.state, now: T0 + 2 * H, restart: () => [] });
t('DS-1928: with one killed part way, a rollback of another release is refused and names it, and its record stands',
  [other7.code, other7.text.includes(`the rollback of release ${g7.r.slice(0, 12)} was stopped part way`), readWatch(g7.dir).rolling_back?.tripped === g7.r], [1, true, true]);
let restarts7 = 0;
const r7 = hand7({ restart: () => { restarts7 += 1; return []; } });
t('DS-1928: one killed part way is finished by running it again, what runs moved over again', [r7.code, readWatch(g7.dir).pinned?.pr, readWatch(g7.dir).rolling_back ?? null, restarts7], [0, 77, null, 1]);
// A pin lifted while the rollback runs is not written back, on a first run or a resumed one.
const unpin7 = () => { manualRollback(['--unpin'], { dir: g7.dir, src: g7.src, home: g7.home }); return []; };
killed7();
hand7({ restart: unpin7 });
t('DS-1928: a pin lifted while a rollback runs stays lifted, and the needs-you text says so',
  [readWatch(g7.dir).pinned ?? null, /the pin was lifted while the rollback ran/.test(readWatch(g7.dir).notice?.text ?? '')], [null, true]);
killed7();
watchRelease({ dir: g7.dir, src: g7.src, at: new Date(T0 + 2 * H + 60_000), rowsFor: () => { throw new Error('read the logs'); }, home: g7.home, state: g7.state, restart: () => [] });
t('DS-1928: or by the next check', [readWatch(g7.dir).pinned?.pr, readWatch(g7.dir).judged[g7.r].verdict, readWatch(g7.dir).rolling_back ?? null], [77, 'rolled back by hand', null]);

// DS-1517 AC4: the pin holds the tripped release, not the next one main moved on to.
const g3 = fixture('ds1517-pin');
recordRelease(g3.dir, { at: T0, from: g3.p, to: g3.r, merges: 2 }, g3.home);
const g3Trip = () => [...many(10, g3.p), row(g3.r, { reverts: 1 }), ...many(9, g3.r)];
watchRelease({ dir: g3.dir, src: g3.src, at: new Date(T0 + 2 * H), rowsFor: g3Trip, home: g3.home, state: g3.state, restart: () => [] });
writeFileSync(join(g3.src, 'fix.txt'), 'fix\n');
g3.g('add', 'fix.txt');
g3.g('commit', '-q', '-m', 'fix: four P1s (#9)');
const next3 = g3.g('rev-parse', 'HEAD');
process.env.GH_VIEW = join(g3.base, 'view.json');
writeFileSync(process.env.GH_VIEW, JSON.stringify({ state: 'OPEN', mergeCommit: null }));
t('DS-1517 AC4 pin: it still holds the tripped release and anything older', [/until revert PR #77 merges/.test(pinBlocks({ dir: g3.dir, src: g3.src, to: g3.r }) ?? ''), /until revert PR #77 merges/.test(pinBlocks({ dir: g3.dir, src: g3.src, to: g3.p }) ?? '')], [true, true]);
t('DS-1517 AC4 pin: a newer main that passed the gate is not held by it', pinBlocks({ dir: g3.dir, src: g3.src, to: next3 }), null);
// A release installed after the tripped one, before the trip, is rolled back with it: the pin holds it,
// so the next pass does not put the reverted merges straight back.
const g4 = fixture('ds1517-covered');
writeFileSync(join(g4.src, 'later.txt'), 'later\n');
g4.g('add', 'later.txt');
g4.g('commit', '-q', '-m', 'feat: later (#7)');
const later4 = g4.g('rev-parse', 'HEAD');
g4.g('push', '-q', 'origin', 'main');
g4.g('fetch', '-q', 'origin');
recordRelease(g4.dir, { at: T0, from: g4.p, to: g4.r, merges: 2 }, g4.home);
recordRelease(g4.dir, { at: T0 + H, from: g4.r, to: later4, merges: 1 }, g4.home);
watchRelease({ dir: g4.dir, src: g4.src, at: new Date(T0 + 2 * H), rowsFor: () => [...many(10, g4.p), row(g4.r, { reverts: 1 }), ...many(9, g4.r)], home: g4.home, state: g4.state, restart: () => [] });
writeFileSync(join(g4.src, 'fix.txt'), 'fix\n');
g4.g('add', 'fix.txt');
g4.g('commit', '-q', '-m', 'fix: after the trip (#8)');
const fix4 = g4.g('rev-parse', 'HEAD');
process.env.GH_VIEW = join(g4.base, 'view.json');
writeFileSync(process.env.GH_VIEW, JSON.stringify({ state: 'OPEN', mergeCommit: null }));
t('DS-1517 AC4 pin: it holds main as it was at the trip, a release the rollback covered',
  [readWatch(g4.dir).pinned?.covers === later4, readWatch(g4.dir).judged[later4]?.verdict, /until revert PR #77 merges/.test(pinBlocks({ dir: g4.dir, src: g4.src, to: later4 }) ?? '')], [true, 'superseded', true]);
t('DS-1517 AC4 pin: a commit merged past it gets by', pinBlocks({ dir: g4.dir, src: g4.src, to: fix4 }), null);
process.env.GH_VIEW = join(g3.base, 'view.json');
recordRelease(g3.dir, { at: T0 + 3 * H, from: g3.p, to: next3, merges: 1 }, g3.home);
t('DS-1517 AC4 pin: installing it lifts the pin, and says what got past it', [readWatch(g3.dir).pinned ?? null, readWatch(g3.dir).pin_lifted?.by, readWatch(g3.dir).pin_lifted?.tripped], [null, next3, g3.r]);
const g3Lines = watchRelease({ dir: g3.dir, src: g3.src, at: new Date(T0 + 6 * H), rowsFor: () => [...many(10, g3.p), ...many(10, next3)], home: g3.home, state: g3.state, restart: () => [] }).lines;
t('DS-1517 AC4 pin: that release is watched and judged as any other', [readWatch(g3.dir).judged[next3]?.verdict, g3Lines.some((l) => l.includes(`${g3.p.slice(0, 12)} -> ${next3.slice(0, 12)} clean`))], ['clean', true]);

// The auto-release installs C after the pass's clock was read, then the watch rolls back in the same pass:
// the rollback is timed no earlier than that install, so the pinned release is live after it.
const g2 = fixture('ds1471-same-pass');
const C2 = 'c'.repeat(40);
recordRelease(g2.dir, { at: T0, from: g2.p, to: g2.r, merges: 2 }, g2.home);
recordRelease(g2.dir, { at: T0 + 2 * H + 60_000, from: g2.r, to: C2, merges: 1 }, g2.home);
watchRelease({ dir: g2.dir, src: g2.src, at: new Date(T0 + 2 * H), rowsFor: () => [...many(10, g2.p), row(g2.r, { reverts: 1 }), ...many(9, g2.r)], home: g2.home, state: g2.state, restart: () => [] });
const live2 = liveChanges(readReleases(g2.dir), readWatch(g2.dir).rollbacks);
t('DS-1471 AC1 rollback: one made in the pass that installed a later release is timed after that install', [readWatch(g2.dir).rollbacks?.[0]?.at, liveSpans(live2, g2.p).at(-1), liveSpans(live2, C2)], [iso(T0 + 2 * H + 60_000), [T0 + 2 * H + 60_000, Infinity], [[T0 + 2 * H + 60_000, T0 + 2 * H + 60_000]]]);

// The pin holds the auto-release until main carries the revert, and lifts on a PR closed unmerged.
process.env.GH_VIEW = join(f.base, 'view.json');
writeFileSync(process.env.GH_VIEW, JSON.stringify({ state: 'OPEN', mergeCommit: null }));
t('AC2 pin holds: while the revert PR is open', /until revert PR #77 merges/.test(pinBlocks({ dir: f.dir, src: f.src, to: f.r }) ?? ''), true);
// DS-1915 AC1: a pass gives its kept read of the revert PR, and gh is run only where that cannot say it waits.
const ghViews = () => readFileSync(process.env.GH_LOG, 'utf8').split('\n').filter((l) => l.startsWith('pr view')).length;
const pinWith = (view) => { const n = ghViews(); const why = pinBlocks({ dir: f.dir, src: f.src, to: f.r, view }) ?? ''; return [/until revert PR #77 merges/.test(why), ghViews() - n]; };
const viewed = [];
t('DS-1915 pin holds on the pass\'s kept read of the open revert PR, with no gh pr view',
  [pinWith((...a) => { viewed.push(a); return { state: 'OPEN', mergeCommit: null }; }), viewed], [[true, 0], [[77, 'state,mergeCommit', 'o/desk-skills']]]);
t('DS-1915 a kept read that says closed, or one that fails, is read live before the pin could lift',
  [pinWith(() => ({ state: 'CLOSED', mergeCommit: null })), pinWith(() => { throw new Error('unread'); }), readWatch(f.dir).pinned?.pr], [[true, 1], [true, 1], 77]);
// And a Stage 7 ticket's PR, whose merge ends the release's wait on it.
const { stage7Gone } = await import('../desk/bin/maintenance.mjs');
const waitsOn = (state) => stage7Gone((n, fields, repo) => { viewed.push([n, fields, repo]); if (!state) throw new Error('unread'); return { state }; })({ key: 'A-1', state: 'triaged', draft_pr: 41 }, 'acme__widgets', null);
const viewsBefore = ghViews();
t('DS-1915 a Stage 7 ticket\'s PR is read the same way: only a merged one ends the wait',
  [waitsOn('OPEN'), waitsOn(null), waitsOn('MERGED'), viewed.at(-1), ghViews() - viewsBefore], [null, null, 'PR #41 merged', [41, 'state', 'acme/widgets'], 0]);
f.g('merge', '-q', '--ff-only', `refs/remotes/origin/${branch}`);
const fixed = f.g('rev-parse', 'HEAD');
writeFileSync(process.env.GH_VIEW, JSON.stringify({ state: 'MERGED', mergeCommit: { oid: fixed } }));
t('AC2 pin holds: a commit without the revert stays out', /does not carry it yet/.test(pinBlocks({ dir: f.dir, src: f.src, to: f.r }) ?? ''), true);
t('AC2 pin lifts: once the commit carries the revert', [pinBlocks({ dir: f.dir, src: f.src, to: fixed }), readWatch(f.dir).pinned ?? null], [null, null]);

// The auto-release honours the pin: it records why it installed nothing.
const m = fixture('pin');
const pinState = { pinned: { commit: m.p, tripped: m.r, pr: 78, at: iso(T0) } };
mkdirSync(m.dir, { recursive: true });
writeFileSync(join(m.dir, 'release-watch.json'), JSON.stringify(pinState));
writeFileSync(join(m.home, 'installed.json'), JSON.stringify({ commit: m.p }));
writeFileSync(process.env.GH_VIEW, JSON.stringify({ state: 'OPEN', mergeCommit: null }));
m.g('reset', '-q', '--hard', m.p);
const step = spawnSync(process.execPath, ['--input-type=module', '-e', `const { autoRelease } = await import(${JSON.stringify(join(ROOT, 'desk/bin/maintenance.mjs'))}); console.log(JSON.stringify(await autoRelease({ dir: ${JSON.stringify(m.dir)}, src: ${JSON.stringify(m.src)} })));`],
  { encoding: 'utf8', env: { ...process.env, DESK_HOME: m.home, DESK_RELEASE_CHECK_CMD: 'echo success #', DESK_RELEASE_MACOS_CMD: 'echo success #', HOME: m.base } });
const said = (() => { try { return JSON.parse(step.stdout).lines.join('\n'); } catch { return step.stderr; } })();
t('AC2 auto-release: a pinned desk installs nothing while the revert PR is open', [/not installed: desk is pinned to/.test(said), m.g('rev-parse', 'HEAD') === m.p], [true, true]);
// The view a pass gives maintenance() reaches the pin: the revert PR is not read by gh.
const kept = spawnSync(process.execPath, ['--input-type=module', '-e', `const { maintenance } = await import(${JSON.stringify(join(ROOT, 'desk/bin/maintenance.mjs'))}); const asked = []; const r = await maintenance({ dir: ${JSON.stringify(m.dir)}, view: (n, fields, repo) => { asked.push([n, repo]); return { state: 'OPEN' }; } }); console.log(JSON.stringify({ lines: r.lines, asked }));`],
  { encoding: 'utf8', env: { ...process.env, DESK_HOME: m.home, DESK_SOURCE_CHECKOUT: m.src, DESK_RELEASE_CHECK_CMD: 'echo success #', DESK_RELEASE_MACOS_CMD: 'echo success #', HOME: m.base, XDG_CONFIG_HOME: join(m.base, 'config'), GH_LOG: join(m.base, 'kept.log') } });
const keptSaid = (() => { try { return JSON.parse(kept.stdout); } catch { return kept.stderr; } })();
t('DS-1915 the pass\'s read reaches the pin through maintenance()', [keptSaid.asked, existsSync(join(m.base, 'kept.log')) && /^pr view/m.test(readFileSync(join(m.base, 'kept.log'), 'utf8')), m.g('rev-parse', 'HEAD') === m.p], [[[78, 'o/desk-skills']], false, true]);
// A rollback that opened no revert PR holds every auto-release until the pin is lifted by hand.
writeFileSync(join(m.dir, 'release-watch.json'), JSON.stringify({ pinned: { ...pinState.pinned, pr: null } }));
const noPr = spawnSync(process.execPath, ['--input-type=module', '-e', `const { autoRelease } = await import(${JSON.stringify(join(ROOT, 'desk/bin/maintenance.mjs'))}); console.log(JSON.stringify(await autoRelease({ dir: ${JSON.stringify(m.dir)}, src: ${JSON.stringify(m.src)} })));`],
  { encoding: 'utf8', env: { ...process.env, DESK_HOME: m.home, DESK_RELEASE_CHECK_CMD: 'echo success #', DESK_RELEASE_MACOS_CMD: 'echo success #', HOME: m.base } });
const noPrSaid = (() => { try { return JSON.parse(noPr.stdout).lines.join('\n'); } catch { return noPr.stderr; } })();
t('DS-1471 AC6 auto-release: pinned with no revert PR, it installs nothing until the pin is lifted', [/no revert PR to wait for: run desk-q rollback --unpin/.test(noPrSaid), m.g('rev-parse', 'HEAD') === m.p], [true, true]);
writeFileSync(join(m.dir, 'release-watch.json'), JSON.stringify(pinState));
// An install made by hand while a release is pinned says so in its row.
const d6 = join(S, 'maint6');
mkdirSync(d6, { recursive: true });
writeFileSync(join(d6, 'release-watch.json'), JSON.stringify({ pinned: { commit: P, tripped: R, pr: null, at: iso(T0) } }));
recordRelease(d6, { at: T0 + H, from: P, to: 'c'.repeat(40), merges: 1 }, join(S, 'home6'));
recordRelease(join(S, 'maint6b'), { at: T0 + H, from: P, to: 'c'.repeat(40), merges: 1 }, join(S, 'home6'));
t('DS-1471 AC6: an install made while a release is pinned names the pin in its row; one with none does not',
  [readReleases(d6)[0].pinned, 'pinned' in readReleases(join(S, 'maint6b'))[0]], [P, false]);

// So does the maintenance window's update, which otherwise pulls main: it still runs its reboot check.
const updating = () => writeFileSync(join(m.dir, 'maintenance.json'), JSON.stringify({ week: iso(T0 - 2 * H), phase: 'updating', since: iso(T0 - 2 * H), window: 'Mon 06:30 UTC' }));
const windowPass = () => {
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', `const { maintenance } = await import(${JSON.stringify(join(ROOT, 'desk/bin/maintenance.mjs'))}); console.log(JSON.stringify(await maintenance({ dir: ${JSON.stringify(m.dir)} })));`],
    { encoding: 'utf8', env: { ...process.env, DESK_HOME: m.home, DESK_SOURCE_CHECKOUT: m.src, DESK_RELEASE_CHECK_CMD: 'echo success #', DESK_RELEASE_MACOS_CMD: 'echo success #', HOME: m.base, XDG_CONFIG_HOME: join(m.base, 'config'),
      DESK_REBOOT_CHECK_CMD: 'echo summary: dirty=0 unpushed=0 heavy=0 filevault=off', DESK_RESTART_CMD: 'true' } });
  try { return JSON.parse(p.stdout).lines.join('\n'); } catch { return p.stderr; }
};
const phase = () => JSON.parse(readFileSync(join(m.dir, 'maintenance.json'), 'utf8')).phase;
updating();
mkdirSync(join(m.dir, 'release.lock.d'));
writeFileSync(join(m.dir, 'release.lock.d', 'pid'), String(process.pid));
let winSaid = windowPass();
t('AC2 window: while a rollback holds the release lock, the window waits to update', [/waiting to update desk-skills: a rollback or install holds its lock/.test(winSaid), phase(), m.g('rev-parse', 'HEAD') === m.p], [true, 'updating', true]);
rmSync(join(m.dir, 'release.lock.d'), { recursive: true });
winSaid = windowPass();
t('AC2 window: a pinned desk is not updated by the maintenance window', [/maintenance: desk-skills not updated: desk is pinned to/.test(winSaid), m.g('rev-parse', 'HEAD') === m.p, /reboot check/.test(readFileSync(join(m.dir, 'maintenance.log'), 'utf8'))], [true, true, true]);

// With no pin the window updates, and install.sh's record step records the release once, against what
// was installed, not the checkout: the checkout sits one merge past the installed commit.
writeFileSync(join(m.dir, 'release-watch.json'), '{}');
const installedBefore = m.p;
writeFileSync(join(m.home, 'installed.json'), JSON.stringify({ commit: installedBefore }));
m.g('reset', '-q', '--hard', `${m.r}^`);
writeFileSync(join(m.src, 'install.sh'), `#!/bin/sh\nDESK_MAINT_DIR='${m.dir}' exec '${process.execPath}' '${join(ROOT, 'desk/bin/installed.mjs')}' record "$PWD"\n`);
chmodSync(join(m.src, 'install.sh'), 0o755);
writeFileSync(join(m.src, '.git', 'info', 'exclude'), 'install.sh\n');
const recs = () => { try { return readFileSync(join(m.dir, 'releases.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const recsBefore = recs().length;
updating();
winSaid = windowPass();
const lastRec = recs().at(-1);
t('AC1 window: its install is recorded for the watch, from the installed commit', [/desk-skills updated/.test(winSaid), lastRec?.from, lastRec?.to, lastRec?.merges], [true, installedBefore, m.r, 2]);
t('issue-1455 AC3 window: exactly one row for the move, install.sh\'s', recs().length - recsBefore, 1);

// ---- AC3: desk-q rollback <commit> does the same on demand ------------------------------------------------
const q = fixture('ac3');
process.env.GH_LOG = join(q.base, 'gh.log');
const env = { ...process.env, HOME: q.base, XDG_CONFIG_HOME: join(q.base, 'config'), DESK_HOME: q.home, DESK_SOURCE_CHECKOUT: q.src, DESK_MAINT_DIR: q.dir };
const cli = (...a) => spawnSync(process.execPath, [join(ROOT, 'desk/bin/desk-q.mjs'), 'rollback', ...a], { encoding: 'utf8', cwd: q.base, env });
let r = cli();
t('AC3: with no commit it prints its usage', [r.status, /usage: desk-q rollback <commit>/.test(r.stderr)], [2, true]);
r = cli('1234567');
t('AC3: a commit that is no kept release rolls nothing back', [r.status, /is not a release with one before it/.test(r.stdout)], [1, true]);
r = cli(q.r.slice(0, 1));
t('AC3: a commit shorter than 7 hex digits is refused, never matched', [r.status, /7 to 40 hex digits/.test(r.stderr), existsSync(join(q.dir, 'release-watch.json'))], [2, true, false]);
mkdirSync(join(q.dir, 'release.lock.d'), { recursive: true });
writeFileSync(join(q.dir, 'release.lock.d', 'pid'), String(process.pid));
r = cli(q.r.slice(0, 10));
t('AC3: while the auto-release holds its lock it rolls nothing back', [r.status, /a pass is checking or installing desk-skills/.test(r.stdout), readlinkSync(join(q.home, 'current'))], [1, true, 'releases/r1']);
rmSync(join(q.dir, 'release.lock.d'), { recursive: true });
r = cli(q.r.slice(0, 10));
t('AC3: it exits 0 and says what it did', [r.status, ['pinned the previous release', 'opened revert PR #77', 'raised a needs-you item'].filter((s) => !r.stdout.includes(s))], [0, []]);
t('AC3: the previous release is pinned', [readlinkSync(join(q.home, 'current')), JSON.parse(readFileSync(join(q.home, 'installed.json'), 'utf8')).commit], ['releases/p1', q.p]);
t('AC3: the revert branch reverts both merges', sh('git', ['-C', q.origin, 'log', '--format=%s', `main..revert/desk-release-${q.r.slice(0, 12)}`]).split('\n').length, 2);
const qAsks = readAsks(join(q.base, '.desk-autopilot', 'o__desk-skills'));
t('AC3: one needs-you item in the desk-skills repo, naming the merges and why', [qAsks.length, ['asked by hand', `desk-q rollback ${q.r.slice(0, 10)}`, 'feat: y (#6)', 'Merge pull request #5'].filter((s) => !qAsks[0]?.text.includes(s))], [1, []]);
t('AC3: the release is marked rolled back, so the watch leaves it', readWatch(q.dir).judged?.[q.r]?.verdict, 'rolled back by hand');
r = cli(q.r.slice(0, 10));
t('AC3: rolling the same release back again changes nothing', [r.status, /already rolled back/.test(r.stdout), readWatch(q.dir).pinned?.pr, readAsks(join(q.base, '.desk-autopilot', 'o__desk-skills')).length], [1, true, 77, 1]);
r = cli('--unpin');
t('AC3: --unpin lifts the pin', [r.status, /unpinned/.test(r.stdout), readWatch(q.dir).pinned ?? null], [0, true, null]);
t('AC3: the help names it', /desk-q rollback <commit>/.test(spawnSync(process.execPath, [join(ROOT, 'desk/bin/desk-q.mjs'), '--help'], { encoding: 'utf8', env }).stdout), true);
t('the scratch checkout\'s main was never moved by a revert', existsSync(join(q.src, 'y.txt')), true);

// The needs-you item goes to the desk-skills repo however its origin is spelled (an ssh host alias here).
const aliased = join(S, 'aliased');
sh('git', ['init', '-q', aliased]);
sh('git', ['-C', aliased, 'config', 'remote.origin.url', 'git@github-work:o/desk-skills.git']);
t('fyiState: an ssh host alias still names the desk-skills repo', /o__desk-skills$/.test(fyiState(aliased, null) ?? ''), true);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
