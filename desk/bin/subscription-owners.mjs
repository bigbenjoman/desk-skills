// Whose each subscription on this computer is, for the Usage & costs reads (desk-ui.mjs, desk-ui-events.mjs).
// The subscriptions file lists every login here and names no owner. An owner's Models snapshot
// (models-store.mjs) does, by the subscriptions it entitles its routes to, so a subscription another owner's
// snapshot names, and the one this computer reads for (models-owner.mjs sessionOwner) does not, is
// restricted: its number and kind are said, and nothing else of it. Logins of one account are judged together,
// as they spend one allowance. One no snapshot names is not restricted, as a login just added is in none yet.
// Where another owner's snapshot cannot be read, whose the rest are cannot be told, so every one the session's
// own snapshot does not name is restricted.
// A login the file does not list (its row cannot be read, or was deleted or removed) is judged by its folder and
// account too, as desk finds a signed-in folder again under the folder's own name, which its row need not have had.
// While another owner's snapshot names a login of that kind the file does not list, any login of that kind your own
// snapshot does not name may be it or share its account, whether listed, found or removed: a write lists the ones desk
// found, and moves a login to the Removed table, which keeps no account.
import * as E from './desk-env.mjs';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { claudeLogins } from './claude-logins.mjs';
import { codexLogins } from './codex-usage.mjs';
import { defaultLogin, GO, goKeyPath, goRow, KIND_LABEL, login, loginAccount, loginLabelOf, loginsFolder, numbered, readSubscriptions, sameAccount, subscriptionPools, withBenchGo } from './logins.mjs';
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
// `default` is desk's own word, not a name, for a tool's own folder the file does not list.
const wordsOf = (s) => (!s.dir ? [s.name] : [s.name === 'default' && s.source !== 'file' ? null : s.name, s.account, loginAccount(s).email, s.tool === 'codex' ? loginLabelOf(s) : null]).filter(Boolean).map((w) => w.toLowerCase());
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

// The login of `kind` in folder `dir` (an OpenCode Go one's key file) under a name the file does not list.
const unfiled = (kind, name, dir) => (kind === GO ? goRow({ name, dir, source: 'found' }) : login({ tool: kind, name, folder: dir, rule: null, source: 'found' }));

// Each listed subscription's allowance and whether it is another owner's.
//   -> { restricted(kind, name): of a listed one, hides(kind, name, folder): of one desk shows, listed or found by
//        its folder (`folder` as its row gives it, or none), reaches(kind, name): whether a desk-env command given
//        `name` acts on a restricted one, onTheirs(kind, dir): whether the sign-in in folder `dir` is on the account
//        of one that is or may be another owner's, numbered(n): whether subscription #n is restricted, or for no
//        number whether a found one is, pool(kind, name): the number of the first login on its account, names(text): whether a text names
//        a restricted one, or while whose every login is cannot be told, none of yours, mayName(text): whether it
//        could name one, by a word a login of yours of another kind has too, or by quoting a row of the file that
//        cannot be read and is not known to be yours }
// `subs` is the file as readSubscriptions gives it, which the snapshots are read against; what is judged and numbered
// is what `desk-env subscription list` lists (desk-env.mjs readSubs), the bench's OpenCode Go key with it.
export function subscriptionOwners({ subs: file = readSubscriptions(E.subscriptionsPath()), now = Date.now() } = {}) {
  const benchKey = E.benchGoKeyFile();
  const subs = withBenchGo(file, benchKey);
  const pools = subscriptionPools(subs);
  const { owner } = sessionOwner();
  const others = othersHere();
  const shut = new Set();
  const all = numbered(subs);
  // The bench's row is not listed under its name, which is only its key file's.
  const listed = new Set(all.filter((s) => s.source !== 'bench').map((s) => keyOf(s.tool, s.name)));
  const alone = !!others && !others.length;
  const known = (!alone && owner && namedBy(owner, file, now)) || new Set();
  let unlisted = [], untold = false;
  if (!alone) {
    const theirs = (others ?? []).map((o) => namedBy(o, file, now));
    untold = !others || theirs.includes(null);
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
  // The kinds another owner's snapshot names a login of that the file does not list.
  const unplaced = new Set(unlisted.map((u) => u.tool));
  const namedTheirs = (kind, name) => unlisted.some((u) => u.tool === kind && u.name.toLowerCase() === name.toLowerCase());
  let held = all.filter(isShut);
  // Whether login `s` is or may be another owner's. `named` where its name is one the file gave it, so your snapshot
  // naming it proves it yours: a found folder's name is only the folder's.
  const mayBeTheirs = (s, named = false) => {
    if (alone) return false;
    if (held.some((o) => o.tool === s.tool && sameFolder(o.dir, s.dir))) return true;
    if (known.has(keyOf(s.tool, s.name)) && (named || s.name === 'default' || !unplaced.has(s.tool))) return false;
    if (held.some((o) => o.tool === s.tool && sameAccount(o, s))) return true;
    if (all.some((o) => o !== s && o.tool === s.tool && known.has(keyOf(o.tool, o.name)) && sameAccount(o, s))) return false;
    return untold || unplaced.has(s.tool);
  };
  // Their removed logins are held before the listed ones are judged, as one of those may share a folder or account.
  const removed = subs.removed.map((r) => unfiled(r.tool, r.name, r.dir));
  held = [...held, ...removed.filter((r) => mayBeTheirs(r, true))];
  // A login desk finds itself (a tool's own folder, one under its logins folder, the bench's Go key) is saved by a
  // write as a row like any other, so a row's source never says whose it is. A numbered login your snapshot does not
  // name is judged as a found one is, with every login on its account.
  for (const s of all) {
    if ((s.source === 'file' && known.has(keyOf(s.tool, s.name))) || !mayBeTheirs(s)) continue;
    for (const name of pools.find((p) => p.kind === s.tool && p.names.includes(s.name)).names) shut.add(keyOf(s.tool, name));
  }
  const [theirs, mine] = [all.filter(isShut), all.filter((s) => !isShut(s))];
  held = [...theirs, ...removed.filter((r) => mayBeTheirs(r, true))];
  const found = alone ? [] : [...claudeLogins(), ...codexLogins()].filter((l) => !all.some((s) => s.tool === l.tool && s.dir === l.dir));
  const foundTheirs = found.filter((l) => mayBeTheirs(l)), foundMine = found.filter((l) => !foundTheirs.includes(l));
  const hides = (kind, name, folder = null) => {
    const is = (s) => s.tool === kind && s.name === name && (folder === null || s.folder === folder);
    return !alone && ([...theirs, ...foundTheirs].some(is) || ![...mine, ...foundMine].some(is));
  };
  // The login in folder `dir` is left out, as a new sign-in is found by its folder too.
  const onTheirs = (kind, dir) => [...held, ...foundTheirs].some((o) => o.tool === kind && o.dir !== dir && sameAccount(o, unfiled(kind, 'new', dir)));
  // A name the file does not list is a removed login's, its folder's, or `default`, the tool's own (logins.mjs writeRule).
  const reaches = (kind, name) => {
    if (shut.has(keyOf(kind, name))) return true;
    if (alone || listed.has(keyOf(kind, name))) return false;
    if (namedTheirs(kind, name)) return true;
    const gone = removed.filter((r) => r.tool === kind && r.name === name);
    const dirs = [kind === GO ? goKeyPath(name) : join(loginsFolder(kind), name), ...(kind !== GO && name === 'default' ? [defaultLogin(kind).dir] : [])];
    return gone.some((r) => mayBeTheirs(r, true)) || dirs.some((dir) => existsSync(dir) && !gone.some((r) => r.dir === dir) && mayBeTheirs(unfiled(kind, name, dir)));
  };
  const named = namesAny([...held, ...foundTheirs, ...unlisted], [...mine, ...foundMine], { shared: true });
  const namesTheirs = namesAny([...held, ...foundTheirs, ...unlisted], [...mine, ...foundMine]), namesMine = namesAny([...mine, ...foundMine], []);
  const names = (text) => text != null && (namesTheirs(text) || ((untold || unplaced.size > 0) && !namesMine(text)));
  const yours = [...new Set([...known, ...mine.filter((s) => s.source !== 'bench').map((s) => keyOf(s.tool, s.name))])];
  const isYours = (e) => yours.some((k) => ` ${withKinds(e)} `.split(k).slice(1).some((rest) => /^(?:[\s:,;]|$)/.test(rest)));
  const mayName = (text) => named(text) || (!alone && (String(text ?? '').match(FILE_ERROR) ?? []).some((e) => quotesRow(withKinds(e)) && !isYours(e)));
  return { restricted: (kind, name) => shut.has(keyOf(kind, name)), hides, reaches, onTheirs, numbered: (n) => (n == null ? foundTheirs.length > 0 : theirs.some((s) => s.n === n)),
    pool: (kind, name) => first.get(keyOf(kind, name)) ?? null, names, mayName };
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
  const own = (kind) => json[kind].filter((s) => !owners.hides(kind, s.name, s.folder));
  const claude = own('claude');
  const shut = (r) => (r.on != null && owners.hides('claude', r.on)) || owners.names(r.email) || owners.names(r.off);
  return { ...json, claude, codex: own('codex'), default_email: claude.some((s) => s.is_default && !s.off) ? json.default_email : null,
    repos: json.repos.map((r) => (shut(r) ? { ...r, email: null, on: null, off: null } : r)), waiting: json.waiting.filter((w) => !owners.hides(w.kind, w.name)) };
}

// The snapshot's `usage` (desk-q-json usageJson) without another owner's: their rows of `defaults`, and the Claude
// default's reading where that is theirs. `claude` is the default's row of `subscriptions`, null where it cannot be
// told, when nothing is shown.
export function ownUsage(usage, claude, owners) {
  if (!usage) return usage;
  const hide = !owners || claude === null || (claude !== undefined && owners.hides('claude', claude.name, claude.folder));
  return { ...usage, defaults: owners ? usage.defaults.filter((d) => !owners.numbered(d.n)) : [], ...(hide ? { reading: { five_hour: null, seven_day: null, at: null, none: [] }, pct: null } : {}) };
}
