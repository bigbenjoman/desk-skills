// suite: promises: the registry of flows desk promises happen on their own, and the checker that reads their evidence
// layer: L1
// covers: desk/bin/promises.mjs desk/bin/promise-holds.mjs desk/bin/pass/image-sweep.mjs docs/guide/*.md skills/*/SKILL.md skills/*/references/*.md
// The registry's rows are well formed; check() reads each evidence kind from scratch files and a fake
// GitHub reader, and reports ok, late, never, n/a and unread; findingsFor() adds one finding per broken
// flow no open ticket covers, with an id stable across runs. watchTick() (DS-1465) checks them hourly:
// one needs-you item and one serious finding per flow that stopped, cleared and commented once it is back.
import { batchFingerprint } from '../desk/bin/batches.mjs';
import { builtStuck, syncFix } from '../desk/bin/fix-tries.mjs';
import { handCapRefused } from '../desk/bin/hand-cap.mjs';
import {
  decideImageSweep,
  imageEntries,
  imageSweepStep,
} from '../desk/bin/pass/image-sweep.mjs';
import { doneByFields } from '../desk/bin/pass/parks.mjs';
import {
  FLOWS,
  check,
  filedAs,
  findingsFor,
  ghJson,
  lineTime,
  parseSpan,
  readWatch,
  recoveryComment,
  reportLines,
  rowErrors,
  sourceParts,
  spanWords,
  spawnHeld,
  unownedBatches,
  watchAskText,
  watchPlan,
  watchTick,
} from '../desk/bin/promises.mjs';
import { buildCall } from '../desk/bin/undraft.mjs';
import {
  keyOf,
  mapping,
  parseWorkflow,
} from '../desk/bin/workflow-yaml.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// AC1: every row names its promise, its source, its evidence and its window.
t('AC1 the registry lists flows', FLOWS.length >= 15, true);
t('AC1 every row is well formed', FLOWS.flatMap(rowErrors), []);
t('AC1 ids are unique', FLOWS.length, new Set(FLOWS.map((f) => f.id)).size);
t('AC1 every source is a guide page or a skill\'s file, with a quoted phrase and no line number', FLOWS.filter((f) => !/^(docs\/guide\/[\w-]+\.md|skills\/[\w-]+\/(SKILL|references\/[\w-]+)\.md)$/.test(sourceParts(f.source)?.doc ?? '')).map((f) => f.id), []);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The 1-based line of a citation's doc holding its phrase, the doc read with `read(doc)` (null for none);
// null when the citation is malformed, the doc unreadable or no single line holds the phrase.
const sourceLine = (source, read) => {
  const s = sourceParts(source);
  const text = s ? read(s.doc) : null;
  if (text == null) return null;
  const i = String(text).split('\n').findIndex((l) => l.includes(s.phrase));
  return i < 0 ? null : i + 1;
};
const readDoc = (doc) => { try { return readFileSync(join(root, doc), 'utf8'); } catch { return null; } };
t('AC1 every source phrase is found in its doc', FLOWS.filter((f) => sourceLine(f.source, readDoc) == null).map((f) => f.id), []);
t('AC1 a citation names its doc and phrase', sourceParts('docs/guide/autopilot.md "every 3 minutes"'), { doc: 'docs/guide/autopilot.md', phrase: 'every 3 minutes' });
t('AC1 a line-number citation is malformed', [sourceParts('docs/guide/autopilot.md:82'), rowErrors({ id: 'x', what: 'x', source: 'docs/guide/autopilot.md:82', window: '1h', evidence: { kind: 'file', path: 'p' } })],
  [null, ['x: source "docs/guide/autopilot.md:82" is not <doc>.md "<quoted phrase>"']]);
// AC2: the covers line above claims every doc a row may cite, so a PR changing one runs this suite;
// tests/test_scope_sections.mjs checks that against CI's own scope decision for each cited doc.
// AC3: the recurrence check: lines added above a cited phrase leave its citation good.
const doc = 'docs/guide/x.md', cite = `${doc} "runs a pass every 3 minutes"`;
let text = '# X\n\nThe supervisor runs a pass every 3 minutes.\nIt appends each report.\n';
const readX = (d) => (d === doc ? text : null);
t('AC3 a citation resolves to the line holding its phrase', sourceLine(cite, readX), 3);
text = '# X\n\nA new paragraph,\nfour lines long,\n\nadded above.\n' + text.slice(5);
const line = sourceLine(cite, readX);
t('AC3 after lines are added above, the citation still resolves to the phrase\'s line', [line, text.split('\n')[line - 1]], [7, 'The supervisor runs a pass every 3 minutes.']);
t('AC3 the old line number now names other text', text.split('\n')[2].includes('runs a pass every 3 minutes'), false);
text = text.replace('runs a pass every 3 minutes', 'runs a pass now and then');
t('AC3 a phrase edited out of its doc no longer resolves', [sourceLine(cite, readX), sourceLine(cite, () => null), sourceLine('nope', readX)], [null, null, null]);
t('AC1 the registry covers a timer, a pass step, a graduation, an alert, a reclaim and an install',
  ['supervisor-tick', 'supervisor-pass', 'graduation', 'notification', 'vmmem-reclaim', 'auto-release'].filter((id) => !FLOWS.some((f) => f.id === id)), []);
t('a bad row is named', rowErrors({ id: 'X y', window: '3 weeks', evidence: { kind: 'tweet' } }), [
  'id "X y" is not kebab-case', 'X y: no what', 'X y: no source', 'X y: window "3 weeks" is not <n>m|h|d', 'X y: evidence kind "tweet" is not one of file, log, workflow, live']);

t('spans read', [parseSpan('15m'), parseSpan('2h'), parseSpan('1d'), parseSpan('soon')], [900000, 7200000, 86400000, null]);
t('spans print in the largest unit', [spanWords(90_000), spanWords(26 * 3600_000), spanWords(3 * 86400_000)], ['2m', '26h', '3d']);
t('a JSON line gives its at', lineTime('{"at":"2026-12-09T10:00:00.000Z","x":1}'), Date.parse('2026-12-09T10:00:00.000Z'));
t('a text line gives the time it starts with', [lineTime('[2026-12-09T10:00:00Z] tick: 2 batches'), lineTime('== 2026-12-09T10:00:00Z pass: exit 0')], [Date.parse('2026-12-09T10:00:00Z'), Date.parse('2026-12-09T10:00:00Z')]);
t('a time quoted inside a line is not the line\'s', lineTime('health: github answered with a server error since 2026-12-01T00:00:00Z'), null);
t('a line with no time gives null', lineTime('tick done'), null);
t('a bad when last is named', rowErrors({ id: 'x', what: 'x', source: 'docs/guide/x.md "x"', window: '1h', evidence: { kind: 'file', path: 'p' }, when: { last: [['p', 'f']] } }), ['x: when last ["p","f"] is not [path, field, value]']);

// AC2 / AC3: check() over scratch evidence.
const S = scratch('promises-');
const dirs = { state: join(S, 'state'), desk: join(S, 'desk'), autopilot: join(S, 'ap') };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
const now = Date.parse('2026-12-09T12:00:00Z');
const at = (iso) => { const s = Date.parse(iso) / 1000; return [s, s]; };
writeFileSync(join(dirs.state, 'beat.json'), '{}'); utimesSync(join(dirs.state, 'beat.json'), ...at('2026-12-09T11:55:00Z'));
writeFileSync(join(dirs.state, 'old.json'), '{}'); utimesSync(join(dirs.state, 'old.json'), ...at('2026-12-01T00:00:00Z'));
writeFileSync(join(dirs.state, 'a.log'), '{"at":"2026-12-09T11:00:00Z","msg":"reclaim ran"}\n{"at":"2026-12-09T11:50:00Z","msg":"other"}\n');
writeFileSync(join(dirs.state, 'b-1.log'), '2026-12-08T01:00:00Z tick\n');
writeFileSync(join(dirs.state, 'b-2.log'), '2026-12-09T11:58:00Z tick\n');
writeFileSync(join(dirs.state, 'supervisor.log'), '== 2026-12-09T11:30:00Z pass: exit 11 (idle)\nmaintenance: draining since 2026-12-09T09:00:00Z\nhealth: all checks pass\n== 2026-12-09T11:33:00Z idle maintenance:\nrelease: waiting\n');
writeFileSync(join(dirs.state, 'supervisor.json'), '{"idle":null,"driver":{"pid":12}}\n');
writeFileSync(join(dirs.state, 'idle.json'), '{"idle":"fingerprint"}\n');
writeFileSync(join(dirs.state, 'passes.jsonl'), '{"eligible":0}\n{"eligible":3}\n');

const row = (id, evidence, window = '1h', extra = {}) => ({ id, what: id, source: 'docs/guide/autopilot.md "every 3 minutes"', window, evidence, ...extra });
const flows = [
  row('fresh-file', { kind: 'file', path: '<state>/beat.json' }),
  row('stale-file', { kind: 'file', path: '<state>/old.json' }, '1d'),
  row('stale-covered', { kind: 'file', path: '<state>/old.json' }, '1d', { ticket: 'DS-1432' }),
  row('missing-file', { kind: 'file', path: '<state>/nope.json' }),
  row('log-line', { kind: 'log', path: '<state>/a.log', pattern: 'reclaim ran' }),
  row('glob-newest', { kind: 'log', path: '<state>/b-*.log', pattern: 'tick' }, '15m'),
  row('mac-only', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { platform: 'darwin' } }),
  row('wsl-only', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { wsl: true } }),
  row('by-row', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { rows: [['slot-candidates', 'on'], ['batches-run-by', 'supervisor']] } }),
  row('by-not-none', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { rows: [['maintenance-window', '!none']] } }),
  row('by-machine', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { machine: ['release-channel', 'early'] } }),
  row('by-perm', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { perm: 'desk-file-findings' } }),
  row('header-timed', { kind: 'log', path: '<state>/supervisor.log', pattern: '^health: ' }),
  row('not-idle', { kind: 'file', path: '<state>/beat.json' }, '1h', { when: { last: [['<state>/supervisor.json', 'idle', null]] } }),
  row('idle', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { last: [['<state>/idle.json', 'idle', null]] } }),
  row('by-jsonl', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { last: [['<state>/passes.jsonl', 'eligible', '0']] } }),
  row('by-nested', { kind: 'file', path: '<state>/beat.json' }, '1h', { when: { last: [['<state>/supervisor.json', 'driver.pid', '!null']] } }),
  row('no-file', { kind: 'file', path: '<state>/nope.json' }, '1h', { when: { last: [['<state>/gone.json', 'driver.pid', '!null']] } }),
  row('workflow', { kind: 'workflow', workflow: 'nightly-macos.yml', repo: '<home-repo>' }, '1d'),
  row('workflow-passed', { kind: 'workflow', workflow: 'nightly-macos.yml', repo: '<home-repo>', conclusion: 'success' }, '7d'),
  row('gh-down', { kind: 'workflow', workflow: 'gone.yml', repo: 'o/other' }, '1d'),
];
const ghCalls = [];
const gh = (args) => {
  ghCalls.push(args.join(' '));
  if (args.includes('o/other')) return null;
  return [{ createdAt: '2026-12-07T00:00:00Z', conclusion: 'failure' }, { createdAt: '2026-12-03T00:00:00Z', conclusion: 'success' }];
};
const values = { 'batches-run-by': 'session', 'slot-candidates': 'on', 'maintenance-window': 'none' };
const ctx = { dirs, now, platform: 'linux', wsl: false, ghRepo: 'o/r', homeRepo: 'o/home', gh, row: (id) => values[id] ?? null, machine: () => null, perm: () => 'yes' };
const rows = check(flows, ctx);
const by = Object.fromEntries(rows.map((r) => [r.id, r]));
const st = (id) => by[id].state;

t('AC2 a file inside its window is working', [st('fresh-file'), by['fresh-file'].last], ['ok', '2026-12-09T11:55:00.000Z']);
t('AC2 a file older than its window is late', [st('stale-file'), by['stale-file'].why], ['late', 'last 9d ago, window 1d']);
t('AC2 no file at all is never', [st('missing-file'), by['missing-file'].why], ['never', 'no file evidence: <state>/nope.json']);
t('AC2 a log line is timed by its own at, not the file', by['log-line'].last, '2026-12-09T11:00:00.000Z');
t('AC2 a glob takes the newest matching line of any file', [st('glob-newest'), by['glob-newest'].last], ['ok', '2026-12-09T11:58:00.000Z']);
t('a macOS flow is not owed on Linux', [st('mac-only'), by['mac-only'].why], ['n/a', 'only on darwin']);
t('a WSL flow is not owed off WSL', st('wsl-only'), 'n/a');
t('a flow owed only under config values names the one unmet', [st('by-row'), by['by-row'].why], ['n/a', 'only where batches-run-by is supervisor']);
t('a !value is unmet by that value', [st('by-not-none'), by['by-not-none'].why], ['n/a', 'only where maintenance-window is not none']);
t('a machine value unset is unmet', [st('by-machine'), by['by-machine'].why], ['n/a', 'only where the machine\'s release-channel is early']);
t('a flow owed under a granted §3 key is checked', st('by-perm'), 'never');
t('a log line with no time of its own takes its report header\'s, not a time quoted above it', by['header-timed'].last, '2026-12-09T11:30:00.000Z');
t('a flow owed while a field is unset is checked when it is', st('not-idle'), 'ok');
t('a batch recorded idle owes no pass', [st('idle'), by.idle.why], ['n/a', 'only while idle.json\'s idle is unset']);
t('a JSON-lines gate reads the last line', [st('by-jsonl'), by['by-jsonl'].why], ['n/a', 'only while passes.jsonl\'s eligible is 0']);
t('a dotted field reads a nested value', st('by-nested'), 'ok');
t('a gate file that is not there is unmet', st('no-file'), 'n/a');
t('a workflow run past its window is late, read in the home repo', [st('workflow'), by.workflow.last, ghCalls.some((c) => c.startsWith('run list --repo o/home --workflow nightly-macos.yml'))], ['late', '2026-12-07T00:00:00.000Z', true]);
t('a workflow with a conclusion takes the newest run that ended so', [st('workflow-passed'), by['workflow-passed'].last], ['ok', '2026-12-03T00:00:00.000Z']);
t('no home repo known is unread', check([row('w', { kind: 'workflow', workflow: 'x.yml', repo: '<home-repo>' })], { ...ctx, homeRepo: null })[0].state, 'unread');
t('GitHub not answering is unread, not broken', [st('gh-down'), by['gh-down'].why], ['unread', 'GitHub did not answer for gone.yml in o/other']);
t('a malformed row is unread, naming why, not thrown', [check([row('x', { kind: 'log', path: 'p', pattern: '(' })], ctx)[0]].map((r) => [r.state, r.why])[0],
  ['unread', 'malformed row: x: log evidence pattern does not compile']);

// AC3: the report prints each flow, its last evidence and whether it is in its window.
const lines = reportLines(rows);
t('AC3 one line per flow, a header and a count', lines.length, flows.length + 2);
t('AC3 a working flow prints its last evidence', lines.find((l) => l.startsWith('fresh-file')).replace(/\s+/g, ' '), 'fresh-file 2026-12-09 11:55Z (5m ago) 1h working');
t('AC3 a never-seen flow prints never and BROKEN', /never .*BROKEN: no file evidence/.test(lines.find((l) => l.startsWith('missing-file'))), true);
t('AC2 a broken flow with an open ticket names it', /BROKEN \(open: DS-1432\)/.test(lines.find((l) => l.startsWith('stale-covered'))), true);
t('AC3 the count line', lines.at(-1), '7 working, 5 broken (1 with an open ticket), 8 not owed here, 1 unread');

// AC2: a finding for each broken flow no ticket covers, stable across runs.
const found = findingsFor(rows, flows, '2026-12-09T12:00:00Z');
t('AC2 one finding per uncovered broken flow', found.map((f) => f.id), ['promise-stale-file-2026-12-01T000000000Z', 'promise-missing-file-never', 'promise-by-perm-never', 'promise-workflow-2026-12-07T000000000Z']);
t('AC2 the covered flow gets none', found.some((f) => f.id.includes('stale-covered')), false);
t('the finding reads as a serious finding', [Object.keys(found[0]).sort(), found[0].label], [['at', 'evidence', 'fix', 'id', 'label', 'raised_in', 'source', 'ticket', 'what'], 'serious']);
t('the finding names the promise and its window', found[0].what, 'desk promises "stale-file" (docs/guide/autopilot.md \"every 3 minutes\"), but its evidence last appeared 9d ago, outside its 1d window');
t('a second run gives the same ids', findingsFor(check(flows, ctx), flows).map((f) => f.id), found.map((f) => f.id));

// AC1 (fix try 1): every flow the guide and the skill promise has its row, including the ten the review named.
t('AC1 the audit, ledger, archive, code, base sync, requeue, uploads, undraft, merge and handoff flows have rows',
  ['desk-q-audit', 'ledger-compare', 'batch-archive', 'supervisor-code', 'base-sync', 'run-requeue', 'pr-images', 'pr-ready', 'merge-on-green', 'handoff-file'].filter((id) => !FLOWS.some((f) => f.id === id)), []);
t('a bad trigger is named', rowErrors(row('x', { kind: 'file', path: 'p' }, '1h', { trigger: { kind: 'pr', search: 's' } })), ['x: trigger kind "pr" is not one of file, log']);
t('a trigger log with no pattern is named', rowErrors(row('x', { kind: 'file', path: 'p' }, '1h', { trigger: { kind: 'log', path: 'p' } })), ['x: trigger has no pattern']);
t('a list of paths is a path', rowErrors(row('x', { kind: 'log', path: ['a', 'b'], pattern: 'y' })), []);

// Triggers, globbed folders, a captured time and a lever, over scratch evidence.
mkdirSync(join(dirs.state, 'batches', 'EP-1'), { recursive: true });
mkdirSync(join(dirs.state, 'batches', '.done', 'EP-0'), { recursive: true });
writeFileSync(join(dirs.state, 'batches', 'EP-1', 'supervisor.log'), '== 2026-12-09T08:00:00Z archive: batch EP-1 is ready to archive, but its merge driver holds it\n');
writeFileSync(join(dirs.state, 'batches', '.done', 'EP-0', 'supervisor.log'), '== 2026-12-09T11:59:00Z archive: batch EP-0 is ready to archive\n');
writeFileSync(join(dirs.state, 'trig.log'), '== 2026-12-09T11:00:00Z called\n== 2026-12-09T11:30:00Z done\n== 2026-12-09T11:40:00Z called\n');
writeFileSync(join(dirs.state, 'merges.log'), '00:52:48Z #2064 issue-1976 merged at 2026-12-09T10:52:47.000Z;eta\n');
const tflows = [
  row('t-none', { kind: 'log', path: '<state>/trig.log', pattern: 'done' }, '1h', { trigger: { kind: 'log', path: '<state>/trig.log', pattern: 'nobody' } }),
  row('t-pending', { kind: 'log', path: '<state>/trig.log', pattern: 'done' }, '1h', { trigger: { kind: 'log', path: '<state>/trig.log', pattern: 'called' } }),
  row('t-late', { kind: 'log', path: '<state>/trig.log', pattern: 'done' }, '10m', { trigger: { kind: 'log', path: '<state>/trig.log', pattern: 'called' } }),
  row('t-met', { kind: 'log', path: '<state>/trig.log', pattern: 'done' }, '10m', { trigger: { kind: 'log', path: '<state>/trig.log', pattern: '11:00:00Z called' } }),
  row('t-never', { kind: 'file', path: '<state>/nope.json' }, '1h', { trigger: { kind: 'log', path: '<state>/batches/*/supervisor.log', pattern: 'ready to archive' } }),
  row('two-paths', { kind: 'log', path: ['<state>/nope.log', '<state>/batches/*/supervisor.log'], pattern: 'archive' }, '1d'),
  row('captured', { kind: 'log', path: '<state>/merges.log', pattern: '#\\d+ \\S+ merged at (?<at>\\S+Z)' }, '1d'),
  row('by-lever', { kind: 'file', path: '<state>/beat.json' }, '1h', { when: { lever: 'ledger' } }),
  row('no-checkout', { kind: 'file', path: '<checkout>/.handoffs/*.md' }, '1d'),
];
const levers = new Set();
const tctx = { ...ctx, lever: (k) => levers.has(k) };
const tby = Object.fromEntries(check(tflows, tctx).map((r) => [r.id, r]));
t('a flow nothing called for is n/a', [tby['t-none'].state, /^nothing has called for it here/.test(tby['t-none'].why)], ['n/a', true]);
t('a flow called for inside its window is not yet owed', [tby['t-pending'].state, tby['t-pending'].why], ['ok', 'called for 20m ago, due within 1h']);
t('a flow called for past its window with only older evidence is late', [tby['t-late'].state, tby['t-late'].last, /^called for 20m ago/.test(tby['t-late'].why)], ['late', '2026-12-09T11:30:00.000Z', true]);
t('evidence at or after the call is working', [tby['t-met'].state, tby['t-met'].why], ['ok', null]);
t('a call in a globbed folder with no evidence since is never, and an archived folder is not read', [tby['t-never'].state, /4h ago/.test(tby['t-never'].why)], ['never', true]);
t('a list of paths reads each, a folder glob included', tby['two-paths'].last, '2026-12-09T08:00:00.000Z');
t('a line is timed by what its at group captured', tby.captured.last, '2026-12-09T10:52:47.000Z');
t('a flow under a lever that is off is n/a', [tby['by-lever'].state, tby['by-lever'].why], ['n/a', 'only while the ledger lever is on']);
levers.add('ledger');
t('and is checked once it is on', check([tflows[7]], tctx)[0].state, 'ok');
t('no checkout known finds no evidence', tby['no-checkout'].state, 'never');
// The hook writes in the checkout its session runs in, so a handoff in any worktree keeps the promise.
{
  const co = join(S, 'co'), wts = join(S, 'co-worktrees');
  const handoffAt = (dir, iso) => { const f = join(dir, '.handoffs', '2026-12-01.md'); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, '# h\n'); utimesSync(f, ...at(iso)); };
  const handoff = () => { const r = check([FLOWS.find((f) => f.id === 'handoff-file')], { ...ctx, dirs: { ...dirs, checkout: co, worktrees: wts } })[0]; return [r.state, r.last]; };
  handoffAt(co, '2026-11-20T00:00:00Z');
  const HOOK = join(dirs.desk, 'handoff');
  mkdirSync(HOOK, { recursive: true });
  // A session's state as hooks/desk-handoff.py leaves it once it fired, its handoff `name` in checkout `dir`.
  const session = (id, dir, iso, over = {}) => {
    const file = join(dir, '.handoffs', `${id}.md`);
    writeFileSync(join(HOOK, `${id}.json`), JSON.stringify({ root: dir, pid: '41', fired_at: Date.parse(iso) / 1000, handoff: file, ...over }));
    return file;
  };
  const reserve = (file, iso) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, '<!-- desk handoff placeholder: reserved by session x, not written yet -->\n'); utimesSync(file, ...at(iso)); };
  t('DS-1997 AC1 with no session past its threshold since the last handoff, none is owed', handoff()[0], 'n/a');
  session('elsewhere', join(S, 'another-repo'), '2026-11-22T00:00:00Z');
  session('worker', co, '2026-11-22T00:00:00Z', { handoff: undefined, worker_file: '/x/handoffs/DS-1.json' });
  t('DS-1997 AC1 nor is one owed for another repo\'s session or a worker\'s', handoff()[0], 'n/a');
  session('gone', join(wts, 'DS-0'), '2026-11-22T00:00:00Z');
  session('taken', co, '2026-11-22T00:00:00Z', { pid: undefined });
  t('DS-1997 AC1 nor for one whose checkout has gone, or whose handoff a /clear took', handoff()[0], 'n/a');
  reserve(session('unwritten', co, '2026-11-24T00:00:00Z'), '2026-12-08T00:00:00Z');
  t('DS-1997 AC2 a session past its threshold that left only the placeholder is broken', handoff(), ['late', '2026-11-20T00:00:00.000Z']);
  session('later', co, '2026-12-08T00:00:00Z');
  const owed = check([FLOWS.find((f) => f.id === 'handoff-file')], { ...ctx, dirs: { ...dirs, checkout: co, worktrees: wts } })[0];
  t('DS-1997 AC2 a later session past it hides no older one, and the call names the unwritten file', [owed.state, owed.calls],
    ['late', [{ at: '2026-11-24T00:00:00.000Z', why: `${join(co, '.handoffs', 'unwritten.md')} was not written` }]]);
  reserve(session('kept', co, '2026-11-24T00:00:00Z', { handoff: undefined, fired_at: undefined, kept: join(co, '.handoffs', 'kept.md'), kept_at: Date.parse('2026-11-23T00:00:00Z') / 1000 }), '2026-11-23T00:00:00Z');
  t('DS-1997 AC2 one that compacted with its handoff unwritten is owed too',
    check([FLOWS.find((f) => f.id === 'handoff-file')], { ...ctx, dirs: { ...dirs, checkout: co, worktrees: wts } })[0].calls[0].at, '2026-11-23T00:00:00.000Z');
  for (const id of ['unwritten', 'later', 'kept']) rmSync(join(HOOK, `${id}.json`));
  session('recent', co, '2026-12-01T00:00:00Z');
  t('DS-1997 AC2 one inside the window is not owed yet', handoff()[0], 'ok');
  handoffAt(join(wts, 'DS-1'), '2026-12-05T00:00:00Z');
  t('DS-1945 a handoff in a ticket worktree keeps the promise', handoff(), ['ok', '2026-12-05T00:00:00.000Z']);
  handoffAt(join(co, '.claude', 'worktrees', 'a-session'), '2026-12-08T00:00:00Z');
  t('DS-1945 a handoff in a session worktree keeps the promise', handoff(), ['ok', '2026-12-08T00:00:00.000Z']);
  rmSync(HOOK, { recursive: true });
}
t('a triggered flow\'s finding says what called for it', findingsFor([tby['t-late']], tflows, '2026-12-09T12:00:00Z')[0].what,
  'desk promises "t-late" (docs/guide/autopilot.md \"every 3 minutes\"), but it was called for 20m ago (<state>/trig.log /called/), and no <state>/trig.log /done/ since');
t('DS-1785 AC1 a call naming no PR is left unanswered at its time', findingsFor([tby['t-late']], tflows, '2026-12-09T12:00:00Z')[0].evidence.at(-1), 'calls left unanswered: 2026-12-09T11:40:00.000Z');

// AC1 (fix try 2): the eight more flows the review found in the guide and the skill have rows.
t('AC1 the install reload, old-code driver, rerun, epic close-out, handoff spawn, loop re-arm, record job and release trip flows have rows',
  ['install-reload', 'driver-old-code', 'ci-rerun', 'epic-close-out', 'handoff-spawn', 'loop-rearm', 'ci-record', 'release-trip'].filter((id) => !FLOWS.some((f) => f.id === id)), []);
const flow = (id) => FLOWS.find((f) => f.id === id);
// A ready line in a batch's log calls for no archive by itself; the mark batch.mjs leaves does.
const archiveFlow = [{ ...flow('batch-archive'), when: undefined }];
t('a batch logged ready but not marked is not owed an archive', check(archiveFlow, ctx)[0].state, 'n/a');
const READY = join(dirs.state, 'batches', 'EP-1', 'archive-ready.json');
writeFileSync(READY, '{}'); utimesSync(READY, ...at('2026-12-07T10:00:00Z'));
t('a batch marked ready 2 days ago and not archived is broken', check(archiveFlow, ctx)[0].state, 'never');
rmSync(READY);
const matches = (id, line, part = 'evidence') => new RegExp(flow(id)[part].pattern).test(line);
// Each pattern matches the line its code writes (the files named), and not a line that is not it.
t('the old-code restart reads installed.mjs restartDriver\'s line', matches('driver-old-code', 'merge driver for o__r batch EP-1: restarted on the new code (pid 1 -> 2) for DS-1'), true);
t('the rerun reads rerun.sh\'s weighing lines', ['#12 red + completed -> rerun --failed on run 99', '#12 "tests" still red after 2 reruns at abc — not rerunning again', '#12 red, cooling down (4m left)'].map((l) => matches('ci-rerun', `10:00:00Z ${l}`)), [true, true, true]);
t('the rerun is called for by merge-driver.sh\'s red line, not its update line', [matches('ci-rerun', '10:00:00Z #12 red at abc123456: tests failed', 'trigger'), matches('ci-rerun', '10:00:00Z #12 red at abc123456 on tests, red on main too', 'trigger')], [true, false]);
t('the close-out is called for by the last slice\'s gate passing', [matches('epic-close-out', 'BASE GATE: passed on feat/x at abc (slice 2: 3 of 3 children, the last): every acceptance spec', 'trigger'), matches('epic-close-out', 'BASE GATE: passed on feat/x at abc (slice 1: 2 of 3 children): every', 'trigger')], [true, false]);
t('the handoff spawn reads the pass\'s spawned and advanced lines', [matches('handoff-spawn', 'spawned: DS-1 fresh session from Stage 4b (handed off) port=3101'), matches('handoff-spawn', 'spawned: DS-2 port=3100 | DS-1 fresh session from Stage 7 (handed off) port=3101'), matches('handoff-spawn', 'advanced: DS-1 → 7/9 | DS-1 handed off at the end of Stage 6: queued for a fresh session from Stage 7', 'trigger')], [true, true, true]);
t('the release trip reads the watch\'s own lines', [matches('release-trip', 'release watch: desk abc -> def tripped: 10 ticket(s)', 'trigger'), matches('release-trip', 'release watch: desk abc -> def clean: 0 ticket(s)', 'trigger'), matches('release-trip', 'release watch: raised a needs-you item: desk release def rolled back')], [true, false, true]);
// DS-1928: the release watch's check, over the lines maintenance.mjs startReleaseCheck and releaseCheckRun write.
const MAINT = join(dirs.autopilot, 'maintenance'), WATCHED = join(dirs.autopilot, 'o__watch');
for (const d of [MAINT, WATCHED]) mkdirSync(d, { recursive: true });
const watchCheck = () => check([flow('release-watch-check')], ctx)[0];
// A pass's report is headed with the time it ended, later than the check it started.
const startedAt = (...times) => writeFileSync(join(WATCHED, 'supervisor.log'), times.map((x) => `== 2026-12-09T11:59:00Z pass: exit 0\nrelease watch: checking the releases not yet judged in the background (pid 12; /m/release-check.log), started 2026-12-09T${x}:00Z\n`).join(''));
const ranAt = (...times) => writeFileSync(join(MAINT, 'release-check.log'), times.map((x) => `== 2026-12-09T${x}:00Z release check\n`).join(''));
writeFileSync(join(MAINT, 'releases.jsonl'), '{}\n'); utimesSync(join(MAINT, 'releases.jsonl'), ...at('2026-12-09T08:00:00Z'));
t('DS-1928 an install no pass started a check for (a release already judged) owes none', watchCheck().state, 'n/a');
startedAt('08:30');
ranAt('08:30');
t('DS-1928 a check that ran keeps the promise, though the pass that started it ended later', [watchCheck().state, watchCheck().why], ['ok', null]);
startedAt('08:30', '09:40', '10:45', '11:50');
t('DS-1928 checks started each hour since, none of which ran, are broken', watchCheck().state, 'late');
rmSync(join(MAINT, 'release-check.log'));
t('DS-1928 as are ones with no check ever run', watchCheck().state, 'never');
for (const d of [MAINT, WATCHED]) rmSync(d, { recursive: true });
t('the record job is read on main pushes that passed', [flow('ci-record').evidence.branch, flow('ci-record').evidence.event, flow('ci-record').evidence.conclusion], ['main', 'push', 'success']);
check([row('w', { kind: 'workflow', workflow: 'tests.yml', repo: '<home-repo>', branch: 'main', event: 'push' })], ctx);
t('a workflow row with a branch and an event asks gh for only those runs', ghCalls.at(-1).startsWith('run list --repo o/home --workflow tests.yml --branch main --event push'), true);
// The AWS fallback watch runs on a schedule in studia-ops only, so only its runs there keep the promise.
const watchIn = (minutesAgo) => check([flow('aws-fallback-watch')], { ...ctx, gh: (args) => {
  const m = minutesAgo[args[args.indexOf('--repo') + 1]];
  return m == null ? [] : [{ createdAt: new Date(now - m * 60_000).toISOString(), conclusion: 'success' }];
} })[0].state;
t('DS-1918 AC1 the watch running in studia-ops keeps the promise though the home repo\'s runs stopped', watchIn({ 'Sophos-Education/studia-ops': 10, 'o/home': 80 }), 'ok');
t('DS-1918 AC1 the longest gap its schedule leaves, 34 minutes, is inside the window', watchIn({ 'Sophos-Education/studia-ops': 35 }), 'ok');
t('DS-1918 AC1 the watch stopped in studia-ops breaks it though the home repo has a run', watchIn({ 'Sophos-Education/studia-ops': 80, 'o/home': 10 }), 'late');
const cronsOf = (workflow) => (mapping(parseWorkflow(readFileSync(join(root, '.github/workflows', workflow), 'utf8')).on.block).schedule?.block ?? []).filter((l) => keyOf(l)?.key === 'cron');
t('DS-1918 AC1 every scheduled flow read in the home repo has a schedule here',
  FLOWS.map((f) => f.evidence).filter((e) => e.kind === 'workflow' && e.repo === '<home-repo>' && !e.event && !cronsOf(e.workflow).length).map((e) => e.workflow), []);
// A GitHub that filters by --status as gh does, over 40 newer failed or cancelled runs and one older that passed.
const mainRuns = [...Array.from({ length: 40 }, (_, i) => ({ createdAt: new Date(now - (i + 1) * 600_000).toISOString(), conclusion: i % 2 ? 'failure' : 'cancelled' })),
  { createdAt: '2026-12-08T09:00:00Z', conclusion: 'success' }];
const runsGh = (runs) => (args) => {
  ghCalls.push(args.join(' '));
  const want = args[args.indexOf('--status') + 1], limit = Number(args[args.indexOf('--limit') + 1]);
  return runs.filter((r) => !args.includes('--status') || r.conclusion === want).slice(0, limit);
};
const record = check([flow('ci-record')], { ...ctx, gh: runsGh(mainRuns) })[0];
t('DS-1666 AC1 the record check finds a passing main push run behind newer failed and cancelled ones',
  [record.state, record.last, ghCalls.at(-1)], ['ok', '2026-12-08T09:00:00.000Z', 'run list --repo o/home --workflow tests.yml --branch main --event push --status success --limit 1 --json createdAt,conclusion']);
const noRecord = check([flow('ci-record')], { ...ctx, gh: runsGh(mainRuns.slice(0, 40)) })[0];
t('DS-1666 AC1 with no passing main push run, the check is never and names the repo it searched',
  [noRecord.state, noRecord.why], ['never', 'no workflow evidence: a success push run of tests.yml on main in o/home']);
// A GitHub whose --status read answers with `filtered` and whose unfiltered read answers with `recent`.
const twoReads = (filtered, recent) => {
  const asked = [];
  const r = check([flow('ci-record')], { ...ctx, gh: (args) => { asked.push(args); return args.includes('--status') ? filtered : recent; } })[0];
  return { r, asked, finding: findingsFor([r], FLOWS)[0] };
};
const ranOk = (iso) => ({ createdAt: iso, conclusion: 'success' }), ranRed = (iso) => ({ createdAt: iso, conclusion: 'failure' });
const stale = twoReads([ranOk('2026-12-05T17:11:16Z')], [ranRed('2026-12-09T11:00:00Z'), ranOk('2026-12-09T10:37:00Z')]);
t('DS-2125 AC1 AC3 an out-of-date --status read is no stopped flow where the newest runs hold a success',
  [stale.r.state, stale.r.why, stale.r.last, stale.finding], ['ok', null, '2026-12-09T10:37:00.000Z', undefined]);
t('DS-2125 AC1 the second read is of the same runs, without the filter', stale.asked[1].join(' '), 'run list --repo o/home --workflow tests.yml --branch main --event push --limit 100 --json createdAt,conclusion');
t('DS-2125 the report says what each read found', reportLines([stale.r])[1].includes('read: 2026-12-05T17:11:16.000Z; by the read of the newest 100 runs without it: 2026-12-09T10:37:00.000Z'), true);
const stopped = twoReads([ranOk('2026-12-05T17:11:16Z')], [ranRed('2026-12-09T11:00:00Z'), ranOk('2026-12-06T10:00:00Z')]);
t('DS-2125 AC2 with no success inside the window by either read, the flow is late from the newer one and the finding names both',
  [stopped.r.state, stopped.r.last, stopped.finding.evidence.at(-1)],
  ['late', '2026-12-06T10:00:00.000Z', 'newest success run by the --status success read: 2026-12-05T17:11:16.000Z; by the read of the newest 100 runs without it: 2026-12-06T10:00:00.000Z']);
t('DS-2125 AC2 and with none by either, it is never and the finding says so', [twoReads([], []).r.state, twoReads([], []).finding.evidence.at(-1)],
  ['never', 'newest success run by the --status success read: none; by the read of the newest 100 runs without it: none']);
t('DS-2125 a second read GitHub does not answer is unread, not broken', twoReads([], null).r.state, 'unread');
t('DS-2125 a success inside the window is read once', twoReads([ranOk('2026-12-09T10:37:00Z')], null).asked.length, 1);

// The loop re-arm and the install reload over scratch evidence.
const L = join(dirs.state, 'loop-tick.json');
const loopFlow = [{ ...flow('loop-rearm'), when: undefined }];
writeFileSync(L, '{"pass":"2026-12-09T09:00:00.000Z","session":"s","told_at":"2026-12-09T09:10:00.000Z"}');
t('a lost loop told 3h ago and never re-armed is broken', check(loopFlow, ctx)[0].state, 'never');
writeFileSync(L, '{"pass":"2026-12-09T09:00:00.000Z","session":"s","told_at":"2026-12-09T09:10:00.000Z","rearmed_at":"2026-12-09T09:20:00.000Z"}');
t('a re-armed loop is working, timed by its re-arm', [check(loopFlow, ctx)[0].state, check(loopFlow, ctx)[0].last], ['ok', '2026-12-09T09:20:00.000Z']);
writeFileSync(L, '{"pass":"2026-12-09T09:00:00.000Z","session":"s","told_at":"2026-12-09T09:10:00.000Z","why":"no /loop in this session"}');
utimesSync(L, ...at('2026-12-09T09:30:00Z'));
t('a session that recorded why it could not re-arm is working', check(loopFlow, ctx)[0].state, 'ok');
// DS-1710: supervisor-code is timed by the tick's write of supervisor.json, as noteCode lays it out.
const SUP = join(dirs.state, 'supervisor.json'), supWas = readFileSync(SUP, 'utf8');
const codeFlow = [{ ...flow('supervisor-code'), when: undefined }];
const tickWrote = (iso) => {
  writeFileSync(SUP, `${JSON.stringify({ idle: null, code: { installed: 'a', supervisor: { version: 'a', old_code: false }, driver: null, at: iso } }, null, 2)}\n`);
  utimesSync(SUP, ...at(iso));
};
tickWrote('2026-12-09T11:57:00.000Z');
t('DS-1710 AC1 a supervisor.json the last tick rewrote 3 minutes ago keeps the supervisor-code promise', check(codeFlow, ctx)[0].state, 'ok');
tickWrote('2026-12-09T11:40:00.000Z');
t('DS-1710 AC2 one no tick has written for 20 minutes, past its 15-minute window, still reads as stopped', check(codeFlow, ctx)[0].state, 'late');
writeFileSync(SUP, supWas);
const H = join(S, 'home', '.config', 'systemd', 'user');
mkdirSync(H, { recursive: true });
writeFileSync(join(dirs.desk, 'installed.json'), '{}'); utimesSync(join(dirs.desk, 'installed.json'), ...at('2026-12-09T10:00:00Z'));
writeFileSync(join(H, 'com.desk-skills.supervisor.o__r.service'), ''); utimesSync(join(H, 'com.desk-skills.supervisor.o__r.service'), ...at('2026-12-08T10:00:00Z'));
const reloadFlow = [{ ...flow('install-reload'), when: undefined }];
const hctx = { ...ctx, dirs: { ...dirs, home: join(S, 'home') } };
t('an agent unit older than the last install is broken', [check(reloadFlow, hctx)[0].state, /^called for 2h ago/.test(check(reloadFlow, hctx)[0].why)], ['late', true]);
utimesSync(join(H, 'com.desk-skills.supervisor.o__r.service'), ...at('2026-12-09T10:00:05Z'));
t('one rewritten after it is working', check(reloadFlow, hctx)[0].state, 'ok');

// AC1 (fix try 3): the seven more flows the review found have rows, each reading the line its code writes.
t('AC1 the check build, live read, feedback-first, baseline, resume, capture, upload retry and ledger restore flows have rows',
  ['check-build', 'live-read', 'merge-feedback-first', 'baseline-checks', 'worker-resume', 'capture-try', 'upload-retry', 'ledger-restore'].filter((id) => !FLOWS.some((f) => f.id === id)), []);
t('every row is well formed', FLOWS.flatMap(rowErrors), []);
t('the check build is called for by its start and met by the checks\' re-run (pass.mjs startCheckBuild)', [
  matches('check-build', 'undraft: PR #12 (DS-1) stays draft: red only on build (started from the pass\'s clean checkout of origin/main at abc123456, /x, with DESK_CHECK_TREE /y; pid 42)', 'trigger'),
  matches('check-build', 'undraft: PR #12 (DS-1) stays draft: built (run(s) 991, 992)'),
  matches('check-build', 'fix tries: PR #12 (DS-1) is out of draft: its check build `make x` could not start: ENOENT'),
  matches('check-build', 'undraft: PR #12 (DS-1) stays draft: red only on build (started from the pass\'s clean checkout of origin/main at abc, /x, with DESK_CHECK_TREE /y; pid 42)')], [true, true, true, false]);
t('the live read is called for by its start and met by the requeue (pass.mjs live reads)', [
  matches('live-read', '  DS-1: live read gateway-models started from the pass\'s clean checkout of origin/main at abc123456: left parked', 'trigger'),
  matches('live-read', '  DS-1: live read gateway-models ran from the pass\'s clean checkout of origin/main abc123456, and what it printed is in /f.json: requeued'),
  matches('live-read', '  DS-1: live read gateway-models running at origin/main abc123456: left parked')], [true, true, false]);
t('feedback-first is called for by a green PR with changes requested and met by the driver\'s hold or resolve', [
  matches('merge-feedback-first', '  DS-1: CHANGES REQUESTED — PR #12 is out of draft and green, but changes are requested on it', 'trigger'),
  matches('merge-feedback-first', '10:00:00Z #12 has outstanding review feedback (CHANGES_REQUESTED, 1 unresolved) — work it first; not merging'),
  matches('merge-feedback-first', '10:00:00Z #12 resolved desk-review thread P2 x: the clean desk-review verdict at abc settles it')], [true, true, true]);
t('the baseline is called for by a base that moved and met by its record (batch-base.mjs decideBaseline)', [
  matches('baseline-checks', 'base sync: merged 3 commit(s) from main into feat/x', 'trigger'),
  matches('baseline-checks', 'base sync: feat/x already has everything in main', 'trigger'),
  matches('baseline-checks', 'baseline: recorded feat/x at abc123456789: 2 typecheck, 0 lint'),
  // A "not recorded" is a wait (report.mjs), printed indented under "waiting, nothing for you to do:".
  matches('baseline-checks', '  baseline: not recorded for feat/x at abc: dirty — workers run the full Typecheck and Lint')], [true, false, true, true]);
t('DS-2068 the base sync is called for by one due and waiting, not by a ticket\'s drift, a deferral or a conflict (batch-base.mjs decideBaseSync)', [
  matches('base-sync', 'base sync: held until 2026-12-09 12:50 UTC, since merging main into feat/x would restart PR #7\'s checks', 'trigger'),
  matches('base-sync', 'base sync: skipped while the base gate runs in /w; spawning carries on from feat/x as it stands', 'trigger'),
  matches('base-sync', 'base sync: waits for the preview-build slot (x); nothing pushed, and a later pass syncs it', 'trigger'),
  matches('base-sync', 'base drift: DS-1 is 5 behind main', 'trigger'),
  matches('base-sync', 'base sync: deferred, feat/x is 1 commit(s) behind main and was last synced 1h00m ago', 'trigger'),
  matches('base-sync', 'base sync: merging main into feat/x conflicts, nothing pushed', 'trigger'),
  matches('base-sync', 'base sync: merged 3 commit(s) from main into feat/x and pushed', 'trigger')], [true, false, true, false, false, false, false]);
{
  const own = scratch('promises-base-sync-');
  const syncRow = (...passes) => {
    writeFileSync(join(own, 'supervisor.log'), passes.map(([iso, l]) => `== ${iso} pass: exit 0\n${l}\n`).join(''));
    return check([{ ...flow('base-sync'), when: undefined }], { ...ctx, dirs: { ...dirs, state: own } })[0];
  };
  const drift = 'base drift: DS-1 is 5 behind main', waits = 'base sync: waits for the preview-build slot (x); nothing pushed', merged = 'base sync: merged 3 commit(s) from main into feat/x and pushed';
  t('DS-2068 AC1 a ticket\'s worktree behind main, in a batch with no base, owes no base sync', syncRow(['2026-12-07T10:00:00Z', drift]).state, 'n/a');
  t('DS-2068 AC1 a sync that waited and then ran keeps the promise', syncRow(['2026-12-07T10:00:00Z', waits], ['2026-12-07T10:30:00Z', merged], ['2026-12-09T11:00:00Z', drift]).state, 'ok');
  t('DS-2068 AC1 one still waiting past the window, said again by each pass, is broken',
    syncRow(['2026-12-07T09:00:00Z', merged], ['2026-12-07T10:00:00Z', waits], ['2026-12-08T09:00:00Z', waits], ['2026-12-09T08:00:00Z', waits]).state, 'late');
  const waited = [['2026-12-07T09:00:00Z', merged], ['2026-12-07T10:00:00Z', waits], ['2026-12-08T09:00:00Z', waits], ['2026-12-09T08:00:00Z', waits]], again = ['2026-12-09T11:50:00Z', waits];
  t('DS-2068 a wait a later pass hands on or puts off is no longer owed, nor one no pass repeats', [
    '  base sync: merging main into feat/x conflicts, nothing pushed. Conflicting files: a.js: resolve it by hand in /w and push',
    'base sync: conflict fix try 1 of 2 is merging main into feat/x in /w (session s); the base is synced once it pushes',
    'base sync: skipped while the base gate runs in /w; spawning carries on from feat/x as it stands',
    'base sync: deferred, feat/x is 1 commit(s) behind main and was last synced 1h00m ago',
  ].map((l) => syncRow(...waited, ['2026-12-09T11:10:00Z', l]).state).concat(syncRow(...waited.slice(0, 2), ['2026-12-09T11:00:00Z', drift]).state), Array(5).fill('n/a'));
  t('DS-2068 a wait after a silence longer than the window is timed from itself', syncRow(...waited.slice(0, 2), again).state, 'ok');
  t('DS-2068 a wait after a conflict is timed from itself', syncRow(...waited, ['2026-12-09T11:00:00Z', 'base sync: merging main into feat/x conflicts, nothing pushed'], again).state, 'ok');
  t('DS-2068 the lag said beside a wait leaves it owed', [
    'base sync: feat/x is 60 commit(s) behind main, more than the 50 it may lag, and not synced this pass; config §3b "Feature main first" on would start no new ticket until it syncs (shadow, so spawning carries on)',
    '  base sync: feat/x is 60 commit(s) behind main, more than the 50 it may lag, and not synced this pass, so no new ticket spawns until it syncs (config §3b "Feature main first" on)',
  ].map((l) => syncRow(...waited, ['2026-12-09T11:50:00Z', `${waits}\n${l}`]).state), ['late', 'late']);
}
t('the resume is called for by a kill and met by the resumed spawn (advance.mjs, start-local.mjs)', [
  matches('worker-resume', 'advanced: DS-1 killed before it finished (exit 137): queued to resume', 'trigger'),
  matches('worker-resume', 'spawned: DS-2 port=3101 | DS-1 resumed after it was killed (1 of 2) — exit 137; session s port=3102'),
  matches('worker-resume', 'spawned: DS-1 resumed after the usage limit lifted — x; session s')], [true, true, false]);
t('the capture try is met by its spawn', [matches('capture-try', 'spawned: DS-1 port=3101 db=none model=default (capture try on PR #12); ok'),
  matches('capture-try', 'spawned: DS-1: capture try on PR #12 sent to its cloud session https://x'),
  matches('capture-try', 'capture try: DS-1 requeued for PR #12 — 1 screenshot(s) not taken: after.png', 'trigger')], [true, true, true]);
t('an upload crash promising a retry calls for it and is not itself the retry (liveness.mjs)', [
  matches('upload-retry', 'failed: DS-1: image upload to PR #12 crashed (try 1 of 2), and the next pass tries it again; its whole output is saved in /l', 'trigger'),
  matches('upload-retry', 'failed: DS-1: image upload to PR #12 crashed (try 1 of 2), and the next pass tries it again; its whole output is saved in /l'),
  matches('upload-retry', 'failed: DS-1: image upload to PR #12 crashed (try 2 of 2), and its cells go to the undraft step, which asks for them by hand; its whole output is saved in /l'),
  matches('upload-retry', 'advanced: DS-1 images → #12'),
  matches('upload-retry', 'advanced: DS-1 images → #12, 2 cell(s) left for the undraft step (tags saved in /s)'),
  matches('upload-retry', 'advanced: DS-1 images → #12 wait: the shared browser profile is in use, so the next pass tries again without counting a try'),
  matches('upload-retry', 'advanced: DS-1 images → #12 (dry run): would join the machine\'s upload queue'),
  matches('upload-retry', 'advanced: DS-1 images → #12 wait in the machine\'s upload queue: x'),
  matches('upload-retry', 'advanced: DS-1 images → #12 wait: GitHub\'s rate limit throttled the upload, so it is tried again by the next pass without counting a try')],
  [true, false, true, true, true, false, false, false, false]);
t('AC1 the Done move, blocker release and fix try flows have rows',
  ['tracker-done', 'blocker-release', 'fix-try'].filter((id) => !FLOWS.some((f) => f.id === id)), []);
t('the Done move is called for by a merge and met by the driver or the pass, not by a failure (merge-driver.sh close_merged, tracker-done.mjs)', [
  matches('tracker-done', '10:00:00 #12 DS-1 merged at 2026-12-09T10:00:00Z', 'trigger'),
  matches('tracker-done', '10:00:01 #12 DS-1 moved to Done (read back; §3 jira-close-own-merged)'),
  matches('tracker-done', '10:00:01 #12 DS-1 left as it is: #13 still open on the key'),
  matches('tracker-done', '10:00:01 #12 DS-1 not moved to Done: it merged into feat/x, so it is Done once the promotion PR takes it to the default branch'),
  matches('tracker-done', 'advanced: DS-1 PR #12 merged → tracker: moved it from In Review to Done (§3 jira-close-own-merged)'),
  matches('tracker-done', '10:00:01 #12 DS-1 not moved to Done: open PRs could not be listed (x)'),
  matches('tracker-done', '10:00:01 #12 DS-1 transition sent but it reads In Review, not Done — check it by hand'),
  matches('tracker-done', '10:00:01Z #12 DS-1 already Done'),
  // hold_done's failure: its parenthesised why holds ", so it is Done once".
  matches('tracker-done', '10:00:01Z #12 DS-1 not moved to Done (it merged into feat/x, so it is Done once the promotion PR takes it to the default branch), and the hold could not be recorded on the queue — move it by hand once it ships'),
  // The refused claim: the driver did not merge.
  matches('tracker-done', '10:00:01Z #12 NOT merged: o/r#12 is already claimed by someone (2026-12-09T10:00:00Z, at abc123456789): not merging — backing off 10m')],
  [true, true, true, true, true, false, false, true, false, false]);
t('the blocker release is called for by a due release and met by the driver or the pass (merge-driver.sh release_chain, pass.mjs)', [
  matches('blocker-release', 'release due: DS-2 (every blocker merged; the merge driver releases it on its next loop)', 'trigger'),
  matches('blocker-release', '10:00:00 merged: DS-1#12 -> RELEASED DS-2 moved to the front'),
  matches('blocker-release', 'released: DS-2, every blocker merged (DS-1) and no merge driver is running; DS-2 moved to the front'),
  matches('blocker-release', 'release due (dry run): DS-2 would be released, every blocker merged (DS-1)')], [true, true, true, false]);
t('the fix try is called for by the pass sending it and met by its spawn, local or cloud (pass.mjs, start-cloud.mjs)', [
  matches('fix-try', 'advanced: fix try 2 of 6: DS-1 sent for PR #12 — the red check "tests"', 'trigger'),
  matches('fix-try', 'spawned: DS-1 port=3101 db=none model=default (fix try 2 of 6 on PR #12); ok'),
  matches('fix-try', 'spawned: DS-1 port=3101 db=none model=default (fix try 3 of 6 (escalated: clean rebuild from the ticket) on PR #12); ok'),
  matches('fix-try', 'spawned: DS-1 in a cloud session on x (fix try 2 of 6 on PR #12, from its pushed branch)'),
  matches('fix-try', 'spawned: DS-1 port=3101 db=none model=default (capture try on PR #12); ok'),
  matches('fix-try', 'spawned: DS-1 port=3101 db=none model=default (review try 1 of 2 on PR #12); ok'),
  // An escalated try (fix-tries.mjs ESCALATIONS), on both sides.
  matches('fix-try', 'advanced: fix try 2 of 3 (escalated: rebuild on the base): DS-1 requeued for PR #12 — the red check "tests"', 'trigger'),
  matches('fix-try', 'spawned: DS-1 port=3101 db=none model=default (fix try 2 of 3 (escalated: rebuild on the base) on PR #12); ok'),
  // Sent to the ticket's live cloud session (start-cloud.mjs sendCloudFix), alone or joined; not its dry run.
  matches('fix-try', 'spawned: DS-1: fix try 2 of 6 on PR #12 sent to its cloud session https://x'),
  matches('fix-try', 'spawned: DS-2 port=3101 | DS-1: fix try 2 of 3 (escalated: rebuild on the base) on PR #12 sent to its cloud session s'),
  matches('fix-try', 'spawned: DS-1 (dry run: its fix try 2 of 6 on PR #12 not sent to cloud session s)')],
  [true, true, true, true, false, false, true, true, true, true, false]);
// The ledger restore over scratch files: a log newer than every queue is one no pass rebuilt from.
const Q = join(S, 'queue');
mkdirSync(join(Q, 'ledger'), { recursive: true });
writeFileSync(join(Q, 'ledger', 'events.jsonl'), '{}\n'); utimesSync(join(Q, 'ledger', 'events.jsonl'), ...at('2026-12-09T10:00:00Z'));
writeFileSync(join(Q, 'queue.json'), '{}'); utimesSync(join(Q, 'queue.json'), ...at('2026-12-09T09:00:00Z'));
const ledgerFlow = [{ ...flow('ledger-restore'), when: undefined }];
const qctx = { ...ctx, dirs: { ...dirs, queue: Q } };
t('a ledger left ahead of queue.json past the window is broken', check(ledgerFlow, qctx)[0].state, 'late');
utimesSync(join(Q, 'queue.json'), ...at('2026-12-09T10:00:01Z'));
t('a queue.json written after the log is working', check(ledgerFlow, qctx)[0].state, 'ok');

// A try requeued for a PR that merged or closed before it spawned is settled, not a flow that stopped.
for (const [id, label] of [['fix-try', 'fix try 1 of 2'], ['capture-try', 'capture try']]) {
  const O = join(S, `overtaken-${id}`);
  mkdirSync(O, { recursive: true });
  const oflows = [{ ...flow(id), when: undefined }];
  const header = (time) => `== 2026-12-09T${time}Z pass: exit 0\n`;
  const call = (pr, key = 'DS-1') => `${label}: ${key} requeued for PR #${pr} — conflicts with main\n`;
  const spawn = (pr) => `spawned: DS-1 port=3101 db=none model=default (${label} on PR #${pr}); ok\n`;
  const log = (s) => writeFileSync(join(O, 'supervisor.log'), s);
  const asked = [];
  const on = (states) => check(oflows, { ...ctx, dirs: { ...dirs, state: O }, gh: (args) => { asked.push(args.join(' ')); const s = states[args[2]]; return s ? { state: s } : null; } })[0];
  const settled = 'the PR of each try it was called for merged or closed before the try started';

  log(`${header('07:00:00')}${call(4367)}${header('09:00:00')}${call(4418)}`);
  t(`AC1 ${id}: calls whose PRs merged or closed are settled`, [on({ 4367: 'CLOSED', 4418: 'MERGED' })].map((r) => [r.state, r.why])[0], ['n/a', settled]);
  t(`AC1 ${id}: the PRs are read in this repo`, asked, ['pr view 4418 --repo o/r --json state', 'pr view 4367 --repo o/r --json state']);
  t(`AC2 ${id}: a call whose PR is still open is owed, timed by that call and not the settled one after it`, [on({ 4367: 'OPEN', 4418: 'MERGED' })].map((r) => [r.state, /^called for 5h ago/.test(r.why)])[0], ['never', true]);
  t(`AC2 ${id}: GitHub not answering is unread, not settled or stopped`, [on({})].map((r) => [r.state, r.why])[0], ['unread', 'GitHub did not answer for PR #4418 in o/r']);

  // The last try spawned; a call for another PR since was overtaken. Two calls on one line are both read.
  log(`${header('07:00:00')}${call(12)}${spawn(12)}${header('09:00:00')}${call(4367).trimEnd()} | ${call(4418, 'DS-2')}`);
  t(`AC1 ${id}: a settled call after a spawned try is not owed, the spawned one's PR not asked about`, on({ 4367: 'MERGED', 4418: 'MERGED' }).state, 'n/a');
  t(`AC2 ${id}: either call on a joined line is owed while its PR is open`, [on({ 4367: 'OPEN', 4418: 'MERGED' }).state, on({ 4367: 'MERGED', 4418: 'OPEN' }).state], ['late', 'late']);

  // A call above a log's first timed line is dated by the log's mtime, and its PR is still asked about.
  log(call(4367));
  utimesSync(join(O, 'supervisor.log'), ...at('2026-12-09T07:00:00Z'));
  t(`AC1 ${id}: a call no line dates is settled only by its PR`, [on({ 4367: 'OPEN' }).state, on({ 4367: 'MERGED' }).state], ['never', 'n/a']);

  log(`${header('07:00:00')}${call(12)}${spawn(12)}${header('09:00:00')}${call(4367).trimEnd()} | ${call(4418, 'DS-2')}`);
  // AC3: the hourly watch raises the open call, and nothing once its PR merges.
  const W = join(O, 'watch'), raised = [], cleared = [], found = [];
  mkdirSync(W);
  let states = { 4367: 'MERGED', 4418: 'MERGED' };
  const deps = { flows: oflows, rows: () => [on(states)], addFindings: (es) => found.push(...es), ask: (x) => raised.push(x), unask: (x) => cleared.push(x), filedAs: () => null, comment: async () => ({ ok: true }) };
  const T = Date.parse('2026-12-09T12:00:00Z');
  await watchTick(W, deps, { now: T });
  t(`AC3 ${id}: a requeued try whose PR merges raises no stopped ask or finding`, [raised.length, found.length], [0, 0]);
  states = { 4367: 'MERGED', 4418: 'OPEN' };
  await watchTick(W, deps, { now: T + 3600_000 });
  states = { 4367: 'MERGED', 4418: 'MERGED' };
  await watchTick(W, deps, { now: T + 2 * 3600_000 });
  t(`AC3 ${id}: an ask raised while its PR was open clears once it merges`, [raised.length, cleared, Object.keys(readWatch(W).open)], [1, [1], []]);
}

// A check build is owed only while its PR is open at the head it was started at.
{
  const O = join(S, 'check-build');
  mkdirSync(O, { recursive: true });
  const bflows = [{ ...flow('check-build'), when: undefined }];
  const OLD = `abc123456${'0'.repeat(31)}`, NEW = `def654321${'0'.repeat(31)}`;
  const header = (iso) => `== ${iso} pass: exit 0\n`;
  // As startCheckBuild (pass/undraft-run.mjs) writes it, `why` as buildCall (undraft.mjs) words it.
  const start = (pr, head, says = `undraft: PR #${pr} (DS-1) stays draft`) => `${says}: "build" red at ${head.slice(0, 9)}, which §4 Check builds clears: \`make x\` runs at the head, then the check is re-run (started from the pass's clean checkout of origin/main at 999999999, /x, with DESK_CHECK_TREE /y; pid 42)\n`;
  const log = (s) => writeFileSync(join(O, 'supervisor.log'), s);
  const asked = [];
  const on = (prs) => check(bflows, { ...ctx, dirs: { ...dirs, state: O }, gh: (args) => { asked.push(args.join(' ')); return prs[args[2]] ?? null; } })[0];
  const open = (headRefOid) => ({ state: 'OPEN', headRefOid });
  const settled = ['n/a', 'each PR it was called for merged, closed or moved to another head since'];

  log(`${header('2026-12-07T07:00:00Z')}${start(12, OLD)}`);
  t('DS-2100 AC1 a check build whose PR merged or closed is not reported', [{ state: 'MERGED', headRefOid: OLD }, { state: 'CLOSED', headRefOid: OLD }].map((p) => on({ 12: p })).map((r) => [r.state, r.why]), [settled, settled]);
  t('DS-2100 AC2 nor is one whose PR moved to another head', [on({ 12: open(NEW) })].map((r) => [r.state, r.why])[0], settled);
  t('DS-2100 the PR is read with its head', asked[0], 'pr view 12 --repo o/r --json state,headRefOid');
  const stopped = on({ 12: open(OLD) });
  t('DS-2100 AC3 one whose PR is open at the same head past the window is reported, naming the PR', [stopped.state, stopped.why.startsWith('called for 2d ago for PR #12 ('), stopped.calls], ['never', true, [{ pr: 12, at: '2026-12-07T07:00:00.000Z' }]]);
  t('DS-2100 AC3 its needs-you item names the PR', watchPlan([stopped], bflows, { open: {} }, '2026-12-09T12:00:00Z').raise[0].text.includes('called for 2d ago for PR #12 ('), true);
  t('DS-2100 GitHub not answering is unread', on({}).state, 'unread');

  log(`${header('2026-12-07T07:00:00Z')}${start(12, OLD)}${header('2026-12-07T09:00:00Z')}${start(12, NEW)}`);
  t('DS-2100 AC2 the build at the new head is the one owed, timed by its own start', on({ 12: open(NEW) }).calls, [{ pr: 12, at: '2026-12-07T09:00:00.000Z' }]);

  log(`${header('2026-12-07T07:00:00Z')}${start(13, OLD, 'fix tries: PR #13 (DS-2) is out of draft')}`);
  t('DS-2100 a ready PR\'s build is read the same way', [open(OLD), open(NEW)].map((p) => on({ 13: p }).state), ['never', 'n/a']);
}

// A check build the pass logged as failed, or as built with its re-run refused, is not owed. Its
// lines are worded by buildCall (undraft.mjs), and a ready PR's by builtStuck and syncFix (fix-tries.mjs).
{
  const O = join(S, 'check-build-failed');
  mkdirSync(O, { recursive: true });
  const bflows = [{ ...flow('check-build'), when: undefined }];
  const HEAD = `abc123456${'0'.repeat(31)}`;
  const gate = { pending: [], failing: [{ name: 'build', runId: '991' }] };
  const call = (n, rec, behind = null) => buildCall(gate, { rerun: 'yes', builds: [{ name: 'build', command: 'make x' }], built: () => rec, behind: () => behind }, n, HEAD, {});
  const done = (over) => ({ state: 'done', command: 'make x', checks: ['build'], code: 0, tail: '', reran: null, ...over });
  const FAILED = done({ code: 1, tail: 'compiling / error: no such file' }), STOPPED = done({ code: null });
  const REFUSED = done({ reran: { ok: false, out: 'run 991: HTTP 403' } });
  // As startCheckBuild (pass/undraft-run.mjs), pass/undraft.mjs and pass/fix-tries-run.mjs write them.
  const start = (n) => `undraft: PR #${n} (DS-${n}) stays draft: ${call(n, null).why} (started from the pass's clean checkout of origin/main at 999999999, /x, with DESK_CHECK_TREE /y; pid 42)\n`;
  const draft = (n, c) => `  DS-${n}: DRAFT — PR #${n} stays draft: ${c.why}. ${c.action}\n`;
  const stuck = (n, c) => `  DS-${n}: STUCK — PR #${n}: ${builtStuck(c.lead, ['build'], c.each).why}\n`;
  const sync = (n, c) => { const f = syncFix({}, { pr: n, head: HEAD, base: c.base, why: c.why }).fix; return `advanced: fix try ${f.try} of ${f.of}: DS-${n} requeued for PR #${n} — ${f.what}\n`; };
  // The same try refused its requeue, and a build that failed beside another stuck check (pass/fix-tries.mjs).
  const unsent = (n, c) => `  DS-${n}: STUCK — PR #${n} ${syncFix({}, { pr: n, head: HEAD, base: c.base, why: c.why, draft: false }).fix.what}, and its fix try could not be requeued (no slot)\n`;
  const beside = (n, c) => `fix tries: PR #${n} (DS-${n}) is out of draft: ${c.lead}\n`;
  const began = '== 2026-12-07T07:00:00Z pass: exit 0\n', later = '== 2026-12-07T09:00:00Z pass: exit 0\n';
  const on = (text, now = ctx.now, gh = () => ({ state: 'OPEN', headRefOid: HEAD })) => {
    writeFileSync(join(O, 'supervisor.log'), text);
    return check(bflows, { ...ctx, now, dirs: { ...dirs, state: O }, gh })[0];
  };
  const settledBy = (line) => { const r = on(`${began}${start(12)}${later}${line}`); return [r.state, r.why]; };
  const settled = ['n/a', 'each build it was called for failed, stopped or had its checks\' re-run refused, or its PR merged, closed or moved to another head'];

  t('DS-2106 a build with no later line is owed', on(`${began}${start(12)}`).state, 'never');
  t('DS-2106 AC1 a build logged as failed or stopped is not owed: a draft\'s, one behind its base, one sent to a sync try, one whose sync try was not requeued, a ready PR\'s, one beside another stuck check',
    [draft(12, call(12, FAILED)), draft(12, call(12, STOPPED)), draft(12, call(12, FAILED, 'main')), sync(12, call(12, FAILED, 'main')), unsent(12, call(12, FAILED, 'main')), stuck(12, call(12, FAILED)), stuck(12, call(12, STOPPED)), beside(12, call(12, FAILED)), beside(12, call(12, STOPPED))].map(settledBy), Array(9).fill(settled));
  const piped = builtStuck('still red after 2 fix tries', ['build'], call(12, REFUSED).each, [{ name: 'Typecheck', error: 'string | undefined is not a string' }]);
  t('DS-2106 AC2 nor is one refused beside another stuck check whose quoted error holds a pipe', settledBy(`  DS-12: STUCK — PR #12: ${piped.why}\n`), settled);
  t('DS-2106 AC2 nor is one whose re-run was refused: as buildCall and rerunBuilt word it, and a ready PR\'s',
    [draft(12, call(12, REFUSED)), `  DS-12: DRAFT — PR #12 stays draft: its check build ran at abc123456, but the re-run of "build" was refused: run 991: HTTP 403. Re-run "build" on #12\n`, stuck(12, call(12, REFUSED))].map(settledBy), Array(3).fill(settled));
  t('DS-2106 a build still running, or waiting to re-run its checks, is still owed',
    [call(12, { state: 'running', command: 'make x' }), buildCall({ ...gate, running: [{ name: 'lint', runId: '991' }] }, { rerun: 'yes', builds: [{ name: 'build', command: 'make x' }], built: () => done({}) }, 12, HEAD, {})]
      .map((c) => settledBy(`undraft: PR #12 (DS-12) stays draft for now: ${c.why}\n`)[0]), ['never', 'never']);
  for (const [as, line] of [['a draft\'s step', draft(12, call(12, FAILED))], ['a sync try', sync(12, call(12, FAILED, 'main'))], ['a ready PR\'s stuck line', stuck(12, call(12, FAILED))]]) {
    const two = on(`${began}${start(12)}${start(13)}${later}${line}`);
    t(`DS-2106 AC3 one build failed, logged as ${as}: another open PR's with no later line is reported, naming only that PR`,
      [two.state, !!two.why?.startsWith('called for 2d ago for PR #13 ('), !!two.why?.includes('#12'), two.calls], ['never', true, false, [{ pr: 13, at: '2026-12-07T07:00:00.000Z' }]]);
  }
  const soon = Date.parse('2026-12-08T10:00:00Z');
  const recent = on(`${began}${start(13)}== 2026-12-08T08:00:00Z pass: exit 0\n${start(12)}${draft(12, call(12, FAILED))}`, soon);
  t('DS-2106 AC3 a failed build started inside the window hides no other PR\'s past it',
    [recent.state, !!recent.why?.startsWith('called for 27h ago for PR #13 ('), recent.calls], ['never', true, [{ pr: 13, at: '2026-12-07T07:00:00.000Z' }]]);
  const young = on(`${began}${start(13)}== 2026-12-08T08:00:00Z pass: exit 0\n${start(12)}`, soon);
  t('DS-2106 nor is a build still inside its window named beside one past it', young.calls, [{ pr: 13, at: '2026-12-07T07:00:00.000Z' }]);
  const silent = on(`${began}${start(13)}== 2026-12-08T08:00:00Z pass: exit 0\n${start(12)}`, soon, (args) => (args[2] === '13' ? null : { state: 'OPEN', headRefOid: HEAD }));
  t('DS-2106 nor is the flow reported stopped on a PR GitHub did not answer for alone', [silent.state, silent.why], ['unread', `GitHub did not answer for PR #13 in ${ctx.ghRepo}`]);
  t('DS-2106 a build started again after the failure is owed, timed by its own start',
    on(`${began}${start(12)}${draft(12, call(12, FAILED))}${later}${start(12)}`).calls, [{ pr: 12, at: '2026-12-07T09:00:00.000Z' }]);
  const moved = on(`${began}${start(12)}${start(13)}${later}${draft(12, call(12, FAILED))}`, ctx.now, () => ({ state: 'OPEN', headRefOid: `def654321${'0'.repeat(31)}` }));
  t('DS-2100 AC2 one build failed and another PR moved to a new head: neither is owed', [moved.state, moved.why], settled);
}

// DS-1753: merge-on-green is owed only for an undrafted PR that is still open and green. One merged or
// closed since is settled, and one GitHub reads blocked (a review gate waiting on its approval), in
// conflict or a draft again waits on that, not on the driver.
{
  const O = join(S, 'merge-on-green');
  mkdirSync(O, { recursive: true });
  const mflows = [{ ...flow('merge-on-green'), when: undefined }];
  const header = (time) => `== 2026-12-0${time}Z pass: exit 0\n`;
  const call = (pr) => `undrafted: PR #${pr} (DS-1) at abcdef123456; the merge driver merges it once it is green\n`;
  writeFileSync(join(O, 'supervisor.log'), `${header('6T07:00:00')}${call(4490)}${header('6T09:00:00')}${call(4492)}`);
  writeFileSync(join(O, 'merge-driver.log'), `#4400 DS-9 merged at 2026-12-05T10:00:00Z\n`);
  const asked = [];
  const on = (prs) => check(mflows, { ...ctx, dirs: { ...dirs, state: O }, gh: (args) => { asked.push(args.join(' ')); return prs[args[2]] ?? null; } })[0];
  const open = (mergeStateStatus, isDraft = false) => ({ state: 'OPEN', isDraft, mergeStateStatus });
  const blocked = 'PR #4492 is not green: GitHub reads it blocked: a required check or review has not passed, such as a review gate waiting on its approval, so no merge is owed yet: ';

  t('DS-1753 merge-on-green: the trigger names its PR and waits for it to be green', [flow('merge-on-green').trigger.green, rowErrors(flow('merge-on-green'))], [true, []]);
  t('DS-1753 merge-on-green: a green open PR left unmerged past the window is broken', on({ 4490: open('CLEAN'), 4492: open('CLEAN') }).state, 'late');
  t('DS-1753 merge-on-green: the PRs are read with their merge state', asked.slice(0, 1), ['pr view 4492 --repo o/r --json state,isDraft,mergeStateStatus,headRefOid,statusCheckRollup']);
  t('DS-1753 merge-on-green: calls whose PRs merged or closed are settled', [on({ 4490: { state: 'MERGED' }, 4492: { state: 'CLOSED' } })].map((r) => [r.state, r.why])[0], ['n/a', 'each PR it was called for merged or closed since']);
  const held = on({ 4490: open('DIRTY'), 4492: open('BLOCKED') });
  t('DS-1753 merge-on-green: open PRs a review gate or a conflict blocks are n/a naming the newest', [held.state, held.why.startsWith(blocked), held.due], ['n/a', true, undefined]);
  t('DS-1753 merge-on-green: a draft again waits too', on({ 4490: { state: 'MERGED' }, 4492: open('CLEAN', true) }).why.startsWith('PR #4492 is a draft again, so no merge is owed yet: '), true);
  t('DS-1753 merge-on-green: one green PR among blocked ones is still owed, timed by its call', [on({ 4490: open('CLEAN'), 4492: open('BLOCKED') })].map((r) => [r.state, r.due])[0], ['late', '<state>/supervisor.log or <state>/batches/*/supervisor.log /^undrafted: PR #(?<pr>\\d+)/ called for it at 2026-12-06T07:00:00.000Z']);
  t('DS-1753 merge-on-green: a PR behind its base is still the driver\'s to move under pr-update-branch yes', on({ 4490: { state: 'MERGED' }, 4492: open('BEHIND') }).state, 'late');
  const parked = check(mflows, { ...ctx, perm: (k) => (k === 'pr-update-branch' ? 'no' : 'yes'), dirs: { ...dirs, state: O }, gh: (args) => ({ 4490: { state: 'MERGED' }, 4492: open('BEHIND') })[args[2]] ?? null })[0];
  t('DS-1753 merge-on-green: a PR behind its base waits for a person without pr-update-branch', [parked.state, parked.why.startsWith('PR #4492 is not green: it is behind its base and §3 pr-update-branch is not yes')], ['n/a', true]);
  // DS-1785: the finding says which repo raised it and each call it left unanswered, by PR and time.
  const two = on({ 4490: open('CLEAN'), 4492: open('CLEAN') });
  const ev = (r) => findingsFor([r], mflows, '2026-12-09T12:00:00Z')[0].evidence.slice(3);
  t('DS-1785 AC1 a finding raised in another repo names it, its state folder and each unanswered call', ev(two),
    [`raised in another repo than desk's home repo, o/r, whose <state> is ${O}`, 'calls left unanswered: PR #4492 at 2026-12-06T09:00:00.000Z, PR #4490 at 2026-12-06T07:00:00.000Z']);
  const home = check(mflows, { ...ctx, homeRepo: 'o/r', dirs: { ...dirs, state: O }, gh: (args) => ({ 4490: open('CLEAN'), 4492: open('BLOCKED') })[args[2]] ?? null })[0];
  t('DS-1785 AC1 one raised in desk\'s home repo says so, and leaves out a call a hold excuses', ev(home),
    [`raised in desk's home repo, o/r, whose <state> is ${O}`, 'calls left unanswered: PR #4490 at 2026-12-06T07:00:00.000Z']);
  const unread = on({ 4492: open('CLEAN') });
  t('DS-1785 AC1 an older PR GitHub did not answer for leaves the flow late, and is named as unread', [unread.state, ev(unread)[1]],
    ['late', 'calls left unanswered: PR #4492 at 2026-12-06T09:00:00.000Z, PR #4490 at 2026-12-06T07:00:00.000Z (GitHub did not answer for it)']);
  const unknown = check(mflows, { ...ctx, homeRepo: null, dirs: { ...dirs, state: O }, gh: (args) => ({ 4490: open('CLEAN'), 4492: open('CLEAN') })[args[2]] ?? null })[0];
  t('DS-1785 AC1 with desk\'s home repo unknown the finding does not guess', ev(unknown)[0], `raised in a repo not known to be desk's home repo or another, o/r, whose <state> is ${O}`);
  t('DS-1922 AC1 the finding carries the raising repo\'s slug', findingsFor([two], mflows)[0].raised_in, 'o__r');
  t('DS-1922 AC1 and none where that repo is unknown', 'raised_in' in findingsFor([{ ...two, raised_in: { ...two.raised_in, repo: null } }], mflows)[0], false);
  t('DS-1753 a green trigger must name its PR', rowErrors({ ...flow('merge-on-green'), trigger: { kind: 'log', path: '<state>/x.log', pattern: '^undrafted: ', green: true } }), ['merge-on-green: only a log trigger naming its PR waits for it to be green']);
}

// DS-1997: a flow whose call waits on something else is not owed, and an item raised for it before is taken
// off the list by the next check.
{
  const O = join(S, 'not-owed'), Q = join(O, 'queue');
  mkdirSync(Q, { recursive: true });
  const H = 3600_000, T = Date.parse('2026-12-09T12:00:00Z'), HEAD = 'a'.repeat(40);
  const header = (time) => `== 2026-12-0${time}Z pass: exit 0\n`;
  const log = (s, name = 'supervisor.log') => writeFileSync(join(O, name), s);
  const lists = { 'state-checks': ['review gate: approval'], 'advisory-checks': ['lighthouse'] };
  const on = (id, prs = {}) => check([{ ...flow(id), when: undefined }], { ...ctx, list: (k) => lists[k] ?? null, dirs: { ...dirs, state: O, queue: Q }, gh: (args) => prs[args[2]] ?? null })[0];
  const run = (name, conclusion) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });
  const pr = (over = {}, ...checks) => ({ state: 'OPEN', isDraft: false, mergeStateStatus: 'CLEAN', headRefOid: HEAD, statusCheckRollup: [run('tests', 'SUCCESS'), ...checks], ...over });
  // The item raised while the flow read `broken`, and what is left of it once it reads `now`.
  const clearsOn = async (id, was, now) => {
    const W = join(O, `watch-${id}`), asks = new Map();
    mkdirSync(W, { recursive: true });
    let r = was;
    const deps = { flows: [flow(id)], rows: () => [r], addFindings: () => {}, ask: (x) => { asks.set(asks.size + 1, x); return asks.size; }, unask: (x) => asks.delete(x), filedAs: () => null, comment: async () => ({ ok: true }) };
    await watchTick(W, deps, { now: T });
    const raised = asks.size;
    r = now;
    await watchTick(W, deps, { now: T + H });
    return [raised, asks.size, Object.keys(readWatch(W).open)];
  };

  const done = 'SV-1: "Actions run 77 completed, concluded success" holds';
  log(`${header('9T07:00:00')}cleared: ${done}, but it is lane A: left parked for a person, never requeued for a headless worker\n`);
  const left = on('run-requeue');
  t('DS-1997 AC3 a finished run whose park is left for a person calls for no requeue', left.state, 'n/a');
  log(`${header('9T07:00:00')}cleared: ${done}, but whether its own PR merged could not be read (x): left parked | ${done.replace('SV-1', 'SV-2')}, but it is lane C: left parked for a person, never requeued for a headless worker\n`);
  const requeue = on('run-requeue');
  t('DS-1997 AC3 one not requeued beside it on the line is still owed', requeue.state, 'never');
  t('DS-1997 AC8 the run-requeue item goes', await clearsOn('run-requeue', requeue, left), [1, 0, []]);

  log(`${header('6T07:00:00')}undrafted: PR #50 (DS-1) at abcdef123456; the merge driver merges it once it is green\n`);
  const green = on('merge-on-green', { 50: pr() });
  t('DS-1997 AC7 a green PR nothing holds, unmerged past the window, is raised', green.state, 'never');
  const gated = on('merge-on-green', { 50: pr({ mergeStateStatus: 'UNSTABLE' }, run('review gate', 'FAILURE')) });
  t('DS-1997 AC4 a failed approval gate reads not owed, naming the approval', [gated.state, gated.why.startsWith('PR #50 is not green: "review gate" waits on a person\'s approval, so no merge is owed yet: ')], ['n/a', true]);
  const status = (head, error = '2 protected file(s): `a`, `b` need approval') => writeFileSync(join(Q, 'queue.json'), JSON.stringify({ tickets: { 'DS-1': { key: 'DS-1', state: 'done', pr_status: { pr: 50, head, checks: [{ name: 'gate', error }] } } } }));
  const byLine = () => on('merge-on-green', { 50: pr({ mergeStateStatus: 'UNSTABLE' }, run('gate', 'FAILURE')) }).why.split(', so ')[0];
  status(HEAD);
  t('DS-1997 AC4 a gate §4 does not name is known by its error line in the queue', byLine(), 'PR #50 is not green: "gate" waits on a person\'s approval');
  status(HEAD, 'TypeError: approveOrder is not a function');
  t('DS-1997 AC4 an error that only mentions approving is a failure', byLine(), 'PR #50 is not green: "gate" failed');
  status('b'.repeat(40));
  t('DS-1997 AC4 but not by one read at another head', byLine(), 'PR #50 is not green: "gate" failed');
  t('DS-1997 AC7 a failed advisory check holds no merge', on('merge-on-green', { 50: pr({ mergeStateStatus: 'UNSTABLE' }, run('lighthouse', 'FAILURE')) }).state, 'never');
  t('DS-1997 AC8 the merge-on-green item goes', await clearsOn('merge-on-green', green, gated), [1, 0, []]);

  const PAUSE = 'merges are paused: job "test" has waited 40 min for a self-hosted runner';
  log(`10:00:00Z merges paused: job "test" has waited 40 min for a self-hosted runner (health check; they resume once a runner is online)\n10:00:00Z #50 not merging it this loop: ${PAUSE}\n`, 'merge-driver.log');
  t('DS-1997 AC7 a pause only the driver\'s log still holds excuses nothing', on('merge-on-green', { 50: pr() }).state, 'never');
  const SAID = join(O, 'merge-driver', 'said.9');
  mkdirSync(SAID, { recursive: true });
  const said = (line, iso) => { const f = join(SAID, '50'); writeFileSync(f, `12\n#50 ${line}\n`); utimesSync(f, ...at(iso)); return on('merge-on-green', { 50: pr() }); };
  const held = said(`not merging it this loop: ${PAUSE}`, '2026-12-09T11:58:00Z');
  t('DS-1997 AC5 a green PR while the driver has paused merges reads not owed, naming the pause', [held.state, held.why.startsWith(`PR #50 waits on the merge driver: ${PAUSE}, so no merge is owed yet: `)], ['n/a', true]);
  t('DS-1997 AC7 a pause the driver has not said again for over 15 minutes excuses nothing', said(`not merging it this loop: ${PAUSE}`, '2026-12-09T11:40:00Z').state, 'never');
  t('DS-1997 AC7 nor does one that lifted', said('at abcdef123 has no clean review', '2026-12-09T11:58:00Z').state, 'never');

  log(`${header('5T07:00:00')}undraft: PR #60 (DS-2) stays draft for now: checks still running (tests)\n`);
  const draft = (...checks) => pr({ isDraft: true, mergeStateStatus: 'DRAFT' }, ...checks);
  const stuck = on('pr-ready', { 60: draft() });
  t('DS-1997 a green draft left in draft past the window is raised', stuck.state, 'never');
  const red = on('pr-ready', { 60: draft(run('lint', 'FAILURE')) });
  t('DS-1997 AC6 a draft with a failed check reads not owed, naming it', [red.state, red.why.startsWith('PR #60 is red: "lint" failed, so no undraft is owed yet: ')], ['n/a', true]);
  t('DS-1997 AC6 nor is one that merged, closed or left draft', [{ 60: { state: 'MERGED' } }, { 60: { state: 'CLOSED' } }, { 60: pr() }].map((x) => on('pr-ready', x).why), Array(3).fill('each PR it was called for merged, closed or left draft since'));
  t('DS-1997 AC8 the pr-ready item goes', await clearsOn('pr-ready', stuck, red), [1, 0, []]);

  const base = { id: 'handoff-file', what: 'x', window: '14d', ticket: null, last: null, age: null };
  t('DS-1997 AC8 the handoff-file item goes', await clearsOn('handoff-file', { ...base, state: 'late', why: 'last 24d ago, window 14d', due: 'desk promises it on every machine' }, on('handoff-file')), [1, 0, []]);
  t('DS-1997 a crossed or draft trigger of the wrong kind is malformed', [{ crossed: true }, { draft: true }].flatMap((x) => rowErrors(row('x', { kind: 'file', path: 'p' }, '1h', { trigger: { kind: 'log', path: 'q', pattern: 'y', ...x } }))),
    ['x: only a file trigger is crossed', 'x: only a log trigger naming its PR waits on its draft']);
}

// A fix try the pass ended with no worker (pass.mjs fixTryStale) while its PR stays open is settled too.
{
  const O = join(S, 'ended-fix-try');
  mkdirSync(O, { recursive: true });
  const fflows = [{ ...flow('fix-try'), when: undefined }];
  const header = (time) => `== 2026-12-09T${time}Z pass: exit 0\n`;
  const call = (pr) => `fix try 2 of 6 (escalated: Fable at high effort): DS-1 requeued for PR #${pr} — review not clean: 1 gap\n`;
  const ended = (pr, tail = '') => `done: DS-1: review read from the PR: round 3 at abc; its fix try 2 of 6 (escalated: Fable at high effort) on PR #${pr} was not spawned, head moved: PR #${pr} is at def, past abc the try was made for: the try is finished and the ticket done on its PR again${tail}\n`;
  const log = (s) => writeFileSync(join(O, 'supervisor.log'), s);
  const asked = [];
  const on = () => check(fflows, { ...ctx, dirs: { ...dirs, state: O }, gh: (args) => { asked.push(args[2]); return { state: 'OPEN' }; } })[0];

  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${ended(4367)}`);
  t('a try the pass ended unspawned on an open PR is settled, its PR not asked about', [on()].map((r) => [r.state, r.why, asked.length])[0],
    ['n/a', 'each try it was called for ended before it started: the pass ended it with no worker, or its PR merged or closed', 0]);
  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${ended(4367)}${call(4367)}`);
  t('a call for the new head logged after the ending is owed', on().state, 'never');
  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${ended(4418)}`);
  t('an ending for another PR settles nothing', on().state, 'never');
  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${ended(4367, ' (dry run: nothing recorded)')}`);
  t('a dry run\'s ending settles nothing', on().state, 'never');
  // The pass joins a pass's done items on one line with ' | ' (pass/report.mjs decideReportOpening).
  const joined = (...items) => `done: ${items.map((i) => i.replace(/^done: |\n$/g, '')).join(' | ')}\n`;
  log(`${header('07:00:00')}${call(4367)}${call(4418)}${header('07:03:00')}${joined(ended(4367), 'DS-2: PR #9 merged', ended(4418))}`);
  t('two tries ended on one done line are each settled', on().state, 'n/a');
  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${joined(ended(4367), ended(4418, ' (dry run: nothing recorded)'))}`);
  t('a dry run\'s ending joined after a real one leaves the real one settled', on().state, 'n/a');
  log(`${header('07:00:00')}${call(4367)}${header('07:03:00')}${joined(ended(4367, ' (dry run: nothing recorded)'), ended(4418))}`);
  t('a dry run\'s ending joined before another settles nothing for its own PR', on().state, 'never');
  const settles = (line) => new RegExp(flow('fix-try').trigger.settled).test(line);
  t('a resumed try ended unrun settles, a PR that could not be read does not', [
    settles('done: DS-1: its fix try 1 of 2 on PR #12 was not resumed, PR #12 was closed unmerged: the try is finished and the ticket done on its PR again'),
    settles('DS-1: its fix try 1 of 2 on PR #12 was not spawned: the PR could not be read to check it is still open (x). The next pass reads it again')], [true, false]);
}

// DS-1465: the hourly watch, over rows set by hand and fake needs-you, findings and comment deps.
{
  const W = join(S, 'watch');
  mkdirSync(W, { recursive: true });
  const wflows = [row('a-flow', { kind: 'file', path: '<state>/a.json' }), row('b-flow', { kind: 'file', path: '<state>/b.json' }, '1d', { ticket: 'DS-1462' }),
    row('c-flow', { kind: 'file', path: '<state>/c.json' })];
  const r = (id, state, last = null) => ({ id, what: id, window: '1h', ticket: id === 'b-flow' ? 'DS-1462' : null, state, last, age: last ? 7_200_000 : null, why: state === 'n/a' ? 'only on darwin' : null,
    ...(['late', 'never'].includes(state) ? { due: 'desk promises it on every machine' } : {}) });
  let rows = [], filed = {};
  const asks = new Map(), findings = [], comments = [];
  let nextAsk = 1;
  const deps = {
    flows: wflows, rows: () => rows,
    addFindings: (es) => findings.push(...es),
    ask: (text) => { const id = nextAsk++; asks.set(id, text); return id; },
    unask: (id) => asks.delete(id),
    filedAs: (id) => filed[id] ?? null,
    comment: async (ref, body) => { comments.push({ ref, body }); return { ok: true }; },
  };
  const T0 = Date.parse('2026-12-10T10:00:00Z'), H = 3600_000;
  rows = [r('a-flow', 'late', '2026-12-10T07:00:00.000Z'), r('b-flow', 'never'), r('c-flow', 'unread')];
  let w = await watchTick(W, deps, { now: T0 });
  t('AC1 a check raises one needs-you item per broken flow', [...asks.keys()], [1, 2]);
  t('AC1 the item names the flow, the promise and the missing evidence', asks.get(1).includes('a-flow') && asks.get(1).includes('"a-flow" (docs/guide/autopilot.md "every 3 minutes")') && asks.get(1).includes('<state>/a.json') && asks.get(1).includes('2026-12-10T07:00:00.000Z'), true);
  const A1 = 'promise-a-flow-raised-2026-12-10T100000000Z';
  t('AC1 one serious finding for the uncovered flow only, keyed by the check that raised it', findings.map((f) => [f.id, f.label, f.source]), [[A1, 'serious', 'promises']]);
  t('AC1 the finding names the missing evidence', findings[0].evidence.includes('<state>/a.json') && /a-flow/.test(findings[0].what), true);
  t('AC1 a flow an open ticket covers names that ticket on its item', asks.get(2).includes('DS-1462 is open for it already'), true);
  t('AC1 an unread flow raises nothing', Object.keys(readWatch(W).open), ['a-flow', 'b-flow']);
  t('AC1 the check logs what it raised', w.lines, [`promises: a-flow stopped: needs-you item 1, serious finding ${A1}`, 'promises: b-flow stopped: needs-you item 2']);
  w = await watchTick(W, deps, { now: T0 + 10 * 60_000 });
  t('AC1 a check within the hour does not run', w.ran, false);
  w = await watchTick(W, deps, { now: T0 + H });
  t('AC1 an hour on, a flow still broken adds no second item or finding', [w.ran, asks.size, findings.length, w.lines], [true, 2, 1, []]);

  // AC2: a's evidence is back before its finding is filed; b is no longer owed here.
  rows = [r('a-flow', 'ok', '2026-12-10T11:30:00.000Z'), r('b-flow', 'n/a'), r('c-flow', 'unread')];
  w = await watchTick(W, deps, { now: T0 + 2 * H });
  t('AC2 the recovered flow\'s item clears, and the one no longer owed', [...asks.keys()], []);
  t('AC2 an unfiled finding waits for its comment', [comments.length, readWatch(W).recovered.map((x) => x.flow)], [0, ['a-flow']]);
  t('AC2 the clears are logged', w.lines, ['promises: a-flow recovered: needs-you item 1 cleared', 'promises: b-flow no longer owed here: needs-you item 2 cleared']);
  filed = { [A1]: filedAs([{ kind: 'run' }, { kind: 'filed', tracker: 'jira', key: 'DS-9', ids: [A1] }], A1) };
  w = await watchTick(W, deps, { now: T0 + 3 * H });
  t('AC2 once filed, the finding is commented with the time it recovered', comments.map((c) => [c.ref, c.body.includes('recovered at 2026-12-10T11:30:00.000Z')]), [[{ tracker: 'jira', key: 'DS-9' }, true]]);
  t('AC2 a recovery commented is not kept', [readWatch(W).recovered, w.lines], [[], ['promises: a-flow: commented the recovery on DS-9']]);

  // It stops again: a new item and a new finding; it recovers once filed, and the comment goes at once.
  rows = [r('a-flow', 'late', '2026-12-10T11:30:00.000Z'), r('b-flow', 'n/a'), r('c-flow', 'unread')];
  await watchTick(W, deps, { now: T0 + 5 * H });
  t('AC1 a flow that stops again at the same last evidence is raised again, as a new finding', [[...asks.keys()], findings.length, findings[1].id !== A1], [[3], 2, true]);
  filed[findings[1].id] = { repo: 'o/desk', number: 42 };
  deps.comment = async (ref, body) => { comments.push({ ref, body }); return comments.length > 2 ? { ok: true } : { ok: false, err: 'gh down' }; };
  rows = [r('a-flow', 'ok', '2026-12-10T15:10:00.000Z'), r('b-flow', 'n/a'), r('c-flow', 'unread')];
  w = await watchTick(W, deps, { now: T0 + 6 * H });
  t('AC2 a comment that fails is kept for the next check', [w.lines.at(-1), readWatch(W).recovered.length], ['promises: a-flow: the recovery comment on #42 failed (gh down); the next check tries again', 1]);
  w = await watchTick(W, deps, { now: T0 + 7 * H });
  t('AC2 the next check comments it', [w.lines, readWatch(W).recovered.length], [['promises: a-flow: commented the recovery on #42'], 0]);
  t('filedAs reads a GitHub issue, and none while the finding waits', [filedAs([{ kind: 'filed', repo: 'o/r', number: 3, ids: ['x'] }], 'x'), filedAs([], 'x')], [{ repo: 'o/r', number: 3 }, null]);
  // A trigger flow called for again inside its window with no evidence since is not recovered.
  const tflows = [{ ...row('t-flow', { kind: 'file', path: '<state>/t.json' }), trigger: { kind: 'file', path: '<state>/tt.json' } }];
  const T = join(S, 'watch-t'); mkdirSync(T, { recursive: true });
  const tdeps = { ...deps, flows: tflows };
  const n0 = asks.size, c0 = comments.length;
  rows = [{ id: 't-flow', what: 't-flow', window: '1h', ticket: null, state: 'late', last: '2026-12-10T01:00:00.000Z', age: 1, why: 'called for 2h ago, and no evidence since', due: '<state>/tt.json called for it at 2026-12-10T08:00:00.000Z' }];
  await watchTick(T, tdeps, { now: T0 });
  rows = [{ id: 't-flow', what: 't-flow', window: '1h', ticket: null, state: 'ok', last: '2026-12-10T01:00:00.000Z', age: 1, why: 'called for 5m ago, due within 1h' }];
  w = await watchTick(T, tdeps, { now: T0 + H });
  t('a trigger flow waiting inside a new trigger\'s window stays open, its item kept', [Object.keys(readWatch(T).open), asks.size - n0, comments.length - c0, w.lines], [['t-flow'], 1, 0, []]);
  rows = [{ id: 't-flow', what: 't-flow', window: '1h', ticket: null, state: 'ok', last: '2026-12-10T12:10:00.000Z', age: 1, why: null }];
  w = await watchTick(T, tdeps, { now: T0 + 2 * H });
  t('a trigger flow whose evidence came after its trigger recovers', [Object.keys(readWatch(T).open), asks.size - n0], [[], 0]);

  // An item whose add failed is added by the next check, with no second finding; one whose removal failed is removed by it.
  const F = join(S, 'watch-f'); mkdirSync(F, { recursive: true });
  const nf = findings.length;
  let fail = true;
  const fdeps = { ...deps, ask: (text) => { if (fail) throw new Error('asks.json locked'); return deps.ask(text); }, unask: (id) => { if (fail) throw new Error('asks.json locked'); return deps.unask(id); } };
  rows = [r('a-flow', 'late', '2026-12-10T07:00:00.000Z')];
  w = await watchTick(F, fdeps, { now: T0 });
  t('AC1 a failed add is logged and leaves the flow open with no item', [w.lines, readWatch(F).open['a-flow'].ask, findings.length - nf], [['promises: a-flow: the needs-you item was not added (asks.json locked); the next check adds it'], null, 1]);
  fail = false;
  w = await watchTick(F, fdeps, { now: T0 + H });
  const fid = readWatch(F).open['a-flow'].ask;
  t('AC1 the next check adds it, with no second finding', [w.lines, asks.has(fid), findings.length - nf], [[`promises: a-flow still stopped: needs-you item ${fid}`], true, 1]);
  fail = true;
  rows = [r('a-flow', 'ok', '2026-12-10T12:30:00.000Z')];
  w = await watchTick(F, fdeps, { now: T0 + 2 * H });
  t('AC2 a failed removal is kept for the next check', [readWatch(F).unclear, asks.has(fid)], [[fid], true]);
  fail = false;
  await watchTick(F, fdeps, { now: T0 + 3 * H });
  t('AC2 the next check removes it', [readWatch(F).unclear, asks.has(fid)], [[], false]);
  t('a no-longer-owed comment says so', recoveryComment({ flow: 'x', state: 'n/a', why: 'only on darwin', at: 'T' }).includes('no longer owed on this machine as of T (only on darwin)'), true);
}

// DS-1552 AC3: one ask per finding. Two checks raising the same flow a second apart, each with its own
// watch, update the one needs-you item rather than adding a second; a check started while another holds
// the watch does not run.
{
  const { addAsk, readAsks } = await import('../desk/bin/asks.mjs');
  const { tryLock, unlock } = await import('../desk/bin/dir-lock.mjs');
  const { liveWatchDeps, watchPath } = await import('../desk/bin/promises.mjs');
  const A = join(S, 'asks-1552'); mkdirSync(A, { recursive: true });
  const T0 = Date.parse('2026-12-10T10:00:00Z'), H = 3600_000;
  let clock = T0;
  const drows = [{ id: 'd-flow', what: 'd-flow', window: '1h', ticket: null, state: 'late', last: '2026-12-10T07:00:00.000Z', age: 7_200_000, why: null, due: 'desk promises it on every machine' }];
  // The live deps, so their ask and unask are the ones the hourly check runs; only the reads are scratch.
  const liveOn = async (asks) => ({ ...(await liveWatchDeps({ repoStateOf: () => asks }, S)), flows: [row('d-flow', { kind: 'file', path: '<state>/d.json' })],
    rows: () => drows, addFindings: () => {}, filedAs: () => null, comment: async () => ({ ok: true }) });
  const ddeps = await liveOn(A);
  const W1 = join(S, 'watch-1552-a'), W2 = join(S, 'watch-1552-b'), W3 = join(S, 'watch-1552-c');
  for (const d of [W1, W2, W3]) mkdirSync(d, { recursive: true });
  await watchTick(W1, ddeps, { now: clock });
  clock = T0 + 1000;
  await watchTick(W2, ddeps, { now: clock });
  t('DS-1552 AC3 the same finding raised twice a second apart is one needs-you item', readAsks(A).map((a) => [a.id, a.flow]), [[1, 'd-flow']]);
  t('DS-1552 AC3 both checks keep that one item', [readWatch(W1).open['d-flow'].ask, readWatch(W2).open['d-flow'].ask], [1, 1]);
  t('DS-1552 AC3 the second raise updates the first: its text is the latest', readAsks(A)[0].text.includes('2026-12-10T100001000Z'), true);
  clock = T0 + 2 * H;
  await watchTick(W3, ddeps, { now: clock });
  t('DS-1552 AC3 a raise past the flow\'s window is a new item', readAsks(A).map((a) => a.id), [1, 2]);
  const W4 = join(S, 'watch-1552-d'); mkdirSync(W4, { recursive: true });
  const held = join(W4, 'promises-watch.json.lock');
  tryLock(held);
  const busy = await watchTick(W4, ddeps, { now: clock });
  unlock(held);
  t('DS-1552 AC3 a check started while another holds the watch does not run', [busy.ran, readWatch(W4).checked_at], [false, null]);
  t('DS-1552 AC3 once it is free the check runs', (await watchTick(W4, ddeps, { now: clock })).ran, true);
  // An item an earlier check failed to remove goes before the raise, so the raise never takes it over.
  const A2 = join(S, 'asks-1552-stale'), W5 = join(S, 'watch-1552-e');
  for (const d of [A2, W5]) mkdirSync(d, { recursive: true });
  const stale = addAsk(A2, 'old stop', T0, { settles: 'promise', flow: 'd-flow', window: H }).id;
  writeFileSync(watchPath(W5), JSON.stringify({ checked_at: null, open: {}, recovered: [], unclear: [stale] }));
  await watchTick(W5, await liveOn(A2), { now: T0 + 1000 });
  const kept = readWatch(W5).open['d-flow'].ask;
  t('DS-1552 AC3 a raise after a failed removal keeps an item of its own', [kept !== stale, readAsks(A2).map((a) => a.id).join() === String(kept)], [true, true]);
}

// DS-1569: a check that raises each stopped flow once, whatever slept, was killed, went idle or ran in another repo.
{
  const { addAsk, readAsks } = await import('../desk/bin/asks.mjs');
  const { COMMENT_START_MS, liveWatchDeps, machineWide, watchPath } = await import('../desk/bin/promises.mjs');
  const T0 = Date.parse('2026-12-10T10:00:00Z'), H = 3600_000, MINUTE = 60_000;
  const late = (id, o = {}) => ({ id, what: id, window: '1h', ticket: null, state: 'late', last: '2026-12-10T07:00:00.000Z', age: 3 * H, why: null, due: 'desk promises it on every machine', ...o });
  const good = (id, last) => late(id, { state: 'ok', last, age: 0 });
  const folder = (n) => { const d = join(S, `1569-${n}`); mkdirSync(d, { recursive: true }); return d; };
  const findingIds = (d) => { try { return readFileSync(join(d, 'findings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).id); } catch { return []; } };
  // The live needs-you and findings deps over state folder `d`; only the rows and GitHub are fake.
  const live = async (d, flows, rows, o = {}) => ({ ...(await liveWatchDeps({ repoStateOf: (x) => x }, d)), machineDir: null, flows, rows: () => rows, comment: async () => ({ ok: true }), ...o });
  const fl = (id) => row(id, { kind: 'file', path: `<state>/${id}.json` }, '1h');

  // AC2: ages are taken when the round of passes began, so a 20-minute pass that wrote a 15m flow's evidence at its start leaves it good.
  const beat = [row('beat', { kind: 'file', path: '<state>/round.json' }, '15m')];
  writeFileSync(join(dirs.state, 'round.json'), '{}'); utimesSync(join(dirs.state, 'round.json'), ...at('2026-12-10T10:00:30Z'));
  t('DS-1569 AC2 evidence a long round wrote at its start is late by the clock and good as of the round\'s start',
    [T0 + 20 * MINUTE, T0].map((x) => check(beat, { dirs }, x)[0].state), ['late', 'ok']);
  const given = [];
  await watchTick(folder('asof'), await live(folder('asof'), beat, [], { rows: (x) => { given.push(x); return []; } }), { now: T0 + 20 * MINUTE, asOf: T0 });
  t('DS-1569 AC2 the check takes ages as of the time it is given', given, [T0]);

  // AC3: a check killed the moment it has added its item and finding, before any later step of its own.
  const K = folder('kill'), kflows = [fl('k-flow')];
  // What the record held at that moment ('{}' for none yet) is what the kill leaves.
  let left = '{}';
  const kdeps = await live(K, kflows, [late('k-flow')]);
  await watchTick(K, { ...kdeps, ask: (...a) => { const id = kdeps.ask(...a); try { left = readFileSync(watchPath(K), 'utf8'); } catch { /* none yet */ } return id; } }, { now: T0 });
  writeFileSync(watchPath(K), left);
  t('DS-1569 AC3 the killed check had added its item and finding', [readAsks(K).length, findingIds(K).length], [1, 1]);
  t('DS-1569 AC3 the watch already names the flow as raised', Object.keys(readWatch(K).open), ['k-flow']);
  t('DS-1569 AC4 the tick after a killed check does not run it again', (await watchTick(K, await live(K, kflows, [late('k-flow')]), { now: T0 + 3 * MINUTE })).ran, false);
  await watchTick(K, await live(K, kflows, [late('k-flow')]), { now: T0 + H });
  t('DS-1569 AC3 the next check adds no second item or finding, and keeps the first item', [readAsks(K).map((a) => a.id), findingIds(K).length, readWatch(K).open['k-flow'].ask], [[1], 1, 1]);
  await watchTick(K, await live(K, kflows, [good('k-flow', '2026-12-10T11:30:00.000Z')]), { now: T0 + 2 * H });
  t('DS-1569 AC3 and the item clears by itself', [readAsks(K), readWatch(K).open], [[], {}]);
  // Killed the same way, and recovered before the next check.
  const K2 = folder('kill-2');
  const orphan = addAsk(K2, 'stopped', T0, { settles: 'promise', flow: 'k-flow' }).id;
  writeFileSync(watchPath(K2), JSON.stringify({ checked_at: new Date(T0).toISOString(), open: { 'k-flow': { since: new Date(T0).toISOString(), finding: null, ask: null } } }));
  await watchTick(K2, await live(K2, kflows, [good('k-flow', '2026-12-10T10:30:00.000Z')]), { now: T0 + H });
  t('DS-1569 AC3 an item a killed check never recorded clears once the flow is back', [orphan, readAsks(K2)], [1, []]);

  // AC4: recovery comments that hang leave the check inside its time, are kept for the next, and are not posted twice.
  const C = folder('comments');
  const rec = (n) => ({ flow: `r${n}`, finding: `f${n}`, state: 'ok', why: null, at: new Date(T0).toISOString(), recovered_at: new Date(T0).toISOString() });
  writeFileSync(watchPath(C), JSON.stringify({ checked_at: null, open: {}, recovered: [1, 2, 3, 4, 5, 6].map(rec), unclear: [] }));
  let wall = 0, tried = [];
  const slow = { clock: () => wall, filedAs: (id) => ({ tracker: 'jira', key: id }), comment: async (ref) => { tried.push(ref.key); wall += MINUTE; return { ok: false, err: 'timed out' }; } };
  await watchTick(C, await live(C, [], [], slow), { now: T0 + H });
  t('DS-1569 AC4 comments that hang a minute each end the check inside the supervisor\'s 5 minutes', [tried, wall <= COMMENT_START_MS + MINUTE, wall < 5 * MINUTE], [['f1', 'f2', 'f3'], true, true]);
  t('DS-1569 AC4 the rest are kept, the untried first', readWatch(C).recovered.map((x) => x.finding), ['f4', 'f5', 'f6', 'f1', 'f2', 'f3']);
  wall = 0; tried = [];
  await watchTick(C, await live(C, [], [], slow), { now: T0 + 15 * 24 * H });
  t('DS-1569 AC4 a filed one that still fails two weeks on is given up, so hung comments end', [tried, readWatch(C).recovered.map((x) => x.finding)], [['f4', 'f5', 'f6'], ['f1', 'f2', 'f3']]);
  const C2 = folder('comments-2');
  writeFileSync(watchPath(C2), JSON.stringify({ checked_at: null, open: {}, recovered: [rec(1)], unclear: [] }));
  let recorded = null, posts = 0;
  const cdeps = await live(C2, [], [], { filedAs: () => ({ tracker: 'jira', key: 'DS-9' }), comment: async () => { posts += 1; recorded = readFileSync(watchPath(C2), 'utf8'); return { ok: true }; } });
  await watchTick(C2, cdeps, { now: T0 + H });
  // The record as it stood mid-post is what a check killed there leaves.
  writeFileSync(watchPath(C2), recorded);
  await watchTick(C2, cdeps, { now: T0 + 2 * H });
  t('DS-1569 AC4 a check killed posting a comment does not post it again', [posts, readWatch(C2).recovered], [1, []]);

  // AC5: an n/a that comes and goes with the work keeps a stopped flow's item; any other clears it.
  const idleFlow = [{ ...fl('i-flow'), when: { rows: [['runs', 'yes']], last: [['<state>/idle-1569.json', 'idle', null]] } }];
  const I = folder('idle');
  let runs = 'yes';
  const idle = (x) => writeFileSync(join(dirs.state, 'idle-1569.json'), JSON.stringify({ idle: x }));
  const evidence = (iso) => { writeFileSync(join(dirs.state, 'i-flow.json'), '{}'); utimesSync(join(dirs.state, 'i-flow.json'), ...at(iso)); };
  const ideps = await live(I, idleFlow, null, { rows: (x) => check(idleFlow, { dirs, row: () => runs }, x) });
  const items = () => readAsks(I).map((a) => a.id);
  evidence('2026-12-10T07:00:00Z'); idle(null);
  await watchTick(I, ideps, { now: T0 });
  idle('fp');
  await watchTick(I, ideps, { now: T0 + H });
  t('DS-1569 AC5 a stopped flow whose batch goes idle keeps its item', [items(), Object.keys(readWatch(I).open)], [[1], ['i-flow']]);
  idle(null);
  await watchTick(I, ideps, { now: T0 + 2 * H });
  t('DS-1569 AC5 and is not raised again when the batch is busy', [items(), findingIds(I).length], [[1], 1]);
  idle('fp'); evidence('2026-12-10T12:30:00Z');
  await watchTick(I, ideps, { now: T0 + 3 * H });
  t('DS-1569 AC5 one that ran after it was raised clears, its batch idle or not', [items(), readWatch(I).recovered.map((x) => [x.state, x.recovered_at])], [[], [['ok', '2026-12-10T12:30:00.000Z']]]);
  idle(null);
  await watchTick(I, ideps, { now: T0 + 5 * H });
  const raised = items();
  runs = 'no';
  await watchTick(I, ideps, { now: T0 + 6 * H });
  t('DS-1569 AC5 a config change that no longer owes it clears it', [raised, items()], [[2], []]);

  // AC6: a machine-wide flow is raised once, by the first repo to see it.
  t('DS-1569 AC6 the machine\'s and the home repo\'s flows are the shared ones', ['checkin-digest', 'update-check', 'ci-main-red', 'ci-overflow', 'aws-fallback-watch', 'ci-record', 'release-check', 'release-trip', 'install-reload'].filter((id) => !machineWide(FLOWS.find((f) => f.id === id))), []);
  t('DS-1569 AC6 a repo\'s own flows are not', ['supervisor-tick', 'supervisor-pass', 'handoff-file', 'driver-old-code', 'ledger-restore', 'base-sync'].filter((id) => machineWide(FLOWS.find((f) => f.id === id))), []);
  const mflow = [row('m-flow', { kind: 'file', path: '<autopilot>/m.json' }), fl('own-flow')];
  const trio = async (n) => { const [A, B, M] = ['a', 'b', 'm'].map((x) => folder(`${n}-${x}`)); return { A, B, M, on: (d, rows, o = {}) => live(d, mflow, rows, { machineDir: M, ...o }) }; };
  const bothLate = [late('m-flow'), late('own-flow')];
  const one = await trio('wide');
  await watchTick(one.A, await one.on(one.A, bothLate), { now: T0 });
  await watchTick(one.B, await one.on(one.B, bothLate), { now: T0 + MINUTE });
  const flowsOf = (d) => readAsks(d).map((a) => a.flow).sort();
  t('DS-1569 AC6 one stopped shared flow is one item and one finding for two repos, each raising its own besides', [flowsOf(one.A), flowsOf(one.B), findingIds(one.A).length, findingIds(one.B).length], [['m-flow', 'own-flow'], ['own-flow'], 2, 1]);
  await watchTick(one.B, await one.on(one.B, [{ ...late('m-flow'), state: 'n/a', why: 'only where batches-run-by is supervisor' }, late('own-flow')]), { now: T0 + H + MINUTE });
  t('DS-1569 AC6 a repo it is not owed in leaves the other\'s item', flowsOf(one.A), ['m-flow', 'own-flow']);
  const commented = [];
  await watchTick(one.B, await one.on(one.B, [good('m-flow', '2026-12-10T12:00:00.000Z'), late('own-flow')], { filedAs: (id, d) => { commented.push([id.includes('m-flow'), d === one.A]); return null; } }), { now: T0 + 2 * H + MINUTE });
  t('DS-1569 AC6 any repo that sees its evidence back clears it, and looks for its finding where it was logged', [flowsOf(one.A), readWatch(one.M).open, commented], [['own-flow'], {}, [[true, true]]]);
  // Repo B's long round began before A raised the flow, and as of then the same evidence was still in its window.
  const lap = await trio('overlap');
  await watchTick(lap.A, await lap.on(lap.A, [late('m-flow')]), { now: T0 });
  const lapB = (last, o) => lap.on(lap.B, [good('m-flow', last)]).then((d) => watchTick(lap.B, d, o));
  await lapB('2026-12-10T07:00:00.000Z', { now: T0 + 5 * MINUTE, asOf: T0 - 15 * MINUTE });
  t('DS-1569 AC6 a check as of before the raise does not clear it on the evidence that was late', [flowsOf(lap.A), Object.keys(readWatch(lap.M).open)], [['m-flow'], ['m-flow']]);
  await lapB('2026-12-10T10:30:00.000Z', { now: T0 + H + 5 * MINUTE, asOf: T0 - MINUTE });
  t('DS-1569 AC6 and does on evidence since', [flowsOf(lap.A), readWatch(lap.M).open], [[], {}]);
  // A repo that kept a shared flow open before there was a machine's record.
  const old = await trio('move');
  const seed = async (d, i) => {
    const ask = addAsk(d, 'm-flow stopped', T0, { settles: 'promise', flow: 'm-flow' }).id;
    writeFileSync(watchPath(d), JSON.stringify({ checked_at: null, open: { 'm-flow': { since: new Date(T0).toISOString(), finding: `f-${i}`, ask } }, recovered: [], unclear: [] }));
  };
  await seed(old.A, 'a'); await seed(old.B, 'b');
  await watchTick(old.A, await old.on(old.A, [late('m-flow')]), { now: T0 + H });
  await watchTick(old.B, await old.on(old.B, [late('m-flow')]), { now: T0 + H });
  t('DS-1569 AC6 items raised per repo before become the first repo\'s one, with no finding added', [flowsOf(old.A), flowsOf(old.B), findingIds(old.A).length + findingIds(old.B).length, readWatch(old.M).open['m-flow'].finding, readWatch(old.A).open], [['m-flow'], [], 0, 'f-a', {}]);
  // With another repo's check holding the machine's record, this one leaves the shared flows as they are.
  const held = await trio('held');
  mkdirSync(`${watchPath(held.M)}.lock`); writeFileSync(join(`${watchPath(held.M)}.lock`, 'pid'), `${process.ppid}\n`);
  await seed(held.A, 'a');
  await watchTick(held.A, await held.on(held.A, [good('m-flow', '2026-12-10T12:00:00.000Z'), late('own-flow')]), { now: T0 + H });
  t('DS-1569 AC6 a held machine record leaves its flows to its holder', [flowsOf(held.A), Object.keys(readWatch(held.A).open).sort()], [['m-flow', 'own-flow'], ['m-flow', 'own-flow']]);
}

// DS-1592: a flow whose evidence is missing is raised only once it was due, and its ask says why it was.
{
  const { createHash } = await import('node:crypto');
  const D = join(S, '1592'), st = join(D, 'state');
  mkdirSync(join(st, 'images', 'SV-1682'), { recursive: true });
  const T0 = Date.parse('2026-12-11T17:00:00Z'), H = 3600_000;
  const cfg = { 'batches-run-by': 'supervisor', 'slot-candidates': 'on' };
  // SV-1682's PR is open, so its shots are owed until uploaded.
  const svPr = { number: 1700, title: 'fix(errors): SV-1682 error pages', headRefName: 'fix/SV-1682-error-pages' };
  const dctx = { dirs: { state: st }, platform: 'linux', wsl: false, ghRepo: 'o/r', gh: (a) => (a[0] === 'pr' && a[1] === 'list' ? [svPr] : []), row: (id) => cfg[id] ?? null, machine: () => null, perm: () => 'yes', lever: () => false };
  const one = (id, x = T0) => check([flow(id)], dctx, x)[0];
  const raisedBy = async (id, x = T0) => {
    const W = join(D, `watch-${id}-${x}`), asks = [];
    mkdirSync(W, { recursive: true });
    await watchTick(W, { flows: [flow(id)], rows: () => [one(id, x)], addFindings: () => {}, ask: (text) => { asks.push(text); return asks.length; }, unask: () => {}, filedAs: () => null, comment: async () => ({ ok: true }) }, { now: x });
    return asks;
  };

  // AC1: the standing batch ran at its concurrency from 11:21 on, so no pass reached the free-slot block.
  const pass = (iso, free) => JSON.stringify({ at: iso, running: free ? 1 : 2, concurrency: 2, eligible: 0, free_slot: free });
  writeFileSync(join(st, 'supervisor.log'), '== 2026-12-11T11:21:00Z pass: exit 0\nfree slot: nothing to propose\n== 2026-12-11T16:57:00Z pass: exit 0\nhealth: all checks pass\n');
  const full = Array.from({ length: 12 }, (_, i) => pass(new Date(Date.parse('2026-12-11T11:30:00Z') + i * 30 * 60_000).toISOString(), false));
  writeFileSync(join(st, 'passes.jsonl'), `${full.join('\n')}\n`);
  t('DS-1592 AC1 a batch at its concurrency all along owes no free slot', [one('free-slot').state, /^nothing has called for it here/.test(one('free-slot').why)], ['n/a', true]);
  t('DS-1592 AC1 and raises nothing', await raisedBy('free-slot'), []);
  // A free slot 3h ago and on every pass since, with no free slot line since 11:21: the first unanswered pass is the one owed.
  writeFileSync(join(st, 'passes.jsonl'), `${[...full.slice(0, 6), ...['14:00', '15:00', '16:00', '16:57'].map((h) => pass(`2026-12-11T${h}:00.000Z`, true))].join('\n')}\n`);
  const late = one('free-slot');
  t('DS-1592 AC1 a pass with a free slot and no line since is owed from the first such pass', [late.state, /^called for 3h ago/.test(late.why), late.due], ['late', true, '<state>/passes.jsonl /"free_slot":true/ called for it at 2026-12-11T14:00:00.000Z']);
  t('DS-1592 AC1 one inside its window is not yet owed', check([flow('free-slot')], dctx, Date.parse('2026-12-11T14:30:00Z'))[0].state, 'ok');
  // The evidence log's read starts at 16:00 (rotated, or past its tail), after the one free slot at 12:00: no line can show it unanswered.
  writeFileSync(join(st, 'supervisor.log'), '== 2026-12-11T16:00:00Z pass: exit 0\nhealth: all checks pass\n');
  writeFileSync(join(st, 'passes.jsonl'), `${[pass('2026-12-11T12:00:00.000Z', true), ...full.slice(2)].join('\n')}\n`);
  t('DS-1592 AC1 a free slot from before the evidence read starts is not owed', [one('free-slot').state, one('free-slot').why], ['n/a', 'nothing has called for it since 2026-12-11T16:00:00.000Z, where its evidence read starts']);
  t('DS-1592 AC1 and raises nothing', await raisedBy('free-slot'), []);

  // AC2: SV-1682's six shots, each recorded in its tags file with the URL it was uploaded to.
  const shots = [1, 2, 3, 4, 5, 6].map((n) => { const p = join(st, 'images', 'SV-1682', `after-${n}.png`); writeFileSync(p, `png ${n}`); utimesSync(p, ...at('2026-12-10T17:57:00Z')); return p; });
  mkdirSync(join(st, 'images', 'SV-1682', 'error-pages'), { recursive: true });
  writeFileSync(join(st, 'images', 'SV-1682', 'after-1.txt'), 'the page text the capture saved beside its shot');
  const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
  const tags = (ps) => writeFileSync(join(st, 'images', 'SV-1682.tags.json'), JSON.stringify({ files: {}, shas: Object.fromEntries(ps.map((p, i) => [sha(p), `https://github.com/user-attachments/assets/${i}`])), throttle: null }));
  tags(shots);
  t('DS-1592 AC2 captured images all uploaded are delivered, and owe no upload, the page text beside them being no image', [one('pr-images').state, /not yet uploaded/.test(one('pr-images').why)], ['n/a', true]);
  t('DS-1592 AC2 and raise nothing', await raisedBy('pr-images'), []);
  writeFileSync(join(st, 'images', 'SV-1682.tags.json'), JSON.stringify({ files: Object.fromEntries(shots.map((p, i) => [`after-${i + 1}.png`, { sha256: sha(p), url: `https://x/${i}`, at: 'T' }])), shas: {} }));
  t('DS-1592 AC2 files recorded under files with their sha and URL are uploaded too', one('pr-images').state, 'n/a');
  tags(shots.slice(1));
  // 25h after the shots were captured, as the false ask on 11 Dec was.
  const T25 = Date.parse('2026-12-11T18:57:00Z');
  const owed = one('pr-images', T25);
  t('DS-1592 AC2 one shot with no URL is still owed, named as the call', [owed.state, owed.due], ['never', '<state>/images/*/* not yet uploaded called for it at 2026-12-10T17:57:00.000Z: SV-1682\'s for PR #1700 (no queue holds SV-1682, so no pass uploads them)']);
  // A shot the pass settled without a link (an identical pair, one no cell names): the ticket's queue, live or archived, records images_uploaded.
  const SQ = join(D, 'queue'), sctx = { ...dctx, dirs: { ...dctx.dirs, queue: SQ } };
  mkdirSync(join(SQ, 'batches', 'b1'), { recursive: true });
  const queue = (file, tickets) => writeFileSync(file, JSON.stringify({ tickets }));
  const sv = (fields = {}) => ({ 'SV-1682': { key: 'SV-1682', state: 'done', ...fields } });
  const prImages = () => check([flow('pr-images')], sctx, T25)[0].state;
  queue(join(SQ, 'queue.json'), sv());
  t('DS-1592 AC2 a shot of a ticket the queue records no upload for is still owed', prImages(), 'never');
  queue(join(SQ, 'queue.json'), {});
  for (const [where, file, v] of [['a batch queue', join(SQ, 'batches', 'b1', 'queue.json'), 'none'], ['the archive', join(SQ, 'queue.archive.json'), 'partial'], ['the standing queue', join(SQ, 'queue.json'), 'true']]) {
    queue(file, sv({ images_uploaded: v }));
    t(`DS-1592 AC2 a ticket ${where} records as images_uploaded=${v} owes no upload`, prImages(), 'n/a');
    queue(file, {});
  }
  // Admitted again: its archived round uploaded, its live round's screenshots (same folder) not yet.
  queue(join(SQ, 'queue.archive.json'), sv({ images_uploaded: 'true' }));
  queue(join(SQ, 'queue.json'), sv({ state: 'running' }));
  t('DS-1592 AC2 a ticket admitted again owes its new round\'s upload, whatever its archived round recorded', prImages(), 'never');
  queue(join(SQ, 'queue.json'), {});
  queue(join(SQ, 'batches', 'b1', 'queue.json'), sv({ state: 'running' }));
  t('DS-1592 AC2 and so it does when it is live in another queue', prImages(), 'never');
  queue(join(SQ, 'batches', 'b1', 'queue.json'), {});
  // DS-1821 AC2: the owed call names its ticket, its PR and what keeps the upload back.
  const owedFor = (fields, { body = null, jobs = [] } = {}) => {
    queue(join(SQ, 'queue.json'), sv({ state: 'parked', draft_pr: 1700, ...fields }));
    // The body comes in the open-PR list read: no read of its own (test_gh_reads.mjs counts each one).
    const gh = (a) => (a[1] === 'list' ? [{ ...svPr, ...(body != null ? { body } : {}) }] : null);
    const r = check([flow('pr-images')], { ...sctx, gh, uploads: () => jobs }, T25)[0];
    return [r.state, r.calls?.map((c) => `${c.key} #${c.pr}: ${c.why}`)];
  };
  t('DS-1821 AC2 a parked ticket whose PR body has no cell for them says so',
    owedFor({}, { body: 'no cells' }), ['never', ['SV-1682 #1700: PR #1700\'s body has no _drag <file>_ cell naming them, so the uploader has nowhere to place them']]);
  t('DS-1821 AC2 one whose body still has their cell names its state',
    owedFor({}, { body: '_drag after-1.png_' }), ['never', ['SV-1682 #1700: it is parked, and no upload of them is recorded']]);
  t('DS-1821 AC2 a crashed upload names the log its output is in',
    owedFor({ upload_crash: { pr: 1700, tries: 2 } }), ['never', ['SV-1682 #1700: its upload to PR #1700 crashed (2 of its tries spent), its output kept in <state>/images/SV-1682.upload.log']]);
  t('DS-1821 AC2 a job in the machine\'s upload queue is named as waiting there',
    owedFor({}, { jobs: [{ key: 'SV-1682', repo: 'o/r', pr: 1700 }] }), ['never', ['SV-1682 #1700: they wait in the machine\'s upload queue']]);
  {
    queue(join(SQ, 'queue.json'), sv({ state: 'parked', draft_pr: 1700 }));
    const r = check([flow('pr-images')], { ...sctx, gh: (a) => (a[1] === 'list' ? [{ ...svPr, body: 'none' }] : null), uploads: () => [] }, T25)[0];
    t('DS-1821 AC2 the needs-you item names the ticket, its PR and the reason, not only the glob',
      watchAskText(r, flow('pr-images'), 'f').includes('called for it at 2026-12-10T17:57:00.000Z: SV-1682\'s for PR #1700 (PR #1700\'s body has no _drag <file>_ cell naming them'), true);
    const reads = [];
    check([flow('pr-images')], { ...sctx, gh: (a) => { reads.push(a.slice(0, 2).join(' ')); return a[1] === 'list' ? [{ ...svPr, body: 'none' }] : null; }, uploads: () => [] }, T25);
    t('DS-1821 AC2 naming why reads each PR body from the one open-PR list, with no read per PR', reads, ['pr list']);
    // The list as the real gh reader takes it, over Node's 1 MiB default output buffer: bodies make it large.
    // The spawn stands in for spawnSync as Node runs it, cutting output past maxBuffer (1 MiB unset) with
    // ENOBUFS, so the suite starts no process (test_scope_sections.mjs keeps an L1 suite to its own).
    const filler = Array.from({ length: 400 }, (_, i) => ({ number: 2000 + i, title: `other ${i}`, headRefName: `fix/other-${i}`, body: 'x'.repeat(4096) }));
    const out = JSON.stringify([{ ...svPr, body: 'none' }, ...filler]);
    const spawn = (cmd, args, opts) => {
      const max = opts?.maxBuffer ?? 1024 * 1024;
      if (cmd !== 'gh' || args[1] !== 'list') return { status: 1, stdout: '' };
      return out.length > max ? { status: null, stdout: out.slice(0, max), error: Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' }) } : { status: 0, stdout: out };
    };
    t('DS-1821 AC2 the list the reader is given is over 1 MiB', out.length > 1024 * 1024, true);
    t('DS-1821 AC2 Node\'s default buffer would cut it off', spawn('gh', ['pr', 'list'], {}).status, null);
    const big = check([flow('pr-images')], { ...sctx, gh: (a) => ghJson(a, spawn), uploads: () => [] }, T25)[0];
    t('DS-1821 AC2 an open-PR list with bodies over 1 MiB is still read, not left unread',
      [big.state, big.calls?.map((c) => `${c.key} #${c.pr}: ${c.why}`)], ['never', ['SV-1682 #1700: PR #1700\'s body has no _drag <file>_ cell naming them, so the uploader has nowhere to place them']]);
  }
  // DS-1821 AC2, no PR: a ticket a queue holds live with no PR recorded, and none open, is named with why.
  {
    const noPr = (fields) => {
      queue(join(SQ, 'queue.json'), sv({ state: 'parked', ...fields }));
      return check([flow('pr-images')], { ...sctx, gh: (a) => (a[1] === 'list' ? [] : null), uploads: () => [] }, T25)[0];
    };
    const r = noPr({});
    t('DS-1821 AC2 a parked ticket with no PR is owed, named with no PR and why',
      [r.state, r.calls?.map((c) => [c.key, c.pr ?? null, c.why])], ['never', [['SV-1682', null, 'it is parked and no PR is open for it, so there is nowhere to upload them']]]);
    t('DS-1821 AC2 its needs-you item names the ticket, that it has no PR, and why',
      watchAskText(r, flow('pr-images'), 'f').includes('SV-1682\'s with no PR (it is parked and no PR is open for it, so there is nowhere to upload them)'), true);
    t('DS-1821 AC2 a running worker with no PR yet is named as still running',
      noPr({ state: 'running' }).calls?.[0]?.why, 'its worker is still running and no PR is open for it, so there is nowhere to upload them');
    t('DS-1821 AC2 a ticket whose recorded PR is no longer open owes nothing, its PR merged or closed', noPr({ draft_pr: 1700 }).state, 'n/a');
    // Done by another ticket's PR, as pass/parks.mjs doneByFields records it (both PR fields cleared): no
    // PR will open for it, so it owes nothing however old its shots are.
    const doneBy = noPr({ state: 'done', result: { pr: null, summary: 'done by PR #1699, not its own' }, draft_pr: null, merged_at: '2026-12-10T18:30:00Z', done_by: { pr: 1699, why: 'its title names SV-1682' } });
    t('DS-1821 a ticket done by another ticket\'s PR owes no screenshots and is named in no ask', [doneBy.state, doneBy.calls ?? null], ['n/a', null]);
    t('DS-1821 nor does one that finished with no PR at all', noPr({ state: 'done' }).state, 'n/a');
    t('DS-1821 a failed ticket with no PR may still open one, so it is still named',
      noPr({ state: 'failed' }).calls?.[0]?.why, 'it is failed and no PR is open for it, so there is nowhere to upload them');
    // The write itself, applied to a parked ticket's record as the pass's clears step would apply it.
    const parked = { key: 'SV-1682', state: 'parked', draft_pr: 1699, park: { question: 'its PR #1699 is not its own' } };
    const written = Object.fromEntries(doneByFields(parked, 1699, { why: 'its title names SV-1682', at: '2026-12-10T18:30:00Z' }, 'said').map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
    t('DS-1821 the done-by write leaves the ticket done with no PR', [written.state, written.draft_pr, 'images_uploaded' in written], ['done', 'null', false]);
    t('DS-1821 and a ticket so written owes no screenshots', noPr({ state: written.state, draft_pr: null, done_by: JSON.parse(written.done_by) }).state, 'n/a');
    queue(join(SQ, 'queue.json'), {});
    queue(join(SQ, 'queue.archive.json'), sv({ state: 'parked' }));
    t('DS-1821 AC2 nor does one only the archive holds',
      check([flow('pr-images')], { ...sctx, gh: (a) => (a[1] === 'list' ? [] : null), uploads: () => [] }, T25)[0].state, 'n/a');
    queue(join(SQ, 'queue.archive.json'), {});
  }
  queue(join(SQ, 'queue.json'), {});
  rmSync(SQ, { recursive: true });

  // AC3: the ask names why the flow was due; a broken row with no due condition raises nothing.
  const asked = await raisedBy('pr-images', T25);
  t('DS-1592 AC3 the ask names the call that made it due', [asked.length, asked[0]?.includes('It was due because <state>/images/*/* not yet uploaded called for it at 2026-12-10T17:57:00.000Z: SV-1682\'s for PR #1700 (no queue holds SV-1682, so no pass uploads them), but it was called for')], [1, true]);
  t('DS-1592 AC3 a flow owed under its config names those conditions', check([flow('supervisor-pass')], dctx, T0 + 3 * H)[0].due, 'batches-run-by is supervisor, supervisor.json\'s idle is unset');
  t('DS-1592 AC3 a flow owed everywhere says so', check([flow('update-check')], dctx, T0)[0].due, 'desk promises it on every machine');
  const W = join(D, 'watch-no-due'), none = [];
  mkdirSync(W, { recursive: true });
  const bare = { id: 'x-flow', what: 'x-flow', window: '1h', ticket: null, state: 'late', last: '2026-12-11T10:00:00.000Z', age: 7 * H, why: null };
  await watchTick(W, { flows: [row('x-flow', { kind: 'file', path: '<state>/x.json' })], rows: () => [bare], addFindings: (es) => none.push(...es), ask: (text) => { none.push(text); return 1; }, unask: () => {}, filedAs: () => null, comment: async () => ({ ok: true }) }, { now: T0 });
  t('DS-1592 AC3 no due condition means no ask and no finding', [none, Object.keys(readWatch(W).open)], [[], []]);
  t('DS-1592 a repeating file trigger or an uploaded log trigger is malformed', [rowErrors(row('x', { kind: 'file', path: 'p' }, '1h', { trigger: { kind: 'file', path: 'q', repeats: true } })), rowErrors(row('x', { kind: 'file', path: 'p' }, '1h', { trigger: { kind: 'log', path: 'q', pattern: 'y', uploaded: true } }))],
    [['x: only a log trigger repeats'], ['x: only a file trigger is uploaded']]);
}

// DS-1614: the notification flow read over a supervisor.log of a busy repo's shape (report headers
// `== <ISO>`, its lines untimed), and a flow whose covering ticket is done.
{
  const AP = join(S, 'ds1614'), N = join(AP, 'acme__widgets');
  mkdirSync(N, { recursive: true });
  const nflow = [flow('notification')];
  const nctx = { ...ctx, dirs: { ...dirs, state: N, autopilot: AP }, row: (id) => (id === 'batches-run-by' ? 'supervisor' : null) };
  const T = Date.parse('2026-12-12T15:13:00Z');
  const pass = (ms, body) => `== ${new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')} pass: exit 0 (ok); approvals passed on: none\n${body}\n`;
  const sent = pass(Date.parse('2026-12-12T09:00:04Z'), 'desk-q audit: studia-web clean\nnotification: sent for digest:2026-12-12T09:00');
  // A pass every 6 seconds after it, each about 1KB, past 3MB in all.
  const idle = `why idle: 16 eligible ticket(s) spawned nothing — the machine budget: ${'x'.repeat(900)}\ndesk-q audit: studia-web clean`;
  const after = Array.from({ length: 3200 }, (_, i) => pass(Date.parse('2026-12-12T09:01:00Z') + i * 6000, idle)).join('');
  const LOG = join(N, 'supervisor.log');
  writeFileSync(LOG, sent + after);
  const big = check(nflow, nctx, T)[0];
  t('DS-1614 AC1/AC3 a notification line inside its window, its log past 2MB since, is working, dated by its header', [readFileSync(LOG).length > 3 * 1024 * 1024, big.state, big.last], [true, 'ok', '2026-12-12T09:00:04.000Z']);
  writeFileSync(`${LOG}.1`, sent);
  writeFileSync(LOG, after);
  const rotated = check(nflow, nctx, T)[0];
  t('DS-1614 AC1 a notification line in the copy rotation moved aside is read too', [rotated.state, rotated.last], ['ok', '2026-12-12T09:00:04.000Z']);
  rmSync(`${LOG}.1`);
  t('DS-1614 a log with no notification line is still never', check(nflow, nctx, T)[0].state, 'never');

  // The digest is machine-wide, so another repo's tick can send it while this repo's log says it was not sent.
  const O = join(AP, 'acme__other');
  mkdirSync(join(O, 'batches', 'b1'), { recursive: true });
  writeFileSync(LOG, pass(Date.parse('2026-12-12T09:00:05Z'), 'notification: not sent, the last one already named digest:2026-12-12T09:00'));
  t('DS-1688 a not-sent line alone is no sign the notification went out', check(nflow, nctx, T)[0].state, 'never');
  writeFileSync(join(O, 'supervisor.log'), sent);
  const shared = check(nflow, nctx, T)[0];
  t('DS-1688 AC2/AC4 two repos sharing one digest: the other repo\'s sent line keeps the flow working', [shared.state, shared.last], ['ok', '2026-12-12T09:00:04.000Z']);
  rmSync(join(O, 'supervisor.log'));
  writeFileSync(join(O, 'batches', 'b1', 'supervisor.log'), sent);
  t('DS-1688 a sent line in another repo\'s named batch log counts too', check(nflow, nctx, T)[0].state, 'ok');
  rmSync(O, { recursive: true });

  // AC2: a covering ticket read done covers nothing.
  const cov = row('cov', { kind: 'file', path: '<state>/nope.json' }, '1h', { ticket: 'DS-1462' });
  const fine = row('fine', { kind: 'file', path: '<state>/beat.json' }, '1h', { ticket: 'DS-1463' });
  const looked = [];
  const doneCtx = (v) => ({ ...ctx, ticketDone: (k) => { looked.push(k); return v; } });
  const [gone, okRow] = check([cov, fine], doneCtx(true));
  t('DS-1614 AC2 a broken flow whose ticket is done is uncovered, naming the ticket', [gone.state, gone.ticket, gone.ticket_done], ['never', null, 'DS-1462']);
  t('DS-1614 AC2 only a broken flow\'s ticket is looked up', [looked, okRow.ticket], [['DS-1462'], 'DS-1463']);
  t('DS-1614 AC2 it gets a finding', findingsFor([gone], [cov], '2026-12-12T15:13:00Z').map((f) => f.id), ['promise-cov-never']);
  const said = watchAskText(gone, cov, 'promise-cov-x');
  t('DS-1614 AC2 its item does not call the ticket open, and says it broke again', [said.includes('is open for it'), said.includes('DS-1462, which covered it, is done, so it has broken again. Serious desk finding promise-cov-x')], [false, true]);
  t('DS-1614 AC2 the report says the ticket is done', reportLines([gone]).find((l) => l.startsWith('cov')).includes('BROKEN (DS-1462 is done)'), true);
  t('DS-1614 AC2 a ticket open, or unread, still covers it', [check([cov], doneCtx(false))[0].ticket, check([cov], doneCtx(null))[0].ticket, check([cov], ctx)[0].ticket], ['DS-1462', 'DS-1462', 'DS-1462']);
  // Only a repo whose §3 desk-file-findings is yes files the finding, and the item says which.
  const NOT_FILED = (v) => `records it, but nothing files it by itself, as config §3 desk-file-findings is "${v}".`;
  t('DS-2001 AC3 the item says a finding that is not filed is not, naming the row', ['no', 'ask', undefined].map((v) => watchAskText(gone, cov, 'f', v).includes(NOT_FILED(v ?? 'no'))), [true, true, true]);
  t('DS-2001 AC3 and at yes that it is recorded for filing', [watchAskText(gone, cov, 'f', 'yes').includes('Serious desk finding f records it for filing.'), watchAskText(gone, cov, 'f', 'yes').includes('desk-file-findings')], [true, false]);
  {
    const { liveWatchDeps } = await import('../desk/bin/promises.mjs');
    const { readAsks } = await import('../desk/bin/asks.mjs');
    const raised = [];
    for (const v of ['no', 'yes']) {
      const d = join(N, `filing-${v}`);
      mkdirSync(d);
      const live = await liveWatchDeps({ repoStateOf: (x) => x, permission: (k) => (k === 'desk-file-findings' ? v : 'no') }, d);
      await watchTick(d, { ...live, machineDir: null, flows: [cov], rows: () => [gone] }, { now: T });
      raised.push(readAsks(d)[0]?.text.includes(NOT_FILED('no')));
    }
    t('DS-2001 AC3 the hourly check reads the repo\'s own row for it', raised, [true, false]);
    // A machine-wide flow repo a raised, its ticket now done, and repo b checking: the finding goes to a's log.
    const a = join(N, 'acme__a'), b = join(N, 'acme__b');
    const { filing } = await liveWatchDeps({ repoStateOf: (x) => x, permission: () => 'yes', repoPermission: (slug) => (slug === 'acme__a' ? 'no' : 'yes') }, b);
    const plan = watchPlan([gone], [cov], { open: { cov: { since: '2026-12-12T07:20:00.000Z', finding: null, ask: 1, dir: a } }, recovered: [], unclear: [], held: [] }, new Date(T).toISOString(), b, T, filing);
    t('DS-2001 AC3 the item names the row of the repo whose log holds the finding', [plan.findings.map((x) => x.dir === a), plan.raise.map((x) => x.text.includes(NOT_FILED('no')))], [[true], [true]]);
  }

  // AC2: a flow raised while its ticket covered it gets its finding, and its item retold, once the ticket is done.
  const W = join(N, 'watch');
  mkdirSync(W);
  const asks = new Map(), findings = [];
  let nextAsk = 1, rows = check([cov], doneCtx(false));
  const deps = { flows: [cov], rows: () => rows, addFindings: (es) => findings.push(...es), ask: (text) => { const id = nextAsk++; asks.set(id, text); return id; },
    unask: (id) => asks.delete(id), filedAs: () => null, comment: async () => ({ ok: true }) };
  const T0 = Date.parse('2026-12-12T07:20:00Z'), H = 3600_000;
  await watchTick(W, deps, { now: T0 });
  t('DS-1614 raised while covered: an item naming the open ticket, no finding', [[...asks.values()].map((x) => x.includes('DS-1462 is open for it already')), findings.length], [[true], 0]);
  rows = check([cov], doneCtx(true));
  const w = await watchTick(W, deps, { now: T0 + H });
  const F = 'promise-cov-raised-2026-12-12T072000000Z';
  t('DS-1614 AC2 once the ticket is done, the open flow\'s finding is queued', [findings.map((f) => f.id), readWatch(W).open.cov.finding], [[F], F]);
  t('DS-1614 AC2 its one item is retold, the old one removed', [[...asks.keys()], [...asks.values()].map((x) => x.includes('which covered it, is done') && x.includes(F))], [[2], [true]]);
  t('DS-1614 AC2 the check logs it', w.lines, [`promises: cov still stopped: needs-you item 2, serious finding ${F}`]);
  await watchTick(W, deps, { now: T0 + 2 * H });
  t('DS-1614 AC2 an hour on, nothing is added again', [asks.size, findings.length], [1, 1]);
}

// DS-1616: SV-5376's capture of 9 shots, 6 uploaded, whose PR merged after it was taken.
{
  const { createHash } = await import('node:crypto');
  const D = join(S, '1616'), st = join(D, 'state'), dir = join(st, 'images', 'SV-5376');
  mkdirSync(dir, { recursive: true });
  const names = ['375-before-1', '375-after-1', '375-before-2', '375-after-2', '375-before-3', '375-after-3', '375-before-4', '375-after-4', '1440-after-1'];
  const left = ['375-after-1', '375-after-4', '375-before-4'];
  const shots = names.map((n) => { const p = join(dir, `${n}.png`); writeFileSync(p, `png ${n}`); utimesSync(p, ...at('2026-12-09T17:38:00Z')); return p; });
  const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
  const tagged = shots.filter((p) => !left.some((n) => p.endsWith(`/${n}.png`)));
  const tags = (skipped = {}) => writeFileSync(join(st, 'images', 'SV-5376.tags.json'), JSON.stringify({ files: {}, shas: Object.fromEntries(tagged.map((p, i) => [sha(p), `https://github.com/user-attachments/assets/${i}`])), throttle: null, skipped }));
  tags();
  const T = Date.parse('2026-12-12T16:13:00Z');
  const cfg = { 'batches-run-by': 'supervisor' };
  let prs = [], calls = 0, watches = 0;
  const gh = (args) => { calls += 1; return args[0] === 'pr' && args[1] === 'list' && args.includes('open') && prs ? prs.filter((p) => p.state === 'OPEN') : null; };
  const dctx = { dirs: { state: st }, platform: 'linux', wsl: false, ghRepo: 'o/r', gh: (a) => gh(a), row: (id) => cfg[id] ?? null, machine: () => null, perm: () => 'yes', lever: () => false };
  const one = () => check([flow('pr-images')], dctx, T)[0];
  const raised = async () => {
    const W = join(D, `watch-${watches++}`), asks = [];
    mkdirSync(W, { recursive: true });
    await watchTick(W, { flows: [flow('pr-images')], rows: () => [one()], addFindings: () => {}, ask: (text) => { asks.push(text); return asks.length; }, unask: () => {}, filedAs: () => null, comment: async () => ({ ok: true }) }, { now: T });
    return asks;
  };
  const pr = (fields) => ({ number: 4354, title: 'fix(evidence): SV-5376 the mobile header', headRefName: 'fix/SV-5376-mobile-header', ...fields });
  const merged = pr({ state: 'MERGED', mergedAt: '2026-12-09T20:00:00Z', closedAt: '2026-12-09T20:00:00Z' });

  prs = [merged];
  const moot = one();
  t('DS-1616 AC1 3 shots left after the ticket\'s PR merged are not due', [moot.state, /merged or closed/.test(moot.why)], ['n/a', true]);
  t('DS-1616 AC1 and raise no ask', await raised(), []);
  prs = [pr({ state: 'CLOSED', mergedAt: null, closedAt: '2026-12-10T09:00:00Z' })];
  t('DS-1616 AC1 nor after it closed unmerged', one().state, 'n/a');
  prs = [pr({ state: 'OPEN', closedAt: null, mergedAt: null })];
  t('DS-1616 AC1 while its PR is open they are owed (negative control)', one().state, 'never');
  t('DS-1616 AC1 and raise the ask', (await raised()).length, 1);
  prs = [merged, pr({ number: 4400, state: 'OPEN', closedAt: null, mergedAt: null })];
  t('DS-1616 AC1 a merged PR beside an open one of the same ticket leaves them owed', one().state, 'never');
  prs = [pr({ state: 'MERGED', mergedAt: '2026-12-09T12:00:00Z', closedAt: '2026-12-09T12:00:00Z' })];
  t('DS-1760 AC2 shots taken after the PR merged, with no PR open, are not due', one().state, 'n/a');
  prs = [{ ...merged, state: 'OPEN', mergedAt: null, closedAt: null, title: 'fix: SV-53760 another ticket', headRefName: 'fix/SV-53760-other' }];
  t('DS-1760 AC2 an open PR of another ticket makes nothing due', one().state, 'n/a');
  prs = null;
  t('DS-1616 AC1 GitHub not answering is unread, not due', [one().state, one().why], ['unread', 'GitHub did not answer for the PRs in o/r']);

  // AC2: the upload recorded the 3 it left out as skipped, so with no PR read at all they owe nothing.
  prs = [];
  tags(Object.fromEntries(left.map((n) => [`${n}.png`, { sha256: sha(join(dir, `${n}.png`)), reason: 'no cell in the PR body names it', at: '2026-12-09T18:00:00Z' }])));
  calls = 0;
  t('DS-1616 AC2 shots the upload recorded as skipped are not due', [one().state, calls], ['n/a', 0]);
  t('DS-1616 AC2 and raise no ask', await raised(), []);
  tags({ '375-after-1.png': { sha256: 'another file', reason: 'no cell in the PR body names it' } });
  prs = [pr({ state: 'OPEN', closedAt: null, mergedAt: null })];
  t('DS-1616 AC2 a skipped record of other bytes leaves the shot owed', one().state, 'never');

  // AC1: an issue-<n> ticket's PR names it as #<n>.
  const idir = join(st, 'images', 'issue-12');
  mkdirSync(idir, { recursive: true });
  writeFileSync(join(idir, '375-after-1.png'), 'png issue');
  utimesSync(join(idir, '375-after-1.png'), ...at('2026-12-09T17:38:00Z'));
  const issuePr = (title) => ({ number: 4360, title, headRefName: 'fix/flaky-header', state: 'MERGED', mergedAt: '2026-12-09T20:00:00Z', closedAt: '2026-12-09T20:00:00Z' });
  prs = [merged, issuePr('fix(evidence): #12 the flaky header')];
  t('DS-1616 AC1 an issue ticket\'s merged PR titled #<n> settles its leftovers', one().state, 'n/a');
  const openIssuePr = (title) => ({ ...issuePr(title), state: 'OPEN', mergedAt: null, closedAt: null });
  prs = [merged, openIssuePr('fix(evidence): #12 the flaky header')];
  t('DS-1760 AC2 an open PR titled #<n> keeps an issue ticket\'s shots owed', one().state, 'never');
  prs = [merged, openIssuePr('fix(evidence): #120 another issue')];
  t('DS-1760 AC2 an open PR naming #<n0> does not', one().state, 'n/a');
}

// DS-1760: five merged tickets' screenshots, whose PRs are older than any recent-PR window and whose
// tickets no queue holds, are cleared by the pass and never make the check fire.
{
  const D = join(S, '1760'), st = join(D, 'state'), imgs = join(st, 'images');
  const gone = ['DS-1453', 'DS-1456', 'DS-1493', 'DS-1498', 'DS-1562'];
  for (const k of gone) {
    mkdirSync(join(imgs, k), { recursive: true });
    writeFileSync(join(imgs, k, 'after.png'), `png ${k}`);
    utimesSync(join(imgs, k, 'after.png'), ...at('2026-12-11T02:44:00Z'));
  }
  for (const k of ['DS-1453', 'DS-1456', 'DS-1493', 'DS-1562']) writeFileSync(join(imgs, `${k}.tags.json`), JSON.stringify({ files: {}, shas: {}, throttle: null, skipped: {} }));
  writeFileSync(join(imgs, 'DS-1453.upload.log'), 'done\n');
  // Live tickets beside them: one with an open PR, one running with none yet, one done whose PR is open.
  for (const k of ['DS-1800', 'DS-1801', 'DS-1802']) {
    mkdirSync(join(imgs, k), { recursive: true });
    writeFileSync(join(imgs, k, 'after.png'), `png ${k}`);
    utimesSync(join(imgs, k, 'after.png'), ...at('2026-12-11T02:44:00Z'));
  }
  const open = [{ number: 2790, title: 'fix(x): DS-1800 one', headRefName: 'fix/DS-1800-one', state: 'OPEN' }, { number: 2791, title: 'fix(x): DS-1802 two', headRefName: 'fix/DS-1802-two', state: 'OPEN' }];
  const tickets = [{ key: 'DS-1801', state: 'running' }, { key: 'DS-1802', state: 'done', result: { pr: 2791 } }, { key: 'DS-1562', state: 'done', result: { pr: 2535 } }];
  const T = Date.parse('2026-12-18T10:51:00Z');
  const cfg = { 'batches-run-by': 'supervisor' };
  let prs = [];
  const dctx = { dirs: { state: st }, platform: 'linux', wsl: false, ghRepo: 'o/r', gh: (a) => (a.includes('open') ? prs : null), row: (id) => cfg[id] ?? null, machine: () => null, perm: () => 'yes', lever: () => false };
  const one = () => check([flow('pr-images')], dctx, T)[0];

  t('DS-1760 AC2 shots of tickets no open PR names are not due', one().state, 'n/a');
  prs = [{ number: 2799, title: 'fix(x): DS-1900 other', headRefName: 'fix/DS-1900-other', state: 'OPEN' }];
  t('DS-1760 AC2 open PRs of other tickets leave them not due', one().state, 'n/a');
  prs = open;
  t('DS-1760 AC2 an open PR naming a ticket makes its shots due', one().state, 'never');
  prs = [];

  const entries = imageEntries(imgs);
  t('DS-1760 a ticket\'s folder, tags file and upload log are one entry', entries.find((e) => e.key === 'DS-1453')?.paths.map((p) => basename(p)).sort(), ['DS-1453', 'DS-1453.tags.json', 'DS-1453.upload.log']);
  t('DS-1760 an unread queue removes nothing', decideImageSweep({ entries, openPrs: open, tickets, unread: true }), []);
  t('DS-1760 an unread PR list removes nothing', decideImageSweep({ entries, openPrs: null, tickets, unread: false }), []);
  const stale = decideImageSweep({ entries, openPrs: open, tickets, unread: false });
  t('DS-1760 AC1 the five finished tickets are cleared, the live three kept', stale.map((s) => s.key).sort(), gone);
  t('DS-1760 AC1 each names why', [stale.find((s) => s.key === 'DS-1453').why, stale.find((s) => s.key === 'DS-1562').why],
    ['no queue holds it and no open PR names it', 'it is done and no open PR names it (#2535 merged or closed)']);
  // A parked or failed ticket goes once its PR merged or closed, and stays while it has none yet.
  const held = ['DS-1803', 'DS-1804', 'DS-1805', 'DS-1806'].map((key) => ({ key, paths: [join(imgs, key)] }));
  const heldRecs = [{ key: 'DS-1803', state: 'parked', result: { pr: 2600 } }, { key: 'DS-1804', state: 'failed', draft_pr: 2601 }, { key: 'DS-1805', state: 'failed' }, { key: 'DS-1806', state: 'triaged', result: { pr: 2602 } }];
  t('DS-1760 AC1 a parked or failed ticket whose PR merged or closed is cleared, one with no PR or under way kept',
    decideImageSweep({ entries: held, openPrs: open, tickets: heldRecs, unread: false }).map((s) => [s.key, s.why]),
    [['DS-1803', 'it is parked and no open PR names it (#2600 merged or closed)'], ['DS-1804', 'it is failed and no open PR names it (#2601 merged or closed)']]);
  // The pass's step: its own queue holds DS-1801 and DS-1562; another batch's queue holds DS-1802.
  const qOther = join(D, 'other-queue.json');
  writeFileSync(qOther, JSON.stringify({ tickets: { 'DS-1802': tickets[1] } }));
  const own = [tickets[0], tickets[2]];
  const live = open;
  let liveReads = 0;
  const lists = (kept) => ({ open: () => ({ prs: kept }), openConfirmed: (pick) => { const got = pick({ prs: kept }); if (got.length) return got; liveReads += 1; return pick({ prs: live }); } });
  // Every recorded PR reads merged or closed, and the machine's upload queue is empty, unless a case says otherwise.
  const step = (o) => imageSweepStep({ dir: imgs, tickets: own, others: [{ queue: qOther }], isOpen: () => false, uploads: () => [], ...o });
  writeFileSync(join(D, 'unreadable.json'), '{');
  t('DS-1760 an unreadable other queue removes nothing', [step({ others: [{ queue: qOther }, { queue: join(D, 'unreadable.json') }], lists: lists(open) }), readdirSync(imgs).length], [[], 13]);
  t('DS-1760 GitHub not answering removes nothing', step({ lists: { open: () => { throw new Error('gh down'); } } }), []);
  // The pass's open list can predate a PR a worker opened during the pass, so a recorded PR that still
  // reads open, or an upload the machine's queue still holds, keeps the shots.
  t('DS-1760 an upload still queued keeps its shots', step({ lists: lists(open), uploads: () => gone.map((key) => ({ key })) }), []);
  t('DS-1760 a recorded PR the open list misses but that reads open keeps its shots',
    step({ lists: lists(open), isOpen: (n) => n === 2535, uploads: () => gone.filter((k) => k !== 'DS-1562').map((key) => ({ key })) }), []);
  t('DS-1760 an unreadable upload queue removes nothing', step({ lists: lists(open), uploads: () => { throw new Error('unreadable'); } }), []);
  t('DS-1760 nothing is removed until here', readdirSync(imgs).length, 13);
  // The kept open list predates DS-1800's PR: the live read finds it, so only the five go.
  liveReads = 0;
  const lines = step({ lists: lists(open.slice(1)) });
  t('DS-1760 a PR the kept list misses is read live, once, and keeps its shots', [lines.some((l) => l.startsWith('DS-1800')), liveReads], [false, 1]);
  t('DS-1760 AC1 one line a ticket', lines.length, 5);
  t('DS-1760 AC1 the line names the ticket and why', lines.includes('DS-1562 screenshots removed, as it is done and no open PR names it (#2535 merged or closed)'), true);
  t('DS-1760 AC1 their folders and side files are gone', readdirSync(imgs).sort(), ['DS-1800', 'DS-1801', 'DS-1802']);
  t('DS-1760 AC3 after the pass the check stays quiet', one().state, 'n/a');
  t('DS-1760 AC3 a second pass finds nothing to clear', step({ lists: lists(open) }), []);
}

// DS-1647: a flow that needs a spawn, while a machine worker cap set by hand leaves no slot, reads that
// cap as its cause, not a stopped flow.
{
  const st = join(S, '1647', 'state');
  mkdirSync(st, { recursive: true });
  writeFileSync(join(st, 'supervisor.log'), '== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b\n');
  const words = 'the machine\'s worker cap (autopilot-concurrency) is 1 / 1, set by hand: "override: set by hand with desk-env machine set"';
  const prStates = {};
  const cctx = (spawnHeld) => ({ dirs: { state: st }, platform: 'linux', wsl: false, ghRepo: 'o/r', gh: (args) => (args[0] === 'pr' && args[1] === 'view' ? (prStates[args[2]] ? { state: prStates[args[2]] } : null) : []),
    row: (id) => (id === 'batches-run-by' ? 'supervisor' : null), machine: () => null, perm: () => 'yes', lever: () => false, spawnHeld });
  const at = Date.parse('2026-12-12T23:54:00Z');
  const row = (spawnHeld, id = 'handoff-spawn') => check([flow(id)], cctx(spawnHeld), at)[0];
  // The cap's hold as the pass records it for each batch ('' the standing one), read as liveContext reads it.
  const atCap = (...tickets) => ({ cause: 'machine', scope: 'machine', detail: 'machine budget: 1 of the machine\'s 1 worker(s) running across every repo: the machine is at its cap, so nothing starts this pass', tickets });
  const asked = [];
  const holds = (byBatch) => (b, key) => { asked.push([b, key]); return handCapRefused(byBatch[b ?? ''], key, { value: '1 / 1', why: 'override: set by hand with desk-env machine set' }); };
  const log = (batch, text) => { const dir = batch ? join(st, 'batches', batch) : st; mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'supervisor.log'), text); };
  const quiet = '== 2026-12-11T20:50:00Z pass: exit 0\n';
  t('DS-1647 a handed-off worker not spawned for 3h with no cap held is a stopped flow', row(() => null).state, 'never');
  const held = row(holds({ '': atCap('DS-1') }));
  t('DS-1647 while a cap set by hand refuses its ticket a slot it is n/a, naming the cap, and owes nothing', [held.state, held.why.startsWith(`${words}, so nothing has started for it: called for 3h ago`), held.due], ['n/a', true, undefined]);
  t('DS-1647 the hold read is the standing batch\'s, whose log holds the call, for the call\'s ticket', asked, [[null, 'DS-1']]);
  t('DS-1647 every flow that needs a spawn names the ticket each call is for', FLOWS.filter((f) => f.spawns).map((f) => [f.id, f.spawns, f.trigger.pattern.includes('(?<key>')]),
    [['handoff-spawn', true, true], ['worker-resume', true, true], ['capture-try', true, true], ['fix-try', true, true]]);
  t('DS-1647 one that does not is malformed', rowErrors({ ...flow('handoff-spawn'), trigger: { kind: 'log', path: 'p', pattern: 'handed off' } }), ['handoff-spawn: a flow that spawns needs a log trigger naming each call\'s ticket, (?<key>...)']);
  const keysOf = (id, line) => [...line.matchAll(new RegExp(flow(id).trigger.pattern, 'g'))].map((m) => m.groups.key);
  t('DS-1647 each call on a joined line names its own ticket', [
    keysOf('handoff-spawn', 'advanced: DS-1 → 7/9 | DS-1 handed off at the end of Stage 6: queued for a fresh session from Stage 7 | DS-2 handed off partway through Stage 3 on context (81% used; handoff-threshold 80): queued for a fresh session from Stage 3'),
    keysOf('worker-resume', 'advanced: DS-1 killed before it finished (exit 137): queued to resume | DS-2 stopped for a planned reboot (asked at 10:00): queued to resume in its own session after the restart'),
    keysOf('capture-try', 'capture try: DS-3 requeued for PR #12 — 1 screenshot(s) not taken: after.png'),
    keysOf('fix-try', 'advanced: fix try 2 of 6 (escalated: rebuild on the base): DS-4 sent for PR #12 — the red check "tests"')], [['DS-1', 'DS-2'], ['DS-1', 'DS-2'], ['DS-3'], ['DS-4']]);
  // The machine cap never gates a cloud start or a send to a live cloud session, so a
  // hold that refused other tickets a slot, and not this call's, leaves the flow broken.
  t('DS-1647 a hold at the cap that does not name the call\'s ticket leaves it broken', [row(holds({ '': atCap('DS-9') })).state, row(holds({ '': atCap() })).state, row(holds({ '': { cause: 'machine', scope: 'machine', detail: 'the machine is at its cap' } })).state], ['never', 'never', 'never']);
  t('DS-1647 nor does a hold that is not the cap, though it names the ticket', row(holds({ '': { cause: 'test-lock', tickets: ['DS-1'] } })).state, 'never');
  // Two calls on one line: the cap accounts for the flow only where it refused both.
  log(null, '== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b | DS-2 handed off at Stage 6: queued for a fresh session from Stage 7\n');
  t('DS-1647 a call the cap did not refuse beside one it did is a flow that stopped', [row(holds({ '': atCap('DS-1') })).state, row(holds({ '': atCap('DS-1', 'DS-2') })).state], ['never', 'n/a']);
  // ... and a cap hold in one batch does not excuse a flow another batch owes.
  log(null, quiet);
  log('b2', '== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b\n');
  t('DS-1647 a cap that held only another batch leaves the owing batch\'s flow broken', row(holds({ b1: atCap('DS-1'), '': atCap('DS-1') })).state, 'never');
  t('DS-1647 a cap that held the owing batch reads n/a', row(holds({ b2: atCap('DS-1') })).state, 'n/a');
  log(null, '== 2026-12-12T19:50:00Z pass: exit 0\nadvanced: DS-7 handed off at Stage 4: queued for a fresh session from Stage 4b\n');
  t('DS-1647 an older call another batch still owes keeps it broken, whatever the cap held in the newest call\'s', row(holds({ b2: atCap('DS-1') })).state, 'never');
  t('DS-1647 until the cap refused that one too, in its own batch', row(holds({ b2: atCap('DS-1'), '': atCap('DS-7') })).state, 'n/a');
  log(null, quiet); log('b2', quiet);

  // A per-PR flow is excused by the batch of the call that keeps it broken, never by
  // the batch of a newer call that settled.
  const fixCall = (key, pr) => `fix try 1 of 6: ${key} requeued for PR #${pr} — review not clean: 1 P0\n`;
  log('a', `== 2026-12-12T21:00:00Z pass: exit 0\n${fixCall('DS-10', 10)}`);
  log('b', `== 2026-12-12T20:00:00Z pass: exit 0\n${fixCall('DS-20', 20)}`);
  Object.assign(prStates, { 10: 'MERGED', 20: 'OPEN' });
  asked.length = 0;
  const f1 = row(holds({ a: atCap('DS-10', 'DS-20') }), 'fix-try');
  t('DS-1647 a newer call whose PR merged, in a batch the cap held, does not excuse the open call another batch owes', [f1.state, /^called for 4h ago/.test(f1.why), asked], ['never', true, [['b', 'DS-20']]]);
  t('DS-1647 thecap that refused the open call\'s own ticket, in its own batch, does', row(holds({ b: atCap('DS-20') }), 'fix-try').state, 'n/a');
  log('a', `== 2026-12-12T21:00:00Z pass: exit 0\n${fixCall('DS-10', 10)}== 2026-12-12T21:03:00Z pass: exit 0\ndone: DS-10: its fix try 1 of 6 on PR #10 was not spawned, head moved: the try is finished and the ticket done on its PR again\n`);
  prStates[10] = 'OPEN';
  t('DS-1647 nor does a newer call the pass ended with no worker', row(holds({ a: atCap('DS-10', 'DS-20') }), 'fix-try').state, 'never');
  // Two open calls: the cap accounts for the flow only where it refused each in its own batch.
  log('a', `== 2026-12-12T21:00:00Z pass: exit 0\n${fixCall('DS-10', 10)}`);
  const two = row(holds({ a: atCap('DS-10') }), 'fix-try');
  t('DS-1647 an open call the cap refused does not hide an older open one it did not, which the row is timed by', [two.state, /^called for 4h ago/.test(two.why)], ['never', true]);
  const both = row(holds({ a: atCap('DS-10'), b: atCap('DS-20') }), 'fix-try');
  t('DS-1647 both refused, each in its own batch, reads n/a from the newest', [both.state, both.why.startsWith(`${words}, so nothing has started for it: called for 3h ago`), both.due], ['n/a', true, undefined]);
  // A fix try sent to its ticket's live cloud session takes no local slot, so the pass's hold never
  // names it, whatever the repo's location rows read: it stays broken beside tickets the cap did refuse.
  log('b', quiet);
  t('DS-1647 a try the pass refused no local slot (one sent to its live cloud session) is a stopped flow, though the cap held its batch', row(holds({ a: atCap('DS-11', 'DS-12') }), 'fix-try').state, 'never');
  t('DS-1647 thesame for a capture try', (() => { log('a', '== 2026-12-12T21:00:00Z pass: exit 0\ncapture try: DS-10 requeued for PR #10 — 1 screenshot(s) not taken: after.png\n'); return [row(holds({ a: atCap('DS-11') }), 'capture-try').state, row(holds({ a: atCap('DS-10') }), 'capture-try').state]; })(), ['never', 'n/a']);
  log('a', quiet);
  // The same owed call, with and without the flow's `spawns` mark: only the mark lets the cap excuse it.
  log(null, '== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b\n');
  // Without its `settled` (DS-1675): a pattern settling a call by its ticket is a spawning flow's only.
  const { settled: _s, settledWords: _w, ...noSettle } = flow('handoff-spawn').trigger;
  const noSpawn = { ...flow('handoff-spawn'), trigger: noSettle, spawns: false };
  t('DS-1647 a flow that needs no spawn is broken as before, whatever the cap', [check([noSpawn], cctx(() => words), at)[0].state, row(() => words).state], ['never', 'n/a']);
  log(null, quiet);

  // DS-1754: a fix try requeued while a hold set on purpose keeps it from starting reads as working:
  // the pass's report names the hold and a later pass spawns it once the hold lifts.
  const reason = 'held by orchestrator: held: release-gate re-run (desk-orchestrator); released on its live ping';
  const heldTicket = { state: 'parked', park: { kind: 'until', question: reason } };
  const usage = { cause: 'usage', scope: 'machine', detail: 'the weekly usage limit until 2026-12-17 06:00 UTC holds every spawn and resume, until it lifts' };
  const maint = { cause: 'maintenance', scope: 'machine', detail: 'the maintenance window holds every spawn' };
  t('DS-1754 a held ticket names its hold', spawnHeld({ tickets: { 'DS-1': heldTicket } }, 'DS-1', null), `DS-1 is ${reason}`);
  t('DS-1754 a usage limit or the maintenance window names itself for every ticket', [spawnHeld({ pass: { hold: usage } }, 'DS-1', null), spawnHeld({ pass: { hold: maint } }, 'DS-9', null)], [usage.detail, maint.detail]);
  t('DS-1754 the usage pace, a timed spawn hold, the memory gate and the test lock excuse nothing', [
    spawnHeld({ pass: { hold: { cause: 'usage', detail: '7-day usage ahead of pace holds every spawn' } } }, 'DS-1', null),
    spawnHeld({ pass: { hold: { cause: 'spawn-hold', detail: 'a timed spawn hold holds every spawn on this computer until 10:00' } } }, 'DS-1', null),
    spawnHeld({ pass: { hold: { cause: 'memory', numbers: { availGB: 2, minAvailGB: 4 } } } }, 'DS-1', null),
    spawnHeld({ pass: { hold: { cause: 'test-lock', tickets: ['DS-1'] } } }, 'DS-1', null)], [null, null, null, null]);
  t('DS-1754 a ticket parked on its own question is not held, and no key reads nothing', [spawnHeld({ tickets: { 'DS-1': { state: 'parked', park: { kind: 'question', question: 'which copy?' } } } }, 'DS-1', null), spawnHeld({ pass: { hold: usage } }, null, null)], [null, null]);
  t('DS-1754 the cap set by hand still names the tickets it refused, and only those', [spawnHeld({ pass: { hold: atCap('DS-1') } }, 'DS-1', { value: '1 / 1', why: 'override: set by hand with desk-env machine set' }), spawnHeld({ pass: { hold: atCap('DS-1') } }, 'DS-2', { value: '1 / 1', why: 'override: set by hand with desk-env machine set' })], [words, null]);
  // The fix-try row, read from each batch's queue as liveContext reads it.
  const queues = (byBatch) => (b, key) => spawnHeld(byBatch[b ?? ''], key, null);
  log(null, `== 2026-12-12T20:50:00Z pass: exit 0\n${fixCall('DS-30', 30)}`);
  prStates[30] = 'OPEN';
  t('DS-1754 a fix try requeued 3h ago with nothing holding it is a stopped flow', row(queues({}), 'fix-try').state, 'never');
  const tHeld = row(queues({ '': { tickets: { 'DS-30': heldTicket } } }), 'fix-try');
  t('DS-1754 while its ticket is held the fix-try promise reads as working, naming the hold, and owes nothing', [tHeld.state, tHeld.why.startsWith(`DS-30 is ${reason}, so nothing has started for it: called for 3h ago`), tHeld.due], ['n/a', true, undefined]);
  t('DS-1754 so it does while a usage limit holds every spawn', row(queues({ '': { pass: { hold: usage } } }), 'fix-try').state, 'n/a');
  t('DS-1754 a hold in another batch excuses nothing', row(queues({ b9: { tickets: { 'DS-30': heldTicket }, pass: { hold: usage } } }), 'fix-try').state, 'never');
  t('DS-1754 another ticket held leaves it broken', row(queues({ '': { tickets: { 'DS-31': heldTicket } } }), 'fix-try').state, 'never');
  log(null, `== 2026-12-12T20:50:00Z pass: exit 0\n${fixCall('DS-30', 30)}== 2026-12-12T21:00:00Z pass: exit 0\nspawned: DS-30 port=3101 db=none model=default (fix try 1 of 6 on PR #30); preflight $0.05, 11 turn(s)\n`);
  t('DS-1754 once the hold lifts and the try spawns, the row is ok', row(queues({}), 'fix-try').state, 'ok');
  log(null, quiet);

  // DS-1779: a fix try requeued while the passes after it held every spawn (a timed spawn hold, the
  // machine's worker cap) is held, naming the hold and since when; it is broken only once the passes
  // were free to start it for longer than its 2h window and did not.
  const spawnHold = 'why idle: 3 eligible ticket(s) spawned nothing — a timed spawn hold holds every spawn on this computer until 2026-12-13T01:00:00Z (2026-12-13 01:00 local); lift it sooner with: desk-env hold off\n';
  const machineBudget = 'why idle: 21 eligible ticket(s) spawned nothing — the machine budget: machine budget: 2 of the machine\'s 2 worker(s) running across every repo, 14G of the 15G memory ceiling by worker weight (this repo\'s 7G each, the flat share)\n';
  const slotWait = '  DS-30: at the front of the spawn order, held for a free local slot 4 passes in a row (the machine\'s worker cap hold the slots); it takes the next free local slot ahead of any pending resume or handoff\n';
  // Passes every 30 minutes from the call at 20:50 to 23:50, each with `body(i)` (i from 0, the call's own).
  const passes = (body) => Array.from({ length: 7 }, (_, i) => `== ${new Date(Date.parse('2026-12-12T20:50:00Z') + i * 30 * 60 * 1000).toISOString().replace('.000', '')} pass: exit 10\n${i ? '' : fixCall('DS-30', 30)}${body(i)}`).join('');
  const fixRow = (body) => { log(null, passes(body)); return row(queues({}), 'fix-try'); };
  const timed = fixRow(() => spawnHold);
  t('DS-1779 AC a requeue followed by 3h of timed spawn hold passes is held, not broken, and owes nothing', [timed.state, timed.due], ['n/a', undefined]);
  t('DS-1779 it names the hold and since when', timed.why.startsWith('the pass held it (a timed spawn hold) from 2026-12-12T20:50:00.000Z on every pass since, so nothing has started for it: called for 3h ago'), true);
  t('DS-1779 AC so is one whose ticket waited for a free local slot, or the machine budget held the pass', [fixRow(() => slotWait).state, fixRow(() => machineBudget).state], ['n/a', 'n/a']);
  t('DS-1779 the held passes name each hold they saw, in order', fixRow((i) => (i < 3 ? spawnHold : slotWait)).why.startsWith('the pass held it (a timed spawn hold, no free local slot) from'), true);
  const free = fixRow(() => '');
  t('DS-1779 AC a requeue followed by 3h of free passes with no spawn is still broken', [free.state, free.due.endsWith(' called for it at 2026-12-12T20:50:00.000Z')], ['never', true]);
  const late = fixRow((i) => (i < 5 ? spawnHold : ''));
  t('DS-1779 held, then free for less than the window, is held, saying how long it was free', [late.state, /^the pass held it \(a timed spawn hold\) from 2026-12-12T20:50:00\.000Z, and was free to start it for only 34m in all, so/.test(late.why)], ['n/a', true]);
  t('DS-1779 held once, then free for longer than the window, is broken', fixRow((i) => (i < 1 ? spawnHold : '')).state, 'never');
  t('DS-1779 a usage pace hold lets fix tries start, so it holds nothing', fixRow(() => 'why idle: 3 eligible ticket(s) spawned nothing — 7-day usage ahead of pace holds every spawn\n').state, 'never');
  t('DS-1779 a per-ticket reason holds only the tickets it names', [
    fixRow(() => 'why idle: 2 eligible ticket(s) spawned nothing — DS-31: no login could start a new session: signed out; DS-30: behind DS-1 by priority\n').state,
    fixRow(() => 'why idle: 2 eligible ticket(s) spawned nothing — DS-31, DS-30: no login could start a new session: signed out\n').state,
    fixRow(() => '  DS-31: at the front of the spawn order, held for a free local slot 1 pass in a row (DS-1 and DS-2 hold the slots)\n').state], ['never', 'n/a', 'never']);
  t('DS-1779 a hold in a pass before the call excuses nothing', (() => { log(null, `== 2026-12-12T20:20:00Z pass: exit 10\n${spawnHold}${passes(() => '')}`); return row(queues({}), 'fix-try').state; })(), 'never');
  // The finding a person reads says what was owed in words, its evidence list keeping the patterns.
  const [finding] = findingsFor([free], FLOWS, '2026-12-12T23:54:00Z');
  t('DS-1779 the finding\'s What happens reads in words, with no path or pattern', [finding.what.includes('(the pass requeued or sent a fix try for a red PR), and no fix worker spawned for it, or sent to its cloud session, in the pass log since'), /<state>|\\d/.test(finding.what)], [true, false]);
  t('DS-1779 its evidence list keeps the paths and pattern', finding.evidence[1].startsWith('<state>/supervisor.log or <state>/batches/*/supervisor.log /^spawned: '), true);
  log(null, quiet);

  // DS-1675: a handoff the pass then recorded done on its own PR owes no fresh session, and one the
  // passes after it held for a slot is held, as a fix try is.
  const handoff = (key) => `advanced: ${key} handed off at the end of Stage 6: queued for a fresh session from Stage 7\n`;
  const recorded = (key, pr, verb = 'recorded') => `PR status: ${key}'s own PR #${pr} is red on , and the ticket was triaged to resume at Stage 7: ${verb} it done on #${pr}, so its fix tries take the PR this pass\n`;
  const handoffRow = (first, body = () => '') => { log(null, Array.from({ length: 7 }, (_, i) => `== ${new Date(Date.parse('2026-12-12T20:50:00Z') + i * 30 * 60 * 1000).toISOString().replace('.000', '')} pass: exit 10\n${i ? '' : first}${body(i)}`).join('')); return row(queues({})); };
  t('DS-1675 a handoff 3h old with free passes and no spawn is still broken', handoffRow(handoff('DS-1')).state, 'never');
  const adopted = handoffRow(handoff('DS-1') + recorded('DS-1', 12));
  t('DS-1675 AC one the pass recorded done on its own PR in the same pass owes no worker, saying so', [adopted.state, adopted.why, adopted.due],
    ['n/a', 'each ticket it was called for since owes no worker: the pass recorded its ticket done on its own PR, for the PR\'s fix tries or the merge to take', undefined]);
  t('DS-1675 so does one recorded done by a later pass', handoffRow(handoff('DS-1'), (i) => (i === 2 ? recorded('DS-1', 12) : '')).state, 'n/a');
  t('DS-1675 a dry run\'s line, another ticket\'s, or one before the call settles nothing', [
    handoffRow(handoff('DS-1') + recorded('DS-1', 12, 'would record')).state,
    handoffRow(handoff('DS-1') + recorded('DS-2', 13)).state,
    handoffRow(recorded('DS-1', 12) + handoff('DS-1')).state], ['never', 'never', 'never']);
  t('DS-1675 a settled handoff beside one still owed leaves the flow broken', handoffRow(`advanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b | ${handoff('DS-2')}${recorded('DS-2', 13)}`).state, 'never');
  const slotFull = 'why idle: 25 eligible ticket(s) spawned nothing — DS-1, DS-2: every slot is taken: 1 worker(s) running against the batch\'s cap of 2\n';
  const waitSlot = '  DS-1: waiting for a slot (held by DS-9) — its Stage 7 session starts once one frees, and its 15-minute deadline runs from then\n';
  const capped = handoffRow(handoff('DS-1'), () => slotFull);
  t('DS-1675 AC a handoff the passes held at the batch\'s cap for 3h is held, naming it', [capped.state, capped.why.startsWith('the pass held it (the batch\'s worker cap) from 2026-12-12T20:50:00.000Z on every pass since')], ['n/a', true]);
  t('DS-1675 so is one whose own line waited for a slot', handoffRow(handoff('DS-1'), () => waitSlot).why.startsWith('the pass held it (no free local slot)'), true);
  t('DS-1675 a slot wait for another ticket holds nothing', handoffRow(handoff('DS-2'), () => waitSlot).state, 'never');
  t('DS-1675 a settled pattern on a ticket\'s flow must name the ticket', [
    rowErrors({ ...flow('handoff-spawn'), trigger: { ...flow('handoff-spawn').trigger, settled: 'recorded it done' } }),
    rowErrors({ ...flow('epic-close-out'), trigger: { ...flow('epic-close-out').trigger, settled: '(?<key>\\S+) done' } })],
  ['handoff-spawn', 'epic-close-out'].map((id) => [`${id}: only a log trigger that repeats, or one naming its PR, or a spawn's naming its ticket, is settled, the last two by a pattern naming the same`]));
  // DS-1751: no usable worker login, set so on purpose (a login set off, a subscription waiting at its
  // usage limit: the pass records it as `login_held`), is the hold for each flow needing a spawn whose
  // ticket it refused a new session, and is said once. A login off by accident records no hold.
  const offWhy = 'o/r: config §3b Subscription names work@example.com, which is off (claude work), so nothing new starts for o/r; it never falls back to another';
  const loginHold = (...tickets) => ({ pass: { hold: null, login_held: { why: offWhy, tickets } } });
  const loginWords = `no worker login is usable, held on purpose: ${offWhy}`;
  t('DS-1751 AC1 a login hold set on purpose names itself for each ticket it refused, and only those', [spawnHeld(loginHold('DS-1'), 'DS-1', null), spawnHeld(loginHold('DS-1'), 'DS-2', null)], [loginWords, null]);
  t('DS-1751 AC3 a pass that recorded no login hold, or one with no words, excuses nothing', [spawnHeld({ pass: { login_held: null } }, 'DS-1', null), spawnHeld({ pass: { login_held: { why: '', tickets: ['DS-1'] } } }, 'DS-1', null)], [null, null]);
  // A call for each flow needing a spawn, 27h ago in the standing batch's log (worker-resume's window is a day).
  const callLog = `== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b | DS-2 killed before it finished (exit 137): queued to resume\n${fixCall('DS-3', 33)}capture try: DS-4 requeued for PR #34 — 1 screenshot(s) not taken: after.png\n`;
  log(null, callLog);
  Object.assign(prStates, { 33: 'OPEN', 34: 'OPEN' });
  const spawnFlows = FLOWS.filter((f) => f.spawns);
  const later = Date.parse('2026-12-14T00:00:00Z');
  const rowsOf = (byBatch) => check(spawnFlows, { ...cctx(queues(byBatch)), row: (id) => (id === 'batches-run-by' ? 'supervisor' : id === 'resume-killed' ? '1' : null) }, later);
  const all = rowsOf({ '': loginHold('DS-1', 'DS-2', 'DS-3', 'DS-4') });
  t('DS-1751 AC1 with every login off on purpose, each flow needing a spawn reads n/a naming the login hold, owing nothing',
    all.map((r) => [r.id, r.state, r.why.startsWith(`${loginWords}, so nothing has started for it: called for 27h ago`), r.due]), spawnFlows.map((f) => [f.id, 'n/a', true, undefined]));
  t('DS-1751 AC1 those are handoff-spawn, worker-resume, capture-try and fix-try', spawnFlows.map((f) => f.id), ['handoff-spawn', 'worker-resume', 'capture-try', 'fix-try']);
  t('DS-1751 AC1 a call the login hold did not refuse is still a stopped flow', rowsOf({ '': loginHold('DS-1', 'DS-2', 'DS-3') }).map((r) => r.state), ['n/a', 'n/a', 'never', 'n/a']);
  t('DS-1751 AC3 with no login hold recorded (signed out, another account, a failed check), each reads as before: stopped', rowsOf({ '': { pass: { hold: null, login_held: null } } }).map((r) => r.state), ['never', 'never', 'never', 'never']);
  // AC2: the report names the hold once, with the flows it excuses; each row points at it.
  const report = reportLines(all);
  t('DS-1751 AC2 the report says the login hold once, naming every flow it excuses', report.filter((l) => l.includes(loginWords)),
    [`held on purpose: ${loginWords}; this excuses handoff-spawn, worker-resume, capture-try, fix-try, which start once it lifts`]);
  t('DS-1751 AC2 each excused row points at that notice and keeps its own call', report.filter((l) => / n\/a: held on purpose \(named once below\), so nothing has started for it: called for 27h ago/.test(l)).length, 4);
  // The cap set by hand (DS-1647) is a deliberate hold too: one notice of its own.
  log(null, '== 2026-12-12T20:50:00Z pass: exit 0\nadvanced: DS-1 handed off at Stage 4: queued for a fresh session from Stage 4b\n');
  const capRow = row(holds({ '': atCap('DS-1') }));
  t('DS-1751 AC2 a cap set by hand is named once too', reportLines([capRow, { ...capRow, id: 'other' }]).filter((l) => l.startsWith('held on purpose: ')), [`held on purpose: ${words}; this excuses handoff-spawn, other, which start once it lifts`]);
  t('DS-1751 AC2 a row with no hold names none', reportLines([row(() => null)]).some((l) => l.startsWith('held on purpose: ')), false);
  // The hourly watch: no item or finding for a held flow, and the notice said once, then not again while it stands.
  const first = watchPlan(all, FLOWS, { open: {}, recovered: [], unclear: [], held: [] }, '2026-12-14T00:00:00Z');
  t('DS-1751 AC2 the watch raises no item or finding for a flow the hold excuses', [first.raise, first.findings], [[], []]);
  t('DS-1751 AC2 it says the hold once, with the flows it excuses', first.told, [{ hold: loginWords, flows: ['handoff-spawn', 'worker-resume', 'capture-try', 'fix-try'] }]);
  t('DS-1751 AC2 and a later check with the same hold says nothing again', watchPlan(all, FLOWS, { open: {}, recovered: [], unclear: [], held: first.held }, '2026-12-14T01:00:00Z').told, []);
  // Flows the watch raised before the hold was set: their items clear inside the hold's one notice, with
  // no line per flow.
  log(null, callLog);
  const stopped = rowsOf({ '': { pass: { hold: null, login_held: null } } });
  const HW = join(S, '1751-watch'), asks = [];
  mkdirSync(HW, { recursive: true });
  const hdeps = (rows) => ({ flows: FLOWS, rows: () => rows, addFindings: () => {}, ask: (text) => { asks.push(text); return asks.length; }, unask: () => {}, filedAs: () => null, comment: async () => ({ ok: true }) });
  await watchTick(HW, hdeps(stopped), { now: later });
  t('DS-1751 AC3 with no hold set on purpose the watch raises each stopped flow, as before', asks.length, 4);
  const cleared = await watchTick(HW, hdeps(all), { now: later + 3600_000 });
  t('DS-1751 AC2 once the hold is set on purpose, the flows it excuses clear in its one notice, with no line per flow', cleared.lines,
    [`promises: held on purpose: ${loginWords}; this excuses handoff-spawn, worker-resume, capture-try, fix-try, which start once it lifts; needs-you items 1, 2, 3, 4 cleared`]);
  log(null, quiet);
  // A fix try a pass held only for a login signed out by accident reads as it did before DS-1751 (n/a,
  // naming the passes that held it), and is no hold set on purpose: no `held`, no notice.
  const signedOut = fixRow(() => 'why idle: 1 eligible ticket(s) spawned nothing — DS-30: no login could start a new session: signed out\n');
  t('DS-1751 AC3 a fix try held only by a signed-out login reads as before, not as held on purpose',
    [signedOut.state, signedOut.why.startsWith('the pass held it (no login to start a session on) from'), signedOut.held, reportLines([signedOut]).some((l) => l.startsWith('held on purpose: ') || l.includes('named once below'))], ['n/a', true, undefined, false]);
  log(null, quiet);
}

// DS-1797 AC4: a batch with ticket PRs still to merge and no live merge driver is a broken promise naming
// the batch, read from the batches as they are now (the merge-driver-live row's live check).
{
  const L = scratch('promises-live-');
  const standing = { name: null, queue: join(L, 'q.json'), state: join(L, 's') };
  const named = (n) => ({ name: n, queue: join(L, n, 'q.json'), state: join(L, 's', 'batches', n) });
  const [x, y] = [named('ABC-1'), named('ABC-2')];
  for (const b of [standing, x, y]) mkdirSync(b.state, { recursive: true });
  const queues = {
    [standing.queue]: { supervised: true, tickets: {} },
    [x.queue]: { supervised: true, tickets: { 'ABC-11': { key: 'ABC-11', state: 'done', result: { pr: 101 } }, 'ABC-12': { key: 'ABC-12', state: 'done', result: { pr: 102 } } } },
    [y.queue]: { supervised: true, tickets: { 'ABC-21': { key: 'ABC-21', state: 'done', result: { pr: 201 }, merged_at: '2026-12-09T09:00:00Z', pr_status: { state: 'MERGED' } } } },
  };
  const live = new Set();
  const read = (b = [standing, x, y]) => unownedBatches({ batches: b, read: (q) => queues[q], grant: () => ({ by: 'config' }),
    holder: (s, lock) => (live.has(lock ? `${s}|repo` : s) ? 4242 : null) });
  writeFileSync(join(standing.state, 'supervisor.json'), `${JSON.stringify({ driver: { pid: null, stopped_at: '2026-12-09T10:00:00Z' } })}\n`);
  let r = read();
  t('DS-1797 AC4 a batch with unmerged ticket PRs and no live driver is a gap, naming it and its PRs, since the driver stopped',
    r.gaps.map((g) => [g.name, g.why, new Date(g.since).toISOString()]), [['batch ABC-1', 'batch ABC-1 has #101, #102 to merge and no live merge driver', '2026-12-09T10:00:00.000Z']]);
  live.add(x.state);
  t('DS-1797 AC4 a driver holding the batch\'s lock owns it', read().gaps, []);
  live.clear(); live.add(`${standing.state}|repo`);
  t('DS-1797 AC4 a live repo driver covers it from its next sweep', read().gaps, []);
  live.clear();
  writeFileSync(join(x.state, 'archive-driver-stopped.json'), '{"pid":1}\n');
  t('DS-1797 AC4 a batch the driver leaves to be archived is promised none', read().gaps, []);
  rmSync(join(x.state, 'archive-driver-stopped.json'));
  writeFileSync(join(x.state, 'supervisor.json'), `${JSON.stringify({ idle: batchFingerprint(queues[x.queue]) })}\n`);
  t('DS-1797 AC4 a batch its last pass found idle is left out', read().gaps, []);
  writeFileSync(join(x.state, 'supervisor.json'), '{"idle":"before a ticket changed"}\n');
  t('DS-1812 AC1 one that has changed since is a gap again', read().gaps.map((g) => g.name), ['batch ABC-1']);
  rmSync(join(x.state, 'supervisor.json'));
  t('DS-1797 AC4 one not handed over is promised none', unownedBatches({ batches: [standing, x], read: (q) => ({ ...queues[q], supervised: q === x.queue ? false : true }), grant: () => ({ by: 'config' }), holder: () => null }).gaps, []);
  // The row in the registry, read through check() as the hourly watch reads it.
  const f = FLOWS.find((g) => g.id === 'merge-driver-live');
  const lctx = (gaps) => ({ dirs: { state: standing.state }, row: () => 'supervisor', live: { unownedBatches: () => gaps } });
  const T0 = Date.parse('2026-12-09T12:00:00Z');
  const [broken] = check([f], lctx(read()), T0);
  t('DS-1797 AC4 two hours on none, the promise is broken, naming the batch', [broken.state, broken.why, broken.due, broken.gaps],
    ['late', 'batch ABC-1 has #101, #102 to merge and no live merge driver since 2026-12-09T10:00:00.000Z', 'batch ABC-1: a live merge driver for each batch with ticket PRs still to merge', ['batch ABC-1']]);
  const [finding] = findingsFor([broken], [f], '2026-12-09T12:00:00Z');
  t('DS-1797 AC4 its finding says which batch waits', finding.what.endsWith('but batch ABC-1 has #101, #102 to merge and no live merge driver since 2026-12-09T10:00:00.000Z'), true);
  t('DS-1797 AC4 inside its window it is ok, saying what waits', check([f], lctx(read()), Date.parse('2026-12-09T10:10:00Z'))[0].state, 'ok');
  t('DS-1797 AC4 a gap of unknown age is broken at once', check([f], lctx({ gaps: [{ name: 'batch ABC-1', why: 'w', since: null }] }), T0)[0].state, 'never');
  t('DS-1797 AC4 with every batch owned it is ok', check([f], lctx({ gaps: [] }), T0)[0], { id: f.id, what: f.what, window: '15m', ticket: null, last: null, age: null, state: 'ok', why: null });
  t('DS-1797 AC4 a batch read that failed is unread, never broken', check([f], lctx({ error: 'no' }), T0)[0].state, 'unread');
  t('DS-1797 AC4 not owed where a session runs the batches', check([f], { ...lctx(read()), row: () => 'session' }, T0)[0].state, 'n/a');
}

// DS-1820: findings filing runs only while a finding waits, in the repo's state folder or a named batch's.
{
  const D = join(S, '1820'), st = join(D, 'state'), named = join(st, 'batches', 'b1');
  mkdirSync(named, { recursive: true });
  const T0 = Date.parse('2026-12-21T07:00:00Z'), H = 3600_000;
  const fctx = { dirs: { state: st }, platform: 'linux', wsl: false, ghRepo: 'client/app', homeRepo: 'o/desk', row: () => null, machine: () => null, perm: () => 'yes', lever: () => false };
  const one = (x = T0) => check([flow('findings-filing')], fctx, x)[0];
  const finding = (dir, ...isos) => writeFileSync(join(dir, 'findings.jsonl'), isos.map((iso, i) => `${JSON.stringify({ id: `f${i}`, at: iso, what: 'x' })}\n`).join(''));
  const runs = (dir, lines) => writeFileSync(join(dir, 'findings-runs.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  t('DS-1820 AC3 a non-home repo with no finding recorded owes no filing run', [one().state, /^nothing has called for it here/.test(one().why)], ['n/a', true]);
  finding(st, '2026-12-18T09:00:00Z');
  t('DS-1820 AC3 a finding waiting past the window with no run since still raises', [one().state, one().due, /^called for 3d ago \(a finding recorded in findings\.jsonl\)/.test(one().why)], ['never', '<state>/findings.jsonl or <state>/batches/*/findings.jsonl /^\\{"id":"/ called for it at 2026-12-18T09:00:00.000Z', true]);
  runs(st, [{ run: '2026-12-19T09:00:00.000Z', at: '2026-12-19T09:00:01.000Z', kind: 'run', repo: 'o/desk', filed: 1, commented: 0, failed: [], left: 0 }]);
  t('DS-1820 AC3 a run within the window after it passes', [one().state, one().last], ['ok', '2026-12-19T09:00:01.000Z']);
  t('DS-1820 AC3 days later, with nothing recorded since, it still passes', one(T0 + 5 * 24 * H).state, 'ok');
  // An admit retry writes the runs log hourly without a run: not evidence of one.
  finding(st, '2026-12-19T10:00:00Z');
  runs(st, [{ run: '2026-12-19T09:00:00.000Z', at: '2026-12-19T09:00:01.000Z', kind: 'run' }, { run: '2026-12-19T09:00:00.000Z', at: '2026-12-21T06:00:00.000Z', kind: 'admit', key: 'DS-1', admitted: false, retry: true }]);
  t('DS-1820 AC3 an admit retry after the finding is no run', [one(T0 + 12 * H).state, one(T0 + 12 * H).last], ['late', '2026-12-19T09:00:01.000Z']);
  // A finding a day keeps no stopped run hidden: it is owed from the first finding since the last run.
  finding(st, '2026-12-19T10:00:00Z', '2026-12-20T10:00:00Z', '2026-12-21T06:00:00Z');
  t('DS-1820 AC3 findings each day after the last run still raise two days after the first', [one(T0 + 5 * H).state, /^called for 2d ago/.test(one(T0 + 5 * H).why)], ['late', true]);
  rmSync(join(st, 'findings.jsonl')); rmSync(join(st, 'findings-runs.jsonl'));
  // A named batch files from its own folder, and its run counts.
  finding(named, '2026-12-18T09:00:00Z');
  t('DS-1820 AC2 a named batch\'s finding calls for a run too', one().state, 'never');
  runs(named, [{ run: '2026-12-20T09:00:00.000Z', at: '2026-12-20T09:00:02.000Z', kind: 'run', repo: 'o/desk' }]);
  t('DS-1820 AC2 and its own run is the evidence', [one().state, one().last], ['ok', '2026-12-20T09:00:02.000Z']);
  t('DS-1820 under §3 desk-file-findings only', check([flow('findings-filing')], { ...fctx, perm: () => 'ask' }, T0)[0].state, 'n/a');
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
