// desk-q view 6's endpoint subscriptions beyond an OpenCode Go row's windows: a row whose provider
// reports a credit in dollars (a Vercel Token Pass's), read from its newest key check; each endpoint
// kind's add panel and model menu words; the key check desk-q runs for each kind; and what waits for a
// used-up credit, in words. Kept out of desk-q.mjs and desk-q-model.mjs, which only shrink. Everything from
// desk-q-model.mjs is read inside a function, as the two import each other.
import {
  BOLD,
  GOOD,
  GREY,
  HUE,
  WARN,
  YOU,
  bold,
  goChecks,
  leadLines,
  resetsWhen,
  segLine,
  segText,
  stepLines,
} from './desk-q-model.mjs';
import * as Endpoints from './endpoint-subscriptions.mjs';
import {
  checkGoKey,
  endpointSubscriptions,
} from './go-usage.mjs';
import {
  CODES_ON,
  GO,
  KIND_LABEL,
  REVIEWS_ON,
  SHORT_KIND,
  goModelCommand,
} from './logins.mjs';
import { fileStamp } from './parse-cache.mjs';
import {
  baseFixWaits,
  creditAhead,
  waitsForCredit,
} from './pass/shared.mjs';
import {
  NO_TOKEN_PASS,
  SCOPED_KEY_COMMAND,
  checkTokenPassKey,
} from './token-pass-usage.mjs';
import { limitName } from './usage-limit.mjs';

export { checkGoKey, checkTokenPassKey, fileStamp };
export const { isEndpointKind } = Endpoints;
const TOKEN_PASS = Endpoints.VERCEL_TOKEN_PASS.kind;

// A row whose provider reports a credit in dollars rather than windows: an endpoint kind other than OpenCode Go.
export const creditRow = (x) => isEndpointKind(x.tool) && x.tool !== GO;
// Each endpoint subscription in `list` (desk-env subscription list's) that reads a credit, as its Usage
// row: its credit the newest key check's (goChecks), its workers `workers(s)`.
export const creditRows = (list, workers) => list.filter(creditRow).map((s) => ({ tool: s.tool, login: s, plan: s.plan ?? null, model: s.model ?? null,
  reading: null, credit: goChecks.get(s.dir) ?? null, out: null, workers: workers(s), check: null, use: { def: null, isDefault: false, pinned: [] }, limit: null }));
// The day a credit resets, "17 Jan", in UTC as Vercel gives it.
const creditDay = (at) => new Date(at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
// A key being added that its provider refused: it is not added, so desk won't use it.
export const keyRefused = (c) => (c.why === NO_TOKEN_PASS ? '◆ no Token Pass: desk won\'t use it' : '◆ key refused: desk won\'t use it');
const savedRefused = (c) => (c.why === NO_TOKEN_PASS ? '◆ no Token Pass: Vercel refuses its key' : '◆ key refused by Vercel');
// The dollars left, "$145.16 left", or unknown where Vercel cannot read the balance.
const creditLeft = (credit) => (credit.remaining == null ? 'credit unknown' : `$${credit.remaining.toFixed(2)} left`);
// A credit row's newest key check (`x.credit`, token-pass-usage.mjs checkTokenPassKey) as its windows'
// one cell: the dollars left and the day it resets, "$145.16 left · resets 17 Jan"; unknown, never $0,
// where Vercel cannot read the balance; no data before its first check. `refused` is why desk won't use
// it, taking the WORKERS cell too, as a login desk won't use does: a missing key file, or a key Vercel
// refuses, both of which the start gate refuses (go-usage.mjs goStartGate, token-pass-usage.mjs
// tokenPassGate).
//   -> { cells, refused }
export function creditCells(x) {
  const c = x.credit;
  if (!c) return { cells: [['no data', GREY]], refused: false };
  if (c.state === 'refused') return { cells: [[savedRefused(c), YOU]], refused: true };
  if (c.state === 'missing') return { cells: [['◆ no key file: desk won\'t use it', YOU]], refused: true };
  if (c.state !== 'accepted') return { cells: [[`credit not read: ${c.why}`, GREY]], refused: false };
  const left = c.credit.remaining;
  const reset = c.credit.resetsAt == null ? [] : [[` · resets ${creditDay(c.credit.resetsAt)}`, null]];
  return { cells: [[creditLeft(c.credit), left == null ? GREY : left > 0 ? GOOD : WARN], ...reset], refused: false };
}
// A row's usage as desk-ui serves it (desk-q-model.mjs subscriptionUsageJson's `json`), and a credit row's
// as the desk app draws it: its credit (desk-env's `credit`) takes the Month cell, so `none` leaves the
// monthly window out, and its MODEL words keep the model's vendor ("zai/glm-5.3"), which the app has room for.
export const creditJson = (x, json) => (!creditRow(x) ? json : { ...json, model_label: x.model ? Endpoints.withoutProvider(x.tool, x.model) : 'not set',
  reading: { ...json.reading, none: json.reading.none.filter((k) => k !== 'monthly') } });
// A credit as a menu says it: "$145.16 left", or no data before an accepted check.
export const menuCredit = (x) => (x.credit?.state !== 'accepted' ? 'no data' : creditLeft(x.credit.credit));
// Whether endpoint kind `kind` codes only with a fixed list of models (Token Pass's featured ones).
export function fixedModels(kind) {
  const r = Endpoints.endpointRow(kind);
  return !!r && 'models' in r && !!r.models;
}
// What the model menu `m` (desk-q-model.mjs modelMenu) says while its list is read or once it could not
// be, or null: an OpenCode Go row's of OpenCode's model list, a fixed list's of its featured models.
export function menuNote(m) {
  if (!m.loading && !m.error) return null;
  if (!m.fixed) return m.loading ? 'Reading the models OpenCode offers…' : 'Could not read OpenCode\'s model list, so only this one is listed.';
  const short = SHORT_KIND[m.sub?.tool] ?? 'OpenCode Go';
  return m.loading ? `Reading ${short}'s featured models…` : `Could not read ${short}'s featured models, so only this one is listed.`;
}
// Each endpoint kind's add panel words: who checks its key (`by`), where its key comes from (step 1), and
// how to code with it once added. A Token Pass subscription codes only for a repo pinned to it.
function keyFrom(kind) {
  if (kind === TOKEN_PASS) {
    return { by: 'Vercel', from: [['Create a Token Pass-scoped key for the team whose Token Pass you want to add: run ', null], [SCOPED_KEY_COMMAND, HUE.cyan], ['.', null]],
      codes: () => [[' To code with it, choose its model with ', null], ['m', BOLD], [', then pin a repo to it: select the repo and press ', null], ['c', BOLD], ['.', null]] };
  }
  return { by: 'OpenCode', from: [['Copy an API key from ', null], ['opencode.ai/console/go', HUE.cyan], [', signed in to the account you want to add.', null]],
    codes: (n) => [[' To code with it, give it a benched model ', null], [goModelCommand(n), BOLD], [', then press ', null], ['c', BOLD], [' on it.', null]] };
}
// How to code with subscription #n of endpoint kind `kind` once added, as the add panel's step 3 says it.
export const codesText = (kind, n) => segText(keyFrom(kind).codes(n));
// What the line says about coding with subscription #n of endpoint kind `kind` once it is added: nothing
// for a kind that does not code.
export const addedCodes = (kind, n) => (!CODES_ON.includes(kind) ? '' : codesText(kind, n));
// A wall-clock time with its seconds, as "Last checked" says it.
const clockSecs = (t) => new Date(t).toTimeString().slice(0, 8);
// How to give the endpoint subscription being added its key, and what the last key check found.
export function keyAddPanel(a, w) {
  const path = a.login.folder;
  const kind = a.tool, words = keyFrom(kind);
  const roles = [...(CODES_ON.includes(kind) ? words.codes(a.n) : []),
    ...(REVIEWS_ON.includes(kind) ? [[' Press ', null], ['r', BOLD], [' on it to review with it.', null]] : [])];
  const found = a.checkedAt == null ? null
    : a.key === 'refused' ? `${words.by} refused the key (${a.keyWhy?.replace(new RegExp(`^${words.by} answered `), '') ?? 'not valid'}). Save a new one in the file.`
      : a.key === 'missing' ? (a.exists ? a.keyWhy : 'no file yet.')
        : a.key === 'error' ? `${a.keyWhy}. desk tries again.` : `${words.by} accepted the key.`;
  return [
    '',
    bold(`  Add ${a.n != null ? `#${a.n} ` : ''}${KIND_LABEL[kind]} (${a.label})`),
    '',
    ...stepLines('1', words.from, w),
    ...stepLines('2', [['Save it on its own in this file (press ', null], ['y', BOLD], [' to copy the path):', null]], w),
    { ...segLine([['        ', null], [path, HUE.cyan]]), whole: true },
    ...leadLines('     ', [["Only desk's proxy reads it. desk never shows the key, and workers can't open the file.", GREY]], w),
    ...stepLines('3', [[`Come back here. Within 10 seconds desk checks the key with ${words.by} and adds ${a.label}, unused.`, null], ...roles], w),
    '',
    ...leadLines('  ', [['Claude and Codex sign in from a terminal instead: press 1 or 2 and desk shows the command to paste.', GREY]], w),
    ...leadLines('  ', [[`${a.billed ? `Waiting for a new key in the file: ${words.by} charges for each check of this one.` : 'Checking for the key every 10 seconds.'}${found ? ` Last checked ${clockSecs(a.checkedAt)}: ${found}` : ''}`, GREY]], w),
  ];
}
// A saved endpoint subscription's key checked with its provider: an OpenCode Go key with OpenCode (`go`,
// go-usage.mjs checkGoKey), a Token Pass key with Vercel (`tokenPass`), `scope` asking too whether it is
// Token Pass-scoped, as adding one does. A kind desk reads nothing for is not checked.
export const keyCheck = (s, { scope = false } = {}, go = checkGoKey, tokenPass = checkTokenPassKey) => (s.tool === GO ? go(s)
  : s.tool === TOKEN_PASS ? tokenPass(s, { scope }) : { state: 'error', why: 'desk reads no usage for this kind' });
// Whether the add timer holds off checking the key being added (`a`, desk-q's `adding`) again: its last
// check was refused at a cost (checkTokenPassKey's `billed` scope check, set only once a key was read),
// and the key file's stamp (parse-cache.mjs fileStamp, taken as it was checked) is unchanged, so asking
// again would only pay for the same refusal. A new key in the file is checked.
export const heldCheck = (a) => !!a?.billed && fileStamp(a.login.dir) === a.stamp;
// The saved endpoint subscriptions whose keys desk-q checks (keyCheck): each OpenCode Go and Token Pass one.
export const checkedSubs = () => endpointSubscriptions().filter((s) => s.tool === GO || s.tool === TOKEN_PASS);
// The used-up credit base fix of queue `q` waits for, to start or to go on in its session, as a hold's copy
// (desk-q-model.mjs holdCopy): the limit, its reset where known, and the key that ends the wait, as for a
// Claude limit. null while nothing of it waits for credit.
export function baseCredit(q, now = Date.now()) {
  const bf = q?.base_fix, paused = bf?.running ? baseFixWaits(bf) && bf.usage_paused : bf?.start?.usage_paused;
  if (!paused || !creditAhead(paused, now)) return null;
  return { what: `${limitName(paused.type)} is reached${paused.resets_at == null ? '' : ` and resets ${resetsWhen(paused.resets_at)}`}.`, grey: false, then: 'Press 6 to switch subscription.' };
}
// The hold on ready ticket `t` while its subscription has no credit (pass/credit-waits.mjs), as
// desk-q-model.mjs startHold's, or null.
export function creditHold(t) {
  if (!waitsForCredit(t)) return null;
  const { type, resets_at: at } = t.usage_paused;
  return { kind: 'pass', text: `waits for ${limitName(type)}${at == null ? '' : `, which resets ${resetsWhen(at)}`}` };
}
