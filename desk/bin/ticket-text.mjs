// A ticket's text for a session that cannot read the tracker itself (a cloud session, a Codex worker):
// its ticket file in `state`/tickets for a key that is not a tracker's, else the tracker's description
// and comments. `jira(args)` runs desk-jira -> { ok, out }. A description that cannot be read throws;
// comments that cannot be read are said in their place.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ticketKind } from './desk-env.mjs';

export function ticketText(state, key, jira) {
  if (ticketKind(key).kind !== 'tracker') return readFileSync(join(state, 'tickets', `${key}.md`), 'utf8');
  const got = jira(['get', key]);
  if (!got.ok) throw new Error(`desk-jira get ${key}: ${got.out.split('\n').pop()}`);
  const comments = jira(['comments', key]);
  return `${got.out}\n\n## Comments\n\n${comments.ok ? comments.out : `(not read: ${comments.out.split('\n').pop()})`}`;
}
