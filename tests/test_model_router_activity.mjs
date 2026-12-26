// suite: model router activities (a shadow route, or a hold, for each activity of a ticket)
// layer: L1
// covers: desk/bin/model-router-activity.mjs desk/bin/model-router.mjs
// Hand-written policies, snapshots and ticket facts: what software does, the static order, each gate's
// refusal, and when a held activity is worth checking again. Nothing is read or sent.
import { activitiesOf, evaluateActivities } from '../desk/bin/model-router-activity.mjs';
import { ACTIVITIES, checkPolicy, sensitivityOf, takeSnapshot } from '../desk/bin/model-router.mjs';
import { makerOf } from '../desk/bin/models-common.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const EVIDENCE = { verified_at: '2026-12-01T00:00:00.000Z', expires_at: '2026-12-10T00:00:00.000Z' };
const cand = (over = {}) => ({ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high', tools: ['bash', 'edit'],
  data_handling: 'no-training', evidence: EVIDENCE, ...over });
const sonnet = (over) => cand({ model: 'claude-sonnet-5-5', effort: 'medium', ...over });
const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';
const KIMI = 'opencode-go/kimi-k3.1-pro@claude-code:high';
const load = (over = {}) => {
  const r = checkPolicy({ requirements: { harnesses: ['claude-code'], tools: ['bash', 'edit'], context_tokens: 200000, data_handling: ['no-training'] },
    candidates: [cand(), sonnet(), cand({ provider: 'opencode-go', model: 'kimi-k3.1-pro' })], ...over });
  if (r.invalid) throw new Error(`fixture policy invalid: ${r.invalid}`);
  return r;
};
const ALL = Object.keys(ACTIVITIES);
const EVERYWHERE = Object.fromEntries(ALL.filter((a) => ACTIVITIES[a].software !== 'only').map((a) => [a, { routes: [OPUS, KIMI] }]));
const HEAD = 'a'.repeat(40);
const FACTS = { sensitivity: 'ordinary', head: HEAD, moved: false, authors: ['codex'] };
const judge = (loaded, activities, facts = {}, standing = () => ({ allowance: 'ok' })) =>
  evaluateActivities({ policy: loaded.policy, snapshot: takeSnapshot(loaded, { now: NOW, rows: [], standing }), activities, facts: { ...FACTS, ...facts } });
const one = (...a) => judge(...a).at(-1);
const reasonsOf = (d, route) => d.rejections.find((r) => r.route === route)?.reasons ?? [];
const has = (d, route, reason) => reasonsOf(d, route).includes(reason);

// ---- every activity -------------------------------------------------------------------------------
{
  const ds = judge(load({ activities: EVERYWHERE }), ALL);
  t('every activity gets one decision', ds.map((d) => d.activity), ALL);
  t('software does tests and releases, and goes first at intake and recovery', ds.filter((d) => d.route === 'software').map((d) => `${d.activity}:${d.basis}`),
    ['intake:deterministic', 'tests:deterministic', 'release:deterministic', 'recovery:deterministic']);
  t('... which keep the model they would turn to', ds.filter((d) => d.escalation).map((d) => `${d.activity} ${d.escalation.route} ${d.escalation.basis}`), [`intake ${OPUS} static_order`, `recovery ${OPUS} static_order`]);
}

// ---- AC1: no eligible model -----------------------------------------------------------------------
{
  const spent = (c) => ({ allowance: 'exhausted', resets_at: c.effort === 'high' ? '2026-12-03T17:00:00.000Z' : '2026-12-03T15:00:00.000Z' });
  const two = { candidates: [cand(), sonnet()], activities: { research: { routes: [OPUS, SONNET] } } };
  const d = one(load(two), ['research'], {}, spent);
  t('AC1 with every allowance spent the activity is held', [d.route, d.basis], [null, 'hold']);
  t('AC1 ... each route is recorded with its reason and its own next check', d.rejections.map((r) => [r.route, r.reasons.join(), r.next.event, r.next.at]), [
    [OPUS, 'allowance_exhausted', 'usage-reset', '2026-12-03T17:00:00.000Z'],
    [SONNET, 'allowance_exhausted', 'usage-reset', '2026-12-03T15:00:00.000Z']]);
  t('AC1 ... and the activity is next checked at the first of them', d.next_check, { event: 'usage-reset', at: '2026-12-03T15:00:00.000Z' });
  const both = one(load({ candidates: [cand({ evidence: undefined })] }), ['build'], {}, spent);
  t('AC1 a route with two reasons waits for the one with no known time, not the reset', [both.rejections[0].reasons, both.next_check], [['evidence_missing', 'allowance_exhausted'], { event: 'evidence-renewed', at: null }]);
  const later = one(load({ candidates: [cand({ evidence: { verified_at: '2026-12-04T00:00:00.000Z', expires_at: EVIDENCE.expires_at } })] }), ['build'], {}, spent);
  t('AC1 ... and one with two known times waits for the later', later.next_check, { event: 'evidence-starts', at: '2026-12-04T00:00:00.000Z' });
  const fable = one(load({ candidates: [cand({ model: 'claude-fable-5-1' })] }), ['build'], {}, spent);
  t('AC1 a route no wait lifts is never, and the activity waits for another policy', [fable.rejections[0].next.event, fable.next_check], ['never', { event: 'policy-changes', at: null }]);
}

// ---- AC2: the gates -------------------------------------------------------------------------------
{
  const p = load({ activities: EVERYWHERE });
  t('AC2 independence: another maker than the author\'s may review', one(p, ['review']).route, OPUS);
  t('AC2 ... the author\'s own may not', [one(p, ['review'], { authors: ['claude'] }).basis, reasonsOf(one(p, ['review'], { authors: ['claude'] }), OPUS)], ['hold', ['self_review']]);
  t('AC2 ... with any of its models, nor where it wrote only some of the work', reasonsOf(one(load({ activities: { review: { routes: [SONNET] } } }), ['review'], { authors: ['codex', 'claude'] }), SONNET), ['self_review']);
  t('AC2 ... nor may anyone where a start\'s model was not confirmed, or no start is known', [['codex', null], []].map((authors) => reasonsOf(one(p, ['review'], { authors }), OPUS)), [['author_unknown'], ['author_unknown']]);
  t('AC2 ... and a held review is for a person', one(load({ candidates: [cand()], activities: { review: { routes: [OPUS] } } }), ['review'], { authors: ['claude'] }).next_check, { event: 'person-reviews', at: null });
  const refute = one(p, ['review', 'refutation']);
  t('AC2 a refutation may not be by the maker of the review it checks', [refute.basis, reasonsOf(refute, OPUS)], ['hold', ['same_reviewer']]);
  t('AC2 ... and with no review to check is held', reasonsOf(one(p, ['refutation']), OPUS), ['reviewer_unknown']);
  t('AC2 head: with no commit recorded, neither tests nor release goes ahead', judge(p, ['tests', 'release'], { head: null }).map((d) => [d.basis, d.next_check.event]), [['hold', 'head-recorded'], ['hold', 'head-recorded']]);
  t('AC2 ... nor a review', reasonsOf(one(p, ['review'], { head: null }), OPUS), ['head_unknown']);
  t('AC2 ... nor any of them once the branch has moved off it', [reasonsOf(one(p, ['release'], { moved: true }), 'software'), reasonsOf(one(p, ['review'], { moved: true }), OPUS)], [['head_moved'], ['head_moved']]);
  t('AC2 rights: a sensitive ticket has no route until the policy names one', judge(p, ['build', 'research'], { sensitivity: 'sensitive' }).map((d) => d.basis), ['hold', 'hold']);
  t('AC2 ... nor does one not known to be ordinary', reasonsOf(one(p, ['build'], { sensitivity: 'unknown' }), OPUS), ['sensitive_disallowed']);
  const zero = load({ requirements: { harnesses: ['claude-code'], tools: ['bash'], context_tokens: 200000, data_handling: ['no-training', 'zero-retention'] },
    candidates: [cand(), sonnet({ data_handling: 'zero-retention' })], sensitive: { data_handling: ['zero-retention'] } });
  t('AC2 ... and then only that one', [one(zero, ['build'], { sensitivity: 'sensitive' }).route, one(zero, ['build']).route], [SONNET, OPUS]);
  const needs = (over) => one(load({ activities: { research: { routes: [OPUS], ...over } } }), ['research']);
  t('AC2 tools and context: an activity\'s own are asked for', [reasonsOf(needs({ tools: ['web'] }), OPUS), reasonsOf(needs({ context_tokens: 5_000_000 }), OPUS)], [['tools_insufficient'], ['context_insufficient']]);
  t('AC2 context: a model whose window is not recorded is not taken for a large one', has(one(p, ['build']), KIMI, 'context_unknown'), true);
  t('AC2 spend: a route paid per use is excluded', has(one(load({ candidates: [cand(), cand({ provider: 'gateway', model: 'glm-5' })] }), ['build']), 'gateway/glm-5@claude-code:high', 'spend_unapproved'), true);
}

// ---- AC3: an unknown prior ------------------------------------------------------------------------
{
  const p = load({ activities: { research: { routes: [SONNET, OPUS] } } });
  const order = one(p, ['research']);
  t('AC3 with no prior known the activity\'s own order decides', [order.route, order.basis, order.prior], [SONNET, 'static_order', 'unknown']);
  t('AC3 ... past a route that fails a check', one(p, ['research'], {}, (c) => ({ allowance: c.effort === 'high' ? 'ok' : 'unusable' })).route, OPUS);
  const bare = judge(load(), ['build', 'research', 'planning', 'review', 'repairs']);
  t('AC3 rollback: a policy with no activities block holds all but the build it already covered', bare.map((d) => d.basis), ['static_order', 'hold', 'hold', 'hold', 'hold']);
  t('AC3 ... for having no approved route', reasonsOf(bare[1], OPUS), ['role_unapproved']);
}

// ---- what a session goes through, who made a model, what is sensitive -----------------------------
t('a session at Stage 4b reviews and refutes', activitiesOf({ stage: '4b', kind: 'handoff' }), ['review', 'refutation']);
t('a fix try repairs, and a resume recovers first', [activitiesOf({ stage: 'fix', kind: 'fix', fix: 'checks' }), activitiesOf({ stage: '7', kind: 'resume' })], [['repairs', 'tests'], ['recovery', 'release']]);
t('... but one that only reviews is a review, one that only takes screenshots repairs nothing, and one of no known kind could be any',
  ['rereview', 'capture', null].map((fix) => activitiesOf({ stage: 'fix', kind: 'fix', fix })), [['review', 'refutation'], ['tests'], ['review', 'refutation', 'repairs', 'tests']]);
t('a stage the row does not say could be any', activitiesOf({ kind: 'resume' }).toSorted(), ALL.toSorted());
t('the stages between them reach every activity', [...new Set(['0', '4b', '7', 'fix'].flatMap((stage) => activitiesOf({ stage, kind: 'resume' })))].toSorted(), ALL.toSorted());
t('a model\'s maker is its own whoever serves it, and unknown for a bare name of neither', ['claude-opus-5-5', 'gateway/claude-opus-5-5', 'gpt-6.1-sol', 'opencode-go/kimi-k3.1-pro', 'kimi-k3.1-pro', 'unknown', null].map(makerOf),
  ['claude', 'claude', 'codex', 'opencode-go', null, null, null]);
t('sensitivity comes from the planned files, unknown with none', [['src/auth/session.ts'], ['db/migrations/01.sql'], ['src/author.ts'], []].map((f) => sensitivityOf({ files_in_scope: f })).concat(sensitivityOf(null)),
  ['sensitive', 'sensitive', 'ordinary', 'unknown', 'unknown']);
t('... in a name joined by its case alone too', ['src/LoginForm.tsx', 'src/hooks/useAuth.ts', 'lib/paymentIntent.ts', 'src/JWTAuth.ts', 'src/OAuthClient.ts', 'src/LogIn.tsx', 'src/PassWord.ts', 'src/AuthorCard.tsx', 'src/useAuthor.ts'].map((f) => sensitivityOf({ files_in_scope: [f] })),
  ['sensitive', 'sensitive', 'sensitive', 'sensitive', 'sensitive', 'sensitive', 'sensitive', 'ordinary', 'ordinary']);
t('... and in a name whose word is itself split by case, or by a dash, and joined to another', ['src/LogInForm.tsx', 'src/hooks/useLogIn.ts', 'src/PassWordField.tsx', 'src/log-in-form.tsx', 'src/PASSword.ts', 'src/LogInput.tsx', 'src/LogInsights.tsx'].map((f) => sensitivityOf({ files_in_scope: [f] })),
  ['sensitive', 'sensitive', 'sensitive', 'sensitive', 'sensitive', 'ordinary', 'ordinary']);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
