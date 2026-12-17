// suite: parse cache (a state file parsed once until it changes, the lease log read by its appended lines and rotated)
// layer: L1
// covers: desk/bin/parse-cache.mjs
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { FULL_PARSE_MS, cacheRound, fileStamp, parsedFile } from '../desk/bin/parse-cache.mjs';
import { logFile, logStartFile, logText, readLog, rotateLog, rotatedLogFile, trialOf } from '../desk/bin/leases.mjs';
import { readQueueSeen } from '../desk/bin/batch-state.mjs';
import { recentLines } from '../desk/bin/stall-sentinel.mjs';
import { metricsPath } from '../desk/bin/pass-metrics.mjs';
import { notNowPath, readRegister } from '../desk/bin/not-now.mjs';
import { onDisk } from '../desk/bin/wait-graph.mjs';
import { estimatesPath, historyPath, readEstimates, readHistory } from '../desk/bin/desk-q-eta.mjs';
import { readStages } from '../desk/bin/merge-stages.mjs';
import { findingsPath, readRuns, runsPath, waiting } from '../desk/bin/findings-log.mjs';
import { readAsks } from '../desk/bin/asks.mjs';
import { failingChecks, healthFile, seenRecord } from '../desk/bin/health.mjs';
import { decisionsPath, readDecisions } from '../desk/bin/decisions.mjs';
import { beatSeen } from '../desk/bin/borrow.mjs';
import { lastTick, readTickLock, tickFile, tickLockFile } from '../desk/bin/repo-stall.mjs';
import { holdFile, readHold } from '../desk/bin/spawn-hold.mjs';
import { readArchived } from '../desk/bin/cloud-worker.mjs';
import { installedFile, lockVersion, readInstalled } from '../desk/bin/installed.mjs';
import { readSubscriptions } from '../desk/bin/logins.mjs';
import { workerSaidDone } from '../desk/bin/harvest.mjs';
import { homedir } from 'node:os';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const S = scratch('parse-cache-');

// A parse that counts its runs.
let parses = 0;
const counted = (file) => () => { parses += 1; return JSON.parse(readFileSync(file, 'utf8')); };

{
  const f = join(S, 'a.json');
  writeFileSync(f, '{"n":1}');
  parses = 0;
  const a = parsedFile('test', f, counted(f)), b = parsedFile('test', f, counted(f));
  t('an unchanged file is parsed once', [a.n, b.n, parses, a === b], [1, 1, 1, true]);

  writeFileSync(f, '{"n":22}');
  t('a file written in place is parsed again', [parsedFile('test', f, counted(f)).n, parses], [22, 2]);

  // The same size and the same whole-second mtime, to the nanosecond: the inode alone tells a rename apart.
  const T = new Date('2026-12-01T00:00:00.000Z');
  utimesSync(f, T, T);
  t('the file at a pinned mtime is parsed again', [parsedFile('test', f, counted(f)).n, parses], [22, 3]);
  const tmp = join(S, 'a.json.tmp');
  writeFileSync(tmp, '{"n":33}');
  utimesSync(tmp, T, T);
  const [inoA, ...restA] = fileStamp(f).split(':'), [inoB, ...restB] = fileStamp(tmp).split(':');
  t('the replacement differs from the file in its inode alone', [inoA !== inoB, restA.join(':') === restB.join(':')], [true, true]);
  renameSync(tmp, f);
  t('a file replaced by an atomic rename is parsed again, at the same size and mtime', [parsedFile('test', f, counted(f)).n, parses], [33, 4]);

  t('another name over the same file is a parse of its own', [parsedFile('other', f, () => 'x'), parsedFile('test', f, counted(f)).n, parses], ['x', 33, 4]);
  t('a missing file has a stamp of its own', [fileStamp(join(S, 'none.json')), parsedFile('test', join(S, 'none.json'), () => 'gone')], ['-', 'gone']);

  let threw = 0;
  const bad = () => { threw += 1; throw new Error('torn'); };
  for (let i = 0; i < 2; i++) try { parsedFile('bad', f, bad); } catch { /* thrown to the caller */ }
  t('a parse that throws is not kept', threw, 2);

  const round = cacheRound();
  t('the whole cache is dropped once FULL_PARSE_MS has passed', [cacheRound(Date.now() + FULL_PARSE_MS) === round + 1, parsedFile('test', f, counted(f)).n, parses], [true, 33, 5]);
}

{
  // A queue and its archive: a change to either reads the queue again.
  const q = join(S, 'queue.json');
  writeFileSync(q, JSON.stringify({ tickets: { 'A-1': { state: 'done' } } }));
  const a = readQueueSeen(q);
  t('readQueueSeen answers the same object while the queue is unchanged', [a === readQueueSeen(q), Object.keys(a.tickets)], [true, ['A-1']]);
  writeFileSync(join(S, 'queue.archive.json'), JSON.stringify({ tickets: { 'A-0': { state: 'done' } } }));
  const b = readQueueSeen(q);
  t('a new archive reads the queue again, its archived tickets found by key', [a === b, !!b.tickets['A-0']], [false, true]);
}

{
  // The metrics tail.
  const state = join(S, 'state');
  const p = metricsPath(state);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ at: 'x', n: 1 })}\n`);
  const a = recentLines(state);
  t('the metrics tail is parsed once while the file is unchanged', a === recentLines(state), true);
  appendFileSync(p, `${JSON.stringify({ at: 'y', n: 2 })}\n`);
  t('the metrics tail is parsed again once the file grows', [a === recentLines(state), recentLines(state).map((e) => e.n)], [false, [1, 2]]);
}

{
  // The lease log: only the lines appended since the last read are parsed.
  const dir = join(S, 'leases');
  mkdirSync(dir, { recursive: true });
  const line = (e) => `${JSON.stringify(e)}\n`;
  const at = (d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  writeFileSync(logFile(dir), line({ at: at(1), event: 'grant', kind: 'port', id: 'L1' }) + line({ at: at(2), event: 'would-refuse', kind: 'port', id: 'L2' }));
  const one = readLog({ dir });
  t('the first read takes every line', [one.first, one.clashes.length], [Date.parse(at(1)), 1]);

  // A line changed well before the end of what was read is never seen: the read starts where the last
  // one ended, past the bytes it checks the file still holds.
  const pad = Array.from({ length: 6 }, (_, i) => line({ at: at(2), event: 'grant', kind: 'port', id: `P${i}` })).join('');
  appendFileSync(logFile(dir), pad);
  readLog({ dir });
  writeFileSync(logFile(dir), readFileSync(logFile(dir), 'utf8').replace('"L2"', '"LX"'));
  appendFileSync(logFile(dir), line({ at: at(3), event: 'would-refuse', kind: 'port', id: 'L3' }));
  const two = readLog({ dir });
  t('a later read parses only the lines appended since', two.clashes.map((e) => e.id), ['L2', 'L3']);
  // A rewrite reaching the last lines read is a new log: read from its start.
  writeFileSync(logFile(dir), readFileSync(logFile(dir), 'utf8').replace('"L3"', '"L9"'));
  t('a log rewritten in place over its last lines is read again from its start', readLog({ dir }).clashes.map((e) => e.id), ['LX', 'L9']);
  writeFileSync(logFile(dir), readFileSync(logFile(dir), 'utf8').replace('"L9"', '"L3"').replace('"LX"', '"L2"'));

  appendFileSync(logFile(dir), '{"at":"2026-12-04T10:00:00.000Z","event":"would-refuse","kind":"port","id":"L4"');
  t('a line still being written is not read until it ends', readLog({ dir }).clashes.map((e) => e.id), ['L2', 'L3']);
  appendFileSync(logFile(dir), `}\n${line({ at: at(5), event: 'trial' })}`);
  const three = readLog({ dir });
  t('once it ends it is read once', [three.clashes.map((e) => e.id), three.restarted], [['L2', 'L3', 'L4'], Date.parse(at(5))]);

  truncateSync(logFile(dir), 0);
  writeFileSync(logFile(dir), line({ at: at(6), event: 'grant', kind: 'port', id: 'L6' }));
  t('a log that shrank is read again from its start', [readLog({ dir }).first, readLog({ dir }).clashes.length], [Date.parse(at(6)), 0]);

}

{
  // Rotation: the trial's start and restart outlive the lines they came from.
  const dir = join(S, 'rotated');
  mkdirSync(dir, { recursive: true });
  const line = (e) => `${JSON.stringify(e)}\n`;
  const at = (d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  writeFileSync(logFile(dir),line({ at: at(1), event: 'grant', kind: 'port', id: 'L1' }) + line({ at: at(2), event: 'trial' }) + line({ at: at(3), event: 'would-refuse', kind: 'port', id: 'C1' }));
  t('a log under its cap is not rotated', [rotateLog(dir, 1 << 20), existsSync(rotatedLogFile(dir))], [false, false]);
  t('a log at its cap is rotated', [rotateLog(dir, 10), existsSync(logFile(dir)), existsSync(rotatedLogFile(dir)), JSON.parse(readFileSync(logStartFile(dir), 'utf8'))], [true, false, true, { first: Date.parse(at(1)), restarted: Date.parse(at(2)), clashes: [] }]);
  writeFileSync(logFile(dir), line({ at: at(9), event: 'would-refuse', kind: 'port', id: 'C2' }));
  t('after a rotation the rotated log is read before the live one', readLog({ dir }).clashes.map((e) => e.id), ['C1', 'C2']);
  rotateLog(dir, 10);
  writeFileSync(logFile(dir), line({ at: at(10), event: 'grant', kind: 'port', id: 'L10' }));
  const after = readLog({ dir });
  t('after a second rotation the trial still starts where it began, and its clashes are kept', [after.clashes.map((e) => e.id), after.first, trialOf(after).start], [['C1', 'C2'], Date.parse(at(1)), Date.parse(at(2))]);
  // A restarted trial: clashes from before both its start and the last CLASH_DAYS are let go.
  appendFileSync(logFile(dir), line({ at: at(20), event: 'trial' }) + line({ at: at(21), event: 'would-refuse', kind: 'port', id: 'C3' }));
  rotateLog(dir, 10, Date.parse(at(25)));
  const later = readLog({ dir });
  t('a rotation after the trial restarts lets go of clashes from before it and the last week', [later.clashes.map((e) => e.id), later.first, trialOf(later).start], [['C3'], Date.parse(at(1)), Date.parse(at(20))]);
  writeFileSync(logFile(dir), line({ at: at(26), event: 'grant', kind: 'port', id: 'L26' }));
  t('logText, which test-runs and gate-report read, holds the rotated log before the live one', [logText(dir).indexOf('"C3"') >= 0, logText(dir).indexOf('"C3"') < logText(dir).indexOf('"L26"')], [true, true]);
}

{
  // The log is searched for the lines that can change what it reads, not split line by line: each is
  // still read once, in log order, a line with two marks included, and the start is the first line but
  // a bare slot line, whatever marks the lines before it hold.
  const dir = join(S, 'marks');
  mkdirSync(dir, { recursive: true });
  const line = (e) => `${JSON.stringify(e)}\n`;
  const at = (d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  writeFileSync(logFile(dir), [
    line({ at: at(1), kind: 'slot', event: 'release', peak_rss_gb: 1 }),
    '\n',
    line({ at: at(2), event: 'grant', kind: 'port', id: 'G1' }),
    line({ at: at(3), event: 'grant', kind: 'port', id: 'G2' }),
    line({ at: at(4), event: 'would-refuse', kind: 'port', id: 'C1', peak_rss_gb: 9 }),
    '{"event":"would-refuse","not json\n',
    line({ at: at(5), event: 'release', kind: 'test', id: 'R1', peak_rss_gb: 2.5 }),
    line({ at: at(6), event: 'trial' }),
    line({ at: at(7), event: 'would-refuse', kind: 'port', id: 'C2' }),
    line({ at: at(8), event: 'would-refuse', kind: 'not-a-kind', id: 'X' }),
  ].join(''));
  const log = readLog({ dir });
  t('the log\'s start, restart, clashes and peaks are read from the marked lines alone', [log.first, log.restarted, log.clashes.map((e) => e.id), log.peaks.map((e) => e.peak_rss_gb)],
    [Date.parse(at(2)), Date.parse(at(6)), ['C1', 'C2'], [1, 2.5]]);
}

{
  // A rotation between readLog's read of the rotated log and its read of the live one: the segment it
  // moved is read all the same, from the read made again once the rotated log's inode moved.
  const dir = join(S, 'race');
  mkdirSync(dir, { recursive: true });
  const line = (e) => `${JSON.stringify(e)}\n`;
  const at = (d) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  const now = Date.parse(at(9));
  writeFileSync(logFile(dir), line({ at: at(1), event: 'would-refuse', kind: 'port', id: 'R0' }));
  rotateLog(dir, 1, now);
  writeFileSync(logFile(dir), line({ at: at(2), event: 'would-refuse', kind: 'port', id: 'L0' }));
  const open = fs.openSync;
  let rotate = true;
  fs.openSync = function (p, ...rest) {
    if (rotate && p === logFile(dir)) {
      rotate = false;
      rotateLog(dir, 1, now);
      writeFileSync(logFile(dir), line({ at: at(3), event: 'would-refuse', kind: 'port', id: 'L1' }));
    }
    return open.call(this, p, ...rest);
  };
  syncBuiltinESMExports();
  let ids;
  try { ids = readLog({ dir }).clashes.map((e) => e.id); } finally { fs.openSync = open; syncBuiltinESMExports(); }
  t('a rotation in the middle of a read loses no segment', [rotate, ids], [false, ['R0', 'L0', 'L1']]);

  // A read between a rotation's start file and its rename: the start file already holds the rotated log's
  // clashes, and the rotated log is still there, so each is counted once.
  const rename = fs.renameSync;
  let between;
  fs.renameSync = function (from, ...rest) {
    if (between === undefined && from === logFile(dir)) between = readLog({ dir }).clashes.map((e) => e.id);
    return rename.call(this, from, ...rest);
  };
  syncBuiltinESMExports();
  try { rotateLog(dir, 1, now); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  t('a read between a rotation\'s start file and its rename counts each clash once', between, ['R0', 'L0', 'L1']);
  t('after the rename the clashes are each counted once too', readLog({ dir }).clashes.map((e) => e.id), ['R0', 'L0', 'L1']);

  // A rotation whose rename fails after its start file is written is tried again at the next append: the
  // retry finds the rotated log's clashes already kept, and keeps them once.
  writeFileSync(logFile(dir), line({ at: at(4), event: 'would-refuse', kind: 'port', id: 'L2' }));
  fs.renameSync = function () { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); };
  syncBuiltinESMExports();
  let failed;
  try { rotateLog(dir, 1, now); } catch (e) { failed = e.code; } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  const retried = rotateLog(dir, 1, now);
  t('DS-1728: a rotation retried after its rename failed counts each clash once', [failed, retried, readLog({ dir }).clashes.map((e) => e.id)],
    ['EBUSY', true, ['R0', 'L0', 'L1', 'L2']]);
}

{
  // The not-now register and a batch's triage records, read on every build, are parsed once while unchanged.
  const state = join(S, 'reg-state');
  mkdirSync(join(state, 'triage'), { recursive: true });
  writeFileSync(notNowPath(state), `${JSON.stringify({ key: 'A-1|q', ticket: 'A-1', at: '2026-12-01T10:00:00.000Z' })}\n`);
  const a = readRegister(state, { write: false });
  const kept = parsedFile('not-now register', notNowPath(state), () => 'parsed again');
  t('the not-now register is parsed once while unchanged', [a.ok, kept !== 'parsed again'], [true, true]);
  for (const e of a.entries.values()) e.ticket = 'changed';
  t('a reader changing its entries leaves the next read alone', [...readRegister(state, { write: false }).entries.values()].map((e) => e.ticket), ['A-1']);
  appendFileSync(notNowPath(state), `${JSON.stringify({ key: 'A-2|q', ticket: 'A-2', at: '2026-12-02T10:00:00.000Z' })}\n`);
  t('the register is parsed again once it grows', [...readRegister(state, { write: false }).entries.values()].map((e) => e.ticket), ['A-1', 'A-2']);

  const rec = join(state, 'triage', 'A-1.json');
  writeFileSync(rec, JSON.stringify({ summary: 'one' }));
  t('the wait graph reads a triage record through the cache', [onDisk('r', null, state, { tickets: {} }).triage('A-1').summary, parsedFile('triage record', rec, () => 'parsed again').summary], ['one', 'one']);
  t('a missing triage record is none', onDisk('r', null, state, { tickets: {} }).triage('A-9'), null);
}

{
  // forecastOf's ETA history, estimates and merge stages, findingsHead's findings logs and loadBatch's
  // asks are parsed once while unchanged, and each read gets its own copies.
  const state = join(S, 'eta-state');
  mkdirSync(state, { recursive: true });
  const again = (name, file) => parsedFile(name, file, () => 'parsed again') !== 'parsed again';
  const line = (o) => `${JSON.stringify(o)}\n`;

  writeFileSync(historyPath(state), line({ key: 'H-1', hours: 2 }));
  const h = readHistory(state);
  h[0].hours = 99;
  t('the eta history is parsed once, and a reader changing it leaves the next read alone', [again('eta history', historyPath(state)), readHistory(state)[0].hours], [true, 2]);
  appendFileSync(historyPath(state), line({ key: 'H-2', hours: 3 }));
  t('the eta history is parsed again once it grows', readHistory(state).map((l) => l.key), ['H-1', 'H-2']);

  writeFileSync(estimatesPath(state), line({ key: 'E-1', at: 'a', ships: 's1', could_run_to: 'c' }));
  readEstimates(state).get('E-1').steps[''] = 'changed';
  t('the estimates are parsed once, and a reader changing one leaves the next read alone', [again('eta estimates', estimatesPath(state)), readEstimates(state).get('E-1').steps['']], [true, 's1']);
  appendFileSync(estimatesPath(state), line({ key: 'E-1', merged_at: 'm' }));
  t('the estimates are parsed again once they grow', readEstimates(state).get('E-1').merged_at, 'm');

  const stages = join(state, 'merge-stages.jsonl');
  writeFileSync(stages, line({ key: 'S-1', pr: 1, merged: 'x' }));
  readStages(state)[0].key = 'changed';
  t('the merge stages are parsed once, and a reader changing one leaves the next read alone', [again('latest per PR', stages), readStages(state)[0].key], [true, 'S-1']);

  writeFileSync(findingsPath(state), line({ id: 'f1', at: '2026-12-01T00:00:00.000Z' }));
  writeFileSync(runsPath(state), line({ kind: 'run', run: 'r1' }));
  const left = waiting(state);
  left[0].id = 'changed';
  readRuns(state)[0].kind = 'changed';
  t('the findings logs are parsed once, and a reader changing one leaves the next read alone', [again('findings log', findingsPath(state)), again('findings log', runsPath(state)), readRuns(state)[0].kind, waiting(state).map((f) => f.id)], [true, true, 'run', ['f1']]);

  const asks = join(state, 'asks.json');
  writeFileSync(asks, JSON.stringify({ next: 2, asks: [{ id: 1, text: 'do it' }] }));
  readAsks(state)[0].text = 'changed';
  t('the asks are parsed once, and a reader changing one leaves the next read alone', [again('asks', asks), readAsks(state)[0].text], [true, 'do it']);
  writeFileSync(asks, JSON.stringify({ next: 3, asks: [{ id: 1, text: 'do it' }, { id: 2, text: 'and this' }] }));
  t('the asks are parsed again once they change', readAsks(state).map((a) => a.id), [1, 2]);
  t('no asks file is no asks', readAsks(join(S, 'no-asks')), []);
}

{
  // The rest of a desk-ui build's per-batch reads, outside held reads: the health record, the decision
  // log, stallOf's heartbeats, tick, tick lock and spawn hold, the cloud-archived file, the installed
  // record and a driver's lock version, the subscriptions file, a worker's log and a park record. Each is
  // parsed once while unchanged, and each read a caller may change gets its own copy.
  const state = join(S, 'build-state');
  mkdirSync(join(state, 'orchestrators'), { recursive: true });
  const again = (name, file) => parsedFile(name, file, () => 'parsed again') !== 'parsed again';
  const line = (o) => `${JSON.stringify(o)}\n`;

  writeFileSync(healthFile(state), JSON.stringify({ at: '2026-12-01T00:00:00.000Z', failing: ['gh'] }));
  t('the health record is parsed once while unchanged', [failingChecks(state), again('health record', healthFile(state)), seenRecord(state) === seenRecord(state)], [['gh'], true, true]);
  writeFileSync(healthFile(state), JSON.stringify({ at: '2026-12-01T00:10:00.000Z', failing: ['gh', 'claude'] }));
  t('the health record is parsed again once it changes', failingChecks(state), ['gh', 'claude']);

  writeFileSync(decisionsPath(state), line({ id: 'd1', ticket: 'A-1', question: 'q', chose: 'a' }));
  readDecisions(state).taken.push({ id: 'pushed' });
  t('the decision log is parsed once, and a reader adding to it leaves the next read alone', [again('decisions', decisionsPath(state)), readDecisions(state).taken.map((d) => d.id)], [true, ['d1']]);
  appendFileSync(decisionsPath(state), line({ id: 'd2', ticket: 'A-1', question: 'q2', chose: 'b' }));
  t('the decision log is parsed again once it grows', readDecisions(state).taken.map((d) => d.id), ['d1', 'd2']);

  const queue = join(state, 'queue.json');
  const beatFile = join(state, 'orchestrators', 'one.json');
  writeFileSync(beatFile, JSON.stringify({ at: '2026-12-01T00:00:00.000Z', queue }));
  const beatKey = [join(state, 'orchestrators'), beatFile];
  t('the heartbeats are parsed once while none changes', [beatSeen(state, queue).at, parsedFile(`heartbeat ${queue}`, beatKey, () => 'parsed again') !== 'parsed again'], [Date.parse('2026-12-01T00:00:00.000Z'), true]);
  writeFileSync(join(state, 'orchestrators', 'two.json'), JSON.stringify({ at: '2026-12-01T00:05:00.000Z', queue }));
  t('a new heartbeat is read', beatSeen(state, queue).at, Date.parse('2026-12-01T00:05:00.000Z'));

  writeFileSync(tickFile(state), JSON.stringify({ at: '2026-12-01T00:00:00.000Z', held: { by: 'lock', pid: 1 } }));
  lastTick(state).at = 0;
  t('the tick record is parsed once, and a reader changing it leaves the next read alone', [again('last tick', tickFile(state)), lastTick(state).at], [true, Date.parse('2026-12-01T00:00:00.000Z')]);
  writeFileSync(tickLockFile(state), JSON.stringify({ pid: 999999999, since: '2026-12-01T00:00:00.000Z' }));
  const lock = readTickLock(state);
  t('the tick lock is parsed once, its holder asked afresh', [lock.since, again('tick lock', tickLockFile(state)), readTickLock(state).pid], [Date.parse('2026-12-01T00:00:00.000Z'), true, null]);
  const holdDir = join(state, 'maint');
  mkdirSync(holdDir, { recursive: true });
  writeFileSync(holdFile(holdDir), JSON.stringify({ until: '2026-12-01T01:00:00.000Z', set_at: 'x' }));
  readHold(holdDir).until.setTime(0);
  t('the spawn hold is parsed once, and a reader changing it leaves the next read alone', [again('spawn hold', holdFile(holdDir)), readHold(holdDir).until.toISOString()], [true, '2026-12-01T01:00:00.000Z']);

  const archived = join(state, 'cloud-archived.json');
  writeFileSync(archived, JSON.stringify({ sessions: ['s1'] }));
  t('the cloud-archived file is parsed once while unchanged', [[...readArchived(state)], again('cloud archived', archived)], [['s1'], true]);

  writeFileSync(installedFile(state), JSON.stringify({ commit: 'c1', at: 'x' }));
  readInstalled(state).commit = 'changed';
  t('the installed record is parsed once, and a reader changing it leaves the next read alone', [again('installed', installedFile(state)), readInstalled(state).commit], [true, 'c1']);
  mkdirSync(join(state, 'merge-driver.lock.d'), { recursive: true });
  writeFileSync(join(state, 'merge-driver.lock.d', 'version'), 'v1\n');
  t('a driver lock version is read once while unchanged', [lockVersion(state), again('lock version', join(state, 'merge-driver.lock.d', 'version'))], ['v1', true]);

  const subs = join(state, 'subscriptions.md');
  writeFileSync(subs, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | work | ~/.claude-work | in rotation |\n');
  const s = readSubscriptions(subs);
  s.logins[0].name = 'changed';
  t('the subscriptions file is parsed once, and a reader changing it leaves the next read alone', [again(`subscriptions ${process.env.HOME || homedir()}`, subs), readSubscriptions(subs).logins.find((l) => l.tool === 'claude').name], [true, 'work']);

  mkdirSync(join(state, 'logs'), { recursive: true });
  const log = join(state, 'logs', 'A-1.log');
  writeFileSync(log, line({ type: 'text', text: 'working' }));
  t('a worker log is scanned once while unchanged', [workerSaidDone(state, 'A-1'), again('said done', log)], [false, true]);
  t('a ticket with no log has not said it is done', workerSaidDone(state, 'A-9'), false);
}

console.log(fails ? `FAIL: ${fails} failed` : 'parse cache: all passed');
process.exit(fails ? 1 : 0);
