// The review and fix tries the unblock pass (unblock-pass.mjs) spends on a repo's open PRs, those that hold
// the most tickets first. Two sorts:
//   review  a PR out of review tries (fix-tries.mjs outOfReviewTries, or an epic PR's promotion.review_stuck)
//           that REVIEW_HOLDS or more tickets wait behind gets one fresh review, once per head
//   base    a red PR whose head lacks a commit of its base gets a sync try that merges it in, once per base
//           commit. Not one held for a red base (base_red): merging that in brings the red with it
// Neither starts a process. A ticket's try is written on it and requeued, as one the person sends is, and an
// epic PR's is granted on its record, so the next pass starts it in a worker slot like any other work.
//
//   tierTwo({ slug, view, past, now, cap })  -> { todo, stops, capped }, writing nothing. `view` is the repo's
//              map, `past` the ledger's lines, and `cap` (dailyTries) the tries the repo gets in a UTC day: at
//              0 there are none
//     todo     the tries to send, as unblock-acts.mjs takeActs takes them, at most what the day has left. Each
//              ends `sent`, or `failed` with why
//     stops    [{ write, entry }], where desk stops trying a PR, or no longer does (`entry` null). After
//              STOP_AFTER tries in a row with no change in what the PR frees it gets no more, and needs-you
//              says what was tried (needs-you-unblock.mjs), until what it frees changes or it is stuck no longer
//     capped   the ledger's line where tries are due and the day has none left, else null
import { EXIT, epicBatch, prStatusOf, readQueue, routedOpen } from './batch-state.mjs';
import { prBaseLag } from './base-sync.mjs';
import * as E from './desk-env.mjs';
import { heldDraft, queueRun } from './desk-q-model.mjs';
import { fixClass } from './failure-class.mjs';
import { formatSyncFix, freshReviewFix, outOfReviewTries, parseOperatorChecks, prInConflict, withFinish, workerChecks } from './fix-tries.mjs';
import { evaluateGate, parseStateChecks, stateFailing } from './gate.mjs';
import { entry, heldAsPass, print } from './unblock-acts.mjs';
import { lineKey, utcDay } from './unblock-ledger.mjs';
import { loadBatches } from './wait-graph.mjs';

export const REVIEW_HOLDS = 3;
export const STOP_AFTER = 2;

// Config §3b "Unblock pass: tries a day": a whole number, and 0 where it is unset or anything else.
export const TRIES_ROW = 'unblock-daily-tries';
export const dailyTries = (raw) => { const s = String(raw ?? '').trim(); return /^\d+$/.test(s) ? Number(s) : 0; };
const sentToday = (past, now) => past.filter((e) => e.result === 'sent' && utcDay(e.at) === utcDay(now)).length;

const short = (sha) => String(sha).slice(0, 9); // cut-ok: a commit
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- what each PR is stuck on --------------------------------------------------------------------

// The red checks of ticket `t`'s PR that its base could clear: those a worker fixes (fix-tries.mjs
// workerChecks), none of a §4 State check, which reads the PR and not its code. None while a check still
// runs, in a conflict, or on a hold for a red base. `rows`: checkRows.
function redChecks(b, t, ps, rows) {
  if (prInConflict(ps) || (t.base_red?.head === ps.head && t.base_red.checks?.length)) return [];
  const gate = evaluateGate(ps.checks ?? [], { required: b.gate?.required ?? [], advisory: b.gate?.advisory ?? [] });
  if (gate.pending.length) return [];
  const state = stateFailing(gate.failing, rows.state).map((f) => f.name);
  return workerChecks(gate.failing.filter((f) => !state.includes(f.name)), rows).map((f) => f.name);
}

// What the map says PR `n` holds, less `own`, its own ticket, whose row comes and goes with each try.
function heldBy(view, slug, n, own) {
  const root = view?.roots.find((r) => r.id === `pr:${slug}#${n}`), less = (keys) => (keys ?? []).filter((k) => k !== own);
  const frees = { startable: less(root?.frees.startable), closes: less(root?.frees.closes) };
  return { id: `pr:${slug}#${n}`, root, frees, holds: [...new Set([...frees.startable, ...frees.closes, ...less(root?.frees.later)])] };
}

// Each open PR of batch `b` a try could be for: { b, t, pr, head, base, red, spent, was, stopArgs, ...heldBy }.
// `t` is its ticket, null for the epic PR; `was` its recorded stop, and `stopArgs(json)` the command writing one.
// Left out: a PR a try is on, one put off or put back to draft by the person, and one whose review gaps are
// someone's to settle.
function openPrs(b, { slug, view, rows }) {
  const out = [];
  for (const t of Object.values(b.q?.tickets ?? {})) {
    const ps = prStatusOf(t);
    if (ps?.state !== 'OPEN' || !ps.head || (t.fix && !t.fix.finished) || heldDraft(t) || routedOpen(t) || E.adoptedTicketless(t)) continue;
    const red = redChecks(b, t, ps, rows), spent = !t.adopted && outOfReviewTries(t, ps.head);
    out.push({ b, t, pr: Number(ps.pr), head: ps.head, base: ps.base ?? b.q.base ?? null, red, spent, was: t.unblock_stop ?? null, stopArgs: (v) => ['set', t.key, `unblock_stop=${v}`],...heldBy(view, slug, ps.pr, t.key) });
  }
  const p = b.q?.promotion, st = p?.review_stuck;
  if (epicBatch(b.q) && p?.pr != null && !p.merged_at && !b.q.base_fix?.running && !st?.accepted && !st?.fresh) {
    out.push({ b, t: null, pr: Number(p.pr), head: st?.head ?? null, base: null, red: [], spent: st?.pr === p.pr && !!st.head, was: p.unblock_stop ?? null, stopArgs: (v) => ['set-batch', `promotion.unblock_stop=${v}`],...heldBy(view, slug, p.pr, b.q.epic) });
  }
  return out.filter((c) => !c.root?.dead);
}

// ---- the tries -----------------------------------------------------------------------------------

// One queue.mjs command on batch `b`, run as needs-you runs one: null, or why it was refused.
function queueCmd(b, args) {
  const r = queueRun({ queuePath: b.queue, stateDir: b.stateDir }, args);
  return r.ok || (r.code === EXIT.SHOW_PERSON && !r.err && r.out.trim()) ? null : r.why.split('\n')[0];
}

// Puts `fix` on ticket `t` of batch `b` and requeues it, taking it back where the requeue is refused.
// -> null, or why no try was sent.
function sendTry(b, t, fix, at) {
  const { class: c, class_rule } = fixClass(fix, t);
  const no = queueCmd(b, ['set', t.key, `fix=${JSON.stringify({ ...fix, class: c, class_rule, at })}`]) ?? queueCmd(b, ['requeue', t.key]);
  if (no) { queueCmd(b, ['set', t.key, `fix=${t.fix ? JSON.stringify(t.fix) : 'null'}`]); return `no try was sent: ${no}`; }
  const { try: n, head, kind, what, extra, red, ready, fresh } = fix;
  const made = { try: n, head, kind, what, ...(extra ? { extra } : {}), ...(red ? { red } : {}), ...(ready ? { ready } : {}), ...(fresh ? { fresh } : {}), class: c, at };
  queueCmd(b, ['set', t.key, `fix_tries=${JSON.stringify([...withFinish(t.fix_tries, t.fix), made])}`, 'stuck=null']);
  return null;
}

// Runs `send(q, t, at)` on PR `c`'s queue once no pass holds it, where the PR is still as it was read. `at`
// is the try's own time, which its ledger line keeps as `try_at`.
const whileSame = (c, send) => (es) => heldAsPass(c.b.stateDir, () => {
  const q = readQueue(c.b.queue), t = c.t && q.tickets?.[c.t.key], st = q.promotion?.review_stuck;
  const same = c.t ? prStatusOf(t)?.head === c.head && !(t.fix && !t.fix.finished) : st?.pr === c.pr && st.head === c.head && !st.accepted && !st.fresh && !q.base_fix?.running;
  if (!same) return [];
  const at = new Date().toISOString(), no = send(q, t, at);
  return es.map((e) => ({ ...e, result: no ? 'failed' : 'sent', detail: no ?? e.detail, try_at: at }));
});

const nameOf = (c) => `PR #${c.pr} (${c.t?.key ?? c.b.q.epic})`;
// The ledger's line about PR `c`.
const lineOf = (c, more) => entry({ root: c.id, kind: c.t ? 'pr' : 'epic-pr', key: c.t?.key ?? `#${c.pr}`, batch: c.b.batch ?? null, frees: c.frees, since: c.root?.since ?? null, ...more });
const act = (c, { send, ...more }) => ({ entries: [lineOf(c, more)], run: whileSame(c, send) });

// A sync try made at PR `c`'s head once its base's tip was there has had that commit to merge already.
const syncedSince = (c, tipAt) => (c.t.fix_tries ?? []).some((x) => x.kind === 'sync' && !x.withdrawn && !x.refunded && x.head === c.head && Date.parse(x.at) >= tipAt);

function baseTry(c, { repo, lagOf }) {
  if (!c.red.length || !c.base || !repo) return null;
  const lag = lagOf({ repo, base: c.base, pr: c.pr, head: c.head });
  if (lag.result !== 'behind' || syncedSince(c, lag.tip_at)) return null;
  const tip = `${c.base} at ${short(lag.tip)}`, why = `its red checks are ${c.red.join(', ')}, and it lacks ${many(lag.commits, 'commit')} of ${c.base}, up to ${short(lag.tip)}`;
  return act(c, {
    action: `merge ${tip} into ${nameOf(c)}, which is red and behind it`, detail: `a worker sent to merge ${tip} into it`, inputs: print('base', c.pr, lag.tip),
    send: (_, t, at) => sendTry(c.b, t, formatSyncFix(t, { pr: c.pr, head: c.head, base: c.base, why, draft: prStatusOf(t).isDraft === true, red: true, format: false, again: true }).fix, at),
  });
}

function reviewTryOf(c) {
  if (!c.spent || c.holds.length < REVIEW_HOLDS) return null;
  const why = `its review tries are spent and ${many(c.holds.length, 'ticket')} wait behind it`;
  return act(c, {
    action: `review ${nameOf(c)} afresh at its head, as ${why}`, detail: `a fresh review of it at ${short(c.head)}`, inputs: print('review', c.pr, c.head),
    send: (q, t, at) => (c.t ? sendTry(c.b, t, freshReviewFix({ pr: c.pr, head: c.head, ready: prStatusOf(t).isDraft === false, why }), at)
      : queueCmd(c.b, ['set-batch', `promotion.review_stuck=${JSON.stringify({ ...q.promotion.review_stuck, fresh: { at, why } })}`])),
  });
}

// ---- where desk stops ----------------------------------------------------------------------------

const freed = (frees) => [...new Set([...(frees?.startable ?? []), ...(frees?.closes ?? [])])].sort().join('|');
// Of `past`, the ledger's lines on PR `c`, the tries sent since what it frees last changed, latest last.
function inVain(c, past) {
  const sent = past.filter((e) => e.result === 'sent'), now = freed(c.frees);
  return sent.slice(sent.findLastIndex((e) => freed(e.frees) !== now) + 1);
}
function stopOf(c, past) {
  if (!c.spent && !c.red.length) return null;
  const tries = inVain(c, past);
  return tries.length < STOP_AFTER ? null
    : { pr: c.pr, head: c.head, holds: c.holds, tried: tries.map((e) => ({ what: e.detail, at: e.at })), at: tries.at(-1).at };
}
function stopWrite(c, stop) {
  if (JSON.stringify(c.was) === JSON.stringify(stop)) return [];
  const line = stop && lineOf(c, { action: `try ${nameOf(c)} again`, inputs: print('stopped', c.pr, stop.at), result: 'stopped',
    detail: `${stop.tried.length} tries changed nothing it frees: ${stop.tried.map((x) => x.what).join('; ')}` });
  return [{ entry: line, write: () => queueCmd(c.b, c.stopArgs(JSON.stringify(stop))) }];
}

// ---- the step's own ------------------------------------------------------------------------------

// The §4 rows that say whose a red check is, as the pass and stale-base.mjs read them.
function checkRows() {
  const items = (id) => { try { return E.configValues(id); } catch { return null; } }, checks = (id) => parseOperatorChecks(items(id)).checks;
  return { state: parseStateChecks(items('state-checks')).checks, builds: checks('check-builds'), operator: checks('operator-checks'), premerge: checks('pre-merge-steps') };
}
const mainCheckout = () => { try { return E.repoRoot(); } catch { return null; } };

export function tierTwo({ slug, view, past, cap, now = Date.now(), batches = loadBatches({ slugs: [slug] }).batches, rows = checkRows(), repo = mainCheckout(), lagOf = prBaseLag }) {
  const prs = batches.filter((b) => b.repo === slug).flatMap((b) => openPrs(b, { slug, view, rows })).sort((a, b) => b.holds.length - a.holds.length || a.pr - b.pr);
  const due = [], stops = [];
  for (const c of prs) {
    // One the pass dropped before any worker ran it was no try, so it is due again.
    const unrun = c.t?.fix?.no_worker ? c.t.fix.at : null, mine = past.filter((e) => e.result && e.root === c.id && !(unrun && e.try_at === unrun));
    const had = new Set(mine.map(lineKey)), unmade = (a) => (a && !had.has(lineKey(a.entries[0])) ? a : null);
    const stop = cap ? stopOf(c, mine) : null;
    stops.push(...stopWrite(c, stop));
    if (!cap || stop) continue;
    // Its base first: a review of a head about to move would be spent on the old one.
    const a = unmade(baseTry(c, { repo, lagOf })) ?? unmade(reviewTryOf(c));
    if (a) due.push(a);
  }
  const left = Math.max(0, cap - sentToday(past, now));
  const capped = due.length && !left ? entry({ root: `cap:${slug}`, kind: 'cap', key: 'tries a day', action: 'send no more review or fix tries today', inputs: print('cap', utcDay(now), cap),
    result: 'capped', cap, detail: `the day's ${cap} (config §3b "Unblock pass: tries a day") are used, until 00:00 UTC` }) : null;
  return { todo: due.slice(0, left), stops, capped }; // cut-ok: a list
}
