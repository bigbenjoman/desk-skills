#!/usr/bin/env node
// Which environment variables hold a key: provider, cloud, chat or payment credentials a worker must
// never be given. Only fixed privileged handlers hold keys; a worker's worktree and test runs hold none,
// with one exception (WORKER_DEV_KEY): a development Clerk secret key (`sk_test_`) stays in a worktree's
// env file, since desk's signed-in screenshots (desk-pr screenshot-surfaces.md) read it there. It reaches
// a development Clerk instance only; a live Clerk key and every other `sk_test_` (Stripe's) still go.
// A placeholder (isPlaceholder: `dummy-key`) stays too, being no key, so an app that only checks the
// variable is set still starts.
//
//   env-secrets.mjs strip <src> <dest> [--placeholders <prefix>...|none]
//                                          copy a dotenv file without its key lines; prints each name left out, now
//                                          or by an earlier copy. copy-env.sh passes config §4 Env placeholder
//                                          prefixes; without them, PLACEHOLDER_PREFIXES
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
import { createPrivateKey } from 'node:crypto';
import { dirname, resolve, sep } from 'node:path';
import { isMain } from './is-main.mjs';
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
// A Google API key is exactly 35 URL-safe characters after its prefix, and is no key where more of a base64
// run follows them (a thinking block's signature, which holds `+` and `/`).
const GOOGLE_BODY = /^[0-9A-Za-z_-]{35}(?![0-9A-Za-z_+/=-])/;
const KEY_BODY = new Map([
  ['ghp_', GITHUB_BODY], ['gho_', GITHUB_BODY], ['ghu_', GITHUB_BODY], ['ghs_', GITHUB_BODY], ['ghr_', GITHUB_BODY],
  ['sk_live_', STRIPE_BODY], ['sk_test_', STRIPE_BODY], ['rk_live_', STRIPE_BODY], ['rk_test_', STRIPE_BODY], ['AIza', GOOGLE_BODY],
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
// A body typed out to a key's length: its letters and digits end in one character 12 times or more
// (`51Hq…000000000000000`), whatever comes before. Not where a `-` or `_` goes on, as a Slack token's ids do.
const PADDED = /^[A-Za-z0-9]*([A-Za-z0-9])\1{11}(?![A-Za-z0-9_-])/;
// The bodies of example secrets a provider's public documentation prints, each no one's key: Svix's
// (docs.svix.com/receiving/verifying-payloads, `how` and `how-manual`).
const PUBLISHED = new Map([['whsec_', ['MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', '5WbX5kEWLlfzsGNjH64I8lOOqUB6e8FH', 'plJ3nmyCDGBKInavdOK15jsl']]]);
const published = (prefix, tail) => !!PUBLISHED.get(prefix)?.includes(/^[A-Za-z0-9+=_-]*/.exec(tail)[0]);
// The longest part of a body between dots or slashes: the secret, past a webhook's ids or a Doppler
// token's config.
const secretPart = (b) => b.split(/[./]/).reduce((a, p) => (p.length > a.length ? p : a), '');
// `|` separates words too, so a regex alternation of prefixes (`sk-x|xoxb-`) is not one long word.
const WORD_SEP = /[\s,;"'`()<>[\]{}|]+/;
function words(text) { return text.split(WORD_SEP).flatMap(tails); }
// Free text's words as a transcript is read (strict keyWord): as words, less an `AIza` cut from inside a run
// of base64 at its `+` or `/` (`…+AIza…` in an opaque blob), whose body base64 matches by chance. A `+` or `/`
// that starts the run (a diff's added line, a path's root) is no blob, nor is a body holding `-` or `_`, which
// base64 never does; every other prefix is cut as before.
const inBlob = (w, t) => {
  const k = w.length - t.length - 1;
  return t.startsWith('AIza') && k > 0 && /[+/]/.test(w[k]) && /[A-Za-z0-9+/]/.test(w[k - 1]) && !/[-_]/.test(t.slice(4, 39));
};
function strictWords(text) { return text.split(WORD_SEP).flatMap((w) => tails(w).filter((t) => !inBlob(w, t))); }
// A word that starts with a key prefix and is shaped like a generated key up to the first `.`, `:`, `/`
// or `@` past its prefix, where a host or URL goes on (`sk-learn-inference.default.svc`, `SG.…@smtp…`):
// no listed key holds one past its prefix but SendGrid's, whose first part alone is a key's length.
// Strict (free text) measures only what follows the prefix: a provider's own body (KEY_BODY), else a
// key's shape, never an `sk-` fixture (skFixture), and never a placeholder: its filler is cut first
// (cutFiller; not in a webhook URL, whose ids are plain digits) and what is left judged (placeholder),
// nor a body padded out with one character (PADDED) or printed in a provider's documentation (PUBLISHED).
// -> the key's prefix, or null.
function keyWord(w, strict = false) {
  const whole = WHOLE_VALUE.find(([r]) => r.test(w));
  if (whole) return strict && placeholder(secretPart(whole[0].exec(w)[0])) ? null : whole[1];
  const p = SECRET_VALUE.exec(w) || SHAPED_VALUE.exec(w);
  if (!p) return null;
  const tail = w.slice(p[0].length);
  if (strict && (PADDED.test(tail) || published(p[0], tail))) return null;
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

// The bytes the base64 lines after a BEGIN line decode to, each line less what printing it joined on: a
// grep prefix (`ci.yml:472:`, `ci.yml-473-`) or a diff's `-`, all up to the last `:` or `-`, which base64
// never holds; a Read or `cat -n` line number; the quotes and `+` of a quoted source line (`"MIIE…\n" +`);
// and a diff's `+`, which is base64's too, so it goes only where the first line has one, as no key does.
// `lastRun` keeps only each line's last base64 run, for a prefix that holds base64 characters itself: a
// log's timestamp (`…10:00:00.1234567Z MIIE…`), a `// ` comment, a line number and a space.
const LINE_NUMBER = /^\s*\d+(?:→|\t|\s*[|│])/;
const unprefixed = (l) => l.slice(Math.max(l.lastIndexOf(':'), l.lastIndexOf('-')) + 1);
function pemBytes(lines, lastRun = false) {
  const body = lines.map((l) => {
    const s = unprefixed(l).replace(LINE_NUMBER, '')
      .replace(/^\s*(?:\+?\s*["'`])?/, '').replace(/["'`].*$/, '');
    return lastRun ? (s.match(/[A-Za-z0-9+/]+=*/g) ?? ['']).at(-1) : s.replace(/[^A-Za-z0-9+/=]/g, '');
  }).filter((l) => l && l !== '+');
  const added = body[0]?.startsWith('+');
  return Buffer.from(body.map((l) => (added ? l.replace(/^\+/, '') : l)).join(''), 'base64');
}
// The size in bytes the ASN.1 value `b` starts with (a SEQUENCE, or of type `tag`) says it is, its header
// (derHeader) included, or 0 where `b` starts with none. What follows it is no part of it: text printed
// after a key with no END line.
const derHeader = (b) => 2 + (b[1] & 0x80 ? b[1] & 0x7f : 0);
function derSize(b, tag = 0x30) {
  const k = derHeader(b) - 2;
  if (b.length < 8 || b[0] !== tag || k > 4 || b[1] === 0x80) return 0;
  return 2 + k + (k ? b.readUIntBE(2, k) : b[1]);
}
// The size in bytes the OpenSSH private key `b` starts with says it is, a format node:crypto does not read:
// its magic, then a cipher, a KDF, its options, a count of one key, the public key and the private one,
// each with its length. 0 where `b` starts with none, Infinity where it ends before its last length.
const OPENSSH_MAGIC = 'openssh-key-v1\0';
const opensshStart = (b) => b.subarray(0, OPENSSH_MAGIC.length).toString('latin1') === OPENSSH_MAGIC;
function opensshSize(b) {
  if (!opensshStart(b)) return 0;
  let at = OPENSSH_MAGIC.length;
  const uint = () => { const n = at + 4 <= b.length ? b.readUInt32BE(at) : Infinity; at += 4; return n; };
  const field = () => { const n = uint(); at += n; return n; };
  for (let i = 0; i < 3; i++) field();
  return uint() === 1 && field() > 0 && field() > 0 ? at : 0;
}
// Whether the whole SEQUENCE `der` is a private key: one node parses, under its `label` or as any of its own
// formats, since a key under the wrong label is a key still; or, labelled so, a PKCS#8 one under a
// passphrase, which no parser opens without it: its algorithm (a SEQUENCE that starts with an OBJECT
// IDENTIFIER), then its ciphertext (an OCTET STRING) to the end.
const LOCKED = 'ENCRYPTED PRIVATE KEY';
function lockedKey(der) {
  const algorithm = der.subarray(derHeader(der));
  const size = derSize(algorithm);
  const ciphertext = algorithm.subarray(size);
  return size > 0 && algorithm[derHeader(algorithm)] === 0x06
    && ciphertext.length > 0 && derSize(ciphertext, 0x04) === ciphertext.length;
}
function derKey(label, der) {
  if (label === LOCKED) return lockedKey(der);
  const b64 = der.toString('base64').replace(/.{64}(?=.)/g, '$&\n');
  const forms = ['pkcs8', 'pkcs1', 'sec1'].map((type) => ({ key: der, format: 'der', type }));
  return [`-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`, ...forms]
    .some((form) => { try { createPrivateKey(form); return true; } catch { return false; } });
}
// A PKCS#1 or SEC1 key under a passphrase: its two headers, then a whole line of ciphertext, which every
// such key has more than one of. Ciphertext states no length, so one cut short past that is still named.
// A line of filler (cutFiller, placeholder) is no ciphertext. Each part is looked for after the last one's
// first match, so headers over and over cost no more than one.
const LOCKED_HEADERS = [/Proc-Type:\s*4,\s*ENCRYPTED/, /DEK-Info:\s*[A-Z0-9-]+,[0-9A-Fa-f]{16}/];
const CIPHER_LINE = 64;
const CIPHERTEXT = new RegExp(`[A-Za-z0-9+/]{${CIPHER_LINE},}`, 'g');
function legacyLocked(text) {
  let rest = text;
  for (const header of LOCKED_HEADERS) {
    const m = header.exec(rest);
    if (!m) return false;
    rest = rest.slice(m.index + m[0].length);
  }
  return [...rest.matchAll(CIPHERTEXT)].some(([run]) => cutFiller(run).length >= CIPHER_LINE && !placeholder(run));
}
// The whole key `label` names that `b` starts with, its bytes alone, or null where it starts with none.
function keyAt(label, b) {
  const size = derSize(b) || opensshSize(b);
  if (!size || size > b.length) return null;
  const key = b.subarray(0, size);
  return opensshStart(b) || derKey(label, key) ? key : null;
}
// Whether a key's own lines are somewhere among `lines`, whatever else is there: a placeholder a diff swaps
// for it, or anything a tool prints before or after a line. What a tool prints is never matched, as that list
// has no end (a grep path, a line number, a log time, a blame). The key says which runs of base64 are
// its own: one starts as a key does (startsKey), which gives the key's size and its lines' width, so the rest
// are runs of that width and a last one of exactly what is left. A run may have before it what the first had
// joined to it (`//`) or a diff's `+`s, both base64 themselves. Runs of that width that are not the key's (an
// old body a diff removes after a first line both share) are skipped from the front. Where each line has
// another run of that width too (a hash, a path's 64 letters), one run per line is tried: every line's first,
// then every line's second (COLUMNS). TRIES bounds the work: no more runs of that width are read after a
// start than its tries can use, so a long body with many starts costs each one the same.
const COLUMNS = 4;
const BASE64 = /[A-Za-z0-9+/]+/g;
const KEY_START = /M(?=[A-P])|b3BlbnNzaC1rZXktdjE/g;
const KEY_MIN = 48;
const TRIES = 64;
const decoded = (s) => Buffer.from(s, 'base64');
// Whether `b`, a run's first bytes, is OpenSSH's magic or a SEQUENCE of a key's size that opens as a key
// does: with its version, an INTEGER, or a locked PKCS#8 key's algorithm, a SEQUENCE.
const startsKey = (label, b) => opensshStart(b)
  || (derSize(b) >= KEY_MIN && b[derHeader(b)] === (label === LOCKED ? 0x30 : 0x02));
// Every key among them is found, not only the first: a diff that swaps one key for another prints both
// in one body, and where the two share a first line (every OpenSSH Ed25519 key's), both start from it, the
// old one's lines then the new one's. -> each key's bytes, once.
const FULL_MAX = 2 * TRIES * COLUMNS;
function keyAmong(label, lines) {
  const runs = lines.flatMap((l, line) => (l.match(BASE64) ?? []).map((run) => ({ run, line })));
  const keys = new Map();
  runs.forEach(({ run }, i) => [...run.matchAll(KEY_START)].some(({ index }) => {
    if (!startsKey(label, decoded(run.slice(index, index + 24)))) return false; // cut-ok: base64 only
    const first = run.slice(index);
    const joined = run.slice(0, index);
    const cut = (r, size) => {
      const before = r.slice(0, Math.max(0, r.length - size)); // cut-ok: base64 only
      return r.length >= size && (before === joined || /^\+*$/.test(before)) ? r.slice(before.length) : null;
    };
    // Each run of the key's width after the start, with where it is, its line and which of that line's runs
    // of that width it is.
    const full = [];
    for (let at = i + 1; at < runs.length && full.length < FULL_MAX; at++) {
      const { run: r, line } = runs[at];
      const text = cut(r, first.length);
      if (text) full.push({ at, text, line, column: full.at(-1)?.line === line ? full.at(-1).column + 1 : 0 });
    }
    // The runs that hold a last line of `left` characters among the TRIES * COLUMNS from `from` on: a key's
    // last line is printed straight after its others, whatever is printed beside each.
    const lastsFrom = (from, left) => {
      const out = [];
      for (let at = from; at < Math.min(runs.length, from + TRIES * COLUMNS); at++) {
        const text = cut(runs[at].run, left);
        if (text) out.push(text);
      }
      return out;
    };
    const columns = Array.from({ length: COLUMNS }, (_, n) => full.filter((f) => f.line !== runs[i].line && f.column === n));
    return [full, ...columns.filter((c) => c.length && c.length < full.length)].some((wide) => {
      // Past a key found, the tries start again from its last run, however many runs it took.
      let found = false;
      for (let skip = 0, until = TRIES; skip <= Math.min(wide.length, until); skip++) {
        const rest = wide.slice(skip);
        const start = decoded(first + rest.slice(0, TRIES).map((f) => f.text).join(''));
        const need = Math.ceil(((derSize(start) || opensshSize(start)) * 4) / 3);
        if (!need || need === Infinity) continue;
        const count = Math.max(0, Math.floor(need / first.length) - 1);
        const left = need - first.length * (count + 1);
        if (rest.length < count) continue;
        const body = first + rest.slice(0, count).map((f) => f.text).join('');
        const lasts = left > 0 ? lastsFrom(count ? rest[count - 1].at + 1 : i + 1, left) : [''];
        let key = null;
        for (const last of lasts) if ((key = keyAt(label, decoded(body + last)))) break;
        if (!key) continue;
        keys.set(key.toString('base64'), key);
        found = true;
        until = Math.max(until, skip + count + TRIES);
        skip += Math.max(0, count - 1);
      }
      return found;
    });
  }));
  return [...keys.values()];
}
// The whole keys `label` names that body lines `ls` hold, each as base64: those among the lines (keyAmong),
// else one wrapped unevenly, as they print it (pemBytes); and '' for a PKCS#1 or SEC1 key's ciphertext under
// its two passphrase headers (legacyLocked), which states no size, beside them or alone; [] where they hold none.
function wholeKeys(label, ls) {
  const among = keyAmong(label, ls);
  const keys = among.length ? among : [keyAt(label, pemBytes(ls)) ?? keyAt(label, pemBytes(ls, true))].filter(Boolean);
  return [...keys.map((k) => k.toString('base64')), ...(legacyLocked(ls.join('\n')) ? [''] : [])];
}
// What colour and word-diff put inside a line, next to its base64: escape codes, and `[-old-]{+new+}`.
const COLOUR = /(?:\x1b|\\+(?:u001b|x1b|e|033))\[[0-9;]*[A-Za-z]/gi;
const WORD_DIFF = /\{\+|\+\}|\[-|-\]/g;
// A PEM body's lines: a written `\n` or `\r` (`\u000a` too), escaped once or more, ends a line as a newline does.
const pemLines = (body) => body.replace(/\\+(?:[nr]|u000[ad])/gi, '\n').split(/[\r\n]+/);
// A character JSON may write escaped, once or more: `\/`, or `+` for a `+`.
const WRITTEN = /\\+(?:\/|u00([2-7][0-9a-f]))/gi;
const unwritten = (s) => s.replace(WRITTEN, (_, hex) => (hex ? String.fromCharCode(parseInt(hex, 16)) : '/'));
// Each PEM private key free text holds whole: where its BEGIN line starts, where its body ends, the body,
// up to its END line, the next PEM line or the text's end, less its colour and word-diff marks, and the keys
// themselves (wholeKeys), which a body with no END line is more than. Only a body
// that holds a key counts (wholeKeys), however each of its lines was printed: a placeholder, a stub, source
// text after a quoted BEGIN line and a body cut short are no key.
const PEM_BEGIN_ALL = new RegExp(PEM_PRIVATE.source, 'g');
function privateKeysIn(text) {
  return [...text.matchAll(PEM_BEGIN_ALL)].flatMap((m) => {
    const from = m.index + m[0].length;
    const size = text.slice(from).search(/-----(BEGIN|END) /);
    const end = size < 0 ? text.length : from + size;
    const label = m[0].slice('-----BEGIN '.length, -'-----'.length);
    const body = text.slice(from, end).replace(COLOUR, '').replace(WORD_DIFF, ' ');
    const lines = pemLines(unwritten(body)).filter((l) => l.trim());
    const keys = wholeKeys(label, lines);
    return keys.length ? [{ start: m.index, end, body, keys }] : [];
  });
}
// Whether one of `keys` (privateKeysIn) is the private_key value of a service account: its type is in the
// same JSON object, with no brace between them.
const ACCOUNT_KEY = /private_key\\*"\s*:\s*\\*"$/;
const accountKey = (text, keys) => keys.some(({ start, end }) => {
  if (!ACCOUNT_KEY.test(text.slice(Math.max(0, start - 80), start))) return false;
  const from = Math.max(text.lastIndexOf('{', start), text.lastIndexOf('}', start)) + 1;
  const size = text.slice(end).search(/[{}]/);
  return SERVICE_ACCOUNT.test(text.slice(from, size < 0 ? undefined : end + size));
});

// The kinds of key free text holds (a worker's transcript), each once: the known prefix of each word
// whose body after it is shaped like that provider's generated key (strict keyWord: a transcript names
// hosts like sk-learn-inference, test fixtures like ghs_INSTALLATION and bare webhook prefixes, which an
// env file's stray line would not), `private key` for a whole PEM private key (privateKeysIn) and
// `service account` for one that is a service account's (accountKey). Never more of a key than its
// prefix, so the answer can be shown and logged.
export function keyPrefixesIn(text) {
  const raw = String(text ?? '');
  const out = new Set();
  const keys = privateKeysIn(raw);
  if (keys.length) out.add('private key');
  if (accountKey(raw, keys)) out.add('service account');
  for (const w of strictWords(raw)) {
    const p = keyWord(w, true);
    if (p) out.add(p);
  }
  return [...out];
}
// The words of free text that keyPrefixesIn names a key by, whole: key material.
// Never shown, logged or kept.
function keyWordsIn(text) {
  return [...new Set(strictWords(String(text ?? '')).filter((w) => keyWord(w, true)))];
}
// The key material alone in free text of any shape (a grep's, a diff's, a pipeline's output), for looking
// for it in a repo: { material, vague }. Each key word less what the text joined to its end (an escaped
// newline, a `:12`, a full stop); and each whole private key's own text as it was printed (keyStretches), every
// key a body holds (a diff's old one and its new one), so
// nothing printed before, beside or after it is: a grep's path, a diff's `+`, what the next command printed
// where there is no END line. A passphrase-locked PKCS#1 or SEC1 key states no size, so for one (alone or in a
// diff beside another key, or two in one diff) its body's
// base64 runs are taken instead: every line's after the first DEK-Info header but the headers' own, each after
// its line's last `:` or `-`, less a diff's leading `+`, from the first line with one up to the next with none; a generated key's run holds a digit and letters of both cases, so the body's other
// runs (a path, an identifier) are left out where it has one. Either is looked for in pieces, cut where JSON
// wrote a `+` or `/` escaped (CUT), so each is in the repo's copy whether that one is escaped or not; a piece
// under PIECE_MIN is in too much to tell a key by. `vague` is those of `material` that only a locked body
// with no generated run gave: nothing says which of them are a key. Never shown, logged or kept.
const GENERATED = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])/;
const CUT = '\x01';
const PIECE_MIN = 8;
const BASE64_RUN = new RegExp(`[A-Za-z0-9+/${CUT}]{16,}={0,2}`, 'g');
const cutWritten = (s) => s.replace(WRITTEN, (w) => (/[+/]/.test(unwritten(w)) ? CUT : ' '));
// The stretches of printed `text` that are key `key`'s own (base64): in each run of base64, each stretch of
// PIECE_MIN characters or more that the key holds, at its longest. One starts where the run's next PIECE_MIN
// characters are the key's (`grams`), so the work is a lookup per character but on the key's own lines. A run
// is read less the `+` and `/` a tool joins to the start of a line (a diff's `+`, a `//` comment): base64
// itself, they can be the key's own characters from the line before, which no copy of it holds there, and a
// key line that starts with one is still found by the rest of it.
function keyStretches(text, key) {
  const grams = new Set();
  for (let i = 0; i + PIECE_MIN <= key.length; i++) grams.add(key.slice(i, i + PIECE_MIN)); // cut-ok: base64 only
  const out = [];
  for (const run of text.split(/[^A-Za-z0-9+/=]+/).map((r) => r.replace(/^[+/]+/, ''))) {
    if (run.length >= PIECE_MIN && key.includes(run)) { out.push(run); continue; }
    for (let from = 0; from + PIECE_MIN <= run.length;) {
      if (!grams.has(run.slice(from, from + PIECE_MIN))) { from++; continue; } // cut-ok: base64 only
      let to = from + PIECE_MIN;
      while (to < run.length && key.includes(run.slice(from, to + 1))) to++; // cut-ok: base64 only
      out.push(run.slice(from, to)); // cut-ok: base64 only
      from = to;
    }
  }
  return out;
}
export function keyMaterialIn(text) {
  const raw = String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const out = new Set(keyWordsIn(raw).map((w) => /^(?:https:\/\/)?[^\\:@]*/.exec(w)[0].replace(/[^A-Za-z0-9_=-]+$/, '')));
  const unsure = new Set();
  for (const { body, keys } of privateKeysIn(raw)) {
    const text = pemLines(cutWritten(body)).join('\n');
    for (const key of keys.filter(Boolean)) for (const s of keyStretches(text, key)) out.add(s);
    if (!keys.includes('')) continue;
    const runs = [];
    const printed = text.split('\n');
    for (const l of printed.slice(Math.max(0, printed.findIndex((p) => LOCKED_HEADERS[1].test(p))))) {
      if (LOCKED_HEADERS.some((h) => h.test(l))) continue;
      const own = unprefixed(l).match(BASE64_RUN) ?? [];
      if (!own.length && runs.length) break;
      runs.push(...own.map((r) => r.replace(/^\+/, '')));
    }
    const generated = runs.filter((r) => GENERATED.test(r));
    const pieces = (generated.length ? generated : runs).flatMap((r) => r.split(CUT)).filter((p) => p.length >= PIECE_MIN);
    for (const p of pieces) (generated.length ? out : unsure).add(p);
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

// The user's cloud and tool sign-ins under the home folder, which an SDK reads when no profile or path is
// set: what a worker (worker-settings.mjs) and a reviewer (worker-endpoint.mjs) are refused to read.
export const CLOUD_FILES = Object.freeze(['.aws', '.config/gcloud', '.azure', '.kube', '.docker/config.json', '.netrc', '.config/gh/hosts.yml']);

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

// The one key a worktree's env file keeps (see the header): CLERK_SECRET_KEY set to a development key
// alone, quoted or not, on its own line. The same test as desk-env.mjs isClerkDevKey. Anything more on
// the line (a comment, a second value) and it goes as any key does.
const WORKER_DEV_KEY = /^CLERK_SECRET_KEY$/;
const CLERK_DEV_VALUE = /^(["']?)sk_test_[A-Za-z0-9_-]+\1$/;
const keptDevKey = (name, value, block) => block.length === 1 && WORKER_DEV_KEY.test(name) && CLERK_DEV_VALUE.test(value.trim());

// What a placeholder starts with where config §4 Env placeholder prefixes is unset (config-schema.mjs
// holds the same default), and the form of one: any other item is no prefix, keeps nothing, and strip says so.
export const PLACEHOLDER_PREFIXES = Object.freeze(['dummy', 'placeholder', 'test_']);
const PLACEHOLDER_PREFIX = /^[^\s"'`#]{3,}$/;
// A one-line value as dotenv reads it, in quotes or not, and the comment that may follow it. A quoted one
// ends at its first closing quote, so a quoted word in the comment is never read as part of the value.
const VALUE = /^(?:(["'`])((?:(?!\1).)*)\1|([^"'`#\r\n]*))[ \t]*(?:#.*)?$/;
// Whether a value is a placeholder someone typed, not a key: it starts with one of `prefixes` in any
// case, and nothing on its line, a comment included, reads like a key. `test_` starts some providers'
// real keys, so once its filler is cut (cutFiller) the line holds no provider's key (keyPrefixesIn), no
// unbroken run of RUN_MAX letters and digits, and under CODED_MAX characters in the parts with a digit;
// nor does it open a private key whose body is on the lines below, set another variable that isSecret
// names, to nothing included (`dummy # API_KEY=…`), or hold after its first word, in the value or the
// comment, what would go on a line of its own (holdsKey).
const RUN_MAX = 24;
const CODED_MAX = 12;
// Each place a name may start on the line, and what it is set to: a lookahead consumes nothing, so an
// earlier value (`lang=en&API_KEY=hunter2`) never takes a later assignment, or a name's tail, with it.
const SETS_AT_EVERY_NAME = /(?<![A-Za-z0-9_])(?=([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(\S*))/g;
export function isPlaceholder(value, prefixes = PLACEHOLDER_PREFIXES) {
  const line = String(value ?? '').trim();
  const m = VALUE.exec(line);
  const v = (m?.[2] ?? m?.[3] ?? '').trim().toLowerCase();
  if (!prefixes.some((p) => PLACEHOLDER_PREFIX.test(p) && v.startsWith(p.toLowerCase()))) return false;
  const parts = cutFiller(line).split(/[^A-Za-z0-9]+/);
  return !SECRET_ANYWHERE.test(line) && !holdsKey(line.replace(/^[^\s#]+/, '')) && !keyPrefixesIn(line).length && parts.every((p) => p.length < RUN_MAX)
    && parts.filter((p) => /[0-9]/.test(p)).join('').length < CODED_MAX
    && ![...line.matchAll(SETS_AT_EVERY_NAME)].some(([, name, set]) => isSecret(name, set));
}

// The comment that stands where a variable was left out, and the names such comments in a file give.
const leftOut = (name) => `# ${name} left out by desk: workers hold no keys`;
const LEFT_OUT = /^# ([A-Za-z_][A-Za-z0-9_.-]*) left out by desk: workers hold no keys\r?$/gm;
const leftOutIn = (text) => [...text.matchAll(LEFT_OUT)].map((m) => m[1]);

// The file's text with every key variable left out, a multi-line quoted value whole, and the names
// left out. A comment stands where each was, so a reader sees the variable exists and why it is empty.
// A variable set to a placeholder (isPlaceholder, by the prefixes `placeholders`) is kept.
export function stripEnvText(text, placeholders = PLACEHOLDER_PREFIXES) {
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
      if (c && isSecret(c[1], c[2])) { removed.push(c[1]); out.push(`${leftOut(c[1])}${cr}`); body = pemOpen(t) ? 'pem' : 'comment'; }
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
    const kept = keptDevKey(name, value, block) || (block.length === 1 && isPlaceholder(value, placeholders));
    const key = !inner && kept ? false
      : inner || isSecret(name, [value, ...block.slice(1)].join('\n'));
    body = !key ? false : pemOpen(block.join('\n')) ? 'pem' : 'var';
    // A key with no value on its own line (`SIGNING_KEY=`) runs on to the next: its value is there.
    continued = key && block.length === 1 && !value.trim();
    if (key) {
      removed.push(name);
      out.push(`${leftOut(name)}${cr}`);
    } else out.push(...block);
  }
  return { text: out.join('\n'), removed };
}

// `text`, an env file's stripped copy, with each variable left out of it that `source`, the file it was
// copied from, sets to a placeholder now put back as `source` has it: { text, names }. An earlier copy, or
// one under other `placeholders`, left it out. Lines are taken from `source` as a copy made now would keep
// them, so no key comes back with them.
export function restorePlaceholders(text, source, placeholders = PLACEHOLDER_PREFIXES) {
  const kept = new Map();
  for (const l of stripEnvText(source, placeholders).text.split('\n')) {
    const line = l.replace(/\r$/, ''), m = ASSIGN.exec(line);
    if (m && isSecret(m[1], m[2]) && isPlaceholder(m[2], placeholders)) kept.set(m[1], line);
  }
  const names = [...new Set(leftOutIn(text))].filter((n) => kept.has(n));
  return { names, text: text.replace(LEFT_OUT, (was, name) => (kept.has(name) ? `${kept.get(name)}${was.endsWith('\r') ? '\r' : ''}` : was)) };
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

const usage = () => {
  console.error('usage: env-secrets.mjs strip <src> <dest> [--placeholders <prefix>...|none] | env-secrets.mjs names [--keep-runtime|--keep-worker] | env-secrets.mjs pathspecs');
  return 2;
};
// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  strip(args) {
    if (args.length !== 2 && !(args.length > 3 && args[2] === '--placeholders')) return usage();
    const [src, dest, , ...given] = args;
    const placeholders = !given.length ? PLACEHOLDER_PREFIXES : /^none$/i.test(given[0]) ? [] : given;
    for (const p of placeholders.filter((x) => !PLACEHOLDER_PREFIX.test(x))) console.error(`env-secrets.mjs: "${p}" is no placeholder prefix (3 characters or more, no space, quote or #): ignored`);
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
    const { text, removed } = stripEnvText(before, placeholders);
    const say = () => { for (const n of new Set([...leftOutIn(before), ...removed])) console.log(n); return 0; };
    const mode = statSync(src).mode & 0o777;
    const was = lstatSync(dest, { throwIfNoEntry: false });
    // A file stripped where it is with nothing to take out is left untouched, so a command reading it
    // meanwhile (a base worktree's gate) never sees it part-written.
    if (was?.isFile() && was.nlink === 1 && resolve(src) === resolve(dest) && text === before) return say();
    // Written beside it and moved over it, so it is never seen part-written either. A link, symbolic or
    // hard, is replaced so, not written through: a hard link shares the original's contents.
    writeTextAtomic(dest, text, { mode });
    return say();
  },
  names(args) {
    if (args.length > 1 || (args.length && !['--keep-runtime', '--keep-worker'].includes(args[0]))) return usage();
    const opts = { keepRuntime: args[0] === '--keep-runtime', keepWorker: args[0] === '--keep-worker' };
    for (const n of secretEnvNames(process.env, opts)) console.log(n);
    return 0;
  },
  pathspecs(args) {
    if (args.length) return usage();
    // git pathspecs for every env file name at any depth, for copy-env.sh --existing with no §4 Env files row.
    for (const n of ENV_FILE_NAMES) console.log(`:(glob,icase)**/${n}`);
    return 0;
  },
};

const cli = ([cmd, ...args]) => (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args);

if (isMain(import.meta.url, process.argv[1])) process.exit(cli(process.argv.slice(2)));
