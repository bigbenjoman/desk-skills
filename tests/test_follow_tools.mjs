// suite: follow-step checker run (a checker started by startFollow, with a fake claude that sends its commands through the settings' own search hook)
// layer: L2
// covers: desk/bin/follow-steps.mjs desk/bin/follow-tools.mjs
// startFollow against a scratch state directory and a fake claude: it answers --version and the tool
// probe, then runs each command it is given past the settings' PreToolUse hook and Bash rules.
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { startFollow, readFollow, FOLLOW_RESULT_MARK } from '../desk/bin/follow-steps.mjs';
import { claudeTools } from '../desk/bin/follow-tools.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const T = scratch('desk-follow-tools-');
const ST = join(T, 'st'); const REPO = join(T, 'repo'); const CREDS = join(T, 'creds');
for (const d of [ST, REPO, CREDS]) mkdirSync(d, { recursive: true });
{
  // A fake claude: --version, the stream-json probe (FAKE_TOOLS), and a checker run that sends each of
  // FAKE_CMDS through the settings' own PreToolUse hook, as Claude Code does, then the session's Bash
  // rules (a command neither allows is refused, as under dontAsk), and runs what was allowed.
  const FAKE = join(T, 'fake-claude.cjs');
  writeFileSync(FAKE, `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }
if (a.includes('stream-json')) {
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ probe: true }) + '\\n');
  console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: JSON.parse(process.env.FAKE_TOOLS) }));
  setTimeout(() => {}, 30000); return;
}
const settings = JSON.parse(readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
const hook = settings.hooks.PreToolUse.find((h) => h.matcher === 'Bash').hooks[0].command;
const rules = settings.permissions.allow.map((r) => r.match(/^Bash\\((.*?)(:\\*)?\\)$/)).filter(Boolean);
const ran = [];
for (const command of JSON.parse(process.env.FAKE_CMDS)) {
  const h = spawnSync('sh', ['-c', hook], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: process.cwd() }), encoding: 'utf8' });
  const said = h.stdout.trim() ? JSON.parse(h.stdout).hookSpecificOutput.permissionDecision : null;
  const ruled = rules.some(([, p, any]) => command === p || (any && command.startsWith(p + ' ')));
  const decision = said === 'deny' ? 'deny' : said === 'allow' || ruled ? 'allow' : 'deny';
  const out = decision === 'allow' ? spawnSync('sh', ['-c', command], { encoding: 'utf8' }).stdout : '';
  ran.push({ command, decision, out });
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ command, decision, out }) + '\\n');
}
const read = ran[0];
const step = read.decision === 'allow' && /"ok":true/.test(read.out)
  ? { n: 0, result: 'pass', found: read.out.trim(), evidence: read.command.split(' ').pop() }
  : { n: 0, result: 'unchecked', found: 'found nothing', evidence: read.command.split(' ').pop(), tried: ran.map((r) => r.command + ': ' + (r.decision === 'allow' ? (r.out.trim() || 'no output') : 'refused')).join('; ') };
console.log(JSON.stringify({ type: 'result', total_cost_usd: 0, result: 'done\\n${FOLLOW_RESULT_MARK} ' + JSON.stringify({ steps: [step] }) }));
`);
  chmodSync(FAKE, 0o755);
  const LOG = join(T, 'fake.log');
  const STEP = { step: `read ${ST}/passes.jsonl for DS-1's ok line`, row: null };
  writeFileSync(join(ST, 'passes.jsonl'), '{"ticket":"DS-1","ok":true}\n');
  const run = (name, cmds, tools = ['Bash', 'Read']) => {
    writeFileSync(LOG, '');
    const state = join(T, `state-${name}`);
    const env = { ...process.env, FAKE_LOG: LOG, FAKE_TOOLS: j(tools), FAKE_CMDS: j(cmds) };
    const rec = startFollow({ state, slug: 'acme__x', repo: 'acme/x', bin: '/b', t: { key: 'DS-1', result: { pr: 7 } }, steps: [STEP], dirs: [ST], creds: CREDS, cwd: REPO, env, claude: FAKE });
    for (let i = 0; i < 200 && !(existsSync(rec.out) && readFileSync(rec.out, 'utf8').includes('"result"')); i++) spawnSync('sleep', ['0.05']);
    const log = readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { rec, state, log, read: readFollow(rec.out, rec.steps).results?.[0] };
  };
  const a = run('read', [`grep -n '"ok":true' ${ST}/passes.jsonl`, `touch ${ST}/written`, `cat ${ST}/passes.jsonl | tee ${ST}/copy`]);
  const ran = a.log.filter((x) => x.command);
  t('#1775 AC2 the setup asked the running claude for its tools before the checker ran', a.log[0]?.probe === true && ran.length === 3, true);
  t('#1775 AC4 the checker ran an allowed search (grep, which every runner has; CI has no rg) on the fixture state file, and the step passed',
    j([ran[0].decision, a.read.result, a.read.found]), j(['allow', 'pass', '1:{"ticket":"DS-1","ok":true}']));
  t('#1775 AC4 a write command is refused, alone (by the rules) or piped from a search (by the hook), and wrote nothing',
    j([ran[1].decision, ran[2].decision, existsSync(join(ST, 'written')), existsSync(join(ST, 'copy'))]), '["deny","deny",false,false]');
  t('#1775 AC2 with every tool there, no finding', a.rec.findings, undefined);
  t('#1775 AC2 the tool list is cached per claude version', j(JSON.parse(readFileSync(join(a.state, 'follow', 'tools.json'), 'utf8'))), j({ version: '9.9.9 (Claude Code)', tools: ['Bash', 'Read'] }));
  writeFileSync(LOG, '');
  t('#1775 AC2 a second checker on that version asks no probe', j([claudeTools({ state: a.state, claude: FAKE, env: { ...process.env, FAKE_LOG: LOG } }).tools, readFileSync(LOG, 'utf8')]), j([['Bash', 'Read'], '']));

  // AC3: a step naming a state file that a search finds nothing in is unchecked, listing the commands.
  writeFileSync(join(ST, 'empty.jsonl'), '');
  const b = run('empty', [`grep -n '"ok":true' ${ST}/empty.jsonl`, `wc -l ${ST}/empty.jsonl`], ['Bash']);
  t('#1775 AC3 a search that finds nothing records unchecked, with tried listing each command run',
    j([b.read.result, b.read.tried]), j(['unchecked', `grep -n '"ok":true' ${ST}/empty.jsonl: no output; wc -l ${ST}/empty.jsonl: 0 ${ST}/empty.jsonl`]));
  t('#1775 AC2 a tool the running claude lacks is a desk finding naming its Bash stand-in, logged under the state',
    j([b.rec.findings, readFileSync(join(b.state, 'follow', 'findings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).tool)]),
    j([['the follow-step checker was not granted Read: Claude Code 9.9.9 (Claude Code) has no tool by that name; Bash\'s cat, head and tail stand in for it'], ['Read']]));
  t('#1775 AC2 and its settings carry no Read rule', JSON.parse(readFileSync(join(b.state, 'follow', `${b.rec.id}.settings.json`), 'utf8')).permissions.allow.some((r) => r.startsWith('Read(')), false);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
