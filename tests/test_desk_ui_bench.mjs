// suite: desk-ui bench (desk-ui.mjs bench: Desk's journeys replayed over HTTP, the server's memory and needs-you children, the change against a saved run)
// layer: L1
// covers: desk/bin/desk-ui-bench.mjs desk/bin/desk-ui-timing.mjs
// desk-ui's server, made in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free
// port, benched with a stand-in for ps (the server's size and its needs-you children) and for the
// launchd restart, which closes the server and starts a new one on the same port.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-bench-');
const HOME = join(T, 'home');
for (const k of ['DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_BATCH', 'DESK_STATE', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE']) delete process.env[k];
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'c9'.repeat(30)].join('');
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__widgets', 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'widgets')}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3700` |\n');
mkdirSync(join(T, 'widgets'), { recursive: true });
mkdirSync(join(process.env.DESK_HOME, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(process.env.DESK_HOME, 'repos', 'acme__widgets', 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: {
  'WID-1': { key: 'WID-1', state: 'running', stage: '3/9' },
} }));

const UI = await import('../desk/bin/desk-ui.mjs');
const { main, report, targets } = await import('../desk/bin/desk-ui-bench.mjs');
const PORT = await freePort();
const gh = async () => ({ exit: 1, stdout: '', stderr: 'no gh here' });
let server, restarts = 0;
const listen = () => new Promise((resolve) => { server = UI.makeServer({ p: PORT, log: () => {}, pr: { gh } }); server.listen(PORT, '127.0.0.1', resolve); });
await listen();
const restart = async () => { restarts++; server.closeAllConnections?.(); await new Promise((r) => server.close(r)); await listen(); };

const MB = 1024 * 1024;
let sizes = [300, 420, 350]; // the server's resident memory in MB, one per ps call, the last repeated
let kids = 0;
const ps = async () => {
  const size = sizes.length > 1 ? sizes.shift() : sizes[0];
  const children = Array.from({ length: kids }, (_, i) => ({ pid: 9000 + i, ppid: process.pid, rss: 1, command: `node /x/desk/bin/needs-you.mjs list --json r${i}` }));
  kids = kids === 2 ? 1 : kids + 1; // 0, 1, 2, 1, 2, ...
  return [{ pid: process.pid, ppid: 1, rss: (size * MB) / 1024, command: 'node desk-ui.mjs serve' }, ...children,
    { pid: 9500, ppid: 1, rss: 1, command: 'node /x/desk/bin/needs-you.mjs list' }];
};
const RESULTS = join(T, 'bench.json');
const bench = async (argv) => {
  const out = [];
  const code = await main(argv, { port: PORT, token: UI.readToken, label: 'com.desk-skills.ui', domain: () => 'gui/0', restart, pidOf: () => process.pid, ps, every: 5, out: (s) => out.push(s) });
  return { code, text: out.join('\n') };
};

// ---- AC2: every journey, its time to first content and to complete content
const first = await bench(['--runs', '1', '--results', RESULTS]);
const saved = JSON.parse(readFileSync(RESULTS, 'utf8'));
console.log(first.text);
t('a read the screen draws a refusal for is timed and noted', saved.journeys['Repos to Queue to Ticket and its tabs'].notes, ['/api/levers/ops answered 503']);
t('and printed under its journey', /^Repos to Queue to Ticket and its tabs .*\n\s+\/api\/levers\/ops answered 503$/m.test(first.text), true);
t('AC2 the bench exits 0 with every journey answered', [first.code, Object.entries(saved.journeys).filter(([, j]) => j.error).map(([n, j]) => `${n}: ${j.error}`)], [0, []]);
t('AC2 it replays every journey the ticket names, in order', Object.keys(saved.journeys),
  ['cold launch', 'return', 'tray', 'notification to item', 'Inbox loop', 'Repos to Queue to Ticket and its tabs', 'Costs', 'back and forward', 'server restart']);
t('AC2 each has a first content no later than its complete content', Object.values(saved.journeys).filter((j) => !j.skip).every((j) => j.first >= 0 && j.complete >= j.first), true);
t('AC2 the server restart is timed through a real restart', restarts, 1);
t('with no needs-you item, notification to item is skipped rather than timing a queue ticket', saved.journeys['notification to item'], { skip: 'no needs-you item to be notified of' });
const row = (text, name) => text.split('\n').find((l) => l.startsWith(`${name} `)) ?? '';
t('AC2 it prints each journey\'s two times and the server\'s share', /^cold launch\s+\d+ ms\s+\d+ ms\s+\d+ ms$/.test(row(first.text, 'cold launch')), true);

// ---- AC3: the server's memory at start, peak and end, and the most needs-you children at once
t('AC3 memory at start, peak and end', [saved.memory.start / MB, saved.memory.peak / MB, saved.memory.end / MB], [300, 420, 350]);
t('AC3 the most needs-you children of the server at once, another process\'s left out', saved.needs_you_max, 2);
t('AC3 printed', [/^server memory: start 300 MB · peak 420 MB · end 350 MB · budget 600 MB$/m.test(first.text), /^needs-you children at once: at most 2$/m.test(first.text)], [true, true]);

// ---- AC5: a saved result gives the change per journey
sizes = [310];
kids = 0;
const second = await bench(['--runs', '1', '--results', RESULTS, '--no-restart']);
t('AC5 a second run names the run it is compared with', second.text.split('\n')[0].endsWith(`· change against ${saved.at}`), true);
t('AC5 and prints the change per journey', /^Costs\s+\d+ ms\s+\d+ ms\s+\d+ ms {3}[+-]\d+ ms( \(([+-]\d+|0)%\))? · [+-]\d+ ms( \(([+-]\d+|0)%\))?$/.test(row(second.text, 'Costs')), true);
t('AC5 and in memory', /^server memory: start 310 MB \(\+10 MB\) · /m.test(second.text), true);
t('--no-restart skips the restart, and says so', [restarts, row(second.text, 'server restart').replace(/\s+/g, ' ')], [1, 'server restart skipped: --no-restart']);
t('AC5 the second run is saved for the next', JSON.parse(readFileSync(RESULTS, 'utf8')).memory.start / MB, 310);

const r = report({ at: 'now', runs: 1, journeys: { a: { first: 10, complete: 20, server: 5 }, b: { skip: 'no ticket in any queue' }, c: { error: '/x answered 500' } }, memory: { start: null, peak: 0, end: null }, needs_you_max: 0 },
  { at: 'then', journeys: { a: { first: 20, complete: 10, server: 5 } }, memory: {} });
t('the change halves and doubles in ms and per cent', row(r, 'a').replace(/\s+/g, ' '), 'a 10 ms 20 ms 5 ms -10 ms (-50%) · +10 ms (+100%)');
const against = (was, is, memWas, memIs) => report({ at: 'now', runs: 1, journeys: { a: { first: is[0], complete: is[1], server: 5 } }, memory: { start: memIs, peak: memIs, end: memIs }, needs_you_max: 0 },
  { at: 'then', journeys: { a: { first: was[0], complete: was[1], server: 5 } }, memory: { start: memWas, peak: memWas, end: memWas } });
const delta = (was, is) => row(against(was, is, null, null), 'a').split(' ms   ').pop();
t('a journey faster by less than half a millisecond reads +0 ms (+0%), however short it was', delta([300, 2], [299.7, 1.6]), '+0 ms (+0%) · +0 ms (+0%)');
t('one slower or faster by a millisecond or more keeps its sign and its share', [delta([300, 100], [299, 101]), delta([4, 200], [2, 260])], ['-1 ms (0%) · +1 ms (+1%)', '-2 ms (-50%) · +60 ms (+30%)']);
t('memory that falls by less than half a megabyte carries a plus sign', against([1, 1], [1, 1], 300 * MB, 299.7 * MB).split('\n').find((l) => l.startsWith('server memory')),
  'server memory: start 300 MB (+0 MB) · peak 300 MB (+0 MB) · end 300 MB (+0 MB) · budget 600 MB');
t('a journey with nothing to open is skipped, and one that failed names why', [row(r, 'b').replace(/\s+/g, ' '), row(r, 'c').replace(/\s+/g, ' ')], ['b skipped: no ticket in any queue', 'c failed: /x answered 500']);
t('memory never read says so', /^server memory: start unread · peak unread · end unread/m.test(r), true);

// A repo-level item (`templates`) names no ticket, so the Inbox loop and the notification never open it as one.
const answers = { '/api/snapshot': { repos: [{ slug: 'acme__widgets', name: 'widgets' }], tickets: {} },
  '/api/inbox?settle=0': { items: [
    { repo: 'widgets', key: 'templates', ticket: null, kind: 'templates', repo_level: true },
    { repo: 'widgets', key: 'WID-2', ticket: 'WID-2', kind: 'parked' }] } };
const picked = await targets({ json: async (path) => answers[path] ?? null });
t('a repo-level item like templates is never opened as a ticket', [picked.items, picked.notified], [[{ slug: 'acme__widgets', key: 'WID-2' }], { slug: 'acme__widgets', key: 'WID-2' }]);

const down = await main([], { port: await freePort(), token: () => TOKEN, label: 'x', domain: () => 'gui/0', restart, pidOf: () => null, ps, out: () => {} });
t('no server answering exits 1', down, 1);

server.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
