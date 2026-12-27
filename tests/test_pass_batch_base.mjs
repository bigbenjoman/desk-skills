// suite: pass phase: the batch base sync and its baseline checks (the decisions, run through the generator runner)
// layer: L1
// covers: desk/bin/pass/batch-base.mjs desk/bin/pass/sync-hold.mjs desk/bin/pass/sync-hold-run.mjs
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideBaseSync, decideBaseline } from '../desk/bin/pass/batch-base.mjs';
import { registryView } from '../desk/bin/pass/shared.mjs';
import { endpointLimitLine } from '../desk/bin/usage-limit.mjs';
import { SYNC_HOLD_MS, prAtHead } from '../desk/bin/pass/sync-hold.mjs';
import { syncHoldReads } from '../desk/bin/pass/sync-hold-run.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const SRC = 'c'.repeat(40);
const WT = '/wt/feat-x';
const PUSH = { perm: 'yes', key: 'batch-base-push', ok: true };
const snap = (queue = {}, fields = {}) => ({
  queue: { tickets: {}, ...queue }, base: 'feat/x', source: 'main', willSpawn: true, epicOpen: false, sliceBad: null,
  behindMax: 20, gateBusy: false, resumeHeld: null, registry: registryView({ live: [] }), fixKey: 'BASE-feat-x', fixRoom: true,
  noFixRoom: 'memory: 2.0G available, under the 6G spawn gate', conflictPerm: 'yes', push: PUSH, passBy: 'session',
  passAt: '2026-11-18T12:00:00.000Z', usageHold: null, repoLogin: { dir: '/login' }, baselineOn: false, dry: false, now: NOW, ...fields,
});

// The runner with stub handlers: each read answers from `answers` (a value, or a function of the
// action), else from what a pass on a current base reads.
const READS = {
  behind: 3, worktree: { ok: true, path: WT, made: false }, sync: { ok: true, merged: 3 }, 'origin-sha': (a) => (a.branch === 'main' ? SRC : HEAD),
  'note-conflict': null, 'fix-log': { raw: Buffer.alloc(0), text: '', recent: false, bytes: 0 }, 'end-try': null, 'fix-login': { dir: '/login' }, lifted: false,
  landed: false, 'login-limit': null, 'merges-clean': null, 'head-pushed': null, 'must-be-current': null,
};
const WRITES = ['catch-up', 'report', 'base-line', 'set-batch', 'kill', 'usage-hold', 'usage-stop', 'drop-ref', 'fetch', 'synced', 'baseline', 'stop-row', 'taken'];
function drive(decide, s, answers = {}, reads = READS, writes = WRITES) {
  const handlers = Object.fromEntries([...Object.keys(reads), ...writes].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : reads[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'batch base', snapshot: () => s, decide, handlers, report });
  if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
  return actions;
}
const sync = (s, answers) => drive(decideBaseSync, s, answers);
const types = (as) => as.map((a) => a.type);
const lines = (as, type = 'base-line') => as.filter((a) => a.type === type).map((a) => a.line);
const waiting = (as) => as.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => a.line);
const state = (as) => as.find((a) => a.type === 'synced')?.state ?? 'no synced action';
const batchWrites = (as) => as.filter((a) => a.type === 'set-batch').flatMap((a) => a.fields);
const fixWrites = (as) => batchWrites(as).filter((w) => w.startsWith('base_fix='));
const written = (as, field) => { const w = batchWrites(as).find((x) => x.startsWith(`${field}=`)); return w === undefined ? undefined : JSON.parse(w.slice(field.length + 1)); };

// AC1: in feature mode, a sync that could not run is named, and holds this pass's spawns.
{
  const as = sync(snap({ feature: true }), { sync: { ok: false, reason: 'push', why: 'the push to feat/x was refused' } });
  t('AC1 a feature batch whose sync could not run gets a line naming the failure', j(waiting(as)),
    j(['base sync: the push to feat/x was refused — feature mode, so nothing spawns this pass']));
  t('AC1 and holds this pass\'s spawns', state(as).baseHold, true);
  t('the failure is what the parks waiting on the base are told', state(as).baseNotSynced, 'the push to feat/x was refused');
  t('feature mode holds even a base that is not behind', state(sync(snap({ feature: true }), { behind: 0, sync: { ok: false, why: 'x' } })).baseHold, true);
  const noWt = sync(snap({ feature: true }), { worktree: { ok: false, why: 'git worktree add failed' } });
  t('a base worktree that could not be made is a sync that could not run', j([waiting(noWt), state(noWt).baseHold, state(noWt).baseWt, state(noWt).baseWtWhy]),
    j([['base sync: git worktree add failed — feature mode, so nothing spawns this pass'], true, null, 'git worktree add failed']));
  t('and it runs no sync', types(noWt).includes('sync'), false);
}

// AC2: outside feature mode, the same sync is named and spawning carries on.
{
  const as = sync(snap(), { sync: { ok: false, reason: 'push', why: 'the push to feat/x was refused' } });
  t('AC2 a batch not in feature mode whose sync could not run gets the line', j(waiting(as)),
    j(['base sync: the push to feat/x was refused — spawning carries on from the base as it stands (feat/x is 3 commit(s) behind main, within the 20 it may lag)']));
  t('AC2 and does not hold spawns', j([state(as).baseHold, state(as).baseLag]), '[false,null]');
  const far = sync(snap(), { behind: 21, sync: { ok: false, why: 'refused' } });
  t('past the lag it may have, it holds them, and says why', j([waiting(far), state(far).baseHold, state(far).baseLag]),
    j([['base sync: refused — feat/x is 21 commit(s) behind main, more than the 20 it may lag and still spawn, so nothing spawns this pass'], true, 'feat/x is 21 commit(s) behind main, more than the 20 it may lag']));
  const unread = sync(snap(), { behind: null, sync: { ok: false, why: 'refused' } });
  t('a lag that could not be read holds nothing, and says it was not read', j([waiting(unread), state(unread).baseHold]),
    j([['base sync: refused — spawning carries on from the base as it stands (how far feat/x is behind main could not be read)'], false]));
}

// DS-808 AC4: a refused push that holds every spawn is recorded for needs-you, and cleared once it does not.
{
  const refused = { ok: false, reason: 'push', why: 'the push to feat/x was refused: ! [remote rejected] feat/x -> feat/x (protected branch hook declined)' };
  const CMD = `git -C ${WT} fetch -q origin && git -C ${WT} merge --no-edit origin/main && git -C ${WT} push origin HEAD:refs/heads/feat/x || git -C ${WT} reset -q --hard origin/feat/x`;
  const stuck = { base: 'feat/x', source: 'main', behind: 61, frozen: 4, why: refused.why, path: WT, cmd: CMD };
  const far = sync(snap({}, { frozen: 4 }), { behind: 61, sync: refused });
  t('DS-808 AC4 past the lag, a refused push records the frozen base for needs-you', j(batchWrites(far)), j([`base_sync_stuck=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', ...stuck })}`]));
  t('DS-808 a later pass with the same refusal writes nothing', batchWrites(sync(snap({ base_sync_stuck: { since: 'x', ...stuck } }, { frozen: 4 }), { behind: 61, sync: refused })).length, 0);
  t('DS-808 one that changed keeps when it began', JSON.parse(batchWrites(sync(snap({ base_sync_stuck: { since: 'x', ...stuck } }, { frozen: 5 }), { behind: 61, sync: refused }))[0].slice('base_sync_stuck='.length)).since, 'x');
  t('DS-808 within the lag it records nothing', batchWrites(sync(snap({}, { frozen: 4 }), { sync: refused })).length, 0);
  // A sync that could not fetch the base is recorded too, with no push command.
  const noBase = { ok: false, reason: 'error', why: "could not fetch feat/x and main from origin: fatal: couldn't find remote ref refs/heads/feat/x" };
  const lost = { base: 'feat/x', source: 'main', behind: null, frozen: 2, why: noBase.why, path: WT };
  t('DS-965 AC1 a feature batch whose base is gone from origin records it for needs-you', j(batchWrites(sync(snap({ feature: true }, { frozen: 2 }), { behind: null, sync: noBase }))),
    j([`base_sync_stuck=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', ...lost })}`]));
  t('DS-965 AC1 so does one past the lag', JSON.parse(batchWrites(sync(snap({}, { frozen: 4 }), { behind: 61, sync: noBase }))[0].slice('base_sync_stuck='.length)).why, noBase.why);
  t('DS-965 AC2 the record is cleared once the base syncs', j(batchWrites(sync(snap({ feature: true, base_sync_stuck: { since: 'x', ...lost } })))), j(['base_sync_stuck=null']));
  t('DS-965 AC3 a fetch failure within the lag records nothing', batchWrites(sync(snap({}, { frozen: 4 }), { sync: noBase })).length, 0);
  const unmerged = { ok: false, reason: 'missing', last: HEAD, why: 'feat/x is missing on origin, and its last known head aaaaaaaaaaaa is not in main, so it was not recreated: push that commit back to feat/x on origin, or end the batch' };
  t('DS-965 AC1 a base missing on origin and not merged holds every spawn, so it is recorded with no command',
    j(batchWrites(sync(snap({}, { frozen: 2 }), { behind: null, sync: unmerged }))),
    j([`base_sync_stuck=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', ...lost, why: unmerged.why })}`]));
  const noWt = { ok: false, path: WT, why: "could not fetch feat/x from origin: fatal: couldn't find remote ref refs/heads/feat/x" };
  t('DS-965 AC1 a base worktree that could not be made, its base gone from origin, is recorded with no command',
    j(batchWrites(sync(snap({ feature: true }, { frozen: 2 }), { behind: null, worktree: noWt }))),
    j([`base_sync_stuck=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', ...lost, why: noWt.why })}`]));
  t('DS-965 AC3 one within the lag records nothing', batchWrites(sync(snap({}, { frozen: 2 }), { worktree: noWt })).length, 0);
  const notGranted = sync(snap({}, { frozen: 2, push: { perm: 'no', key: 'batch-base-push', ok: false } }), { behind: null, sync: { ok: false, reason: 'permission', merged: 0, recreate: { last: HEAD, at: SRC } } });
  t('DS-965 AC1 a merged-and-deleted base whose push back is not granted is recorded with no command',
    JSON.parse(batchWrites(notGranted)[0].slice('base_sync_stuck='.length)).why,
    'feat/x is missing on origin, and its last known head aaaaaaaaaaaa is in main (merged, then deleted), and config §3 batch-base-push is "no", so it was not recreated at main\'s head cccccccccccc');
  t('DS-965 and one asked for in needs-you as the base-push item is not recorded twice',
    batchWrites(sync(snap({}, { frozen: 2, passBy: 'supervisor', push: { perm: 'ask', key: 'batch-base-push', ok: false } }), { behind: null, sync: { ok: false, reason: 'permission', merged: 0, recreate: { last: HEAD, at: SRC } } })).some((w) => w.startsWith('base_sync_stuck=')), false);
  t('DS-808 the record is cleared once the base syncs', j(batchWrites(sync(snap({ base_sync_stuck: { since: 'x', ...stuck } })))), j(['base_sync_stuck=null']));
  t('DS-808 a dry run writes nothing', batchWrites(sync(snap({}, { frozen: 4, dry: true }), { behind: 61, sync: refused })).length, 0);
  const made = sync(snap(), { worktree: { ok: true, path: WT, made: true, env: { copied: ['.env'], missing: ['apps/web/.env'] } } });
  t('DS-808 AC1 a made base worktree says which env files it was given', lines(made)[0],
    `base worktree for feat/x made at ${WT}; §4 Env files copied in (.env), with every §4 Database URL variable blanked; §4 Env files not copied (apps/web/.env): not in the primary checkout, or not ignored by git`);
  t('DS-808 one made earlier says only what it was given now', lines(sync(snap(), { worktree: { ok: true, path: WT, made: false, env: { copied: ['.env'], missing: ['x'] } } }))[0],
    `base worktree for feat/x at ${WT}: §4 Env files copied in (.env), with every §4 Database URL variable blanked`);
  t('DS-808 and nothing when it lacked none', lines(sync(snap(), { worktree: { ok: true, path: WT, made: false, env: { copied: [], missing: ['x'] } } }))[0], 'base sync: merged 3 commit(s) from main into feat/x and pushed');
}

// When the base syncs, and what a sync that lands says.
{
  const as = sync(snap());
  t('a pass that will spawn syncs: lag, worktree, sync, then what it settled', j(types(as)), j(['behind', 'worktree', 'sync', 'taken', 'base-line', 'synced']));
  t('DS-1158 the merge it pushed is offered to Taken for you under the base-push class', j(as.filter((a) => a.type === 'taken').map((a) => [a.class, a.what])),
    j([['base-push', 'merged 3 commit(s) from main into feat/x and pushed it']]));
  t('a sync that merged says so', lines(as)[0], 'base sync: merged 3 commit(s) from main into feat/x and pushed');
  t('the base worktree is kept for the rest of the pass', state(as).baseWt, WT);
  t('nothing to spawn and a current base syncs nothing', types(sync(snap({}, { willSpawn: false }), { behind: 0 })).includes('sync'), false);
  t('a base behind syncs with nothing to spawn', types(sync(snap({}, { willSpawn: false }))).includes('sync'), true);
  t('so does an open epic PR', types(sync(snap({}, { willSpawn: false, epicOpen: true }), { behind: 0 })).includes('sync'), true);
  const stale = { key: 'T-1', state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', behind: { tests: true } } };
  const ci = sync(snap({ tickets: { 'T-1': stale } }, { willSpawn: false }), { behind: 0 });
  t('so does a child PR whose CI waits on the base', types(ci).includes('sync'), true);
  t('and the sync line says it reopens it', lines(ci)[0], 'base sync: merged 3 commit(s) from main into feat/x and pushed; PR #7 is reopened so CI runs');
  t('a made base worktree is said first', lines(sync(snap(), { worktree: { ok: true, path: WT, made: true } }))[0], `base worktree for feat/x made at ${WT}`);
  t('a base already current says so', lines(sync(snap(), { sync: { ok: true, merged: 0 } }))[0], 'base sync: feat/x already has everything on main');
  t('a dry run says what it would merge', lines(sync(snap({}, { dry: true }), { sync: { ok: true, dry: true, merged: 2 } }))[0],
    'base sync (dry run): would merge 2 commit(s) from main into feat/x; nothing pushed');
  const gate = sync(snap({}, { gateBusy: true }));
  t('a running base gate skips the sync, and spawning carries on', j([types(gate).includes('sync'), lines(gate), state(gate).baseHold]),
    j([false, [`base sync: skipped while the base gate runs in ${WT}; spawning carries on from feat/x as it stands`], false]));
  t('an unreadable slice size is said in feature mode only', j([waiting(sync(snap({ feature: true }, { sliceBad: 'slice bad' }))), waiting(sync(snap({}, { sliceBad: 'slice bad' })))]), '[["slice bad"],[]]');
}

// DS-1357: a base that is only behind main syncs at most once per sync interval.
{
  const H = 3_600_000;
  const EVERY = 4 * H;
  const ago = (ms) => new Date(NOW - ms).toISOString();
  // Behind by 1, synced an hour ago, nothing to spawn and nothing else that needs it.
  const idle = (queue = {}, fields = {}) => snap({ base_synced_at: ago(H), ...queue }, { willSpawn: false, syncEvery: EVERY, ...fields });
  const deferred = sync(idle(), { behind: 1 });
  t('DS-1357 AC1 a base 1 behind, synced under 4 hours ago, with nothing that needs it, is not synced', types(deferred).includes('sync'), false);
  t('DS-1357 AC1 and its base line says the sync is deferred and when it next syncs', lines(deferred)[0],
    'base sync: deferred, feat/x is 1 commit(s) behind main and was last synced 1h00m ago; it next syncs at 2026-11-18 15:00 UTC, or sooner if a spawn, the base gate, a promotion, a child PR\'s CI or more than 20 commit(s) of lag needs it');
  t('DS-1357 AC1 and it writes nothing and holds nothing', j([batchWrites(deferred), state(deferred).baseHold, state(deferred).baseNotSynced]), '[[],false,null]');
  t('DS-1357 a current base says nothing of a deferral', lines(sync(idle(), { behind: 0 })).length, 0);
  t('DS-1357 AC2 synced more than 4 hours ago, it syncs', types(sync(idle({ base_synced_at: ago(EVERY + 1) }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC2 and at 4 hours to the minute', types(sync(idle({ base_synced_at: ago(EVERY) }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 a base never recorded as synced syncs', types(sync(idle({ base_synced_at: undefined }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC3 more behind than it may lag, it syncs', types(sync(idle(), { behind: 21 })).includes('sync'), true);
  t('DS-1357 AC3 and at the lag it may have, it waits', types(sync(idle(), { behind: 20 })).includes('sync'), false);
  t('DS-1357 AC4 a promotion or epic PR this pass opens is opened from a synced base', types(sync(idle({}, { promotionDue: true }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC4 a pass that will spawn syncs', types(sync(idle({}, { willSpawn: true }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC5 a conflict fix recorded and not running syncs', types(sync(idle({ base_fix: { tries: [], running: null, start: '2026-11-18T10:00:00.000Z' } }), { behind: 1 })).includes('sync'), true);
  const ended = { tries: [{ try: 1, head: 'h', files: ['src/a.ts'], outcome: 'ended with no marker' }], running: null, port: null };
  t('DS-1357 AC5 so does one whose try ended without pushing, so the conflict is met again', types(sync(idle({ base_fix: ended }), { behind: 1 })).includes('sync'), true);
  const working = { tries: [{ try: 1, head: 'h', files: ['src/a.ts'] }], running: 'sid-fix', port: 3299, log_bytes: 0, idle_passes: 0 };
  const held = sync(idle({ base_fix: working }, { registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }), { behind: 1 });
  t('DS-1357 AC5 and one whose try runs is still shown resolving it, never deferred', j([lines(held).some((l) => l.startsWith('base sync: deferred')), written(held, 'base_sync_failing')?.state]), '[false,"running"]');
  for (const k of ['base_sync_stuck', 'base_sync_failing', 'base_slot_wait', 'base_push_ask']) {
    const was = sync(idle({ [k]: { since: 'x', base: 'feat/x', source: 'main', why: 'w' } }), { behind: 1 });
    t(`DS-1357 a base whose last sync did not land (${k}) is tried again, never deferred`, j([types(was).includes('sync'), lines(was).some((l) => l.startsWith('base sync: deferred'))]), '[true,false]');
  }
  t('DS-1357 an epic PR review try on record alone does not hurry the sync', types(sync(idle({ base_fix: { tries: [{ kind: 'review', try: 1 }], running: null, port: null } }), { behind: 1 })).includes('sync'), false);
  const stale = { key: 'T-1', state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', behind: { tests: true } } };
  t('DS-1357 AC6 an open child PR whose CI waits on the base syncs', types(sync(idle({ tickets: { 'T-1': stale } }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC6 so does an open epic PR', types(sync(idle({}, { epicOpen: true }), { behind: 1 })).includes('sync'), true);
  t('DS-1357 AC7 an interval of 0 syncs a base behind on every pass', types(sync(idle({}, { syncEvery: 0 }), { behind: 1 })).includes('sync'), true);
  // A plain string, which set-batch keeps as it is.
  const syncedAt = (as) => batchWrites(as).find((w) => w.startsWith('base_synced_at='))?.slice('base_synced_at='.length);
  const synced = sync(idle({ base_synced_at: ago(EVERY + 1) }), { behind: 1, sync: { ok: true, merged: 1 } });
  t('DS-1357 a sync that lands records when', syncedAt(synced), new Date(NOW).toISOString());
  t('DS-1357 so does one that finds the base current', syncedAt(sync(idle({}, { willSpawn: true }), { behind: 0, sync: { ok: true, merged: 0 } })), new Date(NOW).toISOString());
  t('DS-1357 a sync that fails records nothing', syncedAt(sync(idle({}, { willSpawn: true }), { sync: { ok: false, reason: 'push', why: 'refused' } })), undefined);
  t('DS-1357 nor does a dry run', syncedAt(sync(idle({}, { willSpawn: true, dry: true }), { sync: { ok: true, dry: true, merged: 1 } })), undefined);
  t('DS-1357 with an interval of 0 nothing reads it, so nothing records it', syncedAt(sync(idle({}, { willSpawn: true, syncEvery: 0 }))), undefined);
}

// A conflict the sync meets.
{
  const conflict = { ok: false, reason: 'conflict', files: ['src/a.ts'] };
  const as = sync(snap(), { sync: conflict });
  t('its files go on the conflict record, with origin\'s heads read in order', j(as.filter((a) => ['origin-sha', 'note-conflict'].includes(a.type))), j([
    { type: 'origin-sha', branch: 'feat/x' }, { type: 'origin-sha', branch: 'main' },
    { type: 'note-conflict', what: 'the base feat/x', entry: { files: ['src/a.ts'], ticket: 'BASE-feat-x', pr: null, head: HEAD, source: SRC } },
    { type: 'origin-sha', branch: 'feat/x' }, { type: 'origin-sha', branch: 'main' },
  ]));
  t('a fix worker takes it this pass', j(state(as).baseFix), j({ wt: WT, fix: { try: 1, of: 2, head: HEAD, source: SRC, files: ['src/a.ts'] } }));
  t('and the line says so', lines(as).at(-1), `base sync: merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Conflict fix try 1 of 2 starts this pass in ${WT} — spawning carries on from the base as it stands (feat/x is 3 commit(s) behind main, within the 20 it may lag)`);
  t('the base gate is told a worker has it', j(state(as).gateConflict), j({ worker: true, line: `merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Conflict fix try 1 of 2 starts this pass in ${WT}`, said: false }));
  t('a record that could not be written is said', lines(sync(snap(), { sync: conflict, 'note-conflict': 'conflicts: not recorded' }))[0], 'conflicts: not recorded');
  const room = sync(snap({}, { fixRoom: false }), { sync: conflict });
  t('with no room for a worker, the try waits, saying why', j([lines(room).at(-1).includes('Conflict fix try 1 of 2 starts once a worker may (none may this pass: memory: 2.0G available, under the 6G spawn gate)'), state(room).baseFix]), '[true,null]');
  const person = sync(snap({ feature: true }, { conflictPerm: 'ask' }), { sync: conflict });
  t('one no worker may take goes to the person, and holds a feature batch', j([waiting(person), state(person).baseHold]), j([[
    `base sync: merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Config §3 pr-conflict-unreviewed is "ask", so no worker resolves it: resolve it by hand in ${WT} and push — feature mode, so nothing spawns this pass`], true]));
  t('and the base gate is told it was said', j(state(person).gateConflict), j({ worker: false, line: `merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Config §3 pr-conflict-unreviewed is "ask", so no worker resolves it: resolve it by hand in ${WT} and push`, said: true }));
  const check = sync(snap(), { sync: { ok: false, reason: 'check', check: { command: 'make check', output: 'a\nb' } } });
  t('a merged-tree check that fails is a merged-tree fix, with no conflict record', j([types(check).includes('note-conflict'), lines(check).at(-1).startsWith('base sync: merging main into feat/x fails §4 Merged-tree check (make check), nothing pushed. Its output: a / b. Merged-tree fix try 1 of 2 starts this pass')]), '[false,true]');
}

// DS-1034: a conflict fix try that waits for room is recorded on base_fix.start, pass by pass, and a
// sync that lands drops it.
{
  const conflict = { ok: false, reason: 'conflict', files: ['src/a.ts'] };
  const why = 'repo workers: 1 of the §3b cap of 1 running';
  const first = sync(snap({}, { fixRoom: false, noFixRoom: why }), { sync: conflict });
  const start1 = { try: 1, files: ['src/a.ts'], since: '2026-11-18T12:00:00.000Z', passes: 1, failed: 0, why };
  t('DS-1034 AC3 a try with no room is kept as a start, with why', j(fixWrites(first)), j([`base_fix=${j({ tries: [], running: null, port: null, start: start1 })}`]));
  const again = sync(snap({ base_fix: { tries: [], running: null, port: null, start: { ...start1, since: 'earlier', passes: 2 } } }, { fixRoom: false, noFixRoom: why }), { sync: conflict });
  t('DS-1034 AC3 each pass it waits adds one, keeping its first time', j(fixWrites(again)), j([`base_fix=${j({ tries: [], running: null, port: null, start: { ...start1, since: 'earlier', passes: 3 } })}`]));
  t('DS-1034 a dry run writes nothing', batchWrites(sync(snap({}, { fixRoom: false, dry: true }), { sync: conflict })).length, 0);
  const landed = sync(snap({ base_fix: { tries: [], running: null, port: null, start: start1 } }));
  t('DS-1034 a sync that lands drops the start', j(batchWrites(landed)), j(['base_fix=null']));
  const byHand = sync(snap({ base_fix: { tries: [], running: null, port: null, start: { ...start1, failed: 3 } } }, { willSpawn: false }), { behind: 0, sync: { ok: true, merged: 0 } });
  t('DS-1034 a start is synced for with nothing else to sync, so a base resolved by hand drops it', j([types(byHand).includes('sync'), batchWrites(byHand)]), j([true, ['base_fix=null']]));
  const gate = { state: 'failed', conflict: ['src/a.ts'], sha: HEAD };
  const atHead = sync(snap({ gate, base_fix: { tries: [], running: null, port: null, start: start1 } }, { fixRoom: false, noFixRoom: why }), { sync: { ok: true, merged: 0 } });
  t('DS-1034 a gate conflict still at the base\'s head keeps its start counting', j(batchWrites(atHead)), j([`base_fix=${j({ tries: [], running: null, port: null, start: { ...start1, passes: 2 } })}`]));
  const checkStart = sync(snap({}, { fixRoom: false, noFixRoom: why }), { sync: { ok: false, reason: 'check', files: [], check: { command: 'make check', output: 'a' } } });
  t('DS-1034 a merged-tree fix\'s start names its check', j(fixWrites(checkStart)), j([`base_fix=${j({ tries: [], running: null, port: null, start: { try: 1, files: [], check: 'make check', head: HEAD, since: start1.since, passes: 1, failed: 0, why } })}`]));
  const failedOut = { tries: [], running: null, port: null, start: { ...start1, passes: 3, failed: 3, why: 'failed its spawn: no seat' } };
  const person = sync(snap({ feature: true, base_fix: failedOut }), { sync: conflict });
  t('DS-1034 AC2 three failed starts are the person\'s, naming the files and why', waiting(person)[0],
    `base sync: merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Its fix worker could not be started in 3 tries; the last: failed its spawn: no seat: resolve it by hand in ${WT} and push — feature mode, so nothing spawns this pass`);
  t('DS-1034 and no worker is started for it', state(person).baseFix, null);
}

// DS-1186: a base sync that conflicts is shown from the first pass, a try whose push landed starts the
// next conflict's tries afresh, and a conflict no try is left for is the person's needs-you item.
{
  const conflict = { ok: false, reason: 'conflict', files: ['src/a.ts'] };
  const first = sync(snap(), { sync: conflict });
  const rec = written(first, 'base_sync_failing');
  t('DS-1186 AC1 a first conflict records the base as not syncing, with the try that is starting', j(rec && { ...rec, why: undefined }),
    j({ since: '2026-11-18T12:00:00.000Z', base: 'feat/x', source: 'main', what: 'conflict fix', try: 1, of: 2, state: 'starting' }));
  t('DS-1186 AC1 its why is the pass\'s own line', rec?.why, `merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Conflict fix try 1 of 2 starts this pass in ${WT}`);
  t('DS-1186 AC1 a later pass that says the same writes nothing', written(sync(snap({ base_sync_failing: { ...rec, since: 'x' } }), { sync: conflict }), 'base_sync_failing'), undefined);
  const running = { tries: [{ try: 1, head: HEAD, source: SRC, files: ['src/a.ts'] }], running: 'sid-fix', port: 3299, log_bytes: 0, idle_passes: 0 };
  const held = sync(snap({ base_fix: running, base_sync_failing: { ...rec, since: 'x' } }, { registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }));
  t('DS-1186 AC1 while the try works it is shown as resolving, keeping when it began', j([written(held, 'base_sync_failing')?.state, written(held, 'base_sync_failing')?.since]), '["running","x"]');
  t('DS-1186 AC1 a dry run writes no record', written(sync(snap({}, { dry: true }), { sync: conflict }), 'base_sync_failing'), undefined);
  t('DS-1186 AC5 the base syncing drops it', j(batchWrites(sync(snap({ base_sync_failing: { ...rec, since: 'x' } })))), j(['base_sync_failing=null']));

  // AC2: a try that pushed and whose source origin's base now holds is ended as landed.
  const done = '{"type":"assistant","message":{"content":[{"type":"text","text":"AUTOPILOT_DONE: pr=none jira=none"}]}}\n';
  const doneLog = { 'fix-log': { raw: Buffer.from(done), text: done, recent: false, bytes: done.length } };
  const liveReg = { registry: registryView({ live: [] }) };
  const endedLanded = { tries: [{ ...running.tries[0], outcome: 'finished: pr=none jira=none', landed: true }], running: null, port: null };
  const landed = sync(snap({ base_fix: running }, liveReg), { ...doneLog, landed: (a) => a.sha === SRC, 'end-try': endedLanded, sync: conflict });
  t('DS-1186 AC2 the landed read asks about the source the try merged', j(landed.find((a) => a.type === 'landed')), j({ type: 'landed', sha: SRC }));
  t('DS-1186 AC2 a try whose push landed is ended as landed', j(landed.find((a) => a.type === 'end-try')?.extra), j({ landed: true }));
  t('DS-1186 AC2 and said', lines(landed)[0].endsWith('; its push landed on feat/x, so the next conflict starts its tries afresh'), true);
  t('DS-1186 AC2 when the default branch moved and it conflicts again, the count starts from zero', j(state(landed).baseFix?.fix && [state(landed).baseFix.fix.try, state(landed).baseFix.fix.of]), '[1,2]');
  const notLanded = sync(snap({ base_fix: running }, liveReg), { ...doneLog, 'end-try': { ...endedLanded, tries: [{ ...endedLanded.tries[0], landed: undefined }] } });
  t('DS-1186 AC2 negative: a try whose push did not land is not ended as landed', j(notLanded.find((a) => a.type === 'end-try')?.extra), j({}));
  t('DS-1186 AC2 negative: a review try asks no landed read', types(sync(snap({ base_fix: { ...running, tries: [{ kind: 'review', try: 1, head: HEAD, pr: 300 }] } }, liveReg), { ...doneLog, 'end-try': endedLanded })).includes('landed'), false);

  // AC4: tries spent and the default branch not moved: the person's item, naming the conflicting files.
  const spent = { tries: [{ try: 1, head: 'b'.repeat(40), source: SRC, outcome: 'parked: x' }, { try: 2, head: HEAD, source: SRC, outcome: 'parked: neither side can be kept' }], running: null, port: null };
  const stuckAs = sync(snap({ feature: true, base_fix: spent }, { frozen: 3 }), { sync: conflict });
  const stuck = written(stuckAs, 'base_sync_stuck');
  t('DS-1186 AC4 tries spent and main not moved: base_sync_stuck is set for the batch', j(stuck && [stuck.base, stuck.source, stuck.frozen, stuck.since]), j(['feat/x', 'main', 3, '2026-11-18T12:00:00.000Z']));
  t('DS-1186 AC4 naming the conflicting files and the tries spent', stuck?.why, `merging main into feat/x conflicts, nothing pushed. Conflicting files: src/a.ts. Still in conflict after 2 fix tries; the last try parked: neither side can be kept: resolve it by hand in ${WT} and push`);
  t('DS-1186 AC4 no try starts, and no worker-held record is left', j([state(stuckAs).baseFix, written(stuckAs, 'base_sync_failing')]), '[null,null]');
  t('DS-1186 AC4 a later pass with the same conflict writes nothing', written(sync(snap({ feature: true, base_fix: spent, base_sync_stuck: { ...stuck, since: 'x' } }, { frozen: 3 }), { sync: conflict }), 'base_sync_stuck'), undefined);
  t('DS-1186 AC4 so does one no worker may take', written(sync(snap({ feature: true }, { conflictPerm: 'ask' }), { sync: conflict }), 'base_sync_stuck')?.why.includes('pr-conflict-unreviewed is "ask"'), true);
  const unheld = written(sync(snap({ base_fix: spent }), { sync: conflict }), 'base_sync_stuck');
  t('DS-1186 AC4 a spent conflict that holds no spawn is still the person\'s, marked as holding none', j(unheld && [unheld.frozen, unheld.holds, unheld.why.includes('Conflicting files: src/a.ts')]), '[0,false,true]');
  const startOut = { tries: [], running: null, port: null, start: { try: 1, files: ['src/a.ts'], since: 'x', passes: 3, failed: 3, why: 'spawn refused: no seat' } };
  t('DS-1186 AC4 negative: a fix worker that could not be started leaves it to the base-fix-start item', written(sync(snap({ feature: true, base_fix: startOut }, { frozen: 3 }), { sync: conflict }), 'base_sync_stuck'), undefined);
  const moved = sync(snap({ feature: true, base_fix: spent }, { frozen: 3 }), { sync: conflict, 'origin-sha': (a) => (a.branch === 'main' ? 'd'.repeat(40) : HEAD) });
  t('DS-1186 AC3 once main moves to a new head, one more try starts', j([state(moved).baseFix?.fix.try, state(moved).baseFix?.fix.of, written(moved, 'base_sync_stuck')]), '[3,3,null]');
  t('DS-1186 AC5 the base syncing drops the item', j(batchWrites(sync(snap({ feature: true, base_sync_stuck: { ...stuck, since: 'x' } })))), j(['base_sync_stuck=null']));
}

// A sync the preview-build slot holds back.
{
  const why = 'the push to feat/x waits on the preview build for acme: held';
  const held = sync(snap(), { sync: { ok: false, reason: 'slot', merged: 3, why } });
  t('a sync waiting for the preview-build slot hands why to the base gate', state(held).baseSlotWait, why);
  t('and one that synced hands it nothing', state(sync(snap(), { sync: { ok: true, merged: 3, pushed: true } })).baseSlotWait, null);
  // DS-1225 AC1: the merge came in clean, so the wait holds no spawn, in feature mode or past the lag.
  for (const [name, s] of [['feature mode', snap({ feature: true })], ['past the lag', snap({}, { behindMax: 2 })]]) {
    const as = sync(s, { sync: { ok: false, reason: 'slot', merged: 3, why } });
    t(`DS-1225 AC1 a clean sync waiting for the slot holds no spawn (${name})`, j([state(as).baseHold, state(as).baseLag]), '[false,null]');
    t(`DS-1225 AC1 and says workers start on the base as it stands (${name})`, lines(as)[0], `base sync: waits for the preview-build slot (${why}); nothing pushed, and a later pass syncs it — spawning carries on from feat/x as it stands (feat/x is 3 commit(s) behind main)`);
  }
  const gone = sync(snap(), { sync: { ok: false, reason: 'slot', merged: 0, why, recreate: { last: HEAD, at: SRC } } });
  t('DS-1225 AC1 negative: a base missing on origin still holds every spawn', state(gone).baseHold, true);
  // DS-1225 AC2: the first wait is recorded; past SLOT_FRONT_MS the sync claims the next free unit.
  t('DS-1225 AC2 the first wait for the slot records when it began', j(written(held, 'base_slot_wait')), j({ since: '2026-11-18T12:00:00.000Z' }));
  const syncFront = (as) => as.find((a) => a.type === 'sync')?.front;
  t('DS-1225 AC2 a fresh wait does not claim', syncFront(held), false);
  const early = sync(snap({ base_slot_wait: { since: '2026-11-18T11:31:00.000Z' } }), { sync: { ok: false, reason: 'slot', merged: 3, why } });
  t('DS-1225 AC2 29 minutes in, it still does not claim, and writes nothing again', j([syncFront(early), written(early, 'base_slot_wait')]), '[false,null]');
  const late = sync(snap({ base_slot_wait: { since: '2026-11-18T11:30:00.000Z' } }), { sync: { ok: false, reason: 'slot', merged: 3, why } });
  t('DS-1225 AC2 30 minutes in, the sync claims the next free unit', syncFront(late), true);
  t('DS-1225 AC2 and says so', lines(late)[0].includes('it has waited since 2026-11-18T11:30:00.000Z, so it claims the next free unit'), true);
  const done = sync(snap({ base_slot_wait: { since: '2026-11-18T11:30:00.000Z' } }), { sync: { ok: true, merged: 3, pushed: true } });
  t('DS-1225 AC2 a sync that goes through clears the record', batchWrites(done).includes('base_slot_wait=null'), true);
  t('DS-1225 AC2 so does a pass with no sync to run, so a later wait starts a fresh clock', batchWrites(sync(snap({ base_slot_wait: { since: 'x' } }, { willSpawn: false }), { behind: 0 })).includes('base_slot_wait=null'), true);
  t('DS-1225 AC2 a dry run records nothing', batchWrites(sync(snap({}, { dry: true }), { sync: { ok: false, reason: 'slot', merged: 3, why } })).length, 0);
}

// DS-1194: config §3b "Feature main first". A file the base's sync keeps conflicting on is named with a
// main-first recommendation (AC3); a base past its lag that this pass did not sync spawns nothing new at
// on (AC4); a base within its lag, with no repeat conflict, changes nothing (AC5).
{
  const why = 'the push to feat/x waits on the preview build for acme: held';
  const slot = { sync: { ok: false, reason: 'slot', merged: 21, why } };
  const repeats = [{ file: 'src/a.ts', heads: 2, last: '2026-11-17T09:00:00.000Z' }];
  const item = 'main first: syncing main into feat/x conflicted on src/a.ts at 2 base heads within 14 days, the last 2026-11-17: land this batch\'s change to src/a.ts on main first, so the next sync stops meeting it';
  t('DS-1194 AC3 a file the sync conflicted on at two base heads is one item, naming it and recommending main first',
    j(waiting(sync(snap({}, { mainFirst: 'on', repeats })))), j([`${item} (config §3b "Feature main first" on)`]));
  t('DS-1194 AC3 at shadow too', j(waiting(sync(snap({}, { mainFirst: 'shadow', repeats })))), j([`${item} (config §3b "Feature main first" shadow)`]));
  t('DS-1194 AC3 at off it is not said', j(waiting(sync(snap({}, { mainFirst: 'off', repeats })))), '[]');
  for (const [name, s, answers] of [['the base gate runs', snap({ feature: true }, { mainFirst: 'on', gateBusy: true }), { behind: 21 }], ['the sync waits for the slot', snap({ feature: true }, { mainFirst: 'on' }), { behind: 21, ...slot }]]) {
    const as = sync(s, answers);
    t(`DS-1194 AC4 a feature base past its lag and not synced spawns no new ticket (${name})`, j([state(as).baseHold, state(as).baseLag]), j([true, 'feat/x is 21 commit(s) behind main, more than the 20 it may lag']));
    t(`DS-1194 AC4 and says why, as a wait that clears once it syncs (${name})`, as.filter((a) => a.type === 'report' && a.list === 'waiting' && a.cause === 'rerun').map((a) => a.line).join(),
      'base sync: feat/x is 21 commit(s) behind main, more than the 20 it may lag, and not synced this pass, so no new ticket spawns until it syncs (config §3b "Feature main first" on)');
  }
  const shadow = sync(snap({ feature: true }, { mainFirst: 'shadow', gateBusy: true }), { behind: 21 });
  t('DS-1194 AC4 at shadow it holds nothing and says what on would', j([state(shadow).baseHold, lines(shadow).at(-1)]),
    j([false, 'base sync: feat/x is 21 commit(s) behind main, more than the 20 it may lag, and not synced this pass; config §3b "Feature main first" on would start no new ticket until it syncs (shadow, so spawning carries on)']));
  t('DS-1194 AC4 a base past its lag that this pass synced holds nothing', state(sync(snap({ feature: true }, { mainFirst: 'on' }), { behind: 21 })).baseHold, false);
  t('DS-1194 AC4 a lag that could not be read holds nothing', state(sync(snap({}, { mainFirst: 'on', gateBusy: true }), { behind: null })).baseHold, false);
  for (const [name, fields, answers] of [['synced', {}, {}], ['the base gate runs', { gateBusy: true }, {}], ['the sync waits for the slot', {}, slot], ['the sync is refused', {}, { sync: { ok: false, reason: 'push', why: 'refused' } }]]) {
    const off = sync(snap({ feature: true }, { ...fields, mainFirst: 'off' }), answers);
    const on = sync(snap({ feature: true }, { ...fields, mainFirst: 'on', repeats: [] }), answers);
    t(`DS-1194 AC5 within its lag and with no repeat conflict, on changes nothing (${name})`, j(on), j(off));
  }
  t('DS-1194 an unreadable row is said', waiting(sync(snap({}, { mainFirstBad: 'config §3b "Feature main first" is "maybe" — want off, shadow or on; read as off' }))).length, 1);
}

// The base push grant.
{
  const ask = { perm: 'ask', key: 'batch-base-push', ok: false };
  const sup = sync(snap({}, { push: ask, passBy: 'supervisor' }), { sync: { ok: false, reason: 'permission', merged: 3 } });
  t('a supervised pass asks once for the batch', j(batchWrites(sup)), j([`base_push_ask=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', base: 'feat/x', source: 'main' })}`]));
  t('and says so', lines(sup)[0], 'base sync: feat/x is 3 commit(s) behind main and config §3 batch-base-push is "ask", so it was not synced: asked once for the batch in /desk-needs-you (its base-push item) — spawning carries on from the base as it stands (feat/x is 3 commit(s) behind main, within the 20 it may lag)');
  t('once', batchWrites(sync(snap({ base_push_ask: { since: 'x' } }, { push: ask, passBy: 'supervisor' }), { sync: { ok: false, reason: 'permission', merged: 3 } })).length, 0);
  t('a session pass says how to approve it', waiting(sync(snap({}, { push: ask }), { sync: { ok: false, reason: 'permission', merged: 3 } }))[0].includes(': ask once for the batch, then run passes with AUTOPILOT_BASE_PUSH_APPROVED=1 — '), true);
  const gone = { ok: false, reason: 'permission', merged: 0, recreate: { last: 'a'.repeat(40), at: 'b'.repeat(40) } };
  t('a gone base asks to recreate it', j(batchWrites(sync(snap({}, { push: ask, passBy: 'supervisor' }), { sync: gone }))),
    j([`base_push_ask=${JSON.stringify({ since: '2026-11-18T12:00:00.000Z', base: 'feat/x', source: 'main', recreate: true })}`]));
  t('and an ask raised while it was behind is turned into one, keeping its age', j(batchWrites(sync(snap({ base_push_ask: { since: 'x' } }, { push: ask, passBy: 'supervisor' }), { sync: gone }))),
    j([`base_push_ask=${JSON.stringify({ since: 'x', base: 'feat/x', source: 'main', recreate: true })}`]));
  t('the ask is settled once the base syncs',j(batchWrites(sync(snap({ base_push_ask: { since: 'x' } })))), j(['base_push_ask=null']));
}

// A base fix try's worker.
{
  const running = { tries: [{ try: 1, head: HEAD, files: ['src/a.ts'] }], running: 'sid-fix', port: 3299, log_bytes: 10, idle_passes: 0 };
  const maint = sync(snap({ base_fix: { ...running, resume: 'maintenance' } }));
  t('one stopped for the maintenance window resumes once nothing holds spawns', j(state(maint).baseFixResume), j({ wt: WT, why: null, ended: 'stopped for the maintenance window', clear: { resume: null } }));
  t('and holds the base worktree, so the sync waits for it', lines(maint)[0], `base sync: conflict fix try 1 of 2 is merging main into feat/x in ${WT} (session sid-fix); the base is synced once it pushes — spawning carries on from the base as it stands (feat/x is 3 commit(s) behind main, within the 20 it may lag)`);
  t('held, it is reported paused', sync(snap({ base_fix: { ...running, resume: 'maintenance' } }, { resumeHeld: 'low memory' })).find((a) => a.list === 'paused')?.line,
    'BASE-feat-x: stopped for the maintenance window; it resumes once nothing holds spawns (low memory)');
  const done = '{"type":"assistant","message":{"content":[{"type":"text","text":"AUTOPILOT_DONE: pushed"}]}}\n';
  const ended = { ...running, tries: [{ ...running.tries[0], outcome: 'finished: pushed' }], running: null, port: null };
  const fin = sync(snap({ base_fix: running }, { registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }),
    { 'fix-log': { raw: Buffer.from(done), text: done, recent: false, bytes: done.length }, 'end-try': ended });
  t('one that printed DONE is stopped and its try ended', j(fin.filter((a) => ['kill', 'end-try'].includes(a.type))), j([{ type: 'kill', sid: 'sid-fix', pid: 4321 }, { type: 'end-try', outcome: 'finished: pushed', path: WT, extra: {}, reaped: true }]));
  t('DS-1219 AC1 a try that exited on its own ends unreaped, so its stop row reads no kill',
    j(sync(snap({ base_fix: running }), { 'fix-log': { raw: Buffer.from(done), text: done, recent: false, bytes: done.length }, 'end-try': ended }).find((a) => a.type === 'end-try')),
    j({ type: 'end-try', outcome: 'finished: pushed', path: WT, extra: {} }));
  t('and said', lines(fin)[0], 'base conflict fix: try 1 of 2 on feat/x finished: pushed (session still live, stopped pid 4321)');
  t('then the base syncs again', types(fin).includes('sync'), true);
  t('a dry run stops no process', types(sync(snap({ base_fix: running }, { dry: true, registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }),
    { 'fix-log': { raw: Buffer.from(done), text: done, recent: false, bytes: done.length }, 'end-try': ended })).includes('kill'), false);
  const live = sync(snap({ base_fix: running }, { registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }));
  t('DS-1057 AC3 one still at it, with a quiet log, waits and has its idle count kept', j(fixWrites(live)), j([`base_fix=${JSON.stringify({ ...running, log_bytes: 0, idle_passes: 1 })}`]));
  t('and the record kept for the rest of the pass', state(live).bf.idle_passes, 1);
  t('DS-1057 AC3 and the base waits on it, said to be merging', j([state(live).baseFixLive, types(live).includes('end-try'), lines(live).some((l) => l.includes('is merging main into feat/x'))]), '[true,false,true]');
  const woken = sync(snap({ base_fix: running }, { woken: true, registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) }));
  t('DS-695 a pass a worker\'s exit woke counts no quiet pass for it', state(woken).bf.idle_passes, 0);
  // issue-1490: one paused at the limit on the repo's login holds the batch: no other login takes new work.
  const limited = `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(NOW / 1000) + 3600 } })}\n`;
  const pausedLog = { 'fix-log': { raw: Buffer.from(limited), text: limited, recent: true, bytes: limited.length } };
  const liveReg = { registry: registryView({ live: [{ sessionId: 'sid-fix', pid: 4321 }] }) };
  const pausedHeld = sync(snap({ base_fix: running }, liveReg), pausedLog);
  t('issue-1490 a fix worker paused on the repo\'s login holds the batch', j(['usage-hold', 'usage-stop'].map((x) => types(pausedHeld).includes(x))), '[true,true]');
  t('issue-1490 and says it stalled', pausedHeld.some((a) => a.type === 'report' && a.list === 'stalled'), true);
  t('issue-1490 and the worker is reported paused', pausedHeld.some((a) => a.type === 'report' && a.list === 'paused'), true);
  // A fix worker that exited at a weekly limit on a login new work has moved off (the repo's
  // subscription changed) waits for that login's reset: its try is never ended so a new one starts on
  // another Claude login. Its limit holds nothing else, as it is not on the repo's login.
  const weekly = `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor(NOW / 1000) + 4 * 86400 } })}\n`;
  const exitedLog = { 'fix-log': { raw: Buffer.from(weekly), text: weekly, recent: false, bytes: weekly.length } };
  const onL4 = { 'fix-login': { dir: '/login-4', name: 'login-4' } };
  const moved = sync(snap({ base_fix: running }, { repoLogin: { dir: '/login-3', name: 'login-3' } }), { ...exitedLog, ...onL4 });
  t('AC1 a fix worker gone at a limit on a login new work moved off is not ended: it waits there', j([types(moved).includes('end-try'), state(moved).baseFixLive]), '[false,true]');
  t('AC1 its ended session gets a stop row waiting on a usage resume', j(moved.filter((a) => a.type === 'stop-row')), j([{ type: 'stop-row', resume: 'usage' }]));
  t('AC1 its line says it resumes its own session on that login', lines(moved).some((l) => l.includes('exited at the weekly usage limit') && l.includes('on login login-4') && l.includes(': it resumes its own session there once the limit lifts') && !l.includes('no other login takes new work')), true);
  t('no usage hold or stop is raised for it', j(['usage-hold', 'usage-stop'].map((x) => types(moved).includes(x))), '[false,false]');
  // On the repo's own login it still waits for its limit, holding the batch as before.
  const own = sync(snap({ base_fix: running }, { repoLogin: { dir: '/login-4', name: 'login-4' } }), { ...exitedLog, ...onL4 });
  t('DS-1057 AC4 one gone at a limit with no other login free waits for it', j([types(own).includes('end-try'), state(own).baseFixLive, types(own).includes('usage-stop')]), '[false,true,true]');
  t('DS-1914 AC5 one waiting at a limit is marked so on its record, live or gone, and one at work is not', j([own, pausedHeld, live].map((x) => state(x).bf.usage_paused ?? null)), '[true,true,null]');
  t('DS-1914 AC5 one at work again loses the mark', j(state(sync(snap({ base_fix: { ...running, usage_paused: true } }, liveReg))).bf.usage_paused ?? null), 'null');
  t('DS-1219 AC1 and its ended session gets a stop row waiting on a usage resume', j(own.filter((a) => a.type === 'stop-row')), j([{ type: 'stop-row', resume: 'usage' }]));
  t('DS-1219 negative: one paused at a limit with its session live gets no stop row', types(pausedHeld).includes('stop-row'), false);
  t('DS-1219 negative: a dry run writes no stop row', types(sync(snap({ base_fix: running }, { dry: true, repoLogin: { dir: '/login-4', name: 'login-4' } }), { ...exitedLog, ...onL4 })).includes('stop-row'), false);
  t('DS-1057 AC4 the batch shows a usage item naming the limit', own.some((a) => a.type === 'report' && a.list === 'stalled' && a.line.includes('weekly')), true);
  t('DS-1057 AC4 and its line names the limit, not a try still merging', j([lines(own).some((l) => l.includes('is merging')), lines(own).some((l) => l.includes('exited at the weekly usage limit') && l.includes('on login login-4') && l.includes(', and no other login takes new work: it resumes its own session there once the limit lifts'))]), '[false,true]');
  // One gone at its Token Pass credit limit, on the repo's pin, by that pin's start gate.
  {
    const conflict = { ok: false, reason: 'conflict', files: ['src/a.ts'] };
    const endedMoved = { ...running, tries: [{ ...running.tries[0], outcome: 'x', usage_moved: true }], running: null, port: null };
    const RESET = Math.floor(NOW / 1000) + 23 * 86400;
    const creditLog = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 403, result: 'API Error: 403' })}\n${endpointLimitLine('vercel-token-pass', RESET)}\n`;
    const log = { 'fix-log': { raw: Buffer.from(creditLog), text: creditLog, recent: false, bytes: creditLog.length } };
    const onPin = { ...running, go: { key_file: '/k/tp', label: '#2 Token Pass' } };
    const PIN = { key_file: '/k/tp', why: 'at its credit limit', resetsAt: RESET, moved: false };
    const at = (pin, bf = onPin, fields = {}) => sync(snap({ base_fix: bf }, { repoLogin: null, pin, ...fields }), { ...log, 'end-try': endedMoved, sync: conflict });
    const end = at({ ...PIN, moved: true }).find((a) => a.type === 'end-try');
    t('DS-1959 AC1 with new work on the base moved, its try ends unspent on its worktree, and no login is noted at a limit',
      j([end?.extra, end?.path, end?.left ?? null, end?.outcome.endsWith('on #2 Token Pass, which new work has moved off, so it ends')]), j([{ usage_moved: true }, WT, null, true]));
    const MARK = { type: 'credit:vercel-token-pass', resets_at: RESET };
    const waits = at(PIN);
    t('DS-1959 AC3 with nowhere to move it waits, marked with the credit and its reset', j([types(waits).includes('end-try'), state(waits).bf.usage_paused, state(waits).baseFixResume]), j([false, MARK, null]));
    t('DS-1959 AC3 and holds no login of the batch', j(['usage-hold', 'usage-stop', 'lifted'].map((x) => types(waits).includes(x))), '[false,false,false]');
    const back = { ...PIN, why: null, resetsAt: null }, parked = { ...onPin, usage_paused: MARK };
    const resumes = (...a) => !!state(at(...a)).baseFixResume;
    t('DS-1959 AC3 the credit back, it resumes where a base worker has room', j([resumes(back, parked), resumes(back, parked, { fixRoom: false }), resumes(back, onPin, { fixRoom: false })]), '[true,false,true]');
    const unread = { registry: registryView({ why: 'x' }) };
    const blind = at(back, parked, unread);
    t('with the session registry unread, one that waits keeps its mark and does not resume', j([state(blind).bf.usage_paused, state(blind).baseFixResume, types(blind).includes('end-try')]), j([MARK, null, false]));
    const late = at(PIN, { ...parked, log_bytes: creditLog.length, idle_passes: 5 }, { ...unread, now: NOW + 40 * 86400_000 });
    t('nor is it wedged by its quiet passes once its reset has passed', j([types(late).includes('end-try'), state(late).bf.usage_paused]), j([false, MARK]));
    // One the maintenance window stopped, its log holding no limit.
    const TPM = { model: 'vercel-token-pass/zai/glm-5.3' };
    const stopped = { ...onPin, ...TPM, go: { ...onPin.go, ...TPM }, resume: 'maintenance' };
    const windowOf = (pin, bf = stopped, text = '', fields = {}) => sync(snap({ base_fix: bf }, { repoLogin: null, pin, ...fields }), { 'fix-log': { raw: Buffer.from(text), text, recent: false, bytes: text.length }, 'end-try': endedMoved, sync: conflict });
    const LIMIT = { ...PIN, kind: 'limit' };
    const endOf = (as) => as.find((a) => a.type === 'end-try');
    t('stopped for the window, its repo on another subscription now: it ends unspent', j(endOf(windowOf({ ...back, key_file: '/k/other' }))?.extra), j({ usage_moved: true }));
    t('its credit fine, or its key refused, it resumes as before', j([back, { ...PIN, kind: 'key' }].map((p) => state(windowOf(p)).baseFixResume?.clear)), j([{ resume: null }, { resume: null }]));
    t('one on another provider than the pin resumes as before', j(state(windowOf(LIMIT, { ...stopped, model: 'opencode-go/x', go: { key_file: '/k/go', model: 'opencode-go/x' } })).baseFixResume?.clear), j({ resume: null }));
    t('one that had finished ends as finished', endOf(windowOf({ ...LIMIT, moved: true }, stopped, done))?.outcome, 'finished: pushed');
    const refused = state(windowOf({ ...PIN, kind: 'key', resetsAt: null }, { ...stopped, usage_paused: MARK }));
    t('one waiting so keeps its mark with its key refused since, and does not resume', j([refused.bf.usage_paused, refused.baseFixResume]), j([MARK, null]));
    t('DS-1959 AC5 one whose session still runs is left as it was', j([types(at({ ...PIN, moved: true }, onPin, liveReg)).includes('end-try'), state(at(PIN, onPin, liveReg)).bf.usage_paused]), '[false,true]');
    t('DS-1959 AC1 one whose repo codes on another subscription now ends too', at({ ...back, key_file: '/k/other' }).find((a) => a.type === 'end-try')?.extra.usage_moved, true);
  }
  // An epic PR review or promotion check try gone at a limit on a login new work moved off waits
  // there too.
  for (const kind of ['review', 'checks']) {
    const prTry = { ...running, tries: [{ kind, try: 1, head: HEAD, pr: 300 }] };
    const rv = sync(snap({ base_fix: prTry }, { repoLogin: { dir: '/login-3', name: 'login-3' } }), { ...exitedLog, ...onL4 });
    t(`AC1 a ${kind} try gone at a limit on a login new work moved off is not ended: it waits there`, j([types(rv).includes('end-try'), state(rv).baseFixLive]), '[false,true]');
    // On the repo's own login it waits: no other login takes new work.
    const rvOwn = sync(snap({ base_fix: prTry }, { repoLogin: { dir: '/login-4', name: 'login-4' } }), { ...exitedLog, ...onL4 });
    t(`DS-1127 AC6 a ${kind} try on the repo's own login waits for its limit`, j([types(rvOwn).includes('end-try'), state(rvOwn).baseFixLive, lines(rvOwn).some((l) => l.includes(', and no other login takes new work'))]), '[false,true,true]');
  }
  // A try whose start its Go subscription refused after the pass recorded it running: no worker ran, so it
  // ends spending none, on the first pass that reads it, however new its log is. Any other refusal counts.
  const pre = '[preflight] BASE-feat-x cost=0\n';
  const refusedStart = (why) => { const text = `${pre}${JSON.stringify({ type: 'desk_launch' })}\nworker-endpoint: refusing to start BASE-feat-x on opencode-go/kimi-k3.1-pro: ${why}\n`; return { raw: Buffer.from(text), text, bytes: text.length }; };
  for (const kind of [null, 'review', 'checks']) {
    const goTry = { ...running, log_bytes: pre.length, tries: [{ ...(kind ? { kind, pr: 300 } : {}), try: 1, head: HEAD, source: SRC }] };
    const endOf = (why, recent, fields = {}) => {
      const as = sync(snap({ base_fix: goTry }, fields), { 'fix-log': { ...refusedStart(why), recent }, 'end-try': { ...goTry, tries: [{ ...goTry.tries[0], outcome: 'x', usage_moved: true }], running: null, port: null } });
      return [as.find((a) => a.type === 'end-try')?.extra ?? null, state(as).baseFixLive];
    };
    for (const why of ['usage_limit_reached: #4 Go is at its 7-day limit', 'key_unusable: #4 Go: the key is not valid']) {
      t(`a ${kind ?? 'merge'} try refused its start by Go (${why.split(':')[0]}) spends none`, j([endOf(why, true), endOf(why, false)]), j([[{ usage_moved: true }, false], [{ usage_moved: true }, false]]));
      t(`and so with the session registry unread (${kind ?? 'merge'}, ${why.split(':')[0]})`, j(endOf(why, true, { registry: registryView({ why: 'x' }) })), j([{ usage_moved: true }, false]));
    }
    t(`a ${kind ?? 'merge'} try refused its start for any other reason is spent`, j(endOf('its config folder is gone', false)), j([{}, false]));
  }
  // Once its limit has lifted it resumes its own session, wherever new work starts.
  const upMoved = sync(snap({ base_fix: running }, { repoLogin: { dir: '/login-3', name: 'login-3' } }), { ...exitedLog, ...onL4, lifted: true });
  t('one whose limit lifted resumes rather than ending', j([types(upMoved).includes('end-try'), !!state(upMoved).baseFixResume]), '[false,true]');
  // Another limit behind the one its log names: it waits for that one, and is not resumed every pass.
  const second = { 'login-limit': { type: 'five_hour', resetsAt: Math.floor(NOW / 1000) + 3600 } };
  const behind = sync(snap({ base_fix: running }, { repoLogin: { dir: '/login-3', name: 'login-3' } }), { ...exitedLog, ...onL4, lifted: true, ...second });
  t('AC1 one whose login is at another limit is neither resumed nor ended', j([types(behind).includes('end-try'), !!state(behind).baseFixResume, state(behind).baseFixLive]), '[false,false,true]');
  t('AC1 and its line names the limit it now waits on', lines(behind).some((l) => l.includes('exited at the 5-hour usage limit') && l.includes('on login login-4')), true);
  const ownUp = sync(snap({ base_fix: running }, { repoLogin: { dir: '/login-4', name: 'login-4' } }), { ...exitedLog, ...onL4, lifted: true, ...second });
  t('on the repo\'s own login it resumes as before, where its preflight holds the batch', j([types(ownUp).includes('login-limit'), !!state(ownUp).baseFixResume]), '[false,true]');
  // Stopped for the maintenance window off the repo's login, that login at a limit: it waits for that too.
  const maintOn = (repo) => sync(snap({ base_fix: { ...running, resume: 'maintenance' } }, { repoLogin: { dir: repo, name: 'r' } }), { ...onL4, ...second });
  t('AC1 one stopped for maintenance whose own login is at a limit waits there', j([types(maintOn('/login-3')).includes('end-try'), !!state(maintOn('/login-3')).baseFixResume, state(maintOn('/login-3')).baseFixLive]), '[false,false,true]');
  t('AC1 and its line says so, not that it is merging', j([lines(maintOn('/login-3')).some((l) => l.includes('was stopped for the maintenance window, its login at the 5-hour usage limit') && l.includes('on login login-4')), lines(maintOn('/login-3')).some((l) => l.includes('is merging'))]), '[true,false]');
  t('on the repo\'s own login it resumes as before', !!state(maintOn('/login-4')).baseFixResume, true);
  // A Go try cut off mid-run at a 429 with no reset: its Claude login's limit says nothing of Go's, so its
  // resume, which asks OpenCode, settles it.
  const bare = `${JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, result: 'API Error: 429 rate limited' })}\n`;
  const goCut = sync(snap({ base_fix: { ...running, go: { label: '#1 Go Plus' } } }, { repoLogin: { dir: '/login-3', name: 'login-3' } }), { 'fix-log': { raw: Buffer.from(bare), text: bare, recent: false, bytes: bare.length }, ...onL4, ...second, lifted: false });
  t('a Go try cut off at a 429 goes to its resume, with no Claude login read for it', j([!!state(goCut).baseFixResume, types(goCut).filter((x) => ['lifted', 'login-limit', 'end-try'].includes(x))]), '[true,[]]');
  t('and says it exited on its Go subscription', state(goCut).baseFixResume?.ended.endsWith(' on #1 Go Plus'), true);
  t('an unread registry reads it as still at it, never ended',j([types(sync(snap({ base_fix: running }, { registry: registryView({ why: 'x' }) }))).includes('end-try'), state(sync(snap({ base_fix: running }, { registry: registryView({ why: 'x' }) }))).baseFixLive]), '[false,true]');
}

// A conflict the base gate met.
{
  const gate = { state: 'failed', sha: HEAD, conflict: ['src/b.ts'] };
  const as = sync(snap({ gate }, { willSpawn: false }), { behind: 0 });
  t('at the head origin\'s base is still at, a fix worker takes it', j([types(as).includes('fetch'), state(as).gateConflict.worker, state(as).baseFix?.fix.files]), j([true, true, ['src/b.ts']]));
  t('once the base moved, nothing', state(sync(snap({ gate: { ...gate, sha: 'd'.repeat(40) } }, { willSpawn: false }), { behind: 0 })).gateConflict, null);
}

// What runs in the base worktree after the sync.
{
  t('the baseline is recorded before a pass that spawns, with the record settled first', j(types(sync(snap({}, { baselineOn: true }))).slice(-2)), j(['synced', 'baseline']));
  t('not with Baseline checks off', types(sync(snap())).includes('baseline'), false);
  t('nor when the sync holds spawns', types(sync(snap({ feature: true }, { baselineOn: true }), { sync: { ok: false, why: 'x' } })).includes('baseline'), false);
  // The promotion or epic PR it opens next is tests/test_pass_promotion_pr.mjs's.
}

// The baseline checks.
const BL_READS = { heads: { head: HEAD, origin: HEAD }, dirty: false, install: 0, restore: false, record: { checks: { typecheck: [{ ok: true, count: 2 }], lint: [] } }, changes: [{ status: 'M', path: 'src/a.ts' }], 'lint-memory': { refused: null } };
const BL_WRITES = ['report', 'base-line', 'drop-baseline', 'lint-memory-back', 'defer-baseline'];
const baseline = (fields = {}, answers = {}) => drive(decideBaseline, {
  base: 'feat/x', path: WT, prior: { base: 'feat/x', sha: 'e'.repeat(40) }, checks: { typecheck: [{ dir: '.', cmd: 'tsc' }], lint: [] }, checksError: null, related: [], install: [], dry: false, ...fields,
}, answers, BL_READS, BL_WRITES);
{
  const moved = baseline({}, { heads: { head: HEAD, origin: 'f'.repeat(40) } });
  t('AC3 a base that moved but could not be recorded leaves no baseline', j([types(moved).includes('drop-baseline'), types(moved).includes('record')]), '[true,false]');
  t('AC3 and says workers run the full checks', j(waiting(moved)), j([`baseline: not recorded for feat/x at aaaaaaaaaaaa: the base worktree ${WT} is not at origin's feat/x (ffffffffffff), which workers start from — workers run the full Typecheck and Lint`]));
  t('an unread HEAD is one that could not be recorded', waiting(baseline({}, { heads: { head: '', origin: HEAD } }))[0], `baseline: not recorded for feat/x at ?: could not read the base worktree's HEAD in ${WT} — workers run the full Typecheck and Lint`);
  t('so is a dirty worktree', waiting(baseline({}, { dirty: true }))[0].includes(`: the base worktree ${WT} has uncommitted changes — `), true);
  t('and checks that do not parse', waiting(baseline({ checks: null, checksError: 'bad item' }))[0].includes(': bad item — '), true);
  const inst = baseline({ install: [{ dir: '.', cmd: 'npm ci' }] }, { install: 1 });
  t('an Install that fails is put back, and records nothing', j(types(inst)), j(['heads', 'dirty', 'install', 'restore', 'drop-baseline', 'report']));
  t('saying which', waiting(inst)[0].includes(': config §4 Install (npm ci) failed there with exit 1 — '), true);
  const rec = baseline({ install: [{ dir: '.', cmd: 'npm ci' }] }, { restore: true });
  t('a base that moved is recorded at its head, then put back', j(types(rec)), j(['heads', 'dirty', 'install', 'record', 'restore', 'base-line']));
  t('the record is of the parsed checks', j(rec.find((a) => a.type === 'record')), j({ type: 'record', checks: { typecheck: [{ dir: '.', cmd: 'tsc' }], lint: [] }, sha: HEAD, lint: [] }));
  t('and said', lines(rec)[0].startsWith('baseline: recorded feat/x at aaaaaaaaaaaa: ') && lines(rec)[0].endsWith(' (the checks changed files in the base worktree; put back)'), true);
  t('a base recorded at its head already is left as it is', j(types(baseline({ prior: { base: 'feat/x', sha: HEAD } }))), j(['heads']));
  const lint = [{ dir: '.', cmd: 'eslint .' }];
  const linted = { checks: { typecheck: [], lint }, related: [{ dir: '.', cmd: 'eslint' }], install: [{ dir: '.', cmd: 'npm ci' }],
    prior: { base: 'feat/x', sha: 'e'.repeat(40), checks: { lint: [{ ...lint[0], ok: true, tool: 'eslint', count: 0, errors: {} }] } } };
  const ok = baseline(linted);
  t('DS-1679 AC1 a lint reserves its memory before the install, and gives it back once recorded', j(types(ok)),
    j(['heads', 'dirty', 'changes', 'lint-memory', 'install', 'record', 'lint-memory-back', 'restore', 'base-line']));
  t('DS-1679 AC2 it is of the files changed since the record', j(ok.find((a) => a.type === 'record').lint[0].runs), j(['eslint src/a.ts']));
  const wait = baseline(linted, { 'lint-memory': { refused: 'held by T-9' } });
  t('DS-1679 AC1 with no memory the record is put off, not dropped, and nothing runs', j(types(wait)), j(['heads', 'dirty', 'changes', 'lint-memory', 'defer-baseline', 'base-line']));
  t('DS-1679 AC1 saying who holds it', lines(wait)[0], 'baseline: deferred for feat/x at aaaaaaaaaaaa: held by T-9; a later pass records it, and until then workers run the full Typecheck and Lint');
  t('DS-1679 a failed install gives the memory back', types(baseline(linted, { install: 1 })).includes('lint-memory-back'), true);
  t('DS-1679 a change no lint reads reserves nothing', types(baseline(linted, { changes: [{ status: 'M', path: 'docs/a.md' }] })).includes('lint-memory'), false);
  t('DS-1679 a deferred record is taken again at the same head', types(baseline({ ...linted, prior: { ...linted.prior, sha: HEAD, deferred: { sha: HEAD } } })).includes('record'), true);
  t('a dry run says it would record',j(lines(baseline({ dry: true }))), j(['baseline (dry run): would record feat/x at aaaaaaaaaaaa']));
}

// A stuck base sync on needs-you is read again by every pass, with no ticket to spawn and the
// base not behind, and cleared once the sync goes through; one a merged promotion carried says so.
{
  const stuck = { since: 'x', base: 'feat/x', source: 'main', behind: 0, frozen: 0, why: 'the base worktree /wt/feat-x holds 199 commit(s) origin\'s feat/x does not: push or drop them there', path: WT };
  const idle = snap({ feature: true, base_sync_stuck: stuck }, { willSpawn: false, frozen: 0 });
  const as = sync(idle, { behind: 0, sync: { ok: true, merged: 0 } });
  t('DS-1538 AC1 the stuck item is read again with nothing to spawn', types(as).includes('sync'), true);
  t('DS-1538 AC1 and cleared once the base matches origin', j(batchWrites(as)), j(['base_sync_stuck=null']));
  t('DS-1538 with no stuck item, nothing to spawn and the base current, nothing syncs', types(sync(snap({ feature: true }, { willSpawn: false }), { behind: 0 })).includes('sync'), false);
  const promoted = { ref: 'refs/desk/base-backup/base-feat-x/abcdefabcdef', sha: 'abcdefabcdef'.padEnd(40, '0'), count: 199, pr: 4067, merged_at: '2026-12-08T10:00:00Z' };
  const moved = sync(idle, { behind: 0, sync: { ok: true, merged: 0, promoted } });
  t('DS-1538 AC1 a worktree a merged promotion carried says where its commits are kept', lines(moved)[0],
    'base sync: the base worktree held 199 commit(s) origin\'s feat/x does not, none newer than PR #4067\'s merge into main at 2026-12-08T10:00:00Z, which carries them, so they are saved on refs/desk/base-backup/base-feat-x/abcdefabcdef (abcdefabcdef) and the worktree moved to origin\'s feat/x');
  t('DS-1538 AC1 and puts nothing on needs-you', j(batchWrites(moved)), j(['base_sync_stuck=null']));
  const still = { ok: false, reason: 'error', why: `${stuck.why}; PR #4067 merged feat/x into main at 2026-12-08T10:00:00Z, and 1 of them are newer than that merge: 0123456789ab after the merge` };
  t('DS-1538 AC2 a commit newer than the merge keeps the item, naming it', written(sync(idle, { behind: 0, sync: still }), 'base_sync_stuck')?.why, still.why);
}

// DS-1980: a sync that is due waits while the base's own open PR has its checks queued, running or passed.
{
  const MIN = 60_000;
  const check = (name, status, conclusion = null) => ({ name, status, conclusion, runId: '1', workflow: 'CI' });
  const pr = (checks, view = {}) => prAtHead({ pr: 7, state: 'OPEN', isDraft: false, head: HEAD, checks, ...view }, { lists: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review' }] });
  const queued = [check('tests', 'queued')], running = [check('tests', 'in_progress')], passed = [check('tests', 'completed', 'success')];
  // An epic PR out for merge, its head pushed 10 minutes ago, main 3 commits on.
  const held = (openPr, { queue = {}, fields = {}, ...answers } = {}) =>
    sync(snap(queue, { willSpawn: false, epicOpen: true, openPr, ...fields }), { 'merges-clean': true, 'head-pushed': NOW - 10 * MIN, 'must-be-current': false, ...answers });
  const syncs = (as) => types(as).includes('sync');
  for (const [name, checks] of [['queued', queued], ['running', running], ['passed', passed]]) {
    t(`DS-1980 AC1 a PR with its checks ${name} at its head is not synced when main moves`, syncs(held(pr(checks))), false);
  }
  t('DS-1980 AC1 the report says why and until when', lines(held(pr(running)))[0],
    'base sync: held until 2026-11-18 12:50 UTC, since merging main into feat/x would restart PR #7\'s checks, which are queued or running at its head aaaaaaaaaaaa; it syncs sooner if the PR conflicts with main or a required check fails — spawning carries on from the base as it stands (feat/x is 3 commit(s) behind main, within the 20 it may lag)');
  t('DS-1980 AC1 and of checks that finished', lines(held(pr(passed)))[0].includes('PR #7\'s checks, which have finished with no required one failed at its head'), true);
  t('DS-1980 AC1 a park waiting on the base is told why too, and nothing is written', j([state(held(pr(running))).baseNotSynced, batchWrites(held(pr(running)))]), j(['held until 2026-11-18 12:50 UTC for PR #7\'s checks', []]));
  t('DS-1980 AC1 a feature batch\'s promotion PR is held as an epic PR is', j([true, false].map((feature) => syncs(held(pr(running), { queue: { feature }, fields: { willSpawn: true, epicOpen: false } })))), '[false,false]');
  t('DS-1980 AC1 a review gate that failed is no reason to sync: a new head only puts it off', syncs(held(pr([...running, check('desk-review', 'completed', 'failure')]))), false);
  t('DS-1980 AC1 nor is a check no config requires', syncs(held(pr([...running, check('Vercel', 'completed', 'failure')]))), false);

  t('DS-1980 AC2 a PR in conflict syncs', syncs(held(pr(running), { 'merges-clean': false })), true);
  for (const c of ['failure', 'cancelled']) t(`DS-1980 AC2 one whose required check reads ${c} syncs`, syncs(held(pr([check('tests', 'completed', c), check('lint', 'in_progress')]))), true);
  // The records an earlier sync left: a merged-tree check's failure at `head`, and a conflict or failed push.
  const [tree, OLD] = [{ command: 'make check', output: 'x' }, 'e'.repeat(40)];
  const failedAt = (head) => [{ base_fix: { tries: [{ try: 1, head, check: tree, outcome: 'parked: x' }], running: null, port: null } }, { base_fix: { tries: [], running: null, start: { try: 1, check: tree.command, head } } },
    { base_sync_stuck: { since: 'x', check_head: head } }, { gate: { state: 'failed', conflict: [], tree_check: tree, sha: head } }];
  const conflicts = [{ base_fix: { tries: [{ try: 1, head: HEAD, outcome: 'parked: x' }], running: null, port: null } }, { base_fix: { tries: [], running: null, start: { try: 1, files: ['a'] } } },
    { base_sync_stuck: { since: 'x' } }, { gate: { state: 'failed', conflict: ['a'], sha: HEAD } }];
  const each = (queues) => j(queues.map((queue) => syncs(held(pr(running), { queue }))));
  t('DS-1980 AC2 so does one whose merge failed the merged-tree check at its head', each(failedAt(HEAD)), '[true,true,true,true]');
  t('DS-1980 AC1 one that failed it at an older head is held', each(failedAt(OLD)), '[false,false,false,false]');
  t('DS-1980 AC1 a conflict or failed push on record does not end the hold of a PR that merges cleanly now', each(conflicts), '[false,false,false,false]');
  t('DS-1980 the hold drops only a fix due to start, which the promotion owner reads as an open conflict', j(conflicts.map((queue) => batchWrites(held(pr(running), { queue })))), j([[], ['base_fix=null'], [], []]));
  const dueAfter = held(pr(running), { queue: { base_fix: { ...conflicts[0].base_fix, start: { try: 2, files: ['a'] } } } });
  t('DS-1980 it keeps the tries spent, for this pass and the next', j([fixWrites(dueAfter), state(dueAfter).bf]), j([[`base_fix=${j(conflicts[0].base_fix)}`], conflicts[0].base_fix]));
  t('DS-1980 and a dry run drops nothing', batchWrites(held(pr(running), { queue: conflicts[1], fields: { dry: true } })).length, 0);
  const settled = state(held(pr(running), { queue: conflicts[3] }));
  t('DS-1980 AC1 nor does the base gate\'s conflict start a fix worker, whose push would restart the checks', j([settled.baseFix, settled.gateConflict]),
    j([null, { worker: true, line: 'it merges cleanly now, and the base syncs once its hold for PR #7\'s checks ends' }]));
  const live = held(pr(running), { queue: { base_fix: { tries: [{ try: 1, head: HEAD }], running: 'sid-1', port: null } }, fields: { registry: { read: false, liveSids: new Set() } } });
  t('DS-1980 AC1 a running fix worker is reported as before, and nothing syncs', j([syncs(live), lines(live).some((l) => l.includes('is merging main into feat/x'))]), '[false,true]');
  const noCheck = written(sync(snap({}, { conflictPerm: 'no' }), { sync: { ok: false, reason: 'check', files: [], check: tree } }), 'base_sync_stuck');
  t('DS-1980 AC2 a check failure left to the person records the head it failed at', noCheck?.check_head, HEAD);

  t('DS-1980 AC3 it is held to the minute before the limit, and synced at it', j([SYNC_HOLD_MS - MIN, SYNC_HOLD_MS].map((ago) => syncs(held(pr(running), { 'head-pushed': NOW - ago })))), '[false,true]');
  t('DS-1980 AC3 the limit is 60 minutes', SYNC_HOLD_MS, 60 * MIN);
  t('DS-1980 AC3 a head whose push time cannot be read is not held, since nothing would end the hold', syncs(held(pr(running), { 'head-pushed': null })), true);

  t('DS-1980 AC4 a default branch that needs the PR up to date syncs', syncs(held(pr(running), { 'must-be-current': true })), true);
  t('DS-1980 AC4 one whose protection could not be read is held, up to the limit', syncs(held(pr(running), { 'must-be-current': null })), false);

  for (const feature of [false, true]) {
    const mode = feature ? 'in feature mode' : 'outside it';
    const near = held(pr(running), { queue: { feature }, fields: { willSpawn: true }, behind: 20 });
    t(`DS-1980 AC5 within the lag a ticket still starts from the base as it stands (${mode})`, j([state(near).baseHold, state(near).baseLag, syncs(near)]), '[false,null,false]');
    const far = held(pr(running), { queue: { feature }, fields: { willSpawn: true }, behind: 21 });
    t(`DS-1980 AC5 past it new starts wait, and the sync is still held (${mode})`, j([state(far).baseHold, state(far).baseLag, syncs(far)]), j([true, 'feat/x is 21 commit(s) behind main, more than the 20 it may lag', false]));
    t(`DS-1980 AC5 and the line says so (${mode})`, lines(far)[0].endsWith('feat/x is 21 commit(s) behind main, more than the 20 it may lag and still spawn, so nothing spawns this pass'), true);
  }
  t('DS-1980 AC5 the baseline is taken of origin\'s base, which the worktree is moved to first', j(types(held(pr(running), { fields: { willSpawn: true, baselineOn: true } })).slice(-2)), j(['catch-up', 'baseline']));

  for (const [name, openPr] of [['no PR open', null], ['a PR no check has reported on', pr([])], ['a draft whose checks were all skipped', pr([check('tests', 'completed', 'skipped')], { isDraft: true })], ['checks read at another head', pr(running, { head: 'd'.repeat(40) })], ['a closed PR', pr(running, { state: 'CLOSED' })]]) {
    t(`DS-1980 with ${name} it syncs as before`, syncs(held(openPr)), true);
  }
  t('DS-1980 a base already current is not held', lines(held(pr(running), { behind: 0 })).some((l) => l.includes('held until')), false);

  // The five times main reached #2813's branch on 26 December 2026, passes every 5 minutes, a run taking 35.
  const at = (hm) => Date.parse(`2026-12-26T${hm}:00.000Z`);
  const moves = ['13:02', '13:14', '13:39', '14:16', '14:37'].map(at);
  const RUN = 35 * MIN;
  const replay = (hold) => {
    let pushed = at('12:55'), behind = 0, seen = 0;
    const cut = [];
    for (let now = at('12:55'); now <= at('15:30'); now += 5 * MIN) {
      while (moves[seen] <= now) { seen += 1; behind += 1; }
      const busy = now - pushed < RUN;
      const as = sync(snap({}, { now, willSpawn: false, epicOpen: true, openPr: hold ? pr(busy ? running : passed) : null }), { behind, 'merges-clean': true, 'head-pushed': pushed, 'must-be-current': false, sync: { ok: true, merged: behind } });
      if (syncs(as) && behind) { if (busy) cut.push(now); pushed = now; behind = 0; }
    }
    return cut.length;
  };
  t('DS-1980 the merges of 26 December cancel no run of the PR', replay(true), 0);
  t('DS-1980 where without the hold they cancel several', replay(false) >= 3, true);
}

// DS-1980: the reads behind the hold.
{
  const calls = [];
  const reads = (answer) => syncHoldReads({ shOut: (cmd, args) => { calls.push([cmd, ...args].join(' ')); return answer(cmd, args); }, main: '/repo', repo: 'acme/widgets', base: 'feat/x', source: 'main', protectionRow: () => null });
  const merges = (r) => reads(() => r)['merges-clean']();
  t('DS-1980 a merge exits 0 clean, 1 on a conflict, and anything else is unread', j([merges({ ok: true, out: 'tree' }), merges({ ok: false, code: 1 }), merges({ ok: false, code: 128 })]), '[true,false,null]');
  const pushed = (activity) => reads((cmd) => (cmd === 'gh' ? activity : { ok: true, out: '1000' }))['head-pushed']({ sha: HEAD });
  t('DS-1980 the push is timed by GitHub\'s record of it', pushed({ ok: true, out: j([{ after: SRC, timestamp: '2026-12-26T14:00:00Z' }, { after: HEAD, timestamp: '2026-12-26T13:00:00Z' }]) }), Date.parse('2026-12-26T13:00:00Z'));
  t('DS-1980 asked of the base\'s ref', calls.some((c) => c.startsWith('gh api repos/acme/widgets/activity?ref=refs%2Fheads%2Ffeat%2Fx&')), true);
  t('DS-1980 and by the commit where that names no push of it or cannot be read', j([pushed({ ok: true, out: '[]' }), pushed({ ok: false, out: 'HTTP 502' })]), '[1000000,1000000]');
  t('DS-1980 neither read is unread, never 1970', reads(() => ({ ok: false, out: '' }))['head-pushed']({ sha: HEAD }), null);
}

// AC5: the decisions start no process, call no git, gh or Jira, and write nothing, the queue included.
{
  const { out, threw, calls } = withNoIo(() => [
    sync(snap({ feature: true }), { sync: { ok: false, why: 'refused' } }),
    sync(snap(), { sync: { ok: false, reason: 'conflict', files: ['src/a.ts'] } }),
    sync(snap({ base_fix: { tries: [{ try: 1, head: HEAD }], running: 'sid-fix', log_bytes: 0 } }), { 'end-try': { tries: [{ try: 1, head: HEAD, outcome: 'ended with no marker' }], running: null, port: null } }),
    baseline({}, { heads: { head: HEAD, origin: 'f'.repeat(40) } }),
    baseline(),
  ].map(types));
  t('AC5 the decisions return their actions', j(out?.map((x) => x.length > 0)), '[true,true,true,true,true]');
  t('AC5 and start no process and write no file on the way', j([threw, calls]), '[null,[]]');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
