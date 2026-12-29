// suite: every screen that labels one ticket or PR says "waiting on <owner>" where its step is someone else's, never "needs you" (DS-1861 AC2)
// layer: L2
// covers: desk/bin/desk-q-owner.mjs desk/bin/desk-q-json.mjs desk/bin/desk-q-model.mjs desk/bin/desk-q-ticket-acts.mjs desk/bin/desk-q.mjs desk/bin/desk-ui-ticket.mjs
// One repo with passes stopped, so every dated view lists each ticket with its state. It holds the same step
// twice: on a ticket assigned to Chris Anthony, and on one of the person's own, which must still say it needs
// them. desk/ui's own tests draw the desk app's screens from the JSON checked here.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'FAIL'} ${name}: ${g}${g === w ? '' : ` (want ${w})`}`);
};

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('ticket-owner-');
const HOME = join(T, 'home');
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG',
  'COLORFGBG', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_CODE_SESSION_ID']) delete process.env[k];
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_PLATFORM: 'none',
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SKILLS_DIR: join(T, 'skills'), NO_COLOR: '1' });

const { SPINE_APPROVAL_PREFIX, designPark, unfinishedParkText } = await import(join(BIN, 'batch-state.mjs'));
const SLUG = 'acme__own';
const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const table = (rows) => `| Field | Value |\n|---|---|\n${Object.entries(rows).map(([k, v]) => `| ${k} | \`${v}\` |\n`).join('')}\n`;
write(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 5` | x |\n');
write(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 1. Who you are\n\n${table({ 'GitHub handle': 'acme-dev', 'Jira display name': 'Avery Dev' })}## 2. Paths\n\n${table({ 'Primary repo root': join(T, 'checkout') })}`
  + '## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| `autopilot-merge` | `no` |\n| `pr-merge-green` | `no` |\n\n'
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `4890` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n\n'
  + `## 4. Repo\n\n${table({ 'Person-step labels': 'ops-step', 'Required checks': 'unit', 'Code reviewer': 'Avery Dev (@acme-dev)' })}`);

const NOW = Date.now();
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString();
const HEAD = 'a'.repeat(40);
const parked = (question) => ({ state: 'parked', lane: 'A', park: { question, since: minsAgo(30) } });
const heldBy = (keys, more = {}) => ({ state: 'parked', lane: 'A', held_by: keys, park: { question: `held by orchestrator: blocked by ${keys}`, kind: 'hold', since: minsAgo(30) }, ...more });
const green = (pr, more = {}) => ({ state: 'done', lane: 'A', result: { pr }, ...more, pr_status: { pr, state: 'OPEN', isDraft: false, head: HEAD, at: minsAgo(60), url: `https://github.com/acme/own/pull/${pr}`,
  author: 'acme-dev', checks: [{ name: 'unit', status: 'completed', conclusion: 'success', started: minsAgo(70), completed: minsAgo(65) }] } });
const HOLD = 'merge hold: deploys to staging — `infra/**`';
const tickets = {
  'M-1': parked('Which plan name goes on the receipt?'), 'M-2': green(41), 'M-3': green(42, { merge_blocked: HOLD }),
  'C-1': parked('Which plan name goes on the invoice?'), 'C-2': green(31), 'C-3': green(32, { merge_blocked: HOLD }),
  // Behind both parks, and one behind the person's with a triage question of its own for Chris.
  'H-1': heldBy('C-1|M-1'), 'H-2': heldBy('M-1', { open_questions: 1 }),
  // Held only behind the person's own step in no batch, which needs-you lists in its place.
  'S-1': heldBy('OPS-1', { held_outside: 'OPS-1' }),
  'R-1': { state: 'triaged', lane: 'A', open_questions: 0 },
};
// Lines about a ticket from elsewhere: one held behind H-2, one behind a draft of Chris's that the person put
// back, one behind a ticket of Chris's whose worktree is in use, and three of Chris's a session has claimed.
const claimed = (session, more = {}) => ({ state: 'parked', lane: 'A', ...more, park: { question: 'lane C: agree the plan', since: minsAgo(30), claim: { session, at: minsAgo(5) } } });
const stalled = (more = {}) => ({ state: 'triaged', lane: 'A', open_questions: 0, handoff: 'pending', handoff_stage: '7', ...more });
Object.assign(tickets, {
  'H-3': heldBy('H-2'), 'D-1': green(33, { undraft: { call: 'held', pr: 33 } }), 'H-4': heldBy('D-1'),
  'W-1': { state: 'triaged', lane: 'A', open_questions: 0, worktree_busy: { why: 'its worktree has uncommitted changes' } }, 'H-5': heldBy('W-1'),
  'C-4': parked('Which plan does the config § of the pricing page name?'), 'H-6': heldBy('C-4'),
  'L-1': claimed('sess-1', { lane: 'D' }), 'L-2': claimed('sess-2', { lane: 'D' }),
  // Two parks a session handles from the needs-you list, and two spines waiting on their approval.
  'L-3': parked('Which month does the invoice start in?'), 'L-4': parked('Which month does the receipt start in?'),
  'P-1': parked(`${SPINE_APPROVAL_PREFIX}: PR #51`), 'P-2': parked(`${SPINE_APPROVAL_PREFIX}: PR #52`),
  // On Chris's tickets, but the person's: a stopped worker, and a hold on a ticket outside the batch.
  // A triage that did not finish is cleared by a drop from the person's own queue.
  'T-1': parked(unfinishedParkText('T-1')),
  'F-1': { state: 'failed',lane: 'A', failed: { why: 'its worker gave up' } },
  'O-1': { state: 'triaged', lane: 'A', open_questions: 1, outside_blockers: [{ key: 'EXT-1', category: 'new' }] },
  // Two handoffs no pass respawns, as their last worker's log says it is done (one Chris's, one the person's), a
  // ticket held behind Chris's, the same of Chris's with a question open, and one of theirs in a blocker cycle.
  'G-1': stalled(), 'G-2': stalled(), 'H-7': heldBy('G-1'), 'G-3': stalled({ open_questions: 1 }),
  'Y-1': stalled({ cycle_link: 'Y-2' }), 'Y-2': heldBy('Y-1'),
});
tickets['D-1'].pr_status.isDraft = true;
// PRs on Chris's tickets that only the person settles: review gaps, one their own comment accepts and one they
// answer, a draft whose review left gaps, and an approval config gives them on a PR Chris opened.
const gapOn = (pr, gap) => green(pr, { stuck: { why: `review gaps only you can settle: PERSON'S CALL · AC3: "the pass requeues it" — ${gap}`, pr, head: HEAD } });
Object.assign(tickets, {
  'A-1': gapOn(34, 'only a live run checks it. Recommended: accept AC3 as built'), 'A-2': gapOn(35, 'the ticket names no order. Recommended: sort by date'),
  'A-3': green(36, { undraft: { call: 'person', pr: 36, why: `its review verdict at ${HEAD.slice(0, 7)} is not clean (gaps=1)` } }),
  'A-4': green(37, { merge_blocked: `approval: an approving review is required at ${HEAD.slice(0, 9)}: a person approves it before desk merges it` }),
});
tickets['A-3'].pr_status.isDraft = true;
tickets['A-4'].pr_status.author = 'chris-a';
// The same beside a second step, which is Chris's: the approval beside a red lint, stuck and with its fix tries
// spent, a merge hold wanting it on a red head, and findings beside a gap, on a ready PR and a draft.
const APPROVE = 'merge hold: a code owner must approve it — `infra/**`';
const redOn = (pr, more = {}, names = ['gate', 'lint']) => {
  const x = green(pr, { fix_tries: [1, 2].map((n) => ({ try: n, kind: 'fix', head: HEAD })), ...more });
  x.pr_status.author = 'chris-a';
  x.pr_status.checks.push(...names.map((name) => ({ name, status: 'completed', conclusion: 'failure', ...(name === 'gate' ? { error: 'Approval required — 1 protected file(s): `db/schema.sql`.' } : {}) })));
  return x;
};
const FOUND = "review not clean after 2 fix tries (2 review): 1 P1, 1 gap — P1: src/a.ts:4 the total is wrong; PERSON'S CALL · AC3: \"sorted\" — the ticket names no order. Recommended: sort by date";
const found = (pr) => green(pr, { stuck: { why: FOUND, pr, head: HEAD } });
Object.assign(tickets, {
  'B-1': redOn(51, { stuck: { why: 'still red after 2 fix tries: gate, lint', pr: 51, head: HEAD, checks: [{ name: 'gate' }, { name: 'lint' }] } }),
  'B-2': redOn(52), 'B-3': redOn(53, { merge_blocked: APPROVE }), 'B-4': found(54), 'B-5': found(55), 'H-8': heldBy('B-3'),
  // Under two merge holds, the driver's note naming the approval and counting the other, which the pass read.
  'B-6': green(56, { merge_blocked: `${APPROVE} (and 1 more merge hold(s))`, hold_read: { pr: 56, hold: HOLD } }),
});
tickets['B-5'].pr_status.isDraft = true;
tickets['B-6'].pr_status.author = 'chris-a';
const BESIDE = { 'B-1': 'clearing "lint"', 'B-2': 'clearing "lint"', 'B-3': 'clearing "lint"', 'B-4': "fixing the review's findings", 'B-5': "fixing the review's findings", 'B-6': "the merge hold's step (deploys to staging)" };
// A browser read no worker can do, parked on a ticket of Chris's, on a lane C one of theirs, and on the person's own.
const READ = 'No worker has a browser: open the Zendesk ticket SV-2295 in Chrome and read what the customer asked.';
Object.assign(tickets, { 'X-1': parked(READ), 'X-2': parked(READ), 'X-3': { ...parked(READ), lane: 'C' } });
const theirs = ['C-1', 'C-2', 'C-3', 'C-4', 'G-3', 'H-2', 'P-1', 'X-1', 'X-3'], assigned = [...theirs, 'D-1', 'W-1', 'L-1', 'L-3', 'T-1', 'F-1','O-1', 'G-1', 'Y-1', 'A-1', 'A-2', 'A-3', 'A-4', ...Object.keys(BESIDE)];
const STATE = join(HOME, '.desk-autopilot', SLUG), QUEUE = join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json');
write(QUEUE, JSON.stringify({ version: 1, batch: 'own', concurrency: 2, tickets: Object.fromEntries(Object.entries(tickets).map(([k, x]) => [k, { key: k, added_at: minsAgo(600), ...x }])) }));
write(join(STATE, 'orchestrators', 'q.json'), JSON.stringify({ queue: QUEUE, batch: 'own', pid: 1, at: minsAgo(60) }));
for (const k of Object.keys(tickets)) {
  write(join(STATE, 'triage', `${k}.json`), JSON.stringify({ ticket: k, epic: null, summary: `${k} title`, size: 'M', lane: 'A', assignee: assigned.includes(k) ? 'Chris Anthony' : 'Avery Dev',
    ...(k === 'S-1' ? { blockers: [{ key: 'OPS-1', category: 'new', type: 'Task', summary: 'Add the agent', assignee: 'Avery Dev', labels: ['ops-step'] }] } : {}) }));
}
// Merges enough for the dated views to list tickets at all.
write(join(STATE, 'eta-history.jsonl'), Array.from({ length: 12 }, (_, i) => `${JSON.stringify({ key: `D-${i}`, size: 'M', spawned_at: minsAgo((i + 1) * 60 + 180), merged_at: minsAgo((i + 1) * 60), hours: 3 })}\n`).join(''));
for (const k of ['C-1', 'M-1']) write(join(STATE, 'logs', `${k}.log`), 'one line\n');
for (const k of ['G-1', 'G-2', 'G-3']) write(join(STATE, 'logs', `${k}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_DONE: pr=61 jira=In Review' }] } })}\n`);

write(join(HOME, '.claude', 'projects', 'own', 'sess-3.jsonl'), '{}\n');
const { addClaim } = await import(join(BIN, 'not-now.mjs'));
for (const k of ['L-3', 'L-4']) addClaim({ item: k, session: 'sess-3', ticket: k, at: minsAgo(5) }, STATE);

const Q = await import(join(BIN, 'desk-q.mjs'));
const J = await import(join(BIN, 'desk-q-json.mjs'));
const { readBack } = await import(join(BIN, 'desk-q-ticket-acts.mjs'));
const { makePrReader } = await import(join(BIN, 'desk-ui-ticket.mjs'));
const repos = Q.loadRepos(NOW), r = repos.find((x) => x.slug === SLUG);
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WHO = 'waiting on Chris Anthony';

// ---- the JSON the desk app and desk-q --json send
const row = (list, key) => list.find((x) => x.key === key);
const rows = J.repoJson(repos, r, { now: NOW }).tickets;
t('DS-1861 AC2 each ticket of the snapshot names who but the person takes its step', rows.filter((x) => x.owner).map((x) => `${x.key} ${x.owner} ${x.group}`).sort(), theirs.map((k) => `${k} Chris Anthony fyi`));
const one = (key) => { const { owner, group, state } = J.ticketJson(r, key, { now: NOW }).ticket; return [state, owner, group]; };
t('DS-1861 AC2 so does one ticket\'s JSON, under the Queue\'s own group', [one('C-1'), one('M-1')], [['needs', 'Chris Anthony', 'fyi'], ['needs', null, 'needs']]);
const page = (key) => J.ticketPageJson(r, key, { now: NOW });
t('DS-1861 AC2 the ticket page is sent the owner and what they are to do, and the person\'s own neither',
  ['C-1', 'M-1'].map((k) => [page(k).owner, page(k).group, page(k).owner_need]), [['Chris Anthony', 'fyi', page('C-1').owner_need], [null, 'needs', null]]);
t('DS-1861 AC2 and those words say whose step it is', /Which plan name goes on the invoice\?.* This is Chris Anthony's step, not yours:/.test(page('C-1').owner_need), true);
t('DS-1861 AC2 only a ticket the Inbox lists itself is said to be in it: not another\'s, nor one held behind the person\'s step', ['M-1', 'M-2', 'C-1', 'C-2', 'S-1'].map((k) => [k, page(k).state, page(k).in_inbox]),
  [['M-1', 'needs', true], ['M-2', 'needs', true], ['C-1', 'needs', false], ['C-2', 'needs', false], ['S-1', 'needs', false]]);
t('DS-1861 AC2 a ticket behind one names who that one waits on', page('H-1').behind.map((b) => [b.key, b.owner]), [['C-1', 'Chris Anthony'], ['M-1', null]]);
const verdict = (key) => J.prVerdictJson(r, key, r.q.tickets[key].pr_status, { now: NOW });
t('DS-1861 AC2 a green PR\'s verdict says who is to merge it', ['C-2', 'M-2'].map((k) => verdict(k).text.split('. ').at(-1).split(' (node ~/.claude/desk/bin/gate.mjs may-arm ')[0]), ['It waits for Chris Anthony to merge it, pinned to its head', 'It waits for you to merge it, pinned to its head']);
t('DS-1861 AC2 a held PR\'s verdict leads with who it waits on, and is not in the person\'s tone', ['C-3', 'M-3'].map((k) => [verdict(k).tone, verdict(k).text.split(':')[0]]), [['info', 'Waiting on Chris Anthony'], ['person', 'Only a person merges it']]);

// The PR read from GitHub at a head no pass has seen keeps the author the pass recorded, whose own PR needs another's approval.
{
  let seen = null;
  const gh = async () => ({ exit: 0, stderr: '', stdout: JSON.stringify({ number: 31, title: 'x', url: 'https://github.com/acme/own/pull/31', state: 'OPEN', isDraft: false, headRefOid: 'b'.repeat(40), baseRefName: 'main', statusCheckRollup: [] }) });
  const recorded = { ...r.q.tickets['C-2'].pr_status, answers: [{ by: 'mousedown', state: 'COMMENTED', at: minsAgo(5) }], reruns: { unit: 1 } };
  await makePrReader({ gh, now: () => NOW }).pr(page('C-2'), { required: [], advisory: [], flaky: [] }, recorded, (ps) => { seen = ps; return { tone: 'info', text: '' }; });
  t('DS-1861 AC2 a PR read at a new head keeps its author and its reviewers\' answers, and nothing else of the old head', [seen.author, seen.answers.length, seen.reruns, seen.head[0]], ['acme-dev', 1, undefined, 'b']);
}

// ---- desk-q's ticket page
const screenOf = (key) => plain(Q.ticketScreen(r, key, { width: 200, now: NOW }));
const said = (text) => [text.includes('needs you'), text.includes(WHO)];
t('DS-1861 AC2 a ticket page\'s heading says who it waits on', ['C-1', 'C-2', 'M-1'].map((k) => said(screenOf(k).split('\n').find((l) => l.startsWith(`${k}  `)) ?? '')), [[false, true], [false, true], [true, false]]);
t('DS-1861 AC2 nothing on it asks the person', ['C-1', 'C-2', 'C-3'].map((k) => /needs you|you answer|Needs your|For you/i.test(screenOf(k))), [false, false, false]);
t('DS-1861 AC2 its Starts waits on their answer, and the person\'s own on theirs', ['C-1', 'M-1'].map((k) => /^Starts +(.+)$/m.exec(screenOf(k))?.[1]), ['once Chris Anthony answers it', 'once you answer it']);
t('DS-1861 AC2 a ticket it holds up is named with who that one waits on', /Holding up .*H-2 \(waiting on Chris Anthony\)/.test(screenOf('M-1')), true);

// ---- lines about a ticket from elsewhere name the same owner as its own item
const rowText = (key) => Q.needText(r, r.rows.find((x) => x.t.key === key));
t('DS-1861 AC2 a ticket held behind one names who that one needs, its question, its park\'s words or the person\'s own step on it',
  ['H-3', 'H-4', 'H-5', 'H-6'].map(rowText), ['behind H-2, which needs Chris Anthony', 'behind #33, which needs you', 'behind W-1, which needs you', 'behind C-4, which needs Chris Anthony']);
const blockerLine = (key, b) => screenOf(key).split('\n').find((l) => new RegExp(`^ +\\S ${b} `).test(l)) ?? '';
t('DS-1861 AC2 and so does its page\'s blocker row', [['H-3', 'H-2'], ['H-6', 'C-4'], ['H-5', 'W-1']].map(([k, b]) => [blockerLine(k, b).includes("Chris Anthony's step, not yours"), blockerLine(k, b).includes('needs you')]), [[true, false], [true, false], [false, true]]);
t('DS-1861 AC2 a draft the person put back stays theirs to release in its PR\'s verdict, whoever has the ticket', [verdict('D-1').tone, verdict('D-1').text], ['person', 'Held by you in draft, undraft it to release it.']);
t('DS-1861 AC2 a claimed ticket needs its assignee again once the claim ends', ['L-1', 'L-2'].map((k) => /a pass drops the claim and it needs (.+?) again/.exec(screenOf(k).replace(/\n▌ /g, ' '))?.[1]), ['Chris Anthony', 'you']);
{
  // A repo whose only waiting ticket waits on Chris's park, as home's note says it.
  const only = (keys) => ({ ...r, batches: undefined, prs: [], rows: r.rows.filter((x) => keys.includes(x.t.key)) });
  t('DS-1861 AC2 home\'s note on what every waiting ticket waits on names them too', [Q.waitCause(only(['H-6']), { stepRows: [] }), Q.waitCause(only(['H-5']), { stepRows: [] })], ['1 waits on C-4 (needs Chris Anthony)', '1 waits on W-1 (needs you)']);
}
t('DS-1861 AC2 and so does one a session handles, once its claim lapses', ['L-3', 'L-4'].map((k) => /it needs (.+?) again\./.exec(screenOf(k).replace(/\n▌ /g, ' '))?.[1]), ['Chris Anthony', 'you']);
// The owner a pass gives a line (itemOwner), and what it and the digest leave out of the person's parks and
// questions (theirTicket), are the item's own, for every ticket here that needs someone.
const N = await import(join(BIN, 'needs-you.mjs'));
const { takerOf } = await import(join(BIN, 'desk-q-owner.mjs'));
const batch = { slug: SLUG, stateDir: STATE, q: r.q };
const needy = [...r.rows, ...r.prs].filter((x) => Q.groupOf(x.k) === 'needs');
t('DS-1861 AC2 a pass\'s line about a ticket names the owner its item has', needy.map((x) => [x.t.key, N.itemOwner(batch, x.t.key)]).filter(([, who]) => who).map(([k]) => k).sort(), needy.filter((x) => takerOf(r, x)).map((x) => x.t.key).sort());
t('DS-1861 AC2 and leaves out of the person\'s parks and questions those alone', needy.filter((x) => !x.pr && N.theirTicket(batch, x.t)).map((x) => x.t.key).sort(), needy.filter((x) => !x.pr && takerOf(r, x)).map((x) => x.t.key).sort());
t('DS-1861 AC2 a stopped worker, a hold on outside tickets, a worktree in use and a draft put back are the person\'s on anyone\'s ticket', ['F-1', 'O-1', 'W-1', 'D-1'].map((k) => [needy.some((x) => x.t.key === k), N.itemOwner(batch, k)]), Array(4).fill([true, null]));
// A handoff no pass respawns waits on a requeue, a command on the person's own queue, whoever has the ticket.
const itemOn = (key) => N.collect({ repos, now: NOW }).items.find((i) => i.t.key === key) ?? {};
t('DS-1861 AC2 a handoff no pass respawns is the person\'s item on anyone\'s ticket, its requeue recommended', ['G-1', 'G-2'].map((k) => [itemOn(k).kind, !!itemOn(k).fyi, itemOn(k).actions?.[0][0], /printed AUTOPILOT_DONE/.test(itemOn(k).need)]),
  Array(2).fill(['handoff', false, 'requeue', true]));
{
  const { approverOf, prCause, handed, heldWait } = await import(join(BIN, 'step-owner.mjs'));
  const on = (k) => [!!itemOn(k).need, !!itemOn(k).fyi, page(k).owner, N.itemOwner(batch, k), N.handedTo(r, { t: r.q.tickets[k], k: 'needs', pr: true })];
  t('DS-1861 AC2 review gaps, and an approval config gives the person, stay theirs on anyone\'s ticket, in every lookup', ['A-1', 'A-2', 'A-3', 'A-4'].map(on), Array(4).fill([true, false, null, null, null]));
  // The same PRs where the step is not the gaps or the approval: the assignee's again.
  const of = (k, w, ps = {}) => handed({ slug: SLUG }, { ...r.q.tickets[k], pr_status: { ...r.q.tickets[k].pr_status, ...ps } }, { need: 'x', actions: [] }, { w, assignee: 'Chris Anthony' }).owner ?? 'the person';
  const gaps = { code: 'stuck', stuck: { why: r.q.tickets['A-1'].stuck.why, checks: [], outside: [] } }, approval = { code: 'approval', text: 'x' };
  t('DS-1861 AC2 a step that is neither is the assignee\'s: a merged PR\'s, a conflict beside an approval, one they approved, a line about something else',
    [of('A-1', gaps, { state: 'MERGED' }), of('A-4', { code: 'conflict' }), of('A-4', approval, { approvals: ['acme-dev'] }), of('A-1', {}), of('A-1', gaps), of('A-4', approval)], [...Array(4).fill('Chris Anthony'), 'the person', 'the person']);
  t('DS-1861 AC2 a pass\'s line on such a PR says so only where it is about the gaps', [prCause(SLUG, r.q.tickets['A-1'], { assignee: 'Chris Anthony' }).who, prCause(SLUG, r.q.tickets['A-1'], { assignee: 'Chris Anthony' }, { why: gaps.stuck.why, checks: [] })], ['Chris Anthony', 'step']);
  t('DS-1861 AC2 a merge hold wanting a code owner\'s approval is the person\'s where config gives them approvals, and any other hold the assignee\'s',
    [APPROVE, HOLD].map((hold) => heldWait(SLUG, { hold, t: r.q.tickets['A-4'], rec: { assignee: 'Chris Anthony' } })?.who ?? 'the person'), ['the person', 'Chris Anthony']);

  // A second step on such a PR is its assignee's, and the person's item, a pass's line and desk-q's row say so.
  const { prNeed, segText } = await import(join(BIN, 'desk-q-model.mjs'));
  const rowText2 = (k) => segText(prNeed(r.q, r.q.tickets[k], r.ctx, NOW).segs);
  const capital = (s) => s[0].toUpperCase() + s.slice(1), theirsToo = (what) => `${capital(what)} is Chris Anthony's step, not yours: its ticket is assigned to them in Jira`;
  for (const [k, state] of Object.entries({ 'B-1': 'an approval beside a red check, stuck', 'B-2': 'an approval beside a red check, its tries spent', 'B-3': 'a merge hold wanting an approval on a red head',
    'B-4': 'review findings beside a gap', 'B-5': 'review findings beside a gap on a draft no pass has recorded', 'B-6': 'an approval beside a merge hold the driver\'s note only counts' })) {
    t(`DS-1861 AC2 ${state}: the item stays the person's, and its need names the assignee for the rest`, [...on(k), itemOn(k).need?.includes(` ${theirsToo(BESIDE[k])}.`)], [true, false, null, null, null, true]);
    t(`DS-1861 AC2 ${state}: so does desk-q's row`, rowText2(k).endsWith(`${BESIDE[k]} is Chris Anthony's step`), true);
  }
  t('DS-1861 AC2 a red approval beside another check asks the person for the approval alone', rowText2('B-2'), '2 checks failed · approve it; clearing "lint" is Chris Anthony\'s step');
  const line = (k, stuck) => prCause(SLUG, r.q.tickets[k], { assignee: 'Chris Anthony' }, stuck);
  const stuckOn = (...names) => ({ why: 'still red', checks: names.map((name) => ({ name })) }), adds = (what) => ({ cause: 'step', adds: theirsToo(what) });
  t('DS-1861 AC2 a STUCK line names the assignee for the other checks, or the findings, and no one where nothing else holds it',
    [line('B-1', stuckOn('gate', 'lint')), line('B-4', { why: FOUND }), line('B-1', stuckOn('gate')), line('A-1', { why: gaps.stuck.why })], [adds(BESIDE['B-1']), adds(BESIDE['B-4']), 'step', 'step']);
  t('DS-1861 AC2 so does a DRAFT line, from the gaps and findings this pass read',
    ['p1=1 gaps=1', 'gaps=1'].map((n) => line('A-3', { code: 'draft' }) && prCause(SLUG, { ...r.q.tickets['A-3'], undraft: { why: `its review verdict at ${HEAD.slice(0, 7)} is not clean (${n})` } }, { assignee: 'Chris Anthony' }, { code: 'draft' })), [adds(BESIDE['B-4']), 'step']);
  t('DS-1861 AC2 a ticket held behind such a PR is told the person\'s action and the assignee\'s step both', /merge hold|only a person merges it/i.test(blockerLine('H-8', 'B-3')) && blockerLine('H-8', 'B-3').includes("take that step; merge it once its checks are green · clearing \"lint\" is Chris Anthony's step"), true);
  t('DS-1861 AC2 on the person\'s own ticket nothing beside it is said to be another\'s', prCause(SLUG, r.q.tickets['B-1'], { assignee: 'Avery Dev' }, stuckOn('gate', 'lint')), 'step');
  t('DS-1861 AC2 a draft\'s STUCK line on tagged gaps is the person\'s before the draft records them', prCause(SLUG, { ...r.q.tickets['A-1'], pr_status: { ...r.q.tickets['A-1'].pr_status, isDraft: true } }, { assignee: 'Chris Anthony' }, { why: gaps.stuck.why }), 'step');

  // Config §4 Code reviewer, or Product owner where there is none, naming the person beside someone else: the
  // approval is still the person's to give on a PR another person opened, and the words name everyone who can.
  const rowRepo = (name, rows) => {
    const slug = `acme__${name}`;
    write(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), `## 1. Who you are\n\n${table({ 'GitHub handle': 'acme-dev', 'Jira display name': 'Avery Dev' })}## 4. Repo\n\n${table(rows)}`);
    return slug;
  };
  const forms = { alone: ['Avery Dev (@acme-dev)', 'your approval'], named: ['Avery Dev (@acme-dev), Chris Anthony (@mousedown)', "your or Chris Anthony's approval"], you: ['you, Chris Anthony (@mousedown)', "your or Chris Anthony's approval"],
    last: ['Chris Anthony (@mousedown) and @acme-dev', "your or Chris Anthony's approval"], or: ['Chris Anthony (@mousedown) or Avery Dev (@acme-dev)', "your or Chris Anthony's approval"], slash: ['Chris Anthony (@mousedown) / you', "your or Chris Anthony's approval"], others: ['Chris Anthony (@mousedown), Sam Ops (@sam-o)', "Chris Anthony's or Sam Ops's approval"] };
  const joni = { ...r.q.tickets['A-4'], pr_status: { ...r.q.tickets['A-4'].pr_status, author: 'joni-p' } };
  for (const [field, tag] of [['Code reviewer', 'cr'], ['Product owner', 'po']]) for (const [form, [value, words]] of Object.entries(forms)) {
    const slug = rowRepo(`${tag}-${form}`, { [field]: value });
    t(`DS-1861 AC2 ${field} "${value}": whose approval it is on Joni's PR, and how it is worded`, [handed({ slug }, joni, { need: 'x', actions: [] }, { w: approval, assignee: 'Joni Park' }).owner ?? 'the person', approverOf(slug, joni)], [form === 'others' ? 'Joni Park' : 'the person', words]);
  }
  t('DS-1861 AC2 a reviewer who opened the PR is not named as one who can approve it', approverOf('acme__cr-named', { pr_status: { author: 'mousedown' } }), 'your approval');
}
t('DS-1861 AC2 so is a park on a triage that did not finish, its drop recommended', [itemOn('T-1').kind, !!itemOn('T-1').fyi, itemOn('T-1').actions?.[0][0], page('T-1').owner, N.itemOwner(batch, 'T-1'), N.theirTicket(batch, r.q.tickets['T-1'])], ['session', false, 'drop', null, null, false]);
t('DS-1861 AC2 so is one its blocker cycle holds, with nothing to requeue', [itemOn('Y-1').kind, !!itemOn('Y-1').fyi, itemOn('Y-1').actions?.[0][0]], ['handoff', false, 'done']);
t('DS-1861 AC2 every lookup agrees, a pass\'s with no screen read among them', ['G-1', 'Y-1'].map((k) => [page(k).owner, page(k).in_inbox, N.itemOwner(batch, k), N.theirTicket(batch, r.q.tickets[k])]), Array(2).fill([null, true, null, false]));
t('DS-1861 AC2 its page gives the requeue, and a ticket held behind it names the person', [screenOf('G-1').includes('queue.mjs requeue G-1'), said(screenOf('G-1')), rowText('H-7')], [true, [true, false], 'behind G-1, which needs you']);
t('DS-1861 AC2 with a question open on it, that comes first and is its assignee\'s', [itemOn('G-3').kind, !!itemOn('G-3').fyi, page('G-3').owner, N.itemOwner(batch, 'G-3')], ['triage', true, 'Chris Anthony', 'Chris Anthony']);
{
  const head = Q.epicHoldHead({ ...r, batches: undefined, q: { ...r.q, epic: 'E-1', base: 'feat/E-1' } })[0] ?? '';
  t('DS-1861 AC2 the Queue\'s line on what holds the epic PR says whom each park is for', ['C-1', 'M-1'].map((k) => new RegExp(`\\b${k} \\((.+?)\\)`).exec(head)?.[1]), ['parked for Chris Anthony', 'parked for you']);
}
t('DS-1861 AC2 refusing a claim says whom the ticket needs', ['P-1', 'P-2'].map((k) => / needs (.+?) for a reason a claim does not settle/.exec(N.claim({ word: 'own', item: k, session: 'sess-3' }).line)?.[1]), ['Chris Anthony', 'you']);
{
  // The orchestrator's status table, which each pass report ends with.
  spawnSync('git', ['init', '-q', join(T, 'checkout')]);
  spawnSync('git', ['-C', join(T, 'checkout'), 'remote', 'add', 'origin', 'https://github.com/acme/own.git']);
  const table = spawnSync(process.execPath, [join(BIN, 'queue.mjs'), 'render'], { cwd: join(T, 'checkout'), encoding: 'utf8', env: { ...process.env, DESK_QUEUE: QUEUE, DESK_AUTOPILOT_STATE: STATE } }).stdout;
  const parks = Object.keys(r.q.tickets).filter((k) => r.q.tickets[k].state === 'parked' && N.itemOwner(batch, k));
  t('DS-1861 AC2 the status table counts another\'s parks as theirs, not among the person\'s', [parks.length, /(\d+) ticket\(s\) waiting on Chris Anthony\./.exec(table)?.[1], /(\d+) ticket\(s\) waiting on you\./.test(table)], [8, '7', true]);
}
{
  // A browser read is its ticket's assignee's too, and in the session-end list only where it is the person's.
  const { handed } = await import(join(BIN, 'step-owner.mjs'));
  const atEnd = N.queuedText({ word: 'own', repos, now: NOW }).split('\n'), QUEUED = 'queued for your next interactive session, ', SAID = `a browser read no worker can do: ${READ}`;
  const of = (k) => [itemOn(k).need, !!itemOn(k).fyi, itemOn(k).owner ?? null, page(k).owner, N.itemOwner(batch, k), N.theirTicket(batch, r.q.tickets[k]), atEnd.some((l) => l.includes(` ${k}: `))];
  t('DS-1861 AC2 a browser read parked on someone else\'s ticket is theirs in every lookup, not queued for the person\'s session', ['X-1', 'X-3'].map(of),
    Array(2).fill([`${SAID} This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira.`, true, 'Chris Anthony', 'Chris Anthony', 'Chris Anthony', true, false]));
  t('DS-1861 AC2 and one on the person\'s own ticket stays theirs, queued for their next session', [...of('X-2'), atEnd[0].startsWith('desk: 1 item queued')], [QUEUED + SAID, false, null, null, null, false, true, true]);
  // Where config names an environment the person lacks and who has it, a read's words do not hand it on, as another park's do.
  write(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__lacks', 'config.md'), `## 1. Who you are\n\n${table({ 'Jira display name': 'Avery Dev' })}## 4. Repo\n\n${table({ 'Environments you cannot reach': 'production', 'Production owner': 'Pat Prod' })}`);
  t('DS-1861 AC2 whatever credentials its words name', [{ queued: 'browser-read' }, {}].map((q) => handed({ slug: 'acme__lacks' }, r.q.tickets['X-2'], { need: 'x', actions: [], ...q }, { assignee: 'Avery Dev', text: 'It needs the production credentials.' }).owner ?? 'the person'), ['the person', 'Pat Prod']);
}
{
  // A park on a claude.ai artifact no session has read is its ticket's assignee's too, and one item only for the person's own.
  const parkOf = (n) => parked(designPark({ design: { canvases: [{ url: `https://claude.ai/design/p/art-${n}`, saved: null, snapshot: null }] } }));
  const listOf = (word, assignees) => {
    const slug = `acme__${word}`, state = join(HOME, '.desk-autopilot', slug);
    write(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), `## 1. Who you are\n\n${table({ 'Jira display name': 'Avery Dev' })}## 2. Paths\n\n${table({ 'Primary repo root': join(T, 'checkout') })}`);
    write(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: word, concurrency: 2, tickets: Object.fromEntries(Object.keys(assignees).map((k, i) => [k, { key: k, added_at: minsAgo(600), ...parkOf(i) }])) }));
    for (const [k, assignee] of Object.entries(assignees)) write(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, summary: `${k} title`, size: 'M', lane: 'A', assignee }));
    const its = Q.loadRepos(NOW).filter((x) => x.slug === slug), b = { slug, stateDir: state, q: its[0].q }, { items } = N.collect({ word, repos: its, now: NOW, reads: null });
    return { items, atEnd: N.queuedText({ word, repos: its, now: NOW }), theirs: (k) => [N.itemOwner(b, k), N.theirTicket(b, b.q.tickets[k])] };
  };
  const both = listOf('art', { 'K-1': 'Chris Anthony', 'K-2': 'Avery Dev' }), only = listOf('arts', { 'K-3': 'Chris Anthony', 'K-4': 'Chris Anthony' });
  const k1 = both.items.find((i) => i.t.key === 'K-1') ?? {}, shared = both.items.find((i) => i.kind === 'artifacts');
  t('DS-1940 AC1 an unread artifact on someone else\'s ticket is listed for information, as its assignee\'s step', [N.forInfo(k1), k1.owner, /art-0.* This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira\./.test(k1.need), /queued for your/.test(k1.need), k1.actions?.some(([, why]) => why)],
    [true, 'Chris Anthony', true, false, false]);
  t('DS-1940 AC1 and is not counted as the person\'s, in a pass\'s lookups either', [both.items.filter((i) => !N.forInfo(i)).map((i) => i.t.key), both.theirs('K-1'), both.theirs('K-2')], [['artifacts'], ['Chris Anthony', true], [null, false]]);
  t('DS-1940 AC2 the shared artifacts item names the person\'s ticket alone', [shared?.parked.map((p) => p.t.key), shared?.need.startsWith('A ticket (K-2) links a claude.ai artifact'), shared?.need.includes('K-1')], [['K-2'], true, false]);
  t('DS-1940 AC3 with such parks on other people\'s tickets alone there is no shared item', only.items.map((i) => [i.t.key, i.kind, i.owner]).sort(), [['K-3', 'parked', 'Chris Anthony'], ['K-4', 'parked', 'Chris Anthony']]);
  t('DS-1940 AC4 the session-end list names the person\'s ticket and not the other', [both.atEnd.includes('K-2'), both.atEnd.includes('K-1'), only.atEnd], [true, false, '']);
}

// ---- the ships list and the dated views
const lineOf = (text, key) => plain(text).split('\n').find((l) => new RegExp(`(^| )${key} `).test(l)) ?? '';
const dated = { ships: (o) => Q.shipsScreen([r], SLUG, { now: NOW, ...o }), timeline: (o) => Q.timelineScreen([r], SLUG, { now: NOW, ...o }), days: (o) => Q.daysScreen([r], SLUG, { now: NOW, ...o }) };
for (const [name, draw] of Object.entries(dated)) {
  t(`DS-1861 AC2 ${name}: a ticket of theirs reads waiting on them, the person's own needs you`, ['C-1', 'M-1'].map((k) => said(lineOf(draw({}), k))), [[false, true], [true, false]]);
}
for (const name of ['timeline', 'days']) {
  t(`DS-1861 AC2 ${name}: at 100 columns no row is wider than the screen, and theirs still says who it waits on`, [plain(dated[name]({ width: 100 })).split('\n').filter((l) => / [A-Z]-\d /.test(l) && l.length > 100).length,
    /waiting on Chris/.test(lineOf(dated[name]({ width: 100 }), 'C-1'))], [0, true]);
}

// ---- after an action, and the log
t('DS-1861 AC2 after an action the ticket reads back as waiting on them', ['C-1', 'M-1'].map((k) => said(readBack(repos, r.id, k))), [[false, true], [true, false]]);
async function shown(start, ...keys) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 200, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000, probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })) });
  for (const k of keys) { await new Promise((ok) => setTimeout(ok, 60)); input.write(k); }
  await new Promise((ok) => setTimeout(ok, 200));
  ui.finish(0);
  return plain(output.buf.split('\x1b[H').at(-1)).split('\r\n');
}
const logHead = async (key) => (await shown({ kind: 'ticket', slug: r.id, key }, 'l')).find((l) => l.startsWith(`${key}  `)) ?? '';
t('DS-1861 AC2 its log\'s heading says who it waits on', [said(await logHead('C-1')), said(await logHead('M-1'))], [[false, true], [true, false]]);
t('DS-1861 AC2 and so does moving it', [Q.apply(repos, { kind: 'move', slug: r.id, key: 'C-1', verb: 'bottom' }), Q.apply(repos, { kind: 'move', slug: r.id, key: 'M-1', verb: 'bottom' })].map((s) => s.split('placed by you. ')[1]),
  ['It is still waiting on Chris Anthony first.', 'It still needs you first.']);

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
