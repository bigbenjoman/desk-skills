#!/usr/bin/env node
// Which scored models the listed subscriptions offer: each account's own model list, read from its tool, written into
// the owner's Models snapshot (models-store.mjs) as routes, the entitlements that stand behind them and one pool per
// account. It spends no model turn, chooses nothing for a worker, and touches no score.
//
//   node models-routes.mjs build    build them now; exit 1 where a list could not be read
//   node models-routes.mjs run      the day's reads for the supervisor, once a local day on this computer: the build, then
//                                   Artificial Analysis's free feed (models-general.mjs) and Arena's coding board
//                                   (models-arena.mjs), each whatever came of the others. It says what came of each, a
//                                   failure and each name on the board with no match included, and prints nothing once the day's
//                                   have gone, or while this computer holds no Models data
//
// A Claude login is asked by the CLI's initialize request (model-list.mjs), a Codex one by the catalog codex keeps in
// its folder (codex-catalog.mjs), and OpenCode Go by its public list (logins.mjs readGoList), for a subscription
// whose key file can be read. A Token Pass one with such a key offers the fixed list desk holds
// (endpoint-subscriptions.mjs). One that is off, or that is or may be another owner's (subscription-owners.mjs), is
// not asked and gets nothing.
//
// A route names the tools its harness gives a worker (worker-tools.mjs) and its model's window: a Claude model's by its
// version (model-windows.mjs), any other's as the list it came from gives it, or none.
//
// A listed model is a scored one only by an exact name: an alias in force, else the release's own name written the
// same but for case and for a space, dot, dash or underscore between its parts (`gpt-6.3-astra`, `GPT-6.3 Astra`). A
// match by the release's name is recorded as an alias. A name that fits none, or more than one, is printed and gets
// no route, and neither does a Fable model.
//
// An entitlement stands for STANDS_MS from when its list was given. A list that cannot be read leaves its login's as
// they were, to run out. Only entitlements this made (BUILT_SOURCE) are replaced, with the routes and pools only they used;
// a published one goes only where its login has left the file or its account's allowance.
import { join } from 'node:path';
import { signedIn } from './bench-credits.mjs';
import { readCatalog } from './codex-catalog.mjs';
import * as E from './desk-env.mjs';
import { tryLockFile, unlockFile, writeJsonAtomic } from './dir-lock.mjs';
import { endpointRow, isEndpointKind } from './endpoint-subscriptions.mjs';
import { isMain } from './is-main.mjs';
import { GO, KIND_LABEL, PROVIDER_OF, checkLogin, loginEnv, loginUnusable, numbered, readGoList, readKey, readSubscriptions, subscriptionPools, tilde } from './logins.mjs';
import { localDay } from './machine.mjs';
import { modelRows } from './model-list.mjs';
import { contextWindow } from './model-windows.mjs';
import { ARENA, matchBoard } from './models-arena.mjs';
import { idFrom } from './models-benchmarks.mjs';
import { MAX_BYTES, readCatalogue, refresh } from './models-catalogue.mjs';
import { isFable, iso, over } from './models-common.mjs';
import { GENERAL } from './models-general.mjs';
import { ownerHere, ownersHere, routesDue, routesStamp, sessionOwner } from './models-owner.mjs';
import { dayText } from './models-scores.mjs';
import { BUILT_SOURCE, accountHash, amend, keyOf, readModels } from './models-store.mjs';
import { same } from './queue-store.mjs';
import { subscriptionOwners } from './subscription-owners.mjs';
import { HARNESS_TOOLS } from './worker-tools.mjs';

export const STANDS_MS = 48 * 60 * 60 * 1000;
// The CLI each kind's work runs in: desk runs an endpoint subscription's model in Claude Code.
const harnessOf = (kind) => (kind === 'codex' ? 'codex' : 'claude');

// ---- the lists -------------------------------------------------------------------------------------------
// What each kind lists for one login, `path` the name a route is kept by and `names` what the model may be scored as,
// `context` its window in tokens, null where nothing gives one, and when its provider gave the list, in ms.
//   -> { rows: [{ path, names, efforts, context }], at }; throws where it cannot be read
const READ = {
  async claude(login, { env, now }) {
    const rows = await modelRows(loginEnv(login, signedIn(env)), MAX_BYTES);
    if (!rows) throw new Error('Claude Code gave no model list');
    // `opus[1m]` is Opus with a longer context, and a dated id is that release.
    return { at: now, rows: rows.map((m) => ({ path: m.id.replace(/\[.*\]$/, ''), efforts: m.efforts })).map((m) => ({ ...m, names: [m.path.replace(/-\d{8}$/, '')], context: contextWindow(m.path) })) };
  },
  async codex(login, { env, now }) {
    const cat = readCatalog(loginEnv(login, env));
    if (cat.unreadable) throw new Error(`its model catalog is unreadable (${cat.unreadable})`);
    const at = Date.parse(cat.fetched_at);
    if (!Number.isFinite(at)) throw new Error('its model catalog does not say when Codex fetched it');
    if (at + STANDS_MS <= now) throw new Error(`Codex last fetched its model catalog on ${iso(at).slice(0, 10)}`); // cut-ok: an ISO time's day
    return { at: Math.min(at, now), rows: cat.models.map((slug) => ({ path: slug, names: [slug], efforts: cat.efforts[slug], context: cat.contexts[slug] })) };
  },
  async [GO](login, { now, goList }) {
    return { at: now, rows: (await goList()).map((m) => ({ path: m.model, names: [m.id, m.name].filter(Boolean), efforts: m.efforts, context: m.context })) };
  },
};
// A kind that serves a fixed list (Token Pass) has no list to ask for: desk's own copy is it, less each model's vendor.
const fixedList = (kind) => async (login, { now }) => ({ at: now, rows: (endpointRow(kind).models ?? []).map((m) => ({ path: `${kind}/${m}`, names: [m.slice(m.lastIndexOf('/') + 1)], efforts: endpointRow(kind).efforts?.[m] ?? [], context: endpointRow(kind).contexts?.[m] ?? null })) }); // cut-ok: from a slash's position
// Why login `s` cannot be asked, or null.
function unusable(s, env) {
  if (isEndpointKind(s.tool)) return readKey(s.dir).why ?? null;
  const check = checkLogin(s, { env: signedIn(env) });
  if (check.state === 'error') return check.why;
  const no = loginUnusable(s, check);
  return !no ? null : no.kind === 'signed out' ? 'it is signed out' : 'it is signed in to another account';
}

// The list of each account in `subs` that may be asked, by the logins it was read for; of several logins on one
// account the newest list is that account's.
//   -> [{ kind, names, account, list: { rows, at } | null, unread: [{ name, why }] }]
async function readLists(subs, mayAsk, { env, now }) {
  const byName = new Map(numbered(subs).map((s) => [`${s.tool} ${s.name}`, s])), out = [];
  let go = null;
  const goList = () => (go ??= readGoList());
  for (const { kind, names, account } of subscriptionPools(subs)) {
    const logins = names.map((n) => byName.get(`${kind} ${n}`)).filter(mayAsk);
    if (!logins.length) continue;
    const unread = [], lists = [];
    for (const s of logins) {
      const why = unusable(s, env);
      if (why) { unread.push({ name: s.name, why }); continue; }
      try { lists.push({ name: s.name, ...await (READ[kind] ?? fixedList(kind))(s, { env, now, goList }) }); } catch (e) { unread.push({ name: s.name, why: e.message }); }
    }
    const list = lists.sort((a, b) => b.at - a.at)[0] ?? null;
    out.push({ kind, names: lists.map((l) => l.name), account, list, unread });
  }
  return out;
}

// ---- which scored model a listed one is --------------------------------------------------------------------
const spelt = (name) => name.toLowerCase().replace(/[\s._-]+/g, '-');
// Claude Code's ids all begin `claude-`, which a release's name may leave out.
const releaseSpelt = (release, kind) => { const s = spelt(release); return kind === 'claude' && !s.startsWith('claude-') ? `claude-${s}` : s; };
//   -> { model, how: 'alias' | 'name' } | { why: 'not_allowed' | 'unknown' | 'ambiguous' }
function modelFor({ path, names }, kind, { models, aliases }, now) {
  if ([path, ...names].some(isFable)) return { why: 'not_allowed' };
  const aliased = new Set(aliases.filter((a) => a.name === path && over(a.from, now) && !over(a.to, now)).map((a) => a.model_id));
  const wanted = names.map(spelt);
  const found = models.filter((m) => (aliased.size ? aliased.has(m.id) : wanted.includes(releaseSpelt(m.release, kind))));
  if (found.length !== 1) return { why: found.length ? 'ambiguous' : 'unknown' };
  const [model] = found;
  if (isFable(model.release) || aliases.some((a) => a.model_id === model.id && isFable(a.name))) return { why: 'not_allowed' };
  return { model, how: aliased.size ? 'alias' : 'name' };
}

// ---- the snapshot --------------------------------------------------------------------------------------------
const said = ({ id, version, captured_at, ...r }) => r;
const loginOf = (e) => `${e.subscription.kind} ${e.subscription.name}`;

// Snapshot `s` with the routes `lists` give in place of the ones an earlier build made. `ever` and `accounts` are as
// models-store.mjs amend gives them, `subs` the subscriptions file.
//   -> { snapshot, accounts: [{ kind, names, listed, releases, unknown, ambiguous, not_allowed }], dropped: how many
//        logins had a published entitlement that no longer fits their account }
function withRoutes(s, ever, accounts, { owner, lists, subs, now }) {
  const at = iso(now), base = { owner, captured_at: at };
  // The current record of a key is the first of `ever`, so it is the one kept.
  const held = new Map(ever.map(({ table, record }) => [`${table} ${keyOf(table, record)}`, record]).reverse());
  // The record of `fields` in `table`, with the id and version it has had.
  const record = (table, fields) => {
    const key = keyOf(table, fields), old = held.get(`${table} ${key}`);
    if (old && same(said(old), said({ ...base, ...fields }))) return old;
    return { ...base, ...fields, id: old?.id ?? fields.id ?? idFrom(owner, table, key), version: (old?.version ?? 0) + 1 };
  };
  const put = (table, r) => { const i = s[table].findIndex((x) => x.id === r.id); if (i < 0) s[table].push(r); else s[table][i] = r; return r; };

  // Each account's one pool, by its logins: the one a published entitlement of theirs draws on, so what the person
  // published stands, else the one its logins have, else the one recorded for the account, else one of its own. Never
  // one recorded for another account, which a login signed in to a new account had.
  const made = s.entitlements.filter((e) => e.source === BUILT_SOURCE), published = s.entitlements.filter((e) => e.source !== BUILT_SOURCE);
  // A login whose account cannot be read has one made from its name, which may since have been recorded for an account
  // it was on: then the next one no account is recorded for.
  const unrecorded = (login) => { for (let n = 0; ; n++) { const id = idFrom(owner, 'pool', login, ...(n ? [n] : [])); if (!accounts[id]) return id; } };
  const pools = new Map(subscriptionPools(subs).flatMap(({ kind, names, account }) => {
    const logins = names.map((n) => `${kind} ${n}`), hash = account && accountHash(kind, account);
    const had = (rows) => rows.find((e) => logins.includes(loginOf(e)) && (!hash || (accounts[e.pool_id] ?? hash) === hash))?.pool_id;
    const id = had(published) ?? had(made) ?? (hash ? Object.keys(accounts).find((p) => accounts[p] === hash) ?? idFrom(owner, 'pool', hash) : unrecorded(logins[0]));
    return logins.map((l) => [l, id]);
  }));
  const unread = new Set(lists.flatMap((l) => l.unread.map((u) => `${l.kind} ${u.name}`)));

  // One on another pool than its account's would have the whole build refused, and no longer counts as it is.
  s.entitlements = s.entitlements.filter((e) => pools.get(loginOf(e)) === e.pool_id && (e.source !== BUILT_SOURCE || unread.has(loginOf(e))));
  const dropped = new Set(published.filter((e) => !s.entitlements.includes(e)).map(loginOf)).size;
  const others = new Set(s.entitlements.map((e) => keyOf('entitlements', e)));

  const results = lists.filter((l) => l.list).map(({ kind, names, list }) => {
    const out = { kind, names, listed: new Set(list.rows.map((r) => r.path)).size, releases: new Set(), unknown: new Set(), ambiguous: new Set(), not_allowed: new Set() };
    for (const row of list.rows) {
      const { model, how, why } = modelFor(row, kind, s, now);
      if (!model) { out[why].add(row.path); continue; }
      out.releases.add(model.release);
      if (how === 'name') put('aliases', record('aliases', { name: row.path, model_id: model.id, from: at, to: null, missing: { to: 'not_published' } }));
      for (const effort of row.efforts.length ? row.efforts : [null]) {
        const harness = harnessOf(kind), { context } = row;
        const route = put('routes', record('routes', { model_id: model.id, provider: PROVIDER_OF[kind], path: row.path, harness, harness_version: null, effort, tools: [...HARNESS_TOOLS[harness]], context, region: null,
          missing: { harness_version: 'not_observed', region: 'not_published', ...(context === null ? { context: 'not_published' } : {}), ...(effort === null ? { effort: 'not_published' } : {}) } }));
        for (const name of names) {
          const pool = put('pools', record('pools', { id: pools.get(`${kind} ${name}`), provider: PROVIDER_OF[kind] }));
          const e = record('entitlements', { route_id: route.id, pool_id: pool.id, subscription: { kind, name }, source: BUILT_SOURCE, status: 'active', observed_at: iso(list.at), expires_at: iso(list.at + STANDS_MS) });
          if (!others.has(keyOf('entitlements', e))) put('entitlements', e);
        }
      }
    }
    return out;
  });

  // A route or pool only an earlier build's entitlements used goes with them, bar one other evidence names.
  const spare = (table, field, named) => {
    const was = new Set(made.map((e) => e[field])), used = new Set([...s.entitlements.map((e) => e[field]), ...named]);
    s[table] = s[table].filter((r) => !was.has(r.id) || used.has(r.id));
  };
  spare('routes', 'route_id', s.observations.map((o) => o.route_id));
  spare('pools', 'pool_id', s.windows.map((w) => w.pool_id));
  return { snapshot: s, accounts: results, dropped };
}

// ---- a build ------------------------------------------------------------------------------------------------
const some = (set) => [...set].sort().join(', ');
// Builds the routes of the owner this computer reads for.  -> { rev, failed: whether a list could not be read, lines }
export async function buildRoutes({ env = process.env, now = Date.now() } = {}) {
  const { owner, state } = sessionOwner();
  if (!owner || !ownersHere().includes(owner)) throw new Error(owner || state === 'absent' ? 'this computer holds no Models data yet: import a set of scores first' : `whose Models data to build is not known: write the owner's name in ${tilde(join(E.deskConfigRoot(), 'models-owner'))}`);
  const subs = readSubscriptions(E.subscriptionsPath());
  if (subs.errors.length) throw new Error('the subscriptions file has rows desk cannot read: fix them first (desk-env subscription list)');
  const owners = subscriptionOwners({ subs }), all = numbered(subs);
  const theirs = all.filter((s) => owners.restricted(s.tool, s.name));
  const lists = await readLists(subs, (s) => s.rule !== 'off' && !theirs.some((x) => x.n === s.n), { env, now });

  let got;
  const { rev, problems } = amend(owner, (s, ever, recorded) => (got = withRoutes(s, ever, recorded, { owner, lists, subs, now })).snapshot, { subs, now });
  if (problems.length) throw new Error(`the routes were refused, and the ones in force stay: ${problems[0].code}: ${problems[0].detail}`);

  const by = (l) => `${KIND_LABEL[l.kind]} ${l.names.join(', ')}`;
  const lines = got.accounts.flatMap((a) => [
    `${by(a)}: ${a.listed} listed, ${a.releases.size} scored${a.releases.size ? `: ${some(a.releases)}` : ''}`,
    ...(a.unknown.size ? [`  no exact match in Desk's models: ${some(a.unknown)}`] : []),
    ...(a.ambiguous.size ? [`  more than one of Desk's models has this name: ${some(a.ambiguous)}`] : []),
    ...(a.not_allowed.size ? [`  not allowed: ${some(a.not_allowed)}`] : []),
  ]);
  const unread = lists.flatMap((l) => l.unread.map((u) => `${KIND_LABEL[l.kind]} ${u.name}: its model list could not be read (${u.why}). Any routes it had stand until they run out.`));
  lines.push(...unread, ...theirs.map((s) => `#${s.n} may belong to another owner, so no route was made from it`),
    ...(got.dropped ? [`${got.dropped} login(s) had an entitlement published for another account or allowance, or are no longer listed, so it was left out`] : []));
  return { rev, failed: unread.length > 0, lines: [...lines, `revision ${rev} is in force`] };
}

// ---- once a day ----------------------------------------------------------------------------------------------
const generalLines = ({ coverage, added }) => [`${coverage.kept} models read, ${added} new${coverage.quarantined ? `, ${coverage.quarantined} left out as not sound` : ''}`];
// The board as now kept, with each name on it that is no model of the snapshot's or of Artificial Analysis's list.
function arenaLines({ coverage }, owner) {
  const feeds = readCatalogue(owner), rowsOf = (id) => feeds.find((f) => f.id === id)?.rows ?? [], rows = rowsOf(ARENA);
  const { unmatched } = matchBoard(rows, readModels(owner).models, rowsOf(GENERAL));
  return [`${coverage.kept} coding scores read, from its board of ${dayText(rows[0].board_at)}`, ...(unmatched.length ? [`  not matched to any of Desk's models: ${unmatched.join(', ')}`] : [])];
}
// What a read of feed `name` came to: the lines `read` gives of one that came back, else why it did not.
function feedLines(name, got, read) {
  const { status, coverage, why, code, retry_at } = got;
  if (coverage) { const [first, ...rest] = read(got); return [`${name}: ${first}`, ...rest]; }
  if (status === 'superseded') return [`${name}: another read finished first, and its copy is in force`];
  if (status === 'waiting') return [`${name}: not read, as it takes no more requests before ${retry_at}`];
  return [`${name}: not read: ${why ?? code}. The last good copy stays in force${retry_at ? `, and nothing is sent before ${retry_at}` : ''}`];
}
// Reads each feed for the owner this computer reads for, Artificial Analysis's first, as the board is matched to its
// list.  -> [line], none where that owner is not known
async function readFeeds(opts) {
  const owner = ownerHere();
  if (!owner) return [];
  const lines = [];
  for (const [id, name, read] of [[GENERAL, 'Artificial Analysis', generalLines], [ARENA, 'Arena', (got) => arenaLines(got, owner)]]) {
    try { lines.push(...feedLines(name, await refresh(owner, id, opts), read)); } catch (e) { lines.push(`${name}: not read: ${e.message}`); }
  }
  return lines;
}

// The day is taken before the reads, so ones cut off or refused wait for the next day instead of being tried on every
// tick: the routes in force outlast one missed day.
//   -> { rev, lines }, `rev` null where the build was refused, or null where there was nothing to do
export async function buildOnce({ day = localDay(), feed = {}, ...opts } = {}) {
  if (!routesDue(day)) return null;
  const lock = `${routesStamp()}.lock`;
  if (tryLockFile(lock) !== true) return null;
  try {
    if (!routesDue(day)) return null;
    writeJsonAtomic(routesStamp(), { day, at: new Date().toISOString() });
    const built = await buildRoutes(opts).catch((e) => ({ rev: null, lines: [`failed: the routes were not built: ${e.message}`] }));
    return { rev: built.rev, lines: [...built.lines, ...await readFeeds(feed)] };
  } finally { unlockFile(lock); }
}

// What each subcommand runs. -> exit code
export const SUBCOMMANDS = {
  async build() {
    const got = await buildRoutes();
    console.log(got.lines.join('\n'));
    return got.failed ? 1 : 0;
  },
  async run() {
    const got = await buildOnce();
    if (got) console.log(got.lines.join('\n'));
    return 0;
  },
};

async function main([cmd, ...rest]) {
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || rest.length) { console.error('usage: models-routes.mjs build|run'); return 2; }
  return SUBCOMMANDS[cmd]();
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`models-routes: ${e.message}`); process.exitCode = 1; });
