// suite: spend-check (the daily drift check of the spend ledger against provider usage)
// layer: L1
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DRIFT_CENTS, digestLines, frozenToday, ledgerFile, readLedger, recordCheck, reserve } from '../desk/bin/desk-spend.mjs';
import { tryLock, unlock } from '../desk/bin/dir-lock.mjs';
import { CHECK_FROM_HOUR, GATEWAY_REPORT, bedrockUsage, dueRepos, gatewayUsage, parseGatewayReport, providerUsage, runChecks } from '../desk/bin/spend-check.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const j = JSON.stringify;
const NOW = Date.parse('2026-12-10T13:00:00Z');
const YESTERDAY = '2026-12-09';
const clock = (ms) => () => ms;
let n = 0;
const fresh = () => scratch(`spend-check-${n++}-`);

// A ledger holding a settled reservation per [repo, cents] made yesterday.
const ledger = (dir, spent) => {
  mkdirSync(dir, { recursive: true });
  spent.forEach(([repo, cents], i) => {
    appendFileSync(ledgerFile(dir), `${j({ kind: 'reserve', id: `r${i}`, repo, ticket: 'T-1', cents, at: `${YESTERDAY}T10:00:00.000Z` })}\n`);
    appendFileSync(ledgerFile(dir), `${j({ kind: 'settle', id: `r${i}`, cents, at: `${YESTERDAY}T10:01:00.000Z` })}\n`);
  });
};
// A reader that returns `cents` for each repo's source, counting its calls.
const stub = (byKey) => {
  const calls = [];
  return { calls, readers: { gateway: async (s, day) => { calls.push([s.keyFile, day]); const v = byKey[s.keyFile]; if (v instanceof Error) throw v; return v; } } };
};
const src = (...repos) => Object.fromEntries(repos.map((r) => [r, { gateway: { keyFile: r } }]));

// The gateway report as Vercel's custom reporting docs give it (no recorded payload: see the PR).
const DOC_REPORT = { results: [{ day: '2026-01-01', model: 'anthropic/claude-sonnet-5', provider: 'anthropic', user: 'user_123', tag: 'production', credential_type: 'system', zero_data_retention: 'no-zdr-requested', api_key_name: 'Production key', total_cost: 10.5, market_cost: 12.0, input_tokens: 1000, output_tokens: 500, cached_input_tokens: 200, cache_creation_input_tokens: 50, reasoning_tokens: 100, request_count: 25 }] };

// AC1: drift over $0.50 freezes the repo for the day, and the digest shows both figures.
{
  const dir = fresh();
  ledger(dir, [['voicepa', 10], ['voicepa', 30]]);
  const s = stub({ voicepa: 100.25 });
  const r = await runChecks({ dir, now: clock(NOW), readers: s.readers, sources: src('voicepa') });
  t('the check compares yesterday (UTC)', j(s.calls), j([['voicepa', YESTERDAY]]));
  t('AC1 drift over the limit is recorded', j(r.checks.map((c) => [c.repo, c.ledger, c.provider, c.drift])), j([['voicepa', 40, 100.25, 60.25]]));
  const events = readLedger(ledgerFile(dir));
  t('AC1 the repo is frozen for today', frozenToday(events, 'voicepa', NOW), true);
  t('AC1 the freeze is written in the check line itself', j(events.filter((e) => e.kind === 'check').map((e) => [e.freeze?.day, e.freeze?.reason])), j([['2026-12-10', 'drift']]));
  t('AC1 the digest shows both figures', digestLines(events, NOW).at(-1), 'voicepa: spend on 2026-12-09: the ledger counted $0.40 and the provider $1.00, drift $0.60 over, more than $0.50: frozen for 2026-12-10');
  t('AC1 the next morning\'s digest still shows the check', digestLines(events, NOW + 20 * 3_600_000).at(-1).startsWith('voicepa: spend on 2026-12-09:'), true);
  t('a check over a day old leaves the digest', digestLines(events, NOW + 25 * 3_600_000).some((l) => l.includes('spend on 2026-12-09')), false);
  // AC4: a reservation that day is refused with the reason spend drift.
  const refused = reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1, dir, now: clock(NOW + 3_600_000), ceiling: '10' }).refused;
  t('AC4 a reservation on the frozen day is refused for spend drift', refused, 'voicepa is frozen for the rest of 2026-12-10 (UTC): spend drift: on 2026-12-09 the ledger counted $0.40 and the provider $1.00, $0.60 apart, over $0.50');
  t('AC4 the freeze ends with the day', !!reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1, dir, now: clock(NOW + 86_400_000), ceiling: '10' }).id, true);
  t('AC4 another repo is not frozen', frozenToday(events, 'pr-ninja', NOW), false);
  // Once a day: a later tick reads no provider again.
  const again = await runChecks({ dir, now: clock(NOW + 3_600_000), readers: s.readers, sources: src('voicepa') });
  t('a repo checked today is not read again', `${s.calls.length} ${again.checks.length}`, '1 0');
  t('a ledger that records less than the provider is drift too', j((await runChecks({ dir: (() => { const d = fresh(); ledger(d, [['pr-ninja', 80]]); return d; })(), now: clock(NOW), readers: stub({ 'pr-ninja': 20 }).readers, sources: src('pr-ninja') })).checks.map((c) => [c.drift, !!c.freeze])), j([[-60, true]]));
}

// AC2: drift of $0.50 or less freezes nothing, and the digest shows the drift.
{
  const dir = fresh();
  ledger(dir, [['voicepa', 10]]);
  const r = await runChecks({ dir, now: clock(NOW), readers: stub({ voicepa: 10 + DRIFT_CENTS }).readers, sources: src('voicepa') });
  const events = readLedger(ledgerFile(dir));
  t('AC2 drift of exactly $0.50 is not frozen', `${r.checks[0].drift} ${frozenToday(events, 'voicepa', NOW)}`, '50 false');
  t('AC2 the digest shows the drift', digestLines(events, NOW).at(-1), 'voicepa: spend on 2026-12-09: the ledger counted $0.10 and the provider $0.60, drift $0.50 over');
  t('AC2 a reservation is granted', !!reserve({ repo: 'voicepa', ticket: 'V-2', cents: 1, dir, now: clock(NOW), ceiling: '10' }).id, true);
}

// AC3: provider usage that cannot be read freezes nothing, and the digest says unverified.
{
  const dir = fresh();
  ledger(dir, [['voicepa', 10], ['studia-web', 5]]);
  const s = stub({ voicepa: new Error('the gateway report answered HTTP 503') });
  const r = await runChecks({ dir, now: clock(NOW), readers: s.readers, sources: src('voicepa') });
  const events = readLedger(ledgerFile(dir));
  t('AC3 nothing is frozen', ['voicepa', 'studia-web'].some((x) => frozenToday(events, x, NOW)), false);
  t('AC3 the digest line says unverified, with why', digestLines(events, NOW).filter((l) => l.includes('unverified')).join(' | '),
    'studia-web: spend on 2026-12-09 unverified: the ledger counted $0.05 and provider usage could not be read (no provider source is set for it) | voicepa: spend on 2026-12-09 unverified: the ledger counted $0.10 and provider usage could not be read (the gateway report answered HTTP 503)');
  t('AC3 an unread day is still checked once', (await runChecks({ dir, now: clock(NOW + 60_000), readers: s.readers, sources: src('voicepa') })).checks.length + s.calls.length, 1);
  t('a sources file that is not JSON leaves the day unverified', /sources\.json could not be read/.test((await runChecks({ dir: (() => { const d = fresh(); ledger(d, [['forewatt', 5]]); writeFileSync(join(d, 'sources.json'), '{'); return d; })(), now: clock(NOW) })).checks[0].why), true);
  t('a source naming two providers is unverified', (await providerUsage({ gateway: {}, bedrock: {} }, YESTERDAY)).why, 'its source names gateway and bedrock; set one');
}

// Which repos are due.
{
  const events = [{ kind: 'reserve', repo: 'forewatt', at: `${YESTERDAY}T01:00:00Z` }, { kind: 'reserve', repo: 'ai-agents', at: '2026-12-10T01:00:00Z' },
    { kind: 'check', repo: 'studia-web', day: YESTERDAY, at: '2026-12-10T01:00:00Z' }];
  t('a repo with a source or with rows yesterday is due, less one checked today', j(dueRepos(events, src('voicepa', 'studia-web'), NOW)), j([{ repo: 'forewatt', day: YESTERDAY }, { repo: 'voicepa', day: YESTERDAY }]));
  t('a Bedrock source compares the day before yesterday, as Cost Explorer reports late', j(dueRepos([], { 'ai-agents': { bedrock: { profile: 'p' } } }, NOW)), j([{ repo: 'ai-agents', day: '2026-12-08' }]));
  {
    const d = fresh();
    mkdirSync(d, { recursive: true });
    appendFileSync(ledgerFile(d), `${j({ kind: 'reserve', id: 'b1', repo: 'ai-agents', ticket: 'A-1', cents: 30, at: '2026-12-08T10:00:00.000Z' })}\n${j({ kind: 'reserve', id: 'b2', repo: 'ai-agents', ticket: 'A-2', cents: 70, at: `${YESTERDAY}T10:00:00.000Z` })}\n`);
    const seen = [];
    const r = await runChecks({ dir: d, now: clock(NOW), readers: { bedrock: async (s, day) => { seen.push(day); return 30; } }, sources: { 'ai-agents': { bedrock: { profile: 'p' } } } });
    t('the Bedrock check reads and totals that same day', j([seen, r.checks.map((c) => [c.day, c.ledger, c.drift, !!c.freeze])]), j([['2026-12-08'], [['2026-12-08', 30, 0, false]]]));
  }
  const dir = fresh();
  t('no source and no spend checks nothing', (await runChecks({ dir, now: clock(NOW), sources: {} })).checks.length, 0);
  mkdirSync(dir, { recursive: true });
  t('a check already recorded is kept', recordCheck({ repo: 'voicepa', day: YESTERDAY, ledger: 0, provider: 0, dir, now: clock(NOW) }).recorded
    && !recordCheck({ repo: 'voicepa', day: YESTERDAY, ledger: 0, provider: 900, dir, now: clock(NOW) }).recorded && !frozenToday(readLedger(ledgerFile(dir)), 'voicepa', NOW), true);
  const early = stub({ voicepa: 900 });
  const before = await runChecks({ dir, now: clock(Date.parse(`2026-12-10T${String(CHECK_FROM_HOUR - 1).padStart(2, '0')}:59:00Z`)), readers: early.readers, sources: src('voicepa', 'forewatt') });
  t('before the providers have reported yesterday, nothing is read or recorded', `${before.early} ${before.checks.length} ${early.calls.length}`, 'true 0 0');
  tryLock(join(dir, 'check.lock'));
  t('a run while another holds the check lock reads nothing', j(await runChecks({ dir, now: clock(NOW), sources: src('voicepa') })), j({ checks: [], busy: true }));
  unlock(join(dir, 'check.lock'));
}

// The gateway reader.
{
  t('the documented report reads as its total_cost in cents', parseGatewayReport(DOC_REPORT), 1050);
  t('an empty report is nothing spent', parseGatewayReport({ results: [] }), 0);
  for (const [why, body] of [['no results', {}], ['a row without total_cost', { results: [{ day: YESTERDAY }] }], ['a string cost', { results: [{ total_cost: '1' }] }]]) {
    let e = null;
    try { parseGatewayReport(body); } catch (x) { e = x.message; }
    t(`a report with ${why} is refused`, /^unexpected gateway report/.test(e ?? ''), true);
  }
  const dir = fresh();
  const keyFile = join(dir, 'key');
  writeFileSync(keyFile, 'test-key-value\n');
  const seen = [];
  const fetch = async (url, init) => { seen.push([url, init.headers.Authorization]); return { ok: true, status: 200, json: async () => ({ results: [{ total_cost: 0.25 }, { total_cost: 0.125 }] }) }; };
  t('the gateway reader sums the key\'s report for the day', await gatewayUsage({ keyFile }, YESTERDAY, { fetch }), 37.5);
  t('it asks for that day and that key only', j(seen), j([[`${GATEWAY_REPORT}?start_date=${YESTERDAY}&end_date=${YESTERDAY}&api_key_id=self`, 'Bearer test-key-value']]));
  const failed = await providerUsage({ gateway: { keyFile } }, YESTERDAY, undefined, { fetch: async () => ({ ok: false, status: 402 }) });
  t('a refused report is unread, with its status', failed.why, 'the gateway report answered HTTP 402');
  t('a missing key file is unread', /could not be read from .*nokey: ENOENT/.test((await providerUsage({ gateway: { keyFile: join(dir, 'nokey') } }, YESTERDAY)).why), true);
  // The key never reaches `why`, which the ledger, the digest and the supervisor log all print.
  const twoLines = join(dir, 'two-lines');
  writeFileSync(twoLines, 'secret-key-one\nsecret-key-two\n');
  let sent = 0;
  const multi = await providerUsage({ gateway: { keyFile: twoLines } }, YESTERDAY, undefined, { fetch: async () => { sent++; return { ok: true }; } });
  t('a key file of two lines is refused without sending or quoting it', `${sent} ${multi.why.includes('secret')} ${/one key on one line/.test(multi.why)}`, '0 false true');
  const thrown = await providerUsage({ gateway: { keyFile } }, YESTERDAY, undefined, { fetch: async (u, init) => { throw Object.assign(new TypeError(`"${init.headers.Authorization}" is an invalid header value`), { cause: { code: 'ERR_INVALID_CHAR' } }); } });
  t('a fetch that fails is reported by its code, never its message', thrown.why, 'the gateway report could not be fetched: ERR_INVALID_CHAR');
}

// The Bedrock reader.
{
  const group = (service, type, amount) => ({ Keys: [service, type], Metrics: { UnblendedCost: { Amount: String(amount), Unit: 'USD' } } });
  const calls = [];
  const aws = async (args) => { calls.push(args); return { ResultsByTime: [{ Groups: [group('Amazon Bedrock', 'Usage', 0.42), group('Amazon Bedrock', 'Credit', -0.42), group('Claude Sonnet (Amazon Bedrock Edition)', 'Usage', 0.08), group('Amazon EC2', 'Usage', 5), group('Tax', 'Tax', 0.1)] }] }; };
  t('Bedrock usage records count, credits and other services do not', await bedrockUsage({ profile: 'p' }, YESTERDAY, { aws }), 50);
  const a = calls[0].join(' ');
  t('one Cost Explorer query for that profile and day', `${calls.length} ${a.includes('--profile p')} ${a.includes(`Start=${YESTERDAY},End=2026-12-10`)}`, '1 true true');
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
