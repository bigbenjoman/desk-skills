// The repo config's schema: one entry per row the template (desk-config.md) declares in §0 to §5, in
// template order, and the types its values are read by. It reads no file. CONFIG_ROWS and
// PERMISSION_KEYS below are derived from it (desk-env re-exports both), and the config suite holds it
// equal to the template both ways (coverage), so neither can drift unnoticed.
//
// An entry is { id, section, label, kind, type, example, default?, whenMissing?, machine?, unread?, forced? }:
//   id       the logical id scripts name (`desk-env get <id>`, `perm <id>`); a §3 row's id is its Key
//   section  '0', '1', '2', '3', '3b', '4' or '5'
//   label    the row's first cell as the template writes it, backticks aside (a §3 row's Key)
//   kind     'value' (one item), 'list' (one backtick span per item), 'perm' (a §3 permission) or
//            'table' (a `###` table of the person's own rows, matched by its heading)
//   type     the TYPES name each item parses by
//   example  a value that parses by the type: a string, or an array of items for a list or table
//   default  what the row's reader uses when the row is unset, where it uses one. Data reported beside
//            the value, never substituted for it: an unset row still reads as unset
//   whenMissing  for a row that unset does something its default (a §3 row's `no`) does not: what an install that finds it
//            missing does in place of writing the default (drift-asks.mjs), { value, why } to write that
//            value, or { leave: true } to leave the row out
//   machine  the machine profile key the row falls back to when the repo leaves it unset
//   unread   true for a row no script reads through desk-env yet: it stays out of CONFIG_ROWS, so
//            `desk-env ids`, `get` and `config` print only the rows scripts read
//   forced   [{ row, when, value, reason }] where another row settles this one (settledBy, forcedRows)
//   behaviour true for an on/off row of the behaviour registry (behaviours.mjs), which gives its default
// The §3c rule ledger and the rows inside a 'table' entry's table are the person's own, so they have
// no entries.

import { posix } from 'node:path';
import { behaviourOf } from './behaviours.mjs';
import { OPENCODE_GO, VERCEL_TOKEN_PASS, withoutProvider } from './endpoint-subscriptions.mjs';
import {
  REGISTRY,
  holdCheckIds,
  parseHostActions,
} from './host-actions.mjs';
import {
  PROD_REFUSED_WHY,
  PROD_ROWS,
} from './standing.mjs';

// A config value a reader refuses rather than guesses at. desk-env re-exports it.
export class DeskConfigError extends Error {}

export const isNone = (v) => (Array.isArray(v) ? v.length === 1 && isNone(v[0]) : /^none$/i.test(String(v ?? '').trim()));
// `none` beside other items is a note written in backticks, which configValues refuses.
export const mixesNone = (items) => items.length > 1 && items.some((x) => isNone(x));
// Whether a row that is on unless it says `off` is on, from its value as set (null where unset).
export const onUnlessOff = (row) => String(row ?? '').trim().toLowerCase() !== 'off';
// What green means here, from config §4 Required and Advisory checks' values: unset or `none` is none.
export function gateListsOf({ required, advisory }) {
  const list = (v) => (v && !isNone(v) ? v : []);
  return { required: list(required), advisory: list(advisory) };
}
// A row as `read` gives it, or null where it is unset or cannot be read.
export const rowOrUnset = (read) => { try { return read() ?? null; } catch { return null; } };
// gateListsOf from `values(id)`, a config's row items, where a row that cannot be read is as unset.
export const gateListsIn = (values) => gateListsOf({ required: rowOrUnset(() => values('required-checks')), advisory: rowOrUnset(() => values('advisory-checks')) });
// §4 Gate reviewers' logins as gate.mjs loginIn reads a list, from `read()` (desk-env.mjs gateReviewers);
// null where the row names none or cannot be read.
export const gateReviewersHandle = (read) => rowOrUnset(read)?.join(',') || null;

// §2 Design canvases directory as every reader takes it: repo-relative, `/`-separated, no trailing
// slash; `docs/design` where unset or TODO, null where `none`. `override` (DESK_DESIGN_DIR, where the
// caller honours it) wins over the row. Throws on a folder outside the repo.
export function designDirOf(raw, override) {
  const given = String(override || [].concat(raw ?? [])[0] || '').trim().replace(/^`|`$/g, '');
  const v = given && !/^todo\b/i.test(given) ? given : 'docs/design/';
  if (isNone(v)) return null;
  const rel = posix.normalize(v.replace(/\\/g, '/')).replace(/\/+$/, '');
  if (rel === '.' || rel === '..' || rel.startsWith('/') || rel.startsWith('../')) {
    throw new DeskConfigError(`config §2 "Design canvases directory" must be a folder inside the repo, not ${v}`);
  }
  return rel;
}

// ---- the row grammars ------------------------------------------------------------------------
// desk-env re-exports each under the same name.

// A command item may name the directory it runs in, relative to the repo root: `apps/api: uv run pytest`.
// -> { dir: 'apps/api' | '.', cmd }. The directory must be a plain relative path (no spaces, no ..).
// A leading `./` is dropped, so `./apps/api` and `apps/api` name the same directory wherever items are matched.
export function parseCommandItem(item) {
  const m = /^([A-Za-z0-9._][A-Za-z0-9._/-]*):\s+(\S.*)$/.exec(String(item).trim());
  if (m && !m[1].split('/').includes('..')) {
    return { dir: m[1].replace(/\/+$/, '').replace(/^(\.\/+)+/, '') || '.', cmd: m[2] };
  }
  return { dir: '.', cmd: String(item).trim() };
}

// An IANA zone name this machine's Intl knows. with-lock.sh --tz runs this same check.
export function tzZone(zone) {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(String(zone ?? ''))) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}
// A §4 Timezone tests item, `<IANA zone>: [<dir>: ]<command>`, which a worker runs as
// `with-lock.sh test --tz <zone> [--cwd <dir> --] <command>`. -> { zone, dir, cmd }, or null.
const TZ_ITEM_FORM ='`<IANA zone>: [<dir>: ]<command>`';
export const TZ_ITEM_REFUSED = `is not ${TZ_ITEM_FORM} with a zone this machine knows`;
export function parseTzItem(item) {
  const m = /^(\S+):\s+(\S.*)$/.exec(String(item ?? '').trim());
  return m && tzZone(m[1]) ? { zone: m[1], ...parseCommandItem(m[2]) } : null;
}

// A §4 Local gate attestation item, `<suite> = [<dir>: ]<command>` (local-gate.mjs): the attestation name
// a full, passing run of that command earns. -> { suite, dir, cmd } with cmd's spaces collapsed, or null.
export function parseGateItem(item) {
  const m = /^([^\s=]+)\s*=\s*(\S.*)$/.exec(String(item ?? '').trim());
  if (!m || !/^[a-z0-9][a-z0-9-]*$/.test(m[1])) return null;
  const { dir, cmd } = parseCommandItem(m[2]);
  return { suite: m[1], dir, cmd: cmd.split(/\s+/).join(' ') };
}
// A §4 Test sign-in item, `<app dir>: <email>` or a bare email for the root: an existing development
// user's address, never a password; `<app dir>: none` for an app that needs no sign-in.
// -> { dir, email }, email null for `none`, or null where the rest is not one address.
export function testSigninOf(item) {
  const { dir, cmd } = parseCommandItem(item);
  if (dir !== '.' && isNone(cmd)) return { dir, email: null };
  return /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(cmd) ? { dir, email: cmd } : null;
}

// A §4 Test sign-in permissions item, `<app dir>: <PERMISSION>[, <PERMISSION>…]` or the names alone for
// the root: what the app's §4 Test sign-in user must hold in its Clerk `public_metadata.services`.
// -> { dir, perms }, or null where a name is not letters, digits, `_`, `.` or `-`.
export function signinPermissionsOf(item) {
  const { dir, cmd } = parseCommandItem(item);
  const perms = cmd.split(/\s*,\s*/);
  return perms.every((p) => /^[A-Za-z0-9_.-]+$/.test(p)) ? { dir, perms } : null;
}

// A §4 Preview database item, `<step>: <command>`: one step of the recipe that gives a PR adding a
// migration a database branch and preview of its own (preview-db.mjs). A command names the PR's
// branch, its database branch and its number only as {branch}, {db} and {pr}; a shell `${…}` is its own.
// -> { step, cmd }, or null.
export const PREVIEW_DB_STEPS = Object.freeze(['create', 'migrate', 'seed', 'override', 'rebuild', 'delete']);
export const PREVIEW_DB_PLACEHOLDERS = Object.freeze(['branch', 'db', 'pr']);
export function previewDbStepOf(item) {
  const m = /^([a-z]+):\s+(\S.*)$/.exec(String(item ?? '').trim());
  if (!m || !PREVIEW_DB_STEPS.includes(m[1])) return null;
  const names = [...m[2].matchAll(/(?<!\$)\{([^{}\s]*)\}/g)].map((x) => x[1]);
  return names.every((n) => PREVIEW_DB_PLACEHOLDERS.includes(n)) ? { step: m[1], cmd: m[2] } : null;
}

// The compose service a §4 Local services item starts with, ending at whitespace or a colon (`search
// :8108`, `search: 8108`, `search`), or null. The service-port type reads an item's service by it.
function localServiceName(item) {
  return /^[a-z0-9][a-z0-9_.-]*(?=[\s:]|$)/.exec(String(item ?? '').trim())?.[0] ?? null;
}

// §1 Git author name / email, from the row's spans: `Name <email>` or two spans, `Name` / `email`.
//   -> { name, email }, null where the row is unset or `none`, undefined where it is malformed
export function gitAuthorOf(items) {
  if (items == null || isNone(items)) return null;
  const one = items.length === 1 ? /^(.+?)\s*<([^<>]*)>$/.exec(String(items[0]).trim()) : null;
  const [name, email] = (one ? one.slice(1) : items.length === 2 ? items : []).map((x) => String(x).trim());
  if (!name || !email || !/^[^\s@<>]+@[^\s@<>]+$/.test(email) || /[<>\u0000-\u001f\u007f]/.test(name)) return undefined;
  return { name, email };
}

// §3b Sentry anomaly rule: a Sentry issue search query, then the least events and users a matching
// issue must have, `<query>; events >= <n>; users >= <n>`. The counts are the last two clauses, so the
// query may hold a `;` of its own. -> { query, events, users }, or null where it is not that form.
export function sentryRuleOf(value) {
  const m = /^(.*\S)\s*;\s*events\s*>=\s*(\d+)\s*;\s*users\s*>=\s*(\d+)$/i.exec(String(value ?? '').trim());
  return m ? { query: m[1].trim(), events: Number(m[2]), users: Number(m[3]) } : null;
}

// A GitHub login, a bot's included: what §4 Review account and §4 Gate reviewers both name.
const LOGIN = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\[bot\\])?';
// A §4 Review account value as { login, dir } (dir as written, `~` unexpanded), null where it is unset,
// a TODO or `none`, and undefined where it is malformed.
export function reviewAccountOf(value) {
  const v = String(value ?? '').trim();
  if (!v || isNone(v) || /^todo\b/i.test(v)) return null;
  const m = new RegExp(`^(${LOGIN})\\s*:\\s*(\\S.*)$`).exec(v);
  return m ? { login: m[1], dir: m[2].trim() } : undefined;
}
// §4 Gate reviewers from the row's spans: { logins, bad }. logins is null where the row is unset, a
// TODO, `none` or `any` (the gate counts any account); bad lists the spans that are not a GitHub login.
// `any` and a TODO match the whole span (a TODO may carry a note after a space or colon, which no login
// holds), so a login that begins with either is still a login.
export function gateReviewersOf(items) {
  if (items == null || isNone(items) || (items.length === 1 && /^(?:any$|todo(?:[\s:]|$))/i.test(String(items[0]).trim()))) return { logins: null, bad: [] };
  const bad = items.filter((x) => !new RegExp(`^${LOGIN}$`).test(String(x).trim()));
  return { logins: items.map((x) => String(x).trim()), bad };
}

// The §3 values a row takes beyond yes, ask and no: branch-delete's merged deletes a local branch only
// once its PR merged and the base holds all it has (merged-branch.mjs).
// A standing row's tap raises one item with one action (standing.mjs), so only a class that has that
// item takes it.
const EXTRA_VALUES = { 'branch-delete': ['merged'], 'standing-merge': ['tap'], 'standing-base-push': ['tap'] };
// The words a row reads but config refuses: a production class (standing.mjs) is never yes.
const REFUSED_VALUES = Object.fromEntries(PROD_ROWS.map((row) => [row, ['yes']]));
export const permValues = (key) => ['yes', ...(EXTRA_VALUES[key] ?? []), 'ask', 'no'].filter((w) => !REFUSED_VALUES[key]?.includes(w));
const permWords = (key) => [...permValues(key), ...(REFUSED_VALUES[key] ?? []), 'never', 'stop'];
// The refused word a §3 value of row `key` holds, or null (REFUSED_VALUES).
export const permRefused = (key, v) => (REFUSED_VALUES[key]?.includes(permMatch(key, v)) ? permMatch(key, v) : null);
// A §3 value's word, or null where the value holds none (a row whose value is not a permission).
export const permMatch = (key, v) => new RegExp(`^(${permWords(key).join('|')})\\b`, 'i').exec(String(v).trim())?.[1].toLowerCase() ?? null;
// A §3 value: one of permValues, or never or stop; anything else is a no.
export const permValue = (key, v) => (permRefused(key, v) ? 'no' : permMatch(key, v) ?? 'no');

// One §4 Field defaults item, `<field> = <value>` or `<field> = from parent`: { field, value } or
// { field, parent: true }, or null for an item that is neither.
export function fieldDefaultOf(item) {
  const m = /^\s*([^=\s]+)\s*=\s*(.*\S)\s*$/.exec(String(item ?? ''));
  if (!m) return null;
  return /^from parent$/i.test(m[2]) ? { field: m[1], parent: true } : { field: m[1], value: m[2] };
}

// §4 Required fields rules (the row's items, `none` dropped) for an issue type, or for every type with
// none named: {need: [field id, in rule order], malformed: [item that is not `<Type>[, <Type>…]: <field>[, <field>…]`]}.
export function requiredFieldsIn(rules, type) {
  const want = type == null ? null : String(type).trim().toLowerCase();
  const need = rules.flatMap((rule) => {
    const r = requiredRule(rule);
    return r && (want == null || r.types.some((t) => t.toLowerCase() === want)) ? r.fields : [];
  });
  return { need: [...new Set(need)], malformed: rules.filter((r) => !/^[^:]+:.*\S/.test(r)) };
}
const requiredRule = (rule) => {
  const m = /^([^:]+):(.+)$/.exec(rule);
  return m && { types: m[1].split(',').map((t) => t.trim()), fields: m[2].split(/[,\s]+/).filter(Boolean) };
};
// requiredFieldsIn for every type the rules name, so a caller with no node can look its type up:
// {need: {<type as first written>: [field id…]}, malformed: [item…]}, one key per type case-blind.
export function requiredFieldsByType(rules) {
  const types = new Map();
  for (const t of rules.flatMap((rule) => requiredRule(rule)?.types ?? [])) if (t && !types.has(t.toLowerCase())) types.set(t.toLowerCase(), t);
  return { need: Object.fromEntries([...types.values()].map((t) => [t, requiredFieldsIn(rules, t).need])), malformed: requiredFieldsIn(rules, null).malformed };
}

// A spend guard is a number of USD or explicitly off. Anything else ("25 USD", "0", "lots") is
// refused rather than read as off: a typo must never silently remove a cap.
//   -> { off: true } | { usd: <number> }, or throws DeskConfigError
export function parseBudget(raw, label) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (/^(none|off|no|no cap)$/.test(v)) return { off: true };
  if (/^\d+(\.\d+)?$/.test(v) && Number(v) > 0) return { usd: Number(v) };
  throw new DeskConfigError(`desk: ${label} is "${raw}" — want a positive number of USD, or none/off/no cap. Refusing to guess.`);
}

// Config §3b "Worker models": `default` (Opus for both tiers) or
// `standard=<model> high=<model>`, each a `claude --model` alias or full name. Either may be followed
// by `finder=<model>` (self-review finders) and `text=<model>` (the Stage 7 handoff session); unset,
// nothing overrides those. The finder model goes to the Agent tool's model override, which
// takes an alias (`sonnet`, `haiku`), not a full model name. Anything else is refused rather than read
// as default, so a typo never silently runs every worker on one model. Workers may not use Fable.
//   -> { standard, high }, plus finder and text where set, or throws DeskConfigError
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]*$/;
export const ALIAS = /^[a-z]+$/;
export const EXTRA_MODELS = ['finder', 'text'];
// The family of a model a worker is asked to run on, an alias or a full name, or null for any other.
export const workerFamily = (model) => /(?:^|[-/])(fable|opus|sonnet)(?:$|[-[.:])/i.exec(model ?? '')?.[1].toLowerCase() ?? null;
/** @returns {{ standard: string, high: string, finder?: string, text?: string }} */
export function parseWorkerModels(raw) {
  const words = String(raw ?? '').trim().split(/\s+/);
  const off = /^default$/i.test(words[0]);
  const pairs = words.slice(off ? 1 : 0).map((p) => p.split('='));
  const keys = pairs.map((p) => p[0]);
  const want = off ? [] : ['high', 'standard'];
  const bad = (why) => new DeskConfigError(`desk: config §3b "Worker models" is "${raw}" — ${why}want \`default\`, or \`standard=<model> high=<model>\`, either followed by \`finder=<alias>\` and \`text=<model>\` if set. Refusing to guess.`);
  const unknown = keys.filter((k, i) => pairs[i].length === 2 && !['high', 'standard', ...EXTRA_MODELS].includes(k));
  if (unknown.length) throw bad(`unknown key ${unknown.map((k) => `\`${k}\``).join(', ')}; `);
  const ok = pairs.every((p) => p.length === 2 && MODEL_NAME.test(p[1])) && new Set(keys).size === keys.length
    && keys.filter((k) => !EXTRA_MODELS.includes(k)).sort().join() === want.join();
  if (!ok) throw bad('');
  const m = Object.fromEntries(pairs);
  if (Object.values(m).some((model) => workerFamily(model) === 'fable')) throw bad('workers may not use Fable; ');
  if (m.finder && !ALIAS.test(m.finder)) throw bad(`the finder model \`${m.finder}\` is not an alias the Agent tool takes (\`sonnet\`, \`haiku\`); `);
  return { ...(off ? { standard: 'opus', high: 'opus' } : { standard: m.standard === 'default' ? 'opus' : m.standard, high: m.high === 'default' ? 'opus' : m.high }),
    ...Object.fromEntries(EXTRA_MODELS.filter((k) => m[k]).map((k) => [k, m[k]])) };
}

// Config §3b "Worker location": `local` (also when the row is unset), `cloud`, where plan-batch sends
// each ticket that needs nothing on this computer to a cloud session (cloud-worker.mjs), or
// `cloud local=<n>%`, which keeps n% of those (1 to 99) on this computer (parseLocalShare). Anything
// else is refused rather than read as local.
//   -> 'local' | 'cloud', or throws DeskConfigError
export function parseWorkerLocation(raw) {
  return workerLocationOf(raw).location;
}
// The share of a `cloud local=<n>%` row: n, a whole number from 1 to 99; 0 for `local` or `cloud`.
//   -> number, or throws DeskConfigError
export function parseLocalShare(raw) {
  return workerLocationOf(raw).share;
}
// The pin reason (queue.mjs local --reason, a ticket's `pinned`) of a ticket in the local share, and why
// it runs on this computer, as the plan and the pass say it.
export const LOCAL_SHARE = 'local-share';
export const LOCAL_SHARE_WHY = 'in the local share (config §3b Worker location)';
const LOCAL_SHARE_FORM =/^cloud\s+local\s*=\s*(\d+)\s*%$/;
function workerLocationOf(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'local' || v === 'cloud') return { location: v, share: 0 };
  const m = LOCAL_SHARE_FORM.exec(v);
  const n = m ? Number(m[1]) : NaN;
  if (n >= 1 && n <= 99) return { location: 'cloud', share: n };
  throw new DeskConfigError(`desk: config §3b "Worker location" is "${raw}" — want \`local\`, \`cloud\`, or \`cloud local=<1 to 99>%\`. Refusing to guess.`);
}

// Config §3b "Cloud environment": the claude.ai/code environment this repo's cloud sessions run in and
// what it provides, `<name> (<id>): <provides>`, the id and the provides each optional: `<id>` is the
// environment's `env_…` id (`ccpool_…` for a self-hosted one), or several separated by commas,
// one per Subscription login, as each claude.ai account holds its own copy of the environment (the
// start uses the one the login saved as its default, cloud-worker.mjs environmentArgs). Each provided thing is `db`,
// `browser` or `services:<name>[,<name>…]` (§4 Local services by their compose service name). `none`
// or unset is no environment: placement keeps every ticket that needs any of them local, and with no
// id every ticket (cloud-worker.mjs placement), so no session runs in an environment another repo shares.
//   -> { name, id, ids, db, browser, services: [name] } | null (id the first of ids, null and [] where the row names none), or throws DeskConfigError
export const CLOUD_ENV_ID = /^(?:env|ccpool)_[A-Za-z0-9_-]+$/;
export function parseCloudEnv(raw) {
  const v = String(raw ?? '').trim();
  if (!v || isNone(v) || /^todo$/i.test(v)) return null;
  const bad = (why) => new DeskConfigError(`desk: config §3b "Cloud environment" is "${raw}" — ${why}; want \`<environment name> (<env_… or ccpool_… id>): db browser services:<name>,<name>\`, any of the three, or \`none\`. Refusing to guess.`);
  const withId = /^([^:()]+?)\s*\(([^()]*)\)(?::\s+(.*))?$/.exec(v);
  const ids = withId ? withId[2].split(',').map((x) => x.trim()) : [];
  if (withId && (!ids.length || !ids.every((x) => CLOUD_ENV_ID.test(x)))) throw bad(`\`(${withId[2]})\` is not an environment id, or ids separated by commas`);
  const m = withId ? [null, withId[1], withId[3]] : /^([^:\s][^:]*?)(?::\s+(.*))?$/.exec(v);
  if (!m) throw bad('it names no environment');
  const env = { name: m[1].trim(), id: ids[0] ?? null, ids: [...new Set(ids)], db: false, browser: false, services: [] };
  for (const word of (m[2] ?? '').split(/\s+/).filter(Boolean)) {
    const s = /^services:(.+)$/i.exec(word);
    if (/^db$/i.test(word)) env.db = true;
    else if (/^browser$/i.test(word)) env.browser = true;
    else if (s && s[1].split(',').every(Boolean)) env.services.push(...s[1].split(','));
    else throw bad(`\`${word}\` is none of them`);
  }
  return env;
}

// Config §3b "Phase 0 levers": names, one per backtick span (a span may hold several, split on commas
// and spaces). Each lever named is pinned on for every ticket, outside any trial; `auto` beside them
// hands every lever not named to desk's trials; `none` alone is every lever off and no trials. No row,
// an unset row and no config at all read as `none`: off is the side that changes nothing. `none` beside
// any other name is invalid, and reads as `none`. A name desk does not know is kept in `unknown`, for
// the caller to name, and is never on.
//   leverRow -> { on: [lever], unknown: [name], auto, trial: [lever], arms: { <lever>: [arm] }, invalid: message | null }
//   parseLevers -> { on, unknown }
export const LEVERS = Object.freeze(['admission-model', 'codex', 'command-chaining', 'effort', 'failure-class', 'finder-model', 'handoff-threshold', 'ledger', 'ledger-record', 'liveness-lock-aware', 'memory', 'meter', 'preflight', 'progress-budget', 'question-handling', 'rereview-seats', 'review-reuse', 'start-text', 'text-model', 'triage-model', 'worker-model', 'wrappers']);
// A model lever's baseline arm (lever-registry.mjs `model`): the model §3b Worker models names for the
// start, so a ticket on it runs as it would with no trial. Every other value is a model name.
export const MODEL_BASELINE = 'config';
// The value a valued lever's on arm meant while it had two arms, by lever (a model, for a model lever):
// a log event or a ticket's pin written then names `on` (or `off`, the baseline), never a value, and
// reads as this value. Each such lever's baseline is `config`, which `off` reads as.
export const MODEL_LEGACY_ON = Object.freeze({ 'finder-model': 'sonnet', preflight: 'fingerprint' });
export const legacyModelValue = (lever, v) => (Object.hasOwn(MODEL_LEGACY_ON, lever) ? (v === 'on' ? MODEL_LEGACY_ON[lever] : v === 'off' ? MODEL_BASELINE : v) : v);
export const LEVERS_AUTO = 'auto';
export const leverWords = (items) => [...new Set((items ?? []).flatMap((x) => String(x).toLowerCase().split(/\s+/).flatMap(spanWords)).filter(Boolean))];
// `trial:<lever>` beside `auto` enrols a quality-risk lever in this repo's trials (levers-auto.mjs): with
// `auto` alone none is drawn or weighed. It pins nothing, and without `auto` it does nothing.
export const LEVER_TRIAL_PREFIX = 'trial:';
// `trial:<lever>=<arm>[,<arm>]` names the arms a valued lever's trial draws beside its baseline, kept
// whole as one word with the comma-separated words after it that are no lever, `auto`, `none` or
// `trial:`; lever-registry.mjs trialArms checks them against the lever's values.
const TRIAL_ARMS = /^trial:[^=,\s]+=/;
const armWord = (w) => !LEVERS.includes(w) && w !== LEVERS_AUTO && !isNone(w) && !w.startsWith(LEVER_TRIAL_PREFIX);
const spanWords = (w) => w.split(',').reduce((out, p) => {
  if (out.length && TRIAL_ARMS.test(out.at(-1)) && armWord(p)) out[out.length - 1] += `,${p}`;
  else out.push(p);
  return out;
}, []);
export function leverRow(items) {
  const words = leverWords(items);
  const named = words.filter((x) => !isNone(x) && x !== LEVERS_AUTO);
  const trialWords = named.filter((x) => x.startsWith(LEVER_TRIAL_PREFIX)).map((x) => x.slice(LEVER_TRIAL_PREFIX.length).split('=')[0]);
  const names = named.filter((x) => !x.startsWith(LEVER_TRIAL_PREFIX));
  const unknown = [...names, ...trialWords].filter((n) => !LEVERS.includes(n));
  if (words.some((x) => isNone(x)) && words.length > 1) {
    return { on: [], unknown, auto: false, trial: [], arms: {}, invalid: `\`none\` cannot sit beside another name ("${(items ?? []).join(' ')}"); every lever is read as off` };
  }
  const auto = words.includes(LEVERS_AUTO);
  const arms = {};
  for (const w of named.filter((x) => TRIAL_ARMS.test(x))) {
    const [name, list] = w.slice(LEVER_TRIAL_PREFIX.length).split(/=(.*)/s);
    if (auto && LEVERS.includes(name)) arms[name] = list.split(',').filter(Boolean);
  }
  return { on: names.filter((n) => LEVERS.includes(n)), unknown, auto, trial: auto ? [...new Set(trialWords.filter((n) => LEVERS.includes(n)))] : [], arms, invalid: null };
}
export function parseLevers(items) {
  const { on, unknown } = leverRow(items);
  return { on, unknown };
}

// Config §3b "Worker effort": `<start>=<effort>` pairs, read only with the effort lever on. A start is
// the stage a session starts at, `task` (a fix or review try) or `resume`. A value or start desk does
// not know is refused, naming it, whichever session is starting.
//   -> { <start>: <effort> }, or throws DeskConfigError
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const RESUME_STAGES = Object.freeze(['3', '4', '4b', '5', '6', '7', '8', '9']);
export const EFFORT_STARTS = Object.freeze(['0', ...RESUME_STAGES, 'task', 'resume']);
// The worker starts: every start a worker makes but a review round's (4b) and Stage 7's. The
// worker-model and effort levers are weighed on these, and the effort lever's arm sets these alone.
export const WORKER_STARTS = Object.freeze(EFFORT_STARTS.filter((s) => !['4b', '7'].includes(s)));
export function parseWorkerEffort(items) {
  const row = (items ?? []).join(' ').trim();
  const bad = (why) => new DeskConfigError(`desk: config §3b "Worker effort" is "${row}" — ${why}want \`none\`, or \`<start>=<effort>\` pairs: a start of ${EFFORT_STARTS.join(', ')}, and an effort of ${EFFORTS.join(', ')}. Refusing to guess.`);
  const out = {};
  for (const pair of row.split(/[\s,]+/).filter((p) => p && !isNone(p))) {
    const [start, effort, ...rest] = pair.split('=');
    if (effort === undefined || rest.length) throw bad(`\`${pair}\` is not a pair; `);
    if (!EFFORT_STARTS.includes(start)) throw bad(`unknown start \`${start}\`; `);
    if (!EFFORTS.includes(effort)) throw bad(`unknown effort \`${effort}\`; `);
    if (out[start]) throw bad(`start \`${start}\` is named twice; `);
    out[start] = effort;
  }
  return out;
}

// Config §3b "Codex review": `<role>=<model>:<effort>` pairs for the codex finder and refuter, and
// `timeout=<seconds>` for every call, read by desk-codex.mjs with the codex lever on. A role or value
// the row leaves out keeps its default; one desk does not know is refused, naming it. `risky=<effort>`
// is the finder's effort on a diff touching §3b "Codex risky paths"; left out, it is the finder's own.
// A model of `default` is null: codex is passed no model and runs at its login's own default.
//   -> { finder: { model, effort }, refuter: { model, effort }, timeout, risky }, or throws DeskConfigError
export const CODEX_ROLES = Object.freeze(['finder', 'refuter']);
export const CODEX_EFFORTS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh']);
export const CODEX_DEFAULTS = Object.freeze({ finder: { model: null, effort: 'medium' }, refuter: { model: null, effort: 'low' }, timeout: 600 });
export function parseCodexReview(items) {
  const row = (items ?? []).join(' ').trim();
  const bad = (why) => new DeskConfigError(`desk: config §3b "Codex review" is "${row}" — ${why}want \`none\`, or \`finder=<model>:<effort> refuter=<model>:<effort> timeout=<seconds> [risky=<effort>]\` with an effort of ${CODEX_EFFORTS.join(', ')}. Refusing to guess.`);
  const out = { finder: { ...CODEX_DEFAULTS.finder }, refuter: { ...CODEX_DEFAULTS.refuter }, timeout: CODEX_DEFAULTS.timeout, risky: null };
  const seen = new Set();
  for (const pair of row.split(/[\s,]+/).filter((p) => p && !isNone(p))) {
    const [key, value, ...rest] = pair.split('=');
    if (value === undefined || rest.length) throw bad(`\`${pair}\` is not a pair; `);
    if (seen.has(key)) throw bad(`\`${key}\` is named twice; `);
    seen.add(key);
    if (key === 'timeout') {
      if (!/^[1-9]\d*$/.test(value)) throw bad(`timeout \`${value}\` is not a whole number of seconds; `);
      out.timeout = Number(value);
      continue;
    }
    if (key === 'risky') {
      if (!CODEX_EFFORTS.includes(value)) throw bad(`unknown effort \`${value}\`; `);
      out.risky = value;
      continue;
    }
    if (!CODEX_ROLES.includes(key)) throw bad(`unknown role \`${key}\`; `);
    const [model, effort, ...more] = value.split(':');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model ?? '') || more.length) throw bad(`\`${value}\` is not <model>:<effort>; `);
    if (!CODEX_EFFORTS.includes(effort)) throw bad(`unknown effort \`${effort ?? ''}\`; `);
    out[key] = { model: model === 'default' ? null : model, effort };
  }
  out.risky ??= out.finder.effort;
  return out;
}

// Config §3 "opencode-go": the OpenCode Go models that may be sent repo content, one span each as
// `<model> <eu|us> zero-retention`, the model as OpenCode names it (an `opencode-go/` prefix is taken).
// Unset or `no` names none, so every OpenCode Go start is refused. A span in another region, or without
// the zero-retention mark, is refused, naming it. Every other endpoint subscription kind
// (endpoint-subscriptions.mjs) has a §3 row of its own, named by its kind, read the same way with that
// `kind`: its spans name its models, an optional `<kind>/` taken.
//   -> [{ model, region }], or throws DeskConfigError
const GO_REGIONS = Object.freeze(['eu', 'us']);
const ZERO_RETENTION = 'zero-retention';
export const MODEL_SPAN_FORM = `<model> <${GO_REGIONS.join('|')}> ${ZERO_RETENTION}`;
// A model as kind `kind` names it: one word on OpenCode Go; on a kind whose models are a gateway's ids
// (Token Pass's `zai/glm-5.3`), words joined by slashes.
const WORD = '[A-Za-z0-9][A-Za-z0-9._-]*';
const modelName = (kind) => (kind === OPENCODE_GO.kind ? new RegExp(`^${WORD}$`) : new RegExp(`^${WORD}(?:/${WORD})*$`));
export function parseOpencodeGo(items, kind = OPENCODE_GO.kind) {
  const spans = [].concat(items ?? []).map((s) => String(s).trim()).filter(Boolean);
  if (!spans.length || (spans.length === 1 && /^no$/i.test(spans[0]))) return [];
  const bad = (span, why) => new DeskConfigError(`desk: config §3 ${kind} span \`${span}\` ${why} — want \`no\`, or one span per model as \`${MODEL_SPAN_FORM}\`, e.g. \`kimi-k3.1-pro eu ${ZERO_RETENTION}\`. Refusing to guess.`);
  return spans.map((span) => {
    const words = span.split(/\s+/);
    if (!words.some((w) => w.toLowerCase() === ZERO_RETENTION)) throw bad(span, `has no \`${ZERO_RETENTION}\` mark, so the model may keep what it is sent;`);
    const [named, region, mark] = words;
    const model = withoutProvider(kind, named);
    if (words.length !== 3 || mark.toLowerCase() !== ZERO_RETENTION || !modelName(kind).test(model)) throw bad(span, 'is not one model, its region and the mark;');
    if (!GO_REGIONS.includes(region.toLowerCase())) throw bad(span, `has region \`${region}\`, and only ${GO_REGIONS.join(' or ')} is allowed;`);
    return { model, region: region.toLowerCase() };
  });
}

// The items of a path-glob row that are not a repo path glob: empty, holding a space, absolute, or with
// a `..` segment. Shared by §4 Append-only paths and §3b Codex risky paths, which match globs alike.
export const notRepoGlobs = (globs) => globs.filter((g) => !g || /\s/.test(g) || g.startsWith('/') || g.split('/').includes('..'));

// Config §3b "Codex risky paths": path globs, one per span, a diff touching any of which runs the
// codex finder at the Codex review row's `risky` effort. Unset or `none` names none. An item with a
// space, an absolute path or a `..` is refused, naming it.
//   -> [glob], or throws DeskConfigError
export function parseCodexRiskyPaths(items) {
  if (items == null || isNone(items)) return [];
  const globs = items.map((s) => String(s).trim());
  const wrong = notRepoGlobs(globs);
  if (wrong.length) throw new DeskConfigError(`desk: config §3b "Codex risky paths" has ${wrong.map((g) => `\`${g}\``).join(', ')}, which is not a repo path glob — want \`none\`, or one glob per span, e.g. \`src/billing/**\`. Refusing to guess.`);
  return globs;
}

// §3b "Spawn gate (available memory)", e.g. `start work > 8 GiB · hold 4–8 · drop to 1 below 4`:
// start = spawn only above this, hold = below it run at most one worker, dropTo = that one.
// Unset reads as the template's recommended values.
export function spawnGateOf(row) {
  const v = row ?? '';
  const num = (re) => { const m = re.exec(v); return m ? Number(m[1]) : null; };
  const start = num(/start[^0-9]*(\d+(?:\.\d+)?)/i) ?? num(/(\d+(?:\.\d+)?)/) ?? 8;
  const hold = num(/below\s*(\d+(?:\.\d+)?)/i) ?? num(/hold\s*(\d+(?:\.\d+)?)/i) ?? Math.min(4, start);
  const dropTo = num(/(?:drop to|drop)\s*(\d+)/i) ?? num(/(\d+)\s*below/i) ?? 1;
  return { start, hold, dropTo };
}

// §3b "Per-file collision budget": how many running tickets may name one file before a ticket naming
// it waits. `<big> over <lines> lines, else <small>` gives a file longer than <lines> on the batch base
// <big> places and any other <small>; a bare `<k>` gives every file k. `; serial: <glob>, ...` (or
// `none`) keeps the files it names at 1. Unset (null) is `3 over 1000 lines, else 2; serial: none`. A
// row that does not read is 1 for every file, with `bad` saying so: a typo never loosens the guard. The
// row is one code span: a cell of more than one is read whole and does not read, since its first span
// alone would drop the serial list without a word.
//   -> { big, lines, small, serial: [glob], bad: string | null }
const FILE_BUDGET_DEFAULT = { big: 3, lines: 1000, small: 2, serial: [] };
export function fileBudget(row) {
  if (row == null) return { ...FILE_BUDGET_DEFAULT, bad: null };
  const spans = [].concat(row);
  const v = spans.length === 1 ? String(spans[0]).trim() : '';
  const m = /^(?:(\d+)\s+over\s+(\d+)\s+lines?\s*,\s*else\s+(\d+)|(\d+))\s*(?:;\s*serial\s*:\s*(.*))?$/i.exec(v);
  const serial = m?.[5] == null || isNone(m[5].trim()) ? [] : m[5].split(',').map((s) => s.trim());
  const big = Number(m?.[1] ?? m?.[4]);
  const small = Number(m?.[3] ?? m?.[4]);
  if (!m || !(big >= 1) || !(small >= 1) || serial.some((g) => !g || /\s/.test(g))) {
    const read = spans.length === 1 ? `reads "${v}"` : 'holds more than one code span';
    return { big: 1, lines: 0, small: 1, serial: [], bad: `config §3b "${CONFIG_ROWS['file-budget'].row}" ${read}, not one \`<k> over <n> lines, else <k>; serial: <globs>\`` };
  }
  return { big, lines: m[2] == null ? 0 : Number(m[2]), small, serial, bad: null };
}

// ---- the types ---------------------------------------------------------------------------------
// A type parses one item (a backtick span, trimmed) and never throws: -> { value } or { error, fatal }.
// A `cell` type parses the row's every span at once instead, for a row whose reader reads them together.
// An error is fatal exactly where the row's reader refuses the value today (throws DeskConfigError),
// and not fatal where the reader warns, returns it as an error or reads past it.
const ok = (value) => ({ value });
const fail = (error, fatal = false) => ({ error, fatal });
const refusing = (grammar) => ({
  parse(item) {
    try { return ok(grammar(item)); } catch (e) { return fail(e.message, e instanceof DeskConfigError); }
  },
});
// A cell type: its grammar takes the spans, and a lone item is one span. noneFatal is false where the
// reader catches configValues' refusal of a `none` beside other spans rather than throwing it.
const cell = (type, noneFatal = true) => ({ cell: true, noneFatal, parse: (items) => type.parse([].concat(items ?? [])) });
const matching = (form, test, value = (s) => s) => ({ parse: (item) => (test(item) ? ok(value(item)) : fail(`"${item}" is not ${form}`)) });
// A type for a row whose grammar parses a list of items into { [key]: values, errors }: one item parses
// alone, and its error is not fatal, as the row's reader returns it rather than throwing.
const itemsOf = (grammar, key, form) => ({
  parse(item) { const r = grammar([item]); return r.errors.length ? fail(`${r.errors[0]} is not ${form}`) : ok(r[key][0] ?? 'none'); },
});
const oneOf = (...words) => matching(words.map((w) => `\`${w}\``).join(' or '), (s) => words.includes(s.toLowerCase()), (s) => s.toLowerCase());
const WHOLE = /^\d+$/;
const NUMBER = /^\d+(\.\d+)?$/;
const permType = (key) => {
  const words = permWords(key).filter((w) => !REFUSED_VALUES[key]?.includes(w));
  const form = `${words.slice(0, -1).map((w) => `\`${w}\``).join(', ')} or \`${words.at(-1)}\``;
  return { parse: (item) => {
    const m = permMatch(key, item);
    // Not fatal: the reader reads it as `no` (standing.mjs), never as yes.
    if (m && permRefused(key, item)) return fail(`"${item}" is refused: ${PROD_REFUSED_WHY}, so it is ${form}`);
    return m ? ok(m) : fail(`"${item}" is not ${form}`);
  } };
};
// What follows a §4 Local services item's service name: nothing, or `:<port>`.
const PORT_TAIL = /^\s*(?::\s*(\d{1,5}))?$/;
const servicePort = (s) => {
  const service = localServiceName(s);
  const port = service == null ? null : PORT_TAIL.exec(s.slice(service.length));
  return port && (port[1] == null || Number(port[1]) <= 65535) ? { service, port: port[1] == null ? null : Number(port[1]) } : null;
};
// The form of a §4 Local services item, as the service-port type's error and drift's UNLISTED line name it.
export const SERVICE_PORT_FORM = '`<service> [:<port>]`';
// One §4 Local services item read by the row's service-port type: -> { value: { service, port } } or
// { error } naming the form. worker-settings allow-lists a worker starting the service by this read,
// and drift names an item it refuses. desk-env re-exports it.
export const parseServicePort = (item) => TYPES['service-port'].parse(String(item ?? '').trim());
// §3b Check-in times: every span joined, then local HH:MM times split on commas or spaces. The digest
// reads the row through these (digest.mjs checkinTimes) and falls back to its default on a bad row, so
// the type's error is not fatal.
export const CHECKIN_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const checkinTimesOf = (items) => [].concat(items).join(' ').split(/[\s,]+/).filter(Boolean);

// §4 Known flaky checks items: `<check>: <glob> [<glob>…]`, split on the last `: ` so a check name may
// hold one. The globs are the paths whose change can make that check fail for real: a PR touching one
// never has the check waived. `<check>: <file> > <test>` names one test in a check instead, split on
// the first ` > `: that check is waived only when each of its failure annotations names a listed test,
// and the test's file is its path. An item with no check, no glob, or no file or test is an error.
// gate.mjs re-exports it.
export function parseFlaky(items) {
  const flaky = [];
  const errors = [];
  for (const x of items || []) {
    if (!x || /^none$/i.test(x.trim())) continue;
    const gt = x.indexOf(' > ');
    if (gt >= 0) {
      const head = x.slice(0, gt); // cut-ok: to a position
      const j = head.lastIndexOf(': ');
      const name = j < 0 ? '' : head.slice(0, j).trim();
      const file = j < 0 ? '' : head.slice(j + 2).trim();
      const title = x.slice(gt + 3).trim();
      if (!name || !file || /\s/.test(file) || !title) errors.push(`\`${x}\``);
      else flaky.push({ name, paths: [file], test: { file, title } });
      continue;
    }
    const i = x.lastIndexOf(': ');
    const name = i < 0 ? '' : x.slice(0, i).trim();
    const paths = i < 0 ? [] : x.slice(i + 2).trim().split(/\s+/).filter(Boolean);
    if (!name || !paths.length) errors.push(`\`${x}\``);
    else flaky.push({ name, paths });
  }
  return { flaky, errors };
}

// §4 State checks items: checks that read the PR's state (its reviews, approvals, title or another
// gate over those) rather than its code, so a rerun reads the same state and fails the same way. Each
// is `<check>` or `<check>: <kind>`, split on the last `: `: kind `verdict` reads the desk-review
// verdict at the head (a review worker posts a fresh one), `approval` reads a person's approval at
// the head (only a person clears it); a bare check reads other state, such as the title or an
// aggregate gate failing because of one of the others. A one-word tail that is no kind is an error,
// never a guess. Unset is desk-gate.yml's two state jobs; `none` names none.
// `<check>: external <login>` is a gate that reads the review of an outside reviewer, such as a review
// bot posting from its own account: kind `external`, with `login` that account. desk posts no review
// for it; the pass waits for that reviewer at the head and sends its findings to a fix worker.
// gate.mjs re-exports these.
export const STATE_KINDS = ['verdict', 'approval'];
export const DEFAULT_STATE_CHECKS = [{ name: 'desk-review verdict', kind: 'verdict' }, { name: 'protected-path approval', kind: 'approval' }];
export function parseStateChecks(items) {
  if (items == null) return { checks: DEFAULT_STATE_CHECKS, errors: [] };
  const checks = [];
  const errors = [];
  for (const x of items) {
    if (!x || /^none$/i.test(x.trim())) continue;
    const i = x.lastIndexOf(': ');
    const tail = i < 0 ? '' : x.slice(i + 2).trim();
    const ext = /^external\s+(\S+)$/.exec(tail);
    if (ext) { const name = x.slice(0, i).trim(); if (name) checks.push({ name, kind: 'external', login: ext[1] }); else errors.push(`\`${x}\``); continue; }
    if (/^external$/.test(tail)) { errors.push(`\`${x}\` (external names the reviewer's login: \`<check>: external <login>\`)`); continue; }
    const kind = STATE_KINDS.includes(tail) ? tail : null;
    const name = (kind ? x.slice(0, i) : x).trim();
    if (!name || (!kind && /^[a-z]+$/.test(tail))) errors.push(`\`${x}\``);
    else checks.push({ name, kind });
  }
  return { checks, errors };
}

// §4 Checks workers can't fix, Check builds and Pre-merge steps items: `<check>: <what fixes it>`,
// split on the first `: `, so the command may hold one. An item with no check or no command is an
// error, never a guess. workflow-yaml.mjs and fix-tries.mjs re-export it.
export function parseOperatorChecks(items) {
  const checks = [];
  const errors = [];
  for (const x of items || []) {
    if (!x || /^none$/i.test(x.trim())) continue;
    const i = x.indexOf(': ');
    const name = i < 0 ? '' : x.slice(0, i).trim();
    const command = i < 0 ? '' : x.slice(i + 2).trim();
    if (!name || !command) errors.push(`\`${x}\``);
    else checks.push({ name, command });
  }
  return { checks, errors };
}

// §4 Health fixes items: `<check id>: <command>`, split on the first `: `, the check one of health.mjs
// CHECKS by id that can hold a spawn (HEALTH_FIX_CHECKS, which the health suite holds equal to CHECKS
// less HOLDS_NO_SPAWN: a browser fix would never run) and each check once. A pass runs the command once per failure streak of that check, in the main checkout, then runs the
// check again (health.mjs). A command that raises its privileges (sudo, doas, su, pkexec, anywhere in
// it) is refused: a pass runs unattended and nothing may wait on a password or act as root.
// -> { fixes: [{ check, command }], errors: [why] }, the refused items left out of fixes.
export const HEALTH_FIX_CHECKS = Object.freeze(['gh', 'jira', 'claude', 'codex', 'disk', 'database']);
export const HEALTH_FIX_FORM = `\`<check id>: <command>\`, the check one of ${HEALTH_FIX_CHECKS.join(', ')}, each check once`;
const ELEVATES = /(?:^|[\s;&|(`'"])(?:[^\s'"]*\/)?(?:sudo|doas|su|pkexec)(?=\s|$|[;&|)`'"])/;
export function parseHealthFixes(items) {
  const fixes = [];
  const errors = [];
  for (const x of items || []) {
    if (!x || isNone(x)) continue;
    const i = x.indexOf(': ');
    const check = i < 0 ? '' : x.slice(0, i).trim();
    const command = i < 0 ? '' : x.slice(i + 2).trim();
    if (!HEALTH_FIX_CHECKS.includes(check) || !command) errors.push(`\`${x}\` is not ${HEALTH_FIX_FORM}`);
    else if (fixes.some((f) => f.check === check)) errors.push(`\`${x}\` names the ${check} check a second time: one fix a check`);
    else if (ELEVATES.test(command)) errors.push(`\`${x}\` is refused: it raises privileges (sudo, doas, su or pkexec), and a pass runs it unattended`);
    else fixes.push({ check, command });
  }
  return { fixes, errors };
}

// §4 Checks a format or codegen run fixes: `<check>: format` or `<check>: codegen`, the check named
// exactly as GitHub shows it, split at its last `: ` so a check name may hold one. Each fix is the §4 row
// of that name (Format, Codegen) whose commands the pass runs on a batch base red only on such checks
// (base-format.mjs). -> { checks: [{ name, fix }], errors: [item] }
const FIX_KINDS = Object.freeze(['format', 'codegen']);
export function parseFixChecks(items) {
  const checks = [];
  const errors = [];
  for (const x of items || []) {
    if (!x || /^none$/i.test(x.trim())) continue;
    const i = x.lastIndexOf(': ');
    const name = i < 0 ? '' : x.slice(0, i).trim();
    const fix = i < 0 ? '' : x.slice(i + 2).trim().toLowerCase();
    if (!name || !FIX_KINDS.includes(fix) || checks.some((c) => c.name === name)) errors.push(`\`${x}\``);
    else checks.push({ name, fix });
  }
  return { checks, errors };
}

// The §4 command rows whose fixes a base merge into a ticket's branch must run, and commit, before its
// push (DS-1503 AC2): §4 Format where it names a command, and §4 Codegen where it names one and §4
// "Checks a format or codegen run fixes" maps a check to `codegen`. `read(id)` gives a row's items (any
// of null, `none` or a list). Where this is non-empty desk never brings the base in with gh pr
// update-branch, which merges on GitHub with no fix run before it. -> ['format-cmd'?, 'codegen-cmd'?]
const setItems = (v) => [].concat(v ?? []).map((x) => String(x ?? '').trim()).filter((x) => x && !/^none\b/i.test(x));
export function mergeFixRows(read) {
  const get = (id) => { try { return setItems(read(id)); } catch { return []; } };
  const rows = [];
  if (get('format-cmd').length) rows.push('format-cmd');
  if (get('codegen-cmd').length && parseFixChecks(get('fix-checks')).checks.some((c) => c.fix === 'codegen')) rows.push('codegen-cmd');
  return rows;
}

// §4 Live reads items: `<name>: <command>`, as parseOperatorChecks reads them, where the name is a file
// name too, so it holds no path. A paid call carries both its £ caps after the name, as
// `<name> [£0.10/call, £2/day]: <command>`; a bracket without both, or a name given twice in any case,
// is refused. -> { reads: [{ name,
// command, caps: { call, day } in pounds, or null for a free read }], errors: [item] }. live-read.mjs
// re-exports it.
const LIVE_READ_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const POUNDS = String.raw`£(\d+(?:\.\d+)?)`;
const LIVE_READ_CAPS = new RegExp(String.raw`^${POUNDS}\s*/\s*call\s*,\s*${POUNDS}\s*/\s*day$`, 'i');
export const LIVE_READ_FORMS = '`<name>: <command>`, or for a paid call `<name> [£0.10/call, £2/day]: <command>`';
export function parseLiveReads(items) {
  const { checks, errors } = parseOperatorChecks(items);
  const reads = [];
  for (const c of checks) {
    const item = `\`${c.name}: ${c.command}\``;
    const m = /^([^\s[]+)\s*\[(.*)\]$/.exec(c.name);
    const name = m ? m[1] : c.name;
    if (!LIVE_READ_NAME.test(name)) { errors.push(`${item} (a name holds only letters, digits, . _ and -)`); continue; }
    // A park names an entry whatever its case, so two entries of one name would both run on it.
    if (reads.some((r) => r.name.toLowerCase() === name.toLowerCase())) { errors.push(`${item} (another entry is already named ${name})`); continue; }
    if (!m) {
      if (c.name.includes('[')) errors.push(`${item} (a paid call's caps are written \`<name> [£0.10/call, £2/day]\`)`);
      else reads.push({ name, command: c.command, caps: null });
      continue;
    }
    const caps = LIVE_READ_CAPS.exec(m[2].trim());
    const call = caps ? Number(caps[1]) : 0, day = caps ? Number(caps[2]) : 0;
    if (!caps || !(call > 0) || !(day > 0)) { errors.push(`${item} (a paid call takes both caps, each over £0, as \`${name} [£0.10/call, £2/day]\`)`); continue; }
    reads.push({ name, command: c.command, caps: { call, day } });
  }
  return { reads, errors };
}

// §4 Merge holds items: `<glob>: <why>`, split on the first `: `. A bare glob holds with no reason given.
// `<glob>#<key>` holds a JSON file only when the PR changes that key (dotted for a nested one), so
// `package.json#scripts` holds a PR that edits the scripts but not one that only bumps versions.
// `glob` is the item as written, for reporting; `path` is the part matched against file names.
// `<why>; desk checks: <handler id>` names the merge hold check desk ships (host-actions.mjs, a
// handler marked `hold`) that clears the hold: the merge driver runs it before merging where §3
// merge-hold-routine is yes. An item carrying command text (`; desk runs: <command>`) or naming an id
// that is no hold check desk ships is refused: `refused` says why, `handler` is null, and the path stays
// held for a person.
// NO_REASON is the reason desk writes itself for a hold item with none: it names no check an agent
// could run, so it is a person's. gate.mjs re-exports these.
export const CHECK_MARK = '; desk checks: ';
export const COMMAND_MARK = '; desk runs: ';
export const NO_REASON = '(no reason given in §4 Merge holds)';
const HOLD_FORM = '`<glob>: <why>; desk checks: <handler id>`';
export function parseHolds(items, registry = REGISTRY) {
  if (!items) return [];
  return items.filter((x) => x && !/^none$/i.test(x.trim())).map((x) => {
    const i = x.indexOf(': ');
    const glob = (i < 0 ? x : x.slice(0, i)).trim();
    let why = i < 0 ? NO_REASON : x.slice(i + 2).trim();
    let handler = null, refused = null;
    const cmd = why.indexOf(COMMAND_MARK);
    const chk = why.indexOf(CHECK_MARK);
    if (cmd >= 0) {
      refused = `\`${x.trim()}\` carries command text, which desk does not run: name a merge hold check desk ships, as ${HOLD_FORM} (/desk-update proposes the rewrite)`;
      why = why.slice(0, cmd).trim() || NO_REASON; // cut-ok: to a mark's position
    } else if (chk >= 0) {
      const id = why.slice(chk + CHECK_MARK.length).trim();
      why = why.slice(0, chk).trim() || NO_REASON; // cut-ok: to a mark's position
      const ids = holdCheckIds(registry);
      if (registry.get(id)?.hold) handler = id;
      else refused = `\`${x.trim()}\` names \`${id}\`, which is no merge hold check desk ships${ids.length ? ` (it ships ${ids.join(', ')})` : ' (it ships none yet)'}`;
    }
    const k = glob.indexOf('#');
    return { glob, path: k < 0 ? glob : glob.slice(0, k), key: k < 0 ? null : glob.slice(k + 1), why, handler, refused };
  });
}

export const TYPES = Object.freeze({
  text: matching('text', () => true),
  perm: permType(null),
  'perm-merged': permType('branch-delete'),
  // The standing rows (standing.mjs): a class with a tap item, one without, and a production class.
  'perm-tap': permType('standing-merge'),
  'perm-prod': permType('standing-prod-deploy'),
  whole: matching('a whole number', (s) => WHOLE.test(s), Number),
  'whole-or-none': matching('a whole number or `none`', (s) => WHOLE.test(s) || isNone(s), (s) => (isNone(s) ? 'none' : Number(s))),
  'sentry-rule': matching('`<query>; events >= <n>; users >= <n>` or `none`', (s) => isNone(s) || sentryRuleOf(s) != null, (s) => (isNone(s) ? 'none' : sentryRuleOf(s))),
  'promotion-slice': matching('a whole number from 5 to 10', (s) => WHOLE.test(s) && Number(s) >= 5 && Number(s) <= 10, Number),
  number: matching('a number', (s) => NUMBER.test(s), Number),
  'number-or-off': matching('a number or `off`', (s) => NUMBER.test(s) || /^off$/i.test(s), (s) => (/^off$/i.test(s) ? 'off' : Number(s))),
  gb: matching('a number of GB', (s) => NUMBER.test(s) && Number(s) > 0, Number),
  port: matching('a port number', (s) => WHOLE.test(s) && Number(s) >= 1 && Number(s) <= 65535, Number),
  'subagent-cap': matching('a whole number or `no cap`', (s) => WHOLE.test(s) || /^no cap$/i.test(s), (s) => (WHOLE.test(s) ? Number(s) : 'no cap')),
  concurrency: matching('`<default> / <cap>`', (s) => /^\d+(\s*\/\s*\d+)?$/.test(s), (s) => s.match(/\d+/g).map(Number)),
  times: cell(matching('local HH:MM times', (items) => checkinTimesOf(items).length > 0 && checkinTimesOf(items).every((t) => CHECKIN_TIME.test(t)), checkinTimesOf)),
  'yes-no': oneOf('yes', 'no'),
  'yes-no-unknown': oneOf('yes', 'no', 'unknown'),
  'on-off': oneOf('on', 'off'),
  tracker: oneOf('jira', 'none'),
  'merge-method': oneOf('squash', 'merge', 'rebase'),
  'suite-weight': oneOf('heavy', 'light'),
  'related-large-runs': oneOf('local', 'ci'),
  'full-lint': oneOf('local', 'ci'),
  'status-table': oneOf('full', 'quiet'),
  'queue-priority': oneOf('strict', 'soft', 'off'),
  'placed-order': oneOf('keep', 'move-and-say'),
  'overlap-holds': oneOf('merge', 'start'),
  'lever-time-test': oneOf('current', 'balanced'),
  'done-when': oneOf('merge', 'production'),
  'off-shadow-on': oneOf('off', 'shadow', 'on'),
  'off-dry-on': oneOf('off', 'dry', 'on'),
  'off-report-on': oneOf('off', 'report', 'on'),
  'batches-run-by': oneOf('supervisor', 'session'),
  'batch-priority': oneOf('normal', 'high'),
  'ai-attribution': oneOf('forbidden', 'allowed'),
  'dependabot-merge': oneOf('none', 'patch', 'minor'),
  environment: oneOf('staging', 'production', 'none'),
  regex: matching('a regular expression', (s) => { try { new RegExp(s); return true; } catch { return false; } }),
  command: matching('a command', () => true, parseCommandItem),
  'test-signin': matching('`[<app dir>: ]<email>` or `<app dir>: none`', (s) => testSigninOf(s) != null, testSigninOf),
  'signin-permissions': matching('`[<app dir>: ]<PERMISSION>[, <PERMISSION>…]`', (s) => signinPermissionsOf(s) != null, signinPermissionsOf),
  'preview-db': matching(`\`<step>: <command>\`, the step one of ${PREVIEW_DB_STEPS.join(', ')} and its placeholders only ${PREVIEW_DB_PLACEHOLDERS.map((n) => `{${n}}`).join(', ')}`,
    (s) => previewDbStepOf(s) != null, previewDbStepOf),
  'service-port': matching(SERVICE_PORT_FORM, (s) => servicePort(s) != null, servicePort),
  'field-defaults': matching('`<field> = <value>` or `<field> = from parent`', (s) => fieldDefaultOf(s) != null, fieldDefaultOf),
  'required-fields': matching('`<Type>[, <Type>…]: <field>[, <field>…]`', (s) => !requiredFieldsIn([s], null).malformed.length,
    (s) => ({ types: requiredRule(s)?.types ?? [], fields: requiredFieldsIn([s], null).need })),
  // The whole cell is checked, as `desk-env levers` reads it; the value stays one entry per span.
  lever: cell({ parse(items) { const r = leverRow(items); return r.invalid ? fail(r.invalid) : r.unknown.length ? fail(`unknown lever ${r.unknown.map((n) => `\`${n}\``).join(', ')}: want ${LEVERS.join(', ')}`) : ok(isNone(items) ? ['none'] : items.map((x) => leverRow([x]).on)); } }),
  budget: refusing((s) => parseBudget(s, 'the budget')),
  'worker-models': refusing(parseWorkerModels),
  'worker-effort': cell(refusing(parseWorkerEffort)),
  'worker-location': refusing(parseWorkerLocation),
  'cloud-env': refusing(parseCloudEnv),
  'codex-review': cell(refusing(parseCodexReview)),
  'codex-risky-paths': cell(refusing(parseCodexRiskyPaths)),
  'opencode-go': cell(refusing(parseOpencodeGo)),
  'vercel-token-pass': cell(refusing((items) => parseOpencodeGo(items, VERCEL_TOKEN_PASS.kind))),
  'spawn-gate': matching('a spawn gate', () => true, spawnGateOf),
  'file-budget': cell({ parse(items) { const r = fileBudget(items); return r.bad ? fail(r.bad) : ok(r); } }, false),
  'git-author': cell({ parse(items) { const a = gitAuthorOf(items); return a === undefined ? fail(`"${items.join(' | ')}" is not \`Name <email>\` or \`Name\` / \`email\``, true) : ok(a); } }),
  'review-account': { parse(item) { const a = reviewAccountOf(item); return a === undefined ? fail(`"${item}" is not \`<login>: <gh config directory>\` or \`none\``, true) : ok(a); } },
  'flaky-check': itemsOf(parseFlaky, 'flaky', '`<check>: <glob> [<glob>…]` or `<check>: <file> > <test>`'),
  'state-check': itemsOf(parseStateChecks, 'checks', `\`<check>\`, \`<check>: ${STATE_KINDS.join('|')}\` or \`<check>: external <login>\``),
  'operator-check': itemsOf(parseOperatorChecks, 'checks', '`<check>: <what fixes it>`'),
  'fix-check': itemsOf(parseFixChecks, 'checks', `\`<check>: ${FIX_KINDS.join('|')}\`, each check once`),
  'live-read': itemsOf(parseLiveReads, 'reads', `${LIVE_READ_FORMS}, a name of letters, digits, . _ and -`),
  'host-action': itemsOf((items) => parseHostActions(items), 'ids', 'the id of a host action handler desk ships'),
  'tz-command': matching(`${TZ_ITEM_FORM}, e.g. \`America/New_York: pnpm jest\``, (s) => parseTzItem(s) != null, parseTzItem),
  'gate-suite': matching('`<suite> = [<dir>: ]<command>`, the suite of lowercase letters, digits and -', (s) => parseGateItem(s) != null, parseGateItem),
  // The whole cell, so a check named twice is refused; a refused item is never run (health.mjs).
  'health-fix': cell({ parse(items) { const r = parseHealthFixes(items); return r.errors.length ? fail(r.errors.join('; ')) : ok(isNone(items) ? ['none'] : r.fixes); } }),
  'merge-hold': { parse(item) { const h = parseHolds([item])[0]; return !h ? fail(`"${item}" is not \`<glob>[#<key>]: <why>[; desk checks: <handler id>]\``) : h.refused ? fail(h.refused) : ok(h); } },
  'gate-reviewers': cell({ parse(items) { const r = gateReviewersOf(items); return r.bad.length ? fail(`"${items.join(' | ')}" is not one GitHub login per span, \`any\` or \`none\``, true) : ok(r.logins); } }),
});

// Whether a row's reader is configValues, the list reader, which refuses `none` beside other items: a
// list row, a cell type's, and a value row marked listRead.
export const readsAsList = (entry) => entry.kind === 'list' || !!entry.listRead || !!TYPES[entry.type]?.cell;
// A §3 row whose value form is its own cell parser (opencode-go's model spans), not yes/ask/no: its
// value is every span as that parser reads them, and it is written and checked by that parser alone.
export const ownCellPerm = (entry) => entry?.kind === 'perm' && readsAsList(entry);

// A row's items checked by its entry's type: -> { value, errors: [{ item, error, fatal }] }, value null
// unless errors is empty; never throws. A cell type parses every item together, as its reader reads
// them, and its error names no item (null). Otherwise a value row parses its first item, as configValue
// reads it, and a list row parses each item, every one that does not fit named. `none` stands alone
// where the reader is the list reader (a lone `none` is the row's value), so `none` beside another item
// is fatal there, as configValues refuses it.
export function checkRow(entry, items) {
  const all = [].concat(items ?? []).map((x) => String(x).trim());
  const type = TYPES[entry.type];
  const one = (r, item) => (r.error ? { value: null, errors: [{ item, error: r.error, fatal: r.fatal }] } : { value: r.value, errors: [] });
  if (readsAsList(entry) && mixesNone(all)) return one(fail(`\`none\` must stand alone, not beside other items (${all.join(' | ')})`, type.noneFatal !== false), null);
  if (type.cell) return one(type.parse(all), null);
  if (entry.kind !== 'list' && entry.kind !== 'table') return one(type.parse(all[0] ?? ''), all[0] ?? '');
  if (isNone(all)) return { value: ['none'], errors: [] };
  const read = all.map((item) => [item, type.parse(item)]);
  const errors = read.filter(([, r]) => r.error).map(([item, r]) => ({ item, error: r.error, fatal: r.fatal }));
  return errors.length ? { value: null, errors } : { value: read.map(([, r]) => r.value), errors };
}

// checkRow's first error, as one reader that stops at it sees the row: -> { value } or { error, fatal }.
export function parseRow(entry, items) {
  const { value, errors } = checkRow(entry, items);
  return errors.length ? fail(errors[0].error, errors[0].fatal) : ok(value);
}

// ---- the rows ----------------------------------------------------------------------------------
const v = (id, section, label, type, example, extra) => ({ id, section, label, kind: 'value', type, example, ...extra });
const l = (id, section, label, type, example, extra) => ({ id, section, label, kind: 'list', type, example, ...extra });
const p = (key, extra) => ({ id: key, section: '3', label: key, kind: 'perm', type: 'perm', example: 'yes', ...extra });
const unread = { unread: true };
// A value row a reader takes through configValues, the list reader, as well as its first item: that
// reader refuses `none` beside other items, so checkRow does too (readsAsList).
const listRead = { listRead: true };
const dflt = (value, extra) => ({ default: value, ...extra });
const leftOut = { whenMissing: { leave: true } };
// A repo row of the behaviour registry: its default is the registry's.
const behaviour = (id) => {
  const b = behaviourOf(id);
  if (b?.where !== 'repo') throw new Error(`config-schema: \`${id}\` is not a repo row of behaviours.mjs`);
  return dflt(b.default, { behaviour: true });
};
const never = { example: 'never' };
const stop = { example: 'stop' };
// A row another row settles: each rule of `forced` names the settling row's id, when it settles (`none`,
// or { clause: <regex> } that one clause of its items matches whole, case-blind), the value it forces
// and why. drift names a set row that contradicts it, and `desk-env forced` lists the values setup
// writes unasked. forcedRows reads them; the first rule that settles a row is the one it names.
const settledBy = (row, when, value, reason) => Object.freeze({ row, when, value, reason });
const forces = (...rules) => ({ forced: Object.freeze(rules) });
// One clause of §4 Repo merge settings saying auto-merge is off: `auto-merge off`, `auto-merge allowed:
// no`, `allow_auto_merge: false`, `no auto-merge`. Anchored, so another setting's `off` never counts.
const AUTO_MERGE = '(?:allow[-_ ]?)?auto[-_ ]?merge(?:[-_ ](?:allowed|enabled))?';
const AUTO_MERGE_OFF = `^(?:${AUTO_MERGE}\\s*(?:[:=]|is)?\\s*(?:off|no|false|disabled|not allowed)|no ${AUTO_MERGE})$`;
const STAGING_NONE = (reason) => settledBy('staging', 'none', 'no', reason);
const LOCAL_DB_NONE = settledBy('local-db', 'none', 'no', 'there is no local database to act on');
const noTracker = forces(settledBy('tracker', 'none', 'no', 'there is no Jira to act on'));
const noLocalDb = forces(LOCAL_DB_NONE);
const noServices = forces(settledBy('local-services', 'none', 'no', 'there are no local services to act on'));
const noSentry = forces(settledBy('sentry-org', 'none', 'no', 'there is no Sentry to read'));

export const ROWS = Object.freeze([
  // §0 This repo
  v('gh-repo', '0', 'GitHub repo', 'text', 'acme/widgets'),
  v('slug', '0', 'Slug', 'text', 'acme__widgets', unread),
  v('default-branch', '0', 'Default branch', 'text', 'main',
    // Unset, /desk-clearance asks GitHub for it and a pass syncs no batch base.
    dflt('main', leftOut)),
  v('repo-description', '0', 'One-line description', 'text', 'A voice assistant for clinics'),
  l('other-names', '0', 'Other names', 'text', ['widgets-portal']),
  // §1 Who you are in this repo
  v('name', '1', 'Name', 'text', 'Pat Example'),
  v('short-name', '1', 'Short form colleagues use', 'text', 'Pat', unread),
  v('github-handle', '1', 'GitHub handle', 'text', 'pat-example'),
  v('jira-email', '1', 'Jira email', 'text', 'pat@example.com'),
  v('jira-display-name', '1', 'Jira display name', 'text', 'Pat Example'),
  v('jira-account-id', '1', 'Jira account id', 'text', '712020:0d2c1a9e'),
  v('git-author', '1', 'Git author name / email', 'git-author', 'Pat Example <pat@example.com>'),
  v('pronouns', '1', 'Pronouns (optional)', 'text', 'they/them', unread),
  // §2 Paths on your machine
  v('repo-root', '2', 'Primary repo root', 'text', '~/widgets'),
  v('worktrees-dir', '2', 'Worktrees directory', 'text', '~/widgets-worktrees'),
  v('handoff-dir', '2', 'Handoff directory', 'text', '~/desk-handoff/'),
  v('backups-dir', '2', 'Backups directory', 'text', '~/desk-backups/<slug>/'),
  v('design-dir', '2', 'Design canvases directory', 'text', 'docs/design/'),
  v('wsl', '2', 'Running on WSL?', 'yes-no', 'no'),
  v('browser-profile', '2', 'Signed-in browser profile', 'text', '~/.cache/ms-playwright-mcp/desk-profile', dflt('~/.cache/ms-playwright-mcp/desk-profile')),
  v('handoff-pct', '2', 'Handoff at context %', 'whole', '45', dflt('45')),
  v('handoff-pct-1m', '2', 'Handoff at context % on a 1M window', 'whole', '45'),
  l('autopilot-state', '2', 'Autopilot state', 'text', ['~/.desk-autopilot/<slug>/', '~/.claude/desk/'], unread),
  // §3 Permissions: Reading
  p('read-own-work'), p('read-local-git'), p('read-others'), p('read-slack-public'), p('read-figma'),
  p('read-vercel'), p('read-confluence'), p('read-transcripts'), p('read-calendar'), p('read-slack-own'), p('ask-peer-sessions'),
  p('sentry-read', noSentry),
  // §3 Jira
  p('jira-assign-self', noTracker), p('jira-comment', noTracker), p('jira-create', noTracker), p('jira-edit', noTracker),
  p('jira-transition', noTracker), p('jira-close-own-merged', noTracker), p('jira-close', noTracker), p('jira-route', noTracker),
  p('jira-others', noTracker),
  // §3 Git and pull requests
  p('git-commit'), p('git-push'), p('git-force-with-lease'), p('pr-open'), p('pr-edit'), p('pr-images'),
  p('pr-self-review-comment'), p('pr-review-others'), p('pr-reply'), p('pr-request-review'), p('pr-ready'),
  p('pr-auto-merge', forces(settledBy('repo-merge-settings', { clause: AUTO_MERGE_OFF }, 'no', 'gh pr merge --auto cannot arm where the repo has auto-merge off'))),
  // Unset holds a PR with open review feedback, which `no` merges.
  p('pr-merge-green'), p('merge-feedback-first', leftOut), p('pr-update-branch'), p('pr-close-superseded'),
  p('pr-conflict-unreviewed'), p('pr-conflict-reviewed'), p('ci-rerun'), p('codex-review'),
  p('opencode-go', { type: 'opencode-go', example: 'kimi-k3.1-pro eu zero-retention' }),
  p('vercel-token-pass', { type: 'vercel-token-pass', example: 'zai/glm-5.3 us zero-retention' }),
  p('ci-protection', leftOut), // unset is `ask`
  p('gh-close-linked-issue'), p('gh-issue-close'), p('gh-issue-create'), p('gh-issue-comment'), p('gh-issue-edit'),
  // §3 Autopilot
  p('autopilot-workers'), p('autopilot-worker-mode', { type: 'text', example: 'dontAsk' }), p('autopilot-merge'), p('merge-hold-routine'),
  // Unset, batch-base-push and machine-reboot are `ask`, and accept-review-gaps settles the gaps needing nothing only the person has.
  p('batch-base-push', leftOut), p('autopilot-judgement'), p('accept-review-gaps', leftOut), p('autopilot-reclaim'),
  p('machine-reboot', leftOut), p('desk-file-findings'),
  p('worker-dependency-install'), p('worker-screenshots'), p('worker-local-services', noServices), p('worker-web-read'),
  p('worker-workflow-dispatch'), p('worker-preview-db'), p('investigator-run', noSentry),
  // §3 Standing answers (standing.mjs): unset, each class reads the rows above it read before.
  p('standing-merge', { type: 'perm-tap', example: 'tap' }), p('standing-undraft'), p('standing-base-push', { type: 'perm-tap', example: 'tap' }),
  p('standing-ci-rerun'), p('standing-upload'),
  p('standing-prod-deploy', { type: 'perm-prod', example: 'ask' }), p('standing-prod-migration', { type: 'perm-prod', example: 'ask' }),
  // §3 Local and shared state
  p('db-per-ticket', noLocalDb), p('db-clone-staging', forces(LOCAL_DB_NONE, STAGING_NONE('there is no staging to clone'))),
  p('staging-write', forces(STAGING_NONE('there is no staging to write to'))),
  p('local-reindex', noServices), p('tests-shared-db', noLocalDb),
  p('worktree-remove'), p('branch-delete', { type: 'perm-merged', example: 'merged' }), p('server-stop'), p('skills-edit'), p('vercel-env'), p('slack-draft'),
  // §3 Not configurable
  p('slack-send', never), p('merge-bypass', never), p('others-prs', never), p('product-calls', stop), p('legal-content', stop),
  // §3b Cost and autonomy
  v('subagents-without-asking', '3b', 'Subagents that may run without asking', 'subagent-cap', 'no cap'),
  v('dev-port', '3b', 'Preferred dev-server port', 'port', '3000', dflt('3000')),
  v('concurrency', '3b', 'Autopilot worker concurrency', 'concurrency', '2 / 3', dflt('2 / 3', { machine: 'autopilot-concurrency' })),
  v('memory-ceiling', '3b', 'Memory ceiling for parallel work (GB)', 'gb', '16', { machine: 'memory-ceiling-gb' }),
  v('worker-memory', '3b', 'Worker memory weight (GB)', 'whole-or-none', '2', dflt('none')),
  v('spawn-gate', '3b', 'Spawn gate (available memory)', 'spawn-gate', 'start work > 8 GiB · hold 4–8 · drop to 1 below 4', dflt('start work > 8 GiB · hold 4–8 · drop to 1 below 4')),
  v('harm-swap-growth', '3b', 'Swap growth that holds spawns (GB)', 'gb', '2', dflt('2')),
  v('harm-tmpfs', '3b', 'tmpfs /tmp size that holds spawns (GB)', 'gb', '2', dflt('2')),
  v('harm-vmmem', '3b', 'WSL VM share of its grant that holds spawns (%)', 'whole', '90', dflt('90')),
  v('file-budget', '3b', 'Per-file collision budget', 'file-budget', '3 over 1000 lines, else 2; serial: none', dflt('3 over 1000 lines, else 2; serial: none')),
  v('overlap-holds', '3b', 'Overlap holds', 'overlap-holds', 'merge', dflt('merge')),
  v('epic-sibling-sync', '3b', 'Epic sibling sync', 'yes-no', 'no', dflt('no')),
  v('test-cap', '3b', 'Test worker cap under the test lock', 'whole', '4', { machine: 'test-cap' }),
  v('light-lock-slots', '3b', 'Light lock slots', 'whole', '2', dflt('1', { machine: 'light-lock-slots' })),
  v('worker-budget', '3b', 'Autopilot per-worker budget (USD)', 'budget', '25', dflt('25')),
  v('batch-budget', '3b', 'Autopilot batch budget (USD)', 'budget', 'none', dflt('none')),
  v('worker-models', '3b', 'Worker models', 'worker-models', 'standard=sonnet high=opus', dflt('default')),
  v('worker-effort', '3b', 'Worker effort', 'worker-effort', '0=medium 4b=high task=low', dflt('none')),
  v('worker-location', '3b', 'Worker location', 'worker-location', 'local', dflt('local')),
  v('cloud-sessions', '3b', 'Cloud sessions at once', 'whole', '4', dflt('4')),
  v('pushed-cloud', '3b', 'Cloud for pushed handoffs and fix tries', 'on-off', 'off', behaviour('pushed-cloud')),
  v('cloud-env', '3b', 'Cloud environment', 'cloud-env', 'widgets (env_01Widgets): db browser services:redis', dflt('none')),
  v('cloud-auto-mode', '3b', 'Cloud sessions start in Auto', 'on-off', 'on', behaviour('cloud-auto-mode')),
  v('cloud-design-fetch', '3b', 'Cloud sessions fetch design refs', 'yes-no-unknown', 'unknown', dflt('unknown')),
  v('cloud-idle-nudge', '3b', 'Nudge an idle cloud session after (minutes)', 'whole', '20', dflt('20')),
  v('batches-run-by', '3b', 'Batches run by', 'batches-run-by', 'supervisor',
    // Unset it is `supervisor` where one can run on this computer (run-by.mjs runByValue).
    dflt('session', leftOut)),
  v('borrow-idle', '3b', 'Borrow idle workers', 'on-off', 'off', behaviour('borrow-idle')),
  v('batch-priority', '3b', 'Batch priority', 'batch-priority', 'normal', dflt('normal')),
  v('handoff-requeue', '3b', 'Requeue an unstarted handoff', 'on-off', 'on', behaviour('handoff-requeue')),
  v('park-after', '3b', 'Park an unanswered question after (minutes)', 'whole', '15'),
  v('resume-killed', '3b', 'Resume a killed worker (times)', 'whole', '2', dflt('2')),
  v('outage-reruns-max', '3b', 'Outage re-runs per run', 'whole', '3', dflt('3')),
  v('disk-floor', '3b', 'Free disk floor (GB)', 'whole-or-none', '20', dflt('20')),
  v('promotion-slice', '3b', 'Promotion slice size (children)', 'promotion-slice', '8', dflt('8')),
  v('claim-release', '3b', 'Release idle claims after (hours)', 'number', '12', dflt('12')),
  v('plan-first-wait', '3b', 'Plan-first wait before needs-you (hours)', 'number', '4', dflt('4')),
  v('colleague-reminder', '3b', 'Remind a colleague after (working days)', 'whole-or-none', '3', dflt('none')),
  v('file-claim-release-hours', '3b', "Release a parked ticket's file claims after (hours)", 'number', '12', dflt('12')),
  v('clears-when-max-hours', '3b', 'Show a park a pass checks after (hours)', 'number', '24', dflt('24')),
  v('usage-pacing', '3b', 'Usage pacing headroom (points)', 'number-or-off', '5', dflt('5')),
  v('subscription', '3b', 'Subscription', 'text', 'default',
    // Unset it is the repo's pin in the subscriptions file, where that lists the repo.
    dflt('default', leftOut)),
  v('maintenance-window', '3b', 'Maintenance window', 'text', 'Mon 06:30 UTC', dflt('none')),
  v('maintenance-drain', '3b', 'Maintenance drain limit (minutes)', 'whole', '60', dflt('60')),
  v('stage-reports', '3b', 'Report every stage transition on long runs', 'yes-no', 'yes', unread),
  v('status-table', '3b', 'Orchestrator status table', 'status-table', 'full', dflt('full')),
  v('push-notify', '3b', 'Push notification when a batch needs you', 'yes-no', 'yes', dflt('yes')),
  v('checkin-times', '3b', 'Check-in times', 'times', '08:00, 17:00', dflt('08:00, 17:00')),
  l('levers', '3b', 'Phase 0 levers', 'lever', ['codex', 'effort'], dflt(['none'])),
  v('lever-time-test', '3b', 'Lever time test', 'lever-time-test', 'balanced', dflt('current')),
  v('codex-models', '3b', 'Codex review', 'codex-review', 'finder=default:medium refuter=default:low timeout=600', dflt('none')),
  l('codex-risky-paths', '3b', 'Codex risky paths', 'codex-risky-paths', ['src/billing/**', 'prisma/migrations/'], dflt(['none'])),
  v('intake-query', '3b', 'Intake query', 'text', 'project = ABC AND labels = autopilot AND statusCategory = "To Do"', dflt('none')),
  v('expedite-label', '3b', 'Expedite label', 'text', 'expedite', dflt('none')),
  v('sentry-anomaly-rule', '3b', 'Sentry anomaly rule', 'sentry-rule', 'is:unresolved level:error; events >= 20; users >= 3', dflt('none')),
  v('investigations-per-day', '3b', 'Investigations per day', 'whole', '3', dflt('0')),
  l('investigator-labels', '3b', 'Investigator labels', 'text', ['sentry'], dflt(['none'])),
  v('triage-concurrency', '3b', 'Triage concurrency', 'whole', '1', dflt('1')),
  v('slot-candidates', '3b', 'Propose candidates for a free slot', 'on-off', 'off', behaviour('slot-candidates')),
  v('admit-candidates', '3b', 'Admit candidates for a free slot', 'on-off', 'off', behaviour('admit-candidates')),
  v('queue-priority', '3b', 'Queue order: priority', 'queue-priority', 'soft', dflt('off')),
  v('priority-hold-max-h', '3b', 'Queue order: priority hold limit (hours)', 'number', '2', dflt('2')),
  v('sweep-files', '3b', 'Sweep: files in scope', 'whole', '25', dflt('25')),
  v('sweep-wait-max-h', '3b', 'Sweep: wait limit (hours)', 'number', '6', dflt('6')),
  l('checkout-worklogs', '3b', 'Check-out work logs', 'text', ['~/notes/worklog.md', '~/notes/daily/*.md'], dflt(['none'])),
  v('checkout-still-running', '3b', 'Check-out: still running (minutes)', 'whole', '15', dflt('15')),
  v('checkout-section-share', '3b', 'Check-out section share (%)', 'whole', '30', dflt('30')),
  v('placed-order', '3b', 'Queue order: placed tickets', 'placed-order', 'keep', dflt('keep')),
  v('move-threshold', '3b', 'Queue order: move threshold', 'whole', '30', dflt('30')),
  v('revert-first', '3b', 'Revert first on a red post-merge lane', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('stall-sentinel', '3b', 'Stall sentinel', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('stall-hours', '3b', 'Stall hours', 'number', '3', dflt('3')),
  v('triage-rules-first', '3b', 'Triage rules first', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('stall-restart', '3b', 'Restart a hung worker', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('progress-run-aware', '3b', 'Progress clock pauses for test runs', 'off-shadow-on', 'shadow', dflt('off')),
  v('independent-activity', '3b', 'Independent activity during a hold', 'off-shadow-on', 'shadow', dflt('off')),
  v('auto-reconcile', '3b', 'Reconcile typed waits', 'off-shadow-on', 'shadow', dflt('off')),
  v('reconcile-done-merged', '3b', 'Reconcile: Done and merged', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-person-step', '3b', 'Reconcile: your finished steps', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-landed-hold', '3b', 'Reconcile: landed blockers', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-typed-clears', '3b', 'Reconcile: prose waits on one ticket', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-retry', '3b', 'Reconcile: retry failed tickets', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-keyed-waits', '3b', 'Reconcile: waits on landed work', 'off-shadow-on', 'on', dflt('on')),
  v('reconcile-put-off-cleared', '3b', 'Reconcile: cleared put-offs', 'off-shadow-on', 'on', dflt('on')),
  v('decider-judgement-only', '3b', 'Decider: judgement items only', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('settle-release-landed', '3b', 'Settle: release landed holds', 'off-shadow-on', 'shadow', dflt('off')),
  v('settle-close-superseded', '3b', 'Settle: close superseded PRs', 'off-shadow-on', 'shadow', dflt('off')),
  v('settle-drop-worktree', '3b', 'Settle: remove finished worktrees', 'off-shadow-on', 'shadow', dflt('off')),
  v('auto-unblock', '3b', 'Auto-unblock', 'off-shadow-on', 'shadow', dflt('off')),
  v('unblock-base-move', '3b', "Unblock: move to the blocker's base", 'off-shadow-on', 'on', dflt('on')),
  v('unblock-dependabot', '3b', 'Unblock: untended Dependabot PRs', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('unblock-pass', '3b', 'Unblock pass', 'off-report-on', 'report',
    // Unset it still pushes the one item that frees the most, which `off` stops (unblock-pass.mjs push).
    dflt('off', { whenMissing: { value: 'report', why: 'it keeps the message that nothing is running, which off would stop, and adds would-do lines to supervisor.log saying what desk would do about each thing holding tickets, doing none of it' } })),
  v('unblock-idle-passes', '3b', 'Unblock pass: idle passes', 'whole', '2', dflt('2')),
  v('unblock-held-tickets', '3b', 'Unblock pass: tickets held', 'whole', '3', dflt('3')),
  v('unblock-held-hours', '3b', 'Unblock pass: hours held', 'number', '4', dflt('4')),
  v('unblock-daily-tries', '3b', 'Unblock pass: tries a day', 'whole', '4', dflt('0')),
  v('settle-link-mirror', '3b', 'Settle: mirror Blocked by lines', 'off-shadow-on', 'shadow', dflt('off')),
  v('settle-base-format', '3b', 'Settle: format and codegen on a red base', 'off-shadow-on', 'shadow', dflt('off')),
  v('wait-graph-dead-roots', '3b', 'Wait graph: dead roots', 'off-shadow-on', 'shadow', dflt('off')),
  v('settle-sweep-redo', '3b', 'Settle: rebuild conflicting sweeps', 'off-shadow-on', 'shadow', dflt('off')),
  v('review-round-change', '3b', 'Review tries: only on a change', 'off-report-on', 'report', dflt('report')),
  v('fix-repeat-stop', '3b', 'Stop a repeated fix try', 'off-report-on', 'report', dflt('report')),
  v('gap-places', '3b', 'Review: gap place lists', 'on-off', 'on', behaviour('gap-places')),
  v('fix-shared-cause', '3b', 'Shared cause in a second repair', 'on-off', 'on', behaviour('fix-shared-cause')),
  v('second-rerun-skip', '3b', 'Skip a second rerun that would repeat', 'off-report-on', 'report', dflt('report')),
  v('fix-try-wake', '3b', 'Fix try: wake its batch', 'on-off', 'on', behaviour('fix-try-wake')),
  v('route-hold', '3b', 'Hold a refused route', 'off-report-on', 'on', dflt('on')),
  v('settle-adopt-pr', '3b', 'Settle: adopt the containing PR', 'off-shadow-on', 'shadow', dflt('off')),
  v('apply-recorded-answers', '3b', 'Apply recorded answers', 'off-shadow-on', 'shadow', dflt('off')),
  v('promotion-owner', '3b', 'Promotion owner', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('promotion-lag-cap', '3b', 'Promotion lag cap (hours)', 'number', '24', dflt('24')),
  v('promotion-merge', '3b', 'Promotion merge', 'yes-no', 'no', dflt('no')),
  v('ask-gate', '3b', 'Ask gate', 'off-shadow-on', 'shadow', dflt('shadow')),
  v('feature-main-first', '3b', 'Feature main first', 'off-shadow-on', 'shadow', dflt('off')),
  v('gate-advance', '3b', 'Phase gate advance', 'off-dry-on', 'on', dflt('on')),
  v('shadow-review', '3b', 'Shadow review of cloud PRs', 'on-off', 'on', behaviour('shadow-review')),
  v('shadow-hold-limit', '3b', 'Shadow review hold limit', 'number', '30', dflt('30')),
  v('conflict-carry', '3b', 'Carry P2s after a conflict', 'on-off', 'on', behaviour('conflict-carry')),
  // §4 Tracker
  v('tracker', '4', 'Tracker', 'tracker', 'jira'),
  v('jira-site', '4', 'Jira site', 'text', 'yourteam.atlassian.net'),
  v('jira-cloudid', '4', 'Jira cloudId', 'text', '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'),
  l('jira-project', '4', 'Jira project', 'text', ['KAN']),
  v('ticket-pattern', '4', 'Ticket key pattern', 'regex', 'KAN-[0-9]+'),
  l('work-id-patterns', '4', 'Other work id patterns', 'regex', ['P[0-9]+-M[0-9]+(-FIX)?-[0-9]+', 'BUG-[0-9]+(-[0-9]+)*']),
  v('jira-workflow', '4', 'Workflow', 'text', 'To Do → In Progress → In Review → Done', unread),
  v('in-progress-state', '4', 'In-progress state', 'text', 'In Progress'),
  v('review-state', '4', 'Review state', 'text', 'In Review'),
  v('done-state', '4', 'Done state', 'text', 'Done'),
  v('done-when', '4', 'Done when', 'done-when', 'production', dflt('merge')),
  l('jira-priority', '4', 'Priority', 'text', ['customfield_10300', 'P0', 'P1', 'P2']),
  l('jira-other-fields', '4', 'Other fields', 'text', ['customfield_10210']),
  l('jira-required-fields', '4', 'Required fields', 'required-fields', ['Epic, Story, Task, Bug: customfield_10208, customfield_10207']),
  l('jira-field-defaults', '4', 'Field defaults', 'field-defaults', ['customfield_10209 = Tech Debt', 'customfield_10211 = from parent']),
  v('jira-size-field', '4', 'Size field', 'text', 'customfield_10208'),
  v('jira-domain-field', '4', 'Domain field', 'text', 'customfield_10212', dflt('none')),
  l('jira-priority-user-only', '4', 'Priorities only you set', 'text', ['P0', 'P1']),
  l('labels', '4', 'Labels', 'text', ['any']),
  v('ticketless-label', '4', 'Ticketless PR label', 'text', 'no-jira', dflt('none')),
  l('person-step-labels', '4', 'Person-step labels', 'text', ['ben-step', 'operator-task'], dflt(['none'])),
  l('proposal-labels', '4', 'Priority proposal labels', 'regex', ['lp-proposed-(p[0-9])'], dflt(['none'])),
  l('person-input-labels', '4', 'Person-input labels', 'text', ['ben-input'], dflt(['none'])),
  l('refactor-labels', '4', 'Refactor labels', 'text', ['refactor'], dflt(['refactor'])),
  v('desk-jira-setup', '4', 'desk-jira set up?', 'yes-no', 'yes', unread),
  // §4 GitHub and CI
  v('branch-protection', '4', 'Branch protection', 'text', '1 approval; CHANGES_REQUESTED blocks; up to date required'),
  l('required-checks', '4', 'Required checks', 'text', ['Lint', 'Unit tests']),
  l('advisory-checks', '4', 'Advisory checks', 'text', ['Lighthouse']),
  l('merge-extra-checks', '4', 'Merge extra checks', 'text', ['Playwright e2e'], dflt(['none'])),
  l('base-checks', '4', 'Base checks', 'text', ['base tests / tests'], dflt(['none'])),
  l('flaky-checks', '4', 'Known flaky checks', 'flaky-check', ['Run e2e tests: e2e/** playwright.config.ts']),
  l('state-checks', '4', 'State checks', 'state-check', ['🔐 Review gate: approval', '🏁 CI gate']),
  l('operator-checks', '4', "Checks workers can't fix", 'operator-check', ['Flows image missing: build it: ensure-flows-image.sh']),
  l('check-builds', '4', 'Check builds', 'operator-check', ['Flows image: ./scripts/ensure-flows-image.sh']),
  l('fix-checks', '4', 'Checks a format or codegen run fixes', 'fix-check', ['Format: format', 'Codegen drift: codegen'], dflt(['none'])),
  l('live-reads', '4', 'Live reads', 'live-read', ['gateway-models: ./scripts/fetch-gateway-models.sh staging']),
  l('host-actions', '4', 'Host actions', 'host-action', ['none'], dflt(['none'])),
  l('smoke-tier', '4', 'Smoke tier', 'text', ['anthropic/claude-haiku-5-5'], dflt(['none'])),
  l('pre-merge-steps', '4', 'Pre-merge steps', 'operator-check', ["Check portal schema mirror: apply the PR's migrations to staging first"]),
  l('evidence-workflow', '4', 'Evidence workflow', 'text', ['pr-evidence.yml']),
  l('worker-workflows', '4', 'Worker workflows', 'text', ['e2e-manual.yml -f environment=staging -f suite=all']),
  l('worker-read-repos', '4', 'Worker read-only repos', 'text', ['acme/web'], dflt(['none'])),
  l('worker-measure-cmds', '4', 'Worker measuring commands', 'command', ['python3 scripts/measure_exclusions.py', 'tools: python3 measure.py'], dflt(['none'])),
  l('merge-holds', '4', 'Merge holds', 'merge-hold', ['backend/**: build and push Lambda images first (./scripts/build-lambda-images-local.sh)']),
  l('incidental-paths', '4', 'Incidental paths', 'text', ['pnpm-lock.yaml', 'docs/**']),
  l('append-only-paths', '4', 'Append-only paths', 'text', ['messages/*.json'], dflt(['none'])),
  l('stale-check-paths', '4', 'Stale-check paths', 'text', ['pnpm-lock.yaml', 'prisma/schema.prisma']),
  v('recheck-base', '4', 'Re-check on a newer base', 'text', 'node tests/scope_sections.mjs --json', dflt('any')),
  v('merge-method', '4', 'Merge method', 'merge-method', 'squash'),
  v('repo-merge-settings', '4', 'Repo merge settings', 'text', 'auto-merge allowed; delete_branch_on_merge on'),
  v('gh-token-scopes', '4', 'gh token scopes', 'text', 'repo, workflow', unread),
  v('codex-answers', '4', 'Codex answers a real call?', 'text', 'yes', unread),
  v('local-review', '4', 'Local review command', 'text', '/desk-review', listRead),
  v('clean-verdict', '4', 'Clean review verdict', 'text', 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'),
  v('review-account', '4', 'Review account', 'review-account', 'agent-pullbot: ~/.config/gh-agent-pullbot', dflt('none')),
  l('gate-reviewers', '4', 'Gate reviewers', 'gate-reviewers', ['agent-pullbot'], dflt(['any'])),
  v('review-bar', '4', 'Review bar', 'text', 'default'),
  l('review-experts', '4', 'Review domain experts', 'text', ['apps/api/pricing/**: energy-trader']),
  l('agents-sync', '4', 'Project subagents sync', 'command', ['pnpm agents:sync']),
  v('aws-watch-home', '4', 'AWS fallback watch home', 'text', 'acme/ops', dflt('bigbenjoman/desk-skills')),
  // §4 Toolchain
  v('package-manager', '4', 'Package manager', 'text', 'pnpm', listRead),
  v('command-prefix', '4', 'Command prefix', 'text', 'mise exec --'),
  l('install-cmd', '4', 'Install', 'command', ['pnpm install --frozen-lockfile']),
  l('dev-cmd', '4', 'Dev server', 'command', ['pnpm --filter frontend dev', 'portal: pnpm dev']),
  l('typecheck-cmd', '4', 'Typecheck', 'command', ['pnpm typecheck']),
  l('lint-cmd', '4', 'Lint', 'command', ['pnpm lint']),
  l('related-lint-cmd', '4', 'Related lint', 'command', ['apps/web: pnpm exec eslint --max-warnings=0']),
  v('full-lint', '4', 'Full lint before push', 'full-lint', 'ci', dflt('local')),
  v('baseline-checks', '4', 'Baseline checks', 'on-off', 'on', behaviour('baseline-checks')),
  l('test-cmd', '4', 'Unit tests', 'command', ['pnpm turbo run test', 'apps/api: uv run pytest']),
  l('related-test-cmd', '4', 'Related tests', 'command', ['pnpm vitest related --run --passWithNoTests', 'apps/api: uv run pytest --testmon']),
  v('suite-weight', '4', 'Suite weight', 'suite-weight', 'light',
    // Unset it is the repo's committed DESK_SUITE_WEIGHT, where its settings have one.
    dflt('heavy', leftOut)),
  v('test-run-deadline', '4', 'Test run deadline (minutes)', 'whole', '90', dflt('45')),
  v('related-large-runs', '4', 'Large related runs', 'related-large-runs', 'ci', dflt('local')),
  l('e2e-cmd', '4', 'E2E tests', 'command', ['pnpm e2e']),
  l('storybook-cmd', '4', 'Storybook', 'command', ['apps/web: pnpm build-storybook']),
  l('integration-cmd', '4', 'Integration tests', 'command', ['pnpm test:integration']),
  l('tz-test-cmd', '4', 'Timezone tests', 'tz-command', ['UTC: pnpm jest', 'America/New_York: apps/web: pnpm jest']),
  l('acceptance-specs', '4', 'Acceptance specs', 'text', ['tests/acceptance/', 'pnpm vitest run tests/acceptance -t "{ids}"']),
  l('build-cmd', '4', 'Build', 'command', ['pnpm build']),
  l('format-cmd', '4', 'Format', 'command', ['pnpm prettier --write .']),
  l('codegen-cmd', '4', 'Codegen', 'command', ['pnpm prisma generate']),
  l('generated-files', '4', 'Generated files', 'text', ['docs/reference/**', 'src/generated/'], dflt(['none'])),
  l('pre-push-checks', '4', 'Pre-push checks', 'command', ['pnpm prisma generate', 'pnpm lint', 'pnpm typecheck']),
  l('local-gate', '4', 'Local gate attestation', 'gate-suite', ['web = pnpm --filter web test', 'python = apps/api: uv run pytest'], dflt(['none'])),
  l('merged-tree-check-cmd', '4', 'Merged-tree check', 'command', ['apps/api: uv run python scripts/check_alembic_heads.py']),
  l('pr-description-checks', '4', 'PR-description checks', 'command', ['node scripts/check-pr-body.mjs']),
  v('triage-semantic-checker', '4', 'Triage semantic checker', 'command', 'on', dflt('off')),
  l('env-files', '4', 'Env files', 'text', ['frontend/.env.local', 'portal/.env.local']),
  l('env-placeholders', '4', 'Env placeholder prefixes', 'text', ['dummy', 'changeme'], dflt(['dummy', 'placeholder', 'test_'])),
  l('test-signin', '4', 'Test sign-in', 'test-signin', ['dev-user@example.test', 'apps/portal: portal-dev@example.test']),
  l('test-signin-permissions', '4', 'Test sign-in permissions', 'signin-permissions', ['apps/portal/apps/web: HELP_ARTICLES, ADMIN'], dflt(['none'])),
  // §4 Environments and services
  v('local-db', '4', 'Local database', 'text', 'postgres container voicepa-postgres-1'),
  l('db-url-var', '4', 'Database URL variable', 'text', ['DATABASE_URL', 'DATABASE_URL_UNPOOLED']),
  l('db-migrate-cmd', '4', 'Database migrate', 'command', ['pnpm db:migrate']),
  l('seed-cmd', '4', 'Seed', 'command', ['pnpm db:seed']),
  l('preview-db', '4', 'Preview database', 'preview-db', ['create: neonctl branches create --name {db} --parent staging',
    'migrate: pnpm db:migrate:preview {db}', 'override: ./scripts/preview-env.sh set {branch} {db}', 'rebuild: ./scripts/preview-env.sh redeploy {branch}',
    'delete: ./scripts/preview-env.sh unset {branch}', 'delete: neonctl branches delete {db}'], dflt(['none'])),
  l('local-services', '4', 'Local services', 'service-port', ['typesense :8108', 'mailpit :8025']),
  l('health-fixes', '4', 'Health fixes', 'health-fix', ['database: docker start widgets-postgres-1'], dflt(['none'])),
  l('staging', '4', 'Staging', 'text', ['web: https://staging.example.com']),
  v('staging-bypass', '4', 'Staging bypass token location', 'text', '~/.config/desk/repos/<slug>/vercel-staging-bypass'),
  v('production', '4', 'Production', 'text', 'https://example.com, deployed by Vercel from main'),
  l('no-access-envs', '4', 'Environments you cannot reach', 'environment', ['production'], dflt(['none'])),
  v('deploy-workflow', '4', 'Deploy workflow', 'text', 'deploy.yml', dflt('none')),
  v('main-deploys-prod', '4', 'Main deploys production', 'yes-no', 'yes'),
  v('dependabot-merge', '4', 'Dependabot merge', 'dependabot-merge', 'patch', dflt('none')),
  v('promotion-ref', '4', 'Promotion ref', 'text', 'origin/production'),
  v('promotion-cmd', '4', 'Promotion command', 'command', './scripts/promote.sh {sha} {target}'),
  v('promotion-standing-item', '4', 'Promotion: standing item', 'on-off', 'off', behaviour('promotion-standing-item')),
  l('vercel', '4', 'Vercel', 'text', ['acme-team', 'web: prj_0a1b2c3d']),
  l('slack-channels', '4', 'Slack channels', 'text', ['#widgets-dev']),
  v('checkout-destination', '4', 'Check-out destination', 'text', '#standup'),
  v('roadmap-page', '4', 'Roadmap page', 'text', 'https://acme.atlassian.net/wiki/spaces/ENG/pages/65870/Roadmap', dflt('none')),
  // §4 Sentry
  v('sentry-org', '4', 'Sentry org', 'text', 'acme'),
  l('sentry-projects', '4', 'Sentry projects', 'text', ['voicepa-web', 'voicepa-api']),
  v('sentry-environment', '4', 'Sentry environment', 'text', 'production'),
  v('sentry-token-file', '4', 'Sentry token file', 'text', '~/.config/desk/repos/<slug>/sentry-token'),
  // §4 People, by role
  v('code-reviewer', '4', 'Code reviewer', 'text', 'Sam Reviewer (sam-reviewer)'),
  v('infra-owner', '4', 'Infra and security owner', 'text', 'you'),
  v('staging-owner', '4', 'Staging owner', 'text', 'none', dflt('none')),
  v('production-owner', '4', 'Production owner', 'text', 'Sam Ops (sam-ops)', dflt('none')),
  v('product-owner', '4', 'Product owner', 'text', 'you'),
  v('designer', '4', 'Designer', 'text', 'none'),
  v('qa-filers', '4', 'QA filers', 'text', 'none', unread),
  v('ticket-deleters', '4', 'Deletes tickets', 'text', 'you', unread),
  v('former-members', '4', 'No longer on the team', 'text', 'none', unread),
  { id: 'review-asks', section: '4', label: 'What review here consistently asks for', kind: 'table', type: 'text', example: ['Small PRs: one concern per PR'] },
  // §5 Conventions
  v('branch-names', '5', 'Branch names', 'text', '<type>/<TICKET>-short-slug'),
  v('pr-title', '5', 'PR title', 'text', 'type(scope): <TICKET> description'),
  v('ai-attribution', '5', 'AI attribution', 'ai-attribution', 'forbidden'),
  v('pr-body', '5', 'PR body', 'text', 'intro · ### Changes · ### Testing', unread),
  v('pr-lifecycle', '5', 'PR lifecycle', 'text', 'draft → local review until clean → undraft → merge on green', unread),
  v('batches', '5', 'Batches', 'text', 'serial to the merge', unread),
  v('ticket-format', '5', 'Ticket format', 'text', 'default', unread),
  v('ticket-comment', '5', 'Ticket comment', 'text', 'root cause, fix, PR link', unread),
  v('code-comments', '5', 'Code comments', 'text', 'default none; at most one short line', unread),
  v('user-copy', '5', 'User-facing copy you write', 'text', 'copy supplied by design or product ships verbatim', unread),
  l('breakpoints', '5', 'Breakpoints', 'whole', ['390', '768', '1024', '1280', '1440']),
  l('themes', '5', 'Themes', 'text', ['light', 'dark']),
  l('design-system', '5', 'Design system', 'text', ['src/styles/tokens.css', 'tailwind.config.ts', 'DESIGN.md']),
  v('colleague-messages', '5', 'Messages to colleagues', 'text', 'plain, direct, no filler', unread),
  v('decisions-put', '5', 'Decisions put to you', 'text', 'one AskUserQuestion carousel', unread),
  v('vercel-env-vars', '5', 'Vercel env vars', 'text', 'none', unread),
  l('repo-instructions', '5', 'Repo instructions', 'text', ['CLAUDE.md', 'AGENTS.md']),
].map((e) => Object.freeze(e)));

// desk-env's id tables, which it re-exports: the §3 key of each permission id, and the section and row
// of every other id scripts read.
export const PERMISSION_KEYS = Object.freeze(Object.fromEntries(ROWS.filter((e) => e.kind === 'perm').map((e) => [e.id, e.label])));
const idRow = (e) => [e.id, e.kind === 'table' ? { section: e.section, row: e.label, table: true } : { section: e.section, row: e.label }];
export const CONFIG_ROWS = Object.freeze(Object.fromEntries(ROWS.filter((e) => e.kind !== 'perm' && !e.unread).map(idRow)));
// Every non-permission row the schema declares, unread ones included, in the same shape: `get --json`
// reads them all, where plain `get` reads CONFIG_ROWS alone.
export const DECLARED_ROWS = Object.freeze(Object.fromEntries(ROWS.filter((e) => e.kind !== 'perm').map(idRow)));
// The rows another row settles, given read(id): the settling row's items, or null where it is unset.
// -> [{ id, section, label, value, reason, by: { id, section, label, value } }] in schema order, by.value
// the settling row's items joined by spaces. A rule whose settling row is unset settles nothing, and a
// row two rules settle is listed once, by the first.
const CLAUSE_BREAK = /[;,.·]|\band\b/i;
const settles = (when, items) => (when === 'none' ? isNone(items)
  : items.flatMap((item) => item.split(CLAUSE_BREAK)).some((c) => new RegExp(when.clause, 'i').test(c.trim())));
export function forcedRows(read) {
  const out = [];
  for (const e of ROWS) {
    for (const { row, when, value, reason } of e.forced ?? []) {
      const items = read(row);
      if (!items?.length || !settles(when, items)) continue;
      const by = ROWS.find((x) => x.id === row);
      out.push({ id: e.id, section: e.section, label: e.label, value, reason, by: { id: row, section: by.section, label: by.label, value: items.join(' ') } });
      break;
    }
  }
  return out;
}

// The rows that fall back to the machine profile, as id -> profile key.
export const MACHINE_FALLBACK = Object.freeze(Object.fromEntries(ROWS.filter((e) => e.machine).map((e) => [e.id, e.machine])));

// How a label, heading or table header is compared: markdown emphasis and backticks dropped, spacing
// collapsed, case folded. desk-env's config parser normalises with this too.
export const norm = (s) => String(s).replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const where = (section, label) => `${section}\t${norm(label)}`;

// The template's declared rows ([{ section, label }]) and the `###` headings of its tables of the
// person's own rows ([{ section, heading }]) against the schema. -> { missing: the declared rows with
// no entry, extra: the entries naming no declared row or table }, each as { section, label }. Both
// empty means the two agree.
export function coverage({ rows = [], tables = [] }) {
  const byRow = new Set(ROWS.filter((e) => e.kind !== 'table').map((e) => where(e.section, e.label)));
  const haveRows = new Set(rows.map((r) => where(r.section, r.label)));
  const haveTables = new Set(tables.map((t) => where(t.section, t.heading)));
  const missing = rows.filter((r) => !byRow.has(where(r.section, r.label))).map(({ section, label }) => ({ section, label }));
  const extra = ROWS.filter((e) => !(e.kind === 'table' ? haveTables : haveRows).has(where(e.section, e.label)))
    .map(({ section, label }) => ({ section, label }));
  return { missing, extra };
}
