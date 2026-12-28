// The queued tickets, new ones included, whose next session waits for their Token Pass subscription, asked
// for once a pass, before any ticket becomes a candidate. Such a ticket takes no start, extra slot, lock
// room, file place or memory share: it is left out of the candidates while the subscription refuses it, with
// the reason in the report, and is one again on the first pass it takes a start, whatever reset its row records.
import { isEndpointModel } from '../bench-gate.mjs';
import { repoSlug } from '../desk-env.mjs';
import { VERCEL_TOKEN_PASS, servesModel } from '../endpoint-subscriptions.mjs';
import { creditKind, creditType } from '../usage-limit.mjs';
import { endpointResumeWhy } from '../worker-endpoint.mjs';
import { safeWorkerModel } from '../worker-model.mjs';
import { pinnedToTokenPass, recordedVendor, startedOn } from '../worker-policy.mjs';
import { turnBack } from './ctx.mjs';
import { offPinSub, startDecides } from './limit-chain-run.mjs';
import {
  creditBack,
  creditMark,
  readyToStart,
  runsInCloud,
  startsInCloud,
  toHandoff,
  toResume,
  waitsForCredit,
} from './shared.mjs';
import { shippedDone } from './spawn-loop.mjs';
import { goResumeHeld, repoLogin } from './start-login.mjs';

const TP = VERCEL_TOKEN_PASS.kind;
const fixing = (t) => !!(t.fix && !t.fix.finished);
const gateKey = (t, model) => `${t.login?.go?.key_file ?? ''}|${model}`;

// Whether the endpoint ticket `t`'s session runs on takes its resume on `model` now, asked once a pass for
// each key and model creditWaits asked for.   -> { why, check }: why null where it does
export async function resumeGate(ctx, t, model) {
  const asked = ctx.resumeGates?.get(gateKey(t, model));
  if (asked) return asked;
  let check = null;
  const why = await endpointResumeWhy(model, { keyFile: t.login?.go?.key_file ?? null, onCheck: (c) => { check = c; } });
  return { why, check };
}

// The repo's Token Pass pin, where it refuses a start now, or null.
const refusing = (ctx) => (pinnedToTokenPass(ctx.repoSub) && ctx.repoGo?.why ? ctx.repoGo : null);
// Whether new work of this repo waits for the pin, with nowhere to move (`moved`, chainAfter's), so a ticket
// admitted into a free slot would only wait there too.
export const newWorkWaits = (ctx, moved) => !!refusing(ctx) && !moved;
const spentMark = (gate) => creditMark(creditType(TP), gate.resetsAt ?? null);
const sameMark = (t, mark) => JSON.stringify(t.usage_paused ?? null) === JSON.stringify(mark);
// On `t` as well as its row: the rest of the pass reads this same ticket (shared.mjs startsSoonOf).
const setMark = (ctx, t, mark) => {
  if (sameMark(t, mark)) return;
  ctx.q('set', t.key, `usage_paused=${JSON.stringify(mark)}`);
  t.usage_paused = mark;
};

// Before the candidates are read. `pin` is limit-chain-run.mjs pinBefore's, `moved` chainAfter's, `worktrees`
// the folder that holds each ticket's. A ticket waits where its next session would run on the pin, by the
// rules the spawn loop picks its subscription by (offPinSub), so one another provider takes never does. Sets
// ctx.resumeGates, which a resume reads rather than ask again, and ctx.handoffWaits(t), whether another
// batch's handed-off ticket waits for the same pin.
//   -> Map: ticket key -> { why, check, limited: at the credit limit, not a refused key, resetsAt, resume }
export async function creditWaits(ctx, pin, moved, tickets, worktrees) {
  const waits = new Map();
  ctx.resumeGates = new Map();
  const refused = refusing(ctx);
  ctx.handoffWaits = (t) => !!refused && !toResume(t) && !runsInCloud(t) && (toHandoff(t) || fixing(t)) && !recordedVendor(t, ctx.repoSub) && !startedOn(t, ctx.repoSub, ctx.subs);
  for (const t of tickets) {
    if (!readyToStart(t)) continue;
    const model = toResume(t) ? safeWorkerModel(t.model) : null;
    let asked = null;
    if (model && t.login?.go && isEndpointModel(model) && servesModel(TP, model)) {
      // eslint-disable-next-line no-await-in-loop
      asked = await resumeGate(ctx, t, model);
      ctx.resumeGates.set(gateKey(t, model), asked);
      const limited = asked.check?.state === 'limit';
      if (asked.why) { waits.set(t.key, { ...asked, limited, resetsAt: limited ? asked.check.resetsAt ?? null : null, resume: true }); continue; }
    } else if (refused && !toResume(t) && (!runsInCloud(t) || startsInCloud(t)) && offPinSub(ctx, pin, moved, t, worktrees) == null) {
      const limited = refused.kind === 'limit';
      waits.set(t.key, { why: refused.why, check: null, limited, resetsAt: limited ? refused.resetsAt ?? null : null, resume: false });
      continue;
    }
    // One that can start claims its slot again. A resume keeps its limit's name, which its start says, and one
    // on another provider its known reset, which nothing here asked about. The mark `pinRefused` left stands on
    // one only its start can tell from the pin's new work: a loop that stops before it would leave it claiming.
    if (toResume(t)) { if (waitsForCredit(t) && (asked || t.usage_paused.resets_at == null)) setMark(ctx, t, creditBack(t.usage_paused)); }
    else if (creditKind(t.usage_paused?.type) && !(refused && startDecides(ctx, pin, moved, t, worktrees))) setMark(ctx, t, null);
  }
  return waits;
}

// The spawn loop's ticket `t`, refused by the pin after it was a candidate: marked as creditWait marks one.
export function pinRefused(ctx, t) {
  const gate = refusing(ctx);
  if (gate?.kind === 'limit') setMark(ctx, t, spentMark(gate));
}

// One waiting ticket's turn, ahead of the spawn loop: a fix try its PR no longer needs is ended and work
// shipped outside its worker is recorded done, as for a candidate, and otherwise it waits.
//   { t, rerun } as decideSpawn's snapshot; actions fix-try-stale, shipped and record-done as its own, and
//   credit-wait {key}: say why it waits
export function* decideCreditWait({ t, rerun }) {
  const key = t.key;
  if (yield { type: 'fix-try-stale', key }) return;
  const shipped = rerun ? null : yield { type: 'shipped', key };
  yield shipped ? shippedDone(key, shipped) : { type: 'credit-wait', key };
}

// A resume's wait on its endpoint, said. A session at its subscription's own limit waits for a hold set on
// purpose (start-login.mjs subscriptionWait), so the pass records it as one; a refused key or allowance
// read is not one.
export function sayResumeWait(ctx, t, model, { why, check }) {
  const go = t.login?.go ?? null;
  const full = go ? goResumeHeld(ctx, go, check) : null;
  if (full) ctx.heldBy(t.key, (ctx.loginHeld ??= `${repoSlug()}: resumes wait for ${full}`));
  turnBack(ctx, t.key, full ? `the usage limit was met this pass: its session waits for ${full}` : `no login could start a new session: ${go?.label ?? model}, where its session runs, refuses a start: ${why}`);
  ctx.sayWait('rerun', `${t.key}: its session runs on ${go ? `${go.label} (${model})` : model}, whose endpoint refuses a start now: ${why}; it waits to resume on the next pass`);
}

// Ticket `t`'s wait `w` (creditWaits), said, and the used-up credit kept on its row, so no other repo's or
// batch's pass keeps a slot for it meanwhile (shared.mjs waitsForCredit).   -> why it waits
export function creditWait(ctx, t, w) {
  if (w.limited) setMark(ctx, t, spentMark(w));
  if (w.resume) sayResumeWait(ctx, t, safeWorkerModel(t.model), w);
  else if (!repoLogin(ctx)) ctx.loginRefused.push(t.key);
  return `its ${VERCEL_TOKEN_PASS.label} subscription refuses a start now: ${w.why}`;
}
// The wait's row in the pass's decision record (pass-decisions.mjs): held at the credit limit, or, with the
// key or its config §3 row refused, until a person puts that right.
export const heldRow = (w) => ({ verdict: 'held', reason: w.limited ? 'usage' : 'no-login' });
