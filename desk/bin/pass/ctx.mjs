// The state a pass sets up once and every handler reads, as one object: the state directory, the
// dry-run flag, the queue writers, the two queue snapshots, the triage record reader and the report
// sinks. pass.mjs builds it once; a handler moved out of pass.mjs takes it as its first parameter.
import {
  LEDGER_BY_ENV,
  MISSED_PREFIX,
} from '../queue-ledger.mjs';
import { CAPACITY_FROM } from '../queue-writer.mjs';
import { cutText } from '../cut-text.mjs';
import { causedReport } from './causes.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The report line of a queue write that was refused.
export function refusedLine(args, refused, why) {
  const change = args.slice(args[0] === 'set-batch' ? 1 : 2).join(' ');
  return `${args[0] === 'set-batch' ? 'batch' : args[1]}: queue write refused, ${refused} — ${args[0]} ${change.length > 200 ? `${cutText(change, 200)}…` : change} — ${String(why).split('\n').pop()}`;
}

// Records `why` ticket `key` was turned back this pass, which the why-idle line gives as its reason
// (pass/report.mjs whyIdle).
export function turnBack(ctx, key, why) { (ctx.turnedBack ??= {})[key] = why; }

// A start whose queue write `args` was refused with `why`, so `what`: reported as a failure, and as the
// ticket's reason for not starting.   -> false, for the caller to return
export function startNotRecorded(ctx, args, what, why) {
  ctx.report.failed.push(refusedLine(args, `not recorded, so ${what}`, why));
  turnBack(ctx, args[1], `its queue write was refused, so ${what}: ${String(why).split('\n').pop()}`);
  return false;
}

// What queue write `args` would have recorded that takes its ticket out of waiting (a park, a drop, or a
// set to another state), else null: a refused write of any other field leaves nothing to explain.
function leavesWaiting([cmd, , ...rest]) {
  if (cmd === 'park' || cmd === 'drop') return cmd;
  const state = cmd === 'set' ? rest.findLast((p) => p.startsWith('state=')) : null;
  return state && !CAPACITY_FROM.includes(state.slice('state='.length)) ? state : null;
}

// One queue.mjs command from release `bin` as its own process, the ticket ledger naming the pass as its
// writer: -> spawnSync's result. `more()` is what each run adds to its environment (child-reads.mjs childEnv).
export const queueCommand = (bin, more = () => ({})) => (args) => spawnSync('node', [join(bin, 'queue.mjs'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...more(), [LEDGER_BY_ENV]: 'pass' } });

// The context. `writer()` is the pass's queue writer (queue-writer.mjs: apply, view, flush), read at
// each write, as the pass opens it only once record mode has restored the queue. `run(args)` runs a
// queue command the writer does not apply (queueCommand). `flushLines(r)` is the report lines of one
// flush. `Q` is the queue as the phases begin and `fresh` as the spawn phase begins: each is read the
// first time it is asked for.
export function passCtx({ env = process.env, state, writer, run, flushLines }) {
  // The pass's report lists. `waiting` is WAITING ON YOU, the person's; `waits` is what waits on a slot or
  // the next pass, nobody's. A line reaches either only through `report.say(cause, line)` (pass/causes.mjs).
  const report = causedReport({ advanced: [], parked: [], done: [], failed: [], spawned: [], waiting: [], waits: [], quiet: [], stalled: [], personStalls: [], outOfScope: [], paused: [], unrecognised: [], putOff: [], clears: [], inputs: [], recovered: [] });
  const notes = [];
  const turnedBack = {};
  // A refused write that leaves its ticket waiting is that ticket's reason (turnBack).
  const stillWaits = (args, why) => {
    const what = leavesWaiting(args);
    if (what) turnBack({ turnedBack }, args[1], `its queue write was refused, so its ${what} was not recorded: ${String(why).split('\n').pop()}`);
  };
  const queue = () => writer().view();
  // Writes every change applied since the last write, in one locked write. A change another writer
  // made to the same field since is kept, and the report names the ticket and field; when the lock is
  // not taken in time, nothing is written and the report names each change.
  const flushQueue = () => {
    const r = writer().flush();
    report.failed.push(...flushLines(r));
    if (!r.ok) for (const args of r.lost) stillWaits(args, r.why);
    return r;
  };
  // Writes the changes now, ahead of the pass's last write, only where one takes a ticket of `keys` out of
  // waiting: refused, that ticket still waits, which the why-idle line must read.   -> its report lines
  const flushLeaving = (keys) => {
    if (!writer().unwritten().some((args) => leavesWaiting(args) && keys.includes(args[1]))) return [];
    const said = report.failed.length;
    flushQueue();
    return report.failed.slice(said);
  };
  // A command the writer does not apply in memory runs as queue.mjs, after the changes before it are
  // written, so it reads them. A missed ledger append the command reports goes in the report, as a
  // flush's does.
  const qRun = (args) => {
    flushQueue();
    const r = run(args);
    if (r.status !== 0) return { ok: false, code: r.status ?? null, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || String(r.error?.message ?? 'queue.mjs did not run') };
    report.failed.push(...String(r.stderr ?? '').split('\n').filter((l) => l.startsWith(MISSED_PREFIX)));
    return { ok: true, out: r.stdout.trim() };
  };
  // One queue command, in the pass's write where the writer applies it, else as queue.mjs, without
  // reporting a refusal: -> { ok, out }, out being the refusal when not ok.
  const qTry = (args) => {
    const a = writer().apply(args);
    const r = a.direct ? qRun(args) : a.ok ? a : { ok: false, out: a.why };
    if (!r.ok) stillWaits(args, r.out);
    return r;
  };
  // A queue write that is refused (the queue locked past its wait, a bad value) goes in the report as
  // a failure naming the ticket and the change: the pass carries on as if it had been made, so silence
  // would hide a ticket whose recorded state is now wrong. Returns '' when refused.
  const qWrite = (args, refused = 'not recorded') => {
    const r = qTry(args);
    if (r.ok) return r.out;
    report.failed.push(refusedLine(args, refused, r.out));
    return '';
  };
  const q = (...args) => qWrite(args);
  const triageRec = (key) => { try { return JSON.parse(readFileSync(join(state, 'triage', `${key}.json`), 'utf8')); } catch { return null; } };
  let Q, fresh;
  // `loginChecks` is each Claude login's sign-in check and `noLoginWhy` the stall said for the repo's, each made once a
  // pass by pass/start-login.mjs, and `loginHeld` that stall again where the person set it on purpose (a
  // login set off, a subscription waiting at its usage limit), else null. `subscriptionHolds` is the limit
  // of each such subscription with its reading (pass/hold-reading.mjs), in the order met, and `slowStartWait`
  // whether the wait is for a Codex login held after slow starts (codex-holds.mjs). `pinStays` is why waiting
  // work of a repo pinned to Token Pass is not moved (pass/limit-chain-run.mjs chainAfter). `loginRefused` is the tickets the
  // spawn loop stopped at the login step this pass, for `noLoginWhy`, and `heldKeys` those a start waited on
  // `loginHeld` for (`heldBy`). `loginHeldRec()` is the pass record's `login_held`: that hold and the tickets
  // it refused a new session, else null, which the promised-flow checks read as the cause of a spawn not
  // started (promises.mjs spawnHeld). A ticket the login step stopped counts only while the stall said is
  // that hold: an accident said first leaves its tickets out. `cloudAttempts` is the cloud slots the spawn loop has taken and
  // `cloudSpawned` the cloud sessions started this pass, and `cloudModeRefused` why a start the CLI
  // refused the Auto permission mode on failed this pass (pass/start-cloud.mjs), or null. `uploadedThisPass` is
  // the tickets whose screenshots this pass has put to the upload queue or recorded, `pumpedThisPass` the
  // jobs the queue's pump has tried, `uploadStop` why its last pump stopped, `uploadFaults` why
  // the queue did not run, take a job or give its results, and `selfTested` whether the uploader's self-test has run
  // (pass/liveness.mjs). `nudgeWindow` is the idle cloud nudge's window,
  // read the first time it is needed (pass/cloud-advance.mjs).
  return {
    state, dry: !!env.AUTOPILOT_DRY_RUN, report, notes, queue, flushQueue, flushLeaving, qRun, qTry, qWrite, q, triageRec,
    loginChecks: null, noLoginWhy: null, loginHeld: null, subscriptionHolds: [], slowStartWait: false, pinStays: null, loginRefused: [], heldKeys: [], limitStop: null, turnedBack, cloudAttempts: 0, cloudSpawned: 0, cloudModeRefused: null,
    uploadedThisPass: new Set(), pumpedThisPass: new Set(), uploadStop: null, uploadFaults: [], selfTested: false, nudgeWindow: null,
    get Q() { return (Q ??= queue()); },
    get fresh() { return (fresh ??= queue()); },
    loginHeldRec() {
      if (!this.loginHeld) return null;
      const stopped = this.noLoginWhy === this.loginHeld ? this.loginRefused : [];
      return { why: this.loginHeld, tickets: [...new Set([...stopped, ...this.heldKeys])] };
    },
    // The why-idle line's `login` (pass/report.mjs whyIdle): why the repo had no login to start on, the
    // tickets that stopped, and whether a start refused at a usage limit ended the spawn loop
    // (`limitStop`, that start's ticket, which pass.mjs sets there); null where the repo had one.
    idleLogin() {
      if (!this.noLoginWhy) return null;
      const keys = this.noLoginWhy === this.loginHeld ? this.loginHeldRec().tickets : this.loginRefused;
      return { why: this.noLoginWhy, keys, stopped: !!this.limitStop };
    },
    // A start that waits for `why` (limitPreflight's wait, a resume's subscription limit) counts the
    // ticket among those the login hold refused, where `why` is that hold; any other wait is not one.
    heldBy(key, why) { if (why && why === this.loginHeld) this.heldKeys.push(key); },
  };
}
