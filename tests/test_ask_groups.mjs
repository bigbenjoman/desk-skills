// suite: what only a person can do, as ranked, numbered groups, and one answer recorded on every member
// layer: L2
// budget: 75 DS-1816 (each answer runs the real commands over fixture queues; 35 and 43 CPU s on two CI runs, 2026-12-25, before its production cases added seven more)
// covers: desk/bin/ask-groups.mjs desk/bin/digest.mjs desk/bin/step-acts.mjs
// buildAsks over in-memory maps, then the real list, an answer and a check-in over fixture queues under a
// throwaway HOME, DESK_HOME and config root. Nothing touches your real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('ask-groups-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_SPEND_DIR = join(T, 'spend');
delete process.env.DESK_DIGEST_DIR;
const { askLines, askList, buildAsks } = await import('../desk/bin/ask-groups.mjs');
const { buildView } = await import('../desk/bin/unblock-view.mjs');
const { graphOptions, loadBatches } = await import('../desk/bin/wait-graph.mjs');
const { collect } = await import('../desk/bin/needs-you.mjs');
const { itemPr } = await import('../desk/bin/needs-you-shared.mjs');
const { checkin, digestDir } = await import('../desk/bin/digest.mjs');
const { addClaim, putOffEntry } = await import('../desk/bin/not-now.mjs');
const { addAsk, readAsks } = await import('../desk/bin/asks.mjs');
const { ASK_PREFIX } = await import('../desk/bin/unblock-backlog.mjs');
const { labelPark } =await import('../desk/bin/batch-state.mjs');
const { ROUTED_FILE } = await import('../desk/bin/route-step.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-12-20T14:00:00.000Z'), DAY = 24 * 60 * 60 * 1000;
const asks = (question, since = '2026-12-20T10:00:00.000Z', extra = {}) => ({ state: 'parked', park: { question, since }, ...extra });
const held = (by, extra = {}) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge`, since: '2026-12-19T14:00:00.000Z' }, ...extra });
const batch = (tickets, { repo = 'acme__app', triage = {}, register = [], ...more } = {}) => ({
  repo, batch: null, stateDir: `/s/${repo}`, queue: `/q/${repo}.json`, me: 'Sam Person', triage: (k) => triage[k] ?? null, register: new Map(register.map((e) => [e.key, e])),
  q: { tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }, ...more,
});
const map = (batches) => buildView([].concat(batches), { now: NOW, person: 'Sam Person', mergeOf: () => 'no' });
const list = (batches, opts = {}) => buildAsks(map(batches), opts.items ?? [], { now: NOW, ...opts });
const group = (l, act) => l.groups.find((g) => g.act === act);
const keys = (g) => g?.members.map((m) => m.key);
const follow = (key, steps, { slug = 'acme__app', who = 'person' } = {}) => ({ r: { slug, batch: null }, t: { key: `follow:${key}` }, kind: 'follow', ticket: key, who, steps, since: NOW - DAY, actions: [['done', 'once it has run'], ['not-now']] });

// ---- AC1: one group per action signature
{
  const l = list([
    batch({
      'A-1': asks('Needs a phone session: does the call connect?'), 'A-2': asks('Check the menu on a real phone.'),
      'A-3': asks('Check the banner on staging.'), 'A-4': asks('Open staging and check the menu.'),
      'A-5': asks('Needs a priced run of the grader.'), 'A-6': asks('Needs a priced run of the bench.'),
      'A-7': asks('Which colour should it be?'), 'A-8': { state: 'running' },
      'W-1': held('X-1'), 'W-2': held('X-2'),
    }, { triage: { 'W-1': { blockers: [{ key: 'X-1', assignee: 'Dana Other' }] }, 'W-2': { blockers: [{ key: 'X-2', assignee: 'Dana Other' }] } } }),
    batch({ 'B-1': asks('Try it on your phone.'), 'B-2': { state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', head: 'a'.repeat(40) } }, 'B-3': asks('Legal sign-off on the terms, please.'), 'B-4': asks('Product sign-off on the copy.') }, { repo: 'acme__web' }),
  ], { items: [follow('A-20', [{ step: 'the call connects', needs: 'device' }]), follow('A-21', [{ step: 'the banner shows', needs: 'staging', after: 'main' }]), follow('A-22', [{ step: 'the run is green' }], { who: 'agent' })] });
  t('AC1 device checks are one group, across repos and checks after merge', keys(group(l, 'phone')), ['A-1', 'A-2', 'B-1', 'A-20']);
  t('AC1 staging browser checks are one group', keys(group(l, 'staging')), ['A-3', 'A-4', 'A-21']);
  t('AC1 approvals are one group', keys(group(l, 'signoff')), ['B-3', 'B-4']);
  t('AC1 priced runs are one group', keys(group(l, 'priced')), ['A-5', 'A-6']);
  t('AC1 other people\'s tasks are one group per person', l.groups.filter((g) => g.who).map((g) => [g.who, keys(g)]), [['Dana Other', ['X-1', 'X-2']]]);
  t('AC1 a question of its own is a group of its own', l.groups.filter((g) => keys(g).includes('A-7')).map(keys), [['A-7']]);
  t('AC1 work a worker or a session can do is no ask', l.groups.some((g) => keys(g).some((k) => ['A-8', 'A-22'].includes(k))), false);
}
{
  // Tickets for an interactive session: by what each asks, and never as designs to render.
  const l = list(batch({ 'C-1': asks('Which way should it be built?', undefined, { lane: 'C' }), 'C-2': asks('Which store should it use?', undefined, { lane: 'C' }), 'C-3': asks('Check the menu on a real phone.', undefined, { lane: 'C' }), 'A-1': asks('Needs a phone session.') }));
  t('AC1 tickets for an interactive session are a group of their own, and one that asks for a phone is with the phone checks', [keys(group(l, 'session')), keys(group(l, 'phone')), group(l, 'design') ?? null], [['C-1', 'C-2'], ['A-1', 'C-3'], null]);
  t('AC1 AC4 a paid call desk stopped on its budget is a priced run', group(list(batch({ 'A-5': asks('host action bench stopped on the spend budget, so no paid call was made: over $5 today') })), 'priced')?.price, 'A-5 price unknown, as no cost is recorded');
  const prod = list(batch({}), { items: [follow('A-30', [{ step: 'run the report on production', after: 'production' }])] });
  t('a check of production is a look at it, not an OK to give', prod.groups.map((g) => g.act), ['production']);
}
{
  const l = list(batch({ 'P-1': asks('later?'), 'P-2': asks('now?') }, { register: [putOffEntry({ question: 'later?', ticket: 'P-1', by: 'Sam Person', at: '2026-12-19T10:00:00Z', days: 3650 })] }));
  t('one the person put off is not asked', l.groups.map(keys), [['P-2']]);
}

{
  // A finished ticket of one repo that another repo's ticket is held behind is a root on that other repo's map alone.
  const l = list([batch({ 'H-1': held('B-9') }), batch({ 'B-9': { state: 'done' } }, { repo: 'acme__web' })]);
  const m = l.groups.flatMap((g) => g.members).find((x) => x.key === 'B-9');
  t('a member names the repo whose map has it as a root', [m?.repos, m?.map], [['acme__web'], 'acme__app']);
}

{
  // Tickets parked until a named account reviews a PR.
  const on = (pr, since) => ({ state: 'parked', park: { question: 'Wait for the review', since, clears_when: { kind: 'pr-reviewed', pr, login: 'agent-pullbot' } } });
  const old = '2026-12-19T10:00:00.000Z';
  t('DS-2022 AC2 a review a day late is one ask of the person, however many tickets wait on it', list(batch({ 'R-1': on(7, old), 'R-2': on(7, old) })).groups.map((g) => [g.who, askLines(g)]), [[null, [
    'chase agent-pullbot\'s review of #7. It lets 2 tickets start. Recommended: ask for each review, which must be of the PR\'s latest commit, then answer waiting "<whom you asked>".']]]);
  t('DS-2022 AC2 negative control: one under a day old is no ask', list(batch({ 'R-1': on(7, '2026-12-20T10:00:00.000Z') })).groups, []);
}

// ---- AC2: numbered, most valuable first, each with a recommendation
{
  const l = list(batch({ 'A-1': asks('Which colour?', '2026-12-19T10:00:00.000Z'), 'A-2': asks('Check it on a real phone.'), 'A-3': asks('Needs a phone session.'), 'H-1': held('A-2'), 'H-2': held('A-3') }), { items: ['A-1', 'A-2', 'A-3'].map((key) => ({ r: { slug: 'acme__app', batch: null }, t: { key }, kind: 'parked', actions: [['resume'], ['not-now']] })) });
  t('AC2 the group that frees most is first, over an older one', l.groups.map((g) => [g.n, g.act.split(':')[0]]), [[1, 'phone'], [2, 'answer']]);
  t('AC2 every group has a recommendation', l.groups.every((g) => g.recommendation.length > 0), true);
  t('AC2 a group is one line, then what each member asks', askLines(l.groups[0]), [
    'one phone session: A-2, A-3. It clears 2 items and lets 4 tickets start. Recommended: do them in one phone session, then answer done "<what you saw>".', 'A-2: Check it on a real phone.', 'A-3: Needs a phone session.']);
}
{
  // The answer a recommendation names is one that every member takes.
  const pr = (n) => ({ state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', head: 'a'.repeat(40) } });
  const item = (key, kind, actions, extra = {}) => ({ r: { slug: 'acme__app', batch: null }, kind, actions: actions.map((a) => [a]), since: NOW, ...extra, t: { key, ...extra.t } });
  const parked = { 'A-1': asks('Needs a phone session.'), 'A-2': asks('Check it on a real phone.') };
  const both = (actions) => ['A-1', 'A-2'].map((k) => item(k, 'parked', actions));
  const said = (l) => l.groups[0].recommendation;
  t('AC2 done is named where parked asks and checks after merge both take it', said(list(batch(parked), { items: [...both(['resume', 'not-now']), follow('A-9', [{ step: 'it rings', needs: 'device' }])] })).endsWith('then answer done "<what you saw>"'), true);
  t('AC2 no one answer is named where a member refuses it', said(list(batch(parked), { items: both(['drop', 'not-now']) })), 'do them in one phone session; then answer each on its own, as needs-you lists what it takes');
  t('AC2 nor where one has no item to record it on', said(list(batch(parked), { items: both(['resume']).slice(1) })).includes('answer done'), false);
  // Another item about the same ticket is not the ticket's own.
  const one = { 'A-7': asks('Which colour?') };
  const own = item('A-7', 'parked', ['resume'], { contract: { recommendation: 'say blue' } });
  const proposal = item('proposal:A-7', 'proposal', ['promote', 'reject'], { ticket: 'A-7', since: NOW - DAY, contract: { recommendation: 'raise its priority' } });
  t('a priority proposal about a ticket never stands for its question', said(list(batch(one), { items: [proposal, own] })), 'say blue');
  // Another person's asks, one a paid run: theirs to do, and only the paid one priced.
  const l = list(batch({ 'A-5': asks('Needs a priced run of the grader.'), 'W-1': held('X-1') }, { triage: { 'W-1': { blockers: [{ key: 'X-1', assignee: 'Dana Other' }] } } }));
  const dana = structuredClone(map(batch({ 'A-5': asks('Needs a priced run of the grader.'), 'A-6': asks('Check it on a real phone.') })));
  for (const r of dana.repos[0].roots) r.who = 'Dana Other';
  const theirs = buildAsks(dana, ['A-5', 'A-6'].map((k) => item(k, 'parked', ['resume', 'not-now'])), { now: NOW }).groups;
  t('AC4 another person\'s group prices its paid run alone, and is still theirs to be asked', theirs.map((g) => [g.who, g.price, g.recommendation]), [['Dana Other', 'A-5 price unknown, as no cost is recorded', 'send Dana Other one message about all of it, then answer not-now']]);
  t('AC4 and mine beside theirs is mine to say yes to', group(l, 'priced').recommendation, 'ask for the price before you say yes');
  t('AC2 approvals are answered waiting, which an open PR takes', (() => {
    const v = structuredClone(map(batch({ 'A-5': asks('One?'), 'A-6': asks('Two?') })));
    const r = v.repos[0];
    for (const [i, x] of r.roots.entries()) Object.assign(x, { kind: 'pr', key: `PR #${7 + i}`, act: 'approve' });
    return buildAsks(v, [7, 8].map((n) => item(`B-${n}`, 'pr', ['waiting', 'done', 'resume', 'not-now'], { t: pr(n) })), { now: NOW }).groups.map((g) => g.recommendation);
  })(), ['approve them on GitHub in one go, then answer waiting "<who approves>"']);
  t('a base push a PR waits on is the batch\'s own item', (() => {
    const v = structuredClone(map(batch({ 'A-5': asks('One?') })));
    Object.assign(v.repos[0].roots[0], { kind: 'pr', key: 'PR #7', act: 'base-push:epic' });
    return buildAsks(v, [item('base-push', 'base-push', ['approve', 'not-now'], { contract: { recommendation: 'approve the push' } })], { now: NOW }).groups.map((g) => g.recommendation);
  })(), ['approve the push']);
  t('the notice that a PR could not be read, listed first, never stands for the PR\'s own item, nor for the note that it was routed', (() => {
    const v = structuredClone(map(batch({ 'A-5': asks('One?') })));
    Object.assign(v.repos[0].roots[0], { kind: 'pr', key: 'PR #7', act: 'merge', ticket: 'B-7' });
    const unread = item('pr-unread:B-7', 'pr-unread', ['done', 'not-now'], { ticket: 'B-7', pr: 7, contract: { recommendation: 'settle the read' } });
    const row = item('B-7', 'pr', ['done', 'not-now'], { t: pr(7), contract: { recommendation: 'merge it' } });
    const routed = item('routed:B-7', 'routed', ['done', 'not-now'], { ticket: 'B-7', contract: { recommendation: 'wait for them' } });
    return [row, routed].map((x) => buildAsks(v, [unread, x], { now: NOW }).groups[0].recommendation);
  })(), ['merge it', 'wait for them']);
  // A promotion PR's stale owner item stands beside what keeps it from moving, and asks for something else.
  const owner = item('promotion-owner:7', 'pr', ['done', 'not-now'], { promotionOwner: 7, contract: { recommendation: 'find what holds it' } });
  const saidOf = (act, items) => {
    const v = structuredClone(map(batch({ 'A-5': asks('One?') })));
    Object.assign(v.repos[0].roots[0], { kind: 'epic-pr', key: 'PR #7', act });
    return buildAsks(v, items, { now: NOW }).groups[0].recommendation;
  };
  const push = item('base-push', 'base-push', ['approve', 'not-now'], { contract: { recommendation: 'approve the push' } });
  const sync = item('base-sync', 'base-sync', ['done', 'not-now'], { contract: { recommendation: 'fix the sync' } });
  const mine = item('B-7', 'pr', ['done', 'not-now'], { t: { result: { pr: 7 } }, contract: { recommendation: 'reopen it' } });
  t('AC3 a promotion PR\'s base push and base sync are the batch\'s items, never its stale owner\'s', [saidOf('base-push:epic', [owner, push]), saidOf('sync:epic', [owner, sync])], ['approve the push', 'fix the sync']);
  t('AC3 with that item gone, its owner\'s does not stand in for it', saidOf('base-push:epic', [owner]), 'do it; then answer each on its own, as needs-you lists what it takes');
  t('AC3 its owner\'s is the item of a step that is its own', saidOf('look:7', [owner]), 'find what holds it');
  t('AC3 a ticket\'s PR behind its base has an item of its own for the sync', saidOf('sync:epic', [sync, mine]), 'reopen it');
}

// ---- AC4: a priced run's price
{
  const b = batch({ 'A-5': asks('Needs a priced run of the grader.') });
  const ev = (id, ticket, cents, at, repo = 'acme__app') => [{ kind: 'reserve', id, repo, ticket, cents: 900, at }, { kind: 'settle', id, cents, at }];
  const price = (spend) => group(list(b, { spend }), 'priced').price;
  t('AC4 no recorded cost says the price is unknown', price([]), 'A-5 price unknown, as no cost is recorded');
  t('AC4 and the line says so', askLines(group(list(b), 'priced'))[0].includes('Price: A-5 price unknown'), true);
  t('AC4 another repo\'s cost is not its price', price(ev('1', 'A-5', 50, '2026-12-18T10:00:00Z', 'acme__web')), 'A-5 price unknown, as no cost is recorded');
  t('AC4 the price is the ticket\'s latest recorded cost, every call of that day', price([...ev('1', 'A-5', 999, '2026-12-10T10:00:00Z'), ...ev('2', 'A-5', 40, '2026-12-18T10:00:00Z'), ...ev('3', 'A-5', 25, '2026-12-18T11:00:00Z'), ...ev('4', 'A-9', 700, '2026-12-19T10:00:00Z')]),
    'A-5 $0.65 (its last recorded cost, 2026-12-18)');
  t('AC4 with none of its own, the repo\'s latest is named as another ticket\'s', price(ev('4', 'A-9', 700, '2026-12-19T10:00:00Z')), 'A-5 $7.00 (not its own: A-9\'s last recorded cost, 2026-12-19)');
  t('AC4 a reservation not settled is no cost', price([ev('5', 'A-5', 1, '2026-12-19T10:00:00Z')[0]]), 'A-5 price unknown, as no cost is recorded');
}

// ---- AC5: numbers hold from day to day
{
  const two = { 'A-1': asks('Which colour?'), 'A-2': asks('Check it on a real phone.') };
  const day1 = list(batch(two)), n1 = (l, act) => l.groups.find((g) => g.act.startsWith(act))?.n;
  const day2 = list(batch({ ...two, 'A-3': asks('Open staging and check it.', '2026-12-01T10:00:00.000Z'), 'H-1': held('A-3') }), { last: day1, now: NOW + DAY });
  t('AC5 an unchanged group keeps its number, though a new one now ranks first', [day2.groups[0].act, n1(day2, 'answer') === n1(day1, 'answer'), n1(day2, 'phone') === n1(day1, 'phone'), n1(day2, 'staging')], ['staging', true, true, 3]);
  const day3 = list(batch({ 'A-4': asks('Which size?') }), { last: day2, now: NOW + 2 * DAY });
  t('AC5 a new group never takes a number a group had yesterday', day3.groups.map((g) => g.n), [4]);
  const back = list(batch(two), { last: day3, now: NOW + 3 * DAY });
  t('AC5 a group back within two weeks has its number again', [n1(back, 'answer') === n1(day1, 'answer'), n1(back, 'phone') === n1(day1, 'phone')], [true, true]);
  t('a number no group has had for two weeks is used again', list(batch({ 'A-5': asks('Which font?') }), { last: day3, now: NOW + 40 * DAY }).groups.map((g) => g.n), [1]);
}

// ---- AC3, over real queues: an answer to a number is recorded on each member
const queueOf = (slug) => join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
const place = (slug, tickets) => {
  const state = join(process.env.HOME, '.desk-autopilot', slug), conf = join(T, 'config', 'repos', slug);
  for (const d of [dirname(queueOf(slug)), join(state, 'triage'), conf, join(T, 'checkout', slug)]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q', join(T, 'checkout', slug)]);
  writeFileSync(queueOf(slug), JSON.stringify({ batch: 'b', tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, title: k, ...v }])) }));
  writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`${slug.replace('__', '/')}\` |\n\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Name | \`Sam Person\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'checkout', slug)}\` |\n\n## 4. Work\n\n| Field | Value |\n|---|---|\n| Tracker | \`none\` |\n`);
};
t('with no repo configured there is no list, and nothing is written', askList(), null);
mkdirSync(process.env.DESK_HOME, { recursive: true });
symlinkSync(BIN, join(process.env.DESK_HOME, 'bin')); // record runs answer.mjs and queue.mjs as installed
const ago = new Date(Date.now() - 60 * 60 * 1000).toISOString();
place('acme__shop', { 'S-1': asks('Check the menu on a real phone.', ago, { lane: 'A' }), 'S-2': asks('Needs a phone session: does it ring?', ago, { lane: 'A' }), 'S-3': asks('Which colour?', ago, { lane: 'A' }) });
const cli = (...args) => { const r = spawnSync(process.execPath, [join(BIN, 'ask-groups.mjs'), ...args], { encoding: 'utf8', env: process.env, cwd: T }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
{
  const l = askList(), phone = group(l, 'phone');
  t('the real list groups the two phone asks', keys(phone), ['S-1', 'S-2']);
  const listed = cli('list');
  t('list prints it', [listed.code, listed.out.includes(`${phone.n}. one phone session: S-1, S-2.`)], [0, true]);
  // The check-in carries the same list, and its push counts it.
  const at = new Date(Date.now()), dir = digestDir();
  const sent = await checkin({ times: ['00:00'], now: at, dir, list: [], bin: BIN, self: 'acme__shop' });
  const page = () => readFileSync(sent.page, 'utf8');
  t('AC2 the check-in page has the numbered list, under the same numbers', page().includes(`- [ ] **${phone.n}.** one phone session: S-1, S-2.`), true);
  t('AC2 the push counts it', /, 2 action\(s\) only you can do, .* across 1 repo\(s\)/.test(sent.push?.text), true);

  const later = (days, asksOf) => checkin({ times: ['00:00'], now: new Date(at.getTime() + days * DAY), dir: join(T, 'pushes', 'digest'), list: [], bin: BIN, self: 'acme__shop', asksOf });
  const day1 = await later(0, () => l), day2 = await later(1, () => l), day3 = await later(2, () => ({ groups: [...l.groups, { ...phone, n: 9, sig: 'you staging' }] }));
  t('a group pushes the page the day it is new, and not again', [day1.push, day2.push, day3.push].map(Boolean), [true, false, true]);
  const broken = await later(3, () => { throw new Error('no map'); });
  t('a list that cannot be built says so on the page, which is still sent', [broken.status, readFileSync(broken.page, 'utf8').includes('could not be built: no map')], ['sent', true]);

  const res = cli('answer', String(phone.n), 'answer', 'Both work on my phone.');
  t('AC3 the answer is taken, with a line for each member', [res.code, ['S-1', 'S-2'].every((k) => res.out.includes(`shop ${k}: `)), res.code ? res.out : ''], [0, true, '']);
  const tickets = JSON.parse(readFileSync(queueOf('acme__shop'), 'utf8')).tickets;
  t('AC3 every member is answered and requeued, and no other ticket is', ['S-1', 'S-2', 'S-3'].map((k) => tickets[k].state), ['triaged', 'triaged', 'parked']);
  const brief = (k) => readFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__shop', 'briefings', `${k}.md`), 'utf8').includes('Both work on my phone.');
  t('AC3 each member\'s briefing holds it', [brief('S-1'), brief('S-2')], [true, true]);
  t('the page marks the group answered', page().includes(`- [x] **${phone.n}.** `), true);
  t('a number on no list is refused', cli('answer', '99', 'done').code, 11);
  const other = askList().groups.find((g) => keys(g).includes('S-3'));
  t('AC5 the group left keeps its number', other.n, l.groups.find((g) => keys(g).includes('S-3')).n);
  const no = cli('answer', String(other.n), 'approve-all');
  t('an action it does not know is refused with the usage', [no.code, no.out.startsWith('usage: ')], [11, true]);
}
{
  // A ticket waiting on triage's own questions has no park, so the group shows those, and an answer reaches one
  // only while it still asks them.
  const triage = (k, unknowns) => writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__ready', 'triage', `${k}.json`), JSON.stringify({ unknowns }));
  const waits = { state: 'triaged', lane: 'A', open_questions: 1, added_at: ago };
  place('acme__ready', { 'R-1': waits, 'R-2': waits, 'R-3': { ...held('R-1'), lane: 'A', open_questions: 1 } });
  triage('R-1', ['OK to run the migration on production?']); triage('R-2', ['Approve the production flag?']); triage('R-3', ['OK to deploy the menu to production?']);
  const g = askList().groups.find((x) => keys(x).includes('R-1')), shown = Object.fromEntries(g.members.map((m) => [m.key, m.detail]));
  t('a group of triage questions shows each in full, beside a hold too', shown, { 'R-1': 'OK to run the migration on production?', 'R-2': 'Approve the production flag?', 'R-3': 'OK to deploy the menu to production?' });
  triage('R-2', ['Approve the production price?']);
  const res = cli('answer', String(g.n), 'approve'), left = JSON.parse(readFileSync(queueOf('acme__ready'), 'utf8')).tickets;
  t('and approving it reaches no question triage has asked since', [res.code, /R-2[^\n]*: not recorded, as it asks something else/.test(res.out), left['R-1'].open_questions, left['R-2'].open_questions], [11, true, 0, 1]);
  // The plan's own question beside triage's is shown too, and one whose record is gone settles nothing unseen.
  place('acme__ready', { 'R-1': { ...waits, open_questions: 2, plan_questions: ['R-1 is blocked by K-9: confirm it can start without it'] }, 'R-2': waits, 'R-3': { ...held('R-1'), lane: 'A', open_questions: 1 } });
  for (const k of ['R-2', 'R-3']) rmSync(join(process.env.HOME, '.desk-autopilot', 'acme__ready', 'triage', `${k}.json`));
  const l = askList(), of = (k) => l.groups.find((x) => keys(x).includes(k)), said = (k) => of(k).members.find((m) => m.key === k).detail;
  t('a question the plan added is shown beside triage\'s, and is in no production group', [said('R-1'), of('R-1').act === 'prod'], ['OK to run the migration on production? · R-1 is blocked by K-9: confirm it can start without it', false]);
  t('one desk cannot read is said to be, never a hold\'s text in its place', [said('R-2'), said('R-3')], Array(2).fill('1 open question(s) desk cannot read now'));
  const blind = ['approve', 'done', 'answer'].map((verb) => cli('answer', String(of('R-2').n), verb, ...(verb === 'answer' ? ['Yes.'] : [])));
  t('and takes no answer that would settle it', [blind.map((r) => [r.code, r.out.includes('cannot read now')]), JSON.parse(readFileSync(queueOf('acme__ready'), 'utf8')).tickets['R-2'].open_questions], [Array(3).fill([11, true]), 1]);
}
{
  // DS-1815 AC2: the refused candidates' one item is a numbered ask, with the drafts as its recommendation.
  place('acme__slot', {});
  const slot = join(process.env.HOME, '.desk-autopilot', 'acme__slot');
  addAsk(slot, `${ASK_PREFIX} K-1: What does a bolt cost?`, Date.now(), { until: ['K-1'], settles: 'admit', contract: { blocked: 'a worker slot is free and K-1 cannot start', why_you: 'it is a price', recommendation: 'take the criteria desk drafted (K-1: AC1: Given a bolt)', if_silent: 'it stays refused' } });
  const g = group(askList(), 'refused');
  t('DS-1815 AC2 refused candidates are one numbered ask that recommends the drafts', [Number.isInteger(g?.n), g?.members[0].detail, g?.recommendation, g?.frees.startable], [true, `${ASK_PREFIX} K-1: What does a bolt cost?`, 'take the criteria desk drafted (K-1: AC1: Given a bolt)', ['acme__slot\tK-1']]);
  const res = cli('answer', String(g?.n), 'done', 'Answered on the ticket.');
  t('DS-1815 AC2 and an answer to its number takes the item off the list', [res.code, readAsks(slot).length, group(askList(), 'refused') ?? null], [0, 0, null]);
  // DS-2126: an item put off comes back beside the one raised while it was.
  for (const [k, q] of [['K-1', 'What does a bolt cost?'], ['K-2', 'Who signs the contract?']]) addAsk(slot, `${ASK_PREFIX} ${k}: ${q}`, Date.now(), { until: [k], settles: 'admit' });
  const both = group(askList(), 'refused');
  t('DS-2126 AC3 two items of one repo are one group that shows both questions', [both?.members.map((m) => [m.key, m.detail]), both?.recommendation], [[['refused candidates K-1', `${ASK_PREFIX} K-1: What does a bolt cost?`], ['refused candidates K-2', `${ASK_PREFIX} K-2: Who signs the contract?`]], 'answer each question on its ticket, as its needs-you item recommends, then answer done']);
  const each = cli('answer', String(both?.n), 'done', 'Answered on the tickets.');
  t('DS-2126 AC3 and an answer to its number is recorded on both', [each.code, readAsks(slot).length], [0, 0]);
}
{
  // What a group's answer is never recorded on: a question asked since, and a ticket outside the group that
  // needs-you lists in one item with a member.
  const tickets = { 'M-5': asks('Open staging and check the logo: config §3 worker-web-read is unset.', ago, { lane: 'A' }),'M-1': asks('Check the menu on staging.', ago, { lane: 'A' }), 'M-2': asks('Open staging and check the banner.', ago, { lane: 'A' }), 'M-3': asks('Open staging and check it: config §3 worker-web-read is unset.', ago, { lane: 'A' }), 'M-4': asks('Which size? config §3 worker-web-read is unset.', ago, { lane: 'A' }) };
  place('acme__menu', tickets);
  const g = group(askList(), 'staging');
  t('the staging group has its four', keys(g).sort(), ['M-1', 'M-2', 'M-3', 'M-5']);
  tickets['M-2'].park = { question: 'May I spend $40 on it?', since: new Date().toISOString() };
  tickets['M-5'].park = { question: 'May I spend $50 on it? config §3 worker-web-read is unset.', since: new Date().toISOString() };
  place('acme__menu', tickets);
  const res = cli('answer', String(g.n), 'done', 'The menu shows.');
  const state = JSON.parse(readFileSync(queueOf('acme__menu'), 'utf8')).tickets;
  t('AC3 a member that parked again on another question is refused, and the rest are still recorded', [res.code, /M-2[^\n]*: not recorded, as it asks something else/.test(res.out), ['M-1', 'M-2'].map((k) => state[k].state)], [11, true, ['triaged', 'parked']]);
  t('AC3 a member listed in one item with others is answered alone: not the one outside the group, nor the one that asks something new', [['M-3', 'M-4', 'M-5'].map((k) => state[k].state), /M-5[^\n]*: not recorded, as it asks something else/.test(res.out)], [['triaged', 'parked', 'parked'], true]);
}
{
  // A link to remove and a failing health check are no ticket's row, and needs-you lists an item for each.
  const pr = { pr: 7, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', head: 'a'.repeat(40), base: 'main', checks: [] };
  place('acme__link', { 'D-1': { state: 'done', lane: 'A', merge_after: 'G-1', wont_do_link: 'G-1', result: { pr: 7 }, pr_status: pr }, 'H-1': held('D-1', { lane: 'A' }) });
  writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__link', 'triage', 'D-1.json'), JSON.stringify({ blockers: [{ key: 'G-1', category: 'done', resolution: 'Won\'t Do' }], blocker_needs: { 'G-1': { needs: 'merge', why: 'its API' } } }));
  place('acme__sick', { 'Q-1': { state: 'triaged', lane: 'A' } });
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__sick', 'health.json'), JSON.stringify({ at: new Date().toISOString(), failing: ['database'], holding: ['database'], since: { database: since }, results: { database: { ok: false, why: 'docker not found' } }, fixes: { database: 'start Docker' } }));
  const l = askList(), of = (key) => l.groups.find((g) => keys(g).includes(key));
  const link = of('G-1'), sick = of('health database');
  t('a link to remove and a failing check are asks', [link?.act, sick?.members[0].kind], ['unlink', 'health']);
  const no = [cli('answer', String(link.n), 'approve'), cli('answer', String(sick.n), 'approve')];
  t('AC3 an action their items do not take is refused by name', no.map((r) => [r.code, /not recorded, as approve does not answer (link:D-1:G-1|repo-stalled), which takes done, not-now/.test(r.out)]), [[11, true], [11, true]]);
  const yes = [cli('answer', String(link.n), 'done'), cli('answer', String(sick.n), 'done')];
  t('AC3 done is recorded on the item of each', [yes[0].code, /link:D-1:G-1: noted/.test(yes[0].out), yes[1].code, /repo-stalled: noted/.test(yes[1].out)], [0, true, 0, true]);
  const off = cli('answer', String(sick.n), 'not-now');
  t('AC3 not-now puts a failing check\'s item off', [off.code, /repo-stalled: put off/.test(off.out)], [0, true]);
}
{
  // Blockers of the person's in no batch, Done in Jira: one with its PR still open, one closed without landing,
  // and one merged into another branch alone.
  const behind = (key, extra) => held(key, { lane: 'A', held_outside: key, ...extra });
  place('acme__out', { 'T-1': behind('X-1', { open_blocker_pr: { 'X-1': [12] } }), 'T-2': behind('X-2', { wont_do_link: 'X-2' }),
    'T-3': behind('X-3', { unpromoted: { 'X-3': { branch: 'feat/other', pr: null, state: 'none', since: new Date(Date.now() - 3 * DAY).toISOString() } } }) });
  const rec = (n, resolution) => writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__out', 'triage', `T-${n}.json`), JSON.stringify({ blockers: [{ key: `X-${n}`, category: 'done', assignee: 'Sam Person', resolution }] }));
  rec(1, 'Done'); rec(2, 'Won\'t Do'); rec(3, 'Done');
  const l = askList(), all = ['X-1', 'X-2', 'X-3'].map((key) => l.groups.find((g) => keys(g).includes(key)));
  t('a blocker of the person\'s in no batch is an ask', all.map((g) => g?.members[0].kind), ['outside', 'outside', 'outside']);
  t('AC2 done is recommended only where it is taken', all.map((g) => g.recommendation.includes('answer done')), [true, false, false]);
  const [open, closed, elsewhere] = all.map((g) => cli('answer', String(g.n), 'done'));
  t('AC3 done on a blocker is recorded on the item that waits on its PR', [open.code, /link:T-1:X-1: noted/.test(open.out)], [0, true]);
  t('AC3 and refused by name where its item asks for the link to go, or for its branch to be promoted', [closed.code, /not recorded, as done does not answer link:T-2:X-2/.test(closed.out), elsewhere.code, /not recorded, as done does not answer unpromoted:T-3:X-3, which takes promote, onto, start, not-now/.test(elsewhere.out)], [11, true, 11, true]);
}
{
  // Open blockers in no batch, each with a ticket held behind it that asks to start without it: one waits on that
  // blocker alone, and one on another person's too.
  const blocker = (key, assignee = 'Sam Person') => ({ key, category: 'new', assignee });
  const stuck = (bs) => held(bs.map((b) => b.key).join('|'), { lane: 'A', held_outside: bs.map((b) => b.key).join('|'), open_questions: 1, outside_blockers: bs });
  const waits = { 'E-1': [blocker('Z-1')], 'E-2': [blocker('Z-2'), blocker('Z-3', 'Dana Other')] };
  place('acme__wait', Object.fromEntries(Object.entries(waits).map(([k, bs]) => [k, stuck(bs)])));
  for (const [k, blockers] of Object.entries(waits)) writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__wait', 'triage', `${k}.json`), JSON.stringify({ blockers }));
  const l = askList(), of = (key) => l.groups.find((g) => keys(g).includes(key));
  const e = () => { const { tickets } = JSON.parse(readFileSync(queueOf('acme__wait'), 'utf8')); return ['E-1', 'E-2'].map((k) => [tickets[k].state, tickets[k].held_by]); }, was = e();
  t('an open blocker in no batch is an ask, done is not recommended for it, and not-now is recommended for another person\'s only where it puts off all of it',
    [of('Z-1')?.members[0].kind, of('Z-1')?.recommendation.includes('answer done'), of('Z-3')?.recommendation], ['outside', false, 'send Dana Other one message about all of it; then answer each on its own, as needs-you lists what it takes']);
  const no = ['done', 'answer', 'start'].map((verb) => cli('answer', String(of('Z-1').n), verb));
  t('AC3 an answer about an open blocker is refused by name for the ticket held behind it, and never starts it',
    [no.map((r) => [r.code, /Z-1[^\n]*: not recorded, as E-1 is held behind Z-1 and asks whether to start without it/.test(r.out), /recorded on the ask list/.test(r.out)]), e()], [[[11, true, false], [11, true, false], [11, true, false]], was]);
  const [both, alone] = ['Z-2', 'Z-1'].map((key) => cli('answer', String(of(key).n), 'not-now'));
  t('AC3 not-now is refused by name for a ticket that also waits on a blocker outside the group', [both.code, /Z-2[^\n]*: not recorded, as E-2 also waits on Z-3/.test(both.out)], [11, true]);
  t('AC3 and puts off one that waits on that blocker alone', [alone.code, /E-1: put off/.test(alone.out)], [0, true]);
  const again = cli('answer', String(of('Z-1').n), 'not-now');
  t('AC3 a blocker whose item has left the list since is refused, not recorded on the list alone', [again.code, /Z-1[^\n]*: not recorded, as needs-you has no item for it now/.test(again.out)], [11, true]);
}
{
  // Checks after merge that leave the list once it is built: one put off, one claimed.
  const merged = (pr, step) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: ago, pr_status: { pr, state: 'MERGED', merged_at: ago }, follow_on: [{ step, needs: 'device', row: null }] });
  place('acme__ship', { 'F-1': merged(31, 'the call connects on a phone'), 'F-2': merged(32, 'the menu opens on a phone'), 'F-3': merged(33, 'the bell rings on a phone') });
  const g = askList().groups.find((x) => keys(x).includes('F-1'));
  t('the three checks are in one group', keys(g).filter((k) => k.startsWith('F-')), ['F-1', 'F-2', 'F-3']);
  const off = spawnSync(process.execPath, [join(BIN, 'needs-you.mjs'), 'record', 'ship', 'follow:F-1', 'not-now'], { encoding: 'utf8', env: process.env, cwd: T });
  addClaim({ item: 'follow:F-2', person: 'avi', ticket: 'F-2' }, join(process.env.HOME, '.desk-autopilot', 'acme__ship'));
  const res = cli('answer', String(g.n), 'done', 'All fine.');
  const none = (k) => new RegExp(`${k}[^\\n]*: not recorded, as needs-you has no item for it now`).test(res.out);
  t('AC3 a check put off or claimed since the list was built is refused by name, and the other is recorded',
    [off.status, res.code, none('F-1'), none('F-2'), none('F-3'), /follow:F-3: /.test(res.out), /recorded on the ask list/.test(res.out)], [0, 11, true, true, false, true, false]);
}
{
  // Designs no session has read: a ticket in the one item for them, and one with a row of its own.
  const url = (n) => `design not snapshotted: https://claude.ai/public/artifacts/aaaa-${n}: snapshot it, then resume`;
  // One more in an item with a ticket outside the group, both parked on a config row.
  place('acme__plot', { 'V-3': asks(`${url(3)}, as config §3 worker-web-read is unset`, ago, { lane: 'A' }), 'V-4': asks('Which size? config §3 worker-web-read is unset.', ago, { lane: 'A' }) });
  const plot = askList().groups.find((x) => x.members.some((m) => m.repos.includes('acme__plot') && m.kind === 'design'));
  const said = cli('answer', String(plot.n), 'done'), put = cli('answer', String(plot.n), 'not-now');
  t('AC3 a design ticket in one item with others is refused by name, and put off alone', [said.code, /not recorded, as done does not answer V-3, which takes/.test(said.out), put.code, /V-3: put off/.test(put.out), /V-4/.test(put.out)], [11, true, 0, true, false]);
  place('acme__plot', {});
  place('acme__draw', { 'V-1': asks(url(1), ago, { lane: 'A' }), 'V-2': asks(url(2), ago, { lane: 'C' }) });
  const g = askList().groups.find((x) => x.members.some((m) => m.repos.includes('acme__draw')));
  t('AC2 one answer is not recommended for designs where a ticket takes its own', [g.members.map((m) => m.kind), g.recommendation], [['design'], 'open one interactive session for all of them; then answer each on its own, as needs-you lists what it takes']);
  const done = cli('answer', String(g.n), 'done');
  const state = () => JSON.parse(readFileSync(queueOf('acme__draw'), 'utf8')).tickets;
  t('AC3 done on the designs never finishes a ticket with its own row, which is refused by name', [done.code, /not recorded, as done does not answer V-2, which takes/.test(done.out), /artifacts: /.test(done.out), state()['V-2'].state], [11, true, true, 'parked']);
  const off = cli('answer', String(g.n), 'not-now');
  t('AC3 not-now puts off both', [off.code, /artifacts: put off/.test(off.out), /V-2: put off/.test(off.out)], [0, true, true]);
  // On a ticket assigned to someone else, the design is theirs to read.
  const assign = (slug, k, assignee) => writeFileSync(join(process.env.HOME, '.desk-autopilot', slug, 'triage', `${k}.json`), JSON.stringify({ assignee }));
  const allDesigns = (slug) => askList().groups.filter((x) => x.members.some((m) => m.repos.includes(slug) && m.kind === 'design'));
  const designs = (slug, who = null) => allDesigns(slug).find((x) => x.who === who);
  const starts = (x, slug) => x.frees.startable.filter((k) => k.startsWith(`${slug}\t`)).map((k) => k.split('\t')[1]).sort();
  place('acme__draw', {});
  place('acme__inks', { 'V-5': asks(url(5), ago, { lane: 'A' }), 'V-6': asks(url(6), ago, { lane: 'A' }) });
  assign('acme__inks', 'V-5', 'Dana Other');
  const mixed = designs('acme__inks'), mine = cli('answer', String(mixed.n), 'not-now');
  t('DS-1940 an answer on the person\'s designs leaves another person\'s alone', [starts(mixed, 'acme__inks'), mine.code, /artifacts: put off/.test(mine.out), /V-5: put off/.test(mine.out)], [['V-6'], 0, true, false]);
  place('acme__inks', {});
  // A question of the person's keeps the repo, whose passes are stopped, on the list.
  place('acme__pens', { 'V-7': asks(url(7), ago, { lane: 'A' }), 'V-8': asks(url(8), ago, { lane: 'C' }), 'V-9': asks('Which nib?', ago, { lane: 'A' }), 'V-10': asks(url(10), ago, { lane: 'A' }) });
  for (const [k, who] of [['V-7', 'Robin Else'], ['V-8', 'Robin Else'], ['V-10', 'Kit Third']]) assign('acme__pens', k, who);
  t('DS-1940 designs on other people\'s tickets alone are asked of each of them, about their own', allDesigns('acme__pens').map((x) => [x.who, starts(x, 'acme__pens'), x.members[0].what]).sort(),
    [['Kit Third', ['V-10'], 'render the designs of V-10'], ['Robin Else', ['V-7', 'V-8'], 'render the designs of V-7, V-8']]);
  const robin = designs('acme__pens', 'Robin Else'), pens = () => JSON.parse(readFileSync(queueOf('acme__pens'), 'utf8')).tickets;
  const no = ['done', 'drop', 'resume'].map((verb) => cli('answer', String(robin.n), verb));
  t('DS-1940 any answer but not-now is refused by name for each, and moves no ticket', [no.map((r) => [r.code, ...['V-7', 'V-8'].map((k) => new RegExp(`not recorded, as \\w+ does not answer ${k}, which takes`).test(r.out))]), ['V-7', 'V-8', 'V-10'].map((k) => pens()[k].state)],
    [[[11, true, true], [11, true, true], [11, true, true]], ['parked', 'parked', 'parked']]);
  const put2 = cli('answer', String(robin.n), 'not-now');
  t('DS-1940 and not-now puts off that person\'s designs alone, which are then asked of no one', [put2.code, ...['V-7', 'V-8', 'V-10'].map((k) => new RegExp(`${k}: put off`).test(put2.out)), allDesigns('acme__pens').map((x) => x.who)], [0, true, true, false, ['Kit Third']]);
  const put3 = cli('answer', String(designs('acme__pens', 'Kit Third').n), 'not-now');
  t('DS-1940 with every design put off, none is asked of the person instead', [put3.code, allDesigns('acme__pens').map((x) => x.who), askList().groups.some((x) => keys(x).includes('V-9'))], [0, [], true]);
  place('acme__pens', {});
}
{
  // Two repos that wait on the same thing: a check that holds one of them, behind which the other has a ticket, and
  // a blocker in no batch that each has a ticket held behind.
  const outside = (key) => ({ key, category: 'new', assignee: 'Sam Person' });
  const behind = (key) => held(key, { lane: 'A', held_outside: key, open_questions: 1, outside_blockers: [outside(key)] });
  const stateOf = (slug) => join(process.env.HOME, '.desk-autopilot', slug), triaged = (slug, k, key) => writeFileSync(join(stateOf(slug), 'triage', `${k}.json`), JSON.stringify({ blockers: [outside(key)] }));
  place('acme__near', { 'NA-1': held('FA-1', { lane: 'A' }), 'NA-2': behind('OUT-9') });
  place('acme__far', { 'FA-1': { state: 'triaged', lane: 'A' }, 'FA-2': behind('OUT-9') });
  triaged('acme__near', 'NA-2', 'OUT-9'); triaged('acme__far', 'FA-2', 'OUT-9');
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  writeFileSync(join(stateOf('acme__far'), 'health.json'), JSON.stringify({ at: new Date().toISOString(), failing: ['disk'], holding: ['disk'], since: { disk: since }, results: { disk: { ok: false, why: 'disk is full' } }, fixes: { disk: 'free some space' } }));
  const with_ = (key) => askList().groups.filter((g) => keys(g).includes(key));
  const checks = with_('health disk'), blockers = with_('OUT-9');
  t('AC3 a check one repo waits on through another\'s ticket is one ask, of the repo it holds', checks.map((g) => g.members.map((m) => m.repos)), [[['acme__far']]]);
  t('AC3 a blocker in no batch is one ask, of each repo with a ticket held behind it', blockers.map((g) => g.members.map((m) => [m.key, [...m.repos].sort()])), [[['OUT-9', ['acme__far', 'acme__near']]]]);
  const fixed = cli('answer', String(checks[0].n), 'done');
  t('AC3 its answer is recorded on the other repo\'s item', [fixed.code, /far repo-stalled: noted/.test(fixed.out)], [0, true]);
  const off = cli('answer', String(blockers[0].n), 'not-now');
  t('AC3 an answer about that blocker reaches the item of each repo', [off.code, /near NA-2: put off/.test(off.out), /far FA-2: put off/.test(off.out)], [0, true, true]);
}
{
  // An answer given while one repo waited on a blocker, once another has come to.
  const one = batch({ 'W-1': held('OUT-1') }, { triage: { 'W-1': { blockers: [{ key: 'OUT-1', assignee: 'Dana Other' }] } } });
  const two = batch({ 'V-1': held('OUT-1') }, { repo: 'acme__web', triage: { 'V-1': { blockers: [{ key: 'OUT-1', assignee: 'Dana Other' }] } } });
  const before = list(one), [m] = before.groups[0].members;
  const last = { ...before, answered: { [m.id]: { at: '2026-12-20T13:00:00.000Z', action: 'not-now', text: 'Dana Other', since: m.since, repos: m.repos } } };
  const answered = (batches) => list(batches, { last }).groups[0].members.map((x) => [x.repos.length, x.answered?.action ?? null]);
  t('AC3 an answer never makes another repo\'s unanswered ask read as answered', [answered(one), answered([one, two])], [[[1, 'not-now']], [[2, null]]]);
}
{
  // What else names a blocker in no batch: an ask a session recorded as a wait on it, one that also waits on
  // another ticket, and the note that it was routed to someone.
  const blocker = (key) => ({ key, category: 'new', assignee: 'Sam Person' });
  place('acme__asks', Object.fromEntries(['N-1', 'N-2', 'N-3'].map((k, i) => [k, held(`U-${i + 1}`, { lane: 'A', held_outside: `U-${i + 1}`, open_questions: 1, outside_blockers: [blocker(`U-${i + 1}`)] })])));
  const state = join(process.env.HOME, '.desk-autopilot', 'acme__asks');
  for (const i of [1, 2, 3]) writeFileSync(join(state, 'triage', `N-${i}.json`), JSON.stringify({ blockers: [blocker(`U-${i}`)] }));
  const alone = addAsk(state, 'Turn the free-slot row on, or admit U-1.', Date.now(), { until: ['U-1'] }).id;
  const shared = addAsk(state, 'Admit U-2 and U-9.', Date.now(), { until: ['U-2', 'U-9'] }).id;
  writeFileSync(join(state, ROUTED_FILE), JSON.stringify({ 'U-3': { to: 'Joni Park', role: 'designer', routed: true, at: ago, ask: 'Which layout?' } }));
  const l = askList(), n = (key) => String(l.groups.find((g) => keys(g).includes(key)).n);
  const done = cli('answer', n('U-1'), 'done');
  t('AC3 an ask that waits on a blocker is named by an answer that does not settle it, and kept', [done.code, new RegExp(`U-1[^\\n]*: not recorded, as ask:${alone} waits on U-1 but asks something of its own`).test(done.out), readAsks(state).map((a) => a.id)], [11, true, [alone, shared]]);
  const [off, both, routed] = ['U-1', 'U-2', 'U-3'].map((key) => cli('answer', n(key), 'not-now'));
  t('AC3 not-now puts that ask off with the ticket held behind the blocker', [off.code, new RegExp(`ask:${alone}: put off`).test(off.out), /N-1: put off/.test(off.out)], [0, true, true]);
  t('AC3 and names one that also waits on a ticket outside the group', [both.code, new RegExp(`U-2[^\\n]*: not recorded, as ask:${shared} also waits on U-9`).test(both.out)], [11, true]);
  t('AC3 a blocker routed to someone has that note put off too', [routed.code, /routed:U-3: put off/.test(routed.out), /N-3: put off/.test(routed.out)], [0, true, true]);
}
{
  // Tickets in a batch with more than one item: a step of the person's others merge after, one whose review gaps
  // were routed to someone, whose PR an ask waits on and desk has stopped trying, and a question beside a proposal
  // and an ask about it.
  const open = (pr) => ({ state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', head: 'a'.repeat(40), base: 'main', checks: [] } });
  place('acme__both', {
    'DP-1': { state: 'parked', lane: 'A', park: { question: labelPark({ labels: ['sam-step'] }, ['sam-step']), since: ago } }, 'DP-2': { ...open(21), merge_after: 'DP-1' },
    'DR-1': { ...open(22), gap_step: { pr: 22, routed: { to: 'Joni Park', role: 'designer', at: ago, ask: 'Which layout?' } },
      unblock_stop: { pr: 22, head: 'a'.repeat(40), holds: [], tried: [{ what: 'a fresh review', at: ago }, { what: 'a fresh review', at: ago }], at: ago } },
    'DQ-1': asks('Which colour?', ago, { lane: 'A' }),
    'DS-1': { state: 'parked', lane: 'C', park: { question: labelPark({ labels: ['sam-step'] }, ['sam-step']), since: ago } }, 'DS-2': { ...open(23), merge_after: 'DS-1' },
    'DW-1': asks('Which size?', ago, { lane: 'A', result: { pr: 31 } }), 'DX-1': asks('Which font?', ago, { lane: 'A' }),
  });
  const state = join(process.env.HOME, '.desk-autopilot', 'acme__both');
  writeFileSync(join(state, 'triage', 'DQ-1.json'), JSON.stringify({ priority_proposal: { to: 'P1', label: 'raise' } }));
  const wait = addAsk(state, 'PR #22 now needs your merge.', Date.now(), { until: ['DR-1'] }).id;
  const about = addAsk(state, 'Add the closing line to the body of DQ-1.', Date.now(), { on: 'DQ-1' }).id;
  const byPr = addAsk(state, 'Read the review of #31.', Date.now(), { until: ['#31'] }).id, onChanged = addAsk(state, 'Admit DX-1.', Date.now(), { until: ['DX-1'] }).id;
  const l = askList(), g = (test) => l.groups.find((x) => x.members.some((m) => m.repos.includes('acme__both') && test(m)));
  const step = g((m) => m.key === 'DP-1'), gaps = g((m) => m.ticket === 'DR-1'), question = g((m) => m.key === 'DQ-1');
  const taken = cli('answer', String(step.n), 'done');
  t('AC3 done on a person\'s step no worker takes is noted for what waits on it, and its row is refused by name with what clears it',
    [step.recommendation.includes('answer done'), taken.code, /both step:DP-1: noted/.test(taken.out), /DP-1[^\n]*: not recorded, as DP-1 is your own step, which no worker takes/.test(taken.out)], [false, 11, true, true]);
  const done = cli('answer', String(step.n), 'not-now', 'Sam Person');
  t('AC3 an answer on a person\'s step reaches its row and the item of what waits on it', [done.code, /both DP-1: put off/.test(done.out), /both step:DP-1: put off/.test(done.out)], [0, true, true]);
  t('AC3 a PR whose gaps were routed to someone is asked of them, and its answer is not refused', [gaps?.who, gaps?.recommendation], ['Joni Park', 'send Joni Park one message about all of it, then answer not-now']);
  const listed = spawnSync(process.execPath, [join(BIN, 'needs-you.mjs'), 'list', '--json', '--no-settle', 'both'], { encoding: 'utf8', env: process.env, cwd: T }).stdout;
  t('DS-1813 AC3 that note says what desk tried on the PR, which has no second item', [/DR-1 waits on Joni Park[^\n]*Desk has stopped trying this PR itself: 2 tries/.test(listed), listed.includes('unblock-stop:DR-1')], [true, false]);
  const off = cli('answer', String(gaps.n), 'not-now');
  t('AC3 not-now reaches the note that it was routed, and an ask that waits on its ticket', [off.code, /routed:DR-1: put off/.test(off.out), new RegExp(`ask:${wait}: put off`).test(off.out)], [0, true, true]);
  const said = cli('answer', String(question.n), 'answer', 'Blue.');
  // Done asks GitHub whether a PR naming the ticket is open: this stand-in for gh has none.
  const gh = join(T, 'gh-none'), path = process.env.PATH;
  mkdirSync(gh, { recursive: true });
  writeFileSync(join(gh, 'gh'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
  process.env.PATH = `${gh}:${path}`;
  const finished = cli('answer', String(g((m) => m.key === 'DS-1').n), 'done');
  process.env.PATH = path;
  t('AC3 done finishes the person\'s step, and no item of it is refused for having gone', [finished.code, /both step:DS-1: noted/.test(finished.out), JSON.parse(readFileSync(queueOf('acme__both'), 'utf8')).tickets['DS-1'].state, finished.code ? finished.out : ''], [0, true, 'done', '']);
  const numbered = cli('answer', String(g((m) => m.key === 'DW-1').n), 'not-now');
  t('AC3 not-now reaches an ask that waits on a parked ticket\'s PR by its number', [numbered.code, new RegExp(`ask:${byPr}: put off`).test(numbered.out)], [0, true]);
  t('AC3 what else names a member is named as still on the list, and the answer is recorded', [said.code, said.out.split('\n').find((x) => x.includes('this answer leaves'))?.split('leaves ')[1]],
    [0, `both ask:${about}, both proposal:DQ-1 on your list, as each asks something else. Answer each on its own.`]);
  place('acme__both', { 'DX-1': asks('May I spend $40?', new Date().toISOString(), { lane: 'A' }) });
  const changed = cli('answer', String(g((m) => m.key === 'DX-1').n), 'not-now');
  t('AC3 where a member asks something else since, the ask that waits on it is named as left too', [changed.code, /DX-1[^\n]*: not recorded, as it asks something else/.test(changed.out), changed.out.includes(`leaves both ask:${onChanged} on your list`)], [11, true, true]);
}
{
  // A step needs-you lists as another person's is asked of them, whoever the map has it with.
  const theirs = (i) => ({ ...i, fyi: true, theirs: true, owner: 'Dana Other' });
  const own = theirs({ r: { slug: 'acme__app', batch: null }, t: { key: 'A-1' }, kind: 'parked', actions: [['resume'], ['not-now']] });
  const l = list(batch({ 'A-1': asks('Which colour?'), 'A-2': asks('Check it on a real phone.') }), { items: [own, theirs(follow('A-3', [{ step: 'it rings', needs: 'device' }])), follow('A-4', [{ step: 'it rings', needs: 'device' }])] });
  t('AC1 a step needs-you lists as someone else\'s is in their group', l.groups.map((g) => [g.who, keys(g)]).sort(), [[null, ['A-2', 'A-4']], ['Dana Other', ['A-1', 'A-3']]]);
}

// ---- the map and the list name one person for each approval, over real queues and configs
{
  const REPOS = ['acme__gate', 'acme__solo', 'acme__epic', 'acme__line'];
  const openPr = (pr, author, extra = {}) => ({ state: 'done', lane: 'A', result: { pr }, merge_blocked: 'approval: it changes the database schema: a person approves it before desk merges it', merge_blocked_approval: true,
    pr_status: { pr, state: 'OPEN', isDraft: false, author, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: 'a'.repeat(40), head_at: ago, base: 'main', checks: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] }, ...extra });
  const people = (slug, reviewers) => {
    const file = join(T, 'config', 'repos', slug, 'config.md'), was = readFileSync(file, 'utf8');
    writeFileSync(file, `${was.replace('| Name | `Sam Person` |\n', '| Name | `Sam Person` |\n| GitHub handle | `sam-dev` |\n')}\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | \`${reviewers}\` | \`yes\` |\n`);
  };
  // Sam opened #81 and #82, so Dana approves them. A colleague opened #83 and #84, which Sam may approve.
  place('acme__gate', { 'G-1': openPr(81, 'sam-dev'), 'G-2': openPr(82, 'sam-dev'), 'G-3': openPr(83, 'robin'), 'G-4': openPr(84, 'robin'), 'G-5': held('G-1', { lane: 'A' }), 'G-6': held('G-3', { lane: 'A' }) });
  people('acme__gate', 'Dana Other (@dana), Sam Person (@sam-dev)');
  // Sam opened #91, and the config names no one else who could approve it. A question of Sam's keeps each repo,
  // whose passes are stopped, on needs-you's list.
  place('acme__solo', { 'O-1': openPr(91, 'sam-dev'), 'O-2': asks('Which nib?', ago, { lane: 'A' }) });
  people('acme__solo', 'Sam Person (@sam-dev)');
  // An epic's own PR, unmoved for days and held for the same approval, which Dana was asked for.
  const own = { epic: 'EP-1', base: 'epic/EP-1', tickets: { 'E-1': { key: 'E-1', state: 'done', merged_at: ago, result: { pr: 94 } } }, promotion: { pr: 95, ready_by_pass: true, merge_blocked: 'approval: it changes the database schema: a person approves it before desk merges it', approval_asked: { pr: 95, head: 'b'.repeat(40), to: ['dana'], at: ago },
    review: { pr: 95, state: 'OPEN', draft: false, head: 'b'.repeat(40), author: 'sam-dev', approvals: [] }, owner: { pr: 95, owner: 'merge-driver', next: 'merge it', merge: 'driver', owned: true, mode: 'on', head: 'b'.repeat(40), target: 'main', since: new Date(Date.now() - 3 * DAY).toISOString() } } };
  place('acme__epic', { 'E-2': held('EP-1', { lane: 'A' }), 'E-3': asks('Which ink?', ago, { lane: 'A' }) });
  people('acme__epic', 'Dana Other (@dana)');
  // A green PR desk may merge and gave up on, whose ticket is Robin's.
  const stalled = 'the merge driver has not merged it';
  place('acme__line', { 'L-1': { ...openPr(97, 'robin'), merge_blocked: undefined, merge_blocked_approval: undefined, merge_stall: { pr: 97, head: 'a'.repeat(40), why: stalled, since: ago } }, 'L-2': held('L-1', { lane: 'A' }), 'L-3': asks('Which desk?', ago, { lane: 'A' }) });
  people('acme__line', 'Dana Other (@dana)');
  const line = join(T, 'config', 'repos', 'acme__line', 'config.md');
  writeFileSync(line, `${readFileSync(line, 'utf8')}\n## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`standing-merge\` | \`yes\` |\n| \`pr-merge-green\` | \`yes\` |\n| \`autopilot-merge\` | \`yes\` |\n`);
  writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__line', 'triage', 'L-1.json'), JSON.stringify({ assignee: 'Robin Else' }));
  const epic = [join(process.env.DESK_HOME, 'repos', 'acme__epic', 'batches', 'EP-1'), join(process.env.HOME, '.desk-autopilot', 'acme__epic', 'batches', 'EP-1')];
  for (const d of [epic[0], join(epic[1], 'orchestrators')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(epic[0], 'queue.json'), JSON.stringify(own));
  // With nothing of Sam's in it, the epic's batch is on that list only while its passes run.
  writeFileSync(join(epic[1], 'orchestrators', 'q.json'), JSON.stringify({ queue: join(epic[0], 'queue.json'), batch: 'EP-1', pid: 1, at: new Date().toISOString() }));
  const { batches } = loadBatches({ slugs: REPOS });
  const view = buildView(batches, { now: Date.now(), ...graphOptions(), mergeOf: () => 'no' }), repo = (slug) => view.repos.find((r) => r.slug === slug);
  const roots = (slug) => repo(slug).roots.filter((x) => ['pr', 'epic-pr'].includes(x.kind)).map((x) => [x.key, x.who, x.act]).sort();
  t('DS-1971 AC1 AC4 an approval that is another person\'s names them on the map, and one that is not stays the person\'s', roots('acme__gate'),
    [['#81', 'Dana Other', 'approve'], ['#82', 'Dana Other', 'approve'], ['#83', 'Sam Person', 'approve'], ['#84', 'Sam Person', 'approve']]);
  t('DS-1971 AC2 each person\'s approvals are a step of their own, with its own counts', repo('acme__gate').path.map((s) => [s.who, s.items, s.frees.count, s.frees.closes.length]).sort(),
    [['Dana Other', ['#81', '#82'], 3, 2], ['Sam Person', ['#83', '#84'], 3, 2]]);
  t('DS-1971 AC1 an approval config names no one for is not put to the person', roots('acme__solo'), [['#91', 'owner unknown', 'approve']]);
  t('DS-1971 a stalled merge on another person\'s ticket names them on the map too', repo('acme__line').roots.filter((x) => x.kind === 'pr').map((x) => [x.who, x.action]), [['Robin Else', `merge #97, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 97 --merge --repo acme/line && gh pr merge 97 --repo acme/line --match-head-commit <sha>): ${stalled}`]]);
  // needs-you's own items beside both, so the list cannot agree only by taking the map's word.
  const onItems = collect({ reads: null }).items.filter((i) => REPOS.includes(i.r.slug)).map((i) => [i.r.slug, `#${itemPr(i) || i.promotionOwner}`, i.theirs ? i.owner ?? 'owner unknown' : null]).filter(([, pr]) => /^#\d+$/.test(pr)).sort();
  const onMap = view.repos.flatMap((r) => r.roots.filter((x) => ['pr', 'epic-pr'].includes(x.kind)).map((x) => [r.slug, x.key, x.who === r.me ? null : x.who])).sort();
  const onList = askList().groups.flatMap((g) => g.members.filter((m) => m.pr && REPOS.includes(m.repos[0])).map((m) => [m.repos[0], m.key, g.who])).sort();
  t('DS-1971 AC3 the map and the list name the same person for every approval', [onMap, onList], [onItems, onItems]);
  t('DS-1971 AC3 each of them, whoever takes it', onMap.map(([, pr, who]) => [pr, who]), [['#95', 'Dana Other'], ['#81', 'Dana Other'], ['#82', 'Dana Other'], ['#83', null], ['#84', null], ['#97', 'Robin Else'], ['#91', 'owner unknown']]);
  // The same epic PR, now waiting on a push of its base that only Sam allows, though its approval is with Dana.
  const hold = own.promotion.merge_blocked, { merge_blocked: _, ...promotion } = own.promotion;
  writeFileSync(join(epic[0], 'queue.json'), JSON.stringify({ ...own, base_push_ask: { since: ago, base: 'epic/EP-1', source: 'main' }, promotion: { ...promotion, hold_green: { hold }, owner: { ...promotion.owner, merge: null, next: 'sync epic/EP-1 with main' } } }));
  // Robin's spine to approve and question, Sam's spine, and one whose approval came through a session, on Sam's own PR.
  const spine = (since) => ({ state: 'parked', lane: 'A', result: { pr: 70 }, spine_check: { ok: true }, park: { act: 'spine', question: 'spine awaiting approval: its specs passed the check', since } });
  place('acme__spine', { 'N-1': spine(ago), 'N-2': spine(ago), 'N-3': asks('OK to deploy it to production?', ago, { lane: 'A' }), 'N-4': openPr(74, 'sam-dev', { approved: true, approved_at: ago, approved_relayed_from: 'session-9' }) });
  people('acme__spine', 'Dana Other (@dana)');
  for (const k of ['N-1', 'N-3']) writeFileSync(join(process.env.HOME, '.desk-autopilot', 'acme__spine', 'triage', `${k}.json`), JSON.stringify({ assignee: 'Robin Else' }));
  const now = buildView(loadBatches({ slugs: ['acme__epic', 'acme__spine'] }).batches, { now: Date.now(), ...graphOptions(), mergeOf: () => 'no' });
  const mapped = (slug, keep) => now.repos.find((r) => r.slug === slug).roots.filter(keep).map((x) => [x.key, x.act, x.who]).sort();
  const groups = askList().groups, listedAs = (slug, keep) => groups.flatMap((g) => g.members.filter((m) => m.repos.includes(slug) && keep(m)).map((m) => [m.key, m.act, g.who ?? 'Sam Person'])).sort();
  const isPr = (x) => x.kind === 'epic-pr', isTicket = (x) => x.kind === 'ticket';
  t('DS-1971 AC3 a push of its base is the person\'s to allow in both, whoever approves the PR', [mapped('acme__epic', isPr), listedAs('acme__epic', isPr)], Array(2).fill([['#95', 'base-push:epic/EP-1', 'Sam Person']]));
  t('DS-1971 AC3 a ticket\'s own approval names one person in both', [mapped('acme__spine', isTicket), listedAs('acme__spine', isTicket)],
    Array(2).fill([['N-1', 'spine', 'Robin Else'], ['N-2', 'spine', 'Sam Person'], ['N-3', 'prod', 'Robin Else'], ['N-4', 'approve-ticket', 'Sam Person']]));
  for (const slug of [...REPOS, 'acme__spine']) place(slug, {});
  rmSync(join(epic[0], 'queue.json'));
}

// ---- DS-1816: production's owner, one deploy window, and Dependabot PRs
{
  const item = (kind, key, extra) => ({ r: { slug: 'acme__app', batch: null }, t: { key }, kind, actions: [['not-now']], ...extra });
  const items = [
    follow('A-20', [{ step: 'run `cdk deploy WorkerStack`' }]), follow('A-21', [{ step: 'deploy the crons' }, { step: 'check the queue drains after it' }]),
    follow('A-22', [{ step: 'the report shows the new column', after: 'production' }]), follow('A-23', [{ step: 'deploy the preview to staging' }]),
    follow('B-20', [{ step: '`pulumi up` in infra/' }], { slug: 'acme__web' }), follow('A-24', [{ step: 'the menu opens', needs: 'device' }]),
    item('promote', 'promote:acme__app:1@production', { standing: { target: 'production' } }),
  ];
  const at = [batch({ 'A-1': asks('OK to run the migration on production?'), 'A-2': asks('Which colour?'), 'A-3': asks('Approve the production flag?') }), batch({}, { repo: 'acme__web' })];
  const of = (l, act, slug = 'acme__app') => l.groups.filter((g) => g.act === act && g.members.some((m) => m.repos.includes(slug)));
  const l = list(at, { items, unowned: () => true, claimed: (m) => m.key === 'A-3' });
  t('DS-1816 AC2 a repo\'s merged tickets with a deploy step are one deploy window, apart from another repo\'s', [of(l, 'deploy').map(keys), of(l, 'deploy', 'acme__web').map(keys)], [[['A-20', 'A-21', 'A-23']], [['B-20']]]);
  t('DS-1816 AC2 which lists each step, and desk runs none', askLines(of(l, 'deploy')[0]), [
    'one deploy window: A-20 (app), A-21 (app), A-23 (app). It clears 3 items. Recommended: run them all in one deploy window, as desk runs none of them, then answer done "<what you saw>".',
    'A-20 (app): run `cdk deploy WorkerStack`', 'A-21 (app): deploy the crons; check the queue drains after it', 'A-23 (app): deploy the preview to staging']);
  const [owner] = of(l, 'prod-owner');
  t('DS-1816 AC1 one ask a repo asks who owns production, naming what waits with no session on it', of(l, 'prod-owner').length === 1 && askLines(owner), [
    'say who owns production in acme/app: 5 items wait on it with no session on them (A-1, A-20, A-21, A-22, the promotion to production). Recommended: answer "me", or the name of who does, which desk keeps as §4 Production owner.']);
  t('DS-1816 AC1 a repo whose row names someone is not asked', list(at, { items, unowned: (s) => s === 'acme__web' }).groups.filter((g) => g.act === 'prod-owner').map((g) => g.members[0].repos), [['acme__web']]);
  t('DS-1816 AC1 nor is one with nothing waiting on production', list(at, { items: [follow('A-24', [{ step: 'the menu opens', needs: 'device' }])], unowned: (s) => s === 'acme__web' }).groups.some((g) => g.act === 'prod-owner'), false);
  const mixed = [follow('A-25', [{ step: 'run scripts/backfill.mjs on production' }, { step: 'check the queue drains' }]), follow('A-26', [{ step: 'run scripts/backfill-grades.mjs', row: 'standing-prod-migration' }]),
    follow('A-27', [{ step: 'Backfill the users table in production' }]), follow('A-28', [{ step: 'Backfill the users table on staging' }])];
  t('DS-1816 AC1 a check with one step on production, by its words or its row, is named too', of(list(at, { items: mixed, unowned: () => true, claimed: (m) => m.kind === 'ticket' }), 'prod-owner').map((g) => g.members[0].detail), ['3 items wait on it with no session on them (A-25, A-26, A-27)']);
  t('DS-1816 AC5 no production step is one desk may take, even after a yes', map(at).repos.flatMap((r) => r.roots).filter((r) => r.act === 'prod').map((r) => r.desk_may_act), ['no', 'no']);
  const bumps = (slug) => (slug === 'acme__app' ? [{ number: 40, title: 'Bump react from 17.0.2 to 18.0.0', createdAt: '2026-12-19T10:00:00Z', act: 'bump' }, { number: 41, title: 'Bump the npm group with 3 updates', createdAt: '2026-12-18T10:00:00Z', act: 'bump' }] : []);
  const how = (n) => ` (to merge it, pinned to its head: node ~/.claude/desk/bin/gate.mjs may-arm ${n} --merge --repo acme/app && gh pr merge ${n} --repo acme/app --match-head-commit <sha>)`;
  t('DS-1816 AC4 major Dependabot PRs are one group', askLines(group(list(at, { bumps }), 'bump')), [
    'one round of Dependabot PRs desk never merges: PR #40 (app), PR #41 (app). Recommended: read what each one changes, then close it, or merge it with the command given for each, which refuses while Codex has still to read its head.',
    `PR #40 (app): Bump react from 17.0.2 to 18.0.0${how(40)}`, `PR #41 (app): Bump the npm group with 3 updates${how(41)}`]);
}
{
  // Over a real queue and config: the row the answer is written to, and the PRs the last pass listed.
  const state = join(process.env.HOME, '.desk-autopilot', 'acme__prod'), config = join(T, 'config', 'repos', 'acme__prod', 'config.md');
  const merged = (pr, step) => ({ state: 'done', lane: 'A', result: { pr }, merged_at: ago, pr_status: { pr, state: 'MERGED', merged_at: ago }, follow_on: [{ step, row: null }] });
  place('acme__prod', { 'R-1': merged(51, 'run `cdk deploy WorkerStack`'), 'R-2': merged(52, 'deploy the API to production'),
    'R-3': asks('Approve the production flag?', ago, { lane: 'A', park: { question: 'Approve the production flag?', since: ago, claim: { session: 's-1', at: new Date().toISOString() } } }), 'R-4': asks('Approve the production grant?', ago, { lane: 'A' }) });
  const pr = (number, title, days, extra = {}) => ({ number, title, createdAt: new Date(Date.now() - days * DAY).toISOString(), baseRefName: 'main', author: { login: 'app/dependabot' }, ...extra });
  const prs = [pr(60, 'Bump react from 17.0.2 to 18.0.0', 1), pr(61, 'Bump a from 1.0.0 to 1.1.0', 8, { headRefOid: 'a61' }), pr(62, 'Bump b from 1.0.0 to 1.0.1', 6, { headRefOid: 'a62' }), pr(63, 'Bump c from 1.0.0 to 1.1.0', 8, { headRefOid: 'a63' }), pr(64, 'Bump d from 1.0.0 to 2.0.0', 9, { author: { login: 'dana' } }), pr(65, 'Bump e from 1.0.0 to 1.1.0', 8, { headRefOid: 'b65' }), pr(66, 'Bump f from 1.0.0 to 1.1.0', 8, { headRefOid: 'a66' })];
  // What the merge driver last held for a review: #63 is red, so not one, #65 has moved on since, and no
  // review can be read on #66, so a person merges it.
  mkdirSync(join(state, 'merge-driver'), { recursive: true });
  for (const [n, head] of [[61, 'a61'], [62, 'a62'], [65, 'a65'], [66, 'a66 by-hand']]) writeFileSync(join(state, 'merge-driver', `unreviewed-${n}`), `${head}\n`);
  mkdirSync(join(state, 'cache', 'pr-lists'), { recursive: true });
  writeFileSync(join(state, 'cache', 'pr-lists', 'acme__prod.json'), JSON.stringify({ open: { value: { prs }, at: new Date().toISOString() } }));
  const mine = (act) => askList().groups.filter((g) => g.act === act).flatMap((g) => g.members.filter((m) => m.repos.includes('acme__prod')).map((m) => m.key));
  t('DS-1816 AC4 a major Dependabot PR the last pass listed is asked about, whatever its age', mine('bump'), ['PR #60']);
  t('DS-1816 AC3 with the rule off, no untended one is', mine('bump-review'), []);
  const base = readFileSync(config, 'utf8');
  writeFileSync(config, `${base}\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Auto-unblock | \`shadow\` | \`on\` |\n| Unblock: untended Dependabot PRs | \`shadow\` | \`on\` |\n`);
  t('DS-1816 AC3 with it on, a minor one open over 7 days that the driver holds only for a review at its head is asked to be reviewed',mine('bump-review'), ['PR #61']);
  t('DS-1816 AC3 and one no review can be read on is the person\'s to merge, beside the majors', mine('bump').sort(), ['PR #60', 'PR #66']);
  const owner = () => askList().groups.find((g) => g.act === 'prod-owner' && g.members[0].repos[0] === 'acme__prod');
  const n = String(owner()?.n);
  t('DS-1816 AC1 a ticket a live session holds is not one waiting for an owner', owner()?.members[0].detail, '3 items wait on it with no session on them (R-4, R-1, R-2)');
  const no = [cli('answer', n, 'done'), cli('answer', n, 'answer'), cli('answer', n, 'answer', 'none')];
  t('DS-1816 AC1 an answer that names no one is refused', no.map((r) => [r.code, /not recorded, as it asks who owns production/.test(r.out)]), Array(3).fill([11, true]));
  const off = cli('answer', n, 'not-now');
  t('DS-1816 AC1 it can be put off, and is then shown as answered', [off.code, owner()?.members[0].answered?.action], [0, 'not-now']);
  const queue = readFileSync(queueOf('acme__prod'), 'utf8');
  const yes = cli('answer', n, 'answer', 'me');
  t('DS-1816 AC1 the answer is stored as §4 Production owner, and is not asked again', [yes.code, /^\| Production owner \| `Sam Person` \|/m.test(readFileSync(config, 'utf8')), owner() ?? null], [0, true, null]);
  t('DS-1816 AC5 no ticket or step moved on it', readFileSync(queueOf('acme__prod'), 'utf8') === queue, true);
  const deploy = askList().groups.find((g) => g.act === 'deploy' && g.members[0].repos[0] === 'acme__prod');
  t('DS-1816 AC2 the deploy window still lists each step', askLines(deploy).slice(1).map((x) => x.split(': ').at(-1)), ['run `cdk deploy WorkerStack`', 'deploy the API to production']);
  const done = cli('answer', String(deploy.n), 'done', 'Both are out.');
  t('DS-1816 AC2 done records each ticket\'s steps', [done.code, ['R-1', 'R-2'].every((k) => done.out.includes(`follow:${k}: `))], [0, true]);
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
