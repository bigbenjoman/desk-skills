// suite: worker endpoint (a live worker on an endpoint model, through the key proxy and the allowance ledger)
// layer: L2
// covers: desk/bin/worker-endpoint.mjs desk/bin/endpoint-runs.mjs desk/bin/go-usage.mjs
// A stub upstream answers as OpenCode Go does, and a stub claude makes one Messages call through the
// proxy, reporting what it saw. runWorker runs it as spawn-worker.sh does, on scratch providers,
// results, plans and ledger files.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { scratch } from './scratch.mjs';
import { TP_KIND, testRowEnv } from './endpoint-test-row.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const dir = realpathSync(scratch('worker-endpoint-test-'));
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|ANTHROPIC_|CLAUDE_)/.test(k)) delete process.env[k];
// The repo's config §3 opencode-go row names the models these starts run on.
const goConfig = (cell) => `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`opencode-go\` | models | \`no\` | ${cell} |\n`;
const configFile = join(dir, 'config.md');
writeFileSync(configFile, goConfig('`kimi-k3.1-pro eu zero-retention` `other us zero-retention`'));
// DESK_OPENCODE_USAGE_URL: each start reads Go's usage meter, and nothing listens there, so none reaches OpenCode.
Object.assign(process.env, { HOME: join(dir, 'home'), DESK_HOME: join(dir, 'deskhome'), DESK_USAGE_DIR: join(dir, 'usage'), DESK_CONFIG: configFile, DESK_OPENCODE_USAGE_URL: 'http://127.0.0.1:9/' });
mkdirSync(process.env.HOME, { recursive: true });
const fx = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-responses.json', import.meta.url), 'utf8'));
const EP = 'opencode-go/kimi-k3.1-pro';

// The stub upstream: the good fixture (an allowance of 0.3) for every Messages request.
const upstreamScript = join(dir, 'upstream.mjs');
writeFileSync(upstreamScript, `import http from 'node:http';
import fs from 'node:fs';
const [portFile, log, body] = process.argv.slice(2);
http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    fs.appendFileSync(log, JSON.stringify({ url: req.url, auth: req.headers.authorization || null }) + '\\n');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(fs.readFileSync(body, 'utf8'));
  });
}).listen(0, '127.0.0.1', function () { fs.writeFileSync(portFile, String(this.address().port)); });
`);
const goodFile = join(dir, 'good.json');
writeFileSync(goodFile, JSON.stringify(fx.good));
const portFile = join(dir, 'port');
const upstreamLog = join(dir, 'upstream.jsonl');
const upstream = spawn(process.execPath, [upstreamScript, portFile, upstreamLog, goodFile], { stdio: 'ignore' });
for (let i = 0; i < 200 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 25));
const port = readFileSync(portFile, 'utf8').trim();
// A test-only endpoint subscription kind whose table row's endpoint is the stub's, with no
// providers file entry, set before the first desk module reads the table.
testRowEnv(`http://127.0.0.1:${port}/test/anthropic`);
const { addDenies, endpointResumeWhy, endpointStartWhy, keyDenies, ledgerLine, runWorker, waitsForGo, workerEndpoint } = await import('../desk/bin/worker-endpoint.mjs');
const { liveEndpointDirs, runsDir } = await import('../desk/bin/endpoint-runs.mjs');
const { goUse, readLedger, record } = await import('../desk/bin/bench-quota.mjs');

// The stub claude: one Messages call through the proxy, then what it saw into its log, and its session
// into its config folder, as claude keeps one there.
const claude = join(dir, 'claude.mjs');
writeFileSync(claude, `import fs from 'node:fs';
const e = process.env;
fs.mkdirSync(e.CLAUDE_CONFIG_DIR + '/projects', { recursive: true });
fs.appendFileSync(e.CLAUDE_CONFIG_DIR + '/projects/session.jsonl', '{}\\n');
const r = await fetch(e.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer ' + e.ANTHROPIC_AUTH_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ model: e.ANTHROPIC_DEFAULT_OPUS_MODEL }) });
await r.text();
const hold = Number(process.argv[3] || 0);
if (hold) await new Promise((res) => setTimeout(res, hold));
fs.appendFileSync(process.argv[2], JSON.stringify({ status: r.status, base: e.ANTHROPIC_BASE_URL, token: e.ANTHROPIC_AUTH_TOKEN || null, apiKey: e.ANTHROPIC_API_KEY || null,
  oauth: e.CLAUDE_CODE_OAUTH_TOKEN || null, config: e.CLAUDE_CONFIG_DIR || null, model: e.ANTHROPIC_DEFAULT_OPUS_MODEL || null, env: JSON.stringify(e) }) + '\\n');
`);
const claudeLog = join(dir, 'claude.jsonl');
const seen = () => readFileSync(claudeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);

const KEY = ['sk', 'test', 'worker', Math.random().toString(36).slice(2)].join('-');
const keyFile = join(dir, 'keys', 'go.key');
mkdirSync(dirname(keyFile));
writeFileSync(keyFile, `${KEY}\n`);
chmodSync(keyFile, 0o600);
const providers = join(dir, 'providers.json');
writeFileSync(providers, JSON.stringify({ providers: { 'opencode-go': { base_url: `http://127.0.0.1:${port}/inference/go/anthropic`, key_file: 'keys/go.key' } } }));
const plans = join(dir, 'plans.json');
writeFileSync(plans, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
  windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: EP }] }] }));
// A bench row the model passed.
const results = join(dir, 'results.jsonl');
const arm = (a, model, x) => ({ arm: a, model, ran: ['t1', 't2'], accepted: 2, rejected: 0, failed: 0, gbp_per_task: 1, ...x });
writeFileSync(results, `${JSON.stringify({ at: new Date().toISOString(), report: '/bench/report.md', plans, baseline: 'opus', arms: [arm('opus', 'opus', { gbp_per_task: 2 }), arm('go-kimi', EP)] })}\n`);
const ledger = join(dir, 'ledger.jsonl');
const runs = join(dir, 'runs');
const settings = { cap: 50, reserve: 10 };
const opts = { providers, results, ledger, runs, settings };
const start = (o = {}) => runWorker({ ticket: 'DS-9', session: 's1', model: EP, configDir: join(dir, 'endpoint', 'DS-9', 's1'), command: process.execPath, args: [claude, claudeLog], every: 50, ...opts,
  env: { ...process.env, ANTHROPIC_API_KEY: 'a-claude-key', CLAUDE_CODE_OAUTH_TOKEN: 'a-claude-token', CLAUDE_CONFIG_DIR: join(dir, 'a-login') }, ...o });

// AC3: the key file missing or open to others refuses the start, naming why.
t('DS-1200 AC3 a worker may start with the key file in place, the row passed and room left', endpointStartWhy(EP, { providers, results, ledger, settings }), null);
chmodSync(keyFile, 0o644);
t('DS-1200 AC3 a key file open to others refuses the start, naming the fix', endpointStartWhy(EP, { providers, results, ledger, settings }), `the key file ${keyFile} is open to group or others (mode 644): chmod 600 ${keyFile}`);
chmodSync(keyFile, 0o600);
rmSync(keyFile);
t('DS-1200 AC3 a missing key file refuses the start', /^the key file .* does not exist: write the provider's key into it, then chmod 600/.test(endpointStartWhy(EP, { providers, results, ledger, settings })), true);
writeFileSync(keyFile, `${KEY}\n`);
chmodSync(keyFile, 0o600);
t('DS-1200 a model no bench report ran refuses the start, waiting on the bench', endpointStartWhy('opencode-go/other', { providers, results, ledger, settings }), 'waiting on the bench: no bench report has run opencode-go/other');
t('DS-1200 a model that is not an endpoint model is refused', endpointStartWhy('sonnet', { providers, results, ledger, settings }), 'sonnet is not an endpoint model');

// AC1, AC2, AC4, AC5: a start runs through the proxy on the endpoint, on a fresh config folder, its
// spend in the ledger, with neither the key nor a Claude credential in claude's environment.
let probe = null;
const pending = start({ args: [claude, claudeLog, '400'] });
for (let i = 0; i < 100 && !probe?.length; i++) { await new Promise((r) => setTimeout(r, 20)); probe = liveEndpointDirs(runs); }
const code = await pending;
const s = seen();
t('DS-1200 AC1 the start runs and ends with claude\'s code', code, 0);
t('DS-1200 AC1 claude calls the local proxy, which sends the call on to the endpoint with the key', [s.status, /^http:\/\/127\.0\.0\.1:\d+$/.test(s.base), readFileSync(upstreamLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1)],
  [200, true, { url: '/inference/go/anthropic/v1/messages', auth: `Bearer ${KEY}` }]);
t('an @path in its prompt stays text', JSON.parse(s.env).CLAUDE_CODE_DISABLE_FILE_MENTIONS, '1');
t('DS-1200 AC1 on the model after the slash', s.model, 'kimi-k3.1-pro');
t('DS-1200 AC2 its config folder is its own, not the login\'s', s.config, join(dir, 'endpoint', 'DS-9', 's1'));
t('DS-1200 AC2 no Claude credential reaches it', [s.apiKey, s.oauth], [null, null]);
t('DS-1200 AC5 claude holds only the run\'s token, never the key', [s.env.includes(KEY), /^desk-endpoint-/.test(s.token)], [false, true]);
t('DS-1200 the folder is listed as a live endpoint run while claude runs, and not after', [probe, liveEndpointDirs(runs), readdirSync(runs)], [[join(dir, 'endpoint', 'DS-9', 's1')], [], []]);
const mine = readLedger(ledger).filter((e) => e.ticket === 'DS-9');
t('DS-1200 AC4 the start\'s spend is in the bench-quota ledger under the model\'s account, ended', mine.map((e) => [e.account, e.worker, e.session, e.allowance, e.responses, e.limit, !!e.ended]),
  [[`opencode-go:${EP}`, true, 's1', 0.3, 1, 60, true]]);
t('DS-1276 the start\'s ledger line names the key file it spent on, so the spend is that subscription\'s', mine.map((e) => e.keyFile), [keyFile]);
t('DS-1200 AC4 the allowance guard counts it', endpointStartWhy(EP, { providers, results, ledger, settings: { cap: 0.4, reserve: 10 } }),
  `the bench has used 2.5% of OpenCode Go model ${EP}'s 5-hour allowance ($0.30 of $12.00), at its 0.4-point cap; the bench's own use only: Go publishes no meter`);
t('DS-1200 AC4 the key is written nowhere in the ledger', readFileSync(ledger, 'utf8').includes(KEY), false);

// AC2: a first start on a folder that holds anything is refused before claude runs.
const before = readFileSync(claudeLog, 'utf8');
const used = join(dir, 'endpoint', 'DS-9', 's2');
mkdirSync(used, { recursive: true });
writeFileSync(join(used, 'settings.json'), '{}');
t('DS-1200 AC2 a first start on a folder that is not empty is refused', [await start({ session: 's2', configDir: used }), readFileSync(claudeLog, 'utf8') === before], [1, true]);

// AC6: a resume runs in the folder its first start made, holding that session, through the proxy.
t('DS-1200 AC6 a resume runs through the proxy in its session\'s folder, which holds the session', [await start({ resume: true }), seen().config, seen().status, existsSync(join(dir, 'endpoint', 'DS-9', 's1'))],
  [0, join(dir, 'endpoint', 'DS-9', 's1'), 200, true]);
t('DS-1200 AC6 a resume is a ledger line of its own', readLedger(ledger).filter((e) => e.ticket === 'DS-9').length, 2);
t('DS-1200 AC6 a resume whose folder is gone is refused', await start({ resume: true, session: 's9', configDir: join(dir, 'endpoint', 'DS-9', 's9') }), 1);
const s1 = join(dir, 'endpoint', 'DS-9', 's1');
const ran = readFileSync(claudeLog, 'utf8');
t('DS-1200 AC2 a fresh start on a folder holding a session is refused before claude runs', [await start(), readFileSync(claudeLog, 'utf8') === ran], [1, true]);
writeFileSync(join(s1, '.credentials.json'), '{}');
t('DS-1200 AC6 a resume on a folder holding a Claude login is refused before claude runs', [await start({ resume: true }), readFileSync(claudeLog, 'utf8') === ran], [1, true]);
rmSync(join(s1, '.credentials.json'));
t('DS-1200 AC4 a resume is refused once the allowance has no room', [await start({ resume: true, settings: { cap: 0.4, reserve: 10 } }), readFileSync(claudeLog, 'utf8') === ran], [1, true]);

// A response with no allowance counts what the others carried (DS-1495); only one the bench cannot read,
// or a run neither its responses nor the meter can say, makes the line unknown, which holds the model's draws.
t('ledger line: no response yet counts nothing', ledgerLine({ id: 'x' }, []), { id: 'x', allowance: 0, responses: 0 });
t('DS-1495 AC1 ledger line: a response with no allowance counts the rest, with how many carried none', ledgerLine({ id: 'x' }, [0.1, null], { ended: 0 }), { id: 'x', ended: '1970-01-01T00:00:00.000Z', allowance: 0.1, responses: 2, missing: 1 });
t('ledger line: a response the bench cannot read is unknown, with why', ledgerLine({ id: 'x' }, [0.1, 'x'], { ended: 0 }).why, 'response 2 of 2\'s opencode.allowance is "x", a shape the bench cannot read');
// AC4: a worker whose responses carried none, or an upstream error cut short, is read from the meter at its
// end, and the model's next start goes ahead where the windows have room.
const meterLine = (values, after) => ledgerLine({ id: 'w', account: `opencode-go:${EP}`, limit: 60, at: new Date().toISOString(), meter_before: { monthly: 10, resetsAt: 2e9 } }, values, { ended: Date.now(), meter: () => after });
t('DS-1495 AC2 ledger line: only nulls at its end is the meter\'s rise times the limit', [meterLine([null, null], { monthly: 11, resetsAt: 2e9 }).allowance, meterLine([null], { monthly: 11, resetsAt: 2e9 }).method], [0.6, 'meter']);
t('DS-1495 AC2 ledger line: cut short by an upstream error, read from the meter too', meterLine([0.1, { error: 502 }], { monthly: 10, resetsAt: 2e9 }).allowance, 0.1);
t('DS-1495 ledger line: an error retried past counts the numbers, the meter unread', (({ allowance, errors, method }) => [allowance, errors, method])(meterLine([{ error: 529 }, 0.1], { why: 'never read' })), [0.1, 1, undefined]);
t('DS-1495 AC3 ledger line: the meter unreadable leaves it unknown, naming settle', /meter cannot be read after it \(OpenCode answered HTTP 500\): settle it with node bench-quota\.mjs settle w <usd>$/.test(meterLine([null], { why: 'OpenCode answered HTTP 500' }).why ?? ''), true);
const meterLedger = join(dir, 'ledger-meter.jsonl');
record(meterLine([null], { monthly: 11, resetsAt: 2e9 }), meterLedger);
record({ ...meterLine([0.1, null], { why: 'never read' }), id: 'w2' }, meterLedger);
t('DS-1495 AC4 the next start on the model goes ahead where the windows have room', endpointStartWhy(EP, { providers, results, ledger: meterLedger, settings }), null);
t('ledger line: a line still open carries when its spend was read', ledgerLine({ id: 'x' }, [0.1], { seen: 0 }), { id: 'x', seen: '1970-01-01T00:00:00.000Z', allowance: 0.1, responses: 1 });
// AC4: a worker running longer than a window still has its spend counted in it, from when it was read.
const H = 3_600_000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const open = { account: 'a', at: new Date(NOW - 6 * H).toISOString(), allowance: 1 };
t('DS-1200 AC4 an open line started 6 hours ago, read a minute ago, counts in the 5-hour window', [goUse([{ ...open, id: 'o', seen: new Date(NOW - 60_000).toISOString() }], { key: 'a' }, 60, NOW).windows[0].used,
  goUse([{ ...open, id: 'o' }], { key: 'a' }, 60, NOW).windows[0].used], [1, 0]);

// AC5: the key file and its folder are denied to every tool in the worker's settings.
const settingsFile = join(dir, 'worker.settings.json');
writeFileSync(settingsFile, JSON.stringify({ permissions: { allow: ['Read'], deny: ['Bash(git stash:*)'] } }));
addDenies(settingsFile, keyFile);
addDenies(settingsFile, keyFile);
const deny = JSON.parse(readFileSync(settingsFile, 'utf8')).permissions.deny;
t('DS-1200 AC5 the settings deny the key file and its folder to Read and Bash, once each', [deny[0], ...[`Read(/${keyFile})`, `Read(/${dirname(keyFile)}/**)`, `Bash(*${keyFile}*)`].map((r) => deny.filter((d) => d === r).length)], ['Bash(git stash:*)', 1, 1, 1]);
const homeKey = join(process.env.HOME, '.config', 'desk', 'go.key');
t('DS-1200 AC5 a key under $HOME is denied in its ~ and $HOME spellings too, never $HOME itself', [keyDenies(homeKey).includes('Bash(*~/.config/desk/go.key*)'), keyDenies(homeKey).includes('Bash(*$HOME/.config/desk*)'),
  keyDenies(join(process.env.HOME, 'go.key')).some((r) => r === `Read(/${process.env.HOME}/**)`)], [true, true, false]);

// DS-1277: a worker on a repo's OpenCode Go subscription runs on that subscription's own key file and
// model, needs the model's bench result but not a pass, and is held to that subscription's windows.
const KEY2 = ['sk', 'test', 'plus', Math.random().toString(36).slice(2)].join('-');
const keyFile2 = join(dir, 'keys', 'plus.key');
writeFileSync(keyFile2, `${KEY2}\n`);
chmodSync(keyFile2, 0o600);
const subs = [{ tool: 'opencode-go', name: 'plus', dir: keyFile2, folder: keyFile2, n: 6, plan: 'Go Plus', model: EP },
  { tool: 'opencode-go', name: 'bench', dir: keyFile, folder: keyFile, n: 7, plan: null, model: EP }];
// A bench result the model did not pass: it cost more per task than the baseline.
const failed = join(dir, 'results-failed.jsonl');
writeFileSync(failed, `${JSON.stringify({ at: new Date().toISOString(), report: '/bench/report.md', plans, baseline: 'opus', arms: [arm('opus', 'opus', { gbp_per_task: 2 }), arm('go-kimi', EP, { gbp_per_task: 3 })] })}\n`);
const ledger2 = join(dir, 'ledger-ds1277.jsonl');
const live = { state: 'accepted', usage: { monthly: { used: 40, resetsAt: Math.floor(Date.now() / 1000) + 3600, limited: false } } };
const full = { state: 'accepted', usage: { monthly: { ...live.usage.monthly, used: 100, limited: true } } };
const onSub = { providers, results: failed, ledger: ledger2, subs, check: live };
t('DS-1277 AC7 the levers gate refuses a model whose bench result did not pass', /^waiting on the bench: its £ per accepted task/.test(endpointStartWhy(EP, { providers, results: failed, ledger: ledger2, settings })), true);
t('DS-1277 AC7 a worker on the subscription chosen for coding starts on it all the same', endpointStartWhy(EP, { ...onSub, keyFile: keyFile2 }), null);
t('DS-1277 AC7 but a model with no bench result at all is refused', /^the allowance of #6 Go Plus cannot be read: no bench report has run opencode-go\/other/.test(endpointStartWhy('opencode-go/other', { ...onSub, keyFile: keyFile2 }) ?? ''), true);
const upBefore = readFileSync(upstreamLog, 'utf8').trim().split('\n').length;
const code6 = await start({ ...onSub, check: async () => live, keyFile: keyFile2, session: 's6', configDir: join(dir, 'endpoint', 'DS-9', 's6') });
const sent = readFileSync(upstreamLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('DS-1277 AC6 a worker on #6 sends its requests with #6\'s own key', [code6, sent.length - upBefore, sent.at(-1).auth], [0, 1, `Bearer ${KEY2}`]);
t('DS-1277 AC6 and its spend is #6\'s in the ledger, by its key file', readLedger(ledger2).map((e) => [e.account, e.keyFile, e.limit, !!e.ended]), [[`opencode-go:${EP}`, keyFile2, 60, true]]);
t('DS-1277 AC6 the key is written nowhere in the ledger', readFileSync(ledger2, 'utf8').includes(KEY2), false);
// #6's month used up an hour ago: its windows are all at their limits, the month lifting last.
writeFileSync(ledger2, `${JSON.stringify({ id: 'w', account: `opencode-go:${EP}`, keyFile: keyFile2, worker: true, at: new Date(Date.now() - 2 * H).toISOString(), ended: new Date(Date.now() - H).toISOString(), allowance: 60, responses: 9, limit: 60 })}\n`);
t('DS-1277 AC8 a subscription whose monthly allowance is used up refuses the start, naming its reset', /^#6 Go Plus is at its monthly limit until /.test(endpointStartWhy(EP, { ...onSub, keyFile: keyFile2, check: full }) ?? ''), true);
t('a stale ledger cannot override the live usage reading', endpointStartWhy(EP, { ...onSub, keyFile: keyFile2 }), null);
t('DS-1277 AC8 and the worker does not start, a resume included', await start({ ...onSub, keyFile: keyFile2, check: async () => full, session: 's6', configDir: join(dir, 'endpoint', 'DS-9', 's6'), resume: true }), 1);
// Each case below that starts from no kept hold ends the one an earlier case left.
const { goRetryAt, readGoHold, settleGoHold } = await import('../desk/bin/go-usage.mjs');
const allRoom = Object.fromEntries(['five_hour', 'seven_day', 'monthly'].map((k) => [k, { used: 0, resetsAt: 2e9, limited: false }]));
const noHold = () => settleGoHold(subs[0], { state: 'accepted', usage: allRoom, at: Date.now() });
t('DS-1868 AC3 a limit the worker\'s own start check read is kept', readGoHold(subs[0])?.window, 'monthly');
noHold();
const roomCheck = { state: 'accepted', usage: { seven_day: { used: 40, limited: false } } };
t('DS-1855 resumes use OpenCode room over a full ledger', await endpointResumeWhy(EP, { ...onSub, keyFile: keyFile2 }, async () => roomCheck), null);
const fullCheck = { state: 'accepted', usage: { seven_day: { used: 100, limited: true, resetsAt: 2e9 } } };
t('DS-1855 resumes still wait for a real OpenCode limit', /7-day limit/.test(await endpointResumeWhy(EP, { ...onSub, keyFile: keyFile2 }, async () => fullCheck)), true);
let resumeCheck;
await endpointResumeWhy(EP, { ...onSub, keyFile: keyFile2, onCheck: (c) => { resumeCheck = c; } }, async () => fullCheck);
t('DS-1855 the resume hold receives the same check as its guard', resumeCheck === fullCheck, true);
let refusal = '';
const oldError = console.error;
console.error = (s) => { refusal = s; };
try {
  t('DS-1855 a fresh worker check refuses a filled subscription', await start({ ...onSub, keyFile: keyFile2, check: async () => fullCheck }), 1);
} finally { console.error = oldError; }
t('DS-1855 preflight recognises the fresh refusal as a usage limit', /usage_limit_reached/.test(refusal), true);
console.error = (s) => { refusal = s; };
try {
  for (const state of ['missing', 'refused']) {
    await start({ ...onSub, keyFile: keyFile2, check: async () => ({ state, why: 'check failed' }) });
    t(`DS-1855 a ${state} check is not a ledger usage limit`, refusal.includes('check failed') && !refusal.includes('usage_limit_reached'), true);
    t(`DS-1855 a ${state} check's refusal is one the start waits on`, waitsForGo(refusal), true);
  }
  await start({ settings: { cap: 0.4, reserve: 10 } });
  t('DS-1855 a drawn endpoint allowance retains base-model fallback', /usage_limit_reached/.test(refusal), false);
  t('DS-1855 and is not a wait for Go', waitsForGo(refusal), false);
} finally { console.error = oldError; }
// Each start on a config folder of its own: a fresh start is refused in one an earlier start filled.
const onFresh = (session) => start({ ...onSub, keyFile: keyFile2, session, configDir: join(dir, 'endpoint', 'DS-9', session), check: async () => ({ state: 'error', why: 'timeout' }) });
refusal = '';
noHold();
console.error = (s) => { refusal = s; };
try {
  t('DS-1855 a failed usage check still respects a full ledger', await onFresh('s-full-ledger'), 1);
} finally { console.error = oldError; }
t('DS-1855 and that refusal is the ledger\'s usage limit', refusal.includes('usage_limit_reached'), true);
t('DS-1855 which the start waits on too', waitsForGo(refusal), true);
t('DS-1868 AC3 and it is kept as a limit the ledger gave', [readGoHold(subs[0])?.ledger, readGoHold(subs[0])?.tries], [true, 1]);
writeFileSync(ledger2, '');
noHold();
t('DS-1855 a failed usage check with ledger room starts the worker', await onFresh('s-ledger-room'), 0);
// A paused session's subscription need not be the one the repo's start gate reads: its own read keeps the
// limit past the reset while OpenCode cannot be read, asks again at growing waits, and ends it on an answer.
const T0 = Date.parse('2026-12-24T12:00:00Z');
let asked = 0;
const resumeAt = (at, answer) => endpointResumeWhy(EP, { ...onSub, keyFile: keyFile2, now: at }, async () => { asked += 1; return answer; });
const down = { state: 'error', why: 'timeout' };
const usageAt = (at, w) => ({ state: 'accepted', at, usage: { ...allRoom, five_hour: { ...allRoom.five_hour, ...w } } });
await resumeAt(T0, usageAt(T0, { used: 100, limited: true, resetsAt: (T0 + H) / 1000 }));
const past = T0 + 2 * H;
t('DS-1868 AC3 a resume waits past the reset while OpenCode cannot be read, the ledger showing room', /at its 5-hour limit until OpenCode confirms its reset/.test(await resumeAt(past, down) ?? ''), true);
const firstWait = goRetryAt('plus', subs) - past;
t('DS-1868 AC3 its next read is put off, and a resume before then holds with no read', [firstWait > 0, await resumeAt(past + 1, down) != null, asked], [true, true, 2]);
const again = past + firstWait;
await resumeAt(again, down);
t('DS-1868 AC3 a second failed read counts toward a longer wait', [readGoHold(subs[0]).tries, asked], [2, 3]);
const answered = goRetryAt('plus', subs);
t('DS-1868 AC3 OpenCode showing room lets it resume and ends the hold', [await resumeAt(answered, usageAt(answered, {})), readGoHold(subs[0])], [null, null]);
t('DS-1277 AC6 the other subscription\'s windows are its own', endpointStartWhy(EP, { ...onSub, keyFile }), null);
t('DS-1764 AC4 a key file for a provider with no table row is refused, naming the kinds that take one', workerEndpoint('zai/glm-5', { providers, keyFile: keyFile2 }).why ?? null,
  `zai/glm-5 is on zai, which is no endpoint subscription's provider, so no subscription's key is sent to it: only ${(await import('../desk/bin/endpoint-subscriptions.mjs')).ENDPOINT_KINDS.join(', ')} models take one`);
const badProviders = join(dir, 'bad-providers.json');
writeFileSync(badProviders, '{ not json');
t('DS-1764 AC1 a providers file that is there but unreadable still refuses a Go start, never falling back to the table row', /^cannot read the providers file /.test(workerEndpoint(EP, { providers: badProviders, keyFile: keyFile2 }).why ?? ''), true);

// DS-1452: the repo's config §3 opencode-go row decides which OpenCode Go models a start may send its
// content to, a worker's, a review's (codex-exec.mjs runs it as `run`) and spawn-worker.sh's `deny`.
const { parseConfigFile } = await import('../desk/bin/desk-env.mjs');
const configOf = (name, cell) => { const f = join(dir, `${name}.md`); writeFileSync(f, cell == null ? '# no §3\n' : goConfig(cell)); return parseConfigFile(f); };
const unsetRow = configOf('unset', null);
const noRow = configOf('no', '`no`');
const otherOnly = configOf('other-only', '`other us zero-retention`');
const NONE_NAMED = 'config §3 opencode-go names no OpenCode Go model, so no repo content may be sent to OpenCode Go';
t('DS-1452 AC1 the row unset refuses a worker start, naming the row', endpointStartWhy(EP, { ...opts, settings, config: unsetRow }), NONE_NAMED);
t('DS-1452 AC1 the row `no` refuses it too', endpointStartWhy(EP, { ...opts, settings, config: noRow }), NONE_NAMED);
t('DS-1452 AC1 with no repo config at all, it is refused', /^config §3 opencode-go \(no config at .*\) names no OpenCode Go model/.test(endpointStartWhy(EP, { ...opts, settings, config: parseConfigFile(join(dir, 'missing.md')) }) ?? ''), true);
t('DS-1452 AC1 the row does not refuse a model on another provider', endpointStartWhy('zai/glm-5', { ...opts, settings, config: noRow }) === NONE_NAMED, false);
t('DS-1452 AC2 a model the row names, in eu and zero-retention, starts', endpointStartWhy(EP, { ...opts, settings, config: configOf('kimi', '`kimi-k3.1-pro eu zero-retention`') }), null);
t('DS-1452 AC3 a model the row does not name is refused, naming the model and the row', endpointStartWhy(EP, { ...opts, settings, config: otherOnly }),
  'config §3 opencode-go does not name kimi-k3.1-pro (it names other), so no repo content may be sent to it');
t('DS-1452 AC4 a span the row refuses refuses the start, naming the span', /^config §3 opencode-go span `kimi-k3.1-pro asia zero-retention` has region `asia`/.test(endpointStartWhy(EP, { ...opts, settings, config: configOf('asia', '`kimi-k3.1-pro asia zero-retention`') }) ?? ''), true);
const ledgerAt = readFileSync(ledger, 'utf8');
const ranAt = readFileSync(claudeLog, 'utf8');
t('DS-1452 AC1 a worker start under an unset row is refused before claude runs or a ledger line is written',
  [await start({ session: 's7', configDir: join(dir, 'endpoint', 'DS-9', 's7'), config: unsetRow }), readFileSync(claudeLog, 'utf8') === ranAt, readFileSync(ledger, 'utf8') === ledgerAt], [1, true, true]);
t('DS-1452 AC3 a worker start on a model the row does not name is refused the same way',
  [await start({ session: 's8', configDir: join(dir, 'endpoint', 'DS-9', 's8'), config: otherOnly }), readFileSync(claudeLog, 'utf8') === ranAt, readFileSync(ledger, 'utf8') === ledgerAt], [1, true, true]);
const { spawnSync } = await import('node:child_process');
const denyRun = (cfg) => spawnSync(process.execPath, [new URL('../desk/bin/worker-endpoint.mjs', import.meta.url).pathname, 'deny', settingsFile, EP], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: join(dir, `${cfg}.md`) } });
const denied = denyRun('other-only');
const { startRefusal } = await import('../desk/bin/worker-policy.mjs');
t('DS-1452 AC3 spawn-worker.sh\'s deny refuses before launch, naming the model and the row, marked so the pass reads it as a refusal', [denied.status, startRefusal(denied.stderr)],
  [1, `worker-endpoint: ${EP}: config §3 opencode-go does not name kimi-k3.1-pro (it names other), so no repo content may be sent to it`]);

// A worker on a subscription of any kind in the endpoint subscription table runs on that kind's
// endpoint (the table row's, as the providers file has no entry for it) with that subscription's key,
// under the §3 row named by the kind.
const TP = `${TP_KIND}/glm-5.3`;
const KEY3 = ['sk', 'test', 'tp', Math.random().toString(36).slice(2)].join('-');
const keyFile3 = join(dir, 'keys', 'tp.key');
writeFileSync(keyFile3, `${KEY3}\n`);
chmodSync(keyFile3, 0o600);
const GO_ROW = '| `opencode-go` | models | `no` | `kimi-k3.1-pro eu zero-retention` |\n';
const rowsConfig = (name, rows) => { const f = join(dir, `${name}.md`); writeFileSync(f, `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n${rows}`); return parseConfigFile(f); };
const tpAllowed = rowsConfig('tp-allowed', `${GO_ROW}| \`${TP_KIND}\` | models | \`no\` | \`glm-5.3 eu zero-retention\` |\n`);
const tpMissing = rowsConfig('tp-missing', GO_ROW);
const ledger3 = join(dir, 'ledger-ds1764.jsonl');
const onTp = { providers, ledger: ledger3, subs: [...subs, { tool: TP_KIND, name: 'tp', dir: keyFile3, folder: keyFile3, n: 8, plan: null, model: TP }], keyFile: keyFile3 };
t('DS-1764 AC2 a start on the fixture provider\'s subscription, its row naming the model, may go ahead', endpointStartWhy(TP, { ...onTp, config: tpAllowed }), null);
const upAt = readFileSync(upstreamLog, 'utf8').trim().split('\n').length;
const askedOpenCode = [];
const askOpenCode = async (s) => { askedOpenCode.push(s.name); return { state: 'refused', why: 'not a Go key' }; };
const code10 = await start({ ...onTp, model: TP, session: 's10', configDir: join(dir, 'endpoint', 'DS-9', 's10'), config: tpAllowed, check: askOpenCode });
t('another kind\'s key is never checked with OpenCode, at a start or a resume', [await endpointResumeWhy(TP, { ...onTp, config: tpAllowed }, askOpenCode), askedOpenCode], [null, []]);
const sentTp = readFileSync(upstreamLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('DS-1764 AC2 claude runs through the proxy against the table row\'s base URL with that subscription\'s key', [code10, sentTp.length - upAt, sentTp.at(-1)],
  [0, 1, { url: '/test/anthropic/v1/messages', auth: `Bearer ${KEY3}` }]);
t('DS-1764 AC2 on the model after the kind, with no Claude credential and never the key', [seen().model, seen().apiKey, seen().oauth, seen().env.includes(KEY3)], ['glm-5.3', null, null, false]);
const tpLine = readLedger(ledger3);
t('DS-1764 AC2 its spend is recorded under the kind\'s account and key file, with no limit desk reads', tpLine.map((e) => [e.account, e.keyFile, e.limit, !!e.ended]), [[`${TP_KIND}:${TP}`, keyFile3, null, true]]);
t('DS-1764 AC2 and its key never goes to OpenCode\'s usage meter', tpLine[0]?.meter_before, { why: 'Test Provider has no usage meter desk reads' });
t('DS-1764 AC3 a repo whose config has no row for the provider refuses the start, naming the row to add',
  /^config §3 has no test-provider row, so no repo content may be sent to Test Provider: add one, `\| `test-provider` \| .* \| `<model> <eu\|us> zero-retention` \|`, naming glm-5\.3$/.test(endpointStartWhy(TP, { ...onTp, config: tpMissing }) ?? ''), true);
const ranTp = readFileSync(claudeLog, 'utf8');
t('DS-1764 AC3 and the worker does not start, before claude runs',
  [await start({ ...onTp, model: TP, session: 's11', configDir: join(dir, 'endpoint', 'DS-9', 's11'), config: tpMissing }), readFileSync(claudeLog, 'utf8') === ranTp], [1, true]);
t('DS-1764 a Go subscription\'s key is never sent with the fixture provider\'s model', endpointStartWhy(TP, { ...onTp, keyFile: keyFile2, config: tpAllowed }),
  `${TP} is not an OpenCode Go model, so #6 Go Plus's key is not sent to ${TP_KIND}`);

// DS-1932: a Token Pass resume asks for the key's scope and its credit, as the pass's start gate does.
{
  const VTP = 'vercel-token-pass/zai/glm-5.3';
  const sub = { tool: 'vercel-token-pass', name: 'vtp', dir: keyFile3, folder: keyFile3, n: 9, plan: null, model: VTP };
  const config = rowsConfig('vtp', '| `vercel-token-pass` | models | `no` | `zai/glm-5.3 us zero-retention` |\n');
  const asked = [], told = [];
  const why = async (answer, over = {}) => endpointResumeWhy(VTP, { providers, ledger: ledger3, subs: [sub], keyFile: keyFile3, config, onCheck: (c) => told.push(c.state), ...over }, askOpenCode,
    async (s, o) => { asked.push(o?.scope); return answer; });
  const room = { state: 'accepted', credit: { remaining: 40, granted: 150, resetsAt: null } };
  t('DS-1932 AC3 with a scoped key and credit it may resume', [await why(room), asked, told], [null, [true], []]);
  t('DS-1932 AC6 a key not scoped to Token Pass is refused', [await why({ state: 'refused', why: 'only a Token Pass-scoped key is accepted' }), told], ['#9 Token Pass has key refused (only a Token Pass-scoped key is accepted)', ['refused']]);
  t('DS-1932 with its credit used up it waits', [/^#9 Token Pass is at its credit limit/.test(await why({ ...room, credit: { ...room.credit, remaining: 0 } })), told], [true, ['refused', 'limit']]);
  t('DS-1932 a model config §3 does not name is refused before its key is sent', [/^config §3/.test(await why(room, { config: tpMissing })), asked.length], [true, 3]);
  // Refused since the pass checked it: the start itself refuses it, before claude runs, in words the pass
  // waits on, or parks a later session on where its preflight met it.
  const ran = readFileSync(claudeLog, 'utf8');
  console.error = (s) => { refusal = s; };
  let code;
  try {
    code = await start({ providers, ledger: ledger3, subs: [sub], keyFile: keyFile3, model: VTP, session: 's12', configDir: join(dir, 'endpoint', 'DS-9', 's12'), config, check: askOpenCode,
      tokenPass: async () => ({ state: 'refused', why: 'Vercel answered 401: the key is not valid' }) });
  } finally { console.error = oldError; }
  t('DS-1932 AC9 a key Vercel refuses at the start is refused before claude runs', [code, refusal, readFileSync(claudeLog, 'utf8') === ran],
    [1, `worker-endpoint: refusing to start DS-9 on ${VTP}: key_unusable: #9 Token Pass: Vercel answered 401: the key is not valid`, true]);
  const keyRefusal = refusal;
  const reset = Math.floor(Date.now() / 1000) + 30 * 86400;
  console.error = (s) => { refusal = s; };
  try {
    code = await start({ providers, ledger: ledger3, subs: [sub], keyFile: keyFile3, model: VTP, session: 's13', configDir: join(dir, 'endpoint', 'DS-9', 's13'), config, check: askOpenCode,
      tokenPass: async () => ({ state: 'accepted', credit: { remaining: 0, granted: 150, resetsAt: reset } }) });
  } finally { console.error = oldError; }
  t('DS-1956 AC5 credit used up since the pass read it refuses the start before claude runs, in the words the pass waits on',
    [code, refusal.startsWith(`worker-endpoint: refusing to start DS-9 on ${VTP}: usage_limit_reached: #9 Token Pass is at its credit limit (`), refusal.includes(`until it resets ${new Date(reset * 1000).toISOString().slice(0, 10)}`), waitsForGo(refusal), readFileSync(claudeLog, 'utf8') === ran], [1, true, true, true, true]);
  console.error = (s) => { refusal = s; };
  try {
    code = await start({ providers, ledger: ledger3, subs: [sub], keyFile: keyFile3, model: VTP, session: 's14', configDir: join(dir, 'endpoint', 'DS-9', 's14'), config, check: askOpenCode,
      tokenPass: async () => ({ state: 'error', why: 'Vercel answered HTTP 500 to the credits read' }) });
  } finally { console.error = oldError; }
  t('DS-1959 AC6 a key check that gives an error refuses the start before claude runs, in the words the pass waits on',
    [code, refusal, waitsForGo(refusal), readFileSync(claudeLog, 'utf8') === ran], [1, `worker-endpoint: refusing to start DS-9 on ${VTP}: usage_limit_reached: #9 Token Pass could not be checked (Vercel answered HTTP 500 to the credits read)`, true, true]);
  const { creditSpentWhy } = await import('../desk/bin/token-pass-usage.mjs');
  t('DS-1956 credit that cannot be read is not read as used up', [creditSpentWhy({ state: 'error', why: 'x' }), creditSpentWhy({ state: 'accepted', credit: { remaining: null } }), creditSpentWhy(room)], [null, null, null]);
  refusal = keyRefusal;
  t('DS-1932 AC9 which the pass waits on, or parks on at a preflight', [waitsForGo(refusal), startRefusal(`  MODEL  FAIL     (no check answered; the CLI said: ${refusal})`)], [true, refusal]);
}

// A Token Pass run its credit ended writes its limit to its log, which usage-limit.mjs reads as one.
{
  const { runEnding, CREDIT_RECHECK_S } = await import('../desk/bin/worker-endpoint.mjs');
  const { usageLimit, apiRefusal, limitName, creditKind } = await import('../desk/bin/usage-limit.mjs');
  const fx = JSON.parse(readFileSync(new URL('./fixtures/vercel-token-pass-credits.json', import.meta.url), 'utf8'));
  const RESET = Date.parse(fx.exhausted.token_pass.resets_at) / 1000;
  const credit = async () => ({ state: 'accepted', credit: { remaining: 0, granted: 150, resetsAt: RESET } });
  const tp = { kind: 'vercel-token-pass', keyFile: '/k/tp.key', ticket: 'DS-9', check: credit, now: 1_000_000_000_000 };
  const ended = await runEnding([0.01, null, { error: 403, credit: true }], tp);
  t('DS-1767 AC4 a run that ended on the credit-used-up 403 writes its limit with the reset Vercel reads', ended,
    { out: JSON.stringify({ type: 'endpoint_limit', kind: 'vercel-token-pass', limit: 'credit', resetsAt: RESET }) });
  const unread = await runEnding([{ error: 403, credit: true }], { ...tp, check: async () => ({ state: 'error', why: 'Vercel could not be reached: ETIMEDOUT' }) });
  t('DS-1767 with the credit unread it is read again in an hour, not resumed at once', JSON.parse(unread.out).resetsAt, 1_000_000_000 + CREDIT_RECHECK_S);
  const other = await runEnding([{ error: 403 }], tp);
  t('DS-1767 AC6 any other 403 is said as its key or model refused, not a limit', [!!other.err, /not for its credit: its key or the model was refused, which is not a limit$/.test(other.err ?? '')], [true, true]);
  t('DS-1767 a run that did not end on a 403, or on Go, writes nothing',
    [await runEnding([0.01], tp), await runEnding([{ error: 429 }], tp), await runEnding([{ error: 403, credit: true }], { ...tp, kind: 'opencode-go' })], [null, null, null]);
  // The log as a Token Pass worker leaves it: Claude Code's 403 result, then the wrapper's line.
  const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 403, result: `API Error: 403 ${JSON.stringify(fx.credit_used_up.body)}` });
  const log = `${result}\n\n${ended.out}\n`;
  const u = usageLimit(log);
  t('DS-1767 AC4 usage-limit reads the line as the Token Pass credit limit, with its reset', [u.last, u.unrecognised.length], [{ kind: 'limit', type: 'credit:vercel-token-pass', resetsAt: RESET, resumed: false }, 0]);
  t('DS-1767 AC4 named as such', [limitName(u.last.type), creditKind(u.last.type), creditKind('five_hour')], ['the Token Pass credit limit', 'vercel-token-pass', null]);
  t('DS-1767 AC6 a 403 with no such line is no limit', usageLimit(`${result}\n`).last, null);
  t('DS-1767 AC6 but the API\'s refusal of the call', apiRefusal(`${result}\n`)?.status, 403);
  t('DS-1767 a line naming no endpoint kind is unrecognised, never guessed', usageLimit('{"type":"endpoint_limit","kind":"nope","limit":"credit","resetsAt":1}\n').last, { kind: 'unrecognised' });
}

upstream.kill();
rmSync(dir, { recursive: true, force: true });
if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
