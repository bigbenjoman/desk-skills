// suite: control-plane report (dollars and calls per control-plane caller per day, checked against its records)
// layer: L2
// covers: desk/bin/control-plane-report.mjs desk/bin/control-plane-records.mjs desk/bin/prompt-openings.mjs
// control-plane-report.mjs on fixtures/control-plane/files.txt, unpacked into a scratch folder: two Claude
// logins' transcripts, one Codex login's session logs, a state folder's records and the probe logs, for
// 2 to 8 Nov 2026.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rangeWindow } from '../desk/bin/cache-report.mjs';
import { controlPlane, daysOf, reconcile, reportText, windowOf } from '../desk/bin/control-plane-report.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-control-plane-');
const unpack = (into) => {
  const text = readFileSync(new URL('./fixtures/control-plane/files.txt', import.meta.url), 'utf8');
  for (const part of text.split(/^=== /m).slice(1)) {
    const [path, ...body] = part.split('\n');
    mkdirSync(dirname(join(into, path)), { recursive: true });
    writeFileSync(join(into, path), `${body.filter((l) => l && !l.startsWith('# ')).join('\n').replaceAll('{{T}}', into)}\n`);
  }
};
unpack(T);

// The logins as the subscriptions file names them, so each probe log is found by its login's name. Set
// before the report reads either; the modules read both at call time.
const SUBS = join(T, 'subs.md');
writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| \`claude\` | \`a\` | \`${T}/a\` | \`in rotation\` |\n| \`claude\` | \`b\` | \`${T}/b\` | \`in rotation\` |\n| \`codex\` | \`c\` | \`${T}/codex\` | \`in rotation\` |\n`);
process.env.DESK_SUBSCRIPTIONS = SUBS;
const WORLD = { dirs: [join(T, 'a/projects'), join(T, 'b/projects')], worktrees: ['/x/repo-worktrees'], codexDirs: [join(T, 'codex')], usage: join(T, 'usage'), states: [join(T, 'state')] };
const report = (range, over = {}) => controlPlane({ window: rangeWindow('window', range), ...WORLD, ...over });
const rep = report('2026-11-02..2026-11-08');
const text = reportText(rep);

const day = (d) => rep.days.find((x) => x.day === `2026-11-0${d}`);
const row = (d, caller) => day(d).rows.find((r) => r.caller === caller);
const cents = (n) => (n == null ? n : Math.round(n * 100) / 100);
const figures = (d, caller) => { const r = row(d, caller); return r && [r.calls, cents(r.usd)]; };
const check = (d, caller) => { const c = row(d, caller)?.check; return c && [c.state, c.why]; };

// ---- AC1: dollars and calls per caller per day, each caller by name
t('AC1 3 Nov lists each caller by name', day(3).rows.map((r) => r.caller), ['triage', 'decider', 'follow-steps', 'investigator', 'epic planning', 'dispute judge', 'review misses', 'usage probe',
  'codex: dispute judge', 'codex: fix diagnosis', 'codex: other', 'codex: review']);
t('AC1 a request logged twice counts once, at its final output', figures(3, 'decider'), [1, 1]);
t('AC1 a session\'s subagents are its own call\'s', figures(3, 'follow-steps'), [1, 0.5]);
t('AC1 both triage passes are calls', figures(3, 'triage'), [2, 0.2]);
t('AC1 a call in the second login counts', figures(4, 'decider'), [1, 1]);
t('AC1 the dispute judge in a worktree is not a worker', figures(3, 'dispute judge'), [1, 1]);
t('AC1 the table prints the day, caller, calls and dollars', /^ {2}2026-11-05\s+triage\s+1\s+\$0\.10 /m.test(text) && /^ {2}\s+decider\s+2\s+\$2\.00\s+1\s+\$1\.00 {2}not reconciled: /m.test(text), true);
t('AC1 and each caller\'s total and dollars a day, over the 6 days with transcripts', /^ {2}decider\s+6\s+\$6\.00\s+\$1\.00$/m.test(text), true);

// ---- AC2: the decider against its result files and session rows
t('AC2 matching counts and dollars reconcile', check(3, 'decider'), ['reconciled', null]);
t('AC2 a gap over 5% does not, with both figures', check(4, 'decider'), ['not reconciled', '$1.00 in transcripts, $0.80 recorded']);
t('AC2 a count mismatch does not, with both counts', check(5, 'decider'), ['not reconciled', '2 call(s) in transcripts, 1 recorded; $2.00 in transcripts, $1.00 recorded']);
t('AC2 a session row stands in for a removed result file, and a 2% gap reconciles', check(6, 'decider'), ['reconciled', null]);
const recs = { decider: { calls: [], oldest: 0, latest: new Map() } };
const gap = (spent) => reconcile('decider', [{ id: 'x', at: 1, usd: spent }], [{ session: 'x', at: 1, usd: 1 }], recs).state;
t('AC2 5% either way is within the gap, past it is not', [0.9501, 1.0499, 0.94, 1.06].map(gap), ['reconciled', 'reconciled', 'not reconciled', 'not reconciled']);
t('AC2 a recorded call with no cost says so', reconcile('decider', [{ id: 'x', at: 1, usd: 1 }], [{ session: 'x', at: 1, usd: null }], recs).why, '$1.00 in transcripts, no cost recorded; 1 recorded with no cost');

// ---- AC3: follow-steps and investigators against their result files
t('AC3 follow-steps reconcile', check(3, 'follow-steps'), ['reconciled', null]);
t('AC3 follow-steps with a dollar gap', check(4, 'follow-steps'), ['not reconciled', '$0.50 in transcripts, $1.00 recorded']);
t('AC3 investigators reconcile', check(3, 'investigator'), ['reconciled', null]);
t('AC3 investigators with a dollar gap', check(5, 'investigator'), ['not reconciled', '$0.50 in transcripts, $0.40 recorded']);

// ---- AC4: triage's count against its stream logs and call records
t('AC4 both passes in the log and the call record reconcile', check(3, 'triage'), ['reconciled', null]);
t('AC4 a call record past the transcripts does not, with both counts', check(4, 'triage'), ['not reconciled', '1 call(s) in transcripts, 2 recorded']);

// ---- AC5: the probe's count against each login's log
t('AC5 a login\'s probe in its log reconciles', check(3, 'usage probe'), ['reconciled', null]);
t('AC5 a probe logged with no transcript is listed and does not', [figures(5, 'usage probe'), check(5, 'usage probe')], [[0, 0], ['not reconciled', '0 call(s) in transcripts, 1 recorded']]);

// ---- AC6: pruned, neither a mismatch nor reconciled
t('AC6 a day older than every decider record is pruned', check(2, 'decider'), ['pruned', 'the record of 1 of 1 call(s) removed']);
t('AC6 an investigator record a later look overwrote is pruned', check(4, 'investigator'), ['pruned', 'the record of 1 of 1 call(s) overwritten']);
t('AC6 a triage log that was removed is pruned', check(5, 'triage'), ['pruned', 'the record of 1 of 1 call(s) removed']);
t('AC6 a probe log a later probe overwrote is pruned', check(4, 'usage probe'), ['pruned', 'the record of 1 of 1 call(s) overwritten']);
t('AC6 a pruned day still prints its transcript figures, and no recorded ones', /^ {2}2026-11-02\s+decider\s+1\s+\$1\.00\s+-\s+- {2}pruned: /m.test(text), true);

// ---- AC7: no record of its own
t('AC7 callers with no record are unknown, with their figures', ['epic planning', 'review misses', 'dispute judge'].map((c) => [...figures(3, c), ...check(3, c)]), Array(3).fill([1, 1, 'unknown', null]));

// ---- AC8: other, never dropped
t('AC8 both unknown sessions count, the one with no request too', [...figures(6, 'other'), ...check(6, 'other')], [2, 1, 'unknown', null]);
t('AC8 each is listed by the first line of its prompt', ['$1.00  Summarise the overnight failures  (/x/tools)', '$0.00  List the open branches  (/x/tools)'].map((l) => text.includes(l)), [true, true]);

// ---- AC9: Codex
t('AC9 the Codex dispute judge, wherever it ran, at its readings\' dollars', [...figures(3, 'codex: dispute judge'), ...check(3, 'codex: dispute judge')], [1, 0.5, 'unknown', null]);
t('AC9 with no reading its dollars are unknown', [figures(3, 'codex: fix diagnosis'), figures(3, 'codex: review')], [[1, null], [1, null]]);
t('AC9 and print as unknown', /^ {2}\s+codex: fix diagnosis\s+1\s+unknown\s+-\s+- {2}unknown$/m.test(text), true);
t('AC9 a review row with no session log is listed by its role', figures(4, 'codex: refuter'), [1, null]);
t('AC9 a call nothing names is listed by its prompt, and a person\'s is not', [figures(3, 'codex: other'), text.includes('unknown  Explain this error  (/x/repo)'), text.includes('hello')], [[1, null], true, false]);
t('AC9 a worker\'s own are left out, and said', [rep.inWorktrees, text.includes('2 Codex call(s) made in a worktrees folder left out')], [2, true]);

// ---- AC10: missing, not zero
t('AC10 a day with no transcript is missing', [day(8).missing, /^ {2}2026-11-08\s+-\s+-\s+-\s+-\s+- {2}missing: no transcript under any login$/m.test(text)], [true, true]);
t('AC10 a day with only a worker and a person has no calls, and is not missing', [day(7).missing, /^ {2}2026-11-07\s+-\s+0 .*no control-plane calls$/m.test(text)], [false, true]);
t('a line that is not JSON is counted', rep.skipped, 1);
t('a subagent whose session\'s transcript is gone is listed, not dropped', (() => {
  const G = join(T, 'gone');
  unpack(G);
  rmSync(join(G, 'a/projects/-repo/fol-1.jsonl'));
  return controlPlane({ window: rangeWindow('window', '2026-11-03..2026-11-03'), ...WORLD, dirs: [join(G, 'a/projects')], states: [join(G, 'state')] }).other[0].prompt;
})(), 'Read the log');

// ---- the window
t('the default window is 14 local days, today included', daysOf(windowOf([], new Date(2026, 10, 20, 15).getTime())).filter((_, i, a) => i === 0 || i === a.length - 1).concat(daysOf(windowOf([], new Date(2026, 10, 20, 15).getTime())).length), ['2026-11-07', '2026-11-20', 14]);
t('a comparison of two windows is refused', windowOf(['--before', '2026-11-01..2026-11-02', '--after', '2026-11-03..2026-11-04']), null);

// ---- the CLI finds the logins, the repos' worktrees and the state folders itself
const CONFIG = join(T, 'config');
mkdirSync(join(CONFIG, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(CONFIG, 'repos', 'acme__widgets', 'config.md'), '## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | `/x/repo` |\n');
const HOME = join(T, 'home');
mkdirSync(HOME);
const cli = (args) => spawnSync('node', [fileURLToPath(new URL('../desk/bin/control-plane-report.mjs', import.meta.url)), ...args],
  { cwd: T, env: { ...process.env, HOME, DESK_SUBSCRIPTIONS: SUBS, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', DESK_CONFIG_ROOT: CONFIG, DESK_USAGE_DIR: join(T, 'usage'), DESK_AUTOPILOT_STATE: join(T, 'state') }, encoding: 'utf8' });
const out = cli(['--since', '2026-11-02', '--until', '2026-11-08']);
t('the CLI prints the same report', [out.status, out.stdout.trim() === text || out.stderr || out.stdout], [0, true]);
t('a window that does not parse is a usage error', cli(['--since', 'last week']).status, 2);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
