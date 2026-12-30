// suite: already delivered (a covered ticket whose criteria merged PRs already meet, and the question it is asked)
// layer: L2
// covers: desk/bin/delivered.mjs desk/bin/covered.mjs desk/bin/batch-state.mjs desk/bin/desk-findings.mjs
// Triage's `delivery` claims checked against a scratch repo's history (a squash merge, a merge commit and a
// direct push), then the needs-you question, the park and the drop's comment they lead to (DS-2116).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { answerAsk, isDue, readAsks } from '../desk/bin/asks.mjs';
import { mostlyCovered } from '../desk/bin/batch-state.mjs';
import { askCovered, coveredFinding, coveredKey, coveredPark, coveredRefusal, dropComment, lastCoveredAnswer } from '../desk/bin/covered.mjs';
import { criteriaCount, deliveredOf } from '../desk/bin/delivered.mjs';
import { coveredRefusal as asksItsOwn } from '../desk/bin/desk-findings.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const R = scratch('delivered-repo-');
const g = (...a) => execFileSync('git', ['-C', R, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (path, body = 'x\n') => { mkdirSync(dirname(join(R, path)), { recursive: true }); writeFileSync(join(R, path), body); g('add', path); };
const AUTH = 'apps/web/src/server/session-from-bearer.ts';
const CTX = 'apps/web/src/server/context.ts';
const SPEC = 'apps/web/src/server/session-from-bearer.spec.ts';
g('init', '-q', '-b', 'main');
put('README.md'); g('commit', '-q', '-m', 'init');
put(AUTH); put(SPEC); g('commit', '-q', '-m', 'feat(auth): SV-3846 bearer sessions (#2797)');
g('checkout', '-q', '-b', 'feat/SV-3900-context');
put(CTX); g('commit', '-q', '-m', 'context');
g('checkout', '-q', 'main');
g('merge', '-q', '--no-ff', '-m', 'Merge pull request #2801 from acme/feat/SV-3900-context', '-m', 'feat(auth): read the bearer in context', 'feat/SV-3900-context');
put('src/direct.ts'); g('commit', '-q', '-m', 'direct push, see #2797');

const run = (args) => { try { return g(...args); } catch { return null; } };
const opts = { base: 'main', pattern: 'SV-\\d+', run };
const COVER = [{ path: SPEC, target: 'acceptance criteria exercised', covered: 4, total: 7 }];
const TICKET = `h2. Problem\n\nx\n\nh2. Acceptance criteria\n\n${[1, 2, 3, 4, 5, 6, 7].map((i) => `* AC${i}: thing ${i}`).join('\n')}\n\nh2. Design\n\nNo UI.\n\n## Comments\n\n* AC8: not one`;
const claim = (i, more = {}) => ({ criterion: `AC${i}`, file: AUTH, pr: 2797, test: i <= 4 ? SPEC : null, ...more });
const rec = (delivery) => ({ ticket: 'SV-3691', existing_coverage: COVER, delivery });
const seven = (over = {}) => [1, 2, 3, 4, 5, 6, 7].map((i) => claim(i, over[i]));
const of = (delivery, more = {}) => deliveredOf(rec(delivery), { ...opts, text: TICKET, ...more });

t('the ticket\'s own criteria are counted, its comments left out', [criteriaCount(TICKET), criteriaCount('no section')], [7, 0]);

// SV-3691's case: every criterion met by #2797's code, 4 of 7 tested.
const delivered = of(seven());
t('AC1 AC2 the PR, its ticket and its files, and the untested criteria apart', delivered,
  { by: [{ ticket: 'SV-3846', pr: 2797, files: [AUTH] }], untested: ['AC5', 'AC6', 'AC7'] });
t('AC1 a merge commit\'s PR is found too, and each PR names its own files', of(seven({ 3: { file: CTX, pr: '#2801' } })).by,
  [{ ticket: 'SV-3846', pr: 2797, files: [AUTH] }, { ticket: 'SV-3900', pr: 2801, files: [CTX] }]);
t('AC2 a test not on the base is no test', of(seven({ 1: { test: 'gone.spec.ts' } })).untested, ['AC1', 'AC5', 'AC6', 'AC7']);
t('a repo with no ticket pattern names the PR alone', of(seven(), { pattern: null }).by[0].ticket, null);

// AC3: nothing is called delivered on a claim git does not bear out.
t('AC3 no claims', [of([]), of(undefined)], [null, null]);
t('AC3 a criterion left out', of(seven().slice(1)), null);
t('AC3 one criterion claimed twice for another left out', of(seven({ 7: { criterion: 'AC1' } })), null);
t('AC3 a criterion with no implementing file', of(seven({ 6: { file: null } })), null);
t('AC3 a test named as the implementation', of(seven({ 6: { file: SPEC } })), null);
t('AC3 a file under a suite the coverage check found, named as the implementation',
  deliveredOf({ ...rec(seven()), existing_coverage: [{ ...COVER[0], path: 'apps/web/src/server/' }] }, { ...opts, text: TICKET }), null);
t('AC3 a file not on the base', of(seven({ 6: { file: 'src/planned.ts' } })), null);
t('AC3 a PR that never landed', of(seven({ 6: { pr: 2999 } })), null);
t('AC3 a file its PR did not change', of(seven({ 6: { file: CTX } })), null);
t('AC3 a commit that only mentions the PR did not land it', of(seven({ 6: { file: 'src/direct.ts' } })), null);

// The question.
const NOW = Date.parse('2026-12-29T10:00:00Z');
const S = scratch('delivered-state-');
const covered = { ticket: 'SV-3691', existing_coverage: COVER, delivered: null };
const full = { ...covered, delivered };
askCovered(S, 'SV-3691', mostlyCovered(covered), NOW);
const before = readAsks(S)[0];
t('AC3 a ticket only its tests cover is asked about as before, with no recommendation',
  [before.text.startsWith(`SV-3691 is already covered by ${SPEC}: 4 of 7 acceptance criteria exercised. Build it anyway`), /deliver/.test(before.text), before.recommended ?? null], [true, false, null]);
const { id } = askCovered(S, 'SV-3691', mostlyCovered(full), NOW + 1);
const asks = readAsks(S);
const ask = asks[0];
t('AC1 the delivered question replaces the covered one', [asks.length, ask.id === id, coveredKey(ask)], [1, true, 'SV-3691']);
t('AC1 AC4 it names the PR and the files, then the test gap, then recommends drop', ask.text.split('. Build it anyway')[0],
  `SV-3691 is already delivered by SV-3846 #2797: ${AUTH}. Test gap: no test covers AC5; AC6; AC7. Desk recommends drop, and only you choose it`);
t('AC1 drop is its recommended option, and never applies by itself', [ask.options, ask.recommended, isDue(ask, NOW + 1e12)], [['build', 'narrow', 'drop'], 'drop', false]);
t('AC2 with every criterion tested it lists no gap', [askCovered(scratch('delivered-state-'), 'SV-3691', mostlyCovered({ ...full, delivered: { ...delivered, untested: [] } }), NOW).ask.text.includes('Test gap'),
  /narrow it to the missing tests/.test(ask.text)], [false, true]);
t('delivery raises no question below the coverage threshold', mostlyCovered({ ...full, existing_coverage: [{ ...COVER[0], covered: 1 }] }), null);
t('the finding the drop quotes is the delivery', [coveredFinding(ask), dropComment('SV-3691', coveredFinding(ask)).startsWith(`Dropped: triage found this ticket already delivered by SV-3846 #2797: ${AUTH}, and the person answered drop`)],
  [`already delivered by SV-3846 #2797: ${AUTH}`, true]);
const park = coveredPark(full, S);
t('AC1 AC2 a ticket seeded straight into a queue parks on the same finding', park.split('. Build it anyway')[0], ask.text.split('. Build it anyway')[0].replace('SV-3691 is ', ''));
t('a desk finding refused as delivered gets no second question', asksItsOwn(`not admitted SV-3691: ${park}`), true);
answerAsk(S, id, { chose: 'build', at: NOW + 2 });
t('answered build, it is not refused again', [coveredRefusal(full, S), lastCoveredAnswer(S, 'SV-3691').chose], [null, 'build']);

process.exit(fails ? 1 : 0);
