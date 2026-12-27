// suite: bench blind (diffs exported under random letters, scores joined back to arms)
// layer: L2
// covers: desk/bin/bench-rubric.md
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrub, joinScores, parseReply, PLACEHOLDER } from '../desk/bin/bench-blind.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const SCRIPT = join(BIN, 'bench-blind.mjs');
const dir = realpathSync(scratch('bench-blind-test-'));
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });

const ARMS = [
  { name: 'alpha', model: 'claude-opus-5-5', effort: 'high' },
  { name: 'bravo', model: 'model-b', effort: 'medium' },
  { name: 'c', model: 'model-c', effort: 'low' },
];
const plainDiff = (arm) => `diff --git a/src.txt b/src.txt\n--- a/src.txt\n+++ b/src.txt\n@@ -1 +1 @@\n-old\n+new from ${arm.name === 'c' ? 'someone' : 'a run'}\n`;

// A bench output folder as bench.mjs leaves it: run.json plus each run's result.json and diff.patch.
function benchOut(name, tasks) {
  const out = join(dir, name, 'bench-out');
  const set = join(dir, name, 'tasks.json');
  mkdirSync(join(out, 'runs'), { recursive: true });
  writeFileSync(set, JSON.stringify({ tasks: tasks.map((x) => ({ id: x.id, prompt: `Ticket text for ${x.id}` })) }));
  const report = tasks.map((x) => ({ task: x.id, order: ARMS.map((a) => a.name), runs: ARMS.map((a) => {
    const d = join(out, 'runs', `${x.id}.${a.name}.k`);
    mkdirSync(d, { recursive: true });
    const status = x.failed === a.name ? 'failed' : 'accepted';
    writeFileSync(join(d, 'result.json'), JSON.stringify({ task: x.id, arm: a.name, model: a.model, effort: a.effort, status }));
    writeFileSync(join(d, 'diff.patch'), x.diffs?.[a.name] ?? (x.only && x.only !== a.name ? '' : plainDiff(a)));
    return { arm: a.name, status, dir: d };
  }) }));
  writeFileSync(join(out, 'run.json'), JSON.stringify({ seed: '7', tasks: report }));
  return { set, out, blind: join(out, 'blind') };
}
const sheetOf = (b, id) => readFileSync(join(b.blind, 'sheets', `${id}.md`), 'utf8');
const keyOf = (b) => JSON.parse(readFileSync(join(b.blind, 'key.json'), 'utf8'));

// AC1, AC3, AC4: one sheet per task, every arm under a letter, the key apart from the sheets.
const tagged = [
  'diff --git a/x.mjs b/x.mjs',
  '+++ b/x.mjs',
  '+// written by claude-opus-5-5 at high effort on arm alpha',
  '+const branch = "feat/DS-1-bravo-fix"; // model-b, --effort medium',
  '+// Sonnet 5.5 and Opus wrote this, arm c too',
  ' Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
  '+a high bar, a medium cup, the low road',
  '+```inner fence```',
  '',
].join('\n');
const tasks = Array.from({ length: 24 }, (_, i) => ({ id: `t${i}` }));
tasks[0].diffs = { alpha: tagged };
tasks[1].only = 'bravo';
tasks[3].failed = 'alpha';
const b = benchOut('main', tasks);
let r = run('export', '--tasks', b.set);
if (r.status !== 0) console.log(r.stderr);
t('export runs', r.status, 0);
t('AC1 one sheet per task', readdirSync(join(b.blind, 'sheets')).length, 24);
const s2 = sheetOf(b, 't2');
t('AC1 the sheet holds the ticket text', s2.includes('Ticket text for t2'), true);
t('AC1 every arm under a letter', ['A', 'B', 'C'].every((l) => s2.includes(`## Change ${l}\n`)) && !s2.includes('## Change D'), true);
t('AC1 every arm\'s diff is there', (s2.match(/```diff/g) ?? []).length, 3);
const key = keyOf(b);
t('AC1 the key maps each letter to one arm', Object.values(key.tasks).every((k) => Object.values(k).map((e) => e.arm).sort().join() === 'alpha,bravo,c'), true);
t('AC1 the letters are drawn per task', new Set(Object.values(key.tasks).map((k) => k.A.arm)).size, 3);
t('AC1 the order on the sheet is the letters\'', /## Change A[\s\S]*## Change B[\s\S]*## Change C/.test(s2), true);
const sheets = readdirSync(join(b.blind, 'sheets')).map((f) => readFileSync(join(b.blind, 'sheets', f), 'utf8'));
t('AC3 the key is its own file', existsSync(join(b.blind, 'key.json')) && !existsSync(join(b.blind, 'sheets', 'key.json')), true);
t('AC3 no sheet points at the key', sheets.some((s) => /key/i.test(s)), false);
t('AC3 no sheet names an arm', sheets.some((s) => /alpha|bravo|model-[bc]/i.test(s)), false);
const rubric = readFileSync(join(BIN, 'bench-rubric.md'), 'utf8').trim();
t('AC4 every sheet carries the rubric', sheets.every((s) => s.includes(rubric)), true);
t('AC4 the rubric covers good, disqualifying and each point', ['A mergeable change', 'disqualifies', '**5**', '**1**'].every((x) => rubric.includes(x)), true);
t('scores.csv is a template to fill in', readFileSync(join(b.blind, 'scores.csv'), 'utf8').split('\n').slice(0, 2).join('|'), `task,letter,score|t0,A,`);

// AC2: names in a diff are replaced; the rest of it stays.
const s0 = sheetOf(b, 't0');
t('AC2 the co-author trailer is neutral', s0.includes(` Co-Authored-By: ${PLACEHOLDER}`) && !/noreply@anthropic/.test(s0), true);
t('AC2 the model id goes', /claude-opus/i.test(s0), false);
t('AC2 model family names go', /\b(opus|sonnet)\b/i.test(s0), false);
t('AC2 the arm and branch names go', /alpha|bravo/.test(s0), false);
t('AC2 a short arm name goes after "arm"', s0.includes(`arm ${PLACEHOLDER} too`), true);
t('AC2 the effort goes', s0.includes(`[redacted] effort on arm`) && s0.includes(`--effort ${PLACEHOLDER}`), true);
t('AC2 ordinary words stay', s0.includes('+a high bar, a medium cup, the low road') && s0.includes('+++ b/x.mjs'), true);
t('a fence in a diff does not close the block', /````diff[\s\S]*```inner fence```[\s\S]*````/.test(s0), true);
t('scrub with no names leaves text alone', scrub('+plain line\n', []), '+plain line\n');
t('AC2 an arm name holding a model family goes whole', scrub('+// arm opus-high\n', [{ name: 'opus-high', model: 'opus', effort: 'high' }]), `+// arm ${PLACEHOLDER}\n`);

// AC6: one arm made a diff; the others show without a name and take no score.
const s1 = sheetOf(b, 't1');
const k1 = key.tasks.t1;
const madeIt = Object.keys(k1).find((l) => k1[l].change);
t('AC6 the one diff is under a letter', k1[madeIt].arm, 'bravo');
t('AC6 the others are "no change produced"', (s1.match(/No change produced\./g) ?? []).length, 2);
t('AC6 and named by letter only', /alpha|bravo|\bc\b.*no change/i.test(s1), false);
const csv = readFileSync(join(b.blind, 'scores.csv'), 'utf8');
t('AC6 only the diff takes a score', csv.split('\n').filter((l) => l.startsWith('t1,')).join(), `t1,${madeIt},`);
const k3 = key.tasks.t3;
const failedAt = Object.keys(k3).find((l) => k3[l].arm === 'alpha');
t('AC6 a failed run\'s diff is "no change produced"', k3[failedAt].change === false && sheetOf(b, 't3').includes(`## Change ${failedAt}\n\nNo change produced.`), true);
t('AC6 and takes no score', csv.split('\n').some((l) => l === `t3,${failedAt},`), false);

// A second export into the same place would orphan the scores.
r = run('export', '--tasks', b.set);
t('a second export into the same place refuses', r.status === 2 && /already/.test(r.stderr), true);

// AC4: another rubric file reaches every sheet.
const own = benchOut('rubric', [{ id: 'r1' }]);
writeFileSync(join(dir, 'rubric.md'), 'OWN RUBRIC TEXT\n');
r = run('export', '--tasks', own.set, '--rubric', join(dir, 'rubric.md'));
t('AC4 --rubric is used', r.status === 0 && sheetOf(own, 'r1').includes('OWN RUBRIC TEXT'), true);
writeFileSync(join(dir, 'empty.md'), '\n');
t('an empty rubric refuses', /empty/.test(run('export', '--tasks', own.set, '--rubric', join(dir, 'empty.md'), '--dest', join(dir, 'x')).stderr), true);

// AC5: scores join back through the key; a sheet missing or out of range is listed and left out.
const small = benchOut('join', [{ id: 'ok' }, { id: 'gap' }, { id: 'big' }, { id: 'one', only: 'alpha' }]);
run('export', '--tasks', small.set);
const sk = keyOf(small);
const letterOf = (task, arm) => Object.keys(sk.tasks[task]).find((l) => sk.tasks[task][l].arm === arm);
const want = { alpha: 5, bravo: 3, c: 1 };
const rows = ['task,letter,score'];
for (const task of ['ok', 'gap', 'big']) for (const arm of ['alpha', 'bravo', 'c']) {
  if (task === 'gap' && arm === 'c') continue;
  rows.push(`${task},${letterOf(task, arm)},${task === 'big' && arm === 'bravo' ? 7 : want[arm]}`);
}
rows.push(`one,${letterOf('one', 'alpha')},4`);
writeFileSync(join(small.blind, 'scores.csv'), `${rows.join('\n')}\n`);
r = run('join', '--tasks', small.set);
if (r.status !== 0) console.log(r.stderr);
t('join runs', r.status, 0);
const joined = JSON.parse(readFileSync(join(small.blind, 'joined.json'), 'utf8'));
t('AC5 each score reaches its arm', JSON.stringify(joined.arms.alpha.scores), '[{"task":"ok","score":5},{"task":"one","score":4}]');
t('AC5 a missing score is listed', joined.left_out.find((x) => x.task === 'gap')?.why, `letter ${letterOf('gap', 'c')} has no score`);
t('AC5 an out-of-range score is listed', /score 7 is not a whole number from 1 to 5/.test(joined.left_out.find((x) => x.task === 'big')?.why), true);
t('AC5 a left-out sheet counts for no arm', Object.values(joined.arms).some((a) => a.scores.some((x) => x.task === 'gap' || x.task === 'big')), false);
t('AC5 and the join says so', /left out gap: letter . has no score/.test(r.stdout) && /alpha: 2 score\(s\)/.test(r.stdout), true);
t('AC6 an arm with no change is recorded as such', JSON.stringify(joined.no_change.filter((x) => x.task === 'one').map((x) => x.arm).sort()), '["bravo","c"]');

// The join's own checks on the scores file.
const k = { tasks: { x: { A: { arm: 'p', change: true }, B: { arm: 'q', change: false } } } };
t('a score for a letter with no change is listed', joinScores(k, 'x,A,3\nx,B,2\n').left_out[0].why, 'letter B has no change to score');
t('a letter scored twice is listed', joinScores(k, 'x,A,3\nx,A,4\n').left_out[0].why, 'letter A is scored twice');
t('a task not in the export is listed', joinScores(k, 'x,A,3\ny,A,4\n').left_out[0].why, 'task y is not in the export');
t('a score of 3.5 is out of range', /3\.5 is not/.test(joinScores(k, 'x,A,3.5\n').left_out[0].why), true);
t('a clean sheet counts', JSON.stringify(joinScores(k, 'task,letter,score\r\nx,A, 4 \r\n').arms.p), '{"scores":[{"task":"x","score":4}]}');
const proto = { tasks: { x: { A: { arm: 'constructor', change: true } } } };
t('an arm named like an object property joins', JSON.stringify(joinScores(proto, 'x,A,4\n').arms.constructor), '{"scores":[{"task":"x","score":4}]}');
t('a task named like an object property is not in the export', joinScores(proto, 'toString,A,4\n').left_out[0].why, 'task toString is not in the export');

// judge scores each sheet with codex, here a stub on PATH that logs every call it gets.
const stubDir = join(dir, 'stub-bin');
mkdirSync(stubDir, { recursive: true });
writeFileSync(join(stubDir, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }
if (a[0] === 'mcp' && a[1] === 'list') { console.log('[]'); process.exit(0); }
const at = (f) => a[a.indexOf(f) + 1];
console.error('provider: openai');
console.error('model: ' + at('-m'));
const prompt = a[a.length - 1];
const cd = at('--cd');
const files = fs.readdirSync(cd);
const skills = fs.existsSync(process.env.HOME + '/.agents') || fs.existsSync(process.env.CODEX_HOME + '/AGENTS.md');
const auth = fs.existsSync(process.env.CODEX_HOME + '/auth.json');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ skills, auth, home: process.env.HOME, sandbox: at('--sandbox'), cd, files, sheet: files.includes('sheet.md') ? fs.readFileSync(cd + '/sheet.md', 'utf8') : null, prompt }) + '\\n');
if (prompt.includes('CODEX_OK')) {
  if (process.env.STUB_MODE === 'signed-out') { process.stderr.write('Not logged in\\n'); process.exit(1); }
  fs.writeFileSync(at('--output-last-message'), 'CODEX_OK\\n'); process.exit(0);
}
const task = prompt.match(/for task (.+)\\.\\n/)[1];
const letters = prompt.match(/the letters ([A-Z, ]+)\\./)[1].split(', ');
const calls = fs.readFileSync(process.env.STUB_LOG, 'utf8').trim().split('\\n').filter((l) => JSON.parse(l).prompt.includes('for task ' + task + '.')).length;
const bad = (process.env.STUB_BAD || '').split(',').includes(task) || ((process.env.STUB_BAD_ONCE || '').split(',').includes(task) && calls === 1);
fs.writeFileSync(at('--output-last-message'), bad ? 'Change A looks best.\\n' : '\\u0060\\u0060\\u0060csv\\ntask,letter,score\\n' + letters.map((l, i) => task + ',' + l + ',' + (i + 2)).join('\\n') + '\\n\\u0060\\u0060\\u0060\\n');
`, { mode: 0o755 });
const judged = benchOut('judge', [{ id: 'j1' }, { id: 'j2' }, { id: 'j3', only: 'alpha' }, { id: 'j4' }]);
// The person's home and Codex login, with skills and instructions no judge may see.
const home = join(dir, 'home');
const codexHome = join(home, '.codex');
for (const d of [codexHome, join(home, '.agents', 'skills', 'mine')]) mkdirSync(d, { recursive: true });
writeFileSync(join(codexHome, 'AGENTS.md'), '{}');
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
writeFileSync(join(codexHome, 'config.toml'), 'model = "gpt-6.1-sol"\n');
writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol' }] }));
// A session's own model settings would have the launch guard hold the judge, so none reaches it.
const plainEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|OPENAI_|CODEX_)/.test(k)));
const judgeRun = (dest, env, ...more) => {
  const log = join(dir, `${dest}.log`);
  writeFileSync(log, '');
  const res = spawnSync(process.execPath, [SCRIPT, 'judge', '--tasks', judged.set, '--dest', join(judged.out, dest), ...more],
    { cwd: dir, encoding: 'utf8', env: { ...plainEnv, HOME: home, CODEX_HOME: codexHome, DESK_USAGE_DIR: join(dir, 'usage'), PATH: `${stubDir}:${dirname(process.execPath)}:${process.env.PATH}`, STUB_LOG: log, ...env } });
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ...res, calls };
};
const exportTo = (dest) => { run('export', '--tasks', judged.set, '--dest', join(judged.out, dest)); return join(judged.out, dest); };

const ok = exportTo('ok');
const okBefore = readFileSync(join(ok, 'scores.csv'), 'utf8');
r = judgeRun('ok', { STUB_BAD_ONCE: 'j2', STUB_BAD: 'j4' });
const okRows = readFileSync(join(ok, 'scores.csv'), 'utf8').trim().split('\n');
const sheetCalls = r.calls.filter((c) => !c.prompt.includes('CODEX_OK'));
t('DS-1226 AC1 every call is codex exec --sandbox read-only', r.calls.every((c) => c.sandbox === 'read-only'), true);
t('DS-1558 the judge sees none of the person\'s skills or instructions, and its login', r.calls.every((c) => !c.skills && c.auth), true);
t('DS-1558 in a home that is gone afterwards', r.calls.every((c) => c.home !== home && !existsSync(c.home)), true);
t('DS-1226 AC1 each sheet is its own session, in its own folder', new Set(sheetCalls.map((c) => c.cd)).size, sheetCalls.length);
t('DS-1226 AC1 a session is given only its sheet, never key.json', sheetCalls.every((c) => c.files.join() === 'sheet.md'), true);
t('DS-1226 AC1 the sheet it is given is the exported one', sheetCalls.find((c) => c.prompt.includes('task j1.'))?.sheet, sheetOf({ blind: ok }, 'j1'));
t('DS-1226 AC1 the scores fill the existing rows', okRows.length === okBefore.trim().split('\n').length && okRows[0] === 'task,letter,score', true);
const jk = keyOf({ blind: ok });
const j1Letters = Object.keys(jk.tasks.j1).sort();
t('DS-1226 AC1 a sheet\'s scores land on its rows', okRows.filter((l) => l.startsWith('j1,')).sort().join('|'), j1Letters.map((l, i) => `j1,${l},${i + 2}`).join('|'));
t('DS-1226 AC1 only the change made is asked for, "no change produced" takes no row', [okRows.filter((l) => l.startsWith('j3,')).length, /the letters [A-Z]\./.test(sheetCalls.find((c) => c.prompt.includes('task j3.'))?.prompt)].join(), '1,true');
t('DS-1226 AC2 a malformed reply is asked again once', sheetCalls.filter((c) => c.prompt.includes('task j2.')).length, 2);
t('DS-1226 AC2 and its second answer counts', okRows.filter((l) => l.startsWith('j2,')).every((l) => /,[2-4]$/.test(l)), true);
t('DS-1226 AC2 a sheet malformed twice is asked no third time', sheetCalls.filter((c) => c.prompt.includes('task j4.')).length, 2);
t('DS-1226 AC2 and its rows are left blank, never made up', okRows.filter((l) => l.startsWith('j4,')).every((l) => l.endsWith(',')), true);
t('DS-1226 AC2 and it is named in the output', /left blank j4: the reply was not one j4,<letter>,<score> line/.test(r.stdout) && r.status === 1, true);
const jj = JSON.parse(readFileSync(join(ok, 'judge.json'), 'utf8'));
t('DS-1226 AC4 judge.json names ChatGPT and the codex version', `${jj.judge} ${jj.tool} ${jj.version} ${jj.left_blank.map((b) => b.task)}`, 'ChatGPT codex 9.9.9 j4');
t('DS-1226 the judged scores join', run('join', '--tasks', judged.set, '--dest', ok).status, 0);

const signedOut = exportTo('signed-out');
const soBefore = readFileSync(join(signedOut, 'scores.csv'), 'utf8');
r = judgeRun('signed-out', { STUB_MODE: 'signed-out' });
t('DS-1226 AC3 not signed in exits non-zero, naming it', r.status === 3 && /codex is not signed in/.test(r.stderr), true);
t('DS-1226 AC3 and scores no sheet', [r.calls.length, readFileSync(join(signedOut, 'scores.csv'), 'utf8') === soBefore, existsSync(join(signedOut, 'judge.json'))].join(), '1,true,false');
const missing = exportTo('missing');
const missBefore = readFileSync(join(missing, 'scores.csv'), 'utf8');
const emptyBin = join(dir, 'empty-bin');
mkdirSync(emptyBin, { recursive: true });
r = spawnSync(process.execPath, [SCRIPT, 'judge', '--tasks', judged.set, '--dest', missing], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: emptyBin } });
t('DS-1226 AC3 codex not installed exits non-zero, naming it', r.status === 3 && /codex is not installed/.test(r.stderr), true);
t('DS-1226 AC3 and writes no scores', readFileSync(join(missing, 'scores.csv'), 'utf8') === missBefore && !existsSync(join(missing, 'judge.json')), true);
const malformed = exportTo('malformed');
const badCsv = readFileSync(join(malformed, 'scores.csv'), 'utf8').replace(/\n(j1,[A-Z]),\n/, '\n$1,,stray\n');
writeFileSync(join(malformed, 'scores.csv'), badCsv);
r = judgeRun('malformed', {});
t('DS-1226 a scores.csv line that is not task,letter,score is refused before any codex call', [r.status, /line \d+ of .*scores\.csv is not task,letter,score/.test(r.stderr), r.calls.length].join(), '2,true,0');
t('DS-1226 and the file is left as it was, never repaired', readFileSync(join(malformed, 'scores.csv'), 'utf8') === badCsv && badCsv.includes(',,stray') && !existsSync(join(malformed, 'judge.json')), true);

// A second judge, Claude, for the arms ChatGPT may not score: here a stub on PATH that scores every letter 5.
writeFileSync(join(stubDir, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('2.1.0 (Claude Code)'); process.exit(0); }
const at = (f) => a[a.indexOf(f) + 1];
const prompt = a[a.length - 1];
const cd = process.cwd();
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ cd, files: fs.readdirSync(cd), settings: a.includes('--settings') ? at('--settings') : null, sources: at('--setting-sources'), tools: at('--tools'), prompt }) + '\\n');
const modelUsage = { 'claude-opus-9-1': {} };
if (prompt.includes('CLAUDE_OK')) { console.log(JSON.stringify({ modelUsage, result: process.env.STUB_MODE === 'signed-out' ? 'Please run /login' : 'CLAUDE_OK' })); process.exit(0); }
const task = prompt.match(/for task (.+)\\.\\n/)[1];
const letters = prompt.match(/the letters ([A-Z, ]+)\\./)[1].split(', ');
console.log(JSON.stringify({ modelUsage, result: 'task,letter,score\\n' + letters.map((l) => task + ',' + l + ',5').join('\\n') }));
`, { mode: 0o755 });
const two = exportTo('two');
judgeRun('two', {});
const chatgptCsv = readFileSync(join(two, 'scores.csv'), 'utf8');
r = judgeRun('two', {}, '--judge', 'claude');
const claudeSheets = r.calls.filter((c) => !c.prompt.includes('CLAUDE_OK'));
t('DS-1836 AC3 --judge claude scores every sheet with claude', [r.status, /scored blind by Claude \(claude 2\.1\.0\): 4 sheet\(s\) scored, 0 left blank/.test(r.stdout), claudeSheets.length].join(), '0,true,4');
t('DS-1836 AC3 each of its sessions holds only its sheet, in a folder of its own', claudeSheets.every((c) => c.files.join() === 'sheet.md') && new Set(claudeSheets.map((c) => c.cd)).size === 4, true);
t('DS-1836 AC3 it reads with no settings but rules that deny the export folder, so the key', r.calls.every((c) => c.sources === '' && c.tools === 'Read,Grep,Glob' && JSON.parse(c.settings).permissions.deny.includes(`Read(/${two}/**)`)), true);
t('DS-1836 AC3 its scores go to their own file, and ChatGPT\'s stay as they were', [readFileSync(join(two, 'scores.csv'), 'utf8') === chatgptCsv, readFileSync(join(two, 'scores-claude.csv'), 'utf8').trim().split('\n').slice(1).every((l) => l.endsWith(',5'))].join(), 'true,true');
const cj = JSON.parse(readFileSync(join(two, 'judge-claude.json'), 'utf8'));
t('DS-1836 AC3 judge-claude.json names Claude and its version', `${cj.judge} ${cj.tool} ${cj.version} ${cj.scored.length}`, 'Claude claude 2.1.0 4');
// The key says which arm ran on Codex: only the join reads it.
const twoKey = keyOf({ blind: two });
for (const sheetKey of Object.values(twoKey.tasks)) for (const e of Object.values(sheetKey)) if (e.arm === 'bravo') e.model = 'gpt-6.1-sol';
writeFileSync(join(two, 'key.json'), JSON.stringify(twoKey));
r = run('join', '--tasks', judged.set, '--dest', two);
let twoJoined = JSON.parse(readFileSync(join(two, 'joined.json'), 'utf8'));
t('DS-1836 AC3 an arm on Codex takes Claude\'s scores', JSON.stringify(twoJoined.arms.bravo.scores.map((s) => [s.score, s.judge])), '[[5,"Claude"],[5,"Claude"],[5,"Claude"]]');
t('DS-1836 AC3 every other arm takes ChatGPT\'s', twoJoined.arms.alpha.scores.length === 4 && twoJoined.arms.alpha.scores.every((s) => s.judge === 'ChatGPT' && s.score < 5) && !twoJoined.same_vendor, true);
rmSync(join(two, 'scores-claude.csv'));
r = run('join', '--tasks', judged.set, '--dest', two);
twoJoined = JSON.parse(readFileSync(join(two, 'joined.json'), 'utf8'));
t('DS-1836 AC3 with no second judge, a Codex arm\'s scores are listed as its own vendor\'s', [twoJoined.same_vendor.length, twoJoined.same_vendor.every((s) => s.arm === 'bravo'), /scored by its own vendor \(ChatGPT\): bravo\. Run bench-blind\.mjs judge --judge claude/.test(r.stdout)].join(), '3,true,true');
const soClaude = exportTo('claude-signed-out');
r = judgeRun('claude-signed-out', { STUB_MODE: 'signed-out' }, '--judge', 'claude');
t('DS-1836 a claude that cannot answer exits 3 and scores no sheet', [r.status, /claude is not signed in/.test(r.stderr), r.calls.length, existsSync(join(soClaude, 'scores-claude.csv'))].join(), '3,true,1,false');
r = judgeRun('two', {}, '--judge', 'kimi');
t('DS-1836 a judge that is neither is refused', [r.status, /--judge must be one of chatgpt, claude, not kimi/.test(r.stderr)].join(), '2,true');
const k2 = { tasks: { x: { A: { arm: 'p', model: 'claude-opus-5-5', change: true }, B: { arm: 'q', model: 'gpt-6.1-sol', change: true }, C: { arm: 'k', model: 'opencode-go/kimi-k3.1-pro', change: true } } } };
t('DS-1836 AC3 each letter\'s score is the judge\'s of another vendor', JSON.stringify(joinScores(k2, 'x,A,3\nx,B,4\nx,C,2\n', 'x,A,1\nx,B,2\nx,C,1\n').arms),
  '{"p":{"scores":[{"task":"x","score":3,"judge":"ChatGPT"}]},"q":{"scores":[{"task":"x","score":2,"judge":"Claude"}]},"k":{"scores":[{"task":"x","score":2,"judge":"ChatGPT"}]}}');
t('DS-1836 AC3 a Codex letter Claude left blank leaves the sheet out', joinScores(k2, 'x,A,3\nx,B,4\nx,C,2\n', 'x,A,1\nx,B,\nx,C,1\n').left_out[0].why, 'letter B has no score');

t('DS-1226 parseReply takes a fenced reply with a header', JSON.stringify([...parseReply('```\ntask,letter,score\nx,A,4\nx,B, 2\n```', 'x', ['A', 'B'])]), '[["A","4"],["B","2"]]');
t('DS-1226 parseReply refuses a missing letter', parseReply('x,A,4\n', 'x', ['A', 'B']), null);
t('DS-1226 parseReply refuses a letter not asked for', parseReply('x,A,4\nx,C,3\n', 'x', ['A']), null);
t('DS-1226 parseReply refuses another task', parseReply('y,A,4\n', 'x', ['A']), null);
t('DS-1226 parseReply refuses a score out of range', parseReply('x,A,6\n', 'x', ['A']), null);
t('DS-1226 parseReply refuses prose', parseReply('x,A,4\nA is best\n', 'x', ['A']), null);

t('no --tasks refuses', /--tasks is required/.test(run('export').stderr), true);
t('an unknown command refuses', run('score', '--tasks', 'x').status, 2);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench blind checks passed');
