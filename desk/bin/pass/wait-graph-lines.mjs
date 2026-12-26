// What a pass says of the wait graph over every batch of every repo, report only: its roots against the
// NOTIFY line, its dead roots, and each cycle once. The fair order of what is ready is kept alongside.
import { join } from 'node:path';
import { compareLine, deadLines, reportCycles } from '../wait-graph.mjs';
import { keepReadyOrder } from './ready-order.mjs';
import { heldRoots } from './report.mjs';

const why = (e) => String(e?.message ?? e).split('\n')[0];

// `build` -> { graph, unread } (pass.mjs passGraph) over the pass's queue `q`; `from` is when that queue
// was read, in ms (keepReadyOrder); `deadRoots` is the §3b wait-graph-dead-roots mode. A failure is a line
// of its own after the lines already made, never a throw, and an order not kept costs no other line.
// -> { lines, delivered() }: `delivered` is called once the verdict is printed (reportCycles).
export function waitGraphLines({ build, q, needsYou, stateDir, deadRoots, from, dry }) {
  const lines = [];
  let cycles = null;
  try {
    const { graph, unread } = build();
    const complete = !unread.length;
    const l = compareLine(graph, heldRoots(q, needsYou), stateDir);
    if (l) lines.push(`${l}${complete ? '' : ` (${unread.length} queue(s) not read)`}`);
    lines.push(...deadLines(graph, stateDir, deadRoots, { file: join(stateDir, 'wait-graph-dead.json'), dry }));
    cycles = reportCycles(graph, { complete, dry });
    lines.push(...cycles.lines);
    try { keepReadyOrder(graph, { from, complete, dry }); } catch (e) { lines.push(`ready order: not kept (${why(e)})`); }
  } catch (e) { lines.push(`wait graph: not built (${why(e)})`); }
  return { lines, delivered: () => cycles?.delivered() };
}
