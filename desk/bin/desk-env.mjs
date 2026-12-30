#!/usr/bin/env node
// @ts-check
// Shared resolver for the desk/bin scripts: one place that turns "who am I, where is the repo,
// what am I allowed to do" into values, so no script hardcodes a person or a machine.
//
// Config is PER REPO: ~/.config/desk/repos/<slug>/config.md, where <slug> is `owner__name` of the
// origin remote of the repo the process runs in (DESK_REPO_DIR, else the cwd). Every worktree of a
// repo shares the remote, so they share one config. DESK_CONFIG overrides the lookup outright.
//
// Resolution order for every value: environment variable -> this repo's config -> default.
// Anything identity-shaped (GitHub handle, Jira name, repo root) has NO default and fails loudly:
// a guessed handle sends work to the wrong place silently.
//
// Also the portable OS helpers the scripts share (memory, uuid, ports), so Linux, WSL and macOS
// differ in exactly one file.
//
// Every desk command that loads this module, and every shell script that sources desk-env.sh, takes
// `--batch <name>` to act on that named batch, as DESK_BATCH=<name> does (takeBatchArg).
//
// The command line (`desk-env <command>`, used by desk-env.sh, so there is one markdown parser, not
// two) is desk-env-cli.mjs, which imports this module; its header lists every command.
import * as B from './behaviours.mjs';
import {
  heldFile,
  outOrNull,
  remember,
  runOnce,
} from './build-memo.mjs';
import {
  ticketIssue,
  withCloses,
} from './closing-keywords.mjs';
import {
  ALIAS,
  CODEX_DEFAULTS,
  CODEX_EFFORTS,
  CODEX_ROLES,
  CONFIG_ROWS,
  DECLARED_ROWS,
  DeskConfigError,
  EFFORTS,
  EFFORT_STARTS,
  EXTRA_MODELS,
  LEVERS,
  LEVERS_AUTO,
  MACHINE_FALLBACK,
  MODEL_BASELINE,
  PERMISSION_KEYS,
  RESUME_STAGES,
  ROWS,
  SERVICE_PORT_FORM,
  TZ_ITEM_REFUSED,
  WORKER_STARTS,
  checkRow,
  fileBudget as fileBudgetOf,
  forcedRows,
  gateReviewersOf,
  gitAuthorOf,
  isNone,
  legacyModelValue,
  leverRow,
  leverWords,
  mixesNone,
  norm,
  notRepoGlobs,
  ownCellPerm,
  parseBudget,
  parseCloudEnv,
  parseCodexReview,
  parseCodexRiskyPaths,
  parseCommandItem,
  parseLevers,
  parseLocalShare,
  parseOpencodeGo,
  MODEL_SPAN_FORM,
  parseServicePort,
  parseTzItem,
  parseWorkerEffort,
  parseWorkerLocation,
  parseWorkerModels,
  permMatch,
  permRefused,
  permValue,
  permValues,
  readsAsList,
  requiredFieldsByType,
  requiredFieldsIn,
  reviewAccountOf,
  sentryRuleOf,
  signinPermissionsOf,
  spawnGateOf,
  testSigninOf,
} from './config-schema.mjs';
import {
  clipText,
  cutText,
} from './cut-text.mjs';
import { endpointRow, withoutProvider } from './endpoint-subscriptions.mjs';
import {
  dollars,
  readSources,
  repoName as spendRepoName,
  sourcesFile,
  spendRow,
} from './desk-spend.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { isMain } from './is-main.mjs';
import {
  capReach,
  reachText,
} from './jest-cap-reach.mjs';
import * as LS from './lint-scope.mjs';
// Not from harvest.mjs: its CLI awaits desk-env at top level, so that import would never settle.
import { toolResults } from './log-tool-calls.mjs';
import * as M from './machine.mjs';
import {
  parsePs,
  psRows as readPs,
  runPs,
} from './ps-rows.mjs';
import { quantile } from './quantile.mjs';
import {
  bound as boundRun,
  unbounded as unboundedRun,
} from './run-bounds.mjs';
import {
  CLASSES as STANDING_CLASSES,
  answerOf as standingAnswerOf,
  permOf as standingPermOf,
} from './standing.mjs';
import * as TS from './test-scope.mjs';
import {
  KNOWN_UNTRACKED,
  treeStatus,
} from './untracked.mjs';
import {
  HOME,
  benchGoKeyFile,
  benchedModels,
  expandHome,
} from './usage-files.mjs';
import * as RC from './vmmem-reclaim.mjs';
import {
  deskHome,
  releaseDirOf,
  windowsPath,
} from './wsl-tools.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  createHash,
  randomUUID,
} from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  statfsSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import {
  freemem,
  platform,
  release,
  totalmem,
} from 'node:os';
import {
  basename,
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export { HOME, expandHome };
// The bench's OpenCode Go key file (usage-files.mjs), or null.
export { benchGoKeyFile };
// Which files in a screenshot directory upload-images.mjs uploads, and so which mean it has images.
export const SCREENSHOT_FILE = /\.(png|jpe?g)$/i;

// ---- which repo, which config --------------------------------------------------------------
const CONFIG_ROOT = join(HOME, '.config', 'desk');
export const deskConfigRoot = () => expandHome(process.env.DESK_CONFIG_ROOT ?? CONFIG_ROOT);

export const git = (dir, ...args) => outOrNull(runOnce('git', ['-C', dir, ...args])) ?? '';

// `owner/name` from any git remote URL: https://host/owner/name(.git)(/), git@host:owner/name.git,
// ssh://git@host:443/owner/name.git, and ssh host aliases such as git@github-work:owner/name.git.
// The host is deliberately ignored: an alias hides it, and the last two path segments are the repo.
// Returns null for anything that does not end in owner/name.
export function ownerRepoFromUrl(url) {
  const u = String(url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const m = /(?:^[a-z][a-z0-9+.-]*:\/\/[^/]+\/|^[^@\s/]+@[^:\s/]+:|^[^:\s/]+:(?!\/))(?:.*\/)?([^/\s:]+)\/([^/\s:]+)$/i.exec(u);
  return m ? `${m[1]}/${m[2]}` : null;
}

// GitHub owner and repo names are case-insensitive, so the slug is lower-case: two clones spelled
// differently must find one config, on a case-sensitive filesystem as well as on macOS.
export const slugOf = (ownerRepo) => ownerRepo.toLowerCase().replace('/', '__');

// The repo this process works in. Slug is `owner__name` of the origin remote. A repo with no usable
// origin falls back to `local__<main checkout dir name>-<hash of its path>`, so two unrelated remote-less
// repos with the same folder name never share a config. DESK_REPO_OVERRIDE (`owner/name`) forces a
// repo for tests; it is deliberately not a name any desk script exports, so it cannot leak into a
// child process and silently switch repos.
let repoCache = null;
export function currentRepo() {
  if (repoCache) return repoCache;
  const dir = expandHome(process.env.DESK_REPO_DIR ?? process.cwd());
  const ownerRepo = process.env.DESK_REPO_OVERRIDE || ownerRepoFromUrl(git(dir, 'remote', 'get-url', 'origin'));
  let slug = null;
  if (ownerRepo) slug = slugOf(ownerRepo);
  else {
    const common = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (common) {
      const root = dirname(common);
      slug = `local__${basename(root).toLowerCase()}-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`;
    }
  }
  repoCache = { dir, ownerRepo, slug };
  return repoCache;
}

// An environment for a child run in another repo's checkout: every override that would pin it to
// this repo (its dir, slug, config, Jira or git directory) removed, so the checkout decides.
export const otherRepoEnv = (env = process.env) => Object.fromEntries(Object.entries(env)
  .filter(([k]) => !/^(DESK_REPO|DESK_SLUG$|DESK_CONFIG(_FILE)?$|JIRA_|GIT_DIR$|GIT_WORK_TREE$|GIT_CONFIG_(COUNT$|KEY_|VALUE_))/.test(k)));

export const repoConfigDir = (slug = currentRepo().slug) => (slug ? join(deskConfigRoot(), 'repos', slug) : null);
export const credsDir = () => repoConfigDir();

// A config file's headings and tables, without its prose: what a skill reads at its start. `sections`
// names the ones wanted ('3', '3b', '5', and 'rules' for the rules for the agent reading the file);
// empty is every section. Never 3c, the rule ledger, which grows with each rule setup grants, is kept
// in harness-rules.json too, and only /desk-setup reads, from the file itself.
// An unnumbered section is printed whole, prose and all, when no section is named, and the rules
// section when `rules` is: its prose is what it says.
export function configRows(text, sections = []) {
  const want = sections.map((x) => String(x).replace(/^§/, '').toLowerCase());
  let keep = false, whole = false, fence = false;
  const out = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trimEnd();
    if (/^##\s/.test(line)) {
      fence = false;
      const id = /^##\s+(\d+[a-z]?)[.)]?\s/i.exec(line)?.[1]?.toLowerCase() ?? null;
      whole = id == null && (!want.length || (want.includes('rules') && /^##\s+rules\b/i.test(line)));
      keep = id == null ? whole : id !== '3c' && (!want.length || want.includes(id));
      if (keep) { if (out.length) out.push(''); out.push(line); }
      continue;
    }
    if (whole) { if (line.trim() !== '---') out.push(line); continue; }
    if (/^```/.test(line.trim())) { fence = !fence; continue; }
    if (fence) continue;
    if (/^#\s/.test(line) && !want.length) { out.push(line); continue; }
    if (!keep) continue;
    if (/^###\s/.test(line)) out.push('', line);
    else if (line.trim().startsWith('|')) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function configPathOrNull() {
  if (process.env.DESK_CONFIG) return expandHome(process.env.DESK_CONFIG);
  const d = repoConfigDir();
  return d ? join(d, 'config.md') : null;
}
export const configPathHint = () =>
  configPathOrNull() ?? '(no repo: run inside the repo, or set DESK_REPO_DIR or DESK_CONFIG)';

// ---- the one map from what a script means to where the config says it ------------------------
// Scripts never name a config row directly. They name a logical id, and the schema
// (config-schema.mjs) is the only place that knows which row that is, so a row renamed by
// /desk-setup is a one-line edit there. PERMISSION_KEYS and CONFIG_ROWS are derived from it.
//
// §3 rows are matched by their stable Key column. §1, §2 and §3b have no key column, so their rows
// are matched by display name. Either way the match is EXACT (case, backticks and spacing aside):
// a near-miss must read as unset, never borrow a neighbouring row's value.
export { PERMISSION_KEYS, CONFIG_ROWS };
// The row grammars live in the schema as its types; each is re-exported here under its own name.
export {
  DeskConfigError, isNone, parseCommandItem, parseTzItem, parseServicePort, permValues, parseBudget, EXTRA_MODELS, parseWorkerModels,
  parseWorkerLocation, parseLocalShare, LEVERS, LEVERS_AUTO, MODEL_BASELINE, leverRow, parseLevers, EFFORTS, RESUME_STAGES, EFFORT_STARTS, parseWorkerEffort, CODEX_ROLES, CODEX_EFFORTS,
  CODEX_DEFAULTS, parseCodexReview, parseCodexRiskyPaths, notRepoGlobs,
};

// No config file resolves (outside a repo, or setup never ran): nothing was read, so nothing may be
// read as a value. The CLI exits 3 on it, as for any lookup it cannot resolve.
export class NoRepoConfigError extends DeskConfigError {}

// ---- config parsing ------------------------------------------------------------------------
// The config is markdown written by /desk-setup and editable by hand: sections are `## <n>.`
// headings, rows are table rows, and the value is the first backtick span in the value column.
// The value column comes from the header ("Your setting", else "Value", else "Setting", else the
// second column) because §2's Notes and §3's Recommended columns also carry backticks, and taking
// the wrong one would read the suggestion as the user's answer. The row id is the "Key" column
// where the table has one, otherwise the first column.
// `<section>/<heading>` of every table id, as tableLines normalises a `###` heading.
const TABLE_IDS = new Set(Object.values(CONFIG_ROWS).filter((r) => r.table).map((r) => `${r.section}/${norm(r.row)}`));

const { splitRow } = M;

// This repo's config, through parseConfigFile's cache, so an edit by hand or by another process
// is read on the next call. A desk-env command run from the shell pins the first parse it reads for
// the rest of the run (pinConfig), so every row one command prints comes from one version of the
// file; only a write of the config in that run drops the pin.
let pinned = false, snapshot = null;
export function parseConfig() {
  if (snapshot) return snapshot;
  const parsed = withConfigFileRows(parseConfigFile(configPathOrNull()));
  if (pinned) snapshot = parsed;
  return parsed;
}
export const pinConfig = () => { pinned = true; };

// DESK_CONFIG_FILE: a JSON object of config row ids to values (a string, or an array for a list row),
// read before this repo's config, for a session with no ~/.config/desk (a cloud session). Only this
// repo's config reads it, and only for value rows (get, list): a §3 permission is not taken from it.
// A row the file lacks, or holds as null, blank or TODO, reads from the config as before; unset, the
// variable changes nothing. A file that is set but unreadable, or not such an object, fails loudly.
//   -> Map(id -> [item]) or null
const configFileCache = new Map();
function configFileRows() {
  const path = process.env.DESK_CONFIG_FILE ? expandHome(process.env.DESK_CONFIG_FILE) : null;
  if (!path) return null;
  let st, obj;
  try { st = statSync(path, { bigint: true }); } catch (e) { throw new DeskConfigError(`desk: DESK_CONFIG_FILE names ${path}, which cannot be read (${e.code ?? e.message}). Fix or unset it.`); }
  const stamp = fileStamp(st);
  const hit = configFileCache.get(path);
  if (hit?.stamp === stamp) return hit.rows;
  try { obj = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new DeskConfigError(`desk: DESK_CONFIG_FILE ${path} is not JSON (${e.message}). Fix or unset it.`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new DeskConfigError(`desk: DESK_CONFIG_FILE ${path} is not a JSON object of row ids to values. Fix or unset it.`);
  const rows = new Map();
  for (const [id, v] of Object.entries(obj)) {
    const items = [].concat(v ?? []).filter((x) => x != null && typeof x !== 'object').map((x) => String(x).trim()).filter((x) => !unset(x));
    if (items.length) rows.set(id, items);
  }
  configFileCache.set(path, { stamp, rows });
  return rows;
}
// This repo's parse with the file's rows beside it as `fileRows`; the shared parse itself is not changed.
function withConfigFileRows(parsed) {
  const rows = configFileRows();
  return rows ? { ...parsed, fileRows: rows } : parsed;
}

// Every table row of a config file's text, in order: the line it is on, its section, its table's
// header (normalised) and the header's line, its cells and its label. `declared` marks a row of a
// Key, Field or Role table: the rule ledger (§3c) and the review asks (§4) hold the user's own rows,
// so they are not declared rows. `heads` holds every `##` and `###` heading: its line, level, and a key
// that matches the same heading in another copy (a `##` by its section number, an unnumbered one by
// its title, a `###` by its section and title). parseConfigFile reads values from it; addTemplateRow
// places rows by it.
function tableLines(text) {
  const out = { sections: [], rows: [], heads: [] };
  let section = null, sub = null, header = null, table = null, hsec = null;
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const g = /^##\s+(.+)$/.exec(line);
    if (g) {
      const n = /^(\d+[a-z]?)[.)]?\s/i.exec(g[1])?.[1]?.toLowerCase();
      hsec = n ?? `#${norm(g[1])}`;
      out.heads.push({ i, level: 2, key: hsec });
      if (n) { section = n; sub = null; header = null; out.sections.push(section); return; }
    }
    const s = /^###\s+(.+)$/.exec(line);
    if (s) { sub = norm(s[1]); out.heads.push({ i, level: 3, key: `${hsec}/${sub}` }); }
    if (!section || !line.startsWith('|')) { header = null; return; }
    const cells = splitRow(line);
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) return; // separator row
    if (!header) { header = cells.map(norm); table = i; return; }
    const label = (cells[0] ?? '').replace(/`/g, '').trim();
    out.rows.push({ i, section, sub, table, header, cells, label, declared: !!label && ['key', 'field', 'role'].includes(header[0]) });
  });
  return out;
}
// What a config file's text declares, for the schema's coverage check: its declared rows, and the
// `###` headings of its tables of the person's own rows (the §3c ledger has none).
export function declaredRows(text) {
  const { rows } = tableLines(String(text));
  const tables = new Map(rows.filter((r) => !r.declared && r.sub).map((r) => [`${r.section}/${r.sub}`, { section: r.section, heading: r.sub }]));
  return { rows: rows.filter((r) => r.declared).map(({ section, label }) => ({ section, label })), tables: [...tables.values()] };
}
const settingCol = (header) => ['your setting', 'value', 'setting'].map((n) => header.indexOf(n)).find((i) => i >= 0) ?? 1;
// Every row of a config file's text with its items, for comparing two copies of a config:
// [{ section, label, items }]. A declared row's items are its value cell's as the parse reads them (a
// trailing note left out); a row of a table of the person's own rows (the §3c ledger, the §4 review
// asks) is labelled by its `###` heading and first cell, and its items are its other cells. In a table
// with a List column (the §3c ledger, which holds one rule under each list it is in: harness-rules.py)
// a row is its first cell and its list, `<label> [<list>]`, so dropping one list's row leaves the
// other's label as it was. Labels are unique per section: a repeat beyond that is `<label> #<n>`.
export const configRowValues = (text) => {
  const seen = new Map();
  return tableLines(String(text)).rows.filter((r) => r.label).map((r) => {
    const list = r.declared ? -1 : r.header.indexOf('list');
    const own = list > 0 ? `${r.label} [${(r.cells[list] ?? '').replace(/`/g, '').trim()}]` : r.label;
    const base = r.declared || !r.sub ? own : `${r.sub}: ${own}`;
    const n = (seen.get(`${r.section}\0${base}`) ?? 0) + 1;
    seen.set(`${r.section}\0${base}`, n);
    const label = n === 1 ? base : `${base} #${n}`;
    return r.declared
      ? { section: r.section, label, items: cellItems(r.cells[settingCol(r.header)] ?? '') }
      : { section: r.section, label, items: r.cells.slice(1).map((c) => c.trim()) };
  });
};

// A config file's parse, by path, kept while its inode, size and modification time are unchanged:
// desk-q reads many rows of every repo's config on each refresh. A missing file is not kept. Past
// PARSED_MAX files the oldest goes, one at a time: clearing the lot each time it filled made a scan of
// more repos than that reread and reparsed every config, every time.
const parsedFiles = new Map();
const PARSED_MAX = 1024;
const fileStamp = (st) => `${st.ino}:${st.size}:${st.mtimeNs}`;

// Any config file, not only this repo's: `ports` reads every repo's to keep dev ports apart.
// The result is shared between callers: read it, never change it. While desk-q holds its reads, a
// file is checked once until its next reread (build-memo.mjs heldFile).
export function parseConfigFile(path) { return heldFile(['config file', path], () => parseConfigNow(path)); }
function parseConfigNow(path) {
  let st = null;
  if (path) try { st = statSync(path, { bigint: true }); } catch { /* missing: parsed below as absent */ }
  if (!st) { parsedFiles.delete(path); return parseConfigText(path, null); }
  const stamp = fileStamp(st);
  const hit = parsedFiles.get(path);
  if (hit?.stamp === stamp) return hit.parsed;
  const parsed = parseConfigText(path, readFileSync(path, 'utf8'));
  parsedFiles.delete(path);
  if (parsedFiles.size >= PARSED_MAX) parsedFiles.delete(parsedFiles.keys().next().value);
  parsedFiles.set(path, { stamp, parsed });
  return parsed;
}

function parseConfigText(path, text) {
  // `rows`: every declared row, in order, for `drift`.
  // `tables`: the cells of every row of a table id's `###` table (TABLE_IDS), by section and heading.
  const parsed = { path, exists: text != null, sections: {}, rows: [], tables: {} };
  if (!parsed.exists) return parsed;
  const table = tableLines(text);
  for (const section of table.sections) parsed.sections[section] ??= { byKey: {}, byName: {} };
  for (const { section, sub, header, cells, label, declared } of table.rows) {
    if (TABLE_IDS.has(`${section}/${sub}`)) { (parsed.tables[`${section}/${sub}`] ??= []).push(cells); continue; }
    const keyCol = header.indexOf('key');
    const cell = cells[settingCol(header)] ?? '', items = cellItems(cell);
    const s = parsed.sections[section];
    if (declared) parsed.rows.push({ section, byKey: header[0] === 'key', id: norm(label), label });
    // `value` is the first item (what every single-valued row means); `items` is every backtick span; `cell` is as written.
    const entry = { value: items[0], items, cell };
    if (keyCol >= 0) { const k = norm(cells[keyCol] ?? ''); if (k) s.byKey[k] = entry; }
    else { const n = norm(cells[0] ?? ''); if (n) s.byName[n] = entry; }
  }
  return parsed;
}

// A value cell's items: every backtick span, except those in a trailing parenthesised note
// (`` `ABC` (not `parent`) `` is one item, ABC). With no spans, the whole cell is the one item.
export function cellItems(raw) {
  // The template's notes show list values as `` `A` `B` `` (a code span holding backticks);
  // copied into a value, the doubled backticks are display only. The note goes before they do, since
  // a note may hold longer runs they are part of. A cell has one trailing note, so a parenthesis before
  // it is value text (`` `A` (CI: `B`) (note) `` is A and B): only where none trailed the cell is one
  // looked for again after, a note inside that display form.
  const undoubled = (s) => s.replace(/``\s?/g, '').replace(/\s?``/g, '').trim();
  const whole = raw.trim();
  const noted = stripTrailingNote(whole);
  const cell = noted === whole ? stripTrailingNote(undoubled(whole)) : undoubled(noted);
  const spans = [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1].trim());
  return spans.length ? spans : [undoubled(raw)];
}

// The cell less a trailing `(…)` note, found by walking back from the closing paren to its match.
// Parens inside code spans are value text (a regex like `(-FIX)?`), so they are skipped. A
// cell that is only a note, or whose last paren never opens, is returned whole.
function stripTrailingNote(cell) {
  if (!cell.endsWith(')')) return cell;
  const inSpan = codeSpanMask(cell);
  let depth = 0;
  for (let i = cell.length - 1; i >= 0; i--) {
    if (inSpan[i]) continue;
    const c = cell[i];
    if (c === ')') depth++;
    else if (c === '(' && --depth === 0) return cell.slice(0, i).trim() ? cell.slice(0, i) : cell;
  }
  return cell;
}

// A code span as CommonMark reads one: a run of N backticks opens a span that closes at the next run of
// exactly N on its line, so ```` ```x ```` is one span; a run never closed is text. evidence.mjs reads
// a PR body's spans by it too.
export const CODE_SPAN = /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g;

// Which characters sit inside a code span.
function codeSpanMask(s) {
  const mask = new Array(s.length).fill(false);
  for (const m of s.matchAll(CODE_SPAN)) mask.fill(true, m.index, m.index + m[0].length);
  return mask;
}

const unset = (v) => v == null || v === '' || /^todo\b/i.test(v);

// `rows` is CONFIG_ROWS for every reader but `get --json`, which passes DECLARED_ROWS to read unread rows.
function rowFor(id, rows = CONFIG_ROWS) {
  const r = rows[id];
  if (!r) throw new Error(`desk-env: unknown config id "${id}" (known: ${Object.keys(rows).join(', ')})`);
  return r;
}

// `<slug>` in a value (the template's own path examples) means the slug of the repo whose config it is:
// `parsed.slugOf` where repoConfigValue read another repo's file, else this repo's. Not in §5 Branch
// names, where it is the ticket's own short slug.
const NO_SLUG_EXPANSION = new Set(['branch-names']);
const expandSlug = (v, parsed) => {
  if (typeof v !== 'string' || !v.includes('<slug>')) return v;
  const slug = parsed?.slugOf ?? currentRepo().slug;
  return slug ? v.replaceAll('<slug>', slug) : v;
};

// ---- the machine profile -------------------------------------------------------------------
// One per computer, beside the repo configs. §3b rows that are about the computer rather than the
// repo fall back to it when the repo leaves them TODO or absent; a set repo row wins, and with no
// profile they read as unset exactly as before. The memory ceiling is the exception: the profile's
// is a hard limit across every repo, so a repo row may set it lower, never higher (machineLimited).
export const machineProfilePath = () => expandHome(process.env.DESK_MACHINE ?? join(deskConfigRoot(), 'machine.md'));
let machineCache;
let machineStamp;
// The profile file as `<path> <mtime> <size>`, or `<path> -` where it is missing.
const profileStampNow = () => {
  const path = machineProfilePath();
  try { const st = statSync(path); return `${path} ${st.mtimeMs} ${st.size}`; } catch { return `${path} -`; }
};
export function machineProfile() {
  if (machineCache === undefined) { machineStamp = profileStampNow(); machineCache = M.readProfile(machineProfilePath()); }
  return machineCache;
}
// A long-lived process (desk-ui's server) drops what it read so the next read sees edits since.
// Config files are re-read by their stat stamp already; this drops the machine profile and any pin.
export function forgetReads() { machineCache = undefined; snapshot = null; }
// A name in desk's state that workers write all the time and that changes no count: the log and
// read-only clone folders (logs/, ref/) and any log file, a round rotateRound moved aside included
// (`.log.round<n>`, `.gz` once compressed). Not any name with `.log.` in it: a repo slug keeps its dots.
// desk-q's state stamp and desk-ui's watcher both skip it.
export const quietStateName = (n) => n === 'logs' || n === 'ref' || /\.log(\.round\d+(\.gz)?)?$/.test(n);
// The profile is read again on its next use, as a long-running reader needs after writing it.
export const forgetMachineProfile = () => { machineCache = undefined; };
// The same, only where the file (or DESK_MACHINE) changed since it was read, so a long-running reader
// sees a row set since without throwing away a profile nothing has changed.
export const rereadChangedMachineProfile = () => { if (machineCache !== undefined && profileStampNow() !== machineStamp) machineCache = undefined; };
// A profile value by key (hardware or sizing), or null.
// A profile value, or null. A machine row of the behaviour registry unset in the profile reads as
// behaviours.mjs resolves it (on for a new behaviour on an early machine), so every reader honours the
// release channel.
export function machineValue(key) {
  const v = profileSet(key);
  if (v != null) return v;
  const row = B.behaviourOf(key);
  return row?.where === 'machine' ? earlyValue(row) : null;
}
// The vendor fallback (machine.mjs VENDOR_FALLBACK_KEY): -> { on, order, problem }. An order row it
// cannot read reads as go,codex, with its problem.
export function vendorFallback() {
  const o = M.vendorOrderOf(machineValue(M.VENDOR_ORDER_KEY));
  return { on: M.vendorFallbackOn(machineValue(M.VENDOR_FALLBACK_KEY)), order: o.order, problem: o.problem };
}
// The vendor fallback's write, shared by desk-env subscription fallback and the Desk app's PUT
// /api/fallback: `on` (a boolean) sets its on/off row, `order` its order row, each only when given.
// `order` is the command's text as typed, or a list with one vendor word per entry ([] for none). An
// order vendorOrderOf refuses, or a list entry that is not one word, writes nothing.
//   -> { refused: string | null }
export const FALLBACK_REFUSED_PREFIX = 'desk-env subscription fallback: refused: ';
/** @param {{ on?: boolean, order?: string | string[] }} [opts] */
export function setVendorFallback({ on, order } = {}) {
  const rows = [];
  if (order !== undefined) {
    const refused = (why) => ({ refused: `${FALLBACK_REFUSED_PREFIX}${why}; nothing changed` });
    const odd = Array.isArray(order) ? order.find((w) => !/^[a-z0-9][a-z0-9-]*$/.test(w) || w === 'none') : undefined;
    if (odd !== undefined) return refused(M.notVendorWhy(odd));
    const o = M.vendorOrderOf(Array.isArray(order) ? (order.length ? order.join(',') : 'none') : order);
    if (o.problem) return refused(o.problem.replace(/^`[^`]+` is "[^"]*": /, ''));
    rows.push({ key: M.VENDOR_ORDER_KEY, value: o.order.length ? o.order.join(',') : 'none' });
  }
  if (on !== undefined) rows.push({ key: M.VENDOR_FALLBACK_KEY, value: on ? 'on' : 'off' });
  if (!rows.length) return { refused: null };
  const profile = machineProfilePath();
  M.withProfileLock(profile, () => writeWithBackup(profile, M.setSizingRows(existsSync(profile) ? readFileSync(profile, 'utf8') : M.BENCH_ONLY_PROFILE,
    rows.map((r) => ({ ...r, why: M.benchWhy(r.key) })))));
  rereadChangedMachineProfile();
  return { refused: null };
}
// The profile's own value, with no release channel. Unset is null.
function profileSet(key) {
  const v = M.profileValue(machineProfile(), key);
  return unset(v) ? null : v;
}
export const machineWhy = (key) => machineProfile()?.sizing[key]?.why || null;
// How many runs may hold the test lock at once: DESK_TEST_LOCK_SLOTS when set, else the profile's
// test-lock-slots; anything but a whole number from 1 is 1. with-lock.sh is this rule's shell twin.
export function testLockSlots() {
  const v = String(process.env.DESK_TEST_LOCK_SLOTS || machineValue('test-lock-slots') || '').trim();
  return /^\d+$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
}
// How many runs may hold the light lock at once: §3b "Light lock slots" of the repo whose run asks,
// else the profile's light-lock-slots, else 1; anything but a whole number from 1 is 1. Above 1 only
// while available memory is at or over the spawn gate's start (a gate at 0 is off).
export function lightLockSlots({ avail = availableGiB } = {}) {
  // The row's machine fallback is the profile's light-lock-slots (config-schema.mjs).
  let v = null;
  try { v = configValue('light-lock-slots'); } catch { v = machineValue('light-lock-slots'); /* outside a repo */ }
  v = String(v ?? '').trim();
  const n = /^\d+$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
  if (n === 1) return 1;
  let start = 0;
  try { start = spawnGate().start; } catch { start = spawnGate(null).start; }
  return start > 0 && !(avail() >= start) ? 1 : n;
}

// ---- cost sources --------------------------------------------------------------------------
// One per computer, beside the machine profile: which GitHub repo, Vercel team and AWS profile bill
// each name, across every repo. Read it with costs.mjs's readCosts(costsPath()); a missing file
// reads as no cost sources. costs.mjs is imported only by the `costs` command, so the scripts that
// copy this file on its own need nothing new.
export const costsPath = () => expandHome(process.env.DESK_COSTS ?? join(deskConfigRoot(), 'costs.md'));
// The Claude and Codex logins desk may use, one file per computer beside costs.md: read and change
// it with logins.mjs, which only the `logins` and `subscription` commands import. A missing file is the
// default logins.
export const subscriptionsPath = () => expandHome(process.env.DESK_SUBSCRIPTIONS ?? join(deskConfigRoot(), 'subscriptions.md'));
// Every configured repo: its config file and §0 GitHub repo (the slug's, where the row is unset or
// its config cannot be read). With `tolerant`, a config that cannot be read also carries `unreadable`.
// Held as parseConfigFile is; each call gets a list of its own.
export function configuredRepos(root = deskConfigRoot(), { tolerant = false } = {}) {
  return heldFile(['configured repos', root, tolerant], () => configuredNow(root, tolerant)).slice();
}
function configuredNow(root, tolerant) {
  let slugs = [];
  try { slugs = readdirSync(join(root, 'repos')).sort(); } catch { return []; }
  return slugs.map((slug) => ({ slug, config: join(root, 'repos', slug, 'config.md') }))
    .filter((r) => existsSync(r.config))
    .map((r) => {
      if (tolerant) {
        try { repoConfigValue(r.slug, 'gh-repo', root); } catch (e) {
          return { ...r, ghRepo: r.slug.replace('__', '/'), unreadable: String(e?.message ?? e).split('\n')[0] };
        }
      }
      return { ...r, ghRepo: ghRepoOfSlug(r.slug, root) };
    });
}
// Repo `slug`'s GitHub repo: its §0 GitHub repo, else its slug's (a `none` or unreadable row reads as unset).
export function ghRepoOfSlug(slug, root = deskConfigRoot()) {
  let v = null;
  try { v = repoConfigValue(slug, 'gh-repo', root); } catch { /* unreadable: the slug's */ }
  return v && !isNone(v) ? v : slug.replace('__', '/');
}
// Whether two owner/name values are one GitHub repo, whose name GitHub gives in any case.
export const sameRepo = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

// Where a ticket's Jira Repository field (ticket-facts.mjs `repository`) sends it, matched against each
// configured repo's GitHub repo by its name, or whole where the field is `owner/name`, case aside, and
// failing that against each repo's §0 Other names: null when the field is empty or names this repo;
// {repository, slug, ghRepo, root, otherName} for one other configured repo (root its §2 Primary repo
// root, or null; otherName true where one of its Other names matched); {repository, unknown: true,
// slugs} where no configured repo has that name, or several do. A GitHub repo's own name wins over
// another repo's Other names.
export function repoPlacement(repository, root = deskConfigRoot()) {
  const want = String(repository ?? '').trim().toLowerCase();
  if (!want) return null;
  const names = (g) => {
    const s = String(g ?? '').trim().toLowerCase();
    return !!s && (want.includes('/') ? s === want : s.split('/').pop() === want);
  };
  const self = currentRepo();
  let own = null;
  try { own = configValue('gh-repo'); } catch { /* no config here: the remote decides */ }
  const repos = configuredRepos(root);
  if (names(self.ownerRepo) || names(own) || repos.some((r) => r.slug === self.slug && names(r.ghRepo))) return null;
  // A hit naming this repo is no configured one, so it may carry no ghRepo or config.
  /** @type {{ slug: string, ghRepo?: string, config?: string }[]} */
  let hits = repos.filter((r) => r.slug !== self.slug && names(r.ghRepo));
  let otherName = false;
  if (!hits.length) {
    const selfHit = [...labelsRow('other-names'), ...(self.slug ? labelsRow('other-names', self.slug, root) : [])].some(names);
    hits = repos.filter((r) => r.slug !== self.slug && labelsRow('other-names', r.slug, root).some(names));
    if (selfHit && !hits.length) return null;
    // This repo and another both answer to the name: ambiguous, so `hits` keeps only configured repos.
    if (selfHit) return { repository, unknown: true, slugs: [self.slug ?? own ?? 'this repo', ...hits.map((r) => r.slug)] };
    otherName = true;
  }
  if (hits.length !== 1) return { repository, unknown: true, slugs: hits.map((r) => r.slug) };
  return { repository, slug: hits[0].slug, ghRepo: hits[0].ghRepo, root: repoDirs(hits[0].slug, root).root, otherName };
}

// Where a triage record puts a ticket's code when that is wholly another repo, or null to build it
// here: repoPlacement's answer for that repo, with `why`. Every files_in_scope entry prefixed
// `<repo>: ` with the same name that is not this repo's sends it there, and so does a scope call
// whose choice says to run it in exactly one other configured repo and names this one only as where
// it is taken from. Entries in this repo and another build here. Prefixes naming no configured repo
// give {unknown: true, names, why}.
// A files_in_scope entry's place: { name, p } where its `<repo>: ` prefix names a repo other than this
// one (p: repoPlacement's answer), else { path } in this repo, with a prefix naming this repo taken off.
// A prefix that is a path's, with a slash or a file extension, and no configured repo's is kept.
export function scopeEntry(f, root = deskConfigRoot()) {
  const m = String(f).match(/^\s*([A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?):\s+(?=\S)/);
  const p = m ? repoPlacement(m[1], root) : null;
  if (p && !(p.unknown && /\/|\.\w{1,5}$/.test(m[1]))) return { name: m[1], p };
  return { path: m && !p ? String(f).slice(m[0].length) : String(f) };
}

export function triagePlacement(rec, root = deskConfigRoot()) {
  if (!rec || typeof rec !== 'object') return null;
  // Each entry's repo: null for this one (scopeEntry).
  const repoOf = (f) => { const e = scopeEntry(f, root); return e.p ? e : null; };
  const files = (Array.isArray(rec.files_in_scope) ? rec.files_in_scope : []).map(String).filter((f) => f.trim());
  const away = files.map(repoOf).filter(Boolean);
  if (away.length && away.length < files.length) return null;
  if (away.length) {
    const names = [...new Set(away.map((a) => a.name))];
    const unknown = [...new Map(away.filter((a) => a.p.unknown).map((a) => [a.name, a.p.slugs])).entries()];
    const slugs = new Set(away.filter((a) => !a.p.unknown).map((a) => a.p.slug));
    if (!unknown.length && slugs.size === 1) return { ...away[0].p, why: `its files in scope are all in ${away[0].p.ghRepo}` };
    const isWhat = ([n, s]) => `${n} is ${s.length ? `the name of ${s.length} repos configured on this computer (${s.join(', ')})` : 'no repo configured on this computer'}`;
    return { unknown: true, names, why: unknown.length
      ? `its files in scope are all in ${names.join(', ')}, and ${unknown.map(isWhat).join('; ')}`
      : `its files in scope are all in other repos, split across ${names.join(', ')}` };
  }
  const calls = (Array.isArray(rec.decided) ? rec.decided : []).filter((d) => d?.category === 'scope' && typeof d.chose === 'string' && /\b(run|runs|running|batch)\b/i.test(d.chose));
  if (!calls.length) return null;
  const self = currentRepo();
  let own = null;
  try { own = configValue('gh-repo'); } catch { /* no config here: the remote decides */ }
  const repos = configuredRepos(root);
  const namesOf = (slug, gh) => [slug?.split('__').slice(1).join('__'), gh, String(gh ?? '').split('/').pop()].filter(Boolean);
  const selfNames = [...namesOf(self.slug, self.ownerRepo), ...(own ? namesOf(null, own) : [])];
  const named = (text, names) => names.some((n) => new RegExp(`(?<![\\w.-])${escapeRe(n)}(?![\\w-])`, 'i').test(text));
  for (const d of calls) {
    const fromSelf = new RegExp(`\\bfrom\\s+(?:this\\s+|the\\s+)?(?:${selfNames.map(escapeRe).join('|')})(?![\\w-])`, 'gi');
    if (selfNames.length && named(d.chose.replace(fromSelf, ''), selfNames)) continue;
    const hits = repos.filter((r) => r.slug !== self.slug && !selfNames.some((n) => sameRepo(n, r.ghRepo)) && named(d.chose, namesOf(r.slug, r.ghRepo)));
    if (hits.length !== 1) continue;
    const p = repoPlacement(hits[0].ghRepo, root);
    if (p && !p.unknown) return { ...p, why: `triage decided to run it in ${p.ghRepo} ("${d.chose.trim()}")` };
  }
  return null;
}

// Admits `key` into the other configured repo `p` (repoPlacement's answer) by intake.mjs admit, run in
// that repo's checkout with nothing of this repo's in its environment: {ok, line} or {ok: false, why, cmd},
// with `busy` true when that repo's intake was running, so nothing there refused it, and `limited` true when a
// usage limit stopped its triage. `why` is intake's own `not admitted KEY: ..` line where it printed one.
// With `untilRelease` it is admitted there held until its release (intake.mjs admit --until-release), and
// with `approvedLaneC` on the person's approval of a lane C ticket (--approved-lane-c), which is checked there.
export function admitInRepo(p, key, { by, untilRelease = false, approvedLaneC = false }) {
  const intake = join(runBin(), 'intake.mjs');
  const flags = [...(untilRelease ? ['--until-release'] : []), ...(approvedLaneC ? ['--approved-lane-c'] : [])];
  // This repo's copy is dropped once the admit is made, so it does not refuse it (batches.mjs belongsElsewhere).
  const from = currentRepo().slug ?? '';
  const cmd = `cd ${p.root ?? `<${p.ghRepo}'s checkout>`} && DESK_ADMIT_FROM=${from} node ${join(binDir(), 'intake.mjs')} ${['admit', key, '--by', by, ...flags].join(' ')}`;
  if (!p.root || !existsSync(p.root)) return { ok: false, why: `${p.ghRepo}'s checkout (its config §2 Primary repo root) is ${p.root ? `not at ${p.root}` : 'unset'}`, cmd };
  const env = childRepoEnv(p.root, { drop: ['DESK_AUTOPILOT_STATE', 'AUTOPILOT_WRITE_QUEUE'] });
  Object.assign(env, { DESK_SLUG: p.slug ?? slugOf(p.ghRepo), DESK_REPO_ROOT: p.root, DESK_ADMIT_FROM: from });
  const x = spawnSync(process.execPath, [intake, 'admit', key, '--by', by, '--json', '--assign', 'no', ...flags], { cwd: p.root, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  const r = admitResult(x, key, `${p.ghRepo}'s intake is busy`);
  return r.ok ? r : { ...r, cmd };
}

// What one `intake.mjs admit KEY --json` run `x` ({status, stdout, stderr, error}) said about `key`:
// {ok, line} or {ok: false, why, busy?, limited?}. The report is the last stdout line that reads as JSON,
// whatever was printed after it; `why` is intake's own `not admitted KEY: ..` line wherever it printed
// one, so a refusal is never only its exit code.
export function admitResult(x, key, busyWhy = 'intake is busy') {
  const said = String(x.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  let out = null;
  for (const l of [...said].reverse()) {
    if (!l.startsWith('{')) continue;
    try { out = JSON.parse(l); break; } catch { /* not the report */ }
  }
  // The summary names every ticket and gives no reason, so it is never read as one.
  const told = (out?.lines ?? said.filter((l) => !l.startsWith('{'))).filter((l) => !l.startsWith('summary: '));
  const mine = told.filter((l) => l.includes(key));
  if (x.status === 0 && out?.admitted?.includes(key)) return { ok: true, line: mine.find((l) => /^admitted /.test(l)) ?? `admitted ${key}` };
  // An epic is admitted there as its own feature batch, listed under `epics`, not `admitted`.
  if (x.status === 0 && out?.epics?.includes(key)) return { ok: true, line: `started epic ${key}'s feature batch` };
  // Already in one of that repo's batches (its own intake, or a person, admitted it there first).
  const there = mine.find((l) => l.startsWith(`${key} is already in batch `));
  if (x.status === 0 && there) return { ok: true, line: there };
  const errLines = String(x.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const refusal = [...mine, ...errLines].findLast((l) => l.startsWith(`not admitted ${key}:`));
  // A refusal of the whole call (`admits nothing: why`: another base, an unread queue, no supervisor)
  // names no key, so the report's last line stands in before the exit code.
  const whole = told.findLast((l) => /^admits nothing: /.test(l) || /^intake: admits nothing/.test(l));
  const why = refusal ?? out?.error ?? mine.at(-1) ?? whole ?? (x.error?.message || errLines.at(-1) || (out?.lines ?? []).at(-1) || said.filter((l) => !l.startsWith('{')).at(-1) || `intake.mjs exited ${x.status}`);
  // That repo's intake was busy (its lock held past the wait): nothing was refused, so it is tried again.
  if (out?.ran === false && !out.error) return { ok: false, busy: true, why: told.at(-1) ?? busyWhy };
  // A usage limit stopped its triage: nothing was refused, so it is tried again once the limit lifts.
  return { ok: false, why, ...(out?.limited?.includes(key) ? { limited: true } : {}) };
}

// The per-computer files' write: the previous copy kept beside it as <path>.bak, or with `dated` (a
// migration's write) as <path>.bak-<time>, which no later write overwrites.
export function writeWithBackup(path, text, { dated = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const bak = keepBackup(path, { dated });
  writeFileSync(path, text);
  return wroteLine(path, bak);
}
// The previous copy of `path` kept, as writeWithBackup keeps it. -> its path, or null with no file yet
function keepBackup(path, { dated = false } = {}) {
  if (!existsSync(path)) return null;
  const bak = dated ? `${path}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}` : `${path}.bak`;
  copyFileSync(path, bak);
  return bak;
}
const wroteLine = (path, bak) => `wrote ${path}${bak ? ` (previous copy: ${bak})` : ''}`;

// Exact lookup by logical id. Unset (missing row, blank, TODO) is null. The first item only: use
// configValues for rows that hold a list (Required checks, Env files, several commands).
export function configValue(id) {
  const parsed = parseConfig();
  return id === 'suite-weight' ? suiteWeightFrom(parsed).value : configValueIn(parsed, id);
}

// §1 Jira account id, or null where it is unset, `none` or a TODO.
export function personOf(raw = configValue('jira-account-id')) {
  const v = String(raw ?? '').trim().replace(/^`|`$/g, '');
  return v && !isNone(v) && !/^todo\b/i.test(v) ? v : null;
}

// The main checkout a config's repo settings live in: its §2 Primary repo root, else (with `cwd`,
// for the cwd's own repo) the cwd's checkout, else null.
export const configRepoRoot = (parsed, { cwd = true } = {}) => {
  const row = configValueIn(parsed, 'repo-root');
  if (row) return expandHome(row);
  return cwd ? git(currentRepo().dir, 'rev-parse', '--show-toplevel') || null : null;
};

// The main checkout config file `config` names in §2 Primary repo root, or null.
export const configFileRoot = (config) => configRepoRoot(parseConfigFile(config), { cwd: false });

// §4 Suite weight describes the repo's suites, so the repo's committed settings carry it, as
// env.DESK_SUITE_WEIGHT in <root>/.claude/settings.json. -> { value, file } or null when unset.
export function committedSuiteWeight(root) {
  if (!root) return null;
  const file = join(root, '.claude', 'settings.json');
  let v;
  try { v = JSON.parse(readFileSync(file, 'utf8'))?.env?.DESK_SUITE_WEIGHT; }
  catch { return null; } // missing or unreadable: no committed value
  return typeof v === 'string' && v.trim() ? { value: v.trim().toLowerCase(), file } : null;
}

// The committed value wins over the config's row; with neither, `heavy`.
// -> { value, committed: {value, file} | null, row: the config's value | null }
export function suiteWeightIn(parsed, root) {
  const committed = committedSuiteWeight(root);
  const row = repoValueIn(parsed, 'suite-weight')?.trim().toLowerCase() ?? null;
  return { value: committed?.value ?? row ?? 'heavy', committed, row };
}
// suiteWeightIn's value with where it came from, as configValueFrom gives it.
function suiteWeightFrom(parsed) {
  const { value, committed, row } = suiteWeightIn(parsed, configRepoRoot(parsed));
  return { value, source: committed || row != null ? 'repo' : 'default', fromRow: !committed && row != null };
}

function configValueIn(parsed, id) {
  return configValueFrom(parsed, id).value;
}
// configValueIn's value with where it came from: -> { value, source, fromRow }. source is 'repo',
// 'machine' (the profile's fallback, or its cap on memory-ceiling), 'early' (a new behaviour on an
// early machine, behaviours.mjs) or 'unset'; fromRow is whether value
// is the repo row's own first item, so a reader that checks the row's items checks the value.
function configValueFrom(parsed, id, rows = CONFIG_ROWS) {
  const own = repoValueIn(parsed, id, rows);
  if (own != null) {
    const capped = id === 'memory-ceiling' ? machineLimited(own) : null;
    return capped?.limited ? { value: capped.value, source: 'machine', fromRow: false } : { value: own, source: 'repo', fromRow: true };
  }
  const row = B.behaviourOf(id);
  // A repo row of the behaviour registry unset here reads the machine profile's row of the same name.
  const value = MACHINE_FALLBACK[id] ? machineValue(MACHINE_FALLBACK[id]) : row?.where === 'repo' ? profileSet(id) : null;
  const early = value == null && row?.where === 'repo' ? earlyValue(row) : null;
  if (early != null) return { value: early, source: 'early', fromRow: false };
  return { value, source: value != null ? 'machine' : 'unset', fromRow: false };
}

// ---- the release channel and behaviour settings (behaviours.mjs) ----------------------------
// This machine's release channel, from its profile: -> { channel, bad } (behaviours.mjs channelOf).
export const releaseChannel = () => B.channelOf(profileSet(B.CHANNEL_KEY));
// What a registry row unset where it lives reads as from the release channel, or null where it reads
// as its default (the unset row's own reading).
function earlyValue(row) {
  const r = B.resolveBehaviour(row, { channel: releaseChannel().channel });
  return r.source === 'early channel' ? r.value : null;
}
// A registry row's value as set, and where: -> { set, from }. A machine row is set in the machine
// profile; a repo row in the repo config, else in the machine profile's row of the same name. A repo
// row reads the profile alone with no repo config. `parsed` is the repo's config, this repo's unless given.
const behaviourSet = (row, parsed = parseConfig()) => {
  const own = row.where === 'repo' ? repoValueIn(parsed, row.name) : null;
  return own != null ? { set: own, from: 'repo' } : { set: profileSet(row.name), from: 'machine' };
};
const registryRow = (name) => {
  const row = B.behaviourOf(name);
  if (!row) throw new Error(`desk-env: "${name}" is not a behaviour setting (known: ${B.BEHAVIOURS.map((r) => r.name).join(', ')})`);
  return row;
};
// A behaviour's value on this machine and repo, and where it came from: -> { name, value, default,
// source }, source as behaviours.mjs resolveBehaviour names it. `parsed` reads another repo's config.
export function behaviourValue(name, parsed = parseConfig()) {
  const row = registryRow(name);
  return { name, default: row.default, ...B.resolveBehaviour(row, { ...behaviourSet(row, parsed), channel: releaseChannel().channel }) };
}
// A behaviour's value in each configured repo, as `desk-env diff` run there reads it:
// -> [{ slug, ghRepo, name, value, default, source }]
export const repoBehaviours = (name, repos = configuredRepos()) =>
  repos.map((r) => ({ slug: r.slug, ghRepo: r.ghRepo, ...behaviourValue(name, parseConfigFile(r.config)) }));
// A behaviour's value from this machine alone, whatever repo the cwd is: its machine profile row, else
// the release channel, else its default. A repo whose config sets a repo row reads that value instead.
export function machineBehaviour(name) {
  const row = registryRow(name);
  return { name, default: row.default, ...B.resolveBehaviour(row, { set: profileSet(name), from: 'machine', channel: releaseChannel().channel }) };
}
// `desk-env diff`'s rows: the channel, then every registry behaviour, each { name, value, default, source }.
export function behaviourValues() {
  const raw = profileSet(B.CHANNEL_KEY);
  const { channel } = releaseChannel();
  return [{ name: B.CHANNEL_KEY, value: channel, default: B.DEFAULT_CHANNEL, source: raw == null ? 'default' : 'machine config' },
    ...B.BEHAVIOURS.map((r) => behaviourValue(r.name))];
}
// The repo's own row, with no machine fallback. Unset is null.
function repoValueIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const file = parsed.fileRows?.get(id);
  if (file) return table ? file.join('\n') : NO_SLUG_EXPANSION.has(id) ? file[0] : expandSlug(file[0], parsed);
  if (table) return tableItemsIn(parsed, id)?.join('\n') ?? null;
  const e = parsed.sections[section]?.byName[norm(row)];
  if (unset(e?.value)) return null;
  return NO_SLUG_EXPANSION.has(id) ? e.value : expandSlug(e.value, parsed);
}

// The rows the config file holds that still need an answer: declared by the schema, and with no value
// of their own (blank or `TODO`), none from the machine profile and no schema default. A row that
// falls back to the machine profile is answered only by a profile that sets it, whatever its default.
//   -> [{ id, section, label }]
export function unsetRows(parsed = parseConfig()) {
  return ROWS.filter((e) => {
    if (e.kind === 'table') return false;
    const s = parsed.sections[e.section];
    const entry = e.kind === 'perm' ? s?.byKey[norm(e.label)] : s?.byName[norm(e.label)];
    if (!entry || !unset(entry.value)) return false;
    return e.machine ? machineValue(e.machine) == null : !('default' in e);
  }).map(({ id, section, label }) => ({ id, section, label }));
}

// A repo memory ceiling above the machine profile's reads as the machine's.
//   -> { value, repo: GB | null, machine: GB | null, limited }
const gbOf = (v) => { const n = Number(/\d+(\.\d+)?/.exec(String(v ?? ''))?.[0]); return n > 0 ? n : null; };
function machineLimited(own) {
  const repo = gbOf(own);
  const machine = gbOf(machineValue('memory-ceiling-gb'));
  const limited = repo != null && machine != null && repo > machine;
  return { value: limited ? String(machine) : own, repo, machine, limited };
}

// This repo's memory ceiling, and the report line naming whose figure it is. DESK_MEM_CEILING_GB
// overrides; then this repo's row, at most the machine profile's; then the profile's; then 16.
//   -> { gb, line }
export function memoryCeiling() {
  const env = gbOf(process.env.DESK_MEM_CEILING_GB);
  const { repo, machine, limited } = machineLimited(repoValueIn(parseConfig(), 'memory-ceiling'));
  const row = `config §3b "${CONFIG_ROWS['memory-ceiling'].row}"`;
  if (env != null) return { gb: env, line: `memory ceiling ${env}G (DESK_MEM_CEILING_GB)` };
  if (limited) return { gb: machine, line: `memory ceiling ${machine}G, the machine profile's limit (this repo's ${row} says ${repo}G, and a repo may not raise the machine's)` };
  if (repo != null) return { gb: repo, line: `memory ceiling ${repo}G (${row}${machine != null ? `, within the machine's ${machine}G` : ''})` };
  if (machine != null) return { gb: machine, line: `memory ceiling ${machine}G, the machine profile's limit` };
  return { gb: 16, line: `memory ceiling 16G (the default: no ${row} and no machine profile)` };
}

// Every item of a row, one per backtick span, in order. Items are never split on commas: a check
// can be called `Lint, Type Check & Build`. Unset is null; `none` is ['none'] (callers test isNone).
export function configValues(id) {
  return configValuesIn(parseConfig(), id);
}

// A list row's items, lowercased: [] when the row is unset or `none`. Read from this repo's config, or
// from repo `slug`'s (under `root`) where one is given. Throws where the config or the row cannot be read.
const loweredRow = (id, slug = null, root = deskConfigRoot()) =>
  [].concat((slug == null ? configValues(id) : repoConfigValues(slug, id, root)) ?? []).filter((v) => v && !isNone(v)).map((v) => String(v).trim().toLowerCase());
// The same, [] where it cannot be read.
function labelsRow(id, slug = null, root = deskConfigRoot()) {
  try { return loweredRow(id, slug, root); } catch { return []; }
}
// §4 Person-step labels: the labels marking a ticket as a step only the person takes, which holds the
// merge of a ticket it blocks (batch-state.mjs labelPark, personStep).
export function personStepLabels(slug = null) { return labelsRow('person-step-labels', slug); }
// §4 Person-input labels: a step only the person takes that produces something the build reads (a
// fixture, a recorded response, a key), which holds the build of a ticket it blocks.
export function personInputLabels(slug = null) { return labelsRow('person-input-labels', slug); }
// §4 Priorities only you set, lowercased: [] when unset or `none`. A row that cannot be read throws, so
// a caller about to file at a priority stops rather than taking one only the person sets.
export function userOnlyPriorities(slug = null) { return loweredRow('jira-priority-user-only', slug); }
// §4 Refactor labels: the labels marking a ticket as a refactor, which plan-batch sends from a batch on
// a base to the standing batch under §3b "Feature main first". Unset is `refactor`; `none` is none.
export function refactorLabels() {
  let raw = null;
  try { raw = configValues('refactor-labels'); } catch { /* an unreadable config: the default */ }
  return raw == null ? ['refactor'] : labelsRow('refactor-labels');
}
// §4 Ticketless PR label: the label the repo's PR-title gate takes in place of a ticket key (a waiver,
// e.g. `no-jira`), as written. null when the row is unset or `none`.
// This repo's, or repo `slug`'s.
export function ticketlessLabel(slug = null) {
  try {
    const v = slug == null ? configValue('ticketless-label') : repoConfigValue(slug, 'ticketless-label');
    return v && !isNone(v) ? String(v).trim() : null;
  } catch { return null; }
}
// What a PR desk opens for `key` carries at creation where its title holds no ticket key (ticketKind
// reads `key` as anything but a tracker key: a red-base repair, a slug, a work id): §4 Ticketless PR
// label, under §3 pr-edit. -> null (a ticketed key, or no label set) | { label } | { label: null, why }.
export function ticketlessLabelFor(key) {
  return ticketKind(key).kind === 'tracker' ? null : ticketlessWaiver();
}
// §4 Ticketless PR label under §3 pr-edit, for a PR known to carry no key: this repo's, or repo `slug`'s.
// -> null (row unset or none) | { label } | { label: null, why }.
export function ticketlessWaiver(slug = null) {
  const label = ticketlessLabel(slug);
  if (!label) return null;
  let perm = 'no';
  try { perm = slug == null ? permission('pr-edit') : repoPermission(slug, 'pr-edit'); } catch { /* unreadable is no */ }
  return perm === 'yes' ? { label } : { label: null, why: `config §3 ${permissionKey('pr-edit')} is "${perm}", so it opened without §4 Ticketless PR label ${label}` };
}
// `gh pr create` (`create`, its arguments) with `waiver`'s label added (ticketlessWaiver). `run(args)`
// runs gh -> { ok, out }; `opened()` reads the open PR from the same head -> { ok, out }. A create that
// fails is read for a PR it opened before its label step failed; one refused over the label itself is
// tried once without it, so a misnamed row never keeps a PR from opening. Any other failure stands.
// -> { made: run's answer for the create that stands, note: a line to report, or null }.
export function createLabelled(run, create, waiver, opened) {
  if (!waiver?.label) return { made: run(create), note: waiver?.why ?? null };
  const made = run([...create, '--label', waiver.label]);
  if (made.ok) return { made, note: null };
  const last = String(made.out ?? '').trim().split('\n').pop();
  const was = opened();
  if (was.ok && /\/pull\/\d+/.test(was.out)) return { made: { ...was, ok: true }, note: `gh pr create with §4 Ticketless PR label ${waiver.label} failed (${last}), but the PR is open: check it carries the label` };
  if (!/label/i.test(made.out ?? '')) return { made, note: null };
  const plain = run(create);
  return { made: plain, note: plain.ok ? `gh pr create refused §4 Ticketless PR label ${waiver.label} (${last}), so it opened without it: check the row names a label the repo has` : null };
}
// A ticketless PR's title in the repo's conventional form: where §5 PR title is conventional commits
// (`type(scope): …`), a subject that is not one takes `<type>: ` before it. This repo's §5, or repo `slug`'s.
const CONVENTIONAL = /^[a-z]+(\([a-z0-9./_-]+\))?!?: \S/;
export function ticketlessTitle(subject, { type = 'fix', slug = null } = {}) {
  let row = null;
  try { row = slug == null ? configValue('pr-title') : repoConfigValue(slug, 'pr-title'); } catch { /* unset */ }
  const s = String(subject ?? '').trim();
  return /type\(|conventional/i.test(row ?? '') && !CONVENTIONAL.test(s) ? `${type}: ${s}` : s;
}
// §4 Priority proposal labels: patterns for a label proposing a new priority, which a person promotes or
// rejects (priority-proposal.mjs), as written: a pattern is not lowercased, so its groups stay as given.
export function proposalLabelPatterns(slug = null) {
  try { return [].concat((slug == null ? configValues('proposal-labels') : repoConfigValues(slug, 'proposal-labels')) ?? []).filter((v) => v && !isNone(v)).map((v) => String(v).trim()); }
  catch { return []; }
}

// §4 Required fields for an issue type, or for every type with none named: {need: [field id, in rule order],
// malformed: [item that is not `<Type>[, <Type>…]: <field>[, <field>…]`]}. No config reads as no rules. The
// one reader of this row's grammar.
export function requiredFields(type) {
  return requiredFieldsIn(requiredFieldRules(), type);
}
function requiredFieldRules() {
  try { return [].concat(configValues('jira-required-fields') ?? []).filter((r) => r && !isNone(r)); } catch { return []; /* no config: no rules */ }
}

// A table id's rows as `<first cell>: <second cell>`, or the first cell alone when the second is
// blank, a dash or a placeholder. A first cell that is TODO or the "Not mined" placeholder setup
// writes is no row; with no rows left the table is unset (null).
const tableCell = (c) => { const v = (c ?? '').trim(); const m = /^`([^`]*)`$/.exec(v); return (m ? m[1] : v).trim(); };
const placeholder = (v) => unset(v) || /^not mined\b/i.test(v) || /^[-—–]$/.test(v);
function tableItemsIn(parsed, id) {
  const { section, row } = rowFor(id);
  const items = (parsed.tables?.[`${section}/${norm(row)}`] ?? [])
    .map((cells) => [tableCell(cells[0]), tableCell(cells[1])])
    .filter(([a]) => !placeholder(a))
    .map(([a, d]) => (placeholder(d) ? a : `${a}: ${d}`));
  return items.length ? items : null;
}

// A row's set items as the file has them, before configValuesIn refuses any: -> [item] or null.
function rowSpansIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const file = parsed.fileRows?.get(id);
  if (file) return table || NO_SLUG_EXPANSION.has(id) ? file : file.map((x) => expandSlug(x, parsed));
  if (table) return tableItemsIn(parsed, id);
  const e = parsed.sections[section]?.byName[norm(row)];
  return !e || unset(e.value) ? null : e.items.filter((x) => !unset(x)).map((x) => expandSlug(x, parsed));
}
function configValuesIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const items = rowSpansIn(parsed, id, rows);
  if (table || !items) return items;
  // `none` beside other items is a note written in backticks: every span is an item, so the note
  // would be read as a command or check. Refuse rather than guess which one was meant.
  if (mixesNone(items)) {
    throw new DeskConfigError(
      `desk: config §${section} "${row}" mixes \`none\` with other items (${items.join(' | ')}) in ${parsed.path || configPathHint()}. ` +
        '`none` must stand alone: move the note out of backticks, e.g. `none` (the note in plain text). Refusing to guess.',
    );
  }
  return items;
}
// The preview-build slot (leases.mjs preview-build, one pool per §4 Vercel team, sized by the machine's
// preview-build-slots row, default 1): a push that starts a preview build takes it first, so builds on
// a shared builder never run at once and kill each other. It has no owner, since the build runs on
// Vercel after the pusher exits, and lapses after PREVIEW_TTL_S unless released. It is labelled by
// previewLabel, and taking it again under the same label renews that unit (leases.mjs sameHolder), so
// all of one PR's builds hold one unit. Null where §4 Vercel names no team (unset, TODO or none).
export const PREVIEW_TTL_S = 1200;
// How long `desk-env preview-slot` waits by default for the build in flight.
export const PREVIEW_WAIT_S = 600;
// A preview-build unit's label: `<owner/repo>#<PR>` once the PR exists, `<owner/repo>@<branch>` before.
export const previewLabel = (repo, { pr = null, branch = '' } = {}) => (pr != null && pr !== '' ? `${repo}#${pr}` : `${repo}@${branch}`);
export function previewTeam() {
  let v;
  try { v = configValues('vercel'); } catch { return null; }
  const team = [].concat(v ?? [])[0];
  return !team || isNone(v) || /^TODO\b/.test(String(team)) ? null : String(team).trim();
}
export function previewSlotArgs(label, wait) {
  const team = previewTeam();
  return team && ['acquire', 'preview-build', team, '--ttl', String(PREVIEW_TTL_S), '--wait', String(wait), '--no-owner', '--label', label];
}

// §4 Command prefix, '' with the row unset or `none`.
export function commandPrefix() {
  const pre = configValue('command-prefix');
  return pre && !isNone(pre) ? pre.trim() : '';
}

// key=value pairs, as the §4 Clean review verdict row writes them.
export function pairs(text) {
  return Object.fromEntries([...String(text ?? '').matchAll(/([a-z0-9_]+)=(\S+)/gi)].map((m) => [m[1], m[2]]));
}

// Whether a §4 Local review command item posts a desk-review verdict marker: /desk-review does, and a
// review skill the repo ships does where its SKILL.md names the marker.
export function postsVerdict(item, root) {
  const name = /^\/([\w-]+)(?=\s|$)/.exec(String(item ?? '').trim())?.[1];
  if (!name) return false;
  if (name === 'desk-review') return true;
  return ['.agents', '.claude'].some((d) => {
    try { return readFileSync(join(root, d, 'skills', name, 'SKILL.md'), 'utf8').includes('desk-review:verdict'); } catch { return false; }
  });
}

// The review to run and post, under §4 Local review command (`rows`, its items) and §4 Clean review
// verdict (`clean`): { run, clash }. A verdict row in counts form reads only a desk-review verdict
// marker, so with no item that posts one `run` is /desk-review and `clash` says the rows contradict
// each other. `run` is `none` with no review, and null with the row unset.
export function reviewPlan(rows, clean, root) {
  const items = [].concat(rows ?? []);
  if (!items.length) return { run: null, clash: null };
  if (isNone(items) || !Object.keys(pairs(clean)).length) return { run: items[0], clash: null };
  const posting = items.find((x) => postsVerdict(x, root));
  if (posting) return { run: posting, clash: null };
  return {
    run: '/desk-review',
    clash: `config §4 Local review command (${items.map((x) => `\`${x}\``).join(' ')}) and §4 Clean review verdict (\`${clean}\`) contradict each other: that verdict reads only a desk-review verdict marker, and that command posts none, so workers run /desk-review in its place. Run /desk-setup to set §4 Local review command to /desk-review`,
  };
}

// The lock a §4 command row's items take under with-lock.sh; every other row runs `nolock`.
export const LOCK_OF = { 'test-cmd': 'test', 'related-test-cmd': 'test', 'integration-cmd': 'test', 'typecheck-cmd': 'tsc', 'lint-cmd': 'tsc', 'related-lint-cmd': 'tsc', 'e2e-cmd': 'browser', 'storybook-cmd': 'browser' };
// Rows a worker runs only under their lock, never bare. A type-aware lint is as heavy as a typecheck.
export const LOCK_ONLY = new Set(['storybook-cmd', 'lint-cmd', 'related-lint-cmd']);
export const lockFor = (id) => LOCK_OF[id] ?? 'nolock';
// The linters a worker runs as a node_modules binary, only under `with-lock.sh tsc`: worker-settings.mjs
// allows them there, and slot-lease.mjs gives each run a `lint` slot.
export const LINT_BINS = Object.freeze(['eslint', 'biome', 'oxlint', 'stylelint']);

// The §4 command rows a worker may run (migrate and seed only against a per-ticket database). Its
// settings allow each item as the exact configured command, so an item must be one plain command.
export const WORKER_COMMAND_IDS = ['install-cmd', 'dev-cmd', 'typecheck-cmd', 'lint-cmd', 'related-lint-cmd', 'test-cmd', 'related-test-cmd', 'integration-cmd', 'e2e-cmd', 'storybook-cmd', 'build-cmd', 'codegen-cmd', 'format-cmd', 'agents-sync',
  'merged-tree-check-cmd', 'pr-description-checks', 'db-migrate-cmd', 'seed-cmd'];
// Never allowed even as the exact configured command: a prefix rule for `rm -rf build` also matches
// `rm -rf build /`, and a shell, fetcher or privilege tool is an allow-everything. git, gh and docker
// have their own rules.
export const NO_EXACT = new Set(['rm', 'sudo', 'doas', 'curl', 'wget', 'eval', 'exec', 'xargs', 'env', 'git', 'gh', 'docker',
  'cd', 'source', '.', 'sh', 'bash', 'zsh', 'dash', 'fish', 'nohup', 'time', 'timeout', 'npx', 'pnpx', 'bunx', 'uvx']);
// The one shell form a toolchain item may take: `bash|sh <repo-relative .sh path>`, no flags. It runs a
// file in the worktree, the same exposure as `pnpm test`; a flag or command string (`bash -c`) never matches.
export const SHELL_SCRIPT = /^(bash|sh) (?![-/])(?!(.*\/)?\.\.(\/|$))[A-Za-z0-9._/-]+\.sh$/;
// Why a command item's command (parseCommandItem's cmd) can never be allow-listed, or null when it can.
export function commandItemProblem(cmd) {
  if (/&&|\|\||[;|<>`]|\$\(/.test(cmd) || /^\s*\w+=/.test(cmd)) return 'is a compound or env-prefixed shell command — not allow-listed; write it as `<dir>: <command>`, or put it in a script run as `bash <path>.sh`';
  const bin = cmd.split(/\s+/)[0];
  if (NO_EXACT.has(bin) && !SHELL_SCRIPT.test(cmd)) return `starts with ${bin}, which is never allow-listed`;
  return null;
}
// The same for a §4 Timezone tests item, read whole: its form and zone first, then its command.
export function tzItemProblem(item) {
  const tz = parseTzItem(item);
  return tz ? commandItemProblem(tz.cmd) : TZ_ITEM_REFUSED;
}

// env -> config -> fallback. Identity-shaped values have no fallback and fail loudly.
/** @param {{ env?: string, id?: string, fallback?: any, identity?: boolean }} opts */
export function resolve({ env, id, fallback, identity = false }) {
  const fromEnv = env ? process.env[env] : undefined;
  if (!unset(fromEnv)) return expandHome(fromEnv);
  const fromCfg = id ? configValue(id) : null;
  if (fromCfg != null) return expandHome(fromCfg);
  if (!identity && fallback !== undefined) return typeof fallback === 'function' ? fallback() : fallback;
  const where = parseConfig().exists ? configPathHint() : `${configPathHint()} (missing)`;
  const r = id ? CONFIG_ROWS[id] : null;
  throw new DeskConfigError(
    `desk: ${r ? `"${r.row}"` : env} is not set. Set ${env ? `$${env} or ` : ''}` +
      `${r ? `config §${r.section} "${r.row}"` : 'it'} in ${where} — run /desk-setup. Refusing to guess.`,
  );
}

// §3 is an allowlist, matched by exact key: a missing row, a blank, a TODO or anything unrecognised
// is a `no`. An id this file does not know is a bug in the caller, so it throws. With no config at
// all it throws NoRepoConfigError: an unread grant is not a refusal.
export function permission(id) {
  const parsed = parseConfig();
  if (!parsed.exists) {
    throw new NoRepoConfigError(`desk: no repo config found at ${configPathHint()}, so permission "${id}" cannot be read. Run inside the repo, or /desk-setup.`);
  }
  return permissionIn(parsed, id);
}
// Another repo's §3 row, by slug, read as permission() reads this repo's: no config is a `no`.
export const repoPermission = (slug, id, root = deskConfigRoot()) => permissionIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);
// Another repo's §3 row as permissionOrUnset reads this repo's: null unset, and with no config.
export const repoPermissionOrUnset = (slug, id, root = deskConfigRoot()) => permissionOrUnset(id, parseConfigFile(join(root, 'repos', slug, 'config.md')));
// Whether a §3 row is absent from a config that exists: never asked, so it reads as `no`, and
// /desk-update asks it (drift names it MISSING). A blank or TODO row is present: /desk-setup's to set.
const rowMissing = (parsed, id) => parsed.exists && !parsed.sections?.['3']?.byKey[norm(PERMISSION_KEYS[id] ?? id)];
export const permissionMissing = (id) => rowMissing(parseConfig(), id);
// Another repo's, by slug; false with no config.
export const repoPermissionUnset = (slug, id, root = deskConfigRoot()) => rowMissing(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);
// Whether <base> already holds all <head> has: merging head into base changes base's tree in nothing.
// A squash or rebase merge leaves no ancestry, so this is the test that it landed. `git` is
// (...args) -> {ok, out}.
export function baseHolds(git, base, head) {
  const baseTree = git('rev-parse', `${base}^{tree}`);
  const tree = git('merge-tree', '--write-tree', base, head);
  return baseTree.ok && tree.ok && tree.out.split('\n')[0] === baseTree.out;
}
function permissionIn(parsed, id) {
  const key = PERMISSION_KEYS[id];
  if (!key) throw new Error(`desk-env: unknown permission id "${id}" (known: ${Object.keys(PERMISSION_KEYS).join(', ')})`);
  const v = parsed.sections?.['3']?.byKey[norm(key)]?.value;
  if (unset(v)) return 'no';
  return permValue(key, v);
}
// Tri-state for guard rows, where "unset" must mean the strict default rather than `no`:
// returns yes|ask|no|never|stop, or null when the row is missing, blank or TODO. A value it cannot
// read is a `no`, as in permission(): a typo must never borrow the unset default.
export function permissionOrUnset(id, parsed) {
  const key = PERMISSION_KEYS[id];
  if (!key) throw new Error(`desk-env: unknown permission id "${id}" (known: ${Object.keys(PERMISSION_KEYS).join(', ')})`);
  const v = (parsed ?? parseConfig()).sections?.['3']?.byKey[norm(key)]?.value;
  if (unset(v)) return null;
  return permValue(key, v);
}
export const permissionKey = (id) => PERMISSION_KEYS[id];

// The merge driver holding <state>/merge-driver.lock.d: its pid while that process lives (one another
// user owns counts), 'starting' for a lock made under a minute ago that has no pid yet, else null.
// A PR out of draft ends the batch's merge driver's idle pause: it reads <state>/merge-driver/wake's
// time between sleeps. A write that fails costs at most the driver's longest pause.
export function wakeMergeDriver(state = stateDir()) {
  try { mkdirSync(join(state, 'merge-driver'), { recursive: true }); writeFileSync(join(state, 'merge-driver', 'wake'), `${Date.now()}\n`); } catch { /* see above */ }
}
// `lock` is the lock's path under the state folder: a batch's own, or REPO_DRIVER_LOCK, which the repo's
// one driver (merge-driver.sh --all-batches) holds under the standing batch's state, or the one batch's
// a tick names.
export const REPO_DRIVER_LOCK = join('merge-driver', 'repo.lock.d');
export function mergeDriverHolder(state, lock = 'merge-driver.lock.d') {
  const d = join(state, lock);
  if (!existsSync(d)) return null;
  const pid = Number((() => { try { return readFileSync(join(d, 'pid'), 'utf8').trim(); } catch { return ''; } })());
  if (pid) { try { process.kill(pid, 0); return pid; } catch (e) { return e.code === 'EPERM' ? pid : null; } }
  try { return Date.now() - statSync(d).mtimeMs < 60_000 ? 'starting' : null; } catch { return null; }
}
// The driver that merges for the batch at `state` of repo `slug`: its own, else the repo's one.
export const batchDriverHolder = (slug, state) => mergeDriverHolder(state) ?? (slug ? mergeDriverHolder(batchPaths(slug, null).state, REPO_DRIVER_LOCK) : null);
// The command that releases a held ticket by hand, as the merge driver releases one whose blockers
// merged. `queue` is how the caller names queue.mjs.
export const releaseCommand = (key, queue = 'queue.mjs') => `${queue} set ${key} state=triaged park=null held_by=null, then ${queue} front ${key}`;

// A standing class's answer (standing.mjs answerOf): its config §3 standing-<class> row, else the rows
// it read before. `parsed` is a config read (parseConfig): another repo's for desk-q.
//   -> { answer: yes|tap|ask|no, by: row|legacy|default, why }
export function standingAnswer(cls, parsed = parseConfig()) {
  const raw = (id) => parsed.sections?.['3']?.byKey[norm(PERMISSION_KEYS[id])]?.value;
  return standingAnswerOf(cls, { orUnset: (id) => permissionOrUnset(id, parsed), refused: (id) => !unset(raw(id)) && !!permRefused(PERMISSION_KEYS[id], raw(id)) });
}
// The class's answer as a reader of its older §3 row takes it: yes, ask or no (tap reads as ask).
export const classPerm = (cls, parsed) => standingPermOf(standingAnswer(cls, parsed));
// The §3 key that decides the class, for a message naming it: its standing row where set, else the
// row it read before (the first, for merge).
export const classKey = (cls, parsed) => {
  const c = STANDING_CLASSES[cls];
  return permissionKey(standingAnswer(cls, parsed).by === 'row' || !c.legacy ? c.row : c.legacy[0]);
};
// Another repo's, by slug.
export const repoClassPerm = (slug, cls, root = deskConfigRoot()) => classPerm(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));
export const repoClassKey = (slug, cls, root = deskConfigRoot()) => classKey(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));
export const repoStandingAnswer = (slug, cls, root = deskConfigRoot()) => standingAnswer(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));

// Whether a batch's green PRs merge without the person: the merge class's standing answer.
//   yes  `config`: config §3 standing-merge is yes, or, unset, autopilot-merge and pr-merge-green are both yes
//   tap  `batch`: the merge driver runs, and merges a PR only at the head and into the target the batch's
//        tap approved (standing.mjs approvalCovers); one it does not cover is put to the person as one
//        item for the batch. Unset, both rows `yes` or `ask` with merging approved at Stage 3 reads so:
//        that approval named no head, so the first ready PRs are asked once with their heads shown.
//   ask, no  null: the person merges.
// The approval lasts one batch: queue.mjs init starts the next without it. `why` names the rows, and how
// the batch answered. `orUnset` reads a row as permissionOrUnset does: another repo's for desk-q.
//   -> { by: 'config' | 'batch' | null, why }
export function mergeGrant(q = readQueueOrNull(), orUnset = (id) => permissionOrUnset(id)) {
  const a = standingAnswerOf('merge', { orUnset });
  const pinned = ' (each PR at the head and into the target the batch\'s tap approved)';
  if (a.answer === 'yes') return { by: 'config', why: a.why };
  if (a.answer === 'tap') return { by: 'batch', why: `${a.why}${pinned}` };
  if (a.answer === 'no' || a.by === 'row') return { by: null, why: a.why };
  const asked = a.why;
  const m = q?.approved?.merge;
  if (m === true || (m && typeof m === 'object')) return { by: 'batch', why: `${asked}, and merging was approved for this batch${pinned}` };
  return { by: null, why: `${asked}${m === false ? ', and merging was declined for this batch at Stage 3' : ' with no batch approval'}` };
}
// The same grant with what one yes would change: `state` is 'config' or 'batch' where the batch's green PRs
// merge already, 'ask' where a batch grant would let them, 'off' where the config never does. `why` is
// mergeGrant's.
export function mergeGrantState(q, orUnset) {
  const now = mergeGrant(q, orUnset);
  if (now.by) return { state: now.by, why: now.why };
  return { state: mergeGrant({ ...q, approved: { ...(q?.approved ?? {}), merge: true } }, orUnset).by ? 'ask' : 'off', why: now.why };
}

// The value a row's reader here falls back to when the row is unset: its schema entry's default.
const rowDefault = (id) => ROWS.find((e) => e.id === id).default;

// The §3b spend guards, each read by parseBudget (config-schema.mjs).
export const workerBudget = () => parseBudget(resolve({ env: 'AUTOPILOT_BUDGET_USD', id: 'worker-budget', fallback: rowDefault('worker-budget') }), 'the per-worker budget');
export const BATCH_BUDGET_LABEL = 'the batch budget';
// $AUTOPILOT_BATCH_BUDGET_USD, else config §3b (`slug`'s repo's where given, else this repo's), else the default.
export const batchBudgetRaw = (slug = null) => (slug == null
  ? resolve({ env: 'AUTOPILOT_BATCH_BUDGET_USD', id: 'batch-budget', fallback: rowDefault('batch-budget') })
  : resolve({ env: 'AUTOPILOT_BATCH_BUDGET_USD', fallback: () => repoConfigValue(slug, 'batch-budget') ?? rowDefault('batch-budget') }));
export const batchBudget = () => parseBudget(batchBudgetRaw(), BATCH_BUDGET_LABEL);
// The budget a batch runs under, as the pass weighs it: {raw, label}, its queue's `budget_usd`, else `raw()`.
export const batchBudgetOf = (queue, raw = batchBudgetRaw) => (queue?.budget_usd != null
  ? { raw: queue.budget_usd, label: "the queue's budget_usd" } : { raw: raw(), label: BATCH_BUDGET_LABEL });

// §3b Worker models, Worker location and Phase 0 levers, each read by its grammar in config-schema.mjs.
export const workerModels = () => parseWorkerModels(resolve({ id: 'worker-models', fallback: rowDefault('worker-models') }));
export const workerLocation = () => parseWorkerLocation(resolve({ id: 'worker-location', fallback: rowDefault('worker-location') }));
// The local share of a `cloud local=<n>%` row: n; 0 at `local` or plain `cloud`.
export const workerLocalShare = () => parseLocalShare(resolve({ id: 'worker-location', fallback: rowDefault('worker-location') }));
// §3b "Cloud environment" (config-schema.mjs parseCloudEnv): null where unset or `none`.
export const cloudEnvironment = () => parseCloudEnv(resolve({ id: 'cloud-env', fallback: rowDefault('cloud-env') }));
// The other configured repos at Worker location `cloud` whose §3b "Cloud environment" names environment
// `id`, or any of ids `id`, by GitHub repo: each would read the other's variables. `self` is this repo's, left out case aside,
// as GitHub names are (slugOf). A repo whose rows do not parse is left out too.
/** @param {string | string[] | null | undefined} id @param {{ self?: string | null, root?: string }} [opts] */
export function cloudEnvSharers(id, { self, root = deskConfigRoot() } = {}) {
  const mine = [id].flat().filter(Boolean);
  if (!mine.length) return [];
  const me = String(self ?? '').toLowerCase();
  return configuredRepos(root).filter((r) => String(r.ghRepo).toLowerCase() !== me).flatMap((r) => {
    try {
      if (parseWorkerLocation(repoConfigValue(r.slug, 'worker-location', root) ?? 'local') !== 'cloud') return [];
      const theirs = parseCloudEnv(repoConfigValue(r.slug, 'cloud-env', root))?.ids ?? [];
      return theirs.some((x) => mine.includes(x)) ? [r.ghRepo] : [];
    } catch { return []; }
  });
}
// §3b "Cloud sessions at once": how many of a batch's tickets may run in a cloud session together, apart
// from its local worker slots. A value that is not a whole number starts none, rather than lifting the limit.
//   -> { n, bad }   bad says why n is 0 for an unreadable row, else null
export function cloudSessions(raw = configValue('cloud-sessions')) {
  const s = String(raw ?? '').trim();
  if (!s || /^todo$/i.test(s)) return { n: Number(rowDefault('cloud-sessions')), bad: null };
  if (/^\d+$/.test(s)) return { n: Number(s), bad: null };
  return { n: 0, bad: `config §3b "${CONFIG_ROWS['cloud-sessions'].row}" is "${s}": want a whole number, so no cloud session starts until it is fixed` };
}
// The levers row's items, or null with no row or no config.
const leverItems = () => {
  try { return configValues('levers'); } catch (e) { if (e instanceof NoRepoConfigError) return null; throw e; }
};
// A worker reads its ticket's pin (lever-pin.mjs), which spawn-worker.sh exports as DESK_LEVERS
// (`none` for an empty set), not the row; with DESK_LEVERS unset the row stands.
export function levers(env = process.env) {
  return parseLevers(env.DESK_LEVERS != null ? [env.DESK_LEVERS] : leverItems());
}
export const leverOn = (name, l = levers()) => l.on.includes(name);
// The arm a lever with more than two arms runs on for this worker: its value in DESK_LEVER_VALUES
// (`<lever>=<value>`, space-separated), which spawn-worker.sh exports from the ticket's pin; null
// where it carries none for `name`.
export function leverValue(name, env = process.env) {
  for (const w of String(env.DESK_LEVER_VALUES ?? '').split(/\s+/)) {
    const i = w.indexOf('=');
    if (i > 0 && w.slice(0, i) === name && w.length > i + 1) return w.slice(i + 1);
  }
  return null;
}
// The model a model lever (lever-registry.mjs `model`) drew for this worker: its value in
// DESK_LEVER_VALUES, or null on its baseline (`config`, the §3b model stands) or with none.
export function leverModel(name, env = process.env) {
  const v = leverValue(name, env);
  return v && v !== MODEL_BASELINE ? v : null;
}
// lever-part: model finder start
// The model desk-review's Claude finder seats run on (`desk-env model finder`): the alias the
// finder-model lever drew for this ticket, else §3b Worker models' `finder=`, null when unset. The row
// is parsed either way, so a malformed one is refused on every arm. A drawn value that is no Agent
// tool alias is not passed on. A pin from when the lever had two arms has it on with no value: the
// model its on arm meant.
export function finderModel(env = process.env) {
  const { finder = null } = workerModels();
  const drew = leverModel('finder-model', env)
    ?? (leverValue('finder-model', env) == null && leverOn('finder-model', levers(env)) ? legacyModelValue('finder-model', 'on') : null);
  return drew && ALIAS.test(drew) ? drew : finder;
}
// lever-part: model finder end

// Where each lever's state comes from: `pinned` (named in the row, or in this ticket's pin), `auto`
// (the row reads `auto` and does not name it) or `off`. `from` is `pin` inside a pinned worker, else
// `row`; `row` is the row as written, null when unset.
// `arms` is the arms the row names for each lever's trial (`trial:<lever>=<arm>,…`), unchecked.
//   -> { from, row, states: { <lever>: 'pinned' | 'auto' | 'off' }, trial: [lever], arms: { <lever>: [arm] }, unknown, invalid }
export function leverStates(env = process.env) {
  const pin = env.DESK_LEVERS != null;
  const items = pin ? [env.DESK_LEVERS] : leverItems();
  const r = leverRow(items);
  const off = pin || r.invalid;
  return { from: pin ? 'pin' : 'row', row: items?.length ? items.join(' ') : null, states: statesOfRow(r, { auto: !pin }), trial: off ? [] : r.trial, arms: off ? {} : r.arms, unknown: r.unknown, invalid: r.invalid };
}
// Each lever's state from a parsed levers row (`leverRow`): `auto: false` reads a pin, where `auto`
// never applies. `rowStates` is the same for any repo's row items, as the evaluation reads them.
const statesOfRow = (r, { auto = true } = {}) =>
  Object.fromEntries(LEVERS.map((n) => [n, r.on.includes(n) ? 'pinned' : auto && r.auto && !r.invalid ? 'auto' : 'off']));
export const rowStates = (items) => statesOfRow(leverRow(items));
// The quality-risk levers a repo's row enrols in its trials (`trial:<lever>` beside `auto`), as levers-auto.mjs reads them.
export const rowTrial = (items) => { const r = leverRow(items); return r.invalid ? [] : r.trial; };
// The arms a repo's row names for each lever's trial, unchecked (lever-registry.mjs trialArms checks them).
export const rowArms = (items) => { const r = leverRow(items); return r.invalid ? {} : r.arms; };
// A slug's name without its owner: the part after the first `__`, or the slug with none.
export const shortName = (slug) => slug.split('__').slice(1).join('__') || slug;
// A configured repo's directories from its own config: §2 Repo root, and §2 Worktrees directory, else
// `<repo root>-worktrees` beside the root. Each is trimmed, home-expanded and without a trailing slash,
// and null where unset or `none`.
export function repoDirs(slug, root = deskConfigRoot()) {
  const dir = (id) => {
    const v = repoConfigValue(slug, id, root);
    return v && !isNone(v) ? String(expandHome(String(v).trim())).replace(/\/+$/, '') || null : null;
  };
  const repo = dir('repo-root');
  return { root: repo, worktrees: dir('worktrees-dir') ?? (repo ? `${repo}-worktrees` : null) };
}
// Each slug's name as desk-q shows it: the part after the owner, or owner/name where two repos share it.
export function shownNames(slugs) {
  const short = slugs.map(shortName);
  return slugs.map((s, i) => (short.filter((n) => n === short[i]).length > 1 ? s.replace('__', '/') : short[i]));
}
// A function giving a slug's name as shownNames has it among `slugs`, or without its owner where it is not one of them.
export function namesAmong(slugs) {
  const shown = shownNames(slugs);
  return (slug) => shown[slugs.indexOf(slug)] ?? shortName(slug);
}
// The configured repos as the rows desk-q-model.mjs resolveRepo picks from, without reading a queue.
export function namedRepos(root = deskConfigRoot()) {
  const repos = configuredRepos(root), names = shownNames(repos.map((r) => r.slug));
  return repos.map(({ slug, ghRepo }, i) => ({ slug, ghRepo, name: names[i], word: names[i], id: slug, batch: null }));
}
// The calendar day of `ms` in time zone `tz`, as YYYY-MM-DD: the levers' evaluation and view key days by it.
// One formatter per zone, since making one costs far more than formatting with it.
const dayFormats = new Map();
export const localDay = (ms, tz) => {
  const key = tz ?? '';
  if (!dayFormats.has(key)) dayFormats.set(key, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return dayFormats.get(key).format(new Date(ms));
};

// The machine-wide freeze: while ~/.desk-autopilot/levers.freeze exists, every trial in every repo is
// stopped. `leversFrozen` is { at, reason } from the file, or null with no file; a file it cannot parse
// is still a freeze, dated by its mtime.
export const freezeFile = () => join(HOME, '.desk-autopilot', 'levers.freeze');
export function leversFrozen(file = freezeFile()) {
  let body;
  try { body = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { const j = JSON.parse(body); if (j && typeof j === 'object' && j.at) return { at: j.at, reason: j.reason ?? null }; } catch { /* dated below */ }
  return { at: statSync(file).mtime.toISOString(), reason: null };
}

// lever-part: effort start
// §3b Worker effort is read by parseWorkerEffort (config-schema.mjs), only with the effort lever on and
// no arm of its own drawn.
export const DEFAULT_EFFORT = 'medium';
export const NO_EFFORT = 'default';
// The effort a session starting at `start` is launched at. The arm the ticket drew (DESK_LEVER_VALUES,
// `medium` or `low`) sets a worker start (WORKER_STARTS) alone, and any other start launches with no
// --effort, as with the lever off. With no arm, a pin or row naming the lever (from when it was on or
// off) launches at §3b Worker effort, and the lever off at NO_EFFORT (no --effort).
export function workerEffort(start, env = process.env) {
  const arm = leverValue('effort', env);
  if (EFFORTS.includes(arm)) return WORKER_STARTS.includes(start) ? arm : NO_EFFORT;
  return leverOn('effort', levers(env)) ? parseWorkerEffort(configValues('worker-effort'))[start] ?? DEFAULT_EFFORT : NO_EFFORT;
}
// lever-part: effort end

// §3b Codex review, read by parseCodexReview (config-schema.mjs): every role with the codex lever on,
// and only the finder's model and the timeout with it off (codex-exec.mjs review).
export function codexReview() {
  try { return parseCodexReview(configValues('codex-models')); } catch (e) { if (e instanceof NoRepoConfigError) return parseCodexReview(null); throw e; }
}
// The models that row's Recommended cell names, by role: null for `default`, and where it cannot be read.
export function codexRecommended() {
  try {
    const row = tableRows(readFileSync(configPathOrNull(), 'utf8')).find((r) => r.section === '3b' && r.id === norm(CONFIG_ROWS['codex-models'].row));
    const { finder, refuter } = parseCodexReview(cellItems(row.cells[row.header.indexOf('recommended')] ?? ''));
    return { finder: finder.model, refuter: refuter.model };
  } catch { return { finder: null, refuter: null }; }
}
// §3b Codex risky paths, read by parseCodexRiskyPaths (config-schema.mjs) with the codex lever on.
export function codexRiskyPaths() {
  try { return parseCodexRiskyPaths(configValues('codex-risky-paths')); } catch (e) { if (e instanceof NoRepoConfigError) return []; throw e; }
}

// The §3 data-permission row of endpoint subscription kind `kind` in a parsed config (this repo's by
// default), read by parseOpencodeGo (config-schema.mjs): the models of that kind that may be sent repo
// content. Each kind's row is named by the kind, opencode-go's among them. No config at all reads as
// the row unset; `absent` says the config has no such row at all.
//   -> { models: [{ model, region }], [] unset or `no`; absent }; throws DeskConfigError on a span it refuses
function endpointModels(kind, parsed) {
  const row = parsed.sections?.['3']?.byKey[norm(PERMISSION_KEYS[kind] ?? kind)];
  const items = row?.items;
  return { models: parseOpencodeGo(!items || unset(items[0]) ? [] : items, kind), absent: !row };
}
// Why a start on `model` of endpoint subscription kind `kind` (with or without its `<kind>/`) may not
// run under that kind's §3 row of `parsed`, or null where the row names it. A kind the config schema
// declares no row for (a row added to the provider table before its §3 row) and the config leaves out
// is refused naming the row to add.
export function endpointModelWhy(kind, model, parsed = parseConfig()) {
  const name = withoutProvider(kind, model);
  const label = endpointRow(kind)?.label ?? kind;
  let allowed;
  try { allowed = endpointModels(kind, parsed); } catch (e) { if (e instanceof DeskConfigError) return e.message.replace(/^desk: /, ''); throw e; }
  const where = parsed.exists ? `config §3 ${kind}` : `config §3 ${kind} (no config at ${parsed.path ?? configPathHint()})`;
  if (allowed.absent && parsed.exists && !PERMISSION_KEYS[kind]) {
    return `config §3 has no ${kind} row, so no repo content may be sent to ${label}: add one, \`| \`${kind}\` | ${label} models that may be sent repo content | \`no\` | \`${MODEL_SPAN_FORM}\` |\`, naming ${name}`;
  }
  if (!allowed.models.length) return `${where} names no ${label} model, so no repo content may be sent to ${label}`;
  if (allowed.models.some((a) => a.model === name)) return null;
  return `${where} does not name ${name} (it names ${allowed.models.map((a) => a.model).join(', ')}), so no repo content may be sent to it`;
}

// Which tier a ticket's worker runs on, from its triage: a lane A or E ticket sized XS or S is
// `standard`; lane B, size M and an unsized ticket are `high`.
/** @param {{ lane?: string | null, size?: string | null }} [triage] */
export function modelTier({ lane, size } = {}) {
  return ['A', 'E'].includes(String(lane ?? '').toUpperCase()) && ['XS', 'S'].includes(String(size ?? '').toUpperCase())
    ? 'standard' : 'high';
}

// ---- identity and paths --------------------------------------------------------------------
export const githubHandle = () => resolve({ env: 'DESK_GITHUB_HANDLE', id: 'github-handle', identity: true });
// Jira shows the assignee by display name, so the ownership test needs that exact string.
export const jiraName = () => {
  try { return resolve({ env: 'DESK_JIRA_NAME', id: 'jira-display-name', identity: true }); }
  catch { return resolve({ env: 'DESK_JIRA_NAME', id: 'name', identity: true }); }
};
// §1 Git author name / email as { name, email }, or null when the row is unset or `none`. It takes
// `Name <email>` or two spans, `Name` / `email`. Anything else throws: an author desk guessed is worse
// than git's own default, and the row is the one place a worker's commit author comes from.
export function gitAuthor() {
  const items = configValues('git-author');
  const author = gitAuthorOf(items);
  if (author === undefined) {
    const r = CONFIG_ROWS['git-author'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${items.join(' | ')}) is not \`Name <email>\` or \`Name\` / \`email\` in ${configPathHint()}. Refusing to guess.`);
  }
  return author;
}
// §5 AI attribution read as hooks/deny-ai-attribution.py reads it: true where the value is `forbidden`.
export const attributionForbidden = (value) => /^`?forbidden/i.test(String(value ?? '').trim());
// §4 Review account, the login desk posts its review verdicts from and that login's gh config
// directory: { login, dir }, or null where the row is unset, a TODO or `none` (verdicts post from the
// §1 GitHub handle). A value in another shape throws rather than posting from a guessed account.
export function reviewAccount() {
  const v = String(configValue('review-account') ?? '').trim();
  const acct = reviewAccountIn(v);
  if (acct === undefined) {
    const r = CONFIG_ROWS['review-account'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${v}) is not \`<login>: <gh config directory>\` or \`none\` in ${configPathHint()}. Refusing to guess.`);
  }
  return acct;
}
// §4 Sentry with the §3b rows that go with it. Sentry is on only where the org, projects, environment
// and token file are all set and not `none`, and the token file is a non-empty regular file of yours
// that nobody else can read. Each reason it is off is in problems, which never hold the token.
//   -> { on, org, projects, environment, tokenFile, rule: { query, events, users } | null, perDay, labels, problems }
export function sentryConfig() {
  const problems = [];
  const row = (id) => { const r = CONFIG_ROWS[id]; return `§${r.section} "${r.row}"`; };
  const one = (id) => {
    const v = configValue(id);
    if (v == null || isNone(v)) { problems.push(`${row(id)} is ${v == null ? 'unset' : 'none'}`); return null; }
    return v;
  };
  const org = one('sentry-org');
  const environment = one('sentry-environment');
  const listed = configValues('sentry-projects');
  const projects = listed == null || isNone(listed) ? [] : listed;
  if (!projects.length) problems.push(`${row('sentry-projects')} is ${listed == null ? 'unset' : 'none'}`);
  const raw = one('sentry-token-file');
  const tokenFile = raw ? expandHome(raw) : null;
  if (tokenFile) {
    let st = null;
    try { st = statSync(tokenFile); } catch { problems.push(`the Sentry token file ${tokenFile} is missing`); }
    if (st && !st.isFile()) problems.push(`the Sentry token file ${tokenFile} is not a file`);
    else if (st && typeof process.getuid === 'function' && st.uid !== process.getuid()) problems.push(`the Sentry token file ${tokenFile} is not yours`);
    else if (st && st.mode & 0o077) problems.push(`the Sentry token file ${tokenFile} is readable by others (mode ${(st.mode & 0o777).toString(8)}): chmod 600 ${tokenFile}`);
    else if (st && st.size === 0) problems.push(`the Sentry token file ${tokenFile} is empty`);
  }
  const ruleRaw = configValue('sentry-anomaly-rule');
  const rule = ruleRaw == null || isNone(ruleRaw) ? null : sentryRuleOf(ruleRaw);
  const perDayRaw = configValue('investigations-per-day');
  const perDayRow = perDayRaw == null ? null : checkRow(ROW_ENTRY.get('investigations-per-day'), [String(perDayRaw)]);
  const perDay = perDayRow && !perDayRow.errors.length ? perDayRow.value : 0;
  const labels = configValues('investigator-labels');
  return { on: !problems.length, org, projects, environment, tokenFile, rule, perDay,
    labels: labels == null || isNone(labels) ? [] : labels, problems };
}
// A curl config that sends the Sentry token as a bearer header, for `curl -K -` to read on stdin, so the
// token is never on an argv. Throws where Sentry is off.
export function sentryCurlConfig(s = sentryConfig()) {
  if (!s.on) throw new DeskConfigError(`desk: Sentry is off: ${s.problems.join('; ')}`);
  const tok = readFileSync(s.tokenFile, 'utf8').trim();
  if (!tok || /\s/.test(tok)) throw new DeskConfigError(`desk: the Sentry token file ${s.tokenFile} does not hold one token`);
  return `header = "Authorization: Bearer ${tok.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\n`;
}
// A §4 Review account value as { login, dir }, null where it is unset, a TODO or `none`, and
// undefined where it is malformed.
function reviewAccountIn(value) {
  const acct = reviewAccountOf(value);
  return acct ? { login: acct.login, dir: expandHome(acct.dir) } : acct;
}
// The logins whose review verdicts are desk's own, comma-separated as loginIn reads them: the §1
// GitHub handle, and the §4 Review account's login where it is set (a malformed row adds none: the
// review-post command refuses it). null with no handle.
export function verdictLogins() {
  let handle = null, acct = null;
  try { handle = githubHandle(); } catch { return null; }
  try { acct = reviewAccount(); } catch { /* malformed: the handle alone */ }
  return loginsOf(handle, acct);
}
// §4 Gate reviewers, the logins whose verdicts a §4 State check of kind verdict counts, one span
// each: null where the row is unset, a TODO, `none` or `any` (the gate counts any account). A span that
// is not a GitHub login throws rather than comparing against a guess.
export function gateReviewers() {
  return gateReviewersIn(configValues('gate-reviewers'));
}
// The same, from the row's spans, read by gateReviewersOf (config-schema.mjs).
export function gateReviewersIn(items) {
  const { logins, bad } = gateReviewersOf(items);
  if (bad.length) {
    const r = CONFIG_ROWS['gate-reviewers'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${items.join(' | ')}) is not one GitHub login per span, \`any\` or \`none\` in ${configPathHint()}. Refusing to guess.`);
  }
  return logins;
}
// Another repo's §4 Gate reviewers, by slug, as gateReviewers reads this repo's.
export function repoGateReviewers(slug, root = deskConfigRoot()) {
  return gateReviewersIn(configValuesIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), 'gate-reviewers'));
}
// Another repo's, by slug, as verdictLogins reads this repo's: $DESK_GITHUB_HANDLE, else its §1 row.
export function repoVerdictLogins(slug, root = deskConfigRoot()) {
  const parsed = parseConfigFile(join(root, 'repos', slug, 'config.md'));
  const env = process.env.DESK_GITHUB_HANDLE;
  const handle = unset(env) ? configValueIn(parsed, 'github-handle') : env;
  return loginsOf(handle == null ? null : expandHome(handle), reviewAccountIn(configValueIn(parsed, 'review-account')));
}
const loginsOf = (handle, acct) => (!handle ? null
  : acct && acct.login.toLowerCase() !== handle.toLowerCase() ? `${handle},${acct.login}` : handle);
export const repoRoot = () => resolve({ env: 'DESK_REPO_ROOT', id: 'repo-root', identity: true }).replace(/\/+$/, '');
// reviewPlan on this repo's rows.
export const reviewRows = () => reviewPlan(configValues('local-review'), configValue('clean-verdict'), repoRoot());
export const worktreesDir = () => resolve({
  env: 'DESK_WORKTREES_DIR', id: 'worktrees-dir',
  fallback: () => { const r = repoRoot(); return join(dirname(r), `${basename(r)}-worktrees`); },
}).replace(/\/+$/, '');
// One per machine, beside which github-signin.mjs saves the GitHub login that the uploader and Claude's
// Playwright MCP share (install.sh registers the MCP on it). A repo's §2 row overrides it for that repo's
// uploads only: the MCP is user-level and keeps the machine one.
export const DEFAULT_BROWSER_PROFILE = expandHome(rowDefault('browser-profile'));
export const browserProfile = () => resolve({ env: 'DESK_BROWSER_PROFILE', id: 'browser-profile', fallback: DEFAULT_BROWSER_PROFILE });
// The origin remote wins over the config row: the row is what setup saw, the remote is what is true now.
export const ghRepo = () => currentRepo().ownerRepo ?? resolve({ env: 'DESK_GH_REPO', id: 'gh-repo', identity: true });
export const repoSlug = () => {
  const s = currentRepo().slug;
  if (!s) throw new DeskConfigError(`desk: not inside a git repo, so there is no repo config to read. ${configPathHint()}`);
  return s;
};
// A named batch (DESK_BATCH) is one batch's queue: its base is this process's default branch, as the
// standing batch's is once an autopilot entry point has applied it. An exported DESK_DEFAULT_BRANCH
// still wins.
export const defaultBranch = () => defaultBranchFrom().value;
// defaultBranch's value with where it came from, as configValueFrom gives it ('environment' for a
// batch base or DESK_DEFAULT_BRANCH, 'default' for the schema's).
function defaultBranchFrom() {
  const env = process.env.DESK_DEFAULT_BRANCH;
  if (!unset(env)) return { value: expandHome(env), source: 'environment', fromRow: false };
  const base = batchName() ? batchBase() : null;
  if (base != null) return { value: base, source: 'environment', fromRow: false };
  const own = configValueFrom(parseConfig(), 'default-branch');
  if (own.value != null) return { ...own, value: expandHome(own.value) };
  return { value: resolve({ id: 'default-branch', fallback: rowDefault('default-branch') }), source: 'default', fromRow: false };
}
// §3b Cloud sessions fetch design refs: `yes` or `no` as set, else the schema's `unknown`,
// so an unset or unreadable row keeps design tickets out of the cloud. `get cloud-design-fetch` reads it.
function cloudDesignFetchFrom() {
  const own = configValueFrom(parseConfig(), 'cloud-design-fetch');
  const v = String(own.value ?? '').trim().toLowerCase();
  if (v === 'yes' || v === 'no') return { ...own, value: v };
  return { value: rowDefault('cloud-design-fetch'), source: own.value == null ? 'default' : own.source, fromRow: own.fromRow };
}
export { deskHome };
// desk's own source checkout, as install.sh records it, or null.
export function sourceCheckout() {
  if (process.env.DESK_SOURCE_CHECKOUT) return expandHome(process.env.DESK_SOURCE_CHECKOUT);
  try { return readFileSync(join(deskHome(), 'source-checkout'), 'utf8').trim() || null; } catch { return null; }
}
export const binDir = () => join(deskHome(), 'bin');
// The bin a running script starts desk's other scripts from: the release folder it was loaded from
// (node loads a script by its real path), so an install mid-run never mixes two releases. Paths shown
// to a person or written into settings stay binDir(), which follows the current release.
export function runBin() {
  const here = dirname(fileURLToPath(import.meta.url));
  return releaseDirOf(here) ? here : binDir();
}
// The merge-driver.sh a long-lived process (a supervisor tick) starts a new driver from: the installed
// release's (<DESK_HOME>/current/bin, by its real path), so a tick loaded from an older release starts
// drivers on the code now installed. A script outside a release folder, or a `current` with no driver,
// starts the one beside it in `here`.
const MERGE_DRIVER = 'merge-driver.sh';
export function installedDriver(here, home = deskHome()) {
  const own = join(here, MERGE_DRIVER);
  if (!releaseDirOf(here, home)) return own;
  try {
    const script = join(realpathSync(join(home, 'current', 'bin')), MERGE_DRIVER);
    return existsSync(script) ? script : own;
  } catch { return own; }
}
// The release folder a real bin path belongs to (wsl-tools.mjs releaseDirOf).
export { releaseDirOf };
// A PATH folder inside a release folder's bin (<DESK_HOME>/releases/<name>/bin[/…]) named through the
// stable <DESK_HOME>/bin, which follows the installed release; any other folder as it is.
function stableFolder(dir, home) {
  let real = home;
  try { real = realpathSync(home); } catch { /* the path as given */ }
  for (const root of new Set([home, real])) {
    const releases = `${join(root, 'releases')}/`;
    if (!dir.startsWith(releases)) continue;
    const [name, bin, ...rest] = dir.slice(releases.length).split('/');
    if (name && bin === 'bin') return join(home, 'bin', ...rest);
  }
  return dir;
}
// PATH as a supervisor or service unit keeps it: no folder named by its release folder, which a
// reinstall renames or prunes. namesRelease: whether `path` has such a folder.
export const stablePath = (path, home = deskHome()) => [...new Set(String(path ?? '').split(':').filter(Boolean).map((d) => stableFolder(d, home)))].join(':');
export const namesRelease = (path, home = deskHome()) => String(path ?? '').split(':').some((d) => d && stableFolder(d, home) !== d);
// Batch state is per repo, so autopilot can run in two repos at once without sharing a queue. A repo
// holds its standing batch at these paths and each named batch (DESK_BATCH, an epic key) nested under
// them in `batches/<name>/`, so a reader that takes each top-level state folder for a repo slug never
// meets a batch. An explicit DESK_QUEUE or DESK_AUTOPILOT_STATE wins over both.
export const BATCHES_DIR = 'batches';
// The named batches' folders under a standing batch's queue or state folder `dir`, sorted. A name that
// is not a safe id, `.done` included, is not a batch.
export function namedBatches(dir) {
  try {
    return readdirSync(join(dir, BATCHES_DIR), { withFileTypes: true })
      .filter((d) => d.isDirectory() && SAFE_ID.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch { return []; /* no named batches */ }
}
// The repo's own state folder for a state folder that may be a named batch's (<repo state>/batches/<name>).
export const repoStateOf = (state) => state.replace(new RegExp(`[/\\\\]${BATCHES_DIR}[/\\\\][^/\\\\]+[/\\\\]?$`), '');
// DESK_BATCH, or null for the standing batch. It names a directory, so a value that is not a safe id
// is refused before any path is built from it.
export function batchName() {
  const b = process.env.DESK_BATCH;
  if (b == null || b === '') return null;
  if (!SAFE_ID.test(b) || b.includes('..')) {
    throw new DeskConfigError(`desk: DESK_BATCH "${b}" is not a batch name (letters, digits, . _ - only; no ..). Unset it for the standing batch.`);
  }
  return b;
}
// Where a batch's queue and state live by default, without the environment's overrides.
export function batchPaths(slug, batch = null) {
  const tail = batch ? [BATCHES_DIR, batch] : [];
  return { queue: join(deskHome(), 'repos', slug, ...tail, 'queue.json'), state: join(HOME, '.desk-autopilot', slug, ...tail) };
}
export const stateDir = () => expandHome(process.env.DESK_AUTOPILOT_STATE ?? batchPaths(repoSlug(), batchName()).state);
export const queueFile = () => expandHome(process.env.DESK_QUEUE ?? batchPaths(repoSlug(), batchName()).queue);
// The repo's exits folder, whichever batch this is: a worker's exit file renamed in here wakes the
// supervisor's next tick (spawn-worker.sh writes it, supervisor.mjs watches and empties it).
export const exitsDir = () => join(repoStateOf(stateDir()), 'exits');
// Wakes repo `slug`'s supervisor for `ticket` as a worker's exit does: a <ticket>.<ts>w.json file in that
// repo's exits folder (the `w` keeps it from sharing a name with a worker exit's in the same second).
// The woken round passes the batch holding the ticket (supervisor.mjs exitBatches). A repo with no state
// folder here has no supervisor to wake, and throws. `why` is what woke it: a lock offer, or a merge that
// unblocked the ticket. A pass's wake for the fix tries it recorded names its own `batch` (null for the
// standing one), the only one it wakes: its file is <ticket>.<ms>t.json (supervisor-ticks.mjs wakesOf). -> the file.
export function wakeBatch(slug, ticket, why = 'lock-offer', batch = undefined) {
  if (!SAFE_ID.test(String(slug)) || !SAFE_ID.test(String(ticket)) || `${slug}${ticket}`.includes('..')) throw new Error(`not a repo and ticket to wake: ${slug} ${ticket}`);
  if (!existsSync(batchPaths(slug).state)) throw new Error(`${slug} has no autopilot state on this computer (${batchPaths(slug).state})`);
  const at = new Date();
  const named = batch !== undefined;
  const file = join(batchPaths(slug).state, 'exits', `${ticket}.${named ? `${at.getTime()}t` : `${Math.floor(at.getTime() / 1000)}w`}.json`);
  writeJsonAtomic(file, { wake: why, ticket, ...(named ? { batch } : {}), at: at.toISOString() });
  return file;
}
// The repo's cache folder on disk, whichever batch this is: a worker's Node compile cache, Jest cache
// and test runs' temporary output go here rather than to a tmpfs /tmp (spawn-worker.sh, with-lock.sh).
export const cacheDir = () => join(repoStateOf(stateDir()), 'cache');
// The clones of §4 Worker read-only repos belong to the repo, not to a batch: they sit under the
// standing batch's folder whichever batch this is, and DESK_AUTOPILOT_STATE, which names one batch, never moves them.
export const readRepoDir = () => join(batchPaths(repoSlug()).state, 'ref');
// §4 Worker read-only repos as [{ repo, path }]; `path` is null for an item that is not `owner/name`.
export function readRepos() {
  const items = configValues('worker-read-repos');
  if (!items || isNone(items)) return [];
  return items.map((repo) => ({ repo, path: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && !repo.includes('..') ? join(readRepoDir(), slugOf(repo)) : null }));
}

// The login a worker runs on, from the file spawn-worker.sh writes beside its settings at each start
// (kept out of its log, whose growth is the worker's own output): its config folder, or null for the
// default. A worker with no such file reads as `none`.
export const loginFile = (state, key) => join(state, 'workers', `${key}.login.json`);
export const readLoginFile = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export function workerLoginDir(state, key, none = null) {
  const r = readLoginFile(loginFile(state, key));
  return r ? r.config_dir || null : none;
}
// The folder queue row `t`'s session lives in: its row's login's, or what spawn-worker.sh recorded for a
// worker whose row names none.
export const rowLoginDir = (state, t, none = null) => (t.login ? t.login.config_dir : workerLoginDir(state, t.key, none));

// Move a ticket's last round aside so the next worker starts clean: its log (a kept AUTOPILOT_DONE
// blocks the respawn, and a kept PR line sends screenshots to the old PR), its park record (an old
// question reads as the new worker's) and, with `answers`, its mailbox (a stale answer satisfies the
// next park instantly). All take one suffix, the first `.round<n>` free for every one of them, so a
// round's files stay together. The log is gzipped as it moves (`.round<n>.gz`, its time kept, since a
// batch's cost and spawn history read a round's time); one that fails to compress stays as it was,
// and every reader of round logs takes both. An empty log is left in place. The worker's login file
// is copied to the same suffix, as the next round's start overwrites it and a round's usage readings
// stay its login's. Returns the files moved.
export function rotateRound(key, { answers = false, state = stateDir() } = {}) {
  const files = [join(state, 'logs', `${key}.log`), join(state, 'parks', `${key}.json`)];
  if (answers) files.push(join(state, 'answers', `${key}.txt`));
  const present = files.filter((f) => existsSync(f) && (!f.endsWith('.log') || statSync(f).size > 0));
  if (!present.length) return [];
  let n = 1;
  while (files.some((f) => existsSync(`${f}.round${n}`) || existsSync(`${f}.round${n}.gz`))) n += 1;
  const login = loginFile(state, key);
  if (existsSync(login)) copyFileSync(login, `${login}.round${n}`);
  return present.map((f) => {
    const to = `${f}.round${n}`;
    renameSync(f, to);
    return f.endsWith('.log') ? gzipRound(to) : to;
  });
}

function gzipRound(path) {
  const gz = `${path}.gz`;
  try {
    const { atime, mtime } = statSync(path);
    writeFileSync(`${gz}.tmp`, gzipSync(readFileSync(path)));
    utimesSync(`${gz}.tmp`, atime, mtime);
    renameSync(`${gz}.tmp`, gz);
    unlinkSync(path);
    return gz;
  } catch {
    try { unlinkSync(`${gz}.tmp`); } catch { /* never written */ }
    return path;
  }
}

// A batch may target a branch other than §0 Default branch: a feature branch that ships as one merge.
// It is the queue's top-level `base` (`queue.mjs set-batch base=<branch>`), and it reaches the code
// as DESK_DEFAULT_BRANCH, which defaultBranch() already reads first. Only the autopilot's own entry
// points (pass.mjs, triage.sh, merge-driver.sh) call applyBatchBase(), and every child they start
// (setup-worktree, spawn-worker, worker-settings, the worker itself) inherits the variable. An
// interactive session never reads the queue, so a batch's base can never redirect its PRs.
export const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
// A batch merges into its base, and pass.mjs pushes to it, so a production branch is refused on every
// read, not only when set-batch writes it: production only ever takes promotion PRs.
export const PRODUCTION_BRANCH = /^(production|prod|release)$/i;
// The queue as it stands, or null when there is none or it does not parse.
export function readQueueOrNull() {
  try { return JSON.parse(readFileSync(queueFile(), 'utf8')); } catch { return null; }
}
export function batchBase() {
  const q = readQueueOrNull();
  if (!q) return null;
  const b = typeof q?.base === 'string' ? q.base.trim() : '';
  if (!b) return null;
  if (!BRANCH_NAME.test(b) || b.includes('..') || b.endsWith('.lock')) {
    throw new DeskConfigError(`desk: queue base "${b}" is not a valid branch name. Fix it with queue.mjs set-batch base=<branch> (or base= to clear).`);
  }
  if (PRODUCTION_BRANCH.test(b)) {
    throw new DeskConfigError(`desk: queue base "${b}" is a production branch, and a batch never merges into one. Fix it with queue.mjs set-batch base=<branch> (or base= to clear).`);
  }
  return b;
}
// Exports the batch's base for this process and its children. A DESK_DEFAULT_BRANCH already set to
// something else is a contradiction, not a preference: refuse rather than pick one.
export function applyBatchBase() {
  const b = batchBase();
  if (!b) return null;
  const env = process.env.DESK_DEFAULT_BRANCH;
  if (!unset(env) && env !== b) {
    throw new DeskConfigError(`desk: DESK_DEFAULT_BRANCH=${env} contradicts the batch base ${b} in ${queueFile()}. Unset one; refusing to guess.`);
  }
  process.env.DESK_DEFAULT_BRANCH = b;
  return b;
}
// The id a batch base's conflict fix worker runs under: its base worktree's directory name
// (base-sync.mjs baseWorktreePath), so its log, settings and ticket file sit beside the tickets'.
export const baseFixKey = (base) => `base-${String(base).replace(/[^A-Za-z0-9._-]/g, '-')}`;
// The id of the ticket that repairs a red base (base-red.mjs): the branch the batch merges into, and,
// given `since`, the red spell it repairs (when that spell was first read, to the second, UTC), so each
// spell's repair is a ticket of its own and an earlier one's row, steps and worktree are left as they are.
// A branch name too long to fit beside the spell within a ticket id's 100 characters (SAFE_ID) is cut,
// with a hash of the whole name kept so two long branches sharing a start still get two keys.
// `n` above 1 is a later repair of the same spell, started when an earlier one stalled, suffixed `-<n>`.
export const baseRedKey = (branch, since = null, n = 1) => {
  const slug = String(branch).replace(/[^A-Za-z0-9._-]/g, '-');
  const t = Date.parse(since ?? '');
  if (!Number.isFinite(t)) return `base-red-${slug}`;
  const spell = new Date(t).toISOString().replace(/\D/g, '').slice(0, 14);
  const rep = n > 1 ? `-${n}` : '';
  const k = `base-red-${slug}-${spell}${rep}`;
  if (k.length <= 100) return k;
  const h = createHash('sha1').update(String(branch)).digest('hex').slice(0, 8);
  return `base-red-${slug.slice(0, 100 - 'base-red-'.length - h.length - spell.length - rep.length - 2)}-${h}-${spell}${rep}`; // cut-ok: a branch name's slug
};
// The spell and repeat a repair key ends in, { since, n }, or null where it ends in none.
const spellOf = (k) => {
  const m = /-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:-([1-9]\d{0,2}))?$/.exec(k);
  const n = Number(m?.[7] ?? 1);
  return m && (m[7] == null || n > 1) ? { since: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, n } : null;
};
// Whether `k` is a repair key baseRedKey gives for `branch`, any spell's, any repeat's.
export const isBaseRedKey = (k, branch) => {
  const s = spellOf(k);
  return k === baseRedKey(branch) || (!!s && k === baseRedKey(branch, s.since, s.n));
};
// Whether `k` is a red spell's repair key for some branch, where the caller does not know which.
export const isSpellKey = (k) => /^base-red-./.test(k) && spellOf(k) != null;
// Whether a sync of the batch base may push it: §3 batch-base-push, unset meaning `ask`, which is one
// approval per batch passed to every pass (and every base conflict fix worker) as
// AUTOPILOT_BASE_PUSH_APPROVED=1. The pass, the base gate and the worker's settings all read it here.
// Config §3 standing-base-push, where set, decides instead (standing.mjs): its tap is that same one
// approval, asked as the batch's base-push item.
export function basePushGrant() {
  const a = standingAnswer('base-push');
  const perm = standingPermOf(a);
  const key = permissionKey(a.by === 'row' ? 'standing-base-push' : 'batch-base-push');
  return { perm, key, ok: perm === 'yes' || (perm === 'ask' && !!process.env.AUTOPILOT_BASE_PUSH_APPROVED), standing: a };
}
// Where a review's bar may be in the reviewed repo, first choice first: the file its §4 Review bar (`row`)
// names, then desk-review's own, where the repo ships it. With neither there it is the installed one.
export const barPaths = (row) => [...(row && !/^(default|none)\b/i.test(row) ? [row] : []), 'skills/desk-review/references/review-bar.md'];
// The first of those there in checkout `wt`, else `installed`, desk-review's own. -> a path, or null with none there
export const barFile = (row, wt, installed) => [...barPaths(row).map((p) => join(wt, p)), installed].find((f) => f && existsSync(f)) ?? null;
export const skillsDir = () => expandHome(process.env.DESK_SKILLS_DIR ?? join(HOME, '.agents', 'skills'));
export const lockDir = () => expandHome(process.env.DESK_LOCK_DIR ?? '/tmp');
// Claude Code keys a project's memory dir by the absolute cwd with every non-alphanumeric char as `-`.
export const memoryDir = (root = repoRoot()) => join(HOME, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
export const pgContainer = () => resolve({ env: 'DESK_PG_CONTAINER', fallback: () => `${basename(repoRoot())}-postgres-1` });

// WSL sets WSL_DISTRO_NAME in every session it starts; a kernel built for it says microsoft.
export function isWSL(env = process.env) {
  const cfg = configValue('wsl');
  if (cfg) return /^yes/i.test(cfg);
  return platform() === 'linux' && (!!env.WSL_DISTRO_NAME || /microsoft/i.test(release()));
}

const DEFAULT_DEV_PORT = Number(rowDefault('dev-port'));
export const positiveInt = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
export function devPort() {
  return positiveInt(resolve({ env: 'DESK_DEV_PORT', id: 'dev-port', fallback: String(DEFAULT_DEV_PORT) })) ?? DEFAULT_DEV_PORT;
}

// Worker ports start one above the user's dev port and skip anything taken. One definition, used
// by pass.mjs (the real path) and spawn-worker.sh's standalone fallback alike.
export function workerPortFloor() {
  return positiveInt(process.env.AUTOPILOT_PORT_FLOOR ?? devPort() + 1) ?? devPort() + 1;
}

// `<default> / <cap>` from §3b, default 2 / 3.
export function concurrencyLimits(row = configValue('concurrency')) {
  const nums = (row ?? '').match(/\d+/g)?.map(Number) ?? [];
  const def = nums[0] ?? 2;
  return { def, cap: nums[1] ?? Math.max(def, 3) };
}

// ---- dev ports across repos ----------------------------------------------------------------
// A repo holds its §3b dev port and the worker ports above it: workers start one above the dev
// port (workerPortFloor), so a repo at P with a worker cap of N holds P..P+N. /desk-setup proposes
// a port whose block meets no other repo's, and flags this repo's when it already does. A config
// that leaves the port unset runs on devPort()'s default, so it claims that.
export function repoPortClaims(root = deskConfigRoot()) {
  return configuredRepos(root).map(({ slug, config }) => {
    const parsed = parseConfigFile(config);
    const port = positiveInt(configValueIn(parsed, 'dev-port')) ?? DEFAULT_DEV_PORT;
    return { slug, port, last: port + concurrencyLimits(configValueIn(parsed, 'concurrency')).cap };
  });
}

// Another repo's parsed config, carrying its slug, so `<slug>` in its rows means that repo (expandSlug).
// A home build asks about 20,000 rows of a handful of repos, so each repo's path is joined once.
const configPaths = new Map();
function configPathOf(slug, root) {
  const k = `${root}\0${slug}`;
  if (!configPaths.has(k)) configPaths.set(k, join(root, 'repos', slug, 'config.md'));
  return configPaths.get(k);
}
const otherConfig = (slug, root) => ({ ...parseConfigFile(configPathOf(slug, root)), slugOf: slug });
// A row from another repo's config, by slug: desk-q reads every repo's cap. Unset is null.
export const repoConfigValue = (slug, id, root = deskConfigRoot()) => configValueIn(otherConfig(slug, root), id);
// That row's value cell as written, its backticks and trailing note included, or null where the row is missing.
export const repoConfigCell = (slug, id, root = deskConfigRoot()) => { const r = rowFor(id); return otherConfig(slug, root).sections[r.section]?.byName[norm(r.row)]?.cell ?? null; };
// Every item of another repo's row, as configValues reads this repo's. Unset is null.
export const repoConfigValues = (slug, id, root = deskConfigRoot()) => configValuesIn(otherConfig(slug, root), id);

const blocksMeet = (a, b) => a.port <= b.last && b.port <= a.last;
export const portClashes = (self, claims) => claims.filter((c) => c.slug !== self.slug && blocksMeet(self, c));

// The lowest port from `from`, in steps of `step`, whose block of `cap` workers meets no claim.
export function proposePort(cap, claims, { from = 3000, step = 100 } = {}) {
  for (let port = from; port + cap <= 65535; port += step) {
    if (!claims.some((c) => blocksMeet({ port, last: port + cap }, c))) return port;
  }
  return null;
}

// §3b "Spawn gate (available memory)", read by spawnGateOf (config-schema.mjs): { start, hold, dropTo }.
// AUTOPILOT_MIN_AVAIL_GB overrides start (0 = off). `row` is this repo's by default; desk-q passes
// another repo's (repoConfigValue).
export function spawnGate(row = configValue('spawn-gate')) {
  const gate = spawnGateOf(row);
  const env = process.env.AUTOPILOT_MIN_AVAIL_GB;
  return { ...gate, start: env != null && env !== '' && Number.isFinite(Number(env)) ? Number(env) : gate.start };
}

// §3b "Per-file collision budget", read by its grammar in config-schema.mjs, from this repo's row by
// default. configValues refuses a cell mixing `none` with other spans: more than one span all the same.
const fileBudgetSpans = () => { try { return configValues('file-budget'); } catch { return [null, null]; } };
export function fileBudget(row = fileBudgetSpans()) { return fileBudgetOf(row); }

// ---- ticket ids ------------------------------------------------------------------------------
// A ticket id names files and directories, so it is checked for shape before anything else, then
// against this repo's config. Case-sensitive as written: `ABC-1` and `abc-1` are different ids.
//   tracker   matches §4 Ticket key pattern in full           -> text from the tracker
//   work-id   matches one §4 Other work id patterns item      -> text from $DESK_STATE/tickets/<id>.md
//   issue     `issue-<n>` with §4 Tracker none                 -> GitHub issue n
//   slug      lower-case kebab with §4 Tracker none           -> text from $DESK_STATE/tickets/<id>.md
// With a tracker, an `issue-<n>` or a slug that one of this repo's batches holds (live or archived)
// keeps its kind, and so does an `issue-<n>` whose GitHub issue is open: work started before §4
// Tracker changed finishes as it started (trackerChangeLines says so when it changes).
// -> { ok: true, kind } | { ok: false, error }
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// A whole Jira issue key, as Jira writes one.
export const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
// `--batch <name>` (or `--batch=<name>`) on any desk command names its batch as DESK_BATCH does, for a
// caller whose exports do not outlive one shell call. It leaves argv before the command reads its own
// arguments (up to a bare `--`, past which arguments belong to another command), and is set in the
// environment so every child the command starts follows it. Two different names, from either source,
// are refused rather than one picked.
export function takeBatchArg(argv = process.argv, env = process.env) {
  const named = [];
  for (let i = 1; i < argv.length;) {
    if (argv[i] === '--') break;
    const m = /^--batch(?:=(.*))?$/.exec(argv[i]);
    if (!m) { i += 1; continue; }
    const v = m[1] ?? argv[i + 1];
    if (v == null || v === '' || v.startsWith('-')) throw new DeskConfigError('desk: --batch wants a batch name (--batch <name>).');
    named.push(v);
    argv.splice(i, m[1] == null ? 2 : 1);
  }
  if (!named.length) return null;
  const other = named.find((v) => v !== named[0]);
  if (other) throw new DeskConfigError(`desk: --batch "${named[0]}" and --batch "${other}" name different batches. Give one.`);
  if (env.DESK_BATCH && env.DESK_BATCH !== named[0]) {
    throw new DeskConfigError(`desk: DESK_BATCH "${env.DESK_BATCH}" and --batch "${named[0]}" name different batches. Unset DESK_BATCH or drop --batch.`);
  }
  env.DESK_BATCH = named[0];
  return named[0];
}
// Every desk script loads this module first, so a bad --batch or DESK_BATCH stops it before it touches a file.
let batchArg = null;
try { batchArg = takeBatchArg(); batchName(); } catch (e) { console.error(e.message); process.exit(4); }
// The --batch name this load took from argv, for `desk-env take-batch` (desk-env-cli.mjs).
export const takenBatchArg = () => batchArg;
export const fullMatch = (pattern, s) => { try { return new RegExp(`^(?:${pattern})$`).test(s); } catch { return false; } };

// A slug ticket key: lower-case kebab words.
const SLUG_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// A ticket desk files in Jira at `size` (create's lint asks every ticket for one): the §4 Size field's
// create argument, or, where there is none, a `Size:` line atop the body. -> {body, args}
// `field`: the Size field as another repo's config gives it (desk-findings.mjs files in desk's home repo).
export function jiraSized(body, size = 'S', field = undefined) {
  if (field === undefined) {
    field = '';
    try { field = String(configValue('jira-size-field') ?? '').trim(); } catch { /* unread: no field */ }
  }
  field = String(field ?? '').trim();
  return field && !isNone(field) ? { body, args: [`${field}=${size}`] } : { body: `Size: ${size}\n\n${body}`, args: [] };
}
// §4 Size field's custom field id, or null where it is unset or unread.
export function jiraSizeFieldId() {
  try { return /customfield_\d+/.exec(String(configValue('jira-size-field') ?? ''))?.[0] ?? null; } catch { return null; }
}
// §4 Domain field's custom field id, or null where it is unset or unread.
export function jiraDomainFieldId() {
  try { return /customfield_\d+/.exec(String(configValue('jira-domain-field') ?? ''))?.[0] ?? null; } catch { return null; }
}
// The key `desk-jira create` printed (`created <KEY>`), or null.
export const createdJiraKey = (out) => /^created ([A-Z][A-Z0-9_]*-\d+)/m.exec(String(out ?? ''))?.[1] ?? null;

// This repo's batch queue files: an explicit DESK_QUEUE, the standing queue and each named batch's,
// and with `archived` each queue's archive and the archived batches' (`batches/.done/<name>/`) too.
export function repoQueueFiles({ archived = true } = {}) {
  const queues = [process.env.DESK_QUEUE ? expandHome(process.env.DESK_QUEUE) : null];
  let root = null;
  try { root = dirname(batchPaths(repoSlug()).queue); } catch { /* outside a repo: only DESK_QUEUE */ }
  const named = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== '.done').map((d) => join(dir, d.name, 'queue.json')); } catch { return []; } };
  if (root) queues.push(join(root, 'queue.json'), ...named(join(root, BATCHES_DIR)), ...(archived ? named(join(root, BATCHES_DIR, '.done')) : []));
  const files = [...new Set(queues.filter(Boolean))];
  return archived ? files.flatMap((f) => [f, f.replace(/\.json$/, '.archive.json')]) : files;
}
// The tickets queue (or archive) file `file` holds, read again only once it changes; {} when it cannot be read.
const queueSeen = new Map();
function queueTickets(file) {
  let st;
  try { st = statSync(file); } catch { return {}; }
  const stamp = `${st.mtimeMs}:${st.size}`;
  if (queueSeen.get(file)?.stamp !== stamp) {
    let tickets = {};
    try { const q = JSON.parse(readFileSync(file, 'utf8')); if (q?.tickets && typeof q.tickets === 'object') tickets = q.tickets; } catch { /* unreadable: holds none */ }
    queueSeen.set(file, { stamp, tickets });
  }
  return queueSeen.get(file).tickets;
}
// Whether one of this repo's batches holds `key`, live or archived.
export const inRepoBatch = (key) => repoQueueFiles().some((f) => Object.hasOwn(queueTickets(f), key));
// Whether GitHub issue `n` of §0 GitHub repo is open: asked once a process, and false where gh cannot say.
const issueStates = new Map();
function issueOpen(n) {
  if (!issueStates.has(n)) {
    let repo = null;
    try { repo = ghRepo(); } catch { /* no repo: no issue to read */ }
    const r = repo ? spawnSync('gh', ['issue', 'view', String(n), '--repo', repo, '--json', 'state', '--jq', '.state'], { encoding: 'utf8', timeout: 15_000 }) : null;
    issueStates.set(n, r?.status === 0 && r.stdout.trim() === 'OPEN');
  }
  return issueStates.get(n);
}
// The tickets in flight in this repo's live batches (not done, or done with a PR that has not merged),
// by the shape of their key: {issue: [..], slug: [..], tracker: [..], other: [..]}.
export function inflightByShape() {
  const pattern = configValue('ticket-pattern');
  const out = { issue: [], slug: [], tracker: [], other: [] };
  const seen = new Set();
  for (const f of repoQueueFiles({ archived: false })) {
    for (const [key, t] of Object.entries(queueTickets(f))) {
      if (seen.has(key) || 'carried_from' in (t ?? {})) continue;
      if (t?.state === 'done' && (t.result?.pr == null || t.merged_at)) continue;
      seen.add(key);
      const shape = ticketIssue(key) != null ? 'issue' : pattern && !isNone(pattern) && fullMatch(pattern, key) ? 'tracker' : SLUG_KEY.test(key) ? 'slug' : 'other';
      out[shape].push(key);
    }
  }
  return out;
}
// What /desk-setup says when §4 Tracker changes from `from` to `to`: the tickets in flight that were
// admitted under the old row, and whether they keep working. [] when none are.
export function trackerChangeLines(from, to, inflight = inflightByShape()) {
  const was = String(from ?? '').trim().toLowerCase(), now = String(to ?? '').trim().toLowerCase();
  if (!now || was === now) return [];
  const n = (xs) => `${xs.length} ticket${xs.length === 1 ? '' : 's'}`;
  const lines = [];
  const old = [...inflight.issue, ...inflight.slug];
  if (!/^none\b/.test(now) && old.length) {
    lines.push(`${n(old)} in flight came in while §4 Tracker was ${was || 'unset'} (${old.join(', ')}): they keep working as they are, an issue ticket's PR still says Closes #<n> and its issue closes on merge. Tickets admitted from now on come from ${now}.`);
  }
  if (/^none\b/.test(now) && inflight.tracker.length) {
    lines.push(`${n(inflight.tracker)} in flight ${inflight.tracker.length === 1 ? 'is a' : 'are'} ${was || 'tracker'} key${inflight.tracker.length === 1 ? '' : 's'} (${inflight.tracker.join(', ')}): they keep working only while §4 Ticket key pattern still matches them, so leave it set until they finish.`);
  }
  return lines;
}

export function ticketKind(key) {
  const k = String(key ?? '');
  if (!SAFE_ID.test(k) || k.includes('..')) return { ok: false, error: `'${k}' is not usable as a ticket id (letters, digits, . _ - only; no ..)` };
  const tracker = (configValue('tracker') ?? '').trim().toLowerCase();
  const pattern = configValue('ticket-pattern');
  if (pattern && !isNone(pattern) && fullMatch(pattern, k)) return { ok: true, kind: 'tracker' };
  const others = configValues('work-id-patterns');
  if (others && !isNone(others) && others.some((p) => fullMatch(p, k))) return { ok: true, kind: 'work-id' };
  // This batch's base, worked by its conflict fix worker. A queue that cannot be read has no base.
  if (k.startsWith('base-')) {
    let b = null;
    try { b = batchBase(); } catch { /* no usable base */ }
    if (b && k === baseFixKey(b)) return { ok: true, kind: 'base' };
    // The repair of a red base the batch merges into: its batch base, or the default branch as the merge
    // driver reads it (defaultBranch, so an exported DESK_DEFAULT_BRANCH counts).
    let d = null;
    try { d = defaultBranch(); } catch { /* no usable base */ }
    if ([b, d].some((x) => x && isBaseRedKey(k, x))) return { ok: true, kind: 'base-red' };
  }
  // A merged ticket's blind audit (levers-audit.mjs), worked under `audit.<its key>`, and a cloud PR's
  // shadow review (shadow-review.mjs) under `shadow.<its key>`: both review and post nothing.
  const reviewOnly = ['audit.', 'shadow.'].find((p) => k.startsWith(p));
  if (reviewOnly) {
    const inner = ticketKind(k.slice(reviewOnly.length));
    if (inner.ok && !['audit', 'base', 'base-red'].includes(inner.kind)) return { ok: true, kind: 'audit' };
  }
  const isSlug = SLUG_KEY.test(k);
  if (/^none\b/.test(tracker)) {
    if (ticketIssue(k) != null) return { ok: true, kind: 'issue' };
    if (isSlug) return { ok: true, kind: 'slug' };
  } else if (tracker && (ticketIssue(k) != null || isSlug)) {
    // A ticket admitted while §4 Tracker was none keeps its kind once the row changes, so it finishes
    // where it started; so does an issue still open in this repo.
    if (inRepoBatch(k)) return { ok: true, kind: ticketIssue(k) != null ? 'issue' : 'slug' };
    if (ticketIssue(k) != null && issueOpen(ticketIssue(k))) return { ok: true, kind: 'issue' };
  }
  const want = [
    pattern && !isNone(pattern) ? `§4 Ticket key pattern (${pattern})` : null,
    others && !isNone(others) ? `a §4 Other work id patterns item (${others.join(' | ')})` : null,
    /^none\b/.test(tracker) ? 'issue-<n> or a lower-case kebab slug (§4 Tracker none)' : null,
    tracker && !/^none\b/.test(tracker) ? `issue-<n> or a slug already in one of this repo's batches, or issue-<n> whose GitHub issue is open (from before §4 Tracker was ${tracker})` : null,
  ].filter(Boolean);
  if (!tracker) want.push('(§4 Tracker is unset — run /desk-setup)');
  return { ok: false, error: `'${k}' is not ${want.join(', or ') || 'a ticket id this config accepts'}` };
}

// A PR taken in by queue.mjs adopt with no ticket of its own: no worker takes it. One adopted with
// --filed (`adopted_ticket`), or under a tracker key or issue-<n> (a ticket, whether or not it was
// adopted before adopt recorded --filed), takes fix and review tries on its PR's branch.
export const ticketedKind = (k) => !!k?.ok && ['tracker', 'issue'].includes(k.kind);
export function adoptedTicketless(t) {
  if (!t?.adopted || t.adopted_ticket) return false;
  return !ticketedKind(ticketKind(t.key));
}

// A ticket's PR body as desk opens it: an issue ticket's (whatever §4 Tracker says now) ends
// `Closes #<n>` so GitHub closes its issue at merge; any other ticket's is left as written.
export const ticketPrBody = (body, key) => (ticketKind(key).kind === 'issue' ? withCloses(body, key) : body);

// ---- branch names ----------------------------------------------------------------------------
// A ticket's branch is pushed by name, so a convention placeholder left in it (`<slug>`), a space,
// or anything `git check-ref-format --branch` refuses makes it unusable (git itself accepts < and >).
// -> why it is unusable, or null
export function branchProblem(name) {
  const b = String(name ?? '');
  if (!b) return 'it is empty';
  if (/[<>]/.test(b)) return 'it still holds a <placeholder>';
  if (/\s/.test(b)) return 'it holds a space';
  try { execFileSync('git', ['check-ref-format', '--branch', b], { stdio: 'ignore' }); } catch { return '`git check-ref-format --branch` refuses it'; }
  return null;
}
// A usable branch for a ticket from its key and summary: the prefix an unusable branch already had,
// else the one its issue type takes.
const BRANCH_PREFIX = { bug: 'fix', chore: 'chore' };
export function branchFor({ key, type, summary, from }) {
  const prefix = /^([a-z]+)\//.exec(String(from ?? ''))?.[1] ?? BRANCH_PREFIX[String(type ?? '').toLowerCase()] ?? 'feat';
  const words = String(summary ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 6); // cut-ok: a list of words
  return [`${prefix}/${key}`, ...words].join('-');
}

// ---- memory --------------------------------------------------------------------------------
// Two numbers answer two different questions; see the autopilot skill's memory section.
//   avail: is there room to START something?  Linux MemAvailable; macOS free+inactive+purgeable+speculative.
//   used:  how big has the VM / machine footprint grown?  Linux MemTotal-MemFree (counts page cache,
//          which WSL's VmmemWSL also counts); macOS total minus free pages.
const GiB = 1024 ** 3;
function linuxMeminfo() {
  try {
    const m = M.parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
    return m.MemTotal ? m : null;
  } catch { return null; }
}
// vm_stat's text as bytes: { free, inactive, speculative, purgeable, avail }, avail being macOS's
// available memory, the four added.
export function parseVmStat(out) {
  const pageSize = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 4096);
  const pages = (label) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(out)?.[1] ?? 0) * pageSize;
  const v = {
    free: pages('Pages free'), inactive: pages('Pages inactive'),
    speculative: pages('Pages speculative'), purgeable: pages('Pages purgeable'),
  };
  return { ...v, avail: v.free + v.inactive + v.speculative + v.purgeable };
}
function macVmStat() {
  try {
    const out = outOrNull(runOnce('vm_stat'));
    return out == null ? null : parseVmStat(out);
  } catch { return null; }
}
export function availableGiB() {
  const stub = Number(process.env.DESK_MEM_AVAIL_GB);
  if (process.env.DESK_MEM_AVAIL_GB && stub >= 0) return stub; // tests
  const m = linuxMeminfo();
  if (m?.MemAvailable) return m.MemAvailable / GiB;
  const v = platform() === 'darwin' ? macVmStat() : null;
  if (v) return v.avail / GiB;
  return freemem() / GiB; // last resort; under-reports, which only ever delays a spawn
}
export function usedGiB() {
  const m = linuxMeminfo();
  if (m) return (m.MemTotal - m.MemFree) / GiB;
  const v = platform() === 'darwin' ? macVmStat() : null;
  if (v) return (totalmem() - v.free) / GiB;
  return (totalmem() - freemem()) / GiB;
}
export function rssGiB() {
  try { return psRows('rss=').reduce((s, r) => s + (r.rss || 0), 0) * 1024 / GiB; } catch { return NaN; }
}

// Every process, read whole from one `ps` (ps-rows.mjs psRows), memoised within a build run.
// Throws when ps cannot be read. `env` adds to ps's environment (e.g. TZ and LC_ALL for lstart).
export { parsePs };
export function psRows(columns, env = {}) {
  return readPs(columns, env, (c, e) => remember(['ps', c, e], () => runPs(c, e)));
}
// The `mem status` line, which `queue.mjs watch` prints under its table too.
export function memStatusLine() {
  return `vmmem=${usedGiB().toFixed(1)}G avail=${availableGiB().toFixed(1)}G rss=${rssGiB().toFixed(1)}G`;
}

export const memCeilingGiB = () => memoryCeiling().gb;

// The WSL page-cache reclaim (vmmem-reclaim.mjs): its machine profile rows, the machine-wide log of its
// runs, and what it reads, vmmem against the grant (MemTotal) and Linux RSS, NaN where unread.
export const reclaimSettings = () => RC.reclaimSettings(machineValue);
export const reclaimLogFile = () => RC.reclaimLogPath(HOME);
// The VM's footprint against its .wslconfig grant (MemTotal), from a /proc/meminfo reading: the one
// figure VMMEM-HIGH is judged on, by the watch (harmSample) and the pass's release (vmmemNow) alike.
const vmmemOf = (m) => ({ usedGiB: m ? (m.MemTotal - m.MemFree) / GiB : NaN, grantGiB: m ? m.MemTotal / GiB : NaN });
export const vmmemNow = () => ({ ...vmmemOf(linuxMeminfo()), rssGiB: rssGiB() });
// Windows' own free memory, which on a WSL host can run out while the VM is still under its grant,
// and then the /mnt/c mount fails and every session on it stops.
// Read through powershell.exe as { gib, why }: gib null where it cannot be read, `why` saying how.
export const WIN_FREE_FLOOR_GIB = 2;
export const WIN_FREE_CLEAR_READINGS = 2;
export function windowsFreeGiB() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, cwd: '/' });
  const out = outOrNull(r);
  if (out == null) return { gib: null, why: r.error ? String(/** @type {NodeJS.ErrnoException} */ (r.error).code ?? r.error.message) : r.signal ? `killed by ${r.signal}` : `exit ${r.status}` };
  // A Windows locale with a decimal comma prints 1,2 for 1.2.
  const gib = Number(out.replace(/\r/g, '').trim().replace(',', '.'));
  return Number.isFinite(gib) && gib >= 0 && out.trim() !== '' ? { gib, why: null } : { gib: null, why: `it printed "${clip(out, 60)}"` };
}
// One Windows free memory reading in, the pass's hold out. Under `floorGiB` holds spawns; once held,
// the hold stays until `clearReadings` readings in a row are back over it, so one good reading on a
// host hovering at the line does not let a spawn through. A reading that fails holds nothing and leaves
// the count where it was. state: { held, over }  ->  { state, hold (the reason, or null), line (to report, or null) }
export function windowsFreeStep(prev, { gib, why = null }, { floorGiB = WIN_FREE_FLOOR_GIB, clearReadings = WIN_FREE_CLEAR_READINGS } = {}) {
  const was = { held: prev?.held === true, over: Number.isInteger(prev?.over) && prev.over > 0 ? prev.over : 0 };
  if (!Number.isFinite(gib)) {
    return { state: was, hold: null, line: `Windows free memory: could not be read${why ? ` (${why})` : ''}, so it holds no spawn this pass` };
  }
  const g = gib.toFixed(1);
  if (gib < floorGiB) return { state: { held: true, over: 0 }, hold: `memory: Windows free memory is ${g}G, under ${floorGiB}G on this WSL host`, line: null };
  if (!was.held) return { state: { held: false, over: 0 }, hold: null, line: null };
  const over = was.over + 1;
  if (over >= clearReadings) {
    return { state: { held: false, over: 0 }, hold: null, line: `Windows free memory: ${g}G, over ${floorGiB}G for ${clearReadings} readings in a row, so its hold on spawns is lifted` };
  }
  return { state: { held: true, over }, hold: `memory: Windows free memory is ${g}G, back over ${floorGiB}G for ${over} of the ${clearReadings} readings in a row that lift its hold`, line: null };
}
// The Windows user's .wslconfig as a path inside WSL: DESK_WSLCONFIG where set (tests), else
// %USERPROFILE% read through cmd.exe and turned into a WSL path; null where either cannot be read.
export function wslconfigPath() {
  if (process.env.DESK_WSLCONFIG) return expandHome(process.env.DESK_WSLCONFIG);
  const win = outOrNull(spawnSync(windowsPath('cmd.exe') ?? 'cmd.exe', ['/c', 'echo %USERPROFILE%'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, cwd: '/' }))?.replace(/\r/g, '');
  if (!win || win.includes('%')) return null;
  const dir = outOrNull(spawnSync('wslpath', ['-u', win], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }));
  return dir ? join(dir, '.wslconfig') : null;
}
// The main checkout's compose stack, in compose's own lookup order, for `docker compose -f`: a `-f`
// turns off the override file compose merges in by itself, so that goes in as a second file; a stack
// the checkout's .env picks with COMPOSE_FILE cannot be named, so it gets none.
// -> { files: [base, override?] | null, byEnv } (worker-settings.mjs and health.mjs start §4 Local services with it).
export function composeStack(root) {
  if (!root) return { files: null, byEnv: false };
  const inRoot = (names) => names.map((f) => `${root}/${f}`).find((f) => existsSync(f));
  let dotEnv = '';
  try { dotEnv = readFileSync(`${root}/.env`, 'utf8'); } catch { /* no .env */ }
  const byEnv = /^\s*(export\s+)?COMPOSE_FILE\s*=/m.test(dotEnv);
  const base = inRoot(['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']);
  const override = base && inRoot(['compose.override.yml', 'compose.override.yaml', 'docker-compose.override.yml', 'docker-compose.override.yaml']);
  return { files: !byEnv && base ? [base, override].filter(Boolean) : null, byEnv };
}
// The service names of §4 Local services items (each `<service> [:<port>]`), and the error of each
// item that does not read: -> { services, errors } (worker-settings.mjs and health.mjs).
export function localServiceNames(items) {
  const services = [], errors = [];
  for (const raw of [].concat(items ?? [])) {
    if (!raw || isNone(raw)) continue;
    const item = parseServicePort(raw);
    if (item.error) errors.push(item.error); else services.push(item.value.service);
  }
  return { services, errors };
}
export function wslOrNot(env = process.env) { try { return isWSL(env); } catch { return false; /* no config here: not known to be WSL */ } }

// Heavy processes (suites, typecheck, dev servers) counted by argv[0]/argv[1], never `pgrep -f`:
// a claude worker carries its briefing in argv (which mentions jest, vitest and tsc), and the
// harness's own `bash -c` wrapper carries the pattern literally, so a -f match counts both.
// Throws when ps cannot be read: an empty list would say nothing heavy is running.
export function heavyProcesses() {
  return heavyFromPs(psRows('pid=,args='), process.pid);
}
// `playwright` only as a whole name: `playwright test` is a suite, an idle `playwright-mcp` server is not.
// `procs` is psRows('pid=,args=') rows.
export function heavyFromPs(procs, selfPid) {
  const rows = [];
  for (const { pid, args } of procs) {
    if (!Number.isInteger(pid) || pid === selfPid) continue;
    const [a0 = '', a1 = '', a2 = ''] = args.split(/\s+/);
    const exe = basename(a0);
    if (['claude', 'bash', 'sh', 'zsh', 'grep', 'ps', 'awk'].includes(exe)) continue;
    // argv[2] only for `python -m <module>`, so a Python suite or server counts the same as a JS one.
    const hay = `${exe} ${basename(a1)}${/^python/.test(exe) && a1 === '-m' ? ` ${a2}` : ''}`;
    if (/jest|vitest|tsc|next-server|next dev|\bplaywright\b(?!-)|storybook|pytest|uvicorn|gunicorn/.test(hay)) rows.push({ pid, args: cutText(args, 160) });
  }
  return rows;
}

// The sustained-high watch: `avail` under the lowest band of §3b "Spawn gate (available memory)",
// held for the window with nothing heavy running. Never vmmem, which counts page cache (macOS sits
// over any ceiling while tens of GiB are free). The band is 2 GiB (the ladder's reclaim row) unless
// the row names a lower one; the `drop to <n>` worker count is not a band.
export function sustainedBandGiB(row = configValue('spawn-gate') ?? '') {
  const bands = String(row).replace(/drop(?:\s+to)?\s*\d+/gi, '').replace(/\d+\s*(?=below)/gi, '')
    .match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return Math.min(2, ...bands);
}
// One sample in, the next state out, plus the line to print (once per episode). state: { since, fired }.
export function sustainedStep(state, { now, avail, heavy }, { band, windowMs }) {
  if (!(avail < band) || heavy > 0) return { state: { since: null, fired: false }, line: null };
  const since = state?.since ?? now;
  if (state?.fired || now - since < windowMs) return { state: { since, fired: !!state?.fired }, line: null };
  const mins = Math.round((now - since) / 60000);
  return { state: { since, fired: true }, line: `SUSTAINED-HIGH: avail=${avail.toFixed(1)}G below ${band}G for ${mins}m with nothing heavy running` };
}

// The window the harm signals are judged over, and the one the pass holds spawns for after one.
export const HARM_WINDOW_MS = 600_000;

// §3b "Swap growth that holds spawns (GB)", "tmpfs /tmp size that holds spawns (GB)" and "WSL VM
// share of its grant that holds spawns (%)": each parsed as its row's type, and a value that does not
// parse, or is not above zero, keeps its default.
export function harmThresholds(read = configValue) {
  const num = (id) => {
    const raw = read(id);
    const r = raw == null ? null : checkRow(ROW_ENTRY.get(id), [String(raw)]);
    return r && !r.errors.length && r.value > 0 ? r.value : Number(rowDefault(id));
  };
  return { swapGrowGiB: num('harm-swap-growth'), tmpfsGiB: num('harm-tmpfs'), vmmemShare: num('harm-vmmem') / 100 };
}

// The harm signals the watch also reads, which preceded real damage where the host's free memory did
// not: swap use growing by `swapGrowGiB` or more within `windowMs`, a kernel OOM kill newer than the
// watch's first reading (`oom` is each kill as oomKills reads it, { key, proc }, or its bare key;
// null when the kernel log cannot be read, undefined off Linux, where none is watched), a worker's log
// gaining a sign one of its commands ran out of memory (`workers`: [{ key, text }], the text each
// log gained since the last sample), a tmpfs /tmp holding `tmpfsGiB` or more (its contents are
// pushed to swap, which looks like a leak), a tmpfs /tmp with `inodeShare` or more of its fixed count
// of inodes used (`tmpInodes`: { used, total }): once every one is used, no file can be made there,
// and every shell on the machine, Claude Code's included, stops; and on WSL the VM's footprint at
// `vmmemShare` or more of its .wslconfig grant (`vmmem`: { usedGiB, grantGiB }), past which it can
// only swap. Each line is said once, and again only after the signal has cleared. `standing` names
// the signals still past their threshold, said or not.
// A worker's exit 137 is not harm when `stops` (readStops) records queue.mjs stop ending that worker
// within STOP_EXPLAINS_MS, since its SIGKILL leaves the same exit, unless memory was under pressure at
// the time: a fresh kernel OOM kill, swap growing, or `availGiB` under `lowAvailGiB`. A heap OOM always
// is. Where the sample can tell, each OOM line ends naming its evidence: the kernel's OOM line, or
// the memory available at the time.
//   sample { now, swapGiB, oom, workers, tmpGiB, tmpInodes, vmmem, availGiB, stops }  ->  { state, lines, standing }
export function harmStep(state, { now, swapGiB, oom, workers, tmpGiB, tmpInodes, vmmem, availGiB = null, stops = null }, { swapGrowGiB = 2, windowMs = HARM_WINDOW_MS, tmpfsGiB = 2, inodeShare = 0.8, vmmemShare = 0.9, lowAvailGiB = 2 } = {}) {
  const st = { swap: [], oomKeys: null, swapFired: false, tmpFired: false, inodesFired: false, vmmemFired: false, oomUnread: false, ...state };
  const lines = [];
  // The kernel OOM kills new on this sample.
  let fresh = [];
  // Past its threshold on this sample, whatever the latch that keeps a line from repeating says.
  const standing = [];
  if (swapGiB != null) {
    const swap = [...st.swap.filter((x) => now - x.at <= windowMs), { at: now, gib: swapGiB }];
    const low = Math.min(...swap.map((x) => x.gib));
    const grew = swapGiB - low;
    if (grew >= swapGrowGiB) standing.push('SWAP-GROWING');
    if (grew >= swapGrowGiB && !st.swapFired) lines.push(`SWAP-GROWING: swap used went from ${low.toFixed(1)}G to ${swapGiB.toFixed(1)}G, up ${grew.toFixed(1)}G in ${Math.round(windowMs / 60000)}m: hold new spawns`);
    st.swapFired = grew >= swapGrowGiB ? true : grew < swapGrowGiB / 2 ? false : st.swapFired;
    st.swap = swap;
  }
  if (oom === undefined) { /* not watched on this platform */ } else if (oom === null) {
    if (!st.oomUnread) lines.push('OOM-UNKNOWN: the kernel log cannot be read (dmesg), so OOM kills are not watched');
    st.oomUnread = true;
  } else {
    st.oomUnread = false;
    // A kill is new when its line was not in the last reading: the ring buffer dropping old kill
    // lines, even while a new kill writes them out, hides nothing. Each line is keyed by its
    // timestamp, or its whole text in a log with none (printk.time off).
    const kills = oom.map((k) => (k != null && typeof k === 'object' ? { key: String(k.key), proc: k.proc ?? null, line: k.line ?? null } : { key: String(k), proc: null, line: null }));
    if (st.oomKeys != null) {
      const was = new Set(st.oomKeys);
      fresh = kills.filter((k) => !was.has(k.key));
      const procs = fresh.map((k) => k.proc).filter(Boolean);
      const dmesg = fresh.find((k) => k.line)?.line;
      if (fresh.length) lines.push(`OOM-KILL: the kernel killed ${fresh.length} process(es) for memory${procs.length ? ` (${procs.join(', ')})` : ''}: drop to the ladder's lowest count${dmesg ? ` (dmesg: ${clip(dmesg)})` : ''}`);
    }
    st.oomKeys = kills.map((k) => k.key);
  }
  const lowAvail = Number.isFinite(availGiB) && availGiB < lowAvailGiB;
  const pressure = fresh.length > 0 || standing.includes('SWAP-GROWING') || lowAvail;
  const dmesg = fresh.find((k) => k.line)?.line;
  const evidence = dmesg ? ` (dmesg: ${clip(dmesg)})` : Number.isFinite(availGiB) ? ` (${availGiB.toFixed(1)}G available at the time${lowAvail ? `, under ${lowAvailGiB}G` : ''})` : '';
  for (const { key, text } of workers ?? []) {
    const stop = stops?.[key];
    const stopped = Number.isFinite(stop?.at) && stop.at <= now + 60_000 && now - stop.at <= STOP_EXPLAINS_MS;
    for (const sig of workerMemSignals(text)) {
      if (sig === KILLED_137 && stopped && !pressure) continue;
      lines.push(`WORKER-OOM: ${key}'s log shows ${sig}: drop to the ladder's lowest count${evidence}`);
    }
  }
  if (tmpGiB != null) {
    if (tmpGiB >= tmpfsGiB) standing.push('TMPFS-HIGH');
    if (tmpGiB >= tmpfsGiB && !st.tmpFired) lines.push(`TMPFS-HIGH: /tmp (tmpfs) holds ${tmpGiB.toFixed(1)}G, which memory pressure pushes to swap, not a leak: see what holds it (du -sh /tmp/*)`);
    st.tmpFired = tmpGiB >= tmpfsGiB ? true : tmpGiB < tmpfsGiB / 2 ? false : st.tmpFired;
  }
  if (tmpInodes?.total > 0) {
    const share = tmpInodes.used / tmpInodes.total;
    if (share >= inodeShare) standing.push('TMPFS-INODES');
    if (share >= inodeShare && !st.inodesFired) {
      lines.push(`TMPFS-INODES: /tmp (tmpfs) has used ${Math.round(share * 100)}% of its inodes (${tmpInodes.used.toLocaleString('en-US')} of ${tmpInodes.total.toLocaleString('en-US')}); once all are used no shell on this computer can start: see what holds them (du --inodes -s /tmp/* | sort -n | tail)`);
    }
    st.inodesFired = share >= inodeShare ? true : share < inodeShare * 0.75 ? false : st.inodesFired;
  }
  if (vmmem?.grantGiB > 0) {
    const share = vmmem.usedGiB / vmmem.grantGiB;
    if (share >= vmmemShare) standing.push('VMMEM-HIGH');
    if (share >= vmmemShare && !st.vmmemFired) {
      lines.push(`VMMEM-HIGH: the WSL VM holds ${vmmem.usedGiB.toFixed(1)}G of its ${vmmem.grantGiB.toFixed(1)}G .wslconfig grant (${Math.round(share * 100)}%), past which it can only swap: hold new spawns`);
    }
    st.vmmemFired = share >= vmmemShare ? true : share < vmmemShare - 0.05 ? false : st.vmmemFired;
  }
  return { state: st, lines, standing };
}

// The signs in a worker log's text that one of its commands ran out of memory: Node's fatal heap
// error opening a line of a failed tool call's output, or a failed call the Bash tool reports as
// killed by SIGKILL (exit 137, what the OOM killer sends). Only failed tool results are read, decoded,
// so a file read, a grep or the worker's own prose that quotes either is not one.
const KILLED_137 = 'a command killed with exit 137 (SIGKILL)';
export function workerMemSignals(text) {
  const failed = toolResults(text).filter((r) => r.failed).map((r) => r.text);
  return [
    ...(failed.some((t) => /^FATAL ERROR:.*JavaScript heap out of memory/m.test(t)) ? ['JavaScript heap out of memory'] : []),
    ...(failed.some((t) => /^Exit code 137\b/.test(t)) ? [KILLED_137] : []),
  ];
}
// A kernel line quoted as evidence, cut to a length a hold line can carry.
const clip = (s, n = 200) => clipText(String(s).trim(), n);

// The worker stops queue.mjs stop records, $DESK_STATE/worker-stops.json: { <key>: { at, pids } }, `at`
// the time (ms) it began ending the worker and `pids` every process of the worker it signalled. Each
// ticket keeps its latest stop; one older than a day is dropped. The memory watch reads it so the exit
// 137 the stop's SIGKILL leaves in the worker's log is not taken for an OOM kill.
export const STOPS_FILE = 'worker-stops.json';
// How long after a stop an exit 137 in that worker's log is put down to it: well past the watch's
// default 30s sample, and the stop's own grace and kill waits.
export const STOP_EXPLAINS_MS = 300_000;
export function readStops(state) {
  try { const rec = JSON.parse(readFileSync(join(state, STOPS_FILE), 'utf8')); return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : {}; } catch { return {}; }
}
export function recordStop(state, { key, at, pids }, now = Date.now()) {
  const rec = Object.fromEntries(Object.entries(readStops(state)).filter(([, s]) => Number.isFinite(s?.at) && now - s.at <= 86_400_000));
  rec[key] = { at, pids: [...pids] };
  writeJsonAtomic(join(state, STOPS_FILE), rec);
  return rec;
}

// What each worker log in `dir` gained since `seen` ({ <file>: bytes read }), in whole lines, as
// { seen, chunks: [{ key, text }] } with the key the log's ticket. The first reading (seen null)
// takes every log as read so far, so only what is written after the watch starts counts; a log that
// shrank was rewritten and is read from its start.
const LOG_TAIL_MAX = 16 * 1024 * 1024;
export function workerLogTail(dir, seen) {
  const next = {};
  const chunks = [];
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.log')); } catch { return { seen: seen ?? {}, chunks }; }
  for (const f of names) {
    let fd = null;
    try {
      const size = statSync(join(dir, f)).size;
      let from = seen == null ? size : (seen[f] ?? 0);
      if (size < from) from = 0;
      next[f] = from;
      if (size === from) continue;
      const buf = Buffer.alloc(Math.min(size - from, LOG_TAIL_MAX));
      fd = openSync(join(dir, f), 'r');
      const n = readSync(fd, buf, 0, buf.length, from);
      const end = buf.lastIndexOf(0x0a, n - 1) + 1 || (n === LOG_TAIL_MAX ? n : 0);
      if (!end) continue;
      next[f] = from + end;
      chunks.push({ key: f.slice(0, -'.log'.length), text: buf.toString('utf8', 0, end) });
    } catch { /* gone between the listing and the read */ } finally { if (fd != null) closeSync(fd); }
  }
  return { seen: next, chunks };
}

// The harm record the watch keeps for the pass, $DESK_STATE/mem-harm.json: { <SIGNAL>: { at, line } },
// `at` the last time the signal was said or still stood (ms). OOM-UNKNOWN is not harm and is left out.
export const HARM_FILE = 'mem-harm.json';
export function harmRecord(prev, { now, lines, standing }) {
  const rec = { ...(prev ?? {}) };
  for (const line of lines) {
    const signal = /^([A-Z-]+):/.exec(line)?.[1];
    if (signal && signal !== 'OOM-UNKNOWN') rec[signal] = { at: now, line };
  }
  for (const s of standing) if (rec[s]) rec[s] = { ...rec[s], at: now };
  return rec;
}
export const writeHarmRecord = (state, rec) => writeJsonAtomic(join(state, HARM_FILE), rec);
export function readHarmRecord(state) {
  try { const rec = JSON.parse(readFileSync(join(state, HARM_FILE), 'utf8')); return rec && typeof rec === 'object' ? rec : null; } catch { return null; }
}
// The signals said or standing within `windowMs` of `now`, newest first: [{ signal, at, line }].
// A record that is missing or does not read holds nothing.
export function harmHold(state, now = Date.now(), windowMs = HARM_WINDOW_MS) {
  return Object.entries(readHarmRecord(state) ?? {}).filter(([, r]) => Number.isFinite(r?.at) && now - r.at <= windowMs && r.at <= now + 60_000)
    .map(([signal, r]) => ({ signal, at: r.at, line: String(r.line ?? signal) })).sort((a, b) => b.at - a.at);
}

// The OOM kills in a kernel log, each keyed by its timestamp in seconds since boot, or by its whole
// line where it has none: one `Out of memory: Killed process` line per kill, global or a cgroup's
// (`Memory cgroup out of memory: …`); the `oom-kill:` summary beside a global one is not counted.
// `proc` names the killed process, `<name> (pid <pid>)`, or null where the line does not; `line` is the
// kernel's line itself, the evidence a hold names.
export const oomKills = (dmesg) => String(dmesg).split('\n').filter((l) => /out of memory: Killed process/i.test(l))
  .map((l) => {
    const m = /^\[\s*(\d+(?:\.\d+)?)\]/.exec(l);
    const p = /Killed process (\d+) \(([^)]*)\)/i.exec(l);
    return { key: m ? Number(m[1]) : l.trim(), proc: p ? `${p[2]} (pid ${p[1]})` : null, line: l.trim() };
  });

// What harmStep reads on this computer: swap from /proc/meminfo, OOM-killer lines from dmesg, /tmp
// when it is a tmpfs, and on WSL the VM's footprint against MemTotal, which is its .wslconfig grant.
// Each is null where it cannot be read. On macOS only swap is read, `sysctl vm.swapusage`'s used
// figure through `load`, leases.mjs sampleLoad, which the caller passes: leases.mjs run as a CLI
// imports this module, so importing it here would never settle. Elsewhere off Linux none is read
// (oom undefined). `plat` is tests'.
export function harmSample({ plat = platform(), load = null } = {}) {
  // macOS has no kernel OOM log or tmpfs to read here; its pressure level stays with admission.mjs.
  if (plat === 'darwin') return { swapGiB: load?.({ platform: 'darwin' }).swap_used_gb ?? null, oom: undefined, tmpGiB: null, tmpInodes: null, vmmem: null };
  // Elsewhere off Linux there is nothing to read: nothing is watched, and nothing said.
  if (plat !== 'linux') return { swapGiB: null, oom: undefined, tmpGiB: null, tmpInodes: null, vmmem: null };
  const m = linuxMeminfo();
  const swapGiB = m?.SwapTotal != null && m?.SwapFree != null ? (m.SwapTotal - m.SwapFree) / GiB : null;
  const vmmem = m && wslOrNot() ? vmmemOf(m) : null;
  let oom = null;
  try {
    const out = execFileSync('dmesg', [], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
    oom = oomKills(out);
  } catch { /* dmesg_restrict, or no dmesg */ }
  const { gib: tmpGiB, inodes: tmpInodes } = tmpfsUsage();
  return { swapGiB, oom, tmpGiB, tmpInodes, vmmem };
}

// What a tmpfs /tmp holds: { gib, inodes: { used, total } }, each null where /tmp is no tmpfs or
// cannot be read.
export function tmpfsUsage() {
  try {
    const tmpfs = readFileSync('/proc/mounts', 'utf8').split('\n').some((l) => { const f = l.split(' '); return f[1] === '/tmp' && f[2] === 'tmpfs'; });
    if (tmpfs) {
      const st = statfsSync('/tmp');
      return { gib: ((st.blocks - st.bfree) * st.bsize) / GiB, inodes: { used: st.files - st.ffree, total: st.files } };
    }
  } catch { /* not Linux */ }
  return { gib: null, inodes: null };
}

// ---- misc ----------------------------------------------------------------------------------
export const uuid = () => randomUUID();

// Probe by connecting, which works the same on Linux and macOS and needs no ss/lsof.
// Whether anything accepts a connection on host:port (a listener on the wildcard address counts).
export function probePort(port, host, timeoutMs = 400) {
  return new Promise((res) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); res(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
export function portInUse(port, timeoutMs = 400) {
  return Promise.all([probePort(port, '127.0.0.1', timeoutMs), probePort(port, '::1', timeoutMs)]).then((r) => r.some(Boolean));
}

// ---- the session's permission mode ---------------------------------------------------------
// A `permissions.defaultMode` of `dontAsk` refuses AskUserQuestion and Monitor, which an
// orchestrator (and /desk-setup's interview) cannot work without. Workers are unaffected: they run
// with `--setting-sources ""` and their own settings file. The files are read in Claude Code's
// precedence order, highest first, so the first one that sets it is the mode a session starts in.
export const DONTASK_WARNING = 'defaultMode is dontAsk: the orchestrator cannot ask questions or run monitors';

export function defaultModeIn(root, home = HOME) {
  const files = [
    ...(root ? [join(root, '.claude', 'settings.local.json'), join(root, '.claude', 'settings.json')] : []),
    join(home, '.claude', 'settings.json'),
  ];
  for (const file of files) {
    let mode;
    try { mode = JSON.parse(readFileSync(file, 'utf8'))?.permissions?.defaultMode; }
    catch { continue; } // missing or unreadable: Claude Code skips it too
    if (typeof mode === 'string' && mode) return { mode, file };
  }
  return { mode: null, file: null };
}

export const sessionDefaultMode = () => defaultModeIn(git(currentRepo().dir, 'rev-parse', '--show-toplevel') || null);

// ---- config drift --------------------------------------------------------------------------
// What a repo's config has fallen behind on: rows the template has that the file lacks, rows set to
// `ask` that a batch with nobody watching can only park on, and a settings file that starts sessions
// in dontAsk. /desk-setup shows it on a re-run; `desk-env drift --all` checks every repo.
// The checkout's own template wins, so a run from the checkout reads the template it ships with.
export function templatePath() {
  if (process.env.DESK_CONFIG_TEMPLATE) return expandHome(process.env.DESK_CONFIG_TEMPLATE);
  const sibling = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'desk-config.md');
  return existsSync(sibling) ? sibling : join(skillsDir(), 'desk-setup', 'references', 'desk-config.template.md');
}

// `ask` on these rows is a park in an unattended batch: there is nobody to ask.
export const STALLING_ROWS = Object.freeze({
  'git-push': 'every worker parks before it pushes',
  'pr-open': 'every worker parks before it opens its PR',
  'pr-self-review-comment': 'every worker parks before it posts its review',
  'pr-ready': 'worker PRs stay drafts, so nothing merges without you',
  'pr-merge-green': 'green PRs wait for you to merge them',
  'autopilot-merge': 'the merge driver does not merge green PRs, so they wait for you',
});
// Unprotected, nothing on GitHub stops a red merge, so these stay recommended at `ask` (desk-setup §2).
const MERGE_ROWS = new Set(['pr-merge-green', 'autopilot-merge']);

// §3 grants that do anything only where a GitHub repository setting is on: the setting's field in
// GET repos/<owner>/<name>, and its name in GitHub's settings.
export const GITHUB_GRANTS = Object.freeze({
  'pr-auto-merge': { field: 'allow_auto_merge', setting: 'auto-merge' },
});
// Each GITHUB_GRANTS row at yes or ask while GitHub has its setting off: -> [{ key, value, setting, field, repo }].
// `read(repo)` returns GET repos/<repo>, or null where it cannot be read (no gh, no access), which
// reads as unknown, not off. It is called only for a row at yes or ask, and once.
export function githubGrantDrift(parsed, read) {
  const s3 = parsed.sections?.['3']?.byKey ?? {};
  let repo = null;
  try { repo = configValueIn(parsed, 'gh-repo'); } catch { /* unset or unreadable */ }
  if (unset(repo) || isNone(repo)) return [];
  const out = [];
  let settings;
  for (const [key, { field, setting }] of Object.entries(GITHUB_GRANTS)) {
    const v = s3[norm(key)]?.value;
    const value = unset(v) ? 'no' : permValue(key, v);
    if (value !== 'yes' && value !== 'ask') continue;
    if (settings === undefined) { try { settings = read(repo) ?? null; } catch { settings = null; } }
    if (settings?.[field] === false) out.push({ key, value, setting, field, repo });
  }
  return out;
}
// GET repos/<repo> through gh, or null where gh cannot read it.
export function ghRepoSettings(repo) {
  try { return JSON.parse(execFileSync('gh', ['api', `repos/${repo}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 })); } catch { return null; }
}

// ---- a gateway test key's provider-side budget ------------------------------------------------
// The second line behind desk's spend ledger: the AI Gateway's own per-key budget. A repo whose spend
// source (spend-check.mjs sources.json) names a gateway key is checked: drift warns where the key has
// no active budget, or one that would allow more than the repo's monthly budget in a calendar month.
// The most refreshes of each period one calendar month can hold: a 31-day month starting on a Sunday
// touches six weeks (from Monday 00:00 UTC), and a budget that never resets is spent once.
export const BUDGET_PERIODS_PER_MONTH = Object.freeze({ daily: 31, weekly: 6, monthly: 1, none: 1 });
export const GATEWAY_BUDGETS = 'https://api.vercel.com/ai-gateway/budgets/list';
const BUDGET_PAGES = 20;

// The budgets in one page of GET /ai-gateway/budgets/list, checked field by field: -> { budgets:
// [{ scopeType, scopeId, limitAmount (dollars), refreshPeriod, active, archived }], nextCursor }. Throws
// naming what was unexpected rather than reading a malformed budget as none.
export function parseBudgetList(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.budgets)) throw new Error('unexpected gateway budget list: no budgets');
  const budgets = body.budgets.map((b) => {
    const limit = typeof b?.limitAmount === 'string' && /^\d+(\.\d+)?$/.test(b.limitAmount) ? Number(b.limitAmount) : b?.limitAmount;
    if (typeof b?.scopeType !== 'string' || typeof b?.scopeId !== 'string') throw new Error('unexpected gateway budget list: a budget without its scope');
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) throw new Error('unexpected gateway budget list: a budget without a limitAmount');
    if (!Object.hasOwn(BUDGET_PERIODS_PER_MONTH, b.refreshPeriod)) throw new Error(`unexpected gateway budget list: refreshPeriod ${JSON.stringify(b.refreshPeriod)}`);
    if (typeof b.active !== 'boolean' || typeof b.archived !== 'boolean') throw new Error('unexpected gateway budget list: a budget without active and archived');
    return { scopeType: b.scopeType, scopeId: b.scopeId, limitAmount: limit, refreshPeriod: b.refreshPeriod, active: b.active, archived: b.archived };
  });
  return { budgets, nextCursor: typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null };
}

// The api-key budgets of gateway source `source` ({ teamId, tokenSecret }), read with a Vercel access
// token resolved from AWS Secrets Manager (`tokenSecret`, its id) as the check runs: no file holds it,
// and no error names it. -> budgets; throws with the reason.
/**
 * @param {{ teamId?: string, tokenSecret?: string }} source
 * @param {{ fetch?: typeof globalThis.fetch, resolveSecret?: (id: string) => { value?: string, error?: string } }} [opts]
 */
export async function listGatewayBudgets(source, { fetch = globalThis.fetch, resolveSecret } = {}) {
  if (!source?.tokenSecret) throw new Error('its gateway source names no tokenSecret (the Secrets Manager id of a Vercel access token)');
  const resolve = resolveSecret ?? (await import('./host-actions.mjs')).awsSecret;
  const got = resolve(String(source.tokenSecret));
  if (!got?.value) throw new Error(`the Vercel token ${source.tokenSecret} could not be resolved: ${got?.error ?? 'no value'}`);
  const out = [];
  let cursor = null;
  for (let page = 0; page < BUDGET_PAGES; page++) {
    const q = new URLSearchParams({ scopeType: 'api-key', includeDefaultCovered: 'true', limit: '200', ...(source.teamId ? { teamId: String(source.teamId) } : {}), ...(cursor ? { cursor } : {}) });
    let res;
    try { res = await fetch(`${GATEWAY_BUDGETS}?${q}`, { headers: { Authorization: `Bearer ${got.value}` }, signal: AbortSignal.timeout(30_000) }); } catch (e) {
      throw new Error(`the gateway budget list could not be fetched: ${e?.cause?.code ?? e?.name ?? 'error'}`);
    }
    if (!res.ok) throw new Error(`the gateway budget list answered HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw new Error('unexpected gateway budget list: not JSON'); }
    const p = parseBudgetList(body);
    out.push(...p.budgets);
    if (!p.nextCursor) return out;
    cursor = p.nextCursor;
  }
  throw new Error(`the gateway budget list ran past ${BUDGET_PAGES} pages`);
}

// The doctor's budget findings for `repo` (as the spend rows name it) with gateway source `source`
// ({ apiKeyId, … }), against `monthlyCents`, its monthly budget: [] when its key's budget allows no more
// than that in a month, else [{ repo, kind: 'none' | 'over' | 'unread', … }]. `list(source)` returns the
// key budgets (listGatewayBudgets, or a test's stub). No source, no finding.
export async function gatewayBudgetDrift({ repo, source, monthlyCents, list = listGatewayBudgets }) {
  if (!source) return [];
  if (!source.apiKeyId) return [{ repo, kind: 'unread', why: 'its gateway source names no apiKeyId' }];
  let budgets;
  try { budgets = await list(source); } catch (e) { return [{ repo, kind: 'unread', key: source.apiKeyId, why: e.message }]; }
  const id = String(source.apiKeyId).replace(/^api_key_id_/, '');
  const mine = budgets.filter((b) => b.scopeType === 'api-key' && b.scopeId === id && b.active && !b.archived);
  if (!mine.length) return [{ repo, kind: 'none', key: source.apiKeyId, monthlyCents }];
  // Several budgets on one key: the tightest one stops spend first.
  const allow = mine.map((b) => ({ ...b, monthCents: Math.round(b.limitAmount * 100) * BUDGET_PERIODS_PER_MONTH[b.refreshPeriod] }))
    .sort((a, b) => a.monthCents - b.monthCents)[0];
  return allow.monthCents > monthlyCents ? [{ repo, kind: 'over', key: source.apiKeyId, monthlyCents, budget: allow }] : [];
}
export function budgetLine(b) {
  if (b.kind === 'unread') return `BUDGET   ${b.repo}'s gateway test key${b.key ? ` ${b.key}` : ''} has an unverified provider-side budget: ${b.why}`;
  if (b.kind === 'none') return `BUDGET   ${b.repo}'s gateway test key ${b.key} has no provider-side budget, so only desk's ledger stops its spend: set one that allows at most ${dollars(b.monthlyCents)} a month`;
  const { limitAmount, refreshPeriod, monthCents } = b.budget;
  return `BUDGET   ${b.repo}'s gateway test key ${b.key} has a ${refreshPeriod} budget of ${dollars(Math.round(limitAmount * 100))}, which allows up to ${dollars(monthCents)} in a month, over its monthly budget of ${dollars(b.monthlyCents)}: lower it`;
}
// The budget findings of the repo `parsed` configures, from the spend sources on this computer.
export async function repoBudgetDrift(parsed) {
  let repo = null;
  try { repo = configValueIn(parsed, 'gh-repo'); } catch { /* unset or unreadable */ }
  if (unset(repo) || isNone(repo)) return [];
  const name = spendRepoName(repo);
  let sources;
  try { sources = readSources(sourcesFile()); } catch (e) { return [{ repo: name, kind: 'unread', why: `${sourcesFile()} could not be read: ${e.message}` }]; }
  return gatewayBudgetDrift({ repo: name, source: sources[name]?.gateway, monthlyCents: spendRow(name).monthly });
}

// The asks a §3 row's setting brings, as `drift --rows` lists them: yes, no and never ask nothing;
// ask asks on each use, which with autopilot-workers yes stalls the worker that reached it; stop
// writes the case up and waits on each use; branch-delete's merged deletes merged branches unasked.
export function askVolume(value, workers) {
  if (value === 'ask') return `one ask per use${workers ? ', each one stalling a worker until you answer' : ''}`;
  if (value === 'stop') return 'one stop per use: desk writes it up and waits for you';
  if (value === 'yes') return 'no asks: done without asking';
  if (value === 'merged') return 'no asks: done without asking, for merged branches only';
  return value === 'unset' ? 'no asks: reads as no, so never done' : 'no asks: never done';
}
// Each §3 row the config has, in file order, with its expected asks: -> [{ key, value, volume }]. A
// blank or TODO row is `unset`; a row whose value is not a permission (Worker permission mode) is left out.
export function askRows(parsed) {
  const s3 = parsed.sections?.['3']?.byKey ?? {};
  const workers = /^yes\b/i.test(String(s3['autopilot-workers']?.value ?? '').trim());
  const out = [];
  for (const [key, { value: v }] of Object.entries(s3)) {
    const value = unset(v) ? 'unset' : permMatch(key, v);
    if (value) out.push({ key, value, volume: askVolume(value, workers) });
  }
  return out;
}
export const askLines = (rows) => rows.map((r) => `ASKS     §3 ${r.key} ${r.value}: ${r.volume}`);

// -> { missing: [{section, label}], stalls: [{key, reason}], unlisted, invalid, conflicts, noDev, weight, dontAsk: file | null }
// A row's items for drift's own checks, or null where configValuesIn refuses the row (`none` beside
// other items): invalidRows names that row INVALID, so drift reports it and goes on to the next repo.
export function driftValues(parsed, id) {
  try { return configValuesIn(parsed, id); } catch (e) { if (e instanceof DeskConfigError) return null; throw e; }
}

// A worker session's start-up use, per window: the median share of the window its context held at the
// handoff hook's first check (the `start` its state in `stateDir` stamps), over the last
// STARTUP_SESSIONS sessions run in the repo's primary root or under its worktrees directory.
const STARTUP_SESSIONS = 10;
export function startupShares(stateDir, root, worktrees) {
  let files = [];
  try { files = readdirSync(stateDir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const by = new Map();
  for (const f of files) {
    let s = null;
    try { s = JSON.parse(readFileSync(join(stateDir, f), 'utf8'))?.start; } catch { continue; }
    const used = Number(s?.used);
    const window = Number(s?.window);
    const at = String(s?.root ?? '');
    if (!(used > 0 && window > 0) || !(at === root || (worktrees && at.startsWith(`${worktrees}/`)))) continue;
    if (!by.has(window)) by.set(window, []);
    by.get(window).push({ share: (100 * used) / window, at: Number(s.at) || 0 });
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([window, list]) => {
    const last = list.sort((a, b) => b.at - a.at).slice(0, STARTUP_SESSIONS).map((x) => x.share);
    return { window, n: last.length, median: quantile(last, 0.5) };
  });
}

// §2 handoff rows a fresh session's measured start-up use already reaches, read as the hook reads
// them (45 unset; the 1M row unset is the first row's value; 0 is off): -> [{ row, pct, window, share, n }].
export function startupDrift(parsed, root, stateDir = join(deskHome(), 'handoff')) {
  if (!root) return [];
  const row = (id, fallback) => {
    let v = '';
    try { v = String(configValueIn(parsed, id) ?? '').trim().replace(/%$/, ''); } catch { /* unreadable: the default */ }
    const n = Number(v);
    return v !== '' && n >= 0 && n < 100 ? n : fallback;
  };
  const pct = row('handoff-pct', 45);
  const pct1m = row('handoff-pct-1m', pct);
  let worktrees = null;
  try { worktrees = expandHome(configValueIn(parsed, 'worktrees-dir') ?? '').replace(/\/+$/, '') || null; } catch { /* unset */ }
  worktrees ??= `${root}-worktrees`;
  return startupShares(stateDir, root, worktrees).flatMap(({ window, n, median }) => {
    const p = window >= 1_000_000 ? pct1m : pct;
    return p > 0 && median >= p ? [{ row: window >= 1_000_000 ? 'Handoff at context % on a 1M window' : 'Handoff at context %', pct: p, window, share: median, n }] : [];
  });
}

// What a §3 standing row (standing.mjs) the config lacks keeps desk doing: its class's answer from the
// rows it reads while unset, the older rows or, for a production class, `ask`. -> { value, restates, why },
// null for any other row. `restates` where writing `value` changes nothing desk does: every answer but
// merge's `ask`, which while unset still merges a batch approved at Stage 3 and at the row merges none
// (mergeGrant), so `tap`, which merges what the batch's one item approves, is the nearest and is the
// person's to take.
export function standingKeep(id, parsed) {
  const cls = Object.keys(STANDING_CLASSES).find((c) => STANDING_CLASSES[c].row === id);
  if (!cls) return null;
  const a = standingAnswer(cls, parsed);
  if (cls === 'merge' && a.answer === 'ask') return { value: 'tap', restates: false,
    why: `${a.why}, so desk merges a batch's green PRs only once you approve the batch at Stage 3; tap keeps that as one item per batch, pinned to the heads it shows` };
  return { value: a.answer, restates: true, why: a.why };
}

// A MISSING standing row's line: the value that keeps what desk does now first, the template's after it.
const keepText = (k) => `; recommended ${k.value}, which keeps what desk does now (${k.why})${k.template && k.template !== k.value ? `; the template's ${k.template} is the alternative` : ''}`;

export function configDrift({ config, template = templatePath(), root = null, home = HOME }) {
  if (!existsSync(template)) throw new DeskConfigError(`desk-env drift: no template at ${template}: run ./install.sh, or set DESK_CONFIG_TEMPLATE`);
  const parsed = parseConfigFile(config);
  const have = new Set(parsed.rows.map((r) => `${r.section}\t${r.id}`));
  const tRows = tableRows(readFileSync(template, 'utf8'));
  const missing = parseConfigFile(template).rows.filter((r) => !have.has(`${r.section}\t${r.id}`))
    .map(({ section, byKey, label, id }) => {
      const keep = section === '3' ? standingKeep(id, parsed) : null;
      if (!keep) return { section, label: byKey ? label : `"${label}"` };
      const t = tRows.find((r) => r.section === '3' && r.id === id);
      const cell = (name) => (t?.cells[t.header.indexOf(name)] ?? '').trim();
      return { section, label, keep: { ...keep, template: cellItems(cell('recommended'))[0] ?? null,
        what: cell('capability').replace(/\s*\([^()]*\)\s*$/, '').replace(/`/g, '') } };
    });
  const perm = (key) => parsed.sections['3']?.byKey[key]?.value?.trim().toLowerCase() ?? '';
  const stalls = [];
  if (/^yes\b/.test(perm('autopilot-workers'))) {
    const unprotected = isNone(configValueIn(parsed, 'branch-protection') ?? '');
    for (const [key, reason] of Object.entries(STALLING_ROWS)) {
      if (unprotected && MERGE_ROWS.has(key)) continue;
      if (/^ask\b/.test(perm(key))) stalls.push({ key, reason });
    }
  }
  const { mode, file } = defaultModeIn(root, home);
  // Command items a worker's settings cannot allow: every worker is refused them.
  const unlisted = [];
  for (const id of [...WORKER_COMMAND_IDS, 'worker-measure-cmds']) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const why = commandItemProblem(parseCommandItem(item).cmd);
      if (why) unlisted.push({ row: CONFIG_ROWS[id].row, item, why });
    }
  }
  const zones = driftValues(parsed, 'tz-test-cmd');
  for (const item of zones && !isNone(zones) ? zones : []) {
    const why = tzItemProblem(item);
    if (why) unlisted.push({ row: CONFIG_ROWS['tz-test-cmd'].row, item, why });
  }
  // With §3 worker-local-services yes, a §4 Local services item the service-port type cannot read, which
  // worker-settings therefore does not allow-list.
  const services = driftValues(parsed, 'local-services');
  if (/^yes\b/.test(perm('worker-local-services')) && services && !isNone(services)) {
    for (const item of services) {
      if (parseServicePort(item).error) unlisted.push({ row: CONFIG_ROWS['local-services'].row, item, why: `is not ${SERVICE_PORT_FORM}` });
    }
  }
  // §4 Suite weight set in both places and disagreeing: the committed value wins, so the row is stale.
  const w = suiteWeightIn(parsed, root);
  const weight = w.committed && w.row != null && w.row !== w.committed.value ? { row: w.row, committed: w.committed.value, file: w.committed.file } : null;
  return { missing, stalls, unlisted, invalid: invalidRows(parsed), conflicts: forcedConflicts(parsed), noDev: root ? devServerGaps(parsed, root) : [], unbound: unboundRuns(parsed, root), weight,
    startup: startupDrift(parsed, root), dontAsk: mode === 'dontAsk' ? file : null, noCap: root ? noCapRuns(parsed, root) : [],
    wholeLint: root ? wholeLintRuns(parsed, root) : [] };
}

// §4 Lint items that run ESLint over a whole package while §4 Related lint is unset, each with the
// Related lint item to propose (lint-scope.mjs wholeLint): -> [{ item, why, related }]. A Related lint
// row that is set, `none` included, is a decision, so it names none.
export function wholeLintRuns(parsed, root) {
  if (driftValues(parsed, 'related-lint-cmd')) return [];
  const values = driftValues(parsed, 'lint-cmd');
  if (!values || isNone(values)) return [];
  const pmItems = driftValues(parsed, 'package-manager');
  const pm = TS.packageManager(root, pmItems && !isNone(pmItems) ? pmItems[0] : null);
  return values.flatMap((item) => {
    const { dir, cmd } = parseCommandItem(item);
    const w = LS.wholeLint(cmd, { scripts: readPackage(root, dir)?.scripts ?? {}, pm, flat: flatEslint(root, dir) });
    return w ? [{ item, why: w.why, related: `${dir === '.' ? '' : `${dir}: `}${w.proposal}` }] : [];
  });
}

const whole = (v) => (/^\d+$/.test(String(v ?? '').trim()) && Number(v) >= 1 ? Number(v) : null);

// §4 Unit tests items whose run takes the JEST_WORKER_CAP fallback (run-bounds.mjs bound's `env`)
// where the variable cannot reach Jest (jest-cap-reach.mjs capReach): -> [{ row, item, why, drop }],
// one per file to change.
export function noCapRuns(parsed, root) {
  const values = driftValues(parsed, 'test-cmd');
  if (!values || isNone(values)) return [];
  let cap = null;
  try { cap = whole(configValueIn(parsed, 'test-cap')); } catch { /* unset */ }
  cap ??= whole(machineValue('test-cap'));
  const out = [];
  for (const item of values) {
    const { dir, cmd } = parseCommandItem(item);
    const ws = cmd.trim().split(/\s+/).filter(Boolean);
    const cwd = join(root, dir);
    const r = boundRun(ws, { jest: 4, turbo: 1 }, { cwd });
    if (!r.env) continue;
    for (const drop of capReach(r.words, { cwd, root, cap })) out.push({ row: CONFIG_ROWS['test-cmd'].row, item, why: r.why, drop });
  }
  return out;
}

// §4 Unit tests and Typecheck items that start Jest with no worker cap or `turbo run` with no
// --concurrency (run-bounds.mjs unbounded), each with its bounded form at the test cap and the
// profile's turbo-concurrency: -> [{ row, item, why, bounded }].
export function unboundRuns(parsed, root) {
  let jest = null;
  try { jest = whole(configValueIn(parsed, 'test-cap')); } catch { /* unset */ }
  const limits = { jest: jest ?? undefined, turbo: whole(machineValue('turbo-concurrency')) ?? undefined };
  const out = [];
  for (const id of ['test-cmd', 'typecheck-cmd']) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const { dir, cmd } = parseCommandItem(item);
      const u = unboundedRun(cmd, { root, dir, limits });
      if (u) out.push({ row: CONFIG_ROWS[id].row, item, why: u.why, bounded: `${dir === '.' ? '' : `${dir}: `}${u.bounded}` });
    }
  }
  return out;
}

// The rows another row settles (the schema's forced rules), as the config file has the settling rows:
// -> forcedRows' list. A settling row drift names INVALID settles nothing here.
export const forcedIn = (parsed) => forcedRows((id) => driftValues(parsed, id));
// Each set row that contradicts the value a forced rule settles it to: -> [{ ...forced row, set }].
export function forcedConflicts(parsed) {
  return forcedIn(parsed).flatMap((f) => {
    const set = PERMISSION_KEYS[f.id] ? permissionOrUnset(f.id, parsed) : repoValueIn(parsed, f.id, DECLARED_ROWS);
    return set == null || set.toLowerCase() === f.value ? [] : [{ ...f, set }];
  });
}
const conflictLine = (c) => `CONFLICT §${c.section} ${c.label} is ${c.set}, but §${c.by.section} ${c.by.label} is ${c.by.value}, which settles it ${c.value}: ${c.reason}`;
// A `desk-env forced` line: the row, the value it is settled to, and why.
export const forcedLine = (f) => `FORCED   §${f.section} ${f.label} ${f.value}: §${f.by.section} ${f.by.label} is ${f.by.value}, so ${f.reason}`;

// Every set row of the config file whose items do not fit the type the schema declares for it, as the
// file has it (no machine fallback or override): -> [{ section, label, item, error, fatal }].
export function invalidRows(parsed) {
  const out = [];
  for (const e of ROWS) {
    let items;
    if (e.kind === 'perm') {
      const row = parsed.sections['3']?.byKey[norm(e.label)];
      items = unset(row?.value) ? null : ownCellPerm(e) ? row.items : [row.value];
    } else if (e.kind === 'table') {
      items = tableItemsIn(parsed, e.id);
    } else {
      const row = parsed.sections[e.section]?.byName[norm(e.label)];
      items = !row || unset(row.value) ? null : row.items.filter((x) => !unset(x));
    }
    if (!items?.length) continue;
    for (const { item, error, fatal } of checkRow(e, items).errors) out.push({ section: e.section, label: e.label, item, error, fatal });
  }
  return out;
}

// An INVALID line: the row, then the reader's own words where they already name the row, else the item.
export const invalidLine = ({ section, label, item, error }) => {
  const own = error.replace(/^desk(-env)?: /, '');
  const head = `config §${section} "${label}" `;
  if (own.startsWith(head)) return `INVALID  §${section} ${label} ${own.slice(head.length)}`;
  return `INVALID  §${section} ${label}${item != null && !own.includes(item) ? ` item "${item}"` : ''}: ${own}`;
};

// App directories the other §4 command rows name, whose package.json has a `dev` script, that §4 Dev
// server has no item for: a worker on a ticket there is refused that app's dev server. A Dev server
// item's own directory serves it, and so does a `--filter`/`-F` naming its package or path. The root
// is never a gap: its `dev` script runs the workspace, not a second app.
// -> [{ dir, rows: [row name] }]. None while the Dev server row is unset or `none`.
export function devServerGaps(parsed, root) {
  const dev = driftValues(parsed, 'dev-cmd');
  if (!dev || isNone(dev)) return [];
  const served = devServed(dev);
  const pkg = (dir) => readPackage(root, dir);
  const named = new Map();
  for (const id of WORKER_COMMAND_IDS.filter((x) => x !== 'dev-cmd')) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const { dir } = parseCommandItem(item);
      if (dir === '.' || served.has(dir)) continue;
      if (!named.has(dir)) named.set(dir, []);
      if (!named.get(dir).includes(CONFIG_ROWS[id].row)) named.get(dir).push(CONFIG_ROWS[id].row);
    }
  }
  return [...named]
    .map(([dir, rows]) => ({ dir, rows, p: pkg(dir) }))
    .filter(({ p }) => p?.scripts?.dev && !served.has(p.name))
    .map(({ dir, rows }) => ({ dir, rows }));
}

// The directories and package names §4 Dev server items serve: each item's own directory, and any
// `--filter`/`-F` it passes.
function devServed(items) {
  const served = new Set();
  for (const item of items) {
    const { dir, cmd } = parseCommandItem(item);
    served.add(dir);
    for (const m of cmd.matchAll(/(?:--filter[=\s]|-F\s)\s*['"]?([^\s'"]+)/g)) served.add(m[1].replace(/^\.\//, '').replace(/\/+$/, ''));
  }
  return served;
}
// Whether ESLint run in `dir` finds a flat config: an eslint.config.* there or in a directory above it, up to `root`.
function flatEslint(root, dir) {
  for (let d = join(root, dir); ; d = dirname(d)) {
    let names = [];
    try { names = readdirSync(d); } catch { /* not a directory */ }
    if (names.some(LS.isFlatConfig)) return true;
    if (d === root || dirname(d) === d) return false;
  }
}
const readPackage = (root, dir) => { try { return JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')); } catch { return null; } };

// Every §4 row one app needs before a worker can run it for screenshots, that the config lacks for
// it, each with the value to add: a Dev server item where its package.json has a dev script, and the
// `.env*` files its directory holds in the primary checkout (`root`) where Env files names none under
// it, and a Test sign-in item. A row unset is drift's MISSING, and `none` is a decision: neither is a
// gap here, except the Test sign-in row unset.
// -> [{ row, dir, value: [item], have?: [file] }]
// An app directory as config items name it (`./apps/web/` -> `apps/web`, the root `.`), and whether a
// §4 Env files item sits under it: both appSetupGaps and appPermissionGaps read an app's env files.
const appDirOf = (dir) => String(dir).replace(/^(\.\/)+/, '').replace(/\/+$/, '') || '.';
const envFileUnder = (app, f) => (app === '.' ? !f.includes('/') : f.startsWith(`${app}/`));

export function appSetupGaps(parsed, root, dir) {
  const app = appDirOf(dir);
  const gaps = [];
  const dev = configValuesIn(parsed, 'dev-cmd');
  const p = readPackage(root, app);
  if (dev && !isNone(dev) && p?.scripts?.dev && !devServed(dev).has(app) && !devServed(dev).has(p.name)) {
    const pm = configValuesIn(parsed, 'package-manager');
    gaps.push({ row: 'Dev server', dir: app, value: [`${app === '.' ? '' : `${app}: `}${TS.packageManager(root, pm && !isNone(pm) ? pm[0] : null)} run dev`] });
  }
  const env = configValuesIn(parsed, 'env-files');
  if (env && !isNone(env) && !env.some((f) => envFileUnder(app, f))) {
    let have = [];
    try { have = readdirSync(join(root, app), { withFileTypes: true }).filter((e) => e.isFile() && /^\.env/.test(e.name) && !/\.(example|sample|template|dist)$/.test(e.name)).map((e) => e.name).sort(); } catch { /* no such directory */ }
    if (have.length) gaps.push({ row: 'Env files', dir: app, value: have.map((f) => (app === '.' ? f : `${app}/${f}`)), have });
  }
  // An app with a Dev server item, or one just proposed, needs a user to sign in as. Unlike the rows
  // above, an unset Test sign-in row is a gap here: only the person can name the user.
  const runs = gaps.some((g) => g.row === 'Dev server') || (dev && !isNone(dev) && (devServed(dev).has(app) || (p?.name && devServed(dev).has(p.name))));
  const signin = configValuesIn(parsed, 'test-signin');
  if (runs && !(signin && isNone(signin)) && !(signin ?? []).some((x) => parseCommandItem(x).dir === app)) {
    gaps.push({ row: 'Test sign-in', dir: app, value: [`${app === '.' ? '' : `${app}: `}${SIGNIN_PLACEHOLDER}`] });
  }
  return gaps;
}
const SIGNIN_PLACEHOLDER = '<email of an existing development user who holds the app\'s grant>';

// Clerk on a development instance, shared by drift's permission check and desk-pr's sign-in capture
// recipe (screenshot-surfaces.md), which imports these so both read an env file the same way.
// clerkSecretKeyIn: the CLERK_SECRET_KEY an env file's text sets (`export`, quotes and a trailing
// comment allowed), or null where it sets none. isClerkDevKey: a development key, `sk_test_` and key
// characters only, so no control character reaches a request header or an error message.
// clerkUsersByEmail: Clerk's users with that email; a refusal throws with its `status`.
export const clerkSecretKeyIn = (text) => /^[ \t]*(?:export[ \t]+)?CLERK_SECRET_KEY[ \t]*=[ \t]*["']?([^"'\s#]*)/m.exec(text)?.[1] ?? null;
export const isClerkDevKey = (key) => /^sk_test_[A-Za-z0-9_-]+$/.test(key ?? '');
export async function clerkUsersByEmail(key, email, { fetch = globalThis.fetch } = {}) {
  const r = await fetch(`https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}`, {
    headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Object.assign(new Error(`Clerk answered ${r.status}`), { status: r.status });
  return r.json();
}

// The §4 Test sign-in permissions one app names that its §4 Test sign-in user lacks in Clerk, read
// with the CLERK_SECRET_KEY of the app's first §4 Env files item in the primary checkout (`root`) that
// holds one, a development key (`sk_test_`) only. An app naming no permissions, or with no Test sign-in
// item, is no finding and makes no Clerk call. `fetch` is the one Clerk is called through.
// -> [{ row: 'Test sign-in permissions', dir, email, need, lacks: [perm] } | { …, unread: why }]
export async function appPermissionGaps(parsed, root, dir, { fetch = globalThis.fetch } = {}) {
  const app = appDirOf(dir);
  const named = configValuesIn(parsed, 'test-signin-permissions');
  if (!named || isNone(named)) return [];
  const need = [...new Set(named.map(signinPermissionsOf).filter((x) => x && appDirOf(x.dir) === app).flatMap((x) => x.perms))];
  const signin = configValuesIn(parsed, 'test-signin');
  const email = !need.length || !signin || isNone(signin) ? null : signin.map(testSigninOf).find((x) => x && appDirOf(x.dir) === app)?.email;
  if (!email) return [];
  const gap = (more) => [{ row: 'Test sign-in permissions', dir: app, email, need, ...more }];
  const env = configValuesIn(parsed, 'env-files');
  let envFile = null, key = null;
  for (const f of env && !isNone(env) ? env.filter((f) => envFileUnder(app, f)) : []) {
    let text = '';
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    key = clerkSecretKeyIn(text);
    if (key != null) { envFile = f; break; }
  }
  if (!envFile) return gap({ unread: `no §4 Env files item under ${app} holds a CLERK_SECRET_KEY in the primary checkout` });
  if (!isClerkDevKey(key)) return gap({ unread: `${envFile}'s CLERK_SECRET_KEY is not a development instance's (sk_test_), so desk read nothing` });
  let users;
  try { users = await clerkUsersByEmail(key, email, { fetch }); } catch (e) {
    return gap({ unread: e?.status ? e.message : `Clerk could not be reached: ${String(e?.message ?? e).split('\n')[0]}` });
  }
  if (!Array.isArray(users) || !users.length) return gap({ unread: 'Clerk has no user with that email' });
  // `services` absent holds nothing; a list of names, or an object of flags, holds the names set. Any
  // other shape is one desk cannot read, so it is PERMREAD, never a false "lacks".
  const services = users[0]?.public_metadata?.services;
  const isFlags = services != null && typeof services === 'object' && !Array.isArray(services);
  if (services != null && !(Array.isArray(services) && services.every((s) => typeof s === 'string')) && !isFlags) {
    return gap({ unread: 'its public_metadata.services is neither a list of names nor an object of flags' });
  }
  const held = new Set(services == null ? [] : isFlags ? Object.keys(services).filter((k) => services[k]) : services);
  const lacks = need.filter((p) => !held.has(p));
  return lacks.length ? gap({ lacks }) : [];
}

export function appGapLines(gaps, dir) {
  const spans = (xs) => xs.map((x) => `\`${x}\``).join(' ');
  const lines = gaps.map((g) => (g.row === 'Dev server'
    ? `NODEV    §4 Dev server has no item for ${g.dir}, whose package.json has a dev script: add ${spans(g.value)}`
    : g.row === 'Env files'
      ? `NOENV    §4 Env files has no item under ${g.dir}, whose primary checkout holds ${g.have.join(', ')}: add ${spans(g.value)}`
      : g.row === 'Test sign-in permissions'
        ? (g.lacks
          ? `NOPERM   §4 Test sign-in user ${g.email} for ${g.dir} lacks ${g.lacks.join(', ')} in its Clerk public_metadata.services, which §4 Test sign-in permissions names: a worker signed in as it cannot see the pages that need ${g.lacks.length > 1 ? 'them' : 'it'}`
          : `PERMREAD §4 Test sign-in user ${g.email} for ${g.dir}: could not read its Clerk permissions (${g.unread}), so whether it holds ${g.need.join(', ')} is unknown`)
        : `NOSIGNIN §4 Test sign-in has no item for ${g.dir}, which a worker runs for screenshots: add ${spans(g.value)}, never a password (\`none\` where no app needs signing in to)`));
  return lines.length ? lines : [`no setup gaps for ${dir}`];
}

// A §4 Pre-merge steps item named after a job of several steps (workflow-yaml.mjs jobKeyedPremerge): the
// step it is for, in its place, where one step fits it, else the job's named steps to choose from.
const jobKeyedLine = (j) => {
  const quoted = (xs) => xs.map((s) => `"${s}"`).join(', ');
  const fix = j.fits.length === 1 ? `name the step instead: "${j.fits[0]}: ${j.command}"`
    : (j.fits.length ? j.fits : j.named).length ? `name the step it is for instead, one of ${quoted(j.fits.length ? j.fits : j.named)}` : 'name the step it is for instead';
  return `JOBKEY   §4 Pre-merge steps item "${j.name}" names a job of ${j.steps} steps, so desk guesses from its words which failed step is yours: ${fix}`;
};

const startupLine = (s) => `STARTUP  §2 ${s.row} is ${s.pct}, but a fresh session's start-up already uses ${s.share.toFixed(0)}% of its ${s.window.toLocaleString('en-US')}-token window ` +
  `(the median of its last ${s.n} session${s.n === 1 ? '' : 's'}), so its sessions hand off as soon as they start: set it above ${Math.ceil(s.share)}`;

export function driftLines({ missing, stalls, grants = [], budgets = [], unlisted = [], invalid = [], conflicts = [], noDev = [], unbound = [], noCap = [], wholeLint = [], weight = null, jobKeyed = [], ciChecks = [], waiver = null, startup = [], dontAsk }) {
  const lines = [
    ...missing.map((m) => `MISSING  §${m.section} ${m.label}: the template has this row, the config does not${m.keep ? keepText(m.keep) : ''}`),
    ...invalid.map(invalidLine),
    ...conflicts.map(conflictLine),
    ...stalls.map((s) => `STALLS   §3 ${s.key} is ask with autopilot-workers yes: ${s.reason}`),
    ...grants.map((g) => `GRANT    §3 ${g.key} is ${g.value}, but ${g.setting} is off in ${g.repo}'s GitHub settings (${g.field} false), so the grant does nothing: set the row to no, or turn ${g.setting} on in GitHub`),
    ...budgets.map(budgetLine),
    ...unlisted.map((u) => `UNLISTED §4 ${u.row} item "${u.item}" ${u.why}: every worker is refused it`),
    ...unbound.map((u) => `UNBOUND  §4 ${u.row} item "${u.item}" ${u.why}, so one locked run can take the whole machine: set it to \`${u.bounded}\``),
    ...noCap.map((n) => `NOCAP    §4 ${n.row} item "${n.item}" sets JEST_WORKER_CAP, the test cap, as ${n.why}, but it will not reach Jest: ${reachText([n.drop])}`),
    ...wholeLint.map((w) => `FULLLINT §4 Lint item "${w.item}" ${w.why} and §4 Related lint is unset, so every worker's self-check lints the whole package: set §4 Related lint to \`${w.related}\`, or \`none\``),
    ...noDev.map((g) => `NODEV    §4 Dev server has no item for ${g.dir}, which §4 ${g.rows.join(', ')} name${g.rows.length > 1 ? '' : 's'} and whose package.json has a dev script: a worker on a ticket there cannot run its dev server`),
    ...(weight ? [`WEIGHT   §4 Suite weight is ${weight.row} in the config but ${weight.committed} in the repo's committed settings (env.DESK_SUITE_WEIGHT in ${weight.file}), which win: set the row to ${weight.committed} or remove it`] : []),
    ...jobKeyed.map(jobKeyedLine),
    ...ciChecks,
    ...(waiver ? [waiver] : []),
    ...startup.map(startupLine),
    ...(dontAsk ? [`DONTASK  ${dontAsk}: ${DONTASK_WARNING}`] : []),
  ];
  return lines.length ? lines : ['no drift'];
}

// ---- a missing row, added from the template ------------------------------------------------
// The declared rows of a file, each with its id.
const tableRows = (text) => tableLines(text).rows.filter((r) => r.declared).map((r) => ({ ...r, id: norm(r.label) }));
// A row's cells as a table line: a `|` outside backticks is escaped, as splitRow reads it back.
function joinRow(cells) {
  const esc = (c) => { let tick = false; return [...c].map((ch) => { if (ch === '`') tick = !tick; return ch === '|' && !tick ? '\\|' : ch; }).join(''); };
  return `| ${cells.map(esc).join(' | ')} |`;
}
// A template row as a table line with `cell` in its setting column.
const withSetting = (t, cell) => { const cells = t.cells.slice(); cells[settingCol(t.header)] = cell; return joinRow(cells); };
// The template's §<section> <row> as a table line with `value` set (none: as the template has it), or null
// where the template has no such row.
export function templateRowLine({ section, row, value = null, template = templatePath() }) {
  const sec = String(section).replace(/^§/, '').toLowerCase();
  const id = norm(String(row));
  const t = tableRows(readFileSync(template, 'utf8')).find((r) => r.section === sec && r.id === id);
  if (!t) return null;
  return value == null ? joinRow(t.cells) : withSetting(t, `\`${value}\``);
}

// Where the config lacks row `t`'s whole `##` section: the template's section heading, the `###`
// heading over t's table where it has one, and the table's header with `line` as its one row, before the
// config's first section the template has after it, else at the end. Null where the config has the
// section (templateSubsection's case).  -> { at, block } | null
function templateSection(tText, t, line, text) {
  const tHeads = tableLines(tText).heads, cHeads = tableLines(text).heads;
  if (cHeads.some((h) => h.level === 2 && h.key === t.section)) return null;
  const sh = tHeads.find((h) => h.level === 2 && h.key === t.section);
  if (!sh) return null;
  const tLines = tText.split('\n');
  const sub = tHeads.filter((h) => h.i > sh.i && h.i < t.table).at(-1);
  const block = [tLines[sh.i].trim(), '', ...(sub?.level === 3 ? [tLines[sub.i].trim(), ''] : []), tLines[t.table], tLines[t.table + 1], line, ''];
  const after = new Set(tHeads.filter((h) => h.level === 2 && h.i > sh.i).map((h) => h.key));
  const next = cHeads.find((h) => h.level === 2 && after.has(h.key));
  return { at: next ? next.i : text.split('\n').length, block };
}

// Where the config has no row of template row `t`'s table (whose rows are `peers`): the template's
// `###` subsection holding it, from its heading to the line before the next heading, with `line` in t's
// place and the table's other rows left out, and the config line it goes before: the first heading
// after it in the template that the config has, else the end of its section. Null where the table has
// no `###` heading of its own or the config already has that heading.  -> { at, block } | null
function templateSubsection(tText, t, peers, line, text) {
  const tHeads = tableLines(tText).heads;
  const cHeads = tableLines(text).heads;
  const start = tHeads.filter((h) => h.i < t.table).at(-1);
  if (!start || start.level !== 3 || cHeads.some((h) => h.key === start.key)) return null;
  const tLines = tText.split('\n');
  const end = tHeads.find((h) => h.i > start.i)?.i ?? tLines.length;
  const drop = new Set(peers.map((r) => r.i));
  const block = tLines.slice(start.i, end).flatMap((l, j) => (start.i + j === t.i ? [line] : drop.has(start.i + j) ? [] : [l]));
  const next = tHeads.filter((h) => h.i > start.i).map((h) => cHeads.find((c) => c.key === h.key)).find(Boolean);
  if (next) return { at: next.i, block };
  const sec = cHeads.findIndex((h) => h.level === 2 && h.key === start.key.split('/')[0]);
  if (sec < 0) return null;
  return { at: cHeads.slice(sec + 1).find((h) => h.level === 2)?.i ?? text.split('\n').length, block };
}

// A setting cell holding the items `vs`, one backtick span each, and `note` after them in parentheses.
export const settingCell = (vs, note = '') => `${vs.map((x) => `\`${x}\``).join(' ')}${note.trim() ? ` (${note.trim().replace(/\n/g, ' ')})` : ''}`;
// Row `id`'s setting cell in the config as written, its note included, or null where the config lacks the row.
export function rowCell(config, id) {
  const e = ROW_ENTRY.get(id);
  const r = tableRows(readFileSync(config, 'utf8')).find((x) => x.section === e.section && x.id === norm(e.label));
  return r ? (r.cells[settingCol(r.header)] ?? '').trim() : null;
}

// Adds §<section> <row> (a §3 key, else the row's name) to the config as the template has it, with
// `value` in its setting column (an array is one span per item, for a list row) and `note` after it,
// placed after the nearest row above it in the
// template's table that the config has (else before the nearest below). Where the config has no row
// of that table, the template's subsection for it comes too (templateSubsection), and the section's
// `##` heading where the config lacks the section (templateSection). Only a row `drift`
// names as MISSING: one the config has is refused, never overwritten. -> { section, label, line }
export function addTemplateRow({ config, section, row, value, note = '', template = templatePath() }) {
  const sec = String(section).replace(/^§/, '').toLowerCase();
  const id = norm(String(row).replace(/^"(.*)"$/, '$1'));
  const vs = [].concat(value ?? '').map((x) => String(x ?? '').trim());
  if (!vs.length || vs.some((x) => !x || x.includes('`') || /\n/.test(x))) throw new DeskConfigError('desk-env add-row: each value must be one line with no backticks');
  const v = vs[0];
  if (!existsSync(template)) throw new DeskConfigError(`desk-env add-row: no template at ${template}: run ./install.sh, or set DESK_CONFIG_TEMPLATE`);
  if (!config || !existsSync(config)) throw new DeskConfigError(`desk-env add-row: no config at ${config ?? configPathHint()}: run /desk-setup`);
  const tText = readFileSync(template, 'utf8');
  const tRows = tableRows(tText);
  const t = tRows.find((r) => r.section === sec && r.id === id);
  if (!t) throw new DeskConfigError(`desk-env add-row: the template has no §${sec} row "${row}"`);
  const text = readFileSync(config, 'utf8');
  const cRows = tableRows(text);
  const at = (r) => cRows.find((c) => c.section === r.section && c.id === r.id);
  if (at(t)) throw new DeskConfigError(`desk-env add-row: the config already has §${sec} ${t.label}; change it with /desk-setup`);
  const entry = ROWS.find((r) => r.section === sec && norm(r.label) === t.id);
  // A §3 row with its own cell parser (opencode-go's spans) takes every value that parser accepts, and
  // refuses with its message rather than yes/ask/no's.
  const own = sec === '3' && ownCellPerm(entry);
  if (vs.length > 1 && !own && (sec === '3' || !entry || !readsAsList(entry))) throw new DeskConfigError(`desk-env add-row: §${sec} ${t.label} takes one value, not ${vs.length}`);
  if (own) {
    const { errors } = checkRow(entry, vs);
    if (errors.length) throw new DeskConfigError(`desk-env add-row: ${errors[0].error.replace(/^desk(-env)?: /, '')}`);
  } else if (sec === '3' && t.header[0] === 'key') {
    // A §3 row whose Recommended value is a permission takes a permission: a typo would read as `no`.
    const rec = cellItems(t.cells[t.header.indexOf('recommended')] ?? '')[0] ?? '';
    const takes = permValues(t.label);
    if (takes.includes(rec.split(/[\s(]/)[0].toLowerCase()) && !takes.includes(v.split(/[\s(]/)[0])) throw new DeskConfigError(`desk-env add-row: §3 ${t.label} takes ${takes.slice(0, -1).join(', ')} or ${takes.at(-1)}, not "${v}"`);
  }
  const line = withSetting(t, settingCell(vs, note));
  const peers = tRows.filter((r) => r.table === t.table);
  const k = peers.indexOf(t);
  const above = peers.slice(0, k).reverse().map(at).find(Boolean);
  const below = above ? null : peers.slice(k + 1).map(at).find(Boolean);
  const sub = above || below ? null : templateSection(tText, t, line, text) ?? templateSubsection(tText, t, peers, line, text);
  if (!above && !below && !sub) throw new DeskConfigError(`desk-env add-row: the config has no row of the template's table for §${sec} ${t.label} to sit beside: run /desk-setup`);
  const lines = text.split('\n');
  if (sub) lines.splice(sub.at, 0, ...sub.block);
  else lines.splice(above ? above.i + 1 : below.i, 0, line);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return { section: sec, label: t.label, line };
}

// Sets config row `row` (a `desk-env ids` id, a §3 key or the row's name) to `value` (an array is one span
// per item, for a list row), checked first against the row's form (checkRow), so a value its reader would
// refuse or misread is never written. The whole setting cell is replaced, its note by `note`, and the file's
// previous copy kept as <config>.bak. A row the config lacks is added from the template (addTemplateRow)
// after the same check. `note`, where given, is written after the value, on one already at it too. Read
// back from the file written.
// -> { section, label, was: [item] | null, now: [item], backup } | { section, label, was, now: was, unchanged: true }
export function setConfigRow({ config, row, value, note = '', template = templatePath() }) {
  const id = norm(String(row ?? '').replace(/^"(.*)"$/, '$1'));
  const e = ROW_ENTRY.get(id) ?? ROWS.find((x) => norm(x.label) === id);
  if (!e) throw new DeskConfigError(`desk-env row set: no config row "${row}": desk-env ids lists them`);
  const where = `§${e.section} ${e.label}`;
  if (e.kind === 'table') throw new DeskConfigError(`desk-env row set: ${where} is a table of its own rows: change it with /desk-setup`);
  const vs = [].concat(value ?? []).map((x) => String(x ?? '').trim());
  if (!vs.length || vs.some((x) => !x || x.includes('`') || /\n/.test(x))) throw new DeskConfigError('desk-env row set: each value must be one line with no backticks');
  if (vs.length > 1 && !readsAsList(e)) throw new DeskConfigError(`desk-env row set: nothing written: ${where} takes one value, not ${vs.length}`);
  // A §3 row takes its own key's words (permValues), which the shared perm type does not know; one with
  // its own cell parser (ownCellPerm, opencode-go's spans) takes what that parser takes, as add-row does.
  const words = e.kind === 'perm' && !ownCellPerm(e) ? permValues(e.id) : null;
  const bad = words ? (permMatch(e.id, vs[0]) && !permRefused(e.id, vs[0]) ? [] : [`"${vs[0]}" is not ${words.slice(0, -1).map((w) => `\`${w}\``).join(', ')} or \`${words.at(-1)}\``])
    : checkRow(e, vs).errors.map((x) => x.error);
  if (bad.length) throw new DeskConfigError(`desk-env row set: nothing written: ${where}: ${bad.join('; ')}`);
  if (!config || !existsSync(config)) throw new DeskConfigError(`desk-env row set: no config at ${config ?? configPathHint()}: run /desk-setup`);
  const find = (text) => tableRows(text).find((r) => r.section === e.section && r.id === norm(e.label));
  const itemsOf = (r) => (r ? cellItems(r.cells[settingCol(r.header)] ?? '') : null);
  const text = readFileSync(config, 'utf8');
  const c = find(text);
  const was = itemsOf(c);
  if (!note && was && was.length === vs.length && was.every((x, i) => x === vs[i])) return { section: e.section, label: e.label, was, now: was, unchanged: true };
  const backup = `${config}.bak`;
  if (c) {
    const lines = text.split('\n');
    lines[c.i] = withSetting(c, settingCell(vs, note));
    writeWithBackup(config, lines.join('\n'));
  } else {
    copyFileSync(config, backup);
    addTemplateRow({ config, section: e.section, row: e.label, value: vs, note, template });
  }
  snapshot = null;
  return { section: e.section, label: e.label, was, now: itemsOf(find(readFileSync(config, 'utf8'))), backup };
}

// Turns `lever` on in repo `slug`'s §3b Phase 0 levers row: its name added as one more backtick span,
// a lone `none` replaced, the row's note kept; the row added from the template where the config has
// none. A lever the row already names changes nothing.  -> { slug, was: [item], now: [item], changed }
export function addRepoLever(slug, lever, root = deskConfigRoot()) {
  const config = join(root, 'repos', String(slug), 'config.md');
  if (!/^[\w.-]+$/.test(String(slug)) || !existsSync(config)) throw new DeskConfigError(`desk-env add-lever: no repo config for "${slug}" under ${join(root, 'repos')}`);
  if (!LEVERS.includes(lever)) throw new DeskConfigError(`desk-env add-lever: ${lever} is not a lever desk knows`);
  const row = CONFIG_ROWS.levers.row;
  const text = readFileSync(config, 'utf8');
  const r = tableRows(text).find((x) => x.section === '3b' && x.id === norm(row));
  if (!r) {
    addTemplateRow({ config, section: '3b', row, value: lever });
    return { slug, was: [], now: [lever], changed: true };
  }
  const col = settingCol(r.header);
  const cell = r.cells[col] ?? '';
  const was = cellItems(cell);
  if (leverRow(was).on.includes(lever)) return { slug, was, now: was, changed: false };
  const now = [...was.filter((x) => !leverWords([x]).every((w) => isNone(w))), lever];
  const note = cell.trim().slice(stripTrailingNote(cell.trim()).length).trim();
  const cells = r.cells.slice();
  cells[col] = `${now.map((x) => `\`${x}\``).join(' ')}${note ? ` ${note}` : ''}`;
  const lines = text.split('\n');
  lines[r.i] = joinRow(cells);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return { slug, was, now, changed: true };
}

// Sets a declared row's value in place, keeping its note. false when the config has no such row.
function setRowValue(config, section, row, value) {
  const text = readFileSync(config, 'utf8');
  const r = tableRows(text).find((x) => x.section === section && x.id === norm(row));
  if (!r) return false;
  const cells = r.cells.slice();
  const col = settingCol(r.header);
  const cell = cells[col] ?? '';
  cells[col] = /`[^`]*`/.test(cell) ? cell.replace(/`[^`]*`/, () => `\`${value}\``) : `\`${value}\``;
  const lines = text.split('\n');
  lines[r.i] = joinRow(cells);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return true;
}

// `desk-env repo set`: repo setting `name` (a behaviour registry row kept in repo config) set to on or
// off in repo `repo`'s config, the previous copy kept as config.md.bak; the row is added from the
// template where the config has none. `repo` is a slug or a repo's name alone. -> the `wrote` line
export function setRepoBehaviour(repo, name, value, root = deskConfigRoot()) {
  let slug;
  try { slug = repoNamed(repo, 'set', root); } catch (e) { throw new DeskConfigError(e.message.replace(/^desk-env subscription set: /, 'desk-env repo set: ')); }
  const config = join(root, 'repos', slug, 'config.md');
  const where = CONFIG_ROWS[name];
  if (B.behaviourOf(name)?.where !== 'repo' || !where) {
    throw new DeskConfigError(`desk-env repo set: "${name}" is not a repo setting (repo settings: ${B.BEHAVIOURS.filter((r) => r.where === 'repo').map((r) => r.name).join(', ')})`);
  }
  if (!B.ON_OFF.includes(value)) throw new DeskConfigError(`desk-env repo set: \`${name}\` is "${value}": want on or off`);
  const bak = keepBackup(config);
  if (!setRowValue(config, where.section, where.row, value)) addTemplateRow({ config, section: where.section, row: where.row, value });
  return wroteLine(config, bak);
}

// ---- the repo's subscription ---------------------------------------------------------------
// Config §3b Subscription: `default` or the email of one of this computer's Claude subscriptions.
// logins.mjs resolves it (repoSubscription); `L` is that module, imported only when a caller needs it.
// Every configured repo's subscription from its own row and this computer's default. DESK_SUBSCRIPTION
// is one caller's override, so it is not read here.   -> [{ slug, email, login, source }]
// Once subscriptions.md has a Repos table (subs.pinsMigrated) a repo's coding pin is read there alone
// and its row is not read; `source` stays `row`, the repo's own pin, wherever it is kept.
// Callers may pass only part of logins.mjs as `L` (needs-you passes repoSubscription), so the pin is
// read here.
// A repo the Repos table does not list yet (one set up since the table was made) is still read from its
// row, until the next subscription list or set moves that row's pin into the table.
const tableRow = (subs, slug) => (subs.pinsMigrated ? (subs.repos ?? []).find((r) => r.slug === slug) ?? null : null);
export const codingPinOf = (L, subs, slug, root = deskConfigRoot()) => {
  const r = tableRow(subs, slug);
  return r ? { pin: r.coding, source: 'row' } : { value: repoConfigValue(slug, 'subscription', root), source: 'row' };
};
export function repoSubscriptions(L, subs, root = deskConfigRoot()) {
  return configuredRepos(root).map(({ slug }) => ({ slug, ...L.repoSubscription(subs, codingPinOf(L, subs, slug, root)) }));
}
// This repo's subscription: DESK_SUBSCRIPTION, one caller's override, else its own pin. `from` names
// where an email no login here is signed in to came from, and `fix` what to change.
//   -> { email, login, source, from, fix }
export function thisRepoSubscription(L, subs, env = process.env) {
  const value = env.DESK_SUBSCRIPTION?.trim();
  const row = tableRow(subs, pinSlug());
  const own = row ? { pin: row.coding, source: 'row' } : { value: configValue('subscription'), source: 'row' };
  const r = L.repoSubscription(subs, value ? { value, source: 'DESK_SUBSCRIPTION' } : own);
  const from = value ? 'DESK_SUBSCRIPTION' : row ? `this repo's coding pin in ${subscriptionsPath()}` : `this repo's config §3b "${CONFIG_ROWS.subscription.row}" row`;
  return { ...r, from, fix: value ? 'DESK_SUBSCRIPTION' : 'the row' };
}

// The slug this repo's pins are kept under: its config's folder under the config root (DESK_CONFIG
// included), else the checkout's; null with neither.
function pinSlug() {
  const p = configPathOrNull();
  if (p && dirname(dirname(p)) === join(deskConfigRoot(), 'repos')) return basename(dirname(p));
  return currentRepo().slug ?? null;
}
// subscriptions.md as the subscription commands read it: with the bench's Go key as a subscription.
// `L` is logins.mjs, which this module imports only when a command needs it.
export const readSubs =(L, path = subscriptionsPath()) => L.withBenchGo(L.readSubscriptions(path), benchGoKeyFile());
// The file once each configured repo's §3b Subscription pin naming an account has moved into its Repos
// table, which then alone decides that repo: the first read makes the table, and a later one adds a repo
// set up since. Never by a worker, and not where there is no file and no row pins anything.
//   -> subs, re-read when written
export function migratedSubs(L, subs, path = subscriptionsPath(), root = deskConfigRoot()) {
  if (subs.errors.length || process.env.DESK_AUTOPILOT_WORKER === '1') return subs;
  const r = L.migrateRepoPins(subs, configuredRepos(root).map(({ slug }) => ({ slug, value: repoConfigValue(slug, 'subscription', root) })));
  if (!r.pins.length && (subs.pinsMigrated || !subs.exists)) return subs;
  const saved = writeWithBackup(path, r.text, { dated: !subs.pinsMigrated });
  console.error(subs.pinsMigrated ? `${path}: ${saved}` : `${path}: each repo's coding and reviews pins now live in its Repos table, which alone decides them; ${saved}`);
  for (const p of r.pins) console.error(`${p.slug}: coding pinned to ${L.pinWord(p.coding)}, from its config's Subscription row`);
  return readSubs(L, path);
}
// The repos pinned to login `l`: for coding, by their pin (their Subscription row before the Repos
// table) or the Repos table, whichever tool codes; for reviews, by the Repos table.   -> [slug]
export function pinnedRepos(L, subs, l) {
  const coding = l.tool === 'claude' ? repoSubscriptions(L, subs).filter((s) => s.source === 'row' && s.login?.dir === l.dir).map((s) => s.slug) : [];
  const tabled = (subs.repos ?? []).filter((r) => [r.coding, r.reviews].some((p) => { const t = L.pinTarget(subs, p); return t?.tool === l.tool && t.dir === l.dir; })).map((r) => r.slug);
  return [...new Set([...coding, ...tabled])].sort();
}
// A configured repo by its slug, or by its name alone (studia-web for acme__studia-web) where one has it.
export function repoNamed(name, cmd, root = deskConfigRoot()) {
  const slugs = configuredRepos(root).map((r) => r.slug);
  const hit = slugs.includes(name) ? [name] : slugs.filter((s) => s.split('__').pop() === name);
  if (hit.length === 1) return hit[0];
  throw new DeskConfigError(`desk-env subscription ${cmd}: ${hit.length ? `${name} is ${hit.join(' and ')}: give the slug` : `no repo config for "${name}" under ${join(root, 'repos')}`}`);
}

// Pins another repo's coding to `default`, or to an email one of this computer's Claude logins is
// signed in to: the listed login by name, else the email (stored lowercase), in subscriptions.md's Repos
// table. An unknown email or repo, an email whose login is set off, or a move to another Claude account
// while the repo's current one is at a usage limit (logins.mjs setRepoPin), is refused: its pin stays.
//   -> { slug, was, now }
export async function setRepoSubscription(slug, value, root = deskConfigRoot()) {
  const L = await import('./logins.mjs');
  const config = join(root, 'repos', String(slug), 'config.md');
  if (!/^[\w.-]+$/.test(String(slug)) || !existsSync(config)) throw new DeskConfigError(`desk-env subscription set: no repo config for "${slug}" under ${join(root, 'repos')}`);
  const now = String(value ?? '').trim().toLowerCase();
  if (!now || now.includes('`') || /\s/.test(now)) throw new DeskConfigError('desk-env subscription set: the value is `default` or an account email');
  const path = subscriptionsPath();
  const read = readSubs(L, path);
  const off = now !== 'default' && L.offSubscriptionLogin(read, now);
  if (off) throw new DeskConfigError(`desk-env subscription set: ${now} is off (claude ${off.name}), so desk starts no new work on it: set it unused first (desk-env logins set claude ${off.name} unused); ${slug}'s pin is unchanged`);
  const login = now === 'default' ? null : L.subscriptionLogin(read, now);
  if (now !== 'default' && !login) {
    throw new DeskConfigError(`desk-env subscription set: ${now} is not one of this computer's subscriptions: sign it in and add it in desk-q view 6 (Usage) first; ${slug}'s pin is unchanged`);
  }
  const subs = migratedSubs(L, read, path, root);
  const prev = L.repoPin(subs, slug, 'coding');
  const was = prev ? L.repoSubscription(subs, { pin: prev, source: 'row' }).email ?? L.pinWord(prev) : 'default';
  const pin = login ? L.emailPin(subs, now, login) : null;
  const { loginLimit } = await import('./usage-probe.mjs');
  let text;
  try { ({ text } = L.setRepoPin(subs, { slug, role: 'coding', pin, limitOf: (l) => loginLimit({ login: l }) })); } catch (e) { throw new DeskConfigError(`desk-env subscription set: ${e.message.replace(/^logins: /, '')}`); }
  writeWithBackup(path, text);
  return { slug, was, now };
}

// Every configured repo's checkout, its §2 Primary repo root, where its config names one.
//   -> [{ slug, checkout }]
export const repoCheckouts = (root = deskConfigRoot()) => configuredRepos(root)
  .flatMap(({ slug }) => { const checkout = repoDirs(slug, root).root; return checkout ? [{ slug, checkout }] : []; });
// The checkouts each Claude login has a first-run prompt still to answer for, among the repos whose
// cloud sessions start on it (by its Subscription row or the default). Only a repo whose §3b Worker location is `cloud`, with a checkout, starts any;
// one whose row does not parse is left out. Read from each login's .claude.json, never by starting a
// session. `only` keeps one repo.
//   -> [{ login, repos: [{ slug, checkout, gaps, names, fix, why }] }], one entry a login with any
export function untrustedByLogin(L, subs, { root = deskConfigRoot(), only = null } = {}) {
  const checkouts = new Map(repoCheckouts(root).map((r) => [r.slug, r]));
  const cloud = (slug) => { try { return parseWorkerLocation(repoConfigValue(slug, 'worker-location', root) ?? 'local') === 'cloud'; } catch { return false; } };
  const on = new Map();
  for (const s of repoSubscriptions(L, subs, root)) {
    const at = checkouts.get(s.slug);
    if (!at || !s.login || (only && s.slug !== only) || !cloud(s.slug)) continue;
    if (!on.has(s.login.dir)) on.set(s.login.dir, { login: s.login, repos: [] });
    on.get(s.login.dir).repos.push(at);
  }
  return [...on.values()].map(({ login, repos }) => ({ login, repos: L.untrustedRepos(login, repos) })).filter((x) => x.repos.length);
}
// What `subscription set` prints for untrustedByLogin's entries `u`.
export const untrustedLines = (u) => u.flatMap(({ repos }) => repos.map((r) =>
  `${r.slug}: ${r.why}, so until it does that repo's cloud-eligible tickets run on this computer and /desk-needs-you lists it. Run this once in a terminal: ${r.fix}`));

// What `paths` and `identity` print, in that order. Most of it belongs to one repo; a child started
// for another repo must not inherit that part, so PER_REPO_ENV names it (with DESK_BATCH, an input).
export const PATHS = {
  DESK_REPO_ROOT: repoRoot, DESK_WORKTREES_DIR: worktreesDir, DESK_HOME: deskHome, DESK_SLUG: repoSlug, DESK_REPO_CONFIG_DIR: repoConfigDir, DESK_DEFAULT_BRANCH: defaultBranch,
  DESK_BIN: binDir, DESK_RUN_BIN: runBin, DESK_STATE: stateDir, DESK_QUEUE: queueFile, DESK_EXITS_DIR: exitsDir, DESK_CACHE_DIR: cacheDir, DESK_SKILLS_DIR: skillsDir,
  DESK_LOCK_DIR: lockDir, DESK_MEMORY_DIR: memoryDir, DESK_GH_REPO: ghRepo,
  DESK_PG_CONTAINER: pgContainer, DESK_DEV_PORT: devPort, DESK_WORKER_PORT_FLOOR: workerPortFloor, DESK_IS_WSL: () => (isWSL() ? 'yes' : 'no'),
};
export const IDENTITY = { DESK_GITHUB_HANDLE: githubHandle, DESK_JIRA_NAME: jiraName };
export const MACHINE_PATHS = ['DESK_HOME', 'DESK_BIN', 'DESK_RUN_BIN', 'DESK_SKILLS_DIR', 'DESK_LOCK_DIR', 'DESK_IS_WSL'];
export const PATH_VARS = Object.keys(PATHS);
// The subcommands that write the machine profile, the cost sources, the login rules, the subscription,
// the lever freeze or a repo config row: the user's to
// confirm, so a worker is refused them here as well as by its deny rules. The deny rules match on the
// command's start, and `--batch <name>` may come before the subcommand, so they cannot hold alone.
export const WORKER_DENIED_WRITES = ['machine write', 'machine set', 'machine calibrate', 'machine wslconfig', 'costs write', 'logins set', 'logins default', 'logins remove', 'subscription set', 'subscription default', 'subscription add', 'subscription remove', 'subscription model', 'subscription plan', 'subscription account', 'subscription owner', 'subscription fallback', 'levers freeze', 'levers thaw', 'repo set', 'row set'];
export const PER_REPO_ENV = ['DESK_BATCH', ...Object.keys(PATHS).filter((k) => !MACHINE_PATHS.includes(k)), ...Object.keys(IDENTITY)];
// The environment for a child run for another repo: otherRepoEnv without PER_REPO_ENV or the `drop`
// keys, and pointed at that repo's checkout `root` where one is given.
export function childRepoEnv(root, { env = process.env, drop = [] } = {}) {
  const out = otherRepoEnv(env);
  for (const k of [...PER_REPO_ENV, ...drop]) delete out[k];
  if (root) out.DESK_REPO_DIR = root;
  return out;
}
export const shellQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

// `desk-env levers freeze|thaw`: sets or clears the freeze file and says so. Returns the lever log
// event every repo's log gets, or null when the freeze was already that way and nothing changed.
export function setFreeze(action, reason, file = freezeFile(), now = new Date()) {
  const was = leversFrozen(file);
  if (action === 'freeze') {
    if (was) { console.log(`levers: already frozen since ${was.at}; nothing changed`); return null; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ at: now.toISOString(), reason: reason || null })}\n`);
    console.log(`levers: frozen: every trial in every repo is stopped until desk-env levers thaw (${file})`);
  } else {
    if (!was) { console.log('levers: not frozen; nothing changed'); return null; }
    unlinkSync(file);
    console.log('levers: thawed: trials resume');
  }
  return { kind: action, actor: 'ben', reason_code: action, reason: reason || `${action === 'freeze' ? 'frozen' : 'thawed'} by hand with desk-env levers ${action}`, at: now.toISOString() };
}

// Appends `event` to the lever log of every repo with a desk config; returns 1 when any could not be
// written, naming each.
export function logEveryRepo(append, event, repos = configuredRepos()) {
  let failed = 0;
  for (const { slug } of repos) {
    try { append(slug, event); } catch (e) { failed++; console.error(`desk-env levers: ${slug}'s lever log: ${e.message}`); }
  }
  console.log(`levers: ${event.kind} logged in ${repos.length - failed} of ${repos.length} repo lever logs`);
  return failed ? 1 : 0;
}

// Appends a row_change event to this repo's lever log when its levers row reads differently from the
// last row the log recorded, or the log has recorded none. The log is read and written under its lock,
// so callers reading one edit at once record it once. A worker records nothing: the row is the user's,
// and a worker's `desk-env` is read-only. A log it cannot write is said, not fatal.
export function logRowChange(row, LL) {
  if (process.env.DESK_AUTOPILOT_WORKER === '1') return;
  const p = configPathOrNull();
  if (!p || !existsSync(p)) return;
  const key = (r) => leverWords([r ?? 'none']).sort().join(' ');
  try {
    const slug = repoSlug();
    LL.appendWith(slug, () => {
      const last = LL.read(slug, { kinds: ['row_change'] }).events.at(-1);
      if (last && key(last.after) === key(row)) return null;
      const after = row ?? 'none';
      return { kind: 'row_change', actor: 'ben', reason_code: 'row_change', reason: `config §3b "${CONFIG_ROWS.levers.row}" now reads \`${after}\``, before: last?.after ?? null, after };
    });
  } catch (e) {
    console.error(`desk-env levers: could not record the row change in the lever log: ${e.message}`);
  }
}

// ---- the row reader ----------------------------------------------------------------------------
// One row as `get --json` reports it; `get` prints its value and `list` its items, so the three agree.
//   { id, section, label, kind, type,
//     set      whether the environment, the repo config or the machine profile gave the value
//     source   'environment' | 'repo' | 'machine', or where nothing did, 'early' for a new behaviour's
//              early-channel value (behaviours.mjs; not set), 'default' for a row whose
//              reader still answers (default-branch, suite-weight) and 'unset' for one that does not
//     value    what `get` prints (`perm` for a permission, the first span for a §3 row with its own
//              cell parser), null where it exits 3
//     items    what `list` prints, null where it exits 3 or refuses the row; null for a permission,
//              every span for a §3 row with its own cell parser
//     parsed   the value as the row's type reads it, null where value is null or errors is not empty
//     default  the schema's default, never substituted into value; null where it has none
//     errors   [{ item, error, fatal }]: each item that does not fit the type, and list's refusal (fatal) }
/** @typedef {{ item: string | null, error: string, fatal: boolean }} RowError */
/**
 * @typedef {{ section: string, label: string, kind: string, type: string, set: boolean,
 *   source: 'environment' | 'repo' | 'machine' | 'early' | 'default' | 'unset', value: string | null, items: string[] | null,
 *   parsed: unknown, default: unknown, errors: RowError[] }} ConfigRowJson
 */
/** @typedef {ConfigRowJson & { id: string }} ConfigRowRead */
const ROW_ENTRY = new Map(ROWS.map((e) => [e.id, e]));
const rowHead = (e) => ({ id: e.id, section: e.section, label: e.label, kind: e.kind, type: e.type });
/** @returns {ConfigRowRead} */
function readRow(id) {
  return PERMISSION_KEYS[id] ? permRow(id) : valueRow(id);
}
/** @returns {ConfigRowRead} */
function permRow(id) {
  const parsed = parseConfig();
  const e = ROW_ENTRY.get(id);
  const row = parsed.sections?.['3']?.byKey[norm(e.label)];
  const set = !unset(row?.value);
  // A row with its own cell parser (ownCellPerm) reads every span, as its enforcing reader does, never
  // as yes/ask/no: its value is the first span and its items every span.
  const own = set && ownCellPerm(e);
  const { value, errors } = set ? checkRow(e, own ? row.items : [row.value]) : { value: null, errors: [] };
  return { ...rowHead(e), set, source: set ? 'repo' : 'unset', value: own ? row.value : permissionIn(parsed, id), items: own ? row.items : null,
    parsed: value, default: null, errors };
}
// What `get` prints for a config id, with where it came from: -> { value, source, fromRow }.
// default-branch honours a batch's base (inherited as DESK_DEFAULT_BRANCH), so a worker that asks for
// <default> gets the branch its batch targets, not the config row.
export function rowValue(id, rows = CONFIG_ROWS) {
  const r = id === 'default-branch' ? defaultBranchFrom() : id === 'cloud-design-fetch' ? cloudDesignFetchFrom() : id === 'suite-weight' ? suiteWeightFrom(parseConfig()) : configValueFrom(parseConfig(), id, rows);
  return { ...r, value: expandHome(r.value) ?? null };
}
// A declared row's value, read as `get --json` reads it, so an unread row (§4 People's) reads too; null unset.
export const declaredValue = (id) => rowValue(id, DECLARED_ROWS).value ?? null;
// What `get` prints for a config id, with where it came from: -> { value, source } (rowValue's).
export const configValueSource = (id) => { const { value, source } = rowValue(id); return { value, source }; };
// What `list` prints for a config id: -> { items, refused }, refused the DeskConfigError list throws.
export function rowItems(id, rows = CONFIG_ROWS) {
  try { return { items: configValuesIn(parseConfig(), id, rows)?.map(expandHome) ?? null, refused: null }; }
  catch (e) { if (!(e instanceof DeskConfigError)) throw e; return { items: null, refused: e }; }
}
// A declared row other than a permission. Its type is checked on the row's items where the value is
// the row's own, and on the value itself where something else gave it (a cap, an override, a fallback).
/** @returns {ConfigRowRead} */
function valueRow(id) {
  const e = ROW_ENTRY.get(id);
  const { value, source, fromRow } = rowValue(id, DECLARED_ROWS);
  const { items, refused } = rowItems(id, DECLARED_ROWS);
  // `list` refuses `none` beside other items on every row, but only some rows are read that way
  // (readsAsList): most value rows' readers take the first item. So the row's spans are checked as its
  // own reader reads them, and the refusal is fatal only where checkRow says that reader refuses it (a
  // cell type whose reader catches it, such as the collision budget, does not).
  const read = fromRow ? (refused ? rowSpansIn(parseConfig(), id, DECLARED_ROWS)?.map(expandHome) : items) : value == null ? null : [value];
  const checked = read ? checkRow(e, read) : { value: null, errors: [] };
  const errors = !refused ? checked.errors
    : readsAsList(e) ? checked.errors.map((x) => ({ ...x, error: refused.message }))
      : [{ item: null, error: refused.message, fatal: false }, ...checked.errors];
  return { ...rowHead(e), set: !['default', 'unset', 'early'].includes(source), source: /** @type {ConfigRowJson['source']} */ (source), value, items,
    parsed: errors.length ? null : checked.value, default: e.default ?? null, errors };
}

// `get --json`: the rows of the named ids and sections, in that order, each once. A bad request
// throws a GetJsonUsage (exit 2) before any row is read; no config throws NoRepoConfigError (exit 3).
// With --where it also gives what `where` prints, as `where: { slug, gh_repo, config, creds, exists }`,
// and with no config it returns that with no rows (`noConfig` set, exit 3) rather than throwing, so a
// caller learns the repo and its rows in one run. A DESK_CONFIG_FILE stands in for a missing config:
// its rows are read and `config` is null. Asked for jira-required-fields as well, it adds
// `required_fields`, what `required-fields` prints for every type the rules name (requiredFieldsByType).
/** @typedef {{ slug: string, gh_repo: string, config: string, creds: string, exists: boolean }} WhereJson */
/**
 * What `desk-env get --json` prints.
 * @typedef {{ where?: WhereJson, config: string | null, rows: Record<string, ConfigRowJson>,
 *   required_fields?: { need: Record<string, string[]>, malformed: string[] } }} GetJson
 */
export class GetJsonUsage extends Error {}
export const SECTIONS = Object.freeze([...new Set(ROWS.map((e) => e.section))]);
/** @returns {WhereJson} */
export function whereJson() {
  const r = currentRepo(); const p = configPathOrNull();
  return { slug: r.slug ?? '', gh_repo: r.ownerRepo ?? '', config: p ?? '', creds: repoConfigDir() ?? '', exists: !!(p && existsSync(p)) };
}
// The section names a reader was asked for, as SECTIONS spells them ('§3B' is '3b'). A GetJsonUsage
// for §3c, the harness rule ledger only /desk-setup reads, or for a name outside SECTIONS and `extra`.
export function checkSections(cmd, names, extra = []) {
  const want = names.map((s) => String(s ?? '').replace(/^§/, '').toLowerCase());
  if (want.includes('3c')) throw new GetJsonUsage(`${cmd}: §3c, the harness rule ledger, is read by /desk-setup alone`);
  const bad = want.filter((s) => !extra.includes(s) && !SECTIONS.includes(s));
  if (bad.length) throw new GetJsonUsage(`${cmd}: unknown section ${bad.map((s) => `"${s}"`).join(', ')} (known: ${[...extra, ...SECTIONS].join(', ')})`);
  return want;
}
// A GetJsonUsage naming each id the schema does not declare.
export function checkIds(cmd, ids) {
  const unknown = ids.filter((id) => !ROW_ENTRY.has(id));
  if (unknown.length) throw new GetJsonUsage(`${cmd}: unknown config id ${unknown.map((id) => `"${id}"`).join(', ')} (the schema does not declare it)`);
}
/** @returns {GetJson & { noConfig?: boolean }} */
export function getJson(args) {
  const ids = [], named = [];
  let where = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') continue;
    if (args[i] === '--where') { where = true; continue; }
    if (args[i] === '--section') { named.push(args[++i]); continue; }
    ids.push(args[i]);
  }
  if (!ids.length && !named.length) throw new GetJsonUsage('usage: desk-env.mjs get --json [--where] [--section <n>] [<id>...]');
  const sections = checkSections('desk-env get --json', named);
  checkIds('desk-env get --json', ids);
  const parsed = parseConfig();
  // With no repo config, DESK_CONFIG_FILE's rows (a cloud session) still answer, as get and list do;
  // a row it lacks reads as unset, and a §3 permission, never taken from it, as `no`.
  if (!parsed.exists && !parsed.fileRows) {
    if (where) return { where: whereJson(), config: null, rows: {}, noConfig: true };
    throw new NoRepoConfigError(`desk: no repo config found at ${configPathHint()}, so no row can be read. Run inside the repo, or /desk-setup.`);
  }
  const want = [...new Set([...ids, ...ROWS.filter((e) => sections.includes(e.section)).map((e) => e.id)])];
  const rows = Object.fromEntries(want.map((id) => { const { id: _, ...r } = readRow(id); return [id, r]; }));
  return { ...(where ? { where: whereJson() } : {}), config: parsed.exists ? parsed.path : null, rows,
    ...(where && want.includes('jira-required-fields') ? { required_fields: requiredFieldsByType(requiredFieldRules()) } : {}) };
}

// `show --rows <id>...`: the named rows as `get --json` reads them, one line each, for a skill that
// uses a handful of rows rather than whole sections: `§<section> <label> (<id>) = <value>`, a list's
// items joined by ` · `, and so are a value row's when its cell holds more than one (a People row
// naming two people), since its value is the first alone. An unset row says `UNSET`, with what its
// reader takes instead where it takes something, so the skill can name it. The CLI has checked the
// ids (checkIds) before the config.
export function showRows(ids) {
  return Object.entries(getJson(ids).rows).map(([id, r]) => {
    const many = r.items?.length > 1 || (r.kind === 'list' && r.items?.length);
    const shown = many ? r.items.join(' · ') : r.value;
    const value = r.set ? shown : `UNSET${shown == null ? '' : ` (reads as ${shown})`}`;
    const errors = r.errors.map((e) => ` [${e.error}]`).join('');
    return `§${r.section} ${r.label} (${id}) = ${value}${errors}`;
  }).join('\n');
}

// The files desk skills leave untracked in a worktree, and the scratch a desk-review run leaves, live in
// untracked.mjs; tree-status leaves them out of git status.
export { KNOWN_UNTRACKED, treeStatus };

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Run as a command, this file hands on to desk-env-cli.mjs: a repo's scripts/desk/pre-push.sh committed
// before the command line moved still runs `node desk-env.mjs cmds pre-push-checks`, and would read an
// empty answer as no checks. Not awaited: the command line imports this module. A module importing this
// one never runs it, so the scope planner reads no load from it (loads()).
if (isMain(import.meta.url, process.argv[1])) import('./desk-env-cli.mjs');
