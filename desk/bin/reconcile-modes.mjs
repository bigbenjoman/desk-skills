// The reconcile step's modes (pass/reconcile.mjs): config §3b "Reconcile typed waits" (auto-reconcile;
// unset is off) and one row per rule (unset is on), each rule running at the lower of the two. Kept at
// the top level so the supervisor reads them as the pass does.
export const MASTER_ROW = 'auto-reconcile';
export const RULES = Object.freeze(['reconcile-done-merged', 'reconcile-person-step', 'reconcile-landed-hold', 'reconcile-typed-clears', 'reconcile-retry']);
const RANK = { off: 0, shadow: 1, on: 2 };
const modeOf = (raw, unset) => { const v = String(raw ?? '').trim().toLowerCase(); return Object.hasOwn(RANK, v) ? v : unset; };
// Each rule's mode, from `read(rowId)`: the lower of the master row (unset is off) and its own (unset is on).
export function ruleModes(read) {
  const master = modeOf(read(MASTER_ROW), 'off');
  return Object.fromEntries(RULES.map((r) => {
    const own = modeOf(read(r), 'on');
    return [r, RANK[own] < RANK[master] ? own : master];
  }));
}
export const anyRule = (modes) => Object.values(modes).some((m) => m !== 'off');
