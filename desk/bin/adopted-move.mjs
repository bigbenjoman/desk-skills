#!/usr/bin/env node
// Moves an adopted PR's ticket to §4 Review state once the merge driver has merged it. A worker's own PR
// has its ticket moved at its Stage 8, when the PR opens; a PR adopted with its ticket (queue.mjs adopt
// or takeover, with --filed or a tracker key) never had a worker reach Stage 8, so without this its
// ticket stays where it was. Run straight after merge-driver.sh close_merged, so a ticket that step
// moved to §4 Done state reads Done here and is left. Only a ticket still To Do (status category new)
// or in §4 In-progress state is moved; any other status is left as it is and logged. Under §3
// jira-transition yes it is moved by the transition whose target is §4 Review state and read back;
// otherwise, or where no transition leads there or the move does not read back, the move is put on
// needs-you (asks.mjs) with its command. A PR not adopted, or a ticket not on Jira, prints nothing.
//
//   adopted-move.mjs <KEY> --pr <n> [--state <dir>]   (the state defaults to desk-env's)
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';
import { readQueueAt, attachArchive, everyTicket } from './queue-store.mjs';
import { addAsk } from './asks.mjs';

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const unset = (v) => !String(v ?? '').trim() || E.isNone(v) || /^TODO/i.test(String(v).trim());
const last = (s) => String(s ?? '').trim().split('\n').pop();
const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}`, err: `${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
};

// desk-jira get --json's status: { ok, status, category, out }. category is Jira's statusCategory key
// (new, indeterminate, done), null where the response has none.
export function readStatus(key, run = sh) {
  const r = run('desk-jira', ['get', key, '--json']);
  if (!r.ok) return { ok: false, out: last(r.err || r.out) };
  try {
    const s = JSON.parse(r.out).fields?.status;
    return s?.name ? { ok: true, status: s.name, category: s.statusCategory?.key ?? null } : { ok: false, out: 'no status in the response' };
  } catch { return { ok: false, out: 'desk-jira gave no JSON' }; }
}

// desk-jira transitions' lines (`<id>\t<name>\t-> <to>`): { ok, list: [{ id, to }], out }.
export function readTransitions(key, run = sh) {
  const r = run('desk-jira', ['transitions', key]);
  if (!r.ok) return { ok: false, list: [], out: last(r.err || r.out) };
  const list = r.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length >= 3)
    .map(([id, , to]) => ({ id: id.trim(), to: to.replace(/^->\s*/, '').trim() }));
  return { ok: true, list };
}

// The wrap-up for adopted ticket <key> after PR <pr> merged. -> { lines, asks }: the lines the driver
// logs, and the texts it puts on needs-you. `ticket` is the queue's record; `perm` §3 jira-transition's
// value; `review`, `done`, `inProgress` the §4 states; `run` (cmd, args) -> { ok, out, err }.
export function adoptedMove({ key, pr, ticket, perm, review, done, inProgress, run = sh }) {
  const lines = [], asks = [];
  if (!ticket?.adopted || E.adoptedTicketless(ticket)) return { lines, asks };
  if (unset(review)) { lines.push(`adopted, not moved: config §4 Review state is not set`); return { lines, asks }; }
  const byHand = `move it to ${review} with desk-jira transition ${key} <the transition to ${review}> (desk-jira transitions ${key} lists them)`;
  const ask = (why) => { asks.push(`PR #${pr} merged, and ${key} (an adopted PR's ticket) ${why}: ${byHand}`); };
  const st = readStatus(key, run);
  if (!st.ok) { ask('could not have its status read'); lines.push(`adopted, not moved to ${review}: its status could not be read (${st.out}) — on needs-you`); return { lines, asks }; }
  if (same(st.status, review) || (!unset(done) && same(st.status, done)) || st.category === 'done') {
    lines.push(`adopted, already ${st.status}`); return { lines, asks };
  }
  const fresh = st.category === 'new' || (st.category == null && same(st.status, 'To Do'));
  if (!fresh && !(!unset(inProgress) && same(st.status, inProgress))) {
    lines.push(`adopted, left in ${st.status}: only a ticket To Do or ${unset(inProgress) ? 'in progress' : inProgress} is moved to ${review}`); return { lines, asks };
  }
  if (perm !== 'yes') {
    ask(`is still ${st.status}, and config §3 ${E.permissionKey('jira-transition') ?? 'jira-transition'} is "${perm ?? 'unset'}"`);
    lines.push(`adopted, left in ${st.status}: config §3 jira-transition is ${perm ?? 'unset'}, so the move to ${review} is on needs-you`);
    return { lines, asks };
  }
  const list = readTransitions(key, run);
  if (!list.ok) { ask(`is still ${st.status}, and its transitions could not be read`); lines.push(`adopted, not moved to ${review}: its transitions could not be read (${list.out}) — on needs-you`); return { lines, asks }; }
  const to = list.list.find((x) => same(x.to, review));
  if (!to) { ask(`is still ${st.status}, and no transition from it leads to ${review}`); lines.push(`adopted, not moved: no transition from ${st.status} leads to ${review} — on needs-you`); return { lines, asks }; }
  const r = run('desk-jira', ['transition', key, to.id]);
  if (!r.ok) { ask(`is still ${st.status}, and the move was refused (${last(r.err || r.out)})`); lines.push(`adopted, not moved to ${review}: the transition was refused (${last(r.err || r.out)}) — on needs-you`); return { lines, asks }; }
  const back = readStatus(key, run);
  if (!back.ok || !same(back.status, review)) {
    ask(`had its move sent but reads ${back.ok ? back.status : 'unreadable'}, so check it`);
    lines.push(`adopted, transition to ${review} sent but it reads ${back.ok ? back.status : 'unreadable'} — on needs-you`); return { lines, asks };
  }
  lines.push(`adopted, moved from ${st.status} to ${review} (read back; §3 jira-transition)`);
  return { lines, asks };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const take = (flag) => { const at = args.indexOf(flag); return at < 0 ? undefined : args.splice(at, 2)[1]; };
  const pr = take('--pr');
  const state = take('--state') || E.stateDir();
  const [key] = args;
  if (!key || args.length > 1 || !/^[0-9]+$/.test(pr ?? '')) { console.error('usage: adopted-move.mjs <KEY> --pr <n> [--state <dir>]'); process.exit(2); }
  if (String(E.configValue('tracker') ?? '').trim().toLowerCase() !== 'jira' || E.ticketKind(key).kind !== 'tracker') process.exit(0);
  let ticket = null;
  try { const file = E.queueFile(); ticket = everyTicket(attachArchive(readQueueAt(file), file))[key] ?? null; }
  catch (e) { console.log(`adopted check skipped: the queue could not be read (${last(e.message)})`); process.exit(0); }
  const cfg = (id) => { try { return E.configValue(id); } catch { return null; } };
  let perm = null;
  try { perm = E.permission('jira-transition'); } catch { perm = null; }
  const { lines, asks } = adoptedMove({ key, pr: Number(pr), ticket, perm, review: cfg('review-state'), done: cfg('done-state'), inProgress: cfg('in-progress-state') });
  for (const l of lines) console.log(l);
  for (const a of asks) {
    try { addAsk(E.repoStateOf(state), a); } catch (e) { console.log(`it could not be put on needs-you (${last(e.message)}): ${a}`); }
  }
}
