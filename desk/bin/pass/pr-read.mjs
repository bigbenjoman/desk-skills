// Where pass.mjs readPrStatus takes a PR's view from. A PR the supervisor tick's batched read covers
// (pr-status-batch.mjs) is answered from it with no GitHub read. One read `finished` (the ms its worker
// finished), just after its worker finished, is not: it may have pushed since the tick, so the PR is
// dropped from the tick's read for the rest of the pass. Any other is read from the GitHub mirror's copy
// with mirror reads on (mirror/reads.mjs), one too old to decide on unread this pass (null, as a failed
// read is) while a fresh one is asked of the mirror, and so is a `finished` read's copy fetched before
// its worker finished, which may predate its push; else live, under DESK_GH_MIRROR=degraded with the
// mirror down. Every read's head and updatedAt key the PR's kept review threads (pass.mjs
// PR_FINGERPRINTS), the tick's and the mirror's too: a kept thread read is then at most as old as the
// tick, and the two steps that resolve a thread (pass/fix-tries.mjs settle-worked and answer-addressed)
// read the threads live first (`feedback`'s `fresh`), as a copy may predate a reply.
//
// The pass's other `gh pr view` reads take the fields the tick holds from it (tickAnswer), and the
// undraft step's read of a draft its body and comments too (tickView): with N open ticket PRs a pass
// makes the tick's one batched read and no per-PR view. An undraft decided on the tick's read
// confirms the head live before it marks the PR ready (headMoved): that read decides a write.
import { logWrittenAt } from '../desk-q-audit.mjs';
import { latestPerCheck, normaliseRollup } from '../gate.mjs';
import { DEGRADED_MS, degradedRun, prRead, viewOf } from '../mirror/reads.mjs';
import { asksPast, readRequest, slugOf, storedPr } from '../mirror/store.mjs';
import { shadowRead } from '../mirror/shadow.mjs';
import { VIEW_FIELDS } from '../pr-status-batch.mjs';
import { branchPrOf } from './pr-lists.mjs';
import { FRESH_PR_FIELDS, prViewOf, prWritten, pushedBranch } from '../pr-reads.mjs';

// The supervisor tick's reads as a pass holds them: a Map of PR number to view, which `topUp(numbers)`
// adds to. A PR the tick lacks (opened since it, or dropped by the pass's own write) is read by `read`
// (pr-status-batch.mjs readStatuses, giving { views }) in one query with every other PR dropped so far, in
// place of a `gh pr view` for each step that reads one. `read` null adds none: the pass reads live. A
// number that query did not give is not asked for again, and is read live.
export class PrTick extends Map {
  constructor(views, read = null) {
    super();
    this.dropped = new Set();
    this.unread = new Set();
    this.read = read;
    for (const [n, v] of views) this.set(n, v);
  }
  delete(n) { if (this.has(n)) this.dropped.add(n); return super.delete(n); }
  clear() { for (const n of this.keys()) this.dropped.add(n); super.clear(); }
  // Whether every one of `numbers` is held after it.
  topUp(numbers) {
    const want = numbers.map(Number).filter((n) => !this.has(n));
    if (!want.length) return true;
    if (!this.read || want.some((n) => this.unread.has(n))) return false;
    const ask = [...new Set([...want, ...this.dropped])].filter((n) => !this.unread.has(n));
    let views = {};
    try { views = this.read(ask)?.views ?? {}; } catch { /* unread: each is read live */ }
    for (const n of ask) {
      if (views[n]) this.set(n, views[n]); else this.unread.add(n);
      this.dropped.delete(n);
    }
    return want.every((n) => this.has(n));
  }
  // `numbers` read again now in one query, whatever the tick holds of them, for a step that acts on what
  // they show. Whether every one was; false, with nothing dropped, for a pass that reads live.
  again(numbers) {
    if (!this.read) return false;
    for (const n of numbers) this.delete(Number(n));
    return this.topUp(numbers);
  }
}

// Drops from `tick` each PR a push of `branch` moves: the one from it, and those into it, whose
// mergeability it changes. A view that names no branches may be either.
export function dropBranch(tick, branch) {
  for (const [n, v] of [...tick]) if (!v?.headRefName || v.headRefName === branch || v.baseRefName === branch) tick.delete(n);
}
// Drops from the supervisor tick's reads `tick` (pass.mjs PR_TICK) what a write `cmd args` may change:
// only the PR a gh write names (prWritten), the PRs of the branch a push names, or the PRs whose checks a
// rerun's run holds; none for a PR created, which the tick cannot hold; else every PR.
export function dropWritten(tick, cmd, args) {
  if (cmd === 'git') {
    const branch = pushedBranch(args);
    if (branch) dropBranch(tick, branch); else tick.clear();
    return;
  }
  if (args[0] === 'pr' && args[1] === 'create') return;
  if (args[0] === 'run' && args[1] === 'rerun' && /^\d+$/.test(String(args[2]))) {
    const on = [...tick].filter(([, v]) => (v?.statusCheckRollup ?? []).some((c) => String(c?.detailsUrl ?? '').includes(`/runs/${args[2]}/`)));
    if (on.length) { for (const [n] of on) tick.delete(n); return; }
  }
  const one = prWritten(args);
  if (one == null) tick.clear(); else tick.delete(one);
}

// base-sync.mjs syncBase's result `r`, after `clear(all)` drops the reads a push may have changed: a sync that
// pushed nothing (`pushed: false`, the base already holding the default branch) leaves every PR as it was, and
// one that pushed moved the base's own PRs alone (`all` false). A failed or recreating one may have moved any.
export function afterSync(r, clear) {
  if (r?.pushed !== false || r?.recreated) clear(r?.pushed !== true || !!r?.recreated);
  return r;
}

// `v`, or what `reread()` gives where `acts(v)` says a write may follow from it: a read that decides a
// write is made fresh, and one that decides none stands as read.
export const rereadWhere = (v, acts, reread) => (v && acts(v) ? reread() : v);

// The tick holds only a PR's last commit, where gh lists them all.
const NOT_FROM_TICK = new Set([...FRESH_PR_FIELDS, 'commits']);
// The view `fields` (gh's --json names) of PR `n` in the tick's reads, or null where the tick has no
// view of it holding every one.
const fromTick = (tick, n, fields) => {
  const v = tick.get(Number(n));
  return v && fields.every((f) => f in v) ? Object.fromEntries(fields.map((f) => [f, v[f]])) : null;
};
// The `gh pr view` of one of `repo`'s PRs that `cmd args` is, { n, fields, jq }, where a tick may answer
// it: none of its fields a body, comments or commits. Null for any other command.
const askedOf = (repo, cmd, args) => {
  const p = cmd === 'gh' ? prViewOf(args) : null;
  if (!p || p.fields.some((f) => NOT_FROM_TICK.has(f))) return null;
  const [r, n] = p.key.split('#');
  return r.toLowerCase() === String(repo).toLowerCase() ? { n: Number(n), fields: p.fields, jq: p.jq } : null;
};
// What `gh args` prints, answered from the tick's reads `tick` (readTick's map) for repo `repo`: a view
// (askedOf) whose fields the tick holds. Undefined for any other command, which is run, and for a read
// made with the mirror down (`opts`, degradedRun's env): that one is read live.
export function tickAnswer(tick, repo, cmd, args, opts) {
  if (!tick?.size || opts?.env?.DESK_GH_MIRROR === 'degraded') return undefined;
  const p = askedOf(repo, cmd, args);
  if (!p) return undefined;
  const v = fromTick(tick, p.n, p.fields);
  if (!v) return undefined;
  if (p.jq) return typeof v[p.jq] === 'string' ? v[p.jq] : undefined;
  return JSON.stringify(v);
}
// The PR of `repo` a `gh pr view` `args` reads, where the tick would answer it once it held that PR, or
// null: every field one the batched read gives (pr-status-batch.mjs VIEW_FIELDS).
export function tickable(repo, cmd, args) {
  const p = askedOf(repo, cmd, args);
  return p?.fields.every((f) => VIEW_FIELDS.has(f)) ? p.n : null;
}
// The pass's answer to `cmd args` without running it, or undefined: from what it read already (`own`,
// pr-reads.mjs), then the tick, then the reads kept between passes (`kept`, pr-changes.mjs, or null), then
// the tick with that PR read into it, then, for what none of those may answer (a body or comments), a kept
// read on a change read just made (`proven`). So a step that names nothing never reads an unchanged PR
// live: it must ask for that (`fresh`). `keep` false goes no further than the tick.
export function heldAnswer({ repo, own, tick, kept }, cmd, args, opts, keep) {
  const ticked = () => tickAnswer(tick, repo, cmd, args, opts);
  const had = own.before(cmd, args) ?? ticked();
  if (had !== undefined || !kept || !keep || cmd !== 'gh') return had;
  const stood = kept.before(args);
  if (stood !== undefined) return stood;
  const n = tickable(repo, cmd, args);
  const topped = n != null && tick.topUp([n]) ? ticked() : undefined;
  if (topped === undefined) return kept.before(args, { proven: true });
  kept.after(args, topped);
  return topped;
}
// The branch PR `n` is from, by the tick or else the pass's open list (`lists()`, pr-lists.mjs), or null.
export function branchIn(tick, lists, n) {
  try { return tick.get(n)?.headRefName ?? lists().open().prs.find((p) => p.number === n)?.headRefName ?? null; } catch { return null; }
}
// `decide(read)` of ticket `t`'s open PR from its branch (`read()` -> { number, ...fields } or null): on
// the tick's view first where it holds one, and again on a live read only where that would act, so no
// park is settled and no build rerun on a read up to TICK_MAX_MS old. With none in the tick, the branch's
// PR comes from the open list (`lists()`, null for a pass with no tick), and the live read is of that
// number, in a tick query: `run(args)` lists the branch on its own only where neither gives it.
export function onBranchPr({ repo, tick, lists, run }, t, fields, decide) {
  const listed = () => { try { const l = lists(); return l ? branchPrOf(l, t.branch) : null; } catch { return null; /* unlisted: read live */ } };
  const own = () => { try { return JSON.parse(run(['pr', 'list', '--repo', repo, '--head', t.branch, '--state', 'open', '--json', fields, '-q', '.[0]']) || 'null'); } catch { return null; } };
  const live = (n) => (n === '' ? null : (n != null && tick.again([n]) ? tickOnBranch(tick, t.branch, fields) : null) ?? own());
  const ticked = tickOnBranch(tick, t.branch, fields);
  const r = decide(ticked ? () => ticked : () => live(listed()));
  return r && ticked ? decide(() => live(ticked.number)) : r;
}
// The open PRs into `base` read live, [{ number, headRefOid, headRefName, body, url, author, statusCheckRollup, … }], for a step that
// acts on them; throws where they cannot be. For a pass with a tick they are its open list's as it is now
// (`lists()`), read again in one query, and by a fresh `read(what, args, opts)` where that gives none; with
// no tick (`lists()` null) they are a list of their own.
export function openPrsNow(base, { repo, tick, lists, read }) {
  const l = lists();
  if (!l) return JSON.parse(read('gh pr list', ['pr', 'list', '--repo', repo, '--state', 'open', '--base', base, '--limit', '100', '--json', 'number,headRefOid,headRefName,body,url,author,statusCheckRollup']));
  const listed = new Map(l.openNow().prs.filter((p) => p.baseRefName === base).map((p) => [p.number, p])), numbers = [...listed.keys()];
  tick.again(numbers);
  const one = (n) => JSON.parse(read(`gh pr view ${n}`, ['pr', 'view', String(n), '--repo', repo, '--json', 'state,headRefOid,statusCheckRollup'], { fresh: true }));
  return numbers.map((n) => ({ ...listed.get(n), ...(tick.get(n) ?? one(n)), number: n })).filter((p) => p.state === 'OPEN');
}
// GitHub's mergeability answer read again now for each of `asks` ([key, PR number]), { <key>: { mergeable,
// mergeState } }, one whose read fails left out: a mergeability wait about to be said, or said already,
// is read again first, as this pass's read of the PR can be an UNKNOWN GitHub has answered since
// (pass/deadlines.mjs mergeRecheck). One query for them all where the tick can ask, else `run(args)` each,
// fresh, as the PR status step's read of the same fields is kept for the pass.
export function mergeAnswers(asks, { repo, tick, run }) {
  const FIELDS = 'mergeable,mergeStateStatus', out = {};
  const again = asks.length > 0 && tick.again(asks.map(([, n]) => n));
  for (const [key, n] of asks) {
    let v = again ? tickFields(tick, n, FIELDS) : null;
    try { v ??= JSON.parse(run(['pr', 'view', String(n), '--repo', repo, '--json', FIELDS])); } catch { continue; }
    shadowRead({ repo, n, reader: 'pass', view: v });
    if (v && typeof v === 'object') out[key] = { mergeable: v.mergeable ?? null, mergeState: v.mergeStateStatus ?? null };
  }
  return out;
}
// The fields the undraft step reads of a draft (pass/undraft.mjs decideUndraft's `pr-view`).
export const UNDRAFT_FIELDS = 'headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus,body,reviews,comments,statusCheckRollup';
// The PRs whose undraft read came from the tick (tickView), for headMoved.
export const TICK_SERVED = new Set();
// The undraft step's view of draft PR `n` (`fields`, a comma list), body and comments included, from the
// tick's reads, or null where the tick holds none: read live then.
export function tickView(tick, n, fields) {
  const v = tickFields(tick, n, fields);
  if (v) TICK_SERVED.add(Number(n));
  return v;
}
// PR `n`'s `fields` (a comma list), body and comments included, from the tick's reads, or null where the
// tick holds none. Only a first look for a read that decides a write: the caller reads the PR again live
// before it acts on it (pass.mjs tickFirst and settleAcceptance).
export const tickFields = (tick, n, fields) => (tick?.size ? fromTick(tick, n, String(fields).split(',')) : null);
// The open PR from `branch` in the tick's reads, as `gh pr list --head <branch> --state open --json
// <fields> -q '.[0]'` prints it ({ number, ...fields }), or null where the tick holds no open PR from it:
// the tick covers only the ticket PRs it was asked for, so that is not "no PR", and the caller reads live.
export function tickOnBranch(tick, branch, fields) {
  if (!tick?.size || !branch) return null;
  const want = String(fields).split(',').filter((f) => f !== 'number');
  for (const [n, v] of tick) {
    if (v?.state !== 'OPEN' || v.headRefName !== branch) continue;
    const got = fromTick(tick, n, want);
    return got ? { number: n, ...got } : null;
  }
  return null;
}
// Before `gh pr ready` on a draft the undraft step read from the tick (`a`: { pr, head }), one fresh read
// of its head: `view(args)` is shOut. -> null to go on, or a refusal { ok: false, moved: true, out } where
// the head has moved, the PR is no longer a draft, or the read could not confirm either: it waits a pass.
// `unread(why)` is called for that last one alone.
export function headMoved(a, view, repo, unread = () => {}) {
  if (!a?.head || !TICK_SERVED.has(Number(a.pr))) return null;
  const r = view(['pr', 'view', String(a.pr), '--repo', repo, '--json', 'headRefOid,isDraft']);
  let v = null;
  try { v = r?.ok ? JSON.parse(r.out) : null; } catch { /* unread: it waits */ }
  if (!v?.headRefOid || typeof v.isDraft !== 'boolean') {
    unread(r?.ok ? 'GitHub gave no head or draft state for it' : r?.out);
    return { ok: false, moved: true, out: `its head could not be confirmed since the supervisor tick's read${r?.ok ? '' : ` (${String(r?.out ?? '').trim().split('\n').pop() || 'no answer'})`}` };
  }
  if (v.headRefOid !== a.head) return { ok: false, moved: true, out: `its head moved to ${String(v.headRefOid).slice(0, 12)} since the supervisor tick's read` };
  if (v.isDraft === false) return { ok: false, moved: true, out: 'it is out of draft already' };
  return null;
}

// When ticket `key`'s worker finished, for a `finished` read: its log's last write, else 0 (unknown:
// any copy fresh enough is taken).
export const finishedAt = (state, key) => logWrittenAt(state, key) ?? 0;

// PR #n's view as { v, copied, live }, or null for a failed or unread read. `tick` is the tick's reads
// by PR number, `before(args)` the pass's own earlier answer to `gh args` (undefined for none: a read
// this pass already made is not a live read to compare), and `run(args, opts)` runs `gh args`, opts
// carrying the degraded mirror's env. `unread` is called with why where the mirror's copy is unread, so a caller
// can tell that from a failed read. `gone` is called with the mirror's reason where its copy is GitHub
// saying it has no such PR: a failed read, as a live one would be, never unread (a refresh would only
// store the same answer). A PR the tick lacks is read into it with the others it lacks (PrTick topUp)
// before any is read live, one that `finished` included: that query is made after its worker's push.
export function prView(n, { repo, args, tick, before, run, finished = null, unread = null, gone = null }) {
  if (finished != null) tick.delete(Number(n));
  tick.topUp?.([Number(n)]);
  const fromTick = tick.get(Number(n));
  if (fromTick) return { v: fromTick, copied: true, live: false };
  const m = prRead(repo, n, { since: finished });
  if (m.source === 'unread') { unread?.(m.why); return null; }
  if (m.source === 'gone') { gone?.(m.why); return null; }
  if (m.source === 'mirror') return { v: m.view, copied: true, live: false };
  const live = before(args) === undefined;
  const raw = run(args, degradedRun(m.mode));
  try { return { v: JSON.parse(raw), copied: false, live }; } catch { return null; }
}

// prRead of PR #n for a parked ticket's condition. The mirror fetches a closed PR only when asked, so by
// the next pass its copy is past the open PRs' limit and would never be read: one that answered the last
// request is taken if fetched within DEGRADED_MS, unless `checks` is wanted and it holds only the first
// of them. Looked at before prRead asks for a newer one.
export function prCopy(repo, n, { checks = true } = {}) {
  const slug = slugOf(repo), kept = storedPr(slug, n)?.p;
  const shut = kept?.value?.state === 'CLOSED' && !asksPast(readRequest(slug, n), kept)
    && Date.now() - Date.parse(kept.fetched_at) <= DEGRADED_MS;
  const m = prRead(repo, n, { checks });
  if (m.source === 'unread' && shut && !(checks && kept.value.checks?.complete === false)) return { source: 'mirror', view: viewOf(kept.value) };
  return m;
}

// PR #n's checks for a clears-when checks-pass (clears-when.mjs checkCond): { headRefOid, checks },
// checks the latest run of each, as the gate reads them (gate.mjs latestPerCheck). With mirror reads on
// they are the mirror's copy; a copy too old to decide on is { unread: why }, a fresh
// one asked of the mirror and nothing read live, so the condition stays uncleared this pass. Else
// `run(opts)` reads `gh pr view n --json headRefOid,statusCheckRollup`, under
// DESK_GH_MIRROR=degraded with the mirror down. Throws where GitHub has no such PR, as a live read would.
export function checksView(n, { repo, run }) {
  const m = prCopy(repo, n);
  if (m.source === 'unread') return { unread: m.why };
  if (m.source === 'gone') throw new Error(`gh pr view ${n}: ${m.why}`);
  const v = m.source === 'mirror' ? m.view : JSON.parse(run(degradedRun(m.mode)));
  return { headRefOid: v?.headRefOid, checks: latestPerCheck(normaliseRollup(v?.statusCheckRollup)) };
}
