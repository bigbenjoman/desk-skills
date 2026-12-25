// suite: capacity check (a held subscription's next look, its retries and the hold OpenCode gave)
// layer: L1
// covers: desk/bin/capacity-check.mjs desk/bin/retry-wait.mjs desk/bin/go-usage.mjs tests/fixtures/opencode-go-usage.json tests/fixtures/capacity-recheck.json
// Every reading is a stub; nothing leaves the suite. The Go windows are the recorded usage response's, with
// their status and reset set per case. The recovery events and waits are fixtures/capacity-recheck.json's.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

const T = scratch('capacity-check-');
for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DESK_MACHINE']) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md') });
mkdirSync(process.env.DESK_USAGE_DIR, { recursive: true });
const { checkDue, deferCheck, nextCheck, readCheck, writeCheck } = await import('../desk/bin/capacity-check.mjs');
const { retryWait, stillWaiting } = await import('../desk/bin/retry-wait.mjs');
const G = await import('../desk/bin/go-usage.mjs');
const { record } = await import('../desk/bin/bench-quota.mjs');
const { goRow } = await import('../desk/bin/logins.mjs');
const { goWait } = await import('../desk/bin/codex-login.mjs');
const { reviewWaitOf, reviewWaitQuestion } = await import('../desk/bin/review-wait.mjs');
const { subscriptionStanding } = await import('../desk/bin/worker-endpoint.mjs');

const fx = JSON.parse(readFileSync(new URL('./fixtures/capacity-recheck.json', import.meta.url), 'utf8'));
const usageFx = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-usage.json', import.meta.url), 'utf8')).body.usage;
const MIN = 60_000, HOUR = 60 * MIN;
const now = Date.parse(fx.at);
const iso = (ms) => new Date(ms).toISOString();
const random = () => 0;

// ---- the waits
assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map((n) => retryWait(n, random) / MIN), fx.retry_minutes, 'failed reads back off from 1 minute to 15');
assert.equal(retryWait(1, () => 0.999) >= 48_000 && retryWait(50, () => 0.999) >= 12 * MIN, true, 'jitter shortens a wait by at most a fifth');
assert.equal(stillWaiting(iso(now), iso(now + MIN), now), true);
assert.equal(stillWaiting(iso(now), iso(now + MIN), now + MIN), false);
assert.equal(stillWaiting(iso(now), iso(now + MIN), now - HOUR), false, 'a clock moved back ends the wait rather than stretching it');
assert.equal(stillWaiting(null, iso(now + MIN), now), false);

// ---- the check a pass leaves
const line = ({ at = now, vendor = 'go', resets = now + HOUR, reason = 'no-login', candidates } = {}) => ({ at: iso(at), next_pass_at: iso(at + 3 * MIN),
  candidates: candidates ?? [{ key: 'A-1', kind: 'new', verdict: 'held', reason, stage: '0', pool: { login: 'main', vendor } }],
  usage: { login: 'main', vendor, window: 'five_hour', pct: 100, resets_at: resets == null ? null : iso(resets), reading_age_s: 0 } });
const armed = nextCheck(null, line(), { now, random });
assert.deepEqual(armed, { v: 1, event: 'reset', pool: { vendor: 'go', login: 'main' }, resets_at: iso(now + HOUR), set_at: iso(now), due_at: iso(now + HOUR), tries: 0 });
assert.equal(nextCheck(null, line(), { now, random: () => 1 }).due_at, iso(now + HOUR + 30_000), 'a reset is looked at up to 30 seconds after it');
assert.equal(nextCheck(armed, line({ at: now + 3 * MIN }), { now: now + 3 * MIN }), armed, 'the same reset keeps its time, so passes meanwhile never move it');
assert.deepEqual([checkDue(armed, now), checkDue(armed, now + HOUR), checkDue(null, now)], [false, true, false]);
assert.equal(nextCheck(armed, line({ reason: 'usage', vendor: 'claude' }), { now, random }).pool.vendor, 'claude', 'another pool\'s limit replaces it');
assert.equal(nextCheck(armed, line({ candidates: [] }), { now }), null, 'nothing waiting leaves no check');
assert.equal(nextCheck(armed, { ...line({ reason: 'slots' }), usage: undefined }, { now }), null, 'a pass no limit held leaves none');
assert.equal(nextCheck(null, line({ candidates: [{ key: 'A-1', kind: 'new', verdict: 'started', reason: 'started', login: 'main', vendor: 'go' }] }), { now }), null);

// AC3: still held past its reset, so the read failed: retried at growing waits, or when the reader may next be asked.
const past = (at) => line({ at, resets: now - MIN });
const first = nextCheck(armed, past(now), { now, random });
const second = nextCheck(first, past(now + MIN), { now: now + MIN, random });
assert.deepEqual([first.event, first.tries, first.due_at, second.tries, second.due_at], ['retry', 1, iso(now + MIN), 2, iso(now + 3 * MIN)]);
assert.equal(nextCheck(null, past(now), { now, retryAt: () => now + 4 * MIN }).due_at, iso(now + 4 * MIN));
assert.equal(nextCheck(null, line({ resets: null }), { now, random }).event, 'retry', 'a hold with no known reset is retried');
assert.equal(nextCheck(null, line({ vendor: 'claude', reason: 'usage', resets: now - MIN }), { now }), null, 'a Claude limit past its reset is never polled');
assert.equal(checkDue(armed, now - 2 * HOUR), true, 'a clock moved back brings the look forward');
const reArmed = nextCheck(armed, line({ at: now - 2 * HOUR }), { now: now - 2 * HOUR, random });
assert.deepEqual([reArmed.set_at, checkDue(reArmed, now - 2 * HOUR)], [iso(now - 2 * HOUR), false], 'and the pass it wakes sets it again, so it wakes once');

// AC2: a due check no pass answered is put off, never dropped, and is on disk for the next process.
const deferred = deferCheck(armed, { now: now + HOUR, random });
assert.deepEqual([deferred.event, deferred.tries, deferred.resets_at, deferred.due_at], ['retry', 1, armed.resets_at, iso(now + HOUR + MIN)]);
writeCheck(T, deferred);
assert.deepEqual(readCheck(T), deferred);
writeCheck(T, null); writeCheck(T, null);
assert.equal(readCheck(T), null);

// ---- the hold OpenCode gave (go-usage.mjs)
const sub = { ...goRow({ name: 'main', dir: join(T, 'main.key'), source: 'file', seq: 0, plan: 'Go Plus', model: 'opencode-go/kimi-k3' }), n: 1 };
const windows = (rolling = {}) => G.parseGoUsage({ usage: { ...usageFx, rolling: { ...usageFx.rolling, ...rolling } } }).windows;
let reads = 0;
const at = (ms) => ({ subs: [sub], ledger: join(T, 'ledger.jsonl'), rows: [], now: ms, random });
const gate = (ms, answer) => G.goStartGate(sub, { ...at(ms), check: async () => { reads += 1; return answer; } });
const full = { state: 'accepted', at: now, usage: windows({ status: 'rate_limited', percent: 100, resetsAt: iso(now + HOUR) }) };
const free = { state: 'accepted', at: now, usage: windows() };
const down = { state: 'error', why: 'OpenCode answered HTTP 503' };

assert.equal((await gate(now, down)).why, null, 'with no hold a failed read stops nothing, as before');
assert.equal((await gate(now, full)).kind, 'limit');
const reset = now + HOUR;
const unread = await gate(reset + 1000, down);
assert.deepEqual([unread.kind, unread.window, unread.resetsAt], ['limit', 'five_hour', reset / 1000], 'the reset passing with no answer keeps the hold');
assert.match(unread.why, /^at its 5-hour limit until OpenCode confirms its reset \(due .* UTC\): OpenCode answered HTTP 503$/);
assert.equal(G.goRetryAt('main', [sub]), reset + 1000 + MIN);
// What reports the gate's answer gives the same one, whatever older answer of OpenCode's it still shows.
const shown = (check) => G.goUsageBySubscription({ subs: [sub], ledger: join(T, 'ledger.jsonl'), rows: [], checks: check ? { main: check } : {}, now: reset + 2000 })[0].reading;
for (const c of [null, down, full, free]) assert.match(G.goStartWhy(shown(c), reset + 2000) ?? 'free', /until OpenCode confirms its reset/);
assert.match(G.goReadingsText([{ login: sub, reading: shown(down) }], reset + 2000), /5h at its limit, its reset not confirmed.* starts nothing: at its 5-hour limit/);
assert.equal(G.goStartWhy(shown({ ...free, at: reset + 2000 }), reset + 2000), null, 'an answer read since the hold was tried is OpenCode\'s word');

// Passes meanwhile ask nothing; each failed read after its wait doubles the next.
reads = 0;
await gate(reset + 30_000, free);
assert.equal(reads, 0, 'no read before the wait is over');
let clock = reset + 1000;
const waits = [];
for (const _ of fx.retry_minutes.slice(1)) {
  clock = G.goRetryAt('main', [sub]);
  assert.equal((await gate(clock, down)).kind, 'limit');
  waits.push((G.goRetryAt('main', [sub]) - clock) / MIN);
}
assert.deepEqual(waits, fx.retry_minutes.slice(1));

// The clock moved either way: held, and read again at once where it went back.
reads = 0;
assert.equal((await gate(clock + 90 * 24 * HOUR, down)).kind, 'limit', 'a clock months ahead lifts nothing');
assert.equal((await gate(now - 24 * HOUR, down)).kind, 'limit', 'nor one a day behind');
assert.equal(reads, 2);
const ahead = { state: 'accepted', at: now + 2 * HOUR, usage: full.usage };
assert.equal((await gate(now + 2 * HOUR, ahead)).kind, 'limit', 'at its limit by OpenCode, though this clock says the reset has passed');

// A review on this subscription waits on the same hold, and is never told to wait until a time gone by.
writeFileSync(sub.dir, 'sk-test-key\n', { mode: 0o600 });
const review = (ms) => goWait(sub, { ledger: join(T, 'ledger.jsonl'), now: ms });
await gate(now, full);
assert.deepEqual(review(now + 1000), { why: `is at its limit until ${iso(reset)}`, until: reset / 1000 }, 'the reset still ahead');
const parkedUntil = (w) => Date.parse(reviewWaitOf({ question: reviewWaitQuestion('#4 OpenCode Go Plus', w.why) }).until) / 1000;
const noRead = review(reset + 1000);
assert.equal(noRead.until, Math.ceil((reset + 1000 + 15 * MIN) / 1000), 'the reset passed, with no read of it tried yet: 15 minutes on');
assert.equal(parkedUntil(noRead), noRead.until, 'and its park names that time, so a pass requeues it');
await gate(reset + 1000, down);
const held = review(reset + 2000);
assert.match(held.why, /^is at its 5-hour limit until OpenCode confirms its reset \(due /);
assert.equal(held.until, Math.ceil(G.goRetryAt('main', [sub]) / 1000), 'and once one failed, until the next read');
assert.equal(parkedUntil(held), held.until);
const late = G.goRetryAt('main', [sub]) + 1000;
assert.equal(review(late).until, Math.ceil((late + 15 * MIN) / 1000), 'and 15 minutes on once that has passed too');

// The refusal reaches the worker guard and a resume too, whatever the ledger says.
assert.match(subscriptionStanding(sub, 15, { ledger: join(T, 'ledger.jsonl'), now: now + 2 * HOUR, check: down }).why, /5-hour limit until OpenCode confirms its reset/);
assert.equal(subscriptionStanding(sub, 15, { ledger: join(T, 'ledger.jsonl'), now: now + 2 * HOUR, check: { ...free, at: now + 2 * HOUR } }).why, null);

// Rolled back: the wake turned off (no check kept), or the hold's file cut short, and it is still held.
writeCheck(T, null);
assert.equal((await gate(now + 3 * HOUR, down)).kind, 'limit');
const file = join(process.env.DESK_USAGE_DIR, readdirSync(process.env.DESK_USAGE_DIR).find((f) => f.startsWith('go-hold.')));
writeFileSync(file, '{"v":1,');
assert.deepEqual([(await gate(now + 4 * HOUR, down)).kind, (await gate(now + 5 * HOUR, { ...down, state: 'accepted', why: undefined, usage: null })).kind], ['limit', 'limit']);
assert.equal((await gate(now + 6 * HOUR, { state: 'refused', why: '401' })).kind, 'key', 'a refused key is its own reason');
// A response that leaves the held window out does not end it; one that gives it room does.
await gate(now + 7 * HOUR, { ...full, at: now });
assert.equal((await gate(now + 7 * HOUR, { state: 'accepted', at: now, usage: { ...free.usage, five_hour: null } })).kind, 'limit');
const over = await gate(now + 8 * HOUR, free);
assert.deepEqual([over.why, over.kind, G.readGoHold(sub), G.goRetryAt('main', [sub])], [null, null, null, null]);

// AC3: a limit only desk's ledger gives is kept the same way once OpenCode cannot be read.
const spentAt = now + 10 * HOUR, spentLedger = join(T, 'spent.jsonl');
record({ id: 'spent', account: `opencode-go:${sub.model}`, keyFile: sub.dir, at: iso(spentAt), ended: iso(spentAt), allowance: 200 }, spentLedger);
const table = { ok: true, path: 'p', plans: [{ provider: 'OpenCode', plan: 'Go Plus', windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: sub.model }] }] };
const spent = { ledger: spentLedger, rows: [{ plans: 'p' }], plansOf: () => table };
const byLedger = (ms, answer) => G.goStartGate(sub, { ...at(ms), ...spent, check: async () => { reads += 1; return answer; } });
reads = 0;
assert.equal((await byLedger(spentAt, down)).kind, 'limit');
assert.equal((await byLedger(spentAt + 30_000, down)).kind, 'limit');
assert.equal(reads, 1, 'and is not read again before its wait is over');
const later = spentAt + 40 * 24 * HOUR;
assert.equal((await byLedger(later, down)).kind, 'limit', 'a clock past every window of the ledger lifts nothing');
assert.equal((await byLedger(spentAt - 24 * HOUR, down)).kind, 'limit', 'nor one moved back');
const used = (more) => G.goUsageBySubscription({ subs: [sub], ...spent, now: later, ...more })[0].reading.monthly;
assert.deepEqual([used({}).held, used({ held: false })], [true, null], 'a record of use is the ledger\'s own figure, never the hold');
assert.deepEqual([(await byLedger(later, { state: 'accepted', at: later, usage: null })).why, G.readGoHold(sub)], [null, null], 'OpenCode taking the key ends it, though it gives no figures');
assert.equal((await byLedger(spentAt + 1000, { state: 'accepted', at: spentAt + 1000, usage: null })).kind, 'limit', 'which leaves the limit to the ledger');
assert.equal(G.readGoHold(sub), null);
console.log('ok capacity check (AC1 to AC3, rollback)');
