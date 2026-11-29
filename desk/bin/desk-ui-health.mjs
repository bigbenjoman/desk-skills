// The desk app's Health and Decisions reads (screen-spec 9.7, 10), for desk-ui.mjs's GET /api/health
// and GET /api/decisions and for the sidebar's badges on the change stream (desk-ui-events.mjs).
//
// Health is what the passes last recorded, never a check run here: each repo's newest health.json
// (health.mjs) across its batches, one row per check in health.mjs's order, the reviewer last, then a
// row for desk itself. A check failing anywhere is one row saying why, how many runs in a row it has
// failed, what it holds and its fix; a passing one names the repos it ran for. The desk row is:
//   failed  main's `tests` check failed on origin/main's head, which is not what is installed
//           (maintenance.mjs's release.json `notified`, as releasePush reads it)
//   moving  a merge driver still runs a desk version other than the installed one (its lock's version)
//   ok      otherwise
//
// Decisions are the calls the workers and triage took on their recommendation (decisions.jsonl,
// digest.mjs readDecisions) since a time, by default the latest check-in slot across the repos, each
// with the person's override applied as decisions.mjs ticketCalls applies it.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';
import { CHECKS, HOLDS_NO_SPAWN, fixOf, readRecord } from './health.mjs';
import { lockVersion, oldCode, readInstalled, runningDrivers } from './installed.mjs';
import { maintDir, releaseFile, sourceCheckout } from './maintenance.mjs';
import { latestSlot, readDecisions, repoCheckinTimes } from './digest.mjs';
import { ticketCalls } from './decisions.mjs';

const short = (sha) => String(sha ?? '').slice(0, 8);
const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const NAMES = { ...Object.fromEntries(CHECKS.map((c) => [c.id, c.id])), reviewer: 'reviewer' };
const RUN = Object.fromEntries(CHECKS.filter((c) => c.run).map((c) => [c.id, c.run]));

// Each configured repo once, by slug: { slug, name, states }, the state folders of its batches.
function reposOf(loaded) {
  const by = new Map();
  for (const r of loaded) {
    if (!r?.slug || !r.stateDir) continue;
    const e = by.get(r.slug) ?? { slug: r.slug, name: r.repo ?? r.slug, states: [] };
    if (r.batch == null && r.repo) e.name = r.repo;
    if (!e.states.includes(r.stateDir)) e.states.push(r.stateDir);
    by.set(r.slug, e);
  }
  return [...by.values()];
}

// A repo's newest health record across its batches, or null with none.
function newestRecord(states, read = readRecord) {
  let best = null;
  for (const s of states) {
    const rec = read(s);
    const at = Date.parse(rec?.at ?? '');
    if (Number.isFinite(at) && (!best || at > Date.parse(best.at))) best = rec;
  }
  return best;
}

// What a failing check holds, in the repos named.
function holdsOf(id, r, names) {
  if (id === 'reviewer') return 'holds review and fix tries, not spawns';
  if (id === 'browser') return 'holds screenshot uploads, not spawns';
  if (r.kind === 'limit') return 'holds no spawn; it clears at its reset';
  if (HOLDS_NO_SPAWN.has(id)) return 'holds no spawn';
  return `holds every spawn in ${names.join(', ')}`;
}

function failingRow(id, failing) {
  const [first] = failing;
  const r = first.r;
  const runs = Math.max(...failing.map((f) => f.rec.failing_runs?.[id]?.n ?? f.rec.streak?.[id]?.n ?? 1));
  const since = failing.map((f) => f.rec.failing_runs?.[id]?.since).filter(Boolean).sort()[0] ?? null;
  const fix = id === 'reviewer' ? r.fix ?? null : (() => { try { return fixOf(id, r); } catch { return null; } })();
  const run = r.kind === 'network' || id === 'reviewer' ? null : RUN[id] ?? null;
  return { id, name: NAMES[id], state: 'failed', why: r.why ?? 'failing', runs, since,
    holds: holdsOf(id, r, failing.map((f) => f.name)), fix: fix === run ? null : fix, run, repos: failing.map((f) => f.name) };
}

const passText = (id, passing) => {
  const r = passing[0].r;
  if (id === 'disk' && Number.isFinite(r.gb)) return `${r.gb} GB free (floor ${r.floor} GB)`;
  if (id === 'reviewer' && r.login) return `desk posts verdicts as ${r.login}`;
  return passing.map((p) => p.name).join(', ');
};

// The rows of every check a repo's last health run recorded: [{ id, name, state, ... }].
export function checkRows(repos, read = readRecord) {
  const recs = repos.map((p) => ({ ...p, rec: newestRecord(p.states, read) })).filter((p) => p.rec);
  const rows = [];
  for (const id of [...CHECKS.map((c) => c.id), 'reviewer']) {
    const ran = recs.map((p) => ({ ...p, r: id === 'reviewer' ? p.rec.reviewer : p.rec.results?.[id] })).filter((p) => p.r);
    if (!ran.length) continue;
    const failing = ran.filter((p) => !p.r.ok);
    rows.push(failing.length ? failingRow(id, failing) : { id, name: NAMES[id], state: 'ok', text: passText(id, ran) });
  }
  const ats = recs.map((p) => p.rec.at).filter((a) => Number.isFinite(Date.parse(a))).sort();
  return { rows, at: ats.at(-1) ?? null };
}

const git = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 10_000 });
  return r.status === 0 ? r.stdout.trim() : null;
};
// The GitHub page of `sha`'s checks, from the checkout's origin, or null where origin is not GitHub.
export function checksUrl(remote, sha) {
  const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(remote ?? '').trim());
  return m && sha ? `https://github.com/${m[1]}/commit/${sha}/checks` : null;
}

// What the desk row is read from, on this computer: the installed commit, release.json's notice of a
// failed check, origin/main's head and origin's URL in the source checkout, and the running drivers
// with the version each started at.
export function deskInputs() {
  const src = sourceCheckout();
  const here = src && existsSync(src);
  return {
    installed: readInstalled(),
    notified: readJson(releaseFile(maintDir()))?.notified ?? null,
    head: here ? git(src, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main') : null,
    remote: here ? git(src, 'remote', 'get-url', 'origin') : null,
    drivers: (() => { try { return runningDrivers().map((d) => ({ ...d, version: lockVersion(d.dir, d.lock) })); } catch { return []; } })(),
  };
}

// The desk row: { id: 'desk', name, state, text, link?, since?, at }.
export function deskRow({ installed, notified, head, remote, drivers = [] }, { names = new Map(), now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const row = (state, text, more = {}) => ({ id: 'desk', name: 'desk', state, text, at, ...more });
  if (!installed?.commit) return row('failed', 'No install of desk is recorded on this computer. Run ./install.sh in the desk-skills checkout.');
  if (notified?.sha && head && notified.sha === head && installed.commit !== head) {
    return row('failed', `main's tests check failed on ${short(head)}, so it wasn't installed. You stay on ${short(installed.commit)}.`,
      { link: checksUrl(remote, head) });
  }
  const old = drivers.filter((d) => d.version && oldCode(d.version, installed));
  if (old.length) {
    const who = [...new Set(old.map((d) => names.get(d.slug) ?? String(d.slug).split('__').pop()))];
    const list = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`;
    return row('moving', `${list}'s merge driver${old.length === 1 ? '' : 's'} run${old.length === 1 ? 's' : ''} old desk code. ${old.length === 1 ? 'It moves' : 'Each moves'} to the installed code when it next waits between loops.`,
      { since: installed.at ?? null });
  }
  const main = head && head !== installed.commit ? `main at ${short(head)} not installed yet` : 'up to date with main';
  return row('ok', `Desk ${short(installed.commit)} · ${main} · every merge driver runs the installed code`);
}

// GET /api/health: { at, rows, failing, moving, total }. `loaded` is desk-q-model.mjs loadRepos's batches.
export function healthJson(loaded, { now = Date.now(), desk = deskInputs(), read = readRecord } = {}) {
  const repos = reposOf(loaded);
  const { rows, at } = checkRows(repos, read);
  rows.push(deskRow(desk, { names: new Map(repos.map((p) => [p.slug, p.name])), now }));
  return { at, rows, failing: rows.filter((r) => r.state === 'failed').length, moving: rows.filter((r) => r.state === 'moving').length, total: rows.length };
}

// The latest check-in slot across the repos, each at its own §3b Check-in times: { id, at } or null.
export function latestCheckin(slugs, now = Date.now()) {
  let best = null;
  for (const slug of new Set(slugs)) {
    const s = latestSlot(repoCheckinTimes(slug), new Date(now));
    if (s && (!best || s.at > best.at)) best = s;
  }
  return best;
}

// GET /api/decisions: { since, checkin, items } newest first. `checkin` is true where `since` is the
// latest check-in (no `since` asked for). Each item is { id, at, repo, ticket, question, options,
// chose, was, by, category, pr, source }, `was` and `by` set where the person overrode the call.
export function decisionsJson(loaded, { since = null, now = Date.now() } = {}) {
  const repos = reposOf(loaded);
  const slot = since ? null : latestCheckin(repos.map((p) => p.slug), now);
  const from = since ?? (slot ? slot.at.toISOString() : new Date(0).toISOString());
  const fromMs = Date.parse(from);
  const items = [];
  for (const p of repos) {
    for (const state of p.states) {
      const d = readDecisions(state);
      for (const ticket of new Set(d.taken.map((e) => e.ticket))) {
        for (const e of ticketCalls(d, ticket).taken) {
          if (!(Date.parse(e.at) >= fromMs)) continue;
          items.push({ id: e.id, at: e.at, repo: p.name, ticket: e.ticket ?? null, question: e.question, options: e.options ?? [],
            chose: e.chose, was: e.was ?? null, by: e.by ?? null, category: e.category ?? null, pr: e.pr ?? null, source: e.source ?? null });
        }
      }
    }
  }
  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { since: from, checkin: !since, items };
}

// The sidebar's two badges: { health: { failing, total }, decisions: { count, since } }.
export function badges(loaded, { now = Date.now() } = {}) {
  const h = healthJson(loaded, { now });
  const d = decisionsJson(loaded, { now });
  return { health: { failing: h.failing, total: h.total }, decisions: { count: d.items.length, since: d.since } };
}
