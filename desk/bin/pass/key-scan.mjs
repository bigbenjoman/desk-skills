// A key in a finished worker's transcript: workers hold no key, so one in a session's log
// means a key reached it somewhere desk did not strip. The pass reads each worker's stream-json log
// when it finds the worker exited (pass.mjs recordWorkerHead), and a session whose log holds a key
// gets one security ask on needs-you naming the session, its ticket and each key's prefix only: never
// more of the key, so the ask itself is safe to show and keep.
//
// What a session's log was read up to is kept in <state>/key-scan.json, so a log is read once however
// many passes find its worker exited, and a resumed session's new lines are read when it exits again.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { keyPrefixesIn } from '../env-secrets.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';

// Sessions kept in the file, newest last; an older one is read again only if its log is still there.
const KEPT = 500;

export const keyScanPath = (stateDir) => join(stateDir, 'key-scan.json');

// Every string in stream-json text: each line parsed, so an escape (`\n`) never joins a key to the word
// before it; a line that does not parse is read as it is.
export function transcriptStrings(text) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { walk(JSON.parse(line)); } catch { out.push(line); }
  }
  return out;
}

// The prefixes of the keys stream-json text holds, each once (env-secrets.mjs keyPrefixesIn).
export const transcriptKeys = (text) => [...new Set(transcriptStrings(text).flatMap(keyPrefixesIn))];

// The security ask for session `session` of ticket `key` whose transcript holds keys with `prefixes`.
export const securityText = (session, key, prefixes) => `Security: worker session ${session} (${key}) has a key in its transcript, starting ${prefixes.map((p) => `"${p}"`).join(', ')}. Rotate it, then find how it reached the worker: workers hold no keys. A key with no known prefix (an AWS secret access key) is not detected.`;

function readFrom(path, from) {
  const fd = openSync(path, 'r');
  try {
    const { size } = statSync(path);
    const buf = Buffer.alloc(Math.max(0, size - from));
    if (buf.length) readSync(fd, buf, 0, buf.length, from);
    return { text: buf.toString('utf8'), size };
  } finally { closeSync(fd); }
}

// Reads session `session`'s log `log` past where it was last read, and asks once (`ask(text)`) where
// it holds a key. -> { prefixes, text } when it asked, else null. A log that cannot be read is null,
// and is read again next time. The ask goes before what was read is saved, so an ask that throws leaves
// the log to be read again rather than lost.
export function scanSession({ stateDir, key, session, log, ask }) {
  if (!session || !log) return null;
  let seen = {};
  try { seen = JSON.parse(readFileSync(keyScanPath(stateDir), 'utf8')) ?? {}; } catch { /* none yet */ }
  let read;
  try {
    // A log shorter than what was read is a new round's: it is read from its start.
    const was = Number(seen[session]?.bytes) || 0;
    const { size } = statSync(log);
    read = readFrom(log, was <= size ? was : 0);
  } catch { return null; }
  if (read.size === Number(seen[session]?.bytes)) return null;
  const prefixes = transcriptKeys(read.text);
  const text = prefixes.length ? securityText(session, key, prefixes) : null;
  if (text) ask(text);
  delete seen[session];
  seen[session] = { key, bytes: read.size, ...(prefixes.length ? { prefixes } : {}) };
  const names = Object.keys(seen);
  for (const n of names.slice(0, Math.max(0, names.length - KEPT))) delete seen[n];
  writeJsonAtomic(keyScanPath(stateDir), seen);
  return text ? { prefixes, text } : null;
}
