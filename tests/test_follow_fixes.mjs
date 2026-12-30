// suite: follow fixes (a follow step a checker found failing waits on a ticket that fixes it, found or filed)
// layer: L1
// covers: desk/bin/pass/follow-fixes.mjs desk/bin/pass/follow-fixes-run.mjs desk/bin/follow-waits.mjs
// Pure functions, and the filing against a fake context.
import { existsSync, readFileSync } from 'node:fs';
import { createdJiraKey, jiraSized } from '../desk/bin/desk-env.mjs';
import { checkOf, followComment, followDueSince, foundText } from '../desk/bin/follow-steps.mjs';
import { describeWait, fixOf, followHold, waitCond } from '../desk/bin/follow-waits.mjs';
import { decideFollowSteps } from '../desk/bin/pass/follow-steps.mjs';
import { checkWait, decideFollowWaits } from '../desk/bin/pass/follow-waits.mjs';
import { FIX_RETRY_MS, checkFiles, decideFollowFixes, followBug, namingJql, namingTicket } from '../desk/bin/pass/follow-fixes.mjs';
import { fileFix, findFix, fixInProduction, heldMerge, mayFileFixes } from '../desk/bin/pass/follow-fixes-run.mjs';
import { lintTicket } from '../desk/bin/ticket-lint.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const T = scratch('desk-follow-fixes-');

const NOW = Date.parse('2026-11-20T12:00:00.000Z');
const OUT_AT = Date.parse('2026-11-19T11:00:00.000Z');
const RUN = 'https://github.com/acme/x/actions/runs/9';
const CI = { step: 'the CI run on main is green', row: null };
const E2E = { step: 'the scheduled E2E run on main passes journeys/booking.spec.ts', row: null };
const failed = (s, more = {}) => ({ ...s, pr: 7, result: 'fail', found: 'run 9 failed lint', evidence: RUN, at: '2026-11-20T11:30:00.000Z', ...more });
const merged = (more = {}) => ({ key: 'A-1', state: 'done', result: { pr: 7 }, merged_at: '2026-11-19T11:00:00.000Z', follow_on: [CI], follow_checks: [failed(CI)], ...more });

// One pass of the step on ticket `x`: its actions, and the ticket as its write leaves it.
const pass = (x, { files = true, dry = false, now = NOW, found = { key: null }, filed = { key: 'A-9' } } = {}) => {
  const acts = [], steps = decideFollowFixes({ tickets: { [x.key]: x }, out: new Map([[x.key, OUT_AT]]), files, now, dry });
  for (let r = steps.next(); !r.done;) {
    const a = r.value;
    acts.push(a);
    r = steps.next(a.type === 'find' ? (typeof found === 'function' ? found(a.step) : found) : a.type === 'file' ? filed : undefined);
  }
  const set = acts.find((a) => a.type === 'set');
  const after = set ? { ...x, ...Object.fromEntries(set.fields.map((f) => [f.slice(0, f.indexOf('=')), JSON.parse(f.slice(f.indexOf('=') + 1))])) } : x;
  return { acts, types: acts.map((a) => a.type).join(), after };
};
// The waits step, then the follow steps, of a later pass, the fixing ticket's Jira status being `status`.
const later = (x, status, now) => {
  const read = { ticket: () => status, landed: () => ({ landed: true, open: [] }) };
  const steps = decideFollowWaits({ tickets: { [x.key]: x }, out: new Map([[x.key, OUT_AT]]), now, dry: false });
  let after = x;
  for (let r = steps.next(); !r.done;) {
    if (r.value.type === 'set') after = { ...after, follow_waits: JSON.parse(r.value.fields[0].replace('follow_waits=', '')) };
    r = steps.next(r.value.type === 'check' ? checkWait(r.value.cond, read) : undefined);
  }
  return { after, acts: decideFollowSteps({ tickets: { [x.key]: after }, labels: [], out: new Map([[x.key, OUT_AT]]), held: new Set([`${x.key}:merge`]), alive: new Set(), now }) };
};

// ---- the decision ----------------------------------------------------------
{
  const { types, acts, after } = pass(merged());
  t('AC1 a failed step no ticket names gets one filed', types, 'find,file,out,set');
  t('AC1 the filing is given the step with what was found and the run', j(acts[1].steps.map((x) => [x.step, x.found, x.evidence])), j([[CI.step, 'run 9 failed lint', RUN]]));
  t('AC2 the step is no longer recorded failed, and waits on the ticket that fixes it', `${checkOf(after, CI)} ${describeWait(waitCond(after, CI))}`, 'null A-9 done');
  t('AC2 it waits from the same pass on, with no other read', j(followHold(after, CI, OUT_AT, NOW)), j({ waiting: true, on: 'A-9 done', note: null }));
  t('a later pass files nothing more for it', pass(after).types, '');

  const open = later(after, 'indeterminate', NOW + 60000);
  t('AC3 while the ticket is open no checker runs', j(open.acts), '[]');
  // Days on, so the second check is inside its own time and not the merge's.
  const at = NOW + 5 * 24 * 60 * 60 * 1000;
  const done = later(open.after, 'done', at);
  t('AC3 once it is done the next pass checks the step again', j(done.acts), j([{ type: 'start', key: 'A-1', steps: [CI] }]));
  const still = { ...done.after, follow_checks: [failed(CI, { result: 'pending', at: new Date(at).toISOString() })] };
  t('AC3 a run still going then is checked again too', later(still, 'done', at + 11 * 60 * 1000).acts.map((a) => a.type).join(), 'start');

  const twice = { ...done.after, follow_checks: [failed(CI, { found: 'run 12 failed lint', at: new Date(at).toISOString() })] };
  t('AC4 a step that fails again after its ticket was done gets no second ticket', pass(twice, { now: at }).types, '');
  t('AC4 and what was found first is kept', j(fixOf(twice, CI).first), j({ found: 'run 9 failed lint', evidence: RUN, at: '2026-11-20T11:30:00.000Z' }));
}
{
  const { types, after } = pass(merged(), { found: { key: 'A-5' } });
  t('AC5 with an open ticket that names the check none is filed, and the step waits on it', `${types} ${describeWait(waitCond(after, CI))}`, 'find,out,set A-5 done');
}
t('AC6 with filing not allowed nothing is done', pass(merged(), { files: false }).types, '');
{
  const no = (c) => pass(merged({ follow_checks: [c] })).types;
  t('AC7 a step not checked, broken, pending, passed or failed for want of a verdict gets no ticket',
    [failed(CI, { result: 'unchecked', retried: true }), failed(CI, { result: 'broken' }), failed(CI, { result: 'pending' }), failed(CI, { result: 'pass' }),
      failed(CI, { found: 'the follow-step checker gave no FOLLOW_RESULT: line' })].map(no).join(''), '');
}
{
  const two = merged({ follow_on: [CI, E2E], follow_checks: [failed(CI), failed(E2E)] });
  const { acts, after } = pass(two);
  t('AC8 two failed steps of one ticket are one filing', j(acts.filter((a) => a.type === 'file').map((a) => a.steps.length)), '[2]');
  t('AC8 and both wait on it', [CI, E2E].map((s) => describeWait(waitCond(after, s))).join(), 'A-9 done,A-9 done');
  const mixed = pass(two, { found: (s) => ({ key: s.step === E2E.step ? 'A-5' : null }) });
  t('AC5 a step with a ticket already is left out of the one filed for the other',
    `${j(mixed.acts.find((a) => a.type === 'file').steps.map((x) => x.step))} ${[CI, E2E].map((s) => fixOf(mixed.after, s).key).join()}`, `${j([CI.step])} A-9,A-5`);
}
{
  const { after, acts } = pass(merged(), { filed: { why: 'desk-jira create was refused (400 Size)' } });
  t('AC9 a refused filing keeps the step failed, with the reason', `${checkOf(after, CI).result} ${fixOf(after, CI).refused} ${waitCond(after, CI)}`, 'fail desk-jira create was refused (400 Size) null');
  t('AC9 and the pass says so', acts.some((a) => a.type === 'out' && a.line.includes('listed in needs-you: desk-jira create was refused (400 Size)')), true);
  t('AC9 it is not tried again at once, and is later', `${pass(after, { now: NOW + 60000 }).types}|${pass(after, { now: NOW + FIX_RETRY_MS }).types}`, '|find,file,out,set');
  const woken = (x, now) => followDueSince({ 'A-1': x }, NOW + 1, () => OUT_AT, now);
  t('AC9 an idle batch is woken for that try, and not for a step whose ticket was filed', [woken(after, NOW + FIX_RETRY_MS - 1), woken(after, NOW + FIX_RETRY_MS), woken(pass(merged()).after, NOW + FIX_RETRY_MS)].join(), 'false,true,false');
  const unread = pass(merged(), { found: { why: 'timed out' } });
  t('AC9 with the search unread none is filed, as one may be there', `${unread.types} ${fixOf(unread.after, CI).refused}`, 'find,out,set whether an open ticket already names it could not be read (timed out)');
}
t('a dry run looks for nothing and records nothing', pass(merged(), { dry: true }).types, 'out');
t('a ticket whose steps are settled is left alone', pass(merged({ follow_on_done: 'x' })).types, '');
{
  const set = pass(merged()).acts.find((a) => a.type === 'set');
  t('nothing is recorded once the person has settled the step meanwhile', `${set.when(merged())} ${set.when(merged({ follow_on_done: 'x' }))}`, 'true false');
}

// ---- the ticket a check already has ----------------------------------------
{
  const issue = (key, text, more = {}) => ({ key, fields: { summary: 's', description: text, issuetype: { name: 'Bug' }, ...more } });
  const own = { own: 'A-1', pr: 7 };
  t('a check is named by the test file in its text, else by the one the checker found', j([checkFiles(E2E), checkFiles({ ...CI, found: 'tests/test_x.mjs failed' }), checkFiles({ step: 'page.test.tsx passes' })]), j([['booking.spec.ts'], ['test_x.mjs'], []]));
  t('AC5 the search asks for open tickets naming it', namingJql('A', E2E), 'project = A AND statusCategory != Done AND text ~ "\\"booking.spec.ts\\"" ORDER BY created DESC');
  t('AC5 a ticket naming the test file is the one', namingTicket([issue('A-4', 'fix the booking page'), issue('A-5', 'e2e/journeys/booking.spec.ts times out')], E2E, own), 'A-5');
  t('a longer file name is another check', namingTicket([issue('A-5', 'rebooking.spec.ts and booking.spec.tsx')], E2E, own), null);
  t('neither the ticket that left the step nor an epic is one', namingTicket([issue('A-1', 'booking.spec.ts'), issue('A-2', 'booking.spec.ts', { issuetype: { name: 'Epic' } }), issue('A-3', 'booking.spec.ts', { issuetype: { name: 'Initiative', hierarchyLevel: 1 } })], E2E, own), null);
  const story = { issuetype: { name: 'Story' } };
  t('AC5 a step naming no test is matched by its words, on a Bug or beside its PR',
    [issue('A-6', 'The CI run on main is green, PR #8'), issue('A-7', 'The CI run on main is green, PR #7', story), issue('A-8', 'The CI run on main is green, PR #8', story), issue('A-9', 'The CI run is red')].map((i) => namingTicket([i], CI, own)).join(), 'A-6,A-7,,');
  const two = { step: 'the E2E run passes a.spec.ts and b.spec.ts', row: null };
  t('AC5 of several test files a step names, the one the checker found failing is the check',
    [{ found: 'a.spec.ts timed out' }, { found: 'the run failed' }].map((f) => namingTicket([issue('A-5', 'a.spec.ts fails on main')], { ...two, ...f }, own)).join(), 'A-5,');
  const { body } = followBug(merged(), [failed(CI)], { repo: 'acme/x', base: 'main', today: '2026-11-20' });
  t('so the Bug desk filed for it is found again', namingTicket([issue('A-9', { type: 'doc', content: body.split('\n').map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) })], CI, own), 'A-9');
}

// ---- the Bug ----------------------------------------------------------------
{
  const odd = { step: 'read the run by hand: is it green? TODO decide on production', row: null };
  const { summary, body } = followBug(merged(), [failed(CI), failed(odd, { found: 'the operator has to decide' })], { repo: 'acme/x', base: 'main', today: '2026-11-20' });
  t('AC1 AC8 the Bug holds each step, what was found, the run and the merged PR', [CI.step, odd.step, 'run 9 failed lint', 'the operator has to decide', RUN, 'https://github.com/acme/x/pull/7'].every((x) => body.includes(x)), true);
  t('AC8 its summary counts them', summary, '2 checks after PR #7 merged fail: the CI run on main is green');
  t('AC1 it passes the ticket lint, whatever the steps say', j(lintTicket({ text: body, type: 'Bug', size: 'S', key: null }, { keyPattern: 'A-[0-9]+' }).filter((f) => f.severity === 'blocking')), '[]');
  const ledger = followBug(merged(), [failed({ step: 'run allowance-runs --days 14' }, { found: '4.2 points' })], { repo: 'acme/x', base: 'main', today: '2026-11-20' }).body;
  t('figures that stay on this computer stay off it', `${ledger.includes('4.2')} ${ledger.includes('stay on this computer')}`, 'false true');
}

// ---- the filing ---------------------------------------------------------------
{
  const calls = [];
  const ctx = (out, { ok = true, perm = 'yes', onJira = true, project = ['A'] } = {}) => ({
    state: T, onJira, GH_REPO: 'acme/x', REPO_DEFAULT: 'main', PASS_AT: '2026-11-20T12:00:00.000Z', queue: () => ({ tickets: { 'A-1': merged() } }),
    E: { permission: () => perm, configValues: () => project, jiraSized: (body, size) => jiraSized(body, size, 'Size'), createdJiraKey },
    shOut: (cmd, args) => { calls.push({ cmd, args, body: readFileSync(args[3], 'utf8') }); return { ok, out }; },
  });
  const act = { key: 'A-1', steps: [failed(CI, { found: 'sent to jo@example.test' })] };
  t('AC1 one Bug is created, and its key read back', j([fileFix(ctx('created A-9'), act), calls.length, calls[0].cmd, calls[0].args.slice(0, 2), calls[0].args[4]]), j([{ key: 'A-9' }, 1, 'desk-jira', ['create', 'Bug'], 'Size=S']));
  t('its body holds no email address, and its file is gone', `${calls[0].body.includes('jo@example')} ${calls[0].body.includes(CI.step)} ${existsSync(calls[0].args[3])}`, 'false true false');
  t('AC9 a refusal gives what Jira said', /^desk-jira create was refused \(400 Size is required\)/.test(fileFix(ctx('400 Size is required', { ok: false }), act).why), true);
  t('one created and then failed on is not filed again', j(fileFix(ctx('created A-9\nassign failed', { ok: false }), act)), j({ key: 'A-9' }));
  t('AC6 filing needs Jira and §3 jira-create yes', j([mayFileFixes(ctx('')), mayFileFixes(ctx('', { perm: 'ask' })), mayFileFixes(ctx('', { onJira: false }))]), '[true,false,false]');
  const find = (r, c = ctx('')) => j(findFix(c, { key: 'A-1', step: failed(E2E) }, () => r));
  const hit = { key: 'A-5', fields: { description: 'booking.spec.ts', issuetype: { name: 'Bug' } } };
  t('AC5 the search gives the ticket, none, or why it could not be read',
    [find({ ok: true, issues: [hit] }), find({ ok: true, issues: [] }), find({ ok: false, why: 'timed out' }), find({ ok: true, issues: [], more: true }), find(null, ctx('', { project: [] }))].join('\n'),
    [j({ key: 'A-5' }), j({ key: null }), j({ why: 'timed out' }), j({ why: 'more than 50 open tickets match, and none of the newest names it' }), j({ why: 'config §4 Jira project is unset' })].join('\n'));
}

// ---- an app step, and what is said ------------------------------------------------
{
  const app = { step: 'run desk-app-check: it reports no fault', row: null };
  const x = { ...merged({ follow_on: [app], follow_checks: [failed(app)], pr_status: { merge_commit: 'a'.repeat(40) } }) };
  t('an app step waits on its fix and on the release that holds it', j(waitCond(pass(x).after, app)), j({ kind: 'release-holds', sha: 'a'.repeat(40), also: { kind: 'ticket-done', ticket: 'A-9' }, fix: 'A-9' }));
  const cond = waitCond(pass(x).after, app), fix = { key: 'A-9', pr_status: { merge_commit: 'b'.repeat(40), url: 'u9' } };
  const held = (tickets, lastMerge, c = cond) => { const m = heldMerge({ tickets: { 'A-1': x, ...tickets } }, 'A-1', c, lastMerge); return m.error ?? m.sha.slice(0, 1); };
  t('that release is the one holding the fix\'s merge, read from GitHub where this queue has not recorded it',
    [held({ 'A-9': fix }, () => 'c'), held({ 'A-9': { key: 'A-9' } }, () => 'c'), held({}, () => 'c')].join(), 'b,c,c');
  t('one whose merge cannot be read never passes for installed', held({}, () => undefined), 'the merge commit of A-9, which fixes it, could not be read');
  t('its own merge stands where the fix had no PR, or nothing fixes it', [held({}, () => null), held({}, () => 'c', { ...cond, fix: undefined })].join(), 'a,a');
}

// ---- a step judged on a live read (DS-2027) ------------------------------------------
{
  const read = { name: 'nightly-log', at: '2026-11-20T11:00:00.000Z', since: '2026-11-20T11:00:00.000Z' };
  const step = (after) => ({ step: 'the nightly log shows the export ran', row: null, live_read: 'nightly-log', ...(after ? { after } : {}) });
  const x = (s) => merged({ follow_on: [s], follow_checks: [failed(s, { found: 'the words are in /home/jo/reads/9.json', evidence: '/home/jo/reads/9.out', read })] });
  const { acts } = pass(x(step()));
  const { body } = followBug(merged(), acts.find((a) => a.type === 'file').steps, { repo: 'acme/x', base: 'main', today: '2026-11-20' });
  t('the Bug for a failed live read names the read and its verdict, never its files on this computer',
    `${body.includes('/home/jo')} ${body.includes('it does not hold, judged on live read nightly-log')} ${body.includes('which stays on this computer')}`, 'false true true');
  const woken = (now) => followDueSince({ 'A-1': pass(x(step()), { filed: { why: 'refused' } }).after }, NOW + 1, () => OUT_AT, now);
  t('AC9 a refused filing for one is tried again on the same interval', [woken(NOW + FIX_RETRY_MS - 1), woken(NOW + FIX_RETRY_MS)].join(), 'false,true');

  const prod = step('production'), after = pass(x(prod)).after, cond = waitCond(after, prod);
  t('one gated on production waits until production runs its fix', `${describeWait(cond)}|${describeWait(waitCond(pass(x(step())).after, step()))}`, 'A-9 done and in production|A-9 done');
  t('and is held back as any step waiting on its fix', followHold(after, prod, OUT_AT, NOW).waiting, true);
  const reads = (done, produced) => ({ ticket: () => (done ? 'done' : 'new'), landed: () => ({ landed: true, open: [] }), produced: () => produced });
  t('it is due only once the ticket is done and production runs its code',
    j([checkWait(cond, reads(false, { holds: true })).holds, checkWait(cond, reads(true, { holds: false })).holds, checkWait(cond, reads(true, { holds: true })).holds]), '[false,false,true]');
  const sha = 'b'.repeat(40), judged = [];
  const gate = (held) => (qx, tk, s) => { judged.push([tk.pr_status?.merge_commit?.slice(0, 1) ?? tk.key, s.after]); return held ? { held, note: null, on: 'production' } : { held, note: null }; };
  const qx = (more) => ({ tickets: { 'A-1': after, ...more } });
  t('production is asked for the fix\'s merge, read from GitHub where this queue has not recorded it, or the step\'s own where the fix had none',
    j([fixInProduction(qx({ 'A-9': { key: 'A-9', pr_status: { merge_commit: sha } } }), 'A-1', cond, gate(true), () => 'c').holds, fixInProduction(qx(), 'A-1', cond, gate(false), () => 'c').holds, fixInProduction(qx(), 'A-1', cond, gate(true), () => null).holds, judged]),
    j([true, false, true, [['b', 'production'], ['c', 'production'], ['A-1', 'production']]]));
  const unchecked = { held: true, note: 'production could not be checked' }, live = { held: true, note: null, on: 'production' };
  const fixGate = (ownGate) => fixInProduction(qx(), 'A-1', cond, (q, tk) => (tk.key === 'A-1' ? ownGate : unchecked), () => 'c');
  t('where production cannot be checked for the fix alone it is an error, and where it cannot for the step either the read is made', j([fixGate(live), fixGate(unchecked)]), j([{ error: unchecked.note }, { holds: true }]));
  t('a merge that cannot be read never passes for production',fixInProduction(qx(), 'A-1', cond, gate(true), () => undefined).error, 'the merge commit of A-9, which fixes it, could not be read');
}
t('the PR comment says a failed step waits on a ticket only where desk files one', [true, false].map((files) => /\n(A failed step waits|Each failed step is listed)/.exec(followComment('A-1', [failed(CI)], { files }))?.[1]).join(), 'A failed step waits,Each failed step is listed');
t('and so does the pass report', foundText([failed(CI)], { files: true }), 'passed 0 and failed 1, each waiting on a ticket that fixes it, or listed in needs-you');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
