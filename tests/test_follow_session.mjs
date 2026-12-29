// suite: follow step desk session (the scratch folder and box a session's scripts run in, and a session started by startSession with a fake claude)
// layer: L2
// covers: desk/bin/follow-session.mjs desk/bin/follow-scratch.mjs desk/bin/credential-paths.mjs desk/bin/pass/follow-session.mjs
// The box is macOS's sandbox-exec, or bwrap on Linux, run for real against live files, a live process and a
// live server this suite makes under a throwaway directory. Where none can be applied those checks are
// skipped, by name.
import { FOLLOW_RESULT_MARK, followFound, harvestFollow } from '../desk/bin/follow-steps.mjs';
import { boxFault, boxHere, boxReads, bwrapArgs, clearScratch, makeScratch, psAllowed, scratchDir, sweepScratch } from '../desk/bin/follow-scratch.mjs';
import { sessionPrompt, sessionRunning, sessionSettings, sessionsOn, startSession } from '../desk/bin/follow-session.mjs';
import { clearSession } from '../desk/bin/pass/follow-session.mjs';
import { scratch } from './scratch.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const BIN = realpathSync(fileURLToPath(new URL('../desk/bin/', import.meta.url)));
const T = realpathSync(scratch('desk-follow-session-'));
const LIVE = join(T, 'live'), HOME = join(T, 'person'), CREDS = join(HOME, '.config', 'desk', 'repos', 'acme__x');
for (const d of [LIVE, CREDS]) mkdirSync(d, { recursive: true });
writeFileSync(join(LIVE, 'queue.json'), 'live\n');
writeFileSync(join(CREDS, 'config.md'), '# config\n');
writeFileSync(join(CREDS, 'jira-token'), 'SECRET\n');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = (f) => { for (let i = 0; i < 200 && !f(); i++) spawnSync('sleep', ['0.05']); return f(); };
const STEP = { step: 'stop a running worker and check the next pass resumes it', row: null, session: true };
const TICKET = { key: 'DS-1', result: { pr: 7 }, merged_at: '2026-11-20T11:00:00.000Z', follow_on: [STEP] };

t('AC8 sessions run only where §3 autopilot-workers is yes, on a computer with the sandbox',
  j([['yes', true], ['ask', true], ['no', true], ['yes', false]].map(([perm, here]) => sessionsOn(perm, () => here))), '[true,false,false,false]');
t('AC1 macOS has one, and Linux where bwrap is installed',
  j([boxHere('darwin', () => false), boxHere('linux', (c) => c === 'bwrap'), boxHere('linux', () => false), boxHere('win32', () => true)]), '[true,true,false,false]');

// ---- the folder --------------------------------------------------------------------------------------
{
  const state = join(T, 's1');
  const root = makeScratch({ state, id: 'DS-1-1', slug: 'acme__x', config: join(CREDS, 'config.md') });
  t('AC2 the scratch folder has a copy of the repo config, and no credential', j([readFileSync(join(root, 'home/.config/desk/repos/acme__x/config.md'), 'utf8'), existsSync(join(root, 'home/.config/desk/repos/acme__x/jira-token'))]), j(['# config\n', false]));
  makeScratch({ state, id: 'DS-2-2', slug: 'acme__x' });
  t('AC2 a folder no ticket\'s run names is cleared, and one that a run names is kept', j([sweepScratch(state, ['DS-1-1', undefined]), existsSync(scratchDir(state, 'DS-1-1')), existsSync(scratchDir(state, 'DS-2-2'))]), '[["DS-2-2"],true,false]');
  clearScratch(state, 'DS-1-1');
  t('AC2 a run\'s folder is gone once cleared', existsSync(root), false);
  clearScratch(state, '..');
  t('an id that is a path clears nothing', existsSync(state), true);
}
// ---- what the session is told and may do -------------------------------------------------------------
{
  const s = sessionSettings({ bin: '/b', root: '/s/follow-scratch/DS-1-1', dirs: ['/s'], creds: '/c' }).permissions;
  t('AC2 the only Bash commands are the boxed script and the read wrapper, and it writes only in its folder', j(s),
    j({ allow: ['Bash(node /b/follow-scratch.mjs:*)', 'Bash(node /b/follow-read.mjs:*)', 'Read(//s/follow-scratch/DS-1-1/**)', 'Read(//s/**)', 'Edit(//s/follow-scratch/DS-1-1/**)'],
      deny: ['WebFetch', 'WebSearch', 'Agent', 'Read(//c/**)'] }));
  const p = sessionPrompt({ slug: 'acme__x', repo: 'acme/x', t: TICKET, step: STEP, bin: '/b', root: '/r', dirs: ['/s'], main: '/m' });
  t('AC4 it is told to change nothing and answer live where a step needs live work', /touching one of those, change nothing and give the result `live`, with what it would touch/.test(p), true);
}

// ---- the box -----------------------------------------------------------------------------------------
const MAC = process.platform === 'darwin';
const box = boxHere() && (MAC ? spawnSync('sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'])
  : spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--unshare-net', '--unshare-ipc', '/usr/bin/true'])).status === 0;
// Sign-ins in the person's home folder: one desk knows of, one it does not; and the live checkout's env file.
const KNOWN = join(CREDS, 'jira-token'), UNKNOWN = join(HOME, '.some-tool-login'), DOTENV = join(LIVE, '.env.local');
writeFileSync(UNKNOWN, 'SECRET\n'); writeFileSync(DOTENV, 'SECRET\n'); mkdirSync(join(LIVE, '.git'));
const SECRETS = [KNOWN];
const reads = (root) => boxReads({ roots: [root, LIVE], secrets: SECRETS }, { home: HOME });
t('a sandbox that lets a write out, or a signal, or a sign-in be read, or that will not run is a fault', j(['wrote\nescaped\n', 'wrote\nsignalled\n', 'wrote\nread\n', '', 'wrote\n'].map((stdout) => boxFault(T, reads(T), { run: () => { if (stdout.includes('escaped')) writeFileSync(`${T}.probe`, ''); return { status: 0, stdout }; } })?.split(' ').slice(2, 5).join(' ') ?? null).concat(/would not run/.test(boxFault(T, reads(T), { run: () => ({ status: 71, stderr: 'no' }) })))),
  j(['let a write', 'let a signal', 'let a sign-in', 'refused a write', null, true]));
t('AC2 it never reads the whole home folder, whatever is on PATH', j(((r) => [r.home, r.reads.filter((d) => d === '/' || HOME.startsWith(`${d}/`) || d === HOME), r.reads.includes(LIVE)])(boxReads({ roots: ['/', HOME, LIVE] }, { home: HOME, path: `${T}:${HOME}:/` }))), j([HOME, [], true]));
t('AC2 its ps takes the forms desk\'s scripts use, and none that prints an environment',
  j([['-o', 'args=', '-p', '12'], ['-ww', '-axo', 'pid=,ppid=,args='], ['eww'], ['axeww', '-o', 'pid='], ['-E'], ['-axE'], ['-o', 'args=,env'], ['-p', '1', 'e'], ['-o']].map(psAllowed)), '[true,true,false,false,false,false,false,false,false]');
{
  // The arguments bwrap is given, whose effect only a Linux run shows.
  const root = join(T, 'r'); mkdirSync(root);
  const a = bwrapArgs(root, reads(root)), at = (...x) => a.findIndex((_, i) => x.every((v, n) => a[i + n] === v));
  t('AC2 on Linux the home folder is emptied, then the readable folders put back, the env files covered and the folder made writable last',
    j([at('--tmpfs', HOME) > at('--ro-bind', '/', '/'), at('--ro-bind', LIVE, LIVE) > at('--tmpfs', HOME), at('--ro-bind', '/dev/null', DOTENV) > at('--ro-bind', LIVE, LIVE), at('--bind', root, root) > at('--ro-bind', '/dev/null', DOTENV), ['--unshare-pid', '--unshare-net'].every((x) => a.includes(x))]), '[true,true,true,true,true]');
}
if (!box) console.log(`SKIP the real box: ${MAC ? 'sandbox-exec' : 'bwrap'} cannot be applied here`);
else {
  const state = join(T, 's2');
  const root = makeScratch({ state, id: 'DS-1-5', slug: 'acme__x' });
  t('AC2 the box holds here', boxFault(root, reads(root)), null);
  const env = { ...process.env, HOME, DESK_SCRATCH_ROOT: root, DESK_FOLLOW_ROOTS: j({ roots: [root, LIVE], creds: CREDS, secrets: SECRETS }), SOME_TOKEN: 'SECRET' };
  const inBox = (name, lines, ...args) => {
    const f = join(root, name); writeFileSync(f, lines.join('\n'));
    const r = spawnSync('node', [join(BIN, 'follow-scratch.mjs'), f, ...args], { env, encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const live = spawn('sleep', ['300'], { stdio: 'ignore' });
  const server = spawn(process.execPath, ['-e', 'require("net").createServer((s) => s.end("live")).listen(0, "127.0.0.1", function () { console.log(this.address().port); })'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const port = await new Promise((ok) => server.stdout.once('data', (d) => ok(String(d).trim())));
  try {
    const w = inBox('write.sh', ['echo mine > "$TMPDIR/own" && cat "$TMPDIR/own"', 'echo gone > "$1/queue.json"', 'rm "$1/queue.json"', 'ln "$1/queue.json" linked && echo gone > linked', 'cp "$1/queue.json" copy && cat copy', 'exit 3'], LIVE);
    t('AC2 a script writes in its folder and works on a copy of a live record, and its exit code is kept', j([w.code, w.out]), j([3, 'mine\nlive\n']));
    t('AC2 AC4 and changes no live record, by its path or through a link to it', readFileSync(join(LIVE, 'queue.json'), 'utf8'), 'live\n');
    const k = inBox('kill.sh', ['kill "$1" 2>/dev/null || echo refused', 'sleep 60 & kill $! && echo stopped-own', 'launchctl list >/dev/null 2>&1 || echo no-launchd'], String(live.pid));
    t('AC2 AC4 it stops a process it started, and no live one, nor reaches launchd', j([k.out, alive(live.pid)]), j(['refused\nstopped-own\nno-launchd\n', true]));
    const n = inBox('net.sh', [`${process.execPath} -e 'require("net").connect(+process.argv[1], "127.0.0.1").on("data", (d) => console.log(String(d))).on("error", (e) => console.log(e.code))' "$1"`], port);
    t('AC4 it cannot reach a live server on this computer', n.out, MAC ? 'EPERM\n' : 'ECONNREFUSED\n');
    const s = inBox('secret.sh', ['for f in "$@"; do cat "$f" 2>/dev/null || echo refused; done', 'ln -s "$2" link; cat link 2>/dev/null || echo refused', 'ln "$3" hard 2>/dev/null; cat hard 2>/dev/null || echo refused', 'echo "${SOME_TOKEN:-none} $HOME"', 'echo KEY=1 > .env && cat .env'], KNOWN, UNKNOWN, DOTENV);
    t('AC2 it reads no sign-in, known to desk or not, nor the checkout\'s env file, by path or link, and has a bare environment with its own home',
      j([s.out.includes('SECRET'), s.out.split('\n').slice(-3)]), j([false, [`none ${root}/home`, 'KEY=1', '']]));
    if (MAC) {
      t('it sees what runs, as desk\'s own scripts need to', inBox('ps.sh', ['ps -o args= -p "$1"'], String(live.pid)).out, 'sleep 300\n');
      // A process of the person's with a token in its environment: ps outside the box shows it, as does the call ps makes.
      const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { PATH: process.env.PATH, GH_TOKEN: 'SECRET-IN-ENV' }, stdio: 'ignore' });
      try {
        const RAW = 'my $m = pack("i3", 1, 49, $ARGV[0]); my $b = "\\0" x 1048576; my $l = pack("Q", 1048576); syscall(202, $m, 3, $b, $l, 0, 0); print $b =~ /SECRET-IN-ENV/ ? "read\\n" : "refused\\n";';
        writeFileSync(join(root, 'raw.pl'), RAW);
        const outside = [spawnSync('/bin/ps', ['eww', '-p', String(holder.pid)], { encoding: 'utf8' }).stdout.includes('SECRET-IN-ENV'), spawnSync('/usr/bin/perl', [join(root, 'raw.pl'), String(holder.pid)], { encoding: 'utf8' }).stdout];
        const inside = inBox('env.sh', ['ps eww -p "$1" 2>/dev/null || echo refused', '/bin/ps eww -p "$1" 2>/dev/null || echo refused', '/usr/bin/perl raw.pl "$1"'], String(holder.pid)).out;
        t('AC2 it cannot read another process\'s environment, by ps or by the call ps makes, which outside the box both show it', j([outside, inside]), j([[true, 'read\n'], 'refused\n'.repeat(3)]));
      } finally { holder.kill('SIGKILL'); }
    }
    inBox('leave.sh', [`${process.execPath} -e 'const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); console.log(c.pid); require("fs").writeFileSync("left", String(c.pid)); c.unref()'`]);
    t('AC2 what a script leaves running is stopped when it ends', alive(Number(readFileSync(join(root, 'left'), 'utf8'))), false);
    t('a script outside the folder is refused', spawnSync('node', [join(BIN, 'follow-scratch.mjs'), join(LIVE, 'queue.json')], { env, encoding: 'utf8' }).status, 2);
  } finally { live.kill('SIGKILL'); server.kill('SIGKILL'); clearScratch(state, 'DS-1-5'); }
}

// ---- a session, started and read ----------------------------------------------------------------------
{
  // A fake claude that leaves a process of its own behind, waits for a file, then answers.
  const FAKE = join(T, 'fake-claude.cjs'), GO = join(T, 'go'), LEFT = join(T, 'left');
  writeFileSync(FAKE, `#!/usr/bin/env node
const fs = require('node:fs');
const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
c.unref();
fs.writeFileSync(process.env.LEFT, String(c.pid));
const wait = setInterval(() => {
  if (!fs.existsSync(process.env.GO)) return;
  clearInterval(wait);
  console.log(JSON.stringify({ type: 'result', total_cost_usd: 0.2, result: fs.readFileSync(process.env.GO, 'utf8') }));
}, 20);
`);
  chmodSync(FAKE, 0o755);
  const state = join(T, 's3');
  const start = (more = {}) => startSession({ state, repoState: state, slug: 'acme__x', repo: 'acme/x', bin: BIN, t: TICKET, step: STEP, dirs: [LIVE], creds: CREDS, config: join(CREDS, 'config.md'), main: LIVE,
    env: { ...process.env, GO, LEFT }, claude: FAKE, fault: () => null, ...more });
  const refused = start({ fault: () => 'its sandbox let a write out', now: new Date(5) });
  t('AC2 no session starts where the box does not hold, and no folder is left', j([refused, existsSync(scratchDir(state, 'DS-1-5')), sessionRunning(state)]), j([{ wait: 'its sandbox let a write out' }, false, null]));
  const run = start();
  t('AC1 a session starts for the one step, its run marked as one', j([run.session, run.steps, sessionRunning(state)?.key]), j([true, [{ step: STEP.step }], 'DS-1']));
  t('AC6 no second one starts in the repo while it runs, for any batch', j(start({ state: join(T, 's4'), t: { ...TICKET, key: 'DS-2' } })), j({ wait: 'one is running for DS-1' }));
  until(() => existsSync(LEFT) && readFileSync(LEFT, 'utf8'));
  writeFileSync(GO, `${FOLLOW_RESULT_MARK} ${j({ steps: [{ n: 0, result: 'pass', found: 'the worker came back in 4 s', evidence: 'bash stop.sh: resumed' }] })}`);
  until(() => !sessionRunning(state));
  t('AC6 once it has ended the repo has none running', sessionRunning(state), null);
  const left = Number(readFileSync(LEFT, 'utf8'));
  t('AC2 the pass stops what the session left running, says so and removes its folder', j([clearSession(state, 'DS-1', run), alive(left), existsSync(scratchDir(state, run.id))]),
    j([['DS-1 follow steps: its desk session left 1 process(es) running, 1 stopped'], false, false]));
  t('a checker\'s run has no folder to clear', j(clearSession(state, 'DS-1', { id: 'DS-1-9' })), '[]');
  const got = harvestFollow(run, { t: TICKET, queue: join(state, 'queue.json') });
  t('AC3 its verdict is recorded with what was seen, as a checker\'s is', j(followFound(TICKET, got.results, { at: 'x', cost: got.cost })),
    j([{ step: STEP.step, session: true, result: 'pass', found: 'the worker came back in 4 s', evidence: 'bash stop.sh: resumed', at: 'x', pr: 7, cost: 0.2 }]));
}
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
