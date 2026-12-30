// Starts the §4 Live reads entry a merged ticket's follow step names (follow-reads.mjs), for the pass's follow
// steps: the config's command, with nothing from the step, detached in the pass's clean checkout of the default
// branch, as a parked ticket's live read is (live-read.mjs). Its record is keyed by the ticket and the day.
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { reportFault, runSteps, uncheckedReport } from '../follow-steps.mjs';
import { MAX_BYTES, bringCheckout, followReadDir, readRecord, startRead } from '../live-read.mjs';

// `entry` is the row's { name, command }, `unlive` whether the repo names no ref for what is live, and
// `prepare()` brings the checkout there (live-read.mjs bringCheckout).
// -> the run to keep on the ticket (follow_run), as follow-steps.mjs startReport's, with `live_read`; or
// `prepare`'s { busy } or { why }, starting nothing. One an earlier pass started and could not record is
// taken up, not run again.
export function startFollowRead({ dir, t, steps, entry, unlive = false, prepare, now = new Date() }) {
  const day = now.toISOString().slice(0, 10); // cut-ok: a date
  const id = `${t.key}-${day}-${entry.name}`;
  if (readRecord(dir, t.key, day, entry.name)?.state !== 'running') {
    const at = prepare();
    if (!at.sha) return at;
    // An exit code left by an earlier read of the day would end this one as it starts.
    for (const ext of ['code', 'json']) rmSync(join(dir, `${id}.${ext}`), { force: true });
    startRead(dir, { key: t.key, head: day, name: entry.name, command: entry.command, cwd: at.cwd, base: at.sha });
  }
  const { pid, started } = readRecord(dir, t.key, day, entry.name);
  const out = join(dir, `${id}.out`);
  return { id, pid, started, out, steps: runSteps(steps), report: `live read ${entry.name}`,
    live_read: { name: entry.name, at: started, out, ...(unlive ? { unlive } : {}) } };
}

// The pass's `read` action (pass/follow-steps.mjs): starts it, and keeps its run on the ticket. Where the
// checkout it runs in cannot be brought up, its steps are not checked, for that reason (`record(a, results)`),
// as one whose command failed: no later pass clears that by itself, so a second time the person is told.
export function followRead(ctx, { key, steps, entry, unlive }, record) {
  const what = `live read ${entry.name}`;
  if (ctx.dry) { ctx.out.push(`${key} follow steps (dry run): would run ${what}, which ${steps.length} step(s) name`); return; }
  const run = startFollowRead({ dir: followReadDir(ctx.state), t: ctx.queue().tickets[key], steps, entry, unlive, prepare: () => bringCheckout(ctx) });
  if (run.busy) { ctx.out.push(`${key} follow steps: ${what} not started yet, as another read or a check build still runs in the pass's checkout ${ctx.READ_CHECKOUT}; the next pass tries again`); return; }
  if (run.why) {
    const at = new Date().toISOString();
    const none = { report: what, started: at, out: ctx.READ_CHECKOUT, steps: runSteps(steps), live_read: { name: entry.name, at } };
    record({ key, run: none }, uncheckedReport(none, `${what} did not run: ${run.why}`));
    return;
  }
  ctx.q('set', key, `follow_run=${JSON.stringify(run)}`);
  ctx.out.push(`${key} follow steps: ${what} started (pid ${run.pid}) for ${steps.length} step(s), and a follow-step checker starts once it has ended; its output is ${run.out}`);
}

// Each gate the steps desk checks of `tickets` wait on, as needs-you judges it (`gateOf(t, s)`: needs-you.mjs
// followGate), production's for a live read alone: pass/follow-steps.mjs's { held, unlive }.
export function gatesHeld(tickets, gateOf) {
  const held = new Set(), unlive = new Set();
  for (const t of tickets) {
    for (const g of ['merge', 'main', 'production']) {
      const s = t.follow_on.find((x) => (x.after ?? 'merge') === g && (g !== 'production' || x.live_read));
      const gate = s && gateOf(t, s);
      if (!gate?.held) continue;
      held.add(`${t.key}:${g}`);
      if (g === 'production' && gate.on !== 'production') unlive.add(t.key);
    }
  }
  return { held, unlive };
}

// Why an ended report or live read `run` left nothing to judge its steps on (follow-steps.mjs reportFault), a
// live read that printed more than one may included, or null.
export function endedFault(run) {
  const why = reportFault(run);
  if (why || !run.live_read) return why;
  const { size } = statSync(run.out);
  return size > MAX_BYTES ? `${run.report} printed ${size} bytes, over the ${MAX_BYTES}-byte (1 MiB) cap` : null;
}
