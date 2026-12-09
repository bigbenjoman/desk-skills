// suite: a held PR gone red (DS-1503: a merge hold stops only the merge, never the fix tries)
// layer: L1
// The recurrence check for PR #2382: a ticket whose PR is under a §4 Merge hold turns red on its head.
// The pass must send it back to a worker on the PR, as it does a PR with no hold, and the hold's item
// must not ask the person to merge it while it is red: it states the head's check state, and offers the
// merge only once every required check is green.
import { cloudFixMsg } from '../desk/bin/cloud-worker.mjs';
import { WORKER_COMMAND_IDS } from '../desk/bin/desk-env.mjs';
import {
  heldCheckWords,
  heldChecks,
  needText,
  prWhy,
  shownState,
} from '../desk/bin/desk-q-model.mjs';
import {
  fixCall,
  fixTask,
} from '../desk/bin/fix-tries.mjs';
import { evaluateGate } from '../desk/bin/gate.mjs';
import {
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CONF = join(mkdtempSync(join(tmpdir(), 'held-red-')), 'desk-config.json');
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const HEAD = 'b'.repeat(40);
const ok = (name) => ({ name, status: 'completed', conclusion: 'success', runId: '1' });
const red = (name, runId) => ({ name, status: 'completed', conclusion: 'failure', runId });
const running = (name) => ({ name, status: 'in_progress', conclusion: null, runId: '3' });
const HOLD = 'merge hold: the release lane changes ship only after a person reads the plan — desk/bin/release*.mjs, 1 file(s), e.g. desk/bin/release-lane.mjs';
const status = (checks) => ({ pr: 2382, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: HEAD, checks, at: '2026-12-09T19:55:00Z' });
const ticket = (checks, o = {}) => ({ key: 'DS-1429', state: 'done', result: { pr: 2382 }, merge_blocked: HOLD, pr_status: status(checks), ...o });
const REQUIRED = ['plan', 'tests'];
const fixCtx = { repo: 'acme/desk', base: 'main', required: REQUIRED, advisory: [], reruns: () => 2, cooledDown: true, waived: () => false, conflictFiles: () => null };
const qCtx = (o = {}) => ({ required: REQUIRED, advisory: [], rerunsRun: false, merges: true, ...o });
const view = (tk, ctx = qCtx()) => ({ state: shownState({ tickets: { [tk.key]: tk } }, tk, ctx), why: prWhy({ q: { tickets: { [tk.key]: tk } }, ctx }, tk) });
const spent = [{ try: 1, head: 'a'.repeat(40), kind: 'checks' }, { try: 2, head: HEAD, kind: 'checks' }];

// AC1/AC4: held and red, a try left: the pass sends it to a worker on the PR.
const redChecks = [red('plan', '901'), red('tests', '902')];
const held = ticket(redChecks);
const call = fixCall(held, held.pr_status, fixCtx);
t('AC1 a held PR red on its required checks is sent back to a worker on the PR', call?.call, 'requeue');
t('AC1 the try names the failing checks', call?.fix?.what, 'red: plan, tests');
t('AC1 as one with no hold is', fixCall({ ...held, merge_blocked: null }, held.pr_status, fixCtx)?.call, call?.call);

// AC1/AC4: needs-you drops the merge step while a worker repairs it: the row is merging, not the person's.
const v = view(held);
t('AC1 desk-q shows it merging while a worker repairs it', v.state, 'merging');
t('AC1 needs-you has no item for it (no need reason)', v.why, null);
t('AC1 with the merge driver rerunning it, too', view(held, qCtx({ rerunsRun: true })).state, 'merging');

// Once green again, the hold's item is back, and only then is it a merge step.
const green = view(ticket([ok('plan'), ok('tests')]));
t('AC1 green again: the hold item is listed', `${green.state} ${green.why?.code}`, 'needs hold');
t('AC3 the green hold item states its checks are green', heldCheckWords(green.why.checks), 'green');

// AC3: with its tries spent and still red, the item is listed, naming the failing checks, not as a merge.
const stuck = view(ticket(redChecks, { fix_tries: spent }));
t('AC3 tries spent: the hold item is listed', `${stuck.state} ${stuck.why?.code}`, 'needs hold');
t('AC3 it names the failing checks', heldCheckWords(stuck.why.checks), 'failing: plan, tests');

// AC3: running checks are said as running.
const run = view(ticket([ok('plan'), running('tests')]));
t('AC3 running checks: the item says they are running', heldCheckWords(run.why.checks), 'running');
t('AC3 heldChecks reads a red advisory check as green', heldChecks(evaluateGate([ok('plan'), ok('tests'), red('lint', '9')], { required: REQUIRED, advisory: ['lint'] })).state, 'green');

// AC3: a hold whose desk check failed offers no merge either while its head is not green, in desk-q as in needs-you.
const failedTk = ticket([ok('plan'), running('tests')], { merge_blocked: `${HOLD}; check \`plan-read\` failed at 1234abcde: it exited 2` });
const failedRow = needText({ q: { tickets: { [failedTk.key]: failedTk } }, ctx: qCtx() }, { t: failedTk, k: 'needs', pr: 2382 });
t('AC3 a failed hold check on a running head: desk-q says so and offers no merge yet', /checks running · settle it; merge it once its checks are green$/.test(failedRow), true);

// AC2: a cloud session, which has no desk to read §4 Format, is given its commands to run after the merge.
writeFileSync(CONF, JSON.stringify({ 'format-cmd': ['node tests/import_order.mjs --fix desk/bin/*.mjs'] }));
process.env.DESK_CONFIG_FILE = CONF;
const cloud = cloudFixMsg({ pr: 2382, branch: 'fix/x', fix: { kind: 'conflict', base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, files: ['a.mjs'] }, rules: [] });
t('AC2 a cloud conflict try runs §4 Format after the merge, before the push', cloud.includes('After the merge, before you push, run `node tests/import_order.mjs --fix desk/bin/*.mjs` on the merged tree, and commit what it changes in a commit of its own.'), true);

// AC2: a worker that merges the base in runs §4 Format on the merged tree and commits its fixes before it pushes.
const fixOf = (kind) => fixTask({ key: 'DS-1429', fix: { kind, base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, what: 'x', files: ['a.mjs'] } });
const FORMAT = /merge origin\/main into your branch[^:]*then run each item `desk-env cmds format-cmd` prints[^:]*commit what it changes, in a commit of its own, before you push/;
t('AC2 a conflict try runs the format fixes after the merge, before the push', FORMAT.test(fixOf('conflict')), true);
t('AC2 so does a sync try', FORMAT.test(fixOf('sync')), true);
t('AC2 a worker may run §4 Format', WORKER_COMMAND_IDS.includes('format-cmd'), true);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
