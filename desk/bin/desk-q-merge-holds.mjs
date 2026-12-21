// What a ticket's queue record says of §4 Merge holds, in desk-q's words. It reads the record only, so it
// loads nothing.

// A merge_blocked note the merge driver wrote for a §4 Merge hold, or null: { text (after the prefix),
// why, where, handler (the hold check it names, or null), off (why it was not run, or null), failed
// ({ sha, step }, or null), more (how many other holds with no check the PR touches, which the note
// counts after the first: ` (and <n> more merge hold(s))`) }.
export function parseHoldNote(note) {
  const m = /^merge hold:\s*(.*)$/s.exec(String(note ?? ''));
  if (!m) return null;
  const text = m[1];
  const r = /; check `([^`]+)` (?:not run: (.*)|failed at (\S+): (.*))$/s.exec(text);
  let head = r ? text.slice(0, r.index) : text;
  const extra = r ? null : / \(and (\d+) more merge hold\(s\)\)$/.exec(head);
  if (extra) head = head.slice(0, extra.index);
  const i = head.indexOf(' — ');
  return {
    text, why: (i < 0 ? head : head.slice(0, i)).trim(), where: i < 0 ? '' : head.slice(i + 3).trim(),
    handler: r?.[1] ?? null, off: r?.[2] ?? null,
    failed: r && r[3] ? { sha: r[3], step: r[4] } : null,
    more: extra ? Number(extra[1]) : 0,
  };
}

// What a PR under a merge hold says: desk never merges it.
export const PERSON_MERGES = 'only a person merges it';
export const NOW_NEEDS = 'now needs your merge';
// "now needs your merge: <files>" while the ticket has new holds (new-holds.mjs), else null.
export const nowNeedsText = (t) => (t?.new_holds?.length ? `${NOW_NEEDS}: ${t.new_holds.join(', ')}` : null);
// The files of its PR the pass's first read found under §4 Merge holds (new-holds.mjs hold_read.files),
// read on drafts too: the merge driver never merges that PR, so a person must, though no merge_blocked
// note says so until the driver tries. [] for none, or a read of another PR.
export const ownHolds = (t) => (t?.hold_read && t.hold_read.pr === t.result?.pr && Array.isArray(t.hold_read.files) ? t.hold_read.files : []);
// Held own files, where no merge_blocked hold note (desk-q-model.mjs prNeed) already says the merge is the person's.
export const personMerge = (t) => (ownHolds(t).length && !parseHoldNote(t.merge_blocked) ? `${PERSON_MERGES}: ${ownHolds(t).join(', ')}` : null);
export const holdText = (t) => [nowNeedsText(t), personMerge(t)].filter(Boolean).join(' · ') || null;
