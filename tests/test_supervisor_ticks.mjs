// suite: supervisor tick records (skip reasons, lock ages and next wake)
// layer: L1
import assert from 'node:assert/strict';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendTick, appendTrimmed, isOffer, killedPass, lockOutcome, lockRefusal, nextWake, roundDone, ticksPath, unchangedTick, wakesOf } from '../desk/bin/supervisor-ticks.mjs';
import { scratch } from './scratch.mjs';

const state = scratch('supervisor-ticks-');
const now = Date.parse('2026-12-21T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const everyMs = 180_000;
const passAt = iso(now - 60_000);
const recheckAt = now + 29 * 60_000;
const retryAt = iso(now + 30_000);
const wake = (opts = {}) => nextWake({ now, everyMs, ...opts });
const rows = () => readFileSync(ticksPath(state), 'utf8').trim().split('\n').map(JSON.parse);
const append = (record, opts) => appendTick(state, { now, repo: 'acme__widgets', batch: 'B-1', ...record, ...wake(opts) });

// AC1: the last pass and the deadline, including an earlier retry.
const skipped = unchangedTick(passAt, recheckAt);
assert.deepEqual(skipped, { outcome: 'skipped_unchanged', pass_at: passAt, pass_by: iso(recheckAt) });
assert.equal(unchangedTick(passAt, recheckAt, retryAt).pass_by, retryAt);
append(skipped, { passBy: recheckAt });
assert.deepEqual(rows()[0], { at: iso(now), repo: 'acme__widgets', batch: 'B-1', ...skipped, ...wake() });

// AC2 and AC3: both supervisor locks and live orchestrator locks, including a queue command.
for (const name of ['supervisor.tick.lock', 'supervisor.lock', 'orchestrator.lock']) {
  const file = join(state, name);
  writeFileSync(file, JSON.stringify({ pid: process.pid, since: passAt }));
  const record = lockOutcome(file, process.pid, now);
  assert.deepEqual(record, {
    outcome: name === 'orchestrator.lock' ? 'pass_running' : 'lock_held',
    lock: name, pid: process.pid, age_ms: 60_000,
  });
  append(record);
  assert.equal(rows().at(-1).outcome, record.outcome);
}
const orchestrator = join(state, 'orchestrator.lock');
writeFileSync(orchestrator, JSON.stringify({ pid: process.pid, since: passAt, by: 'queue.mjs stop A-1' }));
assert.equal(lockOutcome(orchestrator, process.pid, now).outcome, 'lock_held');
assert.equal(lockOutcome(orchestrator, process.pid + 1, now).age_ms, null);
// A refused pass names the holder and what it runs, and carries the same record; a lock gone or half written reads as unknown.
const refusal = lockRefusal(orchestrator, process.pid);
assert.equal(refusal.message, `another orchestrator holds the lock (pid ${process.pid}, queue.mjs stop A-1, since ${passAt}).\nif it is dead, remove ${orchestrator}`);
assert.deepEqual([refusal.held.outcome, refusal.held.pid], ['lock_held', process.pid]);
writeFileSync(orchestrator, '{');
assert.equal(lockRefusal(orchestrator, null).message, `another orchestrator holds the lock (pid ?, since ?).\nif it is dead, remove ${orchestrator}`);
writeFileSync(orchestrator, JSON.stringify({ pid: process.pid }));
utimesSync(orchestrator, new Date(passAt), new Date(passAt));
assert.equal(lockOutcome(orchestrator, process.pid, now).age_ms, 60_000);

// AC4: the timeout result is recorded independently of whether the pass printed a verdict.
const started = iso(now - 1_200_000);
const killed = killedPass({ error: { code: 'ETIMEDOUT' }, pid: 123 }, started, now);
append(killed);
assert.deepEqual(rows().at(-1), { at: iso(now), repo: 'acme__widgets', batch: 'B-1', outcome: 'pass_killed', pass_at: started, pid: 123, age_ms: 1_200_000, ...wake() });
assert.equal(killedPass({ signal: 'SIGTERM' }, started, now), null);

// AC5: known wake times compete with the regular timer. Unknown future events leave the timer due.
assert.deepEqual(wake(), { next_wake_at: iso(now + everyMs), wake_cause: 'timer' });
assert.deepEqual(wake({ exitAt: now + 20_000 }), { next_wake_at: iso(now + 20_000), wake_cause: 'exit' });
assert.deepEqual(wake({ intake: true, exitAt: now }), { next_wake_at: iso(now), wake_cause: 'intake' });
assert.deepEqual(wake({ parkAt: iso(now + 15_000), retryAt }), { next_wake_at: iso(now + 15_000), wake_cause: 'park_timer' });
assert.deepEqual(wake({ retryAt }), { next_wake_at: retryAt, wake_cause: 'retry' });
assert.equal(wake({ passBy: now + 1000 }).next_wake_at, iso(now + 1000));
assert.deepEqual(wake({ checkAt: iso(now + 5000), retryAt }), { next_wake_at: iso(now + 5000), wake_cause: 'capacity_check' });

// Trim at the same threshold as the round log, retaining the newest 500 entries.
writeFileSync(ticksPath(state), rows().map(JSON.stringify).join('\n').concat('\n').repeat(120));
append(skipped);
assert.equal(rows().length, 500);
assert.equal(rows().at(-1).outcome, 'skipped_unchanged');
const journal = join(state, 'journal.jsonl');
for (let n = 1; n <= 13; n += 1) appendTrimmed(journal, { n }, 10);
assert.deepEqual(readFileSync(journal, 'utf8').trim().split('\n').map((l) => JSON.parse(l).n), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

// DS-2054: what a round's files ask for, and which it deletes as it ends.
{
  const put = (name, body = {}) => { const file = join(state, name); writeFileSync(file, JSON.stringify(body)); return { file }; };
  const exit = put('A-1.1766829600.json'), offer = put('A-2.1766829600w.json', { wake: 'unblocked', ticket: 'A-2' });
  const named = put('A-1.1766829600123t.json', { wake: 'fix-try', ticket: 'A-1', batch: 'X-1' });
  const standing = put('A-3.1766829600124t.json', { wake: 'fix-try', ticket: 'A-3', batch: null });
  const asks = (...files) => { const w = wakesOf(files); return [[...w.keys], [...w.tries]]; };
  assert.deepEqual(asks(named), [[], ['X-1']], 'AC4: a try\'s wake asks for the batch it names, not for whichever hold its ticket');
  assert.deepEqual(asks(standing), [[], [null]], 'AC4: and the standing batch where it names that');
  assert.deepEqual(asks(exit, offer, named), [['A-1', 'A-2'], ['X-1']], 'AC6: a worker\'s exit and an offer beside it still ask by their tickets');
  assert.deepEqual(asks(put('A-4.1766829600125t.json', {})), [['A-4'], []], 'one naming no batch asks by its ticket');
  assert.deepEqual([exit, offer, named].map(isOffer), [false, true, true]);
  const done = (left, opts) => roundDone(left, { read: new Set(), ran: true, last: false, ...opts });
  assert.deepEqual(done([exit, named]), [], 'one that landed during a round starts the next');
  assert.deepEqual(done([exit, offer, named], { last: true }), [named], 'AC5, AC6: after the third round it goes, and a worker\'s exit and an offer stay for the tick they woke');
  assert.deepEqual(done([exit, named], { read: new Set([exit.file, named.file]) }), [exit, named]);
  assert.deepEqual(done([exit, named], { read: new Set([exit.file, named.file]), ran: false }), [], 'AC7: a round a lock kept a batch out of leaves its wakes');
  assert.deepEqual(done([exit, named], { read: new Set([exit.file, named.file]), ran: false, last: true }), [named]);
}
console.log('ok supervisor tick records (AC1–AC5, retention), and what wakes a round (DS-2054)');
