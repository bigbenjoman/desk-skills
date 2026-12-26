// suite: queue writer (a pass's changes in one locked, versioned write; done tickets archived)
// layer: L2
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const B = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-qw-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
writeFileSync(join(T, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n');
mkdirSync(join(T, 'home'));
execFileSync('git', ['init', '-q', join(T, 'repo')]);
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG: join(T, 'config.md'), DESK_HOME: join(T, 'desk'), DESK_REPO_DIR: join(T, 'repo') });

const { queueWriter } = await import('../desk/bin/queue-writer.mjs');
const { versionOf, archivePath, mergeQueue, archivedOf, archivable } = await import('../desk/bin/queue-store.mjs');
const { readQueue, waitingOnMerge, batchIdle, holdsAmong, blockerThrough } = await import('../desk/bin/batch-state.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const write = (f, q) => writeFileSync(f, `${JSON.stringify(q, null, 2)}\n`);
const tk = (key, more = {}) => ({ key, type: 'Task', lane: 'A', state: 'triaged', park: null, result: null, ...more });
let n = 0;
const fixture = (q) => { const f = join(T, `q${++n}`, 'queue.json'); mkdirSync(dirname(f)); write(f, q); return f; };
// Another writer: what queue.mjs does, read, change, save one version higher.
const other = (f, change) => { const q = read(f); change(q); q.version = versionOf(q) + 1; write(f, q); return q.version; };

// AC1: several tickets changed, one write of the file, one version higher.
{
  const f = fixture({ version: 4, batch: 'b', tickets: { A: tk('A'), B: tk('B'), C: tk('C') } });
  const w = queueWriter(f);
  w.apply(['set', 'A', 'lane=B']); w.apply(['park', 'B', 'why?']); w.apply(['set', 'C', 'stage=2/9']); w.apply(['set-batch', 'concurrency=2']);
  t('AC1 nothing is written while the changes are applied', read(f).version, 4);
  t('AC1 the pass reads its own changes before they are written', w.view().tickets.B.state, 'parked');
  const r = w.flush();
  const q = read(f);
  t('AC1 one write holds every change', [q.tickets.A.lane, q.tickets.B.park.question, q.tickets.C.stage, q.concurrency].join(' '), 'B why? 2/9 2');
  t('AC1 and is one version higher', `${r.version} ${q.version}`, '5 5');
  t('AC1 a flush with nothing new writes nothing', w.flush().wrote, false);
  t('with the ledger lever off, no ticket ledger is written', existsSync(join(dirname(f), 'ledger')), false);
  t('AC1 a refused value writes nothing and says why', w.apply(['set', 'A', 'state=bogus']).why, 'bad state "bogus" (want: queued|triaged|running|parked|done|failed)');
}

// AC2: another writer's changes since the pass read the file stay beside the pass's own.
{
  const f = fixture({ version: 7, batch: 'b', tickets: { A: tk('A'), B: tk('B') } });
  const w = queueWriter(f);
  w.apply(['set', 'A', 'stage=3/9']);
  const theirs = other(f, (q) => { q.tickets.B.state = 'parked'; q.tickets.D = tk('D'); q.concurrency = 1; });
  const r = w.flush();
  const q = read(f);
  t('AC2 the file holds both writers\' changes', [q.tickets.A.stage, q.tickets.B.state, !!q.tickets.D, q.concurrency].join(' '), '3/9 parked true 1');
  t('AC2 its version is one higher than the other writer left it', `${theirs} ${q.version}`, '8 9');
  t('AC2 nothing is named as not written', r.conflicts.length, 0);
}

// AC3: both changed one field: the other writer's value stays, and the field is named.
{
  const f = fixture({ version: 1, batch: 'b', tickets: { A: tk('A'), B: tk('B') } });
  const w = queueWriter(f);
  w.apply(['set', 'A', 'state=parked', 'stage=1/9']);
  w.apply(['set', 'B', 'lane=E']);
  other(f, (q) => { q.tickets.A.state = 'done'; q.tickets.A.updated_at = '2099-01-01T00:00:00.000Z'; });
  const r = w.flush();
  const q = read(f);
  t('AC3 the other writer\'s value stays', q.tickets.A.state, 'done');
  t('AC3 the pass\'s other fields are written', `${q.tickets.A.stage} ${q.tickets.B.lane}`, '1/9 E');
  t('AC3 the ticket and field not written are named, and updated_at is not one', JSON.stringify(r.conflicts), '[{"ticket":"A","field":"state"}]');
  // A ticket another writer took out takes none of the pass's changes, each named.
  w.apply(['set', 'B', 'stage=2/9']);
  other(f, (x) => { delete x.tickets.B; });
  const r2 = w.flush();
  t('AC3 a ticket another writer dropped stays dropped', 'B' in read(f).tickets, false);
  t('AC3 and its field is named', JSON.stringify(r2.conflicts.map((c) => [c.ticket, c.field, !!c.gone])), '[["B","stage",true]]');
}

// The spawn order the pass set is kept unless the other writer reordered too.
{
  const f = fixture({ version: 1, batch: 'b', tickets: { A: tk('A'), B: tk('B'), C: tk('C') } });
  const w = queueWriter(f);
  w.apply(['front', 'C']);
  other(f, (q) => { q.tickets.D = tk('D'); });
  w.flush();
  t('the pass\'s front survives another writer\'s admit', Object.keys(read(f).tickets).join(''), 'CABD');
  const m = mergeQueue({ tickets: { A: {}, B: {} } }, { tickets: { B: {}, A: {} } }, { tickets: { B: {}, A: {}, C: {} } });
  t('the same reorder made by both is no conflict', `${Object.keys(m.result.tickets).join('')} ${m.conflicts[0]?.field}`, 'BAC undefined');
  const m2 = mergeQueue({ tickets: { A: {}, B: {}, C: {} } }, { tickets: { C: {}, A: {}, B: {} } }, { tickets: { B: {}, A: {}, C: {} } });
  t('two different reorders keep theirs and name the order', `${Object.keys(m2.result.tickets).join('')} ${m2.conflicts[0]?.field}`, 'BAC order');
}

// DS-1151: the merge driver's promotion.owner write never clobbers the pass's buffered next promotion
// record, whichever writes first, and two writers' other promotion changes still conflict as before.
{
  const old = { pr: 10, merged: false, history: [] };
  const owner = { pr: 10, owner: 'driver', next: 'its checks go green at its head' };
  const f = fixture({ version: 1, batch: 'b', base: 'feat/x', promotion: { ...old, owner }, tickets: {} });
  const w = queueWriter(f);
  w.apply(['set-batch', `promotion=${JSON.stringify({ pr: 11, merged: false, history: [{ pr: 10 }] })}`]);
  other(f, (q) => { q.promotion.owner = null; });
  const r = w.flush();
  const q = read(f);
  t('DS-1151 the pass\'s next promotion record lands over the driver\'s owner clear', `${q.promotion.pr} ${q.promotion.history.length}`, '11 1');
  t('DS-1151 and no conflict is named', r.conflicts.length, 0);
  t('DS-1151 the owner record for the old PR is not carried onto the new one', 'owner' in q.promotion, false);
  const b = { promotion: { ...old, owner } };
  const subs = mergeQueue(b, { promotion: { ...old, owner, pr: 12 } }, { promotion: { ...old, owner: null } });
  t('DS-1151 a pass change to the rest of promotion keeps the driver\'s owner write it left alone', JSON.stringify([subs.result.promotion.pr, subs.result.promotion.owner, subs.conflicts.length]), '[12,null,0]');
  const late = mergeQueue(b, { promotion: { ...old, owner: { ...owner, next: 'x' } } }, { promotion: { pr: 11, merged: false, history: [] } });
  t('DS-1151 a driver owner write flushed after the pass\'s record yields to it, unnamed', JSON.stringify([late.result.promotion, late.conflicts.length]), '[{"pr":11,"merged":false,"history":[]},0]');
  const both = mergeQueue(b, { promotion: { ...old, owner, pr: 12 } }, { promotion: { ...old, owner, pr: 13 } });
  t('DS-1151 two writers changing the rest of promotion still keep theirs and name it', `${both.result.promotion.pr} ${both.conflicts[0]?.field}`, '13 promotion');
  const reset = mergeQueue({ promotion: null }, { promotion: { pr: 14, merged: false } }, { promotion: { owner: null } });
  t('DS-1151 a stale owner clear over a promotion reset to null yields to the pass\'s replacement record', JSON.stringify([reset.result.promotion.pr, reset.conflicts.length]), '[14,0]');
  const tick = mergeQueue({ tickets: { A: { promotion: { a: 1, owner: 1 } } } }, { tickets: { A: { promotion: { a: 2, owner: 1 } } } }, { tickets: { A: { promotion: { a: 1, owner: 2 } } } });
  t('DS-1151 a ticket field of that name merges as before', `${tick.result.tickets.A.promotion.a} ${tick.conflicts[0]?.field}`, '1 promotion');
}

// A set on a condition: made while it holds, left out when another writer changed the ticket first.
{
  const park = { question: 'Ship it?', inputs: { 'pr-head': 'h1' } };
  const still = (x) => x.state === 'parked' && x.park?.question === 'Ship it?';
  const f = fixture({ version: 1, batch: 'b', tickets: { A: tk('A', { state: 'parked', park }), B: tk('B', { state: 'parked', park }), C: tk('C', { state: 'parked', park }) } });
  const w = queueWriter(f);
  const requeue = (x) => { x.state = 'triaged'; x.park = null; };
  other(f, (q) => requeue(q.tickets.B));
  const b = w.apply(['set', 'B', 'park.inputs={"pr-head":"h2"}'], { when: still });
  t('a condition no longer met when applied writes nothing, and says so', `${b.ok} ${b.skipped}`, 'true true');
  t('a condition met applies the set', w.apply(['set', 'A', 'park.inputs={"pr-head":"h2"}'], { when: still }).skipped, undefined);
  w.apply(['set', 'C', 'park.inputs={"pr-head":"h2"}'], { when: still });
  other(f, (q) => requeue(q.tickets.C));
  const r = w.flush();
  const q = read(f);
  t('the met one is written', q.tickets.A.park.inputs['pr-head'], 'h2');
  t('a requeue before the set stands', `${q.tickets.B.state} ${q.tickets.B.park}`, 'triaged null');
  t('a requeue between the set and the write stands', `${q.tickets.C.state} ${q.tickets.C.park}`, 'triaged null');
  t('the write names it as skipped, not as lost to another writer', `${r.skipped.join(',')} ${r.conflicts.length}`, 'C 0');
  t('a condition on anything but set is refused', (() => { try { w.apply(['park', 'A', 'q'], { when: still }); return 'ran'; } catch (e) { return e.message; } })(), 'a condition applies only to set, not park');
  // Another writer changing only the state, leaving the park, still takes the set back.
  w.apply(['set', 'A', 'park.inputs={"pr-head":"h3"}'], { when: still });
  other(f, (x) => { x.tickets.A.state = 'triaged'; });
  w.flush();
  t('a state change alone takes back the conditional set', read(f).tickets.A.park.inputs['pr-head'], 'h2');
}

// DS-796: a condition sees the queue too, so a set that depends on another ticket's set is taken back
// with it: an owner dropped before its write lands leaves the other ticket unstamped.
{
  const f = fixture({ version: 1, batch: 'b', tickets: { O: tk('O', { state: 'done' }), S: tk('S', { state: 'done' }) } });
  const w = queueWriter(f);
  const live = (x) => x.state === 'done';
  const ownerTook = (x, cur) => live(x) && cur?.tickets?.O?.post_merge_read === 7;
  w.apply(['set', 'O', 'post_merge_read=7'], { when: live });
  t('a condition on another ticket holds once that ticket\'s set is applied', w.apply(['set', 'S', 'post_merge_read=7', 'post_merge_by=O'], { when: ownerTook }).skipped, undefined);
  other(f, (q) => { delete q.tickets.O; });
  const r = w.flush();
  const q = read(f);
  t('the owner dropped before the write takes its set back, and the set that named it with it', `${'O' in q.tickets} ${q.tickets.S.post_merge_read ?? null} ${q.tickets.S.post_merge_by ?? null} ${r.skipped.join(',')}`, 'false null null S');
  const w2 = queueWriter(f);
  t('nor is it applied while the ticket it names is gone', w2.apply(['set', 'S', 'post_merge_read=7'], { when: ownerTook }).skipped, true);
}

// DS-1180: a pass's priority_holds write, worked out from its snapshot, never overwrites the null a
// requeue left, whether the requeue lands before the set is applied or between it and the write.
{
  const { holdsWriteGuard } = await import('../desk/bin/spawn-order.mjs');
  const held = { H: { since: '2026-11-29T10:00:00Z', released: true } };
  const f = fixture({ version: 1, batch: 'b', tickets: { A: tk('A', { priority_holds: held }), B: tk('B', { priority_holds: held }), C: tk('C', { priority_holds: held, requeued_at: '2026-11-28T00:00:00Z' }) } });
  const snap = read(f).tickets;
  const w = queueWriter(f);
  const requeue = (x) => { x.priority_holds = null; x.requeued_at = '2026-11-29T12:00:00Z'; };
  const set = (k, v) => w.apply(['set', k, `priority_holds=${JSON.stringify(v)}`], { when: holdsWriteGuard(snap[k]) });
  other(f, (q) => requeue(q.tickets.A));
  t('a requeue before the holds write is applied leaves it unwritten', set('A', held).skipped, true);
  set('B', held);
  other(f, (q) => requeue(q.tickets.B));
  // Two writes to one ticket's holds in a pass: the later one leaves the earlier one's condition met.
  const last = { H: { since: '2026-11-29T11:00:00Z', released: true } };
  set('C', { H: { since: '2026-11-29T11:00:00Z' } });
  set('C', last);
  const r = w.flush();
  const q = read(f);
  t('a requeue between the holds write and the flush keeps its null', `${q.tickets.A.priority_holds} ${q.tickets.B.priority_holds} ${r.skipped.join(',')}`, 'null null B');
  t('a ticket not requeued takes the last holds written', JSON.stringify(q.tickets.C.priority_holds), JSON.stringify(last));
  // Dropped and admitted again under its key (a new added_at, no requeued_at): the old record's holds stay off it.
  const g = fixture({ version: 1, batch: 'b', tickets: { D: tk('D', { added_at: '2026-11-28T00:00:00Z' }) } });
  const dsnap = read(g).tickets.D;
  const w2 = queueWriter(g);
  other(g, (x) => { x.tickets.D = tk('D', { added_at: '2026-11-29T12:00:00Z' }); });
  t('a ticket admitted again under its key takes no holds worked out for the old one', w2.apply(['set', 'D', `priority_holds=${JSON.stringify(held)}`], { when: holdsWriteGuard(dsnap) }).skipped, true);
}

// AC5: the lock not taken within its wait: nothing written, every change named.
{
  const f = fixture({ version: 3, batch: 'b', tickets: { A: tk('A'), B: tk('B') } });
  const w = queueWriter(f, { waitMs: 150 });
  w.apply(['set', 'A', 'stage=2/9']); w.apply(['park', 'B', 'q']);
  const before = readFileSync(f, 'utf8');
  mkdirSync(`${f}.lock`); writeFileSync(join(`${f}.lock`, 'pid'), `${process.ppid}\n`);
  const r = w.flush();
  t('AC5 a lock held past the wait writes nothing', readFileSync(f, 'utf8') === before, true);
  t('AC5 it names the holder', r.ok === false && r.why.includes(`pid ${process.ppid}`), true);
  t('AC5 and every change not recorded', JSON.stringify(r.lost), '[["set","A","stage=2/9"],["park","B","q"]]');
  t('AC5 the pass no longer reads them as made', w.view().tickets.B.state, 'triaged');
  rmSync(`${f}.lock`, { recursive: true });
}

// DS-1715: the driver's merge record also finishes tickets done by that PR, so their blockers lift.
for (const state of ['MERGED', 'CLOSED']) {
  const at = '2026-12-15T22:26:00.000Z';
  const f = fixture({ version: 1, batch: 'b', base: 'feat/batch', tickets: {
    A: tk('A', { state: 'done', done_by: { pr: 880 } }),
    A2: tk('A2', { state: 'done', done_by: { pr: '880' } }),
    // B's status names its PR under a spelling no remote here has (a renamed repo): still this repo's merge.
    B: tk('B', { state: 'done', result: { pr: 880 }, pr_status: { pr: 880, state, url: 'https://github.com/renamed/repo/pull/880' } }),
    C: tk('C', { state: 'parked', held_by: 'A|B', park: { question: 'held by orchestrator: blocked by A, B' } }),
    D: tk('D', { state: 'done', done_by: { pr: 881 } }),
    E: tk('E', { state: 'done' }),
  } });
  const qm = (...args) => spawnSync(process.execPath, [join(B, 'queue.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, DESK_QUEUE: f, DESK_AUTOPILOT_STATE: join(dirname(f), 'state') },
  });
  const through = (q) => q.tickets.C.held_by.split('|').every((k) => blockerThrough(q.tickets[k], () => state));
  t(`DS-1715 ${state}: without a merge record, the done_by blocker holds C`, through(read(f)), false);
  if (state === 'MERGED') {
    const r = qm('merged', 'B', at, '--pr', '880', '--base', 'feat/batch', '--by', 'merge-driver');
    t('DS-1715 AC1 the merge record succeeds', r.status, 0);
    const q = read(f);
    t('DS-1715 AC1 every ticket done by that PR gets its exact merge time', [q.tickets.A.merged_at, q.tickets.A2.merged_at, q.tickets.B.merged_at].join(' '), `${at} ${at} ${at}`);
    t('DS-1715 AC1 the PR\'s merge record stays its own ticket\'s', `${JSON.stringify(q.tickets.A.merge)} ${q.tickets.A.tracker_done} ${q.tickets.B.merge.pr}`, 'undefined undefined 880');
    t('DS-1715 AC1 every blocker is through on the next pass', through(q), true);
    if (through(q)) qm('set', 'C', '--merged', 'state=triaged', 'park=null', 'held_by=null', 'freed_from=null');
    t('DS-1715 AC1 the merge driver can release C on its next loop', `${read(f).tickets.C.state} ${read(f).tickets.C.held_by}`, 'triaged null');
    t('DS-1715 other PRs and done tickets with no PR get no merge', `${q.tickets.D.merged_at} ${q.tickets.E.merged_at}`, 'undefined undefined');
    qm('merged', 'B', '2026-12-16T10:00:00Z', '--pr', '880');
    t('DS-1715 a repeated record keeps the first merge time', read(f).tickets.A.merged_at, at);
    t('DS-1715 --elsewhere with no value is refused', qm('merged', 'B', '--pr', '880', '--elsewhere').status === 0, false);
  } else {
    // PR 880 closed unmerged: nothing records its merge. Another PR's merge, and another repo's PR of the
    // same number (needs-you's elsewhereDone records one by number, with --elsewhere), must not finish A.
    t('DS-1715 AC2 another PR\'s merge record succeeds', qm('merged', 'E', at, '--pr', '999').status, 0);
    t('DS-1715 AC2 another repo\'s PR #880 merge record succeeds', qm('merged', 'B', at, '--pr', '880', '--elsewhere', 'other/repo', '--by', 'needs-you').status, 0);
    const q = read(f);
    t('DS-1715 AC2 a PR closed unmerged gives A no merge time', `${q.tickets.A.merged_at} ${q.tickets.A2.merged_at} ${q.tickets.E.merged_at}`, `undefined undefined ${at}`);
    t('DS-1715 AC2 C stays held behind A', `${q.tickets.C.held_by} ${blockerThrough(q.tickets.A, () => state)}`, 'A|B false');
  }
}

// DS-1715: needs-you's elsewhereDone recorded F done on another repo's PR #880 (its summary says so), and its
// --elsewhere merge record failed. The pass retries from the kept MERGED status with no --elsewhere: a local
// ticket done by this repo's PR #880, which never merged, must not get a merge time from it.
{
  const at = '2026-12-15T22:26:00.000Z';
  const f = fixture({ version: 1, batch: 'b', base: 'feat/batch', tickets: {
    A: tk('A', { state: 'done', done_by: { pr: 880 } }),
    F: tk('F', { state: 'done', result: { pr: 880, summary: 'shipped outside its worker: you said done; PR #880 merged in other/repo' },
      pr_status: { pr: 880, state: 'MERGED', merged_at: at, url: 'https://github.com/other/repo/pull/880' } }),
    G: tk('G', { state: 'done', result: { pr: 881, summary: 'shipped outside its worker: you said done; PR #880 merged in other/repo' } }),
    H: tk('H', { state: 'done', done_by: { pr: 881 } }),
  } });
  const qm = (...args) => spawnSync(process.execPath, [join(B, 'queue.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, DESK_QUEUE: f, DESK_AUTOPILOT_STATE: join(dirname(f), 'state') },
  });
  t('DS-1715 the pass\'s retry of a foreign merge record succeeds', qm('merged', 'F', at, '--pr', '880').status, 0);
  let q = read(f);
  t('DS-1715 the retry records F\'s merge, and no local done_by ticket\'s', `${q.tickets.F.merged_at} ${q.tickets.A.merged_at}`, `${at} undefined`);
  // A summary naming another PR number does not stop this repo's own PR #881 finishing its done_by ticket.
  qm('merged', 'G', at, '--pr', '881');
  q = read(f);
  t('DS-1715 a summary naming another PR leaves this PR\'s done_by fan-out', q.tickets.H.merged_at, at);
}

// AC6, AC7: done tickets whose PR merged or closed move to the archive; one still open stays.
{
  const f = fixture({ version: 2, batch: 'b', tickets: {
    M: tk('M', { state: 'done', result: { pr: 1 }, merged_at: '2026-11-16T10:00:00.000Z' }),
    X: tk('X', { state: 'done', result: { pr: 2 }, pr_status: { pr: 2, state: 'CLOSED' } }),
    O: tk('O', { state: 'done', result: { pr: 3 }, pr_status: { pr: 3, state: 'OPEN' } }),
    F: tk('F', { state: 'done', result: { pr: 4 }, merged_at: '2026-11-16T10:00:00.000Z', follow_on: ['run the migration'] }),
    H: tk('H', { state: 'done', result: { pr: 5 }, merged_at: '2026-11-16T10:00:00.000Z' }),
    W: tk('W', { state: 'parked', held_by: 'H', park: { question: 'held by orchestrator: blocked by H' } }),
    // Criteria its review left for after the merge: P's the pass has not made steps yet, Q's it has.
    P: tk('P', { state: 'done', result: { pr: 6 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 6, state: 'MERGED', post_merge: [{ step: 'x' }] } }),
    Q: tk('Q', { state: 'done', result: { pr: 7 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 7, state: 'MERGED', post_merge: [{ step: 'x' }] }, post_merge_read: 7 }),
    // Closed, and the pass still owes it a reopen whose retry was refused (DS-850: closed to restart its CI).
    R: tk('R', { state: 'done', result: { pr: 8 }, pr_status: { pr: 8, state: 'CLOSED' }, reopening: 8 }),
    // A requeued ticket with an earlier round's merge whose new PR's reopen failed: its status still reads OPEN.
    S: tk('S', { state: 'done', result: { pr: 9 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 9, state: 'OPEN' }, reopening: 9 }),
    // Its reopen failed, then needs-you recorded the PR merged before a pass read it: nothing to reopen.
    T: tk('T', { state: 'done', result: { pr: 10 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 10, state: 'MERGED' }, reopening: 10 }),
    // Requeued after an earlier PR merged (merged_at stays): U's new PR is read open; V's and Z's new PRs are
    // unread, their status still naming the earlier PR, with (V) and without (Z) a PR its spawn kept.
    U: tk('U', { state: 'done', result: { pr: 11 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 11, state: 'OPEN' } }),
    V: tk('V', { state: 'done', result: { pr: 13 }, merged_at: '2026-11-16T10:00:00.000Z', merged_pr: [12], pr_status: { pr: 12, state: 'MERGED' } }),
    Z: tk('Z', { state: 'done', result: { pr: 15 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 14, state: 'MERGED' } }),
    // The driver recorded Y's earlier merge with no status read; its spawn kept that PR, and its new one is unread.
    Y: tk('Y', { state: 'done', result: { pr: 17 }, merged_at: '2026-11-16T10:00:00.000Z', merged_pr: [{ pr: 16, url: null }] }),
    // DS-850: E's reopen marker names an earlier PR, so its closed PR owes nothing.
    E: tk('E', { state: 'done', result: { pr: 19 }, pr_status: { pr: 19, state: 'CLOSED' }, reopening: 3 }),
    A: tk('A'),
  } });
  const w = queueWriter(f);
  w.apply(['set', 'A', 'stage=1/9']);
  w.flush();
  t('a write before the pass\'s last archives nothing', 'M' in read(f).tickets, true);
  w.apply(['set', 'A', 'stage=2/9']);
  const r = w.flush({ archive: true });
  const q = read(f);
  const a = read(archivePath(f));
  t('AC6 the archive sits beside the queue', archivePath(f), join(dirname(f), 'queue.archive.json'));
  t('AC6 merged and closed tickets leave the live queue', `${'M' in q.tickets} ${'X' in q.tickets}`, 'false false');
  t('AC6 and are in the archive, with when', `${a.tickets.M.state} ${a.tickets.X.state} ${!!a.tickets.M.archived_at}`, 'done done true');
  t('AC6 the write says which moved', r.archived.join(','), 'M,X,Q,T,E');
  t('DS-850 a ticket whose closed PR is still owed its CI reopen stays live; a marker naming an earlier PR keeps nothing', `${'R' in q.tickets} ${'E' in q.tickets}`, 'true false');
  t('DS-785 a merged ticket whose post-merge criteria the pass has not made steps yet stays live; one it has is archived', `${'P' in q.tickets} ${'Q' in q.tickets}`, 'true false');
  t('AC7 a done ticket whose PR is open stays live', 'O' in q.tickets, true);
  t('DS-796 a closed PR still owed its reopen stays live, so the next pass retries it', 'R' in q.tickets, true);
  t('DS-796 an owed reopen keeps the ticket live whatever its stored state, an earlier merge included', 'S' in q.tickets, true);
  t('DS-796 but a PR recorded merged owes no reopen, so its ticket is archived', 'T' in q.tickets, false);
  t('DS-796 an earlier round\'s merge does not archive a requeued ticket whose PR is open or not yet read', `${'U' in q.tickets} ${'V' in q.tickets} ${'Z' in q.tickets} ${'Y' in q.tickets}`, 'true true true true');
  t('a merged ticket with follow-on steps waiting stays live', 'F' in q.tickets, true);
  t('a merged ticket another ticket is held behind stays live', 'H' in q.tickets, true);

  // AC8: an archived ticket is still found by key, as done.
  const rq = readQueue(f);
  t('AC8 a queue read finds an archived ticket by key', rq.tickets.M?.state, 'done');
  t('AC8 and `in` finds it', 'X' in rq.tickets, true);
  t('AC8 but listing the tickets does not', Object.keys(rq.tickets).includes('M'), false);
  t('AC8 nor does writing the queue', JSON.stringify(rq).includes('"M"'), false);
  t('AC8 its archive reads beside it', Object.keys(archivedOf(rq)).sort().join(','), 'E,M,Q,T,X');
  rq.tickets.Y = tk('Y', { state: 'parked', held_by: 'M', park: { question: 'held by orchestrator: blocked by M' } });
  t('AC8 a hold on an archived merged ticket is waiting on a merge, not stuck', waitingOnMerge(rq, rq.tickets.Y), true);
  // #1294: done by another's PR, it has no result.pr of its own but records the merge.
  const byOther = { tickets: { D: tk('D', { state: 'done', merged_at: '2026-11-23T10:00:00Z', done_by: { pr: 880 } }), Z: tk('Z', { state: 'parked', held_by: 'D', park: { question: 'held by orchestrator: blocked by D' } }) } };
  t('#1294 a hold on a ticket done by another\'s PR is waiting on a merge, not stuck', waitingOnMerge(byOther, byOther.tickets.Z), true);
  // Done with its merge recorded and no PR, done_by or not, is merged (DS-796 AC3: the merge driver's own
  // record of a merge it made), so what is held behind it is not stuck.
  delete byOther.tickets.D.done_by;
  t('DS-796 AC3 a recorded merge with no PR counts as merged', waitingOnMerge(byOther, byOther.tickets.Z), true);

  // #1298: merged once, sent back and done again on a PR still open, it stays live until that PR merges.
  const rw = (more) => ({ tickets: { R: tk('R', { state: 'done', result: { pr: 442 }, merged_at: '2026-11-02T02:20:59Z', ...more }) } });
  t('#1298 a ticket done again on an open PR is not archived on its earlier merge', archivable(rw({ pr_status: { pr: 442, state: 'OPEN' } }), 'R'), false);
  t('#1298 once that PR is read merged, it is', archivable(rw({ pr_status: { pr: 442, state: 'MERGED' } }), 'R'), true);
  t('#1298 one whose merge is its only PR\'s is archived as before', archivable(rw({}), 'R'), true);
  // DS-1216: its later PR read merged after the merge recorded on an earlier one, its own merge record not
  // written yet (that write failed): kept, so the next pass records it and the record owes the Done step.
  const later = { pr_status: { pr: 442, state: 'MERGED', merged_at: '2026-11-03T09:00:00Z' }, merge: { pr: 441, at: '2026-11-02T02:20:59Z' } };
  t('DS-1216 a later PR read merged whose merge is not recorded yet is not archived', archivable(rw(later), 'R'), false);
  t('DS-1216 once that merge is recorded, naming the PR, it is', archivable(rw({ ...later, merge: { pr: 442, at: '2026-11-03T09:00:00Z' } }), 'R'), true);
  // The pass's own sequence: the later PR's MERGED status is written, its merge write fails, and the
  // same pass's archiving flush runs. The ticket stays live, and the next record owes the Done step.
  {
    const lf = fixture({ version: 1, batch: 'b', tickets: { R: tk('R', { state: 'done', result: { pr: 442 }, merged_at: '2026-11-02T02:20:59Z', ...later }) } });
    const lw = queueWriter(lf);
    const flushed = lw.flush({ archive: true });
    t('DS-1216 the archiving flush after the failed merge write keeps the ticket live', `${flushed.archived.length} ${!!read(lf).tickets.R}`, '0 true');
    const lenv = { ...process.env, DESK_QUEUE: lf, DESK_AUTOPILOT_STATE: join(dirname(lf), 'state') };
    const rec = spawnSync(process.execPath, [join(B, 'queue.mjs'), 'merged', 'R', '2026-11-03T09:00:00Z', '--pr', '442'], { encoding: 'utf8', env: lenv });
    const r = read(lf).tickets.R;
    t('DS-1216 and the next pass\'s record of it names the PR and owes the Done step', `${rec.status} ${r.merge?.pr} ${r.tracker_done} ${r.merged_at}`, '0 442 due 2026-11-02T02:20:59Z');
    t('DS-1216 after which an archiving flush archives it only once that step is made', lw.flush({ archive: true }).archived.length, 0);
  }
  // Done by another ticket's PR, its own PR fields cleared, with that PR's merge as its merged_at.
  {
    const by = { state: 'done', result: { pr: null, summary: 'done by PR #880, not its own' }, draft_pr: null, done_by: { pr: 880, why: 'x' }, merged_at: '2026-12-10T18:30:00Z' };
    const alone = (more) => archivable({ tickets: { D: tk('D', { ...by, ...more }) } }, 'D');
    const behind = (more) => archivable({ tickets: { D: tk('D', by), W: tk('W', more) } }, 'D');
    t('DS-1951 AC1 a ticket done by another\'s merged PR is archived with no PR of its own', alone({}), true);
    t('DS-1951 AC1 nor does one with no result recorded at all throw', alone({ result: undefined }), true);
    t('DS-1951 AC1 a status still naming its old PR does not keep it', alone({ pr_status: { pr: 879, state: 'OPEN' } }), true);
    t('DS-1951 AC2 it stays while a live ticket points at it, by any hold or merge gate',
      ['held_by', 'held_outside', 'merge_after', 'merge_order'].map((f) => behind({ [f]: 'D' })).join(), 'false,false,false,false');
    t('DS-1951 AC2 and not for one that points elsewhere', behind({ held_by: 'E' }), true);
    t('DS-1951 AC3 with no record of what finished it, or of when that merged, it is refused',
      [alone({ done_by: null }), alone({ done_by: null, merged_at: null }), alone({ merged_at: null })].join(), 'false,false,false');
    t('DS-1951 one not done, or with a step still owed, is refused',
      [alone({ state: 'parked' }), alone({ tracker_done: 'due' }), alone({ done_when: 'due' }), alone({ follow_on: ['x'] })].join(), 'false,false,false,false');
    const of = fixture({ version: 1, batch: 'b', tickets: { D: tk('D', by), A: tk('A') } });
    t('DS-1951 one the caller keeps stays live, and nothing is written', queueWriter(of).flush({ archive: true, keep: (x, k) => k === 'D' && x.done_by.pr === 880 }).wrote, false);
    t('DS-1951 AC4 one already in a queue moves on the next archiving flush', queueWriter(of).flush({ archive: true }).archived.join(), 'D');
    t('DS-1951 AC4 and is read back by key as done by that PR', `${Object.keys(read(of).tickets).join()} ${readQueue(of).tickets.D?.done_by?.pr}`, 'A 880');
  }
  // #1312: a blocker merged once and gone round again (requeued: waiting for its worker, or done again on a
  // PR its status reads open after that merge) is still to merge, so a new hold is laid behind it.
  const merged = { merged_at: '2026-11-02T02:20:59Z' };
  const holdsOn = (b, own = true) => {
    const tickets = own ? { B: b } : Object.create({ B: b });
    return holdsAmong('A', ['B'], tickets, new Set()).holds;
  };
  t('#1312 a new hold is laid behind a blocker requeued after its merge', JSON.stringify(holdsOn(tk('B', { ...merged, state: 'triaged' }))), JSON.stringify(['B']));
  t('#1312 and behind one done again on a PR read open since', JSON.stringify(holdsOn(tk('B', { ...merged, state: 'done', result: { pr: 442 }, pr_status: { pr: 442, state: 'OPEN', at: '2026-11-10T00:00:00Z' } }))), JSON.stringify(['B']));
  t('#1312 a blocker merged and not gone round again is not held behind, as before', JSON.stringify(holdsOn(tk('B', { ...merged, state: 'done', result: { pr: 441 }, pr_status: { pr: 441, state: 'MERGED' } }))), JSON.stringify([]));
  t('#1312 nor an archived one, whatever it reads', JSON.stringify(holdsOn(tk('B', { ...merged, state: 'triaged' }), false)), JSON.stringify([]));
  const env = { ...process.env, DESK_QUEUE: f, DESK_AUTOPILOT_STATE: join(dirname(f), 'state') };
  const qm = (...args) => spawnSync(process.execPath, [join(B, 'queue.mjs'), ...args], { encoding: 'utf8', env });
  t('AC8 queue.mjs get finds it, as done', JSON.parse(qm('get', 'M').stdout).state, 'done');
  const s = qm('set', 'M', 'lane=B');
  t('an archived ticket is not changed', s.status !== 0 && s.stderr.includes('M is done and archived'), true);
  const h = qm('hold', 'A', 'M');
  t('AC8 a hold behind an archived ticket finds it, and is kept for the merge driver to release', `${h.status} ${read(f).tickets.A.held_by}`, '0 M');  qm('add', 'M');
  t('admitting an archived ticket again starts it over', read(f).tickets.M?.state, 'queued');
  t('queue.mjs saves one version higher each time, and a refused command saves nothing', read(f).version, versionOf(q) + 2);
}

// A merged ticket still owed its post-merge steps keeps its batch from idling, so the pass that adds
// them still runs; once they are added, or for a PR that closed unmerged, the batch idles.
{
  const owedTk = (more) => tk('P', { state: 'done', result: { pr: 6 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 6, state: 'MERGED', post_merge: [{ step: 'x' }] }, ...more });
  const idle = (t) => batchIdle({ tickets: { P: t } }, () => 'MERGED');
  t('DS-785 a batch whose merged ticket is owed its post-merge steps is not idle; once read, never merged, or requeued and parked (no pass reads it), it is',
    `${idle(owedTk({}))} ${idle(owedTk({ post_merge_read: 6 }))} ${idle(owedTk({ merged_at: null }))} ${idle(owedTk({ state: 'parked' }))}`, 'false true true true');
  // DS-796: done on another repo's PR (needs-you's elsewhereDone): the pass keeps no state for this
  // repo's PR of that number, so the ticket's own merged status settles it; an open one of its own does not.
  const elsewhere = tk('P', { state: 'done', result: { pr: 7 }, merged_at: '2026-11-16T10:00:00.000Z', pr_status: { pr: 7, state: 'MERGED', url: 'https://github.com/other/repo/pull/7' } });
  const unread = (t) => batchIdle({ tickets: { P: t } }, () => null);
  t('DS-796 a batch whose ticket was done on another repo\'s merged PR is idle with no state read for that number; one with its own PR open is not',
    `${unread(elsewhere)} ${unread({ ...elsewhere, pr_status: { pr: 7, state: 'OPEN' } })}`, 'true false');
}

// A batch on a base, or an epic's, counts its finished children: it archives nothing.
{
  const f = fixture({ version: 1, batch: 'E-1', epic: 'E-1', base: 'feat/e', tickets: { M: tk('M', { state: 'done', result: { pr: 1 }, merged_at: 'x' }), A: tk('A') } });
  const w = queueWriter(f);
  w.apply(['set', 'A', 'stage=1/9']); w.flush({ archive: true });
  t('an epic batch archives nothing', `${'M' in read(f).tickets} ${existsSync(archivePath(f))}`, 'true false');
}

// AC9: a queue with no version number, from an older desk, is read as 0 and written with one.
{
  const f = fixture({ batch: 'b', tickets: { A: tk('A') } });
  t('AC9 no version reads as 0', versionOf(read(f)), 0);
  const w = queueWriter(f);
  w.apply(['set', 'A', 'stage=1/9']);
  t('AC9 the pass writes it as version 1', w.flush().version, 1);
  const g = fixture({ batch: 'b', tickets: { A: tk('A') } });
  spawnSync(process.execPath, [join(B, 'queue.mjs'), 'set', 'A', 'lane=B'], { env: { ...process.env, DESK_QUEUE: g } });
  t('AC9 queue.mjs writes it as version 1', read(g).version, 1);
}

// The pass's clear of a login-trust pin (pass/shared.mjs trustPinClearHolds), with another
// writer's change between the pass's read and its write. Only an untouched trust pin is cleared, and
// the flush names the ones it left.
{
  const { applySet } = await import('../desk/bin/queue-writer.mjs');
  const { trustPinClearHolds, trustPinned } = await import('../desk/bin/pass/shared.mjs');
  const R = 'login-trust:default';
  const pin = (key) => tk(key, { location: 'local', pinned: R });
  const f = fixture({ version: 1, batch: 'b', tickets: { A: pin('A'), B: pin('B'), C: pin('C'), D: pin('D') } });
  const w = queueWriter(f);
  for (const k of ['A', 'B', 'C', 'D']) w.apply(['set', k, 'location=auto', 'pinned=null'], { when: trustPinClearHolds(R) });
  // Meanwhile, as queue.mjs writes them: B re-pinned by hand with no reason, C with another reason, D started.
  other(f, (q) => {
    applySet(q.tickets.B, ['location=local']);
    applySet(q.tickets.C, ['location=local', 'pinned=render']);
    applySet(q.tickets.D, ['state=running', 'session_id=s-d']);
  });
  const r = w.flush();
  const q = read(f);
  t('issue-1840 an untouched trust pin is cleared', [q.tickets.A.location, q.tickets.A.pinned].join('|'), '|');
  t('issue-1840 the flush names every clear it left', r.skipped.join(' '), 'B C D');
  t('issue-1840 a no-reason re-pin made meanwhile stands', `${q.tickets.B.location}|${'pinned' in q.tickets.B}`, 'local|false');
  t('issue-1840 a pin with another reason made meanwhile stands', `${q.tickets.C.location}|${q.tickets.C.pinned}`, 'local|render');
  t('issue-1840 a ticket started meanwhile keeps its pin', `${q.tickets.D.location}|${q.tickets.D.pinned}`, `local|${R}`);
  t('issue-1840 a ticket with a start placement is not a trust pin to clear', trustPinned(tk('E', { location: 'local', pinned: R, start_place: { where: 'local' } }), R), false);
  t('issue-1840 no reason, no trust pin', trustPinned(tk('F', { location: 'local' }), R), false);
}

// DS-1161: a parked ticket's file-claim release (pass/parks.mjs claimReleaseStands) is checked again under
// the lock, where the ticket already holds the release, and a `queue.mjs hold` landing meanwhile wins.
{
  const { claimReleaseStands } = await import('../desk/bin/pass/parks.mjs');
  const P = tk('P', { state: 'parked', park: { question: 'which colour?' } });
  const C = tk('C', { state: 'parked', park: { question: 'held: blocked by P|A' }, held_by: 'P|A', overlap_held: 'P' });
  const release = ['set', 'C', 'held_by=A', 'freed_from=P'];
  const plain = fixture({ version: 1, batch: 'b', tickets: { P, C, A: tk('A', { state: 'running' }) } });
  const w = queueWriter(plain);
  w.apply(release, { when: claimReleaseStands(['P'], ['P'], C.park) });
  const r = w.flush();
  const q = read(plain);
  t('DS-1161 a release with nothing written meanwhile is kept under the lock', `${q.tickets.C.held_by}|${q.tickets.C.freed_from}|${r.skipped.length}`, 'A|P|0');
  const raced = fixture({ version: 1, batch: 'b', tickets: { P, C, A: tk('A', { state: 'running' }) } });
  const w2 = queueWriter(raced);
  w2.apply(release, { when: claimReleaseStands(['P'], ['P'], C.park) });
  other(raced, (x) => { x.tickets.C.overlap_held = null; });
  const r2 = w2.flush();
  const q2 = read(raced);
  t('DS-1161 a person\'s hold landing before the flush keeps its blocker, and nothing names it freed', `${q2.tickets.C.held_by}|${q2.tickets.C.freed_from ?? 'none'}|${r2.skipped.join(',')}`, 'P|A|none|C');
  const resumed = fixture({ version: 1, batch: 'b', tickets: { P, C, A: tk('A', { state: 'running' }) } });
  const w3 = queueWriter(resumed);
  w3.apply(release, { when: claimReleaseStands(['P'], ['P'], C.park) });
  other(resumed, (x) => { x.tickets.P.state = 'running'; x.tickets.P.park = null; });
  t('DS-1161 nor is one kept when the parked ticket resumes before the flush', w3.flush().skipped.join(','), 'C');
  // Held behind P alone, the release frees C (state=triaged park=null). A `queue.mjs hold C Z` landing
  // before the flush leaves P in overlap_held but writes held_by=P|Z and a new park: the release is undone.
  const heldPark = { question: 'held by orchestrator: blocked by P — starts once their PRs merge', kind: 'hold' };
  const C1 = tk('C', { state: 'parked', park: heldPark, held_by: 'P', overlap_held: 'P' });
  const free = ['set', 'C', 'held_by=null', 'freed_from=P'];
  const alone = fixture({ version: 1, batch: 'b', tickets: { P, C: C1 } });
  const w4 = queueWriter(alone);
  w4.apply(free, { when: claimReleaseStands(['P'], ['P'], heldPark) });
  const r4 = w4.flush();
  const q4 = read(alone);
  t('DS-1161 a release that frees its ticket is kept under the lock', `${q4.tickets.C.state}|${q4.tickets.C.held_by ?? 'none'}|${q4.tickets.C.park ?? 'none'}|${r4.skipped.length}`, 'triaged|none|none|0');
  const heldZ = fixture({ version: 1, batch: 'b', tickets: { P, C: C1, Z: tk('Z', { state: 'running' }) } });
  const w5 = queueWriter(heldZ);
  w5.apply(free, { when: claimReleaseStands(['P'], ['P'], heldPark) });
  other(heldZ, (x) => { x.tickets.C.held_by = 'P|Z'; x.tickets.C.park = { question: 'held by orchestrator: blocked by P, Z — starts once their PRs merge', kind: 'hold' }; });
  const r5 = w5.flush();
  const q5 = read(heldZ);
  t('DS-1161 a person\'s hold naming another blocker before the flush keeps the ticket held', `${q5.tickets.C.state}|${q5.tickets.C.held_by}|${q5.tickets.C.park?.question}|${q5.tickets.C.freed_from ?? 'none'}|${r5.skipped.join(',')}`,
    'parked|P|Z|held by orchestrator: blocked by P, Z — starts once their PRs merge|none|C');
  // A `queue.mjs set C held_by=P|Z` landing before the flush changes held_by alone (applySet frees
  // nothing while a blocker is left), so park and overlap_held read as before: the guard reads held_by.
  const heldGuard = () => claimReleaseStands(['P'], ['P'], heldPark, { read: 'P', wrote: '' });
  const keptAlone = fixture({ version: 1, batch: 'b', tickets: { P, C: C1 } });
  const w6 = queueWriter(keptAlone);
  w6.apply(free, { when: heldGuard() });
  const r6 = w6.flush();
  t('DS-1161 a release guarded on held_by is kept with nothing written meanwhile', `${read(keptAlone).tickets.C.state}|${r6.skipped.length}`, 'triaged|0');
  const setZ = fixture({ version: 1, batch: 'b', tickets: { P, C: C1, Z: tk('Z', { state: 'running' }) } });
  const w7 = queueWriter(setZ);
  w7.apply(free, { when: heldGuard() });
  other(setZ, (x) => { x.tickets.C.held_by = 'P|Z'; });
  const r7 = w7.flush();
  const q7 = read(setZ);
  t('DS-1161 a person\'s set held_by=P|Z before the flush keeps the ticket parked behind Z', `${q7.tickets.C.state}|${q7.tickets.C.held_by}|${q7.tickets.C.park?.question}|${q7.tickets.C.freed_from ?? 'none'}|${r7.skipped.join(',')}`,
    `parked|P|Z|${heldPark.question}|none|C`);
}

// DS-1868: a pass that records a promotion or epic merge wakes the supervisor for each ticket another batch
// holds behind the epic or behind a child that merge carried, and only then.
{
  const { existsSync: there, readdirSync } = await import('node:fs');
  // The scratch repo has no origin, so its slug is the local one desk gives it.
  const { batchPaths, repoSlug } = await import('../desk/bin/desk-env.mjs');
  const { queue: waits, state: repoState } = batchPaths(repoSlug());
  const exits = join(repoState, 'exits');
  mkdirSync(repoState, { recursive: true });
  const woken = () => { const got = there(exits) ? readdirSync(exits).map((f) => f.split('.')[0]).sort().join(' ') : ''; rmSync(exits, { recursive: true, force: true }); return got; };
  const behind = (key, by) => tk(key, { state: 'parked', held_by: by, held_outside: by, park: { kind: 'hold', question: `held by orchestrator: blocked by ${by}` } });
  mkdirSync(dirname(waits), { recursive: true });
  write(waits, { version: 1, batch: 's', tickets: Object.fromEntries([['W1', 'C1'], ['W2', 'C2'], ['W3', 'C3'], ['W4', 'C4'], ['W5', 'C5'], ['WE', 'EP']].map(([k, by]) => [k, behind(k, by)])) });
  const done = (key, merged_at, more = {}) => tk(key, { state: 'done', result: { pr: 1 }, merged_at, ...more });
  // C1 merged before slice 1, C2 between the slices, C3 after both; C4 was reworked: slice 1 carried its
  // first merge and slice 2 its second. C5 is archived, and slice 2 carried it.
  const f = fixture({ version: 1, batch: 'EP', epic: 'EP', feature: true, base: 'feat/ep', promotion: { pr: 90, slice: 1 }, tickets: {
    C1: done('C1', '2026-12-20T09:00:00Z'), C2: done('C2', '2026-12-20T11:00:00Z'), C3: done('C3', '2026-12-20T13:00:00Z'),
    C4: done('C4', '2026-12-20T09:00:00Z', { merge: { pr: 4, at: '2026-12-20T11:00:00Z' } }) } });
  write(archivePath(f), { tickets: { C5: done('C5', '2026-12-20T11:30:00Z') } });
  const w = queueWriter(f);
  w.apply(['set', 'C1', 'stage=9/9']); w.flush();
  t('DS-1868 a write that records no merge wakes nothing', woken(), '');
  const one = { pr: 90, slice: 1, merged_at: '2026-12-20T10:00:00Z' };
  // As the pass records a slice's merge: with the next slice's PR (promotion-pr.mjs opening).
  w.apply(['set-batch', `promotion=${JSON.stringify({ slice: 2, since: one.merged_at, merged: [one], pr: 91 })}`]);
  t('DS-1868 nothing is woken before the pass writes the merge', woken(), '');
  w.flush();
  t('DS-1868 slice 1 wakes what waits on the epic and on the child it carried', woken(), 'W1 WE');
  const two = { pr: 91, slice: 2, merged_at: '2026-12-20T12:00:00Z' };
  w.apply(['set-batch', `promotion.merged=${JSON.stringify([one, two])}`]); w.flush();
  t('DS-1868 the last slice wakes only what it carried, a reworked child and an archived one included', woken(), 'W2 W4 W5 WE');
  w.apply(['set-batch', 'promotion.ledger=abc']); w.flush();
  t('DS-1868 a later write to the same record wakes nothing again', woken(), '');
  // An epic batch's PR, as readEpicPr records it, then carried onto the next epic PR's record.
  const e = fixture({ version: 1, batch: 'EP', epic: 'EP', base: 'feat/ep', promotion: { pr: 95 }, tickets: { C3: done('C3', '2026-12-20T13:00:00Z') } });
  const we = queueWriter(e);
  we.apply(['set-batch', 'promotion.merged_at=2026-12-20T14:00:00Z', `promotion.merge_commit=${'a'.repeat(40)}`]); we.flush();
  t('DS-1868 an epic PR\'s merge wakes what waits on the epic and on its child', woken(), 'W3 WE');
  we.apply(['set-batch', `promotion=${JSON.stringify({ pr: 96, merged: [{ pr: 95, merged_at: '2026-12-20T14:00:00Z' }] })}`]); we.flush();
  t('DS-1868 the same merge carried to the next epic PR\'s record wakes nothing', woken(), '');
}

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
