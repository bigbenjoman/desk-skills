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
import { STATE_FIELDS, fingerprintFile, prState, roundInputs } from '../desk/bin/review-fingerprint.mjs';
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
const lineFor = (r) => findingsLine(results(FIX.inputs.head), 'pr', r.fingerprint == null ? null : fingerprintOf(inputsOf(r.inputs), r.started, r.fingerprint));
let ids = 0;
const turn = ({ at, tokens, stage, round }, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', timestamp: at, message: { id: `m${++ids}`, model,
  content: [{ type: 'text', text: stage ? `AUTOPILOT_STAGE: ${stage}` : round ? lineFor(round) : 'reviewing' }], usage: { input_tokens: tokens, output_tokens: 0 } } });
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
  ['auto', 'base', 'base_sha', 'checks', 'head', 'merge', 'pr', 'queued', 'review', 'rubric', 'seats', 'sha', 'ticket', 'title']);
t('AC1 the ticket and the rubric are kept as hashes, never as text', [inputs.ticket, inputs.rubric].map((h) => /^[0-9a-f]+$/.test(h)), [true, true]);
const hash = (o, view) => fingerprintOf(inputsOf(o, view), 'x').hash;
const was = hash();
for (const [what, o, view] of [
  ['the ticket\'s text', { ticket: 'another' }], ['the seats', { seats: ['correctness'] }], ['the rubric', { rubric: [['SKILL.md', 'reworded'], ['bar', 'what blocks']] }],
  ['the head', { head: '2'.repeat(40) }], ['the base branch', {}, { ...FIX.pr, baseRefName: 'next' }], ['the PR title', {}, { ...FIX.pr, title: 'x' }],
  ['the merge state', {}, { ...FIX.pr, mergeStateStatus: 'CLEAN' }], ['the review decision', {}, { ...FIX.pr, reviewDecision: 'APPROVED' }],
  ['auto-merge', {}, { ...FIX.pr, autoMergeRequest: {} }], ['a check', {}, { ...FIX.pr, statusCheckRollup: FIX.pr.statusCheckRollup.slice(1) }],
]) t(`AC1 ${what} changes the fingerprint`, hash(o, view) === was, false);
t('AC1 when the PR was last updated, and the order seats or checks come in, do not',
  [hash({}, { ...FIX.pr, updatedAt: 'later' }), hash({ seats: [...FIX.inputs.seats].reverse() }), hash({}, { ...FIX.pr, statusCheckRollup: [...FIX.pr.statusCheckRollup].reverse() })], [was, was, was]);
t('AC1 the rounds already recorded keep their hash: a change here needs a new FINGERPRINT_VERSION', was, '864313b56e36e7ba');

// The PR's state is what the merge driver reuses a verdict on: its own jq, over the same PR.
const driver = readFileSync(join(BIN, 'merge-driver.sh'), 'utf8');
const program = /^pr_state\(\)\{[\s\S]*?--arg cfg "\$CONFIG_TAG" '([\s\S]*?)' \\$/m.exec(driver)[1];
for (const [what, pr] of [['the fixture PR', FIX.pr], ['one with a queued check, approved', { ...FIX.pr, reviewDecision: 'APPROVED', statusCheckRollup: [{ ...FIX.pr.statusCheckRollup[0], status: 'QUEUED', conclusion: null }] }]]) {
  const jq = spawnSync('jq', ['-cs', '--argjson', 'n', '7', '--arg', 'cfg', 'c', program], { input: JSON.stringify([pr]), encoding: 'utf8' });
  const { cfg: _cfg, checks, ...theirs } = JSON.parse(jq.stdout);
  const { checks: ours, ...mine } = prState(pr);
  t(`AC1 prState reads ${what} as merge-driver.sh pr_state does`, mine, theirs);
  t(`AC1 and its checks, one for one, for ${what}`, [checks.length, /^[0-9a-f]+$/.test(ours)], [pr.statusCheckRollup.length, true]);
}
const fields = /^PR_STATE_FIELDS=(\S+)$/m.exec(readFileSync(join(BIN, 'merge-driver-lib.sh'), 'utf8'))[1].split(',');
t('AC1 the fields asked for are the driver\'s PR_STATE_FIELDS less updatedAt', STATE_FIELDS, fields.filter((f) => f !== 'updatedAt'));

// ---- the recorder
t('a repeat of one reviewer, head and round goes in the run record, once, and the findings file keeps one line',
  [jsonl(findingsPath(STATE, 'ACME-1')).length, jsonl(runsPath(STATE, 'ACME-1')).filter((r) => r.round_repeat).length, roundRows(STATE, 'ACME-1').length], [1, 1, 2]);
const printed = (f) => parseFindings(findingsLine(results(FIX.inputs.head), 'pr', f).replace('AUTOPILOT_FINDINGS: ', '')).line;
const good = fingerprintOf(inputsOf(), '2026-11-10T10:01:00Z');
t('a line whose fingerprint was copied wrong, or is of another head, is kept without it',
  [{ ...good, inputs: { ...good.inputs, title: 'typo' } }, fingerprintOf(inputsOf({ head: '2'.repeat(40) }), good.started), { ...good, started: 'soon' }].map((f) => [printed(f).p0, 'fingerprint' in printed(f)]),
  [[0, false], [0, false], [0, false]]);

// ---- AC2 to AC5: the report
const now = Date.parse(FIX.now);
const DAY = 86_400_000;
const states = [STATE, stateOf('EPIC-1')];
const rounds = repoRounds({ states, since: now - 21 * DAY });
const near = (o) => ({ ...o, usd: Math.round(o.usd * 100) / 100 });
t('AC2 the rounds whose fingerprint matches an earlier one on the same PR, one of them from before the window, and their dollars', near(rounds.duplicate), { rounds: 2, usd: 7, uncosted: 0 });
t('AC3, AC4 a base that moved and a fingerprint of another version are unique, with the rounds whose cost was not recorded apart', near(rounds.unique), { rounds: 5, usd: 10.5, uncosted: 2 });
t('AC5 a round recorded before fingerprints is unknown, never unique', near(rounds.unknown), { rounds: 1, usd: 1, uncosted: 0 });
const kinds = (state, key) => classify(roundRows(state, key)).map((r) => r.kind);
t('AC3 one head, two bases: no duplicate', kinds(STATE, 'ACME-2'), ['unique', 'unique']);
t('AC4 one set of inputs at two versions: no duplicate', kinds(stateOf('EPIC-1'), 'ACME-3'), ['unique', 'unique']);
t('AC4 even with the same hash', classify([1, 2].map((v) => ({ fingerprint: { v, hash: 'same', started: `2026-11-0${v}T00:00:00Z` } }))).map((r) => r.kind), ['unique', 'unique']);
t('AC5 two such rounds at one head stay unknown', classify([{ at: FIX.now }, { at: FIX.now }]).map((r) => r.kind), ['unknown', 'unknown']);
t('a batch listed twice is counted once', repoRounds({ states: [...states, STATE], since: now - 21 * DAY }), rounds);
const text = reportText({ repos: [{ name: 'acme/app', rounds }, { name: 'acme/idle', rounds: repoRounds({ states: [join(T, 'none')], since: 0 }) }], days: 21, now });
t('AC2 the report prints each repo\'s count and dollars', text.split('\n')[2].trim().split(/ {2,}/), ['acme/app', '8', '2', '$7.00', '5', '$10.50 + 2 unknown', '1', '$1.00', '40.0%']);
t('a repo with no round is not listed, and none at all says so', [text.includes('acme/idle'), reportText({ repos: [], days: 21, now }).split('\n')[1].trim()], [false, 'no review round recorded']);

// ---- a round's dollars
const [first] = FIX.sessions;
const costs = (lines) => [...roundCosts(`${lines.join('\n')}\n`).values()];
t('a round printed again costs what it did the first time', costs([...first.turns.map((x) => turn(x)), turn({ ...first.turns[2], at: '2026-11-10T11:00:00Z' }), result(12.5)]), [7.5]);
t('a round after the last recorded cost is of unknown cost', costs([turn(first.turns[0]), result(3), ...first.turns.slice(1).map((x) => turn(x))]), [null]);
t('a round in a session with a turn on a model with no price is too', costs([turn(first.turns[0]), turn(first.turns[1], 'some-other-model'), turn(first.turns[2]), result(3)]), [null]);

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
t('gh is asked for the PR in the configured repo', readFileSync(join(T, 'gh.calls'), 'utf8').startsWith('pr view 7 --repo acme/app --json number,title,baseRefName,headRefOid'), true);
writeFileSync(join(repo, RESULTS), JSON.stringify(results(head)));
const verdict = () => JSON.parse(node(join(ROOT, 'skills', 'desk-review', 'bin', 'verdict.mjs'), ['--findings', RESULTS, '--reviewer', 'pr']).stdout.replace('AUTOPILOT_FINDINGS: ', ''));
t('verdict.mjs --findings puts it on the round\'s line, and the recorder keeps it', parseFindings(JSON.stringify(verdict())).line?.fingerprint, written);
put(join(STATE, 'tickets', 'fix-thing.md'), 'Fix the other thing\n');
capture('--pr', '7', '--ticket', 'fix-thing');
t('a reworded ticket is another fingerprint', JSON.parse(readFileSync(FILE, 'utf8')).hash === written.hash, false);
const noPr = capture('--ticket', 'fix-thing');
const local = JSON.parse(readFileSync(FILE, 'utf8')).inputs;
t('a self-review with no PR open is fingerprinted from the commits, its PR fields null', [noPr.status, local.head, local.base, local.base_sha, local.pr, local.sha, local.title, local.checks], [0, head, 'main', baseSha, null, null, null, null]);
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
