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

// A driver line on a ready PR a loop tried no PR for, since every merge waits (merge-driver.sh untried): merges
// paused for a missing runner, or the base unreadable or red.
const UNTRIED = /^(?:\d\d:\d\d:\d\dZ )?#[0-9]+ not merging it this loop: (merges are paused: .+|.+ is unreadable, so every merge waits until it can be read|.+ is red, and only its repair merges until it is green)$/;
// The driver's hold on every merge, in its words, that PR `n` waits on now, else null. `said` is driverSaid's
// record, and `log` the driver log's lines, oldest first: its last line on the PR stands in where the record
// holds none. The loop's own pause line (merge-stall.mjs LOOP_HOLD) does not tell: a repeat is left out of
// the log, so that line can stay among its last long after merges resumed.
export function driverPause(n, said, log) {
  const own = new RegExp(`^(?:\\d\\d:\\d\\d:\\d\\dZ )?#${n}(?![0-9])`);
  const last = said?.[n]?.lines?.at(-1) ?? log.findLast((l) => own.test(l));
  return UNTRIED.exec(last ?? '')?.[1] ?? null;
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
