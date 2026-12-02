// suite: desk-q login lines (Home's usage lines name each tool's default, and its repo table what each repo runs on)
// layer: L2
// desk-q against a subscriptions file, each Claude login's .claude.json and probe log, each Codex login's
// session logs, each repo's Subscription row and queue, on a fixed clock, under a throwaway HOME,
// DESK_HOME, DESK_CONFIG_ROOT, DESK_LOCK_DIR and DESK_USAGE_DIR. Each line is checked in plain output,
// and drawn at 120 columns under NO_COLOR. One check or more per acceptance criterion of DS-628.
import { mkdirSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-logins-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
const WORK = join(H, '.claude-logins', 'work'), SPARE = join(H, '.claude-logins', 'spare');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), WORK, SPARE, join(H, '.codex'), join(H, '.codex-logins', 'codex-3')]) mkdirSync(d, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
// Each Claude login's account as its .claude.json records it; the default's is ~/.claude.json.
const account = (path, email, plan) => writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: plan } }));
account(join(H, '.claude.json'), 'ben.lavender@me.com', 'Max 20x');
account(join(WORK, '.claude.json'), 'ben@voicepa.ai', 'Max 5x');
account(join(SPARE, '.claude.json'), 'ben@studia.io', 'Pro');

// Saturday 24 October 2026, 09:00 local.
const FIXED = new Date(2026, 9, 24, 9, 0).getTime();
const at = (d, h, m) => Math.round(new Date(2026, 9, d, h, m).getTime() / 1000);
const MIN = 60000;

// A repo's config, its Subscription row naming `sub` when given.
function config(slug, sub = null) {
  const dir = join(env.DESK_CONFIG_ROOT, 'repos', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n${sub ? `| Subscription | \`default\` | \`${sub}\` |\n` : ''}`);
}
// The repo with a queue, solo, following the default; voicepa and studia, with no batch, pinned to
// the subscriptions named (null: following the default).
// solo's queue keeps `fallback` as its login_fallback, the switch a pass recorded, when given.
function repos(voicepa = null, studia = null, fallback = null) {
  config('acme__solo');
  config('acme__voicepa', voicepa);
  config('acme__studia', studia);
  const q = join(env.DESK_HOME, 'repos', 'acme__solo', 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, ...(fallback ? { login_fallback: fallback } : {}),
    tickets: { 'S-1': { key: 'S-1', state: 'triaged' } } }));
}

// The subscriptions file: rows as [tool, name, folder, rule].
const subscriptions = (rows) => writeFileSync(env.DESK_SUBSCRIPTIONS,
  `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${rows.map((r) => `| ${r.map((c) => `\`${c}\``).join(' | ')} |`).join('\n')}\n`);
const CLAUDE = [['claude', 'personal', '~/.claude', 'default'], ['claude', 'work', '~/.claude-logins/work', 'unused'], ['claude', 'spare', '~/.claude-logins/spare', 'unused']];
const CODEX = [['codex', 'codex-2', '~/.codex', 'default'], ['codex', 'codex-3', '~/.codex-logins/codex-3', 'unused']];

// A Claude login's probe log holding one reading, written `ago` minutes before FIXED. desk-q keeps a
// log's reading by its time and size, so a rewrite of the same length needs its own `ago`.
function claudeReading(key, five, seven, ago = 1) {
  const path = join(env.DESK_USAGE_DIR, key ? `probe.${key}.log` : 'probe.log');
  writeFileSync(path, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
    five_hour: { utilization: five[0], resetsAt: five[1] }, seven_day: { utilization: seven[0], resetsAt: seven[1] } } } })}\n`);
  utimesSync(path, (FIXED - ago * MIN) / 1000, (FIXED - ago * MIN) / 1000);
}
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
claudeReading('work', [0.5, at(24, 13, 20)], [0.7, at(26, 9, 0)]);
// The spare login has far more room than the default.
claudeReading('spare', [0.0, at(24, 15, 0)], [0.04, at(29, 22, 0)]);

// A Codex login's session log holding one token_count event, logged ten minutes before FIXED.
function codexReading(dir, five, seven) {
  const logs = join(dir, 'sessions', '2026', '10', '24');
  rmSync(join(dir, 'sessions'), { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const w = (x, minutes) => ({ used_percent: x[0], window_minutes: minutes, resets_at: x[1] });
  writeFileSync(join(logs, 'rollout-1.jsonl'), `${JSON.stringify({ timestamp: new Date(FIXED - 10 * MIN).toISOString(), type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: w(five, 300), secondary: w(seven, 10080), plan_type: 'pro' } } })}\n`);
}
codexReading(join(H, '.codex'), [16, at(24, 16, 40)], [27, at(26, 9, 0)]);
codexReading(join(H, '.codex-logins', 'codex-3'), [0, at(24, 12, 0)], [2, at(30, 18, 0)]);

const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

// Home in plain output, every configured repo listed; its usage lines; its table head.
const home = (opts = {}) => Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30, all: true, ...opts }).split('\n');
// A usage line: a tool's, or under the Claude line another Claude login's, its tool column blank.
const usageRow = (l) => /^(Claude|Codex) /.test(l) || /^ {8}\S.*│ /.test(l);
const lines = () => home().filter(usageRow);
const head = (opts) => home(opts).find((l) => /^ {2}REPO /.test(l));
// solo's tab in plain output, and its usage lines.
const tabLines = () => Q.repoScreen(Q.loadRepos(FIXED).find((r) => r.slug === 'acme__solo'), { now: FIXED }).split('\n').filter(usageRow);
// Home drawn at `columns` (120 by default) under NO_COLOR: the lines from the Claude line to the keys.
async function drawn(columns = 120) {
  process.env.NO_COLOR = '1';
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'overview', all: false }, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 600000, probeWith: async () => ({ ran: true }) });
  await sleep(20);
  ui.finish(0);
  delete process.env.NO_COLOR;
  const f = output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => plain(l.replace(/\x1b\[K$/, '')));
  return f.slice(f.findIndex((l) => /^Claude/.test(l)));
}

const BARS = '5h ███······· 31% 14:05 · 7d ██████···· 61% Tue 06:00';
// The Claude and Codex lines say nothing of other logins in rotation, on standby or at their limit,
// and Home has no note to add a login.
const quiet = (h) => !h.some((l) => /^(Claude|Codex) /.test(l) && /in rotation|standby|at limit|at their limit/.test(l)) && !h.some((l) => l.includes('Add a login on view 6'));

// ---- AC1: the default and two repos pinned to other subscriptions
subscriptions(CLAUDE);
repos('ben@voicepa.ai', 'ben@studia.io');
const AC1 = `Claude  ben.lavender@me.com  ${BARS}  │ default · 2 repos pinned`;
t('AC1 the Claude line names the default, its bars, then │ default · 2 repos pinned', lines()[0], AC1);
// #1929: a login a repo is pinned to has no line of its own; the default's line counts the repos.
const W = 'ben.lavender@me.com'.length;
const WORK_BARS = '5h █████····· 50% 13:20 · 7d ███████··· 70% Mon 09:00', SPARE_BARS = '5h ·········· 0% 15:00 · 7d ·········· 4% Thu 22:00';
t('#1929 AC2 two repos pinned to two other logins, no fallback configured: the default\'s line alone', lines().join('\n'), AC1);
// With the machine profile's home-pinned-login-lines on, each login a repo is pinned to has a line
// under the default's, the names padded alike (issue-1842). The profile is read once a process, so
// these run desk-q in a child reading a profile with the row on: { home, tab } usage lines.
const MACHINE_ON = join(T, 'machine-pinned-on.md');
writeFileSync(MACHINE_ON, `${readFileSync(env.DESK_MACHINE, 'utf8')}| home-pinned-login-lines | \`on\` | x |\n`);
const pinnedOn = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const Q = await import(${JSON.stringify(join(BIN, 'desk-q.mjs'))});
  const row = ${usageRow.toString()}, rs = Q.loadRepos(${FIXED});
  console.log(JSON.stringify({ home: Q.overview(rs, { now: ${FIXED}, avail: 30, all: true }).split('\\n').filter(row),
    tab: Q.repoScreen(rs.find((r) => r.slug === 'acme__solo'), { now: ${FIXED} }).split('\\n').filter(row) }));`],
  { env: { ...process.env, DESK_MACHINE: MACHINE_ON }, encoding: 'utf8' }));
t('issue-1842 with home-pinned-login-lines on, two repos pinned to two other logins: a line for each, under the default\'s', pinnedOn().home.join('\n'), [AC1,
  `        ${'ben@studia.io'.padEnd(W)}  ${SPARE_BARS}  │ new work runs here · 1 repo pinned`,
  `        ${'ben@voicepa.ai'.padEnd(W)}  ${WORK_BARS}  │ new work runs here · 1 repo pinned`].join('\n'));
t('AC1 drawn at 120 columns under NO_COLOR, uncut', (await drawn())[0], AC1);
const segs1 = Q.usageLines(Q.usageOf(Q.loadRepos(FIXED), FIXED), { now: FIXED, solid: true })[0].segs;
t('AC1 the label and the default segment are grey, the name in the text colour',
  JSON.stringify([segs1[0], segs1[1], segs1.at(-1)]), JSON.stringify([['Claude  ', '38;5;247'], ['ben.lavender@me.com  ', null], ['  │ default · 2 repos pinned', '38;5;247']]));
t('AC9 with repos pinned: no rotation, standby or limit count, and no note to add a login', quiet(home()), true);

// ---- AC2: one repo pinned
repos('ben@voicepa.ai', null);
t('AC2 one repo pinned: │ default · 1 repo pinned', lines()[0], `Claude  ben.lavender@me.com  ${BARS}  │ default · 1 repo pinned`);
// A row naming the default's own email runs on the default, so it is not pinned elsewhere.
repos('ben@voicepa.ai', 'ben.lavender@me.com');
t('AC2 a row naming the default\'s email is not counted', lines()[0], `Claude  ben.lavender@me.com  ${BARS}  │ default · 1 repo pinned`);

// ---- AC3 and AC4: no repo pinned; ben@studia.io unused with more room than the default
repos();
const AC3 = `Claude  ben.lavender@me.com  ${BARS}  │ default`;
t('AC3 no repo pinned: │ default', lines()[0], AC3);
t('AC4 a login with more room is not named: the line names the default', lines()[0].startsWith('Claude  ben.lavender@me.com  '), true);
t('AC9 with none pinned', quiet(home()), true);

// ---- AC5: the Codex default codex-2, codex-3 unused with more room
subscriptions([...CLAUDE, ...CODEX]);
const AC5 = `Codex   ${'codex-2'.padEnd('ben.lavender@me.com'.length)}  5h ██········ 16% 16:40 · 7d ███······· 27% Mon 09:00  │ default`;
t('AC5 the Codex line names codex-2 with its bars, and no count of other logins', lines()[1], AC5);
// Home names the Claude default alone: the other Claude logins, each with a reading, have no line
// (the Usage tab lists them), so the Codex line follows the Claude line directly.
const foot = await drawn();
t('AC5 drawn at 120 columns, straight under the Claude line', foot.slice(0, 2).join('\n'), [AC3, AC5].join('\n'));
t('AC5 and no line names another Claude login', foot.some((l) => l.includes('ben@voicepa.ai') || l.includes('ben@studia.io')), false);
codexReading(join(H, '.codex'), [100, at(24, 16, 40)], [27, at(26, 9, 0)]);
t('AC5 the Codex default at its limit is still the one named', lines()[1].startsWith('Codex   codex-2 '), true);
t('AC9 with the Codex default at its limit', quiet(home()), true);
codexReading(join(H, '.codex'), [16, at(24, 16, 40)], [27, at(26, 9, 0)]);

// ---- AC6: more than one Claude subscription: RUNS ON after REPO
repos('ben@voicepa.ai', 'ben@studia.io');
const h6 = home();
t('AC6 the table head has RUNS ON after REPO', /^ {2}REPO +RUNS ON +LAST PASS /.test(head()), true);
const runsOn = (name) => h6.find((l) => l.startsWith(`  ${name} `))?.slice(2).split(/ {2,}/)[1];
t('AC6 each repo\'s RUNS ON holds its subscription\'s email', ['solo', 'voicepa', 'studia'].map(runsOn).join(' '), 'ben.lavender@me.com ben@voicepa.ai ben@studia.io');
t('AC6 RUNS ON lines up under its head', h6.find((l) => l.startsWith('  solo '))?.indexOf('ben.lavender@me.com'), head().indexOf('RUNS ON'));

// ---- DS-533 AC23: with accounts pinned, the default is named by its pin, whatever its folder is signed in to now
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n'
  + '| `claude` | `work` | `~/.claude-logins/work` | `pinned@example.test` | `default` |\n| `claude` | `spare` | `~/.claude-logins/spare` | `ben@studia.io` | `unused` |\n');
t('DS-533 AC23 the Claude line names the default by its pin', lines()[0].startsWith('Claude  pinned@example.test  '), true);
subscriptions(CLAUDE);

// ---- AC7: too narrow for every column: DONE and MERGING go before RUNS ON
const widths = Array.from({ length: 140 }, (_, i) => 200 - i);
const heads = widths.map((width) => head({ width }));
// DONE the column, not ALL DONE BY.
const done = (h) => /(?<!ALL )DONE/.test(h);
t('AC7 at every width RUNS ON goes only once DONE and MERGING have gone',
  heads.every((h) => h.includes('RUNS ON') || (!done(h) && !h.includes('MERGING'))), true);
t('AC7 some width keeps RUNS ON with DONE and MERGING dropped', heads.some((h) => h.includes('RUNS ON') && !done(h) && !h.includes('MERGING')), true);
t('AC7 and some wider one keeps all three', heads.some((h) => h.includes('RUNS ON') && done(h) && h.includes('MERGING')), true);
t('AC7 and the narrowest drop RUNS ON too', heads.at(-1).includes('RUNS ON'), false);

// ---- AC8: the default at its 5-hour limit until 14:05
claudeReading(null, [1, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
const h8 = home();
t('AC8 / DS-1049 AC2 Home\'s ▲ usage note names the default, its limit, when its workers start again and the key that switches subscription',
  h8.find((l) => l.includes('▲ usage'))?.replace(/^note {2}▲ usage +/, ''),
  'ben.lavender@me.com, the default, is at its 5-hour limit until 14:05. Its workers start again then. Press 6 to switch subscription and lift it sooner.');
t('AC8 the Claude line still names the default, its 5h bar full', lines()[0].startsWith('Claude  ben.lavender@me.com  5h ██████████ 100% 14:05'), true);
t('AC9 with the default at its limit', quiet(h8), true);
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
t('AC8 no note once the default has room', home().some((l) => l.includes('▲ usage')), false);

// ---- issue-1842: the logins new work runs on, snapshot at 175 columns, plain on home and on a repo tab
const at175 = async () => (await drawn(175)).filter(usageRow).join('\n');
// AC1: nothing pinned, no fallback in use: the default's line alone.
repos();
t('issue-1842 AC1/AC4 nothing pinned: one line, at 175 columns', await at175(), AC3);
t('issue-1842 AC1/AC3 nothing pinned: one line, plain, on home and on the repo tab', [lines(), tabLines()].map((x) => x.join('\n')).join('\n'), [AC3, AC3].join('\n'));
// AC2: two repos pinned to one other login.
repos('ben@voicepa.ai', 'ben@voicepa.ai');
const PINNED2 = `Claude  ben.lavender@me.com  ${BARS}  │ default · 2 repos pinned`;
t('#1929 AC3 two repos pinned to another login, no fallback configured: one line, at 175 columns', await at175(), PINNED2);
t('#1929 AC3 the same one line in plain output on home', lines().join('\n'), PINNED2);
t('#1929 AC3 and on the tab of a repo following the default', tabLines().join('\n'), PINNED2);
const PINNED2_ON = [PINNED2, `        ${'ben@voicepa.ai'.padEnd(W)}  ${WORK_BARS}  │ new work runs here · 2 repos pinned`].join('\n');
const on2 = pinnedOn();
t('issue-1842 AC2/AC3 with home-pinned-login-lines on, two repos pinned to another login: two lines on home', on2.home.join('\n'), PINNED2_ON);
t('issue-1842 AC3 with it on, the same two lines on the tab of a repo following the default', on2.tab.join('\n'), PINNED2_ON);
// A configured fallback new work has not been switched to has no line either.
subscriptions([CLAUDE[0], CLAUDE[1], ['claude', 'spare', '~/.claude-logins/spare', 'fallback']]);
repos();
t('#1929 AC3 a fallback configured but not taking new work: one line', lines().length, 1);
// AC2: the fallback taking new work: the default is at its 5-hour limit until 14:05 and a pass here
// switched new work to the fallback (its queue's login_fallback, until that limit resets).
subscriptions([CLAUDE[0], CLAUDE[1], ['claude', 'spare', '~/.claude-logins/spare', 'fallback']]);
claudeReading(null, [1, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
repos(null, null, { login: 'spare', type: 'five_hour', resets_at: at(24, 14, 5) });
// With a fallback login the default's line also carries main's "fallback at <§3b %>" (switchShares).
const FULL = `Claude  ben.lavender@me.com  5h ██████████ 100% 14:05 · 7d ██████···· 61% Tue 06:00  │ default · fallback at 100%`;
const AC3_FB = `${AC3} · fallback at 100%`;
const FALLBACK = [FULL, `        ${'ben@studia.io'.padEnd(W)}  ${SPARE_BARS}  │ fallback · new work runs here`].join('\n');
t('issue-1842 AC2/AC4 the fallback in use: two lines, at 175 columns', await at175(), FALLBACK);
t('issue-1842 AC3 the fallback in use: the same two lines in plain output, on home and on the repo tab',
  [lines(), tabLines()].map((x) => x.join('\n')).join('\n'), [FALLBACK, FALLBACK].join('\n'));
// The default at its limit alone is not the fallback in use: with no switch recorded (the pass found the
// fallback not signed in, say) new work waits, so there is no fallback line.
repos();
t('issue-1842 AC1 the default at its limit with no switch recorded: one line', lines().join('\n'), FULL);
// The default with room again: the fallback's line goes, unless a pass here recorded the switch and
// that limit has not reset.
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
t('issue-1842 AC1 the default with room and no switch recorded: one line', lines().join('\n'), AC3_FB);
repos(null, null, { login: 'spare', type: 'seven_day', resets_at: at(27, 6, 0) });
t('issue-1842 AC2 a switch the pass recorded keeps the fallback\'s line', lines()[1], `        ${'ben@studia.io'.padEnd(W)}  ${SPARE_BARS}  │ fallback · new work runs here`);
repos(null, null, { login: 'spare', type: 'five_hour', resets_at: at(24, 8, 0) });
t('issue-1842 AC1 a recorded switch whose limit has reset: one line', lines().join('\n'), AC3_FB);
// DS-1209 AC2: othersOn reads the switch as call-login.mjs switchOn does: a pacing switch, with no reset
// time, keeps no fallback line.
repos(null, null, { login: 'spare', type: 'pace', resets_at: null });
t('DS-1209 AC2 a recorded pacing switch with no reset time: one line', lines().join('\n'), AC3_FB);
repos(null, null, { login: 'spare', type: 'unknown', resets_at: null });
t('DS-1209 AC2 a recorded switch for a limit with no reset time keeps the fallback\'s line', lines()[1], `        ${'ben@studia.io'.padEnd(W)}  ${SPARE_BARS}  │ fallback · new work runs here`);
subscriptions(CLAUDE);
repos();

// ---- AC10: one login and no subscriptions file
rmSync(env.DESK_SUBSCRIPTIONS);
rmSync(WORK, { recursive: true, force: true });
rmSync(SPARE, { recursive: true, force: true });
repos();
t('AC10 the bottom line is the Claude usage line, and there is no Codex line', lines().join('\n'), 'Claude usage  5h ███······· 31% 14:05 · 7d ██████···· 61% Tue 06:00');
t('AC10 the table has no RUNS ON', head().includes('RUNS ON'), false);
t('AC10 drawn at 120 columns too', (await drawn())[0], 'Claude usage  5h ███······· 31% 14:05 · 7d ██████···· 61% Tue 06:00');

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-q login line checks passed');
process.exit(fails ? 1 : 0);
