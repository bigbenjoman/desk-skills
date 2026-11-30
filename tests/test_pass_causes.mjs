// suite: pass report causes: every waiting line names a cause from a closed list, which picks its list
// layer: L1
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES, PERSON_CAUSES, NOBODY_CAUSES, causedReport, listOf, yoursText, unknownFindings } from '../desk/bin/pass/causes.mjs';
import { decideReportLines } from '../desk/bin/pass/report.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const fresh = () => causedReport({ waiting: [], waits: [] });

// ---- AC1: the closed list
t('DS-1192 AC1 the list is closed: three person causes and seven nobody causes, each one whose',
  j([PERSON_CAUSES, NOBODY_CAUSES]), j([['step', 'answer', 'grant'], ['timer', 'slot', 'priority', 'test-lock', 'usage-reset', 'rerun', 'handoff']]));
t('DS-1192 AC1 the list cannot be added to at run time', Object.isFrozen(CAUSES), true);
{
  const r = fresh();
  r.say('slot', 'A-1: waits for a slot');
  t('DS-1192 AC1 a line said is kept with its cause and the list it went on', j(r.causes), j([{ list: 'waits', cause: 'slot', line: 'A-1: waits for a slot' }]));
}

// ---- AC2: a timer, slot, priority, test lock, usage reset, outage re-run or pending handoff waits on nobody
for (const c of NOBODY_CAUSES) {
  const r = fresh();
  r.say(c, `X-1: ${c}`);
  t(`DS-1192 AC2 a ${c} line is listed as waiting on nobody, never under WAITING ON YOU`, j([r.waiting, r.waits, r.unknownCauses]), j([[], [`X-1: ${c}`], []]));
}

// ---- AC3: a person step, an answer or a §3 grant is the person's
for (const c of PERSON_CAUSES) {
  const r = fresh();
  r.say(c, `X-1: ${c}`);
  t(`DS-1192 AC3 a ${c} line is listed under WAITING ON YOU`, j([r.waiting, r.waits]), j([[`X-1: ${c}`], []]));
}

// ---- AC4: a cause outside the list goes to the person, and is a desk finding naming it
{
  const r = fresh();
  r.say('lunch', 'X-1: waits on lunch');
  r.say('lunch', 'X-2: waits on lunch too');
  r.say(undefined, 'X-3: named no cause');
  t('DS-1192 AC4 a cause outside the list, or none, is listed under WAITING ON YOU', j([r.waiting, r.waits]), j([['X-1: waits on lunch', 'X-2: waits on lunch too', 'X-3: named no cause'], []]));
  const f = unknownFindings(r, '2026-11-30T00:00:00Z');
  t('DS-1192 AC4 one desk finding per unknown cause, each naming it', j(f.map((x) => [x.source, /"lunch"|null/.exec(x.what)?.[0]])), j([['pass', '"lunch"'], ['pass', 'null']]));
  t('DS-1192 AC4 the finding is the same on the next pass, so the log keeps it once', unknownFindings(r, '2026-12-01T00:00:00Z')[0].id, f[0].id);
  t('DS-1192 AC4 the line says its cause is not on the list', yoursText('lunch'), '(yours: its cause "lunch" is not on desk\'s list, so it is shown to you)');
  t('DS-1192 AC4 a known cause lists nothing to log', unknownFindings(fresh()).length, 0);
}

// ---- the report says why each WAITING ON YOU line is the person's
{
  const r = fresh();
  r.say('grant', 'G-1: config §3 pr-images is "ask"');
  r.say('timer', 'T-1: waits on its session');
  const acts = decideReportLines({ tickets: {}, now: 0, report: { ...r, advanced: [], parked: [], recovered: [], clears: [], inputs: [], putOff: [] }, drift: [], answerBin: 'answer.mjs', base: null, source: 'main',
    overrides: [], overridesSeen: [], reviewClash: null, reviewSeen: '', blocked: [], heldBack: [], resumeRows: [], register: { ok: true, entries: new Map() }, askedAgain: [] });
  const outs = acts.filter((a) => a.type === 'out').map((a) => a.line);
  t('DS-1192 each WAITING ON YOU line ends with why it is the person\'s, and a nobody line is listed apart', j(outs),
    j(['WAITING ON YOU:\n  G-1: config §3 pr-images is "ask" (yours: a config §3 row that is not yes)', 'waiting, nothing for you to do:\n  T-1: waits on its session']));
}

// ---- AC5: the pass's source puts no line on either list but through its cause
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const files = ['pass.mjs', ...readdirSync(join(BIN, 'pass')).filter((f) => f.endsWith('.mjs')).map((f) => join('pass', f))];
const src = Object.fromEntries(files.map((f) => [f, readFileSync(join(BIN, f), 'utf8')]));
const hits = (re) => Object.entries(src).flatMap(([f, s]) => s.split('\n').map((l, i) => [f, i + 1, l]).filter(([, , l]) => re.test(l)).map(([file, n]) => `${file}:${n}`));
t('DS-1192 AC5 nothing pushes onto report.waiting or report.waits directly, by name or by a computed list',
  j(hits(/report\.(waiting|waits)\.(push|unshift|splice)\(|report\[[^\]]*'(waiting|waits)'[^\]]*\]\.(push|unshift)\(/).filter((h) => !h.startsWith('pass/causes.mjs'))), '[]');
t('DS-1192 AC5 a report action on a list the phase names goes through the cause router for either waiting list',
  /const toReport = \(a\) => \(WAIT_LISTS\.includes\(a\.list\) \? report\.say\(a\.cause, a\.line\)/.test(src['pass.mjs']), true);
t('DS-1192 AC5 no phase says a waiting line through the list-only say()', j(hits(/\bsay\((?:[^,()]+, )?'(waiting|waits)'/)), '[]');
t('DS-1192 AC5 every waiting action written out by hand names a cause', j(hits(/list: '(waiting|waits)'/).filter((h) => !/cause/.test(src[h.split(':')[0]].split('\n')[Number(h.split(':')[1]) - 1]))), '[]');
{
  const named = Object.values(src).flatMap((s) => [...s.matchAll(/\b(?:sayWait|waitOn)\((?:[\w.?]+, )?'([a-z-]+)'/g)].map((m) => m[1]));
  t('DS-1192 AC5 the pass names causes where it says its waiting lines', named.length > 40, true);
  t('DS-1192 AC5 every cause the pass names is on the list', j([...new Set(named)].filter((c) => !Object.hasOwn(CAUSES, c))), '[]');
}
// A time-class cause pushed into the person list is exactly what the checks above catch: written out.
{
  const planted = 'if (x) report.waiting.push(`A-1: waits for the timer`);';
  t('DS-1192 AC5 a planted direct push of a timer line would fail the source check', /report\.(waiting|waits)\.(push|unshift|splice)\(/.test(planted), true);
  t('DS-1192 AC5 and said through its cause, a timer line never reaches the person', listOf('timer'), 'waits');
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
