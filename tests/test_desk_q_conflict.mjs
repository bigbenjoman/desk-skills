// suite: a PR in conflict with no conflict try left needs you whatever else holds it, and one with a try left does not
// layer: L1
// covers: desk/bin/desk-q-conflict.mjs
import { scratch } from './scratch.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// HOME and every desk path point into the scratch dir before any desk module loads.
const T = scratch('desk-q-conflict-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const { needText, prNeed, prWhy, segText, shownState } = await import('../desk/bin/desk-q-model.mjs');
const { conflictFix } = await import('../desk/bin/fix-tries.mjs');
const { fixTryQuote } = await import('../desk/bin/pass/shared.mjs');
const { decideConflictNow } = await import('../desk/bin/pass/fix-tries.mjs');
const { sendFixTry } = await import('../desk/bin/pass/fix-tries-run.mjs');
const { runSteps } = await import('../desk/bin/pass/run-phase.mjs');
const { conflictLeft, conflictSaid, withConflictFiles, withConflictSaid } = await import('../desk/bin/desk-q-conflict.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const CTX = { base: 'main', required: [], advisory: [], merges: true, rerunsRun: true };
// A conflict try as the pass records it (fixTryQuote); `more` changes the record.
const tried = (head, more = {}) => ({ try: 1, head, kind: 'conflict', what: 'conflicts with main', ...fixTryQuote({ kind: 'conflict', pr: 55, base: 'main', files: ['src/old.ts'] }), ...more });
// The files the pass last read the PR in conflict on, src/cart.ts at its head h2.
const NOW = { pr: 55, head: 'h2', files: ['src/cart.ts'] };
// Ticket SH-5, done, its open PR #55 in conflict at head h2; `ps` changes the PR's status, `more` the ticket.
const ticket = (fix_tries, more = {}, ps = {}) => ({ key: 'SH-5', state: 'done', result: { pr: 55 }, fix_tries, conflict_now: NOW, ...more,
  pr_status: { pr: 55, state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', head: 'h2', checks: [], at: '2026-12-28T10:00:00Z', ...ps } });
const need = (x, ctx = CTX) => { const q = { tickets: { [x.key]: x } }; return `${shownState(q, x, ctx)}: ${segText(prNeed(q, x, ctx, null).segs)}`; };
const code = (x) => prWhy({ q: { tickets: { [x.key]: x } }, ctx: CTX }, x)?.code;
const SPENT = 'needs: still in conflict with main after 1 fix try: src/cart.ts';
const atHead = [tried('h2')];

// None left: both tries made, one made at this head, or the repair cap reached by tries that each worked.
t('both tries made', need(ticket([tried('h0'), tried('h1', { try: 2 })])), 'needs: still in conflict with main after 2 fix tries: src/cart.ts');
t('one try made at the PR\'s own head', need(ticket(atHead)), SPENT);
const worked = ['a', 'b', 'c', 'd', 'e'].map((x, i) => tried(`h${x}`, { try: i + 1, base_sha: `b${x}`, merge_base: `m${x}` }));
t('five repairs that each worked', need(ticket(worked)), 'needs: still in conflict with main after 5 repairs, the most one PR gets: src/cart.ts');
const UNNAMED = 'needs: still in conflict with main after 1 fix try';
t('no pass has read its files yet: none is named, the last try\'s neither', need(ticket(atHead, { conflict_now: null, fix: { try: 1, of: 2, pr: 55, kind: 'conflict', files: ['src/old.ts'], finished: '2026-12-28T09:30:00Z' } })), UNNAMED);
t('nor files read at an older head, which this one may have repaired', need(ticket(atHead, { conflict_now: { ...NOW, head: 'h1' } })), UNNAMED);
// Five tries the pass sent for src/a.ts, each of which worked; the base then moves, and the PR conflicts
// only in src/b.ts. Each step is the pass's own: the try sent, the stuck call, and the files kept.
{
  const x = ticket([], { conflict_now: null });
  const set = (...pairs) => { for (const p of pairs) { const at = p.indexOf('='); x[p.slice(0, at)] = JSON.parse(p.slice(at + 1)); } return null; };
  const passAt = (n, files) => {
    x.pr_status = { ...x.pr_status, head: `h${n}` };
    const c = conflictFix(x, { pr: 55, head: `h${n}`, base: 'main', files, baseAt: { base_sha: `b${n}`, merge_base: `m${n}` } });
    if (c.call === 'stuck') set(`stuck=${JSON.stringify({ why: c.why, act: c.act, pr: 55, head: `h${n}` })}`);
    else { sendFixTry(x, c.fix, { at: `2026-12-28T0${n}:00:00Z`, requeue: () => null, set }); x.fix.finished = `2026-12-28T0${n}:30:00Z`; }
    runSteps({ name: 'conflicting files', snapshot: () => ({ tickets: [x], dry: false }), decide: decideConflictNow, handlers: { 'conflict-files': () => files, set: (a) => set(...a.fields) }, report: { failed: [] } });
    return c.call;
  };
  t('five tries go out for src/a.ts, and none after them', [1, 2, 3, 4, 5].map((n) => passAt(n, ['src/a.ts'])).concat(passAt(6, ['src/b.ts'])).join(), 'requeue,requeue,requeue,requeue,requeue,stuck');
  const B_ONLY = 'needs: still in conflict with main after 5 repairs, the most one PR gets: src/b.ts';
  t('its row names src/b.ts only', need(x), B_ONLY);
  t('so it does with no stuck reason, or another\'s', [need({ ...x, stuck: null }), need({ ...x, stuck: { why: 'review not clean after 2 fix tries', head: 'h6' } })].join(' | '), `${B_ONLY} | needs: review not clean after 2 fix tries · ${B_ONLY.slice(7)}`);
  t('and the audit is given that same list', conflictLeft(x)?.join(), 'src/b.ts');
}
// No file to name, and the reason the pass recorded for that.
{
  const WHY = 'git could not fetch its branch and main', SAID = ` · conflicting files not listed: ${WHY}`;
  const unlisted = (more = {}, head = 'h2') => ticket(atHead, { conflict_now: { pr: 55, head, files: [], unread: WHY }, ...more });
  t('the saved reason is said where there is no list', need(unlisted()), `${UNNAMED}${SAID}`);
  t('a reason saved at an older head is not', need(unlisted({}, 'h1')), UNNAMED);
  t('stuck on the conflict or on its review, the reason follows', [need(unlisted({ stuck: { why: 'still in conflict with main after 1 fix try', head: 'h2' } })), need(unlisted({ stuck: { why: 'review not clean after 2 fix tries', head: 'h2' } }))].join(' | '),
    `${UNNAMED}${SAID} | needs: review not clean after 2 fix tries · ${UNNAMED.slice(7)}${SAID}`);
  const item = (said) => { const i = withConflictFiles(unlisted(), { need: said }, 'main'); return `${i.need} (${i.putOffNeed})`; };
  t('needs-you says it too, put off by its words without it', [item('PR #55 is in conflict with main.'), item('Settle the review')].join(' | '),
    `PR #55 is in conflict with main. Conflicting files not listed: ${WHY}. (PR #55 is in conflict with main.) | Settle the review. It is also in conflict with main: resolve that on its branch too. Conflicting files not listed: ${WHY}. (Settle the review)`);
}
// A ticket not done on its PR, the PR kept as stuck_pr (pass/stuck-prs.mjs): its park or hold leads, and the
// conflict follows with its files, or why none are named, once no try is left or under way.
{
  const notDone = (more = {}, ps = {}) => { const { pr_status, result: _, ...x } = ticket(atHead); return { ...x, state: 'parked', park: { question: 'Which plan name?' }, stuck_pr: { ...pr_status, ...ps, left: 'held' }, ...more }; };
  const row = (x) => needText({ q: { tickets: { [x.key]: x } }, ctx: CTX }, { t: x, k: 'needs' });
  const IN = 'PR #55 is in conflict with its base';
  t('a parked ticket\'s row says its PR\'s conflict after its park', row(notDone()), `Which plan name? · ${IN} in src/cart.ts`);
  t('and why no file is named', row(notDone({ conflict_now: { pr: 55, head: 'h2', files: [], unread: 'git could not merge it' } })), `Which plan name? · ${IN}, conflicting files not listed: git could not merge it`);
  const silent = { 'files of an older head': [{ conflict_now: { ...NOW, head: 'h1' } }], 'a try left': [{ fix_tries: [tried('h1')] }], 'no conflict now': [{}, { mergeable: 'MERGEABLE', mergeState: 'CLEAN' }], 'a try finished since it was read': [{ fix: { try: 1, of: 2, pr: 55, kind: 'conflict', finished: '2026-12-28T10:05:00Z' } }] };
  for (const [what, a] of Object.entries(silent)) t(`its row is its park alone with ${what}`, row(notDone(...a)), 'Which plan name?');
  t('a fix try under way, or a worker on it, says nothing of it', [conflictSaid(notDone({ state: 'triaged', fix: { kind: 'conflict' } })), conflictSaid(notDone({ state: 'running' }))].join(), ',');
  t('the audit, which wants such a PR shown as needing you, is given none of them', conflictLeft(notDone()), null);
  const i = withConflictSaid(notDone(), { need: 'Which plan name?' });
  t('needs-you says it too, put off by its words without it', `${i.need} (${i.putOffNeed})`, `Which plan name? ${IN} in src/cart.ts. (Which plan name?)`);
}
// The last one made, though not marked finished yet: no try comes after it.
const inFlight = { fix: { try: 2, of: 2, pr: 55, kind: 'conflict' } };
t('the last conflict try still in flight', need(ticket([tried('h0'), tried('h2', { try: 2 })], inFlight)), 'needs: still in conflict with main after 2 fix tries: src/cart.ts');
const CAPPED = 'needs: still in conflict with main after 5 repairs, the most one PR gets: src/cart.ts';
t('the fifth repair still in flight', need(ticket(worked, inFlight)), CAPPED);
t('its reason is the conflict\'s', code(ticket(atHead)), 'conflict');

// Whatever else would show the PR merging or waiting never hides it.
const draft = { isDraft: true };
const undraft = (call, why) => ({ undraft: { call, why, action: null, pr: 55, sha: 'h2' } });
const beside = {
  'a reviewer check that holds it': [{ gate_hold: { head: 'h2' } }],
  'review feedback a worker would take': [{ merge_blocked: 'review feedback: src/a.ts: rename this' }],
  'a draft whose checks are running': [undraft('wait', 'checks are still running'), draft],
  'a draft GitHub is still reading': [undraft('wait', 'GitHub has not said whether it conflicts'), draft],
  'a draft ready to come out': [undraft('ready', 'clean and green'), draft],
  'a draft recorded in conflict': [undraft('conflict', 'it has a merge conflict with its base'), draft],
  'a draft held until another PR merges': [{ ...undraft('held', 'it was put back to draft'), draft_hold: { pr: 55, repo: 'acme/shop', n: 54, reason: 'after #54', at: '2026-12-28T09:00:00Z' } }, draft],
};
for (const [what, [more, ps]] of Object.entries(beside)) t(`beside ${what}`, need(ticket(atHead, more, ps)), SPENT);
// Nor while the last repair is still in flight; one in flight with another after it leaves each as it was.
// Under the progress budget a sixth try is left for other kinds, so review feedback still goes to a worker.
const BUDGET = { ...CTX, levers: { on: ['progress-budget'], unknown: [] } };
for (const [what, [more, ps]] of Object.entries(beside)) {
  t(`the fifth repair in flight, beside ${what}`, need(ticket(worked, { ...inFlight, ...more }, ps), BUDGET), CAPPED);
  t(`a first try in flight, beside ${what}, is not yet the person's`, /^needs/.test(need(ticket(atHead, { ...inFlight, ...more }, ps))), false);
}

// A step already the person's keeps its reason, and gains what it leaves out.
const stuck = (why) => ticket(atHead, { stuck: { why, head: 'h2' } });
t('stuck on its review: the conflict is said after it', need(stuck('review not clean after 2 fix tries')), 'needs: review not clean after 2 fix tries · still in conflict with main after 1 fix try: src/cart.ts');
t('and its reason stays the review\'s', code(stuck('review not clean after 2 fix tries')), 'stuck');
const TALLY = 'review not clean after 2 fix tries (1 conflict, 1 review): 1 P1 — P1: src/cart.ts:9 the total is wrong';
t('stuck on its review, whose reason counts a conflict try and cites the only conflicting file: the conflict is still said', need(stuck(TALLY)), `needs: ${TALLY} · still in conflict with main after 1 fix try: src/cart.ts`);
t('stuck on the conflict with no file named: the files are said after it', need(stuck('still in conflict with main after 1 fix try')), 'needs: still in conflict with main after 1 fix try · conflicts in src/cart.ts');
t('stuck on the conflict naming its file: said once', need(stuck('still in conflict with main after 1 fix try: src/cart.ts')), SPENT);
t('stuck on the conflict, its last worker naming one file of two: both are said', need({ ...stuck('still in conflict with main after 1 fix try; the last try said: src/cart.ts left unresolved'), conflict_now: { ...NOW, files: ['src/cart.ts', 'src/tax.ts'] } }),
  'needs: still in conflict with main after 1 fix try; the last try said: src/cart.ts left unresolved · conflicts in src/cart.ts, src/tax.ts');
const lastSaid = (said, files) => need({ ...stuck(`still in conflict with main after 1 fix try; the last try said: ${said}`), conflict_now: { ...NOW, files } }).split(' · ')[1] ?? 'nothing added';
t('a file whose path is part of a longer one named is not itself named', [lastSaid('web/package.json is left', ['package.json', 'web/package.json']), lastSaid('src/a.tsx is left', ['src/a.ts', 'src/a.tsx'])].join(' | '),
  'conflicts in package.json, web/package.json | conflicts in src/a.ts, src/a.tsx');
t('each named whole, in quotes or before a full stop, is said once', lastSaid('left `package.json`, then web/package.json.', ['package.json', 'web/package.json']), 'nothing added');

// Negative controls: a try left, a try in flight, and no conflict at all each read as they did.
const next = (n) => `merging: merge conflict with main · the next pass sends it to a worker, try ${n} of 2`;
t('no try made yet', need(ticket([])), next(1));
t('one try, made at an older head', need(ticket([tried('h1')])), next(2));
t('tries of other kinds at this head', need(ticket([tried('h1', { kind: 'checks' }), tried('h2', { kind: 'review' })])), next(1));
t('a conflict try still in flight', need(ticket(atHead, { fix: { try: 1, of: 2, pr: 55, kind: 'conflict' } })), next(2));
// A finished try the PR has not been read since: its status is the one the try was sent for.
const ended = (finished, more = {}) => ({ conflict_now: null, fix: { try: 1, of: 2, pr: 55, kind: 'conflict', finished, ...more } });
const UNREAD = 'merging: a fix try has finished · the next pass reads whether it still conflicts with main';
const unread = ticket(atHead, ended('2026-12-28T10:05:00Z'));
t('a conflict try finished since the PR was read', need(unread), UNREAD);
t('and the audit is given no conflict for it', conflictLeft(unread), null);
t('so is the fifth repair', need(ticket(worked, ended('2026-12-28T10:05:00Z'))), UNREAD);
t('read again since, still in conflict at the try\'s head: it needs you', need(ticket(atHead, { ...ended('2026-12-28T10:05:00Z'), conflict_now: NOW }, { at: '2026-12-28T10:06:00Z' })), SPENT);
t('a try no worker ran changes nothing', need(ticket(atHead, { ...ended('2026-12-28T10:05:00Z', { no_worker: true }), conflict_now: NOW })), SPENT);
const drafted = (...more) => need(ticket(...more, draft));
const inRecord = undraft('conflict', 'it has a merge conflict with its base');
t('a draft recorded in conflict, both its tries made and the last finished since it was read', drafted([tried('h1'), tried('h2', { try: 2 })], { ...ended('2026-12-28T10:05:00Z', { try: 2 }), ...inRecord }), UNREAD);
t('so is one with a try left', drafted([tried('h1')], { ...ended('2026-12-28T10:05:00Z'), ...inRecord }), UNREAD);
t('a draft read again since, with a try left, is sent to a worker', need(ticket([tried('h1')], { ...ended('2026-12-28T10:05:00Z'), ...inRecord }, { ...draft, at: '2026-12-28T10:06:00Z' })), next(2));
const green = { mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }] };
t('no conflict, its tries spent on an earlier one', need(ticket(atHead, {}, green)), 'merging: 1 check passed · merges at the next pass');

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
