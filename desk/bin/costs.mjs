// Cost sources: which GitHub repos, Vercel teams and projects, AWS profiles and Neon orgs and
// projects bill each name.
//
// One file per computer, ~/.config/desk/costs.md (desk-env.mjs owns the path), beside machine.md and
// read by every repo. A name is usually a configured repo's, but a bill can belong to no repo in desk,
// so each row carries the repo's slug or `none`. No token is ever read into the file: it records
// where each supplier's login lives.
//
// Detection is split from parsing so the parsers run on fixture output: parseAwsConfig() and the
// Vercel parsers take what the AWS config and the Vercel API return, propose() matches it to names
// and merges a saved file, and renderCosts()/parseCosts() are the file. Only `costs write` writes,
// and /desk-setup costs runs it only after the user confirms the proposal.
//
// Beside the file, costBill() and cacheScenarios() work out what tokens cost at dated API tariffs, in
// GBP. They read and write nothing: the caller gives the tariffs and exchange rates.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform as osPlatform } from 'node:os';
import { join } from 'node:path';
import { columns, splitRow, unquote } from './machine.mjs';

export const SUPPLIERS = Object.freeze(['github', 'vercel', 'aws', 'neon']);
const HOME = process.env.HOME || homedir();
export const tilde = (p) => (p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p);

// ---- where each supplier's login lives -------------------------------------------------------
export function vercelAuthPath(plat = osPlatform()) {
  if (process.env.DESK_VERCEL_AUTH) return process.env.DESK_VERCEL_AUTH;
  if (plat === 'darwin') return join(HOME, 'Library', 'Application Support', 'com.vercel.cli', 'auth.json');
  return join(process.env.XDG_DATA_HOME || join(HOME, '.local', 'share'), 'com.vercel.cli', 'auth.json');
}
export const awsConfigPath = () => process.env.AWS_CONFIG_FILE || join(HOME, '.aws', 'config');
// A Neon API key, alone in its file, beside costs.md.
export const neonKeyPath = () => (process.env.DESK_NEON_KEY
  || join(process.env.DESK_CONFIG_ROOT || join(HOME, '.config', 'desk'), 'neon-api-key')).replace(/^~(?=\/)/, HOME);
export function neonKey(path = neonKeyPath()) {
  try { return readFileSync(path, 'utf8').trim() || null; } catch { return null; }
}
const vercelApi = () => (process.env.DESK_VERCEL_API || 'https://api.vercel.com').replace(/\/$/, '');
export const VERCEL_TIMEOUT_MS = 30 * 1000;

// The Vercel CLI's token, or null: an unreadable file reads as signed out.
export function vercelToken(auth = vercelAuthPath()) {
  let token = null;
  try { token = JSON.parse(readFileSync(auth, 'utf8')).token; } catch { /* unreadable reads as signed out */ }
  return typeof token === 'string' && token ? token : null;
}

// One GET with the token.  -> the body as text; throws with the reason
export async function vercelText(path, token) {
  let r;
  try { r = await fetch(`${vercelApi()}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(VERCEL_TIMEOUT_MS) }); }
  catch (e) { throw new Error(e?.name === 'TimeoutError' ? `timed out after ${VERCEL_TIMEOUT_MS / 1000}s` : `could not reach Vercel: ${e?.message ?? e}`); }
  if (r.status === 401 || r.status === 403) throw new Error(`HTTP ${r.status}: the Vercel login has expired or has no access: run vercel login`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  try { return await r.text(); } catch (e) { throw new Error(e?.name === 'TimeoutError' ? `timed out after ${VERCEL_TIMEOUT_MS / 1000}s` : `could not read Vercel's answer: ${e?.message ?? e}`); }
}

// One GET with the token, for a caller that cannot wait on a promise. curl reads the token from stdin,
// so it is never on a command line.  -> the parsed body; throws with the reason, `status` set on an HTTP error
export function vercelJsonSync(path, token) {
  const r = spawnSync('curl', ['-sS', '--max-time', String(VERCEL_TIMEOUT_MS / 1000), '-K', '-', '-w', '\n%{http_code}', `${vercelApi()}${path}`],
    { input: `header = "Authorization: Bearer ${token}"\n`, encoding: 'utf8', timeout: VERCEL_TIMEOUT_MS + 5000 });
  if (r.error) throw new Error(`could not run curl: ${r.error.code ?? r.error.message}`);
  if (r.status !== 0) throw new Error(`could not reach Vercel: ${String(r.stderr).trim().split('\n')[0] || `curl exit ${r.status}`}`);
  // curl's -w puts the HTTP status on a line after the body.
  const lines = String(r.stdout).split('\n');
  const status = Number(lines.pop());
  if (status === 401 || status === 403) throw Object.assign(new Error(`HTTP ${status}: the Vercel login has expired or has no access: run vercel login`), { status });
  if (status < 200 || status > 299) throw Object.assign(new Error(`HTTP ${status}`), { status });
  try { return JSON.parse(lines.join('\n')); } catch { throw new Error('Vercel\'s answer was not JSON'); }
}

// ---- parsing ---------------------------------------------------------------------------------
// `[default]` and `[profile x]`; other sections (`[sso-session x]`, `[services x]`) are not profiles.
export function parseAwsConfig(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*\[\s*(default|profile\s+([^\]]+?))\s*\]\s*$/.exec(line);
    if (m) out.push(m[2] ? m[2].trim() : 'default');
  }
  return [...new Set(out)];
}

// GET /v2/teams. A team without a string id and slug is skipped and counted, never guessed at.
//   -> { teams: [{ id, slug, name, plan }], skipped }
export function parseVercelTeams(body) {
  const list = Array.isArray(body?.teams) ? body.teams : [];
  const teams = [];
  let skipped = 0;
  for (const t of list) {
    if (typeof t?.id !== 'string' || typeof t?.slug !== 'string') { skipped++; continue; }
    const plan = typeof t.billing?.plan === 'string' ? t.billing.plan : 'unknown';
    teams.push({ id: t.id, slug: t.slug, name: typeof t.name === 'string' ? t.name : t.slug, plan });
  }
  return { teams, skipped };
}

// GET /v9/projects?teamId=…  -> { projects: [name], next: cursor | null }
export function parseVercelProjects(body) {
  const list = Array.isArray(body?.projects) ? body.projects : [];
  const next = body?.pagination?.next;
  return {
    projects: list.map((p) => p?.name).filter((n) => typeof n === 'string'),
    next: typeof next === 'number' || typeof next === 'string' ? next : null,
  };
}

// ---- detection -------------------------------------------------------------------------------
const run = (cmd, args) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }); }
  catch { return ''; }
};
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

export const ghLogin = () => run('gh', ['api', 'user', '--jq', '.login']).trim() || null;

const vercelGet = async (path, token) => JSON.parse(await vercelText(path, token));

// -> { auth, teams: [{ id, slug, name, plan, projects: [name] }], error }
/** @returns {Promise<{ auth: string, teams: { id: string, slug: string, name: string, plan: string, projects: string[] }[], error: string | null }>} */
export async function detectVercel() {
  const auth = vercelAuthPath();
  const token = vercelToken(auth);
  if (!token) return { auth, teams: [], error: `not signed in (no token in ${tilde(auth)}): run vercel login` };
  try {
    const { teams, skipped } = parseVercelTeams(await vercelGet('/v2/teams?limit=100', token));
    for (const t of teams) {
      t.projects = [];
      let until = null;
      for (let page = 0; page < 20; page++) {
        const q = `/v9/projects?teamId=${encodeURIComponent(t.id)}&limit=100${until != null ? `&until=${until}` : ''}`;
        const { projects, next } = parseVercelProjects(await vercelGet(q, token));
        t.projects.push(...projects);
        if (next == null || !projects.length) break;
        until = next;
      }
    }
    return { auth, teams, error: skipped ? `${skipped} team(s) without an id and slug skipped` : null };
  } catch (e) {
    return { auth, teams: [], error: `could not read teams: ${e.message}` };
  }
}

// repos: [{ slug, ghRepo }] from the configured repo configs.
//   -> { repos, login, vercel, aws: { path, profiles, error } }
export async function detect({ repos }) {
  const awsPath = awsConfigPath();
  const awsText = read(awsPath);
  return {
    repos,
    login: ghLogin(),
    vercel: await detectVercel(),
    aws: { path: awsPath, profiles: parseAwsConfig(awsText), error: awsText == null ? `no AWS config at ${tilde(awsPath)}` : null },
  };
}

// ---- names -----------------------------------------------------------------------------------
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const repoName = (ghRepo) => String(ghRepo).split('/').pop();

// The longest known name a source's own name contains (`prninja-admin` -> `pr-ninja`), or null.
export function matchName(text, names) {
  const s = squash(text);
  let best = null;
  for (const n of names) {
    const q = squash(n);
    if (q.length >= 3 && s.includes(q) && (!best || q.length > squash(best).length)) best = n;
  }
  return best;
}

// An AWS profile's name for itself when it matches nothing: less a role suffix.
const ROLE_SUFFIX = /[-_](admin|administrator|dev|developer|prod|production|staging|readonly|read-only|billing)$/i;
const ownName = (profile) => profile.replace(ROLE_SUFFIX, '') || profile;

// ---- entries ---------------------------------------------------------------------------------
// One entry per source: github { key: owner/name, account, readable }, vercel { key: team/project
// or team, teamId, team, plan, project }, aws { key: profile, credit }, neon { key: org/project or org,
// orgId, plan, fee, prices, project }. Each has a name and repo. Neon's are written by hand: nothing detects them.
export const entryId = (e) => `${e.supplier}:${e.key}`;

function detectedEntries(found, names) {
  const out = [];
  for (const r of found.repos) {
    const account = r.ghRepo.split('/')[0];
    out.push({ supplier: 'github', key: r.ghRepo, name: repoName(r.ghRepo), account,
      readable: found.login ? account.toLowerCase() === found.login.toLowerCase() : null });
  }
  for (const t of found.vercel?.teams ?? []) {
    const team = { teamId: t.id, team: t.slug, plan: t.plan };
    const byTeam = matchName(t.slug, names) ?? matchName(t.name, names);
    if (!t.projects?.length) out.push({ supplier: 'vercel', key: t.slug, name: byTeam ?? t.slug, ...team, project: null });
    for (const p of t.projects ?? []) {
      out.push({ supplier: 'vercel', key: `${t.slug}/${p}`, name: matchName(p, names) ?? byTeam ?? p, ...team, project: p });
    }
  }
  for (const p of found.aws?.profiles ?? []) {
    out.push({ supplier: 'aws', key: p, name: matchName(p, names) ?? ownName(p), credit: null });
  }
  return out;
}

const FACTS = { github: ['account', 'readable'], vercel: ['teamId', 'team', 'plan'], aws: [], neon: [] };

// The user's changes to a proposal, from the CLI's flags.
//   --name <supplier>:<key>=<name>   --drop <supplier>:<key>
//   --actions-budget <usd>           --credit <profile>=<usd>@<YYYY-MM-DD>
export function parseEdits(args) {
  const edits = { names: {}, drop: [], budget: undefined, credits: {} };
  for (let i = 0; i < args.length; i++) {
    const [flag, v] = [args[i], args[i + 1]];
    if (!['--name', '--drop', '--actions-budget', '--credit'].includes(flag)) throw new Error(`costs: unknown option ${flag}`);
    if (v == null) throw new Error(`costs: ${flag} needs a value`);
    i++;
    if (flag === '--drop') { edits.drop.push(v); continue; }
    if (flag === '--actions-budget') {
      const n = Number(v.replace(/^\$/, ''));
      if (!(n >= 0) || v.trim() === '') throw new Error(`costs: --actions-budget wants dollars, got "${v}"`);
      edits.budget = n;
      continue;
    }
    const eq = v.lastIndexOf('=');
    if (eq <= 0) throw new Error(`costs: ${flag} wants <source>=<value>, got "${v}"`);
    const [k, val] = [v.slice(0, eq), v.slice(eq + 1)]; // cut-ok: to an '=''s position
    if (flag === '--name') {
      if (!val.trim()) throw new Error(`costs: --name ${k} needs a name`);
      edits.names[k] = val.trim();
      continue;
    }
    const m = /^\$?(\d+(?:\.\d+)?)@(\d{4}-\d{2}-\d{2})$/.exec(val);
    if (!m) throw new Error(`costs: --credit wants <profile>=<usd>@<YYYY-MM-DD>, got "${v}"`);
    edits.credits[k] = { usd: Number(m[1]), ends: m[2] };
  }
  return edits;
}

// Saved entries keep their name and credit, with their facts refreshed from what was found; a found
// source not saved yet is new; a saved one not found is kept and said. Then the user's edits.
//   -> { entries: [{ ...entry, status }], budget: { actionsUsd }, logins }
export function propose({ found, saved, edits = parseEdits([]), today }) {
  const repoOf = Object.fromEntries(found.repos.map((r) => [repoName(r.ghRepo), r.slug]));
  const savedEntries = saved?.entries ?? [];
  const names = [...new Set([...Object.keys(repoOf), ...savedEntries.map((e) => e.name)])];
  const detected = new Map(detectedEntries(found, names).map((e) => [entryId(e), e]));
  // A supplier that could not be read says nothing about whether a saved source still exists.
  const looked = { github: true, vercel: !found.vercel?.error, aws: !found.aws?.error };
  const entries = [];
  for (const s of savedEntries) {
    const d = detected.get(entryId(s));
    detected.delete(entryId(s));
    if (!d) { entries.push({ ...s, status: looked[s.supplier] ? 'not found' : 'saved' }); continue; }
    const changed = FACTS[s.supplier].some((k) => d[k] !== s[k]);
    entries.push({ ...s, ...Object.fromEntries(FACTS[s.supplier].map((k) => [k, d[k]])), status: changed ? 'changed' : 'saved' });
  }
  for (const d of detected.values()) entries.push({ ...d, status: 'new' });

  const ids = new Set(entries.map(entryId));
  for (const id of [...edits.drop, ...Object.keys(edits.names)]) {
    if (!ids.has(id)) throw new Error(`costs: no source ${id} (sources are <supplier>:<key>, as the proposal lists them)`);
  }
  const kept = entries.filter((e) => !edits.drop.includes(entryId(e)));
  for (const e of kept) {
    if (edits.names[entryId(e)]) e.name = edits.names[entryId(e)];
    e.repo = repoOf[e.name] ?? null;
  }
  for (const [profile, c] of Object.entries(edits.credits)) {
    const e = kept.find((x) => x.supplier === 'aws' && x.key === profile);
    if (!e) throw new Error(`costs: no AWS profile ${profile} in the proposal`);
    e.credit = { ...c, entered: today };
  }
  const budget = { actionsUsd: edits.budget !== undefined ? edits.budget : saved?.budget?.actionsUsd ?? null };
  const logins = { github: 'gh', vercel: tilde(found.vercel?.auth ?? vercelAuthPath()), aws: tilde(found.aws?.path ?? awsConfigPath()), neon: tilde(neonKeyPath()) };
  return { entries: kept, budget, logins };
}

// ---- the file --------------------------------------------------------------------------------
const cell = (v) => `\`${String(v ?? 'none').replace(/\|/g, '\\|')}\``;
const none = (s) => (s === 'none' || s === '' ? null : s);
const byName = (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key);

// A supplier's entries grouped one row per name per account (`id`, its Vercel team or Neon org).
function rowsOf(entries, supplier, id) {
  const rows = new Map();
  for (const e of entries.filter((x) => x.supplier === supplier).sort(byName)) {
    const k = `${e.name}\u0000${e[id]}`;
    if (!rows.has(k)) rows.set(k, { ...e, projects: [] });
    if (e.project) rows.get(k).projects.push(e.project);
  }
  return [...rows.values()];
}
// Vercel entries grouped one row per name per team, and which teams bill more than one name.
function vercelRows(entries) {
  const rows = rowsOf(entries, 'vercel', 'teamId');
  const namesOf = new Map();
  for (const r of rows) namesOf.set(r.teamId, (namesOf.get(r.teamId) ?? new Set()).add(r.name));
  return rows.map((r) => ({ ...r, shared: namesOf.get(r.teamId).size > 1 }));
}

// Neon's billing units, the price key each is priced under, and how many of its metric make one.
// Storage metrics are byte-months, transfer bytes; a GB is 10^9 bytes.
export const NEON_UNITS = Object.freeze([
  { key: 'compute', unit: 'CU-hour', metrics: ['compute_unit_seconds'], per: 3600 },
  { key: 'storage', unit: 'GB-month', metrics: ['root_branch_bytes_month', 'child_branch_bytes_month'], per: 1e9 },
  { key: 'restore', unit: 'GB-month', metrics: ['instant_restore_bytes_month'], per: 1e9 },
  { key: 'snapshots', unit: 'GB-month', metrics: ['snapshot_storage_bytes_month'], per: 1e9 },
  { key: 'transfer', unit: 'GB', metrics: ['public_network_transfer_bytes'], per: 1e9 },
  { key: 'branches', unit: 'branch-month', metrics: ['extra_branches_month'], per: 1 },
]);
// `compute=0.14, storage=0.35`  -> { compute: 0.14, storage: 0.35 }; a value that is not a number is NaN.
export const parsePrices = (s) => Object.fromEntries((none(s) ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  .map((p) => { const eq = p.indexOf('='); return eq < 0 ? [p, NaN] : [p.slice(0, eq).trim(), p.slice(eq + 1).trim() === '' ? NaN : Number(p.slice(eq + 1).replace(/^\$/, ''))]; })); // cut-ok: to an '=''s position
const pricesText = (prices) => Object.entries(prices ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');

// Neon entries grouped one row per name per org.
const neonRows = (entries) => rowsOf(entries, 'neon', 'orgId');

export function renderCosts({ entries, budget, logins }) {
  const of = (s) => entries.filter((e) => e.supplier === s).sort(byName);
  const yn = (v) => (v == null ? 'unknown' : v ? 'yes' : 'no');
  return [
    '# Cost sources',
    '',
    'Which GitHub repos, Vercel teams and projects and AWS profiles bill each name, for every repo on',
    'this computer. Written by `desk-env costs write` once you confirmed the proposal in',
    '`/desk-setup costs`; run it again to see what is new. Repo `none` is a name with no repo in desk.',
    'No token is kept here: Logins says where each supplier\'s login lives.',
    '',
    '## GitHub',
    '',
    '| Name | Repo | GitHub repo | Account | Readable |',
    '|---|---|---|---|---|',
    ...of('github').map((e) => `| ${cell(e.name)} | ${cell(e.repo)} | ${cell(e.key)} | ${cell(e.account)} | ${cell(yn(e.readable))} |`),
    '',
    '## Vercel',
    '',
    '| Name | Repo | Team id | Team | Plan | Plan shared | Projects |',
    '|---|---|---|---|---|---|---|',
    ...vercelRows(entries).map((r) => `| ${cell(r.name)} | ${cell(r.repo)} | ${cell(r.teamId)} | ${cell(r.team)} | ${cell(r.plan)} | ${cell(yn(r.shared))} | ${cell(r.projects.join(', ') || 'none')} |`),
    '',
    '## AWS',
    '',
    '| Name | Repo | Profile | Credit (USD) | Credits end | Credit entered |',
    '|---|---|---|---|---|---|',
    ...of('aws').map((e) => `| ${cell(e.name)} | ${cell(e.repo)} | ${cell(e.key)} | ${cell(e.credit?.usd)} | ${cell(e.credit?.ends)} | ${cell(e.credit?.entered)} |`),
    '',
    '## Neon',
    '',
    'Filled in by hand, from each org\'s Billing page: the plan, its monthly fee, and the price of each',
    `unit used, as ${NEON_UNITS.map((u) => `\`${u.key}\` per ${u.unit}`).join(', ')}.`,
    'An org on the `free` plan is not read. A fee on an org that bills more than one name is shared.',
    '',
    '| Name | Repo | Org id | Plan | Monthly fee (USD) | Projects | Prices (USD) |',
    '|---|---|---|---|---|---|---|',
    ...neonRows(entries).map((r) => `| ${cell(r.name)} | ${cell(r.repo)} | ${cell(r.orgId)} | ${cell(r.plan)} | ${cell(r.fee)} | ${cell(r.projects.join(', ') || 'none')} | ${cell(pricesText(r.prices) || 'none')} |`),
    '',
    '## Budget',
    '',
    '| Key | Value |',
    '|---|---|',
    `| \`actions-budget-usd\` | ${cell(budget?.actionsUsd)} |`,
    '',
    '## Logins',
    '',
    '| Supplier | Where |',
    '|---|---|',
    ...SUPPLIERS.map((s) => `| \`${s}\` | ${cell(logins?.[s])} |`),
    '',
  ].join('\n');
}

// -> { exists, entries, budget: { actionsUsd }, logins }; a missing file is no cost sources.
export function parseCosts(text) {
  const out = { exists: true, entries: [], budget: { actionsUsd: null }, logins: {} };
  let section = null;
  let header = false;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    const h = /^##\s+(.+)$/.exec(line);
    if (h) { section = h[1].trim().toLowerCase(); header = false; continue; }
    if (!section || !line.startsWith('|')) { header = false; continue; }
    const c = splitRow(line).map(unquote);
    if (c.every((x) => /^:?-{2,}:?$/.test(x) || x === '')) continue;
    if (!header) { header = true; continue; }
    const [name, repo] = [c[0], none(c[1])];
    if (section === 'github') {
      out.entries.push({ supplier: 'github', key: c[2], name, repo, account: c[3], readable: c[4] === 'yes' ? true : c[4] === 'no' ? false : null });
    } else if (section === 'vercel') {
      const team = { name, repo, teamId: c[2], team: c[3], plan: c[4] };
      const projects = none(c[6])?.split(',').map((p) => p.trim()).filter(Boolean) ?? [];
      if (!projects.length) out.entries.push({ supplier: 'vercel', key: c[3], ...team, project: null });
      for (const p of projects) out.entries.push({ supplier: 'vercel', key: `${c[3]}/${p}`, ...team, project: p });
    } else if (section === 'aws') {
      const usd = none(c[3]);
      out.entries.push({ supplier: 'aws', key: c[2], name, repo,
        credit: usd == null ? null : { usd: Number(usd), ends: none(c[4]), entered: none(c[5]) } });
    } else if (section === 'neon') {
      const fee = none(c[4]);
      const org = { name, repo, orgId: c[2], plan: String(c[3] ?? '').toLowerCase(), fee: fee == null ? null : Number(fee.replace(/^\$/, '')), prices: parsePrices(c[6]) };
      const projects = none(c[5])?.split(',').map((p) => p.trim()).filter(Boolean) ?? [];
      if (!projects.length) out.entries.push({ supplier: 'neon', key: c[2], ...org, project: null });
      for (const p of projects) out.entries.push({ supplier: 'neon', key: `${c[2]}/${p}`, ...org, project: p });
    } else if (section === 'budget' && name === 'actions-budget-usd') {
      const v = none(c[1]);
      out.budget.actionsUsd = v == null ? null : Number(v);
    } else if (section === 'logins') {
      out.logins[name] = none(c[1]);
    }
  }
  return out;
}

export const readCosts = (path) => (path && existsSync(path)
  ? parseCosts(readFileSync(path, 'utf8'))
  : { exists: false, entries: [], budget: { actionsUsd: null }, logins: {} });

// Each name's sources as data: { name: { repo, github: [...], vercel: [...], aws: [...], neon: [...] } }.
export function costsByName(costs) {
  const out = {};
  for (const e of costs.entries) {
    const n = (out[e.name] ??= { repo: e.repo, github: [], vercel: [], aws: [], neon: [] });
    n.repo ??= e.repo;
    if (e.supplier === 'github') n.github.push({ repo: e.key, account: e.account, readable: e.readable });
    if (e.supplier === 'aws') n.aws.push({ profile: e.key, credit: e.credit });
  }
  for (const r of vercelRows(costs.entries)) {
    out[r.name].vercel.push({ teamId: r.teamId, team: r.team, plan: r.plan, shared: r.shared, projects: r.projects });
  }
  for (const r of neonRows(costs.entries)) {
    out[r.name].neon.push({ orgId: r.orgId, plan: r.plan, fee: r.fee, prices: r.prices, projects: r.projects });
  }
  return out;
}

// ---- billing pages ---------------------------------------------------------------------------
// Each supplier's page for what it charged this month. Vercel's is the team's; AWS's is Cost
// Explorer, which opens on whichever account the browser is signed in to.
export function billingUrl(supplier, { team } = {}) {
  if (supplier === 'github') return 'https://github.com/settings/billing/usage';
  if (supplier === 'vercel') return team ? `https://vercel.com/${team}/~/usage` : null;
  if (supplier === 'aws') return 'https://console.aws.amazon.com/costmanagement/home#/cost-explorer';
  if (supplier === 'neon') return 'https://console.neon.tech/';
  return null;
}

// ---- comparable API costs in GBP -------------------------------------------------------------
// What given tokens and fees cost at dated tariffs, in the tariff's own currency and in GBP. Every
// amount is an exact decimal string, never rounded, and one that cannot be known is null with its reason
// in `missing`, never 0. Prices are whole millionths of the currency, per million tokens
// (`micro_per_mtok`, as models-store.mjs keeps them); FX and tax rates are decimal strings.
//   tariff  { route, currency, tax: 'exclusive' | 'inclusive' | null, tax_rate, from, to, source,
//             prices: { <kind>: micros }, over?: { above, prices } }
//   fx      { currency, gbp: '<GBP per 1 of it>', from, to, source }
// Each is in force from `from` up to, not at, `to` (null while it still stands). `over` prices a request
// whose prompt is past `above` tokens.
const PROMPT_KINDS = ['input', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'cache_write'];
// `cache_write` is writes whose cache lifetime was not reported.
const CHARGED_KINDS = [...PROMPT_KINDS, 'reasoning', 'output'];
const ALWAYS_COUNTED = ['input', 'cache_read', 'output'];
export const CACHE_SHARES = Object.freeze([0, 50, 95]);

const whole = (v) => Number.isSafeInteger(v) && v >= 0;
// A time in UTC, as `2026-12-23T11:00:00Z`: one with no zone would mean another moment on each computer.
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
export const isUtcTime = (v) => typeof v === 'string' && UTC.test(v) && Number.isFinite(Date.parse(v));
const DECIMAL = /^\d+(?:\.\d+)?$/;
const isDecimal = (v) => typeof v === 'string' && DECIMAL.test(v);
// An exact decimal: n / 10^d.
const decimal = (s) => { const [w, f = ''] = s.split('.'); return { n: BigInt(w + f), d: f.length }; };
const ZERO = decimal('0'), ONE = decimal('1');
const times = (a, b) => ({ n: a.n * b.n, d: a.d + b.d });
const plus = (a, b) => { const d = Math.max(a.d, b.d); return { n: a.n * 10n ** BigInt(d - a.d) + b.n * 10n ** BigInt(d - b.d), d }; };
function decimalText({ n, d }) {
  const s = String(n).padStart(d + 1, '0');
  return d ? `${s.slice(0, -d)}.${s.slice(-d)}`.replace(/\.?0+$/, '') : s; // cut-ok: at the decimal point
}

const PRICED_KINDS = new Set(CHARGED_KINDS);
const pricesOk = (p) => !!p && Object.entries(p).every(([k, v]) => PRICED_KINDS.has(k) && whole(v));
const termsOk = (t) => /^[A-Z]{3}$/.test(t.currency ?? '') && ['exclusive', 'inclusive', null].includes(t.tax) && (t.tax_rate == null || isDecimal(t.tax_rate));
const intervalOk = (r) => isUtcTime(r.from) && (r.to === null || (isUtcTime(r.to) && Date.parse(r.to) > Date.parse(r.from)));
function checked(what, list, ok) {
  for (const r of list) if (!ok(r)) throw new Error(`costs: not a sound ${what}: ${JSON.stringify(r)}`);
}
const tariffOk = (t) => !!t.route && termsOk(t) && intervalOk(t) && pricesOk(t.prices) && (t.over == null || (whole(t.over.above) && pricesOk(t.over.prices)));
const fxOk = (r) => /^[A-Z]{3}$/.test(r.currency ?? '') && isDecimal(r.gbp) && decimal(r.gbp).n > 0n && intervalOk(r);
// A kind of token nobody charges for would be left out of the bill unsaid, so it is refused.
const usageOk = (u) => !!u.route && !!u.tokens && Object.keys(u.tokens).every((k) => PRICED_KINDS.has(k) || k === 'reasoning_in_output');

// The one record of `list` in force for all of `at` to `until`, or why there is none: a span two records
// share is not split between them.  -> { record } | { why }
function inForce(list, { at, until }, what) {
  if (!isUtcTime(at) || (until != null && !isUtcTime(until))) return { why: 'time_unknown' };
  const start = Date.parse(at), end = until == null ? start : Date.parse(until);
  const ends = (r) => (r.to === null ? Infinity : Date.parse(r.to));
  const hit = list.filter((r) => Date.parse(r.from) <= end && ends(r) > start);
  if (hit.some((a, i) => hit.slice(i + 1).some((b) => Date.parse(a.from) < ends(b) && Date.parse(b.from) < ends(a)))) return { why: `${what}_overlap` };
  if (hit.length > 1) return { why: `${what}_changed` };
  const [r] = hit;
  return r && end >= start && Date.parse(r.from) <= start && ends(r) > end ? { record: r } : { why: `no_${what}` };
}
const fxFor = (currency, fx, when, kept) => (currency === 'GBP' ? { rate: ONE, record: null }
  : (({ record, why }) => ({ rate: record && decimal(record.gbp), record: record ?? null, why }))(kept ? { record: kept } : inForce(fx.filter((r) => r.currency === currency), when, 'fx')));

// One charge from its amount in the source currency (null with `why`), on `terms`' tax basis.
function charge(kind, tokens, price, amount, why, terms, fx) {
  const free = amount?.n === 0n;
  const gbp = free ? ZERO : amount && fx.rate ? times(amount, fx.rate) : null;
  const tax = free || terms?.tax === 'inclusive' ? ONE : terms?.tax === 'exclusive' && terms.tax_rate != null ? plus(ONE, decimal(terms.tax_rate)) : null;
  const withTax = gbp && tax ? times(gbp, tax) : null;
  const missing = { ...(amount ? {} : { amount: why }), ...(gbp ? {} : { gbp: why ?? fx.why }), ...(withTax ? {} : { gbp_with_tax: why ?? (gbp ? 'tax_unknown' : fx.why) }) };
  const said = (v) => v && decimalText(v);
  return { kind, tokens, price, amount: said(amount), gbp: said(gbp), gbp_with_tax: said(withTax), missing };
}

// The tokens charged for by kind, each { n } or { why }. Reasoning the output already counts comes out of
// it, so it is billed once; where nothing says whether it does, neither is known.
function chargedTokens(t, prices) {
  const out = {};
  for (const k of CHARGED_KINDS) if (t[k] !== undefined || ALWAYS_COUNTED.includes(k)) out[k] = whole(t[k]) ? { n: t[k] } : { why: 'tokens_unknown' };
  const both = (why) => { out.reasoning = { why }; out.output = { why }; };
  if (!out.reasoning) {
    if (t.reasoning_in_output === false) out.reasoning = { why: 'tokens_unknown' };
    else if (prices?.reasoning != null && out.output.n !== 0) out.output = { why: 'reasoning_unknown' };
    return out;
  }
  if (out.reasoning.n === 0 || t.reasoning_in_output === false) return out;
  if (t.reasoning_in_output !== true) both('reasoning_basis_unknown');
  else if (out.reasoning.why || out.output.why) both('tokens_unknown');
  else if (out.reasoning.n > out.output.n) both('reasoning_over_output');
  else out.output = { n: out.output.n - out.reasoning.n };
  return out;
}
// The tokens of a prompt, or null where any of its kinds is unknown.
function promptOf(t) {
  const kinds = PROMPT_KINDS.filter((k) => t[k] !== undefined || ALWAYS_COUNTED.includes(k));
  return kinds.every((k) => whole(t[k])) ? kinds.reduce((n, k) => n + t[k], 0) : null;
}
// The prices usage `u` runs at under tariff `t`. Several requests' summed prompt past the threshold does
// not say which of them were past it.
function pricesFor(t, u) {
  if (!t.over) return { prices: t.prices };
  const prompt = promptOf(u.tokens);
  if (prompt != null && prompt <= t.over.above) return { prices: t.prices };
  return prompt != null && u.requests === 1 ? { prices: t.over.prices } : { why: 'tier_unknown' };
}

function usageLine(u, tariffs, fx) {
  const got = u.basis?.tariff ? { record: u.basis.tariff } : inForce(tariffs.filter((t) => t.route === u.route), u, 'tariff');
  const t = got.record ?? null;
  const rate = t ? fxFor(t.currency, fx, u, u.basis?.tariff && u.basis.fx) : { why: got.why, record: null };
  const at = t ? pricesFor(t, u) : { why: got.why };
  const charges = Object.entries(chargedTokens(u.tokens, at.prices)).map(([k, { n, why }]) => {
    const price = at.prices?.[k] ?? (k === 'reasoning' ? at.prices?.output : null) ?? null;
    const no = why ?? (n === 0 ? null : at.why ?? (price == null ? 'no_price' : null));
    const amount = no ? null : n === 0 ? ZERO : { n: BigInt(n) * BigInt(price), d: 12 };
    return charge(k, n ?? null, price, amount, no, t, rate);
  });
  return { ...u, basis: { tariff: t, fx: rate.record }, charges };
}
function feeLine(f, fx) {
  const rate = fxFor(f.currency, fx, f, f.basis?.fx);
  const amount = whole(f.amount) ? { n: BigInt(f.amount), d: 6 } : null;
  return { ...f, basis: { fx: rate.record }, charges: [charge('fixed_fee', null, null, amount, amount ? null : 'amount_unknown', f, rate)] };
}

// Charges added up in GBP: `known` is what could be costed, and `total` is null where any part could not.
function summed(rows) {
  const of = (field) => {
    const known = decimalText(rows.reduce((s, { c }) => (c[field] == null ? s : plus(s, decimal(c[field]))), ZERO));
    return { known, total: rows.some(({ c }) => c[field] == null) ? null : known };
  };
  // Amounts before tax and amounts with it do not add up to either.
  const bases = new Set(rows.filter(({ c }) => c.amount != null && c.amount !== '0').map(({ tax }) => tax));
  return { gbp: bases.size > 1 ? { known: null, total: null } : of('gbp'), gbp_with_tax: of('gbp_with_tax') };
}

// What `usage` and `fees` cost.
//   usage  [{ route, at, until?, requests?, tokens: { input, cache_read, cache_write_5m?, cache_write_1h?,
//            cache_write?, output, reasoning?, reasoning_in_output? } }]   `input` is the uncached input;
//            `until` is given where the tokens were spent over a span; `requests` 1 where it is one request
//   fees   [{ name, at, amount: micros, currency, tax, tax_rate }]   each charged whole, at `at`
// Each line comes back with its charges and its `basis`, the tariff and rate it was costed at. A line
// given with a basis keeps it, so a saved bill's lines cost the same whatever the tables say since.
//   -> { v, lines, fees, by_kind: { <kind>: { gbp, gbp_with_tax } }, total: { gbp, gbp_with_tax }, unknown: [reason] },
//      each sum { known, total }, `gbp` on the tariffs' own tax basis and null where they differ
export function costBill({ usage = [], fees = [], tariffs = [], fx = [] }) {
  checked('usage', usage, usageOk);
  checked('tariff', [...tariffs, ...usage.map((u) => u.basis?.tariff).filter(Boolean)], tariffOk);
  checked('exchange rate', [...fx, ...[...usage, ...fees].map((u) => u.basis?.fx).filter(Boolean)], fxOk);
  checked('fee', fees, (f) => !!f.name && termsOk(f));
  const lines = usage.map((u) => usageLine(u, tariffs, fx));
  const paid = fees.map((f) => feeLine(f, fx));
  const rows = [...lines.flatMap((l) => l.charges.map((c) => ({ c, tax: l.basis.tariff?.tax ?? null }))), ...paid.flatMap((f) => f.charges.map((c) => ({ c, tax: f.tax })))];
  const kinds = [...CHARGED_KINDS, 'fixed_fee'].filter((k) => rows.some(({ c }) => c.kind === k));
  const total = summed(rows);
  return { v: 1, lines, fees: paid, by_kind: Object.fromEntries(kinds.map((k) => [k, summed(rows.filter(({ c }) => c.kind === k))])), total,
    unknown: [...new Set([...rows.flatMap(({ c }) => Object.values(c.missing)), ...(total.gbp.known == null ? ['mixed_tax_basis'] : [])])].sort() };
}

// Tokens `t` as if `share` percent of the same prompt had been read from the cache and the rest were
// uncached input, with no cache writes: a cached token count that is not whole is rounded down.
export function atCacheShare(t, share) {
  const prompt = promptOf(t);
  const read = prompt == null ? null : Number(BigInt(prompt) * BigInt(share) / 100n);
  const { output, reasoning, reasoning_in_output } = t;
  return { input: prompt == null ? null : prompt - read, cache_read: read, output, reasoning, reasoning_in_output };
}
// costBill for the usage as measured and at each of CACHE_SHARES.  -> { measured, cache_0, cache_50, cache_95 }
export function cacheScenarios({ usage = [], ...rest }) {
  const at = (share) => costBill({ ...rest, usage: usage.map((u) => ({ ...u, tokens: atCacheShare(u.tokens, share) })) });
  return { measured: costBill({ ...rest, usage }), ...Object.fromEntries(CACHE_SHARES.map((s) => [`cache_${s}`, at(s)])) };
}

// ---- a plan fee over what its allowance went on ----------------------------------------------
// A decimal amount in whole millionths, a half rounded up.
function micros(text) {
  const { n, d } = decimal(text), one = 10n ** BigInt(d);
  return (n * 2_000_000n + one) / (2n * one);
}
// Whole number `total` split in proportion to `weights`, the parts adding up to it exactly: what rounding
// down leaves goes one each to the largest remainders. null where no weight is over 0.
function splitWhole(total, weights) {
  if (!weights.every((w) => Number.isFinite(w) && w >= 0)) throw new Error(`costs: not weights to split by: ${JSON.stringify(weights)}`);
  const units = weights.map((w) => BigInt(Math.round(w * 1e6)));
  const all = units.reduce((n, u) => n + u, 0n);
  if (all === 0n) return null;
  const parts = units.map((u, i) => ({ i, n: total * u / all, left: total * u % all }));
  const short = Number(total - parts.reduce((n, p) => n + p.n, 0n));
  for (const p of [...parts].sort((a, b) => (a.left === b.left ? a.i - b.i : a.left > b.left ? -1 : 1)).slice(0, short)) p.n += 1n; // cut-ok: a list
  return parts.map((p) => Number(p.n));
}
// One plan fee (as costBill's `fees` take it) split by `weights`, in whole millionths of its own currency and
// of GBP, each adding up to the fee exactly. Either is null where it is not known, the reason in `missing`.
//   -> { currency, amount: [micros] | null, gbp: [micros] | null, missing }
export function splitPlanFee({ fee, fx = [], weights }) {
  const [{ currency, charges: [c] }] = costBill({ fees: [fee], fx }).fees;
  const of = (text) => (text == null ? null : splitWhole(micros(text), weights));
  return { currency, amount: of(c.amount), gbp: of(c.gbp), missing: c.missing };
}

// ---- what the conversation is shown ----------------------------------------------------------
const detail = (e) => {
  if (e.supplier === 'github') return `account ${e.account}, ${e.readable == null ? 'readable unknown (gh signed out)' : e.readable ? 'readable' : 'not readable: another account'}`;
  if (e.supplier === 'vercel') return `team ${e.team} (${e.teamId}), plan ${e.plan}`;
  if (e.supplier === 'neon') return `org ${e.orgId}, plan ${e.plan}`;
  return e.credit ? `credit $${e.credit.usd} until ${e.credit.ends}, entered ${e.credit.entered}` : 'no credit entered';
};

export function proposalLines({ entries, budget }) {
  const rows = [...entries].sort((a, b) => a.name.localeCompare(b.name) || SUPPLIERS.indexOf(a.supplier) - SUPPLIERS.indexOf(b.supplier) || a.key.localeCompare(b.key));
  const head = ['NAME', 'REPO', 'SOURCE', 'DETAIL', 'STATUS'];
  const body = rows.map((e) => [e.name, e.repo ?? 'none (no repo in desk)', entryId(e), detail(e), e.status ?? '']);
  const shared = vercelRows(entries).filter((r) => r.shared).map((r) => r.team);
  return [
    ...columns(head, body), '',
    ...[...new Set(shared)].map((t) => `vercel team ${t} bills more than one name: its plan is saved as shared`),
    `github actions budget: ${budget.actionsUsd == null ? 'none set' : `$${budget.actionsUsd} a month`}`,
  ];
}
