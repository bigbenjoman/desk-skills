#!/usr/bin/env node
// What each source lists of the coding models, kept per source as one owner's revisions beside the Models
// snapshots (models-store.mjs). A source is a feed read by an adapter here (FEEDS) or a licensed document
// the person imports. It is kept only with the licence and attribution it may be used under, and an input
// with anything wrong leaves the revision in force as it was. A row is what a source lists and grants
// nothing: its `held` can only keep a route from being used (catalogueHolds).
//
// Under <usage dir>/models/v1/<owner>/:
//   sources.json                         the person's record of the rights each feed is used under:
//                                        { v: 1, sources: [{ id, url, licence, attribution, rights_until }] },
//                                        `url` the feed's own, `rights_until` null where the licence has no end. A feed
//                                        with public terms (FEEDS `rights`) needs no entry, and one here replaces them
//   catalogue/<source>/<rev>-<hash>.json a revision, never rewritten
//   catalogue/<source>.json              the revision in force, when it was last confirmed, how long that stands,
//                                        every path (`gone`) that another revision has listed and it does not, and
//                                        when each path it lists last had a price move (`repriced`); of a feed that
//                                        `announces`, each model newly listed since its first copy that nobody has
//                                        cleared (`news`), and each one not sound since it was first listed (`unsound`)
//   catalogue/<source>.attempt.json      the last refresh: why it failed, and the time before which none is made
//
//   node models-catalogue.mjs refresh <feed> --owner <owner>       reads the feed once more; exit 1 unless it is confirmed
//   node models-catalogue.mjs import <file.json> --owner <owner>   takes a licensed document (importDocument)
//   node models-catalogue.mjs rollback <source> --owner <owner>    puts the revision before back, its rows held until
//                                                                  the source is next confirmed
//   node models-catalogue.mjs show --owner <owner>                 every source as readers take it, as JSON
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { FetchRefused, boundedFetch } from './bounded-fetch.mjs';
import { catalogPath, readCatalog } from './codex-catalog.mjs';
import { GATEWAY_URL, PRICE_FIELDS, catalogueRows } from './gateway-broker.mjs';
import { PROVIDER_OF, readBearerKey } from './logins.mjs';
import { listModels } from './model-list.mjs';
import {
  MISSING,
  NAME,
  NO_LICENCE,
  checkedDir,
  isFable,
  isObject,
  iso,
  over,
  pinnedNow,
  readPinned,
  sha256,
  text,
  time,
  writePinned,
  writePointer,
  writePrivate,
  writing,
} from './models-common.mjs';
import { ARENA, ARENA_FIELDS, ARENA_PAGES, ARENA_RIGHTS, ARENA_SITE, ARENA_URL, arenaFault, arenaRows, boardFault } from './models-arena.mjs';
import { GENERAL, GENERAL_FIELDS, GENERAL_PAGES, GENERAL_URL, generalFault, generalKeyFile, generalRows } from './models-general.mjs';
import { same } from './queue-store.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const TIMEOUT_MS = 5000, PAGE_TIMEOUT_MS = 20_000;
export const MAX_BYTES = 5 * 1024 * 1024;
const TRIES = 3;
// The most pages one read takes, so a feed that never ends cannot use up its key's requests for the day.
const MAX_PAGES = 20;
const BACKOFF_MS = 1000;
// The longest a refresh waits for a provider's own delay before it leaves the retry to a later one.
const MAX_WAIT_MS = 30_000;
// How long the next refresh waits after an outage whose provider gave no delay, and the longest one that is taken.
const OUTAGE_MS = 15 * MINUTE, MAX_DELAY_MS = 30 * 24 * HOUR;
// How long a daily feed's answer stands: a day, and half of one for a late refresh.
const FRESH_MS = 36 * HOUR;

// ---- the feeds ------------------------------------------------------------------------------------------
const listed = (paths) => catalogueRows({ data: paths.map((id) => ({ id })) });
async function codexList(env) {
  if (statSync(catalogPath(env), { throwIfNoEntry: false })?.size > MAX_BYTES) throw new FetchRefused('response_too_large');
  const { models, fetched_at } = readCatalog(env);
  return { list: models, at: Date.parse(fetched_at) };
}
// The only addresses a refresh reads. One with `read` is a list on this computer, read by its own tool under the
// same byte limit: { list, at }, `at` when its provider gave it, in ms, which for a list the tool keeps is
// before it was read. One with `keyFile` is sent the key in that file. One with `pages` is read page by page: `at` gives a
// page's address, `fault` why an answer is not one and `total` how many it says there are. `fields` are what its rows hold
// beyond a path and prices, `fault` why a row's are not sound, and `whole` why all of them together are not, which refuses
// them all. `rights` are the public terms it is used under where the person records no others. `kind` and `site` are what
// the desk app's Models screen calls it and credits, where its address does not say, and `offScreen` keeps it off that
// screen, which has no design for it.
export const FEEDS = Object.freeze({
  gateway: { provider: 'vercel-ai-gateway', url: `${GATEWAY_URL}/models`, rows: catalogueRows },
  codex: { provider: PROVIDER_OF.codex, url: 'local:codex-catalog', rows: listed, read: codexList },
  claude: { provider: PROVIDER_OF.claude, url: 'local:claude-model-list', rows: listed, read: async (env, clock) => ({ list: await listModels(env, MAX_BYTES), at: clock() }) },
  [GENERAL]: { provider: GENERAL, url: GENERAL_URL, rows: generalRows, keyFile: generalKeyFile, pages: GENERAL_PAGES, fields: GENERAL_FIELDS, fault: generalFault, announces: true, offScreen: true },
  [ARENA]: { provider: 'arena', url: ARENA_URL, rows: arenaRows, pages: ARENA_PAGES, fields: ARENA_FIELDS, fault: arenaFault, whole: boardFault, rights: ARENA_RIGHTS, kind: 'ratings', site: ARENA_SITE },
});

// ---- what may be kept -------------------------------------------------------------------------------------
// `why` is for the person, where the code alone would not say what to do.
export class Refused extends Error { constructor(code, why = null) { super(code); this.code = code; this.why = why; } }
export const refuse = (code, why) => { throw new Refused(code, why); };

// Refuses a source whose rights are not recorded or have ended.
function checkRights({ licence, attribution, rights_until: until }, now) {
  if (!text(licence) || NO_LICENCE.test(licence) || !text(attribution) || (until !== null && !time(until))) refuse('rights_missing');
  if (over(until, now)) refuse('rights_expired');
}
// Feed `id` with the rights sources.json records for exactly its address, else, where it does not name the feed, any the
// feed is published under.
function feedSource(dir, id, now) {
  const { provider, url, rights } = FEEDS[id];
  const file = join(dir, 'sources.json');
  const unrecorded = () => refuse('rights_missing', FEEDS[id].keyFile
    && `the terms it is used under are not recorded: add { "id": "${id}", "url": "${url}", "licence": "<its terms>", "attribution": "<its credit>", "rights_until": null } to the sources in ${file}`);
  let all = { v: 1, sources: [] };
  if (existsSync(file)) try { all = JSON.parse(readFileSync(file, 'utf8')); } catch { refuse('rights_unreadable'); }
  if (all?.v !== 1 || !Array.isArray(all.sources)) refuse('rights_unreadable');
  const named = all.sources.filter((s) => s?.id === id);
  const mine = rights && !named.length ? [rights] : named.filter((s) => s.url === url);
  if (mine.length !== 1) unrecorded();
  const { licence, attribution, rights_until = null } = mine[0];
  const source = { id, provider, url, licence, attribution, rights_until };
  checkRights(source, now);
  return source;
}

// A row: the exact path its source lists, and its base prices in whole millionths of `currency` per million
// tokens. A null has its reason in `missing`.
const PRICES = Object.keys(PRICE_FIELDS);
const ROW = ['path', 'currency', ...PRICES, 'missing'];
const goodPath = (v) => typeof v === 'string' && /^[\x21-\x7e]{1,200}$/.test(v);
function rowFault(r, { fields = [], fault = () => null } = {}) {
  if (!isObject(r) || !goodPath(r.path)) return 'invalid_path';
  if (Object.keys(r).some((k) => !ROW.includes(k) && !fields.includes(k))) return 'unknown_field';
  const missing = r.missing ?? {};
  if (!isObject(missing) || Object.keys(missing).some((f) => r[f] !== null)) return 'missing_reason';
  for (const f of ['currency', ...PRICES]) if (r[f] === null && !MISSING.includes(missing[f])) return 'missing_reason';
  if (r.currency !== null && !/^[A-Z]{3}$/.test(r.currency)) return 'invalid_currency';
  if (PRICES.some((f) => r[f] !== null && (!Number.isSafeInteger(r[f]) || r[f] < 0 || r.currency === null))) return 'invalid_price';
  return fault(r);
}
// The rows that are sound, and the others set aside with why. Two rows of one path, or none sound, refuse the lot.
function checkRows(raw, feed) {
  if (!Array.isArray(raw)) refuse('invalid_schema');
  const paths = raw.map((r) => r?.path).filter(goodPath);
  if (new Set(paths).size !== paths.length) refuse('duplicate_record');
  const faults = raw.map((r) => rowFault(r, feed));
  const rows = raw.filter((_, i) => !faults[i]);
  if (!rows.length) refuse('no_valid_rows');
  const quarantined = faults.flatMap((code, index) => (code ? [{ index, path: goodPath(raw[index]?.path) ? raw[index].path : null, code }] : []));
  return { rows, quarantined, coverage: { listed: raw.length, kept: rows.length, quarantined: quarantined.length } };
}

// ---- the files -------------------------------------------------------------------------------------------
const SUB = 'catalogue';
const kindOf = (id) => ({ sub: `${SUB}/${id}`, pointer: `${SUB}/${id}.json` });
const attemptPath = (dir, id) => join(dir, SUB, `${id}.attempt.json`);
const locked = (owner, usage, id, fn) => writing(owner, usage, [SUB, kindOf(id).sub], fn);
function attemptNow(dir, id) {
  try { const a = JSON.parse(readFileSync(attemptPath(dir, id), 'utf8')); return a?.v === 1 ? a : null; } catch { return null; }
}
// The delay last asked for, while it is not up, else null.
const waitNow = (dir, id, now) => { const t = attemptNow(dir, id)?.retry_at ?? null; return over(t, now) ? null : t; };
// Keeps what a refresh begun at `started` came to. Another may have ended since: a failure is not kept over
// its success, nor the end of a delay over a later one it was asked for.  -> the retry_at kept
function attempted(dir, id, started, now, { code = null, http = null, retry_at = null } = {}) {
  const a = attemptNow(dir, id);
  const until = [waitNow(dir, id, now), over(retry_at, now) ? null : retry_at].filter(Boolean).sort().at(-1) ?? null;
  const beaten = !!code && !!a && !a.code && Date.parse(a.at) > started;
  writePrivate(attemptPath(dir, id), beaten ? { ...a, retry_at: until } : { v: 1, at: iso(now), code, http, retry_at: until });
  return until;
}
// The revision in force of a source that has one it can be read from, else null.
function inForce(dir, id, owner) {
  const got = pinnedNow(dir, kindOf(id), owner);
  if (got.state === 'unreadable') refuse('current_unreadable');
  return got.state === 'current' ? got : null;
}
// A write made since `started` is newer than what this one read.
const overtaken = (was, started) => !!was && Date.parse(was.pin.changed_at) > started;
// Every path listed by `was`, or by a revision before or after it, that `rows` do not list. It is kept in the
// pointer, since a revision is never rewritten and cannot know what a later one listed.
function goneFrom(was, rows) {
  const paths = new Set(rows.map((r) => r.path));
  return [...new Set([...(was?.body.rows.map((r) => r.path) ?? []), ...(was?.pin.gone ?? [])])].filter((p) => !paths.has(p));
}
// When each path `rows` list last had a price move, by path: `at` where one `was` lists has moved now. A price
// that was not known before has not moved.
function repricedIn(was, rows, at) {
  const before = new Map(was?.body.rows.map((r) => [r.path, r]) ?? []);
  const moved = (r, o) => PRICES.some((f) => o[f] !== null && (o[f] !== r[f] || o.currency !== r.currency));
  return Object.fromEntries(rows.map((r) => [r.path, before.has(r.path) && moved(r, before.get(r.path)) ? at : was?.pin.repriced?.[r.path]]).filter(([, t]) => t));
}

// What a feed newly lists, once its `rows` and `quarantined` follow `was`: `news`, the models nobody has cleared, which
// each one `was` did not list joins, dated `at`; and `unsound`, the paths of those set aside since they first came, which
// join it once they are sound. A first copy has neither, and a copy put back knows what the one it replaced listed.
function newsIn(was, rows, quarantined, at) {
  if (!was) return { news: [], unsound: [] };
  const held = was.pin.news ?? [], waiting = was.pin.unsound ?? [];
  const known = new Set([...[...was.body.rows, ...was.body.quarantined, ...held].map((r) => r.path), ...(was.pin.rolled_back_at ? was.pin.gone : [])].filter((p) => !waiting.includes(p)));
  const fresh = (list) => list.filter((r) => r.path !== null && !known.has(r.path));
  return { news: [...held, ...fresh(rows).map(({ path, name, creator }) => ({ path, name, creator, at }))], unsound: fresh(quarantined).map((r) => r.path) };
}

// Puts an input that passed every check in force: as the next revision, or, where it says what the one in
// force says, as that one confirmed again.  -> { status: 'published' | 'unchanged' | 'superseded', rev }
function accept(owner, usage, { kind, source, sha, raw, as_of, effective_from, effective_to, fresh_until, checked_at, etag = null, started }, now) {
  const { id } = source, feed = kind === 'feed' ? FEEDS[id] : undefined;
  const { rows, quarantined, coverage } = checkRows(raw, feed);
  return locked(owner, usage, id, (dir) => {
    const was = inForce(dir, id, owner);
    if (overtaken(was, started)) return { status: 'superseded', rev: was.pin.rev };
    if (was && (was.body.kind !== kind || was.body.source.provider !== source.provider || was.body.source.url !== source.url)) refuse('identity_changed');
    if (was && kind === 'import' && Date.parse(as_of) < Date.parse(was.body.as_of)) refuse('older_than_current');
    // A feed's dates are when it was first seen to say this, so they are no difference of their own.
    const says = (b) => [b.source, b.rows, b.quarantined, b.coverage, ...(kind === 'import' ? [b.as_of, b.effective_from, b.effective_to] : [])];
    const next = { source, rows, quarantined, coverage, as_of, effective_from, effective_to };
    const again = !!was && same(says(was.body), says(next));
    const at = iso(now);
    let pin = again ? { rev: was.pin.rev, file: was.pin.file, sha256: was.pin.sha256 } : null;
    if (!pin) {
      const rev = (was?.pin.last ?? 0) + 1;
      const prev = was ? { rev: was.pin.rev, file: was.pin.file, sha256: was.pin.sha256 } : null;
      pin = { rev, ...writePinned(dir, kindOf(id), rev, { v: 1, owner, kind, sha256: sha, ...next, prev }) };
    }
    const listed = feed?.announces ? newsIn(was, rows, quarantined, at) : null;
    writePointer(dir, kindOf(id), { v: 1, owner, ...pin, last: Math.max(pin.rev, was?.pin.last ?? 0), gone: goneFrom(was, rows), repriced: repricedIn(was, rows, at), ...listed, etag, checked_at, fresh_until, changed_at: at, rolled_back_at: null });
    attempted(dir, id, started, now);
    return { status: again ? 'unchanged' : 'published', rev: pin.rev, coverage, ...(listed ? { added: listed.news.length - (was?.pin.news?.length ?? 0) } : {}) };
  });
}
// The feed answered that what `was` holds still stands.
function confirm(owner, usage, id, was, started, now) {
  return locked(owner, usage, id, (dir) => {
    const cur = inForce(dir, id, owner);
    if (!cur || overtaken(cur, started) || cur.pin.sha256 !== was.pin.sha256) return { status: 'superseded', rev: cur?.pin.rev ?? null };
    const at = iso(now);
    writePointer(dir, kindOf(id), { ...cur.pin, checked_at: at, fresh_until: iso(now + FRESH_MS), changed_at: at });
    attempted(dir, id, started, now);
    return { status: 'unchanged', rev: cur.pin.rev, coverage: cur.body.coverage };
  });
}

// ---- a refresh -------------------------------------------------------------------------------------------
// The delay a provider asks for, in ms from `now`, or null where it asks for none that can be read.
export function retryAfterMs(value, now) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now;
  return Number.isNaN(ms) ? null : Math.min(Math.max(ms, 0), MAX_DELAY_MS);
}
// When a feed that counts its requests by the window says this one ends, in ms from `now`, or null where it gives no time ahead.
function resetMs(headers, now) {
  const v = Number(headers?.get('x-ratelimit-reset') || NaN), at = v > 1e11 ? v : v > 1e9 ? v * 1000 : now + v * 1000; // a time in ms or in seconds, or, too small for either, the seconds left
  return at > now ? Math.min(at - now, MAX_DELAY_MS) : null;
}
const nextDay = (now) => new Date(now).setHours(24, 0, 0, 0);
export const passing = (e) => ['timeout', 'transport_error'].includes(e.reason) || (e.reason === 'http_refused' && (e.http >= 500 || [408, 425, 429].includes(e.http)));

// The feed's answer (boundedFetch), a 304 where its last one, tagged `etag`, still stands. A passing failure
// is tried again twice, no sooner than the provider asks this refresh or, by `waiting`, another one meanwhile.
// Throws FetchRefused, `retry_at` when to try next. A feed sent a `key` counts that key's requests: once it says they are
// used up, none is sent before the time it gives, else the next day.
async function readFeed(url, etag, waiting, { fetch, sleep, random, clock, key = null, timeoutMs = TIMEOUT_MS }) {
  const headers = { accept: 'application/json', ...(etag ? { 'if-none-match': etag } : {}), ...(key ? { 'x-api-key': key } : {}) };
  for (let n = 1; ; n++) {
    try { return await boundedFetch(url, { method: 'GET', headers }, { timeoutMs, maxBytes: MAX_BYTES, conditional: !!etag, fetch }); } catch (e) {
      if (!(e instanceof FetchRefused) || !passing(e)) throw e;
      const at = clock(), usedUp = !!key && e.http === 429;
      const asked = retryAfterMs(e.headers?.get('retry-after'), at) ?? (usedUp ? resetMs(e.headers, at) ?? nextDay(at) - at : null);
      if (n === TRIES || asked > MAX_WAIT_MS) { e.retry_at = iso(clock() + (asked ?? OUTAGE_MS)); throw e; }
      await sleep(Math.max(asked ?? 0, BACKOFF_MS * 2 ** (n - 1)) + random() * BACKOFF_MS);
      const until = waiting();
      if (until) { e.retry_at = until; throw e; }
    }
  }
}

// Every page of `feed`, read with any `key` it takes, or none: one that fails or is not in the form expected refuses them all.
//   -> { raw: the rows of every page, sha }
async function readPages(feed, key, waiting, how) {
  const { pages } = feed, raw = [], texts = [];
  for (let n = 1, total = null; total === null || n <= total; n++) {
    let got, body;
    try { got = await readFeed(pages.at(feed.url, n), null, waiting, { ...how, key, timeoutMs: PAGE_TIMEOUT_MS }); } catch (e) {
      if (e instanceof FetchRefused) e.why = `page ${n} could not be read (${e.http ? `HTTP ${e.http}` : e.reason})`;
      throw e;
    }
    const bad = (why) => refuse('invalid_schema', `page ${n} is not in the form expected: ${why}`);
    try { body = JSON.parse(got.text); } catch { bad('it is not JSON'); }
    const fault = pages.fault(body, n);
    if (fault) bad(fault);
    const said = pages.total(body);
    if (total !== null && said !== total) bad('the number of pages changed while it was read');
    if (said > MAX_PAGES) bad(`it says there are ${said} pages, and Desk reads at most ${MAX_PAGES}`);
    total = said;
    const rows = feed.rows(body);
    if (rows.every((r) => rowFault(r, feed))) bad('none of its models can be read');
    raw.push(...rows);
    texts.push(got.text);
  }
  const why = feed.whole?.(raw);
  if (why) refuse('invalid_schema', `the list is not in the form expected: ${why}`);
  return { raw, sha: sha256(texts.join('\n')) };
}

// Reads feed `id` for `owner` once more. Nothing is sent before the time its provider last asked for, nor
// without its rights and any key it takes. Whatever goes wrong, the revision in force stays and the failure is kept beside it.
//   -> { status: 'published' | 'unchanged' | 'superseded', rev, added? } | { status: 'waiting', retry_at }
//      | { status: 'rejected' | 'unavailable', code, http, retry_at, why? }, `added` how many models a feed that
//        `announces` newly lists, and `why` for the person
export async function refresh(owner, id, { usage, env = process.env, fetch = globalThis.fetch, clock = Date.now, random = Math.random, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) } = {}) {
  if (!Object.hasOwn(FEEDS, id)) throw new Error(`no feed ${id}: ${Object.keys(FEEDS).join(', ')}`);
  const dir = checkedDir(owner, usage), feed = FEEDS[id], started = clock();
  const waiting = () => waitNow(dir, id, clock());
  const failed = (status, code, http = null, retry_at = null, why = null) => locked(owner, usage, id, () => (
    { status, code, http, retry_at: attempted(dir, id, started, clock(), { code, http, retry_at }), ...(why ? { why } : {}) }));
  try {
    const { key = null, why } = feed.keyFile ? readBearerKey(feed.keyFile()) : {};
    if (why) refuse('key_unusable', why);
    const source = feedSource(dir, id, started);
    const wait = waiting();
    if (wait) return { status: 'waiting', retry_at: wait };
    const was = inForce(dir, id, owner);
    let body, raw, sha, etag = null, answered = null;
    if (feed.pages) ({ raw, sha } = await readPages(feed, key, waiting, { fetch, sleep, random, clock }));
    else if (feed.read) {
      const { list, at } = await feed.read(env, clock);
      if (!list?.length) return failed('unavailable', 'list_unreadable');
      if (!Number.isFinite(at)) return failed('unavailable', 'list_undated');
      if (at + FRESH_MS <= clock()) return failed('unavailable', 'list_stale');
      body = list;
      answered = at;
      sha = sha256(JSON.stringify(body));
    } else {
      // An answer kept under other rights is read whole again.
      const got = await readFeed(feed.url, was && same(was.body.source, source) ? was.pin.etag : null, waiting, { fetch, sleep, random, clock });
      if (got.status === 304) return confirm(owner, usage, id, was, started, clock());
      try { body = JSON.parse(got.text); } catch { refuse('invalid_schema'); }
      sha = sha256(got.text);
      etag = got.headers.get('etag');
    }
    const now = clock(), from = Math.min(answered ?? now, now), as_of = iso(from);
    return accept(owner, usage, { kind: 'feed', source, sha, raw: raw ?? feed.rows(body), as_of, effective_from: as_of, effective_to: null, fresh_until: iso(from + FRESH_MS), checked_at: as_of, etag, started }, now);
  } catch (e) {
    if (e instanceof Refused) return failed('rejected', e.code, null, null, e.why);
    if (e instanceof FetchRefused) return failed(passing(e) ? 'unavailable' : 'rejected', e.reason, e.http ?? null, e.retry_at ?? null, e.why);
    throw e;
  }
}

// ---- what a feed newly lists ------------------------------------------------------------------------------
// The models feed `id` has newly listed that nobody has cleared.  -> [{ path, name, creator, at }]
export function newsOf(owner, id, { usage } = {}) {
  const got = pinnedNow(checkedDir(owner, usage), kindOf(id), owner);
  return got.state === 'current' ? got.pin.news ?? [] : [];
}
// Takes the model at `path` off that list.
export function clearNews(owner, id, path, { usage } = {}) {
  locked(owner, usage, id, (dir) => {
    const got = inForce(dir, id, owner);
    if (got) writePointer(dir, kindOf(id), { ...got.pin, news: (got.pin.news ?? []).filter((m) => m.path !== path) });
  });
}

// ---- an import -------------------------------------------------------------------------------------------
export const only = (o, keys) => isObject(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const webAddress = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password; } catch { return false; } };
// The licensed document `data` is the text of: { v: 1, source, … } of exactly `keys`, its source of exactly `sourceKeys`
// but for an `archive`, the web address of a public archive's copy, where `archived` allows one, from a web address and
// under rights that stand at `now`. Any other is refused.
export function licensedDocument(data, now, keys, sourceKeys, { archived = false } = {}) {
  if (Buffer.byteLength(data) > MAX_BYTES) refuse('response_too_large');
  let d;
  try { d = JSON.parse(data); } catch { refuse('invalid_schema'); }
  if (d?.v !== 1 || !isObject(d.source)) refuse('invalid_schema');
  checkRights({ rights_until: undefined, ...d.source }, now);
  const { archive, ...source } = d.source;
  if (archive !== undefined && (!archived || !webAddress(archive))) refuse('invalid_schema');
  if (!only(d, keys) || !only(source, sourceKeys) || !webAddress(source.url)) refuse('invalid_schema');
  return d;
}

// Takes a licensed document, given as its text, checked as a feed is:
//   { v: 1, source: { id, provider, url, licence, attribution, rights_until }, as_of, effective_from, effective_to, rows }
// Its `url` is where it came from and is never read. Its rows stand until effective_to, and never while that is null.
//   -> { status: 'published' | 'unchanged' | 'superseded', rev } | { status: 'rejected', code }
export function importDocument(owner, data, { usage, now = Date.now() } = {}) {
  try {
    checkedDir(owner, usage);
    const { source, as_of, effective_from, effective_to, rows } = licensedDocument(data, now, ['v', 'source', 'as_of', 'effective_from', 'effective_to', 'rows'],
      ['id', 'provider', 'url', 'licence', 'attribution', 'rights_until']);
    if (!NAME.test(source.id) || !text(source.provider)) refuse('invalid_schema');
    if (Object.hasOwn(FEEDS, source.id)) refuse('identity_changed');
    if (!time(as_of) || !time(effective_from) || (effective_to !== null && !time(effective_to)) || !over(as_of, now)) refuse('invalid_schema');
    if (!over(effective_from, now)) refuse('not_yet_effective');
    if (over(effective_to, now)) refuse('no_longer_effective');
    return accept(owner, usage, { kind: 'import', source, sha: sha256(data), raw: rows, as_of, effective_from, effective_to, fresh_until: effective_to, checked_at: iso(now), started: now }, now);
  } catch (e) {
    if (e instanceof Refused) return { status: 'rejected', code: e.code };
    throw e;
  }
}

// ---- a rollback ------------------------------------------------------------------------------------------
// Puts the revision before the one in force back. Nothing has confirmed it since, so its rows are held until
// a refresh or an import does.  -> { rev }
export function rollback(owner, id, { usage, now = Date.now() } = {}) {
  if (!NAME.test(id ?? '') || pinnedNow(checkedDir(owner, usage), kindOf(id), owner).state === 'absent') throw new Error(`no revision of ${id} to roll back`);
  return locked(owner, usage, id, (dir) => {
    const was = pinnedNow(dir, kindOf(id), owner);
    if (was.state !== 'current') throw new Error(`the revision in force cannot be read: ${was.why}`);
    const { prev } = was.body;
    if (!prev) throw new Error(`revision ${was.pin.rev} of ${id} is its first`);
    const { rows } = readPinned(dir, kindOf(id), prev);
    const at = iso(now);
    writePointer(dir, kindOf(id), { ...was.pin, ...prev, gone: goneFrom(was, rows), etag: null, fresh_until: null, changed_at: at, rolled_back_at: at });
    return { rev: prev.rev };
  });
}

// ---- the read model --------------------------------------------------------------------------------------
// Why nothing source `got` lists may be relied on at `now`.
function heldNow(dir, id, { pin, body }, now) {
  const out = pin.rolled_back_at ? ['rolled_back'] : pin.fresh_until == null ? ['expiry_unknown'] : over(pin.fresh_until, now) ? ['catalogue_stale'] : [];
  try {
    if (body.kind === 'import') checkRights(body.source, now);
    else if (!same(feedSource(dir, id, now), body.source)) out.push('rights_changed');
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    out.push(e.code);
  }
  return out;
}

// Every source `owner` has tried, its last good rows shown whatever has happened since. `held` says why a
// row may not be relied on; `failed` is the last refresh's failure, null once one has succeeded.
//   -> [{ id, state: 'current' | 'absent' | 'unreadable', why?, provider, rev, source, sha256, as_of, effective_from,
//         effective_to, checked_at, fresh_until, coverage, quarantined, held, failed, rows: [{ …row, held }], gone, repriced: { <path>: when } }]
export function readCatalogue(owner, { usage, now = Date.now() } = {}) {
  const dir = checkedDir(owner, usage), sub = join(dir, SUB);
  if (!existsSync(sub)) return [];
  const ids = [...new Set(readdirSync(sub).filter((f) => f.endsWith('.json')).map((f) => f.split('.')[0]))].filter((id) => NAME.test(id)).sort();
  return ids.map((id) => {
    const a = attemptNow(dir, id);
    const failed = a?.code ? { at: a.at, code: a.code, http: a.http, retry_at: a.retry_at } : null;
    const got = pinnedNow(dir, kindOf(id), owner);
    if (got.state !== 'current') return { id, state: got.state, ...(got.why ? { why: got.why } : {}), provider: FEEDS[id]?.provider ?? null, failed, rows: [], gone: [], repriced: {} };
    const { pin, body } = got, held = heldNow(dir, id, got, now);
    return { id, state: 'current', provider: body.source.provider, rev: pin.rev, source: body.source, sha256: body.sha256, as_of: body.as_of,
      effective_from: body.effective_from, effective_to: body.effective_to, checked_at: pin.checked_at, fresh_until: pin.fresh_until,
      coverage: body.coverage, quarantined: body.quarantined, held, failed,
      rows: body.rows.map((r) => ({ ...r, held: [...held, ...(isFable(r.path) ? ['prohibited_model'] : [])] })), gone: pin.gone, repriced: pin.repriced ?? {} };
  });
}

// Why `sources` (readCatalogue) keep `route` from being used: every source that has listed its path holds it
// or has stopped listing it, or one that may have cannot be read. A path no source has listed is not theirs to hold.
export function catalogueHolds(sources, route) {
  if (sources.some((s) => s.state === 'unreadable' && (s.provider ?? route.provider) === route.provider)) return ['catalogue_unreadable'];
  const said = sources.filter((s) => s.provider === route.provider).flatMap((s) => {
    const row = s.rows.find((r) => r.path === route.path);
    return row ? [row.held] : s.gone.includes(route.path) ? [['not_listed', ...s.held]] : [];
  });
  return said.some((h) => !h.length) ? [] : [...new Set(said.flat())];
}

// ---- the command line -----------------------------------------------------------------------------------
const USAGE = `usage: models-catalogue.mjs refresh <${Object.keys(FEEDS).join('|')}> --owner <owner>
       models-catalogue.mjs import <file.json> --owner <owner>
       models-catalogue.mjs rollback <source> --owner <owner>
       models-catalogue.mjs show --owner <owner>`;

const taken = (got) => { console.log(JSON.stringify(got)); return ['published', 'unchanged'].includes(got.status) ? 0 : 1; };
// Whether each subcommand takes the words after it, and what it runs given the owner and those words.
// -> exit code
export const SUBCOMMANDS = {
  refresh: { fits: (words) => words.length === 1 && Object.hasOwn(FEEDS, words[0]), run: async (owner, [feed]) => taken(await refresh(owner, feed)) },
  import: { fits: (words) => words.length === 1, run(owner, [file]) {
    if (statSync(file).size > MAX_BYTES) throw new Error(`${file} is over ${MAX_BYTES} bytes`);
    return taken(importDocument(owner, readFileSync(file, 'utf8')));
  } },
  rollback: { fits: (words) => words.length === 1, run(owner, [source]) { console.log(`revision ${rollback(owner, source).rev} of ${source} is in force, held until it is next confirmed`); return 0; } },
  show: { fits: (words) => !words.length, run(owner) { console.log(JSON.stringify(readCatalogue(owner), null, 2)); return 0; } },
};

async function main(argv) {
  const at = argv.indexOf('--owner');
  const owner = at < 0 ? null : argv[at + 1];
  const [cmd, ...words] = argv.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  if (!owner || !Object.hasOwn(SUBCOMMANDS, cmd) || !SUBCOMMANDS[cmd].fits(words)) { console.error(USAGE); return 2; }
  return SUBCOMMANDS[cmd].run(owner, words);
}

if (isMain(import.meta.url, process.argv[1])) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`models-catalogue: ${e.message}`); process.exitCode = 1; });
}
