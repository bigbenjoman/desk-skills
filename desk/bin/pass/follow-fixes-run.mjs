// What the "follow fixes" step does once pass/follow-fixes.mjs has decided: the search for a ticket that
// already names a failing check, and the Bug. Each takes the pass context (pass/ctx.mjs) first.
import { promotionPr } from '../batch-state.mjs';
import { jiraProjects } from '../design-refs.mjs';
import { lastMergeOf } from '../intake.mjs';
import { scrub } from '../investigator.mjs';
import { jiraSearch } from '../jira-search.mjs';
import { decideFollowFixes, followBug, namingJql, namingTicket } from './follow-fixes.mjs';
import { mergeReleased } from './follow-waits.mjs';
import { createBug } from './undraft-run.mjs';
import { join } from 'node:path';

const SEARCH_MAX = 50;

// Whether this pass may file a Bug for a failed step.
export const mayFileFixes = (ctx) => ctx.onJira && ctx.E.permission('jira-create') === 'yes';

// The merge a step of ticket `key` waiting for a release (`cond`, follow-waits.mjs waitCond) waits to see in
// one, as pass/follow-waits.mjs mergeReleased takes it: that of the ticket that fixes it, from queue `qx` or
// else GitHub (`lastMerge`, intake.mjs lastMergeOf), or { error } where neither gives it. Its own ticket's
// where nothing fixes it, or the fix was done with no PR.
export function heldMerge(qx, key, cond, lastMerge = lastMergeOf) {
  const of = (t, sha) => ({ sha, landed: t && promotionPr(qx, t)?.merge_commit, url: t?.pr_status?.url });
  const own = () => of(qx.tickets[key], cond.sha);
  if (!cond.fix) return own();
  const fix = qx.tickets[cond.fix], sha = fix?.pr_status?.merge_commit ?? lastMerge(cond.fix);
  if (sha === undefined) return { error: `the merge commit of ${cond.fix}, which fixes it, could not be read` };
  return sha ? of(fix, sha) : own();
}
// Whether the installed release holds that merge, for pass/follow-waits.mjs checkWait's read.released.
export function stepReleased(qx, key, cond, repo, holds) {
  const merge = heldMerge(qx, key, cond);
  return merge.error ? merge : mergeReleased(merge, repo, holds);
}
// Whether production runs that merge, for checkWait's read.produced, as `gateOf(qx, t, s)` (needs-you.mjs
// followGate) judges a step's own production gate. That gate is also taken as held where production could not
// be checked: this one is then too only where the step's own is, as its read is judged as unlive there
// (follow-reads.mjs readResult), and is an error, which lists the step, where only the fix's could not be.
export function fixInProduction(qx, key, cond, gateOf, lastMerge = lastMergeOf) {
  const merge = heldMerge(qx, key, cond, lastMerge);
  if (merge.error) return merge;
  const own = qx.tickets[key], fix = qx.tickets[cond.fix], gate = (t) => gateOf(qx, t, { after: 'production' });
  const g = gate(merge.sha ? { ...fix, pr_status: { ...fix?.pr_status, merge_commit: merge.sha } } : own);
  if (!g.held) return { holds: false, note: 'done, its code not in production yet' };
  return g.on === 'production' || gate(own).on !== 'production' ? { holds: true } : { error: g.note };
}

// The step as runSteps takes it. `out(qx)` is the snapshot's `out` for queue `qx`; `handlers` are the pass's
// shared ones. The record is written at once, so a pass stopped after filing does not file again.
export const followFixesStep = (ctx, { out, handlers }) => ({
  name: 'follow fixes', decide: decideFollowFixes, report: ctx.report,
  snapshot: () => { const qx = ctx.queue(); return { tickets: qx.tickets, out: out(qx), files: mayFileFixes(ctx), now: Date.now(), dry: ctx.dry }; },
  handlers: { ...handlers, find: (a) => findFix(ctx, a), file: (a) => fileFix(ctx, a), set: (a) => { handlers.set(a); ctx.flushQueue(); } },
});

// The open ticket naming step `a.step`'s failing check: { key }, null where none does, or { why } where
// that could not be read.
export function findFix(ctx, a, search = jiraSearch) {
  const [project] = jiraProjects(ctx.E.configValues('jira-project'));
  if (!project) return { why: 'config §4 Jira project is unset' };
  const t = ctx.queue().tickets[a.key];
  const r = search({ partial: true }, namingJql(project, a.step), SEARCH_MAX, ['description', 'issuetype']);
  if (!r.ok) return { why: r.why };
  const key = namingTicket(r.issues, a.step, { own: a.key, pr: t.result?.pr });
  return key || !r.more ? { key } : { why: `more than ${SEARCH_MAX} open tickets match, and none of the newest names it` };
}

// Files the one Bug for ticket `a.key`'s failed steps, with no personal data or secret in it: { key } or { why }.
export function fileFix(ctx, a) {
  const { summary, body } = followBug(ctx.queue().tickets[a.key], a.steps, { repo: ctx.GH_REPO, base: ctx.REPO_DEFAULT, today: ctx.PASS_AT.slice(0, 10) }); // cut-ok: a date
  const made = createBug(ctx, { summary: scrub(summary), body: scrub(body), dir: join(ctx.state, 'follow-fixes'), id: `${a.key}\n${a.steps.map((s) => s.step).join('\n')}` });
  // One it made and then failed on is filed all the same.
  return made.key ? { key: made.key } : { why: made.why };
}
