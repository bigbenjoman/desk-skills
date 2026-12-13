// suite: duplicate review rounds (what each round read, fingerprinted, and the report that counts and prices repeats)
// layer: L2
// covers: desk/bin/review-fingerprint.mjs desk/bin/duplicate-rounds.mjs desk/bin/findings.mjs desk/bin/triage-inputs.mjs skills/desk-review/bin/verdict.mjs desk/bin/merge-driver.sh desk/bin/merge-driver-lib.sh
// The checked-in rounds (fixtures/review-rounds/rounds.json) printed by verdict.mjs into worker logs, recorded as
// a pass records them, and counted by the report; then the capture command in a scratch repo, with gh stubbed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, repoRounds, reportText, roundCosts } from '../desk/bin/duplicate-rounds.mjs';
import { findingsPath, fingerprintOf, parseFindings, recordFindings, roundRows, runsPath } from '../desk/bin/findings.mjs';
import { fingerprintFile, roundInputs } from '../desk/bin/review-fingerprint.mjs';
import { findingsLine } from '../skills/desk-review/bin/verdict.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin');
const FIX = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'review-rounds', 'rounds.json'), 'utf8'));
const jsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const T = scratch('duplicate-rounds-');
const HOME = join(T, 'home');
const STATE = join(HOME, '.desk-autopilot', 'acme__app');
const stateOf = (batch) => (batch ? join(STATE, 'batches', batch) : STATE);

const inputsOf = (o = {}, view = FIX.pr) => roundInputs({ ...FIX.inputs, view, ...o });
const seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'codex', vendor: 'codex', status: 'ran' }];
const results = (head) => ({ sha: head, round: 1, gaps: 0, skipped_files: 0, seats, findings: [] });
// A round's review is named by when it started; one recorded before fingerprints has no name on its line.
const lineFor = (r) => findingsLine(results(FIX.inputs.head), r.reviewer ?? 'pr',
  { run: r.run ?? r.started?.replace(/\D/g, ''), fingerprint: r.fingerprint == null ? null : fingerprintOf(inputsOf(r.inputs), r.started, r.fingerprint) });
let ids = 0;
const turn = ({ at, tokens, stage, round, say }, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', timestamp: at, message: { id: `m${++ids}`, model,
  content: [{ type: 'text', text: say ? say : stage ? `AUTOPILOT_STAGE: ${stage}` : round ? lineFor(round) : 'reviewing' }], usage: { input_tokens: tokens, output_tokens: 0 } } });
const result = (cost) => JSON.stringify({ type: 'result', total_cost_usd: cost, modelUsage: { 'claude-opus-5-5': { outputTokens: 0 } } });
const logText = (s) => `${[...s.turns.map((x) => turn(x)), ...(s.cost == null ? [] : [result(s.cost)])].join('\n')}\n`;

for (const s of FIX.sessions) {
  const state = stateOf(s.batch);
  mkdirSync(join(state, 'logs'), { recursive: true });
  const log = join(state, 'logs', s.log);
  writeFileSync(log, logText(s));
  // Twice, as a pass that reads a log again does.
  for (const _ of [1, 2]) recordFindings(state, s.ticket, log, s.log);
}

// ---- AC1: the row holds the fingerprint, its version and each input
const row = jsonl(findingsPath(STATE, 'ACME-1'))[0];
const inputs = row.fingerprint.inputs;
t('AC1 the round\'s row holds a versioned fingerprint and when the round started', [row.fingerprint.v, /^[0-9a-f]{16,}$/.test(row.fingerprint.hash), row.fingerprint.started], [1, true, '2026-11-10T10:01:00Z']);
t('AC1 its inputs: the PR\'s state, the base\'s commit, the ticket, the seats and the rubric', Object.keys(inputs).sort(),
  ['auto', 'base', 'base_sha', 'body', 'checks', 'head', 'merge', 'pr', 'queued', 'review', 'rubric', 'seats', 'sha', 'since', 'ticket', 'title']);
t('AC1 the PR\'s description, the ticket and the rubric are kept as hashes, never as text', [inputs.body, inputs.ticket, inputs.rubric].map((h) => /^[0-9a-f]+$/.test(h)), [true, true, true]);
const hash = (o, view) => fingerprintOf(inputsOf(o, view), 'x').hash;
const was = hash();
for (const [what, o, view] of [
  ['the ticket\'s text', { ticket: 'another' }], ['the seats', { seats: ['correctness'] }], ['the rubric', { rubric: [['SKILL.md', 'reworded'], ['bar', 'what blocks']] }],
  ['the head', { head: '2'.repeat(40) }], ['where the round\'s range starts', { since: '8'.repeat(40) }],['the base branch', {}, { ...FIX.pr, baseRefName: 'next' }], ['the PR title', {}, { ...FIX.pr, title: 'x' }], ['the PR description', {}, { ...FIX.pr, body: 'x' }],
  ['the merge state', {}, { ...FIX.pr, mergeStateStatus: 'CLEAN' }], ['the review decision', {}, { ...FIX.pr, reviewDecision: 'APPROVED' }],
  ['auto-merge', {}, { ...FIX.pr, autoMergeRequest: {} }], ['a check', {}, { ...FIX.pr, statusCheckRollup: FIX.pr.statusCheckRollup.slice(1) }],
]) t(`AC1 ${what} changes the fingerprint`, hash(o, view) === was, false);
t('AC1 when the PR was last updated, and the order seats or checks come in, do not',
  [hash({}, { ...FIX.pr, updatedAt: 'later' }), hash({ seats: [...FIX.inputs.seats].reverse() }), hash({}, { ...FIX.pr, statusCheckRollup: [...FIX.pr.statusCheckRollup].reverse() })], [was, was, was]);
t('AC1 the rounds already recorded keep their hash: a change here needs a new FINGERPRINT_VERSION', was, 'ac211e32c9e8af24');

const stateIn = ({ sha, merge, review, auto, title, base, queued }) => [sha, merge, review, auto, title, base, queued];
t('AC1 the PR\'s state is read as it stands', stateIn(inputs), [FIX.pr.headRefOid, 'BLOCKED', '', false, FIX.pr.title, 'main', false]);
t('AC1 a queued check, an approval and auto-merge are read from the PR',
  stateIn(inputsOf({}, { ...FIX.pr, reviewDecision: 'APPROVED', autoMergeRequest: {}, statusCheckRollup: [{ ...FIX.pr.statusCheckRollup[0], status: 'QUEUED', conclusion: null }] })),
  [FIX.pr.headRefOid, 'BLOCKED', 'APPROVED', true, FIX.pr.title, 'main', true]);

// ---- the recorder
t('a repeat of one reviewer, head and round goes in the run record, once, and the findings file keeps one line',
  [jsonl(findingsPath(STATE, 'ACME-1')).length, jsonl(runsPath(STATE, 'ACME-1')).filter((r) => r.round_repeat).length, roundRows(STATE, 'ACME-1').length], [1, 1, 2]);
const printed = (f) => parseFindings(findingsLine(results(FIX.inputs.head), 'pr', { fingerprint: f }).replace('AUTOPILOT_FINDINGS: ', '')).line;
const good = fingerprintOf(inputsOf(), '2026-11-10T10:01:00Z');
t('a line whose fingerprint was copied wrong, or is of another head, is kept without it',
  [{ ...good, inputs: { ...good.inputs, title: 'typo' } }, fingerprintOf(inputsOf({ head: '2'.repeat(40) }), good.started), { ...good, started: 'soon' }].map((f) => [printed(f).p0, 'fingerprint' in printed(f)]),
  [[0, false], [0, false], [0, false]]);
// Rounds of one reviewer, head and number in a state folder of their own, its log printing `said` in order.
const alone = (name, key, log, said, cost = null, queue = {}) => {
  const b = { state: join(T, name), queue: join(T, name, 'queue.json') };
  mkdirSync(join(b.state, 'logs'), { recursive: true });
  writeFileSync(b.queue, JSON.stringify({ tickets: {}, ...queue }));
  const path = join(b.state, 'logs', log);
  writeFileSync(path, logText({ turns: said, cost }));
  for (const _ of [1, 2]) recordFindings(b.state, key, path, 's', FIX.now);
  return b;
};
const kinds = (state, key) => classify(roundRows(state, key)).map((r) => r.kind);
const bare = alone('bare', 'ACME-6', 'ACME-6.log', [
  { at: '2026-11-16T10:00:00Z', tokens: 1, round: { run: 'a', fingerprint: null } },
  { at: '2026-11-16T10:05:00Z', tokens: 1, round: { run: 'a', fingerprint: null } },
  { at: '2026-11-16T11:00:00Z', tokens: 1, round: { run: 'b', started: '2026-11-16T10:30:00Z', fingerprint: 1 } },
  { at: '2026-11-16T12:00:00Z', tokens: 1, round: { run: 'c', fingerprint: null } }]);
t('AC5 a repeated round whose fingerprint could not be taken is unknown, not lost, and one printed twice is one round', kinds(bare.state, 'ACME-6'), ['unique', 'unknown', 'unknown']);

// ---- AC2 to AC5: the report
const now = Date.parse(FIX.now);
const DAY = 86_400_000;
const batches = [STATE, stateOf('EPIC-1')].map((state) => ({ state, queue: join(state, 'queue.json') }));
const rounds = repoRounds({ batches, since: now - 21 * DAY });
const near = (o) => ({ ...o, usd: Math.round(o.usd * 100) / 100 });
t('AC2 the rounds whose fingerprint matches an earlier one on the same PR, one of them from before the window, and their dollars', near(rounds.duplicate), { rounds: 2, usd: 7, uncosted: 0 });
t('AC3, AC4 a base that moved and a fingerprint of another version are unique, with the rounds whose cost was not recorded apart', near(rounds.unique), { rounds: 5, usd: 10.5, uncosted: 2 });
t('AC5 a round recorded before fingerprints is unknown, never unique', near(rounds.unknown), { rounds: 1, usd: 1, uncosted: 0 });
t('AC3 one head, two bases: no duplicate', kinds(STATE, 'ACME-2'), ['unique', 'unique']);
t('AC4 one set of inputs at two versions: no duplicate', kinds(stateOf('EPIC-1'), 'ACME-3'), ['unique', 'unique']);
t('AC4 even with the same hash', classify([1, 2].map((v) => ({ fingerprint: { v, hash: 'same', started: `2026-11-0${v}T00:00:00Z` } }))).map((r) => r.kind), ['unique', 'unique']);
t('AC5 two such rounds at one head stay unknown', classify([{ at: FIX.now }, { at: FIX.now }]).map((r) => r.kind), ['unknown', 'unknown']);
const epic = alone('epic', 'EPIC-2', 'base-feat-x.log', [{ at: '2026-11-17T10:00:00Z', tokens: 1, round: { started: '2026-11-17T09:00:00Z', fingerprint: 1 } }], 3, { epic: 'EPIC-2', base: 'feat/x' });
t('AC2 an epic PR\'s round is priced from its batch\'s base fix log', repoRounds({ batches: [epic], since: 0 }).unique, { rounds: 1, usd: 3, uncosted: 0 });
const text = reportText({ repos: [{ name: 'acme/app', rounds }, { name: 'acme/idle', rounds: repoRounds({ batches: [{ state: join(T, 'none'), queue: join(T, 'none', 'queue.json') }], since: 0 }) }], days: 21, now });
t('AC2 the report prints each repo\'s count and dollars', text.split('\n')[2].trim().split(/ {2,}/), ['acme/app', '8', '2', '$7.00', '5', '$10.50 + 2 unknown', '1', '$1.00', '40.0%']);
t('a repo with no round is not listed, and none at all says so', [text.includes('acme/idle'), reportText({ repos: [], days: 21, now }).split('\n')[1].trim()], [false, 'no review round recorded']);

// ---- a round's dollars
const [first] = FIX.sessions;
const costs = (lines) => [...roundCosts(`${lines.join('\n')}\n`).values()];
t('a round printed again costs what it did the first time', costs([...first.turns.map((x) => turn(x)), turn({ ...first.turns[2], at: '2026-11-10T11:00:00Z' }), result(12.5)]), [7.5]);
t('a round after the last recorded cost is of unknown cost', costs([turn(first.turns[0]), result(3), ...first.turns.slice(1).map((x) => turn(x))]), [null]);
t('a round in a session with a turn on a model with no price is too', costs([turn(first.turns[0]), turn(first.turns[1], 'some-other-model'), turn(first.turns[2]), result(3)]), [null]);
const day = (hhmm, x) => turn({ at: `2026-11-18T${hhmm}:00Z`, tokens: 1000, ...x });
const self = { reviewer: 'self', started: '2026-11-18T10:01:00Z', fingerprint: 1 };
t('a self-review line printed after the stage moved on is priced from its Stage 4b',
  costs([day('09:00'), day('10:00', { stage: '4b/9 self-review' }), day('10:10'), day('10:20', { stage: '5/9 evidence' }), day('10:30', { round: self }), result(5)]), [3]);
const verdictOf = (round) => `<!-- desk-review:verdict v=1 sha=${FIX.inputs.head} p0=0 round=${round} -->`;
t('and it is where that stage printed the round\'s verdict before it was left',
  costs([day('10:00', { stage: '4b/9 self-review' }), day('10:10'), day('10:15', { say: verdictOf(1) }), day('10:20', { stage: '5/9 evidence' }), day('10:30', { round: self }), result(5)]), [4]);
t('and from the stage\'s last line, where an earlier round in it printed one',
  costs([day('10:00', { stage: '4b/9 self-review' }), day('10:10', { round: { ...self, run: 'a' } }), day('10:15', { say: verdictOf(2) }), day('10:20', { stage: '5/9 evidence' }), day('10:30', { round: { ...self, run: 'b' } }), result(5)]), [1, 3]);
t('one printed after another round\'s line is of unknown cost, so no turn is counted in two rounds',
  costs([day('10:00', { stage: '4b/9 self-review' }), day('10:10'), day('10:20', { stage: '7/9 pr' }), day('10:30', { round: { ...self, reviewer: 'pr' } }), day('10:40', { round: self }), result(5)]), [1, null]);
t('a stage marker printed again mid-round does not start the round again',
  costs([day('10:00', { stage: '4b/9 self-review' }), day('10:10'), day('10:20', { stage: '4b/9 self-review' }), day('10:30', { round: self }), result(4)]), [3]);

// ---- a line the worker's own verdict.mjs call printed, whether or not it said it again
const call = (hhmm, round) => {
  const id = `t${++ids}`, at = `2026-11-18T${hhmm}:00Z`;
  return [JSON.stringify({ type: 'assistant', timestamp: at, message: { id: `m${ids}`, model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 0 },
    content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'node /s/desk-review/bin/verdict.mjs --findings r.json --reviewer self' } }] } }),
  JSON.stringify({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: typeof round === 'string' ? round : lineFor(round) }] } })].join('\n');
};
const in4b = day('10:00', { stage: '4b/9 self-review' });
const runA = { ...self, run: 'a' }, runB = { ...self, run: 'b' };
t('a round left in its call\'s output is priced to that call', costs([in4b, day('10:10'), call('10:20', runA), day('10:30'), result(4)]), [2]);
t('and to where the worker then said it, or it was printed again with its fixes in', [[day('10:30', { round: runA })], [day('10:25'), call('10:30', runA)]].map((more) => costs([in4b, day('10:10'), call('10:20', runA), ...more, result(4 + more.length - 1)])), [[3], [4]]);
t('but not past the stage it was printed in', costs([in4b, call('10:10', runA), day('10:20', { stage: '5/9 evidence' }), day('10:30', { round: runA }), result(4)]), [1]);
t('two rounds said together at the end share no turn', costs([in4b, call('10:10', runA), day('10:15'), call('10:20', runB), day('10:30', { round: runA }), day('10:31', { round: runB }), result(6)]), [1, 4]);
const raw = (name, ...logs) => {
  const state = join(T, name);
  mkdirSync(join(state, 'logs'), { recursive: true });
  for (const [i, lines] of logs.entries()) { const log = join(state, 'logs', `ACME-7.${i}`); writeFileSync(log, `${lines.join('\n')}\n`); for (const _ of [1, 2]) recordFindings(state, 'ACME-7', log, `s${i}`, FIX.now); }
  return roundRows(state, 'ACME-7').map((r) => [r.review_run ?? null, 'fingerprint' in r, r.run]);
};
t('two reviews of one head and round, both left in their calls\' output, are two rounds', raw('tools', [in4b, call('10:10', runA), call('10:20', runB)]), [['a', true, 's0'], ['b', true, 's0']]);
const bareLine = lineFor({ ...self, run: undefined, started: undefined, fingerprint: null });
t('a line said without the id or fingerprint its call printed keeps them', raw('copied', [in4b, call('10:10', runA), day('10:11', { say: bareLine })]), [['a', true, 's0']]);
const cleanMarker = `<!-- desk-review:verdict v=1 sha=${FIX.inputs.head} p0=0 p1=0 p2=0 round=1 -->`;
t('a round first known by its clean marker, its line printed in a later session, is one round', raw('marker', [in4b, call('10:10', cleanMarker), day('10:20', { stage: '5/9 evidence' })], [in4b, call('11:10', runA)]), [['a', true, 's1']]);

// ---- the commands
const env = { ...process.env, HOME, DESK_CONFIG_ROOT: join(T, 'config'), DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of Object.keys(env)) if (/^(DESK_(?!CONFIG_ROOT$|SKILLS_DIR$)|JIRA_|GIT_DIR$|GIT_WORK_TREE$|AUTOPILOT_)/.test(k)) delete env[k];
const put = (path, s) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, s); };
put(join(T, 'config', 'repos', 'acme__app', 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/app` |\n| Default branch | `main` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n');
put(join(T, 'skills', 'desk-review', 'SKILL.md'), 'how to review\n');
put(join(T, 'skills', 'desk-review', 'references', 'review-bar.md'), 'what blocks\n');
put(join(STATE, 'tickets', 'fix-thing.md'), 'Fix the thing\n');
put(join(T, 'pr.json'), JSON.stringify(FIX.pr));
put(join(T, 'bin', 'gh'), `#!/bin/sh\necho "$@" >> "${join(T, 'gh.calls')}"\n[ -f "${join(T, 'gh.down')}" ] && { echo "HTTP 502" >&2; exit 1; }\ncat "${join(T, 'pr.json')}"\n`);
chmodSync(join(T, 'bin', 'gh'), 0o755);
const repo = join(T, 'repo');
mkdirSync(repo);
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).stdout.trim();
git('init', '-q', '-b', 'main');
git('remote', 'add', 'origin', 'git@github.com:acme/app.git');
git('commit', '-q', '--allow-empty', '-m', 'base');
git('update-ref', 'refs/remotes/origin/main', 'HEAD');
const baseSha = git('rev-parse', 'HEAD');
git('commit', '-q', '--allow-empty', '-m', 'change');
const head = git('rev-parse', 'HEAD');
const node = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, env, encoding: 'utf8' });
const RESULTS = 'desk-review-results-abc1234-k3q9xz.json';
const FILE = join(repo, fingerprintFile(RESULTS));
const capture = (...extra) => node(join(BIN, 'review-fingerprint.mjs'), ['--results', RESULTS, '--base', 'main', '--seats', 'correctness,codex', ...extra]);
const onPr = capture('--pr', '7', '--ticket', 'fix-thing');
t('the capture command writes the fingerprint beside the results file', [onPr.status, onPr.stderr, existsSync(FILE)], [0, '', true]);
const written = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { inputs: {} };
t('it holds the reviewed commit, the base\'s commit, the PR and the seats', [written.inputs.head, written.inputs.base_sha, written.inputs.pr, written.inputs.title, written.inputs.seats], [head, baseSha, 7, FIX.pr.title, ['codex', 'correctness']]);
t('gh is asked for the PR in the configured repo, and for the state the merge driver reads, less updatedAt', readFileSync(join(T, 'gh.calls'), 'utf8').trim(),
  'pr view 7 --repo acme/app --json number,title,body,baseRefName,headRefOid,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup');
writeFileSync(join(repo, RESULTS), JSON.stringify(results(head)));
const verdict = () => JSON.parse(node(join(ROOT, 'skills', 'desk-review', 'bin', 'verdict.mjs'), ['--findings', RESULTS, '--reviewer', 'pr']).stdout.replace('AUTOPILOT_FINDINGS: ', ''));
const kept = parseFindings(JSON.stringify(verdict())).line;
t('verdict.mjs --findings puts it and the review\'s id on the round\'s line, and the recorder keeps both', [kept?.review_run, kept?.fingerprint], ['abc1234-k3q9xz', written]);
// The §4 Review bar row names a file the head lacks: the bar is the repo's own copy of the default.
const CONFIG = join(T, 'config', 'repos', 'acme__app', 'config.md');
writeFileSync(CONFIG, `${readFileSync(CONFIG, 'utf8')}| Review bar | \`docs/gone.md\` |\n`);
const rubricWith = (bar) => { put(join(repo, 'skills', 'desk-review', 'references', 'review-bar.md'), bar); git('add', 'skills'); git('commit', '-q', '-m', 'bar'); capture('--ticket', 'fix-thing'); return JSON.parse(readFileSync(FILE, 'utf8')).inputs.rubric; };
t('a bar the row names and the head lacks leaves the repo\'s own copy as the bar', rubricWith('one\n') === rubricWith('two\n'), false);
git('reset', '-q', '--hard', head);
put(join(STATE, 'tickets', 'fix-thing.md'), 'Fix the other thing\n');
capture('--pr', '7', '--ticket', 'fix-thing');
t('a reworded ticket is another fingerprint', JSON.parse(readFileSync(FILE, 'utf8')).hash === written.hash, false);
const noPr = capture('--ticket', 'fix-thing');
const local = JSON.parse(readFileSync(FILE, 'utf8')).inputs;
t('a self-review with no PR open is fingerprinted from the commits, its PR fields null', [noPr.status, local.head, local.base, local.base_sha, local.pr, local.sha, local.title, local.checks], [0, head, 'main', baseSha, null, null, null, null]);
const sinceWith = (...extra) => [capture(...extra).status, existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')).inputs.since : null];
t('the range starts at the merge base, or at --since on a later round; one that is no commit leaves no fingerprint',
  [sinceWith(), sinceWith('--since', baseSha), sinceWith('--since', head), sinceWith('--since', 'f'.repeat(40)), sinceWith('--since')], [[0, baseSha], [0, baseSha], [0, head], [1, null], [1, null]]);
writeFileSync(join(T, 'gh.down'), '');
const down = capture('--pr', '7');
t('a PR that cannot be read leaves no fingerprint, not the last one, and says why', [down.status, existsSync(FILE), /no fingerprint for this round \(gh pr view: HTTP 502\)/.test(down.stderr)], [1, false, true]);
t('and the line is printed without one', 'fingerprint' in verdict(), false);
t('a results file not named as one is refused', node(join(BIN, 'review-fingerprint.mjs'), ['--results', 'notes.json', '--base', 'main', '--seats', 'codex']).status, 2);

put(join(HOME, '.claude', 'desk', 'repos', 'acme__app', 'batches', 'EPIC-1', 'queue.json'), '{"tickets":{}}\n');
const report = node(join(BIN, 'duplicate-rounds.mjs'), ['--days', '36500']);
t('the report reads every configured repo\'s batches', [report.status, report.stderr, report.stdout.split('\n')[2]?.trim().split(/ {2,}/).slice(0, 3)], [0, '', ['acme/app', '9', '2']]);
t('a bad --days is a usage error', node(join(BIN, 'duplicate-rounds.mjs'), ['--days', 'x']).status, 2);

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
