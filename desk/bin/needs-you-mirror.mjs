// needs-you's reads of GitHub through the GitHub mirror (mirror/), with the machine profile's
// github-mirror-reads row on (mirror/reads.mjs readMode):
//
//   a PR       the mirror's copy, whatever its age: needs-you says how old. A PR the mirror holds no
//              copy of (outside its open set, or closed and read long ago) is fetched by the mirror on
//              demand (`mirror.mjs read`, client.mjs read), so a PR missing from the open set is never
//              taken as closed; one it could not get is a failed read (v null), and its item stays as it was
//   open PRs   the mirror's open set while its copy of the repo is reconciled (store.mjs repoStale), as
//              of when it last confirmed the set whole; else read live
//   a run      the run's checks on its PR's mirror copy, found by the run id in their links; a run none
//              of them names is read live
//   red main   the ci-main-red issues assigned to the person, as the mirror last listed them for the
//              §1 GitHub handle (reads.mjs issuesRead); a list it does not hold, or holds too old, is
//              read live
//
// With `mirror` set (`needs-you.mjs list --mirror`, the desk app's Inbox), every read is the mirror's
// whatever the row says, and none is live: a read the mirror cannot answer (the mirror down, a field
// or run it does not hold, a PR it has no copy of yet, which it is asked for) is a failed read.
//
// Every read is live, as before, with the row off; with `live` set (the person asking for live facts,
// `needs-you.mjs list --live`); and for a field the mirror's copy does not hold. With the mirror down
// (degraded) it is live under DESK_GH_MIRROR=degraded, so the call log marks it. Each read with the row
// on notes its fact and the time it is as of (facts), which list prints under its items.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as S from './mirror/store.mjs';
import { DEGRADED_ENV, FRESH_MS, VIEW_FIELDS, issuesRead, listRead, readMode, viewOf } from './mirror/reads.mjs';
import { settledCopy } from './mirror/client.mjs';
import { utc } from './utc.mjs';

const MIRROR_JS = join(dirname(fileURLToPath(import.meta.url)), 'mirror', 'mirror.mjs');
// How long a read the mirror fetches on demand may wait for it.
export const DEMAND_TIMEOUT_S = 30;

let live = false;
// Set by `--live`: every read goes to GitHub through the gh wrapper. Each needs-you run sets it, so it
// also forgets the facts an earlier run in this process noted.
export const setLive = (on) => { live = !!on; noted.clear(); };
let mirrorOnly = false;
// Set by `--mirror`: every read is the mirror's, and none goes to GitHub.
export const setMirror = (on) => { mirrorOnly = !!on; };
// What a --mirror list reads: GitHub only through this module, which then reads only the mirror
// (red-main issues included, as it last listed them), and none of what only gh answers (review threads,
// a review's inline comments, a base's checks, PRs found by name).
export const mirrorReads = (reads) => (reads ? { ...reads, threads: () => ({ threads: null, err: 'not read: the GitHub mirror holds no review threads' }),
  baseState: null, merged: null, open: null, reviewUrl: null, reviewComments: null } : reads);

// The facts read this run: [{ fact, source: 'mirror' | 'live' | 'degraded', as_of }], one per fact.
const noted = new Map();
export const facts = () => [...noted.values()];
export const forgetFacts = () => noted.clear();
const note = (fact, source, asOf) => { noted.set(fact, { fact, source, as_of: asOf }); };

const one = (s) => String(s ?? '').trim().split('\n').pop();
const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
const ghRun = (args, env = null) => execFileSync('gh', args, { ...quiet, timeout: 60000, maxBuffer: 64 << 20, ...(env ? { env: { ...process.env, ...env } } : {}) });

// How this read goes: { how: 'mirror' } with the row on and the mirror up, else { how: 'live', env,
// source }, `source` null with the row off (no fact noted: the read is as it always was), or, with
// `mirror` set, { how: 'none', why } where the mirror cannot answer it.
function route({ root, now, fields = [] }) {
  if (mirrorOnly) {
    const md = readMode({ root, now, on: () => true });
    if (md.mode !== 'on') return { how: 'none', why: md.why };
    const missing = fields.filter((f) => !VIEW_FIELDS.includes(f));
    return missing.length ? { how: 'none', why: `the mirror's copy of a PR has no ${missing.join(', ')}` } : { how: 'mirror' };
  }
  if (live) return { how: 'live', env: null, source: 'live' };
  const md = readMode({ root, now });
  if (md.mode === 'off') return { how: 'live', env: null, source: null };
  if (md.mode === 'degraded') return { how: 'live', env: DEGRADED_ENV, source: 'degraded' };
  return fields.every((f) => VIEW_FIELDS.includes(f)) ? { how: 'mirror' } : { how: 'live', env: null, source: 'live' };
}

// The mirror's answer for PR n (store.mjs readPr's shape): from the store where it settles the read
// (client.mjs settledCopy), else from `mirror.mjs read`, which asks the daemon and waits for it. Never throws.
export const mirrorPr = (repo, n, { root = S.mirrorRoot(), now = Date.now(), spawn = spawnRead } = {}) =>
  settledCopy(S.slugOf(repo), n, { root, now }) ?? spawn(repo, n, root);
function spawnRead(repo, n, root) {
  const env = { ...process.env, DESK_MIRROR_DIR: root };
  let out;
  try { out = execFileSync(process.execPath, [MIRROR_JS, 'read', repo, String(n), '--timeout', String(DEMAND_TIMEOUT_S)], { ...quiet, env, timeout: (DEMAND_TIMEOUT_S + 15) * 1000 }); }
  catch (e) { out = e.stdout; if (!String(out ?? '').trim()) return { value: null, why: `the mirror could not read it (${one(e.stderr || e.message)})` }; }
  try { return JSON.parse(out); } catch { return { value: null, why: 'the mirror answered with no PR' }; }
}

// With `mirror` set, a PR read takes whatever copy the mirror holds, of any age, and never waits on the
// mirror to fetch one: a PR it holds no settled copy of is asked for, for the next read.
function heldCopy(repo, n, root, now) {
  const slug = S.slugOf(repo);
  const settled = settledCopy(slug, n, { root, now });
  if (settled) return settled;
  try { S.writeRequest(slug, n, { at: new Date(now).toISOString(), why: 'a display read found no settled copy' }, root); } catch { /* asked again next read */ }
  const got = S.storedPr(slug, n, root);
  return got ? S.prAnswer(slug, n, got.p, { root, now }) : { value: null, why: 'the mirror holds no copy of it yet, and was asked for one' };
}

const pick = (v, fields) => Object.fromEntries(fields.map((f) => [f, v[f]]));

// PR n's `gh pr view --json <fields>`: { v, err }, v null for a failed read with `err` saying why.
// `fresh`, for a caller about to act on the answer (a record): the mirror's copy only where it is merged
// or was fetched within FRESH_MS, else live, as an older copy can still show open a PR closed since.
export function prView(repo, n, fields, { root = S.mirrorRoot(), now = Date.now(), spawn, fresh = false } = {}) {
  const list = String(fields).split(',').filter(Boolean);
  const r = route({ root, now, fields: list });
  if (r.how === 'none') return { v: null, err: `not read from the mirror: ${r.why}` };
  const m = r.how !== 'mirror' ? null : mirrorOnly ? heldCopy(repo, n, root, now) : mirrorPr(repo, n, { root, now, ...(spawn ? { spawn } : {}) });
  const old = !mirrorOnly && fresh && m?.value && m.value.state !== 'MERGED' && !(now - Date.parse(m.fetched_at) <= FRESH_MS);
  if (r.how === 'live' || old) {
    try {
      const v = JSON.parse(ghRun(['pr', 'view', String(n), '--repo', repo, '--json', list.join(',')], r.env));
      const source = old ? 'live' : r.source;
      if (source) note(`${repo}#${n}`, source, new Date(now).toISOString());
      return { v, err: '' };
    } catch (e) { return { v: null, err: one(e.stderr || e.message) }; }
  }
  if (!m?.value) return { v: null, err: m?.why ?? `the mirror holds no PR ${n}` };
  note(`${repo}#${n}`, 'mirror', m.fetched_at);
  return { v: pick(viewOf(m.value), list), err: '' };
}

// The repo's open PRs as `gh pr list --state open --json <fields>` gives them, newest first, at most
// `limit`, of one head branch and base where given. Where the mirror cannot, they are read from GitHub
// by `readLive`: a function, or the args added to that `gh pr list` (throwing as gh does); it runs under
// DESK_GH_MIRROR=degraded with the mirror down. `fresh`, for a caller about to act on the answer (a
// promotion opened or recorded): the mirror's set only where it confirmed it whole within FRESH_MS, else
// live, as an older set can still hold a PR closed since.
export function openPrs(repo, fields, readLive, { head = null, base = null, limit = Infinity, root = S.mirrorRoot(), now = Date.now(), fresh = false } = {}) {
  const list = String(fields).split(',').filter(Boolean);
  if (typeof readLive !== 'function') {
    const more = readLive ?? [];
    readLive = () => JSON.parse(ghRun(['pr', 'list', '--repo', repo, '--state', 'open', ...more, '--json', list.join(',')]) || '[]');
  }
  const r = route({ root, now, fields: [...list, 'headRefName', 'baseRefName'] });
  const what = `open PRs in ${repo}${head ? ` from ${head}` : ''}`;
  if (r.how === 'none') throw new Error(`${what} not read from the mirror: ${r.why}`);
  const got = r.how === 'mirror' ? listRead(repo, { base, head, fields: list, root, now, mode: { mode: 'on' }, ...(fresh && !mirrorOnly ? {} : { maxAgeMs: Infinity }) }) : null;
  if (mirrorOnly && got?.source !== 'mirror') throw new Error(`${what} not read from the mirror: ${got?.why ?? 'it has no copy'}`);
  if (got?.source !== 'mirror') return liveRead(what, r, readLive, now);
  note(what, 'mirror', got.synced);
  return got.list.slice(0, limit).map((p) => pick(p, list));
}
// The repo's open ci-main-red issues assigned to `login` (the §1 GitHub handle), newest first, at most
// `limit`: the mirror's list where it holds a current one (reads.mjs issuesRead), else `readLive()`,
// under DESK_GH_MIRROR=degraded with the mirror down.
export function ciRedIssues(repo, login, readLive, { limit = 5, root = S.mirrorRoot(), now = Date.now() } = {}) {
  const r = route({ root, now });
  const what = `ci-main-red issues in ${repo}`;
  if (r.how === 'none') throw new Error(`${what} not read from the mirror: ${r.why}`);
  const got = r.how === 'mirror' ? issuesRead(repo, login, { root, now, mode: { mode: 'on' } }) : null;
  if (got?.source === 'mirror') {
    note(what, 'mirror', got.at);
    return got.list.slice(0, limit); // cut-ok: a list of issues, as gh issue list --limit gives it
  }
  if (mirrorOnly) throw new Error(`${what} not read from the mirror: ${got?.why ?? 'it has no list'}`);
  return liveRead(what, r, readLive, now);
}
// `readLive()` for a read the mirror did not answer, under the route's env (DESK_GH_MIRROR=degraded with
// the mirror down), noting `what` as read live where the mirror was asked, else as the route says.
function liveRead(what, r, readLive, now) {
  const out = r.env ? withEnv(r.env, readLive) : readLive();
  const source = r.how === 'mirror' ? 'live' : r.source;
  if (source) note(what, source, new Date(now).toISOString());
  return out;
}
function withEnv(env, fn) {
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

// The run id a check's link names (…/actions/runs/<id>/…), or null.
const runIdOf = (url) => /\/actions\/runs\/(\d+)(?:\/|$)/.exec(String(url ?? ''))?.[1] ?? null;
// GitHub Actions conclusions that fail a run, worst first.
const FAILING = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED'];

// Workflow run `id`'s { status, conclusion } as `gh run view --json status,conclusion` gives them, from
// the checks on PR `pr`'s mirror copy that link to it: completed once all are, failing as the worst of
// them, else success. A run none of its checks names, or a PR the mirror cannot give, is read by
// `readLive()` (null where it cannot be read, as before).
export function runView(repo, pr, id, readLive, { root = S.mirrorRoot(), now = Date.now(), spawn } = {}) {
  const r = route({ root, now });
  const fact = `run ${id}`;
  if (r.how === 'none') return null;
  if (r.how === 'live') return liveRead(fact, r, readLive, now);
  const m = pr == null ? null : mirrorOnly ? heldCopy(repo, Number(pr), root, now) : mirrorPr(repo, Number(pr), { root, now, ...(spawn ? { spawn } : {}) });
  const ctx = (m?.value?.checks?.contexts ?? []).filter((c) => runIdOf(c.url) === String(id));
  if (!ctx.length) return mirrorOnly ? null : liveRead(fact, r, readLive, now);
  note(fact, 'mirror', m.fetched_at);
  if (ctx.some((c) => String(c.status).toUpperCase() !== 'COMPLETED')) return { status: 'in_progress', conclusion: '' };
  const bad = FAILING.find((f) => ctx.some((c) => String(c.conclusion).toUpperCase() === f));
  return { status: 'completed', conclusion: (bad ?? 'SUCCESS').toLowerCase() };
}

// The facts line list prints under its items: each fact read this run and the time it is as of, those
// from the mirror first. '' with none noted (the row off and nothing asked live).
const hm = (at) => (at ? utc(at) : 'an unknown time');
export function factsLine(list = facts()) {
  if (!list.length) return '';
  const said = (src) => list.filter((f) => f.source === src).map((f) => `${f.fact} as of ${hm(f.as_of)}`).join(', ');
  const parts = [['mirror', 'from the GitHub mirror'], ['live', 'read live'], ['degraded', 'read live, the mirror being down']]
    .map(([src, how]) => (said(src) ? `${how}: ${said(src)}` : null)).filter(Boolean);
  return `GitHub facts ${parts.join('; ')}.`;
}
