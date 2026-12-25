// desk-q acting on a ticket: what it runs to requeue, park, resume, drop, move to another batch and set
// a field of a ticket (the queue.mjs command a shell would run), and to admit tickets (intake.mjs admit,
// as /desk-admit does), and how it reads the result back. Imported without side effects; the keys and
// prompts that use these are desk-q.mjs's.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capacityHold } from './batch-state.mjs';
import { finishedOnRecord } from './batches.mjs';
import { batchPaths } from './desk-env.mjs';
import { Usage, queueEnv } from './desk-q-model.mjs';
import { ticketAs } from './desk-q-owner.mjs';

export const INTAKE_MJS = join(dirname(fileURLToPath(import.meta.url)), 'intake.mjs');

// intake.mjs admit's environment for batch `r`, from `at` (checkoutOf's): the repo's standing queue and
// state, as a shell in its checkout has them, whatever batch this process is pinned to. A named batch is
// reached with admit's --into (admitArgs).
export function admitEnv(r, at) {
  const { DESK_BATCH: _pinned, ...env } = at.env;
  const p = batchPaths(r.slug);
  return queueEnv({ queuePath: p.queue, stateDir: p.state }, { env });
}

// The ticket fields desk-q sets, each the head of the path queue.mjs set writes.
export const TICKET_FIELDS = Object.freeze(['levers', 'priority', 'notes']);

// The ticket action keys: r requeue, p park, u resume, x drop, m move, e set (desk-q-actions.mjs names them).
export const TICKET_KEYS = new Set(['r', 'p', 'u', 'x', 'm', 'e']);

// queue.mjs's arguments for resuming ticket `t`: a capacity hold is released, a park requeued. Anything
// else has nothing to resume, said as a Usage.
export function resumeArgs(t) {
  if (capacityHold(t)) return ['release', t.key];
  if (t.state === 'parked') return ['requeue', t.key];
  throw new Usage(`${t.key} is ${t.state}, neither parked nor held, so there is nothing to resume. Nothing changed.`);
}

// queue.mjs set's pair from the line typed for a field: `<field>[.<path>]=<value>`, the field one of
// TICKET_FIELDS, so no other field (its state, its PR) is written from here.
export function setPair(line) {
  const s = String(line ?? '').trim();
  const eq = s.indexOf('=');
  const path = eq < 0 ? '' : s.slice(0, eq).trim(); // cut-ok: to an '=''s position
  if (eq < 0 || !path) throw new Usage('Type the field and its value as <field>=<value>, such as priority=1. Nothing changed.');
  if (!TICKET_FIELDS.includes(path.split('.')[0])) throw new Usage(`desk-q sets only ${TICKET_FIELDS.join(', ')}, not ${path}. Nothing changed.`);
  return `${path}=${s.slice(eq + 1).trim()}`;
}

// The other batches of r's repo a ticket can be moved into, as listed now and not finished on record:
// [{ id, to, label }], `id` its row's, `to` what queue.mjs transfer takes (the batch's name, or standing).
export function moveTargetsOf(repos, r) {
  return repos.filter((x) => x.slug === r.slug && x.id !== r.id && x.q && !x.error && !finishedOnRecord(x.q))
    .map((x) => ({ id: x.id, to: x.batch ?? 'standing', label: x.batch ?? 'the standing batch' }));
}

// The line a ticket action ends with: what the command printed, then ticket `key` read back from the
// queues as they now are, in batch `slug` (the one it was moved to, for a move).
export function readBack(repos, slug, key, said = '') {
  const r = repos.find((x) => x.id === slug);
  const t = r?.q?.tickets?.[key];
  const now = !r ? `${slug} is no longer listed here.` : !t ? `${key} is no longer in ${r.name}'s queue.`
    : `${key} is now ${ticketAs(r, key).label ?? t.state} in ${r.name}${t.state === 'parked' && t.park?.question ? `: ${t.park.question}` : ''}.`;
  return [String(said).trim(), now].filter(Boolean).join('\n');
}

// The value at `path` of ticket `key` in batch `slug`, read back after a set.
export function fieldBack(repos, slug, key, path) {
  const t = repos.find((x) => x.id === slug)?.q?.tickets?.[key];
  if (!t) return `${key} is no longer in the queue, so its ${path} cannot be read back.`;
  const v = path.split('.').reduce((o, p) => (o == null ? undefined : o[p]), t);
  return `${key}'s ${path} is now ${v === undefined ? 'unset' : JSON.stringify(v)}.`;
}

// intake.mjs admit's arguments for the keys typed (spaces or commas between them), into batch `r`,
// at the front when `front`. A key that is not one is refused before anything runs.
export function admitArgs(text, r, front = false) {
  const keys = String(text ?? '').split(/[\s,]+/).filter(Boolean);
  if (!keys.length) throw new Usage('Type one or more ticket keys to admit. Nothing ran.');
  const bad = keys.filter((k) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(k) || k.includes('..'));
  if (bad.length) throw new Usage(`${bad.join(', ')} ${bad.length === 1 ? 'is not a ticket key' : 'are not ticket keys'}. Nothing ran.`);
  return ['admit', ...keys, ...(r.batch ? ['--into', r.batch] : []), ...(front ? ['--front'] : [])];
}
