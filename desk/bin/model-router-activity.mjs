// The shadow router's recommendation for one activity of a ticket (model-router.mjs ACTIVITIES), judged
// from the same eligibility snapshot as a build's. Pure: it reads nothing, sends nothing and starts
// nothing, and model-router-observe.mjs records what it returns.
//
// What software does goes to software. Any other activity goes to the first route approved for it, in the
// policy's order, that passes every check, or is held where none does: no route's chance of passing is
// known for an activity, so none is ranked by a guess (`prior` is `unknown`). `software` is never an
// authority to release or merge: it says no model is needed, and nothing about approvals or CI.
//
// Beside model-router.mjs eligibility's reasons, a route is excluded for an activity by:
//   role_unapproved       the policy does not approve it for this activity
//   sensitive_disallowed  the ticket is sensitive, or not known not to be, and the policy's `sensitive`
//                         does not name how the route handles data
//   head_unknown          the activity works on one commit, and none is recorded
//   head_moved            the pull request's recorded commit is not the one its worktree is at
//   author_unknown        the activity checks work, and what model wrote some of it was not confirmed
//   self_review           its model's maker wrote some of the work
//   reviewer_unknown      a refutation with no review recommended for it to check
//   same_reviewer         a refutation by the maker of the review it checks
import { ACTIVITIES, eligibility, parseRoute } from './model-router.mjs';

// Who made a model: Claude's and OpenAI's by name whoever serves them, any other's as its provider, null
// for a bare name of neither.
export function makerOf(model) {
  const parts = String(model ?? '').toLowerCase().split('/');
  const name = parts.at(-1);
  if (/^(claude|opus|sonnet|haiku|fable)\b/.test(name)) return 'claude';
  if (/^(gpt|codex)\b/.test(name)) return 'codex';
  return parts.length > 1 && parts[0] ? parts[0] : null;
}
const makerOfRoute = (id) => { const r = parseRoute(id); return r ? makerOf(`${r.provider}/${r.model}`) : null; };

// The activities a session starting where a pass's candidate row says goes through: a fix try repairs, a
// resume recovers first, and any other carries on from its stage to its next handoff.
const FROM_STAGE = Object.freeze({
  0: ['intake', 'research', 'planning', 'build', 'tests'], 1: ['research', 'planning', 'build', 'tests'], 2: ['research', 'planning', 'build', 'tests'],
  3: ['build', 'tests'], 4: ['tests'], '4b': ['review', 'refutation'], 5: ['tests'], 6: ['tests'], 7: ['release'], 8: ['release'], 9: ['release'],
  fix: ['repairs', 'tests'],
});
export const activitiesOf = ({ stage, kind } = {}) => [...(kind === 'resume' ? ['recovery'] : []), ...(FROM_STAGE[stage] ?? Object.keys(ACTIVITIES).filter((a) => a !== 'recovery'))];

const SENSITIVE = /(^|[^a-z])(o?auth|authentication|authorization|logins?|credentials?|secrets?|passwords?|payments?|billing|legal|privacy|permissions?|migrations?)([^a-z]|$)/i;
// Whether a triage record's planned files touch sensitive ground.  -> 'sensitive' | 'ordinary' | 'unknown'
// with no record, or none that names its files
export function sensitivityOf(record) {
  const files = record?.files_in_scope;
  if (!Array.isArray(files) || !files.length || !files.every((f) => typeof f === 'string')) return 'unknown';
  return files.some((f) => SENSITIVE.test(f)) ? 'sensitive' : 'ordinary';
}

// ---- when to look again ---------------------------------------------------------------------------
const EVENTS = Object.freeze({
  'usage-reset': ['allowance_exhausted'],
  'evidence-starts': ['evidence_unverified'],
  'evidence-renewed': ['evidence_missing', 'evidence_expired'],
  'bench-passes': ['bench_unpassed'],
  'next-reading': ['not_in_snapshot', 'endpoint_unusable'],
  'person-signs-in': ['login_missing'],
  'head-recorded': ['head_unknown'],
  'next-pass': ['head_moved'],
  'person-reviews': ['author_unknown', 'self_review', 'reviewer_unknown', 'same_reviewer'],
  never: ['model_prohibited', 'spend_unapproved', 'local_inactive'],
});
// What lifts one reason, with when where that is known. One not listed waits for the policy to change.
function liftOf(reason, route, snapshot) {
  const event = Object.keys(EVENTS).find((e) => EVENTS[e].includes(reason)) ?? 'policy-changes';
  const at = event === 'usage-reset' ? snapshot.routes?.[route]?.resets_at : event === 'evidence-starts' ? snapshot.provenance?.[route]?.verified_at : null;
  return { event, at: at ?? null };
}
// A route waits for the last of its reasons to lift: one that never does, else one with no known time,
// else the latest.
function nextOf(reasons, route, snapshot) {
  const lifts = reasons.map((r) => liftOf(r, route, snapshot));
  return lifts.find((l) => l.event === 'never') ?? lifts.find((l) => l.at === null) ?? lifts.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
}
// Each excluded route with every reason and when it is next worth checking.
//   ranked: eligibility's rows  -> [{ route, reasons, next: { event, at } }]
export const rejectionsOf = (ranked, snapshot) => ranked.filter((e) => !e.eligible)
  .map((e) => ({ route: e.route, reasons: e.excluded, next: nextOf(e.excluded, e.route, snapshot) }));
// The first time any of them may be eligible: the earliest known, else one with no time, else a new policy.
function soonest(rejections) {
  const open = rejections.map((r) => r.next).filter((n) => n.event !== 'never');
  const dated = open.filter((n) => n.at !== null);
  if (dated.length) return dated.reduce((a, b) => (Date.parse(b.at) < Date.parse(a.at) ? b : a));
  return open[0] ?? { event: 'policy-changes', at: null };
}

// ---- one activity ---------------------------------------------------------------------------------
const headReasons = (spec, f) => (!spec.head ? [] : !f.head ? ['head_unknown'] : f.at && f.at !== f.head ? ['head_moved'] : []);

function independenceReasons(activity, route, f) {
  const maker = makerOfRoute(route);
  const out = [];
  if (!f.authors?.length || f.authors.includes(null)) out.push('author_unknown');
  if (f.authors?.includes(maker)) out.push('self_review');
  if (activity === 'refutation') {
    if (!f.reviewer) out.push('reviewer_unknown');
    else if (f.reviewer === maker) out.push('same_reviewer');
  }
  return out;
}

// Every candidate judged for `activity`: the routes approved for it first, in its order.
function rankFor(policy, snapshot, activity, f) {
  const own = policy.activities?.[activity];
  const { routes = activity === 'build' ? policy.candidates.map((c) => c.route) : [], ...needs } = own ?? {};
  const handling = new Map(policy.candidates.map((c) => [c.route, c.data_handling]));
  const place = (e) => { const i = routes.indexOf(e.route); return i < 0 ? routes.length : i; };
  return eligibility({ ...policy, requirements: { ...policy.requirements, ...needs } }, snapshot).map((e) => {
    const excluded = [...e.excluded, ...(routes.includes(e.route) ? [] : ['role_unapproved']),
      ...(f.sensitivity !== 'ordinary' && !policy.sensitive?.data_handling.includes(handling.get(e.route)) ? ['sensitive_disallowed'] : []),
      ...headReasons(ACTIVITIES[activity], f), ...(ACTIVITIES[activity].independent ? independenceReasons(activity, e.route, f) : [])];
    return { ...e, eligible: !excluded.length, excluded };
  }).sort((a, b) => place(a) - place(b));
}

const HOLD = Object.freeze({ route: null, basis: 'hold' });
function evaluate(policy, snapshot, activity, f) {
  const spec = ACTIVITIES[activity];
  if (spec.software === 'only') {
    const why = headReasons(spec, f);
    const rejections = why.length ? [{ route: 'software', reasons: why, next: nextOf(why, 'software', snapshot) }] : [];
    return { activity, ...(why.length ? HOLD : { route: 'software', basis: 'deterministic' }), rejections, next_check: why.length ? soonest(rejections) : null };
  }
  const ranked = rankFor(policy, snapshot, activity, f);
  const first = ranked.find((e) => e.eligible);
  const model = first ? { route: first.route, basis: 'static_order', ...(first.caveats.length ? { caveats: first.caveats } : {}) } : HOLD;
  const rejections = rejectionsOf(ranked, snapshot);
  return { activity, ...(spec.software === 'first' ? { route: 'software', basis: 'deterministic', escalation: model } : model), prior: 'unknown', rejections, next_check: first ? null : soonest(rejections) };
}

// Each of `activities` for one ticket, in order, a refutation judged against the review recommended here.
//   policy, snapshot: model-router.mjs loadPolicy's and takeSnapshot's, of one digest
//   facts: { sensitivity (sensitivityOf), head (the commit its work is recorded at, or null), at (the
//          commit its worktree is at, or null), authors ([makerOf], null for one not confirmed) }
//   -> [{ activity, route: <route id> | 'software' | null, basis: 'deterministic' | 'static_order' | 'hold',
//         escalation? (the model's own { route, basis } where software goes first), prior?, caveats?,
//         rejections: [{ route, reasons, next }], next_check: { event, at } | null with nothing held }]
export function evaluateActivities({ policy, snapshot, activities, facts }) {
  let reviewer = null;
  return activities.map((activity) => {
    const d = evaluate(policy, snapshot, activity, { ...facts, reviewer });
    if (activity === 'review') reviewer = makerOfRoute(d.route);
    return d;
  });
}
