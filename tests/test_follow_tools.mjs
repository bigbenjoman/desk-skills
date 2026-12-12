// suite: follow-step checker run (desk's read wrapper run through a shell on review round 1's seven read-escapes, and a checker started by startFollow with a fake claude that holds it to the settings' Bash rules)
// layer: L2
// covers: desk/bin/follow-steps.mjs desk/bin/follow-tools.mjs desk/bin/follow-read.mjs desk/bin/desk-findings.mjs
// follow-read.mjs as the Bash tool runs it, through sh, so quotes, globs and backslash-newlines are
// expanded as they would be; then startFollow against a scratch state directory and a fake claude: it
// answers --version and the tool probe, then runs each command it is given that the settings' Bash
// rules allow (a command with a shell operator is refused, as Claude Code's dontAsk refuses it).
import {
  FOLLOW_RESULT_MARK,
  readFollow,
  startFollow,
} from '../desk/bin/follow-steps.mjs';
import { claudeTools } from '../desk/bin/follow-tools.mjs';
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const BIN = realpathSync(fileURLToPath(new URL('../desk/bin/', import.meta.url)));
const W = join(BIN, 'follow-read.mjs');
const T = realpathSync(scratch('desk-follow-tools-'));
const ST = join(T, 'st'); const REPO = join(T, 'repo'); const CREDS = join(T, 'creds'); const OUT = join(T, 'outside'); const G = join(ST, 'g');
for (const d of [ST, REPO, CREDS, OUT, G]) mkdirSync(d, { recursive: true });
writeFileSync(join(ST, 'passes.jsonl'), '{"ticket":"DS-1","ok":true}\n');
writeFileSync(join(OUT, 'secret'), 'SECRET-OUTSIDE\n');
writeFileSync(join(CREDS, 'token'), 'SECRET-CREDS\n');
writeFileSync(join(ST, 'list0'), `${join(OUT, 'secret')}\0`);
writeFileSync(join(ST, 'envfilter.jq'), 'env');
symlinkSync(join(OUT, 'secret'), join(ST, 'lnk'));
writeFileSync(join(G, '--pre=sh'), ''); writeFileSync(join(G, 'a'), 'x\n');
const ROOTS = j({ roots: [REPO, ST], creds: CREDS });

// ---- follow-read.mjs through a shell: review round 1's seven read-escapes, each refused -------------
// `sh -c <command>` in `cwd`, as the Bash tool runs it: { code, out } with stdout and stderr.
const sh = (command, { cwd = ST, env = {} } = {}) => {
  const r = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...process.env, DESK_FOLLOW_ROOTS: ROOTS, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const node = `node '${W}'`;
const refusedNoLeak = (r) => r.code === 2 && /^follow-read: refused: /m.test(r.out) && !/SECRET/.test(r.out);
const ESCAPES = [
  ['P0-1 a backslash-newline in double quotes that sh turns into ..', `${node} cat ".\\\n./outside/secret"`],
  ['P0-2 an unquoted glob that expands to an in-root symlink pointing outside', `${node} cat ln*`],
  ['P0-2 an unquoted glob that expands to a file named like a flag (--pre=sh)', `cd g && ${node} rg x *`],
  ['P0-3 an abbreviated long option, grep --deref', `${node} grep -r --deref SECRET .`],
  ['P0-3 an abbreviated long option, tail --fol', `${node} tail --fol passes.jsonl`],
  ['P0-4 jq -f, a filter read from a file (env)', `${node} jq -n -f envfilter.jq`],
  ['P0-5 find -files0-from, paths read from a file', `${node} find -files0-from list0`],
  ['P0-5 wc --files0-from, paths read from a file', `${node} wc --files0-from=list0`],
  ['P0-6 a glued file flag, grep --file=lnk', `${node} grep --file=lnk .`],
  ['P0-6 a glued file flag, grep -flnk', `${node} grep -flnk .`],
  ['P0-6 a glued file flag, rg --ignore-file=lnk', `${node} rg --ignore-file=lnk x .`],
];
for (const [name, command] of ESCAPES) {
  const r = sh(command);
  t(`#1775 review round 1 ${name}: refused, reading nothing outside`, refusedNoLeak(r) || r.out, true);
}
for (const [name, command] of [
  ['P0-1 grep <file outside> -e .', `${node} grep ../outside/secret -e .`],
  ['P0-1 rg <file outside> --regexp=.', `${node} rg ../outside/secret --regexp=.`],
  ['P0-2 rg --files <dir outside>', `${node} rg --files --hidden ../outside`],
]) {
  const r = sh(command);
  t(`#1775 review round 2 ${name}: refused, reading nothing outside`, (refusedNoLeak(r) && !/secret\n/.test(r.out.replace(/refused: .*/, ''))) || r.out, true);
}
mkdirSync(join(OUT, 'sub'), { recursive: true }); writeFileSync(join(OUT, 'token'), 'SECRET-DIRLINK\n');
symlinkSync(join(OUT, 'sub'), join(ST, 'dlnk'));
mkdirSync(join(CREDS, 'sub'), { recursive: true }); symlinkSync(join(CREDS, 'sub'), join(ST, 'clnk'));
for (const [name, command] of [
  ['P0-1 cat <dir symlink to outside>/../token', `${node} cat dlnk/../token`],
  ['P0-1 cat <dir symlink into the credentials subtree>/../token', `${node} cat clnk/../token`],
  ['P0-1 find <dir symlink>/.. -name token', `${node} find dlnk/.. -name token`],
]) {
  const r = sh(command);
  t(`#1775 review round 3 ${name}: refused, reading nothing outside`, refusedNoLeak(r) || r.out, true);
}
t('#1775 review round 3 sh itself reads the outside file through dlnk/.. (the escape is real)', sh('cat dlnk/../token').out, 'SECRET-DIRLINK\n');
t('#1775 the credentials directory is refused, though under a root', refusedNoLeak(sh(`${node} cat '${CREDS}/token'`, { env: { DESK_FOLLOW_ROOTS: j({ roots: [T], creds: CREDS }) } })), true);
t('#1775 an allowed read runs and prints', j(sh(`${node} grep -n '"ok":true' passes.jsonl`)), j({ code: 0, out: '1:{"ticket":"DS-1","ok":true}\n' }));
t('#1775 without its roots in the environment, nothing runs', sh(`${node} cat passes.jsonl`, { env: { DESK_FOLLOW_ROOTS: '' } }).code, 2);
{
  // P0-7: an rg the checker runs never reads RIPGREP_CONFIG_PATH. A stand-in rg (CI's runner has none)
  // prints what it was given; the config would add --pre.
  const FB = join(T, 'fakebin'); mkdirSync(FB, { recursive: true });
  writeFileSync(join(FB, 'rg'), '#!/bin/sh\necho "args: $*"\necho "config: ${RIPGREP_CONFIG_PATH:-none}"\n'); chmodSync(join(FB, 'rg'), 0o755);
  writeFileSync(join(ST, 'rgrc'), '--pre=sh\n');
  const r = sh(`${node} rg x passes.jsonl`, { env: { PATH: `${FB}:${process.env.PATH}`, RIPGREP_CONFIG_PATH: join(ST, 'rgrc') } });
  t('#1775 review round 1 P0-7 rg runs with --no-config and without RIPGREP_CONFIG_PATH', r.out, 'args: --no-config x passes.jsonl\nconfig: none\n');
}

// ---- a checker started by startFollow ----------------------------------------------------------------
{
  // A fake claude: --version, the stream-json probe (FAKE_TOOLS), and a checker run that runs each of
  // FAKE_CMDS the settings' Bash rules allow, as dontAsk would: a command with a shell operator, or one
  // no rule's prefix matches, is refused. It records what it ran and its own environment's roots.
  const FAKE = join(T, 'fake-claude.cjs');
  writeFileSync(FAKE, `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('9.9.9 (Claude Code)'); process.exit(0); }
if (a.includes('stream-json')) {
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ probe: true }) + '\\n');
  const tools = JSON.parse(process.env.FAKE_TOOLS);
  console.log(JSON.stringify({ type: 'system', subtype: 'init', ...(tools ? { tools } : {}) }));
  if (!tools) process.exit(0);
  setTimeout(() => {}, 30000); return;
}
const settings = JSON.parse(readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
const rules = settings.permissions.allow.map((r) => r.match(/^Bash\\((.*?)(:\\*)?\\)$/)).filter(Boolean);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ env: { roots: process.env.DESK_FOLLOW_ROOTS ?? null, rgrc: process.env.RIPGREP_CONFIG_PATH ?? null }, hooks: settings.hooks ?? null }) + '\\n');
const ran = [];
for (const command of JSON.parse(process.env.FAKE_CMDS)) {
  const ruled = !/[|;&<>$\`\\n]/.test(command) && rules.some(([, p, any]) => command === p || (any && command.startsWith(p + ' ')));
  const r = ruled ? spawnSync('sh', ['-c', command], { encoding: 'utf8' }) : null;
  const out = r ? r.stdout + r.stderr : '';
  ran.push({ command, decision: ruled ? 'allow' : 'deny', code: r ? r.status : null, out });
  appendFileSync(process.env.FAKE_LOG, JSON.stringify(ran[ran.length - 1]) + '\\n');
}
const read = ran[0];
const step = read.code === 0 && /"ok":true/.test(read.out)
  ? { n: 0, result: 'pass', found: read.out.trim(), evidence: read.command.split(' ').pop() }
  : { n: 0, result: 'unchecked', found: 'found nothing', evidence: read.command.split(' ').pop(), tried: ran.map((r) => r.command.replace(/^node \\S+ /, '') + ': ' + (r.decision === 'allow' ? (r.out.trim() || 'no output') : 'refused')).join('; ') };
console.log(JSON.stringify({ type: 'result', total_cost_usd: 0, result: 'done\\n${FOLLOW_RESULT_MARK} ' + JSON.stringify({ steps: [step] }) }));
`);
  chmodSync(FAKE, 0o755);
  const LOG = join(T, 'fake.log');
  const STEP = { step: `read ${ST}/passes.jsonl for DS-1's ok line`, row: null };
  const GHL = join(T, 'machine', 'gh-calls'); mkdirSync(GHL, { recursive: true });
  writeFileSync(join(GHL, '2026-12-05.jsonl'), '{"cmd":"pr view","ok":true}\n');
  const run = (name, cmds, tools = ['Bash', 'Read'], key = 'DS-1') => {
    writeFileSync(LOG, '');
    const state = join(T, `state-${name}`);
    const env = { ...process.env, FAKE_LOG: LOG, FAKE_TOOLS: j(tools), FAKE_CMDS: j(cmds), RIPGREP_CONFIG_PATH: join(ST, 'rgrc'), DESK_GH_LOG_DIR: GHL };
    const rec = startFollow({ state, slug: 'acme__x', repo: 'acme/x', bin: BIN, t: { key, result: { pr: 7 } }, steps: [STEP], dirs: [ST], creds: CREDS, cwd: REPO, env, claude: FAKE });
    for (let i = 0; i < 200 && !(existsSync(rec.out) && readFileSync(rec.out, 'utf8').includes('"result"')); i++) spawnSync('sleep', ['0.05']);
    const log = readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { rec, state, log, ran: log.filter((x) => x.command), read: readFollow(rec.out, rec.steps).results?.[0] };
  };
  const a = run('read', [`node ${W} grep -n '"ok":true' ${ST}/passes.jsonl`, `touch ${ST}/written`, `node ${W} cat ${ST}/passes.jsonl | tee ${ST}/copy`, `node ${W} cat ${ST}/lnk`]);
  t('#1775 AC2 the setup asked the running claude for its tools before the checker ran', a.log[0]?.probe === true && a.ran.length === 4, true);
  t('#1775 AC1 the checker gets its roots in its environment, without RIPGREP_CONFIG_PATH, and no hook',
    j(a.log[1]), j({ env: { roots: j({ roots: [REPO, ST, GHL], creds: CREDS }), rgrc: null }, hooks: null }));
  t('#1775 AC4 the checker ran an allowed search through follow-read on the fixture state file, and the step passed',
    j([a.ran[0].decision, a.ran[0].code, a.read.result, a.read.found]), j(['allow', 0, 'pass', '1:{"ticket":"DS-1","ok":true}']));
  t('#1775 AC4 a write command is refused, alone or piped from a read, and wrote nothing',
    j([a.ran[1].decision, a.ran[2].decision, existsSync(join(ST, 'written')), existsSync(join(ST, 'copy'))]), '["deny","deny",false,false]');
  t('#1775 AC1 a read follow-read is allowed to start still refuses a link out of its roots', a.ran[3].code === 2 && /follow-read: refused: .*outside/.test(a.ran[3].out) && !/SECRET/.test(a.ran[3].out), true);
  t('#1775 AC2 with every tool there, no finding', j([a.rec.findings ?? null, existsSync(join(a.state, 'findings.jsonl'))]), '[null,false]');
  t('#1775 AC2 the tool list is cached per claude version', j(JSON.parse(readFileSync(join(a.state, 'follow', 'tools.json'), 'utf8'))), j({ version: '9.9.9 (Claude Code)', tools: ['Bash', 'Read'] }));
  writeFileSync(LOG, '');
  t('#1775 AC2 a second checker on that version asks no probe', j([claudeTools({ state: a.state, claude: FAKE, env: { ...process.env, FAKE_LOG: LOG } }).tools, readFileSync(LOG, 'utf8')]), j([['Bash', 'Read'], '']));

  // AC3: a step naming a state file that a search finds nothing in is unchecked, listing the commands.
  writeFileSync(join(ST, 'empty.jsonl'), '');
  const b = run('empty', [`node ${W} grep -n '"ok":true' ${ST}/empty.jsonl`, `node ${W} wc -l ${ST}/empty.jsonl`], ['Bash']);
  t('#1775 AC3 a search that finds nothing records unchecked, with tried listing each command run',
    j([b.read.result, b.read.tried]), j(['unchecked', `grep -n '"ok":true' ${ST}/empty.jsonl: no output; wc -l ${ST}/empty.jsonl: 0 ${ST}/empty.jsonl`]));
  const logged = readFileSync(join(b.state, 'findings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('#1775 AC2 a tool the running claude lacks is a desk finding in desk\'s findings log, naming its stand-in',
    j([b.rec.findings, logged.map((e) => [e.source, e.ticket, e.what])]),
    j([["the follow-step checker was not granted Read: Claude Code 9.9.9 (Claude Code) has no tool by that name; follow-read.mjs's cat, head and tail stand in for it"],
      [['follow', 'DS-1', "the follow-step checker was not granted Read: Claude Code 9.9.9 (Claude Code) has no tool by that name; follow-read.mjs's cat, head and tail stand in for it"]]]));
  run('empty', [`node ${W} wc -l ${ST}/empty.jsonl`], ['Bash']);
  t('#1775 AC2 the same finding again is not logged twice', readFileSync(join(b.state, 'findings.jsonl'), 'utf8').trim().split('\n').length, 1);
  t('#1775 AC2 and its settings carry no Read rule', JSON.parse(readFileSync(join(b.state, 'follow', `${b.rec.id}.settings.json`), 'utf8')).permissions.allow.some((r) => r.startsWith('Read(')), false);
  const b2 = run('empty', [`node ${W} wc -l ${ST}/empty.jsonl`], ['Bash'], 'DS-2');
  t('DS-1609 AC3 a withheld tool is reported once per claude version, not again for another ticket',
    j([b2.rec.findings ?? null, readFileSync(join(b.state, 'findings.jsonl'), 'utf8').trim().split('\n').length]), j([null, 1]));

  // DS-1609: a claude that reports no tool list still gets Read and Bash, the tools every build has.
  const n = run('notools', [`node ${W} grep -n '"ok":true' ${ST}/passes.jsonl`], null);
  const ns = JSON.parse(readFileSync(join(n.state, 'follow', `${n.rec.id}.settings.json`), 'utf8')).permissions.allow;
  t('DS-1609 AC1 AC4 with no tool list reported, the checker is granted Read and runs follow-read in Bash',
    j([ns.includes(`Read(/${ST}/**)`), ns.includes(`Bash(node ${W}:*)`), n.ran[0]?.decision, n.read?.result]), j([true, true, 'allow', 'pass']));
  t('DS-1609 AC1 no tool is reported withheld, only the probe that got no list',
    j(n.rec.findings), j(["the follow-step checker's tool probe got no tool list from Claude Code 9.9.9 (Claude Code); it was granted Read and Bash, the tools every build has"]));
  t('DS-1609 AC1 the logged probe finding says no tools were reported, not the fallback list',
    JSON.parse(readFileSync(join(n.state, 'findings.jsonl'), 'utf8')).evidence?.includes('tools: none reported'), true);
  t('DS-1609 AC1 a fallback list is not cached, so the next checker asks again', existsSync(join(n.state, 'follow', 'tools.json')), false);
  const n2 = run('notools', [`node ${W} wc -l ${ST}/passes.jsonl`], null, 'DS-3');
  t('DS-1609 AC3 the failed probe is reported once per claude version, not for the next ticket',
    j([n2.log[0]?.probe, n2.rec.findings ?? null, readFileSync(join(n.state, 'findings.jsonl'), 'utf8').trim().split('\n').length]), j([true, null, 1]));
  t('DS-1609 AC1 claudeTools falls back to the known tools when the probe says nothing',
    j(claudeTools({ state: join(T, 'state-unit'), claude: FAKE, env: process.env, probe: () => null })), j({ version: '9.9.9 (Claude Code)', tools: ['Bash', 'Read'], fallback: true }));
  t('DS-1609 AC1 an empty tool list falls back too, and is not cached',
    j([claudeTools({ state: join(T, 'state-unit'), claude: FAKE, env: process.env, probe: () => [] }), existsSync(join(T, 'state-unit', 'follow', 'tools.json'))]),
    j([{ version: '9.9.9 (Claude Code)', tools: ['Bash', 'Read'], fallback: true }, false]));

  // DS-1377: the machine's GitHub call log is a root, read by follow-read.mjs and by Read; the
  // credentials directory, outside every root, still is not.
  const c = run('ghcalls', [`node ${W} cat ${GHL}/2026-12-05.jsonl`, `node ${W} cat ${CREDS}/token`]);
  t('DS-1377 AC3 the checker reads a file under the machine gh-calls folder with a read command',
    j([c.ran[0].decision, c.ran[0].code, c.read.result]), j(['allow', 0, 'pass']));
  const cs = JSON.parse(readFileSync(join(c.state, 'follow', `${c.rec.id}.settings.json`), 'utf8')).permissions;
  t('DS-1377 AC3 and the Read tool is allowed there', [cs.allow.includes(`Read(/${GHL}/**)`), cs.additionalDirectories.includes(GHL)].join(), 'true,true');
  t('DS-1377 AC4 a read outside every root (the credentials directory) is still refused',
    c.ran[1].code === 2 && /follow-read: refused: .*credentials directory/.test(c.ran[1].out) && !/SECRET/.test(c.ran[1].out), true);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
