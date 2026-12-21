// The "crashed uploads" step of a pass, as a decision: which tickets' crashed screenshot uploads are
// tried again, dropped or found already filled, and which parked tickets' screenshots go to their PR.
// Pure: it reads only the snapshot it is given.
//
// An upload that crashed is tried again from the directory it was given, not from a round's log line:
// a ticket requeued for a fix starts a round whose log names no screenshots. A running worker is left
// to finish, since it may still edit the body, and a PR the ticket has moved off drops the record.
//
// A parked ticket is never advanced again until it is answered, so the screenshots its worker took
// for the PR it opened are uploaded here, from its screenshot directory, while that PR's body still
// has a `_drag <file>_` cell naming one of them: a body with none has nothing to place them in, and
// one already filled is never uploaded to again.
//
// The snapshot:
//   tickets   the queue's tickets, by key
//   allowed   §3 pr-images is yes, or the person approved this pass's uploads
//   uploaded  a Set of the keys whose upload already ran or was recorded this pass
//   now       the time, in ms
//   bodies    { [pr]: { body, why } } for each PR crashedUploadBodies names: body null where it
//             could not be read, why the read's last line of output
//   shots     { [key]: [file names] }, the screenshots in each parked ticket's directory that
//             parkedShotKeys names (shotsFor reads it)
//   dirs      { [key]: dir }, that directory
import {
  dragCells,
  dragFiles,
  ticketShotDir,
  ticketShots,
} from '../evidence.mjs';
import { UPLOAD_TRIES } from '../undraft.mjs';
import { set, say } from './shared.mjs';

// What t's crash calls for before its PR body is read: null for nothing, 'moved' when the ticket's PR
// is no longer the one that crashed, 'body' when the body decides.
function screen(t, s) {
  const c = t.upload_crash;
  if (!c || t.state === 'running' || s.uploaded.has(t.key) || (!c.busy && !c.throttled && c.tries >= UPLOAD_TRIES)) return null;
  if (Date.parse(c.throttled) > s.now) return null;
  const cur = t.result?.pr ?? t.draft_pr;
  return cur != null && Number(cur) !== Number(c.pr) ? 'moved' : 'body';
}

// The PR a parked ticket's screenshots are owed to, or null where it owes none: a crash is screen's,
// and an upload that ran (images_uploaded true, partial or none) is never repeated.
function parkedPr(t, s) {
  if (t.state !== 'parked' || t.images_uploaded || t.upload_crash || s.uploaded.has(t.key)) return null;
  return t.result?.pr ?? t.draft_pr ?? null;
}
// The parked tickets whose screenshot directory the decision needs, given a snapshot without `shots`.
export const parkedShotKeys = (s) => (s.allowed ? Object.values(s.tickets).filter((t) => parkedPr(t, s) != null).map((t) => t.key) : []);

// The PRs whose bodies the decision needs, given a snapshot without `bodies`.
export function crashedUploadBodies(s) {
  if (!s.allowed) return [];
  const crashed = Object.values(s.tickets).filter((t) => screen(t, s) === 'body').map((t) => t.upload_crash.pr);
  const parked = Object.values(s.tickets).filter((t) => parkedPr(t, s) != null && s.shots?.[t.key]?.length).map((t) => parkedPr(t, s));
  return [...new Map([...crashed, ...parked].map((pr) => [String(pr), pr])).values()];
}
// A ticket's screenshot directory under state folder `stateDir`, read as { dir, shots }.
export const shotsIn = (stateDir) => (t) => ({ dir: ticketShotDir(t, stateDir), shots: ticketShots(t, stateDir) });
// The whole snapshot, given one without `bodies` or `shots`, `read(pr)`, which reads one PR's body, and
// `shots`, the state folder whose screenshot directories are read (shotsIn), or a reader of its own.
export function withCrashedBodies(s, read, shots = () => ({ dir: null, shots: [] })) {
  const shotsFor = typeof shots === 'function' ? shots : shotsIn(shots);
  const found = Object.fromEntries(parkedShotKeys(s).map((k) => [k, shotsFor(s.tickets[k])]));
  const withShots = { ...s, shots: Object.fromEntries(Object.entries(found).map(([k, f]) => [k, f.shots])), dirs: Object.fromEntries(Object.entries(found).map(([k, f]) => [k, f.dir])) };
  return { ...withShots, bodies: Object.fromEntries(crashedUploadBodies(withShots).map((pr) => [pr, read(pr)])) };
}

// -> actions, in ticket order:
//   { type: 'set', key, fields }            queue fields to set on the ticket
//   { type: 'report', key, list, line }     a line for the pass's report list `list`
//   { type: 'upload', key, pr, dir }        put the ticket's screenshots in PR #pr's body from dir
// Crashed uploads first, then parked tickets'.
export function decideCrashedUploads(s) {
  if (!s.allowed) return [];
  const out = [];
  for (const t of Object.values(s.tickets)) {
    const step = screen(t, s);
    if (!step) continue;
    const c = t.upload_crash;
    if (step === 'moved') { out.push(set(t.key, 'upload_crash=null')); continue; }
    // A body with no cell left was filled after all (the crash came after the uploader's edit, or the
    // evidence workflow filled it): uploading again would duplicate its assets and read as incomplete.
    const { body, why } = s.bodies?.[c.pr] ?? { body: null, why: 'its body was not read' };
    if (body == null) {
      out.push(say(t.key, 'failed', `${t.key}: the crashed upload to PR #${c.pr} waits for the next pass, since its body could not be read (${why})`));
      continue;
    }
    if (!dragCells(body)) {
      out.push(set(t.key, 'upload_crash=null', 'images_uploaded=true'),
        say(t.key, 'advanced', `${t.key} #${c.pr} has no screenshot cell left, so its crashed upload is not tried again`));
      continue;
    }
    out.push({ type: 'upload', key: t.key, pr: String(c.pr), dir: c.dir });
  }
  for (const t of Object.values(s.tickets)) {
    const pr = parkedPr(t, s);
    const shots = s.shots?.[t.key] ?? [];
    if (pr == null || !shots.length) continue;
    const { body, why } = s.bodies?.[String(pr)] ?? { body: null, why: 'its body was not read' };
    if (body == null) {
      out.push(say(t.key, 'failed', `${t.key}: the screenshots for parked PR #${pr} wait for the next pass, since its body could not be read (${why})`));
      continue;
    }
    if (dragFiles(body).some((f) => shots.includes(f))) out.push({ type: 'upload', key: t.key, pr: String(pr), dir: s.dirs[t.key] });
  }
  return out;
}
