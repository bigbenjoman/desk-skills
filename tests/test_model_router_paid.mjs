// suite: model router paid sandbox attempts (approval, account and exposure gates, the gating proxy, containment probes, the trial ledger)
// layer: L2
// budget: 45 DS-1418 (37 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
// covers: desk/bin/model-router-paid.mjs desk/bin/trial-proxy.mjs desk/bin/trial-probe.mjs
// Synthetic provider, worker and scoring fixtures only: a local provider process that answers each
// request as its body's metadata says and logs what reached it, a worker that sends the requests its
// step names through the gate, and containment adapters made for the test. A fixture adapter refuses
// file and socket operations to node processes through a preload; it stands in for an adapter so the
// gates can be exercised, and is not one. No real provider, key or account is touched.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'desk', 'bin');
const dir = scratch('mrp-');
const usage = join(dir, 'usage');
mkdirSync(usage, { recursive: true });
process.env.DESK_USAGE_DIR = usage;

const { prepare } = await import(join(BIN, 'model-router-trial.mjs'));
const { reportTrial } = await import(join(BIN, 'model-router-trial.mjs'));
const P = await import(join(BIN, 'model-router-paid.mjs'));
const { pairedReport, readResults } = await import(join(BIN, 'model-router-report.mjs'));
const { TOOL_PROMPT_TOKENS, exposureOf, grantedBetas, usageOf } = await import(join(BIN, 'trial-proxy.mjs'));
const { sleepSync } = await import(join(BIN, 'dir-lock.mjs'));

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const writeJson = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2)); return p; };
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const lines = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const PROV = 'trialp';
const A = `${PROV}/model-a@claude-code:high`;
const B = `${PROV}/model-b@claude-code:high`;
const REV = 'c'.repeat(40);
const KEY = 'sk-trial-fixture-key-0123456789';

// ---- the provider -------------------------------------------------------------------------------
const providerJs = join(dir, 'provider.mjs');
writeFileSync(providerJs, `import http from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
const [portFile, log] = process.argv.slice(2);
const s = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    appendFileSync(log, JSON.stringify({ method: req.method, url: req.url, auth: req.headers.authorization ?? null, beta: req.headers['anthropic-beta'] ?? null, headers: Object.keys(req.headers).sort(), keys: Object.keys(body).sort() }) + '\\n');
    const how = body.metadata?.user_id ?? 'ok';
    if (how === 'redirect') { res.writeHead(302, { location: 'http://127.0.0.1:' + s.address().port + '/elsewhere' }); res.end(); return; }
    const out = { id: 'msg', type: 'message', role: 'assistant', model: how === 'sub' ? 'model-z' : body.model, content: [{ type: 'text', text: 'done' }] };
    if (how !== 'nousage') out.usage = { input_tokens: 100, output_tokens: 50 };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});
s.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(s.address().port)));
`);
const providerLog = join(dir, 'provider.log');
const portFile = join(dir, 'provider.port');
const provider = spawn(process.execPath, [providerJs, portFile, providerLog], { stdio: 'ignore' });
process.on('exit', () => { try { provider.kill(); } catch { /* gone */ } });
for (let i = 0; i < 200 && !existsSync(portFile); i++) sleepSync(25);
const BASE_URL = `http://127.0.0.1:${readFileSync(portFile, 'utf8').trim()}/api`;
const providerRequests = () => lines(providerLog);
const clearProvider = () => writeFileSync(providerLog, '');

// ---- the worker and the fixture adapters ---------------------------------------------------------
// The worker: each request its step names, through the gate, then the step's writes, then its exit code.
// It writes what it saw (its environment and each answer) into the workspace, so it lands in diff.patch.
const workerJs = join(dir, 'worker.mjs');
writeFileSync(workerJs, `import { writeFileSync } from 'node:fs';
const step = JSON.parse(process.argv[2]);
const seen = { env: process.env, answers: [] };
for (const q of step.requests ?? [{}]) {
  const body = { model: q.model ?? step.model, max_tokens: q.max_tokens ?? 100, messages: [{ role: 'user', content: 'go' }], metadata: { user_id: q.how ?? 'ok' }, ...(q.extra ?? {}) };
  if (q.max_tokens === null) delete body.max_tokens;
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.ANTHROPIC_AUTH_TOKEN, 'x-api-key': 'sk-worker-own-key', 'anthropic-version': '2023-06-01', 'x-worker-secret': 'leak', 'anthropic-beta': 'granted-1,files-api-2025-04-14' };
  const r = await fetch(process.env.ANTHROPIC_BASE_URL + (q.path ?? '/v1/messages'), { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' });
  seen.answers.push({ status: r.status, body: await r.text() });
}
for (const [f, text] of Object.entries(step.write ?? { 'src.txt': 'new\\n' })) writeFileSync(f, text);
writeFileSync('seen.json', JSON.stringify(seen));
process.exit(step.exit ?? 0);
`);
// The fixture containment: inside it, a node process may touch only files under its working folder and
// connect only to the gate's port; anything else is refused with EACCES.
const containJs = join(dir, 'contain.mjs');
writeFileSync(containJs, `import fs from 'node:fs';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
const root = process.cwd();
const deny = (what) => { const e = new Error('contained: ' + what); e.code = 'EACCES'; throw e; };
const ok = (p) => typeof p !== 'string' || resolve(p).startsWith(root + '/') ;
for (const name of ['readFileSync', 'writeFileSync', 'openSync', 'unlinkSync', 'appendFileSync']) {
  const orig = fs[name];
  fs[name] = function (p, ...rest) { if (typeof p === 'number' || ok(String(p))) return orig.call(this, p, ...rest); return deny(name + ' ' + p); };
}
const gate = process.env.ANTHROPIC_BASE_URL ? Number(new URL(process.env.ANTHROPIC_BASE_URL).port) : null;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = typeof args[0] === 'object' && args[0] !== null ? (Array.isArray(args[0]) ? args[0][0] : args[0]) : { port: args[0] };
  if (gate !== null && Number(o.port) === gate) return connect.apply(this, args);
  return deny('connect ' + o.port);
};
syncBuiltinESMExports();
`);
const contained = (argv) => (argv[0] === process.execPath ? [argv[0], '--import', containJs, ...argv.slice(1)] : argv);
const SCRIPT = { steps: {} };
const stepFor = (task, arm) => ({ model: arm.route.split('/')[1].split('@')[0], ...(SCRIPT.steps[`${task.id}.${arm.name}.${arm.attempt}`] ?? {}) });
const ADAPTERS = {
  'fixture-worker': { role: 'worker', wrap: contained, worker: (task, arm) => [process.execPath, workerJs, JSON.stringify(stepFor(task, arm))] },
  'fixture-scorer': { role: 'scorer', wrap: contained },
  'leaky-scorer': { role: 'scorer', wrap: (argv) => argv },
};

// ---- the pilot ----------------------------------------------------------------------------------
const row = (attempt) => ({ attempt, ticket: `RS-${attempt}`, tier: 'M', observation: 'observed', decision_id: `d-${attempt}`, policy_digest: 'p1',
  recommendations: { fallback: A, control: { route: A, reason: 'order' }, jev: { status: 'recommended', route: B, reason: 'rule' } } });
const audit = writeJson(join(dir, 'audit.json'), [row('sh-a'), row('sh-b')]);
const tasks = [];
for (const id of ['case-a', 'case-b']) {
  mkdirSync(join(dir, 'trees', id), { recursive: true });
  writeFileSync(join(dir, 'trees', id, 'src.txt'), 'old\n');
  tasks.push({ id, prompt: `Make src.txt say new (${id}).`, base: 'a'.repeat(40), tree: `trees/${id}`, checks: [{ name: 'says new', run: 'grep -q new src.txt' }] });
}
const tasksFile = writeJson(join(dir, 'tasks.json'), { tasks });
const thresholds = { min_pairs: 1, cost_coverage_min: 0.5, acceptance_min_diff: null, rework_max_diff: null, elapsed_max_diff_ms: null, cost_max_diff_usd: null };
const SPEC = { seed: 3, rubric: 'bench-rubric', shared_cost: 'split', thresholds, tuning_fraction: 0,
  limits: { attempt_usd: 0.01, total_usd: 1, timeout_s: 30, retries: 1 }, cases: [{ attempt: 'sh-a', task: 'case-a' }, { attempt: 'sh-b', task: 'case-b' }] };

const keyFile = join(dir, 'keys', 'trial.key');
mkdirSync(dirname(keyFile), { recursive: true });
writeFileSync(keyFile, `${KEY}\n`);
chmodSync(keyFile, 0o600);
const live = writeJson(join(usage, 'bench-providers.json'), { providers: { 'opencode-go': { base_url: 'https://opencode.ai/inference/go/anthropic', key_file: join(dir, 'keys', 'live.key') } } });
writeFileSync(join(dir, 'keys', 'live.key'), 'sk-live-worker-key\n');
chmodSync(join(dir, 'keys', 'live.key'), 0o600);
// Live qualification state and the bench's quota ledger, to compare byte for byte afterwards.
const resultsLedger = join(usage, 'bench-results.jsonl');
writeFileSync(resultsLedger, `${JSON.stringify({ at: '2026-12-01T00:00:00Z', arms: [] })}\n`);
const quotaLedger = join(usage, 'bench-quota.jsonl');
writeFileSync(quotaLedger, `${JSON.stringify({ id: 'live-run', account: 'claude:default' })}\n`);
const before = [readFileSync(resultsLedger), readFileSync(quotaLedger)];

let n = 0;
const PRICES = { 'model-a': { input_per_mtok: 1, output_per_mtok: 5 }, 'model-b': { input_per_mtok: 1, output_per_mtok: 5 } };
const approvalFor = (plan, over = {}) => ({
  v: 1, plan_digest: plan.digest, repo_revision: REV, approved_by: 'Ben', approved_at: '2026-12-04T00:00:00Z', revoked_at: null,
  routes: [A, B], providers: { [PROV]: { base_url: BASE_URL, betas: ['granted-1'], prices: PRICES } },
  accounts: { [PROV]: { key_file: keyFile, hard_cap_usd: 5, cap_verified: true, overage: false, shared_with_live: false } },
  adapters: { worker: 'fixture-worker', scorer: 'fixture-scorer' }, ...over,
});
// A fresh pilot, its plan frozen and, unless `approval` is false, approved as `approval(plan)` returns.
function pilot({ spec = SPEC, approval = (plan) => approvalFor(plan) } = {}) {
  const out = join(dir, `pilot-${++n}`);
  const { plan } = prepare({ spec: writeJson(join(dir, `spec-${n}.json`), spec), tasks: tasksFile, out, audit });
  if (approval) writeJson(P.approvalPath(out), approval(plan));
  return { out, plan };
}
const run = (out, opts = {}) => P.runPaid({ out }, { adapters: ADAPTERS, revision: REV, live, shared: usage, ...opts });
const ledger = (out) => lines(P.ledgerFile(out));
const refusalsOf = (out) => ledger(out).filter((r) => r.kind === 'refusal').map((r) => r.refusal);
// Every refusal line comes before any request line, and the provider saw nothing.
const refusedFirst = (out) => { const l = ledger(out); const i = l.findIndex((r) => r.kind === 'refusal'); const j = l.findIndex((r) => r.kind === 'request'); return i >= 0 && (j < 0 || i < j); };

// ---- AC1: refusals before any inference request -------------------------------------------------
for (const [name, approval, want] of [
  ['missing approval', false, 'approval_missing'],
  ['revoked approval', (plan) => approvalFor(plan, { revoked_at: '2026-12-04T01:00:00Z' }), 'approval_revoked'],
  ['approval for another plan', (plan) => approvalFor(plan, { plan_digest: 'f'.repeat(64) }), 'approval_mismatch'],
  ['approval for another desk revision', (plan) => approvalFor(plan, { repo_revision: 'd'.repeat(40) }), 'approval_mismatch'],
  ['account shared with live workers (declared)', (plan) => approvalFor(plan, { accounts: { [PROV]: { ...approvalFor(plan).accounts[PROV], shared_with_live: true } } }), 'account_shared'],
  ['account whose key is a live worker\'s', (plan) => approvalFor(plan, { accounts: { [PROV]: { ...approvalFor(plan).accounts[PROV], key_file: join(dir, 'keys', 'live.key') } } }), 'account_shared'],
  ['unverified hard cap', (plan) => approvalFor(plan, { accounts: { [PROV]: { ...approvalFor(plan).accounts[PROV], cap_verified: false } } }), 'cap_unverified'],
  ['overage enabled', (plan) => approvalFor(plan, { accounts: { [PROV]: { ...approvalFor(plan).accounts[PROV], overage: true } } }), 'overage_enabled'],
  ['insufficient headroom', (plan) => approvalFor(plan, { accounts: { [PROV]: { ...approvalFor(plan).accounts[PROV], hard_cap_usd: 0.005 } } }), 'insufficient_headroom'],
  ['undeclared account', (plan) => approvalFor(plan, { accounts: {} }), 'account_undeclared'],
  ['account declared twice under two names', (plan) => approvalFor(plan, { accounts: { [PROV]: approvalFor(plan).accounts[PROV], other: approvalFor(plan).accounts[PROV] } }), 'account_shared'],
  ['route without request bounds (no price)', (plan) => approvalFor(plan, { providers: { [PROV]: { base_url: BASE_URL, prices: { 'model-a': PRICES['model-a'] } } } }), 'route_unbounded'],
  ['route not granted', (plan) => approvalFor(plan, { routes: [A] }), 'route_not_granted'],
  ['unsupported adapter', (plan) => approvalFor(plan, { adapters: { worker: 'no-such', scorer: 'fixture-scorer' } }), 'adapter_unsupported'],
]) {
  clearProvider();
  const { out } = pilot({ approval });
  const r = run(out);
  t(`AC1 ${name}: a typed refusal is recorded before any request, and nothing reaches the provider`,
    [r.records.length, refusalsOf(out), refusedFirst(out), providerRequests().length], [0, [want], true, 0]);
  if (refusalsOf(out)[0] !== want) console.log(`     why: ${ledger(out).filter((x) => x.kind === 'refusal').map((x) => x.why).join('; ')}`);
}
{
  // DS-1452: an OpenCode Go route runs only on a model this repo's config §3 opencode-go row names,
  // whatever the approval grants. Both arms are on Go here; the plan and approval are otherwise whole.
  const { parseConfigFile } = await import(join(BIN, 'desk-env.mjs'));
  const configOf = (name, cell, kind = 'opencode-go') => {
    const f = join(dir, `go-${name}.md`);
    writeFileSync(f, cell == null ? '# no §3\n' : `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`${kind}\` | models | \`no\` | ${cell} |\n`);
    return parseConfigFile(f);
  };
  const GA = 'opencode-go/model-a@claude-code:high';
  const GB = 'opencode-go/model-b@claude-code:high';
  const goRow = (attempt) => ({ ...row(attempt), recommendations: { fallback: GA, control: { route: GA, reason: 'order' }, jev: { status: 'recommended', route: GB, reason: 'rule' } } });
  const goAudit = writeJson(join(dir, 'go-audit.json'), [goRow('sh-a'), goRow('sh-b')]);
  const goPilot = (over = {}) => {
    const out = join(dir, `pilot-${++n}`);
    const { plan } = prepare({ spec: writeJson(join(dir, `spec-${n}.json`), SPEC), tasks: tasksFile, out, audit: goAudit });
    const base = approvalFor(plan);
    writeJson(P.approvalPath(out), { ...base, routes: [GA, GB], providers: { 'opencode-go': base.providers[PROV] }, accounts: { 'opencode-go': base.accounts[PROV] }, ...over });
    return out;
  };
  const NONE = 'config §3 opencode-go names no OpenCode Go model, so no repo content may be sent to OpenCode Go';
  const whys = (out) => ledger(out).filter((x) => x.kind === 'refusal').map((x) => x.why);
  for (const [name, config, want, why] of [
    ['the row unset', configOf('unset', null), 'opencode_go_not_granted', NONE],
    ['the row `no`', configOf('no', '`no`'), 'opencode_go_not_granted', NONE],
    ['a row naming another model only', configOf('other', '`other us zero-retention`'), 'opencode_go_not_granted', /does not name model-[ab] \(it names other\)/],
  ]) {
    clearProvider();
    const out = goPilot();
    const r = run(out, { config });
    t(`DS-1452 AC1/AC3 ${name} refuses a paid OpenCode Go attempt before any request, naming the row`,
      [r.records.length, refusalsOf(out), refusedFirst(out), providerRequests().length, typeof why === 'string' ? whys(out)[0] === why : why.test(whys(out)[0] ?? '')], [0, [want], true, 0, true]);
  }
  clearProvider();
  // With both models named, the row lets the attempt on to the next gate (here an unsupported adapter).
  const out = goPilot({ adapters: { worker: 'no-such', scorer: 'fixture-scorer' } });
  run(out, { config: configOf('both', '`model-a eu zero-retention` `model-b us zero-retention`') });
  t('DS-1452 AC2 a row naming both models lets a paid OpenCode Go attempt past its gate', [refusalsOf(out), providerRequests().length], [['adapter_unsupported'], 0]);
  // A Token Pass route is held to its own row in the same way.
  const TP = 'vercel-token-pass', [TA, TB] = ['zai/glm-5.3', 'moonshotai/kimi-k3'].map((m) => `${TP}/${m}@claude-code:high`);
  const tpAudit = writeJson(join(dir, 'tp-audit.json'), ['sh-a', 'sh-b'].map((a) => ({ ...row(a), recommendations: { fallback: TA, control: { route: TA, reason: 'order' }, jev: { status: 'recommended', route: TB, reason: 'rule' } } })));
  for (const [name, config, want] of [['no Token Pass row', configOf('tp-none', '`model-a eu zero-retention`'), 'endpoint_not_granted'], ['a row naming both', configOf('tp-both', '`zai/glm-5.3 us zero-retention` `moonshotai/kimi-k3 us zero-retention`', TP), 'adapter_unsupported']]) {
    clearProvider();
    const at = join(dir, `pilot-${++n}`);
    const { plan } = prepare({ spec: writeJson(join(dir, `spec-${n}.json`), SPEC), tasks: tasksFile, out: at, audit: tpAudit });
    const base = approvalFor(plan), served = base.providers[PROV], price = Object.values(served.prices)[0];
    writeJson(P.approvalPath(at), { ...base, routes: [TA, TB], providers: { [TP]: { ...served, prices: { 'zai/glm-5.3': price, 'moonshotai/kimi-k3': price } } }, accounts: { [TP]: base.accounts[PROV] }, adapters: { worker: 'no-such', scorer: 'fixture-scorer' } });
    run(at, { config });
    t(`${name}: a paid Token Pass attempt stops there, before any request`, [refusalsOf(at), providerRequests().length], [[want], 0]);
  }
}
{
  clearProvider();
  const { out } = pilot();
  const r = run(out, { meter: () => ({ used_usd: 0.4, cap_usd: 5, overage: false }) });
  t('AC1 a meter that has seen spend the trial did not make contradicts the declaration', [refusalsOf(out), r.records.length, providerRequests().length], [['meter_contradicts'], 0, 0]);
  const { out: o2 } = pilot();
  run(o2, { meter: () => ({ used_usd: 0, cap_usd: 50, overage: false }) });
  t('AC1 ... and so does a meter whose cap is not the declared one', refusalsOf(o2), ['meter_contradicts']);
}
t('AC1 a Claude or Codex login is never a trial account', ['claude', 'codex'].map((p) => P.accountKey(p, { key_file: keyFile, hard_cap_usd: 5, cap_verified: true, overage: false, shared_with_live: false }, { live }).refusal?.type),
  ['account_shared', 'account_shared']);
{
  // A retry is gated like a first attempt: the approval changes after case-a's first control attempt fails.
  clearProvider();
  const { out, plan } = pilot();
  const order = (await import(join(BIN, 'bench.mjs'))).armOrder([{ name: 'control' }, { name: 'jev' }], plan.seed, 'case-a').map((a) => a.name);
  SCRIPT.steps = { [`case-a.${order[0]}.1`]: { exit: 1 } };
  let calls = 0;
  // The meter is read as the first attempt's reservation is taken, after its approval check.
  const r = run(out, { meter: () => { if (++calls === 1) writeJson(P.approvalPath(out), approvalFor(plan, { approved_by: 'someone else' })); return null; } });
  t('AC1 a retry after the approval changed is refused before its request', [r.records.map((x) => [x.case, x.arm, x.attempt, x.status]), refusalsOf(out), providerRequests().length],
    [[['case-a', order[0], 1, 'failed']], ['approval_changed'], 1]);
  SCRIPT.steps = {};
}

// ---- AC2: reservations and request bounds -------------------------------------------------------
{
  // Four processes reserve at once against room for two.
  const { out, plan } = pilot({ spec: { ...SPEC, limits: { ...SPEC.limits, total_usd: 0.02 } } });
  const child = join(dir, 'reserve-child.mjs');
  writeFileSync(child, `const P = await import(${JSON.stringify(join(BIN, 'model-router-paid.mjs'))});
const [out, plan, kase, at] = process.argv.slice(2);
while (Date.now() < Number(at)) { /* start together */ }
const r = P.reserve({ out, plan: JSON.parse(plan), provider: ${JSON.stringify(PROV)}, acct: { hard_cap_usd: 5 }, kase, arm: 'control' });
console.log(r.refusal ? r.refusal.type : r.row.attempt_id);
`);
  const race = (cases) => {
    const at = String(Date.now() + 600);
    return Promise.all(cases.map((kase) => new Promise((done) => {
      const p = spawn(process.execPath, [child, out, JSON.stringify(plan), kase, at], { env: process.env });
      let o = '';
      p.stdout.on('data', (d) => { o += d; });
      p.on('close', () => done(o.trim()));
    })));
  };
  const outs = await race(['c1', 'c2', 'c3', 'c4']);
  t('AC2 concurrent attempts each reserve the frozen exposure, and the trial limit admits only what fits', outs.map((o) => (o.endsWith('.build') ? 'reserved' : o)).sort(), ['reserved', 'reserved', 'total_exhausted', 'total_exhausted']);
  t('AC2 ... the ledger holds exactly those reservations', ledger(out).filter((r) => r.kind === 'reserve').map((r) => r.usd), [0.01, 0.01]);
  // Two runs reach the same arm at once: each takes its own attempt and reservation, never one between them.
  const { out: o2, plan: p2 } = pilot();
  const same = await (async () => { const at = String(Date.now() + 600); return Promise.all([1, 2].map(() => new Promise((done) => {
    const p = spawn(process.execPath, [child, o2, JSON.stringify(p2), 'case-a', at], { env: process.env });
    let o = '';
    p.stdout.on('data', (d) => { o += d; });
    p.on('close', () => done(o.trim()));
  }))); })();
  t('AC2 two runs reserving the same arm at once take different attempts', [same.sort(), ledger(o2).filter((r) => r.kind === 'reserve').length], [['case-a.control.1.build', 'case-a.control.2.build'], 2]);
}
{
  clearProvider();
  const { out } = pilot();
  SCRIPT.steps = { 'case-a.control.1': { requests: [{ max_tokens: 100 }, { max_tokens: 100000 }, { max_tokens: null }, { extra: { tools: [{ type: 'web_search_20250305', name: 'web_search' }] } }, { path: '/v1/models' }, { how: 'redirect' }] } };
  run(out);
  SCRIPT.steps = {};
  const gateRefusals = ledger(out).filter((r) => r.kind === 'refusal' && r.attempt_id === 'case-a.control.1.build').map((r) => r.refusal);
  t('AC2 the gate refuses a request whose bound exceeds the attempt budget, one with no bound, a server tool and any other path',
    gateRefusals, ['request_over_budget', 'request_unbounded', 'request_not_granted', 'path_not_granted', 'redirect_refused']);
  const sent = providerRequests().filter((q) => q.keys.includes('metadata'));
  t('AC2 ... only the bounded requests reached the provider (the first, and the redirected one, which was not followed)',
    [sent.length, providerRequests().some((q) => q.url.includes('elsewhere'))], [1 + 1 + 3, false]);
  t('AC3 a redirect is answered 502 and never followed', providerRequests().filter((q) => q.url === '/elsewhere').length, 0);
}
{
  // An unknown charge keeps its reservation, across a restart too.
  clearProvider();
  const { out, plan } = pilot({ spec: { ...SPEC, limits: { ...SPEC.limits, total_usd: 0.04 } } });
  SCRIPT.steps = { 'case-a.control.1': { requests: [{ how: 'nousage' }] }, 'case-a.jev.1': { requests: [{ how: 'nousage' }] } };
  const r1 = run(out);
  SCRIPT.steps = {};
  const s = P.paidStatus(out);
  t('AC2 an attempt whose usage is unknown settles as unknown and keeps its whole reservation',
    [r1.records.find((x) => x.case === 'case-a' && x.arm === 'control').cost.incremental_usd, s.accounts[PROV].unknown >= 2, s.accounts[PROV].reserved_usd >= 0.02], [null, true, true]);
  // A crash: a reservation with no settle, as a process killed mid-attempt leaves it.
  P.append(out, { kind: 'reserve', attempt_id: 'case-z.control.1.build', case: 'case-z', arm: 'control', attempt: 1, account: PROV, usd: 0.01 });
  const committed = P.paidStatus(out).committed_usd;
  const r2 = P.reserve({ out, plan, provider: PROV, acct: { hard_cap_usd: 5 }, kase: 'case-y', arm: 'control' });
  t('AC2 after a restart, unknown and unsettled reservations still count against the trial limit', [committed >= 0.03, r2.refusal?.type], [true, 'total_exhausted']);
  // A crash that tore the ledger's last line: the next line is not glued onto it.
  writeFileSync(P.ledgerFile(out), `${readFileSync(P.ledgerFile(out), 'utf8')}{"kind":"settle","attempt_id":"case-z.cont`);
  P.append(out, { kind: 'reserve', attempt_id: 'case-x.control.1.build', case: 'case-x', arm: 'control', attempt: 1, account: PROV, usd: 0.01 });
  t('AC2 a line after a torn one is still read, so its reservation still counts', P.readLedger(out).some((r) => r.attempt_id === 'case-x.control.1.build'), true);
}
{
  // Bounds a request's bytes cannot give: an image or document, and the provider's own tool prompt.
  const g = { model: 'm', prices: { input_per_mtok: 2, output_per_mtok: 10 } };
  const msg = (block) => Buffer.from(JSON.stringify({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: [block] }] }));
  t('AC2 an image or a base64 document is refused, since it is billed by pixel or page',
    [exposureOf(msg({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBO' } }), g).refusal, exposureOf(msg({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBE' } }), g).refusal, exposureOf(msg({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'hi' } }), g).refusal],
    ['request_not_granted', 'request_not_granted', undefined]);
  const tools = exposureOf(Buffer.from(JSON.stringify({ model: 'm', max_tokens: 1, messages: [], tools: [{ name: 't', input_schema: { type: 'object' } }] })), g);
  t('AC2 a request with tools is bounded with the provider\'s tool prompt too', tools.usd, ((tools.body.length + TOOL_PROMPT_TOKENS) * 2 + 10) / 1e6);
  const go = JSON.parse(readFileSync(join(HERE, 'fixtures', 'opencode-go-responses.json'), 'utf8'));
  t('AC6 where the provider reports an allowance, that is the cost, and none readable is unknown',
    [usageOf(JSON.stringify(go.good), 'application/json', { ...g, allowance: true }).usd, usageOf(JSON.stringify(go.missing), 'application/json', { ...g, allowance: true }).usd, usageOf(JSON.stringify(go.unknownShape), 'application/json', { ...g, allowance: true }).usd],
    [0.3, null, null]);
}

// ---- AC3: only granted inputs, to the fixed origin, from a contained worker and scorer -----------
{
  clearProvider();
  const { out } = pilot();
  const r = run(out);
  const reqs = providerRequests();
  t('AC3 every request went to the fixed endpoint\'s Messages path with the key the gate holds', [reqs.length > 0, reqs.every((q) => q.url === '/api/v1/messages' && q.auth === `Bearer ${KEY}`)], [true, true]);
  t('AC3 only the granted headers and betas go on, and the key only in the slot the token came in', [reqs.some((q) => q.headers.includes('x-worker-secret') || q.headers.includes('x-api-key')), [...new Set(reqs.map((q) => q.beta))]], [false, ['granted-1']]);
  const diff = readFileSync(join(out, 'trial', 'runs', 'case-a.control.a1', 'diff.patch'), 'utf8');
  t('AC3 the worker never had the provider key, only the gate\'s own token', [diff.includes(KEY), /desk-trial-[0-9a-f]{48}/.test(diff)], [false, true]);
  t('AC3 every attempt completed inside the fixture adapters', r.records.map((x) => x.status), ['completed', 'completed', 'completed', 'completed']);
  t('grantedBetas keeps only the approved values', [grantedBetas('a, b,c', ['c', 'a']), grantedBetas('x', ['a']), grantedBetas(undefined, ['a'])], ['a,c', null, null]);
  const g = { model: 'm', prices: { input_per_mtok: 2, output_per_mtok: 10 } };
  const e = exposureOf(Buffer.from(JSON.stringify({ model: 'm', max_tokens: 1000, messages: [], model2: undefined })), g);
  t('the exposure bound counts every body byte as an input token plus max_tokens of output', e.usd, (e.body.length * 2 + 1000 * 10) / 1e6);
  t('content the provider would fetch is refused', exposureOf(Buffer.from(JSON.stringify({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://x' } }] }] })), g).refusal, 'request_not_granted');
  t('a response with server tool use has an unknown cost', usageOf(JSON.stringify({ model: 'm', usage: { input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 1 } } }), 'application/json', g).usd, null);
  t('a streamed response\'s usage is read from its events', usageOf('event: x\ndata: {"type":"message_start","message":{"model":"m","usage":{"input_tokens":10,"output_tokens":1}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":20}}\n', 'text/event-stream', g).usd, (10 * 2 + 20 * 10) / 1e6);
}
{
  clearProvider();
  const { out } = pilot({ approval: (plan) => approvalFor(plan, { adapters: { worker: 'fixture-worker', scorer: 'leaky-scorer' } }) });
  run(out);
  const why = ledger(out).find((r) => r.kind === 'refusal')?.why ?? '';
  t('AC3 a scorer the denied-operation probes get out of is refused before any request', [refusalsOf(out), /could read the provider's key/.test(why), providerRequests().length], [['containment_unverified'], true, 0]);
  t('AC3 ... and the probes left nothing behind in the shared state', readFileSync(resultsLedger).equals(before[0]), true);
}
{
  // The command, on desk's own adapters: claude-code cannot be probed, so a paid run is refused.
  clearProvider();
  const { out, plan } = pilot({ approval: (plan) => approvalFor(plan, { adapters: { worker: 'claude-code', scorer: 'trial-checks' } }) });
  const home = join(dir, 'desk-home');
  writeJson(join(home, 'installed.json'), { commit: REV });
  const r = spawnSync(process.execPath, [join(BIN, 'model-router-paid.mjs'), 'run', '--out', out], { encoding: 'utf8', env: { ...process.env, DESK_HOME: home } });
  t('AC3 on desk\'s own adapters the paid run is refused, containment unverified, with no request', [r.status, /containment_unverified/.test(r.stdout), providerRequests().length], [1, true, 0]);
  t('... the status command lists the refusal', /containment_unverified/.test(spawnSync(process.execPath, [join(BIN, 'model-router-paid.mjs'), 'status', '--out', out], { encoding: 'utf8' }).stdout), true);
  t('... the plan it refused is this one', ledger(out)[0].plan_digest, plan.digest);
}

// ---- AC4: the staged material is hashed and compared before each attempt -------------------------
{
  clearProvider();
  const { out } = pilot();
  writeFileSync(join(out, 'staged', 'case-a', 'src.txt'), 'tampered\n');
  const r = run(out);
  t('AC4 a staged tree changed after the grant is refused before the provider is contacted, for each arm',
    [ledger(out).filter((x) => x.kind === 'refusal').map((x) => [x.attempt_id.split('.').slice(0, 2).join('.'), x.refusal]).sort(), r.records.some((x) => x.case === 'case-a')],
    [[['case-a.control', 'input_mismatch'], ['case-a.jev', 'input_mismatch']], false]);
  t('AC4 ... its reservations are released at zero and nothing reached the provider for it',
    [ledger(out).filter((x) => x.kind === 'settle' && x.refused).map((x) => x.usd), providerRequests().length], [[0, 0], 2]);
}
{
  // A case gone from the staged tasks is refused before anything is reserved for it.
  clearProvider();
  const { out } = pilot();
  writeJson(join(out, 'tasks.json'), { tasks: readJson(join(out, 'tasks.json')).tasks.filter((x) => x.id !== 'case-a') });
  run(out);
  t('AC4 a case missing from the staged tasks is a typed refusal, with nothing reserved or sent', [refusalsOf(out), ledger(out).filter((x) => x.kind === 'reserve').length, providerRequests().length], [['input_mismatch'], 0, 0]);
}

// ---- AC5 and AC6: the evidence, and the shared ledgers untouched ---------------------------------
{
  clearProvider();
  const { out, plan } = pilot();
  SCRIPT.steps = { 'case-a.control.1': { exit: 1 }, 'case-b.jev.1': { requests: [{ how: 'sub' }] } };
  run(out);
  SCRIPT.steps = {};
  const results = readResults(readFileSync(join(out, 'results.jsonl'), 'utf8'));
  const rec = (id) => results.records.find((x) => x.id === id);
  t('AC5 a failed attempt and its retry are both kept', [rec('case-a.control.1.build')?.status, rec('case-a.control.2.build')?.status], ['failed', 'completed']);
  t('AC5 every attempt shows its plan digest, attempt id, observed input digests, routes, cost or unknown, time and outcome',
    results.records.every((x) => x.plan_digest === plan.digest && x.id && x.observed_inputs?.tree === plan.cases.find((c) => c.id === x.case).tree
      && x.observed_inputs.request === plan.cases.find((c) => c.id === x.case).requests[x.arm] && x.requested_route && 'observed_route' in x && x.cost && 'incremental_usd' in x.cost
      && typeof x.at === 'string' && ['completed', 'failed'].includes(x.status)), true);
  t('AC5 a known cost is the usage the provider reported, at the approved prices', rec('case-a.control.2.build').cost.incremental_usd, (100 * 1 + 50 * 5) / 1e6);
  t('AC5 a provider substitution is recorded as the route observed', [rec('case-b.jev.1.build').requested_route, rec('case-b.jev.1.build').observed_route], [B, `${PROV}/model-z@claude-code:high`]);
  const paired = pairedReport(plan, results);
  const counted = (f) => Object.values(paired.counts).reduce((s, k) => s + f(k), 0);
  t('AC5 substitutions stay in assigned-arm counts and are excluded from per-protocol pairs',
    [paired.invalid, counted((k) => k.jev.completed), counted((k) => k.pairs), paired.matched.substituted, paired.matched.cases], [{}, 2, 2, ['case-b'], 1]);
  t('AC5 the ledger holds an attempt, settle and usage line for each of the five attempts', ['attempt', 'settle', 'usage'].map((k) => ledger(out).filter((r) => r.kind === k).length), [5, 5, 5]);
  const runJson = () => readJson(join(out, 'trial', 'run.json')).tasks.map((x) => x.runs.map((r) => [x.task, r.arm, r.status]));
  const firstRun = runJson();
  const written = readFileSync(P.ledgerFile(out), 'utf8');
  const again = run(out);
  t('AC5 a restart of a finished trial runs nothing, appends only its start, and reports each arm as it ended',
    [again.refusals.length, readFileSync(P.ledgerFile(out), 'utf8').startsWith(written), ledger(out).slice(written.trim().split('\n').length).map((r) => r.kind), runJson(), firstRun.flat().every(([, , s]) => s === 'accepted')],
    [0, true, ['start'], firstRun, true]);
  const rep = reportTrial({ out });
  t('AC6 reporting the paid trial leaves the qualification ledger byte-identical', rep.ledger.unchanged, true);
  t('AC6 the shared qualification ledger and the bench quota ledger are unchanged', [readFileSync(resultsLedger).equals(before[0]), readFileSync(quotaLedger).equals(before[1])], [true, true]);
  const s = P.paidStatus(out);
  t('AC6 the provider allowance is accounted against the trial account in the trial ledger', [Object.keys(s.accounts), s.accounts[PROV].known_usd > 0], [[PROV], true]);
}

{
  // A run stopped part way, then resumed: the resumed run's blind sheets are where the report reads them.
  clearProvider();
  const { out } = pilot();
  let calls = 0;
  run(out, { meter: () => (++calls === 3 ? { used_usd: 0, cap_usd: 99, overage: false } : null) });
  const rowsIn = (d) => readFileSync(join(d, 'scores.csv'), 'utf8').trim().split('\n').length - 1;
  const before = rowsIn(join(out, 'trial', 'blind'));
  run(out);
  const kept = readdirSync(join(out, 'trial')).filter((f) => f.startsWith('blind-before-'));
  t('AC5 a resumed run re-exports every arm to trial/blind and keeps the earlier export beside it',
    [before, rowsIn(join(out, 'trial', 'blind')), kept.length, kept.length ? rowsIn(join(out, 'trial', kept[0])) : null], [2, 4, 1, 2]);
}

const raised = [];
for (let i = 1; i <= n; i++) raised.push(...P.readLedger(join(dir, `pilot-${i}`)).filter((r) => r.kind === 'refusal').map((r) => r.refusal));
t('every refusal any ledger holds is one of the typed refusals', [...new Set(raised)].filter((x) => !P.REFUSALS.includes(x)), []);

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
