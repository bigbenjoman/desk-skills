// A batch's promotion or epic PR (base → default branch) opened as a draft: what pass.mjs does for
// pass/promotion-pr.mjs decidePromotion's open-draft-promotion action. A feature-mode batch opens its
// promotion PR on its first pass, so the feature has one PR to be reviewed by as it is built; it is tried
// once and recorded on the queue as `promotion` ({pr, url} or {pr: null, why}): a refusal is reported and
// the batch carries on without it. The base gate marks it ready; merging it is the person's. An epic PR
// opens once every child has merged, so nothing lands on the default branch without it, and it is tried
// again each pass.
import * as E from '../desk-env.mjs';
import { openingCommit } from '../base-sync.mjs';
import { mergeCommand } from '../gate.mjs';

const lastLine = (s) => String(s ?? '').trim().split('\n').pop();

// The number of the open PR from `base` into `source`, or null with none; throws where the PRs could not
// be listed. Taken from the pass's open list as GitHub has it now (`lists()`, pr-lists.mjs openNow), since
// a due epic PR that may not be opened yet is looked for on every pass; a pass with no tick (`lists()`
// null) lists them itself.
export function openPromotionPr({ repo, base, source, lists, shOut }) {
  const l = lists();
  if (l) return l.openNow().prs.find((p) => p.headRefName === base && p.baseRefName === source && !p.isCrossRepository)?.number ?? null;
  const r = shOut('gh', ['pr', 'list', '--repo', repo, '--head', base, '--base', source, '--state', 'open', '--json', 'number', '--jq', '.[0].number'], { keep: false });
  if (!r.ok) throw new Error(r.out);
  return /^\d+$/.test(r.out) ? Number(r.out) : null;
}

// Opens it, or records why not. `carry` is recorded with it and `title` is its title. `path` is the base
// worktree, `epic` and `feature` the batch's, `push` its §3 base-push grant ({ perm, key, ok }), `slot` the
// base's preview-build unit (preview-slot.mjs baseSyncSlot), `create(args, waiver, label, opened)` pass.mjs
// labelledCreate, `keepSlot(unit, pr)` puts the PR's number on a unit, `record(promotion)` writes the queue,
// `line` adds to the batch base's report and `wait` says what waits on the person. `openPerm` and `commit`
// are given by the suite alone.
export function openPromotion({ path, carry, title, epic, feature, repo, base, source, sliceSize, push, slot, lists, shOut, create, keepSlot, record: write, line, wait,
  openPerm = E.permission('pr-open'), commit = openingCommit }) {
  const record = (p) => write({ ...carry, ...p, at: new Date().toISOString() });
  const asEpic = !feature;
  const label = asEpic ? 'epic PR' : 'promotion PR';
  const waiver = E.ticketlessLabelFor(epic ?? '');
  const prTitle = epic ? title : E.ticketlessTitle(title.replace(/^Feature: /, ''), { type: 'feat' });
  const notOpened = (why) => {
    record({ pr: null, why });
    wait(`${label}: not opened — ${why}. ${asEpic ? `Every child has merged into ${base}, and nothing lands on ${source} until it is open` : 'The batch carries on without it'}: open it by hand ` +
      `(gh pr create --repo ${repo} --draft --base ${source} --head ${base} --title "${prTitle}"${!epic && waiver?.label ? ` --label ${waiver.label}` : ''}), then record it: queue.mjs set-batch promotion.pr=<number>`);
  };
  // DS-1246 AC5: a list read that failed, a held one (exit 75) included, is unread, never "none open":
  // nothing is committed, created or recorded, and a later pass reads it again.
  let existing;
  try { existing = openPromotionPr({ repo, base, source, lists, shOut }); } catch (e) {
    line(`${label}: not opened this pass — its PRs could not be listed (${lastLine(e?.message ?? e)}); nothing pushed or recorded, and a later pass reads them again`);
    return;
  }
  if (existing != null) {
    record({ pr: existing, url: `https://github.com/${repo}/pull/${existing}` });
    line(`${label} #${existing} (${base} → ${source}) was already open: recorded`);
    return;
  }
  if (openPerm !== 'yes') { notOpened(`config §3 ${E.permissionKey('pr-open')} is "${openPerm}"`); return; }
  const c = commit({ path, base, branch: source, push: push.ok, message: `${epic ?? 'feature'}: open the promotion PR for ${base}`, slot });
  // Another build holds the preview-build slot: nothing was pushed or recorded, so a later pass opens it.
  if (!c.ok && c.reason === 'slot') {
    line(`${label}: not opened this pass — ${c.why}; nothing pushed, and a later pass opens it`);
    return;
  }
  if (!c.ok) {
    notOpened(c.reason === 'permission'
      ? `${base} has no commits beyond ${source}, and the empty commit a PR needs is a push config §3 ${push.key} ("${push.perm}") does not grant${push.perm === 'ask' ? ' without AUTOPILOT_BASE_PUSH_APPROVED=1' : ''}`
      : c.why);
    return;
  }
  // The PR has no number until it is open.
  const pinned = `pinned to its head (\`${mergeCommand('<n>', repo, { method: 'merge' })}\`)`;
  const body = asEpic ? [
    `Epic PR for ${epic}: every child the batch merged into \`${base}\`, landing on \`${source}\` as one change.`,
    '',
    `It stays draft until a review worker's review is clean at its head, then leaves draft, and the merge driver merges it once it is green, as it merges a child (config §3 pr-merge-green). A §4 Merge hold it touches, or one its children carried, leaves the merge to a person, ${pinned}.`,
  ].join('\n') : [
    `Promotion PR for ${epic ?? 'this feature'}: everything the batch merges into \`${base}\`, landing on \`${source}\` as one feature.`,
    '',
    `It stays draft while the batch runs. Each time ${sliceSize} children have merged into \`${base}\` since the last promotion, a child labelled \`milestone\` merges, or the last child merges, the base gate merges \`${source}\` in and runs every acceptance spec and the repo's Typecheck, Lint and Unit tests there, and marks it ready only when they pass. Merging it is a person's call, ${pinned}; once it merges, the next promotion PR opens for the children still to come.`,
  ].join('\n');
  // A promotion PR for no epic key carries §4 Ticketless PR label, as a repair does (pushDraft). Whether a
  // failed create opened it anyway is always read live: a write has just been tried.
  let unlisted = null;
  const made = create(['pr', 'create', '--repo', repo, '--draft', '--base', source, '--head', base, '--title', prTitle, '--body', body], waiver, label, () => {
    const r = shOut('gh', ['pr', 'list', '--repo', repo, '--head', base, '--base', source, '--state', 'open', '--json', 'url', '-q', '.[0].url'], { keep: false });
    if (!r.ok) unlisted = lastLine(r.out);
    return r;
  });
  // DS-1246 AC5: a failed create whose recovery read was unread may have opened it anyway, so it is not
  // recorded as unopened: a later pass lists its PRs again.
  if (!made.ok && unlisted != null) {
    line(`${label}: not recorded this pass — gh pr create failed (${lastLine(made.out)}), and its PRs could not be listed to see whether it opened (${unlisted}); a later pass reads them again`);
    return;
  }
  const url = /https?:\/\/\S+\/pull\/\d+/.exec(made.out)?.[0];
  if (!made.ok || !url) { notOpened(`gh pr create failed: ${made.out.split('\n').filter(Boolean).pop() ?? 'no output'}`); return; }
  const n = Number(/\/pull\/(\d+)/.exec(url)[1]);
  record({ pr: n, url });
  // The opening commit's unit was taken under the branch; the base's later pushes take it by the PR.
  if (c.unit) keepSlot(c.unit, n);
  line(`${label} #${n} opened as a draft, ${base} → ${source}${c.pushed ? ` (after an empty commit pushed to ${base}, which had none beyond ${source})` : ''}: ${url}`);
}
