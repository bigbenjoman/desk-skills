// suite: desk-q Costs tab (every name's charge this month)
// layer: L2
// desk-q against the October fixture cost cache and cost sources (tests/fixtures/costs-october), a
// fixed clock and a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT and cost directory. One check or more
// per acceptance criterion of DS-290 and of DS-291 (each row's tag and note, o to a billing page);
// DS-290's AC4-AC7 (Costs off home) are in test_desk_q_interactive.mjs beside the other tab checks.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'desk', 'bin');
const FIX = join(HERE, 'fixtures', 'costs-october');
const T = scratch('desk-q-costs-');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs'), DESK_COSTS: join(T, 'costs.md'),
  DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'COLORFGBG', 'COLORTERM', 'NO_COLOR']) delete process.env[k];
Object.assign(process.env, env);
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
mkdirSync(env.DESK_COST_DIR, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

// One repo with a batch, so home has a row and its needs-you and workers lines.
const slug = 'acme__solo';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const queue = join(env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(dirname(queue), { recursive: true });
writeFileSync(queue, JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, tickets: { 'S-1': { key: 'S-1', state: 'triaged' } } }));
// voicepa is set up here with no batch, so its costs open on its place; pr-ninja is not, so its open on a place of their own.
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', 'bigbenjoman__voicepa'), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', 'bigbenjoman__voicepa', 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3200` |\n');

// Tuesday 27 October 2026, 11:05: the reading covers 1 to 26 October.
const FIXED = new Date(2026, 9, 27, 11, 5).getTime();
const sources = () => copyFileSync(join(FIX, 'costs.md'), env.DESK_COSTS);
const reading = () => copyFileSync(join(FIX, 'cache.json'), join(env.DESK_COST_DIR, 'cache.json'));
sources(); reading();

const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// The interactive screen on the fixed clock, with no probe or cost reading started; what it opens is
// kept in `opened`.
function screen(start = { kind: 'overview', all: false }, columns = 104) {
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns, rows: 50, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  // With `noOpener` set, the system's opener runs on Linux with nothing to open a page.
  const opened = [], at = { noOpener: false };
  const opener = (u) => (at.noOpener ? Q.systemOpener(u, { plat: 'linux', wsl: false, has: () => false }) : opened.push(u));
  const ui = Q.interactive({ input, output, start, exit() {}, refreshMs: 600000, clock: () => FIXED, opener, probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }) });
  const raw = () => output.buf.split('\x1b[H').at(-1).split('\r\n');
  const frame = () => raw().map((l) => l.replace(ANSI, ''));
  return {
    ui, frame, raw, opened, noOpener: (b) => { at.noOpener = b; },
    // What the screen says from `start`, its wrapped lines joined.
    said: (start) => { const j = frame().join(' ').replace(/\s+/g, ' '); const i = j.indexOf(start); return i < 0 ? null : j.slice(i); },
    press: async (s) => { input.write(s); await sleep(s === '\x1b' ? 600 : 20); },
    crumbs: () => frame()[0].replace(/ · \d\d:\d\d$/, ''),
    tabOn: () => /\x1b\[7m([^\x1b]+)\x1b\[27m/.exec(raw()[1] ?? '')?.[1] ?? null,
  };
}
const row = (name, amount, tag) => `  ${name.padEnd(14)}${amount.padStart(10)}${tag ? `  ${tag}` : ''}`;
const CHARGED = 'charged $899.97 in October, 1–26 │ GitHub $620.52 · AWS $175.88 · Vercel $103.57';
// The fixture's forewatt AWS reading is from 25 Oct and its attempt on 27 Oct failed.
const STALE = '◌ AWS last read 25 Oct, 2 days ago';
const TABLE = [
  `  ${'REPO'.padEnd(14)}${'CHARGED'.padStart(10)}`,
  row('voicepa', '$317.11'), row('pr-ninja', '$277.48', '▲ credits covered $31.73'), row('forewatt', '$119.42', STALE), row('desk-skills', '$110.45'),
  row('fansurge', '$55.19', 'AWS only, no repo in desk'), row('yield-index', '$0.48', '▲ credits covered $29.51'), row('gygg-platform', '$0.23'),
  row('pranicuk', '–', "◌ can't read: billed to GitHub account pranichealinguk"), row('shared', '$19.61', 'Vercel Pro plan $17.05 · GitHub storage $2.56'),
  row('total', '$899.97', 'includes 1 bill from 2 days ago'),
];
// The fixture saves a $600 Actions budget, and its Actions minutes come to $617.96 (storage left out).
const BUDGET_NOTE = 'note  ▲ budget       GitHub Actions budget used up: $617.96 of $600.00.';
const NOTES = [
  BUDGET_NOTE,
  '      ▲ credits      AWS credits are covering $61.24 of use. It becomes a charge when they run out.',
  "      ◌ forewatt     Its AWS bill couldn't be read today, so this shows the 25 Oct figure. desk-q tries again every hour.",
  "      ◌ pranicuk     Its GitHub bill can't be read: billing not readable from the signed-in account. Sign in to pranichealinguk with desk-env logins.",
];
// desk-q costs, plain or --json, runs the cost cache's check: here it starts nothing, and records each call.
const costChecks = [];
const noRead = (o) => { costChecks.push(o.now); return { started: false }; };
const ALL_TABS = '1 Queue  2 Timeline  3 By day  4 Epics  5 Costs';
const keysAt = (f) => f.findIndex((l) => l.startsWith('↑↓ select') || l.startsWith('←→ or 1–7 view') || l.startsWith('move  '));

// ---- AC1: home's tab line and keys
const H = screen();
await sleep(20);
t('AC1 home\'s tab line has 5 Costs after 4 Epics', H.frame()[1].startsWith(ALL_TABS), true);
t('AC1 home\'s keys read ←→ or 1–7 view', H.frame().slice(keysAt(H.frame())).join(' ').includes('←→ or 1–7 view'), true);

// ---- AC2: 5 on home shows every name's charge, most first, then shared and the total
await H.press('5');
const f2 = H.frame();
const at2 = f2.indexOf(CHARGED);
t('AC2 5 on home shows desk-q › costs, the Costs tab highlighted', `${H.crumbs()} | ${H.tabOn()}`, 'desk-q › costs | 5 Costs');
t('AC2 the charged line, with each supplier\'s total, most first', at2 > 0 && f2[at2 - 1] === '', true);
t('AC2 a REPO / CHARGED table, one row per name, largest first, then shared, then the total',
  f2.slice(at2 + 2, at2 + 2 + TABLE.length).map((l) => l.replace(/^›/, ' ')).join('\n'), TABLE.join('\n'));
t('AC2 the first name\'s row is selected', f2[at2 + 3].startsWith('› voicepa'), true);

// ---- AC3: the rows add up to the total row and the charged line, to the cent
// Read from what is drawn, the charged line found by its shape, so a sum that drifts fails here.
const cents = (s) => Math.round(Number(s.replace(/[$,]/g, '')) * 100);
const at3 = f2.findIndex((l) => l.startsWith('charged '));
const charged3 = cents(/^charged (\S+)/.exec(f2[at3] ?? '')?.[1] ?? 'NaN');
const lines3 = f2.slice(at3 + 3).filter((l) => /^[ ›] \S/.test(l)).map((l) => l.slice(1).trim().split(/\s+/));
const sum3 = lines3.filter(([n, a]) => n !== 'total' && a !== '–').reduce((a, [, s]) => a + cents(s), 0);
const total3 = cents(lines3.find(([n]) => n === 'total')?.[1] ?? 'NaN');
t('AC3 the rows sum to the total row and to the charged line, in cents', `${sum3 === total3} ${total3 === charged3} ${lines3.length}`, `true true ${TABLE.length - 1}`);
const bySupplier = [...(f2[at3] ?? '').matchAll(/(?:GitHub|AWS|Vercel) (\$[\d.,]+)/g)].map((m) => cents(m[1]));
t('AC3 the suppliers sum to the charged line too', `${bySupplier.length} ${bySupplier.reduce((a, c) => a + c, 0) === charged3}`, '3 true');

// ---- AC8: the Claude usage line above the keys, and none of home's batch lines
t('AC8 (DS-357 AC6) the Claude usage line sits right above the keys, a blank line above it', `${f2[keysAt(f2) - 1]?.startsWith('Claude usage  ')} ${f2[keysAt(f2) - 2]}`, 'true ');
t('AC8 no needs-you, workers or ports lines', f2.some((l) => /^◆ |^● \d+ worker|▲ ports|nothing needs you/.test(l)), false);

// ---- AC11 (DS-292 opens a name): enter on the shared row changes nothing
for (let i = 0; i < 8; i++) await H.press('\x1b[B');
const before11 = H.frame().join('\n');
await H.press('\r');
t('AC11 enter on the shared row leaves the screen as it is', `${H.frame().join('\n') === before11} ${H.crumbs()}`, 'true desk-q › costs');

// ---- AC12: at 104 columns no row is cut
t('AC12 at 104 columns no line is cut or wider', f2.filter((l) => l.endsWith('…') || [...l].length > 104).length, 0);
H.ui.finish(0);

// ---- AC13: desk-q costs, piped, prints this screen as plain text
const out13 = Q.run(['costs'], { now: FIXED, costWith: noRead });
const lines13 = out13.split('\n');
t('AC13 desk-q costs prints the charged line, a blank line and the table, as plain text',
  `${/\x1b/.test(out13)} | ${lines13.slice(0, 2 + TABLE.length).join('\n')}`, `false | ${[CHARGED, '', ...TABLE].join('\n')}`);
t('AC13 then a blank line, the notes unwrapped, a blank line and the Claude usage line', lines13.slice(2 + TABLE.length).join('|'), ['', ...NOTES, '', 'Claude usage  no reading yet'].join('|'));
const S13 = screen({ kind: 'costs' });
await sleep(20);
t('AC13 desk-q costs in a terminal opens home on its Costs tab', `${S13.crumbs()} | ${S13.tabOn()}`, 'desk-q › costs | 5 Costs');
S13.ui.finish(0);
let refused = '';
try { Q.run(['costs', 'voicepa', 'github'], { now: FIXED, costWith: noRead }); } catch (e) { refused = e.message; }
t('AC13 desk-q costs takes a repo and no further words', refused, 'Unknown command "costs voicepa github". Try desk-q costs [<repo>].');

// ---- DS-291: each row's tag and its note, and o to a billing page
const AMBER = '\x1b[38;5;180m', GREY = '\x1b[38;5;247m';
let variants = 0;
const costsAt = async (cache, columns = 104) => {
  const S = screen(undefined, columns);
  await sleep(20);
  if (cache) {
    process.env.DESK_COST_DIR = join(T, `variant-${++variants}`);
    mkdirSync(process.env.DESK_COST_DIR);
    writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify(cache));
  }
  await S.press('5');
  return S;
};
const rawRow = (S, name) => S.raw().find((l) => l.replace(ANSI, '').slice(2).startsWith(`${name} `)) ?? '';
const rowEnd = (S, name) => (S.frame().find((l) => l.slice(2).startsWith(`${name} `)) ?? '').slice(28);
// A note's text, its wrapped lines joined.
const noteText = (S, tag) => {
  const f = S.frame();
  const i = f.findIndex((l) => l.slice(6).startsWith(tag));
  if (i < 0) return null;
  const out = [f[i].slice(21)];
  for (let j = i + 1; f[j]?.startsWith(' '.repeat(21)); j++) out.push(f[j].trim());
  return out.join(' ');
};
const fixture = () => JSON.parse(readFileSync(join(FIX, 'cache.json'), 'utf8'));
const MAIN = env.DESK_COST_DIR;

const D = await costsAt(null);
t('DS-291 AC1 a name AWS credits covered ends in its credits, amber', `${rowEnd(D, 'pr-ninja')} | ${rawRow(D, 'pr-ninja').includes(`${AMBER}▲ credits covered $31.73`)}`, '▲ credits covered $31.73 | true');
t('DS-291 AC2 a name with no repo in desk names its suppliers, grey', `${rowEnd(D, 'fansurge')} | ${rawRow(D, 'fansurge').includes(`${GREY}AWS only, no repo in desk`)}`, 'AWS only, no repo in desk | true');
t('DS-291 AC4 a name that can\'t be read reads –, says why in grey, and adds nothing to the total',
  `${D.frame().find((l) => l.slice(2).startsWith('pranicuk '))?.slice(16, 26).trim()} | ${rowEnd(D, 'pranicuk')} | ${rawRow(D, 'pranicuk').includes(`${GREY}◌ can't read`)} | ${D.frame().some((l) => /^ {2}total +\$899\.97/.test(l))}`,
  "– | ◌ can't read: billed to GitHub account pranichealinguk | true | true");
t('DS-291 AC5 a bill whose reading failed today ends in when it was last read, the total in how many are old',
  `${rowEnd(D, 'forewatt')} | ${rowEnd(D, 'total')}`, `${STALE} | includes 1 bill from 2 days ago`);
t('DS-291 AC5 and a ◌ forewatt note says why', noteText(D, '◌ forewatt'), "Its AWS bill couldn't be read today, so this shows the 25 Oct figure. desk-q tries again every hour.");
t('DS-291 AC7 the shared row names its lines, grey', `${rowEnd(D, 'shared')} | ${rawRow(D, 'shared').includes(`${GREY}Vercel Pro plan $17.05 · GitHub storage $2.56`)}`, 'Vercel Pro plan $17.05 · GitHub storage $2.56 | true');
t('DS-291 AC8 a ▲ credits note says what credits cover', `${noteText(D, '▲ credits')} | ${D.raw().some((l) => l.includes(`${AMBER}▲ credits      `))}`,
  'AWS credits are covering $61.24 of use. It becomes a charge when they run out. | true');
const f9 = D.frame();
const at9 = f9.findIndex((l) => l.slice(6).startsWith('◌ forewatt'));
t('DS-291 AC9 at 104 columns a note wraps with its text indented under its first line',
  `${f9[at9]?.endsWith('desk-q tries')} | ${f9[at9 + 1]} | ${f9.every((l) => [...l].length <= 104)}`, `true | ${' '.repeat(21)}again every hour. | true`);
t('DS-291 AC10 the keys say o opens the bill', D.frame().slice(keysAt(D.frame())).join(' ').includes('o open the bill'), true);
await D.press('o');
for (let i = 0; i < 4; i++) await D.press('\x1b[B');
await D.press('o');
await D.press('\x1b[B');
await D.press('o');
t('DS-291 AC10 o opens the largest supplier\'s billing page: GitHub for voicepa, AWS for fansurge, the team\'s Vercel page for yield-index', D.opened.join(' '),
  'https://github.com/settings/billing/usage https://console.aws.amazon.com/costmanagement/home#/cost-explorer https://vercel.com/ben-lavenders-projects/~/usage');
D.ui.finish(0);

// ---- At 60, 80 and 120 columns each line of the table fits, whole or cut at a whole
// field with " …": what it keeps is its 104-column line up to a blank, so no tag or figure shows in part.
for (const width of [60, 80, 120]) {
  const S = await costsAt(null, width);
  const f = S.frame().map((l) => l.replace(/^›/, ' '));
  const at = f.findIndex((l) => l.startsWith('charged '));
  const got = f.slice(at, at + 2 + TABLE.length);
  const fits = [CHARGED, '', ...TABLE].map((full, i) => {
    const l = got[i] ?? '';
    if (l === full) return [...l].length <= width;
    const kept = l.slice(0, -2);
    return l.endsWith(' …') && [...l].length <= width && kept.trim() !== '' && full.startsWith(kept) && /\s/.test(full[kept.length]);
  });
  t(`issue-1485 AC2: costs at ${width} columns, every line whole or cut at a whole field`, fits.every(Boolean), true);
  t(`issue-1485 AC2: costs at ${width} columns cuts where its 104-column lines are wider`, got.filter((l) => l.endsWith(' …')).length,
    [CHARGED, ...TABLE].filter((l) => [...l].length > width).length);
  S.ui.finish(0);
}

// AC3: a public repo whose CI minutes the cache marks as discounted in full.
const pub = fixture();
pub.github.repos['bigbenjoman/desk-skills'].items[0] = { ...pub.github.repos['bigbenjoman/desk-skills'].items[0], charged: 0, discount: 'full' };
pub.github.repos['bigbenjoman/desk-skills'].total = 0;
const P = await costsAt(pub);
t('DS-291 AC3 a repo whose CI minutes were all discounted in full ends public, grey', `${rowEnd(P, 'desk-skills')} | ${rawRow(P, 'desk-skills').includes(`${GREY}public, so its CI is free`)}`, 'public, so its CI is free | true');
P.ui.finish(0);

// AC6: no attempt yet today, the last good reading from 25 Oct.
const unread = fixture();
unread.aws.profiles.forewatt.failed = null;
const U = await costsAt(unread);
t('DS-291 AC6 a bill not read yet today carries the same tags', `${rowEnd(U, 'forewatt')} | ${rowEnd(U, 'total')}`, `${STALE} | includes 1 bill from 2 days ago`);
t('DS-291 AC6 and its note says it hasn\'t been read yet', noteText(U, '◌ forewatt'), "Its AWS bill hasn't been read yet today, so this shows the 25 Oct figure.");
U.ui.finish(0);
process.env.DESK_COST_DIR = MAIN;

// ---- DS-292: enter on a name in Costs shows its charge by supplier
const sup = (name, what, amount, tag) => `  ${name.padEnd(10)}${what.padEnd(24)}${amount.padStart(11)}${tag ? `  ${tag}` : ''}`;
const supTotal = (amount) => `  ${'total'.padEnd(34)}${amount.padStart(11)}`;
const SUP_HEAD = `  ${'SUPPLIER'.padEnd(10)}${'FOR'.padEnd(24)}${'CHARGED'.padStart(11)}`;
const VOICEPA = ['charged $317.11 to voicepa in October, 1–26', '', SUP_HEAD,
  sup('GitHub', 'CI minutes', '$255.74'), sup('Vercel', 'hosting and builds', '$59.78'), sup('AWS', 'hosting and CI runners', '$1.59'), supTotal('$317.11')];
const PR_NINJA = ['charged $277.48 to pr-ninja in October, 1–26', '', SUP_HEAD,
  sup('GitHub', 'CI minutes', '$251.33'), sup('Vercel', 'hosting and builds', '$26.15'), sup('AWS', 'hosting and CI runners', '$0.00', '▲ on credits'), supTotal('$277.48')];
const CREDITS_NOTE = '      ▲ credits      AWS credits covered $31.73. Without them, pr-ninja would have been charged $309.21.';
const block = (S, first, n) => { const f = S.frame(); const i = f.indexOf(first); return i < 0 ? null : f.slice(i, i + n).map((l) => l.replace(/^›/, ' ')).join('\n'); };
const selected = (S) => S.frame().find((l) => l.startsWith('›')) ?? '';
const supRaw = (S, name) => S.raw().find((l) => l.replace(ANSI, '').slice(2).startsWith(`${name} `)) ?? '';

const V = await costsAt(null);
await V.press('\r');
t('DS-292 AC1 enter on voicepa: desk-q › costs › voicepa, the Costs tab highlighted', `${V.crumbs()} | ${V.tabOn()}`, 'desk-q › costs › voicepa | 5 Costs');
t('DS-292 AC1 the charged line, then a SUPPLIER / FOR / CHARGED table, largest first, and a total row', block(V, VOICEPA[0], VOICEPA.length), VOICEPA.join('\n'));
t('DS-292 AC1 the largest supplier is selected', selected(V).startsWith('› GitHub'), true);
const fv = V.frame();
const supCents = fv.filter((l) => /^[ ›] (GitHub|Vercel|AWS) /.test(l)).map((l) => cents(l.slice(36, 47).trim()));
const supSum = supCents.reduce((a, c) => a + c, 0);
const supTot = cents(fv.find((l) => l.startsWith('  total '))?.slice(36, 47).trim() ?? 'NaN');
t('DS-292 AC2 the rows sum to the total row and to voicepa\'s row on the Costs tab, in cents', `${supCents.length} ${supSum === supTot} ${supTot === cents('$317.11')}`, '3 true true');
t('DS-292 AC3 FOR is fixed by supplier', fv.filter((l) => /^[ ›] (GitHub|Vercel|AWS) /.test(l)).map((l) => `${l.slice(2, 12).trim()}: ${l.slice(12, 36).trim()}`).join(' | '),
  'GitHub: CI minutes | Vercel: hosting and builds | AWS: hosting and CI runners');
t('DS-292 AC12 at 104 columns no line is cut or wider, and the Claude usage line sits above the keys',
  `${fv.filter((l) => l.endsWith('…') || [...l].length > 104).length} ${fv[keysAt(fv) - 1]?.startsWith('Claude usage  ')} ${fv[keysAt(fv) - 2]}`, '0 true ');
t('DS-292 the keys say o opens the bill, and esc goes back', ['o open the bill', 'esc back'].every((k) => fv.slice(keysAt(fv)).join(' ').includes(k)), true);

// ---- DS-293: enter on a supplier opens its screen; GitHub's shows its runners and this month against last
const what = (label, used, amount) => `  ${label.padEnd(17)}${used.padStart(14)}${amount.padStart(13)}`;
const month = (label, amount, tag) => `  ${label.padEnd(31)}${amount.padStart(13)}${tag ? `  ${tag}` : ''}`;
const WHAT_HEAD = what('WHAT', 'USED', 'CHARGED'), MONTH_HEAD = month('MONTH', 'CHARGED');
const UP = '▲ 1.9× September, with 5 days to go';
const GITHUB = ['charged $255.74 by GitHub to voicepa in October, 1–26', '', WHAT_HEAD, what('Linux runners', '44,972 min', '$255.74'), month('total', '$255.74'),
  '', MONTH_HEAD, month('September', '$131.67'), month('October, 1–26', '$255.74', UP)];
await V.press('\r');
const fg = V.frame();
t('DS-293 AC1 enter on GitHub: desk-q › costs › voicepa › GitHub, the Costs tab highlighted', `${V.crumbs()} | ${V.tabOn()}`, 'desk-q › costs › voicepa › GitHub | 5 Costs');
t('DS-293 AC1 AC5 AC6 the charged line, a WHAT / USED / CHARGED table and a MONTH / CHARGED table', block(V, GITHUB[0], GITHUB.length), GITHUB.join('\n'));
const whatCents = fg.slice(fg.indexOf(WHAT_HEAD) + 1, fg.findIndex((l) => l.startsWith('  total '))).map((l) => cents(l.slice(33).trim()));
t('DS-293 AC4 the WHAT rows sum to its total and to the GitHub row on voicepa\'s screen, in cents',
  `${whatCents.length} ${whatCents.reduce((a, c) => a + c, 0) === cents(fg.find((l) => l.startsWith('  total '))?.slice(33).trim() ?? 'NaN')} ${whatCents.reduce((a, c) => a + c, 0) === cents('$255.74')}`, '1 true true');
t('DS-293 AC6 the ▲ tag is amber', V.raw().some((l) => l.includes(`${AMBER}  ${UP}`)), true);
t('DS-293 AC12 at 104 columns no line is cut or wider, and the Claude usage line sits above the keys',
  `${fg.filter((l) => l.endsWith('…') || [...l].length > 104).length} ${fg[keysAt(fg) - 1]?.startsWith('Claude usage  ')} ${fg[keysAt(fg) - 2]}`, '0 true ');
t('DS-293 the keys say o opens GitHub billing, and esc goes back', ['o open GitHub billing', 'esc back'].every((k) => fg.slice(keysAt(fg)).join(' ').includes(k)), true);
await V.press('o');
t('DS-293 AC11 o opens GitHub\'s billing page', V.opened.join(' '), 'https://github.com/settings/billing/usage');
const NO_XDG = 'xdg-open is not on PATH, and nothing else here opens it';
V.noOpener(true);
await V.press('o');
t('DS-1492 AC5 o on a supplier\'s screen with no opener says the bill could not open, with its address',
  V.said('Could not open')?.startsWith(`Could not open https://github.com/settings/billing/usage: ${NO_XDG}`), true);
V.noOpener(false);
V.opened.length = 0;
await V.press('\x1b');
t('DS-293 AC9 esc: back on voicepa by supplier, GitHub selected', `${V.crumbs()} | ${V.tabOn()} | ${selected(V).startsWith('› GitHub ')}`, 'desk-q › costs › voicepa | 5 Costs | true');
await V.press('o');
await V.press('\x1b[B');
await V.press('o');
await V.press('\x1b[B');
await V.press('o');
t('DS-292 AC10 o opens the selected supplier\'s billing page', V.opened.join(' '),
  'https://github.com/settings/billing/usage https://vercel.com/voice-pa/~/usage https://console.aws.amazon.com/costmanagement/home#/cost-explorer');
V.noOpener(true);
await V.press('o');
t('DS-1492 AC5 o on a supplier row with no opener says the bill could not open, with its address',
  V.said('Could not open')?.startsWith(`Could not open https://console.aws.amazon.com/costmanagement/home#/cost-explorer: ${NO_XDG}`), true);
V.noOpener(false);
// DS-293 AC10: Vercel's and AWS's screens are places too, with their charged line.
await V.press('\r');
const aws10 = `${V.crumbs()} | ${V.frame().find((l) => l.startsWith('charged '))}`;
await V.press('\x1b');
const awsBack = selected(V).startsWith('› AWS ');
await V.press('\x1b[A');
await V.press('\r');
const vercel10 = `${V.crumbs()} | ${V.frame().find((l) => l.startsWith('charged '))}`;
await V.press('\x1b');
t('DS-293 AC10 enter on AWS, then on Vercel: each one\'s breadcrumb and charged line, and esc back with it selected',
  `${aws10} | ${awsBack} || ${vercel10} | ${selected(V).startsWith('› Vercel ')}`,
  'desk-q › costs › voicepa › AWS | charged $1.59 by AWS to voicepa in October, 1–26 · account voicepa-admin | true || '
  + 'desk-q › costs › voicepa › Vercel | charged $59.78 by Vercel to voicepa in October, 1–26 · team voice-pa | true');
await V.press('\x1b');
t('DS-292 AC6 esc: back on the Costs tab, voicepa selected', `${V.crumbs()} | ${V.tabOn()} | ${selected(V).startsWith('› voicepa ')}`, 'desk-q › costs | 5 Costs | true');
await V.press('\x1b[B');
await V.press('\r');
t('DS-292 AC4 pr-ninja by supplier, its AWS row on credits', block(V, PR_NINJA[0], PR_NINJA.length), PR_NINJA.join('\n'));
t('DS-292 AC4 ▲ on credits is amber', supRaw(V, 'AWS').includes(`${AMBER}▲ on credits`), true);
t('DS-292 AC4 a ▲ credits note says what they covered and what it would have been', `${V.frame().includes(CREDITS_NOTE)} ${V.raw().some((l) => l.includes(`${AMBER}▲ credits      `))}`, 'true true');
const notAt = V.frame().join('\n');
await V.press('1');
t('DS-292 a name whose repo isn\'t set up here has only Costs, and says so', `${V.frame().join('\n') !== notAt} ${V.crumbs()} | ${V.tabOn()} | ${V.frame().includes(Q.onlyCosts('pr-ninja'))}`, 'true desk-q › costs › pr-ninja | 5 Costs | true');
await V.press('\x1b');
await V.press('\x1b[B');
await V.press('\r');
t('DS-292 AC5 a supplier last read before today ends in when, grey', `${V.crumbs()} | ${supRaw(V, 'AWS').replace(ANSI, '').slice(49)} | ${supRaw(V, 'AWS').includes(`${GREY}◌ last read 25 Oct, 2 days ago`)}`,
  'desk-q › costs › forewatt | ◌ last read 25 Oct, 2 days ago | true');
V.ui.finish(0);

// AC7-AC8: on voicepa's own place, 5 shows it by supplier; esc goes up to home's Costs.
const VP = screen({ kind: 'repo', slug: 'bigbenjoman__voicepa' });
await sleep(20);
t('DS-292 AC7 voicepa\'s place has 5 Costs, not dimmed', VP.raw()[1].includes(`${GREY}5 Costs`), false);
await VP.press('5');
t('DS-292 AC7 5 on voicepa\'s place shows voicepa by supplier', `${VP.crumbs()} | ${VP.tabOn()} | ${block(VP, VOICEPA[0], VOICEPA.length) === VOICEPA.join('\n')}`, 'desk-q › costs › voicepa | 5 Costs | true');
await VP.press('\x1b');
t('DS-292 AC8 esc: home\'s Costs tab, voicepa selected', `${VP.crumbs()} | ${VP.tabOn()} | ${selected(VP).startsWith('› voicepa ')}`, 'desk-q › costs | 5 Costs | true');
VP.ui.finish(0);

// DS-293 AC2, AC3, AC7, AC8: voicepa's GitHub screen from its own place, on a variant reading.
const githubAt = async (cache) => {
  process.env.DESK_COST_DIR = join(T, `variant-${++variants}`);
  mkdirSync(process.env.DESK_COST_DIR);
  writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify(cache));
  const S = screen({ kind: 'repo', slug: 'bigbenjoman__voicepa' });
  await sleep(20);
  await S.press('5');
  await S.press('\r');
  return S;
};
const runners = fixture();
const vp = runners.github.repos['bigbenjoman/voicepa'];
const sku = (name, quantity, charged) => ({ sku: name, product: 'actions', unit: 'Minutes', quantity, charged, discount: 'none' });
vp.items = [sku('actions_linux', 44972, 200.5), sku('actions_macos', 1200, 30.24), sku('actions_windows', 900, 15), sku('actions_linux_16_core', 160, 10)];
vp.total = 255.74;
const R = await githubAt(runners);
const fr = R.frame();
t('DS-293 AC2 AC3 one row per runner type, most charged first; one desk has no name for reads as GitHub\'s SKU',
  fr.slice(fr.findIndex((l) => l.startsWith('  WHAT ')), fr.findIndex((l) => l.startsWith('  total '))).join('\n'),
  [['WHAT', 'USED', 'CHARGED'], ['Linux runners', '44,972 min', '$200.50'], ['macOS runners', '1,200 min', '$30.24'], ['Windows runners', '900 min', '$15.00'],
    ['actions_linux_16_core', '160 min', '$10.00']].map(([l, u, a]) => `  ${l.padEnd(23)}${u.padStart(14)}${a.padStart(13)}`).join('\n'));
R.ui.finish(0);
const equal = fixture();
equal.github.lastMonth.repos['bigbenjoman/voicepa'].total = 255.74;
const E7 = await githubAt(equal);
t('DS-293 AC7 this month at last month\'s charge has no tag', E7.frame().find((l) => l.startsWith('  October, 1–26 ')), month('October, 1–26', '$255.74'));
E7.ui.finish(0);
const none = fixture();
delete none.github.lastMonth.repos['bigbenjoman/voicepa'];
const N8 = await githubAt(none);
const f8 = N8.frame();
t('DS-293 AC8 with no reading for last month, the MONTH table has this month only', f8.slice(f8.indexOf(MONTH_HEAD), f8.indexOf(MONTH_HEAD) + 3).join('\n'), [MONTH_HEAD, month('October, 1–26', '$255.74'), ''].join('\n'));
N8.ui.finish(0);
process.env.DESK_COST_DIR = MAIN;

// ---- DS-294: the Vercel screen: the plan and each extra seat, then one row per project, builds apart
const vline = (label, builds, other, amount) => `  ${label.padEnd(16)}${builds.padStart(8)}${other.padStart(12)}${amount.padStart(12)}`;
const LINE_HEAD = vline('LINE', 'BUILDS', 'OTHER USE', 'CHARGED');
const BUILDS_NOTE = `note  ${'builds'.padEnd(15)}Vercel's build CPU minutes. Other use is everything else a project ran.`;
const VERCEL = ['charged $59.78 by Vercel to voicepa in October, 1–26 · team voice-pa', '', LINE_HEAD,
  vline('Pro plan', '', '', '$17.33'), vline('Extra seat', '', '', '$17.33'), vline('portal', '$12.44', '$1.97', '$14.41'),
  vline('staging', '$6.88', '$1.74', '$8.62'), vline('voicepa', '$1.12', '$0.97', '$2.09'), vline('total', '$20.44', '$4.68', '$59.78'), '', BUILDS_NOTE];
const VV = screen({ kind: 'repo', slug: 'bigbenjoman__voicepa' });
await sleep(20);
await VV.press('5');
await VV.press('\x1b[B');
const vercelRow = cents(selected(VV).slice(36, 47).trim());
await VV.press('\r');
const fvv = VV.frame();
t('DS-294 AC1 enter on Vercel: desk-q › costs › voicepa › Vercel, the Costs tab highlighted', `${VV.crumbs()} | ${VV.tabOn()}`, 'desk-q › costs › voicepa › Vercel | 5 Costs');
t('DS-294 AC1 AC4 the charged line, a LINE / BUILDS / OTHER USE / CHARGED table: the plan, the seat, each project, the total; then the builds note',
  block(VV, VERCEL[0], VERCEL.length), VERCEL.join('\n'));
// Each column read from what is drawn: LINE to 18, BUILDS to 26, OTHER USE to 38, then CHARGED.
const vAt = fvv.indexOf(LINE_HEAD);
const vRows = fvv.slice(vAt + 1, fvv.findIndex((l, i) => i > vAt && l.startsWith('  total ')) + 1).map((l) => [l.slice(18, 26), l.slice(26, 38), l.slice(38)].map((s) => s.trim()));
const vTotal = vRows.pop();
const colSum = (k) => vRows.reduce((a, r) => a + (r[k] ? cents(r[k]) : 0), 0);
t('DS-294 AC2 BUILDS, OTHER USE and CHARGED each sum to the total row, and CHARGED to the Vercel row on voicepa\'s screen, in cents',
  `${vRows.length} ${[0, 1, 2].map((k) => colSum(k) === cents(vTotal[k])).join(' ')} ${cents(vTotal[2]) === vercelRow && vercelRow === cents('$59.78')}`, '5 true true true true');
const fixedLines = fvv.filter((l) => /^ {2}(Pro plan|Extra seat) /.test(l));
t('DS-294 AC3 the plan and seat lines have blank BUILDS and OTHER USE cells', `${fixedLines.length} ${fixedLines.every((l) => !l.slice(18, 38).trim())}`, '2 true');
t('DS-294 AC4 the builds note\'s tag is grey', VV.raw().some((l) => l.includes(`${GREY}builds `)), true);
t('DS-294 AC7 at 104 columns no line is cut or wider, and the Claude usage line sits above the keys',
  `${fvv.filter((l) => l.endsWith('…') || [...l].length > 104).length} ${fvv[keysAt(fvv) - 1]?.startsWith('Claude usage  ')} ${fvv[keysAt(fvv) - 2]}`, '0 true ');
t('DS-294 the keys say o opens Vercel usage, and esc goes back', ['o open Vercel usage', 'esc back'].every((k) => fvv.slice(keysAt(fvv)).join(' ').includes(k)), true);
await VV.press('o');
t('DS-294 AC6 o opens the voice-pa team\'s Vercel usage page', VV.opened.join(' '), 'https://vercel.com/voice-pa/~/usage');
VV.ui.finish(0);
// forewatt is on ben-lavenders-projects, whose plan is shared: its own project only, no plan line.
const FW = await costsAt(null);
await FW.press('\x1b[B');
await FW.press('\x1b[B');
await FW.press('\r');
await FW.press('\x1b[B');
await FW.press('\x1b[B');
await FW.press('\r');
const FOREWATT = ['charged $0.11 by Vercel to forewatt in October, 1–26 · team ben-lavenders-projects', '', LINE_HEAD,
  vline('forewatt', '$0.08', '$0.03', '$0.11'), vline('total', '$0.08', '$0.03', '$0.11'), '', BUILDS_NOTE];
t('DS-294 AC5 forewatt on a shared team: its own project and no plan line, the header naming the team',
  `${FW.crumbs()} | ${block(FW, FOREWATT[0], FOREWATT.length)} | ${FW.frame().some((l) => /plan|yield-index/.test(l))}`,
  `desk-q › costs › forewatt › Vercel | ${FOREWATT.join('\n')} | false`);
FW.ui.finish(0);

// AC9: a repo with no cost sources.
const SO = screen({ kind: 'repo', slug: slug });
await sleep(20);
await SO.press('5');
t('DS-292 AC9 5 on a repo with no cost sources says how to add them', SO.frame().includes(Q.noCostSourcesFor('solo')) && Q.noCostSourcesFor('solo'), 'No cost sources for solo. /desk-setup costs adds them.');
SO.ui.finish(0);

// AC13: desk-q costs <repo>, piped, prints this screen as plain text.
const out292 = Q.run(['costs', 'voicepa'], { now: FIXED, costWith: noRead });
t('DS-292 AC13 desk-q costs voicepa prints the screen as plain text', `${/\x1b/.test(out292)} | ${out292}`, `false | ${[...VOICEPA, '', BUDGET_NOTE, '', 'Claude usage  no reading yet'].join('\n')}`);
t('DS-292 AC13 and pr-ninja\'s, its notes unwrapped', Q.run(['costs', 'pr-ninja'], { now: FIXED, costWith: noRead }), [...PR_NINJA, '', BUDGET_NOTE, CREDITS_NOTE, '', 'Claude usage  no reading yet'].join('\n'));
t('DS-292 AC13 and a repo with no cost sources says so', Q.run(['costs', 'solo'], { now: FIXED, costWith: noRead }).split('\n')[0], Q.noCostSourcesFor('solo'));
// A second AWS profile under voicepa, read today and since removed from costs.md.
const gone = fixture();
gone.aws.profiles['voicepa-old'] = { ...gone.aws.profiles['voicepa-admin'], profile: 'voicepa-old', lines: [{ service: 'Amazon EC2', used: 40, credits: 0, charged: 40 }], total: 40 };
t('DS-325 AC3 a profile removed from costs.md is in no supplier\'s figure', Q.supplierScreen([], 'voicepa', { now: FIXED, cache: gone, pinUsage: true }).split('\n').slice(0, VOICEPA.length).join('\n'), VOICEPA.join('\n'));
const awsPage = (cache) => JSON.stringify(Q.supplierPageParts([], 'voicepa', 'aws', { now: FIXED, cache }).head);
t('DS-293 AC10 (DS-325 AC3) the AWS screen leaves out a profile removed from costs.md, as the repo screen does', awsPage(gone), awsPage(fixture()));

// ---- DS-296: home's budget and credits notes
// Home on a cost reading and cost sources, each written to its own place.
const homeAt = async ({ cache = fixture(), costs = readFileSync(join(FIX, 'costs.md'), 'utf8'), columns = 104 } = {}) => {
  process.env.DESK_COST_DIR = join(T, `variant-${++variants}`);
  mkdirSync(process.env.DESK_COST_DIR);
  if (cache) writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify(cache));
  process.env.DESK_COSTS = join(T, `costs-${variants}.md`);
  if (costs) writeFileSync(process.env.DESK_COSTS, costs);
  const S = screen(undefined, columns);
  await sleep(20);
  return S;
};
const budgetSaved = (usd) => readFileSync(join(FIX, 'costs.md'), 'utf8').replace('| `actions-budget-usd` | `600` |', `| \`actions-budget-usd\` | \`${usd}\` |`);
// forewatt's AWS figure read today, so no figure is old.
const fresh = fixture();
Object.assign(fresh.aws.profiles.forewatt, { at: FIXED, failed: null });
// DS-357 AC5: home has no Charged line, with a reading, without one, or with no cost sources; the
// charges stay on Costs, and the bottom is a blank line, Claude usage, then the keys.
const H1 = await homeAt({ cache: fresh });
const f1 = H1.frame();
await H1.press('5');
const costsTotal = H1.frame().find((l) => /^ {2}total /.test(l))?.trim().split(/\s+/)[1] ?? null;
H1.ui.finish(0);
const H3 = await homeAt({ cache: null, costs: null });
const f3 = H3.frame();
H3.ui.finish(0);
const H4 = await homeAt({ cache: null });
const f4 = H4.frame();
H4.ui.finish(0);
t('DS-357 AC5 home has no Charged line, and Costs still has the total',
  `${[f1, f3, f4].map((f) => f.some((l) => l.startsWith('Charged '))).join()} ${costsTotal}`, 'false,false,false $899.97');
t('DS-357 AC6 home ends in a blank line, the Claude usage line, then the keys',
  [f1, f3, f4].map((f) => `${f[keysAt(f) - 2]}|${f[keysAt(f) - 1]?.startsWith('Claude usage  ')}`).join(), '|true,|true,|true');

// The fixture's Actions minutes are $617.96 on bigbenjoman: $2.56 of storage and pranicuk's other account are left out.
const H5 = await homeAt();
t('DS-296 AC5 a saved budget the Actions minutes reach: a ▲ budget note, amber',
  `${noteText(H5, '▲ budget')} | ${H5.raw().some((l) => l.includes(`${AMBER}▲ budget       `))}`, 'GitHub Actions budget used up: $617.96 of $600.00. | true');
t('DS-296 AC7 a ▲ credits note names who credits are covering',
  `${noteText(H5, '▲ credits')} | ${H5.raw().some((l) => l.includes(`${AMBER}▲ credits      `))}`,
  'AWS credits are covering $61.24 of use for pr-ninja and yield-index. It becomes a charge when they run out. | true');
const f10 = H5.frame();
const at10 = f10.findIndex((l) => l.slice(6).startsWith('▲ credits'));
t('DS-296 AC10 at 104 columns both notes fit, a note wrapping under its first line',
  `${f10.filter((l) => l.endsWith('…') || [...l].length > 104).length} | ${f10[at10 + 1]?.startsWith(`${' '.repeat(21)}charge when`)}`, '0 | true');
H5.ui.finish(0);

const H6 = await homeAt({ costs: budgetSaved('617.97') });
const H6n = await homeAt({ costs: budgetSaved('none') });
t('DS-296 AC6 under the budget, or with none saved, no budget note', `${noteText(H6, '▲ budget')} | ${noteText(H6n, '▲ budget')}`, 'null | null');
H6.ui.finish(0);
H6n.ui.finish(0);
const H6e = await homeAt({ costs: budgetSaved('617.96') });
t('DS-296 AC5 at the budget to the cent, the note', noteText(H6e, '▲ budget'), 'GitHub Actions budget used up: $617.96 of $617.96.');
H6e.ui.finish(0);
const nc = fixture();
for (const p of Object.values(nc.aws.profiles)) for (const l of p.lines ?? []) l.credits = 0;
const H7n = await homeAt({ cache: nc });
t('DS-296 AC7 with no credits covering use, no credits note', noteText(H7n, '▲ credits'), null);
H7n.ui.finish(0);

// AC8: the Costs tab, voicepa's screen and its GitHub screen carry the same note.
const H8 = await homeAt();
await H8.press('5');
const tab8 = noteText(H8, '▲ budget');
await H8.press('\r');
const repo8 = noteText(H8, '▲ budget');
await H8.press('\r');
const gh8 = `${H8.crumbs()} | ${noteText(H8, '▲ budget')}`;
t('DS-296 AC8 the Costs tab, a repo\'s screen and the GitHub screen carry the ▲ budget note', `${tab8} | ${repo8} | ${gh8}`,
  ['GitHub Actions budget used up: $617.96 of $600.00.', 'GitHub Actions budget used up: $617.96 of $600.00.',
    'desk-q › costs › voicepa › GitHub', 'GitHub Actions budget used up: $617.96 of $600.00.'].join(' | '));
H8.ui.finish(0);
process.env.DESK_COST_DIR = MAIN;
process.env.DESK_COSTS = env.DESK_COSTS;

// ---- DS-295: the AWS screen, each service in plain words, credits apart, and the credit balance
const svc = (plain, own, amount) => `  ${plain.padEnd(20)}${own.padEnd(18)}${amount.padStart(11)}`;
const credSvc = (plain, own, used, credits, charged) => `  ${plain.padEnd(20)}${own.padEnd(18)}${used.padStart(9)}${credits.padStart(11)}${charged.padStart(11)}`;
const FOREWATT_AWS = ['charged $119.10 by AWS to forewatt in October, 1–26 · account forewatt', '', svc('SERVICE', 'AWS NAME', 'CHARGED'),
  svc('Database', 'RDS', '$56.87'), svc('Containers', 'ECS', '$19.08'), svc('Logs and metrics', 'CloudWatch', '$11.98'), svc('Network', 'VPC', '$5.66'),
  svc('Workflows', 'Step Functions', '$3.08'), svc('File storage', 'S3', '$1.81'), svc('Container images', 'ECR', '$0.42'), svc('Secrets', 'Secrets Manager', '$0.34'),
  svc('API', 'API Gateway', '$0.01'), svc('Tax', 'Tax', '$19.85'), `  ${'total'.padEnd(38)}${'$119.10'.padStart(11)}`];
const PR_NINJA_AWS = ['charged $0.00 by AWS to pr-ninja in October, 1–26 · account prninja-admin', '', credSvc('SERVICE', 'AWS NAME', 'USED', 'CREDITS', 'CHARGED'),
  credSvc('Database', 'RDS', '$19.25', '−$19.25', '$0.00'), credSvc('Logs and metrics', 'CloudWatch', '$6.78', '−$6.78', '$0.00'),
  credSvc('Network', 'VPC', '$3.20', '−$3.20', '$0.00'), credSvc('Container images', 'ECR', '$2.50', '−$2.50', '$0.00'),
  credSvc('total', '', '$31.73', '−$31.73', '$0.00')];
const FULL_COVER = "Credits cover all $31.73 of this month's use so far. It becomes a charge when they run out.";
const NO_BALANCE = "Credit left is unknown: AWS doesn't report it. Add the balance and end date in desk-setup.";
// The AWS screen as plain lines, on a reading and the cost sources at DESK_COSTS.
const awsText = (name, cache = fixture()) => { const p = Q.supplierPageParts([], name, 'aws', { now: FIXED, cache }); return [...p.head, ...p.foot].map((l) => (typeof l === 'string' ? l : l.line)); };
const note = (lines, tag) => lines.find((l) => l.slice(6).startsWith(tag))?.slice(21) ?? null;

// forewatt read today, so its charged line ends where the board's does.
const FA = await costsAt(fresh);
await FA.press('\x1b[B');
await FA.press('\x1b[B');
await FA.press('\r');
const repoAws = cents(supRaw(FA, 'AWS').replace(ANSI, '').slice(36, 47).trim());
await FA.press('\r');
const ffa = FA.frame();
t('DS-295 AC1 enter on AWS: desk-q › costs › forewatt › AWS, the charged line and a SERVICE / AWS NAME / CHARGED table, largest first, Tax last, a total row',
  `${FA.crumbs()} | ${FA.tabOn()}\n${block(FA, FOREWATT_AWS[0], FOREWATT_AWS.length)}`, `desk-q › costs › forewatt › AWS | 5 Costs\n${FOREWATT_AWS.join('\n')}`);
t('DS-295 AC2 AWS NAME is grey', ['RDS', 'CloudWatch', 'Tax'].every((n) => FA.raw().some((l) => l.includes(`${GREY}${n}  `))), true);
const awsHead = ffa.indexOf(FOREWATT_AWS[2]), awsTot = ffa.findIndex((l) => l.startsWith('  total '));
const awsRows = ffa.slice(awsHead + 1, awsTot).map((l) => cents(l.slice(40).trim()));
const awsTotal = cents(ffa[awsTot]?.slice(40).trim() ?? 'NaN');
t('DS-295 AC4 the rows sum to the total row and to the AWS row on forewatt\'s screen, in cents',
  `${awsRows.length} ${awsRows.reduce((a, c) => a + c, 0) === awsTotal} ${awsTotal === repoAws} ${repoAws}`, '10 true true 11910');
t('DS-295 AC11 at 104 columns no line is cut or wider, and the Claude usage line sits above the keys',
  `${ffa.filter((l) => l.endsWith('…') || [...l].length > 104).length} ${ffa[keysAt(ffa) - 1]?.startsWith('Claude usage  ')} ${ffa[keysAt(ffa) - 2]}`, '0 true ');
t('DS-295 AC10 the keys say o opens Cost Explorer', ffa.slice(keysAt(ffa)).join(' ').includes('o open Cost Explorer'), true);
await FA.press('o');
t('DS-295 AC10 o opens AWS Cost Explorer', FA.opened.join(' '), 'https://console.aws.amazon.com/costmanagement/home#/cost-explorer');
FA.ui.finish(0);
process.env.DESK_COST_DIR = MAIN;

// AC3: a service desk has no plain name for reads as AWS names it, with no AWS NAME; SERVICE widens to fit it.
const EC2 = 'Amazon Elastic Compute Cloud - Compute';
t('DS-295 AC3 a service with no plain name in desk shows AWS\'s own', awsText('voicepa').slice(3, 5).join('\n'),
  [`  ${EC2.padEnd(40)}${''.padEnd(18)}${'$1.33'.padStart(11)}`, `  ${'Tax'.padEnd(40)}${'Tax'.padEnd(18)}${'$0.26'.padStart(11)}`].join('\n'));

// AC5, AC6, AC8: pr-ninja on credits, with no balance saved.
const PN = await costsAt(null);
await PN.press('\x1b[B');
await PN.press('\r');
await PN.press('\x1b[B');
await PN.press('\x1b[B');
await PN.press('\r');
t('DS-295 AC5 pr-ninja on credits: USED, CREDITS and CHARGED columns, credits as negatives', `${PN.crumbs()}\n${block(PN, PR_NINJA_AWS[0], PR_NINJA_AWS.length)}`,
  `desk-q › costs › pr-ninja › AWS\n${PR_NINJA_AWS.join('\n')}`);
t('DS-295 AC5 USED is amber', ['$19.25', '$31.73'].every((a) => PN.raw().some((l) => l.includes(`${AMBER}${a.padStart(9)}`))), true);
t('DS-295 AC6 credits covering all of the month\'s use: the ▲ credits note, amber', `${noteText(PN, '▲ credits')} | ${PN.raw().some((l) => l.includes(`${AMBER}▲ credits      `))}`, `${FULL_COVER} | true`);
t('DS-295 AC8 no balance saved: a grey ◌ balance note', `${noteText(PN, '◌ balance')} | ${PN.raw().some((l) => l.includes(`${GREY}◌ balance      `))}`, `${NO_BALANCE} | true`);
const fpn = PN.frame();
t('DS-295 AC11 pr-ninja at 104 columns: no line cut or wider, the Claude usage line above the keys',
  `${fpn.filter((l) => l.endsWith('…') || [...l].length > 104).length} ${fpn[keysAt(fpn) - 1]?.startsWith('Claude usage  ')}`, '0 true');
PN.ui.finish(0);

// AC7: credits covering part of the month's use.
const part = fixture();
Object.assign(part.aws.profiles['prninja-admin'].lines[0], { credits: 10, charged: 9.25 });
part.aws.profiles['prninja-admin'].total = 9.25;
const p7 = awsText('pr-ninja', part);
t('DS-295 AC7 credits covering part of the month\'s use: the note says how much, and the table charges the rest',
  `${note(p7, '▲ credits')} | ${p7[3]} | ${p7[0].startsWith('charged $9.25 ')}`,
  `Credits covered $22.48 of $31.73 of this month's use so far. The rest was charged. | ${credSvc('Database', 'RDS', '$19.25', '−$10.00', '$9.25')} | true`);

// AC9: a balance and end date saved in setup.
process.env.DESK_COSTS = join(T, 'costs-balance.md');
writeFileSync(process.env.DESK_COSTS, readFileSync(join(FIX, 'costs.md'), 'utf8')
  .replace('| `prninja-admin` | `none` | `none` | `none` |', '| `prninja-admin` | `250` | `2027-03-31` | `2026-10-20` |'));
const p9 = awsText('pr-ninja');
t('DS-295 AC9 a saved balance: the ◌ balance note says what was entered and when, and when it ends',
  `${note(p9, '◌ balance')} | ${note(p9, '▲ credits')}`, `Credit left was $250.00 on 20 Oct 2026, ending 31 Mar 2027. | ${FULL_COVER}`);
process.env.DESK_COSTS = env.DESK_COSTS;
t('DS-295 a name with no credits has no credits or balance note', `${note(awsText('forewatt'), '▲ credits')} ${note(awsText('forewatt'), '◌ balance')}`, 'null null');

// ---- AC10: sources set up, no reading yet
copyFileSync(join(FIX, 'costs.md'), env.DESK_COSTS);
process.env.DESK_COST_DIR = join(T, 'no-reading');
const S10 = screen();
await sleep(20);
await S10.press('5');
t('AC10 with sources and no reading, the screen says so', S10.frame().includes(Q.NO_COST_READING) && Q.NO_COST_READING, 'No cost reading yet. desk-q reads them in the background.');
S10.ui.finish(0);
// A first reading whose every call failed has a period and no figure: still no reading, never $0.00.
process.env.DESK_COST_DIR = join(T, 'failed-reading');
mkdirSync(process.env.DESK_COST_DIR);
const failed = { at: FIXED, why: 'not signed in' };
const october = { year: 2026, month: 10, from: '2026-10-01', to: '2026-10-26' };
writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify({
  github: { at: FIXED, period: october, repos: { 'bigbenjoman/voicepa': { name: 'voicepa', failed } }, shared: { bigbenjoman: { failed } } },
  vercel: { at: FIXED, period: october, teams: { team_ben: { team: 'ben-lavenders-projects', plan: 'pro', owner: null, failed } }, names: {}, shared: 0 },
}));
const S10f = screen();
await sleep(20);
await S10f.press('5');
t('AC10 a first reading whose every call failed reads as no reading, not $0.00',
  `${S10f.frame().includes(Q.NO_COST_READING)} ${S10f.frame().some((l) => l.startsWith('charged '))}`, 'true false');
S10f.ui.finish(0);
// A Vercel reading that worked and charged nothing writes the same totals, but its team holds lines.
writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify({
  vercel: { at: FIXED, period: october, teams: { team_ben: { team: 'ben-lavenders-projects', plan: 'hobby', owner: null, at: FIXED, total: 0, failed: null,
    lines: [{ kind: 'plan', label: 'Hobby', name: null, charged: 0 }] } }, names: {}, shared: 0 },
}));
const S10z = screen();
await sleep(20);
await S10z.press('5');
t('AC10 a reading that worked and charged nothing reads $0.00, not as no reading',
  S10z.frame().find((l) => l.startsWith('charged ')) ?? null, 'charged $0.00 in October, 1–26 │ Vercel $0.00');
S10z.ui.finish(0);
// AWS reads each profile on its own day: a profile that failed first time has no figure, and one
// whose last good figures are from September is left out of October's. Each profile is the one
// costs.md lists, as one it doesn't is in no total.
const awsProfile = (name, period, total, profile = name) => ({ profile, name, repo: null, credit: null, at: FIXED, period, total, failed: null,
  lines: [{ service: 'Amazon Simple Storage Service', used: total, credits: 0, charged: total }] });
writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify({
  aws: { at: FIXED, profiles: {
    'voicepa-admin': awsProfile('voicepa', october, 1.59, 'voicepa-admin'),
    forewatt: awsProfile('forewatt', { year: 2026, month: 9, from: '2026-09-01', to: '2026-09-30' }, 119.1),
    fansurge: { profile: 'fansurge', name: 'fansurge', repo: null, credit: null, failed },
  } },
}));
const S10a = screen();
await sleep(20);
await S10a.press('5');
const f10a = S10a.frame();
t('AC10 AWS counts only the profiles read for this month',
  `${f10a.find((l) => l.startsWith('charged '))} | ${f10a.filter((l) => /^[ ›] (forewatt|fansurge) /.test(l)).map((l) => l.slice(1).trim().split(/\s+/).slice(0, 2).join(' ')).join(', ')}`,
  'charged $1.59 in October, 1–26 │ AWS $1.59 | fansurge –, forewatt –');
S10a.ui.finish(0);

// ---- issue-1425: every mode starts the reading, and a source that can't be read says why
// AC1: plain, --json and the full screen opened on Costs each run the check, the screen at once.
costChecks.length = 0;
Q.run(['costs'], { now: FIXED, costWith: noRead });
Q.run(['costs', 'voicepa'], { now: FIXED, costWith: noRead });
Q.run(['--json', 'costs'], { now: FIXED, costWith: noRead });
t('issue-1425 AC1 desk-q costs, plain, for a name and --json, each runs the cost check', costChecks.join(), [FIXED, FIXED, FIXED].join());
costChecks.length = 0;
Q.run(['--json', 'usage'], { now: FIXED, costWith: noRead });
t('issue-1425 AC1 a view other than Costs runs no check', costChecks.length, 0);
const in1425 = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
const out1425 = { buf: '', columns: 104, rows: 50, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ui1425 = Q.interactive({ input: in1425, output: out1425, start: { kind: 'costs' }, exit() {}, refreshMs: 600000, probeMs: 600000, clock: () => FIXED,
  probeWith: async () => ({ ran: false }), costWith: noRead });
t('issue-1425 AC1 the full screen opened on Costs runs the check at once, not at its timer\'s first tick', costChecks.join(), String(FIXED));
ui1425.finish(0);
let threw1425 = null;
try { Q.run(['costs'], { now: FIXED, costWith: () => { throw new Error('spawn failed'); } }); } catch (e) { threw1425 = e.message; }
t('issue-1425 AC1 a check that throws still prints Costs', threw1425, null);

// AC2 and AC3: a GitHub account gh is not signed in to, and a Vercel team whose billing the login can't see.
process.env.DESK_COSTS = join(T, 'costs-1425.md');
writeFileSync(process.env.DESK_COSTS, ['# Cost sources', '', '## GitHub', '', '| Name | Repo | GitHub repo | Account | Readable |', '|---|---|---|---|---|',
  '| `sophos` | `none` | `Sophos-Education/site` | `Sophos-Education` | `no` |', '| `sophos-api` | `none` | `Sophos-Education/api` | `Sophos-Education` | `no` |', '',
  '## Vercel', '', '| Name | Repo | Team id | Team | Plan | Plan shared | Projects |', '|---|---|---|---|---|---|---|',
  '| `sophos` | `none` | `team_soph` | `sophos-education` | `pro` | `no` | `site` |', ''].join('\n'));
process.env.DESK_COST_DIR = join(T, 'unreadable-1425');
mkdirSync(process.env.DESK_COST_DIR);
const cant = (name) => ({ name, cantRead: { account: 'Sophos-Education' } });
const github1425 = { at: FIXED, period: october, repos: { 'Sophos-Education/site': cant('sophos'), 'Sophos-Education/api': cant('sophos-api') }, shared: {}, login: 'av-rx' };
const vercel1425 = { at: FIXED, period: october, teams: { team_soph: { team: 'sophos-education', plan: 'pro', owner: 'sophos', failed: { at: FIXED, why: 'HTTP 404' } } }, names: {}, shared: 0 };
const write1425 = (cache) => writeFileSync(join(process.env.DESK_COST_DIR, 'cache.json'), JSON.stringify(cache));
const GH_NOTE = 'note  ◌ GitHub Sophos-Education  Billing not readable from av-rx. Sign in to Sophos-Education with desk-env logins.';
const VC_NOTE = '      ◌ Vercel sophos-education  No billing access (HTTP 404). Use a login with billing access to sophos-education.';
write1425({ github: github1425, vercel: vercel1425 });
const all1425 = Q.run(['costs'], { now: FIXED, costWith: noRead }).split('\n');
t('issue-1425 AC3 every source unreadable: one line at the top says so, not that a reading is pending',
  `${all1425[0]} | ${all1425.includes(Q.NO_COST_READING)}`, `${Q.NO_COST_READABLE} | false`);
t('issue-1425 AC2 each unreadable source says why and what would fix it, the account once for both its repos', all1425.slice(1, 4).join('\n'), ['', GH_NOTE, VC_NOTE].join('\n'));
t('issue-1425 AC2 a name\'s own Costs say the same for its sources', Q.run(['costs', 'sophos'], { now: FIXED, costWith: noRead }).split('\n').slice(0, 4).join('\n'),
  [Q.NO_COST_READABLE, '', GH_NOTE, VC_NOTE].join('\n'));
const json1425 = JSON.parse(Q.run(['--json', 'costs'], { now: FIXED, costWith: noRead }));
t('issue-1425 AC2 --json carries the same lines', `${json1425.charges} | ${json1425.lines.head.join('\n')}`, `null | ${[Q.NO_COST_READABLE, '', GH_NOTE, VC_NOTE].join('\n')}`);
// A Vercel team just added, with no record yet beside the one that can't be read: still to come.
const costs1425 = readFileSync(process.env.DESK_COSTS, 'utf8');
writeFileSync(process.env.DESK_COSTS, costs1425.replace('`site` |\n', '`site` |\n| `newco` | `none` | `team_new` | `newco` | `pro` | `no` | `web` |\n'));
const new1425 = Q.run(['costs'], { now: FIXED, costWith: noRead }).split('\n');
t('issue-1425 AC3 a source with no record yet keeps the reading pending, though its supplier was read', `${new1425[0]} | ${new1425.includes(VC_NOTE)}`, `${Q.NO_COST_READING} | true`);
writeFileSync(process.env.DESK_COSTS, costs1425);
// GitHub read, Vercel not yet: a reading is still to come, and the account that can't be read still says why.
write1425({ github: github1425 });
const some1425 = Q.run(['costs'], { now: FIXED, costWith: noRead }).split('\n');
t('issue-1425 AC3 with a supplier not read yet, the reading is pending, and the unreadable source still says why',
  some1425.slice(0, 3).join('\n'), [Q.NO_COST_READING, '', GH_NOTE].join('\n'));
// Vercel read with figures, GitHub still unreadable: the figures show, and a note per name says why.
write1425({ github: { ...github1425, login: undefined }, vercel: { ...vercel1425, teams: { team_soph: { team: 'sophos-education', plan: 'pro', owner: 'sophos', at: FIXED, total: 20, failed: null,
  lines: [{ kind: 'project', project: 'site', name: 'sophos', charged: 20 }] } }, names: { sophos: 20 }, shared: 0 } });
const fig1425 = Q.run(['costs'], { now: FIXED, costWith: noRead }).split('\n');
t('issue-1425 AC2 beside figures, each name the unreadable account bills gets a note saying why and the fix', fig1425.filter((l) => l.includes('◌ sophos')).join('\n'), [
  "note  ◌ sophos       Its GitHub bill can't be read: billing not readable from the signed-in account. Sign in to Sophos-Education with desk-env logins.",
  "      ◌ sophos-api   Its GitHub bill can't be read: billing not readable from the signed-in account. Sign in to Sophos-Education with desk-env logins."].join('\n'));
const text1425 = (ls) => ls.map((l) => (typeof l === 'string' ? l : l.line)).join('\n');
const page1425 = Q.supplierPageParts([], 'sophos', 'github', { now: FIXED });
t('issue-1425 AC2 the GitHub page of a name with figures elsewhere says why and the fix', text1425(page1425.foot),
  ['', "note  ◌ GitHub       Its bill can't be read: billing not readable from the signed-in account. Sign in to Sophos-Education with desk-env logins."].join('\n'));
write1425({ github: github1425, vercel: vercel1425 });
t('issue-1425 AC3 a supplier page with every source unreadable says so at the top', text1425(Q.supplierPageParts([], 'sophos', 'vercel', { now: FIXED }).head.slice(0, 3)),
  [Q.NO_COST_READABLE, '', '      ◌ Vercel sophos-education  No billing access (HTTP 404). Use a login with billing access to sophos-education.'.replace(/^ {6}/, 'note  ')].join('\n'));
process.env.DESK_COSTS = env.DESK_COSTS;
process.env.DESK_COST_DIR = MAIN;

// ---- AC9: no cost sources on the machine
process.env.DESK_COSTS = join(T, 'no-costs.md');
const S9 = screen();
await sleep(20);
await S9.press('5');
t('AC9 with no cost sources, the screen says how to add them', S9.frame().includes(Q.NO_COST_SOURCES) && Q.NO_COST_SOURCES, 'No cost sources set up. /desk-setup costs adds them.');
t('AC9 and still carries the Claude usage line', S9.frame().some((l) => l.startsWith('Claude usage  ')), true);
S9.ui.finish(0);

console.log(fails ? `${fails} FAILED` : 'all desk-q costs checks passed');
process.exit(fails ? 1 : 0);
