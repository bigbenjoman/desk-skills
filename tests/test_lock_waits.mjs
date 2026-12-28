// suite: lock waits (the test lock's waits kept past the lease log's rotation, and the times they are whole over)
// layer: L1
// covers: desk/bin/lock-waits.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logFile, rotateLog, rotatedLogFile, waitLog } from '../desk/bin/leases.mjs';
import { KEEP_DAYS, waitsDir } from '../desk/bin/lock-waits.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 10);
const at = (d, s = 0) => T0 + d * DAY + s * 1000;
const line = (ms, o) => `${JSON.stringify({ at: new Date(ms).toISOString(), ...o })}\n`;
const wait = (ms, id, o = {}) => line(ms, { event: 'grant', kind: 'slot', key: 'test', id, wait_s: 5, worktree: '/w', ...o });
const S = scratch('lock-waits-');
const dirOf = (name) => { const d = join(S, name); mkdirSync(d); return d; };
const ids = (d) => waitLog(d).text.split('\n').filter(Boolean).map((l) => JSON.parse(l).id);
const CAP = 10;
// One rotation with `text` in the live log, at `now`.
const rotate = (d, text, now) => { writeFileSync(logFile(d), text); return rotateLog(d, CAP, now); };

{
  const d = dirOf('days');
  rotate(d, wait(at(0), 'a') + wait(at(0, 1), 'b', { event: 'gave-up' }) + wait(at(0, 2), 'light', { key: 'light' }) + line(at(0, 3), { event: 'grant', kind: 'port', id: 'p' }), at(0, 9));
  for (let i = 1; i < 5; i++) rotate(d, wait(at(i), `d${i}`), at(i, 9));
  writeFileSync(logFile(d), wait(at(5), 'live'));
  t('AC4: a day\'s test lock waits are still read once the log has rotated past them, each once, with no other lock\'s', ids(d), ['a', 'b', 'd1', 'd2', 'd3', 'd4', 'live']);
  rotate(d, wait(at(60), 'd60'), at(60, 9));
  t('AC4: 60 days on they are still read', ids(d).slice(0, 2), ['a', 'b']);
  rotate(d, wait(at(KEEP_DAYS + 2), 'late'), at(KEEP_DAYS + 2, 9));
  t('past KEEP_DAYS their files go, and the span starts at the oldest day kept', [ids(d).includes('a'), readdirSync(waitsDir(d)).includes('2026-12-01.jsonl'), waitLog(d).spans[0].from >= at(1)], [false, false, true]);
}
{
  const d = dirOf('whole');
  t('with no log nothing is kept whole', waitLog(d), { text: '', spans: [] });
  rotate(d, line(at(0), { event: 'grant', kind: 'port', id: 'p' }) + wait(at(1), 'a'), at(1, 9));
  writeFileSync(logFile(d), wait(at(3), 'b'));
  t('the span runs from the log\'s first line, whatever it is, and is open-ended', waitLog(d).spans.map((s) => [s.from, s.to === Infinity]), [[at(0), true]]);
  rotateLog(d, CAP, at(3, 9));
  rotate(d, wait(at(4), 'c'), at(4, 9));
  t('rotations that follow one another join their spans', JSON.parse(readFileSync(join(waitsDir(d), 'spans.json'), 'utf8')), [{ from: at(0), to: at(4, 9) }]);
  // One rotation by an older release, which keeps nothing: the log that followed the last one kept is still held.
  writeFileSync(rotatedLogFile(d), wait(at(4, 10), 'c2') + wait(at(6), 'c3'));
  writeFileSync(logFile(d), wait(at(7), 'c4'));
  t('one rotation by an older release leaves no gap', waitLog(d).spans.map((s) => [s.from, s.to === Infinity]), [[at(0), true]]);
  // Two rotations by an older release: the first's file is replaced with nothing kept from it.
  writeFileSync(rotatedLogFile(d), wait(at(8), 'd'));
  writeFileSync(logFile(d), wait(at(9), 'e'));
  t('waits lost between two spans leave a gap', waitLog(d).spans.map((s) => [s.from, s.to === Infinity ? 'open' : s.to]), [[at(0), at(4, 9)], [at(8), 'open']]);
}
{
  const d = dirOf('again');
  rotate(d, wait(at(0), 'a'), at(0, 9));
  writeFileSync(logFile(d), wait(at(1), 'b'));
  // The start file cannot be written, so the rotation stops after the waits are kept.
  rmSync(join(d, 'leases.log.start.json'));
  mkdirSync(join(d, 'leases.log.start.json'));
  let stopped = false;
  try { rotateLog(d, CAP, at(1, 9)); } catch { stopped = true; }
  t('a rotation cut short after its waits were kept counts each once', [stopped, existsSync(logFile(d)), ids(d)], [true, true, ['a', 'b']]);
  rmSync(join(d, 'leases.log.start.json'), { recursive: true });
  t('and so does the one made again', [rotateLog(d, CAP, at(1, 9)), ids(d)], [true, ['a', 'b']]);
}
{
  const d = dirOf('refused');
  writeFileSync(waitsDir(d), 'not a folder');
  let threw = false;
  try { rotate(d, wait(at(0), 'a'), at(0, 9)); } catch { threw = true; }
  t('where the waits cannot be kept the log is not rotated', [threw, existsSync(logFile(d)), existsSync(rotatedLogFile(d))], [true, true, false]);
}

process.exit(fails ? 1 : 0);
