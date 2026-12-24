// Whose each subscription on this computer is, for the Usage & costs reads (desk-ui.mjs, desk-ui-events.mjs).
// The subscriptions file lists every login here and names no owner. An owner's Models snapshot
// (models-store.mjs) does, by the subscriptions it entitles its routes to, so a subscription another owner's
// snapshot names, and the one this computer reads for (models-owner.mjs sessionOwner) does not, is
// restricted: its number and kind are said, and nothing else of it. Logins of one account are judged together,
// as they spend one allowance. One no snapshot names is not restricted, as a login just added is in none yet.
// Where another owner's snapshot cannot be read, whose the rest are cannot be told, so every one the session's
// own snapshot does not name is restricted.
import * as E from './desk-env.mjs';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLogin, KIND_LABEL, loginAccount, loginLabelOf, loginsFolder, numbered, readSubscriptions, subscriptionPools } from './logins.mjs';
import { othersHere, sessionOwner } from './models-owner.mjs';
import { readModels } from './models-store.mjs';

const keyOf = (kind, name) => `${kind} ${name}`;
export const RESTRICTED_WHY = 'belongs to another owner, so Desk shows none of its figures and changes nothing on it here.';

// The subscriptions `owner`'s snapshot names, as `<kind> <name>`, or null where it cannot be read.
function namedBy(owner, subs, now) {
  try {
    const s = readModels(owner, { subs, now });
    return s.state === 'unreadable' ? null : new Set(s.pools.flatMap((p) => p.subscriptions));
  } catch { return null; }
}

// Whether two paths are one folder: by the disk, which may ignore case or hold a link.
function sameFolder(a, b) {
  if (a === b) return true;
  try { const [x, y] = [statSync(a), statSync(b)]; return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
}

// What a line of text can call subscription `s`: its name, its label and each account it is recorded on. One an
// owner's snapshot names and the file does not list (its row cannot be read, say) has no folder, and only its name.
const wordsOf = (s) => (!s.dir ? [s.name] : [s.name, s.account, loginAccount(s).email, s.tool === 'codex' ? loginLabelOf(s) : null]).filter(Boolean).map((w) => w.toLowerCase());
// Whether a text names one of `theirs`: by kind and name, or by a word that is not also one of `mine`'s. With
// `shared`, also by a word that is, unless mine's kind comes before it (`codex work`, `codex login "work"`).
function namesAny(theirs, mine, { shared = false } = {}) {
  const kindsBy = (list) => {
    const by = new Map();
    for (const s of list) for (const w of wordsOf(s)) by.set(w, (by.get(w) ?? new Set()).add(s.tool));
    return by;
  };
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const own = kindsBy(mine);
  const words = theirs.map((s) => esc(keyOf(s.tool, s.name)));
  for (const [w, kinds] of kindsBy(theirs)) {
    if (!own.has(w)) { words.push(esc(w)); continue; }
    if (!shared) continue;
    const only = [...own.get(w)].filter((k) => !kinds.has(k)).map(esc);
    words.push(only.length ? `(?<!\\b(?:${only.join('|')}) (?:login )?["\`]?)${esc(w)}` : esc(w));
  }
  if (!words.length) return () => false;
  const any = new RegExp(`(?<![\\w@.-])(?:${words.join('|')})(?![\\w@-]|\\.\\w)`, 'i');
  return (text) => text != null && any.test(String(text));
}

// An error of the subscriptions file (logins.mjs parseSubscriptions: `line <n>: <why>`), and what one quotes of its
// row: a value in quotes, or a subscription's kind and name.
const FILE_ERROR = /\bline \d+: [^\n]*/g;
const quotesRow = (e) => /"|\b(?:claude|codex|opencode-go) (?!or\b)[\w.-]/.test(e);
const withKinds = (e) => e.replaceAll('OpenCode Go row for ', 'opencode-go ');

// Each listed subscription's allowance and whether it is another owner's.
//   -> { restricted(kind, name), reaches(kind, name): whether a desk-env logins command given `name` acts on a
//        restricted one, numbered(n): whether subscription #n is, pool(kind, name): the number of the
//        first login on its account, names(text): whether a text names a restricted one, mayName(text): whether it
//        could name one, by a word a login of yours of another kind has too, or by quoting a row of the file that
//        cannot be read and is not known to be yours }
export function subscriptionOwners({ subs = readSubscriptions(E.subscriptionsPath()), now = Date.now() } = {}) {
  const pools = subscriptionPools(subs);
  const { owner } = sessionOwner();
  const others = othersHere();
  const shut = new Set();
  const all = numbered(subs);
  const listed = new Set(all.map((s) => keyOf(s.tool, s.name)));
  const alone = !!others && !others.length;
  const known = (!alone && owner && namedBy(owner, subs, now)) || new Set();
  let unlisted = [];
  if (!alone) {
    const theirs = (others ?? []).map((o) => namedBy(o, subs, now));
    const untold = !others || theirs.includes(null);
    for (const { kind, names } of pools) {
      const keys = names.map((n) => keyOf(kind, n));
      if (keys.some((k) => known.has(k))) continue;
      if (untold || theirs.some((t) => keys.some((k) => t.has(k)))) keys.forEach((k) => shut.add(k));
    }
    unlisted = [...new Set(theirs.flatMap((t) => [...(t ?? [])]))].filter((k) => !listed.has(k) && !known.has(k))
      .map((k) => ({ tool: k.slice(0, k.indexOf(' ')), name: k.slice(k.indexOf(' ') + 1) }));
  }
  const isShut = (s) => shut.has(keyOf(s.tool, s.name));
  const at = new Map(all.map((s) => [keyOf(s.tool, s.name), s.n]));
  const first = new Map(pools.flatMap(({ kind, names }) => names.map((n) => [keyOf(kind, n), Math.min(...names.map((x) => at.get(keyOf(kind, x))))])));
  const [theirs, mine] = [all.filter(isShut), all.filter((s) => !isShut(s))];
  // A name the file does not list is a removed login's, its folder's, or `default`, the tool's own (logins.mjs writeRule).
  const reaches = (kind, name) => shut.has(keyOf(kind, name)) || (!listed.has(keyOf(kind, name))
    && [...subs.removed.filter((r) => r.tool === kind && r.name === name).map((r) => r.dir), join(loginsFolder(kind), name), ...(name === 'default' ? [defaultLogin(kind).dir] : [])]
      .some((dir) => theirs.some((s) => s.tool === kind && sameFolder(s.dir, dir))));
  const named = namesAny([...theirs, ...unlisted], mine, { shared: true });
  const yours = [...new Set([...known, ...mine.map((s) => keyOf(s.tool, s.name))])];
  const isYours = (e) => yours.some((k) => ` ${withKinds(e)} `.split(k).slice(1).some((rest) => /^(?:[\s:,;]|$)/.test(rest)));
  const mayName = (text) => named(text) || (!alone && (String(text ?? '').match(FILE_ERROR) ?? []).some((e) => quotesRow(withKinds(e)) && !isYours(e)));
  return { restricted: (kind, name) => shut.has(keyOf(kind, name)), reaches, numbered: (n) => theirs.some((s) => s.n === n),
    pool: (kind, name) => first.get(keyOf(kind, name)) ?? null, names: namesAny(theirs, mine), mayName };
}

// The subscriptions file's errors as this owner may read them: one that may name another owner's subscription
// keeps its line number alone.
export const ownErrors = (errors, owners) => errors.map((e) => (owners.mayName(e) ? `${/^line \d+/.exec(e)?.[0] ?? 'a line'}: this row may belong to another owner, so what it says is not shown` : e));

// A subscription row (GET /api/subscriptions) as another owner's reads: its number, its kind and which
// role it is the default of, every other field empty.
export const restrictedRow = (s) => ({ n: s.n, kind: s.kind, name: null, account: null, plan: null, model: null, coding: s.coding === 'default' ? 'default' : null, reviews: s.reviews === 'default' ? 'default' : null,
  coding_repos: [], reviews_repos: [], restricted: true, reading: null, workers: null, limit: null, unusable: null, plan_label: KIND_LABEL[s.kind] ?? s.kind, model_label: 'n/a', pool: s.n });

// A desk-env command's output ({ exit, stdout, stderr }) as this owner may read it: desk-env names the default or
// the pin a write replaced, so an output naming another owner's subscription is left out. It can name one with no
// kind, as a refusal's list of the logins does, so an output that only may name one is left out too.
const WITHHELD = "Desk's answer names a subscription that belongs to another owner, so it is not shown.\n";
// The file's errors in a refusal are cut one by one (ownErrors), so the line to fix is still named.
export function ownWords(ran, owners) {
  const stderr = String(ran.stderr ?? '').replace(FILE_ERROR, (e) => ownErrors([e], owners)[0]);
  return { ...ran, stdout: owners.mayName(ran.stdout) ? '' : ran.stdout, stderr: owners.mayName(stderr) ? WITHHELD : stderr };
}

// The snapshot's `subscriptions` (desk-q-json subscriptionsJson) without another owner's: their rows, the waits on
// them, and the account each repo on one names, whether it runs there or cannot (off, or a Codex or Go one).
export function ownOnly(json, owners) {
  const own = (kind) => json[kind].filter((s) => !owners.restricted(kind, s.name));
  const claude = own('claude');
  const shut = (r) => (r.on != null && owners.restricted('claude', r.on)) || owners.names(r.email) || owners.names(r.off);
  return { ...json, claude, codex: own('codex'), default_email: claude.some((s) => s.is_default && !s.off) ? json.default_email : null,
    repos: json.repos.map((r) => (shut(r) ? { ...r, email: null, on: null, off: null } : r)), waiting: json.waiting.filter((w) => !owners.restricted(w.kind, w.name)) };
}

// The snapshot's `usage` (desk-q-json usageJson) without another owner's: their rows of `defaults`, and the Claude
// default's reading where that is theirs. `claude` is the default's name, null where it cannot be told, when
// nothing is shown.
export function ownUsage(usage, claude, owners) {
  if (!usage) return usage;
  const hide = !owners || claude === null || (claude !== undefined && owners.restricted('claude', claude));
  return { ...usage, defaults: owners ? usage.defaults.filter((d) => !owners.numbered(d.n)) : [], ...(hide ? { reading: { five_hour: null, seven_day: null, at: null, none: [] }, pct: null } : {}) };
}
