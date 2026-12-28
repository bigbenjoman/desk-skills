// suite: pushed cloud: a handoff or fix try of a ticket worked here runs in a new cloud session from its pushed branch while no local slot is free
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideSpawn } from '../desk/bin/pass/spawn-loop.mjs';
import { pushedCloud, pushedPlace, placeTicket, cloudPrHere, PUSHED_CLOUD_ROW } from '../desk/bin/pass/shared.mjs';
import { cloudPrompt } from '../desk/bin/cloud-worker.mjs';
import { behaviourOf } from '../desk/bin/behaviours.mjs';
import { CONFIG_ROWS } from '../desk/bin/desk-env.mjs';
import { withNoIo } from './pass_phase_trap.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const AT = '2026-12-01T20:00:00.000Z';
// An `auto` ticket (no location pin) worked on this computer, whose triage record lets it run in the cloud.
const worked = (key, fields = {}) => ({ key, state: 'queued', branch: `feat/${key}`, cloud_ok: true, start_place: { where: 'local', why: 'it must run on this computer', at: AT }, ...fields });
const handoff = (key, f = {}) => worked(key, { handoff: 'pending', handoff_stage: '3', ...f });
const fixTry = (key, f = {}) => worked(key, { fix: { kind: 'review', pr: 1908, try: 2, of: 3 }, ...f });
const clean = { on: true, unpushed: () => 0 };

// ---- pushedCloud: which tickets the row may move ----
t('off: the row unset moves nothing (today\'s behaviour)', pushedCloud(handoff('H'), { unpushed: () => 0 }), null);
t('a handoff, pushed, is a candidate', j(pushedCloud(handoff('H'), clean)), j({ kind: 'handoff', ok: true, why: null }));
t('a review fix try on a PR built here, pushed, is a candidate', j(pushedCloud(fixTry('F'), clean)), j({ kind: 'fix', ok: true, why: null }));
t('DS-2051 AC1 a handoff of a ticket that started on OpenCode Go stays here', pushedCloud({ ...handoff('H'), login: { go: { label: '#3 Go Plus' } } }, clean).why, 'it started on #3 Go Plus, and no cloud session runs there');
t('unpushed commits keep it local, saying how many', pushedCloud(handoff('H'), { on: true, unpushed: () => 2 }).why, 'its worktree holds 2 commit(s) or file(s) origin lacks');
t('a worktree git could not read keeps it local', pushedCloud(fixTry('F'), { on: true, unpushed: () => null }).ok, false);
t('pinned to this computer keeps it local', pushedCloud(handoff('H', { location: 'local' }), clean).why, 'it is pinned to this computer (location=local)');
t('a ticket its triage record keeps here stays local', pushedCloud(handoff('H', { cloud_ok: false }), clean).why, 'its triage record says it needs this computer');
// DS-1456 AC7: a ticket in the local share is pinned here as admission pins it (queue.mjs admitInto).
const inShare = (p) => ({ ...p, location: 'local', pinned: 'local-share', cloud_ok: true });
t('DS-1456 AC7 a local-share handoff never goes to the cloud, naming the share', j(pushedCloud(inShare(handoff('H')), clean)),
  j({ kind: 'handoff', ok: false, why: 'it is in the local share (config §3b Worker location), pinned to this computer' }));
t('DS-1456 AC7 nor its fix try', pushedCloud(inShare(fixTry('F')), clean).ok, false);
t('DS-1456 AC7 with no local slot free and the cloud free, it waits for a local slot', pushedPlace(pushedCloud(inShare(handoff('H')), clean),
  { place: { where: 'local', why: 'it must run on this computer' }, localRoom: false, cloudRoom: true }).where, 'local');
t('DS-1456 once location=auto clears the share pin, its triage record lets it go to the cloud again',
  pushedCloud({ ...inShare(handoff('H')), location: null, pinned: undefined }, clean).ok, true);
t('the effort lever keeps it local', pushedCloud(fixTry('F'), { ...clean, effort: true }).ok, false);
t('a handoff with a PR open stays local', pushedCloud(handoff('H', { draft_pr: 77 }), clean).why, 'it has a PR already (#77), which a new cloud session would not take over');
t('a handoff whose PR is read from GitHub stays local', pushedCloud(handoff('H'), { ...clean, pr: () => 81 }).ok, false);
// A handoff whose last round parked past its handoff stage resumes that round here (spawnHandoff), with
// its park and the person's answer in the briefing: a cloud session would get neither.
t('a handoff whose last round parked past its stage stays local, saying why', pushedCloud(handoff('H', { last_round: { stage: '5' } }), clean).why,
  'its last round parked at Stage 5, past the Stage 3 it handed off to, so it resumes that round here with the answer it was given');
t('a handoff whose last round is at or before its stage may still go', pushedCloud(handoff('H', { last_round: { stage: '3' } }), clean).ok, true);
// The person's word on a ticket rides in its local briefing as binding (writeBrief), whatever stage the
// handoff names; the cloud handoff's brief carries none of it, so such a handoff stays here.
t('a handoff with an answer from you stays local, saying why', pushedCloud(handoff('H'), { ...clean, answered: () => true }).why,
  'it has an answer from you, which its briefing here carries as binding and a cloud session would not be given');
t('a handoff requeued from a park stays local, its last round at the handoff stage', pushedCloud(handoff('H', { last_round: { stage: '3' }, prev_park: { question: 'Which copy?' } }), clean).why,
  'it was requeued from a park, which its briefing here carries as binding and a cloud session would not be given');
t('a handoff whose last park a pass cleared stays local', pushedCloud(handoff('H', { cleared: { what: 'PR #9 merged' } }), clean).ok, false);
t('a fix try with an answer still may go: cloudRelay carries answers to its session', pushedCloud(fixTry('F'), { ...clean, answered: () => true }).ok, true);
t('a round of an unfinished fix try is no resume point, so it may still go', pushedCloud(handoff('H', { last_round: { stage: '5' }, fix: { kind: 'review', pr: null } }), clean).ok, true);
t('a resume of a killed worker is neither', pushedCloud(handoff('H', { resume: 'pending' }), clean), null);
t('a fix try a cloud session cannot take (a sync) is neither', pushedCloud(fixTry('F', { fix: { kind: 'sync', pr: 1908 } }), clean), null);
t('a fix try cloudFixRoute already routes is left to it', pushedCloud(fixTry('F'), { ...clean, route: 'new' }), null);
// An escalation try sets its model, effort and Codex diagnosis at a local start (pass.mjs cloudFixOf).
for (const step of ['rebuild', 'fable', 'clean']) t(`an escalation try (${step}) is neither: it runs on a local worker`, pushedCloud(fixTry('F', { fix: { kind: 'review', pr: 1908, escalate: step } }), clean), null);
t('a fix try with no PR is neither', pushedCloud(fixTry('F', { fix: { kind: 'review', pr: null } }), clean), null);
t('a finished fix try is neither', pushedCloud(fixTry('F', { fix: { kind: 'review', pr: 1908, finished: true } }), clean), null);
t('a fix try on a PR a cloud session opened is cloudFixRoute\'s', pushedCloud(fixTry('F', { location: 'cloud', cloud: { pr_at: AT } }), clean), null);
t('but one a conflict try moved to the cloud from here is a candidate', pushedCloud(fixTry('F', { location: 'cloud', cloud: { pr_at: AT, local_pr: true } }), clean).ok, true);

// ---- the spawn loop's step ----
const PICK = { login: { name: 'a' }, vars: {}, row: 'login=null', line: '' };
const READS = {
  'file-budget': false, 'fix-try-stale': false, shipped: null, fresh: false, placement: null, 'rows-needed': null, busy: null, 'lock-queue': false,
  'claim-upload': { ok: true, up: null }, 'read-repos': [], login: PICK, setup: { wt: '/wt/X', kept: true, renamed: '', ok: true, exitOk: true, out: '', retried: '' },
};
const WRITES = ['set', 'report', 'busy-held', 'lock-queue-held', 'place', 'take-slot', 'take-cloud-slot', 'remote-hung', 'db-down', 'skip', 'record-done', 'park', 'park-ask', 'hand-away', 'start'];
const handlers = Object.fromEntries([...Object.keys(READS), ...WRITES].map((type) => [type, () => READS[type]]));
// The 30 Nov case: two local slots, both taken; 3 of 4 cloud sessions running.
const snap = (tk, { full = true, cloudFree = true, ...rest } = {}) => ({
  t: tk, at: AT, dry: false, stop: false, attempts: full ? 2 : 0, slots: 2, cloudAttempts: 0, cloudSlots: cloudFree ? 1 : 0, cloudRunning: cloudFree ? 3 : 4, cloudLimit: 4,
  cloudHeld: false, rerun: false, resume: false, handoff: toHandoff(tk), cloudFix: null, dbDown: false, dbUp: false, fetchLimit: '60', ...rest,
});
const toHandoff = (tk) => tk.handoff === 'pending';
const step = (s) => runSteps({ name: 'spawn loop', snapshot: () => s, decide: decideSpawn, handlers, report: { failed: [] } });
const last = (as) => as.at(-1);
const placeOf = (as) => as.find((a) => a.type === 'place') ?? last(as).place ?? null;
const said = (as) => as.filter((a) => a.type === 'report').map((a) => a.line);
const run = (tk, opt, s = {}) => step(snap(tk, { pushed: pushedCloud(tk, opt), ...s }));

const { threw, calls } = withNoIo(() => {
  // AC3: opted in, local full, cloud free, branch pushed: the work runs in the cloud.
  const h = run(handoff('H'), clean);
  t('AC3 opted in, local full, cloud free, pushed: the handoff starts in a cloud session', last(h).how, 'cloud-handoff');
  t('AC3 it takes a cloud session, not a local slot', j(h.filter((a) => /^take-/.test(a.type)).map((a) => a.type)), j(['take-cloud-slot']));
  t('AC2 its placement line says it chose the cloud and why', placeOf(h).why,
    'no local slot is free and a cloud session is (3 of 4 running, §3b "Cloud sessions at once"), and `feat/H` is pushed with nothing unpushed, so its handoff runs in a new cloud session from it (§3b "Cloud for pushed handoffs and fix tries")');
  READS.busy = { why: 'its last session may still write to its branch', cause: 'step' };
  t('DS-1870 AC1 a handoff bound for the cloud waits for what is left of the last session here, taking no cloud session', j([handoff('H'), fixTry('F')].map((tk) => run(tk, clean)).map((as) => [last(as).type, as.some((a) => /^take-/.test(a.type))])), j([['skip', false], ['skip', false]]));
  READS.busy = null;
  const f = run(fixTry('F'), clean);
  t('AC3 opted in, local full, cloud free, pushed: the fix try starts in a cloud session', last(f).how, 'cloud');
  t('AC3 its place makes the ticket its PR\'s cloud ticket, as the conflict route does', j([placeOf(f).where, placeOf(f).cloudFix, placeOf(f).pushed]), j(['cloud', 'new', true]));

  // AC3: unpushed commits: it stays local.
  const u = run(handoff('H'), { on: true, unpushed: () => 3 });
  t('AC3 unpushed commits: the handoff waits for a local slot', j([last(u).type, last(u).full, last(u).cloud]), j(['skip', true, undefined]));
  t('AC2 and its line says why it stayed', said(u)[0],
    'H: its handoff waits for a local slot; not to the cloud (§3b "Cloud for pushed handoffs and fix tries"): its worktree holds 3 commit(s) or file(s) origin lacks. The next pass looks again');
  const uf = run(fixTry('F'), { on: true, unpushed: () => 1 });
  t('AC3 unpushed commits: the fix try waits for a local slot', j([last(uf).type, last(uf).full]), j(['skip', true]));
  const parkedPast = run(handoff('H', { last_round: { stage: '5' } }), clean);
  t('a handoff past which its last round parked waits for a local slot, never the cloud, and says why', j([last(parkedPast).type, last(parkedPast).full, /resumes that round here/.test(said(parkedPast)[0])]), j(['skip', true, true]));
  const answered = run(handoff('H'), { ...clean, answered: () => true });
  t('a handoff with an answer from you waits for a local slot, never the cloud, and says why', j([last(answered).type, last(answered).full, /an answer from you/.test(said(answered)[0])]), j(['skip', true, true]));
  const parkedHere = run(handoff('H', { last_round: { stage: '5' } }), clean, { full: false });
  t('and with a local slot free it resumes here as a handoff, as before', last(parkedHere).how, 'handoff');

  // AC3: opted out: today's behaviour.
  const o = run(handoff('H'), { unpushed: () => 0 });
  t('AC3 opted out: the handoff waits for a local slot, saying nothing new', j([last(o).type, last(o).full, said(o)]), j(['skip', true, []]));
  t('AC3 opted out: its why is today\'s', last(o).why, 'waits for a local slot');
  const of = run(fixTry('F'), { unpushed: () => 0 });
  t('AC3 opted out: the fix try waits for a local slot too', j([last(of).type, last(of).why]), j(['skip', 'waits for a local slot']));
  const ol = run(handoff('H'), { unpushed: () => 0 }, { full: false });
  t('AC3 opted out with a local slot free: the handoff runs here as before', j([last(ol).how, placeOf(ol).why]), j(['handoff', 'a resumed or handed-off session runs on this computer']));

  // Opted in, the cloud's other cases.
  const lf = run(handoff('H'), clean, { full: false });
  t('opted in with a local slot free: it runs here, and says so', j([last(lf).how, placeOf(lf).where]), j(['handoff', 'local']));
  t('AC2 its line says why it chose this computer', placeOf(lf).why,
    'a local slot is free, so its handoff runs on this computer (§3b "Cloud for pushed handoffs and fix tries" sends one to the cloud only while none is)');
  const flf = run(fixTry('F'), clean, { full: false });
  t('opted in with a local slot free: a fix try sets up its worktree here, its place saying why', j([last(flf).how, last(flf).place.where, /a local slot is free/.test(last(flf).place.why)]), j(['local', 'local', true]));
  const cf = run(handoff('H'), clean, { cloudFree: false });
  t('opted in with the cloud full too: it waits for a local slot, saying the cloud is full', said(cf)[0],
    'H: its handoff waits for a local slot; not to the cloud (§3b "Cloud for pushed handoffs and fix tries"): the cloud is full too (4 of 4 running, §3b "Cloud sessions at once"). The next pass looks again');
  const ut = run(handoff('H'), clean, { cloudUntrusted: 'the cloud login has not trusted this checkout' });
  t('opted in, the cloud login untrusted: it stays local', j([last(ut).type, /not trusted/.test(said(ut)[0])]), j(['skip', true]));
  const conflictNew = step(snap(fixTry('C', { fix: { kind: 'conflict', pr: 5 } }), { cloudFix: 'new', pushed: pushedCloud(fixTry('C'), clean) }));
  t('a try cloudFixRoute routes keeps its own placement', last(conflictNew).how, 'cloud');
});
t('the step starts no process and writes nothing', j(calls), '[]');
t('and no case threw', threw, null);

// ---- recording the cloud start ----
const tk = fixTry('F');
const fields = placeTicket(tk, { where: 'cloud', why: 'no local slot is free (row)', cloudFix: 'new', at: AT, pushed: true });
t('a fix try placed in the cloud is its PR\'s cloud ticket from here on', j([tk.location, tk.cloud?.local_pr, cloudPrHere(tk)]), j(['cloud', true, true]));
t('its start_place keeps the row\'s why alone', tk.start_place.why, 'no local slot is free (row)');
t('and the fields written say so', fields[0], 'location=cloud');

// ---- the cloud session's brief for a handoff ----
const brief = cloudPrompt({ key: 'issue-1935', repo: 'o/r', base: 'main', branch: 'feat/issue-1935', text: 'the ticket', tests: [], rules: [], handoff: '## Handoff: this session starts at Stage 3\n\nleft: the tests' });
t('a cloud handoff builds on the pushed branch, not a fresh one', /check it out from origin/.test(brief) && !/cut from `main`, and push it to origin/.test(brief), true);
t('and carries the handoff briefing after the ticket', brief.indexOf('the ticket') < brief.indexOf('## Where the earlier session left it') && brief.endsWith('left: the tests'), true);
t('a brief without a handoff is as before', /cut from `main`, and push it to origin/.test(cloudPrompt({ key: 'K', repo: 'o/r', base: 'main', branch: 'b', text: 'x', tests: [], rules: [] })), true);

// ---- AC1: the row ----
t('AC1 the row is a §3b behaviour row, off by default', j([CONFIG_ROWS[PUSHED_CLOUD_ROW]?.section, behaviourOf(PUSHED_CLOUD_ROW)?.where, behaviourOf(PUSHED_CLOUD_ROW)?.default]), j(['3b', 'repo', 'off']));

process.exit(fails ? 1 : 0);
