// Parks whose step only another person can take, routed to them (route-step.mjs). A ticket assigned to
// the person, parked on a step config §4 People gives another role, is assigned to that role's person in
// Jira with a comment holding the exact ask, under config §3 jira-route: at `yes` it is routed here, at
// `ask` the drafted route is recorded on the park (park.route) for needs-you to recommend once, and
// anything else records who could take the step (park.could_do), which needs-you names. An owner the
// ticket names who does not resolve exactly (a name no one Jira user has exactly, a mention of no active
// account) is passed over for the role's §4 People person; one that still does not resolve is recorded
// the same way, with why. A could_do naming an owner the ticket gave who did not resolve, with no §4
// People person to fall back to, is decided again by its role on the next pass, once (route-step.mjs
// redecideByRole), rather than left frozen. Once routed (park.routed) the
// ticket waits on them, not on the person. Their answer, a comment on the ticket after the route, is
// recorded in the ticket's Decisions and its briefing, the ticket goes back to the person in Jira, and a
// worker resumes it; a lane left for a person stays parked for one, with the answer recorded.
//
// A review gap is routed the same way: a ticket done on an open PR whose review holds gaps only a
// person's call settles (fix-tries.mjs routableGaps), every one of them a step of the same other role.
// What is done is kept on the ticket as gap_step ({pr, route | could_do | routed}), for that PR only.
// Once answered, the answer goes to a worker on the PR as the gaps call (fix-tries.mjs gapsFix), as the
// person's own answer through needs-you would.
//
// A generator run by runSteps. Its actions, beside the shared `set` and `report`:
//   assignee {key}                       -> {mine} whether the ticket is the person's in Jira, or {why}
//   ticket-text {key}                    -> {text} the ticket's description and comments, read for an
//                                           owner they name for the step (route-step.mjs ownersFor), or {why}
//   resolve-user {name}                  -> {id} the one Jira user named exactly so, or {why}
//   resolve-account {account}            -> {id} where a mention's account is one active person, or {why}
//   route {key, account, body}           -> {ok} once assigned to account and commented, {assigned, why}
//                                           assigned with the comment owed (posted next pass), or {why}
//   answer {key, routed}                 -> {text, at} the routed person's answer, null with none, or {why}
//   assign-back {key}                    -> {ok} once assigned to the person again, or {why}
//   record-answer {key, text, at, by}    the answer in the ticket's Decisions and its briefing
//   requeue {key}                        -> queue.mjs requeue's {ok, out}
//   check {key, cond}                    -> the park's clears-when check, as the clears step reads it (parks.mjs)
//   gaps {key}                           -> {gaps} the PR's routable review gaps (routableGaps), or {why}
//   gaps-fix {key, answer}               -> {ok, out} once the gaps call is set as its fix and requeued
import { isHeld, spinePark, leftPark, planPark, needsSession, passRuns, routedOpen } from '../batch-state.mjs';
import { describeCond, recorded } from '../clears-when.mjs';
import { codexAttemptOf } from '../codex-attempt.mjs';
import { set, say } from './shared.mjs';
import { stepRole, ownerOf, ownersFor, rowIsPerson, routeStep, settleStep, settledRoute, roleLabel, redecideByRole, withdrawnBody, withdrawnMarker, TICKET_ROLE } from '../route-step.mjs';

// A park this step may act on: the worker's own park, on a tracker ticket, that no session, gate or
// gated write has, and no hold or batch-level park stands behind. A parked ticket with no park record
// (one held behind another, held_by) has no step to route. Nor has a Codex attempt's: its question is the
// supervisor's (a patch to publish, or why one was not), never an ask of the worker's, and quotes paths and
// file names that could read as a role's words or hold what Codex read. One already routed is still settled.
const routable = (t, s) => t.state === 'parked' && !!t.park && !isHeld(t) && !spinePark(t) && !leftPark(t) && !planPark(t)
  && !t.park.claim?.session && !t.park?.gate?.asked && !t.park?.approve && (!codexAttemptOf(t) || !!t.park.routed) && s.trackerKeys.has(t.key);
// A ticket done on an open PR whose review gaps this step may act on: one the snapshot found held on
// them (gapHeld), or one already routed for its current PR, on a tracker ticket with no hold.
const gapStepOf = (t) => (t.gap_step && t.result?.pr != null && Number(t.gap_step.pr) === Number(t.result.pr) ? t.gap_step : null);
const gapRoutable = (t, s) => t.state === 'done' && !isHeld(t) && s.trackerKeys.has(t.key) && (s.gapHeld?.has(t.key) || !!gapStepOf(t)?.routed);

// How each kind keeps what it did: a park on its park, a review gap on gap_step for its PR.
const keep = (t, kind, name, value) => (kind === 'park'
  ? set(t.key, `park.${name}=${JSON.stringify(value)}`)
  : set(t.key, `gap_step=${JSON.stringify({ pr: t.result.pr, [name]: value })}`));

// The snapshot: tickets, onJira, trackerKeys (the keys that are tracker keys), perm (§3 jira-route), people
// (route-step.mjs peopleRows), me (the person's name), meAccount (their §1 Jira account id), needsRole (key
// -> its park file's needs_role), gapHeld (the keys done on an open PR held on review gaps the person
// settles), passAt (ISO), dry.
export function* decideRouteSteps(s) {
  if (!s.onJira) return;
  for (const t of Object.values(s.tickets)) {
    if (routable(t, s)) {
      if (t.park.routed) { if (!t.park.routed.answered) yield* settleRouted(t, s, 'park', t.park.routed); continue; }
      // Asked once, or named once: never again for the same park, but for a ticket-named owner who did not
      // resolve, decided again by role.
      const byRole = redecideByRole(t.park.could_do);
      if (t.park.route || (t.park.could_do && !byRole)) continue;
      const needs = s.needsRole?.[t.key];
      const role = stepRole({ needsRole: byRole && String(needs ?? '').trim().toLowerCase() === TICKET_ROLE ? null : needs, text: t.park.question, people: s.people, me: s.me });
      if (role && !rowIsPerson(role, s.people, { me: s.me })) { if (yield* stillWaits(t)) yield* routeOne(t, s, 'park', role, String(t.park.question ?? ''), byRole); }
      else if (byRole && !s.dry) yield keep(t, 'park', 'could_do', { ...t.park.could_do, by_role: true });
      continue;
    }
    if (!gapRoutable(t, s)) continue;
    // A route answered and sent to a worker is spent: gaps its next review holds start afresh.
    const g = gapStepOf(t)?.routed?.sent ? null : gapStepOf(t);
    if (g?.routed) { if (!g.routed.answered) yield* settleRouted(t, s, 'gaps', g.routed); continue; }
    const gByRole = redecideByRole(g?.could_do);
    if (g?.route || (g?.could_do && !gByRole) || !s.gapHeld?.has(t.key)) continue;
    const r = yield { type: 'gaps', key: t.key };
    if (r?.why) { yield say(t.key, 'clears', `${t.key}: PR #${t.result.pr} is held on review gaps, but they could not be read (${r.why}): read again next pass`); continue; }
    const gaps = r?.gaps ?? [];
    // Each gap's owner: a gap the person settles, or two roles between them, leaves them all the person's.
    const roles = gaps.map((text) => stepRole({ text, people: s.people, me: s.me }));
    if (!roles.length || roles.some((r) => !r || rowIsPerson(r, s.people, { me: s.me })) || new Set(roles).size !== 1) {
      if (gByRole && !s.dry) yield keep(t, 'gaps', 'could_do', { ...g.could_do, by_role: true });
      continue;
    }
    const ask = `PR #${t.result.pr}'s review leaves ${gaps.length === 1 ? 'a requirement gap' : `${gaps.length} requirement gaps`} only a person's call settles: ${gaps.join('; ')}`;
    yield* routeOne(t, s, 'gaps', roles[0], ask, gByRole);
  }
}

// Whether park t still waits on what it recorded, so its step is worth asking of anyone: false once that
// condition holds, which the clears step has already said. One that cannot be read is not routed this pass.
// Checking a push makes it, and a live read or host action is the pass's to run, so none of those is checked.
function* stillWaits(t) {
  const c = t.park.clears_when;
  if (!recorded(c) || c.kind === 'push-ok' || passRuns(c.kind)) return true;
  const r = yield { type: 'check', key: t.key, cond: c };
  if (r?.error) yield say(t.key, 'clears', `${t.key}: its step was not routed, as whether "${describeCond(c)}" already holds could not be read (${r.error}): read again next pass`);
  return !r?.error && !r?.holds;
}

// Ends the route of parked ticket t, whose PR #pr merged: assigned back to the person in Jira, as an answered
// one is, and its person told once in a comment that the step is no longer needed, where `s.routeNote` allows
// one. -> {ok: true, said} (`said` ends the pass's line, '' with no route open), or {why} where Jira refused.
export function* withdrawRoute(t, pr, s) {
  const h = routedOpen(t);
  if (!h || s.dry) return { ok: true, said: '' };
  const back = yield { type: 'assign-back', key: t.key };
  if (!back?.ok) return { why: `it was not assigned back to you from ${h.to} (${back?.why ?? 'no answer'})` };
  if (!s.routeNote) return { ok: true, said: `; its step is withdrawn from ${h.to} and it is assigned back to you, with no comment, as config §3 allows none` };
  const c = yield { type: 'post-once', key: t.key, mark: withdrawnMarker(t.key), body: withdrawnBody({ key: t.key, to: h.to, pr }) };
  if (!c?.ok) return { why: `the comment telling ${h.to} its step is no longer needed was not posted (${c?.out ?? 'no answer'})` };
  return { ok: true, said: `; ${h.to} is told on the ticket that its step is no longer needed, and it is assigned back to you` };
}

// Routing one park's or PR's step of `role` with `ask`, as §3 jira-route allows: to the owner the
// ticket's own text names for it, else (or where that owner does not resolve exactly) to the role's §4
// People person. `byRole`: decided again after a ticket-named owner did not resolve, by the row alone.
function* routeOne(t, s, kind, role, ask, byRole = false) {
  const row = ownerOf(role, s.people, { me: s.me });
  const rowWho = row ? `${row.name} (${row.label})` : `someone other than you (${roleLabel(role)})`;
  const what = kind === 'park' ? 'its step' : `its review gaps on PR #${t.result.pr}`;
  const stay = kind === 'park' ? 'parked' : 'with you';
  const a = yield { type: 'assignee', key: t.key };
  if (a?.why) { yield say(t.key, 'clears', `${t.key}: ${what} ${kind === 'park' ? 'is' : 'are'} for ${rowWho}, but its assignee could not be read (${a.why}): left ${stay}, read again next pass`); return; }
  if (!a?.mine) return;
  const prior = kind === 'park' ? t.park.could_do : gapStepOf(t)?.could_do;
  let found;
  if (byRole) found = row ? { owner: row, fallback: null } : null;
  else {
    const tx = yield { type: 'ticket-text', key: t.key };
    if (tx?.why) { yield say(t.key, 'clears', `${t.key}: ${what} ${kind === 'park' ? 'is' : 'are'} for ${rowWho}, but its text could not be read for an owner it names (${tx.why}): left ${stay}, read again next pass`); return; }
    found = ownersFor(role, tx?.text, s.people, { me: s.me, meAccount: s.meAccount });
  }
  if (!found) { if (byRole && !s.dry) yield keep(t, kind, 'could_do', { ...prior, by_role: true }); return; }
  const dry = s.dry ? ' (dry run)' : '';
  const left = kind === 'park' ? 'left parked for you' : 'left with you';
  const o = yield* routeStep({ key: t.key, owner: found.owner, fallback: found.fallback, ask, perm: s.perm, me: s.me, dry: s.dry });
  const owner = o.owner ?? found.owner;
  const who = `${owner.name} (${owner.label})`;
  const is = `${what} ${kind === 'park' ? 'is' : 'are'} for ${who}`;
  if (o.kind === 'could_do') {
    if (!s.dry) yield keep(t, kind, 'could_do', { to: owner.name, role: owner.role, ...(o.why ? { why: o.why } : {}), ...(byRole ? { by_role: true } : {}) });
    yield say(t.key, 'clears', o.why
      ? `${t.key}: ${is}, but ${o.why}: ${left}, naming who could take it${dry}`
      : `${t.key}: ${is}, and config §3 jira-route is "${s.perm}": ${left}, naming who could take it${dry}`);
    return;
  }
  if (o.kind === 'dry') { yield say(t.key, 'clears', `${t.key}: would ${s.perm === 'ask' ? 'recommend routing' : 'route'} ${what} to ${who} (dry run)`); return; }
  const fields = { to: owner.name, role: owner.role, account: o.account, ask };
  if (o.kind === 'ask') {
    yield keep(t, kind, 'route', { ...fields, body: o.body, at: s.passAt });
    yield say(t.key, 'clears', `${t.key}: ${is}, and config §3 jira-route is "ask": recommended once in needs-you, with the comment drafted`);
    return;
  }
  if (o.kind === 'failed') { yield say(t.key, 'clears', `${t.key}: ${is}, but it was not routed (${o.why}): ${kind === 'park' ? 'left parked' : left}, tried again next pass`); return; }
  // Routed, though perhaps with its comment owed: recorded either way, since it is now assigned to them.
  yield keep(t, kind, 'routed', { ...fields, at: s.passAt, ...(o.uncommented ? { uncommented: o.uncommented, body: o.body } : {}) });
  yield say(t.key, 'clears', o.uncommented
    ? `${t.key}: assigned to ${who} in Jira, but its comment was not posted (${o.uncommented}): the next pass posts it`
    : `${t.key}: ${kind === 'park' ? '' : `${what}: `}routed to ${who} in Jira, with the ask as a comment: it waits on them, not on you, until they answer on the ticket`);
}

// A routed step: its owed comment posted, and once its person has answered on the ticket, the ticket goes
// back to the person in Jira, the answer is recorded, and a worker resumes it: a park's from its park (a
// lane left for a person stays parked for one), a PR's review gaps as their call on the PR.
function* settleRouted(t, s, kind, routed) {
  const r = yield* settleStep({ key: t.key, routed, dry: s.dry });
  const h = r.commented ? settledRoute(routed) : routed;
  if (r.commented) yield keep(t, kind, 'routed', h);
  const label = roleLabel(h.role);
  if (r.kind === 'uncommented') { yield say(t.key, 'clears', `${t.key}: assigned to ${h.to}, but its comment is still not posted (${r.why}): tried again next pass`); return; }
  if (r.kind === 'unread') { yield say(t.key, 'clears', `${t.key}: routed to ${h.to}, but its comments could not be read (${r.why}): still waiting on them`); return; }
  if (r.kind === 'waiting') return;
  if (r.kind === 'dry') { yield say(t.key, 'clears', `${t.key}: ${h.to} answered: would assign it back to you and resume it (dry run)`); return; }
  if (r.kind === 'not-back') { yield say(t.key, 'clears', `${t.key}: ${h.to} answered, but it was not assigned back to you (${r.why}): tried again next pass`); return; }
  const a = r.answer;
  const by = `${h.to} (${label})`;
  yield { type: 'record-answer', key: t.key, text: a.text, at: a.at, by };
  if (kind === 'gaps') {
    // Answered either way: the answer is in its Decisions and briefing, and a refused requeue leaves the
    // PR's gaps on the person's list again, with it recorded. Once sent, gaps a later review holds on
    // the same PR may be routed afresh.
    const fx = yield { type: 'gaps-fix', key: t.key, answer: `${by} answered on the ticket: ${a.text}` };
    yield keep(t, kind, 'routed', { ...h, answered: a.at, ...(fx?.ok ? { sent: true } : {}) });
    yield say(t.key, 'clears', fx?.ok
      ? `${t.key}: ${h.to} answered on the ticket: assigned back to you, the answer recorded in its Decisions, and sent to a worker on PR #${t.result.pr} as the call on its review gaps`
      : `${t.key}: ${h.to} answered on the ticket and it is assigned back to you, but the gaps call was not sent to a worker (${String(fx?.out ?? 'no answer').split('\n').pop()}): its gaps are yours again, with the answer recorded`);
    return;
  }
  if (needsSession(t)) {
    yield keep(t, kind, 'routed', { ...h, answered: a.at });
    yield say(t.key, 'clears', `${t.key}: ${h.to} answered on the ticket: assigned back to you and the answer recorded; it is lane ${t.lane ?? 'C/D'}, so it stays parked for a session`);
    return;
  }
  const rq = yield { type: 'requeue', key: t.key };
  yield say(t.key, 'clears', rq?.ok
    ? `${t.key}: ${h.to} answered on the ticket: assigned back to you, the answer recorded in its Decisions, and requeued`
    : `${t.key}: ${h.to} answered on the ticket and it is assigned back to you, but the requeue was refused (${String(rq?.out ?? '').split('\n').pop()}): left parked with the answer recorded`);
  if (!rq?.ok) yield keep(t, kind, 'routed', { ...h, answered: a.at });
}
