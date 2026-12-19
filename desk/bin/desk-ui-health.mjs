// The desk app's Health and Decisions reads (screen-spec 9.7, 10), for desk-ui.mjs's GET /api/health
// and GET /api/decisions and for the sidebar's badges on the change stream (desk-ui-events.mjs).
//
// Health is what the passes last recorded, never a check run here: each repo's newest health.json
// (health.mjs) across its batches, one row per check in health.mjs's order, the reviewer last, then a
// row for desk itself. A check failing anywhere is one row saying why, how many runs in a row it has
// failed, what it holds and its fix; a passing one names the repos it ran for. The desk row is:
//   failed  main's `tests` check failed on origin/main's head, which is not what is installed
//           (maintenance.mjs releaseState, as releasePush reads it)
//   stale   a loaded supervisor runs a desk version other than the installed one, until ./install.sh
//   moving  a merge driver still runs a desk version other than the installed one (its lock's version)
//   ok      otherwise
//
// Decisions are the calls the workers and triage took on their recommendation (decisions.jsonl,
// digest.mjs readDecisions) since a time, by default the latest check-in slot across the repos, each
// with the person's override applied as decisions.mjs ticketCalls applies it.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as E from './desk-env.mjs';
import { CHECKS, HOLDS_NO_SPAWN, fixOf, seenRecord } from './health.mjs';
import { lockVersion, oldCode, readInstalled, runningDrivers } from './installed.mjs';
import { releaseSource, releaseState } from './maintenance.mjs';
import { latestSlot, readDecisions, repoCheckinTimes } from './digest.mjs';
import { ticketCalls } from './decisions.mjs';
import { mb } from './desk-ui-timing.mjs';

const short = (sha) => String(sha ?? '').slice(0, 8);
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
function newestRecord(states) {
  let best = null;
  for (const s of states) {
    const rec = seenRecord(s);
    const at = Date.parse(rec?.at ?? '');
    if (Number.isFinite(at) && (!best || at > Date.parse(best.at))) best = rec;
  }
  return best;
}

// What a failing check holds, in the repos named, as health.mjs's pass applies it: the reviewer holds
// review and fix tries only once told (its record's `told`), and a used-up API limit or a server error
// holds nothing.
function holdsOf(id, r, names) {
  if (r.kind === 'limit') return id === 'reviewer' ? 'holds no review or fix try; it clears at its reset' : 'holds no spawn; it clears at its reset';
  if (id === 'reviewer') return r.told ? 'holds review and fix tries on PRs red only on a verdict check, not spawns' : 'holds nothing until the next pass checks it again';
  if (r.kind === 'server') return 'holds no spawn; a later pass tries it again';
  if (id === 'browser') return 'holds screenshot uploads, not spawns';
  if (HOLDS_NO_SPAWN.has(id)) return 'holds no spawn';
  return `holds every spawn in ${names.join(', ')}`;
}

// A failing check's fix: health.mjs's, naming this row's database containers (every repo's, not this
// server's config's), or nothing to do where an API limit is used up.
function fixFor(id, failing) {
  const r = failing[0].r;
  if (r.kind === 'limit') return `nothing to do: it is no sign-in, and the GitHub API limit resets${r.reset ? ` at ${r.reset}` : ' by itself'}`;
  if (id === 'reviewer') return r.fix ?? null;
  let which;
  if (id === 'database') {
    const containers = [...new Set(failing.map((f) => f.r.container).filter(Boolean))];
    which = containers.length ? `the container${containers.length > 1 ? 's' : ''} ${containers.join(', ')}` : `the database container of ${failing.map((f) => f.name).join(', ')}`;
  }
  try { return fixOf(id, id === 'database' ? { ...r, capped: failing.some((f) => f.r.capped) } : r, which); } catch { return null; }
}

// Whether the pass holds something on this failure: a used-up limit holds nothing; the reviewer holds
// once told, a server error included (health.mjs tells it after two runs of one); any other check's
// server error holds nothing.
const holding = (id, r) => r.kind !== 'limit' && (id === 'reviewer' ? !!r.told : r.kind !== 'server');

// One row for a check failing in one or more repos. The repos whose failure the pass holds on lead it,
// so a limit or server error in one repo never hides a sign-out holding another's spawns.
function failingRow(id, failing) {
  const held = failing.filter((f) => holding(id, f.r));
  const lead = held.length ? held : failing;
  const r = lead[0].r;
  // The reviewer's count is in `failing_runs` from DS-732 on; a record written before it has only its
  // `reviewer_streak`, which counts the runs of one kind of failure.
  const runs = Math.max(...failing.map((f) => f.rec.failing_runs?.[id]?.n ?? f.rec.streak?.[id]?.n ?? f.rec.reviewer_streak?.[id]?.n ?? 1));
  const since = failing.map((f) => f.rec.failing_runs?.[id]?.since).filter(Boolean).sort()[0] ?? null;
  const fix = fixFor(id, lead);
  const run = ['network', 'limit', 'server'].includes(r.kind) || id === 'reviewer' ? null : RUN[id] ?? null;
  return { id, name: NAMES[id], state: 'failed', why: r.why ?? 'failing', runs, since,
    holds: holdsOf(id, r, lead.map((f) => f.name)), fix: fix === run ? null : fix, run, repos: failing.map((f) => f.name) };
}

const passText = (id, passing) => {
  const r = passing[0].r;
  if (id === 'disk' && Number.isFinite(r.gb)) return `${r.gb} GB free (floor ${r.floor} GB)`;
  if (id === 'reviewer' && r.login) return `desk posts verdicts as ${r.login}`;
  return passing.map((p) => p.name).join(', ');
};

// The rows of every check a repo's last health run recorded: [{ id, name, state, ... }].
function checkRows(repos) {
  const recs = repos.map((p) => ({ ...p, rec: newestRecord(p.states) })).filter((p) => p.rec);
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
// The GitHub page of `sha`'s checks, from the checkout's origin (an ssh host alias included), or null
// where origin names no owner/repo.
function checksUrl(remote, sha) {
  const repo = E.ownerRepoFromUrl(remote);
  return repo && sha ? `https://github.com/${repo}/commit/${sha}/checks` : null;
}

// What the desk row is read from, on this computer: the installed commit, release.json's notice of a
// failed check, origin/main's head and origin's URL in the checkout the release fetches (the install
// clone, else the source checkout: maintenance.mjs releaseSource), the source checkout for the
// reinstall command, the running drivers with the version each started at, and the repos whose
// loaded supervisor runs old code (desk-q-model.mjs stallOf's oldCode, which desk-q reads too).
function deskInputs(loaded) {
  const src = E.sourceCheckout();
  const here = src && existsSync(src);
  const rel = releaseSource();
  const { head, failed } = releaseState({ src: rel });
  return {
    installed: readInstalled(),
    failed,
    head,
    remote: rel && existsSync(rel) ? git(rel, 'remote', 'get-url', 'origin') : null,
    src: here ? src : null,
    drivers: (() => { try { return runningDrivers().map((d) => ({ ...d, version: lockVersion(d.dir, d.lock) })); } catch { return []; } })(),
    supervisors: [...new Set(loaded.filter((r) => r?.slug && r.stall?.oldCode?.supervisor).map((r) => r.slug))],
  };
}

// "studia-web's", "desk-skills'"; and a list of names as "a, b and c".
const whose = (name) => (/s$/.test(name) ? `${name}'` : `${name}'s`);
const listOf = (who) => (who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`);

// The desk row: { id: 'desk', name, state, text, link?, run?, since?, at }. `stale` is a supervisor
// loaded at old desk code, which only a reinstall moves; `moving` a merge driver, which moves itself.
export function deskRow({ installed, failed, head, remote, src = null, drivers = [], supervisors = [] }, { names = new Map(), now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const row = (state, text, more = {}) => ({ id: 'desk', name: 'desk', state, text, at, ...more });
  const nameOf = (slug) => names.get(slug) ?? String(slug).split('__').pop();
  if (!installed?.commit) return row('failed', 'No install of desk is recorded on this computer. Run ./install.sh in the desk-skills checkout.');
  if (failed && installed.commit !== head) {
    return row('failed', `main's tests check failed on ${short(head)}, so it wasn't installed. You stay on ${short(installed.commit)}.`,
      { link: checksUrl(remote, head) });
  }
  if (supervisors.length) {
    const who = [...new Set(supervisors.map(nameOf))];
    const many = who.length > 1;
    return row('stale', `${many ? `The supervisors of ${listOf(who)} run` : `${whose(who[0])} supervisor runs`} old desk code. Run ./install.sh in desk-skills.`,
      { run: src ? `cd ${src} && ./install.sh` : './install.sh' });
  }
  const old = drivers.filter((d) => d.version && oldCode(d.version, installed));
  if (old.length) {
    const who = [...new Set(old.map((d) => nameOf(d.slug)))];
    return row('moving', `${whose(listOf(who))} merge driver${old.length === 1 ? '' : 's'} run${old.length === 1 ? 's' : ''} old desk code. ${old.length === 1 ? 'It moves' : 'Each moves'} to the installed code when it next waits between loops.`,
      { since: installed.at ?? null });
  }
  const main = head && head !== installed.commit ? `main at ${short(head)} not installed yet` : 'up to date with main';
  return row('ok', `Desk ${short(installed.commit)} · ${main} · every supervisor and merge driver runs the installed code`);
}

// The warning row for desk-ui's memory held over its budget (desk-ui-timing.mjs memoryWatch), shaped as
// a failing check's.
export function memoryRow({ rss, since, budget }, { restart = null } = {}) {
  return { id: 'memory', name: 'memory', state: 'failed', why: `desk-ui holds ${mb(rss)} MB, over its ${mb(budget)} MB budget`, runs: 1,
    since: new Date(since).toISOString(), holds: 'holds nothing; desk-ui keeps answering',
    fix: 'Restart desk-ui, which reads everything again from disk; Desk signs in again by itself.', run: restart, repos: [] };
}

// GET /api/health: { at, rows, failing, moving, total }. `loaded` is desk-q-model.mjs loadRepos's batches;
// `memory` is memoryWatch's over(), and `restart` the command that restarts desk-ui.
export function healthJson(loaded, { now = Date.now(), memory = null, restart = null } = {}) {
  const repos = reposOf(loaded);
  const { rows, at } = checkRows(repos);
  if (memory) rows.push(memoryRow(memory, { restart }));
  rows.push(deskRow(deskInputs(loaded), { names: new Map(repos.map((p) => [p.slug, p.name])), now }));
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

// A short digest of what a screen shows, so the stream moves when its detail does (a reason, a run
// count, an override) and not only when a count does.
const revOf = (v) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

// The sidebar's two badges: { health: { failing, total, rev }, decisions: { count, since, rev } }. `rev`
// is what the open screen re-reads on; the desk row's `at` is left out of it, as it is only the clock.
// `memory` is healthJson's, so the badge counts the memory row as GET /api/health does.
export function badges(loaded, { now = Date.now(), memory = null } = {}) {
  const h = healthJson(loaded, { now, memory });
  const d = decisionsJson(loaded, { now });
  return { health: { failing: h.failing, total: h.total, rev: revOf([h.at, h.rows.map(({ at, ...r }) => r)]) },
    decisions: { count: d.items.length, since: d.since, rev: revOf(d.items) } };
}
