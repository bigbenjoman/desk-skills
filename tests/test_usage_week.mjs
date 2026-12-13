// suite: usage week (reconcile --week: a week of ledger dollars against its transcripts', and the coverage check that fails a week desk saw part of)
// layer: L2
// covers: desk/bin/usage-week.mjs desk/bin/usage-ledger.mjs desk/bin/subscription-use.mjs tests/fixtures/usage-week/**/*.jsonl
// The checked-in week 2026-11-09 to 2026-11-15 (tests/fixtures/usage-week): five sessions in two repos,
// each in the ledger and the transcripts, and one that ended the day before. Two had a preflight, a
// session of its own (p-1, p-2) whose dollars are on its run's line. Each failing week is that one with
// transcripts deleted from a scratch copy, or with ledger lines changed.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('desk-usageweek-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CLAUDE_|CODEX_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const W = await import('../desk/bin/usage-week.mjs');
const FIX = fileURLToPath(new URL('./fixtures/usage-week', import.meta.url));
const LEDGER = readFileSync(join(FIX, 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

let fails = 0;
const j = JSON.stringify;
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const places = [{ slug: 'o__acme', dirs: ['/fixture/acme', '/fixture/acme-worktrees'] }, { slug: 'o__beta', dirs: ['/fixture/beta', '/fixture/beta-worktrees'] }];
const worktrees = ['/fixture/acme-worktrees', '/fixture/beta-worktrees'];
const week = W.weekTo('2026-11-15');
let n = 0;
// The fixture week with the transcripts `drop` names deleted, its ledger lines through `edit`, and its
// Codex logs read where `codex`.
function run({ drop = [], edit = (x) => x, codex = false } = {}) {
  const dir = join(T, `w${++n}`);
  cpSync(FIX, dir, { recursive: true });
  for (const f of drop) rmSync(join(dir, 'claude', 'projects', f));
  const lines = edit(structuredClone(LEDGER));
  const spend = W.readSpend(W.readWindow(lines, week), { places, worktrees, claudeDirs: [{ dir: join(dir, 'claude'), projects: join(dir, 'claude', 'projects') }], codexDirs: codex ? [join(dir, 'codex')] : [] });
  const r = W.weekReport({ lines, spend, week });
  return { r, text: W.weekText(r), problems: r.coverage.problems, day: (d) => r.coverage.days.find((x) => x.day === d) };
}
const change = (session, fields) => (ls) => ls.map((l) => (l.session === session ? { ...l, ...fields } : l));
const cents = (x) => Math.round(x * 100) / 100;
const sides = (m) => [...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, cents(g.ledger), cents(g.transcript)]);

t('a week is the seven UTC days to the one named', [week.days[0], week.days.at(-1), week.days.length], ['2026-11-09', '2026-11-15', 7]);
t('a day that is no date is no week', [W.weekTo('2026-02-30'), W.weekTo('soon')], [null, null]);

// ---- AC1, AC6, AC7: a week with full coverage -------------------------------------------------------
const ok = run();
t('AC1 the covered week passes', [ok.r.ok, ok.problems], [true, []]);
// s-1 ran over midnight into the week and is counted whole; s-0 ended the day before and is left out.
t('AC1 ledger and transcript dollars per repo', sides(ok.r.groups.repo), [['o__acme', 18, 18], ['o__beta', 2, 2]]);
t('AC1 per provider', sides(ok.r.groups.provider), [['claude', 20, 20]]);
t('AC1 per caller', sides(ok.r.groups.caller), [['interactive', 1, 1], ['worker', 19, 19]]);
// p-1 ran before the week opened and p-2 the day before its run ended, a day no ledger line is on.
t('AC1 a preflight counts with its run, on the day the run ended', [ok.day('2026-11-10').ok, ok.r.byDay.get('2026-11-10').size, cents(ok.r.byDay.get('2026-11-09').get('o__acme'))], [true, 0, 10]);
const spend = W.readSpend(W.readWindow(LEDGER, week), { places, worktrees, claudeDirs: [{ dir: join(FIX, 'claude'), projects: join(FIX, 'claude', 'projects') }], codexDirs: [] });
const spendWith = (session, fields) => W.weekReport({ lines: LEDGER, week, spend: spend.map((q) => (q.session === session ? { ...q, ...fields } : q)) }).coverage.problems;
t('a worker session over half an hour before any run is no preflight', [spendWith('p-2', { at: Date.parse('2026-11-10T22:31:00Z') }), spendWith('p-2', { at: Date.parse('2026-11-10T22:29:00Z') })],
  [[], ['provider claude: in the transcripts with no ledger line (2026-11-10)', 'caller worker: in the transcripts with no ledger line (2026-11-10)']]);
t('AC1 each printed with its gap', ok.text.split('\n').filter((l) => /%$/.test(l)).map((l) => l.trim().split(/\s{2,}/)), [
  ['repo', 'o__acme', '$18.00', '$18.00', '0.0%'], ['o__beta', '$2.00', '$2.00', '0.0%'], ['provider', 'claude', '$20.00', '$20.00', '0.0%'],
  ['caller', 'interactive', '$1.00', '$1.00', '0.0%'], ['worker', '$19.00', '$19.00', '0.0%']]);
// s-2: 1M one-hour writes by a Sonnet subagent are $4, not Opus's $8, beside Opus's $1.90 of output and its preflight's $0.10.
t('AC6 each family\'s cache writes at its own rate', [cents(ok.r.byDay.get('2026-11-09').get('o__acme')), cents(ok.r.byDay.get('2026-11-11').get('o__acme')), cents(ok.r.writes)], [10, 6, 13]);
const rowOf = (text, day) => text.split('\n').find((l) => l.trim().startsWith(day))?.trim().split(/\s{2,}/);
t('AC7 dollars per day by repo, a run on the day it ended', ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'].map((d) => rowOf(ok.text, d)), [
  ['2026-11-09', '$10.00', '$0.00', '$10.00'], ['2026-11-10', '$0.00', '$0.00', '$0.00'], ['2026-11-11', '$6.00', '$0.00', '$6.00'], ['2026-11-12', '$0.00', '$2.00', '$2.00'], ['2026-11-13', '$2.00', '$0.00', '$2.00']]);
t('AC7 the cache-write share of dollars', ok.text.split('\n').at(-1), 'cache writes are 65.0% of the dollars ($13.00 of $20.00)');

// ---- AC2: a repo over 5% apart ------------------------------------------------------------------------
const apart = run({ edit: (ls) => change('s-2', { usd: 11.9 })(change('s-5', { usd: 2 })(ls)) });
t('AC2 a repo over 5% apart fails the week, only that repo named', [apart.r.ok, apart.r.coverage.ok, apart.r.over.map((o) => [o.repo, cents(o.gap)])], [false, true, [['o__acme', 0.28]]]);
t('AC2 its sessions with the largest differences, the largest first', apart.r.over[0].sessions.map((s) => [s.session, s.ticket, cents(s.ledger), cents(s.transcript)]), [['s-2', 'T-2', 12, 6], ['s-5', 'T-4', 2, 1]]);
t('AC2 they are printed', /GAP o__acme is 28\.0% apart[^\n]*\n[^\n]*\n\s+s-2\s+T-2\s+claude\s+worker\s+\$12\.00\s+\$6\.00\s+\$6\.00/.test(apart.text), true);
t('AC2 a gap within 5% lists nothing', run({ edit: change('s-5', { usd: 1.9 }) }).r.ok, true);

// ---- AC3, AC4: pruned transcripts ------------------------------------------------------------------------
const gone = run({ drop: ['beta/s-3.jsonl'] });
t('AC3 a day whose transcripts were pruned entirely fails, naming the day', [gone.r.ok, gone.problems], [false, ['2026-11-12: transcripts pruned entirely, none left for its 1 ledger session']]);
t('AC7 a week that fails coverage gives no dollars per day', [/COVERAGE FAIL: 1 of 7 days/.test(gone.text), rowOf(gone.text, '2026-11-09') ?? null, /cache writes are/.test(gone.text)], [true, null, false]);
const partly = run({ drop: ['acme/s-5.jsonl'] });
t('AC4 a day with some sessions left is partially pruned, with the count', [partly.r.ok, partly.problems, partly.day('2026-11-13').pruned], [false, ['2026-11-13: transcripts partially pruned, 1 of 2 ledger sessions with none left'], 'partial']);
t('AC4 a session with only a subagent\'s transcript left is pruned', run({ drop: ['acme/s-2.jsonl'] }).problems, ['2026-11-11: transcripts partially pruned, 1 of 1 ledger session with none left']);
t('a session that sent nothing is no missing transcript', run({ drop: ['acme/s-5.jsonl'], edit: change('s-5', { usd: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 } }) }).r.coverage.ok, true);

// ---- AC5: a provider or caller on one side only -------------------------------------------------------
const line = (fields) => (ls) => [...ls, { ...ls[5], ended_at: '2026-11-14T11:00:00.000Z', started_at: '2026-11-14T09:00:00.000Z', session: 'x-1', run: 'x-1@1', ticket: 'T-5', ...fields }];
t('AC5 a provider in the ledger with no transcript source', run({ edit: line({ runner: 'opencode-go' }) }).problems, ['provider opencode-go: in the ledger with no transcript (2026-11-14)']);
t('AC5 a cloud session\'s provider too', run({ edit: line({ location: 'cloud', usd: null }) }).problems, ['provider claude (cloud): in the ledger with no transcript (2026-11-14)']);
t('AC5 a caller in the ledger with no transcript', run({ drop: ['acme/s-5.jsonl'], edit: change('s-5', { caller: 'decider' }) }).problems.filter((p) => !/pruned/.test(p)), ['caller decider: in the ledger with no transcript (2026-11-13)']);
const unrecorded = run({ edit: (ls) => ls.filter((l) => l.session !== 's-4') });
t('AC5 a caller in the transcripts with no ledger line', [unrecorded.r.ok, unrecorded.problems], [false, ['caller interactive: in the transcripts with no ledger line (2026-11-13)']]);
t('AC5 a provider in the transcripts with no ledger line', run({ codex: true }).problems, ['provider codex: in the transcripts with no ledger line (2026-11-14)', 'caller codex, caller unknown: in the transcripts with no ledger line (2026-11-14)']);
// The ledger records the caller on one day only: the days before it stay failed.
const midweek = run({ edit: (ls) => ls.filter((l) => l.session !== 's-4').concat({ ...ls[4], session: 's-3', repo: 'o__beta', ticket: 'B-1', ended_at: '2026-11-12T11:00:00.000Z' }).filter((l) => !(l.session === 's-3' && l.caller === 'worker')) });
t('AC5 coverage is kept per day', [midweek.day('2026-11-12').transcriptOnly, midweek.day('2026-11-13').transcriptOnly, midweek.day('2026-11-13').ok], [[], ['caller interactive'], false]);

// ---- what else desk cannot see ----------------------------------------------------------------------------
// A Codex run's line has desk's session id and no dollars: its log is found by ticket and time.
const codex = run({ codex: true, edit: line({ runner: 'codex', usd: null, tokens: null }) });
t('a Codex run is joined to its log, and its missing dollars fail the week', [codex.problems, sides(codex.r.groups.provider)], [['2026-11-14: 1 ledger session with no dollars recorded'], [['claude', 20, 20], ['codex', 0, 0.5]]]);
t('a failed Codex build\'s 0 is no dollars recorded', run({ codex: true, edit: line({ runner: 'codex', usd: 0 }) }).problems, ['2026-11-14: 1 ledger session with no dollars recorded']);
t('a killed session\'s unread dollars fail the week', run({ edit: change('s-5', { usd: null, tokens: null }) }).problems, ['2026-11-13: 1 ledger session with no dollars recorded']);
t('a request on a model with no price fails the week', spendWith('s-5', { model: 'claude-new-1', usd: null }), ['2026-11-13: 1 request on claude-new-1, a model with no price']);
t('a week with nothing on either side fails', W.weekReport({ lines: [], spend: [], week }).coverage.problems, ['no ledger line and no transcript in the week']);

// ---- the command --------------------------------------------------------------------------------------------
const home = process.env.HOME;
const put = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
for (const r of ['acme', 'beta']) put(join(T, 'cfg', 'repos', `o__${r}`, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`o/${r}\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`/fixture/${r}\` |\n| Worktrees directory | \`/fixture/${r}-worktrees\` |\n`);
put(join(T, 'costs', 'usage.jsonl'), readFileSync(join(FIX, 'ledger.jsonl'), 'utf8'));
put(join(T, 'o__acme', 'queue.json'), j({ version: 1, tickets: {} }));
cpSync(join(FIX, 'claude', 'projects'), join(home, '.claude', 'projects'), { recursive: true });
const BIN = fileURLToPath(new URL('../desk/bin/usage-ledger.mjs', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [BIN, 'reconcile', ...args], { encoding: 'utf8', env: { ...process.env, DESK_QUEUE: join(T, 'o__acme', 'queue.json'), DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_COST_DIR: join(T, 'costs') } });
const good = cli('--week', '2026-11-15');
t('AC7 the command prints the covered week and exits 0', [good.status, good.stdout.trim()], [0, ok.text]);
rmSync(join(home, '.claude', 'projects', 'beta', 's-3.jsonl'));
const bad = cli('--week', '2026-11-15');
t('AC3 the command exits 1 naming the pruned day', [bad.status, /2026-11-12: transcripts pruned entirely/.test(bad.stdout)], [1, true]);
t('a day still to end, no date, and a mixed call are refused', [cli('--week', '2999-01-01'), cli('--week', 'soon'), cli('--week', '2026-11-15', '--no-month')].map((r) => r.status), [2, 2, 2]);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
