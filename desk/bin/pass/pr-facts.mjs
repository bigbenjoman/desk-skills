// What a pass reads of a PR, and confirms before writing to it, with the machine's mirror reads on
// (mirror/reads.mjs). Draft and parked PR facts come from the GitHub mirror's copy: one too old is
// unread for this pass, a refresh asked and nothing read from GitHub; only a mirror that is down reads
// live, marked degraded in the call log, and a draft read before an undraft (draft, below). A read of a body or comments that decides no write (memo) is
// answered from the mirror where the relay is in events mode and the copy is fresh, its comments whole
// and not dirty (reads.mjs textRead); else, in polling mode too, it is read live. Before a PR is marked
// ready, closed, reopened or has its branch updated, one live read says whether it still should be, and
// after any write the mirror is told, so the next read by any process waits for a copy that shows it.
// With mirror reads off every read is as the pass made it before, and no confirming read is added.
import { CONFIRM_ENV, beforeWrite, confirmPr } from '../gh-confirm.mjs';
import { githubHandle, sameRepo } from '../desk-env.mjs';
import { touch } from '../mirror/client.mjs';
import { FRESH_MS, degradedRun, draftWindowMs, listRead, prRead, readMode, readsOn, textRead } from '../mirror/reads.mjs';
import { readPrs, slugOf } from '../mirror/store.mjs';
import { FRESH_PR_FIELDS, prViewOf, pushedBranch } from '../pr-reads.mjs';
import { prCopy, tickView, UNDRAFT_FIELDS } from './pr-read.mjs';

const parse = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
// The numbers of the mirror's open PRs on `branch`, newest first.
const openOn = (slug, branch) => Object.values(readPrs(slug)?.prs ?? {}).filter((e) => e?.value?.state === 'OPEN' && e.value.head_ref === branch)
  .map((e) => e.value.number).sort((a, b) => b - a);

const PR_WRITES = new Set(['ready', 'close', 'reopen', 'update-branch', 'edit', 'comment', 'merge', 'review']);

// The PRs of `slug` a command that succeeded wrote to: the one a gh pr write names, or the mirror's
// open PRs on the branch a git push names.
export function writtenPrs(slug, cmd, args) {
  if (cmd === 'gh') return args[0] === 'pr' && PR_WRITES.has(args[1]) && /^\d+$/.test(String(args[2])) ? [Number(args[2])] : [];
  if (cmd !== 'git' || !args.includes('push')) return [];
  return openOn(slug, pushedBranch(args));
}

// What `gh args` prints where it is a `gh pr view` of `repo` asking for a body or comments that the
// mirror answers (reads.mjs textRead), as gh prints it; else undefined, and it is run. `viewer()` is the
// login gh is signed in as (§1 GitHub handle), which a comment's viewerDidAuthor is read against.
export function textAnswer(repo, args, { viewer = handle, ...opts } = {}) {
  const p = prViewOf(args);
  if (!p || !p.fields.some((f) => FRESH_PR_FIELDS.has(f))) return undefined;
  const [r, n] = p.key.split('#');
  if (!sameRepo(r, repo)) return undefined;
  const v = textRead(r, Number(n), p.fields, { viewer: p.fields.includes('comments') ? viewer() : null, ...opts });
  if (!v) return undefined;
  if (p.jq) return typeof v[p.jq] === 'string' ? v[p.jq] : undefined;
  return JSON.stringify(v);
}
function handle() { try { return githubHandle() || null; } catch { return null; } }

// `run(args, opts)` runs `gh args` as the pass does, giving { ok, out }. `repo` is read at each call.
export function prFacts({ repo, run }) {
  const gh = (args, opts) => { const r = run(args, opts); return r.ok ? r.out : ''; };
  // `run` as gh-confirm.mjs's reads call it: a fresh read, never a kept or mirrored answer.
  const viaPass = (cmd, args, { env }) => { const r = run(args, { env, fresh: true }); return { status: r.ok ? 0 : 1, stdout: r.out }; };
  // `unread(why)` is called where a read gives null.
  const viewed = (n, fields, opts, unread = () => {}) => {
    const r = run(['pr', 'view', String(n), '--repo', repo(), '--json', fields], opts), v = r.ok ? parse(r.out) : null;
    if (!v) unread(r.ok ? 'GitHub gave no answer' : r.out);
    return v;
  };
  // PR n from one confirming read, as confirmPr gives it, or null unread.
  const confirmed = (n, reviews, unread = () => {}) => {
    let last = null;
    const g = confirmPr(repo(), n, { reviews, run: (...x) => (last = viaPass(...x)) });
    if (g?.state && g.head) return g;
    unread(last?.status ? last.stdout : 'GitHub gave no state or head for it');
    return null;
  };
  // PR n's mirror view, or live `gh pr view --json fields`. Throws where neither gives it, so a
  // condition read from it is unread rather than false.
  const view = (n, fields, { checks = false } = {}) => {
    // A copy holding only the first of the PR's checks still answers for its state and reviews.
    const m = prCopy(repo(), n, { checks });
    if (m.source === 'mirror') return m.view;
    if (m.source !== 'live') throw new Error(`PR #${n} is unread this pass: ${m.why}`);
    const v = viewed(n, fields, degradedRun(m.mode));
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
    // The pass's kept PR reads (pr-reads.mjs), or, with mirror reads on, none but a body or comments
    // the mirror answers (textAnswer): every command that succeeds then tells the mirror what it wrote.
    memo(kept) {
      if (!readsOn()) return kept;
      return {
        before: (cmd, args) => (cmd === 'gh' ? textAnswer(repo(), args) : undefined),
        after: (cmd, args) => {
          try { writtenPrs(slugOf(repo()), cmd, args).forEach(wrote); } catch { /* the mirror's next cycle reads it anyway */ }
        },
        clear: () => {},
      };
    },
    // A draft as pass/undraft.mjs reads it, or null unread. From the mirror, its body and comments are
    // read through `run` (the pass's, which answers them as memo does), and `mirrored` tells stuckCall (../undraft.mjs) to read no run for a check still inside its
    // pending limit. With mirror reads off it is the supervisor tick's read (`tick`) where that holds it.
    // A down mirror reads live: the tick's read would add a head check to the confirming read.
    // The mirror's copy may be as old as its own cadence leaves it (reads.mjs draftWindowMs). One past that, one
    // a newer copy was asked for since, or one past FRESH_MS at another head than the tick's is read live, as
    // a confirming read, so a draft never waits on the mirror. `unread(why)` is called where it gives null.
    // `live` reads it so whatever copy there is.
    draft(n, tick, unread = () => {}, { live = false } = {}) {
      const read = (fields, opts) => viewed(n, fields, opts, unread);
      const confirming = () => read(UNDRAFT_FIELDS, { env: { ...process.env, ...CONFIRM_ENV }, fresh: true });
      if (live) return confirming();
      const m = prRead(repo(), n, { maxAgeMs: draftWindowMs(repo()) });
      if (m.source === 'gone') { unread(m.why); return null; }
      if (m.source === 'live' && m.mode === 'off') tick?.topUp?.([n]);
      if (m.source === 'live') return (m.mode === 'off' ? tickView(tick, n, UNDRAFT_FIELDS) : null) ?? read(UNDRAFT_FIELDS, degradedRun(m.mode));
      const ticked = tick?.get?.(Number(n))?.headRefOid;
      const moved = m.source === 'mirror' && ticked && ticked !== m.view.headRefOid && !(Date.now() - Date.parse(m.fetched_at) <= FRESH_MS);
      if (m.source === 'unread' || moved) return confirming();
      const text = read('body,comments');
      return text ? { ...m.view, ...text, mirrored: true } : null;
    },
    // Open PR n's head and reviews, from one confirming read (never the mirror's or the tick's copy),
    // or null where it is unread, merged or closed. With mirror reads off an earlier pass's read stands
    // while GitHub has just said the PR is unchanged since (`proven`): a draft whose review tries are
    // spent is asked for them every pass. `unread(why)` is called where the read failed, not for one that
    // shows the PR merged or closed.
    liveReviews(n, unread = () => {}) {
      if (!readsOn()) {
        const v = viewed(n, 'state,headRefOid,reviews', { proven: true }, unread);
        if (v && !(v.state && v.headRefOid)) unread('GitHub gave no state or head for it');
        return v?.state === 'OPEN' && v.headRefOid ? { headRefOid: v.headRefOid, reviews: v.reviews ?? [] } : null;
      }
      const g = confirmed(n, true, unread);
      return g?.state === 'OPEN' ? { headRefOid: g.head, reviews: g.reviews ?? [] } : null;
    },
    // The readers a parked ticket's condition is checked with (clears-when.mjs checkCond), over `live`,
    // which answers with mirror reads off and for another repo. Its checks reader is `live`'s own
    // (pr-read.mjs checksView), which reads the mirror itself.
    parked(live) {
      const mirrored = (other) => readMode().mode !== 'off' && (other == null || other === repo());
      return {
        pr: (n, other) => (mirrored(other) ? view(n, 'state,isDraft,mergedAt') : live.pr(n, other)),
        reviews: (n) => (mirrored() ? view(n, 'headRefOid,reviews') : live.reviews(n)),
      };
    },
    // `view` for a caller outside this file (intake.mjs readThrough).
    view,
    // PR n's state, or null unread. `opts` go with a live read: `proven` for a step that asks it every pass.
    state(n, opts) {
      if (readMode().mode !== 'off') { try { return view(n, 'state').state ?? null; } catch { return null; } }
      return gh(['pr', 'view', String(n), '--repo', repo(), '--json', 'state', '--jq', '.state'], opts) || null;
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
        const l = listRead(repo(), { head: branch });
        const n = l.source === 'mirror' ? l.list[0]?.number : null;
        if (n == null) return null;
        try { return view(n, fields, { checks: true }); } catch { return null; }
      }
      const { mode } = readMode();
      return parse(gh(['pr', 'list', '--repo', repo(), '--head', branch, '--state', 'open', '--json', fields, '-q', '.[0]'], degradedRun(mode)) || 'null');
    },
    // With mirror reads on, the one live read before `write` to PR n: why not to make it, or null.
    // `unread(why)` is called where that read failed, with its own reason.
    confirm(write, n, { head = null, seen = null, reviews = null } = {}, unread) {
      if (readMode().mode === 'off') return null;
      const c = beforeWrite({ kind: write, repo: repo(), pr: n, sha: head, seen, reviews, read: () => confirmed(n, !!reviews, unread) });
      return c.code === 0 ? null : c.line.slice(c.line.indexOf('\t') + 1);
    },
    // `go()` once the confirming read allows `write` to PR `a.pr`; else a refusal shaped as shOut's.
    write(write, a, go, unread) {
      const why = this.confirm(write, a.pr, a, unread);
      return why ? { ok: false, skipped: true, out: `skipped after its live read: ${why}` } : go();
    },
  };
}
