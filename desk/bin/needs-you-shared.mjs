// The small helpers needs-you.mjs and the modules holding its items share.
import { resolve } from 'node:path';

// Text on one line, its runs of whitespace as single spaces.
export const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// n, or null where it is no finite number: the earliest of a list of times that holds none.
export const finite = (n) => (Number.isFinite(n) ? n : null);
// Whether batch `b` could be read: it loaded with no error and has a queue.
export const readable = (b) => !b.error && b.q;
// The ticket item `i` names: its own `ticket`, else its key, unless it is repo-level or a made-up key.
export const itemTicket = (i) => i.ticket ?? (i.repoLevel || i.t.key.includes(':') ? null : i.t.key);
// The state folder of the standing batch of `b`'s repo, where an item for the repo is put off.
export const standingDir = (b) => (b.batch == null ? b.stateDir : resolve(b.stateDir, '..', '..'));
