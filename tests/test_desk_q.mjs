// suite: desk-q plain output (overview, one repo, one ticket, one-shot commands, merge lines)
// layer: L2
// budget: 373 DS-1425 (58 of the original suite's 126 desk-q launches, so 675 s p90 x 58 / 126 = 311 s, x 1.2)
// desk/bin/desk-q.mjs run from the shell against the fixture worlds of tests/desk_q_setup.mjs (repo
// configs, queues, heartbeats and triage records under a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT):
// the overview, one repo and one ticket, the one-shot moves and workers commands, a named repo loading
// alone, and the merge driver, old desk code and merge log lines. The interactive screen and the views
// desk-q draws in-process are in test_desk_q_interactive.mjs. Nothing touches your real ~/.claude,
// ~/.config/desk or state.
import { mkdirSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scratch } from './scratch.mjs';
import {
  BIN,
  NOW,
  clockAgo,
  greyIn,
  lines,
  minsAgo,
  notesIn,
  qPath,
  quick,
  rowOf,
  run215,
  unbanded,
  unclocked,
  unfinishedKeys,
  world,
} from './desk_q_setup.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const W = world();

// ---- AC1: live batches first, then the quiet one that needs you, then the no-batch line
const ov = W.run('--plain');
const order = lines(ov.out).filter((l) => /^ {2}[a-z]/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
// pranicuk's KAN-2 waits only on a pass to release it, and its session's passes stopped an hour ago (#911).
t('AC1 live batches, then the quiet batches that need you', order.join(), 'desk-skills,voicepa,pr-ninja,pranicuk');
t('AC1 one line names the three repos with no batch', lines(ov.out).some((l) => l.startsWith('  3 more set up with no batch: forewatt, gygg-platform, yield-index')), true);
t('a fresh heartbeat for another queue file leaves a quiet batch quiet', /^\s+pr-ninja\s+■ stopped · 2h 0m /.test(rowOf(ov.out, 'pr-ninja') ?? ''), true);
// ---- AC2: a quiet batch whose unfinished tickets all wait is listed only for its stopped passes (#911):
// nothing else in it needs you, and it counts that one item
t('AC2 quiet batch with only waiting tickets is listed for its stopped passes alone', / 1 +1 +no history /.test(rowOf(ov.out, 'pranicuk') ?? ''), true);
// ---- AC3: --all lists every set-up repo, no-batch ones marked
const all = W.run('--plain', '--all');
t('AC3 every set-up repo listed', ['voicepa', 'desk-skills', 'pr-ninja', 'pranicuk', 'forewatt', 'yield-index', 'gygg-platform'].every((n) => rowOf(all.out, n)), true);
t('AC3 no-batch repos marked', /no batch/.test(rowOf(all.out, 'forewatt') ?? ''), true);
// ---- AC4: header gives running workers, live batches' allowance against the machine cap, free memory
// The line under what needs you.
const head = unbanded(ov.out)[1];
t('AC4 (DS-188 AC5, DS-215 AC12) header', /^● 2 workers running │ machine cap 10 · room for \d+ more │ \d+\.\d GiB free$/.test(head), true);
// ---- AC5: overlapping worker port blocks named with the shared range
t('AC5 port overlap note', lines(ov.out).some((l) => /^(note| {4}) {2}▲ ports +desk-skills \+ pranicuk both use ports 3502–3503\./.test(l)), true);
// ---- AC15: voicepa's counts, last pass and workers (and ALL DONE BY, with no history)
const vp = (rowOf(ov.out, 'voicepa') ?? '').trim().split(/\s+/);
t('AC15 (DS-279 AC14) voicepa row: a session 4m ago, run 2, ready 0, merging 0, wait 1, needs 0, done 3, workers 3', vp.slice(1, 20).join(' '), '● session · 4m ago 2 0 0 1 0 3 no history 2 of 3 · cap 5');

// ---- AC7: a held ticket whose only unmerged blocker runs is waiting, behind that blocker only
const repo = W.run('--plain', 'voicepa');
const vpl3 = lines(repo.out).find((l) => /VPL-3/.test(l)) ?? '';
t('AC7 waiting, behind the running blocker, not the merged one', /waiting\s+behind VPL-1\s/.test(vpl3) && !/VPL-0/.test(vpl3), true);
// ---- AC8: prefix, spawn order, position, state, detail, title, done count
const pre = W.run('--plain', 'vo');
// Each run reads the clock itself, so the two are compared unclocked (desk_q_setup.mjs).
t('AC8 a prefix resolves', pre.code === 0 && unclocked(pre.out) === unclocked(repo.out), true);
// The 'vo' run as it reads when the clock has ticked a minute past the 'voicepa' run (the breadcrumb
// clock moves on a minute and the last pass "4m ago" becomes "5m ago"; the "as of" stage times are
// the heartbeats' own and do not move) still matches; another repo's table still does not.
const nextMinute = (hh, mm) => { const m = (Number(hh) * 60 + Number(mm) + 1) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const preLater = pre.out.replace(/^(desk-q › .* · )(\d\d):(\d\d)$/m, (_, lead, hh, mm) => lead + nextMinute(hh, mm))
  .replace(/\b4m ago\b/g, '5m ago');
t('DS-527 AC1 a minute ticking between the two runs still resolves', lines(preLater)[0] !== lines(pre.out)[0] && preLater !== repo.out && unclocked(preLater) === unclocked(repo.out), true);
t('DS-527 AC2 a prefix that lands on another repo fails the comparison', unclocked(W.run('--plain', 'desk-skills').out) === unclocked(repo.out), false);
const tickets = lines(pre.out).filter((l) => /^\s+\*?\d+\s{2}/.test(l));
t('AC8 unfinished tickets in spawn order with positions', tickets.map((l) => l.trim().split(/\s+/).slice(0, 2).join(' ')).join(), '1 VPL-1,2 VPL-2,3 VPL-3');
t('AC8 state, detail and triage title', /running\s+stage 4\/9 as of \d\d:\d\d\s+—\s+—\s+Running-late sheet$/.test(tickets[0]), true);
t('AC8 (issue-1747) done count, today\'s', /✓ 3 done today, not shown/.test(pre.out), true);
t('DS-194 AC5 (DS-215) with no PR merging, the counts line leaves the merging part out', lines(pre.out)[1], '◆ nothing needs you  ● 2 running  · 1 waiting │ ✓ 3 done today, not shown');
// ---- AC9: an ambiguous prefix refuses, naming both, with no table
const amb = W.run('--plain', 'pr');
t('AC9 ambiguous prefix exits non-zero', amb.code !== 0, true);
t('AC9 names both repos, prints no table', /pr-ninja/.test(amb.err) && /pranicuk/.test(amb.err) && amb.out === '', true);
// ---- AC10: no match refuses, listing what is set up
const zz = W.run('--plain', 'zz');
t('AC10 no match exits non-zero listing the repos', zz.code !== 0 && /forewatt/.test(zz.err) && /voicepa/.test(zz.err), true);
// ---- AC11: show on a held ticket
const show = W.run('--plain', 'voicepa', 'show', 'VPL-3');
const want = ['Long gaps between bookings', 'waiting', '▌ Moves without you: behind VPL-1 (running, stage 4/9).', 'Blockers  2, all in this batch\n  ✓ 1 merged', '  ● VPL-1     running    Running-late sheet', 'lane A', 'Why lane A', 'mechanical once the gap rule is read', 'Files in scope · 2', 'src/gaps.ts', 'Branch    feat/VPL-3-gaps', `Open      log ${join(W.env.HOME, '.desk-autopilot', 'acme__voicepa', 'logs', 'VPL-3.log')}`];
t('AC11 show prints every field', want.filter((w) => !show.out.includes(w)).join(' | '), '');
t('AC11 show lists the merged blocker under its count, as a does on screen', lines(show.out).some((l) => /^ {2}✓ VPL-0\b/.test(l)), true);
t('show of a key not in the queue refuses', W.run('--plain', 'voicepa', 'show', 'VPL-77').code !== 0, true);
// ---- AC12: no arguments, output not a terminal: the overview, exit 0
const bare = W.run();
t('AC12 piped with no arguments prints the overview', bare.code === 0 && /^◆ .*\n● \d+ workers? running │ /.test(unbanded(bare.out).join('\n')) && rowOf(bare.out, 'voicepa') != null, true);

// ---- the repo screen has the week's time parked by cause (stuck-time.mjs), each cause with its tracking issue
{
  const st = join(W.env.HOME, '.desk-autopilot', 'acme__voicepa');
  writeFileSync(join(st, 'stuck-intervals.jsonl'), `${JSON.stringify({ key: 'VPL-3', batch: null, cause: 'park: hold', start: clockAgo(5), end: null })}\n`);
  writeFileSync(join(st, 'stuck-links.json'), JSON.stringify({ 'park: hold': { ref: '#42', url: null } }));
  const stuckLines = lines(W.run('--plain', 'voicepa').out).filter((l) => l.startsWith('time parked by cause'));
  t('the repo screen names the week\'s hours parked, the tickets and the top causes with their tracking issues',
    stuckLines.length === 1 && /^time parked by cause, week \d{4}-W\d\d: \d+\.\dh over 1 ticket; top: parked: hold \d+\.\dh \(1 ticket, #42\)$/.test(stuckLines[0]), true);
  rmSync(join(st, 'stuck-intervals.jsonl'));
  rmSync(join(st, 'stuck-links.json'));
}

// ---- AC6 (DS-217 AC5): a held ticket whose blocker is parked for its own reason waits on that blocker,
// which is counted as needing you; open Jira blockers outside the batch are what blocks a ticket.
const S = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: {
  'VPL-5': { state: 'parked', park: { question: 'out of scope' } },
  'VPL-6': { state: 'parked', held_by: 'VPL-5', park: { question: 'held by orchestrator: blocked by VPL-5' } },
  'VPL-7': { state: 'triaged', open_questions: 1, outside_blockers: [{ key: 'EXT-1', category: 'new' }, { key: 'EXT-2', category: 'indeterminate' }] },
} } } });
t('AC6 (DS-217 AC5) held behind a ticket parked for its own reason reads waiting, which needs you', /VPL-6\s+· waiting\s+behind VPL-5, which needs you\s/.test(S.run('--plain', 'voicepa').out), true);
const blockedViews = { overview: S.run('--plain').out, queue: S.run('--plain', 'voicepa').out, ticket: S.run('--plain', 'voicepa', 'show', 'VPL-7').out };
t('DS-279 AC6 a ticket held outside the batch needs you on every screen, and no screen says blocked or stuck',
  JSON.stringify([...Object.values(blockedViews).map((s) => /stuck|blocked/i.test(s)), /^◆ 4 tickets need you .*│ voicepa 2 · pr-ninja 1 · pranicuk 1$/.test(unbanded(blockedViews.overview)[0]),
    /VPL-7\s+◆ needs you\s+held by 2 Jira tickets outside: start anyway\?/.test(blockedViews.queue),
    lines(blockedViews.ticket)[0].startsWith('VPL-7  ◆ needs you'), lines(blockedViews.ticket).some((l) => /^ {2}◌ EXT-2 +In Progress$/.test(l))]),
  '[false,false,false,true,true,true,true]');

// ---- AC13: nothing set up
const E = scratch('desk-q-empty-');
const none = spawnSync('node', [BIN, '--plain'], { encoding: 'utf8', env: { HOME: E, DESK_HOME: join(E, 'd'), DESK_CONFIG_ROOT: join(E, 'c'), DESK_MACHINE: join(E, 'm.md'), PATH: process.env.PATH } });
t('AC13 no repo set up: says so, names /desk-setup, exits non-zero', none.status !== 0 && /no repo is set up/i.test(none.stderr) && /\/desk-setup/.test(none.stderr), true);

// ---- AC14: no command writes anything under the desk home, the config root or the state directory
const snap = (dir) => {
  const out = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else out.push(`${p} ${s.mtimeMs} ${readFileSync(p, 'utf8')}`); } };
  walk(dir);
  return out.sort().join('\n');
};
const before = snap(W.T);
for (const args of [[], ['--plain'], ['--plain', '--all'], ['--plain', 'voicepa'], ['--plain', 'voicepa', 'show', 'VPL-3'], ['--plain', 'pr'], ['--plain', 'zz']]) W.run(...args);
t('AC14 nothing changed on disk', snap(W.T) === before, true);

// ---- DS-116: moves and workers as one-shot commands. Every change goes through queue.mjs.
const readQ = (p) => JSON.parse(readFileSync(p, 'utf8'));
const twelve = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`VPL-${i + 1}`, { state: 'triaged', open_questions: 0 }]));
const M = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: { 'VPL-0': { state: 'done', result: { pr: 1 } }, ...twelve } } } });
const mq = qPath(M, 'voicepa');
const topped = M.run('voicepa', 'top', 'VPL-6');
const toppedLines = lines(topped.out);
t('DS-116 AC8 top prints one confirmation line, then the updated table', topped.code === 0 && /^VPL-6 → position 1 of 12\b/.test(toppedLines[0])
  && toppedLines[1] === '' && /^desk-q › voicepa · \d\d:\d\d$/.test(toppedLines[2]) && toppedLines.slice(1).some((l) => /^\s+\*1\s+VPL-6\s/.test(l)), true);
t('DS-116 AC8 the queue has VPL-6 first, marked placed', `${unfinishedKeys(readQ(mq))[0]} ${readQ(mq).tickets['VPL-6'].placed}`, 'VPL-6 true');
const mqBefore = readFileSync(mq, 'utf8');
const far = M.run('voicepa', 'move', 'VPL-6', '99');
t('DS-116 AC9 move to position 99 exits non-zero naming 1 to 12', far.code !== 0 && /give 1 to 12/.test(far.err) && far.out === '', true);
t('DS-116 AC9 the queue file is unchanged', readFileSync(mq, 'utf8') === mqBefore, true);

// A failed ticket keeps its slot in queue.mjs and has no place, so a move steps past it.
const F = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: {
  'VPL-1': { state: 'triaged', open_questions: 0 }, 'VPL-2': { state: 'failed' }, 'VPL-3': { state: 'triaged', open_questions: 0 } } } } });
const past = F.run('voicepa', 'up', 'VPL-3');
t('up past a failed ticket reaches the place above it', `${lines(past.out)[0]} | ${unfinishedKeys(readQ(qPath(F, 'voicepa'))).join()}`, 'VPL-3 → position 1 of 2, placed by you. | VPL-3,VPL-1');
t('a ticket whose worker stopped shows no position, and needs you', /^\s+-\s+VPL-2\s+◆ needs you\s+worker stopped: no reason was recorded/.test(lines(past.out).find((l) => /VPL-2/.test(l)) ?? ''), true);

// A row the pass's re-sort moved up (resort_why) is marked ^ with the reason; a placed row
// keeps its * and no reason, and a ticket that has started is never marked, whatever it still carries.
const RS = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: {
  'VPL-1': { state: 'triaged', open_questions: 0, resort_why: 'gates 4' },
  'VPL-2': { state: 'triaged', open_questions: 0, placed: true, resort_why: 'gates 1' },
  'VPL-3': { state: 'triaged', open_questions: 0, resort_why: 'clears desk-checkout chain', spawned_at: '2026-11-27T09:00:00Z' },
  'VPL-4': { state: 'triaged', open_questions: 0 } } } } });
const rsOut = lines(RS.run('--plain', 'voicepa').out);
const rsRow = (k) => rsOut.find((l) => new RegExp(`\\s${k}\\s`).test(l)) ?? '';
t('#1623 AC4 a re-sorted row is marked ^ and says why it moved up', /^\s+\^1\s+VPL-1\s.*· moved up: gates 4/.test(rsRow('VPL-1')), true);
t('#1623 AC4 a placed row keeps * and gives no re-sort reason', `${/^\s+\*2\s+VPL-2\s/.test(rsRow('VPL-2'))} ${rsRow('VPL-2').includes('moved up')}`, 'true false');
t('#1623 AC4 a started row and an unmoved one carry no mark', `${/\^|moved up/.test(rsRow('VPL-3'))} ${/\^|moved up/.test(rsRow('VPL-4'))}`, 'false false');
t('#1623 AC4 the foot explains ^', rsOut.includes('^ moved up by the pass\'s re-sort, so the whole queue finishes soonest'), true);

// #1625 AC4: a placed row the pass moved (placed_move; it stays placed) is marked ~ and says from where
// to where and the gain, in place of any re-sort reason; placed again by the user (placed_move cleared,
// queue.mjs), it shows * and no note.
const PM = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: {
  'VPL-1': { state: 'triaged', open_questions: 0, resort_why: 'gates 2' },
  'VPL-2': { state: 'triaged', open_questions: 0, placed: true, resort_why: 'gates 1', placed_move: { from: 1, to: 2, gain_min: 45 } },
  'VPL-3': { state: 'triaged', open_questions: 0, placed: true } } } } });
const pmOut = lines(PM.run('--plain', 'voicepa').out);
const pmRow = (k) => pmOut.find((l) => new RegExp(`\\s${k}\\s`).test(l)) ?? '';
t('#1625 AC4 a moved placed row is marked ~ with from, to and the gain', `${/^\s+~2\s+VPL-2\s/.test(pmRow('VPL-2'))} ${pmRow('VPL-2').includes('· moved 1→2, 45m sooner')} ${pmRow('VPL-2').includes('moved up')}`, 'true true false');
t('#1625 AC4 a row placed again shows * and no move note', `${/^\s+\*3\s+VPL-3\s/.test(pmRow('VPL-3'))} ${pmRow('VPL-3').includes('moved 1→')}`, 'true false');
t('#1625 AC4 the foot explains ~', pmOut.some((l) => l.startsWith('~ placed by you, then moved by the pass')), true);

// DS-208 AC7: an unfinished expedited row says so; a finished one, and an ordinary one, do not.
const EX = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 3, tickets: {
  'VPL-1': { state: 'triaged', open_questions: 0, expedited: true },
  'VPL-2': { state: 'triaged', open_questions: 0 },
  'VPL-3': { state: 'done', expedited: true, result: { pr: 12 }, merged_at: '2026-11-27T09:00:00Z' } } } } });
const exOut = lines(EX.run('--plain', 'voicepa').out);
const exRow = (k) => exOut.find((l) => new RegExp(`\\s${k}\\s`).test(l)) ?? '';
t('DS-208 AC7 an expedited row is marked expedited', exRow('VPL-1').includes('expedited ·'), true);
t('DS-208 AC7 an ordinary row and a finished expedited one are not', `${exRow('VPL-2').includes('expedited')} ${exRow('VPL-3').includes('expedited')}`, 'false false');
t('DS-208 AC7 the foot explains expedited', exOut.some((l) => l.startsWith('expedited: carries the expedite label')), true);

// AC5 from the shell, where the new block meets another repo's: pranicuk's cap of 2 is 3502–3504,
// and a cap of 3 would reach desk-skills' 3500–3503. Live batches: desk-skills 2 and voicepa 3.
const pq = qPath(W, 'pranicuk');
const pqBefore = readFileSync(pq, 'utf8');
const over = W.run('pranicuk', 'workers', '3');
t('DS-116 AC5 above the cap is refused, naming the block it would overlap and the new total', over.code !== 0 && /pranicuk's cap is 2/.test(over.err)
  && /ports 3502 to 3505, overlapping desk-skills \(3500–3503\)/.test(over.err) && /live batches would then allow 8 against this machine's 10/.test(over.err), true);
t('DS-116 AC5 the queue file is unchanged', readFileSync(pq, 'utf8') === pqBefore, true);

// AC10: run from a checkout whose origin is desk-skills, where queue.mjs left to itself would pick
// desk-skills' queue.
const checkout = join(W.T, 'desk-skills-checkout');
spawnSync('git', ['init', '-q', checkout]);
spawnSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/acme/desk-skills.git']);
const dsBefore = readFileSync(qPath(W, 'desk-skills'), 'utf8');
const inside = spawnSync('node', [BIN, 'voicepa', 'workers', '4'], { encoding: 'utf8', env: W.env, cwd: checkout });
const vq = readQ(qPath(W, 'voicepa'));
t('DS-116 AC10 workers changes the named repo\'s queue, as set by the user', `${inside.status} ${vq.concurrency} ${vq.concurrency_by}`, '0 4 user');
t('DS-116 AC10 the queue of the repo it ran in is unchanged', readFileSync(qPath(W, 'desk-skills'), 'utf8') === dsBefore, true);

// AC7: live batches at 4 + 3 + 3 = 10 on a machine of 10; one more is made, with a warning.
const triaged = (k) => ({ [k]: { state: 'triaged', open_questions: 0 } });
const X = world({
  voicepa: { port: 3100, conc: '3 / 5', beat: 4, queue: { batch: 'vp', concurrency: 4, tickets: triaged('VPL-1') } },
  'desk-skills': { port: 3500, conc: '2 / 3', beat: 1, queue: { batch: 'ds', concurrency: 3, tickets: triaged('DS-1') } },
  'pr-ninja': { port: 3200, conc: '2 / 4', beat: 1, queue: { batch: 'pn', concurrency: 3, tickets: triaged('PN-1') } },
  pranicuk: null,
});
const raised = X.run('voicepa', 'workers', '5');
t('DS-116 AC7 a raise past the machine total is made', `${raised.code} ${readQ(qPath(X, 'voicepa')).concurrency}`, '0 5');
t('DS-116 AC7 and warns that live batches now allow 11', /Live batches now allow 11, over this machine's 10/.test(lines(raised.out)[0]), true);
t('a workers count that is not a whole number is refused', X.run('voicepa', 'workers', 'two').code !== 0 && readQ(qPath(X, 'voicepa')).concurrency === 5, true);

// DS-792: a named repo loads alone. pr-ninja's batch is a dense chain of held tickets, one running,
// too slow to walk, and pranicuk's queue cannot be read; voicepa still lists at once, and its machine
// count is the unscoped listing's: pr-ninja's worker and pranicuk at its cap of 2 still count.
{
  const chain = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`PN-${i + 1}`, i ? { state: 'parked', held_by: `PN-${i}`, park: { question: `held by orchestrator: blocked by PN-${i}` } } : { state: 'running', stage: '3/9' }]));
  const two = (n) => {
    const w = world({ 'pr-ninja': { port: 3200, conc: '2 / 3', beat: 1, queue: { batch: 'pn', concurrency: 2, tickets: chain(n) } } });
    writeFileSync(qPath(w, 'pranicuk'), '{ not json');
    return w;
  };
  // Each run is cut off at 10 seconds, so a load that walks the dense batch fails here, not by hanging the suite.
  const timed = (w, bin, ...args) => {
    const at = Date.now();
    const r = spawnSync('node', [bin, ...args], { encoding: 'utf8', env: w.env, cwd: w.T, timeout: 10000 });
    return { code: r.status, out: r.stdout, ms: Date.now() - at };
  };
  const dense = two(4000);
  const small = two(3);
  const scopedSmall = timed(small, BIN, '--plain', 'voicepa');
  // A run over the bound is timed once more and the faster kept: a stall on a shared runner rarely
  // comes twice, and a load that walks the dense batch is as slow the second time.
  const timedQuick = (w, baseline, bin, ...args) => {
    const a = timed(w, bin, ...args);
    if (quick(a.ms, baseline) === true) return a;
    const b = timed(w, bin, ...args);
    return b.ms < a.ms ? b : a;
  };
  const scoped = timedQuick(dense, scopedSmall.ms, BIN, '--plain', 'voicepa');
  t('DS-792 AC1 the named repo lists beside a dense and an unreadable batch', `${scoped.code} ${/VPL-3/.test(scoped.out)}`, '0 true');
  t('DS-792 AC1 and as quickly as beside a small batch', quick(scoped.ms, scopedSmall.ms), true);
  const nySmall = timed(small, join(dirname(BIN), 'needs-you.mjs'), 'list', 'voicepa');
  const ny = timedQuick(dense, nySmall.ms, join(dirname(BIN), 'needs-you.mjs'), 'list', 'voicepa');
  // What it prints names voicepa: its items, or "Nothing needs you in voicepa."
  const NY792 = /\bvoicepa\b/;
  t('DS-792 AC1 needs-you list <repo> lists the named repo, as quickly as beside a small batch', `${ny.code} ${NY792.test(ny.out)} ${quick(ny.ms, nySmall.ms)}`, '0 true true');
  const unscoped = small.run('--plain');
  t('DS-792 AC2 the scoped machine count is the unscoped listing\'s: 2 + 1 + pranicuk at its cap',
    `${/· machine (\d+) of 10/.exec(scoped.out)?.[1]} ${/· machine (\d+) of 10/.exec(small.run('--plain', 'voicepa').out)?.[1]} ${/● (\d+) workers running/.exec(unscoped.out)?.[1]}`, '5 5 5');
  t('DS-792 AC3 with no repo named, every batch is listed', ['voicepa', 'pr-ninja', 'pranicuk'].every((n) => rowOf(unscoped.out, n)), true);
}

// The three sections below build their own worlds and run desk-q only from the shell, so they sit in
// this part to even out the two parts' desk-q launches; they ran after #912 in the suite before DS-1425.
// ---- DS-935: a live merge driver is shown on the repo's Queue and counted on home; a stopped one is not.
{
  const done935 = { 'MD-1': { state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', checks: [] } } };
  const repo935 = (port) => ({ port, conc: '2 / 3', beat: 1, runBy: 'supervisor', queue: { batch: 'b', concurrency: 2, supervised: true, tickets: done935 } });
  const W935 = world({ voicepa: null, 'desk-skills': null, 'pr-ninja': null, pranicuk: null, forewatt: null, 'yield-index': null, 'gygg-platform': null,
    up1: repo935(5700), up2: repo935(5710), up3: repo935(5720), stop: repo935(5730) });
  const state935 = (name) => join(W935.env.HOME, '.desk-autopilot', `acme__${name}`);
  const live935 = (name, log) => {
    const lock = join(state935(name), 'merge-driver.lock.d');
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
    if (log != null) writeFileSync(join(state935(name), 'merge-driver.log'), log);
  };
  live935('up1', '16:53:03Z merge driver up: repo=acme/up1\n16:53:25Z no ready batch PRs\n');
  live935('up2', null);
  live935('up3', `16:53:08Z ${'x'.repeat(150)}\n`);
  writeFileSync(join(state935('stop'), 'supervisor.json'), JSON.stringify({ driver: { pid: null, started: minsAgo(20), from: 0, failures: 1, notified: false, code: 1, reason: 'FAIL: gh is signed out' } }));
  writeFileSync(join(state935('stop'), 'merge-driver.log'), 'FAIL: gh is signed out\nmerge driver exited 1\n');
  W935.loaded('up1', 'up2', 'up3', 'stop');
  // desk-q ages the driver from its own clock, not the suite's NOW: each lock is dated 56m 30s before
  // the run that reads it, so the suite's time on a slow runner never moves the age to 57m.
  const aged935 = () => { const at = new Date(Date.now() - (56 * 60 + 30) * 1000); for (const n of ['up1', 'up2', 'up3']) utimesSync(join(state935(n), 'merge-driver.lock.d'), at, at); };
  const counts935 = (name) => { aged935(); return lines(W935.run('--plain', name).out)[1]; };
  t('DS-935 AC1 a live merge driver with no worker: the Queue counts line names it, its age and the last line it logged',
    counts935('up1').endsWith('│ ✓ 0 done today, not shown │ ▸ merge driver up 56m · last: 16:53:25Z no ready batch PRs'), true);
  t('DS-935 AC1 a driver that has logged nothing yet says so, and a long last line is cut to 100 characters',
    `${counts935('up2').endsWith('▸ merge driver up 56m · last: nothing logged yet')} ${counts935('up3').endsWith(`last: 16:53:08Z ${'x'.repeat(89)}…`)}`, 'true true');
  t('DS-935 AC2 home\'s second line counts the live merge drivers beside the workers running',
    /^● 0 workers running · ▸ 3 merge drivers running │ machine cap 10 /.test(lines(W935.run('--plain').out)[1]), true);
  // The stopped-driver note is one of the overview's health notes; the Queue shows no running segment.
  t('DS-935 AC3 a stopped merge driver: the stopped note shows and no running segment does',
    `${/▲ stop +the merge driver stopped at \d\d:\d\d: gh is signed out/.test(W935.run('--plain').out)} ${W935.run('--plain', 'stop').out.includes('merge driver up')}`, 'true false');
}

// ---- DS-944: the old desk code notes show once per repo, and once naming every repo that needs the install.
{
  const none944 = { voicepa: null, 'desk-skills': null, 'pr-ninja': null, pranicuk: null, forewatt: null, 'yield-index': null, 'gygg-platform': null };
  const sup944 = (name, port) => ({ port, conc: '2 / 3', beat: 1, runBy: 'supervisor', queue: { batch: name, concurrency: 2, supervised: true, tickets: { [`${name.toUpperCase()}-1`]: run215 } } });
  // A world of supervised repos, each `{ port, batches, agent, driver }`: its named batches beside the
  // standing one, the code its agent loaded, and the code each batch's live driver runs (a batch left
  // out has no driver; `stopped` is one that failed). install.sh installed new1.
  const make944 = (repos) => {
    const W = world({ ...none944, ...Object.fromEntries(Object.entries(repos).map(([n, r]) => [n, { ...sup944(n, r.port), beat: null }])) });
    const beatAt = clockAgo(1);
    writeFileSync(join(W.env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: 'new1' }));
    mkdirSync(join(W.env.HOME, 'Library', 'LaunchAgents'), { recursive: true });
    for (const [name, r] of Object.entries(repos)) {
      const slug = `acme__${name}`;
      const beat = join(W.env.HOME, '.desk-autopilot', slug, 'orchestrators');
      mkdirSync(beat, { recursive: true });
      writeFileSync(join(beat, 'q.json'), JSON.stringify({ queue: join(W.env.DESK_HOME, 'repos', slug, 'queue.json'), batch: name, pid: 1, at: beatAt }));
      writeFileSync(join(W.env.HOME, 'Library', 'LaunchAgents', `com.desk-skills.supervisor.${slug}.plist`),
        `<plist><dict><key>EnvironmentVariables</key><dict><key>DESK_AGENT_VERSION</key><string>${r.agent}</string></dict></dict></plist>\n`);
      for (const b of r.batches ?? []) {
        const q = join(W.env.DESK_HOME, 'repos', slug, 'batches', b, 'queue.json');
        const s = join(W.env.HOME, '.desk-autopilot', slug, 'batches', b, 'orchestrators');
        mkdirSync(dirname(q), { recursive: true });
        mkdirSync(s, { recursive: true });
        writeFileSync(q, JSON.stringify({ version: 1, batch: b, concurrency: 2, supervised: true, tickets: { [`${b}-1`]: { key: `${b}-1`, ...run215 } } }));
        writeFileSync(join(s, 'q.json'), JSON.stringify({ queue: q, batch: b, pid: 1, at: beatAt }));
      }
      for (const [b, v] of Object.entries(r.driver ?? {})) {
        const state = join(W.env.HOME, '.desk-autopilot', slug, ...(b === 'standing' ? [] : ['batches', b]));
        if (v === 'stopped') {
          writeFileSync(join(state, 'supervisor.json'), JSON.stringify({ driver: { pid: null, started: clockAgo(20), from: 0, failures: 1, notified: false, code: 1, reason: 'FAIL: no ready batch PRs' } }));
          writeFileSync(join(state, 'merge-driver.log'), 'FAIL: no ready batch PRs\nmerge driver exited 1\n');
          continue;
        }
        mkdirSync(join(state, 'merge-driver.lock.d'), { recursive: true });
        writeFileSync(join(state, 'merge-driver.lock.d', 'pid'), `${process.pid}\n`);
        writeFileSync(join(state, 'merge-driver.lock.d', 'version'), `${v}\n`);
      }
    }
    W.loaded(...Object.keys(repos));
    return lines(W.run('--plain').out);
  };
  const four = make944({ stw: { port: 5900, batches: ['b1', 'b2', 'b3'], agent: 'old1', driver: { standing: 'old1', b1: 'old1', b2: 'old1', b3: 'stopped' } } });
  const stw = notesIn(four, 'stw');
  t('DS-944 AC1 a repo with four supervised batches on old desk code: one supervisor note',
    stw.filter((n) => n.startsWith('the supervisor runs old desk code')).join(' / '), 'the supervisor runs old desk code. Run ./install.sh in desk-skills.');
  t('DS-944 AC2 the same repo\'s merge drivers on old desk code: one merge driver note',
    greyIn(four, 'stw').filter((n) => n.startsWith('the merge driver runs old desk code')).length, 1);
  t('DS-944 AC4 a batch whose merge driver stopped keeps its own note beside the old code ones',
    `${stw.filter((n) => /^the merge driver stopped at \d\d:\d\d: no ready batch PRs\.$/.test(n)).length} ${stw.length + greyIn(four, 'stw').length}`, '1 3');
  const three = make944({ sa: { port: 5910, agent: 'old1', driver: { standing: 'old1' } }, sb: { port: 5920, batches: ['b1'], agent: 'old1', driver: { standing: 'old1', b1: 'old1' } },
    sc: { port: 5930, agent: 'old1' } });
  t('DS-944 AC3 three repos whose supervisors run old desk code: one note names them all and says to run ./install.sh once',
    `${notesIn(three, 'desk code').join(' / ')} / ${greyIn(three, 'desk code').join(' / ')} | ${three.filter((l) => /^(note| {4}) {2}[▲·] s[abc] /.test(l)).length}`,
    'the supervisors of sa, sb and sc run old desk code. Run ./install.sh in desk-skills. / the merge drivers of sa and sb run old desk code. Nothing to do: each moves to the installed code when it next waits between loops. | 0');
  const fresh = make944({ up: { port: 5940, batches: ['b1', 'b2'], agent: 'new1', driver: { standing: 'new1', b1: 'new1' } } });
  t('DS-944 AC5 no repo on old desk code: no old code note', fresh.some((l) => l.includes('old desk code')), false);
}

// ---- DS-937: a ticket page says who merged or armed its PR at which head, from the merge log
{
  const at = (h) => new Date(NOW - h * 3600000).toISOString();
  const W937 = world({ merges: { port: 3700, conc: '2 / 3', beat: 1, queue: { batch: 'mg', concurrency: 2, tickets: {
    'MG-1': { state: 'done', result: { pr: 21 }, merged_at: at(2) },
    'MG-2': { state: 'done', result: { pr: 22 }, pr_status: { pr: 22, state: 'OPEN', checks: [] } },
    'MG-3': { state: 'done', result: { pr: 23 }, merged_at: at(2) },
    'MG-4': { state: 'done', result: { pr: 24 }, merged_at: at(30) },
    'MG-5': { state: 'done', result: { pr: 25 }, pr_status: { pr: 25, state: 'OPEN', checks: [] } },
    'MG-6': { state: 'done', result: { pr: 26 }, merged_at: at(2), pr_status: { pr: 26, state: 'OPEN', checks: [] } },
    'MG-7': { state: 'done', result: { pr: 27 }, pr_status: { pr: 27, state: 'OPEN', checks: [] } },
    'MG-8': { state: 'done', result: { pr: 28 }, merged_at: at(2), pr_status: { pr: 18, state: 'MERGED', checks: [] } },
    // DS-899: merges the ticket records itself (queue.mjs merged), for its PR and for an earlier one.
    'MG-9': { state: 'done', result: { pr: 29 }, merged_at: at(2), merge: { by: 'merge-driver acme__merges', pr: 29, head_sha: 'abcdef0123456789abcdef0123456789abcdef01', base: 'main', at: at(2) } },
    'MG-10': { state: 'done', result: { pr: 21 }, merged_at: at(2), merge: { by: 'merge-driver acme__merges', pr: 20, head_sha: 'abcdef0123456789abcdef0123456789abcdef01', base: 'main', at: at(3) } },
  } } } });
  const sha = 'abcdef0123456789abcdef0123456789abcdef01';
  const ev = (pr, event, by, h, repo = 'Acme/Merges') => JSON.stringify({ at: at(h), repo, pr: String(pr), sha, by, event });
  mkdirSync(join(W937.env.HOME, '.desk-autopilot'), { recursive: true });
  writeFileSync(join(W937.env.HOME, '.desk-autopilot', 'merges.jsonl'), `${[
    ev(21, 'claim', 'merge-driver acme__merges', 24), ev(21, 'merged', 'merge-driver acme__merges', 2.1),
    ev(22, 'claim', 'session s-1', 3), ev(22, 'armed', 'session s-1', 3),
    ev(23, 'merged', 'merge-driver acme__other', 2, 'acme/other'),
    ev(27, 'armed', 'session s-2', 3), ev(27, 'failed', 'session s-2', 2.5),
  ].join('\n')}\n`);
  const mergeLine = (key, env = W937.env) => lines(spawnSync('node', [BIN, '--plain', 'merges', 'show', key], { encoding: 'utf8', env, cwd: W937.T }).stdout).find((l) => l.startsWith('Merge ')) ?? null;
  t('DS-937 AC1 a merged entry: the page names who merged the PR and at which head, the log\'s repo matched whatever its case',
    mergeLine('MG-1'), 'Merge     #21 merged by merge-driver acme__merges at abcdef012345');
  t('DS-937 AC3 an armed-only entry reads as armed, by whom and at which head, not merged',
    mergeLine('MG-2'), 'Merge     #22 auto-merge armed by session s-1 at abcdef012345');
  t('DS-937 AC2 a merged PR with no entry for its repo says it was merged outside desk',
    mergeLine('MG-3'), 'Merge     #23 merged outside desk: the merge log has no entry for it');
  t('DS-937 a PR merged before the log\'s first entry is not called outside desk',
    mergeLine('MG-4'), 'Merge     #24 merged before desk kept a merge log, so who merged it is not recorded');
  t('DS-937 an open PR with no entry has no Merge line', mergeLine('MG-5'), null);
  t('DS-937 a requeued ticket\'s earlier merge time does not read its open PR as merged', mergeLine('MG-6'), null);
  t('DS-937 nor while its recorded status is still the earlier PR\'s', mergeLine('MG-8'), null);
  t('DS-937 auto-merge its armer records failed is no longer shown as armed', mergeLine('MG-7'), null);
  t('DS-937 a merge log that cannot be read says so, and the page still shows',
    mergeLine('MG-1', { ...W937.env, DESK_MERGE_LOG: W937.T }), 'Merge     the merge log could not be read (EISDIR)');
  t('DS-899 AC1 a merge the ticket records names its PR, the head it merged at, the base and the merger',
    mergeLine('MG-9'), 'Merge     #29 merged by merge-driver acme__merges at abcdef012345 onto main');
  t('DS-899 AC1 and shows with the merge log unreadable', mergeLine('MG-9', { ...W937.env, DESK_MERGE_LOG: W937.T }), 'Merge     #29 merged by merge-driver acme__merges at abcdef012345 onto main');
  t('DS-899 a recorded merge of an earlier PR is not this PR\'s: the merge log is read', mergeLine('MG-10'), 'Merge     #21 merged by merge-driver acme__merges at abcdef012345');
}

// ---- DS-1618: home counts every batch's workers, and names the test lock queue that holds ready tickets
{
  const running = (...ks) => Object.fromEntries(ks.map((k) => [k, { state: 'running', stage: '3/9' }]));
  const ready = (...ks) => Object.fromEntries(ks.map((k) => [k, { state: 'triaged', open_questions: 0 }]));
  const none = Object.fromEntries(['desk-skills', 'pr-ninja', 'pranicuk', 'forewatt', 'yield-index', 'gygg-platform'].map((n) => [n, null]));
  const L = world({ ...none, voicepa: { port: 3100, conc: '5 / 8', beat: 1, queue: { batch: 'vp', concurrency: 5, tickets: { ...running('VPL-1'), ...ready('VPL-5', 'VPL-6') } } },
    ninja: { port: 3200, conc: '5 / 8', beat: 1, queue: { batch: 'pn', concurrency: 5, tickets: ready('KAN-1') } } });
  // voicepa's batch VPL-1184 last passed 31 minutes ago with three workers running.
  const nq = join(L.env.DESK_HOME, 'repos', 'acme__voicepa', 'batches', 'VPL-1184', 'queue.json'), ns = join(L.env.HOME, '.desk-autopilot', 'acme__voicepa', 'batches', 'VPL-1184');
  mkdirSync(dirname(nq), { recursive: true }); mkdirSync(join(ns, 'orchestrators'), { recursive: true });
  writeFileSync(nq, JSON.stringify({ version: 1, batch: 'VPL-1184', base: 'feat/x', concurrency: 5, tickets: Object.fromEntries(Object.entries(running('VPL-1186', 'VPL-1187', 'VPL-1192')).map(([k, v]) => [k, { key: k, ...v }])) }));
  writeFileSync(join(ns, 'orchestrators', 'q.json'), JSON.stringify({ queue: nq, batch: 'VPL-1184', pid: 1, at: minsAgo(31) }));
  const runCol = (out) => ['voicepa', 'ninja'].map((n) => Number(/(\d+) +\d+ +\d+ +\d+ +\d+ +\d+ /.exec((rowOf(out, n) ?? '').replace(/^ {2}\S+ +.*?(?:ago|now|m) {2,}/, ''))?.[1]));
  const home = () => ({ out: L.run('--plain').out, j: JSON.parse(L.run('--json', 'home').out) });
  const before = home();
  t('DS-1618 AC6 a batch that is not live keeps its running workers in its repo\'s RUN count', runCol(before.out).join(), '4,0');
  t('DS-1618 AC6 and RUN adds up to the header', `${/● (\d+) workers running/.exec(before.out)?.[1]} ${before.j.repos.reduce((a, r) => a + r.running, 0)} ${before.j.machine.running}`, '4 4 4');
  t('DS-1618 a ready ticket nothing holds still starts at the next pass', `${/2 ready with a free slot: they start at the next pass/.test(before.out)} ${/test lock queue/.test(before.out)}`, 'true false');
  const passed = (name, keys, waiting) => writeFileSync(join(L.env.HOME, '.desk-autopilot', `acme__${name}`, 'passes.jsonl'),
    `${JSON.stringify({ at: minsAgo(1), cap: { config: 8, effective: 8, why: null }, held_by: Object.fromEntries(keys.map((k) => [k, 'slots'])), test_lock: keys, test_lock_waiting: waiting })}\n`);
  passed('voicepa', ['VPL-5', 'VPL-6'], true); passed('ninja', ['KAN-1'], true);
  const held = home();
  t('DS-1618 AC7 tickets the last pass held on the test lock queue are said to be, not to start at the next pass',
    `${lines(held.out).some((l) => / voicepa +2 ready, held by the test lock queue: they start as test runs finish\.$/.test(l))} ${/next pass/.test(held.out)}`, 'true false');
  t('DS-1618 AC8 the header\'s room names that hold', / · room for \d+ more · 3 ready held by the test lock queue │ /.test(held.out), true);
  t('DS-1618 AC7 AC8 and so does the JSON', `${held.j.machine.ready_held_test_lock} ${held.j.repos.map((r) => r.workers.ready_test_lock).sort()}`, '3 1,2');
  t('DS-1618 AC7 the ticket\'s own row says so', /VPL-5 .*held by the test lock queue/.test(L.run('--plain', 'voicepa').out), true);
  // Held only because that pass's own starts took the room: the next pass starts it.
  passed('voicepa', ['VPL-5', 'VPL-6'], false); passed('ninja', ['KAN-1'], false);
  t('DS-1618 a ticket no run was waiting ahead of is not', /test lock queue/.test(home().out), false);
}

console.log(fails ? `${fails} FAILED` : 'all desk-q checks passed');
process.exit(fails ? 1 : 0);
