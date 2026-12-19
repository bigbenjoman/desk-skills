// suite: Vercel Token Pass subscriptions (token-pass-usage.mjs; desk-env subscription add, list, models, model; the quota snapshot)
// layer: L2
// covers: desk/bin/token-pass-usage.mjs desk/bin/endpoint-subscriptions.mjs desk/bin/quota-snapshot.mjs desk/bin/desk-env-cli.mjs desk/bin/logins.mjs desk/bin/go-usage.mjs desk/bin/endpoint-proxy.mjs
// The credits answer and the scope check read from the recorded answers in
// tests/fixtures/vercel-token-pass-credits.json, through a fake fetch and, for desk-env, a local stand-in
// gateway named by DESK_TEST_VERCEL_GATEWAY_URL under a scratch HOME. Nothing reaches Vercel.
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin');
const FX = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'vercel-token-pass-credits.json'), 'utf8'));
const TP = await import(join(BIN, 'token-pass-usage.mjs'));
const Q = await import(join(BIN, 'quota-snapshot.mjs'));

const T = scratch('desk-token-pass-');
const H = join(T, 'home');
const CFG = join(H, '.config', 'desk');
mkdirSync(CFG, { recursive: true });
// A key file holding `key`, open to its owner only. Keys are built, so none reads as a real one.
const keyFile = (name, key) => { const f = join(CFG, `${name}.key`); writeFileSync(f, `${key}\n`); chmodSync(f, 0o600); return f; };
const KEYS = Object.fromEntries(['scoped', 'invalid', 'nopass', 'standard', 'unread', 'docs'].map((k) => [k, ['tp', k, 'key'].join('-')]));
const sub = (name) => ({ dir: keyFile(name, KEYS[name]), folder: `~/.config/desk/${name}.key` });

// The stand-in gateway: each key answers as the fixture records for its case.
const CREDITS = { scoped: FX.active, nopass: FX.no_token_pass, standard: FX.active, unread: FX.remaining_null, docs: FX.documented };
// A scoped key is served Token Pass's featured models only; a standard key is served any model.
const SERVED = (await import(join(BIN, 'endpoint-subscriptions.mjs'))).VERCEL_TOKEN_PASS.models;
function answer(method, path, auth, model) {
  const name = Object.keys(KEYS).find((k) => auth === `Bearer ${KEYS[k]}`);
  if (!name || name === 'invalid') return [401, { error: { message: 'Invalid API key', type: 'authentication_error' } }];
  if (method === 'GET' && path === '/v1/credits') return [200, CREDITS[name]];
  if (method === 'POST' && path === '/v1/messages') return name === 'standard' || SERVED.includes(model) ? [200, { type: 'message', content: [] }] : [FX.scoped_probe.status, FX.scoped_probe.body];
  return [404, {}];
}
const asked = [];
const fakeFetch = async (url, o = {}) => {
  const u = new URL(url);
  asked.push(`${o.method ?? 'GET'} ${u.pathname}${o.body ? ` ${JSON.parse(o.body).model} ${JSON.parse(o.body).max_tokens}` : ''}`);
  const [status, body] = answer(o.method ?? 'GET', u.pathname, o.headers?.Authorization, o.body ? JSON.parse(o.body).model : null);
  return { status, ok: status >= 200 && status < 300, json: async () => body };
};
const check = (name, opts = {}) => TP.checkTokenPassKey(sub(name), { fetch: fakeFetch, url: 'https://gateway.test', ...opts });

// ---- the credits answer
t('a credits answer is read as dollars and a reset time', TP.parseCredits(FX.active), { credit: { remaining: 145.2, granted: 150, resetsAt: Date.parse('2027-01-17T00:00:00.000Z') / 1000 } });
t('Vercel\'s documented sample, with no granted, reads its remaining and its grant as unknown', TP.parseCredits(FX.documented).credit.granted, null);
t('token_pass null is no active Token Pass', TP.parseCredits(FX.no_token_pass), { none: true });
t('remaining null is not known, never 0', TP.parseCredits(FX.remaining_null).credit.remaining, null);
t('an answer with no token_pass is unreadable', TP.parseCredits({ balance: '1.00' }).why, 'its credits answer has no token_pass');
t('a remaining that is not dollars is unreadable', TP.parseCredits({ token_pass: { remaining: 'lots' } }).why, 'its credits answer\'s token_pass.remaining is not dollars');

// ---- the key check
asked.length = 0;
const scoped = await check('scoped', { scope: true });
t('AC1 a Token Pass-scoped key is accepted with its credit', [scoped.state, TP.checkText(scoped)], ['accepted', '$145.20 left of $150.00, resets 2027-01-17']);
t('AC1 the scope check is one Messages request, one token', asked, ['GET /v1/credits', `POST /v1/messages ${TP.SCOPE_PROBE_MODEL} 1`]);
t('AC1 the scope check asks for a model Token Pass does not serve', SERVED.includes(TP.SCOPE_PROBE_MODEL), false);
t('AC2 a key Vercel answers 401 is refused as not valid', await check('invalid', { scope: true }), { state: 'refused', why: 'Vercel answered 401: the key is not valid' });
t('AC3 a team with no active Token Pass is refused', await check('nopass', { scope: true }), { state: 'refused', why: 'the team has no active Token Pass' });
const standard = await check('standard', { scope: true });
t('AC4 a standard key is refused, naming the command that makes a scoped one', [standard.state, standard.why],
  ['refused', 'only a Token Pass-scoped key is accepted, and this is a standard AI Gateway key: create a scoped one with vercel ai-gateway api-keys create --token-pass']);
asked.length = 0;
await check('scoped');
t('a read without the scope check sends only the credits read', asked, ['GET /v1/credits']);
const unread = await check('unread');
t('AC6 a remaining Vercel cannot read shows as unknown, not $0', TP.checkText(unread), 'credit unknown (Vercel cannot read the balance now), resets 2027-01-17');
t('a missing key file is no key, and nothing is asked', (await TP.checkTokenPassKey({ dir: join(CFG, 'none.key') }, { fetch: () => { throw new Error('asked'); } })).state, 'missing');
const down = await TP.checkTokenPassKey(sub('scoped'), { fetch: async () => { throw Object.assign(new TypeError(`"Bearer ${KEYS.scoped}" is invalid`), { cause: { code: 'ECONNREFUSED' } }); } });
t('an unreachable Vercel names the code alone, never the key', [down.state, down.why, JSON.stringify(down).includes(KEYS.scoped)], ['error', 'Vercel could not be reached: ECONNREFUSED', false]);

// ---- the quota snapshot
const NOW = Date.parse('2026-12-18T12:00:00Z');
const SNAP = join(T, 'usage', 'quota-snapshots.jsonl');
const tpSub = (name) => ({ tool: 'vercel-token-pass', kind: 'vercel-token-pass', name, ...sub(name) });
const snap = await Q.takeSnapshot({ path: SNAP, subs: [tpSub('scoped'), tpSub('unread'), tpSub('invalid')], now: () => NOW, checkTokenPass: (s) => TP.checkTokenPassKey(s, { fetch: fakeFetch, url: 'https://gateway.test' }) });
const [okRow, nullRow, badRow] = snap.rows;
t('AC5 the snapshot records the remaining and granted credit in dollars and the reset time', okRow.credit, { remaining_usd: 145.2, granted_usd: 150, resets_at: '2027-01-17T00:00:00.000Z', why: null });
t('AC5 and its monthly window, the share of the grant spent', [okRow.windows.monthly, okRow.why], [{ used: 3.2, resets_at: '2027-01-17T00:00:00.000Z' }, null]);
t('AC6 a remaining Vercel cannot read is recorded as null, never 0', [nullRow.credit.remaining_usd, nullRow.windows.monthly.used, nullRow.why], [null, null, 'Vercel could not read the Token Pass balance']);
t('a refused key is recorded with why', [badRow.credit.remaining_usd, badRow.why], [null, 'Vercel answered 401: the key is not valid']);
const report = Q.reportLines({ subs: [], snapshots: Q.readSnapshots(SNAP), billing: { exists: false, rows: [], errors: [] }, now: NOW }).join('\n');
t('the report names only the Token Pass rows with no reading as failed', [report.includes('vercel-token-pass scoped:'), report.includes('vercel-token-pass invalid: Vercel answered 401')], [false, true]);

// ---- desk-env subscription, against a stand-in gateway
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let model = null;
    try { model = raw ? JSON.parse(raw).model : null; } catch { /* not JSON */ }
    const [status, body] = answer(req.method, req.url, req.headers.authorization, model);
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const SUBS = join(T, 'subscriptions.md');
writeFileSync(SUBS, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n');
const ENV = { ...process.env, HOME: H, DESK_CONFIG_ROOT: CFG, DESK_SUBSCRIPTIONS: SUBS, DESK_MACHINE: join(T, 'no-machine.md'), DESK_USAGE_DIR: join(T, 'usage'),
  DESK_TEST_VERCEL_GATEWAY_URL: `http://127.0.0.1:${server.address().port}` };
for (const k of ['DESK_SUBSCRIPTION', 'DESK_CONFIG', 'DESK_TEST_ENDPOINT_SUBSCRIPTIONS', 'CLAUDE_CONFIG_DIR']) delete ENV[k];
const run = (...args) => new Promise((done) => execFile('node', [join(BIN, 'desk-env-cli.mjs'), 'subscription', ...args], { cwd: T, env: ENV, encoding: 'utf8' },
  (e, out, err) => done({ code: e ? e.code : 0, out: out.trim(), err: err.trim() })));
const fileNow = () => readFileSync(SUBS, 'utf8');

const before = fileNow();
const bad = await run('add', 'vercel-token-pass', 'bad', join(CFG, 'invalid.key'));
t('AC2 desk-env refuses an invalid key and adds nothing', [bad.code !== 0, bad.err, fileNow() === before], [true, 'desk-env subscription add: Vercel answered 401: the key is not valid; nothing changed', true]);
const nopass = await run('add', 'vercel-token-pass', 'np', join(CFG, 'nopass.key'));
t('AC3 desk-env refuses a team with no active Token Pass', [nopass.err.includes('the team has no active Token Pass'), fileNow() === before], [true, true]);
const std = await run('add', 'vercel-token-pass', 'std', join(CFG, 'standard.key'));
t('AC4 desk-env refuses a standard key, naming the command', [std.err.includes('only a Token Pass-scoped key is accepted') && std.err.includes('vercel ai-gateway api-keys create --token-pass'), fileNow() === before], [true, true]);
const added = await run('add', 'vercel-token-pass', 'studia', join(CFG, 'scoped.key'));
t('AC1 a scoped key is added, printing its credit', [added.code, added.out.split('\n').at(-1)],
  [0, '#3 vercel-token-pass studia: added, reading its key from ~/.config/desk/scoped.key; $145.20 left of $150.00, resets 2027-01-17']);
const list = await run('list');
t('AC1 the list gives it with its remaining credit and reset date', list.out.includes('Each Vercel Token Pass subscription reads its key from its Folder; desk never shows it.\n  #3 studia: ~/.config/desk/scoped.key · $145.20 left of $150.00, resets 2027-01-17'), true);
// #1 is the Claude default and #2 the Codex default desk adds for a file that lists no Codex login.
const json = JSON.parse((await run('list', '--json')).out).subscriptions.find((s) => s.n === 3);
t('AC1 and its JSON row its credit', [json.kind, json.credit], ['vercel-token-pass', { remaining_usd: 145.2, granted_usd: 150, resets_at: '2027-01-17T00:00:00.000Z', why: null }]);
await run('add', 'vercel-token-pass', 'later', join(CFG, 'unread.key'));
t('AC6 a subscription whose remaining Vercel cannot read lists as unknown, not $0', (await run('list')).out.includes('#4 later: ~/.config/desk/unread.key · credit unknown (Vercel cannot read the balance now), resets 2027-01-17'), true);
const models = await run('models', '3');
t('AC7 its models are Token Pass\'s featured ones', models.out.split('\n').map((l) => l.split(/\s+/)[0]),
  ['vercel-token-pass/zai/glm-5.3', 'vercel-token-pass/zai/glm-5.3-flash', 'vercel-token-pass/moonshotai/kimi-k3', 'vercel-token-pass/moonshotai/kimi-k3.1-pro']);
const set = await run('model', '3', 'moonshotai/kimi-k3.1-pro');
t('AC7 one can be set', [set.code, set.out.split('\n').at(-1), JSON.parse((await run('list', '--json')).out).subscriptions.find((s) => s.n === 3).model],
  [0, '#3 vercel-token-pass studia: codes with vercel-token-pass/moonshotai/kimi-k3.1-pro', 'vercel-token-pass/moonshotai/kimi-k3.1-pro']);
const snapModel = fileNow();
const other = await run('model', '3', 'anthropic/claude-haiku-4.5');
t('a model that is not one of them is refused', [other.code !== 0, other.err.includes('is not one of #3 vercel-token-pass studia\'s models'), fileNow() === snapModel], [true, true, true]);
t('AC7 the current one is marked', (await run('models', '3')).out.includes('vercel-token-pass/moonshotai/kimi-k3.1-pro  not benched  (#3 vercel-token-pass studia codes with it)'), true);
server.close();

// DS-1767: the start gate reads the credit, and only a credit-used-up 403 is a limit.
const GU = await import(join(BIN, 'go-usage.mjs'));
const P = await import(join(BIN, 'endpoint-proxy.mjs'));
const read = (answer) => async () => ({ state: 'accepted', credit: TP.parseCredits(FX[answer]).credit, at: NOW });
const RESET = Date.parse('2027-01-17T00:00:00.000Z') / 1000;
const zero = await TP.tokenPassGate({}, { check: read('exhausted') });
t('DS-1767 AC2 $0 of credit is a limit naming the reset date', zero,
  { why: 'at its credit limit (Vercel Token Pass has $0.00 of credit left, under the $5.00 reserve, until it resets 2027-01-17)', kind: 'limit', resetsAt: RESET });
const low = await TP.tokenPassGate({}, { check: read('low') });
t('DS-1767 AC3 under $5 is a limit naming the amount left', [low.kind, low.why.includes('$3.20 of credit left'), low.resetsAt], ['limit', true, RESET]);
t('DS-1767 AC1 credit left starts work', await TP.tokenPassGate({}, { check: read('active') }), { why: null, kind: null, resetsAt: null });
t('DS-1767 a balance Vercel cannot read is held as at its limit', (await TP.tokenPassGate({}, { check: read('remaining_null') })).why,
  'unreadable, so held as at its limit (the Vercel Token Pass credit is unknown: Vercel cannot read the balance now)');
t('DS-1767 a refused key is a key failure, not a limit', await TP.tokenPassGate({}, { check: async () => ({ state: 'refused', why: 'Vercel answered 401: the key is not valid' }) }),
  { why: 'key refused (Vercel answered 401: the key is not valid)', kind: 'key', resetsAt: null });
const tpRow = { tool: 'vercel-token-pass', name: 'studia', dir: join(CFG, 'scoped.key'), model: 'vercel-token-pass/zai/glm-5.3', n: 3 };
const gate = await GU.goStartGate(tpRow, { subs: [tpRow], checkTokenPass: read('exhausted'), check: () => { throw new Error('a Token Pass key went to OpenCode'); } });
t('DS-1767 AC2 the pass\'s start gate holds a Token Pass subscription on its credit', [gate.kind, gate.resetsAt, gate.sub.n], ['limit', RESET, 3]);
const used = FX.credit_used_up, probe = FX.scoped_probe;
t('DS-1767 AC4 the credit-used-up 403 is Token Pass\'s credit used up', TP.creditUsedUp(used.status, used.body), true);
t('DS-1767 AC6 a 403 for a model Token Pass does not serve is not', TP.creditUsedUp(probe.status, probe.body), false);
t('DS-1767 AC6 nor is another status with the same message', TP.creditUsedUp(429, used.body), false);
t('DS-1767 AC4 the proxy records the credit-used-up 403 as such', P.responseValue(403, JSON.stringify(used.body), 'application/json'), { error: 403, credit: true });
t('DS-1767 AC6 and any other 403 as an error alone', [P.responseValue(403, JSON.stringify(probe.body), 'application/json'), P.responseValue(403, '<html>blocked</html>', 'text/html')], [{ error: 403 }, { error: 403 }]);

console.log(fails ? `${fails} FAIL` : 'all checks passed');
process.exit(fails ? 1 : 0);
