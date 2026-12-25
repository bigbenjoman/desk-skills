// The small helpers needs-you.mjs and the modules holding its items share.
import { EXIT, ownPr, readQueueSeen } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { resolve } from 'node:path';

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
// `ms` as an age: 5m, 3h, 2d.
export const since = (ms) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
// A follow item's need from its first "Check: " on (needs-you.mjs followItem's wording), whitespace folded:
// what desk-q's and the digest's Checks after merge show. Any other item's need is kept whole.
export function followCheckText(item) {
  const need = one(item.need);
  return item.kind === 'follow' && need.includes('Check: ') ? need.slice(need.indexOf('Check: ')) : need;
}
// A parked write awaiting approval, as listText prints it under its item: a header naming its kind and
// target, the body line for line as the worker wrote it, and an end line, so the body is never cut or
// reworded and nothing after it reads as part of it.
export const approvalLines = (key, a) => [
  `--- ${key} awaiting approval: ${a.kind} on ${a.target}, the exact text ---`,
  ...String(a.body).split('\n'),
  `--- end of ${key}'s text awaiting approval ---`,
];
// Whether a queue.mjs command did what was asked, from `q` (desk-q-model.mjs queueRun): exit 11 with nothing
// on stderr is queue.mjs having recorded it and naming what is left for the person, on stdout.
export const queueDid = (q) => q.ok || (q.code === EXIT.SHOW_PERSON && !q.err && !!q.out.trim());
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
// Batch `r` ({ slug, stateDir, q }) and the repo's others, each { slug, batch, stateDir, q }: a step's put-off
// and every ask are kept in the standing batch's folder, whichever batch has the ticket either is about.
export function repoBatches(r) {
  const mine = resolve(r.stateDir);
  const all = listBatches(r.slug).flatMap((b) => {
    if (resolve(b.state) === mine) return [{ slug: r.slug, batch: b.name, stateDir: r.stateDir, q: r.q }];
    try { return [{ slug: r.slug, batch: b.name, stateDir: b.state, q: readQueueSeen(b.queue) }]; } catch { return []; /* no queue there */ }
  });
  return all.some((b) => resolve(b.stateDir) === mine) ? all : [{ slug: r.slug, batch: null, stateDir: r.stateDir, q: r.q }, ...all];
}
