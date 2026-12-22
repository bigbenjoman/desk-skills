// Whose step a needs-you item is, where it is not the person's: needs-you.mjs lists such an item for
// information, naming its owner, and counts it nowhere (forInfo).
//
//   an approval on a PR the person's own account (§1 GitHub handle) opened   the §4 Code reviewers who did
//                                                                           not open it (GitHub takes no
//                                                                           approval from a PR's author)
//   a step on a ticket assigned to someone else                              that assignee
//   a step needing the credentials of an environment §4 "Environments you    that environment's owner
//   cannot reach" names                                                     (route-step.mjs ownerOf)
//
// What was never read moves nothing: a PR with no author recorded, a ticket with no assignee read and a
// person with no name in §1 leave the step the person's, as does a missing credential no one else has,
// which the item then says. pass/ask-approvals.mjs asks the reviewers on GitHub. This also holds how a
// check's error line reads as asking for an approval (approvalCause).
import { repoConfigValue, repoConfigValues, repoPermission } from './desk-env.mjs';
import { parseHoldNote } from './desk-q-waits.mjs';
import { approvalHand, approvalOnly, peopleLogin } from './feedback-options.mjs';
import { approvalFiles } from './gate.mjs';
import { andList } from './needs-you-contract.mjs';
import { ROLES, envRole, isPerson, nameOf, ownerOf, peopleRows, unsetRow } from './route-step.mjs';

const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
// Repo `slug`'s config value `id`, or null where it names nothing or cannot be read.
const row = (slug, id) => { try { const v = repoConfigValue(slug, id); return unsetRow(v) ? null : String(v).trim(); } catch { return null; } };
const myLogin = (slug) => row(slug, 'github-handle')?.replace(/^@/, '') ?? null;
const myNames = (slug) => ['jira-display-name', 'name'].map((id) => row(slug, id)).filter(Boolean);

// ---- an approval on a PR ---------------------------------------------------------------------------
const FILE_WORDS = [[/(^|\/)migrations?\//, 'a database migration'], [/(^|\/)schema\.(prisma|sql)$/, 'the database schema']];
const fileWords = (f) => FILE_WORDS.find(([re]) => re.test(f))?.[1] ?? `\`${f}\``;
// What a red check's error line asks a person's approval for, a review gate on protected files or over its
// file limit, in the wording of desk's review-gate.mjs or a repo's own gate: { why, then }, the reason and
// what else it says, or null where it names neither cause.
export function approvalCause(line) {
  const s = String(line ?? '');
  if (!/approv/i.test(s)) return null;
  const prot = approvalFiles(s);
  const over = /\*{0,2}(\d+)\*{0,2} changed files, over the (\d+)-file limit/.exec(s);
  if (!prot && !over) return null;
  const { files, more } = prot ?? { files: [], more: 0 };
  const named = [...new Set(files.map(fileWords)), ...(more > 0 ? [`${more} more protected file${more === 1 ? '' : 's'}`] : [])];
  const why = [...(named.length ? [`it changes ${andList(named)}`] : []), ...(over ? [`it has ${over[1]} changed files, over the ${over[2]}-file limit`] : [])].join(', and ');
  const stale = /— and (.+?)'s approval predates/.exec(s)?.[1] ?? /\. ([^.]+?) approved an earlier commit/.exec(s)?.[1];
  return { why, then: stale ? ` ${stale} approved an earlier commit, so it needs approving again.` : '' };
}
// The approval holding an unmerged PR, from why desk-q has it need the person (`w`, prWhy): { cause, names,
// left }, the red checks asking for it and the others holding the PR beside them; null where no check's
// error asks for one, or a reason that is not its checks (nor clean approvals alone: approvalOnly) holds it.
export function approvalAsk(t, w) {
  const held = w.code === 'red' ? w.names : w.code === 'approval' ? []
    : w.code !== 'stuck' ? null : w.stuck.checks.length ? w.stuck.checks.map((c) => c.name) : /^still red/.test(String(w.stuck.why ?? '')) || approvalOnly(t, w.stuck.why) ? [] : null;
  if (!held) return null;
  const asks = (t.pr_status?.checks ?? []).filter((c) => approvalCause(c.error));
  if (!asks.length) return null;
  const names = new Set(asks.map((c) => c.name));
  return { cause: approvalCause(asks[0].error), names, left: held.filter((x) => !names.has(x)) };
}

// Whether the person's own account opened ticket t's PR. Never where the PR's author was not read.
export const ownPr = (slug, t) => same(t?.pr_status?.author, myLogin(slug));

// The people config row `value` names, each { name, login } (login null where none is given), less the
// person (`login`, `names`). In a row that gives logins, words with none are notes, not people.
export function peopleIn(value, { login = null, names = [] } = {}) {
  const all = String(value ?? '').split(/\s*[,;&]\s*|\s+and\s+/i).map((x) => ({ text: x.trim(), login: peopleLogin(x), name: nameOf(x).replace(/^@/, '') })).filter((p) => p.text);
  const people = all.some((p) => p.login) ? all.filter((p) => p.login) : all.filter((p) => /^\p{Lu}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,3}$/u.test(p.name));
  return people.filter((p) => !isPerson(p.text) && !same(p.login, login) && !names.some((n) => same(n, p.name)))
    .map((p) => ({ name: p.name || p.login, login: p.login }));
}
// Who can approve a PR the person opened: §4 Code reviewer's people but the person.
export const reviewersOf = (slug) => peopleIn(row(slug, 'code-reviewer'), { login: myLogin(slug), names: myNames(slug) });

// Whose approval an item asks for: on the person's own PR its reviewers', else the role §4 People gives it
// to, the code reviewer, else the product owner, by name.
export function approverOf(slug, t) {
  if (ownPr(slug, t)) {
    const who = reviewersOf(slug).map((p) => `${p.name}'s`);
    return who.length ? `${who.join(' or ')} approval` : 'approval from someone other than you, who opened it';
  }
  const v = row(slug, 'code-reviewer') ?? row(slug, 'product-owner');
  if (!v) return 'approval from a person with approval rights';
  return isPerson(v) ? 'your approval' : `${nameOf(v) || v}'s approval`;
}

// A merge hold whose reason is an approval of the PR itself, not a sign-off elsewhere.
const HOLD_APPROVAL = /\b(?:code ?owners?|reviewers?)\b.{0,40}\bapprov|\bapproving review\b|\bapproval (?:on|of) (?:the|this|its) PR\b/i;
// What the merge hold in a ticket's merge note wants the PR approved for, or null where it wants no approval.
export function holdApproval(note) {
  const why = one(parseHoldNote(note)?.why);
  return HOLD_APPROVAL.test(why) ? why : null;
}
// The reason of an approval wait, without who approves it.
export const approvalReason = (s) => String(s ?? '').replace(/: a person approves it before desk merges it$/, '');
// What the approval that holds the person's own PR is for, or null: not their PR, or not held by an
// approval alone. `w` is prWhy's.
export function ownApproval(slug, t, w) {
  if (!w || !ownPr(slug, t)) return null;
  const ask = approvalAsk(t, w);
  if (ask) return ask.left.length ? null : ask.cause.why;
  if (w.code === 'approval') return approvalReason(one(w.text));
  const open = w.code === 'hold' && w.checks?.state !== 'failing' && !(t.pr_status?.approvals ?? []).length;
  return open ? holdApproval(t.merge_blocked) : null;
}
// The hand options of an approval item: one for each reviewer of the person's own PR with a GitHub login,
// else the code reviewer's.
export const handOptions = (slug, t) => (ownPr(slug, t) ? reviewersOf(slug).flatMap((p) => approvalHand({ codeReviewer: p.login && `@${p.login}` }))
  : approvalHand({ me: row(slug, 'github-handle'), codeReviewer: row(slug, 'code-reviewer') }));

// Whether desk asked the reviewers of the person's own PR on GitHub (pass/ask-approvals.mjs approval_asked).
function askedText(slug, t) {
  const who = reviewersOf(slug), logins = who.filter((p) => p.login);
  if (!who.length) return 'Config §4 Code reviewer names no one but you, so no one is asked: name another reviewer there with /desk-setup.';
  if (!logins.length) return `§4 Code reviewer gives no GitHub login for ${andList(who.map((p) => p.name))}, so desk cannot ask them: add it with /desk-setup.`;
  const a = t.approval_asked?.pr === t.result?.pr ? t.approval_asked : null;
  if (a && !a.why) return `Desk requested a review from ${andList(a.to.map((l) => `@${l}`))} on GitHub.`;
  if (a) return `Desk's review request was refused (${one(a.why)}): hand asks again.`;
  let perm = 'unread';
  try { perm = repoPermission(slug, 'pr-request-review'); } catch { /* unread: not granted */ }
  return perm === 'yes' ? 'The next pass requests their review on GitHub.' : `Desk has not asked them, as config §3 pr-request-review is "${perm}": hand asks them.`;
}

// ---- who takes a step ------------------------------------------------------------------------------
// Whether `key` is a GitHub issue's, whose assignee is a login and not a name.
const isIssue = (key) => /^issue-\d+$/i.test(String(key ?? ''));
// The `assignee` of ticket `key`, where they are not the person: null too where none was read, or §1 names
// no one to compare.
function otherAssignee(slug, assignee, key) {
  const who = one(assignee), mine = isIssue(key) ? [myLogin(slug)].filter(Boolean) : myNames(slug);
  return who && mine.length && !mine.some((n) => same(n, who)) ? who : null;
}
const peopleOf = (slug) => peopleRows((id) => repoConfigValue(slug, id), (id) => repoConfigValues(slug, id));
// Whether step `text` needs credentials §4 says the person lacks. `opts` is env-access.mjs envsNeeded's.
export const needsAccess = (slug, text, opts) => envRole(text, peopleOf(slug).lacks, opts) != null;

// Who but the person takes a step on ticket `key`, assigned to `assignee`, whose words are `text`: { name, why },
// { none } where it needs credentials no one is named for, or null where it is the person's.
export function ownerOfStep(slug, { key = null, assignee = null, text = '', opts = {} } = {}) {
  const who = otherAssignee(slug, assignee, key);
  if (who) return { name: who, why: `its ticket is assigned to them ${isIssue(key) ? 'on GitHub' : 'in Jira'}` };
  const people = peopleOf(slug), role = envRole(text, people.lacks, opts);
  if (!role) return null;
  const names = myNames(slug), o = ownerOf(role, people, { me: names.at(-1) });
  const lacks = `it needs ${role.replace('-owner', '')} credentials, which config §4 says you do not have`;
  if (o && !names.some((n) => same(n, o.name))) return { name: o.name, why: `${lacks}, and gives to them as ${o.label}` };
  return { none: `${lacks[0].toUpperCase()}${lacks.slice(1)}, and names no one else for: name who has them on the ${ROLES[role]} row with /desk-setup.` };
}
// Who but the person takes step ticket `key`, from what the tickets waiting on it ([batch, ticket] pairs)
// last read of it: its assignee, the pass's read before triage's, and its summary.
export function stepOwner(slug, waits, key, triageOf) {
  const read = waits.map(([b, t]) => ({ now: (Array.isArray(t?.outside_blockers) ? t.outside_blockers : []).find((x) => x?.key === key),
    then: (triageOf(b, t?.key)?.blockers ?? []).find((x) => x?.key === key) }));
  const last = [...read.map((x) => x.now), ...read.map((x) => x.then)].find((x) => x?.assignee !== undefined);
  return ownerOfStep(slug, { key, assignee: last?.assignee, text: read.map((x) => x.then?.summary).find(Boolean) ?? '' });
}
// Steps `keys` as desk-q names them: "your step A-1, A-2", or each by its owner (`owner(key)`, a name) where one is not yours.
export function stepWords(keys, owner = () => null) {
  const named = keys.map((k) => [k, owner(k)]);
  return named.some(([, o]) => o) ? named.map(([k, o]) => `${o ? `${o}'s` : 'your'} step ${k}`).join(', ') : `your step ${keys.join(', ')}`;
}
// (key) -> the name of who but the person takes step `key` that ticket `t` waits on, or null, from `t` and
// its triage record `rec`.
export const stepNamer = (slug, t, rec) => (key) => stepOwner(slug, [[null, t]], key, () => rec)?.name ?? null;
// What holds ticket t's merge, from its merge_after keys by kind (`m`, batches.mjs mergeAfterKinds), for the
// pass's lines: { steps, admit, order, words, cause }. A ticket in no batch that someone else takes is their
// step, never one to admit; `words` names the steps and the tickets left to admit beside them, and `cause`
// whether any of either is the person's (pass/causes.mjs).
export function mergeSteps(slug, t, rec, m) {
  const own = stepNamer(slug, t, rec);
  const steps = [...m.steps, ...m.admit.filter((k) => own(k))], admit = m.admit.filter((k) => !own(k));
  const toAdmit = admit.map((k) => `${k} (in no batch, so nothing builds it: admit it with /desk-admit ${k})`);
  return { steps, admit, order: [...m.order, ...m.gate], words: [stepWords(steps, own), ...toAdmit].join(' and '), cause: !admit.length && steps.every(own) ? 'others-step' : 'step' };
}

// Item `item` handed to owner `o` (ownerOfStep's): for information, its need saying whose it is and why, with
// no action recommended to the person. `rawNeed` keeps the need it is put off by. One no one is named for
// stays the person's, and its note says so.
const ended = (s) => (/[.?!]["”)]?$/.test(s) ? s : `${s}.`);
export function handItem(item, o) {
  if (!o) return item;
  if (o.none) return { ...item, note: [item.note, o.none].filter(Boolean).join(' ') };
  return { ...item, fyi: true, theirs: true, owner: o.name, rawNeed: item.rawNeed ?? item.need, need: `${ended(item.need)} ${o.said ?? `This is ${o.name}'s step, not yours: ${o.why}.`}`,
    actions: item.actions.map(([name, why, note]) => (note ?? why ? [name, null, note ?? why] : [name])) };
}

// The kinds of ticket item whose step an assignee takes, and those whose words can name credentials. The
// rest (a stopped worker, a busy worktree, a held start) are what the person does to their own queue.
export const HANDED_KINDS = ['pr', 'parked', 'session', 'spine', 'triage'];
// Ticket t's item, handed to whoever takes its step. A write awaiting the person's approval, a route
// drafted for them, a live outage and a read queued for their session stay theirs, as does a park on their own config
// (`mine()`). `w` is prWhy's for a PR, `text` a park's words, `assignee` the ticket's as triage read it.
export function handed(r, t, item, { w = null, assignee = null, text = '', mine = () => false } = {}) {
  if (ownApproval(r.slug, t, w)) {
    const who = reviewersOf(r.slug).map((p) => p.name);
    return handItem(item, { name: who.length ? andList(who) : null, said: `It is not yours to approve: your account opened the PR. ${askedText(r.slug, t)}` });
  }
  if (item.queued || t.park?.approve || t.park?.route || /^\s*production broken\b/i.test(text) || t.pr_status?.state === 'CLOSED') return item;
  // A draft whose evidence run needs one fix for the whole repo (pass/evidence-failures.mjs) asks for that fix, not for a step on t.
  if (t.pr_status?.isDraft === true && t.undraft?.repo_step) return item;
  const step = w ? [w.code === 'hold' ? w.why : '', ...(w.stuck?.outside ?? []).map((c) => c.command)].filter(Boolean).join('; ') : text;
  const o = ownerOfStep(r.slug, { key: t.key, assignee, text: step });
  return o && !mine() ? handItem(item, o) : item;
}
// Ticket t's PR handed as its needs-you item would be, `w` standing in for prWhy's, `rec` its triage record.
const handedPr = (slug, t, rec, w) => handed({ slug }, t, { need: '', actions: [] }, { w, assignee: rec?.assignee });
// The cause (pass/causes.mjs) of a pass line putting ticket t's PR to the person: another's step, as { cause,
// who }, where its item would be handed to them. `stuck` is a stuck fix call's { why, checks }.
export function prCause(slug, t, rec, stuck = null) {
  if (!slug) return 'step';
  const checks = stuck?.checks ?? [], w = stuck ? { code: 'stuck', stuck: { why: stuck.why, checks, outside: checks.filter((c) => c.command) } } : {};
  const i = handedPr(slug, t, rec, w);
  return i.theirs ? { cause: 'others-step', who: i.owner ?? 'someone else' } : 'step';
}
// What a green PR under merge hold note `hold` waits on, where it is not the person's merge: { theirs } where
// its step is someone else's, { ask } where it wants an approval of the person's own PR and desk has no record
// of a review asked for, else null. `t` is its ticket and `rec` that ticket's triage record; `ticketless` is
// instead the record of a PR no ticket owns, which is under the person's account (pass/ticketless-prs.mjs).
export function heldWait(slug, { hold, t = null, rec = null, ticketless = null }) {
  if (t) return handedPr(slug, t, rec, { code: 'hold', why: parseHoldNote(hold)?.why }).theirs ? { theirs: true } : null;
  if (!ticketless || !holdApproval(hold)) return null;
  if (ticketless.waiting_on?.length) return { theirs: true };
  const who = reviewersOf(slug).map((p) => p.name);
  return { ask: `its approval, which you cannot give, as your account opened it: ${who.length ? `ask ${who.join(' or ')} to review it` : 'name another reviewer in config §4 Code reviewer with /desk-setup and ask them'}` };
}
// The keys of the parks among `tickets` that are another person's step (`isTheirs(t)`), less those answered
// since they parked (`answered(t)`): an answer is acted on whoever's step it was.
export const theirParks = (tickets, isTheirs, answered) => new Set(tickets.filter((t) => t.state === 'parked' && isTheirs(t) && !(t.park?.since && answered(t))).map((t) => t.key));
