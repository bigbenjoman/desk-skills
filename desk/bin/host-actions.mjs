// Host actions: a fixed registry of privileged handlers desk ships, each { id, capability, params,
// bins, timeoutMs, run }, that a worker may ask the pass to run for it in place of parking
// for the person. Config §4 Host actions only switches a handler on for a repo, by its id: it never
// supplies command text, and an id this registry does not hold is refused when config is read.
//
// A worker asks with a park naming the handler and its parameters as one JSON object,
// `host action <id> {"name": "value"}`, beside nothing but the steps it did not reach. The pass checks
// each parameter against the handler's schema, so nothing the worker wrote but those values reaches
// the handler, and logs the request with the capability the handler's definition gives, never one the
// request states. A handler's `run(params)` returns { bin, args, env? }: the process is spawned with
// no shell, so each parameter is one argv item whatever characters it holds; `bin` must be one of the
// binaries the definition names, resolved on a fixed system path; a `node` handler runs only a script
// inside desk's own installed code (DESK_CODE); the working directory is a fresh one the pass owns; and
// the environment is the fixed path, HOME and what the handler adds, so NODE_OPTIONS, NODE_PATH or a
// PATH entry cannot bring in a script or dependency from a worker tree, batch base or PR head. A
// secret a handler needs is named in its definition (`secrets`), resolved from AWS Secrets Manager only
// as it runs, and redacted from what it prints, its log and its record: no worker ever holds it.
//
// The registry is this module's own, so it is the one in the installed desk release the pass runs
// from, never a copy on a worker branch. Tests build their own with createRegistry.
//
// A handler with a `row` is switched on by that config §3 row at `ask`, never by config §4 Host actions.
// The one there is, dependency-install (dep-install.mjs), has capability `install`: it commits to the
// ticket's branch, so it runs only with `approval`, the person's own yes to that request.
//
// A handler marked `hold: true` is a merge hold check: a §4 Merge holds item names it
// (`<glob>: <why>; desk checks: <id>`), and the merge driver runs it on a held PR that is otherwise
// ready, with no request behind it. It takes only HOLD_PARAMS, which the driver fills from the PR.
//   node host-actions.mjs hold-check <id> --repo <owner/name> --pr <n> --head <sha> --dir <run dir>
//     -> exit 0 once the check passed; otherwise exit 1 with why on stdout. What it printed is in
//        <run dir>/output.
import { spawnSync } from 'node:child_process';
import { cutText } from './cut-text.mjs';
import { dependencyInstall } from './dep-install.mjs';
import { appendFileSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from './is-main.mjs';
import { REFUSED_EXIT, REFUSED_PREFIX, repoName, reserve, settle } from './desk-spend.mjs';

// The installed desk code this module belongs to: <release>/ for <release>/bin/host-actions.mjs.
export const DESK_CODE = dirname(dirname(fileURLToPath(import.meta.url)));

// What a handler may do, as the ask gate reads it: one per handler, from its definition.
export const HANDLER_CAPABILITIES = Object.freeze(['read', 'record', 'capped-call', 'install']);

// Where a handler's named binaries are looked up, whatever PATH the pass was started with.
export const SYSTEM_PATH = Object.freeze(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin']);

// The most a handler may print on stdout for it to count as done.
export const MAX_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;

const ID = /^[a-z][a-z0-9-]*$/;
const PARAM = /^[A-Za-z][A-Za-z0-9_]*$/;
const TYPES = new Set(['string', 'strings', 'integer', 'boolean']);

// What a merge hold check handler may take, each as typed here: the PR the driver is merging.
export const HOLD_PARAMS = Object.freeze({
  repo: Object.freeze({ type: 'string', max: 200 }),
  pr: Object.freeze({ type: 'integer', min: 1 }),
  head: Object.freeze({ type: 'string', max: 64 }),
});

// Why handler definition `d` is not one desk can run, or null when it is.
export function definitionError(d) {
  if (!d || typeof d !== 'object') return 'a handler is an object';
  if (!ID.test(String(d.id ?? ''))) return `handler id ${JSON.stringify(d.id)} is not lowercase letters, digits and -`;
  if (!HANDLER_CAPABILITIES.includes(d.capability)) return `handler ${d.id} has capability ${JSON.stringify(d.capability)}, not one of ${HANDLER_CAPABILITIES.join(', ')}`;
  if (typeof d.run !== 'function') return `handler ${d.id} has no run`;
  if (!Array.isArray(d.bins) || !d.bins.length || d.bins.some((b) => typeof b !== 'string' || !(b === 'node' || isAbsolute(b) || /^[A-Za-z0-9._-]+$/.test(b)))) {
    return `handler ${d.id} names no binaries, or one that is neither \`node\`, an absolute path nor a bare name`;
  }
  for (const [name, p] of Object.entries(d.params ?? {})) {
    if (!PARAM.test(name)) return `handler ${d.id} has a parameter named ${JSON.stringify(name)}`;
    if (!TYPES.has(p?.type)) return `handler ${d.id} parameter ${name} has type ${JSON.stringify(p?.type)}, not string, strings, integer or boolean`;
    if (d.hold && HOLD_PARAMS[name]?.type !== p.type) return `merge hold check ${d.id} takes ${name}, which is not one of ${Object.entries(HOLD_PARAMS).map(([k, v]) => `${k} (${v.type})`).join(', ')}`;
  }
  if ((d.capability === 'install') !== (d.row != null)) return `handler ${d.id} has capability install or a config §3 row, one without the other`;
  if (d.secrets != null && (typeof d.secrets !== 'object' || Array.isArray(d.secrets))) return `handler ${d.id} secrets is not an object of NAME: reference`;
  for (const [name, ref] of Object.entries(d.secrets ?? {})) {
    if (!ENV_NAME.test(name) || !SECRET_REF.test(String(ref))) return `handler ${d.id} secret ${JSON.stringify(name)} is not NAME: resolve:secretsmanager:<id>`;
  }
  if (d.job && (d.capability === 'capped-call' || d.hold)) return `handler ${d.id} is a job, which neither a paid call nor a merge hold check can be`;
  if (d.capability === 'capped-call') {
    if (!CALL_CLASSES.includes(d.class)) return `handler ${d.id} makes a paid call of class ${JSON.stringify(d.class)}, not one of ${CALL_CLASSES.join(', ')}`;
    if (typeof d.priced !== 'boolean') return `handler ${d.id} makes a paid call and does not say whether its provider has a priced run (priced: true or false)`;
    for (const [name, type] of Object.entries(CALL_PARAMS)) {
      if (d.params?.[name]?.type !== type) return `handler ${d.id} makes a paid call, so it takes parameter ${name} of type ${type}`;
    }
  }
  return null;
}

// ---- paid calls ---------------------------------------------------------------------------------
// A `capped-call` handler makes one paid call with the repo's test key. Its definition names the call's
// class and whether its provider has a priced run; its request names the model, max_tokens, why it is
// made (purpose) and the cents to reserve. The pass checks the call against the ticket (paidCallCheck),
// reserves its cents in the spend ledger (desk-spend.mjs reserve), and only then resolves the key, into
// that one call's environment (runHandler): a call with no reservation is given no key.
// The classes that always ask, whatever the budgets say: so does any provider with no priced run.
export const ALWAYS_ASK = Object.freeze(['eval', 'model-comparison', 'content-generation', 'purchase', 'voice', 'meet']);
export const CALL_CLASSES = Object.freeze(['smoke', ...ALWAYS_ASK]);
// The purposes a call may have without a live-behaviour criterion on its ticket: a fixture's recording.
export const FIXTURE_PURPOSES = Object.freeze(['record', 'refresh']);
// The one other purpose, which only a ticket with a live-behaviour criterion may give.
export const LIVE_PURPOSE = 'live';
// The most max_tokens a call may ask for when its ticket names no model.
export const SMOKE_MAX_TOKENS = 1024;
const CALL_PARAMS = Object.freeze({ model: 'string', max_tokens: 'integer', purpose: 'string', cents: 'integer' });

// §4 Smoke tier items: the model ids a call may use when its ticket names none. `none` allows none.
export const parseSmokeTier = (items) => (items || []).map((x) => String(x ?? '').trim()).filter((x) => x && !/^none$/i.test(x));

// What a ticket's text says about a paid call: the model it names (a `Model: <id>` line, or null) and
// whether one of its acceptance criteria is about live behaviour (a criterion with the word "live" that
// does not rule it out, as "no live calls" does). `criteriaOf(text)` gives the criteria lines
// (ticket-refresh.mjs criteria). Only the ticket's own text counts: what follows the `## Comments` line
// desk appends to it (pass/start-cloud.mjs cloudTicketText, ticket-refresh.mjs issueText) is anyone's comment.
// -> { model, live }
export function ticketCallFacts(text, criteriaOf) {
  const all = String(text ?? '').split('\n');
  const end = all.findIndex((l) => /^## Comments\s*$/.test(l));
  const own = end >= 0 ? all.slice(0, end) : all;
  const named = own.map((l) => /^\s*\**model\**\s*:\s*`?([A-Za-z0-9][A-Za-z0-9._:/@-]*)`?\s*$/i.exec(l)).find(Boolean);
  const live = criteriaOf(own.join('\n')).some((l) => liveClauses(l).length > 0);
  return { model: named ? named[1] : null, live };
}

// The clauses of a criterion that are about live behaviour: each clause (split at `,` `;` `:` `.` and
// the words "then" and "but") naming "live" with no negator ("no", "not", "never", "without", an
// "-n't") anywhere in that clause, before or after it. So "does not make a live call" and "live calls
// are never made" rule live out, while in "Given no fixture exists, then one live call is made" the
// "no" is another clause's. A negator elsewhere in a live clause reads as not live: that only refuses.
const NEGATOR = /(\b(no|not|never|without)\b|n['’]t\b)/i;
export function liveClauses(criterion) {
  return String(criterion ?? '').split(/[,;:.]|\s+(?:then|but)\s+/i).filter((c) => /\blive\b/i.test(c) && !NEGATOR.test(c));
}

// Why a call to capped-call handler `def` always asks you, whatever the budgets say, or null: a class
// in ALWAYS_ASK, or a provider with no priced run. paidCallCheck and the ask gate (ask-gate.mjs) share it.
export function alwaysAsks(def) {
  if (ALWAYS_ASK.includes(def.class)) return `host action ${def.id} is a ${def.class} call, which always asks you, whatever the budgets say`;
  if (!def.priced) return `host action ${def.id} calls a provider with no priced run, which always asks you, whatever the budgets say`;
  return null;
}

// Paid call `params` from handler `def`, checked against the ticket's facts (ticketCallFacts) and the
// smoke tier: -> { ask } for a class that always asks, { error } for one refused, or { params, capped }
// with max_tokens capped at SMOKE_MAX_TOKENS where the ticket names no model.
export function paidCallCheck(def, params, { ticket = {}, smokeTier = [] } = {}) {
  const always = alwaysAsks(def);
  if (always) return { ask: always };
  if (!FIXTURE_PURPOSES.includes(params.purpose) && params.purpose !== LIVE_PURPOSE) {
    return { error: `host action ${def.id} refused: its purpose ${JSON.stringify(params.purpose)} is none of ${[...FIXTURE_PURPOSES, LIVE_PURPOSE].map((p) => `"${p}"`).join(', ')}` };
  }
  if (params.purpose === LIVE_PURPOSE && !ticket.live) {
    return { error: `host action ${def.id} refused: its purpose is "live", and the ticket has no live-behaviour criterion. Replay the recorded fixture (host-${def.id}-<head>.json) instead, or ask again with purpose "record" if none is recorded` };
  }
  const tier = smokeTier.length ? smokeTier.join(', ') : 'none';
  if (!ticket.model && !smokeTier.includes(params.model)) return { error: `host action ${def.id} refused: model ${params.model} is outside config §4 Smoke tier (${tier}), and the ticket names no model` };
  if (ticket.model && params.model !== ticket.model && !smokeTier.includes(params.model)) return { error: `host action ${def.id} refused: model ${params.model} is neither the ticket's model ${ticket.model} nor in config §4 Smoke tier (${tier})` };
  const capped = !ticket.model && params.max_tokens > SMOKE_MAX_TOKENS;
  return { params: capped ? { ...params, max_tokens: SMOKE_MAX_TOKENS } : params, capped };
}

// Keys a handler is never handed: a production key, by a secret id naming production or a live key
// anywhere in its value, and a payments key that is not a test key. The value is searched whole, so a
// key behind a prefix (`Bearer …`, `NAME=…`) or at any depth of a JSON secret is found.
const LIVE_KEY = /(?<![A-Za-z0-9])((sk|rk|pk)_live_|sq0(atp|csp)-)/;
const PAYMENTS_NOT_TEST = /(?<![A-Za-z0-9])(sk|rk)_(?!test_)/;
const PROD_ID = /(^|[/_.:-])prod(uction)?($|[/_.:-])/i;
// Why secret `id` with `value` may not reach a handler, or null.
export function keyRefusal(value, id) {
  if (PROD_ID.test(String(id))) return `secret ${id} is named as a production key`;
  const v = String(value ?? '');
  if (LIVE_KEY.test(v)) return `secret ${id} holds a production key`;
  if (PAYMENTS_NOT_TEST.test(v)) return `secret ${id} holds a payments key that is not a test key`;
  return null;
}

// The spend ledger a paid call reserves in, for `repo` and ticket `key`: { reserve(cents), settle(id, cents) },
// each returning desk-spend.mjs's result. `ceiling` is the machine profile's spend ceiling.
export function spendLedger({ repo, key, ceiling, dir }) {
  return {
    reserve: (cents) => reserve({ repo, ticket: key, cents, ceiling, ...(dir ? { dir } : {}) }),
    settle: (id, cents) => settle({ id, cents, ...(dir ? { dir } : {}) }),
  };
}

// A secret a handler needs: `secrets: { NAME: 'resolve:secretsmanager:<id>' }` in its definition, so the
// id is desk's own code's and never a worker's parameter. It is resolved only as the handler is about to
// run (runHandler), into NAME in that one process's environment, and redacted from all it prints.
// A `{repo}` in the id is the repo's name as the spend rows write it (desk-spend.mjs repoName), so each
// repo's call resolves its own key; a handler run with no repo named resolves nothing.
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const SECRET_REF = /^resolve:secretsmanager:((?:[A-Za-z0-9/_+=.@:-]|\{repo\}){1,512})$/;
const REPO_TOKEN = '{repo}';
const AWS_VARS = ['AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'];
const SECRET_TIMEOUT_MS = 30000;

// Secret `id`'s value from AWS Secrets Manager, through the AWS CLI on SYSTEM_PATH with the pass's own
// AWS profile and region variables and nothing else. -> { value } or { error }, never naming the value.
export function awsSecret(id) {
  const bin = resolveBin('aws');
  if (!bin) return { error: `the AWS CLI is not on ${SYSTEM_PATH.join(':')}` };
  const env = { PATH: SYSTEM_PATH.join(':'), HOME: process.env.HOME ?? '', ...Object.fromEntries(AWS_VARS.filter((k) => process.env[k]).map((k) => [k, process.env[k]])) };
  const r = spawnSync(bin, ['secretsmanager', 'get-secret-value', '--secret-id', id, '--query', 'SecretString', '--output', 'text'],
    { env, shell: false, encoding: 'utf8', timeout: SECRET_TIMEOUT_MS, maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || r.status !== 0) return { error: cutText(r.error?.message ?? (r.stderr ?? '').trim().split('\n').pop() ?? '', 300) || `aws exited ${r.status}` };
  const value = (r.stdout ?? '').replace(/\r?\n$/, '');
  return value ? { value } : { error: 'it has no string value' };
}

// Every form of `value` a handler could print it in: as it is, JSON-escaped and base64, and each string
// field of 8 characters or more where it is a JSON object (a secret holding several keys).
function secretForms(value) {
  const parts = [value];
  try { const o = JSON.parse(value); if (o && typeof o === 'object') parts.push(...Object.values(o).filter((v) => typeof v === 'string' && v.length >= 8)); } catch { /* not JSON */ }
  return parts.flatMap((p) => [p, JSON.stringify(p).slice(1, -1), Buffer.from(p).toString('base64')]).filter(Boolean);
}
// `text` with each secret in `secrets` ([{ id, value }]) replaced by `[secret <id>]`, the longest form first.
export function redact(text, secrets) {
  const forms = secrets.flatMap(({ id, value }) => secretForms(value).map((f) => ({ f, id }))).sort((a, b) => b.f.length - a.f.length);
  let out = String(text ?? '');
  for (const { f, id } of forms) out = out.split(f).join(`[secret ${id}]`);
  return out;
}

// A registry of handler definitions, keyed by id: each checked, and frozen so nothing adds to it later.
export function createRegistry(defs) {
  const map = new Map();
  for (const d of defs) {
    const why = definitionError(d);
    if (why) throw new Error(why);
    if (map.has(d.id)) throw new Error(`handler ${d.id} is defined twice`);
    map.set(d.id, Object.freeze({ timeoutMs: DEFAULT_TIMEOUT_MS, params: {}, ...d }));
  }
  return Object.freeze({ get: (id) => map.get(id) ?? null, ids: () => [...map.keys()] });
}

// The handlers desk ships. Each is added here, in desk's own code, never from config or a request.
// compare-pass, replay and cpu-profile run the PR head's own code, so they hold no credential at all:
// host-head-run.mjs exports the head (and its merge base with the default branch) from the repo's git
// objects into the run's fresh folder and runs it there under the test lock, with every key cleared
// (DESK_NO_KEYS, with-lock.sh). The worker names only the suite; the head is the one the pass read.
const HEAD_RUN = join(DESK_CODE, 'bin', 'host-head-run.mjs');
// The longest a head run waits for the test lock, and then the longest it runs (host-head-run.mjs).
// Together they are longer than a pass, so each is a `job`: the pass starts it and a later one collects it
// (host-jobs.mjs). A comparison takes about 15 minutes on an idle computer, and longer beside running workers.
export const HEAD_LOCK_WAIT_S = 2 * 60 * 60;
export const HEAD_RUN_LIMIT_MS = 45 * 60 * 1000;
// What a `job` handler's run exits with when the test lock stayed busy, so nothing ran.
export const BUSY_EXIT = 75;
// The pass's own lock and lease settings, so a head run queues on the same test lock as every worker
// (with-lock.sh, leases.mjs) rather than on the defaults. None of them is a key.
export const LOCK_ENV = ['DESK_LOCK_DIR', 'DESK_LEASE_DIR', 'DESK_TEST_LOCK_SLOTS'];
const lockEnv = () => Object.fromEntries(LOCK_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const headRun = (mode) => (p, { dir, head, repo, base, lockWait = HEAD_LOCK_WAIT_S } = {}) => {
  if (!/^[0-9a-f]{40}$/.test(String(head ?? ''))) throw new Error('it was given no head commit');
  if (!repo || !base) throw new Error('it was given no repo or base');
  return {
    bin: 'node',
    args: [HEAD_RUN, mode, '--repo', repo, '--head', head, '--base', base, '--out', dir, '--lock-wait', String(lockWait), '--limit-ms', String(HEAD_RUN_LIMIT_MS), ...(p.suite ? ['--suite', p.suite] : [])],
    // How many suites a comparison runs at once, where the pass has it set (host-head-run.mjs compareJobs).
    env: { DESK_NO_KEYS: '1', ...lockEnv(), ...(process.env.PASS_CMP_JOBS ? { PASS_CMP_JOBS: process.env.PASS_CMP_JOBS } : {}) },
  };
};
const headTimeout = HEAD_LOCK_WAIT_S * 1000 + HEAD_RUN_LIMIT_MS + 5 * 60 * 1000;

// gateway-broker makes one AI Gateway call with the repo's own test key (gateway-broker.mjs), so a
// worker can record a model fixture without holding a key. Its input is a JSON file the worker
// committed, read here from the repo's git objects at the head the pass read, never from the worktree.
const BROKER = join(DESK_CODE, 'bin', 'gateway-broker.mjs');
export const BROKER_INPUT_MAX = 256 * 1024;
const PATH_PART = /^[A-Za-z0-9_@+][A-Za-z0-9._@+-]*$/;
export const brokerInputPath = (p) => String(p ?? '').split('/').every((s) => PATH_PART.test(s) && s !== '.' && s !== '..');
function brokerRun(p, { dir, head, repo } = {}) {
  if (!/^[0-9a-f]{40}$/.test(String(head ?? ''))) throw new Error('it was given no head commit');
  if (!repo) throw new Error('it was given no repo');
  if (!brokerInputPath(p.input)) throw new Error(`its input ${JSON.stringify(p.input)} is not a file path inside the repo`);
  const r = spawnSync('git', ['-C', repo, 'cat-file', 'blob', `${head}:${p.input}`], { maxBuffer: BROKER_INPUT_MAX, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.error?.code === 'ENOBUFS') throw new Error(`its input ${p.input} is over ${BROKER_INPUT_MAX} bytes`);
  if (r.error || r.status !== 0) throw new Error(`its input ${p.input} is not a file committed at ${head.slice(0, 9)}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'input.json');
  writeFileSync(file, r.stdout);
  return {
    bin: 'node',
    args: [BROKER, '--model', p.model, '--max-tokens', String(p.max_tokens), '--cents', String(p.cents), '--input', file],
    // The ledger the call settles in is the one the pass reserved in.
    env: process.env.DESK_SPEND_DIR ? { DESK_SPEND_DIR: process.env.DESK_SPEND_DIR } : {},
  };
}
export const GATEWAY_BROKER = Object.freeze({
  id: 'gateway-broker', capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'],
  params: {
    model: { type: 'string', max: 200 }, max_tokens: { type: 'integer', min: 1, max: 32000 }, purpose: { type: 'string', max: 20 },
    cents: { type: 'integer', min: 1, max: 1000 }, input: { type: 'string', max: 300 },
  },
  secrets: { AI_GATEWAY_API_KEY: 'resolve:secretsmanager:desk/gateway-test-key/{repo}' },
  timeoutMs: 5 * 60 * 1000,
  run: brokerRun,
});

const SHIPPED = [
  { id: 'compare-pass', capability: 'read', job: true, bins: ['node'], params: {}, timeoutMs: headTimeout, run: headRun('compare-pass') },
  { id: 'replay', capability: 'read', job: true, bins: ['node'], params: { suite: { type: 'string', max: 100 } }, timeoutMs: headTimeout, run: headRun('replay') },
  { id: 'cpu-profile', capability: 'read', job: true, bins: ['node'], params: { suite: { type: 'string', max: 100 } }, timeoutMs: headTimeout, run: headRun('cpu-profile') },
  GATEWAY_BROKER,
  dependencyInstall(),
];
// DESK_HOST_ACTIONS_REGISTRY, set only by desk's tests, names a module whose `handlers` stand in for
// SHIPPED. It is read from the environment desk was started with, which no worker, request or config
// row writes.
const STUBS = process.env.DESK_HOST_ACTIONS_REGISTRY;
export const REGISTRY = createRegistry(STUBS ? (await import(pathToFileURL(STUBS).href)).handlers : SHIPPED);

// The merge hold check handlers `registry` holds, by id.
export const holdCheckIds = (registry = REGISTRY) => registry.ids().filter((id) => registry.get(id).hold);

// The fixture a host action's output is saved as for ticket head `head`: host-<id>-<head>, so a worker
// whose branch has moved on is never handed a result for another commit (live-read.mjs copyFixtures).
export const hostFixtureName = (id, head) => `host-${id}-${head}`;
// The head in a name desk gives a host action's file, as written: perhaps cut short, or still a placeholder
// (`<head>`, `*`).
const HEAD_IN_NAME = String.raw`([0-9a-f]{7,40}|[<{$*][^/]*?)`;
const FIXTURE_NAME = new RegExp(String.raw`^host-([a-z][a-z0-9-]*?)-${HEAD_IN_NAME}\.json$`);
// A fixture file name as { handler, head }, or null when it is not a host action's.
export function hostFixtureOf(file) {
  const m = FIXTURE_NAME.exec(String(file ?? ''));
  return m ? { handler: m[1], head: m[2] } : null;
}
// The host action a path's file is written by: { key, handler, head }, or null for any other file. That is
// its fixture, in any folder (the ticket's fixtures or the copy in its worktree, whose folder gives the
// ticket; `key` is null elsewhere), or what its run leaves in the repo's host action folder (requestStem).
const RUN_FILE = new RegExp(String.raw`(?:^|/)host-actions/(?:(?:run|jobs)/)?([^/]+?)-${HEAD_IN_NAME}-([a-z][a-z0-9-]*)(?:\.(?:job\.|result\.)?json|\.log|/[^/]+)$`);
export function hostResultFile(path) {
  const parts = String(path ?? '').split('/');
  const fixture = hostFixtureOf(parts.at(-1));
  if (fixture) return { key: /^(?:\.desk-)?fixtures$/.test(parts.at(-3) ?? '') ? parts.at(-2) : null, ...fixture };
  const m = RUN_FILE.exec(String(path ?? ''));
  return m ? { key: m[1], handler: m[3], head: m[2] } : null;
}
// The head a fixture file name was saved for, or null when it is not one desk saved for a host action.
export function hostFixtureHead(file) {
  const head = hostFixtureOf(file)?.head;
  return head?.length === 40 ? head : null;
}

// §4 Host actions items: one handler id per span. An id the registry does not hold, or an item carrying
// anything but an id (a command, a path, arguments), is refused naming the item.
// -> { ids: [id], errors: [item] }
export function parseHostActions(items, registry = REGISTRY) {
  const ids = [];
  const errors = [];
  for (const raw of items || []) {
    const x = String(raw ?? '').trim();
    if (!x || /^none$/i.test(x)) continue;
    if (!ID.test(x)) { errors.push(`\`${x}\` (a host action is a handler id desk ships, never command text)`); continue; }
    if (!registry.get(x)) { errors.push(`\`${x}\` (desk has no host action handler of that id${registry.ids().length ? `: it has ${registry.ids().join(', ')}` : ''})`); continue; }
    if (registry.get(x).hold) { errors.push(`\`${x}\` (a merge hold check, which the merge driver runs for the §4 Merge holds item naming it, never a worker)`); continue; }
    if (registry.get(x).row) { errors.push(`\`${x}\` (switched on by config §3 ${registry.get(x).row} at \`ask\`, not here)`); continue; }
    if (ids.includes(x)) { errors.push(`\`${x}\` (listed twice)`); continue; }
    ids.push(x);
  }
  return { ids, errors };
}

// The handlers a repo runs: `ids`, config §4 Host actions' own, and each whose config §3 row `perm`
// (desk-env.mjs permission) reads as `ask`.
export const enabledIds = (ids, perm, registry = REGISTRY) => [...ids, ...registry.ids().filter((id) => registry.get(id).row && perm(registry.get(id).row) === 'ask')];

// Params `given` checked against handler `def`'s schema: -> { params } or { error }. Every parameter the
// schema names is required but one with a `default`, and one it does not name is refused.
export function checkParams(def, given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) return { error: `handler ${def.id} takes its parameters as one JSON object` };
  const schema = def.params ?? {};
  const extra = Object.keys(given).filter((k) => !Object.hasOwn(schema, k));
  if (extra.length) return { error: `handler ${def.id} takes no parameter ${extra.join(', ')}` };
  const params = {};
  for (const [name, p] of Object.entries(schema)) {
    if (!Object.hasOwn(given, name) && p.default !== undefined) { params[name] = p.default; continue; }
    if (!Object.hasOwn(given, name)) return { error: `handler ${def.id} needs parameter ${name}` };
    const v = given[name];
    const bad = (why) => ({ error: `handler ${def.id} parameter ${name} ${why}` });
    if (p.type === 'boolean') { if (typeof v !== 'boolean') return bad('is not true or false'); }
    else if (p.type === 'integer') {
      if (!Number.isSafeInteger(v)) return bad('is not a whole number');
      if (p.min != null && v < p.min) return bad(`is under ${p.min}`);
      if (p.max != null && v > p.max) return bad(`is over ${p.max}`);
    } else if (p.type === 'strings') {
      if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x || x.length > 200 || x.includes('\0'))) return bad('is not a list of one or more names');
      if (p.max != null && v.length > p.max) return bad(`lists over ${p.max}`);
    } else {
      if (typeof v !== 'string') return bad('is not a string');
      if (v.length > (p.max ?? 200)) return bad(`is over ${p.max ?? 200} characters`);
      // No argv item can hold a NUL: spawn would throw on it rather than run.
      if (v.includes('\0')) return bad('holds a NUL character');
    }
    params[name] = v;
  }
  return { params };
}

// The JSON object that starts at text[from] ('{'), as written: strings and nesting followed, so a brace
// inside a value does not end it. -> its end index (exclusive), or -1 when it never closes.
function objectEnd(text, from) {
  let depth = 0;
  let str = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

// The host action a park asks for, as `host action <id> {…}`: { handler, params, rest } where rest is
// the park with the JSON object taken out (for the caller's check that it asks nothing else), or
// { handler, error, rest } when its object does not parse, or null when the park names none.
export function hostActionPark(question) {
  const q = String(question ?? '');
  const m = /\bhost action ([a-z][a-z0-9-]*)\s*(?=\{)/i.exec(q);
  if (!m) return null;
  const handler = m[1].toLowerCase();
  const from = m.index + m[0].length;
  const end = objectEnd(q, from);
  const rest = `${q.slice(0, m.index)}host action ${handler}${end < 0 ? '' : q.slice(end)}`;
  if (end < 0) return { handler, error: `the parameters after host action ${handler} are not one closed JSON object`, rest };
  let params;
  try { params = JSON.parse(q.slice(from, end)); } catch (e) { return { handler, error: `the parameters after host action ${handler} are not JSON (${e.message})`, rest }; }
  return { handler, params, rest };
}

// Request { handler, params } checked against the registry and the repo's enabled ids, then by the
// handler's own `admit(params, ctx)`, which gives why it is refused or null:
// -> { def, params } or { def (null for an unknown id), error }.
export function checkRequest(req, enabled, registry = REGISTRY, ctx = {}) {
  const def = registry.get(req?.handler);
  if (!def) return { def: null, error: `desk has no host action handler ${req?.handler}` };
  if (def.row && !enabled.includes(def.id)) return { def, error: `config §3 ${def.row} is not \`ask\`, so desk does not run host action ${def.id} for a worker` };
  if (!enabled.includes(def.id)) return { def, error: `host action ${def.id} is not switched on in config §4 Host actions` };
  if (req.error) return { def, error: req.error };
  const p = checkParams(def, req.params);
  const error = p.error ?? def.admit?.(p.params, ctx);
  return error ? { def, error } : { def, params: p.params };
}

// checkRequest for request { key, head, handler, params, error? }, with a refusal logged under `dir`
// with the capability the handler's definition gives. The pass calls it when it harvests the park and
// again before the run (handleRequest). -> checkRequest's result.
export function admitRequest(req, { enabled, dir, registry = REGISTRY, ctx = {} }) {
  const c = checkRequest(req, enabled, registry, ctx);
  if (c.error) logAction(logFile(dir), { key: req.key, head: req.head, handler: req.handler, capability: c.def?.capability ?? null, outcome: 'refused', why: c.error });
  return c;
}

const inside = (p, dir) => { const rel = relative(dir, p); return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel)); };
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// The absolute path binary `name` resolves to for a handler: `node` is the node running desk, an absolute
// path is itself, a bare name the first match on SYSTEM_PATH. -> path or null.
function resolveBin(name) {
  if (name === 'node') return process.execPath;
  if (isAbsolute(name)) return existsSync(name) ? name : null;
  for (const d of SYSTEM_PATH) { const p = join(d, name); if (existsSync(p) && statSync(p).isFile()) return p; }
  return null;
}

const LOADER_ENV = /^(NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|LD_\w+|DYLD_\w+)$/;

// Why the spawn `spec` handler `def` asked for may not run, or null when it may: { bin, args, env }
// where bin is one the definition names, args are strings, and a `node` run's first argument is a
// script in DESK_CODE.
export function spawnRefusal(def, spec, deskCode = DESK_CODE) {
  if (!spec || typeof spec !== 'object') return `handler ${def.id} returned nothing to run`;
  if (!def.bins.includes(spec.bin)) return `handler ${def.id} asked to run ${spec.bin}, which its definition does not name`;
  if (!Array.isArray(spec.args) || spec.args.some((a) => typeof a !== 'string')) return `handler ${def.id} gave arguments that are not all strings`;
  if (spec.env && Object.entries(spec.env).some(([k, v]) => !ENV_NAME.test(k) || typeof v !== 'string')) return `handler ${def.id} gave an environment that is not NAME=string pairs`;
  if (spec.env && Object.values(spec.env).some((v) => /^resolve:/i.test(v))) return `handler ${def.id} returned a secret reference from its run; a secret is named only in its definition's secrets`;
  if (spec.env && Object.keys(spec.env).some((k) => Object.hasOwn(def.secrets ?? {}, k))) return `handler ${def.id} set ${Object.keys(spec.env).find((k) => Object.hasOwn(def.secrets ?? {}, k))} in its run, which its definition's secrets holds`;
  // A variable that loads code into the process (a node option, a shell's start file, a preload) would run
  // it beside the secrets, before the checked script.
  const loader = Object.keys(spec.env ?? {}).find((k) => LOADER_ENV.test(k));
  if (loader) return `handler ${def.id} set ${loader} in its run, which can load code before its script`;
  if (!resolveBin(spec.bin)) return `handler ${def.id} binary ${spec.bin} is not on ${SYSTEM_PATH.join(':')}`;
  if (spec.bin === 'node') {
    // The script comes first, so no node option (--require, --import) can load anything before it.
    const script = spec.args[0];
    const at = script && isAbsolute(script) ? real(script) : null;
    const code = real(deskCode);
    if (!at || !code || !inside(at, code)) return `handler ${def.id} runs node on ${script ?? 'no script'}, which is not a script in desk's installed code (${deskCode})`;
  }
  return null;
}

// Runs handler `def` with checked `params` in `dir` (made if missing), no shell, fixed environment.
// -> { code, out, err, error } where error explains a refusal or a run that did not finish.
// `resolveSecret(id)` -> { value } or { error } (awsSecret, unless a test gives its own): each secret the
// definition names is resolved here, after every check and before the spawn, and nothing runs when one
// does not resolve. What the run printed comes back with each secret redacted (redact).
// A `capped-call` handler runs only with `reservation` ({ id }, a granted desk-spend reservation): without
// one it is refused before any secret resolves, so it never holds a key. Its reservation id reaches the
// run as DESK_SPEND_RESERVATION, for it to settle. A secret keyRefusal refuses, on any handler, runs
// nothing; so does a paid run whose own environment holds a key, which only its secrets may carry.
// `started` is true once the process was spawned.
// `ctx` is what the pass knows of the request and passes on to the handler's run: { head, repo, base,
// slug (the repo as owner/name), lockWait (a job's longest wait for the test lock, in seconds) }, and for an
// `install` handler { managers, added, key, approval } too, which without a yes in `approval` is refused
// before anything runs.
export function runHandler(def, params, { dir, deskCode = DESK_CODE, resolveSecret = awsSecret, reservation = null, ctx = {} } = {}) {
  const paid = def.capability === 'capped-call';
  if (paid && !reservation?.id) return { code: null, out: '', err: '', error: `handler ${def.id} makes a paid call and has no spend reservation, so it was given no key and nothing ran` };
  if (def.capability === 'install' && !ctx.approval?.yes) return { code: null, out: '', err: '', error: `handler ${def.id} has no approval from the person, so nothing ran` };
  let spec;
  try { spec = def.run(params, { ...ctx, dir }); } catch (e) { return { code: null, out: '', err: '', error: `handler ${def.id} failed to build its command: ${e.message}` }; }
  const refused = spawnRefusal(def, spec, deskCode);
  if (refused) return { code: null, out: '', err: '', error: refused };
  const inEnv = paid ? Object.entries(spec.env ?? {}).map(([k, v]) => keyRefusal(v, k)).find(Boolean) : null;
  if (inEnv) return { code: null, out: '', err: '', error: `handler ${def.id} refused, so nothing ran: its run's own environment, where ${inEnv.replace(/^secret /, '')}` };
  const secrets = [];
  for (const [name, ref] of Object.entries(def.secrets ?? {})) {
    let id = SECRET_REF.exec(ref)[1];
    if (id.includes(REPO_TOKEN)) {
      const repo = ctx.slug ? repoName(ctx.slug) : '';
      if (!/^[a-z0-9._-]+$/.test(repo)) return { code: null, out: '', err: '', error: `handler ${def.id} names its secret by repo, and was given no repo` };
      id = id.split(REPO_TOKEN).join(repo);
    }
    let got;
    try { got = resolveSecret(id); } catch (e) { got = { error: e.message }; }
    if (!got?.value) return { code: null, out: '', err: '', error: redact(`handler ${def.id} could not resolve secret ${id}: ${got?.error ?? 'no value'}`, secrets) };
    const bad = keyRefusal(got.value, id);
    if (bad) return { code: null, out: '', err: '', error: `handler ${def.id} refused, so nothing ran: ${bad}` };
    secrets.push({ id, name, value: got.value });
  }
  try { mkdirSync(dir, { recursive: true }); } catch (e) { return { code: null, out: '', err: '', error: `handler ${def.id} could not make its folder ${dir}: ${e.message}` }; }
  const env = { PATH: SYSTEM_PATH.join(':'), HOME: process.env.HOME ?? '', LANG: 'C.UTF-8', ...(spec.env ?? {}),
    ...(paid ? { DESK_SPEND_RESERVATION: reservation.id } : {}), ...Object.fromEntries(secrets.map((s) => [s.name, s.value])) };
  // spawnSync throws, rather than returning an error, on an argument or env value it cannot pass (a NUL).
  let r;
  try { r = spawnSync(resolveBin(spec.bin), spec.args, { cwd: dir, env, shell: false, encoding: 'utf8', timeout: def.timeoutMs, maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { return { code: null, out: '', err: '', error: redact(`handler ${def.id} could not start: ${e.message}`, secrets) }; }
  const out = redact(r.stdout ?? '', secrets);
  const err = redact(r.stderr ?? '', secrets);
  if (r.error?.code === 'ENOBUFS') return { code: null, out: '', err, error: `handler ${def.id} printed over ${MAX_BYTES} bytes`, started: true };
  if (r.error?.code === 'ETIMEDOUT') return { code: null, out, err, error: `handler ${def.id} ran past its ${def.timeoutMs / 1000}s limit`, started: true };
  // A spawn error (ENOENT and the like) means no process ran, so a paid call's reservation is settled at nothing.
  if (r.error) return { code: null, out, err, error: redact(`handler ${def.id} could not start: ${r.error.message}`, secrets) };
  const last = cutText(err.trim().split('\n').pop() || out.trim().split('\n').pop() || '', 300);
  return { code: r.status, out, err, error: r.status === 0 ? null : `handler ${def.id} exited ${r.status ?? r.signal}${last ? `: ${last}` : ''}`, started: true };
}

// The spend ledger's refusal a finished run `r` (runHandler's result) passed on, or null: a paid handler
// that is refused a reservation (desk-spend.mjs reserve) exits REFUSED_EXIT with its refusal line, so
// the work stops with one ask naming the budget rather than a failure anyone retries.
export function spendRefusal(r) {
  if (r?.code !== REFUSED_EXIT) return null;
  const line = String(r.err ?? '').split('\n').map((l) => l.trim()).findLast((l) => l.startsWith(REFUSED_PREFIX));
  return line ? line.slice(REFUSED_PREFIX.length) : null;
}

// What the pass puts to the person for handleRequest's result `r` on `handler`, or null when it ran: a
// spend refusal names the budget and comes before any other failure, as no paid call was made.
export function hostActionAsk(handler, r) {
  if (r.ask) return `${r.ask}: say whether to make it`;
  if (r.spend) return `host action ${handler} stopped on the spend budget, so no paid call was made: ${r.spend}`;
  if (r.busy) return `host action ${handler} waited ${r.waited} for a test lock slot and got none, so nothing ran`;
  if (!r.ok) return `host action ${handler} did not run to the end: ${r.error}`;
  return null;
}

// The repo's host action log, one JSON line per request: { at, key, head, handler, capability, outcome
// (refused | asked | ran | failed | busy | spend-refused), why }, the capability always the handler definition's.
export const logFile = (dir) => join(dir, 'host-actions.jsonl');
export function logAction(file, rec) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...rec })}\n`);
}

// The record of handler `id` run for ticket `key` at `head`, so a park asking again at that head is the
// person's: <dir>/<key>-<head>-<id>.json, or null.
export const requestStem = (key, head, id) => `${key}-${head}-${id}`;
const recordPath = (dir, key, head, id) => join(dir, `${requestStem(key, head, id)}.json`);
// The folder that request's handler runs in.
export const runFolder = (dir, key, head, id) => join(dir, 'run', requestStem(key, head, id));
export function actionRecord(dir, key, head, id) {
  try { return JSON.parse(readFileSync(recordPath(dir, key, head, id), 'utf8')); } catch { return null; }
}

// Handles request { key, head, handler, params, error? } for the pass: checked against `enabled` and the
// registry, logged, run in <dir>/run/<key>-<head>-<id>/ and recorded. Nothing runs on a refusal. What a
// finished run printed is also in `outFile`, for the pass to save as the ticket's fixture (live-read.mjs
// saveFixture). A run the spend ledger refused carries that refusal as `spend`. The handler is given
// the request's head, and `repo` (the checkout whose git objects hold it) and `base` (the ref its
// merge base is taken with), where the pass names them, and `slug`, the repo as owner/name.
//
// A `capped-call` handler's request is first checked against `ticket` (ticketCallFacts of its ticket)
// and `smokeTier` (paidCallCheck): a class that always asks comes back as `ask`, a refused call as an
// error, and neither reserves anything. Then its cents are reserved through `spend` (spendLedger); a
// refusal comes back as `spend` and no key is resolved. A run that never started settles its
// reservation at nothing; one that started settles it itself, or it counts at its reserved size.
// `managers`, `added` and `approval` are for an `install` handler (runHandler), whose `repo` is the ticket's worktree.
//
// A `job` handler whose run exits BUSY_EXIT never got the test lock: it comes back as `busy`, logged but
// not recorded, so the request is still to be handled.
// -> { ok, handler, capability, out, outFile, error, spend?, ask?, capped?, busy? }.
export function handleRequest(req, { enabled, dir, registry = REGISTRY, deskCode = DESK_CODE, resolveSecret = awsSecret, repo, base: baseRef, slug, ticket = {}, smokeTier = [], spend: ledger = null, managers, added, approval = null, lockWait }) {
  const ctx = { head: req.head, repo, base: baseRef, slug, lockWait, managers, added, key: req.key, approval };
  const c = admitRequest(req, { enabled, dir, registry, ctx });
  const base = { key: req.key, head: req.head, handler: req.handler, capability: c.def?.capability ?? null };
  if (c.error) return { ok: false, handler: req.handler, capability: base.capability, out: '', outFile: null, error: c.error };
  const record = (outcome, code, error) => writeFileSync(recordPath(dir, req.key, req.head, c.def.id), `${JSON.stringify({ handler: c.def.id, params: c.params, outcome, code, error, at: new Date().toISOString() })}\n`);
  const stop = (outcome, why, extra) => {
    logAction(logFile(dir), { ...base, outcome, why });
    record(outcome, null, why);
    return { ok: false, handler: c.def.id, capability: c.def.capability, out: '', outFile: null, error: why, ...extra };
  };
  let params = c.params;
  let reservation = null;
  let capped = false;
  if (c.def.capability === 'capped-call') {
    const p = paidCallCheck(c.def, c.params, { ticket, smokeTier });
    if (p.ask) return stop('asked', p.ask, { ask: p.ask });
    if (p.error) return stop('refused', p.error);
    ({ params, capped } = p);
    if (!ledger) return stop('refused', `host action ${c.def.id} makes a paid call and the pass gave it no spend ledger to reserve in`);
    let res;
    try { res = ledger.reserve(params.cents); } catch (e) { res = { refused: `the spend ledger could not be read or written: ${e.message}` }; }
    if (res?.refused || !res?.id) return stop('spend-refused', res?.refused ?? 'the spend ledger granted no reservation', { spend: res?.refused ?? 'the spend ledger granted no reservation' });
    reservation = res;
  }
  const runDir = runFolder(dir, req.key, req.head, c.def.id);
  let r = { code: null, out: '', err: '', error: `handler ${c.def.id} stopped before it started` };
  try { r = runHandler(c.def, params, { dir: runDir, deskCode, resolveSecret, reservation, ctx }); } finally {
    // A ledger that cannot be written now leaves the reservation to count at its size until it expires.
    if (reservation && !r.started) try { ledger.settle(reservation.id, 0); } catch { /* counted until UNSETTLED_MS */ }
  }
  if (c.def.job && r.code === BUSY_EXIT) {
    logAction(logFile(dir), { ...base, outcome: 'busy', why: r.error });
    return { ok: false, busy: true, handler: c.def.id, capability: c.def.capability, out: '', outFile: null, error: r.error };
  }
  const ok = r.code === 0 && !r.error;
  const spent = ok ? null : spendRefusal(r);
  const outcome = ok ? 'ran' : spent ? 'spend-refused' : 'failed';
  logAction(logFile(dir), { ...base, outcome, ...(spent ? { why: spent } : r.error ? { why: r.error } : {}), ...(reservation ? { reservation: reservation.id } : {}), ...(capped ? { capped: SMOKE_MAX_TOKENS } : {}) });
  record(outcome, r.code, r.error);
  let outFile = null;
  if (ok) { outFile = join(runDir, 'stdout'); writeFileSync(outFile, r.out); }
  return { ok, handler: c.def.id, capability: c.def.capability, out: r.out, outFile, error: r.error, ...(spent ? { spend: spent } : {}), ...(capped ? { capped: true } : {}) };
}

// Runs merge hold check `id` for PR `pr` of `repo` at `head`, in `dir`, given those of the three its
// schema names. -> runHandler's result; error set where `id` is no hold check or a value fails its schema.
export function runHoldCheck(id, { repo, pr, head }, { dir, registry = REGISTRY, deskCode = DESK_CODE } = {}) {
  const def = registry.get(id);
  const no = (error) => ({ code: null, out: '', err: '', error });
  if (!def?.hold) return no(`desk has no merge hold check ${id}`);
  const given = { repo, pr, head };
  const c = checkParams(def, Object.fromEntries(Object.keys(def.params ?? {}).map((k) => [k, given[k]])));
  return c.error ? no(c.error) : runHandler(def, c.params, { dir, deskCode });
}

const usage = () => {
  console.error('usage: host-actions.mjs hold-check <id> --repo <owner/name> --pr <n> --head <sha> --dir <absolute run dir>');
  process.exit(2);
};
function holdCheck([id, ...rest]) {
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] ?? null : null; };
  const pr = Number(opt('--pr'));
  const dir = opt('--dir');
  if (!id || !opt('--repo') || !Number.isSafeInteger(pr) || !opt('--head') || !dir || !isAbsolute(dir)) usage();
  const r = runHoldCheck(id, { repo: opt('--repo'), pr, head: opt('--head') }, { dir });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'output'), `${r.out}${r.err}`);
  if (r.code === 0 && !r.error) process.exit(0);
  console.log(cutText(String(r.error ?? `handler ${id} failed`).replace(/\s+/g, ' '), 300));
  process.exit(1);
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { 'hold-check': holdCheck };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args);
}
