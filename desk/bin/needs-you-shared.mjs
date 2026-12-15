// The small helpers needs-you.mjs and the modules holding its items share.
import { resolve } from 'node:path';
import { repoConfigValue } from './desk-env.mjs';

// Text on one line, its runs of whitespace as single spaces.
export const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// n, or null where it is no finite number: the earliest of a list of times that holds none.
export const finite = (n) => (Number.isFinite(n) ? n : null);
// The GitHub repo (owner/name) of batch `r`.
export const ghRepoOf = (r) => repoConfigValue(r.slug, 'gh-repo') ?? r.slug.replace('__', '/');
// The state folder of the standing batch of `b`'s repo, where an item for the repo is put off.
export const standingDir = (b) => (b.batch == null ? b.stateDir : resolve(b.stateDir, '..', '..'));
