#!/usr/bin/env node
// The daily drift check: each repo's spend ledger total for yesterday (UTC) against what its provider
// says the repo's test key spent that day. Drift over DRIFT_CENTS freezes the repo for the rest of today,
// so a call that slipped past the ledger stops further spend within a day; usage that cannot be read
// freezes nothing and is reported unverified. Each check is written to the ledger (desk-spend.mjs
// recordCheck), which the digest's spend section reads.
//
//   spend-check.mjs run    check every repo due today; prints one line per check
//
// A repo's provider is set in <spend dir>/sources.json, one entry per repo as the spend rows name it:
//   { "voicepa": { "gateway": { "keyFile": "~/.config/desk/keys/voicepa-gateway" } },
//     "ai-agents": { "bedrock": { "profile": "ai-agents-test" } } }
// gateway reads the AI Gateway spend report for the key in keyFile (`api_key_id=self`) for yesterday;
// its `apiKeyId`, `teamId` and `tokenSecret` (the Secrets Manager id of a Vercel access token), where
// set, are what `desk-env drift` reads the key's provider-side budget with (desk-env.mjs gatewayBudgetDrift);
// bedrock reads Cost Explorer for the profile, Bedrock's usage only, for the day before yesterday:
// Cost Explorer runs a day behind, and AWS says some of a day's data comes later than 24 hours
// (LAG_DAYS). A repo with a source, or with ledger rows yesterday, is due once a UTC day; one with rows
// and no source is checked as unverified for yesterday. Every provider read is billed, so each repo is
// read at most once a day, unread or not. No check runs before CHECK_FROM_HOUR UTC: a read just after
// midnight gets the day's usage before the provider has reported all of it, and that partial figure
// would stand for the day.
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tryLock, unlock } from './dir-lock.mjs';
import { expandHome } from './desk-env.mjs';
import { checkLine, checksToday, dayCents, ledgerFile, readLedger, recordCheck, repoName, spendDir, utcDay } from './desk-spend.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const CHECK_FROM_HOUR = 12;
// How many days behind `now` each provider's compared day is; a repo with no source compares yesterday.
export const LAG_DAYS = Object.freeze({ gateway: 1, bedrock: 2 });
export const GATEWAY_REPORT = 'https://ai-gateway.vercel.sh/v1/report';
export const GATEWAY_TIMEOUT_MS = 30 * 1000;

export const sourcesFile = (dir = spendDir()) => join(dir, 'sources.json');
export function readSources(file = sourcesFile()) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file} is not a JSON object of repos`);
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [repoName(k), v]));
}

// The gateway report's charged cost for one day, in cents. A row without a numeric total_cost is
// refused rather than read as nothing spent. -> cents; throws with the reason
export function parseGatewayReport(body) {
  if (!Array.isArray(body?.results)) throw new Error('unexpected gateway report: no results');
  let dollars = 0;
  for (const r of body.results) {
    if (typeof r?.total_cost !== 'number' || !Number.isFinite(r.total_cost) || r.total_cost < 0) throw new Error('unexpected gateway report: a row without a total_cost');
    dollars += r.total_cost;
  }
  return Math.round(dollars * 100 * 10_000) / 10_000;
}

// What the key in `keyFile` spent on UTC `day` by the AI Gateway's report. -> cents; throws
export async function gatewayUsage({ keyFile }, day, { fetch = globalThis.fetch } = {}) {
  if (!keyFile) throw new Error('the gateway source has no keyFile');
  let key;
  try { key = readFileSync(expandHome(keyFile), 'utf8').trim(); } catch (e) { throw new Error(`the gateway key could not be read from ${keyFile}: ${e.code ?? e.message}`); }
  if (!key) throw new Error(`the gateway key file ${keyFile} is empty`);
  // The reason becomes the digest's `why`, so no message here may carry the key: a key with a space or a
  // line break is refused by name, and a failed fetch, whose error can quote the header, by its code alone.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error(`the gateway key file ${keyFile} does not hold one key on one line`);
  const url = `${GATEWAY_REPORT}?start_date=${day}&end_date=${day}&api_key_id=self`;
  let res;
  try { res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS) }); } catch (e) {
    throw new Error(`the gateway report could not be fetched: ${e?.cause?.code ?? e?.name ?? 'error'}`);
  }
  if (!res.ok) throw new Error(`the gateway report answered HTTP ${res.status}`);
  let body;
  try { body = await res.json(); } catch { throw new Error('unexpected gateway report: not JSON'); }
  return parseGatewayReport(body);
}

// What Bedrock charged `profile`'s account on UTC `day` by Cost Explorer, usage records only, so a
// credit does not hide spend the ledger should have counted. -> cents; throws
export async function bedrockUsage({ profile }, day, { aws } = {}) {
  if (!profile) throw new Error('the bedrock source has no profile');
  const cc = await import('./cost-cache.mjs');
  const groups = await cc.costAndUsage(aws ?? cc.awsCli, profile, { from: day, to: day });
  const total = groups.filter((g) => /bedrock/i.test(g.service) && g.type === 'Usage').reduce((n, g) => n + g.amount, 0);
  return Math.round(total * 100 * 10_000) / 10_000;
}

export const READERS = Object.freeze({ gateway: gatewayUsage, bedrock: bedrockUsage });

// One repo's provider usage for `day`. -> { provider: cents } or { why }
export async function providerUsage(source, day, readers = READERS, deps = {}) {
  const kinds = Object.keys(source ?? {}).filter((k) => k in readers);
  if (kinds.length !== 1) return { why: kinds.length ? `its source names ${kinds.join(' and ')}; set one` : 'no provider source is set for it' };
  try { return { provider: await readers[kinds[0]](source[kinds[0]], day, deps) }; } catch (e) { return { why: e.message }; }
}

// The UTC day a check at `now` compares for a repo with `source`: LAG_DAYS of its one provider, else 1.
export function checkDay(source, now) {
  const kinds = Object.keys(source ?? {}).filter((k) => k in LAG_DAYS);
  return utcDay(now - (kinds.length === 1 ? LAG_DAYS[kinds[0]] : 1) * DAY);
}

// The checks due at `now`, as { repo, day }: each repo with a source or with ledger rows yesterday, at
// its compared day, less those already checked today for that day.
export function dueRepos(events, sources, now) {
  const done = checksToday(events, now);
  const spent = events.filter((e) => e.kind === 'reserve' && utcDay(e.at) === utcDay(now - DAY)).map((e) => repoName(e.repo));
  return [...new Set([...Object.keys(sources), ...spent])].sort().map((repo) => ({ repo, day: checkDay(sources[repo], now) }))
    .filter(({ repo, day }) => !done.some((c) => c.repo === repo && c.day === day));
}

// Checks every repo due, one provider read each. Only one run reads providers at a time on this
// computer; another finds the lock held and checks nothing. Before CHECK_FROM_HOUR UTC nothing is read.
//   -> { checks: [check], busy?, early? }
export async function runChecks({ dir = spendDir(), now = () => Date.now(), readers = READERS, deps = {}, sources } = {}) {
  if (new Date(now()).getUTCHours() < CHECK_FROM_HOUR) return { checks: [], early: true };
  const lock = join(dir, 'check.lock');
  mkdirSync(dir, { recursive: true });
  if (tryLock(lock) !== true) return { checks: [], busy: true };
  try {
    const at = now();
    let src = sources;
    let unread = null;
    if (!src) try { src = readSources(sourcesFile(dir)); } catch (e) { src = {}; unread = `${sourcesFile(dir)} could not be read: ${e.message}`; }
    const checks = [];
    for (const { repo, day } of dueRepos(readLedger(ledgerFile(dir)), src, at)) {
      const usage = unread ? { why: unread } : await providerUsage(src[repo], day, readers, deps);
      const ledger = dayCents(readLedger(ledgerFile(dir)), repo, day, now());
      checks.push(recordCheck({ repo, day, ledger, ...usage, dir, now }));
    }
    return { checks };
  } finally { unlock(lock); }
}

async function main(argv) {
  if (argv[0] !== 'run' || argv.length !== 1) { console.error('usage: spend-check.mjs run'); return 2; }
  const r = await runChecks();
  if (r.busy) { console.log('spend check: another check is running'); return 0; }
  for (const c of r.checks.filter((x) => x.recorded)) console.log(checkLine(c));
  return 0;
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`spend-check: ${e.message}`); process.exitCode = 1; });
