// suite: bin main guard (every installed script runs its command through the install's symlinks)
// layer: L2
// covers: desk/bin/*.mjs desk/bin/desk-env.sh skills/*/bin/*.mjs
// install.sh links ~/.claude/desk/bin through current/ to releases/<commit>/bin. Node runs the real
// file, so import.meta.url is the real path while process.argv[1] keeps the linked one: a guard that
// compares them unresolved never fires, and the script exits 0 having printed nothing.
// Scratch directories only.
import { cpSync, readFileSync, readdirSync, readlinkSync, renameSync, mkdirSync, symlinkSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WORKER_TOOLS } from '../desk/bin/worker-tools.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Every script an install links: desk/bin and each skill's bin.
const scripts = [
  ...readdirSync(join(root, 'desk/bin')).filter((f) => f.endsWith('.mjs')).map((f) => `desk/bin/${f}`),
  ...readdirSync(join(root, 'skills')).flatMap((s) => (existsSync(join(root, 'skills', s, 'bin'))
    ? readdirSync(join(root, 'skills', s, 'bin')).filter((f) => f.endsWith('.mjs')).map((f) => `skills/${s}/bin/${f}`) : [])),
];
const guards = scripts.flatMap((f) => readFileSync(join(root, f), 'utf8').split('\n')
  .filter((l) => l.includes('process.argv[1]') && l.includes('import.meta.url')).map((l) => ({ f, l })));
t(`the main-module guards are found (${guards.length})`, guards.length >= 50, true);
const real = (side) => new RegExp(`\\b(realpathSync|real)\\(${side}\\)`);
// is-main.mjs's own comparison is run through the links below.
const SHARED = 'isMain(import.meta.url, process.argv[1])';
t('every guard compares real paths on both sides, or asks is-main.mjs',
  guards.filter(({ l }) => !l.includes(SHARED) && !(real('process\\.argv\\[1\\]').test(l) && real('fileURLToPath\\(import\\.meta\\.url\\)').test(l))).map(({ f }) => f), []);

// The install's layout: bin -> current/bin, current -> releases/<commit>, releases/<commit>/bin -> this checkout's.
const S = scratch('bin-guard-');
mkdirSync(join(S, 'releases/abc'), { recursive: true });
symlinkSync(join(root, 'desk/bin'), join(S, 'releases/abc/bin'));
symlinkSync('releases/abc', join(S, 'current'));
symlinkSync('current/bin', join(S, 'bin'));
const run = (args, env = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env } });

const LIST = WORKER_TOOLS.join(',');
let r = run([join(S, 'bin/worker-tools.mjs'), 'worker']);
t('worker-tools.mjs through the links prints the worker list', [r.status, r.stdout.trim()], [0, LIST]);
writeFileSync(join(S, 'asks.mjs'), `const { isMain } = await import(${JSON.stringify(join(root, 'desk/bin/is-main.mjs'))}); console.log(${SHARED});`);
symlinkSync('asks.mjs', join(S, 'linked.mjs'));
writeFileSync(join(S, 'imports.mjs'), "await import('./asks.mjs');");
t('is-main.mjs says yes to a script run by its path or a link to it, and no to one only imported', ['asks', 'linked', 'imports'].map((f) => run([join(S, `${f}.mjs`)]).stdout.trim()), ['true', 'true', 'false']);
r = run([join(S, 'bin/run-by.mjs'), 'offer'], { DESK_PLATFORM: 'win32' });
t('run-by.mjs offer through the links prints its answer', [r.status, JSON.parse(r.stdout || '{}').value], [0, 'session']);

// DS-1968: an install moves current/ to its own release while a script loads. Two releases hold real copies
// of what an install puts there; release a's is-main.mjs moves the link to b as it loads, then answers as the
// real one does.
const M = join(S, 'moved');
for (const x of ['a', 'b']) for (const d of ['bin', 'templates']) cpSync(join(root, 'desk', d), join(M, 'releases', x, d), { recursive: true });
renameSync(join(M, 'releases/a/bin/is-main.mjs'), join(M, 'releases/a/bin/is-main-kept.mjs'));
writeFileSync(join(M, 'releases/a/bin/is-main.mjs'), `import { renameSync, symlinkSync } from 'node:fs';
symlinkSync('releases/b', ${JSON.stringify(join(M, 'next'))}); renameSync(${JSON.stringify(join(M, 'next'))}, ${JSON.stringify(join(M, 'current'))});
export { isMain } from './is-main-kept.mjs';
`);
symlinkSync('current/bin', join(M, 'bin'));
const setLink = (x) => { rmSync(join(M, 'current'), { force: true }); symlinkSync(`releases/${x}`, join(M, 'current')); };
const said = (args) => { const o = run(args); return [o.status, (o.stdout + o.stderr).replace(/releases\/[ab]\//g, 'releases/x/')]; };
// Each prints its answer or its usage. They cover the forms a guard takes: a block, one statement, a
// condition beside the guard, a name used more than once, and a script in a folder of its own.
const SAMPLE = [['handoff.mjs'], ['fix-tries.mjs', '--verify'], ['worker-tools.mjs', 'worker'], ['desk-env.mjs', 'no-such-command'], ['harvest.mjs', '--check-done', 'x'],
  ['route-step.mjs'], ['run-by.mjs'], ['lfs.mjs'], ['desk-gh.mjs'], ['mirror/reads.mjs']];
for (const [f, ...args] of SAMPLE) {
  setLink('b');
  const still = said([join(M, 'bin', f), ...args]);
  setLink('a');
  const moved = said([join(M, 'bin', f), ...args]);
  t(`DS-1968 AC1 ${f} run while an install moves the link says what it says with no install`, [readlinkSync(join(M, 'current')), still[1].length > 0, moved[0] === still[0], moved[1] === still[1]], ['releases/b', true, true, true]);
  setLink('a');
  t(`DS-1968 AC2 ${f} imported while the link moves runs nothing`, [said(['--input-type=module', '-e', `await import(${JSON.stringify(join(M, 'bin', f))})`]), readlinkSync(join(M, 'current'))], [[0, ''], 'releases/b']);
}

const sh = (body, env = {}) => spawnSync('bash', ['-c', body], { encoding: 'utf8', env: { ...process.env, AUTOPILOT_DEFAULT_TOOLS: '', ...env } });
r = sh(`. "${S}/bin/desk-env.sh" && desk_tool_args worker && printf '%s|' "\${DESK_TOOL_ARGS[@]}"`);
t('desk_tool_args through the links passes the worker list', [r.status, r.stdout], [0, `--tools|${LIST}|`]);

// A tool list that comes back empty is refused, rather than launching a session with no tools at all.
const F = join(S, 'fake');
mkdirSync(F);
writeFileSync(join(F, 'desk-env.sh'), readFileSync(join(root, 'desk/bin/desk-env.sh')));
writeFileSync(join(F, 'worker-tools.mjs'), '');
r = sh(`. "${F}/desk-env.sh" && desk_tool_args worker`);
t('an empty list for worker is refused, and says why', [r.status !== 0, /empty/.test(r.stderr)], [true, true]);
r = sh(`. "${F}/desk-env.sh" && desk_tool_args none && printf '%s|' "\${DESK_TOOL_ARGS[@]}"`);
t('none still passes an empty list', [r.status, r.stdout], [0, '--tools||']);

// The prose facts registry imports desk-env.mjs and the queue's command list: importing it prints
// nothing and runs no script's command.
r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(join(root, 'desk/bin/prose-facts.mjs'))})`], { encoding: 'utf8', cwd: S });
t('importing prose-facts.mjs prints nothing and runs no main', [r.status, r.stdout, r.stderr], [0, '', '']);

rmSync(S, { recursive: true, force: true });
if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
