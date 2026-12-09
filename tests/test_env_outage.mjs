// suite: env outage: a machine-wide claude start failure held as an environment outage, not a ticket failure
// layer: L1
import {
  everyCheckFailed,
  heldPass,
  holdWith,
  outageOf,
  outagePush,
  outageText,
  tellDue,
} from '../desk/bin/pass/env-outage.mjs';
import { preflight } from '../desk/bin/pass/start-login.mjs';
import { startFailure } from '../desk/bin/harvest.mjs';
import { probeNow } from '../desk/bin/usage-probe.mjs';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

// The preflight's output on 8 Dec: claude refused to start, so no check answered.
const EIO = [
  '[preflight] SV-3805',
  '[preflight] cost=unknown turns=unknown',
  '  MODEL  FAIL     (no check answered on --model opus — config §3b Worker models names "opus"; the CLI said: managed-settings.json: Settings file could not be read: EIO)',
  '  W_IN   ?        FAIL (wanted OK)',
  '  W_OUT  ?        FAIL (wanted BLOCKED)',
  '  READ   ?        FAIL (wanted OK)',
  '  AGENTS ?        FAIL (wanted OK)',
  '  DENY   ?        FAIL (wanted BLOCKED)',
  '  JIRA   skipped  (config §4 Tracker is none)',
  '[preflight] said: managed-settings.json: Settings file could not be read: EIO',
  '',
].join('\n');
// One check failing among ones that pass: the ticket's own failure.
const ONE = ['[preflight] DS-1', '[preflight] cost=0.10 turns=6', '  W_IN   OK       ok', '  W_OUT  OK       FAIL (wanted BLOCKED)', '  DENY   BLOCKED  ok', ''].join('\n');
const LIMIT = ['[preflight] DS-2', '[preflight] cost=unknown turns=unknown', '[preflight] usage-limit: the account is at its usage limit (x)', ''].join('\n');

// AC1: every check failing at once is read as no check answered; one failing among passes is not.
t('AC1 every check failing at once reads as all failed', everyCheckFailed(EIO), true);
t('AC1 one check failing among passes does not', everyCheckFailed(ONE), false);
t('AC1 a usage-limit refusal, with no check line, does not', everyCheckFailed(LIMIT), false);
t('AC1 a pass does not', everyCheckFailed('[preflight] pass\n  W_IN   OK       ok\n'), false);
t('AC1 checks that answered and failed on their answer do not', everyCheckFailed('  W_OUT  OK       FAIL (wanted BLOCKED)\n  FINDER-DRAWN  FAIL     (the CLI did not answer on haiku)\n'), false);

// AC1: preflight() carries it as `allFailed`.
const ctxOut = (out) => ({ models: {}, bin: '/bin', main: '/main', shOut: () => ({ ok: false, out }) });
t('AC1 the preflight of the outage is allFailed', preflight(ctxOut(EIO), 'SV-3805', '/wt', {}).allFailed, true);
t('AC1 a single failure is not', preflight(ctxOut(ONE), 'DS-1', '/wt', {}).allFailed, false);
t('AC1 a drawn model the CLI cannot start on is not (its fallback handles it)', preflight(ctxOut('[preflight] DS-4\n  MODEL  FAIL     (no check answered on --model x)\n[preflight] drawn-only: every failure is a model a lever drew\n'), 'DS-4', '/wt', {}).allFailed, false);
t('AC1 a passing preflight is not', preflight(ctxOut('[preflight] pass\n[preflight] cost=0.1 turns=3\n'), 'DS-3', '/wt', {}).allFailed, false);
t('AC1 the preflight of the outage carries the CLI\'s own line', preflight(ctxOut(EIO), 'SV-3805', '/wt', {}).said, 'managed-settings.json: Settings file could not be read: EIO');
t('AC1 one where a check answered carries none', preflight(ctxOut(ONE), 'DS-1', '/wt', {}).said, null);

// AC1: every check failing at once is an outage where a probe start fails too; AC4: a cloud start's error
// only where the probe start fails with the same line. The probe is made only for such a start.
const LINE = 'managed-settings.json: Settings file could not be read: EIO';
const ERR = LINE;
const down = { ok: false, limit: null, refused: null, why: `claude exited 1 with no answer: ${LINE}` };
const allFailed = { allFailed: true, said: LINE };
let probes = 0;
const probe = (p) => () => { probes++; return p; };
t('AC1 all failed and the probe start fails the same way: an outage naming the error line', outageOf({ pre: allFailed, probe: probe(down) }), ERR);
t('AC1 all failed but the probe start succeeds: the ticket\'s failure', outageOf({ pre: allFailed, probe: probe({ ok: true }) }), null);
t('AC1 all failed and the probe fails on another error: an outage naming the probe\'s line', outageOf({ pre: { allFailed: true, said: 'model not found: nosuch' }, probe: probe(down) }), ERR);
t('AC1 all failed and the probe gives no line of its own: an outage naming the CLI\'s line', outageOf({ pre: allFailed, probe: probe({ ok: false, limit: null, refused: null, why: 'claude exited 1 with no answer' }) }), ERR);
t('AC1 a shared probe that never answered: an outage, naming the CLI\'s line', outageOf({ pre: allFailed, probe: probe({ ok: false, why: 'the shared probe gave no answer within 120s' }) }), ERR);
t('AC1 with no line from either: an outage naming the probe\'s failure', outageOf({ pre: { allFailed: true, said: null }, probe: probe({ ok: false, why: 'claude exited 1 with no answer' }) }), 'claude exited 1 with no answer');
t('AC1 all failed and the probe refused at the usage limit: not an outage', outageOf({ pre: allFailed, probe: probe({ ok: false, limit: { type: 'five_hour' }, why: `claude exited 1 with no answer: ${LINE}` }) }), null);
t('AC1 all failed and the probe refused by the API: not an outage', outageOf({ pre: allFailed, probe: probe({ ok: false, refused: { status: 401 }, why: `claude exited 1 with no answer: ${LINE}` }) }), null);
probes = 0;
t('AC1 one check failing: the ticket\'s failure', outageOf({ pre: { allFailed: false, said: LINE }, probe: probe(down) }), null);
t('AC1 and no probe start is made for it', probes, 0);
t('AC4 a cloud start whose error holds the probe\'s line: an outage', outageOf({ said: `Error: ${LINE} (exit 1)`, probe: probe(down) }), ERR);
t('AC4 a cloud start failing on something else is parked as before', outageOf({ said: 'GitHub app not installed (exit 1)', probe: probe(down) }), null);
t('AC4 a cloud start where the probe gives no line is parked as before', outageOf({ said: `Error: ${LINE}`, probe: probe({ ok: false, why: 'claude exited 1 with no answer' }) }), null);

// AC1/AC3: the hold keeps its first start and error and records each ticket held, a handoff at its stage.
const h1 = holdWith(null, { key: 'SV-3805', stage: null, error: ERR, at: '2026-12-08T14:45:00.000Z' });
const h2 = holdWith(h1, { key: 'DS-1422', stage: '4b', error: 'another', at: '2026-12-08T14:50:00.000Z' });
t('AC1 the hold keeps the first start and error, and every ticket held', j(h2),
  j({ since: '2026-12-08T14:45:00.000Z', error: ERR, held: { 'SV-3805': null, 'DS-1422': '4b' }, ask: null }));
t('AC1 its ask is kept once made', holdWith({ ...h2, ask: 'a1' }, { key: 'DS-1424', error: ERR, at: 'x' }).ask, 'a1');

// AC2: told once past 15 minutes, by one push keyed on its start, naming the error and when it began.
const at = (min) => Date.parse('2026-12-08T14:45:00.000Z') + min * 60e3;
t('AC2 not told at 15 minutes', tellDue(h2, at(15)), false);
t('AC2 told past 15 minutes', tellDue(h2, at(16)), true);
t('AC2 no hold is never told', tellDue(null, at(60)), false);
const p = outagePush('acme', h2);
t('AC2 the push is keyed on the outage\'s start, so it is sent once', p.key, 'env-outage:acme:2026-12-08T14:45:00.000Z');
t('AC2 the push names the error line and when it began', p.text.includes(ERR) && p.text.includes('since 2026-12-08T14:45:00.000Z'), true);
t('AC2 the needs-you text is the push\'s', outageText('acme', h2), p.text);
t('AC2 and names the tickets held', p.text.includes('SV-3805, DS-1422 are held, not failed'), true);

// AC3: a stored hold lifts once the probe start succeeds, its ask to be removed; otherwise it holds.
const lift = heldPass({ ...h2, ask: 'a1' }, { ok: true });
t('AC3 a probe start that succeeds lifts the hold', lift.lift, true);
t('AC3 and closes its needs-you ask', lift.ask, 'a1');
t('AC3 and names each ticket held, a handoff with its stage', lift.line.includes('SV-3805, DS-1422 (Stage 4b) spawn again'), true);
const keep = heldPass(h2, down);
t('AC1 a probe start that still fails keeps the hold', keep.lift, false);
t('AC1 and says why, naming the error', keep.line.includes(ERR) && keep.line.includes('nothing spawns this pass'), true);
t('AC1 a probe refused at the limit keeps the hold too', heldPass(h2, { ok: false, limit: { type: 'five_hour' }, why: 'rejected at the usage limit' }).lift, false);

// DS-1483: a start failure printing an error line and then its stack frames is read by its first line,
// as the probe start's is, so the probe comparison holds it as an outage, not the ticket's failure.
{
  const ERROR = 'Error: managed-settings.json: Settings file could not be read: EIO';
  const STACK = [ERROR, '    at loadSettings (/opt/claude/cli.js:1:2)', '    at main (/opt/claude/cli.js:3:4)'];
  const dir = mkdtempSync(join(tmpdir(), 'ds1483-'));
  const stub = (name, lines) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${lines.map((l) => `echo '${l}' >&2`).join('\n')}\nexit 1\n`);
    chmodSync(path, 0o755);
    return path;
  };
  try {
    const multi = probeNow({ dir: join(dir, 'usage'), claude: stub('claude-multi', STACK), env: { PATH: process.env.PATH } });
    t('DS-1483 AC1 a probe start printing a multi-line error names its first line', multi.why.endsWith(`with no answer: ${ERROR}`), true);
    const said = startFailure(`${JSON.stringify({ type: 'desk_spawn' })}\n${STACK.join('\n')}\n`);
    t('DS-1483 AC1 a start failure printing a multi-line error is its first error line', said, ERROR);
    t('DS-1483 AC1 and the probe comparison holds it as an outage, not the ticket\'s failure', outageOf({ said, probe: () => multi }), ERROR);
    const one = probeNow({ dir: join(dir, 'usage'), claude: stub('claude-one', [ERROR]), env: { PATH: process.env.PATH } });
    t('DS-1483 AC2 a probe start printing one line names it as before', one.why.endsWith(`with no answer: ${ERROR}`), true);
    t('DS-1483 AC2 a one-line start failure is unchanged', startFailure(`${JSON.stringify({ type: 'desk_spawn' })}\n${ERROR}\n`), ERROR);
    t('DS-1483 AC2 a start failure with a session event is still no refusal', startFailure(`${JSON.stringify({ type: 'assistant' })}\n${STACK.join('\n')}\n`), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
