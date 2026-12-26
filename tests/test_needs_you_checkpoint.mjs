// suite: needs-you checkpoint: approving an interrupted Codex build's checkpoint, and its item
// layer: L2
// covers: desk/bin/needs-you-checkpoint.mjs desk/bin/checkpoint.mjs desk/bin/codex-attempt.mjs desk/bin/needs-you.mjs
// A scratch repo with one interrupted build's worktree, its queue, config and subscriptions under a
// throwaway HOME. The answers go through needs-you.mjs record and the real queue.mjs; no worker, provider
// or GitHub is reached.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('needs-you-checkpoint-');
const H = join(T, 'home');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CLAUDE_CONFIG_DIR$|CODEX_HOME$)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md') });
for (const d of [process.env.DESK_LOCK_DIR, join(H, '.claude'), join(H, '.codex'), join(H, '.claude-logins', 'work'), join(H, '.claude-logins', 'spare')]) mkdirSync(d, { recursive: true });
const subscriptions = (coding, more = '') => writeFileSync(process.env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n'
  + '| `claude` | `work` | `~/.claude-logins/work` | `default` |\n| `claude` | `spare` | `~/.claude-logins/spare` | `unused` |\n| `codex` | `pro` | `~/.codex` | `default` |\n' + more
  + (coding ? `\n| Coding default |\n|---|\n| \`${coding}\` |\n` : ''));
subscriptions('codex pro');

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const commit = (dir, file) => { writeFileSync(join(dir, file), `${file}\n`); git(dir, 'add', file); git(dir, 'commit', '-q', '-m', file); return git(dir, 'rev-parse', 'HEAD'); };
const slug = 'acme__shop', root = join(T, 'shop'), state = join(H, '.desk-autopilot', slug), queue = join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(root);
git(root, 'init', '-q', '-b', 'main');
git(root, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
const base = commit(root, 'a.txt');
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
const config = (handle) => writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | \`${handle}\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n');
config('owner');
for (const d of [join(state, 'workers'), join(process.env.DESK_HOME, 'repos', slug)]) mkdirSync(d, { recursive: true });

const NY = await import('../desk/bin/needs-you.mjs');
const { approveCheckpoint, approvalArgs, interruptedPark, recipientFor } = await import('../desk/bin/needs-you-checkpoint.mjs');
const { checkpointRefusal } = await import('../desk/bin/checkpoint.mjs');
const { interruptedQuestion, refusedQuestion, resumeRefusedLine, takenOver } = await import('../desk/bin/codex-attempt.mjs');
const { HOLD, workerHold } = await import('../desk/bin/worker-policy.mjs');

// A pid no process has, so the wrapper's group reads as gone.
const GONE = 2147480000;
let n = 0;
// The interrupted build as the pass parks it, in a worktree of its own one commit past the base.
const world = (over = {}, { pid = true } = {}) => {
  const key = `DS-${++n}`, branch = `feat/${key}-x`, worktree = join(T, `wt-${key}`);
  git(root, 'worktree', 'add', '-q', '-b', branch, worktree, 'main');
  const head = commit(worktree, 'b.txt');
  if (pid) writeFileSync(join(state, 'workers', `${key}.pid`), `${GONE} sid-${n}\n`);
  const tk = { key, lane: 'A', state: 'parked', branch, worktree, session_id: `sid-${n}`, worker_head: { sha: head, at: '2026-12-01T00:00:00.000Z' }, login: { name: 'work', codex: { n: 3, name: 'pro', label: '#3 Codex' } }, ...over };
  tk.park = { question: interruptedQuestion(tk), since: new Date(Date.now() - 3_600_000).toISOString(), ...over.park };
  writeFileSync(queue, j({ version: 1, batch: 'shop-batch', concurrency: 1, tickets: { [key]: tk } }));
  return { key, worktree, branch, head, tk };
};
const text = () => readFileSync(queue, 'utf8');
const row = (key) => JSON.parse(text()).tickets[key];
const record = (key, action, said = '', more = {}) => NY.record({ word: 'shop', ticket: key, action, text: said, ...more });
const itemOf = (key) => NY.collect({ word: 'shop', reads: null }).items.find((i) => i.t.key === key);

// ---- AC3: the item offers the approval, first, and says what it does
{
  const w = world();
  const item = itemOf(w.key);
  t('AC3 the item is a parked one that recommends approving for the login the build started from', j([item?.kind, item?.actions[0][0]]), j(['parked', 'approve work']));
  const why = item?.actions[0][1] ?? '';
  t('AC3 it says what approving does, and when it is refused', ['one new session on work', 'given nothing else of the interrupted one', 'uncommitted work', 'lasts 24 hours'].filter((s) => !why.includes(s)).join(), '');
  t('AC3 a fresh build, a drop and a not-now stay on offer', item?.actions.slice(1).map(([a]) => a).join(), 'resume,drop,not-now');
  t('AC3 the listed line shows it', NY.listText(NY.collect({ word: 'shop', reads: null })).includes('1. approve work (recommended: '), true);
}
t('AC3 every park of a held Codex build takes an approval', j([interruptedQuestion, (k) => refusedQuestion(k, 'it expired'), resumeRefusedLine].map((q) => {
  const k = { key: 'DS-0', state: 'parked', session_id: 's', login: { codex: { name: 'pro' } }, resume: 'pending' };
  return interruptedPark({ ...k, park: { question: q(k) } });
})), j([true, true, true]));
t('AC3 a refused checkpoint\'s park reads as two sentences', refusedQuestion({ key: 'DS-0' }, 'it expired').includes('was not used: it expired. No session was started'), true);
{
  const k = { key: 'DS-0', state: 'parked', session_id: 's', login: { codex: { name: 'pro' } } };
  const park = { question: interruptedQuestion(k) };
  t('AC3 a question of its own, a Claude build, a running one and an unfinished fix try take none', j([{ ...k, park: { question: 'Which colour?' } }, { ...k, park, login: { name: 'work' } }, { ...k, park, state: 'running' }, { ...k, park, fix: { try: 1 } }].map(interruptedPark)), j([false, false, false, false]));
}

// ---- AC1: approving records the checkpoint and queues the ticket to resume
{
  const w = world();
  const from = Date.now();
  const res = record(w.key, 'approve work', '12 of 12 suites pass');
  const got = row(w.key), c = got.checkpoint ?? {};
  t('AC1 the approval is taken', res.ok ? '' : res.line, '');
  t('AC1 it records the last session, branch, full head and base, stage and test summary', j([c.session, c.branch, c.head, c.base, c.stage, c.tests]), j([w.tk.session_id, w.branch, w.head, base, '3', '12 of 12 suites pass']));
  t('AC1 it records who approved it, for whom, and when it ends', j([c.approved?.by, c.approved?.to, Date.parse(c.approved?.at) >= from, Date.parse(c.approved?.expires_at) - Date.parse(c.approved?.at)]), j(['owner', 'work', true, 86_400_000]));
  t('AC1 the ticket is queued to resume, its session and branch kept', j([got.state, got.resume, got.park, got.session_id, got.branch]), j(['triaged', 'pending', null, w.tk.session_id, w.branch]));
  t('AC1 the check a start makes of it holds for that login', checkpointRefusal(got, { owner: 'owner', to: 'work', held: null }), null);
  // The real start check (worker-policy.mjs), which every start on a Codex repo goes through.
  Object.assign(process.env, { DESK_QUEUE: queue, DESK_CONFIG: join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md') });
  const start = (x, name = 'work') => workerHold({ AUTOPILOT_LOGIN_DIR: join(H, '.claude-logins', name), AUTOPILOT_MODEL: 'opus', ...x }, { login: null, codex: { dir: join(H, '.codex') } }, () => null, w.key);
  t('AC1 the start check lets that login, and no other, start it on a repo that codes on Codex', j([start({ AUTOPILOT_PREFLIGHT: '1' }), start({ AUTOPILOT_PREFLIGHT: '1' }, 'spare')]), j([null, HOLD]));
  writeFileSync(queue, j({ version: 1, tickets: { [w.key]: { ...got, state: 'running', session_id: 'sid-new', login: null, checkpoint: null, checkpoint_from: takenOver(got, 'sid-new', null) } } }));
  t('AC1 and its Stage 3 start, once the checkpoint is spent on it', start({ AUTOPILOT_START_STAGE: '3' }), null);
  for (const k of ['DESK_QUEUE', 'DESK_CONFIG']) delete process.env[k];
  t('AC1 a second approval finds nothing to approve', record(w.key, 'approve work').ok, false);
}
{
  const w = world();
  const { code } = NY.run(['record', 'shop', w.key, 'approve', 'work']);
  t('AC1 from the command line, with no summary, it says the tests were not run', j([code, row(w.key).checkpoint?.tests]), j([0, 'not run at this commit']));
}
t('AC1 the recipient is the action\'s own, or the text\'s first word', j([approvalArgs('work', 'all pass'), approvalArgs(undefined, 'work all pass'), approvalArgs(undefined, '')]),
  j([{ to: 'work', tests: 'all pass' }, { to: 'work', tests: 'all pass' }, { to: '', tests: '' }]));

// ---- AC2: each refusal says why and leaves the queue file as it was
const refuses = (what, says, { over, opts, edit = () => {}, action = 'approve work', said = '', more } = {}) => {
  const w = world(over, opts);
  edit(w);
  const before = text();
  const res = record(w.key, action, said, more);
  t(`AC2 ${what} is refused, saying why`, !res.ok && res.line.includes(says) ? says : res.line, says);
  t(`AC2 ${what} changes nothing`, text() === before, true);
};
refuses('a head moved since the session ended', 'its branch has moved to', { edit: (w) => commit(w.worktree, 'late.txt') });
refuses('uncommitted work', 'its worktree holds 1 uncommitted file(s)', { edit: (w) => writeFileSync(join(w.worktree, 'new.txt'), 'x') });
refuses('a session nothing says has ended', 'its last session is not known to have ended', { opts: { pid: false } });
refuses('a worktree on another branch', 'not its branch', { edit: (w) => git(w.worktree, 'checkout', '-q', '-b', `other-${w.key}`) });
refuses('a worktree that is gone', 'no longer exists', { edit: (w) => rmSync(w.worktree, { recursive: true }) });
refuses('no recipient', 'approve names who may take it: approve work', { action: 'approve' });
refuses('a login the pass does not run on, on a repo that codes on Codex', 'new sessions here start on work, not spare', { action: 'approve spare' });
refuses('a test summary of two lines', 'no test summary of one line', { said: 'one\ntwo' });
refuses('the decider', 'only a person approves a checkpoint', { more: { by: 'decider' } });
{
  const w = world();
  const calls = [];
  const approve = (reads) => approveCheckpoint({ slug, stateDir: state, q: {} }, w.tk, { to: 'work', queue: (args) => { calls.push(args); return { ok: true, out: '' }; }, reads: { rows: () => [], users: () => [], ...reads } });
  const live = approve({ rows: () => [{ pid: 71, ppid: 1, pgid: 71, args: `codex-worker --session-id ${w.tk.session_id}` }] });
  t('AC2 a process still running the session refuses it', live.line.includes(`pid 71 still runs session ${w.tk.session_id}`), true);
  t('AC2 so does one working in its worktree', approve({ users: () => [{ pid: 72 }] }).line.includes('pid 72 works in its worktree'), true);
  t('AC2 neither runs a queue command', calls.length, 0);
}
// A pass or another answer changed the ticket after the approval read it: the real queue.mjs refuses the write.
for (const [field, change] of [['state', { state: 'running' }], ['session_id', { session_id: 'sid-later' }], ['park.since', { park: { question: 'later', since: '2026-12-02T00:00:00.000Z' } }]]) {
  const w = world();
  writeFileSync(queue, j({ version: 1, batch: 'shop-batch', concurrency: 1, tickets: { [w.key]: { ...w.tk, ...change } } }));
  const before = text();
  const run = (args) => { const r = spawnSync('node', [join(import.meta.dirname, '../desk/bin/queue.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: queue } }); return { ok: r.status === 0, out: r.stderr || r.stdout }; };
  const res = approveCheckpoint({ slug, stateDir: state, q: {} }, w.tk, { to: 'work', queue: run, reads: { rows: () => [], users: () => [] } });
  t(`AC2 a ticket whose ${field} moved on since it was read is refused, saying so`, !res.ok && res.line.includes(`${w.key}'s ${field} is `) ? '' : res.line, '');
  t(`AC2 a ticket whose ${field} moved on is left as it is`, text() === before, true);
}
{
  config('');
  refuses('no GitHub handle', 'GitHub handle is not set');
  config('owner');
}

// ---- who the item names: the login a new session starts on
{
  const k = { login: { name: 'own', codex: { name: 'pro' } } }, ran = { slug, q: { pass: { login: 'spare' } } };
  const names = () => j([recipientFor(ran, k), recipientFor({ slug, q: {} }, k)]);
  t('AC1 a repo that codes on Codex names the login its last pass ran on, else the one the build\'s start recorded', names(), j(['spare', 'own']));
  subscriptions(null);
  t('AC1 a repo on a Claude subscription names its login', names(), j(['work', 'work']));
  refuses('a login new sessions do not start on', 'new sessions here start on work, not spare', { action: 'approve spare' });
  // A repo on a Token Pass subscription whose credit is used up, as pass.mjs records it.
  subscriptions('vercel-token-pass tp', `| \`vercel-token-pass\` | \`tp\` | \`${join(H, 'tp.key')}\` | \`default\` |\n`);
  t('AC1 a repo on a Token Pass subscription names it', names(), j(['tp', 'tp']));
  const soon = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
  const spent = (until, name = 'tp') => (w) => writeFileSync(queue, j({ version: 1, batch: 'shop-batch', concurrency: 1, pass: { pin_held: { name, why: 'at its credit limit', until } }, tickets: { [w.key]: w.tk } }));
  const far = soon(72);
  refuses('a subscription out of credit for longer than an approval lasts', `approve it within 24 hours of its reset at ${far}`, { action: 'approve tp', edit: spent(far) });
  refuses('a subscription held with no known end', 'approve it once it takes work again', { action: 'approve tp', edit: spent(null) });
  const item = itemOf(`DS-${n}`);
  t('AC3 its item then says what approving does and why not yet, and does not recommend it', j([item.actions[0].slice(0, 2), ['one new session on tp', 'Not yet: no session can start on tp now (at its credit limit)'].every((s) => item.actions[0][2].includes(s))]), j([['approve tp', null], true]));
  for (const [what, edit, says] of [['whose credit resets within the approval', spent(soon(5)), 'after tp resets at '], ['whose reset has passed', spent(soon(-1)), 'with a free slot starts'], ['while another is held', spent(null, 'old'), 'with a free slot starts']]) {
    const w = world();
    edit(w);
    const res = record(w.key, 'approve tp');
    t(`AC1 a subscription ${what} takes the approval, saying when it starts`, res.ok && res.line.includes(says) ? says : res.line, says);
  }
  rmSync(process.env.DESK_SUBSCRIPTIONS);
  t('AC1 with no subscriptions file it names the login its last pass ran on, else the build\'s', names(), j(['spare', 'own']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
