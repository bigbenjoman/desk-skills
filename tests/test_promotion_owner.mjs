// suite: promotion-owner (every open promotion PR has one owner and next step; the driver owns a feature's)
// layer: L1
// covers: desk/bin/promotion-owner.mjs
import { ownerMode, lagCapHours, baseLag, decideOwner, armedStep, staleOwner, staleLine, withBaseSyncLock, promotionFinished, promotionRed, conflictStep, OWNER_STALE_H, baseBusy, mergeOn, prodOff, approvalCovers, prodGateOf, voidApproval, mergeCovered, approve } from '../desk/bin/promotion-owner.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-11-30T12:00:00Z');
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const HEAD = 'c'.repeat(40);
// A feature batch's open draft promotion PR, every child merged, its base current.
const snap = (o = {}) => ({
  promotion: { pr: 40 }, feature: true, pr: { state: 'OPEN', isDraft: true, head: HEAD }, green: false, gatePassed: false,
  childrenDone: true, lag: { behind: 0, hours: 0 }, capH: 24, baseFix: false, gateBusy: false,
  base: 'feat/x', source: 'main', mode: 'on', now: NOW, ...o,
});

// The rows.
t('mode: unset is shadow', ownerMode(null), 'shadow');
t('mode: on', ownerMode(' On '), 'on');
t('mode: anything else is shadow', ownerMode('maybe'), 'shadow');
t('lag cap: unset is 24', lagCapHours(null), 24);
t('lag cap: a number of hours', lagCapHours('12'), 12);
t('lag cap: 0 or junk is 24', [lagCapHours('0'), lagCapHours('soon')], [24, 24]);

// The lag: hours since the oldest default-branch commit the base lacks landed.
const nowS = NOW / 1000;
t('lag: nothing missing is 0 behind, 0 hours', baseLag('', NOW), { behind: 0, hours: 0 });
t('lag: from the oldest missing commit', baseLag(`${nowS - 3600}\n${nowS - 13 * 3600}\n`, NOW), { behind: 2, hours: 13 });

// AC1: an open promotion PR gets one owner record naming the owner, the next action and since when.
const a1 = decideOwner(snap());
t('DS-1151 AC1 the record names owner, next and since', a1.record, { pr: 40, owner: 'driver', next: 'the base gate passes at its head', owned: true, head: HEAD, since: iso(NOW), mode: 'on' });
t('DS-1151 AC1 a new record is written', a1.changed, true);
t('DS-1151 AC1 none for a closed PR', decideOwner(snap({ pr: { state: 'CLOSED', isDraft: false, head: HEAD } })), null);
t('DS-1151 AC1 none once merged', decideOwner(snap({ promotion: { pr: 40, merged_at: iso(NOW) } })), null);
t('DS-1151 AC1 none once feature mode records it among the merged promotions', decideOwner(snap({ promotion: { pr: 40, merged: [{ pr: 40 }] } })), null);
t('DS-1151 AC1 an earlier merged promotion does not finish this one', decideOwner(snap({ promotion: { pr: 40, merged: [{ pr: 39 }] } }))?.record.pr, 40);
t('promotionFinished: merged_at, or recorded merged', [promotionFinished({ pr: 40, merged_at: iso(NOW) }), promotionFinished({ pr: 40, merged: [{ pr: '40' }] }), promotionFinished({ pr: 40 })], [true, true, false]);
const kept = decideOwner(snap({ promotion: { pr: 40, owner: { ...a1.record, since: iso(NOW - 5 * H) } } }));
t('DS-1151 AC1 an unchanged state keeps its since, and is not rewritten', [kept.record.since, kept.changed], [iso(NOW - 5 * H), false]);
const moved = decideOwner(snap({ promotion: { pr: 40, owner: { ...a1.record, since: iso(NOW - 5 * H) } }, pr: { state: 'OPEN', isDraft: true, head: 'd'.repeat(40) } }));
t('DS-1151 AC1 a new head starts since again', [moved.record.since, moved.changed], [iso(NOW), true]);
t('DS-1151 AC1 an epic PR is the pass\'s', decideOwner(snap({ feature: false })).record.owner, 'pass');
t('DS-1151 AC1 an epic PR\'s step is never the driver\'s to take', decideOwner(snap({ feature: false, lag: { behind: 3, hours: 30 } })).act, null);
t('DS-1151 AC1 a record left from an earlier PR is not carried', decideOwner(snap({ promotion: { pr: 41, owner: { ...a1.record, owner: 'someone' } } })).record.owner, 'driver');

// AC2: a feature epic's promotion PR with no owner is the driver's; an owner already recorded stays.
t('DS-1151 AC2 no owner: the driver records itself', a1.record.owner, 'driver');
t('DS-1151 AC2 an owner recorded stays', decideOwner(snap({ promotion: { pr: 40, owner: { ...a1.record, owner: 'ben' } } })).record.owner, 'ben');

// AC3: a base behind main by more than half its lag cap is synced.
const lagging = decideOwner(snap({ lag: { behind: 4, hours: 13 } }));
t('DS-1151 AC3 past half the cap: sync', [lagging.act, lagging.record.next], ['sync', 'sync feat/x with main']);
t('DS-1151 AC3 within half the cap: no sync', decideOwner(snap({ lag: { behind: 4, hours: 11 } })).act, null);
t('DS-1151 AC3 a running base gate syncs it itself', decideOwner(snap({ lag: { behind: 4, hours: 13 }, gateBusy: true })).act, null);
t('DS-1151 AC3 a lag unread takes no step', decideOwner(snap({ lag: null })).act, null);
// A fetch that failed leaves the lag unread: the step recorded stands, its since too, and nothing is taken.
const syncDue = { ...a1.record, next: 'sync feat/x with main', since: iso(NOW - 5 * H) };
const unreadSync = decideOwner(snap({ lag: null, green: true, gatePassed: true, promotion: { pr: 40, owner: syncDue } }));
t('DS-1151 AC3 a lag unread keeps a recorded sync step and its since', [unreadSync.act, unreadSync.record.next, unreadSync.record.since, unreadSync.changed], [null, syncDue.next, syncDue.since, false]);
const unreadFix = { ...a1.record, next: conflictStep('feat/x', 'main').next, since: iso(NOW - 5 * H) };
const unreadConflict = decideOwner(snap({ lag: null, green: true, gatePassed: true, promotion: { pr: 40, owner: unreadFix } }));
t('DS-1151 AC4 a lag unread keeps a recorded conflict step and its since', [unreadConflict.act, unreadConflict.record.next, unreadConflict.record.since, unreadConflict.changed], [null, unreadFix.next, unreadFix.since, false]);
t('DS-1151 AC5 a lag unread never undrafts, even green with the gate passed', decideOwner(snap({ lag: null, green: true, gatePassed: true })).act, null);

// AC4: a sync that conflicts is the conflict-fix worker's, and the driver takes no step over it.
const fixing = decideOwner(snap({ lag: { behind: 4, hours: 30 }, baseFix: true }));
t('DS-1151 AC4 an open conflict fix is the next step, and nothing else runs', [fixing.act, fixing.record.next], [null, 'a conflict-fix worker merges main into feat/x']);
// A sync the driver saw conflict, before the pass records its fix: the step stays the fix's, and its since stands.
const conflicted = { ...a1.record, next: conflictStep('feat/x', 'main').next, since: iso(NOW - 5 * H) };
const sticky = decideOwner(snap({ lag: { behind: 4, hours: 30 }, promotion: { pr: 40, owner: conflicted } }));
t('DS-1151 AC4 a conflicted sync is not tried again while the base still lags', [sticky.act, sticky.record.next, sticky.record.since, sticky.changed], [null, conflicted.next, conflicted.since, false]);
t('DS-1151 AC6 a conflicted sync nobody fixes goes stale at a day', decideOwner(snap({ lag: { behind: 4, hours: 50 }, promotion: { pr: 40, owner: { ...conflicted, since: iso(NOW - 24 * H) } } })).stale, true);
const caughtUp = decideOwner(snap({ promotion: { pr: 40, owner: conflicted } }));
t('DS-1151 AC4 once the base is current the conflict step goes', [caughtUp.record.next, caughtUp.record.since], ['the base gate passes at its head', iso(NOW)]);

// AC5: green with the base gate passed at its head: undrafted.
t('DS-1151 AC5 green and gate passed: undraft', decideOwner(snap({ green: true, gatePassed: true })).act, 'undraft');
t('DS-1151 AC5 green without the base gate: no', decideOwner(snap({ green: true })).act, null);
t('DS-1151 AC5 gate passed, not green: waits on its checks', decideOwner(snap({ gatePassed: true })).record.next, 'its checks go green at its head');
t('DS-1151 AC5 children still to merge: not yet', decideOwner(snap({ green: true, gatePassed: true, childrenDone: false })).act, null);
t('DS-1151 AC5 out of draft and green: the person merges it', decideOwner(snap({ green: true, gatePassed: true, pr: { state: 'OPEN', isDraft: false, head: HEAD } })).record.next, 'a person merges it');

// DS-1152: merging an out-of-draft green promotion PR, pinned to its head and target.
const OLD = 'e'.repeat(40);
const ready = (o = {}) => snap({ green: true, gatePassed: true, pr: { state: 'OPEN', isDraft: false, head: HEAD, base: 'main' }, ...o });
const ok = (o) => { const d = decideOwner(ready(o)); return [d.act, d.by ?? null, d.record.next, d.record.gate ?? null]; };
const appr = (o = {}) => ({ pr: 40, head: HEAD, target: 'main', by: 'ben', at: iso(NOW), ...o });
t('rows: Promotion merge is yes only at yes', [mergeOn('yes'), mergeOn(' Yes (ok)'), mergeOn('no'), mergeOn(null), mergeOn('maybe')], [true, true, false, false, false]);
t('rows: Main deploys production is off only at no', [prodOff('no'), prodOff('yes'), prodOff(null), prodOff('TODO')], [true, false, false, false]);
t('DS-1152 AC1 merge yes, prod no, green: the driver merges it on the row', ok({ merge: true, prodOff: true }), ['merge', 'standing', 'the merge driver merges it', null]);
t('DS-1152 AC1 negative: a draft is undrafted first, never merged', decideOwner(snap({ green: true, gatePassed: true, merge: true, prodOff: true })).act, 'undraft');
t('DS-1152 AC1 negative: red is never merged', ok({ merge: true, prodOff: true, green: false })[0], null);
t('DS-1152 AC1 negative: into a branch other than the default it needs an approval', ok({ merge: true, prodOff: true, pr: { state: 'OPEN', isDraft: false, head: HEAD, base: 'release' } }), [null, null, 'a person approves merging it at its head', 'prod']);
t('DS-1152 AC6 merge unset: the person merges it, as today', ok({ prodOff: true }), [null, null, 'a person merges it', null]);
t('DS-1152 AC6 merge unset: an approval merges nothing', ok({ approval: appr() })[0], null);
t('DS-1152 AC5 prod yes, no approval: waits on the person, nothing merges', ok({ merge: true }), [null, null, 'a person approves merging it at its head', 'prod']);
t('DS-1152 AC5 the record names the target', decideOwner(ready({ merge: true })).record.target, 'main');
const gateRec = { ...decideOwner(ready({ merge: true })).record, since: iso(NOW - 48 * H) };
t('DS-1152 AC5 the prod gate is one item from the start, never a stale-owner one', [prodGateOf({ promotion: { pr: 40, owner: gateRec } })?.head, staleOwner({ promotion: { pr: 40, owner: gateRec } }, NOW)], [HEAD, null]);
t('DS-1152 AC5 no prod-gate item in shadow', prodGateOf({ promotion: { pr: 40, owner: { ...gateRec, mode: 'shadow' } } }), null);
t('DS-1152 AC3 an approval at its head and target: merged on it', ok({ merge: true, approval: appr() }), ['merge', 'approval', 'the merge driver merges it at the head you approved', null]);
t('DS-1152 AC3 an approval of another target: refused', ok({ merge: true, approval: appr({ target: 'release' }) })[0], null);
t('DS-1152 AC3 an approval of another PR: refused, and not void for this one', [ok({ merge: true, approval: appr({ pr: 39 }) })[0], voidApproval(appr({ pr: 39 }), 40, HEAD, 'main')], [null, null]);
t('DS-1152 AC3 a head that is not a full sha never matches', approvalCovers(appr({ head: 'c'.repeat(9) }), 40, 'c'.repeat(9), 'main'), false);
t('DS-1152 AC1 the record hands the merge to the merge path, naming its grant', [decideOwner(ready({ merge: true, prodOff: true })).record.merge, decideOwner(ready({ merge: true, approval: appr() })).record.merge, decideOwner(ready({ merge: true })).record.merge], ['standing', 'approval', undefined]);
t('DS-1152 C3 holds its children carried into the base leave it to a person, even on the row', ok({ merge: true, prodOff: true, carried: ['T-1 (#9): infra'] }), [null, null, 'a person merges it: its children carried §4 Merge holds into feat/x', null]);
t('DS-1152 Bea epic PR, merge yes, prod yes: waits on the approval', decideOwner(ready({ feature: false, merge: true })).record.gate, 'prod');
t('DS-1152 Bea epic PR, merge yes, prod no: merges as before', decideOwner(ready({ feature: false, merge: true, prodOff: true })).record.next, 'the merge driver merges it');
t('DS-1152 Bea epic PR, merge unset: as before, whatever prod says', [decideOwner(ready({ feature: false })).record.next, decideOwner(ready({ feature: false })).record.gate], ['the merge driver merges it', undefined]);
// mergeCovered: the merge path's own check before each merge (promotion-owner.mjs covers).
const mc = (o = {}) => { const c = mergeCovered({ kind: 'promotion', pr: 40, head: HEAD, target: 'main', source: 'main', mode: 'on', merge: true, prodOff: false, approval: null, ...o }); return [c.ok, c.by]; };
t('DS-1152 covers AC1 on the row: merge yes, prod no, into the default branch', mc({ prodOff: true }), [true, 'standing']);
t('DS-1152 covers AC1 negative: the row never covers another target', mc({ prodOff: true, target: 'release' }), [false, null]);
t('DS-1152 covers AC3 an approval of this head and target', mc({ approval: appr() }), [true, 'approval']);
t('DS-1152 covers AC3/AC4 a moved head or target is refused', [mc({ approval: appr(), head: OLD })[0], mc({ approval: appr(), target: 'release' })[0]], [false, false]);
t('DS-1152 covers AC5 prod yes, no approval: refused', mc(), [false, null]);
t('DS-1152 covers AC6 merge no, or the owner not on: a promotion PR is refused, an epic PR merges as before', [mc({ merge: false, prodOff: true })[0], mc({ mode: 'shadow', prodOff: true })[0], mc({ kind: 'epic', merge: false })], [false, false, [true, 'as before']]);
t('DS-1152 covers carried holds: a promotion PR is refused on the row too', mc({ prodOff: true, carried: ['T-1 (#9): infra'] }), [false, null]);
t('DS-1152 covers says the approval is void, naming the head it was for', /your approval at eeeeeeeee into main is void/.test(mergeCovered({ kind: 'promotion', pr: 40, head: HEAD, target: 'main', source: 'main', mode: 'on', merge: true, prodOff: false, approval: appr({ head: OLD }) }).why), true);
t('DS-1152 L1 approve needs the head and target shown', [approve('40', null, null, { err: () => {} }), approve('40', 'c'.repeat(9), 'main', { err: () => {} }), approve('40', HEAD, '', { err: () => {} })], [2, 2, 2]);
t('approvalCovers: the exact PR, head and target', [approvalCovers(appr(), 40, HEAD, 'main'), approvalCovers(appr(), '40', HEAD, 'main'), approvalCovers(appr(), 40, OLD, 'main'), approvalCovers(appr(), 40, HEAD, 'dev'), approvalCovers(null, 40, HEAD, 'main')], [true, true, false, false, false]);
const moved2 = decideOwner(ready({ merge: true, approval: appr({ head: OLD }) }));
t('DS-1152 AC4 the head moved since the approval: void, nothing merges, asked again', [!!voidApproval(appr({ head: OLD }), 40, HEAD, 'main'), moved2.act, moved2.record.gate], [true, null, 'prod']);
t('DS-1152 AC4 a moved target voids it too', !!voidApproval(appr({ target: 'release' }), 40, HEAD, 'main'), true);
t('DS-1152 AC4 a matching approval is not void, in any case', [voidApproval(appr(), 40, HEAD, 'main'), voidApproval(appr({ head: HEAD.toUpperCase() }), 40, HEAD, 'main')], [null, null]);
t('DS-1152 AC4 the item names the void approval', prodGateOf({ promotion: { pr: 40, owner: gateRec }, promotion_approval: appr({ head: OLD }) })?.voided?.head, OLD);
t('DS-1152 AC4 the item names no approval that still matches', prodGateOf({ promotion: { pr: 40, owner: gateRec }, promotion_approval: appr() })?.voided, null);
t('DS-1152 a lag unread keeps the gate it recorded', decideOwner(ready({ merge: true, lag: null, promotion: { pr: 40, owner: gateRec } })).record.gate, 'prod');

// AC6: an owner that has not moved its state for 24 hours is one item naming owner and next.
const old = { ...a1.record, since: iso(NOW - OWNER_STALE_H * H) };
t('DS-1151 AC6 a day unmoved is stale', decideOwner(snap({ promotion: { pr: 40, owner: old } })).stale, true);
t('DS-1151 AC6 under a day is not', decideOwner(snap({ promotion: { pr: 40, owner: { ...old, since: iso(NOW - 23 * H) } } })).stale, false);
t('DS-1151 AC6 in shadow it raises nothing', decideOwner(snap({ mode: 'shadow', promotion: { pr: 40, owner: { ...old, mode: 'shadow' } } })).stale, false);
const childWait = decideOwner(snap({ childrenDone: false, promotion: { pr: 40, owner: { ...old, next: 'children merge into feat/x', owned: false } } }));
t('DS-1151 AC6 children still to merge are not the owner\'s step', childWait.stale, false);
const q = (o) => ({ base: 'feat/x', promotion: { pr: 40, owner: o } });
t('DS-1151 AC6 the item names the owner and the next step', staleOwner(q(old), NOW), { ...old, hours: 24 });
t('DS-1151 AC6 no item under a day', staleOwner(q({ ...old, since: iso(NOW - H) }), NOW), null);
t('DS-1151 AC6 no item in shadow', staleOwner(q({ ...old, mode: 'shadow' }), NOW), null);
t('DS-1151 AC6 no item for a record of another PR', staleOwner({ promotion: { pr: 41, owner: old } }, NOW), null);
t('DS-1151 AC6 no item once merged', staleOwner({ promotion: { pr: 40, merged_at: iso(NOW), owner: old } }, NOW), null);
t('DS-1151 AC6 no item once feature mode records it merged', staleOwner({ promotion: { pr: 40, merged: [{ pr: 40 }], owner: old } }, NOW), null);
t('DS-1151 AC6 not owned: no item', staleOwner(q({ ...old, owned: false }), NOW), null);

// AC5's green is the base gate's read of the PR's checks (promotionRed, as base-gate.mjs finish counts them).
const run = (name, conclusion) => ({ name, status: 'COMPLETED', conclusion });
const lists = { required: ['Unit tests'], stateChecks: [] };
t('DS-1151 AC5 a red required check is red', promotionRed({ isDraft: true, statusCheckRollup: [run('Unit tests', 'FAILURE')] }, lists), { red: ['Unit tests'], draft: true });
t('DS-1151 AC5 a passing required check is green', promotionRed({ isDraft: true, statusCheckRollup: [run('Unit tests', 'SUCCESS')] }, lists).red, []);
t('DS-1151 AC5 a red check not required is not counted', promotionRed({ isDraft: false, statusCheckRollup: [run('preview', 'FAILURE')] }, lists), { red: [], draft: false });
t('DS-1151 AC6 the log line names owner and step', staleLine(old, 'feat/x', 'main', NOW),
  '#40 promotion PR (feat/x → main) STALE: its owner, the merge driver, has not moved it for 24 hours; next: the base gate passes at its head — needs-you lists it');

// The base-sync lock: a second sync waits or skips while one holds it.
const state = scratch('promotion-owner-');
let inner = null;
const outer = withBaseSyncLock(state, 'feat/x', () => { inner = withBaseSyncLock(state, 'feat/x', () => 'ran', { waitMs: 0 }); return 'outer'; });
t('lock: the holder runs', outer, 'outer');
t('lock: a second sync meanwhile does not run', inner?.reason, 'error');
t('lock: free again after', withBaseSyncLock(state, 'feat/x', () => 'again', { waitMs: 0 }), 'again');

// Read again under the lock: a gate started after the loop's first read, which tests after it lets the
// lock go, keeps the driver out of the base worktree.
t('DS-1151 AC3 a running gate seen under the lock keeps the driver out', baseBusy({ gate: { state: 'running' } }), 'the base gate is running in the base worktree');
t('DS-1151 AC3 an open base fix seen under the lock keeps the driver out', baseBusy({ base_fix: { running: true } }), 'a base conflict fix is open');
t('DS-1151 AC3 a finished gate leaves the worktree free', baseBusy({ gate: { state: 'passed' }, base_fix: null }), null);
t('DS-1151 AC3 a live pass, which may be spawning a base fix, keeps the driver out', baseBusy({ gate: { state: 'passed' } }, 4242), 'a pass (pid 4242) is running, and may start a base fix in the base worktree');

// An auto-merge armed on a feature's promotion PR while its children are not all through is turned off:
// a disarm line for the driver to take, under "Promotion owner" shadow as well as on.
const unready = { pr: 3326, kind: 'promotion', base: 'feat/x', open: ['SV-2', 'SV-5'], carried: [], ready: false };
const disarmLine = `disarm\t3326\t${HEAD}\tpromotion PR, child(ren) SV-2, SV-5 not yet merged into feat/x`;
t('armed, children open, on: a disarm line for the driver, naming the open children', armedStep(unready, { armed: true, head: HEAD, mode: 'on' }), disarmLine);
t('armed, children open, shadow: the same disarm, which waits for no row', armedStep(unready, { armed: true, head: HEAD, mode: 'shadow' }), disarmLine);
t('armed, children open, off: nothing', armedStep(unready, { armed: true, head: HEAD, mode: 'off' }), null);
t('nothing armed: nothing', armedStep(unready, { armed: false, head: HEAD, mode: 'on' }), null);
t('armed, every child through: left alone', armedStep({ ...unready, open: [], ready: true }, { armed: true, head: HEAD, mode: 'on' }), null);
t('an epic PR is not the promotion owner\'s to disarm: epic_pr holds it', armedStep({ ...unready, kind: 'epic' }, { armed: true, head: HEAD, mode: 'on' }), null);
t('no promotion PR: nothing', armedStep(null, { armed: true, head: HEAD, mode: 'on' }), null);
process.exit(fails ? 1 : 0);
