// Subscriptions: the Claude and Codex logins desk may use on this computer, each a config folder
// marked as its tool's one `default` or as `unused`. Every reader still gets a rule: default reads as
// in rotation and unused as standby. A file in the older rules (in rotation, standby, off) is migrated
// by migrateLogins: each tool's first login in rotation, or its first listed, becomes its default.
//
// One file per computer, ~/.config/desk/subscriptions.md (desk-env.mjs owns the path), beside
// machine.md and costs.md and read by every repo. With no file, desk has one login per tool: Claude's
// ~/.claude and Codex's ~/.codex, each its tool's default, with no config folder override. A tool the
// file lists no login for keeps that default.
//
// The account check signs nothing in and reads no credential: a Claude login's account is what
// `claude auth status --json` says under its CLAUDE_CONFIG_DIR, and its plan is oauthAccount's
// planDisplayName in that folder's .claude.json (~/.claude.json for the default login). A Codex login
// is `codex login status` under its CODEX_HOME, whose output is never shown: it can quote part of an
// API key. Its email and plan are the id_token's payload in that folder's auth.json (codexAccount);
// the access and refresh tokens are never read out. Signed-in folders under ~/.claude-logins and ~/.codex-logins that the file does not
// list are found: unused when there is a file, with no rule when there is none. One with no sign-in, or
// named *.lock, *.tmp or *.bak, is not a login at all (notALogin). A login removed
// from the rules leaves its folder and sign-in alone: the file's Removed table names the folder, so it
// is not found again.
//
// A Claude row may carry an Account: the email the folder belongs to, lowercased. Once any Claude row
// has one the file is in multi-account mode: ~/.claude is no longer one of the Claude logins, and a
// folder is used only while it is signed in to the account it is pinned to. Background code only reads
// the file; the commands a person runs write the pins.
//
// This module imports nothing from desk-env.mjs: desk-env's CLI imports it at run time, and a cycle
// through a module still running its top-level await never settles.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { heldFile } from './build-memo.mjs';
import { parsedFile } from './parse-cache.mjs';
import { basename, dirname, join, resolve } from 'node:path';
import { OWNERS, columns, isRealDay, localDay, splitRow, unquote, vendorKind } from './machine.mjs';
import { ENDPOINTS, OPENCODE_GO, endpointRow, isEndpointKind, servesModel } from './endpoint-subscriptions.mjs';
import { tokenCount } from './model-windows.mjs';
import { limitName, resetText } from './usage-limit.mjs';

export const TOOLS = Object.freeze(['claude', 'codex']);
// An endpoint subscription (endpoint-subscriptions.mjs) is an API key, one file per subscription under
// its kind's key folder, read only by the endpoint proxy. Its row sits in the Logins table among the
// others, so a subscription's number (its place in that table) never moves when another is added.
export const GO = OPENCODE_GO.kind;
export const KINDS = Object.freeze([...TOOLS, ...ENDPOINTS.map((r) => r.kind)]);
export const KIND_LABEL = Object.freeze({ claude: 'Claude', codex: 'Codex', ...Object.fromEntries(ENDPOINTS.map((r) => [r.kind, r.label])) });
// A kind's label after its article, as a sentence gives it: `an OpenCode Go`.
export const aKind = (kind) => `${/^[aeiou]/i.test(KIND_LABEL[kind]) ? 'an' : 'a'} ${KIND_LABEL[kind]}`;
// The kinds desk can code and review on today; a kind joins its list once its runner has merged. Every
// endpoint subscription kind codes, on worker-endpoint.mjs; only OpenCode Go reviews.
export const CODES_ON = Object.freeze(['claude', 'codex', ...ENDPOINTS.map((r) => r.kind)]);
export const REVIEWS_ON = Object.freeze(['codex', 'claude', GO]);
export const ROLES = Object.freeze(['coding', 'reviews']);
export const RULES = Object.freeze(['in rotation', 'standby', 'off']);
export const CHECK_TIMEOUT_MS = 20 * 1000;
const home = () => process.env.HOME || homedir();
const expand = (p) => String(p).replace(/^~(?=\/|$)/, home());
export const tilde = (p) => (p === home() ? '~' : p.startsWith(`${home()}/`) ? `~${p.slice(home().length)}` : p);

// Each tool's default folder, the folder its extra logins live under, the variable that points it
// at another folder, and how a person signs a folder in.
const TOOL = {
  claude: { dir: () => join(home(), '.claude'), logins: () => join(home(), '.claude-logins'), env: 'CLAUDE_CONFIG_DIR',
    signIn: (l) => ({ shell: `${l.configDir ? `CLAUDE_CONFIG_DIR=${l.folder} ` : ''}claude`, then: '/login' }) },
  codex: { dir: () => join(home(), '.codex'), logins: () => join(home(), '.codex-logins'), env: 'CODEX_HOME',
    signIn: (l) => ({ shell: `${l.configDir ? `CODEX_HOME=${l.folder} ` : ''}codex login`, then: null }) },
};
export const loginsFolder = (tool) => TOOL[tool].logins();
// The folder an endpoint subscription kind's key files live in, and subscription `name`'s key file there.
export const keysFolder = (kind) => join(expand(process.env.DESK_CONFIG_ROOT ?? join(home(), '.config', 'desk')), endpointRow(kind).keys);
export const keyPath = (kind, name) => join(keysFolder(kind), `${name}.key`);
export const goKeysFolder = () => keysFolder(GO);
// How a person signs a login in: the shell command to paste into a terminal, then what to type in the
// tool it opens, or null.   -> { shell, then }
export const signInParts = (login) => TOOL[login.tool].signIn(login);
export const signInCommand = (login) => { const p = signInParts(login); return p.then ? `${p.shell}, then ${p.then}` : p.shell; };
// The one cloud start a person runs on a Claude login in a terminal, to answer what a first start there
// asks (whether the session may use the environment's variables), which no background start can.
export const cloudStartCommand = (login) => `${signInParts(login).shell} --cloud "<any prompt>"`;

// The first-run prompts a Claude Code start waits on, which nothing answers from a background process:
// `name` is how a person is told which one, `seen` what of it the start's captured output shows, `key`
// the field Claude Code records its answer under in the login's .claude.json projects[<checkout>]
// (none for the cloud environment's variables, which are not recorded there), `answer` what to choose,
// and `cloud` whether the start that shows it is `claude --cloud` rather than plain `claude`.
export const FIRST_RUN = Object.freeze({
  trust: { name: 'the folder-trust dialog ("Is this a project you created or one you trust?")', seen: /project you created or one you trust|Yes, I trust this folder|Do you trust the files in this folder/i,
    key: 'hasTrustDialogAccepted', answer: 'choose "Yes, I trust this folder"', cloud: false },
  imports: { name: 'the external imports prompt ("Allow external CLAUDE.md file imports?")', seen: /Allow external CLAUDE\.md file imports/i,
    key: 'hasClaudeMdExternalIncludesApproved', answer: 'choose "Yes" to allow them', cloud: false },
  env: { name: 'the environment-variables prompt (whether the cloud session may use the environment\'s variables)', seen: /environment variables/i,
    key: null, answer: 'answer it', cloud: true },
});
const SHELL_SAFE = /^[\w@%+=:,./~-]+$/;
export const shellWord = (s) => (SHELL_SAFE.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
// `p` as a `cd` argument: its `~` form when that needs no quoting, else the absolute path quoted, as a
// quoted `~` is never expanded.
const cdWord = (p) => (SHELL_SAFE.test(tilde(p)) ? tilde(p) : shellWord(p));
// The first-run prompts `ids` named in order, and what a person runs once in a terminal to answer them
// for `login` in `checkout`: one start answers them all, as each shows after the one before.
//   -> { names, fix }
export function firstRunFix(ids, login, checkout) {
  const ps = [ids].flat().map((id) => FIRST_RUN[id]);
  const start = ps.some((p) => p.cloud) ? cloudStartCommand(login) : signInParts(login).shell;
  return { names: ps.map((p) => p.name).join(', then '),
    fix: `cd ${cdWord(checkout)} && ${start}, then ${ps.map((p) => p.answer).join(', then ')}, and exit` };
}
// A cloud start's park line for first-run prompts `ids`; `gave` is what a start that timed out said.
export function firstRunPark(ids, { who, login, checkout, gave = null }) {
  const { names, fix } = firstRunFix(ids, login, checkout);
  return `claude --cloud on ${who} ${gave ? `gave ${gave}: it is waiting on` : 'would wait on'} ${names}, which nothing answers in the background. Run this once in a terminal, from the checkout: ${fix}`;
}
// The park line for a cloud start `s` (cloud-worker.mjs startCloud) that failed: the first-run prompt
// a timed-out start waits on, else a timeout's one-time cloud start, else what it said.
export function cloudStartPark(s, { who, login, checkout }) {
  if (s.waits) return firstRunPark(s.waits, { who, login, checkout, gave: s.error });
  if (s.timedOut) return `claude --cloud on ${who} gave ${s.error}. A first cloud start on a login asks whether the session may use the environment's variables, and nothing answers that in the background: run this once in a terminal and answer it: ${cloudStartCommand(login)}`;
  return s.error;
}

// The files `@path` imports in a CLAUDE.md, outside code, that exist, followed up to 5 deep as Claude
// Code follows them.   -> absolute paths
const IMPORT = /(?:^|\s)@((?:[^\s\\]|\\ )+)/g;
function importsOf(file, depth = 0, seen = new Set()) {
  if (depth > 5 || seen.has(file)) return [];
  seen.add(file);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
  const out = [];
  for (const m of prose.matchAll(IMPORT)) {
    const raw = m[1].replace(/\\ /g, ' ');
    const p = raw.startsWith('~/') ? join(home(), raw.slice(2)) : resolve(dirname(file), raw);
    try { if (!statSync(p).isFile()) continue; } catch { continue; }
    out.push(p, ...importsOf(p, depth + 1, seen));
  }
  return out;
}
// The files outside `checkout` that its CLAUDE.md chain under `login` imports: the login's own
// CLAUDE.md, each folder's above the checkout, and the checkout's.
export function externalImports(login, checkout) {
  const root = resolve(checkout);
  const chain = [join(login.configDir ?? TOOL.claude.dir(), 'CLAUDE.md')];
  const above = [];
  for (let d = dirname(root); ; d = dirname(d)) { above.unshift(d); if (dirname(d) === d) break; }
  for (const d of above) chain.push(join(d, 'CLAUDE.md'), join(d, 'CLAUDE.local.md'));
  chain.push(join(root, 'CLAUDE.md'), join(root, '.claude', 'CLAUDE.md'), join(root, 'CLAUDE.local.md'));
  const inside = (p) => p === root || p.startsWith(`${root}/`);
  return [...new Set(chain.flatMap((f) => importsOf(f)).filter((p) => !inside(p)))];
}

// The first-run prompts a start of `login` in `checkout` would wait on, from its .claude.json, which is
// read and never written: `trust` unless projects[<checkout or a folder above it>].hasTrustDialogAccepted
// is true (Claude Code takes a trusted parent as trusting the folders under it), and `imports` when the
// CLAUDE.md chain imports a file outside the checkout and projects[<checkout>]
// .hasClaudeMdExternalIncludesApproved is not true. Only `true` counts as answered. A missing file is
// a login that answered nothing; one that does not parse is `unread`, and asks nothing of the caller.
//   -> { gaps: ['trust' | 'imports'], file, unread? }
export function firstRunGaps(login, checkout) {
  const file = claudeJsonPath(login);
  let projects = {};
  if (existsSync(file)) {
    try { projects = parsedFile('login projects', file, () => JSON.parse(readFileSync(file, 'utf8'))?.projects ?? {}); } catch (e) { return { gaps: [], file, unread: e.message }; }
  }
  const root = resolve(checkout);
  const gaps = [];
  let trusted = false;
  for (let d = root; ; d = dirname(d)) { if (projects[d]?.[FIRST_RUN.trust.key] === true) { trusted = true; break; } if (dirname(d) === d) break; }
  if (!trusted) gaps.push('trust');
  if (projects[root]?.[FIRST_RUN.imports.key] !== true && externalImports(login, root).length) gaps.push('imports');
  return { gaps, file };
}
// The repos of `repos` ({ slug, checkout }) whose checkout `login` has a first-run prompt still to answer
// for, each with the prompts' names, the one-time command that answers them (firstRunFix) and a `why`
// line saying so. One whose .claude.json does not parse is left out, as firstRunGaps asks nothing of it.
//   -> [{ slug, checkout, gaps, names, fix, why }]
export function untrustedRepos(login, repos) {
  return repos.flatMap((r) => {
    const { gaps } = firstRunGaps(login, r.checkout);
    if (!gaps.length) return [];
    const { names, fix } = firstRunFix(gaps, login, r.checkout);
    return [{ ...r, gaps, names, fix, why: `claude ${login.name} has not answered ${names} for ${r.checkout}` }];
  });
}

// `in rotation`, `In-Rotation` and `in  rotation` are one rule; anything else is null.
const ruleWords = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, ' ');
export function normRule(v) {
  const s = ruleWords(v);
  return RULES.includes(s) ? s : null;
}
// What the file may say in place of a rule, and the rule every reader gets for it: a tool's one
// `default` login reads as in rotation, and each `unused` one as standby. A `fallback` row an older desk
// wrote reads as unused too, and any write of the file stores it as `unused` (retiredFallbacks). A login
// read from one keeps the word as `stored`, so writing the file back keeps it.
export const STORED_RULES = Object.freeze({ default: 'in rotation', unused: 'standby', fallback: 'standby' });
const storedRule = (v) => { const s = ruleWords(v); return Object.hasOwn(STORED_RULES, s) ? s : null; };
export const ruleError = (v) => `"${v}" is not a rule: use one of ${RULES.map((r) => `\`${r}\``).join(', ')}`;
// What a person is shown for a login: its stored word, else its rule.
export const ruleWord = (l) => l.stored ?? l.rule;

// A login as every reader gets it. configDir is the folder to point the tool at, or null for the
// tool's own default folder (no override).
// account is a Claude login's pinned email, lowercased, or null.
export function login({ tool, name, folder, rule, source, stored, account = null }) {
  const dir = resolve(expand(folder));
  return { tool, name, folder: tilde(dir), dir, configDir: dir === TOOL[tool].dir() ? null : dir, rule, source, ...(stored ? { stored } : {}), account: account ? String(account).toLowerCase() : null };
}
// True when the file has an Account column (`accounts`, which parseSubscriptions sets even when every
// pinned row in it failed to read) or any Claude login has an account: the file is then in
// multi-account mode.
export const multiAccount = (subs) => subs?.accounts === true || (subs?.logins ?? []).some((l) => l.tool === 'claude' && l.account);
export const defaultLogin = (tool) => login({ tool, name: 'default', folder: TOOL[tool].dir(), rule: 'in rotation', source: 'default' });

// The environment a login's tool runs in: the caller's, never with an API key (the call stays on the
// signed-in account), and pointed at the login's folder, or at the default with no override.
export function loginEnv(l, env = process.env) {
  const { ANTHROPIC_API_KEY: _a, OPENAI_API_KEY: _o, CLAUDE_CONFIG_DIR: _c, CODEX_HOME: _h, ...rest } = env;
  return l.configDir ? { ...rest, [TOOL[l.tool].env]: l.configDir } : rest;
}

// ---- the file --------------------------------------------------------------------------------
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The Fees table: each login's plan and monthly fee, as the person entered them in /desk-setup costs.
const FEE_HEADER = 'tool|name|plan|monthly fee (usd)';
// `$200`, `200.00` or `1,000` -> dollars; blank, `-` or `none` -> null (not set); anything else undefined.
export function feeUsd(v) {
  const s = String(v ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
  if (!s || s === '-' || s.toLowerCase() === 'none') return null;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : undefined;
}

// -> { exists, accounts, logins, removed: [{ tool, name, folder, dir, at }], errors: ["line <n>: <why>"] }. A
// malformed row is named and left out; a tool with no good row keeps its default login, except Claude in
// a file with an Account column (`accounts`), which stays in multi-account mode with no login rather
// than fall back to ~/.claude. `removed` are the logins the Removed table (Tool, Name, Folder, Removed)
// names, so setting a rule on one puts back its own folder; `at` is the day it was removed (YYYY-MM-DD),
// null where the table predates that column or says `-`.
// Also -> go: the OpenCode Go rows, each with the account, plan and model its OpenCode Go table row
// gives; repos: each Repos table row's coding and reviews pin ({ kind, name }, a Claude account's
// { email }, or null); pinsMigrated: the file has a Repos table, so it alone holds the repos' pins;
// reviewer: the Reviews table's subscription ({ kind, name }), the reviews default in place of the Codex
// default, or null; coder: the Coding table's Codex subscription ({ kind, name }), the coding default in
// place of the Claude default and any OpenCode Go row, or null; owners: the Owners table's rows
// ({ account, owner }), each Claude account's owner as the person set it.
// Every row carries `seq`, its place among the subscriptions: the Logins table's order, then the logins
// desk adds for a tool the file lists none of.
export function parseSubscriptions(text, { exists = true } = {}) {
  const logins = [];
  const removed = [];
  const errors = [];
  const fees = [];
  const go = [];
  const goInfo = [];
  let repos = null;
  const owners = [];
  let reviewer = null;
  let coder = null;
  let seq = 0;
  let header = null;
  let accounts = false;
  // The endpoint kind whose details table follows: the one whose label the last `## ` heading names.
  let section = GO;
  String(text ?? '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const h = /^##\s+(.+)$/.exec(line);
    if (h) section = ENDPOINTS.find((r) => r.label === h[1].trim())?.kind ?? GO;
    if (!line.startsWith('|')) { header = null; return; }
    const c = splitRow(line).map(unquote);
    if (c.every((x) => /^:?-{2,}:?$/.test(x) || x === '')) return;
    if (!header) {
      header = c.map((x) => x.toLowerCase());
      // A Repos table with no rows yet still holds the pins: no repo's config row is read.
      if (header.join('|') === REPOS_HEADER) repos ??= [];
      return;
    }
    const at = `line ${i + 1}`;
    if (header.join('|') === FEE_HEADER) {
      const [tool, name, plan, usdText] = c;
      const usd = feeUsd(usdText);
      if (c.length !== 4 || !TOOLS.includes(tool) || !NAME.test(name ?? '')) errors.push(`${at}: a fee wants a tool (claude or codex), a name, a plan and a monthly fee`);
      else if (usd === undefined) errors.push(`${at}: ${tool} ${name}: fee "${usdText}" is not dollars`);
      else fees.push({ at, tool, name, fee: { plan: plan && plan !== '-' ? plan : null, usd } });
      return;
    }
    if (header.join('|') === GO_HEADER) {
      const [name, account, plan, model] = c.map((x) => (x === '-' ? '' : x));
      if (c.length !== 4 || !NAME.test(name ?? '')) errors.push(`${at}: ${aKind(section)} row wants a name, an account, a plan and a model (- for none)`);
      else if (account && !EMAIL.test(account)) errors.push(`${at}: ${section} ${name}: account "${account}" is not an email`);
      else goInfo.push({ at, kind: section, name, account: account ? account.toLowerCase() : null, plan: plan || null, model: model || null });
      return;
    }
    if (header.join('|') === REPOS_HEADER) {
      repos ??= [];
      const [slug, ...cells] = c;
      const pins = cells.map(parsePin);
      if (c.length !== 3 || !/^[\w.-]+$/.test(slug ?? '')) errors.push(`${at}: a Repos row wants a repo, its coding pin and its reviews pin (- for the default)`);
      else if (pins.some((p) => p === undefined)) errors.push(`${at}: ${slug}: a pin is <kind> <name> (${KINDS.join(', ')}), a Claude account's email, or -`);
      else if (repos.some((r) => r.slug === slug)) errors.push(`${at}: ${slug} repeats a repo`);
      else repos.push({ slug, coding: pins[0], reviews: pins[1] });
      return;
    }
    if (header.join('|') === OWNERS_HEADER) {
      const [account, owner] = c.map((x) => x.toLowerCase());
      if (c.length !== 2 || !EMAIL.test(account ?? '')) errors.push(`${at}: an Owners row wants a Claude account's email and its owner`);
      else if (!OWNERS.includes(owner)) errors.push(`${at}: ${account}: owner "${c[1]}" is not ${OWNERS.join(' or ')}`);
      else if (owners.some((o) => o.account === account)) errors.push(`${at}: ${account} repeats an account`);
      else owners.push({ account, owner });
      return;
    }
    if (header.join('|') === REVIEWER_HEADER) {
      const pin = parsePin(c[0]);
      if (c.length !== 1 || !pin || pin.email) errors.push(`${at}: the reviews default is <kind> <name> (${KINDS.join(', ')})`);
      else if (reviewer) errors.push(`${at}: a second reviews default: only one subscription reviews by default`);
      else reviewer = pin;
      return;
    }
    if (header.join('|') === CODER_HEADER) {
      const pin = parsePin(c[0]);
      if (c.length !== 1 || !pin || pin.kind !== 'codex') errors.push(`${at}: the Coding table's default is codex <name>`);
      else if (coder) errors.push(`${at}: a second coding default: only one subscription codes by default`);
      else coder = pin;
      return;
    }
    const dated = header.join('|') === 'tool|name|folder|removed';
    if (dated || header.join('|') === 'tool|name|folder') {
      const [tool, name, folder, day = '-'] = c;
      const when = day === '-' || day === '' ? null : day;
      if (c.length !== (dated ? 4 : 3) || !KINDS.includes(tool) || !NAME.test(name ?? '') || !folder) errors.push(`${at}: a removed login wants a tool (claude, codex or ${GO}), a name, a folder${dated ? ' and the day it was removed' : ''}`);
      else if (when && !isRealDay(when)) errors.push(`${at}: ${tool} ${name}: removed "${when}" wants a day as YYYY-MM-DD, or -`);
      else removed.push(removedLogin(tool, name, folder, when));
      return;
    }
    const pinned = header.join('|') === 'tool|name|folder|account|rule';
    if (!pinned && header.join('|') !== 'tool|name|folder|rule') return;
    if (pinned) accounts = true;
    const [tool, name, folder, ...rest] = c;
    const ruleText = rest.at(-1);
    const accountText = pinned ? rest[0] : '';
    const account = accountText === '-' ? '' : accountText;
    const stored = storedRule(ruleText);
    const rule = stored ? STORED_RULES[stored] : normRule(ruleText);
    if (c.length !== (pinned ? 5 : 4)) errors.push(`${at}: want ${pinned ? '5 cells (Tool, Name, Folder, Account, Rule)' : '4 cells (Tool, Name, Folder, Rule)'}, got ${c.length}`);
    else if (isEndpointKind(tool)) {
      // An OpenCode Go row's account, plan and model are in the OpenCode Go table. Its Rule cell says only
      // whether it is the coding default (`default`); any other word reads as unused.
      const dir = folder ? resolve(expand(folder)) : null;
      const same = dir && go.find((o) => o.tool === tool && (o.name === name || o.dir === dir));
      if (!NAME.test(name)) errors.push(`${at}: name "${name}" wants letters, digits, dots, dashes or underscores`);
      else if (!dir) errors.push(`${at}: ${tool} ${name} has no key file`);
      else if (same) errors.push(`${at}: ${tool} ${name} repeats ${same.name === name ? 'the name' : `the key file of ${same.name}`}`);
      else if (stored === 'default' && go.some((o) => o.stored === 'default')) errors.push(`${at}: ${tool} ${name} is a second coding default: only one ${KIND_LABEL[tool]} row may say default`);
      else go.push({ ...goRow({ kind: tool, name, dir, source: 'file', seq: seq++ }), ...(stored === 'default' ? asGoDefault : {}) });
    }
    else if (!TOOLS.includes(tool)) errors.push(`${at}: tool "${tool}" is not one of ${KINDS.join(', ')}`);
    else if (!NAME.test(name)) errors.push(`${at}: name "${name}" wants letters, digits, dots, dashes or underscores`);
    else if (!folder) errors.push(`${at}: ${tool} ${name} has no folder`);
    else if (account && tool === 'codex') errors.push(`${at}: codex ${name}: a Codex row takes no account`);
    else if (account && !EMAIL.test(account)) errors.push(`${at}: claude ${name}: account "${account}" is not an email`);
    else if (!rule) errors.push(`${at}: ${tool} ${name}: ${ruleError(ruleText)}`);
    else {
      const l = login({ tool, name, folder, rule, source: 'file', stored, account });
      const same = logins.find((o) => o.tool === tool && (o.name === name || o.dir === l.dir));
      if (same) errors.push(`${at}: ${tool} ${name} repeats ${same.name === name ? 'the name' : `the folder of ${same.name}`}`);
      else logins.push({ ...l, seq: seq++ });
    }
  });
  // A file with pins has no ~/.claude login unless it lists one.
  for (const tool of TOOLS) if (!logins.some((l) => l.tool === tool) && !(tool === 'claude' && multiAccount({ accounts, logins }))) logins.push({ ...defaultLogin(tool), seq: seq++ });
  for (const f of fees) {
    const i = logins.findIndex((l) => l.tool === f.tool && l.name === f.name);
    if (i < 0) errors.push(`${f.at}: a fee for ${f.tool} ${f.name}, which is not one of the logins`);
    else logins[i] = { ...logins[i], fee: f.fee };
  }
  for (const g of goInfo) {
    const i = go.findIndex((o) => o.tool === g.kind && o.name === g.name);
    if (i < 0) errors.push(`${g.at}: ${aKind(g.kind)} row for ${g.name}, which is not one of the subscriptions`);
    else go[i] = { ...go[i], account: g.account, plan: g.plan, model: g.model };
  }
  const listed = (r) => logins.some((l) => l.tool === r.tool && l.dir === r.dir) || go.some((o) => o.tool === r.tool && o.dir === r.dir);
  return { exists, accounts, logins: sortLogins(logins), removed: removed.filter((r) => !listed(r)), errors,
    go, repos: repos ?? [], pinsMigrated: repos !== null, reviewer, coder, owners, nextSeq: seq };
}
const sortLogins = (ls) => [...ls].sort((a, b) => KINDS.indexOf(a.tool) - KINDS.indexOf(b.tool));
// Subscriptions in their numbered order: by `seq`, one without (added since the file was read) last.
const bySeq = (rows) => rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || i - j).map(([r]) => r);
const GO_HEADER = 'name|account|plan|model';
const REPOS_HEADER = 'repo|coding|reviews';
const REVIEWER_HEADER = 'reviews default';
const CODER_HEADER = 'coding default';
const OWNERS_HEADER = 'account|owner';
// A Repos cell: null for `-`, { email } for a Claude account, { kind, name }, else undefined.
function parsePin(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '-') return null;
  if (EMAIL.test(s)) return { email: s.toLowerCase() };
  const [kind, name, ...more] = s.split(/\s+/);
  return KINDS.includes(kind) && NAME.test(name ?? '') && !more.length ? { kind, name } : undefined;
}
export const pinWord = (p) => (!p ? '-' : p.email ?? `${p.kind} ${p.name}`);
// An endpoint subscription (OpenCode Go unless `kind` says) as every reader gets it: `dir` is its key file.
export const goRow = ({ kind = GO, name, dir, source, seq, account = null, plan = null, model = null }) => ({ tool: kind, kind, name, folder: tilde(dir), dir, configDir: null,
  rule: STORED_RULES.unused, stored: 'unused', source, ...(seq == null ? {} : { seq }), account, plan, model });
const asGoDefault = Object.freeze({ rule: 'in rotation', stored: 'default' });
const asGoUnused = Object.freeze({ rule: STORED_RULES.unused, stored: 'unused' });
const removedLogin = (tool, name, folder, at = null) => { const dir = resolve(expand(folder)); return { tool, name, folder: tilde(dir), dir, at }; };
// `rows` as Removed table entries, removed today (this computer's date).
const asRemoved = (rows) => rows.map((l) => ({ tool: l.tool, name: l.name, folder: l.folder, dir: l.dir, at: localDay() }));

// Parsed once while the file is unchanged (parse-cache.mjs, keyed on the home folder too, which a row's
// folder reads against); each read takes its own deep copy, as callers change what they read.
export const readSubscriptions = (path) => (path
  ? structuredClone(parsedFile(`subscriptions ${home()}`, path, () => (existsSync(path)
    ? parseSubscriptions(readFileSync(path, 'utf8'))
    : parseSubscriptions('', { exists: false }))))
  : parseSubscriptions('', { exists: false }));

// ---- default and unused ----------------------------------------------------------------------
const asWord = (l, word) => ({ ...l, rule: STORED_RULES[word], stored: word });
// A tool's default among `logins`: the one marked default, else its first in rotation, else its first
// not off, else its first (off: no work runs until a person names a default).
export const defaultOf = (logins, tool) => {
  const own = logins.filter((l) => l.tool === tool);
  return own.find((l) => l.stored === 'default') ?? own.find((l) => l.rule === 'in rotation')
    ?? own.find((l) => l.rule !== 'off') ?? own[0] ?? null;
};
// A tool's rows want migrating while they hold other than one default, or a rule of in rotation or
// standby: an `off` set beside a default is kept, and rows that are all off stay off.
const wantsWords = (rows) => rows.length > 0 && rows.some((l) => l.rule !== 'off')
  && (rows.filter((l) => l.stored === 'default').length !== 1 || rows.some((l) => !l.stored && l.rule !== 'off'));
// The logins with each such tool's default marked default and every other login of the tool unused.
export function migrateLogins(logins) {
  const moved = TOOLS.filter((tool) => wantsWords(logins.filter((l) => l.tool === tool)));
  const defaults = moved.map((tool) => defaultOf(logins, tool));
  return logins.map((l) => (moved.includes(l.tool) ? asWord(l, defaults.includes(l) ? 'default' : 'unused') : l));
}
// The Claude rows the file still stores as `fallback`, which desk reads as unused: it never moves work
// to a second Claude login.
export const retiredFallbacks = (subs) => (subs.logins ?? []).filter((l) => l.tool === 'claude' && l.stored === 'fallback');
// Whether the file's own rows want migrating, so the file wants writing: a stored `fallback` row is
// written as unused (renderSubscriptions), every other row keeping its word.
export const needsMigration = (subs) => subs.exists
  && (TOOLS.some((tool) => wantsWords(subs.logins.filter((l) => l.tool === tool && l.source === 'file')))
    || retiredFallbacks(subs).some((l) => l.source === 'file'));
export const migrateSubscriptions = (subs) => ({ ...subs, logins: migrateLogins(subs.logins) });
// The login `logins list` shows as a tool's default, whether or not the file says default yet.
export const toolDefault = (subs, tool) => defaultOf(migrateLogins(subs.logins), tool);

const cell = (v) => `\`${String(v).replace(/\|/g, '\\|')}\``;
// What a write keeps of the file besides its logins and Removed table.
export const restOf = (subs) => ({ go: subs.go ?? [], repos: subs.repos ?? [], pinsMigrated: !!subs.pinsMigrated, reviewer: subs.reviewer ?? null, coder: subs.coder ?? null, owners: subs.owners ?? [] });
export function renderSubscriptions(logins, removed = [], { go = [], repos = [], pinsMigrated = false, reviewer = null, coder = null, owners = [] } = {}) {
  const pinned = logins.some((l) => l.account);
  const rows = bySeq([...logins, ...go]);
  const ocgo = go.filter((g) => g.tool === GO);
  const detailRow = (g) => `| ${cell(g.name)} | ${cell(g.account ?? '-')} | ${cell(g.plan ?? '-')} | ${cell(g.model ?? '-')} |`;
  const word = (l) => (l.stored === 'fallback' ? 'unused' : l.stored ?? l.rule);
  const row = (l) => `| ${cell(l.tool)} | ${cell(l.name)} | ${cell(l.folder)} | ${pinned ? `${cell(l.tool === GO ? '-' : l.account ?? '-')} | ` : ''}${cell(word(l))} |`;
  return [
    '# Subscriptions',
    '',
    'The Claude and Codex logins desk may use on this computer, shared by every repo here. Each is a',
    'config folder (CLAUDE_CONFIG_DIR for Claude, CODEX_HOME for Codex), marked `default` (the one',
    'subscription of its tool this computer runs on) or `unused`.',
    '`desk-env logins default` changes a tool\'s default and `desk-env logins remove` removes a login,',
    'each keeping the previous copy as subscriptions.md.bak, and a migration keeps a dated copy;',
    '`desk-env logins check` confirms each is signed in. No token or credential is kept here.',
    ...(pinned ? ['Account is the Claude account a folder belongs to: desk uses the folder only while it is signed in to that account.'] : []),
    ...ENDPOINTS.filter((r) => go.some((g) => g.tool === r.kind)).map((r) => `An \`${r.kind}\` row is ${aKind(r.kind)} subscription: its Folder is the file holding its API key, which desk never shows.`),
    ...(go.length ? ['One marked `default` is the coding default in place of the Claude default (`desk-env subscription default coding <n>`).'] : []),
    '',
    ...(pinned ? ['| Tool | Name | Folder | Account | Rule |', '|---|---|---|---|---|'] : ['| Tool | Name | Folder | Rule |', '|---|---|---|---|']),
    ...rows.map(row),
    '',
    ...(ocgo.length ? [
      '## OpenCode Go',
      '',
      'Each OpenCode Go subscription\'s account and plan, set by hand as OpenCode gives neither (`desk-env',
      'subscription account` and `plan`, a plan the newest bench report\'s plan table names), and the one model',
      'it codes with (`desk-env subscription model`, a benched model only).',
      '',
      '| Name | Account | Plan | Model |',
      '|---|---|---|---|',
      ...bySeq(ocgo).map(detailRow),
      '',
    ] : []),
    // Every other endpoint kind's details table, under its label, for the model it codes with.
    ...ENDPOINTS.filter((r) => r.kind !== GO && go.some((g) => g.tool === r.kind && (g.model || g.account || g.plan))).flatMap((r) => [
      `## ${r.label}`,
      '',
      `The one model each ${r.label} subscription codes with (\`desk-env subscription model\`).`,
      '',
      '| Name | Account | Plan | Model |',
      '|---|---|---|---|',
      ...bySeq(go.filter((g) => g.tool === r.kind)).map(detailRow),
      '',
    ]),
    ...(pinsMigrated || repos.length ? [
      '## Repos',
      '',
      'A repo pinned to a subscription for coding or reviews (`desk-env subscription set <repo> <coding|reviews>',
      '<n|default>`); `-` follows the default: the coding default codes, the reviews default reviews. This',
      'table alone decides the pins of a repo it lists, whatever its config\'s Subscription row says.',
      '',
      '| Repo | Coding | Reviews |',
      '|---|---|---|',
      ...[...repos].sort((a, b) => a.slug.localeCompare(b.slug)).map((r) => `| ${cell(r.slug)} | ${cell(pinWord(r.coding))} | ${cell(pinWord(r.reviews))} |`),
      '',
    ] : []),
    ...(reviewer ? [
      '## Reviews',
      '',
      'The subscription that reviews by default in place of the Codex default (`desk-env subscription default',
      'reviews <n>`; naming a Codex login there drops this table).',
      '',
      '| Reviews default |',
      '|---|',
      `| ${cell(pinWord(reviewer))} |`,
      '',
    ] : []),
    ...(coder ? [
      '## Coding',
      '',
      'The Codex subscription that codes by default in place of the Claude default (`desk-env subscription',
      'default coding <n>`; naming a Claude login or an OpenCode Go row there drops this table).',
      '',
      '| Coding default |',
      '|---|',
      `| ${cell(pinWord(coder))} |`,
      '',
    ] : []),
    ...(owners.length ? [
      '## Owners',
      '',
      `Whose each Claude account is, ${OWNERS.join(' or ')} (\`desk-env subscription owner <n> <owner>\`): every folder signed`,
      'in to an account has its owner. The machine profile\'s login-owners row says which owners this',
      'computer\'s repos may draw on, and until when; desk shows it and picks no login by it.',
      '',
      '| Account | Owner |',
      '|---|---|',
      ...[...owners].sort((a, b) => a.account.localeCompare(b.account)).map((o) => `| ${cell(o.account)} | ${cell(o.owner)} |`),
      '',
    ] : []),
    ...(logins.some((l) => l.fee) ? [
      '## Fees',
      '',
      'What each subscription costs a month, as entered in `/desk-setup costs` (`desk-env logins fee`).',
      'desk-q\'s Costs shows each as a monthly line. desk never guesses a fee.',
      '',
      '| Tool | Name | Plan | Monthly fee (USD) |',
      '|---|---|---|---|',
      ...sortLogins(logins.filter((l) => l.fee)).map((l) => `| ${cell(l.tool)} | ${cell(l.name)} | ${cell(l.fee.plan ?? '-')} | ${cell(l.fee.usd ?? 'none')} |`),
      '',
    ] : []),
    ...(removed.length ? [
      '## Removed',
      '',
      'Logins desk leaves alone: removed from the rules, with their folder and sign-in kept, so a folder',
      'under ~/.claude-logins or ~/.codex-logins is not found again. Setting a rule on one lists it again.',
      'Removed is the day it was removed, `-` where that was not recorded.',
      '',
      '| Tool | Name | Folder | Removed |',
      '|---|---|---|---|',
      ...sortLogins(removed).map((r) => `| ${cell(r.tool)} | ${cell(r.name)} | ${cell(r.folder)} | ${cell(r.at ?? '-')} |`),
      '',
    ] : []),
  ].join('\n');
}

// ---- the account check -----------------------------------------------------------------------
// Held while desk-q holds its reads (build-memo.mjs heldFile): read it, never change it.
const readJson = (p) => heldFile(['json', p], () => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } });
export const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

function run(bin, args, env) {
  const r = spawnSync(bin, args, { env, encoding: 'utf8', timeout: CHECK_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) return { error: `${bin} did not answer within ${CHECK_TIMEOUT_MS / 1000}s` };
  if (r.error) return { error: `could not run ${bin}: ${r.error.code ?? r.error.message}` };
  return { code: r.status, out: r.stdout ?? '' };
}

// The sign-in state of one login, and for Claude its account and plan. Only these fields leave here.
//   -> { state: 'signed in' | 'signed out' | 'error', email, plan, why }
export function checkLogin(l, { claude = 'claude', codex = 'codex', env = process.env } = {}) {
  const out = { state: 'signed out', email: null, plan: null, why: null };
  if (!isDir(l.dir)) return { ...out, why: `${l.folder} does not exist` };
  if (l.tool === 'codex') {
    const r = run(codex, ['login', 'status'], loginEnv(l, env));
    if (r.error) return { ...out, state: 'error', why: r.error };
    return r.code === 0 ? { ...out, state: 'signed in', ...codexAccount(l) } : out;
  }
  const r = run(claude, ['auth', 'status', '--json'], loginEnv(l, env));
  if (r.error) return { ...out, state: 'error', why: r.error };
  let status = null;
  try { status = JSON.parse(r.out); } catch { /* not JSON: read as below */ }
  if (status?.loggedIn !== true) {
    if (r.code === 0 && !status) return { ...out, state: 'error', why: 'claude auth status --json did not print JSON' };
    return out;
  }
  const account = claudeAccount(l);
  const email = [status.email, account.email].find((e) => typeof e === 'string' && e) ?? null;
  return { ...out, state: 'signed in', email, plan: account.plan ?? 'unknown' };
}

// The email a checkLogin answer is signed in to, lower-cased, or null when signed out or unread.
export const liveEmail = (check) => (check?.state === 'signed in' ? check.email?.toLowerCase() ?? null : null);
// Why a checked login cannot take new work, or null: { kind: 'signed out' }, or, for a folder pinned to an
// account (DS-528), { kind: 'wrong account', live } while it is signed in to another. An email the check
// could not read is no other account: the preflight says what is wrong with such a login.
export function loginUnusable(login, check) {
  if (check.state === 'signed out') return { kind: 'signed out' };
  const live = liveEmail(check);
  return login.account && live && live !== login.account ? { kind: 'wrong account', live } : null;
}

// A Codex login's account as its folder's auth.json records it, with no call and no signature check:
// the email and the https://api.openai.com/auth claim's chatgpt_plan_type, title-cased (pro -> Pro),
// from the id_token's payload alone. The access and refresh tokens are never read out. Each is null
// with no file, an API key only, or an id_token that is not three parts with a JSON middle.
//   -> { email, plan }
export const codexAuthPath = (l) => join(l.dir, 'auth.json');
export const titleCase = (s) => s.split(/[_\s-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
export function codexAccount(l) {
  const none = { email: null, plan: null };
  const jwt = readJson(codexAuthPath(l))?.tokens?.id_token;
  const parts = typeof jwt === 'string' ? jwt.split('.') : [];
  if (parts.length !== 3) return none;
  let p = null;
  try { p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return none; }
  if (!p || typeof p !== 'object') return none;
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const plan = text(p['https://api.openai.com/auth']?.chatgpt_plan_type);
  return { email: text(p.email), plan: plan && titleCase(plan) };
}

// A Claude login's account as its folder's .claude.json records it (~/.claude.json for the default),
// with no call: oauthAccount's emailAddress and planDisplayName, each null when not recorded.
//   -> { email, plan }
export const claudeJsonPath = (l) => (l.configDir ? join(l.configDir, '.claude.json') : join(home(), '.claude.json'));
export function claudeAccount(l) {
  const a = readJson(claudeJsonPath(l))?.oauthAccount;
  const text = (v) => (typeof v === 'string' && v ? v : null);
  return { email: text(a?.emailAddress), plan: text(a?.planDisplayName) };
}

// The ending that makes a folder's name never a login's, whatever it holds (.lock, .tmp, .bak), or null.
// install.sh's gh wrapper step reads it too.
export const scratchEnding = (dir) => basename(dir).match(/\.(lock|tmp|bak)$/i)?.[0] ?? null;

// Why a folder under a tool's logins folder is not a login, or null when it is one. A scratchEnding name
// is never one. Any other is one only once it holds a sign-in:
// Claude's .credentials.json or an oauthAccount in its .claude.json (macOS keeps the credentials in the
// keychain), Codex's auth.json. A process started with CLAUDE_CONFIG_DIR on a stray path leaves a folder
// with only a fresh .claude.json, which is not a subscription to sign in to.
export function notALogin(tool, dir) {
  const scratch = scratchEnding(dir);
  if (scratch) return `its name ends in ${scratch}`;
  return holdsSignIn(tool, dir) ? null : 'it holds no sign-in';
}
// Whether login folder `dir` holds a sign-in, as notALogin reads it. `claudeJson` is the Claude login's
// .claude.json where it is not in the folder (~/.claude.json for the default login).
export const holdsSignIn = (tool, dir, claudeJson = join(dir, '.claude.json')) => (tool === 'claude'
  ? existsSync(join(dir, '.credentials.json')) || !!readJson(claudeJson)?.oauthAccount
  : existsSync(join(dir, 'auth.json')));

// The account a login spends, as grouping reads it: two logins signed in to one account share that
// account's limits, so readings, holds and the logins check group them by it. Its email is the one its
// folder records (a Claude login's .claude.json, else its pin; a Codex login's auth.json; an endpoint
// subscription's own cell), lower-cased; the caller may pass the folder's email it already read (`email`). A
// login whose account cannot be read stands as its own account, marked account unknown.
//   -> { key, email, unknown, label }
export const ACCOUNT_UNKNOWN = 'account unknown';
const folderEmail = (l) => (isEndpointKind(l.tool) ? l.account : l.tool === 'codex' ? codexAccount(l).email : claudeAccount(l).email) ?? null;
const emailKey = (s) => (typeof s === 'string' && s.trim() ? s.trim().toLowerCase() : null);
export function loginAccount(l, email = folderEmail(l)) {
  const e = emailKey(email) ?? (l.tool === 'claude' ? emailKey(l.account) : null);
  return e ? { key: e, email: e, unknown: false, label: e } : { key: `${l.tool}:${l.dir}`, email: null, unknown: true, label: `${l.name} (${ACCOUNT_UNKNOWN})` };
}
// The account a usage ledger line's login spends (loginAccount's key): the line's own, else its login's
// (`accountOfLogin(name)`), else the login standing as its own account.  -> { key, label }
export function lineAccount(l, accountOfLogin = () => null) {
  const e = emailKey(l?.account);
  if (e) return { key: e, label: e };
  const name = l?.login ?? 'default';
  const k = l?.login ? accountOfLogin(l.login) : null;
  return { key: k ?? `login:${name}`, label: k?.includes('@') ? k : `${name} (${ACCOUNT_UNKNOWN})` };
}
// Whether a usage ledger line's run spends its Claude login's allowance: a Codex or endpoint run spends
// another subscription, though its line names the Claude login it was given.
export const onClaude = (l) => (l?.runner ?? 'claude') === 'claude';
// Whether logins `a` and `b` spend one account's limits: one folder, or two loginAccount reads as one
// account (a login whose account cannot be read shares it with no other folder).
export const sameAccount = (a, b) => !!a && !!b && (a.dir === b.dir || loginAccount(a).key === loginAccount(b).key);
// `items` grouped by the account each spends, in the order each account is first met: `accountOfItem`
// gives an item's loginAccount.  -> [{ key, email, unknown, label, items }]
export function groupByAccount(items, accountOfItem) {
  const groups = new Map();
  for (const it of items) {
    const a = accountOfItem(it);
    if (!groups.has(a.key)) groups.set(a.key, { ...a, items: [] });
    groups.get(a.key).items.push(it);
  }
  return [...groups.values()];
}
// The provider each kind of subscription is an allowance of, as a Models route names it: an endpoint kind's
// is the kind itself, which is what its model ids name before their first slash.
export const PROVIDER_OF = Object.freeze({ claude: 'anthropic', codex: 'openai', ...Object.fromEntries(ENDPOINTS.map((r) => [r.kind, r.kind])) });
// The allowances the listed subscriptions draw on: one per kind and account, however many logins are
// signed in to it.  -> [{ kind, names, account }], `account` its loginAccount key, null where it cannot be read
export const subscriptionPools = (subs) => KINDS.flatMap((kind) => groupByAccount(numbered(subs).filter((s) => s.tool === kind), (s) => loginAccount(s))
  .map((g) => ({ kind, names: g.items.map((s) => s.name), account: g.unknown ? null : g.key })));

// Folders under a tool's logins folder that no login in `listed` points at and `removed` does not name.
function folderCandidates(tool, listed, removed) {
  const root = loginsFolder(tool);
  let names = [];
  try { names = readdirSync(root).sort(); } catch { return []; }
  const taken = new Set([...listed, ...removed].filter((l) => l.tool === tool).map((l) => l.dir));
  return names.map((n) => join(root, n)).filter((d) => isDir(d) && !taken.has(d));
}
// Those of them that are logins (notALogin). A folder in `keep` is one whatever it holds: desk-q's add
// flow passes the folder it is waiting on a sign-in for.
export function unlistedFolders(tool, listed, removed = [], { keep = [] } = {}) {
  return folderCandidates(tool, listed, removed).filter((d) => keep.includes(d) || !notALogin(tool, d));
}
// Those of them that are not, each with why, for desk-env logins to name.
//   -> [{ tool, name, dir, why }]
export function skippedFolders(tool, listed, removed = []) {
  return folderCandidates(tool, listed, removed).map((dir) => ({ tool, name: basename(dir), dir, why: notALogin(tool, dir) })).filter((s) => s.why);
}
export const skippedLine = (s) => `skipped ${s.tool} folder ${tilde(s.dir)}: ${s.why}, so it is not a subscription`;
// The folder a new login of `tool` gets: login-<n> under its logins folder, n one past the `count` of
// logins it has, moved on past a name or folder that is listed, removed or already on disk.
//   -> { name, dir }
export function nextLoginFolder(tool, subs, count) {
  const known = [...subs.logins, ...subs.removed].filter((l) => l.tool === tool);
  for (let n = Math.max(1, count + 1); ; n++) {
    const name = `login-${n}`, dir = join(loginsFolder(tool), name);
    if (!existsSync(dir) && !known.some((l) => l.name === name || l.dir === dir)) return { name, dir };
  }
}

// The label a person gave a login when adding it, kept in its folder's desk-label file beside the tool's
// own files, which desk never reads for it; null with none.
export const LABEL_FILE = 'desk-label';
export function loginLabelOf(l) {
  try { return readFileSync(join(l.dir, LABEL_FILE), 'utf8').split('\n')[0].trim() || null; } catch { return null; }
}
// A new login's folder made with its label in it.
export function makeLabelledFolder(dir, label) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, LABEL_FILE), `${label}\n`);
}
// The desk-env logins command that lists a login being added, once its folder signs in: `set <tool>
// <name> unused` while the file does not list it (the check's source `found`, whose rule reads standby
// whenever the file exists), or null when the file already does. desk-q's add and desk-ui's both use it.
//   -> [args] or null
export const addWrite = (tool, name, check) => (check?.source === 'found' ? ['set', tool, name, 'unused'] : null);
// A new login's folder taken away again, only while it holds nothing but its label: true when it is gone.
export function dropNewFolder(dir) {
  try { if (readdirSync(dir).every((n) => n === LABEL_FILE)) rmSync(dir, { recursive: true }); } catch { /* left as it is */ }
  return !existsSync(dir);
}

// A folder the file does not list, as a login: unused when there is a file, with no rule without one.
export const foundLogin = (tool, dir, subs) => login({ tool, name: basename(dir), folder: dir, rule: subs.exists ? STORED_RULES.unused : null, source: 'found', stored: subs.exists ? 'unused' : undefined });

// A tool's logins, each once by folder: its default folder first, then the file's rows for the tool,
// then the folders under its logins folder the file neither lists nor removed, then `extra`. The default keeps its
// place: the file's own row for it (a name, a rule) replaces it, and a file that lists other logins of
// the tool but not this one gives it no rule. Folders that do not exist are kept: the caller filters.
// A folder under the logins folder that is not a login (notALogin) is left out unless `keep` names it.
//   -> [login]
export function toolLogins(tool, subs, extra = [], { keep = [] } = {}) {
  // With pins, Claude has no default login: every account has its own folder.
  const own = tool === 'claude' && multiAccount(subs);
  const out = own ? [] : [defaultLogin(tool)];
  const add = (l) => { if (!out.some((o) => o.dir === l.dir) && !(own && !l.configDir)) out.push(l); };
  for (const l of subs.logins) if (l.tool === tool) add(l);
  for (const dir of unlistedFolders(tool, out, subs.removed, { keep })) add(foundLogin(tool, dir, subs));
  for (const l of extra) add(l);
  if (!own) {
    const fileDefault = subs.logins.find((l) => l.tool === tool && l.dir === out[0].dir);
    out[0] = fileDefault ?? { ...out[0], rule: null };
  }
  return out;
}

// Every login checked, the found ones added, and the usable ones named.
//   -> { exists, errors, logins: [{ ...login, state, email, plan, why, liveEmail, pinnable }], usable: [login] }
// state is 'signed in', 'signed out', 'error', 'wrong account' or 'not set up'; a usable login is signed
// in with a rule of in rotation or standby. `tools` narrows the check to those tools' logins.
//   email     the pinned email when there is a pin, else the live one
//   liveEmail what the folder is signed in to, or null
//   pinnable  true only for a not set up folder signed in to an email no other login is pinned to
//   sameAs    for a not set up folder on an account another login has, that login's name, else null
// Without pins, a second Claude folder on one account is not set up, and the first keeps it. With pins
// (multi-account mode) ~/.claude is never checked: a pinned folder is signed in only on its own account,
// wrong account on another, and a check that fails leaves its state as the check reported it, never
// re-pinning; an unpinned folder is not set up; two rows pinned to one email leave it to the first.
// `keep` names unlisted folders to list whatever their check found, as a sign-in being added waits on.
export function checkLogins(subs, { tools = TOOLS, keep = [], ...opts } = {}) {
  const multi = multiAccount(subs);
  const skip = (l) => multi && l.tool === 'claude' && !l.configDir;
  const checked = subs.logins.filter((l) => tools.includes(l.tool) && !skip(l)).map((l) => ({ ...l, ...checkLogin(l, opts) }));
  for (const tool of tools) {
    for (const dir of unlistedFolders(tool, subs.logins, subs.removed, { keep })) {
      const l = foundLogin(tool, dir, subs);
      const c = checkLogin(l, opts);
      if (c.state === 'signed in' || keep.includes(dir)) checked.push({ ...l, ...c });
    }
  }
  const claude = checked.filter((l) => l.tool === 'claude');
  const pins = new Map();
  for (const l of claude) if (l.account && !pins.has(l.account)) pins.set(l.account, l);
  const owner = new Map();
  for (const l of checked) {
    l.liveEmail = l.tool === 'claude' ? l.email : null;
    l.pinnable = false;
    l.sameAs = null;
    if (l.tool !== 'claude') continue;
    const live = l.liveEmail?.toLowerCase() ?? null;
    if (multi) {
      if (l.account && pins.get(l.account) !== l) Object.assign(l, { state: 'not set up', why: `pinned to the same account as ${pins.get(l.account).name}`, sameAs: pins.get(l.account).name });
      else if (l.account) {
        l.email = l.account;
        if (l.state === 'signed in' && !live) Object.assign(l, { state: 'error', why: 'its account could not be read' });
        else if (l.state === 'signed in' && live !== l.account) Object.assign(l, { state: 'wrong account', why: `signed in to ${l.liveEmail}` });
      } else if (l.state === 'signed in') {
        const other = live ? pins.get(live) : null;
        Object.assign(l, { state: 'not set up', why: other ? `the same account as ${other.name}` : null, sameAs: other?.name ?? null, pinnable: !!live && !other });
      }
      else if (l.state === 'signed out') Object.assign(l, { state: 'not set up', why: `signed out${l.why ? ` (${l.why})` : ''}` });
    } else if (l.state === 'signed in' && live) {
      // Two Claude names on one account: the first keeps it.
      if (owner.has(live)) Object.assign(l, { state: 'not set up', why: `the same account as ${owner.get(live).name}`, sameAs: owner.get(live).name });
      else owner.set(live, l);
    }
  }
  const logins = sortLogins(checked);
  const interactive = interactiveAccount();
  return { exists: subs.exists, errors: subs.errors, logins, usable: logins.filter(isUsable), interactive, shared: sharedWithInteractive(logins, interactive) };
}
// The interactive login's account: the one ~/.claude (Claude Code with CLAUDE_CONFIG_DIR unset) is
// signed in to, read from its .claude.json even in multi-account mode, where the check skips ~/.claude.
//   -> loginAccount's { key, email, unknown, label }
export const interactiveAccount = () => { const d = defaultLogin('claude'); return loginAccount(d, claudeAccount(d).email); };
// A Claude worker login: its own folder, not turned off.
const isWorkerLogin = (l) => l.tool === 'claude' && !!l.configDir && l.rule !== 'off';
// Each Claude worker login signed in to the interactive login's account, by checkLogins' liveEmail: the
// two share one account's limits.  -> [{ tool, name, account }]
export function sharedWithInteractive(logins, interactive) {
  if (interactive.unknown) return [];
  return logins.filter((l) => isWorkerLogin(l) && l.liveEmail?.toLowerCase() === interactive.email)
    .map((l) => ({ tool: l.tool, name: l.name, account: interactive.email }));
}
export const isUsable = (l) => l.state === 'signed in' && (l.rule === 'in rotation' || l.rule === 'standby');

// ---- changing a rule -------------------------------------------------------------------------
// What `desk-env logins set` takes, and the rule each is read as. The default is chosen by name with
// `desk-env logins default`, never set as a rule, and the older rules are refused rather than mapped, so
// a stale script fails loudly.
export const SET_WORDS = Object.freeze({ unused: STORED_RULES.unused, off: 'off' });
// Why `fallback` is refused: desk moves new work to another vendor (desk-env subscription fallback), never
// to a second Claude login.
export const FALLBACK_REFUSED = 'logins: desk no longer makes a second Claude login the fallback, as using another account to get past a usage limit is against each vendor\'s terms: desk-env subscription fallback go,codex sets OpenCode Go or Codex as the fallback instead';
export const setWordError = (tool, v) => {
  const words = Object.keys(SET_WORDS).map((w) => `\`${w}\``);
  const how = `choose the default with desk-env logins default ${TOOLS.includes(tool) ? tool : '<claude|codex>'} <name>, and set any other login ${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
  const s = ruleWords(v);
  if (s === 'fallback') return FALLBACK_REFUSED;
  return s === 'default' || s === 'in rotation' || s === 'standby'
    ? `logins: "${v}" is not a rule desk sets any more: ${how}` : `logins: "${v}" is not a rule: ${how}`;
};
// The file's text with one login set unused or off. A login the file does not list is added: a tool's
// default (named `default`), a login the Removed table names, with its own folder, or a folder of that
// name under the tool's logins folder. Turning off the last usable Claude login is refused; `check` is
// called only then, -> checkLogins' result. So is turning off a login a repo's Subscription row runs
// on: `repos(login)` names those repos.
//   -> { text, login }, or throws with the reason
export function setRule(subs, { tool, name, rule: word, check, repos = () => [] }) {
  if (!TOOLS.includes(tool)) throw new Error(`logins: tool "${tool}" is neither claude nor codex`);
  const w = ruleWords(word);
  const rule = Object.hasOwn(SET_WORDS, w) ? SET_WORDS[w] : null;
  if (!rule) throw new Error(setWordError(tool, word));
  return writeRule(subs, { tool, name, rule, check, repos });
}
// setRule's write, given the rule a reader gets (in rotation for the tool's default, standby for unused).
function writeRule(subs, { tool, name, rule, check, repos = () => [] }) {
  if (subs.errors.length) throw new Error(`logins: the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`);
  // Listed, then removed (its own folder), then a folder of that name, then the tool's own default.
  let target = subs.logins.find((l) => l.tool === tool && l.name === name);
  const gone = subs.removed.find((r) => r.tool === tool && r.name === name);
  const dir = join(loginsFolder(tool), name);
  const def = defaultLogin(tool);
  if (!target && gone) target = login({ tool, name, folder: gone.dir, rule, source: 'file' });
  else if (!target && NAME.test(name) && isDir(dir)) target = login({ tool, name, folder: dir, rule, source: 'file' });
  else if (!target && name === def.name && !subs.logins.some((l) => l.tool === tool && l.dir === def.dir)) target = { ...def, rule };
  if (!target) {
    const names = subs.logins.filter((l) => l.tool === tool).map((l) => l.name);
    throw new Error(`logins: no ${tool} login "${name}": the logins are ${names.join(', ')}, or a folder under ${tilde(loginsFolder(tool))}`);
  }
  if (rule !== 'in rotation' && toolDefault(subs, tool)?.dir === target.dir) throw notDefault(tool, name);
  if (rule === 'off') {
    pinnedOn(repos(target), tool, name);
    lastUsable(tool, name, target, check, 'turning this one off');
  }
  // In place, so the order (which name keeps a shared account) stays; an added login goes last, and
  // leaves the Removed table. Where the tool's rows say default and unused, the rule is written in
  // those words: in rotation makes this login the tool's one default and its old default unused.
  const words = subs.logins.some((l) => l.tool === tool && l.stored);
  const stored = words ? Object.keys(STORED_RULES).find((k) => STORED_RULES[k] === rule) : undefined;
  const { stored: _was, ...rest } = target;
  const changed = { ...rest, rule, source: 'file', ...(stored ? { stored } : {}) };
  const down = demotedBy(subs.logins, { tool, name: target.name, rule });
  const demoted = (l) => (down.includes(l) ? { ...l, rule: STORED_RULES.unused, stored: 'unused' } : l);
  const listed = subs.logins.some((l) => l.tool === tool && l.name === target.name);
  const logins = listed
    ? subs.logins.map((l) => (l.tool !== tool ? l : l.name === target.name ? changed : demoted(l)))
    : [...subs.logins.map((l) => (l.tool === tool ? demoted(l) : l)), changed];
  return { text: renderSubscriptions(logins, subs.removed.filter((r) => !(r.tool === tool && r.dir === changed.dir)), restOf(subs)), login: changed };
}
// The tool's logins that setting `name` to `rule` turns from default to unused: setting one in
// rotation, where the tool's rows say default and unused, makes it the tool's one default. An undo
// puts each back in rotation once the login itself is back.   -> [login]
export function demotedBy(logins, { tool, name, rule }) {
  if (normRule(rule) !== 'in rotation' || !logins.some((l) => l.tool === tool && l.stored)) return [];
  return logins.filter((l) => l.tool === tool && l.name !== name && l.stored === 'default');
}

// ---- changing the default --------------------------------------------------------------------
// Refuses to move work off Claude login `from` to another Claude account while `from` is at a usage
// limit: that would carry work around the limit. `stays` is what the login remains until it resets.
function refuseRotation(from, limitOf, stays) {
  const limit = limitOf(from);
  if (limit) throw new Error(`logins: claude ${from.name} is at ${limitName(limit.type)} until ${resetText(limit.resetsAt)}, and desk does not rotate Claude logins around a usage limit: it stays ${stays} until then`);
}
// The file's text, in default and unused, with `who` as its tool's one default and its previous
// default unused; a login set off stays off. `who` is a login's name or, for Claude, the account its
// folder is signed in to (any case). A login the file does not list is added as setRule adds one.
// Another Claude login is never made the default while the current one is at a usage limit
// (refuseRotation). `limitOf(login)` is the limit the current default is at now,
// { type, resetsAt }, or null (usage-probe.mjs loginLimit); a caller that reads none passes nothing.
//   -> { text, login, was: the tool's previous default, or null }, or throws with the reason
export function setDefault(subs, { tool, who, limitOf = () => null }) {
  if (!TOOLS.includes(tool)) throw new Error(`logins: tool "${tool}" is neither claude nor codex`);
  const moved = migrateSubscriptions(subs);
  const key = String(who ?? '').trim();
  let name = key;
  if (tool === 'claude' && key.includes('@') && !moved.logins.some((l) => l.tool === tool && l.name === key)) {
    const on = signedInTo(moved, key);
    if (on.length > 1) throw new Error(`logins: ${on.map((l) => l.name).join(' and ')} are all signed in to ${key}: name the login instead`);
    if (!on.length) throw new Error(`logins: no claude login is signed in to ${key}: the logins are ${moved.logins.filter((l) => l.tool === tool).map((l) => l.name).join(', ')}`);
    // writeRule finds a login by name, a listed or removed one before a folder, so a name another
    // folder holds would make that folder the default.
    const clash = [...moved.logins, ...moved.removed].find((l) => l.tool === tool && l.name === on[0].name && l.dir !== on[0].dir);
    if (clash) throw new Error(`logins: ${key} is signed in at ${on[0].folder}, but the file's claude ${clash.name} is ${clash.folder}: give one of them another name in the subscriptions file first`);
    name = on[0].name;
  }
  const was = defaultOf(moved.logins, tool);
  const r = writeRule(moved, { tool, name, rule: 'in rotation', check: () => null });
  const changes = was && was.dir !== r.login.dir ? was : null;
  if (tool === 'claude' && changes) refuseRotation(changes, limitOf, 'the default');
  return { text: r.text, login: r.login, was: changes };
}

// ---- a login's fee ---------------------------------------------------------------------------
// The file's text with one listed login's plan and monthly fee set, or cleared with a fee of `none`.
//   -> { text, login }, or throws with the reason
export function setFee(subs, { tool, name, fee: feeText, plan }) {
  if (!TOOLS.includes(tool)) throw new Error(`logins: tool "${tool}" is neither claude nor codex`);
  if (subs.errors.length) throw new Error(`logins: the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`);
  const target = subs.logins.find((l) => l.tool === tool && l.name === name);
  if (!target) throw new Error(`logins: no ${tool} login "${name}": the logins are ${subs.logins.filter((l) => l.tool === tool).map((l) => l.name).join(', ')}`);
  const usd = feeUsd(feeText);
  if (usd === undefined) throw new Error(`logins: fee "${feeText}" is not dollars: give the monthly fee, e.g. 200, or none to clear it`);
  const p = String(plan ?? '').trim();
  if (usd !== null && !p) throw new Error(`logins: ${tool} ${name}: name the plan the fee is for, e.g. Max`);
  if (p.includes('`') || p.includes('|')) throw new Error('logins: a plan name takes no ` or |');
  const { fee: _was, ...rest } = target;
  const changed = { ...rest, source: 'file', ...(usd === null ? {} : { fee: { plan: p, usd } }) };
  return { text: renderSubscriptions(subs.logins.map((l) => (l === target ? changed : l)), subs.removed, restOf(subs)), login: changed };
}

// ---- a repo's subscription -------------------------------------------------------------------
// The Claude logins whose folder is signed in to `email`, any case, as each .claude.json records it.
function signedInTo(subs, email) {
  const key = String(email ?? '').trim().toLowerCase();
  // A folder pinned to another account is never this one's, whatever it is signed in to now.
  return key ? toolLogins('claude', subs).filter((l) => isDir(l.dir) && (!l.account || l.account === key) && claudeAccount(l).email?.toLowerCase() === key) : [];
}
// The Claude login not set off that is signed in to `email`: the first where two share an account
// (setDefault refuses those instead). null for none: a login set off runs no repo's work.
export function subscriptionLogin(subs, email) {
  return signedInTo(subs, email).find((l) => l.rule !== 'off') ?? null;
}
// The login set off that is signed in to `email`, where no login not set off is: what a pin to it is
// refused for. null otherwise.
export function offSubscriptionLogin(subs, email) {
  const on = signedInTo(subs, email);
  return on.some((l) => l.rule !== 'off') ? null : on[0] ?? null;
}
// What a repo's subscription resolves to. `value` is `default` or an account email, read from `source`
// (DESK_SUBSCRIPTION or the repo's row); unset or `default` is this computer's Claude default, and no
// login while that default is off. An email no login here is signed in to, or only an off one,
// resolves to no login, never to the default; `off` is the login set off it names, else null.
// `pin`, in place of `value`, is a Repos table coding pin: a subscription by name, which resolves to a
// listed Claude login or OpenCode Go row (an email pin resolves as `value` does); `pin` in the result
// names it. A repo that codes on an OpenCode Go row, by its pin or as the coding default, has no login:
// `go` is that row, and null otherwise. One pinned to a Codex login has no Claude login either: `codex`
// is that login (`off` too where it is set off), and null otherwise.
//   -> { email, login, go, source: source | 'default' | 'unknown email', off }
export function repoSubscription(subs, { value = undefined, source, pin = undefined }) {
  if (pin && !pin.email) {
    const s = pinTarget(subs, pin);
    const named = { pin: pinWord(pin), go: null, codex: null };
    if (isEndpointKind(s?.tool)) return { ...named, email: s.account ?? null, login: null, go: s, source, off: null };
    if (s?.tool === 'codex') return { ...named, email: accountOf(s), login: null, codex: s, source, off: s.rule === 'off' ? s : null };
    if (!s || s.tool !== 'claude') return { ...named, email: null, login: null, source: 'unknown email', off: null };
    // A folder bound to an account takes the repo's work only while it is signed in to it, as an email pin.
    if (s.account && claudeAccount(s).email?.toLowerCase() !== s.account) return { ...named, email: s.account, login: null, source: 'unknown email', off: null };
    const email = accountOf(s);
    return s.rule === 'off' ? { ...named, email, login: null, source: 'unknown email', off: s } : { ...named, email, login: s, source, off: null };
  }
  if (pin === null) value = 'default';
  const v = String(pin?.email ?? value ?? '').trim().toLowerCase();
  if (!v || v === 'default') {
    const c = subs.coder ? pinTarget(subs, subs.coder) : null;
    if (c?.tool === 'codex') return { email: accountOf(c), login: null, go: null, codex: c, source: 'default', off: c.rule === 'off' ? c : null };
    const g = goCodingDefault(subs);
    if (g) return { email: g.account ?? null, login: null, go: g, source: 'default', off: null };
    // With accounts pinned and no pinned row readable there is no default: no login, never ~/.claude.
    const l = toolDefault(subs, 'claude');
    const login = l?.rule === 'off' ? null : l;
    return { email: l ? accountOf(l) : null, login, source: 'default', off: null };
  }
  const l = subscriptionLogin(subs, v);
  return { email: v, login: l, source: l ? source : 'unknown email', off: l ? null : offSubscriptionLogin(subs, v) };
}

// A tool's default is changed by naming another, never by taking it off, on standby or out.
const notDefault = (tool, name) => new Error(`logins: ${tool} ${name} is the ${tool === 'claude' ? 'Claude' : 'Codex'} default: make another subscription the default first (desk-env logins default ${tool} <name>)`);

// Refuses to take away a login the repos `on` run on, by their config's Subscription row.
function pinnedOn(on, tool, name) {
  if (on.length) throw new Error(`logins: ${on.join(', ')} ${on.length > 1 ? 'run' : 'runs'} on ${tool} ${name}, by ${on.length > 1 ? 'their' : 'its'} config's Subscription row: move ${on.length > 1 ? 'them' : 'it'} to another subscription first (desk-env subscription set <slug> <default|email>)`);
}

// Refuses to take away the last Claude login desk can use. Asked whatever the target's rule: a found
// folder is usable on standby before the file lists it, and a login already off is never usable.
function lastUsable(tool, name, target, check, doing) {
  if (tool !== 'claude') return;
  const usable = check().usable.filter((l) => l.tool === 'claude');
  if (usable.length === 1 && usable[0].dir === target.dir) {
    throw new Error(`logins: claude ${name} is the only Claude login desk can use, and desk needs one login it can use: sign another in, or set its rule, before ${doing}`);
  }
}

// ---- removing a login ------------------------------------------------------------------------
// The file's text with one login removed from the rules: its row dropped and its folder added to the
// Removed table, so a folder under the logins folder is not found on standby again. The folder and its
// sign-in are left alone. A tool's default folder is not removed (turn it off), nor the last Claude
// login desk can use, nor a login a repo's Subscription row runs on: `repos(login)` names those repos.
// `check` is called only for a Claude login, -> checkLogins' result.
//   -> { text, login }, or throws with the reason
export function removeLogin(subs, { tool, name, check, repos = () => [] }) {
  if (!TOOLS.includes(tool)) throw new Error(`logins: tool "${tool}" is neither claude nor codex`);
  if (subs.errors.length) throw new Error(`logins: the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`);
  const dir = NAME.test(name) ? join(loginsFolder(tool), name) : null;
  const target = subs.logins.find((l) => l.tool === tool && l.name === name)
    ?? (dir && isDir(dir) && !subs.removed.some((r) => r.tool === tool && r.dir === dir) ? foundLogin(tool, dir, subs) : null);
  if (!target) {
    const names = subs.logins.filter((l) => l.tool === tool).map((l) => l.name);
    throw new Error(`logins: no ${tool} login "${name}": the logins are ${names.join(', ')}, or a folder under ${tilde(loginsFolder(tool))}`);
  }
  if (!target.configDir) throw new Error(`logins: ${tool} ${name} is ${tilde(TOOL[tool].dir())}, ${tool === 'claude' ? 'Claude' : 'Codex'}'s own folder, which desk always knows: turn it off instead (desk-env logins set ${tool} ${name} off)`);
  if (toolDefault(subs, tool)?.dir === target.dir) throw notDefault(tool, name);
  const reviewer = subs.reviewer && roleDefault(subs, 'reviews');
  if (reviewer?.tool === tool && reviewer.dir === target.dir) throw new Error(`logins: ${tool} ${name} is the reviews default: make another subscription the reviews default first (desk-env subscription default reviews <n>)`);
  const coder = subs.coder && roleDefault(subs, 'coding');
  if (coder?.tool === tool && coder.dir === target.dir) throw new Error(`logins: ${tool} ${name} is the coding default: make another subscription the coding default first (desk-env subscription default coding <n>)`);
  pinnedOn(repos(target), tool, name);
  lastUsable(tool, name, target, check, 'removing this one');
  // The last pinned account is kept whatever its state: without a pin the file would leave
  // multi-account mode, and desk would go back to ~/.claude, the person's own Claude Code.
  if (tool === 'claude' && target.account && !subs.logins.some((l) => l.tool === 'claude' && l.account && l.dir !== target.dir)) {
    throw new Error(`logins: claude ${name} is the only Claude account desk has, and removing it would put desk back on ${tilde(TOOL.claude.dir())}: add another account first, or sign this one in again (${signInCommand(target)})`);
  }
  const logins = subs.logins.filter((l) => !(l.tool === tool && l.dir === target.dir));
  return { text: renderSubscriptions(logins, [...subs.removed, ...asRemoved([target])], restOf(subs)), login: target };
}

// ---- pinning a folder to its account ---------------------------------------------------------
const underLogins = (l) => l.dir.startsWith(`${loginsFolder(l.tool)}/`);
// A listed ~/.claude row has no place once pins are written: it goes to Removed, as migration does.
const defaultRows = (subs) => subs.logins.filter((l) => l.tool === 'claude' && !l.configDir);
const removedFrom = (subs, rows) => [...subs.removed, ...asRemoved(rows)];
// `logins` once the ~/.claude rows are gone: where one of them was Claude's default, the folder pinned
// to the account ~/.claude was signed in to (`live`) takes over as the default, and every other Claude
// login is unused; with no such folder, nothing is marked and the first in rotation reads as default.
function defaultKept(subs, logins, live) {
  const was = toolDefault(subs, 'claude');
  if (!was || was.configDir) return logins;
  const next = live && logins.find((l) => l.tool === 'claude' && l.account === live && l.rule !== 'off');
  if (!next) return logins;
  return logins.map((l) => (l.tool !== 'claude' || l.rule === 'off' ? l : asWord(l, l === next ? 'default' : 'unused')));
}
const ownLive = (checked) => checked.logins.find((l) => l.tool === 'claude' && !l.configDir)?.liveEmail?.toLowerCase() ?? null;

// The file's text with one Claude folder pinned to the email it is signed in to. A folder the file does
// not list is added unused (a Removed one with its own folder, or a folder of that name under
// ~/.claude-logins); a listed one keeps its rule. `check` is -> checkLogins' result.
//   -> { text, login, migrated }, or throws with the reason; migrated is true when the pin also moves a
//   ~/.claude row to Removed, which makes the write a migration
export function pinLogin(subs, { tool, name, check }) {
  if (tool !== 'claude') throw new Error(`logins: only a Claude login is pinned, not ${tool}`);
  if (subs.errors.length) throw new Error(`logins: the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`);
  const dir = NAME.test(name) ? join(loginsFolder(tool), name) : null;
  const gone = subs.removed.find((r) => r.tool === tool && r.name === name);
  const target = subs.logins.find((l) => l.tool === tool && l.name === name)
    ?? (gone ? login({ tool, name, folder: gone.dir, rule: STORED_RULES.unused, source: 'file', stored: 'unused' }) : null)
    ?? (dir && isDir(dir) ? login({ tool, name, folder: dir, rule: STORED_RULES.unused, source: 'file', stored: 'unused' }) : null);
  if (!target) {
    const names = subs.logins.filter((l) => l.tool === tool).map((l) => l.name);
    throw new Error(`logins: no ${tool} login "${name}": the logins are ${names.join(', ')}, or a folder under ${tilde(loginsFolder(tool))}`);
  }
  if (!target.configDir) throw new Error(`logins: ${tool} ${name} is ${tilde(TOOL[tool].dir())}, which desk does not pin: sign a folder under ${tilde(loginsFolder(tool))} in to the account instead`);
  const checked = check();
  const c = checked.logins.find((l) => l.tool === tool && l.dir === target.dir) ?? checkLogin(target);
  if (c.state === 'error') throw new Error(`logins: claude ${name} could not be checked: ${c.why}`);
  const live = ('liveEmail' in c ? c.liveEmail : c.email)?.toLowerCase() ?? null;
  if (!live) throw new Error(`logins: claude ${name} is not signed in`);
  const other = subs.logins.find((l) => l.tool === tool && l.account === live && l.dir !== target.dir);
  if (other) throw new Error(`logins: ${live} is already pinned to ${other.name}`);
  const listed = subs.logins.some((l) => l.tool === tool && l.dir === target.dir);
  const changed = { ...target, account: live, source: 'file' };
  const kept = subs.logins.filter((l) => !defaultRows(subs).includes(l));
  const logins = listed ? kept.map((l) => (l.dir === changed.dir ? changed : l)) : [...kept, changed];
  const removed = removedFrom({ removed: subs.removed.filter((r) => !(r.tool === tool && r.dir === changed.dir)) }, defaultRows(subs));
  const kept2 = defaultKept(subs, logins, ownLive(checked));
  return { text: renderSubscriptions(kept2, removed, restOf(subs)), login: kept2.find((l) => l.dir === changed.dir), migrated: defaultRows(subs).length > 0 };
}

// True when the file exists, has no pins, and lists or finds a Claude folder under ~/.claude-logins that
// the Removed table does not name. A file for Codex rules or a rule on ~/.claude alone is left alone.
// (needsMigration and migrateSubscriptions above are the default-and-unused words' migration.)
export function needsPinMigration(subs) {
  if (!subs.exists || multiAccount(subs)) return false;
  return subs.logins.some((l) => l.tool === 'claude' && l.configDir && underLogins(l)) || unlistedFolders('claude', subs.logins, subs.removed).length > 0;
}

// The file's text migrated to account pins: each signed-in folder, listed or found, pinned to its email
// (the first in file order keeps one that two share, the other stays unpinned with its rule), and the
// ~/.claude row moved to Removed. `check` is -> checkLogins' result.
//   -> { text, hint }; text is null, and nothing is to be written, when no folder can be pinned (~/.claude
//   then stays as it is); hint is the email ~/.claude was signed in to when no folder is pinned to it, else null
export function migratePins(subs, check) {
  if (subs.errors.length) throw new Error(`logins: the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`);
  const checked = check();
  const claude = checked.logins.filter((l) => l.tool === 'claude');
  const pins = new Map();
  for (const l of claude.filter((x) => x.configDir)) {
    const live = l.liveEmail?.toLowerCase();
    if (live && !pins.has(live)) pins.set(live, l.dir);
  }
  if (!pins.size) return { text: null, hint: null };
  const pin = (l) => ({ ...l, account: [...pins].find(([, d]) => d === l.dir)?.[0] ?? null });
  const own = defaultRows(subs);
  const listed = subs.logins.filter((l) => !own.includes(l)).map((l) => (l.tool === 'claude' ? pin(l) : l));
  const found = claude.filter((l) => l.configDir && !subs.logins.some((o) => o.dir === l.dir)).map((l) => pin(foundLogin('claude', l.dir, subs)));
  const live = claude.find((l) => !l.configDir)?.liveEmail?.toLowerCase() ?? null;
  const rows = own.length ? own : [defaultLogin('claude')];
  return { text: renderSubscriptions(defaultKept(subs, [...listed, ...found], live), removedFrom(subs, rows), restOf(subs)), hint: live && !pins.has(live) ? live : null };
}

// What a migration changes, for the person to read: `before -> after` for each login of `was` (the file
// as read) whose rule or section differs in `text` (the file to be written), then, for a ~/.claude
// login moved to Removed, why and the command that lists it again.   -> [line]
export function migrationLines(was, text) {
  const now = parseSubscriptions(text);
  const same = (l) => (o) => o.tool === l.tool && o.dir === l.dir;
  const lines = [], moved = [];
  for (const l of was.logins) {
    const after = now.logins.find(same(l));
    const gone = !after && now.removed.find(same(l));
    const word = after ? ruleWord(after) : gone ? 'Removed' : null;
    if (!word || word === ruleWord(l)) continue;
    lines.push(`${l.tool} ${l.name} (${l.folder}): ${ruleWord(l)} -> ${word}`);
    if (gone && l.tool === 'claude' && !l.configDir) moved.push(l);
  }
  // ~/.claude moved to Removed though the file never listed it (migratePins' fallback): said too.
  for (const r of now.removed) {
    if (r.tool !== 'claude' || r.dir !== defaultLogin('claude').dir || was.logins.some(same(r)) || was.removed.some(same(r))) continue;
    lines.push(`${r.tool} ${r.name} (${r.folder}): not listed -> Removed`);
    moved.push(r);
  }
  for (const l of moved) {
    lines.push(`${l.tool} ${l.name} (${l.folder}) moved to Removed: once a Claude login is pinned to an account, desk signs in only through pinned folders, never ${l.folder}. To list it again: desk-env logins set ${l.tool} ${l.name} unused`);
  }
  return lines;
}

// ---- numbered subscriptions, their roles and the repos' pins -----------------------------------
// The subscriptions numbered from 1 in the file's order (bySeq): each Claude and Codex login the file
// lists, or desk adds for a tool it lists none of, and each OpenCode Go row. A number is only shown,
// never stored: roles and pins name a subscription by kind and name.
export const numbered = (subs) => bySeq([...subs.logins, ...(subs.go ?? [])]).map((s, i) => ({ ...s, n: i + 1 }));
export const subLabel = (s) => `#${s.n} ${s.tool} ${s.name}`;
// The one subscription of a vendor (machine.mjs vendorKind: codex, go or another endpoint provider's
// kind) desk-env subscription fallback moves new work to, numbered, or null with none: Codex's default
// login, else its first one not off; an endpoint provider's first row not off.
export function fallbackSubscription(subs, vendor) {
  const all = numbered(subs).filter((s) => s.rule !== 'off');
  const kind = vendorKind(vendor);
  if (kind && kind !== 'codex') return all.find((s) => s.tool === kind) ?? null;
  if (kind !== 'codex') return null;
  const def = toolDefault(subs, 'codex');
  return all.find((s) => s.tool === 'codex' && def && s.dir === def.dir) ?? all.find((s) => s.tool === 'codex') ?? null;
}
export function subscriptionAt(subs, n) {
  const all = numbered(subs);
  const m = /^#?(\d+)$/.exec(String(n ?? '').trim());
  const s = m ? all.find((x) => x.n === Number(m[1])) : null;
  if (!s) throw new Error(`no subscription #${String(n ?? '').replace(/^#/, '')}: the subscriptions are #1 to #${all.length} (desk-env subscription list)`);
  return s;
}

// The bench's OpenCode Go key (bench-providers.json's opencode-go key_file) read as the first Go
// subscription while the file neither lists nor removed that key file. Any write keeps it as a row.
export function withBenchGo(subs, keyFile) {
  if (!keyFile) return subs;
  const dir = resolve(expand(keyFile));
  const go = subs.go ?? [];
  if (go.some((g) => g.dir === dir) || subs.removed.some((r) => r.tool === GO && r.dir === dir)) return subs;
  const base = basename(dir).replace(/\.key$/, '');
  const name = [base, 'bench', ...go.map((_, i) => `bench-${i + 2}`)].find((n) => NAME.test(n) && !go.some((g) => g.name === n));
  return { ...subs, go: [...go, goRow({ name, dir, source: 'bench', seq: subs.nextSeq ?? 0 })], nextSeq: (subs.nextSeq ?? 0) + 1 };
}

// The subscription a role falls to by default: the Coding table's Codex subscription codes, else the
// OpenCode Go row marked default, else the Claude default; the Reviews table's subscription reviews, else
// the Codex default. A Reviews or Coding table naming no listed subscription leaves that role on none.
export const goCodingDefault = (subs) => (subs.go ?? []).find((g) => g.stored === 'default') ?? null;
export const roleDefault = (subs, role) => (role === 'coding' ? (subs.coder ? pinTarget(subs, subs.coder) : goCodingDefault(subs) ?? toolDefault(subs, 'claude'))
  : subs.reviewer ? pinTarget(subs, subs.reviewer) : toolDefault(subs, 'codex'));
// The Claude default as repoSubscription resolves it, whatever codes by default: where work that runs on
// Claude goes for a repo that codes on an OpenCode Go or Codex subscription.
export const claudeDefaultSubscription = (subs) => repoSubscription({ ...subs, go: [], coder: null }, { value: 'default', source: 'default' });
// The file's text with subscription `s` the coding default: a Go row by its Rule cell, which every other
// Go row loses; a Codex login by the Coding table, leaving the Codex default (which reviews) as it was; a
// Claude login as its tool's default, refused while the Claude default is at a usage limit
// (setDefault's `limitOf`). Each drops what the others marked.
//   -> { text, was: the coding default before, or null }
export function setCodingDefault(subs, s, { limitOf } = {}) {
  noErrors(subs);
  if (isEndpointKind(s.tool) && s.tool !== GO) throw new Error(`${subLabel(s)} is ${aKind(s.tool)} subscription, which codes only for a repo pinned to it, never as the coding default: desk-env subscription set <repo> coding <n>`);
  const was = roleDefault(subs, 'coding');
  const go = (subs.go ?? []).map((g) => ({ ...g, ...(s.tool === GO && g.dir === s.dir ? asGoDefault : asGoUnused) }));
  const text = s.tool === GO ? write(subs, { go, coder: null }) : s.tool === 'codex' ? write(subs, { go, coder: pinOf(s) })
    : setDefault({ ...subs, go, coder: null }, { tool: s.tool, who: s.name, limitOf }).text;
  return { text, was: was && !(was.tool === s.tool && was.dir === s.dir) ? was : null };
}
// The file's text with subscription `s` the reviews default: a Codex login as its tool's default, with
// no Reviews table; a Claude login or an OpenCode Go row by the Reviews table, leaving every tool's own
// default as it was.   -> { text, was: the reviews default before, or null }
export function setReviewsDefault(subs, s) {
  noErrors(subs);
  const was = roleDefault(subs, 'reviews');
  const text = s.tool === 'codex' ? setDefault({ ...subs, reviewer: null }, { tool: 'codex', who: s.name }).text : write(subs, { reviewer: pinOf(s) });
  return { text, was: was && !(was.tool === s.tool && was.dir === s.dir) ? was : null };
}
// What a subscription is called where a worker's start is reported: its number, its kind and its plan,
// e.g. `#6 Go Plus`, `#1 Claude Ultra`. A plan that already names the kind (`Go Plus`) is not repeated.
export const SHORT_KIND = Object.freeze({ claude: 'Claude', codex: 'Codex', ...Object.fromEntries(ENDPOINTS.map((r) => [r.kind, r.short])) });
export const subTitle = (s) => {
  const kind = SHORT_KIND[s.tool];
  const plan = planOf(s);
  return [`#${s.n}`, plan && plan.toLowerCase().startsWith(`${kind.toLowerCase()} `) ? plan : [kind, plan].filter(Boolean).join(' ')].join(' ');
};
// A provider's key from its key file, which only its owner may read: the one check of a key file that a
// coding pin, a start gate and a worker's spawn all make.  -> { key } | { why }, naming the file and the fix
export function readKey(file) {
  const fix = `chmod 600 ${file}`;
  if (!existsSync(file)) return { why: `the key file ${file} does not exist: write the provider's key into it, then ${fix}` };
  let mode, key;
  try { mode = statSync(file).mode & 0o777; } catch (e) { return { why: `the key file ${file} cannot be read (${e.code ?? 'error'}): ${fix}` }; }
  if (mode & 0o077) return { why: `the key file ${file} is open to group or others (mode ${mode.toString(8)}): ${fix}` };
  try { key = readFileSync(file, 'utf8').trim(); } catch (e) { return { why: `the key file ${file} cannot be read (${e.code ?? 'error'}): ${fix}` }; }
  if (!key) return { why: `the key file ${file} is empty: write the provider's key into it, then ${fix}` };
  return { key };
}
// readKey for a key sent as a Bearer header, whose check's reasons are printed, so none may carry the key:
// a key with a space or a line break is refused by name (`label`, the file as shown), and a failed fetch,
// whose error can quote the header, is named by fetchCode alone.  -> { key } | { why }
export function readBearerKey(file, label = file) {
  const k = readKey(file);
  if (k.why || /^[\x21-\x7e]+$/.test(k.key)) return k;
  return { why: `its key file ${label} does not hold one key on one line` };
}
export const fetchCode = (e) => e?.cause?.code ?? e?.name ?? 'error';
// An OpenCode Go subscription codes only with a model OpenCode Go serves: its key goes to no other provider.
export const isGoModel = (model) => servesModel(GO, model);
export const repoPin = (subs, slug, role) => (subs.repos ?? []).find((r) => r.slug === slug)?.[role] ?? null;
// The listed subscription a pin by name names, or null.
export function pinTarget(subs, pin) {
  return pin && !pin.email ? [...subs.logins, ...(subs.go ?? [])].find((s) => s.tool === pin.kind && s.name === pin.name) ?? null : null;
}
// What a repo's role resolves to: its pin, else the role's default.   -> { pinned, pin, sub: numbered | null }
export function repoRole(subs, slug, role, all = numbered(subs)) {
  const at = (s) => (s ? all.find((x) => x.tool === s.tool && x.dir === s.dir) ?? null : null);
  const pin = repoPin(subs, slug, role);
  if (!pin) return { pinned: false, pin: null, sub: at(roleDefault(subs, role)) };
  return { pinned: true, pin, sub: at(pin.email ? subscriptionLogin(subs, pin.email) ?? offSubscriptionLogin(subs, pin.email) : pinTarget(subs, pin)) };
}
// Each subscription with its coding and reviews role (`default`, `pinned` by a repo, or null) and the
// repos whose work each role sends there; each repo of `slugs` (and of the Repos table) with what it
// codes on and is reviewed by, `same` when both are one subscription.   -> { rows, repos }
export function subscriptionRoles(subs, slugs = []) {
  const all = numbered(subs);
  const names = [...new Set([...slugs, ...(subs.repos ?? []).map((r) => r.slug)])].sort();
  const repos = names.map((slug) => {
    const coding = repoRole(subs, slug, 'coding', all), reviews = repoRole(subs, slug, 'reviews', all);
    return { slug, coding, reviews, same: !!coding.sub && coding.sub.n === reviews.sub?.n };
  });
  const defs = { coding: roleDefault(subs, 'coding'), reviews: roleDefault(subs, 'reviews') };
  const rows = all.map((s) => {
    const on = (role) => repos.filter((r) => r[role].sub?.n === s.n).map((r) => r.slug);
    const role = (k) => (defs[k]?.tool === s.tool && defs[k]?.dir === s.dir ? 'default' : repos.some((r) => r[k].pinned && r[k].sub?.n === s.n) ? 'pinned' : null);
    return { ...s, owner: ownerOf(subs, s), coding: role('coding'), reviews: role('reviews'), codingRepos: on('coding'), reviewsRepos: on('reviews') };
  });
  return { rows, repos };
}
// A subscription's account and plan as recorded: a Claude folder's .claude.json, a Codex folder's
// auth.json, an OpenCode Go row's own cells; each null when not recorded.
export function accountOf(s) {
  if (isEndpointKind(s.tool)) return s.account ?? null;
  return s.tool === 'codex' ? codexAccount(s).email : s.account ?? claudeAccount(s).email?.toLowerCase() ?? null;
}
export function planOf(s) {
  if (isEndpointKind(s.tool)) return s.plan ?? null;
  return (s.tool === 'codex' ? codexAccount(s).plan : claudeAccount(s).plan) ?? s.fee?.plan ?? null;
}
export const subscriptionJson = (s) => ({ n: s.n, kind: s.tool, name: s.name, account: accountOf(s), owner: s.owner ?? null, plan: planOf(s), model: isEndpointKind(s.tool) ? s.model ?? null : null,
  coding: s.coding ?? null, reviews: s.reviews ?? null, coding_repos: s.codingRepos ?? [], reviews_repos: s.reviewsRepos ?? [], rule: ruleWord(s), folder: s.folder, source: s.source });

// The command that gives OpenCode Go subscription number `n` the model it codes with.
export const goModelCommand = (n) => `desk-env subscription model ${n ?? '<n>'} <model>`;
// Why subscription `s` (numbered) may not take `role`, as a default or a pin, or null: its kind cannot
// do that work yet, it is off, or it is not signed in (`check`, checkLogin's form). An OpenCode Go row
// codes only once it has an OpenCode Go model, and only with a key file readKey reads.
/**
 * @param {any} s
 * @param {string} role
 * @param {{ check?: (s: any) => { state: string, email?: string | null, plan?: string | null, why?: string | null } }} [opts]
 */
export function takeRefusal(s, role, { check = checkLogin } = {}) {
  const can = role === 'coding' ? CODES_ON : REVIEWS_ON;
  if (!can.includes(s.tool)) return `${subLabel(s)} is ${s.tool === GO ? 'an' : 'a'} ${KIND_LABEL[s.tool]} subscription, and desk cannot ${role === 'coding' ? 'code' : 'review'} on ${KIND_LABEL[s.tool]} yet`;
  if (isEndpointKind(s.tool)) {
    if (!s.model) return `${subLabel(s)} codes with no model yet: choose a benched one first (${goModelCommand(s.n)})`;
    if (!servesModel(s.tool, s.model)) return `${subLabel(s)} codes with ${s.model}, which is not ${aKind(s.tool)} model: choose one (${goModelCommand(s.n)})`;
    const k = readKey(s.dir);
    return k.why ? `${subLabel(s)} has no key desk can use: ${k.why}` : null;
  }
  if (s.rule === 'off') return `${subLabel(s)} is off: set it unused first (desk-env logins set ${s.tool} ${s.name} unused)`;
  const c = check(s);
  if (c.state === 'error') return `${subLabel(s)} could not be checked: ${c.why}`;
  if (c.state !== 'signed in') return `${subLabel(s)} is signed out${c.why ? ` (${c.why})` : ''}: sign it in, in another terminal: ${signInCommand(s)}`;
  const no = loginUnusable(s, c);
  return no ? `${subLabel(s)} is signed in to ${no.live} instead of ${s.account}: sign it back in to ${s.account}, in another terminal: ${signInCommand(s)}` : null;
}

const noErrors = (subs) => { if (subs.errors.length) throw new Error(`the subscriptions file has rows desk cannot read; fix them first:\n  ${subs.errors.join('\n  ')}`); };
// A subscription write keeps every login the reading numbered, the ones desk adds for a tool the file
// lists none of included, so a row added after them never takes their numbers.
const write = (subs, over = {}) => renderSubscriptions(subs.logins, over.removed ?? subs.removed, { ...restOf(subs), ...over });

// The pin a repo takes for Claude account `email`: the listed login `l` signed in to it, by name, where
// that folder is bound to the account; else the email, so a folder signed in to another account later
// never takes the repo's work.
export function emailPin(subs, email, l = subscriptionLogin(subs, email) ?? offSubscriptionLogin(subs, email)) {
  const listed = l && subs.logins.find((x) => x.source === 'file' && x.tool === 'claude' && x.dir === l.dir && x.account === email);
  return listed ? { kind: 'claude', name: listed.name } : { email };
}

// The file's text with `slug`'s `role` pinned to `pin` ({ kind, name } or a Claude account's { email }),
// or following the default with null. A row left with no pin stays, as `-`, so the repo's config row
// is never read again. A coding change, back to the default included, that would move the repo from one
// Claude account to another is refused while the login it codes on now is at a usage limit (`limitOf`,
// as setDefault takes it).   -> { text, was: its pin, or null }
export const pinOf = (s) => ({ kind: s.tool, name: s.name });
export function setRepoPin(subs, { slug, role, pin, limitOf = () => null }) {
  noErrors(subs);
  const repos = (subs.repos ?? []).map((r) => ({ ...r }));
  let r = repos.find((x) => x.slug === slug);
  if (!r) { r = { slug, coding: null, reviews: null }; repos.push(r); }
  const was = r[role];
  r[role] = pin ?? null;
  if (role === 'coding') {
    const from = repoRole(subs, slug, role), to = repoRole({ ...subs, repos }, slug, role).sub;
    const sameAccount = (a, b) => a.dir === b.dir || (accountOf(a) !== null && accountOf(a) === accountOf(b));
    if (from.sub?.tool === 'claude' && to?.tool === 'claude' && !sameAccount(from.sub, to)) refuseRotation(from.sub, limitOf, from.pinned ? `${slug}'s coding pin` : 'the default');
  }
  return { text: write(subs, { repos, pinsMigrated: true }), was };
}
// The file's text with a Repos table that adds, for each of `rows` ({ slug, value }: a config
// Subscription row) naming an account whose repo the table does not list yet, that account as its
// coding pin (emailPin). `pins` are the pins added.   -> { text, pins }
export function migrateRepoPins(subs, rows) {
  noErrors(subs);
  const listed = new Set((subs.repos ?? []).map((r) => r.slug));
  const pins = rows.flatMap(({ slug, value }) => {
    const v = String(value ?? '').trim().toLowerCase();
    return listed.has(slug) || !EMAIL.test(v) ? [] : [{ slug, coding: emailPin(subs, v), reviews: null }];
  });
  return { text: write(subs, { repos: [...(subs.repos ?? []), ...pins], pinsMigrated: true }), pins };
}
// Why `name` cannot name a new endpoint subscription of `kind`, or null. Names and key files are compared
// ignoring case, as a case-insensitive disk holds Work.key and work.key as one file.
export function goNameWhy(subs, name, kind = GO, file = null) {
  if (!NAME.test(String(name ?? ''))) return `"${name}" is not a name: use letters, digits, dots, dashes or underscores`;
  const own = (subs.go ?? []).filter((g) => g.tool === kind);
  const key = file ?? keyPath(kind, name);
  const low = String(name).toLowerCase(), dir = key.toLowerCase();
  const same = own.find((g) => g.name.toLowerCase() === low);
  if (same) return `there is already ${aKind(kind)} subscription named ${same.name}`;
  if ((subs.go ?? []).some((g) => g.dir.toLowerCase() === dir)) return `another ${KIND_LABEL[kind]} subscription already reads ${tilde(key)}`;
  return null;
}
// The file's text with endpoint subscription `name` of `kind` added last, its key file `file` (an
// absolute path) where given, else keyPath(kind, name).
//   -> { text, row }
export function addGo(subs, name, kind = GO, file = null) {
  noErrors(subs);
  const why = goNameWhy(subs, name, kind, file);
  if (why) throw new Error(why);
  const dir = file ?? keyPath(kind, name);
  const row = goRow({ kind, name, dir, source: 'file' });
  return { text: write(subs, { go: [...(subs.go ?? []), row], removed: subs.removed.filter((r) => !(r.tool === kind && r.dir === dir)) }), row };
}
// The file's text with endpoint subscription `s` removed: only its own kind and key path go, and its
// key file, left where it is, goes in the Removed table so it is not read again. Refused while it holds a role.
export function removeGo(subs, s, roles) {
  noErrors(subs);
  const held = roles.rows.find((x) => x.n === s.n);
  const on = roles.repos.filter((r) => [r.coding, r.reviews].some((x) => x.pinned && x.sub?.n === s.n)).map((r) => r.slug);
  if (held?.coding === 'default' || held?.reviews === 'default') throw new Error(`${subLabel(s)} is the ${held.coding === 'default' ? 'coding' : 'reviews'} default: make another subscription the default first`);
  if (on.length) throw new Error(`${on.join(', ')} ${on.length > 1 ? 'are' : 'is'} pinned to ${subLabel(s)}: pin ${on.length > 1 ? 'them' : 'it'} elsewhere first (desk-env subscription set <repo> <coding|reviews> <n|default>)`);
  return write(subs, { go: subs.go.filter((g) => g.tool !== s.tool || g.dir !== s.dir), removed: [...subs.removed, ...asRemoved([s])] });
}
// The file's text with endpoint subscription `s` coding with `model`.
export function setGoModel(subs, s, model) {
  noErrors(subs);
  return write(subs, { go: subs.go.map((g) => (g.tool === s.tool && g.dir === s.dir ? { ...g, model } : g)) });
}
// The file's text with OpenCode Go subscription `s`'s account, an email, recorded by hand.
export function setGoAccount(subs, s, email) {
  noErrors(subs);
  const account = String(email ?? '').trim().toLowerCase();
  if (!EMAIL.test(account) || /[`|]/.test(account)) throw new Error(`"${email}" is not an email address`);
  return write(subs, { go: subs.go.map((g) => (g.dir === s.dir ? { ...g, account } : g)) });
}
// The file's text with OpenCode Go subscription `s` on `plan`, one of `known` (the plan table's Go plans),
// recorded in the table's own spelling.
export function setGoPlan(subs, s, plan, known) {
  noErrors(subs);
  const named = known.find((p) => p.toLowerCase() === String(plan ?? '').trim().toLowerCase());
  if (!named) throw new Error(`"${plan}" is not a plan the newest bench report's plan table names: ${known.length ? `choose one of ${known.join(', ')}` : 'it names no OpenCode Go plan'}`);
  return write(subs, { go: subs.go.map((g) => (g.dir === s.dir ? { ...g, plan: named } : g)) });
}

// The owner of the Claude account `email` (lower-cased) as the Owners table records it, or null.
export const ownerOfAccount = (subs, email) => (email ? (subs.owners ?? []).find((o) => o.account === String(email).toLowerCase())?.owner ?? null : null);
// A Claude subscription's owner: its account's, so every folder signed in to one account has one owner.
export const ownerOf = (subs, s) => (s?.tool === 'claude' ? ownerOfAccount(subs, accountOf(s)) : null);
// The file's text with Claude subscription `s`'s account owned by `owner`, or with no owner for `-`.
//   -> { text, account, was: its owner before, or null }
export function setOwner(subs, s, owner) {
  noErrors(subs);
  if (s.tool !== 'claude') throw new Error(`only a Claude subscription takes an owner, and ${subLabel(s)} is ${aKind(s.tool)} subscription`);
  const word = String(owner ?? '').trim().toLowerCase();
  if (word !== '-' && !OWNERS.includes(word)) throw new Error(`"${owner}" is not an owner: give ${OWNERS.join(', ')} or - for none`);
  const account = accountOf(s);
  if (!account) throw new Error(`${subLabel(s)} records no account, and an owner is its account's: sign it in first (${signInCommand(s)})`);
  const was = ownerOfAccount(subs, account);
  const owners = (subs.owners ?? []).filter((o) => o.account !== account);
  return { text: write(subs, { owners: word === '-' ? owners : [...owners, { account, owner: word }] }), account, was };
}

// OpenCode's model list (GET <GO_MODELS_URL>, public: {"object": "list", "data": [{"id", "type", …}]}):
// its chat models, `model` as desk names each, opencode-go/<id>, `name` as OpenCode shows it, null where it gives
// none, the efforts it takes, and `context`, its window in tokens (`limit.context`), null where it gives none.
// Throws on any other shape.   -> [{ model, id, name, efforts, context }]
const GO_MODELS_URL = 'https://opencode.ai/inference/go/v1/models';
function goModels(body) {
  const data = body?.data;
  if (!Array.isArray(data) || data.some((m) => typeof m?.id !== 'string' || !m.id)) throw new Error('it is not a model list ({"data": [{"id": …}, …]})');
  const text = (v) => typeof v === 'string' && !!v;
  return data.filter((m) => m.type === undefined || m.type === 'chat').map((m) => {
    const efforts = m.capabilities?.reasoning?.effort;
    return { model: `${GO}/${m.id}`, id: m.id, name: text(m.name) ? m.name : null, efforts: Array.isArray(efforts) ? efforts.filter(text) : [], context: tokenCount(m.limit?.context) };
  });
}
// OpenCode's model list as it answers now, or as the file DESK_OPENCODE_MODELS_URL names holds it (a test's).
// Throws where it cannot be read, naming the address.
export async function readGoList() {
  const url = process.env.DESK_OPENCODE_MODELS_URL || GO_MODELS_URL;
  try {
    const body = url.startsWith('file:') ? JSON.parse(readFileSync(new URL(url), 'utf8'))
      : await (async () => { const res = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!res.ok) throw new Error(`it answered HTTP ${res.status}`); return res.json(); })();
    return goModels(body);
  } catch (e) { throw new Error(`OpenCode's model list at ${url} could not be read: ${e.message}`); }
}

// ---- what the person is shown ----------------------------------------------------------------
const STATE = { 'signed in': 'signed in', 'signed out': 'signed out', error: 'not checked', 'wrong account': 'wrong account', 'not set up': 'not set up' };

// The file's status line, its unreadable rows, then a blank line.
const fileHead = (subs, path) => [
  subs.exists ? `subscriptions file: ${tilde(path)}` : `no subscriptions file at ${tilde(path)}: desk uses ~/.claude and ~/.codex`,
  ...subs.errors.map((e) => `left out, ${e}`),
  '',
];
const tableLines = (subs, path, head, body) => [...fileHead(subs, path), ...columns(head, body)];

// checkLogins' `shared` as lines: each worker login on the interactive login's account, or that none is.
// With no Claude worker login (only ~/.claude) there is nothing to compare, and nothing is said.
export function sharedLines(r) {
  if (!r.logins.some(isWorkerLogin)) return [];
  if (r.interactive.unknown) return ["the interactive login's account (~/.claude) could not be read, so no worker login was checked against it"];
  if (!r.shared.length) return [`no worker login shares an account with the interactive login (${r.interactive.email})`];
  return r.shared.map((s) => `${s.tool} ${s.name} shares ${s.account} with the interactive login (~/.claude): work on either spends that one account's limits`);
}

export function checkLines(r, path) {
  const head = ['TOOL', 'NAME', 'FOLDER', 'STATE', 'ACCOUNT', 'PLAN', 'RULE'];
  const rule = (l) => ruleWord(l) ?? 'found, no rule';
  const body = r.logins.map((l) => [l.tool, l.name, l.folder, STATE[l.state] ?? l.state,
    l.tool === 'claude' ? l.email ?? '-' : '-', l.tool === 'claude' ? l.plan ?? '-' : '-', rule(l)]);
  const notes = [];
  for (const l of r.logins) {
    if (l.state === 'signed out') notes.push(`${l.tool} ${l.name} is signed out${l.why ? ` (${l.why})` : ''}: sign it in, in another terminal: ${signInCommand(l)}`);
    if (l.state === 'error') notes.push(`${l.tool} ${l.name} could not be checked: ${l.why}`);
    if (l.state === 'wrong account') notes.push(`${l.tool} ${l.name} is signed in to ${l.liveEmail}, not ${l.account}: desk won't use it until it is signed back in`);
    if (l.state === 'not set up') notes.push(l.pinnable ? `${l.tool} ${l.name} is not set up: desk-env logins pin ${l.tool} ${l.name} pins it to the account it is signed in to`
      : `${l.tool} ${l.name} is not set up: ${l.why ?? 'it is not signed in to an account'}; desk won't use it`);
  }
  const found = r.logins.filter((l) => l.source === 'found');
  if (found.length && !r.exists) notes.push(`found ${found.map((l) => `${l.tool} ${l.name}`).join(', ')}: no rule until one is set (desk-env logins set <tool> <name> unused)`);
  if (found.length && r.exists) notes.push(`found ${found.map((l) => `${l.tool} ${l.name}`).join(', ')}, not in the file: unused`);
  if (r.interactive && r.shared) notes.push(...sharedLines(r));
  return [
    ...tableLines(r, path, head, body),
    ...(notes.length ? ['', ...notes] : []),
    '',
    `usable: ${r.usable.map((l) => `${l.tool} ${l.name}`).join(', ') || 'none'}`,
  ];
}

// `desk-env subscription list`: the numbered subscriptions with their roles, then each repo's coding and
// reviews subscription (subscriptionRoles' result `roles`). A Claude account's owner shows beside it, as
// `ben@example.com (work)`. `owners` adds login-owners.mjs's lines on this computer's rule under the table,
// and `notes` maps a subscription's number to a line of what its provider reports (a Token Pass credit),
// shown after its key file.
export function subscriptionLines(subs, roles, path, { owners = [], notes = {} } = {}) {
  const account = (s) => { const a = accountOf(s); return a ? `${a}${s.owner ? ` (${s.owner})` : ''}` : '-'; };
  const short = (s) => (s ? `#${s.n} ${KIND_LABEL[s.tool]} ${s.name}` : 'none');
  const who = (s) => (s ? `${short(s)}${accountOf(s) ? ` (${accountOf(s)})` : ''}` : 'no subscription');
  const def = (role) => roles.rows.find((s) => s[role] === 'default') ?? null;
  const role = (s, k) => (s[k] === 'default' ? 'default' : s[k] === 'pinned' ? `pinned: ${s[`${k}Repos`].join(', ')}` : '-');
  const repoCell = (r) => `${r.pinned ? 'pinned' : 'default'} · ${short(r.sub)}`;
  return [
    ...fileHead(subs, path),
    `Coding uses ${who(def('coding'))}. Reviews use ${who(def('reviews'))}.`,
    '',
    ...columns(['#', 'KIND', 'NAME', 'ACCOUNT', 'PLAN', 'MODEL', 'CODING', 'REVIEWS'], roles.rows.map((s) => [String(s.n), KIND_LABEL[s.tool], s.name, account(s), planOf(s) ?? '-',
      isEndpointKind(s.tool) ? s.model ?? 'not set' : 'n/a', role(s, 'coding'), role(s, 'reviews')])),
    ...(owners.length ? ['', ...owners] : []),
    ...(roles.repos.length ? ['', ...columns(['REPO', 'CODES ON', 'REVIEWED BY', ''], roles.repos.map((r) => [r.slug, repoCell(r.coding), repoCell(r.reviews), r.same ? 'same reviewer' : '']))] : []),
    ...ENDPOINTS.flatMap((e) => {
      const keyed = roles.rows.filter((s) => s.tool === e.kind);
      return keyed.length ? ['', `Each ${e.label} subscription reads its key from its Folder; desk never shows it.`, ...keyed.map((s) => `  #${s.n} ${s.name}: ${s.folder}${notes[s.n] ? ` · ${notes[s.n]}` : ''}`)] : [];
    }),
  ];
}

export function listLines(subs, path) {
  return tableLines(subs, path, ['TOOL', 'NAME', 'FOLDER', 'RULE'], subs.logins.map((l) => [l.tool, l.name, l.folder, ruleWord(l)]));
}

// The JSON a script reads: nothing from a status call but the fields above.
export const loginJson = (l) => ({ tool: l.tool, name: l.name, folder: l.folder, configDir: l.configDir, rule: l.rule, source: l.source,
  ...(l.account ? { account: l.account } : {}),
  ...(l.state ? { state: l.state, email: l.email, plan: l.plan, why: l.why, account: l.account ?? null, liveEmail: l.liveEmail ?? null, pinnable: !!l.pinnable, sameAs: l.sameAs ?? null, signIn: l.state === 'signed out' ? signInCommand(l) : null } : {}) });
