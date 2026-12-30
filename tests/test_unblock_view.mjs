// suite: unblock map (the roots that hold a repo's blocked tickets, ranked, with the path that clears them)
// layer: L2
// covers: desk/bin/unblock-view.mjs desk/bin/merge-lifts.mjs desk/bin/desk-q-json.mjs
// buildView over in-memory batches, and unblockView and desk-q over fixture queues under a throwaway HOME,
// DESK_HOME and config root. Nothing touches your real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-view-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { REBUILD_MS, actionOf, backlogStep, buildView, mergeSay, unblockView } = await import('../desk/bin/unblock-view.mjs');
const { NOBODY } = await import('../desk/bin/desk-q-model.mjs');
const { isAct } = await import('../desk/bin/step-acts.mjs');
const { loadBatches } = await import('../desk/bin/wait-graph.mjs');
const { decideMergeHolds } = await import('../desk/bin/pass/parks.mjs');
const { putOffEntry } = await import('../desk/bin/not-now.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-12-20T14:00:00.000Z');
const held = (by, extra = {}) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')} — starts once their PRs merge`, since: '2026-12-19T14:00:00.000Z' }, ...extra });
const asks = (question, since = '2026-12-20T10:00:00.000Z', extra = {}) => ({ state: 'parked', park: { question, since }, ...extra });
const batch = (tickets, { repo = 'acme__app', name = null, q = {}, register = [], ...more } = {}) => ({
  repo, batch: name, stateDir: `/s/${name ?? 'std'}`, queue: `/q/${name ?? 'std'}.json`, me: 'Sam Person', triage: () => null, register: new Map(register.map((e) => [e.key, e])),
  q: { ...q, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }, ...more,
});
// Every root of a person's any view here gives without a code: what the last check but AC5's and AC6's reads.
const uncoded = [];
let coded = 0;
const seen = (v) => { for (const r of v.roots) if (r.authority.startsWith('person:')) { if (r.act && isAct(r.act.split(':')[0])) coded++; else uncoded.push([r.key, r.action, r.act]); } return v; };
const view = (batches, opts = {}) => seen(buildView([].concat(batches), { now: NOW, mergeOf: () => 'yes', ...opts }).repos[0]);
const root = (v, key) => v.roots.find((r) => r.key === key);

// ---- the zero-worker day: two made-up queues shaped as that day's were
const fixture = (f) => readFileSync(join(HERE, 'fixtures', 'wait-graph', f), 'utf8');
const place = (slug, name, body) => {
  const sub = name ? ['batches', name] : [];
  const dir = join(process.env.DESK_HOME, 'repos', slug, ...sub), state = join(process.env.HOME, '.desk-autopilot', slug, ...sub);
  for (const d of [dir, state]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'queue.json'), body);
  return join(dir, 'queue.json');
};
const queue = place('acme__shop', null, fixture('standing-queue.json'));
place('acme__shop', 'ABC-1', fixture('epic-queue.json'));
mkdirSync(join(T, 'config', 'repos', 'acme__shop'), { recursive: true });
writeFileSync(join(T, 'config', 'repos', 'acme__shop', 'config.md'), '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/shop` |\n\n## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| `standing-merge` | `ask` |\n');
{
  const v = buildView(loadBatches({ slugs: ['acme__shop'] }).batches, { now: NOW, mergeOf: () => 'yes' }).repos[0];
  const [top] = v.roots;
  t('AC1 the first root is the epic PR', [top.label, top.kind, top.batch], ['epic #901', 'epic-pr', 'ABC-1']);
  t('AC1 it frees at least 30 startable tickets', [top.frees.startable.length >= 30, top.frees.startable.length], [true, 33]);
  t('AC1 it holds a worker: clearing it starts a ticket at once', [top.holds_worker, v.path[0].starts.includes('ABC-10'), v.path[0].starts.includes('ABC-16')], [true, true, false]);
  t('the chain behind it is in order: a ticket only after the one it waits on', [v.path[0].then.findIndex((x) => x.key === 'ABC-10') < v.path[0].then.findIndex((x) => x.key === 'ABC-16'), v.path[0].then.find((x) => x.key === 'ABC-10').frees], [true, ['ABC-16', 'ABC-17']]);
  t('every blocked row has a root, and the counts are the rows', [v.unexplained, v.items.length, v.counts.waiting + v.counts.needs + v.counts.putoff], [[], v.items.length, v.items.length]);
  t('a ticket behind a parked one is freed by the answer, but starts only after that ticket merges',
    [root(v, 'ABC-51').frees.startable, v.path.find((s) => s.items.includes('ABC-51')).starts], [['ABC-51', 'ABC-52'], ['ABC-51']]);
  t('the headline counts both and names the first', v.headline, `${v.items.length} blocked ticket(s) come down to ${v.roots.length} root(s). First: epic #901, which frees 33 (desk).`);
}

// ---- AC2: the root holding a worker first, though the other frees more
{
  const put = { 'P-1': asks('later?') };
  const v = view(batch({ ...put, 'N-1': { state: 'running' }, 'H-1': held('P-1'), 'H-2': held('P-1'), 'H-3': held('P-1'), 'H-4': held('N-1') },
    { register: [putOffEntry({ question: 'later?', ticket: 'P-1', by: 'Sam Person', at: '2026-12-19T10:00:00Z', days: 3650 })] }));
  t('AC2 the root holding a worker is first, over a put-off one that frees more', v.roots.map((r) => [r.key, r.holds_worker, r.frees.startable.length]), [['N-1', true, 1], ['P-1', false, 4]]);
  t('AC2 a put-off root says who put it off, and closes its row', [root(v, 'P-1').dead?.why, root(v, 'P-1').dead?.by, root(v, 'P-1').frees.closes, v.counts.putoff], ['put off', 'Sam Person', ['P-1'], 1]);
}
{
  const v = view(batch({ 'N-1': { state: 'running' }, 'Q-1': asks('Which name?'), 'H-1': held('N-1'), 'H-2': held('N-1') }));
  t('between two that hold a worker, the one that lets more start is first', v.roots.map((r) => r.key), ['N-1', 'Q-1']);
  const tie = view(batch({ 'Q-2': asks('Which name?', '2026-12-20T09:00:00.000Z'), 'Q-1': asks('Which one?'), 'N-1': { state: 'running' }, 'H-1': held('N-1') }));
  t('on a tie of what they free, closes decides, and then the older', tie.roots.map((r) => r.key), ['Q-2', 'Q-1', 'N-1']);
}

// ---- AC3: one action, one step
{
  const v = view(batch({
    'C-1': asks('Needs a phone session: does the call connect?'), 'C-2': asks('Check the menu on a real phone, then say if it is right.'), 'C-3': asks('Which colour should it be?'), 'C-4': asks('Which size should it be?'),
    'H-1': held('C-1|C-2'),
  }));
  const phone = v.path.filter((s) => s.action.startsWith('one phone session'));
  t('AC3 two person roots with the same action are one step', [phone.length, phone[0]?.items, phone[0]?.who], [1, ['C-1', 'C-2'], 'Sam Person']);
  t('AC3 the step lists every item it closes', phone[0]?.frees.closes, ['C-1', 'C-2']);
  t('AC3 a ticket behind both is freed by the step, though by neither root alone', [phone[0]?.frees.startable.includes('H-1'), root(v, 'C-1').frees.later, root(v, 'C-2').frees.later], [true, ['H-1'], ['H-1']]);
  t('AC3 negative control: two unlike questions stay two steps', v.path.filter((s) => s.items.includes('C-3') || s.items.includes('C-4')).map((s) => s.items), [['C-3'], ['C-4']]);
  const two = view(batch({ 'C-1': asks('A phone session for this one'), 'C-2': asks('A phone session with Joni Park for this one') }, { people: { designer: 'Joni Park' } }));
  t('AC3 negative control: the same action by another person is a step of its own', two.path.map((s) => s.who).sort(), ['Joni Park', 'Sam Person']);
  const done = (n) => ({ state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head_at: '2026-12-20T08:00:00.000Z' } });
  const more = view(batch({ 'D-1': done(7), 'D-2': done(8), 'H-1': held('D-1'), 'H-2': held('D-2'), 'F-1': { state: 'failed' }, 'F-2': { state: 'failed' } }), { mergeOf: () => 'no' });
  t('AC3 two PRs the person merges are one step, and so are two failed tickets', more.path.map((s) => s.items).sort(), [['#7', '#8'], ['F-1', 'F-2']]);
  t('an action is read from the question\'s own words', [actionOf('Approve the grant on production'), actionOf('run scripts/backfill.mjs on production'), actionOf('Run the tests. The production copy reads well.'), actionOf('The production copy reads well; which word?'), actionOf('Which colour?'), actionOf(null)], ['prod', 'prod', null, null, null, null]);
  t('a question about a product\'s sign-in is no sign-in, an instruction to sign in is', ['Which label should the login button have?', 'Should users have to sign in again after a password reset?', 'Its session lives on login 2: which one?', 'Please sign in to the staging portal', 'The token expired. Log in again, then say done'].map(actionOf), [null, null, null, 'signin', 'signin']);
}

// ---- AC4: who acts, whether desk may, what it frees and its age
{
  const pr = (n, extra = {}) => ({ state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head_at: '2026-12-20T08:00:00.000Z', ...extra } });
  const b = () => batch({
    'N-1': { state: 'running' }, 'H-1': held('N-1'), 'Q-1': asks('Which name?'), 'H-2': held('X-1', { held_outside: 'X-1' }), 'D-1': pr(7), 'H-3': held('D-1'), 'D-2': pr(8, { isDraft: true }), 'H-4': held('D-2'),
  }, { triage: (k) => (k === 'H-2' ? { blockers: [{ key: 'X-1', category: 'new', assignee: 'Dana Ops' }] } : null) });
  const v = view(b(), { mergeOf: () => 'ask' });
  const say = (key) => { const r = root(v, key); return [r.who, r.authority, r.desk_may_act]; };
  t('AC4 a running ticket is desk\'s', say('N-1'), ['desk', 'desk-auto', 'yes']);
  t('AC4 a question is the person\'s', say('Q-1'), ['Sam Person', 'person:Sam Person', 'no']);
  t('AC4 a ticket in no batch is its assignee\'s', say('X-1'), ['Dana Ops', 'outside', 'no']);
  t('AC4 a ready PR is desk\'s after one yes, where the merge grant asks', say('#7'), ['desk', 'desk-ask', 'ask']);
  t('AC4 a draft PR is desk\'s to clear, whatever the merge grant', say('#8'), ['desk', 'desk-auto', 'yes']);
  t('AC4 a ready PR is the person\'s with no merge grant', root(view(b(), { mergeOf: () => 'no' }), '#7').authority, 'person:Sam Person');
  t('AC4 every root carries all four', v.roots.filter((r) => !r.who || !['yes', 'ask', 'no'].includes(r.desk_may_act) || !r.frees.count || typeof r.age_hours !== 'number').map((r) => r.key), []);
  t('AC4 the age is from when its wait began', [root(v, 'Q-1').age_hours, root(v, '#7').age_hours], [4, 6]);
}

// mergeSay: the config's grant, a tap that covers the PR, a yes away, and the person's.
{
  const conf = (slug, answer, more = '') => { mkdirSync(join(T, 'config', 'repos', slug), { recursive: true }); writeFileSync(join(T, 'config', 'repos', slug, 'config.md'), `## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`standing-merge\` | \`${answer}\` |\n${more}`); };
  conf('acme__yes', 'yes'); conf('acme__tap', 'tap'); conf('acme__no', 'no');
  const [A, B] = ['a', 'b'].map((c) => c.repeat(40));
  const tickets = { 'D-1': { key: 'D-1', state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', head: A, base: 'main' } } };
  const tap = (heads, target = 'main') => ({ merge: { target, heads } });
  const of = (repo, approved, q = { tickets }) => mergeSay({ repo, q: { ...q, approved } }, 7);
  t('desk may merge by the config, by a tap covering the PR, after a yes, or not', [of('acme__yes'), of('acme__tap', tap({ 7: A })), of('acme__tap', tap({ 8: A })), of('acme__no')], ['yes', 'yes', 'ask', 'no']);
  t('a tap covers a PR only at the head and into the target it was given for', [of('acme__tap', tap({ 7: B })), of('acme__tap', tap({ 7: A }, 'release'))], ['ask', 'ask']);
  t('a PR no ticket owns merges only on the config\'s own grant', [of('acme__yes', null, {}), of('acme__tap', tap({ 7: A }), {})], ['yes', 'no']);
  // The batch's own promotion or epic PR under §3b Promotion merge.
  const rows = (prod) => `\n## 3b. Limits and budgets\n\n| Setting | Value |\n|---|---|\n| Promotion owner | \`on\` |\n| Promotion merge | \`yes\` |\n\n## 4. Facts\n\n| Field | Value |\n|---|---|\n| Main deploys production | \`${prod}\` |\n`;
  conf('acme__prod', 'yes', rows('yes')); conf('acme__free', 'yes', rows('no'));
  // As the driver records it: a target only while it asks for an approval (promotion-owner.mjs decideOwner).
  const feature = (extra = {}) => ({ feature: true, base: 'feat/x', tickets: {}, promotion: { pr: 7, owner: { pr: 7, head: A } }, ...extra });
  const epic = (extra = {}) => ({ ...feature(extra), feature: false, epic: 'E-1' });
  t('an epic PR is desk\'s by the standing yes, by an approval of its head or by a tap covering it, after a yes otherwise, and the person\'s where a child carried a merge hold',
    [of('acme__free', null, epic()), of('acme__prod', null, epic({ promotion_approval: { pr: 7, head: A, target: 'main' } })), of('acme__tap', tap({ 7: A }), epic()), of('acme__prod', null, epic()), of('acme__tap', tap({ 7: B }), epic()),
      of('acme__free', null, epic({ tickets: { 'C-1': { key: 'C-1', state: 'done', merged_at: '2026-12-19T08:00:00Z', result: { pr: 3 }, promotion_hold: 'infra' } } }))], ['yes', 'yes', 'yes', 'ask', 'ask', 'no']);
  t('a promotion PR is desk\'s where merging deploys nothing or its head is approved, after a yes where it deploys, and the person\'s with the row unset',
    [of('acme__free', null, feature()), of('acme__prod', null, feature({ promotion_approval: { pr: 7, head: A, target: 'main' } })), of('acme__prod', null, feature({ promotion_approval: { pr: 7, head: B, target: 'main' } })), of('acme__yes', null, feature())], ['yes', 'yes', 'ask', 'no']);
}

// ---- what each root asks, where the plain wait would name the wrong one
{
  const done = (n, extra = {}, ps = {}) => ({ state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head_at: '2026-12-20T08:00:00.000Z', ...ps }, ...extra });
  const who = (v, key) => { const r = root(v, key); return r && [r.who, r.desk_may_act, r.action]; };
  // A queued ticket waits on nothing the graph reads, and is a Waiting row itself.
  const queued = view(batch({ 'Q-1': { state: 'queued' }, 'H-1': held('Q-1') }));
  t('a Waiting ticket that waits on nothing itself is still the root of what waits behind it', [who(queued, 'Q-1'), queued.items.filter((i) => i.key === 'Q-1').map((i) => [i.held_by, i.root === root(queued, 'Q-1').id])], [['desk', 'yes', 'finish Q-1'], [[null, true]]]);
  // Finished with no PR: only the person can let what waits on it start.
  const none = view(batch({ 'D-1': { state: 'done' }, 'H-1': held('D-1'), 'H-2': held('D-1') }));
  t('AC4 a blocker finished with no PR is the person\'s to release, not desk\'s to finish', [who(none, 'D-1'), root(none, 'D-1')?.frees.startable], [['Sam Person', 'no', 'let the tickets behind D-1 start'], ['H-1', 'H-2']]);
  // A PR desk may merge by the grant, but not by what holds this one.
  const v = view(batch({ 'D-1': done(7, { hold_read: { pr: 7, files: ['infra/x.tf'] } }), 'H-1': held('D-1'), 'D-2': done(8, { merge_after: 'S-1' }), 'H-2': held('D-2'), 'D-3': done(9, { gap_step: { pr: 9, routed: { to: 'Dana Ops', role: 'designer', at: '2026-12-20T09:00:00.000Z', ask: 'which icon?' } } }) },
    { ctx: { ...NOBODY, afterKinds: () => ({ steps: ['S-1'], admit: [], order: [], gate: [] }) } }));
  t('AC4 a PR a merge hold covers is the person\'s to merge', who(v, '#7'), ['Sam Person', 'no', 'merge #7, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 7 --merge --repo acme/app && gh pr merge 7 --repo acme/app --match-head-commit <sha>)']);
  t('AC4 a PR that merges after the person\'s step waits on the step, which is the root', [who(v, 'S-1'), root(v, 'S-1')?.frees, root(v, '#8') ?? null], [['Sam Person', 'no', 'take your step S-1'], { count: 1, startable: ['H-2'], closes: [], later: [] }, null]);
  t('AC4 a PR whose review gaps went to someone else is theirs, and its row is explained', [who(v, '#9'), v.items.find((i) => i.key === 'D-3')?.who_acts, v.unexplained], [['Dana Ops', 'no', 'settle the review gaps of #9'], 'Dana Ops', []]);
}
// An open epic PR waits on a child not through: the child's question is the root, not the merge.
{
  const child = (state) => [batch({ 'C-1': state }, { name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z' } } }), batch({ 'H-1': held('E-1') })];
  const open = view(child(asks('Which name?')));
  t('an epic PR with a child still open waits on that child', [open.roots.map((r) => r.key), root(open, 'C-1')?.frees.startable], [['C-1'], ['C-1', 'H-1']]);
  const through = view(child({ state: 'done', merged_at: '2026-12-18T08:00:00.000Z', result: { pr: 3 } }));
  t('negative control: with every child through, its merge is the root', through.roots.map((r) => r.label), ['epic #9']);
  const step = { ctx: { ...NOBODY, afterKinds: () => ({ steps: ['S-1'], admit: [], order: [], gate: [] }) } };
  const pr = (n) => ({ state: 'done', merge_after: 'S-1', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [] } });
  t('AC3 two PRs that merge after the same step of the person are one step', view(batch({ 'D-1': pr(7), 'D-2': pr(8), 'H-1': held('D-1'), 'H-2': held('D-2') }, step)).path.map((s) => [s.action, s.items, s.frees.startable]), [['take your step S-1', ['S-1', '#7', '#8'], ['H-1', 'H-2']]]);
  // The step itself parked in the batch, and one of two PRs behind it needing a second step too.
  const after = (kinds) => ({ ctx: { ...NOBODY, afterKinds: (x) => ({ steps: [], admit: [], order: [], gate: [], ...kinds[x.key] }) } });
  const parked = view(batch({ 'S-1': asks('Set up the account'), 'D-1': pr(7), 'D-2': pr(8), 'H-1': held('D-1'), 'H-2': held('D-2') }, after({ 'D-1': { steps: ['S-1'] }, 'D-2': { steps: ['S-1', 'S-2'] } })));
  t('AC3 a step parked in the batch and the PRs that merge after it are one step', parked.path.map((s) => [s.action, s.items, s.frees.startable, s.frees.later]), [['take your step S-1', ['S-1', '#7', '#8'], ['S-1', 'H-1'], ['H-2']], ['take your step S-2', ['S-2', '#8'], [], ['H-2']]]);
  const admits = view(batch({ 'U-1': { state: 'queued' }, 'D-1': pr(7), 'D-2': pr(8), 'H-1': held('D-1'), 'H-2': held('D-2') }, { ctx: { ...after({ 'D-1': { admit: ['A-1'] }, 'D-2': { admit: ['A-2'] } }).ctx, unadmitted: () => true } }));
  t('AC3 every ticket to admit is one step, whether queued here or in no batch with a PR behind it', admits.path.map((s) => [s.action.split(':')[0], [...s.items].sort(), s.who, [...s.frees.startable].sort()]), [['one admit', ['#7', '#8', 'A-1', 'A-2', 'U-1'], 'Sam Person', ['H-1', 'H-2', 'U-1']]]);
  const outside = view(batch({ 'D-1': pr(7), 'H-1': held('S-1', { held_outside: 'S-1' }) }, after({ 'D-1': { steps: ['S-1'] } })));
  t('AC3 a step that holds a ticket and that a PR merges after is one step', outside.path.map((s) => [s.action, s.items, s.frees.startable]), [['take your step S-1', ['S-1', '#7'], ['H-1']]]);
  const draft = view(batch({ 'D-1': { ...pr(7), pr_status: { ...pr(7).pr_status, isDraft: true } }, 'H-1': held('D-1') }, after({ 'D-1': { steps: ['S-1'] } })));
  t('a draft PR is a root to clear now, beside the step it merges after, and neither alone frees what waits', [draft.roots.map((r) => [r.key, r.who, r.frees.startable, r.frees.later.includes('H-1')]), draft.path.map((s) => s.after)], [[['#7', 'desk', [], true], ['S-1', 'Sam Person', [], true]], [[], []]]);
  // Held for another ticket's code, as the merge driver holds it: that ticket's own next move is the root.
  const behind = (extra, kinds = {}, c1 = asks('Which name?'), more = {}) => view(batch({ ...(c1 ? { 'C-1': c1 } : {}), 'D-1': { ...pr(7), merge_after: null, ...extra }, 'H-1': held('D-1') }, { ...after({ 'D-1': kinds }), ...more }));
  const said = (v) => v.roots.map((r) => [r.key, r.action, r.desk_may_act, r.frees.startable]), answer = [['C-1', 'answer C-1', 'no', ['C-1', 'H-1']]];
  const ordered = behind({ merge_order: 'C-1' });
  t('AC4 a PR in the merge order behind a parked ticket waits on that ticket\'s answer, and is not desk\'s to merge', said(ordered), answer);
  t('its answer settles that ticket alone, and what waits on the PR starts only once both merge', [ordered.path.map((s) => s.items), ordered.path[0].starts, ordered.path[0].then], [[['C-1']], ['C-1'], [{ key: 'C-1', frees: ['H-1'] }]]);
  t('AC4 so does one that merges after a ticket a worker builds', said(behind({ merge_after: 'C-1' }, { order: ['C-1'] })), answer);
  const gated = behind({ merge_after: 'G-1' }, { gate: ['G-1'] }, null, { triage: (k) => (k === 'D-1' ? { blockers: [{ key: 'G-1', category: 'new', assignee: 'Dana Ops' }] } : null) });
  t('AC4 one triage gated on a ticket in no batch waits on whoever has it, not on an admit', said(gated), [['G-1', 'finish G-1, in no batch', 'no', ['H-1']]]);
  const merged = { ...pr(3), merge_after: null, merged_at: '2026-12-19T08:00:00.000Z', pr_status: { pr: 3, state: 'MERGED' } };
  t('negative control: with that ticket merged, dropped or Done, the merge is desk\'s', [behind({ merge_order: 'C-1' }, {}, merged), behind({ merge_order: 'C-1' }, {}, null),
    behind({ merge_after: 'C-1' }, { order: ['C-1'] }, merged, { triage: () => ({ blockers: [{ key: 'C-1', category: 'done' }] }) })].map(said), Array(3).fill([['#7', 'merge #7', 'yes', ['H-1']]]));
  t('one finished with no PR holds a PR that merges after it until it is Done', said(behind({ merge_after: 'C-1' }, { order: ['C-1'] }, { state: 'done' })), [['C-1', 'mark C-1 Done in Jira', 'no', ['H-1']]]);
  const promoted = view([batch({ 'C-1': merged }, { name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z' } } }), batch({ 'D-1': { ...pr(7), merge_after: 'C-1' }, 'H-1': held('D-1') }, { q: { base: 'main' }, ...after({ 'D-1': { order: ['C-1'] } }) })]);
  t('one merged only into its epic\'s base holds it until the epic PR merges', promoted.roots.map((r) => r.label), ['epic #9']);
  // Triage called the blocker needed only to merge, and it is Done: the pass lifts it once its code is on this base.
  const doneRec = (key, extra = {}, call = { [key]: { needs: 'merge', why: 'its API' } }) => ({ triage: (k) => (k === 'D-1' ? { blockers: [{ key, category: 'done', resolution: 'Done', assignee: 'Dana Ops', ...extra }], blocker_needs: call } : null) });
  const across = (c1, q, rec = doneRec('C-1')) => view([batch({ 'C-1': c1, ...q.more }, { name: 'F-1', q: { feature: true, base: 'feat/F-1', ...q } }), batch({ 'D-1': { ...pr(7), merge_after: 'C-1' }, 'H-1': held('D-1') }, { q: { base: 'main' }, ...after({ 'D-1': { order: ['C-1'] } }), ...rec })]);
  const heldPr = (v) => [said(v), root(v, '#7') ?? null];
  t('AC4 one Done and merged into a feature base holds it until the promotion PR merges', heldPr(across(merged, { promotion: { pr: 9 } })), [[['#9', 'merge #9', 'yes', ['H-1']]], null]);
  t('and until that PR\'s own open child is through', heldPr(across(merged, { promotion: { pr: 9 }, more: { 'C-2': asks('Which name?') } })), [[['C-2', 'answer C-2', 'no', ['C-2', 'H-1']]], null]);
  t('with no promotion PR open, on desk landing it', heldPr(across(merged, {})), [[['C-1', 'land the code of C-1', 'yes', ['H-1']]], null]);
  t('negative control: once promoted, or where triage set no gate, the merge is desk\'s', [across(merged, { promotion: { pr: 9, merged: [{ pr: 9, merged_at: '2026-12-19T10:00:00.000Z' }] } }), across(merged, { promotion: { pr: 9 } }, doneRec('C-1', {}, {}))].map(said), Array(2).fill([['#7', 'merge #7', 'yes', ['H-1']]]));
  const gate = (c1, extra) => behind({ merge_after: 'C-1' }, { order: ['C-1'] }, c1, doneRec('C-1', extra));
  t('AC4 one moved to Done while its own PR is open holds it until that PR merges', heldPr(gate({ ...pr(3), merge_after: null })), [[['#3', 'merge #3', 'yes', ['H-1']]], null]);
  const wontDo = gate(merged, { resolution: 'Won\'t Do' });
  t('AC4 one closed without shipping holds it until the person removes the link, which settles the PR', [heldPr(wontDo), wontDo.path.map((s) => s.items)], [[[['C-1', 'remove the link to C-1, closed without landing its code', 'no', ['H-1']]], null], [['C-1', '#7']]]);
  t('negative control: one Done and merged into this base holds nothing', said(gate(merged)), [['#7', 'merge #7', 'yes', ['H-1']]]);
  t('AC4 one Done in no batch, its landing not known here, holds it on landing its code', heldPr(behind({ merge_after: 'G-1' }, { gate: ['G-1'] }, null, doneRec('G-1'))), [[['G-1', 'land the code of G-1, in no batch', 'no', ['H-1']]], null]);
  // Requeued since its first merge, its merge_after kept: the pass lifts it as any other, so the map says the same.
  const again = (category) => {
    const rec = { blockers: [{ key: 'S-1', category }] };
    const b = batch({ 'D-1': { ...pr(12), merged_at: '2026-12-19T08:00:00.000Z', pr_status: { ...pr(12).pr_status, at: '2026-12-20T08:00:00.000Z' } }, 'H-1': held('D-1') },
      { ...after({ 'D-1': { steps: ['S-1'] } }), triage: (k) => (k === 'D-1' ? rec : null) });
    const lifts = [...decideMergeHolds({ tickets: b.q.tickets, triage: { 'D-1': rec }, stepLabels: [], inputLabels: [], dry: false })].filter((a) => a.type === 'set').length;
    return [said(view(b)), lifts];
  };
  t('AC4 the new PR of a ticket requeued after a merge is desk\'s to merge only where the pass lifts its hold', [again('done'), again('new')], [[[['#12', 'merge #12', 'yes', ['H-1']]], 1], [[['S-1', 'take your step S-1', 'no', ['H-1']]], 0]]);
  // Two Done blockers of the person's, by their resolution, each holding a PR until its code lands.
  const pair = (...resolutions) => {
    const recs = Object.fromEntries(resolutions.map((resolution, i) => [`D-${i + 1}`, { blockers: [{ key: `G-${i + 1}`, category: 'done', resolution, assignee: 'Sam Person' }], blocker_needs: { [`G-${i + 1}`]: { needs: 'merge', why: 'its API' } } }]));
    return view(batch({ 'D-1': { ...pr(7), merge_after: 'G-1' }, 'D-2': { ...pr(8), merge_after: 'G-2' }, 'H-1': held('D-1'), 'H-2': held('D-2') },
      { ...after({ 'D-1': { gate: ['G-1'] }, 'D-2': { gate: ['G-2'] } }), triage: (k) => recs[k] ?? null }), { person: 'Sam Person' }).path.map((s) => [s.action, s.who, s.items, s.frees.startable]);
  };
  t('AC3 two links the person removes are one step, which settles both PRs', pair('Won\'t Do', 'Won\'t Do'), [['one round of links to remove: G-1, G-2', 'Sam Person', ['G-1', '#7', 'G-2', '#8'], ['H-1', 'H-2']]]);
  t('AC3 two tickets of the person\'s whose code is to land are one step', pair('Done', 'Done'), [['one round of code to land: G-1, G-2', 'Sam Person', ['G-1', 'G-2'], ['H-1', 'H-2']]]);
  t('negative control: one of each is two steps', pair('Won\'t Do', 'Done').map(([a]) => a).sort(), ['land the code of G-2', 'remove the link to G-1, closed without landing its code']);
  // An epic PR no ticket waits on directly, first reached through a merge-after wait.
  const viaAfter = view([batch({ 'C-1': merged, 'C-2': asks('Which name?') }, { name: 'E-1', q: { epic: 'E-1', base: 'epic/E-1', promotion: { pr: 9, at: '2026-12-18T09:00:00.000Z' } } }), batch({ 'D-1': { ...pr(7), merge_after: 'C-1' }, 'H-1': held('D-1') }, { q: { base: 'main' }, ...after({ 'D-1': { order: ['C-1'] } }) })]);
  t('AC4 an epic PR reached only through what merges after it waits on its open child too', [said(viaAfter), root(viaAfter, '#9') ?? null], [[['C-2', 'answer C-2', 'no', ['C-2', 'H-1']]], null]);
  const routed = behind({ merge_order: 'C-1', gap_step: { pr: 7, routed: { to: 'Dana Ops', role: 'designer', at: '2026-12-20T09:00:00.000Z', ask: 'which icon?' } } });
  t('a PR whose review gaps went to someone is theirs, beside what it merges after', routed.roots.map((r) => [r.key, r.who]).sort(), [['#7', 'Dana Ops'], ['C-1', 'Sam Person']]);
  // One action, by the words each kind of ask has.
  const record = (recs) => ({ triage: (k) => recs[k] ?? null });
  const triaged = (n) => ({ state: 'triaged', open_questions: n, added_at: '2026-12-20T10:00:00.000Z' }), call = 'Does the call connect in a phone session?';
  const lines = (v) => v.path.map((s) => [s.action, s.items]).sort((a, b) => a[0].localeCompare(b[0]));
  t('AC3 open triage questions that need the same action are one step, one answered already left out', lines(view(batch({ 'T-1': triaged(1), 'T-2': { ...triaged(1), answered_questions: ['Which colour?'] } }, record({ 'T-1': { unknowns: [call] }, 'T-2': { unknowns: ['Which colour?', { question: 'Is it loud enough on a real phone?' }] } })))), [['one phone session: T-1, T-2', ['T-1', 'T-2']]]);
  t('negative control: one with another question still open is a step of its own', lines(view(batch({ 'T-1': triaged(1), 'T-2': triaged(2) }, record({ 'T-1': { unknowns: [call] }, 'T-2': { unknowns: ['Which colour?', call] } })))).map(([a]) => a), ['answer T-1', 'answer T-2']);
  const label = asks('the person\'s step: labelled needs-sign-off (config §4 Person-step labels), so no worker can do it. Take the step, mark it Done in Jira, then drop it from the batch');
  const steps = (one, two) => view(batch({ 'S-1': label, 'D-1': pr(7), 'D-2': pr(8), 'H-1': held('D-1'), 'H-2': held('D-2') }, { ...after({ 'D-1': { steps: ['S-1'] }, 'D-2': { steps: ['S-2'] } }), ...record({ 'S-1': { summary: one }, 'D-2': { blockers: [{ key: 'S-2', category: 'new', summary: two }] } }) }));
  t('AC3 the person\'s steps that PRs merge after are one step by their summaries, one parked by its label among them', lines(steps('Phone check of the greeting', 'Confirm the menu on a real phone')), [['one phone session: S-1, S-2', ['S-1', '#7', 'S-2', '#8']]]);
  const reasons = (n) => Array.from({ length: n }, (_, i) => ({ key: `B-${i + 1}`, outcome: 'refused', why: 'no Acceptance criteria' }));
  t('a backlog step says in plain words what to settle, and on which tickets', [backlogStep(reasons(2)).split(': ')[1], backlogStep(reasons(5)).split(': ')[1]], ['B-1, B-2', 'B-1, B-2, B-3 and 2 more']);
  t('negative control: unlike steps stay two, and a label\'s words are no action', lines(steps('Set up the account', 'Send the letter')).map(([a]) => a), ['take your step S-1', 'take your step S-2']);
  const mine = view(batch({ 'H-1': held('X-1', { held_outside: 'X-1' }), 'H-2': held('X-2', { held_outside: 'X-2' }) }, record({ 'H-1': { blockers: [{ key: 'X-1', category: 'new', assignee: 'Sam Person', summary: 'Phone session with the clinic' }] }, 'H-2': { blockers: [{ key: 'X-2', category: 'new', assignee: 'Sam Person', summary: 'Test on a real phone' }] } })), { person: 'Sam Person' });
  t('AC3 tickets in no batch that are the person\'s are one step by their summaries', lines(mine), [['one phone session: X-1, X-2', ['X-1', 'X-2']]]);
  const at = '2026-12-20T13:00:00.000Z';
  const checks = (fixes) => lines(view(batch({ 'T-1': { state: 'triaged' } }, { health: { at, holding: Object.keys(fixes), since: {}, fixes } })));
  t('AC3 failing sign-in checks are one step', checks({ gh: 'gh auth login', claude: 'claude auth login; if the call is still refused once signed in, ask', codex: 'codex login', disk: 'free space on /' }), [['fix health disk: free space on /', ['health disk']], ['one sitting of sign-ins: health claude, health codex, health gh', ['health claude', 'health codex', 'health gh']]]);
  const net = (name) => `check this machine's connection to ${name}; it is not reaching it, which is not a sign-in`;
  t('AC3 checks that could not reach their hosts are one look at the connection, and no sign-in', checks({ gh: net('GitHub CLI'), codex: net('Codex'), claude: 'claude auth login' }).map(([, i]) => i), [['health claude'], ['health codex', 'health gh']]);
  // Holds only the person lifts, and handoffs no pass respawns.
  const stop = asks('held by orchestrator: let it start');
  const rel = view(batch({ 'R-1': stop, 'R-2': stop, 'N-1': { state: 'done' }, 'H-1': held('N-1') }));
  t('AC3 the tickets the person must let start are one step, one behind a ticket finished with no PR among them', rel.path.map((s) => [s.action.split(':')[0], [...s.items].sort(), [...s.frees.startable].sort()]), [['one round of releases', ['N-1', 'R-1', 'R-2'], ['H-1', 'R-1', 'R-2']]]);
  t('each of them says it is to be let start', root(rel, 'R-1')?.action, 'let R-1 start');
  const handed = { state: 'triaged', handoff: 'pending', handoff_stage: '4b', added_at: '2026-12-20T10:00:00.000Z' };
  const stalled = view(batch({ 'W-1': handed, 'W-2': handed, 'W-3': { ...handed, cycle_link: 'W-9' } }, { ctx: { ...NOBODY, printedDone: (k) => k !== 'W-3' } }));
  t('AC3 stalled handoffs to requeue are one step, and one asking which comes first is its own', stalled.path.map((s) => s.action), ['one round of requeues: W-1, W-2', 'say which comes first, W-3 or W-9']);
  const why = (r, x) => ({ code: 'behind', base: x.result.pr === 9 ? 'release' : 'main' });
  t('AC3 PRs needing the same thing are one step, and those on another base are not', view(batch({ 'D-1': pr(7), 'D-2': pr(8), 'D-3': pr(9), 'H-1': held('D-1'), 'H-2': held('D-2'), 'H-3': held('D-3') }), { prWhy: why }).path.map((s) => s.items).sort(), [['#7', '#8'], ['#9']]);
}
// A ticket parked until a named account reviews a PR: desk's to wait out for a day, then the person's to chase.
{
  const on = (since, state = 'parked') => ({ state, park: { question: 'Wait for the review', since, clears_when: { kind: 'pr-reviewed', pr: 7, login: 'agent-pullbot' } } });
  const of = (v) => [v.roots.map((r) => [r.key, r.action, r.who, r.desk_may_act, r.act, r.frees.startable]), v.unexplained];
  const early = '2026-12-19T14:00:00.000Z', late = '2026-12-19T13:59:00.000Z', key = 'agent-pullbot\'s review of #7';
  t('DS-2022 AC1 its root names the PR and the account, and desk waits for it', of(view(batch({ 'R-1': on(early), 'H-1': held('R-1') }))), [[[key, `wait for ${key}`, 'desk', 'yes', null, ['R-1', 'H-1']]], []]);
  t('DS-2022 AC2 once a day has passed, the person chases it, by its longest wait', of(view(batch({ 'R-1': on(early), 'R-2': on(late) }))), [[[key, `chase ${key}`, 'Sam Person', 'no', 'chase', ['R-1', 'R-2']]], []]);
  t('DS-2022 AC3 once the review is in and the ticket requeued, the root is gone', of(view(batch({ 'R-1': on(late, 'queued') })))[0].filter(([k]) => k === key), []);
}
// A put-off beside another wait: clearing the other alone frees nothing behind it.
{
  const off = (ticket, cause, inputs) => putOffEntry({ ticket, cause, subject: '', question: `${ticket} ${cause}`, inputs: { ticket, ...inputs }, by: 'Joni Park', at: '2026-12-19T10:00:00Z', days: 3650 });
  const pr = view(batch({ 'D-1': { state: 'done', result: { pr: 7 }, added_at: '2026-12-19T08:00:00.000Z', pr_status: { pr: 7, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [], head: 'aaa', at: '2026-12-20T08:00:00.000Z' } }, 'H-1': held('D-1') },
    { driver: { state: 'dead', since: '2026-12-20T09:00:00.000Z' }, register: [off('D-1', 'pr', { 'pr-head': 'aaa' })] }));
  t('a PR put off behind a dead merge driver is a root beside it, and the driver alone frees nothing', [root(pr, '#7')?.dead?.by, root(pr, '#7')?.who, root(pr, 'driver standing')?.frees.startable, root(pr, 'driver standing')?.holds_worker], ['Joni Park', 'Joni Park', [], false]);
  const health = { at: '2026-12-20T13:00:00.000Z', holding: ['disk'], since: { disk: '2026-12-20T12:00:00.000Z' }, fixes: {} };
  const v = view(batch({ 'U-1': { state: 'queued', added_at: '2026-12-19T08:00:00.000Z' } }, { health, ctx: { ...NOBODY, unadmitted: () => true },
    register: [off('U-1', 'unadmitted', { need: 'not admitted: its queue entry has stayed queued past a pass, and no pass starts a queued ticket' })] }));
  t('an unadmitted ticket put off under a health hold is a root beside the hold', [v.counts.putoff, root(v, 'U-1')?.dead?.why, root(v, 'health disk')?.frees.later], [1, 'put off', ['U-1']]);
}

// ---- the path's order, and rows no root holds
{
  // H-1 waits behind N-1 and also asks the person a triage question: a root of its own, after N-1's step.
  const v = view(batch({ 'N-1': { state: 'running' }, 'H-1': held('N-1', { open_questions: 2 }), 'H-2': held('H-1'), 'Z-1': held('Z-2'), 'Z-2': held('Z-1') }));
  const step = (key) => v.path.find((s) => s.items.includes(key));
  t('a step whose own root also waits comes after the step it waits for', step('H-1')?.after, [step('N-1')?.step]);
  t('tickets waiting on each other in a circle are listed as unexplained', v.unexplained.map((u) => [u.key, u.why]), [['Z-1', 'its waits go round in a circle'], ['Z-2', 'its waits go round in a circle']]);
  // Parked at triage on its lane, with a hold kept beside it: desk-q asks its question where the hold
  // itself needs the person (desk-q-model.mjs parkHold), and otherwise once the blocker is through.
  const lane = (blocker) => view(batch({ 'B-1': blocker, 'L-1': { state: 'parked', lane: 'C', held_by: 'B-1', park: { question: 'lane C — plan it first', since: '2026-12-20T10:00:00.000Z' } } })).roots.map((r) => [r.key, r.who]).sort();
  t('a ticket parked on its own question behind one finished with no PR is a root beside it', lane({ state: 'done' }), [['B-1', 'Sam Person'], ['L-1', 'an interactive session']]);
  t('negative control: behind one that waits on its own answer, or a running one, only the blocker is', [lane(asks('Which name?')), lane({ state: 'running' })], [[['B-1', 'Sam Person']], [['B-1', 'desk']]]);
  t('a repo with nothing blocked says so', view(batch({ 'N-1': { state: 'running' } })).headline, 'Nothing is blocked.');
}

t('AC3 every step of a person\'s in the views above has an action code', [uncoded, coded > 40], [[], true]);

// ---- AC5: the last view stands while its inputs do
{
  const dir = join(T, 'unblock');
  const at = (now) => unblockView({ now, dir }).at;
  const first = at(NOW), file = join(dir, 'view.json'), wrote = statSync(file).mtimeMs;
  t('AC5 with no input changed, the last view is reused and nothing is written', [at(NOW + 60_000) === first, statSync(file).mtimeMs === wrote], [true, true]);
  writeFileSync(queue, readFileSync(queue, 'utf8').replace('"ABC-52": { "key": "ABC-52"', '"ABC-52": { "key": "ABC-52", "notes": "x"'));
  t('AC5 a changed queue builds a new one', at(NOW + 120_000), new Date(NOW + 120_000).toISOString());
  const logs = join(process.env.HOME, '.desk-autopilot', 'acme__shop', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'ABC-52.log'), 'x\n');
  t('AC5 so does a worker\'s log, which says when it finished', at(NOW + 130_000), new Date(NOW + 130_000).toISOString());
  process.env.DESK_JIRA_NAME = 'Someone Else';
  t('AC5 so does another caller\'s name, by which an outside ticket is theirs', at(NOW + 120_000 + 20_000), new Date(NOW + 140_000).toISOString());
  delete process.env.DESK_JIRA_NAME;
  const last = NOW + 150_000;
  at(last);
  t('AC5 one just under the limit stands', at(last + REBUILD_MS - 1000), new Date(last).toISOString());
  t(`AC5 one ${REBUILD_MS / 60_000} minutes old is built again, as a wait can turn a row with no file changed`, at(last + REBUILD_MS), new Date(last + REBUILD_MS).toISOString());
  const pressed = last + REBUILD_MS + 1000, forced = (now, more) => unblockView({ now, dir, force: true, ...more }).at;
  t('DS-2091 AC3 a forced one is built though the last stands, and is kept', [at(pressed) === new Date(pressed).toISOString(), forced(pressed), at(pressed + 1000)], [false, new Date(pressed).toISOString(), new Date(pressed).toISOString()]);
  const lock = join(dir, 'build.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'pid'), `${process.ppid}\n`);
  let threw = null;
  try { forced(pressed + 2000, { waitMs: 0 }); } catch (e) { threw = e.message; }
  rmSync(lock, { recursive: true });
  t('DS-2091 AC5 a forced one never runs beside another process\'s build', [/is locked by pid/.test(threw), at(pressed + 3000)], [true, new Date(pressed).toISOString()]);
}

// ---- AC6: desk-q --json unblock <repo>
{
  const q = (...args) => spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', 'desk-q.mjs'), '--json', ...args], { encoding: 'utf8', env: process.env });
  const r = q('unblock', 'shop');
  let v = null;
  try { v = JSON.parse(r.stdout); } catch { console.log(r.stdout, r.stderr); }
  t('AC6 it prints that repo\'s view', [r.status, v?.view, v?.slug, v?.roots?.[0]?.label], [0, 'unblock', 'acme__shop', 'epic #901']);
  t('AC6 a §3 row of ask leaves the merge to the person', v?.roots?.[0]?.desk_may_act, 'no');
  t('AC6 its plain lines are the headline and a line per step', [v?.lines?.[0] === v?.headline, v?.lines?.length], [true, 1 + (v?.path?.length ?? 0)]);
  t('AC6 the view is kept for the next reader', existsSync(join(process.env.HOME, '.desk-autopilot', 'unblock', 'view.json')), true);
  const none = q('unblock');
  t('AC6 with no repo it says how to ask', [none.status !== 0, /unblock <repo>/.test(none.stdout + none.stderr)], [true, true]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
