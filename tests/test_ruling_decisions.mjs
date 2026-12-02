// suite: a recorded scope ruling reaches the ticket's Decisions, in its ticket file and its tracker (DS-1238)
// layer: L2
// covers: desk/bin/ruling-decisions.mjs desk/bin/decisions-change.mjs desk/bin/answer.mjs
// The module with a stub runner standing in for gh and desk-jira, then answer.mjs as a process against a
// scratch queue, with a stub gh on PATH holding one issue's body in a file.
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const B = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-ruling-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k) || k === 'CLAUDE_CODE_SESSION_ID') delete process.env[k];

const { settlesScope, answerEntry, ticketDecisions } = await import('../desk/bin/decisions-change.mjs');
const { asksDecisionsEntry, asksForRuling, trackerRow, trackerDecision, recordRuling, rulingPlaced } = await import('../desk/bin/ruling-decisions.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// ---- AC1: what settles scope, and its entry -----------------------------------------------------------
t('DS-1238 AC1 an answer naming a criterion settles scope', settlesScope('AC3: 212 lines'), true);
t('DS-1238 AC1 an answer saying out of scope settles scope', settlesScope('The CSV export is out of scope for this ticket'), true);
t('DS-1238 AC1 so does one calling itself a scope ruling', settlesScope('Scope ruling: keep the badge, drop the list page'), true);
t('DS-1238 AC1 an answer naming neither settles none', settlesScope('the short copy'), false);
t('DS-1238 AC1 a scope ruling naming no criterion is a dated Decisions entry', answerEntry({ text: 'Scope ruling:\n  drop the list page', who: 'ben', today: '2026-12-02' }), '* 2026-12-02 ben (answer.mjs): Scope ruling: drop the list page');
t('DS-1238 AC1 an answer settling nothing is still no entry', answerEntry({ text: 'the short copy', who: 'ben', today: '2026-12-02' }), null);

// ---- AC3: which parks ask only for the entry ----------------------------------------------------------
const ASK = "May I add the 2 Dec scope ruling to issue #1920 as a dated Decisions entry? I can't edit the issue myself (workers can't edit GitHub issues)";
t('DS-1238 AC3 the park from issue-1920 asks only for a Decisions entry', asksDecisionsEntry(ASK), true);
t('DS-1238 AC3 a park on another question does not', asksDecisionsEntry('which colour should the badge be?'), false);
t('DS-1238 AC3 nor one asking a second question beside it', asksDecisionsEntry('May I add the ruling as a Decisions entry? And should the badge be green?'), false);
t('DS-1238 AC3 nor one with no question', asksDecisionsEntry(null), false);

// A park settles only with the ruling it asks for: one about scope or a ruling, naming no criterion the
// ruling did not rule on. Any other Decisions entry a worker wants is the person's call.
const KEPT = { text: 'Scope ruling: AC2 covers the badge only; the CSV export is out of scope', at: '2026-12-02T00:55:00.000Z' };
t('DS-1238 AC3 the issue-1920 park asks for the kept ruling', asksForRuling(ASK, KEPT), true);
t('DS-1238 AC3 so does one naming only a criterion the ruling names', asksForRuling('May I add the AC2 ruling to the Decisions?', KEPT), true);
t('DS-1238 AC3 a park naming a criterion the ruling never ruled on is the person\'s', asksForRuling('May I record in the Decisions that AC4\'s email digest is out of scope?', KEPT), false);
t('DS-1238 AC3 so is one asking to record a call of the worker\'s own', asksForRuling('May I add a Decisions entry that we use the date-fns library?', KEPT), false);
t('DS-1238 AC3 so is a scope call of the worker\'s own that names no criterion', [asksForRuling('May I record in the Decisions that the PDF export is out of scope?', KEPT), asksForRuling('May I add a Decisions entry that the admin page is out of scope for this ticket?', KEPT)], [false, false]);
t('DS-1238 AC3 with no kept ruling there is nothing to settle it with', asksForRuling(ASK, null), false);

// ---- AC2: the tracker's row, and its write read back --------------------------------------------------
t('DS-1238 AC2 a GitHub issue is edited under gh-issue-edit', trackerRow('issue', 'none'), 'gh-issue-edit');
t('DS-1238 AC2 a Jira ticket under jira-edit', trackerRow('tracker', 'jira'), 'jira-edit');
t('DS-1238 AC2 a ticket desk keeps only as a file has no tracker row', [trackerRow('work-id', 'jira'), trackerRow('slug', 'none'), trackerRow(undefined, 'jira')], [null, null, null]);

// A stub runner: gh and desk-jira over one stored text, logging each call. `lose` drops the write.
const stub = ({ text, lose = false, fail = null }) => {
  const s = { text, calls: [] };
  s.run = (cmd, args) => {
    s.calls.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
    if (fail && args[0] === fail) return { status: 1, stdout: '', stderr: `HTTP 502 on ${fail}` };
    if (cmd === 'gh' && args[1] === 'view') return { status: 0, stdout: s.text };
    if (cmd === 'gh' && args[1] === 'edit') { if (!lose) s.text = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'); return { status: 0, stdout: '' }; }
    if (cmd === 'desk-jira' && args[0] === 'get') return { status: 0, stdout: JSON.stringify({ key: args[1], fields: { description: s.text } }) };
    if (cmd === 'desk-jira' && args[0] === 'edit') { if (!lose) s.text = readFileSync(args[2].replace(/^description=@/, ''), 'utf8'); return { status: 0, stdout: '' }; }
    return { status: 1, stderr: 'unexpected call' };
  };
  return s;
};
const ENTRY = '* 2026-12-02 ben (answer.mjs): Scope ruling: drop the list page';
const ISSUE = '## Acceptance criteria\n- AC1: the badge is green\n\n## Decisions\nNone.\n\n## Build on\nx.mjs\n';
const yes = () => 'yes';
{
  const s = stub({ text: ISSUE });
  const r = trackerDecision({ key: 'issue-1920', row: 'gh-issue-edit', entry: ENTRY, perm: yes, repo: 'acme/widgets', state: T, run: s.run });
  t('DS-1238 AC2 with gh-issue-edit yes the issue gains the entry under its Decisions, read back', [r.done, r.target, ticketDecisions(s.text).map((d) => d.line)], [true, 'acme/widgets#1920', [ENTRY.slice(2)]]);
  t('DS-1238 AC2 it reads, edits and reads back', s.calls, ['gh issue view', 'gh issue edit', 'gh issue view']);
  t('DS-1238 AC2 the issue\'s other sections stay where they were', /## Build on\nx\.mjs/.test(s.text), true);
  const again = trackerDecision({ key: 'issue-1920', row: 'gh-issue-edit', entry: ENTRY, perm: yes, repo: 'acme/widgets', state: T, run: s.run });
  t('DS-1238 AC2 an issue already holding the entry is not edited again', [again.done, again.already, s.calls.filter((c) => c.endsWith('edit')).length], [true, true, 1]);
}
for (const p of ['ask', 'no', '']) {
  const s = stub({ text: ISSUE });
  const r = trackerDecision({ key: 'issue-1920', row: 'gh-issue-edit', entry: ENTRY, perm: () => p, repo: 'acme/widgets', state: T, run: s.run });
  t(`DS-1238 AC2 with gh-issue-edit "${p}" nothing is read or written`, [r.done, /config §3 gh-issue-edit is/.test(r.why), s.calls.length], [false, true, 0]);
}
{
  const s = stub({ text: ISSUE, lose: true });
  const r = trackerDecision({ key: 'issue-1920', row: 'gh-issue-edit', entry: ENTRY, perm: yes, repo: 'acme/widgets', state: T, run: s.run });
  t('DS-1238 AC2 an edit that does not read back is no write', [r.done, r.why], [false, 'written, but acme/widgets#1920 reads back without the entry']);
  const f = stub({ text: ISSUE, fail: 'issue' });
  const e = trackerDecision({ key: 'issue-1920', row: 'gh-issue-edit', entry: ENTRY, perm: yes, repo: 'acme/widgets', state: T, run: f.run });
  t('DS-1238 AC2 a gh that fails says so', [e.done, /gh issue view failed \(HTTP 502 on issue\)/.test(e.why)], [false, true]);
}
{
  const s = stub({ text: 'h2. Acceptance criteria\n# AC1: x\n\nh2. Decisions\nNone.\n\nh2. Build on\n* desk/bin/answer.mjs' });
  const r = trackerDecision({ key: 'DS-1238', row: 'jira-edit', entry: ENTRY, perm: yes, repo: null, state: T, run: s.run });
  t('DS-1238 AC2 with jira-edit yes the Jira description gains the entry under h2. Decisions, read back', [r.done, r.target, ticketDecisions(s.text).map((d) => d.line)], [true, 'Jira DS-1238', [ENTRY.slice(2)]]);
  t('DS-1238 AC2 through desk-jira get and edit', s.calls, ['desk-jira get DS-1238', 'desk-jira edit DS-1238', 'desk-jira get DS-1238']);
  const no = stub({ text: 'x' });
  const n = trackerDecision({ key: 'DS-1238', row: 'jira-edit', entry: ENTRY, perm: () => 'ask', repo: null, state: T, run: no.run });
  t('DS-1238 AC2 with jira-edit ask, Jira is not touched', [n.done, no.calls.length], [false, 0]);
}

// ---- recordRuling: the ticket file, then the tracker ---------------------------------------------------
{
  const state = join(T, 'rr');
  mkdirSync(join(state, 'tickets'), { recursive: true });
  writeFileSync(join(state, 'tickets', 'W-1.md'), '# W-1\n\n## Decisions\n* 2026-11-20 ben: x\n');
  const r = recordRuling({ ticket: 'W-1', state, text: 'out of scope: the CSV export', stamp: '2026-12-02T00:55:00Z', who: 'ben', row: null, perm: yes });
  t('DS-1238 AC1 a ruling is appended to the ticket file\'s Decisions, dated', [r.file, ticketDecisions(readFileSync(join(state, 'tickets', 'W-1.md'), 'utf8')).map((d) => d.line)], ['written', ['2026-11-20 ben: x', '2026-12-02 ben (answer.mjs): out of scope: the CSV export']]);
  t('DS-1238 AC3 with no tracker row, the ticket file holding it is enough', rulingPlaced(r), true);
  const again = recordRuling({ ticket: 'W-1', state, text: 'out of scope: the CSV export', stamp: '2026-12-02T09:00:00Z', who: 'ben', row: null, perm: yes });
  t('DS-1238 AC1 the same ruling again is not written twice', [again.file, ticketDecisions(readFileSync(join(state, 'tickets', 'W-1.md'), 'utf8')).length], ['already', 2]);
  const s = stub({ text: ISSUE });
  const both = recordRuling({ ticket: 'issue-7', state, text: 'Scope ruling: drop the list page', stamp: '2026-12-02T00:55:00Z', who: 'ben', row: 'gh-issue-edit', perm: yes, repo: 'acme/widgets', run: s.run });
  t('DS-1238 AC2 an issue with no ticket file still gets it in the issue', [both.file, both.tracker.done, rulingPlaced(both)], ['missing', true, true]);
  const held = recordRuling({ ticket: 'W-1', state, text: 'Scope ruling: drop the list page', stamp: '2026-12-02T00:55:00Z', who: 'ben', row: 'gh-issue-edit', perm: () => 'ask', repo: 'acme/widgets', run: stub({ text: ISSUE }).run });
  t('DS-1238 AC3 a tracker desk may not edit leaves the entry unplaced, for the person', [held.file, held.tracker.done, rulingPlaced(held)], ['written', false, false]);
  t('DS-1238 AC1 an answer settling no scope records nothing', recordRuling({ ticket: 'W-1', state, text: 'blue', stamp: '2026-12-02T00:00:00Z', who: 'ben', perm: yes }), null);
}

// ---- answer.mjs, end to end ------------------------------------------------------------------------------
// A tracker-none repo whose §3 lets desk edit issues, a stub gh on PATH over $T/issue-<n>.md, and a parked
// ticket per run.
mkdirSync(join(T, 'home'));
mkdirSync(join(T, 'desk'));
symlinkSync(B, join(T, 'desk', 'bin'));
spawnSync('git', ['init', '-q', join(T, 'repo')]);
const config = (edit) => {
  const f = join(T, `config-${edit}.md`);
  writeFileSync(f, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', `| \`gh-issue-edit\` | Edit GitHub issue bodies | \`ask\` | \`${edit}\` |`, '',
    '## 4. Tracker', '| Field | Value |', '|---|---|', '| Tracker | `none` |', ''].join('\n'));
  return f;
};
mkdirSync(join(T, 'stub'));
writeFileSync(join(T, 'stub', 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(T, 'gh-calls'))}, a.join(' ') + '\\n');
const f = ${JSON.stringify(T)} + '/issue-' + a[2] + '.md';
if (a[0] === 'issue' && a[1] === 'view' && a.includes('body')) process.stdout.write(fs.readFileSync(f, 'utf8'));
else if (a[0] === 'issue' && a[1] === 'view') console.log('OPEN');
else if (a[0] === 'issue' && a[1] === 'edit') fs.writeFileSync(f, fs.readFileSync(a[a.indexOf('--body-file') + 1], 'utf8'));
else process.exit(1);
`);
chmodSync(join(T, 'stub', 'gh'), 0o755);
const answer = (key, text, { edit = 'yes', file = true } = {}) => {
  const dir = join(T, key);
  const q = join(dir, 'queue.json');
  const state = join(dir, 'state');
  mkdirSync(join(state, 'tickets'), { recursive: true });
  writeFileSync(q, `${JSON.stringify({ version: 1, batch: 'b', tickets: { [key]: { key, lane: 'A', state: 'parked', park: { kind: 'question', question: 'is the CSV export in scope?', since: '2026-12-02T00:00:00.000Z' } } } }, null, 2)}\n`);
  const tf = join(state, 'tickets', `${key}.md`);
  if (file) writeFileSync(tf, `# ${key}\n\n## Decisions\nNone.\n`);
  const n = key.replace(/^issue-/, '');
  if (n !== key) writeFileSync(join(T, `issue-${n}.md`), ISSUE);
  const r = spawnSync(process.execPath, [join(B, 'answer.mjs'), key, text], { cwd: join(T, 'repo'), encoding: 'utf8',
    env: { ...process.env, PATH: `${join(T, 'stub')}:${process.env.PATH}`, HOME: join(T, 'home'), DESK_CONFIG: config(edit), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_REPO_DIR: join(T, 'repo'), DESK_REPO_ROOT: join(T, 'repo'), DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state } });
  return { r, file: existsSync(tf) ? ticketDecisions(readFileSync(tf, 'utf8')).map((d) => d.line) : null, issue: n !== key ? ticketDecisions(readFileSync(join(T, `issue-${n}.md`), 'utf8')).map((d) => d.line) : null, ticket: JSON.parse(readFileSync(q, 'utf8')).tickets[key] };
};
const today = new Date().toISOString().slice(0, 10);
const RULING = 'Scope ruling: the CSV export is out of scope; do it in a follow-up';
{
  const a = answer('issue-1920', RULING);
  t('DS-1238 AC1 an answer recorded for a parked issue that rules on scope, naming no criterion, is in its ticket file\'s Decisions', [a.r.status, a.file], [0, [`${today} the person (answer.mjs): ${RULING}`]]);
  t('DS-1238 AC2 with gh-issue-edit yes it is in the issue\'s Decisions too', a.issue, [`${today} the person (answer.mjs): ${RULING}`]);
  t('DS-1238 AC2 and it says the issue read it back', /it rules on its scope, so it is in acme\/widgets#1920's Decisions too, read back after the write/.test(a.r.stdout), true);
  t('DS-1238 AC3 the ruling is kept on the ticket for the pass', [a.ticket.ruling?.text, typeof a.ticket.ruling?.at], [RULING, 'string']);
}
{
  const a = answer('issue-1921', RULING, { edit: 'ask' });
  t('DS-1238 AC2 with gh-issue-edit ask only the ticket file gains it, and the issue is untouched', [a.r.status, a.file.length, a.issue], [0, 1, []]);
  t('DS-1238 AC2 and it says why the issue was not written', /but it is not in the tracker's Decisions: config §3 gh-issue-edit is "ask"/.test(a.r.stdout), true);
}
{
  const a = answer('issue-1922', 'the short copy');
  t('DS-1238 AC1 an answer settling no scope writes neither', [a.r.status, a.file, a.issue, a.ticket.ruling ?? null], [0, [], [], null]);
}

console.log(`ruling decisions: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
