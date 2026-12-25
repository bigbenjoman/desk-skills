// suite: unblock pass, review and fix tries (DS-1813: a fresh review, a stale base merged in, the stop after two, the day's cap)
// layer: L2
// budget: 60 DS-1813 (each case runs the real step over a fixture queue and a real git repo; 41 CPU s on one CI run, 2026-12-25)
// covers: desk/bin/unblock-tries.mjs desk/bin/needs-you-unblock.mjs desk/bin/unblock-pass.mjs desk/bin/unblock-ledger.mjs
// The step runs over a fixture queue and a real git repo under a throwaway HOME, DESK_HOME and config root.
// Nothing touches your real ~/.claude or state, and no worker is started.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), BIN = join(HERE, '..', 'desk', 'bin');
const T = scratch('unblock-tries-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
for (const k of ['DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH', 'DESK_STATE', 'DESK_SLUG']) delete process.env[k];
const { dailyTries, tierTwo } = await import('../desk/bin/unblock-tries.mjs');
const { cappedToday } = await import('../desk/bin/unblock-ledger.mjs');
const { buildView, cappedWords, unblockLines } = await import('../desk/bin/unblock-view.mjs');
const { loadBatches } = await import('../desk/bin/wait-graph.mjs');
const { unblockLine } = await import('../desk/bin/desk-q-pages.mjs');
const { fixBrief, outOfReviewTries, reviewOnlyRefusal } = await import('../desk/bin/fix-tries.mjs');
const { readyToStart, verdictPosted } = await import('../desk/bin/pass/shared.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const SLUG = 'acme__loom', now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString();
const queueDir = join(process.env.DESK_HOME, 'repos', SLUG), state = join(process.env.HOME, '.desk-autopilot', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
const main = join(T, 'loom'), origin = join(T, 'origin.git'), file = join(state, 'unblock-ledger.jsonl'), queueFile = join(queueDir, 'queue.json');
for (const d of [queueDir, state, conf]) mkdirSync(d, { recursive: true });

// ---- a base, and a PR branch behind it -----------------------------------------------------------
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
spawnSync('git', ['clone', '-q', origin, main], { stdio: 'ignore' });
const commit = (name) => { writeFileSync(join(main, name), name); sh(main, 'add', name); sh(main, 'commit', '-q', '-m', name); return sh(main, 'rev-parse', 'HEAD'); };
sh(main, 'checkout', '-q', '-B', 'main');
commit('one');
sh(main, 'push', '-q', 'origin', 'main');
sh(main, 'checkout', '-q', '-b', 'pr');
const HEAD = commit('work');
sh(main, 'push', '-q', 'origin', 'pr');
const moveBase = (name) => { sh(main, 'checkout', '-q', 'main'); const sha = commit(name); sh(main, 'push', '-q', 'origin', 'main'); return sha; };

// ---- the fixture's queue, config and commands ----------------------------------------------------
const row = (mode, tries) => writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/loom\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${main}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Your setting |\n|---|---|\n| Unblock pass | \`${mode}\` |\n${tries == null ? '' : `| Unblock pass: tries a day | \`${tries}\` |\n`}`);
const read = () => JSON.parse(readFileSync(queueFile, 'utf8'));
const edit = (fn) => { const q = read(); fn(q); writeFileSync(queueFile, JSON.stringify(q)); };
// A ticket keeps the fix tries the queue already records for it, unless its row gives its own.
const queue = (tickets, more = {}) => {
  const was = existsSync(queueFile) ? read().tickets : {};
  writeFileSync(queueFile, JSON.stringify({ version: 1, batch: 'b1', tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, lane: 'A', added_at: ago(9), ...(was[k]?.fix_tries ? { fix_tries: was[k].fix_tries } : {}), ...v }])), ...more }));
};
const run = (cmd, ...args) => {
  const r = spawnSync(process.execPath, [join(BIN, cmd), ...args], { cwd: main, encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/loom' } });
  try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
};
const step = (...args) => run('unblock-pass.mjs', 'step', ...args);
const ledger = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const did = () => ledger().filter((e) => e.result && e.kind !== 'driver').map((e) => `${e.result} ${e.root.replace(`${SLUG}#`, '')}`);
// What the step would send for the queue as it is, looked up in this process.
const due = () => {
  const { batches } = loadBatches({ slugs: [SLUG] });
  return tierTwo({ slug: SLUG, view: buildView(batches, { slugs: [SLUG] }).repos[0], past: ledger(), cap: 4, batches, repo: main }).todo.map((a) => a.entries[0].key);
};
const reset = () => {
  for (const f of [file, join(process.env.HOME, '.desk-autopilot', 'unblock', 'view.json')]) rmSync(f, { force: true });
  edit((q) => { for (const x of Object.values(q.tickets)) delete x.fix_tries; });
};

const heldOn = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by} — starts once their PRs merge`, since: ago(5) } });
const behind = (by, n, from = 1) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`H-${from + i}`, heldOn(by)]));
const pr = (n, { head = HEAD, checks = [{ name: 'tests', status: 'completed', conclusion: 'success' }], ...more } = {}) => ({
  state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', mergeState: 'CLEAN', head, base: 'main', checks, at: ago(1) }, ...more });
const red = [{ name: 'tests', status: 'completed', conclusion: 'failure' }];
const REVIEWS = Array.from({ length: 4 }, (_, i) => ({ try: i + 1, kind: 'review', head: `${i}`.repeat(40), findings: [{ sev: 'P1', text: `a.mjs:${i} wrong` }], at: ago(8 - i), finished: ago(7.5 - i) }));
const spentAt = (head = HEAD, more = '') => ({ fix_tries: REVIEWS, verdict_heads: [{ pr: 7, head }], stuck: { pr: 7, head, act: 'settle', at: ago(1), why: `review not clean after 4 fix tries (4 review), the most review fix tries a PR may make: 1 P1 — P1: a.mjs:3 wrong${more}` } });

// ---- AC1: one fresh review of a PR out of review tries that holds three ---------------------------
row('on', 4);
queue({ 'D-1': pr(7, spentAt()), ...behind('D-1', 3) });
const first = step();
const sent = read().tickets['D-1'];
t('AC1 a PR out of review tries holding 3 tickets gets a fresh review at its head', [sent.fix?.kind, sent.fix?.fresh, sent.fix?.head === HEAD, sent.fix?.pr], ['rereview', true, true, 7]);
t('AC1 the ledger has it, with what the PR frees', ledger().filter((e) => e.result === 'sent').map((e) => [e.root, e.frees.startable]), [[`pr:${SLUG}#7`, ['H-1', 'H-2', 'H-3']]]);
t('AC1 and the step says so', first.lines?.some((l) => l.startsWith('sent: review PR #7 (D-1) afresh at its head')), true);
t('AC5 the try is queued for the next pass, which starts it in a slot as it does any triaged ticket', [sent.state, sent.pid, sent.session_id, readyToStart(sent)], ['triaged', null, null, true]);
t('AC1 it is recorded as a try made', sent.fix_tries.at(-1).kind, 'rereview');
step();
t('AC1 a second tick sends no other while it waits', did(), ['sent pr:7']);
edit((q) => { const { fix, fix_tries } = q.tickets['D-1']; Object.assign(q.tickets['D-1'], pr(7, spentAt()), { fix_tries, fix: { ...fix, finished: ago(0) } }); });
t('AC1 nor once it has run and the head is where it was', due(), []);

reset();
const reviewDue = (fields, held = 3) => { queue({ 'D-1': pr(7, fields), ...behind('D-1', held) }); return due(); };
t('AC1 one holding 3 is due one, one holding 2 is not', [reviewDue(spentAt()), reviewDue(spentAt(), 2)], [['D-1'], []]);
t('AC1 so is one with a gap only the person settles beside a finding, and an adopted one', [reviewDue(spentAt(HEAD, "; PERSON'S CALL: which colour")), reviewDue({ ...spentAt(), adopted: true, adopted_ticket: true })], [['D-1'], ['D-1']]);
t('AC1 but not one stuck on the person\'s gaps alone', reviewDue({ ...spentAt(), stuck: { ...spentAt().stuck, why: "review gaps only you can settle: PERSON'S CALL: which colour" } }), []);
t('AC1 nor one with review tries left', reviewDue({ fix_tries: REVIEWS.slice(0, 1) }), []);
t('AC1 nor one the person put back to draft', reviewDue({ ...spentAt(), undraft: { call: 'held', pr: 7 } }), []);
t('AC1 none is out of tries at another head', outOfReviewTries(spentAt('b'.repeat(40)), HEAD), false);

// The guards that keep a second review off a reviewed head let this one through, and only this one.
const fresh = { kind: 'rereview', pr: 7, head: HEAD, fresh: true }, plain = { kind: 'rereview', pr: 7, head: HEAD };
t('AC1 the queue refuses another review of a reviewed head, but not the fresh one', [fresh, plain].map((fix) => reviewOnlyRefusal({ ...spentAt(), fix }) == null), [true, false]);
t('AC1 nor on an adopted PR that had its one review-only try there', [fresh, plain].map((fix) => reviewOnlyRefusal({ adopted: { at: ago(9) }, fix_tries: [{ kind: 'rereview', head: HEAD, at: ago(3), finished: ago(2) }], fix }) == null), [true, false]);
const seen = { headRefOid: HEAD, reviews: [{ author: { login: 'me' }, authorAssociation: 'OWNER', submittedAt: ago(2), body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${HEAD} p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=3 -->` }] };
t('AC1 and a verdict already there ends another before it starts, but not the fresh one', [fresh, plain].map((f) => verdictPosted({ key: 'D-1' }, f, seen, 'me')), [false, true]);
t('AC1 its brief asks for a new run over the whole change', /once more, whatever verdict stands there: make it a new run over the whole change, as round 1/.test(fixBrief(sent)), true);

// An epic PR out of review tries is granted one on its record, for the pass to start in the base worktree.
reset();
const epicQueue = (stuck, more = {}) => queue({ 'C-1': { state: 'done', result: { pr: 5 }, merged_at: ago(9), pr_status: { pr: 5, state: 'MERGED' } }, ...behind('E-1', 3) },
  { epic: 'E-1', base: 'feat/E-1', promotion: { pr: 9, at: ago(9), review_stuck: stuck, ...more }, base_fix: { tries: [1, 2].map((n) => ({ kind: 'review', try: n, pr: 9, head: `${n}`.repeat(40) })), running: null } });
const epicStuck = { pr: 9, head: HEAD, why: 'no clean review after 2 review tries', tried: 2, since: ago(3) };
epicQueue(epicStuck);
step();
const { epicTryDue, epicFreshCall } = await import('../desk/bin/base-fix.mjs');
const { epicReviewItems } = await import('../desk/bin/needs-you-promotion.mjs');
const granted = read(), draft = { pr: 9, head: HEAD, state: 'OPEN', isDraft: true };
t('AC1 an epic PR out of review tries holding 3 is granted one on its record', [did(), typeof granted.promotion.review_stuck.fresh?.at], [['sent pr:9'], 'string']);
t('AC5 which the pass counts as a try due, so it claims a worker slot for it', [epicTryDue(granted.base_fix, draft, epicStuck), epicTryDue(granted.base_fix, draft, granted.promotion.review_stuck)], [false, true]);
t('AC1 the item in Needs you goes while it is under way', epicReviewItems({ q: granted, stateDir: state }).length, 0);
const ran = { tries: [...granted.base_fix.tries, { kind: 'review', try: 3, pr: 9, head: HEAD, fresh: granted.promotion.review_stuck.fresh.at }] };
t('AC1 one grant is one try', epicFreshCall(ran, draft, granted.promotion.review_stuck), null);
const moved = { tries: ran.tries.map((x) => (x.fresh ? { ...x, usage_moved: true } : x)) };
t('AC1 but a try that spent none leaves the grant for the next', epicFreshCall(moved, draft, granted.promotion.review_stuck)?.fix.try, 3);
// The record cleared of its grant, the ledger's line counts only where the try it granted was made.
const regrant = (base_fix) => { edit((q) => { q.promotion.review_stuck = epicStuck; q.base_fix = { ...base_fix, running: null }; }); return due(); };
t('AC1 a grant whose try was made is not granted again at that head, one whose try never was is', [regrant(ran), regrant(granted.base_fix)], [[], ['#9']]);

// ---- AC2: the base merged into a red PR behind it, once per base commit ----------------------------
reset();
const redPr = (more = {}) => queue({ 'D-1': pr(7, { checks: red, ...more }) });
redPr();
t('AC2 a red PR that has every commit of its base gets none', due(), []);
const tip = moveBase('two');
redPr();
const merges = step();
const sync = read().tickets['D-1'];
t('AC2 a red PR behind its base gets a try that merges it, whatever waits on it', [did(), sync.fix?.kind, sync.fix?.base, sync.fix?.red, sync.state], [['sent pr:7'], 'sync', 'main', true, 'triaged']);
t('AC2 and the step names the commit', merges.lines?.some((l) => l.includes(`merge main at ${tip.slice(0, 9)} into PR #7 (D-1)`)), true);
t('AC2 its brief tells the worker to merge, never to rebase', /merge origin\/main into your branch \(git merge, never a rebase or a force push\)/.test(fixBrief(sync)), true);
redPr();
t('AC2 the same base commit is merged in once', due(), []);
const lastTry = ledger().at(-1).try_at, tried = read().tickets['D-1'].fix_tries;
redPr({ fix_tries: tried.map((x) => ({ ...x, withdrawn: ago(0) })) });
t('AC2 nor is one the person withdrew sent again', due(), []);
redPr({ fix_tries: [], fix: { kind: 'sync', pr: 7, at: lastTry, finished: ago(0), no_worker: true } });
t('AC2 but one dropped before a worker ran it is due again', due(), ['D-1']);
redPr({ fix_tries: [], fix: { kind: 'checks', pr: 7, at: ago(0), finished: ago(0) } });
t('AC2 also once another try has taken its place on the ticket', due(), ['D-1']);
moveBase('three');
redPr({ fix_tries: tried });
step();
t('AC2 the next base commit is another, though the head has not moved', did(), ['sent pr:7', 'sent pr:7']);

reset();
const syncDue = (fields = {}) => { redPr({ fix_tries: [], ...fields }); return due(); };
const synced = (ms) => ({ fix_tries: [{ kind: 'sync', head: HEAD, extra: true, red: true, at: new Date(Date.now() + ms).toISOString() }] });
t('AC2 a base commit made since the pass\'s own sync try is due, one that try had already is not', [syncDue(synced(-3600_000)), syncDue(synced(60_000))], [['D-1'], []]);
t('AC2 nor is a base that is red itself', syncDue({ base_red: { head: HEAD, checks: ['tests'] } }), []);
{
  redPr({ fix_tries: [] });
  const { batches } = loadBatches({ slugs: [SLUG] }), sends = (operator) => tierTwo({ slug: SLUG, view: null, past: [], cap: 4, batches, repo: main, rows: { state: [], operator } }).todo.length;
  t('AC2 nor for a check no worker can clear', [sends([]), sends([{ name: 'tests', command: 'ask Sam' }])], [1, 0]);
}
t('AC2 nor while its checks still run', syncDue({ checks: [...red, { name: 'lint', status: 'in_progress' }] }), []);
t('AC2 nor for a check that reads the review and not the code', syncDue({ checks: [{ name: 'desk-review verdict', status: 'completed', conclusion: 'failure' }] }), []);

// ---- AC3: two tries that change nothing, then Needs you -------------------------------------------
reset();
const again = (name, held = 3, more = {}) => { moveBase(name); queue({ 'D-1': pr(7, { checks: red, ...more }), ...behind('D-1', held) }); return step(); };
again('four'); again('five');
t('AC3 two tries are sent on a PR that frees the same tickets', did(), ['sent pr:7', 'sent pr:7']);
const stopped = again('six');
const rec = read().tickets['D-1'];
t('AC3 then desk stops: no third try, and a record of what it tried', [did(), rec.fix ?? null, rec.unblock_stop?.tried.length, rec.state], [['sent pr:7', 'sent pr:7', 'stopped pr:7'], null, 2, 'done']);
t('AC3 the step says it stopped, and what was tried', stopped.lines?.some((l) => l.startsWith('stopped, now in Needs you: try PR #7 (D-1) again (2 tries changed nothing it frees: a worker sent to merge main at ')), true);
const listed = () => { const r = spawnSync(process.execPath, [join(BIN, 'needs-you.mjs'), 'list', 'loom', '--json'], { cwd: main, encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/loom' } }); try { return JSON.parse(r.stdout).items.filter((i) => (i.ticket ?? i.key).includes('D-1')); } catch { return `${r.stdout}${r.stderr}`; } };
const said = listed();
const words = (i) => `${i.question} ${i.note ?? ''}`;
t('AC3 Needs you lists the PR once, saying what desk tried', [said.length, /Desk has stopped trying this PR itself: 2 tries changed nothing it frees \(a worker sent to merge main at [0-9a-f]{9} into it, .* UTC; a worker sent to merge main at/.test(words(said[0] ?? {}))], [1, true]);
step();
t('AC3 a later tick says and writes nothing more', did().length, 3);
{
  const q = read();
  q.tickets['D-1'].stuck = { pr: 7, head: HEAD, act: 'checks', why: 'still red after 2 fix tries: tests', at: ago(0) };
  writeFileSync(queueFile, JSON.stringify(q));
  const one = listed();
  t('AC3 where Needs you already has a row for the PR, that row says it, and there is no second', [one.length, one[0]?.kind, /Desk has stopped trying/.test(words(one[0] ?? {}))], [1, 'pr', true]);
  // Red for hours with no try under way, a top-priority ticket's PR has a stuck-pr item too (pass/stuck-prs.mjs).
  q.tickets['D-1'].stuck = null;
  q.tickets['D-1'].pr_status.red_since = ago(5);
  mkdirSync(join(state, 'triage'), { recursive: true });
  writeFileSync(join(state, 'triage', 'D-1.json'), JSON.stringify({ priority: 'Highest' }));
  writeFileSync(queueFile, JSON.stringify(q));
  const two = listed();
  t('AC3 its stuck-pr item says it too, with no item of the stop\'s own beside it', two.map((i) => [i.kind, /Desk has stopped trying/.test(words(i))]).sort(), [['pr', true], ['stuck-pr', true]]);
  delete q.tickets['H-3'];
  delete q.tickets['D-1'].pr_status.red_since;
  writeFileSync(queueFile, JSON.stringify(q));
  step();
  t('AC3 once it frees something else desk tries again, and the record goes', [read().tickets['D-1'].unblock_stop ?? null, did().at(-1)], [null, 'sent pr:7']);
}

reset();
again('drop one');
again('drop two', 3, { fix_tries: [] });
again('drop three');
t('AC3 a try dropped before a worker ran it is not one of the two, though another has taken its place', did(), ['sent pr:7', 'sent pr:7', 'sent pr:7']);
again('drop four');
t('AC3 and after two a worker ran desk stops', [did().at(-1), read().tickets['D-1'].unblock_stop?.tried.length], ['stopped pr:7', 2]);
{
  const checksNow = (checks) => { edit((q) => { q.tickets['D-1'].pr_status.checks = checks; }); return step(); };
  checksNow([{ name: 'tests', status: 'in_progress' }]);
  t('AC3 while its checks run the stop stands', [did().length, !!read().tickets['D-1'].unblock_stop], [4, true]);
  const eased = checksNow([{ name: 'tests', status: 'completed', conclusion: 'success' }]);
  t('AC3 once it is stuck no longer the record goes, and the step says so', [did().at(-1), read().tickets['D-1'].unblock_stop ?? null, eased.lines?.some((l) => l.startsWith('stuck no longer: count any later try on PR #7 (D-1) afresh'))], ['eased pr:7', null, true]);
  step();
  t('AC3 once', did().length, 5);
  again('red again');
  t('AC3 and red again, freeing the same tickets, it gets its tries afresh', did().at(-1), 'sent pr:7');
}

// ---- AC4: the day's cap --------------------------------------------------------------------------
reset();
row('on', 1);
queue({ 'D-1': pr(7, { checks: red }), 'D-2': pr(8, { checks: red }), ...behind('D-2', 3) });
moveBase('seven');
step();
t('AC4 with one try a day, the PR holding the most gets it', did(), ['sent pr:8']);
const full = step(), capAt = ledger().at(-1);
t('AC4 the cap reached, nothing is spawned for the other', [did(), read().tickets['D-1'].fix ?? null], [['sent pr:8', `capped cap:${SLUG}`], null]);
t('AC4 the step says so once', [full.lines?.some((l) => l.startsWith("capped: send no more review or fix tries today (the day's 1 (config")), step().lines.some((l) => l.startsWith('capped'))], [true, false]);
const view = run('desk-q.mjs', '--json', 'unblock', SLUG);
t('AC4 desk-q says so', view.lines?.[1], "Unblock pass: the day's 1 review and fix tries are used, so desk sends no more until 00:00 UTC.");
run('unblock-refresh.mjs');
const text = (l) => (l?.segs ?? []).map((s) => s[0]).join('');
const line = unblockLine([SLUG], Date.now(), null, {});
t('AC4 and so does the Unblock line on its screens', /the day's review and fix tries are used up/.test(text(line) || JSON.stringify(line)), true);
const tomorrow = Date.now() + 24 * 3600000;
t('AC4 not the next day', [cappedToday(ledger(), tomorrow), cappedWords(view.capped, tomorrow), unblockLines(view, tomorrow).some((l) => l.startsWith('Unblock pass:'))], [null, null, false]);
t('AC4 nor once a higher cap has let another go', cappedToday([capAt, { result: 'sent', at: capAt.at }], now), null);
{
  const past = [{ result: 'sent', root: 'x', at: new Date(now - 48 * 3600000).toISOString() }];
  const at = { slug: SLUG, view: null, now, batches: [{ repo: SLUG, batch: null, stateDir: state, queue: queueFile, q: { tickets: { 'D-1': { key: 'D-1', ...pr(7, { checks: red }) } } } }], rows: { state: [] }, repo: main, lagOf: () => ({ result: 'behind', commits: 1, tip: 'f'.repeat(40), tip_at: now }) };
  // A commit's time is a whole second, so one made just after a try can read as made before it.
  const mine = structuredClone(at.batches), tryAt = new Date(now + 400).toISOString();
  mine[0].q.tickets['D-1'].fix_tries = [{ kind: 'sync', head: HEAD, extra: true, red: true, at: tryAt }];
  const next = (sent) => tierTwo({ ...at, batches: mine, past: sent, cap: 4 }).todo.length;
  t('AC2 a base commit made in the second of the step\'s own try is another, where the pass\'s own try has it', [next([{ result: 'sent', root: `pr:${SLUG}#7`, inputs: 'the commit before', at: tryAt, try_at: tryAt }]), next([])], [1, 0]);
  t('AC4 the tries of an earlier day do not count',tierTwo({ ...at, past, cap: 1 }).todo.length, 1);
  t('AC4 the cap reached is said with no other try due too', tierTwo({ ...at, batches: [], past: [{ result: 'sent', root: 'x', at: new Date(now).toISOString() }], cap: 1 }).capped?.result, 'capped');
  t('AC4 at 0 nothing is looked for, and no cap is said', (({ todo, stops, capped }) => [todo, stops, capped])(tierTwo({ ...at, past, cap: 0 })), [[], [], null]);
}
t('AC4 the row is a whole number, and none is 0', ['4', ' 2 ', null, '', 'lots', '-1', '1.5'].map(dailyTries), [4, 2, 0, 0, 0, 0, 0]);
reset();
row('on');
step();
t('AC4 with the row unset no try is sent', did(), []);

// ---- at report, and beside the other repairs -------------------------------------------------------
row('report', 4);
const report = step();
t('at report each try is only said', [report.lines?.some((l) => l.startsWith('would do: merge main at ')), did(), read().tickets['D-1'].fix ?? null], [true, [], null]);
row('on', 9);
reset();
queue(Object.fromEntries([1, 2, 3, 4].map((n) => [`D-${n}`, pr(n, { checks: red })])));
const three = step('--tick=t1');
t('a tick sends at most 3, the repairs it makes counted in', [did().length, three.lines?.includes('1 more repair(s) wait for the next tick')], [3, true]);
step('--tick=t1');
t('and none more in the same tick', did().length, 3);
writeFileSync(join(state, 'orchestrator.lock'), JSON.stringify({ pid: process.pid, since: new Date().toISOString() }));
const waits = step('--tick=t2');
t('while a pass holds the batch, its try waits', [did().length, waits.lines?.includes('1 more repair(s) wait for the next tick')], [3, true]);

rmSync(join(state, 'orchestrator.lock'));

// ---- a last session that may still write to the branch ---------------------------------------------
reset();
queue({ 'D-1': pr(7, { checks: red, fix_tries: [] }) });
mkdirSync(join(state, 'workers'), { recursive: true });
const left = spawn('sh', ['-c', 'sleep 300 & echo; exit 0'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
await new Promise((done) => { left.once('exit', done); });
writeFileSync(join(state, 'workers', 'D-1.pid'), `${left.pid} 11111111-2222-4333-8444-555555555555`);
try {
  const held = step();
  t('a try waits while a process of the ticket\'s last session is left, and is not recorded as failed', [did(), read().tickets['D-1'].fix ?? null, held.lines?.includes('1 more repair(s) wait for the next tick')], [[], null, true]);
} finally { process.kill(-left.pid, 'SIGKILL'); }
left.stdout.destroy();
step();
t('and is sent once it has gone', did(), ['sent pr:7']);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
