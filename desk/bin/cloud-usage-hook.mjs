#!/usr/bin/env node
// The cloud usage hook: a user-level Stop hook the cloud environment's setup script installs
// (cloud-env.mjs usageBlock) at HOOK_PATH, with each installer's public key under KEYS_DIR. When a desk
// cloud session stops, it totals the session's transcript and its subagents' and pushes the total,
// encrypted to the installer's key, to the branch desk-usage/<installer>/<branch>/<stamp>, where the pass
// collects it into the local usage ledger and deletes it (cloud-worker.mjs collectCloudUsage). It is a
// branch because claude.ai's git proxy answers a push to any other namespace with HTTP 403.
//
// It does nothing, and touches no file, unless the session is remote (CLAUDE_CODE_REMOTE=true) and its
// first prompt carries the desk brief marker (briefMark, which cloud-worker.mjs cloudPrompt writes),
// naming an installer whose key is installed. It writes only under desk-usage/, a prefix no worker's
// branch has, and its commit has no parent and holds the payload alone, so it carries no workflow file.
// The payload is ciphertext: X25519 with a fresh key per payload, HKDF-SHA256 and AES-256-GCM, so
// without the installer's private key it names no ticket, model or usage. A session stops at the end of
// every turn, so each stop pushes the whole session's total so far under a new stamp; the newest wins.
//
// It is copied alone into the container, so it imports Node's built-ins only. It always exits 0: a
// failed capture is said on stderr and left missing. A push the remote refused is also handed back to the
// session, once: that stop is blocked with the one line to post on its PR (USAGE_REFUSED), which the pass
// reads the reason from, since nothing else the container says reaches it.
//   node cloud-usage-hook.mjs            the hook: reads the Stop hook's JSON on stdin
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const USAGE_REF_ROOT = 'refs/heads/desk-usage/';
export const USAGE_DIR = '/opt/desk-usage';
export const HOOK_PATH = `${USAGE_DIR}/cloud-usage-hook.mjs`;
export const KEYS_DIR = `${USAGE_DIR}/keys`;
export const PAYLOAD_FILE = 'usage.bin';
const ALG = 'x25519-hkdf-sha256-aes-256-gcm';
const INFO = Buffer.from('desk-usage v1');

// ---- the marker ------------------------------------------------------------------------------------
// The line a desk brief carries: which installer's key the session's usage goes to, and its branch.
const INSTALLER = /^[0-9a-f]{16}$/;
const BRANCH = /^(?!\/|.*\/\/|.*\.\.|.*\/$)[A-Za-z0-9._/-]+$/;
const MARK = /<!-- desk-brief installer=([0-9a-f]{16}) branch=(\S+) -->/;
export const briefMark = ({ installer, branch }) => `<!-- desk-brief installer=${installer} branch=${branch} -->`;

// A user line's text, whether its content is a string or blocks.
const textOf = (d) => {
  const c = d?.message?.content;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.map((b) => (b?.type === 'text' ? String(b.text ?? '') : '')).join('\n') : '';
};
// The marker in a transcript's first prompt (its first user line not in a subagent), or null:
// { installer, branch }. A marker anywhere later is a quote, not the session's brief.
export function briefOf(lines) {
  const first = lines.find((d) => d?.type === 'user' && !d.isSidechain);
  const m = MARK.exec(textOf(first));
  return m && BRANCH.test(m[2]) ? { installer: m[1], branch: m[2] } : null;
}

// ---- keys and sealing ------------------------------------------------------------------------------
const der = (pub) => createPublicKey({ key: Buffer.from(String(pub), 'base64'), format: 'der', type: 'spki' });
// An installer's id: the first 16 hex of the SHA-256 of its public key (SPKI DER, base64).
export const installerOf = (pub) => createHash('sha256').update(Buffer.from(String(pub), 'base64')).digest('hex').slice(0, 16);
// A new installer key: { installer, public (SPKI DER base64), private (PKCS#8 PEM) }.
export function newKey() {
  const k = generateKeyPairSync('x25519');
  const pub = k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  return { installer: installerOf(pub), public: pub, private: k.privateKey.export({ format: 'pem', type: 'pkcs8' }) };
}
const keyOf = (shared, salt) => Buffer.from(hkdfSync('sha256', shared, salt, INFO, 32));
// `plain` encrypted to public key `pub`: a JSON envelope of base64 fields only.
export function seal(plain, pub) {
  const eph = generateKeyPairSync('x25519');
  const epk = eph.publicKey.export({ format: 'der', type: 'spki' });
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(diffieHellman({ privateKey: eph.privateKey, publicKey: der(pub) }), epk), iv);
  const ct = Buffer.concat([c.update(Buffer.from(String(plain), 'utf8')), c.final()]);
  const b = (x) => x.toString('base64');
  return JSON.stringify({ v: 1, alg: ALG, epk: b(epk), iv: b(iv), tag: b(c.getAuthTag()), ct: b(ct) });
}
// The plaintext of envelope `text` with private key `pem` (PKCS#8 PEM). Throws where it is not an
// envelope or was sealed to another key.
export function open(text, pem) {
  const e = JSON.parse(String(text));
  if (e?.v !== 1 || e.alg !== ALG) throw new Error('not a desk usage envelope');
  const b = (x) => Buffer.from(String(x ?? ''), 'base64');
  const d = createDecipheriv('aes-256-gcm', keyOf(diffieHellman({ privateKey: createPrivateKey(pem), publicKey: der(e.epk) }), b(e.epk)), b(e.iv));
  d.setAuthTag(b(e.tag));
  return Buffer.concat([d.update(b(e.ct)), d.final()]).toString('utf8');
}

// ---- the ref ---------------------------------------------------------------------------------------
// A stamp that sorts by time: UTC digits to the millisecond.
export const stampOf = (date) => date.toISOString().replace(/\D/g, '').slice(0, 17);
export function usageRef({ installer, branch, stamp }) {
  if (!INSTALLER.test(installer) || !BRANCH.test(branch) || !/^\d{17}$/.test(stamp)) throw new Error(`no usage ref for installer ${installer}, branch ${branch}, stamp ${stamp}`);
  return `${USAGE_REF_ROOT}${installer}/${branch}/${stamp}`;
}
// A usage ref's parts, or null for any other ref: { installer, branch, stamp }.
export function parseUsageRef(ref) {
  const m = /^refs\/heads\/desk-usage\/([0-9a-f]{16})\/(.+)\/(\d{17})$/.exec(String(ref));
  return m && BRANCH.test(m[2]) ? { installer: m[1], branch: m[2], stamp: m[3] } : null;
}

// ---- a refused push --------------------------------------------------------------------------------
// The PR comment a session posts for a push the remote refused: `desk:usage-refused <installer> <reason>`.
export const USAGE_REFUSED = 'desk:usage-refused';
const REASON = '[\\w .,:/-]{1,80}';
// Why the remote refused a push, from git's whole output, or null for any other failure (no network, a
// timeout). It goes on a PR, so it is the HTTP status or the remote's own short reason, never a URL.
export function refusalOf(text) {
  const s = String(text ?? '');
  const http = /\b(?:returned error:|HTTP) (4\d\d)\b/.exec(s);
  if (http) return `HTTP ${http[1]}`;
  const why = /\[remote rejected\].*\(([^()]+)\)\s*$/m.exec(s);
  if (why) return why[1].replace(/[^\w .,:/-]/g, '').trim().slice(0, 80).trim() || 'remote rejected'; // cut-ok: kept to ASCII just before
  return /\bpermission\b.*\bdenied\b/i.test(s) ? 'permission denied' : null;
}
export const refusedLine = (installer, reason) => `${USAGE_REFUSED} ${installer} ${reason}`;
// The reason in PR comment `body` where its first line is installer `installer`'s refused line, or null.
// Lines after it are ignored: a session's harness may add a footer of its own.
export const refusedReason = (body, installer) => new RegExp(`^\\s*${USAGE_REFUSED} ${installer} (${REASON})\\s*(?:\\n|$)`).exec(String(body ?? ''))?.[1].trim() ?? null;
// What the session is told on the stop the hook blocks.
export const refusedAsk = (line) => 'desk could not record this session\'s token usage: the remote refused the push. Do one thing, then end your turn: ' +
  `post a comment on the pull request you opened or worked on, whose whole body is exactly this line:\n\n${line}\n\n` +
  'With no pull request yet, post it once you open one. Change no file, push nothing for this, and do not retry the usage push.';

// ---- the total -------------------------------------------------------------------------------------
const linesOf = (file) => {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => { if (!l.trim()) return []; try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } });
};
// A session's transcript and its subagents' (<dir>/<session>/subagents/*.jsonl).
export function transcriptFiles(path, session = null) {
  const dir = join(dirname(path), session ?? basename(path, '.jsonl'), 'subagents');
  let subs = [];
  try { subs = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort().map((f) => join(dir, f)); } catch { /* none */ }
  return [path, ...subs];
}
// Every request in `files` counted once by its request id, a repeat keeping its largest output, as
// cache-report.mjs requestOf reads them; a synthetic message is no request.
//   -> { tokens: { input, output, cache_read, cache_write }, models: { <id>: tokens }, model_tokens: { <id>: { input,
//        output, cache_read, cache_write } }, request_tokens: [[model, input, 5-minute cache writes, 1-hour cache
//        writes, cache_read, output]], model, requests, subagents, started_at, ended_at }
// `request_tokens` is what the pass prices, as a request's price turns on its size and its writes' lifetime;
// writes of no said lifetime are read as worker-cost.mjs cacheWrites reads them.
export function totalUsage(files) {
  const seen = new Map();
  let first = null;
  let last = null;
  for (const file of files) {
    for (const d of linesOf(file)) {
      const at = Date.parse(d.timestamp);
      if (Number.isFinite(at)) { first = first == null ? at : Math.min(first, at); last = last == null ? at : Math.max(last, at); }
      const u = d.type === 'assistant' ? d.message?.usage : null;
      if (!u || d.message?.model === '<synthetic>') continue;
      const n = (v) => Number(v) || 0;
      const r = { model: d.message?.model ?? null, input: n(u.input_tokens), output: n(u.output_tokens), cache_read: n(u.cache_read_input_tokens), cache_write: n(u.cache_creation_input_tokens) };
      r.write5m = u.cache_creation ? n(u.cache_creation.ephemeral_5m_input_tokens) : d.promptCacheRequested === '5m' ? r.cache_write : 0;
      const id = d.requestId ?? d.message?.id ?? `${file}:${seen.size}`;
      const had = seen.get(id);
      if (had) had.output = Math.max(had.output, r.output); else seen.set(id, r);
    }
  }
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  const models = {};
  const modelTokens = {};
  for (const r of seen.values()) {
    for (const k of Object.keys(tokens)) tokens[k] += r[k];
    if (!r.model) continue;
    models[r.model] = (models[r.model] ?? 0) + r.input + r.output + r.cache_read + r.cache_write;
    const m = (modelTokens[r.model] ??= { input: 0, output: 0, cache_read: 0, cache_write: 0 });
    for (const k of Object.keys(m)) m[k] += r[k];
  }
  const model = Object.entries(models).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const requestTokens = [...seen.values()].map((r) => [r.model, r.input, r.write5m, r.cache_write - r.write5m, r.cache_read, r.output]);
  return { tokens, models, model_tokens: modelTokens, request_tokens: requestTokens, model, requests: seen.size, subagents: files.length - 1, started_at: iso(first), ended_at: iso(last) };
}

// ---- the hook --------------------------------------------------------------------------------------
// Git in `cwd`, as a nameless author: -> stdout trimmed, or throws with git's last line, and all it said
// as `said`.
const gitIn = (cwd) => (args, input = null) => {
  const who = { GIT_AUTHOR_NAME: 'desk', GIT_AUTHOR_EMAIL: 'desk@localhost', GIT_COMMITTER_NAME: 'desk', GIT_COMMITTER_EMAIL: 'desk@localhost' };
  const r = spawnSync('git', args, { cwd, input: input ?? undefined, encoding: 'utf8', env: { ...process.env, ...who }, timeout: 45_000 });
  const said = String(r.stderr || r.stdout || r.error?.message || '').trim();
  if (r.status !== 0) throw Object.assign(new Error(`git ${args[0]}: ${said.split('\n').at(-1)}`), { said });
  return r.stdout.trim();
};

// One stop: `input` is the Stop hook's JSON ({ session_id, transcript_path, cwd, stop_hook_active }).
//   -> { skipped: why } where it did nothing, { pushed: ref }, or { refused: reason, ask } where the remote
//      refused the push, `ask` what to tell the session, null where it was told before (its transcript
//      holds the line) or a stop hook already sent it on; throws where the push failed any other way.
export function runHook({ input, env = process.env, keysDir = env.DESK_USAGE_KEYS || KEYS_DIR, now = new Date(), git = gitIn } = {}) {
  if (env.CLAUDE_CODE_REMOTE !== 'true') return { skipped: 'not a remote session' };
  const path = input?.transcript_path;
  if (!path) return { skipped: 'no transcript' };
  const lines = linesOf(path);
  const brief = briefOf(lines);
  if (!brief) return { skipped: 'no desk brief marker' };
  let key = null;
  try { key = JSON.parse(readFileSync(join(keysDir, `${brief.installer}.json`), 'utf8')); } catch { /* none */ }
  if (!key?.public || installerOf(key.public) !== brief.installer) return { skipped: `no key installed for installer ${brief.installer}` };
  const total = totalUsage(transcriptFiles(path, input.session_id ?? null));
  const payload = { v: 1, session: input.session_id ?? null, branch: brief.branch, at: now.toISOString(), ...total };
  const ref = usageRef({ installer: brief.installer, branch: brief.branch, stamp: stampOf(now) });
  if (!ref.startsWith(USAGE_REF_ROOT)) throw new Error(`refusing to push ${ref}`);
  const g = git(input.cwd ?? process.cwd());
  const blob = g(['hash-object', '-w', '--stdin'], seal(JSON.stringify(payload), key.public));
  const tree = g(['mktree'], `100644 blob ${blob}\t${PAYLOAD_FILE}\n`);
  const commit = g(['commit-tree', tree, '-m', 'desk usage']);
  try { g(['push', '--quiet', '--no-verify', 'origin', `${commit}:${ref}`]); } catch (e) {
    const refused = refusalOf(e.said);
    if (!refused) throw e;
    const told = input.stop_hook_active === true || lines.some((d) => JSON.stringify(d).includes(`${USAGE_REFUSED} ${brief.installer} `));
    return { refused, ask: told ? null : refusedAsk(refusedLine(brief.installer, refused)) };
  }
  return { pushed: ref };
}

async function main() {
  let text = '';
  for await (const c of process.stdin) text += c;
  try {
    const got = runHook({ input: JSON.parse(text || '{}') });
    if (got.pushed) process.stderr.write(`desk usage: pushed ${got.pushed}\n`);
    if (got.refused) process.stderr.write(`desk usage: not captured, the remote refused the push (${got.refused})\n`);
    if (got.ask) process.stdout.write(`${JSON.stringify({ decision: 'block', reason: got.ask })}\n`);
  } catch (e) { process.stderr.write(`desk usage: not captured (${String(e?.message ?? e).split('\n')[0]})\n`); }
  return 0;
}

// It goes by its own file name: copied alone into the container, it cannot import is-main.mjs.
if (basename(process.argv[1] ?? '') === 'cloud-usage-hook.mjs') main().then((c) => process.exit(c), () => process.exit(0)); // main-ok: copied alone, and no release's folder is compared
