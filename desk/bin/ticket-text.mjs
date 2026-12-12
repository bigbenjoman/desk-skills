// A ticket's text for a session that cannot read the tracker itself (a cloud session, a Codex worker):
// its ticket file in `state`/tickets for a key that is not a tracker's, else the tracker's description
// and comments. `jira(args)` runs desk-jira -> { ok, out }. A description that cannot be read throws;
// comments that cannot be read are said in their place.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ticketKind } from './desk-env.mjs';

// The `jira` every caller hands ticketText: desk-jira with its output, given up on after 60s so a slow
// or unreachable Jira never blocks the caller unbounded.
export const JIRA_TIMEOUT_MS = 60_000;
export const deskJira = (args) => {
  try {
    return { ok: true, out: execFileSync('desk-jira', args,
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: JIRA_TIMEOUT_MS, maxBuffer: 64 << 20 }).trim() };
  } catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message }; }
};

export function ticketText(state, key, jira) {
  if (ticketKind(key).kind !== 'tracker') return readFileSync(join(state, 'tickets', `${key}.md`), 'utf8');
  const got = jira(['get', key]);
  if (!got.ok) throw new Error(`desk-jira get ${key}: ${got.out.split('\n').pop()}`);
  const comments = jira(['comments', key]);
  return `${got.out}\n\n## Comments\n\n${comments.ok ? comments.out : `(not read: ${comments.out.split('\n').pop()})`}`;
}
