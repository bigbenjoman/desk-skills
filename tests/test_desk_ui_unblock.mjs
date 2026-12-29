// suite: desk-ui's unblock map read and refresh (/api/unblock/<slug>) and the Inbox's grouped answers (POST /api/asks)
// layer: L2
// covers: desk/bin/desk-ui-unblock.mjs desk/bin/desk-ui.mjs desk/bin/ask-groups.mjs desk/bin/unblock-page.mjs desk/bin/unblock-refresh.mjs
// The server on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, over two repos of made-up
// parks, so nothing reads your real queues or GitHub.
// L2: the server lists, rebuilds the map and records each answer through desk's own commands, as children.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-ui-unblock-'), HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_SPEND_DIR: join(T, 'spend') });
delete process.env.DESK_DIGEST_DIR;
for (const d of [HOME, process.env.DESK_HOME, process.env.DESK_CONFIG_ROOT]) mkdirSync(d, { recursive: true });
symlinkSync(BIN, join(process.env.DESK_HOME, 'bin')); // record runs answer.mjs and queue.mjs as installed
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'c7'.repeat(30)].join('');
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const ago = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const asks = (question) => ({ state: 'parked', lane: 'A', park: { question, since: ago } });
const held = (by) => ({ state: 'parked', lane: 'A', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge`, since: ago } });
const queueOf = (slug) => join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
const place = (slug, tickets, port) => {
  const conf = join(process.env.DESK_CONFIG_ROOT, 'repos', slug), root = join(T, 'checkout', slug);
  for (const d of [dirname(queueOf(slug)), join(HOME, '.desk-autopilot', slug, 'triage'), conf, root]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q', root]);
  writeFileSync(queueOf(slug), JSON.stringify({ version: 1, batch: 'b', concurrency: 2, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, title: k, ...v }])) }));
  writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`${slug.replace('__', '/')}\` |\n\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Name | \`Sam Person\` |\n| Jira display name | \`Sam Person\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n`
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n\n## 4. Tooling\n\n| Field | Value |\n|---|---|\n| Tracker | \`none\` |\n`);
};
place('acme__shop', { 'S-1': asks('Check the menu on a real phone.'), 'S-2': asks('Needs a phone session: does it ring?'), 'S-3': asks('Which colour?'), 'S-4': held('S-1') }, 3700);
const awaiting = (question, body) => { const x = asks(question); return { ...x, park: { ...x.park, approve: { kind: 'jira-comment', target: 'W-1', body } } }; };
place('acme__app', { 'A-1': asks('Try the drawer on your phone.'), 'W-1': awaiting('Product sign-off on the comment, awaiting approval.', 'Signed off by Sam.'), 'W-2': asks('Product sign-off on the copy.') }, 3800);

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const { makeUnblock } = await import('../desk/bin/desk-ui-unblock.mjs');
const { mapFigures } = await import('../desk/bin/unblock-page.mjs');
const { mapDrawn, mapState, refresh } = await import('../desk/bin/unblock-refresh.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, events: { roots: () => [] }, github: async () => ({ ok: true }) });
await new Promise((r) => { server.listen(PORT, '127.0.0.1', r); });
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const read = async (path) => { const r = await call('GET', path, { headers: signed }); return { status: r.status, body: JSON.parse(r.text) }; };
const post = async (body) => { const r = await call('POST', '/api/asks', { headers: { ...signed, Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: JSON.parse(r.text) }; };

// ---- the map
t('the map needs the window signed in', (await call('GET', '/api/unblock/acme__shop')).status, 401);
t('a repo not set up here has none', (await read('/api/unblock/acme__none')).status, 404);
const none = await read('/api/unblock/acme__shop');
t('with none built it says so, and builds one behind the read', [none.status, none.body.at, none.body.updating], [200, null, true]);
let map = none;
for (let i = 0; i < 200 && !(map.body.at && !map.body.updating); i++) { await new Promise((r) => { setTimeout(r, 100); }); map = await read('/api/unblock/acme__shop'); }
const line = mapState().repos.find((r) => r.slug === 'acme__shop').line, drawn = mapDrawn('acme__shop');
t('AC4 the app is given the figures desk-q\'s line and page are drawn from', [map.body.figures, map.body.at], [line, drawn.at]);
t('AC4 with the page\'s roots, in its order', [map.body.rows.map((r) => r.ids), mapFigures(drawn.repo).roots], [drawn.repo.path.map((s) => s.roots), map.body.rows.length]);
const root = map.body.rows.find((r) => r.ids.length === 2);
t('AC1 each held ticket names the row that holds it', map.body.items.filter((i) => map.body.rows[i.row] === root).map((i) => i.key).sort(), ['S-1', 'S-2', 'S-4']);
t('a question links to the app\'s own Inbox', [root.action.url, map.body.rows.find((r) => r.title.includes('S-3')).action.url], ['/inbox', '/inbox/acme__shop/S-3/parked']);
{
  // Refresh now (DS-2091). Each forced build is audited, so the audit counts them.
  const REFRESH = '/api/unblock/acme__shop/refresh', JSON_TYPE = { 'Content-Type': 'application/json' };
  const press = async (headers = { ...signed, Origin: ORIGIN }, body = '{}', path = REFRESH) => { const r = await call('POST', path, { headers: { ...JSON_TYPE, ...headers }, body }); return { status: r.status, body: JSON.parse(r.text) }; };
  const builds = () => { try { return readFileSync(join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"--force"')).length; } catch { return 0; } };
  const settled = async () => { let r; for (let i = 0; i < 200; i++) { r = (await read('/api/unblock/acme__shop')).body; if (!r.updating) break; await new Promise((ok) => { setTimeout(ok, 50); }); } return r; };
  const no = [await press({ Origin: ORIGIN }), await press({ ...signed, Origin: 'http://evil.example' }), await press({ ...signed }), await press({ Origin: ORIGIN, Cookie: signed.Cookie })];
  t('DS-2091 AC7 a refresh from anywhere but a signed-in window is refused', no.map((r) => r.status), [401, 403, 403, 401]);
  t('DS-2091 the route takes a POST with no fields, for a repo set up here', [(await call('GET', REFRESH, { headers: signed })).status, (await press(undefined, '{"force":true}')).status, (await press(undefined, '{}', '/api/unblock/acme__none/refresh')).status], [405, 400, 404]);
  const before = await settled();
  t('DS-2091 AC7 and builds nothing', [before.at, before.refreshing, builds()], [drawn.at, false, 0]);
  const one = await press(), two = await press();
  t('DS-2091 AC4 a press answers at once with the last map, refreshing', [one.status, one.body.refreshing, one.body.updating, one.body.at, one.body.rows.length, two.status], [202, true, true, drawn.at, map.body.rows.length, 202]);
  const after = await settled();
  t('DS-2091 AC1 AC3 a map just built, with nothing changed, is built again', [Date.parse(after.at) > Date.parse(drawn.at), after.refreshing, after.failed], [true, false, null]);
  t('DS-2091 AC4 two presses are one build', builds(), 1);
}
{
  // A press beside a build already running, and builds that fail, over a rebuild each step here ends itself.
  const ran = [], tick = () => new Promise((ok) => { setTimeout(ok, 5); }), at = Date.parse(mapDrawn('acme__shop').at);
  let now = at + 11 * 60_000;
  const m = makeUnblock({ now: () => now, rebuild: ({ force }) => new Promise((resolve, reject) => { ran.push({ force, resolve, reject }); }) }), look = () => m.read('acme__shop').json;
  const auto = look();
  await tick();
  t('DS-2091 AC5 a build of the server\'s own is no refresh, so the button can be pressed', [auto.updating, auto.refreshing, ran.map((r) => r.force)], [true, false, [false]]);
  m.refresh('acme__shop'); m.refresh('acme__shop');
  await tick();
  t('DS-2091 AC5 no second build runs beside it', [ran.length, look().refreshing], [1, true]);
  ran[0].resolve({ ran: true, ok: true });
  await tick();
  t('DS-2091 AC5 one built after the press follows it, and it is still refreshing', [ran.map((r) => r.force), look().refreshing], [[false, true], true]);
  ran[1].reject(new Error('unblock-refresh exited 1: no room'));
  await tick();
  const bad = look();
  t('DS-2091 AC6 a build that dies keeps the last map and says why', [bad.at === new Date(at).toISOString(), bad.rows.length, bad.refreshing, bad.failed.text.includes('desk hit an error'), bad.failed.detail], [true, map.body.rows.length, false, true, 'unblock-refresh exited 1: no room']);
  m.refresh('acme__shop');
  await tick();
  t('DS-2091 AC6 and can be pressed again at once', [ran.length, look().refreshing], [3, true]);
  ran[2].resolve({ ran: false, why: 'busy' });
  await tick();
  t('DS-2091 one that never got its turn says so', look().failed.text.includes('another update was still running'), true);
  m.refresh('acme__shop');
  await tick();
  ran[3].resolve({ ran: true, ok: true });
  await tick();
  t('DS-2091 the next that takes clears the note', [look().failed, look().refreshing, ran.length], [null, false, 4]);
}
{
  // An old map is rebuilt behind the read, at most once a minute, and one that failed says why over the last good map.
  const drawn = mapDrawn('acme__shop');
  let now = Date.parse(drawn.at) + 11 * 60_000, runs = 0;
  const m = makeUnblock({ now: () => now, rebuild: async () => { runs += 1; } }), again = async () => { const r = m.read('acme__shop').json; await new Promise((ok) => { setTimeout(ok, 5); }); return r; };
  const first = await again();
  await again(); now += 61_000; await again();
  t('a map that is due is rebuilt behind the read, and not again within a minute', [first.updating, first.at, runs], [true, drawn.at, 2]);
  refresh({ now: Date.now(), build: () => { throw new Error('no view'); } });
  const failed = (await again());
  t('one whose last update failed keeps its map and says why', [failed.at, failed.rows.length, failed.failed.text.includes('desk hit an error'), failed.failed.detail], [drawn.at, map.body.rows.length, true, 'no view']);
}

// ---- the Inbox's groups
const inbox = async () => (await read('/api/inbox?settle=1')).body;
const list = await inbox(), of = (l, key) => l.asks.find((g) => g.members.some((m) => m.key === key));
const phone = of(list, 'S-1');
t('AC2 the Inbox has its items by root and action, across repos', [phone.act, phone.members.map((m) => m.key).sort(), of(list, 'S-3').members.length], ['phone', ['A-1', 'S-1', 'S-2'], 1]);
t('AC2 each member names the list\'s own item for it', phone.members.every((m) => list.items.some((i) => i.id === m.items[0] && i.key === m.key)), true);
t('AC6 and the map it is a root of', [phone.members.find((m) => m.key === 'S-1').map, root.ids.includes(phone.members.find((m) => m.key === 'S-1').id)], ['acme__shop', true]);
t('it offers the answers every member takes, and never a drop', [phone.answers.map((a) => a.verb), phone.recommended, phone.put_off], [['done', 'answer'], 'done', { needs_owner: true }]);
t('the group counts what the map says its roots free', phone.tickets, root.frees + 1);

const state = (...slugs) => Object.fromEntries((slugs.length ? slugs : ['acme__shop', 'acme__app']).flatMap((s) => Object.entries(JSON.parse(readFileSync(queueOf(s), 'utf8')).tickets).map(([k, v]) => [k, v.state])));
const was = state();
t('a body that is not the route\'s is refused', [(await post({ seen: 'x', action: 'done' })).status, (await post({ seen: phone.seen, action: 'move' })).status, (await post({ seen: phone.seen, action: 'done', repo: 'x' })).status], [400, 400, 400]);
const drop = await post({ seen: phone.seen, action: 'drop' }), bare = await post({ seen: phone.seen, action: 'answer' });
t('an answer the app does not offer on the group records nothing', [drop.status, /nothing was recorded/.test(drop.body.stdout), bare.status, /needs words/.test(bare.body.stdout), state()], [409, true, 409, true, was]);
const unowned = await post({ seen: phone.seen, action: 'not-now' });
t('nor does a put-off naming no owner, where a ticket waits behind one of them', [unowned.status, /needs words/.test(unowned.body.stdout), state()], [409, true, was]);
const sign = of(list, 'W-1'), waved = await post({ seen: sign.seen, action: 'approve' }), worded = await post({ seen: sign.seen, action: 'answer', text: 'Yes.' });
t('nor any answer that would send on a write one of them holds for approval', [sign.members.map((m) => m.key).sort(), sign.answers, waved.status, worded.status, state()], [['W-1', 'W-2'], [], 409, 409, was]);
{
  // One whose park file left the text out asks for the same approval, with nothing to show.
  const { inboxAsks } = await import('../desk/bin/ask-groups.mjs'), { collect } = await import('../desk/bin/needs-you.mjs');
  const q = JSON.parse(readFileSync(queueOf('acme__app'), 'utf8')), whole = JSON.stringify(q);
  delete q.tickets['W-1'].park.approve;
  writeFileSync(queueOf('acme__app'), JSON.stringify(q));
  t('nor one whose text is missing', of({ asks: inboxAsks(collect({ reads: null }).items) }, 'W-1').answers, []);
  writeFileSync(queueOf('acme__app'), whole);
}
const gone = await post({ seen: '0'.repeat(16), action: 'done', text: 'It rings.' });
t('nor does one to a group that asks something else by now', [gone.status, /has changed since it was shown/.test(gone.body.stdout), state()], [409, true, was]);
const res = await post({ seen: phone.seen, action: 'answer', text: 'All three work on my phone.' });
const brief = (slug, k) => { try { return readFileSync(join(HOME, '.desk-autopilot', slug, 'briefings', `${k}.md`), 'utf8').includes('All three work on my phone.'); } catch { return false; } };
t('AC3 one answer is recorded on every member, in each repo', [res.status, brief('acme__shop', 'S-1'), brief('acme__shop', 'S-2'), brief('acme__app', 'A-1')], [200, true, true, true]);
t('AC3 and on no other ticket', [state()['S-3'], state()['S-4']], [was['S-3'], was['S-4']]);
t('the next list has the group gone', of(await inbox(), 'S-1') ?? null, null);
t('the answer is audited without its words', readFileSync(join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').includes('All three work'), false);

{
  // A list another process builds between the check and the answer has a new ticket under the group's number.
  const { answerGroup, askList, inboxAsks } = await import('../desk/bin/ask-groups.mjs'), { collect } = await import('../desk/bin/needs-you.mjs'),{ digestDir } = await import('../desk/bin/digest.mjs');
  const staging = () => askList().groups.find((g) => g.act === 'staging'), late = { 'T-1': asks('Check the banner on staging.') };
  place('acme__late', late, 3900);
  const checked = staging();
  place('acme__late', { ...late, 'T-2': asks('Open staging and check the menu.') }, 3900);
  const now = staging(), said = answerGroup({ n: checked.n, group: checked, verb: 'answer', text: 'The banner shows.' });
  t('an answer reaches only the members it was checked against', [now.n === checked.n, now.members.length, said.ok, state('acme__late')['T-2'], state('acme__late')['T-1'] === 'parked'], [true, 2, true, 'parked', false]);
  // One still listed still asks, whatever was recorded on it: put off and brought back, say.
  const file = join(digestDir(), 'asks.json'), kept = JSON.parse(readFileSync(file, 'utf8')), [m] = staging().members;
  writeFileSync(file, JSON.stringify({ ...kept, answered: { ...kept.answered, [m.id]: { at: ago, action: 'not-now', text: '', since: m.since, repos: m.repos } } }));
  const back = of({ asks: inboxAsks(collect({ reads: null }).items) }, 'T-2');
  t('a group whose items are still listed is not answered, and says what was', [back.answered, back.members[0].answered.action], [null, 'not-now']);
}
{
  // The asks of the list that no needs-you item stands for: who owns production, and a Dependabot PR (DS-1816).
  place('acme__prod', { 'P-1': asks('Approve the production flag?') }, 4000);
  const cache = join(HOME, '.desk-autopilot', 'acme__prod', 'cache', 'pr-lists');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'acme__prod.json'), JSON.stringify({ open: { value: { prs: [{ number: 60, title: 'Bump react from 17.0.2 to 18.0.0', createdAt: ago, baseRefName: 'main', author: { login: 'app/dependabot' } }] }, at: new Date().toISOString() } }));
  // A repo whose passes keep no list now has one too, which GitHub alone knows: the app neither lists it nor
  // lets it refuse the answer to those it does list.
  place('acme__rest', {}, 4100);
  const restConf = join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__rest', 'config.md'), gh = join(T, 'gh-bin');
  writeFileSync(restConf, `${readFileSync(restConf, 'utf8')}\n## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`read-others\` | Read | \`yes\` | \`yes\` |\n`);
  mkdirSync(gh, { recursive: true });
  writeFileSync(join(gh, 'gh'), `#!/bin/sh\ncase "$*" in "pr list"*) echo '[{"number":61,"title":"Bump vue from 2.0.0 to 3.0.0","createdAt":"${ago}","baseRefName":"main","author":{"login":"app/dependabot"}}]' ;; *) exit 1 ;; esac\n`, { mode: 0o755 });
  process.env.PATH = `${gh}:${process.env.PATH}`;
  // Read directly: the server lists again at most once a minute with nothing recorded.
  const { inboxAsks } = await import('../desk/bin/ask-groups.mjs'), { collect } = await import('../desk/bin/needs-you.mjs');
  const has = (act) => inboxAsks(collect({ reads: null }).items).find((g) => g.act === act) ?? null, owner = has('prod-owner'), bump = has('bump');
  t('the Inbox has the digest\'s asks about production\'s owner and Dependabot PRs', [owner?.title, bump?.title], ['Say who owns production in acme/prod', 'Merge or close Dependabot PR #60']);
  const { askList } = await import('../desk/bin/ask-groups.mjs');
  t('the digest\'s list asks GitHub for a repo with no kept list, and the app\'s does not', [askList().groups.find((g) => g.act === 'bump').members.map((m) => m.key), bump.members.map((m) => m.key)], [['PR #60', 'PR #61'], ['PR #60']]);
  t('and offers only the answers each takes', [owner?.answers, bump?.answers, bump?.put_off], [[{ verb: 'answer', needs_text: true, hint: '"me", or the name of who does' }], [], { needs_owner: false }]);
  const conf = () => /^\| Production owner \| `(.*?)` \|/m.exec(readFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__prod', 'config.md'), 'utf8'))?.[1] ?? null;
  const no = [await post({ seen: owner.seen, action: 'done' }), await post({ seen: owner.seen, action: 'answer' }), await post({ seen: bump.seen, action: 'done' })];
  t('any other answer records nothing', [no.map((r) => r.status), conf()], [[409, 409, 409], null]);
  // Put off, each is asked again a week later, or after the length it was given.
  const off = [await post({ seen: owner.seen, action: 'not-now' }), await post({ seen: bump.seen, action: 'not-now', text: '2w' })];
  const { digestDir } = await import('../desk/bin/digest.mjs'), file = join(digestDir(), 'asks.json');
  const after = (days) => {
    const kept = JSON.parse(readFileSync(file, 'utf8')), at = new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
    for (const g of [owner, bump]) kept.answered[g.members[0].id].at = at;
    writeFileSync(file, JSON.stringify(kept));
    return ['prod-owner', 'bump'].map((act) => { const g = has(act); return g && (g.answered?.action ?? 'asked'); });
  };
  t('one put off is not asked again until its time is up', [off.map((r) => r.status), after(6), after(8), after(15)], [[200, 200], ['not-now', 'not-now'], ['asked', 'not-now'], ['asked', 'asked']]);
  const named = await post({ seen: owner.seen, action: 'answer', text: 'me' });
  t('a name given in the app is kept as §4 Production owner, and is not asked again', [named.status, conf(), has('prod-owner'), state('acme__prod')], [200, 'Sam Person', null, { 'P-1': 'parked' }]);
}

server.close();
console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
