// suite: approved lane C (what counts as the person's approval, the worker's brief and cap, and the queue row it makes)
// layer: L2
// covers: desk/bin/approved-lane-c.mjs desk/bin/queue.mjs
// Scratch directories only: queue.mjs runs on a scratch queue, config and triage records.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  APPROVAL_FORM,
  APPROVED_LANE_C_USD,
  approvedLaneCBrief,
  approvesLaneC,
  budgetEnvOf,
  budgetOf,
  laneCApproval,
  withApproval,
} from '../desk/bin/approved-lane-c.mjs';
import { needsSession } from '../desk/bin/batch-state.mjs';
import { placement } from '../desk/bin/cloud-worker.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

// ---- the approval line ----------------------------------------------------------------------------
const LINE = '2026-12-29 Ben: Approved to run in the batch as lane C.';
for (const line of [
  LINE,
  '2026-12-29 Ben: approved',
  '2026-12-29 Ben Lavender: approved for a debugging worker. The billing tests are out of scope.',
  '2026-12-29 Zoë (answer.mjs): approved to be debugged in the batch, as lane C',
  '2026-12-29 Ben approved working it in the batch',
  '2026-12-29, Avi: Approved, let a worker investigate it',
  APPROVAL_FORM.replace('* <yyyy-mm-dd> <who>', '2026-12-29 Ben'),
]) t(`an approval: ${line}`, approvesLaneC(line), true);
for (const line of [
  '',
  null,
  'Ben: Approved to run in the batch as lane C.',
  '2026-12-29: Approved to run in the batch as lane C.',
  '2026-12-29 Nobody approved running it in the batch',
  '2026-12-29 Ben: not approved to run in the batch',
  '2026-12-29 Ben: approved to run in the batch once DS-1 lands',
  '2026-12-29 Ben: approved to run in the batch provided Avi agrees',
  '2026-12-29 Ben: Approved to run in the batch. Not until DS-1 lands.',
  '2026-12-29 Ben: approved the new copy for the empty state',
  '2026-12-29 Ben: approved the batch size of 50',
  '2026-12-29 Ben: approved the worker retry limit',
  '2026-12-29 Ben: approved for the batch export copy',
  '2026-12-29 Ben: approved a $40 cap for lane C workers',
  '2026-12-29 Question for Ben: approve running it in the batch?',
  '2026-12-29 Ben: approved to run in the batch?',
  '2026-12-29 Triage suggests: approve for the batch',
  '2026-12-29 Ben: an approved lane C worker may spend up to 40 USD a session. Every other worker keeps the configured cap.',
]) t(`no approval: ${line}`, approvesLaneC(line), false);

const ticket = (...lines) => ['h2. Outcome', `* ${LINE}`, '', 'h2. Decisions', ...lines.map((l) => `* ${l}`), '', 'h2. Build on', '* x'].join('\n');
t('AC5 an approval outside the Decisions section is not read', laneCApproval(ticket('2026-12-28 Ben: keep the old name')), null);
t('AC5 a ticket with no Decisions has none', laneCApproval('h2. Outcome\nIt works.'), null);
t('AC1 the latest approval is the one read', laneCApproval(ticket('2026-12-29 Ben: approved for the batch', '2026-12-27 Avi: approved for the batch', '2026-12-30 Ben: keep the old name')), '2026-12-29 Ben: approved for the batch');
t('AC5 one taken back later is no approval, until it is given again', [
  ticket('2026-12-28 Ben: approved for the batch', '2026-12-30 Ben: Not approved any more, work it in a session'),
  ticket('2026-12-28 Ben: approved for the batch', '2026-12-28 Ben: withdrew the approval'),
  ticket('2026-12-28 Ben: approval revoked', '2026-12-30 Ben: approved for the batch'),
].map(laneCApproval), [null, null, '2026-12-30 Ben: approved for the batch']);
t('AC1 a Markdown ticket is read the same', laneCApproval(`## Decisions\n\n- ${LINE}\n`), LINE);

// ---- the cap and the brief ------------------------------------------------------------------------
const row = { key: 'X-1', lane: 'B', approved_lane_c: { by: 'ben', at: '2026-12-29T00:00:00Z', line: LINE } };
t('AC3 the cap is 40 USD', APPROVED_LANE_C_USD, 40);
t('AC3 an approved ticket has its own budget, any other the configured one', [budgetOf(row, { usd: 25 }), budgetOf({ key: 'X-2', lane: 'B' }, { usd: 25 }), budgetOf(row, { off: true })], [{ usd: 40 }, { usd: 25 }, { usd: 40 }]);
t('AC3 only an approved ticket\'s start sets the cap', [budgetEnvOf(row), budgetEnvOf({ key: 'X-2', lane: 'A' })], [{ AUTOPILOT_BUDGET_USD: '40' }, {}]);
const brief = approvedLaneCBrief(row);
const at = ['1. Reproduce the bug', '2. Find the cause', '3. Only then fix it'].map((s) => brief.indexOf(s));
t('AC2 the brief orders reproduce, cause, then fix', at.every((n, i) => n > (i ? at[i - 1] : 0)), true);
t('AC2 it quotes the approval and lifts lane C\'s stop for a plan', [brief.includes(`"${LINE}"`), brief.includes('do not stop after Stage 2 for a plan')], [true, true]);
t('AC6 it parks only on a choice between fixes or evidence it cannot get', /Park only on a real question for the person: a choice between fixes, or evidence you cannot get\./.test(brief), true);
t('AC6 it tells a Codex worker how to ask', brief.includes('make the last line of your final message `AUTOPILOT_PARK: <the question>`'), true);
t('AC2 no brief for any other ticket, one with only its tail left, or a fix try under way',
  [approvedLaneCBrief({ key: 'X-2', lane: 'B' }), approvedLaneCBrief({ ...row, cleared: { tail: 'the PR' } }), approvedLaneCBrief({ ...row, fix: { try: 1 } })], ['', '', '']);
t('AC2 a finished fix try leaves it in place', approvedLaneCBrief({ ...row, fix: { try: 1, finished: 'x' } }), brief);

// ---- queue.mjs admit --approved-lane-c -------------------------------------------------------------
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = scratch('desk-approved-c-');
const state = join(T, 'state');
const queue = join(T, 'queue.json');
for (const d of ['home', 'repo', 'state/triage']) mkdirSync(join(T, d), { recursive: true });
writeFileSync(join(T, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n');
const env = { PATH: process.env.PATH, HOME: join(T, 'home'), TMPDIR: process.env.TMPDIR ?? '/tmp', DESK_CONFIG: join(T, 'config.md'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_AUTOPILOT_STATE: state, DESK_QUEUE: queue, DESK_HOME: join(T, 'desk') };
const q = (...args) => { const r = spawnSync(process.execPath, [join(root, 'desk/bin/queue.mjs'), ...args], { cwd: join(T, 'repo'), env, encoding: 'utf8' }); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };
const rowOf = (key) => JSON.parse(readFileSync(queue, 'utf8')).tickets[key];
const rec = (key, lane, extra = {}) => writeFileSync(join(state, 'triage', `${key}.json`), JSON.stringify({ ticket: key, type: 'Bug', lane, lane_reason: 'the cause is not known', files_in_scope: [`src/${key}.js`], unknowns: [], size: 'S', blockers: [], lint: [], ...extra }));
t('the queue starts', q('init', 'b1').status, 0);

rec('C-1', 'C');
const a = q('admit', 'C-1', '--by', 'ben', '--approved-lane-c', LINE);
const c1 = rowOf('C-1');
t('AC1 an approved lane C ticket joins the batch, ready for a worker', [a.status, c1?.state, c1?.park], [0, 'triaged', null]);
t('AC1 its row runs as lane B and carries who approved it and the line', [c1?.lane, c1?.approved_lane_c?.by, c1?.approved_lane_c?.line], ['B', 'ben', LINE]);
const cloud = (approval) => placement(withApproval({ lane: 'C', needs_local: null, needs_services: [] }, approval), 'cloud', { env: { id: 'env_1', name: 'widgets' }, cli: true }).where;
t('AC3 it never goes to a cloud session, which takes no cap, where the same ticket unapproved could', [cloud(c1?.approved_lane_c), cloud(null)], ['local', 'cloud']);

rec('C-2', 'C');
q('admit', 'C-2', '--by', 'ben');
t('AC4 without the approval it still parks on its lane', [rowOf('C-2')?.state, rowOf('C-2')?.lane, needsSession(rowOf('C-2')), rowOf('C-2')?.approved_lane_c ?? null], ['parked', 'C', true, null]);

rec('C-3', 'C');
const bad = q('admit', 'C-3', '--by', 'ben', '--approved-lane-c', '2026-12-29 Ben: approved the copy');
t('AC5 a line that approves something else is refused, and nothing is queued', [bad.status, /wants the ticket's Decisions line that approves it/.test(bad.out), rowOf('C-3') ?? null], [11, true, null]);
t('AC5 so is the flag with no line', [q('admit', 'C-3', '--by', 'ben', '--approved-lane-c').status, rowOf('C-3') ?? null], [11, null]);

rec('D-1', 'D');
q('admit', 'D-1', '--by', 'ben', '--approved-lane-c', LINE);
t('AC7 the approval never lifts a lane D park', [rowOf('D-1')?.state, rowOf('D-1')?.lane, rowOf('D-1')?.approved_lane_c ?? null], ['parked', 'D', null]);

rec('A-1', 'A');
q('admit', 'A-1', '--by', 'ben', '--approved-lane-c', LINE);
t('AC3 a lane A ticket is no approved lane C one', [rowOf('A-1')?.lane, rowOf('A-1')?.approved_lane_c ?? null], ['A', null]);

// AC6: its worker's question parks it as a question, and the answer sends it back to a worker.
q('set', 'C-1', 'state=running', 'session_id=s-1');
const ASK = 'Two fixes hold: retry the read, or lock the file. Which one?';
t('AC6 it parks on its question', q('park', 'C-1', ASK).status, 0);
t('AC6 the park holds that question and is no session-only park', [rowOf('C-1').state, rowOf('C-1').park?.question, needsSession(rowOf('C-1'))], ['parked', ASK, false]);
const back = q('requeue', 'C-1');
t('AC6 a requeue sends it back to a worker, its approval kept', [back.status, rowOf('C-1').state, rowOf('C-1').approved_lane_c?.line], [0, 'triaged', LINE]);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
