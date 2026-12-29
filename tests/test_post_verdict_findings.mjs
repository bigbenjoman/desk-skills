// suite: findings after desk's clean verdict reach a fix try (DS-1490): another reviewer's P0 or P1, a redraft with its reason, and queue.mjs handback on a done ticket's open PR
// layer: L2
import { chmodSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideFixTries } from '../desk/bin/pass/fix-tries.mjs';
import { decideUndraft } from '../desk/bin/pass/undraft.mjs';
import { fixTryQuote } from '../desk/bin/pass/shared.mjs';
import { lateFix, instructionFix, fixBrief, fixTask } from '../desk/bin/fix-tries.mjs';
import { readThreads, latePosts, THREADS_QUERY } from '../desk/bin/review-threads.mjs';
import { carryComment, redraftAsk, redraftAnswered, undraftComment } from '../desk/bin/undraft.mjs';
import { AGENT_SETTLED, GRANTED, grantComment } from '../desk/bin/accept-gaps.mjs';
import { SHIM_DIR } from '../desk/bin/gh-calls.mjs';
import { LEDGER_BEGIN } from '../desk/bin/ledger.mjs';
import { ACCEPT_TEXT } from '../desk/bin/accept-gaps.mjs';
import { commentBody, handBody } from '../desk/bin/feedback-options.mjs';
import { remind } from '../desk/bin/needs-you-waiting.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const HEAD = 'a'.repeat(40);
const ALL_ZERO = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const marker = (counts, sha = HEAD) => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} ${counts} vendor=codex-cross round=1 -->\nclean`;
// A review at HEAD that left one gap, with its places line, and that gap's entry in a fix's gap_lists.
const EVERY = 'AC1: "the pass makes no such call" — src/a.mjs:4 still makes one';
const PLACES = { gap: 'AC1', search: "git grep -n 'gh api' -- src", places: ['src/a.mjs:4', 'src/b.mjs:9'] };
const GAP_BODY = `${marker(ALL_ZERO.replace('gaps=0', 'gaps=1')).replace(/\nclean$/, '')}\n<!-- desk-review:places v=1 gaps=1 items=${JSON.stringify([PLACES])} -->\n\n### Requirement gaps\n- ${EVERY}`;
const GAP_LISTS = [{ gap: 'AC1', texts: [EVERY], search: PLACES.search, places: PLACES.places }];
const VERDICT_AT ='2026-12-09T10:00:00Z';
const verdict = { id: 'R-desk', author: { login: 'desk-bot' }, body: marker(ALL_ZERO), state: 'COMMENTED', submittedAt: VERDICT_AT, commit: { oid: HEAD } };
const P1 = '**P1** desk/bin/queue.mjs:509 requeue refuses the done ticket, so the fix never starts';
const payload = ({ reviews = [], comments = [] } = {}) => ({ data: { repository: { pullRequest: {
  headRefOid: HEAD, reviewDecision: 'REVIEW_REQUIRED', author: { login: 'desk-bot' },
  reviews: { nodes: [verdict, ...reviews] }, comments: { nodes: comments }, reviewThreads: { nodes: [] } } } } });
const comment = (id, login, at, body) => ({ id, author: { login }, createdAt: at, body });

// The read carries the PR's author and its conversation comments.
t('the threads read asks for the PR author and its comments', /author\{login\}/.test(THREADS_QUERY) && /comments\(last:\d+\)\{nodes\{id author\{login __typename\} body createdAt\}\}/.test(THREADS_QUERY), true);

// AC1: a post after the clean verdict, from anyone but the PR's author (or desk's own handle), is late.
{
  const p = payload({ comments: [comment('C-early', 'codex', '2026-12-09T09:00:00Z', P1), comment('C-late', 'codex', '2026-12-09T11:00:00Z', P1),
    comment('C-own', 'desk-bot', '2026-12-09T11:00:00Z', P1), comment('C-empty', 'teammate', '2026-12-09T11:00:00Z', '  ')],
  reviews: [{ id: 'R-pullbot', author: { login: 'pullbot[bot]' }, body: P1, state: 'COMMENTED', submittedAt: '2026-12-09T12:00:00Z', commit: { oid: HEAD } },
    { id: 'R-dismissed', author: { login: 'teammate' }, body: P1, state: 'DISMISSED', submittedAt: '2026-12-09T12:00:00Z', commit: { oid: HEAD } },
    { id: 'R-pending', author: { login: 'teammate' }, body: P1, state: 'PENDING', submittedAt: null, commit: { oid: HEAD } },
    { id: 'R-ghost', author: null, body: P1, state: 'COMMENTED', submittedAt: '2026-12-09T12:00:00Z', commit: { oid: HEAD } }] });
  const r = readThreads(p, { handle: 'desk-bot', clean: ALL_ZERO });
  t('AC1 the clean verdict at the head is read', r.verdict, HEAD);
  t('AC1 only posts after it, by another reviewer, with text, are late, oldest first (no dismissed, pending or authorless review)', j(r.late.map((x) => x.id)), j(['C-late', 'R-pullbot']));
  const dirty = payload({ comments: [comment('C-late', 'codex', '2026-12-09T11:00:00Z', P1)] });
  dirty.data.repository.pullRequest.reviews.nodes[0] = { ...verdict, body: marker('p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0') };
  t('AC1 with no clean verdict at the head nothing is late (the review fix route has it)', readThreads(dirty, { handle: 'desk-bot', clean: ALL_ZERO }).late.length, 0);
  t('AC1 a verdict with no time reads nothing late', latePosts(p.data.repository.pullRequest, null).length, 0);
  t('AC1 a payload with no comments (an older read) still reads', j(readThreads({ data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: [verdict] }, reviewThreads: { nodes: [] } } } } }, { handle: 'desk-bot', clean: ALL_ZERO }).late), '[]');
}

// AC1: the late posts' P0s and P1s, each with its file:line, go to one fix try quoting them.
{
  const posts = [{ id: 'C-late', login: 'codex', at: '2026-12-09T11:00:00Z', body: `Review of the head:\n\n${P1}\n\nP2 desk/bin/x.mjs:3 a nit` },
    { id: 'C-chat', login: 'teammate', at: '2026-12-09T11:05:00Z', body: 'Looks good, but is the P1 real?' }];
  const c = lateFix({ key: 'T-1' }, { pr: 2409, head: HEAD, posts });
  t('AC1 a late P1 with its file:line sends a fix try', j([c?.call, c?.fix?.kind, c?.fix?.from, c?.fix?.pr, c?.fix?.head === HEAD, c?.fix?.ready]), j(['requeue', 'instruction', 'review', 2409, true, true]));
  t('AC1 quoting the finding, not the P2 or the chat', c.fix.answer, `codex: ${P1}`);
  t('AC1 recording the post it came from', j(c.fix.sources), j(['C-late']));
  t('AC1 a post with no P0 or P1 at a file:line sends none', lateFix({ key: 'T-1' }, { pr: 2409, head: HEAD, posts: [posts[1]] }), null);
  t('AC1 a post already sent is not sent again (its try recorded it)', lateFix({ key: 'T-1', fix_tries: [{ kind: 'instruction', sources: ['C-late'] }] }, { pr: 2409, head: HEAD, posts }), null);
  t('AC1 nor while its try is the current fix', lateFix({ key: 'T-1', fix: { kind: 'instruction', sources: ['C-late'] } }, { pr: 2409, head: HEAD, posts }), null);
  const brief = fixBrief({ key: 'T-1', fix: c.fix });
  t('AC1 the briefing quotes the finding and who posted it', brief.includes('## Review findings posted after the clean verdict on PR #2409') && brief.includes(`> codex: ${P1}`) && brief.includes('codex posted these findings'), true);
  const task = fixTask({ key: 'T-1', fix: c.fix });
  t('AC1 its worker fixes them, leaves the PR out of draft and reviews the new head', task.includes('fix the findings posted on PR #2409') && task.includes('leave the PR out of draft') && task.includes('review the new head'), true);
  t('AC1 the try kept on the ticket records its sources', j(fixTryQuote(c.fix)), j({ from: 'review', sources: ['C-late'] }));
}

// AC1 through the pass's fix tries step: a green, clean ready PR with a late P1 is requeued, not put to the person.
{
  const GATE = { required: ['tests'], advisory: [] };
  const s = { undrafted: [{ t: { key: 'T-1', state: 'done', branch: 'task/T-1', result: { pr: 2409 } }, s: { pr: 2409, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', head: HEAD, checks: [{ name: 'tests', status: 'completed', conclusion: 'success', runId: '1' }] } }],
    rowErrors: [], dry: false, base: 'main', reviewer: null, gate: GATE, stateChecks: [], conflictRows: {}, feedbackFirst: true, judgement: 'no' };
  const fb = readThreads(payload({ comments: [comment('C-late', 'codex', '2026-12-09T11:00:00Z', P1)] }), { handle: 'desk-bot', clean: ALL_ZERO });
  const reads = { ctx: { repo: 'o/r', base: 'main', ...GATE, operator: [], builds: [], premerge: [], stateChecks: [], reruns: () => 0, cooledDown: true, waived: () => false }, baseMerge: () => false,
    moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false }), comments: () => [], atHead: () => ({ clean: true }), verdict: () => ({ clean: true }) };
  const handlers = { reads: () => reads, feedback: () => ({ ...fb, payload: {} }), 'gate-hold': () => null, apply: () => 'requeued', out: () => null, report: () => null, set: () => null, 'external-seen': () => null };
  const report = { failed: [] };
  const as = runSteps({ name: 'fix tries', snapshot: () => s, decide: decideFixTries, handlers, report });
  const applied = as.filter((a) => a.type === 'apply');
  t('AC1 the pass sends the ticket to a fix try on its PR', j(applied.map((a) => [a.call.call, a.call.fix?.kind, a.call.fix?.from])), j([['requeue', 'instruction', 'review']]));
  t('AC1 and puts nothing to the person', as.filter((a) => a.type === 'report').length + report.failed.length, 0);
}

// AC1: the merge driver holds a PR while an instruction fix is open (merge-driver.sh instruction_held, proven in
// tests/test_merge_driver_holds.sh): every route here sends that kind.
t('AC1 every route sends the kind the merge driver holds on', j(['review', 'redraft', 'handback'].map((from) => instructionFix({}, { pr: 1, head: HEAD, answer: 'x', from }).kind)), j(['instruction', 'instruction', 'instruction']));

// AC1: a late review naming its P1 only on a code line (an inline comment) counts; a resolved thread does not.
{
  const p = payload({ reviews: [{ id: 'R-codex', author: { login: 'codex[bot]' }, body: '', state: 'COMMENTED', submittedAt: '2026-12-09T11:00:00Z', commit: { oid: HEAD } }] });
  p.data.repository.pullRequest.reviewThreads.nodes = [
    { id: 'T1', isResolved: false, path: 'desk/bin/queue.mjs', line: 509, comments: { nodes: [{ author: { login: 'codex[bot]' }, body: '**P1** requeue refuses the done ticket', pullRequestReview: { id: 'R-codex' } }] } },
    { id: 'T2', isResolved: true, path: 'desk/bin/a.mjs', line: 3, comments: { nodes: [{ author: { login: 'codex[bot]' }, body: '**P0** fixed already', pullRequestReview: { id: 'R-codex' } }] } }];
  const late = readThreads(p, { handle: 'desk-bot', clean: ALL_ZERO }).late;
  t('AC1 a late review with an empty body and an inline P1 is late', j(late.map((x) => [x.id, x.inline.length])), j([['R-codex', 1]]));
  const c = lateFix({ key: 'T-1' }, { pr: 2409, head: HEAD, posts: late });
  t('AC1 its inline P1 is quoted with its file:line', c?.fix?.answer, 'codex[bot]: P1: desk/bin/queue.mjs:509 requeue refuses the done ticket');
}

// AC1: Codex opens an inline finding with a severity badge image, not the bare word; a P2 badge is not a finding.
{
  const badge = (sev, title) => `**<sub><sub>![${sev} Badge](https://img.shields.io/badge/${sev}-orange?style=flat)</sub></sub>  ${title}**`;
  const posts = [{ id: 'R-badge', login: 'codex[bot]', body: '', inline: [
    { path: 'desk/bin/queue.mjs', line: 509, body: badge('P1', 'requeue refuses the done ticket') },
    { path: 'desk/bin/a.mjs', line: 3, body: badge('P2', 'naming') }] }];
  const c = lateFix({ key: 'T-1' }, { pr: 2409, head: HEAD, posts });
  t('AC1 a badge-led inline P1 is a finding and a P2 badge is not', c?.fix?.answer, 'codex[bot]: P1: desk/bin/queue.mjs:509 requeue refuses the done ticket');
  // A bare severity keeps a link on its line whole, and a line ending in `__init__` keeps it: only a
  // bold the lead opened, and nothing after the severity closed, loses its closing marker.
  const bare = (body) => lateFix({ key: 'T-1' }, { pr: 2409, head: HEAD, posts: [{ id: 'R-bare', login: 'codex[bot]', body: '', inline: [{ path: 'a.mjs', line: 1, body }] }] })?.fix?.answer;
  t('AC1 a bare **P1** line keeps its mid-line link', bare('**P1** is wrong [link](x) here'), 'codex[bot]: P1: a.mjs:1 is wrong [link](x) here');
  t('AC1 a plain P1 line keeps its mid-line link', bare('P1 is wrong [link](x) here'), 'codex[bot]: P1: a.mjs:1 is wrong [link](x) here');
  t('AC1 a line ending in __init__ keeps it', bare('**P1** fix __init__'), 'codex[bot]: P1: a.mjs:1 fix __init__');
  t('AC1 a bold the lead opened loses only its closing marker', bare('**P1 fix __init__**'), 'codex[bot]: P1: a.mjs:1 fix __init__');
}

// AC2: a redraft with its reason posted is a fix try with that reason; once its try has run it holds nothing.
{
  const redrafts = [{ at: '2026-12-09T11:00:00Z', by: 'orchestrator' }];
  const comments = [comment('C1', 'orchestrator', '2026-12-09T11:02:00Z', 'Codex found a P1 at desk/bin/queue.mjs:509: requeue refuses the done ticket'),
    comment('C2', 'someone-else', '2026-12-09T11:01:00Z', 'drive-by'), comment('C3', 'orchestrator', '2026-12-09T09:00:00Z', 'an old note')];
  // This machine's workers have posted marked as workers since MARKED, long before the redrafts here.
  const MARKED = '2026-12-01T00:00:00Z';
  const ask = (tk, made, posts, opt = {}) => redraftAsk(tk, made, posts, { marked: MARKED, ...opt });
  const a = ask({}, redrafts, comments);
  t('AC2 the newest post after the redraft is its reason', j(a), j({ at: redrafts[0].at, by: 'orchestrator', why: comments[0].body }));
  // desk's own comment from the same login (its undraft comment) is never a reason, nor one before the redraft.
  const own = [comment('D1', 'orchestrator', '2026-12-09T11:03:00Z', 'Out of draft: the desk-review verdict posted on this head is clean'),
    comment('D2', 'orchestrator', '2026-12-09T10:59:00Z', 'a note just before the redraft'),
    { id: 'R9', author: { login: 'orchestrator' }, submittedAt: '2026-12-09T11:04:00Z', body: '<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 -->' }];
  t('AC2 desk\'s own comment or review, or a post before the redraft, is no reason', ask({}, redrafts, own), null);
  // Triage's call: anyone but desk's worker may post the reason, as a comment or as a review body.
  const other = [comment('O1', 'orchestrator', '2026-12-09T11:01:00Z', 'Redrafting: the requeue path is wrong')];
  t('AC2 a reason posted by someone other than the redrafter is read', ask({}, [{ at: redrafts[0].at, by: 'ben' }], other)?.why, 'Redrafting: the requeue path is wrong');
  const review = { id: 'R2', author: { login: 'ben' }, submittedAt: '2026-12-09T11:05:00Z', body: 'Back to draft: queue.mjs:509 refuses the done ticket' };
  t('AC2 a review body posted after the redraft is read, the newest post winning', ask({}, redrafts, [...comments, review])?.why, review.body);
  t('AC2 a redraft naming no one still reads a posted reason', j(ask({}, [{ at: redrafts[0].at, by: '' }], comments)), j({ at: redrafts[0].at, by: null, why: comments[0].body }));
  t('AC2 a redraft with no reason posted asks nothing (it stays the person\'s hold)', ask({}, redrafts, [comments[2]]), null);
  t('AC2 a redraft whose fix try recorded it is answered', redraftAnswered({ fix_tries: [{ kind: 'instruction', redraft_at: redrafts[0].at }] }, redrafts), true);
  t('AC2 and asks nothing more', ask({ fix: { redraft_at: redrafts[0].at } }, redrafts, comments), null);

  const ticket = (fields = {}) => ({ key: 'A', state: 'done', branch: 'task/A', result: { pr: 701 }, undraft: { call: 'ready', pr: 701 }, ...fields });
  const view = { headRefOid: HEAD, headRefName: 'task/A', baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', body: '', comments,
    reviews: [{ id: 'R1', author: { login: 'ben' }, body: marker(ALL_ZERO), commit: { oid: HEAD } }], statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] };
  const snap = (tk) => ({ drafts: [{ t: tk, s: { pr: 701, state: 'OPEN', isDraft: true, head: HEAD, base: 'main', checks: [] } }], spine: null, dry: false, at: '2026-12-09T12:00:00Z', repo: 'o/r', base: 'main',
    cfg: { perm: 'yes', permKey: 'pr-ready', approved: false, rerun: 'yes', localReview: '/desk-review', clean: ALL_ZERO, judgement: 'no', conflictUnreviewed: 'no', conflictReviewed: 'no', handle: 'ben', required: ['tests'], advisory: [], stateChecks: [], builds: [], evidence: null, upload: 'no' },
    gates: { required: ['tests'], advisory: [] }, evidenceErrors: null, buildErrors: [], fixRowErrors: [], clearsRows: {}, failureClass: false, gatedByReviewer: () => false,
    reads: { untriggered: () => ({}), runOf: () => null, fault: () => null, stale: () => ({}), baseMoves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false, behind: () => null }),
      driver: () => ({ reruns: () => 0, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }), built: () => null, evidenceRun: () => null, missingShots: () => [], shotDir: () => '/s', baseReads: () => ({}), reviewComments: () => ({ comments: [] }) } });
  const drive = (tk, events, seen = view, cfg = {}, carry = () => false, s = snap(tk)) => {
    const TYPES = ['pr-view', 'events', 'cancel', 'build', 'rebuilt', 'evidence', 'ready', 'comment', 'update-branch', 'pr-files', 'conflict-files', 'base-at',
      'set', 'report', 'out', 'set-batch', 'apply-fix', 'take', 'gate-hold', 'upload', 'rerun-draft', 'carried', 'record-carry', 'verdict-read', 'note', 'undraft-error', 'evidence-failures', 'body-note'];
    const answer = (type, a) => (type === 'pr-view' ? seen : type === 'events' ? events : ['cancel', 'build', 'rebuilt', 'evidence'].includes(type) ? a.rec
      : ['ready', 'comment', 'update-branch'].includes(type) ? { ok: true, out: '' } : null);
    const handlers = Object.fromEntries(TYPES.map((type) => [type, (a) => answer(type, a)]));
    const reads = { ...s.reads, baseMoves: (...a) => ({ ...s.reads.baseMoves(...a), carry }) };
    return runSteps({ name: 'undraft', snapshot: () => ({ ...s, reads, cfg: { ...s.cfg, ...cfg } }), decide: decideUndraft, handlers, report: { failed: [] } });
  };
  const held = { hold: { why: 'it was put back to draft by orchestrator', action: 'undraft #701' }, redrafts, marked: MARKED };
  const as = drive(ticket(), held);
  const fix = as.find((a) => a.type === 'apply-fix')?.fix;
  t('AC2 the pass sends a fix try with the reason, not a hold', j([fix?.call, fix?.fix?.kind, fix?.fix?.from, fix?.fix?.redraft_at, fix?.fix?.answer]), j(['requeue', 'instruction', 'redraft', redrafts[0].at, comments[0].body]));
  // Gaps the review at its head left go with the reason, each with its places, whether or not a review fix would.
  const gapView = { ...view, reviews: [{ ...view.reviews[0], body: GAP_BODY }] };
  const redraftLists = (cfg, seen = gapView) => drive(ticket(), held, seen, cfg).find((a) => a.type === 'apply-fix')?.fix?.fix;
  for (const judgement of ['yes', 'no']) t(`DS-2056 AC2 with judgement ${judgement} the redraft's try carries the gap, its search and every place`, j([redraftLists({ gapPlaces: true, judgement })].map((f) => [f?.from, f?.gap_lists])), j([['redraft', GAP_LISTS]]));
  // A base merge moved the head past the reviewed commit, whose verdict still holds, whatever else holds the draft.
  const MERGED = 'c'.repeat(40);
  const afterMerge = (cfg, seen = {}, carry = (sha) => sha === HEAD) => drive(ticket(), held, { ...gapView, headRefOid: MERGED, ...seen }, { gapPlaces: true, ...cfg }, carry).find((a) => a.type === 'apply-fix')?.fix?.fix?.gap_lists;
  const RED = { statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE' }] };
  for (const judgement of ['yes', 'no']) t(`DS-2056 AC2 with judgement ${judgement} so it does for a review carried past a base merge, on a green draft, a red one and one in conflict`,
    j([afterMerge({ judgement }), afterMerge({ judgement }, RED), afterMerge({ judgement }, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })]), j([GAP_LISTS, GAP_LISTS, GAP_LISTS]));
  // Another account's review a red gate counts, desk's own at the head clean.
  const byBot = { ...view, reviews: [...view.reviews, { id: 'R2', author: { login: 'agent-pullbot' }, body: GAP_BODY, commit: { oid: HEAD } }] };
  const gateRed = [{ name: 'gate', status: 'completed', conclusion: 'failure', runId: '9', errors: ['1 open requirement gap(s).'] }];
  const s2 = snap(ticket()); s2.drafts[0].s.checks = gateRed; s2.gates = { required: ['gate'], advisory: [] }; Object.assign(s2.cfg, { gapPlaces: true, stateChecks: [{ name: 'gate', kind: 'approval' }] });
  t('DS-2056 AC2 so does the redraft\'s try for another account\'s review a red gate counts', j(drive(ticket(), held, byBot, {}, () => false, s2).find((a) => a.type === 'apply-fix')?.fix?.fix?.gap_lists), j(GAP_LISTS));
  t('a review that no longer holds names no gap of its own', j(afterMerge({}, {}, () => false) ?? null), 'null');
  t('DS-2056 AC3 a review with no list: the gap goes without places, for the brief to ask for them', j(redraftLists({ gapPlaces: true }, { ...gapView, reviews: [{ ...gapView.reviews[0], body: GAP_BODY.replace(/^<!-- desk-review:places.*\n/m, '') }] })?.gap_lists), j([{ gap: 'AC1', texts: [EVERY] }]));
  t('DS-2056 AC7 with the row off it names no places', 'gap_lists' in redraftLists({ gapPlaces: false }), false);
  t('AC2 nothing is put to the person and it is not undrafted',as.filter((a) => (a.type === 'report' && a.list === 'waiting') || a.type === 'ready').length, 0);
  const rec = JSON.parse(as.filter((a) => a.type === 'set').flatMap((a) => a.fields).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  t('AC2 its record is no hold', rec.call, 'wait');
  const after = drive(ticket({ fix_tries: [{ kind: 'instruction', redraft_at: redrafts[0].at }] }), held);
  t('AC2 once its try has run, the redraft holds nothing: the clean draft leaves draft', after.some((a) => a.type === 'ready') && !after.some((a) => a.type === 'apply-fix'), true);
  const silent = drive(ticket(), { ...held, redrafts: [{ at: '2026-12-09T13:00:00Z', by: 'ben' }] });
  t('AC2 a redraft with no reason stays the person\'s hold', silent.some((a) => a.type === 'report' && a.list === 'waiting' && /HELD/.test(a.line)) && !silent.some((a) => a.type === 'apply-fix'), true);

  // A post of desk's after a silent redraft is no reason, whichever login it goes up under: desk may
  // post from the person's own handle, here `ben`, who also put the PR back to draft.
  const silentBy = [{ at: '2026-12-09T13:00:00Z', by: 'ben' }];
  const later = (body, login = 'ben') => comment('L1', login, '2026-12-09T13:05:00Z', body);
  const heldStill = (as) => as.some((a) => a.type === 'report' && a.list === 'waiting' && /HELD/.test(a.line)) && !as.some((a) => a.type === 'apply-fix' || a.type === 'ready');
  // A worker's own words reach GitHub through desk's gh wrapper, which marks them: the reply is posted
  // here as a worker posts it (`gh pr comment`, DESK_GH_ROLE worker), with a gh that prints the body sent.
  const G = scratch('test-ds1490-gh-');
  mkdirSync(join(G, 'bin'));
  writeFileSync(join(G, 'bin', 'gh'), '#!/bin/sh\nwhile [ $# -gt 1 ]; do if [ "$1" = --body ]; then printf %s "$2"; fi; shift; done\n');
  chmodSync(join(G, 'bin', 'gh'), 0o755);
  const REPLY = 'desk/bin/queue.mjs:509 "requeue refuses the done ticket": fixed in abc1234, handback now takes it.';
  const posted = (role) => spawnSync(join(SHIM_DIR, 'gh'), ['pr', 'comment', '701', '--repo', 'o/r', '--body', REPLY], { encoding: 'utf8',
    env: { HOME: G, PATH: `${SHIM_DIR}:${join(G, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`, DESK_GH_LOG_DIR: join(G, 'log'), TMPDIR: G, ...(role ? { DESK_GH_ROLE: role } : {}) } }).stdout;
  const workerReply = later(posted('worker'));
  t('AC2 a worker\'s reply reaches the PR marked as a worker\'s', workerReply.body, `<!-- desk-worker -->\n${REPLY}`);
  t('AC2 a worker\'s reply after a silent redraft is no reason, though it posts from the redrafter\'s login', ask({}, silentBy, [workerReply]), null);
  t('AC2 the same words posted by the person from that login are the reason', ask({}, silentBy, [later(posted(null))])?.why, REPLY);
  t('AC2 the person\'s reason is read past a worker\'s later reply', ask({}, silentBy, [comment('P1', 'ben', '2026-12-09T13:02:00Z', 'Back to draft: the wrong path'), workerReply])?.why, 'Back to draft: the wrong path');
  t('AC2 a silent redraft followed by a worker\'s reply stays the person\'s hold', heldStill(drive(ticket(), { ...held, redrafts: silentBy }, { ...view, comments: [workerReply] })), true);
  // What desk's own code posts on an open PR, each from the function that builds it.
  const GAP = ['PERSON\'S CALL · AC2 "posts why" — the reason is read from any post. Recommended: accept'];
  const built = { 'undraft comment': undraftComment(ALL_ZERO, HEAD, ALL_ZERO), 'undraft comment on a carried review': undraftComment(ALL_ZERO, HEAD, ALL_ZERO, 'b'.repeat(40), 'aaa..bbb'),
    'carried-review comment': carryComment('b'.repeat(40), HEAD, 'aaa..bbb'), 'acceptance of a gap under the grant': grantComment(GAP, {}, GRANTED), 'acceptance of a gap on the review\'s recommendation': grantComment(GAP, {}, AGENT_SETTLED),
    'review report': marker(ALL_ZERO), 'review report in PullBot\'s form': '<!-- pullbot:local -->\n<!-- pullbot:verdict v=1 -->\nclean', 'ledger comment': `${LEDGER_BEGIN}\n### Children` };
  // desk-needs-you's posts on open review feedback (DS-1521): an acceptance as built of a finding with no
  // thread, and a hand-off to a reviewer, with findings and for changes requested.
  const FINDING = { body: true, text: 'ben\'s review: "the guard is missing"' };
  Object.assign(built, { 'acceptance of a finding as built through desk-needs-you': commentBody(FINDING, ACCEPT_TEXT),
    'hand-off of review feedback through desk-needs-you': handBody('carol', 701, [FINDING]), 'hand-off of changes requested through desk-needs-you': handBody('carol', 701, []) });
  // Its reminder to a reviewer who has not answered, as it is posted.
  const waits = { slug: 'acme__remind', batch: null, stateDir: scratch('desk-remind-') };
  remind({ r: waits, person: 'Carol', requests: [{ r: waits, id: '#701', pr: 701, login: 'carol', name: 'Carol', at: '2026-12-01T09:00:00Z', reminded: null }] },
    { say: (ok, line) => ({ ok, line }), reads: { pr: () => ({ v: { state: 'OPEN', reviewRequests: [{ login: 'carol' }] } }), gh: (args) => { built['reminder to a reviewer through desk-needs-you'] = args.at(-1); return { ok: true, out: '' }; } } });
  t('desk-needs-you\'s reminder is posted, naming the reviewer', String(built['reminder to a reviewer through desk-needs-you']).startsWith('@carol, a reminder: PR #701 '), true);
  for (const [what, body] of Object.entries(built)) t(`AC2 desk's ${what} after a silent redraft is no reason`, ask({}, silentBy, [later(body)]), null);
  t('DS-1521 a reply the person posts through desk-needs-you is their reason', ask({}, silentBy, [later(commentBody(FINDING, 'Back to draft: the guard goes first'))])?.why, commentBody(FINDING, 'Back to draft: the guard goes first'));
  t('AC2 a person quoting one of desk\'s posts above their reason is read', ask({}, silentBy, [later(`> ${GRANTED}\n\nNo: back to draft, AC2 is not met`)])?.why, `> ${GRANTED}\n\nNo: back to draft, AC2 is not met`);
  // Every place desk's own code posts a PR comment. A new one is a new kind of desk post: make redraftAsk
  // know it as desk's (undraft.mjs deskPost) and prove it above before counting it here. pass.mjs's are the
  // gap acceptance, the undraft comment and the follow-step comment, which goes on a merged PR only;
  // feedback-options.mjs's are desk-needs-you's reply or acceptance with no thread, and its hand-off;
  // needs-you-waiting.mjs's is its reminder to a reviewer.
  const BIN = fileURLToPath(new URL('../desk/bin/', import.meta.url));
  const posts = Object.fromEntries(readdirSync(BIN, { recursive: true }).filter((f) => /\.(mjs|sh)$/.test(f)).sort()
    .map((f) => [f, (readFileSync(join(BIN, f), 'utf8').match(/\['pr', 'comment'|gh pr comment "\$/g) ?? []).length]).filter(([, n]) => n));
  t('AC2 desk\'s own code posts PR comments from these places only', j(posts), j({ 'feedback-options.mjs': 2, 'ledger.mjs': 1, 'merge-driver.sh': 1, 'needs-you-waiting.mjs': 1, 'needs-you.mjs': 1, 'pass.mjs': 3 }));
  // A cloud ticket's session runs outside desk's gh wrapper and writes as the login that opened its PR.
  const cloud = ticket({ location: 'cloud', cloud: { pr: 701, opener: 'cloud-session' } });
  const sessionSaid = later('I took the narrower fix and pushed it.', 'cloud-session');
  t('AC2 on a cloud ticket\'s PR its session\'s post is no reason', ask(cloud, silentBy, [sessionSaid], { session: 'Cloud-Session' }), null);
  t('AC2 a silent redraft followed by its session\'s post stays the person\'s hold', heldStill(drive(cloud, { ...held, redrafts: silentBy }, { ...view, comments: [sessionSaid] })), true);
  t('AC2 the same login on a local ticket\'s PR is anyone\'s, and its post is read', drive(ticket(), { ...held, redrafts: silentBy }, { ...view, comments: [sessionSaid] }).find((a) => a.type === 'apply-fix')?.fix?.fix?.answer, sessionSaid.body);
  // A worker started before desk's gh wrapper marked posts wrote unmarked, and may still be running for a
  // day after: a redraft made before then is read for no reason, as before, and stays the person's hold.
  const unmarkedReply = later(REPLY);
  t('AC2 a redraft made before this machine\'s workers posted marked, within a day after, or with no such time kept, is read for no reason',
    j([null, '2026-12-09T14:00:00Z', '2026-12-08T13:00:01Z'].map((marked) => ask({}, silentBy, [unmarkedReply], { marked }))), j([null, null, null]));
  t('AC2 one made over a day after is read', ask({}, silentBy, [unmarkedReply], { marked: '2026-12-08T12:59:59Z' })?.why, REPLY);
  t('AC2 so a worker\'s unmarked reply from before then leaves the redraft the person\'s hold', heldStill(drive(ticket(), { hold: held.hold, redrafts: silentBy, marked: '2026-12-09T14:00:00Z' }, { ...view, comments: [unmarkedReply] })), true);
  // The reason posted only as a review body, which carries submittedAt where a comment carries createdAt.
  const reasonReview = { id: 'R3', author: { login: 'orchestrator' }, state: 'COMMENTED', submittedAt: '2026-12-09T13:06:00Z', body: 'Back to draft: desk/bin/queue.mjs:509 refuses the done ticket', commit: { oid: HEAD } };
  const byReview = drive(ticket(), { ...held, redrafts: silentBy }, { ...view, comments: [], reviews: [...view.reviews, reasonReview] }).find((a) => a.type === 'apply-fix')?.fix;
  t('AC2 a reason posted only as a review body sends the fix try', j([byReview?.fix?.kind, byReview?.fix?.from, byReview?.fix?.redraft_at, byReview?.fix?.answer]), j(['instruction', 'redraft', silentBy[0].at, reasonReview.body]));
}

// AC3: queue.mjs handback on a done ticket with an open PR sends it to a fix try, without --fresh.
{
  const T = scratch('test-ds1490-');
  {
    mkdirSync(join(T, 'home'), { recursive: true }); mkdirSync(join(T, 'state', 'logs'), { recursive: true });
    writeFileSync(join(T, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n');
    execFileSync('git', ['init', '-q', join(T, 'repo')]);
    const env = { ...process.env, HOME: join(T, 'home'), DESK_CONFIG: join(T, 'config.md'), DESK_QUEUE: join(T, 'queue.json'), DESK_REPO_DIR: join(T, 'repo'), DESK_AUTOPILOT_STATE: join(T, 'state') };
    delete env.CLAUDE_CONFIG_DIR;
    const Q = fileURLToPath(new URL('../desk/bin/queue.mjs', import.meta.url));
    const q = (...a) => spawnSync(process.execPath, [Q, ...a], { env, encoding: 'utf8' });
    const tk = () => JSON.parse(readFileSync(join(T, 'queue.json'), 'utf8')).tickets['D-1'];
    q('init', 't'); q('add', 'D-1'); q('set', 'D-1', 'state=triaged', 'lane=A');
    q('set', 'D-1', 'state=done', 'stage=9/9', 'result.pr=2409', `pr_status={"pr":2409,"state":"OPEN","isDraft":false,"head":"${HEAD}"}`);
    const refused = q('requeue', 'D-1');
    t('AC3 requeue still refuses it, and names handback', refused.status !== 0 && /queue\.mjs handback D-1 "<what to fix>"/.test(refused.stdout + refused.stderr), true);
    const r = q('handback', 'D-1', 'Codex: P1 at desk/bin/queue.mjs:509, requeue refuses the done ticket');
    t('AC3 one command sends it back', r.status, 0);
    const now = tk();
    t('AC3 requeued with a fix try on its open PR, its reason quoted', j([now.state, now.fix?.kind, now.fix?.from, now.fix?.pr, now.fix?.ready, now.fix?.head === HEAD, now.fix?.answer]),
      j(['triaged', 'instruction', 'handback', 2409, true, true, 'Codex: P1 at desk/bin/queue.mjs:509, requeue refuses the done ticket']));
    t('AC3 its PR is kept, not restarted from Stage 0', now.result?.pr, 2409);
    t('AC3 and the output says so', /sent back for a fix try on its open PR #2409/.test(r.stdout), true);
    q('add', 'D-2'); q('set', 'D-2', 'state=triaged', 'lane=A'); q('set', 'D-2', 'state=done', 'stage=9/9');
    t('AC3 a done ticket with no open PR is still not handed back', q('handback', 'D-2', 'x').status !== 0, true);
    // The gaps desk's review at the PR's head left go with it, each with its places.
    mkdirSync(join(T, 'bin')); writeFileSync(join(T, 'bin', 'gh'), `#!/bin/sh\ncase "$*" in "pr view 2410 "*) cat '${join(T, 'pr.json')}';; *) exit 1;; esac\n`, { mode: 0o755 });
    env.PATH = `${join(T, 'bin')}:${process.env.PATH}`;
    const config = readFileSync(join(T, 'config.md'), 'utf8');
    const back = (row, pr, ...more) => {
      writeFileSync(join(T, 'config.md'), `${config}\n## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | \`me\` |\n\n## 3b. Machine limits\n| Field | Value |\n|---|---|\n| Review: gap place lists | \`${row}\` |\n`);
      writeFileSync(join(T, 'pr.json'), pr ? JSON.stringify(pr) : 'unread');
      q('set', 'D-1', 'fix=null', 'state=done', 'result.pr=2410', `pr_status={"pr":2410,"state":"OPEN","isDraft":true,"head":"${HEAD}"}`, 'undraft={"call":"person","pr":2410,"why":"its review verdict is not clean (gaps=1)"}', ...more);
      const r2 = q('handback', 'D-1', 'fix AC1 everywhere');
      return j([r2.status, tk().fix?.from, tk().fix?.gap_lists]);
    };
    const gapPr = { headRefOid: HEAD, reviews: [{ id: 'R1', author: { login: 'me' }, body: GAP_BODY }] };
    t('DS-2056 AC2 handback sends the gap, its search and every place', back('on', gapPr), j([0, 'handback', GAP_LISTS]));
    t('DS-2056 AC3 a review it cannot read is said, the gaps marked unread', back('on', null), j([0, 'handback', [{ unread: true }]]));
    t('DS-2056 AC7 with the row off it names no places', back('off', gapPr), j([0, 'handback', undefined]));
    // The reviewed commit, then an empty commit it is carried past, as the PR's head on the repo's own origin.
    const g = (...a) => execFileSync('git', ['-C', join(T, 'repo'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    execFileSync('git', ['init', '-q', '--bare', join(T, 'origin.git')]);
    g('remote', 'add', 'origin', join(T, 'origin.git'));
    g('commit', '-q', '--allow-empty', '-m', 'base'); g('push', '-q', 'origin', 'HEAD:refs/heads/main');
    g('commit', '-q', '--allow-empty', '-m', 'reviewed'); const reviewed = g('rev-parse', 'HEAD');
    g('commit', '-q', '--allow-empty', '-m', 'moved'); g('push', '-q', 'origin', 'HEAD:refs/pull/2410/head');
    env.DESK_REPO_ROOT = join(T, 'repo');
    const movedPr = { headRefOid: g('rev-parse', 'HEAD'), baseRefName: 'main', reviews: [{ ...gapPr.reviews[0], body: GAP_BODY.replace(HEAD, reviewed) }] };
    t('DS-2056 AC2 handback sends them for a review carried to a newer head', back('on', movedPr), j([0, 'handback', GAP_LISTS]));
    const sessionPr = { ...gapPr, reviews: [{ ...gapPr.reviews[0], author: { login: 'session' } }] };
    // The gate's rows come from the repo's config, and its count from the status the last pass read.
    const gateStatus = `pr_status=${JSON.stringify({ pr: 2410, state: 'OPEN', isDraft: false, head: HEAD, checks: [{ name: 'gate', status: 'completed', conclusion: 'failure', runId: '9', errors: ['1 open requirement gap(s).'] }] })}`;
    const deskClean = { id: 'R0', author: { login: 'me' }, body: marker(ALL_ZERO), commit: { oid: HEAD } }, botGap = { ...gapPr.reviews[0], author: { login: 'agent-pullbot' } };
    const counted = (pr) => back('on` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Required checks | `gate` |\n| State checks | `gate: approval', pr, gateStatus, 'undraft=null');
    t('DS-2056 AC2 and for another account\'s review a red gate counts', counted({ ...gapPr, reviews: [deskClean, botGap] }), j([0, 'handback', GAP_LISTS]));
    t('DS-2056 AC3 gaps that gate counts and no review lists are to be read in the review it counts', counted({ ...gapPr, reviews: [deskClean] }), j([0, 'handback', [{ unread: true, from: 'the review the "gate" check counts' }]]));
    t('DS-2056 AC2 and for one its cloud session posted', back('on', sessionPr, 'location=cloud', 'cloud={"pr":2410,"opener":"session"}'), j([0, 'handback', GAP_LISTS]));
  }
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
