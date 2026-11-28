// suite: desk findings (the findings log, DESK_FINDING lines, and the daily filing step)
// layer: L1
// covers: desk/bin/desk-findings.mjs
import { readFileSync } from 'node:fs';
import {
  parseFinding, findingEntry, addFindings, workerFindings, findingsPath, waiting, lastRun, due, file, step, statusLines,
  checkGroups, createdNumber, issueBody, readRuns, ASK_TEXT, DAY_MS,
} from '../desk/bin/desk-findings.mjs';
import { workerMarkers } from '../desk/bin/harvest.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const F1 = { what: 'the pass parked a running worker as wedged while its suite waited on the test lock', evidence: ['ABC-1', 'desk/bin/pass/advance.mjs:180'], fix: 'read the lock wait before the stall check' };
const F2 = { what: 'triage placed a two-file change in lane C', evidence: ['ABC-2'], fix: 'count files before the size signal' };

// Parsing a DESK_FINDING payload.
t('a well-formed finding parses', parseFinding(j(F1)).ok, true);
t('evidence may be one string', j(parseFinding(j({ ...F1, evidence: 'ABC-1' })).finding.evidence), j(['ABC-1']));
t('not JSON is refused', parseFinding('{"what":').why, 'not JSON');
t('a finding with no evidence is refused', parseFinding(j({ ...F1, evidence: [] })).why, 'no evidence');
t('a finding with no suggested fix is refused', parseFinding(j({ ...F1, fix: ' ' })).why, 'no fix');

// AC4: a DESK_FINDING line a worker says is recorded in the findings log, once however often a pass reads
// its log; one inside a tool call is not the worker saying it.
{
  const dir = scratch('desk-findings-');
  const log = [
    { type: 'assistant', message: { content: [{ type: 'text', text: `Found a desk bug.\nDESK_FINDING: ${j(F1)}` }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: `echo 'DESK_FINDING: ${j(F2)}'` } }] } },
    { type: 'result', result: `Done.\nDESK_FINDING: ${j(F1)}` },
  ].map((e) => JSON.stringify(e)).join('\n');
  const raws = workerMarkers(log).filter(([k]) => k === 'DESK_FINDING').map(([, v]) => v);
  t('AC4 harvest reads the DESK_FINDING line the worker said, and not the one in its tool call', raws.length, 2);
  const { entries, unreadable } = workerFindings(raws, { ticket: 'ABC-1' });
  t('AC4 both readings are the same finding', new Set(entries.map((e) => e.id)).size, 1);
  t('AC4 nothing unreadable', unreadable.length, 0);
  t('AC4 the finding is appended to findings.jsonl', addFindings(entries, dir).length, 1);
  const kept = readFileSync(findingsPath(dir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('AC4 the entry holds what happened, the evidence, the fix, the ticket and its source', j([kept.length, kept[0].what, kept[0].evidence, kept[0].fix, kept[0].ticket, kept[0].source]), j([1, F1.what, F1.evidence, F1.fix, 'ABC-1', 'worker']));
  t('AC4 a pass reading the same log again appends nothing', addFindings(workerFindings(raws, { ticket: 'ABC-1' }).entries, dir).length, 0);
  t('an unreadable line is named, not logged', workerFindings(['{nope'], { ticket: 'ABC-1' }).unreadable[0].why, 'not JSON');
}

// The filing step, with gh, the model and the home repo stubbed.
const NOW = Date.parse('2026-11-28T09:00:00.000Z');
const clock = (ms) => () => new Date(ms);
const EXISTING = { number: 40, title: 'pass reads a suite wait as a stall', state: 'OPEN', body: 'The stall check runs before the lock wait is read.' };
function stubGh({ created = 'https://github.com/acme/desk/issues/77', fail = {} } = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const sub = `${args[0]} ${args[1]}`;
    if (fail[sub]) return { ok: false, out: '', err: fail[sub] };
    if (sub === 'issue list') return { ok: true, out: j([EXISTING]) };
    if (sub === 'issue comment') return { ok: true, out: `https://github.com/acme/desk/issues/${args[2]}#issuecomment-1` };
    if (sub === 'issue create') return { ok: true, out: created };
    return { ok: false, out: '', err: `unexpected ${sub}` };
  };
  return { gh, calls };
}
const seed = () => {
  const dir = scratch('desk-findings-file-');
  const [a, b] = [F1, F2].map((f, i) => findingEntry({ finding: f, source: 'worker', ticket: `ABC-${i + 1}`, at: new Date(NOW - DAY_MS).toISOString() }));
  addFindings([a, b], dir);
  return { dir, a, b };
};
const groupsFor = (a, b, match = 40) => ({ groups: [
  { ids: [a.id], match, comment: 'Seen again on a second ticket.' },
  { ids: [b.id], title: 'fix(triage): a two-file change is not lane C', what: 'Triage reads size before counting files.', acs: ['A two-file change triages as lane A or B.'], design: 'No UI.', out_of_scope: 'Lane D.', verification: 'bash tests/run.sh test_triage.sh' },
] });

// AC4 dedupe: one finding matches an existing issue and is commented there; the other is filed new.
{
  const { dir, a, b } = seed();
  const { gh, calls } = stubGh();
  let prompt = '';
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), model: (p) => { prompt = p; return { payload: groupsFor(a, b), cost: 0.01 }; } });
  t('AC2 it searches the home repo for issues like each finding', calls.filter((c) => c.args[1] === 'list').every((c) => c.args.includes('acme/desk') && c.args.includes('--search')), true);
  t('AC2 the grouping call is shown the findings and the issues the search found', [a.id, b.id, '#40'].every((s) => prompt.includes(s)), true);
  t('AC4 a finding matching an existing issue is a comment on it, not a new issue', j(r.commented.map((x) => [x.number, x.ids])), j([[40, [a.id]]]));
  t('AC4 the other is filed as a new issue', j(r.filed.map((x) => [x.number, x.title, x.ids])), j([[77, 'fix(triage): a two-file change is not lane C', [b.id]]]));
  const body = calls.find((c) => c.args[1] === 'create').input;
  t('AC2 the new issue is in desk-skills issue format', ['## What happens', '## Acceptance criteria', '1. A two-file change', '## Design', '## Out of scope', '## Verification'].every((s) => body.includes(s)), true);
  t('AC2 it carries the finding\'s evidence and suggested fix', body.includes('ABC-2') && body.includes(F2.fix), true);
  t('AC2 the comment carries the matched finding', calls.find((c) => c.args[1] === 'comment').input.includes(F1.fix), true);
  t('nothing waits once both are handled', waiting(dir).length, 0);
  const last = lastRun(dir);
  t('AC3 the last run records what it filed and commented on', j([last.repo, last.filed.map((x) => x.number), last.commented.map((x) => x.number), last.left]), j(['acme/desk', [77], [40], 0]));
  t('AC3 desk-q\'s line names them', statusLines(dir, NOW + 3 * 3_600_000)[0], 'Desk findings: last filed 3h ago to acme/desk: filed #77, commented on #40');
  t('a second run the same day is not due', due(dir, NOW + 3_600_000), false);
}

// The model may only match an issue the search listed; a finding it matched elsewhere waits.
{
  const { dir, a, b } = seed();
  const { gh, calls } = stubGh();
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: groupsFor(a, b, 999) }) });
  t('a match the search did not list is not commented on', calls.some((c) => c.args[1] === 'comment'), false);
  t('that finding waits for the next run', j(waiting(dir).map((f) => f.id)), j([a.id]));
  t('and the run says why', r.lines.some((l) => l.includes('#999, which the search did not list')), true);
}

// AC2: the filed number is read only from the create output.
{
  const { dir, a, b } = seed();
  const { gh } = stubGh({ created: 'Creating issue in acme/desk' });
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: groupsFor(a, b) }) });
  t('AC2 a create output with no issue URL records nothing as filed', r.filed.length, 0);
  t('AC2 that finding waits for the next run', waiting(dir).some((f) => f.id === b.id), true);
  t('createdNumber reads the URL gh prints', j(createdNumber('https://github.com/acme/desk/issues/12\n')), j({ number: 12, url: 'https://github.com/acme/desk/issues/12' }));
  t('createdNumber reads nothing else', createdNumber('issue 12 created'), null);
}

// A failed issue search records the run, files nothing, and waits a day.
{
  const { dir } = seed();
  const { gh } = stubGh({ fail: { 'issue list': 'HTTP 502' } });
  let called = false;
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), model: () => { called = true; return {}; } });
  t('a failed search makes no model call', called, false);
  t('and says so', r.lines[0].includes('HTTP 502'), true);
  t('the run is recorded, so it is not retried every pass', readRuns(dir).filter((x) => x.kind === 'run').length, 1);
}

// No login may take the call: nothing is recorded, so a later pass tries again.
{
  const { dir } = seed();
  file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ notRun: 'the subscription is held' }) });
  t('a call no login may take records no run', readRuns(dir).length, 0);
  t('so it is still due', due(dir, NOW), true);
}

// AC2: the step under §3 desk-file-findings.
{
  const { dir, a, b } = seed();
  const deps = { gh: stubGh().gh, target: () => 'acme/desk', model: () => ({ payload: groupsFor(a, b) }) };
  t('AC2 at no the step files nothing', j(step(dir, { perm: 'no', deps, now: clock(NOW) })), j({ lines: [], push: [] }));
  const asked = [];
  const r = step(dir, { perm: 'ask', deps, now: clock(NOW), ask: (text) => { asked.push(text); return { added: true }; } });
  t('AC2 at ask it hands the person the command, and files nothing', j([asked, waiting(dir).length]), j([[ASK_TEXT], 2]));
  t('AC2 and says so once', r.lines.length, 1);
  t('AC2 an ask already recorded is not said again', step(dir, { perm: 'ask', deps, now: clock(NOW), ask: () => ({ added: false }) }).lines.length, 0);
  t('AC2 at yes it files', step(dir, { perm: 'yes', deps, now: clock(NOW) }).lines[0], 'desk findings → acme/desk: filed #77 fix(triage): a two-file change is not lane C, commented on #40');
  t('AC2 at most once a day', step(dir, { perm: 'yes', deps, now: clock(NOW + DAY_MS - 1) }).lines.length, 0);
}

// The model's groups are checked before anything is filed.
{
  const fs = [findingEntry({ finding: F1, source: 'pass', ticket: null })];
  const g = checkGroups({ groups: [{ ids: [fs[0].id, 'unknown'], title: 'x', what: 'y', acs: [] }] }, fs, []);
  t('a new issue without criteria is dropped', j([g.issues.length, g.dropped.length]), j([0, 1]));
  const two = checkGroups({ groups: [{ ids: [fs[0].id], match: 40 }, { ids: [fs[0].id], match: 40 }] }, fs, [EXISTING]);
  t('a finding is used by one group only', two.comments.length, 1);
  t('criteria are renumbered from 1', issueBody({ what: 'w', acs: ['3. a', 'b'], design: 'No UI.', outOfScope: 'o', verification: 'v', findings: fs }).includes('1. a\n2. b'), true);
}

t('no findings, no desk-q line', j(statusLines(scratch('desk-findings-empty-'))), '[]');
t('findings waiting before any run', statusLines(seed().dir)[0], 'Desk findings: 2 findings waiting, none filed yet');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
