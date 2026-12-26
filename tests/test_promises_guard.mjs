// suite: promises guard, a pull request that adds or removes a promise keeps the flow registry in step
// layer: L2
// covers: tests/promises_guard.mjs .github/workflows/tests.yml
// DS-1466. tests/promises_guard.mjs's sentence reader, its added-promise and lost-row checks on fixture
// pages, then its --base form in a scratch repo, then the CI step that runs it on every pull request.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobSteps, parseWorkflow } from '../desk/bin/workflow-yaml.mjs';
import { FLOWS, sourceParts } from '../desk/bin/promises.mjs';
import { NO_ROW, PROMISE, addedPromises, addedReport, inScope, lostReport, lostRows, rowPhrases, sentences } from './promises_guard.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- the sentence reader ----------------------------------------------------------------------------
t('a paragraph splits at each sentence end, its lines joined', sentences('The tick runs.\nIt keeps\nthe driver. And `x` too.\n'), ['The tick runs.', 'It keeps the driver.', 'And `x` too.']);
t('a table row splits at each cell', sentences('| a | b `x\\|y` c |\n|---|---|\n'), ['a', 'b `x\\|y` c', '---', '---']);
t('a list item is a unit of its own', sentences('- one thing\n- every 3 minutes it runs\n'), ['- one thing', '- every 3 minutes it runs']);
t('a code fence is left out', sentences('Before.\n```\nevery 3 minutes\n```\nAfter.\n'), ['Before.', 'After.']);
t('the Promised flows section is left out, up to the next heading of its level',
  sentences('## Promised flows\n\nEach pass runs the audit.\n\n### Inside\n\nEvery tick too.\n\n## Next\n\nAfter.\n'), ['After.']);
t('the files in scope are the guide\'s pages and each skill\'s SKILL.md',
  ['docs/guide/autopilot.md', 'skills/desk-pr/SKILL.md', 'skills/desk-pr/references/opening.md', 'docs/guide/x/y.md', 'README.md'].map(inScope), [true, true, false, false, false]);
t('what reads as a promise', ['Its agent runs a pass every 3 minutes.', 'Each pass uploads the images.', 'The next pass retries it.',
  'Once a day the supervisor runs it.', 'It runs at most once a day.', 'It opens weekly.', 'The weekly maintenance window drains.', 'It uploads automatically.', 'At session start it checks.'].map((s) => PROMISE.test(s)), Array(9).fill(true));
t('the registry\'s own wordings read as promises', ['The merge driver reruns completed red runs.', 'A pass that finds the ledger behind rebuilds it from the log.',
  'The merge driver merges on green, pinned to the head.', 'Its `record` job opens one issue labelled ci-slow.', 'The release watch stands behind each release the auto-release installs.',
  'When the last child merges, the epic\'s own criteria are checked.', 'It keeps the batch\'s merge driver running.', 'A blocked ticket waits until its blocker\'s PR merges.'].map((s) => PROMISE.test(s)), Array(8).fill(true));
// Every promise the registry holds in a file the guard scans is worded so the guard would have caught
// it added without its row. A row citing a skill's reference file is held by the removal check alone.
const scanned = FLOWS.filter((f) => inScope(sourceParts(f.source).doc));
const sentenceOf = (f, phrase) => sentences(readFileSync(join(R, sourceParts(f.source).doc), 'utf8')).find((x) => x.includes(phrase));
t('DS-1466 AC1 every registered promise\'s sentence in a scanned file reads as a promise', scanned.filter((f, i) => !PROMISE.test(sentenceOf(f, rowPhrases(scanned)[i]) ?? '')).map((f) => f.id), []);
t('the rows in scanned files are most of the registry', scanned.length >= 40, true);
t('a phrase quoted across table cells registers by its longest cell', rowPhrases([{ source: 'skills/s/SKILL.md "| `key` | the driver skips a PR"' }]), ['the driver skips a PR']);
t('what does not', ['The pass reads the queue.', 'Run every pass as `pass.mjs --json`.', 'Use whenever the user asks for a daily update.', 'Its share of the weekly window.', 'A worker reads the briefing and prints its plan.'].map((s) => PROMISE.test(s)), Array(5).fill(false));

// ---- AC1: a promise added to docs/guide or a SKILL.md needs its row ---------------------------------
const BASE = { 'docs/guide/a.md': 'Intro.\n\nThe supervisor runs a pass every 3 minutes.\n', 'skills/s/SKILL.md': '| row | the pass reads it |\n' };
const quotes = ['runs a pass every 3 minutes'];
t('AC1 the base itself adds nothing', addedPromises(BASE, BASE, quotes), []);
const NEW = 'Each pass archives a finished batch.';
const added = { ...BASE, 'docs/guide/a.md': `${BASE['docs/guide/a.md']}\n${NEW}\n` };
t('AC1 a new promise in a guide page with no row is named', addedPromises(BASE, added, quotes), [{ file: 'docs/guide/a.md', sentence: NEW }]);
t('AC1 the report quotes it', addedReport({ file: 'docs/guide/a.md', sentence: NEW }), `docs/guide/a.md: a new promise with no flow registry row: "${NEW}"`);
const inSkill = { ...BASE, 'skills/s/SKILL.md': '| row | the pass reads it; the next pass retries a crashed upload |\n' };
t('AC1 a new promise in a SKILL.md table cell with no row is named', addedPromises(BASE, inSkill, quotes).map((a) => a.file), ['skills/s/SKILL.md']);
t('AC1 with its row\'s quote in the sentence it passes', addedPromises(BASE, added, [...quotes, 'archives a finished batch']), []);
t('AC1 a quote that spans the sentence, wrapped differently, passes', addedPromises(BASE, { ...BASE, 'docs/guide/a.md': 'Each pass\narchives a\nfinished batch.\n' }, ['Each pass archives a finished batch. Then more']), []);
const reworded = { ...BASE, 'docs/guide/a.md': 'Intro.\n\nThe supervisor now runs a pass every 3 minutes.\n' };
t('AC1 rewording a registered promise keeps passing while the quote stays in it', addedPromises(BASE, reworded, quotes), []);
t('AC1 a promise moved to another page is not new', addedPromises({ ...BASE, 'docs/guide/a.md': 'X.\n\nEvery tick checks it.\n' }, { 'docs/guide/b.md': 'Every tick checks it.\n' }, []), []);
const said = (s) => ({ 'docs/guide/a.md': `${s}\n` });
const LIST = 'Many jobs are now features, such as filing findings, filling free slots and auditing desk-q every pass.';
const listQuotes = ['filing findings', 'filling free slots', 'auditing desk-q every'];
for (const [joined, want] of [
  ['and deleting stale worktrees every night', 'and deleting stale worktrees every night.'],
  [', deleting stale worktrees every pass', 'deleting stale worktrees every pass.'],
  ['; the supervisor restarts the host', 'the supervisor restarts the host.'],
  ['while the driver reruns failed checks', 'while the driver reruns failed checks.'],
  ['(the next pass retries it)', '(the next pass retries it).'],
  ['and deleting stale worktrees, every night', 'and deleting stale worktrees, every night.'],
]) t(`DS-1570 AC1 a promise added to a registered sentence is named: ${joined}`, addedPromises(said(LIST), said(LIST.replace(/\.$/, `${/^[,;]/.test(joined) ? '' : ' '}${joined}.`)), listQuotes).map((a) => a.sentence), [want]);
t('DS-1570 AC1 a verb added after a registered one keeps its subject',
  addedPromises(said(NEW), said('Each pass archives a finished batch and uploads the screenshots.'), ['archives a finished batch']).map((a) => a.sentence), ['and uploads the screenshots.']);
for (const [at, to, want] of [
  ['and auditing', ', deleting stale worktrees and auditing', 'deleting stale worktrees'],
  ['such as ', 'such as deleting stale worktrees, ', 'such as deleting stale worktrees'],
]) t(`DS-1570 AC1 an item added inside a registered list is named, by the list's one schedule: ${to}`, addedPromises(said(LIST), said(LIST.replace(at, to)), listQuotes).map((a) => a.sentence), [want]);
for (const clause of ['before the merge driver reruns failed checks.', 'when the driver restarts it.', 'that deletes stale worktrees every night.', 'that uploads the screenshots.', 'once the driver merges it.'])
  t(`DS-1570 AC1 a promise added in a subordinate clause is named: ${clause}`, addedPromises(said('The supervisor runs a pass.'), said(`The supervisor runs a pass ${clause}`), ['runs a pass']).map((a) => a.sentence), [clause]);
t('DS-1570 AC1 an -ing clause beside a registered promise that is no list item adds none',
  ['The supervisor runs a pass every 3 minutes, using the saved settings.', 'The supervisor runs a pass every 3 minutes, and monitoring is enabled.'].flatMap((s) => addedPromises({}, said(s), quotes)), []);
t('DS-1570 AC1 a subordinate clause that promises nothing adds none, nor does a "once a day"',
  ['The supervisor runs a pass when the computer is on.', 'The supervisor runs a pass once a day.', 'The supervisor runs a pass at most once every 3 minutes.'].flatMap((s) => addedPromises({}, said(s), ['runs a pass'])), []);
t('DS-1570 AC1 with a row\'s quote in the added clause it passes', addedPromises(said(LIST), said(LIST.replace('pass.', 'pass and deleting stale worktrees every night.')), [...listQuotes, 'deleting stale worktrees']), []);
t('DS-1570 AC1 a schedule set apart from its registered promise is part of it',
  ['Every 3 minutes, the supervisor runs a pass.', 'The supervisor runs a pass, every 3 minutes and at login.'].flatMap((s) => addedPromises({}, said(s), ['runs a pass'])), []);
t('DS-1570 AC1 an unregistered clause the base already says is not new when its sentence is reworded',
  addedPromises(said('The supervisor runs a pass every 3 minutes, and the driver reruns red runs.'), said('The supervisor still runs a pass every 3 minutes, and the driver reruns red runs.'), quotes), []);
t('a page that is not a promise adds none', addedPromises(BASE, { ...BASE, 'docs/guide/c.md': 'The pass reads the queue.\n' }, quotes), []);
t('NO_ROW holds only quotes with a why', NO_ROW.filter((n) => !n.quote || !n.why), []);
// The guide's own words on a batch's live driver, against a page that says only what the tick stops.
const guide = sentences(readFileSync(join(R, 'docs/guide/autopilot.md'), 'utf8')).filter((s) => /loses that stop|always has a live merge driver/.test(s));
const stopOnly = said('A merge driver still running for such a batch has nothing left to merge, so the tick stops it (one mid-merge finishes that merge first) and a later tick archives the batch.');
const held = [...rowPhrases(FLOWS), ...NO_ROW.map((n) => n.quote)];
t('DS-1797 the guide\'s live-driver promises are each registered or in NO_ROW', [guide.length, addedPromises(stopOnly, said(guide.join(' ')), held)], [2, []]);
t('DS-1797 without them, both are named', addedPromises(stopOnly, said(guide.join(' ')), held.filter((q) => !/loses that stop|always has a live merge driver/.test(q))).length, 2);

// ---- AC2: a promise removed from the docs takes its row with it -------------------------------------
const rows = [{ id: 'tick', source: 'docs/guide/a.md "runs a pass every 3 minutes"' }, { id: 'gone', source: 'docs/guide/gone.md "x"' }];
t('a row\'s phrase is what registers a sentence', rowPhrases(rows), ['runs a pass every 3 minutes', 'x']);
const read = (files) => (p) => files[p] ?? null;
t('AC2 a row whose phrase is in its doc is kept', lostRows(rows.slice(0, 1), read(BASE)), []);
t('AC2 a row whose phrase went with the promise is named', lostRows(rows.slice(0, 1), read({ 'docs/guide/a.md': 'Intro.\n' })).map((f) => f.id), ['tick']);
t('AC2 a row whose source file went is named', lostRows(rows, read(BASE)).map((f) => f.id), ['gone']);
t('AC2 a phrase wrapped across lines is still found', lostRows(rows.slice(0, 1), read({ 'docs/guide/a.md': 'It runs a pass\nevery 3\nminutes.\n' })), []);
t('a row citing a line number instead of a phrase is named', lostRows([{ id: 'old', source: 'docs/guide/a.md:3' }], read(BASE)).map((f) => f.id), ['old']);
t('AC2 the report names the row and its source', lostReport(rows[0]), 'desk/bin/promises.mjs: row tick\'s source is no longer in its doc: docs/guide/a.md "runs a pass every 3 minutes"');
t('AC2 every row of the registry has its phrase in its doc here', lostRows(FLOWS, (p) => { try { return readFileSync(join(R, p), 'utf8'); } catch { return null; } }).map((f) => f.id), []);

// ---- the --base form CI runs: the pages at a ref against the working tree's ---------------------------
const T = scratch('desk-promises-guard-');
const git = (...a) => execFileSync('git', ['-C', T, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const guard = (args) => spawnSync(process.execPath, [join(R, 'tests/promises_guard.mjs'), ...args], { cwd: T, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
git('init', '-q');
const flow = FLOWS.find((f) => f.id === 'supervisor-tick');
const { doc: page, phrase } = sourceParts(flow.source);
mkdirSync(join(T, 'docs/guide'), { recursive: true });
mkdirSync(join(T, 'skills/s'), { recursive: true });
const original = readFileSync(join(R, page), 'utf8');
// The scratch tree carries every row's source file as it is here, so only the edits below differ.
for (const p of new Set(FLOWS.map((f) => sourceParts(f.source).doc))) { mkdirSync(join(T, dirname(p)), { recursive: true }); writeFileSync(join(T, p), readFileSync(join(R, p))); }
writeFileSync(join(T, 'skills/s/SKILL.md'), '| row | the pass reads it |\n');
git('add', '-A');
git('commit', '-qm', 'base');
const g0 = guard(['--base', 'HEAD']);
t('the unchanged tree passes', [g0.status, g0.stdout.trim()], [0, `every promise has its flow registry row (${FLOWS.length} rows)`]);
writeFileSync(join(T, 'skills/s/SKILL.md'), '| row | the pass reads it |\n| new | each pass uploads the screenshots to the wiki |\n');
const g1 = guard(['--base', 'HEAD']);
t('AC1 the guard exits 1 on a SKILL.md promise with no row, naming it and how to fix it',
  [g1.status, g1.stdout.split('\n')[0], /^Add a row to FLOWS in desk\/bin\/promises\.mjs/m.test(g1.stdout)],
  [1, 'skills/s/SKILL.md: a new promise with no flow registry row: "each pass uploads the screenshots to the wiki"', true]);
git('checkout', '-q', '--', 'skills/s/SKILL.md');
writeFileSync(join(T, page), original.replace(phrase, 'runs a pass when it likes'));
const g2 = guard(['--base', 'HEAD']);
t('AC2 the guard exits 1 on a promise removed with its row still there, naming the row',
  [g2.status, g2.stdout.split('\n')[0], /^Remove the row of each promise/m.test(g2.stdout)],
  [1, lostReport(flow), true]);
git('checkout', '-q', '--', page);
const shipping = 'docs/guide/shipping-changes.md';
writeFileSync(join(T, shipping), readFileSync(join(T, shipping), 'utf8').replace(/auditing desk-q every\s+pass\./, 'auditing desk-q every\npass and deleting stale worktrees every night.'));
const g3 = guard(['--base', 'HEAD']);
t('DS-1570 AC2 a promise added to the shipping page\'s registered list exits 1, naming the clause',
  [g3.status, g3.stdout.split('\n')[0]], [1, addedReport({ file: shipping, sentence: 'and deleting stale worktrees every night.' })]);
git('checkout', '-q', '--', shipping);
t('a usage error exits 2', [guard([]).status, guard(['--base']).status, guard(['HEAD']).status], [2, 2, 2]);

// ---- CI: the step runs on every pull request, before the suites are chosen ----------------------------
const wf = parseWorkflow(readFileSync(join(R, '.github/workflows/tests.yml'), 'utf8'));
const job = wf.jobs.find((j) => j.id === 'plan');
const text = (k) => [k?.value ?? '', ...(k?.block ?? []).map((l) => l.text)].join('\n');
const steps = jobSteps(job);
const gi = steps.findIndex((s) => text(s.run).includes('promises_guard.mjs'));
const step = steps[gi] ?? {};
t('the plan job runs the guard against the base', step.run?.value, 'node tests/promises_guard.mjs --base HEAD^1');
t('only on a pull request, and nothing lets it fail quietly', [step.if?.value, Object.keys(step).sort(), 'continue-on-error' in job.keys], ["github.event_name == 'pull_request'", ['if', 'name', 'run'], false]);
t('before the suites are chosen, so a change that runs no suite still runs it', gi >= 0 && gi < steps.findIndex((s) => text(s.run).includes('scope_sections.mjs')), true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
