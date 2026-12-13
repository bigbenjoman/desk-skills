// Where pass.mjs readPrStatus takes a PR's view from. A PR the supervisor tick's batched read covers
// (pr-status-batch.mjs) is answered from it with no GitHub read. One read `finished` (the ms its worker
// finished), just after its worker finished, is not: it may have pushed since the tick, so the PR is
// dropped from the tick's read for the rest of the pass. Any other is read from the GitHub mirror's copy
// with mirror reads on (mirror/reads.mjs), one too old to decide on unread this pass (null, as a failed
// read is) while a fresh one is asked of the mirror, and so is a `finished` read's copy fetched before
// its worker finished, which may predate its push; else live, under DESK_GH_MIRROR=degraded with the
// mirror down. Only a live read of GitHub keys the PR's kept review threads (`copied` false): the tick's
// read and the mirror's copy may each predate a reply, which a thread read from their fingerprint would
// miss, then resolve the thread.
import { logWrittenAt } from '../desk-q-audit.mjs';
import { latestPerCheck, normaliseRollup } from '../gate.mjs';
import { DEGRADED_ENV, prRead } from '../mirror/reads.mjs';

// When ticket `key`'s worker finished, for a `finished` read: its log's last write, else 0 (unknown:
// any copy fresh enough is taken).
export const finishedAt = (state, key) => logWrittenAt(state, key) ?? 0;

// PR #n's view as { v, copied, live }, or null for a failed or unread read. `tick` is the tick's reads
// by PR number, `before(args)` the pass's own earlier answer to `gh args` (undefined for none: a read
// this pass already made is not a live read to compare), and `run(args, opts)` runs `gh args`, opts
// carrying the degraded mirror's env. `unread` is called where the mirror's copy is unread, so a caller
// can tell that from a failed read. `gone` is called with the mirror's reason where its copy is GitHub
// saying it has no such PR: a failed read, as a live one would be, never unread (a refresh would only
// store the same answer).
export function prView(n, { repo, args, tick, before, run, finished = null, unread = null, gone = null }) {
  if (finished != null) tick.delete(Number(n));
  const fromTick = tick.get(Number(n));
  if (fromTick) return { v: fromTick, copied: true, live: false };
  const m = prRead(repo, n, { since: finished });
  if (m.source === 'unread') { unread?.(); return null; }
  if (m.source === 'gone') { gone?.(m.why); return null; }
  if (m.source === 'mirror') return { v: m.view, copied: true, live: false };
  const live = before(args) === undefined;
  const raw = run(args, m.mode === 'degraded' ? { env: { ...process.env, ...DEGRADED_ENV } } : {});
  try { return { v: JSON.parse(raw), copied: false, live }; } catch { return null; }
}

// PR #n's checks for a clears-when checks-pass (clears-when.mjs checkCond): { headRefOid, checks, read },
// checks the latest run of each, as the gate reads them (gate.mjs latestPerCheck). With mirror reads on
// they are the mirror's copy (`read` 'mirror'); a copy too old to decide on is { unread: why }, a fresh
// one asked of the mirror and nothing read live, so the condition stays uncleared this pass. Else
// `run(opts)` reads `gh pr view n --json headRefOid,statusCheckRollup` (`read` 'live'), under
// DESK_GH_MIRROR=degraded with the mirror down. Throws where GitHub has no such PR, as a live read would.
export function checksView(n, { repo, run }) {
  const m = prRead(repo, n);
  if (m.source === 'unread') return { unread: m.why };
  if (m.source === 'gone') throw new Error(`gh pr view ${n}: ${m.why}`);
  const v = m.source === 'mirror' ? m.view : JSON.parse(run(m.mode === 'degraded' ? { env: { ...process.env, ...DEGRADED_ENV } } : {}));
  return { headRefOid: v?.headRefOid, checks: latestPerCheck(normaliseRollup(v?.statusCheckRollup)), read: m.source === 'mirror' ? 'mirror' : 'live' };
}
