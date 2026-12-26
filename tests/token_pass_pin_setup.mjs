// The fixture test_token_pass_pin.mjs, test_token_pass_base.mjs and test_token_pass_slots.mjs run pass.mjs against: a repo pinned to Token Pass.
// The real pass.mjs against a local stand-in for Vercel's credits read (vercel-gateway.mjs) and a stub
// spawn-worker.sh that asks the real worker policy, as the real one does, and records what it was given.
// A throwaway HOME: nothing reads this computer's subscriptions, and nothing reaches Vercel or OpenCode.
import { TPFX, startGateway } from './vercel-gateway.mjs';
import { scratch } from './scratch.mjs';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export let fails = 0;
export const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
export const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
export const T = scratch('desk-tp-pin-');
export const TP = 'vercel-token-pass';
export const [TP_MODEL, GO_MODEL] = [`${TP}/zai/glm-5.3`, 'opencode-go/kimi-k3.1-pro'];
export const H = join(T, 'home'), deskHome = join(T, 'deskhome'), root = join(T, 'config'), usage = join(T, 'usage'), repo = join(T, 'repo'), stub = join(T, 'stub');
export const slug = 'acme__widgets';
export const state = join(H, '.desk-autopilot', slug), QF = join(deskHome, 'repos', slug, 'queue.json'), CONFIG = join(root, 'repos', slug, 'config.md');
export const CALLS = join(T, 'calls');
// The sessions `claude agents` lists, and, while it exists, a preflight refused at the usage
// limit, on the one model it names or, empty, on any.
export const LIVE = join(T, 'live.json'), REFUSE = join(T, 'preflight-limit');
for (const d of [join(H, '.claude'), join(deskHome, 'bin'), dirname(QF), dirname(CONFIG), usage, stub, join(T, 'locks'), join(T, 'wt')]) mkdirSync(d, { recursive: true });
export const env = { ...process.env, AUTOPILOT_LOCK_QUEUE: 'off', HOME: H, DESK_HOME: deskHome, DESK_CONFIG_ROOT: root, DESK_CONFIG: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_LOCK_DIR: join(T, 'locks'),
  DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_USAGE_DIR: usage, DESK_QUEUE: QF, DESK_AUTOPILOT_STATE: state, DESK_OPENCODE_USAGE_URL: 'http://127.0.0.1:9/', WT_DIR: join(T, 'wt'),
  GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${stub}:${process.env.PATH}`,
  AUTOPILOT_MIN_AVAIL_GB: '0', AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_PORT_FLOOR: '47900' };
delete env.CLAUDE_CONFIG_DIR;

for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) symlinkSync(join(BIN, f), join(deskHome, 'bin', f));
writeFileSync(join(deskHome, 'bin', 'setup-worktree.sh'), 'mkdir -p "$WT_DIR/$2"; echo "[setup-worktree] worktree=$WT_DIR/$2"; echo "[setup-worktree] branch=$3"\n');
writeFileSync(join(deskHome, 'bin', 'spawn-worker.sh'), `model="$(node "${BIN}/worker-policy.mjs" "$@" </dev/null)" || { echo "[preflight] FAILED"; exit 1; }
how="\${AUTOPILOT_START_STAGE:+stage \$AUTOPILOT_START_STAGE}\${AUTOPILOT_TASK:+task}\${AUTOPILOT_RESUME:+resume}"
printf '%s|%s|%s|%s\\n' "$1" "$([ "$3" = preflight ] && echo preflight || echo "\${how:-start}")" "$model" "\${AUTOPILOT_GO_KEY-}" >> "${CALLS}"
if [ "$3" = preflight ] && [ -e "${REFUSE}" ] && { [ ! -s "${REFUSE}" ] || [ "$(cat "${REFUSE}")" = "$model" ]; }; then echo "[preflight] cost=unknown turns=unknown"; echo "[preflight] usage-limit: the account is at its usage limit (used up)"; echo "[preflight] FAILED"; exit 1; fi
if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1"; fi\n`);
writeFileSync(LIVE, '[]');
writeFileSync(join(stub, 'claude'), '#!/bin/sh\ncase "$1" in agents) cat "' + LIVE + '" ;; auth) echo \'{"loggedIn":true,"email":"me@example.com"}\' ;; esac\n');
writeFileSync(join(stub, 'gh'), '#!/bin/sh\ncase "$*" in *"pr view"*) echo \'{"state":"OPEN","headRefOid":"0000000000000000000000000000000000000009"}\' ;; esac\nexit 0\n');
for (const f of ['claude', 'gh']) chmodSync(join(stub, f), 0o755);
writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
spawnSync('git', ['init', '-q', '-b', 'main', repo], { env });
spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env });
writeFileSync(CONFIG, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${repo}\` |`, `| Worktrees directory | \`${join(T, 'wt')}\` |`, '',
  '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `autopilot-workers` | Run workers | `yes` | `yes` |',
  '| `opencode-go` | The OpenCode Go models that may be sent repo content | `no` | `kimi-k3.1-pro eu zero-retention` |',
  `| \`${TP}\` | The Token Pass models that may be sent repo content | \`no\` | \`zai/glm-5.3 us zero-retention\` \`zai/glm-5.2 us zero-retention\` |`, '',
  '## 3b. Cost and autonomy', '| Field | Recommended | Your setting |', '|---|---|---|', '| Autopilot worker concurrency | `9 / 9` | `9 / 9` |', '| Worker models | `default` | `default finder=haiku text=haiku` |','| Usage pacing headroom (points) | `5` | `off` |', ''].join('\n'));
export const key = (name, text) => { const p = join(T, name); writeFileSync(p, `${text}\n`, { mode: 0o600 }); return p; };
export const tpKey = key('tp.key', 'vck-pin'), goKey = key('go.key', 'sk-go');
writeFileSync(env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |
|---|---|---|---|
| claude | default | ~/.claude | default |
| ${TP} | tp | ${tpKey} | unused |
| opencode-go | plus | ${goKey} | unused |

## Vercel Token Pass

| Name | Account | Plan | Model |
|---|---|---|---|
| tp | - | - | ${TP_MODEL} |

## OpenCode Go

| Name | Account | Plan | Model |
|---|---|---|---|
| plus | - | Go Plus | ${GO_MODEL} |

## Repos

| Repo | Coding | Reviews |
|---|---|---|
| ${slug} | ${TP} tp | - |
`);
// The Go model's bench result and plan, which give its allowance.
export const plans = join(usage, 'plans.json');
writeFileSync(plans, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go Plus', price: 40, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
  windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: GO_MODEL }] }] }));
export const arm = (a, model) => ({ arm: a, model, ran: ['t1'], accepted: 1, rejected: 0, failed: 0, gbp_per_task: 1 });
writeFileSync(join(usage, 'bench-results.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), report: '/r.md', plans, baseline: 'opus', arms: [arm('opus', 'opus'), arm('go', GO_MODEL)] })}\n`);

export const credits = { pin: TPFX.active }, standard = [];
export const { server, url } = await startGateway({ keys: { pin: 'vck-pin' }, credits, standard });
env.DESK_TEST_VERCEL_GATEWAY_URL = url;
// What the last pass said.
export let out = '';
export const pass = () => new Promise((done) => { execFile('node', [join(BIN, 'pass.mjs')], { env, cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 }, (_e, stdout, err) => { out = `${stdout}${err}`; done(out); }); });
export let machineRows = '';
export const setMachineRows = (rows) => { machineRows = rows; };
export const fallback = (on, order = 'go') => writeFileSync(env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${machineRows}| \`vendor-fallback\` | \`${on}\` | x |\n| \`vendor-fallback-order\` | \`${order}\` | x |\n`);
// Pinned to the worker-model lever's baseline, as tickets are while it is on trial.
export const NEW = (k) => ({ key: k, state: 'triaged', open_questions: 0, branch: `fix/${k}`, levers: { set: [], values: { 'worker-model': 'config' }, at: '2026-12-20T00:00:00.000Z' } });
export const queue = () => JSON.parse(readFileSync(QF, 'utf8'));
export const add = (k) => { const q = queue(); q.tickets[k] = NEW(k); writeFileSync(QF, JSON.stringify(q)); };
export const world = (on, answer) => {
  for (const p of [state, CALLS]) rmSync(p, { recursive: true, force: true });
  for (const d of ['logs', 'workers']) mkdirSync(join(state, d), { recursive: true });
  fallback(on); credits.pin = TPFX[answer];
  writeFileSync(QF, JSON.stringify({ version: 1, batch: slug, tickets: { 'Y-1': NEW('Y-1') } }));
};
export const calls = (k) => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n').filter((l) => l.startsWith(`${k}|`)).map((l) => l.slice(k.length + 1)) : []);
export const started = (k) => [queue().tickets[k].state, queue().tickets[k].login?.go?.name ?? null];
export const on = (model, file) => [`preflight|${model}|${file}`, `start|${model}|${file}`];

// Tickets as an earlier session on `login` left them, each waiting for the session `next` names, asked of the
// real worker policy.
export const own = (login) => ({ name: 'default', config_dir: null, ...login });
export const TP_LOGIN = own({ go: { n: 2, name: 'tp', key_file: tpKey, model: TP_MODEL, label: '#2 Token Pass' } });
export const GO_LOGIN = own({ go: { n: 3, name: 'plus', key_file: goKey, model: GO_MODEL, label: '#3 Go Plus' } });
export const CX_LOGIN = own({ codex: { name: 'cx' } });
export const HANDOFF = { handoff: 'pending', handoff_stage: '4b' };
export const FIX = { fix: { pr: 9, try: 1, of: 2, kind: 'checks', what: 'red: tests', checks: [{ name: 'tests', url: null }] } };
export const RESUME = { resume: 'usage', resume_why: 'its credit reset' };
export const later = async (answer, rows, then = () => {}) => {
  world('on', answer);
  mkdirSync(join(state, 'handoffs'), { recursive: true });
  const tickets = {};
  for (const [k, [login, next]] of Object.entries(rows)) {
    const wt = join(T, 'wt', k);
    if (!existsSync(wt)) spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', `fix/${k}`, wt], { env });
    writeFileSync(join(state, 'handoffs', `${k}.json`), JSON.stringify({ ticket: k, criteria: ['AC1: it works'] }));
    tickets[k] = { ...NEW(k), lane: 'A', worktree: wt, session_id: `sid-${k}`, model: login.go?.model ?? 'opus', login, ...next };
  }
  writeFileSync(QF, JSON.stringify({ version: 1, batch: slug, tickets }));
  then();
  await pass();
};
export const about = (k) => out.split('\n').filter((l) => l.includes(k));
export const went = (k, how, model, file, name) => {
  const want = ['running', [`preflight|${model}|${file}`, `${how}|${model}|${file}`]];
  t(`DS-1932 ${name}`, [queue().tickets[k].state, calls(k)], want);
  if (queue().tickets[k].state !== 'running') console.log(about(k).join('\n'));
};
export const stayed = (k, state_, why, name) => t(`DS-1932 ${name}`, [queue().tickets[k].state, calls(k), why.test(out) || about(k)], [state_, [], true]);

export const RESET = Date.parse(TPFX.exhausted.token_pass.resets_at) / 1000;
export const ONE = { concurrency: 1 };

// `number` is the batch's own number of workers; each row's worktree is there, as its worker left it.
export const PAUSED = { ...RESUME, usage_paused: { type: `credit:${TP}`, resets_at: RESET }, stage: '4' };
export const crowd = async (answer, number, rows, extra = {}, live = []) => {
  await later(answer, rows, () => {
    const q = queue();
    writeFileSync(QF, JSON.stringify({ ...q, concurrency: number, tickets: { ...q.tickets, ...extra } }));
    writeFileSync(LIVE, JSON.stringify(live.map((sessionId) => ({ sessionId, pid: 999999 }))));
  });
};
export const runningNow = () => Object.values(queue().tickets).filter((x) => x.state === 'running').length;

export const finish = (k) => { const q = queue(); q.tickets[k].state = 'done'; writeFileSync(QF, JSON.stringify(q)); };

// Whether the queue held a slot claim at any time while `run`'s pass ran: the pass clears its own as it ends.
export const claims = async (run) => {
  let seen = false;
  const watch = setInterval(() => { try { seen ||= !!queue().slot_claim; } catch { /* between writes */ } }, 3);
  await run();
  clearInterval(watch);
  return seen;
};

// What another repo and a sibling batch, each wanting 3 workers on a machine and a repo of 3, may start beside
// this batch by the real counts of its queue: the slots it is ready to fill, and the slots left to each.
export const beside = () => JSON.parse(spawnSync('node', ['--input-type=module', '-e', `import { borrowPlan, otherBatches, repoBudget } from ${JSON.stringify(join(BIN, 'borrow.mjs'))};
const others = otherBatches({ self: '/none' }), last = new Date().toISOString();
const plan = borrowPlan({ on: true, share: 3, cap: 9, running: 0, wanted: 3, others, machine: 3, slug: 'acme__other', last });
console.log(JSON.stringify([others[0].live, others[0].ready, plan.slots, repoBudget({ batch: 'sibling', running: 0, wanted: 3, last, cap: 3, batches: others }).room]));`], { env, encoding: 'utf8' }).stdout);

export const claimT = (name, got, want) => { const was = fails; t(`DS-1762 ${name}`, got, want); if (fails > was) console.log(out); };

// Ends the suite: the stand-in stopped, and what failed counted.
export function end() {
  server.close();
  if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
  console.log('all checks passed');
}
