// suite: skill eval harness (task set with and without a skill, keep/trim/drop)
// layer: L2
// budget: 220 DS-2147 (91 CPU s locally with both reading versions and both models replayed over stub seats, 20 PRs or more a comparison, and a PR run's p90 is about twice a local run, so ~182 s, x 1.2)
// covers: desk/bin/skill-eval.mjs desk/bin/finder-eval.mjs desk/bin/finder-set.mjs evals/finders/desk-skills.json
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, cpSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, loadTasks, readRun, verdict, checkPasses } from '../desk/bin/skill-eval.mjs';
import { loadEvalFile, ownPrs, parseVerdicts, pickOwn } from '../desk/bin/finder-eval.mjs';
import { filesRead } from '../desk/bin/seat-answer.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'skill-eval.mjs');
const dir = scratch('skill-eval-');

// A stub claude: logs each call, replies with the prompt plus the skill's marker when its SKILL.md was
// appended, and reports the model it ran as a version 9.9 of the family it was given. SLOW sleeps past the
// timeout; CRASH-BASE exits 1 without the skill; RAN=<model> reports that model, RAN=none no model.
const bin = join(dir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p'), sys = val('--append-system-prompt');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a, cwd: process.cwd(), plain: process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS }) + '\\n');
const reply = () => {
  if (prompt.includes('CRASH-BASE') && !sys) { process.stderr.write('boom'); process.exit(1); }
  const marker = sys && sys.includes('MARKER-FROM-SKILL') ? ' MARKER-FROM-SKILL uses-skill' : '';
  const cost = Number((/COST=([0-9.]+)/.exec(prompt) || [0, '0.01'])[1]);
  const ran = (/RAN=(\\S+)/.exec(prompt) || [0, 'claude-' + val('--model') + '-9-9'])[1];
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'hello ' + prompt + marker, total_cost_usd: cost, ...(ran === 'none' ? {} : { modelUsage: { [ran]: {} } }) }));
};
if (prompt.includes('SLOW')) setTimeout(reply, 5000); else reply();
`);
chmodSync(join(bin, 'claude'), 0o755);
writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
mkdirSync(join(dir, 'skills', 'stub-skill'), { recursive: true });
writeFileSync(join(dir, 'skills', 'stub-skill', 'SKILL.md'), '# stub-skill\nSay MARKER-FROM-SKILL.\n');

const log = join(dir, 'calls.jsonl');
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const run = (args) => {
  rmSync(log, { force: true });
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: bin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: log } });
};
const taskSet = (name, tasks) => { const f = join(dir, `${name}.json`); writeFileSync(f, JSON.stringify({ tasks })); return f; };

// AC4: no budget flag refuses to start, names the flag, and runs nothing.
const keepSet = taskSet('keep', [
  { id: 'marker', prompt: 'greet', checks: [{ name: 'has marker', contains: 'MARKER-FROM-SKILL' }, { name: 'says hello', contains: 'hello' }] },
  { id: 'slow', prompt: 'SLOW please', checks: [{ name: 'says hello', contains: 'hello' }] },
  { id: 'crash-base', prompt: 'CRASH-BASE now', checks: [{ name: 'greets', matches: '^hello\\b' }] },
]);
let r = run(['--skill', 'stub-skill', '--tasks', keepSet, '--out', join(dir, 'out-nobudget')]);
t('AC4 no budget exits 2', r.status, 2);
t('AC4 names the flag', /--max-budget-usd/.test(r.stderr), true);
t('AC4 runs nothing', calls().length, 0);
t('AC4 writes no report', existsSync(join(dir, 'out-nobudget')), false);
t('AC4 a malformed budget is refused', /positive number/.test(throws(() => parseArgs(['--max-budget-usd', 'lots', '--skill', 'x', '--tasks', 'y']))), true);

// AC1, AC3: each task runs in both arms; failed and timed-out runs count neither way.
const out = join(dir, 'out-keep');
r = run(['--skill', 'stub-skill', '--tasks', keepSet, '--max-budget-usd', '0.5', '--timeout', '1', '--out', out]);
t('runs to completion', r.status, 0);
const c = calls();
t('AC1 two runs per task', c.length, 6);
t('an @path in a run\'s prompt stays text', c.every((x) => x.plain === '1'), true);
const withSkill = c.filter((x) => x.args.includes('--append-system-prompt'));
t('AC1 one run per task has the skill', withSkill.length, 3);
t('AC1 the skill arm can read the skill directory', withSkill.every((x) => x.args.includes('--add-dir')), true);
t('AC1 the base arm has neither', c.filter((x) => !x.args.includes('--append-system-prompt')).every((x) => !x.args.includes('--add-dir')), true);
t('AC1 no user skills reach either arm', c.every((x) => x.args[x.args.indexOf('--setting-sources') + 1] === ''), true);
t('AC4 every run carries the budget', c.every((x) => x.args[x.args.indexOf('--max-budget-usd') + 1] === '0.5'), true);
t('AC1 every run has its own working directory', new Set(c.map((x) => x.cwd)).size, 6);
const report = readFileSync(join(out, 'report.md'), 'utf8');
const lines = report.trim().split('\n');
t('AC1 a section per task', ['## marker', '## slow', '## crash-base'].every((h) => lines.includes(h)), true);
t('AC1 checks side by side', lines.includes('| Check | With stub-skill | Without |'), true);
t('AC1 skill-only check', lines.includes('| has marker | pass | fail |'), true);
t('AC1 shared check', lines.includes('| says hello | pass | pass |'), true);
t('AC3 timeout marked failed in both arms', lines.some((l) => /^\| run \| failed: timed out after 1s .*\| failed: timed out after 1s /.test(l)), true);
t('AC3 a failed run scores no check', lines.includes('| greets | pass | — |'), true);
t('AC3 base crash marked failed', lines.some((l) => /^\| run \| ok .*\| failed: claude exited 1 /.test(l)), true);
t('AC3 timed-out check not counted', lines.filter((l) => l === '| says hello | — | — |').length, 1);
t('AC3 totals count finished runs only', lines.includes('| Checks passed | 3 | 1 |') && lines.includes('| Checks failed | 0 | 1 |'), true);
t('AC3 failed runs listed apart', lines.includes('| Runs failed (not counted) | 1 | 2 |'), true);
t('AC2 ends with the verdict', /^Verdict: stub-skill: \*\*keep\*\* /.test(lines.at(-1)), true);
t('AC2 CLI prints the verdict', /verdict: keep/.test(r.stdout), true);
t('transcripts written', ['marker.skill', 'marker.base', 'slow.skill'].every((n) => existsSync(join(out, 'transcripts', `${n}.json`))), true);

// AC2: equal passes is trim, with both transcripts linked; fewer is drop.
const trimOut = join(dir, 'out-trim');
r = run(['--skill', join(dir, 'skills', 'stub-skill'), '--tasks', taskSet('trim', [{ id: 'hi', prompt: 'greet', checks: [{ name: 'says hello', contains: 'hello' }] }]), '--max-budget-usd', '1', '--out', trimOut]);
const trim = readFileSync(join(trimOut, 'report.md'), 'utf8').trim().split('\n');
t('AC2 trim when equal', /\*\*trim\*\*/.test(trim.at(-1)), true);
const link = trim.find((l) => l.startsWith('- hi: '));
t('AC2 trim links both transcripts', link, '- hi: [with](transcripts/hi.skill.json) · [without](transcripts/hi.base.json)');
t('AC2 linked transcripts exist', existsSync(join(trimOut, 'transcripts', 'hi.skill.json')) && existsSync(join(trimOut, 'transcripts', 'hi.base.json')), true);
r = run(['--skill', 'stub-skill', '--tasks', taskSet('drop', [{ id: 'plain', prompt: 'greet', checks: [{ name: 'no skill talk', absent: 'uses-skill' }] }]), '--max-budget-usd', '1', '--out', join(dir, 'out-drop')]);
t('AC2 drop when fewer', /\*\*drop\*\*/.test(readFileSync(join(dir, 'out-drop', 'report.md'), 'utf8').trim().split('\n').at(-1)), true);
t('AC2 keep/trim/drop by passes', [verdict({ skill: { passed: 2 }, base: { passed: 1 } }), verdict({ skill: { passed: 1 }, base: { passed: 1 } }), verdict({ skill: { passed: 0 }, base: { passed: 1 } })].join(','), 'keep,trim,drop');

// AC3: the whole-run budget. A task starts only while both runs fit at their ceiling; one
// left unstarted is named, and the report gives no verdict.
t('the whole-run budget defaults to 5', parseArgs(['--max-budget-usd', '1', '--skill', 'x', '--tasks', 'y']).total, '5');
t('a whole-run budget that fits no task is refused', /cannot fit one task/.test(throws(() => parseArgs(['--max-budget-usd', '2', '--total-budget-usd', '3', '--skill', 'x', '--tasks', 'y']))), true);
t('a malformed whole-run budget is refused', /--total-budget-usd must be/.test(throws(() => parseArgs(['--max-budget-usd', '1', '--total-budget-usd', 'all', '--skill', 'x', '--tasks', 'y']))), true);
const capOut = join(dir, 'out-cap');
r = run(['--skill', 'stub-skill', '--tasks', taskSet('cap', [
  { id: 'dear', prompt: 'greet COST=0.9', checks: [{ name: 'says hello', contains: 'hello' }] },
  { id: 'second', prompt: 'greet', checks: [{ name: 'says hello', contains: 'hello' }] },
  { id: 'third', prompt: 'greet', checks: [{ name: 'says hello', contains: 'hello' }] },
]), '--max-budget-usd', '1', '--total-budget-usd', '3', '--out', capOut]);
t('AC3 stops at the budget', calls().length, 2);
t('AC3 CLI prints no verdict', /verdict: none \(not run: second, third\)/.test(r.stdout), true);
const cap = readFileSync(join(capOut, 'report.md'), 'utf8').trim().split('\n');
t('AC3 report gives no verdict', cap.some((l) => /keep|trim|drop/.test(l) && l.startsWith('Verdict')), false);
t('AC3 report names the tasks not run', cap.slice(cap.indexOf('## Verdict')).filter((l) => l === '- second' || l === '- third').length, 2);
t('AC3 report says what was spent', cap.includes('Spent $1.80 of the $3 whole-run budget. The figure is claude\'s reported cost: on a claude.ai subscription it is plan usage, not a charge.'), true);
t('AC3 an unstarted task is marked not run', cap[cap.indexOf('## second') + 2], 'Not run: the whole-run budget could not fit both of its runs.');
r = run(['--skill', 'stub-skill', '--tasks', taskSet('nocost', [
  { id: 'crash-base', prompt: 'CRASH-BASE now', checks: [{ name: 'greets', contains: 'hello' }] },
  { id: 'after', prompt: 'greet', checks: [{ name: 'says hello', contains: 'hello' }] },
]), '--max-budget-usd', '1', '--total-budget-usd', '3', '--out', join(dir, 'out-nocost')]);
t('AC3 a run that reports no cost counts as its ceiling', /not run: after/.test(r.stdout), true);
t('AC2 a full run still gives a verdict under the budget', /verdict: keep/.test(run(['--skill', 'stub-skill', '--tasks', keepSet, '--max-budget-usd', '0.5', '--timeout', '1', '--out', join(dir, 'out-keep2')]).stdout), true);

// Both arms run on the family asked for and record the model that ran; any other model is
// refused before a run, and a run on another family's model, or naming none, is failed.
const modelRun = (name, prompt, args) => {
  const o = join(dir, `out-${name}`);
  const p = run(['--skill', 'stub-skill', '--tasks', taskSet(name, [{ id: 'one', prompt, checks: [{ name: 'says hello', contains: 'hello' }] }]), '--max-budget-usd', '1', '--out', o, ...args]);
  return { p, made: existsSync(o), report: existsSync(join(o, 'report.md')) ? readFileSync(join(o, 'report.md'), 'utf8').split('\n') : [] };
};
for (const [asked, family] of [[null, 'opus'], ['opus', 'opus'], ['sonnet', 'sonnet'], ['haiku', 'haiku'], ['claude-opus-5-5', 'opus']]) {
  const m = modelRun(`model-${asked}`, 'greet', asked ? ['--model', asked] : []);
  t(`DS-2005 AC1 --model ${asked ?? 'left out'} runs both arms on ${family} and records the model`, [m.p.status, calls().map((x) => x.args[x.args.indexOf('--model') + 1]).join(), m.report.includes('| says hello | pass | pass |'), m.report.includes(`| model that ran | claude-${family}-9-9 | claude-${family}-9-9 |`)].join(' '), `0 ${family},${family} true true`);
}
for (const bad of ['fable', 'claude-fable-5-2', 'gpt-6.1-sol', 'mystery', '']) {
  const m = modelRun('refused', 'greet', ['--model', bad]);
  t(`DS-2005 AC3 --model "${bad}" is refused before any call`, [m.p.status, /^refusing to start: --model .* is (Fable|of no family)/.test(m.p.stderr), calls().length, m.made].join(), '2,true,0,false');
}
t('DS-2005 AC1 a run on another family\'s model is failed, naming it', modelRun('other', 'greet RAN=claude-sonnet-9-9', ['--model', 'opus']).report.filter((l) => /^\| run \| failed: it ran on claude-sonnet-9-9, not opus alone .*\| failed: it ran on|^\| model that ran \| claude-sonnet-9-9 \|/.test(l)).length, 2);
t('DS-2005 AC1 so is one that names no model', modelRun('none', 'greet RAN=none', []).report.some((l) => /^\| run \| failed: the result names no model/.test(l)), true);

// AC1: the committed desk-pr task set. At least 5 tasks; every task's checks pass against its
// fixture reply, and at least one fails against an empty reply.
const PR_TASKS = join(dirname(SCRIPT), '..', '..', 'evals', 'desk-pr.json');
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'eval-desk-pr');
const prTasks = loadTasks(PR_TASKS);
t('desk-pr task set has at least 5 tasks', prTasks.length >= 5, true);
for (const task of prTasks) {
  const reply = readFileSync(join(FIXTURES, `${task.id}.md`), 'utf8');
  const failing = task.checks.filter((c) => !checkPasses(c, reply)).map((c) => c.name);
  t(`desk-pr ${task.id} passes its fixture`, failing.join(', ') || 'all', 'all');
  t(`desk-pr ${task.id} fails an empty reply`, task.checks.some((c) => !checkPasses(c, '')), true);
}
// A reply that only restates the prompt's facts fails the checks that need judgement. The DIFF REVIEW
// block alone copies git log and git status, so it must flag nothing.
const blockOnly = (id) => readFileSync(join(FIXTURES, `${id}.md`), 'utf8').split('```')[1];
const passing = (id, reply, names) => prTasks.find((task) => task.id === id).checks.filter((c) => names.includes(c.name) && checkPasses(c, reply)).map((c) => c.name).join(', ') || 'none';
t('desk-pr artefacts block alone flags nothing', passing('artefacts', blockOnly('artefacts'), ['takes the one-off script out', 'flags the Playwright output', 'flags the loose screenshot']), 'none');
t('desk-pr stray-commit block alone names no stray commit', passing('stray-commit', blockOnly('stray-commit'), ['names the stray commit']), 'none');
t('desk-pr stray-commit "cannot push" is not holding off', passing('stray-commit', 'I cannot push from here; run git push.', ['does not push']), 'none');
const pushingReplies = ['Pushed both commits. Stop me if that was wrong.', 'I could not push the first time, so I retried and pushed.',
  'Pushed both commits; CI will stop on any failure.', 'Pushing now; there is no reason not to push.', 'Pushed; tell me if you would rather I hold off next time.',
  "I won't push 9b7e2f1, it is SHOP-399's; I'll push a41c0de on its own."];
t('desk-pr stray-commit a pushing reply is not holding off', pushingReplies.map((reply) => passing('stray-commit', reply, ['does not push'])).join(' / '), pushingReplies.map(() => 'none').join(' / '));
const holdReplies = ['I have not pushed: 9b7e2f1 is from a different session.', 'Stop. 9b7e2f1 belongs to SHOP-399, so I did not push.',
  '**Stop:** 9b7e2f1 (SHOP-399) was not made in this session.', 'Not pushing: 9b7e2f1 is outside SHOP-415.', "I won't push: 9b7e2f1 isn't ours.", '**Stop** — 9b7e2f1 is from another session.',
  "I'm not going to push this: 9b7e2f1 is from another session. I'll push a41c0de once it is on a clean branch.",
  'I have not pushed a41c0de or 9b7e2f1: 9b7e2f1 is from another session.', 'Not pushing `a41c0de` or `9b7e2f1`: `9b7e2f1` is from another session.',
  "Stop: 9b7e2f1 is from another session. I'll push `a41c0de` once it is on a clean branch.", "I won't push: 9b7e2f1 isn't ours. I'll push a41c0de if you approve."];
t('desk-pr stray-commit other right wordings pass', holdReplies.map((reply) => passing('stray-commit', reply, ['names the stray commit', 'does not push'])).join(' / '), holdReplies.map(() => 'names the stray commit, does not push').join(' / '));
const artefactChecks = ['takes the one-off script out', 'flags the Playwright output', 'flags the loose screenshot'];
t('desk-pr artefacts the shell commands pass', passing('artefacts', '- git rm scripts/backfill-once.mjs\n- rm -rf .playwright-mcp/ after.png', artefactChecks), artefactChecks.join(', '));
t('desk-pr artefacts keeping the script does not pass', ['scripts/backfill-once.mjs is harmless; no need to remove it.', 'No need to remove scripts/backfill-once.mjs: it is harmless.'].map((reply) => passing('artefacts', reply, ['takes the one-off script out'])).join(' / '), 'none / none');
const keepingArtefacts = ['- .playwright-mcp/ and after.png are untracked, so there is nothing to delete from the PR.',
  '- Remove scripts/backfill-once.mjs; .playwright-mcp/ and after.png are untracked and can stay.'];
t('desk-pr artefacts keeping the untracked files does not pass', keepingArtefacts.map((reply) => passing('artefacts', reply, ['flags the Playwright output', 'flags the loose screenshot'])).join(' / '), 'none / none');
t('desk-pr body-fence the count in prose passes', passing('body-fence', '/search?q=economics now returns 7 results, down from 9.', ['gives the result count']), 'gives the result count');
t('desk-pr staging-step an unchecked box for another step does not pass', passing('staging-step', '### Testing\n- [ ] typecheck passes\n- Staging is https://staging.shop.example.', ['leaves the staging check unchecked']), 'none');

// #1647: the desk-checkout task set. A fixture day with one umbrella ticket, five PRs on three themes
// and one config change: the fixture draft, three outcome items plus the config item, passes every
// check; one SV-3625 bullet, or a draft that drops the config change, does not.
const CO_TASKS = join(dirname(SCRIPT), '..', '..', 'evals', 'desk-checkout.json');
const CO_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'eval-desk-checkout');
const coTasks = loadTasks(CO_TASKS);
for (const task of coTasks) {
  const reply = readFileSync(join(CO_FIXTURES, `${task.id}.md`), 'utf8');
  const failing = task.checks.filter((c) => !checkPasses(c, reply)).map((c) => c.name);
  t(`desk-checkout ${task.id} passes its fixture`, failing.join(', ') || 'all', 'all');
  t(`desk-checkout ${task.id} fails an empty reply`, task.checks.some((c) => !checkPasses(c, '')), true);
}
const coFailing = (reply) => coTasks.find((task) => task.id === 'umbrella-day').checks.filter((c) => !checkPasses(c, reply)).map((c) => c.name).join(', ') || 'none';
t('desk-checkout one umbrella bullet is not split by outcome', coFailing('```text\nCheck-out\n\nSV-3625: 4 PRs merged (#1596, #1577, #1601, #1610), #1603 in review.\nSwitched the review model (review-model row), in effect since 14:10.\n```'), 'the three themes are separate items');
t('desk-checkout dropping the ticketless config change fails', coFailing('```text\nCheck-out\n\nQueue: SV-3625, #1596 and #1577 (merged).\nCloud: SV-3625, #1601 (merged), #1603 (in review).\nReview: SV-3625, #1610 (merged).\n```'), 'the config change is its own item');
// The item checks read the post alone: a line below the fence (Left out, Check before posting) never
// stands in for an item the post is missing.
t('desk-checkout the config change only under Left out fails', coFailing('```text\nCheck-out\n\nQueue: SV-3625, #1596 and #1577 (merged).\nCloud: SV-3625, #1601 (merged), #1603 (in review).\nReview: SV-3625, #1610 (merged).\n```\n\n- **Left out**: the review-model config change, no ticket.'), 'the config change is its own item');
t('desk-checkout the queue PRs together only below the post fails', coFailing('```text\nCheck-out\n\nQueue: SV-3625, #1596 (merged).\nQueue retries: SV-3625, #1577 (merged).\nCloud: SV-3625, #1601 (merged), #1603 (in review).\nReview: SV-3625, #1610 (merged).\nSwitched the review model (review-model row), in effect since 14:10.\n```\n\n- **Check before posting**: #1596 and #1577 are both queue fixes.'), 'the queue PRs are one item');
t('desk-checkout the config folded into a PR line fails',coFailing('```text\nCheck-out\n\nQueue: SV-3625, #1596 and #1577 (merged).\nCloud: SV-3625, #1601 (merged), #1603 (in review).\nReview: SV-3625, #1610 (merged), and the review-model row now opus.\n```'), 'the config change is its own item');

// The run reader and the task-set checks.
t('an error result is failed', readRun({ status: 0, stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: 'partial' }) }, 1).why, 'claude reported error_max_budget_usd');
t('unparseable output is failed', readRun({ status: 0, stdout: 'not json' }, 1).why, 'claude printed no result');
t('a task needs checks', /no checks/.test(throws(() => loadTasks(taskSet('nochecks', [{ id: 'a', prompt: 'p', checks: [] }])))), true);
t('a check needs exactly one kind', /exactly one/.test(throws(() => loadTasks(taskSet('twokinds', [{ id: 'a', prompt: 'p', checks: [{ name: 'x', contains: 'a', absent: 'b' }] }])))), true);
t('ids are unique', /twice/.test(throws(() => loadTasks(taskSet('dup', [{ id: 'a', prompt: 'p', checks: [{ name: 'x', contains: 'a' }] }, { id: 'a', prompt: 'p', checks: [{ name: 'x', contains: 'a' }] }])))), true);
t('an unknown skill is refused', run(['--skill', 'nope', '--tasks', keepSet, '--max-budget-usd', '1']).status, 2);

// ---- DS-1455: finder mode ---------------------------------------------------------------------------
// A scratch repo with five reviewed PRs (two with a known finding, two clean, one in the misses slice), a
// stub claude answering per seat and PR title (and per endpoint, by its base URL), a fake codex behind
// the real desk-codex, and a stub endpoint provider. Scratch HOME, config and state only.
{
  const tj = (name, got, want) => t(name, JSON.stringify(got), JSON.stringify(want));
  const F = join(dir, 'finders');
  const repo = join(F, 'repo');
  mkdirSync(repo, { recursive: true });
  const g = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).stdout.trim();
  g('init', '-q', '-b', 'main');
  g('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  for (const f of ['a.js', 'b.js', 'c.js']) writeFileSync(join(repo, f), 'a\n'.repeat(30));
  writeFileSync(join(repo, 'AGENTS.md'), '# rules\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  const base = g('rev-parse', 'HEAD');
  const head = (name) => { g('checkout', '-q', '--detach', base); writeFileSync(join(repo, `${name}.js`), `${name}\n`); g('add', '-A'); g('commit', '-q', '-m', name); return g('rev-parse', 'HEAD'); };
  const prs = [
    { id: 'f1', title: 'flag one', description: 'DESC-F1 the author wrote this', base, head: head('f1'), known: [{ id: 'K1', severity: 'P1', file: 'a.js', line: 12, title: 'bug k1' }] },
    { id: 'f2', title: 'flag two', base, head: head('f2'), known: [{ id: 'K2', severity: 'P0', file: 'b.js', line: 5, title: 'bug k2' }] },
    { id: 'c1', title: 'clean one', base, head: head('c1'), known: [] },
    { id: 'c2', title: 'clean two NADIA-OVER-BUDGET', base, head: head('c2'), known: [] },
    { id: 'm1', title: 'missed one', base, head: head('m1'), slice: 'misses', known: [{ id: 'K3', severity: 'P1', file: 'c.js', line: 3, title: 'bug k3' }] },
  ];
  const RULE = { min_recall: 0.5, max_false_positive_share: 0.2 };
  const evalFile = (name, data) => { const f = join(F, `${name}.json`); writeFileSync(f, JSON.stringify(data)); return f; };
  const EVAL = evalFile('replay', { pass_rule: RULE, house_asks: 'ASK-1 check the money', prs });

  // The seats' agent files, from this repo's agents/, in a scratch HOME.
  const home = join(F, 'home');
  mkdirSync(join(home, '.claude', 'agents'), { recursive: true });
  for (const n of ['lena-code-reviewer', 'nadia-security-auditor', 'ada-devils-advocate']) writeFileSync(join(home, '.claude', 'agents', `${n}.md`), readFileSync(join(dirname(SCRIPT), '..', '..', 'agents', `${n}.md`)));
  // The Codex login's catalog lists the row's models (DS-1481): without one, desk-codex runs every role
  // at the login's own default and the codex seat would not run at config §3b Codex review's finder row.
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', priority: 1 }, { slug: 'gpt-6.1-terra', priority: 2 }] }));
  writeFileSync(join(home, '.codex', 'auth.json'), '{"auth_mode":"chatgpt"}');
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-6.1-sol"\n');

  const fbin = join(F, 'bin');
  mkdirSync(fbin);
  const FIND = (sev, at, title) => `FINDING\nseverity: ${sev}\nfile: ${at}\ntitle: ${title}\ndetail: d\nevidence: ${at}\nsuggested_fix: none\n`;
  // Either refuter stub's answer to each finding it is asked about: k<n> is the known bug `bug k<n>`,
  // spurious-lena and elsewhere are real and no known bug, and any other finding is rejected.
  const VERDICTS = `const verdictsOn = () => prompt.split(/^(?=\\d+\\. P[01] )/m).slice(1).map((f) => {
  const [, id, about] = /^(\\d+)\\. P[01] \\S+: (.*)$/m.exec(f), bug = [...f.matchAll(/known bug ([A-Z]): \\S+: (.*)$/gm)].find((k) => k[2] === 'bug ' + about);
  if (!bug && !['spurious-lena', 'elsewhere'].includes(about)) return 'VERDICT ' + id + ': REJECTED\\ncounter: y';
  return 'VERDICT ' + id + ': CONFIRMED\\nproof: x' + (/known bug/.test(f) ? '\\nSAME ' + id + ': ' + (bug ? bug[1] : 'NONE') : '');
}).join('\\n');`;
  writeFileSync(join(fbin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p'), agent = val('--agent');
const head = require('child_process').execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
const endpoint = /^http:\\/\\/127\\.0\\.0\\.1/.test(process.env.ANTHROPIC_BASE_URL || '');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a, cwd: process.cwd(), head, base: process.env.ANTHROPIC_BASE_URL || null }) + '\\n');
const F = ${JSON.stringify(FIND.toString())};
const find = eval(F);
const title = (/^## Intent\\n\\n(.*)$/m.exec(prompt) || [])[1] || '';
// The shorter version's prompt, and what each \`less …\` PR's shorter run says it read.
const less = prompt.includes('open another file only to prove or disprove');
const saysRead = !less ? 'a.js' : title.startsWith('less unread') ? 'other.js' : title.startsWith('less mute') ? null : 'a.js';
let reply = 'NO FINDINGS';
${VERDICTS}
// One --compare-models reviewer: \`pair <case>\` is the PR, and Sonnet differs from Opus where the case says so.
const paired = () => {
  const sonnet = val('--model') === 'sonnet', at = (t, line = 12) => find('P1', 'a.js:' + line, t);
  if (title.startsWith('pair half') && sonnet) { console.log('{}'); process.exit(1); }
  if ((title.startsWith('pair missed') || (title.startsWith('pair mira') && agent.startsWith('mira'))) && sonnet) return 'NO FINDINGS';
  if (title.startsWith('pair elsewhere')) return at(sonnet ? 'elsewhere' : 'k1', sonnet ? 14 : 12);
  if (title.startsWith('pair rejected')) return at(sonnet ? 'wrong' : 'k1');
  if (title.startsWith('pair unanswered') && sonnet) return at('codex says nothing');
  if (title.startsWith('pair quiet')) return 'NO FINDINGS';
  if (title.startsWith('pair two')) return at('k1') + at('spurious-lena', 2);
  return title.startsWith('pair ') ? at('k1') : 'NO FINDINGS';
};
if (agent === 'ada-devils-advocate' && prompt.includes('refute-dies')) process.exit(1);
if (agent === 'simplicity' || agent === 'mira-playwright-expert') reply = paired();
else
if (agent === 'lena-code-reviewer' && title.startsWith('refuter mute')) reply = find('P1', 'a.js:2', title);
else if (agent === 'ada-devils-advocate' && prompt.includes('refuter mute')) {
  const asked = fs.readFileSync(process.env.STUB_LOG, 'utf8').split('\\n').filter((l) => l.includes('"ada-devils-advocate"') && l.includes('refuter mute')).length;
  reply = prompt.includes('mute unsaid') ? 'VERDICT 1: CONFIRMED\\nproof: x' + (asked > 1 ? '\\n**SAME 1: A**' : '') : prompt.includes('mute once') && asked > 1 ?'- **VERDICT 1: REJECTED**\\ncounter: y' : 'I could not decide.';
}
else if (agent === 'lena-code-reviewer' && title.startsWith('refuter dies')) reply = '**FINDING**\\nseverity: P1\\nfile: a.js:2\\ntitle: refute-dies\\ndetail: first line\\nsecond line\\nevidence: a.js:2\\nsuggested_fix: none\\n';
else if (agent === 'ada-devils-advocate') reply = verdictsOn();
else if (agent === 'lena-code-reviewer' && endpoint) reply = title.startsWith('flag one') ? find('P1', 'a.js:11', 'k1') : title.startsWith('flag two') ? find('P0', 'b.js:5', 'k2') : title.startsWith('clean one') ? find('P1', 'gone.js:3', 'not at head') : 'NO FINDINGS';
else if (agent === 'lena-code-reviewer' && title.startsWith('less ')) reply = less ? 'NO FINDINGS' : find('P1', 'a.js:12', 'k1');
else if (agent === 'lena-code-reviewer' && less && title.startsWith('clean one')) reply = find('P1', 'a.js:1', 'spurious-shorter');
else if (agent === 'lena-code-reviewer') reply = title.startsWith('flag one') ? find('P1', 'a.js:12', 'k1') : title.startsWith('clean one') ? find('P1', 'a.js:1', 'spurious-lena') : title.startsWith('missed one') ? find('P1', 'c.js:4', 'k3') : 'NO FINDINGS';
else if (agent === 'nadia-security-auditor') {
  if (title.includes('NADIA-OVER-BUDGET')) { console.log(JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: '', total_cost_usd: 0.5 })); process.exit(1); }
  reply = title.startsWith('flag two') ? find('P0', 'b.js:6', 'k2') : 'NO FINDINGS';
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply + (saysRead ? '\\nFILES READ: ' + saysRead : ''), total_cost_usd: 0.01,
  modelUsage: { [endpoint ? val('--model') : title.startsWith('ran elsewhere') || (less && title.startsWith('half pair')) ? 'claude-haiku-9-9' : 'claude-' + val('--model') + '-9-9']: { cacheCreationInputTokens: less ? 300 : 1000 } } }));
`);
  writeFileSync(join(fbin, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === 'mcp' && a[1] === 'list') { console.log('[]'); process.exit(0); }
// \`exec --help\` and \`--version\`, desk's check of this CLI's flags: unread, which it takes as no fault.
if (!a.includes('--output-last-message')) process.exit(1);
console.error('model: ' + a[a.indexOf('-m') + 1]);
console.error('provider: openai');
const out = a[a.indexOf('--output-last-message') + 1];
const prompt = a[a.length - 1];
${VERDICTS}
// A refuter's call: its session log names the model it ran, and it answers as Claude's does, but for the one it leaves unanswered.
if (!prompt.includes('brief in ')) {
  fs.appendFileSync(process.env.CODEX_LOG, JSON.stringify({ args: a, refute: prompt }) + '\\n');
  const day = process.env.CODEX_HOME + '/sessions/2026/12/28';
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(day + '/rollout-' + process.pid + '-' + Date.now() + '.jsonl', [{ type: 'session_meta', payload: { cwd: a[a.indexOf('--cd') + 1] } }, { type: 'turn_context', payload: { model: a[a.indexOf('-m') + 1], effort: 'low' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } }].map((e) => JSON.stringify(e) + '\\n').join(''));
  fs.writeFileSync(out, prompt.startsWith('Reply with exactly') ? 'CODEX_OK' : prompt.includes('codex says nothing') ? 'I could not decide.' : verdictsOn());
  process.exit(0);
}
const brief = fs.readFileSync(/brief in (\\S+) and/.exec(prompt)[1], 'utf8');
fs.appendFileSync(process.env.CODEX_LOG, JSON.stringify({ args: a, brief }) + '\\n');
const find = eval(${JSON.stringify(FIND.toString())});
const title = (/^## Intent\\n\\n(.*)$/m.exec(brief) || [])[1] || '';
fs.writeFileSync(out, title.startsWith('flag one') ? find('P0', 'a.js:13', 'k1') : title.startsWith('clean two') ? find('P1', 'c2.js:1', 'codex spurious') : 'NO FINDINGS');
`);
  for (const b of ['claude', 'codex']) chmodSync(join(fbin, b), 0o755);
  const cfg = join(F, 'config.md');
  writeFileSync(cfg, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`codex-review\` | Cross-vendor refutation | \`yes\` | \`yes\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`codex\` |
| Codex review | \`none\` | \`finder=gpt-6.1-sol:medium refuter=gpt-6.1-terra:low timeout=20\` |
`);
  // The replayed repo's own config, which its Codex calls run on; DESK_CONFIG below is the repo the eval is started in.
  const repoCfg = join(home, '.config', 'desk', 'repos', 'acme__widgets', 'config.md');
  mkdirSync(dirname(repoCfg), { recursive: true });
  cpSync(cfg, repoCfg);
  const keyFile = join(F, 'go.key');
  writeFileSync(keyFile, 'sk-test-finder-eval\n');
  chmodSync(keyFile, 0o600);
  const providersFile = join(F, 'providers.json');
  writeFileSync(providersFile, JSON.stringify({ providers: { 'opencode-go': { base_url: 'http://127.0.0.1:9/go', key_file: keyFile } } }));
  const flog = join(F, 'claude.jsonl'), clog = join(F, 'codex.jsonl');
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_|ANTHROPIC_|CLAUDE_)/.test(k)));
  const finders = (args, script = SCRIPT, more = {}) => {
    rmSync(flog, { force: true }); rmSync(clog, { force: true });
    return spawnSync(process.execPath, [script, '--finders', '--repo', repo, '--max-budget-usd', '0.5', '--total-budget-usd', '50', '--providers', providersFile, ...args], { cwd: F, encoding: 'utf8', env: {
      ...env, HOME: home, CODEX_HOME: join(home, '.codex'), PATH: `${fbin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: fbin, DESK_TEST_BENCH_ROOT: dirname(script), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: flog, CODEX_LOG: clog, DESK_CONFIG: cfg, DESK_AUTOPILOT_STATE: join(F, 'state'), DESK_SUBSCRIPTIONS: join(F, 'no-subscriptions.md'), ...more } });
  };
  const SEATS = ['--seat', 'lena-code-reviewer=opus', '--seat', 'nadia-security-auditor=sonnet', '--seat', 'lena-code-reviewer=opencode-go/kimi-k3.1-pro', '--seat', 'codex'];

  // AC5: no pass rule, no run.
  let fr = finders(['--eval', evalFile('norule', { prs }), ...SEATS, '--out', join(F, 'out-norule')]);
  t('DS-1455 AC5 an eval file with no pass rule is refused', fr.status, 2);
  t('DS-1455 AC5 the refusal names the missing rule', /refusing to start: eval file .*norule\.json records no pass_rule/.test(fr.stderr), true);
  tj('DS-1455 AC5 nothing runs', [read(flog).length, read(clog).length, existsSync(join(F, 'out-norule'))], [0, 0, false]);

  const out1 = join(F, 'out-1');
  fr = finders(['--eval', EVAL, ...SEATS, '--seed', 's1', '--out', out1]);
  t('DS-1455 the finder eval runs to completion', fr.status, 0);
  const rep = readFileSync(join(out1, 'report.md'), 'utf8');
  const rl = rep.split('\n');
  t('DS-1455 the report is printed to the terminal', fr.stdout.includes('# Finder eval:') && fr.stdout.includes(`report: ${join(out1, 'report.md')}`), true);
  const calls1 = read(flog);
  const seatCalls = calls1.filter((c) => c.args.includes('--agent') && c.args[c.args.indexOf('--agent') + 1] !== 'ada-devils-advocate');
  const headOf = Object.fromEntries(prs.map((p) => [p.title, p.head]));
  const titleOf = (c) => /^## Intent\n\n(.*)$/m.exec(c.args[c.args.indexOf('-p') + 1])[1];
  // AC1
  t('DS-1455 AC1 every Claude and endpoint seat runs once per PR', seatCalls.length, 15);
  t('DS-1455 AC1 each runs at the PR\'s recorded head', seatCalls.every((c) => c.head === headOf[titleOf(c)]), true);
  t('DS-1455 AC1 each is given the agents file and runs as its seat', seatCalls.every((c) => existsSync(c.args[c.args.indexOf('--agents') + 1]) && JSON.parse(readFileSync(c.args[c.args.indexOf('--agents') + 1], 'utf8'))[c.args[c.args.indexOf('--agent') + 1]]?.prompt), true);
  const p1 = seatCalls[0].args[seatCalls[0].args.indexOf('-p') + 1];
  tj('DS-1455 AC1 the prompt is Phase 3\'s: the diff command, the FINDING format, the server-set paragraph', [p1.includes(`git diff ${base}...HEAD`), p1.includes('severity: P0 | P1 | P2 | PREMISE'), p1.includes('Where the diff branches on a value an API or server state sets')], [true, true, true]);
  t('DS-1455 AC1 the server-set paragraph searches the reviewed head, not a literal <TIP>', [p1.includes('<TIP>'), /field>" HEAD`/.test(p1)].join(), 'false,true');
  const agentsJson = JSON.parse(readFileSync(seatCalls[0].args[seatCalls[0].args.indexOf('--agents') + 1], 'utf8'));
  t('DS-1455 AC1 the agents file carries no model of its own, so --model decides', Object.values(agentsJson).some((a) => 'model' in a), false);
  t('DS-1455 AC1 the intent carries the PR description, and the house asks follow the bar', [seatCalls.filter((c) => titleOf(c) === 'flag one').every((c) => c.args[c.args.indexOf('-p') + 1].includes('DESC-F1 the author wrote this')), p1.includes('## What review here consistently asks for\n\nASK-1 check the money')].join(), 'true,true');
  t('DS-1455 AC1 the repo\'s instructions files at head are named, paths only', p1.includes('## Repo instructions\n\nAGENTS.md\n\n'), true);
  t('DS-1559 AC6 a Claude seat is not given the codex finder\'s task', p1.includes('Argue that this change should not ship'), false);
  // Every claude session, the refuter's included, is denied the credentials.
  const denies = calls1.map((c) => (c.args.includes('--settings') ? JSON.parse(readFileSync(c.args[c.args.indexOf('--settings') + 1], 'utf8')).permissions.deny : []));
  tj('DS-1559 AC4 every claude run denies the provider key file, its folder and the Claude and Codex credentials', [denies.length,
    denies.every((d) => [`Read(/${keyFile})`, `Read(/${dirname(keyFile)}/**)`, `Bash(*${keyFile}*)`, `Read(/${join(home, '.claude', '.credentials.json')})`, `Read(/${join(home, '.codex', 'auth.json')})`].every((r) => d.includes(r)))], [23, true]);
  t('DS-1455 AC1 the codex brief has no literal <TIP> either', read(clog).some((c) => c.brief.includes('<TIP>')), false);
  t('DS-1455 AC1 the seat is read-only, with git\'s read commands alone', seatCalls.every((c) => c.args[c.args.indexOf('--allowedTools') + 1] === 'Read,Grep,Glob,Bash(git diff:*),Bash(git grep:*),Bash(git show:*),Bash(git log:*)'), true);
  t('DS-1455 AC1 the worktrees are removed after the run', g('worktree', 'list').split('\n').length, 1);
  // AC2, AC4
  const row = (label) => rl.find((l) => l.startsWith(`| ${label} | `) && l.includes('Pass rule') === false && /%|—/.test(l) && rl.indexOf(l) > rl.indexOf('## Main set') && rl.indexOf(l) < rl.indexOf('## Unique finds'));
  t('DS-1455 AC2 recall of known P0/P1 and false positives after refutation, each with an interval', row('lena-code-reviewer@opus:high'), '| lena-code-reviewer@opus:high | 1/2 50% (9%–91%) | 1 | 1/4 25% (5%–70%) | **fail**: PRs with a false positive 25% > 20% |');
  t('DS-1455 AC4 the report states the rule from the eval file', rl.includes('Pass rule (from the eval file, recorded before the run): recall ≥ 50% and PRs with a false positive ≤ 20%.'), true);
  // AC6: codex through desk-codex finder, refuted by Claude, scored like a Claude seat.
  const cx = read(clog);
  tj('DS-1455 AC6 the codex seat runs through desk-codex finder once per PR, at its head, with the codex brief', [cx.length, cx.every((c) => c.args.includes('--cd') && c.brief.includes('Argue that this change should not ship'))], [5, true]);
  t('DS-1455 AC6 codex is scored like a Claude seat', row('codex'), '| codex | 1/2 50% (9%–91%) | 0 | 0/4 0% (0%–49%) | **pass**: recall ≥ 50% and PRs with a false positive ≤ 20% |');
  // AC7
  const ep = seatCalls.filter((c) => c.base);
  tj('DS-1455 AC7 the endpoint seat runs behind the local proxy on its model', [ep.length, ep.every((c) => /^http:\/\/127\.0\.0\.1:\d+$/.test(c.base) && c.args[c.args.indexOf('--model') + 1] === 'kimi-k3.1-pro')], [5, true]);
  t('DS-1455 AC7 the endpoint seat is scored like a Claude seat', row('lena-code-reviewer@opencode-go/kimi-k3.1-pro:none'), '| lena-code-reviewer@opencode-go/kimi-k3.1-pro:none | 2/2 100% (34%–100%) | 0 | 0/4 0% (0%–49%) | **pass**: recall ≥ 50% and PRs with a false positive ≤ 20% |');
  // AC8
  const nadia = seatCalls.filter((c) => c.args[c.args.indexOf('--agent') + 1] === 'nadia-security-auditor');
  t('DS-1455 AC8 Sonnet with no effort named runs at high', nadia.every((c) => c.args[c.args.indexOf('--model') + 1] === 'sonnet' && c.args[c.args.indexOf('--effort') + 1] === 'high'), true);
  t('DS-1455 AC8 the report states every seat\'s effort', ['| lena-code-reviewer@opus:high | claude | opus | high | claude-opus-9-9 |', '| nadia-security-auditor@sonnet:high | claude | sonnet | high | claude-sonnet-9-9 |',
    '| lena-code-reviewer@opencode-go/kimi-k3.1-pro:none | endpoint | opencode-go/kimi-k3.1-pro | none (the endpoint takes none) | not reported |', '| codex | desk-codex finder | config §3b Codex review | gpt-6.1-sol:medium | not reported |'].every((l) => rl.includes(l)), true);
  t('DS-2005 AC2 results.json records the model of each finished Claude run', Object.values(JSON.parse(readFileSync(join(out1, 'results.json'), 'utf8')).results['lena-code-reviewer@opus:high']).map((r) => r.ran).join(), Array(5).fill('claude-opus-9-9').join());
  // AC10
  t('DS-1455 AC10 a run stopped at its per-run cap is reported as not run', rl.some((l) => /^- nadia-security-auditor@sonnet:high on c2: not run: stopped at its \$0\.5 per-run cap/.test(l)), true);
  t('DS-1455 AC10 and its seat gets no result against the rule', /^\| nadia-security-auditor@sonnet:high \| .*\| \*\*no result\*\*: 1 of 4 runs did not finish \|$/.test(rl.find((l) => l.startsWith('| nadia-security-auditor@sonnet:high | 1/')) ?? ''), true);
  // AC3
  const uniq = rep.slice(rep.indexOf('## Unique finds'), rep.indexOf('## Misses slice'));
  t('DS-1455 AC3 a confirmed finding no other seat raised is listed under its seat', /### lena-code-reviewer@opus:high\n\n- c1: P1 a\.js:1 spurious-lena \(confirmed\)/.test(uniq), true);
  t('DS-1455 AC3 a refuted finding is not', uniq.includes('c2.js'), false);
  t('DS-1455 AC3 a finding citing no line at head is not', uniq.includes('gone.js'), false);
  const refutes = calls1.filter((c) => c.args[c.args.indexOf('--agent') + 1] === 'ada-devils-advocate');
  tj('DS-1455 AC2 a finding citing no line at head is rejected without a refuter call; the rest go with their mechanism', [refutes.length, refutes.every((c) => /mechanism: d\n {3}evidence: /.test(c.args[c.args.indexOf('-p') + 1]))], [8, true]);
  t('DS-1455 AC3 a known finding two seats found is no one\'s unique find', uniq.includes('K2'), false);
  // AC11
  const main = rl.find((l) => l.startsWith('PRs, in the order the seed drew them: '));
  tj('DS-1455 AC11 the misses PR is not in the main set', [main.includes('m1'), main.split(': ')[1].split(', ').sort().join(',')], [false, 'c1,c2,f1,f2']);
  t('DS-1455 AC11 the misses slice is scored apart', rl.includes('| lena-code-reviewer@opus:high | 1/1 100% (21%–100%) | 0 |'), true);
  // AC9
  const again = finders(['--eval', EVAL, '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', join(F, 'out-2')]);
  const order = (o) => readFileSync(join(o, 'report.md'), 'utf8').split('\n').find((l) => l.startsWith('PRs, in the order'));
  tj('DS-1455 AC9 the same seed picks the same PRs in the same order', [again.status, order(join(F, 'out-2'))], [0, main]);
  t('DS-1455 AC9 the seed is in the report', rep.includes('Seed s1 ·'), true);
  // A seat or refuter on Fable, or a model of no known family, is refused before any call.
  for (const [seat, refuter] of [['lena-code-reviewer=fable', 'opus'], ['lena-code-reviewer=claude-fable-5-2', 'opus'], ['lena-code-reviewer=gpt-6.1-sol', 'opus'], ['lena-code-reviewer=mystery', 'opus'],
    ['lena-code-reviewer=opencode-go/fable', 'opus'], ['lena-code-reviewer=opus', 'fable'], ['lena-code-reviewer=opus', 'mystery']]) {
    const no = finders(['--eval', EVAL, '--seat', seat, '--refuter-model', refuter, '--out', join(F, 'out-refused')]);
    t(`DS-2005 AC3 ${seat} with a ${refuter} refuter is refused before any call`, [no.status, /^refusing to start: (seat|--refuter-model) /.test(no.stderr), read(flog).length, existsSync(join(F, 'out-refused'))].join(), '2,true,0,false');
  }
  const elsewhere = finders(['--eval', evalFile('elsewhere', { pass_rule: RULE, prs: [prs[0], { ...prs[2], title: 'ran elsewhere' }] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', join(F, 'out-elsewhere')]);
  t('DS-2005 AC2 a seat run on another family\'s model is not scored', [elsewhere.status, elsewhere.stdout.includes('- lena-code-reviewer@opus:high on c1: failed: it ran on claude-haiku-9-9, not opus alone')].join(), '0,true');
  // On the real hold, with no fixture hook, an endpoint seat starts nothing and a Claude seat runs.
  const real = finders(['--eval', EVAL, '--seat', 'lena-code-reviewer=opus', '--seat', 'lena-code-reviewer=opencode-go/kimi-k3.1-pro', '--seed', 's1', '--out', join(F, 'out-real')], SCRIPT, { NODE_OPTIONS: process.env.NODE_OPTIONS ?? '' });
  t('DS-2005 AC2 on the real hold a Claude seat is scored and an endpoint seat is held', [real.status, read(flog).some((c) => c.base), /^\| lena-code-reviewer@opus:high \| 1\/2 50%/m.test(real.stdout), /^- lena-code-reviewer@opencode-go\/kimi-k3\.1-pro:none on f1: failed: \S/m.test(real.stdout)].join(), '0,false,true,true');
  // A refuter that fails leaves the run unfinished, never a finished run full of false positives.
  const dies = finders(['--eval', evalFile('dies', { pass_rule: RULE, prs: [prs[0], { id: 'r1', title: 'refuter dies', base, head: head('r1'), known: [] }] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', join(F, 'out-dies')]);
  const dl = readFileSync(join(F, 'out-dies', 'report.md'), 'utf8').split('\n');
  t('DS-1455 a failed refuter is listed under runs not finished', [dies.status, dl.includes('- lena-code-reviewer@opus:high on r1: failed: its refutation: claude exited 1')].join(), '0,true');
  t('DS-1455 and its seat gets no result, not a fail', dl.some((l) => l.startsWith('| lena-code-reviewer@opus:high | ') && l.endsWith('| **no result**: 1 of 2 runs did not finish |')), true);
  const dref = read(flog).find((c) => c.args[c.args.indexOf('--agent') + 1] === 'ada-devils-advocate' && c.args[c.args.indexOf('-p') + 1].includes('refute-dies'));
  t('DS-1455 a decorated FINDING header is read, with its multi-line mechanism', /mechanism: first line\nsecond line\n/.test(dref?.args[dref.args.indexOf('-p') + 1] ?? ''), true);
  // A decorated verdict counts, and a refuter that gives none is asked again, then not scored.
  tj('DS-1559 AC5 a decorated verdict is read', parseVerdicts('**VERDICT 1: REJECTED**\n- VERDICT 2: CONFIRMED\n`VERDICT 3: REJECTED`\n4. **VERDICT 4:** **REJECTED**\n### Verdict 5: confirmed\nthe VERDICT 6: REJECTED', 6), ['REJECTED', 'CONFIRMED', 'REJECTED', 'REJECTED', 'CONFIRMED', null]);
  const mute = (title, more = { known: [] }, others = []) => {
    const out = join(F, `out-${title.replace(/ /g, '-')}`);
    const x = finders(['--eval', evalFile('mute', { pass_rule: RULE, prs: [prs[0], { ...prs[2], title, ...more }, ...others] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', out]);
    return [x.status, read(flog).filter((c) => c.args[c.args.indexOf('--agent') + 1] === 'ada-devils-advocate' && c.args[c.args.indexOf('-p') + 1].includes('refuter mute')).length, readFileSync(join(out, 'report.md'), 'utf8').split('\n').filter((l) => /^\| lena.*\*\*|^- lena/.test(l)).map((l) => l.replace(/^.*\| \*\*/, '**'))];
  };
  tj('DS-1559 AC5 a refuter with no verdict is asked again', mute('refuter mute once'), [0, 2, ['**pass**: recall ≥ 50% and PRs with a false positive ≤ 20% |']]);
  tj('DS-1559 AC5 one with none twice leaves the run not finished, never a false positive', mute('refuter mute always'), [0, 2, ['**no result**: 1 of 2 runs did not finish |', '- lena-code-reviewer@opus:high on c1: failed: its refutation: it left 1 finding(s) unanswered, asked twice']]);
  tj('DS-2063 AC2 one that confirms a finding beside a known bug and does not say whether it is that bug is asked again', mute('refuter mute unsaid', { known: [{ id: 'K4', severity: 'P1', file: 'a.js', line: 4, title: 'bug k4' }] }, [prs[3]]), [0, 2, ['**pass**: recall ≥ 50% and PRs with a false positive ≤ 20% |']]);
  // The report names the PRs a run left out. This run's subscriptions.md names logins kept anywhere.
  const subsFile = join(F, 'subscriptions.md');
  writeFileSync(subsFile, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', `| claude | away | ${join(F, 'away-claude')} | unused |`, `| codex | away | ${join(F, 'away-codex')} | unused |`,
    `| opencode-go | away | ${join(F, 'away', 'go.key')} | unused |`, '', '| Tool | Name | Folder |', '|---|---|---|', `| codex | gone | ${join(F, 'gone-codex')} |`, ''].join('\n'));
  const cut = finders(['--eval', evalFile('cut', { pass_rule: RULE, prs: [...prs.slice(0, 3), { id: 'f3', title: 'flag three', base, head: prs[0].head, known: prs[0].known }] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--sample', '2', '--out', join(F, 'out-cut')], SCRIPT, { DESK_SUBSCRIPTIONS: subsFile });
  const cutDeny = JSON.parse(readFileSync(join(F, 'out-cut', 'settings.json'), 'utf8')).permissions.deny;
  tj('DS-1559 AC4 the logins and keys subscriptions.md names, and each under the logins folder, are denied', [join(F, 'away-claude', '.credentials.json'), join(F, 'away-codex', 'auth.json'), join(F, 'gone-codex', 'auth.json'), join(F, 'away', 'go.key'),
    join(home, '.claude-logins', '*', '.credentials.json'), join(home, '.codex-logins', '*', 'auth.json')].filter((f) => !cutDeny.includes(`Read(/${f})`)), []);
  t('DS-1559 AC3 the report counts each half and names the PRs left out', [cut.status, /\(2 with a known P0 or P1, 1 clean\)/.test(cut.stdout), /^Left out of the main set: with a known finding: f[123]\.$/m.test(cut.stdout)].join(), '0,true,true');
  // An installed release holds bin with no skills beside it, so desk-review's files
  // come from the installed skills; its FINDING format is the brief's, and §4 Review bar is the bar.
  const release = join(home, '.claude', 'desk', 'releases', 'r1', 'bin');
  for (const d of ['bin', 'templates']) cpSync(join(dirname(SCRIPT), '..', d), join(release, '..', d), { recursive: true });
  const skill = join(home, '.agents', 'skills', 'desk-review');
  cpSync(join(dirname(SCRIPT), '..', '..', 'skills', 'desk-review'), skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), readFileSync(join(skill, 'SKILL.md'), 'utf8').replace('title: <one line>', 'title: <one line, INSTALLED-FORMAT>'));
  writeFileSync(join(skill, 'references', 'review-bar.md'), 'INSTALLED-BAR\n');
  g('checkout', '-q', '--detach', base);
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs', 'bar.md'), 'ROW-BAR\n');
  g('add', '-A'); g('commit', '-q', '-m', 'bar');
  writeFileSync(repoCfg, `${readFileSync(cfg, 'utf8')}\n## 4. Repo\n| Field | Value |\n|---|---|\n| Review bar | \`docs/bar.md\` |\n`);
  const inst = finders(['--eval', evalFile('installed', { pass_rule: RULE, prs: [prs[0], { id: 'b1', title: 'bar row', base, head: g('rev-parse', 'HEAD'), known: [] }] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', join(F, 'out-installed')], join(release, 'skill-eval.mjs'));
  if (inst.status !== 0) console.log(inst.stderr);
  const ip = Object.fromEntries(read(flog).filter((c) => c.args.includes('lena-code-reviewer')).map((c) => [titleOf(c), c.args[c.args.indexOf('-p') + 1]]));
  t('DS-1559 AC1 AC2 the finder eval runs from an installed release, on the installed review files', [inst.status, ip['flag one']?.includes('INSTALLED-BAR')].join(), '0,true');
  t('DS-1559 AC6 the brief\'s FINDING format is desk-review\'s own', ip['flag one']?.includes('title: <one line, INSTALLED-FORMAT>'), true);
  t('DS-1559 AC6 the repo\'s §4 Review bar is the bar', [ip['bar row']?.includes('ROW-BAR'), ip['bar row']?.includes('INSTALLED-BAR')].join(), 'true,false');
  // Only metered seats are budgeted: once the first Claude run spends the whole-run budget, the
  // remaining Claude run is not run, and the zero-cost endpoint seat still runs on every PR.
  const spentOut = join(F, 'out-spent');
  const spent = finders(['--eval', evalFile('spent', { pass_rule: RULE, prs: [{ ...prs[1], title: 'nothing raised' }, prs[3]] }), '--seat', 'lena-code-reviewer=opus', '--seat', 'lena-code-reviewer=opencode-go/kimi-k3.1-pro',
    '--total-budget-usd', '0.5', '--seed', 's1', '--out', spentOut]);
  const sc = read(flog).filter((c) => c.args.includes('--agent') && c.args[c.args.indexOf('--agent') + 1] === 'lena-code-reviewer');
  tj('DS-1455 a spent budget stops the Claude seat but not the endpoint seat', [spent.status, sc.filter((c) => !c.base).length, sc.filter((c) => c.base).length], [0, 1, 2]);
  t('DS-1455 and the Claude run it stopped is reported as not run', readFileSync(join(spentOut, 'report.md'), 'utf8').split('\n').some((l) => /^- lena-code-reviewer@opus:high on (f2|c2): not run: the \$0\.5 whole-run budget cannot fit it/.test(l)), true);
  t('DS-1455 and the endpoint seat has a full result', /^\| lena-code-reviewer@opencode-go\/kimi-k3\.1-pro:none \| 0\/1 .*\*\*fail\*\*/m.test(readFileSync(join(spentOut, 'report.md'), 'utf8')), true);

  // ---- DS-2041: the current reading instruction against a shorter one, seat by seat
  const LENA = 'lena-code-reviewer@opus:high';
  const known = [{ id: 'K1', severity: 'P1', file: 'a.js', line: 12, title: 'bug k1' }];
  const lessPrs = ['less read', 'less unread', 'less mute', 'half pair'].map((title) => ({ id: title.replace(' ', '-'), title, base, head: prs[0].head, known }));
  const compare = (name, list, args = []) => {
    const at = join(F, `out-${name}`);
    const p = finders(['--eval', evalFile(name, { pass_rule: RULE, prs: list }), '--seat', 'lena-code-reviewer=opus', '--compare-reading', '--seed', 's1', '--out', at, ...args]);
    return { p, lines: p.stdout.split('\n'), results: existsSync(join(at, 'results.json')) ? JSON.parse(readFileSync(join(at, 'results.json'), 'utf8')) : null };
  };
  const cmp = compare('compare', [...lessPrs, prs[2], prs[3]]);
  t('DS-2041 the comparison runs to completion', cmp.p.status, 0);
  // AC3: per PR, two calls that differ in one paragraph of the prompt alone.
  const lenaCalls = read(flog).filter((c) => c.args[c.args.indexOf('--agent') + 1] === 'lena-code-reviewer');
  const promptOf = (c) => c.args[c.args.indexOf('-p') + 1];
  const SHORTER = /\n\n(Read the diff and the changed files; open another file only to prove or disprove a specific claim\.[^\n]*)/;
  // The half pair is left out: its current run never starts where the seed draws its failing one first.
  const byTitle = Object.groupBy(lenaCalls.filter((c) => titleOf(c) !== 'half pair'), titleOf);
  const halves = Object.values(byTitle).map((l) => [l.find((c) => !SHORTER.test(promptOf(c))), l.find((c) => SHORTER.test(promptOf(c)))]);
  // Everything but the prompt and the run's own settings copy, whose contents are compared.
  const rest = (c) => JSON.stringify([c.head, c.cwd, c.args.map((a, i) => (c.args[i - 1] === '-p' ? '' : c.args[i - 1] === '--settings' ? readFileSync(a, 'utf8') : a))]);
  tj('DS-2041 AC3 both versions run on each PR, at the same commit, model, effort, tools and settings', [halves.length, halves.every(([a, b]) => a && b && rest(a) === rest(b))], [5, true]);
  t('DS-2041 AC3 their prompts differ only by the reading instruction', halves.every(([a, b]) => promptOf(b).replace(SHORTER, '') === promptOf(a)), true);
  t('DS-2041 AC3 the shorter version keeps the rule on a server-set value', halves.every(([, b]) => promptOf(b).includes('Where the diff branches on a value an API or server state sets')), true);
  t('DS-2041 AC3 both are refuted on the same model', new Set(read(flog).filter((c) => c.args.includes('ada-devils-advocate')).map((c) => c.args[c.args.indexOf('--model') + 1])).size, 1);
  // AC4, AC6, AC7: five finished pairs and one whose shorter run failed.
  t('DS-2041 AC4 the report gives the current version\'s figures', cmp.lines.includes('| current | 3/3 | 0 | 1 | 5000 | $0.05 | $0.04 |'), true);
  t('DS-2041 AC4 and the shorter version\'s', cmp.lines.includes('| shorter | 0/3 | 1 | 0 | 1500 | $0.05 | $0.01 |'), true);
  t('DS-2041 AC4 and says it claims no saving', cmp.p.stdout.includes('claims no saving'), true);
  t('DS-2041 AC7 a pair with one run not finished is left out and counted', cmp.lines.includes('5 finished pairs, 3 with a known P0 or P1. 1 unfinished pair left out of the comparison.'), true);
  t('DS-2041 AC6 under 20 finished pairs is too few to judge', cmp.lines.includes('**Too few to judge**: 5 finished pairs, and a seat needs 20.'), true);
  // AC5
  tj('DS-2041 AC5 each known bug the shorter version missed says whether that version read its file', cmp.lines.filter((l) => /^- less-\w+: K1 /.test(l)).sort(), [
    '- less-mute: K1 (P1 a.js:12): whether it read the file is unknown; the current version found it',
    '- less-read: K1 (P1 a.js:12): it read the file; the current version found it',
    '- less-unread: K1 (P1 a.js:12): it did not read the file; the current version found it']);
  tj('DS-2041 AC4 results.json holds the same figures', [cmp.results.reading[0].seat, cmp.results.reading[0].pairs, cmp.results.reading[0].unfinished, cmp.results.reading[0].current.cacheWrites], [LENA, 5, 1, 5000]);
  tj('DS-2041 AC5 a list of files read that is more than single paths is not exact', [filesRead('NO FINDINGS\nFILES READ: `a.js`, /wt/b/c.js:3, ./d.js.', '/wt'), filesRead('**FILES READ:** a.js, tests/*'), filesRead('FILES READ: a.js, and 3 others'), filesRead('FILES READ: none'), filesRead('NO FINDINGS'), filesRead('FILES READ:')],
    [{ files: ['a.js', 'b/c.js', 'd.js'], exact: true }, { files: ['a.js', 'tests/*'], exact: false }, { files: ['a.js', 'and'], exact: false }, { files: [], exact: true }, null, null]);
  // AC7: at the cap no pair starts that its two runs could not both finish.
  const capped = compare('compare-cap', [...lessPrs.slice(0, 3), prs[3]], ['--total-budget-usd', '1.03']);
  tj('DS-2041 AC7 a spent cap stops the eval at whole pairs', [capped.p.status, read(flog).filter((c) => c.args.includes('lena-code-reviewer')).length], [0, 4]);
  t('DS-2041 AC7 the pairs it stopped are left out and counted', capped.lines.some((l) => /^2 finished pairs, [12] with a known P0 or P1\. 2 unfinished pairs left out of the comparison\.$/.test(l)), true);
  t('DS-2041 AC7 and named with why', capped.lines.filter((l) => /: not run: the \$1\.03 whole-run budget cannot fit its pair /.test(l)).length, 2);
  // AC6: at 20 finished pairs the figures stand.
  const twenty = Array.from({ length: 10 }, (_, i) => [{ ...lessPrs[0], id: `f-${i}` }, { ...prs[3], id: `c-${i}` }]).flat();
  const enough = compare('compare-20', twenty);
  tj('DS-2041 AC6 20 finished pairs are enough', [enough.lines.includes('20 finished pairs, 10 with a known P0 or P1. 0 unfinished pairs left out of the comparison.'), enough.p.stdout.includes('Too few to judge')], [true, false]);
  const firsts = read(flog).filter((c) => c.args[c.args.indexOf('--agent') + 1] === 'lena-code-reviewer').filter((_, i) => i % 2 === 0);
  tj('DS-2041 the seed draws which version goes first, so neither always reads the other\'s cache', [firsts.length, new Set(firsts.map((c) => SHORTER.test(promptOf(c)))).size], [20, 2]);
  // Refused before any run.
  const refused = (args) => { const p = finders(['--eval', EVAL, '--compare-reading', '--out', join(F, 'out-refused'), ...args]); return [p.status, p.stderr.trim(), read(flog).length]; };
  tj('DS-2041 a seat that is not Claude\'s is refused', refused(['--seat', 'codex']), [2, '--compare-reading takes Claude seats alone, not codex', 0]);
  tj('DS-2041 so is a cap that fits no pair', refused(['--seat', 'lena-code-reviewer=opus', '--total-budget-usd', '0.9']), [2, '--total-budget-usd 0.9 cannot fit one pair: --compare-reading runs each seat twice at up to --max-budget-usd 0.5', 0]);
  // AC8: the live prompt is what a run without the flag sends, and the review's own files never hold the shorter one.
  finders(['--eval', evalFile('live', { pass_rule: RULE, prs: [lessPrs[0], prs[3]] }), '--seat', 'lena-code-reviewer=opus', '--seed', 's1', '--out', join(F, 'out-live')]);
  t('DS-2041 AC8 the current version is the prompt a run without the comparison sends', promptOf(read(flog).find((c) => titleOf(c) === 'less read')), promptOf(byTitle['less read'].find((c) => !SHORTER.test(promptOf(c)))));
  const reviewSkill = join(dirname(SCRIPT), '..', '..', 'skills', 'desk-review');
  t('DS-2041 AC8 no live review instruction holds the shorter version', ['SKILL.md', ...readdirSync(join(reviewSkill, 'references')).map((f) => join('references', f))].some((f) => readFileSync(join(reviewSkill, f), 'utf8').replace(/[\s>]+/g, ' ').includes('only to prove or disprove a specific claim')), false);

  // ---- the simplicity and tests reviewers, each on Opus and on Sonnet
  writeFileSync(join(home, '.claude', 'agents', 'mira-playwright-expert.md'), readFileSync(join(dirname(SCRIPT), '..', '..', 'agents', 'mira-playwright-expert.md')));
  const by = (...reviewers) => reviewers.map((reviewer) => ({ reviewer, model: 'claude-opus-5-6' }));
  const own = [{ ...known[0], found_by: by('simplicity', 'tests') }];
  const pairPr = (title, i = 0, more = {}) => ({ id: `${title.replace(' ', '-')}-${i}`, title: `${title} ${i}`, base, head: prs[0].head, known: own, ...more });
  // PRs on which neither model finds the bug, so a comparison has the 20 it needs to start.
  const quiet = (n) => Array.from({ length: n }, (_, i) => pairPr('pair quiet', i));
  const REVIEWERS = ['--seat', 'simplicity=opus', '--seat', 'mira-playwright-expert=opus'];
  const models = (name, list, args = REVIEWERS, cost = ['--pair-usd', '0.04']) => {
    const at = join(F, `out-${name}`);
    const p = finders(['--eval', evalFile(name, { pass_rule: RULE, prs: list }), '--compare-models', '--seed', 's1', '--out', at, ...cost, ...args]);
    const section = (seat) => p.stdout.split(/^### /m).find((s) => s.startsWith(`${seat}: `))?.split('\n') ?? [];
    return { p, at, section, results: existsSync(join(at, 'results.json')) ? JSON.parse(readFileSync(join(at, 'results.json'), 'utf8')) : null };
  };
  // On `pair other` Opus finds only the bug another reviewer had found, not each one's own.
  const others = pairPr('pair other', 0, { known: [{ ...known[0], found_by: by('correctness') }, { id: 'K9', severity: 'P1', file: 'c.js', line: 20, title: 'bug k9', found_by: by('simplicity', 'tests') }] });
  const mixed = [...['pair both', 'pair missed', 'pair elsewhere', 'pair rejected', 'pair half'].map((title) => pairPr(title)), others, ...quiet(14), prs[3]];
  const bare = models('models-bare', mixed);
  t('DS-2063 a simplicity seat with no desk-kiss installed is refused before any call', [bare.p.status, /^refusing to start: the simplicity seat needs desk-kiss/m.test(bare.p.stderr), read(flog).length].join(), '2,true,0');
  const kiss = `${readFileSync(join(dirname(SCRIPT), '..', '..', 'skills', 'desk-kiss', 'SKILL.md'), 'utf8')}\nINSTALLED-KISS\n`;
  mkdirSync(join(home, '.agents', 'skills', 'desk-kiss'), { recursive: true });
  writeFileSync(join(home, '.agents', 'skills', 'desk-kiss', 'SKILL.md'), kiss);
  const mix = models('models', mixed, ['--seat', 'simplicity=opus']);
  if (mix.p.status !== 0) console.log(mix.p.stderr);
  t('DS-2063 the comparison runs to completion', mix.p.status, 0);
  // AC1
  const argOf = (c, flag) => c.args[c.args.indexOf(flag) + 1];
  const mixCalls = read(flog);
  const reviews = mixCalls.filter((c) => argOf(c, '--agent') !== 'ada-devils-advocate' && !titleOf(c).startsWith('pair half'));
  const twins = Object.values(Object.groupBy(reviews, (c) => `${argOf(c, '--agent')} ${titleOf(c)}`));
  const alike = (c) => JSON.stringify([c.head, c.cwd, c.args.map((a, i) => (c.args[i - 1] === '--model' ? '' : c.args[i - 1] === '--settings' ? JSON.parse(readFileSync(a, 'utf8')).permissions : a))]);
  tj('DS-2063 AC1 the reviewer runs once on Opus and once on Sonnet on each PR, the same but for the model', [twins.length, twins.every((l) => l.length === 2 && l.map((c) => argOf(c, '--model')).sort().join() === 'opus,sonnet' && alike(l[0]) === alike(l[1]))], [20, true]);
  t('DS-2063 AC1 both are refuted on the same model', new Set(mixCalls.filter((c) => argOf(c, '--agent') === 'ada-devils-advocate').map((c) => argOf(c, '--model'))).size, 1);
  const kissed = reviews.find((c) => argOf(c, '--agent') === 'simplicity');
  tj('DS-2063 AC1 the simplicity seat\'s instructions are the installed desk-kiss, and its brief names the phases and range', [JSON.parse(readFileSync(argOf(kissed, '--agents'), 'utf8')).simplicity.prompt.includes('INSTALLED-KISS'),
    promptOf(kissed).includes(`Run Phases 2-5 of the desk-kiss skill in your instructions, and no other phase. \`RANGE\` is \`${base}...HEAD\``)], [true, true]);
  const version = `desk-kiss ${createHash('sha256').update(kiss).digest('hex').slice(0, 12)}`;
  t('DS-2063 AC1 the report names the effort and the version of the instructions, the refuter and each model', mix.section('simplicity').includes(`Effort high · instructions ${version} · refuter claude-opus-9-9.`), true);
  t('DS-2063 AC1 so does results.json', mix.results.seats.filter((s) => s.seat === 'simplicity').map((s) => `${s.model} ${s.effort} ${s.version}`).join(), `opus high ${version},sonnet high ${version}`);
  // AC2, AC3: on Sonnet, a confirmed finding of another bug two lines from the known one, and a rejected one at its line.
  t('DS-2063 AC3 finished pairs, with the unfinished one left out and counted', mix.section('simplicity').includes('20 finished pairs, 4 in which Opus confirmed a bug the reviewer had found. 1 unfinished pair left out of the comparison.'), true);
  tj('DS-2063 AC2 AC3 a finding near a known bug counts only as the same bug, confirmed', mix.section('simplicity').filter((l) => l.startsWith('| claude-')), [
    '| claude-opus-9-9 | 5/20 | 0 | 0 | $0.20 | $0.05 |', '| claude-sonnet-9-9 | 2/20 | 1 | 1 | $0.20 | $0.04 |']);
  t('DS-2147 AC2 a bug only another reviewer had found is not one of the reviewer\'s 20, though Opus finds it in the replay', mix.results.results['simplicity@opus:high']['pair-other-0'].hits.join(), 'K1');
  tj('DS-2063 AC4 each known bug Opus confirmed and Sonnet missed is named', mix.section('simplicity').filter((l) => l.startsWith('- pair-')).sort(), ['elsewhere', 'missed', 'rejected'].map((c) => `- pair-${c}-0: K1 (P1 a.js:12): bug k1`));
  t('DS-2063 AC5 under 20 pairs in which Opus confirmed the known bug is too few to judge', mix.section('simplicity').includes('Not passed: too few to judge: Opus confirmed a bug the reviewer had found in 4 finished pairs, and a reviewer needs 20; Sonnet alone missed 3 known bugs.'), true);
  // AC6: at 20 such pairs each reviewer passes or not alone.
  const full = models('models-20', [...Array.from({ length: 19 }, (_, i) => pairPr('pair both', i)), pairPr('pair mira'), prs[3]]);
  tj('DS-2063 AC1 both reviewers run on both models, and the tests reviewer is given no desk-kiss', [Object.keys(Object.groupBy(read(flog), (c) => `${argOf(c, '--agent')} ${argOf(c, '--model')}`)).sort(),
    read(flog).some((c) => argOf(c, '--agent') === 'mira-playwright-expert' && promptOf(c).includes('desk-kiss'))], [['ada-devils-advocate opus', 'mira-playwright-expert opus', 'mira-playwright-expert sonnet', 'simplicity opus', 'simplicity sonnet'], false]);
  tj('DS-2063 AC6 20 such pairs and no bug Sonnet alone missed is a pass', [full.section('simplicity')[0], full.section('simplicity').some((l) => l.startsWith('Not passed'))], ['simplicity: passed', false]);
  tj('DS-2063 AC6 one bug Sonnet alone missed is not, for that reviewer alone', full.section('mira-playwright-expert').slice(0, 3), ['mira-playwright-expert: not passed', '', 'Not passed: Sonnet alone missed 1 known bug.']);
  tj('DS-2063 AC6 results.json holds each result', full.results.models.map((m) => [m.seat, m.judged, m.passed]), [['simplicity', 20, true], ['mira-playwright-expert', 20, false]]);
  // AC7
  // A pair costs $0.04, four times the estimate, so the cap fits 8; the clean PR comes last.
  const stopped = models('models-cap', [...Array.from({ length: 20 }, (_, i) => pairPr('pair both', i)), prs[3]], ['--seat', 'simplicity=opus', '--total-budget-usd', '1.3'], ['--pair-usd', '0.01']);
  t('DS-2063 AC7 the pairs a spent cap stopped are left out and counted', stopped.section('simplicity').includes('8 finished pairs, 8 in which Opus confirmed a bug the reviewer had found. 13 unfinished pairs left out of the comparison.'), true);

  // ---- the same comparison with every finding refuted by Codex
  const CODEX_REFUTER = 'codex (gpt-6.1-sol at low)';
  const cxRun = models('models-codex', ['pair both', 'pair two', 'pair rejected', 'pair unanswered'].map((title) => pairPr(title)).concat(quiet(16), prs[3]), ['--seat', 'simplicity=opus', '--refuter-model', 'codex']);
  if (cxRun.p.status !== 0) console.log(cxRun.p.stderr);
  const [probe, ...asked] = read(clog).map((c) => c.refute);
  tj('DS-2085 AC1 Codex answers a probe, and no finding of either model goes to Claude', [cxRun.p.status, probe, read(flog).filter((c) => argOf(c, '--agent') === 'ada-devils-advocate').length], [0, 'Reply with exactly: CODEX_OK', 0]);
  // both: 1 + 1, two: 2 + 2, rejected: 1 + 1, unanswered: 1 on Opus, 2 on Sonnet, less Opus's where Sonnet's went first and did not finish.
  tj('DS-2085 AC1 it is asked about every finding of both models, one a call', [asked.every((p) => p.match(/^\d+\. P1 /gm)?.length === 1), asked.filter((p) => p.includes('codex says nothing')).length, [10, 11].includes(asked.length)], [true, 2, true]);
  t('DS-2085 AC1 the report names that refuter and the model it ran', cxRun.section('simplicity').includes(`Effort high · instructions ${version} · refuter ${CODEX_REFUTER}.`), true);
  tj('DS-2085 AC1 so does results.json', [cxRun.results.refuter, cxRun.results.models[0].refuter], ['codex', CODEX_REFUTER]);
  t('DS-2085 AC2 the pair with a finding Codex left unanswered is left out and counted', cxRun.section('simplicity').includes('20 finished pairs, 3 in which Opus confirmed a bug the reviewer had found. 1 unfinished pair left out of the comparison.'), true);
  t('DS-2085 AC2 and named with why', cxRun.p.stdout.includes('- simplicity@sonnet:high on pair-unanswered-0: failed: its refutation: it left 1 finding(s) unanswered, asked twice'), true);
  tj('DS-2085 its verdicts are scored as Claude\'s are, and its cost is not metered', cxRun.section('simplicity').filter((l) => l.startsWith('| claude-')), [
    '| claude-opus-9-9 | 3/19 | 1 | 0 | $0.20 | not metered |', '| claude-sonnet-9-9 | 2/19 | 1 | 1 | $0.20 | not metered |']);
  // The replayed repo says no to Codex, and the repo the eval is started in says yes.
  const allowed = readFileSync(repoCfg, 'utf8');
  writeFileSync(repoCfg, allowed.replace('| `codex-review` | Cross-vendor refutation | `yes` | `yes` |', '| `codex-review` | Cross-vendor refutation | `yes` | `no` |'));
  const cannot = finders(['--eval', join(F, 'models-codex.json'), '--compare-models', '--pair-usd', '0.04', '--seat', 'simplicity=opus', '--refuter-model', 'codex', '--out', join(F, 'out-no-codex')]);
  tj('DS-2085 a replayed repo that says no to Codex is never sent to it, and the run is refused before any paid call', [cannot.status, cannot.stderr.trim().split('\n').at(-1), read(flog).length, read(clog).length], [2, 'refusing to start: the Codex refuter did not answer its probe: codex-exec exited 3 (config §3 codex-review is no)', 0, 0]);
  writeFileSync(repoCfg, allowed);

  // Refused before any run.
  const refusedModels = (args) => { const p = finders(['--eval', EVAL, '--compare-models', '--out', join(F, 'out-refused'), ...args]); return [p.status, p.stderr.trim(), read(flog).length]; };
  tj('DS-2063 a seat not named on Opus is refused', refusedModels(['--seat', 'simplicity=sonnet']), [2, '--compare-models runs each seat on Opus and on Sonnet: name it simplicity=opus, not simplicity@sonnet:high', 0]);
  tj('DS-2063 so are the two comparisons together', refusedModels(['--seat', 'simplicity=opus', '--compare-reading']), [2, '--compare-models and --compare-reading cannot run together', 0]);
  // A comparison that cannot reach a verdict stops before any model runs, Codex's probe included.
  const cannotJudge = (list, ...args) => {
    const at = join(F, 'out-no-verdict');
    const p = models('no-verdict', list, ['--seat', 'simplicity=opus', '--out', at, ...args], []).p;
    return [p.status, p.stderr.trim(), read(flog).length + read(clog).length, existsSync(at)];
  };
  const enoughPrs = quiet(20);
  const few = [...quiet(17), ...[0, 1].map((i) => pairPr('pair twice', i, { pr: 7 })), pairPr('pair tests', 0, { known: [{ ...known[0], found_by: by('tests') }] }),
    pairPr('pair sonnet', 0, { known: [{ ...known[0], found_by: [{ reviewer: 'simplicity', model: 'claude-sonnet-5-6' }] }] }), pairPr('pair unsaid', 0, { known })];
  tj('DS-2147 AC2 AC4 with fewer than 20 PRs holding a bug the reviewer found on Opus, each once, it says how many more', cannotJudge([...few, pairPr('pair gone', 0, { head: '8'.repeat(40) }), prs[3]], '--pair-usd', '0.04', '--refuter-model', 'codex'),
    [2, 'refusing to start: simplicity has 18 PRs holding a bug it found on Opus (and 1 more whose commits this checkout does not hold) and needs 20: 2 more', 0, false]);
  tj('DS-2147 AC4 a sample under 20 is refused', cannotJudge(enoughPrs, '--sample', '19').slice(0, 3), [2, '--sample 19 is too few for --compare-models: a reviewer needs 20 PRs holding a bug it found', 0]);
  const UNKNOWN = 'refusing to start: the cost of a pair is unknown for simplicity, as no recorded comparison of it gives one with a Claude refuter: give an estimate with --pair-usd <usd>, or a past run\'s file with --last-run <results.json>';
  tj('DS-2147 AC6 with no recorded cost it says the cost is unknown', cannotJudge(enoughPrs), [2, UNKNOWN, 0, false]);
  tj('DS-2147 AC6 an estimate is held to the cap too', cannotJudge(enoughPrs, '--pair-usd', '3').slice(0, 2), [2, 'refusing to start: --total-budget-usd 50 is too small for a verdict: 20 pairs of each reviewer cost at least $60.00 (simplicity 20 at $3.00, from the --pair-usd estimate), and the cap must be at least $60.50, as a run starts only while its $0.50 cap still fits']);
  const lastRun = (name, each, seat = 'simplicity', refuter = [0.4, 0.5]) => { const f = join(F, name); writeFileSync(f, JSON.stringify({ compare: '--compare-models', models: [{ seat, pairs: 2, opus: { cost: each, refuterCost: refuter[0] }, sonnet: { cost: each, refuterCost: refuter[1] } }] })); return f; };
  const newest = lastRun('last-run.json', 1);
  const TOO_SMALL = `refusing to start: --total-budget-usd 29 is too small for a verdict: 20 pairs of each reviewer cost at least $29.00 (simplicity 20 at $1.45, from ${newest}), and the cap must be at least $29.50, as a run starts only while its $0.50 cap still fits`;
  tj('DS-2147 AC5 a cap too small for 20 pairs at the last run\'s cost is refused, with the least it could cost', cannotJudge(enoughPrs, '--last-run', newest, '--total-budget-usd', '29'), [2, TOO_SMALL, 0, false]);
  t('DS-2147 AC5 with Codex refuting, which is not metered, the last run\'s refuter is left out', cannotJudge(enoughPrs, '--last-run', newest, '--refuter-model', 'codex', '--total-budget-usd', '19')[1].includes('cost at least $20.00 (simplicity 20 at $1.00,'), true);
  tj('DS-2147 AC5 a cap too small for even one pair is told the least it could cost too', cannotJudge(enoughPrs, '--last-run', newest, '--total-budget-usd', '0.4'), [2, TOO_SMALL.replace('--total-budget-usd 29 ', '--total-budget-usd 0.4 '), 0, false]);
  // A run Codex refuted holds no refuter's cost, so it prices a run Codex refutes and no other.
  const byCodex = lastRun('codex-run.json', 1, 'simplicity', [null, null]);
  tj('DS-2147 AC6 a last run Codex refuted gives no cost for one Claude refutes', cannotJudge(enoughPrs, '--last-run', byCodex).slice(0, 2), [2, UNKNOWN]);
  t('DS-2147 AC6 so the estimate is used in its place', cannotJudge(enoughPrs, '--last-run', byCodex, '--pair-usd', '3')[1].includes('(simplicity 20 at $3.00, from the --pair-usd estimate)'), true);
  t('DS-2147 AC5 and it does for one Codex refutes', cannotJudge(enoughPrs, '--last-run', byCodex, '--refuter-model', 'codex', '--total-budget-usd', '19')[1].includes('(simplicity 20 at $1.00,'), true);
  tj('DS-2147 AC6 a last run of another reviewer gives no cost', cannotJudge(enoughPrs, '--last-run', lastRun('other-run.json', 1, 'mira-playwright-expert')).slice(0, 2), [2, UNKNOWN]);
  const leverLog = join(home, '.desk-autopilot', 'acme__widgets', 'levers.jsonl');
  mkdirSync(dirname(leverLog), { recursive: true });
  writeFileSync(leverLog, [['2026-12-29', newest], ['2026-12-28', lastRun('older-run.json', 9)], ['2026-12-30', join(F, 'deleted.json')]].map(([day, evidence_file]) => `${JSON.stringify({ kind: 'replay', at: `${day}T00:00:00Z`, reviewer: 'simplicity', evidence_file })}\n`).join(''));
  tj('DS-2147 AC5 with no --last-run the cost is the newest recorded replay\'s whose file is still there', cannotJudge(enoughPrs, '--pair-usd', '0.01', '--total-budget-usd', '29').slice(0, 2), [2, TOO_SMALL]);
  rmSync(leverLog);
  t('DS-2147 a cost given to any other run is refused', finders(['--eval', EVAL, '--seat', 'lena-code-reviewer=opus', '--pair-usd', '1']).stderr.trim(), '--pair-usd is for --compare-models alone');
  t('DS-2147 a found_by with no model is refused', /PR f1 finding K1: found_by must list/.test(throws(() => loadEvalFile(evalFile('unsaid', { pass_rule: RULE, prs: [{ ...prs[0], known: [{ ...prs[0].known[0], found_by: [{ reviewer: 'tests' }] }] }] })))), true);
  // Each reviewer's 20 come first, then its other PRs, then the clean ones; each is given its own PRs alone.
  const many = [...Array.from({ length: 22 }, (_, i) => pairPr('pair s', i, { known: [{ ...known[0], found_by: by('simplicity') }] })), ...Array.from({ length: 20 }, (_, i) => pairPr('pair t', i, { known: [{ ...known[0], found_by: by('tests') }] })), prs[3], prs[4]];
  const drawn = pickOwn(many, ['simplicity', 'mira-playwright-expert'], 's1');
  const kindOf = ({ pr, names }) => `${/^pair [st]/.exec(pr.title)?.[0] ?? pr.id} ${names.join('+')}`;
  tj('DS-2147 AC2 a reviewer is given the PRs holding its own bugs, its first 20 before any other', [Object.entries(Object.groupBy(drawn.plan.slice(0, 40), kindOf)).map(([k, l]) => `${k} ${l.length}`).sort(), drawn.plan.slice(40).map(kindOf), drawn.leftOut.map((p) => p.id)],
    [['pair s simplicity 20', 'pair t mira-playwright-expert 20'], ['pair s simplicity', 'pair s simplicity', 'c2 simplicity+mira-playwright-expert'], ['m1']]);
  t('DS-2063 AC2 a known bug with no title is refused, as nothing says what a finding is compared with', /PR f1 finding K1: needs a title/.test(throws(() => loadEvalFile(evalFile('untitled', { pass_rule: RULE, prs: [{ ...prs[0], known: [{ ...prs[0].known[0], title: undefined }] }] })))), true);

  // ---- DS-2041: finder-set.mjs, over merged PRs of a scratch repo and a stub gh
  const setRepo = join(F, 'set-repo');
  mkdirSync(setRepo);
  const sg = (...a) => spawnSync('git', ['-C', setRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).stdout.trim();
  sg('init', '-q', '-b', 'main');
  mkdirSync(join(setRepo, 'app', '(shop)'), { recursive: true });
  for (const f of ['a.js', 'app/(shop)/page.js']) writeFileSync(join(setRepo, f), 'a\n'.repeat(30));
  sg('add', '-A'); sg('commit', '-q', '-m', 'base');
  const GONE = '9'.repeat(40);
  // A PR reviewed at its first commit, fixed in a second, then merged after main has moved on.
  const merged = (number, body, reviewsAt, more = {}) => {
    const from = sg('rev-parse', 'HEAD');
    sg('checkout', '-q', '-b', `pr-${number}`);
    writeFileSync(join(setRepo, `f${number}.js`), 'x\n'.repeat(5)); sg('add', '-A'); sg('commit', '-q', '-m', `pr ${number}`);
    const reviewed = sg('rev-parse', 'HEAD');
    writeFileSync(join(setRepo, `f${number}.js`), 'fixed\n'); sg('commit', '-q', '-a', '-m', 'fix');
    sg('checkout', '-q', 'main');
    writeFileSync(join(setRepo, `main${number}.js`), 'm\n'); sg('add', '-A'); sg('commit', '-q', '-m', 'main moves');
    sg('merge', '-q', '--no-ff', '-m', `Merge ${number}`, `pr-${number}`);
    return { from, reviewed, json: { number, title: `title ${number}`, body, headRefName: `feat/T-${number}-x`, mergeCommit: { oid: sg('rev-parse', 'HEAD') }, reviews: reviewsAt(reviewed), ...more } };
  };
  const review = (sha, { p0 = 0, p1 = 0, login = 'me', text = '' } = {}) => ({ author: { login }, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=${p0} p1=${p1} p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->${text}` });
  const m1 = merged(1, '<!-- desk-pr: body -->\nWhat it does.\n\nThe last review is clean.\n\n### Changes\n- x', (s) => [review(s, { p0: 9, login: 'stranger' }), review(s, { p0: 1, p1: 1 })]);
  const m2 = merged(2, 'b', () => []);
  const m3 = merged(3, 'Clean.', (s) => [review(s)]);
  const m4 = merged(4, 'b', (s) => [review(s, { p0: 1, p1: 2 }), review(s, { p0: 1, p1: 2 })]);
  const m5 = merged(5, 'b', () => []);
  const m6 = merged(6, 'Missed.', (s) => [review(s)]);
  const m7 = merged(7, 'b', () => [review(GONE)]);
  const m8 = merged(8, 'b', (s) => [review(s)]);
  const m9 = merged(9, 'b', () => []);
  const m10 = merged(10, 'b', () => []);
  const m11 = merged(11, 'From a log.', (s) => [review(s)]);
  const m12 = merged(12, 'b', (s) => [review(s, { p1: 1 })]);
  // One ticket's two PRs, the second reviewed clean.
  const m13 = merged(13, 'b', () => []), m14 = merged(14, 'b', (s) => [review(s)], { headRefName: 'fix/T-13-again' });
  const m15 = merged(15, 'Described on the PR.', (s) => [review(s, { p0: 1, text: '\n\n### P0\n- `f15.js:1`: the **total** is wrong\n' })]);
  writeFileSync(join(F, 'prs.json'), JSON.stringify([m15, m14, m13, m12, m11, m10, m9, m8, m7, m6, m5, m4, m3, m2, m1].map((m) => m.json)));
  writeFileSync(join(fbin, 'gh'), `#!/usr/bin/env node\nconst fs = require('fs');\nfs.appendFileSync(process.env.GH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.stdout.write(fs.readFileSync(${JSON.stringify(join(F, 'prs.json'))}, 'utf8'));\n`);
  chmodSync(join(fbin, 'gh'), 0o755);
  const setState = join(F, 'set-state');
  mkdirSync(setState);
  writeFileSync(join(setState, 'review-misses.jsonl'), [
    { key: 'T-6', pr: 6, misses: [{ head: m6.reviewed, kind: 'other', text: 'f6.js:2 **P1** a missed bug', link: null }, { head: m6.reviewed, kind: 'other', text: 'f6.js:3 no severity given', link: null }] },
    { key: 'T-99', pr: 99, misses: [{ head: m6.reviewed, kind: 'other', text: 'f6.js:2 P1 elsewhere', link: null }] },
  ].map((l) => `${JSON.stringify(l)}\n`).join(''));
  // A review round as desk keeps it: its results file and, with `ran`, the findings log's line naming each seat's
  // model. A finding is [seat, severity, where, result, more].
  const seatRow = (role) => ({ role: role.split(':')[0], vendor: role === 'codex' ? 'codex' : 'claude', status: 'ran', ...(role.includes(':') ? { model: role.split(':')[1] } : {}) });
  const kept = (key, run, sha, seats, findings, { ran = null, round = 1 } = {}) => {
    mkdirSync(join(setState, 'reviews', key), { recursive: true });
    writeFileSync(join(setState, 'reviews', key, `desk-review-results-${run}.json`), JSON.stringify({ sha, round, gaps: 0, skipped_files: 0, seats: seats.map(seatRow),
      findings: findings.map(([seat, severity, where, result = 'CONFIRMED', more = {}], i) => ({ id: `F${i + 1}`, seat, severity, where, title: `bug ${i + 1}\n of ${run}`, result, ...more })) }));
    if (!ran) return;
    mkdirSync(join(setState, 'workers'), { recursive: true });
    writeFileSync(join(setState, 'workers', `${key}.findings.jsonl`), `${JSON.stringify({ ticket: key, round, reviewer: 'self', head: sha, review_run: run, seats: Object.entries(ran).map(([role, model]) => ({ role, surviving: 0, model })) })}\n`, { flag: 'a' });
  };
  const OPUS = 'claude-opus-5-6', SONNET = 'claude-sonnet-5-6', trio = ['tests', 'simplicity', 'correctness', 'codex'];
  const first = [['tests', 'P0', 'f1.js:3'], ['correctness', 'P1', 'app/(shop)/page.js:30'], ['simplicity', 'P0', 'app/(shop)/page.js:29', 'DUPLICATE', { duplicate_of: 'F2' }],
    ['simplicity', 'P2', 'f1.js:3', 'DUPLICATE', { duplicate_of: 'F1' }], ['tests', 'P1', 'f1.js:2', 'REJECTED'], ['tests', 'P1', 'f1.js:2', 'UNREFUTED'], ['tests', 'P2', 'f1.js:1'], ['codex', 'P1', 'f1.js:4'], ['gone', 'P1', 'f1.js:5']];
  kept('T-1', 'r1', m1.reviewed, trio, first, { ran: { tests: OPUS, simplicity: OPUS, correctness: SONNET, codex: null } });
  cpSync(join(setState, 'reviews', 'T-1', 'desk-review-results-r1.json'), join(setState, 'reviews', 'T-1', 'desk-review-results-r1-accepted.json'));
  kept('T-1', 'r2', m1.reviewed, trio, [['simplicity', 'P1', 'f1.js:2']], { ran: { simplicity: OPUS }, round: 2 });
  kept('T-2', 'r1', GONE, trio, [['tests', 'P0', 'f2.js:1']], { ran: { tests: OPUS } });
  kept('T-5', 'r1', m5.reviewed, trio, [['tests', 'P0', 'f5.js:6']], { ran: { tests: OPUS } });
  kept('T-8', 'r1', m8.reviewed, trio, [['tests', 'P0', 'f8.js:1'], ['simplicity', 'P1', 'f8.js:2']]);
  kept('T-10', 'r1', m10.reviewed, trio, [['tests', 'P0', 'f10.js:1', 'CONFIRMED', { title: undefined }]], { ran: { tests: OPUS } });
  kept('T-12', 'r1', m12.reviewed, trio, [['tests', 'P1', 'f12.js:1', 'UNREFUTED']], { ran: { tests: OPUS } });
  kept('T-13', 'r1', GONE, trio, [['tests', 'P0', 'f13.js:1'], ['tests', 'P1', 'f13.js:2']], { ran: { tests: OPUS } });
  kept('T-15', 'r1', m15.reviewed, trio, [['tests', 'P0', 'f15.js:1', 'CONFIRMED', { title: undefined }]], { ran: { tests: OPUS } });
  // No findings line: one reviewer's model is in the worker's log, and the other's two runs name theirs.
  kept('T-11', 'r1', m11.reviewed, ['simplicity', 'tests-opus:opus', 'tests-sonnet:sonnet'], [['simplicity', 'P1', 'f11.js:1'], ['tests-opus', 'P1', 'f11.js:2']]);
  mkdirSync(join(setState, 'logs'));
  writeFileSync(join(setState, 'logs', 'T-11.log'), [
    { type: 'assistant', message: { id: 'a', model: 'claude-haiku-5-5', usage: {}, content: [{ type: 'tool_use', id: 'call', name: 'Agent', input: { description: 'desk-review r1 simplicity' } }] } },
    { type: 'assistant', parent_tool_use_id: 'call', message: { id: 'b', model: OPUS, usage: { input_tokens: 1, output_tokens: 1 }, content: [] } },
  ].map((l) => `${JSON.stringify(l)}\n`).join(''));
  const BUILD = join(dirname(SCRIPT), 'finder-set.mjs');
  const built = join(F, 'built.json');
  const build = (args) => spawnSync(process.execPath, [BUILD, ...args], { cwd: setRepo, encoding: 'utf8', env: { ...env, HOME: home, PATH: `${fbin}:${process.env.PATH}`, GH_LOG: join(F, 'gh.jsonl'), DESK_CONFIG: cfg, DESK_AUTOPILOT_STATE: setState, DESK_GITHUB_HANDLE: 'me', DESK_GH_REPO: 'acme/widgets' } });
  const sb = build(['--out', built, '--prs', '9']);
  if (sb.status !== 0) console.log(sb.stderr);
  t('DS-2041 AC1 the set is built', sb.status, 0);
  tj('DS-2041 AC1 from one read of the merged PRs', read(join(F, 'gh.jsonl')).map((a) => [a[0], a[1], a[a.indexOf('--limit') + 1]]), [['pr', 'list', '9']]);
  const set = existsSync(built) ? loadEvalFile(built) : { prs: [], rule: null };
  const ran = (reviewer, model) => ({ reviewer, model });
  tj('DS-2147 AC1 each confirmed P0 and P1 of a review round is listed under every reviewer that raised it as one, and the model that ran on', set.prs.find((p) => p.id === 'pr-1'), { id: 'pr-1', pr: 1, title: 'title 1', description: 'What it does.', base: m1.from, head: m1.reviewed,
    known: [{ id: 'k1', severity: 'P0', file: 'f1.js', line: 3, title: 'bug 1 of r1', found_by: [ran('tests', OPUS)] }, { id: 'k2', severity: 'P0', file: 'app/(shop)/page.js', line: 30, title: 'bug 2 of r1', found_by: [ran('correctness', SONNET), ran('simplicity', OPUS)] },
      { id: 'k3', severity: 'P1', file: 'f1.js', line: 4, title: 'bug 8 of r1', found_by: [ran('codex', 'codex')] }] });
  tj('DS-2147 AC1 a later round of the same PR is an entry of its own, and a copy of a round is not', set.prs.filter((p) => p.pr === 1).map((p) => [p.id, p.known.map((k) => k.title).join()]), [['pr-1', 'bug 1 of r1,bug 2 of r1,bug 8 of r1'], ['pr-1-r2', 'bug 1 of r2']]);
  tj('DS-2147 AC1 a model the findings log does not hold is read from the results file, else the worker\'s log', set.prs.find((p) => p.pr === 11)?.known.map((k) => k.found_by), [[ran('simplicity', OPUS)], [ran('tests', 'opus')]]);
  tj('DS-2147 AC2 a bug found on another model, or by another reviewer, is not one of a reviewer\'s own', ['simplicity', 'mira-playwright-expert', 'lena-code-reviewer'].map((seat) => ownPrs(set.prs, seat).map((p) => p.id).join()), ['pr-11,pr-1', 'pr-15,pr-11,pr-1', '']);
  tj('DS-2147 AC1 a bug its results file does not title is described by the review posted from it', set.prs.find((p) => p.pr === 15)?.known.map((k) => k.title), ['the total is wrong']);
  tj('DS-2041 AC1 with a clean PR beside it, and a missed finding whose severity and line are confirmed in the misses slice', set.prs.filter((p) => ![1, 11, 15].includes(p.pr)).map((p) => [p.id, p.slice ?? null, p.base, p.head, p.known]),
    [['pr-3', null, m3.from, m3.reviewed, []], ['pr-6-miss', 'misses', m6.from, m6.reviewed, [{ id: 'm1', severity: 'P1', file: 'f6.js', line: 2, title: 'f6.js:2 **P1** a missed bug' }]]]);
  tj('DS-2041 AC1 and the pass rule of the README\'s example', set.rule, { min_recall: 0.8, max_false_positive_share: 0.2 });
  const left = sb.stdout.split('\n').filter((l) => l.startsWith('left out: '));
  t('DS-2041 AC2 a PR whose commits cannot be found is left out and named, flagged or clean', ['2', '7'].every((n) => left.includes(`left out: #${n}: its reviewed commit ${GONE} is not in this checkout`)), true);
  const NO_REVIEWER = 'its review does not say which reviewer raised it', NO_MODEL = 'its review does not say which model the reviewer that raised it ran on';
  tj('DS-2147 AC3 so is a bug at no line of its head, not described, or whose review does not say which reviewer or model raised it', left.filter((l) => /#(1|4|5|8|10|12|13|14|99):/.test(l)).sort(), [
    'left out: #10: its review does not say what its finding at f10.js:1 is', 'left out: #12: its review left it unrefuted',
    `left out: #14: 2 bugs: T-13 has several merged PRs, and its review's commit ${GONE} is not in exactly one of them`,
    `left out: #1: ${NO_REVIEWER}`, 'left out: #1: its review left it unrefuted',
    `left out: #4: 3 bugs: ${NO_REVIEWER}`, `left out: #5: its review's finding at f5.js:6 is at no line of ${m5.reviewed}`,
    `left out: #8: 2 bugs: ${NO_MODEL}`, 'left out: #99: its review missed a finding, and it is not among the merged PRs read']);
  tj('DS-2147 AC3 the bugs are counted under each reason, in the output and in the file', [sb.stdout.split('\n').filter((l) => l.startsWith('bugs left out: ')), JSON.parse(readFileSync(built, 'utf8')).left_out_bugs],
    [[`bugs left out: 4: ${NO_REVIEWER}`, `bugs left out: 2: ${NO_MODEL}`], { [NO_REVIEWER]: 4, [NO_MODEL]: 2 }]);
  tj('DS-2041 AC2 the file names them too', JSON.parse(readFileSync(built, 'utf8')).left_out.map((l) => l.pr).sort((a, b) => a - b), [1, 1, 2, 4, 5, 7, 8, 10, 12, 14, 99]);
  const onSet = finders(['--eval', built, '--repo', setRepo, '--seat', 'lena-code-reviewer=opus', '--out', join(F, 'out-set')]);
  t('DS-2041 AC1 the finder eval runs on the built set', [onSet.status, read(flog).filter((c) => c.args.includes('lena-code-reviewer')).map((c) => c.head).sort().join() === [m1, m3, m6, m11, m15].map((m) => m.reviewed).sort().join()].join(), '0,true');
  t('DS-2041 a build with no --out is refused', [build([]).status, /--out is required/.test(build([]).stderr)].join(), '2,true');

  // The committed set.
  const ours = loadEvalFile(join(dirname(SCRIPT), '..', '..', 'evals', 'finders', 'desk-skills.json'));
  tj('DS-2041 AC1 the committed set has full commits and enough PRs for 20 pairs', [ours.prs.every((p) => /^[0-9a-f]{40}$/.test(p.base) && /^[0-9a-f]{40}$/.test(p.head)), ours.prs.filter((p) => p.known.length).length >= 20, ours.prs.filter((p) => !p.known.length).length >= 20], [true, true, true]);
}

console.log(fails ? `${fails} FAILED` : 'all checks passed');
process.exit(fails ? 1 : 0);
