// The workers a repo's claims (run-claims.mjs) put on this computer, for the pass's count of its slots.
import { otherQueues } from '../borrow.mjs';
import { readClaims } from '../run-claims.mjs';
import { basename } from 'node:path';

// The process slots repo `slug`'s claims hold on this computer beside the workers its queues count: a claim
// whose session is a running ticket is that ticket's worker. One whose run is in doubt still holds its slot
// (worker-cap.mjs claimRoom). `queues()` gives every queue (borrow.mjs otherQueues), read only where the repo
// has a claim. Throws where the claims cannot be read.
export function claimSlots(slug, { queues = () => otherQueues({}), dir } = {}) {
  const held = readClaims(dir).claims.filter((c) => c.state !== 'ended' && basename(c.repo_dir) === slug);
  if (!held.length) return 0;
  const running = new Set(queues().flatMap((o) => Object.values(o.q?.tickets ?? {})).filter((t) => t?.state === 'running').map((t) => t.session_id));
  return held.filter((c) => !running.has(c.session)).reduce((n, c) => n + c.slots.process, 0);
}
