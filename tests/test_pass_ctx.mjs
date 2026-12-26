// suite: pass context: the set-up state, queue writers, snapshots and report sinks every handler reads
// layer: L1
import {
  passCtx,
  queueCommand,
  refusedLine,
  startNotRecorded,
  turnBack,
} from '../desk/bin/pass/ctx.mjs';
import { queueWriter } from '../desk/bin/queue-writer.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

// AC1: a fixture state directory and queue, with AUTOPILOT_DRY_RUN set, as pass.mjs builds the context.
{
  const state = scratch('pass-ctx-');
  const file = join(state, 'queue.json');
  writeFileSync(file, `${j({ batch: 'b', tickets: { 'ABC-1': { key: 'ABC-1', state: 'queued' } } })}\n`);
  mkdirSync(join(state, 'triage'));
  writeFileSync(join(state, 'triage', 'ABC-1.json'), j({ lane: 'A', renders: false }));
  const QW = queueWriter(file);
  const ctx = passCtx({ env: { AUTOPILOT_DRY_RUN: '1' }, state, writer: () => QW, run: queueCommand('/nowhere'), flushLines: () => [] });
  t('AC1 the context carries the state directory', ctx.state, state);
  t('AC1 and the dry-run flag, set', ctx.dry, true);
  t('AC1 the flag is unset with AUTOPILOT_DRY_RUN unset', passCtx({ env: {}, state, writer: () => QW, run: () => null, flushLines: () => [] }).dry, false);
  t('AC1 it carries every queue writer', ['q', 'qRun', 'qTry', 'qWrite', 'flushQueue', 'queue'].every((k) => typeof ctx[k] === 'function'), true);
  t('AC1 the phases\' snapshot is the queue as the writer views it', j(ctx.Q), j(QW.view()));
  t('AC1 and is read once', ctx.Q, ctx.Q);
  ctx.q('set', 'ABC-1', 'state=running');
  t('AC1 the spawn snapshot is the queue as the spawn phase begins, after the phases\' writes', ctx.fresh.tickets['ABC-1'].state, 'running');
  t('AC1 while the phases\' snapshot keeps the queue they began with', ctx.Q.tickets['ABC-1'].state, 'queued');
  t('AC1 the triage record reader reads the state directory', j(ctx.triageRec('ABC-1')), j({ lane: 'A', renders: false }));
  t('AC1 and reads a ticket with no record as null', ctx.triageRec('ABC-2'), null);
  // DS-1192: the report also carries `say`, and the causes said through it (pass/causes.mjs causedReport).
  const { say, ...lists } = ctx.report;
  t('AC1 the report sinks are the pass\'s report lists', Object.keys(lists).join(' '), 'advanced parked done failed spawned waiting waits quiet stalled personStalls outOfScope paused unrecognised putOff clears inputs recovered causes unknownCauses');
  t('AC1 each empty', Object.values(lists).every((l) => Array.isArray(l) && l.length === 0), true);
  t('DS-1192 a waiting line is said through the report\'s say', typeof say, 'function');
  t('AC1 and its batch notes, empty', j(ctx.notes), '[]');
}

// A writer that records what it is given and touches no file.
const fakeWriter = ({ direct = false, refuse = null } = {}) => {
  const applied = [], flushed = [];
  return {
    applied, flushed,
    apply: (args) => { applied.push(args); return direct ? { direct: true } : refuse ? { ok: false, why: refuse } : { ok: true, out: '' }; },
    view: () => ({ tickets: {}, applied: applied.length }),
    flush: () => { flushed.push(applied.length); return { ok: true, conflicts: [] }; },
  };
};

// AC2: a queue write through the context lands in a fake writer, and no queue file is written.
{
  const state = scratch('pass-ctx-');
  const W = fakeWriter();
  const ran = [];
  const ctx = passCtx({ env: {}, state, writer: () => W, run: (args) => { ran.push(args); return { status: 0, stdout: '', stderr: '' }; }, flushLines: () => [] });
  ctx.q('set', 'ABC-1', 'state=parked');
  ctx.qWrite(['set-batch', 'gate=null']);
  t('AC2 each write lands in the fake writer, in order', j(W.applied), j([['set', 'ABC-1', 'state=parked'], ['set-batch', 'gate=null']]));
  t('AC2 no queue.mjs command was run for them', ran.length, 0);
  t('AC2 no queue file was written', (() => { try { readFileSync(join(state, 'queue.json')); return true; } catch { return false; } })(), false);
  t('AC2 and no failure was reported', ctx.report.failed.length, 0);

  // A write the writer cannot apply runs as a command, after the writes before it are flushed.
  const D = fakeWriter({ direct: true });
  const cmds = [];
  const dctx = passCtx({ env: {}, state, writer: () => D, run: (args) => { cmds.push([args, D.flushed.length]); return { status: 0, stdout: 'done\n', stderr: 'ledger: 1 missed append for ABC-1\nnoise' }; }, flushLines: () => ['a flush line'] });
  t('AC2 a direct write runs as a command and returns what it printed', dctx.q('park', 'ABC-1', 'why'), 'done');
  t('AC2 after a flush of the writer', j(cmds), j([[['park', 'ABC-1', 'why'], 1]]));
  t('AC2 the flush\'s lines and the command\'s missed append are reported', j(dctx.report.failed), j(['a flush line', 'ledger: 1 missed append for ABC-1']));

  // A refused write is reported, and the pass carries on.
  const R = fakeWriter({ refuse: 'the queue is locked' });
  const rctx = passCtx({ env: {}, state, writer: () => R, run: () => null, flushLines: () => [] });
  t('AC2 a refused write returns nothing', rctx.q('set', 'ABC-1', 'state=done'), '');
  t('AC2 and its line names the ticket and the change', j(rctx.report.failed), j([refusedLine(['set', 'ABC-1', 'state=done'], 'not recorded', 'the queue is locked')]));
  t('AC2 qTry reports no refusal', j([rctx.qTry(['set', 'ABC-1', 'x=1']), rctx.report.failed.length]), j([{ ok: false, out: 'the queue is locked' }, 1]));
}

// AC3: report lines a handler appends through the context appear in its report, in order.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  const handler = (c, key) => { c.report.advanced.push(`${key}: advanced`); c.report.waiting.push(`${key}: waits on you`); c.notes.push(`${key}: a note`); };
  handler(ctx, 'ABC-1');
  handler(ctx, 'ABC-2');
  t('AC3 the report lines appear, in order', j(ctx.report.advanced), j(['ABC-1: advanced', 'ABC-2: advanced']));
  t('AC3 in the list each was appended to', j(ctx.report.waiting), j(['ABC-1: waits on you', 'ABC-2: waits on you']));
  t('AC3 and the notes in the context\'s notes', j(ctx.notes), j(['ABC-1: a note', 'ABC-2: a note']));
}

// DS-1751: the pass record's `login_held` is a login hold set on purpose and the tickets the spawn loop
// stopped at the login step, each once; with no hold set on purpose (none, or signed out) it is null.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  ctx.loginRefused.push('ABC-1');
  t('DS-1751 AC3 a pass with no login hold set on purpose records none', ctx.loginHeldRec(), null);
  ctx.loginRefused.push('ABC-2', 'ABC-1');
  ctx.noLoginWhy = 'o/r: work is off';
  ctx.loginHeld = 'o/r: work is off';
  t('DS-1751 AC1 one set on purpose records its words and each ticket it refused, once', j(ctx.loginHeldRec()), j({ why: 'o/r: work is off', tickets: ['ABC-1', 'ABC-2'] }));
}
// A hold set on purpose elsewhere (a Go resume at its limit) while the login step stopped tickets for an
// accident (signed out): those tickets are the accident's, so `login_held` leaves them out.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  ctx.noLoginWhy = 'o/r: signed out of work';
  ctx.loginRefused.push('ABC-9');
  ctx.loginHeld = 'o/r: new work waits for #1 Go Plus, which is at its monthly limit';
  ctx.heldBy('ABC-5', ctx.loginHeld);
  t('DS-1751 AC3 a ticket an accidental no-login stopped is not among those the hold refused', j(ctx.loginHeldRec()), j({ why: ctx.loginHeld, tickets: ['ABC-5'] }));
}
// A start that waits (a preflight refused at a subscription's limit, a resume at its Go limit) counts its
// ticket only where it waits for that hold: a Claude login's own usage limit, or no hold, records nothing.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  ctx.heldBy('ABC-1', 'o/r: new work waits for #2 OpenCode Go, which is at its limit');
  t('DS-1751 AC3 a wait with no hold set on purpose records nothing', j([ctx.heldKeys, ctx.loginHeldRec()]), j([[], null]));
  ctx.loginHeld = 'o/r: new work waits for #2 OpenCode Go, which is at its limit';
  ctx.heldBy('ABC-2', ctx.loginHeld);
  ctx.heldBy('ABC-3', 'its preflight was refused at the usage limit on login work');
  ctx.heldBy('ABC-4', null);
  t('DS-1751 AC1 a start waiting for the hold set on purpose is among the tickets it refused, and only that one', j(ctx.loginHeldRec()), j({ why: ctx.loginHeld, tickets: ['ABC-2'] }));
}
// DS-1855: what the why-idle line reads of the login step.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  ctx.loginHeld = 'o/r: resumes wait for #4 Go, which is at its limit';
  ctx.heldBy('ABC-1', ctx.loginHeld);
  t('DS-1855 AC3 a pass with a login to start on gives the why-idle line no login reason', ctx.idleLogin(), null);
  ctx.noLoginWhy = 'o/r: signed out of work';
  ctx.loginRefused.push('ABC-2');
  t('DS-1855 AC3 an accidental no-login names the tickets it stopped, not those waiting for the hold', j(ctx.idleLogin()), j({ why: 'o/r: signed out of work', keys: ['ABC-2'], stopped: false }));
  ctx.noLoginWhy = ctx.loginHeld;
  ctx.limitStop = 'ABC-1';
  t('DS-1855 AC3 a start refused at a vendor\'s limit names that hold, each ticket it stopped, and that the loop ended there', j(ctx.idleLogin()), j({ why: ctx.loginHeld, keys: ['ABC-2', 'ABC-1'], stopped: true }));
}

// A start turned back keeps its ticket's reason, which the why-idle line gives.
{
  const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => fakeWriter(), run: () => null, flushLines: () => [] });
  const args = ['set', 'ABC-1', 'state=running'];
  t('DS-1965 AC5 a start whose queue write was refused is reported, and is not to go on',
    j([startNotRecorded(ctx, args, 'no worker was started', 'x\nthe queue is locked'), ctx.report.failed]), j([false, [refusedLine(args, 'not recorded, so no worker was started', 'the queue is locked')]]));
  t('DS-1965 AC5 and the refused write is its reason', j(ctx.turnedBack), j({ 'ABC-1': 'its queue write was refused, so no worker was started: the queue is locked' }));
  turnBack(ctx, 'ABC-2', 'why');
  t('DS-1965 each ticket keeps its own reason', j(Object.keys(ctx.turnedBack)), j(['ABC-1', 'ABC-2']));
}
// A park, drop or finish the queue refused leaves its ticket waiting, so the refusal is its reason. A
// refused write of any other field, or one back to waiting, gives none.
{
  const reasons = (writer, act, run = () => null) => {
    const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => writer, run, flushLines: () => [] });
    act(ctx);
    return j(ctx.turnedBack);
  };
  const why = 'the queue is locked';
  const lost = [['park', 'ABC-1', '--act', 'requeue', 'why'], ['set', 'ABC-2', 'state=done', 'park=null'], ['set', 'ABC-3', 'stage=2/9'], ['set', 'ABC-4', 'state=triaged'], ['set-batch', 'gate=null'], ['front', 'ABC-5']];
  t('DS-1965 AC5 a park or finish lost at a flush is its ticket\'s reason, and no other lost write is',
    reasons({ ...fakeWriter(), flush: () => ({ ok: false, why, lost }) }, (c) => c.flushQueue()),
    j({ 'ABC-1': `its queue write was refused, so its park was not recorded: ${why}`, 'ABC-2': `its queue write was refused, so its state=done was not recorded: ${why}` }));
  t('DS-1965 AC5 a drop queue.mjs refused is its ticket\'s reason',
    reasons(fakeWriter({ direct: true }), (c) => c.q('drop', 'ABC-1'), () => ({ status: 1, stdout: '', stderr: `x\n${why}` })),
    j({ 'ABC-1': `its queue write was refused, so its drop was not recorded: ${why}` }));
  t('DS-1965 AC5 a state=done the writer refused is its ticket\'s reason', reasons(fakeWriter({ refuse: why }), (c) => c.q('set', 'ABC-1', 'state=done')),
    j({ 'ABC-1': `its queue write was refused, so its state=done was not recorded: ${why}` }));
  t('DS-1965 AC5 a refused write of another field is none', reasons(fakeWriter({ refuse: why }), (c) => c.q('set', 'ABC-1', 'stage=2/9')), '{}');
  // The end-of-pass write made early, only for a waiting ticket's own change out of waiting.
  const early = (unwritten) => {
    let flushes = 0;
    const W = { ...fakeWriter(), unwritten: () => unwritten, flush: () => { flushes++; return { ok: false, why, lost: unwritten }; } };
    const ctx = passCtx({ env: {}, state: '/nowhere', writer: () => W, run: () => null, flushLines: (r) => r.lost.map((a) => `lost ${a[1]}`) });
    ctx.report.failed.push('an earlier line');
    return j([ctx.flushLeaving(['ABC-1']), flushes]);
  };
  t('DS-1965 AC5 a waiting ticket\'s unwritten park is written early, and its refusal returned to be said', early([['park', 'ABC-1', 'why']]), j([['lost ABC-1'], 1]));
  t('DS-1965 AC5 any other unwritten change waits for the pass\'s last write', early([['set', 'ABC-1', 'stage=2/9'], ['park', 'ABC-2', 'why'], ['set-batch', 'gate=null']]), j([[], 0]));
  t('DS-1965 AC5 nor is a write that was made', reasons(fakeWriter(), (c) => { c.q('park', 'ABC-1', 'why'); c.flushQueue(); }), '{}');
}

console.log(fails ? `\n${fails} failure(s)` : '\nall passed');
process.exit(fails ? 1 : 0);
