// suite: pass report causes: every waiting line names a cause from a closed list, which picks its list
// layer: L1
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES, causedReport, listOf, reportAction, yoursText, unknownFindings } from '../desk/bin/pass/causes.mjs';
import { decideReportLines } from '../desk/bin/pass/report.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const fresh = () => causedReport({ waiting: [], waits: [] });
const PERSON_CAUSES = Object.keys(CAUSES).filter((c) => CAUSES[c].whose === 'person');
const NOBODY_CAUSES = Object.keys(CAUSES).filter((c) => CAUSES[c].whose === 'nobody');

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
  const other = fresh();
  other.say('lunch', 'Y-9: a different ticket says lunch first');
  t('DS-1192 AC4 and the same when another ticket\'s line says the cause first', unknownFindings(other, '2026-12-01T00:00:00Z')[0].id, f[0].id);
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
const hitsIn = (files, re) => Object.entries(files).flatMap(([f, s]) => s.split('\n').map((l, i) => [f, i + 1, l]).filter(([, , l]) => re.test(l)).map(([file, n]) => `${file}:${n}`));
const hits = (re) => hitsIn(src, re);
// A line put on either list other than by report.say: a push, by name or by a computed list, or the list
// taken into a name of its own (an alias or a destructure) where a push would not read as report's.
const BYPASS = /report\.(waiting|waits)\.(push|unshift|splice)\(|report\[[^\]]*'(waiting|waits)'[^\]]*\]\.(push|unshift|splice)\(|=\s*(?:s\.)?report\.(waiting|waits)\s*[;,)]|\{[^}]*\b(waiting|waits)\b[^}]*\}\s*=\s*(?:s\.)?report\b/;
const bypasses = (files) => hitsIn(files, BYPASS).filter((h) => !h.startsWith('pass/causes.mjs'));
t('DS-1192 AC5 nothing puts a line on report.waiting or report.waits but report.say', j(bypasses(src)), '[]');
t('DS-1192 AC5 every phase\'s report action goes through the cause router', /report: reportAction\(report\)/.test(src['pass.mjs']), true);
{
  const r = causedReport({ waiting: [], waits: [], done: [] });
  const on = reportAction(r);
  on({ type: 'report', list: 'waiting', cause: 'timer', line: 'A-1: a timer named on the person list' });
  on({ type: 'report', list: 'waits', cause: 'grant', line: 'A-2: a grant named on the nobody list' });
  on({ type: 'report', list: 'waiting', line: 'A-3: no cause' });
  on({ type: 'report', list: 'done', line: 'A-4: done' });
  t('DS-1192 AC5 the router puts a waiting action where its cause says, whatever list it names; one with no cause is the person\'s and unknown; any other list as named',
    j([r.waiting, r.waits, r.done, r.unknownCauses.length]), j([['A-2: a grant named on the nobody list', 'A-3: no cause'], ['A-1: a timer named on the person list'], ['A-4: done'], 1]));
}
t('DS-1192 AC5 no phase says a waiting line through the list-only say()', j(hits(/\bsay\((?:[^,()]+, )?'(waiting|waits)'/)), '[]');
t('DS-1192 AC5 every waiting action written out by hand names a cause', j(hits(/list: '(waiting|waits)'/).filter((h) => !/cause/.test(src[h.split(':')[0]].split('\n')[Number(h.split(':')[1]) - 1]))), '[]');
{
  const named = Object.values(src).flatMap((s) => [...s.matchAll(/\b(?:sayWait|waitOn)\((?:[\w.?]+, )?'([a-z-]+)'/g)].map((m) => m[1]));
  t('DS-1192 AC5 the pass names causes where it says its waiting lines', named.length > 40, true);
  t('DS-1192 AC5 every cause the pass names is on the list', j([...new Set(named)].filter((c) => !Object.hasOwn(CAUSES, c))), '[]');
}
// A failed read, copy or write that no pass retries is the person's step, not a re-run: the fixtures
// copy happens only at spawn or resume, the Decisions check is not run again for the handed-off
// session, and an abandoned cloud session's head is dropped once its new writer starts, so no later
// pass can put it on watch or record its late push again.
{
  // Every pass source, not pass.mjs alone: a phase moved into pass/ (local starts are in pass/start-local.mjs) keeps its causes.
  const causeOf = (re) => /sayWait\('([a-z-]+)'/.exec(Object.values(src).flatMap((s) => s.split('\n')).find((l) => re.test(l)) ?? '')?.[1] ?? null;
  t('DS-1192 a fixtures copy that throws is said as a step, since nothing copies them again',
    causeOf(/its fixtures could not be copied into/), 'step');
  t('DS-1192 an unread PR in the Decisions check is said as a step, since nothing compares them again',
    causeOf(/were not compared with its last review/), 'step');
  t('DS-1192 an abandoned cloud session that could not be put on watch is said as a step, since its head is dropped once its new writer starts',
    causeOf(/recorded abandoned, could not be put on watch/), 'step');
  t('DS-1192 an abandoned cloud session\'s late push that could not be recorded is said as a step, for the same reason',
    causeOf(/after it was recorded abandoned could not be recorded/), 'step');
  // Ended sessions whose record file cannot be read: no pass can write it until the person fixes it.
  t('DS-1192 ended cloud sessions the pass could not record for an unreadable file are said as a step',
    causeOf(/if \(e\?\.unreadable\) sayWait/), 'step');
  t('DS-1192 and for anything else, such as a lock it could not take in time, as a re-run',
    causeOf(/sayWait\('rerun', `cloud sessions: what was ended could not be recorded/), 'rerun');
  // A worktree hold: the person's step, but a §3 row that is not yes (grant) and a wait on the preview slot.
  // null where no hold line matches; a hold naming no cause takes worktreeHold's default, step.
  const holdCause = (re) => {
    const l = src['pass.mjs'].split('\n').find((x) => /return worktreeHold\(/.test(x) && re.test(x));
    return l == null ? null : /, '([a-z-]+)'\);$/.exec(l)?.[1] ?? 'step';
  };
  t('DS-1192 worktreeHold\'s default cause is step', /const worktreeHold = \(why, cause = 'step'\)/.test(src['pass.mjs']), true);
  t('DS-1192 a worktree held by its last worker\'s commits that §3 git-push keeps the pass from pushing is said as a grant', holdCause(/config §3 git-push is/), 'grant');
  t('DS-1192 one whose push waits on the preview slot waits on nobody', holdCause(/the pass's push of them \$\{slot\.wait\}/), 'slot');
  t('DS-1192 one another process works in is the person\'s step', holdCause(/is the working directory of/), 'step');
  const refused = src['pass.mjs'].split('\n').filter((l) => /return worktreeHold\(.*was refused/.test(l));
  t('DS-1192 a refused push of its last worker\'s commits, with a lease or without, is said by why it was refused',
    j([refused.length, refused.every((l) => /, pushCause\((forced|pushed)\)\);$/.test(l))]), j([2, true]));
  t('DS-1192 one that got no answer or a 5xx is a re-run, as the next pass pushes again; any other refusal is the person\'s step',
    /const pushCause = \(r\) => \(r\.unreached \|\| transientPush\(r\.out\) \? 'rerun' : 'step'\);/.test(src['pass.mjs']), true);
}
// A time-class line pushed onto the person list, each way round the router, is caught by the same scan.
{
  const planted = {
    'pass/x.mjs': [
      'if (x) report.waiting.push(`A-1: waits for the timer`);',
      "report['waiting'].push(`A-2: waits for a slot`);",
      'const w = report.waiting;',
      'const { waiting } = s.report;',
    ].join('\n'),
  };
  t('DS-1192 AC5 a planted push of a timer line onto the person list fails the source check, by name, computed, aliased or destructured',
    j(bypasses(planted)), j(['pass/x.mjs:1', 'pass/x.mjs:2', 'pass/x.mjs:3', 'pass/x.mjs:4']));
  t('DS-1192 AC5 and said through its cause, a timer line never reaches the person', listOf('timer'), 'waits');
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
