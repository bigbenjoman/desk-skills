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
const { addDenies, endpointResumeWhy, endpointStartWhy, keyDenies, ledgerLine, runWorker, waitsForGo, workerEndpoint } = await import('../desk/bin/worker-endpoint.mjs');
const { liveEndpointDirs, runsDir } = await import('../desk/bin/endpoint-runs.mjs');
const { goUse, readLedger, record } = await import('../desk/bin/bench-quota.mjs');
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
t('DS-1277 a Go subscription\'s key is never paired with another provider\'s model', workerEndpoint('zai/glm-5', { providers, keyFile: keyFile2 }).why ?? null,
  'zai/glm-5 is not an OpenCode Go model, so no OpenCode Go subscription\'s key is sent to zai');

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
t('DS-1452 AC3 spawn-worker.sh\'s deny refuses before launch, naming the model and the row', [denied.status, denied.stderr.trim()],
  [1, `worker-endpoint: ${EP}: config §3 opencode-go does not name kimi-k3.1-pro (it names other), so no repo content may be sent to it`]);

upstream.kill();
rmSync(dir, { recursive: true, force: true });
if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
