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
// Which role a step needs: the role its worker named in the park file (`needs_role`), else a person of
// §4 People the park text names, else the role its words read as (ROLE_WORDS). A step the person takes
// themselves (an answer, an approval, a sign-in or a run on their machine) needs no one else (AC5 of the
// ticket that added this), and neither does a role whose row is `none`, unset or the person.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import * as E from './desk-env.mjs';

// The §4 People roles a step can need, by config id, with the words a comment names each by.
export const ROLES = Object.freeze({
  designer: 'Designer',
  'product-owner': 'Product owner',
  'infra-owner': 'Infra and security owner',
  'code-reviewer': 'Code reviewer',
});
// Why the person cannot take a step of each role, for the routing comment.
const ROLE_WHY = Object.freeze({
  designer: 'it is a design call, which config §4 People gives to the Designer',
  'product-owner': 'it is a product or wording call, which config §4 People gives to the Product owner',
  'infra-owner': 'it needs access or infrastructure outside the repo, which config §4 People gives to the Infra and security owner',
  'code-reviewer': 'it needs the review account or a review only the Code reviewer runs',
});
// The worker's word for a step the person takes themselves.
export const PERSON_ROLE = 'you';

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
export const nameOf = (row) => String(row ?? '').split(/\s*[(,;:]|\s+@|\s+[—–-]\s/)[0].trim();
// A row naming no one: unset, `none` or a TODO.
const unsetRow = (v) => { const s = String(v ?? '').trim(); return !s || E.isNone(s) || /^todo\b/i.test(s); };
// A row naming the person: `you`, or the person's own name.
const isPerson = (row, me) => /^you\b/i.test(String(row ?? '').trim()) || (!!me && nameOf(row).toLowerCase() === String(me).trim().toLowerCase());
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The role a parked step needs: `needsRole` (the park file's needs_role) where it names one of ROLES, or
// PERSON_ROLE; else the role of a §4 People person `text` names, other than the person; else the role its
// words read as. null for a step the person takes, or one no role's words name. `people` maps each role id
// to its row's value.
export function stepRole({ needsRole = null, text = '', people = {}, me = null } = {}) {
  const n = String(needsRole ?? '').trim().toLowerCase();
  if (n === PERSON_ROLE) return null;
  if (Object.hasOwn(ROLES, n)) return n;
  const q = String(text ?? '');
  if (PERSON_STEP.test(q)) return null;
  for (const id of Object.keys(ROLES)) {
    const row = people[id];
    if (unsetRow(row) || isPerson(row, me)) continue;
    const name = nameOf(row);
    if (name && new RegExp(`\\b${escape(name)}\\b`, 'i').test(q)) return id;
  }
  return ROLE_WORDS.find(([, re]) => re.test(q))?.[0] ?? null;
}

// Who takes a step of `role`: { role, label, name }, or null where its row names no one or names the
// person. A design step goes to the product owner where the Designer row is `none`, as gate 1 has it.
export function ownerOf(role, people = {}, { me = null } = {}) {
  const id = role === 'designer' && unsetRow(people.designer) ? 'product-owner' : role;
  const row = people[id];
  if (!Object.hasOwn(ROLES, id) || unsetRow(row) || isPerson(row, me)) return null;
  return { role: id, label: ROLES[id], name: nameOf(row) || String(row).trim() };
}

// The step's owner, or null where it stays the person's: stepRole, then ownerOf.
export function stepOwner({ needsRole = null, text = '', people = {}, me = null } = {}) {
  const role = stepRole({ needsRole, text, people, me });
  return role ? ownerOf(role, people, { me }) : null;
}

// The marker a routing comment ends with, so a second pass never posts it twice.
export const routeMarker = (key) => `(${key}/desk-route)`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// The routing comment: the exact ask, why the person cannot take it, what desk does once it is answered.
export function routeBody({ key, owner, ask, person = 'the assignee', why = null }) {
  return [
    `${owner.name}, desk needs one step on ${key} that config gives to you as ${owner.label}: ${oneLine(ask)}`,
    `${person} cannot take it: ${why ?? ROLE_WHY[owner.role] ?? `config §4 People gives it to the ${owner.label}`}.`,
    `Answer with a comment on this ticket. Desk then records your answer in the ticket's Decisions, assigns ${key} back to ${person} and carries on with it, with no step from ${person}.`,
    routeMarker(key),
  ].join('\n\n');
}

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

// The §4 People rows, by role id.
export function peopleRows(value = (id) => E.configValue(id)) {
  const out = {};
  for (const id of Object.keys(ROLES)) { try { out[id] = value(id) ?? null; } catch { out[id] = null; } }
  return out;
}
// The person, as §4 People and the routing comment name them: §1 Name, else §1 Jira display name.
export function personName(value = (id) => E.configValue(id)) {
  for (const id of ['name', 'jira-display-name']) { try { const v = value(id); if (!unsetRow(v)) return String(v).trim(); } catch { /* unset */ } }
  return null;
}

const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status ?? r.signal}`;
const jira = (args) => spawnSync('desk-jira', args, { encoding: 'utf8', env: process.env, timeout: 60_000, maxBuffer: 16 << 20 });

// The Jira account of the person named `name`: {id} where exactly one active user matches it, else {why}.
export function resolveAccount(name, run = jira) {
  const r = run(['users', name]);
  if (r.status !== 0) return { why: `desk-jira users "${name}": ${lastLine(r)}` };
  const users = String(r.stdout ?? '').split('\n').filter(Boolean).map((l) => { const [id, ...n] = l.split('\t'); return { id, name: n.join('\t') }; });
  const exact = users.filter((u) => u.name.toLowerCase() === String(name).toLowerCase());
  const pick = exact.length ? exact : users;
  if (pick.length === 1) return { id: pick[0].id };
  return { why: pick.length ? `${pick.length} Jira users match "${name}" (${pick.map((u) => u.name).join(', ')})` : `no Jira user matches "${name}"` };
}

// Ticket `key`'s Jira comments: {comments} or {why}.
export function readComments(key, run = jira) {
  const r = run(['comments', key, '--json']);
  if (r.status !== 0) return { why: `desk-jira comments ${key}: ${lastLine(r)}` };
  try { const c = JSON.parse(r.stdout); return { comments: Array.isArray(c) ? c : [] }; } catch (e) { return { why: `desk-jira comments ${key} printed no JSON (${e.message})` }; }
}

// Routes ticket `key` to `account` with comment `body`: assigned (read back by desk-jira assign), then
// commented unless a comment already carries its marker. -> {ok: true} or {why}.
export function routeTicket(key, account, body, run = jira) {
  const a = run(['assign', key, account, '--route']);
  if (a.status !== 0) return { why: `desk-jira assign ${key} ${account} --route: ${lastLine(a)}` };
  const seen = readComments(key, run);
  if (seen.comments?.some((c) => String(c.body ?? '').includes(routeMarker(key)))) return { ok: true };
  const c = run(['comment', key, body]);
  return c.status === 0 ? { ok: true } : { why: `assigned, but desk-jira comment ${key} failed: ${lastLine(c)}` };
}

// Assigns ticket `key` back to the person (§1 Jira account id, else the signed-in user). -> {ok} or {why}.
export function assignBack(key, run = jira) {
  const r = run(['assign', key, E.personOf() ?? 'me']);
  return r.status === 0 ? { ok: true } : { why: `desk-jira assign ${key} back: ${lastLine(r)}` };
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
// The owner of a left-out ticket's step: its summary's role, else the kind of word that left it out.
export function idleOwner({ summary = '', why = '' }, people = {}, { me = null } = {}) {
  const role = stepRole({ text: summary, people, me }) ?? (DECISION_WORD.test(why) ? 'product-owner' : 'infra-owner');
  return ownerOf(role, people, { me });
}

// The default reads and writes routeIdle makes.
const IDLE_IO = {
  comments: (key) => readComments(key),
  assignBack: (key) => assignBack(key),
  resolve: (name) => resolveAccount(name),
  route: (key, account, body) => routeTicket(key, account, body),
  record: () => {},
  ask: () => {},
};
// One pass's routing of the left-out tickets `left` ([{key, why, summary}], candidates.mjs slotRoute), with
// §3 jira-route `perm`, §4 People `people` and the person's name `me`; `io` makes the reads and writes
// (IDLE_IO's shape: `record(key, answer, by)` keeps an answer in its Decisions, `ask(text, key)` raises one
// needs-you ask). -> the pass's lines.
export function routeIdle({ state, left, perm, people, me = null, dry = false, now = Date.now(), io = {} }) {
  const x = { ...IDLE_IO, ...io };
  const reg = readRouted(state);
  const out = [];
  let changed = false;
  const at = new Date(now).toISOString();
  for (const [key, h] of Object.entries(reg)) {
    if (!h?.routed || h.answered) continue;
    const c = x.comments(key);
    if (c.why) { out.push(`${key}: routed to ${h.to}, but its comments could not be read (${c.why}): still waiting on them`); continue; }
    const a = answerOf(c.comments, h);
    if (!a) continue;
    if (dry) { out.push(`${key}: ${h.to} answered: would assign it back to you (dry run)`); continue; }
    const back = x.assignBack(key);
    if (!back.ok) { out.push(`${key}: ${h.to} answered, but it was not assigned back to you (${back.why}): tried again next pass`); continue; }
    x.record(key, a, `${h.to} (${ROLES[h.role] ?? h.role})`);
    reg[key] = { ...h, answered: a.at };
    changed = true;
    out.push(`${key}: ${h.to} answered on the ticket: assigned back to you with the answer in its Decisions, and offered to admit again`);
  }
  for (const l of left) {
    if (reg[l.key]) continue;
    const owner = idleOwner(l, people, { me });
    if (!owner) continue;
    const who = `${owner.name} (${owner.label})`;
    const ask = `the ticket "${oneLine(l.summary)}" reads as ${l.why}, which is yours to take or settle: take it, or answer here with what the work needs`;
    const leftWith = (why) => {
      x.ask(`${l.key}, your own assigned ticket in no batch, was left out of the free-slot candidates as ${l.why}: ${who} could take that step, but ${why}. Route it to them yourself, or admit it with /desk-admit ${l.key}.`, l.key);
      reg[l.key] = { to: owner.name, role: owner.role, ask, at, could_do: true, why };
      changed = true;
      out.push(`${l.key}: left out as outside work, and ${who} could take it, but ${why}: named once in needs-you`);
    };
    if (dry) { out.push(`${l.key}: left out as outside work: would route it to ${who} (dry run)`); continue; }
    if (perm !== 'yes' && perm !== 'ask') { leftWith(`config §3 jira-route is "${perm}", so desk left it with you`); continue; }
    const acc = x.resolve(owner.name);
    if (!acc?.id) { leftWith(`desk could not route it: ${acc?.why ?? 'the Jira user search gave no answer'}`); continue; }
    const body = routeBody({ key: l.key, owner, ask, person: me ?? 'the assignee' });
    if (perm === 'ask') {
      x.ask(`${l.key}, your own assigned ticket in no batch, was left out of the free-slot candidates as ${l.why}. Recommended: route it to ${who}, assigning it to them in Jira with this comment: ${JSON.stringify(body)}. To route it, run: node ~/.claude/desk/bin/route-step.mjs route ${l.key}`, l.key);
      reg[l.key] = { to: owner.name, role: owner.role, account: acc.id, ask, body, at };
      changed = true;
      out.push(`${l.key}: left out as outside work, for ${who}, and config §3 jira-route is "ask": recommended once in needs-you, with the comment drafted`);
      continue;
    }
    const r = x.route(l.key, acc.id, body);
    if (!r.ok) { out.push(`${l.key}: left out as outside work, for ${who}, but it was not routed (${r.why}): tried again next pass`); continue; }
    reg[l.key] = { to: owner.name, role: owner.role, account: acc.id, ask, at, routed: true };
    changed = true;
    out.push(`${l.key}: left out as outside work: routed to ${who} in Jira, with the ask as a comment; it waits on them, not on you`);
  }
  if (changed && !dry) writeRouted(state, reg);
  return out;
}

// ---- the command --------------------------------------------------------------------------------------
// A ticket in no batch whose route the register holds, at `ask`: routed as recorded. -> exit code.
function routeRegistered(key) {
  const state = E.stateDir();
  const reg = readRouted(state);
  const h = reg[key];
  if (!h?.account || !h.body || h.routed) { console.error(`${key}: neither its park nor desk's routed tickets hold a route to make: nothing routed`); return 11; }
  const r = routeTicket(key, h.account, h.body);
  if (r.why) { console.error(`${key}: not routed: ${r.why}`); return 11; }
  reg[key] = { ...h, routed: true, at: new Date().toISOString() };
  delete reg[key].body;
  writeRouted(state, reg);
  console.log(`${key}: routed to ${h.to} (${ROLES[h.role] ?? h.role}) with the comment shown; it waits on them, and comes back to you once they answer on the ticket`);
  return 0;
}

function main(argv) {
  const [verb, key] = argv;
  if (verb !== 'route' || !key || !E.SAFE_ID.test(key)) {
    console.error('usage: route-step.mjs route <KEY>');
    return 2;
  }
  const queue = join(E.runBin(), 'queue.mjs');
  const got = spawnSync('node', [queue, 'get', key], { encoding: 'utf8' });
  let t = null;
  try { t = JSON.parse(got.stdout); } catch { /* below */ }
  const route = t?.park?.route;
  if (got.status !== 0 || !t) return routeRegistered(key);
  if (t.state !== 'parked' || !route?.account || !route.body) { console.error(`${key}: its park holds no route to make: nothing routed`); return 11; }
  const r = routeTicket(key, route.account, route.body);
  if (r.why) { console.error(`${key}: not routed: ${r.why}`); return 11; }
  const routed = { to: route.to, role: route.role, account: route.account, at: new Date().toISOString(), ask: route.ask };
  const w = spawnSync('node', [queue, 'set', key, `park.routed=${JSON.stringify(routed)}`, 'park.route=null'], { encoding: 'utf8' });
  if (w.status !== 0) { console.error(`${key}: routed to ${route.to} in Jira, but not recorded on its park (${lastLine(w)}): the next pass finds it assigned away`); return 11; }
  console.log(`${key}: routed to ${route.to} (${ROLES[route.role] ?? route.role}) with the comment shown; it waits on them, and comes back to you once they answer on the ticket`);
  return 0;
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) process.exit(main(process.argv.slice(2)));
