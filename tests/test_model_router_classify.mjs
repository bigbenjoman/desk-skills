// suite: model router classifier (triage signals projected and assessed by Jev on Go's decision endpoint)
// layer: L1
// covers: desk/bin/model-router-classify.mjs tests/fixtures/opencode-go-decision.json
// Synthetic old, malformed and text-bearing triage records go through the projection, and assess() runs
// against a local server standing in for Go's decision endpoint (the real fetch, its URL rewritten), so
// redirects, refusals, the deadline and the response limit are exercised as the transport sees them. The
// answers are the hand-written fixtures/opencode-go-decision.json. No test calls a live endpoint.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  ENDPOINT, MAX_RESPONSE_BYTES, MODEL, ORIGIN, PROJECTION_VERSION, QUESTIONS, SCHEMA, SKIP, UNAVAILABLE,
  assess, auditPath, cachePath, decode, ledgerPath, project, requestBody, settingsPath, validProjection,
} from '../desk/bin/model-router-classify.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const fx = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-decision.json', import.meta.url), 'utf8'));

// --- AC1: the projection ---------------------------------------------------------------------------
const SECRET_TEXT = ['DS-4242', 'Refund the damaged widget order', 'Which tenant owns the ledger?', 'apps/billing/refund.ts', 'Should copy say sorry?'];
const textual = {
  ticket: SECRET_TEXT[0], type: 'Bug', summary: SECRET_TEXT[1], size: 'S', sized: 'M',
  files_in_scope: [SECRET_TEXT[3], './apps/billing/refund.ts', 'apps/billing/refund.ts/', 'tests/refund.test.ts', '../outside.ts', '/abs/path.ts', 42, ''],
  existing_coverage: [{ path: 'tests/e2e', target: 'routes scanned', covered: 2, total: 5 }],
  unknowns: [SECRET_TEXT[2], SECRET_TEXT[4]],
  lane_reason: 'free text', prior_art: ['branch x'],
};
const p = project(textual);
t('AC1 type: a Jira type maps to the lower-case band', p.issue_type, 'bug');
t('AC1 size: Size wins over triage\'s own sizing', p.size_band, 'S');
t('AC1 planned files: distinct valid paths only (./, trailing / and duplicates fold; .., absolute, non-strings dropped)', p.planned_files, '2');
t('AC1 coverage: a positive covered count is some', p.coverage, 'some');
t('AC1 open questions: two final asks are 2+', p.open_questions, '2+');
t('AC1 the projection holds exactly the schema\'s fields', Object.keys(p).join(','), Object.keys(SCHEMA).join(','));
const body = requestBody(p);
const sent = JSON.parse(body);
t('AC1 the body is model, state and questions only', Object.keys(sent).join(','), 'model,state,questions');
t('AC1 the state is the five bands and nothing else', sent.state, '{"issue_type":"bug","size_band":"S","planned_files":"2","coverage":"some","open_questions":"2+"}');
t('AC1 the questions are the fixed set', JSON.stringify(sent.questions), JSON.stringify(QUESTIONS));
t('AC1 no ticket text, key or path reaches the body', SECRET_TEXT.filter((s) => body.includes(s)).join('|'), '');

const old = project({ ticket: 'DS-1', lane: 'A' });
t('AC1 an old record with none of the fields is unknown throughout', Object.values(old).join(','), 'unknown,unknown,unknown,unknown,unknown');
t('AC1 a record that is not an object is unknown throughout', Object.values(project(null)).every((v) => v === 'unknown'), true);
const odd = project({ type: 'Epic', size: 'XL', files_in_scope: 'a.ts', existing_coverage: [{ path: 'x' }], unknowns: 'q?' });
t('AC1 an issue type outside the bands is unknown', odd.issue_type, 'unknown');
t('AC1 a size above M is unknown', odd.size_band, 'unknown');
t('AC1 a planned-file list that is not a list is unknown', odd.planned_files, 'unknown');
t('AC1 coverage with only malformed entries is unknown', odd.coverage, 'unknown');
t('AC1 asks that are not a list are unknown', odd.open_questions, 'unknown');
t('AC1 open questions: the legacy {question} form counts, each once', project({ unknowns: ['a?', { question: 'b?' }, 'a?', ''] }).open_questions, '2+');
t('AC1 open questions: those the queue entry records answered are no longer open',
  project(textual, { answered_questions: [SECRET_TEXT[2]] }).open_questions, '1');
t('AC1 open questions: every one answered is 0', project(textual, { answered_questions: [SECRET_TEXT[2], SECRET_TEXT[4]] }).open_questions, '0');
t('AC1 triage\'s sizing is used where Size is unset', project({ sized: 'xs' }).size_band, 'XS');
t('AC1 an empty coverage list is none recorded', project({ existing_coverage: [] }).coverage, 'none recorded');
t('AC1 a valid zero-count coverage list is none recorded', project({ existing_coverage: [{ path: 'a', target: 'b', covered: 0, total: 3 }] }).coverage, 'none recorded');
t('AC1 three or more files are 3+', project({ files_in_scope: ['a', 'b', 'c', 'd'] }).planned_files, '3+');
t('AC1 no files and no asks are 0', `${project({ files_in_scope: [], unknowns: [] }).planned_files}/${project({ unknowns: [] }).open_questions}`, '0/0');
t('AC3 schema: a projection with an extra field is invalid', validProjection({ ...p, summary: 'x' }), false);
t('AC3 schema: a value outside its field\'s values is invalid', validProjection({ ...p, size_band: 'L' }), false);
t('AC3 schema: the projection itself is valid', validProjection(p), true);

// --- AC2: decoding --------------------------------------------------------------------------------
const okText = JSON.stringify(fx.ok);
const d = decode(okText);
t('AC2 a valid response decodes: complexity', d?.complexity.value, 'medium');
t('AC2 provider confidence is kept where supplied and valid', d?.complexity.confidence, 0.42);
t('AC2 ambiguity and verifiability are the noul values', `${d?.ambiguity.value}/${d?.verifiability.value}`, '0.31/0.77');
t('AC2 the answering model and the versions are returned', `${d?.model} ${d?.model_requested} q${d?.question_version} p${d?.projection_version}`, `jev-1.14.0 ${MODEL} q1 p${PROJECTION_VERSION}`);
const variant = (fn) => { const j = structuredClone(fx.ok); fn(j); return JSON.stringify(j); };
t('AC2 confidence absent: none is retained', 'confidence' in decode(variant((j) => { delete j.answers.complexity.confidence; })).complexity, false);
t('AC2 confidence out of range: dropped, the answer kept', JSON.stringify(decode(variant((j) => { j.answers.complexity.confidence = 1.5; })).complexity), '{"value":"medium"}');
for (const [name, fn] of [
  ['a noul above 1', (j) => { j.answers.ambiguity.noul = 1.2; }],
  ['a noul that is a string', (j) => { j.answers.verifiability.noul = '0.5'; }],
  ['a complexity outside low/medium/high', (j) => { j.answers.complexity.choice = 'extreme'; }],
  ['a complexity that is a list holding a valid choice', (j) => { j.answers.complexity.choice = ['medium']; }],
  ['a complexity that is an object', (j) => { j.answers.complexity.choice = { toString: null }; }],
  ['an answer of the wrong type', (j) => { j.answers.ambiguity.type = 'score'; }],
  ['a missing answer', (j) => { delete j.answers.verifiability; }],
  ['an extra answer', (j) => { j.answers.pick_model = { type: 'noul', noul: 1 }; }],
  ['no model', (j) => { delete j.model; }],
  ['a model that is not Jev', (j) => { j.model = 'gpt-6'; }],
]) t(`AC2 malformed: ${name} decodes to nothing`, decode(variant(fn)), null);
t('AC2 malformed: text that is not JSON decodes to nothing', decode('<html>'), null);

// --- the stand-in endpoint ------------------------------------------------------------------------
const hits = [];
let reply = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(okText); };
const server = createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => { hits.push({ method: req.method, url: req.url, headers: req.headers, body: b }); reply(req, res); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const local = `http://127.0.0.1:${server.address().port}`;
const fetchCalls = [];
const viaLocal = (url, init) => { fetchCalls.push({ url, init }); return fetch(url.replace(ORIGIN, local), init); };

const KEY = ['sk', 'test', 'model', 'router', 'abc123'].join('-');
const fresh = (over = {}, billing = {}) => {
  const dir = scratch('model-router-test-');
  const keyFile = join(dir, 'router.key');
  writeFileSync(keyFile, `${KEY}\n`);
  chmodSync(keyFile, 0o600);
  const s = {
    shadow: 'on',
    approval: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: '2026-12-02T00:00:00Z', revoked_at: null },
    key_file: 'router.key', deadline_ms: 2000, request_limit_per_day: 5,
    billing: { limits_verified: true, overage: false, shares_quota_with_workers: false, ...billing },
    ...over,
  };
  // JSON.stringify leaves out a field set to undefined, which is how a test drops one.
  writeFileSync(settingsPath(dir), JSON.stringify(s));
  return dir;
};
const setSettings = (dir, fn) => { const s = JSON.parse(readFileSync(settingsPath(dir), 'utf8')); fn(s); writeFileSync(settingsPath(dir), JSON.stringify(s)); };
const charged = (dir) => {
  if (!existsSync(ledgerPath(dir))) return 0;
  const lines = readFileSync(ledgerPath(dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const released = new Set(lines.filter((l) => l.released).map((l) => l.id));
  return lines.filter((l) => l.reserved && !released.has(l.id)).length;
};
const run = async (dir, opts = {}) => {
  const before = hits.length;
  const r = await assess(textual, { dir, fetch: viaLocal, ...opts });
  return { r, sent: hits.length - before };
};

// --- AC2 end to end, and the exact outgoing request -----------------------------------------------
{
  const dir = fresh();
  const { r, sent: n } = await run(dir);
  t('assess: a valid response is assessed', `${r.status} ${r.complexity?.value} cached=${r.cached}`, 'assessed medium cached=false');
  const h = hits.at(-1);
  t('assess: one POST to the fixed decision path', `${n} ${h.method} ${h.url}`, `1 POST ${new URL(ENDPOINT).pathname}`);
  t('assess: the request body is exactly the projection\'s', h.body, body);
  t('assess: the key goes only in the Authorization header', `${h.headers.authorization === `Bearer ${KEY}`} ${h.body.includes(KEY)}`, 'true false');
  t('assess: the transport is told not to follow redirects', fetchCalls.at(-1).init.redirect, 'manual');
  t('assess: the request is charged once', charged(dir), 1);
  const again = await run(dir);
  t('assess: the same signals again come from the cache, with no request', `${again.r.status} cached=${again.r.cached} sent=${again.sent}`, 'assessed cached=true sent=0');
}

// --- AC3: disabled, absent, revoked or mismatched approval, and settings outside the schema -------
for (const [name, make, want] of [
  ['no settings file', () => { const dir = scratch('model-router-test-'); return dir; }, 'shadow_off'],
  ['shadow off', () => fresh({ shadow: 'off' }), 'shadow_off'],
  ['approval absent', () => fresh({ approval: undefined }), 'approval_absent'],
  ['approval revoked', () => fresh({ approval: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: 'x', revoked_at: '2026-12-02T01:00:00Z' } }), 'approval_revoked'],
  ['approval for another origin', () => fresh({ approval: { provider: 'opencode-go', origin: 'http://opencode.ai', projection_version: PROJECTION_VERSION, approved_at: 'x' } }), 'approval_mismatch'],
  ['approval for another projection version', () => fresh({ approval: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION + 1, approved_at: 'x' } }), 'approval_mismatch'],
  ['approval for another provider', () => fresh({ approval: { provider: 'typesafe', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: 'x' } }), 'approval_mismatch'],
  ['an unknown settings field', () => fresh({ model: 'jev-latest' }), 'settings_invalid'],
  ['an unknown approval field', () => fresh({ approval: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: 'x', scope: 'all' } }), 'settings_invalid'],
  ['a shadow value outside on/off', () => fresh({ shadow: 'yes' }), 'settings_invalid'],
  ['settings that are not JSON', () => { const dir = fresh(); writeFileSync(settingsPath(dir), '{'); return dir; }, 'settings_invalid'],
  ['no deadline', () => fresh({ deadline_ms: undefined }), 'deadline_unset'],
  ['no request limit', () => fresh({ request_limit_per_day: undefined }), 'request_limit_unset'],
  ['a deadline that is not a positive whole number', () => fresh({ deadline_ms: 0 }), 'settings_invalid'],
]) {
  const { r, sent: n } = await run(make());
  t(`AC3 ${name}: a typed skip, nothing sent`, `${r.status} ${r.reason} sent=${n}`, `skipped ${want} sent=0`);
}
{
  const dir = fresh();
  await run(dir);
  setSettings(dir, (s) => { s.approval.revoked_at = '2026-12-02T02:00:00Z'; });
  const { r, sent: n } = await run(dir);
  t('AC3 revoked after a cached assessment: the cache hit is a skip, with no request', `${r.status} ${r.reason} sent=${n}`, 'skipped approval_revoked sent=0');
  setSettings(dir, (s) => { s.shadow = 'off'; });
  t('AC3 shadow turned off with a cached assessment: a skip', (await run(dir)).r.reason, 'shadow_off');
}
{
  const dir = fresh();
  const revoke = () => { setSettings(dir, (s) => { s.approval.revoked_at = '2026-12-02T03:00:00Z'; }); return Date.now(); };
  const { r, sent: n } = await run(dir, { now: revoke });
  t('AC3 revoked just before the send: a skip, nothing sent', `${r.status} ${r.reason} sent=${n}`, 'skipped approval_revoked sent=0');
  t('AC3 a reservation never sent is given back', charged(dir), 0);
}
{
  const dir = fresh();
  reply = (req, res) => { setSettings(dir, (s) => { s.approval = null; }); res.writeHead(200); res.end(okText); };
  const { r, sent: n } = await run(dir);
  t('AC3 approval withdrawn while the request was out: the response is not used', `${r.status} ${r.reason} sent=${n}`, 'unavailable approval_withdrawn sent=1');
  t('AC3 an unused response is not cached', existsSync(cachePath(dir)), false);
  t('AC3 the send stays charged', charged(dir), 1);
}

// --- AC4: unavailable results within the deadline, with no retry ---------------------------------
const unavailable = async (name, handler, want, over = {}) => {
  const dir = fresh(over);
  reply = handler;
  const start = Date.now();
  const { r, sent: n } = await run(dir);
  const took = Date.now() - start;
  t(`AC4 ${name}: unavailable, ${want}, one request and no retry`, `${r.status} ${r.reason} sent=${n}`, `unavailable ${want} sent=1`);
  return { dir, took, r };
};
{
  const { took } = await unavailable('a server that never answers', () => {}, 'timeout', { deadline_ms: 300 });
  t('AC4 the timeout comes at the configured deadline', took < 1500, true);
}
{
  // A transport that ignores the abort signal still ends at the deadline.
  const dir = fresh({ deadline_ms: 200 });
  const start = Date.now();
  const r = await assess(textual, { dir, fetch: () => new Promise(() => {}) });
  t('AC4 a transport ignoring the abort still times out at the deadline', `${r.reason} ${Date.now() - start < 1500}`, 'timeout true');
  t('AC5 an attempt whose outcome is unknown stays charged', charged(dir), 1);
}
await unavailable('a redirect to another origin', (req, res) => { res.writeHead(302, { location: 'https://evil.example/steal' }); res.end(); }, 'redirect');
await unavailable('a same-origin redirect', (req, res) => { res.writeHead(307, { location: '/inference/go/elsewhere' }); res.end(); }, 'redirect');
t('AC4 no redirect is followed: nothing reached the redirect target', hits.some((h) => h.url !== new URL(ENDPOINT).pathname), false);
await unavailable('an HTTP refusal', (req, res) => { res.writeHead(422, { 'content-type': 'application/json' }); res.end(JSON.stringify(fx.validation_error)); }, 'http_refused');
await unavailable('a rate limit', (req, res) => { res.writeHead(429); res.end('{}'); }, 'http_refused');
await unavailable('an oversized response', (req, res) => { res.writeHead(200); res.end(JSON.stringify({ ...fx.ok, pad: 'x'.repeat(MAX_RESPONSE_BYTES) })); }, 'response_too_large');
await unavailable('an oversized streamed response with no length', (req, res) => {
  res.writeHead(200, { 'transfer-encoding': 'chunked' });
  const chunk = 'y'.repeat(4096);
  for (let i = 0; i < 8; i++) res.write(chunk);
  res.end();
}, 'response_too_large');
await unavailable('malformed scores', (req, res) => { res.writeHead(200); res.end(variant((j) => { j.answers.ambiguity.noul = 7; })); }, 'malformed_response');
await unavailable('a connection dropped mid-response', (req, res) => { res.writeHead(200, { 'content-length': '500' }); res.write('{"model":'); res.destroy(); }, 'transport_error');
reply = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(okText); };

// --- AC5: the request limit and the billing preconditions ----------------------------------------
{
  const dir = fresh({ request_limit_per_day: 2 });
  await assess({ type: 'Story' }, { dir, fetch: viaLocal });
  await assess({ type: 'Task' }, { dir, fetch: viaLocal });
  const { r, sent: n } = await run(dir);
  t('AC5 no reservation left: a skip, nothing sent', `${r.status} ${r.reason} sent=${n}`, 'skipped no_reservation sent=0');
  const stale = readFileSync(ledgerPath(dir), 'utf8').replace(/"at":"[^"]+"/g, '"at":"2026-01-01T00:00:00.000Z"');
  writeFileSync(ledgerPath(dir), stale);
  t('AC5 reservations older than a day no longer count', (await run(dir)).r.status, 'assessed');
}
{
  const dir = fresh();
  await assess({ type: 'Story' }, { dir, fetch: viaLocal });
  const lower = () => { setSettings(dir, (s) => { s.request_limit_per_day = 1; }); return Date.now(); };
  const { r, sent: n } = await run(dir, { now: lower });
  t('AC5 a limit lowered before the send applies to it: a skip, nothing sent', `${r.status} ${r.reason} sent=${n}`, 'skipped no_reservation sent=0');
  t('AC5 the reservation that no longer fits is given back', charged(dir), 1);
}
{
  const dir = fresh();
  writeFileSync(ledgerPath(dir), `${JSON.stringify({ at: new Date().toISOString(), id: 'x', reserved: true })}\n`);
  chmodSync(ledgerPath(dir), 0o000);
  const { r, sent: n } = await run(dir);
  chmodSync(ledgerPath(dir), 0o600);
  t('AC5 a ledger that cannot be read is no reservation, never an empty one', `${r.status} ${r.reason} sent=${n}`, 'skipped no_reservation sent=0');
}
{
  const dir = fresh({ request_limit_per_day: 1 });
  writeFileSync(ledgerPath(dir), '{"at":"2026-12-02T0');
  t('AC5 after a torn ledger row the next reservation still lands', (await assess({ type: 'Story' }, { dir, fetch: viaLocal })).status, 'assessed');
  const { r, sent: n } = await run(dir);
  t('AC5 ... and still counts against the limit', `${r.status} ${r.reason} sent=${n}`, 'skipped no_reservation sent=0');
}
for (const [name, billing, want] of [
  ['billing limits not verified', { limits_verified: false }, 'billing_unverified'],
  ['overage enabled', { overage: true }, 'overage_enabled'],
  ['overage not stated', { overage: undefined }, 'overage_enabled'],
  ['quota sharing not stated', { shares_quota_with_workers: undefined }, 'quota_shared'],
  ['quota sharing not a boolean', { shares_quota_with_workers: 'no' }, 'quota_shared'],
  ['quota shared, overage enabled', { shares_quota_with_workers: true, overage: true }, 'overage_enabled'],
  ['quota shared, limits not verified', { shares_quota_with_workers: true, limits_verified: false }, 'billing_unverified'],
]) {
  const { r, sent: n } = await run(fresh({}, billing));
  t(`AC5 ${name}: a skip, nothing sent`, `${r.status} ${r.reason} sent=${n}`, `skipped ${want} sent=0`);
}
{
  const dir = fresh({ billing: undefined });
  t('AC5 no billing block: billing unverified', (await run(dir)).r.reason, 'billing_unverified');
}
for (const [name, entry] of [
  ['the live workers\' key file', { key_file: 'router.key' }],
  ['another file holding the live workers\' key', { key_file: 'worker.key' }],
]) {
  const dir = fresh();
  writeFileSync(join(dir, 'worker.key'), `${KEY}\n`);
  writeFileSync(join(dir, 'bench-providers.json'), JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://opencode.ai/inference/go/anthropic', ...entry } } }));
  const { r, sent: n } = await run(dir);
  t(`AC5 the key is ${name}, declared not shared: a skip, nothing sent`, `${r.status} ${r.reason} sent=${n}`, `skipped quota_shared sent=0`);
}
const sharedKey = (over = {}) => {
  const dir = fresh(over, { shares_quota_with_workers: true });
  writeFileSync(join(dir, 'bench-providers.json'), JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://opencode.ai/inference/go/anthropic', key_file: 'router.key' } } }));
  return dir;
};
{
  const { r, sent: n } = await run(sharedKey());
  t('DS-1333 AC1 the workers\' key declared shared: assessed, the call sent', `${r.status} sent=${n}`, 'assessed sent=1');
}
{
  const dir = sharedKey({ request_limit_per_day: 1 });
  await assess({ type: 'Story' }, { dir, fetch: viaLocal });
  const { r, sent: n } = await run(dir);
  t('DS-1333 AC2 the workers\' key at its daily request limit: a skip, nothing sent', `${r.status} ${r.reason} sent=${n}`, 'skipped no_reservation sent=0');
}
{
  const dir = fresh();
  writeFileSync(join(dir, 'bench-providers.json'), '{');
  t('AC5 a providers file that cannot be read leaves the quota unverified', (await run(dir)).r.reason, 'quota_unverified');
}
{
  const dir = fresh();
  chmodSync(join(dir, 'router.key'), 0o644);
  t('a key file open to others is a skip', (await run(dir)).r.reason, 'key_unreadable');
}
{
  const dir = fresh({ key_file: 'keydir' });
  mkdirSync(join(dir, 'keydir'), { mode: 0o700 });
  t('a key file that is a directory is a skip, not a throw', (await run(dir)).r.reason, 'key_unreadable');
}

// --- AC6: audit lines hold codes only -------------------------------------------------------------
{
  const dir = fresh();
  reply = (req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `bad key ${req.headers.authorization}`, echo: 'PROVIDER-SECRET-BODY' })); };
  const { r } = await run(dir);
  reply = (req, res) => { res.writeHead(200); res.end(okText); };
  await run(dir);
  setSettings(dir, (s) => { s.shadow = 'off'; });
  await run(dir);
  const text = readFileSync(auditPath(dir), 'utf8');
  const lines = text.trim().split('\n').map((l) => JSON.parse(l));
  t('AC6 a refusal is unavailable with the refusal code', `${r.status} ${r.reason}`, 'unavailable http_refused');
  t('AC6 one audit line per assessment', lines.length, 3);
  t('AC6 audit lines carry stable codes', lines.map((l) => `${l.status}:${l.reason ?? ''}:${l.http ?? ''}`).join(' '), 'unavailable:http_refused:401 assessed:: skipped:shadow_off:');
  t('AC6 every reason is a published code', lines.every((l) => !l.reason || SKIP.includes(l.reason) || UNAVAILABLE.includes(l.reason)), true);
  const allowed = ['at', 'status', 'reason', 'http', 'model', 'cached', 'projection_version', 'question_version'];
  t('AC6 audit lines hold no field beyond the codes', lines.every((l) => Object.keys(l).every((k) => allowed.includes(k))), true);
  t('AC6 no credential, request or response body in the audit', [KEY, 'PROVIDER-SECRET-BODY', 'Bearer', 'issue_type', 'instructions', '"answers"'].filter((s) => text.includes(s)).join('|'), '');
  t('AC6 no credential or provider error in the result', JSON.stringify(r).includes(KEY) || JSON.stringify(r).includes('PROVIDER-SECRET-BODY'), false);
}

server.close();
console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
