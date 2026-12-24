#!/usr/bin/env node
// What only a person can do, across every repo on this computer, as one ranked list of numbered groups:
// each group is one action (a phone session, a round of PR approvals, one message to a colleague) that
// closes every ask in it. The check-in digest carries the list (digest.mjs checkin), and an answer given to
// a group's number is recorded on each of its members.
//
//   ask-groups.mjs list [--json]                  build the list now and print it
//   ask-groups.mjs answer <n> <action> ["<text>"] record one answer on every member of group <n>, as the
//                                                 last list built had it; <action> is one of ANSWERS
//
// The asks are the unblock map's roots that desk may not clear, even after a yes (unblock-view.mjs
// desk_may_act `no`), less any put off or already with a live session, and needs-you's checks after merge
// that need a person, which have no root there. Two asks join where their action code is the same
// (step-acts.mjs), or where both wait on the same other person.
//
// A group keeps its number while it is listed and for KEEP_MS after, so "3" means the same action from one
// day to the next; the list is in order of value, so its numbers need not run in order. The last list is
// kept in <digest dir>/asks.json: { v, at, groups, numbers: { <sig>: { n, seen } }, answered: { <member id>:
// { at, action, text, since } } }. Exits 0, or 11 (show the person) where any member refused the answer.
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, crashShowsPerson } from './batch-state.mjs';
import * as E from './desk-env.mjs';
import { dollars, readLedger, repoName, reservations, utcDay } from './desk-spend.mjs';
import { digestDir, markPage } from './digest.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { collect, run } from './needs-you.mjs';
import { logRecordRun } from './needs-you-records.mjs';
import { itemPr, one } from './needs-you-shared.mjs';
import { actName } from './step-acts.mjs';
import { actionOf, byRank, unblockView } from './unblock-view.mjs';

const VERSION = 1;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const ANSWERS = ['answer', 'resume', 'done', 'approve', 'reject', 'not-now', 'waiting', 'start', 'requeue', 'drop'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// ---- the asks ----------------------------------------------------------------------------------

// Whoever is to open an interactive session, which is the person: designs to render, and tickets no worker
// takes. Any other `session:` is one already working the root.
const OPEN_SESSION = 'session:an interactive session';
const NO_OWNER = ['unassigned', 'owner unknown'];

// What a review said a check after merge needs, as an action code.
const NEEDS = { device: 'phone', staging: 'staging' };
const stepsText = (i) => i.steps.map((s) => one(s.step)).join('; ') || null;
// The one code every step of check `i` has, or null.
function checkAct(i) {
  const acts = new Set(i.steps.map((s) => NEEDS[s.needs] ?? (s.after === 'production' ? 'production' : actionOf(s.step))));
  return acts.size === 1 ? [...acts][0] : null;
}
// The code of map root `x`: a ticket for an interactive session has none there, so what its question asks for.
function rootAct(x) {
  if (x.authority !== OPEN_SESSION) return x.act ?? x.id;
  return x.kind === 'design' ? 'design' : actionOf(x.question) ?? 'session';
}

// Each ask of the map `view`, one per path step of a repo: { sig, act, who, authority, holds_worker,
// startable, closes, since, members }. `who` is null for the person the list is for.
function mapAsks(view) {
  return view.repos.flatMap((r) => r.path.flatMap((s) => {
    const all = s.roots.map((id) => r.roots.find((x) => x.id === id));
    const roots = all.filter((x) => x.desk_may_act === 'no' && !x.dead && (!x.authority.startsWith('session:') || x.authority === OPEN_SESSION));
    if (!roots.length) return [];
    const [first] = roots, mine = first.who === r.me || first.authority === OPEN_SESSION;
    const act = rootAct(first);
    // A step with a put-off root left out frees what its other roots free alone.
    const from = roots.length === all.length ? [s] : roots;
    const keys = (k) => from.flatMap((x) => x.frees[k]).map((key) => `${r.slug}\t${key}`);
    return [{
      // A code about one thing (a base, one ticket) means it in this repo alone.
      sig: !mine ? (NO_OWNER.includes(first.who) ? 'owner' : `other ${first.who}`) : act.includes(':') ? `you ${r.slug} ${act}` : `you ${act}`,
      act, who: mine ? null : first.who, authority: first.authority, holds_worker: from.some((x) => x.holds_worker),
      startable: keys('startable'), closes: keys('closes'), since: roots.map((x) => x.since),
      members: roots.map((x) => ({ id: x.id, kind: x.kind, act, repo: r.slug, batch: x.batch, key: x.key, pr: ['pr', 'epic-pr'].includes(x.kind) ? Number(x.key.replace(/\D/g, '')) : null,
        item: null, since: x.since, what: x.action, detail: one(x.question) || null })),
    }];
  }));
}

// Each check after merge that needs a person, of needs-you's `items` (collect).
const checkAsks = (items) => items.filter((i) => i.kind === 'follow' && i.who !== 'agent').map((i) => {
  const id = `${i.r.slug}\t${i.t.key}`, act = checkAct(i) ?? `check:${id}`, since = isoOf(i.since);
  return { sig: `you ${act}`, act, who: null, authority: 'person:', holds_worker: false, startable: [], closes: [id], since: [since],
    members: [{ id, kind: 'follow', act, repo: i.r.slug, batch: i.r.batch ?? null, key: i.ticket, pr: null, item: i.t.key, since, what: `check ${i.ticket} now it has merged`, detail: stepsText(i) }] };
});

// The tickets needs-you lists together as item `i`, or null for an item of one.
const foldedIn = (i) => i.parked?.map((p) => p.t.key) ?? i.planFirst ?? null;
// needs-you's item for member `m`, whose answer record takes, or null where no item stands for it. Another
// item about the same ticket or PR (a proposal, a link, a copy, a stuck PR's notice) is not it.
function itemFor(m, items) {
  const same = (i) => {
    if (m.item) return i.t.key === m.item;
    if (['follow', 'duplicate'].includes(i.kind) || i.t.key.startsWith('stuck-pr:')) return false;
    if (m.pr) return itemPr(i) === m.pr;
    if (m.kind === 'design') return i.kind === 'artifacts';
    return i.t.key === m.key || i.step === m.key || i.finished === m.key || !!foldedIn(i)?.includes(m.key);
  };
  const found = items.filter((i) => i.r.slug === m.repo && same(i));
  return found.find((i) => (i.r.batch ?? null) === m.batch) ?? found[0] ?? null;
}
// Whether item `i` still asks what member `m` was listed as asking: a ticket may have parked again since.
function asksSame(m, i) {
  if (m.item) return stepsText(i) === m.detail;
  const t = i.parked?.find((p) => p.t.key === m.key)?.t ?? (i.t.key === m.key ? i.t : null);
  return !t || (one(t.park?.question) || null) === m.detail;
}

// The action of item `i` that records answer `verb`, with `words` or none: its own, or for a parked question
// the one its line takes in place of done, answer or approve. Null where it takes none: a check never reads as
// run because of words answered to the group, nor a PR as approved.
const STANDS_FOR = { answer: ['resume'], resume: ['answer'], done: ['resume', 'answer'], approve: ['resume', 'answer'] };
function actionFor(i, verb, words = '') {
  const takes = (i.actions ?? []).map(([a]) => a.split(' ')[0]);
  // Done on a ticket for a session says the person finished it; what they saw goes to its worker instead.
  if (i.kind === 'session' && verb === 'done' && words && !i.t.park?.session_step) return takes.includes('resume') ? 'resume' : null;
  if (takes.includes(verb)) return verb;
  return (['parked', 'triage', 'session'].includes(i.kind) ? STANDS_FOR[verb] ?? [] : []).find((a) => takes.includes(a)) ?? null;
}

// ---- the price of a paid run -------------------------------------------------------------------

// What member `m`'s run last cost, from the spend ledger's settled `rows` (desk-spend.mjs reservations): its
// ticket's own calls on the last day it had any, else the last ticket's of its repo, which `own` says.
function lastCost(rows, m) {
  const here = rows.filter((r) => r.settled != null && repoName(r.repo) === repoName(m.repo));
  const mine = here.filter((r) => r.ticket === m.key), own = mine.length > 0;
  const last = (own ? mine : here).reduce((a, b) => (a && Date.parse(a.settledAt) >= Date.parse(b.settledAt) ? a : b), null);
  if (!last) return null;
  const day = utcDay(last.settledAt);
  return { own, day, ticket: last.ticket, cents: here.filter((r) => r.ticket === last.ticket && utcDay(r.settledAt) === day).reduce((n, r) => n + r.settled, 0) };
}
function priceText(m, c) {
  if (!c) return `${m.key} price unknown, as no cost is recorded`;
  return `${m.key} ${c.cents < 1 ? 'under $0.01' : dollars(c.cents)} (${c.own ? 'its' : `not its own: ${c.ticket}'s`} last recorded cost, ${c.day})`;
}

// ---- the list ----------------------------------------------------------------------------------

// What to do about several asks of one code, the answer that records it, and the words that answer takes.
const SAW = '<what you saw>';
const RECOMMENDED = {
  phone: { what: 'do them in one phone session', verb: 'done', words: SAW },
  staging: { what: 'check them in one session on staging', verb: 'done', words: SAW },
  production: { what: 'look at production once for all of them' },
  approve: { what: 'approve them on GitHub in one go', verb: 'waiting' },
  merge: { what: 'merge them on GitHub in one go' },
  signin: { what: 'sign in to each in one sitting' },
  release: { what: 'let them all start', verb: 'start' },
  requeue: { what: 'send them all back to a worker', verb: 'requeue' },
  drop: { what: 'send them all back to a worker, less any to drop', verb: 'requeue' },
  admit: { what: 'admit them in one go with /desk-admit', verb: null },
  design: { what: 'open one interactive session for all of them' },
  session: { what: 'take each in an interactive session with /desk-ticket', verb: null },
};
// The codes whose step done finds on an open PR (needs-you.mjs prDone); for any other it needs the merge.
const DONE_ON_PR = ['merge', 'undraft', 'conflict', 'shots'];
function recommend(g, items) {
  if (g.sig === 'owner') return 'name who takes each one';
  if (g.who) return `send ${g.who} one message about all of it, then answer not-now`;
  if (g.act === 'priced') return g.costs.every(Boolean) ? 'say yes only if that price is fine, as nothing runs until you do' : 'ask for the price before you say yes';
  const found = g.members.map((m) => itemFor(m, items)).filter(Boolean);
  const said = g.members.length === 1 ? one(found[0]?.contract?.recommendation) : '';
  if (said) return said;
  const { what, verb = 'done', words = '' } = RECOMMENDED[g.act] ?? { what: g.members.length > 1 ? 'do them in one sitting' : 'do it' };
  if (!verb) return what;
  // An answer is named only where every member takes it.
  const takes = (i) => actionFor(i, verb, words) && !(verb === 'done' && i.kind === 'pr' && !DONE_ON_PR.includes(g.act));
  if (found.every(takes)) return `${what}, then answer ${verb}${words ? ` "${words}"` : ''}`;
  return `${what}; ${found.every((i) => i.kind === 'pr') ? 'desk takes each off the list once GitHub shows it' : 'then answer each on its own, as they take different answers'}`;
}

function titleOf(g, label) {
  const names = g.members.map(label).join(', ');
  if (g.sig === 'owner') return `say who takes ${names}`;
  if (g.who) return `ask ${g.who} about ${names}`;
  const [m] = g.members;
  return g.members.length > 1 ? `${actName(g.act) ?? m.what}: ${names}` : `${m.what}${m.detail ? `: ${m.detail}` : ''}`;
}

// The list over the map `view` (unblock-view.mjs) and needs-you's `items`: as asks.json keeps it. `spend` is the
// spend ledger's events, and `last` the list before this one, whose numbers and answers it carries on.
export function buildAsks(view, items = [], { spend = [], last = null, now = Date.now() } = {}) {
  const slugs = view.repos.map((r) => r.slug), names = E.shownNames(slugs), rows = reservations(spend, now);
  const label = (m) => (slugs.length > 1 ? `${m.key} (${names[slugs.indexOf(m.repo)] ?? m.repo})` : m.key);
  const bySig = new Map();
  for (const a of [...mapAsks(view), ...checkAsks(items)]) bySig.set(a.sig, [...(bySig.get(a.sig) ?? []), a]);
  const answered = {};
  const groups = [...bySig.values()].map((asks) => {
    const all = (k) => [...new Set(asks.flatMap((a) => a[k]))];
    const members = asks.flatMap((a) => a.members).map((m) => {
      // An answer stands while the ask is the same one: parked again, it has a new `since`.
      const was = last?.answered?.[m.id];
      if (was?.since !== m.since || !was) return { ...m, label: label(m), answered: null };
      answered[m.id] = was;
      return { ...m, label: label(m), answered: { at: was.at, action: was.action, text: was.text } };
    });
    const g = { sig: asks[0].sig, act: asks[0].act, who: asks[0].who, authority: asks[0].authority, holds_worker: asks.some((a) => a.holds_worker),
      frees: { startable: all('startable'), closes: all('closes') }, since: all('since').filter(Boolean).sort()[0] ?? null, members };
    // By member, as another person's group holds asks of several codes.
    const priced = members.filter((m) => m.act === 'priced'), costs = priced.map((m) => lastCost(rows, m));
    return { ...g, title: titleOf(g, label), price: priced.length ? priced.map((m, i) => priceText(m, costs[i])).join('; ') : null, recommendation: recommend({ ...g, costs }, items) };
  }).sort((a, b) => byRank(a, b) || a.sig.localeCompare(b.sig));

  const numbers = Object.fromEntries(Object.entries(last?.numbers ?? {}).filter(([sig, x]) => bySig.has(sig) || now - Date.parse(x.seen) < KEEP_MS));
  const used = new Set(Object.values(numbers).map((x) => x.n));
  let next = 1;
  for (const g of groups) {
    let n = numbers[g.sig]?.n;
    if (n == null) { while (used.has(next)) next++; n = next; used.add(n); }
    numbers[g.sig] = { n, seen: new Date(now).toISOString() };
  }
  return { v: VERSION, at: new Date(now).toISOString(), groups: groups.map((g) => ({ n: numbers[g.sig].n, ...g })), numbers, answered };
}

// Group `g` as lines: its action, price, worth and recommendation, then what each of several members asks.
export function askLines(g) {
  const worth = [g.frees.closes.length && `clears ${plural(g.frees.closes.length, 'item')}`, g.frees.startable.length && `lets ${plural(g.frees.startable.length, 'ticket')} start`].filter(Boolean).join(' and ');
  const said = (m) => (m.answered ? ` (you answered ${m.answered.action}${m.answered.text ? ` "${one(m.answered.text)}"` : ''} on ${utcDay(m.answered.at)})` : '');
  const stop = (s) => (/[.?!]$/.test(s) ? s : `${s}.`);
  return [`${stop(g.title)}${g.price ? ` Price: ${stop(g.price)}` : ''}${worth ? ` It ${worth}.` : ''} Recommended: ${stop(g.recommendation)}${g.members.length === 1 ? said(g.members[0]) : ''}`,
    ...(g.members.length > 1 ? g.members.map((m) => `${m.label}: ${m.detail ?? m.what}${said(m)}`) : [])];
}

// ---- the kept list -----------------------------------------------------------------------------

const fileIn = (dir) => join(dir, 'asks.json');
const lockIn = (dir) => join(dir, 'asks.lock');
// The last list, or null where none was built. One that cannot be read throws: building over it would
// number every group again.
function readAsks(dir) {
  let text;
  try { text = readFileSync(fileIn(dir), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const last = JSON.parse(text);
  return last?.v === VERSION ? last : null;
}

// The list built now over every configured repo and kept in `dir`, or null with no repo configured.
export function askList({ dir = digestDir(), now = Date.now() } = {}) {
  if (!E.configuredRepos().length) return null;
  const view = unblockView({ now, dir: join(dirname(dir), 'unblock') });
  const { items } = collect({ now, reads: null });
  mkdirSync(dir, { recursive: true });
  return withDirLock(lockIn(dir), () => {
    const asks = buildAsks(view, items, { spend: readLedger(), last: readAsks(dir), now });
    writeJsonAtomic(fileIn(dir), asks);
    return asks;
  });
}

const WORDS = { done: 'Done.', approve: 'Approved.' };

// Records answer `verb` ("<text>") on every member of group `n` of the last list built, as needs-you's record
// does each: { ok, lines }, ok false where any member refused it. An item several members share is recorded
// once, and one that also holds tickets outside the group is not, as the answer was never about those. A
// member no needs-you item stands for is recorded on the list alone, and its line says so, unless its ticket
// still waits on an answer.
export function answerGroup({ n, verb, text = '', dir = digestDir(), now = Date.now() }) {
  const g = readAsks(dir)?.groups.find((x) => x.n === n);
  if (!g) return { ok: false, lines: [`No group ${n} is on the last list, so nothing was recorded. Run list again.`] };
  // Another person's asks are put off in their name, which an item with tickets behind it needs.
  const words = text || (verb === 'not-now' && g.who && g.sig !== 'owner' ? g.who : '');
  const { items, repos } = collect({ now, reads: null });
  const waits = (m) => m.kind === 'ticket' && ['parked', 'failed'].includes(repos.find((r) => r.slug === m.repo && (r.batch ?? null) === (m.batch ?? null))?.q?.tickets?.[m.key]?.state);
  const lines = [], took = {}, recorded = new Map();
  let ok = true;
  const refuse = (m, why) => { ok = false; lines.push(`${m.label}: not recorded, as ${why}`); };
  for (const m of g.members) {
    const i = itemFor(m, items);
    if (!i && waits(m)) { refuse(m, 'needs-you does not list it now, though its ticket still waits. Run list again.'); continue; }
    if (!i) {
      lines.push(`${m.label}: recorded on the ask list. needs-you has no item for it, so no queue was changed.`);
      took[m.id] = m;
      continue;
    }
    if (recorded.has(i)) { if (recorded.get(i)) took[m.id] = m; continue; }
    if (!asksSame(m, i)) { refuse(m, 'it asks something else since this list was built. Run list again.'); continue; }
    const others = m.kind === 'design' ? [] : (foldedIn(i) ?? []).filter((k) => !g.members.some((x) => x.repo === m.repo && x.key === k));
    if (others.length) { refuse(m, `needs-you lists it as one item with ${others.join(', ')}: answer ${i.t.key} there.`); continue; }
    const action = actionFor(i, verb, words);
    if (!action) { refuse(m, `${verb} is not an action for it (${i.actions.map(([a]) => a).join(', ')}).`); continue; }
    const said = words || (action === verb ? '' : WORDS[verb] ?? ''), argv = ['record', i.r.word, i.t.key, action, ...(said ? [said] : [])];
    // needs-you's own command, which catches what it throws, so one member's failure leaves the rest to be recorded.
    const { code, out, err } = run(argv);
    logRecordRun(argv, code, out);
    lines.push(...`${out}${err}`.trimEnd().split('\n'));
    recorded.set(i, code === 0);
    if (code === 0) took[m.id] = m; else ok = false;
  }
  withDirLock(lockIn(dir), () => {
    const kept = readAsks(dir) ?? {}, at = new Date(now).toISOString();
    const answered = { ...kept.answered, ...Object.fromEntries(Object.values(took).map((m) => [m.id, { at, action: verb, text: words, since: m.since }])) };
    writeJsonAtomic(fileIn(dir), { ...kept, answered });
  });
  if (ok) markPage(dir, (l) => l.startsWith(`- [ ] **${n}.** `), `answered ${new Date(now).toISOString()}`);
  return { ok, lines };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  crashShowsPerson();
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'list' && (!rest.length || (rest.length === 1 && rest[0] === '--json'))) {
    const asks = askList();
    if (rest.length) console.log(JSON.stringify(asks, null, 2));
    else if (!asks?.groups.length) console.log('Nothing waits on something only you can do.');
    else for (const g of asks.groups) { const [head, ...more] = askLines(g); console.log([`${g.n}. ${head}`, ...more.map((l) => `   ${l}`)].join('\n')); }
  } else if (cmd === 'answer' && /^\d+$/.test(rest[0] ?? '') && ANSWERS.includes(rest[1])) {
    const res = answerGroup({ n: Number(rest[0]), verb: rest[1], text: rest.slice(2).join(' ').trim() });
    console.log(res.lines.join('\n'));
    if (!res.ok) process.exitCode = EXIT.SHOW_PERSON;
  } else {
    console.error(`usage: ask-groups.mjs list [--json] | ask-groups.mjs answer <n> ${ANSWERS.join('|')} ["<text>"]`);
    process.exitCode = EXIT.SHOW_PERSON;
  }
}
