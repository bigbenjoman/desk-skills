#!/usr/bin/env node
// A parked step only another person can take, routed to them. A park on a ticket assigned to the person
// whose step belongs to a config §4 People role other than the person (the designer, the product owner,
// the infra and security owner, the code reviewer, or a person of those rows the park names) is assigned
// to that role's person in Jira with a comment holding the exact ask, why the person cannot take it, and
// what desk does once it is answered (pass/route-steps.mjs decides when). Under §3 jira-route `ask` the
// pass records the drafted route on the park and needs-you shows it as the recommendation; the person
// approves it by running this command:
//
//   node route-step.mjs route <KEY>   route <KEY>'s park as recorded (park.route), then record it routed;
//                                     for a ticket in no batch, the route routeIdle recorded for it
//
// Which role a step needs: the role its worker named in the park file (`needs_role`), else the owner of an
// environment whose credentials it needs and the person lacks (env-access.mjs), else a person of §4 People
// the park text names, else the role its words read as (ROLE_WORDS). A step the person takes
// themselves (an answer, an approval, a sign-in or a run on their machine) needs no one else, and neither
// does a role whose row is the person. Who takes it: the owner the ticket's description or comments name
// for a step of that kind, only by an explicit owner field ("Copy owner: Joni Park") or a Jira account
// mention ([~accountid:…]), never from running text (ownersFor); a name resolved to the one Jira user
// named exactly so, a mention to that exact account. One that does not resolve exactly is passed over for
// that role's §4 People row. A step the ticket gives the person, by name or by a mention of their §1 Jira
// account id, is theirs and never routed.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import * as E from './desk-env.mjs';
import { ENV_FALLBACK, ENV_OWNERS, lackedEnv, lackedEnvs } from './env-access.mjs';

// The §4 People roles a step can need, by config id, with the words a comment names each by.
export const ROLES = Object.freeze({
  designer: 'Designer',
  'product-owner': 'Product owner',
  'infra-owner': 'Infra and security owner',
  'code-reviewer': 'Code reviewer',
  'staging-owner': 'Staging owner',
  'production-owner': 'Production owner',
});
const ENV_ROLES = Object.values(ENV_OWNERS);
// Why the person cannot take a step of each role, for the routing comment.
const ROLE_WHY = Object.freeze({
  designer: 'it is a design call, which config §4 People gives to the Designer',
  'product-owner': 'it is a product or wording call, which config §4 People gives to the Product owner',
  'infra-owner': 'it needs access or infrastructure outside the repo, which config §4 People gives to the Infra and security owner',
  'code-reviewer': 'it needs the review account or a review only the Code reviewer runs',
  'staging-owner': 'it needs staging credentials they do not have, which config §4 People gives to the Staging owner',
  'production-owner': 'it needs production credentials they do not have, which config §4 People gives to the Production owner',
});
// The worker's word for a step the person takes themselves.
export const PERSON_ROLE = 'you';
// The worker's word for a step the owner the ticket's own text names takes, whatever kind it is.
export const TICKET_ROLE = 'ticket-owner';
const TICKET_LABEL = 'owner the ticket names';

// A step the person takes themselves: their answer, approval or sign-off, a sign-in, or a run on their own
// machine. Never routed, whatever else its words name.
const PERSON_STEP = /\b(?:awaiting (?:your )?approval|your (?:answer|approval|call|decision|sign-?off|go-ahead)|approve (?:it|the|this)|sign(?:ed)? in|on (?:your|this) (?:own )?(?:machine|computer)|run (?:it |this )?(?:yourself|locally))\b/i;
// The words that read as each role's step, in the order they are tried: the narrowest first.
const ROLE_WORDS = [
  ['code-reviewer', /\b(?:pullbot|review account|reviewer account|--full round|full review round)\b/i],
  ['infra-owner', /\b(?:live (?:access|keys?|data|fees|dashboard|account)|credentials?|secrets?|api keys?|stripe|clerk|aws|iam|dns|waf|infra(?:structure)?|production access|access to (?:the )?(?:live|production|prod)|outside the repo)\b/i],
  ['designer', /\b(?:design (?:call|decision|question|review|sign-?off|choice)|designer|figma|mock-?ups?|visual design)\b/i],
  ['product-owner', /\b(?:new copy|the copy|copy (?:change|text|for|is)|wording|product (?:call|decision|question|owner|sign-?off)|catalog(?:ue)?|pricing|business rule)\b/i],
];

// A §4 People row's person, by name: "Ben Lavender (bigbenjoman)" is "Ben Lavender".
export const nameOf = (row) => String(row ?? '').split(/\s*\\?[(,;:]|\s+@|\s+[—–-]\s/)[0].trim();
// A row naming no one: unset, `none` or a TODO.
export const unsetRow = (v) => { const s = String(v ?? '').trim(); return !s || E.isNone(s) || /^todo\b/i.test(s); };
// A row naming the person: `you`, or the person's own name.
export const isPerson = (row, me = null) => /^you\b/i.test(String(row ?? '').trim()) || (!!me && nameOf(row).toLowerCase() === String(me).trim().toLowerCase());
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The role that has the credentials step `text` needs, of the environments the person `lacks`: a role id, or
// null where it needs none of them, or asks for the person's own answer or approval. `opts` is envsNeeded's.
export function envRole(text, lacks, opts) {
  const env = PERSON_STEP.test(String(text ?? '')) ? null : lackedEnv(text, lacks, opts);
  return env ? ENV_OWNERS[env] : null;
}

// The role a parked step needs: `needsRole` (the park file's needs_role) where it names one of ROLES, or
// PERSON_ROLE; else the owner of an environment of `people.lacks` whose credentials it needs (envRole),
// which a `needsRole` of infra-owner gives way to; else the role of a §4 People person `text` names, other
// than the person; else the role its words read as. null for a step the person takes, or one no role's
// words name. `people` maps each role id to its row's value (peopleRows).
export function stepRole({ needsRole = null, text = '', people = {}, me = null } = {}) {
  const n = String(needsRole ?? '').trim().toLowerCase();
  if (n === PERSON_ROLE) return null;
  const q = String(text ?? '');
  const env = envRole(q, people.lacks);
  if (env && n === ENV_FALLBACK) return env;
  if (Object.hasOwn(ROLES, n) || n === TICKET_ROLE) return n;
  if (PERSON_STEP.test(q)) return null;
  if (env) return env;
  for (const id of Object.keys(ROLES)) {
    const row = people[id];
    if (unsetRow(row) || isPerson(row, me)) continue;
    const name = nameOf(row);
    if (name && new RegExp(`\\b${escape(name)}\\b`, 'i').test(q)) return id;
  }
  return ROLE_WORDS.find(([, re]) => re.test(q))?.[0] ?? null;
}

// The role whose row takes a step of `role`: a design step is the product owner's where the Designer row is
// `none`, as gate 1 has it, and an environment's is the infra and security owner's where its own row names
// no one, or names the person.
const heldBy = (role, people, me) => (role === 'designer' && unsetRow(people.designer) ? 'product-owner'
  : ENV_ROLES.includes(role) && (unsetRow(people[role]) || isPerson(people[role], me)) ? ENV_FALLBACK : role);

// Who takes a step of `role`: { role, label, name }, or null where its row (heldBy) names no one or names
// the person.
export function ownerOf(role, people = {}, { me = null } = {}) {
  const id = heldBy(role, people, me);
  const row = people[id];
  if (!Object.hasOwn(ROLES, id) || unsetRow(row) || isPerson(row, me)) return null;
  return { role: id, label: ROLES[id], name: nameOf(row) || String(row).trim() };
}

// A step of `role` the person takes themselves because its §4 People row names them: never routed, even
// where the ticket names someone else.
export function rowIsPerson(role, people = {}, { me = null } = {}) {
  if (!Object.hasOwn(ROLES, role)) return false;
  return isPerson(people[heldBy(role, people, me)], me);
}

// ---- the owner the ticket's own text names ------------------------------------------------------------
// The kind of step a phrase naming an owner is about, by the words before it on its line or sentence.
const OWNER_HINTS = [
  ['code-reviewer', /\b(?:code review(?:er)?|reviewer|review account)\b/i],
  ['designer', /\b(?:design(?:er|s)?|visual|figma|mock-?ups?|layout|ux|ui)\b/i],
  ['infra-owner', /\b(?:infra(?:structure)?|security|access|credentials?|secrets?|keys?|stripe|clerk|aws|iam|dns|ops|template)\b/i],
  ['product-owner', /\b(?:copy|wording|words|text|product|content|pricing|catalog(?:ue)?|business)\b/i],
];
const MENTION_RE = '\\[~accountid:[A-Za-z0-9:-]+\\]';
const WHO = `(${MENTION_RE}|\\p{Lu}[\\p{L}'’-]*(?:[ \\t]+\\p{Lu}[\\p{L}'’-]*){0,2})`;
// "Owner: X", "Copy owner: X", "Designer: X", "Signed off by: X": an explicit owner field, on its own line.
// Running text ("go to Settings", "the ticket gives the copy to Joni") names no owner.
const OWNER_LABEL = new RegExp(`^[\\s*_#>|-]*(?:h\\d\\.\\s*)?([\\p{L} &/'’-]{0,40}?\\b(?:owner|owners|owned by|designer|reviewer|decided by|sign-?off by|signed off by|assignee))[\\s*_]*[:=][\\s*_]*${WHO}`, 'gimu');
// A Jira account mention anywhere in the text.
const MENTION_ANY = new RegExp(MENTION_RE, 'g');
// A first word no person's name starts with.
const NOT_A_NAME = /^(?:the|this|that|it|them|me|you|us|we|they|desk|jira|github|claude|production|staging|main|none|tbd|todo|no|n\/a)\b/i;
const MENTION = /^\[~accountid:([A-Za-z0-9:-]+)\]$/;

// Every owner ticket text `text` names: [{who, hint}], `who` a name from an owner field or a Jira
// mention, `hint` the role id the words before it read as (null where none). Text inside {code} or
// {noformat} is not read.
export function namedOwners(text) {
  const body = String(text ?? '').replace(/\{(code|noformat)[^}]*\}[\s\S]*?\{\1\}/g, ' ');
  const out = [];
  const seen = new Set();
  const add = (who, before, at) => {
    // A mention is itself alone; a name is its capitalised words (the pattern matches without case, so it
    // may run on past it).
    const words = [];
    for (const x of String(who).trim().split(/[ \t]+/)) { if (!/^(?:\[~|\p{Lu})/u.test(x)) break; words.push(x); if (x.startsWith('[~')) break; }
    if (words.length > 1 && words.at(-1).startsWith('[~')) words.pop();
    const w = words.join(' ').replace(/['’-]+$/, '');
    if (!w || NOT_A_NAME.test(w)) return;
    if (w.startsWith('[~')) seen.add(at);
    const clause = String(before).split(/[.!?;\n]\s/).pop();
    out.push({ who: w, hint: OWNER_HINTS.find(([, re]) => re.test(clause))?.[0] ?? null });
  };
  for (const m of body.matchAll(OWNER_LABEL)) add(m[2], m[1], m.index + m[0].length - m[2].length);
  for (const m of body.matchAll(MENTION_ANY)) {
    if (seen.has(m.index)) continue;
    add(m[0], body.slice(body.lastIndexOf('\n', m.index) + 1, m.index), m.index);
  }
  return out;
}

// Whether owner `who` (a name or a Jira mention) is the person: their name or first name, or a mention
// of their §1 Jira account id `meAccount`.
function ownerIsPerson(who, { me = null, meAccount = null } = {}) {
  const acc = MENTION.exec(who)?.[1];
  if (acc) return !!meAccount && acc === String(meAccount).trim();
  const first = String(me ?? '').trim().toLowerCase().split(/\s+/)[0];
  return isPerson(who, me) || (!!first && who.toLowerCase() === first);
}

// What ticket text `text` says of a step of `role`: {person: true} where it gives it to the person,
// {owner} where it names one other owner, null where it names none or several different people. One named
// for that kind of step is taken first, else one named with no kind; a TICKET_ROLE step takes any owner.
function ticketPick(text, role, opts = {}) {
  const named = namedOwners(text);
  const kinds = role === TICKET_ROLE ? [named] : [named.filter((o) => o.hint === role), named.filter((o) => !o.hint)];
  for (const k of kinds) {
    if (!k.length) continue;
    if (k.some((o) => ownerIsPerson(o.who, opts))) return { person: true };
    const one = [...new Map(k.map((o) => [o.who.toLowerCase(), o])).values()];
    if (one.length > 1) return null;
    const acc = MENTION.exec(one[0].who)?.[1];
    return { owner: { role: TICKET_ROLE, label: TICKET_LABEL, name: one[0].who, ticket: true, ...(acc ? { account: acc } : {}) } };
  }
  return null;
}

// Who takes a step of `role`: {owner, fallback}, the owner the ticket's text names ({role: TICKET_ROLE,
// label, name, ticket: true, account?}, `account` where it names them by a Jira mention; fallback: the
// role's §4 People row's, taken where that owner does not resolve exactly), else the row's (no fallback).
// null where it stays the person's: the row names them, or the ticket gives the step to them by name or
// by a mention of their §1 Jira account id `meAccount`.
export function ownersFor(role, ticketText, people = {}, { me = null, meAccount = null } = {}) {
  if (!role || rowIsPerson(role, people, { me })) return null;
  const tk = ticketPick(ticketText, role, { me, meAccount });
  if (tk?.person) return null;
  const row = ownerOf(role, people, { me });
  if (tk?.owner) return { owner: tk.owner, fallback: row };
  return row ? { owner: row, fallback: null } : null;
}
// The label a routed step's role is said with.
export const roleLabel = (role) => ROLES[role] ?? (role === TICKET_ROLE ? TICKET_LABEL : role);

// The marker a routing comment ends with, so a second pass never posts it twice.
export const routeMarker = (key) => `(${key}/desk-route)`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// The routing comment: the exact ask, why the person cannot take it, what desk does once it is answered.
export function routeBody({ key, owner, ask, person = 'the assignee' }) {
  return [
    owner.ticket ? `${owner.name}, desk needs one step on ${key} that the ticket gives to you: ${oneLine(ask)}`
      : `${owner.name}, desk needs one step on ${key} that config gives to you as ${owner.label}: ${oneLine(ask)}`,
    `${person} cannot take it: ${owner.ticket ? `the ticket names ${owner.name} as the owner of this step` : ROLE_WHY[owner.role] ?? `config §4 People gives it to the ${owner.label}`}.`,
    `Answer with a comment on this ticket. Desk then records your answer in the ticket's Decisions, assigns ${key} back to ${person} and carries on with it, with no step from ${person}.`,
    routeMarker(key),
  ].join('\n\n');
}

// The comment telling a routed step's person, `to`, that PR #pr merging ended it, and the marker it is
// posted once by.
export const withdrawnMarker = (key) => `(${key}/desk-route-withdrawn)`;
export const withdrawnBody = ({ key, to, pr }) => [
  `${to}, the step desk asked you for on ${key} is no longer needed: its PR #${pr} has merged. There is nothing left for you to do here.`,
  withdrawnMarker(key),
].join('\n\n');

// The answer to routed park `routed` ({account, at}) among Jira comments `comments` (desk-jira comments
// --json): the latest comment its owner wrote after it was routed, not desk's own. -> {text, at} or null.
export function answerOf(comments, routed) {
  const since = Date.parse(routed?.at);
  const theirs = (Array.isArray(comments) ? comments : []).filter((c) => c?.author?.accountId === routed?.account
    && Date.parse(c.created) > since && !String(c.body ?? '').includes('/desk-route)'));
  const last = theirs.sort((a, b) => Date.parse(a.created) - Date.parse(b.created)).pop();
  return last ? { text: String(last.body ?? '').trim(), at: new Date(Date.parse(last.created)).toISOString() } : null;
}

// The Decisions entry a routed person's answer is kept as, on one line.
export const answerDecision = ({ text, by, at }) => `* ${String(at).slice(0, 10)} ${String(by ?? '').replace(/[:\s]+/g, ' ').trim()} answered on the ticket: ${oneLine(text)}`;

// The §4 People rows, by role id. Where §4 "Environments you cannot reach" (`values`) names any, `lacks` is
// those environments, and each environment's owner row is read too.
export function peopleRows(value = (id) => E.configValue(id), values = (id) => E.configValues(id)) {
  const out = {};
  const read = (id) => { try { out[id] = value(id) ?? null; } catch { out[id] = null; } };
  Object.keys(ROLES).filter((id) => !ENV_ROLES.includes(id)).forEach(read);
  let lacks = [];
  try { lacks = lackedEnvs(values('no-access-envs')); } catch { /* unread: none lacked */ }
  if (lacks.length) { ENV_ROLES.forEach(read); out.lacks = lacks; }
  return out;
}
// The person, as §4 People and the routing comment name them: §1 Name, else §1 Jira display name.
export function personName(value = (id) => E.configValue(id)) {
  for (const id of ['name', 'jira-display-name']) { try { const v = value(id); if (!unsetRow(v)) return String(v).trim(); } catch { /* unset */ } }
  return null;
}
// The person's §1 Jira account id, or null where it is unset or config cannot be read.
export function personAccount(read = () => E.personOf()) {
  try { return read() ?? null; } catch { return null; }
}

const lastLine =(r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status ?? r.signal}`;
const jira = (args) => spawnSync('desk-jira', args, { encoding: 'utf8', env: process.env, timeout: 60_000, maxBuffer: 16 << 20 });

// The Jira account of the person named `name`: {id} where exactly one active user's display name is
// `name` exactly, else {why}. A partial match never resolves, however few users it finds.
export function resolveAccount(name, run = jira) {
  const r = run(['users', name]);
  if (r.status !== 0) return { why: `desk-jira users "${name}": ${lastLine(r)}` };
  const users = String(r.stdout ?? '').split('\n').filter(Boolean).map((l) => { const [id, ...n] = l.split('\t'); return { id, name: n.join('\t') }; });
  const exact = users.filter((u) => u.id && u.name.trim().toLowerCase() === String(name).trim().toLowerCase());
  if (exact.length === 1) return { id: exact[0].id };
  if (exact.length) return { why: `${exact.length} Jira users are named "${name}"` };
  return { why: users.length ? `no Jira user is named exactly "${name}" (partial matches: ${users.map((u) => u.name).join(', ')})` : `no Jira user matches "${name}"` };
}

// The Jira account a mention names: {id} where `account` is exactly one active person's accountId, else
// {why}.
export function resolveMention(account, run = jira) {
  const r = run(['api', `api/3/user?accountId=${encodeURIComponent(account)}`]);
  if (r.status !== 0) return { why: `desk-jira api user ${account}: ${lastLine(r)}` };
  let u;
  try { u = JSON.parse(r.stdout); } catch (e) { return { why: `desk-jira api user ${account} printed no JSON (${e.message})` }; }
  if (u?.accountId !== account) return { why: `no Jira user has account id ${account}` };
  if (u.active === false || (u.accountType ?? 'atlassian') !== 'atlassian') return { why: `Jira account ${account} is not an active person` };
  return { id: account };
}

// A comment desk posted itself, by its marker: its own text names no owner.
const DESK_COMMENT = /\([A-Z][A-Z0-9_]*-\d+\/desk-[a-z-]+\)/;
// Ticket `key`'s own text, its description then each comment not desk's own, as Jira keeps them (wiki
// markup, mentions as [~accountid:…]): {text} or {why}.
export function readTicketText(key, run = jira) {
  const r = run(['get', key, '--json']);
  if (r.status !== 0) return { why: `desk-jira get ${key}: ${lastLine(r)}` };
  let d;
  try { d = JSON.parse(r.stdout)?.fields?.description; } catch (e) { return { why: `desk-jira get ${key} --json printed no JSON (${e.message})` }; }
  const c = readComments(key, run);
  if (c.why) return { why: c.why };
  const said = c.comments.map((x) => (typeof x?.body === 'string' ? x.body : '')).filter((b) => b && !DESK_COMMENT.test(b));
  return { text: [typeof d === 'string' ? d : '', ...said].join('\n\n') };
}

// Ticket `key`'s Jira comments: {comments} or {why}.
export function readComments(key, run = jira) {
  const r = run(['comments', key, '--json']);
  if (r.status !== 0) return { why: `desk-jira comments ${key}: ${lastLine(r)}` };
  try { const c = JSON.parse(r.stdout); return { comments: Array.isArray(c) ? c : [] }; } catch (e) { return { why: `desk-jira comments ${key} printed no JSON (${e.message})` }; }
}

// Routes ticket `key` to `account` with comment `body`: assigned (read back by desk-jira assign), then
// commented unless a comment already carries its marker. -> {ok: true}; {assigned: true, why} where it was
// assigned but not commented, which the caller records so the next pass posts the comment; or {why}.
export function routeTicket(key, account, body, run = jira) {
  const a = run(['assign', key, account, '--route']);
  if (a.status !== 0) return { why: `desk-jira assign ${key} ${account} --route: ${lastLine(a)}` };
  const seen = readComments(key, run);
  if (seen.comments?.some((c) => String(c.body ?? '').includes(routeMarker(key)))) return { ok: true };
  const c = run(['comment', key, body]);
  return c.status === 0 ? { ok: true } : { assigned: true, why: `desk-jira comment ${key} failed: ${lastLine(c)}` };
}

// Assigns ticket `key` back to the person (`account`: §1 Jira account id, else the signed-in user).
// -> {ok} or {why}.
export function assignBack(key, run = jira, account = E.personOf() ?? 'me') {
  const r = run(['assign', key, account]);
  return r.status === 0 ? { ok: true } : { why: `desk-jira assign ${key} back: ${lastLine(r)}` };
}

// The answer to routed step `routed` on ticket `key`, from its comments (`comments(key)`, readComments'
// shape): {text, at}, null with none yet, or {why}.
export function readAnswer(key, routed, comments = readComments) {
  const c = comments(key);
  return c.why ? { why: c.why } : answerOf(c.comments, routed);
}

// The needs-you recommendation for a route drafted at §3 jira-route `ask`, with the command that makes it.
export const routeRecommendation = (key, who, body) => `Recommended: route it to ${who}, assigning it to them in Jira with this comment: ${JSON.stringify(body)}. To route it, run: node ~/.claude/desk/bin/route-step.mjs route ${key}`;

// ---- one route, and its answer ------------------------------------------------------------------------
// Shared by the parks the pass routes (pass/route-steps.mjs) and the person's tickets in no batch
// (routeIdle). Generators: each yields the reads and writes below and returns its outcome.
//   resolve-user {name}          -> {id} the one Jira user named exactly so, or {why}
//   resolve-account {account}    -> {id} where a mention's account is exactly one active person, or {why}
//   route {key, account, body}   -> routeTicket's answer
//   answer {key, routed}         -> readAnswer's answer
//   assign-back {key}            -> assignBack's answer

// Routing `key`'s step to `owner` with `ask` under §3 jira-route `perm`; where an owner the ticket names
// does not resolve exactly, to `fallback` (its role's §4 People owner) instead. Every outcome carries the
// `owner` it is for: {kind: 'could_do', why} (why null where jira-route is neither yes nor ask),
// {kind: 'dry'}, {kind: 'ask', account, body}, {kind: 'routed', account, uncommented?, body?} or
// {kind: 'failed', why}.
export function* routeStep({ key, owner, fallback = null, ask, perm, me = null, dry = false }) {
  if (perm !== 'yes' && perm !== 'ask') return { kind: 'could_do', why: null, owner };
  const acc = owner.account ? yield { type: 'resolve-account', account: owner.account } : yield { type: 'resolve-user', name: owner.name };
  if (!acc?.id) {
    if (owner.ticket && fallback) return yield* routeStep({ key, owner: fallback, ask, perm, me, dry });
    return { kind: 'could_do', why: acc?.why ?? 'the Jira user search gave no answer', owner };
  }
  if (dry) return { kind: 'dry', owner };
  const body = routeBody({ key, owner, ask, person: me ?? 'the assignee' });
  if (perm === 'ask') return { kind: 'ask', account: acc.id, body, owner };
  const r = yield { type: 'route', key, account: acc.id, body };
  if (r?.ok) return { kind: 'routed', account: acc.id, owner };
  if (r?.assigned) return { kind: 'routed', account: acc.id, uncommented: r.why, body, owner };
  return { kind: 'failed', why: r?.why ?? 'no answer', owner };
}

// A could_do that names an owner the ticket gave who did not resolve, and so is decided again by its
// role's §4 People row on the next pass, rather than left as it is. `ownerRole` is the role it records.
export const redecideByRole = (cd) => !!cd && !!cd.why && cd.role === TICKET_ROLE && !cd.by_role;

// A routed record once its comment is posted: without the comment it still owed.
export const settledRoute = ({ uncommented, body, ...h }) => h;

// Settling routed step `routed` on `key`: its comment posted first where the route left it owed, then
// their answer read and the ticket assigned back. -> {kind, commented} with kind 'uncommented' (+why),
// 'unread' (+why), 'waiting', 'dry' (+answer), 'not-back' (+why, answer) or 'back' (+answer); `commented`
// says the owed comment was posted on this call, so the caller records settledRoute(routed).
export function* settleStep({ key, routed: h, dry = false }) {
  let commented = false;
  if (h.uncommented) {
    if (dry) return { kind: 'waiting', commented };
    const r = yield { type: 'route', key, account: h.account, body: h.body };
    if (!r?.ok) return { kind: 'uncommented', why: r?.why ?? 'no answer', commented };
    commented = true;
  }
  const a = yield { type: 'answer', key, routed: h };
  if (a?.why) return { kind: 'unread', why: a.why, commented };
  if (!a?.text) return { kind: 'waiting', commented };
  if (dry) return { kind: 'dry', answer: a, commented };
  const back = yield { type: 'assign-back', key };
  if (!back?.ok) return { kind: 'not-back', why: back?.why ?? 'no answer', answer: a, commented };
  return { kind: 'back', answer: a, commented };
}

// ---- the person's own tickets in no batch ------------------------------------------------------------
// A ticket assigned to the person that the free-slot listing leaves out as outside work (candidates.mjs
// OUTSIDE_WHY: a decision, or access, key or infrastructure work) is in no batch, so nothing would ever
// move it. Each pass that lists candidates routes it as a park is routed, by its summary's role, else by
// the kind of word that left it out: a decision is the Product owner's, the rest the Infra and security
// owner's. What was done is kept in <standing state>/routed-tickets.json, one entry a ticket, so each is
// routed, recommended or named once: {to, role, account?, ask, at, routed?, body?, could_do?, why?,
// answered?}. Once routed and answered, it is assigned back to the person with the answer in its
// Decisions, and no longer reads as outside work (routedAnswered), so the listing offers it to admit.
export const ROUTED_FILE = 'routed-tickets.json';
export function readRouted(state) {
  try { const r = JSON.parse(readFileSync(join(state, ROUTED_FILE), 'utf8')); return r && typeof r === 'object' && !Array.isArray(r) ? r : {}; } catch { return {}; }
}
const writeRouted = (state, reg) => writeFileSync(join(state, ROUTED_FILE), `${JSON.stringify(reg, null, 2)}\n`);
// The keys whose routed step was answered.
export const routedAnswered = (state) => new Set(Object.entries(readRouted(state)).filter(([, h]) => h?.answered).map(([k]) => k));
// The register's entries still waiting on the person they were routed to: [{key, ...entry}].
export const routedWaiting = (state) => Object.entries(readRouted(state)).filter(([, h]) => h?.routed && !h.answered).map(([key, h]) => ({ key, ...h }));

const DECISION_WORD = /"(?:decide|decision|whether|policy|should we|adopt(?:ion)?)"/i;
// The owner of a left-out ticket's step: its summary's role, else the kind of word that left it out. null
// for a summary that reads as the person's own step.
export function idleRole({ summary = '', why = '' }, people = {}, { me = null } = {}) {
  if (PERSON_STEP.test(String(summary ?? ''))) return null;
  return stepRole({ text: summary, people, me }) ?? (DECISION_WORD.test(why) ? 'product-owner' : 'infra-owner');
}

// The ask's way out for a left-out ticket whose word is a false match ("policy" naming a policy page):
// admitting it anyway, naming the word.
export function admitAnyway({ key, why = '' }) {
  const word = /\("([^"]+)" in its /.exec(String(why))?.[1];
  return `If ${word ? `"${word}"` : 'the word'} does not mean that here, admit it anyway with /desk-admit ${key}.`;
}

// How a left-out ticket's could_do says its owner did not resolve.
const COULD_NOT = 'desk could not route it: ';
// The default reads and writes routeIdle makes.
const IDLE_IO = {
  text: (key) => readTicketText(key),
  comments: (key) => readComments(key),
  assignBack: (key) => assignBack(key),
  resolve: (name) => resolveAccount(name),
  resolveMention: (account) => resolveMention(account),
  route: (key, account, body) => routeTicket(key, account, body),
  record: () => {},
  ask: () => {},
};
// One pass's routing of the left-out tickets `left` ([{key, why, summary}], candidates.mjs slotRoute), with
// §3 jira-route `perm`, §4 People `people`, the person's name `me` and §1 Jira account id `meAccount`; `io`
// makes the reads and writes (IDLE_IO's shape: `record(key, answer, by)` keeps an answer in its Decisions,
// `ask(text, key)` raises one needs-you ask). -> the pass's lines. One left named for an owner its ticket
// gave who did not resolve is decided again by its role's §4 People row (redecideByRole), once.
export function routeIdle({ state, left, perm, people, me = null, meAccount = null, dry = false, now = Date.now(), io = {} }) {
  const x = { ...IDLE_IO, ...io };
  const handlers = { 'resolve-user': (a) => x.resolve(a.name), 'resolve-account': (a) => x.resolveMention(a.account), route: (a) => x.route(a.key, a.account, a.body),
    answer: (a) => readAnswer(a.key, a.routed, x.comments), 'assign-back': (a) => x.assignBack(a.key) };
  const reg = readRouted(state);
  const out = [];
  let changed = false;
  const keep = (key, entry) => { reg[key] = entry; changed = true; };
  const at = new Date(now).toISOString();
  for (const [key, h] of Object.entries(reg)) {
    if (!h?.routed || h.answered) continue;
    const s = drive(settleStep({ key, routed: h, dry }), handlers);
    const done = s.commented ? settledRoute(h) : h;
    if (s.commented) keep(key, done);
    if (s.kind === 'uncommented') out.push(`${key}: routed to ${h.to}, but its comment is still not posted (${s.why}): tried again next pass`);
    else if (s.kind === 'unread') out.push(`${key}: routed to ${h.to}, but its comments could not be read (${s.why}): still waiting on them`);
    else if (s.kind === 'dry') out.push(`${key}: ${h.to} answered: would assign it back to you (dry run)`);
    else if (s.kind === 'not-back') out.push(`${key}: ${h.to} answered, but it was not assigned back to you (${s.why}): tried again next pass`);
    else if (s.kind === 'back') {
      x.record(key, s.answer, `${h.to} (${roleLabel(h.role)})`);
      keep(key, { ...done, answered: s.answer.at });
      out.push(`${key}: ${h.to} answered on the ticket: assigned back to you with the answer in its Decisions, and offered to admit again`);
    }
  }
  for (const l of left) {
    const had = reg[l.key];
    const byRole = !!had && redecideByRole({ ...had, why: String(had.why ?? '').startsWith(COULD_NOT) ? had.why : null });
    if (had && !byRole) continue;
    const role = idleRole(l, people, { me });
    if (!role || rowIsPerson(role, people, { me })) { if (byRole) keep(l.key, { ...had, by_role: true }); continue; }
    // The owner the ticket's own text names for the step goes first, then the role's §4 People row; one
    // decided again goes by the row alone.
    let found;
    if (byRole) {
      const row = ownerOf(role, people, { me });
      found = row ? { owner: row, fallback: null } : null;
    } else {
      const tx = x.text(l.key);
      if (tx?.why) { out.push(`${l.key}: left out as outside work, but its text could not be read for who owns it (${tx.why}): read again next pass`); continue; }
      found = ownersFor(role, tx?.text, people, { me, meAccount });
    }
    if (!found) { if (byRole) keep(l.key, { ...had, by_role: true }); continue; }
    const ask = `the ticket "${oneLine(l.summary)}" reads as ${l.why}, which is yours to take or settle: take it, or answer here with what the work needs`;
    const o = drive(routeStep({ key: l.key, owner: found.owner, fallback: found.fallback, ask, perm, me, dry }), handlers);
    const owner = o.owner ?? found.owner;
    const who = `${owner.name} (${owner.label})`;
    const entry = { to: owner.name, role: owner.role, ask, at, ...(byRole ? { by_role: true } : {}) };
    if (o.kind === 'could_do') {
      const why = o.why ? `${COULD_NOT}${o.why}` : `config §3 jira-route is "${perm}", so desk left it with you`;
      if (dry) { out.push(`${l.key}: left out as outside work, and ${who} could take it, but ${why} (dry run)`); continue; }
      x.ask(`${l.key}, your own assigned ticket in no batch, was left out of the free-slot candidates as ${l.why}: ${who} could take that step, but ${why}. Route it to them yourself. ${admitAnyway(l)}`, l.key);
      keep(l.key, { ...entry, could_do: true, why });
      out.push(`${l.key}: left out as outside work, and ${who} could take it, but ${why}: named once in needs-you`);
    } else if (o.kind === 'dry') {
      out.push(`${l.key}: left out as outside work: would route it to ${who} (dry run)`);
    } else if (o.kind === 'ask') {
      x.ask(`${l.key}, your own assigned ticket in no batch, was left out of the free-slot candidates as ${l.why}. ${routeRecommendation(l.key, who, o.body)}. ${admitAnyway(l)}`, l.key);
      keep(l.key, { ...entry, account: o.account, body: o.body });
      out.push(`${l.key}: left out as outside work, for ${who}, and config §3 jira-route is "ask": recommended once in needs-you, with the comment drafted`);
    } else if (o.kind === 'failed') {
      out.push(`${l.key}: left out as outside work, for ${who}, but it was not routed (${o.why}): tried again next pass`);
    } else {
      keep(l.key, { ...entry, account: o.account, routed: true, ...(o.uncommented ? { uncommented: o.uncommented, body: o.body } : {}) });
      out.push(o.uncommented
        ? `${l.key}: left out as outside work: assigned to ${who} in Jira, but its comment was not posted (${o.uncommented}): the next pass posts it`
        : `${l.key}: left out as outside work: routed to ${who} in Jira, with the ask as a comment; it waits on them, not on you`);
    }
  }
  if (changed && !dry) writeRouted(state, reg);
  return out;
}
// Runs generator `gen` to its end, answering each action it yields with `handlers[action.type]`.
function drive(gen, handlers) {
  let r = gen.next();
  while (!r.done) r = gen.next(handlers[r.value.type](r.value));
  return r.value;
}

// ---- the command --------------------------------------------------------------------------------------
// Routes `key` as `route` ({to, role, account, body}) holds it, then `record(at, uncommented)` keeps it
// routed, returning why where it could not. -> exit code.
function routeRecorded(key, route, record) {
  const r = routeTicket(key, route.account, route.body);
  if (!r.ok && !r.assigned) { console.error(`${key}: not routed: ${r.why}`); return 11; }
  const unkept = record(new Date().toISOString(), r.assigned ? r.why : null);
  if (unkept) { console.error(`${key}: routed to ${route.to} in Jira, but not recorded (${unkept}): the next pass finds it assigned away`); return 11; }
  const how = r.assigned ? `, but its comment was not posted (${r.why}): the next pass posts it` : ' with the comment shown';
  console.log(`${key}: routed to ${route.to} (${roleLabel(route.role)})${how}; it waits on them, and comes back to you once they answer on the ticket`);
  return 0;
}
const owed = (uncommented, body) => (uncommented ? { uncommented, body } : {});

const usage = () => { console.error('usage: route-step.mjs route <KEY>'); return 2; };
// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = { route: routeCommand };
const main = ([verb, ...args]) => (Object.hasOwn(SUBCOMMANDS, verb) ? SUBCOMMANDS[verb] : usage)(...args);

function routeCommand(key) {
  if (!key || !E.SAFE_ID.test(key)) return usage();
  const queue = join(E.runBin(), 'queue.mjs');
  const got = spawnSync('node', [queue, 'get', key], { encoding: 'utf8' });
  let t = null;
  try { t = JSON.parse(got.stdout); } catch { /* below */ }
  if (got.status !== 0 || !t) {
    // A ticket in no batch: the route routeIdle recorded for it at `ask`.
    const state = E.stateDir();
    const reg = readRouted(state);
    const h = reg[key];
    if (!h?.account || !h.body || h.routed) { console.error(`${key}: neither its park nor desk's routed tickets hold a route to make: nothing routed`); return 11; }
    return routeRecorded(key, h, (at, unc) => {
      const { body, ...rest } = h;
      reg[key] = { ...rest, routed: true, at, ...owed(unc, body) };
      try { writeRouted(state, reg); return null; } catch (e) { return e.message; }
    });
  }
  // A ticket done on an open PR: the route its review gaps were drafted (gap_step.route, for that PR).
  const gaps = t.state === 'done' && t.gap_step?.route && t.result?.pr != null && Number(t.gap_step.pr) === Number(t.result.pr);
  const route = gaps ? t.gap_step.route : t.park?.route;
  if ((t.state !== 'parked' && !gaps) || !route?.account || !route.body) { console.error(`${key}: ${gaps || t.state === 'done' ? 'its PR\'s review gaps hold' : 'its park holds'} no route to make: nothing routed`); return 11; }
  return routeRecorded(key, route, (at, unc) => {
    const routed = { to: route.to, role: route.role, account: route.account, at, ask: route.ask, ...owed(unc, route.body) };
    const fields = gaps ? [`gap_step=${JSON.stringify({ pr: t.gap_step.pr, routed })}`] : [`park.routed=${JSON.stringify(routed)}`, 'park.route=null'];
    const w = spawnSync('node', [queue, 'set', key, ...fields], { encoding: 'utf8' });
    return w.status === 0 ? null : lastLine(w);
  });
}

if (isMain(import.meta.url, process.argv[1])) process.exit(main(process.argv.slice(2)));
