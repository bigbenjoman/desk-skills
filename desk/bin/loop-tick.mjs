#!/usr/bin/env node
// A batch a session runs through /loop (§3b Batches run by `session`) moves only while that session
// keeps scheduling the loop's next tick. hooks/desk-handoff.py asks this script, from inside the
// session, whether a batch whose loop it runs has lost that tick. Run it from inside the repo.
//   node loop-tick.mjs check <session> stop   at a turn's end: {text} when a batch whose loop the
//                                            session runs has a ticket a pass could move and no next
//                                            pass recorded still to come, the text asking it to
//                                            schedule one before the turn ends; else {recheck: null}
//   node loop-tick.mjs check <session> turn   as the session works: {text} when such a batch's loop
//                                            reads lost (lostAt), the text telling it to re-arm the
//                                            loop now, logged (TICK_FILE) for needs-you's stalled
//                                            item; else {recheck}, when to ask again (epoch ms, or null)
//   node loop-tick.mjs could-not <why...>     the session could not re-arm this batch's loop (--batch
//                                            <name> for a named one): needs-you's item says why
//   node loop-tick.mjs pace                   after a loop's pass: {seconds, changed}, the delay to
//                                            schedule its next tick with (nextPace), from whether the
//                                            batch changed since the last pace (--batch <name> too)
// queue.mjs next-pass logs the re-arm made (markRearmed) once the session records its next pass.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { LIVE_MS, dueTick, lastBeat } from './borrow.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';

// Each batch's lost tick, in its state folder: { pass, session, told_at, rearmed_at, why }.
export const TICK_FILE = 'loop-tick.json';

// The loop pass the interval runs from: desk-q's r.from (borrow.mjs loopFrom), the loop pass that
// recorded a tick a pass run by hand carried, so that pass does not shorten the loop's interval.
const fromOf = (r) => r.from ?? r.last;
// The interval the loop keeps: from its loop pass to its tick (borrow.mjs dueTick); with none
// recorded, half of LIVE_MS.
export const loopInterval = (r) => { const due = dueTick(r), from = fromOf(r); return due != null && from != null && due > from ? due - from : LIVE_MS / 2; };
// When a batch with no next pass to come reads its loop lost: twice its interval after its loop pass,
// or sooner where desk-q reads its passes stopped before that (r.stoppedAt), so needs-you's stalled
// item never shows a loop its session has not yet been told to re-arm.
export const lostAt = (r) => Math.min(fromOf(r) + 2 * loopInterval(r), r.stoppedAt ?? Infinity);
// The session whose /loop runs the batch: the one that recorded its next pass, else the one its last
// pass ran in (borrow.mjs loopCarried).
export const loopSession = (r) => r.loop ?? r.session;
// A batch a session runs, that has run a pass, with no next pass recorded (or the loop's tick a pass
// run by hand carried) still to come.
export const unscheduled = (r, now = Date.now()) => !!r.q && r.run?.by === 'session' && r.last != null
  && (dueTick(r) == null || dueTick(r) <= now);

const readTick = (stateDir) => { try { return JSON.parse(readFileSync(join(stateDir, TICK_FILE), 'utf8')) || null; } catch { return null; } };
// The record for the batch's last pass `last`, or null.
export function readRearm(stateDir, last) {
  const x = readTick(stateDir);
  return x && Date.parse(x.pass) === last ? x : null;
}
function writeRearm(stateDir, rec) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, TICK_FILE), JSON.stringify(rec));
}
const iso = (t) => new Date(t).toISOString();

// queue.mjs next-pass, once it has recorded the next pass after `pass`: a re-arm the session was told
// to make, for that pass or an earlier one (re-arming runs a pass first), is made, and logged against
// `pass`, so the stalled item says so if this pass's loop is lost too. -> whether it was
export function markRearmed(stateDir, pass, now = Date.now()) {
  const rec = readTick(stateDir);
  if (pass == null || !rec?.told_at || rec.rearmed_at || !(Date.parse(rec.pass) <= pass)) return false;
  writeRearm(stateDir, { ...rec, pass: iso(pass), rearmed_at: iso(now) });
  return true;
}

const clock = (t) => `${iso(t).slice(11, 16)} UTC`;
const batchArg = (r) => (r.batch ? ` --batch ${r.batch}` : '');
const NEXT_PASS = (r) => `node ~/.claude/desk/bin/queue.mjs next-pass +<seconds>${batchArg(r)}`;

//   -> { text } or { recheck }
export async function check(session, mode, now = Date.now()) {
  // Loaded here: queue.mjs imports markRearmed, and has no use for desk-q. The read model, not
  // desk-q.mjs: it loads no terminal code.
  const { loadRepos, movable } = await import('./desk-q-model.mjs');
  const slug = E.repoSlug();
  const own = loadRepos(now, slug).filter((r) => r.slug === slug && !r.error && loopSession(r) === session && unscheduled(r, now) && movable(r));
  if (mode === 'stop') {
    if (!own.length) return { recheck: null };
    return { text: `desk loop: this session runs ${own.map((r) => `${r.name} (last pass ${clock(r.last)})`).join(' and ')} through /loop, and no next pass is scheduled. `
      + 'Before ending the turn, schedule the loop\'s next tick, whatever the last pass printed or however it ended, and record it: '
      + `${own.map(NEXT_PASS).join('; ')}, its delay the seconds node ~/.claude/desk/bin/loop-tick.mjs pace prints (with --batch <name> for a named batch). If a tick is already scheduled, record it all the same.` };
  }
  const lost = own.filter((r) => now >= lostAt(r));
  if (!lost.length) return { recheck: own.length ? Math.min(...own.map(lostAt)) : null };
  for (const r of lost) {
    // Told once per lost pass; a re-arm that was lost again is told afresh.
    const was = readRearm(r.stateDir, r.last);
    if (!was?.told_at || was.rearmed_at) writeRearm(r.stateDir, { pass: iso(r.last), session, told_at: iso(now) });
  }
  return { text: lost.map((r) => `desk loop: ${r.name}'s loop lost its next tick: no pass has run since ${clock(r.last)}, and none is scheduled. `
    + `Re-arm it now, before you carry on: run a pass (node ~/.claude/desk/bin/pass.mjs --json${batchArg(r)}), act on it as the loop does, then schedule the loop's next tick and record it (${NEXT_PASS(r)}). `
    + `Recording it logs the re-arm, and needs-you says so. If you cannot re-arm it, record why: node ~/.claude/desk/bin/loop-tick.mjs could-not "<why>"${batchArg(r)}`).join('\n') };
}

// A self-paced loop's delay: PACE_START_S after a tick that saw the batch change (or the first), else
// twice the last, never over PACE_MAX_S, which keeps every wake inside the 5-minute prompt cache.
export const PACE_START_S = 60;
export const PACE_MAX_S = 270;
export const PACE_FILE = 'loop-pace.json';
export const nextPace = (last, changed) => (changed || !(last > 0) ? PACE_START_S : Math.min(PACE_MAX_S, last * 2));

// The delay for this batch's next tick, from its view now (desk-q-delta.mjs deltaSnapshot) against the
// one the last pace kept in PACE_FILE.  -> { seconds, changed }
export async function pace(now = Date.now()) {
  const [{ loadRepos }, { deltaSnapshot }] = await Promise.all([import('./desk-q-model.mjs'), import('./desk-q-delta.mjs')]);
  const slug = E.repoSlug(), batch = E.batchName();
  const r = loadRepos(now, slug).find((x) => x.slug === slug && (x.batch ?? null) === batch && !x.error);
  if (!r?.q) throw new Error(`no batch${batch ? ` ${batch}` : ''} to pace in this repo`);
  const snap = JSON.stringify(deltaSnapshot(r));
  let was = null;
  try { was = JSON.parse(readFileSync(join(r.stateDir, PACE_FILE), 'utf8')); } catch { /* the first pace */ }
  const changed = !was || was.snap !== snap;
  const seconds = nextPace(was?.seconds, changed);
  writeJsonAtomic(join(r.stateDir, PACE_FILE), { at: iso(now), seconds, snap });
  return { seconds, changed };
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
const fail = (e) => { console.error(`loop-tick: ${e.message}`); process.exit(1); };
const usage = () => { console.error('usage: loop-tick.mjs check <session> <stop|turn> | could-not <why...> | pace'); process.exit(2); };
// What each subcommand runs, given its arguments. None is a top-level await: desk-q's imports reach this
// module again, which would wait on itself.
export const SUBCOMMANDS = {
  check([session, when]) {
    if (!session || !['stop', 'turn'].includes(when)) usage();
    check(session, when).then((out) => console.log(JSON.stringify(out)), fail);
  },
  pace(args) {
    if (args.length) usage();
    pace().then((out) => console.log(JSON.stringify(out)), fail);
  },
  'could-not'(args) {
    const why = args.join(' ').trim();
    if (!why) usage();
    const beat = lastBeat(E.stateDir(), E.queueFile());
    if (beat?.pass == null) throw new Error('no pass has run on this batch yet');
    const was = readRearm(E.stateDir(), beat.pass) ?? { pass: iso(beat.pass), session: beat.loop ?? beat.session };
    writeRearm(E.stateDir(), { ...was, why });
    console.log(`recorded: the loop could not be re-armed: ${why}`);
  },
};
if (isMain()) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args);
  } catch (e) { fail(e); }
}
