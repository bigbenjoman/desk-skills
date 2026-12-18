// A log's whole lines read a chunk at a time, so a reader of a log that runs to tens of MB holds a chunk
// and the lines it keeps, never the whole file. No imports beyond node, so any module can scan a log
// through it.
import {
  closeSync,
  openSync,
  readSync,
} from 'node:fs';

const CHUNK = 1 << 20;

// The file at `path` as runs of whole lines, each a Buffer, in order, then its last line where it has not
// ended. A run is valid only until the next is asked for; leaving the loop stops the read. Throws where the
// file cannot be opened or read.
export function* lineChunks(path, chunk = CHUNK) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    let rest = Buffer.alloc(0);
    for (let at = 0, n; (n = readSync(fd, buf, 0, chunk, at)) > 0; at += n) {
      const got = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
      const whole = got.lastIndexOf(10) + 1;
      if (whole) yield got.subarray(0, whole);
      // A copy, since the next read reuses the buffer.
      rest = Buffer.from(got.subarray(whole));
    }
    if (rest.length) yield rest;
  } finally { closeSync(fd); }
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
