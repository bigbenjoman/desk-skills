// The lines of a log that hold a mark, read a chunk at a time, so a reader of a log that runs to tens of
// MB holds a chunk and the lines it keeps, never the whole file. No imports beyond node, so any module can
// scan a log through it.
import {
  closeSync,
  openSync,
  readSync,
} from 'node:fs';

export const CHUNK = 1 << 20;

// The whole lines of the file at `path` from byte `from` that hold `mark` (any of them, where a list),
// in order: -> { lines, end }, `end` the offset just past the last whole line read, where the next scan
// of a log that has grown starts. A last line not yet ended is left for that scan, or with `last` is
// read too. Throws where the file cannot be opened or read.
export function markedLines(path, mark, { from = 0, chunk = CHUNK, last = false } = {}) {
  const marks = (Array.isArray(mark) ? mark : [mark]).map((m) => Buffer.from(m));
  const lines = [];
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    let at = from, rest = Buffer.alloc(0);
    for (let n; (n = readSync(fd, buf, 0, chunk, at)) > 0; at += n) {
      const got = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
      const whole = got.lastIndexOf(10) + 1;
      for (const line of linesHolding(got.subarray(0, whole), marks)) lines.push(line);
      // A copy, since the next read reuses the buffer.
      rest = Buffer.from(got.subarray(whole));
    }
    if (last && rest.length) for (const line of linesHolding(rest, marks)) lines.push(line);
    return { lines, end: at - rest.length };
  } finally { closeSync(fd); }
}

// Each line of `text` (whole lines, a Buffer) holding any of `marks`, as a string, in order.
function linesHolding(text, marks) {
  const starts = new Set();
  for (const m of marks) {
    for (let i = text.indexOf(m); i !== -1; i = text.indexOf(m, i + m.length)) starts.add(text.lastIndexOf(10, i) + 1);
  }
  return [...starts].sort((a, b) => a - b).map((s) => {
    const e = text.indexOf(10, s);
    return text.toString('utf8', s, e === -1 ? text.length : e);
  });
}
