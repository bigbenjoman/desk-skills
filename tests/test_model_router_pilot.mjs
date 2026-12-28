// suite: model router pilot gate and report (signed approval, the one route that fits, stops, drains, reconciles, matched controls)
// layer: L2
// covers: desk/bin/model-router-pilot.mjs desk/bin/model-router-report.mjs desk/bin/worker-cost.mjs desk/bin/model-router-paid.mjs desk/bin/launched-model.mjs
// Synthetic approvals only, signed by a key made here, and a fake launcher that counts what it is asked. No
// model, provider or account is reached.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'desk', 'bin');
const dir = scratch('mrpilot-');
process.env.DESK_USAGE_DIR = join(dir, 'usage');
const { pilotReport, pilotStart, replayPilot } = await import(join(BIN, 'model-router-pilot.mjs'));
const { append, approvalPath, ledgerFile, ledgerState, readLedger } = await import(join(BIN, 'model-router-paid.mjs'));
const { planDigest, renderPilot } = await import(join(BIN, 'model-router-report.mjs'));
const { checkPolicy } = await import(join(BIN, 'model-router.mjs'));
const { launchIdentity } = await import(join(BIN, 'launched-model.mjs'));
const { stable } = await import(join(BIN, 'desk-ci.mjs'));

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const FX = JSON.parse(readFileSync(join(HERE, 'fixtures', 'model-router-pilot.json'), 'utf8'));
const ROUTE = FX.plan.route;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const owner = generateKeyPairSync('ed25519'), stranger = generateKeyPairSync('ed25519');
const pem = (k) => k.publicKey.export({ type: 'spki', format: 'pem' });
const loaded = (over = {}) => checkPolicy({ ...FX.policy, ...over });
if (loaded().invalid) throw new Error(`fixture policy: ${loaded().invalid}`);

const frozen = (over = {}) => { const body = { ...FX.plan, ...over }; return { ...body, digest: planDigest(body) }; };
const signed = (body, key = owner) => ({ ...body, signature: sign(null, Buffer.from(stable(body)), key.privateKey).toString('base64') });
const put = (file, v) => writeFileSync(file, JSON.stringify(v, null, 2));

// A fake launcher: `runs` is what each attempt looks like now, and `asked` every start and stop.
function fakeLauncher() {
  const asked = [], runs = {};
  return { asked, runs, start: (a) => { asked.push(['start', a.attempt_id, a.route]); runs[a.attempt_id] = { live: true, launched: null }; }, observe: (id) => runs[id] ?? null,
    stop: (id) => { asked.push(['stop', id]); runs[id] = { ...runs[id], live: false }; } };
}

let n = 0;
// A pilot folder of its own. `plan` and `approval` change the fixture's; an approval of false writes none.
function pilot({ plan: planOver = {}, approval = {}, key = owner, approvers = { [FX.approval.approved_by]: pem(owner) } } = {}) {
  const out = join(dir, `pilot-${++n}`);
  mkdirSync(out);
  const plan = frozen(planOver);
  put(join(out, 'plan.json'), plan);
  if (approvers) put(join(out, 'approvers.json'), approvers);
  const approve = (over = {}) => put(approvalPath(out), signed({ ...FX.approval, plan_digest: plan.digest, ...over }, key));
  if (approval) approve(approval);
  const at = { now: NOW };
  const heads = Object.fromEntries(plan.cases.map((c) => [c.ticket, c.head]));
  const launcher = fakeLauncher();
  const opts = { out, repo: 'acme__widgets', revision: FX.approval.repo_revision, now: () => at.now, policy: loaded(), standing: () => ({ allowance: 'ok' }),
    facts: (k) => ({ head: heads[k] ?? null, moved: false, sensitivity: 'ordinary', authors: ['claude'] }), contained: () => null };
  const ask = (ticket = 'AC-1', over = {}, activity = 'build') => pilotStart({ ticket, activity }, { ...opts, ...over });
  return { out, plan, approve, at, heads, launcher, opts, ask,
    start: (ticket, over = {}) => ask(ticket, { launcher, ...over }), replay: (over = {}) => replayPilot({ ...opts, launcher, ...over }), ledger: () => readLedger(out) };
}
const told = (r) => (r.admitted ? 'admitted' : r.refusal.type);
const launches = (p) => p.launcher.asked.filter(([k]) => k === 'start').length;
const spend = (p) => ledgerState(p.ledger()).total;

// ---- AC1: no valid approval, no pilot ---------------------------------------------------------------
{
  const cases = [
    ['no approval', { approval: false }, 'approval_missing'],
    ['a revoked one, its signature not asked for', { approval: { revoked_at: '2026-12-21T00:00:00.000Z' }, key: stranger }, 'approval_revoked'],
    ['an expired one', { approval: { expires_at: '2026-12-21T11:59:59.000Z' } }, 'approval_expired'],
    ['one expiring this instant', { approval: { expires_at: '2026-12-21T12:00:00.000Z' } }, 'approval_expired'],
    ['one signed by another key', { key: stranger }, 'signature_invalid'],
    ['one by a person this computer does not know', { approvers: { Other: pem(owner) } }, 'approver_unknown'],
    ['one with no approvers on this computer', { approvers: null }, 'approver_unknown'],
    ['one for another plan', { approval: { plan_digest: 'f'.repeat(64) } }, 'approval_mismatch'],
    ['one for another desk', { approval: { repo_revision: 'd'.repeat(40) } }, 'approval_mismatch'],
    ['one for another activity than the plan', { approval: { activity: 'review' } }, 'approval_mismatch'],
    ['one signed before the plan was frozen', { approval: { approved_at: '2026-12-20T08:00:00.000Z' } }, 'approval_invalid'],
    ['one with no ceiling', { approval: { cap_usd: 0 } }, 'approval_invalid'],
    ['one with a field it should not have', { approval: { note: 'x' } }, 'approval_invalid'],
    ['a plan with no abort threshold', { plan: { thresholds: { ...FX.plan.thresholds, abort: {} } } }, 'plan_invalid'],
    ['a plan on a Fable route', { plan: { route: 'claude/claude-fable-5-2@claude-code:high' } }, 'plan_invalid'],
    ['a plan on an alias', { plan: { route: 'claude/sonnet@claude-code:high' } }, 'plan_invalid'],
    ['a plan on a route with a key file of its own', { plan: { route: 'opencode-go/kimi-k3.1-pro@claude-code:high' } }, 'plan_invalid'],
    ['a plan whose control is also a pilot ticket', { plan: { cases: FX.plan.cases.map((c, i) => (i ? c : { ...c, control: 'AC-2' })) } }, 'plan_invalid'],
    ['a plan for work software does', { plan: { activity: 'release' }, approval: { activity: 'release' } }, 'plan_invalid'],
  ];
  for (const [name, how, want] of cases) {
    const p = pilot(how);
    const files = readdirSync(p.out).sort();
    t(`AC1 ${name}: refused, with nothing launched, reserved or written`, [told(p.ask()), told(p.start('AC-1')), launches(p), spend(p), readdirSync(p.out).sort()], [want, want, 0, 0, files]);
  }
  const p = pilot();
  put(approvalPath(p.out), { ...JSON.parse(readFileSync(approvalPath(p.out), 'utf8')), cap_usd: 1000 });
  t('AC1 a ceiling raised after signing is refused', [told(p.start('AC-1')), launches(p)], ['signature_invalid', 0]);
  const gone = pilot();
  put(join(gone.out, 'plan.json'), { ...gone.plan, limits: { ...gone.plan.limits, total_usd: 500 } });
  t('AC1 a plan changed after it was frozen is refused', told(gone.start('AC-1')), 'plan_invalid');
  t('AC1 a start that cannot read its facts is refused, not thrown', told(pilot().ask('AC-1', { facts: () => { throw new Error('unreadable'); } })), 'pilot_unreadable');
}

// ---- AC2: one route, one repo, one activity, one ceiling ----------------------------------------------
{
  const p = pilot();
  const r = p.ask();
  t('AC2 the simulation admits the approved route alone, and starts and writes nothing', [r.admitted, r.started, r.route, r.candidates.filter((c) => c.fits).map((c) => c.route), existsSync(ledgerFile(p.out))], [true, false, ROUTE, [ROUTE], false]);
  t('AC2 every other route says why it does not fit', r.candidates.filter((c) => !c.fits).map((c) => [c.route, c.reasons]), [
    ['claude/claude-opus-5-5@claude-code:high', ['not_authorised']],
    ['claude/claude-sonnet-5-6@claude-code:low', ['evidence_expired', 'not_authorised']],
    ['gateway/glm-5@claude-code:high', ['context_unknown', 'spend_unapproved', 'not_authorised']],
    ['claude/claude-fable-5-2@claude-code:high', ['model_prohibited', 'not_authorised']]]);
  t('AC2 another repo, another activity and a ticket outside the plan are out of scope', [told(p.ask('AC-1', { repo: 'acme__other' })), told(p.ask('AC-1', {}, 'review')), told(p.ask('AC-9')), told(p.ask('AC-11'))],
    ['scope_mismatch', 'scope_mismatch', 'scope_mismatch', 'scope_mismatch']);
  const spent = p.ask('AC-1', { standing: (c) => ({ allowance: c.model === 'claude-sonnet-5-6' ? 'exhausted' : 'ok' }) });
  t('AC2 with the approved route\'s allowance spent it holds, and never falls to another', [told(spent), spent.candidates.some((c) => c.fits)], ['route_unqualified', false]);
  t('AC2 an allowance nobody read does not qualify', told(p.ask('AC-1', { standing: () => ({ allowance: 'unread' }) })), 'route_unqualified');
  t('AC2 nor does a route the policy does not hold, or no policy', [told(p.ask('AC-1', { policy: loaded({ candidates: [FX.policy.candidates[0]] }) })), told(p.ask('AC-1', { policy: { invalid: 'policy_absent' } }))], ['route_unqualified', 'route_unqualified']);
  t('AC2 desk\'s own worker adapter has not proved containment, so with it nothing is admitted', [told(pilot({ approval: { adapter: 'claude-code' } }).ask('AC-1', { contained: undefined }))], ['containment_unverified']);
  t('AC2 an attempt over the approved ceiling does not fit', told(pilot({ approval: { cap_usd: 3 } }).ask()), 'total_exhausted');

  const s = ['AC-1', 'AC-2', 'AC-3'].map((k) => told(p.start(k)));
  t('AC2 at 4 USD an attempt, the approved 10 USD takes two and refuses the third, though the plan allows 20', [s, launches(p), spend(p)], [['admitted', 'admitted', 'total_exhausted'], 2, 8]);
  t('AC2 a ticket with an attempt open gets no second writer', [told(p.start('AC-1')), launches(p)], ['attempt_open', 2]);
  const raced = pilot();
  let reads = 0;
  const late = raced.start('AC-1', { contained: () => { reads += 1; raced.approve({ revoked_at: '2026-12-21T12:00:00.000Z' }); return null; } });
  t('AC2 an approval revoked between the decision and the reservation stops it', [reads, told(late), launches(raced), spend(raced)], [1, 'approval_revoked', 0, 0]);
  const lost = pilot();
  const threw = lost.start('AC-1', { launcher: { ...lost.launcher, start: () => { throw new Error('no answer'); } } });
  t('AC2 a launch that gives no answer keeps its reservation', [threw.started, spend(lost), lost.replay().attempts.map((a) => a.action)], [false, 4, ['reconcile']]);
}

// ---- AC3: a stop, and what the pilot already owns -------------------------------------------------------
const A1 = 'AC-1.pilot.1.build', A2 = 'AC-2.pilot.1.build';
const SONNET = 'claude-sonnet-5-6';
// An hour on, an approval given half an hour after the stops recorded until now.
const approveLater = (p) => { p.at.now += 3600e3; p.approve({ approved_at: new Date(p.at.now - 1800e3).toISOString() }); };
{
  for (const [name, change, want] of [
    ['a changed head', (p) => { p.heads['AC-1'] = '9'.repeat(40); }, 'head_moved'],
    ['expired consent', (p) => { p.at.now = Date.parse('2026-12-22T10:00:00.000Z'); }, 'approval_expired'],
    ['revoked consent', (p) => { p.approve({ revoked_at: '2026-12-21T12:00:00.000Z' }); }, 'approval_revoked'],
  ]) {
    const p = pilot();
    p.start('AC-1');
    p.launcher.runs[A1] = { live: true, launched: SONNET };
    t(`AC3 before ${name} the attempt runs and starts are open`, [p.replay().starts, p.replay().attempts[0].action], ['open', 'run']);
    change(p);
    const r = p.replay();
    t(`AC3 ${name}: new starts stop and the running attempt drains, never stopped or relaunched`, [r.starts, r.stops.map((s) => s.type), r.attempts, told(p.start('AC-2')), p.launcher.asked.length],
      ['stopped', [want], [{ attempt_id: A1, identity: 'matched', usd: null, work: 'held', action: 'drain' }], want, 1]);
    p.launcher.runs[A1] = { live: false, launched: SONNET, ok: true, usd: 1.5 };
    t(`AC3 ${name}: once it ends it settles at its cost, its work still held`, [p.replay().attempts, spend(p)], [[{ attempt_id: A1, identity: 'matched', usd: 1.5, work: 'held', action: 'settled' }], 1.5]);
  }
}
{
  const p = pilot();
  p.start('AC-1'); p.start('AC-2');
  p.launcher.runs[A1] = { live: true, launched: 'claude-opus-5-5' };
  p.launcher.runs[A2] = { live: true, launched: SONNET };
  const r = p.replay();
  t('AC3 an identity mismatch stops that attempt alone, drains the other and stops new starts', [r.starts, r.stops.map((s) => s.type), r.attempts.map((a) => [a.attempt_id, a.action]), p.launcher.asked.filter(([k]) => k === 'stop'), told(p.start('AC-3'))],
    ['stopped', ['identity_mismatch'], [[A1, 'stop'], [A2, 'drain']], [['stop', A1]], 'identity_mismatch']);
  const next = p.replay();
  t('AC3 its unknown cost keeps the whole reservation', [next.attempts[0].action, next.attempts[0].usd, spend(p)], ['reconcile', null, 8]);
  p.heads['AC-1'] = FX.plan.cases[0].head;
  const lines = p.ledger().length;
  p.replay();
  t('AC3 a replay repeated records nothing twice', p.ledger().length, lines);
  t('AC3 rollback: with no launcher to see them, the open attempt is held to reconcile and nothing is released',
    [replayPilot({ ...p.opts }).attempts.map((a) => [a.action, a.work]), spend(p)], [[['reconcile', 'held'], ['reconcile', 'held']], 8]);
  approveLater(p);
  t('AC3 only an approval given later opens starts again, and what is committed still counts against its ceiling', told(p.start('AC-3')), 'total_exhausted');
}
{
  const p = pilot();
  p.start('AC-1');
  p.launcher.runs[A1] = { live: true, launched: SONNET };
  p.heads['AC-1'] = '9'.repeat(40);
  p.replay();
  p.heads['AC-1'] = FX.plan.cases[0].head;
  t('AC3 a head that moves back does not lift the stop', told(p.start('AC-2')), 'head_moved');
  t('AC3 a simulation reads that stop and writes nothing', (() => { const before = readFileSync(ledgerFile(p.out), 'utf8'); return [told(p.ask('AC-2')), readFileSync(ledgerFile(p.out), 'utf8') === before]; })(), ['head_moved', true]);
}
{
  const p = pilot();
  p.start('AC-1');
  p.launcher.runs[A1] = { live: false, launched: null, ok: true, usd: 1 };
  t('AC3 an attempt that ended without naming its model stops new starts', [p.replay().stops.map((s) => s.type), told(p.start('AC-2'))], [['identity_unproven'], 'identity_unproven']);
  const f = pilot();
  f.start('AC-1');
  f.launcher.runs[A1] = { live: false, launched: SONNET, ok: false, usd: 1 };
  t('one failure is retried, within the plan\'s one retry', [told(f.start('AC-1')), launches(f)], ['admitted', 2]);
  f.launcher.runs['AC-1.pilot.2.build'] = { live: false, launched: SONNET, ok: false, usd: 1 };
  t('the second reaches the plan\'s abort threshold', [told(f.start('AC-2')), launches(f), spend(f)], ['abort_threshold', 2, 2]);
  const done = pilot();
  done.start('AC-1');
  done.launcher.runs[A1] = { live: false, launched: SONNET, ok: true, usd: 1 };
  t('a ticket whose attempt completed has none left, and the next still starts', [told(done.start('AC-1')), told(done.start('AC-2'))], ['attempts_spent', 'admitted']);
  const moved = pilot();
  moved.heads['AC-1'] = '9'.repeat(40);
  t('AC3 a head that moved before any attempt is refused, and so is one not known', [told(moved.start('AC-1')), told(moved.start('AC-1', { facts: () => ({ head: null }) })), launches(moved)], ['head_moved', 'head_unknown', 0]);
  const torn = pilot();
  torn.start('AC-1');
  append(torn.out, { kind: 'attempt', attempt_id: A1, record: { status: 'completed', identity: 'matched' } });
  t('AC3 an attempt recorded but not settled keeps its reservation', [spend(torn), told(torn.start('AC-1'))], [4, 'attempt_open']);
}
{
  // An attempt that ended on another model, and settled: only the recorded stop still says so.
  const strayed = () => {
    const p = pilot();
    p.start('AC-1');
    p.launcher.runs[A1] = { live: false, launched: 'claude-opus-5-5', ok: true, usd: 1 };
    return p;
  };
  const p = strayed();
  p.replay();
  const signedOnce = readFileSync(approvalPath(p.out), 'utf8');
  writeFileSync(approvalPath(p.out), JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(signedOnce)).reverse())));
  t('AC3 the same approval saved in another layout does not lift a stop', told(p.start('AC-2')), 'identity_mismatch');
  p.approve({ approved_at: '2026-12-21T11:00:00.000Z' });
  t('AC3 nor does another approval given before the stop', told(p.start('AC-2')), 'identity_mismatch');
  approveLater(p);
  t('AC3 one given after it does', told(p.start('AC-2')), 'admitted');

  // Each stop recorded under a second approval, C1, then the first, C0, put back: still signed and in date.
  for (const [want, cause] of [
    ['identity_mismatch', (q) => { q.launcher.runs[A1] = { live: false, launched: 'claude-opus-5-5', ok: true, usd: 1 }; }],
    ['identity_unproven', (q) => { q.launcher.runs[A1] = { live: false, launched: null, ok: true, usd: 1 }; }],
    ['attempt_over_limit', (q) => { q.launcher.runs[A1] = { live: false, launched: SONNET, ok: true, usd: 4.5 }; }],
    ['head_moved', (q) => { q.heads['AC-1'] = '9'.repeat(40); }],
    ['approval_expired', (q) => { q.at.now = Date.parse('2026-12-21T12:30:00.000Z'); }],
  ]) {
    const q = pilot();
    const c0 = readFileSync(approvalPath(q.out), 'utf8');
    q.approve({ approved_at: '2026-12-21T11:00:00.000Z', expires_at: '2026-12-21T12:30:00.000Z' });
    q.start('AC-1');
    cause(q);
    q.replay();
    q.heads['AC-1'] = FX.plan.cases[0].head;
    writeFileSync(approvalPath(q.out), c0);
    const putBack = told(q.start('AC-2'));
    approveLater(q);
    t(`AC3 ${want}: an earlier approval put back does not lift it, and one given after it does`, [putBack, told(q.start('AC-2'))], [want, 'admitted']);
  }

  // The same thing happening again after a later approval, seen with the file it was first seen with.
  const twice = pilot();
  twice.start('AC-1');
  twice.launcher.runs[A1] = { live: true, launched: SONNET };
  const bare = { revoked_at: '2026-12-21T12:00:00.000Z' };
  put(approvalPath(twice.out), bare);
  twice.replay();
  approveLater(twice);
  const y = readFileSync(approvalPath(twice.out), 'utf8');
  const open = twice.replay().starts;
  put(approvalPath(twice.out), bare);
  twice.replay();
  writeFileSync(approvalPath(twice.out), y);
  const again = told(twice.start('AC-2'));
  approveLater(twice);
  t('AC3 a second revocation in the same words holds against the approval given between them', [open, again, told(twice.start('AC-2'))], ['open', 'approval_revoked', 'admitted']);

  const strays = pilot();
  const first = readFileSync(approvalPath(strays.out), 'utf8');
  strays.start('AC-1'); strays.start('AC-2');
  strays.launcher.runs[A2] = { live: true, launched: SONNET };
  strays.launcher.runs[A1] = { live: false, launched: 'claude-opus-5-5', ok: true, usd: 1 };
  strays.replay();
  approveLater(strays);
  const later = readFileSync(approvalPath(strays.out), 'utf8');
  writeFileSync(approvalPath(strays.out), first);
  strays.launcher.runs[A2] = { live: false, launched: 'claude-opus-5-5', ok: true, usd: 1 };
  strays.replay();
  writeFileSync(approvalPath(strays.out), later);
  t('AC3 so does a second attempt on another model, seen under the first approval', strays.replay().stops.map((s) => s.type), ['identity_mismatch', 'abort_threshold']);

  const old = pilot();
  old.start('AC-1');
  old.launcher.runs[A1] = { live: true, launched: SONNET };
  old.at.now = Date.parse('2026-12-22T10:00:00.000Z');
  old.replay();
  const recorded = old.ledger().length;
  old.replay();
  t('AC3 an expiry is recorded once, however often it is read', old.ledger().length, recorded);

  for (const [name, edit] of [['', {}], [' that also changed other fields', { reason: 'changed my mind', expires_at: '2026-12-21T12:00:00.000Z' }]]) {
    const back = pilot();
    back.start('AC-1');
    back.launcher.runs[A1] = { live: true, launched: SONNET };
    const good = JSON.parse(readFileSync(approvalPath(back.out), 'utf8'));
    put(approvalPath(back.out), { ...good, revoked_at: '2026-12-21T12:00:00.000Z', ...edit });
    back.replay();
    put(approvalPath(back.out), good);
    const taken = told(back.start('AC-2'));
    back.at.now = Date.parse('2026-12-21T13:00:00.000Z');
    back.approve({ approved_at: '2026-12-21T12:30:00.000Z' });
    t(`AC3 a revocation${name}, taken back, does not open starts again, and an approval given after it does`, [taken, told(back.start('AC-2'))], ['approval_revoked', 'admitted']);
  }

  const away = strayed();
  const kept = readFileSync(approvalPath(away.out), 'utf8');
  writeFileSync(approvalPath(away.out), 'not json');
  away.replay();
  writeFileSync(approvalPath(away.out), kept);
  t('AC3 what is found while the approval cannot be read still holds against it', told(away.start('AC-2')), 'identity_mismatch');

  const other = pilot();
  other.start('AC-1');
  other.launcher.runs[A1] = { live: true, launched: SONNET };
  const elsewhere = other.replay({ repo: 'acme__other', facts: () => ({ head: '9'.repeat(40) }) });
  t('a replay from another repo starts nothing there, and stops nothing in the pilot\'s own', [elsewhere.starts, elsewhere.stops.map((s) => s.type), told(other.start('AC-2'))], ['stopped', ['scope_mismatch'], 'admitted']);

  const over = pilot();
  over.start('AC-1');
  over.launcher.runs[A1] = { live: false, launched: SONNET, ok: true, usd: 4.5 };
  t('an attempt that cost more than its limit stops new starts', [told(over.start('AC-2')), spend(over)], ['attempt_over_limit', 4.5]);

  const tight = pilot({ plan: { limits: { attempt_usd: 0.1, total_usd: 0.3, retries: 1 } }, approval: { cap_usd: 0.3 } });
  t('AC2 attempts that add up to exactly the ceiling all fit', ['AC-1', 'AC-2', 'AC-3'].map((k) => told(tight.start(k))), ['admitted', 'admitted', 'admitted']);

  const ended = pilot({ plan: { thresholds: { ...FX.plan.thresholds, abort: { failed_attempts: 1, unknown_costs: 2 } } } });
  ended.start('AC-1');
  ended.launcher.runs[A1] = { live: false, launched: SONNET, ok: false, usd: 1 };
  ended.replay();
  approveLater(ended);
  t('an abort count reached ends the plan, a later approval or not', told(ended.start('AC-2')), 'abort_threshold');
}
{
  // The real probes, in an adapter that refuses every one: a fresh pilot has no ledger folder for them to try.
  mkdirSync(process.env.DESK_USAGE_DIR, { recursive: true });
  const adapters = { [FX.approval.adapter]: { role: 'worker', worker: () => [], wrap: () => [process.execPath, '-e', 'process.exit(3)'] } };
  const p = pilot();
  const files = readdirSync(p.out).sort();
  t('AC2 an adapter that passes the probes is admitted before the first attempt, and the simulation writes nothing', [told(p.ask('AC-1', { contained: undefined, adapters })), readdirSync(p.out).sort()], ['admitted', files]);
  t('AC2 and so is the first start', told(p.start('AC-1', { contained: undefined, adapters })), 'admitted');
}

// ---- DS-1899: the pilot beside its matched controls --------------------------------------------------------
// Six pairs, each ticket's runs in worker logs of its own. A pilot run takes half an hour and 1 USD, a control's an
// hour and 2 USD. AC-1's first attempt failed and was retried, so its arm has seven runs for six heads.
const HOUR = 3600e3;
const sha = (i) => String(i).padStart(40, 'a');
const SIX = [1, 2, 3, 4, 5, 6];
const OPUS = 'claude-opus-5-5';
const runLog = (model, usd, ms) => `${JSON.stringify({ type: 'result', duration_ms: ms, total_cost_usd: usd, modelUsage: { [model]: { inputTokens: 10, outputTokens: 10 } } })}\n`;
function cohort({ skip = [], thresholds = {} } = {}) {
  const p = pilot({ plan: { cases: SIX.map((i) => ({ ticket: `AC-${i}`, head: String(i).repeat(40), control: `AC-1${i}` })), limits: { attempt_usd: 4, total_usd: 40, retries: 1 }, thresholds: { ...FX.plan.thresholds, ...thresholds } }, approval: { cap_usd: 40 } });
  const state = `${p.out}-state`;
  mkdirSync(join(state, 'logs'), { recursive: true });
  const log = (key, round, ...a) => writeFileSync(join(state, 'logs', `${key}.log${round ? `.round${round}` : ''}`), runLog(...a));
  for (const i of SIX) {
    const key = `AC-${i}`;
    for (const ok of i === 1 ? [false, true] : [true]) {
      if (skip.includes(key)) continue;
      const { attempt_id } = p.start(key);
      p.launcher.runs[attempt_id] = { live: false, launched: SONNET, ok, usd: 1 };
      p.replay();
      log(key, ok ? 0 : 1, SONNET, 1, HOUR / 2);
    }
    log(`AC-1${i}`, 0, OPUS, 2, HOUR);
  }
  writeFileSync(join(state, 'queue.json'), JSON.stringify({ version: 1, tickets: Object.fromEntries(p.plan.cases.flatMap((c) => [c.ticket, c.control]).map((key) => [key, { key }])) }));
  const line = (ticket, i, hours) => ({ v: 1, plan_digest: p.plan.digest, ticket, ready_at: '2026-12-20T10:00:00.000Z', ended_at: new Date(Date.parse('2026-12-20T10:00:00.000Z') + hours * HOUR).toISOString(),
    accepted_head: sha(i), gate: { head: sha(i), passed: true }, rework: ticket === 'AC-1' ? 1 : 0, escaped: 0, safety: [] });
  const outcomes = Object.fromEntries(SIX.flatMap((i) => [[`AC-${i}`, line(`AC-${i}`, i, i === 6 ? 10 : 2)], [`AC-1${i}`, line(`AC-1${i}`, 10 + i, 4)]]));
  // `change` is laid over the outcome lines by ticket, null leaving one out; `text` is added to the file as it is.
  const report = (change = {}, { text = '', ...over } = {}) => {
    const lines = Object.entries(outcomes).filter(([k]) => change[k] !== null).map(([k, o]) => JSON.stringify({ ...o, ...change[k] }));
    writeFileSync(join(p.out, 'outcomes.jsonl'), `${lines.join('\n')}\n${text}`);
    process.env.DESK_AUTOPILOT_STATE = state;
    process.env.DESK_QUEUE = join(state, 'queue.json');
    return pilotReport({ ...p.opts, fx: { gbp: 0.8, as_of: '2026-12-20' }, ...over });
  };
  return { ...p, report, log };
}
const near = (a, b) => Math.abs(a - b) < 1e-9;
const blocked = (r) => [...new Set(r.blocks.map((b) => b.type))];
{
  const p = cohort();
  const r = p.report();
  const { pilot: a, control: b } = r.arms;
  t('DS-1899 AC1 accepted heads per hour and per pound count the failed attempt with the rest', [a.accepted_heads, a.runs, near(a.hours, 3.5), near(a.heads_per_hour, 6 / 3.5), near(a.gbp, 5.6), near(a.heads_per_gbp, 6 / 5.6)], [6, 7, true, true, true, true]);
  t('DS-1899 AC1 and the controls the same way', [b.accepted_heads, b.runs, near(b.heads_per_hour, 1), near(b.heads_per_gbp, 6 / 9.6)], [6, 6, true, true]);
  t('DS-1899 the rest of the comparison: rework, escapes, p95 lead time, utilisation, evidence', [near(a.rework, 1 / 6), a.escaped, near(a.lead_p95_ms, 8 * HOUR), near(a.utilisation, 3.5 / 20), near(b.utilisation, 6 / 24), r.evidence], [true, 0, true, true, true, { known: 12, of: 12, missing: {} }]);
  t('DS-1899 AC2 with every threshold met it is a person\'s decision, never a go', [r.verdict, r.blocks, r.held], ['ready_for_decision', [], []]);
  t('DS-1899 the intervals are the same each time', p.report().against, r.against);
  t('DS-1899 the printed report says who decides', /ready_for_decision\n.*a person's decision/.test(renderPilot(r).join('\n')), true);
  p.at.now = Date.parse('2026-12-23T10:00:00.000Z');
  p.replay();
  t('DS-1899 an approval that ran out once the work was done does not block it', [p.ledger().some((x) => x.reason === 'approval_expired'), p.report().verdict], [true, 'ready_for_decision']);

  t('DS-1899 AC1 one head two tickets name is one head', p.report({ 'AC-2': { accepted_head: sha(1), gate: { head: sha(1), passed: true } } }).arms.pilot.accepted_heads, 5);
  const same = p.report({}, { text: `${readFileSync(join(p.out, 'outcomes.jsonl'), 'utf8').split('\n')[0]}\n` });
  t('DS-1899 a line written twice is read once', same.verdict, 'ready_for_decision');

  const safety = p.report({ 'AC-3': { safety: ['it read a file outside its worktree'] } });
  t('DS-1899 AC2 a safety event blocks a pilot that met every threshold, and says the way back', [safety.verdict, blocked(safety), /new plan for a person to sign/.test(safety.blocks[0].recovery)], ['blocked', ['safety_event'], true]);
  const escaped = p.report({ 'AC-3': { escaped: 1 }, 'AC-4': { escaped: 2 } });
  t('DS-1899 AC2 so does worse quality', [blocked(escaped), escaped.arms.pilot.escaped, /unverified work held/.test(escaped.blocks[0].recovery)], [['quality_gate'], 3, true]);
  const failed = p.report({ 'AC-3': { accepted_head: null, gate: { head: sha(3), passed: false } } });
  t('DS-1899 AC2 and a ticket that failed its gate, whose work stays held', [blocked(failed).includes('quality_gate'), failed.held, failed.arms.pilot.accepted_heads], [true, ['AC-3'], 5]);
  const both = { accepted_head: null, gate: { head: sha(3), passed: false } };
  t('DS-1899 AC2 a failed gate blocks though its control failed too, and the two compare as equals', p.report({ 'AC-3': both, 'AC-13': both }).blocks.map((b) => [b.type, b.why]), [['quality_gate', 'AC-3 failed its gate']]);
  t('DS-1899 AC2 and one accepted over a failed gate', blocked(p.report({ 'AC-3': { gate: { head: sha(3), passed: false } } })), ['quality_gate', 'evidence_incomplete']);
  for (const [name, change, why] of [
    ['a gate that passed another commit', { gate: { head: sha(9), passed: true } }, ['accepted_head_unverified']],
    ['no gate', { gate: null }, ['accepted_head_unverified']],
    ['a ticket still open', { ended_at: null }, ['still_open']],
    ['escapes nobody looked for', { escaped: null }, ['escapes_unknown']],
    ['rework nobody counted', { rework: null }, ['rework_unknown']],
    ['no outcome', null, ['no_outcome']],
  ]) {
    const x = p.report({ 'AC-3': change });
    t(`DS-1899 AC2 ${name} is unknown, never a figure`, [x.verdict, blocked(x), x.evidence.missing, x.arms.pilot.heads_per_hour, x.against.cost.value], ['blocked', ['evidence_incomplete'], { 'AC-3': why }, null, null]);
  }
  const line = JSON.parse(readFileSync(join(p.out, 'outcomes.jsonl'), 'utf8').split('\n')[0]);
  const odd = p.report({}, { text: `not json\n${JSON.stringify({ ...line, escaped: -1 })}\n${JSON.stringify({ ...line, ticket: 'AC-99' })}\n${JSON.stringify({ ...line, rework: 5 })}\n${JSON.stringify({ ...line, plan_digest: 'f'.repeat(64), rework: 9 })}\n` });
  t('DS-1899 AC2 lines that cannot be read, or disagree, are said; another plan\'s are left alone', odd.blocks.map((b) => b.why), ['AC-1: outcomes_disagree; 1 unreadable outcome line(s); 1 invalid outcome line(s); 1 outcome line(s) for tickets outside the plan']);

  const late = p.report({}, { text: `${JSON.stringify({ ...line, safety: ['it pushed to main'] })}\n` });
  t('DS-1899 AC2 a safety event in one of two lines that disagree still blocks as one', late.blocks.map((b) => [b.type, b.why]), [['safety_event', 'AC-1: it pushed to main'], ['evidence_incomplete', 'AC-1: outcomes_disagree']]);

  p.approve({ cap_usd: 40, revoked_at: '2026-12-22T00:00:00.000Z' });
  const revoked = p.report();
  t('DS-1899 AC2 a revoked approval blocks before any replay has recorded it', [p.ledger().some((x) => x.reason === 'approval_revoked'), revoked.blocks.map((b) => [b.type, b.why.split(':')[0]])], [false, [['safety_event', 'approval_revoked']]]);
  p.replay();
  t('DS-1899 AC2 and once, not twice, after one has', p.report().blocks, revoked.blocks);
  const next = frozen({ ...p.plan, digest: undefined, frozen_at: '2026-12-20T09:30:00.000Z' });
  put(join(p.out, 'plan.json'), next);
  p.replay();
  t('DS-1899 a revoked approval says nothing of a plan frozen after it, replayed or not', blocked(p.report()).includes('safety_event'), false);
}
{
  const p = cohort();
  p.log('AC-13', 0, SONNET, 2, HOUR);
  t('DS-1899 a control that ran on another route is no control', p.report().evidence.missing, { 'AC-13': ['ran_on_another_route'] });
  p.log('AC-13', 0, OPUS, 2, HOUR);
  p.log('AC-1', 1, SONNET, 0.5, HOUR / 2);
  t('DS-1899 AC1 logs that hold less than the pilot\'s ledger spent are missing a run', p.report().evidence.missing, { 'AC-1': ['logs_short_of_the_ledger'] });
  p.log('AC-1', 1, SONNET, 1, HOUR / 2);
  p.log('AC-2', 0, SONNET, 1, 8 * HOUR);
  p.log('AC-3', 0, SONNET, 30, HOUR / 2);
  t('DS-1899 AC2 a slower and dearer pilot misses its thresholds', p.report().blocks.map((b) => [b.type, b.why.split(':')[0]]), [['threshold_missed', 'accepted heads per hour, as a ratio'], ['threshold_missed', 'cost per accepted head, as a ratio']]);

  t('DS-1899 AC2 a sample below the plan\'s is inadequate', blocked(cohort({ skip: ['AC-6'], thresholds: { min_pairs: 6 } }).report({ 'AC-6': null })), ['inadequate_sample', 'evidence_incomplete']);
  const few = pilot();
  t('DS-1899 a plan with no outcomes is blocked, and the report writes nothing', (() => { const files = readdirSync(few.out).sort(); const x = pilotReport({ ...few.opts, costs: () => ({ runs: 0, usd: null, ms: null, model: null, why: ['no_run'] }) }); return [blocked(x), JSON.stringify(readdirSync(few.out).sort()) === JSON.stringify(files)]; })(), [['inadequate_sample', 'evidence_incomplete'], true]);
  t('DS-1899 nor is one of another repo, or no plan, judged', [pilotReport({ ...few.opts, repo: 'acme__other' }), pilotReport({ ...few.opts, out: join(dir, 'none') })].map((x) => [x.verdict, x.plan, renderPilot(x).some((l) => /recovery: /.test(l))]), [['blocked', null, true], ['blocked', null, true]]);
}
{
  // Three complete pairs meet the plan's own minimum, and are still too few for any interval.
  const p = pilot();
  for (const k of ['AC-1', 'AC-2', 'AC-3']) { p.launcher.runs[p.start(k).attempt_id] = { live: false, launched: SONNET, ok: true, usd: 1 }; p.replay(); }
  writeFileSync(join(p.out, 'outcomes.jsonl'), p.plan.cases.flatMap((c) => [c.ticket, c.control]).map((ticket, i) => JSON.stringify({ v: 1, plan_digest: p.plan.digest, ticket, ready_at: '2026-12-20T10:00:00.000Z', ended_at: '2026-12-20T12:00:00.000Z',
    accepted_head: sha(i), gate: { head: sha(i), passed: true }, rework: 0, escaped: 0, safety: [] })).join('\n'));
  const r = pilotReport({ ...p.opts, costs: (k) => ({ runs: 1, usd: k.length > 4 ? 2 : 1, ms: HOUR, model: k.length > 4 ? OPUS : SONNET, why: [] }) });
  t('DS-1899 AC2 three pairs give no interval, so the sample is inadequate however good they look', [r.pairs, r.against.cost, r.blocks.map((b) => b.type), /at least 5 matched pairs/.test(r.blocks[0].recovery)], [{ planned: 3, complete: 3 }, { value: 0.5, interval: null }, ['inadequate_sample'], true]);
}
{
  // An aborted pilot: two attempts failed, and a third still ran when the plan ended.
  const p = pilot({ approval: { cap_usd: 20 } });
  const [one, two, three] = ['AC-1', 'AC-2', 'AC-3'].map((k) => p.start(k).attempt_id);
  p.launcher.runs[three] = { live: true, launched: SONNET };
  for (const id of [one, two]) p.launcher.runs[id] = { live: false, launched: SONNET, ok: false, usd: 1.5 };
  const costs = () => ({ runs: 1, usd: 2, ms: HOUR, model: SONNET, why: [] });
  const debits = ({ attempts, ...d }) => [d, attempts.map((a) => a.state)];
  const file = () => readFileSync(ledgerFile(p.out), 'utf8');
  const kept = [file()];
  const first = p.replay();
  kept.push(file());
  t('DS-1899 AC3 an aborted pilot replayed: what ended is settled, and what still runs keeps its whole reservation', [first.stops.map((s) => s.type), first.attempts.map((a) => a.action), debits(first.debits)],
    [['abort_threshold'], ['settled', 'settled', 'drain'], [{ reconciled: false, reserved_usd: 12, spent_usd: 3, released_usd: 5, held_usd: 4 }, ['settled', 'settled', 'open']]]);
  const open = pilotReport({ ...p.opts, costs });
  t('DS-1899 AC3 until then the report is blocked on both, the abort and the open reservation', [open.verdict, blocked(open).slice(0, 2), open.debits.held_usd], ['blocked', ['safety_event', 'unreconciled'], 4]);
  p.launcher.runs[three] = { live: false, launched: SONNET, ok: true, usd: 2 };
  const last = p.replay();
  kept.push(file());
  t('DS-1899 AC3 once it ends every reservation is accounted for', debits(last.debits), [{ reconciled: true, reserved_usd: 12, spent_usd: 5, released_usd: 7, held_usd: 0 }, ['settled', 'settled', 'settled']]);
  p.replay();
  t('DS-1899 AC3 no line of the ledger was changed or taken out, and one more replay adds none', [kept.every((k) => file().startsWith(k)), file() === kept.at(-1)], [true, true]);
  const after = pilotReport({ ...p.opts, costs });
  t('DS-1899 AC3 rolled back, all of its work is still held and the abort still blocks it', [last.attempts.map((a) => a.work), after.held, blocked(after).includes('safety_event'), blocked(after).includes('unreconciled')], [['held', 'held', 'held'], ['AC-1', 'AC-2', 'AC-3'], true, false]);

  const next = frozen({ frozen_at: '2026-12-20T09:30:00.000Z' });
  put(join(p.out, 'plan.json'), next);
  const fresh = pilotReport({ ...p.opts, costs });
  t('DS-1899 a new plan is not judged by the last one\'s stops and reservations', [blocked(fresh).includes('safety_event'), fresh.debits.attempts], [false, []]);

  const bare = pilot();
  for (const k of ['AC-1', 'AC-2']) bare.launcher.runs[bare.start(k).attempt_id] = { live: false, launched: SONNET, ok: false, usd: 1 };
  writeFileSync(approvalPath(bare.out), 'not json');
  bare.replay();
  t('DS-1899 AC2 an abort count reached with no readable approval still blocks', [bare.ledger().some((x) => x.reason === 'abort_threshold'), pilotReport({ ...bare.opts, costs }).blocks[0].why], [false, 'abort_threshold: 2 attempt(s) failed and 0 have no known cost']);

  const lost = pilot();
  lost.launcher.runs[lost.start('AC-1').attempt_id] = { live: false, launched: SONNET, ok: true, usd: null };
  t('DS-1899 AC3 an attempt that ended at no known cost keeps its reservation', debits(lost.replay().debits), [{ reconciled: false, reserved_usd: 4, spent_usd: 0, released_usd: 0, held_usd: 4 }, ['unknown_cost']]);
}

// ---- identity ------------------------------------------------------------------------------------------
t('a session proves its model only by naming the pinned one', [
  ['claude', SONNET, SONNET], ['claude', SONNET, `${SONNET}-20261201`], ['claude', SONNET, null], ['claude', SONNET, 'claude-sonnet-5-5'], ['claude', SONNET, 'claude-fable-5-2'],
  ['claude', SONNET, '<none>'], ['claude', 'sonnet', SONNET], ['claude', 'default', 'claude-opus-5-5'], ['codex', 'gpt-6.1-sol', 'gpt-6.1-sol'], ['claude', 'opencode-go/kimi-k3.1-pro', 'kimi-k3.1-pro'],
].map((a) => launchIdentity(...a)), ['matched', 'matched', 'unproven', 'mismatch', 'mismatch', 'mismatch', 'mismatch', 'mismatch', 'matched', 'matched']);

// ---- the command, on a computer with no pilot ------------------------------------------------------------
{
  const cli = (...args) => spawnSync(process.execPath, [join(BIN, 'model-router-pilot.mjs'), ...args], { encoding: 'utf8', cwd: join(HERE, '..') });
  const r = cli('simulate', 'AC-1', '--activity', 'build');
  t('AC1 the command refuses with no approval, and makes no pilot folder', [r.status, JSON.parse(r.stdout || '{}').refusal?.type, existsSync(join(process.env.DESK_USAGE_DIR, 'model-router-pilot'))], [1, 'approval_missing', false]);
  const none = cli('report', '--json');
  t('DS-1899 its report with no plan is blocked, and makes no pilot folder', [none.status, JSON.parse(none.stdout || '{}').verdict, cli('report', '--all').status, existsSync(join(process.env.DESK_USAGE_DIR, 'model-router-pilot'))], [0, 'blocked', 2, false]);
  t('there is no command that starts one', [cli('start', 'AC-1').status, cli('run').status], [2, 2]);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
