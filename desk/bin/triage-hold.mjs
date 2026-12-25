// A repo's coding route that cannot run triage: what stopped it, in the words needs-you lists as one item
// for the repo (needs-you-logins.mjs triageRouteItems), however many tickets wait on it. The repo's last
// one is kept in its state directory until a triage there resolves its route.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';

const holdPath = (state) => join(state, 'coding-route-hold.json');

// Records `hold` ({ route, why, fix }) for this repo, `at` when this cause was first met, or, with null,
// removes the record.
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

// The hold recorded in repo state directory `state`.   -> { at, route, why, fix } | null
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
