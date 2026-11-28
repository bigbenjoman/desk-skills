// suite: cloud cap adjusts from data (the row, each signal, raising, lowering, holding at the floor and the ceiling)
// layer: L1
// covers: desk/bin/cloud-cap.mjs desk/bin/machine.mjs desk/bin/findings.mjs
// cloud-cap.mjs on fixed ticket records and a fixed clock; the machine profile's row checks.
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { cloudCapRows, cloudSignals, nextCap, changeLine, capLine, adjustProblem, currentCap, lowestNext, repoTickets, readCap, writeCap, dropCap, capPath, moveCap } from '../desk/bin/cloud-cap.mjs';
import { benchSettingError, benchWhy } from '../desk/bin/machine.mjs';
import { latestPrFindings } from '../desk/bin/findings.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const get = (rows) => (k) => rows[k] ?? null;

// AC1 the row: off by default; on with a floor and a ceiling.
{
  t('issue-1711 AC1 unset is off', cloudCapRows(get({})), { on: false, floor: null, ceiling: null, windowMin: 60, problems: [] });
  t('issue-1711 AC1 off is off', cloudCapRows(get({ 'cloud-cap-adjust': 'off' })).on, false);
  const on = cloudCapRows(get({ 'cloud-cap-adjust': 'on 2-6', 'cloud-cap-window-min': '30' }));
  t('issue-1711 AC1 on <floor>-<ceiling> reads both, and the window', [on.on, on.floor, on.ceiling, on.windowMin, on.problems], [true, 2, 6, 30, []]);
  const bad = cloudCapRows(get({ 'cloud-cap-adjust': 'on 6-2' }));
  t('issue-1711 AC1 a floor over the ceiling is off, and said', [bad.on, bad.problems], [false, ['`cloud-cap-adjust` is "on 6-2": want the floor (6) at most the ceiling (2); read as off']]);
  t('issue-1711 AC1 a value it cannot read is off', cloudCapRows(get({ 'cloud-cap-adjust': 'yes' })).on, false);
  const w = cloudCapRows(get({ 'cloud-cap-adjust': 'on 1-4', 'cloud-cap-window-min': 'soon' }));
  t('issue-1711 AC1 a window it cannot read is the default, and said', [w.windowMin, w.problems], [60, ['`cloud-cap-window-min` is "soon": read as 60']]);
  t('issue-1711 AC1 desk-env machine set checks both rows', [benchSettingError('cloud-cap-adjust', 'on 2-8'), benchSettingError('cloud-cap-adjust', 'off'), benchSettingError('cloud-cap-window-min', '45'), benchSettingError('cloud-cap-window-min', '0')],
    [null, null, null, '`cloud-cap-window-min` is "0": want a number of minutes over 0']);
  t('issue-1711 AC1 a bad row is refused by machine set', benchSettingError('cloud-cap-adjust', 'on'), adjustProblem('on'));
  t('issue-1711 AC1 the row is named and off when unset', /^Cloud cap: adjust from data: .*; off when unset$/.test(benchWhy('cloud-cap-adjust')), true);
}

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const iso = (ms) => new Date(ms).toISOString();
const cloud = (t) => t.location === 'cloud';
// Three finished tickets a side, each with a P0+P1 count.
const done = (side, counts) => counts.map((c, i) => ({ key: `${side}-${i}`, state: 'done', location: side === 'C' ? 'cloud' : 'local', p: c }));
const findings = (t) => (t.p == null ? null : { p0: 0, p1: t.p });
const base = { cap: 4, running: 4, waiting: 2, usage: { utilization: 0.3, resetsAt: NOW / 1000 + 3 * 86400 }, pace: 57, hold: false, cloud, findings, now: NOW, windowMin: 60 };
const allGood = { ...base, tickets: [...done('C', [0, 1, 0]), ...done('L', [1, 1, 0])] };

// AC2 each signal.
{
  const s = cloudSignals(allGood);
  t('issue-1711 AC2 every signal good', Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.ok])), { demand: true, usage: true, prs: true, sessions: true, findings: true });
  t('issue-1711 AC2 demand: the cap not full is not demand', cloudSignals({ ...allGood, running: 3 }).demand.ok, false);
  t('issue-1711 AC2 demand: no ticket of this batch waiting is no witness either way', cloudSignals({ ...allGood, waiting: 0 }).demand.ok, null);
  t('issue-1711 AC2 usage over pace is not room, and not bad inside the headroom', cloudSignals({ ...allGood, pace: 20 }).usage.ok, null);
  t('issue-1711 AC2 usage past the pacing headroom is bad', cloudSignals({ ...allGood, hold: true }).usage.ok, false);
  t('issue-1711 AC2 no usage reading is unread', cloudSignals({ ...allGood, usage: null }).usage.ok, null);
  const pr = (i, opened, merged = null) => ({ key: `P-${i}`, state: merged ? 'done' : 'parked', location: 'cloud', cloud: { pr_at: ago(opened) }, merged_at: merged == null ? null : ago(merged) });
  const piling = [0, 1, 2, 3, 4, 5].map((i) => pr(i, 10 + i));
  t('issue-1711 AC2 prs: more open than the cap, opened faster than merged, is piling up', cloudSignals({ ...allGood, tickets: [...allGood.tickets, ...piling] }).prs.ok, false);
  const keeping = [...piling, ...[6, 7, 8, 9, 10, 11].map((i) => pr(i, 120, 5))];
  t('issue-1711 AC2 prs: as many merged as opened keeps up', cloudSignals({ ...allGood, tickets: [...allGood.tickets, ...keeping] }).prs.ok, true);
  const stalled = { key: 'S-1', state: 'running', location: 'cloud', cloud: { session: 'session_1', retried_at: ago(5) } };
  t('issue-1711 AC2 sessions: one sent the retry follow-up with no PR is stalling', cloudSignals({ ...allGood, tickets: [...allGood.tickets, stalled] }).sessions, { ok: false, why: 'S-1 stalling' });
  const failedStart = { key: 'E-1', state: 'parked', location: 'cloud', cloud: { session: 'session_0', pr_at: ago(300) }, park: { question: 'cloud worker did not start — boom. It is not run here instead', since: ago(5) } };
  const oldFail = { ...failedStart, key: 'E-3', park: { ...failedStart.park, since: ago(200) } };
  t('issue-1711 AC2 sessions: a start that failed before the window is not', cloudSignals({ ...allGood, tickets: [...allGood.tickets, oldFail] }).sessions.ok, true);
  const otherPark = { ...failedStart, key: 'E-4', park: { question: 'which env?', since: ago(5) } };
  t('issue-1711 AC2 sessions: a cloud ticket parked for another reason is not erroring', cloudSignals({ ...allGood, tickets: [...allGood.tickets, otherPark] }).sessions.ok, true);
  t('issue-1711 AC2 sessions: a start that failed and parked in the window is erroring, a fix try\'s too', cloudSignals({ ...allGood, tickets: [...allGood.tickets, failedStart] }).sessions, { ok: false, why: 'E-1 erroring' });
  const abandoned = { key: 'E-2', state: 'triaged', location: 'cloud', cloud: { session: 'session_2', abandoned_at: ago(200) } };
  t('issue-1711 AC2 sessions: one abandoned before the window is not', cloudSignals({ ...allGood, tickets: [...allGood.tickets, abandoned] }).sessions.ok, true);
  t('issue-1711 AC2 findings: cloud worse than local is bad', cloudSignals({ ...allGood, tickets: [...done('C', [3, 2, 2]), ...done('L', [1, 1, 0])] }).findings.ok, false);
  const few = cloudSignals({ ...allGood, tickets: [...done('C', [0]), ...done('L', [1, 1, 0])] }).findings;
  t('issue-1711 AC2 findings: too few to compare holds, and says it had no data', [few.ok, /^findings had no data: .*cloud 1, local 3.*read as holding$/.test(few.why)], [true, true]);
  t('issue-1711 AC2 findings: none logged at all holds', cloudSignals({ ...allGood, findings: () => null }).findings.ok, true);
  // #1557's shadow trial: the same cloud PR head reviewed by the cloud session and by desk locally.
  const sh = (c, l) => ({ ticket: 'X', pr: 1, cloud: { p0: c, p1: 0 }, local: { p0: 0, p1: l } });
  const shadowGood = cloudSignals({ ...allGood, tickets: [...done('C', [3, 2, 2]), ...done('L', [1, 1, 0])], shadow: [sh(1, 1), sh(0, 0), { ticket: 'Y', pr: 2, cloud: { p0: 0, p1: 0 }, local: null }] }).findings;
  t('issue-1711 AC2 findings: logged shadow reviews are read first, and local finding no more than the cloud review holds', [shadowGood.ok, /0\.5 P0\+P1 a PR beside the cloud review's 0\.5, over 2 shadow-reviewed/.test(shadowGood.why)], [true, true]);
  const shadowBad = cloudSignals({ ...allGood, shadow: [sh(0, 2), sh(1, 1)] }).findings;
  t('issue-1711 AC2 findings: local review finding more P0+P1 than the cloud review on the same head is bad', [shadowBad.ok, /^cloud findings are worse than local: desk's local review found 1\.5 P0\+P1 a PR beside the cloud review's 0\.5/.test(shadowBad.why)], [false, true]);
  t('issue-1711 AC3 findings: a bad shadow trial lowers the cap', nextCap({ n: 4 }, 4, cloudSignals({ ...allGood, shadow: [sh(0, 2)] }), { on: true, floor: 2, ceiling: 5, windowMin: 60, problems: [] }, iso(NOW)).n, 3);
  t('issue-1711 AC2 findings: shadow reviews with no local body are no data', cloudSignals({ ...allGood, findings: () => null, shadow: [{ cloud: { p0: 0, p1: 0 }, local: null }] }).findings.ok, true);
}

const rows = { on: true, floor: 2, ceiling: 5, windowMin: 60, problems: [] };
const good = cloudSignals(allGood);
const bad = cloudSignals({ ...allGood, hold: true });

// AC2 raising: only once every signal has held for the window, by one.
{
  const first = nextCap(null, 4, good, rows, iso(NOW));
  t('issue-1711 AC2 the cap starts from the §3b number and starts the window', [first.n, first.good_since, first.change], [4, iso(NOW), null]);
  const mid = nextCap(first, 4, good, rows, ago(-30));
  t('issue-1711 AC2 inside the window it holds', [mid.n, mid.change], [4, null]);
  const up = nextCap(mid, 4, good, rows, ago(-60));
  t('issue-1711 AC2 after the window it rises by one, and says so', [up.n, up.change.from, up.change.to, up.good_since], [5, 4, 5, null]);
  t('issue-1711 AC3 the change line names both caps', changeLine(up.change).startsWith('cloud cap 4 → 5: every signal good for 60 min'), true);
  t('issue-1711 AC3 desk-q\'s line shows the cap and the last change', capLine(up, rows), 'cloud cap 5 (adjusts from data, 2-5) · last 4 → 5 at 13:00');
  const broken = nextCap(mid, 4, cloudSignals({ ...allGood, running: 3 }), rows, ago(-60));
  t('issue-1711 AC2 a signal not good restarts the window and holds', [broken.n, broken.good_since, broken.change], [4, null, null]);
  const noData = cloudSignals({ ...allGood, findings: () => null });
  const raised = nextCap(nextCap(null, 4, noData, rows, iso(NOW)), 4, noData, rows, ago(-60));
  t('issue-1711 AC2 with no findings logged it still rises, and the change line says findings had no data', [raised.n, /findings had no data/.test(changeLine(raised.change))], [5, true]);
  const unread = nextCap(mid, 4, cloudSignals({ ...allGood, usage: null }), rows, ago(-60));
  t('issue-1711 AC2 an unread signal holds a raise back and lowers nothing', [unread.n, unread.change], [4, null]);
}

// A batch with no cloud-able ticket waiting is no witness of demand: it keeps the repo's window where
// some pass saw demand inside it, and restarts it otherwise; it never raises the cap itself.
{
  const noWait = cloudSignals({ ...allGood, waiting: 0 });
  const started = nextCap(null, 4, good, rows, iso(NOW));
  t('issue-1711 AC2 a pass that sees demand records when', started.demand_at, iso(NOW));
  const kept = nextCap(started, 4, noWait, rows, ago(-30));
  t('issue-1711 AC2 another batch with none waiting keeps the window demand was seen in', [kept.n, kept.good_since, kept.change], [4, iso(NOW), null]);
  const onWord = nextCap(kept, 4, noWait, rows, ago(-59));
  t('issue-1711 AC2 and never raises on its own word', [onWord.n, onWord.good_since], [4, iso(NOW)]);
  const up = nextCap(onWord, 4, good, rows, ago(-60));
  t('issue-1711 AC2 the next pass that sees demand raises once the window is through', [up.n, up.change?.to], [5, 5]);
  const stale = nextCap({ ...started, demand_at: ago(61) }, 4, noWait, rows, iso(NOW));
  t('issue-1711 AC2 with no pass seeing demand for a window, it restarts', stale.good_since, null);
  t('issue-1711 AC2 a batch with none waiting still lowers it on a bad signal', nextCap({ n: 4 }, 4, cloudSignals({ ...allGood, waiting: 0, hold: true }), rows, iso(NOW)).n, 3);
}

// AC4 holding at the ceiling.
{
  const atTop = nextCap({ n: 5, good_since: ago(120), changed_at: ago(120), last: null }, 4, good, rows, iso(NOW));
  t('issue-1711 AC4 at the ceiling it never rises', [atTop.n, atTop.change, /^held at the ceiling of 5/.test(atTop.why)], [5, null, true]);
  const over = nextCap(null, 9, good, rows, iso(NOW));
  t('issue-1711 AC4 a §3b number over the ceiling starts at the ceiling', over.n, 5);
}

// The cap a pass starts from, one rule for the signals and nextCap; and the lowest it can leave it.
{
  t('issue-1711 the starting cap is the record\'s, else §3b, within the floor and ceiling', [currentCap({ n: 3 }, 4, rows), currentCap(null, 4, rows), currentCap(null, 9, rows), currentCap({ n: 1 }, 4, rows)], [3, 4, 5, 2]);
  t('issue-1711 the lock guess counts the lowest cap this pass can leave, never under the floor', [lowestNext({ n: 4 }, 4, rows), lowestNext({ n: 2 }, 4, rows), lowestNext(null, 9, rows)], [3, 2, 4]);
}

// AC3 lowering: by one when any signal turns bad, at most once a window; never under the floor.
{
  const down = nextCap({ n: 4, good_since: ago(30), changed_at: ago(120), last: null }, 4, bad, rows, iso(NOW));
  t('issue-1711 AC3 a bad signal lowers it by one, and says why', [down.n, down.change.from, down.change.to, down.change.why], [3, 4, 3, 'usage is past its pacing headroom']);
  const again = nextCap(down, 4, bad, rows, ago(-30));
  t('issue-1711 AC3 inside the window after a change it holds', [again.n, again.change], [3, null]);
  const later = nextCap(again, 4, bad, rows, ago(-60));
  t('issue-1711 AC3 a window later, still bad, it comes down again', [later.n, later.change.to], [2, 2]);
  const floor = nextCap(later, 4, bad, rows, ago(-180));
  t('issue-1711 AC4 at the floor it never drops', [floor.n, floor.change, /^held at the floor of 2/.test(floor.why)], [2, null, true]);
  const under = nextCap(null, 1, bad, rows, iso(NOW));
  t('issue-1711 AC4 a §3b number under the floor starts at the floor', [under.n, under.change], [2, null]);
  for (const [name, s] of [
    ['prs', cloudSignals({ ...allGood, cap: 1 , tickets: [...allGood.tickets, ...[0, 1, 2].map((i) => ({ key: `P-${i}`, state: 'parked', location: 'cloud', cloud: { pr_at: ago(5) } }))] })],
    ['sessions', cloudSignals({ ...allGood, tickets: [...allGood.tickets, { key: 'S', state: 'running', location: 'cloud', cloud: { retried_at: ago(1) } }] })],
    ['findings', cloudSignals({ ...allGood, tickets: [...done('C', [3, 2, 2]), ...done('L', [1, 1, 0])] })],
  ]) t(`issue-1711 AC3 ${name} going bad lowers it`, nextCap({ n: 4 }, 4, s, rows, iso(NOW)).n, 3);
  t('issue-1711 AC3 no demand alone lowers nothing', nextCap({ n: 4 }, 4, cloudSignals({ ...allGood, waiting: 0 }), rows, iso(NOW)).n, 4);
}

// The findings each side compares: a ticket's latest PR review line, not one carried to a new head.
{
  const S = scratch('cloud-cap-');
  mkdirSync(join(S, 'workers'), { recursive: true });
  writeFileSync(join(S, 'workers', 'K-1.findings.jsonl'), [
    { ticket: 'K-1', round: 1, reviewer: 'pr', head: 'a', p0: 1, p1: 2 },
    { ticket: 'K-1', round: 1, reviewer: 'self', head: 'b', p0: 0, p1: 0 },
    { ticket: 'K-1', round: 2, reviewer: 'pr', head: 'c', p0: 0, p1: 1 },
    { ticket: 'K-1', round: 2, reviewer: 'pr', head: 'd', p0: 0, p1: 1, from: 'c' },
  ].map((l) => JSON.stringify(l)).join('\n'));
  t('issue-1711 AC2 a ticket\'s findings are its latest PR review round', latestPrFindings(S, 'K-1')?.head, 'c');
  t('issue-1711 AC2 a ticket with none has none', latestPrFindings(S, 'K-2'), null);
}

// The tickets the signals read are the repo's: this batch's and its sibling batches', archived ones
// included, each with the state folder its findings file is in. A plain batch archives a done ticket
// whose PR merged, so the merged PRs and finished tickets live in the archive, not the live queue.
{
  const H = scratch('cloud-cap-repo-');
  const repoState = join(H, 'state');
  const sibState = join(repoState, 'batches', 'b2');
  const own = join(H, 'repos', 'r', 'queue.json');
  const sib = join(H, 'repos', 'r', 'batches', 'b2', 'queue.json');
  mkdirSync(join(H, 'repos', 'r', 'batches', 'b2'), { recursive: true });
  const fin = (key, at) => ({ key, state: 'done', location: 'cloud', result: { pr: 1 }, cloud: { pr_at: ago(at + 120) }, merged_at: ago(at) });
  // This batch: six cloud PRs open (more than the cap of 4), its merged ones archived.
  const live = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`O-${i}`, { key: `O-${i}`, state: 'parked', location: 'cloud', cloud: { pr_at: ago(10 + i) } }]));
  writeFileSync(own, JSON.stringify({ tickets: live }));
  writeFileSync(own.replace(/\.json$/, '.archive.json'), JSON.stringify({ tickets: Object.fromEntries([0, 1, 2].map((i) => [`M-${i}`, fin(`M-${i}`, 5)])) }));
  // A cloud PR closed without merging (archivable too: queue-store.mjs prClosed) is not open.
  const closed = (key) => ({ key, state: 'done', location: 'cloud', result: { pr: 9 }, pr_status: { pr: 9, state: 'CLOSED' }, cloud: { pr_at: ago(300) }, merged_at: null });
  // The sibling batch: its merged ones archived too, and local finished tickets.
  writeFileSync(sib, JSON.stringify({ tickets: {} }));
  writeFileSync(sib.replace(/\.json$/, '.archive.json'), JSON.stringify({ tickets: Object.fromEntries([
    ...[3, 4, 5].map((i) => [`M-${i}`, fin(`M-${i}`, 5)]),
    ...[0, 1, 2, 3].map((i) => [`X-${i}`, closed(`X-${i}`)]),
    ...[0, 1, 2].map((i) => [`L-${i}`, { key: `L-${i}`, state: 'done', location: 'local', result: { pr: 2 }, merged_at: ago(300) }]),
  ]) }));
  const { attachArchive } = await import('../desk/bin/queue-store.mjs');
  const { readFileSync } = await import('node:fs');
  const ownQ = attachArchive(JSON.parse(readFileSync(own, 'utf8')), own);
  const sibs = [{ slug: 'r', batch: 'b2', path: sib, q: JSON.parse(readFileSync(sib, 'utf8')) }, { slug: 'r', batch: 'b3', path: 'x', error: 'unread' }];
  const m = repoTickets({ own: ownQ, ownState: repoState, siblings: sibs, repoState });
  t('issue-1711 AC2 the signals read every batch\'s tickets, archived ones included', [...m.keys()].map((x) => x.key).sort(),
    ['L-0', 'L-1', 'L-2', 'M-0', 'M-1', 'M-2', 'M-3', 'M-4', 'M-5', 'O-0', 'O-1', 'O-2', 'O-3', 'O-4', 'O-5', 'X-0', 'X-1', 'X-2', 'X-3']);
  t('issue-1711 AC2 a sibling\'s ticket reads its findings from that batch\'s state folder', [m.get([...m.keys()].find((x) => x.key === 'M-4')), m.get([...m.keys()].find((x) => x.key === 'M-0'))], [sibState, repoState]);
  const fileFindings = (x) => latestPrFindings(m.get(x), x.key);
  for (const [dir, keys, p1] of [[repoState, ['M-0', 'M-1', 'M-2'], 0], [sibState, ['M-3', 'M-4', 'M-5'], 0], [sibState, ['L-0', 'L-1', 'L-2'], 1]]) {
    mkdirSync(join(dir, 'workers'), { recursive: true });
    for (const k of keys) writeFileSync(join(dir, 'workers', `${k}.findings.jsonl`), JSON.stringify({ ticket: k, round: 1, reviewer: 'pr', head: 'a', p0: 0, p1 }));
  }
  const s = cloudSignals({ ...base, tickets: [...m.keys()], findings: fileFindings });
  const tight = cloudSignals({ ...base, tickets: [...m.keys()].filter((x) => !/^O-[3-5]$/.test(x.key)), findings: fileFindings });
  t('issue-1711 AC2 prs: archived PRs closed unmerged are not open', [tight.prs.ok, /^3 cloud PR\(s\) open/.test(tight.prs.why)], [true, true]);
  t('issue-1711 AC2 prs: archived merges count, so as many merged as opened keeps up', [s.prs.ok, /6 cloud PR\(s\) open; 6 opened and 6 merged/.test(s.prs.why)], [true, true]);
  t('issue-1711 AC2 findings: archived finished tickets are compared', [s.findings.ok, /over 6 .* local 1 P0\+P1 a PR over 3/.test(s.findings.why)], [true, true]);
  const liveOnly = cloudSignals({ ...base, tickets: Object.values(ownQ.tickets), findings: fileFindings });
  t('issue-1711 AC2 read from the live tickets alone the same repo would read as piling up', liveOnly.prs.ok, false);

  // The cap is the repo's: one record in the repo's state folder, which every batch reads.
  t('issue-1711 AC3 no record reads as none', readCap(repoState), null);
  writeCap(repoState, { n: 3, good_since: null, changed_at: ago(0), last: { from: 4, to: 3, why: 'x', at: ago(0) } });
  t('issue-1711 AC3 the repo\'s record reads back for any batch', [readCap(repoState)?.n, capPath(repoState)], [3, join(repoState, 'cloud-cap.json')]);
  writeFileSync(capPath(repoState), '{nope');
  t('issue-1711 AC3 a record that does not read is none', readCap(repoState), null);
  // Moved under the repo's lock from the record as it stands: a second batch's move reads the first's write.
  writeCap(repoState, { n: 4, good_since: null, changed_at: null, demand_at: null, last: null });
  const bad1 = cloudSignals({ ...allGood, hold: true });
  const a = moveCap(repoState, (prev) => { const { change, why, ...rec } = nextCap(prev, 4, bad1, rows, iso(NOW)); return rec; });
  const b2 = moveCap(repoState, (prev) => { const { change, why, ...rec } = nextCap(prev, 4, bad1, rows, ago(-1)); return rec; });
  t('issue-1711 AC3 two batches\' passes moving the cap lower it once a window, not once each', [a.prev.n, a.next.n, b2.prev.n, b2.next.n, readCap(repoState).n], [4, 3, 3, 3, 3]);
  t('issue-1711 AC3 a move that returns nothing leaves the record', moveCap(repoState, () => null).next, null);
  t('issue-1711 AC3 and the lock is let go', existsSync(join(repoState, 'cloud-cap.lock')), false);
  dropCap(repoState);
  t('issue-1711 AC3 turned off, the record goes', existsSync(capPath(repoState)), false);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
