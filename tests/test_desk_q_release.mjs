// suite: desk-q says when desk is installed at another release than the one it started on (issue-1918)
// layer: L2
// covers: desk/bin/desk-q.mjs desk/bin/desk-q-restart.mjs desk/bin/desk-q-run.mjs desk/bin/installed.mjs
// The real interactive() on injected input and output, loaded from a release folder of a throwaway desk
// home (relA: desk-q.mjs copied, so it knows its own folder, every other file linked). The installed
// release is then switched to relB as install.sh leaves it (`current` and installed.json), and back.
import { scratch } from './scratch.mjs';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const NOW = Date.now();
const T = realpathSync(scratch('desk-q-release-'));
// Fake claude and codex binaries, both signed in, for the Usage view's account check.
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\necho \'{"loggedIn": true}\'\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\necho "Logged in"\n', { mode: 0o755 });
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_SKILLS_DIR: join(T, 'skills'), DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'),
  DESK_PLATFORM: 'darwin', PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k.startsWith('AUTOPILOT_')) delete process.env[k];
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete process.env[k];
Object.assign(process.env, env);
process.env.NO_COLOR = '1';
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
mkdirSync(env.DESK_USAGE_DIR, { recursive: true });
// One Claude login coding, and two Codex logins: codexmain reviewing, alt listed and unused.
const PERSONAL = join(env.HOME, '.claude-logins', 'personal');
for (const d of [PERSONAL, join(env.HOME, '.codex'), join(env.HOME, '.codex-logins', 'alt')]) mkdirSync(d, { recursive: true });
writeFileSync(join(PERSONAL, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@example.test', planDisplayName: 'Ultra' } }));
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n'
  + '| `claude` | `personal` | `~/.claude-logins/personal` | `me@example.test` | `default` |\n'
  + '| `codex` | `codexmain` | `~/.codex` | `-` | `default` |\n| `codex` | `alt` | `~/.codex-logins/alt` | `-` | `unused` |\n');
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

// Releases as install.sh leaves them: relA live, relB installed later, relA2 a reinstall of relA's
// commit (a dirty tree) into a new folder.
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const H = env.DESK_HOME;
for (const [name, commit] of [['relA', A], ['relB', B], ['relA2', A]]) {
  const bin = join(H, 'releases', name, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const f of readdirSync(BIN)) {
    if (f === 'desk-q.mjs') copyFileSync(join(BIN, f), join(bin, f));
    else symlinkSync(join(BIN, f), join(bin, f));
  }
  writeFileSync(join(H, 'releases', name, 'release.json'), JSON.stringify({ commit, release: name }));
}
symlinkSync('current/bin', join(H, 'bin'));
const install = (name, commit) => {
  symlinkSync(join('releases', name), join(H, '.current.tmp'));
  renameSync(join(H, '.current.tmp'), join(H, 'current'));
  writeFileSync(join(H, 'installed.json'), JSON.stringify({ commit, release: name }));
};
install('relA', A);

// One repo with a batch, so Home has its summary lines and table.
const SLUG = 'acme__rho';
const QUEUE = join(H, 'repos', SLUG, 'queue.json');
const dir = join(T, 'repos', 'rho');
mkdirSync(dir, { recursive: true });
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${dir}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
mkdirSync(dirname(QUEUE), { recursive: true });
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: SLUG, concurrency: 2,
  tickets: { 'R-1': { key: 'R-1', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 3600000).toISOString() } } }));

const RELA = join(H, 'releases', 'relA', 'bin', 'desk-q.mjs');
const Q = await import(RELA);
const BANNER = `desk updated to bbbbbbb since this desk-q started: press R to restart`;

t('a desk-q loaded from relA started on relA', Q.startedRelease(), 'relA');
t('one run from a checkout has no release, so never reads as old', `${Q.startedRelease(BIN)} ${Q.newerRelease(Q.startedRelease(BIN))}`, 'null null');

const REFRESH = 40;
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode() {} });
const output = { buf: '', columns: 160, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const frames = () => output.buf.split('\x1b[H').length - 1;
const frameAt = (i) => (output.buf.split('\x1b[H')[i] ?? '').replace(ANSI, '').split('\r\n');
const last = () => frameAt(frames());
const said = { exit: [], restart: 0 };
const ui = Q.interactive({ input, output, exit: (c) => said.exit.push(c), restart: () => { said.restart++; }, opener() {}, refreshMs: REFRESH, probeMs: 600000, idleMs: 1e9,
  probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }) });
await sleep(REFRESH * 3);
t('on the installed release Home has no note', last().some((l) => l.includes('desk updated')), false);
input.write('r');
await sleep(20);
t('r while current restarts nothing and leaves the screen open', `${said.restart} ${said.exit.length}`, '0 0');
// Home's tab line and keys line: R leaves the view, its selection and its keys as they were.
const still = () => { const f = last(); return `${f[1]} | ${f.find((l) => l.startsWith('›')) ? 'selected' : 'none'} | ${f.at(-1)}`; };
const home = still();
input.write('R');
await sleep(REFRESH * 3);
t('DS-1421 AC4 R while current restarts nothing and leaves the screen open', `${said.restart} ${said.exit.length}`, '0 0');
t('DS-1421 AC4 and changes nothing else on it', still(), home);

// AC2: relB installed; the first frame drawn after it says so, under Home's summary lines.
const before = frames();
install('relB', B);
while (frames() <= before) await sleep(5);
const first = frameAt(before + 1);
const at = first.findIndex((l) => l.includes(BANNER));
t('AC1/AC2 the first refresh after the install shows the note', at >= 0, true);
t('AC1 in note style, tagged ▲ desk', at >= 0 && /^note +▲ desk +desk updated/.test(first[at].trim()), true);
const machine = first.findIndex((l) => l.includes('GiB free'));
const table = first.findIndex((l) => /^\s+REPO\s/.test(l));
t('AC1 under the summary lines, above the table', machine >= 0 && machine < at && at < table, true);

// A rollback to relA takes the note away again.
install('relA', A);
await sleep(REFRESH * 3);
t('back on relA the note is gone', last().some((l) => l.includes('desk updated')), false);

// A reinstall of the same commit into a new folder is still another release: its files may differ.
install('relA2', A);
await sleep(REFRESH * 3);
t('a same-commit reinstall into a new folder shows the note', last().some((l) => l.includes('desk updated to aaaaaaa since this desk-q started: press R to restart')), true);

// --plain from relA, with relB installed, says the same first.
install('relB', B);
const plain = execFileSync(process.execPath, [RELA, '--plain'], { env: process.env, encoding: 'utf8' }).split('\n');
t('AC1 --plain prints the note first', /^note +▲ desk +desk updated to bbbbbbb since this desk-q started: run desk-q again$/.test(plain[0].trim()), true);
const fresh = execFileSync(process.execPath, [join(H, 'releases', 'relB', 'bin', 'desk-q.mjs'), '--plain'], { env: process.env, encoding: 'utf8' });
t('a desk-q started on the installed release prints none', fresh.includes('desk updated'), false);

// DS-1429 AC3: installed relB has waited on macOS behind main past 12 hours: every screen's header says
// for how long, why and which shard, under the same tag; at 11 hours, or once another commit is installed, none.
const REL = join(env.HOME, '.desk-autopilot', 'maintenance', 'release.json');
mkdirSync(dirname(REL), { recursive: true });
const macWait = (hours, base = B) => writeFileSync(REL, JSON.stringify({ macos_wait: { base, head: 'c'.repeat(40), since: new Date(Date.now() - hours * 3600e3).toISOString(),
  fault: { run: '702', sha: 'd'.repeat(40), shards: [{ name: 'macOS shard 1/4', why: 'timed out at 40 min' }] } } }));
const WAIT = 'desk is 13h 0m behind main, installed at bbbbbbbbbbbb and waiting on macOS: the macOS lane failed: macOS shard 1/4 timed out at 40 min in run 702 on dddddddddddd. needs-you has it';
const plainOf = () => execFileSync(process.execPath, [join(H, 'releases', 'relB', 'bin', 'desk-q.mjs'), '--plain'], { env: process.env, encoding: 'utf8' }).split('\n');
macWait(13);
const waited = plainOf();
t('DS-1429 AC3 --plain says first how long desk has waited on macOS, why and which shard', waited[0].trim().replace(/\s+/g, ' '), `note ▲ desk ${WAIT}`);
macWait(11);
t('DS-1429 AC3 at 11 hours it says nothing yet', plainOf().some((l) => l.includes('waiting on macOS')), false);
macWait(13, A);
t('DS-1429 AC3 once another commit is installed, nothing', plainOf().some((l) => l.includes('waiting on macOS')), false);
macWait(13);
await sleep(REFRESH * 3);
t('DS-1429 AC3 the full screen shows it in its header, above the table', ((f) => { const at = f.findIndex((l) => l.includes('waiting on macOS')); const table = f.findIndex((l) => /^\s+REPO\s/.test(l)); return at >= 0 && at < table; })(last()), true);
rmSync(REL);

// On Usage, with relB waiting, r on a listed Codex row that does not review makes it the
// reviewer, and restarts nothing.
const until = async (pred) => { for (let i = 0; i < 500 && !pred(last()); i++) await sleep(20); return last(); };
const rule = (name) => (new RegExp(`^\\| \`codex\` \\| \`${name}\` \\|.*\\| \`([^\`]+)\` \\|$`, 'm').exec(readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8')) ?? [])[1];
await sleep(REFRESH * 3);
input.write('6');
let f = await until((x) => x.some((l) => / alt +Codex/.test(l)));
t('DS-1421 AC3 Usage shows the note too, saying R', f.some((l) => l.includes(BANNER)), true);
t('DS-1421 its keys still offer r for reviews', f.at(-1).includes('r use for reviews'), true);
for (let i = 0; i < 10 && !(f.find((l) => l.startsWith('›')) ?? '').includes(' alt '); i++) { input.write('\x1b[B'); await sleep(20); f = last(); }
input.write('r');
f = await until((x) => x.some((l) => l.includes('✓ Reviews now use')));
t('DS-1421 AC1 r on alt says reviews now use it', f.join(' ').replace(/\s+/g, ' ').includes('✓ Reviews now use #3 Codex (alt). u undoes.'), true);
t('DS-1421 AC1 alt reviews in the file, codexmain no longer', `${rule('alt')} ${rule('codexmain')}`, 'default unused');
t('DS-1421 AC1 and desk-q did not restart or exit', `${said.restart} ${said.exit.length}`, '0 0');

// R on the old desk-q leaves the screen and restarts, without exiting first, even
// with rho's subscription dropdown open on Usage.
const selected = () => (last().find((l) => l.startsWith('›')) ?? '').slice(2);
for (let i = 0; i < 10 && !selected().startsWith('rho '); i++) { input.write('\x1b[B'); await sleep(20); }
for (let i = 0; i < 20 && !selected().startsWith('rho '); i++) { input.write('\x1b[A'); await sleep(20); }
input.write('r');
f = await until((x) => x.some((l) => l.includes('REVIEWED BY for rho')));
t('r on a repo row opens its reviewer menu while a newer release waits, and restarts nothing', `${f.some((l) => l.includes('REVIEWED BY for rho'))} ${said.restart}`, 'true 0');
input.write('\x1b');
f = await until((x) => !x.some((l) => l.includes('REVIEWED BY for rho')));
input.write('\r');
f = await until((x) => x.some((l) => l.includes('┌──')));
t('DS-1421 AC2 rho\'s dropdown is open', f.some((l) => l.includes('┌──')), true);
await sleep(REFRESH * 3);
input.write('R');
for (let i = 0; i < 1500 && !said.restart; i++) await sleep(20);
t('DS-1421 AC2 R restarts it on the installed release', `${said.restart} ${said.exit.length}`, '1 0');
t('AC1 having left the full screen first', output.buf.endsWith(Q.LEAVE_SCREEN), true);

ui.finish(0);

// DS-1640: an open screen restarts on a newer installed release by itself once idle, handing the new one
// its place, view, selection and filters; one that cannot start leaves it running, saying why.
const { checkInstalled } = await import(join(BIN, 'desk-q-run.mjs'));
const IDLE = 300;
function screenOf(opts = {}) {
  const inp = new PassThrough();
  Object.assign(inp, { isTTY: true, setRawMode() {} });
  const out = { buf: '', columns: 160, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const s = { input: inp, output: out, restarts: [], exits: [], checks: 0 };
  s.frames = () => out.buf.split('\x1b[H').length - 1;
  s.last = () => (out.buf.split('\x1b[H')[s.frames()] ?? '').replace(ANSI, '').split('\r\n');
  s.ui = Q.interactive({ input: inp, output: out, exit: (c) => s.exits.push(c), restart: (state) => { s.restarts.push(state); }, opener() {}, refreshMs: REFRESH, probeMs: 600000,
    probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }), idleMs: IDLE, restartCheck: (done) => { s.checks++; checkInstalled(done); }, ...opts });
  return s;
}
const waitFor = async (pred, ms = 30000) => { for (const end = Date.now() + ms; !pred() && Date.now() < end;) await sleep(20); return pred(); };
const sel = (s) => (s.last().find((l) => l.startsWith('›')) ?? '').slice(2).trim().split(/\s+/)[0];

// relB installed: on rho's Timeline with parked dates on (c), then a command being typed for longer than
// the idle time, which holds the restart until esc.
const PARKED_ON = 'Tickets that need your answer dated at the next check-in · c to undo';
const a = screenOf();
await sleep(REFRESH * 3);
a.input.write(':rho\r');
await sleep(REFRESH);
a.input.write('2');
await sleep(REFRESH);
a.input.write('c');
await sleep(REFRESH);
a.input.write(':');
await sleep(IDLE * 3);
t('DS-1640 AC1 no restart while a command is typed', `${a.checks} ${a.restarts.length}`, '0 0');
a.input.write('\x1b');
await sleep(REFRESH);
const before1640 = a.last();
t('DS-1640 AC1 no restart while keys come within the idle time', `${a.checks} ${a.restarts.length}`, '0 0');
await waitFor(() => a.restarts.length > 0);
const state = a.restarts[0];
t('DS-1640 AC1 idle with relB installed, it restarts once, without exiting', `${a.restarts.length} ${a.exits.length}`, '1 0');
t('DS-1640 AC1 having left the full screen first', a.output.buf.endsWith(Q.LEAVE_SCREEN), true);
t('DS-1640 AC1 it hands over its place and view', `${state?.view?.kind} ${state?.view?.slug} ${state?.tab}`, `repo ${SLUG} timeline`);
t('DS-1640 AC1 and its filters, parked dates on', state?.checkin, true);

// The new desk-q, given that state, opens where the old one was: same breadcrumb, same keys, same selection.
const b = screenOf({ resume: JSON.parse(JSON.stringify(state)), idleMs: 1e9 });
await sleep(REFRESH * 3);
const crumb = (f) => f[0].replace(/ · \d\d:\d\d$/, '');
t('DS-1640 AC1 the restarted screen keeps the place', crumb(b.last()), crumb(before1640));
t('DS-1640 AC1 and the view (its keys)', b.last().at(-1), before1640.at(-1));
t('DS-1640 AC1 and its filters: parked dates still on, as the old screen showed', `${before1640.some((l) => l.includes(PARKED_ON))} ${b.last().some((l) => l.includes(PARKED_ON))}`, 'true true');
b.input.write('\x1b');
await sleep(REFRESH);
t('DS-1640 AC1 and esc goes back home from it', crumb(b.last()), 'desk-q');
b.ui.finish(0);

// The selection: rho given a second ticket, its Queue (the Timeline lists no rows before a ship estimate)
// with the selection moved off the first row; idle, it restarts, and the new screen selects the same row.
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: SLUG, concurrency: 2,
  tickets: { 'R-1': { key: 'R-1', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 3600000).toISOString() },
    'R-2': { key: 'R-2', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 1800000).toISOString() } } }));
const a2 = screenOf();
await sleep(REFRESH * 3);
a2.input.write(':rho\r');
await sleep(REFRESH * 2);
const firstRow = sel(a2);
a2.input.write('\x1b[B');
await sleep(REFRESH * 2);
const moved = sel(a2);
t('DS-1640 AC1 the selection has moved off the Queue\'s first row', `${firstRow !== '' && moved !== '' && moved !== firstRow}`, 'true');
await waitFor(() => a2.restarts.length > 0);
t('DS-1640 AC1 idle, that screen restarts too', `${a2.restarts.length} ${a2.exits.length}`, '1 0');
const b2 = screenOf({ resume: JSON.parse(JSON.stringify(a2.restarts[0] ?? {})), idleMs: 1e9 });
await sleep(REFRESH * 3);
t('DS-1640 AC1 and the restarted screen keeps the selection', sel(b2), moved);
b2.ui.finish(0);

// relC installed, a release whose desk-q cannot start: idle, the check fails, the screen stays open on
// relA and says why on its status line, and does not try relC again until R.
const C = 'c'.repeat(40);
const relC = join(H, 'releases', 'relC', 'bin');
mkdirSync(relC, { recursive: true });
for (const f of readdirSync(BIN)) if (f !== 'desk-q.mjs') symlinkSync(join(BIN, f), join(relC, f));
writeFileSync(join(relC, 'desk-q.mjs'), "throw new Error('relC is broken');\n");
writeFileSync(join(H, 'releases', 'relC', 'release.json'), JSON.stringify({ commit: C, release: 'relC' }));
install('relC', C);
const FAILED = 'Could not restart on desk ccccccc: Error: relC is broken. This desk-q keeps running on the release it started on; R tries again.';
const shows = (s) => s.last().join(' ').replace(/\s+/g, ' ').includes(FAILED);
const c = screenOf();
await waitFor(() => shows(c));
t('DS-1640 AC2 a release that cannot start: the status line says why', shows(c), true);
t('DS-1640 AC2 and it keeps running, neither restarting nor exiting', `${c.restarts.length} ${c.exits.length}`, '0 0');
await sleep(IDLE * 3);
// An idle tick draws nothing (DS-1639), so "keeps drawing" is a later queue change reaching rho's Queue.
const lists = (key) => c.last().some((l) => new RegExp(`\\b${key}\\b`).test(l));
c.input.write(':rho\r');
await waitFor(() => lists('R-2'), 5000);
const drawn = c.frames();
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: SLUG, concurrency: 2,
  tickets: { 'R-1': { key: 'R-1', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 3600000).toISOString() },
    'R-2': { key: 'R-2', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 1800000).toISOString() },
    'R-3': { key: 'R-3', state: 'triaged', open_questions: 0, lane: 'A', added_at: new Date(NOW - 900000).toISOString() } } }));
t('DS-1640 AC2 it keeps drawing: a later queue change reaches the screen', `${await waitFor(() => lists('R-3'), 5000)} ${c.frames() > drawn}`, 'true true');
c.input.write('\x1b');
await sleep(REFRESH * 2);
t('DS-1640 AC2 an idle moment does not try the same release again', c.checks, 1);
c.input.write('R');
await waitFor(() => c.checks === 2 && shows(c));
t('DS-1640 AC2 R tries again, and says why again', `${c.checks} ${shows(c)} ${c.restarts.length} ${c.exits.length}`, '2 true 0 0');
c.ui.finish(0);

// A release whose check passes but whose desk-q crashes as its screen opens: the old desk-q starts its own
// release again (restartInstalled), handing it the state and the crash, and that screen opens where it was,
// says why on its status line, and an idle moment does not try that release again.
const { restartInstalled, START_MS } = await import(join(BIN, 'desk-q-run.mjs'));
const CRASH = join(T, 'crash.mjs'), OWN = join(T, 'own.mjs'), QUIT = join(T, 'quit.mjs'), GOT = join(T, 'own.json');
writeFileSync(CRASH, "process.stderr.write('Error: cannot read the queue\\n    at load (x.mjs:1:1)\\n'); process.exit(1);\n");
writeFileSync(QUIT, 'process.exit(0);\n');
writeFileSync(OWN, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(GOT)}, JSON.stringify({ resume: JSON.parse(process.env.DESK_Q_RESUME), args: process.argv.slice(2) }));\nprocess.exit(7);\n`);
const handOver = (installed, clock = Date.now) => new Promise((res) => { restartInstalled(['rho'], state, C, { installed, own: OWN, exit: res, clock }); });
const code = await handOver(CRASH);
const got = JSON.parse(readFileSync(GOT, 'utf8'));
t('DS-1640 AC2 a desk-q that crashes as it starts: the old one starts its own release again, ending with its code', code, 7);
t('DS-1640 AC2 with the same arguments and state', `${got.args.join(' ')} ${got.resume.view?.slug} ${got.resume.tab}`, `rho ${SLUG} timeline`);
t('DS-1640 AC2 and the release that crashed, with why', JSON.stringify(got.resume.failed), JSON.stringify({ on: C, why: 'Error: cannot read the queue' }));
rmSync(GOT);
t('DS-1640 AC2 q on the new desk-q ends the old one too, starting nothing', `${await handOver(QUIT)} ${readdirSync(T).includes('own.json')}`, '0 false');
const INT = join(T, 'interrupt.mjs');
writeFileSync(INT, 'process.exit(130);\n');
t('DS-1640 AC2 Ctrl-C on the new desk-q as it starts is not a crash: it ends the old one too, starting nothing', `${await handOver(INT)} ${readdirSync(T).includes('own.json')}`, '130 false');
// The reason is read once its stderr has closed, not on its exit: half a megabyte of output before it still ends with it.
const LOUD = join(T, 'loud.mjs');
writeFileSync(LOUD, "process.stderr.write(' '.repeat(512 * 1024) + '\\nError: the last line of a long report\\n', () => process.exit(1));\n");
await handOver(LOUD);
t('DS-1640 AC2 a crash with a long report: the reason is its last error line', JSON.parse(readFileSync(GOT, 'utf8')).resume.failed.why, 'Error: the last line of a long report');
rmSync(GOT);
let ticks = 0;
const late = await handOver(CRASH, () => (ticks++ ? START_MS : 0));
t('DS-1640 AC2 a crash once it has run past START_MS ends the old one with its code', `${late} ${readdirSync(T).includes('own.json')}`, '1 false');

const failedState = JSON.parse(JSON.stringify({ ...state, failed: got.resume.failed }));
const CRASHED = 'Could not restart on desk ccccccc: Error: cannot read the queue. This desk-q keeps running on the release it started on; R tries again.';
const e = screenOf({ resume: failedState });
await waitFor(() => e.frames() > 2);
t('DS-1640 AC2 the screen opened again keeps the place', crumb(e.last()), crumb(before1640));
t('DS-1640 AC2 and says why on its status line', e.last().join(' ').replace(/\s+/g, ' ').includes(CRASHED), true);
await sleep(IDLE * 3);
t('DS-1640 AC2 and an idle moment does not try that release again', `${e.checks} ${e.restarts.length} ${e.exits.length}`, '0 0 0');
e.ui.finish(0);

// relB installed again: R pressed while an idle moment's check is still running restarts once that check passes.
install('relB', B);
let held = null;
const d = screenOf({ restartCheck: (done) => { held = done; } });
await waitFor(() => held);
d.input.write('R');
await sleep(REFRESH * 2);
t('DS-1640 AC1 R during an idle check says it is checking, and waits for it', `${d.last().join(' ').includes('Checking that desk bbbbbbb starts')} ${d.restarts.length}`, 'true 0');
held({ ok: true, why: null });
await waitFor(() => d.restarts.length > 0, 2000);
t('DS-1640 AC1 and restarts once it passes, though a key just came', `${d.restarts.length} ${d.exits.length}`, '1 0');
console.log(fails ? `${fails} checks did not pass` : 'all desk-q release checks passed');
process.exit(fails ? 1 : 0);
