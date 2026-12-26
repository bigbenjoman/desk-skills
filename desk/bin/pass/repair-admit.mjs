// What the red base's own runs say before a repair ticket is admitted for it. The merge driver's red
// record stands while newer commits' runs are still going or cannot be read, so the failure it names can be
// older than a fix already on the base. These two reads hold back the admission alone: the record, the
// driver's merge hold and any repair already open go on as they are.
import { join } from 'node:path';
import { NO_CI_MS, doneAs, ghRead, keepTip, newestDecided, waitingRun } from '../base-red.mjs';
import { runsState } from '../failure-class.mjs';
import { openCache } from '../read-cache.mjs';
import { mergeOid } from './shared.mjs';

const short = (sha) => String(sha).slice(0, 12);
const quoted = (names) => names.map((n) => `"${n}"`).join(', ');

// Why no repair ticket is admitted yet for red record `red`, by the newest completed run of each of its
// checks on the base's current head; null where a repair is due: one of them failed there, or the head says
// nothing of one and never will (`untested`), so its older failure stands, as base-red.mjs baseState keeps
// it. That is a check skipped there, one whose pass ran no work, or one with no pass or failure and no run
// going that could give one, NO_CI_MS after the head was first read. Until then a check with no run, or
// only cancelled ones, waits as a run still going does. `read` is headRead's.
export function headWait(red, read, { now = Date.now() } = {}) {
  const b = red.branch, tip = read.tip(b), runs = tip ? read.runs(tip.sha) : null;
  if (!runs) return `the runs on ${b}'s head${tip ? ` ${short(tip.sha)}` : ''} could not be read, so desk waits and reads them again on the next pass`;
  // Whether the head has been read for NO_CI_MS and none of its push runs is still to end.
  let ended = null;
  const noneToCome = () => {
    if (ended == null) {
      const old = now - read.seen(tip.sha) >= NO_CI_MS, push = old ? read.waiting(tip.sha) : null;
      ended = Array.isArray(push) && !waitingRun(push);
    }
    return ended;
  };
  const stateOf = (c) => {
    const mine = newestDecided(runs.filter((r) => r?.name === c.name)), st = runsState(mine);
    if (st === 'pass') return read.work({ name: c.name, sha: tip.sha, url: mine.find((r) => doneAs(r, 'success'))?.url ?? null }, c) === 'none' ? 'untested' : st;
    if (st) return st;
    if (mine.length && mine.every((r) => doneAs(r, 'skipped'))) return 'untested';
    return mine.every((r) => String(r.status ?? '').toLowerCase() === 'completed') && noneToCome() ? 'untested' : 'none';
  };
  const state = new Map(red.checks.map((c) => [c.name, stateOf(c)]));
  const at = (s) => [...state.keys()].filter((n) => state.get(n) === s);
  if (at('fail').length) return null;
  if (at('none').length) return `${b}'s head ${short(tip.sha)} has no run of ${quoted(at('none'))} that passed or failed yet, so desk waits for one and does not go by the older failure`;
  if (at('untested').length) return null;
  return `${b}'s head ${short(tip.sha)} passed ${quoted(at('pass'))}, so the older failure needs no repair`;
}

// The reads headWait takes: ghRead's, through the ETags the pass and the merge driver keep under state
// directory `state`, and seen(sha), when desk first read `sha` as the head (keepTip), in ms.
export const headRead = (repo, branch, state, dry) => ({
  ...ghRead(repo, { cache: openCache(join(state, 'merge-driver', 'base-runs.json')), branch }),
  seen: (sha) => Date.parse(keepTip(state, branch, sha, { dry }).at),
});

// Whether a check of `red` failed on a commit holding merged repair `w`'s merge commit (its kept
// pr_status, else its PR read now), compared on GitHub: { holds: true | false | null, merge, why? }.
export function redRunHolds({ shOut, repo, red }, w) {
  let merge = mergeOid({ mergeCommit: { oid: w.pr_status?.merge_commit } });
  if (!merge && w.result?.pr != null) {
    const r = shOut('gh', ['pr', 'view', String(w.result.pr), '--repo', repo, '--json', 'mergeCommit']);
    try { merge = r.ok ? mergeOid(JSON.parse(r.out)) : null; } catch { merge = null; }
  }
  if (!merge) return { holds: null, merge: null, why: `the merge commit of ${w.key}'s PR could not be read` };
  let unread = null;
  for (const sha of [...new Set(red.checks.map((c) => c.sha).filter(Boolean))]) {
    if (sha === merge) return { holds: true, merge };
    const r = shOut('gh', ['api', `repos/${repo}/compare/${merge}...${sha}`, '--jq', '.status']);
    const st = r.ok ? r.out.trim() : null;
    if (st === 'ahead' || st === 'identical') return { holds: true, merge };
    if (st !== 'behind' && st !== 'diverged') unread = `the compare of ${short(sha)} with it could not be read`;
  }
  return unread ? { holds: null, merge, why: unread } : { holds: false, merge };
}
