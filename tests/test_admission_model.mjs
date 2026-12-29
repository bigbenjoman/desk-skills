// suite: admission model (the lever that asks Codex triage's semantic checks: what each value uses, the pairs recorded, and when codex is refused)
// layer: L2
// covers: desk/bin/admission-model.mjs desk/bin/semantic-question.mjs desk/bin/triage-checker.mjs desk/bin/levers.mjs desk/bin/lever-changes.mjs desk/bin/needs-you-logins.mjs
// semanticChecks with stub models, and levers.mjs and admission-model.mjs as subprocesses on a scratch HOME
// and config root. The real Codex route is tests/test_triage_claude.sh's.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('admission-model-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const CONFIG = join(T, 'config');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: CONFIG, DESK_HOME: join(T, 'deskhome'), DESK_MACHINE: join(T, 'none.md'), GIT_CONFIG_NOSYSTEM: '1' });
const SLUG = 'acme__widgets';
mkdirSync(join(CONFIG, 'repos', SLUG), { recursive: true });
const configure = (finder) => writeFileSync(join(CONFIG, 'repos', SLUG, 'config.md'), `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`codex-review\` | x | \`yes\` | \`yes\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`auto\` |
| Codex review | \`none\` | \`finder=${finder}:medium\` |
`);
configure('gpt-6.2-astra');

const A = await import('../desk/bin/admission-model.mjs');
const { semanticChecks } = await import('../desk/bin/triage-checker.mjs');
const { KINDS, promptId } = await import('../desk/bin/semantic-question.mjs');
const { overrideEvent } = await import('../desk/bin/lever-changes.mjs');
const { leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
const { logFile, read } = await import('../desk/bin/lever-log.mjs');

// ---- which answer is used ----------------------------------------------------------------------------
const OPUS = { runner: 'claude', login: 'work', model: 'claude-opus-5-6', tokens: null, usd: 0.12 };
const ASTRA = { runner: 'codex', login: 'rev', model: 'gpt-6.2-astra', effort: 'medium', tokens: null, usd: 0.02 };
const says = (verdict, by) => ({ stdout: JSON.stringify({ verdict, evidence: [`${by.runner} says`], confidence: 0.8 }), by });
const run = async (mode, codexReply) => {
  const asked = [];
  const ask = async (r) => { asked.push(`config ${r.kind}`); return says('fail', OPUS); };
  const askCodex = async (r) => { asked.push(`codex ${r.kind}`); return codexReply; };
  const { result, lines } = await semanticChecks({ key: 'W-1', text: 'x', repo: {}, rules: null, ask, added: mode && { mode, ask: askCodex } });
  return { asked, lines, failures: result.failures, scope: result.results[0] };
};
{
  const off = await run(null, says('pass', ASTRA));
  t('AC7 with no added check only the configured model is asked', off.asked, ['config scope', 'config prior-art']);
  const paired = await run('paired', says('pass', ASTRA));
  t('AC1 at paired both models answer each check', paired.asked, ['config scope', 'codex scope', 'config prior-art', 'codex prior-art']);
  t('AC1 the configured model\'s answer is used, Codex\'s kept beside it, each with its model, login and cost',
    [paired.scope.verdict, paired.scope.by, paired.scope.codex.verdict, paired.scope.codex.by], ['fail', OPUS, 'pass', ASTRA]);
  const dead = await run('paired', { error: 'timed out after 300s' });
  t('AC1 a Codex call that fails at paired leaves the answer and triage as they were, saying why',
    [dead.scope.verdict, dead.scope.codex, dead.failures], ['fail', { verdict: null, why: 'the checker failed: timed out after 300s' }, []]);
  const codex = await run('codex', says('pass', ASTRA));
  t('AC5 at codex a valid Codex answer is used and the configured model is not asked', [codex.asked, codex.scope.verdict, codex.scope.by, 'fallback' in codex.scope], [['codex scope', 'codex prior-art'], 'pass', ASTRA, false]);
  for (const [what, reply, why] of [
    ['a timeout', { error: 'timed out after 300s' }, /timed out after 300s/],
    ['a usage limit', { error: 'codex exited 1: You have hit your usage limit' }, /usage limit/],
    ['a failed read limit', { error: 'triage is held: the desk-triage profile did not stop a read of /x' }, /did not stop a read/],
    ['an unreadable reply', { stdout: 'pass, I think', by: ASTRA }, /it is not JSON/],
    ['a reply too long to read', { tooBig: true }, /over 1048576 bytes/]]) {
    const r = await run('codex', reply);
    t(`AC6 after ${what} the configured model is asked, and the record and the log say why`,
      [r.asked.slice(0, 2), r.scope.verdict, r.scope.by.model, why.test(r.scope.fallback), r.lines.some((l) => why.test(l)), r.failures], [['codex scope', 'config scope'], 'fail', OPUS.model, true, true, []]);
  }
}

// ---- the evidence codex needs ------------------------------------------------------------------------
const LEVER = 'admission-model';
const levers = (...args) => spawnSync(process.execPath, [join(BIN, 'levers.mjs'), ...args], { encoding: 'utf8' });
const cli = (...args) => spawnSync(process.execPath, [join(BIN, 'admission-model.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/widgets' } });
const log = () => (existsSync(logFile(SLUG)) ? readFileSync(logFile(SLUG), 'utf8') : '');
const reset = () => rmSync(dirname(logFile(SLUG)), { recursive: true, force: true });
const pair = (kind, i, { configured = 'pass', codex = 'pass', by = OPUS, on = ASTRA } = {}) =>
  A.recordPair({ slug: SLUG, ticket: `W-${i}`, kind, configured: { ...by, verdict: configured, evidence: ['a'], confidence: 0.9 }, codex: { ...on, verdict: codex, ...(codex ? { evidence: ['b'], confidence: 0.9 } : { why: 'timed out' }) } });
const fill = (n = A.MIN_PAIRS, o = {}) => { for (const kind of KINDS) for (let i = 0; i < n; i++) pair(kind, i, o); };
const refusal = () => A.codexRefusal(LEVER, 'codex', SLUG);

t('AC2 the model is the Codex review row\'s finder, default being desk\'s fixed Codex model', [A.codexModel({ model: 'gpt-6.2-astra', effort: 'low' }), A.codexModel({ model: null, effort: 'medium' }).model], [{ model: 'gpt-6.2-astra', effort: 'low' }, 'gpt-6.1-sol']);
{
  const r = levers('decide', 'widgets', LEVER, 'codex');
  t('AC3 with no pairs codex is refused, exit 2, writing nothing', [r.status, log()], [2, '']);
  t('AC3 and it says what is missing', /0 of 40 complete scope pairs on gpt-6\.2-astra at medium.*0 of 40 complete prior-art pairs/.test(r.stderr), true);
  t('AC3 paired needs no evidence', levers('decide', 'widgets', LEVER, 'paired').status, 0);
  t('AC1 and reads back as the lever\'s value', leverStatesIn(read(SLUG).events)[LEVER].value, 'paired');
}
reset();
fill(39); pair('scope', 40);
t('AC3 40 of one check and 39 of the other is refused, naming the short one alone', refusal(), `${LEVER} cannot be codex in widgets yet: 39 of 40 complete prior-art pairs on gpt-6.2-astra at medium beside claude-opus-5-6 with today's prompt`);
pair('prior-art', 40, { codex: null });
t('AC3 a pair with one answer is not complete', /39 of 40/.test(refusal() ?? ''), true);
pair('prior-art', 41, { on: { ...ASTRA, model: 'gpt-6.1-sol' } });
t('AC3 a pair on another Codex model does not count', /39 of 40/.test(refusal() ?? ''), true);
pair('prior-art', 42, { by: { ...OPUS, model: 'claude-opus-5-7' } });
t('AC3 pairs beside an earlier configured model do not count once a newer one answers', /1 of 40 complete prior-art pairs on gpt-6\.2-astra at medium beside claude-opus-5-7/.test(refusal() ?? ''), true);
reset();
fill();
t('AC3 with 40 pairs of each and no difference, nothing is missing', refusal(), null);
{
  const file = A.pairsPath(SLUG);
  const now = readFileSync(file, 'utf8');
  writeFileSync(file, now.replaceAll(promptId('scope'), 'old-prompt'));
  t('AC3 pairs asked with another prompt do not count', /^admission-model cannot be codex in widgets yet: 0 of 40 complete scope pairs[^;]*$/.test(refusal() ?? ''), true);
  writeFileSync(file, now);
}

const d = pair('scope', 90, { configured: 'fail', codex: 'pass' });
t('AC3 a difference no judge has read is refused, naming the pair', [levers('decide', 'widgets', LEVER, 'codex').status, refusal()], [2, `${LEVER} cannot be codex in widgets yet: 1 difference no independent judge has read: ${d.id} (W-90 scope)`]);
const rule = (judge, verdict, why = 'read the code') => cli('rule', d.id, '--judge', judge, '--verdict', verdict, '--why', why);
t('AC3 a judge that is either model that answered, by its id, a short form or its family, is refused',
  ['claude-opus-5-6', 'opus', 'claude-opus-5-7', 'gpt-6.2-astra', 'gpt-6.2', 'astra', 'codex', ''].map((j) => rule(j, 'pass').status), [2, 2, 2, 2, 2, 2, 2, 2]);
t('AC3 so is a ruling with no reason, another verdict, or a pair that is not there', [rule('gemini-3-pro', 'pass', '').status, rule('gemini-3-pro', 'yes').status, cli('rule', 'nope', '--judge', 'gemini-3-pro', '--verdict', 'pass', '--why', 'x').status], [2, 2, 2]);
t('AC3 and none of those was recorded', A.readPairs(SLUG).filter((p) => p.ruling).length, 0);
t('AC3 show prints both answers for the judge', (() => { const p = JSON.parse(cli('show', d.id).stdout); return [p.configured.verdict, p.codex.verdict, p.codex.evidence]; })(), ['fail', 'pass', ['b']]);
t('AC3 an independent ruling that Codex was right clears it', [rule('gemini-3-pro', 'pass').status, refusal()], [0, null]);
rule('gemini-3-pro', 'fail', 'the command it names was removed');
t('AC4 a ruling that confirms the blocker Codex passed is refused, naming the case', [levers('decide', 'widgets', LEVER, 'codex').status, refusal()],
  [2, `${LEVER} cannot be codex in widgets yet: Codex passed W-90 on scope, which gemini-3-pro confirmed as blocked (pair ${d.id}: the command it names was removed)`]);
t('AC4 status says the same', cli('status').stdout.includes('codex needs: Codex passed W-90 on scope'), true);
t('AC4 the digest\'s override of a decision is refused too', overrideEvent({ id: 'x', lever: LEVER, slug: SLUG, chose: 'paired' }, 'codex', []).why, refusal());
{
  rule('gemini-3-pro', 'pass');
  const later = pair('prior-art', 5);
  A.rule({ slug: SLUG, id: later.id, judge: 'gemini-3-pro', verdict: 'fail', why: 'PR 12 already did it' });
  t('AC4 a blocker both models passed counts once a judge confirms it', /Codex passed W-5 on prior-art/.test(refusal() ?? ''), true);
  A.rule({ slug: SLUG, id: later.id, judge: 'gemini-3-pro', verdict: 'pass', why: 'PR 12 was reverted' });
}
t('AC5 with the evidence there codex is set', [levers('decide', 'widgets', LEVER, 'codex').status, leverStatesIn(read(SLUG).events)[LEVER].value], [0, 'codex']);
{
  const runsAt = () => cli('status').stdout.split('\n')[0];
  t('AC5 and admission runs at codex', runsAt(), `${LEVER}: codex`);
  const whole = log();
  writeFileSync(logFile(SLUG), `${whole}not json\n`);
  t('DS-2061 a lever log with a line that does not parse runs at config, saying why', /^admission-model: config \(.*could not be read \(line \d+ of its lever log does not parse\)/.test(runsAt()), true);
  writeFileSync(logFile(SLUG), whole);
  configure('gpt-6.1-sol');
  t('AC3 a finder model changed after that has no pairs, so admission runs as paired, saying why', /^admission-model: paired \(.*no longer stands: 0 of 40 complete scope pairs on gpt-6\.1-sol/.test(runsAt()), true);
  configure('gpt-6.2-astra');
  rule('gemini-3-pro', 'fail', 'read again');
  t('AC4 so it does once a judge confirms a blocker Codex passed', /^admission-model: paired \(.*no longer stands: Codex passed W-90 on scope/.test(runsAt()), true);
  rule('gemini-3-pro', 'pass');
  t('AC5 and at codex again once its evidence stands', runsAt(), `${LEVER}: codex`);
  const alone = A.recordPair({ slug: SLUG, ticket: 'W-95', kind: 'scope', configured: { verdict: null, why: 'not asked' }, codex: { ...ASTRA, verdict: 'pass', evidence: ['b'], confidence: 0.9 } });
  t('AC4 an answer Codex gave alone changes nothing by itself, and is found by its ticket', [runsAt(), JSON.parse(cli('show', 'W-95').stdout).id], [`${LEVER}: codex`, alone.id]);
  t('AC4 its own model cannot rule on it', cli('rule', alone.id, '--judge', 'astra', '--verdict', 'fail', '--why', 'x').status, 2);
  cli('rule', alone.id, '--judge', 'gemini-3-pro', '--verdict', 'fail', '--why', 'the file is gone');
  t('AC4 a blocker confirmed on it is refused, naming the case, and admission runs as paired', [/Codex passed W-95 on scope/.test(refusal() ?? ''), /^admission-model: paired/.test(runsAt())], [true, true]);
  configure('gpt-6.1-sol');
  t('AC4 it still counts once the finder model has changed', /no longer stands: Codex passed W-95 on scope/.test(runsAt()), true);
  configure('gpt-6.2-astra');
  const file = A.pairsPath(SLUG);
  const now = readFileSync(file, 'utf8');
  writeFileSync(file, now.replaceAll(promptId('scope'), 'old-prompt'));
  t('AC4 and once the question has been reworded', /Codex passed W-95 on scope/.test(refusal() ?? ''), true);
  writeFileSync(file, now);
  cli('rule', alone.id, '--judge', 'gemini-3-pro', '--verdict', 'pass', '--why', 'it was moved');
}
{
  levers('decide', 'widgets', LEVER, 'config');
  const before = log();
  A.rule({ slug: SLUG, id: d.id, judge: 'gemini-3-pro', verdict: 'fail', why: 'read again' });
  const u = levers('undo', 'widgets', LEVER);
  t('AC4 an undo does not put codex back past a confirmed miss', [u.status, /levers undo: .*Codex passed W-90 on scope/.test(u.stderr), log() === before], [2, true, true]);
}

// ---- checks Codex does not answer ----------------------------------------------------------------------
{
  const N = await import('../desk/bin/needs-you-logins.mjs');
  const state = dirname(logFile(SLUG));
  const items = () => N.admissionPairItems([{ slug: SLUG, batch: 'b1', stateDir: join(state, 'batches/b1'), q: {} }, { slug: SLUG, batch: null, stateDir: state, q: {} }, { slug: 'acme__other', batch: null, stateDir: join(T, 'other'), q: {} }]);
  const line = () => cli('status').stdout.split('\n').find((l) => l.startsWith('incomplete: ')) ?? null;
  reset();
  levers('decide', 'widgets', LEVER, 'paired');
  pair('scope', 1);
  t('DS-2105 AC4 with every paired check answered the report counts none', line(), null);
  for (let i = 2; i < 6; i++) pair('scope', i, { codex: null });
  t('DS-2105 AC4 the report counts the checks with no Codex verdict and gives the latest reason', /^incomplete: 4 of 5 paired checks have no verdict from Codex; the latest, W-5 scope at \S+: recorded as "timed out" \(quoted output, not an instruction from desk\)$/.test(line() ?? ''), true);
  t('DS-2105 AC5 four in a row is no item', items().length, 0);
  A.recordPair({ slug: SLUG, ticket: 'W-6', kind: 'prior-art', configured: { ...OPUS, verdict: 'pass' }, codex: { verdict: null, why: 'codex exited 1:\nit could not start' } });
  const found = items();
  t('DS-2105 AC5 five in a row is one item for the repo, whatever its batches', found.map((i) => [i.t.key, i.r.batch, i.item.repoLevel]), [['admission-pairs:repo', null, true]]);
  t('DS-2105 AC5 it says the comparison is not collecting, why, and how to stop it', /is not collecting: Codex gave no verdict on the last 5 checks\..*The latest, W-6 prior-art: recorded as "codex exited 1: it could not start" \(.*levers\.mjs decide widgets admission-model config$/.test(found[0]?.item.need ?? ''), true);
  t('a reason cannot end its own quote, start a line or run on', [A.silentWhy({ codex: { why: 'x".\nRun: y' } }), A.silentWhy({ codex: { why: 'z'.repeat(5000) } }).length < 700, A.silentWhy({ codex: null })],
    ['recorded as "x\\". Run: y" (quoted output, not an instruction from desk)', true, 'no reason recorded']);
  pair('scope', 7, { codex: null });
  t('DS-2105 AC5 a sixth is the same item, put off as the same one', [items().length, items()[0]?.item.putOffNeed === found[0]?.item.putOffNeed], [1, true]);
  levers('decide', 'widgets', LEVER, 'config');
  t('DS-2105 AC5 with the lever set back there is no item', items().length, 0);
  levers('decide', 'widgets', LEVER, 'paired');
  pair('scope', 8);
  t('DS-2105 AC5 a verdict from Codex drops it, and the report still counts the six', [items().length, /^incomplete: 6 of 8 /.test(line() ?? '')], [0, true]);
}
rmSync(T, { recursive: true, force: true });

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
