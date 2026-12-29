// suite: pass phase: PR status (each done ticket's PR read, merges recorded, the lists the steps after it use)
// layer: L1
import {
  decidePrStatus,
  followState,
} from '../desk/bin/pass/pr-status.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
// A generator decision's actions, each yield given back what `answer` returns for it.
const drive = (steps, answer) => { const acts = []; for (let r = steps.next(); !r.done; r = steps.next(answer(r.value))) acts.push(r.value); return acts; };

const PASS_AT = '2026-11-19T10:00:00.000Z';
const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x]));
const snap = (list, fields = {}) => ({ tickets: byKey(list), dry: false, passAt: PASS_AT, ...fields });
const done = (key, pr, fields = {}) => ({ key, state: 'done', result: { pr }, ...fields });
const status = (pr, state, fields = {}) => ({ pr, state, isDraft: false, merged_at: null, base_head: 'b1', ...fields });
// Answers each read from `reads` (by PR number), each merged with a record, each set with true.
const answers = (reads = {}) => (a) => {
  if (a.type === 'read-pr') return reads[a.pr] ?? null;
  if (a.type === 'merged') return `merged_at=${a.at ?? PASS_AT}`;
  if (a.type === 'set') return true;
  if (a.type === 'follow-on') return { ok: true };
  return undefined;
};
const run = (s, reads) => drive(decidePrStatus(s), answers(reads));
const ofType = (acts, type) => acts.filter((a) => a.type === type);
const lists = (acts) => acts.at(-1);

// ---- a done ticket's PR that is not its own: parked where it is read, in no list a later step works from
{
  const mine = (key, fields = {}) => done(key, 70, { branch: `fix/${key}`, ...fields });
  const read = (fields) => ({ 70: status(70, 'OPEN', { branch: 'fix/F', author: 'me', ...fields }) });
  const epic = run(snap([mine('F')], { logins: 'me' }), read({ branch: 'epic/E', author: 'alice', reopen: { tests: 'x' } }));
  t('a PR on another branch parks its ticket, naming why', ofType(epic, 'park')[0]?.question?.startsWith("its PR #70 is not its own: PR #70 is on branch epic/E, not F's branch fix/F."), true);
  t('and its park carries the drop act code', ofType(epic, 'park')[0]?.act, 'drop');
  t('it is in no draft, ready, reopen list and records no status', j([lists(epic).drafts.length, lists(epic).undrafted.length, lists(epic).reopens.length, ofType(epic, 'pr-status').length]), j([0, 0, 0, 0]));
  t('the report says nothing is done to it', ofType(epic, 'out').some((a) => a.line === "PR status: F's PR #70 is not its own (PR #70 is on branch epic/E, not F's branch fix/F): parked, and nothing is done to #70"), true);
  const merged = run(snap([mine('F')], { logins: 'me' }), read({ author: 'alice', state: 'MERGED', merged_at: '2026-11-19T09:00:00Z' }));
  t('one on its branch another account opened parks it too, and its merge is not recorded as the ticket\'s', j([ofType(merged, 'park').length, ofType(merged, 'merged').length, /opened by alice, not by me/.test(ofType(merged, 'park')[0]?.question ?? '')]), j([1, 0, true]));
  const dry = run(snap([mine('F')], { logins: 'me', dry: true }), read({ branch: 'epic/E' }));
  t('a dry run parks nothing, and says it would', j([ofType(dry, 'park').length, /would park it/.test(ofType(dry, 'out')[0]?.line ?? '')]), j([0, true]));
  const own = run(snap([mine('F')], { logins: 'me,me-bot' }), read({ author: 'Me-Bot' }));
  t('its own PR is listed as before', j([ofType(own, 'park').length, lists(own).undrafted.length]), j([0, 1]));
  const kept = (state) => mine('F', { pr_status: status(70, state, { branch: 'epic/E', merged_at: state === 'MERGED' ? '2026-11-19T09:00:00Z' : null }) });
  const cachedMerged = run(snap([kept('MERGED')], { logins: 'me' }), {});
  t('a merged status kept from an earlier pass on another branch parks it too, its merge not recorded and nothing read', j([ofType(cachedMerged, 'park').length, ofType(cachedMerged, 'merged').length, ofType(cachedMerged, 'read-pr').length]), j([1, 0, 0]));
  const cachedClosed = run(snap([kept('CLOSED')], { logins: 'me' }), {});
  t('and so does a closed one, so the ticket is not left done on it', j([ofType(cachedClosed, 'park').length, lists(cachedClosed).prStates[70]]), j([1, 'CLOSED']));
  const noHandle = run(snap([mine('F')], { logins: null }), read({ author: 'alice' }));
  t('with no account configured only the branch is checked', lists(noHandle).undrafted.length, 1);
  // DS-796: recorded shipped outside its worker on a merged PR from a branch that names its key (pass.mjs
  // shippedElsewhere, or the merge driver's queue.mjs merged): that PR is its result, never parked.
  const shippedRead = { branch: 'fix/F-session', author: 'alice', state: 'MERGED', merged_at: '2026-11-19T09:00:00Z' };
  const shipped = run(snap([mine('F', { shipped_pr: 70, merged_at: '2026-11-19T09:00:01Z' })], { logins: 'me' }), read(shippedRead));
  t('DS-796 a merged PR its ticket was recorded shipped on is not parked as not its own, and its status is kept', j([ofType(shipped, 'park').length, ofType(shipped, 'pr-status').length, lists(shipped).prStates[70]]), j([0, 1, 'MERGED']));
  const shippedKept = run(snap([mine('F', { shipped_pr: 70, merged_at: '2026-11-19T09:00:01Z', pr_status: status(70, 'MERGED', { branch: 'fix/F-session', merged_at: '2026-11-19T09:00:00Z' }) })], { logins: 'me' }), {});
  t('DS-796 nor is one kept from an earlier pass', ofType(shippedKept, 'park').length, 0);
  const shippedOpen = run(snap([mine('F', { shipped_pr: 70 })], { logins: 'me' }), read({ ...shippedRead, state: 'OPEN', merged_at: null }));
  t('DS-796 but shipped_pr does not let an open PR on another branch through', ofType(shippedOpen, 'park').length, 1);
  const otherShipped = run(snap([mine('F', { shipped_pr: 69 })], { logins: 'me' }), read(shippedRead));
  t('DS-796 nor a merged PR other than the one it was recorded shipped on', ofType(otherShipped, 'park').length, 1);
}

// ---- AC1: a merged PR with no merged time recorded
{
  const acts = run(snap([done('A', 11)]), { 11: status(11, 'MERGED', { merged_at: '2026-11-19T09:00:00Z' }) });
  t('AC1 a done ticket whose PR merged, with no merged_at, gets one merged record', j(ofType(acts, 'merged')), j([{ type: 'merged', key: 'A', pr: 11, at: '2026-11-19T09:00:00Z' }]));
  t('AC1 its merge is a report line', j(ofType(acts, 'out').map((a) => a.line)), j(['merge recorded: A (PR #11): merged_at=2026-11-19T09:00:00Z']));
  t('AC1 and is in the merges the metrics count', lists(acts).merges.length, 1);
  t('AC1 its status is kept on the ticket', j(ofType(acts, 'pr-status').map((a) => a.key)), j(['A']));
}
// ---- a finished review try's round is marked on the status kept from the first read after it
{
  const fix = { kind: 'rereview', try: 1, of: 2, pr: 12, head: 'h1', what: 'review its head', at: '2026-11-19T09:00:00.000Z', finished: '2026-11-19T09:30:00.000Z' };
  const read = { 12: status(12, 'OPEN', { head: 'h1', checks: [{ workflow: 'ci', name: 'tests', status: 'completed', conclusion: 'SUCCESS' }], review_mark: { n: 1, at: '2026-11-19T09:20:00Z' } }) };
  const seenOf = (acts) => ofType(acts, 'pr-status').map((a) => a.seen ?? null);
  t('DS-1834 the kept status carries the round as first read after the try ended', j(seenOf(run(snap([done('R', 12, { fix })]), read))),
    j([{ head: 'h1', checks: ['ci/tests=success'], reviews: { n: 1, at: '2026-11-19T09:20:00Z' } }]));
  t('DS-1834 a round already marked is not marked again', j(seenOf(run(snap([done('R', 12, { fix: { ...fix, seen: { head: 'h1', checks: [], reviews: null } } })]), read))), j([null]));
  t('DS-1834 a try that was not a review marks none', j(seenOf(run(snap([done('R', 12, { fix: { ...fix, kind: 'fix' } })]), read))), j([null]));
  t('DS-1834 a dry run marks none', j(seenOf(run(snap([done('R', 12, { fix })], { dry: true }), read))), j([null]));
}
{
  // Recorded merged, merged_at missing on the ticket: the kept status is used, not read again.
  const kept = status(12, 'MERGED', { merged_at: '2026-11-18T09:00:00Z' });
  const acts = run(snap([done('B', 12, { pr_status: kept })]));
  t('a kept merged status with its time records the merge without a read', j(acts.filter((a) => a.type === 'read-pr' || a.type === 'merged').map((a) => a.type)), j(['merged']));
  t('the merged record carries the kept time', ofType(acts, 'merged')[0].at, '2026-11-18T09:00:00Z');
}

{
  // A reworked ticket keeps its first merged_at: its later PR merged by hand is recorded, so the merge owes
  // the tracker Done step (queue.mjs merged), while one whose merge already names this PR is not again.
  const later = done('L', 15, { merged_at: '2026-11-18T09:00:00Z', merge: { by: 'merge-driver x', pr: 14, at: '2026-11-18T09:00:00Z' } });
  const acts = run(snap([later]), { 15: status(15, 'MERGED', { merged_at: '2026-11-19T09:00:00Z' }) });
  t('DS-1216 a reworked ticket\'s later PR merged is recorded, naming that PR', j(ofType(acts, 'merged')), j([{ type: 'merged', key: 'L', pr: 15, at: '2026-11-19T09:00:00Z' }]));
  const same = done('S', 16, { merged_at: '2026-11-18T09:00:00Z', merge: { by: 'session s', pr: 16 } });
  const again = run(snap([same]), { 16: status(16, 'MERGED', { merged_at: '2026-11-18T09:00:00Z' }) });
  t('DS-1216 one whose merge already names the PR is not recorded again', ofType(again, 'merged').length, 0);
  const older = done('O', 17, { merged_at: '2026-11-18T09:00:00Z', merge: { by: 'session s', pr: 27, at: '2026-11-20T09:00:00Z' } });
  const before = run(snap([older]), { 17: status(17, 'MERGED', { merged_at: '2026-11-19T09:00:00Z' }) });
  t('DS-1216 nor an older PR merged before the merge recorded, which would replace that later record', ofType(before, 'merged').length, 0);
  // Its merge write failed once, after its MERGED status was kept: the next pass records it from that status.
  const kept = done('K', 15, { merged_at: '2026-11-18T09:00:00Z', merge: { by: 'merge-driver x', pr: 14, at: '2026-11-18T09:00:00Z' },
    pr_status: status(15, 'MERGED', { merged_at: '2026-11-19T09:00:00Z' }) });
  const retry = run(snap([kept]), {});
  t('DS-1216 a later PR whose merge write failed is recorded on the next pass from its kept status, with no read', j(retry.filter((a) => a.type === 'read-pr' || a.type === 'merged').map((a) => [a.type, a.pr])), j([['merged', 15]]));
}

// ---- AC2: a PR already recorded merged or closed is not read
{
  const merged = done('C', 13, { pr_status: status(13, 'MERGED', { merged_at: 'x' }), merged_at: 'x' });
  const closed = done('D', 14, { pr_status: status(14, 'CLOSED') });
  const acts = run(snap([merged, closed]));
  t('AC2 no read of a PR recorded merged (with merged_at) or closed', ofType(acts, 'read-pr').length, 0);
  t('AC2 and nothing is written for them', acts.filter((a) => !['prune-builds', 'lists'].includes(a.type)).length, 0);
  t('AC2 their kept states are the PR states', j(lists(acts).prStates), j({ 13: 'MERGED', 14: 'CLOSED' }));
  t('AC2 and neither keeps a check-build checkout', j(ofType(acts, 'prune-builds')[0].open), j([]));
}
{
  // Merged and recorded, but its review's post-merge criteria are not yet follow-on steps: read on.
  const owedT = done('E', 15, { merged_at: 'x', pr_status: status(15, 'MERGED', { merged_at: 'x', post_merge: [{ step: 'check prod' }] }) });
  const read = run(snap([{ ...owedT, post_merge_read: 15 }]));
  t('a merged PR whose post-merge criteria were read for it already gets no action', j(read.filter((a) => !['prune-builds', 'lists'].includes(a.type))), '[]');
  const acts = run(snap([owedT]));
  t('a merged PR owed its post-merge steps is not read again', ofType(acts, 'read-pr').length, 0);
  t('its criteria become follow-on steps in one write', j(ofType(acts, 'follow-on').map((a) => a.fields)), j([['follow_on=[{"step":"check prod","row":null,"from":"review"}]', 'post_merge_read=15']]));
  t('made only while the steps are as read, or as that write leaves them', j(ofType(acts, 'follow-on')[0].expect),
    j([followState(owedT), followState({ follow_on: [{ step: 'check prod', row: null, from: 'review' }], follow_on_done: null })]));
  t('and a merge line names them', ofType(acts, 'out')[0].line, 'merge recorded: E (PR #15): 1 criterion its review left for after the merge, now follow-on steps');
  const refused = drive(decidePrStatus(snap([owedT])), (a) => (a.type === 'follow-on' ? { ok: false, why: 'no' } : undefined));
  t('a refused write names no follow-on steps', ofType(refused, 'out').length, 0);
  const skipped = drive(decidePrStatus(snap([owedT])), (a) => (a.type === 'follow-on' ? { ok: true, skipped: true } : undefined));
  t('a write skipped because the steps changed under it names none', ofType(skipped, 'out').length, 0);
  const gated = done('E2', 26, { merged_at: 'x', pr_status: status(26, 'MERGED', { merged_at: 'x', post_merge: [{ step: 'check live', after: 'production' }] }) });
  t('a criterion gated on production keeps its gate', ofType(run(snap([gated])), 'follow-on')[0].fields[0], 'follow_on=[{"step":"check live","row":null,"from":"review","after":"production"}]');
  const typed = done('E7', 27, { merged_at: 'x', pr_status: status(27, 'MERGED', { merged_at: 'x', post_merge: [{ step: 'delete the Slack DM', gap: 'AC2' }] }) });
  t('DS-1159 AC4 a criterion\'s step keeps the criterion and the PR that left it', ofType(run(snap([typed])), 'follow-on')[0].fields[0], 'follow_on=[{"step":"delete the Slack DM","row":null,"from":"review","gap":"AC2","pr":27}]');
  // DS-788: a kept criterion is that criterion only under the same gate, and an old pass's prefix is dropped.
  // Its merge commit kept, so a gated kept step does not send the PR to be read again for it.
  const committed = { ...gated, pr_status: { ...gated.pr_status, merge_commit: 'c' } };
  const sameWords = { ...committed, key: 'E5', follow_on: [{ step: 'check live', row: null, from: 'review', after: 'main' }] };
  t('DS-788 a kept criterion worded the same under another gate is another step',
    ofType(run(snap([sameWords])), 'follow-on')[0].fields[0], `follow_on=${j([...sameWords.follow_on, { step: 'check live', row: null, from: 'review', after: 'production' }])}`);
  const oldPrefix = { ...committed, key: 'E6', follow_on: [{ step: 'Check after the merge: AC1 (needs production): check live', row: null, after: 'production' }] };
  t('DS-788 a kept criterion an older pass recorded with its prefix is not added again',
    j(ofType(run(snap([oldPrefix])), 'follow-on').map((a) => a.fields)), j([['post_merge_read=26']]));
  // DS-787: steps the worker declared for after the merge win over its review's criteria.
  const declared = { ...owedT, key: 'E3', follow_on: [{ step: 'run the staging script', row: 'staging-write' }] };
  const dActs = run(snap([declared]));
  t('DS-787 a worker\'s declared step leaves the criteria out: only post_merge_read is written', j(ofType(dActs, 'follow-on').map((a) => a.fields)), j([['post_merge_read=15']]));
  t('DS-787 and no merge line names criteria', ofType(dActs, 'out').length, 0);
  // DS-1159: a criterion typed ops or person is added beside a worker's declared step, keeping its type.
  const typedBeside = { ...declared, key: 'E8', pr_status: { ...owedT.pr_status, post_merge: [{ step: 'check prod' }, { step: 'delete the Slack DM', gap: 'AC2', type: 'ops' }] } };
  t('DS-1159 AC2 a typed criterion is a follow-on step even beside a worker\'s declared step; the untyped one is still left out',
    ofType(run(snap([typedBeside])), 'follow-on')[0].fields[0], `follow_on=${j([...declared.follow_on, { step: 'delete the Slack DM', row: null, from: 'review', gap: 'AC2', pr: 15, type: 'ops' }])}`);
  // A worker's step worded as a typed criterion, under the same gate, takes its type, so no checker settles it for the person.
  const signOff = 'the release manager reviews the GitHub Actions run and signs off';
  const sameAsTyped = { ...owedT, key: 'E9', follow_on: [{ step: signOff, row: null }], pr_status: { ...owedT.pr_status, post_merge: [{ step: signOff, gap: 'AC3', type: 'person' }] } };
  const sActs = run(snap([sameAsTyped]));
  t('DS-1159 AC2 a worker step worded as a typed criterion takes its type, criterion and PR, and is not added twice',
    ofType(sActs, 'follow-on')[0].fields[0], `follow_on=${j([{ step: signOff, row: null, type: 'person', gap: 'AC3', pr: 15 }])}`);
  t('DS-1159 and the merge line counts it', ofType(sActs, 'out')[0]?.line, 'merge recorded: E9 (PR #15): 1 criterion its review left for after the merge, now follow-on steps');
  const notWorkers = { ...owedT, key: 'E4', follow_on: [{ step: 'Issue link not made: DS-1 relates-to DS-2', row: 'jira-edit' }, { step: 'Check after the merge: AC1 (needs production): old', row: null }] };
  t('DS-787 a kept link step and an earlier PR\'s criterion are not declared steps: the criteria are added',
    ofType(run(snap([notWorkers])), 'follow-on')[0].fields[0], `follow_on=${j([...notWorkers.follow_on, { step: 'check prod', row: null, from: 'review' }])}`);
}
// ---- one check worded by both the worker and the review is one step
{
  // Each pair, by the ticket that held it: the worker's step, then its review's typed criterion.
  const pairs = {
    'DS-1633': [{ step: 'once the Phase 0 gates pass, set desk-skills levers row to trial effort (machine config, §3b Phase 0 levers)', row: null, after: 'main' },
      { gap: 'Verification (manual)', type: 'ops', step: "once the Phase 0 gates pass, Ben or Jim sets desk-skills' levers row to trial effort in the machine config, then checks the next XS or S admissions draw medium and low" }],
    'DS-1345': [{ step: 'AC12 ops: run /desk-design migrate on this machine and on the other machine (voicepa, pr-ninja), merge each delete PR, then check a fresh clone of each default branch has no design folder except those migrate left tracked', row: null, after: 'main' },
      { gap: 'AC12', type: 'ops', step: 'Once DS-1287 is on main and /desk-update has run: /desk-design migrate on both machines, merge each delete PR, then check a fresh clone of each repo has no design folder except those listed as left tracked' }],
    'DS-1811': [{ step: 'answer one grouped ask on the dev machine through /desk-needs-you once the release is installed there, and check each member holds the answer', row: null, after: 'main' },
      { gap: 'Manual verification', type: 'person', step: 'once the release is installed on the dev machine, answer one group of two or more by its number through /desk-needs-you and check each member holds the answer or is refused by name' }],
    'DS-750': [{ step: 'AC2: open Usage & costs at 7 days for desk-skills and compare its token and notional totals with phase0-report --days 7 run in desk-skills', row: null, after: 'main', wait_days: 7 },
      { gap: 'AC2', type: 'person', step: 'after 7 real days of recorded desk-skills runs, open Usage & costs at 7 days for desk-skills and compare its token and notional totals with phase0-report --days 7 run in desk-skills' }],
    'AA-281': [{ step: 'Sam deploys the bot stack by hand from main, then checks the next release note names nobody', row: null, after: 'main' },
      { gap: 'Deploy', type: 'ops', step: 'Sam deploys the bot stack by hand from main once PR #15 merges, then checks the next release note names nobody' }],
    'AA-291': [{ step: "report the repo's job queue p90 and the CI account's spend for that week against the monthly budget", row: null, after: 'main', wait_days: 7 },
      { gap: 'Verification (manual)', type: 'ops', step: "One week after the runner variable is set on the repo, report its job queue p90 and the CI account's spend for that week against the monthly budget" }],
  };
  const merged = (key, follow_on, post_merge, fields = {}) => done(key, 15, { merged_at: 'x', follow_on, pr_status: status(15, 'MERGED', { merged_at: 'x', merge_commit: 'c', post_merge }), ...fields });
  const read = (step) => ({ ...step, row: null, from: 'review' });
  const steps = (acts) => { const f = ofType(acts, 'follow-on')[0]?.fields.find((x) => x.startsWith('follow_on=')); return f ? JSON.parse(f.slice('follow_on='.length)) : null; };
  const joined = (w, c) => ({ ...w, type: c.type, gap: c.gap, pr: 15 });
  for (const [key, [w, c]] of Object.entries(pairs)) {
    t(`DS-2026 AC1 AC2 ${key}: one step, the worker's text, gate and wait with the review's type and criterion`, j(steps(run(snap([merged(key, [w], [c])])))), j([joined(w, c)]));
    const held = merged(key, [w, { ...read(c), pr: 15 }], [c], { post_merge_read: 15 });
    const acts = run(snap([held]));
    t(`DS-2026 AC6 ${key}: a pair already on a merged ticket becomes that one step`, j(steps(acts)), j([joined(w, c)]));
    t(`DS-2026 AC6 ${key}: written only over the steps as read, and said`, j([ofType(acts, 'follow-on')[0]?.expect[0] === followState(held), ofType(acts, 'out').map((a) => a.line)]),
      j([true, [`follow steps: ${key}: 1 check both its worker and its review left for after the merge, now listed once`]]));
    t(`DS-2026 AC6 ${key}: the pass after has nothing to join`, ofType(run(snap([{ ...held, follow_on: steps(acts) ?? [] }])), 'follow-on').length, 0);
  }

  // Different checks on one subject stay apart.
  const promotion = [
    { step: 'set config §4 Promotion: standing item to on, and §4 Promotion command, in voicepa and pr-ninja', row: null, after: 'main' },
    { step: 'answer go on a real promote item in voicepa and compare the approvals SHA in promotion.json with the production deployment SHA', row: null, after: 'main' },
    { step: 'compare each production deployment SHA with approvals entries carrying promoted_at, and the merge-to-deploy p90 against 24 h, for voicepa and pr-ninja', row: null, after: 'main', wait_days: 14 },
  ];
  const rollout = { gap: 'Rollout', type: 'ops', step: 'ship with promotion-standing-item off, then turn it on per repo (voicepa first, then pr-ninja) and confirm the evening promotion question stops and the standing item appears' };
  t('DS-2026 AC4 DS-1164: a criterion on the same subject as three worker steps is a fourth step', j(steps(run(snap([merged('DS-1164', promotion, [rollout])])))),
    j([...promotion, { step: rollout.step, row: null, from: 'review', gap: 'Rollout', pr: 15, type: 'ops' }]));
  t('DS-2026 AC4 and the four already on a ticket are left alone', ofType(run(snap([merged('DS-1164', [...promotion, { ...read(rollout), pr: 15 }], [rollout], { post_merge_read: 15 })])), 'follow-on').length, 0);

  // So does one check made on two things, at the merge and once both are on the ticket.
  const onTwo = {
    environment: ['deploy the web app to staging', 'deploy the web app to production'],
    'environment, in sentences worded apart': ['once merged, ring the clinic line on staging and check the booking lands in the calendar', 'ring the clinic line on prod, wait for the greeting, and check the booking lands in the calendar'],
    repo: ['run the backfill script on voicepa and check the row count matches', 'run the backfill script on pr-ninja and check the row count matches'],
    number: ['compare the queue wait after 7 days with the budget and post it', 'compare the queue wait after 14 days with the budget, then post it on the ticket for the team'],
  };
  for (const [what, [mine, theirs]] of Object.entries(onTwo)) {
    const h = { step: mine, row: null, after: 'main' };
    const x = { gap: 'AC4', type: 'ops', step: theirs };
    t(`DS-2026 AC4 one check on another ${what} is a second step`, j(steps(run(snap([merged('T1', [h], [x])])))), j([h, { step: theirs, row: null, from: 'review', gap: 'AC4', pr: 15, type: 'ops' }]));
    t(`DS-2026 AC4 and is left on a ticket that holds both: ${what}`, ofType(run(snap([merged('T2', [h, { ...read(x), pr: 15 }], [x], { post_merge_read: 15 })])), 'follow-on').length, 0);
  }

  const places = { step: 'ring the clinic line on staging and check the booking lands in the calendar', row: null, after: 'main' };
  const placeless = { gap: 'AC4', type: 'ops', step: 'ring the clinic line and check the booking lands in the calendar' };
  t('DS-2026 AC1 a target only one of them names does not keep them apart', j(steps(run(snap([merged('T3', [places], [placeless])])))), j([joined(places, placeless)]));

  // A step naming its criterion joins it whatever the words, and never another one.
  const named = { step: 'ring the staging line', row: 'staging-write', after: 'main', gap: 'AC7' };
  const ac7 = { gap: 'AC7 (ops)', type: 'ops', step: 'the assistant answers a real caller within two rings' };
  const ac8 = { gap: 'AC8', type: 'ops', step: 'ring the staging line' };
  t('DS-2026 AC3 a step naming its criterion is joined to it whatever their words', j(steps(run(snap([merged('N1', [named], [ac7])])))), j([joined(named, ac7)]));
  t('DS-2026 AC3 and not to another criterion worded as it is', j(steps(run(snap([merged('N2', [named], [ac8, ac7])]))).map((x) => [x.step, x.gap])), j([[named.step, 'AC7 (ops)'], [ac8.step, 'AC8']]));
  t('DS-2026 AC3 a name in other words order is the same name',
    j(steps(run(snap([merged('N3', [{ ...named, gap: 'Manual verification' }], [{ ...ac7, gap: 'Verification (manual)' }])]))).map((x) => x.gap)), j(['Verification (manual)']));

  const { after: _, ...ungated } = named;
  t('DS-2026 AC3 nor to one worded exactly as it is, gate and all', j(steps(run(snap([merged('N4', [ungated], [ac8, ac7])]))).map((x) => [x.step, x.gap])), j([[named.step, 'AC7 (ops)']]));
  for (const [mine, theirs] of [['DoD2', 'DoD2 (ops)'], ['AC 7', 'AC7'], ['ac7', 'AC7 (ops)']]) {
    t(`DS-2026 AC3 "${mine}" names "${theirs}"`, j(steps(run(snap([merged('N5', [{ ...named, gap: mine }], [{ ...ac7, gap: theirs }])]))).map((x) => x.gap)), j([theirs]));
  }
  t('DS-2026 AC3 one label on two tickets is two names', steps(run(snap([merged('N6', [{ ...named, gap: 'DS-1 AC2' }], [{ ...ac7, gap: 'DS-2 AC2' }])])))?.length, 2);

  // A step naming its criterion only in its text never joins another one, however alike their words.
  const ring = 'ring the staging clinic line and check the booking';
  const lands = `${ring} lands in the calendar`;
  const shows = { gap: 'AC7', type: 'person', step: `${ring} shows up` };
  const minute = { gap: 'AC8', type: 'person', step: `${lands} within a minute with a confirmation text` };
  for (const text of [`AC7: ${lands}`, `ac 7 (person): ${lands}`, `once merged, AC7: ${lands}`]) {
    const h = { step: text, row: null, after: 'main' };
    t(`DS-2026 AC4 "${text}" does not take AC8, which keeps its own step`,
      j(steps(run(snap([merged('T4', [h], [shows, minute])]))).filter((x) => x.gap === 'AC8')), j([{ step: minute.step, row: null, from: 'review', gap: 'AC8', pr: 15, type: 'person' }]));
    t(`DS-2026 AC4 nor on a ticket that holds both: "${text}"`,
      ofType(run(snap([merged('T5', [h, { ...read(minute), pr: 15 }], [minute], { post_merge_read: 15 })])), 'follow-on').length, 0);
  }
  const eight = { step: `AC8: ${lands}`, row: null, after: 'main' };
  t('DS-2026 AC1 a step whose text names the criterion still joins it', j(steps(run(snap([merged('T6', [eight], [minute])])))), j([joined(eight, minute)]));

  // A joined step takes no second criterion on a later pass, though its label is the same.
  const [onStaging, onRollout] = ['AC7 staging', 'AC7 rollout'].map((gap) => ({ ...ac7, gap, step: `${gap}: ${ac7.step}` }));
  const labelled = merged('L1', [named], [onStaging, onRollout]);
  const once = steps(run(snap([labelled])));
  t('DS-2026 AC5 a label two criteria share joins one of them and keeps the other', j(once.map((x) => x.from ?? null)), j([null, 'review']));
  t('DS-2026 AC5 and the pass after leaves both', ofType(run(snap([{ ...labelled, follow_on: once, post_merge_read: 15 }])), 'follow-on').length, 0);
  const again = merged('L2', [{ ...joined(named, ac7), pr: 9 }], [{ ...ac7, step: 'the assistant answers a caller in two rings' }]);
  t('DS-2026 a later PR leaving the same criterion again does not list it twice', j(steps(run(snap([again])))), j([joined(named, ac7)]));

  // One step that could be two criteria joins the closest; two steps for one criterion, the closest joins.
  const call = { step: 'call the staging clinic line and check the booking lands in the calendar', row: null, after: 'main' };
  const near = { gap: 'AC1', type: 'person', step: 'call the staging clinic line and check the booking lands in the right diary within the minute' };
  const nearer = { gap: 'AC2', type: 'person', step: 'call the staging clinic line, then check the booking lands in the calendar' };
  t('DS-2026 AC5 a step two criteria match joins the closest, and the other is kept', j(steps(run(snap([merged('M1', [call], [near, nearer])]))).map((x) => [x.gap, x.from ?? null])), j([['AC2', null], ['AC1', 'review']]));
  // A text holding all of another's words and more is not as close as the same text, whichever is listed first.
  const more = 'and that the confirmation text arrives within a minute';
  const [longer, exact] = [{ gap: 'AC1', type: 'person', step: `${call.step} ${more}` }, { gap: 'AC2', type: 'person', step: call.step }];
  for (const [gate, h] of [['no gate', { step: call.step, row: null }], ['a gate', call]]) {
    t(`DS-2026 AC5 a step with ${gate} joins the criterion worded as it is, not a longer one listed first`,
      j(steps(run(snap([merged('M3', [h], [longer, exact])]))).map((x) => [x.gap, x.from ?? null])), j([['AC2', null], ['AC1', 'review']]));
  }
  t('DS-2026 AC5 a criterion joins the step worded as it is, not a longer one listed first',
    j(steps(run(snap([merged('M4', [{ ...call, step: longer.step }, call], [exact])]))).map((x) => x.gap ?? null)), j([null, 'AC2']));
  const other = { step: near.step, row: null, after: 'main' };
  t('DS-2026 AC5 a criterion two steps match joins the closest, and the other step is untouched', j(steps(run(snap([merged('M2', [other, call], [nearer])])))), j([other, joined(call, nearer)]));

  // Too few words to judge by; a checker running; steps already done.
  const short = { step: 'check the calendar', row: null, after: 'main' };
  t('DS-2026 a step of a few words is not joined on them', steps(run(snap([merged('S1', [short], [nearer])])))?.length, 2);
  const [w, c] = pairs['DS-1811'];
  const pair = [w, { ...read(c), pr: 15 }];
  const left = (fields) => ofType(run(snap([merged('S2', pair, [c], { post_merge_read: 15, ...fields })])), 'follow-on').length;
  t('DS-2026 AC6 a pair is left while a checker runs its steps, and once its steps are done', j([left({ follow_run: { id: 'r' } }), left({ follow_on_done: 'x' })]), j([0, 0]));
  t('DS-2026 a dry run joins nothing', ofType(run(snap([merged('S3', pair, [c], { post_merge_read: 15 })], { dry: true })), 'follow-on').length, 0);
  const refused = drive(decidePrStatus(snap([merged('S4', pair, [c], { post_merge_read: 15 })])), (a) => (a.type === 'follow-on' ? { ok: true, skipped: true } : undefined));
  t('DS-2026 a join skipped because the steps changed under it is not said', ofType(refused, 'out').length, 0);
}
{
  // A follow step gated past the merge waits on its PR's merge commit: a merged PR recorded without one is read again.
  const follow = { follow_on: [{ step: 'check main', row: null, after: 'main' }] };
  const noCommit = done('V', 27, { merged_at: 'x', ...follow, pr_status: status(27, 'MERGED', { merged_at: 'x' }) });
  const acts = run(snap([noCommit]), { 27: status(27, 'MERGED', { merged_at: 'x', merge_commit: 'c'.repeat(40) }) });
  t('a merged PR owed its merge commit is read again', j(ofType(acts, 'read-pr').map((a) => a.pr)), j([27]));
  t('and origin is fetched while a gated follow step waits', ofType(acts, 'fetch-origin').length, 1);
  const withCommit = done('W', 28, { merged_at: 'x', ...follow, pr_status: status(28, 'MERGED', { merged_at: 'x', merge_commit: 'c'.repeat(40) }) });
  const kept = run(snap([withCommit]));
  t('one with its merge commit is not read again', ofType(kept, 'read-pr').length, 0);
  t('origin is still fetched for its gated step', ofType(kept, 'fetch-origin').length, 1);
  const failed = run(snap([noCommit]), {});
  t('DS-853 a merged PR whose merge-commit read fails is read, and is not unread', j([ofType(failed, 'read-pr').length, lists(failed).unread]), j([1, []]));
  t('DS-853 it stays merged in the PR states', lists(failed).prStates[27], 'MERGED');
  const owedPost = done('V2', 30, { merged_at: 'x', pr_status: status(30, 'MERGED', { post_merge: [{ step: 'p' }] }) });
  t('DS-853 nor is one read for its post-merge criteria', j(lists(run(snap([owedPost]), {})).unread), j([]));
  const mergeOnly = done('X', 29, { merged_at: 'x', follow_on: [{ step: 's', row: null }], pr_status: status(29, 'MERGED', { merged_at: 'x' }) });
  t('a step gated on the merge alone needs neither', j(run(snap([mergeOnly])).map((a) => a.type)), j(['prune-builds', 'lists']));
  const onRelease = (more) => done('Y', 31, { merged_at: 'x', follow_on: [{ step: 'run desk-app-check --shift', row: null }], pr_status: status(31, 'MERGED', { merged_at: 'x', ...more }) });
  t('DS-2028 AC11 one that waits for the release to hold its merge has that commit read, once',
    j([onRelease({}), onRelease({ merge_commit: 'c'.repeat(40) })].map((x) => ofType(run(snap([x])), 'read-pr').map((a) => a.pr))), j([[31], []]));
  t('DS-2028 AC11 but never from this repo\'s PR where the merged one is another repo\'s',
    ofType(run(snap([onRelease({ url: 'https://github.com/else/where/pull/31' })], { repo: 'acme/widgets' })), 'read-pr').length, 0);
}
{
  // A closed PR still owed its reopen is read again, and counts as open.
  const owed = done('F', 16, { reopening: 16, pr_status: status(16, 'CLOSED') });
  const acts = run(snap([owed]), { 16: status(16, 'CLOSED') });
  t('a closed PR owed its reopen is read again', j(ofType(acts, 'read-pr').map((a) => a.pr)), j([16]));
  t('it counts as open', lists(acts).prStates[16], 'OPEN');
  t('and is in the reopens, owed', j(lists(acts).reopens.map(({ t: x, owed: o }) => [x.key, o])), j([['F', true]]));
}

// ---- AC3: a draft PR is in the drafts list
{
  const s = snap([done('G', 17), done('H', 18)]);
  const acts = run(s, { 17: status(17, 'OPEN', { isDraft: true }), 18: status(18, 'OPEN') });
  const l = lists(acts);
  t('AC3 a done ticket whose PR is a draft is in the drafts list', j(l.drafts.map(({ t: x, s: st }) => [x.key, st.pr])), j([['G', 17]]));
  t('a PR out of draft is in the undrafted list', j(l.undrafted.map(({ t: x }) => x.key)), j(['H']));
  t('the lists hold the snapshot\'s own tickets, which the steps after this one read', l.drafts[0].t === s.tickets.G, true);
  t('open PRs keep their check-build checkouts', j(ofType(acts, 'prune-builds')[0].open), j(['17', '18']));
  t('nothing is merged', ofType(acts, 'merged').length, 0);
}
{
  const tickets = [done('I', 19), { key: 'J', state: 'running' }, done('K', 19)];
  const acts = run(snap(tickets), { 19: status(19, 'OPEN', { reopen: { tests: 'main' } }) });
  // GitHub is asked once (pass.mjs's read-pr handler keeps the read); each ticket keeps the status.
  t('DS-796 one PR two tickets share is read for each, and each keeps its status', j(ofType(acts, 'pr-status').map((a) => a.key)), j(['I', 'K']));
  t('DS-796 only the first acts on it', j(lists(acts).undrafted.map(({ t: x }) => x.key)), j(['I']));
  // The second ticket on the PR owes a reopen that failed: the PR's one reopen is that ticket's.
  const owing = run(snap([done('I2', 22), done('K2', 22, { reopening: 22 })]), { 22: status(22, 'CLOSED') });
  t('DS-796 a shared PR\'s owed reopen goes to the ticket that owes it, not the first reached', j(lists(owing).reopens.map(({ t: x, owed }) => [x.key, owed])), j([['K2', true]]));
  t('DS-796 and the PR counts as open while it is owed', lists(owing).prStates[22], 'OPEN');
  t('an open PR whose base now runs its untriggered checks is in the reopens', j(lists(acts).reopens.map(({ t: x, owed }) => [x.key, owed])), j([['I', false]]));
  t('a read that fails keeps nothing for that PR', j(run(snap([done('L', 20)]), {}).filter((a) => a.type !== 'read-pr').map((a) => a.type)), j(['prune-builds', 'lists']));
  t('and lists it as unread, for the outage hold', j(lists(run(snap([done('L', 20)]), {})).unread), j([20]));
}
{
  const owed = done('M', 21, { reopening: 21 });
  const acts = run(snap([owed]), { 21: status(21, 'OPEN') });
  t('a reopen that has landed is cleared', j(ofType(acts, 'set').map((a) => a.fields)), j([['reopening=null']]));
}

// ---- fix tries finished
{
  const fix = { kind: 'conflict', at: 'T1' };
  const tries = [{ kind: 'conflict', at: 'T1' }, { kind: 'conflict', at: 'T0', finished: 'T0x' }, { kind: 'review', at: 'T1' }];
  const acts = run(snap([{ key: 'N', state: 'done', fix, fix_tries: tries }, { key: 'O', state: 'done', fix: { kind: 'review', at: 'T2' } }]));
  t('a conflict try is marked finished on its fix_tries entry', j(ofType(acts, 'fix-finished')[0]),
    j({ type: 'fix-finished', key: 'N', at: PASS_AT, fixTries: [{ kind: 'conflict', at: 'T1', finished: PASS_AT }, tries[1], tries[2]] }));
  t('any other try is marked finished alone', j(ofType(acts, 'fix-finished')[1]), j({ type: 'fix-finished', key: 'O', at: PASS_AT, fixTries: null }));
  t('a try already finished is left', ofType(run(snap([{ key: 'P', state: 'done', fix: { finished: 'x' } }])), 'fix-finished').length, 0);
  // Read between needs-you's write of the person's try and its requeue, the ticket is still done.
  const sent = (f) => ofType(run(snap([{ key: 'Q', state: 'done', fix: { kind: 'feedback', at: '2026-11-19T09:59:00.000Z', ...f } }])), 'fix-finished').length;
  t('DS-1781 AC1 a try the person sent that has not started is not finished', sent({ person: true }), 0);
  t('DS-1781 AC1 nor is their instruction or gaps call', sent({ kind: 'instruction' }) + sent({ kind: 'gaps' }), 0);
  t('DS-1781 AC1 once started, the person\'s try finishes as any other', sent({ person: true, started: 'T4' }), 1);
  t('DS-1781 left done past the send window, its requeue never came: it finishes', sent({ person: true, at: '2026-11-19T09:50:00.000Z' }), 1);
}

// ---- a dry run
{
  const list = [done('Q', 22, { fix: { kind: 'review' } }), done('R', 23, { reopening: 23 })];
  const acts = run(snap(list, { dry: true }), { 22: status(22, 'MERGED', { merged_at: 'y', post_merge: [{ step: 's' }] }), 23: status(23, 'OPEN') });
  t('a dry run reads and keeps pr_status, and writes nothing else', j(acts.map((a) => a.type)), j(['read-pr', 'pr-status', 'read-pr', 'pr-status', 'lists']));
}

// ---- DS-796: a ticket done on another repo's PR never fills this repo's PR of the same number
{
  const foreignDone = done('X', 31, { merged_at: '2026-11-18T09:00:00Z', pr_status: status(31, 'MERGED', { merged_at: '2026-11-18T09:00:00Z', url: 'https://github.com/other/repo/pull/31' }) });
  const requeued = done('B', 31, { merged_at: '2026-11-10T09:00:00Z', pr_status: status(31, 'OPEN') });
  for (const order of [[requeued, foreignDone], [foreignDone, requeued]]) {
    const acts = run(snap(order, { repo: 'me/here' }), { 31: status(31, 'OPEN', { url: 'https://github.com/me/here/pull/31' }) });
    t(`DS-796 this repo's open #31 stays open beside another repo's merged #31 (${order.map((x) => x.key).join(' then ')})`, lists(acts).prStates[31], 'OPEN');
  }
  const own = run(snap([done('Y', 32, { pr_status: status(32, 'MERGED', { merged_at: 'm', url: 'https://github.com/Me/Here/pull/32' }) })], { repo: 'me/here' }));
  t('DS-796 a kept status naming this repo\'s PR (any case) is its PR state', lists(own).prStates[32], 'MERGED');
}

// ---- AC5: the decision does no I/O
{
  const list = [done('S', 24), done('T', 25, { pr_status: status(25, 'MERGED', { merged_at: 'z' }) }), { key: 'U', state: 'done', fix: { kind: 'conflict', at: 'a' }, fix_tries: [] }];
  const { out, threw, calls } = withNoIo(() => run(snap(list), { 24: status(24, 'OPEN', { isDraft: true }) }));
  t('AC5 it returns its actions without starting a process or writing a file', j({ threw, calls }), j({ threw: null, calls: [] }));
  t('AC5 and the actions are there', j(out.map((a) => a.type)), j(['read-pr', 'pr-status', 'merged', 'fix-finished', 'out', 'prune-builds', 'lists']));
}

// ---- A PR's preview-build unit is freed once its preview checks finish
{
  // A check run carries its completion time; a status context (Vercel's own) only when its state was set.
  const check = (name, st, conclusion = null, completed = st === 'completed' ? '2026-11-19T09:59:00.000Z' : null, started = null) => ({ name, status: st, conclusion, started, completed });
  const read = (pr, checks) => status(pr, 'OPEN', { at: '2026-11-19T10:00:01.000Z', checks });
  // free-previews answered as releasePreviews would with every unit held: each PR named is freed.
  const freeing = (reads, answer = (a) => ({ freed: a.done.map((d) => d.pr) })) => (a) => (a.type === 'free-previews' ? answer(a) : answers(reads)(a));
  const go = (s, reads, answer) => drive(decidePrStatus(s), freeing(reads, answer));
  const reads = {
    31: read(31, [check('tests', 'completed', 'success', '2026-11-19T09:50:00.000Z'), check('Vercel', 'completed', 'success', null, '2026-11-19T09:58:30.000Z'), check('Vercel Preview Comments', 'completed', 'success', '2026-11-19T09:58:10.000Z')]),
    32: read(32, [check('Vercel', 'completed', 'failure'), check('tests', 'in_progress')]),
    33: read(33, [check('Vercel', 'in_progress'), check('tests', 'completed', 'success')]),
    34: read(34, [check('tests', 'completed', 'success')]),
    36: read(36, [check('Vercel', 'completed', 'success', null)]),
  };
  const list = [done('V', 31), done('W', 32), done('X', 33), done('Y', 34), done('U', 36)];
  const acts = go(snap(list, { previews: true }), reads);
  const free = ofType(acts, 'free-previews');
  t('DS-913 AC1 one release for the pass, naming each PR whose preview checks all passed or failed, with the earliest time its preview checks finished',
    j(free.map((a) => a.done.map((d) => [d.pr, d.at, d.reason]))), j([[[31, '2026-11-19T09:58:10.000Z', 'preview finished'], [32, '2026-11-19T09:59:00.000Z', 'preview finished: Vercel failed']]]));
  t('DS-913 AC3 a PR whose preview is still pending, or that has no preview check, is not released', free[0].done.some((d) => d.pr === 33 || d.pr === 34), false);
  t('DS-913 a finished preview check carrying no time is not released, so a build taken since it cannot be freed by it', free[0].done.some((d) => d.pr === 36), false);
  const lines = ofType(acts, 'out').map((a) => a.line);
  t('DS-913 AC1 the report says the finished preview freed its unit', lines.includes("preview builds: PR #31's preview finished, so its preview-build unit is free for the next build"), true);
  t('DS-913 AC2 the report names the failed preview', lines.includes("preview builds: PR #32's preview failed (Vercel), so its preview-build unit is free for the next build"), true);
  const none = go(snap(list, { previews: true }), reads, () => ({ freed: [] }));
  t('DS-913 a PR holding no unit gets no report line', ofType(none, 'out').some((a) => a.line.startsWith('preview builds:')), false);
  const off = go(snap(list, { previews: false }), reads);
  t('DS-913 AC5 with the kind off (or no §4 Vercel team) it reads and releases no lease and reports as before',
    j([ofType(off, 'free-previews').length, ofType(off, 'out').length, ofType(off, 'pr-status').length]), j([0, 0, 5]));
  const bad = go(snap(list, { previews: true }), reads, () => ({ unreadable: 'the lease store /x/leases.json is unreadable: bad JSON' }));
  t('DS-913 AC6 an unreadable store is a report line', j(ofType(bad, 'out').map((a) => a.line)), j(['preview builds: leases were unreadable, so no preview-build unit was freed this pass (the lease store /x/leases.json is unreadable: bad JSON)']));
  t('DS-913 AC6 and the rest of the pass runs as before', j([ofType(bad, 'pr-status').length, lists(bad).undrafted.length]), j([5, 5]));
  const broke = go(snap(list, { previews: true }), reads, () => ({ failed: "EACCES: permission denied, mkdir '/x'" }));
  t('DS-913 AC6 any other lease failure is a report line too, and the rest of the pass runs as before',
    j([ofType(broke, 'out').map((a) => a.line), lists(broke).undrafted.length]),
    j([["preview builds: freeing finished previews' preview-build units failed (EACCES: permission denied, mkdir '/x'); a unit still held lapses at its TTL"], 5]));
  const dry = go(snap(list, { previews: true, dry: true }), reads);
  t('DS-913 a dry run frees nothing', ofType(dry, 'free-previews').length, 0);
  const kept = go(snap([done('Z', 35, { pr_status: status(35, 'MERGED', { merged_at: 'm', checks: [check('Vercel', 'completed', 'success')] }) })], { previews: true }), {});
  t('DS-913 a status kept from an earlier pass, not read now, frees nothing', ofType(kept, 'free-previews').length, 0);
}

// ---- DS-900: merges and auto-merge arms made outside queue.mjs, learnt from the merge log
{
  const REPO = 'o/r';
  const HEAD = 'abc1234def5678';
  const line = (n, event, by, fields = {}) => ({ at: `2026-11-19T0${n}:00:00.000Z`, repo: REPO, pr: '40', sha: HEAD, by, event, line: n, ...fields });
  const mergedRead = { 40: status(40, 'MERGED', { merged_at: '2026-11-19T09:00:00Z', head: HEAD, base: 'main' }) };
  const openRead = { 40: status(40, 'OPEN', { head: HEAD, base: 'main' }) };
  const on = (fields) => snap([done('M', 40)], { repo: REPO, ledger: true, folded: { M: -1 }, ...fields });

  const session = run(on({ mergeLog: [line(0, 'claim', 'session s1'), line(1, 'merged', 'session s1')] }), mergedRead);
  t('DS-900 AC1 a merge a session recorded in the merge log is recorded naming the session, with the PR, head and base',
    j(ofType(session, 'merged')), j([{ type: 'merged', key: 'M', pr: 40, at: '2026-11-19T09:00:00Z', merge: { by: 'session s1', pr: 40, head_sha: HEAD, base: 'main' } }]));
  t('DS-900 AC1 its merger is known', lists(session).unknownMergers, 0);

  const recorded = done('M', 40, { merged_at: '2026-11-19T09:00:00Z', pr_status: mergedRead[40] });
  const again = run(snap([recorded], { repo: REPO, ledger: true, folded: {}, mergeLog: [line(1, 'merged', 'session s1')] }), mergedRead);
  t('DS-900 AC2 a second pass over the same merge-log line records no second merge', ofType(again, 'merged').length, 0);

  const armed = run(on({ mergeLog: [line(2, 'armed', 'session s2')] }), openRead);
  t('DS-900 AC3 auto-merge a session armed is one automerge_armed event naming who armed it, the PR and the head',
    j(ofType(armed, 'automerge')), j([{ type: 'automerge', key: 'M', events: [{ type: 'automerge_armed', data: { by: 'session s2', pr: 40, head_sha: HEAD, line: 2 }, at: '2026-11-19T02:00:00.000Z' }] }]));
  const armedAgain = run(on({ mergeLog: [line(2, 'armed', 'session s2')], folded: { M: 2 } }), openRead);
  t('DS-900 AC3 a line the ledger already folded is not appended again', ofType(armedAgain, 'automerge').length, 0);
  const otherPr = run(on({ mergeLog: [line(2, 'armed', 'session s2', { pr: '41' }), line(3, 'armed', 'session s2', { repo: 'o/other' })] }), openRead);
  t('DS-900 AC3 nor is one on another PR or another repo', ofType(otherPr, 'automerge').length, 0);

  const disarmed = run(on({ mergeLog: [line(2, 'armed', 'session s2'), line(3, 'disarmed', 'merge-driver o__r')], folded: { M: 2 } }), openRead);
  t('DS-900 AC4 a disarm by the merge driver is one automerge_disarmed event naming it',
    j(ofType(disarmed, 'automerge')[0]?.events), j([{ type: 'automerge_disarmed', data: { by: 'merge-driver o__r', pr: 40, line: 3 }, at: '2026-11-19T03:00:00.000Z' }]));

  const github = run(on({ mergeLog: [line(2, 'armed', 'session s2')] }), mergedRead);
  t('DS-900 AC5 a merge with no merged line in the merge log is recorded by github-automerge at the merged head',
    j(ofType(github, 'merged')[0]?.merge), j({ by: 'github-automerge', pr: 40, head_sha: HEAD, base: 'main' }));
  t('DS-900 AC5 the arm it merged under is appended before the merge', j(github.filter((a) => ['automerge', 'merged'].includes(a.type)).map((a) => a.type)), j(['automerge', 'merged']));
  t('DS-900 AC5 its merger is known: the merge log was read', lists(github).unknownMergers, 0);

  const unread = run(on({ mergeLog: null }), mergedRead);
  t('DS-900 AC6 with the merge log unreadable the merge is recorded by github-automerge',
    j(ofType(unread, 'merged')[0]?.merge), j({ by: 'github-automerge', pr: 40, head_sha: HEAD, base: 'main' }));
  t('DS-900 AC6 and counted as one merge whose merger is unknown', lists(unread).unknownMergers, 1);
  t('DS-900 AC6 and no auto-merge line is folded', ofType(unread, 'automerge').length, 0);

  const off = run(snap([done('M', 40)], { repo: REPO, ledger: false, mergeLog: [line(2, 'armed', 'session s2'), line(3, 'merged', 'session s2')], folded: {} }), mergedRead);
  t('DS-900 AC7 with the ledger lever off the merge is recorded as before, naming no merger, and nothing is appended',
    j([ofType(off, 'merged'), ofType(off, 'automerge').length, lists(off).unknownMergers]), j([[{ type: 'merged', key: 'M', pr: 40, at: '2026-11-19T09:00:00Z' }], 0, 0]));
  const unseeded = run(on({ mergeLog: [line(2, 'armed', 'session s2')], folded: null }), openRead);
  t('DS-900 a ledger that could not be read, or has not named the batch yet, gets no auto-merge line', ofType(unseeded, 'automerge').length, 0);

  // The merge log is read again when the merge is recorded, after the PR's read.
  const freshly = (log) => (a) => (a.type === 'merge-log' ? { events: log } : answers(mergedRead)(a));
  const late = drive(decidePrStatus(on({ mergeLog: [line(0, 'claim', 'session s1')] })), freshly([line(0, 'claim', 'session s1'), line(1, 'merged', 'session s1')]));
  t('DS-900 a session that recorded its merge after the pass took its snapshot is still named the merger',
    ofType(late, 'merged')[0]?.merge?.by, 'session s1');
  const claimed = run(on({ mergeLog: [line(2, 'armed', 'session s2'), { ...line(3, 'claim', 'session s1'), at: '2026-11-19T08:55:00.000Z' }] }), mergedRead);
  t('DS-900 a desk merger that claimed the PR minutes before its merge and has not recorded it yet is named the merger',
    ofType(claimed, 'merged')[0]?.merge?.by, 'session s1');
  const afterMerge = run(on({ mergeLog: [{ ...line(3, 'claim', 'session s1'), at: '2026-11-19T09:05:00.000Z' }] }), mergedRead);
  t('DS-900 a claim made after the merge merged nothing: github-automerge', ofType(afterMerge, 'merged')[0]?.merge?.by, 'github-automerge');
  const stale = run(on({ mergeLog: [line(3, 'claim', 'session s1')] }), mergedRead);
  t('DS-900 a claim older than the claim window names nobody: github-automerge', ofType(stale, 'merged')[0]?.merge?.by, 'github-automerge');
  const unreadNow = drive(decidePrStatus(on({ mergeLog: [line(1, 'merged', 'session s1')] })), freshly(null));
  t('DS-900 a merge log unreadable when the merge is recorded counts its merger unknown',
    j([ofType(unreadNow, 'merged')[0]?.merge?.by, lists(unreadNow).unknownMergers]), j(['github-automerge', 1]));

  // A status needs-you kept naming another repo's PR of the same number takes nothing of this repo's PR.
  const elsewhere = done('M', 40, { pr_status: status(40, 'MERGED', { merged_at: '2026-11-19T09:00:00Z', url: 'https://github.com/o/other/pull/40' }) });
  const foreign = run(snap([elsewhere], { repo: REPO, ledger: true, folded: { M: -1 }, mergeLog: [line(2, 'armed', 'session s2'), line(3, 'merged', 'session s2')] }), {});
  t('DS-900 a ticket done on another repo\'s PR is recorded merged as before, naming no merger, and folds no line of this repo\'s PR',
    j([ofType(foreign, 'merged'), ofType(foreign, 'automerge').length]), j([[{ type: 'merged', key: 'M', pr: 40, at: '2026-11-19T09:00:00Z' }], 0]));

  // A line one pass could not fold is folded by a later one, merged or archived.
  const keptMerged = run(snap([recorded], { repo: REPO, ledger: true, folded: { M: -1 }, mergeLog: [line(2, 'armed', 'session s2'), line(3, 'merged', 'session s2')] }), mergedRead);
  t('DS-900 a merged ticket recorded already still folds an arm line left unfolded', j(ofType(keptMerged, 'automerge')[0]?.events.map((e) => e.data.line)), j([2]));
  const gone = { ...recorded, key: 'G' };
  const archived = run(snap([], { repo: REPO, ledger: true, archived: { G: gone, H: { ...gone, key: 'H' } }, folded: { G: -1 }, mergeLog: [line(2, 'armed', 'session s2')] }), {});
  t('DS-900 an archived ticket the ledger has in this batch folds its unfolded lines; one it does not folds none',
    j(ofType(archived, 'automerge').map((a) => [a.key, a.events.length])), j([['G', 1]]));
  const moved = run(on({ mergeLog: [line(2, 'armed', 'session s2')], folded: {} }), openRead);
  t('DS-900 a ticket the ledger has in another batch folds nothing here, which would move it', ofType(moved, 'automerge').length, 0);

  // A PR read this pass that is not the ticket's own folds none of its lines.
  const branchRead = { 40: status(40, 'OPEN', { head: HEAD, base: 'main', branch: 'epic/E', author: 'me' }) };
  const notOwn = run(snap([done('M', 40, { branch: 'fix/M' })], { repo: REPO, ledger: true, logins: 'me', folded: { M: -1 }, mergeLog: [line(2, 'armed', 'session s2')] }), branchRead);
  t('DS-900 a PR on another branch parks its ticket before any of its merge-log lines is folded',
    j([ofType(notOwn, 'park').length, ofType(notOwn, 'automerge').length]), j([1, 0]));
}

// ---- DS-1394 AC4: a read refused for the GitHub budget stops the pass's reads
{
  const list = Array.from({ length: 25 }, (_, i) => done(`R${i + 1}`, 100 + i));
  // A fake gh refusing from the third read on: the handler answers { held } once the refusal's hold is set.
  let asked = 0;
  const why = 'GitHub reads are held for the budget until 2026-12-06T02:05:30.000Z (a refusal, or an empty bucket)';
  const acts = drive(decidePrStatus(snap(list)), (a) => {
    if (a.type === 'read-pr') { asked++; return asked >= 3 ? { held: why } : status(a.pr, 'OPEN', { isDraft: true }); }
    return answers({})(a);
  });
  t('DS-1394 AC4 the third read is refused, and the pass asks for no more PR statuses', ofType(acts, 'read-pr').length, 3);
  t('DS-1394 AC4 the refused PR and the 22 after it are unread, not failed', j(lists(acts).unread), j(Array.from({ length: 23 }, (_, i) => 102 + i)));
  t('DS-1394 AC4 the two read before it keep their status', j([ofType(acts, 'pr-status').length, lists(acts).drafts.length]), j([2, 2]));
  t('DS-1394 AC4 one report line says why and how many', ofType(acts, 'out').filter((a) => /no more PRs were read this pass: 23 left unread, not failed/.test(a.line) && a.line.includes(why)).length, 1);
  const plain = run(snap(list.slice(0, 3)), {});
  t('DS-1394 a read that fails without a hold still lets the next PR be read', j([ofType(plain, 'read-pr').length, lists(plain).unread, ofType(plain, 'out').length]), j([3, [100, 101, 102], 0]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
