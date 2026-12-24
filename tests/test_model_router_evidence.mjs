// suite: model router launch evidence (one versioned line per start attempt, read beside the worker's init)
// layer: L2
// covers: desk/bin/model-router-evidence.mjs
// Synthetic state directories: a triage record holding ticket text and paths, launch attempts ended at each
// outcome, worker logs with and without an init event, a runs.jsonl start from before the evidence, and a
// sink that cannot be written. The pass's own calls are covered in test_pass_spawns_screenshots.sh.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_VERSION, MAX_LINE_BYTES, append, attemptEvidence, evidencePath, launchAttempt, launchEvidence, launchLines } from '../desk/bin/model-router-evidence.mjs';
import { PROJECTION_VERSION } from '../desk/bin/model-router-classify.mjs';
import { scratch } from './scratch.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'model-router-evidence.mjs');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const S = scratch('mre-');
mkdirSync(join(S, 'triage'), { recursive: true });
mkdirSync(join(S, 'logs'), { recursive: true });
const SECRET = ['Refund the damaged widget order', 'apps/billing/refund.ts', 'Which tenant owns the ledger?', '/Users/someone/.config/desk/go.key'];
writeFileSync(join(S, 'triage', 'EV-1.json'), JSON.stringify({ ticket: 'EV-1', type: 'Story', summary: SECRET[0], size: 'M',
  files_in_scope: [SECRET[1], 'tests/refund.test.ts'], existing_coverage: [], unknowns: [SECRET[2]], inputs_hash: '5e0759695b73a3a6' }));
writeFileSync(join(S, 'triage', 'EV-2.json'), JSON.stringify({ ticket: 'EV-2', type: 'Bug', summary: SECRET[0] }));
let clock = 1_000;
const now = () => clock;
const ev = (key) => launchLines(S, key);

// ---- AC1: a fresh local build's attempt -------------------------------------------------------------
const a = launchAttempt(S, { key: 'EV-1' }, { kind: 'fresh', configured: '', drawn: 'sonnet', now });
clock += 2_500;
t('AC1 an attempt is recorded once it ends', a.end('spawned', { preflight: 'sonnet', pre: {}, session: 'sess-1' }), true);
t('AC1 and only once', a.end('spawned', { preflight: 'sonnet', pre: {}, session: 'sess-1' }), false);
const [l1] = ev('EV-1');
t('AC1 the line is versioned and names the attempt, ticket, session and case revision',
  [l1.type, l1.v, l1.attempt === a.attempt, l1.ticket, l1.session, l1.case_revision, l1.kind], ['launch', EVIDENCE_VERSION, true, 'EV-1', 'sess-1', '5e0759695b73a3a6', 'fresh']);
t('AC1 it records the configured, drawn and preflight-selected routes ("" is the CLI default)', l1.routes, { configured: 'default', drawn: 'sonnet', preflight: 'sonnet' });
t('AC1 the outcome and elapsed time, and fallback none where none was observed', [l1.outcome, l1.elapsed_ms, l1.fallback], ['spawned', 2500, 'none']);
t('DS-1831 a start with no path named is the spawn loop\'s', l1.path, 'main');

// Forced fallback: the CLI rejected the drawn model, so the preflight selected the row's.
const b = launchAttempt(S, { key: 'EV-1' }, { kind: 'fresh', configured: '', drawn: 'sonnet', now });
b.end('spawned', { preflight: '', pre: { fellBack: 'sonnet' }, session: 'sess-2' });
// An endpoint refusal: its reason in words names a path, so only its code is kept.
const c = launchAttempt(S, { key: 'EV-1' }, { kind: 'fresh', configured: 'opus', drawn: 'opencode-go/kimi-k3.1-pro', now });
c.end('preflight_failed', { preflight: 'opus', pre: { fellBack: 'opencode-go/kimi-k3.1-pro', fellBackWhy: `there is no providers file at ${SECRET[3]}` } });
// Stopped before any preflight ran: its preflight route is not known.
launchAttempt(S, { key: 'EV-1' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now }).end('usage_limit');
const [, l2, l3, l4] = ev('EV-1');
t('AC1 a forced fallback records the drawn route, the one preflight selected, and what it fell back from and why as a code', [l2.routes.drawn, l2.routes.preflight, l2.fallback], ['sonnet', 'default', { from: 'sonnet', reason: 'model_rejected' }]);
t('AC1 an endpoint refusal is a code too, and a failed preflight is an outcome', [l3.fallback, l3.outcome, l3.session], [{ from: 'opencode-go/kimi-k3.1-pro', reason: 'endpoint_refused' }, 'preflight_failed', null]);
t('AC1 an attempt stopped before its preflight has no preflight route', [l4.outcome, l4.routes.preflight], ['usage_limit', null]);
t('AC1 each attempt has its own id', new Set(ev('EV-1').map((l) => l.attempt)).size, 4);

// ---- AC5: only the bounded projection ---------------------------------------------------------------
t('AC5 a start with a known triage revision carries the pilot projection and its version',
  l1.pilot, { projection_version: PROJECTION_VERSION, projection: { issue_type: 'story', size_band: 'M', planned_files: '2', coverage: 'none recorded', open_questions: '1' } });
const raw = readFileSync(evidencePath(S, 'EV-1'), 'utf8');
t('AC5 no ticket text, file path or key file reaches the evidence', SECRET.filter((s) => raw.includes(s)), []);
t('AC5 a line over the line bound is not written', [append(S, 'EV-9', { type: 'launch', v: EVIDENCE_VERSION, attempt: 'a', pad: 'x'.repeat(MAX_LINE_BYTES) }), existsSync(evidencePath(S, 'EV-9'))], [false, false]);
launchAttempt(S, { key: 'EV-2' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: 'sess-9' });
launchAttempt(S, { key: 'EV-3' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: 'sess-10' });
t('AC5 with no revision (an old triage record, or none) there is neither revision nor projection',
  [ev('EV-2')[0].case_revision, ev('EV-2')[0].pilot, ev('EV-3')[0].case_revision, ev('EV-3')[0].pilot], [null, null, null, null]);
launchAttempt(S, { key: 'EV-2' }, { kind: 'fresh', configured: '../../etc/passwd', drawn: '/abs/model', now }).end('spawned', { preflight: 'x'.repeat(200) });
t('AC5 a model value shaped like a path, or unbounded, is recorded as unknown', ev('EV-2')[1].routes, { configured: 'unknown', drawn: 'unknown', preflight: 'unknown' });

// ---- AC2: the effective route comes from a confirmed init only --------------------------------------
const init = (sid, model) => `${JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, model, tools: [] })}\n`;
writeFileSync(join(S, 'logs', 'EV-1.log.round1.gz'), gzipSync(init('sess-1', 'claude-sonnet-5-5')));
writeFileSync(join(S, 'logs', 'EV-1.log'), `{"type":"desk_preflight"}\n${init('someone-else', 'claude-haiku-5-5')}`);
let e = launchEvidence(S, 'EV-1');
t('AC2 a session whose worker init names its model: that model is effective, confirmed (a gzipped round read too)',
  [e.launches[0].effective, e.launches[0].init, e.launches[0].preflight], ['claude-sonnet-5-5', 'confirmed', 'sonnet']);
t('AC2 a spawned session with no init of its own (failed init): effective unknown, never its preflight route',
  [e.launches[1].outcome, e.launches[1].preflight, e.launches[1].effective, e.launches[1].init], ['spawned', 'default', 'unknown', 'unknown']);
t('AC2 an attempt that never started a session: effective unknown, its attempted routes kept apart',
  [e.launches[2].drawn, e.launches[2].preflight, e.launches[2].effective], ['opencode-go/kimi-k3.1-pro', 'opus', 'unknown']);

// ---- AC3: historical and ineligible starts ----------------------------------------------------------
mkdirSync(join(S, 'workers'), { recursive: true });
writeFileSync(join(S, 'workers', 'EV-1.runs.jsonl'), [
  { at: '2026-11-01T00:00:00Z', ticket: 'EV-1', session: 'old-1', stage: '0/9', model: 'sonnet' },
  { at: '2026-12-03T00:00:00Z', ticket: 'EV-1', session: 'sess-1', stage: '0/9', model: 'sonnet' },
].map((r) => JSON.stringify(r)).join('\n'));
writeFileSync(join(S, 'logs', 'EV-1.log.round2'), init('old-1', 'claude-opus-5-5'));
e = launchEvidence(S, 'EV-1');
t('AC3 a start with only a runs.jsonl line is historical, not a fresh local build, whatever its stage', e.historical.map((h) => [h.session, h.fresh_local]), [['old-1', 'unknown']]);
t('AC3 its routes are not reconstructed from the start line or settings; only its confirmed init is read',
  [e.historical[0].configured, e.historical[0].drawn, e.historical[0].preflight, e.historical[0].effective], ['unknown', 'unknown', 'unknown', 'claude-opus-5-5']);
launchAttempt(S, { key: 'EV-1' }, { kind: 'fix', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: 'fix-1' });
launchAttempt(S, { key: 'EV-1' }, { kind: 'resumed', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: 'res-1' });
e = launchEvidence(S, 'EV-1');
t('AC3 a fix try and a round resumed at a later stage are recorded, and are not fresh local builds',
  e.launches.slice(-2).map((l) => [l.kind, l.fresh_local]), [['fix', false], ['resumed', false]]);
t('AC3 only the fresh attempts read as fresh local builds', e.launches.filter((l) => l.fresh_local).length, 4);
for (const kind of ['checks', 'rereview', 'capture']) launchAttempt(S, { key: 'EV-40', fix: { kind } }, { kind: 'fix', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: `fix-${kind}` });
t('DS-1911 a fix try told to change no code is recorded apart from one that may', ev('EV-40').map((l) => l.kind), ['fix', 'no_code', 'no_code']);
launchAttempt(S, { key: 'EV-1' }, { kind: 'restarted', configured: '', drawn: '', now }).end('spawned', { preflight: '', session: 'rst-1' });
t('AC3 a Stage 0 restart with a PR or session behind it is recorded as such, not as a fresh local build',
  launchEvidence(S, 'EV-1').launches.slice(-1).map((l) => [l.kind, l.fresh_local]), [['restarted', false]]);
const cli = spawnSync(process.execPath, [CLI, 'EV-1'], { env: { ...process.env, DESK_AUTOPILOT_STATE: S }, encoding: 'utf8' });
t('AC2 run by hand it prints the ticket\'s evidence as read', [cli.status, JSON.parse(cli.stdout || '{}').launches?.[0]?.effective], [0, 'claude-sonnet-5-5']);
t('and refuses a key that is not one', spawnSync(process.execPath, [CLI, '../x'], { encoding: 'utf8' }).status, 2);
writeFileSync(join(S, 'workers', 'EV-4.launch.jsonl'), `${JSON.stringify({ type: 'launch', v: 99, attempt: 'x', kind: 'fresh' })}\nnot json\n`);
t('AC3 a line of another version, or not JSON, is not read', launchEvidence(S, 'EV-4'), { launches: [], historical: [] });

// ---- every start path, the fallback order, and cloud starts ------------------------------------------
const go = { chain: true, go: { label: 'OpenCode Go' } };
launchAttempt(S, { key: 'EV-10' }, { kind: 'fresh', configured: 'opus', drawn: 'opencode-go/kimi-k3.1-pro', now }).end('spawned', { preflight: 'opencode-go/kimi-k3.1-pro', pre: {}, pick: go, session: 'go-1' });
launchAttempt(S, { key: 'EV-10' }, { kind: 'fresh', configured: 'opus', drawn: '', now }).end('spawned', { preflight: '', pre: { fellBack: 'sonnet' }, pick: { chain: true, codex: {} }, session: 'cx-1' });
launchAttempt(S, { key: 'EV-10' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now }).end('spawned', { preflight: 'opus', pre: {}, pick: { go: {} }, session: 'own-go-1' });
const [lg, lc, lo] = ev('EV-10');
t('AC2 a start the usage-limit fallback order chose names the vendor fallen back from and why', lg.fallback, { from: 'claude', reason: 'usage_limit' });
t('AC2 the fallback order wins over a preflight fallback in the same start', lc.fallback, { from: 'claude', reason: 'usage_limit' });
t('AC3 a start on a subscription the repo codes on, not chosen by the fallback order, is none', lo.fallback, 'none');
for (const path of ['handoff', 'hold_release', 'base_fix']) {
  launchAttempt(S, { key: 'EV-11' }, { kind: path === 'base_fix' ? 'fix' : 'fresh', path, configured: 'opus', drawn: 'opus', now }).end('spawned', { preflight: 'opus', pre: {}, session: `${path}-1` });
}
launchAttempt(S, { key: 'EV-11' }, { kind: 'fresh', path: 'cloud', configured: '', drawn: '', effective: 'unobserved', now }).end('spawned', { session: 'cloud-1' });
const l11 = ev('EV-11');
t('AC1 each start path is named on its line, with the main loop\'s fields', l11.map((l) => [l.path, l.outcome, l.fallback, Object.keys(l).length]),
  [['handoff', 'spawned', 'none', 14], ['hold_release', 'spawned', 'none', 14], ['base_fix', 'spawned', 'none', 14], ['cloud', 'spawned', 'none', 15]]);
t('AC1 a path not one of the start paths is recorded as unknown',
  [launchAttempt(S, { key: 'EV-12' }, { kind: 'fresh', path: '../x', configured: '', drawn: '', now }).end('spawned'), ev('EV-12')[0].path], [true, 'unknown']);
t('AC4 a cloud start is written with its effective model unobserved, and no other start is', l11.map((l) => l.effective_model ?? null), [null, null, null, 'unobserved']);
const r11 = launchEvidence(S, 'EV-11').launches;
t('AC4 read back, a cloud start\'s effective model is unobserved', [r11[3].effective, r11[3].init], ['unobserved', 'unknown']);
t('DS-1831 only the spawn loop\'s fresh starts read as fresh local builds, whatever kind another path records', r11.map((l) => [l.path, l.fresh_local]),
  [['handoff', false], ['hold_release', false], ['base_fix', false], ['cloud', false]]);
writeFileSync(evidencePath(S, 'EV-13'), `${JSON.stringify({ type: 'launch', v: EVIDENCE_VERSION, attempt: 'old', kind: 'fresh', session: null, fallback: null })}\n`);
t('DS-1831 a line from before every start named its fallback reads as unknown, and as the spawn loop\'s', launchEvidence(S, 'EV-13').launches.map((l) => [l.fallback, l.path, l.fresh_local]), [['unknown', 'main', true]]);

// ---- DS-1874: attempts with their results, and the fence --------------------------------------------
{
  const at = (hm) => `2026-12-20T${hm}:00.000Z`;
  const start = (session, hm, { outcome = 'spawned', reservation = null } = {}) => launchAttempt(S, { key: 'EV-20' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now: () => Date.parse(at(hm)) }).end(outcome, { preflight: 'opus', session, reservation });
  start('f-1', '08:00', { reservation: 'lease-1' });
  start('f-2', '09:00', { reservation: '../../a path with words' });
  start(null, '09:30', { outcome: 'no_login' });
  start('f-3', '10:00');
  start('f-4', '11:00');
  writeFileSync(join(S, 'logs', 'EV-20.log'), init('f-1', 'claude-opus-5-5'));
  const stop = (session, at2, cls = 'done') => ({ session, class: cls, at: at2 });
  writeFileSync(join(S, 'workers', 'EV-20.stops.jsonl'), [stop('f-1', at('08:20'), 'parked'), stop('f-1', at('08:30')), stop('f-2', at('10:30')), stop('f-4', at('11:30'))].map((r) => `${JSON.stringify(r)}\n`).join(''));
  // The first attempt's launch line written twice.
  const file = evidencePath(S, 'EV-20');
  writeFileSync(file, `${readFileSync(file, 'utf8').split('\n')[0]}\n${readFileSync(file, 'utf8')}`);
  const got = attemptEvidence(S, 'EV-20');
  t('DS-1874 AC1 each attempt is given once, with the last of its exits', got.map((a) => [a.session, a.result?.class ?? null, a.result?.at ?? null]),
    [['f-1', 'done', at('08:30')], ['f-2', null, null], [null, null, null], ['f-3', null, null], ['f-4', 'done', at('11:30')]]);
  t('DS-1874 AC2 a result after a later start is stale, a start that left none is superseded, and a refused start fences nothing', got.map((a) => a.fence), [null, 'stale_result', null, 'superseded', null]);
  t('DS-1874 AC2 only an init event proves the actual model', got.map((a) => a.actual_model), ['claude-opus-5-5', null, null, null, null]);
  t('DS-1874 the reservation is an id, and anything else is not recorded', got.map((a) => a.reservation), ['lease-1', null, null, null, null]);
}

// ---- AC4: capture off, and a sink that cannot be written --------------------------------------------
process.env.DESK_LAUNCH_EVIDENCE = 'off';
t('AC4 with capture off nothing is written', [launchAttempt(S, { key: 'EV-5' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned'), existsSync(evidencePath(S, 'EV-5'))], [false, false]);
delete process.env.DESK_LAUNCH_EVIDENCE;
t('AC4 with recording turned off by its caller (a dry run) nothing is written',
  [launchAttempt(S, { key: 'EV-5' }, { kind: 'fresh', configured: '', drawn: '', now, on: false }).end('spawned'), existsSync(evidencePath(S, 'EV-5'))], [false, false]);
const U = scratch('mre-ro-');
writeFileSync(join(U, 'workers'), 'a file where the directory should be');
t('AC4 a sink that cannot be written records nothing and does not throw', launchAttempt(U, { key: 'EV-6' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned'), false);
const R = scratch('mre-ro2-');
mkdirSync(join(R, 'workers'));
chmodSync(join(R, 'workers'), 0o500);
t('AC4 nor does a read-only one', launchAttempt(R, { key: 'EV-7' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned'), false);
chmodSync(join(R, 'workers'), 0o700);
writeFileSync(evidencePath(S, 'EV-8'), 'x'.repeat((1 << 20) - 10));
t('AC4 a file at its size bound takes no more', launchAttempt(S, { key: 'EV-8' }, { kind: 'fresh', configured: '', drawn: '', now }).end('spawned'), false);

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
