// What a merged ticket's follow step waits on beside its gate and its delay: a condition a park can also
// wait on (clears-when.mjs), as the worker wrote it in the step's `clears_when` (harvest.mjs followOnIn)
// or as the step's own text says it ("once <KEY> is on main", "once PR <n> merges"). Each pass checks it
// and records the answer on the ticket's follow_waits (pass/follow-waits.mjs); needs-you and the
// follow-step checker read that record here, and neither asks GitHub or Jira itself.
//
// follow_waits holds one { step, after, pr, cond, result, note, at } per condition checked: result is
// waiting, met, never (it can no longer hold: its PR closed unmerged, say) or unread (the check failed),
// `note` says why for the last two, or how far a waiting one has got, and `at` is when a check last gave
// that answer (for met, when it held).
import { UNREADABLE, describeCond } from './clears-when.mjs';
import { sameStep } from './harvest.mjs';
import { one } from './needs-you-shared.mjs';

// A step waiting on a pass (one due with no checker result, or a condition no pass has checked) is
// listed for the person after all once it has waited this long: a pass that never ran, or CI that never
// finished, must not hide it for good.
export const FOLLOW_WAIT_MS = Number(process.env.DESK_FOLLOW_WAIT_MS) || 2 * 60 * 60 * 1000;
// A condition last read as still waited on this long ago holds its step back no longer, for the same reason.
export const WAIT_STALE_MS = 24 * 60 * 60 * 1000;

const LEAD = String.raw`\b(?:[Oo]nce|[Aa]fter|[Ww]hen)\s+`;
const MAIN = String.raw`(?:origin/)?(?:main|master|the default branch)\b`;
// A ticket landing on the default branch; one landing anywhere else named ("promoted to production") is not read.
const LANDS = String.raw`(?:(?:is|has been|gets) (?:on|in) ${MAIN}|reaches ${MAIN}|(?:(?:(?:is|has|gets|has been) )?(?:merged|promoted|landed)|merges|lands)\b(?!\s+(?:to|into|on|in)\s+(?!${MAIN})))`;
const ON_TICKET = new RegExp(String.raw`${LEAD}([A-Z][A-Z0-9_]*-\d+)\s+(?:${LANDS}|is done\b)`);
// A PR merging, no branch named: pr-merged does not say which branch it merged into, so "is on main" is not read.
const ON_PR = new RegExp(String.raw`${LEAD}(?:the\s+)?(?:PR\s+#?|pull request\s+#?|#)(\d+)\s+(?:(?:(?:is|has|gets|has been) )?merged|merges)\b(?!\s+(?:to|into|on|in)\b)`);
const textCond = (text) => {
  const ticket = ON_TICKET.exec(text)?.[1];
  if (ticket) return { kind: 'ticket-done', ticket };
  const pr = ON_PR.exec(text)?.[1];
  return pr ? { kind: 'pr-merged', pr: Number(pr) } : null;
};

// A step naming the command that measures the installed Desk app (desk-app-check.mjs) measures whatever is
// installed, so it waits until that release holds the ticket's merge, `sha` (null until it is recorded). It
// is held on that and on any condition of its own, `also`.
export const APP_CHECK = 'desk-app-check';
export const RELEASE_KIND = 'release-holds';
const NAMES_APP = new RegExp(`\\b${APP_CHECK}\\b`, 'i');
// A live read of production, checked again once ticket `fix` is done, reads production as it is: so it waits
// until production runs that fix too.
export const PRODUCTION_KIND = 'fix-in-production';
// The condition as it is said.
export const describeWait = (c) => (c?.kind === PRODUCTION_KIND ? `${c.fix} done and in production` : c?.kind === RELEASE_KIND ? `an installed desk release that holds its merge${c.also ? `, and ${describeCond(c.also)}` : ''}` : describeCond(c));

// What a pass did about step `s` of ticket `t` once a checker found it failing on its current PR
// (pass/follow-fixes.mjs), or null: { key, first } the ticket that fixes it and what was found, or
// { refused } why none could be filed. follow_fixes holds one { step, after, pr, at, … } per step.
export const fixOf = (t, s) => (Array.isArray(t?.follow_fixes)
  ? t.follow_fixes.find((f) => sameStep(f, s) && String(f.pr ?? '') === String(t.result?.pr ?? '')) ?? null : null);
// What became of a listed step's ticket: why none was filed, or what was found before the one that was to fix it.
export const fixWords = (fix) => (fix?.key ? ` It failed once before ${fix.key}, the ticket to fix it: ${one(fix.first.found).replace(/\.$/, '')} (evidence: ${one(fix.first.evidence)}).`
  : fix?.refused ? ` desk filed no ticket for it: ${one(fix.refused).replace(/\.$/, '')}.` : '');

// The condition step `s` of ticket `t` waits on, or null: the ticket that fixes it (fixOf), once it has
// one, in place of its own, which held before it was checked. One on the ticket itself or its own PR,
// which has merged, is none.
export function waitCond(t, s) {
  const fix = fixOf(t, s)?.key;
  const c = fix ? { kind: 'ticket-done', ticket: fix } : s?.clears_when ?? textCond(String(s?.step ?? ''));
  const own = (c?.kind === 'ticket-done' && c.ticket === t?.key) || (c?.kind === 'pr-merged' && !c.repo && c.pr === Number(t?.result?.pr));
  const cond = own ? null : c;
  if (fix && cond && s.live_read && s.after === 'production') return { kind: PRODUCTION_KIND, also: cond, fix };
  if (!NAMES_APP.test(String(s?.step ?? '')) || cond?.kind === UNREADABLE) return cond;
  return { kind: RELEASE_KIND, sha: t?.pr_status?.merge_commit ?? null, ...(cond ? { also: cond } : {}), ...(fix ? { fix } : {}) };
}
// What a pass recorded of that condition for the ticket's current PR, or null.
export function waitRecord(t, s, cond = waitCond(t, s)) {
  if (!cond || !Array.isArray(t?.follow_waits)) return null;
  return t.follow_waits.find((w) => sameStep(w, s) && String(w.pr ?? '') === String(t.result?.pr ?? '') && JSON.stringify(w.cond) === JSON.stringify(cond)) ?? null;
}
// When the step's condition held, in ms, or null where it has none or it has not.
export const metAt = (t, s) => { const w = waitRecord(t, s); return w?.result === 'met' ? Date.parse(w.at) : null; };

// What step `s`'s condition does to it at `now`, its code having gone out at `out` (ms): null where it has
// none or it has held, else { waiting, on, note }. `waiting` true holds the step back; false lists it for
// the person, `note` saying why desk cannot wait on it.
export function followHold(t, s, out, now = Date.now()) {
  const cond = waitCond(t, s);
  if (!cond) return null;
  if (cond.kind === UNREADABLE) return { waiting: false, on: cond.text, note: `what it waits on, "${cond.text}", is not a form desk reads` };
  const w = waitRecord(t, s, cond);
  const on = describeWait(cond);
  const listed = (note) => ({ waiting: false, on, note });
  switch (w?.result) {
    case 'met': return null;
    case 'never': return listed(w.note);
    case 'unread': return listed(`it waits on ${on}, which could not be read (${w.note})`);
    case 'waiting': return now - Date.parse(w.at) < WAIT_STALE_MS ? { waiting: true, on: w.note ? `${on} (${w.note})` : on, note: null } : listed(`it waits on ${on}, which no pass has read since ${w.at}`);
    default: return now - out < FOLLOW_WAIT_MS ? { waiting: true, on, note: null } : listed(`it waits on ${on}, which no pass has checked`);
  }
}

// The tickets that ticket `t`'s failed steps are held back for until they fix them (fixOf), each once.
export const fixesAwaited = (t, out, now = Date.now()) => [...new Set((t.follow_on ?? []).filter((s) => followHold(t, s, out, now)?.waiting)
  .map((s) => fixOf(t, s)?.key).filter(Boolean))];

// A step held back, as `needs-you.mjs list --json` gives it in waiting_steps: `due`, the day its delay
// ends, and `on`, the condition or gate it waits on, each null where it waits on none.
export const waitingRow = (batch, t, { s, due = null, on = null }) => ({ batch, key: t.key, pr: t.result?.pr ?? null, step: s.step,
  due: Number.isFinite(due) ? new Date(due).toISOString() : null, on });
