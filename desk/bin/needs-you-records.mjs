// The machine's log of needs-you answers recorded from the command line: each record run that
// succeeds appends {at, batch, key, action, line} to ~/.desk-autopilot/needs-you-records.jsonl (chmod
// 600, one older copy kept past 512 KB), so the desk app can say an item it shows was answered
// elsewhere. needs-you.mjs re-exports readRecords.
import { HOME } from './desk-env.mjs';
import { loadRepos } from './desk-q-model.mjs';
import { batchesNamed } from './needs-you.mjs';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';

// The machine's log of answers recorded from the command line, whichever session or window ran them.
const recordsLogPath = (home = HOME) => join(home, '.desk-autopilot', 'needs-you-records.jsonl');
const RECORDS_ROLL_BYTES = 512 * 1024;
function logRecord(entry, path = recordsLogPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && statSync(path).size > RECORDS_ROLL_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
  } catch (e) { console.error(`needs-you: the records log was not written (${e.code ?? e.message})`); }
}
// The batch a record named by `word` went to, as list --json names it (`<repo>` or `<repo>:<batch>`):
// the one holding the ticket, as record finds it, else the batch the word names; the word as typed
// where it names none.
function recordedBatch(word, key, repos = null) {
  try {
    const { named, scope } = batchesNamed(repos ?? loadRepos(Date.now(), word), word);
    return (scope.find((b) => b.q?.tickets?.[key]) ?? named).word ?? word;
  } catch { return word; }
}
// The log's entries recorded at or after `since` (ms), oldest first, read from at most its last `tail` bytes.
export function readRecords({ since = 0, tail = 256 * 1024, path = recordsLogPath() } = {}) {
  let text = '';
  try {
    const fd = openSync(path, 'r');
    try {
      const size = fstatSync(fd).size, from = Math.max(0, size - tail);
      const buf = Buffer.alloc(size - from);
      readSync(fd, buf, 0, buf.length, from);
      text = buf.toString('utf8');
      if (from > 0) text = text.slice(text.indexOf('\n') + 1);
    } finally { closeSync(fd); }
  } catch { return []; }
  return text.split('\n').flatMap((l) => { try { const e = JSON.parse(l); return e && Date.parse(e.at) >= since ? [e] : []; } catch { return []; } });
}

// After `needs-you.mjs <argv>` exited `code` printing `out`: a record that succeeded, logged.
export function logRecordRun(argv, code, out) {
  if (code !== 0 || argv[0] !== 'record' || argv.length < 4) return;
  const [, word, key, verb, ...more] = argv;
  logRecord({ at: new Date().toISOString(), batch: recordedBatch(word, key), key, action: verb === 'override' ? `override ${more[0] ?? ''}` : verb, line: out.split('\n')[0] });
}
