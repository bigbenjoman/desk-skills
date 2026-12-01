// suite: fix target (DS-1133: a review fix try freezes its findings with a check each, and later tries run them first)
// layer: L1
// The review's checks line (desk-review verdict.mjs), the fix try's saved checks (fix-tries.mjs
// reviewFix, fixTarget), the saved checks run before any model review (verifyTarget, --verify), the fix
// worker pushing with no review of its own so a red head fails first, and the diagnosis try before
// the person. No GitHub and no codex.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, VerdictError } from '../skills/desk-review/bin/verdict.mjs';
import { reviewChecks, withChecks, checkKind, reviewFix, reviewTry, fixTarget, verifyTarget, regressionsBrief, fixBrief, fixTask, triesMade, FIX_TRIES_MAX } from '../desk/bin/fix-tries.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import { undraftCall } from '../desk/bin/undraft.mjs';
import { scratch } from './scratch.mjs';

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
t('DS-1133 a text check outside the repo is refused', refused(results([f({ check: { file: '/etc/passwd', absent: 'x' } })])), 'finding F1: check.file is a repo-relative path on one line');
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
t('DS-1133 AC1 the try brief names each check', fixBrief({ key: 'T-1', fix: try1.fix }).includes('(saved check, a test: `node --test tests/a.test.mjs` passes once it is fixed)'), true);

// ---- AC2 and AC3: a later review runs the saved checks first, and the model reads the rest
const done1 = [{ try: 1, head: HEAD, kind: 'review', findings: try1.fix.findings }];
const target = fixTarget({ fix_tries: done1 });
t('DS-1133 the target holds every finding try 1 froze, from its head', `${target.from === HEAD} ${target.findings.length}`, 'true 3');
t('DS-1133 no review fix try quoting a finding, no target', fixTarget({ fix_tries: [{ try: 1, head: HEAD, kind: 'checks' }] }), null);
const tg = { from: HEAD, findings: [
  { sev: 'P1', text: 'src/a.ts:12 passes', check: { command: 'pass' } },
  { sev: 'P1', text: 'src/b.ts:4 fails', check: { test: 'fail' } },
  { sev: 'P0', text: 'src/c.ts:9 removed', check: { file: 'src/c.ts', absent: 'console.log(token)' } },
  { sev: 'P0', text: 'src/c.ts:20 still there', check: { file: 'src/c.ts', absent: 'leak()' } },
  { sev: 'P1', text: 'src/e.ts:2 the name reads wrong', semantic: true }] };
const ran = [];
const v = verifyTarget(tg, { cwd: '/w', run: (cmd) => { ran.push(cmd); return cmd === 'pass' ? 0 : 1; }, read: () => 'leak()\n' });
t('DS-1133 AC2 each test and command check runs', ran.join(), 'pass,fail');
t('DS-1133 AC2 a finding whose check passes is closed', v.closed.map((x) => x.text).join(' | '), 'src/a.ts:12 passes | src/c.ts:9 removed');
t('DS-1133 AC2 one whose check fails stays open, with no model', v.failing.map((x) => x.text).join(' | '), 'src/b.ts:4 fails | src/c.ts:20 still there');
t('DS-1133 AC3 the model is left only the semantic ones', v.semantic.map((x) => x.text).join(), 'src/e.ts:2 the name reads wrong');
const brief = regressionsBrief(v);
t('DS-1133 AC3 the model reads the range since try 1', brief.includes(`the range ${HEAD}..HEAD for regressions, and nothing before it`), true);
t('DS-1133 AC3 and only the semantic findings still open', brief.includes('- P1: src/e.ts:2 the name reads wrong') && !brief.includes('src/a.ts:12 passes'), true);
t('DS-1133 a text check on a file now gone passes when absent', verifyTarget({ findings: [{ sev: 'P1', text: 'x:1', check: { file: 'gone.ts', absent: 'y' } }] }, { run: () => 1, read: () => { throw new Error('ENOENT'); } }).closed.length, 1);
const rr = reviewTry({ key: 'T-1', fix_tries: done1 }, { pr: 9, head: H1, why: 'no verdict at its head' });
t('DS-1133 AC2 the review try of a later head carries the target', rr.fix.target?.from, HEAD);
const rb = fixBrief({ key: 'T-1', fix: rr.fix });
t('DS-1133 AC2 its brief runs the saved checks before any finder', rb.includes('fix-tries.mjs --verify desk-fix-target.json --regressions-only` before any finder or refuter is called'), true);
t('DS-1133 AC3 its brief reads the range since try 1', rb.includes(`\`${HEAD}..HEAD\``), true);
t('DS-1133 a review try with no target says nothing of checks', fixBrief({ key: 'T-1', fix: reviewTry({ key: 'T-1' }, { pr: 9, head: H1, why: 'w' }).fix }).includes('Saved checks'), false);

// The CLI, from a worktree root: its result on stdout, a check's own output on stderr.
const dir = scratch('fix-target-');
mkdirSync(join(dir, 'src'));
writeFileSync(join(dir, 'src', 'c.ts'), 'ok\n');
writeFileSync(join(dir, 'desk-fix-target.json'), JSON.stringify({ from: HEAD, findings: [
  { sev: 'P1', text: 'a:1', check: { command: 'echo noise; true' } }, { sev: 'P1', text: 'b:1', check: { command: 'false' } },
  { sev: 'P0', text: 'c:1', check: { file: 'src/c.ts', absent: 'leak' } }, { sev: 'P1', text: 'd:1', semantic: true }] }));
const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'fix-tries.mjs'), '--verify', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, DESK_HOME: join(dir, 'none') } });
const c1 = cli('desk-fix-target.json');
let parsed = null;
try { parsed = JSON.parse(c1.stdout); } catch { parsed = null; }
t('DS-1133 AC2 --verify prints the result as JSON on stdout', parsed ? [parsed.closed.length, parsed.failing.length, parsed.semantic.length].join() : `unreadable: ${c1.stdout} ${c1.stderr}`, '2,1,1');
t('DS-1133 --verify sends a check\'s output to stderr', c1.stderr.includes('noise'), true);
t('DS-1133 AC3 --regressions-only prints what the model reads', cli('desk-fix-target.json', '--regressions-only').stdout.startsWith('Saved checks: 2 closed (no model review), 1 still failing'), true);
t('DS-1133 --verify refuses a missing target', cli('nope.json').status, 2);

// ---- AC4: the fix worker pushes with no review of its own, so a red head fails before any model review
const task = fixTask({ key: 'T-1', fix: try1.fix });
t('DS-1133 AC4 a review fix try posts no review of its own', task.includes('Skip Stage 4b and post no review of the new head yourself'), true);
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
t('DS-1133 AC5 it carries what the person would be told', d.fix.stuck_why.startsWith('review not clean after 2 fix tries (2 review): 1 P1 — still open after 2 fix tries that quoted it: P1: src/a.ts:12'), true);
t('DS-1133 AC5 and the findings with their checks', JSON.stringify(d.fix.findings[0].check), JSON.stringify(TEST));
t('DS-1133 AC5 it is not one of the fix tries', triesMade([...spent, { try: 1, head: H2, kind: 'diagnosis' }]), FIX_TRIES_MAX);
t('DS-1133 AC5 the report names it', tryLabel(d.fix), 'diagnosis try');
t('DS-1133 AC5 its brief quotes the stuck reason', fixBrief({ key: 'T-1', fix: d.fix }).includes('## Diagnosis try: PR #9'), true);
t('DS-1133 AC5 its task pushes for CI first and asks its diagnosis', /Skip Stage 4b[\s\S]*said=<one line: the cause you found/.test(fixTask({ key: 'T-1', fix: d.fix })), true);
const after = reviewFix({ key: 'T-1', fix_tries: [...spent, { try: 1, head: H2, kind: 'diagnosis' }] }, { pr: 9, head: 'd'.repeat(40), verdict: p1, body: p1Body });
t('DS-1133 AC5 once it ran, the ticket goes to the person', after.call, 'stuck');
t('DS-1133 AC5 naming the diagnosis try', after.why.includes(`(after the diagnosis try at ${H2.slice(0, 12)})`), true);
const ceiling = [1, 2, 3, 4].map((n) => ({ try: n, head: String(n).repeat(40), kind: 'review', findings: [{ sev: 'P1', text: `src/x.ts:${n} x` }] }));
t('DS-1133 AC5 the ceiling reached: a diagnosis try too', reviewFix({ key: 'T-1', fix_tries: ceiling }, { pr: 9, head: H2, verdict: p1, body: p1Body }).fix?.kind, 'diagnosis');
t('DS-1133 a withdrawn try at the head still goes straight to the person', reviewFix({ key: 'T-1', fix_tries: [{ try: 1, head: H2, kind: 'review', withdrawn: true }] }, { pr: 9, head: H2, verdict: p1, body: p1Body }).call, 'stuck');

process.exit(fails ? 1 : 0);
