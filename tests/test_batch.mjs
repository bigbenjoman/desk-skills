// suite: batch (start, discard and archive a feature batch)
// layer: L2
// budget: 400 DS-2103 (each start, discard, admit, plan and transfer is a real command against a real repo; main's worst CI run, 419 CPU s, scaled by the 318 to 281 this suite was cut by on one machine, is 370)
// batch.mjs against a scratch repo with a bare origin, a throwaway HOME and DESK_HOME: start refuses a
// second batch, a second live feature batch and a bad base; discard removes an unstarted batch and
// deletes its branch only when main has all of it; the archive check moves a done-with batch under
// batches/.done/ and hands open ticket PRs to the digest. An epic planned, handed over and closed out
// with --batch beside a live standing batch never writes the standing queue. PR states are injected, so
// no gh runs.
import { appendFileSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// A queue row's record that the person approved a lane C ticket for the batch.
const APPROVED_C = { by: 'ben', at: '2026-12-29T09:00:00.000Z', line: '2026-12-29 Ben: Approved to run in the batch as lane C.' };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-batch-');
const HOME = join(T, 'home');
const DESK_HOME = join(T, 'deskhome');
const SLUG = 'acme__widgets';
const ORIGIN = join(T, 'origin.git');
const REPO = join(T, 'repo');
mkdirSync(HOME, { recursive: true });

const g = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', ORIGIN]);
execFileSync('git', ['init', '-q', '-b', 'main', REPO]);
for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) g(REPO, 'config', k, v);
g(REPO, 'remote', 'add', 'origin', ORIGIN);
g(REPO, 'commit', '-q', '--allow-empty', '-m', 'root');
g(REPO, 'push', '-q', 'origin', 'main', 'main:feat/x-1', 'main:production');
g(REPO, 'switch', '-q', '-c', 'feat/x-2');
g(REPO, 'commit', '-q', '--allow-empty', '-m', 'work main lacks');
g(REPO, 'push', '-q', 'origin', 'feat/x-2');
g(REPO, 'switch', '-q', 'main');
const onOrigin = (b) => g(REPO, 'ls-remote', '--heads', 'origin', `refs/heads/${b}`) !== '';

const config = (push) => {
  const f = join(T, `config-${push}.md`);
  writeFileSync(f, `## 0. Repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${REPO}\` |\n\n## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`git-push\` | Push | \`ask\` | \`${push}\` |\n`);
  return f;
};
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_)/.test(k)));
Object.assign(base, { HOME, DESK_HOME, DESK_CONFIG: config('yes'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_MACHINE: join(T, 'none.md'), DESK_SKILLS_DIR: join(T, 'no-skills') });

const batch = (args, env = {}) => {
  const r = spawnSync('node', [join(BIN, 'batch.mjs'), ...args], { cwd: REPO, encoding: 'utf8', env: { ...base, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
// Runs `code` as a module of its own; -> { code, out, err }.
const run = (code) => {
  const r = spawnSync('node', ['--input-type=module', '-e', code], { cwd: REPO, encoding: 'utf8', env: base });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
// The archive check runs in this process, as it does in the supervisor's (supervisor.mjs imports it and
// calls it on every tick), so this process takes the scratch environment before it loads a desk module.
for (const k of Object.keys(process.env)) if (!(k in base)) delete process.env[k];
Object.assign(process.env, base);
process.chdir(REPO);
const A = await import('../desk/bin/batch.mjs');
const B = await import('../desk/bin/batches.mjs');
const { promotionPr, readQueue } = await import('../desk/bin/batch-state.mjs');
const { SPAWN_ORDER_RULE, KEEP_ORDER_RULE } = await import('../desk/bin/spawn-order.mjs');
const { FLOWS, check: checkPromises } = await import('../desk/bin/promises.mjs');
// archiveCheck for batch `name` with `io` injected, its answer as JSON with `more(batch)` added; -> { out, err }, as run().
const archiveWith = (name, io, more = () => ({})) => {
  try {
    const b = B.listBatches().find((x) => x.name === name);
    return { out: JSON.stringify({ ...A.archiveCheck(b, io), ...more(b) }), err: '' };
  } catch (e) { return { out: '', err: e.stack }; }
};
const namedQ = (n) => join(DESK_HOME, 'repos', SLUG, 'batches', n, 'queue.json');
const namedS = (n) => join(HOME, '.desk-autopilot', SLUG, 'batches', n);
const doneQ = (n) => join(DESK_HOME, 'repos', SLUG, 'batches', '.done', n, 'queue.json');
const doneS = (n) => join(HOME, '.desk-autopilot', SLUG, 'batches', '.done', n);
const readQ = (n) => JSON.parse(readFileSync(namedQ(n), 'utf8'));
const writeQ = (n, q) => { mkdirSync(dirname(namedQ(n)), { recursive: true }); writeFileSync(namedQ(n), JSON.stringify({ version: 1, batch: n, ...q })); };
const listed = () => B.listBatches().map((b) => b.name ?? '-').join(' ');

// AC4: a base that is main, a production branch, or not on origin; checked with no other batch live.
let r;
for (const [b, why] of [['main', 'main is the default branch'], ['production', 'never merges into a production branch'], ['feat/nope', 'feat/nope does not exist on origin'], ['bad..name', 'is not a valid branch name']]) {
  r = batch(['start', 'Z-1', b]);
  t(`AC4 ${b} is refused naming the reason`, r.code === 11 && r.out.includes(why), true);
}
t('AC4 no Z-1 batch was made', existsSync(dirname(namedQ('Z-1'))) || existsSync(namedS('Z-1')), false);

// AC1: a batch for X-1 on its branch, its epic and base set, not handed to the supervisor.
r = batch(['start', 'X-1', 'feat/x-1']);
t('AC1 start exits 0', r.code, 0);
const q1 = existsSync(namedQ('X-1')) ? readQ('X-1') : {};
t('AC1 the X-1 batch has its epic and base', `${q1.batch} ${q1.epic} ${q1.base}`, 'X-1 X-1 feat/x-1');
t('DS-1153 the X-1 batch records when it started', Math.abs(Date.now() - Date.parse(q1.started_at)) < 60_000, true);
t('AC1 it is not handed to the supervisor', q1.supervised, undefined);
t('AC1 it is listed', listed(), '- X-1');
t('AC1 its state folder is made', existsSync(join(namedS('X-1'), 'batch-notes.md')), true);

// AC2: a second start for X-1 is refused naming it.
const before = readFileSync(namedQ('X-1'), 'utf8');
r = batch(['start', 'X-1', 'feat/x-1']);
t('AC2 a second start is refused', r.code, 11);
t('AC2 naming the existing batch', r.out.includes('batch X-1 already exists'), true);
t('AC2 the batch is unchanged', readFileSync(namedQ('X-1'), 'utf8'), before);

// AC3: another epic's batch on X-1's branch is refused; on its own branch it starts beside X-1.
r = batch(['start', 'X-2', 'feat/x-1']);
t('AC3 another epic on X-1\'s branch is refused naming X-1', r.code === 11 && r.out.includes('feature batch X-1 is live on feat/x-1'), true);
t('AC3 no X-2 batch was made', existsSync(namedQ('X-2')), false);
r = batch(['start', 'X-2', 'feat/x-2']);
t('DS-352 AC1 another epic on its own branch starts while X-1 is live', r.code, 0);
t('DS-352 AC1 both are listed', listed(), '- X-1 X-2');
t('DS-352 AC1 X-1 is unchanged', readFileSync(namedQ('X-1'), 'utf8'), before);
t('DS-352 AC1 setup: X-2 is discarded again', batch(['discard', 'X-2']).code, 0);

t('a name that is no batch name is refused', batch(['start', '../x', 'feat/x-1']).code, 11);

// DS-412 AC1: the in-session epic start (/desk-autopilot <EPIC>) refuses a base no copy of a §4 Required
// check's workflow runs on, before it makes anything. gh is a fake serving one ci.yml per ref from $WF.
const WF = join(T, 'wf'), FAKEBIN = join(T, 'fakebin');
mkdirSync(WF, { recursive: true }); mkdirSync(FAKEBIN, { recursive: true });
writeFileSync(join(FAKEBIN, 'gh'), `#!/bin/sh\ncase "$*" in\n  "api repos/"*"/contents/.github/workflows?ref="*) echo .github/workflows/ci.yml ;;\n  "api -H Accept: application/vnd.github.raw repos/"*"/contents/.github/workflows/ci.yml?ref="*) a="$*"; cat "${WF}/\${a##*ref=}.yml" ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
const ci = (ref, branches) => writeFileSync(join(WF, `${ref}.yml`), `name: CI\non:\n  pull_request:\n    branches: [${branches}]\njobs:\n  tests:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n`);
const reqCfg = join(T, 'config-required.md');
writeFileSync(reqCfg, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 4. Toolchain\n\n| Field | Value |\n|---|---|\n| Required checks | \`tests\` |\n`);
const withReq = { DESK_CONFIG: reqCfg, PATH: `${FAKEBIN}:${process.env.PATH}` };
ci('main', 'main, production'); ci('feat%2Fx-2', 'main, production');
r = batch(['start', 'Y-1', 'feat/x-2'], withReq);
t('DS-412 AC1 batch.mjs start refuses a base no copy of the required check\'s workflow runs on, naming the check and its workflow file', r.code === 11 && r.out.includes('no batch started for Y-1: a required check does not run on PRs into feat/x-2, so no child PR could go green: "tests" never runs on PRs into feat/x-2 (workflow trigger: .github/workflows/ci.yml runs on pull requests only into main, production)'), true);
t('DS-412 AC1 before anything is made', existsSync(dirname(namedQ('Y-1'))) || existsSync(namedS('Y-1')), false);
ci('main', "main, 'feat/**'");
r = batch(['start', 'Y-1', 'feat/x-2'], withReq);
t('DS-412 a check only the default branch\'s copy runs is left to the base sync: the batch starts', r.code, 0);
t('DS-412 setup: Y-1 is discarded again', batch(['discard', 'Y-1']).code, 0);
ci('main', 'main'); ci('feat%2Fx-2', "main, 'feat/**'");
t('DS-412 AC3 negative control: a base the workflow triggers on starts', batch(['start', 'Y-1', 'feat/x-2'], withReq).code, 0);
t('DS-412 setup: Y-1 is discarded once more', batch(['discard', 'Y-1']).code, 0);

// AC9: a started ticket, or a batch handed to the supervisor, refuses the discard and removes nothing.
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'X-5': { key: 'X-5', state: 'running' } } });
r = batch(['discard', 'X-1']);
t('AC9 a started ticket refuses the discard', r.code === 11 && r.out.includes('has started tickets (X-5)'), true);
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'X-5': { key: 'X-5', state: 'parked', spawned_at: '2026-10-30T00:00:00Z' } } });
t('AC9 so does one a worker parked', batch(['discard', 'X-1']).code, 11);
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', supervised: true, tickets: { 'X-5': { key: 'X-5', state: 'triaged' } } });
r = batch(['discard', 'X-1']);
t('AC9 a batch handed to the supervisor refuses the discard', r.code === 11 && r.out.includes('handed to the supervisor'), true);
t('AC9 nothing was removed', existsSync(namedQ('X-1')) && existsSync(namedS('X-1')) && onOrigin('feat/x-1'), true);

// DS-1342 AC2: a finished ticket (a base-red repair, done with its PR merged) blocks no discard; one
// still in progress (done, its PR open) refuses it, named.
const repaired = { key: 'base-red-x', state: 'done', spawned_at: '2026-12-03T00:00:00Z', result: { pr: 7 }, merged_at: '2026-12-03T01:00:00Z' };
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'base-red-x': repaired, 'X-6': { key: 'X-6', state: 'done', spawned_at: '2026-12-03T00:00:00Z', result: { pr: 8 } } } });
r = batch(['discard', 'X-1']);
t('DS-1342 AC2 a ticket still in progress refuses the discard, named alone', r.code === 11 && r.out.includes('has started tickets (X-6)'), true);
// Merged once, then reworked: merged_at keeps the first merge, but its new PR is still open.
const reworkedRow = { key: 'X-7', state: 'done', spawned_at: '2026-12-03T00:00:00Z', merged_at: '2026-12-02T00:00:00Z', result: { pr: 9 }, pr_status: { pr: 9, state: 'OPEN', at: '2026-12-03T02:00:00Z' } };
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'base-red-x': repaired, 'X-7': reworkedRow } });
r = batch(['discard', 'X-1']);
t('DS-1342 AC2 a reworked ticket whose new PR is open refuses the discard, named', r.code === 11 && r.out.includes('has started tickets (X-7)'), true);
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'X-7': { ...reworkedRow, pr_status: { pr: 8, state: 'MERGED' } } } });
r = batch(['discard', 'X-1']);
t('DS-1342 AC2 so does one whose status is still the earlier PR\'s', r.code === 11 && r.out.includes('has started tickets (X-7)'), true);
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'base-red-x': repaired } });
r = batch(['discard', 'X-1'], { DESK_CONFIG: config('ask') });
t('DS-1342 AC2 a batch holding only a finished base-red ticket is discarded', r.code === 0 && !existsSync(namedQ('X-1')), true);

// The branch is kept where config §3 git-push is not yes.
writeQ('X-1', { epic: 'X-1', base: 'feat/x-1', tickets: { 'X-5': { key: 'X-5', state: 'triaged' } } });
r = batch(['discard', 'X-1'], { DESK_CONFIG: config('ask') });
t('git-push ask: the batch is removed but the branch kept, saying why', r.code === 0 && !existsSync(namedQ('X-1')) && onOrigin('feat/x-1') && r.out.includes('git-push is "ask"'), true);

// AC8: an unstarted, unsupervised batch is removed, and its branch, with nothing main lacks, deleted.
t('AC8 setup: X-1 starts again', batch(['start', 'X-1', 'feat/x-1']).code, 0);
writeQ('X-1', { ...readQ('X-1'), tickets: { 'X-5': { key: 'X-5', state: 'triaged' } } });
r = batch(['discard', 'X-1']);
t('AC8 discard exits 0', r.code, 0);
t('AC8 its queue and state folders are removed', existsSync(dirname(namedQ('X-1'))) || existsSync(namedS('X-1')), false);
t('AC8 feat/x-1 is deleted from origin', onOrigin('feat/x-1'), false);
t('AC8 the output says so', r.out.includes('feat/x-1 deleted from origin'), true);
t('AC8 the batch is no longer listed', listed(), '-');
t('discarding a batch that does not exist is refused', batch(['discard', 'X-1']).code, 11);

// AC10: a branch with commits main lacks is kept, and the output names it and why.
t('AC10 setup: X-2 starts', batch(['start', 'X-2', 'feat/x-2']).code, 0);
r = batch(['discard', 'X-2']);
t('AC10 the batch is removed', r.code === 0 && !existsSync(namedQ('X-2')), true);
t('AC10 the branch is kept', onOrigin('feat/x-2'), true);
t('AC10 the output names the branch and why', r.out.includes('feat/x-2 kept on origin: it has 1 commit(s) that are not on main'), true);

// An epic's path as /desk-autopilot runs it, beside a live standing batch: every command names the
// epic's batch with --batch, and the standing queue is never written.
const standingQ = join(DESK_HOME, 'repos', SLUG, 'queue.json');
// plan-batch runs queue.mjs from DESK_HOME's bin, as an installed one does.
symlinkSync(BIN, join(DESK_HOME, 'bin'));
const cli =(script, args, env = {}) => {
  const x = spawnSync('node', [join(BIN, script), ...args], { cwd: REPO, encoding: 'utf8', env: { ...base, DESK_JIRA_NAME: 'Me', ...env } });
  return { code: x.status, out: `${x.stdout}${x.stderr}` };
};
mkdirSync(dirname(standingQ), { recursive: true });
writeFileSync(standingQ, JSON.stringify({ version: 1, batch: 'standing-1', supervised: true, approved: { workers: true }, tickets: { 'S-1': { key: 'S-1', state: 'running' } } }));
const standingBefore = readFileSync(standingQ, 'utf8');
// What triage.sh and expand-parent.mjs write for the epic's children, in its batch's state.
const triaged = (epic, keys) => {
  mkdirSync(join(namedS(epic), 'triage'), { recursive: true });
  for (const k of keys) writeFileSync(join(namedS(epic), 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: `feat/${k}`, files_in_scope: [`f/${k}`], unknowns: [], blockers: [] }));
  writeFileSync(join(namedS(epic), 'expansion.json'), JSON.stringify({ parent: epic, containers: {} }));
};
const plan = (epic, keys) => cli('plan-batch.mjs', ['--json', '--batch', epic, ...keys], { AUTOPILOT_WRITE_QUEUE: '1' });

// A declined plan: the batch is discarded, and its branch, holding nothing main lacks, goes from origin.
g(REPO, 'push', '-q', 'origin', 'main:feat/x-5');
t('DS-312 AC4 setup: X-5 starts beside the standing batch', batch(['start', 'X-5', 'feat/x-5', '--batch', 'X-5']).code, 0);
triaged('X-5', ['X-6', 'X-7']);
t('DS-312 AC4 setup: its plan is seeded', plan('X-5', ['X-6', 'X-7']).code, 0);
r = batch(['discard', 'X-5', '--batch', 'X-5']);
t('DS-312 AC4 a declined plan discards the batch', r.code === 0 && !existsSync(dirname(namedQ('X-5'))) && !existsSync(namedS('X-5')), true);
t('DS-312 AC4 and feat/x-5 is gone from origin', onOrigin('feat/x-5'), false);
t('DS-312 AC4 the standing batch is unchanged', readFileSync(standingQ, 'utf8'), standingBefore);

// Children admitted held until their release while the epic's plan waited: seeding the plan keeps each on
// that hold, with the plan's own park under it, and seeds the rest.
g(REPO, 'push', '-q', 'origin', 'main:feat/x-5');
batch(['start', 'X-5', 'feat/x-5', '--batch', 'X-5']);
triaged('X-5', ['X-6', 'X-7', 'X-8']);
const child = (k, more) => { const f = join(namedS('X-5'), 'triage', `${k}.json`); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), ...more })); };
child('X-8', { size: 'XL' });
for (const k of ['X-7', 'X-8']) cli('queue.mjs', ['--batch', 'X-5', 'admit', k, '--by', 'ben', '--until-release']);
r = plan('X-5', ['X-6', 'X-7', 'X-8']);
const { 'X-6': x6, 'X-7': x7, 'X-8': x8 } = readQ('X-5').tickets;
t('DS-1865 a plan with children on hold until their release is seeded whole, asking only about the XL one', `${r.code} ${r.out.includes('queue seeded.')} ${x6?.state} ${x7?.branch} ${x8?.branch}`, '11 true triaged feat/X-7 feat/X-8');
t('DS-1865 each stays on its hold, a park the plan gives it kept under it',
  [x7, x8].map((x) => `${x?.state} ${x?.park?.kind} ${x?.park?.holder} ${/^size XL/.test(x?.park?.own?.question ?? '')}`).join('; '), 'parked capacity ben false; parked capacity ben true');
batch(['discard', 'X-5', '--batch', 'X-5']);

// AC1: expanded and planned with --batch, the children are seeded into the epic's queue only.
g(REPO, 'push', '-q', 'origin', 'main:feat/x-5');
t('DS-312 AC1 setup: X-5 starts again', batch(['start', 'X-5', 'feat/x-5', '--batch', 'X-5']).code, 0);
triaged('X-5', ['X-6', 'X-7']);
r = plan('X-5', ['X-6', 'X-7']);
t('DS-312 AC1 plan-batch --batch X-5 exits 0', r.code, 0);
t('DS-312 AC1 the children are seeded into X-5', Object.keys(readQ('X-5').tickets ?? {}).join(' '), 'X-6 X-7');
t('DS-312 AC1 X-5 keeps its epic and base', `${readQ('X-5').epic} ${readQ('X-5').base}`, 'X-5 feat/x-5');
t('DS-312 AC1 the standing queue is unchanged: its tickets, base and supervised flag', readFileSync(standingQ, 'utf8'), standingBefore);

// AC2: the Stage 3 approvals and the hand-over land on X-5. Standing intake decides from the standing
// queue alone (a batch on a base, or not handed over, admits nothing), and that queue is untouched.
r = cli('queue.mjs', ['--batch', 'X-5', 'set-batch', 'supervised=true', 'approved.workers=true', 'approved.merge=true']);
t('DS-312 AC2 the hand-over exits 0', r.code, 0);
t('DS-312 AC2 X-5 is supervised with its approvals', `${readQ('X-5').supervised} ${readQ('X-5').approved?.workers} ${readQ('X-5').approved?.merge}`, 'true true true');
t('DS-312 AC2 the standing queue is unchanged', readFileSync(standingQ, 'utf8'), standingBefore);
const sq = JSON.parse(readFileSync(standingQ, 'utf8'));
t('DS-312 AC2 so standing intake still finds it handed over and on no base', `${sq.supervised} ${sq.base ?? 'none'}`, 'true none');

// AC3: another epic on X-5's branch is refused, naming X-5, with nothing made.
r = batch(['start', 'X-8', 'feat/x-5', '--batch', 'X-8']);
t('DS-312 AC3 another epic on the live batch\'s branch is refused naming it', r.code === 11 && r.out.includes('feature batch X-5 is live on feat/x-5'), true);
t('DS-312 AC3 nothing is created for it', existsSync(dirname(namedQ('X-8'))) || existsSync(namedS('X-8')), false);
// On its own branch it gets its own slot beside the standing batch and X-5, which are left alone.
g(REPO, 'push', '-q', 'origin', 'main:feat/x-8');
const x5Live = readFileSync(namedQ('X-5'), 'utf8');
r = batch(['start', 'X-8', 'feat/x-8', '--batch', 'X-8']);
t('DS-352 AC1 a second epic starts while X-5 is live', r.code, 0);
t('DS-352 AC1 in its own slot, with its epic and base', `${readQ('X-8').epic} ${readQ('X-8').base}`, 'X-8 feat/x-8');
t('DS-352 AC1 three batches are listed', listed(), '- X-5 X-8');
t('DS-352 AC1 X-5 and the standing queue are unchanged', readFileSync(namedQ('X-5'), 'utf8') === x5Live && readFileSync(standingQ, 'utf8') === standingBefore, true);
rmSync(dirname(namedQ('X-8')), { recursive: true, force: true });
rmSync(namedS('X-8'), { recursive: true, force: true });
// A standing batch still on a feature branch holds that branch as a named batch does.
writeFileSync(standingQ, JSON.stringify({ ...JSON.parse(standingBefore), base: 'feat/x-8' }));
r = batch(['start', 'X-8', 'feat/x-8', '--batch', 'X-8']);
t('an epic on the standing batch\'s branch is refused naming it', r.code === 11 && r.out.includes('the standing batch is live on feat/x-8'), true);
t('and nothing is created for it', existsSync(dirname(namedQ('X-8'))) || existsSync(namedS('X-8')), false);
writeFileSync(standingQ, standingBefore);

// AC5: the close-out records the promotion PR it opened on X-5, where the archive check reads it.
r = cli('queue.mjs', ['--batch', 'X-5', 'set-batch', 'promotion.pr=42']);
t('DS-312 AC5 the promotion PR is recorded on X-5', r.code === 0 && readQ('X-5').promotion?.pr === 42, true);
t('DS-312 AC5 and not on the standing batch', readFileSync(standingQ, 'utf8'), standingBefore);

// DS-1151: the merge driver's owner write names the promotion PR it read, and is refused once the
// record is reset or replaced, so a late clear never recreates a promotion the pass would not reopen.
r = cli('queue.mjs', ['--batch', 'X-5', 'set-batch', '--if-promotion-pr', '42', 'promotion.owner={"pr":42,"owner":"driver"}']);
t('DS-1151 an owner write for the PR the batch holds is written', r.code === 0 && readQ('X-5').promotion?.owner?.owner === 'driver', true);
r = cli('queue.mjs', ['--batch', 'X-5', 'set-batch', '--if-promotion-pr', '41', 'promotion.owner=null']);
t('DS-1151 one for another PR is refused, naming both', r.code !== 0 && r.out.includes('PR 42 now, not 41') && readQ('X-5').promotion?.owner?.owner === 'driver', true);
cli('queue.mjs', ['--batch', 'X-5', 'set-batch', 'promotion=null']);
r = cli('queue.mjs', ['--batch', 'X-5', 'set-batch', '--if-promotion-pr', '42', 'promotion.owner=null']);
t('DS-1151 one landing after the promotion was reset is refused, and no record is recreated', r.code !== 0 && readQ('X-5').promotion === null, true);
cli('queue.mjs', ['--batch', 'X-5', 'set-batch', 'promotion.pr=42']);

// AC7: plain tickets with no epic: Stage 0's init takes the standing slot as before, and X-5 is left alone.
const x5Before = readFileSync(namedQ('X-5'), 'utf8');
r = cli('queue.mjs', ['init', 'plain-1']);
t('DS-312 AC7 init with no --batch writes the standing queue', r.code === 0 && JSON.parse(readFileSync(standingQ, 'utf8')).batch === 'plain-1', true);
t('DS-312 AC7 and leaves the feature batch as it was', readFileSync(namedQ('X-5'), 'utf8'), x5Before);
// The archive checks below start with no named batch live.
rmSync(dirname(namedQ('X-5')), { recursive: true, force: true });
rmSync(namedS('X-5'), { recursive: true, force: true });
rmSync(standingQ, { force: true });

// The archive check, with PR states injected: {pr: state}. Every merged PR merged at MERGED_AT, as OID
// unless `oid` says otherwise.
const MERGED_AT = '2026-10-30T12:00:00Z';
const OID = 'c'.repeat(40);
const prs = (s, oid = OID) => ({ state: (n) => s[n] ?? 'OPEN', mergedAt: (n) => (s[n] === 'MERGED' ? MERGED_AT : null), commit: () => oid });
const archive = (name, states, oid = OID) => archiveWith(name, prs(states, oid));
const res = (x) => { try { return JSON.parse(x.out); } catch { return { err: x.err }; } };
const handed = (n) => { try { return JSON.parse(readFileSync(join(namedS(n), 'handed.json'), 'utf8')); } catch { return {}; } };

// AC6: a running worker keeps the batch, unchanged.
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: { 'X-6': { key: 'X-6', state: 'running' } } });
mkdirSync(namedS('X-3'), { recursive: true });
let qBefore = readFileSync(namedQ('X-3'), 'utf8');
let a = res(archive('X-3', { 9: 'CLOSED' }));
t('AC6 a running worker: not archived', a.archived, false);
t('AC6 the batch is unchanged', readFileSync(namedQ('X-3'), 'utf8') === qBefore && Object.keys(handed('X-3')).length, 0);

// A promotion PR still open, or none yet, keeps the batch too.
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: { 'X-6': { key: 'X-6', state: 'done', result: { pr: 10 } } } });
t('an open promotion PR: not archived', res(archive('X-3', { 9: 'OPEN', 10: 'MERGED' })).archived, false);
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', tickets: { 'X-6': { key: 'X-6', state: 'done', result: { pr: 10 } } } });
t('no promotion PR: not archived', res(archive('X-3', { 10: 'MERGED' })).archived, false);
// A merged slice with children still to merge, or merged after it, is followed by the next one: the
// batch stays. Nothing the pass records is needed to tell, since an idle batch gets no pass.
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: { 'X-6': { key: 'X-6', state: 'triaged' } } });
t('a merged promotion slice with children still to come: not archived', res(archive('X-3', { 9: 'MERGED' })).archived, false);
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: { 'X-6': { key: 'X-6', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T13:00:00Z' } } });
t('a merged promotion slice with a child merged after it: not archived', res(archive('X-3', { 9: 'MERGED', 10: 'MERGED' })).archived, false);

// DS-1153: a base holding nothing main lacks, with no ticket PR open and nothing running or waiting
// to run, is archived once the batch is 7 days old. `ahead` is injected unless left out, when the
// real base on origin is read (feat/e-1 is main's commit, feat/x-2 has one main lacks, feat/x-1 was
// deleted above).
{
  g(REPO, 'push', '-q', 'origin', 'main:feat/e-1');
  const DAY = 86_400_000;
  const NOW = Date.parse('2026-11-30T12:00:00Z');
  const ago = (d) => new Date(NOW - d * DAY).toISOString();
  const emptyQ = (q) => { writeQ('E-1', { epic: 'E-1', base: 'feat/e-1', started_at: ago(8), ...q }); mkdirSync(namedS('E-1'), { recursive: true }); };
  const check = (s, ahead) => res(archiveWith('E-1', { state: (n) => s[n] ?? 'OPEN', mergedAt: () => null, now: new Date(NOW), ...(ahead === undefined ? {} : { ahead: () => ahead }) }));
  const doneTicket = { 'E-2': { key: 'E-2', state: 'done', result: { pr: 20 } } };

  emptyQ({ tickets: { 'E-2': { key: 'E-2', state: 'done', result: { pr: 20 } }, 'E-3': { key: 'E-3', state: 'done', result: { pr: 21 } } } });
  t('DS-1153 AC2 an open child PR: kept', check({ 20: 'CLOSED', 21: 'OPEN' }, 0).archived === false && existsSync(namedQ('E-1')), true);
  t('DS-1153 AC2 an unread child PR state: kept', check({ 20: 'CLOSED', 21: null }, 0).archived, false);
  emptyQ({ tickets: doneTicket });
  t('DS-1153 a base with commits main lacks: kept', check({ 20: 'CLOSED' }, 2).archived, false);
  t('DS-1153 a base that cannot be read: kept', check({ 20: 'CLOSED' }, null).archived, false);
  // Kept untouched: not parked, moved or handed on as a ticket left in a finished batch would be.
  for (const s of ['queued', 'triaged', 'running', 'parked']) {
    emptyQ({ tickets: { ...doneTicket, 'E-4': { key: 'E-4', state: s } } });
    const before = readFileSync(namedQ('E-1'), 'utf8');
    a = check({ 20: 'CLOSED' }, 0);
    t(`DS-1153 a ${s} ticket (running or waiting to run): kept, unchanged`, a.archived === false && readFileSync(namedQ('E-1'), 'utf8') === before
      && !Object.values(handed('E-1')).some((e) => e.ticket === 'E-4'), true);
  }
  emptyQ({ started_at: ago(6), tickets: doneTicket });
  t('DS-1153 a batch under 7 days old: kept', check({ 20: 'CLOSED' }, 0).archived, false);
  emptyQ({ promotion: { pr: 22 }, tickets: doneTicket });
  t('DS-1153 an open promotion PR: kept', check({ 20: 'CLOSED', 22: 'OPEN' }, 0).archived, false);
  t('DS-1153 an unread promotion PR: kept', check({ 20: 'CLOSED', 22: null }, 0).archived, false);
  emptyQ({ base: 'feat/x-2', tickets: doneTicket });
  t('DS-1153 the real base feat/x-2, a commit main lacks: kept', check({ 20: 'CLOSED' }).archived, false);
  emptyQ({ base: 'feat/x-1', tickets: doneTicket });
  t('DS-1153 a real base no longer on origin: kept', check({ 20: 'CLOSED' }).archived, false);

  emptyQ({ tickets: doneTicket });
  a = check({ 20: 'CLOSED' });
  t('DS-1153 AC1 the real base feat/e-1, nothing main lacks and no child PR open: archived', a.archived === true && existsSync(doneQ('E-1')) && !existsSync(namedQ('E-1')), true);
  t('DS-1153 AC1 the log line says why', (a.log ?? []).join(' ').includes('batch E-1 archived: its base feat/e-1 has no commit main lacks, it started over 7 days ago'), true);
  rmSync(dirname(doneQ('E-1')), { recursive: true, force: true });
  rmSync(doneS('E-1'), { recursive: true, force: true });

  // A failed ticket is left behind, as in a finished batch: handed to the digest, holding the archive.
  emptyQ({ tickets: { ...doneTicket, 'E-5': { key: 'E-5', state: 'failed' } } });
  a = check({ 20: 'CLOSED' }, 0);
  t('DS-1153 a failed ticket left in it: kept', a.archived === false && existsSync(namedQ('E-1')), true);
  t('DS-1153 and handed to the digest naming the empty base', Object.values(handed('E-1')).some((e) => e.ticket === 'E-5' && e.text.includes('whose base feat/e-1 has no commit main lacks')), true);
  rmSync(dirname(namedQ('E-1')), { recursive: true, force: true });
  rmSync(namedS('E-1'), { recursive: true, force: true });
}

// AC7: a closed promotion with a ticket PR still open: not archived, and the digest lists the PR.
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: {
  'X-6': { key: 'X-6', state: 'done', result: { pr: 10 } },
  'X-7': { key: 'X-7', state: 'done', result: { pr: 11 } },
  'X-8': { key: 'X-8', state: 'done', result: { pr: 12 } },
} });
a = res(archive('X-3', { 9: 'CLOSED', 10: 'MERGED', 11: 'OPEN', 12: 'OPEN' }));
t('AC7 not archived', a.archived === false && existsSync(namedQ('X-3')), true);
t('AC7 each open PR is handed on', Object.values(handed('X-3')).map((e) => `${e.kind} ${e.ticket}`).sort().join(', '), 'archive X-7, archive X-8');
t('AC7 the report names them', (a.lines ?? []).join(' ').includes('waits on X-7 (PR #11), X-8 (PR #12)'), true);
const qs = run(`const D = await import('${join(BIN, 'digest.mjs')}'); console.log(JSON.stringify(D.openQuestions({ slug: '${SLUG}', state: '${namedS('X-3')}', queue: '${namedQ('X-3')}' })))`);
const listedQs = (() => { try { return JSON.parse(qs.out); } catch { return []; } })();
t('AC7 the digest lists each open PR', listedQs.filter((x) => x.kind === 'archive').map((x) => x.ticket).join(' '), 'X-7 X-8');
t('AC7 naming the PR and the feature branch', listedQs.some((x) => x.text.includes('PR #11 into feat/x-3 is still open') && x.text.includes('promotion PR #9 is closed')), true);
t('and giving the merge that refuses until Codex has read its head', listedQs.some((x) => /: merge it, pinned to its head \(node ~\/\.claude\/desk\/bin\/gate\.mjs may-arm 11 --merge --repo (\S+\/\S+) && gh pr merge 11 --repo \1 --match-head-commit <sha>\), or close it, and the batch/.test(x.text)), true);
a = res(archive('X-3', { 9: 'CLOSED', 10: 'MERGED', 11: 'OPEN', 12: 'OPEN' }));
t('AC7 a second check hands nothing new on', (a.lines ?? []).length, 0);
// A pass's prune leaves the archive's items alone.
t('AC7 a pass does not prune them', run(`const { pruneHanded } = await import('${join(BIN, 'decider.mjs')}'); pruneHanded('${namedS('X-3')}', []); console.log(Object.keys(JSON.parse((await import('node:fs')).readFileSync('${join(namedS('X-3'), 'handed.json')}', 'utf8'))).length)`).out, '2');
a = res(archive('X-3', { 9: 'CLOSED', 10: 'MERGED', 11: 'CLOSED', 12: 'OPEN' }));
t('AC7 a PR closed since is no longer listed', Object.values(handed('X-3')).map((e) => e.ticket).join(' '), 'X-8');

// DS-550: a preview database its pass has still to delete holds the archive, so the record is not
// moved where no pass reads it; with the record gone, the batch archives as below.
mkdirSync(join(namedS('X-3'), 'preview-db'), { recursive: true });
writeFileSync(join(namedS('X-3'), 'preview-db', '12.json'), JSON.stringify({ pr: '12', branch: 'feat/x-8', db: 'feat-x-8', steps: ['create'] }));
a = res(archive('X-3', { 9: 'CLOSED', 10: 'MERGED', 11: 'CLOSED', 12: 'MERGED' }));
t('DS-550 AC3 a preview database still to delete: not archived', a.archived === false && existsSync(namedS('X-3')), true);
t('DS-550 AC3 the report names it', (a.lines ?? []).join(' ').includes('waits on its pass to delete preview database feat-x-8 (PR #12)'), true);
rmSync(join(namedS('X-3'), 'preview-db'), { recursive: true, force: true });

// AC5: promotion merged or closed, nothing running, no ticket PR open: moved under batches/.done/.
qBefore = readFileSync(namedQ('X-3'), 'utf8');
a = res(archive('X-3', { 9: 'CLOSED', 10: 'MERGED', 11: 'CLOSED', 12: 'MERGED' }));
t('AC5 archived', a.archived, true);
t('AC5 its queue is under batches/.done/', existsSync(doneQ('X-3')) && readFileSync(doneQ('X-3'), 'utf8') === qBefore && !existsSync(namedQ('X-3')), true);
t('AC5 so is its state', existsSync(doneS('X-3')) && !existsSync(namedS('X-3')), true);
t('AC5 the log line says why and where', (a.log ?? []).join(' ').includes('batch X-3 archived: its promotion PR #9 is closed'), true);
t('AC5 it is no longer listed', listed(), '-');
// #1311: its finished cloud sessions not recorded archived go to the standing batch's list, since an
// archived batch is not listed.
{
  const cs = (id) => ({ session: `session_${id}`, url: `https://claude.ai/code/session_${id}`, name: `w-ticket-${id}` });
  writeQ('X-31', { epic: 'X-31', base: 'feat/x-31', promotion: { pr: 9 }, tickets: {
    'X-32': { key: 'X-32', state: 'done', location: 'cloud', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z', cloud: cs('g') },
    'X-33': { key: 'X-33', state: 'done', location: 'cloud', result: { pr: 11 }, merged_at: '2026-10-30T11:00:00Z', cloud: cs('h') } } });
  mkdirSync(namedS('X-31'), { recursive: true });
  // The record is the repo's, in the standing batch's state folder, whichever batch answered it.
  const standing = join(HOME, '.desk-autopilot', SLUG, 'cloud-archived.json');
  writeFileSync(standing, JSON.stringify({ sessions: ['session_h'] }));
  a = res(archive('X-31', { 9: 'CLOSED', 10: 'MERGED', 11: 'MERGED' }));
  let pend = [];
  try { pend = JSON.parse(readFileSync(standing, 'utf8')).pending ?? []; } catch { /* none handed */ }
  t('an archived batch hands its unrecorded finished cloud session to the standing batch, and not one recorded archived',
    `${a.archived} ${pend.map((d) => `${d.key}:${d.name}`).join()}`, 'true X-32:w-ticket-g');
  t('and the record stays with the standing batch, out of the archived folder', existsSync(standing) && !existsSync(join(doneS('X-31'), 'cloud-archived.json')), true);
  rmSync(standing, { force: true });
}
// A second batch of the same name archives beside the first, once its last promotion merges: every
// child merged before it, with no pass since to record it (the batch went idle first).
writeQ('X-3', { epic: 'X-3', base: 'feat/x-3', promotion: { pr: 9 }, tickets: { 'X-6': { key: 'X-6', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z' } } });
a = res(archive('X-3', { 9: 'MERGED', 10: 'MERGED' }));
t('AC5 a second X-3 archives beside the first', a.archived === true && existsSync(doneQ('X-3')) && (a.log ?? []).join(' ').includes('.done/X-3.'), true);
t('AC5 a last promotion merged is logged as merged', (a.log ?? []).join(' ').includes('its promotion PR #9 is merged'), true);

// DS-1868: a merge no pass recorded wakes the supervisor for what the standing batch holds behind the epic
// or behind a child, once the merge can be read: as it is recorded, or as the batch is archived.
{
  const exits = join(HOME, '.desk-autopilot', SLUG, 'exits');
  const woken = () => { const got = existsSync(exits) ? readdirSync(exits).map((f) => f.split('.')[0]).sort().join(' ') : ''; rmSync(exits, { recursive: true, force: true }); return got; };
  const behind = (key, by) => ({ key, state: 'parked', held_by: by, held_outside: by, park: { kind: 'hold', question: `held by orchestrator: blocked by ${by}` } });
  mkdirSync(join(HOME, '.desk-autopilot', SLUG), { recursive: true });
  writeFileSync(standingQ, JSON.stringify({ version: 1, batch: 's', tickets: { 'S-1': behind('S-1', 'W-2'), 'S-2': behind('S-2', 'W-1'), 'S-3': behind('S-3', 'S-9') } }));
  const child = (more = {}) => ({ 'W-2': { key: 'W-2', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z', ...more } });
  const put = (q) => { writeQ('W-1', { epic: 'W-1', base: 'feat/w-1', promotion: { pr: 9 }, ...q }); mkdirSync(namedS('W-1'), { recursive: true }); };
  const gone = () => { for (const d of [namedQ('W-1'), doneQ('W-1')]) rmSync(dirname(d), { recursive: true, force: true }); for (const d of [namedS('W-1'), doneS('W-1')]) rmSync(d, { recursive: true, force: true }); };
  woken();

  put({ tickets: child({ follow_on: [{ step: 'check on staging', row: 'staging-write' }] }) });
  a = res(archive('W-1', { 9: 'MERGED', 10: 'MERGED' }));
  t('DS-1868 an epic PR a person merged is recorded with its commit and wakes both, though the batch still waits', `${a.archived} ${readQ('W-1').promotion?.merged_at} ${readQ('W-1').promotion?.merge_commit} ${woken()}`, `false ${MERGED_AT} ${OID} S-1 S-2`);
  archive('W-1', { 9: 'MERGED', 10: 'MERGED' }, 'd'.repeat(40));
  t('DS-1868 and the next tick wakes nothing again, nor asks for the commit', `${woken()} ${readQ('W-1').promotion_commits ?? 'none'}`, ' none');
  gone();

  // A commit that does not read leaves the merge recorded, and a later tick fills it in where
  // promotionPr, and so revert-first.mjs, reads it.
  const landing = () => { const q = readQ('W-1'); return promotionPr(q, q.tickets['W-2']); };
  for (const [form, more] of [['an epic PR', {}], ['a feature batch\'s last promotion', { feature: true }]]) {
    put({ ...more, tickets: child({ follow_on: [{ step: 'check on staging', row: 'staging-write' }] }) });
    archive('W-1', { 9: 'MERGED', 10: 'MERGED' }, null);
    const first = landing();
    archive('W-1', { 9: 'MERGED', 10: 'MERGED' });
    t(`DS-1868 ${form} whose commit did not read is recorded, and the next tick fills the commit in`, `${first.merged_at} ${first.merge_commit} ${landing().merge_commit} ${woken()}`, `${MERGED_AT} null ${OID} S-1 S-2`);
    gone();
  }

  put({ feature: true, promotion: { pr: 9, slice: 2, merged: [{ pr: 8, slice: 1, merged_at: '2026-10-29T12:00:00Z' }] }, tickets: child() });
  a = res(archive('W-1', { 9: 'MERGED', 10: 'MERGED' }));
  t('DS-1868 a feature batch\'s last promotion is recorded as a pass records it, and wakes both', `${a.archived} ${existsSync(doneQ('W-1')) && JSON.stringify(JSON.parse(readFileSync(doneQ('W-1'), 'utf8')).promotion.merged?.[1])} ${woken()}`,
    `true ${JSON.stringify({ pr: 9, slice: 2, merged_at: MERGED_AT, merge_commit: OID })} S-1 S-2`);
  gone();

  // A feature batch's merge that was not its last, a child being parked or finished with nothing merged:
  // it wakes both once and is not recorded as a slice, which a pass does as it opens the next.
  for (const [what, other] of [['parked', { state: 'parked', park: { question: 'which copy?' } }], ['finished with nothing merged', { state: 'done', result: { summary: 'nothing to change' } }]]) {
    put({ feature: true, tickets: { ...child(), 'W-3': { key: 'W-3', ...other } } });
    a = res(archive('W-1', { 9: 'MERGED', 10: 'MERGED' }));
    t(`DS-1868 a promotion merged with a child ${what} wakes both and is not recorded as the last`, `${a.archived} ${readQ('W-1').promotion.merged ?? 'none'} ${JSON.stringify(readQ('W-1').promotion.landed)} ${woken()}`,
      `false none ${JSON.stringify({ pr: 9, merged_at: MERGED_AT })} S-1 S-2`);
    archive('W-1', { 9: 'MERGED', 10: 'MERGED' });
    const again = woken();
    // As pass/promotion-pr.mjs opening records it, with the next slice's PR.
    cli('queue.mjs', ['--batch', 'W-1', 'set-batch', `promotion=${JSON.stringify({ pr: 12, slice: 2, since: MERGED_AT, merged: [{ pr: 9, slice: 1, merged_at: MERGED_AT, merge_commit: OID }] })}`]);
    t(`DS-1868 and neither the next tick nor the pass recording it wakes again (${what})`, `${again}|${woken()}`, '|');
    gone();
  }
  // The parked child dropped since: the merge is the last after all, and is recorded so.
  put({ feature: true, promotion: { pr: 9, landed: { pr: 9, merged_at: MERGED_AT } }, tickets: child() });
  a = res(archive('W-1', { 9: 'MERGED', 10: 'MERGED' }));
  t('DS-1868 a merge that becomes the last is recorded as the last, and wakes nothing again', `${a.archived} ${existsSync(doneQ('W-1')) && JSON.parse(readFileSync(doneQ('W-1'), 'utf8')).promotion.merged?.[0]?.merge_commit} ${woken()}`, `true ${OID} `);
  gone();
  // An epic PR merged with a child parked is recorded as the merge driver records it: a ticket held
  // behind the epic is released from that record (batches.mjs epicMerged).
  put({ tickets: { ...child(), 'W-3': { key: 'W-3', state: 'parked', park: { question: 'which copy?' } } } });
  a = res(archive('W-1', { 9: 'MERGED', 10: 'MERGED' }));
  t('DS-1868 an epic PR merged with a child parked is recorded and wakes both', `${a.archived} ${readQ('W-1').promotion.merged_at} ${readQ('W-1').promotion.merge_commit} ${woken()}`, `false ${MERGED_AT} ${OID} S-1 S-2`);
  gone();
  // A live pass records the merge itself, and its unwritten changes to the record must not meet this one.
  put({ feature: true, tickets: { ...child(), 'W-3': { key: 'W-3', state: 'parked', park: { question: 'which copy?' } } } });
  writeFileSync(join(namedS('W-1'), 'orchestrator.lock'), JSON.stringify({ pid: process.pid }));
  archive('W-1', { 9: 'MERGED', 10: 'MERGED' });
  t('DS-1868 a live pass is left to record the merge', `${JSON.stringify(readQ('W-1').promotion)} ${woken()}`, '{"pr":9} ');
  gone();

  const with_ = (o) => res(archiveWith('W-1', { state: () => 'MERGED', mergedAt: () => MERGED_AT, commit: () => null, ...o }));
  put({ tickets: child() });
  a = with_({ record: () => 'the queue is locked' });
  t('DS-1868 a merge that could not be recorded wakes both as the batch is archived', `${a.archived} ${woken()}`, 'true S-1 S-2');
  gone();

  put({ promotion: null, started_at: '2026-10-01T00:00:00Z', tickets: child() });
  a = with_({ ahead: () => 0 });
  t('DS-1868 a base that reached main with no promotion PR wakes what waits on its child', `${a.archived} ${woken()}`, 'true S-1');
  gone();

  put({ tickets: child() });
  a = res(archive('W-1', { 9: 'CLOSED', 10: 'MERGED' }));
  t('DS-1868 a closed promotion landed nothing, and wakes nothing', `${a.archived} ${woken()}`, 'true ');
  gone();
  rmSync(standingQ, { force: true });
}

// DS-784: a child whose follow-on steps needs-you held until the last promotion merged keeps the batch,
// stamped with that merge so needs-you lists it, and the batch is archived once the steps are done.
const stepsLeft = { key: 'X-13', state: 'done', result: { pr: 13 }, merged_at: '2026-10-30T11:00:00Z', follow_on: [{ step: 'check on staging', row: 'staging-write' }] };
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-13': stepsLeft } });
mkdirSync(namedS('X-12'), { recursive: true });
a = res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' }));
const readyMark = (n) => existsSync(join(namedS(n), 'archive-ready.json'));
t('a batch waiting on follow-on steps is not marked ready to archive', readyMark('X-12'), false);
writeFileSync(join(namedS('X-12'), 'orchestrator.lock'), JSON.stringify({ pid: process.pid }));
t('nor logged as ready while a pass holds it', (res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' })).lines ?? []).join(' ').includes('ready to archive'), false);
rmSync(join(namedS('X-12'), 'orchestrator.lock'));
t('DS-784 follow-on steps not run: not archived', a.archived === false && existsSync(namedQ('X-12')), true);
t('DS-784 the child is stamped with the promotion merge', readQ('X-12').tickets['X-13'].promoted_at, MERGED_AT);
t('DS-784 the report says what the batch waits on', (a.lines ?? []).join(' ').includes('waits on the follow-on steps of X-13'), true);
t('DS-784 a second check stamps nothing new and says nothing', (res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' })).lines ?? []).length, 0);
writeQ('X-12', { ...readQ('X-12'), tickets: { 'X-13': { ...readQ('X-12').tickets['X-13'], follow_on_done: '2026-10-30T14:00:00Z' } } });
// A blind audit its pass spawned into the batch's folder, not yet recorded, holds the archive.
const auditQ = join(HOME, '.desk-autopilot', SLUG, 'audit-queue.json');
mkdirSync(dirname(auditQ), { recursive: true });
writeFileSync(auditQ, JSON.stringify({ items: { 'X-13': { ticket: 'X-13', key: 'audit.X-13', state: 'running', state_dir: namedS('X-12') } } }));
a = res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' }));
t('a blind audit running from the batch\'s folder: not archived, naming it', a.archived === false && existsSync(namedQ('X-12')) && (a.lines ?? []).join(' ').includes('the blind audit of X-13, not yet recorded'), true);
rmSync(auditQ, { force: true });
t('DS-784 once they are done, it is archived', res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' })).archived, true);
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-13': stepsLeft } });
t('DS-784 a closed promotion never took them out, so it archives as before', res(archive('X-12', { 9: 'CLOSED', 13: 'MERGED' })).archived, true);
// A child an earlier slice promoted is stamped with that slice's merge, not the last one's.
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9, merged: [{ pr: 7, slice: 1, merged_at: '2026-10-29T12:00:00Z' }] },
  tickets: { 'X-13': { ...stepsLeft, merged_at: '2026-10-29T11:00:00Z' } } });
res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' }));
t('DS-784 an earlier slice\'s child keeps the age that slice gave it', readQ('X-12').tickets['X-13'].promoted_at, '2026-10-29T12:00:00.000Z');
// DS-785: a child whose review's post-merge criteria no pass has made follow-on steps yet keeps the
// batch too, so they are not archived away unseen; once a pass has read them, it archives.
const owedSteps = { key: 'X-13', state: 'done', result: { pr: 13 }, merged_at: '2026-10-30T11:00:00Z', pr_status: { pr: 13, state: 'MERGED', post_merge: [{ step: 'check on production' }] } };
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-13': owedSteps } });
t('DS-785 a child still owed its post-merge steps keeps the batch', res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' })).archived, false);
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-13': { ...owedSteps, post_merge_read: 13 } } });
t('DS-785 once a pass has read them, it archives', res(archive('X-12', { 9: 'MERGED', 13: 'MERGED' })).archived, true);
rmSync(dirname(namedQ('X-12')), { recursive: true, force: true });

// DS-1395: a PR the queue records as merged or closed is never read again, and a batch whose promotion
// is recorded merged archives on the tick. `counted` injects GitHub reads that count each PR asked.
{
  const counted = (name, s) => {
    const asked = [];
    return res(archiveWith(name, { state: (n) => { asked.push(String(n)); return s[n] ?? 'OPEN'; }, mergedAt: (n) => { asked.push(`at ${n}`); return s[n] === 'MERGED' ? MERGED_AT : null; }, commit: (n) => { asked.push(`commit ${n}`); return null; } }, () => ({ asked })));
  };
  const before = '2026-10-30T11:00:00Z';
  mkdirSync(namedS('R-1'), { recursive: true });
  // AC1 + AC2: the last promotion and every ticket PR recorded merged or closed: no read, archived.
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9, merged: [{ pr: 9, slice: 1, merged_at: MERGED_AT }] }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: before },
    'R-3': { key: 'R-3', state: 'done', result: { pr: 21 }, merged_at: before, pr_status: { pr: 21, state: 'MERGED', merged_at: before } },
    'R-4': { key: 'R-4', state: 'done', result: { pr: 22 }, pr_status: { pr: 22, state: 'CLOSED' } },
    'R-5': { key: 'R-5', state: 'done', result: { summary: 'nothing to change' } },
  } });
  a = counted('R-1', {});
  t('DS-1395 AC1 PRs the queue records merged or closed are not read', (a.asked ?? ['unread']).join(' '), '');
  t('DS-1395 AC2 a last promotion recorded merged, every ticket finished: archived on the tick', a.archived === true && existsSync(doneQ('R-1')), true);
  rmSync(dirname(doneQ('R-1')), { recursive: true, force: true });
  rmSync(doneS('R-1'), { recursive: true, force: true });
  // AC2: an epic batch's epic PR recorded merged (promotion.merged_at), with a ticket closed unmerged.
  mkdirSync(namedS('R-1'), { recursive: true });
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9, merged_at: MERGED_AT }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: before },
    'R-4': { key: 'R-4', state: 'done', result: { pr: 22 }, pr_status: { pr: 22, state: 'CLOSED' } },
  } });
  a = counted('R-1', {});
  t('DS-1395 AC2 an epic PR recorded merged, a ticket closed unmerged: archived with no read', `${a.archived} ${(a.asked ?? ['unread']).join(' ')}`, 'true ');
  rmSync(dirname(doneQ('R-1')), { recursive: true, force: true });
  rmSync(doneS('R-1'), { recursive: true, force: true });
  // A ticket recorded merged after the promotion still has to be promoted: kept, still with no read.
  mkdirSync(namedS('R-1'), { recursive: true });
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9, merged: [{ pr: 9, slice: 1, merged_at: MERGED_AT, merge_commit: OID }] }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: '2026-10-30T13:00:00Z' },
  } });
  a = counted('R-1', {});
  t('DS-1395 a ticket merged after the recorded promotion: kept, with no read', `${a.archived} ${(a.asked ?? ['unread']).join(' ')}`, 'false ');
  // An epic PR recorded merged with a child still queued: the child opens the next epic PR, so the batch
  // is kept and the child is neither moved nor parked.
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9, merged_at: MERGED_AT }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: before },
    'R-6': { key: 'R-6', state: 'queued' },
  } });
  a = counted('R-1', {});
  t('DS-1395 an epic PR recorded merged, a child still queued: kept, the child left queued', `${a.archived} ${readQ('R-1').tickets['R-6'].state}`, 'false queued');
  // A reworked ticket whose later PR merged after the epic PR (merge.at) still has to be promoted, even
  // with a no-PR ticket beside it.
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9, merged_at: MERGED_AT, merge_commit: OID }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 23 }, merged_at: before, merged_pr: [20], merge: { pr: 23, at: '2026-10-30T13:00:00Z' },
      pr_status: { pr: 23, state: 'MERGED', merged_at: '2026-10-30T13:00:00Z' } },
    'R-5': { key: 'R-5', state: 'done', result: { summary: 'nothing to change' } },
  } });
  a = counted('R-1', {});
  t('DS-1395 a rework merged after the recorded epic PR: kept, with no read', `${a.archived} ${(a.asked ?? ['unread']).join(' ')}`, 'false ');
  // AC4: a PR the queue records as open is still read.
  writeQ('R-1', { epic: 'R-1', base: 'feat/r-1', promotion: { pr: 9 }, tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, pr_status: { pr: 20, state: 'OPEN' } },
  } });
  a = counted('R-1', { 9: 'CLOSED', 20: 'OPEN' });
  t('DS-1395 AC4 a promotion and a ticket PR recorded open are read', [...new Set(a.asked ?? [])].sort().join(' '), '20 9');
  rmSync(dirname(namedQ('R-1')), { recursive: true, force: true });
  rmSync(namedS('R-1'), { recursive: true, force: true });

  // AC3: batches.mjs finished, as the supervisor and intake call it, asks gh nothing for a batch whose
  // PRs are recorded merged or closed, and still asks for one recorded open. gh is a fake logging each call.
  const GHLOG = join(T, 'gh-1395.log'), GHBIN = join(T, 'gh-1395');
  mkdirSync(GHBIN, { recursive: true });
  writeFileSync(join(GHBIN, 'gh'), `#!/bin/sh\necho "$*" >> "${GHLOG}"\necho OPEN\n`, { mode: 0o755 });
  const fin = (q) => {
    rmSync(GHLOG, { force: true });
    const src = `import * as B from '${join(BIN, 'batches.mjs')}'; console.log(B.finished(${JSON.stringify(q)}));`;
    const x = spawnSync('node', ['--input-type=module', '-e', src], { cwd: REPO, encoding: 'utf8', env: { ...base, PATH: `${GHBIN}:${process.env.PATH}` } });
    return `${x.stdout.trim()} ${existsSync(GHLOG) ? readFileSync(GHLOG, 'utf8').trim().split('\n').length : 0}`;
  };
  t('DS-1395 AC3 a batch with every PR recorded merged or closed: finished, 0 gh calls', fin({ tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: before },
    'R-4': { key: 'R-4', state: 'done', result: { pr: 22 }, pr_status: { pr: 22, state: 'CLOSED' } } } }), 'true 0');
  t('DS-1395 AC4 a ticket PR recorded open is still read', fin({ tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, pr_status: { pr: 20, state: 'OPEN' } } } }), 'false 1');
  // A ticket done on another repo's PR #20 never speaks for this repo's open PR #20.
  t('DS-1395 another repo\'s merged PR of the same number: this repo\'s is still read', fin({ tickets: {
    'R-2': { key: 'R-2', state: 'done', result: { pr: 20 }, merged_at: before, pr_status: { pr: 20, state: 'MERGED', url: 'https://github.com/other/repo/pull/20' } },
    'R-6': { key: 'R-6', state: 'done', result: { pr: 20 }, pr_status: { pr: 20, state: 'OPEN' } } } }), 'false 1');
  // A PR the pass still owes a reopen may be open again, so it is read.
  t('DS-1395 a PR recorded closed that owes a reopen is read', fin({ tickets: {
    'R-4': { key: 'R-4', state: 'done', result: { pr: 22 }, reopening: 22, pr_status: { pr: 22, state: 'CLOSED' } } } }), 'false 1');
}

// DS-523 AC3: a ticket left in a batch ready to archive is never archived with it. After a last
// promotion a pass recorded, one admitted since moves to the standing batch, and the archive line names it.
const standingLive = JSON.stringify({ version: 1, batch: 'standing-2', supervised: true, tickets: { 'S-1': { key: 'S-1', state: 'running' } } });
writeFileSync(standingQ, standingLive);
const lastRecorded = { pr: 9, merged: [{ pr: 9, slice: 1, merged_at: MERGED_AT }] };
writeQ('X-9', { epic: 'X-9', base: 'feat/x-9', promotion: lastRecorded, tickets: {
  'X-10': { key: 'X-10', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z' },
  'X-11': { key: 'X-11', state: 'triaged' },
} });
mkdirSync(join(namedS('X-9'), 'triage'), { recursive: true });
// A child of the epic itself (DS-1138: transfer lets the archive move it, as it always has).
writeFileSync(join(namedS('X-9'), 'triage', 'X-11.json'), JSON.stringify({ ticket: 'X-11', type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: 'fix/X-11', files_in_scope: ['f/X-11'], unknowns: [], blockers: [], epic: { key: 'X-9' } }));
a = res(archive('X-9', { 9: 'MERGED', 10: 'MERGED' }));
t('DS-523 AC3 a ticket left after the last promotion: the batch is archived', a.archived, true);
t('DS-523 AC3 the ticket is in the standing batch', JSON.parse(readFileSync(standingQ, 'utf8')).tickets['X-11']?.state, 'triaged');
t('DS-523 AC3 and not in the archived queue', JSON.parse(readFileSync(doneQ('X-9'), 'utf8')).tickets['X-11'], undefined);
t('DS-523 AC3 the archive line names it', (a.log ?? []).join(' ').includes('moved X-11 to the standing batch'), true);
// DS-784: a batch kept for follow-on steps still moves a ticket left behind, so no pass starts it there.
writeQ('X-17', { epic: 'X-17', base: 'feat/x-17', promotion: lastRecorded, tickets: {
  'X-18': { key: 'X-18', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z', follow_on: [{ step: 'check on staging', row: 'staging-write' }] },
  'X-19': { key: 'X-19', state: 'triaged' },
} });
mkdirSync(join(namedS('X-17'), 'triage'), { recursive: true });
writeFileSync(join(namedS('X-17'), 'triage', 'X-19.json'), JSON.stringify({ ticket: 'X-19', type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: 'fix/X-19', files_in_scope: ['f/X-19'], unknowns: [], blockers: [] }));
a = res(archive('X-17', { 9: 'MERGED', 10: 'MERGED' }));
t('DS-784 kept for its follow-on steps: not archived', a.archived === false && existsSync(namedQ('X-17')), true);
t('DS-784 the ticket left behind is moved to the standing batch all the same', `${JSON.parse(readFileSync(standingQ, 'utf8')).tickets['X-19']?.state} ${readQ('X-17').tickets['X-19']}`, 'triaged undefined');
t('DS-784 and the report says so', (a.lines ?? []).join(' ').includes('moved X-19 to the standing batch, and waits on follow-on steps'), true);
rmSync(dirname(namedQ('X-17')), { recursive: true, force: true });
rmSync(namedS('X-17'), { recursive: true, force: true });
// DS-568: moved into a batch where its open blocker is parked as the person's step, a ticket merges after
// that step rather than losing the hold: nothing builds the step, so it is no build hold either.
const withStep = JSON.parse(readFileSync(standingQ, 'utf8'));
withStep.tickets['S-20'] = { key: 'S-20', state: 'parked', park: { question: "the person's step: labelled ben-step (config §4 Person-step labels), so no worker can do it" } };
writeFileSync(standingQ, JSON.stringify(withStep));
writeQ('X-30', { epic: 'X-30', base: 'feat/x-30', promotion: lastRecorded, tickets: {
  'X-31': { key: 'X-31', state: 'done', result: { pr: 10 }, merged_at: '2026-10-30T11:00:00Z' },
  'X-32': { key: 'X-32', state: 'triaged' },
  'X-33': { key: 'X-33', state: 'triaged' },
} });
mkdirSync(join(namedS('X-30'), 'triage'), { recursive: true });
writeFileSync(join(namedS('X-30'), 'triage', 'X-32.json'), JSON.stringify({ ticket: 'X-32', type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: 'fix/X-32', files_in_scope: ['f/X-32'], unknowns: [], blockers: [{ key: 'S-20', category: 'new' }] }));
writeFileSync(join(namedS('X-30'), 'triage', 'X-33.json'), JSON.stringify({ ticket: 'X-33', type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: 'fix/X-33', files_in_scope: ['f/X-33'], unknowns: [], blockers: [{ key: 'S-20', category: 'new' }],
  blocker_needs: { 'S-20': { needs: 'build', why: 'the build reads the images' } } }));
a = res(archive('X-30', { 9: 'MERGED', 10: 'MERGED' }));
const moved32 = JSON.parse(readFileSync(standingQ, 'utf8')).tickets['X-32'];
t('DS-568 a ticket moved to a batch where its blocker is the person\'s step merges after it, held by nothing', `${a.archived} ${moved32?.state} ${moved32?.held_by} ${moved32?.merge_after}`, 'true triaged null S-20');
const moved33 = JSON.parse(readFileSync(standingQ, 'utf8')).tickets['X-33'];
t('DS-687 one moved there whose triage calls that step needed to build is held behind it, not merged after it', `${moved33?.state} ${moved33?.held_by} ${moved33?.merge_after}`, 'parked S-20 undefined');
// With no record, a merged slice and a ticket still to come is not the last: nothing moves.
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-13': { key: 'X-13', state: 'queued' } } });
mkdirSync(namedS('X-12'), { recursive: true });
a = res(archive('X-12', { 9: 'MERGED' }));
t('DS-523 a merged slice no pass recorded as last: not archived, nothing moved', a.archived === false && readQ('X-12').tickets['X-13']?.state === 'queued', true);
// A refused move, or a closed promotion, hands the ticket to the digest and holds the archive.
const archiveMove = (name, states, why) => archiveWith(name, { ...prs(states), move: () => why });
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: lastRecorded, tickets: { 'X-13': { key: 'X-13', state: 'triaged' } } });
a = res(archiveMove('X-12', { 9: 'MERGED' }, 'the standing batch is not running'));
t('DS-523 AC3 a refused move: not archived', a.archived === false && existsSync(namedQ('X-12')), true);
t('DS-523 AC3 the ticket is handed to the digest with the reason', Object.values(handed('X-12')).some((e) => e.kind === 'archive' && e.ticket === 'X-13' && e.text.includes('the standing batch is not running')), true);
t('DS-523 AC3 the report names it', (a.lines ?? []).join(' ').includes('waits on X-13'), true);
t('DS-523 AC3 a handed ticket ready to run is parked, so no pass starts it', readQ('X-12').tickets['X-13']?.state === 'parked' && readQ('X-12').tickets['X-13']?.park?.question.includes('the standing batch is not running'), true);
a = res(archiveMove('X-12', { 9: 'MERGED' }, 'still refused'));
t('DS-523 AC3 a second check hands nothing new on', (a.lines ?? []).length === 0 && Object.keys(handed('X-12')).length === 1, true);
// A hold outside every batch is the person's to move with: that ticket is handed on, never moved.
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: lastRecorded, tickets: {
  'X-15': { key: 'X-15', state: 'parked', held_by: 'OUT-1', held_outside: 'OUT-1', park: { question: 'held by orchestrator: blocked by OUT-1', since: MERGED_AT } },
  'X-16': { key: 'X-16', state: 'parked', park: { question: 'which copy?', since: MERGED_AT, clears_when: 'pr 5 merged' } },
  'X-17': { key: 'X-17', state: 'parked', lane: 'A', park: { question: 'size XL: split it', since: MERGED_AT } },
} });
a = res(archiveMove('X-12', { 9: 'MERGED' }, null));
t('DS-523 AC3 a ticket held outside every batch is not moved', a.archived === false && readQ('X-12').tickets['X-15']?.held_outside === 'OUT-1', true);
t('DS-523 AC3 and is handed on naming its hold', Object.values(handed('X-12')).some((e) => e.ticket === 'X-15' && e.text.includes('held behind OUT-1 outside every batch')), true);
// A hold or a clears-when a pass would release with no person is replaced by the archive's own park.
const p15 = readQ('X-12').tickets['X-15']?.park ?? {};
t('DS-523 AC3 a held leftover is parked under the archive, no longer a hold', p15.question?.startsWith('left in batch X-12 after its promotion PR #9 merged') && p15.question.includes('it was parked: held by orchestrator'), true);
const p16 = readQ('X-12').tickets['X-16']?.park ?? {};
t('DS-523 AC3 a leftover parked for its own reason loses its clears-when, keeping its question', p16.clears_when === undefined && p16.question?.includes('it was parked: which copy?'), true);
a = res(archiveMove('X-12', { 9: 'MERGED' }, null));
t('DS-523 AC3 the archive\'s own park is not parked again', readQ('X-12').tickets['X-16']?.park?.question === p16.question, true);
// The archive's park hides an earlier one's start (a size park here), so the guards read its own prefix:
// no requeue, recorded condition, decider take or pass release starts a leftover in the finished batch.
const p17 = readQ('X-12').tickets['X-17']?.park ?? {};
t('DS-523 AC3 a size-parked leftover is parked under the archive', p17.question?.startsWith('left in batch X-12') && p17.question.includes('it was parked: size XL'), true);
for (const k of ['X-16', 'X-17']) {
  r = cli('queue.mjs', ['--batch', 'X-12', 'requeue', k]);
  t(`DS-523 AC3 requeue refuses ${k} left in the finished batch, naming the move`, r.code !== 0 && r.out.includes(`queue.mjs --batch X-12 transfer ${k} standing`) && readQ('X-12').tickets[k]?.state === 'parked', true);
}
r = cli('queue.mjs', ['--batch', 'X-12', 'clears-when', 'X-16', 'pr 5 merged']);
t('DS-523 AC3 clears-when refuses a leftover', r.code !== 0 && r.out.includes('transfer X-16 standing') && readQ('X-12').tickets['X-16']?.park?.clears_when === undefined, true);
r = run(`const S = await import('${join(BIN, 'batch-state.mjs')}'); const Dc = await import('${join(BIN, 'decider.mjs')}');
  const q = ${JSON.stringify(p17.question ?? '')};
  console.log(S.leftPark({ state: 'parked', park: { question: q } }), Dc.presort([{ kind: 'parked', lane: 'A', ticket: 'X-17', text: q }]).hand.length)`);
t('DS-523 AC3 leftPark reads it, and the decider hands it to the person', r.out, 'true 1');
const onHold = { key: 'X-21', state: 'parked', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', from: 'triaged', until_release: true, since: MERGED_AT } };
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: lastRecorded, tickets: { 'X-21': onHold } });
a = res(archiveMove('X-12', { 9: 'MERGED' }, 'still refused'));
t('DS-1865 a leftover on hold until its release whose move is refused is handed on, still on that hold',
  `${Object.values(handed('X-12')).some((e) => e.ticket === 'X-21' && e.text.includes('still refused'))} ${readQ('X-12').tickets['X-21']?.park?.kind} ${(a.lines ?? []).join(' ').includes('could not be parked')}`, 'true capacity false');
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: { 'X-14': { key: 'X-14', state: 'failed' } } });
a = res(archiveMove('X-12', { 9: 'CLOSED' }, null));
t('DS-523 AC3 a closed promotion: its left ticket is handed on, not moved', a.archived === false && !!readQ('X-12').tickets['X-14'] && Object.values(handed('X-12')).some((e) => e.ticket === 'X-14' && e.text.includes('was closed')), true);
t('DS-523 AC3 and the item of a ticket no longer left is dropped', Object.values(handed('X-12')).some((e) => e.ticket === 'X-13'), false);
writeQ('X-12', { epic: 'X-12', base: 'feat/x-12', promotion: { pr: 9 }, tickets: {} });
a = res(archive('X-12', { 9: 'CLOSED' }));
t('DS-523 AC3 once it is dropped the batch archives and its item goes', a.archived === true && existsSync(doneQ('X-12')), true);

// A pass or merge driver still holding the batch keeps it for the next tick.
writeQ('X-4', { epic: 'X-4', base: 'feat/x-4', promotion: { pr: 9 }, tickets: {} });
mkdirSync(namedS('X-4'), { recursive: true });
writeFileSync(join(namedS('X-4'), 'orchestrator.lock'), JSON.stringify({ pid: process.pid }));
a = res(archive('X-4', { 9: 'MERGED' }));
t('a live pass keeps the batch for the next tick', a.archived === false && existsSync(namedQ('X-4')) && (a.lines ?? []).join(' ').includes('a pass (pid'), true);
const readyFile = join(namedS('X-4'), 'archive-ready.json');
t('a batch held only by a pass is marked ready', existsSync(readyFile), true);
const marked = readFileSync(readyFile, 'utf8');
res(archive('X-4', { 9: 'MERGED' }));
t('a later tick keeps the time it became ready', readFileSync(readyFile, 'utf8'), marked);
archiveWith('X-4', { state: () => null, mergedAt: () => null });
t('an unread promotion PR keeps the mark', readyMark('X-4'), true);
res(archive('X-4', { 9: 'OPEN' }));
t('a batch no longer ready loses the mark', readyMark('X-4'), false);
rmSync(join(namedS('X-4'), 'orchestrator.lock'));

// A live merge driver on a shut batch is stopped, and the batch archives once it has exited. `stop` is
// injected: it records the pid it was asked to stop in stops.log.
const stops = join(namedS('X-4'), 'stops.log');
const stopsMade = () => (existsSync(stops) ? readFileSync(stops, 'utf8').trim().split('\n').filter(Boolean) : []);
const archiveStop = (name, states) => archiveWith(name, { ...prs(states), stop: (p) => appendFileSync(stops, `${p}\n`) });
const driverLock = join(namedS('X-4'), 'merge-driver.lock.d');
mkdirSync(driverLock, { recursive: true });
writeFileSync(join(driverLock, 'pid'), String(process.pid));
// AC2: an open promotion, or a ticket PR still open, leaves the driver running.
a = res(archiveStop('X-4', { 9: 'OPEN' }));
t('DS-525 AC2 an open promotion leaves the driver running', `${a.archived} ${a.stopped ?? false} ${stopsMade().length}`, 'false false 0');
writeQ('X-4', { epic: 'X-4', base: 'feat/x-4', promotion: { pr: 9 }, tickets: { 'X-9': { key: 'X-9', state: 'done', result: { pr: 13 } } } });
a = res(archiveStop('X-4', { 9: 'CLOSED', 13: 'OPEN' }));
t('DS-525 AC2 an open ticket PR leaves the driver running', `${a.archived} ${a.stopped ?? false} ${stopsMade().length}`, 'false false 0');
// AC1: shut, nothing running, no ticket PR open: the driver is told to stop, once.
writeQ('X-4', { epic: 'X-4', base: 'feat/x-4', promotion: { pr: 9 }, tickets: {} });
a = res(archiveStop('X-4', { 9: 'MERGED' }));
t('DS-525 AC1 a shut batch\'s live driver is told to stop', `${a.archived} ${a.stopped} ${stopsMade().join(',')}`, `false true ${process.pid}`);
t('DS-525 AC1 the report says so', (a.lines ?? []).join(' ').includes(`its merge driver (pid ${process.pid}) has nothing left to merge, so it was told to stop`), true);
a = res(archiveStop('X-4', { 9: 'MERGED' }));
t('DS-525 AC1 a driver still exiting is not told again', `${a.archived} ${a.stopped} ${stopsMade().length}`, 'false true 1');
t('DS-525 AC1 and the report says it has not exited yet', (a.lines ?? []).join(' ').includes('has not exited yet'), true);
// Once it has exited, the next tick archives the batch, saying the driver was stopped for it.
rmSync(driverLock, { recursive: true, force: true });
a = res(archiveStop('X-4', { 9: 'MERGED' }));
t('DS-525 AC1 the next tick archives it', a.archived === true && !existsSync(namedQ('X-4')), true);
t('DS-525 AC1 the archive line says the driver was stopped', (a.log ?? []).join(' ').includes(`its merge driver (pid ${process.pid}) was stopped for it`), true);

// DS-1797 AC1: a stop told for the archive stands only while the batch has nothing left to merge. Work
// read for certain lifts it (the repo's driver skips the batch while it stands, sweepSkip) and wakes the
// repo's driver; a PR whose state did not read keeps it. `wake` is injected and counted.
{
  const S = namedS('X-5'), stopFile = join(S, 'archive-driver-stopped.json');
  const told = () => { mkdirSync(S, { recursive: true }); writeFileSync(stopFile, `${JSON.stringify({ pid: 4242, at: MERGED_AT })}\n`); };
  const ask = (s) => {
    let woke = 0;
    return res(archiveWith('X-5', { state: (n) => s[n] ?? null, mergedAt: () => MERGED_AT, commit: () => OID, stop: () => {}, wake: () => { woke += 1; } },
      (b) => ({ woke, skip: B.sweepSkip(b, readQueue(b.queue), { by: 'config' }) })));
  };
  const lifted = (a, why) => (a.lines ?? []).some((l) => l.includes(`batch X-5 is not finished after all (${why})`) && l.includes('(pid 4242)'));
  const q5 = (tickets, more = {}) => writeQ('X-5', { epic: 'X-5', base: 'feat/x-5', supervised: true, promotion: { pr: 9 }, tickets, ...more });
  q5({ 'X-51': { key: 'X-51', state: 'running' } }); told();
  a = ask({ 9: 'MERGED' });
  t('DS-1797 AC1 a ticket running in a batch told to stop for its archive lifts the stop and wakes the driver', `${existsSync(stopFile)} ${a.woke} ${a.skip}`, 'false 1 null');
  t('DS-1797 AC1 the report names the batch, why, and the driver told', lifted(a, 'X-51 runs in it'), true);
  a = ask({ 9: 'MERGED' });
  t('DS-1797 AC1 with no stop standing the check says and wakes nothing more', `${a.woke} ${(a.lines ?? []).some((l) => l.includes('not finished after all'))}`, '0 false');
  q5({ 'X-52': { key: 'X-52', state: 'done', result: { pr: 52 } } }); told();
  a = ask({ 9: 'CLOSED' });
  t('DS-1797 AC1 a ticket PR whose state did not read keeps the stop', `${existsSync(stopFile)} ${a.woke} ${a.skip}`, 'true 0 left to be archived');
  a = ask({ 9: 'CLOSED', 52: 'OPEN' });
  t('DS-1797 AC1 a ticket PR open in a shut batch lifts the stop, so the driver covers it again', `${existsSync(stopFile)} ${a.woke} ${a.skip} ${lifted(a, 'ticket PR #52 open in it')}`, 'false 1 null true');
  q5({ 'X-53': { key: 'X-53', state: 'queued' } }, { promotion: undefined }); told();
  a = ask({});
  t('DS-1797 AC1 a ticket waiting to run in a batch with no promotion lifts it too', `${existsSync(stopFile)} ${lifted(a, 'X-53 waits to run in it')}`, 'false true');
  // A shut batch keeps the tickets its archive parked; a promotion read that fails must not read them as
  // work, or the stop is lifted and the next clean read stops the repo's driver again.
  q5({ 'X-54': { key: 'X-54', state: 'parked', park: { question: 'left in batch X-5 after its promotion PR #9 closed' } } }); told();
  a = ask({});
  t('DS-1797 AC1 an unread promotion keeps the stop on a batch whose tickets the archive parked', `${existsSync(stopFile)} ${a.woke}`, 'true 0');
  q5({ 'X-55': { key: 'X-55', state: 'queued' } }); told();
  a = ask({});
  t('DS-1797 AC1 an unread promotion keeps the stop on a ticket waiting to run too', `${existsSync(stopFile)} ${a.woke}`, 'true 0');
  a = ask({ 9: 'OPEN' });
  t('DS-1797 AC1 and the same batch read for certain lifts it', `${existsSync(stopFile)} ${a.woke} ${lifted(a, 'X-55 waits to run in it')}`, 'false 1 true');
  q5({ 'X-54': { key: 'X-54', state: 'parked', park: { question: 'left in batch X-5 after its promotion PR #9 closed' } } }); told();
  a = ask({ 9: 'CLOSED' });
  t('DS-1797 AC1 a ticket the archive parked is never work that lifts the stop', `${existsSync(stopFile)} ${a.woke}`, 'true 0');
  rmSync(dirname(namedQ('X-5')), { recursive: true, force: true });
  rmSync(S, { recursive: true, force: true });
}

// DS-1529: a held batch that still waits on something is neither logged as ready nor marked for the
// batch-archive promise as an archive due; one with nothing left to wait for is both, and the promise
// raises if no archive follows.
{
  const flow = FLOWS.find((f) => f.id === 'batch-archive');
  const mark = join(namedS('W-1'), 'archive-ready.json');
  const due = (lines) => (lines ?? []).some((l) => l.includes('is ready to archive'));
  const lockDir = join(namedS('W-1'), 'merge-driver.lock.d');
  const passLock = join(namedS('W-1'), 'orchestrator.lock');
  const ask = (stop = () => {}) => {
    const told = [];
    return res(archiveWith('W-1', { state: () => 'MERGED', mergedAt: () => MERGED_AT, commit: () => OID, stop: (p) => { told.push(p); stop(); } }, () => ({ told })));
  };
  const steps = [{ step: 'check on staging', row: 'staging-write' }];
  const merged = (key, pr, more = {}) => ({ [key]: { key, state: 'done', result: { pr }, merged_at: '2026-10-30T11:00:00Z', ...more } });
  const parked = { 'W-5': { key: 'W-5', state: 'parked', park: { question: 'which copy?', since: MERGED_AT } } };
  // What the promise check makes of the batch's mark, two days after the tick that left it.
  const promise = (name) => {
    const state = join(T, 'promise', name);
    mkdirSync(join(state, 'batches', 'W-1'), { recursive: true });
    if (existsSync(mark)) {
      const copy = join(state, 'batches', 'W-1', 'archive-ready.json');
      const made = new Date('2026-12-08T10:00:00Z');
      writeFileSync(copy, readFileSync(mark));
      utimesSync(copy, made, made);
    }
    return checkPromises([flow], { dirs: { state }, row: () => 'supervisor' }, Date.parse('2026-12-10T10:00:00Z'))[0].state;
  };
  for (const [name, tickets, waitsOn] of [
    ['a parked ticket and two tickets\' follow-on steps', { ...merged('W-2', 12, { follow_on: steps }), ...merged('W-3', 13, { follow_on: steps }), ...parked }, 'waits on W-5, left in it and the follow-on steps of W-2, W-3'],
    ['three tickets\' follow-on steps', { ...merged('W-2', 12, { follow_on: steps }), ...merged('W-3', 13, { follow_on: steps }), ...merged('W-4', 14, { follow_on: steps }) }, 'waits on the follow-on steps of W-2, W-3, W-4'],
    ['a parked ticket alone', { ...merged('W-2', 12), ...parked }, 'waits on W-5, left in it'],
    ['a Done move its pass still owes', merged('W-2', 12, { done_when: 'due' }), 'waits on its pass to move W-2 to Done'],
    ['nothing', merged('W-2', 12), null],
    ['nothing but a ticket the archive moves itself', { ...merged('W-2', 12), 'W-6': { key: 'W-6', state: 'triaged' } }, null],
  ]) {
    const says = (a) => (waitsOn ? !due(a.lines) && !existsSync(mark) && (a.lines ?? []).some((l) => l.includes(waitsOn)) : due(a.lines) && existsSync(mark));
    const want = waitsOn ? 'not logged or marked as due' : 'logged and marked as due';
    writeQ('W-1', { epic: 'W-1', base: 'feat/w-1', promotion: lastRecorded, tickets });
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, 'pid'), String(process.pid));
    let w = ask(() => { throw Object.assign(new Error('no'), { code: 'EPERM' }); });
    t(`DS-1529 waits on ${name}, its driver cannot be stopped: ${want}`, says(w), true);
    w = ask();
    t(`DS-1529 AC4 waits on ${name}: the driver is told to stop`, `${w.archived} ${w.stopped} ${w.told}`, `false true ${process.pid}`);
    t(`DS-1529 waits on ${name}, its driver stopped: ${want}`, says(w), true);
    w = ask();
    t(`DS-1529 waits on ${name}, its driver still exiting: ${want}`, w.told?.length === 0 && says(w), true);
    rmSync(lockDir, { recursive: true, force: true });
    writeFileSync(passLock, JSON.stringify({ pid: process.pid }));
    w = ask();
    t(`DS-1529 waits on ${name}, a pass holding it: ${want}`, (w.lines ?? []).join(' ').includes('a pass (pid') && says(w), true);
    t(`DS-1529 waits on ${name}: the promise two days on`, promise(name.replace(/\W+/g, '-')), waitsOn ? 'n/a' : 'never');
    rmSync(dirname(namedQ('W-1')), { recursive: true, force: true });
    rmSync(namedS('W-1'), { recursive: true, force: true });
  }
}

// A ticket moved to another batch takes its holds and its answers with it (queue.mjs transfer).
{
  const standingS = join(HOME, '.desk-autopilot', SLUG);
  writeFileSync(standingQ, JSON.stringify({ version: 1, batch: 'standing-3', supervised: true, tickets: {
    'S-1': { key: 'S-1', state: 'running' }, 'S-2': { key: 'S-2', state: 'parked', park: { question: 'which copy?' } },
    ...Object.fromEntries(['S-3', 'S-4'].map((k) => [k, { key: k, state: 'parked', park: { question: "the person's step: labelled ben-step (config §4 Person-step labels), so no worker can do it" } }])),
    'S-5': { key: 'S-5', state: 'parked', park: { question: "the person's step: labelled ben-input (config §4 Person-input labels), so no worker can do it" } },
    'S-6': { key: 'S-6', state: 'done', result: { pr: 42 } },
  } }));
  const held = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')}`, since: MERGED_AT } });
  writeQ('Y-1', { base: 'feat/y-1', supervised: true, tickets: {
    'B-1': { key: 'B-1', state: 'triaged' },
    'T-1': { key: 'T-1', ...held('B-1|OUT-1'), held_outside: 'OUT-1' },
    'T-2': { key: 'T-2', state: 'triaged' },
    'T-3': { key: 'T-3', ...held('S-2') },
    'T-4': { key: 'T-4', state: 'parked', lane: 'C', held_by: 'B-1', park: { question: 'lane C — r', since: MERGED_AT } },
    'T-5': { key: 'T-5', ...held('B-1') },
    'T-6': { key: 'T-6', ...held('B-1'), collides_with: 'B-1' },
    'M-1': { key: 'M-1', state: 'done', merged_at: MERGED_AT, result: { pr: 7 } },
    'B-2': { key: 'B-2', state: 'triaged' },
    'T-7': { key: 'T-7', ...held('GONE-1') },
    'T-8': { key: 'T-8', ...held('M-1|B-1') },
    'T-9': { key: 'T-9', ...held('B-2') },
    'T-10': { key: 'T-10', state: 'triaged', held_by: null, park: null, held_outside: 'OUT-1' },
    'T-11': { key: 'T-11', ...held('S-3') },
    'T-12': { key: 'T-12', ...held('S-4') },
    'T-13': { key: 'T-13', ...held('S-4') },
    'T-14': { key: 'T-14', ...held('S-5') },
    'T-15': { key: 'T-15', state: 'triaged', merge_after: 'S-6' },
    'T-16': { key: 'T-16', state: 'triaged', merge_after: 'S-6' },
    'T-17': { key: 'T-17', state: 'parked', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', from: 'triaged', until_release: true, held_by: 'B-1|OUT-1', held_outside: 'OUT-1' } },
    'T-18': { key: 'T-18', state: 'triaged', lane: 'B', approved_lane_c: APPROVED_C },
    'P-1': { key: 'P-1', state: 'triaged' },
    'O-1': { key: 'O-1', state: 'triaged', merge_order: 'P-1' },
    'O-2': { key: 'O-2', state: 'triaged', merge_order: 'P-1|B-2' },
    'P-2': { key: 'P-2', state: 'triaged' },
    'O-3': { key: 'O-3', state: 'triaged', merge_order: 'P-2' },
    'P-3': { key: 'P-3', state: 'triaged' },
    'O-4': { key: 'O-4', state: 'triaged', merge_order: 'P-3|B-2' },
    'P-4': { key: 'P-4', state: 'triaged' },
    'O-5': { key: 'O-5', ...held('P-4'), merge_order: 'P-4' },
    'P-5': { key: 'P-5', state: 'done', result: { pr: 15 }, merged_at: MERGED_AT },
    'O-6': { key: 'O-6', state: 'triaged', merge_order: 'P-5' },
    'P-6': { key: 'P-6', state: 'done', result: { pr: 16 }, merged_at: MERGED_AT },
    'O-7': { key: 'O-7', state: 'triaged', merge_order: 'P-6' },
  } });
  const yState = (...p) => join(namedS('Y-1'), ...p);
  mkdirSync(yState('triage'), { recursive: true });
  const onB1 = [{ key: 'B-1', category: 'indeterminate' }];
  const recs = { 'T-18': { lane: 'C' }, 'T-1': { blockers: onB1 },'T-17': { blockers: onB1 }, 'T-4': { blockers: onB1, lane: 'C' }, 'T-8': { blockers: onB1 }, 'T-9': { blockers: [{ key: 'B-2', category: 'done' }] },
    'T-12': { blockers: [{ key: 'S-4', category: 'done' }] }, 'T-13': { blockers: [{ key: 'S-4', category: 'indeterminate' }] },
    'T-14': { blockers: [{ key: 'S-5', category: 'indeterminate' }] },
    'T-15': { blockers: [{ key: 'S-6', category: 'done' }], blocker_needs: { 'S-6': { needs: 'merge', why: 'the rollout flag must land first' } } },
    'T-16': { blockers: [{ key: 'S-6', category: 'done' }], blocker_needs: { 'S-6': { needs: 'none', why: 'independent' } } },
    'O-1': { blockers: [{ key: 'P-1', category: 'indeterminate' }], blocker_needs: { 'P-1': { needs: 'merge', why: 'both add a line to one list' } } },
    'O-4': { blockers: [{ key: 'P-3', category: 'indeterminate' }], blocker_needs: { 'P-3': { needs: 'merge', why: 'both add a line to one list' } } },
    'O-5': { blockers: [{ key: 'P-4', category: 'indeterminate' }], blocker_needs: { 'P-4': { needs: 'build', why: 'it reads the new table' } } },
    'O-6': { blockers: [{ key: 'P-5', category: 'indeterminate' }], blocker_needs: { 'P-5': { needs: 'merge', why: 'both add a line to one list' } } },
    'O-7': { blockers: [{ key: 'P-6', category: 'done' }], blocker_needs: { 'P-6': { needs: 'merge', why: 'both add a line to one list' } } } };
  for (const k of ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9', 'T-10', 'T-11', 'T-12', 'T-13', 'T-14', 'T-15', 'T-16', 'T-17', 'T-18', 'P-1', 'O-1', 'O-2', 'P-2', 'P-3', 'O-4', 'P-4', 'O-5', 'P-5', 'O-6', 'P-6', 'O-7']) {
    writeFileSync(yState('triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Bug', lane: 'A', lane_reason: 'r', summary: 's', branch: `fix/${k}`, files_in_scope: [`f/${k}`], unknowns: [], blockers: [], ...recs[k] }));
  }
  // A record caught mid-rewrite: the move must refuse before writing either queue.
  writeFileSync(yState('triage', 'O-3.json'), '{"ticket": "O-3", "blockers": [');
  const answer = (text) => `\n## Answer from the user (2026-11-14T10:00:00Z)\n\n${text}\n`;
  mkdirSync(yState('briefings'), { recursive: true });
  mkdirSync(yState('answers'), { recursive: true });
  writeFileSync(yState('briefings', 'T-1.md'), `# Briefing for T-1\n${answer('use the blue one')}`);
  writeFileSync(yState('answers', 'T-1.txt'), 'use the blue one\n');
  writeFileSync(yState('briefings', 'T-3.md'), `# Briefing for T-3\n${answer('ship it on Friday')}`);
  writeFileSync(yState('briefings', 'T-4.md'), `# Briefing for T-4\n${answer('split it')}`);
  mkdirSync(join(standingS, 'briefings'), { recursive: true });
  writeFileSync(join(standingS, 'briefings', 'T-3.md'), `# Briefing for T-3\n${answer('the copy is final')}`);
  const moveTo = (k) => cli('queue.mjs', ['--batch', 'Y-1', 'transfer', k, 'standing']);
  const sq = () => JSON.parse(readFileSync(standingQ, 'utf8')).tickets;

  mkdirSync(yState('workers'), { recursive: true });
  writeFileSync(yState('workers', 'T-1.pid'), '4100 s-T-1\n');
  r = moveTo('T-1');
  t('DS-1870 AC1 the record of its last session goes with it', readFileSync(join(standingS, 'workers', 'T-1.pid'), 'utf8'), '4100 s-T-1\n');
  const t1 = sq()['T-1'] ?? {};
  t('DS-665 AC1 a ticket held behind one left in its batch is moved', r.code === 0 && !('T-1' in readQ('Y-1').tickets), true);
  t('DS-665 AC1 it arrives held, its blocker left behind recorded as outside', `${t1.state} ${t1.held_by} ${t1.held_outside} ${String(t1.park?.question).startsWith('held by orchestrator: blocked by B-1, OUT-1')}`, 'parked B-1|OUT-1 B-1|OUT-1 true');
  t('DS-665 AC1 the output says it is held', r.out.includes('held behind B-1, OUT-1'), true);
  t('DS-665 AC2 its blocker in no batch is still held outside', String(t1.held_outside).split('|').includes('OUT-1'), true);
  t('DS-665 AC3 its briefing goes with it, answers and all', readFileSync(join(standingS, 'briefings', 'T-1.md'), 'utf8'), readFileSync(yState('briefings', 'T-1.md'), 'utf8'));
  t('DS-665 AC3 an answer no worker has read yet goes with it', readFileSync(join(standingS, 'answers', 'T-1.txt'), 'utf8'), 'use the blue one\n');

  r = moveTo('B-1');
  t('DS-1865 a ticket on hold until its release still waits behind its blocker, which may not move from under it', r.code !== 0 && r.out.includes('T-17'), true);
  r = moveTo('T-17');
  const t17 = sq()['T-17'] ?? {};
  t('DS-1865 a move takes the hold until release with it, its blockers and holder kept',
    `${r.code} ${t17.state} ${t17.park?.kind} ${t17.park?.holder} ${t17.park?.held_for} ${t17.park?.held_by} ${t17.park?.held_outside} ${t17.held_by}`, '0 parked capacity ben later B-1|OUT-1 B-1|OUT-1 null');

  r = moveTo('T-18');
  const t18 = sq()['T-18'] ?? {};
  t('DS-2104 AC1 an approved lane C ticket keeps its approval, its lane B and its place for a worker', JSON.stringify([r.code, t18.state, t18.lane, t18.approved_lane_c]), JSON.stringify([0, 'triaged', 'B', APPROVED_C]));

  r = moveTo('T-2');
  const t2 =sq()['T-2'] ?? {};
  t('DS-665 AC4 a ticket with no holds and no briefing arrives as before', `${r.code} ${t2.state} ${t2.held_by} ${'held_outside' in t2} ${existsSync(join(standingS, 'briefings', 'T-2.md'))}`, '0 triaged null false false');

  r = moveTo('P-1');
  const yq = readQ('Y-1').tickets;
  t('DS-1031 a ticket merge-ordered behind its Jira blocker that moves still merges only once that blocker is Done and landed',
    `${r.code} ${yq['O-1'].merge_order} ${yq['O-1'].merge_after} ${r.out.includes('O-1 still merges only once P-1 is Done and landed')}`, '0 null P-1 true');
  t('DS-1031 one merge-ordered behind it for a shared file alone keeps only its other merge order',
    `${yq['O-2'].merge_order} ${yq['O-2'].merge_after ?? null}`, 'B-2 null');
  r = moveTo('O-4');
  const o4 = sq()['O-4'] ?? {};
  t('DS-1031 a ticket merge-ordered behind a Jira blocker it leaves behind still merges only once that blocker is Done and landed',
    `${r.code} ${o4.merge_after} ${o4.merge_order ?? null} ${'O-4' in readQ('Y-1').tickets}`, '0 P-3 null false');
  r = moveTo('O-5');
  const o5 = sq()['O-5'] ?? {};
  t('DS-1031 one held behind that blocker to start as well arrives held behind it, not only merge-ordered',
    `${r.code} ${o5.state} ${o5.held_by} ${o5.held_outside} ${o5.merge_after ?? null}`, '0 parked P-4 P-4 null');
  r = moveTo('O-6');
  const o6 = sq()['O-6'] ?? {};
  t('DS-1031 a blocker merged here, not yet on that batch\'s base, still gates the merge there',
    `${r.code} ${o6.merge_after}`, '0 P-5');
  r = moveTo('O-7');
  t('DS-1031 and so does one Done in Jira, which that batch\'s pass lifts once it has landed there',
    `${r.code} ${sq()['O-7']?.merge_after}`, '0 P-6');
  const beforeP2 = `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}`;
  r = moveTo('P-2');
  t('DS-1031 a move whose merge-ordered ticket has a triage record that cannot be read refuses, and neither queue changes',
    `${r.code !== 0} ${`${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}` === beforeP2}`, 'true true');

  r = moveTo('T-3');
  const t3 = sq()['T-3'] ?? {};
  t('DS-665 a hold on a ticket already in the destination stays an ordinary hold there', `${r.code} ${t3.state} ${t3.held_by} ${'held_outside' in t3}`, '0 parked S-2 false');
  const b3 = readFileSync(join(standingS, 'briefings', 'T-3.md'), 'utf8');
  t('DS-665 AC3 a briefing already in the destination keeps its answers and gains the moved ones', b3.includes('the copy is final') && b3.includes('ship it on Friday'), true);

  r = moveTo('T-4');
  const t4 = sq()['T-4'] ?? {};
  t('DS-714 AC8 a lane C park with holds moves, its park and held_by both with it', `${r.code} ${t4.state} ${String(t4.park?.question).startsWith('lane C')} ${t4.held_by} ${t4.held_outside} ${'T-4' in readQ('Y-1').tickets}`, '0 parked true B-1 B-1 false');
  t('DS-714 AC8 the output says it stays parked, then held', r.out.includes('then held behind B-1'), true);

  // A hold the person set, on a ticket that is no Jira blocker, would be lifted by the next pass there.
  const before5 = `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}`;
  r = moveTo('T-5');
  t('DS-665 a hold that is no Jira blocker refuses the move, naming it', r.code !== 0 && r.out.includes('T-5 is held behind B-1, which is not a blocker of it in Jira'), true);
  t('DS-665 and nothing moved', `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}`, before5);
  r = moveTo('T-6');
  const t6 = sq()['T-6'] ?? {};
  t('DS-665 a hold for this batch\'s files stays behind, and the output says so', `${r.code} ${t6.state} ${t6.held_by} ${r.out.includes('its hold on B-1, for this batch\'s files, spine or epic, stays here')}`, '0 triaged null true');

  // A hold on a ticket no longer in any batch (dropped since) is the person's to settle: it refuses too.
  const before7 = `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}`;
  r = moveTo('T-7');
  t('DS-665 a hold on a ticket in no batch and no blocker refuses the move, naming it', r.code !== 0 && r.out.includes('T-7 is held behind GONE-1, which is not a blocker of it in Jira'), true);
  t('DS-665 and nothing moved for it', `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('Y-1'), 'utf8')}`, before7);
  // A hold on a ticket here already merged is satisfied: it neither refuses the move nor goes with it.
  r = moveTo('T-8');
  const t8 = sq()['T-8'] ?? {};
  t('DS-665 a hold on a merged ticket here is dropped, its open blocker still held outside', `${r.code} ${t8.state} ${t8.held_by} ${t8.held_outside}`, '0 parked B-1 B-1');
  // A blocker Jira reads Done whose code has not landed still holds it, outside, until it is on the base.
  r = moveTo('T-9');
  const t9 = sq()['T-9'] ?? {};
  t('DS-665 a Done blocker left in this batch is held outside, not refused', `${r.code} ${t9.state} ${t9.held_by} ${t9.held_outside}`, '0 parked B-2 B-2');
  // A release clears held_by and leaves held_outside: the hold the person lifted stays lifted.
  r = moveTo('T-10');
  const t10 = sq()['T-10'] ?? {};
  t('DS-665 a ticket the person released arrives unheld, its old outside hold not reinstated', `${r.code} ${t10.state} ${t10.held_by} ${'held_outside' in t10}`, '0 triaged null false');
  // DS-568: a hold on a person's step in the destination. As an open Jira blocker it merges after the
  // step. As no blocker it stays a hold: a pass lifts a merge_after step the blockers do not list. As a
  // Done blocker it holds nothing.
  const step = (k) => { const r2 = moveTo(k); const s = sq()[k] ?? {}; return `${r2.code} ${s.state} ${s.held_by} ${s.merge_after}`; };
  t('DS-568 a hold on a person\'s step there that is an open blocker merges after it', step('T-13'), '0 triaged null S-4');
  t('DS-568 a hold on a person\'s step there that is no blocker stays a hold', step('T-11'), '0 parked S-3 undefined');
  t('DS-568 a hold on a person\'s step there that is a Done blocker holds nothing', step('T-12'), '0 triaged null undefined');
  // A step parked on a Person-input label makes what the build reads: an open blocker there stays a hold.
  t('DS-682 a hold on an input step there that is an open blocker stays a hold, not a merge gate', step('T-14'), '0 parked S-5 undefined');
  // A merge gate triage set on another ticket's code: Done in Jira with its PR not yet merged there, it
  // stays a gate, which that batch's pass lifts once the code lands. With no merge call it goes.
  t('DS-687 a triage merge gate on a ticket there that Jira reads Done stays a merge gate', step('T-15'), '0 triaged null S-6');
  t('DS-687 a merge_after on a ticket there that triage found not needed goes', step('T-16'), '0 triaged null undefined');
}

// DS-1138: transfer --retarget moves a done ticket with an open PR desk opened, PR and all, onto the
// destination's base pinned to its recorded head; a dirty worktree, an adopted or foreign PR, a head
// GitHub reads differently, or no --retarget refuses before anything changes. gh is a fake that serves
// the PR from $GH_PR_FILE and logs each edit.
{
  const RT = join(T, 'retarget'), RTBIN = join(RT, 'bin');
  mkdirSync(RTBIN, { recursive: true });
  writeFileSync(join(RTBIN, 'gh'), `#!/bin/sh\ncase "$1 $2" in\n  "pr view") cat "$GH_PR_FILE" ;;\n  "pr edit") echo "$*" >> "$GH_PR_LOG"; for a; do b="$a"; done; printf '{"state":"OPEN","headRefOid":"%s","baseRefName":"%s"}' "$GH_PR_HEAD" "$b" > "$GH_PR_FILE" ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
  const wtOf = (k) => { const wt = join(RT, 'wt', k); g(REPO, 'worktree', 'add', '-q', '-b', `feat/${k}`, wt, 'main'); return wt; };
  const head = g(REPO, 'rev-parse', 'main');
  const done = (k, n, extra = {}) => ({ key: k, state: 'done', branch: `feat/${k}`, worktree: wtOf(k), result: { pr: n },
    pr_status: { pr: n, state: 'OPEN', base: 'feat/x-1', branch: `feat/${k}`, head }, ...extra });
  g(REPO, 'push', '-q', '-f', 'origin', 'main:feat/x-1');
  // RT-8 is cut from feat/x-1 once that base holds work main lacks.
  const featWork = (() => { g(REPO, 'switch', '-q', '-c', 'rt-feat-work', 'main'); g(REPO, 'commit', '-q', '--allow-empty', '-m', 'feature base work'); const s = g(REPO, 'rev-parse', 'HEAD'); g(REPO, 'switch', '-q', 'main'); return s; })();
  const tickets = { 'RT-2': done('RT-2', 51), 'RT-3': done('RT-3', 52), 'RT-4': done('RT-4', 53, { adopted: true }), 'RT-6': done('RT-6', 55), 'RT-7': done('RT-7', 56) };
  tickets['RT-8'] = { ...done('RT-8', 57), pr_status: { pr: 57, state: 'OPEN', base: 'feat/x-1', branch: 'feat/RT-8', head: featWork } };
  g(tickets['RT-8'].worktree, 'reset', '-q', '--hard', featWork);
  tickets['RT-5'] = done('RT-5', 54);
  tickets['RT-5'].pr_status.branch = 'someone/else';
  writeQ('RT-1', { base: 'feat/x-1', supervised: true, tickets });
  mkdirSync(join(namedS('RT-1'), 'triage'), { recursive: true });
  for (const k of Object.keys(tickets)) writeFileSync(join(namedS('RT-1'), 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', branch: `feat/${k}`, files_in_scope: [`f/${k}`], unknowns: [], blockers: [] }));
  writeFileSync(join(tickets['RT-3'].worktree, 'scratch.txt'), 'unsaved');
  // Runs the move of `k` with GitHub reading its PR on `base` at `ghHead` -> { code, out, edits, same }.
  const move = (k, { ghHead = head, base: on = 'feat/x-1', retarget = true, path = RTBIN, env = {} } = {}) => {
    const file = join(RT, `${k}.json`), log = join(RT, `${k}.log`);
    writeFileSync(file, JSON.stringify({ state: 'OPEN', headRefOid: ghHead, baseRefName: on }));
    writeFileSync(log, '');
    const both = () => `${readFileSync(standingQ, 'utf8')}\n${readFileSync(namedQ('RT-1'), 'utf8')}`;
    const was = both();
    // The worktrees sit where desk keeps them, so a move that dropped a stale one would remove it.
    const x = cli('queue.mjs', ['--batch', 'RT-1', 'transfer', k, 'standing', ...(retarget ? ['--retarget'] : [])], { PATH: `${path}:${process.env.PATH}`, GH_PR_FILE: file, GH_PR_LOG: log, GH_PR_HEAD: ghHead, DESK_WORKTREES_DIR: join(RT, 'wt'), ...env });
    return { ...x, edits: readFileSync(log, 'utf8').trim(), same: both() === was, base: JSON.parse(readFileSync(file, 'utf8')).baseRefName };
  };

  mkdirSync(join(namedS('RT-1'), 'workers'), { recursive: true });
  writeFileSync(join(namedS('RT-1'), 'workers', 'RT-2.pid'), '4200 s-RT-2\n');
  r = move('RT-2');
  t('DS-1870 AC1 a ticket moved with its PR takes the record of its last session', readFileSync(join(HOME, '.desk-autopilot', SLUG, 'workers', 'RT-2.pid'), 'utf8'), '4200 s-RT-2\n');
  const moved = JSON.parse(readFileSync(standingQ, 'utf8')).tickets['RT-2'] ?? {};
  t('DS-1138 AC1 a done ticket with a clean worktree moves, its PR retargeted onto that base',
    `${r.code} ${r.edits} ${r.base} ${moved.state} ${moved.pr_status?.base} ${moved.result?.pr} ${'RT-2' in readQ('RT-1').tickets}`, '0 pr edit 51 --repo acme/widgets --base main main done main 51 false');
  t('DS-1138 AC1 the output names the move, pinned to its head', r.out.includes(`its PR #51 moved from feat/x-1 onto main, pinned to head ${head.slice(0, 9)}`), true);
  t('DS-1138 AC1 its worktree is kept', existsSync(tickets['RT-2'].worktree), true);

  r = move('RT-3');
  t('DS-1138 AC2 a dirty worktree refuses the move, naming it, and nothing changes',
    `${r.code !== 0} ${r.out.includes(`RT-3 not moved with its PR: its worktree ${tickets['RT-3'].worktree} holds work origin does not have (uncommitted or untracked files: scratch.txt)`)} ${r.edits === ''} ${r.same}`, 'true true true true');
  r = move('RT-4');
  t('DS-1138 AC3 an adopted PR is left on its base', `${r.code !== 0} ${r.out.includes('its PR #53 was adopted, not opened by desk, so it is left on its base')} ${r.edits === ''} ${r.same}`, 'true true true true');
  r = move('RT-5');
  t('DS-1138 AC3 a PR on another branch is left on its base', `${r.code !== 0} ${r.out.includes("PR #54 is on branch someone/else, not RT-5's branch feat/RT-5, so it is left on its base")} ${r.edits === ''} ${r.same}`, 'true true true true');
  r = move('RT-6', { ghHead: 'f'.repeat(40) });
  t('DS-1138 a PR GitHub reads at another head is not moved', `${r.code !== 0} ${r.out.includes(`PR #55's head is fffffffff on GitHub, not ${head.slice(0, 9)} as recorded`)} ${r.edits === ''} ${r.same}`, 'true true true true');
  r = move('RT-7', { retarget: false });
  t('DS-1138 without --retarget a ticket with a PR still refuses, naming the flag', `${r.code !== 0} ${r.out.includes('or move it with --retarget')} ${r.same}`, 'true true true');
  // Its source base, a feature base, now holds a commit the destination lacks, which its head carries:
  // retargeted, that commit would join the PR's diff, so it is refused before GitHub is changed.
  g(REPO, 'push', '-q', '-f', 'origin', `${featWork}:refs/heads/feat/x-1`);
  r = move('RT-8', { ghHead: featWork });
  t('DS-1138 a head carrying the source base\'s own commits is not retargeted',
    `${r.code !== 0} ${r.out.includes(`PR #57's head ${featWork.slice(0, 9)} carries 1 commit(s) of feat/x-1 that main lacks`)} ${r.edits === ''} ${r.same}`, 'true true true true');
  // DS-1915: a pass tries that refused move every pass, so started by one it reads the PR from what passes
  // keep; a move that may go is confirmed on a live read, which refuses a head pushed since the kept one.
  {
    const PB = join(RT, 'pass-bin'), views = join(RT, 'views.log'), prAt = join(RT, 'pr-at');
    mkdirSync(PB, { recursive: true });
    writeFileSync(join(PB, 'gh'), `#!/bin/sh\nif [ "$1" = api ]; then printf 'HTTP/2.0 200 OK\\r\\n\\r\\n[{"number":57,"state":"open","updated_at":"%s","head":{"ref":"feat/RT-8"}}]' "$(cat '${prAt}')"; exit 0; fi\n[ "$1 $2" = "pr view" ] && echo view >> '${views}'\nexec '${join(RTBIN, 'gh')}' "$@"\n`, { mode: 0o755 });
    writeFileSync(prAt, new Date(Date.now() - 3600000).toISOString());
    const env = { DESK_PASS_READS: JSON.stringify({ dir: join(RT, 'cache'), written: { all: false, prs: [], branches: [] } }) };
    const tries = (opts) => { writeFileSync(views, ''); const x = move('RT-8', { ghHead: featWork, path: PB, env, ...opts }); return { ...x, views: readFileSync(views, 'utf8').split('\n').filter(Boolean).length }; };
    const [first, second] = [tries(), tries()];
    t('DS-1915 AC1 a refused move a pass tries again reads its unchanged PR once over two tries', [first, second].map((x) => `${x.code !== 0} ${x.out.includes("PR #57's head")} ${x.edits === ''} ${x.views}`).join(' | '), 'true true true 1 | true true true 0');
    g(REPO, 'push', '-q', '-f', 'origin', 'main:feat/x-1');
    g(REPO, 'push', '-q', '-f', 'origin', `${featWork}:refs/heads/main-was`);
    g(REPO, 'push', '-q', 'origin', `${featWork}:refs/heads/main`);
    const stale = tries({ ghHead: 'f'.repeat(40) });
    t('DS-1915 one the kept read would let go is read live before any edit, and refused at a head pushed since', `${stale.code !== 0} ${stale.out.includes("PR #57's head is fffffffff on GitHub")} ${stale.edits === ''} ${stale.same} ${stale.views}`, 'true true true true 1');
    const goes = tries();
    t('DS-1915 and it moves once the live read agrees', `${goes.code} ${goes.base} ${goes.edits.startsWith('pr edit 57 ')}`, '0 main true');
    g(REPO, 'push', '-q', '-f', 'origin', 'main:main');
    g(REPO, 'push', '-q', 'origin', '--delete', 'main-was');
  }
  g(REPO, 'push', '-q', '-f', 'origin', 'main:feat/x-1');
}

// DS-689: a file §4 Append-only paths covers is no collision, at admit or in plan-batch; any other
// shared file still is, and a row of none, no row, or a row that is not a list of globs collides as today.
{
  const AO = join(T, 'append-only');
  mkdirSync(join(AO, 'triage'), { recursive: true });
  const aoCfg = (row) => {
    const f = join(AO, `config-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(f, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n${row == null ? '' : `| Append-only paths | ${row} |\n`}`);
    return f;
  };
  const aoRec = (k, files) => writeFileSync(join(AO, 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', branch: `feat/${k}`, files_in_scope: files, unknowns: [], blockers: [] }));
  aoRec('AO-1', ['messages/en.json', 'src/one.ts']);
  aoRec('AO-2', ['messages/en.json', 'src/two.ts']);
  aoRec('AO-3', ['messages/en.json', 'src/app.ts']);
  aoRec('AO-4', ['messages/en.json', 'src/app.ts']);
  // Admit `first` then `second` into a fresh queue under `row` -> each one's collides_with, and the output.
  const admitBoth = (row, first, second) => {
    const env = { DESK_CONFIG: aoCfg(row), DESK_QUEUE: join(AO, `queue-${first}-${Math.random().toString(36).slice(2)}.json`), DESK_AUTOPILOT_STATE: AO };
    writeFileSync(env.DESK_QUEUE, JSON.stringify({ version: 1, batch: 'ao', tickets: {} }));
    const a = cli('queue.mjs', ['admit', first], env);
    const b = cli('queue.mjs', ['admit', second], env);
    const tk = JSON.parse(readFileSync(env.DESK_QUEUE, 'utf8')).tickets;
    return { got: `${a.code} ${b.code} ${tk[first]?.state} ${tk[first]?.collides_with} ${tk[second]?.collides_with}`, out: `${a.out}${b.out}` };
  };
  const glob = '`messages/*.json`';
  t('DS-689 AC1 two tickets sharing only an append-only file are no collision at admit', admitBoth(glob, 'AO-1', 'AO-2').got, '0 0 triaged null null');
  t('DS-689 AC3 a shared file the row does not cover still collides', admitBoth(glob, 'AO-3', 'AO-4').got, '0 0 triaged AO-4 AO-3');
  t('DS-689 AC4 with the row none they collide as today', admitBoth('`none`', 'AO-1', 'AO-2').got, '0 0 triaged AO-2 AO-1');
  t('DS-689 AC4 with no row they collide as today', admitBoth(null, 'AO-1', 'AO-2').got, '0 0 triaged AO-2 AO-1');
  t('DS-689 AC6 a row that is not a list of path globs collides as none', admitBoth('messages and the locales', 'AO-1', 'AO-2').got, '0 0 triaged AO-2 AO-1');
  t('DS-689 AC6 an absolute path or a .. is not a path glob', admitBoth('`/messages/*.json` `../messages/*.json`', 'AO-1', 'AO-2').got, '0 0 triaged AO-2 AO-1');
  const planned = (row, keys) => {
    const x = cli('plan-batch.mjs', ['--json', ...keys], { DESK_CONFIG: aoCfg(row), DESK_QUEUE: join(AO, 'plan-queue.json'), DESK_AUTOPILOT_STATE: AO });
    try { return String(JSON.parse(x.out).message); } catch { return x.out; }
  };
  const p = planned(glob, ['AO-1', 'AO-2']);
  t('DS-689 AC2 plan-batch lists no collision between two tickets sharing only an append-only file', `${p.includes('QUESTIONS')} ${p.includes('COLLISIONS')}`, 'true false');
  t('DS-689 AC3 plan-batch still lists a collision on a file the row does not cover', planned(glob, ['AO-3', 'AO-4']).includes('AO-3 ~ AO-4: src/app.ts'), true);
  t('DS-689 AC4 plan-batch with the row none lists the collision as today', planned('`none`', ['AO-1', 'AO-2']).includes('AO-1 ~ AO-2: messages/en.json'), true);
  const bad = planned('messages and the locales', ['AO-1', 'AO-2']);
  t('DS-689 AC6 plan-batch reads a malformed row as none and names it', `${bad.includes('AO-1 ~ AO-2: messages/en.json')} ${bad.includes('collisions: config §4 "Append-only paths" is not a list of path globs (messages and the locales) — read as none')}`, 'true true');

  // A file the test globs cover is no collision, with no Append-only paths row.
  aoRec('TF-1', ['tests/test_agent/test_prompts.py', 'src/a.test.ts', 'src/one.ts']);
  aoRec('TF-2', ['tests/test_agent/test_prompts.py', 'src/a.test.ts', 'src/two.ts']);
  aoRec('TF-3', ['tests/test_agent/test_prompts.py', 'src/one.ts']);
  const tf = planned(null, ['TF-1', 'TF-2']);
  t('DS-1032 AC1 plan-batch lists no collision between tickets sharing only test files', `${tf.includes('QUESTIONS')} ${tf.includes('COLLISIONS')}`, 'true false');
  t('DS-1032 AC1 two tickets sharing only test files are no collision at admit', admitBoth(null, 'TF-1', 'TF-2').got, '0 0 triaged null null');
  t('DS-1032 AC1 a shared non-test file still collides, and the test file is not named', planned(null, ['TF-1', 'TF-3']).split('\n').includes('  TF-1 ~ TF-3: src/one.ts'), true);

  // DS-755 AC8: a ticket admitted sharing a file with unfinished tickets is held behind none of them,
  // even when admit is passed the retired --hold-collisions flag: the collision is recorded for the
  // plan and desk-q, and the pass's per-file budget decides at spawn time.
  aoRec('HC-1', ['src/app.ts']);
  aoRec('HC-2', ['src/app.ts']);
  aoRec('HC-3', ['src/app.ts']);
  aoRec('HC-4', ['src/app.ts']);
  const heldOn = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by}` } });
  const env = { DESK_CONFIG: aoCfg(null), DESK_QUEUE: join(AO, 'queue-hc.json'), DESK_AUTOPILOT_STATE: AO };
  writeFileSync(env.DESK_QUEUE, JSON.stringify({ version: 1, batch: 'ao', tickets: { 'HC-1': { key: 'HC-1', ...heldOn('HC-2') }, 'HC-3': { key: 'HC-3', ...heldOn('HC-1') }, 'HC-4': { key: 'HC-4', state: 'triaged' } } }));
  const a = cli('queue.mjs', ['admit', 'HC-2', '--by', 'intake', '--hold-spine', '--hold-collisions'], env);
  const hc = JSON.parse(readFileSync(env.DESK_QUEUE, 'utf8')).tickets['HC-2'];
  t('DS-755 AC8 a ticket admitted sharing a file with unfinished tickets is held behind none of them', `${a.code} ${hc?.state} ${hc?.held_by} ${hc?.collides_with}`, '0 triaged null HC-1|HC-3|HC-4');
}

// DS-847: plan-batch seeds the queue blockers first, then the tickets that gate the most others, then
// among those gating none the fewest planned files, then the order named; --keep-order keeps the order
// named, blockers first.
{
  const SO = join(T, 'spawn-order');
  mkdirSync(join(SO, 'triage'), { recursive: true });
  const soCfg = join(SO, 'config.md');
  writeFileSync(soCfg, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`SO-[0-9]+\` |\n| Local database | \`none\` |\n`);
  // rec(key, planned file count, keys it is blocked by)
  const rec = (k, n = 1, by = []) => writeFileSync(join(SO, 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', branch: `feat/${k}`,
    files_in_scope: Array.from({ length: n }, (_, i) => `src/${k}/${i}.ts`), unknowns: [], blockers: by.map((key) => ({ key, category: 'new' })) }));
  // Plans and seeds `keys` into a fresh queue -> { seeded: the queue's key order, msg: the plan }.
  // `queued`: tickets already in the queue before it seeds, in that order, as an epic's admitted children are.
  const seed = (keys, flags = [], queued = {}) => {
    const env = { DESK_CONFIG: soCfg, DESK_QUEUE: join(SO, `queue-${Math.random().toString(36).slice(2)}.json`), DESK_AUTOPILOT_STATE: SO, AUTOPILOT_WRITE_QUEUE: '1' };
    writeFileSync(env.DESK_QUEUE, JSON.stringify({ version: 1, batch: 'so', tickets: Object.fromEntries(Object.entries(queued).map(([k, t]) => [k, { key: k, state: 'parked', ...t }])) }));
    const x = cli('plan-batch.mjs', ['--json', ...flags, ...keys], env);
    let msg = x.out;
    try { msg = String(JSON.parse(x.out).message); } catch { /* the raw output, to show what failed */ }
    const tickets = JSON.parse(readFileSync(env.DESK_QUEUE, 'utf8')).tickets ?? {};
    return { tickets, seeded: Object.keys(tickets).join(' '), placed: Object.keys(tickets).filter((k) => tickets[k].placed === true).join(' '), msg };
  };
  // SO-3 gates SO-4 and SO-6 directly and SO-5 through SO-4; SO-1 and SO-2 gate none.
  rec('SO-1'); rec('SO-2'); rec('SO-3'); rec('SO-4', 1, ['SO-3']); rec('SO-5', 1, ['SO-4']); rec('SO-6', 1, ['SO-3']);
  const hub = seed(['SO-1', 'SO-2', 'SO-3', 'SO-4', 'SO-5', 'SO-6']);
  t('DS-847 AC1 a ticket gating three others, named after two gating none, is seeded before them', hub.seeded, 'SO-3 SO-4 SO-1 SO-2 SO-5 SO-6');
  t('DS-847 AC6 the plan lists the spawn order with each ticket\'s transitive dependents count',
    ['  1. SO-3  gates 3, 1 planned file(s)', '  2. SO-4  gates 1, 1 planned file(s)', '  3. SO-1  gates 0, 1 planned file(s)', '  6. SO-6  gates 0, 1 planned file(s)'].map((l) => hub.msg.includes(`\n${l}`)).join(' '), 'true true true true');
  t('DS-886 AC2 the plan prints the spawn-order rule sentence above the order', hub.msg.includes(`\nSPAWN ORDER — ${SPAWN_ORDER_RULE}\n  1. SO-3  gates 3`), true);
  const all = ['SO-1', 'SO-2', 'SO-3', 'SO-4', 'SO-5', 'SO-6'];
  t('DS-847 AC1 tickets already queued in the order named (an epic\'s admitted children) are reordered too',
    seed(all, [], Object.fromEntries(all.map((k) => [k, {}]))).seeded, 'SO-3 SO-4 SO-1 SO-2 SO-5 SO-6');
  t('DS-847 a ticket the user placed keeps its slot when the order is laid over the queue',
    seed(all, [], Object.fromEntries(all.map((k) => [k, k === 'SO-1' ? { placed: true } : {}]))).seeded, 'SO-1 SO-3 SO-4 SO-2 SO-5 SO-6');
  rec('SO-11', 8); rec('SO-12', 2);
  t('DS-847 AC2 of two tickets gating none, the one planned to touch two files comes before the one planned to touch eight', seed(['SO-11', 'SO-12']).seeded, 'SO-12 SO-11');
  rec('SO-21', 2); rec('SO-22', 2);
  t('DS-847 AC3 a tie on dependents and planned files keeps the order named', seed(['SO-22', 'SO-21']).seeded, 'SO-22 SO-21');
  // SO-31 is smaller and named first, but blocked by SO-32.
  rec('SO-31', 1, ['SO-32']); rec('SO-32', 8);
  t('DS-847 AC4 a blocker comes before what it blocks', seed(['SO-31', 'SO-32']).seeded, 'SO-32 SO-31');
  const kept = seed(['SO-1', 'SO-2', 'SO-3', 'SO-4', 'SO-5', 'SO-6'], ['--keep-order']);
  t('DS-847 AC5 --keep-order seeds the order named', kept.seeded, 'SO-1 SO-2 SO-3 SO-4 SO-5 SO-6');
  t('DS-847 AC5 --keep-order keeps a larger ticket named first ahead', seed(['SO-11', 'SO-12'], ['--keep-order']).seeded, 'SO-11 SO-12');
  t('DS-847 AC5 --keep-order still puts a blocker first', seed(['SO-31', 'SO-32'], ['--keep-order']).seeded, 'SO-32 SO-31');
  t('DS-847 AC5 and the plan says the order named is kept', kept.msg.includes(`\nSPAWN ORDER — ${KEEP_ORDER_RULE}\n  1. SO-1`), true);
  t('#1623 --keep-order places each seeded ticket, so the pass\'s re-sort keeps the order named', kept.placed, 'SO-1 SO-2 SO-3 SO-4 SO-5 SO-6');
  t('#1623 a plain seed places none', hub.placed, '');
  // An epic's children are admitted before its plan is seeded over them.
  for (const k of ['SO-41', 'SO-42']) { rec(k); const f = join(SO, 'triage', `${k}.json`); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), lane: 'C' })); }
  const lanes = seed(['SO-41', 'SO-42'], [], { 'SO-41': { lane: 'B', approved_lane_c: APPROVED_C }, 'SO-42': { lane: 'C' } }).tickets;
  t('DS-2104 AC1 a plan seeded over an approved lane C ticket leaves it lane B and ready, and parks one not approved',
    JSON.stringify(['SO-41', 'SO-42'].map((k) => [lanes[k].lane, lanes[k].state, lanes[k].approved_lane_c?.line ?? null])), JSON.stringify([['B', 'triaged', APPROVED_C.line], ['C', 'parked', null]]));
}

// #1591: seeding makes each unassigned ticket the person's before it is placed, under §3
// jira-assign-self: yes assigns (desk-jira assign, read back), ask is asked once and refuses the seed
// until answered, no seeds it unassigned. A ticket someone else has is never in the queue, nor assigned.
{
  const OT = join(T, 'own-ticket');
  const FK = join(OT, 'fakes');
  mkdirSync(join(OT, 'triage'), { recursive: true });
  mkdirSync(FK, { recursive: true });
  // desk-jira: get prints $OT/<KEY>.jira; assign logs to $OT/calls and sets it there, unless $OT/<KEY>.drop exists.
  writeFileSync(join(FK, 'desk-jira'), `#!/bin/sh\necho "$*" >> "${OT}/calls"\ncase "$1" in\n  get) cat "${OT}/$2.jira" ;;\n  assign) [ -f "${OT}/$2.drop" ] || printf '{"fields":{"assignee":{"accountId":"%s","displayName":"Me"}}}' "$3" > "${OT}/$2.jira" ;;\nesac\n`, { mode: 0o755 });
  const cfg = (perm) => { const f = join(OT, `config-${perm}.md`); writeFileSync(f, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira account id | \`acc-me\` |\n\n## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`jira-assign-self\` | Assign your ticket to yourself | \`yes\` | \`${perm}\` |\n\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`OT-[0-9]+\` |\n| Local database | \`none\` |\n`); return f; };
  // rec(key, the assignee triage read, by display name) and Jira's assignee now.
  const rec = (k, who = null) => {
    writeFileSync(join(OT, 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', branch: `feat/${k}`, files_in_scope: [`src/${k}.ts`], unknowns: [], blockers: [], ...(who ? { assignee: who } : {}) }));
    writeFileSync(join(OT, `${k}.jira`), JSON.stringify({ fields: { assignee: who ? { accountId: who === 'Me' ? 'acc-me' : 'acc-sam', displayName: who } : null } }));
  };
  const seed = (perm, keys, flags = []) => {
    writeFileSync(join(OT, 'calls'), '');
    const env = { DESK_CONFIG: cfg(perm), DESK_QUEUE: join(OT, `queue-${Math.random().toString(36).slice(2)}.json`), DESK_AUTOPILOT_STATE: OT, AUTOPILOT_WRITE_QUEUE: '1', PATH: `${FK}:${process.env.PATH}` };
    writeFileSync(env.DESK_QUEUE, JSON.stringify({ version: 1, batch: 'ot', tickets: {} }));
    const x = cli('plan-batch.mjs', ['--json', ...flags, ...keys], env);
    let o = { message: x.out };
    try { o = JSON.parse(x.out); } catch { /* the raw output, to show what failed */ }
    return { code: x.code, seeded: Object.keys(JSON.parse(readFileSync(env.DESK_QUEUE, 'utf8')).tickets ?? {}).sort().join(' '), msg: String(o.message), calls: readFileSync(join(OT, 'calls'), 'utf8').split('\n').filter((l) => l.startsWith('assign')) };
  };
  rec('OT-1'); rec('OT-2', 'Me'); rec('OT-3', 'Sam');
  const tj = (name, got, want) => t(name, JSON.stringify(got), JSON.stringify(want));
  let s = seed('yes', ['OT-1', 'OT-2', 'OT-3']);
  tj('#1591 AC1 at yes a plan-batch seed assigns the unassigned ticket to the person before it is placed, and no other', [s.code, s.calls, s.seeded], [0, ['assign OT-1 acc-me'], 'OT-1 OT-2']);
  tj('#1591 AC1 the plan says so, and the assignee read back', [s.msg.includes('ASSIGN — seeding assigns OT-1 to you'), s.msg.includes('assigned OT-1 to you (Me), read back')], [true, true]);
  rec('OT-1');
  s = seed('ask', ['OT-1', 'OT-2']);
  tj('#1591 AC2 at ask the seed is refused with the one question, and nothing is assigned or seeded', [s.code, s.calls, s.seeded, s.msg.includes('the queue is not seeded: OT-1 is unassigned and config §3 jira-assign-self is "ask": ask the person once whether to take it, then seed again with --assign yes')], [11, [], '', true]);
  s = seed('ask', ['OT-1', 'OT-2'], ['--assign', 'yes']);
  tj('#1591 AC2 the person\'s yes seeds it assigned', [s.code, s.calls, s.seeded], [0, ['assign OT-1 acc-me'], 'OT-1 OT-2']);
  rec('OT-1');
  s = seed('no', ['OT-1']);
  tj('#1591 AC2 at no it is seeded unassigned, saying its tracker steps run under jira-others', [s.code, s.calls, s.seeded, s.msg.includes('OT-1 is unassigned and config §3 jira-assign-self is not "yes": seeded unassigned, so its tracker steps run under §3 jira-others')], [0, [], 'OT-1', true]);
  writeFileSync(join(OT, 'OT-1.drop'), '');
  s = seed('yes', ['OT-1', 'OT-2']);
  tj('#1591 AC1 an assignment that does not read back refuses the seed, naming why', [s.code, s.seeded, s.msg.includes('OT-1: desk-jira assign ran, but it reads back as unassigned: the assignment did not stick')], [11, '', true]);
}

// DS-1142: a blocker queued in a sibling epic's live batch. At §3b "Epic sibling sync" yes the dependant
// joins that batch, held behind the blocker on its base, and what it blocks in the plan goes with it; at
// no it is held as today and the hold names the row.
{
  const seCfg = (row) => {
    const f = join(T, `se-config-${row}.md`);
    writeFileSync(f, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Epic sibling sync | \`no\` | \`${row}\` |\n\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`SE-[0-9]+\` |\n| Local database | \`none\` |\n| Person-step labels | \`ben-step\` |\n`);
    return f;
  };
  const needsBuild = (k) => ({ [k]: { needs: 'build', why: 'it calls what that adds' } });
  const recs = {
    'SE-11': { blockers: [{ key: 'SE-21', category: 'new' }], blocker_needs: needsBuild('SE-21') },
    'SE-12': { blockers: [{ key: 'SE-11', category: 'new' }], blocker_needs: needsBuild('SE-11') },
    'SE-13': { blockers: [] },
    'SE-14': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-13', category: 'new' }], blocker_needs: { ...needsBuild('SE-21'), ...needsBuild('SE-13') } },
    'SE-15': { blockers: [{ key: 'SE-13', category: 'new' }, { key: 'SE-11', category: 'new' }], blocker_needs: { ...needsBuild('SE-13'), ...needsBuild('SE-11') } },
    'SE-16': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-99', category: 'new' }], blocker_needs: needsBuild('SE-21') },
    'SE-17': { blockers: [], files_in_scope: ['src/SE-11.ts'] },
    'SE-18': { blockers: [{ key: 'SE-21', category: 'new' }], blocker_needs: needsBuild('SE-21'), files_in_scope: ['src/SE-11.ts'] },
    // A cycle a refused move could close: SE-31 is held behind SE-33, which moves and merges after SE-32,
    // and SE-31 and SE-32 share a file.
    'SE-31': { blockers: [{ key: 'SE-33', category: 'new' }], blocker_needs: needsBuild('SE-33'), files_in_scope: ['src/se-shared.ts'] },
    'SE-32': { blockers: [], files_in_scope: ['src/se-shared.ts'] },
    'SE-33': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-32', category: 'new' }], blocker_needs: { ...needsBuild('SE-21'), 'SE-32': { needs: 'merge', why: 'it only edits the same file' } } },
    // A deadlock a move could make: SE-41 needs SE-21 to build and SE-42 only to merge; SE-43 needs SE-41
    // only to merge. SE-41 moving alone would wait on SE-42 reaching SE-2's base through SE-1's promotion,
    // which waits on SE-43, which waits on SE-41 reaching this base through SE-2's.
    'SE-41': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-42', category: 'new' }], blocker_needs: { ...needsBuild('SE-21'), 'SE-42': { needs: 'merge', why: 'it only edits the same file' } } },
    'SE-42': { blockers: [] },
    'SE-43': { blockers: [{ key: 'SE-41', category: 'new' }], blocker_needs: { 'SE-41': { needs: 'merge', why: 'it only edits the same file' } } },
    // The same through a blocker queued in this batch but not in the plan: SE-52 is only merged after.
    'SE-51': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-52', category: 'new' }], blocker_needs: { ...needsBuild('SE-21'), 'SE-52': { needs: 'merge', why: 'it only edits the same file' } } },
    // A merge_after on the person's step queued here lifts once the step is Done in Jira, so it keeps no move here.
    'SE-53': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-54', category: 'new' }], blocker_needs: needsBuild('SE-21'), ben_steps: [{ step: 'SE-54' }] },
    // A step known only by its label that triage also called 'merge' is gated on landing once Done (its
    // labels no longer read), so it keeps the move here; one named in ben_steps stays a step, and moves.
    'SE-55': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-56', category: 'new', labels: ['ben-step'] }],
      blocker_needs: { ...needsBuild('SE-21'), 'SE-56': { needs: 'merge', why: 'it only edits the same file' } } },
    'SE-57': { blockers: [{ key: 'SE-21', category: 'new' }, { key: 'SE-54', category: 'new' }], ben_steps: [{ step: 'SE-54' }],
      blocker_needs: { ...needsBuild('SE-21'), 'SE-54': { needs: 'merge', why: 'it only edits the same file' } } },
    // SE-61 is held behind SE-62 (to move to SE-2) and SE-63 (to move to SE-9, but held behind SE-13,
    // which stays): split across two batches, then left behind one that stays.
    'SE-61': { blockers: [{ key: 'SE-62', category: 'new' }, { key: 'SE-63', category: 'new' }], blocker_needs: { ...needsBuild('SE-62'), ...needsBuild('SE-63') } },
    'SE-62': { blockers: [{ key: 'SE-21', category: 'new' }], blocker_needs: needsBuild('SE-21') },
    'SE-63': { blockers: [{ key: 'SE-91', category: 'new' }, { key: 'SE-13', category: 'new' }], blocker_needs: { ...needsBuild('SE-91'), ...needsBuild('SE-13') } },
  };
  const setUp = (here = {}) => {
    for (const n of ['SE-1', 'SE-2']) { rmSync(dirname(namedQ(n)), { recursive: true, force: true }); rmSync(namedS(n), { recursive: true, force: true }); }
    writeQ('SE-1', { epic: 'SE-1', base: 'feat/se-1', tickets: here });
    writeQ('SE-2', { epic: 'SE-2', base: 'feat/se-2', tickets: { 'SE-21': { key: 'SE-21', state: 'running', lane: 'A' } } });
    mkdirSync(join(namedS('SE-1'), 'triage'), { recursive: true });
    for (const [k, rec] of Object.entries(recs)) {
      writeFileSync(join(namedS('SE-1'), 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', change_kind: 'surface',
        branch: `feat/${k}`, files_in_scope: [`src/${k}.ts`], unknowns: [], epic: { key: 'SE-1' }, ...rec }));
    }
  };
  const sePlan = (row, keys, here) => {
    setUp(here);
    const x = cli('plan-batch.mjs', ['--json', '--batch', 'SE-1', ...keys], { DESK_CONFIG: seCfg(row), AUTOPILOT_WRITE_QUEUE: '1' });
    let msg = x.out;
    try { msg = String(JSON.parse(x.out).message); } catch { /* the raw output, to show what failed */ }
    return { code: x.code, msg, here: readQ('SE-1').tickets ?? {}, there: readQ('SE-2').tickets ?? {} };
  };

  let p = sePlan('yes', ['SE-11', 'SE-12', 'SE-13']);
  t('DS-1142 AC1 at yes the dependant joins the sibling epic\'s batch, held behind its blocker there',
    `${p.code} ${'SE-11' in p.here} ${p.there['SE-11']?.state} ${p.there['SE-11']?.held_by} ${p.there['SE-11']?.held_outside ?? null}`, '0 false parked SE-21 null');
  t('DS-1142 AC1 a ticket in the plan held behind it goes with it, held behind it there',
    `${'SE-12' in p.here} ${p.there['SE-12']?.held_by}`, 'false SE-11');
  t('DS-1142 AC1 a ticket with no blocker there stays', `${p.here['SE-13']?.state} ${'SE-13' in p.there}`, 'triaged false');
  t('DS-1142 AC1 the plan says each moves, naming the row', `${p.msg.includes('MOVES (into batch SE-2, its blocker SE-21 is there)')} ${p.msg.includes('MOVES (into batch SE-2, with SE-11, which it is held behind)')} ${p.msg.includes('SIBLING EPICS — joining the batch their blocker is in (config §3b "Epic sibling sync" yes)')}`, 'true true true');
  t('DS-1142 AC1 its triage record goes with it', existsSync(join(namedS('SE-2'), 'triage', 'SE-11.json')), true);
  // Planned in its new batch while its own epic's batch still runs, it is not refused as that epic's child.
  r = cli('plan-batch.mjs', ['--json', '--batch', 'SE-2', 'SE-11'], { DESK_CONFIG: seCfg('yes') });
  t('DS-1142 a ticket moved in as a sibling is planned in its new batch, not refused as its epic\'s child',
    `${p.there['SE-11']?.moved_from?.sibling} ${r.out.includes('whose feature batch SE-1 is running')}`, 'true false');

  // A ticket that stays, seeded first, is still seeded after the ticket it is held behind that moves.
  setUp();
  r = cli('plan-batch.mjs', ['--json', '--keep-order', '--batch', 'SE-1', 'SE-15', 'SE-13', 'SE-11'], { DESK_CONFIG: seCfg('yes'), AUTOPILOT_WRITE_QUEUE: '1' });
  p = { code: r.code, here: readQ('SE-1').tickets ?? {}, there: readQ('SE-2').tickets ?? {} };
  t('DS-1142 a ticket that stays never blocks the move of one it is held behind',
    `${p.code} ${'SE-11' in p.there} ${'SE-11' in p.here} ${p.here['SE-15']?.held_by} ${p.here['SE-15']?.held_outside}`, '0 true false SE-13|SE-11 SE-11');
  // The Measure: a dependant that stays behind one that moves is named in the plan with why.
  t('DS-1142 a dependant that stays behind a mover says why it stays',
    String(p.here['SE-15']?.park?.question).includes('SE-11 joins batch SE-2 with this plan, which reaches this base only through the default branch, and SE-15 stays in this batch: it is held behind SE-13, which stays in this batch'), true);
  // One that cannot move (a PR here) says that too.
  p = sePlan('yes', ['SE-11', 'SE-12'], { 'SE-12': { key: 'SE-12', state: 'parked', lane: 'A', result: { pr: 79 } } });
  t('DS-1142 a dependant that cannot move behind a mover says why it stays',
    `${'SE-11' in p.there} ${'SE-12' in p.there} ${p.here['SE-12']?.held_outside} ${String(p.here['SE-12']?.park?.question).includes('SE-12 stays in this batch: it has PR #79 against this batch\'s base')} ${p.msg.includes('~ stays in this batch (config §3b "Epic sibling sync" yes): it has PR #79 against this batch\'s base')}`, 'true false SE-11 true true');
  // Held behind tickets bound for two batches, one of which is then kept here: the reason names that one.
  setUp();
  writeQ('SE-9', { epic: 'SE-9', base: 'feat/se-9', tickets: { 'SE-91': { key: 'SE-91', state: 'running', lane: 'A' } } });
  r = cli('plan-batch.mjs', ['--json', '--batch', 'SE-1', 'SE-13', 'SE-61', 'SE-62', 'SE-63'], { DESK_CONFIG: seCfg('yes'), AUTOPILOT_WRITE_QUEUE: '1' });
  p = { code: r.code, msg: (() => { try { return String(JSON.parse(r.out).message); } catch { return r.out; } })(), here: readQ('SE-1').tickets ?? {}, there: readQ('SE-2').tickets ?? {} };
  for (const n of ['SE-9']) { rmSync(dirname(namedQ(n)), { recursive: true, force: true }); rmSync(namedS(n), { recursive: true, force: true }); }
  t('DS-1142 a dependant split across two batches, then left behind one kept here, names that one',
    `${p.code} ${'SE-62' in p.there} ${'SE-63' in p.here} ${'SE-61' in p.here} ${String(p.here['SE-61']?.park?.question).includes('SE-61 stays in this batch: it is held behind SE-63, which stays in this batch')} ${p.msg.includes('~ stays in this batch (config §3b "Epic sibling sync" yes): it is held behind SE-63, which stays in this batch')}`,
    '0 true true true true true');

  // A ticket the plan asks a question about stays, held as at no, so the question is not lost in the move.
  p = sePlan('yes', ['SE-16']);
  t('DS-1142 a ticket this plan asks about stays, held on its blocker in the sibling batch',
    `${p.msg.includes('NEEDS YOU BEFORE STAGE 3')} ${'SE-16' in p.there} ${p.here['SE-16']?.held_outside} ${String(p.here['SE-16']?.park?.question).includes('it stays here: this plan asks about it')} ${String(p.here['SE-16']?.plan_questions).includes('SE-99')}`,
    'true false SE-21 true true');

  // One with a PR against this batch's base stays, as transfer would refuse it.
  p = sePlan('yes', ['SE-11'], { 'SE-11': { key: 'SE-11', state: 'parked', lane: 'A', result: { pr: 77 } } });
  t('DS-1142 a ticket with a PR here stays, held on its blocker in the sibling batch',
    `${'SE-11' in p.there} ${p.here['SE-11']?.held_outside} ${String(p.here['SE-11']?.park?.question).includes('it stays here: it has PR #77 against this batch\'s base')}`, 'false SE-21 true');

  // The same for one on hold until its release: the question waits under the hold, and the release asks it.
  p = sePlan('yes', ['SE-11'], { 'SE-19': { key: 'SE-19', state: 'parked', lane: 'A', held_by: 'SE-11' },
    'SE-11': { key: 'SE-11', state: 'parked', lane: 'A', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', from: 'triaged', until_release: true } } });
  const kept = p.here['SE-11']?.park;
  r = cli('queue.mjs', ['--batch', 'SE-1', 'release', 'SE-11']);
  const freed = readQ('SE-1').tickets['SE-11'];
  t('DS-1865 a refused move of a ticket on hold until its release is asked once it is released, never lost',
    `${kept?.kind} ${kept?.held_by} ${r.code} ${freed?.state} ${String(freed?.park?.question).startsWith('could not join batch SE-2')}`, 'capacity SE-21 0 parked true');

  // Held for capacity while still queued, then planned: released queued, a pass would admit it again and
  // drop the merge order the plan gave it.
  p = sePlan('yes', ['SE-41', 'SE-42', 'SE-43'], { 'SE-43': { key: 'SE-43', state: 'parked', lane: 'A', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', from: 'queued' } } });
  r = cli('queue.mjs', ['--batch', 'SE-1', 'release', 'SE-43']);
  const fromQueued = readQ('SE-1').tickets['SE-43'];
  t('DS-1865 a ticket held while queued, then planned, is released triaged with the plan\'s merge order',
    `${p.here['SE-43']?.park?.kind} ${r.code} ${fromQueued?.state} ${fromQueued?.merge_order}`, 'capacity 0 triaged SE-41');

  // Two that share a file, both moves refused: the second refusal writes the first ticket again, its question kept.
  const later = (key) => ({ key, state: 'parked', lane: 'A', held_by: null, park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', from: 'triaged', until_release: true } });
  p = sePlan('yes', ['SE-11', 'SE-18'], { 'SE-19': { key: 'SE-19', state: 'parked', lane: 'A', held_by: 'SE-11|SE-18' }, 'SE-11': later('SE-11'), 'SE-18': later('SE-18') });
  t('DS-1865 two tickets on hold until their release that share a file, both moves refused, are chained and stay on hold',
    ['SE-11', 'SE-18'].map((k) => `${p.here[k]?.park?.kind} ${p.here[k]?.collides_with}`).join('; '), 'capacity SE-18; capacity SE-11');
  for (const k of ['SE-11', 'SE-18']) {
    r = cli('queue.mjs', ['--batch', 'SE-1', 'release', k]);
    const x = readQ('SE-1').tickets[k];
    t(`DS-1865 ${k}, released after both refusals, is parked on its own refused move`,
      `${r.code} ${x?.state} ${String(x?.park?.question).startsWith('could not join batch SE-2')} ${String(x?.park?.question).includes(`transfer ${k} `)}`, '0 parked true true');
  }

  // A move refused when the queue is seeded (a ticket outside the plan is held behind it) leaves it held
  // here as at no, what was to go with it stays behind it, and a ticket sharing its files is chained again.
  p = sePlan('yes', ['SE-11', 'SE-12', 'SE-17'], { 'SE-19': { key: 'SE-19', state: 'parked', lane: 'A', held_by: 'SE-11' } });
  t('DS-1142 a move refused at seeding holds it here on its blocker, and asks',
    `${p.msg.includes('NEEDS YOU BEFORE STAGE 3')} ${'SE-11' in p.there} ${p.here['SE-11']?.held_by} ${p.here['SE-11']?.held_outside} ${String(p.here['SE-11']?.park?.question).includes('could not join batch SE-2') && String(p.here['SE-11']?.park?.question).includes('held meanwhile by SE-21')}`,
    'true false SE-21 SE-21 true');
  t('DS-1142 what was to go with a refused move stays, held behind it here', `${'SE-12' in p.there} ${p.here['SE-12']?.held_by}`, 'false SE-11');
  t('DS-1142 a refused move is chained again with a ticket sharing its files',
    `${p.here['SE-17']?.collides_with} ${String(p.here['SE-11']?.collides_with).includes('SE-17')} ${[p.here['SE-17']?.merge_order, p.here['SE-17']?.held_by, p.here['SE-11']?.merge_order].some((v) => String(v).includes('SE-1'))}`,
    'SE-11 true true');

  // SE-31 stays (it has a PR here), so its hold on SE-33 is left behind while SE-33 is to move. The file
  // overlap is chained knowing that hold, so the refused move giving it back closes no cycle: SE-31 merges
  // after SE-32 (which SE-33 merges after), never SE-32 after SE-31.
  p = sePlan('yes', ['SE-31', 'SE-32', 'SE-33'], {
    'SE-19': { key: 'SE-19', state: 'parked', lane: 'A', held_by: 'SE-33' },
    'SE-31': { key: 'SE-31', state: 'parked', lane: 'A', result: { pr: 78 } },
  });
  t('DS-1142 a refused move closes no merge-order cycle with a pair chained while it was to go',
    `${'SE-33' in p.there} ${p.here['SE-31']?.held_by} ${p.here['SE-33']?.merge_order} ${String(p.here['SE-31']?.merge_order).includes('SE-32')} ${String(p.here['SE-32']?.merge_order).includes('SE-31')}`,
    'false SE-33 SE-32 true false');

  // A ticket that merges only after one staying here stays too, held as at no, so no promotion waits on the other.
  p = sePlan('yes', ['SE-41', 'SE-42', 'SE-43']);
  t('DS-1142 a ticket merging only after one that stays does not move',
    `${p.code} ${'SE-41' in p.there} ${p.here['SE-41']?.held_outside} ${p.here['SE-41']?.merge_order} ${p.here['SE-43']?.merge_order} ${String(p.here['SE-41']?.park?.question).includes('it stays here: it merges only after SE-42, which stays in this batch')}`,
    '0 false SE-21 SE-42 SE-41 true');

  p = sePlan('yes', ['SE-51'], { 'SE-52': { key: 'SE-52', state: 'triaged', lane: 'A' } });
  t('DS-1142 a ticket merging only after one queued here outside the plan does not move',
    `${p.code} ${'SE-51' in p.there} ${p.here['SE-51']?.held_outside} ${p.here['SE-51']?.merge_after} ${String(p.here['SE-51']?.park?.question).includes('it stays here: it merges only after SE-52, which stays in this batch')}`,
    '0 false SE-21 SE-52 true');

  p = sePlan('yes', ['SE-53'], { 'SE-54': { key: 'SE-54', state: 'parked', lane: 'A', park: { question: "the person's step" } } });
  t('DS-1142 a ticket merging only after the person\'s step queued here still moves, its step hold with it',
    `${p.code} ${'SE-53' in p.here} ${p.there['SE-53']?.held_by} ${p.there['SE-53']?.merge_after}`,
    '0 false SE-21 SE-54');

  p = sePlan('yes', ['SE-55'], { 'SE-56': { key: 'SE-56', state: 'parked', lane: 'A', park: { question: "the person's step" } } });
  t('DS-1142 a ticket merging only after the person\'s step, known by its label, that triage also called merge does not move',
    `${p.code} ${'SE-55' in p.there} ${p.here['SE-55']?.merge_after} ${String(p.here['SE-55']?.park?.question).includes('it stays here: it merges only after SE-56, which stays in this batch')}`,
    '0 false SE-56 true');

  p = sePlan('yes', ['SE-57'], { 'SE-54': { key: 'SE-54', state: 'parked', lane: 'A', park: { question: "the person's step" } } });
  t('DS-1142 a ticket merging only after the person\'s step named in its triage, which triage also called merge, still moves',
    `${p.code} ${'SE-57' in p.here} ${p.there['SE-57']?.held_by} ${p.there['SE-57']?.merge_after}`,
    '0 false SE-21 SE-54');

  // A pin to this computer goes with a ticket that moves.
  p = sePlan('yes', ['SE-11'], { 'SE-11': { key: 'SE-11', state: 'triaged', lane: 'A', location: 'local', pinned: 'needs the local GPU' } });
  t('DS-1142 a ticket pinned to this computer keeps its pin when it moves',
    `${'SE-11' in p.there} ${p.there['SE-11']?.location} ${p.there['SE-11']?.pinned}`, 'true local needs the local GPU');

  p = sePlan('yes', ['SE-13', 'SE-14']);
  t('DS-1142 at yes a dependant also held behind a ticket that stays is held here, saying why',
    `${p.code} ${p.here['SE-14']?.held_by} ${p.here['SE-14']?.held_outside} ${'SE-14' in p.there} ${String(p.here['SE-14']?.park?.question).includes('config §3b "Epic sibling sync" is yes, but it stays here: it is held behind SE-13, which stays in this batch')}`,
    '0 SE-13|SE-21 SE-21 false true');

  p = sePlan('no', ['SE-11', 'SE-12']);
  t('DS-1142 AC2 at no it is held as today, outside the batch', `${p.code} ${p.here['SE-11']?.state} ${p.here['SE-11']?.held_outside} ${'SE-11' in p.there} ${p.here['SE-12']?.held_by}`, '0 parked SE-21 false SE-11');
  t('DS-1142 AC2 the hold line names the row', String(p.here['SE-11']?.park?.question).includes('SE-21 is in batch SE-2 (epic SE-2), which reaches this base only through the default branch: config §3b "Epic sibling sync" is no'), true);

  // transfer --sibling only into a batch holding an open blocker of the ticket.
  setUp();
  writeQ('SE-1', { epic: 'SE-1', base: 'feat/se-1', tickets: { 'SE-13': { key: 'SE-13', state: 'triaged', lane: 'A' } } });
  r = cli('queue.mjs', ['--batch', 'SE-1', 'transfer', 'SE-13', 'SE-2', '--sibling']);
  t('DS-1142 transfer --sibling refuses a batch holding no open blocker of the ticket', r.code !== 0 && r.out.includes('batch SE-2 holds no open Jira blocker of SE-13, so --sibling does not apply') && 'SE-13' in readQ('SE-1').tickets, true);
  for (const n of ['SE-1', 'SE-2']) { rmSync(dirname(namedQ(n)), { recursive: true, force: true }); rmSync(namedS(n), { recursive: true, force: true }); }
}

// DS-1194: at §3b "Feature main first" on, a ticket planned into a batch on a base that is a sweep, carries
// a §4 Refactor label, or moves code out of a file an open standing-batch ticket lists joins the standing
// batch, and what it blocks in the plan stays, held until it is Done and on the base.
{
  const mfCfg = (row, specs = false, sib = false) => {
    const f = join(T, `mf-config-${row}${specs ? '-specs' : ''}${sib ? '-sib' : ''}.md`);
    writeFileSync(f, `${readFileSync(base.DESK_CONFIG, 'utf8')}\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Feature main first | \`shadow\` | \`${row}\` |\n${sib ? '| Epic sibling sync | `no` | `yes` |\n' : ''}\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`MF-[0-9]+\` |\n| Local database | \`none\` |\n${specs ? '| Acceptance specs | `node spec.mjs {ids}` |\n' : ''}`);
    return f;
  };
  // On the default branch: src/mf-shared.ts, which standing-batch ticket S-77 also lists, and src/mf-only.ts.
  for (const f of ['src/mf-shared.ts', 'src/mf-only.ts']) { mkdirSync(join(REPO, 'src'), { recursive: true }); writeFileSync(join(REPO, f), 'export {};\n'); }
  g(REPO, 'add', 'src');
  g(REPO, 'commit', '-q', '-m', 'files main has');
  g(REPO, 'push', '-q', 'origin', 'main');
  const standingState = join(HOME, '.desk-autopilot', SLUG);
  const recs = {
    'MF-11': { labels: ['refactor'] },
    'MF-12': { blockers: [{ key: 'MF-11', category: 'new' }], blocker_needs: { 'MF-11': { needs: 'build', why: 'it calls what that moves' } } },
    'MF-13': { labels: ['sweep'] },
    'MF-14': { files_in_scope: ['src/mf-shared.ts', 'src/mf-new.ts'] },
    'MF-15': { files_in_scope: ['src/mf-shared.ts'] },
    'MF-16': { files_in_scope: ['src/mf-only.ts', 'src/mf-new2.ts'] },
    // Every path is on the default branch, spelled `./` or as a directory: it moves nothing out.
    'MF-17': { files_in_scope: ['src/mf-shared.ts', './src/mf-only.ts', 'src/'] },
  };
  const standingRunning = { 'S-1': { key: 'S-1', state: 'running' }, 'S-77': { key: 'S-77', state: 'triaged', lane: 'A' } };
  const setUp = (standing = {}) => {
    rmSync(dirname(namedQ('MF-1')), { recursive: true, force: true }); rmSync(namedS('MF-1'), { recursive: true, force: true });
    writeQ('MF-1', { epic: 'MF-1', base: 'feat/mf-1', tickets: {} });
    writeFileSync(standingQ, JSON.stringify({ version: 1, batch: 'standing-mf', supervised: true, tickets: standingRunning, ...standing }));
    const archive = standingQ.replace(/\.json$/, '.archive.json');
    if (standing.archived) writeFileSync(archive, JSON.stringify({ version: 1, tickets: standing.archived })); else rmSync(archive, { force: true });
    mkdirSync(join(standingState, 'triage'), { recursive: true });
    writeFileSync(join(standingState, 'triage', 'S-77.json'), JSON.stringify({ ticket: 'S-77', lane: 'A', files_in_scope: ['src/mf-shared.ts'] }));
    mkdirSync(join(namedS('MF-1'), 'triage'), { recursive: true });
    for (const [k, rec] of Object.entries(recs)) {
      writeFileSync(join(namedS('MF-1'), 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', change_kind: 'surface',
        branch: `feat/${k}`, files_in_scope: [`src/${k}.ts`], unknowns: [], blockers: [], epic: { key: 'MF-1' }, ...rec }));
    }
  };
  // `feature`: the batch runs in feature mode, spine MF-10, with AC1 owned by MF-15 and AC2 by MF-11.
  const mfPlan = (row, { standing, feature = false, spine = {} } = {}) => {
    setUp(standing);
    if (feature) {
      writeFileSync(join(namedS('MF-1'), 'triage', 'MF-10.json'), JSON.stringify({ ticket: 'MF-10', type: 'Story', lane: 'A', lane_reason: 'r', summary: 'the spine', size: 'S', change_kind: 'surface',
        branch: 'feat/MF-10', files_in_scope: ['src/MF-10.spec.ts'], unknowns: [], blockers: [], epic: { key: 'MF-1' }, ...spine }));
      writeFileSync(join(namedS('MF-1'), 'expansion.json'), JSON.stringify({ parent: 'MF-1', containers: {}, criteria: [{ id: 'AC1', text: 'one' }, { id: 'AC2', text: 'two' }] }));
      writeFileSync(join(namedS('MF-1'), 'feature.json'), JSON.stringify({ epic: 'MF-1', spine: 'MF-10', owners: { AC1: 'MF-15', AC2: 'MF-11' } }));
    }
    const x = cli('plan-batch.mjs', ['--json', '--batch', 'MF-1', ...(feature ? ['MF-10'] : []), ...Object.keys(recs)], { DESK_CONFIG: mfCfg(row, feature), AUTOPILOT_WRITE_QUEUE: '1' });
    let msg = x.out;
    try { msg = String(JSON.parse(x.out).message); } catch { /* the raw output, to show what failed */ }
    return { code: x.code, msg, here: readQ('MF-1').tickets ?? {}, standing: JSON.parse(readFileSync(standingQ, 'utf8')).tickets ?? {} };
  };
  const placed = (p) => Object.keys(recs).map((k) => `${k}:${k in p.standing ? 'standing' : k in p.here ? 'here' : '-'}`).join(' ');

  let p = mfPlan('on');
  t('DS-1194 AC1 AC2 at on, the refactor, the sweep and the move out of a standing-batch file join the standing batch; the rest stay',
    `${p.code} ${placed(p)}`, '0 MF-11:standing MF-12:here MF-13:standing MF-14:standing MF-15:here MF-16:here MF-17:here');
  t('DS-1194 AC2 a scope naming files the default branch has as ./ or a directory moves nothing out, so it stays', `${p.here['MF-17']?.state} ${p.msg.includes('mf-only.ts), which standing')}`, 'triaged false');
  t('DS-1194 AC1 the ticket that needs the refactor is listed as blocked by it, held until it is Done and on the base',
    `${p.here['MF-12']?.state} ${p.here['MF-12']?.held_by} ${p.here['MF-12']?.held_outside} ${String(p.here['MF-12']?.park?.question).includes('MF-11 joins the standing batch with this plan (config §3b "Feature main first" on), which reaches this base only through the default branch')}`,
    'parked MF-11 MF-11 true');
  t('DS-1194 AC1 the moved ticket is marked as sent to land on main first', `${p.standing['MF-11']?.moved_from?.main_first} ${p.standing['MF-11']?.moved_from?.batch}`, 'true MF-1');
  t('DS-1194 AC1 the plan names each move and why',
    `${p.msg.includes('MOVES (into the standing batch, to land on main first: it is labelled refactor (config §4 Refactor labels))')} ${p.msg.includes('MOVES (into the standing batch, to land on main first: it is a sweep')} ${p.msg.includes('MAIN FIRST — joining the standing batch')}`,
    'true true true');
  t('DS-1194 AC2 the move out of a file names the file, the new file and the standing-batch ticket',
    p.msg.includes('it moves code out of src/mf-shared.ts (its scope adds src/mf-new.ts), which standing-batch ticket S-77 also lists'), true);
  t('DS-1194 AC2 a moved ticket is planned in the standing batch, not refused as its epic\'s child',
    cli('plan-batch.mjs', ['--json', 'MF-14'], { DESK_CONFIG: mfCfg('on') }).out.includes('whose feature batch MF-1 is running'), false);

  p = mfPlan('shadow');
  t('DS-1194 at shadow nothing moves, and the plan says what would', `${p.code} ${placed(p)} ${p.msg.includes('would join the standing batch to land on main first: it is labelled refactor')}`,
    '0 MF-11:here MF-12:here MF-13:here MF-14:here MF-15:here MF-16:here MF-17:here true');
  t('DS-1194 at shadow the dependant is held behind it here as before', p.here['MF-12']?.held_by, 'MF-11');
  p = mfPlan('off');
  t('DS-1194 at off nothing moves and nothing is said', `${placed(p)} ${p.msg.includes('standing batch')}`, 'MF-11:here MF-12:here MF-13:here MF-14:here MF-15:here MF-16:here MF-17:here false');

  // A standing batch that has finished, or runs on a base of its own, takes no ticket: each stays, unparked.
  for (const [name, standing, why] of [
    ['has finished', { tickets: { 'S-1': { key: 'S-1', state: 'done' } } }, 'the standing batch has finished'],
    ['has finished and archived every row', { tickets: {}, archived: { 'S-1': { key: 'S-1', state: 'done', result: { pr: 5 }, pr_status: { state: 'MERGED' } } } }, 'the standing batch has finished'],
    ['runs on a base', { base: 'feat/other' }, 'the standing batch runs on feat/other, not main'],
  ]) {
    p = mfPlan('on', { standing });
    t(`DS-1194 at on, a standing batch that ${name} takes nothing, and the plan says why`,
      `${placed(p)} ${p.here['MF-11']?.state} ${p.msg.includes(`stays in this batch, though it is labelled refactor (config §4 Refactor labels) (config §3b "Feature main first" on): ${why}`)}`,
      'MF-11:here MF-12:here MF-13:here MF-14:here MF-15:here MF-16:here MF-17:here triaged true');
  }

  // In feature mode: a refactor that owns a criterion's spec stays, held behind the spine; one that owns none
  // joins the standing batch though it is the epic's child, and is not held behind the spine.
  p = mfPlan('on', { feature: true });
  t('DS-1194 AC1 in feature mode the sweep and the move out join the standing batch; the criterion owner stays',
    `${p.code} ${placed(p)}`, '0 MF-11:here MF-12:here MF-13:standing MF-14:standing MF-15:here MF-16:here MF-17:here');
  t('DS-1194 AC1 in feature mode the refactor owning AC2 stays, held behind the spine, and the plan says why',
    `${p.here['MF-11']?.held_by} ${p.msg.includes('it owns the spec of AC2 in the feature plan')}`, 'MF-10 true');
  t('DS-1194 AC1 in feature mode a moved ticket is not held behind the spine', `${p.standing['MF-13']?.held_by ?? null} ${p.standing['MF-14']?.held_by ?? null}`, 'null null');
  r = cli('queue.mjs', ['--batch', 'MF-1', 'transfer', 'MF-15', 'standing', '--main-first']);
  t('DS-1194 transfer --main-first refuses a criterion owner in the batch\'s feature plan', `${r.code !== 0} ${r.out.includes('MF-15 owns the spec of AC1 in this batch\'s feature plan')} ${'MF-15' in (JSON.parse(readFileSync(standingQ, 'utf8')).tickets ?? {})}`, 'true true false');
  // Feature mode off in the queue (the spine parked at triage): the feature.json draft still names MF-15,
  // but the queue's owner table is the plan in force, so the owner guard does not refuse the move.
  writeQ('MF-1', { ...readQ('MF-1'), feature: false, owners: null });
  r = cli('queue.mjs', ['--batch', 'MF-1', 'transfer', 'MF-15', 'standing', '--main-first']);
  t('DS-1194 transfer --main-first reads criterion owners from the queue, not the feature.json draft', `${r.out.includes('owns the spec of')} ${existsSync(join(namedS('MF-1'), 'feature.json'))}`, 'false true');
  // The spine linked as blocked by the owner it must also hold: asked as a cycle through the spine, never dropped.
  p = mfPlan('on', { feature: true, spine: { blockers: [{ key: 'MF-11', category: 'new' }], blocker_needs: { 'MF-11': { needs: 'build', why: 'r' } } } });
  t('DS-1194 in feature mode a kept owner the spine waits on is asked about as a cycle, not started before the spine',
    `${p.code !== 0} ${p.msg.includes('so the queue is not seeded: 1 question(s) on the owner table')} ${'MF-11' in p.here}`, 'true true false');
  // In feature mode at "Epic sibling sync" yes, a refactor that needs a ticket queued in a sibling epic's
  // batch stays, held on it here: the standing batch would not hold it behind that ticket.
  setUp();
  rmSync(dirname(namedQ('MF-2')), { recursive: true, force: true }); rmSync(namedS('MF-2'), { recursive: true, force: true });
  writeQ('MF-2', { epic: 'MF-2', base: 'feat/mf-2', tickets: { 'MF-21': { key: 'MF-21', state: 'running', lane: 'A' } } });
  writeFileSync(join(namedS('MF-1'), 'triage', 'MF-10.json'), JSON.stringify({ ticket: 'MF-10', type: 'Story', lane: 'A', lane_reason: 'r', summary: 'the spine', size: 'S', change_kind: 'surface',
    branch: 'feat/MF-10', files_in_scope: ['src/MF-10.spec.ts'], unknowns: [], blockers: [], epic: { key: 'MF-1' } }));
  writeFileSync(join(namedS('MF-1'), 'triage', 'MF-18.json'), JSON.stringify({ ticket: 'MF-18', type: 'Task', lane: 'A', lane_reason: 'r', summary: 's', size: 'S', change_kind: 'surface',
    branch: 'feat/MF-18', files_in_scope: ['src/MF-18.ts'], unknowns: [], labels: ['refactor'], epic: { key: 'MF-1' },
    blockers: [{ key: 'MF-21', category: 'new' }], blocker_needs: { 'MF-21': { needs: 'build', why: 'it moves what that adds' } } }));
  writeFileSync(join(namedS('MF-1'), 'expansion.json'), JSON.stringify({ parent: 'MF-1', containers: {}, criteria: [{ id: 'AC1', text: 'one' }] }));
  writeFileSync(join(namedS('MF-1'), 'feature.json'), JSON.stringify({ epic: 'MF-1', spine: 'MF-10', owners: { AC1: 'MF-15' } }));
  r = cli('plan-batch.mjs', ['--json', '--batch', 'MF-1', 'MF-10', 'MF-15', 'MF-18'], { DESK_CONFIG: mfCfg('on', true, true), AUTOPILOT_WRITE_QUEUE: '1' });
  t('DS-1194 in feature mode a refactor waiting on a ticket in a sibling epic\'s batch stays, held on it, and the plan says why',
    `${'MF-18' in readQ('MF-1').tickets} ${'MF-18' in (JSON.parse(readFileSync(standingQ, 'utf8')).tickets ?? {})} ${readQ('MF-1').tickets['MF-18']?.held_outside} ${r.out.includes('it waits on MF-21 in a sibling epic\'s batch, which the standing batch would not hold it behind')}`,
    'true false MF-21 true');
  rmSync(dirname(namedQ('MF-2')), { recursive: true, force: true }); rmSync(namedS('MF-2'), { recursive: true, force: true });

  r = cli('queue.mjs', ['--batch', 'MF-1', 'transfer', 'MF-11', 'X-9', '--main-first']);
  t('DS-1194 transfer --main-first refuses any batch but the standing one', r.code !== 0 && r.out.includes('--main-first moves a ticket into the standing batch only'), true);
  setUp({ base: 'feat/other' });
  r = cli('queue.mjs', ['--batch', 'MF-1', 'add', 'MF-11']);
  r = cli('queue.mjs', ['--batch', 'MF-1', 'transfer', 'MF-11', 'standing', '--main-first']);
  t('DS-1194 transfer --main-first refuses a standing batch on a base of its own', `${r.code !== 0} ${r.out.includes('runs on feat/other, not main, so MF-11 would not land on main first')} ${'MF-11' in (JSON.parse(readFileSync(standingQ, 'utf8')).tickets ?? {})}`, 'true true false');
  rmSync(dirname(namedQ('MF-1')), { recursive: true, force: true }); rmSync(namedS('MF-1'), { recursive: true, force: true });
}

// The standing batch is never archived, even with a promotion that would archive a named one.
writeFileSync(standingQ, JSON.stringify({ version: 1, batch: 's1', promotion: { pr: 9 }, tickets: {} }));
t('the standing batch is never archived', A.archiveCheck(B.listBatches()[0], { state: () => 'MERGED', mergedAt: () => MERGED_AT }).archived === false && existsSync(standingQ), true);

// Requeue on a done ticket with its PR open, in a named batch the command does not name. The
// ticket is routed to the batch holding it whether --fresh comes before or after it.
writeQ('RQ-1', { epic: 'RQ-1', base: 'feat/rq-1', tickets: { 'RQ-5': { key: 'RQ-5', state: 'done', lane: 'A', result: { pr: 77 }, pr_status: { pr: 77, state: 'OPEN' } } } });
r = cli('queue.mjs', ['requeue', 'RQ-5']);
t('a bare requeue finds the ticket in its named batch and refuses it', r.code !== 0 && r.out.includes('RQ-5 is done on PR #77, which is still open') && readQ('RQ-1').tickets['RQ-5'].state === 'done', true);
r = cli('queue.mjs', ['requeue', '--fresh', 'RQ-5']);
t('requeue --fresh <TICKET> finds the ticket in its named batch and restarts it', r.code === 0 && r.out.includes('from Stage 0') && readQ('RQ-1').tickets['RQ-5'].state === 'triaged' ? true : r.out, true);

// DS-1168: a yes to a park the ask gate asked on a host action releases its gate, so the pass's loop
// (waitingOnRead) runs the handler; a no records clears-when none, and the pass never runs it.
{
  const { saveAnswer } = await import('../desk/bin/briefing.mjs');
  const { waitingOnRead } = await import('../desk/bin/batch-state.mjs');
  const since = '2026-12-06T10:00:00.000Z';
  const hostPark = () => ({ question: 'host action gateway-broker {"model": "m"}', since, clears_when: { kind: 'host-action', handler: 'gateway-broker', head: 'abc' }, gate: { mode: 'on', asked: true, why: 'w' } });
  writeQ('GY-1', { epic: 'GY-1', base: 'feat/gy-1', tickets: {
    'GY-2': { key: 'GY-2', state: 'parked', lane: 'A', park: hostPark() },
    'GY-3': { key: 'GY-3', state: 'parked', lane: 'A', park: hostPark() },
    'GY-4': { key: 'GY-4', state: 'parked', lane: 'A', park: { question: 'which copy?', since, clears_when: { kind: 'pr-merged', pr: 5 }, gate: { mode: 'on', asked: true, why: 'w' } } },
  } });
  mkdirSync(namedS('GY-1'), { recursive: true });
  r = cli('queue.mjs', ['gate-yes', 'GY-2']);
  t('DS-1168 gate-yes refuses a park with no answer since it parked, and the pass still runs nothing', r.code !== 0 && r.out.includes('no answer from the person') && !waitingOnRead(readQ('GY-1').tickets['GY-2']), true);
  for (const k of ['GY-2', 'GY-3', 'GY-4']) saveAnswer(namedS('GY-1'), k, k === 'GY-3' ? 'no' : 'yes', '2026-12-06T11:00:00.000Z');
  r = cli('queue.mjs', ['gate-yes', 'GY-2']);
  const g2 = readQ('GY-1').tickets['GY-2'];
  t('DS-1168 after a yes, gate-yes releases the gate and the pass runs the handler', r.code === 0 && g2.park.gate.asked === false && !!g2.park.gate.yes_at && waitingOnRead(g2) ? true : r.out, true);
  r = cli('queue.mjs', ['clears-when', 'GY-3', 'none']);
  t('DS-1168 after a no, clears-when none: the pass never runs the handler', r.code === 0 && !waitingOnRead(readQ('GY-1').tickets['GY-3']) ? true : r.out, true);
  r = cli('queue.mjs', ['gate-yes', 'GY-4']);
  t('DS-1168 gate-yes refuses a park that waits on nothing a pass runs', r.code !== 0 && r.out.includes('not a live read or host action') && readQ('GY-1').tickets['GY-4'].park.gate.asked === true, true);
}

if (fails) { console.log(`\n${fails} failure(s)`); process.exit(1); }
console.log('\nall passed');
