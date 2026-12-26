// suite: budget replay (past tickets replayed under the progress budget, and the no-worse decision)
// layer: L1
// covers: desk/bin/budget-replay.mjs desk/bin/fix-tries.mjs desk/bin/desk-env.mjs desk/bin/gh-budget.mjs
// A fixture queue archive holds tickets whose recorded fix tries the new rules would continue, escalate
// or park, and a review-misses.jsonl row one parked finding matches. The record-only replay reads them
// with no model call; the no-worse decision is checked measure by measure; the lever is turned on in a
// scratch config only. Scratch folders only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asRecorded, callReplayLines, collectTickets, escalationBrief, escalationId, escapedIn, holdsCall, judgePrompt, measures, mutationSites, noWorse, openIds, parseArgs, parseCallArgs, readCallLog, readMisses, renderReport, replayCalls, replayTicket, runEscalation as heldEscalation } from '../desk/bin/budget-replay.mjs';
import { addRepoLever, repoConfigValues } from '../desk/bin/desk-env.mjs';
import { scratch } from './scratch.mjs';
import { registerHooks } from 'node:module';

// Only the test-specific module instance simulates qualification, and its calls below inject an offline runner.
const fixtureUrl = new URL('../desk/bin/budget-replay.mjs?offline', import.meta.url).href;
const policyUrl = new URL('../desk/bin/worker-policy.mjs', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context);
  if (context.parentURL === fixtureUrl && result.url === policyUrl) return { url: 'data:text/javascript,export const claudeHold=()=>null', shortCircuit: true };
  return result;
} });
const { runEscalation, runReplay } = await import(fixtureUrl);
hook.deregister();

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const dir = scratch('budget-replay-test-');
const P1 = (text) => ({ sev: 'P1', text });
const F_A = P1('`parseRow` drops the trailing note when the cell has two spans desk/bin/x.mjs:10');
const F_B = P1('`writeCache` never flushes the temp file before rename desk/bin/y.mjs:20');
const review = (n, head, findings, extra = {}) => ({ try: n, head, kind: 'review', what: 'review not clean', findings, at: `2026-11-0${n}T00:00:00Z`, finished: `2026-11-0${n}T01:00:00Z`, ...extra });
const checks = (n, head, names) => ({ try: n, head, kind: 'checks', what: `red: ${names.join(', ')}`, checks: names, at: `2026-11-0${n}T00:00:00Z`, finished: `2026-11-0${n}T00:30:00Z` });
const merged = (key, pr, fix_tries, extra = {}) => ({ key, state: 'done', result: { pr }, added_at: '2026-11-01T00:00:00Z', merged_at: '2026-11-03T00:00:00Z', pr_status: { pr, state: 'MERGED' }, fix_tries, ...extra });

// T-1: two review tries, each clearing a finding: progress both times, merged. Continued.
// T-2: a stalled review, T-3: stalled red checks, T-4: a repeated finding matching a review miss.
// Each parks before the second try while model escalation is held.
// T-5: a capture try only: no counted try, so not collected.
const T = {
  'T-1': merged('T-1', 101, [review(1, 'a1', [F_A, F_B]), review(2, 'a2', [F_B])]),
  'T-2': merged('T-2', 102, [review(1, 'b1', [F_A]), review(2, 'b2', [F_A])]),
  'T-3': { key: 'T-3', state: 'done', result: { pr: 103 }, added_at: '2026-11-01T00:00:00Z', pr_status: { pr: 103, state: 'CLOSED' },
    stuck: { why: 'still red after 4 fix tries' }, fix_tries: [checks(1, 'c1', ['unit']), checks(2, 'c2', ['unit']), checks(3, 'c3', ['unit']), checks(4, 'c4', ['unit'])] },
  'T-4': merged('T-4', 104, [review(1, 'd1', [F_B]), review(2, 'd2', [F_B]), review(3, 'd3', [F_B]), review(4, 'd4', [F_B])]),
  'T-5': merged('T-5', 105, [{ try: 1, head: 'e1', kind: 'capture', what: 'screenshots' }]),
};
const archive = join(dir, 'queue.archive.json');
writeFileSync(archive, JSON.stringify({ tickets: T }));
const missesFile = join(dir, 'review-misses.jsonl');
writeFileSync(missesFile, `${JSON.stringify({ key: 'T-4', pr: 104, recorded: 'x', misses: [{ head: 'd4', kind: 'error-handling', text: '`writeCache` never flushes the temp file before rename, so a crash loses it' }] })}\nnot json\n${JSON.stringify({ key: 'T-9', pr: 109, unread: true })}\n`);

// ---- AC1: the record-only replay ----
const { tickets, unread } = collectTickets([archive, join(dir, 'missing.json')]);
t('AC1 every archived ticket with a counted fix try is collected; a capture-only one is not', tickets.map((x) => x.key), ['T-1', 'T-2', 'T-3', 'T-4']);
t('AC1 an archive that cannot be read is named', unread, [join(dir, 'missing.json')]);
t('AC1 a red-check try with no failing recorded reads as failing the checks it was sent for', asRecorded(checks(1, 'h', ['unit', 'lint'])).failing, ['unit', 'lint']);
t('AC1 its what is read where it kept no checks', asRecorded({ kind: 'checks', what: 'red: unit, e2e; and more' }).failing, ['unit', 'e2e']);
const rows = Object.fromEntries(tickets.map((x) => [x.key, replayTicket(x)]));
const pick = (r) => ({ verdict: r.verdict, tries: r.tries, parked: r.parked, at: r.at, steps: r.escalations.map((e) => e.step) });
t('AC1 T-1: every try made progress, so the new rules continue', pick(rows['T-1']), { verdict: 'continued', tries: 2, parked: false, at: null, steps: [] });
t('AC1 T-2: the stalled review parks without scheduling model escalation', pick(rows['T-2']), { verdict: 'parked', tries: 1, parked: true, at: 1, steps: [] });
t('AC1 T-3: red checks with no progress park before the second try', pick(rows['T-3']), { verdict: 'parked', tries: 1, parked: true, at: 1, steps: [] });
t('AC1 T-3: the park says why', /made no progress, and no escalation step is left/.test(rows['T-3'].why), true);
t('AC1 T-4: parked before its second try, the finding it stopped chasing kept', [pick(rows['T-4']), rows['T-4'].dropped.map((f) => f.text)], [{ verdict: 'parked', tries: 1, parked: true, at: 1, steps: [] }, [F_B.text]]);
t('AC1 the old rules\' side: tries and parks as recorded', Object.values(rows).map((r) => [r.old.tries, r.old.parked]), [[2, false], [2, false], [4, true], [4, false]]);

// An unmerged ticket whose last try made progress would have had another try past the record.
const beyond = replayTicket({ key: 'T-6', result: { pr: 106 }, added_at: '2026-11-01T00:00:00Z', stuck: { why: 'still red after 2 fix tries' },
  fix_tries: [checks(1, 'f1', ['unit', 'lint']), checks(2, 'f2', ['unit'])] });
t('AC1 a stuck ticket whose tries still made progress goes past the record, counted as parked', [beyond.verdict, beyond.beyond, beyond.parked], ['continued', true, true]);

// A park the person answered: the try they sent cleared `stuck`, and the PR merged after it.
const answered = replayTicket(merged('T-8', 108, [review(1, 'h1', [F_A]), review(2, 'h2', [F_A]), review(3, 'h3', [F_A], { person: true })]));
t('AC1 the old rules parked a merged ticket the person sent a try for, its findings kept', [answered.old.parked, answered.old.findings.map((f) => f.text)], [true, [F_A.text]]);

// Two conflict tries at one head: the budget's conflict call (fix-tries.mjs conflictStall) takes the rebuild step.
const conflict = (n, head) => ({ try: n, head, kind: 'conflict', what: 'conflicts with main', base: 'main', at: `2026-11-0${n}T00:00:00Z`, finished: `2026-11-0${n}T00:20:00Z` });
const conflictTicket = merged('T-7', 107, [conflict(1, 'g1'), conflict(2, 'g1')]);
const rebuilt = replayTicket(conflictTicket);
t('AC1 a conflict try at the head the last one left takes the rebuild step', [rebuilt.verdict, rebuilt.escalations.map((e) => [e.at, e.step, e.made])], ['escalated', [[1, 'rebuild', '2026-11-02T00:00:00Z']]]);

// ---- AC3: the measures, and escaped bugs from review-misses.jsonl ----
const misses = readMisses([missesFile]);
t('AC3 review-misses rows with misses are read; a torn line and an unread row are not', misses.map((m) => m.key), ['T-4']);
t('AC1 a rebuild keeps the head, kind and recorded duration of the try it replaces', (({ at, step, kind, head, duration }) => ({ at, step, kind, head, duration }))(rebuilt.escalations[0]), { at: 1, step: 'rebuild', kind: 'conflict', head: 'g1', duration: 1200000 });
const list = Object.values(rows);
const m = measures(list, misses);
t('AC3 park rate, old and new', [m.old.parks, m.new.parks, m.n], [1, 3, 4]);
t('AC3 tries per ticket, mean', [m.old.tries, m.new.tries], [3, 1.25]);
t('AC3 time to merge is compared on the tickets both rules merge', [m.ttmOver, m.old.ttm, m.new.ttm], [1, 172800000, 172800000]);
t('AC3 a finding the new rules stopped chasing that a review miss names is an escaped bug', [m.old.escaped, m.new.escaped], [0, 1]);
const withRebuild = [...list, rebuilt];
const ran = { 'T-7.1.rebuild': { ok: true, progress: true, said: 'rebuilt', seconds: 600 } };
t('AC3 a replayed escalation takes its own duration in the time to merge', measures(withRebuild, misses, ran).new.ttm, 172800000 - 600000 / 2);
const stalled = measures(withRebuild, misses, { 'T-7.1.rebuild': { ok: true, progress: false, said: 'no change', seconds: 600 } });
t('AC2 a replayed escalation that made no progress parks its ticket under the new rules, after its try', [stalled.new.parks, stalled.new.tries, stalled.ttmOver], [4, 1.4, 1]);
t('AC3 every escalation without a judged replay is counted', [measures(withRebuild, misses).unjudged, measures(withRebuild, misses, ran).unjudged], [1, 0]);
t('AC3 a review miss matches only its own repo\'s ticket, by key or PR', [escapedIn([F_B], { key: 'T-4', pr: 104, repo: 'o__a' }, misses).length, escapedIn([F_B], { key: 'X-1', pr: 104, repo: null }, misses).length, escapedIn([F_B], { key: 'X-1', pr: 104, repo: 'o__b' }, misses).length], [0, 1, 0]);
t('AC2 an escalation\'s id carries its repo', [escalationId({ key: 'T-2', repo: 'o__a' }, { at: 1, step: 'fable' }), escalationId({ key: 'T-2', repo: null }, { at: 1, step: 'fable' })], ['o__a.T-2.1.fable', 'T-2.1.fable']);

// ---- AC4: the no-worse decision ----
const side = (rate, ttm, escaped) => ({ rate, ttm, escaped });
t('AC4 no worse on all three: on', noWorse({ old: side(0.5, 10, 1), new: side(0.5, 10, 1) }), { ok: true, worse: [] });
t('AC4 better on all three: on', noWorse({ old: side(0.5, 10, 1), new: side(0.25, 8, 0) }), { ok: true, worse: [] });
t('AC4 a higher park rate: off, named', noWorse({ old: side(0.25, 10, 1), new: side(0.5, 10, 1) }), { ok: false, worse: ['park rate'] });
t('AC4 a slower merge: off, named', noWorse({ old: side(0.5, 10, 1), new: side(0.5, 11, 1) }), { ok: false, worse: ['time to merge'] });
t('AC4 more escaped bugs: off, named', noWorse({ old: side(0.5, 10, 0), new: side(0.5, 10, 1) }), { ok: false, worse: ['escaped bugs'] });
t('AC4 no ticket merged under both: time to merge is not worse', noWorse({ old: side(0.5, null, 0), new: side(0.5, null, 0) }), { ok: true, worse: [] });
t('AC4 no ticket replayed: off, and says so', noWorse({ n: 0, unjudged: 0, old: side(0, null, 0), new: side(0, null, 0) }), { ok: false, worse: [], why: 'no archived ticket with a fix try was read' });
t('AC4 an escalation not replayed and judged: off, and says so', noWorse({ n: 4, unjudged: 1, old: side(0.5, 10, 1), new: side(0.25, 8, 0) }).why, '1 escalation(s) the new rules make were not replayed and judged (run with --escalate)');
t('AC4 the fixture is worse on park rate and escaped bugs', noWorse(m), { ok: false, worse: ['park rate', 'escaped bugs'] });

const report = renderReport({ rows: list, m, decision: noWorse(m), sources: [archive] });
t('AC3 the report has the three measures for both rules', ['| Park rate | 1 of 4 (25%) | 3 of 4 (75%) |', '| Time to merge, median over the 1 ticket(s) both merge | 48.0 h | 48.0 h |', '| Escaped bugs (stopped-chasing findings in review-misses.jsonl) | 0 | 1 |'].every((l) => report.includes(l)), true);
t('AC4 a report with escalations not replayed keeps the lever off and says why', renderReport({ rows: withRebuild, m: measures(withRebuild, misses), decision: noWorse(measures(withRebuild, misses)) }).includes('The progress-budget lever stays off: 1 escalation(s) the new rules make were not replayed and judged (run with --escalate).'), true);
t('AC4 a worse report keeps the lever off and names the measure', renderReport({ rows: list, m, decision: { ok: false, worse: ['park rate', 'escaped bugs'] }, sources: [archive] }).includes('The progress-budget lever stays off: the new rules are worse on park rate and escaped bugs.'), true);
t('AC2 an escalation not replayed says so', renderReport({ rows: withRebuild, m: measures(withRebuild, misses), decision: noWorse(measures(withRebuild, misses)) }).includes('- T-7 (PR #107) try 2: escalated:'), true);

// ---- AC4: turning the lever on in a repo's config ----
const root = join(dir, 'config');
const config = (slug, cell) => { mkdirSync(join(root, 'repos', slug), { recursive: true }); writeFileSync(join(root, 'repos', slug, 'config.md'), `# desk config\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | ${cell} |\n`); };
config('o__a', '`codex` `wrappers` (kept on)');
config('o__b', '`none`');
const a = addRepoLever('o__a', 'progress-budget', root);
t('AC4 the lever is added beside the levers already named, the note kept', [a.changed, readFileSync(join(root, 'repos/o__a/config.md'), 'utf8').includes('| Phase 0 levers | `none` | `codex` `wrappers` `progress-budget` (kept on) |')], [true, true]);
t('AC4 the row reads it on', repoConfigValues('o__a', 'levers', root), ['codex', 'wrappers', 'progress-budget']);
t('AC4 a lone none is replaced', [addRepoLever('o__b', 'progress-budget', root).now, repoConfigValues('o__b', 'levers', root)], [['progress-budget'], ['progress-budget']]);
t('AC4 a lever already on changes nothing', addRepoLever('o__a', 'progress-budget', root).changed, false);

// --apply through runReplay, with a better record: the lever goes on in each repo with a replayed ticket,
// and is logged; a repo whose archive held no fix-try ticket is left as it was.
const good = join(dir, 'good'), idle = join(dir, 'idle');
mkdirSync(good, { recursive: true });
mkdirSync(idle, { recursive: true });
writeFileSync(join(good, 'queue.archive.json'), JSON.stringify({ tickets: { 'T-1': T['T-1'], 'T-7': conflictTicket } }));
writeFileSync(join(idle, 'queue.archive.json'), JSON.stringify({ tickets: { 'T-5': T['T-5'] } }));
const state = join(dir, 'state-c');
config('o__c', '`none`');
config('o__d', '`none`');
process.env.DESK_CONFIG_ROOT = root;
const repoOf = (f) => (f === join(good, 'queue.archive.json') ? { slug: 'o__c', root: '/repo-c' } : f === join(idle, 'queue.archive.json') ? { slug: 'o__d', root: '/repo-d' } : null);
const inputs = async () => ({ repoOf, stateOf: () => state, archives: [], misses: [] });
const judged = (cmd, args) => (cmd === 'git' && args[0] === 'diff' ? { status: 1 } : cmd === 'claude' ? { status: 0, stdout: JSON.stringify({ type: 'result', result: args.includes('opus') ? 'OPEN: none' : 'done' }) } : { status: 0, stdout: 'abc123\n', stderr: '' });
const out = join(dir, 'out');
const held = await runReplay(parseArgs(['--out', join(dir, 'out-held'), '--archive', join(good, 'queue.archive.json'), '--misses', missesFile, '--apply']), { inputs });
t('AC4 --apply with escalations not replayed changes no config', [held.run.decision.ok, held.run.applied, repoConfigValues('o__c', 'levers', root)], [false, null, ['none']]);
const r = await runReplay(parseArgs(['--out', out, '--archive', join(good, 'queue.archive.json'), '--archive', join(idle, 'queue.archive.json'), '--misses', missesFile, '--escalate', '--apply']), { inputs, run: judged });
t('AC4 a no-worse record turns the lever on in the repo with a replayed ticket, and only there', [r.run.decision.ok, r.run.applied.map((x) => [x.slug, x.changed]), repoConfigValues('o__c', 'levers', root), repoConfigValues('o__d', 'levers', root)], [true, [['o__c', true]], ['progress-budget'], ['none']]);
t('AC4 the report says the lever was turned on', r.text.includes('The progress-budget lever is turned on in o__c'), true);
t('AC4 the change is logged in the repo\'s decision log', readFileSync(join(state, 'decisions.jsonl'), 'utf8').includes('"question":"Is progress-budget on in o__c?"'), true);
t('AC4 the report and every row are written', [readFileSync(join(out, 'budget-replay.md'), 'utf8') === r.text, JSON.parse(readFileSync(join(out, 'budget-replay.json'), 'utf8')).rows.length], [true, 2]);
t('AC2 each replay is kept under the repo\'s id, and a later run reuses it without --escalate', [JSON.parse(readFileSync(join(out, 'escalations', 'o__c.T-7.1.rebuild.json'), 'utf8')).ok,
  (await runReplay(parseArgs(['--out', out, '--archive', join(good, 'queue.archive.json'), '--misses', missesFile]), { inputs, run: () => { throw new Error('no call'); } })).run.measures.unjudged], [true, 0]);

// ---- AC2: a replayed escalation, with git and claude stubbed ----
const calls = [];
const plain = [];
const stub = (cmd, args, opts) => {
  if (cmd === 'claude') plain.push(opts.env?.CLAUDE_CODE_DISABLE_FILE_MENTIONS);
  calls.push([cmd, ...args].join(' '));
  // The judge and the worker both run on Opus; only the worker is given an effort.
  if (cmd === 'claude' && args[args.indexOf('--model') + 1] === 'opus' && !args.includes('--effort')) return { status: 0, stdout: JSON.stringify({ type: 'result', result: 'OPEN: none', total_cost_usd: 0.5 }) };
  if (cmd === 'claude') return { status: 0, stdout: JSON.stringify({ type: 'result', result: 'done', total_cost_usd: 2 }) };
  return { status: 0, stdout: 'a diagnosis', stderr: '' };
};
let clock = 0;
// Historical escalation records can still be described and replay plumbing tested with stubs.
const e = { at: 1, sent: 2, step: 'fable', kind: 'review', head: 'b2', findings: [F_A], pr: 102, duration: 3600000 };
t('DS-1856 the real replay adapter is held before git or Claude starts', /fixed non-Fable model cannot be verified/.test(heldEscalation(rows['T-2'], e, '/repo').why), true);
const got = runEscalation(rows['T-2'], e, '/repo', { run: stub, now: () => (clock += 60000) });
t('an @path in the worker\'s and the judge\'s prompt stays text', plain, ['1', '1']);
t('AC2 a replayed Fable step made progress when the judge leaves nothing open', [got.ok, got.progress, got.cost], [true, true, 2.5]);
t('AC2 it runs on a detached checkout of the recorded head, and is never pushed', [calls.some((c) => /^git worktree add --detach \S+ b2$/.test(c)), calls.some((c) => /\bgit push\b/.test(c) && !c.includes('disallowedTools')), calls.some((c) => c.startsWith('git worktree remove --force'))], [true, false, true]);
t('AC2 its worker runs on Opus at high effort, git push and gh denied', calls.some((c) => c.startsWith('claude -p') && c.includes('--model opus --effort high') && c.includes('Bash(git push:*)') && c.includes('Bash(gh:*)')), true);
t('AC2 the brief says push nothing', escalationBrief(rows['T-2'], e).includes('Push nothing, open no PR'), true);
t('AC2 the judge is asked about each finding', judgePrompt(e, 'b2').includes(`F1: P1: ${F_A.text}`), true);
t('AC2 the judge\'s reply is read', [openIds('x\nOPEN: F1, C2\n'), openIds('OPEN: none'), openIds('no line')], [['F1', 'C2'], [], null]);

// A rebuild starts from the base as it stood when the try was made, never today's, and made progress
// where it committed a change there.
const rcalls = [];
const rstub = (changed) => (cmd, args) => {
  rcalls.push([cmd, ...args].join(' '));
  if (cmd === 'git' && args[0] === 'rev-list') return { status: 0, stdout: 'base0\n' };
  if (cmd === 'git' && args[0] === 'diff') return { status: changed ? 1 : 0, stdout: '' };
  if (cmd === 'claude') return { status: 0, stdout: JSON.stringify({ type: 'result', result: 'done' }) };
  return { status: 0, stdout: '', stderr: '' };
};
const re = rebuilt.escalations[0];
const rgot = runEscalation(rebuilt, re, '/repo', { run: rstub(true) });
t('AC2 a rebuild checks out the base as it stood before the try', [rcalls.includes('git rev-list -1 --first-parent --before=2026-11-02T00:00:00Z origin/main'), rcalls.some((c) => /^git worktree add --detach \S+ base0$/.test(c))], [true, true]);
t('AC2 a rebuild that committed a change made progress, with no judge', [rgot.ok, rgot.progress, rcalls.filter((c) => c.startsWith('claude')).length], [true, true, 1]);
t('AC2 a rebuild that changed nothing made none', runEscalation(rebuilt, re, '/repo', { run: rstub(false) }).progress, false);
t('AC2 a recorded base_sha is the rebuild\'s start', (rcalls.length = 0, runEscalation(rebuilt, { ...re, base_sha: 'sha9' }, '/repo', { run: rstub(true) }), [rcalls.some((c) => c.startsWith('git rev-list')), rcalls.some((c) => /^git worktree add --detach \S+ sha9$/.test(c))]), [false, true]);
t('AC2 a clean rebuild\'s brief carries the ticket, or says where to take its intent from', [escalationBrief(rows['T-3'], { ...re, step: 'clean', kind: 'checks' }, { from: 'base0', ticket: '## Acceptance criteria\n- AC1: unit passes' }).includes('> - AC1: unit passes'),
  escalationBrief(rows['T-3'], { ...re, step: 'clean', kind: 'checks' }, { from: 'base0' }).includes("The ticket's text could not be read here")], [true, true]);

// ---- DS-1394 AC7: a refusal episode from the gh call log, replayed under the refusal hold -------------
// A call log shaped as the 2026-12-06 00:51 episode reads (DS-1394): a pass reading 25 open PRs' status one
// by one, every 5 minutes, each read after the third refused; the merge driver's list every 120 seconds,
// refused; a worker's comment and a merge (writes); the person's own read; and the mirror's calls on its App
// installation, which another counter serves. Written as the log was then, with no `refused` or `read`
// field: the refusal is found from --refused-at, as budget.log dates it.
{
  const ID = 'login octo';
  const at0 = Date.parse('2026-12-06T00:51:00Z');
  const rec = (ms, f) => ({ at: new Date(ms).toISOString(), repo: 'acme/widgets', identity: ID, api: 'graphql', exit: 1, counted: true, ...f });
  const log = [];
  for (let p = 0; p < 15; p++) {
    for (let i = 0; i < 25; i++) log.push(rec(at0 + p * 300000 + i * 2000, { caller: 'pass.mjs', role: 'background', cmd: 'pr view', exit: p === 0 && i < 2 ? 0 : 1 }));
  }
  for (let s = 10; s < 75 * 60; s += 120) log.push(rec(at0 + s * 1000, { caller: 'merge-driver.sh', role: 'background', cmd: 'pr list' }));
  for (let s = 5; s < 75 * 60; s += 60) log.push(rec(at0 + s * 1000, { caller: 'mirror.mjs', role: 'mirror', identity: 'app installation', cmd: 'api graphql', exit: 0 }));
  log.push(rec(at0 + 240000, { caller: 'claude', role: 'worker', cmd: 'pr comment', exit: 0 }));
  log.push(rec(at0 + 600000, { caller: 'merge-driver.sh', role: 'background', cmd: 'pr merge', exit: 0 }));
  log.push(rec(at0 + 540000, { caller: 'zsh', role: 'interactive', cmd: 'pr view' }));
  // Out of time order, with a torn line: the replay sorts what it reads and skips what does not parse.
  const file = join(dir, 'gh-calls-2026-12-06.jsonl');
  writeFileSync(file, `${[...log].reverse().map((r) => JSON.stringify(r)).join('\n')}\nnot json\n`);
  const records = readCallLog([file], { from: '2026-12-06T00:50:00Z', to: '2026-12-06T02:30:00Z' });
  const x = replayCalls(records, { refusedAt: '2026-12-06T00:51:00Z' });
  t('DS-1394 AC7 the first refusal is the pass\'s third read', [x.refusal?.at, x.refusal?.caller, x.identity], ['2026-12-06T00:51:04.000Z', 'pass.mjs', ID]);
  t('DS-1394 AC7 the hold runs to the next :05 plus the whole jitter, as the log holds no reset', new Date(x.until).toISOString(), '2026-12-06T01:06:00.000Z');
  // 22 more reads in that pass and 25 in each of the next two, 8 driver lists, two writes and the person's read.
  t('DS-1394 AC7 the log sent 83 calls after it before the hold would end; at most 10 still go under the hold', [x.after.length, x.sent.length <= 10], [83, true]);
  t('DS-1394 AC7 the ones still sent are the writes and the person\'s own read', x.sent.map((r) => `${r.caller} ${r.cmd}`).sort(), ['claude pr comment', 'merge-driver.sh pr merge', 'zsh pr view']);
  t('DS-1394 AC7 the mirror\'s calls on its own installation are not the refused counter\'s', x.after.some((r) => r.role === 'mirror'), false);
  const marked = replayCalls(records.map((r, i) => (i === records.indexOf(x.refusal) ? { ...r, refused: true } : r)));
  t('DS-1394 a log that marks the refusal needs no --refused-at', marked.refusal?.at, x.refusal.at);
  t('DS-1394 a recorded read flag wins over the command', [holdsCall({ role: 'background', cmd: 'api graphql', read: true }), holdsCall({ role: 'background', cmd: 'api graphql' }), holdsCall({ role: 'worker', cmd: 'pr view', read: false })], [true, false, false]);
  t('DS-1394 the replay holds what the wrapper holds: api rate_limit, the mirror\'s and the person\'s reads go out', [holdsCall({ role: 'background', cmd: 'api rate_limit', read: true }), holdsCall({ role: 'worker', cmd: 'api rate_limit' }), holdsCall({ role: 'mirror', cmd: 'pr view', read: true }), holdsCall({ role: 'interactive', cmd: 'pr view' }), holdsCall({ role: 'worker', cmd: 'pr view' })], [false, false, false, false, true]);
  t('DS-1394 no refusal: nothing to replay, and the report says so', [replayCalls(records.filter((r) => r.exit === 0)).refusal, /No refusal/.test(callReplayLines(replayCalls([]))[0])], [null, true]);
  t('DS-1394 the report names the counts', callReplayLines(x).some((l) => l === `Calls still sent under the hold (writes, and the mirror's and the person's own): ${x.sent.length}`), true);
  // The 2026-12-06 replay still sent 243 calls: a pass's `gh auth status` every pass, `api rate_limit`
  // (free), and `api graphql` logged with no query or read field. The first is held now; the others are
  // counted apart, the GraphQL ones judged from their caller's own source.
  const more = [
    ...Array.from({ length: 6 }, (_, k) => rec(at0 + 30000 + k * 120000, { caller: 'pass.mjs', role: 'background', cmd: 'auth status', api: 'rest', exit: 0 })),
    ...Array.from({ length: 4 }, (_, k) => rec(at0 + 31000 + k * 120000, { caller: 'pass.mjs', role: 'background', cmd: 'api rate_limit', api: 'rest', exit: 0 })),
    ...Array.from({ length: 5 }, (_, k) => rec(at0 + 32000 + k * 120000, { caller: 'pass.mjs', role: 'background', cmd: 'api graphql' })),
    ...Array.from({ length: 2 }, (_, k) => rec(at0 + 33000 + k * 120000, { caller: 'merge-driver.sh', role: 'background', cmd: 'api graphql' })),
    ...Array.from({ length: 3 }, (_, k) => rec(at0 + 34000 + k * 120000, { caller: 'pr-watch.mjs', role: 'worker', cmd: 'api graphql' })),
    rec(at0 + 35000, { caller: 'pass.mjs', role: 'background', cmd: 'api graphql', read: false, exit: 0 }),
    rec(at0 + 36000, { caller: 'zsh', role: 'interactive', cmd: 'api graphql' }),
  ];
  const y = replayCalls([...records, ...more].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), { refusedAt: '2026-12-06T00:51:00Z' });
  t('DS-1394 AC7 a pass\'s `gh auth status` under the hold is held', y.held.filter((r) => r.cmd === 'auth status').length, 6);
  t('DS-1394 AC7 `api rate_limit` is counted as free, apart from the calls sent', [y.free.length, y.sent.some((r) => r.cmd === 'api rate_limit')], [4, false]);
  t('DS-1394 AC7 mutation sites are read from each caller\'s source', [mutationSites('pass.mjs'), mutationSites('merge-driver.sh'), mutationSites('pr-watch.mjs'), mutationSites('pr-reads.mjs'), mutationSites('no-such.mjs'), mutationSites('../pass.mjs')], [2, 1, 0, 0, null, null]);
  t('DS-1394 AC7 an unclassed `api graphql` is unknown, named with its caller\'s mutation sites', [y.unknown.length, y.unknownBy], [7, [{ caller: 'pass.mjs', n: 5, sites: 2 }, { caller: 'merge-driver.sh', n: 2, sites: 1 }]]);
  t('DS-1394 AC7 one from a caller with no mutation site only reads, so it is held', y.held.filter((r) => r.caller === 'pr-watch.mjs').length, 3);
  t('DS-1394 AC7 a logged write and the person\'s own GraphQL call are still sent', y.sent.filter((r) => r.cmd === 'api graphql').map((r) => r.caller).sort(), ['pass.mjs', 'zsh']);
  t('DS-1394 AC7 with them, what is sent is the writes and the person\'s own calls, at most 10', [y.sent.length, y.sent.length <= 10, y.after.length === y.sent.length + y.free.length + y.unknown.length + y.held.length], [5, true, true]);
  const lines = callReplayLines(y);
  t('DS-1394 the report names the free and unknown calls apart', [lines.includes('Free calls, not counted as sent (`api rate_limit`, which GitHub does not count): 4'),
    lines.includes('  5  pass.mjs: 2 GraphQL mutation sites in it, so some may be writes'), lines.includes('  2  merge-driver.sh: 1 GraphQL mutation site in it, so some may be writes')], [true, true, true]);
  t('DS-1394 calls mode arguments', [parseCallArgs(['a.jsonl', '--refused-at', '2026-12-06T00:51:00Z', '--json']).refusedAt, (() => { try { parseCallArgs(['--from', 'soon']); return 'parsed'; } catch (e) { return /takes a time/.test(e.message); } })()], ['2026-12-06T00:51:00Z', true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
