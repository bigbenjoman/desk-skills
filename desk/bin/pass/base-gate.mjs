// The "base gate" step of a pass, as a decision. A feature-mode batch is checked on its base before its
// promotion PR leaves draft: desk/bin/base-gate.mjs, started by the pass in the background because the
// base's suites can outlast one pass, and read back from the queue's `gate` on later passes. It runs on
// a slice: once §3b's slice size of children have merged into the base since the last promotion (and
// since the last gate), once a child labelled `milestone` merges, and once every child has merged, the
// last slice, which the epic close-out follows. A slice gate waits on no other child: a parked or
// failed one is named as not in the slice, and still stops the last. A failed gate runs again whenever
// the base moves. While the gate waits on merges or runs, the batch is not idle.
//
// The decision is a generator (pass/run-phase.mjs runSteps): a read only some cases make (a triage
// label, a PR's state, the base's head) and a write whose result it goes on to use (the queue flush the
// gate's start waits on, the gate's pid) is an action it yields, and what the handler returns is what
// the yield gives back. It starts no process and writes nothing; the handlers that do are pass.mjs's.
//
// The snapshot:
//   queue      the queue as the step starts: its tickets, promotion, gate, base_push_ask and approved
//   alive      the gate recorded as running still has its process
//   baseFix    a base conflict fix worker holds the base worktree, running or about to start
//   conflict   what became of a conflict the gate met ({ line, worker, said }), or null
//   slotWait   why this pass's base sync waits for the preview-build slot, or null
//   settled   every ticket has settled (batch-state.mjs batchSettled)
//   driverLive a merge driver is running
//   slice      config §3b's promotion slice size
//   base, source, repo   the batch base, the branch it promotes to, and the GitHub repo
//   log        the gate's log file
//   dry        a dry run
//   now        the time, in ms
//
// Actions, beside the shared `report` ({ type, ... }; "->" is what the handler returns):
//   set-batch {fields}     a batch-level queue write (queue.mjs set-batch)
//   out {line}             a line of the pass's report
//   milestone {key}        -> whether the ticket's triage record is labelled milestone
//   pr-state {pr}          -> the PR's state as gh has it, or null unread
//   base-head              -> origin's head of the base, fetched first, or null
//   pr-draft {pr}          -> { state, isDraft } of the PR, or null unread
//   undo-ready {pr}        -> { ok, out } from putting the PR back to draft
//   flush                  -> the queue flush's result: { ok, conflicts }
//   start-gate             -> the pid of the base gate started in the background
//   pending {pending}      the last action: whether the gate keeps the batch from being idle
import { cutText } from '../cut-text.mjs';
import { BASE_RED_MS, BASE_RED_REPAIR_MS, baseRedWait } from './deadlines.mjs';
import { repairWaitLine } from '../queue-states.mjs';
import { spellRepairs, stampRepairs, stampHolds, stampPauses, spellLine, spellWords, recordSpell, spellsPath } from '../base-red-spells.mjs';
export { recordSpell, spellGreenAfter, spellsPath } from '../base-red-spells.mjs';
import { evaluateGate, latestPerCheck, mergeCommand } from '../gate.mjs';
import { reviewGates } from '../fix-tries.mjs';
import { waitOn } from './shared.mjs';

// The promotion PR's red checks, by name: those evaluateGate fails under gate lists `lists`
// (gateListsOf), less the names in `aside` and, given `only`, among those names alone. Both readers of
// the promotion PR's checks count through it, each setting aside what it cannot act on:
// - base-gate.mjs finish(), before it marks the PR ready, keeps only §4 Required checks and, while the
//   PR is a draft, sets aside its review gates (fix-tries.mjs reviewGates: the verdict job and every §4
//   State check). They read a review the PR gets only once out of draft, which is that gate's to give
//   it; out of draft they count as any other.
// - pass.mjs's check tries (checkTryRed) set aside its review gates, draft or not, which no change on
//   the base clears.
export function redChecks(checks, { lists = {}, only = null, aside = new Set() } = {}) {
  const keep = only == null ? null : new Set(only);
  return [...new Set(evaluateGate(checks ?? [], lists).failing.map((f) => f.name))].filter((n) => !aside.has(n) && (keep == null || keep.has(n)));
}
// The red checks base-gate.mjs finish() counts as failures on the promotion PR (redChecks, above).
export const baseGateRed = (checks, { required = [], stateChecks = [], draft = false } = {}) =>
  redChecks(checks, { lists: { required }, only: required, aside: draft ? reviewGates(stateChecks) : new Set() });
// The red checks pass.mjs's check tries would fix on the promotion PR (redChecks, above). A review gate
// waits on a review or a person's approval, so a try due for it would keep a slot no worker can use.
export const checkTryRed = (checks, { lists = {}, stateChecks = [] } = {}) => redChecks(checks, { lists, aside: reviewGates(stateChecks) });

// What else a draft promotion PR leaves draft on, beside the gate's own run, where a §4 Required check reads
// skipped (CI that does not run on a draft): each §4 Base checks check passed on its head, the full suite
// its base's push ran. { red, waiting }: those that finished other than with success, and those not yet
// reported or still running. Out of draft, or with no required check skipped, nothing is asked.
export function baseChecksHold(checks, { required = [], baseChecks = [], draft = false } = {}) {
  const latest = latestPerCheck(checks ?? []);
  const red = [];
  const waiting = [];
  if (!draft || !latest.some((c) => required.includes(c.name) && c.conclusion === 'skipped')) return { red, waiting };
  for (const n of baseChecks) {
    const hits = latest.filter((c) => c.name === n);
    if (!hits.length || hits.some((c) => c.status !== 'completed')) waiting.push(n);
    else if (hits.some((c) => c.conclusion !== 'success')) red.push(n);
  }
  return { red, waiting };
}

export function* decideBaseGate(s) {
  const pending = yield* gate(s);
  yield { type: 'pending', pending };
}

// A gate's slice, in a line.
export const sliceLabel = (sl) => (sl ? `slice ${sl.n}: ${sl.keys.length} of ${sl.of} children${sl.last ? ', the last' : ''}` : null);

function* gate(s) {
  const { queue: qx, base: BASE, source: SOURCE, repo: GH_REPO, log: GATE_LOG } = s;
  const tickets = Object.values(qx.tickets);
  const p = qx.promotion ?? {};
  let g = qx.gate ?? null;
  if (g?.state === 'running') {
    if (s.alive) { yield out(`BASE GATE: running on ${BASE}${g.slice ? ` (${sliceLabel(g.slice)})` : ''} since ${g.started} (pid ${g.pid}); log ${GATE_LOG}`); return true; }
    g = { ...g, state: 'failed', finished: new Date(s.now).toISOString(), failures: [`the gate stopped without a result (pid ${g.pid ?? '?'}): see ${GATE_LOG}`] };
    yield setBatch(`gate=${JSON.stringify(g)}`);
  }
  // The base worktree is a base conflict fix worker's while it runs: the gate waits for it.
  if (s.baseFix) {
    yield out(`BASE GATE: waits on the conflict fix worker on ${BASE}${s.conflict?.line ? `: ${s.conflict.line}` : ''}`);
    return true;
  }

  // This promotion's children: merged into the base since the last promotion PR merged.
  const since = p.since ? Date.parse(p.since) : null;
  const merged = tickets.filter((t) => t.merged_at && (since == null || Date.parse(t.merged_at) > since));
  const covered = new Set(g?.slice?.keys ?? []);
  const uncovered = merged.filter((t) => !covered.has(t.key));
  const milestones = [];
  for (const t of uncovered) if (yield { type: 'milestone', key: t.key }) milestones.push(t);

  // The last slice needs every child merged. A child that finished with no PR, or whose PR was closed
  // unmerged, can never merge: the person decides, and nothing waits on it. One whose PR is still open
  // is waited for.
  const stopped = tickets.filter((t) => ['parked', 'failed'].includes(t.state));
  const stoppedList = stopped.map((t) => `${t.key} (${t.state === 'failed' ? 'failed' : `parked: ${cutText(String(t.park?.question ?? ''), 80)}`})`).join(', ');
  let complete = false;
  let waits = false;
  // The lines on the last slice, said only where the gate does not start. Each is built as it is said,
  // so it reads the gate as the redraft below leaves it.
  const lastLines = [];
  if (s.settled) {
    if (stopped.length) {
      lastLines.push(() => waiting('step', `BASE GATE: ${g ? 'the last slice is ' : ''}not run, since ${stopped.length} child(ren) did not finish: ${stoppedList}. ` +
        `The base is checked ${g ? 'as a whole ' : ''}once every child has merged into ${BASE}${p.pr && !g?.ready ? `; promotion PR #${p.pr} stays draft` : ''}`));
    } else {
      const state = new Map();
      for (const t of tickets) if (t.result?.pr != null) state.set(t.key, yield { type: 'pr-state', pr: t.result.pr });
      const noPr = tickets.filter((t) => t.result?.pr == null);
      const closed = tickets.filter((t) => t.result?.pr != null && state.get(t.key) === 'CLOSED');
      const open = tickets.filter((t) => t.result?.pr != null && !['MERGED', 'CLOSED'].includes(state.get(t.key)));
      const never = [...noPr.map((t) => `${t.key} (finished with no PR)`), ...closed.map((t) => `${t.key} (PR #${t.result.pr} closed without merging)`)];
      if (never.length) lastLines.push(() => waiting('step', `BASE GATE: not run, since ${never.join(', ')} cannot merge into ${BASE}: requeue or drop ${never.length > 1 ? 'them' : 'it'}`));
      if (open.length) {
        const list = open.map((t) => `${t.key} (PR #${t.result.pr})`).join(', ');
        lastLines.push(() => s.driverLive ? out(`BASE GATE: waits on ${list} merging into ${BASE}`)
          : waiting('step', `BASE GATE: waits on ${list} merging into ${BASE}, and no merge driver is running: merge them, each pinned to its head (${mergeCommand('<n>', GH_REPO)})`));
      }
      complete = !never.length && !open.length;
      waits = open.length > 0 && !never.length;
    }
  }
  const due = complete || uncovered.length >= s.slice || milestones.length > 0;
  if (!g && !due) {
    for (const l of lastLines) yield l();
    if (!lastLines.length) yield out(`BASE GATE: the next slice runs once ${s.slice - uncovered.length} more child(ren) merge into ${BASE} (${uncovered.length} of ${s.slice} so far), a milestone child merges, or the last child merges`);
    return waits;
  }

  const head = yield { type: 'base-head' };
  const moved = !!(g?.sha && head && g.sha !== head);
  // A promotion PR holds whatever has merged into the base, so once a child no gate covered merges, or
  // a gate fails, it is put back to draft until the next slice's gate passes, however it left draft
  // (the gate, or the person). A refused undo is reported and tried again next pass.
  let undoFailed = false;
  if (g && g.pr != null && !g.redrafted && ((g.state === 'passed' && uncovered.length) || g.state === 'failed') && !s.dry) {
    const v = yield { type: 'pr-draft', pr: g.pr };
    const r = !v ? { ok: false, out: 'it could not be read' } : v.state !== 'OPEN' || v.isDraft ? { ok: true } : yield { type: 'undo-ready', pr: g.pr };
    if (r.ok) {
      g = { ...g, ready: false, redrafted: true, note: null };
      yield setBatch(`gate=${JSON.stringify(g)}`);
    } else {
      undoFailed = true;
      yield waiting('rerun', `BASE GATE: promotion PR #${g.pr} holds ${g.state === 'failed' ? 'a base whose gate failed' : `${uncovered.map((t) => t.key).join(', ')}, which no gate has covered`}, and could not go back to draft (${r.out.split('\n').pop()}): gh pr ready ${g.pr} --repo ${GH_REPO} --undo. The next pass tries again`);
    }
  }
  const outside = () => (!complete && stopped.length ? [out(`BASE GATE: not in this slice: ${stoppedList}`)] : []);
  // A base sync asked in /desk-needs-you and not yet approved: the gate's own sync would be refused the
  // same way, so it waits for the approval rather than failing into the waiting list each pass.
  if (qx.base_push_ask && qx.approved?.base_push !== true) {
    yield out(`BASE GATE: waits on the base sync, asked once for the batch in /desk-needs-you (its base-push item)`);
    return true;
  }
  // This pass's base sync waits for the preview-build slot, which the gate's own sync, and its push,
  // would wait for too: a later pass starts it.
  if (s.slotWait && (!g || (moved && (g.state === 'failed' || due)))) {
    yield out(`BASE GATE: waits on the base sync, which waits for the preview-build slot (${s.slotWait}); a later pass starts it`);
    return true;
  }
  if (!g || (moved && (g.state === 'failed' || due))) {
    if (s.dry) { yield out(`BASE GATE (dry run): would start on ${BASE}`); return false; }
    const slice = { n: p.slice ?? 1, keys: merged.map((t) => t.key), of: tickets.length, last: complete };
    yield setBatch(`gate=${JSON.stringify({ state: 'running', pid: null, started: new Date(s.now).toISOString(), sha: head, slice })}`);
    // base-gate.mjs reads the gate's sha from the file as it starts, so the gate is in the file first;
    // refused, no gate starts, and the next pass tries again.
    const gateWrite = yield { type: 'flush' };
    if (!gateWrite.ok || gateWrite.conflicts.some((c) => c.ticket == null && c.field === 'gate')) {
      yield out(`BASE GATE: not started on ${BASE}: its record could not be written to the queue (see the failures above); the next pass tries again`);
      return true;
    }
    const pid = yield { type: 'start-gate' };
    yield setBatch(`gate.pid=${pid}`);
    yield { type: 'flush' };
    const why = complete ? '' : milestones.length ? `, since milestone ${milestones.map((t) => t.key).join(', ')} merged` : `, since ${uncovered.length} children merged since the last ${g ? 'gate' : 'promotion'}`;
    yield out(`BASE GATE: started on ${BASE}${g ? ` again (it moved since the last run, at ${String(g.sha).slice(0, 12)})` : ''} for ${sliceLabel(slice)}${why} (pid ${pid}): merges ${SOURCE} in, then runs every acceptance spec and the repo's Typecheck, Lint and Unit tests there; log ${GATE_LOG}${g?.redrafted ? `. Promotion PR #${g.pr} is back in draft until it passes` : ''}`);
    yield* outside();
    return true;
  }

  const at = `${BASE} at ${String(g.sha ?? '?').slice(0, 12)}${g.slice ? ` (${sliceLabel(g.slice)})` : ''}`;
  if (!complete) { for (const l of lastLines) yield l(); yield* outside(); }
  if (g.state === 'passed') {
    const link = qx.promotion?.url ?? (g.pr != null ? `https://github.com/${GH_REPO}/pull/${g.pr}` : null);
    if (g.pr == null) {
      yield waiting('step', `BASE GATE: passed on ${at}, but the batch has no promotion PR to mark ready (${qx.promotion?.why ?? 'none was recorded'}): open one from ${BASE} to ${SOURCE}`);
    } else if (g.ready && !undoFailed) {
      yield out(`BASE GATE: passed on ${at}: every acceptance spec, Typecheck, Lint and Unit tests. Promotion PR #${g.pr} is ready for review: ${link} (merging it is yours, pinned to its head: ${mergeCommand(g.pr, GH_REPO)})`);
    } else if (g.redrafted) {
      yield out(`BASE GATE: passed on ${at}, and ${uncovered.length} child(ren) no gate has covered merged into ${BASE} since, so promotion PR #${g.pr} is in draft until the next slice's gate passes: ${link}`);
    } else if (!undoFailed) {
      yield waiting('step', `BASE GATE: passed on ${at}, but promotion PR #${g.pr} is still draft: ${g.note ?? 'it was not marked ready'}. ${link}`);
    }
    // The epic's close-out follows the last slice only.
    if (complete) {
      const co = g.close_out;
      yield out(co == null ? `close-out: the epic's criteria could not be read, so check every one per criterion`
        : co.length ? `close-out: check only ${co.join(', ')} per criterion, which no spec covers; every other criterion's spec passed on ${BASE}`
          : `close-out: every criterion has a spec that passed on ${BASE}, so no per-criterion check is needed`);
    }
  } else if (Array.isArray(g.conflict) && s.conflict && !s.conflict.worker) {
    // No fix worker may take the conflict, or its tries are spent: put to the person once, by the base
    // sync where it met it too.
    const line = `BASE GATE: failed on ${at}${g.pr != null && !undoFailed ? `, so promotion PR #${g.pr} stays draft` : ''}: ${s.conflict.line}`;
    yield s.conflict.said ? out(line) : waiting('step', line);
  } else if (Array.isArray(g.conflict) && s.conflict) {
    yield out(`BASE GATE: failed on ${at}, since ${g.tree_check ? `merging ${SOURCE} fails the merged-tree check on` : `${SOURCE} conflicts with`} ${BASE}: ${s.conflict.line}. The gate runs again once ${BASE} moves`);
    return true;
  } else {
    for (const f of g.failures ?? []) yield waiting('step', `BASE GATE: ${f}`);
    yield waiting('step', `BASE GATE: failed on ${at}${g.pr != null && !undoFailed ? `, so promotion PR #${g.pr} stays draft` : ''}. Fix it on ${BASE}: the gate runs again once ${BASE} moves, or now with queue.mjs set-batch gate=null`);
  }
  return waits;
}

// ---- the red base ----------------------------------------------------------
// A red base (base-red.mjs: the merge driver's record of its base failing a §4 Required check) is a
// condition of the batch, kept as the queue's `base_red` { branch, check, since, deadline, merges,
// repair?, escalated?, repair_wait?, waits_on?, repairs_seen?, holds?, pauses? } for as long as the spell lasts, and not copied onto the PRs it holds: its line names them,
// and each keeps only its own hold, the checks red at its merge base (fix-tries.mjs againstBase). Its one line is
// said on the pass that first records the spell, and again only when the repair it is on changes; past its deadline it is escalated once
// (pass/deadlines.mjs baseRedWait). It is cleared once the driver reads the base green, and left as it
// is while the base cannot be read: the driver's record gone stale says nothing about the base now.
//
// The snapshot:
//   recorded   the queue's `base_red`, or null
//   red        the driver's live record (base-red.mjs liveBaseRed), or null
//   known      whether the base's state is known: false when the driver's record is there but stale
//   line       the red base's one line for the batch (base-red.mjs batchLine), with `red`
//   repair     the repair key the spell is on, with " waiting" or " capped" where none is admitted, or null
//   liveRepair whether a live repair holds the spell (pass.mjs baseRedLive), which sets its deadline
//   repairStart the live red's repair still waiting to start after the spawn loop, { key, since, why,
//              every_ms }, or null (pass.mjs REPAIR_WAIT)
//   waitsOn    the other desk's open PR its repair waits on (repair-yield.mjs yieldRepair), or null: kept as
//              `waits_on` { pr, url, branch, author, since }, which desk-q shows on the red base's line
//   repairWait the WAITING ON YOU line for a repair that needs the person (it could not be admitted or
//              dropped, or it merged with the base still red), or null
//   capAsks    [{ key, id }]: each needs-you ask a capped red put there, with the live repair row marked with
//              it (cap_asked), or key null where none is (capAsksOf)
//   repairRows the batch's repair rows for this base, archived ones included: their spawn, PR and merge
//              times are kept on the record as `repairs_seen` (base-red-spells.mjs stampRepairs)
//   hold       what holds its repair from starting or its PR from merging now (repair-holds.mjs
//              repairHold), or null: kept on the record as `holds` (stampHolds)
//   pause      the usage limit its repair waits at now, { since, until }, or null: kept as `pauses` (stampPauses)
//   greenRead  the latest green the spells log holds for the branch since the driver's red `since`
//              (base-red-spells.mjs spellGreenAfter), or null: a new record's spell starts there, as
//              `spell_from`, since a pass read that green and the driver did not
//   readNow    the pass's own read of the base (base-red.mjs readBaseNow's state), or null: `greenRead` is
//              used only where it is red, since an unread or unknown read keeps the driver's red as it
//              stands and says nothing of a new spell after that green
//   at, dry   the pass's time (ISO), and a dry run
// Actions: set-batch {fields}, notice {line} (the line for the report's RED BASE), spell {line, words}
// (once the base reads green, or a new spell has replaced the recorded one, the spell's phase times for base-red-spells.jsonl,
// and their report line; listed before the set-batch that replaces or clears the record, which a failed write keeps), drop-cap-ask {key, id}
// (once the base reads green, the repair-cap ask taken off needs-you and its mark cleared), and the shared report.
// An ask with no row of this batch's marked with it is taken off only by a batch that recorded the red: the
// asks are the repo's, and a batch that never saw the red may not have read the base yet. The drops come
// before the record is cleared, so a drop that fails can keep it (pass.mjs) and be tried again.
export function decideBaseRed(s) {
  const was = s.recorded ?? null;
  // The recorded spell as it ends: its repairs as this pass reads them (`until`, spellRepairs), its last
  // hold over by now, and a pause ended or still on.
  const ending = (until = null) => {
    const since = was.spell_from ?? was.since;
    return { ...was, repairs_seen: stampRepairs(was.repairs_seen, spellRepairs(s.repairRows, { since, key: was.repair?.split(' ')[0], until }), s.at),
      holds: stampHolds(was.holds, null, s.at), pauses: stampPauses(was.pauses, s.pause ?? null, { at: s.at, since }) };
  };
  if (!s.red) {
    if (!s.known || s.dry) return [];
    const drops = (s.capAsks ?? []).filter((a) => a.key || was).map((a) => ({ type: 'drop-cap-ask', key: a.key, id: a.id }));
    // The spell's phase times, with its repairs as this pass reads them, go to the spells log first.
    const line = was ? spellLine(ending(), s.at) : null;
    return [...drops, ...(line ? [{ type: 'spell', line, words: spellWords(line) }] : []), ...(was ? [setBatch('base_red=null')] : [])];
  }
  const acts = [];
  // The driver keeps its `since` until it reads a green itself, so a record held through a green only a
  // pass read (another batch's, in the spells log: `greenRead` after the record's own start) holds a spell
  // that ended there: it is replaced as for a new spell, its line ended at that green.
  // Only a red this pass read itself is a spell after that green.
  const greenRead = s.readNow === 'red' ? s.greenRead : null;
  const passGreen = was?.branch === s.red.branch && was.since === s.red.since && Date.parse(greenRead) > Date.parse(was.spell_from ?? was.since);
  const same = was?.branch === s.red.branch && was.since === s.red.since && !passGreen;
  // The checks failing and the merges named are the driver's as it reads them now; the spell's start,
  // deadline and escalation are the batch's own.
  // `checks` keeps each name whole, as a matrix job's name may hold ", " (pass.mjs's red-base spells,
  // fix-tries.mjs baseSpells); `check` is the line's.
  const names = s.red.checks.map((c) => c.name);
  const live = { check: names.join(', '), checks: names, merges: (s.red.merges ?? []).map((m) => ({ pr: m.pr, ticket: m.ticket ?? null })) };
  // `repair`, the repair the spell is on and whether it waits or is capped, is kept so a change of it
  // mid-spell (a repair merged with the base still red) is said again; a record from before it has none.
  const mark = s.repair != null ? { repair: s.repair } : {};
  const moved = same && s.repair != null && was.repair !== undefined && was.repair !== s.repair;
  // The deadline follows the repair as each pass reads it: BASE_RED_REPAIR_MS from the spell's start while
  // a live repair holds it, else BASE_RED_MS. An escalation made before a repair went live is taken back
  // while the longer deadline is still ahead, so no item is raised inside a live repair's time.
  const deadline = new Date(Date.parse(s.red.since) + (s.liveRepair ? BASE_RED_REPAIR_MS : BASE_RED_MS)).toISOString();
  // The live red's repair waiting to start, and why (pass.mjs REPAIR_WAIT), kept as `repair_wait` for
  // desk-q and needs-you, which draw a red line once it has waited past the pass interval.
  const { repair_wait: _rw, waits_on: _wo, ...prior } = was ?? {};
  const on = s.waitsOn;
  const wait = { ...(s.repairStart ? { repair_wait: s.repairStart } : {}), ...(on ? { waits_on: { pr: on.pr, url: on.url, branch: on.branch, author: on.author, since: on.since } } : {}) };
  // Its repairs' spawn, PR and merge times (base-red-spells.mjs), kept for the spell's line once it ends.
  // A red the driver has read since before a green only a pass read began at that green (`spell_from`).
  const from = same ? prior.spell_from : greenRead ?? undefined;
  const seen = stampRepairs(same ? prior.repairs_seen : null, spellRepairs(s.repairRows, { since: from ?? s.red.since, key: s.repair?.split(' ')[0] }), s.at);
  const holds = stampHolds(same ? prior.holds : null, s.hold ?? null, s.at);
  const pauses = stampPauses(same ? prior.pauses : null, s.pause ?? null, { at: s.at, since: from ?? s.red.since });
  const phases = { ...(Object.keys(seen).length ? { repairs_seen: seen } : {}), ...(holds.length ? { holds } : {}), ...(pauses.length ? { pauses } : {}) };
  const kept = same ? { ...prior, ...live, ...mark, deadline, ...wait, ...phases }
    : { branch: s.red.branch, check: live.check, checks: live.checks, since: s.red.since, ...(from ? { spell_from: from } : {}), deadline, merges: live.merges, ...mark, ...wait, ...phases };
  const { escalated: _e, ...unescalated } = kept;
  const rec = kept.escalated && Date.parse(s.at) < Date.parse(deadline) ? unescalated : kept;
  if (!same || moved) acts.push({ type: 'notice', line: s.line });
  const { rec: next, line } = baseRedWait(rec, s.at);
  if (line) acts.push(waiting('step', line));
  // A repair that needs the person is said on every pass after the notice, which already names it.
  if (same && !moved && s.repairWait) acts.push(waiting('step', s.repairWait));
  const late = repairWaitLine(rec, Date.parse(s.at));
  if (late) acts.push(waiting('slot', `${s.red.branch}: RED BASE REPAIR NOT STARTED — ${late}`));
  if (!s.dry && JSON.stringify(next) !== JSON.stringify(was)) acts.unshift(setBatch(`base_red=${JSON.stringify(next)}`));
  // A spell that ended and a new one that began between two passes: no pass read the green, so the old
  // spell's line is written before its record is replaced, its green taken as the new spell's start (the
  // latest it can have been) and the line saying so. Only its own repairs count, those admitted or merged
  // before the new spell began, and a point this pass stamps after that start (a PR first read now) is
  // the next spell's time, which spellLine leaves out of the line rather than dropping the line. A record
  // held through a green only a pass read ends at that green, which a pass did read: no `green_by`.
  const end = passGreen ? greenRead : s.red.since;
  const ended = !same && !s.dry && was?.since
    ? spellLine(ending(end), end) : null;
  if (ended) { const line = passGreen ? ended : { ...ended, green_by: 'next red' }; acts.unshift({ type: 'spell', line, words: spellWords(line) }); }
  return acts;
}

// Whether a set-batch of `fields` is skipped, keeping the batch's red record for the next pass to try again:
// a cap ask that could not be taken off keeps it from being cleared, and a spell line that could not be
// written (a lock held past its wait, an unwritable file) keeps it from being cleared or replaced, since the
// record is then the only copy of the spell's times.
export const keepsBaseRed = (fields, { capDropFailed = false, spellFailed = false } = {}) =>
  (capDropFailed && fields.includes('base_red=null')) || (spellFailed && fields.some((f) => f.startsWith('base_red=')));

// The repair-cap asks to take off once the base reads green, each { id, key }: every cap ask in `asks` (the
// needs-you asks this base's red put there), with the row of `tickets` marked with it (key null where that
// row is archived or never took the mark), and each row still marked for an ask no longer there, so its mark clears.
export function capAsksOf(tickets, asks) {
  const marked = Object.values(tickets).filter((t) => t.cap_asked != null);
  const ids = new Set([...asks.map((a) => a.id), ...marked.map((t) => t.cap_asked)]);
  return [...ids].map((id) => ({ id, key: marked.find((t) => t.cap_asked === id)?.key ?? null }));
}

// A `spell` action's write (recordSpell) under `stateDir`, with its report line: { ok, line }. Not ok keeps the
// batch's red record (keepsBaseRed's spellFailed), so the next pass tries again.
export function writeSpell(stateDir, a) {
  const w = recordSpell(stateDir, a.line);
  return { ok: w.ok, line: w.ok ? `${a.words}; ${w.kept === 'already' ? 'already recorded by another batch' : 'recorded'} in ${spellsPath(stateDir)}` : `${a.words}; its line was not recorded (${w.why}), so the batch keeps its record and the next pass tries again` };
}

const out = (line) => ({ type: 'out', line });
const waiting = (cause, line) => waitOn(null, cause, line);
const setBatch = (...fields) => ({ type: 'set-batch', fields });
