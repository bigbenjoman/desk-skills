// What a follow-step run found, recorded on its ticket and said on its PR, for pass.mjs's follow steps.
import { followComment, followFound, followNews, followWrite, foundText, runName } from '../follow-steps.mjs';
import { refusedLine } from './ctx.mjs';

// Records what run `a.run` found, `results` (one per step), on ticket `t` (key `a.key`), and clears follow_run.
//   apply(args, when)  makes one queue write where `when` holds, -> { ok, skipped, why }
//   flush()            writes the queue, -> { ok, skipped }
//   mayComment, row    whether config §3 lets desk comment on the PR, and that row's name
//   comment(n, body)   comments on PR #n, -> { ok, out }
//   report, out        the pass's report and this step's lines
export function recordFollow(a, results, { t, cost = null, apply, flush, mayComment, row, comment, report, out }) {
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
    const c = comment(n, followComment(a.key, done, { left: left.length > 0 }));
    told = c.ok ? `; said on PR #${n}` : `; its comment on PR #${n} was not posted (${c.out.split('\n').pop()})`;
  }
  out.push(`${a.key} follow steps: ${a.run.report ? `${results[0].found}; its follow-step checks` : `its ${runName(a.run)}`} ${foundText(found)}${told}`);
}
