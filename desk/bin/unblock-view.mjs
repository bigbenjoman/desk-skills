// The unblock map: for each repo, the few roots that hold every ticket desk-q lists as Waiting, Needs you
// or Put off, what clearing each one frees, who acts, and in what order. Built over the wait graph's typed
// edges (wait-graph.mjs), so the two can never disagree; it reads and never acts.
//
//   import { buildView, unblockView, unblockLines } from './unblock-view.mjs'
//   buildView(batches, { now, ... })   -> the view of every repo with a batch, pure over loadBatches' batches
//   unblockView({ now })               -> the last view built while its inputs stand, else a new one,
//                                         kept in ~/.desk-autopilot/unblock/view.json
//
// A view: { v, at, fingerprint, unread, repos: [{ slug, headline, counts, roots, path, items, unexplained }] }.
//   counts       { waiting, needs, putoff }: ticket rows, as desk-q groups them. A needs-you item that is no
//                ticket's row (a check after merge, an ask of the repo) has no node in the graph, so none here
//   roots        ranked (byRank), each { id, kind, key, label, repo, batch, action, who, authority,
//                desk_may_act, holds_worker, frees, since, age_hours, dead, question }
//     holds_worker clearing it lets a ticket start straight away, or fills a free slot; never one put off
//     authority    desk-auto (desk clears it unasked), desk-ask (desk does it after one yes),
//                  person:<name>, session:<name>, or outside (a ticket in no batch)
//     desk_may_act yes, ask or no: the same, for a reader that only asks whether desk may
//     frees        { count, startable, closes, later }, ticket keys. startable: those that can take a worker
//                  once it clears, a chain behind it included; closes: the Needs-you and Put-off rows it
//                  ends, some of them startable too; later: those another root holds as well. count is the
//                  tickets in startable or closes
//   path         the steps in the order to take them, each { step, action, who, authority, desk_may_act,
//                roots, items, holds_worker, frees, starts, then, after }. Person roots of one action are one
//                step, `items` naming each ticket or PR it settles. starts: what can start as soon as the
//                step is done; then: [{ key, frees }], what each ticket it frees releases once it merges, in
//                order; after: the steps that must come first
//   items        a row per blocked ticket: { key, batch, state, what, held_by, root, roots, who_acts }, root
//                the highest-ranked of roots
//   unexplained  rows no root holds: { key, batch, row, why }
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHeld } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import * as E from './desk-env.mjs';
import { lock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { archivePath } from './queue-store.mjs';
import { buildGraph, graphOptions, loadBatches } from './wait-graph.mjs';

const VERSION = 1;
const HOUR_MS = 60 * 60 * 1000;
// A view older than this is built again whatever its files say: a park that ages into Needs you, or a merge
// driver or session that ends, changes the map and writes no file.
export const REBUILD_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 10_000;

// ---- roots -------------------------------------------------------------------------------------

const ACTORS = new Set(['person', 'session']);
// The reasons a person edge gives that only restate the ticket's own wait: with another edge beside it, the
// person is not a second thing to clear.
const RESTATES = new Set(['stuck', 'parked', 'hold']);
const WORKABLE = new Set(['queued', 'triaged', 'parked', 'failed']);

// Node `n`'s edges to other work (`waits`) and to whoever acts on it (`acts`). Beside a wait, an actor edge
// counts only where it asks for something of its own.
function split(nodes, n) {
  const isActor = (e) => ACTORS.has(nodes.get(e.to)?.kind);
  const edges = n.edges ?? [];
  const waits = edges.filter((e) => !isActor(e)), acts = edges.filter(isActor);
  // Parked on a question of its own with holds kept beside it: the answer and the blockers are both owed.
  const both = n.t?.state === 'parked' && !isHeld(n.t) && n.waits.length > 0;
  return { waits, acts: waits.length && !both ? acts.filter((e) => e.kind === 'person' && !RESTATES.has(e.why)) : acts };
}

// What each root waits for as one action, by its question's words: two people-shaped asks with the same
// action and the same person are one step. A question that names none of these is a step of its own.
const ACTIONS = [
  ['one priced run', /\bpriced run\b|\bpaid run\b|\bspend (?:up to )?[£$€]\s?\d/i],
  ['one phone session', /\bphone (?:session|call|check|test)s?\b|\bon (?:an?|your|the) (?:real |physical )?(?:phone|handset|device|iphone|android)\b/i],
  ['one round of production OKs', /\b(?:ok|okay|approve|approval|go-ahead|sign-?off|grant|run|apply|deploy|promote|flip|set)\b[^.?!\n]{0,60}\bprod(?:uction)?\b/i],
  ['one session on staging', /\b(?:check|open|look|click|walk|try|test|verify|browse)\b[^.?!\n]{0,60}\bstaging\b/i],
  ['one sitting of sign-ins', /\b(?:sign|log)(?:ged|ed)?[ -]?in\b/i],
  ['one sign-off sitting', /\bsign(?:ed)?[ -]?off\b/i],
];
export const actionOf = (question) => ACTIONS.find(([, re]) => re.test(String(question ?? '')))?.[0] ?? null;

const mayAct = (authority) => (authority === 'desk-auto' ? 'yes' : authority === 'desk-ask' ? 'ask' : 'no');

// Who clears root `n` and what they do: { who, authority, action, together }. `together` is the action it
// can share with other roots of the same person, or null.
function clearing(n, { acts, incoming, nodes, graph, me, mayMerge }) {
  const person = (name, action, together = null) => ({ who: name, authority: `person:${name}`, action, together });
  const desk = (action, authority = 'desk-auto') => ({ who: 'desk', authority, action, together: null });
  if (acts.length) {
    // A relayed approval waits on the session it came through too, but only the person's own word counts.
    const e = acts.find((x) => nodes.get(x.to).kind === 'person') ?? acts[0];
    const to = nodes.get(e.to), together = actionOf(n.t?.park?.question);
    if (to.kind === 'session') return { who: to.key, authority: `session:${to.key}`, action: `take ${n.key} in ${to.key}`, together: null };
    if (n.kind === 'pr') return person(to.key, `settle ${n.key}`);
    if (e.why === 'unadmitted') return person(to.key, `admit ${n.key}`, 'one admit');
    if (e.why === 'approval') return person(to.key, `approve ${n.key} yourself`, 'one approval');
    if (e.why === 'failed') return person(to.key, `requeue or drop ${n.key}`);
    if (e.why === 'pr-closed') return person(to.key, `say what replaces ${n.key}'s closed PR`);
    if (e.why === 'worktree') return person(to.key, `free ${n.key}'s worktree`);
    return person(to.key, `answer ${n.key}`, together);
  }
  switch (n.kind) {
    case 'pr': {
      const epic = incoming.some((e) => e.kind === 'epic-merge');
      const states = [...new Set(incoming.flatMap((e) => (e.kind === 'pr-state' ? e.states : [])))];
      if (states.length) return desk(`clear ${n.key} (${states.join(', ')})`);
      const may = mayMerge(n), action = `merge ${epic ? 'epic ' : ''}${n.key}`;
      return may === 'no' ? person(me, action) : desk(action, may === 'yes' ? 'desk-auto' : 'desk-ask');
    }
    case 'epic': return desk(`open the epic PR of ${n.key}`);
    case 'driver': return desk(`restart the merge ${n.key}`);
    case 'design': return { who: 'an interactive session', authority: 'session:an interactive session', action: `render ${n.urls?.length || 'the'} design(s)`, together: null };
    case 'health': return /^none needed/i.test(n.fix ?? '') ? desk(`wait out ${n.key}`) : person(me, `fix ${n.key}${n.fix ? `: ${n.fix}` : ''}`);
    case 'backlog': return n.reasons?.length ? desk(`make one of ${n.reasons.length} refused candidate(s) ready to start`, 'desk-ask') : person(me, 'add work: no candidate was found');
    case 'outside': {
      const from = n.seenFrom?.[0], owner = from ? graph.ownerFrom(from.stateDir, n.key).owner : 'unknown';
      if (owner === 'person') return person(me, `finish ${n.key}`);
      return { who: owner === 'unknown' ? 'owner unknown' : owner, authority: 'outside', action: `finish ${n.key}, in no batch`, together: null };
    }
    default: return graph.ownerFrom(n.stateDir, n.key).owner === 'person' ? person(me, `clear ${n.key}`) : desk(`finish ${n.key}`);
  }
}

const RANK = ['desk-auto', 'desk-ask', 'person', 'session', 'outside'];
const rankOf = (authority) => RANK.indexOf(authority.split(':')[0]);
// Highest first: what holds a worker now, then by tickets it lets start, then by rows it closes, then desk's
// before the person's, then the oldest.
const byRank =(a, b) => Number(b.holds_worker) - Number(a.holds_worker)
  || b.frees.startable.length - a.frees.startable.length
  || b.frees.closes.length - a.frees.closes.length
  || rankOf(a.authority) - rankOf(b.authority)
  || (Date.parse(a.since ?? '') || Infinity) - (Date.parse(b.since ?? '') || Infinity) || 0;

const earliest = (list) => list.filter((s) => Number.isFinite(Date.parse(s ?? ''))).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

// The map of repo `slug` over `graph`.
function repoView(slug, graph, { now, me, mayMerge, dead }) {
  const { nodes } = graph;
  const parts = new Map();
  const of = (id) => { if (!parts.has(id)) parts.set(id, split(nodes, nodes.get(id))); return parts.get(id); };
  const incoming = new Map();
  for (const e of graph.edges) incoming.set(e.to, [...(incoming.get(e.to) ?? []), e]);

  // The roots a node's waits end at, itself where it waits on nothing else or asks something of its own.
  const memo = new Map();
  const rootsOf = (start) => {
    if (memo.has(start)) return memo.get(start);
    const roots = new Set(), seen = new Set([start]), left = [start];
    while (left.length) {
      const id = left.pop(), { waits, acts } = of(id);
      if (!waits.length || acts.length) roots.add(id);
      for (const e of waits) if (!seen.has(e.to)) { seen.add(e.to); left.push(e.to); }
    }
    memo.set(start, roots);
    return roots;
  };
  // The tickets that must be worked before `id` can start: through its PRs, epics and finished blockers.
  const nextMemo = new Map();
  const nextOf = (id) => {
    if (nextMemo.has(id)) return nextMemo.get(id);
    const next = new Set(), seen = new Set([id]), left = of(id).waits.map((e) => e.to);
    while (left.length) {
      const x = left.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      const n = nodes.get(x);
      if (n.t && n.t.state !== 'done') next.add(x);
      else left.push(...of(x).waits.map((e) => e.to));
    }
    nextMemo.set(id, next);
    return next;
  };

  const tickets = [...nodes.values()].filter((n) => n.kind === 'ticket' && n.repo === slug && n.t && (n.row || (n.t.state !== 'done' && n.edges.length)));
  const rows = tickets.filter((n) => n.row);
  const slots = [...nodes.values()].filter((n) => n.kind === 'slot' && n.repo === slug);
  const behind = new Map();
  for (const n of [...tickets, ...slots]) for (const r of rootsOf(n.id)) behind.set(r, [...(behind.get(r) ?? []), n]);

  const keysOf = (list) => list.map((n) => n.key);
  // Whether clearing root `id` leaves the ticket itself still to be worked: one waiting on an answer.
  const asks = (id) => !!nodes.get(id).t && nodes.get(id).t.state !== 'done' && of(id).acts.length > 0;
  // What clearing every root of `ids` together frees, and which of it can start straight away.
  const freed = (ids) => {
    const set = new Set(ids);
    const held = [...new Set(ids.flatMap((id) => behind.get(id) ?? []))];
    const mine = held.filter((n) => n.kind === 'ticket' && (!set.has(n.id) || of(n.id).acts.length));
    const sole = mine.filter((n) => [...rootsOf(n.id)].every((r) => set.has(r)));
    const startable = sole.filter((n) => WORKABLE.has(n.t.state)), closes = sole.filter((n) => n.row && n.row !== 'Waiting');
    const starts = startable.filter((n) => [...nextOf(n.id)].every((x) => set.has(x) && !asks(x)));
    return {
      startable, starts,
      holdsWorker: ids.some((id) => !dead(id)) && (held.some((n) => n.kind === 'slot') || starts.some((n) => n.row !== 'Put off' && !(set.has(n.id) && dead(n.id)))),
      frees: { count: new Set([...startable, ...closes]).size, startable: keysOf(startable), closes: keysOf(closes), later: keysOf(mine.filter((n) => !sole.includes(n))) },
    };
  };

  const roots = [];
  for (const [id, held] of behind) {
    const n = nodes.get(id), f = freed([id]);
    // A ticket waiting on nothing and holding nothing is no root: its row is unexplained.
    if (!of(id).acts.length && !held.some((x) => x.id !== id)) continue;
    // An open PR that nothing but its own merge waits on holds no row.
    if (!f.frees.count && !f.frees.later.length && !f.holdsWorker) continue;
    const into = incoming.get(id) ?? [], acts = of(id).acts;
    const c = clearing(n, { acts, incoming: into, nodes, graph, me, mayMerge });
    const since = earliest((acts.length ? acts : into).map((e) => e.since));
    const epic = n.kind === 'pr' && into.some((e) => e.kind === 'epic-merge');
    roots.push({ id, kind: epic ? 'epic-pr' : n.kind, key: n.key, label: `${epic ? 'epic ' : ''}${n.key}`, repo: n.repo ?? null, batch: n.batch ?? null, action: c.action, who: c.who, authority: c.authority,
      desk_may_act: mayAct(c.authority), holds_worker: f.holdsWorker, frees: f.frees, since, age_hours: since == null ? null : Math.max(0, Math.round((now - Date.parse(since)) / HOUR_MS * 10) / 10),
      dead: dead(id), question: n.t?.park?.question ?? null, together: c.together });
  }
  roots.sort((a, b) => byRank(a, b) || a.id.localeCompare(b.id));

  // Person roots of one action are one step.
  const groups = new Map();
  for (const r of roots) {
    const k = r.together ? `${r.authority}\n${r.together}` : r.id;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const steps = [...groups.values()].map((rs) => {
    const ids = rs.map((r) => r.id), f = freed(ids), set = new Set(ids);
    return { action: rs.length > 1 ? `${rs[0].together}: ${rs.map((r) => r.key).join(', ')}` : rs[0].action,
      who: rs[0].who, authority: rs[0].authority, desk_may_act: rs[0].desk_may_act, roots: ids, items: rs.map((r) => r.key), holds_worker: f.holdsWorker, frees: f.frees,
      starts: keysOf(f.starts), then: chainOf(f.startable, nextOf), since: earliest(rs.map((r) => r.since)),
      // The roots one of its own also waits behind.
      needs: new Set(ids.flatMap((id) => of(id).waits.flatMap((e) => [...rootsOf(e.to)])).filter((id) => !set.has(id))) };
  }).sort(byRank);
  const path = [];
  while (steps.length) {
    const placed = new Set(path.flatMap((s) => s.roots)), listed = new Set(steps.flatMap((s) => s.roots));
    const ready = steps.findIndex((s) => [...s.needs].every((id) => placed.has(id) || !listed.has(id)));
    path.push(...steps.splice(Math.max(ready, 0), 1)); // steps that need each other are taken by rank
  }
  const stepOf = new Map(path.flatMap((s, i) => s.roots.map((id) => [id, i + 1])));

  const place = new Map(roots.map((r, i) => [r.id, i]));
  const items = [], unexplained = [];
  for (const n of rows) {
    const mine = [...rootsOf(n.id)].filter((id) => place.has(id)).sort((a, b) => place.get(a) - place.get(b));
    if (!mine.length) {
      unexplained.push({ key: n.key, batch: n.batch ?? null, row: n.row, why: n.edges.length ? 'its waits go round in a circle' : 'it waits on nothing the graph reads' });
      continue;
    }
    const { waits, acts } = of(n.id), r = roots[place.get(mine[0])];
    items.push({ key: n.key, batch: n.batch ?? null, state: n.row, what: n.b?.triage?.(n.key)?.summary ?? null, held_by: nodes.get((waits[0] ?? acts[0]).to).key, root: r.id, roots: mine, who_acts: r.who });
  }

  const count = (row) => rows.filter((n) => n.row === row).length;
  const top = roots[0];
  return {
    slug,
    headline: !rows.length && !roots.length ? 'Nothing is blocked.'
      : `${rows.length} blocked ticket(s) come down to ${roots.length} root(s)${top ? `. First: ${top.label}, which frees ${top.frees.count} (${WHO[top.desk_may_act](top)})` : ''}.`,
    counts: { waiting: count('Waiting'), needs: count('Needs you'), putoff: count('Put off') },
    roots: roots.map(({ together, ...r }) => r),
    path: path.map(({ needs, since, ...s }, i) => ({ step: i + 1, ...s, after: [...new Set([...needs].map((id) => stepOf.get(id)).filter(Boolean))].sort((a, b) => a - b) })),
    items, unexplained,
  };
}
const WHO = { yes: () => 'desk', ask: () => 'desk, after your yes', no: (r) => r.who };

// Each ticket of `list` that others of it wait behind, nearest the root first: [{ key, frees }].
function chainOf(list, nextOf) {
  const inList = new Set(list.map((n) => n.id)), depth = new Map();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    depth.set(id, 0); // a circle within the chain ends here
    depth.set(id, Math.max(0, ...[...nextOf(id)].filter((x) => inList.has(x)).map((x) => depthOf(x) + 1)));
    return depth.get(id);
  };
  const after = new Map();
  for (const n of list) for (const x of nextOf(n.id)) if (inList.has(x)) after.set(x, [...(after.get(x) ?? []), n.key]);
  return list.filter((n) => after.has(n.id)).map((n) => ({ key: n.key, frees: after.get(n.id), depth: depthOf(n.id) }))
    .sort((a, b) => a.depth - b.depth || b.frees.length - a.frees.length).map(({ depth: _, ...x }) => x);
}

// Whether desk may merge PR `pr` of batch `b`: `yes` where the config grants it or the batch's tap covers
// the PR, `ask` where one yes would let it, `no` where the person merges.
export function mergeSay(b, pr) {
  const orUnset = (id) => E.repoPermissionOrUnset(b.repo, id);
  try {
    const { by } = E.mergeGrant(b.q, orUnset);
    if (by === 'config' || (by === 'batch' && b.q?.approved?.merge?.heads?.[pr] != null)) return 'yes';
    return by === 'batch' || E.mergeGrant({ approved: { merge: true } }, orUnset).by ? 'ask' : 'no';
  } catch { return 'no'; }
}

// The view of every repo of `batches` (wait-graph.mjs loadBatches), and of each of `slugs`. `person` and
// `prWhy` are buildGraph's; `mergeOf(batch, pr)` is mergeSay's answer.
export function buildView(batches, { now = Date.now(), slugs = [], person = null, prWhy = null, mergeOf = mergeSay } = {}) {
  const graph = buildGraph(batches, { person, prWhy });
  const deadOf = new Map(graph.roots.filter((r) => r.dead).map((r) => [r.id, r.dead]));
  const dead = (id) => {
    const off = graph.nodes.get(id).edges?.find((e) => e.kind === 'put-off');
    return deadOf.get(id) ?? (off ? { why: 'put off', by: off.by ?? null, at: off.since ?? null } : null);
  };
  const mayMerge = (n) => { const b = batches.find((x) => x.repo === n.repo && (x.batch ?? null) === n.batch); return b ? mergeOf(b, n.pr) : 'no'; };
  const all = [...new Set([...slugs, ...batches.map((b) => b.repo)])].filter((s) => s != null);
  return { v: VERSION, at: new Date(now).toISOString(), repos: all.map((slug) => repoView(slug, graph, { now, mayMerge, dead, me: batches.find((b) => b.repo === slug && b.me)?.me ?? person ?? 'you' })) };
}

// ---- the kept view -----------------------------------------------------------------------------

const unblockDir =() => join(E.HOME, '.desk-autopilot', 'unblock');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// The files the view is read from, by batch: its queue and archive, and in its state folder what the graph
// and a ticket's row read.
const STATE_FILES = ['health.json', 'intake.json', 'candidate-admit.json', 'not-now.jsonl', 'archive-driver-stopped.json', 'passes.jsonl'];
const STATE_DIRS = ['triage', 'orchestrators'];
function inputFiles(repos = E.configuredRepos()) {
  const files = [];
  for (const { slug, config } of repos) {
    files.push(config);
    let list = [];
    try { list = listBatches(slug); } catch { /* loadBatches names it unread */ }
    for (const b of list) {
      files.push(b.queue, archivePath(b.queue), ...STATE_FILES.map((f) => join(b.state, f)));
      for (const d of STATE_DIRS) {
        try { files.push(...readdirSync(join(b.state, d)).sort().map((f) => join(b.state, d, f))); } catch { /* none kept */ }
      }
    }
  }
  return files;
}
// The inputs' names, sizes and times, with this code's own path, which each release changes.
function fingerprint(repos) {
  const parts = inputFiles(repos).map((f) => { try { const s = statSync(f); return `${f}\t${s.mtimeMs}\t${s.size}`; } catch { return `${f}\t-`; } });
  return createHash('sha256').update([fileURLToPath(import.meta.url), ...parts].join('\n')).digest('hex').slice(0, 16); // cut-ok: a hash
}

// The view of every configured repo: the kept one while no input has changed and it is under REBUILD_MS old,
// else one built now and kept. A build another process is making is waited for up to `waitMs`, then made
// here without being kept.
export function unblockView({ now = Date.now(), dir = unblockDir(), waitMs = LOCK_WAIT_MS } = {}) {
  const repos = E.configuredRepos(), file = join(dir, 'view.json'), held = join(dir, 'build.lock');
  const kept = (fp) => {
    const v = readJson(file), age = now - Date.parse(v?.at ?? '');
    return v?.v === VERSION && v.fingerprint === fp && age >= 0 && age < REBUILD_MS ? v : null;
  };
  const build = (fp) => {
    const { batches, unread } = loadBatches({ slugs: repos.map((r) => r.slug) });
    return { ...buildView(batches, { now, slugs: repos.map((r) => r.slug), ...graphOptions() }), fingerprint: fp, unread };
  };
  let fp = fingerprint(repos);
  const last = kept(fp);
  if (last) return last;
  mkdirSync(dir, { recursive: true });
  try { lock(held, { waitMs }); } catch { return build(fp); }
  try {
    // Another process may have built it while this one waited. Read before the build, so a file that
    // changes during it makes the next view a new one.
    fp = fingerprint(repos);
    const theirs = kept(fp);
    if (theirs) return theirs;
    const view = build(fp);
    writeJsonAtomic(file, view);
    return view;
  } finally { unlock(held); }
}

// A repo's view as plain lines: its headline, then its path.
export function unblockLines(r) {
  const n = (list, word) => (list.length ? `${word} ${list.length}` : null);
  return [r.headline, ...r.path.map((s) => {
    const does = [n(s.frees.startable, 'lets start'), n(s.frees.closes, 'closes'), n(s.frees.later, 'helps free')].filter(Boolean).join(', ');
    return `${s.step}. ${s.action} (${WHO[s.desk_may_act](s)})${does ? `: ${does}` : ''}${s.after.length ? `, after step ${s.after.join(', ')}` : ''}`;
  }), ...(r.unexplained.length ? [`Not explained: ${r.unexplained.map((u) => u.key).join(', ')}`] : [])];
}
