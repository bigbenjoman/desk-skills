// What a follow-step run found, recorded on its ticket and said on its PR, for pass.mjs's follow steps.
import { followComment, followFound, followNews, followWrite, foundText, harvestFollow, runName, uncheckedRun } from '../follow-steps.mjs';
import { noteRefused } from '../health.mjs';
import { refusedLine } from './ctx.mjs';
import { clearSession } from './follow-session.mjs';

// Reads ended run `a.run` of ticket `t` (key `a.key`), a checker's or a desk session's, whose scratch folder
// goes first, and hands what it found to `record(a, results, cost)`. One the usage limit stopped, or whose
// login was refused, records nothing: `clear()` takes the run off the ticket, so a later pass starts another.
export function harvestRun(a, { dry, t, state, queue, out, clear, record }) {
  const who = runName(a.run);
  if (dry) { out.push(`${a.key} follow steps (dry run): would record what its ${who} found`); return; }
  out.push(...clearSession(state, a.key, a.run));
  const { unwritten, ...r } = harvestFollow(a.run, { t, queue });
  out.push(...unwritten);
  if (r.limit) {
    clear();
    out.push(`${a.key} follow steps: its ${who} stopped at the usage limit, so nothing was recorded; a later pass starts another`);
    return;
  }
  if (r.refused) {
    if (a.run.login_dir) noteRefused(state, a.run.login_dir, { at: r.at, why: r.refused });
    clear();
    out.push(`${a.key} follow steps: its ${who}'s login${a.run.login ? ` ${a.run.login}` : ''} was refused (${r.refused}), so nothing was recorded; a later pass starts another once that login passes its health check`);
    return;
  }
  record(a, r.error ? uncheckedRun(a.run, r.error, r.said) : r.results, r.cost);
}

// Records what run `a.run` found, `results` (one per step), on ticket `t` (key `a.key`), and clears follow_run.
//   apply(args, when)  makes one queue write where `when` holds, -> { ok, skipped, why }
//   flush()            writes the queue, -> { ok, skipped }
//   mayComment, row    whether config §3 lets desk comment on the PR, and that row's name
//   comment(n, body)   comments on PR #n, -> { ok, out }
//   files              whether the pass finds or files a ticket for a failed step (pass/follow-fixes.mjs)
//   report, out        the pass's report and this step's lines
export function recordFollow(a, results, { t, cost = null, apply, flush, mayComment, row, comment, files = false, report, out }) {
  const at = new Date().toISOString();
  const n = t.result?.pr;
  const found = followFound(t, results, { at, cost });
  // Refused or skipped, follow_run stays, and the next pass reads the run again.
  const { left, fields, when } = followWrite(t, found, at);
  const args = ['set', a.key, ...fields];
  const w = apply(args, when);
  const f = w.ok && !w.skipped ? flush() : null;
  if (!f?.ok || f.skipped.includes(a.key)) {
    if (!w.ok) report.failed.push(refusedLine(args, 'not recorded', w.why));
    out.push(`${a.key} follow steps: what its ${runName(a.run)} found was not recorded (${f && !f.ok ? 'the queue write was refused' : 'the ticket changed since it was read'}); the next pass reads it again`);
    return;
  }
  const done = followNews(t, found);
  let told = '';
  if (!done.length) { /* nothing settled to say */ } else if (n == null) told = '; it has no PR to comment on';
  else if (!mayComment) told = `; not said on PR #${n}, as config §3 ${row} is not "yes"`;
  else {
    const c = comment(n, followComment(a.key, done, { left: left.length > 0, files }));
    told = c.ok ? `; said on PR #${n}` : `; its comment on PR #${n} was not posted (${c.out.split('\n').pop()})`;
  }
  out.push(`${a.key} follow steps: ${a.run.report ? `${results[0].found}; its follow-step checks` : `its ${runName(a.run)}`} ${foundText(found, { files })}${told}`);
}
