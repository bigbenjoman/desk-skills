// suite: desk findings (the findings log, DESK_FINDING lines, and the daily filing step)
// layer: L1
// covers: desk/bin/desk-findings.mjs desk/bin/findings-log.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFinding, findingEntry, addFindings, workerFindings, findingsPath, waiting, lastRun, due, file, step, statusLines,
  checkGroups, createdNumber, issueText, commentBody, readRuns, askText, fileCommand, DAY_MS, publicText, batchFor,
  MAX_FINDINGS, MAX_PROMPT_BYTES, withFilingLock, designText, unreadableNote, deskFiles, fileDraft, silentCall, jiraFor, filingPrompt, admitFiled,
  retryDue, retryAdmits, RETRY_ADMIT_MS, refusedAskText,
} from '../desk/bin/desk-findings.mjs';
import { admitResult } from '../desk/bin/desk-env.mjs';
import { tryLockFile, unlockFile } from '../desk/bin/dir-lock.mjs';
import { workerMarkers } from '../desk/bin/harvest.mjs';
import { raisedHash, raisedIn } from '../desk/bin/raised-in.mjs';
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
{
  const big = parseFinding(j({ what: 'w'.repeat(5000), evidence: Array.from({ length: 30 }, (_, i) => `${i}${'e'.repeat(500)}`), fix: 'f'.repeat(5000) })).finding;
  t('a finding\'s fields are clamped as it is read', j([big.what.length, big.fix.length, big.evidence.length, Math.max(...big.evidence.map((e) => e.length))]), j([600, 600, 8, 200]));
}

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
  t('AC4 the same finding read again is not logged twice (its id dedupes it)', addFindings(workerFindings(raws, { ticket: 'ABC-1' }).entries, dir).length, 0);
  const bad = workerFindings(['{nope'], { ticket: 'ABC-1' }).unreadable;
  t('an unreadable line is named, not logged', bad[0].why, 'not JSON');
  t('and its batch-notes line says why it was not recorded', unreadableNote(bad[0]), 'DESK_FINDING not recorded (not JSON): {nope');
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
  const isDeskFile = (p) => p === 'desk/bin/pass/advance.mjs';
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), isDeskFile, model: (p) => { prompt = p; return { payload: groupsFor(a, b), cost: 0.01 }; } });
  t('AC2 it searches the home repo for issues like each finding', calls.filter((c) => c.args[1] === 'list').every((c) => c.args.includes('acme/desk') && c.args.includes('--search')), true);
  t('AC2 the grouping call is shown the findings and the issues the search found', [a.id, b.id, '#40'].every((s) => prompt.includes(s)), true);
  t('no issue body from the public repo reaches the grouping call, nor is one asked for', [prompt.includes(EXISTING.body), calls.some((c) => c.args[1] === 'list' && c.args.join(' ').includes('body'))].join(), 'false,false');
  t('AC4 a finding matching an existing issue is a comment on it, not a new issue', j(r.commented.map((x) => [x.number, x.ids])), j([[40, [a.id]]]));
  t('AC4 the other is filed as a new issue', j(r.filed.map((x) => [x.number, x.title, x.ids])), j([[77, 'fix(triage): a two-file change is not lane C', [b.id]]]));
  const body = calls.find((c) => c.args[1] === 'create').input;
  t('AC2 the new issue is in desk-skills issue format', ['## What happens', '## Acceptance criteria', '1. A two-file change', '## Design', '## Out of scope', '## Verification'].every((s) => body.includes(s)), true);
  t('the public issue carries neither the ticket key nor the worker\'s own words', ['ABC-2', F2.fix, F2.what].some((s) => body.includes(s)), false);
  t('it names its finding by id, for the next run\'s dedupe', body.includes(`<!-- desk-finding:${b.id} -->`), true);
  const comment = calls.find((c) => c.args[1] === 'comment').input;
  t('the comment carries the model\'s note and only the evidence that is desk\'s own file', j(['Seen again on a second ticket.', 'desk/bin/pass/advance.mjs:180', 'ABC-1', F1.fix].map((s) => comment.includes(s))), j([true, true, false, false]));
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
  t('AC2 at no the step files nothing', j(step(dir, { perm: 'no', deps, now: clock(NOW) })), j({ lines: [] }));
  const asked = [];
  const r = step(dir, { perm: 'ask', deps, now: clock(NOW), ask: (text) => { asked.push(text); return { added: true }; } });
  t('AC2 at ask it hands the person the command, and files nothing', j([asked, waiting(dir).length]), j([[askText(dir)], 2]));
  t('the ask says the repo is public and offers a dry run first', ['public', 'file --dry-run', 'file --approved'].every((s) => asked[0].includes(s)), true);
  t('AC2 and says so once', r.lines.length, 1);
  t('AC2 an ask already recorded is not said again', step(dir, { perm: 'ask', deps, now: clock(NOW), ask: () => ({ added: false }) }).lines.length, 0);
  t('AC2 at yes it files', step(dir, { perm: 'yes', deps, now: clock(NOW) }).lines[0], 'desk findings → acme/desk: filed #77 fix(triage): a two-file change is not lane C, commented on #40');
  t('AC2 at most once a day', step(dir, { perm: 'yes', deps, now: clock(NOW + DAY_MS - 1) }).lines.length, 0);
}

// DS-1820: in a repo other than desk's home repo, the step fires at most once a day while a finding
// waits, and records its run in that repo's own state folder.
{
  const { dir, a, b } = seed();
  const deps = { gh: stubGh().gh, target: () => 'acme/desk', privateNames: () => ['client/app', 'app'], model: () => ({ payload: groupsFor(a, b) }) };
  const runs = () => readRuns(dir).filter((x) => x.kind === 'run');
  t('DS-1820 AC2 a non-home repo\'s step fires', step(dir, { perm: 'yes', deps, now: clock(NOW) }).lines[0], 'desk findings → acme/desk: filed #77 fix(triage): a two-file change is not lane C, commented on #40');
  t('DS-1820 AC2 its run is recorded in that repo\'s state folder, naming the home repo it filed to', j(runs().map((x) => [x.at, x.repo, x.filed, x.commented])), j([[new Date(NOW).toISOString(), 'acme/desk', 1, 1]]));
  t('DS-1820 AC2 a second step the same day does not fire', j([step(dir, { perm: 'yes', deps, now: clock(NOW + DAY_MS - 1) }).lines.length, runs().length]), j([0, 1]));
  t('DS-1820 AC2 with nothing waiting a day on, no run is due', j([due(dir, NOW + DAY_MS), step(dir, { perm: 'yes', deps, now: clock(NOW + DAY_MS) }).lines.length, runs().length]), j([false, 0, 1]));
  const c = findingEntry({ finding: { what: 'a new defect in the client repo', evidence: ['app'], fix: 'fix it' }, source: 'worker', ticket: 'APP-3', at: new Date(NOW + DAY_MS).toISOString() });
  addFindings([c], dir);
  const again = { ...deps, model: () => ({ payload: { groups: [{ ids: [c.id], match: 40, comment: 'Seen again.' }] } }) };
  t('DS-1820 AC2 a finding recorded later makes it due, and the next step fires once more', j([due(dir, NOW + DAY_MS), step(dir, { perm: 'yes', deps: again, now: clock(NOW + DAY_MS) }).lines.length > 0, runs().length]), j([true, true, 2]));
}

// The model's groups are checked before anything is filed.
{
  const fs = [findingEntry({ finding: F1, source: 'pass', ticket: null })];
  const g = checkGroups({ groups: [{ ids: [fs[0].id, 'unknown'], title: 'x', what: 'y', acs: [] }] }, fs, []);
  t('a new issue without criteria is dropped', j([g.issues.length, g.dropped.length]), j([0, 1]));
  const two = checkGroups({ groups: [{ ids: [fs[0].id], match: 40 }, { ids: [fs[0].id], match: 40 }] }, fs, [EXISTING]);
  t('a finding is used by one group only', two.comments.length, 1);
  const echoed = checkGroups({ groups: [{ ids: [fs[0].id], match: 40, comment: `Again: ${F1.what}.` }, { ids: [fs[0].id], title: 't', what: `It ${F1.fix} first.`, acs: ['a'] }] }, fs, [EXISTING]);
  t('a group repeating eight of a finding\'s own words in a row is dropped, as a comment or a new issue', j([echoed.comments.length, echoed.issues.length, echoed.dropped.length]), j([0, 0, 2]));
  t('a rewrite sharing a few words is kept', checkGroups({ groups: [{ ids: [fs[0].id], match: 40, comment: 'The pass parked a worker that was waiting.' }] }, fs, [EXISTING]).comments.length, 1);
  const priv = [findingEntry({ finding: { ...F1, evidence: ['apps/web/billing/page.tsx:12', 'pass: worker held the test lock for nine minutes', 'desk/bin/pass/advance.mjs:180'] }, source: 'pass', ticket: null })];
  const own = (p) => p === 'desk/bin/pass/advance.mjs';
  const ev = (comment) => checkGroups({ groups: [{ ids: [priv[0].id], match: 40, comment }] }, priv, [EXISTING], { isDeskFile: own });
  t('a group copying a whole private evidence entry, in any case, is dropped as ECHOED', j([ev('It broke in APPS/WEB/BILLING/PAGE.TSX:12 again.').comments.length, ev('It broke in APPS/WEB/BILLING/PAGE.TSX:12 again.').dropped]), j([0, ['a group repeated a finding\'s own words, so it was not posted']]));
  t('a group copying four words in a row of private evidence is dropped', ev('Seen when a worker held the test lock again.').comments.length, 0);
  const short = [findingEntry({ finding: { ...F1, evidence: ['src/billing.ts:42'] }, source: 'pass', ticket: null })];
  t('a group naming a short private path without its :line is dropped', j(checkGroups({ groups: [{ ids: [short[0].id], match: 40, comment: 'Seen again near src/billing.ts.' }] }, short, [EXISTING]).dropped), j(['a group repeated a finding\'s own words, so it was not posted']));
  const embedded = [findingEntry({ finding: { ...F1, evidence: ['src/billing.ts:42:7', 'lib/tax.py#L9', 'pass: apps/api/rates.rb timed out'] }, source: 'pass', ticket: null })];
  const emb = (comment) => checkGroups({ groups: [{ ids: [embedded[0].id], match: 40, comment }] }, embedded, [EXISTING], { isDeskFile: own }).comments.length;
  t('a path inside a longer evidence entry (file:line:col, #L, a pass line) is dropped when copied bare', j(['Seen near src/billing.ts.', 'Seen in lib/tax.py.', 'Seen in apps/api/rates.rb.'].map(emb)), j([0, 0, 0]));
  t('a rewrite naming no private path is kept beside such evidence', emb('The pass parked a worker that was waiting.'), 1);
  const uni = [findingEntry({ finding: { ...F1, evidence: ['src/数据库.ts:42', 'pass: app/página/café.tsx timed out', 'ошибка базы данных снова сломалась'] }, source: 'pass', ticket: null })];
  const un = (comment) => checkGroups({ groups: [{ ids: [uni[0].id], match: 40, comment }] }, uni, [EXISTING], { isDeskFile: own }).comments.length;
  t('a private path or run of words in any script is dropped when copied', j(['Seen in src/数据库.ts.', 'Seen in app/página/café.tsx.', 'It said ОШИБКА базы данных снова again.', 'The pass parked a worker that was waiting.'].map(un)), j([0, 0, 0, 1]));
  const pair = [fs[0], priv[0]];
  const cross = checkGroups({ groups: [{ ids: [fs[0].id], match: 40, comment: 'Seen again in apps/web/billing/page.tsx.' }, { ids: [fs[0].id], title: 't', what: 'It broke in apps/web/billing/page.tsx.', acs: ['a'] }] }, pair, [EXISTING], { isDeskFile: own });
  t('a group copying another finding\'s private evidence in the batch is dropped, as a comment or a new issue', j([cross.comments.length, cross.issues.length, cross.dropped.length]), j([0, 0, 2]));
  t('evidence desk posts anyway, its own file, may be named', ev('The stall check in desk/bin/pass/advance.mjs:180 runs first.').comments.length, 1);
  t('criteria are renumbered from 1',issueText({ title: 't', what: 'w', acs: ['3. a', 'b'], design: 'No UI.', outOfScope: 'o', verification: 'v', findings: fs }).body.includes('1. a\n2. b'), true);
}

// Every model-written field goes through the scrub before it is posted.
{
  const fs = [findingEntry({ finding: F1, source: 'worker', ticket: 'ABC-1' })];
  const scrub = (s) => `[${s}]`;
  const x = issueText({ title: 't', what: 'w', acs: ['a'], design: 'd', outOfScope: 'o', verification: 'v', findings: fs }, { scrub });
  t('issueText scrubs the title and each section', j([x.title, ...['[w]', '1. [a]', '[d]', '[o]', '[v]'].map((s) => x.body.includes(s))]), j(['[t]', true, true, true, true, true]));
  t('commentBody scrubs the comment', commentBody({ comment: 'c', findings: fs }, { scrub }).includes('[c]'), true);
  t('deskFiles keeps only paths isDeskFile passes, never a .. path', j(deskFiles([{ evidence: ['desk/bin/a.mjs:3', 'ABC-1', 'desk/../x.mjs', 'apps/web/page.tsx'] }], (p) => p.startsWith('desk/'))), j(['desk/bin/a.mjs:3']));
}

// publicText: what may reach the public home repo.
{
  const s = publicText(
    'ABC-12 in acme-client: token ghp_abcdefghijklmnopqrstuv1234 for jo@acme.io at /home/jo/acme/x.ts, see https://acme.atlassian.net/browse/ABC-12 and https://github.com/me/desk/issues/3, ask @jo',
    { repo: 'me/desk', names: ['ABC-12', 'acme-client'] });
  t('private names are replaced', ['ABC-12', 'acme-client'].some((n) => s.includes(n)), false);
  t('a secret token is redacted', s.includes('ghp_') || !s.includes('<redacted>'), false);
  t('an email is taken out', s.includes('jo@acme.io') || !s.includes('<email>'), false);
  t('an absolute path is taken out', s.includes('/home/jo') || !s.includes('<path>'), false);
  t('a link off the home repo is taken out, one on it kept', [s.includes('atlassian'), s.includes('https://github.com/me/desk/issues/3')].join(), 'false,true');
  t('an @-mention is defused', /(^|\s)@jo\b/.test(s), false);
}

// batchFor: one run's share of the backlog.
{
  const many = Array.from({ length: MAX_FINDINGS + 5 }, (_, i) => findingEntry({ finding: { ...F1, what: `${F1.what} ${i}` }, source: 'worker', ticket: null }));
  t('a run takes at most MAX_FINDINGS findings, oldest first', j(batchFor(many, new Map()).findings.map((f) => f.id)), j(many.slice(0, MAX_FINDINGS).map((f) => f.id)));
  const fat = many.slice(0, 5).map((f) => ({ ...f, what: 'x'.repeat(30_000) }));
  const b = batchFor(fat, new Map());
  t('and fewer where the prompt would pass MAX_PROMPT_BYTES', b.findings.length < 5 && Buffer.byteLength(b.prompt) <= MAX_PROMPT_BYTES, true);
}

// A dry run posts and records nothing, and shows what would be posted.
{
  const { dir, a, b } = seed();
  const { gh, calls } = stubGh();
  const r = file(dir, { gh, target: () => 'acme/desk', now: clock(NOW), dryRun: true, model: () => ({ payload: groupsFor(a, b) }) });
  t('a dry run makes no comment or create call', calls.filter((c) => c.args[1] !== 'list').length, 0);
  t('and records no run', readRuns(dir).length, 0);
  t('it shows the comment and the new issue', ['--- comment on #40', '--- new issue: fix(triage)'].every((s) => r.lines.some((l) => l.includes(s))), true);
  // --approved posts the dry run's draft exactly, with no new model call.
  const shown = r.lines.join('\n');
  const p = stubGh();
  const posted = fileDraft(dir, { gh: p.gh, now: clock(NOW) });
  const sent = p.calls.filter((c) => c.args[1] !== 'list');
  t('the approved run posts the comment and the issue the dry run showed, word for word', sent.length === 2 && sent.every((c) => shown.includes(c.input)), true);
  t('and makes no issue search (so no model call either)', p.calls.some((c) => c.args[1] === 'list'), false);
  t('and records them, so nothing waits', j([posted.filed.map((x) => x.number), posted.commented.map((x) => x.number), waiting(dir).length]), j([[77], [40], 0]));
  const again = stubGh();
  fileDraft(dir, { gh: again.gh, now: clock(NOW) });
  t('posting the same draft again posts nothing', again.calls.length, 0);
  t('with no dry run there is no draft to post', fileDraft(scratch('desk-findings-nodraft-'), { gh: stubGh().gh }).missing, true);
}

// The filing lock: a second filer gets null, not a second run.
{
  const dir = scratch('desk-findings-lock-');
  const lock = join(dir, 'findings-filing.lock');
  tryLockFile(lock);
  t('withFilingLock returns null while the lock is held', withFilingLock(dir, () => 'ran'), null);
  unlockFile(lock);
  t('and runs once it is free', withFilingLock(dir, () => 'ran'), 'ran');
}

// A named batch's command selects it.
t('a standing batch\'s command takes no prefix', fileCommand('/s/repo'), 'node ~/.claude/desk/bin/desk-findings.mjs file');
t('a named batch\'s command names it', fileCommand('/s/repo/batches/b2', '/s/repo'), 'DESK_BATCH=b2 node ~/.claude/desk/bin/desk-findings.mjs file');

t('no findings, no desk-q line', j(statusLines(scratch('desk-findings-empty-'))), '[]');
t('findings waiting before any run', statusLines(seed().dir, NOW)[0], 'Desk findings: 2 findings waiting, none filed yet');

// DS-1236 AC1, AC2 and runModel's half of AC3 start processes, so they are in test_desk_findings_cli.mjs (L2).

// DS-1236 AC3: a model call that prints nothing is recorded with its exit code and its stderr's first line.
// `how` is what runModel hands its `failed` callback for such a call (checked in test_desk_findings_cli.mjs).
{
  const how = { status: 3, signal: null, error: undefined, stderr: 'API error: overloaded\nsecond line\n' };
  const { dir } = seed();
  file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ error: silentCall(how) }) });
  t('DS-1236 AC3 the run records the exit code and the first stderr line', lastRun(dir).failed[0], 'model call on 2 findings: the model call printed nothing (exit 3: API error: overloaded)');
  t('DS-1236 AC3 and desk-q shows it', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to acme/desk: nothing filed (model call on 2 findings: the model call printed nothing (exit 3: API error: overloaded)) · 2 findings waiting');
  t('a call killed at its timeout names the signal', silentCall({ status: null, signal: 'SIGKILL', error: 'ETIMEDOUT', stderr: '' }), 'the model call printed nothing (killed by SIGKILL)');
}

// DS-1423 AC1: a grouping call killed or silent is retried once on a smaller batch, each failure logged
// with its cause and batch size; a second failure files nothing and leaves every finding queued.
{
  const { dir, a, b } = seed();
  const sizes = [];
  const killed = { error: silentCall({ status: null, signal: 'SIGKILL', error: null, stderr: '' }) };
  const r = file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: (p) => { sizes.push([a, b].filter((f) => p.includes(f.id)).length); return killed; } });
  t('DS-1423 AC1 a killed call is tried once more, on half the batch', j(sizes), j([2, 1]));
  t('DS-1423 AC1 both failures are logged with cause and batch size', j(lastRun(dir).failed), j(['model call on 2 findings: the model call printed nothing (killed by SIGKILL)', 'retry on 1 finding: the model call printed nothing (killed by SIGKILL)']));
  t('DS-1423 AC1 the run says so', r.lines[0], 'desk findings: the grouping call failed twice (model call on 2 findings: the model call printed nothing (killed by SIGKILL); retry on 1 finding: the model call printed nothing (killed by SIGKILL)); the 2 waiting stay queued for the next run');
  t('DS-1423 AC1 a second failure leaves every finding queued', waiting(dir).length, 2);
}
{
  const { dir, a, b } = seed();
  let calls = 0;
  const r = file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: () => (++calls === 1 ? { error: 'the model call printed nothing (exit 0)', cost: 0.01 } : { payload: groupsFor(a, b), cost: 0.02 }) });
  t('DS-1423 AC1 a retry that answers files the smaller batch', j([calls, r.commented.length, r.filed.length, r.left]), j([2, 1, 0, 1]));
  t('DS-1423 AC1 the run records the first failure and its batch size', lastRun(dir).retried, 'model call on 2 findings: the model call printed nothing (exit 0)');
  t('DS-1423 AC1 and the run line names it', r.lines.includes('  retried with a smaller batch after model call on 2 findings: the model call printed nothing (exit 0)'), true);
  t('DS-1423 AC1 the cost counts both calls', lastRun(dir).cost, 0.03);
}

// DS-1423 AC2: the Design section always passes desk-jira's lint.
{
  const { lintTicket } = await import('../desk/bin/ticket-lint.mjs');
  const fs = [findingEntry({ finding: F1, source: 'worker', ticket: 'ABC-1' })];
  const designLint = (design) => lintTicket({ key: 'DS-1', text: issueText({ title: 't', what: 'w', acs: ['AC1: Given a, when b, then c.'], design, outOfScope: 'o', verification: 'v', findings: fs }).body }, {}).filter((f) => f.rule === 'design').length;
  t('DS-1423 AC2 a Design section the model filled with anything else passes the lint', j(['None.', 'N/A', 'The desk-q header changes.', '', 'No UI.', 'Terminal output only.', '`No UI.`', '{{No UI}}'].map(designLint)), j([0, 0, 0, 0, 0, 0, 0, 0]));
  t('DS-1423 AC2 it opens with "Terminal output only." and keeps the note', designText('The desk-q header changes.'), 'Terminal output only.\n\nThe desk-q header changes.');
  t('DS-1423 AC2 an empty one is "No UI."', designText(''), 'No UI.');
}

// DS-1423 AC3: in Jira, a group that repeats a finding's own words is filed from the finding's own text.
{
  const fs = [findingEntry({ finding: F1, source: 'pass', ticket: null })];
  const echo = { groups: [{ ids: [fs[0].id], title: 't', what: `It ${F1.fix} first.`, acs: ['a'], label: 'display', size: 'M' }] };
  const g = checkGroups(echo, fs, [], { jira: true });
  t('DS-1423 AC3 the group is filed, not dropped', j([g.issues.length, g.dropped.length]), j([1, 0]));
  t('DS-1423 AC3 from the finding\'s own text', j([g.issues[0].title, g.issues[0].what, g.issues[0].acs, g.issues[0].design, g.issues[0].label, g.issues[0].size]), j([`fix: ${F1.what}`, F1.what, [F1.fix], 'No UI.', 'display', 'M']));
  const c = checkGroups({ groups: [{ ids: [fs[0].id], match: 'DS-40', comment: `Again: ${F1.what}.` }] }, fs, [{ key: 'DS-40', title: 'x', state: 'Open' }], { jira: true });
  t('DS-1423 AC3 a matched group comments the finding\'s own text', j([c.comments.length, c.comments[0]?.comment, c.dropped.length]), j([1, F1.what, 0]));
  t('DS-1423 AC3 on the public GitHub repo it is still dropped', checkGroups(echo, fs, []).dropped.length, 1);
}

// DS-1423 AC4: findings waiting over 3 days: desk-q's line says how many and the last run's failure cause.
{
  const { dir } = seed();
  const old = findingEntry({ finding: { ...F2, what: 'an old one' }, source: 'worker', ticket: null, at: new Date(NOW - 4 * DAY_MS).toISOString() });
  addFindings([old], dir);
  file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ error: 'the model call printed nothing (killed by SIGKILL)' }) });
  t('DS-1423 AC4 the line says how many waited over 3 days and the last run\'s failure', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to acme/desk: nothing filed · 3 findings waiting, 1 over 3 days (last run\'s failure: model call on 3 findings: the model call printed nothing (killed by SIGKILL))');
  t('DS-1423 AC4 before any run it says so', statusLines((() => { const d = scratch('desk-findings-stale-'); addFindings([old], d); return d; })(), NOW)[0], 'Desk findings: 1 finding waiting, 1 over 3 days (last run\'s failure: no run yet), none filed yet');
}

// DS-1229: in Jira, a new ticket is labelled, assigned to the person and admitted behind the queue, from
// the home repo or a client repo. desk-jira is a stub runner, the admit (desk-env admitInRepo) a stub,
// and config a stub E.
{
  const realE = await import('../desk/bin/desk-env.mjs');
  const HOME_CFG = { tracker: 'jira', 'jira-project': 'DS', 'jira-size-field': '' };
  const stubE = ({ own = 'acme/desk', cfg = HOME_CFG, perms = {}, refuse = {} } = {}) => {
    const reads = [], admits = [];
    const p = (id) => perms[id] ?? 'yes';
    return {
      reads,
      admits,
      ghRepo: () => own,
      currentRepo: () => ({ dir: '/work/desk' }),
      slugOf: realE.slugOf,
      childRepoEnv: (root) => realE.childRepoEnv(root, { env: { PATH: process.env.PATH, DESK_BATCH: 'b2' } }),
      configValue: (id) => { reads.push(['own', id]); return own === 'acme/desk' ? cfg[id] ?? null : null; },
      permission: (id) => { reads.push(['own', id]); return own === 'acme/desk' ? p(id) : 'no'; },
      repoConfigValue: (slug, id) => { reads.push([slug, id]); return slug === 'acme__desk' ? cfg[id] ?? null : null; },
      repoPermission: (slug, id) => { reads.push([slug, id]); return slug === 'acme__desk' ? p(id) : 'no'; },
      permissionKey: (id) => id,
      jiraSized: realE.jiraSized,
      createdJiraKey: realE.createdJiraKey,
      admitInRepo: (place, key, opts) => {
        admits.push({ place, key, opts });
        return refuse[key] ? { ok: false, why: `not admitted ${key}: ${refuse[key]}`, cmd: 'x' } : { ok: true, line: `admitted ${key}` };
      },
    };
  };
  const stubRun = () => {
    const calls = [];
    let n = 100;
    const run = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (cmd === 'desk-jira' && args[0] === 'search') return { status: 0, stdout: j({ issues: [] }), stderr: '' };
      if (cmd === 'desk-jira' && args[0] === 'create') { n += 1; return { status: 0, stdout: `created DS-${n}  https://x.atlassian.net/browse/DS-${n}\n  assignee: Avi`, stderr: '' }; }
      return { status: 1, stdout: '', stderr: `unexpected ${cmd} ${args[0]}` };
    };
    return { run, calls };
  };
  const twoNew = (a, b) => ({ groups: [
    { ids: [a.id], title: 'fix(pass): a suite waiting on the lock is not a stall', what: 'The stall check runs before the wait is read.', acs: ['A waiting suite is not parked.'], size: 'S', label: 'serious' },
    { ids: [b.id], title: 'fix(desk-q): the lane column names the triaged lane', what: 'desk-q shows a lane the triage did not give.', acs: ['desk-q shows the triaged lane.'], size: 'XS', label: 'display' },
  ] });
  const kinds = (dir) => readRuns(dir).map((x) => (x.kind === 'admit' ? `admit ${x.key}` : x.kind));

  // AC5: two recorded groups file two labelled, assigned tickets and admit both.
  {
    const { dir, a, b } = seed();
    const { run, calls } = stubRun();
    const E = stubE();
    const jira = jiraFor(E, 'acme/desk', { run });
    const r = file(dir, { gh: () => ({ ok: false, err: 'gh is not the filer' }), jira, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: twoNew(a, b) }) });
    const creates = calls.filter((c) => c.cmd === 'desk-jira' && c.args[0] === 'create');
    t('AC5 two tickets are filed in Jira', j(r.filed.map((x) => x.key)), j(['DS-101', 'DS-102']));
    t('AC1 the create call carries label serious for work it stopped, display for a misreport', j(creates.map((c) => c.args.filter((x) => x.startsWith('labels=')))), j([['labels=serious'], ['labels=display']]));
    t('AC2 with §3 jira-assign-self yes the create call assigns the person', creates.every((c) => c.args.includes('assignee=me')), true);
    t('AC3 each new ticket is admitted through admitInRepo (intake.mjs admit, /desk-admit\'s checks, behind the standing queue), by findings, in the home repo', j(E.admits.map((x) => [x.key, x.place.ghRepo, x.place.root, x.opts.by])), j([['DS-101', 'acme/desk', '/work/desk', 'findings'], ['DS-102', 'acme/desk', '/work/desk', 'findings']]));
    t('AC5 the run log says both are admitted', j(r.lines.filter((l) => l.includes('admitted DS-'))), j(['  admitted DS-101 behind the queue', '  admitted DS-102 behind the queue']));
    const last = lastRun(dir);
    t('AC5 the last run records both admitted', j([last.filed.map((x) => [x.key, x.label, x.admitted]), last.not_admitted]), j([[['DS-101', 'serious', true], ['DS-102', 'display', true]], []]));
    t('the run is recorded before any admit, so a run cut off in a triage is not due again', j(kinds(dir)), j(['filed', 'filed', 'run', 'admit DS-101', 'admit DS-102']));
  }

  // AC3: a refused admit is recorded on the run with its reason; the ticket stays filed.
  {
    const { dir, a, b } = seed();
    const { run } = stubRun();
    const jira = jiraFor(stubE({ refuse: { 'DS-102': 'open triage questions: which lane' } }), 'acme/desk', { run });
    const r = file(dir, { gh: () => ({ ok: false }), jira, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: twoNew(a, b) }) });
    const last = lastRun(dir);
    t('AC3 a refused admit is recorded on the run with its reason', j(last.not_admitted), j([{ key: 'DS-102', why: 'not admitted DS-102: open triage questions: which lane' }]));
    t('AC3 and said in the run log', r.lines.includes('  not admitted: DS-102: not admitted DS-102: open triage questions: which lane'), true);
    t('AC3 the refused ticket is still filed, so it is not filed again', waiting(dir).length, 0);
    t('AC3 desk-q\'s line names it not admitted', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to Jira DS: filed DS-101, filed DS-102 (not admitted)');
  }

  // The live run hands its admits to admitLater (a detached admit-filed): the run is recorded and
  // nothing waits on a triage; each admit is recorded under the run as it ends.
  {
    const { dir, a, b } = seed();
    const { run } = stubRun();
    const E = stubE({ refuse: { 'DS-102': 'a usage limit stopped its triage' } });
    const jira = jiraFor(E, 'acme/desk', { run });
    const later = [];
    const r = file(dir, { gh: () => ({ ok: false }), jira, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: twoNew(a, b) }), admitLater: (runAt, keys, d) => { later.push([runAt, keys, d]); return null; } });
    t('with admitLater the run admits nothing itself, and hands it the run and its keys', j([E.admits.length, later.map(([, k, d]) => [k, d === dir])]), j([0, [[['DS-101', 'DS-102'], true]]]));
    t('the run log says they are being admitted', r.lines.includes('  admitting DS-101, DS-102 behind the queue, after this run: desk-q shows how each went'), true);
    t('desk-q shows them admitting meanwhile', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to Jira DS: filed DS-101 (admitting), filed DS-102 (admitting)');
    admitFiled(dir, { run: later[0][0], keys: later[0][1], admit: jira.admit, now: clock(NOW) });
    t('admit-filed records each under the run, a refusal with its reason', j([lastRun(dir).filed.map((x) => x.admitted), lastRun(dir).not_admitted]), j([[true, false], [{ key: 'DS-102', why: 'not admitted DS-102: a usage limit stopped its triage' }]]));
    t('and desk-q then shows how each went', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to Jira DS: filed DS-101, filed DS-102 (not admitted)');
    const { dir: d2, a: a2, b: b2 } = seed();
    const r2 = file(d2, { gh: () => ({ ok: false }), jira, target: () => 'acme/desk', now: clock(NOW), model: () => ({ payload: twoNew(a2, b2) }), admitLater: () => 'the admit could not be started (EACCES)' });
    t('an admit that cannot start is recorded on the run as not admitted, with why', j([lastRun(d2).not_admitted.map((x) => x.key), r2.lines.some((l) => l.includes('not admitted: DS-103, DS-104: the admit could not be started'))]), j([['DS-103', 'DS-104'], true]));
  }

  // AC1: a label the model leaves out or misspells is serious.
  {
    const fs = [findingEntry({ finding: F1, source: 'pass', ticket: null })];
    const g = (label) => checkGroups({ groups: [{ ids: [fs[0].id], title: 't', what: 'w', acs: ['a'], label }] }, fs, [], { jira: true }).issues[0].label;
    t('AC1 the model\'s label is kept, and anything else is serious', j([g('display'), g('DISPLAY'), g('serious'), g(undefined), g('cosmetic')]), j(['display', 'display', 'serious', 'serious', 'serious']));
    const logged = [{ ...findingEntry({ finding: F1, source: 'desk-q-audit', ticket: null }), label: 'serious' }];
    t('DS-1492 AC4 a finding logged serious stays serious whatever the model says',
      checkGroups({ groups: [{ ids: [logged[0].id], title: 't', what: 'w', acs: ['a'], label: 'display' }] }, logged, [], { jira: true }).issues[0].label, 'serious');
    t('AC1 the Jira prompt asks for the label', filingPrompt(fs, [], { jira: true }).includes('`label` (serious when the defect stopped or misrouted work, display when it only misreported it)'), true);
    const own = [findingEntry({ finding: { ...F1, label: 'serious' }, source: 'pass', ticket: null })];
    t('DS-1491 AC4 a finding desk logged as serious files serious whatever the model says', checkGroups({ groups: [{ ids: [own[0].id], title: 't', what: 'w', acs: ['a'], label: 'display' }] }, own, [], { jira: true }).issues[0].label, 'serious');
  }

  // AC2: at jira-assign-self ask, no, never or stop, the create call assigns no one.
  for (const v of ['ask', 'no', 'never', 'stop']) {
    const { run, calls } = stubRun();
    jiraFor(stubE({ perms: { 'jira-assign-self': v } }), 'acme/desk', { run }).create('t', 'b', 'S', 'serious');
    t(`AC2 at jira-assign-self ${v} the create call assigns no one`, calls[0].args.includes('assignee=me'), false);
  }

  // AC4: from a client repo whose home repo's §4 Tracker is jira, the filer is Jira, reading the home
  // repo's config and running in desk's source checkout.
  {
    const E = stubE({ own: 'acme/studia-web' });
    const { run, calls } = stubRun();
    const jira = jiraFor(E, 'acme/desk', { run, dir: '/src/desk' });
    t('AC4 from a client repo the filer is Jira, not gh', jira?.project, 'DS');
    t('AC4 it reads the home repo\'s config, not the client\'s', E.reads.every(([slug]) => slug === 'acme__desk'), true);
    jira.create('t', 'b', 'S', 'display');
    jira.admit('DS-101');
    t('AC4 desk-jira runs in desk\'s source checkout, with nothing of the client\'s batch', calls.every((c) => c.opts.cwd === '/src/desk' && c.opts.env.DESK_REPO_DIR === '/src/desk' && !('DESK_BATCH' in c.opts.env)), true);
    t('AC4 the admit runs in desk\'s source checkout, for the home repo', j(E.admits.map((x) => [x.place.root, x.place.ghRepo])), j([['/src/desk', 'acme/desk']]));
    t('AC4 the home repo\'s jira-assign-self assigns the person', calls[0].args.includes('assignee=me'), true);
    t('a client repo with no source checkout files nothing in Jira', jiraFor(E, 'acme/desk', { run }), null);
    t('a home repo whose tracker is not jira is filed with gh', jiraFor(stubE({ own: 'acme/studia-web', cfg: { tracker: 'github', 'jira-project': 'DS' } }), 'acme/desk', { run, dir: '/src/desk' }), null);
  }
}

// DS-1406 AC1: an admit intake refused (exit 11) is recorded with intake's own reason line for the
// ticket, whatever its stdout carries after the report, never only the exit code.
{
  const report = { ran: true, lines: ['triage: started DS-1370', 'not admitted DS-1370: already covered by desk/bin/pass.mjs: 3 of 4 criteria', 'summary: 0 of 1 admitted'], admitted: [], refused: ['DS-1370'], limited: [] };
  t('DS-1406 AC1 the refusal is intake\'s reason line for the ticket', admitResult({ status: 11, stdout: `${j(report)}\n`, stderr: '' }, 'DS-1370').why, 'not admitted DS-1370: already covered by desk/bin/pass.mjs: 3 of 4 criteria');
  t('DS-1406 AC1 output printed after the report does not hide it', admitResult({ status: 11, stdout: `${j(report)}\ntriage: DS-1370 log at /x\n`, stderr: '' }, 'DS-1370').why, 'not admitted DS-1370: already covered by desk/bin/pass.mjs: 3 of 4 criteria');
  t('DS-1406 AC1 with no report, the reason line in the plain output is still found', admitResult({ status: 11, stdout: 'triage: started DS-1371\nnot admitted DS-1371: open triage questions: which lane\n', stderr: '' }, 'DS-1371').why, 'not admitted DS-1371: open triage questions: which lane');
  t('DS-1406 AC1 a refusal of the whole call, naming no key, is its admits-nothing line', admitResult({ status: 11, stdout: `${j({ ran: true, lines: ['admits nothing: batch standing-1 runs on base feat/x: its tickets merge there'], admitted: [], refused: ['DS-1370'], limited: [] })}\n`, stderr: '' }, 'DS-1370').why, 'admits nothing: batch standing-1 runs on base feat/x: its tickets merge there');
  t('DS-1563 the summary that names each ticket hides neither that line nor a busy intake\'s', j([['admits nothing: no queue', true], ['intake: skipped', false]].map(([line, ran]) => admitResult({ status: 11, stdout: j({ ran, lines: [line, 'summary: 0 of 1 admitted, 1 not admitted: DS-1370 not admitted (0s)'], refused: ['DS-1370'] }), stderr: '' }, 'DS-1370').why)), j(['admits nothing: no queue', 'intake: skipped']));
  t('DS-1406 AC1 any other line it printed comes before the exit code', admitResult({ status: 11, stdout: `${j({ ran: true, lines: ['summary: 0 of 1 admitted'], admitted: [], refused: [] })}\n`, stderr: '' }, 'DS-1370').why, 'summary: 0 of 1 admitted');
  t('DS-1406 AC1 only with nothing said at all is it the exit code', admitResult({ status: 11, stdout: '', stderr: '' }, 'DS-1370').why, 'intake.mjs exited 11');
  const lim = admitResult({ status: 11, stdout: j({ ...report, lines: ['not admitted DS-1370: a usage limit stopped its triage'], limited: ['DS-1370'] }), stderr: '' }, 'DS-1370');
  t('DS-1406 AC2 a usage limit is said as one', j([lim.ok, lim.limited]), j([false, true]));
  const busy = admitResult({ status: 11, stdout: j({ ran: false, lines: ['intake: another intake holds the lock'] }), stderr: '' }, 'DS-1370');
  t('DS-1406 AC2 a busy intake is said as one', j([busy.ok, busy.busy]), j([false, true]));
  t('admitted is still read as admitted', admitResult({ status: 0, stdout: j({ ran: true, lines: ['admitted DS-1 behind the queue'], admitted: ['DS-1'] }), stderr: '' }, 'DS-1').ok, true);
}

// DS-1406 AC2: a refusal the person must settle goes on needs-you naming the ticket; one refused only
// for now (busy, a usage limit) is recorded to retry, and a later step admits it again.
{
  const dir = scratch('desk-findings-admit-');
  const asks = [];
  const ask = (text, key) => { asks.push({ text, key }); return { added: true }; };
  const verdict = {
    'DS-1': { ok: false, err: 'not admitted DS-1: open triage questions: which lane' },
    'DS-2': { ok: false, err: 'not admitted DS-2: already covered by a.mjs: 3 of 4' },
    'DS-3': { ok: false, err: 'intake is busy', retry: true },
    'DS-4': { ok: true },
  };
  const run = new Date(NOW).toISOString();
  const lines = admitFiled(dir, { run, keys: ['DS-1', 'DS-2', 'DS-3', 'DS-4'], admit: (k) => verdict[k], ask, now: clock(NOW) });
  t('DS-1406 AC2 a refusal for the person is put on needs-you naming the ticket', j(asks), j([{ text: refusedAskText('DS-1', verdict['DS-1'].err), key: 'DS-1' }]));
  t('DS-1406 AC2 the needs-you text names the ticket and its reason', asks[0].text.startsWith('DS-1, a desk finding filed in Jira, was not admitted: not admitted DS-1: open triage questions'), true);
  t('DS-1406 AC2 an already-covered refusal is left to intake\'s own question', asks.some((a) => a.key === 'DS-2'), false);
  t('DS-1406 AC2 a transient refusal says it is tried again', lines.includes('  not admitted: DS-3: intake is busy (tried again on a later run)'), true);
  t('DS-1406 AC2 only the transient one is due again, and not before RETRY_ADMIT_MS', j([retryDue(dir, NOW + RETRY_ADMIT_MS - 1), retryDue(dir, NOW + RETRY_ADMIT_MS)]), j([[], [{ run, key: 'DS-3' }]]));
  const later = [];
  const again = retryAdmits(dir, { admitLater: (r, keys, d) => { later.push([r, keys, d === dir]); return null; }, now: clock(NOW + RETRY_ADMIT_MS) });
  t('DS-1406 AC2 a later step hands it to admitLater under its own run', j([later, again]), j([[[run, ['DS-3'], true]], ['desk findings: admitting DS-3 again, refused only for now before']]));
  admitFiled(dir, { run, keys: ['DS-3'], admit: () => ({ ok: true }), ask, now: clock(NOW + RETRY_ADMIT_MS) });
  t('DS-1406 AC2 once admitted it is due no more', j(retryDue(dir, NOW + 3 * RETRY_ADMIT_MS)), j([]));
  const d2 = scratch('desk-findings-admit-');
  admitFiled(d2, { run, keys: ['DS-5'], admit: () => ({ ok: false, err: 'intake is busy', retry: true }), ask, now: clock(NOW) });
  const r2 = retryAdmits(d2, { admitLater: () => 'the admit could not be started (EACCES)', now: clock(NOW + RETRY_ADMIT_MS) });
  t('DS-1406 AC2 a retry that cannot start stays due', j([r2, retryDue(d2, NOW + 2 * RETRY_ADMIT_MS).map((x) => x.key)]), j([['desk findings: not admitted again: DS-5: the admit could not be started (EACCES)'], ['DS-5']]));
  const d3 = scratch('desk-findings-admit-');
  admitFiled(d3, { run, keys: ['DS-6'], admit: () => ({ ok: false, err: 'intake is busy', retry: true }), ask, now: clock(NOW) });
  const st = step(d3, { perm: 'yes', deps: { admitLater: () => null }, now: clock(NOW + RETRY_ADMIT_MS) });
  t('DS-1406 AC2 the step retries it even with no filing due', j(st.lines), j(['desk findings: admitting DS-6 again, refused only for now before']));
  t('DS-1406 AC2 the step at no retries nothing', j(step(d3, { perm: 'no', deps: { admitLater: () => null }, now: clock(NOW + RETRY_ADMIT_MS) }).lines), j([]));
}

// DS-1922 AC1: the ticket filed for a promise finding names the repo that raised it: its slug in Jira, a
// hash of it on the public home repo, whatever the scrub takes out of the model's text.
{
  const seeded = () => {
    const dir = scratch('desk-findings-raised-');
    const f = findingEntry({ finding: { ...F1, raised_in: 'acme__studia-web' }, source: 'promises', at: new Date(NOW - DAY_MS).toISOString() });
    addFindings([f], dir);
    return { dir, f };
  };
  const names = () => ['acme/studia-web', 'studia-web'];
  const asNew = (f) => ({ payload: { groups: [{ ids: [f.id], title: 't', what: 'It stopped in studia-web.', acs: ['It runs.'] }] } });
  const asComment = (f, match) => ({ payload: { groups: [{ ids: [f.id], match, comment: 'Seen again.' }] } });
  const base = { target: () => 'acme/desk', privateNames: names, now: clock(NOW) };

  const bodies = [];
  const jira = { project: 'DS', search: () => ({ ok: true, out: [{ key: 'DS-40', title: 'x', state: 'Open' }] }), comment: (k, body) => { bodies.push(body); return { ok: true }; }, create: (title, body) => { bodies.push(body); return { ok: true, out: 'DS-101' }; } };
  for (const m of [asNew, (f) => asComment(f, 'DS-40')]) { const { dir, f } = seeded(); file(dir, { ...base, gh: () => ({ ok: false }), jira, model: () => m(f) }); }
  t('DS-1922 AC1 a Jira ticket and a Jira comment name the raising repo by its slug', j(bodies.map((x) => [x.includes('Raised in repo `acme__studia-web`'), raisedIn(x)])), j([[true, ['acme__studia-web']], [true, ['acme__studia-web']]]));
  t('DS-1922 AC1 the model\'s own text is still scrubbed there', bodies[0].includes('It stopped in <private>.'), true);

  const pub = [];
  for (const m of [asNew, (f) => asComment(f, 40)]) { const { dir, f } = seeded(); const { gh, calls } = stubGh(); file(dir, { ...base, gh, model: () => m(f) }); pub.push(calls.find((c) => c.args[1] !== 'list').input); }
  t('DS-1922 AC1 on the public home repo they carry a hash of it, never its name', j(pub.map((x) => [raisedIn(x), x.includes('studia-web')])), j([[[raisedHash('acme__studia-web')], false], [[raisedHash('acme__studia-web')], false]]));

  t('DS-1922 a finding with no raising repo adds no line', issueText({ title: 't', what: 'w', acs: ['a'], design: 'd', outOfScope: 'o', verification: 'v', findings: [findingEntry({ finding: F1, source: 'worker' })] }).body.includes('Raised in'), false);
  t('DS-1922 the marker is read back from Jira\'s wiki markup, its punctuation escaped', j(raisedIn('text\n\n<!\\-\\- desk-raised-in:acme__studia-web \\-\\->\n')), j(['acme__studia-web']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
