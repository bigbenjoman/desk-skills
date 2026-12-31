// suite: handoff briefing write command and lenient readers (raw control characters in strings)
// layer: L2
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHandoff, resumeCheck, escapeRawControls, parseJsonLenient, replaceUnreadable, handoffPath, renderHandoff, renderLastRound, handoffStage } from '../desk/bin/handoff.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const HANDOFF = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'handoff.mjs');
const T = scratch('handoff-write-');
const state = join(T, 'state');
mkdirSync(state, { recursive: true });
const write = (...args) => spawnSync('node', [HANDOFF, 'write', ...args], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_STATE: state, DESK_LEVER_VALUES: '' } });
const writeOn = (values, ...args) => spawnSync('node', [HANDOFF, 'write', ...args], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_STATE: state, DESK_LEVER_VALUES: values } });

// AC3: a criterion holding a tab and a double quote is written as JSON and read back unchanged.
const crit = 'AC1: the "widget"\tsaves';
const w = write('W-1', '--stage', '7', '--criterion', crit, '--criterion', '- AC2: a leading dash', '--lane', 'A', '--verification', 'tests/run.sh\tpass',
  '--verification', 'git diff origin/main...HEAD: shows "Loading..."');
const path = handoffPath(state, 'W-1');
t('AC3 the write command exits 0', w.status, 0);
let parsed = null;
try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch { /* left null */ }
t('AC3 the file it writes parses as JSON', parsed !== null, true);
t('AC3 and holds the criterion unchanged', parsed?.criteria?.[0], crit);
t('AC3 a value starting with a dash is taken as the value', parsed?.criteria?.[1], '- AC2: a leading dash');
t('AC3 the stage, lane and verification are recorded', `${parsed?.stage} ${parsed?.lane} ${parsed?.verification?.[0]}`, '7 A tests/run.sh\tpass');
t('AC3 a value holding .. is kept as written', parsed?.verification?.[1], 'git diff origin/main...HEAD: shows "Loading..."');
t('AC3 the pass reads it as a handoff briefing', readHandoff(state, 'W-1').data?.criteria?.[0], crit);

// AC4: no criterion exits non-zero, writes no file and says a criterion is required.
const none = write('W-2', '--stage', '4b', '--lane', 'A');
t('AC4 no criterion exits non-zero', none.status !== 0, true);
t('AC4 and writes no file', existsSync(handoffPath(state, 'W-2')), false);
t('AC4 and says a criterion is required', /a criterion is required/.test(none.stderr), true);
t('a stage no session starts at is refused', write('W-3', '--stage', '2', '--criterion', 'x').status !== 0 && !existsSync(handoffPath(state, 'W-3')), true);
t('every stage a resume starts at is a handoff stage', ['3', '4', '4b', '5', '6', '7', '8', '9', '5/9'].map(handoffStage).join(' '), '3 4 4b 5 6 7 8 9 5');
t('an unknown flag is refused', write('W-3', '--stage', '7', '--criterion', 'x', '--scratch', 'y').status !== 0, true);
t('a ticket id with .. is refused', write('../W-3', '--stage', '7', '--criterion', 'x').status !== 0, true);

// DS-1037 AC2: a worker drawn 30 hands off partway through Stage 5: the briefing records what is left of
// the stage, the context it fired at and the lever value, and the next session's briefing words it.
const mid = writeOn('question-handling=batched handoff-threshold=30', 'M-1', '--stage', '5', '--criterion', 'AC1: saves', '--lane', 'A',
  '--left', 'capture the after screenshot', '--left', 'then Stage 6', '--context', '31');
let md = null;
try { md = JSON.parse(readFileSync(handoffPath(state, 'M-1'), 'utf8')); } catch { /* left null */ }
t('AC2 a mid-stage write exits 0 and says the stage and lever value', JSON.stringify([mid.status, /for Stage 5, mid-stage at 31% \(handoff-threshold 30\)/.test(mid.stdout)]), '[0,true]');
t('AC2 the handoff record names the lever value, the context and what is left', JSON.stringify([md?.stage, md?.threshold, md?.context, md?.left]), JSON.stringify(['5', '30', 31, ['capture the after screenshot', 'then Stage 6']]));
const off = write('M-2', '--stage', '4', '--criterion', 'AC1: saves', '--left', 'wire the hook', '--context', '46%');
t('AC4 with no lever value the record says config', `${off.status} ${JSON.parse(readFileSync(handoffPath(state, 'M-2'), 'utf8')).threshold}`, '0 config');
t('a mid-stage write needs the context it fired at', write('M-3', '--stage', '5', '--criterion', 'x', '--left', 'y').status !== 0 && !existsSync(handoffPath(state, 'M-3')), true);
t('and --context alone is refused', write('M-3', '--stage', '5', '--criterion', 'x', '--context', '30').status !== 0, true);
t('a stage-boundary write records no mid-stage fields', ['left', 'context', 'threshold'].some((k) => k in parsed), false);
const rm = readHandoff(state, 'M-1');
t('AC3 the pass reads it as a mid-stage briefing', JSON.stringify(rm.data?.midStage), JSON.stringify({ left: ['capture the after screenshot', 'then Stage 6'], context: 31, threshold: '30' }));
const brief = renderHandoff({ key: 'M-1', stage: '5', data: rm.data, branch: 'feat/M-1', worktree: '/wt/M-1', base: 'origin/main', commits: ['abc1234 wip: M-1 evidence'] });
t('AC3 the fresh session starts at the same stage', brief.startsWith('## Handoff: this session starts at Stage 5'), true);
t('AC3 its briefing says it was handed off partway through on context', /finished Stages 0 to 4b and handed off partway through Stage 5, as its context passed the handoff threshold \(31% used; handoff-threshold 30\)/.test(brief), true);
t('AC3 and lists what is left of the stage', brief.includes('### Left of Stage 5\n\n- capture the after screenshot\n- then Stage 6\n'), true);
t('a stage-boundary briefing has no Left of Stage section', renderHandoff({ key: 'W-1', stage: '7', data: readHandoff(state, 'W-1').data, branch: 'b', worktree: '/w', base: 'origin/main', commits: [] }).includes('### Left of Stage'), false);

// #1680 AC1: a Stage 7 session pushes and opens its draft PR before any review round.
const seven = renderHandoff({ key: 'W-1', stage: '7', data: readHandoff(state, 'W-1').data, branch: 'b', worktree: '/w', base: 'origin/main', commits: ['abc1234 feat: W-1'] });
t('#1680 AC1 a Stage 7 briefing with no PR says to push and open the draft PR before any review round',
  seven.includes('### Before any review round') && /push it \(push-retry\.mjs[^)]*\) and open the draft PR \(desk-pr\) before you run any review round/.test(seven), true);
t('#1680 AC1 and that push wins over the contract\'s review-before-push rules, which bind the pushes after it',
  seven.includes('This push comes first even where the Stage 4 file\'s `verdict.mjs --check` or the Stage 5 file\'s §4 asks for a review before a push'), true);
t('#1680 AC1 and that comes before the ticket and its findings', seven.indexOf('### Before any review round') < seven.indexOf('### Self-review findings so far'), true);
t('#1680 AC1 one with its PR open says to push each commit to it before a round',
  /Your PR #55 is open on this branch\. Push every commit not on it yet .* before you start a review round/.test(renderHandoff({ key: 'W-1', stage: '7', data: readHandoff(state, 'W-1').data, branch: 'b', worktree: '/w', base: 'origin/main', commits: [], pr: 55 })), true);
t('#1680 AC1 a briefing at another stage says nothing of it', brief.includes('### Before any review round'), false);
t('#1680 AC1 a Stage 7 round resumed after a park says it too',
  renderLastRound({ key: 'W-1', round: { stage: '7', question: 'q' }, answers: [], branch: 'b', worktree: '/w', base: 'origin/main', commits: [], resumePath: '/r' }).includes('### Before any review round'), true);

// #1680 AC2: a handoff partway through a Stage 7 review round carries its seats and verdict draft, and
// the next session re-runs only the seats that did not finish.
const sw = write('S-1', '--stage', '7', '--criterion', 'AC1: saves', '--lane', 'A', '--left', 'finish the review round', '--context', '81',
  '--seat', 'correctness (lena-code-reviewer): ran, 1 P2 at src/a.js:3, read abc1234', '--seat', 'security (nadia-security-auditor): died, timed out',
  '--verdict', 'round 1 at abc1234: p0=0 p1=0 p2=1, security seat to run');
const sd = readHandoff(state, 'S-1');
t('#1680 AC2 the write takes --seat and --verdict', `${sw.status} ${sd.data?.seats?.length} ${sd.data?.verdict}`, '0 2 round 1 at abc1234: p0=0 p1=0 p2=1, security seat to run');
const sb = renderHandoff({ key: 'S-1', stage: '7', data: sd.data, branch: 'b', worktree: '/w', base: 'origin/main', commits: [] });
t('#1680 AC2 the next briefing lists each seat with what it found',
  sb.includes('### Review seats already run') && sb.includes('- correctness (lena-code-reviewer): ran, 1 P2 at src/a.js:3, read abc1234') && sb.includes('- security (nadia-security-auditor): died, timed out'), true);
t('#1680 AC2 and tells it to re-run only the seats that did not finish, not the round', /Re-run only the seats not listed here as ran at the branch's head.*do not start the round over/.test(sb), true);
t('#1680 AC2 and carries the verdict draft', sb.includes('### Verdict draft\n\nround 1 at abc1234: p0=0 p1=0 p2=1, security seat to run\n'), true);
t('#1680 AC2 a briefing with no seats has neither section', ['### Review seats already run', '### Verdict draft'].some((s) => seven.includes(s)), false);
t('#1680 AC2 a write with no seats records neither field', ['seats', 'verdict'].some((k) => k in parsed), false);

// #1762 AC1: a Stage 4b session with committed work pushes and opens its draft PR before any review seat.
const fourB = (o = {}) => renderHandoff({ key: 'W-1', stage: '4b', data: readHandoff(state, 'W-1').data, branch: 'b', worktree: '/w', base: 'origin/main', commits: ['abc1234 feat: W-1'], ...o });
t('#1762 AC1 a Stage 4b briefing with commits and no PR says to push and open the draft PR before any review seat',
  fourB().includes('### Before any review round') && /push it \(push-retry\.mjs[^)]*\) and open the draft PR \(desk-pr\) before you run any review seat/.test(fourB()), true);
t('#1762 AC1 and that push wins over the review-before-push rules, which bind the pushes after it',
  fourB().includes('This push comes first even where the Stage 4 file\'s `verdict.mjs --check`'), true);
t('#1762 AC1 and that comes before the ticket and its findings', fourB().indexOf('### Before any review round') < fourB().indexOf('### Self-review findings so far'), true);
t('#1762 AC1 one with its PR open says to push each commit to it before a seat',
  /Your PR #56 is open on this branch\. Push every commit not on it yet .* before you run any review seat/.test(fourB({ pr: 56 })), true);
t('#1762 AC1 a Stage 4b briefing with no commits and no PR has nothing to push', fourB({ commits: [] }).includes('### Before any review round'), false);
const lr4b = (commits) => renderLastRound({ key: 'W-1', round: { stage: '4b', question: 'q' }, answers: [], branch: 'b', worktree: '/w', base: 'origin/main', commits, resumePath: '/r' });
t('#1762 AC1 a Stage 4b round with commits resumed after a park says it too, and one with none does not',
  `${lr4b(['abc1234 feat: W-1']).includes('before you run any review seat')} ${lr4b([]).includes('### Before any review round')}`, 'true false');

// DS-2124: what a Stage 4b or 7 briefing says of the pass's search for another author's open PR.
const CHECK = 'node ~/.claude/desk/bin/competing-pr.mjs W-1';
const other = { theirs: [{ number: 51, author: 'grace', head: 'fix/W-1-b' }], own: [] };
const sevenOf = (o) => renderHandoff({ key: 'W-1', stage: '7', data: readHandoff(state, 'W-1').data, branch: 'b', worktree: '/w', base: 'origin/main', commits: ['abc1234 feat: W-1'], ...o });
const last = (stage, competing, commits = ['abc1234 feat: W-1']) => renderLastRound({ key: 'W-1', round: { stage, question: 'q' }, answers: [], branch: 'b', worktree: '/w', base: 'origin/main', commits, resumePath: '/r', competing });
for (const [what, of] of [['Stage 4b handoff', (c) => fourB({ competing: c })], ['Stage 7 handoff', (c) => sevenOf({ competing: c })], ['resumed Stage 4b round', (c) => last('4b', c)], ['resumed Stage 7 round', (c) => last('7', c)]]) {
  const b = of(other);
  t(`DS-2124 AC3 a ${what} names another author's PR, and says not to push or open one`, b.includes('PR #51 by grace is open and names W-1. Do not push, and do not open a PR.'), true);
  t(`DS-2124 AC3 and a ${what} is not told to push first`, b.includes('### Before any review round') || b.includes('no PR yet'), false);
  t(`DS-2124 AC2 a ${what} with none found runs the check again immediately before its first push`, of({ theirs: [], own: [] }).includes(`Immediately before the first push, and again before \`gh pr create\`, run \`${CHECK}\``), true);
  const f = of({ failed: 'HTTP 502' });
  t(`DS-2124 AC6 a ${what} whose search failed says so, and that it is no proof`, f.includes('could not search the open PRs for W-1 (HTTP 502). That is not proof there is none.') && f.includes(CHECK), true);
}
t('DS-2124 AC3 another author\'s PR is said beside the ticket\'s own', fourB({ pr: 56, competing: { ...other, own: [{ number: 56, head: 'b' }] } }).includes('PR #51 by grace is open'), true);
t('DS-2124 AC3 and with nothing committed yet', [fourB({ commits: [], competing: other }), last('4b', other, [])].every((b) => b.includes('PR #51 by grace')), true);
const ownOnly = fourB({ pr: 56, competing: { theirs: [], own: [{ number: 56, head: 'b' }] } });
t('DS-2124 AC4 with only its own open, the briefing is the one it had', ownOnly, fourB({ pr: 56 }));
const lastOwn = last('7', { theirs: [], own: [{ number: 56, head: 'b' }] });
t('DS-2124 AC4 a resumed round is told of its own PR on its branch, and not that it has none', `${lastOwn.includes('Your PR #56 is open on this branch.')} ${lastOwn.includes('no PR yet')} ${lastOwn.includes(CHECK)}`, 'true false false');
const elsewhere = sevenOf({ competing: { theirs: [], own: [{ number: 57, head: 'fix/W-1-old' }] } });
t('DS-2124 desk\'s PR on another branch is parked on where it holds the change, and a push is for where it does not',
  elsewhere.includes('PR #57 (fix/W-1-old) is open for W-1') && elsewhere.includes('park with `AUTOPILOT_PARK: W-1\'s change is already in PR #57 (fix/W-1-old)') && !elsewhere.includes('pr=none') && elsewhere.indexOf('The rest of this section is for that second case.') < elsewhere.indexOf('and no PR yet, push it'), true);

// #1762 AC2: a handoff partway through a Stage 4b review round carries its seats and verdict draft, and
// the next Stage 4b session re-runs only the seats that did not finish.
const s4 = write('S-4', '--stage', '4b', '--criterion', 'AC1: saves', '--lane', 'A', '--left', 'finish self-review round 1', '--context', '80',
  '--seat', 'correctness (lena-code-reviewer): ran, clean, read abc1234', '--seat', 'tests (tara-test-reviewer): died, context');
const s4d = readHandoff(state, 'S-4');
t('#1762 AC2 a Stage 4b write takes --seat', `${s4.status} ${s4d.data?.seats?.length}`, '0 2');
const s4b = renderHandoff({ key: 'S-4', stage: '4b', data: s4d.data, branch: 'b', worktree: '/w', base: 'origin/main', commits: ['abc1234 feat: S-4'] });
t('#1762 AC2 the next Stage 4b briefing lists the finished and unfinished seats, and says to re-run only those that did not finish',
  s4b.startsWith('## Handoff: this session starts at Stage 4b') && s4b.includes('- correctness (lena-code-reviewer): ran, clean, read abc1234') && s4b.includes('- tests (tara-test-reviewer): died, context')
  && /Re-run only the seats not listed here as ran at the branch's head.*do not start the round over/.test(s4b), true);
t('#1762 AC2 and its push comes before the seats', s4b.indexOf('### Before any review round') < s4b.indexOf('### Review seats already run'), true);

// The readers: a raw TAB or newline inside a string is escaped and parsed; outside a string it is kept.
t('a raw tab in a string is escaped', escapeRawControls('{"a":\t"x\ty"}'), '{"a":\t"x\\u0009y"}');
t('an escaped quote does not end the string', parseJsonLenient('{"a":"say \\"hi\\"\tnow"}').a, 'say "hi"\tnow');
let threw = false;
try { parseJsonLenient('{"a": oops}'); } catch { threw = true; }
t('text that is still not JSON throws', threw, true);
writeFileSync(handoffPath(state, 'W-4'), '{"ticket":"W-4","criteria":["AC1: saves"],"verification":["typecheck:\tpass"]}');
const r4 = readHandoff(state, 'W-4');
t('AC1 a hand-written briefing with a raw tab reads, its verification line kept', `${r4.ok} ${r4.data?.verification?.[0]}`, 'true typecheck:\tpass');
writeFileSync(handoffPath(state, 'W-5'), '{"ticket": "W-5", criteria: [');
const r5 = readHandoff(state, 'W-5');
t('AC2 one that is still not JSON is unreadable', `${r5.ok} ${r5.unreadable}`, 'false true');
const kept = replaceUnreadable(state, { key: 'W-5', stage: '7' });
const r5b = readHandoff(state, 'W-5');
t('AC2 replaced, it is kept aside as it was', readFileSync(kept, 'utf8'), '{"ticket": "W-5", criteria: [');
t('AC2 and the replacement tells the session to read the criteria from the ticket', r5b.ok && /read them from W-5 at the start of Stage 7/.test(r5b.data.criteria[0]) && r5b.data.criteria[0].includes(kept), true);

// AC5: a resume file holding a raw newline in a string still gives its branch, so the round resumes.
const repo = join(T, 'repo');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
mkdirSync(repo);
git('init', '-q', '-b', 'fix/W-6');
git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');
mkdirSync(join(state, 'resume'), { recursive: true });
writeFileSync(join(state, 'resume', 'W-6.json'), '{"ticket":"W-6","branch":"fix/W-6","note":"line one\nline two"}');
const rc = resumeCheck({ worktree: repo, key: 'W-6', branch: 'fix/W-6', stateDir: state });
t('AC5 a resume file with a raw newline reads its branch and resumes', rc.ok, true);
writeFileSync(join(state, 'resume', 'W-6.json'), '{"ticket":"W-6","branch":"fix/W-6-old","note":"a\tb"}');
t('and a lenient read still refuses another branch', resumeCheck({ worktree: repo, key: 'W-6', branch: 'fix/W-6', stateDir: state }).why, "its resume file is for branch fix/W-6-old, not the queue's fix/W-6");

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
