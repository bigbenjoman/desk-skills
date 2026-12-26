// suite: the vendor fallback chain (DS-1724 PR d): fallbackChain, desk-q-json's fallback_chain and codes_on, and PUT /api/fallback
// layer: L1
// covers: desk/bin/fallback-chain.mjs desk/bin/fallback-state.mjs
// Throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT, machine profile and subscriptions file; nothing reads
// this computer's own settings. The route runs on a free port of 127.0.0.1.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };

const T = scratch('fallback-chain-');
const HOME = join(T, 'home');
const CONFIG = join(T, 'config');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'),
  DESK_SUBSCRIPTIONS: join(CONFIG, 'subscriptions.md'), DESK_PLATFORM: 'darwin', DESK_MEM_AVAIL_GB: '12' });
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.DESK_AUTOPILOT_WORKER;
delete process.env.DESK_AUTOPILOT_STATE;
mkdirSync(HOME, { recursive: true });
mkdirSync(CONFIG, { recursive: true });
const MACHINE0 = '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n';
writeFileSync(process.env.DESK_MACHINE, MACHINE0);

// A Go subscription with a model and a key, and a Codex login signed in.
const keys = join(HOME, 'keys');
mkdirSync(keys, { recursive: true });
writeFileSync(join(keys, 'go7.key'), 'sk-test\n', { mode: 0o600 });
const codexDir = join(HOME, '.codex-logins', 'cx');
mkdirSync(codexDir, { recursive: true });
writeFileSync(join(codexDir, 'auth.json'), '{}');
const SUBS = (goRule, model = 'opencode-go/kimi-k3.1-pro') => writeFileSync(process.env.DESK_SUBSCRIPTIONS,
  `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | cx | ${codexDir} | default |\n${goRule ? `| opencode-go | go7 | ${join(keys, 'go7.key')} | ${goRule} |\n` : ''}`
  + (!goRule ? '' : `\n## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| go7 | - | Go | ${model} |\n`));
SUBS('unused');

const E = await import('../desk/bin/desk-env.mjs');
const L = await import('../desk/bin/logins.mjs');
const { NOT_CHECKED, fallbackChain, newestFallbackState } = await import('../desk/bin/fallback-chain.mjs');
const { writeFallbackState, fallbackStatePath, EMPTY } = await import('../desk/bin/fallback-state.mjs');
const M = await import('../desk/bin/machine.mjs');
// The words the order takes, as a refusal lists them.
const WORDS = ((w) => (w.length > 2 ? `${w.slice(0, -1).join(', ')} and ${w.at(-1)}` : w.join(' and ')))(M.FALLBACK_VENDORS);

const subs = () => E.readSubs(L);
const NOW = Date.parse('2026-12-17T12:00:00Z');
const quiet = { go: () => null, codex: () => undefined, goLimit: () => ({ limit: 1 }) };
// A pass's state written a minute before NOW, skipping nothing.
const fresh = { ...EMPTY, skipped: [], updated_at: new Date(NOW - 60_000).toISOString() };
const on = { on: true, order: ['go', 'codex'], problem: null };
const brief = (c) => c.vendors.map((v) => [v.vendor, v.label, v.usable, v.why]);
const goLive = new Map([[join(keys, 'go7.key'), { state: 'accepted', usage: { seven_day: { used: 40, resetsAt: NOW / 1000 + 3600, limited: false } } }]]);
const liveChain = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, skipped: [{ vendor: 'go', why: 'old 7-day hold' }] }, now: NOW, read: quiet, goChecks: goLive });
t('the live Go meter supersedes an old recorded skip', [liveChain.vendors[0].usable, liveChain.vendors[0].why], [true, null]);

// ---- fallbackChain: each vendor of the order with its subscription and whether it can take work
let c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet });
t('the chain carries the setting', [c.on, c.order, c.problem], [true, ['go', 'codex'], null]);
t('both vendors usable, in the order (Codex not checked yet)', brief(c), [['go', 'OpenCode Go', true, null], ['codex', 'Codex', true, NOT_CHECKED]]);
t('each names the subscription it would use', c.vendors.map((v) => v.subscription?.name), ['go7', 'cx']);
c = fallbackChain({ profile: { on: false, order: ['codex'], problem: null }, subs: subs(), state: fresh, now: NOW, read: quiet });
t('off keeps the order, only its vendors listed', [c.on, c.vendors.map((v) => v.vendor)], [false, ['codex']]);
t('a vendor not in the order still names the subscription it would use', c.unused[0], { vendor: 'go', label: 'OpenCode Go', subscription: { n: c.unused[0]?.subscription?.n ?? null, name: 'go7' } });
t('its subscription is the one fallbackSubscription picks', c.unused[0]?.subscription?.n, L.fallbackSubscription(subs(), 'go')?.n);
// Every other provider row is unused too, each with no subscription on this computer.
const OTHERS = M.FALLBACK_VENDORS.filter((v) => v !== 'go' && v !== 'codex');
t('every other provider row is unused, with no subscription here', c.unused.slice(1).map((u) => [u.vendor, u.label, u.subscription]), OTHERS.map((v) => [v, L.KIND_LABEL[v], null]));
t('with go and codex in the order, only the other providers are unused', fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet }).unused.map((u) => u.vendor), OTHERS);

const until = Math.floor(NOW / 1000) + 3600;
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW,
  read: { ...quiet, go: () => ({ five_hour: { used: 100, resetsAt: until, limited: true } }), codex: () => until } });
t('a vendor at its own limit is unusable, saying until when, in the pass\'s words', brief(c).map(([v, , u, w]) => [v, u, / until 2026-12-17 13:00 UTC$/.test(w)]),
  [['go', false, true], ['codex', false, true]]);
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: { ...quiet, codex: () => Math.floor(NOW / 1000) - 10 } });
t('a Codex limit already lifted holds nothing', c.vendors[1].usable, true);
c = fallbackChain({ profile: on, subs: subs(), state: { ...EMPTY, skipped: [{ vendor: 'go', why: 'OpenCode refused its key' }] }, now: NOW, read: quiet });
t('a vendor the pass skipped carries the pass\'s why', brief(c)[0], ['go', 'OpenCode Go', false, 'OpenCode refused its key']);
const deniedConfig = join(T, 'denied-config.md');
writeFileSync(deniedConfig, '## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| `opencode-go` | models | `no` | `no` |\n');
const parsedDenied = E.parseConfigFile(deniedConfig);
const rowWhy = E.endpointModelWhy('opencode-go', 'opencode-go/kimi-k3.1-pro', parsedDenied);
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet, config: parsedDenied });
t('DS-1819 AC3 a repo-local chain view names the opencode-go row', brief(c)[0], ['go', 'OpenCode Go', false, rowWhy]);
const atLimit = { ...quiet, go: () => ({ five_hour: { used: 100, resetsAt: until, limited: true } }) };
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, skipped: [{ vendor: 'go', why: rowWhy, kind: 'config' }] }, now: NOW, read: atLimit });
t('DS-1819 AC3 a machine-wide chain view shows the pass\'s row skip over its own Go reading', brief(c)[0], ['go', 'OpenCode Go', false, rowWhy]);
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, skipped: [{ vendor: 'go', why: 'OpenCode refused its key' }] }, now: NOW, read: atLimit });
t('a skip the row did not make still gives way to the Go reading', /until 2026-12-17 13:00 UTC$/.test(brief(c)[0][3]), true);

SUBS(null);
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet });
t('with no Go row, Go is unusable: none here', brief(c)[0], ['go', 'OpenCode Go', false, 'no OpenCode Go subscription on this computer']);
SUBS('unused', '-');
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet });
t('a Go row with no model is unusable, in the pass\'s words', [c.vendors[0].usable, /has no model chosen/.test(c.vendors[0].why)], [false, true]);
SUBS('unused', 'anthropic/claude-x');
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet });
t('a Go row whose model is not an OpenCode Go one is unusable', [c.vendors[0].usable, /not an OpenCode Go model/.test(c.vendors[0].why)], [false, true]);
SUBS('unused');
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: { ...quiet, goLimit: () => ({ why: 'no bench report ran the model' }) } });
t('a Go model whose allowance cannot be read is unusable, as the worker refuses it', /has no readable allowance \(no bench report ran the model\)$/.test(c.vendors[0].why), true);
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: { ...quiet, go: () => ({ why: 'its allowance cannot be read: no plan' }) } });
t('a Go reading that cannot be read is held, as the start gate holds it', [c.vendors[0].usable, /unreadable, so held as at its limit/.test(c.vendors[0].why)], [false, true]);
SUBS('unused');
c = fallbackChain({ profile: on, subs: subs(), state: fresh, now: NOW, read: quiet });
t('a Codex login no recent walk reached: usable from its files, not checked, with the note', [c.vendors[1].usable, c.vendors[1].checked, c.vendors[1].why], [true, false, NOT_CHECKED]);
t('Go is always checked: its gate needs no process', c.vendors[0].checked, true);
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, active: 'codex' }, now: NOW, read: quiet });
t('a recent walk that chose Codex makes it checked', [c.vendors[1].usable, c.vendors[1].checked, c.vendors[1].why], [true, true, null]);
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, active: 'codex', updated_at: new Date(NOW - 60 * 60_000).toISOString() }, now: NOW, read: quiet });
t('one an hour old does not', [c.vendors[1].usable, c.vendors[1].checked, c.vendors[1].why], [true, false, NOT_CHECKED]);
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, skipped: [{ vendor: 'codex', why: '#1 codex cx is signed out' }] }, now: NOW, read: quiet });
t('a Codex login a recent walk skipped is unusable with the pass\'s why, and checked', [c.vendors[1].usable, c.vendors[1].checked, c.vendors[1].why], [false, true, '#1 codex cx is signed out']);
c = fallbackChain({ profile: on, subs: subs(), state: { ...fresh, skipped: [{ vendor: 'codex', why: 'old' }], updated_at: new Date(NOW - 60 * 60_000).toISOString() }, now: NOW, read: quiet });
t('an old skip is not a check: the files decide, not checked', [c.vendors[1].usable, c.vendors[1].checked], [true, false]);
renameSync(join(codexDir, 'auth.json'), join(codexDir, 'auth.json.off'));
c = fallbackChain({ profile: on, subs: subs(), state: { ...EMPTY, skipped: [] }, now: NOW, read: quiet });
t('a Codex login with no auth.json is signed out, not checked', [c.vendors[1].usable, c.vendors[1].checked, /is signed out$/.test(c.vendors[1].why)], [false, false, true]);
renameSync(join(codexDir, 'auth.json.off'), join(codexDir, 'auth.json'));

// ---- newestFallbackState: the newest of the repos' state folders
const sa = join(T, 'state-a'), sb = join(T, 'state-b');
writeFallbackState({ active: 'go', since: '2026-12-17T10:00:00Z' }, fallbackStatePath(sa), new Date('2026-12-17T10:00:00Z'));
writeFallbackState({ active: 'codex', since: '2026-12-17T11:00:00Z' }, fallbackStatePath(sb), new Date('2026-12-17T11:00:00Z'));
t('the newest repo state wins', newestFallbackState([sa, sb, join(T, 'none')]).active, 'codex');
const sc = join(T, 'state-c');
writeFallbackState({ active: null }, fallbackStatePath(sc), new Date('2026-12-17T11:30:00Z'));
t('a newer batch the chain does not apply to does not hide an active one', newestFallbackState([sa, sb, sc]).active, 'codex');
t('with nothing active, the newest still reads', newestFallbackState([sc]).updated_at, '2026-12-17T11:30:00.000Z');
t('no state anywhere reads as empty', newestFallbackState([join(T, 'none')]), { ...EMPTY, skipped: [] });

// ---- desk-q-json: top-level fallback_chain, each repo's codes_on, the old keys kept
const slug = 'acme__alpha';
mkdirSync(join(CONFIG, 'repos', slug), { recursive: true });
writeFileSync(join(CONFIG, 'repos', slug, 'config.md'), '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n');
const queuePath = join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
writeFileSync(queuePath, JSON.stringify({ version: 1, batch: 'alpha', concurrency: 2, tickets: { 'ALPHA-1': { key: 'ALPHA-1', state: 'triaged', lane: 'A' } } }));
const Q = await import('../desk/bin/desk-q-model.mjs');
const home = () => { E.forgetReads?.(); const now = Date.now(); const rs = Q.loadRepos(now); return { rs, h: Q.homeJson(rs, { all: true, now }) }; };
let { rs, h } = home();
t('home carries fallback_chain, off and in the default order while unset', [h.fallback_chain?.on, h.fallback_chain?.order, h.fallback_chain?.vendors.map((v) => v.vendor)], [false, ['go', 'codex'], ['go', 'codex']]);
t('a repo on the Claude default codes on claude', h.repos.map((r) => [r.slug, r.codes_on]), [[slug, 'claude']]);
writeFallbackState({ active: 'go', since: '2026-12-17T10:00:00Z' }, fallbackStatePath(rs[0].stateDir));
({ h } = home());
t('the chain\'s state is the pass\'s, read from the repo\'s state folder', h.fallback_chain.state.active, 'go');
SUBS('default');
({ h } = home());
t('a repo whose coding default is an OpenCode Go row codes on go', h.repos[0].codes_on, 'go');
const cfg = join(CONFIG, 'repos', slug, 'config.md');
writeFileSync(cfg, `${readFileSync(cfg, 'utf8')}| Subscription | \`default\` | \`ben@studia.example\` |\n`);
({ h } = home());
t('a repo whose config pins a Claude account codes on claude, whatever the default', h.repos[0].codes_on, 'claude');
SUBS('unused');
const sj = Q.subscriptionsJson(home().rs, { now: Date.now() });
t('DS-1724 (f) the old keys are gone', [sj, ...sj.repos, ...sj.claude].some((o) => ['fallback', 'on_fallback', 'is_fallback'].some((k) => k in o)), false);

// ---- PUT /api/fallback: 200 with the chain, 400 in the command's words, nothing written on a refusal
const TOKEN = ['tok', 'f1'.repeat(30)].join('');
writeFileSync(join(CONFIG, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
let builds = 0;
const PORT = await freePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const srv = makeServer({ p: PORT, log: () => {}, signin: async () => 0,
  events: { now: () => Date.now(), build: async () => { throw new Error('no model in this suite'); }, onBuild: () => { builds += 1; }, onError: () => {}, roots: () => [] } });
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const auth = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const put = async (body, path = '/api/fallback', method = 'PUT') => { const r = await call(method, path, { headers: auth, body: typeof body === 'string' ? body : JSON.stringify(body) }); let json = null; try { json = JSON.parse(r.text); } catch { /* not JSON */ } return { status: r.status, json }; };
const profile = () => readFileSync(process.env.DESK_MACHINE, 'utf8');
const rowOf = (key) => (new RegExp(`\\| \`${key}\` \\| \`([^\`]*)\``).exec(profile()) ?? [])[1] ?? null;


let r = await put({ order: ['codex', 'go'] });
t('an order alone: 200 with the chain in that order, still off', [r.status, r.json?.fallback_chain?.order, r.json?.fallback_chain?.on], [200, ['codex', 'go'], false]);
t('it wrote the order row only', [rowOf('vendor-fallback-order'), rowOf('vendor-fallback')], ['codex,go', null]);
r = await put({ on: true });
t('on alone turns it on, keeping the order', [r.status, r.json?.fallback_chain?.on, r.json?.fallback_chain?.order], [200, true, ['codex', 'go']]);
r = await put({ on: false, order: [] });
t('both at once: off, with no vendor', [r.status, rowOf('vendor-fallback'), rowOf('vendor-fallback-order'), r.json?.fallback_chain?.vendors], [200, 'off', 'none', []]);
await put({ on: true, order: ['go', 'codex'] });
const held = profile();
for (const [name, body, why] of [
  ['claude in the order', { order: ['claude', 'go'] }, `Claude is always first; list only ${WORDS}; nothing changed`],
  ['a vendor twice', { order: ['go', 'go'] }, 'go is named twice: one subscription per vendor; nothing changed'],
  ['an unknown vendor', { order: ['kimi'] }, `"kimi" is not a vendor desk falls back to: list ${WORDS}, or none; nothing changed`],
]) {
  r = await put(body);
  t(`${name}: 400 in the command's words, nothing written`, [r.status, r.json?.error, profile() === held], [400, { code: 'refused', message: why }, true]);
}
for (const [name, body] of [['on not a boolean', { on: 'yes' }], ['order not a list', { order: 'go' }], ['neither field', {}], ['another field', { on: true, fallback: 'x' }], ['not JSON', '{']]) {
  r = await put(body);
  t(`${name}: 400, nothing written`, [r.status, typeof r.json?.error?.message, profile() === held], [400, 'string', true]);
}
for (const [name, body] of [['two vendors in one entry', { order: ['go,codex'] }], ['a blank entry', { order: [' '] }], ['none as an entry', { order: ['none'] }]]) {
  r = await put(body);
  t(`${name}: 400, nothing written`, [r.status, r.json?.error?.code === 'refused' && /is not a vendor desk falls back to/.test(r.json?.error?.message ?? ''), profile() === held], [400, true, true]);
}
t('the command\'s own text is read whole: ,none is refused', /refused/.test(E.setVendorFallback({ order: ',none' }).refused ?? ''), true);
t('another method is 405', (await put({ on: true }, '/api/fallback', 'POST')).status, 405);
process.env.DESK_AUTOPILOT_WORKER = '1';
r = await put({ on: false });
t('refused in an autopilot worker, nothing written', [r.status, /Refused in an autopilot worker/.test(r.json?.error?.message ?? ''), profile() === held], [403, true, true]);
delete process.env.DESK_AUTOPILOT_WORKER;
await new Promise((res) => setTimeout(res, 300));
t('a write tells the change stream', builds > 0, true);

srv.close();
if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
process.exit(0);
