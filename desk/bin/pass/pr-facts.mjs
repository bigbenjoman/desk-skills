// What a pass reads of a PR, and confirms before writing to it, with the machine's mirror reads on
// (mirror/reads.mjs). Draft and parked PR facts come from the GitHub mirror's copy: one too old is
// unread for this pass, a refresh asked and nothing read from GitHub; only a mirror that is down reads
// live, marked degraded in the call log. A body or comments are always read live. Before a PR is marked
// ready, closed, reopened or has its branch updated, one live read says whether it still should be, and
// after any write the mirror is told, so the next read by any process waits for a copy that shows it.
// With mirror reads off every read is as the pass made it before, and no confirming read is added.
import { latestPerCheck, normaliseRollup } from '../gate.mjs';
import { beforeWrite, confirmPr } from '../gh-confirm.mjs';
import { touch } from '../mirror/client.mjs';
import { DEGRADED_MS, degradedRun, prRead, readMode, readsOn, viewOf } from '../mirror/reads.mjs';
import { asksPast, readPrs, readRequest, slugOf, storedPr } from '../mirror/store.mjs';
import { tickView, UNDRAFT_FIELDS } from './pr-read.mjs';

const parse = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
// A PR view's checks as a parked ticket's condition reads them: the latest run of each.
const checksOf =(v) => ({ headRefOid: v?.headRefOid, checks: latestPerCheck(normaliseRollup(v?.statusCheckRollup)) });
// The numbers of the mirror's open PRs on `branch`, newest first.
const openOn = (slug, branch) => Object.values(readPrs(slug)?.prs ?? {}).filter((e) => e?.value?.state === 'OPEN' && e.value.head_ref === branch)
  .map((e) => e.value.number).sort((a, b) => b - a);

const PR_WRITES = new Set(['ready', 'close', 'reopen', 'update-branch', 'edit', 'comment', 'merge', 'review']);

// The PRs of `slug` a command that succeeded wrote to: the one a gh pr write names, or the mirror's
// open PRs on the branch a git push names.
export function writtenPrs(slug, cmd, args) {
  if (cmd === 'gh') return args[0] === 'pr' && PR_WRITES.has(args[1]) && /^\d+$/.test(String(args[2])) ? [Number(args[2])] : [];
  if (cmd !== 'git' || !args.includes('push')) return [];
  return openOn(slug, String(args.at(-1)).replace(/^.*:/, '').replace(/^refs\/heads\//, ''));
}

// `run(args, opts)` runs `gh args` as the pass does, giving { ok, out }. `repo` is read at each call.
export function prFacts({ repo, run }) {
  const gh = (args, opts) => { const r = run(args, opts); return r.ok ? r.out : ''; };
  // PR n's mirror view, or live `gh pr view --json fields`. Throws where neither gives it, so a
  // condition read from it is unread rather than false.
  const view = (n, fields, { checks = false } = {}) => {
    // The mirror fetches a closed PR only when asked, so by the next pass its copy is past the open
    // PRs' limit and would never be read: one that answered the last request is taken if fetched within
    // DEGRADED_MS. Looked at before prRead asks for a newer one.
    const slug = slugOf(repo()), kept = storedPr(slug, n)?.p;
    const shut = kept?.value?.state === 'CLOSED' && !asksPast(readRequest(slug, n), kept)
      && Date.now() - Date.parse(kept.fetched_at) <= DEGRADED_MS;
    const m = prRead(repo(), n, { checks });
    if (m.source === 'mirror') return m.view;
    // A copy holding only the first of the PR's checks still answers for its state and reviews.
    if (m.source === 'unread' && shut && !(checks && kept.value.checks?.complete === false)) return viewOf(kept.value);
    if (m.source !== 'live') throw new Error(`PR #${n} is unread this pass: ${m.why}`);
    const v = parse(gh(['pr', 'view', String(n), '--repo', repo(), '--json', fields], degradedRun(m.mode)));
    if (!v) throw new Error(`gh pr view ${n} failed`);
    return v;
  };
  // Tells the mirror PR n was written to, so no process reads the copy from before.
  const wrote = (n) => {
    if (!readsOn()) return;
    try { touch(slugOf(repo()), n, { why: 'a pass wrote to it' }); } catch { /* the mirror's next cycle reads it anyway */ }
  };
  return {
    wrote,
    // The pass's kept PR reads (pr-reads.mjs), or, with mirror reads on, none: every command that
    // succeeds then tells the mirror what it wrote.
    memo(kept) {
      if (!readsOn()) return kept;
      return {
        before: () => undefined,
        after: (cmd, args) => {
          try { writtenPrs(slugOf(repo()), cmd, args).forEach(wrote); } catch { /* the mirror's next cycle reads it anyway */ }
        },
        clear: () => {},
      };
    },
    // A draft as pass/undraft.mjs reads it, or null unread. From the mirror, its body and comments are
    // live, and `mirrored` tells stuckCall (../undraft.mjs) to read no run for a check still inside its
    // pending limit. With mirror reads off it is the supervisor tick's read (`tick`) where that holds it.
    // A down mirror reads live: the tick's read would add a head check to the confirming read.
    draft(n, tick) {
      const m = prRead(repo(), n);
      if (m.source === 'unread' || m.source === 'gone') return null;
      if (m.source === 'live') return (m.mode === 'off' ? tickView(tick, n, UNDRAFT_FIELDS) : null) ?? parse(gh(['pr', 'view', String(n), '--repo', repo(), '--json', UNDRAFT_FIELDS], degradedRun(m.mode)));
      const text = parse(gh(['pr', 'view', String(n), '--repo', repo(), '--json', 'body,comments']));
      return text ? { ...m.view, ...text, mirrored: true } : null;
    },
    // The readers a parked ticket's condition is checked with (clears-when.mjs checkCond), over `live`,
    // which answers with mirror reads off and for another repo.
    parked(live) {
      const mirrored = (other) => readMode().mode !== 'off' && (other == null || other === repo());
      return {
        pr: (n, other) => (mirrored(other) ? view(n, 'state,isDraft,mergedAt') : live.pr(n, other)),
        checks: (n) => {
          if (!mirrored()) return live.checks(n);
          return checksOf(view(n, 'headRefOid,statusCheckRollup', { checks: true }));
        },
        reviews: (n) => (mirrored() ? view(n, 'headRefOid,reviews') : live.reviews(n)),
      };
    },
    // PR n's state, or null unread.
    state(n) {
      if (readMode().mode !== 'off') { try { return view(n, 'state').state ?? null; } catch { return null; } }
      return gh(['pr', 'view', String(n), '--repo', repo(), '--json', 'state', '--jq', '.state']) || null;
    },
    // `decide(read)` of ticket `t`'s open PR from its branch, as `before` (pass.mjs onBranchPr) reads
    // it, but for a park clear with mirror reads on. A worker's exit classifies its park once, and its
    // PR may be too new for the mirror to hold.
    onBranch(t, fields, decide, { clear, before }) {
      if (!clear || readMode().mode === 'off') return before(t, fields, decide);
      return decide(() => this.openOf(t.branch, fields));
    },
    // The first open PR from `branch` with `fields`: the mirror's, or with it down a live read marked
    // degraded. Null for none or unread.
    openOf(branch, fields) {
      if (readMode().mode === 'on') {
        const n = openOn(slugOf(repo()), branch)[0];
        if (n == null) return null;
        try { return view(n, fields, { checks: true }); } catch { return null; }
      }
      const { mode } = readMode();
      return parse(gh(['pr', 'list', '--repo', repo(), '--head', branch, '--state', 'open', '--json', fields, '-q', '.[0]'], degradedRun(mode)) || 'null');
    },
    // With mirror reads on, the one live read before `write` to PR n: why not to make it, or null.
    confirm(write, n, { head = null, seen = null, reviews = null } = {}) {
      if (readMode().mode === 'off') return null;
      const viaPass = (cmd, args, { env }) => { const r = run(args, { env, fresh: true }); return { status: r.ok ? 0 : 1, stdout: r.out }; };
      const c = beforeWrite({ kind: write, repo: repo(), pr: n, sha: head, seen, reviews, read: (r, p) => confirmPr(r, p, { run: viaPass, reviews: !!reviews }) });
      return c.code === 0 ? null : c.line.slice(c.line.indexOf('\t') + 1);
    },
    // `go()` once the confirming read allows `write` to PR `a.pr`; else a refusal shaped as shOut's.
    write(write, a, go) {
      const why = this.confirm(write, a.pr, a);
      return why ? { ok: false, skipped: true, out: `skipped after its live read: ${why}` } : go();
    },
  };
}
