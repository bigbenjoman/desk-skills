// suite: pass phase: reopen and undraft (the decisions)
// layer: L1
// covers: desk/bin/draft-hold.mjs desk/bin/pass/undraft.mjs
import { readFileSync } from 'node:fs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReopen, decideRenames, decideUndraft, decideRelease, undraftWrite, uploadPush } from '../desk/bin/pass/undraft.mjs';
import { mergeFirstIn } from '../desk/bin/draft-hold.mjs';
import { personHold } from '../desk/bin/undraft.mjs';
import { conflictFilesIn, fixTryQuote, cloudHead, cloudPoster, sessionLogin, verdictHandle, verdictPosted } from '../desk/bin/pass/shared.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { flakyWaiver, notesIn, parseFlaky, normaliseRollup } from '../desk/bin/gate.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const HEAD = 'a'.repeat(40);
const BASE_HEAD = 'c'.repeat(40);
const AT = '2026-11-19T12:00:00.000Z';
const ALL_ZERO = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const marker = (counts) => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${HEAD} ${counts} vendor=codex-cross round=1 -->\nclean`;
const review = (body) => ({ id: 'R1', author: { login: 'ben' }, body, commit: { oid: HEAD } });
const ticket = (key, fields = {}) => ({ key, state: 'done', branch: `task/${key}`, result: { pr: 701 }, ...fields });
const status = (fields = {}) => ({ pr: 701, state: 'OPEN', isDraft: true, head: HEAD, base: 'main', base_head: BASE_HEAD, checks: [], ...fields });
// The draft's gh pr view: mergeable, green on `tests`, with one review at its head.
const view = (reviews, fields = {}) => ({
  headRefOid: HEAD, headRefName: 'task/A', baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', body: '', comments: [],
  reviews, statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }], ...fields,
});
// The undraft snapshot, with stub readers: none starts a process or reads anything.
const undraftSnap = (drafts, fields = {}) => ({
  drafts, spine: null, dry: false, at: AT, repo: 'o/r', base: 'main',
  cfg: { perm: 'yes', permKey: 'pr-ready', approved: false, rerun: 'yes', localReview: '/desk-review', clean: ALL_ZERO, judgement: 'no', conflictUnreviewed: 'no', conflictReviewed: 'no', handle: 'ben', required: ['tests'], advisory: [], stateChecks: [], builds: [], evidence: null, upload: 'no' },
  gates: { required: ['tests'], advisory: [] }, evidenceErrors: null, buildErrors: [], fixRowErrors: [], clearsRows: {}, failureClass: false,
  gatedByReviewer: () => false,
  reads: {
    untriggered: () => ({}), runOf: () => null, fault: () => null, stale: () => ({}),
    baseMoves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false, behind: () => null }),
    driver: () => ({ reruns: () => 0, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }),
    built: () => null, evidenceRun: () => null, missingShots: () => [], shotDir: () => '/state/images/A', baseReads: () => ({}),
    reviewComments: () => ({ comments: [] }),
  },
  ...fields,
});

// The runner with stub handlers: each read answers from `answers` (a value, or a function of the action).
const READS = { 'pr-close': { ok: true, out: '' }, 'pr-reopen': { ok: true, out: '' }, fetch: true, 'child-renames': [], events: { hold: null }, 'first-pr': null, 'pr-view': null, 'pr-files': [], 'conflict-files': null, 'base-at': null, ready: { ok: true, out: '' }, comment: { ok: true, out: '' }, 'update-branch': { ok: true, out: '' } };
const RECS = ['cancel', 'build', 'rebuilt', 'evidence'];
const WRITES = ['set', 'report', 'out', 'set-batch', 'apply-fix', 'take', 'gate-hold', 'upload', 'rerun-draft', 'carried', 'record-carry', 'verdict-read', 'note', 'undraft-error', 'evidence-failures', 'body-note', 'forget-tries'];
function drive(decide, s, answers = {}) {
  const handlers = Object.fromEntries([...Object.keys(READS), ...RECS, ...WRITES].map((type) => [type, (a) => {
    if (Object.hasOwn(answers, type)) return typeof answers[type] === 'function' ? answers[type](a) : answers[type];
    return RECS.includes(type) ? a.rec : READS[type];
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'undraft', snapshot: () => s, decide, handlers, report });
  return { actions, failed: report.failed };
}
const types = (as) => as.map((a) => a.type);
const lines = (as, type = 'out') => as.filter((a) => a.type === type).map((a) => a.line);
const waits = (as) => as.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => a.line);
const sets = (as) => as.filter((a) => a.type === 'set').flatMap((a) => a.fields);
// What acts on a draft: undraft it, re-run, cancel or build its checks, start a run, or send a worker.
const ACTS = new Set(['ready', 'comment', 'rerun-draft', 'cancel', 'build', 'rebuilt', 'evidence', 'apply-fix', 'upload', 'update-branch']);
const acts = (as) => as.filter((a) => ACTS.has(a.type)).map((a) => a.type);

// A clean, green draft leaves draft, with its comment, and its record reads ready.
{
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]) });
  t('a clean green draft is undrafted and commented on', j(acts(actions)), '["ready","comment"]');
  t('and its record reads ready', JSON.parse(sets(actions).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call, 'ready');
}

// DS-1514: a draft red on its checks keeps the gate's code-red checks on its record, by name, which
// desk-q-model.mjs draftNeed reads to tell a draft held only on its base's red from one red on its own.
{
  const rollup = [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }];
  const run = (undraft) => drive(decideUndraft, undraftSnap([{ t: ticket('A', undraft ? { undraft } : {}), s: status() }], { fixRowErrors: ['x'] }), { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: rollup }) }).actions;
  const rec = (as) => JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  const first = rec(run());
  t('DS-1514 AC1 a checks call keeps its red checks on the record, once each by name', `${first.call} ${j(first.failing)}`, `checks ${j([{ name: 'lint' }])}`);
  const { at: _at, ...kept } = first;
  t('DS-1514 the next pass, the same checks red, writes nothing new', sets(run(kept)).some((f) => f.startsWith('undraft=')), false);
  const { failing: _f, ...older } = kept;
  t('DS-1514 a record kept before failing was gains it on the next pass', j(rec(run(older)).failing), j([{ name: 'lint' }]));
  // A red §4 State check beside them that a person clears is on the record too, so a draft held
  // on its base's red still asks for it; one a review clears is not.
  const snap = undraftSnap([{ t: ticket('A'), s: status() }], { fixRowErrors: ['x'] });
  snap.cfg.stateChecks = [{ name: 'PR title' }, { name: 'verdict', kind: 'verdict' }];
  const stated = drive(decideUndraft, snap, { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: [...rollup, ...['PR title', 'verdict'].map((name) => ({ name, status: 'COMPLETED', conclusion: 'FAILURE' }))] }) }).actions;
  t('DS-1567 AC5 a red state check a person clears is kept with them, one a review clears is not', j(rec(stated).failing), j([{ name: 'lint' }, { name: 'PR title' }]));
}

// DS-2012: a draft waiting on an offline runner keeps the runner on its record, with no DRAFT line, and
// the tries spent on its check meanwhile are dropped.
{
  const rollup = [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'VERA', status: 'COMPLETED', conclusion: 'CANCELLED', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/78' }];
  const run = (spent, dry = false) => {
    const snap = undraftSnap([{ t: ticket('A'), s: status() }], { dry });
    Object.assign(snap.reads, { runnerWait: () => ({ labels: 'self-hosted, vera', since: AT, offline: true, registered: true, ran: false }), driver: () => ({ reruns: () => spent, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }) });
    return drive(decideUndraft, snap, { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: rollup }) }).actions;
  };
  const as = run(2), rec = JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  t('DS-2012 AC5 the draft waits under the runner, asking nobody anything', j([rec.call, rec.offline?.map((o) => [o.name, o.labels, o.status]), acts(as), waits(as)]), j(['wait', [['VERA', 'self-hosted, vera', 'cancelled']], [], []]));
  t('DS-2012 the tries spent while it was offline are dropped', j(as.filter((a) => a.type === 'forget-tries').map((a) => [a.pr, a.checks])), j([[701, ['VERA']]]));
  t('DS-2012 none spent, or a dry run, drops nothing', [run(0), run(2, true)].some((x) => types(x).includes('forget-tries')), false);
}

// DS-1861: a DRAFT line is put to whoever the snapshot's causeOf says takes ticket t's step.
{
  const run = (fields) => drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }], { fixRowErrors: ['x'], ...fields }),
    { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE' }] }) }).actions.find((a) => a.line?.startsWith('A: DRAFT — '));
  t('DS-1861 AC2 a draft\'s line on another person\'s ticket waits on them, else on the person', j([run({}).cause, run({ causeOf: (x) => (x.key === 'A' ? 'others-step' : 'step') }).cause]), j(['step', 'others-step']));
}

// DS-1124: a non-UI draft whose screenshot upload crashed on both tries leaves draft, keeps the upload as
// a follow-on step under §3 pr-edit, and raises one machine push; a UI one, or a repo with §4 Evidence
// workflow set, stays draft.
{
  const crashed = (fields = {}) => ticket('A', { upload_crash: { pr: 701, dir: '/state/images/A', tries: 2, log: '/state/images/A.upload.log' }, ...fields });
  const nonUi = (yes) => ({ reads: { ...undraftSnap([]).reads, nonUi: () => yes } });
  const run = (tk, fields) => drive(decideUndraft, undraftSnap([{ t: tk, s: status() }], fields), { 'pr-view': view([review(marker(ALL_ZERO))], { body: 'x _drag a.png_' }) }).actions;
  const out = run(crashed(), nonUi(true));
  t('DS-1124 AC1 a non-UI draft whose upload crashed twice is undrafted', j(acts(out)), '["ready","comment"]');
  const follow = JSON.parse(sets(out).find((f) => f.startsWith('follow_on='))?.slice(10) ?? '[]');
  t('DS-1124 AC1 with a follow-on step under §3 pr-edit', j(follow.map((x) => [x.step.startsWith("put the screenshots desk's upload crashed on into #701's body"), x.row])), j([[true, 'pr-edit']]));
  const pushes = (tickets) => uploadPush(tickets, 'o/r');
  t('DS-1124 AC1 and one machine health:upload push while its step is still to run', j(pushes({ A: { key: 'A', follow_on: follow } }).map((p) => [p.key, p.text.includes('PR #701 (A) in o/r')])), j([['health:upload', true]]));
  t('DS-1124 two tickets so held are one push naming both', j(pushes({ A: { key: 'A', follow_on: follow }, B: { key: 'B', follow_on: follow } }).map((p) => p.text.includes('PR #701 (A), PR #701 (B)'))), '[true]');
  t('DS-1124 none for a step naming a PR the ticket has since moved off', j(pushes({ A: { key: 'A', follow_on: follow, result: { pr: 702 } } })), '[]');
  t('DS-1124 none once the step is settled, or with no upload step', j([...pushes({ A: { key: 'A', follow_on: follow, follow_on_done: AT } }), ...pushes({ B: { key: 'B', follow_on: [{ step: 'other', row: null }] } }), ...pushes(null)]), '[]');
  const steps = (as) => JSON.parse(sets(as).find((f) => f.startsWith('follow_on='))?.slice(10) ?? '[]').map((x) => x.step.slice(0, 14));
  const had = run(crashed({ follow_on: [{ step: 'an earlier step', row: null }] }), nonUi(true));
  t('DS-1124 an earlier follow-on step still to run is kept', j(steps(had)), j(['an earlier ste', 'put the screen']));
  const settled = run(crashed({ follow_on: [{ step: 'an earlier step', row: null }], follow_on_done: AT }), nonUi(true));
  t('DS-1124 a settled list is opened again with only the new step, its run steps left settled', `${j(steps(settled))} ${sets(settled).includes('follow_on_done=null')}`, `${j(['put the screen'])} true`);
  t('DS-1124 AC2 a repo whose §4 Evidence workflow is set keeps it draft', acts(run(crashed(), { ...nonUi(true), cfg: { ...undraftSnap([]).cfg, evidence: { workflow: 'pr-evidence.yml' } } })).includes('ready'), false);
  t('DS-1124 AC4 a draft that changes UI stays draft', acts(run(crashed(), nonUi(false))).includes('ready'), false);
  t('DS-1124 AC4 no triage read (no nonUi reader) stays draft', acts(run(crashed())).includes('ready'), false);
  const first = run(crashed({ upload_crash: { pr: 701, dir: '/state/images/A', tries: 1, log: 'l' } }), nonUi(true));
  t('DS-1124 AC3 the first crash waits on its retry, keeping no step', `${acts(first).includes('ready')} ${sets(first).some((f) => f.startsWith('follow_on='))}`, 'false false');
  // Under §3 pr-ready ask the person undrafts it: the step is kept once, not every pass.
  const ask = (tk) => run(tk, { ...nonUi(true), cfg: { ...undraftSnap([]).cfg, perm: 'ask' } });
  const asked = ask(crashed());
  t('DS-1124 under pr-ready ask it stays draft for the person, with the step kept', `${acts(asked).includes('ready')} ${sets(asked).some((f) => f.startsWith('follow_on='))}`, 'false true');
  const step = JSON.parse(sets(asked).find((f) => f.startsWith('follow_on=')).slice(10));
  t('DS-1124 the next pass, its step kept, writes it again nowhere', sets(ask(crashed({ follow_on: step }))).some((f) => f.startsWith('follow_on=')), false);
}

// #1982 AC2: a draft whose screenshots wait in an upload queue its uploader found GitHub's page broken
// for leaves draft, says so, and its body gets the note naming them; no follow-on step is kept.
{
  const WHY = "GitHub's PR page changed: the comment composer took no file by its file input, add-files button, drop or paste";
  const snap = (cfg = {}) => ({ reads: { ...undraftSnap([]).reads, missingShots: () => [], uploadBroken: (_t, names) => ({ why: WHY, files: names.map((n) => `/state/images/A/${n}`) }) }, cfg: { ...undraftSnap([]).cfg, upload: 'yes', ...cfg } });
  const run = (fields, answers = {}) => drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }], fields), { 'pr-view': view([review(marker(ALL_ZERO))], { body: 'x _drag a.png_' }), 'body-note': { ok: true, out: '' }, ...answers }).actions;
  const out = run(snap());
  t('#1982 AC2 the draft is undrafted rather than held', j(acts(out)), '["ready","comment"]');
  const note = out.find((a) => a.type === 'body-note');
  t('#1982 AC2 its body gets the note naming the queued files', j(note?.queued), j({ why: WHY, files: ['/state/images/A/a.png'] }));
  t('#1982 AC2 the note is written before the PR leaves draft, as no pass reads a ready PR\'s body again', types(out).filter((x) => x === 'body-note' || x === 'ready').join(' '), 'body-note ready');
  t('#1982 AC2 and the pass says the screenshots are queued with the upload broken', lines(out).some((l) => l === `undraft: PR #701 (A) leaves draft with its screenshots queued: upload broken (${WHY}); its body names them: /state/images/A/a.png`), true);
  t('#1982 AC2 no follow-on step is kept: the queue puts them in', sets(out).some((f) => f.startsWith('follow_on=')), false);
  const asked = run(snap({ perm: 'ask' }), { 'body-note': { ok: true, already: true } });
  t('#1982 AC2 under pr-ready ask, a note already in the body is not said again', `${acts(asked).includes('ready')} ${asked.some((a) => a.type === 'body-note')} ${lines(asked).some((l) => /queued/.test(l))}`, 'false true false');
  const failed = run(snap(), { 'body-note': { ok: false, out: 'HTTP 502' } });
  t('#1982 AC2 a note that could not be written keeps the PR draft, for the next pass to write it', `${acts(failed).includes('ready')} ${lines(failed).some((l) => l === 'undraft: PR #701 (A) stays draft for now: its body could not be given the names of the screenshots queued (HTTP 502); the next pass tries again')}`, 'false true');
  t('#1982 AC2 and its record waits', JSON.parse(sets(failed).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call, 'wait');
  const denied = run(snap(), { 'body-note': { ok: false, denied: true, out: 'config §3 pr-edit is "no"' } });
  t('#1982 AC2 a note §3 pr-edit refuses holds no draft, as no pass could write it', `${acts(denied).includes('ready')} ${lines(denied).some((l) => l.endsWith('its body could not be given the names of the screenshots queued (config §3 pr-edit is "no")'))}`, 'true true');
}

// issue-1556: a cloud ticket's draft PR with the verdict its session posted at its current head goes
// straight on, with no review try, and the ledger records the verdict as the cloud's; one at an older
// head gets a review try, as today.
{
  const OLD = 'b'.repeat(40);
  const cloudT = (head = HEAD, fields = {}) => ticket('A', { location: 'cloud', cloud: { started: AT, pr_at: AT, head }, ...fields });
  const at = (sha) => review(marker(ALL_ZERO).replace(`sha=${HEAD}`, `sha=${sha}`));
  const { actions } = drive(decideUndraft, undraftSnap([{ t: cloudT(), s: status() }]), { 'pr-view': view([at(HEAD)]) });
  t('issue-1556 AC1 a cloud PR with its verdict at the head is undrafted, with no review try', j(acts(actions)), '["ready","comment"]');
  t('issue-1557 AC1 the cloud verdict read carries its reviews and base, for its shadow review', j(actions.filter((a) => a.type === 'verdict-read').map((a) => [a.reviews.length, a.base, a.handle])), j([[1, 'main', 'ben']]));
  t('issue-1556 AC3 and its verdict is recorded as the cloud\'s', j(actions.filter((a) => a.type === 'verdict-read').map((a) => [a.key, a.pr, a.head === HEAD, a.location])), j([['A', 701, true, 'cloud']]));
  t('issue-1556 the undraft line says the cloud session\'s verdict let it on', lines(actions).some((l) => l.includes('on the verdict its cloud session posted')), true);
  const old = drive(decideUndraft, undraftSnap([{ t: cloudT(OLD), s: status() }]), { 'pr-view': view([at(OLD)]) }).actions;
  const fix = old.find((a) => a.type === 'apply-fix')?.fix;
  t('issue-1556 AC2 a cloud PR whose verdict is at an older head gets a review try', `${fix?.call}:${fix?.fix?.kind}:${acts(old).includes('ready')}`, 'requeue:rereview:false');
  t('issue-1556 AC2 and no verdict is recorded', types(old).includes('verdict-read'), false);
  const local = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([at(HEAD)]) }).actions;
  t('issue-1556 AC3 a local ticket\'s verdict is recorded as local', j(local.filter((a) => a.type === 'verdict-read').map((a) => a.location)), '["local"]');
  t('issue-1556 a dry run records nothing', types(drive(decideUndraft, undraftSnap([{ t: cloudT(), s: status() }], { dry: true }), { 'pr-view': view([at(HEAD)]) }).actions).includes('verdict-read'), false);
  // The login that opened the cloud ticket's PR counts there, and the carry it makes is recorded with it.
  const byBot = (sha) => ({ ...at(sha), author: { login: 'cloudbot' } });
  const opened = (pr) => cloudT(HEAD, { cloud: { started: AT, pr_at: AT, head: HEAD, pr, opener: 'cloudbot' } });
  t('issue-1556 AC1 the cloud PR opener\'s verdict at the head undrafts it, with no review try', j(acts(drive(decideUndraft, undraftSnap([{ t: opened(701), s: status() }]), { 'pr-view': view([byBot(HEAD)]) }).actions)), '["ready","comment"]');
  t('issue-1556 AC1 the same login\'s verdict on another PR gets a review try', drive(decideUndraft, undraftSnap([{ t: opened(702), s: status() }]), { 'pr-view': view([byBot(HEAD)]) }).actions.find((a) => a.type === 'apply-fix')?.fix?.fix?.kind, 'rereview');
  const carrySnap = (tk) => undraftSnap([{ t: tk, s: status() }], { reads: { ...undraftSnap([]).reads, baseMoves: () => ({ carry: (sha) => sha === OLD, scope: () => null, baseMerge: () => true, behind: () => null }) } });
  const carriedCloud = drive(decideUndraft, carrySnap(cloudT(OLD)), { 'pr-view': view([at(OLD)]) }).actions;
  t('issue-1556 AC3 a cloud verdict carried to the head is recorded, where it was reviewed', j(carriedCloud.filter((a) => a.type === 'verdict-read').map((a) => [a.head === HEAD, a.location])), j([[true, 'cloud']]));
  t('DS-1122 AC2 a verdict carried to the head is marked carried, so it is not kept as one posted there; one posted there is not', j([...carriedCloud, ...local].filter((a) => a.type === 'verdict-read').map((a) => a.carried)), '[true,false]');
  t('issue-1556 AC3 a local verdict carried to the head is recorded as local',j(drive(decideUndraft, carrySnap(ticket('A')), { 'pr-view': view([at(OLD)]) }).actions.filter((a) => a.type === 'verdict-read').map((a) => a.location)), '["local"]');
  t('issue-1556 cloudHead: the head a cloud ticket\'s session left', cloudHead(cloudT()), HEAD);
  t('issue-1556 cloudHead: none for a local ticket, or one with no head kept', j([cloudHead(ticket('A', { cloud: { head: HEAD } })), cloudHead(ticket('A', { location: 'cloud', cloud: { started: AT } }))]), '[null,null]');
  t('issue-1556 cloudHead: none once a local review try has reviewed that head', j([cloudHead(cloudT(HEAD, { fix_tries: [{ try: 1, head: HEAD, kind: 'rereview' }] })), cloudHead(cloudT(HEAD, { fix: { try: 1, head: HEAD, kind: 'rereview' } }))]), '[null,null]');
  t('issue-1556 cloudHead: none once a gaps try, which may post the verdict again, started there', cloudHead(cloudT(HEAD, { fix: { try: 1, head: HEAD, kind: 'gaps' } })), null);
  t('issue-1556 cloudHead: a try at another head leaves it', cloudHead(cloudT(HEAD, { fix_tries: [{ try: 1, head: OLD, kind: 'rereview' }] })), HEAD);

  // DS-1668: the verdict a cloud session posted at its head counts whichever login posted it, and a
  // review try goes out only once a live read of the PR's reviews finds no verdict at the head.
  const back = (fields = {}) => cloudT(HEAD, { cloud: { started: AT, pr_at: AT, head: HEAD, pr: 701 }, ...fields });
  const bySession = (sha) => ({ ...at(sha), author: { login: 'cloudsession' }, authorAssociation: 'COLLABORATOR' });
  const fixOf = (as) => as.find((a) => a.type === 'apply-fix')?.fix;
  const posted = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), { 'pr-view': view([bySession(HEAD)]) }).actions;
  t('DS-1668 AC2 a verdict at the cloud head by a login other than the handle, with no opener recorded, undrafts it with no review try', j(acts(posted)), '["ready","comment"]');
  t('DS-1668 AC2 and it is recorded as the cloud\'s, with that login counted', j(posted.filter((a) => a.type === 'verdict-read').map((a) => [a.location, a.handle])), j([['cloud', ['ben', 'cloudsession']]]));
  const liveAnswer = (live) => ({ 'pr-view': (a) => (a.fresh ? live : view([])) });
  const stale = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), liveAnswer({ headRefOid: HEAD, reviews: [bySession(HEAD)] })).actions;
  t('DS-1668 AC1 AC3 a ticket back from its cloud session, its view read before the verdict, gets no review try once the live read finds it', `${fixOf(stale)?.call}:${fixOf(stale)?.fix?.kind ?? '-'}:${acts(stale).includes('ready')}`, 'wait:-:false');
  t('DS-1668 AC1 the live read is a fresh one', stale.some((a) => a.type === 'pr-view' && a.fresh === true), true);
  t('DS-1668 AC1 and the verdict it found is recorded as the cloud\'s at the head', j(stale.filter((a) => a.type === 'verdict-read').map((a) => [a.head === HEAD, a.location, a.carried])), j([[true, 'cloud', false]]));
  const none = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), liveAnswer({ headRefOid: HEAD, reviews: [bySession(OLD)] })).actions;
  t('DS-1668 AC1 with no verdict at the head live either, the review try goes out', `${fixOf(none)?.call}:${fixOf(none)?.fix?.kind}`, 'requeue:rereview');
  const unread = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), liveAnswer(null)).actions;
  t('DS-1668 AC1 a live read that fails sends no review try this pass', `${fixOf(unread)?.call}:${fixOf(unread)?.why}`, 'wait:its reviews could not be read live before a review try; the next pass tries again');
  const moved = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), liveAnswer({ headRefOid: OLD, reviews: [] })).actions;
  t('DS-1668 AC1 a head that moved since the view sends no review try for the old head', fixOf(moved)?.call, 'wait');
  const forged = drive(decideUndraft, undraftSnap([{ t: back(), s: status() }]), liveAnswer({ headRefOid: HEAD, reviews: [{ ...at(HEAD), author: { login: 'stranger' }, authorAssociation: 'NONE' }] })).actions;
  t('DS-1668 a verdict at the cloud head by an author not tied to the repo is not counted: the review try still goes out', `${fixOf(forged)?.call}:${fixOf(forged)?.fix?.kind}:${forged.some((a) => a.type === 'verdict-read')}`, 'requeue:rereview:false');
}

// DS-1668: cloudPoster and verdictHandle count the login that posted the verdict at a cloud ticket's head.
{
  const OLD = 'b'.repeat(40);
  const verdictBy = (login, sha, authorAssociation = 'COLLABORATOR') => ({ author: { login }, authorAssociation, body: marker(ALL_ZERO).replace(`sha=${HEAD}`, `sha=${sha}`) });
  const cloudTk = (cloud = {}, fields = {}) => ticket('A', { location: 'cloud', cloud: { head: HEAD, pr: 701, ...cloud }, ...fields });
  t('DS-1668 cloudPoster: the login of the verdict at the cloud head on its own PR', cloudPoster(cloudTk(), 701, [verdictBy('x', OLD), verdictBy('cloudsession', HEAD)]), 'cloudsession');
  t('DS-1668 cloudPoster: none on another PR, at another head, or for a local ticket', j([cloudPoster(cloudTk(), 702, [verdictBy('s', HEAD)]), cloudPoster(cloudTk(), 701, [verdictBy('s', OLD)]), cloudPoster(ticket('A', { cloud: { head: HEAD, pr: 701 } }), 701, [verdictBy('s', HEAD)])]), '[null,null,null]');
  t('DS-1668 cloudPoster: an author not tied to the repo, or with no association read, never counts, even posting last', j([cloudPoster(cloudTk(), 701, [verdictBy('cloudsession', HEAD), verdictBy('stranger', HEAD, 'NONE')]), cloudPoster(cloudTk(), 701, [verdictBy('stranger', HEAD, 'CONTRIBUTOR')]), cloudPoster(cloudTk(), 701, [{ author: { login: 's' }, body: marker(ALL_ZERO) }])]), '["cloudsession",null,null]');
  t('DS-1668 cloudPoster: none once a local try started at that head', cloudPoster(cloudTk({}, { fix: { try: 1, head: HEAD, kind: 'rereview' } }), 701, [verdictBy('s', HEAD)]), null);
  t('DS-1668 verdictHandle: the poster with the opener and the handle', j(verdictHandle(cloudTk({ opener: 'bot' }), 701, 'ben', [verdictBy('cloudsession', HEAD)])), '["ben","bot","cloudsession"]');
  t('DS-1668 verdictHandle: a poster who is the handle or the opener adds nobody', j([verdictHandle(cloudTk(), 701, 'ben', [verdictBy('ben', HEAD)]), verdictHandle(cloudTk({ opener: 'bot' }), 701, 'ben', [verdictBy('bot', HEAD)])]), '["ben",["ben","bot"]]');
  t('DS-1668 verdictHandle: with no reviews given, the opener alone as before, and sessionLogin with it', j([verdictHandle(cloudTk({ opener: 'bot' }), 701, 'ben'), sessionLogin(cloudTk({ opener: 'bot' }), 701, 'ben')]), '[["ben","bot"],"bot"]');
  // The read just before a queued review try spawns.
  const f = { try: 1, pr: 701, head: HEAD, kind: 'rereview', at: AT };
  const queued = cloudTk({}, { fix: f, fix_tries: [f] });
  const live = (...reviews) => ({ headRefOid: HEAD, reviews });
  t('DS-1905 verdictPosted: a cloud session\'s verdict at the head counts, whichever login posted it, though the queued try is at that head', verdictPosted(queued, f, live(verdictBy('cloudsession', HEAD)), 'ben'), true);
  t('DS-1905 verdictPosted: not once an earlier local try ran at that head, whose verdicts are the handle\'s', verdictPosted({ ...queued, fix_tries: [{ ...f, at: 'T0', finished: 'T1' }, f] }, f, live(verdictBy('cloudsession', HEAD)), 'ben'), false);
  const left = cloudTk({}, { fix: { ...f, finished: 'T2', no_worker: true }, fix_tries: [] });
  t('DS-1905 the PR\'s own reading counts that verdict too once the try is ended with no worker, so no try is queued for it again', j([cloudHead(left), verdictHandle(left, 701, 'ben', [verdictBy('cloudsession', HEAD)])]), j([HEAD, ['ben', 'cloudsession']]));
  t('DS-1905 verdictPosted: a try whose worker ran has the verdict the handle posted, and no cloud session\'s', j([verdictPosted(queued, f, live(verdictBy('ben', HEAD)), 'ben', true), verdictPosted(queued, f, live(verdictBy('cloudsession', HEAD)), 'ben', true)]), '[true,false]');
  t('DS-1905 verdictPosted: none for an older head, with no reviews, or for another kind of try', j([verdictPosted(queued, f, live(verdictBy('ben', OLD)), 'ben'), verdictPosted(queued, f, { headRefOid: HEAD }, 'ben'), verdictPosted(queued, { ...f, kind: 'checks' }, live(verdictBy('ben', HEAD)), 'ben')]), '[false,false,false]');
}

// A draft whose head merges from main alone moved since its clean verdict says its review try is free.
{
  const OLD = 'b'.repeat(40);
  const at = review(marker(ALL_ZERO).replace(`sha=${HEAD}`, `sha=${OLD}`));
  const snapOnly = (only) => undraftSnap([{ t: ticket('A'), s: status() }], { reads: { ...undraftSnap([]).reads, baseMoves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: (from) => only && from === OLD, behind: () => null }) } });
  const fixOf = (only) => drive(decideUndraft, snapOnly(only), { 'pr-view': view([at]) }).actions.find((a) => a.type === 'apply-fix')?.fix?.fix;
  const free = fixOf(true);
  t('issue-1885 AC3 a merge-only draft\'s review try names why it is free', j([free?.kind, /\(free of the fix tries: head moved by a merge from main only\)/.test(free?.what)]), j(['rereview', true]));
  const own = fixOf(false);
  t('issue-1885 AC2 a draft with a commit of its own since gets its review try as before', j([own?.kind, /free/.test(own?.what)]), j(['rereview', false]));
}

// A draft's review round whose gaps only widen a broad AC an earlier try worked, past triage's files: the
// pass reads the PR's files and triage's scope, and puts the scope question rather than a fix try.
{
  const BROAD1 = 'AC2: "an avatar wherever a person shows" — src/list.tsx:4 shows a name with no avatar';
  const gapReview = review(`${marker(ALL_ZERO.replace('gaps=0', 'gaps=1'))}\n\n### Requirement gaps\n- AC2: "an avatar wherever a person shows" — src/card.tsx:9 shows a name with no avatar\n`);
  const tried = ticket('A', { fix_tries: [{ try: 1, head: 'b'.repeat(40), kind: 'review', gaps: [BROAD1] }] });
  const asked = [];
  const wide = (files) => undraftSnap([{ t: tried, s: status() }], {
    cfg: { ...undraftSnap([]).cfg, judgement: 'yes' },
    reads: { ...undraftSnap([]).reads, outside: (n, head, key) => { asked.push(`${n}@${head === HEAD}@${key}`); return files; }, title: (key) => (key === 'A' ? 'Show the avatar on the people list' : null) },
  });
  const run = (files) => drive(decideUndraft, wide(files), { 'pr-view': view([gapReview]) }).actions.find((a) => a.type === 'apply-fix')?.fix;
  const past = run(['src/card.tsx']);
  t('a widening round past triage\'s files is the person\'s scope question, not a fix try', j([past?.call, /^review gaps only you can settle: PERSON'S CALL: AC2 reads wider than the title \("Show the avatar on the people list"\)/.test(past?.why ?? '')]), j(['stuck', true]));
  t('the out-of-scope files are read for that PR at its head and ticket', asked[0], '701@true@A');
  // The gaps this pass reads are not on the ticket yet when its line is said.
  const said = (body) => drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }], { causeOf: (x, w) => (w?.code === 'draft' && x.pr_status.isDraft && /gaps=1/.test(x.undraft?.why) ? 'step' : { cause: 'others-step', who: 'Chris Anthony' }) }), { 'pr-view': view([review(body)]) }).actions.find((a) => /DRAFT —/.test(a.line ?? ''));
  t('DS-1861 AC2 a draft\'s review gaps are the person\'s on anyone\'s ticket, from the pass that first reads them', said(`${marker(ALL_ZERO.replace('gaps=0', 'gaps=1'))}\n\n### Requirement gaps\n- PERSON'S CALL · AC2: "x" — a call. Recommended: y\n`)?.cause, 'step');
  t('DS-1861 AC2 a fix call carries this pass\'s record of the draft, which says whose step its STUCK line is', drive(decideUndraft, wide(['src/card.tsx']), { 'pr-view': view([gapReview]) }).actions.find((a) => a.type === 'apply-fix')?.undraft?.why?.includes('gaps=1'), true);
  const inside = run([]);
  t('a change inside triage\'s files is not asked the scope question: the gap at its new file:line gets its try', j([inside?.call, (inside?.why ?? '').startsWith('review gaps only you can settle')]), j(['requeue', false]));
}

// #831: the draft path reads §4 Known flaky checks as the merge driver does, from the error_notes the pass
// kept on the PR's checks: red only on a listed test, the draft leaves draft; any other failure holds it.
{
  const flaky = parseFlaky(['Integration: tests/orders.test.ts > retries a timed-out order']).flaky;
  const rollup = [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'CheckRun', name: 'Integration', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/9/job/90' }];
  const listed = { path: 'tests/orders.test.ts', title: 'tests/orders.test.ts > retries a timed-out order', message: 'AssertionError: expected 200 to be 504' };
  const kept = (notes) => normaliseRollup(rollup).map((c) => (c.name === 'Integration' ? { ...c, error_notes: notes } : c));
  const files = { 701: ['src/x.ts'] };
  const waived = (n, head, checks, names) => flakyWaiver(checks, { required: ['tests'], flaky, files: files[n], notes: notesIn(checks) })?.applies === true && names.includes('Integration');
  const run = (notes, s = {}) => drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status({ checks: kept(notes), ...s }) }], { reads: { ...undraftSnap([]).reads, waived } }),
    { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: rollup }) }).actions;
  t('#831 a draft red only on its listed flaky test leaves draft', acts(run([listed])).includes('ready'), true);
  t('#831 one also red on another test in that check does not', acts(run([listed, { ...listed, title: 'tests/orders.test.ts > totals an order' }])).includes('ready'), false);
  t('#831 nor one whose checks kept no annotations', acts(run(undefined)).includes('ready'), false);
  t('#831 nor one read at another head', acts(run([listed], { head: 'b'.repeat(40) })).includes('ready'), false);
  files[701] = ['tests/orders.test.ts'];
  t('#831 nor one changing the listed test\'s file', acts(run([listed])).includes('ready'), false);
}

// AC1: a review at the head that holds a P1 is no undraft: it goes to a fix worker.
{
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))]) });
  t('AC1 a draft whose review holds a P1 gets no undraft action', acts(actions).includes('ready'), false);
  // Its body lists no finding with its file:line, so there is nothing to send a fix worker: one review
  // worker posts the review again, and once that try was made at the head it is the person's.
  const again = actions.find((a) => a.type === 'apply-fix')?.fix?.fix;
  t('DS-2016 AC1 with no finding listed its review is posted again', j([acts(actions), waits(actions).length, again?.kind, again?.relist]), '[["apply-fix"],0,"rereview",true]');
  const twice = drive(decideUndraft, undraftSnap([{ t: { ...ticket('A'), fix_tries: [{ try: 1, head: again?.head, kind: 'rereview', relist: true }] }, s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))]) }).actions;
  t('AC1 with none listed after that it goes to the person', j([acts(twice), waits(twice).length]), '[[],1]');
  const listed = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(`${marker(ALL_ZERO.replace('p1=0', 'p1=1'))}\n- **P1** \`src/a.js:12\` reads the wrong head`)]) }).actions;
  t('AC1 with its finding listed it goes to a review fix try, and only that', j(acts(listed)), '["apply-fix"]');
  const fix = listed.find((a) => a.type === 'apply-fix')?.fix;
  t('AC1 the try is a review fix, requeued', `${fix?.call}:${fix?.fix?.kind}`, 'requeue:review');
  t('AC1 and nothing is put to the person', j(waits(listed)), '[]');
}

// AC2: a PR already reopened at this base head, its checks still unreported, is not reopened again.
{
  const reopens = [{ t: ticket('A'), s: status({ isDraft: false, reopen: { tests: 'x' } }), owed: false }];
  const again = drive(decideReopen, { reopens, reopenedAt: BASE_HEAD, dry: false, repo: 'o/r' }).actions;
  t('AC2 a PR reopened at the current base head is not reopened again', j(again), '[]');
  const moved = drive(decideReopen, { reopens, reopenedAt: 'd'.repeat(40), dry: false, repo: 'o/r' }).actions;
  t('AC2 while at a new base head it is closed and reopened, once', j(types(moved)), '["set","pr-close","pr-reopen","set","out","set-batch"]');
  t('AC2 and the batch keeps the head it was reopened at', j(moved.at(-1).fields), j([`reopened_at=${BASE_HEAD}`]));
  const owed = drive(decideReopen, { reopens: [{ ...reopens[0], s: status({ state: 'CLOSED' }), owed: true }], reopenedAt: BASE_HEAD, dry: false, repo: 'o/r' }).actions;
  t('AC2 one still owed its reopen is reopened at any head, with no second close', j(types(owed)), '["pr-reopen","set","out","set-batch"]');
  const failed = drive(decideReopen, { reopens, reopenedAt: null, dry: false, repo: 'o/r' }, { 'pr-reopen': { ok: false, out: 'boom' } }).actions;
  t('a reopen that fails is said, for the next pass', waits(failed)[0], 'reopen: PR #701 (A) is closed, to start its CI, and did not reopen (boom); the next pass tries again, or: gh pr reopen 701 --repo o/r');
}

// AC3: a person put the draft back: no undraft, rerun, build, review or fix, and a HELD line.
{
  const held = ticket('A', { undraft: { call: 'ready', pr: 701 } });
  const { actions } = drive(decideUndraft, undraftSnap([{ t: held, s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]) });
  t('AC3 a draft a person put back gets no act', j(acts(actions)), '[]');
  // DS-1490: its events are read even so, for a reason posted with the redraft; with none, the record's hold stands.
  t('AC3 its events are read for a reason posted with the redraft, and with none the record\'s hold stands', types(actions).includes('events') && JSON.parse(sets(actions).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call === 'held', true);
  t('AC3 and a HELD line', /^A: HELD — PR #701 stays draft: it was put back to draft after the pass undrafted it\. Undraft #701 to release it/.test(waits(actions)[0] ?? ''), true);
  const byEvent = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), {
    'pr-view': view([review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))]),
    events: { hold: { why: 'it was put back to draft by sam at 2026-11-18', action: 'undraft #701 to release it' } },
  }).actions;
  t('AC3 one its events say was put back gets no fix try either', j(acts(byEvent)), '[]');
  t('AC3 and is recorded held', JSON.parse(sets(byEvent).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call, 'held');
}

// DS-2019: a draft the person put back and holds until another PR merges (draft-hold.mjs).
{
  const REDRAFT = '2026-11-18T09:00:00Z', HELD_AT = '2026-11-18T10:00:00.000Z', WEB = { pr: 701, repo: 'acme/web', n: 9, reason: 'web first', at: HELD_AT };
  const heldRec = { call: 'held', why: 'it was put back to draft by sam', action: 'undraft #701 to release it', pr: 701 };
  const back = (hold = WEB, fields = {}) => ticket('A', { undraft: heldRec, ...(hold ? { draft_hold: hold } : {}), ...fields });
  const run = (tk, first, { release = true, redrafts = [{ at: REDRAFT, by: 'sam' }], dry = false, v = {}, comments, repos = ['o/r', 'acme/web'] } = {}) => {
    const s = undraftSnap([{ t: tk, s: status() }], { dry });
    s.cfg.holdRelease = release; s.reads.repos = () => repos;
    return drive(decideUndraft, s, { 'pr-view': view([review(marker(ALL_ZERO))], { ...v, ...(comments ? { comments } : {}) }), 'first-pr': first,
      events: () => ({ hold: personHold(tk, 701, redrafts), redrafts, marked: '2026-01-01T00:00:00Z' }) }).actions;
  };
  const recOf = (as) => JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  const seenOf = (as) => JSON.parse(sets(as).find((f) => f.startsWith('draft_hold.seen='))?.slice(16) ?? 'null');

  const open = run(back(), { state: 'OPEN' });
  t('DS-2019 AC1 while the named PR is open, the held one is left alone and is no wait on the person', j([acts(open), waits(open)]), '[[],[]]');
  t('DS-2019 AC1 the pass says what it waits for', lines(open).includes('A: HELD — PR #701 stays draft until acme/web#9 merges'), true);
  t('DS-2019 AC1 the read asked is of that PR in its repo', j(open.filter((a) => a.type === 'first-pr').map((a) => [a.repo, a.pr])), j([['acme/web', 9]]));
  t('DS-2019 the next pass, nothing changed, writes nothing of the hold again', sets(run(back({ ...WEB, seen: seenOf(open) }), { state: 'OPEN' })).some((f) => f.startsWith('draft_hold')), false);

  const merged = run(back(), { state: 'MERGED' });
  t('DS-2019 AC2 once it has merged, a clean green one leaves draft in that same pass', j(acts(merged)), '["ready","comment"]');
  t('DS-2019 AC2 the hold is recorded released before the PR is undrafted', `${sets(merged).includes(`draft_hold.released=${HELD_AT}`)} ${types(merged).indexOf('set') < types(merged).indexOf('ready')}`, 'true true');
  const p1 = run(back(), { state: 'MERGED' }, { v: { reviews: [review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))] } });
  t('DS-2019 AC2 its usual review applies: one with a P1 at its head does not leave draft', acts(p1).includes('ready'), false);
  const freed = { ...WEB, released: HELD_AT, seen: { for: HELD_AT, state: 'MERGED', unread: null } };
  const later = run(back(freed, { undraft: { call: 'wait', why: 'checks still running (tests)', pr: 701 } }), { state: 'MERGED' });
  t('DS-2019 AC2 released while its checks ran, a later pass undrafts it and does not hold it on the same redraft', `${acts(later).includes('ready')} ${types(later).includes('first-pr')}`, 'true false');
  const again = run(back(freed, { undraft: { call: 'wait', why: 'x', pr: 701 } }), { state: 'MERGED' }, { redrafts: [{ at: REDRAFT, by: 'sam' }, { at: '2026-11-19T08:00:00Z', by: 'sam' }] });
  t('DS-2019 AC7 put back to draft again after the release, it is the person\'s hold once more', j([acts(again), recOf(again).call]), '[[],"held"]');
  t('DS-2019 and one put back after desk undrafted it is held before its event is read', personHold(back(freed, { undraft: { call: 'ready', pr: 701 } }), 701)?.action, 'undraft #701 to release it; the merge driver then merges it once it is green');
  const newer = run(back(), { state: 'MERGED' }, { redrafts: [{ at: '2026-11-19T08:00:00Z', by: 'sam' }] });
  t('DS-2019 AC7 a redraft newer than the recorded hold is not released by it', j([acts(newer), types(newer).includes('first-pr')]), '[[],false]');
  t('DS-2019 AC7 and that hold is recorded past, for desk-q and needs-you, which read no events', j([sets(newer).includes(`draft_hold.past=${HELD_AT}`), sets(open).some((f) => f.startsWith('draft_hold.past'))]), '[true,false]');
  t('DS-2019 AC7 a released one put back again is past too, and stays held on the next pass while its checks run', j([sets(again).includes(`draft_hold.past=${HELD_AT}`), !!personHold(back({ ...freed, past: HELD_AT }), 701)]), '[true,true]');
  const dry = run(back(), { state: 'MERGED' }, { dry: true });
  t('DS-2019 a dry run releases and writes nothing', j([sets(dry), acts(dry)]), '[[],[]]');

  const ask = run(back(), { state: 'MERGED' }, { release: false });
  t('DS-2019 AC3 with §3 standing-undraft not yes it stays draft, and the line says the hold is over', `${j(acts(ask))} ${waits(ask)[0]}`,
    '[] A: HELD — PR #701 stays draft, and its hold is over: acme/web#9 merged. Undraft #701 to release it (gh pr ready 701 --repo o/r)');
  const closed = run(back(), { state: 'CLOSED' });
  t('DS-2013 only a hold whose PR has merged is recorded as kept by that row', j([ask, open, closed].map((x) => recOf(x).held_by ?? null)), '["undraft",null,null]');
  t('DS-2019 AC4 closed without merging, it comes back to the person saying so', `${j(acts(closed))} ${/its hold is over: acme\/web#9 closed without merging/.test(waits(closed)[0])} ${seenOf(closed)?.state}`, '[] true CLOSED');
  const unread = run(back(), { error: 'gh pr view 9\nHTTP 502: Bad Gateway' });
  t('DS-2019 AC5 not readable, it stays held and the line says why', j([acts(unread), waits(unread), lines(unread).at(-1)]), j([[], [], 'A: HELD — PR #701 stays draft until acme/web#9 merges, which could not be read (HTTP 502: Bad Gateway)']));
  t('DS-2019 AC5 and the reason is kept for desk-q', j(seenOf(unread)), j({ for: HELD_AT, state: null, unread: 'HTTP 502: Bad Gateway' }));

  const note = [{ author: { login: 'sam' }, body: 'Held for web.', createdAt: '2026-11-18T09:05:00Z' }];
  t('DS-2019 a comment saying why does not send a held one to a fix worker', j(acts(run(back(), { state: 'OPEN' }, { comments: note }))), '[]');
  t('DS-2019 control: with no hold recorded, that comment is a fix try\'s reason', j(acts(run(back(null), null, { comments: note }))), '["apply-fix"]');

  const BODY = { body: 'Intro.\n\n**Do not merge before the web change, acme/web 9, merges.** Until then it breaks.' };
  const plain = run(back(null), null, { v: BODY });
  t('DS-2019 AC6 a held draft whose body names a PR to merge first keeps it on its record', j([recOf(plain).call, recOf(plain).first, waits(plain).length]), '["held","acme/web#9",1]');
  t('DS-2019 AC7 its body alone releases nothing, though that PR has merged', j([acts(plain), types(plain).includes('first-pr')]), '[[],false]');
  t('DS-2019 AC7 one whose body names none stays the person\'s', `${recOf(run(back(null), null, { v: { mergeable: 'MERGEABLE' } })).first} ${j(acts(run(back(null), null)))}`, 'undefined []');

  const said = (body, repos = ['o/r', 'acme/web', 'other/api', 'more/api']) => { const f = mergeFirstIn(body, { here: 'o/r', own: 701, repos }); return f ? `${f.repo}#${f.n}` : null; };
  t('DS-2019 AC6 the ways a body names that PR', j(['Do not merge before acme/web#9.', 'Don\'t merge until https://github.com/acme/web/pull/9 lands', 'This must not be merged before web PR #9', 'Do not merge this before #12 merges', 'Never merge before PR 12', 'Merge only after acme/web#9', '- must not merge before the\nweb PR 9 merges'].map((b) => said(b))),
    j(['acme/web#9', 'acme/web#9', 'acme/web#9', 'o/r#12', 'o/r#12', 'acme/web#9', 'acme/web#9']));
  t('DS-2019 AC6 and what is none: no PR, its own, a repo desk does not have, a name two repos share, another sentence, a comment', j(['Do not merge before 2027', 'Do not merge before #701', 'Do not merge before nope/web#9 (see #12)', 'Do not merge before api#9', 'Do not merge yet. It came before #12.', '<!-- do not merge before #12 -->', ''].map((b) => said(b))), j(Array(7).fill(null)));
}

// AC4: the call would act but the events could not be read: it stays draft, with the next-pass line.
{
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]), events: { unread: 'HTTP 502' } });
  t('AC4 unread events leave the draft as it is', j(acts(actions)), '[]');
  t('AC4 and nothing is recorded', j(sets(actions)), '[]');
  t('AC4 the next-pass line', lines(actions)[0], 'undraft: PR #701 (A) stays draft for now: its events, which say whether a person put it back to draft, could not be read (HTTP 502); the next pass tries again');
}

// AC5: the last undraft was refused: the next snapshot's decision records it failed and says so.
{
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]), ready: { ok: false, out: 'GraphQL: not allowed' } });
  t('AC5 a refused undraft records the PR failed', JSON.parse(sets(actions).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call, 'failed');
  t('AC5 and the "could not leave draft" line', lines(actions).at(-1), 'undraft: PR #701 (A) could not leave draft (GraphQL: not allowed); the next pass tries again');
  t('AC5 and it goes on the pass record', lines(actions, 'undraft-error')[0], 'A: gh pr ready 701 failed: GraphQL: not allowed');
  t('AC5 with no comment posted', acts(actions).includes('comment'), false);
}

// The live read before gh pr ready contradicts it: skipped, said, and no error recorded.
{
  const why = 'skipped after its live read: its head moved to 222222222222';
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]), ready: { ok: false, skipped: true, out: why } });
  t('DS-1267 AC3 a skipped undraft waits, with no comment and nothing on the pass record', j([JSON.parse(sets(actions).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}').call, lines(actions).at(-1), lines(actions, 'undraft-error').length, acts(actions).includes('comment')]), j(['wait', `undraft: PR #701 (A) stays draft for now: marking it ready was ${why}; the next pass tries again`, 0, false]));
}

// The rerun a draft's red checks get when their failed logs name no file it changes: while that rerun
// runs, the pass's wait on its pending checks keeps saying whose rerun it is, so the ticket still reads as
// waiting on checks; at another head, or after another call, the wait is as before.
{
  const outside = { call: 'rerun', why: 'its "tests" check\'s failed log names no file this PR changes, so its run is re-run once at this head, every job, before any fix worker', action: null, sha: HEAD, carried_from: null, pr: 701 };
  const pending = { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: [{ name: 'tests', status: 'IN_PROGRESS', conclusion: null }] }) };
  const recOf = (undraft) => JSON.parse(sets(drive(decideUndraft, undraftSnap([{ t: ticket('A', { undraft }), s: status() }]), pending).actions).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  const during = recOf(outside);
  t('#1640 AC4 while that rerun runs, the wait on its checks still names the rerun', `${during.call} | ${during.why}`, 'wait | checks still running (tests) in the rerun of checks whose failed logs name no file this PR changes');
  const next = drive(decideUndraft, undraftSnap([{ t: ticket('A', { undraft: { ...during, at: AT } }), s: status() }]), pending).actions;
  t('#1640 AC4 and the next pass, its checks still running, keeps that wait and writes nothing new', `${sets(next).some((f) => f.startsWith('undraft='))} | ${lines(next).at(-1)}`, 'false | undraft: PR #701 (A) stays draft for now: checks still running (tests)');
  t('#1640 AC4 one recorded at another head waits as before', recOf({ ...outside, sha: 'b'.repeat(40) }).why, 'checks still running (tests)');
  t('#1640 AC4 so does one after another rerun', recOf({ ...outside, why: 'its "tests" check was cancelled, so its run is re-run' }).why, 'checks still running (tests)');
}

// A draft that cannot be read, and a record that already says the call, write nothing.
{
  const { actions } = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]));
  t('DS-1942 an unread draft is left to the unread PRs step to say, with nothing done to it', j(types(actions)), j(['pr-view']));
  const rec = { call: 'ready', why: null, action: null, sha: HEAD, carried_from: null, pr: 701 };
  t('a record that already says it is not written again', undraftWrite(ticket('A', { undraft: { ...rec, at: 'x' } }), rec, { dry: false, at: AT }), null);
  t('nor on a dry run', undraftWrite(ticket('A'), rec, { dry: true, at: AT }), null);
}

// DS-2013: the record keeps the standing class whose row alone holds the draft, for the ask to restore it.
{
  const cfg = { ...undraftSnap([]).cfg, perm: 'no' };
  const run = (undraft, c = cfg) => sets(drive(decideUndraft, undraftSnap([{ t: ticket('A', undraft ? { undraft } : {}), s: status() }], { cfg: c }), { 'pr-view': view([review(marker(ALL_ZERO))]) }).actions).find((f) => f.startsWith('undraft='));
  const rec = JSON.parse(run()?.slice(8) ?? '{}');
  t('DS-2013 a draft only the undraft row holds has it on its record', `${rec.call} ${rec.held_by}`, 'person undraft');
  const { held_by: _h, ...older } = rec;
  t('DS-2013 a record from before it was kept gains it on the next pass, its start kept', j([JSON.parse(run({ ...older, at: '2026-11-01T00:00:00.000Z' })?.slice(8) ?? '{}')].map((r) => [r.held_by, r.at])), j([['undraft', '2026-11-01T00:00:00.000Z']]));
  t('DS-2013 and one that has it is not written again', run(rec), undefined);
}

// DS-856: a draft with no mergeability answer past the limit has its branch updated once, where §3
// pr-update-branch is yes, and the try is recorded; refused, it is the person's at once, naming why.
{
  const since = new Date(Date.parse(AT) - 45 * 60000).toISOString();
  const t0 = ticket('A', { undraft: { call: 'wait', why: 'GitHub has not yet worked out whether it conflicts with its base (UNKNOWN)', action: null, sha: HEAD, carried_from: null, pr: 701, unknown_since: since } });
  const snap = (updateBranch) => undraftSnap([{ t: t0, s: status() }], { cfg: { ...undraftSnap([]).cfg, updateBranch } });
  const unknown = { 'pr-view': view([review(marker(ALL_ZERO))], { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }) };
  const rec = (as) => JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}');
  const ok = drive(decideUndraft, snap('yes'), unknown).actions;
  const upd = ok.find((a) => a.type === 'update-branch');
  t('DS-856 AC1 past the limit the pass updates the branch of that PR once', `${upd?.pr} ${upd?.branch}`, '701 task/A');
  t('DS-856 AC1 and logs which PR and why', lines(ok).at(-1), `undraft: PR #701 (A) stays draft for now: GitHub has not worked out whether it conflicts with its base (UNKNOWN) at ${HEAD.slice(0, 12)} for 45 minutes: its merge ref looks wedged, and GitHub starts no run for that head, so its branch is updated from its base once (gh pr update-branch) for a fresh merge ref: requested`);
  t('DS-856 AC1 the try is recorded with the spell\'s start, so it is not made again', `${rec(ok).call} ${rec(ok).unknown_since} ${j(rec(ok).unknown_repair)}`, `wait ${since} ${j({ at: AT, head: HEAD, ok: true })}`);
  const no = drive(decideUndraft, snap('ask'), unknown).actions;
  t('DS-856 AC5 with §3 pr-update-branch not yes, nothing is updated', acts(no).includes('update-branch'), false);
  t('DS-856 AC5 and it waits on the person, saying no repair was permitted', /no repair was permitted, as config §3 pr-update-branch is "ask"/.test(waits(no)[0] ?? ''), true);
  const refused = drive(decideUndraft, snap('yes'), { ...unknown, 'update-branch': { ok: false, out: 'HTTP 422\nno new commits on the base branch' } }).actions;
  t('DS-856 a refused update is the person\'s at once, naming the refusal', `${rec(refused).call} ${/was refused: no new commits on the base branch$/.test(rec(refused).why)} ${rec(refused).unknown_repair?.ok} ${rec(refused).act}`, 'person true false push');
  const slot = drive(decideUndraft, snap('yes'), { ...unknown, 'update-branch': { wait: 'waits on the preview build for o/r: held' } }).actions;
  t('DS-856 one waiting on the preview build records no try, so the next pass makes it', `${rec(slot).call} ${rec(slot).unknown_repair}`, 'wait undefined');
  const dry = drive(decideUndraft, { ...snap('yes'), dry: true }, unknown).actions;
  t('DS-856 a dry run only says it would update the branch', `${acts(dry).length} ${/^undraft \(dry run\): would update PR #701 \(A\)'s branch/.test(lines(dry).at(-1))}`, '0 true');
  // DS-901: the first pass to read UNKNOWN on a draft keeps that time on its undraft record, which the
  // deadline sweep (pass/deadlines.mjs) takes as when the draft's wait on mergeability started.
  const first = drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), unknown).actions;
  t('DS-901 the first pass to read UNKNOWN records it as first seen then, and waits', `${rec(first).call} ${rec(first).unknown_since}`, `wait ${AT}`);
}

// The migration renames: a draft a person holds keeps its place; one renamed goes to its worker.
{
  const renamed = [{ from: 'm/0002_x.sql', to: 'm/0003_x.sql' }];
  const drafts = [{ t: ticket('A'), s: status() }];
  const undrafted = [{ t: ticket('B'), s: status({ isDraft: false }) }];
  const { actions } = drive(decideRenames, { drafts, undrafted, base: 'main' }, { 'child-renames': renamed });
  const taken = actions.filter((a) => a.type === 'take').map((a) => `${a.list}:${a.key}`);
  t('renames: a renamed child of each list goes to its worker and leaves the list', j(taken), '["drafts:A","undrafted:B"]');
  const held = drive(decideRenames, { drafts, undrafted: [], base: 'main' }, { 'child-renames': renamed, events: { unread: 'x' } }).actions;
  t('renames: a draft whose events are unread stays in the list', types(held).includes('take'), false);
}

// The person's own undraft releases their hold.
{
  const undrafted = [{ t: ticket('A', { undraft: { call: 'held', pr: 701 } }), s: status({ isDraft: false }) }, { t: ticket('B'), s: status({ isDraft: false }) }];
  const { actions } = drive(decideRelease, { undrafted, dry: false, at: AT });
  t('release: only the held one is released', j(lines(actions)), j(['released: PR #701 (A) was undrafted by a person; the merge driver merges it once it is green']));
  t('release: recorded ready', JSON.parse(sets(actions)[0].slice(8)).why, 'a person undrafted it');
}

// The shared helpers the fix tries use too.
t('conflictFilesIn reads merge-tree past its tree line', j(conflictFilesIn('tree\na.js\nb.js\n')), '["a.js","b.js"]');
t('conflictFilesIn: none named, or unread, is null', j([conflictFilesIn('tree\n'), conflictFilesIn(null)]), '[null,null]');
t('fixTryQuote keeps a protected try\'s files', j(fixTryQuote({ kind: 'protected', paths: ['x'] })), '{"paths":["x"]}');
t('issue-1758 AC3 fixTryQuote keeps which findings a review try was for, and each one\'s try',
  j(fixTryQuote({ kind: 'review', findings: [{ sev: 'P1', text: 'src/a.ts:3 x', claim: 'y' }], item_tries: [{ item: 'P1: src/a.ts:3 x', try: 2 }], person: true, what: 'w' })),
  '{"findings":[{"sev":"P1","text":"src/a.ts:3 x","claim":"y"}],"item_tries":[{"item":"P1: src/a.ts:3 x","try":2}],"person":true}');

// AC7: each decision, run with a snapshot, starts no process, calls no git, gh or Jira, and writes nothing.
{
  const run = () => [
    drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))]) }),
    drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status() }]), { 'pr-view': view([review(marker(ALL_ZERO))]) }),
    drive(decideReopen, { reopens: [{ t: ticket('A'), s: status(), owed: false }], reopenedAt: null, dry: false, repo: 'o/r' }),
    drive(decideRenames, { drafts: [{ t: ticket('A'), s: status() }], undrafted: [], base: 'main' }, { 'child-renames': [{ from: 'a', to: 'b' }] }),
    drive(decideRelease, { undrafted: [{ t: ticket('A', { undraft: { call: 'held' } }), s: status() }], dry: false, at: AT }),
  ].map((r) => r.actions.length);
  const r = withNoIo(run);
  t('AC7 the decisions ran to the end under the trap', r.threw, null);
  t('AC7 and each returned its actions', r.out?.every((n) => n > 0), true);
  t('AC7 with no process started and nothing written', j(r.calls), '[]');
}

// DS-550 AC2: a preview-database PR never takes an evidence run, since the workflow posts its shots
// unchecked; its cells go to a capture worker, whose shots preview-db.mjs check reads.
{
  const BODY = '| after |\n|---|\n| _drag after-plans.png_ |\n\n```evidence\n/plans\n```\n';
  const asked = [];
  const snapWith = (hold) => undraftSnap([{ t: ticket('A'), s: status() }], {
    cfg: { ...undraftSnap([]).cfg, evidence: { workflow: 'pr-evidence.yml' } },
    reads: { ...undraftSnap([]).reads, missingShots: () => ['after-plans.png'], evidenceHold: (n) => { asked.push(n); return hold; } },
  });
  const run = (hold) => drive(decideUndraft, snapWith(hold), { 'pr-view': view([review(marker(ALL_ZERO))], { body: BODY }) }).actions;
  t('DS-550 AC5 a PR with no preview database starts its evidence run (negative control)', acts(run(null)).includes('evidence'), true);
  t('DS-550 AC2 the hold is asked for that PR', j(asked[0]), j(701));
  const held = run('held');
  t('DS-550 AC2 a held PR starts no evidence run', acts(held).includes('evidence'), false);
  t('DS-550 AC2 its cells go to a capture worker instead', held.some((a) => a.type === 'apply-fix' && /capture/.test(j(a))), true);
  // Files that are taken but did not pass the check as they are go to a capture worker, never the upload.
  const upAsked = [];
  const upSnap = (hold) => undraftSnap([{ t: ticket('A'), s: status() }], {
    cfg: { ...undraftSnap([]).cfg, upload: 'yes' },
    reads: { ...undraftSnap([]).reads, missingShots: () => [], uploadHold: (n, tk, shots) => { upAsked.push([n, shots]); return hold; } },
  });
  const upRun = (hold) => drive(decideUndraft, upSnap(hold), { 'pr-view': view([review(marker(ALL_ZERO))], { body: BODY }) }).actions;
  const free = upRun(null);
  t('DS-550 AC2 checked files are uploaded (negative control)', [free.some((a) => a.type === 'upload'), free.some((a) => a.type === 'apply-fix' && /capture/.test(j(a)))].join(), 'true,false');
  t('DS-550 AC2 the upload hold is asked for the files the cells name', j(upAsked[0]), j([701, ['after-plans.png']]));
  const unchecked = upRun('after-plans.png did not pass');
  t('DS-550 AC2 unchecked files are not uploaded but go to a capture worker', [unchecked.some((a) => a.type === 'upload'), unchecked.some((a) => a.type === 'apply-fix' && /capture/.test(j(a)))].join(), 'false,true');
}

// A draft the outage step re-ran as its hold cleared waits for that run, as a ready PR does: no fix try.
{
  const redRollup = [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/9/job/90' }];
  const run = (fields) => acts(drive(decideUndraft, undraftSnap([{ t: ticket('A'), s: status({ checks: normaliseRollup(redRollup) }) }], fields), { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: redRollup }) }).actions);
  t('a draft red on a check goes to a fix worker', run({}).includes('apply-fix'), true);
  t('one the outage step re-ran as its hold cleared waits for that run', run({ outageRerun: [701] }).includes('apply-fix'), false);
}

// DS-2096: a draft held only by an outage on a check GitHub's rules do not require is put to the person
// with the two ways on; one the rules require, or where they cannot be read, is held as before.
{
  const red = (name, run) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/${run}0` });
  const green = { __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/actions/runs/8/job/80' };
  const text = 'Preview deploys are blocked';
  const outage = new Map([['Deploy preview', { line: text, text, prs: [701, 702], runnable: true }]]);
  const run = (rules, { rollup = [green, red('Deploy preview', 9)], tk = {}, cfg = {}, reads = {}, fields = {} } = {}) => {
    const asked = [];
    const snap = undraftSnap([{ t: ticket('A', tk), s: status({ checks: normaliseRollup(rollup) }) }], { outage, ...fields });
    Object.assign(snap.cfg, cfg);
    Object.assign(snap.reads, reads);
    snap.reads.requiredByGitHub = (base) => { asked.push(base); return rules; };
    const as = drive(decideUndraft, snap, { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: rollup }) }).actions;
    return { as, asked, rec: JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}'), fix: as.find((a) => a.type === 'apply-fix')?.fix };
  };
  const free = run({ names: ['tests'] });
  t('DS-2096 AC1 the pass names the check, says it is not required, and says a reviewer skips drafts so nothing will move',
    waits(free.as).map((l) => /^A: OUTAGE — PR #701 stays draft: its check "Deploy preview" \("Preview deploys are blocked"\) is red in a platform outage, and GitHub's rules for main do not require it\. A reviewer that skips drafts will not review it, so nothing will move until it passes or you choose\. /.test(l)).join(), 'true');
  t('DS-2096 AC2 with the two ways on: advisory, or out of draft anyway',
    waits(free.as)[0]?.split('or you choose. ')[1], 'List "Deploy preview" under §4 Advisory checks (/desk-setup) to let #701 through without it, or take #701 out of draft anyway (gh pr ready 701 --repo o/r): its review can then start, but it merges only once it passes');
  t('DS-2096 it is not undrafted, and no fix try goes out', j(acts(free.as)), '[]');
  t('DS-2096 AC3 its record says the same, for needs-you', j([free.rec.call, free.rec.not_required, waits(free.as)[0]?.includes(free.rec.why)]), j(['checks', ['Deploy preview'], true]));
  t('DS-2096 the rules are read for the PR\'s own base', j(free.asked), '["main"]');
  // The outside reviewer's gate, red on a draft it skips, is not what holds it.
  const STATE = { stateChecks: [{ name: 'Review gate', kind: 'external' }] };
  const beside = { rollup: [green, red('Deploy preview', 9), red('Review gate', 7)], cfg: STATE, tk: { stuck: { pr: 701, why: 'its Review gate waits on its reviewer' } } };
  const gated = run({ names: ['tests', 'Review gate'] }, beside);
  t('DS-2096 AC3 beside a red review gate, the check holds it and a stuck record on the reviewer goes', j([gated.rec.not_required, waits(gated.as).length, sets(gated.as).includes('stuck=null')]), j([['Deploy preview'], 1, true]));
  t('DS-2096 a check §4 Required checks names is to leave that row too', run({ names: ['tests'] }, { cfg: { required: ['tests', 'Deploy preview'] } }).rec.action?.includes('(/desk-setup), taking "Deploy preview" out of §4 Required checks, to let #701 through'), true);

  t('DS-2096 and §4 Merge extra checks, which advisory does not free either', run({ names: ['tests'] }, { cfg: { required: ['tests', 'Deploy preview'] }, fields: { mergeExtra: ['Deploy preview'] } }).rec.action?.includes('taking "Deploy preview" out of §4 Required checks and "Deploy preview" out of §4 Merge extra checks, to let #701 through'), true);

  // Cancelled, timed out or ended by its runner in the outage, where desk may not re-run it or has: the same
  // line and record.
  const cutBy = (conclusion) => ({ rollup: [green, { ...red('Deploy preview', 9), conclusion }], cfg: { rerun: 'no' } });
  const lost = { fault: (f) => (f.name === 'Deploy preview' ? 'the runner lost communication with GitHub mid-job' : null) };
  const rerunRan = { ...lost, driver: () => ({ reruns: () => 1, rerunsOk: () => 1, cancels: () => 0, cooledDown: true }) };
  for (const [conclusion, cut] of [['CANCELLED', cutBy('CANCELLED')], ['TIMED_OUT', cutBy('TIMED_OUT')],
    ['ended by its runner', { cfg: { rerun: 'no' }, reads: lost }], ['ended by its runner again after its re-run', { reads: rerunRan }]]) {
    const r = run({ names: ['tests'] }, cut);
    t(`DS-2096 AC1 AC2 AC3 one ${conclusion} by the outage is put to the person the same way`, j([waits(r.as), r.rec.not_required, acts(r.as)]), j([waits(free.as), ['Deploy preview'], []]));
    const kept = [run({ names: ['tests', 'Deploy preview'] }, cut), run({ unread: 'HTTP 502' }, cut)];
    const before = run({ names: ['tests'] }, { ...cut, fields: { outage: null } });
    t(`DS-2096 AC5 AC6 one ${conclusion} on a required check, or with the rules unread, is reported as before`, j(kept.map((x) => [waits(x.as), x.rec, x.fix ?? null])), j(kept.map(() => [waits(before.as), before.rec, null])));
    t(`DS-2096 AC6 one ${conclusion}: unread rules are said, and with no outage they are not read`, j([kept[1].as.length > before.as.length, lines(kept[1].as).some((l) => /could not be read \(HTTP 502\)/.test(l)), before.asked]), '[true,true,[]]');
  }

  // The routes that answer before a fix try is read: a check a person clears by its §4 row, one an earlier
  // fix try did not clear that no row names, and each answer §4 Check builds leaves to the person.
  const CMD = './build.sh';
  const builds = [{ name: 'Deploy preview', command: CMD }];
  const built = (rec, more = {}) => ({ cfg: { builds }, reads: { built: () => ({ command: CMD, ...rec }), ...more } });
  const moves = (behind) => ({ baseMoves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false, behind }) });
  const at = HEAD.slice(0, 9);
  const spentTries = [1, 2].map((n) => ({ try: n, of: 2, pr: 701, head: String(n).repeat(40), kind: 'sync' }));
  const twoWays = waits(free.as)[0];
  const routes = [
    ['one §4 Checks workers can\'t fix names', { fields: { clearsRows: { operator: [{ name: 'Deploy preview', command: 'run the deploy' }] } } }, '', '"Deploy preview": run the deploy'],
    ['one §4 Pre-merge steps names', { fields: { clearsRows: { premerge: [{ name: 'Deploy preview', command: 'approve the deploy' }], steps: () => [] } } }, '', '"Deploy preview": approve the deploy'],
    ['one no row names that an earlier fix try did not clear', { tk: { fix_tries: [{ try: 1, of: 2, pr: 701, head: 'b'.repeat(40), kind: 'checks', checks: ['Deploy preview'] }] } }, '', null],
    ['one §4 Check builds names, with no re-run granted', { cfg: { builds, rerun: 'no' } }, `"Deploy preview" red at ${at} was not built, though §4 Check builds clears it: config §3 ci-rerun is "no", so the pass neither runs \`${CMD}\` nor re-runs the check`, `run \`${CMD}\` at the head of #701, then re-run "Deploy preview"`],
    ['one whose check build failed', built({ code: 3, tail: 'no Docker' }), `its check build \`${CMD}\` exited 3 at ${at}: no Docker`, 'fix the build, run it at the head of #701, then re-run "Deploy preview"'],
    ['one whose re-run after its build was refused', built({ code: 0, reran: { ok: false, out: 'HTTP 403' } }), `its check build \`${CMD}\` ran at ${at}, but the re-run of "Deploy preview" was refused: HTTP 403`, 're-run "Deploy preview" on #701'],
    ['one still red after its build', built({ code: 0, reran: { ok: true, out: '' } }), `"Deploy preview" is still red at ${at} after its check build \`${CMD}\` ran and the check was re-run`, 'fix "Deploy preview" on #701'],
    ['one whose build failed behind its base, its sync tries spent', { ...built({ code: 3, tail: 'no Docker' }, moves(() => 'main')), tk: { fix_tries: spentTries } }, 'still behind main with its check build failing', 'merge main into #701\'s branch'],
  ];
  for (const [name, o, beside, clear] of routes) {
    const r = run({ names: ['tests'] }, o), line = waits(r.as)[0] ?? '';
    const [head, own = null] = line.split('. To clear it instead: ');
    t(`DS-2096 AC1 AC2 ${name} is put to the person with the outage line and both ways on`, j([waits(r.as).length, head.replace(/\. Beside that, .*(?=\. List )/, ''), acts(r.as)]), j([1, twoWays, []]));
    t(`DS-2096 ${name} keeps what clears it`, `${beside ? line.includes(`. Beside that, ${beside}`) : !line.includes('Beside that')} ${clear == null ? own === null : own?.startsWith(clear)}`, 'true true');
    t(`DS-2096 AC3 ${name}: its record says GitHub does not require it, for needs-you`, j([r.rec.not_required, r.rec.call === 'sync', line.includes(r.rec.why)]), j([['Deploy preview'], false, true]));
    const [req, unread, before] = [run({ names: ['tests', 'Deploy preview'] }, o), run({ unread: 'HTTP 502' }, o), run({ names: ['tests'] }, { ...o, fields: { ...o.fields, outage: null } })];
    const said = (x) => [waits(x.as), x.rec, x.fix ?? null];
    t(`DS-2096 AC5 AC6 ${name}, required or with the rules unread, is reported as with no outage`, j([req, unread].map(said)), j([before, before].map(said)));
    t(`DS-2096 AC6 ${name}: unread rules are said`, j([lines(req.as).length, lines(unread.as).filter((l) => /could not be read \(HTTP 502\)/.test(l)).length]), '[0,1]');
    // Only an outage that holds it: red on more than that, it goes its own way and the rules are not read.
    const other = run({ names: ['tests'] }, { ...o, rollup: [green, red('Deploy preview', 9), red('lint', 6)] });
    t(`DS-2096 ${name}, beside a red check of the PR's own, is not held by the outage alone`, j([other.rec.not_required ?? null, other.asked]), '[null,[]]');
  }
  // Each way it is red, beside each state the rest of the head can be in while the check alone holds the draft:
  // the line, both ways on and the record do not change with either.
  const skippedRest = { ...green, conclusion: 'SKIPPED' };
  const pendingGate = { __typename: 'StatusContext', context: 'Review gate', state: 'PENDING', targetUrl: 'https://reviewer.example/1' };
  const neutralGate = { ...red('Review gate', 7), conclusion: 'NEUTRAL' };
  const reds = [['red', {}], ['cancelled, its re-runs spent', { conclusion: 'CANCELLED', reads: { driver: () => ({ reruns: () => 2, rerunsOk: () => 2, cancels: () => 0, cooledDown: true }) } }],
    ['cancelled, with no re-run granted', { conclusion: 'CANCELLED', cfg: { rerun: 'no' } }], ['timed out, with no re-run granted', { conclusion: 'TIMED_OUT', cfg: { rerun: 'no' } }],
    ['ended by its runner, with no re-run granted', { cfg: { rerun: 'no' }, reads: lost }], ['ended by its runner again after its re-run', { reads: rerunRan }], ...routes];
  const rests = [['the rest skipped on the draft', [skippedRest]], ['the rest skipped beside a red review gate', [skippedRest, red('Review gate', 7)]],
    ['a review gate pending with no run', [green, pendingGate]], ['the rest skipped beside a pending review gate', [skippedRest, pendingGate]],
    ['a required review gate that never reported', [green], { required: ['tests', 'Review gate'] }],
    ['a required review gate that never reported beside one pending', [green, pendingGate], { required: ['tests', 'Approval'], stateChecks: [...STATE.stateChecks, { name: 'Approval', kind: 'approval' }] }],
    ['a required review gate that completed neutral', [green, neutralGate], { required: ['tests', 'Review gate'] }],
    ['a review gate that completed neutral, not required', [green, neutralGate]],
    ['the rest skipped beside a neutral review gate', [skippedRest, neutralGate]],
    ['the rest skipped beside a required neutral review gate', [skippedRest, neutralGate], { required: ['tests', 'Review gate'] }],
    ['a neutral review gate beside a red one and one that never reported', [green, neutralGate, red('Approval', 7)], { required: ['tests', 'Review gate', 'Approval', 'Owners'], stateChecks: ['Review gate', 'Approval', 'Owners'].map((name) => ({ name, kind: 'approval' })) }],
    ['only an advisory check skipped',[{ ...skippedRest, name: 'lint' }], { required: [], advisory: ['lint'] }]];
  const alikeIn = (row) => (o, rest, rules, more = {}) => {
    const { conclusion = 'FAILURE', ...opts } = o;
    return run(rules, { ...opts, rollup: [...rest, { ...red('Deploy preview', 9), conclusion }], cfg: { ...opts.cfg, ...STATE, ...row, ...more } });
  };
  const alike = alikeIn({});
  for (const [rest, others, row = {}] of rests) {
    const alike = alikeIn(row);
    const got = reds.map(([name, o]) => {
      const r = alike(o, others, { names: ['tests'] }), line = waits(r.as)[0] ?? '';
      const ok = waits(r.as).length === 1 && line.split('. To clear it instead: ')[0].replace(/\. Beside that, .*(?=\. List )/, '') === twoWays
        && j(r.rec.not_required) === '["Deploy preview"]' && line.includes(r.rec.why) && r.rec.call !== 'wait' && !acts(r.as).length;
      return ok ? null : `${name}: ${line || r.rec.why}`;
    });
    t(`DS-2096 AC1 AC2 AC3 with ${rest}, each way the check is red is put to the person the same way`, j(got.filter(Boolean)), '[]');
    t(`DS-2096 AC6 with ${rest}, unread rules are said each way`, reds.filter(([, o]) => !lines(alike(o, others, { unread: 'HTTP 502' }).as).some((l) => /could not be read \(HTTP 502\)/.test(l))).map(([name]) => name).join(), '');
    t(`DS-2096 AC5 with ${rest}, a required check is not put to the person as optional`, reds.filter(([, o]) => alike(o, others, { names: ['Deploy preview'] }).rec.not_required).map(([name]) => name).join(), '');
    t(`DS-2096 AC2 with ${rest}, listing the check as advisory does let the draft through`, alike({}, others, { names: ['tests'] }, { advisory: [...(row.advisory ?? []), 'Deploy preview'] }).as.some((a) => a.type === 'ready'), true);
  }
  const listed = alike({}, [{ ...skippedRest, name: 'lint' }], { names: ['tests'] }, { required: ['Deploy preview'], advisory: ['Deploy preview'] });
  t('DS-2096 AC2 listed as advisory while §4 Required checks still names it, it stays draft and the line says to take it out of that row',
    j([listed.as.some((a) => a.type === 'ready'), waits(listed.as)[0]?.includes('taking "Deploy preview" out of §4 Required checks')]), '[false,true]');
  t('DS-2096 AC2 with no other check on the head, advisory is offered for once another check passes',
    alike({}, [], { names: [] }, { required: [] }).rec.action?.startsWith('list "Deploy preview" under §4 Advisory checks (/desk-setup) to let #701 through without it once another check passes on it, as none has there yet, or take #701 out of draft anyway'), true);

  t('DS-2096 a stuck record an earlier pass left on such a check goes', sets(run({ names: ['tests'] }, { ...routes[0][1], tk: { stuck: { pr: 701, why: 'x' } } }).as).includes('stuck=null'), true);
  const sync = run({ names: ['tests'] }, built({ code: 3, tail: 'no Docker' }, moves(() => 'main')));
  t('DS-2096 a build that failed behind its base still goes to a sync try first', j([sync.fix?.fix?.kind, sync.rec.not_required ?? null, sync.asked]), '["sync",null,[]]');
  // The build's own handler says it could not start; the outage line follows, and the record keeps both.
  const starts = (rules, rec) => {
    const snap = undraftSnap([{ t: ticket('A'), s: status({ checks: normaliseRollup([green, red('Deploy preview', 9)]) }) }], { outage });
    snap.cfg.builds = builds;
    snap.reads.requiredByGitHub = () => rules;
    const as = drive(decideUndraft, snap, { 'pr-view': view([review(marker(ALL_ZERO))], { statusCheckRollup: [green, red('Deploy preview', 9)] }), build: (a) => ({ ...a.rec, ...rec }) }).actions;
    return [waits(as).length, JSON.parse(sets(as).find((f) => f.startsWith('undraft='))?.slice(8) ?? '{}')];
  };
  const [said, stopped] = starts({ names: ['tests'] }, { call: 'person', act: 'checks', why: 'its check build could not start: no checkout', action: 'run it' });
  t('DS-2096 AC1 AC2 AC3 one whose check build could not start gets the outage line too', j([said, stopped.not_required, stopped.why.endsWith('or you choose. Beside that, its check build could not start: no checkout'), stopped.action.endsWith('. To clear it instead: run it')]), j([1, ['Deploy preview'], true, true]));
  const [quiet, going] = starts({ names: ['tests'] }, {});
  t('DS-2096 one whose build started waits for it, with no outage line', j([quiet, going.call, going.not_required ?? null]), '[0,"build",null]');

  const none = (r) => j([r.fix?.call, r.fix?.label, r.rec.not_required ?? null, waits(r.as)]);
  const AS_TODAY = j(['held', 'OUTAGE', null, []]);
  const req = run({ names: ['tests', 'Deploy preview'] });
  t('DS-2096 AC5 an outage on a required check is held and reported as before', none(req), AS_TODAY);
  t('DS-2096 AC5 with not a word more', j(lines(req.as)), '[]');
  t('DS-2096 AC5 beside a red review gate it goes where it went before', run({ names: ['tests', 'Deploy preview'] }, beside).fix?.call, 'stuck');
  const unread = run({ unread: 'HTTP 502' });
  t('DS-2096 AC6 where the rules cannot be read it is held as before', none(unread), AS_TODAY);
  t('DS-2096 AC6 and the output says so', j(lines(unread.as)), j(["outage: GitHub's rules for main could not be read (HTTP 502), so whether they require what holds PR #701 (A) is not known, and it is held as if they do"]));
  const other = run({ names: [] }, { rollup: [green, red('Deploy preview', 9), red('lint', 6)] });
  t('DS-2096 one red on a check of its own too is not held only by the outage, so the rules are not read', j([other.rec.not_required ?? null, other.asked]), '[null,[]]');
  t('DS-2096 nor with no outage', j(run({ names: [] }, { fields: { outage: null } }).asked), '[]');
  t('DS-2096 its record kept, the next pass writes nothing new', sets(run({ names: ['tests'] }, { tk: { undraft: free.rec } }).as).some((f) => f.startsWith('undraft=')), false);
}

// issue-1743 (issue comment of 2026-11-29): a draft GitHub calls MERGEABLE whose head merge-tree found in
// conflict with the base (this pass's status read, fix-tries.mjs confirmMergeable) reads as in conflict,
// as a ready PR's does: it is not undrafted on its clean verdict.
{
  const tree = { head: HEAD, base_head: BASE_HEAD, files: ['desk/bin/desk-q.mjs'] };
  const run = (s) => drive(decideUndraft, undraftSnap([{ t: ticket('A'), s }]), { 'pr-view': view([review(marker(ALL_ZERO))]) }).actions;
  const clean = run(status());
  const held = run(status({ mergeable: 'CONFLICTING', mergeState: 'DIRTY', tree_merge: tree }));
  t('issue-1743 a clean draft with no merge-tree conflict is undrafted', acts(clean).includes('ready'), true);
  t('issue-1743 one merge-tree found in conflict is not, though GitHub says MERGEABLE', acts(held).includes('ready'), false);
  t('issue-1743 a kept conflict at another base head does not hold it', acts(run(status({ tree_merge: { ...tree, base_head: 'e'.repeat(40) } }))).includes('ready'), true);
}

// DS-1233 AC1, AC4: the round-9 verdict PR #1944 got at 70f4ed5, recorded as posted, lists its two P0s
// at desk/bin/park-cause.mjs:94 and :95 in a fenced block under `P0 (2)`. With no fix try running or
// queued and tries left, the pass queues one quoting both; with none left (the diagnosis try too, DS-1133),
// it records the ticket stuck naming both, never as a review with no file:line.
{
  const R9 = readFileSync(new URL('./fixtures/ds-1233-round9-verdict.md', import.meta.url), 'utf8');
  const R9_HEAD = /sha=([0-9a-f]{40})/.exec(R9)[1];
  const r9 = { id: 'R9', author: { login: 'ben' }, body: R9, commit: { oid: R9_HEAD } };
  const run = (tk) => drive(decideUndraft, undraftSnap([{ t: tk, s: status({ pr: 1944, head: R9_HEAD }) }]), { 'pr-view': view([r9], { headRefOid: R9_HEAD }) }).actions;
  const queued = run(ticket('A', { result: { pr: 1944 } }));
  const fix = queued.find((a) => a.type === 'apply-fix')?.fix;
  t('DS-1233 AC1 a draft whose verdict lists two P0s at a path:line gets a fix try', `${fix?.call} ${fix?.fix?.kind} ${fix?.fix?.try} of ${fix?.fix?.of}`, 'requeue review 1 of 2');
  t('DS-1233 AC4 the try quotes both P0s with their path:line', j(fix?.fix?.findings.map((f) => `${f.sev} ${f.text.split(/\s+/)[0]}`)), j(['P0 desk/bin/park-cause.mjs:94', 'P0 desk/bin/park-cause.mjs:95']));
  const reviewTries = [{ try: 1, head: 'b'.repeat(40), kind: 'review' }, { try: 2, head: 'e'.repeat(40), kind: 'review' }];
  // DS-1133: once the review fix tries are spent, the one diagnosis try goes before the person, quoting both.
  const diag = run(ticket('A', { result: { pr: 1944 }, fix_tries: reviewTries })).find((a) => a.type === 'apply-fix')?.fix;
  t('DS-1233 AC2 with the review fix tries spent, the diagnosis try goes first, quoting both P0s', `${diag?.call} ${diag?.fix?.kind} ${j(diag?.fix?.findings?.map((f) => `${f.sev} ${f.text.split(/\s+/)[0]}`))}`, `requeue diagnosis ${j(['P0 desk/bin/park-cause.mjs:94', 'P0 desk/bin/park-cause.mjs:95'])}`);
  const spent = run(ticket('A', { result: { pr: 1944 }, fix_tries: [...reviewTries, { try: 1, head: 'f'.repeat(40), kind: 'diagnosis' }] }));
  const stuck = spent.find((a) => a.type === 'apply-fix')?.fix;
  t('DS-1233 AC2 with no tries left it is stuck, naming both findings', `${stuck?.call} ${/^review not clean after 2 fix tries .*— P0: desk\/bin\/park-cause\.mjs:94 .*; P0: desk\/bin\/park-cause\.mjs:95 /.test(stuck?.why ?? '')}`, 'stuck true');
}

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
