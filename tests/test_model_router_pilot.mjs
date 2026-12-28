// suite: model router pilot gate (signed approval, the one route that fits, stops, drains and reconciles)
// layer: L2
// covers: desk/bin/model-router-pilot.mjs desk/bin/model-router-paid.mjs desk/bin/launched-model.mjs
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
const { pilotStart, replayPilot } = await import(join(BIN, 'model-router-pilot.mjs'));
const { append, approvalPath, ledgerFile, ledgerState, readLedger } = await import(join(BIN, 'model-router-paid.mjs'));
const { planDigest } = await import(join(BIN, 'model-router-report.mjs'));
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
  t('there is no command that starts one', [cli('start', 'AC-1').status, cli('run').status], [2, 2]);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
