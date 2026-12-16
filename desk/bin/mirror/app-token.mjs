// The GitHub App the mirror reads as: an App installed on each repo owner, so the mirror's
// reads spend each installation's own rate-limit bucket rather than the gh login's (DS-1255).
//
// The App's id and private key are in the macOS Keychain, items desk-github-app-id and
// desk-github-app-key (the key as base64 of its PEM, so it fits on one line). The key only signs a
// 9-minute JWT, in memory: desk never writes it to disk. With the JWT the mirror lists the App's
// installations and mints an installation token for a repo's owner, kept in memory and in one file only
// this user can read (<mirror root>/app-tokens.json, mode 0600), and minted again once it is
// RENEW_AFTER_MS old. A token goes to gh in GH_TOKEN, never on its command line, with DESK_GH_IDENTITY
// naming the installation for the call log.
//
// Where there is no key, it does not read or is refused, the App is unavailable and every repo reads on
// the gh login; an owner the App is not installed on, or whose token could not be minted or was refused
// twice, reads on the gh login alone. Either way the App is tried again RETRY_MS later. Writes (merges,
// review posts) never come here: they keep the identity they use today. The one write the App makes is
// the desk/local-gate commit status, with a token of its own scoped to one repo and statuses write
// (local-gate.mjs statusToken), so the App needs "Commit statuses: write" as well as its reads. The
// mirror's tokens ask for the installation's permissions at read level only, and one that comes back
// able to write is revoked unused, so the kept tokens can never post that status.
import { spawnSync } from 'node:child_process';
import { createPrivateKey, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../dir-lock.mjs';

export const KEY_ITEM = 'desk-github-app-key';
export const ID_ITEM = 'desk-github-app-id';
export const API = 'https://api.github.com';
export const JWT_TTL_S = 9 * 60;
export const RENEW_AFTER_MS = 50 * 60 * 1000;
export const RETRY_MS = 15 * 60 * 1000;
const HTTP_TIMEOUT_MS = 30 * 1000;

export const tokensFile = (root) => join(root, 'app-tokens.json');

// One Keychain item's value: { value } or { value: null, why }. `run` stands in for spawnSync in tests.
export function keychain(item, { platform = process.platform, run = spawnSync } = {}) {
  if (platform !== 'darwin') return { value: null, why: 'this computer has no macOS Keychain' };
  // Bounded: a locked Keychain or an access prompt would otherwise hold the daemon's cycle for good.
  const r = run('security', ['find-generic-password', '-s', item, '-w'], { encoding: 'utf8', timeout: HTTP_TIMEOUT_MS });
  if (r.error?.code === 'ETIMEDOUT') return { value: null, why: `the Keychain did not answer for ${item} (locked, or waiting on an access prompt)` };
  if (r.error) return { value: null, why: `security could not run: ${r.error.message}` };
  if (r.status !== 0) return { value: null, why: `no ${item} item in the Keychain` };
  const value = String(r.stdout ?? '').trim();
  return value ? { value } : { value: null, why: `the Keychain item ${item} is empty` };
}

// The App's id and private key from the Keychain: { appId, key } (key a KeyObject) or { why }.
export function appKey(read = keychain) {
  const id = read(ID_ITEM);
  if (!id.value) return { why: id.why };
  if (!/^\d+$/.test(id.value)) return { why: `the Keychain item ${ID_ITEM} is not an App id` };
  const k = read(KEY_ITEM);
  if (!k.value) return { why: k.why };
  const pem = k.value.startsWith('-----BEGIN') ? k.value : Buffer.from(k.value, 'base64').toString('utf8');
  let key;
  try { key = createPrivateKey(pem); } catch (e) { return { why: `the Keychain item ${KEY_ITEM} is not a private key (${e.message})` }; }
  // The JWT is RS256, which only an RSA key signs: any other kind would throw at every mint.
  if (key.asymmetricKeyType !== 'rsa') return { why: `the Keychain item ${KEY_ITEM} is a ${key.asymmetricKeyType} key, not the App's RSA key` };
  return { appId: id.value, key };
}

// The App's JWT, RS256, issued a minute back for clock drift and good for JWT_TTL_S from then.
export function appJwt(appId, key, now) {
  const iat = Math.floor(now / 1000) - 60;
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat, exp: iat + JWT_TTL_S, iss: appId })}`;
  return `${signed}.${createSign('RSA-SHA256').update(signed).sign(key).toString('base64url')}`;
}

// One request to GitHub with a bearer, made by a child node so the mirror's cycle stays synchronous and
// the bearer reaches it on stdin, never its command line. `body`, where given, is sent as JSON.
// -> { status, json, error }
const FETCH = `let s='';process.stdin.on('data',(d)=>{s+=d});process.stdin.on('end',async()=>{const q=JSON.parse(s);
const h={Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'desk-mirror',Authorization:'Bearer '+q.bearer};
if(q.body!=null)h['Content-Type']='application/json';
try{const r=await fetch(q.url,{method:q.method,headers:h,body:q.body==null?undefined:JSON.stringify(q.body)});
process.stdout.write(JSON.stringify({status:r.status,body:await r.text()}))}catch(e){process.stdout.write(JSON.stringify({status:null,error:String(e.message)}))}})`;
export function httpSync({ method, url, bearer, body = null }) {
  const r = spawnSync(process.execPath, ['-e', FETCH], { input: JSON.stringify({ method, url, bearer, body }), encoding: 'utf8', timeout: HTTP_TIMEOUT_MS });
  let o;
  try { o = JSON.parse(r.stdout); } catch { return { status: null, json: null, error: r.error?.message || String(r.stderr ?? '').trim() || 'no answer' }; }
  let json = null;
  try { json = o.body ? JSON.parse(o.body) : null; } catch { /* not JSON */ }
  return { status: o.status ?? null, json, error: o.error ?? null };
}

// An installation's permissions with every level lowered to read: the mirror's tokens ask for these, so
// a write the App holds (the local-gate status) never reaches a token the mirror keeps.
export const readOnly = (permissions) => Object.fromEntries(Object.keys(permissions).map((k) => [k, 'read']));
// GET /app/installations, read: a Map of owner login (lower case) to { id, read } (read: readOnly of its
// permissions), or null when the answer is not that list.
export function installationsOf(json) {
  if (!Array.isArray(json)) return null;
  const map = new Map();
  for (const i of json) {
    if (!Number.isInteger(i?.id) || typeof i?.account?.login !== 'string' || !i.permissions || typeof i.permissions !== 'object') return null;
    map.set(i.account.login.toLowerCase(), { id: i.id, read: readOnly(i.permissions) });
  }
  return map;
}
// POST /app/installations/{id}/access_tokens, read: { token, expires_at } or null.
export function tokenOf(json) {
  if (typeof json?.token !== 'string' || !json.token || !Number.isFinite(Date.parse(json?.expires_at))) return null;
  return { token: json.token, expires_at: json.expires_at };
}

const readTokens = (root) => { try { return JSON.parse(readFileSync(tokensFile(root), 'utf8')) ?? {}; } catch { return {}; } };
// The tokens file, written whole and 0600, so it is never readable by another user.
export const writeTokens = (root, tokens) => writeJsonAtomic(tokensFile(root), tokens, { mode: 0o600 });

// An httpSync answer that failed, for a why: its status and GitHub's message, never a bearer.
export const failed = (a) => `HTTP ${a.status ?? '?'}${a.json?.message ? ` ${a.json.message}` : a.error ? `: ${a.error}` : ''}`;

// The mirror's App identities, for the life of a daemon. `read` reads a Keychain item, `http` makes
// one request (httpSync's shape), `log` takes a line. Each method takes the clock's `now`:
//   as(owner)          -> { app: true, owner, installation, token, identity } | { app: false, owner, why }
//   renew(owner)       the same, from a newly minted token (a read answered 401)
//   refuse(owner, why) that owner reads on the gh login until RETRY_MS from now
//   status()           -> { available, why }: whether the App's key is there and accepted
export function appAuth({ root, read = keychain, http = httpSync, log = () => {} } = {}) {
  let key = null, keyWhy = null, keyAt = null, installs = null;
  const tokens = readTokens(root);
  const down = {};
  const lc = (owner) => String(owner).toLowerCase();
  const login = (owner, why) => ({ app: false, owner, why });
  const keep = () => { try { writeTokens(root, tokens); } catch (e) { log(`the App token file ${tokensFile(root)} could not be written: ${e.message}`); } };
  const refused = (now, why) => { key = null; keyWhy = why; keyAt = now; installs = null; };

  function haveKey(now) {
    if (key) return true;
    if (keyAt != null && now - keyAt < RETRY_MS) return false;
    const k = appKey(read);
    keyAt = now;
    if (k.why) { if (k.why !== keyWhy) log(`the GitHub App token is unavailable: ${k.why}; every mirror read uses the gh login`); keyWhy = k.why; return false; }
    key = k; keyWhy = null;
    return true;
  }
  const call = (method, path, now, body = null) => http({ method, url: `${API}${path}`, bearer: appJwt(key.appId, key.key, now), body });

  function mint(owner, now) {
    if (!haveKey(now)) return login(owner, keyWhy);
    if (!installs || now - installs.at >= RETRY_MS) {
      const a = call('GET', '/app/installations?per_page=100', now);
      if (a.status === 401) { refused(now, `GitHub refused the App's key (${failed(a)})`); log(`the GitHub App token is unavailable: ${keyWhy}`); return login(owner, keyWhy); }
      const map = a.status === 200 ? installationsOf(a.json) : null;
      if (!map) { down[lc(owner)] = { until: now + RETRY_MS, why: `the App's installations could not be read (${failed(a)})` }; return login(owner, down[lc(owner)].why); }
      installs = { at: now, map };
    }
    const inst = installs.map.get(lc(owner));
    if (!inst) { down[lc(owner)] = { until: now + RETRY_MS, why: `the App is not installed for ${owner}` }; return login(owner, down[lc(owner)].why); }
    const installation = inst.id;
    const a = call('POST', `/app/installations/${installation}/access_tokens`, now, { permissions: inst.read });
    if (a.status === 401) { refused(now, `GitHub refused the App's key (${failed(a)})`); log(`the GitHub App token is unavailable: ${keyWhy}`); return login(owner, keyWhy); }
    const t = a.status === 201 ? tokenOf(a.json) : null;
    if (!t) {
      if (a.status === 404 || a.status === 422) installs = null;
      down[lc(owner)] = { until: now + RETRY_MS, why: `no installation token could be minted for ${owner} (${failed(a)})` };
      return login(owner, down[lc(owner)].why);
    }
    // A token that came back able to write is never kept: it is revoked unused.
    if (!Object.values(a.json?.permissions ?? {}).every((v) => v === 'read')) {
      http({ method: 'DELETE', url: `${API}/installation/token`, bearer: t.token });
      down[lc(owner)] = { until: now + RETRY_MS, why: `the token minted for ${owner} could write, so it was revoked unused` };
      return login(owner, down[lc(owner)].why);
    }
    tokens[lc(owner)] = { installation, token: t.token, minted_at: new Date(now).toISOString(), expires_at: t.expires_at };
    keep();
    return held(owner);
  }
  const held = (owner) => {
    const t = tokens[lc(owner)];
    return { app: true, owner, installation: t.installation, token: t.token, identity: `app installation ${t.installation} (${owner})` };
  };
  const fresh = (t, now) => t && now - Date.parse(t.minted_at) < RENEW_AFTER_MS && Date.parse(t.expires_at) - now > 60 * 1000;

  return {
    as(owner, now) {
      const d = down[lc(owner)];
      if (d && now < d.until) return login(owner, d.why);
      delete down[lc(owner)];
      if (!haveKey(now)) return login(owner, keyWhy);
      return fresh(tokens[lc(owner)], now) ? held(owner) : mint(owner, now);
    },
    renew(owner, now) {
      delete tokens[lc(owner)];
      keep();
      return mint(owner, now);
    },
    refuse(owner, why, now) {
      down[lc(owner)] = { until: now + RETRY_MS, why };
      delete tokens[lc(owner)];
      keep();
    },
    status: () => ({ available: !!key, why: key ? null : keyWhy }),
  };
}
