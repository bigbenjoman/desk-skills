// The small helpers needs-you.mjs and the modules holding its items share.
import { resolve } from 'node:path';
import { ownPr } from './batch-state.mjs';

// Text on one line, its runs of whitespace as single spaces.
export const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// Recorded text in the person's words: no commit SHA, fix try or review-verdict wording, those being the
// pass's, for its log. A URL in it is kept untouched.
const URL_PART = /(https?:\/\/\S+)/;
// A commit SHA standing on its own: hex inside a path or file name (fix-338f2164.md) is not one.
const SHA = String.raw`(?<![\w./-])[0-9a-f]{7,40}(?![\w/-]|\.\w)`;
const passWords = (s) => s.replace(new RegExp(String.raw`,\s*at ${SHA},`, 'g'), '').replace(new RegExp(String.raw`\s*\bat ${SHA}`, 'g'), '').replace(new RegExp(SHA, 'g'), 'its latest commit')
  .replace(/\s*after \d+ fix tr(?:y|ies)/g, '').replace(/\bfix tr(?:y|ies)\b/g, 'repair').replace(/\breview verdict\b/g, 'review');
export const plainWords = (s) => one(one(s).split(URL_PART).map((p, i) => (i % 2 ? p : passWords(p))).join(''));
// n, or null where it is no finite number: the earliest of a list of times that holds none.
export const finite = (n) => (Number.isFinite(n) ? n : null);
// Whether batch `b` could be read: it loaded with no error and has a queue.
export const readable = (b) => !b.error && b.q;
// The ticket item `i` names: its own `ticket`, else its key, unless it is repo-level or a made-up key.
export const itemTicket = (i) => i.ticket ?? (i.repoLevel || i.t.key.includes(':') ? null : i.t.key);
// The PR item `i` is about, as a number, or 0 for none. A ticketless PR's item carries its PR as `pr`, a promotion
// PR's as `promotion` and an epic PR's as `epicReview`: their tickets are a key alone, with no result for ownPr to read.
export const itemPr = (i) => { const n = Number(i.pr ?? i.promotion ?? i.epicReview ?? ownPr(i.t)); return Number.isInteger(n) && n > 0 ? n : 0; };
// The state folder of the standing batch of `b`'s repo, where an item for the repo is put off.
export const standingDir = (b) => (b.batch == null ? b.stateDir : resolve(b.stateDir, '..', '..'));
