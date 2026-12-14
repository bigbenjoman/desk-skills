// How desk-q words a lease (leases.mjs) for a person: who holds it and what it holds.
import { SLOTS } from './leases.mjs';
import { printable } from './printable.mjs';

// Who a lease's label names, as a person reads it: a worker's ticket (`worker`), the session holding
// a batch's port range, what a slot's run is and where, a preview build's PR, else the label itself.
// `repo` is the owner/name the label names, where it names one.
export const SLOT_RUN = { test: 'test run', tsc: 'typecheck', lint: 'lint run', browser: 'browser run', light: 'light run' };
// A run holding a `lock` slot from directory `where` (a path, or `pid <n>` where none was read), as a
// person reads it: a ticket's by its worktree's name, else the run in the folder it works in, never the
// path. -> { name, ticket }, `ticket` null where the folder is no ticket's.
export function slotRun(lock, where) {
  const run = SLOT_RUN[lock] ?? `${lock} run`;
  const dir = /^pid \d+$/.test(where ?? '') ? null : String(where ?? '').split('/').filter(Boolean).pop();
  if (!dir) return { name: `a ${run}`, ticket: null };
  const ticket = /^[A-Z][A-Z0-9]*-\d+$/.test(dir) ? dir : null;
  return { name: ticket ? `${ticket}'s ${run}` : `the ${run} in ${dir}`, ticket };
}
export function leaseHolder(kind, label) {
  const s = printable(String(label ?? ''));
  const port = kind === 'port' && /^(\S+\/\S+) (\S+) (\S+)$/.exec(s);
  if (port) return port[3] === 'range' ? { name: `the session running ${port[2] === 'standing' ? 'the default batch' : `batch ${port[2]}`}`, repo: port[1] } : { name: port[3], worker: true, repo: port[1] };
  const slot = kind === 'slot' && /^([\w-]+) (\S+): /.exec(s);
  if (slot) return { name: slotRun(slot[1], slot[2]).name };
  const pr = kind === 'preview-build' && /^(\S+\/\S+?)(#\d+|@\S+)$/.exec(s);
  if (pr) return { name: pr[2].startsWith('#') ? `PR ${pr[2]}` : `branch ${pr[2].slice(1)}`, repo: pr[1] };
  return { name: s || 'an unlabelled holder' };
}
// What a lease holds, as a person reads it.
export function leaseThing(kind, key, units = 1) {
  const k = printable(String(key ?? '?'));
  if (kind === 'port') return `port ${k}`;
  if (kind === 'slot') return SLOTS[k] === 'heavy' ? 'a heavy slot' : `the ${SLOTS[k] ?? k} slot`;
  if (kind === 'preview-build') return `the preview-build slot for ${k}`;
  if (kind === 'merge') return `the merge lock for ${k}`;
  return `${units} GiB of memory for ${k}`;
}
