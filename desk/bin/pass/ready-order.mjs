// The fair order of every ready ticket on this computer, kept from pass to pass. Report only: the pass
// writes it once its verdict is decided, and nothing starts, holds or releases a ticket by it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from '../desk-env.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';
import { gitIn } from '../installed.mjs';
import { landedIn, readiness } from '../wait-graph.mjs';
import { fairOrder, startTurn } from './eligibility.mjs';

// Beside the wait graph's cycle markers, one for every batch of every repo on this computer.
export const readyFile = () => join(E.HOME, '.desk-autopilot', 'wait-graph', 'ready.json');

// What the wait graph `graph` says now, given `kept`, what the last pass kept (null: none):
// -> { readiness (wait-graph.mjs readiness), share (fairOrder's), order: [id of each ready ticket] }
// A ticket that has started since the last pass is charged to its repo: one running now that was not, or one
// that was ready and is done already.
export function readyOrder(graph, kept, { landed = null, weights = {} } = {}) {
  let share = kept?.share ?? null;
  for (const e of Object.values(kept?.readiness?.entries ?? {})) {
    const state = graph.nodes.get(e.id)?.t?.state;
    const ran = e.waits.some((w) => w.kind === 'state' && w.why === 'running');
    if ((state === 'running' && !ran) || (state === 'done' && e.ready)) share = startTurn(share, e, weights);
  }
  const read = readiness(graph, { prev: kept?.readiness ?? null, landed });
  const fair = fairOrder(read.entries, { weights, share });
  return { readiness: read, share: fair.share, order: fair.order.map((e) => e.id) };
}

// Each repo's git in its main checkout, whose origin refs are as that repo's last pass fetched them.
const row = (slug, id) => { try { return E.repoConfigValue(slug, id) || null; } catch { return null; } };
const gitOf = (slug) => {
  const root = slug && row(slug, 'repo-root');
  if (!root) return null;
  const run = gitIn(root);
  return (args) => { const r = run(...args); return { ok: r.status === 0, code: r.status, out: String(r.stderr || r.stdout || '') }; };
};
const landedNow = landedIn(gitOf, (slug) => row(slug, 'default-branch') ?? 'main');

// Reads what the last pass kept, and keeps what `graph` says now in its place. Where a queue was not read
// (`complete` false) its tickets are missing from the graph, not gone, so what was kept stands.
export function keepReadyOrder(graph, { file = readyFile(), complete = true, dry = false, landed = landedNow } = {}) {
  if (dry || !complete) return;
  let kept = null;
  try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none kept: every ticket is read afresh */ }
  writeJsonAtomic(file, readyOrder(graph, kept, { landed }));
}
