// suite: fix tries: a try that repeats the last one's failure (report, stop, and the person's try after)
// layer: L1
import { ROWS } from '../desk/bin/config-schema.mjs';
import { fixBrief, fixCall, instructionFix, repeatOf, repeatStopMode, REPEAT_STOP } from '../desk/bin/fix-tries.mjs';
import { stuckOf } from '../desk/bin/desk-q-model.mjs';
import { decideFixTries } from '../desk/bin/pass/fix-tries.mjs';
import { matchedUsd } from '../desk/bin/pass/fix-tries-run.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { fixTryQuote } from '../desk/bin/pass/shared.mjs';
import { ownCommitsOnly } from '../desk/bin/undraft.mjs';
import { readFileSync } from 'node:fs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const FIRST = 'a'.repeat(40), HEAD = 'b'.repeat(40), BASE = 'c'.repeat(40), MOVED = 'd'.repeat(40);
const LINE = 'tests/a.test.mjs: expected 2 to equal 3';
const ok = (name) => ({ name, status: 'completed', conclusion: 'success', runId: '1' });
const red = (name, errors, runId = '901') => ({ name, status: 'completed', conclusion: 'failure', runId, errors });
const pr = (checks, o = {}) => ({ pr: 697, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: HEAD, checks, ...o });
// Every red check is a required one: an unlisted check a try did not clear is the person's (UNLISTED_ASK).
const GATE = { required: ['tests', 'Backend tests', 'Lint'], advisory: [] };
// Every check rerun twice and the last rerun's gap over, so the try goes now. The base's tip is BASE, and
// the head holds only the last try's commits, unless `o` says otherwise.
const ctx = (o = {}) => ({ repo: 'acme/widgets', base: 'main', ...GATE, builds: [], premerge: [], stateChecks: [], reruns: () => 2, cooledDown: true, waived: () => false,
  repeatStop: 'report', baseAt: () => ({ base_sha: BASE, merge_base: BASE }), ownOnly: () => true, ...o });
// Each ticket pins the progress-budget lever off, so the machine's own levers row is never read.
const NO_LEVERS = { levers: { set: [] } };
const fresh = { key: 'T-1', fix_tries: [], ...NO_LEVERS };
// The first try, sent at FIRST on the same failure, as the pass records it (fixTryQuote).
const firstTry = (o = {}) => {
  const c = fixCall(fresh, pr([ok('tests'), red('Backend tests', [LINE])], { head: FIRST }), ctx());
  return { try: 1, head: FIRST, kind: 'checks', what: c.fix.what, ...fixTryQuote(c.fix), at: '2026-12-20T10:00:00Z', finished: '2026-12-20T10:30:00Z', ...o };
};
const tk = (tries = [firstTry()], o = {}) => ({ key: 'T-1', branch: 'task/T-1', fix_tries: tries, ...NO_LEVERS, ...o });
const same = pr([ok('tests'), red('Backend tests', [LINE])]);

// What the first try records: the failing lines it was sent at, normalised, and the base's tip.
{
  const f = firstTry();
  t('a red-checks try records the failing lines it was sent at', j(f.seen), j([{ name: 'Backend tests', lines: [LINE] }]));
  t('and the base tip it was sent on', f.base_sha, BASE);
  const off = fixCall(fresh, pr([ok('tests'), red('Backend tests', [LINE])]), ctx({ repeatStop: 'off' }));
  t('at off it records neither, and reads no base', j([off.fix.seen ?? null, off.fix.base_sha ?? null]), j([null, null]));
  const stamped = fixCall(fresh, pr([ok('tests'), red('Backend tests', ['run 2026-12-20T10:00:01Z at 1a2b3c4d5e failed'])]), ctx());
  t('a line is kept normalised, so a timestamp or SHA does not split one failure', stamped.fix.seen[0].lines[0], 'run <time> at <sha> failed');
}

// AC1: report mode queues the try as today, marked as a repeat for the pass to log.
{
  const c = fixCall(tk(), same, ctx());
  t('AC1 report: the try is queued as today', j([c?.call, c?.fix?.kind, c?.fix?.try]), j(['requeue', 'checks', 2]));
  t('AC1 report: it is marked a repeat of try 1, on its check', j([c?.repeat?.prev, c?.repeat?.try, c?.repeat?.checks, c?.repeat?.spent]), j([1, 2, ['Backend tests'], 1]));
  t('AC1 report: with the failing line', j(c?.repeat?.lines), j([{ name: 'Backend tests', line: LINE }]));
}

// AC2: on mode sends no try, and the PR is the person's, naming the check, its lines and the tries spent.
{
  const c = fixCall(tk(), same, ctx({ repeatStop: 'on' }));
  t('AC2 on: no try is queued; the PR is stuck', c?.call, 'stuck');
  t('AC2 on: its reason names the check', c?.why.includes('Backend tests'), true);
  t('AC2 on: its failing lines', c?.why.includes(`failing lines: "Backend tests": "${LINE}"`), true);
  t('AC2 on: and the tries already spent', c?.why.includes('after 1 fix try'), true);
  t('AC2 on: and how to send one more try', c?.why.includes('desk-needs-you resume'), true);
  t('AC2 on: the check is kept by name, so desk-q drops it once green', j(c?.checks?.map((x) => x.name)), j(['Backend tests']));
  // desk-q reads the stuck record the pass writes (fix-tries-run.mjs keeps `repeat` on it).
  const rec = { state: 'done', result: { pr: 697 }, stuck: { why: c.why, pr: 697, head: HEAD, lead: c.lead, checks: c.checks, repeat: c.repeat }, pr_status: { pr: 697, head: HEAD, checks: same.checks } };
  const q = stuckOf(rec, GATE);
  t('AC2 on: desk-q says every failing line and how to send one more try', j([q?.why.includes(`failing lines: "Backend tests": "${LINE}"`), q?.why.includes('desk-needs-you resume'), q?.repeat?.spent]), j([true, true, 1]));
}

// AC1's dollars: every matched start's cost, or null where any was not recorded.
{
  const m = (cost, known = true, carried = []) => ({ start: { cost, known }, carried: carried.map(([c, k = true]) => ({ cost: c, known: k })) });
  t('AC1 dollars: each try and the starts that carried it on', matchedUsd([m(1.5, true, [[0.5]]), m(2.5)]), 4.5);
  t('AC1 dollars: a start with no recorded result makes the sum unknown', matchedUsd([m(1.5), m(0.1, false)]), null);
  t('AC1 dollars: so does a carried start with none', matchedUsd([m(1.5, true, [[0.2, false]])]), null);
  t('AC1 dollars: no try matched is unknown', matchedUsd([]), null);
}

// AC3: the same check failing on other lines is a new failure: queued in every mode.
{
  const other = pr([ok('tests'), red('Backend tests', ['tests/a.test.mjs: expected 3 to equal 4'])]);
  for (const mode of ['off', 'report', 'on']) {
    const c = fixCall(tk(), other, ctx({ repeatStop: mode }));
    t(`AC3 ${mode}: other lines on the same check are queued, unmarked`, j([c?.call, c?.repeat ?? null]), j(['requeue', null]));
  }
  const more = pr([ok('tests'), red('Backend tests', [LINE, 'tests/b.test.mjs: timed out'])]);
  t('AC3 a line more is not the same failure', fixCall(tk(), more, ctx({ repeatStop: 'on' }))?.call, 'requeue');
  const beside = pr([ok('tests'), red('Backend tests', [LINE]), red('Lint', ['src/x.ts: unused'], '902')]);
  t('AC3 another check red beside it is not the same failure', fixCall(tk(), beside, ctx({ repeatStop: 'on' }))?.call, 'requeue');
  t('AC3 a check with no line to compare is never a repeat', fixCall(tk([firstTry({ seen: [{ name: 'Backend tests', lines: [] }] })]), pr([ok('tests'), red('Backend tests', [])]), ctx({ repeatStop: 'on' }))?.call, 'requeue');
}

// AC4: a moved base, a head moved by more than the try's own commits, or a check red on the base: the rule
// is not applied, and the PR goes the way it went before.
{
  const on = (o) => fixCall(tk(), same, ctx({ repeatStop: 'on', ...o }));
  t('AC4 the base moved since the last try: queued', on({ baseAt: () => ({ base_sha: MOVED, merge_base: BASE }) })?.call, 'requeue');
  t('AC4 the base tip unread: queued', on({ baseAt: () => null })?.call, 'requeue');
  t('AC4 a merge moved the head since the last try: queued', on({ ownOnly: () => false })?.call, 'requeue');
  let asked = null;
  on({ ownOnly: (from) => { asked = from; return true; } });
  t('AC4 the head is read from the last try\'s start', asked, FIRST);
  t('AC4 a last try that recorded no base tip is never compared', fixCall(tk([firstTry({ base_sha: undefined })]), same, ctx({ repeatStop: 'on' }))?.call, 'requeue');
  const base = { red: [], unknown: [], mine: [{ name: 'Backend tests', runId: '901' }], notMine: [] };
  t('AC4 repeatOf: a check red on the base too is not compared', repeatOf(tk().fix_tries, { mine: base.mine, checks: same.checks, base: { ...base, red: [{ name: 'Lint' }] }, baseSha: BASE, ownOnly: () => true }), null);
  t('AC4 repeatOf: nor one whose base state is unknown', repeatOf(tk().fix_tries, { mine: base.mine, checks: same.checks, base: { ...base, unknown: [base.mine[0]] }, baseSha: BASE, ownOnly: () => true }), null);
  t('AC4 repeatOf: nor one failing its own tests on a red base', repeatOf(tk().fix_tries, { mine: [{ ...base.mine[0], own: ['a.test'] }], checks: same.checks, base, baseSha: BASE, ownOnly: () => true }), null);
  t('AC4 repeatOf: nor one red on the base too at a step of its own', repeatOf(tk().fix_tries, { mine: [{ ...base.mine[0], own_steps: ['Run tests'] }], checks: same.checks, base, baseSha: BASE, ownOnly: () => true }), null);
  t('AC4 repeatOf: nor under a base red hold at the head', repeatOf(tk().fix_tries, { mine: base.mine, checks: same.checks, held: true, baseSha: BASE, ownOnly: () => true }), null);
  t('AC4 repeatOf: the same failure on a clean base read is one', repeatOf(tk().fix_tries, { mine: base.mine, checks: same.checks, base, baseSha: BASE, ownOnly: () => true })?.prev.try, 1);
  t('AC4 a last try of another kind is not compared', fixCall(tk([{ try: 1, head: FIRST, kind: 'conflict', at: '2026-12-20T10:00:00Z' }]), same, ctx({ repeatStop: 'on' }))?.call, 'requeue');
}

// The head moved only by a try's own commits: one-parent commits on its first-parent line from that try's head.
{
  const git = (chain) => (args) => {
    if (args[0] === 'rev-parse') return { ok: true, out: args[3].replace('^{commit}', '') };
    if (args[0] === 'merge-base') return { ok: true, out: '' };
    if (args[0] === 'rev-list') return { ok: true, out: chain.join('\n') };
    return { ok: false, out: '' };
  };
  t('own commits alone: true', ownCommitsOnly({ from: 'f', head: 'h', base: 'origin/main', git: git(['h g', 'g f']) }), true);
  t('a merge on the way: false', ownCommitsOnly({ from: 'f', head: 'h', base: 'origin/main', git: git(['h g m', 'g f']) }), false);
  t('a head not reached from it: false', ownCommitsOnly({ from: 'f', head: 'h', base: 'origin/main', git: git(['h g', 'g x']) }), false);
}

// AC1 through the pass's decision: one would_stop_repeat line, with the dollars, logged once the try is written.
const READS = { 'conflict-files': null, 'note-conflict': null, 'human-seen': false, feedback: null, 'settle-worked': [], 'fix-commits': [], 'answer-addressed': [], 'check-build': null, 'pr-body': null, 'sweep-redo': null, 'tries-usd': 4.5 };
const WRITES = ['set', 'report', 'out', 'gate-hold', 'external-seen', 'external-wait', 'judge', 'repeat-log'];
function drive(ticket, s, ctxOf, answers = {}, dry = false) {
  const reads = () => ({ ctx: ctxOf, baseMerge: () => false, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false }), comments: () => [], atHead: () => null, posted: () => true });
  const all = { ...READS, reads, apply: 'requeued', ...answers };
  const handlers = Object.fromEntries([...Object.keys(all), ...WRITES].map((type) => [type, (a) => (typeof all[type] === 'function' ? all[type](a) : all[type])]));
  const report = { failed: [] };
  const as = runSteps({ name: 'fix tries', snapshot: () => ({ undrafted: [{ t: ticket, s }], rowErrors: [], dry, base: 'main', reviewer: null, gate: GATE, stateChecks: [], conflictRows: {}, feedbackFirst: true, judgement: 'yes', at: '2026-12-21T09:00:00Z' }), decide: decideFixTries, handlers, report });
  if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
  return as;
}
const outs = (as) => as.filter((a) => a.type === 'out').map((a) => a.line);
const logged = (as) => as.filter((a) => a.type === 'repeat-log').map((a) => a.entry);
{
  const as = drive(tk(), same, ctx());
  const line = outs(as).find((l) => l.includes('would_stop_repeat'));
  t('AC1 the pass says one would_stop_repeat line', outs(as).filter((l) => l.includes('would_stop_repeat')).length, 1);
  t('AC1 naming the ticket, check and try', line?.includes('PR #697 (T-1) still fails "Backend tests"') && line.includes('fix try 2 is sent as before'), true);
  t('AC1 with the dollars spent on the earlier tries', line?.includes('$4.50 spent on the earlier tries'), true);
  const e = logged(as);
  t('AC1 and logs one line', e.length, 1);
  t('AC1 the log line holds the ticket, check, try number and dollars', j([e[0]?.kind, e[0]?.ticket, e[0]?.checks, e[0]?.try, e[0]?.usd]), j(['would_stop_repeat', 'T-1', ['Backend tests'], 2, 4.5]));
  t('AC1 the try itself is applied as today', as.filter((a) => a.type === 'apply')[0]?.call.call, 'requeue');
  const unsent = drive(tk(), same, ctx(), { apply: undefined });
  t('AC1 a try the pass did not write logs nothing, so the next pass logs it once', logged(unsent).length, 0);
  const unpriced = drive(tk(), same, ctx(), { 'tries-usd': null });
  t('AC1 dollars not recorded are said so', outs(unpriced).some((l) => l.includes('the earlier tries\' dollars were not recorded')), true);
  const dry = drive(tk(), same, ctx(), {}, true);
  t('AC1 a dry run says it and logs nothing', j([outs(dry).some((l) => l.startsWith('fix tries: would_stop_repeat (dry run)')), logged(dry).length]), j([true, 0]));
  t('AC3 another failure logs nothing', logged(drive(tk(), pr([ok('tests'), red('Backend tests', ['other'])]), ctx())).length, 0);
}
{
  const as = drive(tk(), same, ctx({ repeatStop: 'on' }), { apply: undefined });
  t('AC2 on: the stuck call goes to apply, which puts it to the person', as.filter((a) => a.type === 'apply')[0]?.call.call, 'stuck');
  t('AC2 on: logged once as stop_repeat', j(logged(as).map((e) => e.kind)), j(['stop_repeat']));
  const c = as.filter((a) => a.type === 'apply')[0].call;
  const again = drive(tk([firstTry()], { stuck: { why: c.why, pr: 697, head: HEAD } }), same, ctx({ repeatStop: 'on' }), { apply: undefined });
  t('AC2 on: the next pass at the same head logs it no more', logged(again).length, 0);
}

// AC6: the person's instruction on the stopped PR (desk-needs-you resume) is one more try with it in its
// brief, and a stop no longer reads the try before it once that try is the last.
{
  const stopped = tk([firstTry(), { ...firstTry(), try: 2, head: 'e'.repeat(40) }]);
  const fix = instructionFix(stopped, { pr: 697, head: HEAD, ready: true, answer: 'Mock the clock in a.test.mjs; the fixture date is wrong' });
  t('AC6 the instruction is a try', j([fix.kind, fix.pr, fix.head === HEAD]), j(['instruction', 697, true]));
  t('AC6 with the instruction in its brief', fixBrief({ ...stopped, fix }).includes('Mock the clock in a.test.mjs; the fixture date is wrong'), true);
  const after = tk([firstTry(), { try: 2, head: FIRST, kind: 'instruction', what: 'your instruction', at: '2026-12-21T10:00:00Z' }]);
  t('AC6 once it ran, no repeat is read against it', fixCall(after, same, ctx({ repeatStop: 'on' }))?.repeat ?? null, null);
}

// AC5: the row, and its default for a new install.
{
  const row = ROWS.find((r) => r.id === REPEAT_STOP);
  t('AC5 the row is §3b "Stop a repeated fix try"', j([row?.section, row?.label]), j(['3b', 'Stop a repeated fix try']));
  t('AC5 it defaults to report', row?.default, 'report');
  const md = readFileSync(new URL('../desk-config.md', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('| Stop a repeated fix try |'));
  t('AC5 /desk-setup recommends report', md?.split('|')[2].trim(), '`report`');
  t('AC5 and says to run the comparison before on', md?.includes('run `report` for 14 days and compare'), true);
  t('AC5 unset reads as report', repeatStopMode(undefined), 'report');
  t('AC5 a value that is not a mode reads as report', repeatStopMode('maybe'), 'report');
  t('AC5 on is read as written', repeatStopMode(' On '), 'on');
}

if (fails) { console.log(`${fails} check(s) failed`); process.exit(1); }
console.log('all checks passed');
