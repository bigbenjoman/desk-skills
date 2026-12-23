// suite: unblock map (the roots that hold a repo's blocked tickets, ranked, with the path that clears them)
// layer: L1
// covers: desk/bin/unblock-view.mjs desk/bin/desk-q-json.mjs
// buildView over in-memory batches, and unblockView and desk-q over fixture queues under a throwaway HOME,
// DESK_HOME and config root. Nothing touches your real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-view-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { REBUILD_MS, actionOf, buildView, mergeSay, unblockView } = await import('../desk/bin/unblock-view.mjs');
const { loadBatches } = await import('../desk/bin/wait-graph.mjs');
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
const view = (batches, opts = {}) => buildView([].concat(batches), { now: NOW, mergeOf: () => 'yes', ...opts }).repos[0];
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
  t('an action is read from the question\'s own words', [actionOf('Approve the grant on production'), actionOf('The production copy reads well; which word?'), actionOf('Which colour?'), actionOf(null)], ['one round of production OKs', null, null, null]);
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
  const conf = (slug, answer) => { mkdirSync(join(T, 'config', 'repos', slug), { recursive: true }); writeFileSync(join(T, 'config', 'repos', slug, 'config.md'), `## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`standing-merge\` | \`${answer}\` |\n`); };
  conf('acme__yes', 'yes'); conf('acme__tap', 'tap'); conf('acme__no', 'no');
  const of = (repo, approved) => mergeSay({ repo, q: { approved } }, 7);
  t('desk may merge by the config, by a tap naming the PR, after a yes, or not', [of('acme__yes'), of('acme__tap', { merge: { heads: { 7: 'abc' } } }), of('acme__tap', { merge: { heads: { 8: 'abc' } } }), of('acme__no')], ['yes', 'yes', 'ask', 'no']);
}

// ---- the path's order, and rows no root holds
{
  // H-1 waits behind N-1 and also asks the person a triage question: a root of its own, after N-1's step.
  const v = view(batch({ 'N-1': { state: 'running' }, 'H-1': held('N-1', { open_questions: 2 }), 'H-2': held('H-1'), 'Z-1': held('Z-2'), 'Z-2': held('Z-1') }));
  const step = (key) => v.path.find((s) => s.items.includes(key));
  t('a step whose own root also waits comes after the step it waits for', step('H-1')?.after, [step('N-1')?.step]);
  t('tickets waiting on each other in a circle are listed as unexplained', v.unexplained.map((u) => [u.key, u.why]), [['Z-1', 'its waits go round in a circle'], ['Z-2', 'its waits go round in a circle']]);
  // Parked at triage on its lane, with a hold kept beside it: desk-q asks its question once its blocker
  // moves by itself no longer.
  const lane = (blocker) => view(batch({ 'B-1': blocker, 'L-1': { state: 'parked', lane: 'C', held_by: 'B-1', park: { question: 'lane C — plan it first', since: '2026-12-20T10:00:00.000Z' } } })).roots.map((r) => [r.key, r.who]).sort();
  t('a ticket parked on its own question behind one that needs the person is a root beside it', lane(asks('Which name?')), [['B-1', 'Sam Person'], ['L-1', 'an interactive session']]);
  t('negative control: behind a running one, only the running one is', lane({ state: 'running' }), [['B-1', 'desk']]);
  t('a repo with nothing blocked says so', view(batch({ 'N-1': { state: 'running' } })).headline, 'Nothing is blocked.');
}

// ---- AC5: the last view stands while its inputs do
{
  const dir = join(T, 'unblock');
  const at = (now) => unblockView({ now, dir }).at;
  const first = at(NOW), file = join(dir, 'view.json'), wrote = statSync(file).mtimeMs;
  t('AC5 with no input changed, the last view is reused and nothing is written', [at(NOW + 60_000) === first, statSync(file).mtimeMs === wrote], [true, true]);
  writeFileSync(queue, readFileSync(queue, 'utf8').replace('"ABC-52": { "key": "ABC-52"', '"ABC-52": { "key": "ABC-52", "notes": "x"'));
  t('AC5 a changed queue builds a new one', at(NOW + 120_000), new Date(NOW + 120_000).toISOString());
  t(`AC5 one ${REBUILD_MS / 60_000} minutes old is built again, as a wait can turn a row with no file changed`, at(NOW + 120_000 + REBUILD_MS), new Date(NOW + 120_000 + REBUILD_MS).toISOString());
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
