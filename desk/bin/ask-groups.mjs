#!/usr/bin/env node
// What only a person can do, across every repo on this computer, as one ranked list of numbered groups:
// each group is one action (a phone session, a round of PR approvals, one message to a colleague) that
// closes every ask in it. The check-in digest carries the list (digest.mjs checkin), and an answer given to
// a group's number is recorded on each of its members.
//
//   ask-groups.mjs list [--json]                  build the list now and print it
//   ask-groups.mjs answer <n> <action> ["<text>"] record one answer on every member of group <n>, as the
//                                                 last list built had it; <action> is one of ANSWERS
//   ask-groups.mjs answer --seen <seen> <action> ["<text>"]   the same for the group the desk app showed, from a
//                                                 list built now: refused once the group asks anything else, and
//                                                 for an action the app does not offer on it (answersOf)
//   import { inboxAsks } from './ask-groups.mjs'  the groups as the app's Inbox draws them, writing nothing
//
// The asks are the unblock map's roots that desk may not clear, even after a yes (unblock-view.mjs
// desk_may_act `no`), less any put off or already with a live session, and needs-you's checks after merge
// that need a person, which have no root there. Two asks join where their action code is the same
// (step-acts.mjs), or where both wait on the same other person. Beside those:
//   - the candidates a repo's free slot refused on a question only the person settles are one group, which
//     recommends desk's drafts (unblock-backlog.mjs)
//   - a repo's merged tickets with a deploy step still to run are one deploy window (deployStep)
//   - a repo where a production step waits with no session on it, and whose §4 Production owner names no
//     one, is asked who that is, and the answer is written to that row
//   - the open Dependabot PRs desk never merges (dependabot.mjs), and those it tries under the untended rule
//     that wait only for a review a person runs
// Nothing here runs a step: a deploy or a production step is only ever named.
//
// A group keeps its number while it is listed and for KEEP_MS after, so "3" means the same action from one
// day to the next; the list is in order of value, so its numbers need not run in order. The last list is
// kept in <digest dir>/asks.json: { v, at, groups, numbers: { <sig>: { n, seen } }, answered: { <member id>:
// { at, action, text, since, repos } } }. Exits 0, or 11 (show the person) where any member refused the answer.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';
import { EXIT, approveOf, asksApproval, crashShowsPerson, designHold, personStepPark, readQueueSeen } from './batch-state.mjs';
import { bumpLevel, isDependabot, untended, untendedMode } from './dependabot.mjs';
import * as E from './desk-env.mjs';
import { triageOf } from './desk-q-model.mjs';
import { dollars, readLedger, repoName, reservations, utcDay } from './desk-spend.mjs';
import { digestDir, markPage } from './digest.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { envsNeeded } from './env-access.mjs';
import { deployStep } from './follow-steps.mjs';
import { mergeCommand } from './gate.mjs';
import { READS, collect, forSession, heldBehind, itemId, needsText, run } from './needs-you.mjs';
import { pushClaim } from './needs-you-holds.mjs';
import { logRecordRun } from './needs-you-records.mjs';
import { itemPr, one } from './needs-you-shared.mjs';
import { answerable } from './needs-you-waiting.mjs';
import { deadlineOf, expired, putOffFor, readRegister } from './not-now.mjs';
import { UNKNOWN_OWNER, cap, plural } from './page-words.mjs';
import { keptOpenPrs } from './pass/pr-lists.mjs';
import { personName, unsetRow } from './route-step.mjs';
import { actName } from './step-acts.mjs';
import { itemTaker } from './step-owner.mjs';
import { batchItem } from './unblock-asks.mjs';
import { ASK_PREFIX } from './unblock-backlog.mjs';
import { actionOf, askedOf, byRank, unblockView, unreadAsks } from './unblock-view.mjs';

const VERSION = 1;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const ANSWERS = ['answer', 'resume', 'done', 'approve', 'reject', 'not-now', 'waiting', 'start', 'requeue', 'drop'];
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// ---- the asks ----------------------------------------------------------------------------------

// Whoever is to open an interactive session, which is the person: designs to render, and tickets no worker
// takes. Any other `session:` is one already working the root.
const OPEN_SESSION = 'session:an interactive session';
const NO_OWNER = ['unassigned', UNKNOWN_OWNER];

// What a review said a check after merge needs, as an action code.
const NEEDS = { device: 'phone', staging: 'staging' };
const stepsText = (i) => i.steps.map((s) => one(s.step)).join('; ') || null;
const stepAct = (s) => (deployStep(s.step) ? 'deploy' : NEEDS[s.needs] ?? (s.after === 'production' ? 'production' : actionOf(s.step)));
// The one code every step of check `i` has, or null. One with a deploy step is a deploy, as its other steps wait on that.
function checkAct(i) {
  const acts = new Set(i.steps.map(stepAct));
  return acts.has('deploy') ? 'deploy' : acts.size === 1 ? [...acts][0] : null;
}
// Whether step `s` is one on production, by its words, gate or §3 row: a deploy that names staging alone is not.
const onProduction = (s) => envsNeeded(s.step, s).includes('production')
  || (['prod', 'production', 'deploy'].includes(stepAct(s)) && !(deployStep(s.step) && /\bstaging\b/i.test(s.step) && !/\bprod(?:uction)?\b/i.test(s.step)));
// The code of map root `x`: a ticket for an interactive session has none there, so what its question asks for.
function rootAct(x) {
  if (x.authority !== OPEN_SESSION) return x.act ?? x.id;
  return x.kind === 'design' ? 'design' : actionOf(x.question) ?? 'session';
}

// The group of asks of `who`, someone other than the person the list is for.
const othersSig = (who) => (NO_OWNER.includes(who) ? 'owner' : `other ${who}`);

// Each ask of the map `view`, one per path step of a repo and person: { sig, act, who, authority, holds_worker,
// startable, closes, since, members }. `who` is null for the person the list is for. A member's `repos` are where
// needs-you asks about it: its root's own, or for a blocker in no batch each that has a ticket held behind it,
// one ask from each, which buildAsks joins. Its `map` is the repo whose map has it as a root.
function mapAsks(view, items) {
  return view.repos.flatMap((r) => r.path.flatMap((s) => {
    const all = s.roots.map((id) => r.roots.find((x) => x.id === id));
    const act = rootAct(all[0]);
    const readers = designReaders(r.slug, items);
    const members = all.filter((x) => x.desk_may_act === 'no' && !x.dead && (!x.authority.startsWith('session:') || x.authority === OPEN_SESSION)).flatMap((x) => {
      const m = { id: x.id, kind: x.kind, act, map: r.slug, repos: [x.repo ?? r.slug], batch: x.batch, key: x.key, pr: ['pr', 'epic-pr'].includes(x.kind) ? Number(x.key.replace(/\D/g, '')) : null, ticket: x.ticket ?? null,
        item: null, since: x.since, what: x.action, detail: one(x.question) || null };
      // A repo's designs are one root, asked of each person who is to read one, and of no one once all are put off.
      if (x.kind === 'design') {
        const whos = [...new Set(readers.values())], of = (who) => [...readers].filter(([, y]) => y === who).map(([key]) => key).join(', ');
        return whos.map((who) => ({ x, m: { ...m, ...(who && { id: `${m.id} ${who}`, reader: who }), ...(whos.length > 1 && { what: `render the designs of ${of(who)}` }) }, who }));
      }
      const own = itemFor(inEach(m)[0], items);
      if (own && x.kind === 'ticket') m.own_pr = itemPr(own);
      // An approval that came through a session waits on the person's own word, whoever takes the item of its PR.
      return [{ x, m, who: (x.act === 'approve-ticket' ? null : itemTaker(own)) ?? (x.who === r.me || x.authority === OPEN_SESSION ? null : x.who) }];
    });
    return [...new Set(members.map((y) => y.who))].map((who) => {
      const theirs = members.filter((y) => y.who === who), roots = theirs.map((y) => y.x), [first] = roots;
      // Where a root of the step is left out, the others free what each frees alone.
      const from = roots.length === all.length ? [s] : roots;
      const elses = (key) => roots.some((x) => x.kind === 'design') && readers.has(key) && readers.get(key) !== who;
      const keys = (k) => from.flatMap((x) => x.frees[k]).filter((key) => !elses(key)).map((key) => `${r.slug}\t${key}`);
      return {
        // A code about one thing (a base, one ticket) means it in its own repo alone.
        sig: who ? othersSig(who) : act.includes(':') && first.repo ? `you ${first.repo} ${act}` : `you ${act}`,
        act, who, authority: first.authority, holds_worker: from.some((x) => x.holds_worker),
        startable: keys('startable'), closes: keys('closes'), since: roots.map((x) => x.since), members: theirs.map((y) => y.m),
      };
    });
  }));
}

// Each check after merge that needs a person, of needs-you's `items` (collect).
const checkAsks = (items) => items.filter((i) => i.kind === 'follow' && !forSession(i)).map((i) => {
  const id = `${i.r.slug}\t${i.t.key}`, act = checkAct(i) ?? `check:${id}`, since = isoOf(i.since), who = itemTaker(i);
  // Each repo deploys on its own, so a deploy window is one repo's.
  return { sig: who ? othersSig(who) : act === 'deploy' ? `you ${i.r.slug} deploy` : `you ${act}`, act, who, authority: 'person:', holds_worker: false, startable: [], closes: [id], since: [since],
    members: [{ id, kind: 'follow', act, repos: [i.r.slug], batch: i.r.batch ?? null, key: i.ticket, pr: null, item: i.t.key, production: i.steps.some(onProduction), since, what: act === 'deploy' ? `run the deploy steps of ${i.ticket}` : `check ${i.ticket} now it has merged`, detail: stepsText(i) }] };
});

// The question of `i`, an item for the candidates a repo's free slot refused on a topic only the person
// settles (unblock-backlog.mjs), without the reasons and recommendation needs-you prints after it.
const refusedText = (i) => one(i.need.split(` Blocked: ${i.blocked}`)[0]);
// Those items as asks: the item recommends desk's drafts, and answering it lets each ticket it names start. A repo
// has two once one put off comes back beside a later one, each a member of its own in the repo's group. The map has the repo's backlog root only while a slot is free.
const refusedAsks = (view, items) => items.filter((i) => i.kind === 'ask' && i.need.startsWith(ASK_PREFIX) && !i.theirs).map((i) => ({
  sig: `you ${i.r.slug} refused`, act: 'refused', who: null, authority: 'person:', holds_worker: view.repos.some((r) => r.roots.some((x) => x.id === `backlog:${i.r.slug}`)), startable: i.until.map((k) => `${i.r.slug}\t${k}`), closes: [], since: [isoOf(i.since)],
  members: [{ id: `refused:${i.r.slug}:${i.t.key}`, kind: 'refused', act: 'refused', repos: [i.r.slug], batch: i.r.batch ?? null, key: `refused candidates ${i.until.join(', ')}`, pr: null, item: i.t.key, since: isoOf(i.since), what: 'settle what holds the refused candidates', detail: refusedText(i) }],
}));

// An ask of the person about `m`, a member needs-you has no item for: it frees no ticket.
const loneAsk = (sig, m) => ({ sig, act: m.act, who: null, authority: 'person:', holds_worker: false, startable: [], closes: [], since: [m.since], members: [{ batch: null, pr: null, item: null, ...m }] });

// What waits on production in repo `slug` with no session on it: the production members of the person's `asks`
// (a check with any step there), less a ticket a live session holds (`claimed(m)`: the map does not say so), and
// the promotions needs-you lists there. A check a session holds is in neither.
function productionItems(slug, asks, items, claimed) {
  const members = asks.filter((a) => !a.who).flatMap((a) => a.members).filter((m) => (m.production ?? m.act === 'prod') && m.repos.includes(slug) && !claimed(m));
  const promotions = items.filter((i) => i.r.slug === slug && !i.theirs).flatMap((i) => (i.kind === 'promote' ? [`the promotion to ${i.standing.target}`] : i.promotionApprove ? [`promotion PR #${i.promotionApprove}`] : []));
  return [...new Set([...members.map((m) => m.key), ...promotions])];
}
// The one ask of each repo of `slugs` whose production no one is named for (`unowned`) and something waits on.
const ownerAsks = (slugs, asks, items, unowned, claimed = () => false) => slugs.filter(unowned).flatMap((slug) => {
  const waits = productionItems(slug, asks, items, claimed);
  return waits.length ? [loneAsk(`you ${slug} prod-owner`, { id: `prod-owner:${slug}`, kind: 'prod-owner', act: 'prod-owner', repos: [slug], key: 'production', since: null,
    what: `say who owns production in ${slug.replace('__', '/')}`, detail: `${plural(waits.length, 'item')} ${waits.length === 1 ? 'waits' : 'wait'} on it with no session on ${waits.length === 1 ? 'it' : 'them'} (${waits.join(', ')})` })] : [];
});

// The asks about the Dependabot PRs of each repo of `slugs`, `bumps(slug)` being [{ number, title, createdAt, act }].
const bumpAsks = (slugs, bumps) => slugs.flatMap((slug) => bumps(slug).map((p) => loneAsk(`you ${p.act}`, { id: `dependabot:${slug}#${p.number}`, kind: 'dependabot', act: p.act, repos: [slug],
  key: `PR #${p.number}`, pr: p.number, since: p.createdAt ?? null, what: `${p.act === 'bump' ? 'merge or close' : 'review'} Dependabot PR #${p.number}`,
  detail: p.act === 'bump' ? `${one(p.title)} (to merge it, pinned to its head: ${mergeCommand(p.number, E.ghRepoOfSlug(slug))})` : one(p.title) })));
// The members of `asks`, each once: one two repos wait on is asked about in both.
function membersOf(asks) {
  const byId = new Map();
  for (const m of asks.flatMap((a) => a.members)) byId.set(m.id, { ...m, repos: [...new Set([...(byId.get(m.id)?.repos ?? []), ...m.repos])] });
  return [...byId.values()];
}
// Member `m` in each of its repos, as { ...m, repo }: itemFor and asksAbout read one repo's items.
const inEach = (m) => m.repos.map((repo) => ({ ...m, repo }));
// What other items call member `m`: its key, for a PR its ticket's, and the number of the PR it is or has.
const namesOf = (m) => [m.key, m.ticket, (m.pr || m.own_pr) && `#${m.pr || m.own_pr}`].filter(Boolean);

// Ticket `key` out of an item that lists several (parks on one config row, plan-first work), as an item of its
// own: record takes each by its own key too, which leaves the others alone. Null where `i` does not list it.
function unfolded(i, key) {
  const as = (r, t, kind, verbs) => ({ r, t, kind, actions: verbs.map((v) => [v]) });
  const p = i.parked?.find((x) => x.t.key === key);
  if (p) return as(p.r, p.t, 'parked', ['resume', 'drop', 'not-now']);
  return i.planFirst?.includes(key) ? as(i.r, i.r.q.tickets[key], 'session', ['open', 'drop', 'done', 'not-now']) : null;
}
// The rows of repo `slug`'s tickets parked on a design, each out of an item it shares with others on a config row.
const designRows = (slug, items) => items.filter((i) => i.r.slug === slug).flatMap((i) => (i.kind === 'config' ? i.parked.map((p) => unfolded(i, p.t.key)) : [i])).filter((i) => designHold(i.t.park?.question));
// Who is to read the design of each of repo `slug`'s tickets parked on one, by ticket key: null for the person.
const designReaders = (slug, items) => new Map([...items.filter((i) => i.r.slug === slug && i.kind === 'artifacts').flatMap((i) => i.parked.map((p) => [p.t.key, null])),
  ...designRows(slug, items).map((i) => [i.t.key, itemTaker(i)])]);
// needs-you's item for member `m`, whose answer record takes, or null where no item stands for it. Another
// item about the same ticket or PR (a proposal, a link, a copy, a notice that a PR is stuck or unread) is not it.
function itemFor(m, items) {
  const here = items.filter((i) => i.r.slug === m.repo && (m.item || !(['follow', 'duplicate', 'pr-unread'].includes(i.kind) || i.t.key.startsWith('stuck-pr:'))));
  const pick = (found) => found.find((i) => (i.r.batch ?? null) === m.batch) ?? found[0] ?? null;
  if (m.item) return pick(here.filter((i) => i.t.key === m.item));
  if (m.kind === 'design') return m.reader ? null : pick(here.filter((i) => i.kind === 'artifacts'));
  // The repo's one stall item names the check that has held it longest; any other failing check has none.
  if (m.kind === 'health') return pick(here.filter((i) => i.kind === 'repo-stalled' && (i.putOffNeed === m.id || i.putOffNeed?.startsWith(`${m.id}:held:`))));
  // One routed to someone has that note alone while they have not answered.
  const routed = () => pick(here.filter((i) => i.kind === 'routed' && namesOf(m).includes(i.ticket)));
  if (m.pr) {
    const key = batchItem(m.act), own = pick(here.filter((i) => itemPr(i) === m.pr));
    if (!key) return own ?? pick(here.filter((i) => ownsPr(i, m.pr))) ?? routed();
    // Never its owner's item, which asks for something else. A ticket's PR behind its base asks for the sync itself.
    return (key === 'base-sync' ? own : null) ?? here.find((i) => i.t.key === key && (['reviewer', 'outage-hold'].includes(key) || (i.r.batch ?? null) === m.batch)) ?? null;
  }
  return pick(here.filter((i) => i.t.key === m.key)) ?? pick(here.map((i) => unfolded(i, m.key)).filter(Boolean)) ?? pick(here.filter((i) => isStep(i, m.key))) ?? (m.kind === 'ticket' ? routed() : null);
}
// Whether item `i` asks for the promotion or epic PR `pr` to be moved or approved.
const ownsPr = (i, pr) => [Number(i.promotionOwner), Number(i.promotionApprove)].includes(pr);
// Whether item `i` asks for ticket `key` as the step or finished blocker others wait on, beside any row of its own.
const isStep = (i, key) => i.step === key || i.finished === key;
// Whether item `i` is a ticket held behind blocker `key`, which asks to start without it.
const heldOn = (i, key) => i.lifts === key || !!i.outside?.includes(key);
// Whether item `i` is about blocker `key`: its link or its code, a ticket held behind it, or the note that it was
// routed to someone.
const aboutBlocker = (i, key) => i.blocker === key || i.waitsOn === key || heldOn(i, key) || (i.kind === 'routed' && i.ticket === key);
// Whether item `i` is an ask a session recorded as a wait on member `m`.
const waitAsk = (i, m) => i.kind === 'ask' && !!i.until?.some((k) => namesOf(m).includes(k));
// The items beside its own that member `m` stands for: an ask that waits on it, a ticket's step (isStep), what is
// about a blocker in no batch or a link to remove (aboutBlocker), and each ticket parked on a design that has its
// own row or is in one item with others on a config row, where the same person takes it. { on, left }: those
// answer `verb` ("<words>") is recorded on, and those it does not answer. A not-now puts off all of them, less
// one that also waits on something outside the group (`keys`). Any other answer never reaches a held ticket, which it would start, an
// ask, which has its own words, nor a ticket's row for a design, where done would finish the ticket.
function asksAbout(m, items, keys, verb, words) {
  const off = verb === 'not-now', link = m.kind === 'link', blocker = link || m.kind === 'outside', here = items.filter((i) => i.r.slug === m.repo);
  const own = m.kind === 'ticket' ? itemFor(m, items) : null;
  const all = m.kind === 'design' ? designRows(m.repo, items).filter((i) => itemTaker(i) === (m.reader ?? null))
    : here.filter((i) => waitAsk(i, m) || (blocker && aboutBlocker(i, m.key)) || (m.kind === 'ticket' && i !== own && isStep(i, m.key)));
  // An item about a blocker asks for its link to go, or for its code to land.
  const answers = (i) => (off ? !waitsBeyond(i, keys).length : m.kind !== 'design' && !heldOn(i, m.key) && !waitAsk(i, m) && (!blocker || link === (!!i.blocker && !i.openPr)));
  const on = all.filter((i) => answers(i) && actionFor(i, verb, words));
  return { on, left: all.filter((i) => !on.includes(i)) };
}
// Whether item `i` names member `m` but asks something else: whether to start a ticket without it, to raise its
// priority, to close a copy of it. Never a check after merge, which is an ask of the list itself, nor a stuck
// PR's notice or the plan-first item, which stand beside the ticket's own row. In another repo a tracker's key
// alone names it, as any other key or number means that repo's own.
function asksElse(i, m) {
  if (['follow', 'plan-first'].includes(i.kind) || i.t.key.startsWith('stuck-pr:') || (i.t.key === m.key && i.kind !== 'duplicate')) return false;
  const here = m.repos.includes(i.r.slug), names = namesOf(m).filter((k) => here || E.JIRA_KEY.test(k));
  const named = [i.step, i.finished, i.ticket, i.blocker, i.waitsOn, i.lifts, i.on, i.deadRoot, ...(i.outside ?? []), ...(i.until ?? []), ...(i.openPr?.match(/#\d+/g) ?? [])];
  return named.some((k) => names.includes(k)) || (here && !!m.pr && (itemPr(i) === m.pr || ownsPr(i, m.pr)));
}
// What held ticket or ask `i` waits on that is not in the group (`keys`, namesOf each member).
const waitsBeyond = (i, keys) => (i.outside ?? i.until ?? []).filter((k) => !keys.includes(k));
// Why `verb` for member `m` is not recorded on item `i`.
function whyLeft(m, i, keys, verb) {
  const beyond = waitsBeyond(i, keys);
  if (verb === 'not-now' && beyond.length) return `${i.t.key} also waits on ${beyond.join(', ')}, which this group does not ask about. Put that one off on its own.`;
  if (verb !== 'not-now' && waitAsk(i, m)) return `${i.t.key} waits on ${m.key} but asks something of its own, which ${verb} here does not say. Answer that one on its own.`;
  if (verb !== 'not-now' && heldOn(i, m.key)) return `${i.t.key} is held behind ${m.key} and asks whether to start without it, which ${verb} here does not say. Answer that one on its own.`;
  if (holdsWrite(i)) return `${i.t.key} waits for you to approve the exact text of a write, which ${verb} here does not show. Answer that one on its own.`;
  if (hidesAsk(i)) return `${i.t.key} has an open question desk cannot read now, so ${verb} here would settle one you were not shown. Answer that one on its own.`;
  if (personStepPark(i.t)) return `${i.t.key} is your own step, which no worker takes. Once it is Done in Jira, drop it from the batch on its own.`;
  return `${verb} does not answer ${i.t.key}, which takes ${i.actions.map(([a]) => a).join(', ')}. Answer that one on its own.`;
}
// Whether item `i` still asks what member `m` was listed as asking: a ticket may have parked again since, or
// triage may have left it another question.
function asksSame(m, i) {
  if (m.item) return (m.kind === 'refused' ? refusedText(i) : stepsText(i)) === m.detail;
  return i.t.key !== m.key || (one(askedOf(i.t, triageOf(i.r, i.t.key))) || null) === m.detail;
}
// Whether member `m` is one needs-you lists, so an answer with no item to record on is not recorded at all.
const listed = (m) => ['ticket', 'pr', 'epic-pr', 'follow', 'refused'].includes(m.kind);

// The action of item `i` that records answer `verb`, with `words` or none: its own, or for a parked question
// the one its line takes in place of done, answer or approve. Null where it takes none: a check never reads as
// run because of words answered to the group, nor a PR as approved.
const STANDS_FOR = { answer: ['resume'], resume: ['answer'], done: ['resume', 'answer'], approve: ['resume', 'answer'] };
// Whether item `i` is a park on a write awaiting approval, its text on it or, where the park is incomplete, missing.
// A feature's spine asks for approval in the same words, and takes `approve` as its own answer.
const holdsWrite = (i) => !!approveOf(i.t) || (asksApproval(i.t.park?.question) && !i.actions?.some(([a]) => a === 'approve'));
// Whether item `i` is a ticket with an open question desk cannot read, so no list has shown it (unreadAsks).
const hidesAsk = (i) => (i.t.open_questions ?? 0) > 0 && unreadAsks(i.t, triageOf(i.r, i.t.key)) > 0;
// The answers that put an ask off.
const PUTS_OFF = ['not-now', 'waiting'];
// The answers that never send such a write on, nor settle such a question. Any other is given on the ticket itself.
const SENDS_NOTHING = [...PUTS_OFF, 'drop'];
function actionFor(i, verb, words = '') {
  if (!SENDS_NOTHING.includes(verb) && (holdsWrite(i) || hidesAsk(i))) return null;
  const takes = (i.actions ?? []).map(([a]) => a.split(' ')[0]);
  // Done on a ticket for a session says the person finished it; what they saw goes to its worker instead.
  if (i.kind === 'session' && verb === 'done' && words && !i.t.park?.session_step) return takes.includes('resume') ? 'resume' : null;
  if (takes.includes(verb)) return verb;
  // No worker takes the person's own step back, so no answer stands for sending it to one.
  return (['parked', 'triage', 'session'].includes(i.kind) && !personStepPark(i.t) ? STANDS_FOR[verb] ?? [] : []).find((a) => takes.includes(a)) ?? null;
}

// ---- the price of a paid run -------------------------------------------------------------------

// What member `m`'s run last cost, from the spend ledger's settled `rows` (desk-spend.mjs reservations): its
// ticket's own calls on the last day it had any, else the last ticket's of its repo, which `own` says.
function lastCost(rows, m) {
  const here = rows.filter((r) => r.settled != null && m.repos.some((repo) => repoName(r.repo) === repoName(repo)));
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
// The merge itself, as GitHub's own button never asks whether Codex has read the head.
const ITS_COMMAND = 'with the command given for each, which refuses while Codex has still to read its head';
const RECOMMENDED = {
  phone: { what: 'do them in one phone session', verb: 'done', words: SAW },
  staging: { what: 'check them in one session on staging', verb: 'done', words: SAW },
  production: { what: 'look at production once for all of them' },
  approve: { what: 'approve them on GitHub in one go', verb: 'waiting', words: '<who approves>' },
  chase: { what: 'ask for each review, which must be of the PR\'s latest commit', verb: 'waiting', words: '<whom you asked>' },
  merge: { what: `merge them in one go, ${ITS_COMMAND}` },
  signin: { what: 'sign in to each in one sitting' },
  release: { what: 'let them all start', verb: 'start' },
  requeue: { what: 'send them all back to a worker', verb: 'requeue' },
  drop: { what: 'send them all back to a worker, less any to drop', verb: 'requeue' },
  admit: { what: 'admit them in one go with /desk-admit', verb: null },
  refused: { what: 'answer each question on its ticket, as its needs-you item recommends' },
  design: { what: 'open one interactive session for all of them' },
  session: { what: 'take each in an interactive session with /desk-ticket', verb: null },
  deploy: { what: 'run them all in one deploy window, as desk runs none of them', verb: 'done', words: SAW },
  bump: { what: `read what each one changes, then close it, or merge it ${ITS_COMMAND}`, verb: null },
  'bump-review': { what: 'run /desk-review on each, and the merge driver merges it once that is clean and its checks are green', verb: null },
  'prod-owner': { what: 'answer "me", or the name of who does, which desk keeps as §4 Production owner', verb: null },
};
// The codes whose step done finds on an open PR (needs-you.mjs prDone); for any other it needs the merge.
const DONE_ON_PR = ['merge', 'undraft', 'conflict', 'shots'];
function recommend(g, items) {
  if (g.sig === 'owner') return 'name who takes each one';
  const keys = g.members.flatMap(namesOf), each = g.members.flatMap(inEach);
  if (g.who) return `send ${g.who} one message about all of it${each.some((m) => (listed(m) && !itemFor(m, items)) || asksAbout(m, items, keys, 'not-now').left.length) ? '; then answer each on its own, as needs-you lists what it takes' : ', then answer not-now'}`;
  if (g.act === 'priced') return g.costs.every(Boolean) ? 'say yes only if that price is fine, as nothing runs until you do' : 'ask for the price before you say yes';
  const own = each.map((m) => itemFor(m, items)), found = own.filter(Boolean);
  // A lone member's own item says what it recommends, unless other items stand beside it.
  const beside = each.some((m) => { const { on, left } = asksAbout(m, items, keys, 'not-now'); return on.length || left.length; });
  const said = each.length === 1 && !beside ? one(found[0]?.contract?.recommendation) : '';
  if (said) return said;
  const { what, verb = 'done', words = '' } = RECOMMENDED[g.act] ?? { what: g.members.length > 1 ? 'do them in one sitting' : 'do it' };
  if (!verb) return what;
  // An answer is named only where every member takes it.
  const takes = (i) => actionFor(i, verb, words) && !(verb === 'done' && i.kind === 'pr' && !DONE_ON_PR.includes(g.act));
  const all = !each.some((m, i) => (!own[i] && listed(m)) || asksAbout(m, items, keys, verb, words).left.length);
  if (all && found.every(takes)) return `${what}, then answer ${verb}${words ? ` "${words}"` : ''}`;
  return `${what}; ${all && found.every((i) => i.kind === 'pr') ? 'desk takes each off the list once GitHub shows it' : 'then answer each on its own, as needs-you lists what it takes'}`;
}

const WORDS = { done: 'Done.', approve: 'Approved.' };
// The answers the desk app offers for a whole group, in this order, not-now apart (`put_off`). Dropping a ticket
// is one ticket's, behind a confirm of its own.
const OFFERED = ['done', 'approve', 'waiting', 'answer', 'resume', 'requeue', 'start', 'reject'];
// The codes an approval answers, where no member's own item takes one by that name.
const APPROVALS = ['signoff', 'prod', 'priced'];
// The ones it offers of those on the asks of this list alone, not-now apart: who owns production is a name, a
// Dependabot PR leaves the list once GitHub shows it merged or closed, and a review to chase once it is in.
const LONE_ANSWERS = { 'prod-owner': ['answer'], bump: [], 'bump-review': [], chase: ['waiting'] };
const OWNER_NAME = { verb: 'answer', words: '"me", or the name of who does' };
// Whether `was`, member `m`'s answer, put it off until a time now past. An item has a deadline of its own in the
// not-now register, so this is for a member that has none.
const lapsed = (m, was, now) => PUTS_OFF.includes(was.action) && !m.asked.length && !listed(m) && expired({ deadline: deadlineOf(was.at, putOffFor(was.text).days) }, now);
const holdsOthers = (i) => Math.max(i.behind ?? 0, i.r.q ? heldBehind(i.r, i.t.key) : 0) > 0;
// Which of `verbs` the app offers for group `g`: [{ verb, needs_text, hint }], those every member takes, in
// every repo that asks about it, with nothing beside it left unanswered. `needs_text` where a member's item
// refuses it without words, as it does one that puts off an item others wait behind with no owner named, or its
// recommendation asks for them (`hint`).
function answersOf(g, items, verbs) {
  const keys = g.members.flatMap(namesOf), each = g.members.flatMap(inEach), own = each.map((m) => itemFor(m, items)), found = own.filter(Boolean);
  const { verb: named = 'done', words: hint = '' } = (g.act === 'prod-owner' ? OWNER_NAME : RECOMMENDED[g.act]) ?? {}, lone = LONE_ANSWERS[g.act];
  const out = [];
  for (const verb of verbs) {
    if (lone && verb !== 'not-now' && !lone.includes(verb)) continue;
    // Approving a base push grants every later one in the batch, so it is asked with the repo's name typed.
    if (verb === 'approve' && (found.some((i) => i.kind === 'base-push') || !(APPROVALS.includes(g.act) || found.some((i) => i.actions?.some(([a]) => a === 'approve'))))) continue;
    if (verb === 'done' && found.some((i) => i.kind === 'pr') && !DONE_ON_PR.includes(g.act)) continue;
    // Two names for one answer to a parked question.
    if (verb === 'resume' && out.some((a) => a.verb === 'answer')) continue;
    const owned = PUTS_OFF.includes(verb) && [...found, ...each.flatMap((m) => asksAbout(m, items, keys, verb, '…').on)].some(holdsOthers);
    const asked = owned || found.some((i) => { const a = actionFor(i, verb, '…'); return a && needsText(i, a) && !(a !== verb && WORDS[verb]); });
    const tells = verb === named && hint !== '', needs_text = asked || tells, words = needs_text ? '…' : '';
    if (each.every((m, n) => (own[n] ? actionFor(own[n], verb, words) : !listed(m) || asksAbout(m, items, keys, verb, words).on.length) && !asksAbout(m, items, keys, verb, words).left.length)) {
      out.push({ verb, needs_text, hint: tells ? hint.replace(/^<|>$/g, '') : null });
    }
  }
  return out;
}

// What a group asks, as a code its answer names: another once a member joins or leaves, or asks something else.
const seenOf = (g) => createHash('sha256').update(JSON.stringify([g.sig, g.members.map((m) => [m.id, m.since, m.detail, m.repos])])).digest('hex').slice(0, 16); // cut-ok: a hash

function titleOf(g, label) {
  const names = g.members.map(label).join(', ');
  if (g.sig === 'owner') return `say who takes ${names}`;
  if (g.who) return `ask ${g.who} about ${names}`;
  const [m] = g.members;
  return g.members.length > 1 ? `${actName(g.act) ?? m.what}: ${names}` : `${m.what}${m.detail ? `: ${m.detail}` : ''}`;
}

// The list over the map `view` (unblock-view.mjs) and needs-you's `items`: as asks.json keeps it. `spend` is the
// spend ledger's events, and `last` the list before this one, whose numbers and answers it carries on.
// `unowned(slug)` is whether a repo's §4 Production owner names no one, `claimed(m)` whether a live session
// holds member `m`, and `bumps(slug)` a repo's Dependabot PRs to ask about.
export function buildAsks(view, items = [], { spend = [], last = null, now = Date.now(), unowned = () => false, claimed = () => false, bumps = () => [] } = {}) {
  const slugs = view.repos.map((r) => r.slug), names = E.shownNames(slugs), rows = reservations(spend, now);
  const label = (m) => (slugs.length > 1 ? `${m.key} (${m.repos.map((repo) => names[slugs.indexOf(repo)] ?? repo).join(', ')})` : m.key);
  const bySig = new Map();
  const waiting = [...mapAsks(view, items), ...checkAsks(items)];
  for (const a of [...waiting, ...refusedAsks(view, items), ...ownerAsks(slugs, waiting, items, unowned, claimed), ...bumpAsks(slugs, bumps)]) bySig.set(a.sig, [...(bySig.get(a.sig) ?? []), a]);
  const answered = {};
  const groups = [...bySig.values()].map((asks) => {
    const all = (k) => [...new Set(asks.flatMap((a) => a[k]))];
    const members = membersOf(asks).map((x) => {
      // `asked`: the repos needs-you has an item for it in, so an answer finding none there later is not recorded.
      const hasItem = (y) => { const { on, left } = asksAbout(y, items, [], 'not-now'); return itemFor(y, items) || on.length || left.length; };
      const m = { ...x, asked: inEach(x).filter(hasItem).map((y) => y.repo) };
      // An answer stands while the ask is the same one: parked again, it has a new `since`, and a repo that has
      // come to wait on it since the answer has an item of its own the answer never reached.
      const was = last?.answered?.[m.id];
      if (!was || lapsed(m, was, now) || was.since !== m.since || !m.repos.every((repo) => was.repos.includes(repo))) return { ...m, label: label(m), answered: null };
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
const viewDir = (dir) => join(dirname(dir), 'unblock');
// The last list, or null where none was built. One that cannot be read throws: building over it would
// number every group again.
function readAsks(dir) {
  let text;
  try { text = readFileSync(fileIn(dir), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const last = JSON.parse(text);
  return last?.v === VERSION ? last : null;
}

const rowOf = (slug, id) => { try { return E.repoConfigValue(slug, id); } catch { return null; } };
const ownerUnset = (slug) => unsetRow(rowOf(slug, 'production-owner'));
// Whether a live session holds member `m`, a parked ticket.
function heldBySession(m) {
  if (m.kind !== 'ticket') return false;
  const [slug] = m.repos, { queue, state } = E.batchPaths(slug, m.batch);
  try { return pushClaim({ slug, stateDir: state }, readQueueSeen(queue), readRegister(state, { write: false }))(m.key) != null; } catch { return false; }
}
// Repo `slug`'s open PRs as its passes last listed them, or, where they keep no list now (a batch at rest) and
// `live` is set, as GitHub has them, under §3 read-others.
function openPrs(slug, now, live) {
  const kept = keptOpenPrs(E.batchPaths(slug).state, rowOf(slug, 'gh-repo'), now);
  if (kept || !live) return kept ?? [];
  try { return E.repoPermissionOrUnset(slug, 'read-others') === 'yes' ? READS.othersPrs({ slug }) : []; } catch { return []; }
}
// What PR `p` waits on a person for, where the merge driver last held it only for want of a clean review at its
// head (merge-driver.sh dependabot_unreviewed), else null. A read of GitHub that names no head takes the
// driver's word.
function reviewAct(slug, p) {
  try {
    const [head, byHand] = readFileSync(join(E.batchPaths(slug).state, 'merge-driver', `unreviewed-${p.number}`), 'utf8').trim().split(' ');
    return p.headRefOid && p.headRefOid !== head ? null : byHand ? 'bump' : 'bump-review';
  } catch { return null; }
}
// Its Dependabot PRs to ask about: `bump`, one desk never merges, or `bump-review`, one the merge driver tries
// under the untended rule and holds for a review, as no worker reviews it.
function dependabotBumps(slug, now, live) {
  const late = untendedMode((id) => rowOf(slug, id)) === 'on';
  return openPrs(slug, now, live).filter((p) => isDependabot(p.author?.login)).flatMap((p) => {
    const act = bumpLevel(p.title) === 'major' ? 'bump' : late && untended(p, now) ? reviewAct(slug, p) : null;
    return act ? [{ number: p.number, title: p.title, createdAt: p.createdAt, act }] : [];
  });
}
// What buildAsks asks about beside the map and needs-you's items, over the repos of `view`. It asks GitHub only
// where `live` is set.
function besideMap(view, now, { live = false } = {}) {
  const found = new Map(view.repos.map((r) => [r.slug, dependabotBumps(r.slug, now, live)]));
  return { unowned: ownerUnset, claimed: heldBySession, bumps: (slug) => found.get(slug) };
}

// The list built now over every configured repo and kept in `dir`, or null with no repo configured.
export function askList({ dir = digestDir(), now = Date.now() } = {}) {
  if (!E.configuredRepos().length) return null;
  const view = unblockView({ now, dir: viewDir(dir) });
  const items = answerable(collect({ now, reads: null }));
  // Read before the lock is taken: it may ask GitHub.
  const beside = besideMap(view, now, { live: true });
  mkdirSync(dir, { recursive: true });
  return withDirLock(lockIn(dir), () => {
    const asks = buildAsks(view, items, { spend: readLedger(), last: readAsks(dir), now, ...beside });
    writeJsonAtomic(fileIn(dir), asks);
    return asks;
  });
}

// The groups the desk app shows, over needs-you's `items` (collect), or null with no repo configured. Writes nothing
// and never asks GitHub, so the list and the check of an answer to it (answerSeen) are built from the same reads.
function appGroups(items, { dir, now }) {
  if (!E.configuredRepos().length) return null;
  const view = unblockView({ now, dir: viewDir(dir), keep: false });
  return buildAsks(view, items, { spend: readLedger(), last: readAsks(dir), now, ...besideMap(view, now) }).groups;
}

// The person's own of those as the app's Inbox draws them, or null: an answer to one names its `seen`.
// -> [{ seen, act, title, tickets, price, recommendation, answers, recommended, put_off, answered, members }]
//   tickets     how many it frees, as the map counts them
//   answers     answersOf's; `recommended` the verb of the one its recommendation names, or null
//   put_off     { needs_owner } where not-now puts off every member, `needs_owner` where it must name who owns it, else null
//   answered    { at, action, text } once every member has its answer, the last given, and none has an item: one still
//               listed still asks, whatever was recorded on it before. Else null
//   members     [{ id, key, label, repos, detail, items, map, answered }]: `repos` the slugs it is asked in, `items`
//               the ids of the list's own items for it, and `map` the slug of the repo whose unblock map has it as
//               a root, null for one with none
export function inboxAsks(items, { dir = digestDir(), now = Date.now() } = {}) {
  return appGroups(items, { dir, now })?.filter((g) => !g.who).map((g) => {
    const [m] = g.members, answers = answersOf(g, items, OFFERED), [off] = answersOf(g, items, ['not-now']), done = g.members.every((x) => x.answered && !x.asked.length);
    return {
      seen: seenOf(g), act: g.act, title: g.members.length > 1 ? `${cap(actName(g.act) ?? m.what)}, ${g.members.length} together` : cap(m.what),
      tickets: new Set([...g.frees.startable, ...g.frees.closes]).size, price: g.price, recommendation: g.recommendation,
      answers, recommended: answers.find((a) => g.recommendation.includes(`then answer ${a.verb}`))?.verb ?? null, put_off: off ? { needs_owner: off.needs_text } : null,
      answered: done ? g.members.map((x) => x.answered).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] : null,
      members: g.members.map((x) => ({ id: x.id, key: x.key, label: x.label, repos: x.repos, detail: x.detail ?? x.what, items: inEach(x).map((y) => itemFor(y, items)).filter(Boolean).map(itemId),
        map: x.map ?? null, answered: x.answered })),
    };
  }) ?? null;
}

// answerGroup for the group whose code the app was given, `seen`, over a list built now.
export function answerSeen({ seen, verb, text = '', dir = digestDir(), now = Date.now() }) {
  const items = answerable(collect({ now, reads: null })), g = appGroups(items, { dir, now })?.find((x) => seenOf(x) === seen);
  if (!g) return { ok: false, lines: ['What this group asks has changed since it was shown, so nothing was recorded. Read it again, then answer it.'] };
  const offered = answersOf(g, items, [verb])[0];
  if (!offered || !(OFFERED.includes(verb) || verb === 'not-now')) return { ok: false, lines: [`${verb} does not answer every part of this group, so nothing was recorded. Answer each one on its own.`] };
  if (offered.needs_text && !text) return { ok: false, lines: [`${verb} needs words to go with it, so nothing was recorded.`] };
  return answerGroup({ n: g.n, group: g, verb, text, dir, now });
}

// Writes `said` as §4 Production owner of the repo group `g` asks about: { ok, lines }. `me` is the person's name in config §1.
function nameOwner(g, verb, said) {
  const [m] = g.members, [slug] = m.repos;
  const refuse = (why) => ({ ok: false, lines: [`${m.label}: not recorded, as ${why}`] });
  if (verb !== 'answer' || unsetRow(said)) return refuse('it asks who owns production. Answer it with a name, or "me".');
  const name = /^(?:me|myself|i do)\.?$/i.test(said.trim()) ? personName((id) => E.repoConfigValue(slug, id)) : said.trim();
  if (!name) return refuse('config §1 has no name for you. Answer it with your name.');
  try { E.setConfigRow({ config: E.configuredRepos().find((r) => r.slug === slug)?.config, row: 'production-owner', value: name }); } catch (e) { return refuse(`the config could not be written (${one(e.message)}).`); }
  return { ok: true, lines: [`${m.label}: ${name} is now §4 Production owner of ${slug.replace('__', '/')}, and this is not asked again. No production step was run.`] };
}

// Records answer `verb` ("<text>") on every member of group `n` of the last list built, as needs-you's record
// does each: { ok, lines }, ok false where any member refused it. An item several members share is recorded
// once. A member needs-you had no item for when the list was built (a blocker in no batch, a failing check) is
// recorded on the list alone, and its line says so; one it had an item for, but has none for now, is refused.
// Every other item that names a member but asks something else is named on a line of its own (asksElse). `group` is
// the group itself where the caller has checked it, as a list built since may have more members under its number.
export function answerGroup({ n, group = null, verb, text = '', dir = digestDir(), now = Date.now() }) {
  const g = group ?? readAsks(dir)?.groups.find((x) => x.n === n);
  if (!g) return { ok: false, lines: [`No group ${n} is on the last list, so nothing was recorded. Run list again.`] };
  const mark = () => markPage(dir, (l) => l.startsWith(`- [ ] **${n}.** `), `answered ${new Date(now).toISOString()}`);
  if (g.act === 'prod-owner' && !PUTS_OFF.includes(verb)) {
    const res = nameOwner(g, verb, text);
    if (res.ok) mark();
    return res;
  }
  // Another person's asks are put off in their name, which an item with tickets behind it needs.
  const words = text || (verb === 'not-now' && g.who && g.sig !== 'owner' ? g.who : '');
  const items = answerable(collect({ now, reads: null }));
  const lines = [], took = {}, recorded = new Map(), reached = new Set(), keys = g.members.flatMap(namesOf);
  let ok = true;
  const refuse = (m, why) => { ok = false; lines.push(`${m.label}: not recorded, as ${why}`); };
  // Records `action` on item `i`, once however many members share it. needs-you's own command catches what it
  // throws, so one member's failure leaves the rest to be recorded.
  const recordOn = (i, action) => {
    if (recorded.has(i)) return recorded.get(i);
    const said = words || (action === verb ? '' : WORDS[verb] ?? ''), argv = ['record', i.r.word, i.t.key, action, ...(said ? [said] : [])];
    const { code, out, err } = run(argv);
    logRecordRun(argv, code, out);
    lines.push(...`${out}${err}`.trimEnd().split('\n'));
    recorded.set(i, code === 0);
    if (code !== 0) ok = false;
    return code === 0;
  };
  for (const member of g.members) {
    // In each repo that asks about it: whether all of its items there took the answer, or null with none there.
    const each = inEach(member).map((m) => {
      const i = itemFor(m, items);
      const { on, left } = asksAbout(m, items, keys, verb, words);
      reached.add(i);
      if (!i && !on.length && !left.length) {
        if (!listed(m) && !m.asked.includes(m.repo)) return null;
        refuse(m, 'needs-you has no item for it now. Run list again, and answer it there if it is still listed.');
        return false;
      }
      if (i && !asksSame(m, i)) { refuse(m, 'it asks something else since this list was built. Run list again.'); return false; }
      // Its own item last: done there can take the item of the ticket's step off the list before it is recorded.
      if (i) (actionFor(i, verb, words) ? on : left).push(i);
      for (const x of [...on, ...left]) reached.add(x);
      for (const x of left) refuse(m, whyLeft(m, x, keys, verb));
      return on.map((x) => recordOn(x, actionFor(x, verb, words))).every(Boolean) && !left.length;
    });
    if (each.every((x) => x == null)) lines.push(`${member.label}: recorded on the ask list. needs-you has no item for it, so no queue was changed.`);
    if (!each.includes(false)) took[member.id] = member;
  }
  for (const m of g.members) {
    const rest = items.filter((i) => !reached.has(i) && asksElse(i, m)).map((i) => `${i.r.repo} ${i.t.key}${i.kind === 'duplicate' ? ' (queued twice)' : ''}`);
    if (rest.length) lines.push(`${m.label}: this answer leaves ${rest.join(', ')} on your list, as ${rest.length === 1 ? 'it asks' : 'each asks'} something else. Answer ${rest.length === 1 ? 'it' : 'each'} on its own.`);
  }
  withDirLock(lockIn(dir), () => {
    const kept = readAsks(dir) ?? {}, at = new Date(now).toISOString();
    const answered = { ...kept.answered, ...Object.fromEntries(Object.values(took).map((m) => [m.id, { at, action: verb, text: words, since: m.since, repos: m.repos }])) };
    // The app may answer before any list was kept.
    writeJsonAtomic(fileIn(dir), { v: VERSION, at, groups: [], numbers: {}, ...kept, answered });
  });
  if (ok) mark();
  return { ok, lines };
}

const usage = () => {
  console.error(`usage: ask-groups.mjs list [--json] | ask-groups.mjs answer <n>|--seen <seen> ${ANSWERS.join('|')} ["<text>"]`);
  process.exitCode = EXIT.SHOW_PERSON;
};
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  list(rest) {
    if (rest.length && (rest.length > 1 || rest[0] !== '--json')) return usage();
    const asks = askList();
    if (rest.length) console.log(JSON.stringify(asks, null, 2));
    else if (!asks?.groups.length) console.log('Nothing waits on something only you can do.');
    else for (const g of asks.groups) { const [head, ...more] = askLines(g); console.log([`${g.n}. ${head}`, ...more.map((l) => `   ${l}`)].join('\n')); }
  },
  answer(rest) {
    if (!(/^\d+$/.test(rest[0] ?? '') && ANSWERS.includes(rest[1])) && !(rest[0] === '--seen' && ANSWERS.includes(rest[2]))) return usage();
    const said = (from) => rest.slice(from).join(' ').trim();
    const res = rest[0] === '--seen' ? answerSeen({ seen: rest[1], verb: rest[2], text: said(3) }) : answerGroup({ n: Number(rest[0]), verb: rest[1], text: said(2) });
    console.log(res.lines.join('\n'));
    if (!res.ok) process.exitCode = EXIT.SHOW_PERSON;
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  crashShowsPerson();
  const [cmd, ...rest] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);
}
