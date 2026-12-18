// suite: cache report (prompt-cache tokens and dollars per caller, from session transcripts)
// layer: L2
// covers: desk/bin/cache-report.mjs
// cache-report.mjs on fixture transcripts in a scratch HOME with two Claude logins: one session per
// caller, a sidechain request, a request logged on two lines, a line that is not JSON, a session no
// caller claims, a caller with both TTLs, and a before and an after window.
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cacheReport, callerOf, callerView, liveFile, listingsFile, requestOf, requestUsd, rangeWindow, shares, windowsFromArgs, windowText, compareText, worktreeDirs } from '../desk/bin/cache-report.mjs';
import { DECIDER_OPENING } from '../desk/bin/decider.mjs';
import * as O from '../desk/bin/prompt-openings.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = fileURLToPath(new URL('../desk/bin/', import.meta.url));

const T = scratch('desk-cache-');
const HOME = join(T, 'home');
const A = join(HOME, '.claude', 'projects', '-repo');
const B = join(HOME, '.claude-logins', 'b', 'projects', '-repo');
mkdirSync(A, { recursive: true });
mkdirSync(B, { recursive: true });
const SUBS = join(T, 'subs.md');
writeFileSync(SUBS, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `a` | `~/.claude` | `in rotation` |\n| `claude` | `b` | `~/.claude-logins/b` | `in rotation` |\n');
// Two repo configs: one whose worktrees sit beside its root (`/x/repo-worktrees`), one with its own folder.
const CONFIG = join(T, 'config');
const repoConfig = (slug, rows) => {
  mkdirSync(join(CONFIG, 'repos', slug), { recursive: true });
  writeFileSync(join(CONFIG, 'repos', slug, 'config.md'), ['## 2. Paths', '| Field | Value |', '|---|---|', ...rows, ''].join('\n'));
};
repoConfig('acme__widgets', ['| Primary repo root | `/x/repo` |']);
repoConfig('acme__gadgets', ['| Primary repo root | `/y/gadgets` |', '| Worktrees directory | `/y/trees/` |']);
const WORKTREES = worktreeDirs(CONFIG);

const at = (d, h = 10) => new Date(2026, 10, d, h).toISOString();
const user = (prompt, { cwd = '/x/repo', entrypoint = 'sdk-cli' } = {}) => ({ type: 'user', cwd, entrypoint, message: { role: 'user', content: prompt } });
// One request: its usage, the TTL it asked for, and the model and day.
const req = (id, { day = 3, model = 'claude-opus-5-5', ttl = '1h', uncached = 10, w1h = 0, w5m = 0, read = 0, output = 0, side = false } = {}) => ({
  type: 'assistant', requestId: id, timestamp: at(day), isSidechain: side, promptCacheRequested: ttl,
  message: { model, usage: { input_tokens: uncached, cache_creation_input_tokens: w1h + w5m, cache_read_input_tokens: read, output_tokens: output,
    cache_creation: { ephemeral_1h_input_tokens: w1h, ephemeral_5m_input_tokens: w5m } } },
});
const session = (dir, name, lines) => writeFileSync(join(dir, `${name}.jsonl`), `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);

// In the window 1 to 14 Nov.
const r1 = req('t1', { ttl: '5m', w5m: 1000, output: 50 });
// The same request on two lines, the first with the output so far.
session(A, 'triage', [user('Triage ticket DS-1 in acme/widgets.'), { ...r1, message: { ...r1.message, usage: { ...r1.message.usage, output_tokens: 3 } } }, r1, '{not json']);
session(A, 'challenge', [user('A first triage pass put ticket DS-1 in lane C, which means'), req('t2', { w1h: 400 })]);
session(A, 'worker', [user('You are desk-ticket', { cwd: '/x/repo-worktrees/DS-1' }), req('w1', { model: 'claude-sonnet-5-5', w1h: 2000, read: 8000 }),
  req('s1', { model: 'claude-haiku-5-5', w5m: 100, side: true })]);
session(A, 'probe', [user('Reply with: ok'), req('p1', { model: 'claude-haiku-5-5', ttl: '5m', w5m: 300 })]);
session(A, 'interactive', [user('fix this', { cwd: '/x/repo-worktrees/DS-2', entrypoint: 'cli' }), req('i1', { read: 500 })]);
session(A, 'unknown', [user('hello'), req('o1', { uncached: 7 })]);
session(B, 'decider', [user(`${DECIDER_OPENING}acme__widgets. A pass has just exited`), req('d1', { ttl: '5m', w5m: 600, read: 200 })]);
// After the window, 20 Nov: the same callers on the 5-minute cache.
session(A, 'triage-later', [user('Triage ticket DS-2 in acme/widgets.'), req('t3', { day: 20, ttl: '5m', w5m: 1000 })]);
session(B, 'decider-later', [user(`${DECIDER_OPENING}acme__widgets.`), req('d2', { day: 20, ttl: '5m', w5m: 300 }), req('d3', { day: 20, ttl: '5m', w5m: 300 })]);

const WINDOW = rangeWindow('window', '2026-11-01..2026-11-14');
const DIRS = [join(HOME, '.claude', 'projects'), join(HOME, '.claude-logins', 'b', 'projects')];
const rep = cacheReport({ dirs: DIRS, windows: [WINDOW], worktrees: WORKTREES });
const row = (c, r = rep) => { const x = r.windows[0].rows[c]; return [x.sessions.size, x.requests, x.uncached, x.w1h, x.w5m, x.read]; };

// ---- attribution
t('the worktrees folders: beside the repo root, or the configured one', WORKTREES, ['/y/trees', '/x/repo-worktrees']);
t('a probe prompt is the usage probe', callerOf({ prompt: 'Reply with: ok', entrypoint: 'sdk-cli' }, WORKTREES), 'usage probe');
t('an interactive session in a worktree is interactive, not a worker', callerOf({ prompt: 'x', cwd: '/x/repo-worktrees/K', entrypoint: 'cli' }, WORKTREES), 'interactive');
t('a headless session in a worktree is a worker', callerOf({ prompt: 'x', cwd: '/x/repo-worktrees/K', entrypoint: 'sdk-cli' }, WORKTREES), 'worker');
t('so is one in a configured worktrees folder of another name', callerOf({ prompt: 'x', cwd: '/y/trees/K', entrypoint: 'sdk-cli' }, WORKTREES), 'worker');
t('a headless session in a folder no repo runs workers in is other', callerOf({ prompt: 'x', cwd: '/z/other-worktrees/K', entrypoint: 'sdk-cli' }, WORKTREES), 'other');
t('a headless session in a /desk-bench workspace is bench', callerOf({ prompt: 'DS-1: x', cwd: '/private/var/T/desk-bench-xjZPJC/checkout', entrypoint: 'sdk-cli' }, WORKTREES), 'bench');
t('an interactive one there is still interactive', callerOf({ prompt: 'x', cwd: '/private/var/T/desk-bench-xjZPJC/checkout', entrypoint: 'cli' }, WORKTREES), 'interactive');
t('each other control-plane caller is named by its opening', [O.FOLLOW_OPENING, O.INVESTIGATOR_OPENING, O.EPIC_DRAFT_OPENING, O.EPIC_EDIT_OPENING, O.MISSES_OPENING].map((o) => callerOf({ prompt: `${o}x`, cwd: '/x/repo', entrypoint: 'sdk-cli' }, WORKTREES)),
  ['follow-steps', 'investigator', 'epic planning', 'epic planning', 'review misses']);
t('a dispute judge in a worktree is not a worker', callerOf({ prompt: `${O.JUDGE_OPENING}7`, cwd: '/x/repo-worktrees/K', entrypoint: 'sdk-cli' }, WORKTREES), 'dispute judge');

// ---- AC5: a row per caller, from both logins
t('AC5 triage: both passes, the 1h and 5m writes apart', row('triage'), [2, 2, 20, 400, 1000, 0]);
t('AC5 worker: its own request, not its subagent\'s', row('worker'), [1, 1, 10, 2000, 0, 8000]);
t('AC5 subagent: the sidechain request', row('subagent'), [1, 1, 10, 0, 100, 0]);
t('AC5 decider: read from the second login', row('decider'), [1, 1, 10, 0, 600, 200]);
t('AC5 usage probe', row('usage probe'), [1, 1, 10, 0, 300, 0]);
t('AC5 interactive', row('interactive'), [1, 1, 10, 0, 0, 500]);
t('AC5 a request out of the window is left out', rep.windows[0].rows.triage.requests, 2);
const cents = (u) => u && [u.write.toFixed(6), u.total.toFixed(6)];
t('AC5 opus priced at list: 10 input, 1,000 5m writes, 50 output', cents(requestUsd(requestOf(r1))), ['0.005000', '0.006040']);
t('AC5 haiku past 100,000 prompt tokens is priced at its higher rate', cents(requestUsd(requestOf(req('h', { model: 'claude-haiku-5-5', uncached: 0, read: 200000 })))), ['0.000000', '0.010000']);
t('AC5 a model with no price is counted, not priced', requestUsd(requestOf(req('x', { model: 'mystery-1' }))), null);
const text = windowText(rep);
t('AC5 the table has every caller and the columns', ['worker', 'triage', 'decider', 'usage probe', 'subagent', 'interactive', 'other'].every((c) => new RegExp(`^  ${c} `, 'm').test(text))
  && /caller\s+sessions\s+requests\s+uncached\s+write 1h\s+write 5m\s+read\s+hit ratio\s+write \$\s+\$/.test(text), true);
t('AC5 the decider\'s hit ratio is reads over all input', /^ {2}decider .* 24\.7% /m.test(text), true);

// ---- AC7: a 5m request counts as 5-minute, and a caller with both is flagged
t('AC7 a request asking for 5m with no split counts as 5m', (({ w1h, w5m }) => [w1h, w5m])(requestOf({ ...r1, message: { ...r1.message, usage: { cache_creation_input_tokens: 70 } } })), [0, 70]);
t('AC7 triage, both TTLs in one window, is flagged', /^ {2}triage .*mixed TTL$/m.test(text), true);
t('AC7 the decider, 5m only, is not', /^ {2}decider .*mixed TTL/m.test(text), false);

// ---- AC8: a bad line is skipped, an unattributed session is other, and both counts print
t('AC8 the line that is not JSON is skipped', rep.skipped, 1);
t('AC8 the unknown session is other', [rep.other, row('other')[1]], [1, 1]);
t('AC8 both counts are printed', text.includes('skipped 1 line(s) that are not JSON; 1 session(s) not attributed to a caller, counted as other'), true);

// ---- AC9: a request logged twice counts once, with its final output
t('AC9 the repeated triage request counts once', rep.windows[0].rows.triage.uncached, 20);
t('AC9 at the output of its last line, not its first', rep.windows[0].rows.triage.output, 50);

// ---- windows are whole local days, a clock-change day's 23 or 25 hours included
const autumn = rangeWindow('w', '2026-10-25..2026-10-25');
t('a one-day window ends at the next local midnight', [autumn.from, autumn.to], [new Date(2026, 9, 25).getTime(), new Date(2026, 9, 26).getTime()]);
t('--until ends at the next local midnight too', windowsFromArgs(['--since', '2026-03-29', '--until', '2026-03-29'])[0].to, new Date(2026, 2, 30).getTime());

// ---- AC6: before and after
const both = cacheReport({ dirs: DIRS, worktrees: WORKTREES, windows: windowsFromArgs(['--before', '2026-11-01..2026-11-14', '--after', '2026-11-15..2026-11-28']) });
const cmp = compareText(both);
t('AC6 the decider\'s after window: one session, two requests', [both.windows[1].rows.decider.sessions.size, both.windows[1].rows.decider.requests], [1, 2]);
t('AC6 per request: each caller has a before and an after row', /^ {2}decider\s+before\s+1\s+1 .*\n {2}\s+after\s+1\s+2 /m.test(cmp), true);
// Cache-write dollars per session. Triage: $0.0082 over two sessions before, $0.0050 over one after.
// The decider: 600 5m writes in one session in each.
const perSession = cmp.split('Per session')[1];
t('AC6 per session: triage\'s change in cache-write dollars', /^ {2}triage\s+before .*\$0\.0041 .*\n {2}\s+after .*\$0\.0050 .* \+\$0\.0009 \(\+22%\)$/m.test(perSession), true);
t('AC6 per session: the decider\'s is unchanged', /^ {2}decider\s+before .*\n {2}\s+after .* \+\$0\.0000 \(\+0%\)$/m.test(perSession), true);
t('AC6 a caller with no session in a window has no change', /^ {2}worker\s+before .*\n {2}\s+after .* -$/m.test(perSession), true);

// ---- Usage & costs' caller split: 14 days to 14 Nov, cut at local midnights, the same figures as the report
const NOV14 = new Date(2026, 10, 14, 23, 0).getTime();
const cv = callerView({ dirs: DIRS, worktrees: WORKTREES, days: 14, now: NOV14 });
const byName = Object.fromEntries(cv.callers.map((c) => [c.caller, c]));
const sum = (r) => r.uncached + r.w1h + r.w5m + r.read + r.output;
t('the callers in the desk app\'s order, the usage probe as probe, other shown as it has tokens', cv.callers.map((c) => c.caller),
  ['worker', 'triage', 'decider', 'probe', 'interactive', 'subagent', 'other']);
t('each caller\'s tokens are the report\'s for the same days', ['worker', 'triage', 'decider', 'usage probe', 'interactive', 'subagent'].map((c) => byName[c === 'usage probe' ? 'probe' : c].total),
  ['worker', 'triage', 'decider', 'usage probe', 'interactive', 'subagent'].map((c) => sum(rep.windows[0].rows[c])));
t('a caller\'s cache hit is reads over all its input', byName.decider.hit.toFixed(3), (200 / 810).toFixed(3));
t('the shares are whole percentages that add up to 100', cv.callers.reduce((n, c) => n + c.share, 0), 100);
t('the days run from the window\'s first local day to its last, and add up to its total', [cv.by_day.length, cv.by_day[0].day, cv.by_day.at(-1).day, cv.by_day.reduce((n, d) => n + d.total, 0)],
  [15, '2026-10-31', '2026-11-14', cv.total]);
t('a day\'s bar splits by caller', cv.by_day.find((d) => d.day === '2026-11-03').callers.worker, sum(rep.windows[0].rows.worker));
t('with no other session, other is not listed', callerView({ dirs: [DIRS[1]], worktrees: WORKTREES, days: 14, now: NOV14 }).callers.some((c) => c.caller === 'other'), false);
t('largest remainders make 100: three equal parts', shares([1, 1, 1]), [34, 33, 33]);
t('nothing to share is no share', shares([0, 0]), [null, null]);

// ---- the CLI reads every login, and refuses a malformed window
const DESK_HOME = join(T, 'desk-home');
const cli = (args) => spawnSync('node', [join(BIN, 'cache-report.mjs'), ...args], { env: { ...process.env, HOME, DESK_HOME, DESK_SUBSCRIPTIONS: SUBS, CLAUDE_CONFIG_DIR: '', DESK_CONFIG_ROOT: CONFIG }, encoding: 'utf8' });
const out = cli(['--since', '2026-11-01', '--until', '2026-11-14']);
t('AC5 the CLI prints the window\'s rows, the second login\'s decider included', [out.status, /^ {2}decider\s+1\s+1 /m.test(out.stdout)], [0, true]);
t('AC5 and finds the worker by the repo configs\' worktrees folders', /^ {2}worker\s+1\s+1 /m.test(out.stdout), true);
t('a window that does not parse is a usage error', cli(['--since', 'last week']).status, 2);
t('neither --since nor --before is a usage error', cli([]).status, 2);
const json = cli(['--json', '--days', '7']);
t('--json prints the caller split for the days asked', [json.status, JSON.parse(json.stdout || '{}').days, Array.isArray(JSON.parse(json.stdout || '{}').callers)], [0, 7, true]);
t('--json takes 1 to 31 days', cli(['--json', '--days', '90']).status, 2);

// ---- the saved index: a read parses only what was written since the last, and answers what a full parse does
const IDX = join(T, 'index', 'callers-index.json');
const CP = join(T, 'c', 'projects');
const C = join(CP, '-repo');
mkdirSync(join(C, 's1', 'subagents'), { recursive: true });
const line = (l) => `${JSON.stringify(l)}\n`;
const plain = (r) => JSON.stringify(r, (k, v) => (v instanceof Set ? [...v].sort() : v));
const LIVE = liveFile(IDX);
const viaIndex = (liveMax) => cacheReport({ dirs: [CP], worktrees: WORKTREES, windows: [WINDOW], index: IDX, liveMax });
const parsedWhole = () => cacheReport({ dirs: [CP], worktrees: WORKTREES, windows: [WINDOW] });
const sameAsWhole = (name) => t(name, plain(viaIndex()), plain(parsedWhole()));
// The entries saved: the base's, with the live part's over them where it was written over that base.
const savedFiles = () => {
  const base = JSON.parse(readFileSync(IDX, 'utf8'));
  let live = {};
  try { live = JSON.parse(readFileSync(LIVE, 'utf8')); } catch { /* none */ }
  return { ...base.files, ...(live.base === base.stamp ? live.files : {}) };
};
const bothFiles = () => [IDX, LIVE].map((f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } });
// Each write's mtime set apart, so a rewrite at the same size is seen whatever the filesystem's mtime granularity.
let clock = Math.floor(Date.now() / 1000) - 3600;
const touch = (f) => { clock += 10; utimesSync(f, clock, clock); return clock; };
const put = (f, text) => { writeFileSync(f, text); touch(f); };
const add = (f, text) => { appendFileSync(f, text); touch(f); };
const S1 = join(C, 's1.jsonl'), SUB = join(C, 's1', 'subagents', 'agent-x.jsonl'), S2 = join(C, 's2.jsonl'), S3 = join(C, 's3.jsonl');
const a1 = req('a1', { model: 'claude-sonnet-5-5', w1h: 500, read: 4000, output: 9 });
put(S1, [user('You are desk-ticket', { cwd: '/x/repo-worktrees/DS-9' }), req('a0', { uncached: 11 }), { ...a1, message: { ...a1.message, usage: { ...a1.message.usage, output_tokens: 2 } } }, a1].map(line).join('') + '{not json\n');
put(SUB, line(req('x1', { model: 'claude-haiku-5-5', w5m: 70, side: true })));
// A request before the session's first prompt: the prompt still decides its caller.
put(S2, [req('d9', { ttl: '5m', w5m: 300 }), user(`${DECIDER_OPENING}acme__widgets.`)].map(line).join(''));
// A resumed session repeats a1: counted once, under the session it was first seen in.
put(S3, [user('fix this', { entrypoint: 'cli' }), a1, req('i9', { read: 50 })].map(line).join(''));
sameAsWhole('built from nothing, the index answers what a full parse does');
t('and is saved, one entry per transcript', Object.keys(savedFiles()).sort(), [S1, SUB, S2, S3].sort());
t('the decider named after its first request', viaIndex().windows[0].rows.decider.requests, 1);
const unchanged = bothFiles();
sameAsWhole('read again with nothing new, the same answer');
t('and neither part of the index is rewritten', bothFiles(), unchanged);

// AC2: a line changed in place before the end is not read again, so the index still counts its old
// figure; the line appended is counted.
const workerIn = (r) => r.windows[0].rows.worker.uncached;
const before = workerIn(viaIndex());
writeFileSync(S1, readFileSync(S1, 'utf8').replace('"input_tokens":11', '"input_tokens":91'));
add(S1, line(req('a2', { uncached: 5 })));
const after = workerIn(viaIndex());
t('AC2 only the new bytes are parsed: the appended request counts, the line changed before it is not re-read',
  [after - before, workerIn(parsedWhole()) - after], [5, 80]);
t('AC2 the entry has read up to the end', savedFiles()[S1].offset, statSync(S1).size);
put(S1, readFileSync(S1, 'utf8').replace('"input_tokens":91', '"input_tokens":11'));
sameAsWhole('AC4 rewritten at the same size, the transcript is parsed again from its start');

// A line still being written is counted for the read that sees it, and not saved half-read.
add(S2, JSON.stringify(req('d10', { ttl: '5m', w5m: 40 })));
sameAsWhole('a line with no newline yet is counted as a full parse counts it');
t('but the saved entry stops at the last whole line', savedFiles()[S2].offset < statSync(S2).size, true);
add(S2, `\n${line(req('d11', { ttl: '5m', w5m: 2 }))}`);
sameAsWhole('once finished, it is counted once with the line after it');
t('the decider\'s three requests', viaIndex().windows[0].rows.decider.requests, 3);

// AC4: a transcript rewritten shorter, or deleted.
put(S3, [user('fix this', { entrypoint: 'cli' }), req('i9', { read: 50 })].map(line).join(''));
sameAsWhole('AC4 a transcript rewritten shorter is rebuilt from that file');
t('AC4 so a1 is no longer counted twice over: the interactive row is i9 alone', viaIndex().windows[0].rows.interactive.read, 50);
rmSync(SUB);
sameAsWhole('AC4 a deleted transcript drops out of the totals');
t('AC4 and out of the index', Object.hasOwn(savedFiles(), SUB), false);
// An index from another version, or unreadable, is rebuilt.
writeFileSync(IDX, '{"version":0,"files":{}}');
sameAsWhole('an index of another version is rebuilt');
writeFileSync(IDX, 'not json');
sameAsWhole('so is one that does not parse');

// AC2: a few bytes appended are counted and saved at once, to the live part alone: the base is not
// rewritten, and the next read parses nothing of them again.
const quietBase = readFileSync(IDX, 'utf8');
add(S2, line(req('d12', { ttl: '5m', w5m: 6 })));
t('a small append is counted as a full parse counts it', plain(viaIndex()), plain(parsedWhole()));
t('AC2 and saved by that read, read up to the end', savedFiles()[S2].offset, statSync(S2).size);
t('to the live part alone, the base not rewritten', [readFileSync(IDX, 'utf8'), Object.keys(JSON.parse(readFileSync(LIVE, 'utf8')).files)], [quietBase, [S2]]);
const liveNow = bothFiles();
sameAsWhole('the next read answers the same');
t('AC2 having parsed nothing again, so writing nothing', bothFiles(), liveNow);
add(S3, line(req('i10', { read: 2 })));
viaIndex();
t('a second transcript changed joins the live part', Object.keys(JSON.parse(readFileSync(LIVE, 'utf8')).files).sort(), [S2, S3].sort());
add(S2, line(req('d13', { ttl: '5m', w5m: 7, uncached: 1, read: 1 })));
t('once the live part passes its limit the answer is the same', plain(viaIndex(10)), plain(parsedWhole()));
t('and the base is rewritten with every entry, the live part emptied', [Object.keys(JSON.parse(readFileSync(LIVE, 'utf8')).files), savedFiles()[S2].offset, readFileSync(IDX, 'utf8') !== quietBase],
  [[], statSync(S2).size, true]);

// A project folder is listed whatever its own mtime, as an append does not change it; only a session's
// folder beside a transcript last written before the window's start is not. Within the window is now,
// before it a day ahead of WINDOW's start.
const OLD_DAY = (WINDOW.from - 864e5) / 1000;
const OP = join(CP, '-old'), LONG = join(OP, 'long.jsonl'), FRESH = join(OP, 'fresh.jsonl');
const SESS = join(C, 'gone.jsonl'), SESS_SUB = join(C, 'gone', 'subagents', 'agent-g.jsonl');
mkdirSync(OP, { recursive: true });
mkdirSync(dirname(SESS_SUB), { recursive: true });
// A session last written before the window, in a project folder no session has started in since.
put(LONG, [user('fix this', { entrypoint: 'cli' }), req('l1', { read: 3 })].map(line).join(''));
utimesSync(LONG, OLD_DAY, OLD_DAY);
utimesSync(OP, OLD_DAY, OLD_DAY);
const interactiveIn = (r) => r.windows[0].rows.interactive.read;
const sawBefore = interactiveIn(viaIndex());
// Resumed: appended inside the window, its folder's mtime unchanged. Its whole file now counts, l1 and l2.
add(LONG, line(req('l2', { read: 4 })));
utimesSync(OP, OLD_DAY, OLD_DAY);
const resumed = viaIndex();
t('a resumed session in a project folder untouched since the window began is read', [interactiveIn(resumed) - sawBefore, plain(resumed)], [3 + 4, plain(parsedWhole())]);
t('and indexed', savedFiles()[LONG]?.offset, statSync(LONG).size);
add(LONG, line(req('l3', { read: 5 })));
utimesSync(OP, OLD_DAY, OLD_DAY);
t('and read again on its next append', interactiveIn(viaIndex()) - sawBefore, 3 + 4 + 5);
// That folder, changed before the window, is read from its saved listing, not listed again while its
// mtime holds; a new transcript changes its mtime, so it is listed again and the transcript read.
const LISTINGS = listingsFile(IDX);
const savedListing = () => JSON.parse(readFileSync(LISTINGS, 'utf8')).dirs[OP];
t('a folder changed before the window has its listing saved', savedListing(), [OLD_DAY * 1000, ['long.jsonl']]);
put(FRESH, line(req('f1', { read: 1000 })));
const freshAt = statSync(OP).mtimeMs;
utimesSync(OP, OLD_DAY, OLD_DAY);
viaIndex();
t('and is not listed again while its mtime is the one saved', Object.hasOwn(savedFiles(), FRESH), false);
utimesSync(OP, freshAt / 1000, freshAt / 1000);
sameAsWhole('a new transcript in that folder is read too');
t('its listing dropped once the folder changed in the window', JSON.parse(readFileSync(LISTINGS, 'utf8')).dirs[OP], undefined);
const listingsNow = readFileSync(LISTINGS, 'utf8');
viaIndex();
t('and the saved listings are not rewritten by a read that listed nothing new', readFileSync(LISTINGS, 'utf8'), listingsNow);
// A session's own folder (its subagents) beside a transcript last written before the window is not listed.
put(SESS, line(user('fix this', { entrypoint: 'cli' })));
put(SESS_SUB, line(req('g1', { model: 'claude-haiku-5-5', read: 9, side: true })));
utimesSync(SESS, OLD_DAY, OLD_DAY);
viaIndex();
t('a session\'s subagents beside a transcript older than the window are not listed', Object.hasOwn(savedFiles(), SESS_SUB), false);
utimesSync(SESS, clock, clock);
viaIndex();
t('they are once the session is written in the window', Object.hasOwn(savedFiles(), SESS_SUB), true);
rmSync(OP, { recursive: true });
rmSync(join(C, 'gone'), { recursive: true });
rmSync(SESS);
sameAsWhole('removed again, the index answers what a full parse does');
t('and drops them', [LONG, FRESH, SESS, SESS_SUB].map((f) => Object.hasOwn(savedFiles(), f)), [false, false, false, false]);

// AC3: a new process (the server restarted) answers from the index saved on disk. A request an hour
// ago, so the 1-day window holds it whatever the day; then the line is changed in place with its mtime
// kept, which only a parse would see.
const RECENT = join(A, 'recent.jsonl');
put(RECENT, [user('Triage ticket DS-3 in acme/widgets.'), { ...req('n1', { uncached: 10 }), timestamp: new Date(Date.now() - 3600e3).toISOString() }].map(line).join(''));
const kept = clock;
const triageOf = (r) => JSON.parse(r.stdout || '{}').callers?.find((c) => c.caller === 'triage')?.tokens.input;
// From no index (the --json read above saved one), so the base itself is written and holds it.
rmSync(join(DESK_HOME, 'cache', 'callers-index.json'), { force: true });
const first = cli(['--json', '--days', '1']);
t('AC3 the CLI saves its index under the desk home', [first.status, triageOf(first), Object.hasOwn(JSON.parse(readFileSync(join(DESK_HOME, 'cache', 'callers-index.json'), 'utf8')).files, RECENT)], [0, 10, true]);
writeFileSync(RECENT, readFileSync(RECENT, 'utf8').replace('"input_tokens":10', '"input_tokens":70'));
utimesSync(RECENT, kept, kept);
t('AC3 the next process answers from the saved index, not a parse', [triageOf(cli(['--json', '--days', '1'])), callerView({ dirs: DIRS, worktrees: WORKTREES, days: 1 }).callers.find((c) => c.caller === 'triage').tokens.input], [10, 70]);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
