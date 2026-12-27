#!/usr/bin/env node
// Takes Artificial Analysis's coding scores from Common Crawl's public archive: finds the newest copy of their page there,
// reads the scores in it and imports them (models-scores.mjs refreshScores), dated by the day it was archived. It asks
// Common Crawl's two hosts and no other, one request at a time, and spends no model turn. The copies are weeks old, so
// their figures are history wherever later scores are in force (desk-ui-models.mjs).
//
//   node models-archive.mjs take [--model <name> [--publisher <name>] [--weights <open|closed>] [--licence <licence>]]...
//        [--terms <usage terms>] [--attribution <credit>] [--rights-until <YYYY-MM-DD>]
//                                   takes the newest copy, where it is newer than the last one taken. With any flag it reads
//                                   that last one again too, so what was left out can be taken. Exit 1 when it is refused,
//                                   takes nothing it found, or the check did not complete
//   node models-archive.mjs run     the same once a week on this computer, for the supervisor; prints nothing when none is due
//
// The page's scores are objects holding `indexScore`, in the text its scripts hand to `self.__next_f.push`. A page in any
// other form is refused whole. The last copy taken, and when a look last completed, are kept in archiveStamp's file:
//   { v: 1, day: the local day of the last weekly look, checked_at, taken: the copy's time as the archive writes it }
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { FetchRefused, boundedFetch } from './bounded-fetch.mjs';
import { CODEX_EFFORTS, EFFORTS } from './config-schema.mjs';
import { deskConfigRoot } from './desk-env.mjs';
import { tryLockFile, unlockFile } from './dir-lock.mjs';
import { isMain } from './is-main.mjs';
import { tilde } from './logins.mjs';
import { localDay } from './machine.mjs';
import { MAX_BYTES, passing, retryAfterMs } from './models-catalogue.mjs';
import { isObject, iso, writePrivate, writing } from './models-common.mjs';
import { archiveDue, archiveStamp, sessionOwner } from './models-owner.mjs';
import { argsOf, dayText, refreshScores, reportOf, rightsRefusal } from './models-scores.mjs';

const INDEX = 'https://index.commoncrawl.org', DATA = 'https://data.commoncrawl.org';
const PAGE = 'artificialanalysis.ai/agents/coding-agents';
// How many of the newest crawls are looked in, about one a month.
const CRAWLS = 6;
const TIMEOUT_MS = 30_000;
// The index is often overloaded. After each failed try in a run the next waits this long, and with none left the run stops.
const WAITS_MS = [5_000, 15_000, 30_000];
// What is left between one request and the next.
const PAUSE_MS = 1_000;
const MAX_PAGE_BYTES = 4 * MAX_BYTES;

class Incomplete extends Error {}
class Unexpected extends Error {}
const incomplete = (why) => { throw new Incomplete(why); };
const unexpected = (why) => { throw new Unexpected(why); };

// ---- the archive -------------------------------------------------------------------------------------------
const SAID = { timeout: 'did not answer in time', transport_error: 'could not be reached', redirect: 'answered with a redirect', response_too_large: 'answered with more than Desk will read' };
const said = (e) => SAID[e.reason] ?? `answered ${e.http}`;

// get(url, { headers, ...boundedFetch's own options }): one answer's text at a time, a passing failure tried again. With
// `absent`, a 404 that says the page was never captured is null, and any other is no answer. Throws Incomplete.
const NEVER_CAPTURED = /no captures found/i;
function reader({ fetch, sleep, clock }) {
  let failed = 0, asked = false;
  return async (url, { headers = {}, ...options } = {}) => {
    const what = url.startsWith(INDEX) ? "the archive's index" : "the archive's store of pages";
    for (;;) {
      if (asked) await sleep(PAUSE_MS);
      asked = true;
      try {
        const got = await boundedFetch(url, { method: 'GET', headers: { 'user-agent': 'desk', ...headers } }, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES, fetch, ...options });
        if (got.status !== 404) return got.text;
        return NEVER_CAPTURED.test(got.text) ? null : incomplete(`${what} answered 404`);
      } catch (e) {
        if (!(e instanceof FetchRefused)) throw e;
        const wait = passing(e) ? WAITS_MS[failed] : undefined, delay = retryAfterMs(e.headers?.get('retry-after'), clock()) ?? 0;
        failed += 1;
        if (wait === undefined || delay > WAITS_MS.at(-1)) incomplete(`${what} ${said(e)}${failed > 1 ? `, after ${failed} failed tries` : ''}`);
        await sleep(Math.max(wait, delay));
      }
    }
  };
}

const CRAWL = /^CC-MAIN-\d{4}-\d{2}$/;
const TIME = /^(\d{4})(\d{2})(\d{2})\d{6}$/;
const FILE = /^crawl-data\/(?:[\w-][\w.-]*\/)+[\w-][\w.-]*\.warc\.gz$/;
const jsonOf = (text, or) => { try { return JSON.parse(text); } catch { return or(); } };
const wrongForm = () => incomplete("the archive's index gave an answer that isn't in the form Desk expects");

// The newest crawls the archive lists, the newest first.
async function crawlsOf(get) {
  const list = jsonOf(await get(`${INDEX}/collinfo.json`), wrongForm);
  const ids = Array.isArray(list) ? list.map((c) => c?.id).filter((id) => typeof id === 'string' && CRAWL.test(id)).sort().reverse() : [];
  return ids.length ? ids.slice(0, CRAWLS) : wrongForm(); // cut-ok: a list
}
// The newest copy of the page crawl `id` holds, or null.  -> { timestamp, file, offset, length }
async function copyIn(get, id) {
  const text = await get(`${INDEX}/${id}-index?url=${PAGE}&output=json`, { absent: true });
  if (text === null) return null;
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => jsonOf(l, wrongForm));
  if (!rows.length || !rows.every((r) => isObject(r) && TIME.test(r.timestamp))) wrongForm();
  const [last] = rows.filter((r) => r.status === '200').sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
  if (!last) return null;
  const [offset, length] = [last.offset, last.length].map(Number);
  if (!FILE.test(last.filename) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1) wrongForm();
  return { timestamp: last.timestamp, file: last.filename, offset, length };
}
// The newest copy of the page in any crawl, or null.
async function newestCopy(get) {
  for (const id of await crawlsOf(get)) { const copy = await copyIn(get, id); if (copy) return copy; }
  return null;
}

// ---- the page ----------------------------------------------------------------------------------------------
const BREAK = '\r\n\r\n';
// The page archive record `bytes` (gzipped) holds, which must be the whole of `copy`.
function pageOf(bytes, copy) {
  let record;
  try { record = gunzipSync(bytes, { maxOutputLength: MAX_PAGE_BYTES }).toString('utf8'); } catch { unexpected('it could not be unpacked'); }
  const http = record.indexOf(BREAK), body = http < 0 ? -1 : record.indexOf(BREAK, http + BREAK.length);
  if (body < 0) unexpected('it is not an archive record');
  const headers = new Map(record.slice(0, http).split('\r\n').map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()])); // cut-ok: at a header's end and its colon
  const [, page] = /^https?:\/\/(?:www\.)?([^?#]+?)\/?$/.exec(headers.get('warc-target-uri') ?? '') ?? [];
  if (headers.get('warc-type') !== 'response' || page !== PAGE || !(headers.get('warc-date') ?? '').replace(/\D/g, '').startsWith(copy.timestamp)) unexpected('it is not the copy the index named');
  if (headers.has('warc-truncated')) unexpected('the archive kept only part of it');
  return record.slice(body + BREAK.length);
}

// The rows of React's stream `stream`: `<hex id>:<JSON>` to the end of its line, or `<hex id>:T<hex length>,<that many bytes>`,
// which is plain text and left out.
function streamRows(stream) {
  const bytes = Buffer.from(stream), out = [];
  for (let at = 0; at < bytes.length;) {
    const colon = bytes.indexOf(':', at);
    if (colon < 0) break;
    const size = /^T([0-9a-f]+),/.exec(bytes.toString('latin1', colon + 1, colon + 12));
    if (size) { at = colon + 1 + size[0].length + Number.parseInt(size[1], 16); continue; }
    const line = bytes.indexOf('\n', colon), end = line < 0 ? bytes.length : line;
    out.push(bytes.toString('utf8', colon + 1, end));
    at = end + 1;
  }
  return out;
}
const PUSH = /self\.__next_f\.push\(\[1,("[^"\\]*(?:\\[^][^"\\]*)*")\]\)/g;
const SCORE = '"indexScore":';
// Every object in `html`'s scripts that holds a score.
function scoredIn(html) {
  const stream = [...html.matchAll(PUSH)].map((m) => jsonOf(m[1], () => unexpected('its scripts could not be read'))).join('');
  const found = [];
  const walk = (v) => {
    if (isObject(v) && Object.hasOwn(v, 'indexScore')) found.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const row of streamRows(stream)) if (row.includes(SCORE)) walk(jsonOf(row.slice(Math.max(row.search(/[[{]/), 0)), () => unexpected('its scores could not be read')));
  if (!found.length) unexpected('it holds no scores in the form Desk knows');
  if (found.length !== stream.split(SCORE).length - 1) unexpected('not all of its scores could be read');
  return found;
}

const LABEL = /^(\S.*?) - (\S.*?)(?: \(([^()]*)\))?$/;
const PAIR = / \+ /;
const LEVELS = new Set([...EFFORTS, ...CODEX_EFFORTS]);
// A field the page has no value for is null, left out, or React's word for one left out.
const valueOf = (v) => (v === undefined || v === '$undefined' ? null : v);
// Score `o` as a row of the reading refreshScores takes, or { pair } naming the two models it runs together.
function rowOf(o) {
  const label = o.displayLabel;
  if (typeof label !== 'string' || !LABEL.test(label)) unexpected(`a score has a label Desk can't read, ${JSON.stringify(label ?? null)}`);
  if (PAIR.test(label)) return { pair: label };
  const [, harness, model, notes] = LABEL.exec(label);
  const words = notes === undefined ? [] : notes.split(',').map((w) => w.trim().toLowerCase());
  const efforts = words.filter((w) => LEVELS.has(w)), flag = words.includes('default fallback');
  if (efforts.length + (flag ? 1 : 0) !== words.length || efforts.length > 1) unexpected(`a score has a label Desk can't read, ${JSON.stringify(label)}`);
  const score = valueOf(o.indexScore), mean = valueOf(o.mean) ?? {};
  if (!isObject(mean) || (score !== null && !(typeof score === 'number' && score >= 0 && score <= 1))) unexpected(`the score of ${label} isn't in the form Desk knows`);
  const usd = valueOf(mean.costUsd), time = valueOf(mean.agentWallTimeSec);
  if ([usd, time].some((v) => v !== null && !(typeof v === 'number' && v > 0))) unexpected(`the cost or time of ${label} isn't in the form Desk knows`);
  return { harness, model, effort: efforts[0] ?? null, score: score === null ? null : Number((score * 100).toFixed(4)), usd, flag, min: time === null ? null : time / 60 };
}

// What page `html` says.  -> { version, rows: a reading (models-scores.mjs), pairs: the labels of rows that run two models }
export function readPage(html) {
  const versions = new Set([...html.matchAll(/Coding Agent Index v(\d+(?:\.\d+)*)/g)].map((m) => m[1]));
  if (versions.size !== 1) unexpected(versions.size ? `it names more than one version of the index (${[...versions].join(', ')})` : 'it does not say which version of the index its scores are of');
  const all = scoredIn(html).map(rowOf), rows = all.filter((r) => !r.pair);
  // A gap in one row is the source's. One in every row is a field it no longer writes as Desk knows it.
  const gone = rows.length ? Object.entries({ score: 'score', usd: 'cost', min: 'time' }).find(([k]) => rows.every((r) => r[k] === null)) : null;
  if (gone) unexpected(`none of its scores has a ${gone[1]} Desk can read`);
  return { version: [...versions][0], rows, pairs: all.filter((r) => r.pair).map((r) => r.pair) };
}

// ---- a look ------------------------------------------------------------------------------------------------
const stampOf = (owner) => { try { return JSON.parse(readFileSync(archiveStamp(owner), 'utf8')); } catch { return {}; } };
const mark = (owner, fields) => writing(owner, undefined, [], () => writePrivate(archiveStamp(owner), { ...stampOf(owner), v: 1, ...fields }));
const dayOf = (timestamp) => TIME.exec(timestamp).slice(1).join('-');

// Looks for a copy newer than the last one taken and imports its scores for `owner`. `given` is refreshScores', less what the
// copy itself says; with anything in it the last copy taken is read again too.
//   -> refreshScores' answer | { status: 'incomplete', why } | { status: 'current', taken }: no newer copy, `taken` null where none is held
export async function takeArchive(owner, given = {}, { fetch = globalThis.fetch, clock = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) } = {}) {
  const why = rightsRefusal(owner, given, { now: clock() });
  if (why) return { status: 'refused', why };
  const { details = [], ...terms } = given, again = details.length > 0 || Object.keys(terms).length > 0;
  const { taken = null } = stampOf(owner), get = reader({ fetch, sleep, clock });
  let copy = null;
  try {
    copy = await newestCopy(get);
    if (!copy || (taken && (again ? copy.timestamp < taken : copy.timestamp <= taken))) {
      mark(owner, { checked_at: iso(clock()) });
      return { status: 'current', taken };
    }
    const address = `${DATA}/${copy.file}`;
    const bytes = await get(address, { raw: true, headers: { range: `bytes=${copy.offset}-${copy.offset + copy.length - 1}` } });
    const { version, rows, pairs } = readPage(pageOf(bytes, copy));
    const got = rows.length ? refreshScores(owner, JSON.stringify(rows), { ...given, date: dayOf(copy.timestamp), version, archive: address }, { now: clock() })
      : unexpected('every score in it is of two models together');
    mark(owner, { checked_at: iso(clock()), ...(['taken', 'unchanged'].includes(got.status) ? { taken: copy.timestamp } : {}) });
    return got.status === 'refused' ? got : { ...got, left: [...got.left, ...pairs.map((model) => ({ model, results: 1, missing: [], why: 'It runs two models together.' }))] };
  } catch (e) {
    if (e instanceof Incomplete) return { status: 'incomplete', why: e.message };
    if (!(e instanceof Unexpected)) throw e;
    mark(owner, { checked_at: iso(clock()) });
    return { status: 'refused', why: `the copy archived on ${dayText(dayOf(copy.timestamp))} can't be used: ${e.message}` };
  }
}

export function linesOf(got) {
  if (got.status === 'incomplete') return [`The check did not complete: ${got.why}. The archive may hold a copy Desk has not seen. The scores in force are unchanged.`];
  if (got.status === 'current') return [got.taken ? `The archive has no copy newer than the one taken, archived on ${dayText(dayOf(got.taken))}. Nothing was imported.` : `The archive has no copy of the page in its last ${CRAWLS} crawls. Nothing was imported.`];
  return reportOf(got);
}

// The week's look, where one is due. The day is taken first, so one cut off or not completed waits for the next day
// instead of being tried on every tick.  -> takeArchive's answer, or null where there was nothing to do
export async function takeWeekly(options = {}) {
  const now = options.clock?.() ?? Date.now();
  if (!archiveDue(now)) return null;
  const { owner } = sessionOwner(), lock = `${archiveStamp(owner)}.lock`;
  if (tryLockFile(lock) !== true) return null;
  try {
    if (!archiveDue(now)) return null;
    mark(owner, { day: localDay(new Date(now)) });
    return await takeArchive(owner, {}, options);
  } finally { unlockFile(lock); }
}

// ---- the command line --------------------------------------------------------------------------------------
const USAGE = `usage: models-archive.mjs take [--model <name> [--publisher <name>] [--weights <open|closed>] [--licence <licence>]]...
         [--terms <usage terms>] [--attribution <credit>] [--rights-until <YYYY-MM-DD>]
       models-archive.mjs run`;
const refused = () => { console.error(USAGE); return 2; };
// What each subcommand runs, given the flags after it. -> exit code
export const SUBCOMMANDS = {
  async take(given) {
    const { owner, state } = sessionOwner();
    if (!owner) throw new Error(state === 'absent' ? 'this computer holds no Models data yet: import a set of scores first' : `whose Models data to add to is not known: write the owner's name in ${tilde(join(deskConfigRoot(), 'models-owner'))}`);
    const got = await takeArchive(owner, given), failed = ['refused', 'none', 'incomplete'].includes(got.status);
    for (const line of linesOf(got)) (failed ? console.error : console.log)(line);
    return failed ? 1 : 0;
  },
  async run(given) {
    if (Object.keys(given).length > 1 || given.details.length > 0) return refused();
    const got = await takeWeekly();
    if (got) console.log(linesOf(got).join('\n'));
    return 0;
  },
};
async function main(argv) {
  const { words: [cmd, ...more], given } = argsOf(argv) ?? { words: [] };
  // The copy itself says its day and version, and this computer whose data it is.
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || more.length || ['date', 'version', 'owner'].some((k) => Object.hasOwn(given, k))) return refused();
  return SUBCOMMANDS[cmd](given);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`models-archive: ${e.message}`); process.exitCode = 1; });
