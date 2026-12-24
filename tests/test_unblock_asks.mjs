// suite: unblock map asks (what an open PR waits on, so the map offers a merge only where nothing recorded holds it)
// layer: L1
// covers: desk/bin/unblock-asks.mjs desk/bin/step-acts.mjs desk/bin/unblock-view.mjs desk/bin/desk-q-merge-holds.mjs desk/bin/desk-q-model.mjs
// buildView over in-memory batches with the merge grant's real answer, read from a throwaway config root.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-asks-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { buildView } = await import('../desk/bin/unblock-view.mjs');
const { NOBODY, prNeed, prWhy, segText } = await import('../desk/bin/desk-q-model.mjs');
const { noteOf } = await import('../desk/bin/desk-q-merge-holds.mjs');
const { mergeAsk, prAsk, prWaits } = await import('../desk/bin/unblock-asks.mjs');
const { isAct } = await import('../desk/bin/step-acts.mjs');
const { unfinishedParkText } = await import('../desk/bin/batch-state.mjs');
const { buildCall, cellCall, mergePark, unbuiltCall } = await import('../desk/bin/undraft.mjs');
const { adoptedCall, builtStuck, captureTry, draftChecksFix, driverReviewTry, fixCall, formatSyncFix } = await import('../desk/bin/fix-tries.mjs');
const { newPark, parkArgs } = await import('../desk/bin/queue-writer.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// Two repos whose config grants every merge: one lets desk undraft too, the other leaves that to the person.
const conf = (slug, ready, merge = 'yes') => { mkdirSync(join(T, 'config', 'repos', slug), { recursive: true }); writeFileSync(join(T, 'config', 'repos', slug, 'config.md'), `## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`standing-merge\` | \`${merge}\` |\n| \`pr-ready\` | \`${ready}\` |\n`); };
conf('acme__yes', 'yes'); conf('acme__asks', 'ask');
// A third lets desk undraft, but merge nothing.
conf('acme__nomerge', 'yes', 'no');

const NOW = Date.parse('2026-12-20T14:00:00.000Z'), HEAD = 'a'.repeat(40);
// A merge driver runs under the grant, with reruns: what a green PR has where desk merges it.
const DRIVEN = { ...NOBODY, releases: true, merges: true, reruns: true, rerunsRun: true, live: true };
const batch = (tickets, { repo = 'acme__yes', name = null, q = {}, ctx = DRIVEN, ...more } = {}) => ({
  repo, batch: name, stateDir: `/s/${name ?? 'std'}`, queue: `/q/${name ?? 'std'}.json`, me: 'Sam Person', triage: () => null, register: new Map(), ctx,
  q: { ...q, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }, ...more,
});
// Every root of a person's any view here gives without a code, or worded from a record that had none but
// for the two cases that mean to: what the last check reads.
const uncoded = [];
let coded = 0;
const view = (batches) => {
  const v = buildView([].concat(batches), { now: NOW, prWhy }).repos[0];
  for (const r of v.roots) if (r.authority.startsWith('person:')) { if (r.act && isAct(r.act.split(':')[0]) && !/^settle #\d+: (?!a new hold|its build)/.test(r.action)) coded++; else uncoded.push([r.key, r.action, r.act]); }
  return v;
};
const held = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge`, since: '2026-12-19T14:00:00.000Z' } });
const check = (name, conclusion = 'success', more = {}) => ({ name, status: 'completed', conclusion, ...more });
const pr = (n, extra = {}, ps = {}) => ({ state: 'done', result: { pr: n }, ...extra,
  pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', base: 'main', head: HEAD, checks: [check('tests')], head_at: '2026-12-20T08:00:00.000Z', ...ps } });
// Each root of one PR with H-1 held behind it, and of an epic PR #9 with every child merged.
const said = (v) => v.roots.map((r) => [r.action, r.who, r.desk_may_act, r.frees.startable]);
const one = (extra, ps, opts) => said(view(batch({ 'D-1': pr(7, extra, ps), 'H-1': held('D-1') }, opts)));
const epicView = (promotion, { repo = 'acme__yes', q = {}, child = {}, ...more } = {}) => view([
  batch({ 'C-1': { ...pr(3, { merged_at: '2026-12-18T08:00:00.000Z', ...child }),pr_status: { pr: 3, state: 'MERGED' } } }, { repo, name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z', ...promotion }, ...q }, ...more }),
  batch({ 'H-1': held('E-1') }, { repo })]);
const epic = (...a) => said(epicView(...a));
const mine = (action) => [[action, 'Sam Person', 'no', ['H-1']]], desks = (action) => [[action, 'desk', 'yes', ['H-1']]];

// ---- AC4: a ticket's PR the driver recorded a note against, all under a standing merge grant
{
  t('control: a green PR with nothing recorded is desk\'s to merge', one(), desks('merge #7'));
  const stale = 'stale checks: main changed pnpm-lock.yaml since #7 branched at abc123456; §3 pr-update-branch is no, so a person updates its branch';
  const design = 'design files: adds or changes design files under docs/design/, which live on refs/desk/designs: docs/design/a.html';
  t('AC4 a PR held for stale checks is the person\'s, whose branch update it needs', one({ merge_blocked: stale }), mine(`update the branch of #7: ${stale}`));
  t('AC4 so is one held for design files', one({ merge_blocked: design }), mine(`take the design files out of #7: ${design}`));
  t('AC4 so is one under a note no reader knows', one({ merge_blocked: 'a new hold: nobody has named this one' }), mine('settle #7: a new hold: nobody has named this one'));
  const behind = 'behind main; §3 pr-update-branch is no';
  t('AC4 one behind its base that only a person updates is theirs, until GitHub no longer reads it behind', ['BEHIND', 'UNKNOWN', null, 'CLEAN'].map((mergeState) => one({ merge_blocked: behind }, { mergeState })), [...Array(3).fill(mine(`update the branch of #7: ${behind}`)), desks('merge #7')]);
  const stalled = { pr: 7, head: HEAD, why: 'read live it is clean and green, and the driver still does not merge it', since: '2026-12-20T09:00:00.000Z' };
  t('AC4 a merge stall is the person\'s over a wait of desk\'s', one({ merge_stall: stalled, merge_blocked: 'merge unconfirmed: gh pr merge did not return' }), mine(`merge #7: ${stalled.why}`));
  t('AC4 a PR recorded as a merge stall is the person\'s to merge, until its head moves', [one({ merge_stall: stalled }), one({ merge_stall: { ...stalled, head: 'b'.repeat(40) } })], [mine(`merge #7: ${stalled.why}`), desks('merge #7')]);
  t('a stale checks note left while its new checks run asks nothing', one({ merge_blocked: stale }, { checks: [{ name: 'tests', status: 'in_progress' }] }), desks('merge #7'));
  t('a red PR a worker still repairs is desk\'s first, whatever the note', one({ merge_blocked: design }, { checks: [check('tests', 'failure')] }), desks('clear #7 (failing checks)'));
  const row = prNeed({ tickets: {} }, { key: 'D-1', ...pr(7, { merge_blocked: stale }) }, DRIVEN, null);
  t('desk-q says the same: the row needs the person, and promises no merge', [row.k, row.why.code, segText(row.segs)], ['needs', 'blocked', `${stale} · update its branch from its base`]);
  // Every note the driver writes is known by what it asks, so none is left to the catch-all unseen: each
  // queue_note call's, and those `behind` passes it as $note (its default, and its callers' sixth argument).
  const driver = readFileSync(join(HERE, '..', 'desk', 'bin', 'merge-driver.sh'), 'utf8');
  const args = [...driver.matchAll(/\bqueue_note "\$\w+" ("(?:[^"\\]|\\.)*"|\S+)/g)].map((m) => m[1]);
  const notes = [...args.filter((a) => /^"[^$]/.test(a)).map((a) => a.slice(1, -1)), .../note="\$\{6:-([^}]+)\}/.exec(driver).slice(1),
    ...[...driver.matchAll(/\bbehind "\$1" "\$2" "\$3" "[^"]*" "[^"]*" \\\n\s*"([^"]*)"/g)].map((m) => m[1])];
  t('each note the merge driver writes has an act of its own', [notes.length, args.filter((a) => !/^"[^$]/.test(a)).sort(), notes.filter((n) => noteOf(n).act === 'look')], [14, ['"$note"', 'null', 'null'], []]);
  // A flaky required check's note, left once the check runs again or passes.
  const red = 'red on required check "tests", listed as flaky: never waived; a person merges it once it passes';
  t('AC4 a red check\'s note left on a PR no longer red asks nothing, its checks running or green', [one({ merge_blocked: red }, { checks: [{ name: 'tests', status: 'in_progress' }] }), one({ merge_blocked: red })], Array(2).fill(desks('merge #7')));
  const after = prNeed({ tickets: {} }, { key: 'D-1', ...pr(7, { merge_blocked: red, merge_after: 'S-1' }) }, { ...DRIVEN, afterKinds: () => ({ steps: ['S-1'], admit: [], order: [], gate: [] }) }, null);
  t('and desk-q says what the PR does wait on', [after.k, segText(after.segs)], ['merging', 'waits on your step S-1 · merges once it is Done in Jira']);
  t('while it is red the driver reruns it, so it is desk\'s', one({ merge_blocked: red }, { checks: [check('tests', 'failure')] }), desks('clear #7 (failing checks)'));
  const lost = 'merge unconfirmed: gh pr merge did not return in 60s at aaaaaaaaa; the next pass reads from GitHub whether it merged';
  t('a merge call that never returned is desk\'s to read again, on a ticket\'s PR or an epic\'s', [one({ merge_blocked: lost }), epic({ merge_blocked: lost })], ['#7', 'epic #9'].map((x) => desks(`clear ${x} (whether its merge went through)`)));
}
// ---- AC4: a ticket's PR that waits on something desk-q words as moving, but not to a merge
{
  t('AC4 one red only on the reviewer check the repo must fix is the person\'s, not desk\'s to clear', one({ gate_hold: { item: 'reviewer', head: HEAD, at: '2026-12-20T09:00:00.000Z' } }, { checks: [check('review-gate', 'failure')] }), mine('fix the reviewer check that holds #7'));
  const down = { ...DRIVEN, stateChecks: [{ name: 'bot-gate', kind: 'external', login: 'bot' }], outages: [{ login: 'bot', from: '2026-12-20T09:00:00.000Z' }] };
  t('AC4 so is one red only on an outside reviewer that is down', one({}, { checks: [check('bot-gate', 'failure')] }, { ctx: down }), mine('settle the outage of bot, whose review #7 waits on'));
  const asksPush = { ctx: { ...DRIVEN, required: ['ci'] }, q: { base_push_ask: { since: '2026-12-20T09:00:00.000Z' } } };
  t('AC4 so is one whose base only the person may push', one({}, { base: 'feat/x', behind: { ci: 'only main runs it' } }, asksPush), mine('allow the push of feat/x that #7 waits on'));
  t('review feedback with a try left is desk\'s to clear, not to merge', one({ merge_blocked: 'review feedback: 1 unresolved thread on a green PR, first a.ts:1 "P1 x"' }), desks('clear #7 (review feedback)'));
  t('so is a failed merged-tree check at its head, and one at an older head holds nothing', [one({ tree_check: { head: HEAD } }), one({ tree_check: { head: 'b'.repeat(40) } })], [desks('clear #7 (merged-tree check)'), desks('merge #7')]);
}
// ---- AC4: the batch's own epic PR
{
  t('control: an epic PR with nothing recorded is desk\'s to merge', epic({}), desks('merge epic #9'));
  const approval = 'approval: an approving review is required at aaaaaaaaa: a person approves it before desk merges it';
  t('AC4 one that needs an approving review is the person\'s to approve', epic({ merge_blocked: approval }), mine(`approve epic #9: ${approval}`));
  t('AC4 one under a merge hold is theirs', epic({ merge_blocked: 'merge hold: infra — terraform/**' }), mine('settle the merge hold of epic #9: merge hold: infra — terraform/**'));
  t('AC4 one that fails the merged-tree check is theirs', epic({ merge_blocked: 'merged-tree check: two heads' }), mine('fix the merged-tree check of epic #9: merged-tree check: two heads'));
  const stuck = { pr: 9, head: HEAD, why: 'no clean review after 2 review tries', tried: 2, since: '2026-12-20T09:00:00.000Z' };
  t('AC4 a draft out of review tries is theirs to settle', epic({ review_stuck: stuck }), mine('settle the review of epic #9: no clean review after 2 review tries'));
  t('once they accept its gaps, one more try is desk\'s, and an earlier PR\'s record is not this one\'s', [epic({ review_stuck: { ...stuck, accepted: { by: 'sam' } } }), epic({ review_stuck: { ...stuck, pr: 8 } })], [desks('clear epic #9 (one more review try)'), desks('merge epic #9')]);
  const owner = (next, more = {}) => ({ owner: { pr: 9, owner: 'pass', next, owned: true, head: HEAD, since: new Date().toISOString(), mode: 'on', ...more } });
  const draft = owner('a clean review stands at its head');
  t('a draft in review is desk\'s to clear, a note left from out of draft aside', [epic(draft), epic({ ...draft, merge_blocked: approval })], Array(2).fill(desks('clear epic #9 (a clean review stands at its head)')));
  t('AC4 where §3 leaves the undraft to the person, that is their step, but for a review try at it', [epic(draft, { repo: 'acme__asks' }), epic(draft, { repo: 'acme__asks', q: { base_fix: { running: 's-1' } } })], [mine('undraft epic #9: once a clean review stands at its head'), desks('clear epic #9 (a clean review stands at its head)')]);
  // What the pass keeps in draft for the person, its review clean or not (pass/promotion-pr.mjs personStep).
  const infra = { child: { promotion_hold: 'infra — terraform/**' } }, trying = { q: { base_fix: { running: 's-1' } } };
  t('AC4 a draft whose children carried merge holds is the person\'s, naming them, though desk may undraft', epic(draft, infra), mine('settle the merge hold of epic #9: C-1 (#3): infra — terraform/**'));
  t('AC4 so is one no merge driver merges', epic(draft, { repo: 'acme__nomerge' }), mine('merge epic #9: no merge driver merges it'));
  t('AC4 with no owner recorded it is still a draft: the person\'s where they undraft it, or it is kept for them, and not once the pass took it out',
    [epic({}, { repo: 'acme__asks' }), epic({}, infra), epic({ ready_by_pass: true }, { repo: 'acme__asks' })], [mine('undraft epic #9: once a clean review stands at its head'), mine('settle the merge hold of epic #9: C-1 (#3): infra — terraform/**'), desks('merge epic #9')]);
  t('AC4 a push of its base the person is asked for is that approval, as on a ticket\'s PR, with an owner recorded or none', [owner('its checks go green at its head'), {}].map((p) => epicView(p, { q: { base_push_ask: { since: '2026-12-20T09:00:00.000Z' } } }).roots.map((r) => [r.act, r.action])), Array(2).fill([['base-push:epic/E-1', 'allow the push of epic/E-1 that epic #9 waits on']]));
  t('a review try running on either is still desk\'s', [epic(draft, { ...infra, ...trying }), epic(draft, { repo: 'acme__nomerge', ...trying })], Array(2).fill(desks('clear epic #9 (a clean review stands at its head)')));
  const noted = 'red on required check "tests", listed as flaky: never waived; a person merges it once it passes';
  t('AC4 a red required check the driver noted is failing checks, and nothing once the driver reads the PR green', [epic({ merge_blocked: noted }), epic({ merge_blocked: noted, ...owner('the merge driver merges it') })], [mine(`fix or re-run the checks on epic #9: ${noted}`), desks('merge epic #9')]);
  t('AC4 one its owner has not moved for a day is the person\'s to look into', epic(owner('its checks go green at its head', { since: '2026-12-01T00:00:00.000Z' })), mine('find what holds epic #9: its checks go green at its head'));
  const dead = epicView({ merge_blocked: approval }, { driver: { state: 'dead', since: '2026-12-20T09:00:00.000Z' } });
  t('AC4 behind a stopped merge driver the approval is still a root, and neither alone frees what waits', dead.roots.map((r) => [r.key, r.who, r.frees.startable, r.frees.later]).sort(), [['#9', 'Sam Person', [], ['H-1']], ['driver E-1', 'desk', [], ['H-1']]]);
  // #7 merges after C-1, which is on the feature base alone, so it waits on that batch's promotion PR.
  const triage = (k) => (k === 'D-1' ? { blockers: [{ key: 'C-1', category: 'done', resolution: 'Done' }], blocker_needs: { 'C-1': { needs: 'merge', why: 'its API' } } } : null);
  const red = view([batch({ 'C-1': { ...pr(3, { merged_at: '2026-12-18T08:00:00.000Z' }), pr_status: { pr: 3, state: 'MERGED' } } }, { name: 'F', q: { feature: true, base: 'feat/F', promotion: { pr: 9, red: { pr: 9, checks: ['tests'], why: 'still red after 2 check tries', tried: 2 } } } }),
    batch({ 'D-1': pr(7, { merge_after: 'C-1' }), 'H-1': held('D-1') }, { q: { base: 'main' }, triage, ctx: { ...DRIVEN, afterKinds: () => ({ steps: [], admit: [], order: ['C-1'], gate: [] }) } })]);
  t('AC4 a promotion PR out of check tries is the person\'s', said(red), mine('fix or re-run the checks on #9: still red after 2 check tries'));
}
// ---- a stopped merge driver, whose batch's every open PR has a node, whatever its ticket's state
{
  const unread = { triaged: { state: 'triaged' }, parked: { state: 'parked', park: { question: 'Which name?', since: '2026-12-20T09:00:00.000Z' } }, done: { state: 'done' } };
  for (const [state, extra] of Object.entries(unread)) {
    const b = batch({ 'D-1': { ...extra, result: { pr: 7 } }, 'H-1': held('D-1') }, { driver: { state: 'dead', since: '2026-12-20T09:00:00.000Z' } });
    let v = null;
    try { v = view([b, batch({ 'Q-1': { state: 'running' }, 'H-2': held('Q-1') }, { repo: 'acme__asks' })]); } catch (e) { v = { roots: [], error: e.message }; }
    t(`a ${state} ticket whose PR has no status read builds the map, and its PR is not desk's to merge`, [v.error ?? null, v.roots.some((r) => /^merge #/.test(r.action)), prWaits(b, b.q.tickets['D-1'], '#7')], [null, false, { by: 'desk', action: 'clear #7 (its status is not read yet)' }]);
  }
}
// ---- AC3: PRs and tickets share a step by what the person does, not by which record asks it
{
  const tries = (kind) => [1, 2].map((n) => ({ try: n, kind, head: `h${n}`, base: 'main' }));
  const undraft = (act, why, action, more = {}) => [{ undraft: { call: 'person', act, why, action, pr: null, ...more } }, { isDraft: true }];
  const stuck = (act, why, checks) => [{ stuck: { why, act, head: HEAD, ...(checks ? { checks } : {}) } }, {}];
  // The same from the calls desk itself makes, as the pass records them: `u` on a draft, `c` where a PR is stuck.
  const drafted = (u) => undraft(u.act, u.why, u.action, { call: u.call });
  const spent = (c, ps = {}) => [{ stuck: { why: c.why, act: c.act, head: HEAD, ...(c.checks ? { lead: c.lead ?? null, checks: c.checks } : {}) } }, ps];
  // Each case as [what its ticket holds beside its PR, what its PR status does].
  const steps = (cases, ctx = DRIVEN) => {
    const tickets = {};
    cases.forEach(([extra, ps], i) => { tickets[`D-${i + 1}`] = pr(i + 1, extra, ps); tickets[`H-${i + 1}`] = held(`D-${i + 1}`); });
    return view(batch(tickets, { ctx })).path.map((s) => [s.action, s.items]).sort((a, b) => a[0].localeCompare(b[0]));
  };
  const all = (name, n) => [[`${name}: ${Array.from({ length: n }, (_, i) => `#${i + 1}`).join(', ')}`, Array.from({ length: n }, (_, i) => `#${i + 1}`)]];
  const clean = (n) => undraft('undraft', 'it is clean and green, and config §3 pr-ready is "ask"', `undraft #${n}`);
  t('AC3 a draft the person put back and a clean one theirs to undraft are one step', steps([[{ undraft: { call: 'held', why: 'it was put back to draft' } }, { isDraft: true }], clean(2)]), all('one round of undrafts', 2));
  const conflict = undraft('conflict', 'it has a merge conflict with its base', 'resolve the conflict on #2; it then needs a fresh review');
  t('AC3 a conflict is one step, on a ready PR, a draft or one stuck on it', steps([[{ fix_tries: tries('conflict') }, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }], conflict, stuck('conflict', 'still in conflict with main after 2 fix tries')]), all('one round of merge conflicts', 3));
  t('AC3 negative control: two drafts that need different things are two steps', steps([conflict, clean(2)]).map(([a]) => a), ['resolve the conflict on #1', 'undraft #2']);
  const wants = check('review-gate', 'failure', { error: 'This PR needs an approval: 1 protected file(s): `db/schema.prisma`' });
  const approve = [[{ merge_blocked: 'approval: an approving review is required at aaaaaaaaa' }, {}], [{ stuck: { why: 'still red after 2 fix tries', head: HEAD, checks: [{ name: 'review-gate' }] } }, { checks: [wants] }]];
  t('AC3 a missing approval is one step, noted by the driver or all that a stuck check asks', steps(approve), all('one round of PR approvals', 2));
  t('AC3 and where nothing reruns a red check that asks one', steps([[{ fix_tries: tries('checks') }, { checks: [wants] }], [{ merge_blocked: 'approval: an approving review is required' }, {}]], { ...DRIVEN, rerunsRun: false }), all('one round of PR approvals', 2));
  t('AC3 a wedged merge ref is one step, on a ready PR or a draft', steps([[{ merge_blocked: 'merge ref: no answer for 75 minutes: push a new commit' }, {}], undraft('push', 'its merge ref looks wedged', 'push a new commit to #2 (an empty one will do) for a fresh merge ref')]), all('one round of fresh merge refs', 2));
  const never = { ...DRIVEN, required: ['ci'] };
  t('AC3 a base missing from a workflow\'s trigger is one step, on a ready PR or a draft', steps([[{}, { base: 'feat/x', untriggered: { ci: 'never runs on feat/x' } }], [undraft('trigger', 'its checks are not green', 'add feat/x (or a pattern such as feat/**) to the pull_request branches of the workflow that runs "ci"')[0], { isDraft: true, base: 'feat/x' }]], never).map(([, i]) => i), [['#1', '#2']]);
  t('AC3 failing checks are one step, on a red PR, a draft or a stuck one', steps([[{ fix_tries: tries('checks') }, { checks: [check('tests', 'failure')] }], undraft('checks', 'its checks are not green: tests failed', 'fix or re-run the checks on #2', { call: 'checks' }),
    [{ stuck: { why: 'still red after 2 fix tries', head: HEAD, checks: [{ name: 'tests' }] } }, { checks: [check('tests', 'failure')] }]], { ...DRIVEN, rerunsRun: false }), all('one round of failing checks', 3));
  t('AC3 review feedback is one step, noted by the driver or stuck', steps([[{ fix_tries: tries('feedback'), merge_blocked: 'review feedback: 1 unresolved thread, first a.ts:1 "P1 x"' }, {}], stuck('feedback', 'review feedback still open after 2 fix tries: 1 unresolved thread — a.ts:1 "P1 x"')]), all('one round of review feedback', 2));
  t('AC3 a review to settle is one step, on a draft or a stuck PR', steps([undraft('settle', 'its review verdict is not clean (p2=1)', 'settle the findings or gaps on #1'), stuck('settle', 'review not clean after 2 fix tries: 1 P1')]), all('one round of reviews to settle', 2));
  t('AC3 a record with no code, from before records carried one, is a step of its own though its words match another\'s', steps([stuck(undefined, 'its build could not start'), stuck(undefined, 'its build could not start')]).map(([, i]) => i), [['#1'], ['#2']]);

  // The cases the review listed, in the words desk's own calls give them: each PR's number and files its own.
  const prOf = (n, files) => ({ number: n, head: HEAD, body: files.map((f) => `_drag ${f}_`).join(' ') });
  const uncaptured = captureTry({ fix_tries: [{ kind: 'capture', try: 1 }] }, { pr: 3, head: HEAD, files: ['c.png', 'd.png'] });
  t('AC3 (PR 1) screenshots to put in are one step, on two drafts and one whose capture try is spent',
    steps([drafted(cellCall({}, prOf(1, ['a.png']), { missingShots: () => ['a.png'] })), drafted(cellCall({ images_reported: true }, prOf(2, ['b.png']), {})), [spent(uncaptured)[0], { isDraft: true }]]), all('one round of screenshots to put in', 3));
  const verdict = (n) => `its review verdict at ${String(n).repeat(9)} is not clean (p2=1 deferred=1)`;
  const unclean = driverReviewTry({}, { pr: 2, head: HEAD, checks: [] }, { atHead: () => ({ clean: false, settle: true, why: verdict(2) }) });
  t('AC3 (PR 2) a review to settle is one step on a draft and on a ready PR with a verdict not clean', steps([undraft('settle', verdict(1), 'settle the findings or gaps on #1'), spent(unclean)]), all('one round of reviews to settle', 2));
  const red = (name) => ({ state: 'fail', failing: [{ name, runId: 5 }], pending: [], reasons: [`"${name}" failure`] });
  const builds = [{ name: 'image', command: 'make image' }], built = { command: 'make image', code: 2, tail: 'no space left' };
  const failed = buildCall(red('image'), { rerun: 'yes', builds, built: () => built }, 1, HEAD, {}), unbuilt = unbuiltCall(red('image'), { rerun: 'ask', builds }, 2, HEAD);
  t('AC3 (PR 3) a check build that failed or was not made is one step with the same failure on a ready PR',
    steps([drafted(failed), drafted(unbuilt), spent(builtStuck(failed.lead, ['image'], failed.each), { checks: [check('image', 'failure')] })]), all('one round of failing checks', 3));
  const clash = { mergeable: 'MERGEABLE', state: 'OPEN', isDraft: false, pr: 1, head: HEAD, checks: [] };
  const tree = fixCall({ tree_check: { head: HEAD, command: 'alembic heads', output: 'two heads' }, fix_tries: tries('conflict').map((x) => ({ ...x, head: HEAD })) }, clash, { base: 'main' });
  const trees = view([batch({ 'D-1': pr(1, ...spent(tree)), 'H-1': held('D-1') }), batch({ 'C-1': { ...pr(3, { merged_at: '2026-12-18T08:00:00.000Z' }), pr_status: { pr: 3, state: 'MERGED' } } }, { name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z', merge_blocked: 'merged-tree check: two heads' } } }), batch({ 'H-2': held('E-1') }, { name: 'B' })]);
  t('AC3 (PR 4) a failed merged-tree check is one step on a ticket\'s PR and an epic PR', trees.path.map((s) => [s.action, s.items]), [['one round of merged-tree checks: #9, #1', ['#9', '#1']]]);
  const moved = formatSyncFix({ fix_tries: [{ kind: 'sync', try: 1, head: HEAD }] }, { pr: 1, head: HEAD, base: 'main', why: 'main moved' });
  t('AC3 (PR 5) a branch still behind its base after a try is one step with one the driver leaves to the person', steps([spent(moved), [{ merge_blocked: 'behind main; §3 pr-update-branch is no' }, { mergeState: 'BEHIND' }]]), all('one round of branches to update', 2));
  const title = { name: 'pr-title', status: 'completed', conclusion: 'failure' }, rows = { required: ['pr-title'], advisory: [], stateChecks: [{ name: 'pr-title', kind: null }], base: 'main' };
  const ready = fixCall({}, { ...clash, checks: [title] }, rows), draft = draftChecksFix({}, { pr: 2, head: HEAD, failing: [title], checks: [title] }, rows);
  t('AC3 (PR 6) a red state check is one step on a ready PR and a draft', [ready.call, draft.call, steps([spent(ready, { checks: [title] }), [spent(draft)[0], { isDraft: true, checks: [title] }]])], ['stuck', 'stuck', all('one round of failing checks', 2)]);
  const adopted = (kind, more = {}) => spent(adoptedCall(9, { call: 'requeue', fix: { kind, what: `a ${kind} try`, ...more } }, true));
  t('AC3 (PR 7) an adopted PR with no ticket joins the others with its need', [['conflict', stuck('conflict', 'still in conflict with main')], ['checks', drafted(failed)], ['rereview', undraft('review', 'no desk-review verdict is posted on it', 'review #2 at its head')], ['review', stuck('settle', 'review not clean')], ['feedback', stuck('feedback', 'review feedback still open')], ['sync', spent(moved)]].map(([kind, other]) => steps([adopted(kind), other]).length), [1, 1, 1, 1, 1, 1]);
  const noted = 'red on required check "tests", listed as flaky: never waived; a person merges it once it passes';
  const mixed = view([batch({ 'D-1': pr(1, ...drafted(failed)), 'H-1': held('D-1') }), batch({ 'C-1': { ...pr(3, { merged_at: '2026-12-18T08:00:00.000Z' }), pr_status: { pr: 3, state: 'MERGED' } } }, { name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z', merge_blocked: noted } } }), batch({ 'H-2': held('E-1') }, { name: 'B' })]);
  t('AC3 (PR 8) a red required check on an epic PR is failing checks, as on a ticket\'s', mixed.path.map((s) => s.action), ['one round of failing checks: #9, #1']);
  const spines = ['A', 'B'].map((name, i) => batch({ [`S-${i + 1}`]: pr(i + 1, {}, { isDraft: true }), [`H-${i + 1}`]: held(`S-${i + 1}`) }, { name, q: { spine: `S-${i + 1}` } }));
  t('AC3 (PR 9) two feature spines whose specs to approve are one step', view(spines).path.map((s) => s.action), ['one round of specs to approve: #1, #2']);
  const parked = (act, q) => { const p = parkArgs(['--act', act, q]); return { state: 'parked', park: newPark(p.question, '2026-12-20T10:00:00.000Z', p.kind, p.lacks, p.act) }; };
  const wedged = parked('requeue', 'wedged — no output for 90 minutes, worker stopped (session s-1). Requeue it with queue.mjs requeue W-1'), short = parked('requeue', 'its worker finished at Stage 4 with PR #5 still open: not recorded done. Requeue it to resume at Stage 4');
  t('AC3 (ticket 1) tickets desk parked to be requeued are one step, whatever stopped them', view(batch({ 'W-1': wedged, 'W-2': short, 'H-1': held('W-1'), 'H-2': held('W-2') })).path.map((s) => s.action), ['one round of requeues: W-1, W-2']);
  const ask = mergePark({ kind: 'pr-merged', pr: 5 }, () => ({ state: 'OPEN', number: 5, head: HEAD, checks: [check('tests')] }), { verdict: () => ({ clean: true }), ready: 'ask', merge: { by: 'config' } });
  t('AC3 (ticket 2) undrafting a parked ticket\'s PR is one step with a draft theirs to undraft', view(batch({ 'M-1': parked(ask.act, ask.question), 'D-1': pr(1, ...clean(1)), 'H-1': held('M-1'), 'H-2': held('D-1') })).path.map((s) => s.action), ['one round of undrafts: M-1, #1']);
  const others = { 'S-1': parked('spine', 'spine specs ready: approve it'), 'S-2': parked('spine', 'spine specs ready: approve it too'), 'L-1': parked('links', 'run desk-jira link A-1'), 'L-2': parked('links', 'run desk-jira link B-1') };
  t('AC3 spines parked for approval are one step, and so are tickets parked on links to make', view(batch(others)).path.map((s) => s.action).sort(), ['one round of links to make: L-1, L-2', 'one round of specs to approve: S-1, S-2']);
  const untriaged = (key, lane) => ({ lane, state: 'parked', park: { question: unfinishedParkText(key), since: '2026-12-20T10:00:00.000Z' } });
  t('tickets whose last triage did not finish are one step, to drop and triage afresh, whatever their lane', view(batch({ 'T-1': untriaged('T-1', 'A'), 'T-2': untriaged('T-2', 'C') })).path.map((s) => [s.action, s.who]), [['one round of tickets to drop and triage afresh: T-1, T-2', 'Sam Person']]);
  t('and alone it says so',view(batch({ 'M-1': parked(ask.act, ask.question) })).path.map((s) => s.action), ['undraft and merge the PR of M-1']);
  const closed = pr(1, {}, { state: 'CLOSED' });
  t('AC3 a failed ticket and one whose PR was closed unmerged are one step', view(batch({ 'F-1': { state: 'failed' }, 'D-1': closed })).path.map((s) => [s.action.split(':')[0], [...s.items].sort()]), [['one round of requeue or drop', ['D-1', 'F-1']]]);
  const capacity = { state: 'parked', park: { kind: 'capacity', question: 'held for capacity', since: '2026-12-20T10:00:00.000Z' } };
  t('AC3 tickets held for capacity are one step', view(batch({ 'K-1': capacity, 'K-2': capacity, 'H-1': held('K-1'), 'H-2': held('K-2') })).path.map((s) => s.action), ['one round of releases: K-1, K-2']);
}

// ---- AC3: no step of a person's is without a code
{
  const read = (f) => readFileSync(join(HERE, '..', 'desk', 'bin', f), 'utf8');
  // Where a step is recorded, each call that puts one to the person says its code beside the call.
  const makers = ['undraft.mjs', 'fix-tries.mjs', 'dispute-judge.mjs', 'pass/undraft.mjs', 'pass/undraft-run.mjs', 'pass/evidence-failures.mjs'];
  const made = makers.flatMap((f) => read(f).split('\n').filter((l) => !/^\s*\/\//.test(l)).flatMap((l) => [...l.matchAll(/[{,] ?call: '(?:person|stuck)'(.{0,12})|^\s*call: 'person'(.{0,12})/g)].map((m) => [f, m[1] ?? m[2]])));
  t('AC3 every call that puts a PR to the person carries its code', [made.length > 40, made.filter(([, after]) => !after.startsWith(', act'))], [true, []]);
  const [, body] = read('undraft.mjs').split('export function undraftCall(');
  t('and undraftCall gives each of its own first', body.split('\n').filter((l) => !/^\s*\/\//.test(l)).flatMap((l) => [...l.matchAll(/\bperson\((.{0,20})/g)].map((m) => m[1])).filter((a) => !/^'[a-z]+',/.test(a)), []);
  // Each park desk itself writes in the pass, but those whose step is the ticket's own (what its specs, its
  // worktree setup or its interrupted build need) or a hold's, counted by file: a new one says its code.
  const passes = readdirSync(join(HERE, '..', 'desk', 'bin', 'pass')).filter((f) => f.endsWith('.mjs')).map((f) => `pass/${f}`);
  const parks = [...passes, 'pass.mjs'].flatMap((f) => read(f).split('\n').filter((l) => !/^\s*\/\//.test(l) && /\bq\('park', |yield \{ type: 'park(?:-ask)?',|push\(\{ type: 'park',/.test(l) && !/\bact\b|'--act'|kindArgs\(/.test(l)).map(() => f));
  t('AC3 every other park of desk\'s carries its code', Object.fromEntries([...new Set(parks)].sort().map((f) => [f, parks.filter((x) => x === f).length])),
    { 'pass.mjs': 4, 'pass/advance.mjs': 2, 'pass/cloud-advance.mjs': 1, 'pass/parks.mjs': 3, 'pass/spawn-loop.mjs': 3 });
  t('and every code written there is one there is', [...new Set(makers.flatMap((f) => [...read(f).matchAll(/\bact: '([a-z-]+)'|\bperson\('([a-z-]+)',/g)].map((m) => m[1] ?? m[2])))].filter((a) => !isAct(a)), []);
  // Each reason desk-q gives for a PR needing the person, but the three whose record says the code, and a closed one.
  const codes = [...new Set([...read('desk-q-model.mjs').matchAll(/needs\(\{ code: '([a-z-]+)'/g)].map((m) => m[1]))].filter((c) => !['blocked', 'draft', 'stuck', 'closed'].includes(c));
  t('AC3 every reason desk-q gives for a PR has a code of its own', [codes.length > 10, codes.filter((code) => prAsk('#7', null, { code }).act.startsWith('look'))], [true, []]);
  t('AC3 and every step of a person\'s in the views above has one', [uncoded, coded > 60, mergeAsk('#7').act], [[], true, 'merge']);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
