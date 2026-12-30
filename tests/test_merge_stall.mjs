// suite: DS-1468: a ready PR the merge driver never merges or holds, and result.pr on a done ticket
// layer: L2
import {
  driverSaid,
  driverStarted,
} from '../desk/bin/pass/driver-said.mjs';
import {
  STALL_LIMIT_MS,
  STALL_MS,
  STALE_BASE_MS,
  TURN_MS,
  WAKES_MAX,
  driverList,
  failedClaims,
  mergeStallItems,
  mergeStalls,
  seenKey,
  settleStall,
  stallFinding,
  stallLine,
  syncWaits,
  turnMs,
} from '../desk/bin/pass/merge-stall.mjs';
import { readStalled, runStalls } from '../desk/bin/pass/merge-stall-run.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import { applySet } from '../desk/bin/queue-writer.mjs';
import { scratch } from './scratch.mjs';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const green = (s) => s.checks.length > 0 && s.checks.every((c) => String(c.conclusion).toLowerCase() === 'success');
const ready = (key, pr, fields = {}) => ({ key, state: 'done', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: false, mergeState: 'CLEAN', head: HEAD, checks: [{ name: 'test', conclusion: 'success' }], ...fields } });
const hhmm = (ms) => `${new Date(ms).toISOString().slice(11, 19)}Z`;

// ---- AC3: first seen, then 15 minutes on ----------------------------------------------------------
{
  const first = mergeStalls({ tickets: [ready('DS-1', 2363)], now: NOW, green });
  t('AC3 a ready PR first seen is kept from now, and is no stall yet', j([first.seen[2363], first.stalls.length]), j([{ head: HEAD, since: NOW }, 0]));
  const later = NOW + STALL_MS;
  const log = [`${hhmm(NOW - 60_000)} #2363 draft (still reviewing)`, `${hhmm(later - 1000)} no ready PR changed for 3 loop(s) in a row: next look in 600s`];
  const r = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log, now: later, green });
  t('AC3 15 minutes clean and green with no merge or hold is a stall', j(r.stalls.map((x) => [x.key, x.pr, x.since])), j([['DS-1', 2363, NOW]]));
  t('AC3 the stall names what the driver last logged of the PR', r.stalls[0]?.last, log[0]);
  const f = stallFinding(r.stalls[0], 15);
  t('AC3 the finding is serious and names the PR and the driver\'s last line', f.what.startsWith('serious: ready PR #2363 (DS-1)') && f.evidence.some((e) => e.includes('draft (still reviewing)')), true);
  const held = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [...log, `${hhmm(later - 500)} #2363 HELD by §4 Merge holds — a person merges it`], now: later, green });
  t('AC3 a hold the driver logged since it went ready is no stall', held.stalls.length, 0);
  const oldHold = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [`${hhmm(NOW - 120_000)} #2363 HELD by §4 Merge holds`, `${hhmm(later - 1000)} #99 green at 9`], now: later, green });
  t('AC3 a hold the driver logged once before and has not repeated still accounts for it', oldHold.stalls.length, 0);
  const since = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [`${hhmm(NOW - 120_000)} #2363 HELD by §4 Merge holds`, `${hhmm(later - 1000)} #2363 green at aaaaaaaaa — confirming`], now: later, green });
  t('AC3 a later line of the PR that is no hold does not', since.stalls.length, 1);
  const loopHold = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [...log, `${hhmm(later - 500)} HOLDING on red main: test failed`], now: later, green });
  t('AC3 a loop holding every merge (a red base) accounts for it', loopHold.stalls.length, 0);
  for (const span of ['loop', 'sweep']) {
    const unread = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [...log, `${hhmm(later - 500)} the open PRs are unread this ${span}: unread: the mirror last confirmed its open PRs at 2026-12-09T11:50:00.000Z, over 120s ago — a fresh copy comes with the mirror's next cycle`], now: later, green });
    t(`DS-1248 a ${span} whose open PRs the GitHub mirror left unread accounts for it`, unread.stalls.length, 0);
  }
  const longer = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [`${hhmm(NOW)} #23630 HELD by §4 Merge holds`], now: later, green });
  t('AC3 a hold on a PR whose number starts with this one\'s is not this one\'s', longer.stalls.length, 1);
  const moved = mergeStalls({ tickets: [ready('DS-1', 2363, { head: 'b'.repeat(40) })], seen: first.seen, now: later, green });
  t('AC3 a new head starts the 15 minutes again', j([moved.stalls.length, moved.seen[2363].since]), j([0, later]));
  const oldRed = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [`${hhmm(NOW - 120_000)} #2363 red at bbbbbbbbb: test failed`], now: later, green });
  t('AC3 a red line about an earlier head accounts for none at this head', oldRed.stalls.length, 1);
  const thisRed = mergeStalls({ tickets: [ready('DS-1', 2363)], seen: first.seen, log: [`${hhmm(NOW - 120_000)} #2363 red at aaaaaaaaa: test failed`], now: later, green });
  t('AC3 a line about this head does', thisRed.stalls.length, 0);
}
// ---- AC3: what the driver said of a PR, repeats it left out of the log included --------------------
{
  const seen = { 2363: { head: HEAD, since: NOW - STALL_MS } };
  const heldLine = '#2363 HELD by §4 Merge holds — a person merges it';
  const held = mergeStalls({ tickets: [ready('DS-1', 2363)], said: { 2363: { at: NOW - 60_000, lines: [heldLine] } }, seen, log: [], now: NOW, green });
  t('AC3 a hold the driver still says, though its log line has scrolled away, accounts for it', held.stalls.length, 0);
  const dropped = mergeStalls({ tickets: [ready('DS-1', 2363)], said: { 2363: { at: NOW - STALL_MS - 1, lines: [heldLine] } }, seen, log: [`${hhmm(NOW - STALL_MS - 1)} ${heldLine}`], now: NOW, green });
  t('AC3 a hold the driver has not said for 15 minutes accounts for nothing: it no longer looks at the PR', j(dropped.stalls.map((x) => x.last)), j([heldLine]));
  const never = mergeStalls({ tickets: [ready('DS-1', 2363)], said: {}, seen, log: [`${hhmm(NOW - 60_000)} ${heldLine}`], now: NOW, green });
  t('AC3 with a driver keeping its record and none of the PR, the PR is a stall', never.stalls.length, 1);
  const confirming = mergeStalls({ tickets: [ready('DS-1', 2363)], said: { 2363: { at: NOW - 60_000, lines: ['#2363 green at aaaaaaaaa — confirming'] } }, seen, now: NOW, green });
  t('AC3 a PR the driver looks at and neither merges nor holds is a stall', confirming.stalls.length, 1);
}
// ---- DS-1692: #4489, held at its head, read as a stall ---------------------------------------------------
// The fixture is the driver's log of #4489 (a private repo's merge-driver.log, every line naming it, its
// step key replaced), from its last head going ready to the hold said again after the driver left it 108
// minutes untried.
{
  const HEAD4489 = `ce3303dcf${'0'.repeat(31)}`;
  const log = readFileSync(new URL('./fixtures/merge-driver-4489.log', import.meta.url), 'utf8').split('\n').filter(Boolean);
  const gap = log.findIndex((l) => l.startsWith('11:59:51Z'));
  const ticket = { ...ready('X-1', 4489, { head: HEAD4489 }) };
  const seen = { 4489: { head: HEAD4489, since: NOW - 705 * 60_000 } };
  const r = mergeStalls({ tickets: [ticket], seen, log: log.slice(0, gap), now: NOW, green });
  t('DS-1692 with no driver record, a hold the log says once, then only reuses its verdict, accounts for the PR', r.stalls.length, 0);
  const other = mergeStalls({ tickets: [{ ...ticket, pr_status: { ...ticket.pr_status, head: 'b'.repeat(40) } }], seen: { 4489: { head: 'b'.repeat(40), since: NOW - STALL_MS } }, log: log.slice(0, gap), now: NOW, green });
  t('DS-1692 but not at another head, and the stall names the hold, not the reuse', j([other.stalls.length, /HELD until/.test(other.stalls[0]?.last ?? '')]), j([1, true]));
  const untried = '#4489 not merging it this loop: main is red, and only its repair merges until it is green';
  const held = mergeStalls({ tickets: [ticket], said: { 4489: { at: NOW - 60_000, lines: [untried] } }, seen, now: NOW, green });
  t('DS-1692 a PR the driver leaves untried and says so (merge-driver.sh untried) is no stall', held.stalls.length, 0);
}
// ---- DS-1575: a green PR waiting its turn, or on its own sync try, is held, not left out --------------
{
  const seen = { 2363: { head: HEAD, since: NOW - 4 * STALL_MS } };
  const stalls = (line, fields = {}) => mergeStalls({ tickets: [{ ...ready('DS-1', 2363), ...fields }], said: { 2363: { at: NOW - 60_000, lines: [line] } }, seen, now: NOW, green }).stalls.length;
  const moved = '#2363 green at aaaaaaaaa, but main changed a.mjs since its checks ran at bbbbbbbbb';
  t('DS-1575 AC1 one held behind the PR first in order is no stall', stalls(`${moved}, and it is not next in order (#2360 is first) — HELD, not updated this loop`), 0);
  t('DS-1575 AC1 nor one the driver reads as not green yet while a check runs', j(['queued', 'in_progress'].map((s) => stalls(`#2363 not green yet (pending): merge extra check "mac" is ${s}`))), j([0, 0]));
  t('DS-1575 AC1 one waiting on a merge extra check that never reported, or was skipped, is a stall', j(['has not reported', 'is skipped on this head, waiting for its run'].map((s) => stalls(`#2363 not green yet (pending): merge extra check "mac" ${s}`))), j([1, 1]));
  t('DS-1575 AC1 one parked for a person to update is none', stalls('#2363 re-check and §3 pr-update-branch is no — parked for a person to update'), 0);
  t('DS-1575 AC1 nor one at the day\'s update cap', j(['not updated again until tomorrow', 'no sync try asked again until tomorrow'].map((s) => stalls(`#2363 its checks are stale, but the cap MERGE_DRIVER_UPDATE_MAX=3 — ${s}`))), j([0, 0]));
  const loop = (line) => mergeStalls({ tickets: [ready('DS-1', 2363)], said: {}, seen, log: [`${hhmm(NOW - 60_000)} ${line}`], now: NOW, green }).stalls.length;
  t('DS-1575 AC1 nor any while the git stop or the GitHub budget holds every merge', j(['held: git is stopped', 'GitHub reads are held for the budget (a refusal, or an empty bucket): listing again in 60s'].map(loop)), j([0, 0]));
  const wait = `${moved}; update already requested at aaaaaaaaa — waiting for it`;
  t('DS-1575 AC1 one whose update was asked for, with no sync try of its own, is a stall', stalls(wait), 1);
  const asked = (ms, head = HEAD) => ({ base_sync: { head, next: true, at: new Date(NOW - ms).toISOString() } });
  t('DS-1575 AC1 one whose sync try was just asked for is none', stalls(wait, asked(60_000)), 0);
  t('DS-1575 AC1 one asked for 15 minutes ago and not running is', stalls(wait, asked(STALL_MS)), 1);
  t('DS-1575 AC1 nor is one asked at an earlier head any cover', stalls(wait, asked(60_000, 'b'.repeat(40))), 1);
  // While its sync try runs, the ticket is no longer done, so its PR comes from the driver's open list.
  const running = (fix) => mergeStalls({ tickets: [{ key: 'DS-1', state: 'running', result: { pr: 2363 }, ...asked(4 * STALL_MS), fix: { kind: 'sync', format: true, pr: 2363, head: HEAD, ...fix } }],
    prs: [{ number: 2363, title: 'x', headRefName: 'x', baseRefName: 'main', isDraft: false, mergeStateStatus: 'CLEAN', headRefOid: HEAD, statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] }],
    said: { 2363: { at: NOW - 60_000, lines: [wait] } }, seen, now: NOW, green }).stalls.length;
  t('DS-1575 AC1 one whose sync try is running is none, however long ago it was asked', running({}), 0);
  t('DS-1575 AC1 one whose sync try finished and left its head is a stall again', running({ finished: '2026-12-09T11:50:00Z' }), 1);
}
// ---- DS-1761: six ready PRs, each waiting behind the PR first in order, read in one pass ---------------
// Each PR's head, the base commit its checks ran at and the PR first in order are from the driver's line
// in its finding.
{
  const SIX = [[2531, '89dd848e0', 'candidates.mjs, desk/bin/covered.mjs, desk/bin/intake.mjs and 10', '8ef1b2aff', 2515],
    [2525, '5490b895e', 'desk-q-audit.mjs, desk/bin/desk-q-model.mjs, desk/bin/desk-q.mjs and 7', 'fac7ca360', 2523],
    [2532, '57da65a88', 'desk-q-audit.mjs, desk/bin/desk-q-model.mjs, desk/bin/desk-q.mjs and 7', 'fac7ca360', 2523],
    [2529, 'a9f720ac9', 'desk-q-audit.mjs, desk/bin/desk-q-model.mjs, desk/bin/desk-q.mjs and 3', '7bd8f8a17', 2523],
    [2533, '1110c711d', 'desk-q-audit.mjs, desk/bin/desk-q-model.mjs, desk/bin/desk-q.mjs and 3', '7bd8f8a17', 2523],
    [2530, '891c08ab1', 'bench-arm3.mjs, desk/bin/bench-blind.mjs, desk/bin/bench-report.mjs and 3', '1e39a523a', 2524]];
  const tickets = SIX.map(([pr, head]) => ready(`DS-${pr}`, pr, { head: head.padEnd(40, '0') }));
  const seen = Object.fromEntries(SIX.map(([pr, head]) => [pr, { head: head.padEnd(40, '0'), since: NOW - 16 * 60_000 }]));
  const line = ([pr, head, files, ran, first], tail) => `#${pr} green at ${head}, but main changed desk/bin/${files} more since its checks ran at ${ran}, and it is not next in order (#${first} is first) — ${tail}`;
  const pass = (tail) => {
    const said = Object.fromEntries(SIX.map((x) => [x[0], { at: NOW - 60_000, lines: [line(x, tail)] }]));
    const log = SIX.map((x) => `${hhmm(NOW - 60_000)} ${line(x, tail)}`);
    return [mergeStalls({ tickets, said, seen, now: NOW, green }), mergeStalls({ tickets, seen, log, now: NOW, green })].map((r) => r.stalls.map((s) => s.pr));
  };
  t('DS-1761 six ready PRs held behind the first in order, as the driver says it now, are no stall, from its record or its log', j(pass('HELD, not updated this loop')), j([[], []]));
  t('DS-1822 AC3 as it said it on 11 Dec, with no HELD, none is either: each waits behind the PR it names first', j(pass('not updated this loop')), j([[], []]));
}
// ---- DS-1784: the thirteen stalls of 11 Dec, each at the time the pass reported it -----------------------
// Each PR's head, when it went ready, when the stall was reported and what the driver last said of it, from
// the findings and merge-driver.log; `ask` is when the driver asked the pass for the PR's sync try.
{
  const moved = (files, at) => `but main changed ${files} since its checks ran at ${at}`;
  const cases = [
    [2535, 'DS-1562', '566055332', '03:10:09', '03:26:15', `${moved('desk/bin/graduation.mjs, desk/bin/pass/ticketless-prs.mjs, desk/bin/pr-body.mjs and 9 more', '81e0e314e')}, and it is not next in order (#2525 is first) — not updated this loop`],
    [2534, 'DS-1560', '29b85f7b2', '04:02:54', '04:41:25', `${moved('tests/test_desk_q_spawn_once.mjs', 'fa68a4907')}, and it is not next in order (#2525 is first) — not updated this loop`],
    [2536, 'DS-1561', '274f7e6ab', '03:26:15', '04:41:25', `${moved('desk/bin/graduation.mjs, desk/bin/pass/ticketless-prs.mjs, desk/bin/pr-body.mjs and 10 more', '81e0e314e')}, and it is not next in order (#2525 is first) — not updated this loop`],
    [2539, 'DS-1564', 'ece0c022d', '05:08:55', '05:24:44', `${moved('desk/bin/borrow.mjs, desk/bin/desk-q-model.mjs, desk/bin/merge-driver.sh and 29 more', '3e0e9055a')}, and it is not next in order (#2527 is first) — not updated this loop`],
    [2540, 'DS-1566', 'fe3f4dff0', '05:08:55', '05:24:44', `${moved('desk/bin/borrow.mjs, desk/bin/desk-q-model.mjs, desk/bin/merge-driver.sh and 29 more', '3e0e9055a')}, and it is not next in order (#2527 is first) — not updated this loop`],
    [2545, 'DS-1570', 'c7accb7e6', '06:47:48', '07:12:52', `${moved('tests/compare_pass.mjs, tests/test_compare_pass.sh', '01d8d0d6b')}, and it is not next in order (#2527 is first) — not updated this loop`],
    [2542, 'DS-1567', '593625664', '08:44:19', '08:59:20', `${moved('skills/desk-checkout/scripts/claude_activity.py, tests/test_checkout.mjs', '15c0b909f')}, and it is not next in order (#2530 is first) — not updated this loop`],
    [2547, 'DS-1569', '55c32574a', '09:10:59', '09:28:52', `${moved('desk/bin/ci-commands.mjs, desk/bin/desk-ci.mjs, desk/bin/desk-env-cli.mjs and 5 more', '1568b7aa1')}, and it is not next in order (#2534 is first) — not updated this loop`],
    [2548, 'DS-1559', '85c7c16c1', '09:31:45', '09:49:19', `${moved('desk/bin/covered.mjs, desk/bin/intake.mjs, tests/prose_code.covers and 2 more', '75eaeafd7')}, and it is not next in order (#2531 is first) — not updated this loop`],
    [2529, 'DS-1556', 'd0f9cc5b6', '10:13:10', '10:31:19', `${moved('desk/bin/github-signin.mjs, desk/bin/health.mjs, desk/bin/needs-you.mjs and 4 more', '7d115a6e3')}, and it is not next in order (a sync try was already asked of the pass for it 3 times today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3) — not updated this loop`],
    [2539, 'DS-1564', '838a527c0', '16:11:44', '16:29:31', `${moved('desk/bin/batch.mjs, tests/test_batch.mjs', '95e44a36a')}, and it is not next in order (gh pr update-branch already ran 3 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3) — not updated this loop`],
    [2529, 'DS-1556', '47f86eb6f', '08:27:44', '09:28:52', 're-check -> sync try asked of the pass at 47f86eb6f: a base merge has fixes to run (§4 Format, or §4 Codegen for a check mapped to codegen), so a worker merges main in and runs them (the pass\'s sync try) rather than gh pr update-branch', '09:28:10'],
    [2536, 'DS-1561', '619dca58f', '11:51:50', '12:07:17', `${moved('desk-config.md, desk/bin/desk-env-cli.mjs, desk/bin/lever-changes.mjs and 10 more', 'fa3b6f5f0')}; update already requested at 619dca58f — waiting for it`, '11:53:00'],
  ];
  const day = (hms) => Date.parse(`2026-12-11T${hms}Z`);
  const stalls = (pr, key, h, since, at, line, fields = {}) => {
    const head = `${h}${'0'.repeat(31)}`;
    const ticket = { ...ready(key, pr, { head }), ...fields };
    return mergeStalls({ tickets: [ticket], said: { [pr]: { at: day(at) - 30_000, lines: [`#${pr} ${line.startsWith('re-check') ? '' : `green at ${h}, `}${line}`] } }, seen: { [pr]: { head, since: day(since) } }, now: day(at), green }).stalls.length;
  };
  const turn = cases.filter((c) => !c[6]);
  t('DS-1822 AC3 of the eleven, as the driver said it then, the nine behind the PR first in order read as held; the two at the update cap, as stalls',
    j(turn.map((c) => stalls(...c.slice(0, 6)))), j(turn.map((c) => (/ is first\)/.test(c[5]) ? 0 : 1))));
  t('DS-1784 as the driver says it now, HELD, none is', j(turn.map((c) => stalls(...c.slice(0, 5), c[5].replace(/ — not updated this loop$/, ' — HELD, not updated this loop')))), j(turn.map(() => 0)));
  const asked = cases.filter((c) => c[6]);
  t('DS-1784 the two waiting on a sync try asked of the pass read as stalls with no ask recorded on the ticket', j(asked.map((c) => stalls(...c.slice(0, 6)))), j([1, 1]));
  t('DS-1784 with the ask the driver recorded on the ticket (base_sync), neither is', j(asked.map((c) => stalls(...c.slice(0, 6), { base_sync: { head: `${c[2]}${'0'.repeat(31)}`, at: new Date(day(c[6])).toISOString() } }))), j([0, 0]));
}
// ---- DS-1791, DS-1792: eight more stalls of 11 Dec, each held behind the PR first in order ---------------
// Each PR's head, what main changed, the base its checks ran at, the PR first in order, when it went ready and
// when the stall was reported, from the findings; each read from the driver's record and, with none, its log.
{
  const cases = [
    [2552, 'DS-1573', '85ada3f21', 'desk/bin/desk-env-cli.mjs, desk/bin/promises.mjs, desk/bin/supervisor.mjs and 7 more', '61e50da04', 2540, '12:53:29.271', '13:44:44.141'],
    [2558, 'DS-1575', 'ed06c6e42', 'desk/bin/desk-env-cli.mjs, desk/bin/promises.mjs, desk/bin/supervisor.mjs and 4 more', '7d2bff080', 2540, '13:57:12.917', '14:14:26.955'],
    [2564, 'DS-1587', '99ff343bc', 'tests/test_needs_you.mjs', 'a6a42c5d0', 2540, '14:02:54.676', '14:18:31.806'],
    [2560, 'DS-1581', '46214f89e', 'docs/guide/development.md, tests/compare_pass.sh, tests/lib/automount_path.sh and 3 more', 'a6a42c5d0', 2542, '14:18:31.789', '14:35:55.574'],
    [2562, 'DS-1578', 'd1d75e094', 'docs/guide/development.md, tests/compare_pass.sh, tests/lib/automount_path.sh and 2 more', '847e9ba5c', 2542, '14:26:53.388', '14:45:06.571'],
    [2566, 'DS-1588', 'e9ab039d2', 'bin/desk-jira, desk/bin/merge-driver.sh, desk/bin/rerun.sh and 6 more', 'd204f5463', 2542, '15:33:40.320', '15:50:04.201'],
    [2559, 'DS-1580', 'f67040365', 'bin/desk-jira, desk/bin/aws-fallback.mjs, desk/bin/merge-driver.sh and 9 more', 'fe5cf81de', 2539, '15:19:36.348', '15:35:41.376'],
    [2565, 'DS-1584', 'de8955e1a', 'bin/desk-jira, desk/bin/aws-fallback.mjs, desk/bin/merge-driver.sh and 14 more', '847e9ba5c', 2539, '15:19:36.348', '15:35:41.376'],
  ];
  const day = (hms) => Date.parse(`2026-12-11T${hms}Z`);
  const reads = ([pr, key, h, files, ran, first, since, at], tail) => {
    const head = `${h}${'0'.repeat(31)}`;
    const now = day(at);
    const line = `#${pr} green at ${h}, but main changed ${files} since its checks ran at ${ran}, and it is not next in order (#${first} is first) — ${tail}`;
    const args = { tickets: [ready(key, pr, { head })], seen: { [pr]: { head, since: day(since) } }, now, green };
    return [mergeStalls({ ...args, said: { [pr]: { at: now - 30_000, lines: [line] } } }), mergeStalls({ ...args, log: [`${hhmm(now - 30_000)} ${line}`] })].map((r) => r.stalls.length);
  };
  t('DS-1822 AC3 the eight, as the driver said it then, read as held from its record and its log', j(cases.map((c) => reads(c, 'not updated this loop'))), j(cases.map(() => [0, 0])));
  t('DS-1791 DS-1792 as the driver says it now, HELD, none is', j(cases.map((c) => reads(c, 'HELD, not updated this loop'))), j(cases.map(() => [0, 0])));
}
// ---- DS-1822 AC3: the PR first in order that ready PRs wait behind is reported, not them ---------------
// The shape of 12 Dec 01:18 (merge-driver.log): ready PRs each HELD behind #2529, first in order with its
// checks running, read pass after pass.
{
  const WAIT = [[2539, '838a527c0'], [2562, 'd1d75e094'], [2564, '99ff343bc'], [2570, 'c4e999ba3']];
  const FRONT = `7c9e24b20${'0'.repeat(31)}`;
  const line = (pr, h, front = 2529) => `#${pr} green at ${h}, but main changed a.mjs since its checks ran at bbbbbbbbb, and it is not next in order (#${front} is first) — HELD, not updated this loop`;
  const waiting = WAIT.map(([pr, h]) => ready(`W-${pr}`, pr, { head: h.padEnd(40, '0') }));
  const front = { key: 'DS-1556', state: 'done', result: { pr: 2529 }, pr_status: { pr: 2529, state: 'OPEN', isDraft: false, mergeState: 'BLOCKED', head: FRONT, checks: [{ name: 'test', conclusion: null }] } };
  const said = (at, f) => Object.fromEntries(WAIT.map(([pr, h]) => [pr, { at: at - 30_000, lines: [line(pr, h, f)] }]));
  const read = (at, { tickets = [...waiting, front], seen = {}, f, ...more } = {}) => mergeStalls({ tickets, said: said(at, f), seen, now: at, green, ...more });
  const first = read(NOW);
  t('DS-1822 AC3 a first look keeps when the PRs began waiting behind the front, and reports nothing', j([first.seen['front:2529'], first.stalls.length]), j([{ head: FRONT, since: NOW }, 0]));
  t('DS-1822 AC3 nor while they have waited under TURN_MS, though each is ready past STALL_MS', read(NOW + TURN_MS - 1, { seen: first.seen }).stalls.length, 0);
  const late = read(NOW + TURN_MS, { seen: first.seen });
  t('DS-1822 AC3 after TURN_MS the front is the one stall, naming its ticket, head and the PRs behind it',
    j(late.stalls.map((x) => [x.key, x.pr, x.head, x.since, x.blocking])), j([['DS-1556', 2529, FRONT, NOW, WAIT.map(([pr]) => pr)]]));
  t('DS-1822 AC3 its last line is a waiting PR\'s, which names it', late.stalls[0]?.last, line(2539, '838a527c0'));
  const moved = read(NOW + TURN_MS, { seen: first.seen, tickets: [...waiting, { ...front, pr_status: { ...front.pr_status, head: 'c'.repeat(40) } }] });
  t('DS-1822 AC3 a new head on the front starts its time again', j([moved.stalls.length, moved.seen['front:2529']]), j([0, { head: 'c'.repeat(40), since: NOW + TURN_MS, left: [FRONT] }]));
  const next = read(NOW + TURN_MS, { seen: first.seen, f: 2540 });
  t('DS-1822 AC3 a front the driver moved past is no stall, and the one they now wait behind starts afresh', j([next.stalls.length, Object.keys(next.seen).filter((k) => k.startsWith('front:'))]), j([0, ['front:2540']]));
  const listed = read(NOW + TURN_MS, { seen: { 'front:2529': { head: FRONT, since: NOW } }, tickets: [...waiting, { key: 'DS-1556', state: 'running', branch: 'fix/DS-1556' }],
    prs: [{ number: 2529, title: 'x', headRefName: 'fix/DS-1556', baseRefName: 'main', isDraft: false, mergeStateStatus: 'BEHIND', headRefOid: FRONT, statusCheckRollup: [] }] });
  t('DS-1822 AC3 a front only the driver\'s open list shows is read from it', j(listed.stalls.map((x) => [x.key, x.pr, x.head])), j([['DS-1556', 2529, FRONT]]));
  const unknown = read(NOW + TURN_MS, { seen: { 'front:2529': { head: null, since: NOW } }, tickets: waiting });
  t('DS-1822 AC3 a front no ticket or list shows is still reported, by its number', j(unknown.stalls.map((x) => [x.key, x.pr, x.head])), j([[null, 2529, '']]));
  t('DS-1822 AC3 nor while the driver holds every merge', read(NOW + TURN_MS, { seen: first.seen, log: [`${hhmm(NOW)} HOLDING on red main: test failed`] }).stalls.length, 0);
  const own = read(NOW + TURN_MS, { seen: { ...first.seen, 2529: { head: FRONT, since: NOW } }, tickets: [...waiting, ready('DS-1556', 2529, { head: FRONT })] });
  t('DS-1822 AC3 a front that is itself a ready stall is reported once, as its own', j(own.stalls.map((x) => [x.pr, x.blocking ?? null])), j([[2529, null]]));
  const older = mergeStalls({ tickets: [...waiting, front], said: { 2539: { at: NOW - 30_000, lines: [line(2539, 'eeeeeeeee')] } }, now: NOW, green });
  t('DS-1822 AC3 a wait said of another head of the PR names no front', older.seen['front:2529'], undefined);
  const x = late.stalls[0];
  const f = stallFinding(x, 30);
  t('DS-1822 AC3 the finding names the front, how long it led and what waits behind it', f.what,
    'serious: PR #2529 (DS-1556) has been first in the merge order for 30 minutes, with ready PRs #2539, #2562, #2564, #2570 waiting behind it, and the merge driver neither merged it nor passed its turn on');
  t('DS-1822 AC3 and its evidence its head and the line that named it', j(f.evidence.slice(0, 2)), j([`PR #2529 at 7c9e24b20, first in order since ${new Date(NOW).toISOString()}`, `the driver last logged: ${line(2539, '838a527c0')}`]));
  t('DS-1822 AC3 the pass\'s line says the same', stallLine(x, 30, 'logged as a serious desk finding'),
    `merge stall: PR #2529 (DS-1556) first in order for 30 minutes with #2539, #2562, #2564, #2570 waiting behind it, and no merge or new head (logged as a serious desk finding); the driver last logged: ${line(2539, '838a527c0')}; woke it to look again`);
  t('DS-1822 TURN_MS is the driver\'s pass-over age and its longest pause between loops, from its settings or their defaults',
    j([turnMs({}), turnMs({ MERGE_DRIVER_HEAD_TURN_SECS: '3600', MERGE_DRIVER_BUSY_MAX_SECS: '300' }), turnMs({ MERGE_DRIVER_HEAD_TURN_SECS: 'x', MERGE_DRIVER_BUSY_MAX_SECS: '0' })]),
    j([2_400_000, 3_900_000, 2_400_000]));
  t('DS-1822 a ready PR\'s line is as before', stallLine({ pr: 1, key: 'K-1', last: null }, 15, 'logged'), 'merge stall: PR #1 (K-1) clean and green for 15 minutes with no merge and no hold from the merge driver (logged); the driver last logged: nothing; woke it to look again');
}
// ---- AC3: a ready PR its ticket's status does not show, from the driver's own open list ----------------
{
  const view = (number, fields = {}) => ({ number, title: 'a change', headRefName: 'claude/x', baseRefName: 'main', isDraft: false, mergeStateStatus: 'CLEAN', headRefOid: HEAD, statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }], ...fields });
  const tickets = [
    { key: 'DS-2', state: 'running', cloud: { pr: 2376 }, result: null },
    { key: 'DS-3', state: 'done', branch: 'fix/DS-3', result: null },
    { key: 'DS-4', state: 'done', cloud: { pr: 2380 }, result: null, pr_status: { pr: 2380, state: 'MERGED' } },
  ];
  const prs = [view(2376), view(2379, { title: 'fix(DS-3): the widget', headRefName: 'claude/fix-widget' }), view(2380), view(2390, { title: 'not a batch ticket' }), view(2391, { title: 'DS-3 too', isDraft: true }),
    view(2392, { title: 'fix(DS-9): follows DS-3' }), view(2393, { title: 'fix(DS-3): into a feature', baseRefName: 'feature/x' })];
  const first = mergeStalls({ tickets, prs, base: 'main', now: NOW, green });
  t('AC3 a ready PR recorded only under cloud.pr, or named only by its title, is watched; a merged, an unowned, a draft, another ticket\'s and another base\'s are not', j(Object.keys(first.seen)), j(['2376', '2379']));
  const r = mergeStalls({ tickets, prs, base: 'main', seen: first.seen, now: NOW + STALL_MS, green });
  t('AC3 each is a stall under its ticket after 15 minutes', j(r.stalls.map((x) => [x.pr, x.key])), j([[2376, 'DS-2'], [2379, 'DS-3']]));
  const recorded = mergeStalls({ tickets: [{ ...tickets[1], result: { pr: 2394 } }], prs: [...prs, view(2394, { headRefName: 'claude/y', isDraft: true })], base: 'main', now: NOW, green });
  t('AC3 a ticket whose recorded PR is open is not given another PR its title names, as the driver does not', j(Object.keys(recorded.seen)), j([]));
}
// ---- what is not ready is never kept --------------------------------------------------------------
{
  const notReady = [
    ready('A', 1, { isDraft: true }), ready('B', 2, { mergeState: 'BLOCKED' }), ready('C', 3, { checks: [{ name: 'test', conclusion: 'failure' }] }),
    { ...ready('D', 4), merged_at: '2026-12-09T11:00:00Z' }, ready('E', 5, { state: 'MERGED' }), { ...ready('F', 6), result: { pr: 7 } },
  ];
  const seen = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [n, { head: HEAD, since: NOW - 2 * STALL_MS }]));
  const r = mergeStalls({ tickets: notReady, seen, now: NOW, green });
  t('a draft, a blocked, a red, a merged PR and a status of another PR are no stall and are dropped', j([r.stalls.length, Object.keys(r.seen).length]), j([0, 0]));
  const states = ['CLEAN', 'HAS_HOOKS', 'UNSTABLE', 'BEHIND', 'BLOCKED', 'DIRTY', 'DRAFT', 'UNKNOWN', null];
  const kept = mergeStalls({ tickets: states.map((m, i) => ready(`M-${i}`, 100 + i, { mergeState: m })), now: NOW, green });
  t('every merge state GitHub sets: only CLEAN, HAS_HOOKS and UNSTABLE are ready', j(Object.keys(kept.seen).map((n) => states[n - 100])), j(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']));
}
// ---- DS-1555: a sync try of the PR next to merge that waits for a slot --------------------------------
{
  const sync = (more = {}) => ({ key: 'DS-1', state: 'triaged', fix: { kind: 'sync', format: true, pr: 2517, head: HEAD }, base_sync: { head: HEAD, next: true, at: new Date(NOW - 56 * 60_000).toISOString() }, ...more });
  const others = [{ key: 'N-1', state: 'running', stage: '0/9' }, { key: 'N-2', state: 'running', stage: '3/9' }, { key: 'N-3', state: 'running', stage: '4b/9' }];
  const read = (s, more = {}) => syncWaits({ tickets: [s, ...others], holders: ['N-1', 'N-2', 'N-3'], now: NOW, ...more });
  const why = (more) => read(sync(), more).map((w) => w.line.split(' to start: ')[1]).join();
  t('DS-1555 AC2 the line names the sync try, its wait and what holds the slots', j(read(sync()).map((w) => [w.key, w.pr, w.line])), j([['DS-1', 2517,
    'merge stall: PR #2517 (DS-1) is next to merge, and its sync try has waited 56 minutes to start: N-1 (Stage 0), N-2 (Stage 3), N-3 (Stage 4b) hold the slots; it takes the next one free']]));
  t('DS-1555 AC2 nothing is said before 15 minutes', read(sync({ base_sync: { head: HEAD, next: true, at: new Date(NOW - STALL_MS + 1).toISOString() } })).length, 0);
  t('DS-1555 AC2 nor once it runs, nor while it waits on the person, nor for one not next in merge order',
    j([read(sync({ state: 'running' })).length, read(sync({ open_questions: 1 })).length, read(sync({ base_sync: { head: HEAD, next: false, at: '2026-12-09T10:00:00Z' } })).length]), j([0, 0, 0]));
  t('DS-1555 AC2 slots full and a hold on every spawn besides: both are named, and no next slot is promised',
    why({ heldBy: () => 'available memory holds new workers' }), 'N-1 (Stage 0), N-2 (Stage 3), N-3 (Stage 4b) hold the slots; available memory holds new workers');
  t('DS-1555 AC2 with a slot free, what else holds it is named', why({ holders: [], heldBy: () => 'available memory holds new workers' }), 'available memory holds new workers');
  t('DS-1555 AC2 and with nothing known to hold it, the line says only that it did not start', why({ holders: [] }), 'this pass did not start it');
  t('DS-1762 one out of credit waits for that, not for a slot', read(sync({ usage_paused: { type: 'credit:vercel-token-pass', resets_at: null } })).map((w) => w.line.split(' to start: ')[1]).join(),
    "it waits for its subscription's credit");
  const busy = 'its branch fix/DS-1 is 72 commit(s) ahead of origin/fix/DS-1, not pushed';
  t('DS-1686 AC2 passed over for its worktree, the line names the worktree and not the tickets in the slots',
    why({ busyBy: (x) => (x.key === 'DS-1' ? busy : null) }), `its worktree is in use (${busy})`);
  t('DS-1686 AC2 a hold on every spawn besides is still named', why({ busyBy: () => busy, heldBy: () => 'available memory holds new workers' }),
    `its worktree is in use (${busy}); available memory holds new workers`);
}
// ---- DS-1685: a sync try queued and never started, as the driver logged #4563 ----------------------
// tests/fixtures/merge-driver-4563.log: the driver's recorded lines for #4563, its branch, paths and
// reviewer account renamed. Held next in order for a sync try its ticket queued and never started, the
// driver logged only waits and no-op re-asks for hours.
{
  const head = `7ef9d4cd1${'0'.repeat(31)}`;
  const log = readFileSync(new URL('./fixtures/merge-driver-4563.log', import.meta.url), 'utf8').split('\n').filter(Boolean);
  const run = (lines) => mergeStalls({ tickets: [ready('SV-1', 4563, { head })], seen: { 4563: { head, since: NOW - 6 * STALL_MS } }, log: lines, now: NOW, green }).stalls.length;
  t('DS-1685 the recorded wait on a sync try that never started reads as no hold', run(log), 1);
  const held = '05:50:27Z #4563 green at 7ef9d4cd1, but feat/BASE-1-feature changed docs/a.md, docs/b.md, docs/c.md and 92 more since its checks ran at fe14dfe4b; its sync try asked at 7ef9d4cd1 is queued on SV-1 and has not started in 111 minutes — HELD for the pass to start it';
  t('DS-1685 the driver\'s line for it now is a hold', run([...log, held]), 0);
}
// ---- an update that never landed, as the driver logged #2594 ---------------------------------------
{
  const head = `7835219c5${'0'.repeat(31)}`;
  const moved = '#2594 green at 7835219c5, but main changed desk/bin/follow-steps.mjs, desk/bin/follow-tools.mjs, skills/desk-review/references/phase-3-find.md and 2 more since its checks ran at e79785b74';
  const run = (line) => mergeStalls({ tickets: [ready('DS-1604', 2594, { head })], seen: { 2594: { head, since: NOW - 3 * STALL_MS } }, log: [`${hhmm(NOW - 60_000)} ${line}`], now: NOW, green }).stalls.length;
  t('DS-1823 the recorded wait on an update that never landed reads as no hold', run(`${moved}; update already requested at 7835219c5 — waiting for it`), 1);
  const pending = (at) => `${moved}; update already requested at ${at} (11:40Z) — HELD for it to land; with no new head 45 minutes after the request, it is asked once more`;
  t('DS-1903 as the driver says that wait now, HELD inside its limit, it is one', run(pending('7835219c5')), 0);
  t('DS-1903 but not an update asked for at another head', run(pending('eeeeeeeee').replace('green at 7835219c5', 'green at eeeeeeeee')), 1);
  t('DS-1823 AC2 the driver\'s hold once the re-ask gave no new head either is one', run(`${moved}; gh pr update-branch was asked twice at 7835219c5 and GitHub gave no new head either time — HELD: the update never landed, so a person updates its branch`), 0);
  t('DS-1823 AC2 the driver\'s line for an update GitHub refused is one', run(`${moved} and update-branch refused: GraphQL: merge conflict between base and head (updatePullRequestBranch) — backed off, and asked again after it`), 0);
}
// ---- DS-1920: a pass that reads the driver's record while its loop is still on the PR --------------------
// Each PR's head, the driver's lines and the times are from the findings and merge-driver.log. The record
// held only the loop's first line; the hold that ends the loop comes seconds after the read, and the log
// leaves it out where the loop before said the same.
{
  const behind = (files, ran, first) => `, but main changed ${files} since its checks ran at ${ran}, and it is not next in order (#${first} is first) — HELD, not updated this loop`;
  const cases = [
    [2677, '9a85735bc', '17T14:18:40.469', '17T14:48:07.374', '14:19', behind('CHANGELOG.md, desk/bin/desk-ui.mjs, desk/bin/gh-direct-reads.mjs and 19 more', '0ba181986', 2673)],
    [2818, '8f642ee29', '19T12:54:34.937', '19T14:28:39.163', '14:24', behind('desk/bin/desk-q-model.mjs, desk/bin/desk-q-waits.mjs, desk/bin/evidence.mjs and 10 more', '5cef68f25', 2816)],
    [2821, '669044a81', '19T14:58:19.626', '19T15:39:50.806', '15:29', behind('desk/bin/promises.mjs, docs/guide/autopilot.md, tests/test_promises.mjs', '356662e95', 2817)],
    [2817, '2abdc84e5', '19T17:01:09.087', '19T17:23:16.989', '17:02', behind('desk/bin/promise-holds.mjs, desk/bin/promises.mjs, docs/guide/autopilot.md and 1 more', '6ad756df7', 2816)],
    [2820, '2dcf3d0ac', '19T15:04:17.180', '19T17:25:20.435', '16:56', behind('desk/bin/evidence.mjs, desk/bin/promise-holds.mjs, desk/bin/promises.mjs and 4 more', 'd2fdb697f', 2816)],
    [2832, '39f57c293', '19T19:43:31.762', '19T20:19:17.299', '20:16', behind('desk/bin/desk-ui-jira.mjs, desk/ui/src/App.jsx, desk/ui/src/conversations.jsx and 31 more', 'b31c212e9', 2817)],
    [2820, '018b9f1e9', '19T19:21:35.137', '19T20:23:16.486', '20:22', behind('desk/bin/borrow.mjs, desk/bin/desk-ui-jira.mjs, desk/bin/mirror/events.mjs and 42 more', 'a14401926', 2817)],
    [2847, 'd34e6f62e', '20T13:58:58.609', '20T16:25:04.836', '16:04', behind('bin/desk-jira, desk/bin/codex-catalog.mjs, desk/bin/desk-codex.mjs and 12 more', '60840d588', 2843)],
    [2856, 'aa4ef9a9f', '20T16:36:17.107', '20T19:34:00.897', '19:17', behind('bin/desk-jira, desk-config.md, desk/bin/borrow.mjs and 26 more', 'fd6ceaaa3', 2850)],
  ];
  const day = (s) => Date.parse(`2026-12-${s}Z`);
  const reused = (pr, h, at) => `#${pr} verdict reused at ${h}, read at ${at}Z: its head, checks and merge state are unchanged — no gate reads`;
  const read = ([pr, h, since, at, verdict, tail], rec = {}) => {
    const head = h.padEnd(40, '0');
    const lines = [reused(pr, h, verdict)];
    return mergeStalls({ tickets: [ready(`DS-${pr}`, pr, { head })], said: { [pr]: { at: day(at) - 100, lines, prev: [...lines, `#${pr} green at ${h}${tail}`], ...rec } }, seen: { [pr]: { head, since: day(since) } }, now: day(at), green });
  };
  t('DS-1920 DS-1946 each read mid-loop is held by what the loop before said of it', j(cases.map((c) => read(c).stalls.length)), j(cases.map(() => 0)));
  t('DS-1920 DS-1946 the PR each waits behind keeps its place through such a read', j(cases.map((c) => Object.keys(read(c).seen).filter((k) => k.startsWith('front:')))), j([2673, 2816, 2817, 2816, 2816, 2817, 2817, 2843, 2850].map((n) => [`front:${n}`])));
  t('DS-1920 DS-1946 one whose loop before gave no hold either is a stall', j(cases.map((c) => read(c, { prev: [reused(c[0], c[1], c[4])] }).stalls.length)), j(cases.map(() => 1)));
  t('DS-1920 nor does a hold of an earlier head account for it', read(cases[0], { prev: ['#2677 red at bbbbbbbbb: test failed'] }).stalls.length, 1);
  t('DS-1920 nor the loop before, once the driver has said nothing for 15 minutes', read(cases[0], { at: day(cases[0][3]) - STALL_MS }).stalls.length, 1);
  const fronts = (line) => Object.keys(read(cases[0], { lines: [reused(...cases[0].slice(0, 2), '14:19'), line] }).seen).filter((k) => k.startsWith('front:'));
  t('DS-1920 a loop that has said its hold is read alone: the front is the one it names', j(fronts(`#2677 green at 9a85735bc${behind('a.mjs', '0ba181986', 2700)}`)), j(['front:2700']));
  const main = '#2677 green at 9a85735bc, but main changed a.mjs since its checks ran at 0ba181986';
  t('DS-1920 and one that names none, a hold or a turn taken, waits behind no PR', j([
    `${main} and update-branch refused: conflict — backed off, and asked again after it`,
    `${main} -> sync try asked of the pass at 9a85735bc: a base merge has fixes to run`,
    `${main} -> gh pr update-branch (new head and fresh checks follow)`,
    `${main}; its sync try was already asked of the pass at 9a85735bc — waiting for it`,
    '#2677 green at 9a85735bc — confirming on the next loop before merging',
  ].map(fronts)), j([[], [], [], [], []]));
  t('DS-1903 so does one that awaits its gh update, HELD, or a sync try, at the head it moved off', j([
    '(14:40Z) — HELD for it to land; with no new head 45 minutes after the request, it is asked once more',
    '— waiting for it',
  ].map((wait) => fronts(`#2677 BEHIND; update already requested at eeeeeeeee ${wait}`))), j([[], []]));
  const steps = [
    '#2677 its clean review at 1a2b3c4d5 holds at 9a85735bc: only clean merges of main and empty commits came since',
    '#2677 its clean review at 1a2b3c4d5 is carried to 9a85735bc, not reviewed there: its own diff is unchanged, and main\'s range a..b changed none of the files it rests on',
    '#2677 §4 Merge holds met with no person: a routine — a.mjs',
  ];
  t('DS-1920 a loop past its first line and not yet at its hold is still held by the loop before, and keeps its place',
    j(steps.map((l) => [read(cases[0], { lines: [reused(2677, '9a85735bc', '14:19'), l] }).stalls.length, fronts(l)])), j(steps.map(() => [0, ['front:2673']])));
}
// ---- DS-1920: a driver just restarted, its record empty until its first loop reaches the PR -------------
{
  const hold = '#2363 green at aaaaaaaaa, but main changed a.mjs since its checks ran at bbbbbbbbb, and it is not next in order (#2360 is first) — HELD, not updated this loop';
  const step = '#2363 its clean review at ccccccccc holds at aaaaaaaaa: only clean merges of main and empty commits came since';
  const run = (rec, startedAt, last = hold) => {
    const r = mergeStalls({ tickets: [ready('DS-1', 2363)], said: rec ? { 2363: { at: NOW - 1000, prev: [], ...rec } } : {}, startedAt, seen: { 2363: { head: HEAD, since: NOW - 4 * STALL_MS } }, log: [last, ...(rec?.lines ?? [])].map((l) => `${hhmm(NOW - 60_000)} ${l}`), now: NOW, green });
    return [r.stalls.length, 'front:2360' in r.seen];
  };
  const started = NOW - 60_000;
  t('DS-1920 a PR the driver before held is still held, and waits behind the same PR, until the new one\'s first loop is done with it', j([run(null, started), run({ lines: [step] }, started)]), j([[0, true], [0, true]]));
  t('DS-1920 but not 15 minutes after the start, nor where the start is unknown', j([run(null, NOW - STALL_MS), run(null, null)]), j([[1, false], [1, false]]));
  t('DS-1920 nor where the log held it at another head, nor once the new driver has a loop before of its own', j([run(null, started, '#2363 red at bbbbbbbbb: test failed'), run({ lines: [step], prev: [step] }, started)]), j([[1, false], [1, false]]));
}
// ---- DS-1920: #2672, read 8 seconds into the confirmation that follows its lifted review hold -------------
{
  const head = `647f45db0${'0'.repeat(31)}`;
  const at = Date.parse('2026-12-18T02:40:43.974Z');
  const since = Date.parse('2026-12-18T02:40:35Z');
  const run = (rec, now = at) => mergeStalls({ tickets: [ready('DS-1647', 2672, { head })], said: { 2672: { at: now - 5000, lines: ['#2672 green at 647f45db0 — confirming on the next loop before merging'], prev: [], green: { head, since }, ...rec } }, seen: { 2672: { head, since: Date.parse('2026-12-18T01:42:40.634Z') } }, now, green }).stalls.length;
  t('DS-1920 a PR the driver began confirming seconds ago is no stall', run(), 0);
  t('DS-1920 nor on the loop after, still confirming', run({ lines: ['#2672 green at 647f45db0 — confirming'], prev: ['#2672 green at 647f45db0 — confirming on the next loop before merging'] }, at + 41_000), 0);
  t('DS-1920 one confirming for 15 minutes is', run({}, since + STALL_MS), 1);
  t('DS-1920 as is one whose confirmation is of another head, or not recorded', j([run({ green: { head: 'b'.repeat(40), since } }), run({ green: null })]), j([1, 1]));
  t('DS-1920 nor is one the driver is merging, or reads afresh on the next loop to merge, however long since it was green', j([
    ['#2672 gate GREEN at 647f45db0 — merging (pinned to that commit)'],
    ['#2672 green at 647f45db0: nothing holds it now, and its verdict was reused while it was held — read afresh before merging'],
  ].map((lines) => run({ lines }, since + 2 * STALL_MS))), j([0, 0]));
  t('DS-1920 a green record the driver said nothing of confirming for does not account for it', run({ lines: ['#2672 green at 647f45db0; update already requested at 647f45db0 — waiting for it'] }), 1);
}
// ---- DS-1920: the record as the driver writes it --------------------------------------------------------
{
  const dir = scratch('merge-stall-said-');
  t('DS-1920 no driver directory, or one with no record, is no record', j([driverSaid(join(dir, 'none')), driverSaid(dir)]), j([null, null]));
  t('DS-1920 nor does either say when a driver started', j([driverStarted(join(dir, 'none')), driverStarted(dir)]), j([null, null]));
  const run = join(dir, 'said.7');
  mkdirSync(run);
  t('DS-1920 a driver started when its record was made', Math.abs(Date.now() - driverStarted(dir)) < 60_000, true);
  const put = (name, text, secs) => { writeFileSync(join(run, name), text); utimesSync(join(run, name), secs, secs); };
  t('DS-1920 a record with no PR in it yet is an empty one', j(driverSaid(dir)), j({}));
  put('5', '12\n#5 verdict reused\n', 2000);
  put('5.prev', '11\n#5 verdict reused\n#5 HELD\n', 1000);
  put('6.prev', '11\n#6 HELD\n', 1000);
  put('loop', '12\nno ready batch PRs\n', 2000);
  writeFileSync(join(dir, 'green-5'), `${HEAD} 1900\n`);
  t('DS-1920 each PR\'s lines, the loop before\'s and its confirmation are read', j(driverSaid(dir)[5]), j({ at: 2_000_000, lines: ['#5 verdict reused'], prev: ['#5 verdict reused', '#5 HELD'], green: { head: HEAD, since: 1_900_000 } }));
  t('DS-1920 one whose new record the driver has not begun still has its last, and no other file is a PR\'s', j([driverSaid(dir)[6], Object.keys(driverSaid(dir))]), j([{ at: 1_000_000, lines: [], prev: ['#6 HELD'], green: null }, ['5', '6']]));
  const newer = join(dir, 'said.8');
  mkdirSync(newer);
  writeFileSync(join(newer, '5'), '1\n#5 MERGED\n');
  t('DS-1920 of two drivers\' records of a PR, the later stands', j(driverSaid(dir)[5].lines), j(['#5 MERGED']));
}
// ---- DS-1929: a PR the driver updated after the pass read its status -------------------------------
// #2962 and #2965 of 24 Dec 2026: heads, times and driver lines from their findings and merge-driver.log.
{
  const day = (hms) => Date.parse(`2026-12-24T${hms}Z`);
  const iso = (ms) => new Date(ms).toISOString();
  const count = (args) => mergeStalls({ green, ...args }).stalls.length;
  const H2962 = '88b6ef53581c8c454398cfdefce0fa0514a30bd1';
  const moved = '#2962 green at 88b6ef535, but main changed desk/bin/desk-ui-models.mjs, desk/bin/desk-ui.mjs, desk/bin/maintenance.mjs and 50 more since its checks ran at 1d49157ed; it changes desk/ui/src/system.jsx too, so it is not merged behind';
  const ask = `${moved} -> gh pr update-branch (new head and fresh checks follow)`;
  const now = day('05:31:56.229');
  const at2962 = (lines, more = {}) => ({ tickets: [ready('DS-1883', 2962, { head: H2962, at: iso(day('05:28:00')) })], seen: { 2962: { head: H2962, since: day('04:52:25.734') } }, said: { 2962: { at: day('05:29:13'), lines } }, now, ...more });
  t('DS-1929 AC1 AC4 #2962, its update just asked for at the head the pass read, is no stall', count(at2962([ask])), 0);
  t('DS-1929 AC1 nor is one updated for being BEHIND, or for a fresh merge ref', j(['#2962 BEHIND -> gh pr update-branch (new head and fresh checks follow)', '#2962 at 88b6ef535 has had no mergeability answer from GitHub for 31 minutes — its merge ref looks wedged; gh pr update-branch once for a fresh merge ref'].map((l) => count(at2962([l])))), j([0, 0]));
  t('DS-1929 AC1 an update asked for at the head it moved off accounts for nothing', count(at2962([ask.replace('88b6ef535', 'e93af9775')], { seen: { 2962: { head: H2962, since: day('04:52:25.734'), left: ['e93af9775'.padEnd(40, '0')] } } })), 1);
  t('DS-1929 AC3 once the driver only waits for an update that gave no new head, it is a stall', count(at2962([`${moved}; update already requested at 88b6ef535 — waiting for it`])), 1);
  t('DS-1929 AC3 so it is where the driver asks again after the first gave none', count(at2962([`${moved}; the update requested at 88b6ef535 is stale (no new head 45 minutes after it) — dropped, and updating again`, ask])), 1);
  t('DS-1929 AC3 and where the driver has not looked at it for 15 minutes since asking, or only its log says it asked', j([count(at2962([ask], { said: { 2962: { at: now - STALL_MS, lines: [ask] } } })), count(at2962([ask], { said: null, log: [`05:29:13Z ${ask}`] }))]), j([1, 1]));
  const REUSED = '#2962 verdict reused at 88b6ef535, read at 05:28Z: its head, checks and merge state are unchanged — no gate reads';
  const midLoop = (lines, prev) => count(at2962([], { said: { 2962: { at: now - 1000, lines, prev } } }));
  t('DS-1920 an update the loop before asked for stands while this loop is still on the PR', midLoop([REUSED], [REUSED, ask]), 0);
  t('DS-1920 but not once this loop only waits for it, nor where that one asked again after an update that gave no new head', j([
    midLoop([REUSED, `${moved}; update already requested at 88b6ef535 — waiting for it`], [REUSED, ask]),
    midLoop([REUSED], [`${moved}; the update requested at 88b6ef535 is stale (no new head 45 minutes after it) — dropped, and updating again`, ask]),
  ]), j([1, 1]));

  const OLD = 'c21c78891fec67f19bfbd7f50d377bad3c0d2004', NEW = '522130552b309e810290f04970f8af38fa62a1e6';
  const at = day('06:49:14.619'), read = day('06:41:49');
  const lines = ['#2965 its clean review at c21c78891 holds at 522130552: only clean merges of main and empty commits came since', '#2965 green at 522130552 — confirming on the next loop before merging'];
  const view = (fields = {}) => ({ number: 2965, title: 'x', headRefName: 'x', baseRefName: 'main', isDraft: false, mergeStateStatus: 'CLEAN', headRefOid: NEW, statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }], ...fields });
  const args = { tickets: [ready('DS-1881', 2965, { head: OLD, at: iso(read) })], seen: { 2965: { head: OLD, since: day('04:45:07.180') } }, now: at, green };
  const said = { 2965: { at: day('06:46:44'), lines } };
  const list = { prs: [view()], prsAt: day('06:46:31') };
  const run = (more) => { const r = mergeStalls({ ...args, ...more }); return [r.stalls.length, r.seen[2965] ?? null]; };
  t('DS-1929 AC2 AC4 #2965, at a newer head in the driver\'s record, is no stall and its time starts again there', j(run({ said })), j([0, { head: '522130552', since: at, left: [OLD] }]));
  t('DS-1929 AC2 so it is where only the driver\'s list shows the newer head', j(run({ said: {}, ...list })), j([0, { head: NEW, since: at, left: [OLD] }]));
  t('DS-1929 AC2 or both do', j(run({ said, ...list })), j([0, { head: NEW, since: at, left: [OLD] }]));
  t('DS-1929 AC2 one whose checks still run at the newer head has no time until it is ready, only the head it left', j(run({ said: {}, ...list, prs: [view({ mergeStateStatus: 'BLOCKED' })] })), j([0, { head: NEW, left: [OLD] }]));
  const later = mergeStalls({ tickets: [ready('DS-1881', 2965, { head: NEW, at: iso(at + STALL_MS) })], seen: { 2965: { head: '522130552', since: at } }, said: {}, now: at + STALL_MS, green });
  t('DS-1929 AC2 the time from a head known by nine characters goes on at the full one', j(later.stalls.map((x) => [x.head, x.since])), j([[NEW, at]]));
  const confirmed = (since) => run({ said: { 2965: { at: at - 1000, lines, green: { head: NEW, since } } }, seen: { 2965: { head: '522130552', since: at - STALL_MS, left: [OLD] } } })[0];
  t('DS-1920 one confirming at a head known by nine characters is no stall, until it has confirmed for 15 minutes', j([confirmed(at - 8000), confirmed(at - STALL_MS)]), j([0, 1]));
  t('DS-1929 AC2 a status taken after the list was written, from an older read, does not hide the list\'s newer head', j(run({ said: {}, ...list, tickets: [ready('DS-1881', 2965, { head: OLD, at: iso(list.prsAt + 60_000) })] })), j([0, { head: NEW, since: at, left: [OLD] }]));
  t('DS-1929 AC2 a list the driver has not written for 15 minutes moves nothing', run({ said: {}, ...list, prsAt: at - STALL_MS })[0], 1);
  const late = (fields) => { const r = mergeStalls({ tickets: [ready('DS-1881', 2965, { head: NEW, at: iso(read), ...fields })], prs: [view({ headRefOid: OLD })], prsAt: at, seen: args.seen, said: { 2965: { at: at - 60_000, lines: ['#2965 BEHIND; update already requested at c21c78891 — waiting for it'] } }, now: at, green }); return [r.stalls.length, r.seen[2965] ?? null]; };
  t('DS-1929 AC2 nor does a late copy of the list still at the head the PR has left', j(late({})), j([0, { head: NEW, since: at, left: [OLD] }]));
  t('DS-1929 AC2 and that head is not judged from the list while checks run at the newer one', j(late({ mergeState: 'BLOCKED', checks: [{ name: 'test', conclusion: null }] })), j([0, { head: NEW, left: [OLD] }]));
  // The status cannot be read again, so it stays at the old head. One pass every five minutes, each with the
  // PR's list view (null: the driver is writing the list), from what `seen` held before the first:
  // -> each pass's stalls, by head and the pass their time began at.
  const passes = (seen, views) => { let kept = seen; return views.map((v, n) => {
    const time = at + n * 5 * 60_000;
    const r = mergeStalls({ ...args, prs: v ? [v] : [], prsAt: time - 1000, said: {}, seen: kept, now: time });
    kept = r.seen;
    return r.stalls.map((x) => [x.head, (x.since - at) / (5 * 60_000)]);
  }); };
  const pending = view({ mergeStateStatus: 'BLOCKED' });
  t('DS-1929 AC2 a status that stays at the old head does not restart the newer one\'s time, so a stall there is reported', j(passes(args.seen, [view(), view(), view(), view()])), j([[], [], [], [[NEW, 0]]]));
  t('DS-1929 AC2 nor does it bring the old head back once the newer one\'s checks have run', j(passes(args.seen, [pending, view(), view(), view(), view(), view()])), j([[], [], [], [], [[NEW, 1]], [[NEW, 1]]]));
  t('DS-1929 AC2 nor where the PR was first seen ready at the newer head', j(passes({}, [view(), view(), view(), view()])), j([[], [], [], [[NEW, 0]]]));
  t('DS-1929 AC2 nor after a pass that found no list', j(passes(args.seen, [view(), null, view(), view(), view(), view()])), j([[], [], [], [], [], [[NEW, 2]]]));

  // The PR first in order, with a ready PR waiting behind it.
  const wait = '#2964 green at 29ad4da4b, but main changed a.mjs since its checks ran at a57fdadf1, and it is not next in order (#2965 is first) — HELD, not updated this loop';
  const front = (more) => mergeStalls({ ...args, tickets: [ready('DS-1880', 2964, { head: '29ad4da4b'.padEnd(40, '0') }), ready('DS-1881', 2965, { head: OLD, mergeState: 'BEHIND', at: iso(read) })],
    seen: { 'front:2965': { head: OLD, since: at - TURN_MS } }, ...more, said: { 2964: { at: day('06:46:44'), lines: [wait] }, ...more.said } }).stalls.map((x) => x.pr);
  t('DS-1929 a PR first in order is reported at the head it kept, but not once updated or at a newer head',
    j([front({}), front({ said: { 2965: { at: day('06:46:44'), lines: ['#2965 BEHIND -> gh pr update-branch (new head and fresh checks follow)'] } } }), front({ said }), front(list)]), j([[2965], [], [], []]));
}
// ---- DS-1921: #2816, judged at the head its sync try had just moved it off -------------------------------
// Heads, times and the driver's line from its finding and merge-driver.log: the new head's checks started at
// 17:05:06, the pass that took the try as finished looked at 17:05:57, and the driver next looked at 17:06:13.
{
  const day = (hms) => Date.parse(`2026-12-19T${hms}Z`);
  const iso = (ms) => new Date(ms).toISOString();
  const H = '7527cf845b2411a42b4cf5c06d5e8e87ab826670';
  const now = day('17:05:57.712'), ended = day('17:05:17.059');
  const wait = '#2816 green at 7527cf845, but main changed desk/bin/promise-holds.mjs, desk/bin/promises.mjs, docs/guide/autopilot.md and 1 more since its checks ran at 6ad756df7; update already requested at 7527cf845 — waiting for it';
  const ticket = (fix = {}) => ({ ...ready('DS-1711', 2816, { head: H, at: iso(ended) }), base_sync: { head: H, next: true, at: iso(day('16:02:21')) }, fix: { kind: 'sync', format: true, pr: 2816, head: H, finished: iso(ended), ...fix } });
  const said = (at) => ({ 2816: { at, lines: [wait], prev: [wait] } });
  const run = ({ fix, at = day('17:05:09'), ...more } = {}) => mergeStalls({ tickets: [ticket(fix)], said: said(at), seen: { 2816: { head: H, since: day('16:03:25.011') } }, now, green, ...more }).stalls.map((x) => x.pr);
  t('DS-1921 #2816, its sync try just finished and the driver not back to it since, is no stall', j(run()), j([]));
  t('DS-1921 nor is one the driver has said something of from a copy that may predate the push', j(run({ now: ended + 180_000, at: ended + 120_000 })), j([]));
  t('DS-1921 one the driver still finds at that head past that is a stall', j(run({ now: ended + 180_000, at: ended + 120_001 })), j([2816]));
  t('DS-1921 as is one it says nothing of for 15 minutes after the try', j([run({ now: ended + STALL_MS - 1 }), run({ now: ended + STALL_MS })]), j([[], [2816]]));
  t('DS-1921 nor does a try at another head, of another kind, or dropped before a worker ran it, account for it', j([{ head: 'b'.repeat(40) }, { kind: 'ci' }, { no_worker: true }].map((fix) => run({ fix }))), j([[2816], [2816], [2816]]));
  const behind = '#2817 green at 2abdc84e5, but main changed a.mjs since its checks ran at 6ad756df7, and it is not next in order (#2816 is first) — HELD, not updated this loop';
  const front = (fix) => mergeStalls({ tickets: [ticket(fix), ready('DS-1639', 2817, { head: '2abdc84e5'.padEnd(40, '0') })], said: { ...said(day('17:05:09')), 2817: { at: day('17:05:09'), lines: [behind] } }, seen: { 'front:2816': { head: H, since: now - TURN_MS } }, now, green }).stalls.map((x) => x.pr);
  t('DS-1921 nor is it reported as the front ready PRs wait behind, unless the try was at another head', j([front(), front({ head: 'b'.repeat(40) })]), j([[], [2816]]));
}
// ---- DS-1921: #2801, ready while main was red --------------------------------------------------------------
// The driver of 19 Dec said nothing of a PR it left untried on a red base, and its line holding every merge was
// 41 lines back in its log when the pass looked.
{
  const day = (s) => Date.parse(`2026-12-${s}Z`);
  const H = 'd106fef56e08e11dd3a58d463b805a5269bba8bf';
  const now = day('19T00:32:15.144');
  const held = '#2801 green at d106fef56, but main changed desk/bin/spawn-worker.sh, skills/desk-autopilot/references/concurrency-and-memory.md, tests/import_order.mjs and 2 more since its checks ran at 84ac076e5, and it is not next in order (#2797 is first) — HELD, not updated this loop';
  const log = ['00:07:17Z HOLDING on red main: required check "tests" failed on its latest run there', ...Array.from({ length: 41 }, () => '00:31:34Z woken: the GitHub mirror recorded a change to the repo\'s PRs — looking again now')];
  const run = (rec) => mergeStalls({ tickets: [ready('DS-1684', 2801, { head: H })], said: { 2801: rec }, seen: { 2801: { head: H, since: day('18T23:28:13.878') } }, log, now, green }).stalls.length;
  t('DS-1921 #2801, last spoken of before main went red, read as a stall', run({ at: day('18T23:56:45'), lines: [held] }), 1);
  t('DS-1921 with the hold the driver now says each loop of a PR it leaves untried, it is none', run({ at: day('19T00:31:50'), lines: ['#2801 not merging it this loop: main is red, and only its repair merges until it is green'] }), 0);
}
// ---- DS-1929: the driver's open-PR list, as the pass reads it ---------------------------------------
{
  const dir = scratch('merge-stall-');
  const none = { prs: [], prsAt: null };
  t('DS-1929 a list the driver has not written is none, at no known time', j(driverList(dir)), j(none));
  const file = join(dir, 'open-prs.loop.json');
  writeFileSync(file, '[{"number":2965}]');
  utimesSync(file, NOW / 1000, NOW / 1000);
  t('DS-1929 a written one is read with the time it was written', j(driverList(dir)), j({ prs: [{ number: 2965 }], prsAt: NOW }));
  writeFileSync(file, '[{"number":');
  t('DS-1929 one cut short is none, at no known time', j(driverList(dir)), j(none));
}
// ---- AC2: result.pr on a done ticket --------------------------------------------------------------
{
  const cloud = { key: 'DS-2', state: 'running', cloud: { pr: 2376 }, result: null };
  applySet(cloud, ['state=done', 'result.summary=cloud session opened its PR']);
  t('AC2 a ticket recorded done with its PR only under cloud.pr gets it in result.pr', cloud.result.pr, 2376);
  const draft = { key: 'DS-3', state: 'parked', draft_pr: 2379, result: null };
  applySet(draft, ['state=done']);
  t('AC2 one with its PR only in draft_pr gets it in result.pr', draft.result.pr, 2379);
  const by = { key: 'DS-4', state: 'parked', draft_pr: 9, cloud: { pr: 9 }, result: { pr: 9 } };
  applySet(by, ['state=done', 'result.pr=null', 'draft_pr=null', 'done_by={"pr":10,"why":"x"}']);
  t('AC2 a ticket done by another PR keeps none of its own', by.result.pr, null);
  const own = { key: 'DS-5', state: 'running', cloud: { pr: 1 }, result: null };
  applySet(own, ['state=done', 'result.pr=2']);
  t('AC2 a PR the write names is kept', own.result.pr, 2);
  const requeued = { key: 'DS-7', state: 'running', requeued_at: '2026-12-09T10:00:00Z', cloud: { pr: 300, pr_at: '2026-12-08T10:00:00Z' }, result: null };
  applySet(requeued, ['state=done']);
  t('AC2 a cloud PR from before the ticket\'s requeue is not taken', requeued.result?.pr ?? null, null);
  const closed = { key: 'DS-8', state: 'running', draft_pr: 301, pr_status: { pr: 301, state: 'CLOSED' }, result: null };
  applySet(closed, ['state=done']);
  t('AC2 a PR its status shows closed is not taken', closed.result?.pr ?? null, null);
  const notDone = { key: 'DS-6', state: 'running', cloud: { pr: 3 }, result: null };
  applySet(notDone, ['state=triaged']);
  t('AC2 a ticket not done is left alone', notDone.result, null);
}

// ---- DS-1798: repeated wakes give way to a live read and a recorded outcome ------------------------
const liveRead = (fields = {}) => ({ base: 'main', mergeState: 'CLEAN', lag: { result: 'current' }, recheck: null, skipped: [], review: null, reviewed: false, ...fields });
const stalled = (pr, fields = {}) => ({ key: `DS-${pr}`, pr, head: HEAD, since: NOW - 4 * STALL_MS, said: `#${pr} green at aaaaaaaaa — confirming`, last: `#${pr} green at aaaaaaaaa — confirming`, wakes: WAKES_MAX, stalled_at: NOW - 4 * STALL_MS, ...fields });
const stallTicket = (x) => ({ key: x.key, state: 'done', result: { pr: x.pr }, fix_tries: [], pr_status: { pr: x.pr, state: 'OPEN', isDraft: false, mergeState: 'CLEAN', head: x.head, checks: [{ name: 'tests', conclusion: 'success' }] } });
const seenOf = (x) => ({ [seenKey(x)]: { head: x.head, since: x.since, wakes: x.wakes, stalled_at: x.stalled_at } });
// A pass context over `tickets`, whose queue writes land on them.
function stallContext(...tickets) {
  const requeues = [];
  const byKey = Object.fromEntries(tickets.map((x) => [x.key, x]));
  const ctx = {
    E: { adoptedTicketless: () => false, configValue: () => null }, out: [], state: '/unused', dry: false,
    queue: () => ({ tickets: byKey }),
    q: (cmd, key, ...pairs) => { if (cmd === 'set') applySet(byKey[key], pairs); },
    qRun: (args) => { requeues.push(args); return { ok: true, out: '' }; },
    PASS_AT: new Date(NOW).toISOString(), DEFAULT_BRANCH: 'main', hostFullNow: () => null,
    leverFor: () => false, frozen: { prs: [], why: null }, report: { recovered: [] }, sayWait: () => {},
  };
  return { ctx, requeues };
}

{
  let x = stalled(2598, { wakes: undefined, stalled_at: undefined });
  const ticket = stallTicket(x);
  let reads = 0, r;
  const read = () => { reads++; return liveRead({ skipped: ['tests'] }); };
  for (let wake = 1; wake <= WAKES_MAX; wake++) {
    r = settleStall(x, ticket, { now: NOW, read });
    t(`DS-1798 AC1 wake ${wake} wakes the driver and counts itself, with no live read`, j([r.act, r.rec.wakes, reads]), j(['wake', wake, 0]));
    // What the pass keeps is what the next pass's detector hands back.
    const next = mergeStalls({ tickets: [ticket], seen: { [x.pr]: { head: x.head, since: x.since, ...r.rec } }, now: NOW, green });
    t(`DS-1798 AC1 the next pass carries wake ${wake} on`, j([next.stalls[0]?.wakes, next.seen[x.pr]?.wakes]), j([wake, wake]));
    x = { ...x, ...r.rec };
  }
  r = settleStall(x, ticket, { now: NOW, read });
  t('DS-1798 AC1 the fourth would-be wake reads the PR live instead', j([r.act, r.call?.call, reads]), j(['fix', 'requeue', 1]));
  const moved = mergeStalls({ tickets: [{ ...ticket, pr_status: { ...ticket.pr_status, head: 'b'.repeat(40) } }], seen: seenOf(x), now: NOW, green });
  t('DS-1798 AC1 a new head starts its wakes again', j(moved.seen[x.pr]), j({ head: 'b'.repeat(40), since: NOW, left: [HEAD] }));
}

{
  const cases = [
    ['GitHub reads the base BEHIND', { mergeState: 'BEHIND' }, 'GitHub reads it as behind main', 'base'],
    ['the base changed a file the PR changes', { lag: { result: 'behind', commits: 1, since: NOW - 86_400_000 }, recheck: { result: 'stale', overlap: ['desk/bin/pass.mjs'] } }, 'changed desk/bin/pass.mjs', 'base'],
    ['the head lacks a base commit three days old', { lag: { result: 'behind', commits: 2, since: NOW - STALE_BASE_MS } }, 'the oldest from 3 days ago', 'base'],
    ['a required check was skipped', { skipped: ['tests'] }, 'required check "tests" was skipped at its head', 'skipped'],
    ['no review stands at the head', { review: 'its last verdict is at an earlier head' }, 'no review stands at its head', 'review'],
  ];
  cases.forEach(([name, fields, reason, kind], i) => {
    const live = liveRead(fields);
    const x = stalled(2600 + i), ticket = stallTicket(x), seen = seenOf(x);
    t(`DS-1798 AC2 the live read finds that ${name}`, j(failedClaims(live, NOW).map((f) => [f.kind, f.text.includes(reason)])), j([[kind, true]]));
    const { ctx, requeues } = stallContext(ticket);
    const lines = runStalls(ctx, { stalls: [x], seen, wake: () => {}, now: NOW, read: () => live });
    t(`DS-1798 AC2 ${name}: a worker is queued with that reason`, j([requeues, seen[x.pr].outcome?.kind, ticket.fix.what.includes(reason), lines.join('\n').includes(reason)]), j([[['requeue', x.key]], 'queued', true, true]));
  });
  t('DS-1798 AC2 a base a day behind that shares no file with the PR is not stale', failedClaims(liveRead({ lag: { result: 'behind', commits: 1, since: NOW - 86_400_000 }, recheck: { result: 'behind', overlap: [] } }), NOW).length, 0);
  // The worker ended and the head never moved: the next look goes to the person, not to a second worker.
  const x = stalled(2609), ticket = { ...stallTicket(x), fix_tries: [{ kind: 'instruction', from: 'stall', head: HEAD }] };
  const { ctx, requeues } = stallContext(ticket);
  runStalls(ctx, { stalls: [x], seen: seenOf(x), wake: () => {}, now: NOW, read: () => liveRead({ skipped: ['tests'] }) });
  t('DS-1798 AC2 a second worker is not sent at a head the first left where it was', j([requeues.length, ticket.merge_stall?.why.includes('left its head where it was')]), j([0, true]));
}

{
  const x = stalled(2610), ticket = stallTicket(x), seen = seenOf(x);
  const { ctx, requeues } = stallContext(ticket);
  const run = (stalls) => runStalls(ctx, { stalls, seen, wake: () => {}, now: NOW, read: () => liveRead({ reviewed: true }) });
  const lines = run([x]);
  t('DS-1798 AC3 a clean live read sends no worker and records Needs you with the driver\'s reason', j([requeues.length, seen[x.pr].outcome?.kind, ticket.merge_stall?.said, lines.join('\n').includes(x.said)]), j([0, 'needs-you', x.said, true]));
  const items = () => mergeStallItems([{ slug: 'acme__w', q: { tickets: { [x.key]: ticket } }, stateDir: '/state' }]);
  t('DS-1798 AC3 Needs you lists the stalled PR and the driver\'s own last word', j(items().map((i) => [i.t.key, i.item.kind, i.item.need.includes(x.said)])), j([[`merge-stall:${x.key}`, 'merge-stall', true]]));
  t('and gives the merge that refuses until Codex has read its head', items()[0].item.need.includes(`Merge it yourself, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm ${x.pr} --merge --repo acme/w && gh pr merge ${x.pr} --repo acme/w --match-head-commit <sha>), or `), true);
  ticket.pr_status.head = 'b'.repeat(40);
  t('DS-1798 AC3 a new head takes it off', items().length, 0);
  ticket.pr_status.head = HEAD;
  run([]);
  t('DS-1798 AC3 and so does a pass that finds it no stall', j([ticket.merge_stall ?? null, items().length]), j([null, 0]));
}

{
  const x = stalled(2611, { wakes: 1, stalled_at: NOW - STALL_LIMIT_MS });
  const day = (read, ticket = stallTicket(x), over = {}) => { const r = settleStall({ ...x, ...over }, ticket, { now: NOW, read: () => read }); return r.rec.outcome?.kind ?? r.act; };
  t('DS-1798 AC4 a day on, a failed live read, a changed PR and a clean one are each in Needs you', j([day({ error: 'GitHub did not answer' }), day({ changed: 'its checks read pending' }), day(liveRead())]), j(['needs-you', 'needs-you', 'needs-you']));
  t('DS-1798 AC4 and one whose ticket a worker has is recorded queued', day(liveRead(), { ...stallTicket(x), state: 'running' }), 'queued');
  t('DS-1798 AC4 before that, an unread PR is read again next pass', day({ error: 'x' }, stallTicket(x), { wakes: WAKES_MAX, stalled_at: NOW - STALL_LIMIT_MS + 1 }), 'unread');
  const thrown = stallTicket(x), kept = seenOf(x);
  runStalls(stallContext(thrown).ctx, { stalls: [x], seen: kept, wake: () => {}, now: NOW, read: () => { throw new Error('no such ref'); } });
  t('DS-1798 AC4 a day on, a live read that throws leaves it in Needs you too', j([kept[x.pr].outcome?.kind, thrown.merge_stall?.why]), j(['needs-you', 'its live read failed (no such ref), for a day']));
  const ticket = stallTicket(x), seen = seenOf(x);
  const { ctx } = stallContext(ticket);
  ctx.hostFullNow = () => 'the disk is full';
  runStalls(ctx, { stalls: [x], seen, wake: () => {}, now: NOW, read: () => liveRead({ skipped: ['tests'] }) });
  t('DS-1798 AC4 a day on, a worker that cannot be queued leaves it in Needs you', j([seen[x.pr].outcome?.kind, ticket.merge_stall?.why.includes('no worker could be queued')]), j(['needs-you', true]));
}

// What was settled of a stall goes when the driver accounts for the PR or its worker ends, and not when
// GitHub is only working out the merge state.
{
  const x = stalled(2612, { wakes: 1, stalled_at: NOW - STALL_LIMIT_MS });
  const ticket = stallTicket(x);
  const was = { [x.pr]: { head: x.head, since: x.since, wakes: 1, stalled_at: x.stalled_at, outcome: { kind: 'needs-you', why: 'w', at: '' } } };
  const said = (line) => ({ [x.pr]: { at: NOW - 30_000, lines: [line] } });
  const pass = (over = {}) => mergeStalls({ tickets: [ticket], seen: was, now: NOW, green, ...over });
  const cleared = j({ head: x.head, since: x.since });
  const held = pass({ said: said(`#${x.pr} green at aaaaaaaaa, but its merge hold stands — HELD`) });
  t('DS-1798 a hold from the driver clears the wakes, the age and the outcome', j([held.stalls.length, held.seen[x.pr]]), j([0, JSON.parse(cleared)]));
  t('DS-1798 and so does a loop that holds every merge', j(pass({ log: [`${hhmm(NOW)} HOLDING on red main: test failed`] }).seen[x.pr]), cleared);
  const midLoop = (over) => pass({ said: { [x.pr]: { at: NOW - 30_000, lines: [`#${x.pr} green at aaaaaaaaa — confirming`], ...over } } });
  t('DS-1798 DS-1920 so do a hold of the loop before while this loop is still on the PR, and a confirmation just begun', j([midLoop({ prev: [`#${x.pr} HELD by §4 Merge holds`] }), midLoop({ green: { head: x.head, since: NOW - 60_000 } })].map((r) => [r.stalls.length, r.seen[x.pr]])), j([[0, JSON.parse(cleared)], [0, JSON.parse(cleared)]]));
  const ended = midLoop({ green: { head: x.head, since: NOW - STALL_MS } });
  t('DS-1798 DS-1920 but one that has confirmed for 15 minutes keeps what was settled', j([ended.stalls[0]?.outcome?.kind, ended.seen[x.pr]]), j(['needs-you', was[x.pr]]));
  // A driver just started repeats its last word, so the log's last other line is an older one, a hold since lifted.
  const repeated = `#${x.pr} not green yet (pending): merge extra check "e2e" has not reported`;
  const restarted = (over = {}) => pass({ said: said(repeated), startedAt: NOW - 60_000, log: [`${hhmm(NOW - 2 * STALL_MS)} #${x.pr} HELD by §4 Merge holds`, `${hhmm(NOW - STALL_MS)} ${repeated}`], ...over });
  t('DS-1798 DS-1920 a driver restart keeps what was settled', j([restarted().stalls[0]?.outcome?.kind, restarted().seen[x.pr]]), j(['needs-you', was[x.pr]]));
  t('DS-1798 DS-1920 and still holds back a stall with nothing settled', restarted({ seen: { [x.pr]: { head: x.head, since: x.since } } }).stalls.length, 0);
  const asked = `#${x.pr} BEHIND -> gh pr update-branch (new head and fresh checks follow)`;
  const waiting = { ...ticket, key: 'DS-2699', result: { pr: 2699 }, pr_status: { ...ticket.pr_status, pr: 2699 } };
  const front = { head: x.head, since: x.since, wakes: 1, stalled_at: x.stalled_at };
  const frontPass = (kept) => mergeStalls({ tickets: [{ ...ticket, pr_status: { ...ticket.pr_status, mergeState: 'BEHIND' } }, waiting], seen: { [`front:${x.pr}`]: kept }, now: NOW, green, startedAt: NOW - 60_000,
    said: { ...said(repeated), 2699: { at: NOW - 30_000, lines: [`#2699 not next in order (#${x.pr} is first)`] } }, log: [`${hhmm(NOW - 2 * STALL_MS)} ${asked}`, `${hhmm(NOW - STALL_MS)} ${repeated}`] });
  t('DS-1798 DS-1920 nor does a restart clear what was settled of the PR first in order', j([frontPass(front).stalls.map((s) => [s.pr, s.wakes]), frontPass(front).seen[`front:${x.pr}`]]), j([[[x.pr, 1]], front]));
  const after = pass({ seen: held.seen, said: said(`#${x.pr} green at aaaaaaaaa — confirming on the next loop before merging`) });
  t('DS-1798 once the hold lifts, a PR the driver is confirming is only woken for, not listed as a day old', settleStall(after.stalls[0], ticket, { now: NOW, read: () => liveRead() }).act, 'wake');
  const unknown = { ...ticket, pr_status: { ...ticket.pr_status, mergeState: 'UNKNOWN' } };
  t('DS-1798 AC4 a pass that reads its merge state as UNKNOWN keeps its clock and outcome', j(pass({ tickets: [unknown] }).seen[x.pr]), j(was[x.pr]));
  t('DS-1798 AC4 but not at another head', j(pass({ tickets: [{ ...unknown, pr_status: { ...unknown.pr_status, head: 'b'.repeat(40) } }] }).seen), j({ [x.pr]: { head: 'b'.repeat(40), left: [HEAD] } }));
  const pending = { [x.pr]: { head: 'b'.repeat(40), left: [HEAD] } };
  t('DS-1798 DS-1929 nor at one only kept as the head the PR moved to, never ready there', j(pass({ seen: pending, tickets: [{ ...unknown, pr_status: { ...unknown.pr_status, head: 'b'.repeat(40) } }] }).seen), j(pending));

  const sent = stalled(2613, { stalled_at: NOW - STALL_LIMIT_MS, outcome: { kind: 'queued', why: 'w', at: '' } });
  const back = stallTicket(sent), seen = { [sent.pr]: { ...seenOf(sent)[sent.pr], outcome: sent.outcome } };
  let woken = 0;
  runStalls({ ...stallContext(back).ctx, state: scratch('merge-stall-state-') }, { stalls: [sent], seen, wake: () => { woken++; }, now: NOW, read: () => { throw new Error('read too soon'); } });
  t('DS-1798 once its worker has ended at the same head, the driver is woken afresh before any live read', j([woken, seen[sent.pr]]), j([1, { head: sent.head, since: sent.since, wakes: 1, stalled_at: NOW }]));
}

// A stall at a newer head than the ticket's status shows (DS-1929) is settled at that head, one known only by
// a driver line's nine characters included.
{
  const NEW = 'c'.repeat(40), short = NEW.slice(0, 9);
  const x = stalled(2614, { head: short }), ticket = { ...stallTicket(x), pr_status: { ...stallTicket(x).pr_status, head: HEAD } };
  const seen = { [x.pr]: { head: short, since: x.since, left: [HEAD], wakes: x.wakes, stalled_at: x.stalled_at } };
  const said = (line) => ({ [x.pr]: { at: NOW - 30_000, lines: [line] } });
  const run = (live, on = ticket) => { const kept = structuredClone(seen); runStalls(stallContext(on).ctx, { stalls: [x], seen: kept, wake: () => {}, now: NOW, read: () => live }); return kept[x.pr]; };
  t('DS-1798 DS-1929 its wakes go on once its head is known in full', mergeStalls({ tickets: [{ ...ticket, pr_status: { ...ticket.pr_status, head: NEW } }], seen, now: NOW, green }).stalls[0]?.wakes, WAKES_MAX);
  t('DS-1798 DS-1929 an update the driver just asked for clears them, as any hold does', j(mergeStalls({ tickets: [ticket], said: said(`#${x.pr} green at ${short}, but main changed a.mjs since its checks ran at bbbbbbbbb -> gh pr update-branch (new head and fresh checks follow)`), seen, now: NOW, green })), j({ seen: { [x.pr]: { head: short, since: x.since, left: [HEAD] } }, stalls: [] }));
  const kept = run(liveRead({ head: NEW, reviewed: true }));
  t('DS-1798 DS-1929 the heads it moved off are kept with its outcome', j([kept.left, kept.outcome?.kind]), j([[HEAD], 'needs-you']));
  const items = (head) => mergeStallItems([{ slug: 'acme__w', q: { tickets: { [x.key]: { ...ticket, pr_status: { ...ticket.pr_status, head } } } }, stateDir: '/state' }]).length;
  t('DS-1798 DS-1929 Needs you lists it while the status is at the head it left, or at its own in full, and not at another', j([HEAD, NEW, 'd'.repeat(40)].map(items)), j([1, 1, 0]));
  const sent = { ...stallTicket(x) };
  run(liveRead({ head: NEW, skipped: ['tests'] }), sent);
  t('DS-1798 DS-1929 a worker is sent for the head GitHub gives', sent.fix?.head, NEW);
}

// A front (DS-1822) is settled the same way, from its own record, with or without a ticket.
{
  const waiting = stallTicket({ key: 'W-1', pr: 2701, head: HEAD });
  const line = '#2701 green at aaaaaaaaa, but not next in order (#2700 is first) — HELD, not updated this loop';
  const x = { key: null, pr: 2700, head: '', since: NOW - TURN_MS, last: line, said: line, blocking: [2701], behind: 'W-1', wakes: WAKES_MAX, stalled_at: NOW - TURN_MS };
  const kept = mergeStalls({ tickets: [waiting], said: { 2701: { at: NOW - 30_000, lines: [line] } }, seen: { 'front:2700': { head: null, since: x.since, wakes: 2, stalled_at: x.since } }, now: NOW, green });
  t('DS-1798 a front carries its wakes in its own record', j(kept.stalls.map((s) => [s.pr, s.wakes, s.behind, s.said])), j([[2700, 2, 'W-1', line]]));
  const { ctx, requeues } = stallContext(waiting);
  const seen = { 'front:2700': { head: null, since: x.since } };
  runStalls(ctx, { stalls: [x], seen, wake: () => {}, now: NOW, read: () => liveRead({ mergeState: 'BEHIND', head: HEAD }) });
  const [item] = mergeStallItems([{ slug: 'acme__w', q: { tickets: { 'W-1': waiting } }, stateDir: '/state' }]);
  t('DS-1798 a front no ticket has is listed under the one waiting behind it, and no worker is sent', j([requeues.length, seen['front:2700'].outcome?.kind, Object.keys(seen), item?.item.pr, /^PR #2700, which no ticket of this batch has, has been first in the merge order since .* with #2701 waiting behind it/.test(item?.item.need)]), j([0, 'needs-you', ['front:2700'], 2700, true]));
}

// The live read itself, over a real origin and a stubbed gh.
{
  const dir = scratch('merge-stall-');
  const at = (secs) => ({ ...process.env, GIT_AUTHOR_DATE: `@${secs} +0000`, GIT_COMMITTER_DATE: `@${secs} +0000` });
  const git = (args, secs = 0) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: at(secs) }).trim();
  const commit = (file, secs) => { writeFileSync(join(dir, file), String(secs)); git(['add', file]); git(['commit', '-q', '-m', file], secs); return git(['rev-parse', 'HEAD']); };
  const now = Math.floor(NOW / 1000);
  git(['init', '-q', '-b', 'main']);
  git(['remote', 'add', 'origin', dir]);
  commit('a.txt', now - 9 * 86_400);
  git(['checkout', '-q', '-b', 'pr']);
  const head = commit('b.txt', now - 8 * 86_400);
  git(['checkout', '-q', 'main']);
  const view = { state: 'OPEN', isDraft: false, headRefOid: head, baseRefName: 'main', mergeStateStatus: 'CLEAN', statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] };
  let args;
  const read = (fields = {}, x = {}) => readStalled({ E: { configValue: () => null }, GH_REPO: 'acme/widgets', main: dir, gateLists: () => ({ required: ['tests'], advisory: [] }), lastLine: (s) => s, stateRow: { checks: [] },
    shOut: (cmd, a, opts) => { args = [cmd, a[0], a[1], a[2], opts.fresh]; return { ok: true, out: JSON.stringify({ ...view, ...fields }) }; } }, {}, { pr: 7, head, ...x });
  const claims = (live) => (live.error || live.changed ? live : failedClaims(live, NOW).map((f) => f.kind));
  t('DS-1798 AC1 the live read asks GitHub for the PR afresh', j([claims(read()), args]), j([[], ['gh', 'pr', 'view', '7', true]]));
  t('DS-1798 AC2 a required check skipped at the head is found', j(claims(read({ statusCheckRollup: [{ ...view.statusCheckRollup[0], conclusion: 'SKIPPED' }, { ...view.statusCheckRollup[0], name: 'lint' }] }))), j(['skipped']));
  t('DS-1798 a head that moved, or a PR closed since, is no longer the stall', j([read({}, { head: HEAD }).changed, read({ state: 'MERGED' }).changed]), j([`its head is ${head.slice(0, 9)}`, 'it is merged']));
  t('DS-1798 DS-1929 a stall\'s head known by nine characters is the head they start', read({}, { head: head.slice(0, 9) }).head, head);
  t('DS-1798 a front with no known head is read at GitHub\'s', read({}, { head: '' }).head, head);
  // DS-1961: its reviews are read live too, and a read of them that fails is noted on the ticket's PR.
  const reviews = (r) => {
    const UNREADS = prUnreads(() => null);
    const live = readStalled({ E: { configValue: (id) => (id === 'local-review' ? '/desk-review' : null), cacheDir: () => scratch('merge-stall-cache-') }, UNREADS, GH_REPO: 'acme/widgets', main: dir, conflictHandle: 'me',
      gateLists: () => ({ required: ['tests'], advisory: [] }), lastLine: (s) => s.split('\n').pop(), stateRow: { checks: [] }, shOut: (cmd, a) => (a[0] === 'pr' ? { ok: true, out: JSON.stringify(view) } : r) }, { key: 'K-7' }, { pr: 7, head });
    return [live.error, [...UNREADS.notes].map(([key, x]) => [key, x.pr, x.why])];
  };
  t('DS-1961 AC5 reviews that cannot be read leave GitHub\'s reason in the stall and as the PR\'s failed read', j([reviews({ ok: false, out: 'gh:\nHTTP 502: Bad Gateway' }), reviews({ ok: true, out: '{}' })]),
    j(['HTTP 502: Bad Gateway', 'GitHub gave no reviews for it'].map((why) => [`its reviews could not be read: ${why}`, [['K-7', 7, why]]])));
  commit('c.txt', now - 86_400);
  t('DS-1798 AC2 a base a day ahead in other files is not stale', j(claims(read())), j([]));
  commit('b.txt', now - 3600);
  t('DS-1798 AC2 one that changed the PR\'s file since is', j(claims(read())), j(['base']));
  t('DS-1798 AC2 and so is one three days ahead', j(failedClaims(read(), NOW + 3 * 86_400_000).map((f) => f.text)), j(['its base is stale: it lacks 2 commit(s) of main, the oldest from 4 days ago']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
