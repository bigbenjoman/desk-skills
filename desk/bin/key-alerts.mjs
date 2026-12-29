// What the person says of a key alert (pass/key-scan.mjs's security ask), kept on the alert's line of the
// exposure log, which the Phase 2 gate reads (phase2-metrics.mjs exposuresIn). An answered ask leaves
// asks.json in time; the line stays. Only the choice, who made it and when are kept, never the answer's words,
// which may quote the key.
import { answerOf, readAsks } from './asks.mjs';
import { allBatches } from './batches.mjs';
import { batchPaths } from './desk-env.mjs';
import { FALSE_ALARM, addExposure, answerExposures, leakIn } from './pass/key-scan.mjs';

// The state folders of repo `slug`'s batches, archived ones included: a line is in the one its worker ran in.
const statesOf = (slug) => [...new Set([batchPaths(slug).state, ...allBatches(slug).map((b) => b.state)])];

// Writes `answer` on the line of alert `ask` (a security ask, or its id alone where the repo's file no longer
// has it), adding the line where the alert has none. -> whether there is an alert to write it on
function keep(slug, stateDir, id, ask, answer) {
  if (statesOf(slug).reduce((n, s) => n + answerExposures(s, id, answer), 0)) return true;
  const leak = leakIn(ask);
  if (leak) addExposure(stateDir, { at: ask.at, ...leak, prefixes: [], committed: false, ask: id, answer });
  return !!leak;
}

const COMMAND = 'needs-you.mjs false-alarm';

// Keeps ask `a` of `r` ({ slug, repo, stateDir }), as just answered, where it is a key alert the person
// answered. -> what to add to the reply, '' with nothing to say. An answer not kept leaves the alert counted.
export function keepAnswer(r, a) {
  if (a?.kind !== 'security' || a.by !== 'person' || !a.options?.includes(a.chose)) return '';
  try { keep(r.slug, r.stateDir, a.id, a, { chose: a.chose, by: a.by, at: a.answered_at }); } catch (e) {
    return ` It could not be kept on the alert's line (${e.message.split('\n')[0]}), so the phase gate reads the alert as unanswered${a.chose === FALSE_ALARM ? `: run ${COMMAND} ${r.repo} ${a.id}` : ''}.`;
  }
  return a.chose === FALSE_ALARM ? ' The phase gate leaves this alert out.' : ' The phase gate counts this alert as a key exposure.';
}

// `needs-you.mjs false-alarm <repo> <id>`: the person records alert `id` of `r`, no longer open, as a false
// alarm. -> { ok, line }
export function falseAlarm(r, id, now = Date.now()) {
  const say = (ok, line) => ({ ok, line: `${r.repo} ask:${id}: ${line}` });
  const open = readAsks(r.stateDir).find((a) => a.id === id);
  if (open) return say(false, `it is still open, so nothing was recorded: answer it first (needs-you.mjs record ${r.repo} ask:${id} ${open.options?.includes(FALSE_ALARM) ? FALSE_ALARM : 'answer "<what you found>"'}).`);
  const answer = { chose: FALSE_ALARM, by: 'person', at: new Date(now).toISOString() };
  if (!keep(r.slug, r.stateDir, id, answerOf(r.stateDir, id), answer)) return say(false, 'no key alert has that number, so nothing was recorded.');
  return say(true, 'recorded as a false alarm: the phase gate leaves this alert out from now on.');
}
