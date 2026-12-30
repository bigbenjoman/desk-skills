// What a person does about something that waits on them, as a code set where the step is made: on a draft's
// undraft record (undraft.mjs), a PR's stuck record (fix-tries.mjs), a park of desk's own (`park.act`), a
// merge driver note's prefix (desk-q-merge-holds.mjs), or by the unblock map for a step only it words. The
// map joins two steps only where their codes are the same, never because their words are. It loads nothing.

// Each code's name for the one step that several asks of it make. A function takes what the ask is about,
// and only asks about the same thing join; null is an ask that never joins another.
const SEATED = ', each only once Codex has read its head where Codex reviews the repo'; // a joined step shows no PR's own command
const ACTS = {
  // to a PR
  merge: `one round of merges${SEATED}`,
  approve: 'one round of PR approvals',
  hold: `one round of merge holds${SEATED}`,
  undraft: 'one round of undrafts',
  conflict: 'one round of merge conflicts',
  checks: 'one round of failing checks',
  feedback: 'one round of review feedback',
  review: 'one round of PR reviews',
  chase: 'one round of reviews to chase', // another account's, which a ticket is parked on
  settle: 'one round of reviews to settle',
  push: 'one round of fresh merge refs',
  update: 'one round of branches to update',
  designs: 'one round of design files to take out',
  tree: 'one round of merged-tree checks',
  shots: 'one round of screenshots to put in',
  spine: 'one round of specs to approve',
  setup: 'one round of config rows to set',
  gaps: 'one round of review gaps',
  change: 'one round of PRs to change',
  reviewer: 'one fix of the reviewer check',
  'outage-hold': 'one config row that lets desk re-run checks',
  trigger: (base) => `one round of PRs on ${base} (add it to the CI trigger of each)`,
  sync: (base) => `one round of PRs on ${base} (sync it for each)`,
  'base-push': (base) => `one push of ${base} to allow`,
  outage: (login) => `one outage of ${login} to settle`,
  bump: 'one round of Dependabot PRs desk never merges', // these two are ask-groups.mjs's
  'bump-review': 'one round of Dependabot PRs to review',
  // to a ticket
  admit: 'one admit',
  'approve-ticket': 'one approval',
  drop: 'one round of requeue or drop',
  requeue: 'one round of requeues',
  retriage: 'one round of tickets to drop and triage afresh',
  release: 'one round of releases',
  worktree: 'one round of worktrees to free',
  design: 'one round of designs',
  session: 'one round of interactive sessions', // tickets no worker takes (ask-groups.mjs)
  land: 'one round of code to land',
  links: 'one round of links to make',
  unlink: 'one round of links to remove',
  'jira-done': 'one round of tickets to mark Done',
  // what a question or a step asks for
  priced: 'one priced run',
  phone: 'one phone session',
  prod: 'one round of production OKs',
  staging: 'one session on staging',
  production: 'one look at production', // a check after merge's (ask-groups.mjs); `prod` is an OK to give
  deploy: 'one deploy window', // a repo's merged tickets' own deploy steps (ask-groups.mjs)
  signin: 'one sitting of sign-ins',
  signoff: 'one sign-off sitting',
  connection: "one look at this machine's connection",
  // one of a kind: its own question, step, ticket or cause
  answer: null, step: null, first: null, finish: null, clear: null, fix: null, backlog: null, look: null, 'prod-owner': null,
};

export const isAct = (act) => Object.hasOwn(ACTS, act ?? '');
// Code `act`, about `on` where it is one of a kind or asks about one thing, as a step carries it:
// { act, together }, `together` null where it joins no other.
export function stepAct(act, on = null) {
  const name = ACTS[act];
  return { act: typeof name === 'string' ? act : `${act}:${on ?? ''}`, together: typeof name === 'function' ? name(on) : name ?? null };
}
// The name several steps of code `code` go by, as stepAct gave it (`trigger:main`), or null where it joins none.
export function actName(code) {
  const [act, ...on] = String(code ?? '').split(':');
  return isAct(act) ? stepAct(act, on.join(':')).together : null;
}
