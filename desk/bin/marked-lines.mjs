// A log's whole lines read a chunk at a time, so a reader of a log that runs to tens of MB holds a chunk
// and the lines it keeps, never the whole file, a gzipped round's included. No imports beyond node, so
// any module can scan a log through it.
import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import {
  constants,
  createGunzip,
  gunzipSync,
} from 'node:zlib';

const CHUNK = 1 << 20;

// One read buffer, lent to a single reader at a time and kept between reads. An open desk-q rescans its
// live logs every refresh, and a buffer allocated for each chunk is freed only once V8's sweeper gets to
// it: tens of MB of dead chunks were still resident at the first frame.
// A reader that finds it lent (a read inside another) allocates its own; only a buffer of at most
// KEEP_MAX bytes is kept.
const KEEP_MAX = 4 * CHUNK;
let lent = null;
// A buffer of at least `bytes`, its contents undefined, to hand back with giveBack once read.
export function borrow(bytes) {
  const buf = lent && lent.length >= bytes ? lent : Buffer.allocUnsafe(Math.max(bytes, CHUNK));
  if (buf === lent) lent = null;
  return buf;
}
export function giveBack(buf) {
  if (buf && buf.length <= KEEP_MAX && (!lent || buf.length > lent.length)) lent = buf;
}

// The last `bytes` of the open file `fd` of `size` bytes, as a Buffer valid until `done` is called, which
// gives its buffer back: `done` is called once, whatever the caller makes of it.
export function tailBytes(fd, size, bytes) {
  const n = Math.min(bytes, size), buf = borrow(n);
  const got = readSync(fd, buf, 0, n, size - n);
  return { bytes: buf.subarray(0, got), done: () => giveBack(buf) };
}

// The gzipped file open at `fd` as it inflates: read(buf, off, len) fills at most `len` bytes of `buf`
// from `off` and answers how many, 0 once none are left, and throws where the file is cut short or is
// not gzip. node's gunzipSync answers with the whole output, three times its size allocated on the way
// (its 16 KB pieces, their join, then the text), so this drives the zlib handle node's own stream holds,
// 64 KB of the file at a time. Null where this node's stream has no such handle.
const GZ_IN = 64 * 1024;
function inflating(fd) {
  const z = createGunzip();
  const handle = z._handle, state = z._writeState;
  if (typeof handle?.writeSync !== 'function' || !(state instanceof Uint32Array)) { z.close(); return null; }
  // A failed write destroys the stream there and then, and emits its error a turn later, when nobody
  // listening would end the process.
  z.on('error', () => {});
  const input = Buffer.allocUnsafe(GZ_IN);
  let from = 0, left = 0, at = 0, ended = false;
  return {
    read(buf, off, len) {
      for (;;) {
        if (!left && !ended) { left = readSync(fd, input, 0, GZ_IN, at); at += left; from = 0; ended = left === 0; }
        // Z_FINISH once the file has ended, as gunzipSync asks: zlib then refuses a stream cut short.
        handle.writeSync(ended ? constants.Z_FINISH : constants.Z_NO_FLUSH, input, from, left, buf, off, len);
        if (z.destroyed) throw new Error('not a whole gzip file');
        const took = left - state[1], have = len - state[0];
        from += took; left = state[1];
        if (have) return have;
        // Nothing out and nothing taken: the stream has ended, whatever follows it in the file.
        if (!took && (left || ended)) return 0;
      }
    },
    close() { z.close(); },
  };
}

// The file at `path` as runs of whole lines, each a Buffer, in order, then its last line where it has not
// ended, each read at most `chunk` bytes at a time into one buffer; a `.gz` file's lines are those it
// inflates to. A run is valid only until the next is asked for; leaving the loop stops the read. Throws
// where the file cannot be opened or read.
export function* lineChunks(path, chunk = CHUNK) {
  const fd = openSync(path, 'r');
  let buf = null, gz = null;
  try {
    gz = path.endsWith('.gz') ? inflating(fd) : null;
    // No handle to inflate through: the whole file, as one run.
    if (path.endsWith('.gz') && !gz) { yield gunzipSync(readFileSync(path)); return; }
    buf = borrow(chunk);
    // `kept` bytes at the buffer's start are a line the last read left unended; the next read follows them.
    let kept = 0;
    for (let at = 0; ;) {
      // A line longer than the buffer: a larger one, the line carried over.
      if (kept === buf.length) { const big = Buffer.allocUnsafe(buf.length * 2); buf.copy(big, 0, 0, kept); buf = big; }
      const want = Math.min(chunk, buf.length - kept);
      const n = gz ? gz.read(buf, kept, want) : readSync(fd, buf, kept, want, at);
      if (n <= 0) break;
      at += n;
      const end = kept + n;
      const whole = buf.lastIndexOf(10, end - 1) + 1;
      if (!whole) { kept = end; continue; }
      yield buf.subarray(0, whole);
      kept = buf.copy(buf, 0, whole, end);
    }
    if (kept) yield buf.subarray(0, kept);
  } finally { gz?.close(); closeSync(fd); giveBack(buf); }
}

// The lines of the file at `path` that hold `mark`, in order, its last line included where it has not ended.
export function markedLines(path, mark) {
  const m = Buffer.from(mark);
  const lines = [];
  for (const text of lineChunks(path)) {
    for (let i = text.indexOf(m); i !== -1;) {
      const e = text.indexOf(10, i);
      const end = e === -1 ? text.length : e;
      lines.push(text.toString('utf8', text.lastIndexOf(10, i) + 1, end));
      i = text.indexOf(m, end);
    }
  }
  return lines;
}
