// suite: decision log (calls taken on the recommendation, one entry each)
// layer: L2
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDecision, parseCheck, decisionEntry, appendDecisions, decisionsPath, ASK_CATEGORIES, prLink, reservedQuestions, triageCalls, unreservedQuestions } from '../desk/bin/decisions.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const good = { question: 'Badge colour?', options: ['brand', 'neutral'], chose: 'brand', category: 'design' };
const raw = (o) => JSON.stringify({ ...good, ...o });

t('a well-formed call parses', parseDecision(raw()).ok, true);
t('not JSON is refused', parseDecision('{"question":').why, 'not JSON');
t('a call with one option is refused', parseDecision(raw({ options: ['brand'], chose: 'brand' })).ok, false);
t('a choice outside the options is refused', parseDecision(raw({ chose: 'red' })).why, 'chose is not one of the options');
t('an unknown category is refused', parseDecision(raw({ category: 'vibes' })).ok, false);
for (const c of ASK_CATEGORIES) t(`AC3 the ask category ${c} is never logged as taken`, parseDecision(raw({ category: c })).why, `${c} is an ask category: ask, never take it`);
t('a PR number becomes its link', prLink(7, 'acme/widgets'), 'https://github.com/acme/widgets/pull/7');
t('no PR is null', prLink(null, 'acme/widgets'), null);

// A call an acceptance criterion reserves for the person's record stays a question.
const effort = { question: 'Which Opus drafting effort?', category: 'scope', options: ['high', 'medium'], recommended: 'high' };
const split = (o) => triageCalls({ unknowns: [{ ...effort, ...o }] });
const reservedSplit = split({ reserved: true });
t('DS-613 AC1 a reserved call with a recommendation is asked, with it', JSON.stringify(reservedSplit.ask), '["Which Opus drafting effort? (recommended: high)"]');
t('DS-613 AC1 and is not taken', reservedSplit.taken.length, 0);
t('DS-613 AC1 a split record splits the same again', JSON.stringify(triageCalls({ unknowns: reservedSplit.ask, decided: reservedSplit.taken })), JSON.stringify(reservedSplit));
const takenSplit = split({ reserved: false });
t('DS-613 AC2 an unreserved call with a recommendation is taken, as today', `${takenSplit.ask.length} ${JSON.stringify(takenSplit.taken)}`, '0 [{"question":"Which Opus drafting effort?","options":["high","medium"],"chose":"high","category":"scope"}]');
t('DS-613 AC2 and with no reserved field', split({}).taken.length, 1);
for (const v of ['yes', 1, null, {}]) t(`DS-613 AC4 reserved ${JSON.stringify(v)} keeps the call asked`, `${JSON.stringify(split({ reserved: v }).ask)} ${split({ reserved: v }).taken.length}`, '["Which Opus drafting effort? (recommended: high)"] 0');
// Which open questions are on a topic reserved for the person, once the record holds them as bare strings.
const unknowns = [{ ...effort, question: 'Which name?', recommended: null }, { ...effort, question: 'What price?', category: 'money', recommended: null }, { ...effort, reserved: true }, 'Plain?'];
const kept = { unknowns: triageCalls({ unknowns }).ask, unreserved: unreservedQuestions({ unknowns }) };
t('DS-1815 AC1 only a take-category call left open for want of a recommendation is on no reserved topic', JSON.stringify(kept.unreserved), '["Which name?"]');
t('DS-1815 AC2 every other open question is, one of no known category included', JSON.stringify(reservedQuestions(kept)), '["What price?","Which Opus drafting effort? (recommended: high)","Plain?"]');
t('DS-1815 AC2 and all are on a record from before they were told apart', reservedQuestions({ unknowns: kept.unknowns }).length, 4);

const dir = scratch('desk-decisions-');
const e = decisionEntry({ decision: parseDecision(raw()).decision, ticket: 'D-1', run: 'run-1', repo: 'acme/widgets', pr: 7, source: 'worker' });
t('an entry has every field', ['id', 'at', 'repo', 'ticket', 'question', 'options', 'chose', 'category', 'pr'].every((k) => e[k] != null), true);
t('the first append writes it', appendDecisions([e], dir).length, 1);
t('AC8 the same run and call again adds nothing', appendDecisions([{ ...e, at: 'later' }], dir).length, 0);
const other = decisionEntry({ decision: parseDecision(raw()).decision, ticket: 'D-1', run: 'run-2', repo: 'acme/widgets', pr: 8, source: 'worker' });
t('another run taking the same call is its own entry', appendDecisions([other], dir).length, 1);
t('the log holds two lines', readFileSync(decisionsPath(dir), 'utf8').trim().split('\n').length, 2);

// AC5: an interactive session logs through the CLI.
const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'decisions.mjs');
const sdir = join(dir, 'session');
const env = { ...process.env, DESK_AUTOPILOT_STATE: sdir, DESK_GH_REPO: 'acme/widgets', CLAUDE_CODE_SESSION_ID: 's-1', DESK_CONFIG: join(dir, 'none.md') };
// The repo comes from DESK_GH_REPO alone: an inherited repo dir or override would outrank it.
for (const k of ['DESK_REPO_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG']) delete env[k];
const run = (args) => { try { return { code: 0, out: execFileSync('node', [cli, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: dir }) }; } catch (x) { return { code: x.status, out: `${x.stdout}${x.stderr}` }; } };
const call = raw({ question: 'Accept the reviewer wording?', options: ['take it', 'keep ours'], chose: 'take it', category: 'review' });
t('AC5 a session call is logged', /^logged: /.test(run(['log', 'S-1', call, '--pr', '9']).out), true);
const line = JSON.parse(readFileSync(decisionsPath(sdir), 'utf8').trim());
t('AC5 with its PR link and source', `${line.pr} ${line.source} ${line.ticket}`, 'https://github.com/acme/widgets/pull/9 session S-1');
t('AC5 the same call twice is one entry', /^already logged: /.test(run(['log', 'S-1', call]).out) && readFileSync(decisionsPath(sdir), 'utf8').trim().split('\n').length === 1, true);
const refused = run(['log', 'S-1', raw({ category: 'money' })]);
t('an ask-category call is refused with exit 11', refused.code, 11);
t('a bad ticket id is refused with exit 11', run(['log', '../x', call]).code, 11);
t('nothing else reached the log', readFileSync(decisionsPath(sdir), 'utf8').trim().split('\n').length, 1);

// DS-565: the decider logs the calls it takes as its own, in the one form its settings allow.
const ddir = join(dir, 'decider');
const drun = (args) => { try { return { code: 0, out: execFileSync('node', [cli, ...args], { env: { ...env, DESK_AUTOPILOT_STATE: ddir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: dir }) }; } catch (x) { return { code: x.status, out: `${x.stdout}${x.stderr}` }; } };
const scope = raw({ question: 'Merge as foundation or split?', options: ['Merge as foundation', 'Split'], chose: 'Merge as foundation', category: 'scope' });
t('DS-565 AC1 log --source decider logs the call', /^logged: /.test(drun(['log', '--source', 'decider', 'K-1', scope]).out), true);
t('DS-565 AC1 with source decider', JSON.parse(readFileSync(decisionsPath(ddir), 'utf8').trim()).source, 'decider');
t('DS-565 a source that is neither session nor decider is refused', drun(['log', '--source', 'worker', 'K-1', scope]).code, 11);
t('DS-565 AC3 the decider cannot log an ask category', drun(['log', '--source', 'decider', 'K-1', raw({ category: 'money' })]).code, 11);
t('DS-565 nothing else reached the decider\'s log', readFileSync(decisionsPath(ddir), 'utf8').trim().split('\n').length, 1);

// A question settled by checking instead of asking: what was checked and what it showed.
const chk = JSON.stringify({ question: 'Is STRIPE_KEY set on production?', checked: 'vercel env ls production', showed: 'STRIPE_KEY is set' });
t('a check parses', parseCheck(chk).ok, true);
t('a check with nothing shown is refused', parseCheck(JSON.stringify({ question: 'q', checked: 'c' })).why, 'no showed');
t('AC2 a session check is logged', /^logged: /.test(run(['check', 'S-1', chk]).out), true);
const checked = JSON.parse(readFileSync(decisionsPath(sdir), 'utf8').trim().split('\n')[1]);
t('AC2 with what was checked and what it showed', `${checked.kind} | ${checked.checked} | ${checked.showed}`, 'check | vercel env ls production | STRIPE_KEY is set');

rmSync(dir, { recursive: true, force: true });
t('cleaned up', existsSync(dir), false);
if (fails) { console.log(`${fails} failed`); process.exit(1); }
