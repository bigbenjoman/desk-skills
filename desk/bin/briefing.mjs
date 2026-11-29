// Helpers for a ticket's briefing ($DESK_STATE/briefings/<TICKET>.md), shared by pass.mjs, answer.mjs,
// needs-you.mjs and their tests. Pure, apart from saveAnswer.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { NOT_NOW } from './not-now.mjs';

export const ANSWER_HEAD = '## Answer from the user';

// Appends one answer to a ticket's briefing, starting the briefing where there is none yet. Touches
// nothing else: not the mailbox, the queue or the not-now register.
export function saveAnswer(stateDir, ticket, text, stamp) {
  mkdirSync(join(stateDir, 'briefings'), { recursive: true });
  const brief = join(stateDir, 'briefings', `${ticket}.md`);
  const entry = `\n${ANSWER_HEAD} (${stamp})\n\n${text}\n`;
  if (existsSync(brief)) appendFileSync(brief, entry);
  else writeFileSync(brief, `# Briefing for ${ticket}\n${entry}`);
}
export const SIBLING_HEAD = '## What sibling workers';

// Whether briefing text `txt` holds an answer saved (saveAnswer) at or after `since` (an ISO time, a
// park's since), other than a "not now", which puts the park off rather than answering it.
export function answeredSince(txt, since) {
  const at = Date.parse(since);
  if (!txt || !Number.isFinite(at)) return false;
  const head = new RegExp(`^${ANSWER_HEAD} \\(([^)\\n]+)\\)\\n\\n([^\\n]*)`, 'gm');
  for (const m of txt.matchAll(head)) if (Date.parse(m[1]) >= at && !NOT_NOW.test(m[2])) return true;
  return false;
}

// Hard cap regardless of cause: the briefing rides in the worker's first message, one argv string
// that must stay well under MAX_ARG_STRLEN (128KB). Truncating costs a worker some context; exceeding the cap costs it its
// entire existence. A handoff session's briefing is cut the same way.
export const MAX_BRIEF = 60000;
export const BRIEF_CUT = '[briefing truncated to stay under the argv limit]';
export const capBriefing = (brief, max = MAX_BRIEF) => (brief.length > max ? `${brief.slice(0, max)}\n\n${BRIEF_CUT}` : brief);

// The sibling-notes block rides on every call a worker makes, so it is capped well under the
// briefing: the mandatory header (about 7.6KB) plus about 8KB of the newest entries.
export const MAX_NOTES = 16000;
const ENTRY = /^- \[/;

const bytes = (s) => Buffer.byteLength(s);
// `s` cut to at most `n` UTF-8 bytes, never inside a character.
const cutBytes = (s, n) => {
  const b = Buffer.from(s);
  if (b.length <= n) return s;
  let end = Math.max(0, n);
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString();
};

// Batch notes cut to `max` UTF-8 bytes (what the argv limit counts): every line that is not an
// entry (`- [<who>] …`, one per line) is the header and stays where it is; the oldest entries go
// first, and a last line names the full file. It names it by its name in the batch directory, not
// its absolute path, so where the state directory sits never changes what fits.
export function capNotes(txt, path, max = MAX_NOTES) {
  if (bytes(txt) <= max) return txt;
  const lines = txt.replace(/\n+$/, '').split('\n');
  const note = `\n[older notes cut to fit the briefing; every note is in ${basename(path)} in the batch's state directory (desk-env paths prints it as DESK_STATE): grep it]\n`;
  let size = lines.reduce((n, l) => n + bytes(l) + 1, 0);
  const drop = new Set();
  for (const [i, l] of lines.entries()) {
    if (size + bytes(note) <= max) break;
    if (ENTRY.test(l)) { drop.add(i); size -= bytes(l) + 1; }
  }
  const kept = lines.filter((_, i) => !drop.has(i)).join('\n');
  return `${cutBytes(kept, max - bytes(note) - 1)}\n${note}`;
}

// Every "## Answer from the user" section in a briefing, wherever it sits, joined in order.
//
// answer.mjs APPENDS each answer to the end of the briefing, and after a spawn the briefing ends with
// the sibling-notes block. Slicing from the first answer heading up to the sibling-notes heading
// therefore kept only the answers given before the first spawn and silently dropped every answer
// recorded after it, so a requeued worker started without the binding instruction it was requeued
// for. Each section runs to the next answer heading or the next sibling-notes heading, never to
// end-of-file through the notes (that folded a copy of the notes in on every respawn and once grew a
// briefing past the 128KB argv cap).
export function collectAnswers(txt) {
  if (!txt || !txt.includes(ANSWER_HEAD)) return '';
  const sections = [];
  let i = txt.indexOf(ANSWER_HEAD);
  while (i >= 0) {
    const next = txt.indexOf(ANSWER_HEAD, i + ANSWER_HEAD.length);
    const notes = txt.indexOf(SIBLING_HEAD, i);
    const ends = [next, notes].filter((x) => x > i);
    const end = ends.length ? Math.min(...ends) : txt.length;
    const s = txt.slice(i, end).trimEnd();
    if (!sections.includes(s)) sections.push(s);
    i = next;
  }
  return sections.join('\n\n');
}
