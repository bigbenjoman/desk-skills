// What the red base's own runs say before a repair ticket is admitted for it. The merge driver's red
// record stands while newer commits' runs are still going or cannot be read, so the failure it names can be
// older than a fix already on the base. These two reads hold back the admission alone: the record, the
// driver's merge hold and any repair already open go on as they are.
import { join } from 'node:path';
import { ghRead, newestDecided } from '../base-red.mjs';
import { runsState } from '../failure-class.mjs';
import { openCache } from '../read-cache.mjs';
import { mergeOid } from './shared.mjs';

const short = (sha) => String(sha).slice(0, 12);
const quoted = (names) => names.map((n) => `"${n}"`).join(', ');

// Why no repair ticket is admitted yet for red record `red`, by the newest completed run of each of its
// checks on the base's current head; null where one of them failed there, so a repair is due. A pass counts
// whatever it tested. A cancelled run is no read of its check (base-red.mjs baseState), so it waits as a run
// still going does. A check skipped on the head has no run to come there, so its older failure stands.
// `read` is base-red.mjs ghRead's.
export function headWait(red, read) {
  const b = red.branch, tip = read.tip(b), runs = tip ? read.runs(tip.sha) : null;
  if (!runs) return `the runs on ${b}'s head${tip ? ` ${short(tip.sha)}` : ''} could not be read, so desk waits and reads them again on the next pass`;
  const names = [...new Set(red.checks.map((c) => c.name))];
  const state = new Map(names.map((name) => {
    const mine = runs.filter((r) => r?.name === name);
    const skipped = mine.length > 0 && mine.every((r) => String(r.conclusion ?? '').toLowerCase() === 'skipped');
    return [name, runsState(newestDecided(mine)) ?? (skipped ? 'skipped' : 'none')];
  }));
  const at = (s) => names.filter((n) => state.get(n) === s);
  if (at('fail').length) return null;
  if (at('none').length) return `${b}'s head ${short(tip.sha)} has no run of ${quoted(at('none'))} that passed or failed yet, so desk waits for one and does not go by the older failure`;
  if (at('skipped').length) return null;
  return `${b}'s head ${short(tip.sha)} passed ${quoted(names)}, so the older failure needs no repair`;
}

// The reads headWait takes, through the ETags the pass and the merge driver keep under state directory `state`.
export const headRead = (repo, branch, state) => ghRead(repo, { cache: openCache(join(state, 'merge-driver', 'base-runs.json')), branch });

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
