// Parks whose step only another person can take, routed to them (route-step.mjs). A ticket assigned to
// the person, parked on a step config §4 People gives another role, is assigned to that role's person in
// Jira with a comment holding the exact ask, under config §3 jira-route: at `yes` it is routed here, at
// `ask` the drafted route is recorded on the park (park.route) for needs-you to recommend once, and
// anything else records who could take the step (park.could_do), which needs-you names. A name that does
// not resolve to exactly one Jira user is recorded the same way, with why. Once routed (park.routed) the
// ticket waits on them, not on the person. Their answer, a comment on the ticket after the route, is
// recorded in the ticket's Decisions and its briefing, the ticket goes back to the person in Jira, and a
// worker resumes it; a lane left for a person stays parked for one, with the answer recorded.
//
// A generator run by runSteps. Its actions, beside the shared `set` and `report`:
//   assignee {key}                       -> {mine} whether the ticket is the person's in Jira, or {why}
//   resolve-user {name}                  -> {id} the one Jira user named so, or {why}
//   route {key, account, body}           -> {ok} once assigned to account and commented, {assigned, why}
//                                           assigned with the comment owed (posted next pass), or {why}
//   answer {key, routed}                 -> {text, at} the routed person's answer, null with none, or {why}
//   assign-back {key}                    -> {ok} once assigned to the person again, or {why}
//   record-answer {key, text, at, by}    the answer in the ticket's Decisions and its briefing
//   requeue {key}                        -> queue.mjs requeue's {ok, out}
import { isHeld, spinePark, leftPark, planPark, needsSession } from '../batch-state.mjs';
import { set, say } from './shared.mjs';
import { stepOwner, routeStep, settleStep, settledRoute, ROLES } from '../route-step.mjs';

// A park this step may act on: the worker's own park, on a tracker ticket, that no session, gate or
// gated write has, and no hold or batch-level park stands behind.
const routable = (t, s) => t.state === 'parked' && !isHeld(t) && !spinePark(t) && !leftPark(t) && !planPark(t)
  && !t.park?.claim?.session && !t.park?.gate?.asked && !t.park?.approve && s.trackerKeys.has(t.key);

// The snapshot: tickets, onJira, trackerKeys (the keys that are tracker keys), perm (§3 jira-route), people
// (route-step.mjs peopleRows), me (the person's name), needsRole (key -> its park file's needs_role),
// passAt (ISO), dry.
export function* decideRouteSteps(s) {
  if (!s.onJira) return;
  for (const t of Object.values(s.tickets)) {
    if (!routable(t, s)) continue;
    if (t.park.routed) { if (!t.park.routed.answered) yield* settleRouted(t, s); continue; }
    // Asked once, or named once: never again for the same park.
    if (t.park.route || t.park.could_do) continue;
    const owner = stepOwner({ needsRole: s.needsRole?.[t.key], text: t.park.question, people: s.people, me: s.me });
    if (!owner) continue;
    const who = `${owner.name} (${owner.label})`;
    const a = yield { type: 'assignee', key: t.key };
    if (a?.why) { yield say(t.key, 'clears', `${t.key}: its step is for ${who}, but its assignee could not be read (${a.why}): left parked, read again next pass`); continue; }
    if (!a?.mine) continue;
    const dry = s.dry ? ' (dry run)' : '';
    const ask = String(t.park.question ?? '');
    const o = yield* routeStep({ key: t.key, owner, ask, perm: s.perm, me: s.me, dry: s.dry });
    if (o.kind === 'could_do') {
      if (!s.dry) yield set(t.key, `park.could_do=${JSON.stringify({ to: owner.name, role: owner.role, ...(o.why ? { why: o.why } : {}) })}`);
      yield say(t.key, 'clears', o.why
        ? `${t.key}: its step is for ${who}, but ${o.why}: left parked for you, naming who could take it${dry}`
        : `${t.key}: its step is for ${who}, and config §3 jira-route is "${s.perm}": left parked for you, naming who could take it${dry}`);
      continue;
    }
    if (o.kind === 'dry') { yield say(t.key, 'clears', `${t.key}: would ${s.perm === 'ask' ? 'recommend routing' : 'route'} it to ${who} (dry run)`); continue; }
    const fields = { to: owner.name, role: owner.role, account: o.account, ask };
    if (o.kind === 'ask') {
      yield set(t.key, `park.route=${JSON.stringify({ ...fields, body: o.body, at: s.passAt })}`);
      yield say(t.key, 'clears', `${t.key}: its step is for ${who}, and config §3 jira-route is "ask": recommended once in needs-you, with the comment drafted`);
      continue;
    }
    if (o.kind === 'failed') { yield say(t.key, 'clears', `${t.key}: its step is for ${who}, but it was not routed (${o.why}): left parked, tried again next pass`); continue; }
    // Routed, though perhaps with its comment owed: recorded either way, since it is now assigned to them.
    yield set(t.key, `park.routed=${JSON.stringify({ ...fields, at: s.passAt, ...(o.uncommented ? { uncommented: o.uncommented, body: o.body } : {}) })}`);
    yield say(t.key, 'clears', o.uncommented
      ? `${t.key}: assigned to ${who} in Jira, but its comment was not posted (${o.uncommented}): the next pass posts it`
      : `${t.key}: routed to ${who} in Jira, with the ask as a comment: it waits on them, not on you, until they answer on the ticket`);
  }
}

// A routed park: its owed comment posted, and once its person has answered on the ticket, the ticket goes
// back to the person in Jira, the answer is recorded, and a worker resumes it (a lane left for a person
// stays parked for one).
function* settleRouted(t, s) {
  const r = yield* settleStep({ key: t.key, routed: t.park.routed, dry: s.dry });
  const h = r.commented ? settledRoute(t.park.routed) : t.park.routed;
  if (r.commented) yield set(t.key, `park.routed=${JSON.stringify(h)}`);
  const label = ROLES[h.role] ?? h.role;
  if (r.kind === 'uncommented') { yield say(t.key, 'clears', `${t.key}: assigned to ${h.to}, but its comment is still not posted (${r.why}): tried again next pass`); return; }
  if (r.kind === 'unread') { yield say(t.key, 'clears', `${t.key}: routed to ${h.to}, but its comments could not be read (${r.why}): still waiting on them`); return; }
  if (r.kind === 'waiting') return;
  if (r.kind === 'dry') { yield say(t.key, 'clears', `${t.key}: ${h.to} answered: would assign it back to you and resume it (dry run)`); return; }
  if (r.kind === 'not-back') { yield say(t.key, 'clears', `${t.key}: ${h.to} answered, but it was not assigned back to you (${r.why}): tried again next pass`); return; }
  const a = r.answer;
  yield { type: 'record-answer', key: t.key, text: a.text, at: a.at, by: `${h.to} (${label})` };
  if (needsSession(t)) {
    yield set(t.key, `park.routed=${JSON.stringify({ ...h, answered: a.at })}`);
    yield say(t.key, 'clears', `${t.key}: ${h.to} answered on the ticket: assigned back to you and the answer recorded; it is lane ${t.lane ?? 'C/D'}, so it stays parked for a session`);
    return;
  }
  const rq = yield { type: 'requeue', key: t.key };
  yield say(t.key, 'clears', rq?.ok
    ? `${t.key}: ${h.to} answered on the ticket: assigned back to you, the answer recorded in its Decisions, and requeued`
    : `${t.key}: ${h.to} answered on the ticket and it is assigned back to you, but the requeue was refused (${String(rq?.out ?? '').split('\n').pop()}): left parked with the answer recorded`);
  if (!rq?.ok) yield set(t.key, `park.routed=${JSON.stringify({ ...h, answered: a.at })}`);
}
