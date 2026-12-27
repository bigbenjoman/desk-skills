// suite: design refs (a design ref deleted 14 days after every ticket using it finishes)
// layer: L2
// design-refs.mjs: judgeDesignRefs against queue records and a recorded Jira search, for each case of
// DS-1294 (finished past the window, an unpromoted epic child, a requeue, a revert, an open ticket
// linking the artifact, a failed link search, a ref no queue owns), then sweep against a scratch clone
// and bare origin: the ref deleted on origin and here, with its unpacked copy, and logged; left at
// branch-delete short of what the caller needs. Then desk-cleanup's command line at yes, ask and no.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeDesignRefs, linkJql, queueFinish, jiraFinish, sweep, sweepDue, passSweep } from '../desk/bin/design-refs.mjs';
import { FILE, recordShadows } from '../desk/bin/design-refs-log.mjs';
import { keySearch } from '../desk/bin/jira-search.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-12-09T12:00:00Z');
const OLD = '2026-11-01T10:00:00Z';     // 38 days before NOW
const RECENT = '2026-12-01T10:00:00Z';  // 8 days before NOW
const URL = 'https://claude.ai/design/p/0f3c9a2e-design';

// A done ticket whose PR merged into `base` at `at`.
const merged = (key, pr, at, base = 'main') => ({ key, state: 'done', result: { pr }, merged_at: at, pr_status: { pr, state: 'MERGED', base, merged_at: at } });
const rowsOf = (...qs) => {
  const m = new Map();
  for (const q of qs) for (const [k, tk] of Object.entries(q.tickets)) m.set(k, [...(m.get(k) ?? []), { q, t: tk, batch: q.epic ?? 'the standing batch' }]);
  return m;
};
const ref = (name, tickets, url = URL) => ({ name, ref: `refs/desk/designs/${name}`, sha: 'a'.repeat(40), url, tickets });

// A recorded `desk-jira search … --fields=resolutiondate,statuscategorychangedate --json` (DS-1288 and
// DS-1293 on 2026-12-09, keys and dates renamed, every other field cut).
const RECORDED = {
  issues: [
    { key: 'DS-20', fields: { statuscategorychangedate: OLD.replace('Z', '+0000'), resolutiondate: '2026-11-01T10:00:00.020+0000', status: { name: 'Done', statusCategory: { key: 'done', name: 'Done' } } } },
    { key: 'DS-21', fields: { statuscategorychangedate: '2026-12-02T12:54:17.813+0000', resolutiondate: null, status: { name: 'In Progress', statusCategory: { key: 'indeterminate', name: 'In Progress' } } } },
  ],
  isLast: true,
};
const recordedSearch = (jql) => ({ ok: true, issues: RECORDED.issues.filter((i) => jql.includes(i.key)) });
const jira = (linking = () => ({ ok: true, issues: [] })) => {
  const asked = [];
  return { asked, lookup: (keys) => keySearch(keys, (jql) => { asked.push(jql); return recordedSearch(jql); }), linking: (u) => { asked.push(u); return linking(u); } };
};
const none = { prs: new Map() };
const one = (args) => judgeDesignRefs({ now: NOW, reverted: none, ...args })[0];

// AC1: listed tickets merged to the default branch over 14 days ago, and no open ticket links it.
const std = { tickets: { 'DS-10': merged('DS-10', 10, OLD), 'DS-11': merged('DS-11', 11, '2026-11-10T10:00:00Z') } };
const j1 = jira();
let v = one({ refs: [ref('admin', ['DS-10', 'DS-11'])], rows: rowsOf(std), jira: j1 });
t('AC1 every ticket finished past the window and no link: delete', v.action, 'delete');
t('AC1 the reason names each ticket and when it finished', v.why, `every ticket finished over 14 days ago (DS-10 2026-11-01, DS-11 2026-11-10), and no open ticket links ${URL}`);
t('AC1 the link search ran for the artifact', j1.asked.includes(URL), true);
v = one({ refs: [{ ...ref('admin', ['DS-10', 'DS-11']), unrecorded: true }], rows: rowsOf(std), jira: jira() });
t('a ref holding a copy migrated with no source.json is kept, whatever its tickets', `${v.action} ${v.quiet} ${v.why}`, 'keep false its history holds a copy migrated with no source.json, which cannot show its design is done');
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf({ tickets: { 'DS-10': merged('DS-10', 10, RECENT) } }), jira: jira() });
t('AC1 one finished inside the window keeps it, quietly', `${v.action} ${v.quiet} ${v.why}`, 'keep true DS-10 finished 2026-12-01, inside its 14-day revert window');

// AC2: an epic batch child merged into the batch base, with no promotion since.
const epic = { epic: 'DS-1', base: 'feat/DS-1-x', tickets: { 'DS-12': merged('DS-12', 12, OLD, 'feat/DS-1-x') } };
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf(epic), jira: jira() });
t('AC2 an unpromoted epic child keeps the ref', `${v.action} ${v.why}`, 'keep DS-12 merged into feat/DS-1-x, which is not yet promoted');
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf({ ...epic, promotion: { pr: 50, merged_at: '2026-11-05T10:00:00Z' } }), jira: jira() });
t('AC2 once promoted, it counts from the promotion', `${v.action} ${v.why.split(',')[0]}`, 'delete every ticket finished over 14 days ago (DS-12 2026-11-05)');
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf({ ...epic, promotion: { pr: 50, merged_at: RECENT } }), jira: jira() });
t('AC2 a recent promotion is inside the window', v.action, 'keep');
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf({ ...epic, promotion: { pr: 50, merged_at: '2026-11-05T10:00:00Z' } }), reverted: { prs: new Map([[50, 'd'.repeat(40)]]) }, jira: jira() });
t('AC3 a reverted promotion keeps its children\'s ref', `${v.action} ${v.why}`, `keep DS-12's PR #12 reached the default branch in promotion PR #50, which ${'d'.repeat(12)} reverted`);
// An archived batch whose child the archive check stamped promoted_at, the queue naming only the PR.
const stamped = { ...epic, promotion: { pr: 9 }, tickets: { 'DS-12': { ...epic.tickets['DS-12'], promoted_at: '2026-11-05T10:00:00Z' } } };
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf(stamped), reverted: { prs: new Map([[9, 'e'.repeat(40)]]) }, jira: jira() });
t('AC3 a stamped child whose promotion PR was reverted keeps the ref', `${v.action} ${v.why}`, `keep DS-12's PR #12 reached the default branch in promotion PR #9, which ${'e'.repeat(12)} reverted`);
v = one({ refs: [ref('epic', ['DS-12'])], rows: rowsOf({ ...stamped, promotion: {} }), jira: jira() });
t('AC3 a promoted child whose promotion is not named keeps the ref, said', `${v.action} ${v.quiet} ${v.why}`, 'keep false DS-12 reached the default branch in a promotion its batch does not name, so a revert of it cannot be checked');

// AC3: one listed ticket requeued, or its PR reverted.
v = one({ refs: [ref('admin', ['DS-10', 'DS-11'])], rows: rowsOf({ tickets: { ...std.tickets, 'DS-11': { ...std.tickets['DS-11'], state: 'queued' } } }), jira: jira() });
t('AC3 a requeued ticket keeps the ref', `${v.action} ${v.why}`, 'keep DS-11 is queued in the standing batch');
v = one({ refs: [ref('admin', ['DS-10', 'DS-11'])], rows: rowsOf(std), reverted: { prs: new Map([[10, 'b'.repeat(40)]]) }, jira: jira() });
t('AC3 a reverted ticket keeps the ref', `${v.action} ${v.why}`, `keep DS-10's PR #10 was reverted by ${'b'.repeat(12)}`);
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), reverted: { prs: new Map([[9, 'c'.repeat(40)]]) }, jira: jira() });
t('AC3 a revert of an earlier PR, since merged again, does not', v.action, 'delete');
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), reverted: { error: 'could not fetch' }, jira: jira() });
t('AC3 a default branch not read for reverts keeps the ref, said', `${v.action} ${v.quiet} ${v.why}`, "keep false the default branch was not read for a revert of DS-10's PR #10 (could not fetch)");

// Past the pass's deadline, no link search starts: the ref waits for the next sweep.
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), jira: jira(), over: () => true });
t('past the deadline the link search is left for the next sweep', `${v.action} ${v.cut} ${v.why.split(', but ')[1]}`, `keep true the search for tickets linking ${URL} is left for the next sweep: past the pass's deadline`);

// AC4: an open ticket links the artifact.
const linked = jira(() => ({ ok: true, issues: [{ key: 'DS-30' }], more: false }));
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), jira: linked });
t('AC4 an open ticket linking the artifact keeps the ref, naming it', `${v.action} ${v.quiet} ${v.why.split(', but ')[1]}`, `keep false DS-30 links ${URL} and is not Done`);

// AC5: the link search fails.
v = one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), jira: jira(() => ({ ok: false, why: 'HTTP 503' })) });
t('AC5 a failed link search keeps the ref, naming the error', `${v.action} ${v.quiet} ${v.why.split(', but ')[1]}`, `keep false the Jira search for tickets linking ${URL} failed (HTTP 503)`);
t('AC5 the link JQL searches open tickets in the project for the artifact id', linkJql(`${URL}?x=1#y`, ['DS']), 'project in (DS) AND statusCategory != Done AND text ~ "\\"0f3c9a2e-design\\""');

// AC6: no queue holds its tickets; Jira says Done (DS-20) or not (DS-21).
const j6 = jira();
v = one({ refs: [ref('loose', ['DS-20'])], rows: new Map(), jira: j6, scope: 'unowned' });
t('AC6 cleanup: a ref no queue owns, Done in Jira past the window, is due', `${v.action} ${v.why.split(',')[0]}`, 'delete every ticket finished over 14 days ago (DS-20 2026-11-01)');
t('AC6 its tickets are read in one key search', j6.asked[0], 'key in (DS-20)');
v = one({ refs: [ref('loose', ['DS-20', 'DS-21'])], rows: new Map(), jira: jira(), scope: 'unowned' });
t('AC6 one not Done in Jira keeps it', `${v.action} ${v.why}`, 'keep DS-21 is In Progress in Jira');
t('AC6 the pass leaves a ref no queue owns to desk-cleanup', one({ refs: [ref('loose', ['DS-20'])], rows: new Map(), jira: jira() }).action, 'skip');
t('AC6 desk-cleanup at yes leaves a ref a queue owns to the pass', one({ refs: [ref('admin', ['DS-10'])], rows: rowsOf(std), jira: jira(), scope: 'unowned' }).action, 'skip');

// A queue ticket closed without a merge is judged by Jira; one Jira cannot be read for keeps the ref, said.
const closed = { tickets: { 'DS-20': { key: 'DS-20', state: 'done', result: { pr: 20 }, pr_status: { pr: 20, state: 'CLOSED' } } } };
t('a ticket closed without a merge counts from its Done in Jira', queueFinish('DS-20', rowsOf(closed).get('DS-20'), none).jira, true);
v = one({ refs: [ref('admin', ['DS-20'])], rows: rowsOf(closed), jira: { lookup: () => ({ ok: false, why: 'HTTP 401' }), linking: () => ({ ok: true, issues: [] }) } });
t('a failed key search keeps the ref, said', `${v.action} ${v.quiet} ${v.why}`, 'keep false Jira could not be read for DS-20 (HTTP 401)');
t('a Done issue with no date is not finished', jiraFinish('DS-1', { key: 'DS-1', fields: { status: { statusCategory: { key: 'done' } } } }).why, 'Jira gives no date DS-1 was finished');
t('a ref listing no ticket is kept', one({ refs: [ref('x', [])], rows: new Map(), jira: jira(), scope: 'unowned' }).why, 'its source.json lists no ticket');

// ---- sweep, against a scratch clone and bare origin --------------------------------------------------
const T = scratch('design-refs-');
writeFileSync(join(T, 'gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const ORIGIN = join(T, 'origin.git');
const R = join(T, 'repo');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', ORIGIN]);
execFileSync('git', ['init', '-q', '-b', 'main', R]);
git(R, 'remote', 'add', 'origin', ORIGIN);
writeFileSync(join(R, 'a.txt'), 'a\n'); git(R, 'add', 'a.txt'); git(R, 'commit', '-q', '-m', 'init'); git(R, 'push', '-q', 'origin', 'main');
// A design ref as publish writes it: one commit holding source.json, pushed to origin.
const source = (tickets) => `${JSON.stringify({ url: URL, version: '3', tickets: tickets.map((key) => ({ key, boards: [] })) }, null, 2)}\n`;
const publishRef = (name, tickets) => {
  const blob = execFileSync('git', ['-C', R, 'hash-object', '-w', '--stdin'], { input: source(tickets), encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['-C', R, 'mktree'], { input: `100644 blob ${blob}\tsource.json\n`, encoding: 'utf8' }).trim();
  const sha = git(R, 'commit-tree', tree, '-m', `design: ${name}, version 3\n\n${URL}`);
  git(R, 'push', '-q', 'origin', `${sha}:refs/desk/designs/${name}`);
  return sha;
};
const onOrigin = (name) => { try { return git(ORIGIN, 'rev-parse', '--verify', '-q', `refs/desk/designs/${name}`); } catch { return null; } };
const here = (name) => { try { return git(R, 'rev-parse', '--verify', '-q', `refs/desk/designs/${name}`); } catch { return null; } };

const STATE = join(T, 'state');
mkdirSync(STATE, { recursive: true });
const QUEUE = join(T, 'queue.json');
writeFileSync(QUEUE, JSON.stringify(std));
const batches = [{ name: null, queue: QUEUE, state: STATE }];
const adminSha = publishRef('admin', ['DS-10', 'DS-11']);
const looseSha = publishRef('loose', ['DS-20']);
// The admin design unpacked in the checkout, as a worker's read leaves it (ignored, a copy of the ref).
mkdirSync(join(R, 'docs/design/admin'), { recursive: true });
writeFileSync(join(R, 'docs/design/admin/source.json'), source(['DS-10', 'DS-11']));
writeFileSync(join(R, '.git/info/exclude'), '/docs/design/\n');

const base = { root: R, dir: 'docs/design', batches, branch: 'main', now: NOW };

// branch-delete short of yes: due, but left on origin and said.
let s = sweep({ ...base, state: STATE, jira: jira(), perm: 'ask', allowed: false, scan: true });
t('pass at branch-delete ask: the ref is left on origin', onOrigin('admin'), adminSha);
t('pass at branch-delete ask: and said', s.lines[0], `design refs: refs/desk/designs/admin at ${adminSha} is due (every ticket finished over 14 days ago (DS-10 2026-11-01, DS-11 2026-11-10), and no open ticket links ${URL}), but refs/desk/designs/admin on origin is left, since config §3 branch-delete is "ask"`);
t('the scan is recorded, so the next is a day off', sweepDue(STATE, NOW + 3_600_000), false);
t('and due again a day later', sweepDue(STATE, NOW + 86_400_000), true);

// The pass's deadline passing between the link search and the push: nothing deleted, and no scan
// recorded, so the next pass finishes the sweep.
const STATE2 = join(T, 'state2');
let tick = 0;
s = sweep({ ...base, state: STATE2, jira: jira(), perm: 'yes', allowed: true, scan: true, deadline: 1, clock: () => tick++ });
t('past the deadline: the due ref is left on origin', onOrigin('admin'), adminSha);
t('past the deadline: and said', s.lines[0].endsWith("but it is left for the next sweep: past the pass's deadline"), true);
t('past the deadline: no scan is recorded, so the sweep stays due', sweepDue(STATE2, NOW + 3_600_000), true);

// branch-delete yes: deleted on origin, here, and its unpacked copy, and logged.
s = sweep({ ...base, state: STATE, jira: jira(), perm: 'yes', allowed: true });
t('AC1 deleted on origin', onOrigin('admin'), null);
t('AC1 the local ref is gone', here('admin'), null);
t('AC1 the unpacked copy is gone', existsSync(join(R, 'docs/design/admin')), false);
t('AC1 the pass says so, with its final commit', s.lines[0].startsWith(`design refs: deleted refs/desk/designs/admin at ${adminSha} (DS-10, DS-11): every ticket finished`), true);
const log = readFileSync(join(STATE, FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'deleted');
t('AC1 the log holds the ref, its final commit, its tickets and why', JSON.stringify([log[0].ref, log[0].sha, log[0].tickets, log[0].why.startsWith('every ticket finished')]), JSON.stringify(['refs/desk/designs/admin', adminSha, ['DS-10', 'DS-11'], true]));
t('the pass leaves the ref no queue owns', onOrigin('loose'), looseSha);

// AC6: desk-cleanup's sweep of the refs no queue owns, with the recorded Jira search.
const cleanup = { ...base, state: STATE, jira: jira(), perm: 'ask', allowed: true, scope: 'unowned' };
s = sweep({ ...cleanup, apply: false });
t('AC6 the plan (no --apply) deletes nothing', onOrigin('loose'), looseSha);
t('AC6 the plan lists it as due with its final commit', JSON.stringify(s.verdicts.filter((x) => x.action === 'delete').map((x) => [x.ref, x.sha])), JSON.stringify([['refs/desk/designs/loose', looseSha]]));
s = sweep({ ...cleanup, approved: new Map() });
t('AC6 applied, a due ref the approved plan does not hold is left', `${onOrigin('loose')} ${s.lines[0].endsWith('but it is not in the approved plan')}`, `${looseSha} true`);
s = sweep({ ...cleanup, approved: new Map([['refs/desk/designs/loose', 'f'.repeat(40)]]) });
t('AC6 applied, one republished since the plan is left', `${onOrigin('loose')} ${s.lines[0].endsWith(`but its final commit is now ${looseSha}, not the ${'f'.repeat(40)} the approved plan shows`)}`, `${looseSha} true`);
s = sweep({ ...cleanup, approved: new Map([['refs/desk/designs/loose', looseSha]]) });
t('AC6 applied, it deletes the approved ref on origin', onOrigin('loose'), null);
t('AC6 and reports it with its final commit', s.lines[0].startsWith(`design refs: deleted refs/desk/designs/loose at ${looseSha} (DS-20)`), true);

// A ref whose copy holds a save not on it: the ref goes, the copy stays.
const keptSha = publishRef('kept', ['DS-10']);
mkdirSync(join(R, 'docs/design/kept'), { recursive: true });
writeFileSync(join(R, 'docs/design/kept/source.json'), source(['DS-10', 'DS-99']));
t('the kept ref is on origin before the sweep', onOrigin('kept'), keptSha);
sweep({ ...base, state: STATE, jira: jira(), perm: 'yes', allowed: true });
t('a copy holding a save not on the ref is left', `${onOrigin('kept')} ${existsSync(join(R, 'docs/design/kept/source.json'))}`, 'null true');

// AC4 and AC5 swept: Jira keeps a due ref, and the log records the keep, naming the ticket or the error.
const linkedSha = publishRef('linked', ['DS-10']);
const keptLog = () => readFileSync(join(STATE, FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'kept' && r.ref === 'refs/desk/designs/linked').at(-1);
sweep({ ...base, state: STATE, jira: jira(() => ({ ok: true, issues: [{ key: 'DS-30' }], more: false })), perm: 'yes', allowed: true });
t('AC4 swept: the ref stays on origin', onOrigin('linked'), linkedSha);
t('AC4 swept: the log records the keep, naming the ticket', JSON.stringify([keptLog()?.sha, keptLog()?.tickets, keptLog()?.why.endsWith(`but DS-30 links ${URL} and is not Done`)]), JSON.stringify([linkedSha, ['DS-10'], true]));
sweep({ ...base, state: STATE, jira: jira(() => ({ ok: false, why: 'HTTP 503' })), perm: 'yes', allowed: true });
t('AC5 swept: the ref stays on origin', onOrigin('linked'), linkedSha);
t('AC5 swept: the log records the keep, naming the error', keptLog()?.why.endsWith('failed (HTTP 503)'), true);

// AC3 swept: a revert on origin's default branch, read by the sweep itself, keeps the ref.
const revSha = publishRef('rev', ['DS-11']);
writeFileSync(join(R, 'a.txt'), 'b\n'); git(R, 'commit', '-q', '-am', 'Revert "admin screen (#11)"'); git(R, 'push', '-q', 'origin', 'main');
const revert = git(R, 'rev-parse', 'HEAD');
s = sweep({ ...base, state: STATE, jira: jira(), perm: 'yes', allowed: true });
t('AC3 swept: the reverted ticket\'s ref stays on origin', onOrigin('rev'), revSha);
t('AC3 swept: kept for the revert on the default branch', s.verdicts.find((x) => x.ref === 'refs/desk/designs/rev')?.why, `DS-11's PR #11 was reverted by ${revert.slice(0, 12)}`);

// DS-2021: desk-cleanup's command line at each branch-delete value, against a standing queue and an epic
// batch, with no Jira tracker. It runs on the real clock: OLD is always past the window. The batch base
// exported here is on no origin, so a revert is found only by reading the repo's own default branch.
const SLUG = 'acme__widgets';
const HOME = join(T, 'home');
const QUEUES = join(T, 'deskhome', 'repos', SLUG);
mkdirSync(join(QUEUES, 'batches', 'DS-1'), { recursive: true });
mkdirSync(join(HOME, '.desk-autopilot', SLUG), { recursive: true });
writeFileSync(join(QUEUES, 'queue.json'), JSON.stringify({ tickets: {
  ...std.tickets,
  'DS-13': { ...merged('DS-13', 13, OLD), state: 'queued' },
  'DS-14': merged('DS-14', 14, new Date(Date.now() - 86_400_000).toISOString()),
} }));
writeFileSync(join(QUEUES, 'batches', 'DS-1', 'queue.json'), JSON.stringify(epic));
const cliEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_)/.test(k)));
Object.assign(cliEnv, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG: join(T, 'config.md'), DESK_MACHINE: join(T, 'none.md'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_REPO_ROOT: R, DESK_DEFAULT_BRANCH: 'feat/DS-1-x' });
const cli = (perm, ...args) => {
  writeFileSync(cliEnv.DESK_CONFIG, `## 0. This repo\n| Field | Value |\n|---|---|\n| Default branch | \`main\` |\n\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`branch-delete\` | d | \`merged\` | \`${perm}\` |\n\n## 4. Project\n| Field | Value |\n|---|---|\n| Tracker | \`none\` |\n`);
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'design-refs.mjs'), 'cleanup', ...args], { cwd: R, encoding: 'utf8', env: cliEnv });
  return { err: r.stderr.trim(), row: (name) => r.stdout.split('\n').map((l) => l.split('\t')).find((c) => c[1] === `refs/desk/designs/${name}`)?.join(' ') };
};
const dueSha = publishRef('due', ['DS-10']);
const held = { back: ['DS-13'], early: ['DS-14'], unpromoted: ['DS-12'] };
for (const [name, keys] of Object.entries(held)) publishRef(name, keys);
const DUE = `refs/desk/designs/due:${dueSha}`;
const DISABLED = 'design refs: nothing is deleted, since config §3 branch-delete is "no"';

let c = cli('ask');
t('DS-2021 AC1 at ask the plan lists a batch\'s due design, its commit, tickets and why', c.row('due')?.startsWith(`delete refs/desk/designs/due ${dueSha} DS-10 every ticket finished over 14 days ago (DS-10 2026-11-01)`), true);
t('DS-2021 AC1 the plan deletes nothing', onOrigin('due'), dueSha);
t('DS-2021 AC5 a ticket sent back keeps its design', c.row('back')?.startsWith('keep ') && c.row('back').endsWith('DS-13 is queued in the standing batch'), true);
t('DS-2021 AC5 a reverted one keeps it', c.row('rev')?.startsWith('keep ') && c.row('rev').endsWith(`DS-11's PR #11 was reverted by ${revert.slice(0, 12)}`), true);
t('DS-2021 AC5 one inside its 14 days keeps it', c.row('early')?.startsWith('keep ') && c.row('early').endsWith('inside its 14-day revert window'), true);
t('DS-2021 AC5 one not yet promoted keeps it', c.row('unpromoted')?.startsWith('keep ') && c.row('unpromoted').endsWith('DS-12 merged into feat/DS-1-x, which is not yet promoted'), true);

c = cli('yes');
t('DS-2021 AC3 at yes cleanup does not list it: the pass deletes it', c.row('due'), undefined);
c = cli('no');
t('DS-2021 AC4 at no the plan says nothing is deleted', c.err, DISABLED);
c = cli('no', '--apply', DUE);
t('DS-2021 AC4 at no an approved row is not deleted, and it says so', `${onOrigin('due')} ${c.err}`, `${dueSha} ${DISABLED}`);

c = cli('ask', '--apply', `refs/desk/designs/due:${'f'.repeat(40)}`);
t('DS-2021 AC2 at ask a design republished since the plan is left', `${onOrigin('due')} ${c.row('due')?.startsWith('left ')}`, `${dueSha} true`);
c = cli('ask', '--apply', DUE);
t('DS-2021 AC2 at ask the approved design is deleted at its commit', `${onOrigin('due')} ${c.row('due')?.startsWith(`deleted refs/desk/designs/due ${dueSha} DS-10 `)}`, 'null true');
const cliLog = readFileSync(join(HOME, '.desk-autopilot', SLUG, FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'deleted');
t('DS-2021 AC2 and logged', JSON.stringify(cliLog.map((r) => [r.ref, r.sha, r.tickets])), JSON.stringify([['refs/desk/designs/due', dueSha, ['DS-10']]]));

// The pass's sweep unable to start (here a design folder outside the repo): said, and counted as the
// day's scan, so the supervisor stops waking an idle batch for it until the next day.
const STATE3 = join(T, 'state3');
process.env.DESK_DESIGN_DIR = '/outside';
const notSwept = passSweep({ root: R, state: STATE3, branch: 'main', now: NOW });
delete process.env.DESK_DESIGN_DIR;
t('a pass sweep that cannot start: said', notSwept[0]?.startsWith('design refs: not swept ('), true);
t('a pass sweep that cannot start: the scan is recorded, so the next is a day off', sweepDue(STATE3, NOW + 3_600_000), false);

// DS-1804 AC2: a tracked copy shadowing a design ref is logged once per mismatch, naming the repo, path and ref.
const STATE4 = join(T, 'state4');
mkdirSync(STATE4, { recursive: true });
writeFileSync(join(STATE4, FILE), `${JSON.stringify({ kind: 'scan', at: new Date(NOW).toISOString() })}\n`);
const shadow = { path: 'docs/design/ABC-1/', ref: 'refs/desk/designs/ABC-1', sha: 'b'.repeat(40), tree: 'c'.repeat(40) };
const shadows = () => readFileSync(join(STATE4, FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'shadow');
const first = recordShadows(STATE4, { repo: 'acme/widgets', base: 'origin/main', shadows: [shadow, shadow], now: NOW });
t('DS-1804 AC2 a shadowing copy is one finding naming the repo, the path and the ref',
  shadows().map((r) => `${r.repo} ${r.path} ${r.ref} ${r.base} ${r.at}`).join('|'), `acme/widgets docs/design/ABC-1/ refs/desk/designs/ABC-1 origin/main ${new Date(NOW).toISOString()}`);
t('DS-1804 AC2 and it is returned as written', first.length, 1);
t('DS-1804 AC2 a second worker meeting the same mismatch logs nothing', `${recordShadows(STATE4, { repo: 'acme/widgets', base: 'origin/main', shadows: [{ ...shadow, sha: 'd'.repeat(40) }], now: NOW + 1 }).length} ${shadows().length}`, '0 1');
recordShadows(STATE4, { repo: 'acme/widgets', base: 'origin/main', shadows: [{ ...shadow, tree: 'e'.repeat(40) }, { ...shadow, path: 'docs/design/ABC-2/', ref: 'refs/desk/designs/ABC-2' }], now: NOW });
recordShadows(STATE4, { repo: 'acme/gadgets', base: 'origin/main', shadows: [shadow], now: NOW });
t('DS-1804 AC2 another tracked copy, folder or repo is a mismatch of its own', shadows().length, 4);
t('DS-1804 the sweep still reads its scan line beside them', `${sweepDue(STATE4, NOW + 1)} ${sweepDue(STATE4, NOW + 2 * 86_400_000)}`, 'false true');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
