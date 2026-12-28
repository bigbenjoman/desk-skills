// suite: needs-you: what waits on a colleague is listed as waiting, and one reminder goes out on the person's yes
// layer: L1
// covers: desk/bin/needs-you-waiting.mjs desk/bin/pass/ticketless-prs.mjs
// needs-you's list, count and record over one fixture queue under a throwaway HOME, DESK_HOME and config root.
// GitHub and Jira are stand-ins given as its reads, so nothing leaves this process.
import {
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

const T = scratch('needs-you-waiting-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k.startsWith('AUTOPILOT_')) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_LOCK_DIR: join(T, 'locks'), DESK_SKILLS_DIR: join(T, 'skills') });
mkdirSync(process.env.DESK_LOCK_DIR, { recursive: true });

const N = await import('../desk/bin/needs-you.mjs');
const { loadRepos, shownRepos } = await import('../desk/bin/desk-q-model.mjs');
const { addAsk } = await import('../desk/bin/asks.mjs');
const { pickUnblock } = await import('../desk/bin/unblock-pass.mjs');
const { remindAfter, workingDays } = await import('../desk/bin/needs-you-waiting.mjs');

let fails = 0;
const t = (name, got, want) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'FAIL'} ${name}: ${g}${g === w ? '' : ` (want ${w})`}`);
};

const SLUG = 'acme__wait', DAY = 86400e3, NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();
const old = ago(20 * DAY), fresh = ago(3600e3);
const rows = (o) => Object.entries(o).map(([k, v]) => `| ${k} | \`${v}\` |`).join('\n');
// The repo's config, queue and heartbeat, with no one reminded yet. `remind` is the §3b row, left out where undefined.
function world({ tickets, batch = {}, remind }) {
  const dir = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG), q = join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json'), state = join(process.env.HOME, '.desk-autopilot', SLUG);
  for (const d of [dir, join(process.env.DESK_HOME, 'repos', SLUG), join(state, 'orchestrators'), join(T, 'repo')]) mkdirSync(d, { recursive: true });
  rmSync(join(state, 'reminders.json'), { force: true });
  writeFileSync(join(dir, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n${rows({ 'GitHub repo': 'acme/wait', 'Default branch': 'main' })}\n\n`
    + `## 1. Who you are\n\n| Field | Value |\n|---|---|\n${rows({ 'GitHub handle': 'acme-dev', 'Jira display name': 'Avery Dev' })}\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n${rows({ 'Primary repo root': join(T, 'repo') })}\n\n`
    + `## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n${['read-others', 'autopilot-merge', 'pr-merge-green'].map((k) => `| \`${k}\` | x | \`ask\` | \`yes\` |`).join('\n')}\n\n`
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Batches run by | \`supervisor\` | \`session\` |\n${remind === undefined ? '' : `| Remind a colleague after (working days) | \`3\` | \`${remind}\` |\n`}\n`
    + `## 4. Repo\n\n| Field | Value |\n|---|---|\n${rows({ 'Main deploys production': 'no', 'Local review command': '/desk-review' })}\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | \`Avery Dev (@acme-dev), Chris Anthony (@mousedown)\` | \`yes\` |\n| Designer | \`Joni Park (@joni-p)\` | \`yes\` |\n`);
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'wait-batch', concurrency: 2, supervised: false, ...batch, tickets: Object.fromEntries(Object.entries(tickets).map(([key, v]) => [key, { key, added_at: ago(DAY), ...v }])) }));
  writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: q, batch: 'wait-batch', pid: 1, at: ago(60e3) }));
}
const APPROVE = 'approval: GitHub needs an approving review: a person approves it before desk merges it';
const own = (pr, more = {}, status = {}) => ({ state: 'done', lane: 'A', result: { pr }, merge_blocked: APPROVE, ...more,
  pr_status: { pr, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', head: `h${pr}`, author: 'acme-dev', approvals: [], at: ago(60e3), checks: [{ name: 'build', status: 'completed', conclusion: 'success' }], ...status } });
const asked = (pr, at) => ({ approval_asked: { pr, head: `h${pr}`, to: ['mousedown'], at } });
const route = (key, to, at) => ({ state: 'parked', lane: 'A', park: { question: 'Which layout?', since: at, routed: { to, role: 'designer', account: `acc-${key}`, at, ask: 'Which layout?' } } });

// GitHub as the list reads it: the PRs put on it, and no other.
const GH = new Map();
const openOn = (pr, login = 'mousedown', more = {}) => GH.set(pr, { state: 'OPEN', headRefOid: `h${pr}`, reviewRequests: login ? [{ __typename: 'User', login }] : [], reviews: [], ...more });
const READS = { pr: (_r, pr) => (GH.has(pr) ? { v: GH.get(pr), err: '' } : { v: null, err: 'HTTP 502' }), ticket: () => null, git: () => null, fetch: () => false, merged: () => null, ciRed: () => [] };
const list = (reads = null, now = NOW) => N.listItems({ word: 'wait', reads, now });
// A reminder's key without the id of the requests it names.
const whose = (key) => key.replace(/^(remind:[^:]+):[0-9a-f]{8}$/, '$1');
const keys = (xs) => xs.map((i) => whose(i.key)).sort().join();
const collected = (reads = null) => N.collect({ word: 'wait', reads, now: NOW });

// ---- AC1: a request desk made, one made by hand on GitHub that a pass read, one on a PR held for a step of the person's, and none
{
  world({ tickets: { 'W-1': own(401, asked(401, old)), 'W-2': own(402), 'W-3': own(403, { ...asked(403, fresh), merge_blocked: 'merge hold: apply the migration first — `db/**`' }), 'W-4': own(404) },
    batch: { review_requests: [{ pr: 402, key: 'W-2', waiting_on: ['joni-p'], asked_at: { 'joni-p': fresh } }] } });
  const l = list();
  t('AC1 a ticket\'s PR with a standing review request is in waiting, with who and since when', l.waiting.map((i) => [i.key, i.pr, i.waiting_on.join(), i.since]),
    [['W-1', 401, 'mousedown', old], ['W-2', 402, 'joni-p', fresh], ['W-3', 403, 'mousedown', fresh]]);
  t('AC1 and not in items, but for one with a step of the person\'s own on it', [keys(l.items), l.items.find((i) => i.key === 'W-4')?.fyi, l.items.find((i) => i.key === 'W-3')?.fyi ?? false], ['W-3,W-4', true, false]);
  t('AC1 the list says whom it waits on', N.listText(collected()).includes(' Waiting on mousedown: PR #401 (W-1), a review requested from them since '), true);
  // Handing it to a reviewer puts the ticket off, which does not take it out of waiting.
  const nc = N.needsCount(loadRepos(NOW, 'wait').find((r) => r.slug === SLUG && r.batch == null));
  t('AC1 desk-q counts it nowhere, and still draws it for information', [[...nc.fyiRows.keys()].map((x) => x.t.key).sort(), nc.shown], [['W-1', 'W-2', 'W-4'], l.count]);

  // ---- AC7: answered or merged since the last pass, as GitHub has it when the list runs
  openOn(401); openOn(402, 'joni-p'); openOn(403);
  t('AC7 while GitHub lists the request it stays in waiting', keys(list(READS).waiting), 'W-1,W-2,W-3');
  openOn(401, null, { reviews: [{ author: { login: 'mousedown' }, state: 'CHANGES_REQUESTED', submittedAt: fresh, commit: { oid: 'h401' } }] });
  openOn(402, 'joni-p', { state: 'MERGED' });
  const after = list(READS), back = after.items.find((i) => i.key === 'W-1');
  t('AC7 answered, or its PR merged, it leaves waiting at the next list', [keys(after.waiting), keys(after.items)], ['W-3', 'W-1,W-3,W-4']);
  t('AC7 and what the reviewer answered is the person\'s', [back?.question.includes('@mousedown requested changes, so settle them'), back?.fyi ?? false], [true, false]);
  GH.delete(403);
  t('AC7 one GitHub could not read stays as the pass read it', keys(list(READS).waiting), 'W-3');
  // Approved since, while the merge driver's note still says it wants an approval.
  const approval = { reviews: [{ author: { login: 'mousedown' }, state: 'APPROVED', submittedAt: fresh, commit: { oid: 'h401' } }] };
  const on401 = (more) => { openOn(401, null, { ...approval, ...more }); const l = list(READS); return [keys(l.waiting), l.items.find((i) => i.key === 'W-1')?.question.includes('still wants an approval') ?? null]; };
  t('AC7 approved, it is on no list where the approval was all it wanted, and the person\'s where GitHub wants another', [on401({ reviewDecision: 'APPROVED' }), on401({ reviewDecision: 'REVIEW_REQUIRED' })], [['W-3', null], ['W-3', true]]);
  const listed = (more) => { openOn(401, null, { ...approval, reviewDecision: 'APPROVED', ...more }); return list(READS).items.some((i) => i.key === 'W-1'); };
  t('AC7 approved and since closed, or put back to draft, it is still the person\'s', [listed({ state: 'CLOSED' }), listed({ isDraft: true })], [true, true]);
  world({ tickets: { 'W-1': own(401, { ...asked(401, old), hold_read: { pr: 401, head: 'h401', files: ['db/1.sql'], hold: 'merge hold: apply the migration first — `db/**`' } }) } });
  openOn(401, null, { ...approval, reviewDecision: 'APPROVED' });
  t('AC7 approved, with a merge hold only the pass has read, it is the person\'s for that hold', list(READS).items.map((i) => [i.key, i.question.includes('apply the migration first')]), [['W-1', true]]);
}

// ---- AC1: a review asked for on a PR its worker is still on, on a rework's new PR, whose first one merged (while its
// worker runs, and once it is done), on one a spawn took off its ticket, on one that has merged since a pass recorded
// it, and on another PR of a ticket whose own waits on the person
{
  const rec = (pr, n) => ({ pr, key: `W-${n + 1}`, waiting_on: ['joni-p'], asked_at: { 'joni-p': fresh } }), running = { state: 'running', lane: 'A' }, once = { merged_at: old, merged_pr: [{ pr: 390, url: null }] };
  world({ tickets: { 'W-1': { ...running, draft_pr: 401 }, 'W-2': { ...running, ...once, draft_pr: 402 }, 'W-3': own(403, { ...asked(403, fresh), ...once }), 'W-4': own(404, once), 'W-5': running, 'W-6': own(406, { ...asked(406, old), merged_at: old }), 'W-7': own(407) },
    batch: { review_requests: [401, 402, 403, 404, 405, 406, 408].map(rec).filter((p) => p.pr !== 403) } });
  GH.clear();
  const l = list(READS);
  t('AC1 each waits on its reviewer, and the merged one on nobody', l.waiting.map((i) => [i.key, i.pr, i.waiting_on.join(), i.since]),
    [['W-1', 401, 'joni-p', fresh], ['W-2', 402, 'joni-p', fresh], ['W-3', 403, 'mousedown', fresh], ['W-4', 404, 'joni-p', fresh], ['W-5', 405, 'joni-p', fresh], ['W-7', 408, 'joni-p', fresh]]);
  t('AC1 and none is in items, but for the one whose own PR no one was asked to review', keys(l.items), 'W-7');

  // One ticket with two open PRs, each waiting on a review, and one with two and none recorded as its own.
  world({ remind: '3', tickets: { 'W-1': own(401, asked(401, old)), 'W-2': running }, batch: { review_requests: [[409, 'W-1'], [410, 'W-2'], [411, 'W-2']].map(([pr, key]) => ({ pr, key, waiting_on: ['mousedown'], asked_at: { mousedown: old } })) } });
  const two = list();
  t('AC1 every PR of a ticket that waits on a review is in waiting, and none in items as the ticket\'s', [two.waiting.map((i) => [i.key, i.pr]), two.items.filter((i) => i.key.startsWith('W-')).length], [[['W-1', 401], ['W-1', 409], ['W-2', 410], ['W-2', 411]], 0]);
  t('AC4 and the reminder names each', two.items.map((i) => [whose(i.key), i.contract.blocked]), [['remind:chris-anthony', '#401, #409, #410 and #411']]);
  t('AC1 each is said to be off the person\'s list where the ticket is', two.waiting.every((i) => i.question.includes('off your list')), true);
}

// ---- DS-2019: a review asked for on a PR since put back to draft, which the person holds until another PR merges
{
  const lists = (draft_hold) => {
    world({ remind: '3', tickets: { 'W-1': own(401, { ...asked(401, old), merge_blocked: null, undraft: { call: 'held', pr: 401 }, ...(draft_hold ? { draft_hold } : {}) }, { isDraft: true }) },
      batch: { review_requests: [{ pr: 401, key: 'W-1', waiting_on: ['joni-p'], asked_at: { 'joni-p': old } }] } });
    const l = list();
    return [keys(l.waiting), keys(l.items)];
  };
  const hold = (state) => ({ pr: 401, repo: 'acme/web', n: 9, reason: 'web first', at: fresh, seen: { for: fresh, state, unread: null } });
  t('DS-2019 AC1 while that hold waits, nobody is said to owe it a review or offered a reminder', lists(hold('OPEN')), ['', '']);
  const both = ['W-1', 'W-1,remind:chris-anthony,remind:joni-park'];
  t('DS-2019 AC1 with no hold, or once it is over, both are', [lists(null), lists(hold('MERGED'))], [both, both]);
}

// ---- a list of one item's key reads GitHub for that key's PRs alone
{
  const waits = (pr, more) => ({ pr, waiting_on: ['mousedown'], asked_at: { mousedown: old }, ...more });
  world({ tickets: { 'W-1': own(401, asked(401, old)), 'W-2': own(402, asked(402, old)) }, batch: { ticketless_prs: [waits(406, { title: 'x', branch: 'feat/x', since: old }), waits(407, { title: 'y', branch: 'feat/y', since: old })] } });
  GH.clear();
  for (const pr of [401, 402, 406, 407]) openOn(pr);
  const readFor = (only) => { const seen = new Set(); N.listItems({ word: 'wait', now: NOW, ...(only ? { only } : {}), reads: { ...READS, pr: (r, pr) => { seen.add(pr); return READS.pr(r, pr); } } }); return [...seen].sort(); };
  t('a list of one key reads that ticket\'s PR, or that ticketless PR, and no other; the whole list reads each', [readFor('W-1'), readFor('ticketless:406'), readFor('ask:1'), readFor(null)], [[401], [406], [], [401, 402, 406, 407]]);
}

// ---- AC1: since when, where a pass saw the request before desk's own record of it, and where one of two has answered
{
  const late = asked(401, fresh), rec = [{ pr: 401, key: 'W-1', waiting_on: ['mousedown'], asked_at: { mousedown: old } }], HOLD = 'merge hold: apply the migration first — `db/**`';
  const since = (more, status) => { world({ tickets: { 'W-1': own(401, { ...late, ...more }, status) }, batch: { review_requests: rec } }); return list().waiting[0]?.since; };
  t('AC1 a request that has stood since a pass first saw it counts from then, and one answered and asked again from the second', [since(), since({}, { answers: [{ by: 'mousedown', state: 'COMMENTED', at: ago(2 * 3600e3) }] })], [old, fresh]);
  const said = (more) => { since(more); return [list().waiting[0].question.includes('off your list'), N.listText(collected()).includes('its ticket is on your list too, for another step')]; };
  t('AC1 it is said to be off the person\'s list only where it is', [said(), said({ merge_blocked: HOLD })], [[true, false], [false, true]]);
  world({ tickets: {}, batch: { ticketless_prs: [{ pr: 406, title: 'x', branch: 'feat/x', since: old, waiting_on: ['mousedown', 'joni-p'], asked_at: { mousedown: old, 'joni-p': fresh } }] } });
  openOn(406, 'joni-p');
  t('AC1 on a PR no ticket owns it is since the earliest of those still asked', list(READS).waiting.map((i) => [i.waiting_on.join(), i.since]), [['joni-p', fresh]]);
}

// ---- AC1 and AC7: a team's request,which one read names by its slug and another with its organisation
{
  world({ tickets: { 'W-1': own(401) }, remind: '3', batch: { review_requests: [{ pr: 401, key: 'W-1', waiting_on: ['web'], asked_at: { web: old }, no_person: ['web'] }], ticketless_prs: [{ pr: 406, title: 'x', branch: 'feat/x', since: old, waiting_on: ['web'] }] } });
  const team = { reviewRequests: [{ __typename: 'Team', name: 'Web', slug: 'acme/web' }] };
  openOn(401, null, team); openOn(406, null, team);
  const l = list(READS);
  t('AC7 a team\'s request that stands stays in waiting, with since when, and no one is offered a reminder for it', [keys(l.waiting), l.waiting.find((i) => i.key === 'W-1')?.since, keys(l.items)], ['W-1,ticketless:406', old, '']);
}

// ---- AC3: other people's PRs are for information, in no count, and never pushed
{
  world({ tickets: { 'Q-1': { state: 'triaged', lane: 'A' } } });
  const others = { ...READS, othersPrs: () => [{ number: 14, author: { login: 'bob' }, createdAt: fresh, reviewDecision: '', mergeStateStatus: 'DIRTY' }] };
  const l = list(others);
  t('AC3 they are listed for information and counted nowhere', [l.items.map((i) => [i.key, i.fyi]), l.count], [[['others-prs', true]], 0]);
  t('AC3 and never pushed', pickUnblock(collected(others).items, SLUG, NOW + 30 * DAY), null);
}

// ---- AC4: the working days a request has stood, on this computer's clock (4 December 2026 is a Friday)
{
  const at = (...a) => new Date(2026, 11, ...a).getTime();
  t('AC4 a weekend counts for nothing', [[at(4, 15), at(7, 14, 59)], [at(4, 15), at(7, 15)], [at(5, 12), at(7, 23)], [at(5, 12), at(8)], [at(7, 9), at(14, 9)]].map(([a, b]) => workingDays(a, b)), [0, 1, 0, 1, 5]);
  t('AC4 a time that does not read has stood for none', workingDays(NaN, NOW), 0);
}

// ---- AC4 to AC6: one item a person, over a ticket's PR, a PR no ticket owns and a routed step
const full = (remind) => world({ remind, tickets: { 'W-1': own(401, asked(401, old)), 'W-5': own(405, asked(405, fresh)), 'W-6': route('W-6', 'Chris Anthony', old), 'W-7': route('W-7', 'Joni Park', old) },
  batch: { ticketless_prs: [{ pr: 406, title: 'x', branch: 'feat/x', since: old, waiting_on: ['mousedown', 'acme/web'], asked_at: { mousedown: old } }] } });
const reminders = (now = NOW) => list(null, now).items.filter((i) => i.kind === 'remind');
const CHRIS = 'remind:chris-anthony', chris = (now) => reminders(now).find((i) => whose(i.key) === CHRIS);
{
  full('3');
  t('AC4 one item names each person', keys(reminders()), `${CHRIS},remind:joni-park`);
  t('AC4 and every request to them that has stood that long, and no other', [chris().question.startsWith('Chris Anthony has not answered 3 requests that have stood for 3 working days or more: '), ['#401', '#405', '#406', 'W-6', 'W-7'].filter((x) => chris().question.includes(x))], [true, ['#401', '#406', 'W-6']]);
  t('AC4 it offers the reminder, recommended, and silence posts nothing', [chris().actions.map((a) => [a.action, a.recommended]), chris().contract.if_silent, chris().contract.missing], [[['remind', true], ['not-now', false]], 'nothing is posted, and desk goes on waiting for Chris Anthony', []]);
  const nc = N.needsCount(loadRepos(NOW, 'wait').find((r) => r.slug === SLUG && r.batch == null));
  t('AC4 desk-q counts it as the list does', [nc.items.map((i) => whose(i.t.key)).sort(), nc.shown, list().count], [[CHRIS, 'remind:joni-park'], 2, 2]);
  t('AC2 the routed steps are in waiting, and not in items', [keys(list().waiting), keys(list().items)], ['W-1,W-5,routed:W-6,routed:W-7,ticketless:406', `${CHRIS},remind:joni-park`]);

  // AC6
  const never = { ...READS, gh: () => { throw new Error('posted'); }, jira: () => { throw new Error('posted'); } }, was = chris().key;
  t('AC6 with the row unset, none or 0, nothing is offered or posted, whatever time passes', [undefined, 'none', '0'].map((v) => { full(v); return [reminders(NOW + 400 * DAY).length, remindAfter(SLUG), N.record({ word: 'wait', ticket: was, action: 'remind', reads: never }).ok]; }), Array(3).fill([0, null, false]));
}
{
  full('3');
  openOn(401); openOn(406);
  const posts = [];
  let comments = [], refuse = true;
  const reads = { ...READS, gh: (args) => { posts.push([args[2], args.at(-1)]); return { ok: true, out: '' }; },
    jira: (_r, args) => { if (args[0] === 'comments') return JSON.stringify(comments); if (refuse) throw new Error('HTTP 500'); posts.push([args[1], args[2]]); return ''; } };
  const say = (ticket) => N.record({ word: 'wait', ticket, action: 'remind', reads });
  const some = say(chris().key);
  t('AC5 one comment goes on each listed PR, naming the reviewer', posts.map(([on, text]) => [on, text.startsWith(`@mousedown, a reminder: PR #${on} has waited for your review since `)]), [['401', true], ['406', true]]);
  t('AC5 one refused is said, and it alone stays listed', [some.ok, some.line.includes('the comment on W-6 was refused (HTTP 500)'), chris()?.contract.blocked], [false, true, 'W-6']);
  posts.length = 0; refuse = false;
  const rest = say(chris().key);
  t('AC5 then the ticket alone gets its comment, marked as desk\'s', [rest.ok, posts.map(([on, text]) => [on, /^Chris Anthony, a reminder: W-6 [^]*\(W-6\/desk-reminder\)$/.test(text)])], [true, [['W-6', true]]]);
  t('AC5 and the wait starts again: not offered now, and offered once it has stood that long again', [keys(reminders()), chris(NOW + 8 * DAY)?.contract.blocked], ['remind:joni-park', '#401, #405, #406 and W-6']);
  t('AC5 while each still waits on them', keys(list().waiting), 'W-1,W-5,routed:W-6,routed:W-7,ticketless:406');
  // Answered since the last pass read it.
  posts.length = 0;
  comments = [{ author: { accountId: 'acc-W-7' }, created: fresh, body: 'The two-column one.' }];
  const late = say(reminders().find((i) => whose(i.key) === 'remind:joni-park').key);
  t('AC5 one answered since the last pass gets none', [late.ok, posts.length, late.line.includes('not needed: Joni Park has answered on W-7')], [true, 0, true]);
}
// ---- AC5: names a key cannot spell out are still two people's
{
  world({ remind: '3', tickets: { 'W-6': route('W-6', 'Иван Петров', old), 'W-7': route('W-7', 'Ольга Смирнова', old), 'W-8': route('W-8', 'José Diaz', old), 'W-9': route('W-9', 'Jose Diaz', old) } });
  const posts = [], reads = { ...READS, jira: (_r, args) => { if (args[0] === 'comments') return '[]'; posts.push([args[1], args[2].split(',')[0]]); return ''; } };
  const all = reminders(), olga = all.find((i) => i.question.startsWith('Ольга Смирнова '));
  N.record({ word: 'wait', ticket: olga.key, action: 'remind', reads });
  t('AC5 each has a key of their own, and a yes for one posts to them alone', [new Set(all.map((i) => i.key)).size, posts], [4, [['W-7', 'Ольга Смирнова']]]);
}

// ---- AC7: a PR no ticket owns, answered since the last pass, is with those the merge driver takes
{
  // Handed over, so the merge driver takes its PRs.
  world({ tickets: { 'Q-1': { state: 'triaged', lane: 'A' } }, batch: { supervised: true, ticketless_prs: [{ pr: 406, title: 'x', branch: 'feat/x', since: old, waiting_on: ['mousedown'], asked_at: { mousedown: old } }] } });
  const where = () => { const c = collected(READS); return [c.items, c.waiting].map((xs) => xs.map((i) => i.t.key).filter((k) => k.startsWith('ticketless:')).join()).concat(c.moving.map((m) => m.key).join()); };
  openOn(406);
  const waits = where();
  openOn(406, null);
  t('AC7 while asked it is in waiting, and once answered among the PRs that move without the person', [waits, where()], [['', 'ticketless:406', ''], ['', '', 'ticketless:406']]);
}

// ---- AC5: a yes answers only the requests that were shown
{
  full('3');
  openOn(401); openOn(405); openOn(406);
  const shown = chris().key, posts = [], yes = (now) => N.record({ word: 'wait', ticket: shown, action: 'remind', now, reads: { ...READS, gh: (a) => { posts.push(a[2]); return { ok: true, out: '' }; }, jira: (_r, a) => { if (a[0] === 'comments') return '[]'; posts.push(a[1]); return ''; } } });
  const later = NOW + 8 * DAY;
  t('AC5 once another request has come due, a yes to the list before it posts nothing', [chris(later).contract.blocked, yes(later).ok, posts], ['#401, #405, #406 and W-6', false, []]);
  t('AC5 and a yes to the list as it stands posts on what it names', [yes(NOW).ok, posts], [true, ['401', '406', 'W-6']]);
}

// ---- a not-now holds for the requests it was given on
const notNow = (ticket, reads) => N.record({ word: 'wait', ticket, action: 'not-now', reads, now: NOW }).ok;
{
  world({ remind: '3', tickets: { 'W-1': own(401, asked(401, old)), 'W-2': own(402, asked(402, old)), 'W-3': own(403, asked(403, old)), 'W-4': own(404, asked(404, ago(3600e3))) } });
  GH.clear();
  for (const pr of [401, 402, 403, 404]) openOn(pr);
  // Answered since the last pass, so the list leaves it out while the record still has it.
  openOn(403, null);
  const offered = (now) => list(READS, now).items.filter((i) => i.kind === 'remind').map((i) => i.contract.blocked);
  const [item] = list(READS).items.filter((i) => i.kind === 'remind');
  t('a not-now is kept on the requests the list showed, and the item leaves it', [item.contract.blocked, notNow(item.key, READS), offered()], ['#401 and #402', true, []]);
  openOn(402, null);
  t('it stays off once one of them is answered, and comes back when another request comes due', [offered(), offered(NOW + 8 * DAY)], [[], ['#401 and #404']]);
}

// ---- one person's requests in two batches of a repo are one item, in the list and in what is left
{
  const at = (root) => join(root, SLUG, 'batches', 'X-1'), q = join(at(join(process.env.DESK_HOME, 'repos')), 'queue.json'), state = at(join(process.env.HOME, '.desk-autopilot'));
  for (const d of [at(join(process.env.DESK_HOME, 'repos')), join(state, 'orchestrators')]) mkdirSync(d, { recursive: true });
  world({ remind: '3', tickets: { 'W-1': own(411, asked(411, old)) } });
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'x1-batch', base: 'feat/x', concurrency: 1, supervised: false, tickets: { 'X-2': { key: 'X-2', added_at: old, ...own(412, asked(412, old)) } } }));
  writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: q, batch: 'x1-batch', pid: 1, at: ago(60e3) }));
  const left = () => N.leftText({ word: 'wait', now: NOW }).split('\n')[0], [item, ...more] = reminders();
  t('it is one item over both, counted once', [item.contract.blocked, more.length, left()], ['#411 and #412', 0, 'desk-q counts 1 item needing you in wait.']);
  t('put off, neither the list nor the count has it', [notNow(item.key, null), reminders().length, left().startsWith('desk-q counts 0 items needing you in wait.'), loadRepos(NOW, 'wait').filter((r) => r.q).map((r) => N.needsCount(r).shown)], [true, 0, true, [0, 0]]);
}

// ---- DS-2019: every other item about a draft held until another PR merges, its ticket in a batch whose session has
// ended: the ask to merge it (kept by the standing batch), the batch's tap, a gap routed to a colleague, and the
// hold of a ticket behind it
{
  const at = (root) => join(root, SLUG, 'batches', 'X-1'), q = join(at(join(process.env.DESK_HOME, 'repos')), 'queue.json'), state = at(join(process.env.HOME, '.desk-autopilot'));
  world({ remind: '3', tickets: { 'W-1': { state: 'parked', lane: 'A', held_by: 'X-2', held_outside: 'X-2', open_blocker_pr: { 'X-2': [412] }, park: { question: 'held by orchestrator: blocked by X-2 — starts once X-2 is Done and on the base', since: fresh } } } });
  rmSync(join(state, 'orchestrators', 'q.json'), { force: true });
  addAsk(join(process.env.HOME, '.desk-autopilot', SLUG), 'Merge #412 yourself once it is green', NOW, { on: 'X-2', hold: 'merge hold: deploys — `infra/**`' });
  const listed = (seen) => {
    writeFileSync(q, JSON.stringify({ version: 1, batch: 'x1-batch', base: 'feat/x', concurrency: 1, supervised: false, merge_tap: { since: fresh, target: 'feat/x', heads: { 412: 'a'.repeat(40) } },
      tickets: { 'X-2': { key: 'X-2', added_at: old, ...own(412, { merge_blocked: null, undraft: { call: 'held', pr: 412 }, gap_step: { pr: 412, routed: { to: 'Joni Park', role: 'designer', at: old, ask: 'Which layout?' } },
        draft_hold: { pr: 412, repo: 'acme/web', n: 9, reason: 'web first', at: fresh, seen: { for: fresh, state: seen, unread: null } } }, { isDraft: true }) } } }));
    const c = N.collect({ now: NOW, reads: null }), about = (xs) => [...new Set(xs.map((i) => i.t.key.split(':')[0]))].filter((k) => ['approve-batch', 'ask', 'link', 'remind', 'routed'].includes(k)).sort().join();
    return [about(c.items), about(c.waiting), shownRepos(loadRepos(NOW), false).some((r) => r.batch === 'X-1')];
  };
  t('DS-2019 AC1 while it waits none is listed, though its own batch is not among those shown', listed('OPEN'), ['', '', false]);
  t('DS-2019 AC1 once that PR has merged each is', listed('MERGED'), ['approve-batch,ask,link,remind', 'routed', true]);
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
