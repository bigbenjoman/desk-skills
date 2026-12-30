// suite: borrow (a batch borrows worker slots other live batches are not using)
// layer: L3
// budget: 40 DS-1858 (30 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// borrow.mjs against fixture queues, heartbeats and repo configs in a throwaway HOME, DESK_HOME and
// DESK_CONFIG_ROOT, with a fixture machine profile and the available memory injected; then the real
// pass.mjs, with stub claude, gh, setup-worktree and spawn-worker, for the report, the spawn and two
// passes racing for one slot. Nothing touches your real ~/.claude, ~/.config/desk or state.
import { scratch } from './scratch.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-borrow-');
const env = {
  HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'),
  DESK_MACHINE: join(T, 'machine.md'), DESK_LOCK_DIR: join(T, 'locks'),
};
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'CLAUDE_CODE_SESSION_ID', 'AUTOPILOT_DRY_RUN', 'AUTOPILOT_RERUN', 'AUTOPILOT_PORT_FLOOR',
  'AUTOPILOT_MIN_AVAIL_GB', 'AUTOPILOT_BATCH_BUDGET_USD', 'DESK_UPLOAD_APPROVED', 'DESK_BATCH']) delete process.env[k];
Object.assign(process.env, env);
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
const profile = (path, cap) => writeFileSync(path, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`5 / ${cap}\` | x |\n`);
profile(env.DESK_MACHINE, 10);
// Imported after the environment is set: desk-env reads HOME and the machine profile once.
const B = await import(join(BIN, 'borrow.mjs'));

const NOW = Date.now();
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();
const queuePath = (slug) => join(env.DESK_HOME, 'repos', slug, 'queue.json');
const namedQueue = (slug, name) => join(env.DESK_HOME, 'repos', slug, 'batches', name, 'queue.json');
const runningAt = (q) => Object.values(JSON.parse(readFileSync(q, 'utf8')).tickets).filter((x) => x.state === 'running').length;
const runningIn = (slug) => runningAt(queuePath(slug));

// One repo: its config's concurrency row, its queue (`running` and `ready` counts, or raw text) and
// a heartbeat `beat` minutes old (none when null).
function repo(slug, { conc = '2 / 4', share = 2, running = 0, ready = 0, beat = 1, raw = null, priority = null } = {}) {
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | \`2 / 3\` | \`${conc}\` |\n${priority ? `| Batch priority | \`normal\` | \`${priority}\` |\n` : ''}`);
  const q = queuePath(slug);
  mkdirSync(dirname(q), { recursive: true });
  const tickets = {};
  for (let i = 1; i <= running; i++) tickets[`R-${i}`] = { key: `R-${i}`, state: 'running', session_id: 'live-1', branch: `fix/R-${i}` };
  for (let i = 1; i <= ready; i++) tickets[`Y-${i}`] = { key: `Y-${i}`, state: 'triaged', open_questions: 0, branch: `fix/Y-${i}` };
  writeFileSync(q, raw ?? JSON.stringify({ version: 1, batch: slug, concurrency: share, tickets }));
  if (beat != null) {
    const dir = join(env.HOME, '.desk-autopilot', slug, 'orchestrators');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'q.json'), JSON.stringify({ queue: q, batch: slug, pid: 1, at: minsAgo(beat) }));
  }
  return q;
}
// A fresh world of repos: a new DESK_HOME, so none of the last one's queues.
let n = 0;
const fresh = () => { n += 1; env.DESK_HOME = join(T, `deskhome${n}`); process.env.DESK_HOME = env.DESK_HOME; };
const plan = (self, mine, extra = {}) => B.borrowPlan({
  on: true, cap: 4, memory: { avail: 32, start: 8 }, machine: B.machineCap(), ...mine,
  others: B.otherBatches({ self: queuePath(self), now: NOW }), ...extra,
});

// AC1: A at its own number of 2 (cap 4) with 2 running and 1 ready; B live at 5 with nothing running
// or ready; a machine cap of 10.
fresh();
repo('acme__a', { share: 2, running: 2, ready: 1 });
repo('acme__b', { conc: '5 / 6', share: 5 });
t('the machine cap comes from the machine profile', B.machineCap(), 10);
let p = plan('acme__a', { share: 2, running: 2, wanted: 1 });
t('AC1 A may start its ready ticket', p.slots, 1);
t('AC1 the report says 1 worker is borrowed', /^borrowing: 1 worker borrowed this pass, so the batch runs 3: its own 2 \+ 1 borrowed/.test(B.borrowedLine(p, { share: 2, running: 2, spawned: 1 })), true);

// AC2: a machine cap of 6; A at 2 with 3 running (1 borrowed) and 1 ready; B live at 3, nothing
// running and 3 ready.
fresh();
repo('acme__a', { share: 2, running: 3, ready: 1 });
repo('acme__b', { conc: '3 / 4', share: 3, ready: 3 });
p = plan('acme__a', { share: 2, running: 3, wanted: 1 }, { machine: B.machineCap('3 / 6') });
t('AC2 A starts nothing', p.slots, 0);
t('AC2 its report says the free slots go first to B, and why', B.borrowedLine(p, { share: 2, running: 3, spawned: 0 }),
  'borrowing: 1 above the batch\'s own number of 2, starting nothing new: the 3 free slots go first to acme/b (3 ready, 0 of its own 3 running), below its own number with ready tickets, so nothing is borrowed until it has started them (machine 6: 3 running, 3 claimed by other batches)');
p = plan('acme__b', { share: 3, running: 0, wanted: 3 }, { machine: B.machineCap('3 / 6') });
t('AC2 B starts 3', p.slots, 3);

// issue-1938 AC1: the machine has more free slots than B claims, but while B's claim is open A borrows
// none of them: borrowing waits until B has started its share.
fresh();
repo('acme__a', { share: 2, running: 3, ready: 1 });
repo('acme__b', { conc: '1 / 4', share: 1, ready: 3 });
p = plan('acme__a', { share: 2, running: 3, wanted: 1 }, { machine: B.machineCap('3 / 6') });
t('issue-1938 AC1 with B\'s claim of 1 open and 3 slots free, A borrows nothing', p.slots, 0);
t('issue-1938 AC2 and its line names B as where the free slots go, and why', /: the 3 free slots go first to acme\/b \(3 ready, 0 of its own 1 running\), below its own number with ready tickets, so nothing is borrowed until it has started them/.test(p.line), true);
repo('acme__b', { conc: '1 / 4', share: 1, running: 1, ready: 2 });
t('issue-1938 AC1 once B has started its share, A borrows again', plan('acme__a', { share: 2, running: 3, wanted: 1 }, { machine: B.machineCap('3 / 6') }).slots, 1);
fresh();
repo('acme__a', { share: 2, running: 4, ready: 1 });
repo('acme__b', { conc: '2 / 4', share: 2, ready: 2 });
p = plan('acme__a', { share: 2, running: 4, wanted: 1, cap: 6 }, { machine: B.machineCap('3 / 4') });
t('issue-1938 AC2 a full machine: its line says the next slot to free goes to B', /no free machine slot, and the next to free goes first to acme\/b \(2 ready, 0 of its own 2 running\)/.test(p.line), true);

// issue-1938 AC3: config §3b "Batch priority" breaks a tie between two batches each below their own
// number: a high one's claim comes before a normal one's own number, borrowing on or off.
fresh();
repo('acme__a', { share: 2, running: 1, ready: 1 });
repo('acme__hi', { share: 2, ready: 2, priority: 'high' });
t('issue-1938 AC3 otherBatches reads each repo\'s Batch priority', B.otherBatches({ self: queuePath('acme__a'), now: NOW }).map((o) => `${o.slug}:${o.priority}`).join(), 'acme__hi:high');
const tie = (mine, extra = {}) => plan('acme__a', { share: 2, running: 1, wanted: 1, ...mine }, { machine: B.machineCap('2 / 3'), ...extra });
p = tie({}, { on: false });
t('issue-1938 AC3 a normal batch leaves the 2 free slots to the high one\'s claim of 2, borrowing off', p.slots, 0);
t('issue-1938 AC3 and its line names the high batch and why', p.line,
  'batch priority: starting 0 of the 1 the batch\'s own number of 2 leaves room for: the 2 free slots go first to acme/hi (2 ready, 0 of its own 2 running, Batch priority high), below its own number with ready tickets, and the rest start once it has (machine 3: 1 running, 2 claimed by other batches)');
t('issue-1938 AC3 borrowing on too', tie({}).slots, 0);
t('issue-1938 AC3 a high batch facing a normal one starts its own number as before', tie({}, { priority: 'high', others: [{ ...B.otherBatches({ self: queuePath('acme__a'), now: NOW })[0], priority: 'normal' }] }).slots, 1);
t('issue-1938 AC3 between equals each starts its own number as before', tie({ priority: 'high' }, { on: false }).slots, 1);
// With no ticket to start, the slots borrowing off leaves are capped too, so an audit or a base worker
// the pass adds to them does not take a slot the high batch claims.
p = tie({ wanted: 0 }, { on: false });
t('issue-1938 AC3 borrowing off with nothing to start, a high claim filling the room leaves no slot', `${p.slots} ${p.yielded}`, '0 1');
// desk-q counts the slots as the pass does: on the machine of 10, a high batch's claim of 9 fills the 9
// free slots, so the normal batch's ready ticket waits for a machine slot, not for the next pass.
{
  fresh();
  repo('acme__a', { share: 2, running: 1, ready: 1 });
  repo('acme__hi', { conc: '9 / 9', share: 9, ready: 9, priority: 'high' });
  const Q = await import(join(BIN, 'desk-q-model.mjs'));
  const qRow = { k: 'ready', t: { key: 'Y-1', state: 'triaged' } };
  const qr = { slug: 'acme__a', batch: null, workers: 2, cap: 4, live: false, queuePath: queuePath('acme__a'), rows: [{ k: 'running', t: { key: 'R-1', state: 'running' } }, qRow] };
  t('issue-1938 AC3 desk-q: the normal batch has no slot beyond its running worker while the high claim fills the machine', JSON.stringify(Q.slotPlan(qr)), '{"n":1,"yielded":1,"firstBy":"priority"}');
  t('issue-1938 AC3 desk-q: its ready ticket says a higher Batch priority batch takes the free slots first', Q.startHold(qr, qRow.t)?.text,
    'waits for a machine slot (a batch of higher Batch priority takes the free ones first)');
  repo('acme__hi', { conc: '9 / 9', share: 9, ready: 9 });
  t('issue-1938 AC3 desk-q: with the other batch normal, its own number as before', JSON.stringify(Q.slotPlan(qr)), '{"n":2,"yielded":0}');
  t('issue-1938 AC3 desk-q: and its ready ticket is not held', Q.startHold(qr, qRow.t), null);
  // DS-1553 AC3: a third queue's 8 running records fill the machine but for the one slot a high batch
  // claims. With no sign of a worker they take none, so the normal batch keeps its own number.
  const path = process.env.PATH;
  mkdirSync(join(T, 'registry'), { recursive: true });
  process.env.PATH = `${join(T, 'registry')}:${path}`;
  // A new registry drops the answer kept from the last read (codex-worker.mjs REGISTRY_KEEP_MS), as
  // that time passing would.
  const { forgetWorkers } = await import(join(BIN, 'codex-worker.mjs'));
  const registry = (list) => { writeFileSync(join(T, 'registry', 'claude'), `#!/bin/sh\necho '${JSON.stringify(list)}'\n`, { mode: 0o755 }); forgetWorkers(); };
  repo('acme__hi', { conc: '1 / 4', share: 1, ready: 1, priority: 'high' });
  repo('acme__c', { conc: '8 / 8', share: 8, running: 8 });
  registry([{ sessionId: 'live-1' }]);
  t('DS-1553 AC3 desk-q\'s slot plan counts another queue\'s live workers', JSON.stringify(Q.slotPlan(qr)), '{"n":1,"yielded":1,"firstBy":"priority"}');
  registry([]);
  t('DS-1553 AC3 and none of its starts that never came up', JSON.stringify(Q.slotPlan(qr)), '{"n":2,"yielded":0}');
  process.env.PATH = path;
}
// A high batch's claim is capped by its repo's §3b cap, which its batches share: with the high repo at
// its cap of 2 (its standing batch running 2), its named batch's 2 ready claim nothing, so the normal
// batch starts its own number rather than leaving its slots idle.
{
  fresh();
  const hi = (batch, running, ready) => ({ slug: 'acme__hi', batch, live: true, running, ready, share: 2, cap: 2, last: null, priority: 'high' });
  const capped = (others, extra = {}) => B.borrowPlan({ on: false, share: 2, cap: 4, running: 0, wanted: 2, machine: 10, memory: { avail: 32, start: 8 }, priority: 'normal', others, ...extra });
  t('issue-1938 a high repo at its §3b cap claims nothing for its other batch, so the normal batch starts its own 2',
    capped([hi(null, 2, 0), hi('X-1', 0, 2)]).slots, 2);
  t('issue-1938 borrowing on too', capped([hi(null, 2, 0), hi('X-1', 0, 2)], { on: true }).slots, 2);
  t('issue-1938 a high repo with 1 under its cap claims only that 1', capped([hi(null, 1, 0), hi('X-1', 0, 2)], { machine: 3 }).slots, 1);
  t('issue-1938 two batches of one high repo share its cap\'s room between them', capped([hi(null, 0, 2), hi('X-1', 0, 2)], { machine: 4 }).slots, 2);
  const spread = capped([hi(null, 0, 2), hi('X-1', 0, 2)], { machine: 4 }).priorityLine;
  t('issue-1938 and the room is dealt one slot to each, as repoBudget deals it, so the line names both',
    spread.includes('acme/hi (2 ready') && spread.includes('acme/hi batch X-1 (2 ready'), true);
  t('issue-1938 this batch\'s own workers count against the cap a claim from its own repo shares',
    capped([{ ...hi('X-1', 0, 2), slug: 'acme__a', priority: 'normal' }], { on: true, share: 2, cap: 2, running: 2, wanted: 1, slug: 'acme__a' }).claimed, 0);
  t('issue-1938 a high repo\'s running audit or shadow review counts against its cap, so its claim leaves the normal batch its own 2',
    capped([{ ...hi(null, 1, 0), repoSide: 1 }, { ...hi('X-1', 0, 2), repoSide: 1 }], { machine: 4 }).slots, 2);
  // The machine-wide count takes every other repo's audits and shadow reviews too, once per repo: on a
  // machine of 3, another repo running 1 ticket and 1 audit leaves this batch 1, not 2.
  t('issue-1938 another repo\'s audit counts against the machine\'s cap', capped([{ ...hi(null, 1, 0), repoSide: 1 }], { on: true, machine: 3 }).slots, 1);
  t('issue-1938 and the machine count names it', capped([{ ...hi(null, 1, 0), repoSide: 1 }], { on: true, machine: 3 }).count, 'machine 3: 2 running, 0 claimed by other batches');
  t('issue-1938 a repo\'s audits count once, not once per batch',
    capped([{ ...hi(null, 1, 0), repoSide: 1 }, { ...hi('X-1', 0, 0), repoSide: 1 }], { on: true, machine: 4 }).slots, 2);
  t('issue-1938 this repo\'s own audits are left to `elsewhere`, not counted again from a sibling batch',
    capped([{ ...hi('X-1', 0, 0), slug: 'acme__a', priority: 'normal', repoSide: 1 }], { on: true, machine: 2, slug: 'acme__a' }).slots, 2);
  const mq = (slug, extra = {}) => ({ slug, batch: null, q: { tickets: { 'R-1': { key: 'R-1', state: 'running' } } }, ...extra });
  const mb = (queues, extra = {}) => B.machineBudget({ running: 1, wanted: 2, machine: 3, queues, profiled: true, sideOf: () => 1, ...extra });
  t('issue-1938 machineBudget counts another repo\'s audits and shadow reviews', mb([mq('o__r')]).all, 3);
  t('issue-1938 so nothing starts on the machine of 3', mb([mq('o__r')]).room, 0);
  t('DS-1553 AC3 machineBudget counts no worker for a start that never came up', mb([mq('o__r', { unstarted: new Set(['R-1']) })], { sideOf: () => 0 }).all, 1);
  t('DS-1553 AC3 nor does borrowing', B.otherBatches({ now: NOW, queues: [mq('o__r', { path: queuePath('o__r'), unstarted: new Set(['R-1']) })] })[0].running, 0);
  t('issue-1938 machineBudget counts them once per repo', mb([mq('o__r'), mq('o__r', { batch: 'X-1' })]).all, 4);
  t('issue-1938 and not for this repo, whose own the pass counts in `running`', mb([mq('acme__a')], { slug: 'acme__a' }).all, 2);
  t('issue-1938 nor for a repo with an unreadable queue, whose cap already stands for all it runs',
    mb([{ slug: 'o__r', batch: null, error: 'bad JSON' }], { capOf: () => 2 }).all, 3);
  t('issue-1938 and with no sideOf, as none', B.machineBudget({ running: 1, machine: 3, queues: [mq('o__r')], profiled: true }).all, 2);
  repo('acme__hi', { share: 2, ready: 2, priority: 'high' });
  t('issue-1938 otherBatches counts each repo\'s audits and shadow reviews with the sideOf it is given',
    B.otherBatches({ self: queuePath('acme__a'), now: NOW, sideOf: (s) => (s === 'acme__hi' ? 1 : 0) }).map((o) => o.repoSide).join(), '1');
  t('issue-1938 and as none without one', B.otherBatches({ self: queuePath('acme__a'), now: NOW }).map((o) => o.repoSide).join(), '0');
  t('issue-1938 a claim with no cap given is not capped', capped([{ ...hi('X-1', 0, 2), cap: undefined }], { machine: 3 }).slots, 1);
}
// otherBatches claims only what the other batch's pass can start: none while its last pass was held by
// a cause no free slot lifts (a budget), its claim kept while slots or the machine held it, and never a
// ticket linked in a cycle.
{
  fresh();
  repo('acme__a', { share: 2, running: 1 });
  const hq = repo('acme__held', { share: 2, ready: 2 });
  const heldBy = (cause) => {
    const q = JSON.parse(readFileSync(hq, 'utf8'));
    writeFileSync(hq, JSON.stringify({ ...q, pass: { hold: { cause } } }));
    return B.otherBatches({ self: queuePath('acme__a'), now: NOW })[0].ready;
  };
  t('a batch whose last pass a budget held claims no slot', heldBy('budget'), 0);
  t('one the machine held keeps its claim', heldBy('machine'), 2);
  t('one its repo cap held keeps its claim', heldBy('repo-cap'), 2);
  const q = JSON.parse(readFileSync(hq, 'utf8'));
  writeFileSync(hq, JSON.stringify({ ...q, pass: null, tickets: { ...q.tickets, 'Y-2': { ...q.tickets['Y-2'], cycle_link: ['Y-1'] } } }));
  t('a ticket linked in a cycle is not counted ready', B.otherBatches({ self: queuePath('acme__a'), now: NOW })[0].ready, 1);
  const credit = (resetsMins) => {
    const q1 = JSON.parse(readFileSync(hq, 'utf8'));
    writeFileSync(hq, JSON.stringify({ ...q1, tickets: { 'Y-1': { ...q1.tickets['Y-1'], resume: 'usage', usage_paused: { type: 'credit:vercel-token-pass', resets_at: (NOW + resetsMins * 60000) / 1000 } } } }));
    const o = B.otherBatches({ self: queuePath('acme__a'), now: NOW })[0];
    return `${o.running} running, ${o.ready} ready`;
  };
  t('DS-1956 AC2 a ticket waiting to resume on a used-up credit counts neither as running nor as ready', credit(60), '0 running, 0 ready');
  t('DS-1956 AC2 and claims its slot once the credit has reset', credit(-1), '0 running, 1 ready');
  // issue-1938: a ticket stopped for a planned reboot claims no slot while its own pass holds it
  // (resume=reboot, no restart since its stop, inside the drain limit), and does once it may resume.
  const boot = (stopMins, bootMins) => {
    const q2 = JSON.parse(readFileSync(hq, 'utf8'));
    writeFileSync(hq, JSON.stringify({ ...q2, tickets: { 'Y-1': { ...q2.tickets['Y-1'], resume: 'reboot', reboot_stop_at: minsAgo(stopMins) } } }));
    return B.otherBatches({ self: queuePath('acme__a'), now: NOW, bootMs: NOW - bootMins * 60000 })[0].ready;
  };
  t('issue-1938 a ticket waiting for the reboot claims no slot', boot(5, 600), 0);
  t('issue-1938 one whose computer restarted after its stop claims its slot', boot(5, 1), 1);
  t('issue-1938 one past its repo\'s drain limit with no restart claims its slot', boot(600, 6000), 1);
}
fresh();
repo('acme__a', { share: 2, running: 1, ready: 1 });
repo('acme__hi', { share: 2, ready: 2 });
p = tie({}, { on: false });
t('issue-1938 AC3 unset is normal: today\'s behaviour, its own number first and no line', `${p.slots} ${p.line}`, '1 null');
t('issue-1938 AC3 the row reads normal or high, anything else said and read as normal',
  [B.batchPriority(null).value, B.batchPriority('High').value, B.batchPriority('urgent').value, /Batch priority" is "urgent"/.test(B.batchPriority('urgent').bad)].join(), 'normal,high,normal,true');

// The lender comes back to a full machine: it waits for slots to free rather than going over it.
fresh();
repo('acme__lender', { conc: '3 / 4', share: 3, ready: 3 });
repo('acme__borrower', { share: 2, running: 5 });
p = plan('acme__lender', { share: 3, running: 0, wanted: 3 }, { machine: B.machineCap('5 / 5') });
t('a lender on a full machine starts nothing until a slot frees', p.slots, 0);
t('and its report says the machine is full', /^borrowing: starting 0 of the 3 the batch's own number of 3 leaves room for: the machine is full/.test(p.line), true);

// AC5: borrowing would allow a worker, but available memory is below the spawn gate.
fresh();
repo('acme__a', { share: 2, running: 2, ready: 1 });
repo('acme__b', { share: 2 });
p = plan('acme__a', { share: 2, running: 2, wanted: 1 }, { memory: { avail: 5.5, start: 8 } });
t('AC5 nothing starts below the spawn gate', p.slots, 0);
t('AC5 the report names the gate', p.line, 'borrowing: nothing starts, borrowed or not: available memory 5.5G is under the 8G spawn gate');
p = plan('acme__a', { share: 3, running: 2, wanted: 1 }, { memory: { avail: 5.5, start: 8 } });
t('AC5 not even up to its own number', p.slots, 0);

// AC6: a quiet batch (no pass for 15 minutes) with 2 workers still running.
fresh();
repo('acme__a', { share: 2, running: 2, ready: 3 });
repo('acme__quiet', { share: 3, running: 2, ready: 4, beat: 16 });
p = plan('acme__a', { share: 2, running: 2, wanted: 3, cap: 10 }, { machine: B.machineCap('2 / 6') });
t('AC6 the quiet batch\'s 2 count as running and it has no claim: 6 less 4 is 2 to borrow', p.slots, 2);
const q6 = B.otherBatches({ self: queuePath('acme__a'), now: NOW }).find((o) => o.slug === 'acme__quiet');
t('AC6 a heartbeat 16 minutes old is not live', q6.live, false);
// DS-185: a recorded next pass keeps a batch live through a long wait, until it is PASS_GRACE_MS overdue.
const beat = (ago, next) => ({ at: NOW - ago * 60000, next: next == null ? null : NOW + next * 60000 });
t('DS-185 a 22-minute-old pass whose next is in 5 minutes is live', B.liveBeat(beat(22, 5), NOW), true);
t('DS-185 nor is it stopped 9 minutes after that next pass was due', B.liveBeat(beat(22, -9), NOW), true);
t('DS-185 but 11 minutes after it, it is', B.liveBeat(beat(22, -11), NOW), false);
t('DS-185 with no next recorded, 15 minutes is still the line', [B.liveBeat(beat(14), NOW), B.liveBeat(beat(16), NOW)].join(), 'true,false');
t('a pass the supervisor limits reads live until it is killed, past LIVE_MS', [B.liveBeat({ ...beat(18), until: NOW + 2 * 60e3 }, NOW), B.liveBeat({ ...beat(21), until: NOW - 60e3 }, NOW)].join(), 'true,false');
t('DS-185 --next reads +seconds and ISO times, and nothing else', [B.parseNext('+600', NOW) - NOW, B.parseNext('2026-10-22T14:56:00Z'), B.parseNext('soon')].join(),
  `600000,${Date.parse('2026-10-22T14:56:00Z')},`);

// AC7: another repo's queue that cannot be parsed.
fresh();
repo('acme__a', { share: 2, running: 1, ready: 3 });
repo('acme__broken', { raw: '{ not json' });
p = plan('acme__a', { share: 2, running: 1, wanted: 3 });
t('AC7 it still starts up to its own number, and nothing above it', p.slots, 1);
t('AC7 the report names the unreadable queue', p.line.includes(`${queuePath('acme__broken')} is not valid JSON`), true);
p = plan('acme__a', { share: 3, running: 1, wanted: 1 });
t('AC7 it names the queue when it is starting only within its own number too', p.slots === 2 && p.line.includes(queuePath('acme__broken')), true);
fresh();
repo('acme__a', { share: 2, running: 1, ready: 3 });
repo('acme__nul', { raw: 'null' });
p = plan('acme__a', { share: 2, running: 1, wanted: 3 });
t('AC7 a queue that parses to something other than a queue is unreadable too, not a crash', p.slots === 1 && p.line.includes(`${queuePath('acme__nul')} is not a queue`), true);

// A named batch's queue sits beside its repo's standing one, in batches/<name>/queue.json.
const named = (slug, name, raw) => {
  const q = join(env.DESK_HOME, 'repos', slug, 'batches', name, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, raw);
  return q;
};
const listed = (self) => B.otherQueues({ self }).map((o) => `${o.slug}:${o.batch ?? '-'}${o.error ? ' unreadable' : ''}`).join(' ');
const budget = (self, running) => B.machineBudget({ running, machine: 10, queues: B.otherQueues({ self }) }).line;
fresh();
repo('acme__a', { share: 2, running: 1 });
repo('acme__b', { running: 2 });
t('DS-305 AC5 with only standing batches, each repo\'s queue is listed as before', listed(queuePath('acme__a')), 'acme__b:-');
t('DS-305 AC5 and the machine budget is unchanged', budget(queuePath('acme__a'), 1), 'machine budget: 3 of the machine\'s 10 worker(s) running across every repo');
const x1 = named('acme__a', 'X-1', JSON.stringify({ tickets: { 'X-2': { key: 'X-2', state: 'running' }, 'X-3': { key: 'X-3', state: 'running' }, 'X-4': { key: 'X-4', state: 'triaged' } } }));
mkdirSync(join(env.DESK_HOME, 'repos', 'acme__a', 'batches', '.done', 'X-0'), { recursive: true });
t('DS-305 this repo\'s named batch is listed beside the other repo, an archived one is not', listed(queuePath('acme__a')), 'acme__a:X-1 acme__b:-');
t('DS-305 AC2 the machine budget counts the workers of both batches', budget(queuePath('acme__a'), 1), 'machine budget: 5 of the machine\'s 10 worker(s) running across every repo');
t('DS-305 AC2 and from inside the named batch, the standing batch is the other one', `${listed(x1)} | ${budget(x1, 2)}`,
  'acme__a:- acme__b:- | machine budget: 5 of the machine\'s 10 worker(s) running across every repo');
const xbeat = join(env.HOME, '.desk-autopilot', 'acme__a', 'batches', 'X-1', 'orchestrators');
mkdirSync(xbeat, { recursive: true });
writeFileSync(join(xbeat, 'q.json'), JSON.stringify({ queue: x1, batch: 'X-1', pid: 1, at: minsAgo(1) }));
const xo = B.otherBatches({ self: queuePath('acme__b'), now: NOW }).find((o) => o.batch === 'X-1');
t('DS-305 borrowing reads a named batch\'s heartbeat from its own state directory', `${xo.live} ${xo.running}`, 'true 2');
named('acme__b', 'Y-1', '{ not json');
t('DS-305 an unreadable named batch\'s queue is named and counted at its repo\'s cap', /acme\/b batch Y-1's queue cannot be read \(.*batches\/Y-1\/queue\.json is not valid JSON.*\), so it counts at its cap of 4 workers/.test(budget(queuePath('acme__a'), 1)), true);

// #1564 AC1: a ticket running in a cloud session holds nothing on this computer, so the machine budget
// leaves it out; one back on a local worker for its PR (cloudPrHere) counts again.
fresh();
repo('acme__a', { share: 2, running: 1 });
named('acme__b', 'C-1', JSON.stringify({ tickets: {
  'C-2': { key: 'C-2', state: 'running', location: 'cloud', cloud: { started: minsAgo(5) } },
  'C-3': { key: 'C-3', state: 'running', location: 'cloud', cloud: { started: minsAgo(5) } },
  'C-4': { key: 'C-4', state: 'running', location: 'cloud', result: { pr: 9 } },
  'C-5': { key: 'C-5', state: 'running' },
} }));
t('#1564 AC1 the machine budget counts the local workers only, not the cloud sessions', budget(queuePath('acme__a'), 1), 'machine budget: 3 of the machine\'s 10 worker(s) running across every repo');

// A repo's batches share its §3b cap. A named batch of `slug` with `running` and `ready` tickets and
// a heartbeat `beat` minutes old in its own state directory, planning its next pass in `next` minutes.
// `cloudReady` more ready tickets that start in a cloud session.
function batchOf(slug, name, { share = 2, running = 0, ready = 0, cloudReady = 0, beat = 1, next, last, baseFix } = {}) {
  const tickets = {};
  for (let i = 1; i <= running; i++) tickets[`${name}-R${i}`] = { key: `${name}-R${i}`, state: 'running' };
  for (let i = 1; i <= ready; i++) tickets[`${name}-Y${i}`] = { key: `${name}-Y${i}`, state: 'triaged', open_questions: 0 };
  for (let i = 1; i <= cloudReady; i++) tickets[`${name}-C${i}`] = { key: `${name}-C${i}`, state: 'triaged', open_questions: 0, location: 'cloud' };
  const q = named(slug, name, JSON.stringify({ version: 1, batch: name, concurrency: share, tickets, ...(last ? { last_start: last } : {}), ...(baseFix ? { base_fix: baseFix } : {}) }));
  if (beat != null) {
    const dir = join(env.HOME, '.desk-autopilot', slug, 'batches', name, 'orchestrators');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'q.json'), JSON.stringify({ queue: q, batch: name, pid: 1, at: minsAgo(beat), ...(next != null ? { next: minsAgo(-next) } : {}) }));
  }
  return q;
}
const repoRoom = (self, mine) => B.repoBudget({ cap: 3, ...mine, batches: B.otherBatches({ self, now: NOW }).filter((o) => o.slug === 'acme__a') });
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, running: 2 });
let x1q = batchOf('acme__a', 'X-1', { ready: 2 });
repo('acme__b', { running: 4 });
let r = repoRoom(x1q, { batch: 'X-1', running: 0, wanted: 2 });
t('DS-308 AC1 with the standing batch running 2 of a cap of 3, X-1 starts at most 1', r.room, 1);
t('DS-308 AC1 another repo\'s workers do not count against this repo\'s cap', r.line.startsWith('repo workers: 2 of the §3b cap of 3 running'), true);
t('DS-308 AC5 the line names each batch and the running total against the cap', r.line,
  'repo workers: 2 of the §3b cap of 3 running — batch X-1 (this pass) 0, the standing batch 2: starting at most 1');
repo('acme__a', { conc: '2 / 3', share: 2, running: 2, ready: 1 });
r = repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 });
t('DS-308 AC3 the standing batch, holding every slot but one, leaves it for X-1', r.room, 0);
t('DS-308 AC3 and says so', r.line, 'repo workers: 2 of the §3b cap of 3 running — the standing batch (this pass) 2, batch X-1 0; 1 kept for batch X-1, which has 2 ready and 0 running: nothing starts this pass');
// #1564: a batch whose ready tickets all start in a cloud session wants no local slot, so none is kept for it.
x1q = batchOf('acme__a', 'X-1', { cloudReady: 2 });
t('#1564 AC1 a batch with only cloud tickets ready keeps no local slot', repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 }).room, 1);
x1q = batchOf('acme__a', 'X-1', { ready: 2 });
// voicepa VPL-489, 28 Nov: a batch whose every ticket waits on its base conflict fix has 0 ready tickets.
// The waiting fix is its ready work, so the other batches keep it a slot instead of taking them all.
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, running: 2, ready: 1 });
batchOf('acme__a', 'X-1', { baseFix: { start: { try: 1, passes: 3, since: minsAgo(60) }, running: null } });
r = repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 });
t('VPL-489 a waiting base fix keeps its batch a slot', r.room, 0);
t('VPL-489 and the line says it is kept', /1 kept for batch X-1, which has 1 ready and 0 running/.test(r.line), true);
batchOf('acme__a', 'X-1', { baseFix: { start: { try: 1 }, running: { pid: 1 } } });
t('VPL-489 a base fix already running keeps nothing more', repoRoom(queuePath('acme__a'), { running: 1, wanted: 1 }).room, 1);
batchOf('acme__a', 'X-1', { baseFix: { tries: [], running: null } });
t('VPL-489 a base fix record with no start keeps nothing', repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 }).room, 1);
batchOf('acme__a', 'X-1', { baseFix: { start: { try: 1, passes: 5, failed: 3 }, running: null } });
t('VPL-489 a base fix past its failed starts is the person\'s and keeps nothing', repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 }).room, 1);
batchOf('acme__a', 'X-1', { baseFix: { start: { try: 1, passes: 3, failed: 2 }, running: null } });
t('VPL-489 a base fix with a failed start left still keeps its slot', repoRoom(queuePath('acme__a'), { running: 2, wanted: 1 }).room, 0);
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, running: 1, ready: 1 });
x1q = batchOf('acme__a', 'X-1', { running: 1, ready: 1 });
t('DS-308 AC4 each batch holding one slot of 3: the standing batch leaves the spare one for X-1', repoRoom(queuePath('acme__a'), { running: 1, wanted: 1 }).room, 0);
t('DS-308 AC4 and X-1 may take it', repoRoom(x1q, { batch: 'X-1', running: 1, wanted: 1 }).room, 1);
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, running: 1, ready: 1 });
batchOf('acme__a', 'X-1', { running: 0, ready: 1, beat: 16 });
t('DS-308 a batch whose orchestrator has gone, with nothing running, neither keeps a slot nor counts', String(repoRoom(queuePath('acme__a'), { running: 1, wanted: 1 }).room), 'Infinity');
batchOf('acme__a', 'X-1', { running: 0, ready: 1, beat: 16, next: 5 });
t('DS-308 a batch waiting longer than 15 minutes for the next pass it recorded still keeps its slot', repoRoom(queuePath('acme__a'), { running: 1, wanted: 2 }).room, 1);
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, ready: 1 });
x1q = batchOf('acme__a', 'X-1', { share: 3, running: 2, ready: 1 });
t('DS-308 the standing batch, with ready work and nothing running, takes the last slot rather than both keeping it for the other',
  `${repoRoom(queuePath('acme__a'), { running: 0, wanted: 1 }).room} ${repoRoom(x1q, { batch: 'X-1', running: 2, wanted: 1 }).room}`, '1 0');
fresh();
repo('acme__a', { conc: '1 / 1', share: 1, ready: 1 });
x1q = batchOf('acme__a', 'X-1', { share: 1, ready: 1 });
t('DS-308 at a cap of 1 the one slot goes to the feature batch, not to both or neither',
  `${repoRoom(queuePath('acme__a'), { running: 0, wanted: 1, cap: 1 }).room} ${repoRoom(x1q, { batch: 'X-1', running: 0, wanted: 1, cap: 1 }).room}`, '0 1');
fresh();
repo('acme__a', { conc: '2 / 3', share: 2, running: 1, ready: 3 });
repo('acme__b', { running: 2 });
r = repoRoom(queuePath('acme__a'), { running: 1, wanted: 1 });
t('DS-308 AC6 with only a standing batch there is no repo budget and no line', `${r.room} ${r.line}`, 'Infinity null');
named('acme__a', 'X-9', '{ not json');
r = repoRoom(queuePath('acme__a'), { running: 1, wanted: 1 });
t('DS-308 a batch whose queue cannot be read counts at the cap, and is named', r.room === 0 && /batch X-9 unreadable \(.*X-9\/queue\.json is not valid JSON.*\), counted at the cap/.test(r.line), true);

// Three batches with 2 ready each pass in the same order every tick; the workers of one tick have
// finished by the next. A batch that starts any records when, as pass.mjs does. -> who started, by tick.
function ticks(cap, n) {
  fresh();
  const names = ['X-1', 'X-2', 'X-3'];
  const last = {};
  const started = [];
  for (let tick = 1; tick <= n; tick++) {
    for (const b of names) batchOf('acme__a', b, { ready: 2, last: last[b] });
    const now = [];
    for (const b of names) {
      const room = repoRoom(namedQueue('acme__a', b), { batch: b, running: 0, wanted: 2, last: last[b] ?? null, cap }).room;
      if (room <= 0) continue;
      last[b] = minsAgo(10 - tick);
      batchOf('acme__a', b, { running: room, ready: 2 - room, last: last[b] });
      now.push(b);
    }
    started.push(now);
  }
  return started;
}
const rota = ticks(2, 2);
t('DS-355 AC1 at a cap of 2, each tick starts no more than the cap', rota.every((s) => s.length <= 2), true);
t('DS-355 AC1 three batches with ready work each get a worker within two ticks', [...new Set(rota.flat())].sort().join(' '), 'X-1 X-2 X-3');
t('DS-355 AC1 the batch left out of the first tick starts in the second', rota.map((s) => s.join(' ')).join(' | '), 'X-1 X-2 | X-1 X-3');
t('DS-355 AC2 with a slot for every batch with ready work, each keeps one', ticks(3, 1)[0].join(' '), 'X-1 X-2 X-3');

// DS-320: a running base conflict fix is a worker too, in the budget and in what borrowing reads.
fresh();
repo('acme__a', { share: 2, running: 1 });
const fixing = repo('acme__b', { running: 2 });
writeFileSync(fixing, JSON.stringify({ ...JSON.parse(readFileSync(fixing, 'utf8')), base_fix: { tries: [{ try: 1 }], running: 'sid-f', port: 3510 } }));
t('DS-320 the machine budget counts another queue\'s running base conflict fix', budget(queuePath('acme__a'), 1), 'machine budget: 4 of the machine\'s 10 worker(s) running across every repo');
t('DS-320 and so does borrowing', B.otherBatches({ self: queuePath('acme__a'), now: NOW }).find((o) => o.slug === 'acme__b').running, 3);
// One that exited at its used-up credit holds no slot, and none is kept for it, or for a first try
// waiting for that credit, until the reset it records. One paused at any other limit holds its slot.
{
  const was = readFileSync(fixing, 'utf8');
  const at = (hours) => ({ type: 'credit:vercel-token-pass', resets_at: Math.floor(NOW / 1000) + hours * 3600 });
  const other = (base_fix) => { writeFileSync(fixing, JSON.stringify({ ...JSON.parse(was), base_fix })); const o = B.otherBatches({ self: queuePath('acme__a'), now: NOW }).find((x) => x.slug === 'acme__b'); return [o.running, o.ready, B.pausedIn({ base_fix })]; };
  const none = other({ tries: [], running: null })[1];
  const held = (usage_paused) => other({ tries: [{ try: 1 }], running: 'sid-f', usage_paused });
  t('DS-1959 AC3 a base fix waiting for its credit is no running worker, nor ready, nor paused in a slot', JSON.stringify(held(at(5))), JSON.stringify([2, none, 0]));
  t('DS-1959 AC3 past its reset it wants one slot', JSON.stringify(held(at(-1))), JSON.stringify([2, none + 1, 0]));
  t('DS-1959 AC5 one paused at another limit holds its slot', JSON.stringify(held(true)), JSON.stringify([3, none, 1]));
  const { runningWorkers } = await import(join(BIN, 'maintenance.mjs'));
  t('DS-1959 the maintenance window waits only for one that holds its slot', JSON.stringify([at(5), true].map((usage_paused) => runningWorkers({ base: 'feat/x', base_fix: { running: 'sid-f', usage_paused } }).length)), '[0,1]');
  const first = (usage_paused) => other({ tries: [], running: null, start: { try: 1, failed: 0, usage_paused } })[1];
  t('DS-1762 one with no known reset is not ready, to go on or to start', JSON.stringify([held({ ...at(5), resets_at: null })[1], first({ ...at(5), resets_at: null })]), JSON.stringify([none, none]));
  t('DS-1959 AC3 a first try waiting for the credit is ready only past the reset', JSON.stringify([first(at(5)), first(at(-1))]), JSON.stringify([none, none + 1]));
  writeFileSync(fixing, was);
}
writeFileSync(fixing, JSON.stringify({ ...JSON.parse(readFileSync(fixing, 'utf8')), base_fix: { tries: [{ try: 1 }], running: null, port: null } }));
t('DS-320 a base conflict fix that has ended is not counted', budget(queuePath('acme__a'), 1), 'machine budget: 3 of the machine\'s 10 worker(s) running across every repo');

// DS-1553 AC3: another queue's running records whose start never came up, as the pass reads them.
{
  const { unstartedIn } = await import(join(BIN, 'never-started.mjs'));
  const stateDir = join(T, 'unstarted');
  mkdirSync(join(stateDir, 'logs'), { recursive: true });
  const run = (key, f = {}) => ({ key, state: 'running', session_id: `s-${key}`, running_at: minsAgo(10), ...f });
  const q = { tickets: Object.fromEntries([run('U-1'), run('U-2', { running_at: minsAgo(0) }), run('U-3'), run('U-4'), run('U-5'), run('U-6', { location: 'cloud', cloud: {} })].map((x) => [x.key, x])) };
  writeFileSync(join(stateDir, 'logs', 'U-3.log'), '{"type":"desk_spawn","session":"s-U-3"}\n');
  const rows = () => [{ pid: 999999, ppid: 1, pgid: 999999, args: 'claude -p x --session-id s-U-5' }];
  const keys = (how = {}) => [...unstartedIn(q, { stateDir, now: NOW, rows, liveSids: () => new Set(['s-U-4']), ...how })].join();
  t('DS-1553 AC3 only the one with no sign of a worker is left out of the counts', keys(), 'U-1');
  t('DS-1553 an unread registry leaves every one counted', keys({ liveSids: () => null }), '');
  t('DS-1553 so does an unread process table', keys({ rows: () => { throw new Error('ps'); } }), '');
  writeFileSync(join(stateDir, 'orchestrator.lock'), JSON.stringify({ pid: process.pid }));
  t('DS-1553 and a pass of that batch running now, which may be starting one', keys(), '');
}

// AC8: borrowing off, which is the default.
t('AC8 the row is off when unset', B.borrowSetting(null).on, false);
t('a row that is neither on nor off is said and read as off', B.borrowSetting('yes please').on === false && /Borrow idle workers" is "yes please"/.test(B.borrowSetting('yes please').bad), true);
fresh();
repo('acme__a', { share: 2, running: 1, ready: 5 });
p = plan('acme__a', { share: 2, running: 1, wanted: 5, cap: 10 }, { on: false });
t('AC8 off: never above its own number', p.slots, 1);
t('AC8 off: nothing to report', p.line, null);
t('a paused batch (its number 0) borrows nothing', plan('acme__a', { share: 0, running: 0, wanted: 5 }).slots, 0);

// The lock itself. A lock left by a process that has gone is cleared rather than waited on.
mkdirSync(join(env.DESK_LOCK_DIR, 'desk-borrow.lock.d'));
const dead = spawnSync('node', ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim();
writeFileSync(join(env.DESK_LOCK_DIR, 'desk-borrow.lock.d', 'pid'), dead);
const taken = await B.takeBorrowLock({ waitMs: 2000, pollMs: 20 });
t('a dead holder\'s lock is taken over', taken.ok, true);
// A live holder is waited on, then given up on with its pid named.
const second = await B.takeBorrowLock({ waitMs: 300, pollMs: 20, pid: process.pid + 1 });
t('a live holder is given up on after the wait, naming it', second.ok === false && second.why.includes(`pid ${process.pid}`), true);
taken.release();
t('the lock is released', existsSync(join(env.DESK_LOCK_DIR, 'desk-borrow.lock.d')), false);

// A pass names the machine-wide lock's holder by repo, batch and when it took the lock.
{
  process.env.DESK_BATCH = 'batch-17';
  const machineDir = join(env.DESK_LOCK_DIR, 'desk-borrow.lock.d');
  const before = Date.now();
  const holder = await B.takeSlotLocks({ slug: 'acme__a', waitMs: 2000, pollMs: 20 });
  const what = readFileSync(join(machineDir, 'what'), 'utf8');
  const match = /^acme\/a's pass \(batch batch-17\), holding it since (.+Z)$/.exec(what);
  t('DS-1771 AC1 a pass records its repo, batch and since-when beside the lock', match != null, true);
  t('DS-1771 AC1 the recorded time is when the lock was taken', Date.parse(match?.[1]) >= before - 1000 && Date.parse(match?.[1]) <= Date.now() + 1000, true);
  const waiter = await B.takeSlotLocks({ slug: 'acme__b', waitMs: 40, pollMs: 10, pid: process.pid + 1 });
  t('DS-1771 AC2 a pass that gives up names the holder', waiter.why, `the borrow lock is held by ${what} (pid ${process.pid}; waited 0s)`);
  rmSync(join(machineDir, 'what'));
  const fallback = await B.takeSlotLocks({ slug: 'acme__b', waitMs: 40, pollMs: 10, pid: process.pid + 1 });
  t('DS-1771 AC3 a missing holder record falls back to the pid wording', fallback.why, `the borrow lock is held by pid ${process.pid} (waited 0s)`);
  mkdirSync(join(machineDir, 'what'));
  const unreadable = await B.takeSlotLocks({ slug: 'acme__b', waitMs: 40, pollMs: 10, pid: process.pid + 1 });
  t('DS-1771 AC3 an unreadable holder record falls back too', unreadable.why, `the borrow lock is held by pid ${process.pid} (waited 0s)`);
  holder.release();
  delete process.env.DESK_BATCH;
  const standing = await B.takeSlotLocks({ slug: 'acme__a', waitMs: 2000, pollMs: 20 });
  t('DS-1771 AC1 a standing-batch pass names its batch as the standing batch',
    /^acme\/a's pass \(the standing batch\), holding it since .+Z$/.test(readFileSync(join(machineDir, 'what'), 'utf8')), true);
  standing.release();
}

// A slow pass in one repo holds the machine-wide lock only while it counts and claims (takeSlotLocks):
// its repo's lock stays held while it starts workers, and its claim counts as running elsewhere.
{
  const L = env.DESK_LOCK_DIR;
  const machineDir = join(L, 'desk-borrow.lock.d');
  const repoDir = (slug) => join(L, B.repoLockName(slug));
  const writes = [];
  const write = (args) => { writes.push(args); return { ok: true, out: '' }; };
  const a = await B.takeSlotLocks({ slug: 'acme__a', waitMs: 2000, pollMs: 20 });
  t('slot locks: the repo lock and the machine-wide lock are both taken', a.ok && existsSync(repoDir('acme__a')) && existsSync(machineDir) && a.machineHeld(), true);
  const blocked = await B.takeSlotLocks({ slug: 'acme__b', waitMs: 300, pollMs: 20, pid: process.pid + 1 });
  t('slot locks: before the claim, another repo still waits for the machine-wide lock', blocked.ok === false && blocked.why.includes('the borrow lock is held') && !existsSync(repoDir('acme__b')), true);
  const before = Date.now();
  t('slot locks: claiming lets the machine-wide lock go', a.claimSlots({ n: 3, running: 2, write }) && !a.machineHeld() && !existsSync(machineDir), true);
  const claim = JSON.parse(writes[0][1].slice('slot_claim='.length));
  t('slot locks: the claim is written to the queue with this pid and the floor', writes[0][0] === 'set-batch' && claim.pid === process.pid && claim.floor === 5 && Date.parse(claim.at) >= before - 1000, true);
  t('slot locks: the repo lock stays held while the pass starts workers', existsSync(repoDir('acme__a')), true);
  const b = await B.takeSlotLocks({ slug: 'acme__b', waitMs: 300, pollMs: 20, pid: process.pid + 1 });
  t('slot locks: another repo takes the machine-wide lock while the first pass is still starting workers', b.ok, true);
  b.release();
  const sibling = await B.takeSlotLocks({ slug: 'acme__a', waitMs: 300, pollMs: 20, pid: process.pid + 1 });
  t("slot locks: a sibling batch of the same repo still waits, naming the repo's lock", sibling.ok === false && sibling.why.includes("the repo's borrow lock is held by pid"), true);
  t('slot locks: a second claim writes nothing', a.claimSlots({ n: 1, running: 0, write }) === false && writes.length === 1, true);
  a.release();
  t('slot locks: release clears the claim and lets the repo lock go', writes.length === 2 && writes[1][1] === 'slot_claim=null' && !existsSync(repoDir('acme__a')), true);
  a.release();
  t('slot locks: release is once', writes.length, 2);
  // A refused write keeps the machine-wide lock held, as before this change; drop() lets both go and writes nothing.
  const c = await B.takeSlotLocks({ slug: 'acme__c', waitMs: 2000, pollMs: 20 });
  t('slot locks: a refused claim keeps the machine-wide lock', c.claimSlots({ n: 1, running: 0, write: () => ({ ok: false, out: 'locked' }) }) === false && c.machineHeld() && existsSync(machineDir), true);
  t('slot locks: no slots to claim writes nothing and lets the machine-wide lock go', c.claimSlots({ n: 0, running: 0, write: () => { throw new Error('no write wanted'); } }) && !existsSync(machineDir), true);
  c.drop();
  t('slot locks: drop lets the repo lock go', existsSync(repoDir('acme__c')), false);

  // The claim counts as running while its pass runs, and not once its pid has exited or it is too old.
  const q = (slot_claim) => ({ tickets: { 'X-1': { key: 'X-1', state: 'running' } }, slot_claim });
  t('claim: a live claim raises the running count to its floor', B.runningIn(q({ pid: process.pid, at: new Date().toISOString(), floor: 4 })), 4);
  t('claim: a batch counting itself leaves its claim out', B.runningIn(q({ pid: process.pid, at: new Date().toISOString(), floor: 4 }), null, { claim: false }), 1);
  t('claim: a dead pass\'s claim counts nothing', B.runningIn(q({ pid: Number(dead), at: new Date().toISOString(), floor: 4 })), 1);
  t('claim: one older than the limit counts nothing', B.runningIn(q({ pid: process.pid, at: new Date(Date.now() - B.SLOT_CLAIM_MAX_MS - 1000).toISOString(), floor: 4 })), 1);
  t('claim: workers started past the floor count as they are', B.runningIn({ tickets: Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`X-${i}`, { key: `X-${i}`, state: 'running' }])), slot_claim: { pid: process.pid, at: new Date().toISOString(), floor: 4 } }), 5);
  const mb = B.machineBudget({ running: 0, wanted: 5, machine: 10, queues: [{ slug: 'acme__x', q: q({ pid: process.pid, at: new Date().toISOString(), floor: 8 }) }], profiled: true });
  t("claim: the machine budget counts another batch's claimed slots as taken", mb.room, 2);
}

// ---- the real pass.mjs ----------------------------------------------------------------------
// A world for passes: a fresh DESK_HOME whose bin holds the real queue scripts beside stubs, and a
// machine profile of `machine` workers. setup-worktree takes a second, so a pass that counted the
// free slots is still starting its worker when another pass counts.
function passWorld(machine) {
  fresh();
  const W = mkdtempSync(join(T, 'pass-'));
  const bin = join(env.DESK_HOME, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(W, 'stub'));
  for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) symlinkSync(join(BIN, f), join(bin, f));
  writeFileSync(join(bin, 'setup-worktree.sh'), 'sleep 1; mkdir -p "$WT_DIR/$2"; echo "[setup-worktree] worktree=$WT_DIR/$2"; echo "[setup-worktree] branch=$3"\n');
  writeFileSync(join(bin, 'spawn-worker.sh'), 'if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1"; fi\n');
  writeFileSync(join(W, 'stub', 'claude'), "#!/bin/sh\necho '[{\"sessionId\": \"live-1\"}]'\n", { mode: 0o755 });
  writeFileSync(join(W, 'stub', 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  profile(join(W, 'machine.md'), machine);
  return W;
}
// This repo in that world: a git checkout, a config at `conc` with `borrow`, and a queue of `running`
// and `ready` tickets. With `batch`, the queue is that named batch's, and the repo is known by its
// slug so its other batches are found; `machine: false` runs with no machine profile; `prefix` starts
// the ticket keys. -> a function that runs one pass and resolves to its output.
function passRepo(W, slug, { conc = '2 / 4', running = 2, ready = 3, handoff = 0, borrow = 'on', minAvail = '0', floor, batch, machine = true, prefix = '', lockDir }) {
  const R = join(W, slug);
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(W, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
  spawnSync('git', ['init', '-q', '-b', 'main', join(R, 'repo')], { env: gitEnv });
  spawnSync('git', ['-C', join(R, 'repo'), 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
  mkdirSync(join(R, 'wt'), { recursive: true });
  const state = join(env.HOME, '.desk-autopilot', slug, ...(batch ? ['batches', batch] : []));
  mkdirSync(join(state, 'logs'), { recursive: true });
  // Where every repo's config lives, so the other pass reads this one's own number.
  const config = join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, [
    '## 0. Repo', '| Field | Value |', '|---|---|', `| GitHub repo | \`${slug.replace('__', '/')}\` |`, '| Default branch | `main` |', '',
    '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${join(R, 'repo')}\` |`, `| Worktrees directory | \`${join(R, 'wt')}\` |`, '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `autopilot-workers` | Run workers | `yes` | `yes` |', '',
    '## 3b. Cost and autonomy', '| Field | Recommended | Your setting |', '|---|---|---|', `| Autopilot worker concurrency | \`2 / 3\` | \`${conc}\` |`,
    ...(borrow ? [`| Borrow idle workers | \`off\` | \`${borrow}\` |`] : []), '',
  ].join('\n'));
  const q = batch ? namedQueue(slug, batch) : queuePath(slug);
  const tickets = {};
  for (let i = 1; i <= running; i++) tickets[`${prefix}R-${i}`] = { key: `${prefix}R-${i}`, state: 'running', session_id: 'live-1', branch: `fix/${prefix}R-${i}` };
  for (let i = 1; i <= ready; i++) tickets[`${prefix}Y-${i}`] = { key: `${prefix}Y-${i}`, state: 'triaged', open_questions: 0, branch: `fix/${prefix}Y-${i}` };
  // A ticket whose worker handed off at the end of Stage 4: its worktree on its branch, and its briefing.
  for (let i = 1; i <= handoff; i++) {
    const key = `${prefix}H-${i}`, wt = join(R, 'wt', key);
    spawnSync('git', ['-C', join(R, 'repo'), 'worktree', 'add', '-q', '-b', `fix/${key}`, wt], { env: gitEnv });
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', `${key}.json`), JSON.stringify({ ticket: key, criteria: ['AC1'], lane: 'B' }));
    tickets[key] = { key, state: 'triaged', open_questions: 0, handoff: 'pending', handoff_stage: '4b', worktree: wt, branch: `fix/${key}`, session_id: 'old-1' };
  }
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, JSON.stringify({ version: 1, batch: batch ?? slug, tickets }));
  const penv = { ...gitEnv, PATH: `${join(W, 'stub')}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: q,
    DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(W, machine ? 'machine.md' : 'no-machine.md'), WT_DIR: join(R, 'wt'),
    AUTOPILOT_MIN_AVAIL_GB: minAvail, AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_PORT_FLOOR: String(floor),
    ...(lockDir ? { DESK_LOCK_DIR: lockDir } : {}),
    ...(batch !== undefined ? { DESK_REPO_OVERRIDE: slug.replace('__', '/'), ...(batch ? { DESK_BATCH: batch } : {}) } : {}) };
  return () => new Promise((res) => {
    const c = spawn('node', [join(BIN, 'pass.mjs')], { env: penv, cwd: join(R, 'repo') });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', () => res(out));
  });
}

// AC1 through a pass: 2 / 4 with 2 running and 3 ready, the other repo live and idle, a machine of 10.
let W = passWorld(10);
repo('acme__idle', { conc: '5 / 6', share: 5 });
let out = await passRepo(W, 'acme__widgets', { floor: 45100 })();
t('pass AC1: with borrowing on it starts 2 above its own number of 2, to its cap of 4', runningIn('acme__widgets'), 4);
t('pass AC1 (issue-1747): the report says 2 workers are borrowed, the batch\'s total in words, and the machine counted after its spawns', /^borrowing: 2 workers borrowed this pass, so the batch runs 4: its own 2 \+ 2 borrowed \(machine 10: 4 running, 0 claimed by other batches\)$/m.test(out), true);

// AC8 through a pass: the same, with no Borrow idle workers row.
W = passWorld(10);
repo('acme__idle', { conc: '5 / 6', share: 5 });
out = await passRepo(W, 'acme__widgets', { borrow: null, floor: 45200 })();
t('pass AC8: borrowing off by default, it starts nothing at its own number', runningIn('acme__widgets'), 2);
t('pass AC8: and says nothing about borrowing', /borrowing/.test(out), false);

// AC5 through a pass: below the spawn gate.
W = passWorld(10);
repo('acme__idle', { conc: '5 / 6', share: 5 });
out = await passRepo(W, 'acme__widgets', { minAvail: '100000', floor: 45300 })();
t('pass AC5: below the spawn gate nothing starts', runningIn('acme__widgets'), 2);
t('pass AC5: the report names the gate', /^borrowing: nothing starts, borrowed or not: available memory .* under the 100000G spawn gate$/m.test(out), true);

// AC3 through a pass: A at 2 / 6 runs 4 (2 borrowed); B, live at 6, runs 6 and has 3 ready: the
// machine of 10 is full.
W = passWorld(10);
repo('acme__b', { conc: '6 / 6', share: 6, running: 6, ready: 3 });
out = await passRepo(W, 'acme__a', { conc: '2 / 6', running: 4, ready: 2, floor: 45400 })();
const aq = JSON.parse(readFileSync(queuePath('acme__a'), 'utf8')).tickets;
t('pass AC3: none of A\'s 4 workers is stopped', ['R-1', 'R-2', 'R-3', 'R-4'].every((k) => aq[k].state === 'running'), true);
t('pass AC3: and it starts nothing new', ['Y-1', 'Y-2'].every((k) => aq[k].state === 'triaged'), true);
t('pass AC3: its report says A is 2 above its own number and starting nothing new', /^borrowing: 2 above the batch's own number of 2, starting nothing new: no free machine slot/m.test(out), true);

// DS-2115: the machine of 2 full with one worker of each repo, A with a slot of its own free and 2 ready:
// A's pass records the full machine, and B's worker once its progress wait is escalated.
W = passWorld(2);
repo('acme__b', { conc: '2 / 2', share: 2, running: 1 });
const pass2115 = passRepo(W, 'acme__a', { conc: '2 / 2', running: 1, ready: 2, borrow: null, floor: 45420 });
const lastLine = () => JSON.parse(readFileSync(join(env.HOME, '.desk-autopilot', 'acme__a', 'passes.jsonl'), 'utf8').trim().split('\n').at(-1));
await pass2115();
t('DS-2115 pass AC3: its tickets wait on slots, the machine full with progressing workers', JSON.stringify([lastLine().running, lastLine().held_by, lastLine().slots_full]),
  '[1,{"Y-1":"slots","Y-2":"slots"},{"scope":"machine","stuck":[],"waits":["Y-1","Y-2"]}]');
const bq = JSON.parse(readFileSync(queuePath('acme__b'), 'utf8'));
const bKey = Object.values(bq.tickets).find((x) => x.state === 'running').key;
bq.tickets[bKey].waits = { progress: { since: new Date(Date.now() - 50 * 60000).toISOString(), escalated: new Date().toISOString() } };
writeFileSync(queuePath('acme__b'), JSON.stringify(bq));
await pass2115();
t('DS-2115 pass AC2: a holder flagged as not progressing is recorded, with its repo', JSON.stringify(lastLine().slots_full), JSON.stringify({ scope: 'machine', stuck: [{ key: bKey, repo: 'acme__b' }], waits: ['Y-1', 'Y-2'] }));
// The batch's own number full, below the repo's cap, with machine slots free and borrowing off.
W = passWorld(10);
await passRepo(W, 'acme__a', { conc: '2 / 3', running: 2, ready: 1, borrow: null, floor: 45430 })();
t('DS-2115 pass AC2: a full batch number is recorded', JSON.stringify([lastLine().held_by, lastLine().slots_full]), '[{"Y-1":"slots"},{"scope":"batch","stuck":[],"waits":["Y-1"]}]');

// issue-1938 AC1 and AC4: a handoff's next session above the batch's own number is a borrowed worker,
// so it waits while another batch's claim is open. A at 1 / 3 runs 1 and has a ticket handed off at
// Stage 4; B, live at 2, has 2 ready and nothing running; the machine of 4 has 3 free.
W = passWorld(4);
repo('acme__b', { conc: '2 / 4', share: 2, ready: 2 });
out = await passRepo(W, 'acme__a', { conc: '1 / 3', running: 1, ready: 0, handoff: 1, floor: 45450 })();
let hq = JSON.parse(readFileSync(queuePath('acme__a'), 'utf8')).tickets['H-1'];
t('issue-1938 AC4 the handoff does not take a slot B has first claim on', `${hq.state} ${hq.handoff}`, 'triaged pending');
t('issue-1938 AC2 the pass line names B as where the free slots go', /^borrowing: at 1 of the batch's own number of 1, starting nothing above it: the 3 free slots go first to acme\/b \(2 ready, 0 of its own 2 running\)/m.test(out), true);
// The same with B's tickets started: no claim is open, so the handoff borrows a slot and starts.
W = passWorld(4);
repo('acme__b', { conc: '2 / 4', share: 2, running: 2 });
out = await passRepo(W, 'acme__a', { conc: '1 / 3', running: 1, ready: 0, handoff: 1, floor: 45460 })();
hq = JSON.parse(readFileSync(queuePath('acme__a'), 'utf8')).tickets['H-1'];
t('issue-1938 AC4 with no claim open the handoff borrows a free slot and starts', hq.state, 'running');

// AC4: one free machine slot; A and B each at 1 / 3 with 1 running and 1 ready, so each would start
// its ticket above its own number; both passes at the same moment. Without the lock both count the
// one slot before either has recorded its worker, and both start.
W = passWorld(3);
const passA = passRepo(W, 'acme__a', { conc: '1 / 3', running: 1, ready: 1, floor: 45500 });
const passB = passRepo(W, 'acme__b', { conc: '1 / 3', running: 1, ready: 1, floor: 45600 });
const outs = await Promise.all([passA(), passB()]);
t('AC4 exactly one worker starts', runningIn('acme__a') + runningIn('acme__b'), 3);
t('AC4 the other pass says there is no free machine slot', outs.filter((o) => /starting nothing above it: no free machine slot \(machine 3: 3 running/.test(o)).length, 1);
t('AC4 the lock is released afterwards', existsSync(join(env.DESK_LOCK_DIR, 'desk-borrow.lock.d')), false);

// A repo's batches share its §3b cap, with no machine profile and borrowing off. AC1 and AC5: the
// standing batch runs 2 of a cap of 3, and X-1 has 2 ready and nothing running.
W = passWorld(10);
passRepo(W, 'acme__a', { conc: '2 / 3', running: 2, ready: 0, borrow: null, batch: null, machine: false, floor: 45700 });
out = await passRepo(W, 'acme__a', { conc: '2 / 3', running: 0, ready: 2, borrow: null, batch: 'X-1', machine: false, floor: 45800, prefix: 'X' })();
t('DS-308 pass AC1: X-1 starts 1, the one slot the standing batch leaves', runningAt(namedQueue('acme__a', 'X-1')), 1);
t('DS-308 pass AC5: the report names each batch and the running total against the cap',
  /^repo workers: 2 of the §3b cap of 3 running — batch X-1 \(this pass\) 0, the standing batch 2: starting at most 1$/m.test(out), true);

// AC2: two named batches at a cap of 1, each with 1 ready, passing at the same moment. The shared
// count is taken under the lock, so only one of them starts.
W = passWorld(10);
const passX1 = passRepo(W, 'acme__a', { conc: '1 / 1', running: 0, ready: 1, borrow: null, batch: 'X-1', machine: false, floor: 45900, prefix: 'A' });
const passX2 = passRepo(W, 'acme__a', { conc: '1 / 1', running: 0, ready: 1, borrow: null, batch: 'X-2', machine: false, floor: 46000, prefix: 'B' });
const raced = await Promise.all([passX1(), passX2()]);
t('DS-308 pass AC2: exactly one worker starts across the two batches', runningAt(namedQueue('acme__a', 'X-1')) + runningAt(namedQueue('acme__a', 'X-2')), 1);
t('DS-308 pass AC2: the other pass says nothing starts', raced.filter((o) => /^repo workers: 1 of the §3b cap of 1 running — .*: nothing starts this pass$/m.test(o)).length, 1);

// AC2 without the lock: X-1 with a running sibling batch, the lock unmakeable (its folder is a file).
// Unlocked it could count a slot another pass is counting too, so it starts nothing and says why.
W = passWorld(10);
passRepo(W, 'acme__a', { conc: '1 / 3', running: 1, ready: 0, borrow: null, batch: null, machine: false, floor: 46050 });
writeFileSync(join(W, 'not-a-dir'), '');
out = await passRepo(W, 'acme__a', { conc: '2 / 3', running: 0, ready: 2, borrow: null, batch: 'X-1', machine: false, floor: 46060, prefix: 'X', lockDir: join(W, 'not-a-dir') })();
t('DS-308 pass AC2: with a running sibling batch and no lock, X-1 starts nothing', runningAt(namedQueue('acme__a', 'X-1')), 0);
t('DS-308 pass AC2: and says the lock is why', /^repo workers: nothing starts this pass: the repo's batches share its §3b cap, and the borrow lock .* cannot be made/m.test(out), true);
t('DS-308 pass AC2: and records it as the pass\'s hold', /^the repo's shared cap: repo workers: nothing starts this pass: .*cannot be made/.test(JSON.parse(readFileSync(namedQueue('acme__a', 'X-1'), 'utf8')).pass?.held ?? ''), true);

// The same with the sibling idle (a queue on disk, nothing running, no pass): it shares nothing, so
// there is no race, and X-1 starts as it would with no sibling.
W = passWorld(10);
passRepo(W, 'acme__a', { conc: '0 / 3', running: 0, ready: 0, borrow: null, batch: null, machine: false, floor: 46070 });
writeFileSync(join(W, 'not-a-dir'), '');
out = await passRepo(W, 'acme__a', { conc: '2 / 3', running: 0, ready: 2, borrow: null, batch: 'X-1', machine: false, floor: 46080, prefix: 'X', lockDir: join(W, 'not-a-dir') })();
t('DS-308 pass AC2: with only an idle sibling and no lock, X-1 starts its 2', runningAt(namedQueue('acme__a', 'X-1')), 2);
t('DS-308 pass AC2: and says nothing about the repo\'s batches', /^repo workers:/m.test(out), false);

// AC6: only a standing batch: it starts as many as before, and says nothing about the repo's batches.
W = passWorld(10);
out = await passRepo(W, 'acme__a', { conc: '2 / 4', running: 0, ready: 3, borrow: null, batch: null, machine: false, floor: 46100 })();
t('DS-308 pass AC6: a lone standing batch starts its own number of 2', runningIn('acme__a'), 2);
t('DS-308 pass AC6: and prints no repo workers line', /repo workers/.test(out), false);

// #1359: a beat names the Claude Code session whose pass wrote it, and none outside one.
{
  const dir = join(T, 'beat-1359'), qp = join(dir, 'queue.json');
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-1359';
  B.writeBeat(dir, qp, { batch: 's1' });
  t('#1359 a beat written in a session names it', B.lastBeat(dir, qp)?.session, 'sess-1359');
  delete process.env.CLAUDE_CODE_SESSION_ID;
  B.writeBeat(dir, qp, { batch: 's1', now: Date.now() + 1000 });
  t('#1359 one written outside a session names none', B.lastBeat(dir, qp)?.session, null);
}

// #1544 AC4: borrowed slots left unused because the lock gate held tickets: the borrowing line names it.
{
  const p = { slots: 4, own: 2, borrow: 2, line: null, count: 'machine 10: 3 running, 0 claimed by other batches', machine: 10, runningAll: 3, claimed: 0 };
  t('#1544 AC4 none started: the borrowing line names the lock gate and how many it held',
    B.borrowedLine(p, { share: 2, running: 2, spawned: 0, lockHeld: 17 }), 'borrowing: 2 may be borrowed, none started: the lock gate held 17 (machine 10: 3 running, 0 claimed by other batches)');
  t('#1544 AC4 some borrowed: the line says how many were left unused and names the lock gate, counting the machine after its spawns',
    B.borrowedLine(p, { share: 2, running: 0, spawned: 3, lockHeld: 4 }), 'borrowing: 1 worker borrowed this pass, so the batch runs 3: its own 2 + 1 borrowed, 1 left unused: the lock gate held 4 (machine 10: 6 running, 0 claimed by other batches)');
  t('#1544 AC4 every borrowed slot used: the line does not name the gate',
    /lock gate/.test(B.borrowedLine(p, { share: 2, running: 0, spawned: 4, lockHeld: 4 })), false);
  t('#1544 AC4 nothing held by the gate: the line reads as before',
    B.borrowedLine(p, { share: 2, running: 2, spawned: 0, lockHeld: 0 }), 'borrowing: 2 may be borrowed, none started (machine 10: 3 running, 0 claimed by other batches)');
}

// issue-1747 comment 18:44: every line the pass prints after its spawns counts the machine after them.
{
  const p = B.borrowPlan({ on: true, share: 3, cap: 5, running: 0, wanted: 3, others: [], machine: 2 });
  t('issue-1747 18:44 a plan line with its own wording counts the machine after the pass\'s spawns',
    B.borrowedLine(p, { share: 3, running: 0, spawned: 2 }), 'borrowing: starting 2 of the 3 the batch\'s own number of 3 leaves room for: the machine is full (machine 2: 2 running, 0 claimed by other batches), and the next to free is held for this batch, which has never started one');
  t('issue-1747 18:44 with nothing spawned the plan line reads as counted',
    B.borrowedLine(p, { share: 3, running: 0, spawned: 0 }), p.line);
  t('issue-1747 18:44 the machine budget line adds the running count after the spawns',
    B.machineSpawnedLine('machine budget: 8 of the machine\'s 10 worker(s) running across every repo: starting at most 2', { all: 8, spawned: 2 }),
    'machine budget: 8 of the machine\'s 10 worker(s) running across every repo: starting at most 2; 10 running after this pass started 2 workers');
  t('issue-1747 18:44 the machine budget line is unchanged with nothing spawned', B.machineSpawnedLine('machine budget: x', { all: 8, spawned: 0 }), 'machine budget: x');
  t('issue-1747 18:44 the machine budget line is unchanged with no machine total', B.machineSpawnedLine('machine budget: none', { all: null, spawned: 2 }), 'machine budget: none');
}

// A slot is kept for another batch only for a ticket it could start: one its own spawn
// eligibility admits, and one its last pass did not hold on a running ticket's files.
{
  fresh();
  repo('acme__a', { share: 2, running: 0 });
  const tickets = {
    'Y-1': { key: 'Y-1', state: 'triaged', open_questions: 0 },
    'Y-2': { key: 'Y-2', state: 'triaged', open_questions: 0, cycle_link: 'Y-1' },
    'Y-3': { key: 'Y-3', state: 'triaged', open_questions: 0 },
    'Y-4': { key: 'Y-4', state: 'triaged', open_questions: 1 },
    'Y-5': { key: 'Y-5', state: 'parked', park: { question: 'held by orchestrator: blocked by Y-1', kind: 'hold' } },
  };
  named('acme__a', 'Y', JSON.stringify({ tickets }));
  const ready = () => B.otherBatches({ self: queuePath('acme__a'), now: NOW }).find((o) => o.batch === 'Y').ready;
  t('DS-1161 AC3 a ticket in a blocker cycle, one with a question open and a held one are not startable', ready(), 2);
  const state = join(env.HOME, '.desk-autopilot', 'acme__a', 'batches', 'Y');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'passes.jsonl'), `${JSON.stringify({ held_by: { 'Y-3': 'collision', 'Y-1': 'slots' } })}\n`);
  t('DS-1161 AC3 nor is one its last pass held on a running ticket\'s files, while one held for slots is', ready(), 1);
  mkdirSync(join(state, 'triage'), { recursive: true });
  writeFileSync(join(state, 'triage', 'Y-1.earlier.json'), '{}');
  t('DS-1864 AC3 nor is one whose last triage did not finish, which no pass starts', ready(), 0);
}

// DS-1496 AC2: a ready ticket that unblocks desk's own health takes the repo's shared slot first, from
// whichever of its batches it is in.
{
  fresh();
  repo('acme__a', { conc: '2 / 3', share: 2, running: 1, ready: 1 });
  const x1 = batchOf('acme__a', 'X-1', { running: 1, ready: 1 });
  const room = (urgent, urgentOf) => B.repoBudget({ cap: 3, batch: 'X-1', running: 1, wanted: 1, urgent,
    batches: B.otherBatches({ self: x1, now: NOW, urgentOf }).filter((o) => o.slug === 'acme__a') }).room;
  t('DS-1496 AC2 with no urgent ticket the named batch takes the tie as before', room(0, () => false), 1);
  t('DS-1496 AC2 an urgent ticket in the standing batch takes the slot', room(0, (dir, t) => t.key === 'Y-1'), 0);
  t('DS-1496 AC2 urgentOf reads the batch\'s own state directory', (() => { let seen = null; room(0, (dir) => { seen = dir; return false; }); return seen; })(),
    join(env.HOME, '.desk-autopilot', 'acme__a'));
  t('DS-1496 AC2 an urgent ticket in this batch keeps the slot against an ordinary one', room(1, () => false), 1);
}

// DS-1747: at a cap of 1, a feature batch whose supervisor went idle with every ticket done kept the only
// slot for a base fix recorded due before it idled, while its promotion PR waited on a review gate only a
// person's approval clears, so the standing batch's ready ticket never started.
{
  fresh();
  repo('acme__a', { conc: '1 / 1', share: 1, ready: 1 });
  const passAt = minsAgo(30);
  const feature = (pass) => {
    const f = batchOf('acme__a', 'F', { share: 1, baseFix: { start: { try: 1, passes: 3, since: minsAgo(200) }, running: null } });
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), tickets: { 'F-1': { key: 'F-1', state: 'done' } }, promotion: { pr: 4492 }, pass }));
  };
  const room = () => repoRoom(queuePath('acme__a'), { running: 0, wanted: 1, cap: 1 });
  const ready = () => B.otherBatches({ self: queuePath('acme__a'), now: NOW }).find((o) => o.batch === 'F').ready;
  feature({ at: passAt, idle_at: null });
  t('DS-1747 a feature batch whose last pass was not idle still keeps its slot for its base fix', `${ready()} ${room().room}`, '1 0');
  feature({ at: passAt, idle_at: passAt });
  t('DS-1747 AC1 an idle feature batch counts 0 ready', ready(), 0);
  r = room();
  t('DS-1747 AC3 so at a cap of 1 the standing batch\'s ready ticket starts this pass', r.room, 1);
  t('DS-1747 AC1 and no slot is kept for it', /kept for batch F/.test(r.line), false);
  feature({ at: passAt, idle_at: minsAgo(90) });
  t('DS-1747 AC1 an idle record from an earlier pass is not this pass\'s', ready(), 1);
  const { checkTryRed } = await import(join(BIN, 'pass', 'base-gate.mjs'));
  const { parseStateChecks } = await import(join(BIN, 'config-schema.mjs'));
  const red = (names, stateChecks = parseStateChecks(null).checks) =>
    checkTryRed(names.map((name) => ({ name, status: 'completed', conclusion: 'failure' })), { lists: { required: ['tests', ...names] }, stateChecks }).join();
  t('DS-1747 AC2 a promotion PR red only on its approval gate has no check try due', red(['protected-path approval']), '');
  t('DS-1747 AC2 nor on the desk-review verdict job, where §4 State checks is none', red(['desk-review verdict'], []), '');
  t('DS-1747 AC2 nor on a review gate the repo names in §4 State checks', red(['🔐 Review gate'], parseStateChecks(['🔐 Review gate: approval']).checks), '');
  t('DS-1747 AC2 a red check a worker can fix still gets one', red(['tests', 'protected-path approval']), 'tests');
}

// Two repos with ready work on a machine cap of 2. A freed slot goes to the repo whose last
// worker start is oldest, whichever repo's pass runs first, and every waiting pass names who it is held for.
{
  const T0 = Date.parse('2026-12-19T00:00:00Z');
  const at = (mins) => new Date(T0 + mins * 60000).toISOString();
  const other = (slug, running, last, extra = {}) => ({ slug, batch: null, live: true, running, ready: 8, share: 3, cap: 3, repoSide: 0, last, priority: 'normal', ...extra });
  const passOf = (slug, running, last, others, extra = {}) => B.borrowPlan({ on: false, share: 3, cap: 3, running, wanted: 8, machine: 2, memory: { avail: 32, start: 8 }, priority: 'normal', slug, last, others, ...extra });
  // web last started at 15:02 the day before; skills started its 2 at 00:00 and 00:30. One of skills' exits.
  let web = passOf('acme__web', 0, at(-538), [other('acme__skills', 1, at(30))]);
  let skills = passOf('acme__skills', 1, at(30), [other('acme__web', 0, at(-538))]);
  t('DS-1774 AC1 the repo that won the race (skills) holds the freed slot for the oldest start', skills.slots, 0);
  t('DS-1774 AC1 the repo with the oldest last start (web) takes it', Math.min(web.slots, 1), 1);
  t('DS-1774 AC1 borrowing on, the same', passOf('acme__skills', 1, at(30), [other('acme__web', 0, at(-538))], { on: true }).slots, 0);
  t('DS-1774 AC3 the waiting pass names the repo the slot is held for, and why',
    skills.line, 'machine slots: starting 0 of the 2 the batch\'s own number of 3 leaves room for: the free slot goes first to acme/web (8 ready, 0 of its own 3 running, last started 2026-12-18T15:02Z), below its own number with ready tickets, and the rest start once it has (machine 2: 1 running, 3 claimed by other batches)');
  t('DS-1774 AC3 desk-q is told it is a turn, not a Batch priority', skills.firstBy, 'turn');
  // The machine full: both passes wait, and each names the repo the next free slot is held for.
  web = passOf('acme__web', 0, at(-538), [other('acme__skills', 2, at(30))]);
  skills = passOf('acme__skills', 2, at(30), [other('acme__web', 0, at(-538))]);
  t('DS-1774 AC3 the full machine: the older repo\'s pass says the next slot is its own', web.line,
    'machine slots: starting 0 of the 3 the batch\'s own number of 3 leaves room for: the machine is full (machine 2: 2 running, 1 claimed by other batches), and the next to free is held for this batch, last started 2026-12-18T15:02Z, before acme/skills (8 ready, 2 of its own 3 running)');
  t('DS-1774 AC3 and the newer repo\'s pass names the older one', /^machine slots: starting 0 of the 1 .*: no free machine slot, and the next to free goes first to acme\/web \(8 ready, 0 of its own 3 running, last started 2026-12-18T15:02Z\)/.test(skills.line), true);
  t('DS-1774 a higher Batch priority still comes first, and its line says so',
    /^batch priority: /.test(passOf('acme__web', 0, at(-538), [other('acme__skills', 1, at(30), { priority: 'high' })]).line), true);
  t('DS-1774 a high repo does not wait for an older normal one', passOf('acme__skills', 1, at(30), [other('acme__web', 0, at(-538))], { priority: 'high' }).slots, 2);
  t('DS-1774 a sibling batch of the same repo is left to repoBudget', passOf('acme__skills', 1, at(30), [other('acme__skills', 0, at(-538), { batch: 'X-1' })]).slots, 2);
  t('DS-1774 a repo that never started goes first', passOf('acme__skills', 1, at(30), [other('acme__web', 0, null)]).slots, 0);
  t('DS-1774 two that never started each start their own, as before', passOf('acme__skills', 1, null, [other('acme__web', 0, null)]).slots, 2);

  // AC2: workers live 60 minutes, and every time one exits skills' pass runs before web's. Over 24
  // hours neither repo goes two worker lifetimes (120 minutes) without a start.
  const lifetime = 60;
  let workers = [{ slug: 'acme__skills', end: 30 }, { slug: 'acme__skills', end: 60 }];
  const last = { acme__skills: at(30), acme__web: at(-538) };
  const starts = { acme__skills: [0], acme__web: [0] };
  for (let guard = 0; guard < 200; guard++) {
    workers.sort((a, b) => a.end - b.end);
    const now = workers.shift().end;
    if (now > 24 * 60) break;
    for (const slug of ['acme__skills', 'acme__web']) {
      const mine = workers.filter((w) => w.slug === slug).length;
      const theirs = slug === 'acme__web' ? 'acme__skills' : 'acme__web';
      const p = passOf(slug, mine, last[slug], [other(theirs, workers.length - mine, last[theirs])]);
      const n = Math.min(p.slots, 2 - workers.length);
      for (let i = 0; i < n; i++) workers.push({ slug, end: now + lifetime });
      if (n > 0) { last[slug] = at(now); starts[slug].push(now); }
    }
  }
  const gap = (xs) => Math.max(...xs.slice(1).map((x, i) => x - xs[i]));
  t('DS-1774 AC2 web, whose pass always runs second, never waits more than 2 lifetimes for a start', gap(starts.acme__web) <= 2 * lifetime, true);
  t('DS-1774 AC2 nor does skills', gap(starts.acme__skills) <= 2 * lifetime, true);
  t('DS-1774 AC2 and both keep starting all day', [starts.acme__web.length > 10, starts.acme__skills.length > 10].join(), 'true,true');

  // A turn is a repo's: repo a runs two batches, a1 last started at 00:00 and a2 at 02:00, and repo b's
  // one batch at 01:00. Repo a started more recently than b, so the freed slot goes to b.
  const a1 = other('acme__a', 1, at(0)), a2 = other('acme__a', 0, at(120), { batch: 'A-2' }), b = other('acme__b', 0, at(60));
  t('DS-1774 AC1 repo b, older than repo a\'s newest start, takes the slot though a1\'s own stamp is older',
    Math.min(passOf('acme__b', 0, at(60), [a1, a2]).slots, 1), 1);
  t('DS-1774 AC1 and a1\'s pass, running first, holds it for b', passOf('acme__a', 1, at(0), [a2, b]).slots, 0);
  t('DS-1774 AC1 a2\'s pass holds it for b too', passOf('acme__a', 0, at(120), [a1, b]).slots, 0);
  t('DS-1774 AC1 an idle sibling\'s start still counts for its repo', passOf('acme__a', 1, at(0), [{ ...a2, live: false }, b]).slots, 0);
  t('DS-1774 AC1 a1\'s line names repo a\'s newest start against b\'s',
    /goes first to acme\/b \(8 ready, 0 of its own 3 running, last started 2026-12-19T01:00Z\)/.test(passOf('acme__a', 1, at(0), [a2, b]).line), true);

  // AC3 where the memory ceiling binds and the worker count does not: the hold is kept, and said.
  const tight = (o) => passOf('acme__skills', 1, at(30), [other('acme__web', 0, at(-538), { ready: 1 })], { machine: 3, ...o });
  t('DS-1774 AC1 by worker count alone the newer repo starts its one free slot', tight({}).slots, 1);
  t('DS-1774 AC1 with memory for only one more, it holds that one for the older repo', tight({ roomCap: 1 }).slots, 0);
  const memWeb = passOf('acme__web', 0, at(-538), [other('acme__skills', 1, at(30))], { roomCap: 0 });
  t('DS-1774 AC3 the memory ceiling full: the older repo\'s pass names itself', /: the machine's memory ceiling is full \(machine 2: 1 running, 2 claimed by other batches\), and the next to free is held for this batch, last started 2026-12-18T15:02Z/.test(memWeb.line), true);
  t('DS-1774 AC3 and its next names the repo', memWeb.next, 'the next free machine slot is held for this batch (acme/web)');
  t('DS-1774 AC3 the newer repo\'s next names the older', tight({ roomCap: 0 }).next, 'the next free machine slot is held for acme/web (last started 2026-12-18T15:02Z)');
  // AC3 where the claims cannot be counted, borrowing off or on: said, as held for no repo in turn.
  const lockNext = 'the next free machine slot is held for no repo in turn: the machine lock was busy, so the waiting repos cannot be counted';
  t('DS-1774 AC3 borrowing off, uncounted, the plan still says who the slot is held for', passOf('acme__skills', 1, at(30), [], { lock: 'the machine lock was busy' }).next, lockNext);
  t('DS-1774 AC3 borrowing on, uncounted, the same', passOf('acme__skills', 1, at(30), [], { lock: 'the machine lock was busy', on: true }).next, lockNext);
  t('DS-1774 AC3 an unreadable queue is named', passOf('acme__skills', 1, at(30), [{ slug: 'acme__web', batch: null, error: 'bad json' }], { on: true }).next,
    'the next free machine slot is held for no repo in turn: another repo\'s queue cannot be read (bad json), so the waiting repos cannot be counted');

  // decideSlots adds it to the machine budget line wherever that budget leaves the pass short.
  const { decideSlots } = await import(join(BIN, 'pass', 'eligibility.mjs'));
  const snap = (o) => decideSlots({
    borrowOn: false, concurrency: 3, cap: 3, running: 0, spawnable: 2, others: [], machineCap: 2, memory: { avail: 32, start: 8 }, spawnHeld: null, lockWhy: null,
    ownBaseFix: 0, auditWorkers: 0, baseWanted: false, machineProfiled: true, repoCaps: { acme__skills: 3 }, repoBatches: [], batch: null, maintHold: false,
    slug: 'acme__web', lastStart: at(-538), priority: 'normal',
    otherRepos: [{ slug: 'acme__skills', batch: null, q: { tickets: { x: { key: 'x', state: 'running' } } } }], ...o,
  })[0];
  const ceilinged = snap({ machineCeiling: 10, weight: { gb: 6, set: true }, repoWeights: { acme__skills: 6 }, others: [other('acme__skills', 1, at(30))] });
  t('DS-1774 AC3 decideSlots: the memory ceiling binds and nothing starts', ceilinged.slots, 0);
  t('DS-1774 AC3 decideSlots: the machine budget line names the repo the next slot is held for', ceilinged.machineLine.endsWith('so nothing starts this pass; the next free machine slot is held for this batch (acme/web)'), true);
  const unlocked = snap({ lockWhy: 'the machine lock was busy', otherRepos: [{ slug: 'acme__skills', batch: null, q: { tickets: { x: { key: 'x', state: 'running' }, y: { key: 'y', state: 'running' } } } }] });
  t('DS-1774 AC3 decideSlots: counted without the lock, the line says the slot is held for no repo in turn', unlocked.machineLine.endsWith(`(counted without the lock: the machine lock was busy); ${lockNext}`), true);
  t('DS-1774 AC3 decideSlots: with room, the line adds nothing', /held for/.test(snap({ otherRepos: [] }).machineLine), false);

  // The base worker's recount under the lock (start-basefix.mjs sharedRoom) waits with machineWait: it
  // names the repo too, whichever budget binds, though the unlocked count found room.
  const { machineWait } = await import(join(BIN, 'pass', 'eligibility.mjs'));
  const held = 'the next free machine slot is held for this batch (acme/web)';
  const baseFull = snap({ machineCap: 1, spawnable: 0, baseWanted: true });
  t('DS-1774 AC3 base recount: the worker count full, no room', baseFull.machine.room, 0);
  t('DS-1774 AC3 base recount: the wait names the repo the next slot is held for', machineWait(baseFull), `${baseFull.machine.line}; ${held}`);
  const baseMem = snap({ spawnable: 0, baseWanted: true, machineCeiling: 10, weight: { gb: 6, set: true }, repoWeights: { acme__skills: 6 }, others: [other('acme__skills', 1, at(30))] });
  t('DS-1774 AC3 base recount: the memory ceiling full, its line binds and names the repo', [baseMem.machine.room <= 0, machineWait(baseMem).startsWith(baseMem.machine.line), machineWait(baseMem).endsWith(held)].join(), 'true,true,true');
  t('DS-1774 AC3 base recount: with no next, the budget line alone', machineWait({ machine: { line: 'machine budget: x' }, plan: {} }), 'machine budget: x');
}

console.log(fails ? `${fails} FAILED` : 'all borrow checks passed');
process.exit(fails ? 1 : 0);
