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

// The merge driver's notes that say `at <sha>` of the PR's own head. A merged-tree note names its base's commit
// so, and a review feedback note quotes a thread, so neither is read for one.
const HEAD_NOTE = /^(?:approval|review gate|merge ref|merge unconfirmed): .*?\bat ([0-9a-f]{7,40})\b/s;
// Ticket `t`'s merge_blocked note, or null with none, or where it names a commit that is not its PR's head: a
// push has moved the PR past what the driver read. One naming no commit, or a head not read, stands.
export function mergeNote(t) {
  const note = t?.merge_blocked ?? null, head = t?.pr_status?.head;
  const at = parseHoldNote(note)?.failed?.sha ?? HEAD_NOTE.exec(String(note ?? ''))?.[1];
  return at && head && !String(head).startsWith(at) ? null : note;
}
// The same of the batch's own PR: queue `promotion` record `p`, its head as step-owner.mjs keepReview last kept it.
export const promotionNote = (p) => mergeNote({ merge_blocked: p?.merge_blocked, pr_status: p?.review?.pr === p?.pr ? p?.review : null });

// The driver's note on a red §4 Required check it may not waive (merge-driver.sh waivable).
export const RED_NOTE = /^red on required check /;
// What the person does about each merge_blocked note merge-driver.sh queue_note writes (its step-acts.mjs
// code), by its prefix, on a ticket's PR or the batch's own (promotion.merge_blocked).
const NOTE_ACTS = [
  [RED_NOTE, 'checks'],
  [/^merge hold:/, 'hold'], [/^approval:/, 'approve'], [/^review gate:/, 'settle'], [/^review feedback:/, 'feedback'], [/^merge ref:/, 'push'],
  [/^(?:stale checks:|behind )/, 'update'], [/^design files:/, 'designs'], [/^merged-tree check:/, 'tree'],
  // The one note that is desk's: a merge call that never returned, which GitHub is read again for.
  [/^merge unconfirmed:/, 'confirm'],
];
// Note `note` as { text, act }, or null with none. One whose prefix is not known here still holds the PR, so
// its act is `look` and never nothing: a note the driver learns to write is the person's until named.
export function noteOf(note) {
  const text = String(note ?? '').trim();
  return text ? { text, act: NOTE_ACTS.find(([re]) => re.test(text))?.[1] ?? 'look' } : null;
}
const NOTE_STEPS = { update: 'update its branch from its base', designs: 'take those files out of it' };
// Ticket PR note `note`, once desk-q-model.mjs prNeed has read those it words itself, as { text, act, step },
// or null where it no longer stands: prNeed asks only of a PR with nothing red, which ends a red check's
// note, and a note can outlast what it says until the driver next looks. `behind` ends once GitHub
// reads the PR as something else (no answer yet ends nothing), `stale checks` while new checks run.
export function blockedNote(note, { behind = false, pending = false } = {}) {
  const n = noteOf(note);
  if (!n || n.act === 'confirm' || RED_NOTE.test(n.text) || (n.text.startsWith('behind ') && !behind) || (n.text.startsWith('stale checks:') && pending)) return null;
  return { ...n, step: NOTE_STEPS[n.act] ?? 'settle it' };
}

// A held head's check state (DS-1503), from desk-q-model.mjs prNeed's own read of its checks (evaluateGate, as
// the fix tries read them), so the hold and the red route never disagree on what is red: { state, names, text }
// with state `green` (every required check passed), `failing` (names: the red checks), `running` (names:
// those still to finish) or `missing` (text: why it is not green, a required check that never reported).
export function heldChecks(gate) {
  const red = [...new Set(gate.failing.map((f) => f.name))];
  if (red.length) return { state: 'failing', names: red, text: null };
  if (gate.state === 'pass') return { state: 'green', names: [], text: null };
  if (gate.state === 'pending') return { state: 'running', names: [...new Set(gate.pending.map((f) => f.name ?? f))], text: null };
  return { state: 'missing', names: [], text: gate.reasons[0] ?? 'checks not green' };
}
// heldChecks' state in a few words: `green`, `failing: a, b`, `running` or `not green: <why>`.
export const heldCheckWords = (c) => (c.state === 'green' ? 'green' : c.state === 'failing' ? `failing: ${c.names.join(', ')}`
  : c.state === 'running' ? 'running' : `not green: ${c.text}`);

// What a PR under a merge hold says: desk never merges it.
export const PERSON_MERGES = 'only a person merges it';
export const NOW_NEEDS = 'now needs your merge';
// Whether two PR numbers are one PR's: an adopted PR's is kept as text until a fix try writes it as a number.
export const samePr = (a, b) => a != null && b != null && Number(a) === Number(b);
// Why ticket `t`'s open PR may not merge yet for want of a Codex seat (pass/pr-status.mjs `unseated`), or null.
export const seatOwed = (t) => (samePr(t?.pr_status?.pr, t?.result?.pr) ? t.pr_status.unseated ?? null : null);
export const CODEX_FIRST = 'once Codex has read its head';
// The same of the batch's own PR: queue `promotion` record `p`, at `head` where the reader has one.
export const promotionSeat = (p, head = null) => (samePr(p?.seat_try?.pr, p?.pr) && (!head || p.seat_try.head === head) ? p.seat_try.why ?? null : null);
// What a row's own step is followed by: the merge, at once where its checks are green, else once they are; where
// `seat` (seatOwed), only once Codex has read its head as well.
export const mergeTail = (green, seat) => (seat ? `; merge it ${green ? CODEX_FIRST : 'once its checks are green and Codex has read its head'}`
  : green ? ', then merge it' : '; merge it once its checks are green');
// "now needs your merge: <files>" while the ticket has new holds (new-holds.mjs), else null; `who` takes that step in place of the user.
export const nowNeedsText = (t, who = null) => (t?.new_holds?.length ? `${who ? `now needs ${who}` : `${NOW_NEEDS}${seatOwed(t) ? ` ${CODEX_FIRST}` : ''}`}: ${t.new_holds.join(', ')}` : null);
// The files of its PR the pass's first read found under §4 Merge holds (new-holds.mjs hold_read.files),
// read on drafts too: the merge driver never merges that PR, so a person must, though no merge_blocked
// note says so until the driver tries. [] for none, or a read of another PR.
export const ownHolds = (t) => (samePr(t?.hold_read?.pr, t?.result?.pr) && Array.isArray(t.hold_read.files) ? t.hold_read.files : []);
// Held own files, where no merge_blocked hold note (desk-q-model.mjs prNeed) already says the merge is the person's.
export const personMerge = (t) => (ownHolds(t).length && !parseHoldNote(mergeNote(t)) ? `${PERSON_MERGES}: ${ownHolds(t).join(', ')}` : null);
export const holdText = (t, who = null) => [nowNeedsText(t, who), personMerge(t)].filter(Boolean).join(' · ') || null;
