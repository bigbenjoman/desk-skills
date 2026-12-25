// A repo's coding route that cannot run triage: what stopped it, in the words needs-you lists as one item
// for the repo (needs-you-logins.mjs triageRouteItems), however many tickets wait on it. The repo's last
// one is kept in its state directory until a triage there gets past it. It never stops one being tried.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';

const holdPath = (state) => join(state, 'coding-route-hold.json');

// An error that is the route's fault, not the ticket's: `fix` is the person's step, where there is one.
export const routeFault = (why, fix = null) => Object.assign(new Error(why), { routeFault: true, fix });

// Records `hold` ({ route, why, fix, on }) for this repo, `at` when this cause was first met, or, with
// null, removes the record. `on` is the route a call failed on after it resolved, as JSON.
export function noteTriageHold(hold) {
  try {
    const state = E.repoStateOf(E.stateDir());
    if (!hold) { rmSync(holdPath(state), { force: true }); return; }
    const was = readTriageHold(state);
    const same = was?.route === hold.route && was.why === hold.why;
    mkdirSync(state, { recursive: true });
    writeFileSync(holdPath(state), `${JSON.stringify({ at: same ? was.at : new Date().toISOString(), ...hold })}\n`);
  } catch { /* unrecorded: triage's own FAIL line still says it */ }
}

// The repo's route resolved to `route`, or, with none, stopped at a usage limit: a hold met resolving it is
// over, but one a call on that same route met stays until a call there succeeds.
export function noteRouteResolved(route = null) {
  let on = null;
  try { on = readTriageHold(E.repoStateOf(E.stateDir()))?.on ?? null; } catch { /* no state: nothing recorded */ }
  if (!on || (route && on !== JSON.stringify(route))) noteTriageHold(null);
}

// The hold recorded in repo state directory `state`.   -> { at, route, why, fix, on? } | null
export function readTriageHold(state) {
  try {
    const h = JSON.parse(readFileSync(holdPath(state), 'utf8'));
    return h?.route && h.why && h.fix ? h : null;
  } catch { return null; }
}

// The hold that a triage which failed saying `text` stopped on, or null where it failed for another reason.
export function holdIn(text, state) {
  const h = readTriageHold(state);
  return h && String(text).includes(`triage route: ${h.why}`) ? h : null;
}
export const holdText = (h) => `triage cannot run on this repo's coding subscription, ${h.route}: ${h.why}`;
