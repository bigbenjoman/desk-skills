// The merge driver's own record of each PR, as pass/merge-stall.mjs reads it: what it said of the PR in the
// last loop that logged one, repeats it left out of the log included (merge-driver.sh said, $SAID/<n>: the
// loop's number, then its lines), and in the loop before (<n>.prev). A loop writes a PR's lines as it goes,
// so a read made mid-loop finds the first of them and not yet the hold that ends them.
import {
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

const textOf = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const timeOf = (p) => { try { return statSync(p).mtimeMs; } catch { return null; } };
const linesOf = (text) => (text ?? '').split('\n').slice(1).filter(Boolean);

// `dir` the driver's directory -> { <pr>: { at, lines, prev, green } }, null where no driver keeps a record
// there. `at` is when the record was last written, `prev` the loop before's lines, `green` the head the PR is
// confirming at and since when ({ head, since }, the driver's green-<n>), or null.
export function driverSaid(dir) {
  let runs = [];
  try { runs = readdirSync(dir).filter((n) => n.startsWith('said.')); } catch { return null; }
  if (!runs.length) return null;
  const said = {};
  for (const run of runs) {
    let files = [];
    try { files = readdirSync(join(dir, run)); } catch { continue; }
    for (const n of new Set(files.map((f) => /^([0-9]+)(?:\.prev)?$/.exec(f)?.[1]).filter(Boolean))) {
      const file = join(dir, run, n);
      // The record before its .prev: a loop starting between the two reads moves the one just read there.
      const text = textOf(file);
      const at = timeOf(file) ?? timeOf(`${file}.prev`);
      if (at == null || said[n]?.at >= at) continue;
      said[n] = { at, lines: linesOf(text), prev: linesOf(textOf(`${file}.prev`)), green: greenOf(dir, n) };
    }
  }
  return said;
}

// When the driver keeping the record in `dir` started (it makes a said.<run> directory then), epoch ms, or
// null where there is none or the file system does not say.
export function driverStarted(dir) {
  try {
    const at = Math.max(...readdirSync(dir).filter((n) => n.startsWith('said.')).map((n) => statSync(join(dir, n)).birthtimeMs));
    return at > 0 ? at : null;
  } catch { return null; }
}

function greenOf(dir, n) {
  const m = /^([0-9a-f]{40}) ([0-9]+)$/m.exec(textOf(join(dir, `green-${n}`)) ?? '');
  return m ? { head: m[1], since: Number(m[2]) * 1000 } : null;
}
