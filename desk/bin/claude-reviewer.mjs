// One review call on a Claude login or an OpenCode Go subscription, the same with the codex lever on
// (desk-codex.mjs) and off (codex-exec.mjs's review form): the model it runs at, the diff its finder is
// given, what its tools may not read, and how a call that could not start there is said. `pick` is
// codex-login.mjs codexCallLogin's answer, its `runner` `claude`, and `say` prints one line on stderr.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeReviewCall } from './codex-exec.mjs';
import { CLAUDE_REVIEW_MODEL, askedModel } from './codex-login.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { GO } from './logins.mjs';
import { reviewWaitQuestion } from './review-wait.mjs';
import { credentialDenies } from './worker-endpoint.mjs';

// What a role configured `at` { model, effort } runs at there: Claude at CLAUDE_REVIEW_MODEL and the role's
// effort (Codex's `minimal` is not one of Claude's, whose lowest is `low`); Go at its subscription's model,
// named without its `opencode-go/`, with no effort of its own.
export const claudeRunAt = (pick, at) => (pick.sub.tool === GO ? { ...at, model: splitModel(pick.sub.model).model, effort: 'default' }
  : { ...at, model: CLAUDE_REVIEW_MODEL, effort: at.effort === 'minimal' ? 'low' : at.effort });

// A finder on claude has no shell, so it cannot run the git diff its brief names: the branch's diff
// from `base`, and each of its commits with its patch, are saved for it to Read, so a round from 2 on
// still reads only its brief's fix range, and the prompt says where.   -> { prompt, dir }
function withDiff(prompt, cd, base, say) {
  const noGit = 'You have no shell here, so you cannot run git';
  const bare = { prompt: `${prompt}\n\n${noGit}: read the changed files themselves.`, dir: null };
  if (!base) return bare;
  const dir = mkdtempSync(join(tmpdir(), 'review-diff-'));
  const branch = join(dir, 'branch.diff');
  const commits = join(dir, 'commits.patch');
  const git = (...a) => execFileSync('git', a, { cwd: cd ?? undefined, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    writeFileSync(branch, git('diff', `${base}...HEAD`));
    // --cc: a merge commit's patch is its combined diff, the hunks its conflict resolution wrote, which
    // a plain -p leaves out.
    writeFileSync(commits, git('log', '-p', '--cc', '--reverse', '--format=commit %H%n%n    %s%n', `${base}..HEAD`));
  } catch (e) { rmSync(dir, { recursive: true, force: true }); say(`the diff from ${base} could not be saved for the finder: ${e.message.split('\n')[0]}`); return bare; }
  return { prompt: `${prompt}\n\n${noGit}. Saved for you in place of the git commands the brief names:\n`
    + `- ${branch}: the output of \`git diff ${base}...HEAD\`, the whole branch.\n`
    + `- ${commits}: each commit of \`${base}..HEAD\`, oldest first, as \`commit <full SHA>\` and its patch (a merge commit's as the hunks its conflict resolution wrote).\n`
    + 'Where the brief names a range `<sha>..HEAD`, read only the commits after <sha> in the second file; where <sha> is not a commit in it (a base-branch commit, such as a merge base), or the brief names no such range, read the first. Then Read or Grep the files themselves.', dir };
}

// The call, its model and effort as claudeRunAt gives them; a `finder` is given the diff from `base`.
//   -> claudeReviewCall's result
export async function callClaudeReviewer(pick, { prompt, cd = null, base = null, finder = false, model, effort, timeout, say }) {
  const given = finder ? withDiff(prompt, cd, base, say) : { prompt, dir: null };
  const go = pick.sub.tool === GO ? { keyFile: pick.sub.dir, model: pick.sub.model } : null;
  try { return await claudeReviewCall({ prompt: given.prompt, cd, model, effort, deny: credentialDenies(go ? [go.keyFile] : []), env: pick.env, timeout, go }); }
  finally { if (given.dir) rmSync(given.dir, { recursive: true, force: true }); }
}

// Why the review waits after a call that could not start there, as one at its limit does, or null.
export function claudeCallWait(pick, r) {
  if (!r.error && !r.refused && !r.limit) return null;
  return `${pick.label}, ${r.error ? `could not start claude on ${askedModel(pick)} (${r.error})` : r.refused ? `could not start on ${askedModel(pick)}: ${r.refused}` : 'answered that it is at its usage limit (HTTP 429)'}`;
}
// Says that the call ran another model than it was asked for, or, where it finished, the models it ran.
export function sayClaudeModels(r, say) {
  if (r.mismatch) say(`claude ${r.mismatch}, the model this review asked for: this call failed (record the seat as died, "${r.mismatch}")`);
  else if (r.code === 0 && r.ran.length) say(`model confirmed: ${r.ran.join(' and ')}`);
}

// Says that the review waits: why, when it lifts (epoch seconds) where known, and the question a worker
// parks with, word for word, so the pass report and desk-q read it as a review waiting on its subscription
// (review-wait.mjs reviewWaitOf) and name the subscription and its reset.
export function sayReviewWait(pick, { why, until = null }, say) {
  say(`the review waits: ${why}, and desk reviews it on no other subscription, so no ${pick.runner ?? 'codex'} call ran`);
  if (until) say(`waits until ${new Date(until * 1000).toISOString()}`);
  if (pick.label) say(`park question: ${reviewWaitQuestion(pick.label, why)}`);
}
