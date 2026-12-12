#!/usr/bin/env node
// Which environment variables hold a key: provider, cloud, chat or payment credentials a worker must
// never be given. Only fixed privileged handlers hold keys; a worker's worktree and test runs hold none.
//
//   env-secrets.mjs strip <src> <dest>     copy a dotenv file without its key lines; prints each name left out
//   env-secrets.mjs names [--keep-runtime|--keep-worker]
//                                          print each variable in this environment that holds a key
//   env-secrets.mjs pathspecs              print a git pathspec for each env file name, at any depth
//
// A variable holds a key when its name says so (*_KEY, *_TOKEN, *_PASS, *_PWD, *_CREDENTIALS, *SECRET*,
// *PASSWORD*, *APIKEY*, the Bedrock AWS credentials, a cloud profile or credentials path (CLOUD_NAME),
// `-` and `.` read as `_`), its value starts with a
// known key prefix (SECRET_VALUE) or holds a private key or service account on any of its lines
// (SECRET_ANYWHERE). A DESK_* name (NOT_BY_NAME) is never a key by name (DESK_EXIT_KEY is a ticket id),
// though its value still can be. A value public by design (PUBLIC_VALUE: a publishable key) is not a
// key under a _KEY or _TOKEN name, but is under a password, secret or credential name (STRONG_NAME).
// Everything else in a file is copied as it is, so a file of non-secret settings comes through whole.
//
// --keep-runtime leaves out the credentials a dependency install runs on (RUNTIME): setup-worktree.sh
// and with-lock.sh's install clear the rest. --keep-worker also leaves out, on Bedrock, the AWS
// credentials the worker process signs in with: spawn-worker.sh clears the rest, and a worker's test
// run or install clears those too (with-lock.sh).
import { readFileSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeTextAtomic } from './dir-lock.mjs';

// A name that is a key whatever its value, even one shaped like a public value (PUBLIC_VALUE).
const STRONG_NAME = /(_PASS|_PASSWD|_PWD|_CREDENTIALS?)$|(^|_)SECRET|PASSWORD|PASSPHRASE/i;
const SECRET_NAME = /(_KEY|_TOKEN)$|APIKEY/i;
// A key whatever its name or where in the value, its quotes escaped or not: a PEM private key, a cloud
// service-account file.
const PEM_PRIVATE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const SERVICE_ACCOUNT = /\\?"type\\?"\s*:\s*\\?"service_account/;
const SECRET_ANYWHERE = new RegExp(`${PEM_PRIVATE.source}|${SERVICE_ACCOUNT.source}`);
const prefixes = (list) => new RegExp(`^(${list.map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})`);
// Each webhook URL prefix, with what free text must hold after it for keyPrefixesIn to name it: a Slack
// URL's route (services, workflows, triggers, actions, app…), a Slack id (T…, A…), an id and a secret;
// a Discord webhook's id and token.
const SLACK_BODY = /^[a-z-]+\/[A-Z][A-Z0-9]{8,}\/[A-Za-z0-9]+\/[A-Za-z0-9/]{20,}/;
const DISCORD_BODY = /^\d{17,}\/[\w-]{50,}/;
const WEBHOOK_BODY = [['https://hooks.slack.com/', SLACK_BODY], ['https://discord.com/api/webhooks/', DISCORD_BODY],
  ['https://discordapp.com/api/webhooks/', DISCORD_BODY]];
const WEBHOOKS = WEBHOOK_BODY.map(([p]) => p);
const SECRET_VALUE = prefixes(['sk-', 'sk_live_', 'sk_test_', 'rk_live_', 'rk_test_', 'whsec_', 'xoxb-', 'xoxp-', 'xoxa-',
  'xoxe-', 'xapp-', 'AKIA', 'ASIA', 'AIza', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'github_pat_', 'glpat-', ...WEBHOOKS]);
// More provider prefixes, each a key only in a word shaped like a generated one (keyShaped), since a
// short setting can start with one (`hf_transfer`, `secret_name`): SendGrid, npm, Hugging Face, Shopify,
// Groq, Linear, Sentry, Square, Slack's other tokens, GitHub refresh tokens, Notion (legacy and current),
// Replicate, Mapbox secret tokens, Figma, Grafana, PyPI.
const SHAPED_VALUE = prefixes(['SG.', 'npm_', 'hf_', 'shpat_', 'shpss_', 'shpca_', 'shppa_', 'gsk_', 'lin_api_', 'sntrys_',
  'sntryu_', 'sq0csp-', 'sq0atp-', 'xoxs-', 'xoxr-', 'ghr_', 'secret_', 'ntn_', 'r8_', 'sk.', 'figd_', 'glc_', 'glsa_', 'pypi-']);
// Keys whose prefix is too short, or whose body holds dots, for the prefix-and-shape rule, each matched
// whole: an Airtable personal access token, a Doppler token (`dp.st.<config>.<token>`). Each with the
// prefix it is named by.
const WHOLE_VALUE = [[/^pat[A-Za-z0-9]{14}\.[0-9a-f]{64}/, 'pat'], [/^dp\.(?:st|pt|ct|sa|scim|audit)\.[A-Za-z0-9_.-]{16,}/, 'dp.']];
const WEBHOOK = prefixes(WEBHOOKS);
// What free text must hold after a provider's prefix for keyPrefixesIn to name it: the length or shape
// that provider generates (webhooks: WEBHOOK_BODY). A prefix not listed needs a key's shape after it (keyShaped).
const GITHUB_BODY = /^[A-Za-z0-9]{36}/;
const STRIPE_BODY = /^[A-Za-z0-9]{24}/;
const KEY_BODY = new Map([
  ['ghp_', GITHUB_BODY], ['gho_', GITHUB_BODY], ['ghu_', GITHUB_BODY], ['ghs_', GITHUB_BODY], ['ghr_', GITHUB_BODY],
  ['sk_live_', STRIPE_BODY], ['sk_test_', STRIPE_BODY], ['rk_live_', STRIPE_BODY], ['rk_test_', STRIPE_BODY],
  ...WEBHOOK_BODY,
]);
// Never a key by name: desk's own (DESK_EXIT_KEY is a ticket id). Its value is still checked.
const NOT_BY_NAME = /^DESK_/;
// A value public by design, which a bundler ships to every browser: a publishable key, a PostHog
// project key, a Mapbox public token. Whatever its name, it is not a key; a client-side name alone
// (NEXT_PUBLIC_*) is not enough, since a server key put under one is still a key.
const PUBLIC_VALUE = /^(pk_live_|pk_test_|phc_|pk\.)/;
// Only the Anthropic credentials Claude Code signs in with: any other ANTHROPIC_* key (an admin key) goes.
const RUNTIME = /^CLAUDE_|^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_FOUNDRY_API_KEY|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_AUTH_TOKEN|YARN_NPM_AUTH_TOKEN)$/;
// Claude Code on Bedrock signs in with the AWS credentials in its environment. Each is a key by name
// (AWS_BEARER_TOKEN_BEDROCK ends in neither _KEY nor _TOKEN), kept only for the worker process itself.
const BEDROCK_RUNTIME = /^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_BEARER_TOKEN_BEDROCK)$/;
// A cloud profile, or the path of a file or endpoint a cloud CLI reads its credentials or token cache
// from: a key by name whatever its value, since it reaches the key without holding it. On Bedrock the
// worker process keeps the AWS ones it may sign in with (CLOUD_BEDROCK), as it keeps BEDROCK_RUNTIME.
const CLOUD_NAMES = ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE',
  'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE', 'CLOUDSDK_CONFIG', 'CLOUDSDK_ACTIVE_CONFIG_NAME', 'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE',
  'CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE', 'AZURE_CONFIG_DIR', 'AZURE_FEDERATED_TOKEN_FILE', 'AZURE_CLIENT_CERTIFICATE_PATH',
  'KUBECONFIG', 'DOCKER_CONFIG'];
const CLOUD_NAME = new RegExp(`^(${CLOUD_NAMES.join('|')})$`);
const CLOUD_BEDROCK = new RegExp(`^(${CLOUD_NAMES.filter((n) => n.startsWith('AWS_')).join('|')})$`);

const bare = (value) => String(value ?? '').trim().replace(/^["'`]/, '');
export const isSecret = (name, value) => {
  const raw = String(value ?? '');
  const v = bare(raw);
  // Each line of a multi-line value is checked for a key prefix, not only its first.
  // A webhook URL anywhere in it too, so a labelled one (`Slack:https://hooks.slack.com/…`) is seen, and a
  // key anywhere (`Bearer sk-…`, `--api-key=sk-…`): a word starting with a key prefix and shaped like a
  // generated key (keyShaped), which a short lower-case host in a list (NO_PROXY's `sk-learn-inference`) is not.
  if (raw.split('\n').some((l) => SECRET_VALUE.test(bare(l))) || SECRET_ANYWHERE.test(raw)
    || words(raw).some((w) => WEBHOOK.test(w) || keyWord(w))) return true;
  if (NOT_BY_NAME.test(name)) return false;
  const n = name.replace(/[-.]/g, '_');
  if (STRONG_NAME.test(n) || CLOUD_NAME.test(n.toUpperCase())) return true;
  // A public value is not a key under a _KEY or _TOKEN name (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).
  return !PUBLIC_VALUE.test(v) && (SECRET_NAME.test(n) || BEDROCK_RUNTIME.test(n.toUpperCase()));
};

// Whether free text (a comment, a line that is no assignment) holds a key: a private key or service
// account anywhere, or a word of a key's length that starts with a known key prefix (so prose naming
// Asia or sk-learn stays). A word is tried whole, so a webhook URL keeps its scheme, and from each point
// in it a label could end (tails), so a labelled one (`Slack:https://hooks.slack.com/…`) is seen too.
function tails(w) {
  const out = [w];
  // After every character that is not a letter or digit, so a label joined by any of them (`Slack:`,
  // `Slack-`, `Slack=`) is seen. By UTF-16 index, as slice counts: an emoji must not shift the cut.
  for (let k = 0; k < w.length - 1; k++) if (!/[A-Za-z0-9]/.test(w[k])) out.push(w.slice(k + 1));
  return out;
}
// A generated key's shape: 16 characters or more, with a digit or capital past the first `skip`,
// or 24 or more of any kind.
function keyShaped(w, skip = 4) { return w.length >= 24 || (w.length >= 16 && /[0-9A-Z]/.test(w.slice(skip))); }
// An `sk-` body of short lower-case words or numbers joined by hyphens, a sentence's `?` or `!` after
// it allowed, is a test fixture in free text, not a key: a provider's generated `sk-` body has a capital,
// a part longer than 12, or a UUID (`sk-lf-<uuid>`), which stays a key.
const SK_FIXTURE = /^[a-z0-9]{1,12}(-[a-z0-9]{1,12})*[?!]*$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
// `whole` is the body before its filler was cut (cutFiller), which could cut a UUID's digits.
const skFixture = (b, whole) => SK_FIXTURE.test(b) && !UUID.test(whole);
// A typed placeholder's filler, cut to its first part: a unit of 1 to 12 characters 3 times or more over
// 16 characters or more (`xxxxxxxxxxxxxxxx`, `abababab…`), then 8 or more letters or digits in order, up
// or down, a 9 and a 0 being neighbours (`abcdefgh`, `9876543210`). A generated key holds neither.
const REPEAT = /(.{1,12}?)\1{2,}/g;
const REPEAT_MIN = 16;
const ORDER_MIN = 8;
const follows = (a, b) => (a === '9' && b === '0') || (/^[A-Za-z0-9]{2}$/.test(a + b) && b.charCodeAt(0) - a.charCodeAt(0) === 1);
function cutFiller(text) {
  const s = text.replace(REPEAT, (run, unit) => (run.length >= REPEAT_MIN ? unit : run));
  let out = '';
  for (let i = 0; i < s.length;) {
    const down = i + 1 < s.length && follows(s[i + 1], s[i]);
    let j = i + 1;
    while (j < s.length && (down ? follows(s[j], s[j - 1]) : follows(s[j - 1], s[j]))) j++;
    out += j - i >= ORDER_MIN ? s[i] : s.slice(i, j);
    i = j;
  }
  return out;
}
// Whether a key's body is a typed placeholder: fewer than 6 different letters and digits once its filler
// is cut (`000000000000-xxxx…`), or 3 or more words of letters in one case joined by `-` or `_`
// (`your-bot-token-here`). A body a provider generates is neither.
const VARIETY_MIN = 6;
const WORDS = /^(?:[a-z]{1,12}(?:[-_][a-z]{1,12}){2,}|[A-Z]{1,12}(?:[-_][A-Z]{1,12}){2,})$/;
const placeholder = (b) => WORDS.test(b) || new Set(cutFiller(b).match(/[A-Za-z0-9]/g)).size < VARIETY_MIN;
// The longest part of a body between dots or slashes: the secret, past a webhook's ids or a Doppler
// token's config.
const secretPart = (b) => b.split(/[./]/).reduce((a, p) => (p.length > a.length ? p : a), '');
// `|` separates words too, so a regex alternation of prefixes (`sk-x|xoxb-`) is not one long word.
function words(text) { return text.split(/[\s,;"'`()<>[\]{}|]+/).flatMap(tails); }
// A word that starts with a key prefix and is shaped like a generated key up to the first `.`, `:`, `/`
// or `@` past its prefix, where a host or URL goes on (`sk-learn-inference.default.svc`, `SG.…@smtp…`):
// no listed key holds one past its prefix but SendGrid's, whose first part alone is a key's length.
// Strict (free text) measures only what follows the prefix: a provider's own body (KEY_BODY), else a
// key's shape, never an `sk-` fixture (skFixture), and never a placeholder: its filler is cut first
// (cutFiller; not in a webhook URL, whose ids are plain digits) and what is left judged (placeholder).
// -> the key's prefix, or null.
function keyWord(w, strict = false) {
  const whole = WHOLE_VALUE.find(([r]) => r.test(w));
  if (whole) return strict && placeholder(secretPart(whole[0].exec(w)[0])) ? null : whole[1];
  const p = SECRET_VALUE.exec(w) || SHAPED_VALUE.exec(w);
  if (!p) return null;
  const tail = w.slice(p[0].length);
  const rest = strict && !WEBHOOK.test(w) ? cutFiller(tail) : tail;
  if (strict && KEY_BODY.has(p[0])) {
    const own = KEY_BODY.get(p[0]).exec(rest);
    return own && !placeholder(secretPart(own[0])) ? p[0] : null;
  }
  // In free text a written escape (`sk-1\nLOG_LEVEL=debug` in a source file) ends a key's body too.
  const cut = rest.search(strict ? /[.:/@\\]/ : /[.:/@]/);
  if (strict) {
    const b = cut < 0 ? rest : rest.slice(0, cut); // cut-ok: to a position
    return keyShaped(b, 0) && !placeholder(b) && !(p[0] === 'sk-' && skFixture(b, tail)) ? p[0] : null;
  }
  return keyShaped(cut < 0 ? w : w.slice(0, p[0].length + cut)) ? p[0] : null; // cut-ok: to a position
}
const holdsKey = (text) => SECRET_ANYWHERE.test(text)
  || words(text).some((w) => (w.length >= 16 && SECRET_VALUE.test(w)) || keyWord(w));

// Whether free text holds a PEM private key with key material in it: a BEGIN line followed, up to its
// END line (or the next PEM line, or the text's end), by 64 or more base64 characters in runs of 16 or
// more. A committed CI placeholder (a body of `CI_PLACEHOLDER`) or a stub is no key. Runs, not whole
// words, so a key printed with something joined to each line still counts: grep's `file:2:`, a diff's
// `-`, Read's line numbers, a quoted source line (`"MIIE…\n" +`), an encrypted key's headers. Base64
// holds no `:` or `-`, so only what follows a line's last one can be key material: a grep prefix's path
// (`/home/ci/.github/workflows/ci.yml:472:`, `…-473-` for context lines) is never counted, though its
// letters and `/` are base64's. A written `\n` or `\r`, escaped once or more, ends a line as a newline does.
const PEM_BODY_MIN = 64;
const PEM_BEGIN_ALL = new RegExp(PEM_PRIVATE.source, 'g');
const BASE64_RUN = /[A-Za-z0-9+/]{16,}={0,2}/g;
// The base64 runs after each BEGIN line of `text`, as an array per line that could hold key material.
function pemBodies(text) {
  return [...text.matchAll(PEM_BEGIN_ALL)].map((m) => {
    const after = text.slice(m.index + m[0].length);
    const end = after.search(/-----(BEGIN|END) /);
    const lines = (end < 0 ? after : after.slice(0, end)).replace(/\\+[nr]/g, '\n').split(/[\r\n]+/);
    return lines.map((l) => l.slice(Math.max(l.lastIndexOf(':'), l.lastIndexOf('-')) + 1).match(BASE64_RUN) ?? []);
  });
}
// Whether one BEGIN line's runs (pemBodies) are key material: a placeholder's filler counts for nothing
// (`AAAA…`), as in a key's body (keyWord). keyPrefixesIn and keyMaterialIn both judge a body by it.
const keyBody = (lines) => {
  const b = cutFiller(lines.flat().join(''));
  return b.length >= PEM_BODY_MIN && !placeholder(b);
};
const pemKeyBody = (text) => pemBodies(text).some(keyBody);

// The kinds of key free text holds (a worker's transcript), each once: the known prefix of each word
// whose body after it is shaped like that provider's generated key (strict keyWord: a transcript names
// hosts like sk-learn-inference, test fixtures like ghs_INSTALLATION and bare webhook prefixes, which an
// env file's stray line would not), `private key` for a PEM private key with key material (pemKeyBody) and `service account` for a
// service account file whose private_key holds some. Never more of a key than its prefix, so the
// answer can be shown and logged.
// A service account's private_key (or private_key_id) field, its quotes escaped any number of times;
// keyPrefixesIn and keyMaterialIn both read the field by it.
const ACCOUNT_KEY = /private_key(?:_id)?\\*"\s*:\s*\\*"([^"]*)/g;
const accountPem = (raw) => [...raw.matchAll(ACCOUNT_KEY)].some((m) => m[1].startsWith('-----BEGIN ') && pemKeyBody(raw.slice(m.index)));
export function keyPrefixesIn(text) {
  const raw = String(text ?? '');
  const out = new Set();
  if (pemKeyBody(raw)) out.add('private key');
  if (SERVICE_ACCOUNT.test(raw) && accountPem(raw)) out.add('service account');
  for (const w of words(raw)) {
    const p = keyWord(w, true);
    if (p) out.add(p);
  }
  return [...out];
}
// The words of free text that keyPrefixesIn names a key by, whole: key material.
// Never shown, logged or kept.
function keyWordsIn(text) {
  return [...new Set(words(String(text ?? '')).filter((w) => keyWord(w, true)))];
}
// The key material alone in free text of any shape (a grep's, a diff's, a pipeline's output), for looking
// for it in a repo: { material, vague }. Each key word less what the text joined to its end (an escaped
// newline, a `:12`, a full stop); each PEM body's base64 runs, less a diff's leading `+`, up to the first
// line with none, since a body printed with no END line runs on into whatever was printed next; and a
// service account's private_key values, or its type where it printed no key. A generated key's run holds a
// digit and letters of both cases, so a body's other runs (a path, an identifier) are left out where it has
// one. `vague` is those of `material` that only a body with none gave: nothing says which of them are a key.
// Never shown, logged or kept.
const GENERATED = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])/;
export function keyMaterialIn(text) {
  const raw = String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const out = new Set(keyWordsIn(raw).map((w) => /^(?:https:\/\/)?[^\\:@]*/.exec(w)[0].replace(/[^A-Za-z0-9_=-]+$/, '')));
  const unsure = new Set();
  for (const lines of pemBodies(raw).filter(keyBody)) {
    const from = lines.findIndex((l) => l.length);
    const to = lines.findIndex((l, i) => i > from && !l.length);
    const runs = lines.slice(from, to < 0 ? undefined : to).flat().map((r) => r.replace(/^\+/, ''));
    const keys = runs.filter((r) => GENERATED.test(r));
    for (const r of keys.length ? keys : runs) (keys.length ? out : unsure).add(r);
  }
  if (SERVICE_ACCOUNT.test(raw)) {
    const keys = [...raw.matchAll(ACCOUNT_KEY)].flatMap((m) => m[1].replace(/\\+[nr]/g, '\n').match(BASE64_RUN) ?? []);
    for (const r of keys.length ? keys : ['service_account']) out.add(r);
  }
  const vague = [...unsure].filter((r) => !out.has(r));
  return { material: [...out, ...vague], vague };
}
// An extended regular expression matching a line that could hold a key of the kinds `prefixes` names
// (keyPrefixesIn): for finding the commits that held one without naming the key itself.
export const keyLineRegex = (kinds) => [...new Set(kinds.flatMap((p) => (p === 'private key' ? ['PRIVATE KEY-----']
  : p === 'service account' ? ['PRIVATE KEY-----', 'service_account']
    : [`(^|[^A-Za-z0-9]|\\\\[nrt])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[A-Za-z0-9/._-]{12}`])))].join('|');
// A private key whose BEGIN line is here and whose END line is not.
const PEM_END = /-----END [A-Z ]*PRIVATE KEY-----/;
const pemOpen = (text) => PEM_PRIVATE.test(text) && !PEM_END.test(text);

// The dotenv files a product's keys live in, as Read-rule globs: what a worker is refused to read
// (worker-settings.mjs, desk-lines.mjs). `.env.example` and the like hold no values and stay readable.
export const ENV_FILE_NAMES = Object.freeze(['.env', '.env.local', '.env.*.local', '.env.development', '.env.production',
  '.env.test', '.env.staging', '.env.preview']);
const ENV_FILE_RE = new RegExp(`^(${ENV_FILE_NAMES.map((n) => n.replace(/\./g, '\\.').replace(/\*/g, '.+')).join('|')})$`, 'i');
export const isEnvFileName = (base) => ENV_FILE_RE.test(base);

// `NAME=value`, `export NAME=value`, with spaces around `=` allowed, as dotenv readers take them.
const ASSIGN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

// Whether a value opened with a quote is still open at the end of this line (a multi-line value).
function opens(value) {
  const q = value[0];
  if (!['"', "'", '`'].includes(q)) return null;
  for (let i = 1; i < value.length; i++) {
    if (q === '"' && value[i] === '\\') { i++; continue; }
    if (value[i] === q) return null;
  }
  return q;
}
const closes = (line, q) => {
  for (let i = 0; i < line.length; i++) {
    if (q === '"' && line[i] === '\\') { i++; continue; }
    if (line[i] === q) return true;
  }
  return false;
};

// The file's text with every key variable left out, a multi-line quoted value whole, and the names
// left out. A comment stands where each was, so a reader sees the variable exists and why it is empty.
export function stripEnvText(text) {
  const lines = text.split('\n');
  const out = [];
  const removed = [];
  // 'var', 'comment' or 'pem' after a variable or line left out: the lines that follow it can only be
  // the rest of its value (an unquoted PEM body, a commented-out one), so they go too.
  let body = false;
  // Whether a line of the current key's body has already been left out after the key's own line.
  let continued = false;
  for (let i = 0; i < lines.length; i++) {
    // A CRLF file's lines end in \r, which `.` does not match: read each line without it, keep it on output.
    const cr = lines[i].endsWith('\r') ? '\r' : '';
    const plain = cr ? lines[i].slice(0, -1) : lines[i];
    const t = plain.trim();
    // A private key left open on a line already left out runs to its END line, whatever lies between
    // (base64 lines, which can read as assignments, commented or not).
    if (body === 'pem') { if (PEM_END.test(t)) { body = 'var'; continued = false; } continue; }
    const m = ASSIGN.exec(plain);
    if (!m) {
      const comment = t.startsWith('#');
      // A variable's body is its stray lines, up to the next assignment; a commented-out key's is every
      // line after it, up to a blank line or an assignment.
      if (!t) { if (body === 'comment') body = false; out.push(lines[i]); continue; }
      // A dropped body line that opens a private key runs it to its END line.
      // Only a variable's own body runs it on: a commented-out key's body is commented out, so an
      // uncommented line after it is never that key's last line.
      if ((body === 'var' && !comment) || body === 'comment') { if (pemOpen(t)) body = 'pem'; if (body === 'var') continued = true; continue; }
      // A commented-out assignment of a key, or a key anywhere on a comment or stray line, is left out too.
      const c = comment ? ASSIGN.exec(t.replace(/^#+\s*/, '')) : null;
      continued = false;
      if (c && isSecret(c[1], c[2])) { removed.push(c[1]); out.push(`# ${c[1]} left out by desk: workers hold no keys${cr}`); body = pemOpen(t) ? 'pem' : 'comment'; }
      else if (holdsKey(t)) { out.push(`# a line left out by desk: workers hold no keys${cr}`); body = pemOpen(t) ? 'pem' : comment ? 'comment' : 'var'; }
      else out.push(lines[i]);
      continue;
    }
    const [, name, value] = m;
    // In a key's body, a padded base64 line reads as an assignment: `AbCd==` of `=`, a long `…AbC=` of
    // nothing. It is the key's body, not a setting, so it goes too and the body goes on. Padded, only a
    // line of base64 characters with no space in it whose length is a multiple of 4, as every padded line
    // is (`AQ==` too), or whose name holds both cases; empty, only a long name holding a digit and letters
    // in both cases: `FIELD_SEPARATOR==`, `FS = =`, `CI=` and `DEFAULTLOCALEPREFERENCE=` are settings.
    // Once the key's value runs on past its own line (a body line has already gone, or the key's own
    // line holds no value), a one-pad line of that shape of any case (`QUI=`) goes too; right after a
    // key with a value on its line, `URL=` is a setting.
    const b64 = /^[A-Za-z0-9]+$/.test(name);
    const cases = /[a-z]/.test(name) && /[A-Z]/.test(name);
    const shape = /^[A-Za-z0-9]+={1,2}$/.test(t) && t.length % 4 === 0;
    const padded = (/^==?$/.test(value.trim()) && (cases || shape)) || (continued && shape);
    const long = !value.trim() && name.length >= 16 && /[0-9]/.test(name) && cases;
    if (body && b64 && (padded || long)) { continued = true; continue; }
    const block = [lines[i]];
    const q = opens(value.trimStart());
    if (q) {
      let j = i;
      let closed = false;
      while (j + 1 < lines.length) { block.push(lines[++j]); if (closes(lines[j], q)) { closed = true; break; } }
      // A quote never closed is not a multi-line value: dotenv reads that line alone, so each later
      // line is judged as its own variable rather than swallowed into this one.
      if (closed) i = j; else block.length = 1;
    }
    // A later line of the block that reads as an assignment of a key is judged by its own name too: a
    // reader that splits the value differently would take it as that variable.
    const inner = block.slice(1).some((l) => {
      const a = ASSIGN.exec(l.replace(/\r$/, ''));
      return !!a && isSecret(a[1], a[2]);
    });
    // The whole value is checked, so a private key, service account or key prefix on a later line is seen.
    const key = inner || isSecret(name, [value, ...block.slice(1)].join('\n'));
    body = !key ? false : pemOpen(block.join('\n')) ? 'pem' : 'var';
    // A key with no value on its own line (`SIGNING_KEY=`) runs on to the next: its value is there.
    continued = key && block.length === 1 && !value.trim();
    if (key) {
      removed.push(name);
      out.push(`# ${name} left out by desk: workers hold no keys${cr}`);
    } else out.push(...block);
  }
  return { text: out.join('\n'), removed };
}

// The names in `env` whose variable holds a key, each a name a shell can unset; with keepRuntime, not
// the credentials an install runs on (RUNTIME); with keepWorker, not those nor, on Bedrock, the AWS
// credentials the worker process signs in with (BEDROCK_RUNTIME). An install never keeps the AWS
// ones, since they may be any account's.
export const secretEnvNames = (env = process.env, { keepRuntime = false, keepWorker = false } = {}) => {
  const bedrock = !!env.CLAUDE_CODE_USE_BEDROCK && !/^(0|false)?$/i.test(env.CLAUDE_CODE_USE_BEDROCK);
  const kept = (k) => ((keepRuntime || keepWorker) && RUNTIME.test(k)) || (keepWorker && bedrock && (BEDROCK_RUNTIME.test(k) || CLOUD_BEDROCK.test(k)));
  return Object.entries(env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && isSecret(k, v) && !kept(k)).map(([k]) => k);
};

function cli([cmd, ...args]) {
  if (cmd === 'strip' && args.length === 2) {
    const [src, dest] = args;
    // The copy is written only inside this directory (the worktree), never through a link: a link to
    // the primary checkout's file would otherwise have its keys taken out of the original. A directory
    // that resolves outside is exit 4, and the file is left alone.
    const here = realpathSync(process.cwd());
    const dir = realpathSync(dirname(resolve(dest)));
    if (dir !== here && !dir.startsWith(`${here}${sep}`)) {
      console.error(`env-secrets.mjs: ${dest} resolves outside ${here}; not writing it`);
      return 4;
    }
    const before = readFileSync(src, 'utf8');
    const { text, removed } = stripEnvText(before);
    const mode = statSync(src).mode & 0o777;
    const was = lstatSync(dest, { throwIfNoEntry: false });
    // A file stripped where it is with nothing to take out is left untouched, so a command reading it
    // meanwhile (a base worktree's gate) never sees it part-written.
    if (was?.isFile() && was.nlink === 1 && resolve(src) === resolve(dest) && text === before) return 0;
    // Written beside it and moved over it, so it is never seen part-written either. A link, symbolic or
    // hard, is replaced so, not written through: a hard link shares the original's contents.
    writeTextAtomic(dest, text, { mode });
    for (const n of removed) console.log(n);
    return 0;
  }
  if (cmd === 'names' && (!args.length || (args.length === 1 && ['--keep-runtime', '--keep-worker'].includes(args[0])))) {
    const opts = { keepRuntime: args[0] === '--keep-runtime', keepWorker: args[0] === '--keep-worker' };
    for (const n of secretEnvNames(process.env, opts)) console.log(n);
    return 0;
  }
  if (cmd === 'pathspecs' && !args.length) {
    // git pathspecs for every env file name at any depth, for copy-env.sh --existing with no §4 Env files row.
    for (const n of ENV_FILE_NAMES) console.log(`:(glob,icase)**/${n}`);
    return 0;
  }
  console.error('usage: env-secrets.mjs strip <src> <dest> | env-secrets.mjs names [--keep-runtime|--keep-worker] | env-secrets.mjs pathspecs');
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(cli(process.argv.slice(2)));
