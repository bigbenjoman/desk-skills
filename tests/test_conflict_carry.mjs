// suite: P2s carried by the first review after a resolved conflict (verdict.mjs, conflict-carry.mjs)
// layer: L2
// covers: desk/bin/conflict-carry.mjs skills/desk-review/bin/verdict.mjs
// Real verdict.mjs runs in a scratch repo whose branch conflicted with main and was merged, with a fake
// queue, state folder and gh: one case per kind of earlier verdict, per missing record, and per finding
// that still blocks.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conflictCarry } from '../desk/bin/conflict-carry.mjs';
import { conflictFix } from '../desk/bin/fix-tries.mjs';
import { sendFixTry } from '../desk/bin/pass/fix-tries-run.mjs';
import { afterConflict, render } from '../skills/desk-review/bin/verdict.mjs';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERDICT = join(ROOT, 'skills', 'desk-review', 'bin', 'verdict.mjs');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) fails++; console.log(`${g === w ? 'ok  ' : 'FAIL'} ${name}${g === w ? '' : `: got ${g}, want ${w}`}`); };

const T = scratch('desk-conflict-carry-');
const repo = join(T, 'repo'), state = join(T, 'state'), bin = join(T, 'bin');
for (const d of [repo, join(state, 'workers'), bin, join(T, 'home')]) mkdirSync(d, { recursive: true });
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0 && args[0] !== 'merge') throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (text, msg) => { writeFileSync(join(repo, 'a.txt'), text); git('add', 'a.txt'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };

// main and the branch change one line each their own way; the branch then merges main and resolves it.
git('init', '-q', '-b', 'main');
git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
commit('one\n', 'base');
git('switch', '-q', '-c', 'feat/T-1');
const OLD = commit('older\n', 'an older head of the branch');
const START = commit('branch\n', 'the head that conflicted');
git('switch', '-q', 'main');
git('update-ref', 'refs/remotes/origin/main', commit('main\n', 'main moves'));
git('switch', '-q', 'feat/T-1');
git('merge', '-q', 'main');
const FIXED = commit('both\n', 'merge main, conflict resolved');
const LATER = commit('both, and more\n', 'a later change');

const queue = join(T, 'queue.json'), config = join(T, 'config.md'), reviewsFile = join(T, 'reviews.json');
writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ -f '${reviewsFile}' ] || exit 1\ncat '${reviewsFile}'\n`);
chmodSync(join(bin, 'gh'), 0o755);

const marker = (sha, o = {}) => {
  const n = { p0: 0, p1: 0, p2: 0, deferred: 0, gaps: 0, unrefuted: 0, partial: 0, ...o };
  return `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} ${Object.entries(n).map(([k, v]) => `${k}=${v}`).join(' ')} vendor=codex-cross round=1 -->\n**desk-review, round 1: at \`${sha.slice(0, 7)}\`**`;
};
const review = (sha, o, login = 'me') => ({ author: { login }, body: marker(sha, o) });
// The conflict try as the pass saves it: its own call for the PR in conflict, sent through its own writer.
const saved = (sent = {}) => {
  let tries;
  const set = (...pairs) => { const p = pairs.find((x) => x.startsWith('fix_tries=')); if (p) tries = JSON.parse(p.slice('fix_tries='.length)); return null; };
  sendFixTry({ key: 'T-1' }, { ...conflictFix({ key: 'T-1' }, { pr: 7, head: START, base: 'main', files: ['a.txt'] }).fix, ...sent }, { at: '2026-12-27T10:00:00Z', set, requeue: () => null });
  return tries[0];
};
const conflictTry = (o = {}) => ({ ...saved(), ...o });
const p2 = (o = {}) => ({ id: 'F1', seat: 'correctness', severity: 'P2', where: 'a.txt:1', title: 'a small thing', result: 'CONFIRMED', refuted_by: 'codex', carried: true, ...o });

// One verdict.mjs run on a round 1 at `sha`. By default the ticket has its conflict try, the PR has a clean
// verdict at the head it started from, and the review found one confirmed P2, marked carried.
function run({ sha = FIXED, tries = [conflictTry()], reviews = [review(START)], lines = [], row = null, branch = 'feat/T-1', args = [], ...over } = {}) {
  writeFileSync(queue, JSON.stringify({ tickets: { 'T-1': { state: 'running', branch, fix_tries: tries } } }));
  spawnSync('rm', ['-f', reviewsFile]);
  if (reviews) writeFileSync(reviewsFile, JSON.stringify({ reviews }));
  writeFileSync(join(state, 'workers', 'T-1.findings.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  writeFileSync(config, `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | \`me\` |\n${row ? `\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Carry P2s after a conflict | \`on\` | \`${row}\` |\n` : ''}`);
  const file = join(T, 'results.json');
  writeFileSync(file, JSON.stringify(results({ sha, ...over })));
  const { DESK_BATCH, DESK_DEFAULT_BRANCH, DESK_GITHUB_HANDLE, DESK_GH_REPO, DESK_LEVERS, ...env } = process.env;
  const r = spawnSync(process.execPath, [VERDICT, ...args, file], { cwd: repo, encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, HOME: join(T, 'home'), DESK_CONFIG: config, DESK_QUEUE: queue, DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(T, 'no-machine.md') } });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
}
const CLEAN = ' p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 ';
const RULE = 'a P2 is carried only from round 2; on round 1 it is fixed, or split to a filed follow-up ticket named in follow_up';
const cliRefusedFor = (o) => { const r = run(o); return r.status === 2 && r.err.includes(RULE) ? r.err.split('does not apply: ')[1] ?? 'no reason' : `exit ${r.status}: ${r.out || r.err}`; };
// The same records read in this process, then the verdict on its answer: why the carry is refused, or
// `clean` where the verdict reads clean with the P2 carried.
const gitRead = (args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout.trim() }; };
const results = (o = {}) => ({ sha: FIXED, round: 1, gaps: 0, skipped_files: 0, seats: [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'codex', vendor: 'codex', status: 'ran' }], findings: [p2()], ...o });
const verdictOf = (r) => { try { return render(r).includes(CLEAN) ? 'clean' : 'not clean'; } catch (e) { return e.message; } };
const refusedFor = ({ sha = FIXED, tries = [conflictTry()], reviews = [review(START)], lines = [] } = {}) => {
  const said = verdictOf(afterConflict(results({ sha }), conflictCarry({ sha, ticket: { fix_tries: tries }, reviews, lines, logins: 'me', git: gitRead })));
  return said.includes(RULE) ? said.split('does not apply: ')[1] ?? 'no reason' : said;
};

// ---- AC1, AC2: a clean head, a recorded conflict try, and only confirmed P2s
{
  const r = run();
  const l = r.out.split('\n');
  t('AC1 the verdict reads clean', [r.status, l[1]?.includes(CLEAN), r.err], [0, true, '']);
  t('AC1 the heading says none block and one is carried', l[2]?.includes('round 1: No P0 or P1 findings; P2 findings carried: 1 at'), true);
  t('AC2 it is still round 1, with no fix range', [l[1]?.endsWith(' round=1 -->'), l[3]], [true, '<!-- desk-review:carried v=1 p2=1 -->']);
  t('AC1 the PR body section lists the finding, and why it was left', run({ args: ['--carried'] }).out.trim().split('\n'), ['### Carried review findings',
    `desk-review round 1 read the whole branch at ${FIXED.slice(0, 7)}, after a merge conflict was resolved. The PR had reviewed clean at ${START.slice(0, 7)} before it, so these P2 findings are left for later.`,
    '- `a.txt:1` a small thing (F1)']);
  const from = { from: START };
  t('AC2 a since, which would narrow the range, is refused', verdictOf(afterConflict(results({ since: START }), from)).includes('round 1 reads the whole branch'), true);
  t('AC1 the round posted at its own head renders again', refusedFor({ reviews: [review(START), review(FIXED)] }), 'clean');
}

// ---- AC3: anything else outstanding, and the round 1 rule is today's
{
  const p1 = p2({ id: 'F2', severity: 'P1', carried: undefined });
  const seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'codex', vendor: 'codex', status: 'died' }];
  const verdict = (o) => verdictOf(afterConflict(results(o), { from: START }));
  const blocks = (o) => { const said = verdict(o); return /and this one also has ([^:]*):/.exec(said)?.[1] ?? said; };
  t('AC3 a P1 beside the P2 stops the carry', blocks({ findings: [p2(), p1] }), 'p1=1');
  t('AC3 so does a P0', blocks({ findings: [p2(), { ...p1, severity: 'P0' }] }), 'p0=1');
  t('AC3 so does a requirement gap', blocks({ gaps: 1 }), 'gaps=1');
  t('AC3 so does a P2 nobody refuted', blocks({ findings: [p2({ result: 'UNREFUTED', refuted_by: undefined })] }), 'unrefuted=1');
  t('AC3 so does a reviewer that did not finish', blocks({ seats }), 'partial=1');
  t('AC3 so does a second P2 left unmarked', blocks({ findings: [p2(), p2({ id: 'F2', carried: undefined })] }), 'p2=1');
  t('AC3 unmarked, the same findings block as before', render(results({ findings: [p2({ carried: undefined }), p1] })).includes(' p0=0 p1=1 p2=1 '), true);
  t('AC3 a P1 can never be carried', verdict({ findings: [p2({ severity: 'P1' })] }).includes('only a P2 can be carried'), true);
}

// ---- AC4: one case per kind of earlier verdict
const at = START.slice(0, 9);
const NONE = `no review verdict is on record for ${at}, the head the conflict repair started from`;
t('AC4 no earlier verdict', refusedFor({ reviews: [] }), NONE);
t('AC4 a verdict for another head', refusedFor({ reviews: [review(OLD)] }), NONE);
t('AC4 a verdict someone else posted', refusedFor({ reviews: [review(START, {}, 'stranger')] }), NONE);
t('AC4 a partial verdict', refusedFor({ reviews: [review(START, { partial: 1 })] }), `before the conflict, its review verdict at ${at} is not clean (partial=1)`);
for (const k of ['p0', 'p1', 'p2', 'deferred', 'gaps', 'unrefuted']) t(`AC4 a verdict with ${k}=1`, refusedFor({ reviews: [review(START, { [k]: 1 })] }), `before the conflict, its review verdict at ${at} is not clean (${k}=1)`);
t('AC4 a clean verdict a later one at that head replaced', refusedFor({ reviews: [review(START), review(START, { p1: 1 })] }), `before the conflict, its review verdict at ${at} is not clean (p1=1)`);
t('AC4 reviews that cannot be read', cliRefusedFor({ reviews: null }), "PR #7's reviews could not be read");
const carriedLine = { ticket: 'T-1', round: 1, reviewer: 'pr', head: START, carried: true, from: OLD };
t('AC4 a clean verdict the pass recorded as carried to that head counts', run({ reviews: [review(OLD)], lines: [carriedLine] }).out.includes(CLEAN), true);
t('AC4 but not where the verdict it came from is not clean', refusedFor({ reviews: [review(OLD, { gaps: 1 })], lines: [carriedLine] }), `before the conflict, its review verdict at ${OLD.slice(0, 9)} is not clean (gaps=1)`);

// ---- AC5: an ordinary round 1 marked as if it followed a conflict
const NO_REPAIR = 'the ticket has no recorded conflict repair';
t('AC5 no conflict try on record', [refusedFor({ tries: [] }), cliRefusedFor({ tries: [] })], [NO_REPAIR, NO_REPAIR]);
t('AC5 a try of another kind', refusedFor({ tries: [conflictTry({ kind: 'review' })] }), NO_REPAIR);
t('AC5 a merged-tree failure is no conflict', refusedFor({ tries: [saved({ check: { command: 'x', output: 'y' } })] }), NO_REPAIR);
t('AC5 a withdrawn try', refusedFor({ tries: [conflictTry({ withdrawn: true })] }), NO_REPAIR);
t('AC5 the head the try started from, with nothing merged', refusedFor({ sha: START }), `${at} is not a recorded conflict repair's head with its base merged in`);
t('AC5 a try whose head is not under the reviewed one', refusedFor({ tries: [conflictTry({ head: 'f'.repeat(40) })] }), `${FIXED.slice(0, 9)} is not a recorded conflict repair's head with its base merged in`);
t('AC5 a branch no ticket has', cliRefusedFor({ branch: 'feat/T-2' }), 'no queue ticket has the branch feat/T-1');
const SEEN = `${FIXED.slice(0, 9)} was already reviewed after the conflict repair, so this is not the first review after it`;
t('AC5 a later round 1, the resolved head already reviewed on the PR', refusedFor({ sha: LATER, reviews: [review(START), review(FIXED)] }), SEEN);
t('AC5 or by a verdict that names it by a short SHA', refusedFor({ sha: LATER, reviews: [review(START), review(FIXED.slice(0, 9))] }), SEEN);
t('AC5 or in the findings record', refusedFor({ sha: LATER, lines: [{ ticket: 'T-1', round: 1, reviewer: 'self', head: FIXED, carried: false }] }), SEEN);
t('AC1 a fix the merge needed, committed after it, is part of that first review', refusedFor({ sha: LATER }), 'clean');
t('AC5 nothing in the results file can claim it', verdictOf(results({ after_conflict: START })), 'unknown field results.after_conflict');

// ---- AC6: a P1 it finds is repaired over rounds 2 and 3, which carry P2s as before
t('AC6 rounds 2 and 3 carry their P2s with no conflict record', [2, 3].map((round) => verdictOf(results({ sha: LATER, round, since: FIXED }))), ['clean', 'clean']);

// ---- AC7: the switch
t('AC7 off: the usual round 1 rule', cliRefusedFor({ row: 'off' }), 'config §3b "Carry P2s after a conflict" is off');
t('AC7 on, as unset', run({ row: 'on' }).status, 0);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
