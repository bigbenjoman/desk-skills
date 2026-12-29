// suite: model router shadow observer (assessments and recommendations recorded beside actual starts)
// layer: L2
// covers: desk/bin/model-router-observe.mjs desk/bin/model-router-activity.mjs desk/bin/model-router-rank.mjs desk/bin/model-router-classify.mjs desk/bin/model-router.mjs
// Synthetic state and usage directories: launch evidence written through model-router-evidence.mjs,
// worker logs with and without an init event, settings with the observer off, on, dry, before its
// activation and past its window, and a stand-in transport that answers, stalls or counts. Nothing is
// sent anywhere. The pass's own launches with observation on and off are compared in test_pass_spawns_screenshots.sh.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORIGIN, PROJECTION_VERSION, assessProjection, auditPath, cachePath, ledgerPath, prune, settingsPath, utcDay } from '../desk/bin/model-router-classify.mjs';
import { evidencePath, launchAttempt } from '../desk/bin/model-router-evidence.mjs';
import { checkPolicy, takeSnapshot } from '../desk/bin/model-router.mjs';
import { MAX_PER_RUN, assessmentKey, auditFile, auditJoin, auditLines, observe, storeDir } from '../desk/bin/model-router-observe.mjs';
import { decisionsPath } from '../desk/bin/next-activity.mjs';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'desk', 'bin', 'model-router-observe.mjs');
const fx = JSON.parse(readFileSync(join(HERE, 'fixtures', 'opencode-go-decision.json'), 'utf8'));
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const H = 3_600_000;
const DAY = 24 * H;
// Midday UTC today, so a few hours either side stay on the same UTC day.
const NOON = Date.parse(`${new Date().toISOString().slice(0, 10)}T12:00:00.000Z`);
const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';
const cand = (over = {}) => ({ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high', tools: ['bash', 'edit'],
  data_handling: 'no-training', evidence: { verified_at: new Date(NOON - 10 * DAY).toISOString(), expires_at: new Date(NOON + 10 * DAY).toISOString() }, ...over });
const ROUTER = {
  requirements: { harnesses: ['claude-code'], tools: ['bash', 'edit'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [cand(), cand({ model: 'claude-sonnet-5-5', effort: 'medium' })],
  rules: [{ id: 'medium-builds', when: { complexity: ['medium'] }, prefer: SONNET }],
};
const KEY = ['sk', 'test', 'observer', 'xyz789'].join('-');
const APPROVED = '2026-12-01T00:00:00Z';
const settings = (dir, over = {}) => {
  const s = {
    shadow: 'on',
    approval: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: APPROVED, revoked_at: null },
    key_file: 'router.key', deadline_ms: 2000, request_limit_per_day: 10,
    billing: { limits_verified: true, overage: false, shares_quota_with_workers: false },
    router: ROUTER,
    observe: { activated_at: new Date(NOON - 6 * H).toISOString(), until: null, retention_days: 30, routes: { default: OPUS } },
    ...over,
  };
  writeFileSync(settingsPath(dir), JSON.stringify(s));
};
const setSettings = (dir, fn) => { const s = JSON.parse(readFileSync(settingsPath(dir), 'utf8')); fn(s); writeFileSync(settingsPath(dir), JSON.stringify(s)); };

// A usage dir and a state dir, with a triage record whose projection is known.
const world = (over) => {
  const U = scratch('mro-usage-');
  writeFileSync(join(U, 'router.key'), `${KEY}\n`);
  chmodSync(join(U, 'router.key'), 0o600);
  if (over !== null) settings(U, over);
  const S = scratch('mro-state-');
  mkdirSync(join(S, 'triage'), { recursive: true });
  mkdirSync(join(S, 'logs'), { recursive: true });
  for (const k of ['OB-1', 'OB-2', 'OB-3']) {
    writeFileSync(join(S, 'triage', `${k}.json`), JSON.stringify({ ticket: k, type: 'Story', summary: 'Refund the damaged widget order', size: 'M',
      files_in_scope: ['apps/orders/refund.ts'], existing_coverage: [], unknowns: [], inputs_hash: 'a1b2c3d4e5f60718' }));
  }
  return { U, S };
};
// One start attempt recorded at `at`, as pass.mjs records it.
const start = (S, key, at, { kind = 'fresh', outcome = 'spawned', configured = '', drawn = '', session = `${key}-${at}` } = {}) => {
  const a = launchAttempt(S, { key }, { kind, configured, drawn, now: () => at });
  a.end(outcome, { preflight: drawn, pre: {}, session: outcome === 'spawned' ? session : null });
  return a.attempt;
};
const init = (S, key, sid, model) => writeFileSync(join(S, 'logs', `${key}.log`),
  `${JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, model, tools: [] })}\n`, { flag: 'a' });

let sent = 0;
const ok = () => { sent++; return Promise.resolve(new Response(JSON.stringify(fx.ok), { status: 200, headers: { 'content-type': 'application/json' } })); };
const stall = () => { sent++; return new Promise(() => {}); };
const standing = () => ({ allowance: 'ok' });
const run = (S, U, opts = {}) => observe(S, { dir: U, slug: 'acme__widgets', fetch: ok, now: () => NOON, snapshotOpts: { standing }, ...opts });
const lineOf = (U, attempt, slug = 'acme__widgets') => auditLines(slug, U).filter((l) => l.attempt === attempt).at(-1);

// ---- AC1: no request outside an active, real observation of a fresh local build ---------------------
{
  const { U, S } = world(null);
  const a = start(S, 'OB-1', NOON - H);
  sent = 0;
  const r = await run(S, U);
  t('AC1 default settings (no settings file): the start is recorded as skipped, nothing sent', [r.skipped, lineOf(U, a).skip, sent], [1, 'observer_off', 0]);
  const { U: U2, S: S2 } = world({ observe: undefined });
  start(S2, 'OB-1', NOON - H);
  sent = 0;
  await run(S2, U2);
  t('AC1 settings with no observe block: observer_off, nothing sent', [auditLines('acme__widgets', U2)[0].skip, sent], ['observer_off', 0]);
}
{
  const { U, S } = world();
  const a = start(S, 'OB-1', NOON - H);
  sent = 0;
  await run(S, U, { dry: true });
  t('AC1 a dry run: skipped as dry_run and marked so, nothing sent', [lineOf(U, a).skip, lineOf(U, a).dry_run, sent], ['dry_run', true, 0]);
  await run(S, U);
  t('AC1 ... and the start is still observed by the next real run', [lineOf(U, a).status, sent], ['observed', 1]);
}
{
  const { U, S } = world({ observe: { activated_at: new Date(NOON - 6 * H).toISOString(), until: new Date(NOON - 2 * H).toISOString(), retention_days: 30, routes: { default: OPUS } } });
  const early = start(S, 'OB-1', NOON - 7 * H);
  const late = start(S, 'OB-2', NOON - H);
  const inside = start(S, 'OB-3', NOON - 3 * H);
  const fix = start(S, 'OB-3', NOON - 3 * H + 1, { kind: 'fix' });
  const resumed = start(S, 'OB-3', NOON - 3 * H + 2, { kind: 'resumed' });
  const failed = start(S, 'OB-3', NOON - 3 * H + 3, { outcome: 'preflight_failed' });
  sent = 0;
  await run(S, U);
  t('AC1 a start before the observer\'s activation: before_activation', lineOf(U, early).skip, 'before_activation');
  t('AC1 a start after the observation window closed: outside_window', lineOf(U, late).skip, 'outside_window');
  t('AC1 a fix try and a resumed round are not fresh local builds', [lineOf(U, fix).skip, lineOf(U, resumed).skip], ['not_fresh_local', 'not_fresh_local']);
  t('AC1 a fresh attempt that never spawned has no build to compare', lineOf(U, failed).skip, 'not_started');
  t('AC1 only the in-window fresh build was sent', [lineOf(U, inside).status, sent], ['observed', 1]);
  await run(S, U);
  t('AC1 each start is observed once: a second run records nothing new and sends nothing', [auditLines('acme__widgets', U).length, sent], [6, 1]);
}

// ---- DS-2082 AC6: the starts from before it was switched on take none of a run -----------------------
{
  const { U, S } = world();
  for (let i = 0; i < MAX_PER_RUN + 5; i++) start(S, 'OB-1', NOON - 7 * H + i);
  const fresh = start(S, 'OB-2', NOON - H);
  sent = 0;
  const r = await run(S, U);
  t('DS-2082 AC6 the first run reaches the start made since, past more old ones than a run takes', [lineOf(U, fresh)?.status, sent, r.left], ['observed', 1, 0]);
  t('DS-2082 AC6 ... and each old one is recorded as before_activation, once', [r.skipped, auditLines('acme__widgets', U).filter((l) => l.skip === 'before_activation').length, (await run(S, U)).skipped], [MAX_PER_RUN + 5, MAX_PER_RUN + 5, 0]);
}

// ---- AC2: a slow classifier or an unwritable store cannot touch a launch's evidence ----------------
{
  const { U, S } = world({ deadline_ms: 200 });
  const a = start(S, 'OB-1', NOON - H);
  const before = readFileSync(evidencePath(S, 'OB-1'), 'utf8');
  const began = Date.now();
  sent = 0;
  await run(S, U, { fetch: stall });
  t('AC2 a classifier that never answers ends at its deadline', Date.now() - began < 1500, true);
  t('AC2 ... the start is recorded with the classifier unavailable, and the Jev arm on the configured route',
    [lineOf(U, a).assessment.status, lineOf(U, a).assessment.reason, lineOf(U, a).decision.jev.status, lineOf(U, a).decision.jev.route], ['unavailable', 'timeout', 'fallback', OPUS]);
  t('AC2 ... and the launch evidence is byte for byte what the start recorded', readFileSync(evidencePath(S, 'OB-1'), 'utf8') === before, true);
}
{
  const { U, S } = world();
  start(S, 'OB-1', NOON - H);
  const before = readFileSync(evidencePath(S, 'OB-1'), 'utf8');
  writeFileSync(storeDir(U), 'a file where the store should be');
  sent = 0;
  const r = await run(S, U);
  t('AC2 an observer store that cannot be made: the run says so, sends nothing and does not throw', [typeof r.error, sent], ['string', 0]);
  t('AC2 ... and the launch evidence is untouched', readFileSync(evidencePath(S, 'OB-1'), 'utf8') === before, true);
}

// ---- AC3: the audit joins each observation with its start's evidence ---------------------------------
{
  const { U, S } = world();
  const a = start(S, 'OB-1', NOON - 2 * H, { session: 'sess-a' });
  const b = start(S, 'OB-2', NOON - H, { session: 'sess-b' });
  init(S, 'OB-1', 'sess-a', 'claude-opus-5-5');
  await run(S, U);
  const j = auditJoin(S, { dir: U, slug: 'acme__widgets' });
  const ja = j.find((x) => x.attempt === a);
  t('AC3 the join shows the case revision and the configured, drawn and effective routes',
    [ja.case_revision, ja.routes.configured, ja.routes.drawn, ja.routes.effective], ['a1b2c3d4e5f60718', 'default', 'default', 'claude-opus-5-5']);
  t('AC3 ... both recommendations and the configured fallback', [ja.recommendations.fallback, ja.recommendations.control.route, ja.recommendations.jev.route, ja.recommendations.jev.reason],
    [OPUS, OPUS, SONNET, 'rule']);
  t('AC3 ... the assessment status, projection completeness and the launch\'s own fallback code',
    [ja.assessment.status, ja.projection, ja.launch_fallback, ja.observation, ja.skip], ['assessed', { known: 5, of: 5 }, 'none', 'observed', null]);
  t('AC3 a start whose worker logged no init: its effective route is unobserved, not its configured one',
    j.find((x) => x.attempt === b).routes.effective, 'unobserved');
  t('AC3 the audit store holds no ticket text, path or key', ['Refund', 'apps/orders', KEY].filter((s) => readFileSync(auditFile('acme__widgets', U), 'utf8').includes(s)), []);
  writeFileSync(join(S, 'triage', 'OB-3.json'), JSON.stringify({ ticket: 'OB-3', type: 'Story' }));
  start(S, 'OB-3', NOON - 8 * H);
  await run(S, U);
  const j3 = auditJoin(S, { dir: U, slug: 'acme__widgets', key: 'OB-3' });
  t('AC3 a skipped start shows its skip in the join', j3.map((x) => x.skip), ['before_activation']);
  t('AC3 a start with no recorded projection reads as none of it known', j3.map((x) => x.projection), [{ known: 0, of: 5 }]);
  t('AC3 the join names each start\'s workload tier, unknown with no projection', [ja.tier, j3[0].tier], ['M', 'unknown']);
  const cli = spawnSync(process.execPath, [CLI, '--audit', 'OB-1'], { env: { ...process.env, DESK_AUTOPILOT_STATE: S, DESK_USAGE_DIR: U }, encoding: 'utf8' });
  t('AC3 run by hand, --audit prints the join', [cli.status, Array.isArray(JSON.parse(cli.stdout || 'null'))], [0, true]);
  t('and refuses an argument that is not one', spawnSync(process.execPath, [CLI, '--audit', '../x'], { encoding: 'utf8' }).status, 2);
}

// ---- AC4: a repeated start reuses the assessment and makes a decision of its own ---------------------
{
  const { U, S } = world();
  const a = start(S, 'OB-1', NOON - 2 * H);
  sent = 0;
  await run(S, U, { now: () => NOON - H });
  const b = start(S, 'OB-1', NOON - 30 * 60_000);
  await run(S, U, { now: () => NOON });
  const la = lineOf(U, a);
  const lb = lineOf(U, b);
  t('AC4 the same approved projection under the same grant: one send, the assessment reused', [sent, la.assessment.cached, lb.assessment.cached], [1, false, true]);
  t('AC4 ... under one assessment key', la.assessment_key === lb.assessment_key && typeof la.assessment_key === 'string', true);
  t('AC4 ... and a decision of its own for the newer snapshot', [la.decision.decision_id !== lb.decision.decision_id, la.decision.snapshot.id !== lb.decision.snapshot.id], [true, true]);
  t('AC4 both start ids are kept', auditJoin(S, { dir: U, slug: 'acme__widgets', key: 'OB-1' }).map((x) => x.observation), ['observed', 'observed']);
  setSettings(U, (s) => { s.approval.approved_at = '2026-12-02T00:00:00Z'; });
  const c = start(S, 'OB-1', NOON - 10 * 60_000);
  await run(S, U);
  t('AC4 a renewed grant is a new assessment', [lineOf(U, c).assessment_key !== la.assessment_key, sent], [true, 2]);
  const p = { issue_type: 'story', size_band: 'M', planned_files: '1', coverage: 'none recorded', open_questions: '0' };
  t('AC4 the key covers the repo', assessmentKey({ slug: 'a__b', projection: p, grant: null }) !== assessmentKey({ slug: 'a__c', projection: p, grant: null }), true);
}

// ---- AC5: the request budget ------------------------------------------------------------------------
const P = { issue_type: 'story', size_band: 'M', planned_files: '1', coverage: 'none recorded', open_questions: '0' };
{
  const { U } = world({ deadline_ms: 300 });
  sent = 0;
  const [x, y] = await Promise.all([
    assessProjection(P, { key: 'k1', dir: U, fetch: stall, now: () => NOON }),
    new Promise((r) => { setTimeout(() => r(assessProjection(P, { key: 'k1', dir: U, fetch: stall, now: () => NOON })), 50); }),
  ]);
  t('AC5 two concurrent scans of one assessment: one send, the other a pending skip', [sent, x.reason, y.reason], [1, 'timeout', 'reservation_pending']);
}
{
  const { U, S } = world();
  // A send reserved by a run that crashed before its outcome: the row stays, unresolved.
  const p = { issue_type: 'story', size_band: 'M', planned_files: '1', coverage: 'none recorded', open_questions: '0' };
  const key = assessmentKey({ slug: 'acme__widgets', projection: p, grant: { provider: 'opencode-go', origin: ORIGIN, projection_version: PROJECTION_VERSION, approved_at: APPROVED } });
  writeFileSync(ledgerPath(U), `${JSON.stringify({ at: new Date(NOON - H).toISOString(), id: 'crashed', reserved: true, limit: 10, assessment: key })}\n`);
  const a = start(S, 'OB-1', NOON - H);
  sent = 0;
  await run(S, U);
  t('AC5 after a restart, an unresolved reservation sends nothing more for its assessment',
    [sent, lineOf(U, a).assessment.reason, lineOf(U, a).decision.jev.status], [0, 'reservation_pending', 'fallback']);
  const next = await assessProjection(p, { key, dir: U, fetch: ok, now: () => NOON + DAY });
  t('AC5 ... nor on a later UTC day', [next.reason, sent], ['reservation_pending', 0]);
  prune(NOON + 40 * DAY, U, NOON + 40 * DAY);
  t('AC5 ... and pruning keeps it', (await assessProjection(p, { key, dir: U, fetch: ok, now: () => NOON + 40 * DAY })).reason, 'reservation_pending');
  t('AC5 another assessment is not held by it', [(await assessProjection(p, { key: 'other', dir: U, fetch: ok, now: () => NOON + DAY })).status, sent], ['assessed', 1]);
}
{
  const { U, S } = world({ request_limit_per_day: 1 });
  start(S, 'OB-1', NOON - 2 * H);
  writeFileSync(join(S, 'triage', 'OB-2.json'), JSON.stringify({ ticket: 'OB-2', type: 'Bug', size: 'S', inputs_hash: 'b1b2c3d4e5f60718' }));
  const b = start(S, 'OB-2', NOON - H);
  sent = 0;
  await run(S, U);
  t('AC5 at the day\'s cap a start is recorded with the skip, nothing queued or sent', [sent, lineOf(U, b).assessment.reason], [1, 'no_reservation']);
  await run(S, U);
  t('AC5 ... and is not tried again', [sent, auditLines('acme__widgets', U).length], [1, 2]);
  setSettings(U, (s) => { s.request_limit_per_day = 5; });
  t('AC5 raising the limit does not reset the day', (await assessProjection(P, { dir: U, fetch: ok, now: () => NOON })).reason, 'no_reservation');
  setSettings(U, (s) => { s.approval.approved_at = '2026-12-03T00:00:00Z'; });
  t('AC5 nor does a renewed approval', (await assessProjection(P, { dir: U, fetch: ok, now: () => NOON + 1 })).reason, 'no_reservation');
  const W = scratch('mro-other-');
  mkdirSync(join(W, 'triage'), { recursive: true });
  writeFileSync(join(W, 'triage', 'OT-1.json'), JSON.stringify({ ticket: 'OT-1', type: 'Task', size: 'XS', inputs_hash: 'c1b2c3d4e5f60718' }));
  const o = start(W, 'OT-1', NOON - H);
  await observe(W, { dir: U, slug: 'acme__gadgets', fetch: ok, now: () => NOON, snapshotOpts: { standing } });
  t('AC5 another pilot repo shares the account\'s day', [sent, lineOf(U, o, 'acme__gadgets').assessment.reason], [1, 'no_reservation']);
  t('AC5 the next UTC day has its own count', (await assessProjection(P, { dir: U, fetch: ok, now: () => NOON + DAY })).status, 'assessed');
}
{
  // Reserved a second before midnight, ready to send after it: that day's place is no place on the next.
  const { U } = world({ request_limit_per_day: 1 });
  writeFileSync(ledgerPath(U), `${JSON.stringify({ at: new Date(NOON + DAY + 1).toISOString(), id: 'other', reserved: true, limit: 1 })}\n`);
  const times = [NOON + 12 * H - 1000];
  sent = 0;
  const r = await assessProjection(P, { key: 'k-midnight', dir: U, fetch: ok, now: () => times.shift() ?? NOON + DAY });
  t('AC5 a reservation taken before midnight sends nothing after it, over the new day\'s cap', [r.reason, sent], ['no_reservation', 0]);
}

// ---- AC6: the snapshot's provenance, read with no probe ---------------------------------------------
{
  const loaded = checkPolicy({ ...ROUTER, candidates: [
    cand(),
    cand({ model: 'claude-sonnet-5-5', effort: 'medium', evidence: undefined }),
    cand({ model: 'claude-haiku-5-5', effort: 'low', evidence: { verified_at: new Date(NOON - 10 * DAY).toISOString(), expires_at: new Date(NOON - DAY).toISOString() } }),
  ], rules: [] });
  const s = takeSnapshot(loaded, { now: NOON, startedAt: NOON - H, standing: (c) => (c.model === 'claude-opus-5-5' ? { allowance: 'ok', as_of: new Date(NOON - 5 * 60_000).toISOString() } : { allowance: 'unread' }) });
  const pv = Object.values(s.provenance);
  t('AC6 each route records its source, as-of time and expiry', [pv[0].source, pv[0].reading_as_of, pv[0].verified_at, pv[0].expires_at],
    ['login_reading', new Date(NOON - 5 * 60_000).toISOString(), cand().evidence.verified_at, cand().evidence.expires_at]);
  t('AC6 absent and stale eligibility are marked, with an unread allowance absent', pv.map((p) => [p.evidence, p.reading]), [['current', 'read'], ['absent', 'absent'], ['expired', 'absent']]);
  t('AC6 a route whose gate stopped before its allowance has no reading', Object.values(takeSnapshot(loaded, { now: NOON, standing: () => ({ allowance: 'unusable', why: 'no key' }) }).provenance).map((p) => [p.reading, p.reading_as_of]),
    [['absent', null], ['absent', null], ['absent', null]]);
  t('AC6 a snapshot taken after the start is observational', s.timing, 'observational');
  t('AC6 ... and so is one taken in the start\'s own millisecond', takeSnapshot(loaded, { now: NOON, startedAt: NOON, standing }).timing, 'observational');
  t('AC6 ... and one with no start to compare is not called launch-time', takeSnapshot(loaded, { now: NOON, standing }).timing, null);
  const { U, S } = world();
  const a = start(S, 'OB-1', NOON - H);
  sent = 0;
  await run(S, U);
  t('AC6 an observed decision carries the snapshot as observational with its provenance, and the only send is the classifier\'s',
    [lineOf(U, a).decision.snapshot.timing, Object.keys(lineOf(U, a).decision.provenance).length, sent], ['observational', 2, 1]);
}

// ---- AC7: retention ---------------------------------------------------------------------------------
{
  const { U, S } = world({ request_limit_per_day: 1, observe: { activated_at: new Date(NOON - 90 * DAY).toISOString(), until: null, retention_days: 7, routes: { default: OPUS } } });
  // An old observation, cache entry, classifier audit line and ledger row, and today's reservation.
  mkdirSync(storeDir(U), { recursive: true });
  const old = new Date(NOON - 20 * DAY).toISOString();
  writeFileSync(auditFile('acme__widgets', U), `${JSON.stringify({ v: 1, at: old, attempt: 'gone', status: 'skipped', skip: 'not_started' })}\n`);
  writeFileSync(auditFile('acme__other', U), `${JSON.stringify({ v: 1, at: old, attempt: 'gone-too', status: 'skipped', skip: 'not_started' })}\n`);
  writeFileSync(cachePath(U), JSON.stringify({ entries: { stale: { model: 'jev-1', cached_at: old }, undated: { model: 'jev-1' } } }));
  writeFileSync(auditPath(U), `${JSON.stringify({ at: old, status: 'skipped', reason: 'shadow_off' })}\n`);
  writeFileSync(ledgerPath(U), [
    { at: old, id: 'old', reserved: true, limit: 1 },
    { at: new Date(NOON - 2 * H).toISOString(), id: 'today', reserved: true, limit: 1 },
  ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const a = start(S, 'OB-1', NOON - H);
  sent = 0;
  const r = await run(S, U);
  t('AC7 expired audit lines in every repo\'s store, cache entries and classifier audit lines are removed',
    [r.pruned.store, r.pruned.cache, r.pruned.audit, auditLines('acme__widgets', U).some((l) => l.attempt === 'gone'), existsSync(auditFile('acme__other', U)) && readFileSync(auditFile('acme__other', U), 'utf8')],
    [2, 2, 1, false, '']);
  t('AC7 the old ledger row goes, today\'s reservation stays', readFileSync(ledgerPath(U), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id), ['today']);
  t('AC7 ... and is still enforced: the cap was already spent today', [sent, lineOf(U, a).assessment.reason], [0, 'no_reservation']);
  t('AC7 the newer observation is kept', lineOf(U, a).status, 'observed');
  // A start never observed, and eight days old when the next run comes, past the seven-day window.
  const late = start(S, 'OB-2', NOON + 32 * DAY);
  sent = 0;
  const later = await run(S, U, { now: () => NOON + 40 * DAY });
  t('AC7 a start older than the window is not observed at all', [later.observed, later.skipped, lineOf(U, late) ?? null, sent], [0, 0, null, 0]);
}

// ---- the activities of each recorded pass -----------------------------------------------------------
const passLine = (S, at, candidates = []) => writeFileSync(decisionsPath(S), `${JSON.stringify({ at: new Date(at).toISOString(), repo: 'acme__widgets', batch: null, candidates, counts: {} })}\n`, { flag: 'a' });
const passesOf = (U) => readFileSync(auditFile('acme__widgets', U), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === 'activities');
const spent = () => ({ allowance: 'exhausted', resets_at: new Date(NOON + H).toISOString() });
// A pull request's status as a pass records it (pass/pr-status.mjs statusOfView), its head committed at `at`.
const status = (pr, head, at = NOON - 3 * H) => ({ pr, state: 'OPEN', head, head_at: new Date(at).toISOString() });
const REVIEWED = { ...ROUTER, activities: { review: { routes: [OPUS] }, research: { routes: [SONNET, OPUS] } } };
{
  const { U, S } = world({ router: REVIEWED });
  passLine(S, NOON - 8 * H);
  passLine(S, NOON - 2 * H);
  passLine(S, NOON - H);
  sent = 0;
  const r = await run(S, U, { tickets: () => ({}), snapshotOpts: { standing: spent } });
  const [line, ...more] = passesOf(U);
  t('DS-1895 AC1 the empty passes since the observer\'s activation are recorded together', [r.passes, line.pass.count, line.empty, more.length], [2, 2, true, 0]);
  const ds = line.tickets[0].decisions;
  t('DS-1895 AC1 ... with every activity', ds.map((d) => d.activity).join(), 'intake,research,planning,build,review,refutation,tests,repairs,release,recovery');
  t('DS-1895 AC1 ... and, no model being eligible, every rejection and its next check',
    ds.find((d) => d.activity === 'research').rejections.map((x) => [x.route, x.reasons.join(), x.next.event, x.next.at]),
    [SONNET, OPUS].map((id) => [id, 'allowance_exhausted', 'usage-reset', new Date(NOON + H).toISOString()]));
  t('DS-1895 AC1 ... with nothing sent', sent, 0);
  await run(S, U, { tickets: () => ({}) });
  t('DS-1895 AC1 a pass is observed once', passesOf(U).length, 1);
  passLine(S, NOON - 60_000);
  await run(S, U, { tickets: () => ({}) });
  t('DS-1895 AC1 ... and a later empty one is recorded on its own', passesOf(U).map((l) => l.pass.count), [2, 1]);
  t('DS-1895 a pass\'s line is no start\'s, so the readers of starts never see it', auditLines('acme__widgets', U).length, 0);
}
{
  const { U, S } = world({ router: REVIEWED });
  const wrote = start(S, 'OB-1', NOON - 4 * H, { session: 'wrote' });
  init(S, 'OB-1', 'wrote', 'claude-opus-5-5');
  const reviews = start(S, 'OB-1', NOON - H + 1000, { kind: 'restarted', session: 'reviews' });
  passLine(S, NOON - H, [{ key: 'OB-1', kind: 'handoff', verdict: 'started', reason: 'started', vendor: 'claude', stage: '4b' }, { key: 'OB-2', kind: 'new', verdict: 'held', reason: 'slots', stage: '0' }]);
  const files = [evidencePath(S, 'OB-1'), decisionsPath(S)];
  const before = files.map((f) => readFileSync(f, 'utf8'));
  const head = 'c'.repeat(40);
  await run(S, U, { tickets: () => ({ 'OB-1': { key: 'OB-1', result: { pr: 7 }, pr_status: status(7, head) } }) });
  const [ob1, ob2] = passesOf(U)[0].tickets;
  t('DS-1895 AC2 Claude\'s own work is not Claude\'s to review', [ob1.decisions[0].activity, ob1.decisions[0].basis, ob1.decisions[0].rejections.find((x) => x.route === OPUS).reasons], ['review', 'hold', ['self_review']]);
  t('DS-1895 AC2 ... judged at the commit and the start it belongs to', [ob1.head, ob1.attempt === reviews, ob1.attempt === wrote], [head, true, false]);
  t('DS-1895 AC3 the recommendation is recorded beside what the pass did', [ob1.real, ob2.real], [{ verdict: 'started', reason: 'started', vendor: 'claude' }, { verdict: 'held', reason: 'slots', vendor: null }]);
  t('DS-1895 AC3 a held ticket\'s activities take the static order, its prior unknown', ob2.decisions.filter((d) => d.basis === 'static_order').map((d) => [d.activity, d.route, d.prior]), [['research', SONNET, 'unknown'], ['build', OPUS, 'unknown']]);
  t('DS-1895 AC3 ... and neither the start\'s evidence nor the pass\'s record is changed', files.map((f) => readFileSync(f, 'utf8')).every((x, i) => x === before[i]), true);
  writeFileSync(join(S, 'triage', 'OB-2.json'), JSON.stringify({ ticket: 'OB-2', type: 'Story', files_in_scope: ['apps/auth/session.ts'], inputs_hash: 'a1b2c3d4e5f60718' }));
  passLine(S, NOON - 60_000, [{ key: 'OB-2', kind: 'new', verdict: 'held', reason: 'slots', stage: '3' }]);
  await run(S, U, { tickets: () => ({}) });
  const sensitive = passesOf(U).at(-1).tickets[0];
  t('DS-1895 AC2 a ticket whose files are sensitive is held', [sensitive.sensitivity, sensitive.decisions[0].activity, sensitive.decisions[0].basis], ['sensitive', 'build', 'hold']);
  const build = start(S, 'OB-3', NOON - H);
  await run(S, U, { tickets: () => ({}), snapshotOpts: { standing: spent } });
  t('DS-1895 AC1 a build\'s own decision records its rejections too', lineOf(U, build).decision.rejections.map((x) => [x.route, x.reasons.join(), x.next.event, x.next.at]),
    [OPUS, SONNET].map((id) => [id, 'allowance_exhausted', 'usage-reset', new Date(NOON + H).toISOString()]));
  const secret = start(S, 'OB-2', NOON - H);
  await run(S, U, { tickets: () => ({}) });
  t('DS-1895 AC2 ... and no route is recommended for a sensitive ticket\'s', [lineOf(U, secret).sensitivity, lineOf(U, secret).decision.control.route, lineOf(U, secret).decision.jev.route], ['sensitive', null, null]);
}
{
  // A Claude route reviews what another maker wrote, for one ticket whose only earlier start is `wrote`.
  const judged = async (ticket, { wrote = () => {}, candidate = {}, later = () => {} } = {}) => {
    const { U, S } = world({ router: REVIEWED });
    wrote(S);
    passLine(S, NOON - H, [{ key: 'OB-1', kind: 'handoff', verdict: 'held', reason: 'slots', stage: '4b', ...candidate }]);
    const more = later(S);
    await run(S, U, { tickets: () => ({ 'OB-1': { key: 'OB-1', ...ticket } }) });
    const line = passesOf(U)[0].tickets[0];
    return { ...line, more, why: line.decisions.find((d) => d.activity === 'review')?.rejections.find((x) => x.route === OPUS)?.reasons ?? null, review: line.decisions.find((d) => d.activity === 'review')?.route };
  };
  const byCodex = (S) => {
    start(S, 'OB-1', NOON - 4 * H, { session: 'codex-1' });
    writeFileSync(join(S, 'workers', 'OB-1.runs.jsonl'), `${JSON.stringify({ at: new Date(NOON - 4 * H).toISOString(), ticket: 'OB-1', session: 'codex-1', runner: 'codex', stage: '0' })}\n`);
    writeFileSync(join(S, 'logs', 'OB-1.log'), `${JSON.stringify({ type: 'system', subtype: 'codex_progress' })}\n`, { flag: 'a' });
  };
  const head = 'c'.repeat(40);
  const onPr = { result: { pr: 7 }, pr_status: status(7, head) };
  const codex = await judged(onPr, { wrote: byCodex });
  t('DS-1895 AC2 what Codex wrote, whose log names no model, Claude may review', [codex.review, codex.head], [OPUS, head]);
  const unproved = await judged(onPr, { wrote: (S) => { start(S, 'OB-1', NOON - 4 * H, { session: 'quiet' }); } });
  t('DS-1895 AC2 ... but not what a start wrote whose model nothing names', unproved.why, ['author_unknown']);
  t('DS-1895 AC2 a head committed since the pass, by an author the pass did not know, is not reviewed', (await judged({ result: { pr: 7 }, pr_status: status(7, head, NOON - H + 60_000) }, { wrote: byCodex })).why, ['head_moved']);
  const old = await judged({ result: null, draft_pr: 9, pr_status: status(7, head) }, { wrote: byCodex });
  t('DS-1895 AC2 a status kept from an earlier pull request gives no head', [old.head, old.why], [null, ['head_unknown']]);

  const W = scratch('mro-worktree-');
  const git = (...a) => spawnSync('git', ['-C', W, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: new Date(NOON - 2 * H).toISOString() } }).stdout.trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '--no-verify', '-m', 'work');
  const local = git('rev-parse', 'HEAD');
  const own = await judged({ worktree: W, pr_status: status(7, head) }, { wrote: byCodex });
  t('DS-1895 AC2 ... its worktree\'s own commit is the head', [own.head, own.review], [local, OPUS]);
  t('DS-1895 AC2 ... and one its pull request does not have yet has moved', (await judged({ ...onPr, worktree: W }, { wrote: byCodex })).why, ['head_moved']);

  const fixing = { kind: 'fix', stage: 'fix' };
  const tries = [{ kind: 'checks', at: new Date(NOON - 3 * H).toISOString(), finished: new Date(NOON - 2 * H).toISOString() }, { kind: 'rereview', at: new Date(NOON - H).toISOString() }];
  const rereview = await judged({ ...onPr, fix_tries: tries, fix: { ...tries[1], pr: 7 } }, { wrote: byCodex, candidate: fixing });
  t('DS-1895 AC2 a fix try that only reviews is judged as a review', [rereview.fix, rereview.decisions.map((d) => d.activity), rereview.review], ['rereview', ['review', 'refutation'], OPUS]);
  const since = { kind: 'checks', at: new Date(NOON - 30 * 60_000).toISOString() };
  t('DS-1895 AC2 ... by the try the pass had before it, not a later one', (await judged({ ...onPr, fix_tries: [...tries, since], fix: { ...since, pr: 7 } }, { wrote: byCodex, candidate: fixing })).fix, 'rereview');

  const handedOn = (S) => { passLine(S, NOON - H / 2, []); return start(S, 'OB-1', NOON - H / 2 + 1000, { kind: 'restarted', session: 'next' }); };
  const resumed = await judged(onPr, { wrote: byCodex, candidate: { kind: 'resume', verdict: 'started', reason: 'started', vendor: 'claude' }, later: handedOn });
  const unrecorded = await judged(onPr, { wrote: byCodex, candidate: { verdict: 'started', reason: 'started', vendor: 'claude' }, later: handedOn });
  t('DS-1895 AC3 a start a pass recorded none of, a resume or not, is never given a later pass\'s', [resumed.attempt, unrecorded.attempt, typeof resumed.more], [null, null, 'string']);
}
{
  const { U, S } = world(null);
  passLine(S, NOON - H);
  t('DS-1895 with the observer off no pass is read', [(await run(S, U)).passes ?? null, existsSync(auditFile('acme__widgets', U))], [null, false]);
  const { U: U2, S: S2 } = world();
  passLine(S2, NOON - H);
  await run(S2, U2, { dry: true });
  t('DS-1895 a dry run leaves the passes for the next', existsSync(auditFile('acme__widgets', U2)), false);
  setSettings(U2, (s) => { s.router = { ...ROUTER, candidates: [] }; });
  await run(S2, U2, { tickets: () => ({}) });
  t('DS-1895 with no usable policy the pass is a skip that recommends nothing', passesOf(U2).map((l) => [l.status, l.skip, l.why, l.tickets ?? null]), [['skipped', 'policy_invalid', 'candidates', null]]);
  const { U: U3, S: S3 } = world();
  for (let i = 0; i < 3; i++) passLine(S3, NOON - H + i, [{ key: 'OB-1', kind: 'new', verdict: 'held', reason: 'slots', stage: '0' }]);
  const first = await run(S3, U3, { max: 2, tickets: () => ({}) });
  const second = await run(S3, U3, { max: 2, tickets: () => ({}) });
  t('DS-1895 a run takes no more passes with candidates than its bound, the rest at the next', [first.passes, first.passes_left, second.passes, second.passes_left], [2, 1, 1, 0]);
}

// ---- the economic pick beside the other two -----------------------------------------------------------
{
  const HAIKU = 'claude/claude-haiku-5-5@claude-code:low';
  const economics = { value_of_time_gbp_per_hour: 30, order: [HAIKU], data_handling: { claude: 'no-training' } };
  const { U, S } = world({ router: { ...ROUTER, economics } });
  const release = 'claude-haiku-5-5';
  // A route only the Models data has, in readEconomics' shape, with nothing measured of it.
  const data = { state: 'current', rev: 3, at: new Date(NOON - DAY).toISOString(), benchmarks: { models: [], results: {} }, results: [], chance: { min_tickets: 20, window_days: 90 },
    routes: [{ id: 'route', model_id: 'model', provider: 'anthropic', path: release, harness: 'claude', effort: 'low', tools: ['Bash', 'Edit'], context: 200000, catalogue_held: [], model: { release, lifecycle: 'active' },
      entitlements: [{ pool_id: 'pool', windows: [], held: [], observed_at: cand().evidence.verified_at, expires_at: cand().evidence.expires_at }] }] };
  let reads = 0;
  const opts = { tickets: () => ({}), economics: () => { reads++; return data; } };
  const a = start(S, 'OB-1', NOON - 2 * H), b = start(S, 'OB-2', NOON - H);
  passLine(S, NOON - 3 * H);
  passLine(S, NOON - H, [{ key: 'OB-3', kind: 'new', verdict: 'held', reason: 'slots', stage: '3' }, { key: 'OB-1', kind: 'handoff', verdict: 'held', reason: 'slots', stage: '4b' }]);
  const files = [evidencePath(S, 'OB-1'), decisionsPath(S)];
  const before = files.map((f) => readFileSync(f, 'utf8'));
  await run(S, U, opts);
  const { decision } = lineOf(U, a);
  t('DS-1908 a start records a third pick, of the Models data\'s routes, and the other two are as they were', [decision.economic.route, decision.economic.basis, decision.control.route, decision.jev.route], [HAIKU, 'fixed_order', OPUS, SONNET]);
  t('DS-1908 AC4 ... naming every figure and setting it lacked', decision.economic.missing, ['allowance_rate', 'coding_index', 'price', 'time', 'allowance', 'chance']);
  t('DS-1908 AC2 ... with what was read of each route and the revision it came from', [decision.figures.models.rev, Object.keys(decision.figures.routes), decision.figures.snapshot.timing], [3, [HAIKU], 'observational']);
  t('DS-1908 ... Jev\'s answer being its difficulty', [decision.economic.difficulty.from, decision.economic.difficulty.level], ['jev', 'medium']);
  const [held, empty] = [passesOf(U).find((l) => !l.empty), passesOf(U).find((l) => l.empty)];
  t('DS-1908 a pass that started nothing records one for each ticket with a build ahead, by the fixed rules', held.tickets.map((x) => [x.ticket, x.economic?.route ?? null, x.economic?.difficulty.from ?? null]), [['OB-3', HAIKU, 'rules'], ['OB-1', null, null]]);
  t('DS-1908 ... and one with no candidate records one too', [empty.tickets[0].economic.route, empty.tickets[0].economic.missing.slice(1, 3)], [HAIKU, ['kind', 'difficulty']]);
  t('DS-1908 ... each with its figures once', [held, empty].map((l) => Object.keys(l.figures.routes)), [[HAIKU], [HAIKU]]);
  t('DS-1908 a run reads the Models data and the finished tickets once', reads, 1);
  t('DS-1908 the audit join gives the pick', auditJoin(S, { dir: U, slug: 'acme__widgets' }).find((x) => x.attempt === b).recommendations.economic, { route: HAIKU, basis: 'fixed_order', reason: 'figures_missing' });
  t('DS-1908 AC7 the starts\' evidence and the pass\'s record are as they were', files.map((f) => readFileSync(f, 'utf8')).every((x, i) => x === before[i]), true);
}

// ---- the run is bounded and single ------------------------------------------------------------------
{
  const { U, S } = world(null);
  for (let i = 0; i < 4; i++) start(S, 'OB-1', NOON - H + i);
  const r = await run(S, U, { max: 3 });
  t('a run looks at no more than its bound, leaving the rest for the next', [r.skipped, r.left], [3, 1]);
  t('a day is a UTC day', utcDay(Date.parse('2026-12-03T23:59:59Z')), '2026-12-03');
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
