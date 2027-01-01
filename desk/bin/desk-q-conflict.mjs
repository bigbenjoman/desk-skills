// A PR in conflict with its base as desk-q's rows read it: one with no conflict try left, and a draft
// whose recorded conflict is gone.
import { openStatusOf, prStatusOf } from './batch-state.mjs';
import { FAIL } from './desk-q-model.mjs';
import {
  conflictNowAt,
  conflictSpent,
  prInConflict,
  stillInConflict,
  treeConflicting,
  workerFinished,
} from './fix-tries.mjs';

const inFlight = (t) => !!t.fix && !t.fix.finished;
// Whether ticket `t`'s PR has not been read since its last fix try's worker finished: that worker may have
// pushed past the head the status names, so a conflict it shows says nothing of the PR now.
export const conflictUnread = (t, ps = prStatusOf(t)) => workerFinished(t.fix) && Date.parse(ps?.at) < Date.parse(t.fix.finished);
// The files ticket `t`'s PR conflicts on at its head, as the last pass read them (`conflict_now`), [] where
// none did, once it is in conflict with no conflict try left (the pass's own test, fix-tries.mjs
// conflictSpent); else null. Never a try's own files, which it may have repaired. While a fix try is in
// flight only the caps count, not a try made at the PR's head: that may be the one in flight, with another after it.
// null too while the PR is unread since its last try (conflictUnread). `ps`: the PR's status, read for a
// ticket done on it unless given.
export function conflictShown(t, ps = prStatusOf(t)) {
  if (!prInConflict(ps) || conflictUnread(t, ps) || !conflictSpent(t.fix_tries, inFlight(t) ? '' : ps.head ?? null)) return null;
  return conflictNowAt(t.conflict_now, ps)?.files ?? [];
}
// Where conflictShown names no file, why the last read at the PR's head named none (`conflict_now.unread`), as
// the rows say it; else null, one with no such reason recorded included.
export function conflictUnlisted(t, ps = prStatusOf(t)) {
  const why = conflictShown(t, ps)?.length === 0 ? conflictNowAt(t.conflict_now, ps)?.unread : null;
  return why ? `conflicting files not listed: ${why}` : null;
}
// What a view that leads with another reason than the PR's conflict says of it: the files, or why none is
// named, once no try is left or under way. Read for a ticket not done on its PR too (batch-state.mjs
// openStatusOf), whose park or hold is what its own row says. null where there is neither to say.
export function conflictSaid(t) {
  const ps = openStatusOf(t);
  if (!ps || t.state === 'running' || inFlight(t)) return null;
  const files = conflictShown(t, ps), unlisted = conflictUnlisted(t, ps);
  if (!files?.length && !unlisted) return null;
  return `PR #${ps.pr} is in conflict with its base${files.length ? ` in ${files.join(', ')}` : `, ${unlisted}`}`;
}
// That said after needs-you's item `item`, which is still put off by its words without it.
export function withConflictSaid(t, item) {
  const said = conflictSaid(t);
  if (!said || item.need.includes(said)) return item;
  return { ...item, putOffNeed: item.putOffNeed ?? item.rawNeed ?? item.need, need: `${item.need}${/[.?!]$/.test(item.need) ? '' : '.'} ${said}.` };
}
// The same for the audit (desk-q-audit-input.mjs), which leaves out a PR with a fix try in flight.
export const conflictLeft = (t) => (inFlight(t) ? null : conflictShown(t));

// Whether `text` names file `f` as a whole path: web/package.json does not name package.json.
const namesFile = (text, f) => text.split(f).some((before, i, parts) => i < parts.length - 1
  && /(?:^|[\s,;:"'`(])$/.test(before) && /^[.?!]*(?:[\s,;:"'`)]|$)/.test(parts[i + 1]));
// Whether a row's reason states its PR's conflict with its base, in stillInConflict's own words. The word
// "conflict" alone does not: a review's reason lists its tries by kind ("1 conflict, 1 review").
const rowSaysConflict = (text) => /\bstill in conflict with (?:its base|\S+) after \d/.test(text);

// `need` (desk-q-model.mjs prNeed) of a PR with a conflict no try is left for: the person's, whatever else
// it waits on, since nothing merges it until they resolve it. A step of theirs already said keeps its reason and gains
// the conflict where it names none, or its files where it leaves any out. With no file to name, why follows
// (conflictUnlisted). Any other PR's need is given back as it is.
export function withConflict(t, need, base = 'its base') {
  const files = conflictShown(t);
  if (!files) return need;
  const text = stillInConflict(t, t.fix_tries, base, files);
  const unlisted = conflictUnlisted(t), why = unlisted ? [[` · ${unlisted}`, FAIL]] : [];
  if (need.k !== 'needs' || need.why.code === 'conflict') return { k: 'needs', why: { code: 'conflict', base, text }, segs: [[text, FAIL], ...why] };
  const said = need.segs.map((s) => s[0]).join('');
  const add = !rowSaysConflict(said) ? text : !files.every((f) => namesFile(said, f)) ? `conflicts in ${files.join(', ')}` : null;
  return add || unlisted ? { ...need, segs: [...need.segs, ...(add ? [[` · ${add}`, FAIL]] : []), ...why] } : need;
}
// The same for needs-you's PR item `item` of ticket t (needs-you.mjs itemOf): its need gains the conflict and
// its files where another reason leads and leaves them out, or why no file is named (conflictUnlisted). It is
// put off by its words without them, so a conflict that comes, goes or moves to other files brings nothing back.
export function withConflictFiles(t, item, base) {
  const files = conflictShown(t) ?? [], unlisted = conflictUnlisted(t);
  const led = item.need.includes(`PR #${t.result?.pr} is in conflict with `);
  if (!unlisted && (!files.length || (led && files.every((f) => namesFile(item.need, f))))) return item;
  const also = `It is also in conflict with ${base ?? 'its base'}`;
  const add = !unlisted ? `${also} in ${files.join(', ')}: resolve that on its branch too.`
    : `${led ? '' : `${also}: resolve that on its branch too. `}${unlisted[0].toUpperCase()}${unlisted.slice(1)}.`; // cut-ok: a first letter
  return { ...item, putOffNeed: item.putOffNeed ?? item.rawNeed ?? item.need, need: `${item.need}${/[.?!]$/.test(item.need) ? '' : '.'} ${add}` };
}

// A draft's undraft record that says it has a merge conflict with its base (undraft.mjs undraftCall).
export const conflictRecord = (u) => /merge conflict with its base/.test(String(u?.why ?? ''));
// Whether PR status ps shows its head free of conflict with its base: GitHub reads it MERGEABLE, or
// merge-tree (fix-tries.mjs confirmMergeable) found no conflict at that head; never where merge-tree
// found one there.
function conflictGoneAt(ps) {
  if (!ps?.head || prInConflict(ps) || treeConflicting(ps, ps.head)) return false;
  return ps.mergeable === 'MERGEABLE' || (ps.tree_merge?.head === ps.head && ps.tree_merge.base_head === ps.base_head && Array.isArray(ps.tree_merge.files));
}
// A draft recorded in conflict whose conflict is gone: the person said done once GitHub read it
// mergeable (needs-you.mjs prDone, call `resolved`), or its head has moved off the one the conflict was
// recorded at and reads free of conflict.
export function draftConflictGone(t) {
  const u = t?.undraft, ps = prStatusOf(t);
  if (!conflictRecord(u)) return false;
  if (u.call === 'resolved') return u.sha && u.sha === ps?.head ? !prInConflict(ps) : conflictGoneAt(ps);
  return !!u.sha && !!ps?.head && u.sha !== ps.head && conflictGoneAt(ps);
}
