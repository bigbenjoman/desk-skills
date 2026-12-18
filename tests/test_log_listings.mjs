// suite: usage log listings (unchanged folders skip old files, recent writes reach the next build)
// layer: L1
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { newBuild } from '../desk/bin/build-memo.mjs';
import { logListing } from '../desk/bin/log-listings.mjs';
import { forgetParsed } from '../desk/bin/parse-cache.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('desk-log-listings-');
Object.assign(process.env, { HOME: T, DESK_CONFIG_ROOT: join(T, 'config'), DESK_USAGE_DIR: join(T, 'usage') });
const P = await import('../desk/bin/usage-pace.mjs');
const C = await import('../desk/bin/codex-usage.mjs');
const now = Date.now(), hour = 3600000;
const put = (path, text, ago = 0) => { fs.mkdirSync(join(path, '..'), { recursive: true }); fs.writeFileSync(path, text); fs.utimesSync(path, (now - ago) / 1000, (now - ago) / 1000); };
const worker = (used) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: used, resetsAt: now / 1000 + 86400 } } } });
const state = join(T, 'state'), logs = join(state, 'logs');
for (let i = 0; i < 200; i++) put(join(logs, `${i}.log`), worker(0.1), 48 * hour);
const live = join(logs, 'live.log');
put(live, worker(0.2));
const read = () => P.newestReading({ dirs: [state], now }).seven_day?.utilization;
const stat = fs.statSync, list = fs.readdirSync;
let files = 0, listings = 0;
fs.statSync = function (p, ...args) { if (String(p).startsWith(T) && /\.(log|jsonl)$/.test(String(p))) files++; return stat(p, ...args); };
fs.readdirSync = function (...args) { listings++; return list(...args); };
syncBuiltinESMExports();
const counted = (fn) => { files = 0; listings = 0; const value = newBuild(fn); return [value, files, listings]; };
try {
  t('AC2 a cold build lists and stats each log once across 16 logins', counted(() => { let value; for (let i = 0; i < 16; i++) value = read(); return value; }), [0.2, 201, 1]);
  t('AC2 the next build skips all 200 old files and reuses the listing', counted(read), [0.2, 1, 0]);
  fs.appendFileSync(live, `\n${worker(0.7)}`);
  t('AC3 an append in an unchanged directory reaches the next build', counted(read), [0.7, 1, 0]);
  put(join(logs, 'new.log'), worker(0.8), -hour);
  t('AC3 a new name is checked without checking old files', counted(read), [0.8, 2, 1]);
  fs.unlinkSync(join(logs, 'new.log'));
  t('a removed newest log no longer supplies a reading', counted(read), [0.7, 1, 1]);
  t('a wider recent window rechecks previously excluded logs', counted(() => P.newestReading({ dirs: [state], now, recent: 72 * hour }).seven_day?.utilization), [0.7, 201, 0]);
  t('a log recent last build is checked once as it ages out', counted(() => logListing(logs, { now: now + 100 * hour, recent: hour }).length), [201, 1, 0]);
  t('an all-old folder checks no files', counted(() => logListing(logs, { now: now + 100 * hour, recent: hour }).length), [201, 0, 0]);
  forgetParsed();
  t('the periodic reset checks old files again', counted(read), [0.7, 201, 1]);

  const codex = join(T, 'codex'), day = join(codex, 'sessions', '2026', '12', '18');
  const rollout = (used) => JSON.stringify({ timestamp: new Date(now).toISOString(), payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 10080, resets_at: now / 1000 + 86400 } } } });
  for (let i = 0; i < 200; i++) put(join(day, `rollout-${i}.jsonl`), rollout(1), 240 * hour);
  const active = join(day, 'rollout-live.jsonl');
  put(active, rollout(20));
  const codexRead = () => C.readCodexUsage({ login: { dir: codex }, now }).seven_day?.used;
  t('Codex walks each folder once in a build', counted(() => { codexRead(); return codexRead(); }), [20, 201, 4]);
  t('Codex skips unchanged listings and old file stats', counted(codexRead), [20, 1, 0]);
  fs.appendFileSync(active, `\n${rollout(70)}`);
  fs.utimesSync(active, now / 1000, now / 1000);
  t('Codex sees a write to an existing session', counted(codexRead), [70, 1, 0]);
  const before = stat(active), replacement = join(T, 'replacement');
  put(replacement, `${rollout(20)}\n${rollout(90)}`);
  fs.utimesSync(replacement, before.atimeMs / 1000, before.mtimeMs / 1000);
  t('the replacement changes only the inode', [stat(replacement).size === before.size, stat(replacement).mtimeMs === before.mtimeMs, stat(replacement).ino !== before.ino], [true, true, true]);
  fs.renameSync(replacement, active);
  t('Codex rereads an atomic replacement with the same size and time', counted(codexRead), [90, 1, 1]);
  put(join(codex, 'sessions', '2026', '12', '19', 'rollout-new.jsonl'), rollout(80), -hour);
  t('Codex discovers a new nested folder', counted(codexRead), [80, 2, 2]);
  fs.rmSync(active);
  fs.rmSync(join(codex, 'sessions', '2026', '12', '19'), { recursive: true });
  t('Codex keeps old readings as fallback after recent sessions are removed', newBuild(codexRead), 1);
  t('a missing sessions folder is still null', C.rolloutLogs(join(T, 'missing')), null);
} finally {
  fs.statSync = stat; fs.readdirSync = list; syncBuiltinESMExports();
  fs.rmSync(T, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all checks passed');
process.exitCode = fails ? 1 : 0;
