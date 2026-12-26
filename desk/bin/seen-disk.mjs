// What was read out of a file that has settled, kept on disk so the next desk process need not read that
// file again: parse-cache.mjs lasts only as long as its process, and each `desk-q <view>` is a new one.
// Each diskStore is one JSON file under ~/.desk-autopilot/machine/, shared by every desk process, and holds
// answers by key, each with the stamp (parse-cache.mjs fileStamp) of the file it was read from: another
// stamp is no answer. It also carries `code`, a hash of the modules that work the answers out, so a
// release that reads a file differently starts the store afresh. A store that cannot be read or written
// is no answers: the file itself is read, as it would be without one.
//
// Only for a file last written over SETTLED_MS ago (settled): one being written now could be written
// again within the same stamp.
import { freshRead } from './build-memo.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SETTLED_MS = 60 * 1000;
export const settled = (mtimeMs, now = Date.now()) => now - mtimeMs > SETTLED_MS;
export const storeFile = (name) => join(process.env.HOME || homedir(), '.desk-autopilot', 'machine', `seen-${name}.json`);

// The hash of the modules at `urls`, null where one cannot be read (then nothing is kept).
function codeOf(urls) {
  try {
    const h = createHash('sha256');
    for (const u of urls) h.update(readFileSync(u)).update('\0');
    return h.digest('hex').slice(0, 16);
  } catch { return null; }
}

// Answers by key in the JSON file `file()`, keeping the `max` set last. `from(json)` gives the answers in
// the file's JSON as an object, and `to(answers)` the JSON to write, null to write nothing.
//   -> { get(key) -> the answer or undefined, set(key, value) }
// What is set is saved once the current turn ends, and before the process exits, with what other
// processes saved meanwhile. A file that cannot be read is no answers, and one that cannot be written is
// left as it was. A function declaration, as git-answers.mjs calls it while this module is still loading
// (build-memo.mjs, imported here, imports it).
export function answerStore({ file, max, from, to }) {
  let kept = null, keptAt = null, keptFile = null, hooked = false;
  const pending = new Map();
  // Read past build-memo.mjs's index, which would hold the whole text beside the answers.
  const read = () => freshRead(() => {
    const path = file();
    let at = null;
    try { at = statSync(path).mtimeMs; } catch { /* none saved yet */ }
    if (kept && keptFile === path && keptAt === at) return kept;
    kept = new Map(); keptAt = at; keptFile = path;
    try {
      if (at != null) kept = new Map(Object.entries(from(JSON.parse(readFileSync(path, 'utf8')))));
    } catch { /* unreadable: no answers */ }
    return kept;
  });
  const save = () => {
    if (!pending.size) return;
    const all = new Map(read());
    for (const [k, v] of pending) { all.delete(k); all.set(k, v); }
    pending.clear();
    const last = [...all].slice(-max), path = file(), json = to(Object.fromEntries(last));
    if (!json) return;
    try {
      writeTextAtomic(path, JSON.stringify(json));
      kept = new Map(last); keptAt = statSync(path).mtimeMs; keptFile = path;
    } catch { /* unsaved: worked out again next time */ }
  };
  return {
    get: (key) => pending.get(key) ?? read().get(key),
    set(key, value) {
      if (!pending.size) setImmediate(save);
      if (!hooked) { hooked = true; process.on('exit', save); }
      pending.set(key, value);
    },
  };
}

// Store `name`, keeping the `max` answers set last, worked out by the modules at `urls`.
//   -> { get(key, stamp) -> the answer or undefined, set(key, stamp, value) }
// A value is JSON and shared by every caller that gets it: read it, never change it.
export function diskStore(name, { urls, max }) {
  let code;
  const codeNow = () => (code ??= codeOf(urls));
  const store = answerStore({ max, file: () => storeFile(name),
    from: (json) => (codeNow() && json?.code === code ? json.answers : {}),
    to: (answers) => codeNow() && { code, answers } });
  return {
    get(key, stamp) {
      const had = store.get(key);
      return Array.isArray(had) && had[0] === stamp ? had[1] : undefined;
    },
    set: (key, stamp, value) => store.set(key, [stamp, value]),
  };
}
