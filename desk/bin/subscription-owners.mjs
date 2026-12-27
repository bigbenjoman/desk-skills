// Whose each subscription on this computer is, for the Usage & costs reads (desk-ui.mjs, desk-ui-events.mjs).
// The subscriptions file lists every login here and names no owner. An owner's Models snapshot
// (models-store.mjs) does, by the subscriptions it entitles its routes to, so a subscription another owner's
// snapshot names, and the one this computer reads for (models-owner.mjs sessionOwner) does not, is
// restricted: its number and kind are said, and nothing else of it. So is one on the account a snapshot of theirs was
// published for, which the snapshot records, as a folder can be signed out or in to another account at any time: a
// login your snapshot names is theirs too while its folder is signed in to their account. One no snapshot names, on
// no account of theirs, is not restricted, as a login just added is in none yet.
// Where another owner's snapshot cannot be read, whose the rest are cannot be told, so every one the session's
// own snapshot neither names nor records the account of is restricted.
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
import { ENDPOINTS, isEndpointKind } from './endpoint-subscriptions.mjs';
import { defaultLogin, GO, goRow, keyPath, KIND_LABEL, KINDS, login, loginAccount, loginLabelOf, loginsFolder, numbered, readSubscriptions, subscriptionPools, toolDefault, withBenchGo } from './logins.mjs';
import { vendorKind } from './machine.mjs';
import { othersHere, sessionOwner } from './models-owner.mjs';
import { accountHash, claimsOf } from './models-store.mjs';

const keyOf = (kind, name) => `${kind} ${name}`;
export const RESTRICTED_WHY = 'belongs to another owner, so Desk shows none of its figures and changes nothing on it here.';

// What `owners`' snapshots say is theirs, together (models-store.mjs claimsOf), and whether every one could be read.
function claimsBy(owners, opts) {
  const all = owners.map((o) => { try { return claimsOf(o, opts); } catch { return null; } });
  const read = all.filter(Boolean);
  return { names: new Set(read.flatMap((c) => [...c.names])), accounts: new Set(read.flatMap((c) => [...c.accounts])), whole: read.length === all.length };
}

// The accounts login `s` may be on: the one its folder is signed in to now and the one its row pins it to.
const accountsOf = (s) => [...new Set([loginAccount(s).email, s.account?.toLowerCase()].filter(Boolean))];
const shareAccount = (a, b) => a.tool === b.tool && accountsOf(a).some((x) => accountsOf(b).includes(x));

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
const EMAILS = /[^\s@"'`|(),:;<>]+@[^\s@"'`|(),:;<>]+\.[\w-]+/g;
const ROW_WORDS = new RegExp(`"|\\b(?:${KINDS.join('|')}) (?!or\\b)[\\w.-]`);
const quotesRow = (e) => ROW_WORDS.test(e);
const withKinds = (e) => ENDPOINTS.reduce((s, { kind, label }) => s.replaceAll(`${label} row for `, `${kind} `), e);

// The login of `kind` in folder `dir` (an endpoint subscription's key file) under a name the file does not list.
const unfiled = (kind, name, dir) => (isEndpointKind(kind) ? goRow({ kind, name, dir, source: 'found' }) : login({ tool: kind, name, folder: dir, rule: null, source: 'found' }));

// Each listed subscription's allowance and whether it is another owner's.
//   -> { restricted(kind, name): of a listed one, or one no longer listed, yourAccount(email): whether an account is
//        known to be yours, hides(kind, name, folder): of one desk shows, listed or found by
//        its folder (`folder` as its row gives it, or none), reaches(kind, name): whether a desk-env command given
//        `name` acts on a restricted one, onTheirs(kind, dir, email): whether the sign-in in folder `dir`, to
//        `email` by its check, is on the account of one that is or may be another owner's, claudeDefaultHidden():
//        whether the file's Claude default is not known to be yours, numbered(n): whether
//        subscription #n is restricted, pool(kind, name): the number of
//        the first login of yours on its account, names(text): whether a text names a restricted one, or while whose every login is cannot be told, none of yours, mayName(text): whether it
//        could name one, by a word a login of yours of another kind has too, or by quoting a row of the file that
//        cannot be read and is not known to be yours }
// `subs` is the file as readSubscriptions gives it, which the snapshots are read against; what is judged and numbered
// is what `desk-env subscription list` lists (desk-env.mjs readSubs), the bench's OpenCode Go key with it.
export function subscriptionOwners({ subs: file = readSubscriptions(E.subscriptionsPath()) } = {}) {
  const benchKey = E.benchGoKeyFile();
  const subs = withBenchGo(file, benchKey);
  const { owner } = sessionOwner();
  const others = othersHere();
  const all = numbered(subs);
  // The bench's row is not listed under its name, which is only its key file's.
  const listed = new Set(all.filter((s) => s.source !== 'bench').map((s) => keyOf(s.tool, s.name)));
  const alone = !!others && !others.length;
  // Routes the daily build made prove no login yours, or one it covered before its owner had a snapshot would stay
  // yours for good. Theirs do count: a login they already cover is not taken from them unasked.
  const own = claimsBy(!alone && owner ? [owner] : [], { built: false }), other = claimsBy(others ?? []);
  const known = own.names, untold = !others || !other.whole;
  const unlisted = [...other.names].filter((k) => !listed.has(k) && !known.has(k)).map((k) => ({ tool: k.slice(0, k.indexOf(' ')), name: k.slice(k.indexOf(' ') + 1) }));
  const at = new Map(all.map((s) => [keyOf(s.tool, s.name), s.n]));
  // The kinds another owner's snapshot names a login of that the file does not list.
  const unplaced = new Set(unlisted.map((u) => u.tool));
  const namedTheirs = (kind, name) => unlisted.some((u) => u.tool === kind && u.name.toLowerCase() === name.toLowerCase());
  // Whose the snapshots record a login's accounts as: another owner's, and yours. Where both, it is another owner's
  // unless your snapshot names the login and records every account of it that theirs does.
  const recorded = (s) => {
    const hashes = accountsOf(s).map((a) => accountHash(s.tool, a)), theirs = hashes.filter((h) => other.accounts.has(h));
    return { theirs: theirs.length > 0, theirsAlone: theirs.some((h) => !own.accounts.has(h)), yours: hashes.some((h) => own.accounts.has(h)) };
  };
  let held = alone ? [] : all.filter((s) => other.names.has(keyOf(s.tool, s.name)) && !known.has(keyOf(s.tool, s.name)));
  // Whether login `s` is or may be another owner's. `named` where its name is one the file gave it, so your snapshot
  // naming it proves it yours: a found folder's name is only the folder's.
  const mayBeTheirs = (s, named = false) => {
    if (alone) return false;
    if (held.some((o) => o.tool === s.tool && sameFolder(o.dir, s.dir))) return true;
    const on = recorded(s);
    if (known.has(keyOf(s.tool, s.name)) && (named || s.name === 'default' || !unplaced.has(s.tool))) return on.theirsAlone;
    if (on.theirs || other.names.has(keyOf(s.tool, s.name))) return true;
    return !on.yours && (untold || unplaced.has(s.tool) || held.some((o) => shareAccount(o, s)));
  };
  // Their removed logins are held before the listed ones are judged, as one of those may share a folder or account.
  const removed = subs.removed.map((r) => unfiled(r.tool, r.name, r.dir));
  held = [...held, ...removed.filter((r) => mayBeTheirs(r, true))];
  // A login desk finds itself (a tool's own folder, one under its logins folder, the bench's Go key) is saved by a
  // write as a row like any other, so a row's source never says whose it is. A numbered login your snapshot does not
  // name is judged as a found one is.
  const theirs = all.filter((s) => mayBeTheirs(s, s.source === 'file')), mine = all.filter((s) => !theirs.includes(s));
  const shut = new Set(theirs.map((s) => keyOf(s.tool, s.name)));
  // An allowance's first login is the first of yours on it: a restricted one shows no figures to stand for it.
  const first = new Map(subscriptionPools(subs).flatMap(({ kind, names }) => {
    const keys = names.map((n) => keyOf(kind, n)).filter((k) => !shut.has(k)), n = Math.min(...keys.map((k) => at.get(k)));
    return keys.map((k) => [k, n]);
  }));
  held = [...theirs, ...removed.filter((r) => mayBeTheirs(r, true))];
  const found = alone ? [] : [...claudeLogins(), ...codexLogins()].filter((l) => !all.some((s) => s.tool === l.tool && s.dir === l.dir));
  const foundTheirs = found.filter((l) => mayBeTheirs(l)), foundMine = found.filter((l) => !foundTheirs.includes(l));
  const hides = (kind, name, folder = null) => {
    const is = (s) => s.tool === kind && s.name === name && (folder === null || s.folder === folder);
    return !alone && ([...theirs, ...foundTheirs].some(is) || ![...mine, ...foundMine].some(is));
  };
  // The login in folder `dir` is left out, as a new sign-in is found by its folder too. Their accounts are read here,
  // not when it is asked, so an earlier reading keeps what it read (ownersOverTime).
  const theirAccounts = [...held, ...foundTheirs].map((o) => ({ tool: o.tool, dir: o.dir, on: accountsOf(o) }));
  const onTheirs = (kind, dir, email = null) => {
    const s = { ...unfiled(kind, 'new', dir), account: email }, on = recorded(s), its = accountsOf(s);
    return on.theirs || (!on.yours && theirAccounts.some((o) => o.tool === s.tool && o.dir !== s.dir && o.on.some((x) => its.includes(x))));
  };
  // A name the file does not list is a removed login's, its folder's, or `default`, the tool's own (logins.mjs writeRule).
  const reaches = (kind, name) => {
    if (shut.has(keyOf(kind, name))) return true;
    if (alone || listed.has(keyOf(kind, name))) return false;
    if (namedTheirs(kind, name)) return true;
    const gone = removed.filter((r) => r.tool === kind && r.name === name);
    const keyed = isEndpointKind(kind);
    const dirs = [keyed ? keyPath(kind, name) : join(loginsFolder(kind), name), ...(!keyed && name === 'default' ? [defaultLogin(kind).dir] : [])];
    return gone.some((r) => mayBeTheirs(r, true)) || dirs.some((dir) => existsSync(dir) && !gone.some((r) => r.dir === dir) && mayBeTheirs(unfiled(kind, name, dir)));
  };
  const named = namesAny([...held, ...foundTheirs, ...unlisted], [...mine, ...foundMine], { shared: true });
  const namesTheirs = namesAny([...held, ...foundTheirs, ...unlisted], [...mine, ...foundMine]), namesMine = namesAny([...mine, ...foundMine], []);
  // An email no login here need be signed in to now, as a repo's pin to one outlives the sign-in: whose the snapshots
  // record it as, of any kind, and whether it is known to be yours.
  const recordedIn = (accounts, email) => KINDS.some((k) => accounts.has(accountHash(k, email.toLowerCase())));
  const yourAccount = (email) => alone || namesMine(email) || (recordedIn(own.accounts, email) && !recordedIn(other.accounts, email));
  const theirEmail = (text) => (String(text ?? '').match(EMAILS) ?? []).some((e) => recordedIn(other.accounts, e) && !yourAccount(e));
  const names = (text) => text != null && (namesTheirs(text) || theirEmail(text) || ((untold || unplaced.size > 0) && !namesMine(text)));
  const yours = [...new Set([...known, ...mine.filter((s) => s.source !== 'bench').map((s) => keyOf(s.tool, s.name))])];
  const isYours = (e) => yours.some((k) => ` ${withKinds(e)} `.split(k).slice(1).some((rest) => /^(?:[\s:,;]|$)/.test(rest)));
  const mayName = (text) => named(text) || theirEmail(text) || (!alone && (String(text ?? '').match(FILE_ERROR) ?? []).some((e) => quotesRow(withKinds(e)) && !isYours(e)));
  // A row read before this one can name a login that has left the file since, whose owner can no longer be told.
  const restricted = (kind, name) => shut.has(keyOf(kind, name)) || (!alone && !at.has(keyOf(kind, name)));
  // The Claude default, whose reading the usage line shows with no name to judge it by (ownUsage). With none, that
  // line reads the server's own folder (desk-q-model usageOf), which no row says is yours.
  const claude = toolDefault(file, 'claude');
  const defaultHidden = !alone && !(claude &&[...mine, ...foundMine].some((s) => s.tool === 'claude' && s.dir === claude.dir));
  // Whether the Claude login of config folder `configDir`, null for the tool's own, is not known to be yours.
  const hidesClaude = (configDir) => !alone && ![...mine, ...foundMine].some((s) => s.tool === 'claude' && (s.configDir ?? null) === configDir);
  return { restricted, yourAccount, hides, hidesClaude, reaches, onTheirs, claudeDefaultHidden: () => defaultHidden, numbered: (n) => theirs.some((s) => s.n === n),
    pool: (kind, name) => first.get(keyOf(kind, name)) ?? null, names, mayName };
}

// subscriptionOwners over an answer that waits on something (a command, OpenCode) between reading a row and sending
// it, while a login can be signed in to another account or a row leave the file. Whose each is is read at the start
// and by each again(), and what any one reading says is another owner's is theirs in the answer, so a row the readings
// disagree on is restricted. Call again() after each wait, before anything read across it is judged.
//   -> { again(): itself, theirs(row): whether a row of `desk-env subscription list --json` is another owner's, by its
//        name or the account it was listed on, pools(rows): Map(n -> the first of those rows on its account that is
//        not theirs), and subscriptionOwners's others, each true of theirs where any one reading says so }
export function ownersOverTime() {
  const read = [];
  const any = (ask) => (...given) => read.some((o) => o[ask](...given));
  const over = { restricted: any('restricted'), hides: any('hides'), hidesClaude: any('hidesClaude'), reaches: any('reaches'), onTheirs: any('onTheirs'), numbered: any('numbered'), names: any('names'), mayName: any('mayName'),
    claudeDefaultHidden: any('claudeDefaultHidden'),
    yourAccount: (email) => read.every((o) => o.yourAccount(email)),
    theirs: (s) => over.restricted(s.kind, s.name) || over.names(s.account),
    // Numbers move when a row leaves the file, so the last reading's only group the rows, which keep their own.
    pools: (rows) => {
      const first = new Map();
      return new Map(rows.map((s) => {
        const pool = over.theirs(s) ? null : read.at(-1).pool(s.kind, s.name);
        if (pool != null && !first.has(pool)) first.set(pool, s.n);
        return [s.n, first.get(pool) ?? s.n];
      }));
    },
    again: () => { read.push(subscriptionOwners()); return over; } };
  return over.again();
}

// The subscriptions file's errors as this owner may read them: one that may name another owner's subscription
// keeps its line number alone.
export const ownErrors = (errors, owners) => errors.map((e) => (owners.mayName(e) ? `${/^line \d+/.exec(e)?.[0] ?? 'a line'}: this row may belong to another owner, so what it says is not shown` : e));

// A subscription row (GET /api/subscriptions) as another owner's reads: its number, its kind and which
// role it is the default of, every other field empty.
export const restrictedRow = (s) => ({ n: s.n, kind: s.kind, name: null, account: null, plan: null, model: null, coding: s.coding === 'default' ? 'default' : null, reviews: s.reviews === 'default' ? 'default' : null,
  coding_repos: [], reviews_repos: [], restricted: true, reading: null, workers: null, limit: null, unusable: null, plan_label: KIND_LABEL[s.kind] ?? s.kind, model_label: 'n/a', pool: s.n });

// A row's usage (desk-q-model subscriptionUsageJson) without another owner's email: the sign-in check behind
// `unusable` is kept a minute, so it can name the account of theirs a folder of yours was signed in to before.
export const ownUnusable = (u, owners) => (u.unusable?.why.includes('@') && owners.names(u.unusable.why) ? { ...u, unusable: { ...u.unusable, why: 'is signed in to another account' } } : u);

// A desk-env command's output ({ exit, stdout, stderr }) as this owner may read it: desk-env names the default or
// the pin a write replaced, so an output naming another owner's subscription is left out. It can name one with no
// kind, as a refusal's list of the logins does, so an output that only may name one is left out too.
const WITHHELD = "Desk's answer names a subscription that belongs to another owner, so it is not shown.\n";
// The file's errors in a refusal are cut one by one (ownErrors), so the line to fix is still named.
export function ownWords(ran, owners) {
  const stderr = String(ran.stderr ?? '').replace(FILE_ERROR, (e) => ownErrors([e], owners)[0]);
  return { ...ran, stdout: owners.mayName(ran.stdout) ? '' : ran.stdout, stderr: owners.mayName(stderr) ? WITHHELD : stderr };
}

// A login a pass's line names (pass-decisions.mjs), { vendor, login }: hidden where it is not known to be yours, as
// one with no name is.
const passHides = (on, owners) => on.login == null || owners.hides(vendorKind(on.vendor) ?? on.vendor, on.login);
// What a ticket does next (next-activity.mjs) without another owner's login: its pool and route keep their vendor. A
// limit's window and reset, and when it was read, are kept only with a pool of yours that the limit is on, as a ticket
// can also wait on the limit of a login that is not its own, which it does not name.
function ownNext(a, owners) {
  const mine = (on) => (on && passHides(on, owners) ? { vendor: on.vendor, login: null } : on);
  const pool = mine(a.pool), limit = pool?.login != null && pool.window != null;
  return { ...a, pool, route: mine(a.route),
    evidence: a.evidence.from === 'usage-reading' && !limit ? { ...a.evidence, at: null } : a.evidence,
    next: a.next?.event === 'usage-reset' && !limit ? { ...a.next, at: null } : a.next };
}

// The snapshot's `subscriptions` (desk-q-json subscriptionsJson) without another owner's: their rows, the waits on
// them, the account each repo on one names, whether it runs there or cannot (off, or a Codex or Go one), and what
// its last passes say of them.
export function ownOnly(json, owners) {
  const own = (kind) => json[kind].filter((s) => !owners.hides(kind, s.name, s.folder));
  const claude = own('claude');
  const shut = (r) => (r.on != null ? owners.hides('claude', r.on) : r.email != null && !owners.yourAccount(r.email)) || owners.names(r.email) || owners.names(r.off);
  return { ...json, claude, codex: own('codex'), default_email: claude.some((s) => s.is_default && !s.off) ? json.default_email : null,
    repos: json.repos.map((r) => ({ ...r, ...(shut(r) ? { email: null, on: null, off: null } : {}), next: r.next.map((a) => ownNext(a, owners)),
      passes: r.passes.map((p) => (p.usage && passHides(p.usage, owners) ? { ...p, usage: null } : p)) })), waiting: json.waiting.filter((w) => !owners.hides(w.kind, w.name)) };
}

// The vendor fallback (fallback-chain.mjs fallbackChain) without another owner's: a vendor that would run on theirs
// keeps that one's number alone, and why it is passed over can name it or its key file, so that is left out with it.
// So is when a limit of theirs resets, Claude's by the login `state.claude_login` says it is on. The folder and key
// file the pass keeps in `state` are for the pass, and the window draws neither. `owners` is null where whose each is
// could not be read, when every vendor's is left out.
export function ownChain(chain, owners) {
  if (!chain) return chain;
  const hidden = new Set([...chain.vendors, ...chain.unused].filter((v) => v.subscription && (!owners || owners.hides(vendorKind(v.vendor), v.subscription.name))).map((v) => v.vendor));
  const why = owners ? 'its subscription belongs to another owner' : 'whose subscription it is could not be read';
  const cut = (v) => ({ ...v, ...(v.subscription && hidden.has(v.vendor) ? { subscription: { n: v.subscription.n, name: null } } : {}),
    ...(v.why != null && (!owners || hidden.has(v.vendor) || owners.mayName(v.why)) ? { why } : {}) });
  const { state } = chain, first = state.hold?.first_back;
  if (!owners || owners.hidesClaude(state.claude_login)) hidden.add('claude');
  return { ...chain, vendors: chain.vendors.map(cut), unused: chain.unused.map(cut), state: { ...state, claude_login: null, pinned: null, skipped: (state.skipped ?? []).map(cut),
    claude_back_at: hidden.has('claude') ? null : state.claude_back_at, ...(first && (!owners || hidden.has(first.vendor)) ? { hold: { ...state.hold, first_back: { ...first, at: null } } } : {}) } };
}

// The snapshot's `usage` (desk-q-json usageJson) without another owner's: their rows of `defaults`, and the Claude
// default's reading where that is theirs. `claude` is the default's row of `subscriptions`, null where it cannot be
// told, when nothing is shown. The usage was read before that row was, so it is another's too where any reading's
// Claude default is (ownersOverTime). A default has no number only where its row left the file meanwhile, so whose
// it was cannot be told.
export function ownUsage(usage, claude, owners) {
  if (!usage) return usage;
  const hide = !owners || claude === null || owners.claudeDefaultHidden() || (claude !== undefined && owners.hides('claude', claude.name, claude.folder));
  return { ...usage, defaults: owners ? usage.defaults.filter((d) => d.n != null && !owners.numbered(d.n)) : [], ...(hide ? { reading: { five_hour: null, seven_day: null, at: null, none: [] }, pct: null } : {}) };
}
