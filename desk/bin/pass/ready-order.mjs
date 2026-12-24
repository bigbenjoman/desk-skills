// The fair order of every ready ticket on this computer, kept from pass to pass. Report only: the pass
// writes it once its verdict is decided, and nothing starts, holds or releases a ticket by it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from '../desk-env.mjs';
import { withDirLock, writeJsonAtomic } from '../dir-lock.mjs';
import { gitIn } from '../installed.mjs';
import { landedIn, readiness, tipIn } from '../wait-graph.mjs';
import { fairOrder, startTurn } from './eligibility.mjs';

// Beside the wait graph's cycle markers, one for every batch of every repo on this computer.
export const readyFile = () => join(E.HOME, '.desk-autopilot', 'wait-graph', 'ready.json');

const running = (e) => !!e?.waits.some((w) => w.kind === 'state' && w.why === 'running');

// What the wait graph `graph` says now, given `kept`, what the last pass kept (null: none), and git's
// `landed` and `tip` (readiness):
// -> { readiness (wait-graph.mjs readiness), share (fairOrder's), order: [id of each ready ticket] }
// A ticket that has started since the last pass is charged to its repo: one running now that was not, first
// seen running included, or one that was ready and is done already. With none kept, what runs now started
// before any order was, and is charged to nobody.
export function readyOrder(graph, kept, { landed = null, tip = null } = {}) {
  const read = readiness(graph, { prev: kept?.readiness ?? null, landed, tip });
  let share = kept?.share ?? null;
  if (kept) {
    const was = kept.readiness?.entries ?? {};
    for (const e of Object.values(read.entries)) if (running(e) && !running(was[e.id])) share = startTurn(share, was[e.id] ?? e);
    for (const e of Object.values(was)) if (e.ready && graph.nodes.get(e.id)?.t?.state === 'done') share = startTurn(share, e);
  }
  const fair = fairOrder(read.entries, share);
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
const defaultOf = (slug) => row(slug, 'default-branch') ?? 'main';
const gitNow = { landed: landedIn(gitOf, defaultOf), tip: tipIn(gitOf, defaultOf) };

// Reads what the last pass kept, and keeps what `graph` says now in its place, under a lock, as any
// batch's pass may be here at once. `from` is when the first of the graph's queues was read, in ms. Where
// what is kept was still being read then (its `read_at`), this graph may be the older one and would undo a
// start already charged, so what was kept stands and the next pass goes on from it. It stands too where a
// queue was not read (`complete` false): its tickets are missing from the graph, not gone.
export function keepReadyOrder(graph, { file = readyFile(), from = Date.now(), complete = true, dry = false, ...git } = {}) {
  if (dry || !complete) return;
  const readAt = Date.now();
  withDirLock(`${file}.lock`, () => {
    let kept = null;
    try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none kept: every ticket is read afresh */ }
    // A time still to come is from before this computer's clock was set back, and says nothing.
    if (kept?.read_at > from && kept.read_at <= Date.now()) return;
    writeJsonAtomic(file, { read_at: readAt, ...readyOrder(graph, kept, { ...gitNow, ...git }) });
  });
}
