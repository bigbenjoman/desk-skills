// suite: fix target (DS-1133: a review fix try freezes its findings with a check each, and later tries run them first)
// layer: L2
// The review's checks line (desk-review verdict.mjs), the fix try's saved checks (fix-tries.mjs
// reviewFix, fixTarget), the saved checks settled before any model review (verifyTarget, --verify), the fix
// worker pushing with no review of its own so a red head fails first, and the diagnosis try before
// the person. No GitHub and no codex.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, VerdictError } from '../skills/desk-review/bin/verdict.mjs';
import * as FIX_TRIES_MOD from '../desk/bin/fix-tries.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import * as UNDRAFT_MOD from '../desk/bin/undraft.mjs';
import { scratch } from './scratch.mjs';
import { actCodes, coded } from './act_codes.mjs';

const {
  reviewChecks,
  withChecks,
  checkKind,
  reviewFix,
  reviewTry,
  fixTarget,
  verifyTarget,
  worktreeFile,
  regressionsBrief,
  fixBrief,
  fixTask,
  triesMade,
  draftChecksFix,
  budgetTries,
  ciReviewOwed,
  reviewOwedHold,
  verdictTry,
  feedbackFix,
  stuckFindings,
  FIX_TRIES_MAX,
} = coded(FIX_TRIES_MOD);
const { undraftCall } = coded(UNDRAFT_MOD);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const SHA = '0123456789abcdef0123456789abcdef01234567';
const HEAD = 'a'.repeat(40), H1 = 'b'.repeat(40), H2 = 'c'.repeat(40);
const seat = (role, vendor = 'claude') => ({ role, vendor, status: 'ran' });
const results = (findings, o = {}) => ({ sha: SHA, round: 1, gaps: 0, skipped_files: 0, seats: [seat('correctness'), seat('codex', 'codex')], findings, ...o });
const f = (o = {}) => ({ id: 'F1', seat: 'correctness', severity: 'P1', where: 'src/a.ts:12', result: 'CONFIRMED', refuted_by: 'codex', ...o });
const refused = (r) => { try { render(r); return 'accepted'; } catch (e) { return e instanceof VerdictError ? e.message : `threw ${e}`; } };
const TEST = { test: 'node --test tests/a.test.mjs' };
const TEXT = { file: 'src/a.ts', absent: 'eval(input)' };

// ---- AC1: the review gives each finding a check or marks it semantic, and the fix try saves it
const r1 = results([f({ check: TEST }), f({ id: 'F2', where: 'src/b.ts:4', semantic: true }), f({ id: 'F3', where: 'src/c.ts:9', severity: 'P0' }), f({ id: 'C1', seat: 'codex', where: 'src/d.ts:1', result: 'REJECTED', refuted_by: 'claude', check: TEXT })]);
const out = render(r1).split('\n');
t('DS-1133 AC1 the checks line is the last opening line', out.at(-1).startsWith('<!-- desk-review:checks v=1 findings=3 items='), true);
t('DS-1133 AC1 the verdict marker keeps its place', out[1].includes(' p0=1 p1=2 '), true);
const items = reviewChecks(out.join('\n'));
t('DS-1133 AC1 each counted finding is on it: its check, else semantic', JSON.stringify(items), JSON.stringify([
  { id: 'F1', where: 'src/a.ts:12', severity: 'P1', check: TEST }, { id: 'F2', where: 'src/b.ts:4', severity: 'P1', semantic: true }, { id: 'F3', where: 'src/c.ts:9', severity: 'P0', semantic: true }]));
t('DS-1133 AC1 a rejected finding is not on it', items.some((x) => x.id === 'C1'), false);
t('DS-1133 AC1 a clean review has no checks line', render(results([])).includes('desk-review:checks'), false);
t('DS-1133 AC1 no checks line reads as null', reviewChecks('<!-- desk-review:local -->'), null);
t('DS-1133 a check and semantic together are refused', refused(results([f({ check: TEST, semantic: true })])), 'finding F1: a finding has a check or is semantic, not both');
t('DS-1133 a check of two kinds is refused', refused(results([f({ check: { test: 'a', command: 'b' } })])).startsWith('finding F1: check is { test }'), true);
t('DS-1133 a multi-line command is refused', refused(results([f({ check: { command: 'a\nb' } })])), 'finding F1: check.command is one command on one line');
t('DS-1133 a text check outside the repo is refused', refused(results([f({ check: { file: '/etc/passwd', absent: 'x' } })])), 'finding F1: check.file is a repo-relative path on one line, with no ..');
t('DS-1133 a text check climbing out of the repo is refused, as checkKind refuses it', refused(results([f({ check: { file: 'a/../../x', absent: 'x' } })])), 'finding F1: check.file is a repo-relative path on one line, with no ..');
t('DS-1133 a checked finding needs no refuter', refused(results([f({ check: TEST, checked: true, refuted_by: undefined })])), 'accepted');
t('DS-1133 a checked finding names its check', refused(results([f({ checked: true, refuted_by: undefined })])), 'finding F1: a checked finding was settled by its saved check, so it names that check');
t('DS-1133 a checked finding has no refuted_by', refused(results([f({ check: TEST, checked: true })])), 'finding F1: a checked finding was settled by its check, not a refuter, so it has no refuted_by');
t('DS-1133 checkKind reads each form', [TEST, { command: 'x' }, TEXT, { file: 'a', present: 'y' }, { file: '../a', absent: 'y' }, {}].map(checkKind).join(), 'test,command,absent,present,,');

const body = [...out, '', 'P0 (1)', '- src/c.ts:9 the token is logged', 'P1 (2)', '- src/a.ts:12 the input is eval\'d', '- src/b.ts:4 the name reads wrong'].join('\n');
const verdict = { p0: '1', p1: '2', p2: '0', deferred: '0', gaps: '0' };
const try1 = reviewFix({ key: 'T-1' }, { pr: 9, head: HEAD, verdict, body });
t('DS-1133 AC1 try 1 is drafted', try1?.call, 'requeue');
t('DS-1133 AC1 try 1 saves each finding with its check or semantic', JSON.stringify(try1.fix.findings.map((x) => x.check ?? (x.semantic ? 'semantic' : 'none'))), JSON.stringify(['semantic', TEST, 'semantic']));
t('DS-1133 AC1 a review with no checks line marks every finding semantic', reviewFix({ key: 'T-1' }, { pr: 9, head: HEAD, verdict, body: body.replace(/^<!-- desk-review:checks.*$/m, '') }).fix.findings.every((x) => x.semantic), true);
t('DS-1133 AC1 a malformed check is semantic', withChecks([{ sev: 'P1', text: 'src/a.ts:12 x' }], [{ where: 'src/a.ts:12', severity: 'P1', check: { test: '' } }])[0].semantic, true);
t('DS-1133 AC1 two findings at one line and severity cannot be told apart, so both are semantic',
  withChecks([{ sev: 'P1', text: 'src/a.ts:12 x' }, { sev: 'P1', text: 'src/a.ts:12 y' }], [{ where: 'src/a.ts:12', severity: 'P1', check: TEST }, { where: 'src/a.ts:12', severity: 'P1', check: TEXT }]).every((x) => x.semantic && !x.check), true);
t('DS-1133 AC1 two entries for one finding cannot be told apart either',
  withChecks([{ sev: 'P1', text: 'src/a.ts:12 x' }], [{ where: 'src/a.ts:12', severity: 'P1', check: TEST }, { where: 'src/a.ts:12', check: TEXT }])[0].semantic, true);
t('DS-1133 AC1 the try brief names each check', fixBrief({ key: 'T-1', fix: try1.fix }).includes('(saved check, a test: `node --test tests/a.test.mjs` passes once it is fixed)'), true);

// ---- AC2 and AC3: a later review runs the saved checks first, and the model reads the rest
const done1 = [{ try: 1, head: HEAD, kind: 'review', findings: try1.fix.findings }];
const target = fixTarget({ fix_tries: done1 });
t('DS-1133 the target holds every finding try 1 froze, from its head', `${target.from === HEAD} ${target.findings.length}`, 'true 3');
t('DS-1133 no review fix try quoting a finding, no target', fixTarget({ fix_tries: [{ try: 1, head: HEAD, kind: 'checks' }] }), null);
const fa = { sev: 'P1', text: 'src/a.ts:12 the input is eval\'d' }, fb = { sev: 'P1', text: 'src/b.ts:4 the name reads wrong' };
const later = fixTarget({ fix_tries: [{ try: 1, head: HEAD, kind: 'review', findings: [{ ...fa, check: TEST }, { ...fb, semantic: true }] }, { try: 2, head: H1, kind: 'review', findings: [{ ...fa, semantic: true }] }] });
t('DS-1133 AC3 a finding a later review no longer raised is settled, so it leaves the target', later.findings.map((x) => x.text).join(), fa.text);
t('DS-1133 AC3 a finding keeps the check it was first frozen with', JSON.stringify(later.findings[0].check), JSON.stringify(TEST));
t('DS-1133 AC3 the range still starts at try 1\'s head', later.from, HEAD);
const gapsLast = fixTarget({ fix_tries: [{ try: 1, head: HEAD, kind: 'review', findings: [{ ...fa, check: TEST }] }, { try: 2, head: H1, kind: 'review', gaps: ['AC1'] }] });
t('DS-1133 AC3 a latest try that quoted only gaps leaves no finding open, never an earlier try\'s', `${gapsLast?.from === HEAD} ${gapsLast?.findings.length}`, 'true 0');
t('DS-1133 AC3 try 1 with only gaps still starts the range', fixTarget({ fix_tries: [{ try: 1, head: HEAD, kind: 'review', gaps: ['AC1'] }, { try: 2, head: H1, kind: 'review', findings: [fa] }] }).from, HEAD);
const tg = { from: HEAD, findings: [
  { sev: 'P1', text: 'src/a.ts:12 a command', check: { command: 'pass' } },
  { sev: 'P1', text: 'src/b.ts:4 a test', check: { test: 'fail' } },
  { sev: 'P0', text: 'src/c.ts:9 removed', check: { file: 'src/c.ts', absent: 'console.log(token)' } },
  { sev: 'P0', text: 'src/c.ts:20 still there', check: { file: 'src/c.ts', absent: 'leak()' } },
  { sev: 'P1', text: 'src/e.ts:2 the name reads wrong', semantic: true }] };
const v = verifyTarget(tg, { cwd: '/w', read: () => 'leak()\n' });
t('DS-1133 AC2 a test or command check is never run here: it is listed for the worker', v.run.map((x) => x.text).join(' | '), 'src/a.ts:12 a command | src/b.ts:4 a test');
t('DS-1133 AC2 a finding whose text check passes is closed', v.closed.map((x) => x.text).join(' | '), 'src/c.ts:9 removed');
t('DS-1133 AC2 one whose text check fails stays open, with no model', v.failing.map((x) => x.text).join(' | '), 'src/c.ts:20 still there');
t('DS-1133 AC3 the model is left only the semantic ones', v.semantic.map((x) => x.text).join(), 'src/e.ts:2 the name reads wrong');
const brief = regressionsBrief(v);
t('DS-1133 AC2 the brief has the worker run each listed check in a form its settings allow', brief.includes('Run each of these yourself, in a form your settings allow') && brief.includes('- P1: src/b.ts:4 a test — `fail`'), true);
t('DS-1133 AC3 the model reads the range since try 1', brief.includes(`the range ${HEAD}..HEAD for regressions, and nothing before it, unless desk-review's fix-range rules say the range does not hold`), true);
t('DS-1133 AC3 and only the semantic findings still open', brief.includes('- P1: src/e.ts:2 the name reads wrong') && !brief.includes('src/c.ts:9 removed'), true);
const gone = Object.assign(new Error('no such file'), { code: 'ENOENT' }), denied = Object.assign(new Error('denied'), { code: 'EACCES' });
const one = { findings: [{ sev: 'P1', text: 'x:1', check: { file: 'gone.ts', absent: 'y' } }] };
t('DS-1133 a text check on a file now gone passes when absent', verifyTarget(one, { read: () => { throw gone; } }).closed.length, 1);
t('DS-1133 a file that cannot be read for another reason is left to the model, never closed', `${verifyTarget(one, { read: () => { throw denied; } }).closed.length} ${verifyTarget(one, { read: () => { throw denied; } }).semantic.length}`, '0 1');
const rr = reviewTry({ key: 'T-1', fix_tries: done1 }, { pr: 9, head: H1, why: 'no verdict at its head' });
t('DS-1133 AC2 the review try of a later head carries the target', rr.fix.target?.from, HEAD);
const rb = fixBrief({ key: 'T-1', fix: rr.fix });
t('DS-1133 AC2 its brief runs the saved checks before any finder', rb.includes('fix-tries.mjs --verify desk-fix-target.json --regressions-only` before any finder or refuter is called'), true);
t('DS-1133 AC3 its brief reads the range since try 1', rb.includes(`\`${HEAD}..HEAD\``), true);
t('DS-1133 a review try with no target says nothing of checks', fixBrief({ key: 'T-1', fix: reviewTry({ key: 'T-1' }, { pr: 9, head: H1, why: 'w' }).fix }).includes('Saved checks'), false);

// The CLI, from a worktree root: its result on stdout, and no command a check names is run.
const dir = scratch('fix-target-');
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'src', 'c.ts'), 'ok\n');
writeFileSync(join(dir, 'desk-fix-target.json'), JSON.stringify({ from: HEAD, findings: [
  { sev: 'P1', text: 'a:1', check: { command: 'touch ran-a' } }, { sev: 'P1', text: 'b:1', check: { test: 'touch ran-b' } },
  { sev: 'P0', text: 'c:1', check: { file: 'src/c.ts', absent: 'leak' } }, { sev: 'P0', text: 'e:1', check: { file: 'src/c.ts', present: 'fixed' } }, { sev: 'P1', text: 'd:1', semantic: true }] }));
const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'fix-tries.mjs'), '--verify', ...args], { cwd: dir, encoding: 'utf8' });
const c1 = cli('desk-fix-target.json');
let parsed = null;
try { parsed = JSON.parse(c1.stdout); } catch { parsed = null; }
t('DS-1133 AC2 --verify prints the result as JSON on stdout', parsed ? [parsed.closed.length, parsed.failing.length, parsed.run.length, parsed.semantic.length].join() : `unreadable: ${c1.stdout} ${c1.stderr}`, '1,1,2,1');
t('DS-1133 --verify runs no command a check names', existsSync(join(dir, 'ran-a')) || existsSync(join(dir, 'ran-b')), false);
t('DS-1133 AC3 --regressions-only prints what the model reads', cli('desk-fix-target.json', '--regressions-only').stdout.startsWith('Saved checks: 1 closed (no model review), 1 still failing (open, CONFIRMED by their check), 2 for you to run, 1 semantic.'), true);
t('DS-1133 --verify refuses a missing target', cli('nope.json').status, 2);
const outside = scratch('fix-target-out-');
writeFileSync(join(outside, 'secret.json'), 'TOKEN=sk_live_x');
const c2 = cli(join(outside, 'secret.json'));
t('DS-1133 --verify refuses a target outside its worktree, quoting none of it', `${c2.status} ${c2.stderr.includes('sk_live')}`, '2 false');
writeFileSync(join(dir, '.env.local'), 'KEY=abc');
t('DS-1133 --verify never reads a dotenv file, even in its worktree', verifyTarget({ findings: [{ sev: 'P1', text: 'x:1', check: { file: '.env.local', absent: 'abc' } }] }, { cwd: dir }).semantic.length, 1);
writeFileSync(join(dir, 'secrets.local'), 'KEY=abc');
const envRefused = (reads) => { try { worktreeFile(dir, join(dir, 'secrets.local'), reads); return false; } catch (e) { return e.code === 'EOUTSIDE'; } };
t('DS-1133 --verify refuses a §4 Env files path whose name is not a dotenv one, as desk-env lines does', envRefused({ dirs: [dir], creds: null, envFiles: [join(dir, 'secrets.local')] }), true);
t('DS-1133 and reads it where it is no env file', envRefused({ dirs: [dir], creds: null, envFiles: [] }), false);
// A worker whose settings wrote no sidecar (the wrappers lever off) reads the same rows from its repo's
// config, kept apart here from the caller's own HOME and desk environment.
const home = scratch('fix-target-home-');
const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DESK_')));
const noSide = { ...bare, HOME: home, GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', DESK_HOME: join(ROOT, 'desk'), DESK_STATE: join(home, 'state'), DESK_AUTOPILOT_STATE: join(home, 'state'), DESK_LOCK_DIR: join(home, 'locks'), DESK_AUTOPILOT_WORKER: '1', DESK_WORKER_SETTINGS: join(outside, 'none.json') };
writeFileSync(join(home, 'gitconfig'), '');
const verifyIn = (cwd, file) => spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'fix-tries.mjs'), '--verify', file], { cwd, encoding: 'utf8', env: noSide });
t('DS-1133 --verify reads nothing in a worker with no sidecar whose config cannot be read', verifyIn(dir, 'desk-fix-target.json').status, 2);
const repo = scratch('fix-target-repo-');
const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.email=t@e', '-c', 'user.name=t', ...a], { encoding: 'utf8', env: noSide });
git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'init'); git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
const creds = join(home, '.config', 'desk', 'repos', 'acme__widgets');
mkdirSync(creds, { recursive: true });
writeFileSync(join(creds, 'config.md'), ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${repo}\` |`, '',
  '## 4. Toolchain', '| Field | Value |', '|---|---|', '| Tracker | `none` |', '| Package manager | `none` |', '| Command prefix | `none` |', '| Install | `none` |', '| Unit tests | `bash tests/run.sh` |', '| Env files | `config/app.secrets` |', ''].join('\n'));
mkdirSync(join(repo, 'config'));
writeFileSync(join(repo, 'config', 'app.secrets'), 'KEY=abc');
writeFileSync(join(repo, 'c.ts'), 'ok\n');
writeFileSync(join(repo, 'target.json'), JSON.stringify({ findings: [{ sev: 'P1', text: 'x:1', check: { file: 'config/app.secrets', absent: 'abc' } }, { sev: 'P1', text: 'y:1', check: { file: 'c.ts', absent: 'leak' } }] }));
const c4 = verifyIn(repo, 'target.json');
t('DS-1133 a worker with no sidecar still runs --verify, refusing its configured env file from config', (() => { try { const v = JSON.parse(c4.stdout); return `${v.semantic.map((f) => f.text)} ${v.closed.map((f) => f.text)}`; } catch { return `unreadable: ${c4.status} ${c4.stdout} ${c4.stderr}`; } })(), 'x:1 y:1');
// Run from a subdirectory of a linked worktree, the configured env file is still found at its path from
// the worktree's top level, not from the cwd, so it is refused there too.
const wt = join(scratch('fix-target-wt-'), 'wt');
git('worktree', 'add', '-q', wt);
mkdirSync(join(wt, 'config'), { recursive: true });
writeFileSync(join(wt, 'config', 'app.secrets'), 'KEY=abc');
writeFileSync(join(wt, 'config', 'sub-target.json'), JSON.stringify({ findings: [{ sev: 'P1', text: 'x:1', check: { file: 'app.secrets', absent: 'abc' } }] }));
const c5 = verifyIn(join(wt, 'config'), 'sub-target.json');
t('DS-1133 --verify from a worktree subdirectory still refuses its configured env file', (() => { try { const v = JSON.parse(c5.stdout); return `${v.semantic.map((f) => f.text)} ${v.failing.length}`; } catch { return `unreadable: ${c5.status} ${c5.stdout} ${c5.stderr}`; } })(), 'x:1 0');
const side = join(outside, 'w.json');
writeFileSync(join(outside, 'w.wrappers.json'), JSON.stringify({ dirs: [dir], creds: null, envFiles: [join(dir, 'secrets.local')] }));
writeFileSync(join(dir, 'env-target.json'), JSON.stringify({ findings: [{ sev: 'P1', text: 'x:1', check: { file: 'secrets.local', absent: 'abc' } }] }));
const c3 = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'fix-tries.mjs'), '--verify', 'env-target.json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_WORKER: '1', DESK_WORKER_SETTINGS: side } });
t('DS-1133 a worker\'s --verify leaves a check on its configured env file to the model, unread', (() => { try { return JSON.parse(c3.stdout).semantic.length; } catch { return `unreadable: ${c3.stdout} ${c3.stderr}`; } })(), 1);
t('DS-1133 nor a file outside it through a link', (() => { try { symlinkSync(join(outside, 'secret.json'), join(dir, 'link.json')); } catch { return 'no link'; } return verifyTarget({ findings: [{ sev: 'P1', text: 'x:1', check: { file: 'link.json', present: 'TOKEN' } }] }, { cwd: dir }).semantic.length; })(), 1);

// ---- AC4: the fix worker pushes with no review of its own, so a red head fails before any model review
const task = fixTask({ key: 'T-1', fix: try1.fix });
t('DS-1133 AC4 a review fix try posts no review of its own', task.includes('Skip Stage 4b and post no review of the new head yourself'), true);
// Out of draft too: a ready PR's review fix and diagnosis try push CI-first, with no review of their own.
const readyTask = fixTask({ key: 'T-1', fix: { ...try1.fix, ready: true } });
t('DS-1133 AC4 a ready PR\'s review fix try posts no review of its own either', `${readyTask.includes('Skip Stage 4b')} ${readyTask.includes('self-review it (Stage 4b)')} ${readyTask.includes('leave the PR out of draft')}`, 'true false true');
const readyDiagFix = { try: 1, of: 1, pr: 9, head: HEAD, kind: 'diagnosis', what: 'w', stuck_why: 'w', left: [], ready: true };
t('DS-1133 AC4 nor does a ready PR\'s diagnosis try', `${fixTask({ key: 'T-1', fix: readyDiagFix }).includes('Skip Stage 4b')} ${fixTask({ key: 'T-1', fix: readyDiagFix }).includes('self-review it (Stage 4b)')}`, 'true false');
// Its green head is then owed a review try with no merge grant (ciReviewOwed, read by the pass's atHead),
// and its red head goes to fixCall: verdictTry reaches driverReviewTry only on a green head.
// The pass records `ready` on each try in fix_tries (applyFix), which ciReviewOwed reads.
const done = (fix) => ({ ...fix, finished: '2026-12-01T00:00:00Z' });
const rec = (fix) => ({ try: fix.try, head: fix.head, kind: fix.kind, what: fix.what, ...(fix.ready ? { ready: true } : {}), ...(fix.person ? { person: true } : {}) });
const owes = (fix, head, before = []) => ciReviewOwed({ fix, fix_tries: [...before, rec(fix)] }, head);
const readyTry = { ...try1.fix, ready: true };
t('DS-1133 AC4 a finished ready review fix try that pushed owes its new head a review', owes(done(readyTry), H2), true);
t('DS-1133 AC4 so does a ready diagnosis try', owes(done(readyDiagFix), H2), true);
t('DS-1133 AC4 not one that pushed nothing', owes(done(readyTry), try1.fix.head), false);
t('DS-1133 AC4 nor one still running', owes(readyTry, H2), false);
t('DS-1133 AC4 nor a draft\'s (undraft reviews that)', owes(done(try1.fix), H2), false);
t('DS-1133 AC4 nor the person\'s own try, which reviews itself', owes(done({ ...readyTry, person: true }), H2), false);
// A red check's fix try after it posts no verdict of its own, so the head it leaves is still owed.
const checksAfter = { try: 1, of: 2, pr: 9, head: H1, kind: 'checks', what: 'red' };
t('DS-1133 AC4 the head a checks try left after a CI-first try is still owed its review', owes(done(checksAfter), H2, [rec(readyTry)]), true);
const greenReady = { pr: 9, state: 'OPEN', isDraft: false, head: H2, checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }] };
const owedAt = { head: H2, clean: false, why: 'no desk-review verdict at the head', settle: false, person: false, owed: true };
const rv = verdictTry({ key: 'T-1', fix: done(readyTry), fix_tries: [rec(readyTry)] }, greenReady, { required: ['tests'], atHead: () => owedAt });
t('DS-1133 AC4 a ready PR\'s green owed head goes to a review try, marked owed, not held', `${rv?.call} ${rv?.fix?.kind} ${rv?.fix?.owed} ${rv?.fix?.held} ${rv?.fix?.ready}`, 'requeue rereview true undefined true');
t('DS-1133 AC4 its brief says the fix try pushed it with no review', fixBrief({ key: 'T-1', fix: rv.fix }).includes('pushed its head'), true);
t('DS-1133 AC4 that review try keeps the head owed, for its second try there', owes(done(rv.fix), H2, [rec(readyTry)]), true);
t('DS-1133 AC4 once a review try has run at that head, a later head is not owed one', ciReviewOwed({ fix: done(checksAfter), fix_tries: [rec(readyTry), rec(rv.fix), rec(checksAfter)] }, 'e'.repeat(40)), false);
// A review try dropped unrun because the head moved (unrunFields: no_worker, out of fix_tries) leaves
// the new head owed the review that never ran.
t('DS-1133 AC4 a review try dropped unrun leaves the moved head still owed', ciReviewOwed({ fix: { ...rv.fix, no_worker: true }, fix_tries: [rec(readyTry)] }, 'e'.repeat(40)), true);
// A queued review try withdrawn (queue.mjs withdraw clears `fix` and marks its entry withdrawn) leaves its
// head owed the review that never ran, so the manual-merge report still holds it.
const withdrawnT = { key: 'T-1', fix: null, fix_tries: [rec(readyTry), { ...rec(rv.fix), withdrawn: '2026-12-02T00:00:00Z' }] };
t('DS-1133 AC4 a queued review try withdrawn leaves its head still owed', ciReviewOwed(withdrawnT, H2), true);
t('DS-1133 AC4 and the manual-merge report still holds it', reviewOwedHold(withdrawnT, greenReady), true);
// A later head (a red check's fix after the withdrawn review try) is still owed: that review try never ran.
const H3 = 'e'.repeat(40);
const movedOn = { key: 'T-1', fix: done({ ...checksAfter, head: H2 }), fix_tries: [...withdrawnT.fix_tries, rec({ ...checksAfter, head: H2 })] };
t('DS-1133 AC4 a review try withdrawn at an earlier head does not count as one that ran', ciReviewOwed(movedOn, H3), true);
t('DS-1133 AC4 a ticket with no ready CI-first try owes nothing with no current try either', ciReviewOwed({ key: 'T-1', fix: null, fix_tries: [rec(try1.fix)] }, H2), false);
// The pass holds the merge report as an owed review ('stuck' in sentNow) for a stuck call on an owed head
// unless it is the feedback route's (`feedback`), which waits on the reviewer and reads as changes requested.
const fbDone = { try: 1, of: 2, pr: 9, head: H2, kind: 'feedback', what: 'review feedback: changes requested', finished: '2026-12-01T00:00:00Z' };
const owedHist = { key: 'T-1', fix: fbDone, fix_tries: [rec(readyTry), rec(rv.fix), rec(fbDone)] };
t('DS-1133 AC4 a finished feedback try after the head\'s review try leaves ciReviewOwed true at that head', ciReviewOwed(owedHist, H2), true);
const fbStuck = feedbackFix(owedHist, { pr: 9, head: H2, decision: 'CHANGES_REQUESTED', threads: [] });
t('DS-1133 AC4 so a changes-requested stuck call there is marked the feedback route\'s', `${fbStuck?.call} ${fbStuck?.feedback}`, 'stuck true');
const fbSpent = feedbackFix({ key: 'T-1', fix_tries: [{ ...rec(fbDone), head: H2 }, { ...rec(fbDone), try: 2, head: H2 }] }, { pr: 9, head: H2, decision: null, threads: [{ id: 'T1', text: 'src/a.ts:1 fix it' }] });
t('DS-1133 AC4 as is one with threads left after its tries', `${fbSpent?.call} ${fbSpent?.feedback}`, 'stuck true');
const rvSpent = reviewTry({ key: 'T-1', fix_tries: [rec(readyTry), rec(rv.fix), rec(rv.fix)] }, { pr: 9, head: H2, why: 'no verdict' });
t('DS-1133 AC4 a review try stuck at the owed head is not the feedback route\'s, so it holds the merge', `${rvSpent?.call} ${rvSpent?.feedback}`, 'stuck undefined');
const redReady = { ...greenReady, checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }] };
t('DS-1133 AC4 a red one gets no review try', verdictTry({ key: 'T-1', fix: done(readyTry), fix_tries: [rec(readyTry)] }, redReady, { required: ['tests'], atHead: () => owedAt }), null);
// The manual-merge report holds an owed head whatever route the fix tries step took (a failed thread read,
// a review try not requeued), unless this pass read a clean verdict at it or an outside reviewer passed it.
const owedT = { key: 'T-1', fix: done(readyTry), fix_tries: [rec(readyTry)] };
t('DS-1133 AC4 the manual-merge report holds an owed head with no clean read this pass', reviewOwedHold(owedT, greenReady), true);
t('DS-1133 AC4 but not one with a clean verdict read at that head this pass', reviewOwedHold(owedT, greenReady, { cleanNow: new Set([`T-1@${H2}`]) }), false);
t('DS-1133 AC4 a clean read at another head does not lift it', reviewOwedHold(owedT, greenReady, { cleanNow: new Set([`T-1@${H1}`]) }), true);
t('DS-1133 AC4 nor is it held under a merge grant (the driver waits on the verdict)', reviewOwedHold(owedT, greenReady, { grant: true }), false);
t('DS-1133 AC4 nor with no §4 Local review command, where no verdict is read and no review try goes', reviewOwedHold(owedT, greenReady, { review: false }), false);
t('DS-1133 AC4 nor where the head owes no review', reviewOwedHold({ key: 'T-1', fix: done(readyTry), fix_tries: [rec(readyTry)] }, { ...greenReady, head: try1.fix.head }), false);
const extChecks = [{ name: 'Outside review', kind: 'external', login: 'bot' }];
const extPassed = { ...greenReady, checks: [...greenReady.checks, { name: 'Outside review', status: 'completed', conclusion: 'success' }] };
t('DS-1133 AC4 nor where an outside reviewer\'s state check passed at the head', reviewOwedHold(owedT, extPassed, { stateChecks: extChecks }), false);
t('DS-1133 AC4 the person\'s own try still self-reviews', fixTask({ key: 'T-1', fix: { ...try1.fix, person: true } }).includes('self-review it (Stage 4b)'), true);
const cfg = { localReview: '/desk-review', clean: 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0', handle: 'me', required: ['tests'] };
const pr = (conclusion) => ({ number: 9, head: H1, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', reviews: [], checks: [{ name: 'tests', status: 'completed', conclusion, runId: 5 }] });
t('DS-1133 AC4 a red head with no review goes to a fix try, not a review', undraftCall({ key: 'T-1' }, pr('failure'), cfg)?.call, 'checks');
t('DS-1133 AC4 a green one goes to a review try', undraftCall({ key: 'T-1' }, pr('success'), cfg)?.call, 'review');

// ---- AC5: the tries spent, one fresh-context diagnosis try before the person
const p1Body = [...render(results([f({ check: TEST })])).split('\n'), '', 'P1 (1)', '- src/a.ts:12 the input is eval\'d'].join('\n');
const p1 = { p0: '0', p1: '1', p2: '0', deferred: '0', gaps: '0' };
const item = [{ sev: 'P1', text: 'src/a.ts:12 the input is eval\'d', check: TEST }];
const spent = [{ try: 1, head: HEAD, kind: 'review', findings: item }, { try: 2, head: H1, kind: 'review', findings: item }];
const d = reviewFix({ key: 'T-1', fix_tries: spent }, { pr: 9, head: H2, verdict: p1, body: p1Body });
t('DS-1133 AC5 the last try failed: a diagnosis try, not the person', `${d.call} ${d.fix?.kind}`, 'requeue diagnosis');
t('DS-1133 AC5 it carries what the person would be told', /^review not clean after 2 fix tries \(2 review\): 1 P1 — still open after 2 fix tries that quoted it: P1: (- )?src\/a\.ts:12/.test(d.fix.stuck_why), true);
t('DS-1133 AC5 and the findings with their checks', JSON.stringify(d.fix.findings[0].check), JSON.stringify(TEST));
t('DS-1133 AC5 it is not one of the fix tries', triesMade([...spent, { try: 1, head: H2, kind: 'diagnosis' }]), FIX_TRIES_MAX);
t('DS-1133 AC5 the report names it', tryLabel(d.fix), 'diagnosis try');
t('DS-1133 AC5 its brief quotes the stuck reason', fixBrief({ key: 'T-1', fix: d.fix }).includes('## Diagnosis try: PR #9'), true);
t('DS-1133 AC5 its task pushes for CI first and asks its diagnosis', /Skip Stage 4b[\s\S]*said=<one line: the cause you found/.test(fixTask({ key: 'T-1', fix: d.fix })), true);
const after = reviewFix({ key: 'T-1', fix_tries: [...spent, { try: 1, head: H2, kind: 'diagnosis' }] }, { pr: 9, head: 'd'.repeat(40), verdict: p1, body: p1Body });
t('DS-1133 AC5 once it ran, the ticket goes to the person', after.call, 'stuck');
t('DS-1133 AC4 a review fix stuck after the diagnosis try is not the feedback route\'s, so on an owed head it holds the merge', after.feedback, undefined);
t('DS-1133 AC5 naming the diagnosis try', after.why.includes(`(after the diagnosis try at ${H2.slice(0, 12)})`), true);
// The diagnosis tail is not the last finding's text, so a person's fix and needs-you quote no head from it.
const said = stuckFindings(`${after.why}; the last try said: P1: not a finding`);
t('DS-1133 AC5 the stuck findings leave the diagnosis tail out', said.length && said.every((f) => !/diagnosis try|not a finding/.test(f.text)), true);
const ceiling = [1, 2, 3, 4].map((n) => ({ try: n, head: String(n).repeat(40), kind: 'review', findings: [{ sev: 'P1', text: `src/x.ts:${n} x` }] }));
t('DS-1133 AC5 the ceiling reached: a diagnosis try too', reviewFix({ key: 'T-1', fix_tries: ceiling }, { pr: 9, head: H2, verdict: p1, body: p1Body }).fix?.kind, 'diagnosis');
t('DS-1133 AC5 a diagnosis try given back leaves the diagnosis to make', reviewFix({ key: 'T-1', fix_tries: [...spent, { try: 1, head: H2, kind: 'diagnosis', refunded: '2026-11-30T00:00:00Z' }] }, { pr: 9, head: 'd'.repeat(40), verdict: p1, body: p1Body }).fix?.kind, 'diagnosis');
const redSpent = draftChecksFix({ key: 'T-1', fix_tries: spent }, { pr: 9, head: H2, failing: [{ name: 'tests', runId: 5 }] }, { repo: 'acme/widgets' });
t('DS-1133 AC5 the last review fix try left CI red: a diagnosis try too, not the person, kept in draft', `${redSpent?.call} ${redSpent?.fix?.kind} ${redSpent?.fix?.ready}`, 'requeue diagnosis undefined');
t('DS-1133 AC5 a draft\'s diagnosis task leaves it in draft', fixTask({ key: 'T-1', fix: redSpent.fix }).includes('leave the PR in draft'), true);
t('DS-1133 AC5 it names the red check as still open', redSpent?.fix?.left?.join(), 'red check: tests');
const redAfter = draftChecksFix({ key: 'T-1', fix_tries: [...spent, { try: 1, head: H2, kind: 'diagnosis' }] }, { pr: 9, head: 'd'.repeat(40), failing: [{ name: 'tests', runId: 5 }] }, { repo: 'acme/widgets' });
t('DS-1133 AC5 red after the diagnosis try: the person, saying it ran', `${redAfter?.call} ${String(redAfter?.why).endsWith('(after the diagnosis try)')}`, 'stuck true');
t('DS-1133 checks tries alone, with no review fix try, go to the person as before', draftChecksFix({ key: 'T-1', fix_tries: [{ try: 1, head: HEAD, kind: 'checks' }, { try: 2, head: H1, kind: 'checks' }] }, { pr: 9, head: H2, failing: [{ name: 'tests', runId: 5 }] }, { repo: 'acme/widgets' })?.call, 'stuck');
// Under the progress-budget lever the budget is the try cap, so its spent answers take the diagnosis try too.
const ON = { levers: { set: ['progress-budget'] } };
// A stalled review try under the budget goes straight to diagnosis; model escalation is held.
const bStep = reviewFix({ key: 'T-1', ...ON, fix_tries: spent }, { pr: 9, head: H2, verdict: p1, body: p1Body });
t('DS-1133 AC5 under the budget the held model escalation goes straight to diagnosis', `${bStep?.call} ${bStep?.fix?.kind} ${bStep?.fix?.escalate}`, 'requeue diagnosis undefined');
const bd = reviewFix({ key: 'T-1', ...ON, fix_tries: [spent[0], { ...spent[1], escalate: 'clean' }] }, { pr: 9, head: H2, verdict: p1, body: p1Body });
t('DS-1133 AC5 progress budget spent on a review: a diagnosis try, not the person', `${bd?.call} ${bd?.fix?.kind} ${String(bd?.fix?.stuck_why).includes('progress budget:')}`, 'requeue diagnosis true');
const six = [1, 2, 3, 4, 5, 6].map((n) => ({ try: n, head: String(n).repeat(40), kind: 'review', findings: item }));
const bRed = draftChecksFix({ key: 'T-1', ...ON, fix_tries: six }, { pr: 9, head: H2, failing: [{ name: 'tests', runId: 5 }] }, { repo: 'acme/widgets' });
t('DS-1133 AC5 progress budget spent on a red draft: a diagnosis try, kept in draft', `${bRed?.call} ${bRed?.fix?.kind} ${bRed?.fix?.ready}`, 'requeue diagnosis undefined');
const bAfter = reviewFix({ key: 'T-1', ...ON, fix_tries: [...spent, { try: 1, head: H2, kind: 'diagnosis' }] }, { pr: 9, head: 'd'.repeat(40), verdict: p1, body: p1Body });
t('DS-1133 AC5 under the budget too, once the diagnosis try ran the ticket goes to the person', `${bAfter?.call} ${String(bAfter?.why).includes('(after the diagnosis try at')}`, 'stuck true');
const bProgress = draftChecksFix({ key: 'T-1', ...ON, fix_tries: [{ try: 1, head: HEAD, kind: 'review', findings: item }, { try: 2, head: H1, kind: 'checks', checks: ['tests', 'lint'], failing: ['tests', 'lint'] }, { try: 1, head: H2, kind: 'diagnosis' }] }, { pr: 9, head: 'd'.repeat(40), failing: [{ name: 'tests', runId: 5 }] }, { repo: 'acme/widgets' });
t('DS-1133 AC5 progress the diagnosis try made opens no more budget tries', `${bProgress?.call} ${String(bProgress?.why).includes('the diagnosis try already ran')}`, 'stuck true');
t('DS-1133 AC5 the diagnosis try spends none of the progress budget', budgetTries([...spent, { try: 1, head: H2, kind: 'diagnosis' }]).length, 2);
const budgetGone = reviewFix({ key: 'T-1', levers: { set: ['progress-budget'] }, fix_tries: Array.from({ length: 6 }, (_, i) => ({ try: i + 1, head: String(i).repeat(40), kind: 'checks' })) }, { pr: 9, head: H2, verdict: p1, body: p1Body });
t('a progress budget spent with no review fix try made goes to the person to settle', [budgetGone.call, budgetGone.act, /its ceiling of 6 fix tries is reached/.test(budgetGone.why)].join(), 'stuck,settle,true');
t('DS-1133 a withdrawn try at the head still goes straight to the person', reviewFix({ key: 'T-1', fix_tries: [{ try: 1, head: H2, kind: 'review', withdrawn: true }] }, { pr: 9, head: H2, verdict: p1, body: p1Body }).call, 'stuck');

{
  const { asked, uncoded } = actCodes();
  t('every call above that puts a PR to the person carries an act code the unblock map knows', JSON.stringify([asked > 0, uncoded]), JSON.stringify([true, []]));
}

process.exit(fails ? 1 : 0);
