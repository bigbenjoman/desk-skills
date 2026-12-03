// The GitHub mirror's store: one folder per configured repo under the machine's mirror root, written
// only by the mirror daemon (mirror.mjs), read by anything.
//
//   <root>/mirror.json             { pid, started_at, cycle_at, on, commit }: the daemon now running
//   <root>/buckets.json            { <resource>: { limit, remaining, reset, at, resume_at } } from the
//                                  rate-limit headers of the mirror's own answers, the gh login's under
//                                  the resource's name and an App installation's as <resource>@<owner>
//   <root>/app.json                { at, available, why, repos: { <owner/name>: { via: 'app', installation }
//                                    | { via: 'login', why } } }: who the last cycle read each repo as
//   <root>/app-tokens.json         the App's installation tokens, mode 0600 (app-token.mjs)
//   <root>/<slug>/repo.json        { repo, etag, list_at, list_status, snapshot_at, snapshot_cost,
//                                    snapshot_calls, running }
//   <root>/<slug>/prs.json         { at, prs: { <n>: { value, fetched_at, source, fingerprint } } }
//   <root>/<slug>/seq              the repo's sequence number, bumped on every change to its PRs
//
// <root> is ~/.claude/desk/state/github (DESK_MIRROR_DIR overrides it). Every file is written whole
// through a temporary file and a rename, so a reader never sees half of one, and a write that fails
// leaves the file it would have replaced as it was.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import * as E from '../desk-env.mjs';
import { alive, writeJsonAtomic, writeTextAtomic } from '../dir-lock.mjs';

// The daemon's cadence: a cycle a minute; a repo's snapshot every cycle while any of its PRs has a
// check running, else every SNAPSHOT_IDLE_MS or when its open-PR list changes.
export const CYCLE_MS = 60 * 1000;
export const SNAPSHOT_IDLE_MS = 5 * 60 * 1000;
// A stored PR older than this, or one the daemon has not reconciled since it started, reads as stale.
export const STALE_MS = 3 * CYCLE_MS;

export const mirrorRoot = (env = process.env) => env.DESK_MIRROR_DIR || join(E.deskHome(), 'state', 'github');
export const repoDir = (slug, root = mirrorRoot()) => join(root, slug);

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const readMirror = (root = mirrorRoot()) => readJson(join(root, 'mirror.json'));
export const readBuckets = (root = mirrorRoot()) => readJson(join(root, 'buckets.json')) ?? {};
export const readApp = (root = mirrorRoot()) => readJson(join(root, 'app.json'));
export const readRepo = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'repo.json'));
export const readPrs = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'prs.json'));
export function readSeq(slug, root = mirrorRoot()) {
  try { return Number(readFileSync(join(repoDir(slug, root), 'seq'), 'utf8').trim()) || 0; } catch { return 0; }
}

export const writeMirror = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'mirror.json'), v);
export const writeBuckets = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'buckets.json'), v);
export const writeApp = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'app.json'), v);
export const writeRepo = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'repo.json'), v);
export const writePrs = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'prs.json'), v);
// -> the new sequence number.
export function bumpSeq(slug, root = mirrorRoot()) {
  const n = readSeq(slug, root) + 1;
  writeTextAtomic(join(repoDir(slug, root), 'seq'), `${n}\n`);
  return n;
}

const short = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 8);
// A PR's fingerprint, `<head>.<checks>.<reviews>.<threads>`: its head commit, then a short hash of each
// of its check rollup, its reviews and its review threads, so two reads of one PR differ exactly where
// one of those four did.
export function fingerprint(pr) {
  const checks = [pr?.checks?.state ?? null, pr?.checks?.complete ?? null,
    (pr?.checks?.contexts ?? []).map((c) => `${c.name}:${c.status}:${c.conclusion}`).sort()];
  const reviews = [pr?.review_decision ?? null, (pr?.reviews ?? []).map((r) => `${r.author}:${r.state}`).sort()];
  const threads = [pr?.threads?.total ?? null, pr?.threads?.unresolved ?? null, pr?.threads?.complete ?? null];
  return `${String(pr?.head_sha ?? '').slice(0, 12)}.${short(checks)}.${short(reviews)}.${short(threads)}`;
}

// A daemon that has marked no cycle for this long is gone, whatever its pid now names: a pid left in
// mirror.json from before a reboot may belong to another process.
export const HELD_MS = 10 * CYCLE_MS;
// Whether mirror.json's record `m` is a daemon running now: its pid live and its last cycle recent.
export function daemonRunning(m, { now = Date.now(), live = alive } = {}) {
  if (!m || !Number.isInteger(m.pid) || m.pid <= 0 || !live(m.pid)) return false;
  return now - Date.parse(m.cycle_at) <= HELD_MS;
}

// Why the mirror's copy of a repo is not fresh, or null when it is: no daemon running, one idle
// because the machine profile has it off, or one that has not snapshotted the repo since it started
// (a daemon's first snapshot of each repo reconciles it).
export function repoStale(slug, { root = mirrorRoot(), now = Date.now(), live = alive } = {}) {
  const m = readMirror(root), r = readRepo(slug, root);
  if (!daemonRunning(m, { now, live })) return 'no mirror daemon is running';
  if (m.on === false) return 'the mirror is off on this computer (machine profile row github-mirror)';
  if (!r?.snapshot_at || Date.parse(r.snapshot_at) < Date.parse(m.started_at)) return 'the mirror has not reconciled this repo since it started';
  return null;
}

// One stored PR as a process reads it: { value, fetched_at, source, age_s, stale, why, fingerprint },
// or null when the mirror holds no open PR `number` for the repo. `stale` is true when the repo is
// (repoStale) or the PR was last fetched over STALE_MS ago, `why` saying which.
export function readPr(slug, number, { root = mirrorRoot(), now = Date.now(), live = alive } = {}) {
  const p = readPrs(slug, root)?.prs?.[String(number)];
  if (!p) return null;
  const age = Math.max(0, Math.round((now - Date.parse(p.fetched_at)) / 1000));
  const why = repoStale(slug, { root, now, live }) ?? (age * 1000 > STALE_MS ? `fetched ${age}s ago, over ${STALE_MS / 1000}s` : null);
  return { value: p.value, fetched_at: p.fetched_at, source: p.source, age_s: age, stale: why != null, why, fingerprint: p.fingerprint };
}

// Waits for the repo's sequence number to pass `since`, on a watch of its folder (the number is
// written by a rename, so the watch sees it), read again every second in case a watch event is lost.
// -> { seq, changed }: changed false when `timeoutMs` passed first.
export function waitChange(slug, since, { root = mirrorRoot(), timeoutMs = 60 * 1000 } = {}) {
  const dir = repoDir(slug, root);
  return new Promise((resolve) => {
    let done = false, w = null, tick = null, end = null;
    const finish = (changed) => {
      if (done) return;
      done = true;
      try { w?.close(); } catch { /* already closed */ }
      clearInterval(tick); clearTimeout(end);
      resolve({ seq: readSeq(slug, root), changed });
    };
    const check = () => { if (readSeq(slug, root) > since) finish(true); };
    if (existsSync(dir)) { try { w = watch(dir, check); w.on('error', () => {}); } catch { /* the interval still reads it */ } }
    tick = setInterval(check, 1000);
    end = setTimeout(() => finish(false), timeoutMs);
    check();
  });
}
