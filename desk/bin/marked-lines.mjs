// A log's whole lines read a chunk at a time, so a reader of a log that runs to tens of MB holds a chunk
// and the lines it keeps, never the whole file. No imports beyond node, so any module can scan a log
// through it.
import {
  closeSync,
  openSync,
  readSync,
} from 'node:fs';

const CHUNK = 1 << 20;

// One read buffer, lent to a single reader at a time and kept between reads. An open desk-q rescans its
// live logs every refresh, and a buffer allocated for each chunk is freed only once V8's sweeper gets to
// it: on a busy machine with few cores, tens of MB of dead chunks were still resident at the first frame.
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

// The file at `path` as runs of whole lines, each a Buffer, in order, then its last line where it has not
// ended, each read at most `chunk` bytes at a time into one buffer. A run is valid only until the next is
// asked for; leaving the loop stops the read. Throws where the file cannot be opened or read.
export function* lineChunks(path, chunk = CHUNK) {
  const fd = openSync(path, 'r');
  let buf = borrow(chunk);
  try {
    // `kept` bytes at the buffer's start are a line the last read left unended; the next read follows them.
    let kept = 0;
    for (let at = 0; ;) {
      // A line longer than the buffer: a larger one, the line carried over.
      if (kept === buf.length) { const big = Buffer.allocUnsafe(buf.length * 2); buf.copy(big, 0, 0, kept); buf = big; }
      const n = readSync(fd, buf, kept, Math.min(chunk, buf.length - kept), at);
      if (n <= 0) break;
      at += n;
      const end = kept + n;
      const whole = buf.lastIndexOf(10, end - 1) + 1;
      if (!whole) { kept = end; continue; }
      yield buf.subarray(0, whole);
      kept = buf.copy(buf, 0, whole, end);
    }
    if (kept) yield buf.subarray(0, kept);
  } finally { closeSync(fd); giveBack(buf); }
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
