// When a ticket's merge reached staging and production, read only from GitHub deployment records
// (Vercel's GitHub integration publishes its deployments there too). A workflow run is never evidence.
// A merge is live on an environment when its newest successful deployment is still active and that
// deployment's commit holds the merge; it shipped at the first deployment of the unbroken run of
// successful ones that hold it. A failed deployment is passed over, and a newer success without the
// merge, or the newest one made inactive, is a rollback.
// Vercel's instant rollback and promote leave no GitHub record, so on a Vercel environment
// (`Production – <project>`, deployed by vercel[bot]) a merge is live only while the project's
// production target, read from Vercel, holds it too; where that cannot be read, the GitHub answer
// stands and the read is listed as not done. Where any environment of a target is Vercel's, only
// Vercel's production environments are evidence for it: not its previews, nor a like-named
// environment a workflow deploys to.
// post-merge.mjs records the answers in <state>/post-merge.jsonl, a later one for a ticket and target
// replacing an earlier:
//   {kind: 'shipped', target: 'prod'|'staging', ticket, pr, merged_at, prod_at|staging_at, url,
//       deployment: {id, environment, sha}, at}
//   {kind: 'rolled_back', target, ticket, pr, merged_at, why, at}
import { spawnSync } from 'node:child_process';
import { gh as ghRead } from './gate.mjs';
import { vercelJsonSync, vercelToken } from './costs.mjs';
import { gitAnswer } from './git-answers.mjs';
import { isMain } from './is-main.mjs';

export const TARGETS = Object.freeze({ prod: 'production', staging: 'staging' });
const NAMED = { prod: (n) => /^prod(uction)?(?![a-z0-9])/i.test(n) && !NAMED.staging(n), staging: (n) => /(^|[^a-z])staging(?![a-z])/i.test(n) };
const VERCEL_BOT = 'vercel[bot]';
// How Vercel's GitHub integration names a project's environments: [, kind, project].
const VERCEL_ENV = /^(Production|Preview)\s+[–—-]\s+(.+)$/;
const SHA = /^[0-9a-f]{40}$/;
const PAGE = 100;
const MAX_PAGES = 10;
const HOUR_MS = 3_600_000;
const WEB = /^https?:\/\/[^\s\x00-\x1f\x7f]+$/;

// The targets this repo's config has: §4 Production and §4 Staging, each unless unset, `none` or a TODO.
export function shipTargets(value) {
  const set = (id) => { const v = String(value(id) ?? '').trim().replace(/^`/, ''); return !!v && !/^(none|todo)\b/i.test(v); };
  return [...(set('production') ? ['prod'] : []), ...(set('staging') ? ['staging'] : [])];
}

// A deployment's statuses, newest first -> { at: when it first succeeded, or null where it never did or
// failed after, active: whether success is still its latest state }.
function outcome(statuses) {
  const ended = statuses.find((s) => s.state !== 'inactive');
  if (ended?.state !== 'success') return { at: null, active: false };
  return { at: statuses.filter((s) => s.state === 'success').at(-1).created_at, active: statuses[0].state === 'success' };
}

// One environment's answer for a merge. `list` is its deployments, newest first. `kept` (a merge already
// recorded as shipped) asks only whether the newest successful deployment is still active and holds it:
// no deployment older than that is read for it again. `current()` gives Vercel's production target
// ({id, sha}) on a Vercel environment, or null where there is none or it could not be read.
function onEnvironment({ merge, list, statuses, contains, kept = false, current = () => null }) {
  const done = (d) => outcome(statuses(d.id));
  const holds = (d) => {
    const h = contains(merge.shas, d.sha);
    if (h === null) throw new Error(`commit ${String(d.sha).slice(0, 12)} of deployment ${d.id} could not be read`);
    return h;
  };
  let i = 0;
  while (i < list.length && !done(list[i]).at) i++;
  const head = list[i];
  if (!head) return { state: 'none' };
  if (!done(head).active) return { state: 'off', why: 'newest successful deployment was made inactive' };
  if (!holds(head)) return { state: 'off', why: 'newest successful deployment does not contain the merge' };
  const target = current();
  if (target && !holds(target)) return { state: 'off', why: `Vercel's production target was rolled back to ${target.id}, which does not contain the merge` };
  if (kept) return { state: 'live', kept: true };
  let first = head;
  for (const d of list.slice(i + 1)) {
    // A deployment made before the merge cannot contain it (an hour's slack for clocks).
    if (Date.parse(d.created_at) < Date.parse(from(merge)) - HOUR_MS) break;
    if (!done(d).at) continue;
    if (!holds(d)) break;
    first = d;
  }
  const st = statuses(first.id).find((s) => s.state === 'success');
  const url = [st?.log_url, st?.target_url, first.url].find((u) => WEB.test(String(u ?? '')));
  if (!url) return { state: 'off', why: 'the deployment has no link to show as evidence' };
  return { state: 'live', at: done(first).at, url, deployment: { id: first.id, environment: first.environment, sha: first.sha } };
}

// A target's answer for a merge over its environments [{name, list}] (a monorepo has one per app):
// live on any is live, from the earliest. -> {state: 'live', at, url, deployment} | {state: 'off'|'none', why?}
function judge({ merge, environments, statuses, contains, kept, current }) {
  const each = environments.map((e) => onEnvironment({ merge, list: e.list, statuses, contains, kept, current: () => current(e) }));
  const live = each.filter((x) => x.state === 'live').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return live[0] ?? each.find((x) => x.state === 'off') ?? { state: 'none' };
}

const byVercel = (d) => d.creator?.login === VERCEL_BOT;
// Vercel's own environment: one vercel[bot] deployed to, or with no deployment read, one it named.
const vercelMade = (e) => (e.list.length ? e.list.some(byVercel) : VERCEL_ENV.test(e.name));
// A target's environments, reduced to Vercel's production ones where Vercel deploys it at all.
function vercelOnly(environments) {
  if (!environments.some(vercelMade)) return environments;
  return environments.filter((e) => vercelMade(e) && VERCEL_ENV.exec(e.name)?.[1] !== 'Preview');
}

const stateKey = (r) =>`${r.ticket}|${r.pr}|${r.target}`;
// The earliest a deployment can hold merge m's code: its `from` (post-merge.mjs watchFrom, its watch's
// start), else its first merge. A reworked ticket's first merge, or a late-promoted child's own, can be
// months back: listing deployments from it can pass the page cap and cost every merge its time, so no
// deployment before this is read or walked back to.
const from = (m) => m.from ?? m.merged_at;

// The records a scan adds for `merges` ([{ticket, pr, merged_at, from?, shas}]), given those already kept.
// `deploys` reads GitHub: environments(), list(name, sinceIso, over), statuses(id, over), and contains(shas, sha),
// true, false or null where it cannot tell. -> { written, unshipped: [{target, why, tickets}], unread, final }
// The records are given one merge at a time, so a scan can stop between two: `judge(m)` answers merge m
// (one of `merges`) on every target, and `done()` gives the records for every merge judged. Once `over()`
// is true no further GitHub or git read starts, and `judge` returns false for a merge it did not finish.
// A merge already recorded as shipped to a target is not walked back again: only a rollback can change it.
// `final` ({[id]: {created_at, statuses}}, from an earlier scan's `done().final`) holds deployments whose
// outcome can no longer change, so their statuses are not asked for again and a walk longer than one
// scan's budget goes on where the last stopped. `done().final` is it again, with this scan's added and
// any deployment made before the earliest a watched merge could be in dropped.
export function shipReader({ merges, have, targets, deploys, at, over = () => false, final = {} }) {
  const out = { written: [], unshipped: [], unread: [] };
  const kept = new Map(have.filter((r) => r.kind === 'shipped' || r.kind === 'rolled_back').map((r) => [stateKey(r), r]));
  const read = (f) => (...a) => { if (over()) throw new PastBudget(); return f(...a); };
  const memo = new Map();
  const statuses = (id) => {
    if (!memo.has(id)) memo.set(id, Object.hasOwn(final, id) ? final[id].statuses : read(deploys.statuses)(id, over));
    return memo.get(id);
  };
  const contains = read(deploys.contains);
  const since = new Date(Math.min(...merges.map((m) => Date.parse(from(m)))) - HOUR_MS).toISOString();
  const missed = new Map();
  const not = (target, why, ticket) => {
    const k = `${target}|${why}`;
    if (!missed.has(k)) missed.set(k, { target, why, tickets: [] });
    missed.get(k).tickets.push(ticket);
  };
  let names = null;
  const listed = new Map();
  // A target's environments with their deployments, read once a scan; null where they could not be read.
  const environmentsOf = (target) => {
    if (!listed.has(target)) {
      try {
        names ??= read(deploys.environments)();
        listed.set(target, vercelOnly(names.filter(NAMED[target]).map((name) => ({ name, list: read(deploys.list)(name, since, over) }))));
      } catch (e) { if (e instanceof PastBudget) throw e; out.unread.push(`${TARGETS[target]} deployments: ${firstLine(e)}`); listed.set(target, null); }
    }
    return listed.get(target);
  };
  // Vercel's production target for a Vercel production environment, read once a scan; null where the
  // environment is not one or the read failed (listed in unread, and the GitHub answer stands).
  const targetOf = new Map();
  const current = (e) => {
    if (!deploys.production || VERCEL_ENV.exec(e.name)?.[1] !== 'Production' || !e.list.some(byVercel)) return null;
    if (!targetOf.has(e.name)) {
      try { targetOf.set(e.name, read(deploys.production)(e.name)); }
      catch (err) { if (err instanceof PastBudget) throw err; out.unread.push(`${e.name}: Vercel's production target not read: ${firstLine(err)}`); targetOf.set(e.name, null); }
    }
    return targetOf.get(e.name);
  };
  const judgeOne = (m) => {
    try { judgeTargets(m); return true; } catch (e) { if (e instanceof PastBudget) return false; throw e; }
  };
  const judgeTargets = (m) => {
    for (const target of targets) {
      const environments = environmentsOf(target);
      if (!environments) continue;
      const rec = { target, ticket: m.ticket, pr: m.pr, merged_at: m.merged_at };
      const last = kept.get(stateKey(rec));
      const shipped = last?.kind === 'shipped';
      if (!m.shas.length) { if (!shipped) not(target, 'no merge commit is known for it', m.ticket); continue; }
      let v;
      try { v = judge({ merge: m, environments, statuses, contains, kept: shipped, current }); }
      catch (e) { if (e instanceof PastBudget) throw e; out.unread.push(`#${m.pr} on ${TARGETS[target]}: ${firstLine(e)}`); continue; }
      if (v.state === 'live') {
        if (!shipped) out.written.push({ kind: 'shipped', ...rec, [`${target}_at`]: v.at, url: v.url, deployment: v.deployment, at });
      } else if (shipped) {
        // No deployment record at all is not evidence of a rollback.
        if (v.state === 'off') out.written.push({ kind: 'rolled_back', ...rec, why: v.why, at });
      } else {
        not(target, v.state === 'off' ? v.why : environments.some((e) => e.list.length) ? 'no successful deployment record'
          : `no deployment record on a ${TARGETS[target]} environment (a workflow run is not one)`, m.ticket);
      }
    }
  };
  return { judge: judgeOne, done: () => ({ ...out, unshipped: [...missed.values()], final: finalOf(final, listed, memo, since) }) };
}

// A deployment's outcome is final once it ended other than in success, or it succeeded and a newer one on
// its environment has too: only the newest success can still be made inactive or fail after.
const ENDED = new Set(['failure', 'error']);
function finalOf(before, listed, memo, since) {
  const keep = (d) => Date.parse(d.created_at) >= Date.parse(since);
  const out = Object.fromEntries(Object.entries(before).filter(([, d]) => keep(d)));
  for (const environments of listed.values()) {
    for (const { list } of environments ?? []) {
      let newer = false;
      for (const d of list) {
        if (!memo.has(d.id)) continue;
        const st = memo.get(d.id);
        const ended = st.find((s) => s.state !== 'inactive')?.state;
        if ((ENDED.has(ended) || (ended === 'success' && newer)) && keep(d)) {
          out[d.id] = { created_at: d.created_at, statuses: st.map(({ state, created_at, log_url, target_url }) => ({ state, created_at, log_url, target_url })) };
        }
        if (ended === 'success') newer = true;
      }
    }
  }
  return out;
}

// A ticket's recorded times for PR `pr`, each with its evidence link:
// { prod_at?, prod_url?, staging_at?, staging_url? }. A later rollback removes that target's.
export function shipTimes(records, ticket, pr) {
  const out = {};
  for (const r of records) {
    if (r.ticket !== ticket || Number(r.pr) !== Number(pr) || !Object.hasOwn(TARGETS, r.target)) continue;
    if (r.kind === 'rolled_back') { delete out[`${r.target}_at`]; delete out[`${r.target}_url`]; }
    if (r.kind === 'shipped' && r[`${r.target}_at`] && r.url) { out[`${r.target}_at`] = r[`${r.target}_at`]; out[`${r.target}_url`] = r.url; }
  }
  return out;
}

// A read not started because the scan's time budget had run out.
export class PastBudget extends Error { constructor() { super('past the time budget'); } }

// Every page of a GitHub list, until a short page; no page after the first is started once `over()` is true.
function pages(gh, path, rowsOf, over = () => false) {
  const all = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1 && over()) throw new PastBudget();
    const rows = rowsOf(JSON.parse(gh(['api', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`])));
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
  throw new Error(`more than ${MAX_PAGES} pages of ${path.split('?')[0]}`);
}

// Whether any of `shas` is an ancestor of `head` in the repo at `cwd`, fetching `head` where it is
// not here. -> true, false, or null where `head` cannot be read.
function gitContains(cwd, shas, head) {
  // Through the shared git answers, so `merge-base --is-ancestor` of two full SHAs is asked of git once.
  const git = (...a) => {
    const args = ['-C', cwd, ...a];
    const r = gitAnswer(args, () => spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    return r.error ? -1 : (r.status ?? -1);
  };
  const here = () => git('cat-file', '-e', `${head}^{commit}`) === 0;
  if (!/^[0-9a-f]{40}$/.test(String(head))) return null;
  if (!here()) { git('fetch', '-q', 'origin', head); if (!here()) return null; }
  return shas.some((s) => git('merge-base', '--is-ancestor', s, head) === 0);
}

// One page of an environment's deployments, newest first, each with its newest STATUS_PAGE statuses.
const STATUS_PAGE = 10;
const DEPLOYS_QUERY = `query($owner: String!, $name: String!, $env: String!, $after: String) { repository(owner: $owner, name: $name) {
  deployments(environments: [$env], first: ${PAGE}, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
    pageInfo { hasNextPage endCursor }
    nodes { databaseId createdAt environment commitOid creator { __typename login }
      statuses(first: ${STATUS_PAGE}) { totalCount nodes { state createdAt logUrl } } } } } }`.replace(/\s+/g, ' ');

// A GraphQL deployment as the REST API gives it. GraphQL names a bot without REST's `[bot]`, and has one
// link on a status, which REST gives as both log_url and target_url. `statuses` is null where the page
// did not hold them all. Throws on a node that is not a deployment.
function restDeploy(repo, n) {
  const st = n?.statuses;
  if (!Number.isInteger(n?.databaseId) || !Number.isFinite(Date.parse(n.createdAt)) || !Array.isArray(st?.nodes)
    || st.nodes.some((s) => typeof s?.state !== 'string' || !Number.isFinite(Date.parse(s.createdAt)))) {
    throw new Error('a deployment in the answer is not in the shape read');
  }
  const login = n.creator?.login ?? null;
  return {
    row: { id: n.databaseId, sha: n.commitOid, environment: n.environment, created_at: n.createdAt,
      url: `https://api.github.com/repos/${repo}/deployments/${n.databaseId}`,
      creator: login == null ? null : { login: n.creator.__typename === 'Bot' ? `${login}[bot]` : login } },
    statuses: Number(st.totalCount) > st.nodes.length ? null
      : st.nodes.map((s) => ({ state: s.state.toLowerCase(), created_at: s.createdAt, log_url: s.logUrl ?? '', target_url: s.logUrl ?? '' }))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
  };
}

// The reader shipReader takes, over GitHub's API for `repo` and the checkout at `cwd`, with Vercel's
// production target read by `production` (vercelProduction) where given. A deployment's statuses come
// with its listing, a page of deployments a call; only one with more statuses than its listing held
// has them read on their own.
export function ghDeploys(repo, cwd, gh = ghRead, { production = null } = {}) {
  const [owner, name] = String(repo).split('/');
  const listed = new Map();
  return {
    ...(production ? { production } : {}),
    environments: () => pages(gh, `repos/${repo}/environments`, (r) => r.environments ?? []).map((e) => e.name),
    list: (env, since, over = () => false) => {
      const all = [];
      let after = null;
      for (let page = 1; page <= MAX_PAGES; page++) {
        if (page > 1 && over()) throw new PastBudget();
        const d = JSON.parse(gh(['api', 'graphql', '-f', `query=${DEPLOYS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `env=${env}`,
          ...(after ? ['-f', `after=${after}`] : [])]))?.data?.repository?.deployments;
        if (!Array.isArray(d?.nodes)) throw new Error(`no deployments in the answer for ${env}`);
        for (const { row, statuses } of d.nodes.map((n) => restDeploy(repo, n))) {
          all.push(row);
          if (statuses) listed.set(row.id, statuses); else listed.delete(row.id);
        }
        if (!d.pageInfo?.hasNextPage || !d.pageInfo.endCursor || Date.parse(all.at(-1)?.created_at) < Date.parse(since)) {
          return all.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        }
        after = d.pageInfo.endCursor;
      }
      throw new Error(`more than ${MAX_PAGES} pages of repos/${repo}/deployments`);
    },
    statuses: (id, over) => listed.get(id) ?? pages(gh, `repos/${repo}/deployments/${id}/statuses`, (r) => r, over)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id),
    contains: (shas, head) => gitContains(cwd, shas, head),
  };
}

// Reads the production target of the Vercel project a `Production – <project>` environment names,
// under §4 Vercel's `team`, with the Vercel CLI's login. (environment) -> {id, sha}; throws where
// there is no team or login, no such project, no production target, or no git commit on it.
export function vercelProduction(team, { token = vercelToken, get = vercelJsonSync } = {}) {
  let login;
  return (environment) => {
    const project = VERCEL_ENV.exec(environment)?.[2];
    if (!project) throw new Error(`${environment} is not a Vercel environment`);
    if (!team) throw new Error(`§4 Vercel names no team to find project ${project} under`);
    if ((login ??= token() ?? '') === '') throw new Error('not signed in to Vercel: run vercel login');
    const q = `slug=${encodeURIComponent(team)}`;
    let p;
    try { p = get(`/v9/projects/${encodeURIComponent(project)}?${q}`, login); }
    catch (e) { throw e?.status === 404 ? new Error(`no Vercel project ${project} under team ${team}`) : e; }
    const target = p?.targets?.production;
    if (typeof target?.id !== 'string' || !target.id) throw new Error(`Vercel project ${project} has no production target`);
    const sha = commitOf(target) ?? commitOf(get(`/v13/deployments/${encodeURIComponent(target.id)}?${q}&withGitRepoInfo=true`, login));
    if (!sha) throw new Error(`Vercel deployment ${target.id} of ${project} names no git commit`);
    return { id: target.id, sha };
  };
}
// A Vercel deployment's git commit: its GitHub meta, else its git source.
const commitOf = (d) => [d?.meta?.githubCommitSha, d?.gitSource?.sha].find((s) => SHA.test(String(s ?? ''))) ?? null;

export function firstLine(e) { return String(e?.stderr || e?.message || e).trim().split('\n')[0]; }

// The first production release holding one merged PR, for desk-checkout's GitHub collector:
//   node ship-times.mjs first <owner/repo> <pr> <merged_at> <merge sha>
// prints one JSON line, read the way the post-merge watch reads it (shipReader on the prod target):
// {state: 'live', at, url, deployment} | {state: 'none', why} (not live: none holds it, or a rollback)
// | {state: 'unread', why}. A 'none' with `recorded: false` means no production environment has any
// deployment record at all (the repo does not deploy through them), not that one is missing this merge.
// Whether a deployment holds the merge is read from GitHub's compare, so no checkout of the repo is needed.
export function firstProd(repo, pr, mergedAt, sha, gh = ghRead) {
  const base = ghDeploys(repo, null, gh);
  let recorded = 0;
  const deploys = {
    ...base,
    list: (...a) => { const l = base.list(...a); recorded += l.length; return l; },
    contains: (shas, head) => {
      try {
        const st = JSON.parse(gh(['api', `repos/${repo}/compare/${shas[0]}...${head}`])).status;
        return st === 'ahead' || st === 'identical';
      } catch { return null; }
    },
  };
  const merge = { ticket: `#${pr}`, pr, merged_at: mergedAt, shas: [sha] };
  const r = shipReader({ merges: [merge], have: [], targets: ['prod'], deploys, at: new Date().toISOString() });
  r.judge(merge);
  const out = r.done();
  const shipped = out.written.find((w) => w.kind === 'shipped');
  if (shipped) return { state: 'live', at: shipped.prod_at, url: shipped.url, deployment: shipped.deployment };
  if (out.unread.length) return { state: 'unread', why: out.unread[0] };
  return { state: 'none', why: out.unshipped[0]?.why ?? 'no production deployment holds it', recorded: recorded > 0 };
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  first(repo, pr, mergedAt, sha) {
    if (!repo || !pr || !mergedAt || !sha) { console.error('usage: ship-times.mjs first <owner/repo> <pr> <merged_at> <merge sha>'); process.exit(2); }
    console.log(JSON.stringify(firstProd(repo, Number(pr), mergedAt, sha)));
  },
};
if (isMain(import.meta.url, process.argv[1]) && Object.hasOwn(SUBCOMMANDS, process.argv[2])) SUBCOMMANDS[process.argv[2]](...process.argv.slice(3));
