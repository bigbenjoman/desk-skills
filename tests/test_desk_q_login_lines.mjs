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
function repos(voicepa = null, studia = null) {
  config('acme__solo');
  config('acme__voicepa', voicepa);
  config('acme__studia', studia);
  const q = join(env.DESK_HOME, 'repos', 'acme__solo', 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'solo', concurrency: 2,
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
// A usage line: a role's, or under those another Claude login's, its role column blank.
const usageRow = (l) => /^(Default coder|Reviewer|Claude usage) /.test(l) || /^ {15}\S.*│ /.test(l);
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
  return f.slice(f.findIndex((l) => /^(Default coder|Reviewer|Claude usage)/.test(l)));
}

const BARS = '5h ███······· 31% 14:05 · 7d ██████···· 61% Tue 06:00';
// The Claude and Codex lines say nothing of other logins in rotation, on standby or at their limit,
// and Home has no note to add a login.
const quiet = (h) => !h.some((l) => /^(Default coder|Reviewer|Claude usage) /.test(l) && /in rotation|standby|at limit|at their limit/.test(l)) && !h.some((l) => l.includes('Add a login on view 6'));

// Role summaries show only the selected defaults, reviewer first.
subscriptions(CLAUDE);
repos();
const AC3 = `Default coder  Claude ben.lavender@me.com  ${BARS}`;
t("the coder has its own account and readings", lines().at(-1), AC3);
t("the coder fits at 120 columns", (await drawn()).filter(usageRow).at(-1), AC3);
subscriptions([...CLAUDE, ...CODEX]);
t("reviewer is above coder", lines().map((l) => l.split(/ +/)[0]).join(" "), "Reviewer Default");
t("reviewer has its own readings", lines()[0].includes("16% 16:40"), true);
t("coder keeps its own readings", lines()[1], AC3);

// ---- issue-1842 / #1929: repos pinned to other Claude logins. The coder's line counts them; with the
// machine profile's home-pinned-login-lines on, each such login also has a line under the role lines, the
// names padded alike. The profile is read once a process, so these run desk-q in a child reading a
// profile with the row on: { home, tab } usage lines.
const MACHINE_ON = join(T, 'machine-pinned-on.md');
writeFileSync(MACHINE_ON, `${readFileSync(env.DESK_MACHINE, 'utf8')}| home-pinned-login-lines | \`on\` | x |\n`);
const pinnedOn = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const Q = await import(${JSON.stringify(join(BIN, 'desk-q.mjs'))});
  const row = ${usageRow.toString()}, rs = Q.loadRepos(${FIXED});
  console.log(JSON.stringify({ home: Q.overview(rs, { now: ${FIXED}, avail: 30, all: true }).split('\\n').filter(row),
    tab: Q.repoScreen(rs.find((r) => r.slug === 'acme__solo'), { now: ${FIXED} }).split('\\n').filter(row) }));`],
  { env: { ...process.env, DESK_MACHINE: MACHINE_ON }, encoding: 'utf8' }));
const W = 'Claude ben.lavender@me.com'.length;
const REVIEWER = `Reviewer       ${'Codex codex-2'.padEnd(W)}  5h ██········ 16% 16:40 · 7d ███······· 27% Mon 09:00`;
const WORK_LINE = `${' '.repeat(15)}${'Claude ben@voicepa.ai'.padEnd(W)}  5h █████····· 50% 13:20 · 7d ███████··· 70% Mon 09:00  │ new work runs here`;
const SPARE_LINE = `${' '.repeat(15)}${'Claude ben@studia.io'.padEnd(W)}  5h ·········· 0% 15:00 · 7d ·········· 4% Thu 22:00  │ new work runs here`;
repos('ben@voicepa.ai', 'ben@studia.io');
const COUNTED = [REVIEWER, `${AC3}  │ 2 repos pinned`];
t('#1929 off: the coder\'s line counts two repos pinned to two other logins, with no line for either', lines().join('\n'), COUNTED.join('\n'));
t('#1929 off: the same on a repo\'s tab', tabLines().join('\n'), COUNTED.join('\n'));
const on1 = pinnedOn();
const WITH_PINNED = [...COUNTED, `${SPARE_LINE} · 1 repo pinned`, `${WORK_LINE} · 1 repo pinned`].join('\n');
t('issue-1842 on: a line for each login a repo is pinned to, under the role lines', on1.home.join('\n'), WITH_PINNED);
t('issue-1842 on: the same on a repo\'s tab', on1.tab.join('\n'), WITH_PINNED);
repos('ben@voicepa.ai', 'ben@voicepa.ai');
t('issue-1842 on: two repos pinned to one login are one line', pinnedOn().home.at(-1), `${WORK_LINE} · 2 repos pinned`);
repos('ben@voicepa.ai', 'ben.lavender@me.com');
t('issue-1842 on: a row naming the coder\'s own email is not counted, and gives it no second line', pinnedOn().home.join('\n'),
  [REVIEWER, `${AC3}  │ 1 repo pinned`, `${WORK_LINE} · 1 repo pinned`].join('\n'));
repos();
t('issue-1842 on, nothing pinned: the role lines alone', pinnedOn().home.join('\n'), [REVIEWER, AC3].join('\n'));
// The reviewer a repo is pinned to for coding: one line, saying so.
const table = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
writeFileSync(env.DESK_SUBSCRIPTIONS, `${table}\n## Reviews\n\n| Reviews default |\n|---|\n| claude work |\n`);
repos('ben@voicepa.ai');
t('issue-1842 on: the reviewer pinned to by a repo says so on its own line, never twice', pinnedOn().home.join('\n'),
  [`Reviewer       ${WORK_LINE.trimStart()} · 1 repo pinned`, `${AC3}  │ 1 repo pinned`].join('\n'));
repos();
// A configured default whose folder is missing keeps its line, with no reading.
subscriptions([...CLAUDE, ['codex', 'gone', '~/.codex-logins/gone', 'default'], ['codex', 'codex-2', '~/.codex', 'unused']]);
t('AC1 a reviewer whose folder is missing is still named', lines().join('\n'), [`Reviewer       ${'Codex gone'.padEnd(W)}  no reading yet`, AC3].join('\n'));
subscriptions([...CLAUDE, ...CODEX]);
// An old reading, a login used to full and a weekly pace hold are said on the role lines too.
const roles = (over = {}, claude = {}) => {
  const u = Q.usageOf(Q.loadRepos(FIXED), FIXED);
  return Q.usageLines({ ...u, ...over, logins: { ...u.logins, claude: { ...u.logins.claude, ...claude } } }, { now: FIXED }).map((l) => l.segs.map(([x]) => x).join(''));
};
const PACE = '  ▲ solo ahead of pace: no new workers until it slows';
const HELD = { held: true, heldBy: ['solo'] };
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)], 30);
t('DS-1906 a Claude reading 30 minutes old with no worker running carries its time, the Codex one none', roles({ held: false }).join('\n'), [REVIEWER, `${AC3}  as of 08:30`].join('\n'));
t('DS-1906 with a worker running it carries none', roles({ held: false, running: 1 }).join('\n'), [REVIEWER, AC3].join('\n'));
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
t('DS-1906 the Claude default used to full says until when', roles({ held: false }, { fullUntil: at(27, 6, 0) * 1000 })[1], `${AC3}  │ used to full until Tue 27 Oct 06:00`);
t('DS-1906 a weekly pace hold is drawn once, last', roles(HELD).join('\n'), [REVIEWER, AC3, PACE].join('\n'));
t('DS-1906 and with neither default a Claude login', roles({ ...HELD, defaults: Q.usageOf(Q.loadRepos(FIXED), FIXED).defaults.slice(0, 1) })[1], PACE);
// 40% used on the first day of the week's seven: ahead of pace, so Home itself draws the hold.
claudeReading(null, [0.2, at(24, 14, 5)], [0.4, at(30, 15, 0)], 2);
t('DS-1906 Home draws the hold a reading ahead of pace makes', home().filter((l) => l === PACE).length, 1);
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
subscriptions(CLAUDE);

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
t('DS-533 AC23 the Claude line names the default by its pin', lines().at(-1).startsWith('Default coder  Claude pinned@example.test  '), true);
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
t('AC8 the Claude line still names the default, its 5h bar full', lines().at(-1).startsWith('Default coder  Claude ben.lavender@me.com  5h ██████████ 100% 14:05'), true);
t('AC9 with the default at its limit', quiet(h8), true);
claudeReading(null, [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
t('AC8 no note once the default has room', home().some((l) => l.includes('▲ usage')), false);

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
