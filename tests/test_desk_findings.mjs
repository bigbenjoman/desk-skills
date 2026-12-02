// suite: desk findings (the findings log, DESK_FINDING lines, and the daily filing step)
// layer: L1
// covers: desk/bin/desk-findings.mjs desk/bin/findings-log.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseFinding, findingEntry, addFindings, workerFindings, findingsPath, waiting, lastRun, due, file, step, statusLines,
  checkGroups, createdNumber, issueText, commentBody, readRuns, askText, fileCommand, DAY_MS, publicText, batchFor,
  MAX_FINDINGS, MAX_PROMPT_BYTES, withFilingLock, unreadableNote, deskFiles, fileDraft, silentCall,
} from '../desk/bin/desk-findings.mjs';
import { runModel } from '../desk/bin/review-misses.mjs';
import { tryLockFile, unlockFile } from '../desk/bin/dir-lock.mjs';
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
t('findings waiting before any run', statusLines(seed().dir)[0], 'Desk findings: 2 findings waiting, none filed yet');

const FINDINGS = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-findings.mjs');

// DS-1236 AC1: run as a command, `step` and `file` finish and print, with no unsettled top-level await.
// DS-1236 AC2: as `step` runs, no module desk-findings.mjs loads, statically or by import(), imports it back.
{
  const T = scratch('desk-findings-cli-');
  const cfg = join(T, 'config', 'repos', 'acme__widgets', 'config.md');
  mkdirSync(dirname(cfg), { recursive: true });
  mkdirSync(join(T, 'state'));
  writeFileSync(cfg, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `desk-file-findings` | File findings | `ask` | `yes` |', ''].join('\n'));
  const env = { ...process.env, HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_REPO_OVERRIDE: 'acme/widgets',
    DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_SOURCE_CHECKOUT: join(T, 'no-checkout') };
  // Node records each module it resolves, with the module that asked for it, as it loads them.
  const hook = join(T, 'trace-hook.mjs'), trace = join(T, 'trace.jsonl');
  writeFileSync(hook, `import { registerHooks } from 'node:module';\nimport { appendFileSync } from 'node:fs';\n` +
    `registerHooks({ resolve(s, c, next) { const r = next(s, c); appendFileSync(${JSON.stringify(trace)}, JSON.stringify([c.parentURL ?? null, r.url]) + '\\n'); return r; } });\n`);
  const cli = (...args) => spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, FINDINGS, ...args], { cwd: T, env, encoding: 'utf8', timeout: 30_000 });
  const ran = (r) => [r.status, r.signal, r.stdout.trim(), /unsettled top-level await/.test(r.stderr)];
  // One finding waits, so the step is due and loads its live deps; with no source checkout it files nothing.
  addFindings([findingEntry({ finding: F1, source: 'pass', ticket: null })], join(T, 'state'));
  const none = 'desk findings: 1 waiting, but desk records no source checkout with an origin to file them in';
  t('DS-1236 AC1 `step` finishes and prints its JSON', j(ran(cli('step'))), j([0, null, j({ lines: [none] }), false]));
  const edges = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const self = pathToFileURL(FINDINGS).href, parent = new Map();
  for (const [p, u] of edges) if (p && !parent.has(u)) parent.set(u, p);
  const back = edges.find(([p, u]) => p && u === self);
  const chain = (u) => { const c = []; for (let x = u; x && x !== self && c.length < 50; x = parent.get(x)) c.unshift(x.split('/').pop()); return ['desk-findings.mjs', ...c, 'desk-findings.mjs'].join(' -> '); };
  t('DS-1236 AC2 `step` loaded its live deps', ['review-misses.mjs', 'decider.mjs', 'asks.mjs'].map((m) => edges.some(([, u]) => u.endsWith(`/desk/bin/${m}`))).join(), 'true,true,true');
  t('DS-1236 AC2 no module desk-findings.mjs loads imports it back', back ? chain(back[0]) : null, null);
  t('DS-1236 AC1 `file` finishes and prints its line', j(ran(cli('file'))), j([0, null, none, false]));
}

// DS-1236 AC3: a model call that prints nothing is recorded with its exit code and its stderr's first line.
{
  const claude = join(scratch('desk-findings-claude-'), 'claude');
  writeFileSync(claude, '#!/bin/sh\necho "API error: overloaded" >&2\necho "second line" >&2\nexit 3\n', { mode: 0o755 });
  let how = null;
  const out = runModel('p', { claude, raw: true, login: () => ({ env: process.env }), failed: (f) => { how = f; } });
  t('DS-1236 AC3 runModel says how a call that printed nothing ended', j([out, how?.status, how?.stderr.split('\n')[0]]), j([null, 3, 'API error: overloaded']));
  const { dir } = seed();
  file(dir, { gh: stubGh().gh, target: () => 'acme/desk', now: clock(NOW), model: () => ({ error: silentCall(how) }) });
  t('DS-1236 AC3 the run records the exit code and the first stderr line', j(lastRun(dir).failed), j(['model call: the model call printed nothing (exit 3: API error: overloaded)']));
  t('DS-1236 AC3 and desk-q shows it', statusLines(dir, NOW)[0], 'Desk findings: last filed under an hour ago to acme/desk: nothing filed (model call: the model call printed nothing (exit 3: API error: overloaded)) · 2 findings waiting');
  t('a call killed at its timeout names the signal', silentCall({ status: null, signal: 'SIGKILL', error: 'ETIMEDOUT', stderr: '' }), 'the model call printed nothing (killed by SIGKILL)');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
