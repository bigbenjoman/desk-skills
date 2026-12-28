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
import { promotionHolds } from './batch-state.mjs';
import { ticketIssue } from './closing-keywords.mjs';
import {
  repoConfigCell,
  repoConfigValue,
  repoConfigValues,
  repoPermission,
  repoVerdictLogins,
} from './desk-env.mjs';
import { mergeNote, parseHoldNote, promotionNote, samePr } from './desk-q-merge-holds.mjs';
import { ENV_OWNERS, lackedEnv } from './env-access.mjs';
import {
  approvalHand,
  approvalOnly,
  peopleLogin,
  peopleText,
} from './feedback-options.mjs';
import {
  draftHasGaps,
  measureGapFor,
  measureNeeds,
  personGapsIn,
  stuckFindings,
} from './fix-tries.mjs';
import { approvalFiles, holdWantsApproval, isBot, loginIn } from './gate.mjs';
import { andList } from './needs-you-contract.mjs';
import { one } from './needs-you-shared.mjs';
import { UNKNOWN_OWNER } from './page-words.mjs';
import {
  ROLES,
  envRole,
  isPerson,
  nameOf,
  ownerOf,
  peopleRows,
  unsetRow,
} from './route-step.mjs';

const capital = (s) => s[0].toUpperCase() + s.slice(1);
const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
// Repo `slug`'s config value `id`, or null where it names nothing or cannot be read.
const row = (slug, id) => { try { const v = repoConfigValue(slug, id); return unsetRow(v) ? null : String(v).trim(); } catch { return null; } };
// The same of a §4 People row that can name a GitHub login, which its brackets may hold (peopleText).
export const peopleRow = (slug, id) => { const v = row(slug, id); return v && peopleText(v, () => repoConfigCell(slug, id)); };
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
// A login alone takes the name just before it ("Sam, @sam").
export function peopleIn(value, me = {}) {
  const all = entriesOf(value), named = (p) => !!p && /^\p{Lu}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,3}$/u.test(p.name);
  const people = all.some((p) => p.login) ? all.filter((p) => p.login) : all.filter(named);
  const nameFor = (p, before) => (same(p.name, p.login) && named(before) && !before.login && !isMe(before, me) ? before.name : p.name || p.login);
  return people.filter((p) => !isMe(p, me)).map((p) => ({ name: nameFor(p, all[all.indexOf(p) - 1]), login: p.login }));
}
const entriesOf = (value) => String(value ?? '').split(/\s*[,;&]\s*|\s+(?:and|or|\/|\+)\s+/i).map((x) => ({ text: x.trim(), login: peopleLogin(x), name: nameOf(x).replace(/^@/, '') })).filter((p) => p.text);
// Whether a row's entry `p` is the person: "you", a §1 name or their login.
const isMe = (p, { login = null, names = [] }) => isPerson(p.text) || same(p.login, login) || names.some((n) => same(n, p.name));
// Whom people row `v` of the repo's config names: { me, others }, whether any entry of it is the person, and
// everyone else.
function rowPeople(slug, v) {
  const me = { login: myLogin(slug), names: myNames(slug) };
  return { me: entriesOf(v).some((p) => isMe(p, me)), others: peopleIn(v, me) };
}
// Who can approve a PR the person opened: §4 Code reviewer's people but the person.
export const reviewersOf = (slug) => peopleIn(peopleRow(slug, 'code-reviewer'), { login: myLogin(slug), names: myNames(slug) });

// Whose approval an item asks for: on the person's own PR its reviewers', else the role §4 People gives it
// to, the code reviewer, else the product owner: everyone that row names but the PR's author, the person first.
export function approverOf(slug, t) {
  if (ownPr(slug, t)) {
    const who = reviewersOf(slug).map((p) => `${p.name}'s`);
    return who.length ? `${who.join(' or ')} approval` : 'approval from someone other than you, who opened it';
  }
  const v = approverRow(slug);
  if (!v) return 'approval from a person with approval rights';
  const { me, others } = rowPeople(slug, v);
  const who = [...(me ? ['your'] : []), ...others.filter((p) => !same(p.login, t?.pr_status?.author)).map((p) => `${p.name}'s`)];
  return `${who.length ? who.join(' or ') : `${nameOf(v) || v}'s`} approval`;
}
const approverRow = (slug) => peopleRow(slug, 'code-reviewer') ?? peopleRow(slug, 'product-owner');

// What the merge hold in a ticket's merge note wants the PR approved for, or null where it wants no approval.
export function holdApproval(note) {
  const why = one(parseHoldNote(note)?.why);
  return holdWantsApproval(why) ? why : null;
}
// The merge holds read on ticket t's PR, as notes: the merge driver's, which names one hold and counts the rest,
// and the one the pass chose over every hold but those a desk check clears (new-holds.mjs hold_read). The driver's
// is left out where it names a commit that is not the head (mergeNote). The driver tries no draft, so on one its note is from before and is left out. The pass's is left out where the driver has
// since recorded, at the same commit, that every hold wants only an approval: §4 Merge holds changed between them.
// The pass's write clears merge_blocked_head, and the driver sets it only while the config is as its loop began,
// so one that is set was read under the config of the driver's write, no older than the pass's.
function holdsOn(t) {
  const driver = t.pr_status?.isDraft === true ? null : mergeNote(t), read = samePr(t.hold_read?.pr, t.result?.pr) ? t.hold_read : null;
  const outdated = parseHoldNote(driver) && t.merge_blocked_approval === true && !!read?.head && t.merge_blocked_head === read.head;
  return [driver, outdated ? null : read?.hold].filter((n) => parseHoldNote(n));
}
const beyondApproval = (t) => holdsOn(t).find((n) => !holdApproval(n)) ?? null;
// The hold ticket t's PR is judged by: one that wants more than an approval, else any. null with none.
export const holdNote = (t) => beyondApproval(t) ?? holdsOn(t)[0] ?? null;
// What ticket t's PR wants approving for where approvals are all that its merge holds want, or null. A note that
// counts other holds does not say what they want, so it is that only where the driver recorded, with the note,
// that every hold it counted wants an approval (merge_blocked_approval). The pass's read cannot say so: it is of
// the holds §4 gave when it read the commit.
function approvalHold(t) {
  const held = holdsOn(t), unsaid = t.merge_blocked_approval !== true && held.some((n) => parseHoldNote(n).more);
  return beyondApproval(t) || unsaid ? null : holdApproval(held[0]);
}
// Ticket t with its PR under merge hold note `hold` alone.
const underHold = (t, hold) => ({ ...t, merge_blocked: hold, hold_read: { pr: t.result?.pr, hold } });
export { samePr };
// The reason of an approval wait, without who approves it.
export const approvalReason = (s) => String(s ?? '').replace(/: a person approves it before desk merges it$/, '');
// What the approval that holds the person's own PR is for, or null: not their PR, or not held by an
// approval alone. `w` is prWhy's.
export const ownApproval = (slug, t, w) => (w && ownPr(slug, t) ? approvalAlone(slug, t, w) : null);
// The same, whoever opened the PR.
function approvalAlone(slug, t, w) {
  const ask = approvalAsk(t, w);
  if (ask) return ask.left.length ? null : ask.cause.why;
  if (w.code === 'approval') return approvalReason(one(w.text));
  const reviewers = reviewersOf(slug), settled = approvedBy(t, reviewers) || (t.pr_status?.approvals ?? []).some((a) => !botLogin(slug, a));
  return w.code === 'hold' && w.checks?.state !== 'failing' && !settled ? approvalHold(t) : null;
}
// Whether one of `reviewers` (reviewersOf) approved ticket t's PR at its head.
const approvedBy = (t, reviewers) => (t.pr_status?.approvals ?? []).some((a) => reviewers.some((p) => same(p.login, a)));
// Whether `login` is a bot's: one gate.mjs knows, or the account desk posts its reviews from (§4 Review account).
function botLogin(slug, login) {
  let desk = null;
  try { desk = repoVerdictLogins(slug); } catch { /* unread: gate.mjs's alone */ }
  return isBot({ login }) || loginIn(login, desk);
}
// The hand options of an approval item: one for each reviewer of the person's own PR with a GitHub login,
// else the code reviewer's.
export const handOptions = (slug, t) => (ownPr(slug, t) ? reviewersOf(slug).flatMap((p) => approvalHand({ codeReviewer: p.login && `@${p.login}` }))
  : approvalHand({ me: row(slug, 'github-handle'), codeReviewer: peopleRow(slug, 'code-reviewer') }));

// Config §3 pr-request-review, 'unread' where it cannot be read, which grants nothing.
const mayAsk = (slug) => { try { return repoPermission(slug, 'pr-request-review'); } catch { return 'unread'; } };
// What desk recorded when it asked for a review of ticket t's PR (approval_asked), or null.
const askedOf = (t) => (samePr(t.approval_asked?.pr, t.result?.pr) ? t.approval_asked : null);
// Whether a PR's approval is asked for: by a red check's error line, else the merge driver's note, GitHub's
// review decision or, with no check failing (`red`), merge holds that want the PR approved and nothing else.
const wanted = (t, red) => (t.pr_status.checks ?? []).some((c) => approvalCause(c.error)) || /^approval: /.test(String(mergeNote(t) ?? '')) || (!red && !!approvalHold(t));

// The record of a review of ticket t's PR the person's hand requested from `login` at `at`, as the pass keeps its
// own (approval_asked), with those already asked who have not answered: what they answer is then read the same way.
export function handedAsk(t, login, at) {
  const still = stillAsked(t).map((p) => p.login).filter((l) => !same(l, login));
  return { pr: t.result.pr, head: t.pr_status?.head ?? null, to: [...still, login], at };
}

// GitHub drops a reviewer from the requested list once they submit a review, so a request stands only while
// none of those it asked has submitted one since: one dismissed, one asking for changes, a comment, or an
// approval a push has outdated. One rule for a ticket's PR and the batch's own: both reads of a PR
// (pass/pr-status.mjs statusOfView, keepReview) keep its reviewAnswers, which reviewEnd holds against the request.

// The logins that approved `head`, among `reviews`.
export const headApprovals = (reviews, head) => [...new Set((reviews ?? []).filter((r) => r?.state === 'APPROVED' && r.commit?.oid === head).map((r) => r.author?.login).filter(Boolean))].sort();
// The reviews among `reviews` (gh pr view's, oldest first) of a PR at `head` that can end a request: each
// reviewer's last ruling and their comments' last since it, { by, state, at }, `state` OUTDATED for an approval
// of an earlier commit. A reviewer whose last ruling approves the head has none.
const RULINGS = ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'];
export function reviewAnswers(reviews, head) {
  const last = new Map();
  for (const v of reviews ?? []) {
    const by = v?.author?.login, rules = RULINGS.includes(v?.state);
    if (!by || (!rules && v.state !== 'COMMENTED')) continue;
    const a = { by, state: v.state === 'APPROVED' && v.commit?.oid !== head ? 'OUTDATED' : v.state, at: v.submittedAt ?? null };
    last.set(by, rules ? [a] : [...(last.get(by) ?? []).filter((x) => x.state !== 'COMMENTED'), a]);
  }
  return [...last.values()].filter((as) => as[0].state !== 'APPROVED').flat();
}
// How ticket t's reviewers have answered, so that no request of desk's stands, or null where one does, was
// refused or was never made: { state, by, at }, `by` the logins. A request for changes is named before a comment,
// and either before the two that desk asks again after. A review in the request's own second, or at a time
// unread, came after it. APPROVED, last, is an approval of the head on a PR that still wants one (two are
// needed, or a code owner's), with no one else asked: GitHub waits on nobody. Where desk asked no one, it is
// that only if `reviewers` gave it (approvedBy).
const ASK_AGAIN = ['DISMISSED', 'OUTDATED'];
const askedNow = (t) => { const was = askedOf(t); return was && !was.why ? was.to ?? [] : []; };
// What those desk's request on ticket t's PR asked have answered since it was made.
const answersSince = (t) => (t.pr_status?.answers ?? []).filter((a) => askedNow(t).some((l) => same(l, a.by)) && !(Date.parse(a.at) + 1000 <= Date.parse(askedOf(t).at)));
// Whether the requests GitHub lists, of the logins `on`, can take the place of the one desk kept on ticket t's PR:
// everyone who answered that one is asked again. Else an answer would be lost while another reviewer's is awaited.
export const standsAnew = (t, on) => answersSince(t).every((a) => on.some((l) => same(l, a.by)));
function reviewEnd(t, reviewers = []) {
  const to = askedNow(t), approved = t.pr_status?.approvals ?? [], since = answersSince(t);
  const state = ['CHANGES_REQUESTED', 'COMMENTED', ...ASK_AGAIN].find((s) => since.some((a) => a.state === s));
  const said = since.filter((a) => a.state === state);
  if (state) return { state, by: said.map((a) => `@${a.by}`), at: said.map((a) => a.at).sort().at(-1) };
  return (to.length ? to.every((l) => approved.some((a) => same(l, a))) : approvedBy(t, reviewers)) ? { state: 'APPROVED', by: approved.map((a) => `@${a}`), at: t.pr_status.head } : null;
}
// What the reviewers answered, and with it the person's step where desk asks no one again.
const ENDS = {
  CHANGES_REQUESTED: [(who) => `${who} requested changes`, (who) => `settle them, then ask ${who} to review it again`],
  COMMENTED: [(who) => `${who} answered with a comment and no approval`, (who) => `settle what it says, then ask ${who} to review it again`],
  DISMISSED: [(who) => `the review from ${who} was dismissed`, (who) => `ask ${who} to review it again`],
  OUTDATED: [(who) => `a push outdated the approval from ${who}`, (who) => `ask ${who} to review it again`],
  APPROVED: [(who) => `${who} approved this commit and it still wants an approval`, () => 'see on GitHub whose is missing and ask them'],
};
const endText = (end) => ENDS[end.state][0](andList(end.by));
const endStep = (end) => `${endText(end)}, so ${ENDS[end.state][1](andList(end.by))}`;

// The logins desk asked for a review of ticket t's PR that have submitted none since, each { login, at }.
export function stillAsked(t) {
  const done = [...(t.pr_status?.approvals ?? []), ...answersSince(t).map((a) => a.by)];
  return askedNow(t).filter((l) => !done.some((a) => same(a, l))).map((login) => ({ login, at: askedOf(t).at ?? null }));
}
// Whether what ticket t's PR needs (`w`, prWhy's) is an approval alone, of people already asked for it, or only
// the merge, which waits for their answer, so that nothing on it is the person's yet: `asked` are the logins
// GitHub lists as requested. A reviewer who answered with no approval leaves the person a step until they are
// asked again, as does anyone's request for changes, whoever asked them, and a merge hold that wants more than an
// approval, which a PR desk may not merge does not name in `w`.
export function reviewWaits(slug, t, w, asked) {
  const merge = ['green', 'running'].includes(w?.code) && !beyondApproval(t);
  if (!merge && (!w || !approvalAlone(slug, t, w) || onlyMine(slug, t, w))) return false;
  if ((t.pr_status?.answers ?? []).some((a) => a.state === 'CHANGES_REQUESTED' && !asked.some((l) => same(l, a.by)))) return false;
  const end = reviewEnd(t);
  return !end || end.state === 'APPROVED' || end.by.every((b) => asked.some((l) => same(`@${l}`, b)));
}
// The name config §4 People gives GitHub login `login`, else the login.
export function nameOfLogin(slug, login) {
  const rows = Object.values(peopleOf(slug)).filter((v) => typeof v === 'string' && !unsetRow(v));
  return rows.flatMap((v) => peopleIn(v)).find((p) => same(p.login, login))?.name ?? login;
}

// Whether ticket t's PR waits on a review the logins `to` can give: it is open, out of draft and unapproved by
// them, and wants an approval.
const reviewWanted = (t, to, red) => {
  const ps = t.pr_status, pr = t.result?.pr;
  if (!to.length || t.state !== 'done' || pr == null || t.merged_at || !samePr(ps?.pr, pr) || ps.state !== 'OPEN' || ps.isDraft !== false) return false;
  return wanted(t, red) && !(ps.approvals ?? []).some((a) => to.some((l) => same(l, a)));
};
// Whether a review of ticket t's PR is due from the logins `to`, under §3 pr-request-review `yes`: the one
// rule for the pass step that requests it (pass/ask-approvals.mjs) and for every line saying it will, so
// none promises a review nobody requests. The PR waits on their review (reviewWanted), and was either
// never asked about, or is at a new head since the request was refused, or since its answer was dismissed or outdated.
export function reviewDue(t, to, red = false) {
  if (!reviewWanted(t, to, red)) return false;
  const was = askedOf(t);
  return !was || (was.head !== t.pr_status.head && (!!was.why || ASK_AGAIN.includes(reviewEnd(t)?.state)));
}
// Whether ticket t's PR waits on their review with no request desk knows of standing: one made on GitHub by
// someone else is then looked for, whatever §3 grants.
export const requestUnknown = (t, to, red = false) => reviewWanted(t, to, red) && (!askedOf(t) || !!askedOf(t).why || !!reviewEnd(t));
// The review request on ticket t's PR: { asked, end, stands, due }, what desk recorded of it, what ended the
// request, whether it stands, and whether the next pass makes one.
function requestOf(slug, t) {
  const who = reviewersOf(slug), asked = askedOf(t), end = reviewEnd(t, who);
  return { asked, end, stands: !!asked && !asked.why && !end, due: mayAsk(slug) === 'yes' && reviewDue(t, who.map((p) => p.login).filter(Boolean)) };
}
// The person's step where config §4 Code reviewer names someone else and gives a GitHub login for no one, else
// null. Words that read as no one's name (a bare login, a team) are quoted as the row has them.
function addLogin(slug) {
  const who = reviewersOf(slug), v = peopleRow(slug, 'code-reviewer');
  if (who.some((p) => p.login) || !v || (!who.length && rowPeople(slug, v).me)) return null;
  return `config §4 Code reviewer gives no GitHub login for ${who.length ? andList(who.map((p) => p.name)) : `"${v}"`}, so add it there with /desk-setup, written "${who[0]?.name ?? 'Name'} (login)", for desk to ask them`;
}
// Whether the reviewers of the person's own PR are asked on GitHub (pass/ask-approvals.mjs approval_asked).
function askedText(slug, t) {
  const { asked: a, end, stands, due } = requestOf(slug, t);
  if (stands) { const to = andList(a.to.map((l) => `@${l}`)); return a.found ? `A review from ${to} is requested on GitHub.` : `Desk requested a review from ${to} on GitHub.`; }
  if (!reviewersOf(slug).length) return 'Config §4 Code reviewer names no one but you, so no one is asked: name another reviewer there with /desk-setup.';
  if (end) return `${capital(due ? `${endText(end)}, so the next pass requests their review again on GitHub` : endStep(end))}.`;
  if (due) return 'The next pass requests their review on GitHub.';
  if (a) return `Desk's review request was refused (${one(a.why)}): hand asks again.`;
  const perm = mayAsk(slug);
  if (perm !== 'yes') return `Desk has not asked them, as config §3 pr-request-review is "${perm}": hand asks them.`;
  return t.pr_status?.isDraft === true ? 'Desk requests their review only once the PR is out of draft: hand asks them now.' : 'The next pass requests their review on GitHub.';
}
// What the person does where nobody is asked for the approval they cannot give.
const askThem = (slug) => { const who = reviewersOf(slug); return addLogin(slug) ?? (who.length ? `ask ${who.map((p) => p.name).join(' or ')} to review it` : 'name another reviewer in config §4 Code reviewer with /desk-setup and ask them'); };

// ---- who takes a step ------------------------------------------------------------------------------
// The `assignee` of ticket `key`, where they are not the person: null too where none was read, or §1 names
// no one to compare. A GitHub issue's is a login and not a name.
function otherAssignee(slug, assignee, key) {
  const who = one(assignee), mine = ticketIssue(key) != null ? [myLogin(slug)].filter(Boolean) : myNames(slug);
  return who && mine.length && !mine.some((n) => same(n, who)) ? who : null;
}
const peopleOf = (slug) => peopleRows((id) => repoConfigValue(slug, id), (id) => repoConfigValues(slug, id));
// Whether step `text` needs credentials §4 says the person lacks. `opts` is env-access.mjs envsNeeded's.
export const needsAccess = (slug, text, opts) => envRole(text, peopleOf(slug).lacks, opts) != null;

// Who but the person takes a step on ticket `key`, assigned to `assignee`, whose words are `text`: { name, why },
// { none } where it needs credentials no one is named for, or null where it is the person's.
export function ownerOfStep(slug, { key = null, assignee = null, text = '', opts = {} } = {}) {
  const who = otherAssignee(slug, assignee, key);
  if (who) return { name: who, why: `its ticket is assigned to them ${ticketIssue(key) != null ? 'on GitHub' : 'in Jira'}` };
  const people = peopleOf(slug), role = envRole(text, people.lacks, opts);
  if (!role) return null;
  const o = holderOf(slug, role, people);
  const lacks = `it needs ${role.replace('-owner', '')} credentials, which config §4 says you do not have`;
  if (o) return { name: o.name, why: `${lacks}, and gives to them as ${o.label}` };
  return { none: `${lacks[0].toUpperCase()}${lacks.slice(1)}, and names no one else for: name who has them on the ${ROLES[role]} row with /desk-setup.` };
}
// Who but the person config gives the credentials of `role`'s environment to (route-step.mjs ownerOf), or null.
function holderOf(slug, role, people) {
  const names = myNames(slug), o = ownerOf(role, people, { me: names.at(-1) });
  return o && !names.some((n) => same(n, o.name)) ? o : null;
}
// Who runs measurement gap `gap`'s command where it needs credentials the person lacks: { env, row, name, label },
// `name` null where config names no one, or null where it needs none of them. The gap stays the person's to answer,
// so words that make a step theirs (envRole) change nothing here. `$STAGING_DATABASE_URL` is read as its words.
function measureTaker(slug, gap) {
  const need = measureNeeds(gap);
  if (!need) return null;
  const people = peopleOf(slug), cmd = need.cmd.replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, (v) => v.replace(/_/g, ' '));
  const env = lackedEnv(`${cmd}\n${need.why}`, people.lacks);
  if (!env) return null;
  const role = ENV_OWNERS[env], o = holderOf(slug, role, people);
  return { env, row: ROLES[role], name: o?.name ?? null, label: o?.label ?? null };
}
// Review gap `gap` as needs-you lists it: a measurement says who runs its command where the person cannot.
export const measureGap = (slug, gap) => measureGapFor(gap, measureTaker(slug, gap));
// Who but the person takes step ticket `key`, from what the tickets waiting on it ([batch, ticket] pairs)
// last read of it: its assignee, the pass's read before triage's, and its summary.
export const stepOwner = (slug, waits, key, triageOf) => ownerOfStep(slug, { key, ...readOf(waits, key, triageOf) });
// The same for a step on `key`'s PR, which its summary does not describe: by its assignee alone.
export const blockerOwner = (slug, waits, key, triageOf) => ownerOfStep(slug, { key, assignee: readOf(waits, key, triageOf).assignee });
function readOf(waits, key, triageOf) {
  const read = waits.map(([b, t]) => ({ now: (Array.isArray(t?.outside_blockers) ? t.outside_blockers : []).find((x) => x?.key === key),
    then: (triageOf(b, t?.key)?.blockers ?? []).find((x) => x?.key === key) }));
  const last = [...read.map((x) => x.now), ...read.map((x) => x.then)].find((x) => x?.assignee !== undefined);
  return { assignee: last?.assignee, text: read.map((x) => x.then?.summary).find(Boolean) ?? '' };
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
    actions: unadvised(item.actions) };
}
// Who takes needs-you item `i` where that is not the person, by name, or null: the one answer for the unblock map
// (desk-q-owner.mjs prTaker) and the list of asks (ask-groups.mjs).
export const itemTaker = (i) => (i?.theirs ? i.owner ?? UNKNOWN_OWNER : null);
const unadvised = (actions) => actions.map(([name, why, note]) => (note ?? why ? [name, null, note ?? why] : [name]));
// Item `item` of the person's own PR where the next step to its approval, `askNext`, is the person's: its need
// says that step.
const askItem = (item, askNext) => ({ ...item, askNext, actions: unadvised(item.actions),
  need: `${ended(item.need)} Your account opened it, so its approval is not yours to give: ${askNext}.` });
// The same where its reviewer answered with no approval that counts (`end`, reviewEnd's) and desk does not ask
// them again. `answered` tells one answer from another, so a new one brings back an item put off.
const answeredItem = (item, end) => ({ ...askItem(item, endStep(end)), answered: `${end.state} by ${end.by.join(', ')} at ${end.at}` });

// Whether what holds ticket t's open PR (`w`, prWhy's) only the person settles, whoever has the ticket: review
// gaps, which desk settles on their own comment or needs-you answer alone (fix-tries.mjs acceptancesAtHead), and
// an approval config gives them, alone or with others, on a PR their account did not open. A line that gives no
// reason (`w` with no code) is about another step. A stuck reason naming gaps counts on a draft too, whose own
// record of them the pass writes only after its STUCK line.
function onlyMine(slug, t, w) {
  const ps = t.pr_status;
  if (!w.code || !ps || ps.state === 'MERGED' || !samePr(ps.pr, t.result?.pr)) return false;
  if (t.state === 'done' && ['stuck', 'draft'].includes(w.code) && (draftHasGaps(t) || personGapsIn(w.stuck?.why).length)) return true;
  if (ownPr(slug, t) || !rowPeople(slug, approverRow(slug)).me || (ps.approvals ?? []).some((a) => same(a, myLogin(slug)))) return false;
  return w.code === 'approval' || (w.code === 'hold' ? holdsOn(t).some((n) => holdApproval(n)) : !!approvalAsk(t, w));
}
// What else holds ticket t's PR beside what only the person settles (onlyMine), as the step that clears it: the
// checks that ask for no approval, the merge hold beside the approval's, and the findings its review left beside
// the gaps. null for none.
function besideMine(t, w) {
  const asks = new Set((t.pr_status.checks ?? []).filter((c) => approvalCause(c.error)).map((c) => c.name));
  const red = w.code === 'red' ? w.names : w.stuck ? w.stuck.checks.map((c) => c.name) : w.checks?.state === 'failing' ? w.checks.names : [];
  const left = red.filter((n) => !asks.has(n)).map((n) => `"${n}"`);
  const found = w.stuck ? stuckFindings(w.stuck.why).length : w.code === 'draft' && /\bp[0-2]=[1-9]/i.test(String(t.undraft?.why ?? ''));
  const other = w.code === 'hold' ? parseHoldNote(beyondApproval(t))?.why : null;
  const steps = [...(left.length ? [`clearing ${andList(left)}`] : w.checks?.state === 'missing' ? ['getting its checks green'] : []), ...(other ? [`the merge hold's step (${other})`] : []), ...(found ? ["fixing the review's findings"] : [])];
  return steps.length ? andList(steps) : null;
}
// Item `item` of such a PR: the person's, its need naming the ticket's assignee for what else holds it, or, on
// the person's own ticket, the owner of the credentials its steps off GitHub need. `beside` is { said, short },
// that sentence for a pass's line and for desk-q's row.
function mineBeside(slug, t, item, w, assignee) {
  const outside = w.stuck?.outside ?? [], theirs = ownerOfStep(slug, { key: t.key, assignee });
  const o = theirs ?? ownerOfStep(slug, { key: t.key, assignee, text: outside.map((c) => c.command).join('; ') });
  const what = o && besideMine(t, theirs ? w : { code: 'stuck', stuck: { why: null, checks: outside } });
  if (!what) return item;
  if (o.none) return handItem(item, o);
  const said = `${capital(what)} is ${o.name}'s step, not yours: ${o.why}`;
  const approve = ['red', 'stuck'].includes(w.code) && approvalAsk(t, w) ? 'approve it; ' : '';
  return { ...item, beside: { said, short: `${approve}${what} is ${o.name}'s step` }, rawNeed: item.rawNeed ?? item.need, need: `${ended(item.need)} ${said}.` };
}
// The kinds of ticket item whose step an assignee takes, and those whose words can name credentials. The
// rest (a stopped worker, a busy worktree, a held start) are what the person does to their own queue.
export const HANDED_KINDS = ['pr', 'parked', 'session', 'spine', 'triage'];
// How the need of a read queued for the person's own session starts (needs-you.mjs `queued`), dropped once it is handed on.
export const NEXT_SESSION = 'queued for your next interactive session, ';
// Ticket t's item, handed to whoever takes its step. A write awaiting the person's approval, a route
// drafted for them and a live outage stay theirs, as does a park on their own config
// (`mine()`). `w` is prWhy's for a PR, `text` a park's words, `assignee` the ticket's as triage read it.
export function handed(r, t, item, { w = null, assignee = null, text = '', mine = () => false } = {}) {
  if (ownApproval(r.slug, t, w)) {
    const who = reviewersOf(r.slug), { end, stands, due } = requestOf(r.slug, t);
    // With no reviewer to ask, an approval the PR has is not the one it waits on: the person names who gives that.
    const login = end || stands ? null : addLogin(r.slug) ?? (!who.length && t.pr_status.approvals?.length ? askThem(r.slug) : null);
    if (!login && (!end || due)) return handItem(item, { name: who.length ? andList(who.map((p) => p.name)) : null, said: `It is not yours to approve: your account opened the PR. ${askedText(r.slug, t)}` });
    item = login ? askItem(item, login) : answeredItem(item, end); // not the reviewers', so whose step it is, is read as any other's
  }
  if (t.park?.approve || t.park?.route || /^\s*production broken\b/i.test(text) || t.pr_status?.state === 'CLOSED') return item;
  if (w && onlyMine(r.slug, t, w)) return mineBeside(r.slug, t, item, w, assignee);
  // A draft whose evidence run needs one fix for the whole repo (pass/evidence-failures.mjs) asks for that fix, not for a step on t.
  if (t.pr_status?.isDraft === true && t.undraft?.repo_step) return item;
  // A browser read queued for the person's session goes by the assignee alone, not by credentials its words name.
  const step = item.queued ? '' : w ? [w.code === 'hold' ? parseHoldNote(holdNote(t))?.why : '', ...(w.stuck?.outside ?? []).map((c) => c.command)].filter(Boolean).join('; ') : text;
  const o = ownerOfStep(r.slug, { key: t.key, assignee, text: step });
  return o && !mine() ? handItem({ ...item, need: item.need.replace(NEXT_SESSION, '') }, o) : item;
}
// Ticket t's PR handed as its needs-you item would be, `w` standing in for prWhy's, `rec` its triage record.
const handedPr = (slug, t, rec, w) => handed({ slug }, t, { need: '', actions: [] }, { w, assignee: rec?.assignee });
// The cause (pass/causes.mjs) of a pass line putting ticket t's PR to the person: another's step, as { cause,
// who }, where its item would be handed to them, or { cause: 'step', adds } where their reviewer's answer left it
// the person's, or where another's step holds it beside theirs, `adds` what the line then says. `stuck` is a
// stuck fix call's { why, checks }, or a reason of prWhy's ({ code }).
export function prCause(slug, t, rec, stuck = null) {
  if (!slug) return 'step';
  const checks = stuck?.checks ?? [], w = stuck?.code ? stuck : stuck ?{ code: 'stuck', stuck: { why: stuck.why, checks, outside: checks.filter((c) => c.command) } } : {};
  const i = handedPr(slug, t, rec, w);
  if (i.theirs) return { cause: 'others-step', who: i.owner ?? 'someone else' };
  const adds = i.askNext ? `Its approval is not yours to give: ${i.askNext}` : i.beside?.said;
  return adds ? { cause: 'step', adds } : 'step';
}
// Who but the person merges ticket t's PR where a hold leaves the merge to a person, by name, or null, for a PR
// that needs nobody yet. Who a ticket waits on now is its needs-you item's to say (desk-q-owner.mjs needsOwner).
export function mergeTaker(slug, t, rec) {
  const i = slug ? handedPr(slug, t, rec, { code: 'hold' }) : {};
  return i.theirs ? i.owner ?? 'someone else' : null;
}
// The person's step to the approval of ticket t's PR where its reviewer's answer left it theirs, saying what was
// answered, or where config gives no login to ask (addLogin), or null: desk-q says it in place of why the PR
// waits (`w`, prWhy's).
export function answeredStep(slug, t, rec, w) {
  if (!slug || !ownPr(slug, t)) return null;
  const i = handedPr(slug, t, rec, w);
  return i.theirs ? null : i.askNext ?? null;
}
// Whose step what holds ticket t's PR beside the person's own is, for desk-q's row, or null.
export const besideStep = (slug, t, rec, w) => (slug && t.pr_status && besideMine(t, w) ? handedPr(slug, t, rec, w).beside?.short ?? null : null);
// The pass's two lookups of whose step a line is, over the queue's tickets now (`tickets()`) and their triage
// records (`recOf(key)`). Each gives the cause of a line that is the person's as `mine` ('step', or the answer
// or grant it asks for), and another person's step as prCause does:
//   whoseStep(t, mine, w)  a line on ticket t, `w` the reason it gives, where it gives one (prCause's `stuck`)
//   whoseKey(key, mine)    a line on ticket `key`: one in no queue goes by the assignee the tickets waiting on
//                          it last read, and the person's where none was
// `slugOf()` is the repo's slug, thrown outside one, where every line is the person's.
export function whoseSteps(slugOf, tickets, recOf) {
  const slugNow = () => { try { return slugOf(); } catch { return null; } };
  const whoseStep = (t, mine = 'step', w = null) => { const c = prCause(slugNow(), t, recOf(t.key), w); return c === 'step' ? mine : c; };
  const whoseKey = (key, mine = 'step') => {
    const all = tickets() ?? {}, slug = slugNow();
    if (!slug || !key) return mine;
    if (all[key]) return whoseStep(all[key], mine);
    const who = blockerOwner(slug, Object.values(all).map((t) => [null, t]), key, (_, k) => recOf(k))?.name;
    return who ? { cause: 'others-step', who } : mine;
  };
  return { whoseStep, whoseKey };
}

// ---- the batch's own PR: its epic or promotion PR ---------------------------------------------------
// The pass opens it under the person's account, and no ticket owns it, so what its approval is judged by is
// kept on the queue's promotion record as `review`: { pr, state, draft, head, author, approvals, answers }, `approvals`
// those of its head, and `answers` the reviews that can end a request (reviewAnswers), where there are any.
// `v` is gh pr view's answer; `write(field)` records it, only when it changed. -> `p`, with it.
export function keepReview(p, v, write) {
  if (!v?.author?.login) return p;
  const answers = reviewAnswers(v.reviews, v.headRefOid);
  const approvals = headApprovals(v.reviews, v.headRefOid);
  const review = JSON.stringify({ pr: p.pr, state: v.state ?? null, draft: v.isDraft === true, head: v.headRefOid ?? null, author: v.author.login, approvals, ...(answers.length ? { answers } : {}) });
  if (JSON.stringify(p.review ?? null) !== review) write(`promotion.review=${review}`);
  return Object.assign(p, { review: JSON.parse(review) });
}
// The hold on queue `q`'s promotion PR, as a merge note: a hold its children carried in that wants more than
// an approval, else the merge driver's own note, else the approval they carried in, else the hold the driver
// recorded the PR green under.
function batchHold(q) {
  const p = q.promotion;
  const carried = promotionHolds(Object.values(q.tickets ?? {}), p.since ?? null).flatMap((l) => l.slice(l.indexOf(': ') + 2).split(';')).map((h) => `merge hold: ${h.trim()}`);
  return carried.find((h) => !holdApproval(h)) ?? promotionNote(p) ?? carried[0] ?? p.hold_green?.hold ?? null;
}
// Queue `q`'s open promotion or epic PR as a ticket's PR is read here, or null with none, or none read.
export const BATCH_PR = 'batch PR';
export function batchPr(q) {
  const p = q?.promotion, v = p?.review;
  if (p?.pr == null || p.merged_at || (p.merged ?? []).some((m) => m.pr === p.pr) || v?.pr !== p.pr) return null;
  return underHold({ key: BATCH_PR, state: 'done', result: { pr: p.pr }, approval_asked: p.approval_asked,
    pr_status: { pr: v.pr, state: v.state, isDraft: v.draft, head: v.head, author: v.author, approvals: v.approvals ?? [], answers: v.answers ?? [], checks: [] } }, batchHold(q));
}
// Whose step queue `q`'s promotion or epic PR is where an approval holds it and the person's account opened
// it: { cause, who, said, ask, sent }. `sent`, a request for the reviewers' review stands or the next pass makes
// one (requestOf), so it is theirs, and `said` says which. Otherwise nobody is asked, no needs-you item offers
// to, and it is the person's step (`cause` 'step') to take, `ask`: settle what the reviewer answered, if they
// have, and ask them, then take a draft out of draft.
// null where the approval is not what it waits on: another hold, another author, or approved, its merge theirs.
export function batchPrStep(slug, q) {
  const t = batchPr(q);
  if (!t?.merge_blocked) return null;
  const note = t.merge_blocked;
  if (!ownApproval(slug, t, /^approval: /.test(note) ? { code: 'approval', text: note } : { code: 'hold' })) return null;
  const who = reviewersOf(slug), { asked, end, stands, due } = requestOf(slug, t);
  const own = 'Your account opened it, so its approval is not yours to give';
  if (!who.some((p) => p.login) || !(stands || due)) {
    const ask = `${asked?.why ? `desk's review request was refused (${one(asked.why)}), so ` : ''}${end ? endStep(end) : askThem(slug)}`;
    return { cause: 'step', said: `${own}: ${ask}${t.pr_status.isDraft ? ', then mark it ready' : ''}.`, ask, sent: false };
  }
  return { cause: 'others-step', who: andList(who.map((p) => p.name)), said: `${own}. ${askedText(slug, t)}`, sent: true };
}

const CANNOT = 'its approval, which you cannot give, as your account opened it';
// What a green PR under merge hold note `hold` waits on, where it is not the person's merge: { theirs, who }
// where its step is someone else's, { ask } where it wants an approval of the person's own PR and no request
// for a review stands or is due, else null. `t` is its ticket and `rec` that ticket's triage record; `ticketless` is
// instead the record of a PR no ticket owns, which is under the person's account (pass/ticketless-prs.mjs),
// and `batch` the queue whose promotion or epic PR it is.
export function heldWait(slug, { hold, t = null, rec = null, ticketless = null, batch = null }) {
  if (t) {
    const i = handedPr(slug, holdNote(t) === hold ? t : { ...t, merge_blocked: hold }, rec, { code: 'hold' });
    return i.theirs ? { theirs: true, who: i.owner ?? 'someone else' } : i.askNext ? { ask: `${CANNOT}: ${i.askNext}` } : null;
  }
  const step = batch && batchPrStep(slug, batch);
  if (batch ? !step : !ticketless || !holdApproval(hold)) return null;
  if (step?.sent || ticketless?.waiting_on?.length) return { theirs: true };
  return { ask: `${CANNOT}: ${step?.ask ?? askThem(slug)}` };
}
// Ask item `item` of `a` (asks.mjs): handed to whoever takes its step, by its words where it needs credentials
// the person lacks, and, where it asks for a step on ticket `a.on` (under merge hold `a.hold`, where it is a
// merge), by that ticket's assignee first, read afresh from the repo's `batches` so an ask follows them. The
// holds are read afresh too (holdsOn), as a later push can change them, with `a.hold`, what it was when asked,
// last. A choice is the person's answer, and one desk settles itself (`kind`, `settles`) is about this machine, its
// config or its queue: the words of neither hand it on.
export function handAsk(slug, a, item, batches, triageOf) {
  const text = a.kind || a.settles || a.options?.length ? '' : a.text;
  if (!a.on) return text ? handItem(item, ownerOfStep(slug, { text })) : item;
  const own = batches.filter((b) => b.slug === slug && !b.error);
  const at = own.find((b) => b.q?.tickets?.[a.on]);
  const rec = (at ? [at] : own).map((b) => triageOf(b, a.on)).find(Boolean);
  const now = { key: a.on, ...at?.q.tickets[a.on], park: null };
  const t = a.hold && !holdNote(now) ? underHold(now, a.hold) : now;
  return handed({ slug }, t, item, { w: a.hold ? { code: 'hold' } : null, assignee: rec?.assignee, text });
}
// The keys of the parks among `tickets` that are another person's step (`isTheirs(t)`), less those answered
// since they parked (`answered(t)`): an answer is acted on whoever's step it was.
export const theirParks = (tickets, isTheirs, answered) => new Set(tickets.filter((t) => t.state === 'parked' && isTheirs(t) && !(t.park?.since && answered(t))).map((t) => t.key));
