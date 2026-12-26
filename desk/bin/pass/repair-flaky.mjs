// A red-base repair kept for a flaky check. The base can go green with nothing fixed: the red run is
// re-run on the same commit and passes. Two attempts of one run that disagree on a red check show that
// check is flaky, so the repair's change is still wanted, and it goes on as an ordinary fix PR
// (repair-superseded.mjs). Its queue row keeps the evidence as `flaky`:
//   { base, check, run, url, sha, failed, passed, pr? }  `failed` and `passed` the attempt numbers, `pr`
//                                                        the PR whose body says so
import { redSignature, repairRuns, sameFailure } from '../base-red.mjs';
import { FAILED } from '../failure-class.mjs';

// The repair's PR while it is open: its result or draft PR, unless the PR status reads it closed or merged.
export const openRepairPr = (t) => {
  const n = t.result?.pr ?? t.draft_pr ?? null;
  if (n == null) return null;
  const st = t.pr_status;
  return st && String(st.pr ?? n) === String(n) && ['CLOSED', 'MERGED'].includes(st.state) ? null : n;
};

const checkOf = (entry) => String(entry).split('|')[0];
const admittedSig = (t) => (Array.isArray(t?.red_sig) ? t.red_sig : []);

// The Actions runs repair row `t` was admitted for or told of since, and the red checks' names.
export const repairReds = (t) => ({ runs: repairRuns(t).filter((r) => /^\d+$/.test(r)),
  names: [...new Set([...admittedSig(t), ...redSignature(t?.red_again)].map(checkOf).filter(Boolean))] });

// Whether open repair `t` is the one for red `r`, so no second is admitted. Any is, but one kept for a flaky
// check only for the failure it was admitted for or for that check alone failing the same way (any way,
// where the check comes only from a later red noted on it, which keeps no jobs or files).
export function holdsRed(t, r) {
  if (!t.flaky || sameFailure(t, r)) return true;
  const own = (sig) => sig.filter((e) => checkOf(e) === t.flaky.check);
  const admitted = own(admittedSig(t));
  return sameFailure({ red_sig: admitted.length ? admitted : own(redSignature(t.red_again)) }, r);
}

// The first of checks `names` that one attempt of a run failed and another passed, from `attempts`
// ([{ n, jobs }]), as { check, failed, passed }, the newest attempt of each; null where none disagrees.
export function attemptsDisagree(names, attempts) {
  const newest = (check, ok) => Math.max(...attempts.filter((a) => (a.jobs ?? []).some((j) => j?.name === check && ok(String(j.conclusion ?? '').toLowerCase()))).map((a) => a.n));
  for (const check of names) {
    const failed = newest(check, (c) => FAILED.has(c)), passed = newest(check, (c) => c === 'success');
    if (Number.isFinite(failed) && Number.isFinite(passed)) return { check, failed, passed };
  }
  return null;
}

const attemptUrl = (f, n) => (f.url ? ` (${f.url}/attempts/${n})` : '');
export const flakyWords = (f) => `"${f.check}" is a flaky check on ${f.base}: attempt ${f.failed}${attemptUrl(f, f.failed)} of run ${f.run} failed and attempt ${f.passed}${attemptUrl(f, f.passed)} passed, both at commit ${String(f.sha ?? '?').slice(0, 12)}`;

// PR body `body` with the flaky check said above everything else, outside desk's own section, so a later
// rewrite of that section keeps it. Unchanged where it is there already.
export const FLAKY_MARK = '<!-- desk-flaky-check -->';
export const withFlakyNote = (body, f) => (String(body).includes(FLAKY_MARK) ? body
  : `${FLAKY_MARK}\n${flakyWords(f)}. ${f.base} went green on the rerun, not on a fix, so this PR fixes the check.\n\n${body}`);

// What the repair's ticket file gains, for a worker sent to it later.
export const flakyTicketNote = (f) => `\n${f.base} went green with nothing fixed: ${flakyWords(f)}. Fix the flaky check itself, and say in the PR body that it is flaky, naming both attempts.\n`;

// needs-you's words for repairs kept for a flake: an item's note, `note` first where it had one.
export const flakyNote = (t, note) => [note, `${flakyWords(t.flaky)}.`].filter(Boolean).join(' ');
// needs-you's `moving` rows with the words on each such repair's, and a row for each other one whose PR is
// open and that is not in `listed`, the rows that need the person.
export function flakyMoving(moving, batches, listed) {
  const id = (r, key) => `${r.slug}\t${key}`;
  const shown = new Set([...moving.map((m) => id(m.r, m.key)), ...listed.map((i) => id(i.r, i.t.key))]);
  const said = moving.map((m) => { const t = m.r.q?.tickets?.[m.key]; return t?.flaky ? { ...m, text: `${m.text}; ${flakyWords(t.flaky)}` } : m; });
  const own = batches.flatMap((r) => Object.values(r.q?.tickets ?? {})
    .filter((t) => t.flaky && !t.merged_at && !['parked', 'failed'].includes(t.state) && openRepairPr(t) != null && !shown.has(id(r, t.key)))
    .map((t) => ({ r, key: t.key, pr: openRepairPr(t), text: flakyWords(t.flaky) })));
  return [...said, ...own];
}
// Whether a repair kept for a flake is over: merged, done by another PR, or done with its PR closed.
const keptOver = (t) => !!t.merged_at || !!t.done_by || t.pr_status?.state === 'MERGED'
  || (t.state === 'done' && (t.result?.pr ?? t.draft_pr) != null && openRepairPr(t) == null);
// Every other repair kept for a flake that is not over, as { r, key, pr, text }, `pr` null where none is
// open: one queued, running or done with no PR, or one parked under a grouped line, a session's claim or a
// not-now. `said` is what says the words already, as { r, key }: the `moving` rows and the repairs' own items.
export function flakyKept(batches, said) {
  return batches.flatMap((r) => Object.values(r.q?.tickets ?? {})
    .filter((t) => t.flaky && !keptOver(t) && !said.some((x) => x.r.slug === r.slug && x.key === t.key))
    .map((t) => ({ r, key: t.key, pr: openRepairPr(t), text: flakyWords(t.flaky) })));
}
// needs-you's line for them, each naming its batch unless the list is of one (`named`).
export const flakyKeptText = (rows, named) => (rows ?? []).map((m) => ` Kept for a flaky check: ${m.key}${named ? '' : ` (${m.r.name})`}${m.pr == null ? '' : `, PR #${m.pr}`}, ${m.text}.`).join('');
