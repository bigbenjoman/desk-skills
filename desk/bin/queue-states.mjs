// A ticket's states in the queue, and the finished ones. A module of its own, importing nothing, so
// the ticket ledger can read them while the queue store, which appends to that ledger, is still loading.
export const STATES = ['queued', 'triaged', 'running', 'parked', 'done', 'failed'];
export const FINISHED = ['done', 'failed'];
// What a park waits on: a step only the person takes, a question, a blocker, a stop, a date, a failure,
// or a step desk runs itself that a worker parked as the person's (step-label.mjs: host, follow).
export const PARK_KINDS = ['person-step', 'question', 'hold', 'stopped', 'date', 'failure', 'host', 'follow'];

// The order a ticket's stages run in, and the first a round that parked resumes at (handoff.mjs roundStage).
const STAGE_ORDER = ['0', '1', '2', '3', '4', '4b', '5', '6', '7', '8', '9'];
const stageAt = (v) => /^\s*(4b|\d)(?:\/9)?\b/i.exec(String(v ?? ''))?.[1]?.toLowerCase() ?? null;

// Where a plain requeue of ticket `t` starts its next session: { stage, from }, `from` being 'round'
// (the stage its last round parked or was stopped at, pass.mjs resumeRound) or 'handoff' (the stage its
// last handoff named, pass.mjs spawnHandoff), or null for Stage 0. A round that reached a stage past its
// handoff's resumes where it stopped, since the handoff's stage is finished. An unfinished fix try never
// resumes a round.
export function requeueStage(t) {
  const handed = t?.handoff_stage == null ? null : String(t.handoff_stage);
  const s = t?.fix && !t.fix.finished ? null : stageAt(t?.last_round?.stage);
  const round = STAGE_ORDER.indexOf(s) >= STAGE_ORDER.indexOf('3') ? s : null;
  if (round && (!handed || STAGE_ORDER.indexOf(round) > STAGE_ORDER.indexOf(stageAt(handed)))) return { stage: round, from: 'round' };
  return handed ? { stage: handed, from: 'handoff' } : null;
}

// Ticket `t`'s blockers, in the order they were added. held_by, the pipe-joined string every writer
// still sets (null once released), is read wherever the ticket has the field, so a writer that changes
// only held_by is read as it left it; `holds` is the same list, which each queue write lays beside it
// (holdsLaid), read only for a ticket without held_by.
export const blockersOf = (t) => {
  if (!t || typeof t !== 'object') return [];
  if ('held_by' in t || !Array.isArray(t.holds)) return String(t.held_by ?? '').split('|').filter(Boolean);
  return t.holds.filter((k) => typeof k === 'string' && k !== '');
};

// Queue `q` with each ticket that has a held_by given `holds`, the same blockers as a list. -> `q`.
export function holdsLaid(q) {
  for (const t of Object.values(q?.tickets ?? {})) {
    if (t && typeof t === 'object' && 'held_by' in t) t.holds = blockersOf(t);
  }
  return q;
}
