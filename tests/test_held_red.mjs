// suite: a held PR gone red (DS-1503: a merge hold stops only the merge, never the fix tries)
// layer: L1
// The recurrence check for PR #2382: a ticket whose PR is under a §4 Merge hold turns red on its head.
// The pass must send it back to a worker on the PR, as it does a PR with no hold, and the hold's item
// must not ask the person to merge it while it is red: it states the head's check state, and offers the
// merge only once every required check is green.
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// The person's own desk config and state must not reach the suite: a real config (its merge holds,
// required checks, a stuck ticket's state) changed what needs-you lists. So HOME and every desk path
// point into the scratch dir before any desk module loads.
const T = scratch('held-red-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const { cloudFixMsg } = await import('../desk/bin/cloud-worker.mjs');
const { mergeFixRows } = await import('../desk/bin/config-schema.mjs');
const { WORKER_COMMAND_IDS } = await import('../desk/bin/desk-env.mjs');
const { heldCheckWords, heldChecks } = await import('../desk/bin/desk-q-merge-holds.mjs');
const { needText, prWhy, shownState } = await import('../desk/bin/desk-q-model.mjs');
const { fixBrief, fixCall, fixTask, formatScope } = await import('../desk/bin/fix-tries.mjs');
const { evaluateGate } = await import('../desk/bin/gate.mjs');
const { prUnreads } = await import('../desk/bin/pass/pr-unread.mjs');
const { FORMAT_REFUSAL, updateBranch } = await import('../desk/bin/pass/undraft-run.mjs');

const CONF = join(T, 'desk-config.json');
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
const failedTk = ticket([ok('plan'), running('tests')], { merge_blocked: `${HOLD}; check \`plan-read\` failed at ${HEAD.slice(0, 9)}: it exited 2` });
const failedRow = needText({ q: { tickets: { [failedTk.key]: failedTk } }, ctx: qCtx() }, { t: failedTk, k: 'needs', pr: 2382 });
t('AC3 a failed hold check on a running head: desk-q says so and offers no merge yet', /checks running · settle it; merge it once its checks are green$/.test(failedRow), true);

// AC2: a cloud session, which has no desk to read §4 Format, is given its commands to run after the merge.
writeFileSync(CONF, JSON.stringify({ 'format-cmd': ['node tests/import_order.mjs --fix desk/bin/*.mjs'] }));
process.env.DESK_CONFIG_FILE = CONF;
const cloud = cloudFixMsg({ pr: 2382, branch: 'fix/x', fix: { kind: 'conflict', base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, files: ['a.mjs'] }, rules: [] });
t('AC2 a cloud conflict try runs §4 Format after the merge, before the push', cloud.includes('After the merge, before you push, run `node tests/import_order.mjs --fix desk/bin/*.mjs` on the merged tree, and commit what the format scope keeps in a commit of its own.'), true);

// AC2: a worker that merges the base in runs §4 Format on the merged tree and commits its fixes before it pushes.
const fixOf = (kind) => fixTask({ key: 'DS-1429', fix: { kind, base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, what: 'x', files: ['a.mjs'] } });
const FORMAT = /merge origin\/main into your branch[^:]*then run each item `desk-env cmds format-cmd` prints \(§4 Format\), and, where `desk-env list fix-checks` [^:]*maps a check to `codegen`, each item `desk-env cmds codegen-cmd` prints \(§4 Codegen\)[^:]*commit what the format scope keeps, and what codegen generates, in a commit of its own, before you push/;
t('AC2 a conflict try runs the format fixes after the merge, before the push', FORMAT.test(fixOf('conflict')), true);
t('AC2 so does a sync try', FORMAT.test(fixOf('sync')), true);
t('AC2 a worker may run §4 Format', WORKER_COMMAND_IDS.includes('format-cmd'), true);

// AC2: the merge driver and the pass never bring the base in with gh pr update-branch where §4 Format
// names a command. The driver records `base_sync` at the head, and the pass sends a sync try for it.
const behindTk = ticket([ok('plan'), ok('tests')], { merge_blocked: null, base_sync: { head: HEAD, at: '2026-12-10T00:00:00Z', why: 'BEHIND' } });
const behindSt = { ...behindTk.pr_status, mergeState: 'BEHIND' };
const sync = fixCall(behindTk, behindSt, { ...fixCtx, formatBase: true, refreshBase: true });
t('AC2 a branch the driver would update goes to a sync try where §4 Format is set', `${sync?.call} ${sync?.fix?.kind} ${sync?.fix?.format}`, 'requeue sync true');
t('AC2 without §4 Format, the driver updates it and no try goes', fixCall(behindTk, behindSt, fixCtx), null);
t('AC2 a base_sync at an older head sends no try', fixCall({ ...behindTk, base_sync: { head: 'c'.repeat(40) } }, behindSt, { ...fixCtx, formatBase: true, refreshBase: true }), null);
t('AC2 with a try already made at this head it is the person\'s', fixCall({ ...behindTk, fix_tries: spent }, behindSt, { ...fixCtx, formatBase: true, refreshBase: true })?.call, 'stuck');
// It stands in for a free gh update, which the driver asks for each time the base moves under a green PR:
// it spends none of the PR's fix tries, and spent ones elsewhere do not stop it.
t('AC2 the sync try is not one of the PR\'s fix tries', `${sync?.fix?.extra} ${sync?.fix?.try}`, 'true 0');
const elsewhere = [{ try: 1, head: 'a'.repeat(40), kind: 'checks' }, { try: 2, head: 'c'.repeat(40), kind: 'checks' }, { try: 2, head: 'd'.repeat(40), kind: 'sync', extra: true }];
t('AC2 fix tries spent at other heads still leave a sync try at this one', fixCall({ ...behindTk, fix_tries: elsewhere }, behindSt, { ...fixCtx, formatBase: true, refreshBase: true })?.call, 'requeue');
const syncBrief = fixBrief({ key: 'DS-1429', fix: sync?.fix ?? {} });
t('AC2 the sync try merges the base, runs §4 Format and the mapped §4 Codegen, and commits their fixes before the push', /merge origin\/main into your branch[^]*then run each item `desk-env cmds format-cmd` prints \(§4 Format\)[^]*each item `desk-env cmds codegen-cmd` prints \(§4 Codegen\), on the merged tree[^]*commit what the format scope keeps, and what codegen generates, in a commit of its own, after the merge commit, before you push/.test(syncBrief), true);

// DS-1590: a formatting command that covers a whole package may change only the try's own files.
writeFileSync(CONF, JSON.stringify({ 'format-cmd': ['pnpm prettier --write .'] }));
const cloudTry = (o = {}) => cloudFixMsg({ pr: 2382, branch: 'fix/x', fix: { kind: 'conflict', base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, files: ['a.mjs'], ...o }, rules: [] });
const treeFix = { check: { command: 'node heads.mjs', output: 'two heads' } };
const prompts = {
  'a conflict try': fixOf('conflict'),
  'a sync try': fixOf('sync'),
  'a merged-tree try': fixTask({ key: 'DS-1429', fix: { kind: 'conflict', base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, what: 'x', ...treeFix } }),
  'the sync try\'s briefing': syncBrief,
  'a cloud conflict try': cloudTry(),
  'a cloud merged-tree try': cloudTry(treeFix),
};
const SCOPE = formatScope('main');
for (const [what, text] of Object.entries(prompts)) {
  t(`DS-1590 AC1 AC2 AC5 ${what} limits formatting to its own files`, text.includes(SCOPE), true);
  t(`DS-1590 AC3 AC5 ${what} does not say to commit everything the formatter changed`, /commit what (it|they) changes?\b/.test(text), false);
}
t('DS-1590 AC1 the scope is the branch\'s diff from its base and the files a merge resolution edited', /^The format scope: format only the files your branch differs on from its base \(`git diff --name-only origin\/main\.\.\.HEAD`[^)]*\) and any file you edited while resolving the merge/.test(SCOPE), true);
t('DS-1590 AC2 a command that takes no files has its other edits discarded before the commit, or is skipped and reported', /cannot be limited to chosen files [^]*discard its edits to every other file \(`git restore \.`\) before you commit[^]*skip formatting and say so in your report/.test(SCOPE), true);
t('DS-1590 AC1 a try that merges nothing in is not told to format', fixOf('checks').includes('format scope'), false);
const commandsFile = readFileSync(new URL('../skills/desk-autopilot/references/worker-contract-stage-3-commands.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
t('DS-1590 AC4 the stage 3 command contract states the same rule', commandsFile.includes(formatScope('<default>')), true);
t('DS-1590 AC3 and no longer says to commit what the formatter changed', /commit what (it|they) changes?\b/.test(commandsFile), false);

// AC2 (fix try 5): the rows a base merge runs are §4 Format, and §4 Codegen where §4 "Checks a format or
// codegen run fixes" maps a check to codegen (triage's reading), each only where it names a command.
const rows = (cfg) => mergeFixRows((id) => cfg[id] ?? null).join(' ');
const MAPPED = ['Static checks: codegen'];
t('AC2 §4 Format alone', rows({ 'format-cmd': ['node fmt.mjs --fix'] }), 'format-cmd');
t('AC2 §4 Codegen with a check mapped to codegen, §4 Format none', rows({ 'format-cmd': ['none'], 'codegen-cmd': ['node gen.mjs'], 'fix-checks': MAPPED }), 'codegen-cmd');
t('AC2 both', rows({ 'format-cmd': ['node fmt.mjs --fix'], 'codegen-cmd': ['node gen.mjs'], 'fix-checks': ['Lint: format', ...MAPPED] }), 'format-cmd codegen-cmd');
t('AC2 §4 Codegen with no check mapped to codegen runs nothing', rows({ 'codegen-cmd': ['node gen.mjs'], 'fix-checks': ['Lint: format'] }), '');
t('AC2 a check mapped to codegen with §4 Codegen none runs nothing', rows({ 'codegen-cmd': ['none'], 'fix-checks': MAPPED }), '');
t('AC2 nothing set', rows({}), '');
const gh = [];
const updCtx = (items) => ({ E: { configValues: () => items, isNone: (v) => /^none$/i.test(String(v).trim()) }, previewSlot: () => ({}), keepSlot() {}, freeSlot() {}, facts: { confirm: () => null }, UNREADS: prUnreads(() => null), GH_REPO: 'acme/desk', shOut: (...a) => { gh.push(a); return { ok: true, out: '' }; } });
const refused = updateBranch(updCtx(['node tests/import_order.mjs --fix desk/bin/*.mjs']), behindTk, 2382, 'fix/x');
t('AC2 the pass runs no gh pr update-branch where §4 Format is set', `${refused.ok} ${gh.length}`, 'false 0');
t('AC2 and says why', refused.out, FORMAT_REFUSAL);
t('AC2 with §4 Format none, it updates as before', `${updateBranch(updCtx(['none']), behindTk, 2382, 'fix/x').ok} ${gh.length}`, 'true 1');
const byRow = (cfg) => ({ ...updCtx([]), E: { configValues: (id) => cfg[id] ?? null } });
const cg = updateBranch(byRow({ 'format-cmd': ['none'], 'codegen-cmd': ['node gen.mjs'], 'fix-checks': MAPPED }), behindTk, 2382, 'fix/x');
t('AC2 §4 Format none but a check mapped to §4 Codegen: the pass runs no gh pr update-branch', `${cg.ok} ${gh.length} ${cg.out === FORMAT_REFUSAL}`, 'false 1 true');
// A cloud session is given §4 Codegen's commands too where a check is mapped to codegen.
writeFileSync(CONF, JSON.stringify({ 'format-cmd': ['none'], 'codegen-cmd': ['node gen.mjs'], 'fix-checks': MAPPED }));
const cloudCg = cloudFixMsg({ pr: 2382, branch: 'fix/x', fix: { kind: 'conflict', base: 'main', pr: 2382, head: HEAD, try: 1, of: 2, files: ['a.mjs'] }, rules: [] });
t('AC2 a cloud conflict try runs the mapped §4 Codegen after the merge', cloudCg.includes('After the merge, before you push, run `node gen.mjs` on the merged tree'), true);
const driver = readFileSync(new URL('../desk/bin/merge-driver.sh', import.meta.url), 'utf8');
const fn = driver.slice(driver.indexOf('\nupdate_branch(){'));
t('AC2 the driver\'s one gh pr update-branch is update_branch\'s', driver.split('gh pr update-branch "$1"').length - 1, 1);
// The format route is every line of update_branch before its `fi`, which the update-branch call follows.
const route = fn.slice(0, fn.indexOf('gh pr update-branch "$1"'));
t('AC2 and it returns before it on the format route', route.indexOf('if format_route; then') > -1 && /\n {4}return 4\n {2}fi\n/.test(route), true);
t('AC2 the driver records base_sync for the pass', /base_sync=/.test(route), true);
// A PR no ticket owns has no worker to merge for it, so the route is a ticket's PR's only
// (test_merge_driver_reruns.sh and test_merge_driver_ticketless.sh run both through the driver).
t('AC2 the driver asks mergeFixRows rather than copying it', [driver.includes('mergeFixRows((id) => configValues(id))'), driver.includes("grep -qiE ': *codegen *$'"), driver.includes('row_set')].join(' '), 'true false false');
t('AC2 the format route is for a PR a ticket owns', driver.includes('\nformat_route(){ [ -n "$FORMAT_SET" ] && [ -z "$TICKETLESS$EPIC_KEY$NO_SYNC" ]; }\n'), true);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
