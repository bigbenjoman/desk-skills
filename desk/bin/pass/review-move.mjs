// A ticket's move to §4 Review state under §3 jira-transition, as a decision, and the reads of desk-jira
// it rests on. A worker's Stage 8 makes this move when its PR opens; a ticket that never had one makes
// it here: a cloud ticket (pass/tracker-steps.mjs) and a PR adopted with its ticket once it has merged
// (adoptedMove below, run by merge-driver.sh through adopted-move.mjs, and by the pass's Done step for a
// merge the driver did not confirm). Generators: each read and write is an action, run by pass.mjs
// TRACKER_HANDLERS or by adopted-move.mjs's own.
//
// Actions, with what their handlers give back:
//   { type: 'status', key }           → { ok, status, category, out }: the status name, and its Jira
//                                        statusCategory key (new, indeterminate, done; null unread)
//   { type: 'transitions', key }      → { ok, list: [{ id, to }], out }
//   { type: 'transition', key, id }   → { ok, out }
import { sameState as same, transitionTo } from './shared.mjs';
import { isNone } from '../desk-env.mjs';

// desk-jira get --json's output → { status, category }, each null where it is not there.
export function parseStatus(out) {
  try {
    const s = JSON.parse(out)?.fields?.status;
    return { status: s?.name ?? null, category: s?.statusCategory?.key ?? null };
  } catch { return { status: null, category: null }; }
}
// desk-jira transitions' lines (`<id>\t<name>\t-> <to>`) → [{ id, to }].
export const parseTransitions = (out) => String(out ?? '').split('\n').map((l) => l.split('\t')).filter((c) => c.length >= 3)
  .map((c) => ({ id: c[0].trim(), to: c[2].replace(/^->\s*/, '').trim() }));

// A state row that names no state: empty, none or a TODO.
export const unsetState = (v) => !String(v ?? '').trim() || isNone(v) || /^TODO/i.test(String(v).trim());
export const byHand = (key, review) => `move it to ${review} with desk-jira transition ${key} <the transition to ${review}> (desk-jira transitions ${key} lists them)`;

// The move of `key`, now in status `from`, to `review`: by the transition whose target is that state
// where `move` (§3 jira-transition's value, its key `moveRow`) is yes. → { did, ask, failed }: what it
// did, what is left to the person, or why it could not be made now (one of them, or none).
export function* moveToReview({ key, from, review, move, moveRow }) {
  if (move !== 'yes') return { ask: `config §3 ${moveRow} is "${move ?? 'unset'}": ${byHand(key, review)}` };
  const list = yield { type: 'transitions', key };
  if (!list?.ok) return { failed: `its transitions could not be read (${list?.out})` };
  const to = transitionTo(list.list, review);
  if (!to) return { ask: `no transition from ${from} leads to ${review}: move it by hand (desk-jira transitions ${key} lists what it can do)` };
  const r = yield { type: 'transition', key, id: to.id };
  return r?.ok ? { did: `moved it from ${from} to ${review}` } : { failed: `the move to ${review} was refused (${r?.out})` };
}

// An adopted PR's ticket once PR `pr` has merged: moved to §4 Review state from To Do (status category
// new) or §4 In-progress state, and read back. A ticket already in Review or Done, or in any other
// status, is left as it is. `st` is its status where already read ({ ok, status, category }).
// → { lines, asks, status }: lines to log, texts for needs-you, and its status after (null unread).
export function* adoptedMove({ key, pr, review, done, inProgress, move, moveRow, st = null }) {
  const lines = [], asks = [];
  const ask = (why) => asks.push(`PR #${pr} merged, and ${key} (an adopted PR's ticket) ${why}`);
  if (unsetState(review)) { lines.push('adopted, not moved: config §4 Review state is not set'); return { lines, asks, status: st?.status ?? null }; }
  st ??= yield { type: 'status', key };
  if (!st?.ok || !st.status) {
    ask(`could not have its status read: ${byHand(key, review)}`);
    lines.push(`adopted, not moved to ${review}: its status could not be read (${st?.out}) — on needs-you`);
    return { lines, asks, status: null };
  }
  if (same(st.status, review) || (!unsetState(done) && same(st.status, done)) || st.category === 'done') {
    lines.push(`adopted, already ${st.status}`); return { lines, asks, status: st.status };
  }
  const fresh = st.category === 'new' || (st.category == null && same(st.status, 'To Do'));
  if (!fresh && (unsetState(inProgress) || !same(st.status, inProgress))) {
    lines.push(`adopted, left in ${st.status}: only a ticket To Do or ${unsetState(inProgress) ? 'in progress' : inProgress} is moved to ${review}`);
    return { lines, asks, status: st.status };
  }
  const m = yield* moveToReview({ key, from: st.status, review, move, moveRow });
  if (m.ask) { ask(`is still ${st.status}: ${m.ask}`); lines.push(`adopted, left in ${st.status}: ${m.ask.split(':')[0]}, so the move to ${review} is on needs-you`); return { lines, asks, status: st.status }; }
  if (m.failed) { ask(`is still ${st.status}, and ${m.failed}: ${byHand(key, review)}`); lines.push(`adopted, not moved to ${review}: ${m.failed} — on needs-you`); return { lines, asks, status: st.status }; }
  const back = yield { type: 'status', key };
  if (!back?.ok || !same(back.status, review)) {
    const reads = back?.ok && back.status ? back.status : 'unreadable';
    ask(`had its move to ${review} sent, but it reads ${reads}: check it by hand`);
    lines.push(`adopted, transition to ${review} sent but it reads ${reads} — on needs-you`);
    return { lines, asks, status: back?.ok ? back.status : null };
  }
  lines.push(`adopted, moved from ${st.status} to ${review} (read back; §3 ${moveRow})`);
  return { lines, asks, status: back.status };
}
