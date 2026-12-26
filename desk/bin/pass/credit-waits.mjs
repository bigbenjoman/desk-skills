// The queued tickets whose next session waits for their Token Pass subscription, asked for once a pass,
// before any ticket becomes a candidate. Such a ticket takes no start, extra slot, lock room, file place
// or memory share: it is left out of the candidates while the subscription refuses it, with the reason in
// the report, and is one again on the first pass it takes a start, whatever reset its row records.
import { isEndpointModel } from '../bench-gate.mjs';
import { repoSlug } from '../desk-env.mjs';
import { VERCEL_TOKEN_PASS, servesModel } from '../endpoint-subscriptions.mjs';
import { resumedStage } from '../handoff.mjs';
import { creditKind, creditType } from '../usage-limit.mjs';
import { endpointResumeWhy } from '../worker-endpoint.mjs';
import { safeWorkerModel } from '../worker-model.mjs';
import { pinnedToTokenPass, recordedVendor } from '../worker-policy.mjs';
import { recordedGate } from './limit-chain-run.mjs';
import { readyToStart, runsInCloud, toHandoff, toResume } from './shared.mjs';
import { shippedDone } from './spawn-loop.mjs';
import { goResumeHeld, repoLogin } from './start-login.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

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

// The repo's Token Pass pin, where it refuses a start now and ticket `t`'s next session is a later one of
// its own (a handoff, a fix try, a round resumed at a later stage), or null.  `elsewhere`: whether that
// session runs on another provider.
function pinRefuses(ctx, t, elsewhere, later) {
  const gate = pinnedToTokenPass(ctx.repoSub) && ctx.repoGo?.why ? ctx.repoGo : null;
  return gate && !toResume(t) && !runsInCloud(t) && !elsewhere && (toHandoff(t) || fixing(t) || later) ? gate : null;
}

// Before the candidates are read. `pin` is limit-chain-run.mjs pinBefore's, `worktrees` the folder that
// holds each ticket's. Sets ctx.resumeGates, which a resume reads rather than ask again, and
// ctx.handoffWaits(t), whether another batch's handed-off ticket waits for the same pin.
//   -> Map: ticket key -> { why, check, limited: at the credit limit, not a refused key, resetsAt, resume }
export async function creditWaits(ctx, pin, tickets, worktrees) {
  const waits = new Map();
  ctx.resumeGates = new Map();
  ctx.handoffWaits = (t) => !!pinRefuses(ctx, t, recordedVendor(t, ctx.repoSub), false);
  for (const t of tickets) {
    if (!readyToStart(t)) continue;
    const model = toResume(t) ? safeWorkerModel(t.model) : null;
    if (model && t.login?.go && isEndpointModel(model) && servesModel(TP, model)) {
      // eslint-disable-next-line no-await-in-loop
      const asked = await resumeGate(ctx, t, model);
      ctx.resumeGates.set(gateKey(t, model), asked);
      const limited = asked.check?.state === 'limit';
      if (asked.why) waits.set(t.key, { ...asked, limited, resetsAt: limited ? asked.check.resetsAt ?? null : null, resume: true });
      continue;
    }
    const later = existsSync(join(worktrees, t.key)) && resumedStage(t) != null;
    const gate = pinRefuses(ctx, t, recordedGate(ctx, pin, t), later);
    const limited = gate?.kind === 'limit';
    if (gate) waits.set(t.key, { why: gate.why, check: null, limited, resetsAt: limited ? gate.resetsAt ?? null : null, resume: false });
    else if (creditKind(t.usage_paused?.type) && !toResume(t)) ctx.q('set', t.key, 'usage_paused=null');
  }
  return waits;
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
  ctx.sayWait('rerun', `${t.key}: its session runs on ${go ? `${go.label} (${model})` : model}, whose endpoint refuses a start now: ${why}; it waits to resume on the next pass`);
}

// Ticket `t`'s wait `w` (creditWaits), said, and the credit's reset kept on its row, so no other repo's or
// batch's pass keeps a slot for it until then (shared.mjs waitsForCredit).   -> why it waits
export function creditWait(ctx, t, w) {
  if (w.resetsAt != null) {
    const paused = JSON.stringify({ type: creditType(TP), resets_at: w.resetsAt });
    if (JSON.stringify(t.usage_paused ?? null) !== paused) ctx.q('set', t.key, `usage_paused=${paused}`);
  }
  if (w.resume) sayResumeWait(ctx, t, safeWorkerModel(t.model), w);
  else if (!repoLogin(ctx)) ctx.loginRefused.push(t.key);
  return `its ${VERCEL_TOKEN_PASS.label} subscription refuses a start now: ${w.why}`;
}
// The wait's row in the pass's decision record (pass-decisions.mjs): held at the credit limit, or, with the
// key or its config §3 row refused, until a person puts that right.
export const heldRow = (w) => ({ verdict: 'held', reason: w.limited ? 'usage' : 'no-login' });
