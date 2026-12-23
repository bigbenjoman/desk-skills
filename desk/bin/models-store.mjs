#!/usr/bin/env node
// The Models read model: which releases there are, the exact routes that reach them, what each
// subscription entitles a route to, and what was observed of them, as one owner's versioned snapshots
// under <usage dir>/models/v1/<owner>/ (usage-files.mjs modelsDir), readable by that user alone. It
// launches nothing and grants nothing: a route it cannot vouch for reads as held, with the reasons.
//
// The subscriptions file (logins.mjs) stays the authority on subscriptions. An entitlement names one by
// kind and name and never copies its account or plan; both are read from the file when a snapshot is.
//
//   revisions/<rev>-<hash>.json   a published revision, never rewritten: { v, owner, snapshot, retired, accounts },
//                                 `retired` every record an earlier revision held and this one does not,
//                                 `accounts` a hash of the account each pool is the allowance of, once read
//   current.json                  the revision in force: { v, owner, rev, file, sha256, at }
//   crosswalk/<n>-<hash>.json     a sidecar giving the usage ledger's recorded model names their identities
//   crosswalk.json                the sidecar last applied, and whether it is `applied` or `reversed`
//
// A snapshot is { v: 1, owner, <table>: [record] }, its tables in TABLES. A record holds `id` (a UUID kept
// for as long as it is the same thing), `version` (raised when any field changes), `owner` and
// `captured_at` beside its table's fields. A field that may be null is null only with its reason
// in the record's `missing`, one of MISSING. A revision with any problem is refused whole.
//
//   node models-store.mjs check <snapshot.json> --owner <owner>      each problem, a line each; exit 1 with any
//   node models-store.mjs publish <snapshot.json> --owner <owner>    checks it, then puts it in force as the next revision
//   node models-store.mjs show --owner <owner>                       the snapshot in force and the sidecar's state, as JSON
//   node models-store.mjs migrate --owner <owner> --repo <slug>...   writes and applies the sidecar for those repos'
//                                                                    ledger lines; the ledger is only read
//   node models-store.mjs reverse --owner <owner>                    takes the sidecar out of force, keeping its file
//   node models-store.mjs cost <costs.json>                          what { usage, fees, tariffs, fx } costs in GBP, as measured and at 0%,
//                                                                    50% and 95% cache reads (costs.mjs cacheScenarios), as JSON; a tariff with
//                                                                    no `prices` takes desk's list prices for its route; exit 1 with any unknown
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheScenarios, isUtcTime as time } from './costs.mjs';
import * as E from './desk-env.mjs';
import { withDirLock, writeTextAtomic } from './dir-lock.mjs';
import { legacyIdentity } from './launched-model.mjs';
import {
  PROVIDER_OF,
  numbered,
  planOf,
  readSubscriptions,
  subscriptionPools,
} from './logins.mjs';
import { same } from './queue-store.mjs';
import { modelsDir } from './usage-files.mjs';
import { usageLogPath } from './usage-ledger.mjs';
import { listPrices } from './worker-cost.mjs';

// ---- the schema --------------------------------------------------------------------------------------
const MISSING = ['not_published', 'not_observed', 'not_applicable', 'not_licensed', 'unreadable', 'unresolved'];
const OWNER = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v !== '' && v === v.trim();
const uuid = (v) => typeof v === 'string' && UUID.test(v);
const amount = (v) => Number.isFinite(v) && v >= 0;
const oneOf = (...list) => (v) => list.includes(v);
const texts = (v) => Array.isArray(v) && v.every(text) && new Set(v).size === v.length;
const subscription = (v) => isObject(v) && Object.keys(v).length === 2 && Object.hasOwn(PROVIDER_OF, v.kind) && text(v.name);
const source = (v) => isObject(v) && Object.keys(v).length === 3 && text(v.url) && /^[0-9a-f]{64}$/.test(v.sha256) && text(v.licence);
// What a local run was measured under. A figure its source does not give is null.
const RUN = { host: text, build: text, agents: (v) => Number.isSafeInteger(v) && v > 0, context_per_agent: amount, weights_gb: amount, context_gb: amount };
const localRun = (v) => isObject(v) && Object.keys(v).length === Object.keys(RUN).length && Object.entries(RUN).every(([k, ok]) => v[k] === null || ok(v[k]));
const must = (ok) => ({ ok });
const optional = (ok) => ({ ok, optional: true });
const may = (ok) => ({ ok, nullable: true });
const ref = (table) => ({ ok: uuid, table });
const mayRef = (table) => ({ ok: uuid, table, nullable: true });
const mayRefs = (table) => ({ ok: (v) => texts(v) && v.length > 0 && v.every(uuid), table, nullable: true });

const COMMON = { id: must(uuid), version: must((v) => Number.isSafeInteger(v) && v > 0), owner: must(text), captured_at: must(time) };
// Each table's fields beside COMMON, and `key`, the fields that make a record the thing it is: two records
// never share one, and an id never moves to another, though a key field that was not known may be filled in.
// A route's path is kept as its provider writes it, slashes and all, and each effort is a route of its own.
// A window is its pool's, not an entitlement's, so an allowance several routes draw on has one reading; its
// `model_ids` are the models it limits, null where it limits the whole pool. An observation with a
// `currency` is a price: a whole number of millionths of that currency, its unit `micro` or `micro_per_…`.
// One of a local run may hold a `run`, what it ran under (RUN), its `context_gb` the context of every agent.
const TABLES = {
  models: { key: ['publisher', 'release'], fields: { publisher: must(text), release: must(text), weight_licence: may(text), lifecycle: must(oneOf('preview', 'active', 'deprecated', 'retired')) } },
  aliases: { key: ['name', 'model_id', 'from'], fields: { name: must(text), model_id: ref('models'), from: must(time), to: may(time) } },
  routes: { key: ['provider', 'path', 'harness', 'harness_version', 'effort', 'context', 'region', 'tools'], fields: {
    model_id: ref('models'), provider: must(text), path: must(text), harness: must(text), harness_version: may(text), effort: may(text), tools: must(texts), context: may(amount), region: may(text) } },
  pools: { key: ['id'], fields: { provider: must(text) } },
  entitlements: { key: ['route_id', 'subscription'], fields: {
    route_id: ref('routes'), pool_id: ref('pools'), subscription: must(subscription), source: must(text), status: must(oneOf('active', 'held', 'unknown')), observed_at: must(time), expires_at: may(time) } },
  windows: { key: ['pool_id', 'window'], fields: {
    pool_id: ref('pools'), window: must(text), model_ids: mayRefs('models'), used: may(amount), limit: may(amount), unit: must(text), resets_at: may(time), observed_at: must(time), expires_at: may(time) } },
  observations: { key: ['id'], fields: {
    model_id: ref('models'), route_id: mayRef('routes'), source: must(source), as_of: must(time), harness: may(text), effort: may(text), metric: must(text), metric_version: may(text),
    value: may(amount), unit: must(text), currency: may(text), token_class: may(text), tier: may(text), run: optional(localRun) } },
};
const keyPart = (r, k) => (k === 'tools' && Array.isArray(r[k]) ? [...r[k]].sort() : k === 'subscription' ? [r[k]?.kind, r[k]?.name] : r[k] ?? null);
const keyOf = (table, r) => JSON.stringify(TABLES[table].key.map((k) => keyPart(r, k)));
// Whether `now` may be the record `old` was: the same key, bar a field `old` had not learned.
const stillIs = (table, now, old) => TABLES[table].key.every((k) => same(keyPart(now, k), keyPart(old, k)) || (old[k] === null && old.missing?.[k] !== 'not_applicable'));
const tablesOf = (s) => Object.keys(TABLES).map((name) => [name, Array.isArray(s?.[name]) ? s[name].filter(isObject) : []]);

// Every problem that keeps `snapshot` from being `owner`'s, none when it is sound.
//   opts: subs (the subscriptions file as read, which its entitlements must agree with), was (the revision
//   in force, { snapshot, retired, accounts }, whose ids and every earlier one's it must keep)
//   -> [{ code, table, id, detail }]
export function snapshotProblems(snapshot, owner, { subs = null, was = null } = {}) {
  const out = [];
  const say = (code, table, r, detail) => out.push({ code, table, id: typeof r?.id === 'string' ? r.id : null, detail });
  if (!isObject(snapshot) || snapshot.v !== 1) return [{ code: 'unknown_schema', table: null, id: null, detail: 'want { v: 1, owner, … }' }];
  for (const k of Object.keys(snapshot)) if (!['v', 'owner'].includes(k) && !Object.hasOwn(TABLES, k)) say('unknown_field', null, null, k);
  if (snapshot.owner !== owner) say('mixed_owner', null, null, `the snapshot is ${JSON.stringify(snapshot.owner)}'s`);
  for (const name of Object.keys(TABLES)) if (!Array.isArray(snapshot[name]) || !snapshot[name].every(isObject)) say('unknown_schema', name, null, 'want a list of records');

  const tables = Object.fromEntries(tablesOf(snapshot));
  const seen = new Set();
  const at = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, new Map(rows.map((r) => [r.id, r]))]));
  for (const [name, rows] of Object.entries(tables)) {
    const fields = { ...COMMON, ...TABLES[name].fields };
    const keys = new Set();
    for (const r of rows) {
      if (seen.has(r.id)) say('duplicate_id', name, r, 'another record has this id');
      seen.add(r.id);
      const k = keyOf(name, r);
      if (keys.has(k)) say('duplicate_record', name, r, `another record is the same ${TABLES[name].key.join(', ')}`);
      keys.add(k);
      if (r.owner !== snapshot.owner) say('mixed_owner', name, r, `the record is ${JSON.stringify(r.owner)}'s`);
      const missing = isObject(r.missing) ? r.missing : {};
      if (r.missing !== undefined && !isObject(r.missing)) say('invalid_field', name, r, 'missing');
      for (const f of Object.keys(r)) if (f !== 'missing' && !Object.hasOwn(fields, f)) say('unknown_field', name, r, f);
      for (const f of Object.keys(missing)) if (!fields[f]?.nullable || r[f] !== null) say('missing_reason', name, r, `${f} has a reason for a value that is not missing`);
      for (const [f, { ok, nullable, optional: absent, table }] of Object.entries(fields)) {
        if (absent && r[f] === undefined) continue;
        if (r[f] === null && nullable) { if (!MISSING.includes(missing[f])) say('missing_reason', name, r, `${f} is null with no known reason`); }
        else if (!ok(r[f])) say('invalid_field', name, r, f);
        else if (table && [r[f]].flat().some((x) => !at[table].has(x))) say('orphan_reference', name, r, `${f} names no record in ${table}`);
      }
    }
  }
  for (const a of tables.aliases) if (time(a.from) && time(a.to) && Date.parse(a.to) <= Date.parse(a.from)) say('invalid_field', 'aliases', a, 'to is not after from');
  // No route may reach a Fable model, by its path, its release or a name either goes by.
  const fable = (v) => /fable/i.test(String(v ?? ''));
  for (const r of tables.routes) {
    if (fable(r.path) || fable(at.models.get(r.model_id)?.release) || tables.aliases.some((a) => a.model_id === r.model_id && fable(a.name))) say('prohibited_model', 'routes', r, 'no route may reach a Fable model');
  }
  for (const e of tables.entitlements) {
    const want = PROVIDER_OF[e.subscription?.kind];
    for (const [f, got] of [['route_id', at.routes.get(e.route_id)], ['pool_id', at.pools.get(e.pool_id)]]) {
      if (want && got && got.provider !== want) say('provider_mismatch', 'entitlements', e, `${f} is ${got.provider}'s, and a ${e.subscription.kind} subscription is ${want}'s`);
    }
  }
  for (const o of tables.observations) if (at.routes.has(o.route_id) && at.routes.get(o.route_id).model_id !== o.model_id) say('orphan_reference', 'observations', o, 'route_id is another model\'s route');
  for (const o of tables.observations) if (o.currency != null && ((o.value != null && !Number.isSafeInteger(o.value)) || !/^micro(_per_[a-z0-9_]+)?$/.test(o.unit))) say('invalid_field', 'observations', o, 'a price is a whole number of millionths, its unit micro or micro_per_…');
  if (subs) poolProblems(tables.entitlements, subs, was, say);
  if (was) {
    const idOf = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, new Map(rows.map((r) => [keyOf(name, r), r.id]))]));
    for (const { table: name, record: old } of everRecorded(was)) {
      const now = at[name].get(old.id), other = idOf[name].get(keyOf(name, old));
      if (!now && seen.has(old.id)) say('identity_changed', name, old, 'this id is now in another table');
      else if (!now) { if (other) say('identity_changed', name, { id: other }, `this record's id is ${old.id}`); }
      else if (!stillIs(name, now, old)) say('identity_changed', name, now, `this id was another ${TABLES[name].key.join(', ')}`);
      else if (now.version < old.version || (now.version === old.version && !same(now, old))) say('version_not_raised', name, now, `it changed since version ${old.version}`);
    }
    for (const [pool, account] of Object.entries(subs ? poolAccounts(tables.entitlements, subs) : {})) {
      if ((was.accounts[pool] ?? account) !== account) say('identity_changed', 'pools', { id: pool }, 'this id was another account\'s allowance');
    }
  }
  return out;
}
// Every record revision `was` or one before it held, as last published.  -> [{ table, record }]
const everRecorded = (was) => [...tablesOf(was.snapshot).flatMap(([table, rows]) => rows.map((record) => ({ table, record }))), ...was.retired];

// The account each listed subscription spends, hashed, by its kind and name; none where it cannot be read.
const accountHashes = (subs) => new Map((subs.errors.length ? [] : subscriptionPools(subs)).filter((a) => a.account).flatMap((a) => a.names.map((n) => [`${a.kind} ${n}`, sha256(`${a.kind} ${a.account}`)])));
// The account each entitled pool is the allowance of, hashed, where it can be read.  -> { <pool id>: hash }
function poolAccounts(entitlements, subs) {
  const hashes = accountHashes(subs);
  return Object.fromEntries(entitlements.map((e) => [e.pool_id, hashes.get(`${e.subscription?.kind} ${e.subscription?.name}`)]).filter(([, h]) => h));
}

// The entitlements' pools against the subscriptions file: each subscription is listed, and the logins of
// one account, and no others, share one pool. A login whose account cannot be read now is taken as still on
// its pool's recorded account where revision `was` had it on that pool, and as an account of its own elsewhere.
function poolProblems(entitlements, subs, was, say) {
  if (subs.errors.length) { say('subscriptions_unreadable', 'entitlements', null, subs.errors[0]); return; }
  const accounts = subscriptionPools(subs), hashes = accountHashes(subs);
  const login = (e) => `${e.subscription?.kind} ${e.subscription?.name}`;
  const recorded = (e) => (was?.snapshot.entitlements.some((o) => o.pool_id === e.pool_id && login(o) === login(e)) ? was.accounts[e.pool_id] : null);
  const poolOf = new Map(), accountOf = new Map();
  for (const e of entitlements) {
    const i = accounts.findIndex((a) => a.kind === e.subscription?.kind && a.names.includes(e.subscription.name));
    if (i < 0) { say('orphan_reference', 'entitlements', e, 'its subscription is not in the subscriptions file'); continue; }
    const account = hashes.get(login(e)) ?? recorded(e) ?? i;
    if ((poolOf.get(i) ?? e.pool_id) !== e.pool_id) say('split_pool', 'entitlements', e, 'its account already draws on another pool');
    if ((accountOf.get(e.pool_id) ?? account) !== account) say('mixed_pool', 'entitlements', e, 'its pool is already another account\'s');
    poolOf.set(i, poolOf.get(i) ?? e.pool_id);
    accountOf.set(e.pool_id, accountOf.get(e.pool_id) ?? account);
  }
}

// ---- the files ----------------------------------------------------------------------------------------
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const iso = (now) => new Date(now).toISOString();
const PRIVATE = { mode: 0o600, sync: true };
const REVISIONS = { sub: 'revisions', pointer: 'current.json' };
const SIDECARS = { sub: 'crosswalk', pointer: 'crosswalk.json' };

function checkedDir(owner, usage) {
  if (!OWNER.test(owner ?? '')) throw new Error('an owner is lower-case letters, digits and dashes');
  return modelsDir(owner, usage);
}
// fn(dir) with the owner's folder made, private to this user, and its writer lock held.
function writing(owner, usage, fn) {
  const dir = checkedDir(owner, usage);
  for (const d of [dir, join(dir, REVISIONS.sub), join(dir, SIDECARS.sub)]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
  return withDirLock(join(dir, '.lock'), () => fn(dir));
}
// Writes `body` as a file of its own that no later write touches.  -> { file, sha256 }
function writePinned(dir, { sub }, n, body) {
  const data = `${JSON.stringify(body)}\n`;
  const hash = sha256(data);
  const file = `${sub}/${n}-${hash.slice(0, 16)}.json`;
  if (!existsSync(join(dir, file))) writeTextAtomic(join(dir, file), data, PRIVATE);
  return { file, sha256: hash };
}
function readPinned(dir, { sub }, pin) {
  if (typeof pin?.file !== 'string' || pin.file !== `${sub}/${basename(pin.file)}`) throw new Error('its pointer names no file');
  const data = readFileSync(join(dir, pin.file));
  if (sha256(data) !== pin.sha256) throw new Error(`${pin.file} is not the file its pointer was written for`);
  return JSON.parse(data.toString('utf8'));
}
const writePointer = (dir, { pointer }, body) => writeTextAtomic(join(dir, pointer), `${JSON.stringify(body)}\n`, PRIVATE);
// What a kind's pointer names now: { state: 'absent' } with none ever written, `unreadable` with why where
// it or its file cannot be trusted, else `current` with both.
function pinnedNow(dir, kind, owner) {
  const file = join(dir, kind.pointer);
  if (!existsSync(file)) return { state: 'absent' };
  try {
    const pin = JSON.parse(readFileSync(file, 'utf8'));
    if (pin?.v !== 1 || pin.owner !== owner) throw new Error(`${kind.pointer} is not ${owner}'s`);
    return { state: 'current', pin, body: readPinned(dir, kind, pin) };
  } catch (e) { return { state: 'unreadable', why: e.message }; }
}

// The revision in force, its snapshot checked again as read.
function revisionNow(dir, owner) {
  const got = pinnedNow(dir, REVISIONS, owner);
  if (got.state !== 'current') return got;
  if (got.body?.v !== 1 || !Array.isArray(got.body.retired) || !isObject(got.body.accounts)) return { state: 'unreadable', why: `${got.pin.file} is no revision` };
  const problems = snapshotProblems(got.body.snapshot, owner);
  return problems.length ? { state: 'unreadable', why: `${got.pin.file}: ${problemLine(problems[0])}` } : got;
}

// The owner this computer's reads are for: the one named on the only line of <config root>/models-owner,
// else the one owner with a revision here. `owner_unset` where that file names none, or where two have one.
//   -> { owner, state: 'named' | 'only' | 'absent' | 'owner_unset' }, owner null for the last two
export function sessionOwner({ usage } = {}) {
  const unset = { owner: null, state: 'owner_unset' };
  try {
    const named = readFileSync(join(E.deskConfigRoot(), 'models-owner'), 'utf8').trim();
    return OWNER.test(named) ? { owner: named, state: 'named' } : unset;
  } catch (e) { if (e.code !== 'ENOENT') return unset; }
  let owners = [];
  const root = dirname(modelsDir('any', usage));
  try { owners = readdirSync(root).filter((o) => OWNER.test(o) && existsSync(join(root, o, REVISIONS.pointer))); } catch (e) { if (e.code !== 'ENOENT') return unset; }
  return owners.length > 1 ? unset : owners.length ? { owner: owners[0], state: 'only' } : { owner: null, state: 'absent' };
}
// The number of `owner`'s revision in force, from its pointer alone, or null: enough to say it changed.
export function revisionOf(owner, { usage } = {}) {
  try {
    const pin = JSON.parse(readFileSync(join(checkedDir(owner, usage), REVISIONS.pointer), 'utf8'));
    return pin?.owner === owner && Number.isSafeInteger(pin.rev) ? pin.rev : null;
  } catch { return null; }
}

// What keeps `snapshot` from being `owner`'s next revision: its own problems, else those it has beside the
// subscriptions file and the revision in force (`was`, null when its own were found first). Writes nothing.
//   -> { was, problems }
function nextProblems(owner, snapshot, { usage, subs = readSubscriptions(E.subscriptionsPath()) } = {}) {
  const dir = checkedDir(owner, usage);
  const own = snapshotProblems(snapshot, owner);
  if (own.length) return { was: null, problems: own };
  const was = revisionNow(dir, owner);
  if (was.state === 'unreadable') throw new Error(`the revision in force cannot be read, so its ids cannot be kept: ${was.why}`);
  return { was, problems: snapshotProblems(snapshot, owner, { subs, was: was.body ?? null }) };
}

// Puts `snapshot` in force as `owner`'s next revision. With any problem nothing is written, and the
// revision in force stays.  -> { rev, problems }, rev null when refused
export function publish(owner, snapshot, { usage, subs = readSubscriptions(E.subscriptionsPath()), now = Date.now() } = {}) {
  const early = nextProblems(owner, snapshot, { usage, subs }).problems;
  if (early.length) return { rev: null, problems: early };
  return writing(owner, usage, (dir) => {
    const { was, problems } = nextProblems(owner, snapshot, { usage, subs });
    if (problems.length) return { rev: null, problems };
    const rev = (was.pin?.rev ?? 0) + 1;
    const ids = new Set(tablesOf(snapshot).flatMap(([, rows]) => rows.map((r) => r.id)));
    const body = { v: 1, owner, snapshot, retired: was.body ? everRecorded(was.body).filter(({ record }) => !ids.has(record.id)) : [],
      accounts: { ...was.body?.accounts, ...poolAccounts(snapshot.entitlements, subs) } };
    writePointer(dir, REVISIONS, { v: 1, owner, rev, ...writePinned(dir, REVISIONS, rev, body), at: iso(now) });
    return { rev, problems: [] };
  });
}

// ---- the read model ------------------------------------------------------------------------------------
const over = (t, now) => t != null && Date.parse(t) <= now;
// Why entitlement `e` lets nothing run at `now`, by the windows that limit its route's model. An expiry
// nobody knows is no proof it still stands, nor is its pool's reading once its login's account (`spends`) is
// not the one the pool was published for (`published`), or can no longer be read.
function heldBy(e, windows, sub, spends, published, now) {
  return [
    ...(e.status === 'active' ? [] : [`entitlement_${e.status}`]),
    ...(e.expires_at == null ? ['expiry_unknown'] : over(e.expires_at, now) ? ['entitlement_expired'] : []),
    ...(!sub ? ['subscription_unlisted'] : sub.rule === 'off' ? ['subscription_off'] : []),
    ...(sub && published && spends !== published ? [spends ? 'pool_changed' : 'account_unread'] : []),
    ...(!windows.length || windows.some((w) => w.used == null || w.stale) ? ['pool_unread'] : []),
  ];
}

// `owner`'s snapshot in force as readers take it: each route with its model and its entitlements, each
// pool once with its windows and the routes that draw on it. `held` says why a route may not be used,
// empty only where one of its entitlements stands. With no snapshot to trust there are no routes at all.
//   -> { v, owner, state: 'current' | 'absent' | 'unreadable', why?, rev, at, counts, models, aliases, routes, pools, observations }
export function readModels(owner, { usage, subs = readSubscriptions(E.subscriptionsPath()), now = Date.now() } = {}) {
  const got = revisionNow(checkedDir(owner, usage), owner);
  const head = { v: 1, owner, state: got.state, ...(got.why ? { why: got.why } : {}), rev: got.pin?.rev ?? null, at: got.pin?.at ?? null };
  const s = got.body?.snapshot ?? Object.fromEntries(Object.keys(TABLES).map((k) => [k, []]));
  const listed = subs.errors.length ? [] : numbered(subs);
  const accounts = accountHashes(subs);
  const modelOf = new Map(s.routes.map((r) => [r.id, r.model_id]));
  const windows = s.windows.map((w) => ({ ...w, stale: w.expires_at == null || over(w.expires_at, now) || over(w.resets_at, now) }));
  const entitlements = s.entitlements.map((e) => {
    const sub = listed.find((x) => x.tool === e.subscription.kind && x.name === e.subscription.name) ?? null;
    const mine = windows.filter((w) => w.pool_id === e.pool_id && (w.model_ids === null || w.model_ids.includes(modelOf.get(e.route_id))));
    const spends = accounts.get(`${e.subscription.kind} ${e.subscription.name}`);
    return { ...e, plan: sub ? planOf(sub) : null, held: heldBy(e, mine, sub, spends, got.body.accounts[e.pool_id], now) };
  });
  const models = new Map(s.models.map((m) => [m.id, m])), entitled = new Map(s.routes.map((r) => [r.id, []]));
  for (const e of entitlements) entitled.get(e.route_id).push(e);
  const routes = s.routes.map((r) => {
    const mine = entitled.get(r.id);
    const held = !mine.length ? ['no_entitlement'] : mine.some((e) => !e.held.length) ? [] : [...new Set(mine.flatMap((e) => e.held))];
    return { ...r, model: models.get(r.model_id), entitlements: mine, held };
  });
  const pools = s.pools.map((p) => {
    const mine = entitlements.filter((e) => e.pool_id === p.id);
    return { ...p, subscriptions: [...new Set(mine.map((e) => `${e.subscription.kind} ${e.subscription.name}`))], routes: [...new Set(mine.map((e) => e.route_id))], windows: windows.filter((w) => w.pool_id === p.id) };
  });
  return { ...head, counts: { models: s.models.length, routes: routes.length, pools: pools.length }, models: s.models, aliases: s.aliases, routes, pools, observations: s.observations };
}

// ---- the ledger's recorded names -----------------------------------------------------------------------
// The usage ledger names a model by whatever string its session gave. The sidecar gives each line an
// identity beside it; the ledger itself is never written.
const legacyOf = (l) => ({ model: l.model ?? null, runner: l.runner ?? null, effort: l.effort ?? null, at: l.started_at ?? l.at ?? null });
const lineKey = (l, raw) => (text(l.id) ? l.id : `sha256:${sha256(raw)}`);
// The ledger's whole lines, a last one still being written left out.
function historyOf(file) {
  const all = readFileSync(file);
  const data = all.subarray(0, all.lastIndexOf(10) + 1);
  return { bytes: data.length, sha256: sha256(data), lines: data.toString('utf8').split('\n').filter((l) => l.trim()) };
}
const parsed = (raw) => { try { const l = JSON.parse(raw); return isObject(l) ? l : null; } catch { return null; } };
// Whether the ledger still begins with the bytes `h` was read from: it may have grown, never changed.
function historyIntact(file, h) {
  try { const data = readFileSync(file); return data.length >= h.bytes && sha256(data.subarray(0, h.bytes)) === h.sha256; } catch { return false; }
}

// What ledger line `l` (`raw` as written) ran on, by sidecar reading `cw` (readCrosswalk): its recorded
// names always, and an identity only while the sidecar is applied and holds these very names. Any line
// short of a whole identity is held.
export function identityIn(cw, l, raw = JSON.stringify(l)) {
  const legacy = legacyOf(l);
  const e = cw.state === 'applied' ? cw.byKey.get(lineKey(l, raw)) : null;
  const found = e && same(e.legacy, legacy) ? e
    : { status: 'unresolved', model_id: null, route_id: null, reason: cw.state === 'applied' ? 'not_in_crosswalk' : 'no_crosswalk', candidates: [] };
  const { status, model_id, route_id, reason, candidates } = found;
  return { legacy, status, model_id, route_id, reason, candidates, held: status !== 'resolved' };
}

// The sidecar last written: `state` applied, reversed, absent or unreadable; its entries by line; and
// `unresolved`, every line it could not fully identify, which a reversed one still gives.
export function readCrosswalk(owner, { usage } = {}) {
  return crosswalkNow(checkedDir(owner, usage), owner);
}
function crosswalkNow(dir, owner) {
  const got = pinnedNow(dir, SIDECARS, owner);
  if (got.state !== 'current') return { ...got, byKey: new Map(), unresolved: [] };
  if (got.body?.v !== 1 || got.body.owner !== owner || !Array.isArray(got.body.entries)) return { state: 'unreadable', why: `${got.pin.file} is no sidecar of ${owner}'s`, byKey: new Map(), unresolved: [] };
  return { state: got.pin.state === 'applied' ? 'applied' : 'reversed', pin: got.pin, body: got.body,
    byKey: new Map(got.body.entries.map((e) => [e.key, e])), unresolved: got.body.entries.filter((e) => e.status !== 'resolved') };
}

// Writes a sidecar for the ledger lines of `repos` against the snapshot in force and applies it, once
// every line reads back from it with the names it was recorded with. Another repo's lines, and one that
// does not parse, are counted and nothing of them is kept.  -> the counts
export function migrateLegacy(owner, { usage, repos, history = usageLogPath(), now = Date.now() }) {
  if (!repos?.length) throw new Error('name the repos whose lines are this owner\'s');
  return writing(owner, usage, (dir) => {
    const snap = revisionNow(dir, owner);
    if (snap.state !== 'current') throw new Error(`no snapshot to resolve names against (${snap.why ?? snap.state})`);
    const was = crosswalkNow(dir, owner);
    if (was.state === 'applied') throw new Error('a sidecar is already applied: reverse it first');
    if (was.state === 'unreadable') throw new Error(`the last sidecar cannot be read: ${was.why}`);
    const h = historyOf(history);
    const rows = h.lines.map((raw) => ({ raw, l: parsed(raw) }));
    const mine = rows.filter(({ l }) => repos.includes(l?.repo));
    const entries = new Map();
    for (const { raw, l } of mine) {
      const key = lineKey(l, raw), legacy = legacyOf(l), had = entries.get(key);
      if (had && !same(had.legacy, legacy)) throw new Error(`two ledger lines share the id ${key} and name different models`);
      if (had) had.lines += 1;
      else entries.set(key, { key, lines: 1, legacy, ...legacyIdentity(legacy, snap.body.snapshot) });
    }
    const of = (status) => [...entries.values()].filter((e) => e.status === status).reduce((n, e) => n + e.lines, 0);
    const counts = { lines: mine.length, resolved: of('resolved'), model_only: of('model_only'), unresolved: of('unresolved'),
      other_repos: rows.filter(({ l }) => l && !repos.includes(l.repo)).length, unparsed: rows.filter(({ l }) => !l).length };
    const n = (was.pin?.n ?? 0) + 1;
    const pin = { v: 1, owner, n, state: 'applied', ...writePinned(dir, SIDECARS, n, { v: 1, owner, rev: snap.pin.rev, repos, history: { bytes: h.bytes, sha256: h.sha256 }, counts, entries: [...entries.values()] }), at: iso(now) };
    const back = readPinned(dir, SIDECARS, pin);
    const cw = { state: 'applied', byKey: new Map(back.entries.map((e) => [e.key, e])) };
    if (counts.resolved + counts.model_only + counts.unresolved !== counts.lines || mine.some(({ raw, l }) => identityIn(cw, l, raw).reason === 'not_in_crosswalk')) throw new Error('the sidecar does not read back as the ledger does, so it was not applied');
    if (!historyIntact(history, h)) throw new Error('the ledger changed while it was read, so the sidecar was not applied');
    writePointer(dir, SIDECARS, pin);
    return counts;
  });
}

// Takes the applied sidecar out of force. Its file stays, unresolved lines and their candidates with it,
// and every line reads by its recorded names alone, held.
//   -> { unresolved, history_intact: whether the ledger still begins with what the sidecar was made from }
export function reverseLegacy(owner, { usage, history = usageLogPath(), now = Date.now() } = {}) {
  return writing(owner, usage, (dir) => {
    const cw = crosswalkNow(dir, owner);
    if (cw.state !== 'applied') throw new Error(`no sidecar is applied (${cw.why ?? cw.state})`);
    writePointer(dir, SIDECARS, { ...cw.pin, state: 'reversed', reversed_at: iso(now) });
    return { unresolved: cw.unresolved.length, history_intact: historyIntact(history, cw.body.history) };
  });
}

// ---- the command line ----------------------------------------------------------------------------------
const problemLine = (p) => `${p.code}${p.table ? ` ${p.table}` : ''}${p.id ? ` ${p.id}` : ''}: ${p.detail}`;
const USAGE = `usage: models-store.mjs check|publish <snapshot.json> --owner <owner>
       models-store.mjs show|reverse --owner <owner>
       models-store.mjs migrate --owner <owner> --repo <slug> [--repo <slug>...]
       models-store.mjs cost <costs.json>`;

function cost(file) {
  const { tariffs = [], ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  const runs = cacheScenarios({ ...rest, tariffs: tariffs.map((t) => (t.prices ? t : { ...t, ...listPrices(t.route) })) });
  console.log(JSON.stringify(runs, null, 2));
  return Object.values(runs).some((r) => r.unknown.length) ? 1 : 0;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'cost' && rest.length === 1) return cost(rest[0]);
  const words = [], repos = [];
  let owner = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--owner') owner = rest[++i];
    else if (rest[i] === '--repo') repos.push(rest[++i]);
    else words.push(rest[i]);
  }
  const files = ['check', 'publish'].includes(cmd) ? 1 : 0;
  if (!['check', 'publish', 'show', 'migrate', 'reverse'].includes(cmd) || !owner || words.length !== files || repos.includes(undefined) || (cmd === 'migrate') !== repos.length > 0) { console.error(USAGE); return 2; }
  if (files) {
    const snapshot = JSON.parse(readFileSync(words[0], 'utf8'));
    const { rev, problems } = cmd === 'publish' ? publish(owner, snapshot) : { rev: null, problems: nextProblems(owner, snapshot).problems };
    for (const p of problems) console.log(problemLine(p));
    console.log(problems.length ? `refused: ${problems.length} problem${problems.length > 1 ? 's' : ''}, nothing written` : rev ? `revision ${rev} is in force` : 'no problem found');
    return problems.length ? 1 : 0;
  }
  if (cmd === 'show') {
    const { state, why, body, unresolved } = readCrosswalk(owner);
    console.log(JSON.stringify({ ...readModels(owner), crosswalk: { state, ...(why ? { why } : {}), counts: body?.counts ?? null, unresolved } }, null, 2));
    return 0;
  }
  const got = cmd === 'migrate' ? migrateLegacy(owner, { repos }) : reverseLegacy(owner);
  console.log(JSON.stringify(got));
  return got.history_intact === false ? 1 : 0;
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`models-store: ${e.message}`); process.exitCode = 1; }
}
