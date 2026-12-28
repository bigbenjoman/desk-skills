// What holds a red base's repair as a pass reads it: why it has not started, or why its PR has not merged.
// The pass keeps each on the batch's red record (pass/base-gate.mjs decideBaseRed), and the spell's line
// carries them once the base reads green (../base-red-spells.mjs), so a long spell names what held it.
import { cutText } from '../cut-text.mjs';
import { STALL_MS } from './merge-stall.mjs';
import { openRepairPr } from './repair-flaky.mjs';

const prOf = (t) => t.result?.pr ?? t.draft_pr ?? null;

// Why the PR of repair `t`, done and not merged, has not merged: a draft's undraft record, the stuck
// record, else the merge driver's own last line on the PR (driver-said.mjs driverSaid), else its note.
function mergeWhy(t, pr, said, now) {
  if (t.pr_status?.isDraft === true && t.undraft?.call !== 'ready') return `PR #${pr} is a draft: ${t.undraft?.why ?? 'the pass has not read why yet'}`;
  if (t.stuck?.why) return `PR #${pr} is stuck: ${t.stuck.why}`;
  const own = said?.[pr], line = own?.lines?.at(-1) ?? own?.prev?.at(-1);
  if (line && now - own.at <= STALL_MS) return /\bMERGED\b/.test(line) ? null : `the merge driver: ${line}`;
  if (t.merge_blocked) return `PR #${pr}: ${t.merge_blocked}`;
  return `the merge driver has said nothing of PR #${pr}${own ? ` since ${new Date(own.at).toISOString()}` : ''}`;
}

// The usage limit the spell's repair waits at, { since, until } (ISO, or null unknown), or null. `hold` is
// the batch's own hold on its account's limit (the queue's usage_hold, {} where it has none yet): with new
// work moved to another subscription (`moved`), it is the repair's only while the repair waits to start.
// `row` is a repair paused at a limit of its own.
export function repairPause({ hold = null, moved = false, waiting = false, row = null }) {
  const iso = (secs) => (Number.isFinite(secs) ? new Date(secs * 1000).toISOString() : null);
  if (hold && (!moved || waiting)) return { since: hold.since ?? null, until: iso(hold.resets_at) };
  return row ? { since: null, until: iso(row.usage_paused.resets_at) } : null;
}

// `repair` is what became of the spell's repair (pass.mjs baseRedRepair), `rows` the batch's repair rows,
// `start` the repair still waiting to start ({ key, why }, pass.mjs REPAIR_WAIT), `said` the driver's
// record of each PR, `now` epoch ms. -> { key, step: 'start' | 'merge', why }, or null where nothing holds
// it: its worker runs, or it merged and the pass says nothing keeps the next from starting.
export function repairHold({ repair, rows = [], start = null, said = null, now }) {
  const t = rows.find((r) => r.key === (start?.key ?? repair?.key)) ?? null;
  const held = (step, why) => (why ? { key: t?.key ?? repair?.key ?? null, step, why: cutText(String(why).replace(/\s+/g, ' '), 300) } : null);
  const pr = t && prOf(t), step = pr != null ? 'merge' : 'start';
  if (start) return held(step, start.why);
  // The pass's own word on why no repair starts. A `state` is one only where the pass marks it `held`, or
  // no row has one: any other says which repair it is, not what holds it.
  const word = repair?.off ?? repair?.first ?? repair?.line ?? (repair?.held || !t ? repair?.state : null) ?? null;
  if (!t) return held('start', word ?? 'the pass admitted no repair');
  // Merged, or its PR closed: what keeps the base red now is whatever holds the next repair from starting.
  const over = pr != null && openRepairPr(t) == null;
  if (t.merged_at || (over && t.pr_status.state === 'MERGED')) return held('start', word);
  if (over) return word ? held('start', word) : held('merge', `PR #${pr} is closed, not merged`);
  if (t.usage_paused) return held(step, 'its worker is paused at a usage limit');
  if (t.state === 'done' && pr != null) return held('merge', mergeWhy(t, pr, said, now));
  if (word) return held(step, word);
  if (t.state === 'parked') return held(step, `it is parked: ${t.park?.question ?? 'no question recorded'}`);
  if (t.state === 'failed') return held(step, `it failed: ${t.failed?.why ?? 'no reason recorded'}`);
  if (t.state === 'done') return held(step, 'it is done with no PR');
  return repair?.dead ? held(step, 'its worker has stopped making progress') : null;
}
