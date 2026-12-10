// suite: desk-spend (the paid test call ledger: reservations against each limit, concurrency, expiry, freeze)
// layer: L2
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROW,
  FREEZE_RATIO,
  REFUSED_EXIT,
  SPEND_ROWS,
  UNSETTLED_MS,
  ceilingCents,
  digestLines,
  frozenToday,
  ledgerFile,
  readLedger,
  repoName,
  reservations,
  reserve,
  settle,
  spendRow,
  totals,
} from '../desk/bin/desk-spend.mjs';
import { DESK_CODE, createRegistry, handleRequest, hostActionAsk, logFile, actionRecord, spendRefusal, spendLedger } from '../desk/bin/host-actions.mjs';
import { benchSettingError } from '../desk/bin/machine.mjs';
import { renderPage } from '../desk/bin/digest.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const j = JSON.stringify;
const CLI = fileURLToPath(new URL('../desk/bin/desk-spend.mjs', import.meta.url));
const NOW = Date.parse('2026-12-10T12:00:00Z'); // fixture-date-ok: the in-process blocks' clock; the CLI block on the real clock seeds its ledger from that clock
const clock = (ms) => () => ms;
let n = 0;
const fresh = () => scratch(`spend-${n++}-`);
const machine = (dir, ceiling) => {
  const p = join(dir, 'machine.md');
  writeFileSync(p, ['# Machine profile', '', '## Sizing', '', '| Key | Value | Why |', '|---|---|---|', ...(ceiling == null ? [] : [`| \`spend-ceiling-usd\` | \`${ceiling}\` | test |`]), ''].join('\n'));
  return p;
};

// AC12: the shipped rows.
{
  const want = { voicepa: [2000, 500], 'pr-ninja': [1200, 300], 'ai-agents': [500, 125], 'studia-zendesk': [300, 75], 'studia-web': [200, 50], 'gygg-platform': [100, 25], forewatt: [100, 25], 'desk-skills': [0, 0] };
  t('AC12 each shipped row is the decided budget and brake', j(Object.fromEntries(Object.keys(want).map((k) => [k, [spendRow(k).monthly, spendRow(k).daily]]))), j(want));
  t('AC12 every daily brake is a quarter of its monthly budget', Object.values(SPEND_ROWS).every((r) => r.daily * 4 === r.monthly), true);
  t('AC12 the budgets total $44', Object.values(SPEND_ROWS).reduce((s, r) => s + r.monthly, 0), 4400);
  t('AC12 any other repo has $0 and no brake', j(spendRow('acme__other')), j(DEFAULT_ROW));
  t('per-call limit is $0.10, $0.25 for studia-zendesk', `${spendRow('voicepa').perCall} ${spendRow('studia-zendesk').perCall}`, '10 25');
  t('a slug or owner/name reads as the repo name', `${repoName('bigbenjoman__voicepa')} ${repoName('acme/Pr-Ninja')}`, 'voicepa pr-ninja');
  t('the rows are frozen', Object.isFrozen(SPEND_ROWS) && Object.isFrozen(SPEND_ROWS.voicepa), true);
}

// The machine ceiling row.
t('spend-ceiling-usd takes dollars', benchSettingError('spend-ceiling-usd', '10'), null);
t('spend-ceiling-usd refuses a $ sign', /`spend-ceiling-usd` is "\$10"/.test(benchSettingError('spend-ceiling-usd', '$10')), true);
t('a ceiling is read exactly, never rounded up', j([ceilingCents('10'), ceilingCents('0.29'), ceilingCents('0.015'), ceilingCents('0.0000019')]), j([{ units: 10_000_000, cents: 1000 }, { units: 290_000, cents: 29 }, { units: 15_000, cents: 1.5 }, { units: 1, cents: 0.0001 }]));
{
  const dir = fresh();
  t('a $0.015 ceiling grants 1 cent', !!reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1, dir, now: clock(NOW), ceiling: '0.015' }).id, true);
  t('and refuses a second, which would make 2 cents', /would pass this computer's monthly ceiling/.test(reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1, dir, now: clock(NOW), ceiling: '0.015' }).refused), true);
}

// AC1 to AC3, AC9, AC11, in process.
{
  const dir = fresh();
  const r = reserve({ repo: 'voicepa', ticket: 'V-1', cents: 8, dir, now: clock(NOW), ceiling: '10' });
  t('AC1 a request under every limit is granted with an id and its size', `${/^sp-/.test(r.id)} ${r.cents} ${r.repo}`, 'true 8 voicepa');
  t('AC1 the grant is in the ledger', readLedger(ledgerFile(dir)).filter((e) => e.kind === 'reserve').length, 1);
  t('AC2 over the per-call limit is refused naming it', reserve({ repo: 'voicepa', ticket: 'V-1', cents: 11, dir, now: clock(NOW), ceiling: '10' }).refused, "$0.11 is over voicepa's per-call limit of $0.10");
  t('AC2 studia-zendesk takes up to $0.25 a call', !!reserve({ repo: 'studia-zendesk', ticket: 'Z-1', cents: 25, dir, now: clock(NOW), ceiling: '10' }).id, true);
  t('AC9 a $0 budget refuses any reservation', reserve({ repo: 'desk-skills', ticket: 'DS-1', cents: 1, dir, now: clock(NOW), ceiling: '10' }).refused, "desk-skills's monthly budget is $0");
  t('AC11 a row with no daily brake is refused naming it', reserve({ repo: 'acme', ticket: 'A-1', cents: 1, dir, now: clock(NOW), ceiling: '10', rows: { acme: { monthly: 100, perCall: 10 } } }).refused, "acme's spend row has no daily brake");
  t('an unset machine ceiling is refused naming the row', /no `spend-ceiling-usd` row/.test(reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1, dir, now: clock(NOW), ceiling: null }).refused), true);
  t('a size that is not whole cents is refused', /not a whole number of cents/.test(reserve({ repo: 'voicepa', ticket: 'V-1', cents: 1.5, dir, now: clock(NOW), ceiling: '10' }).refused), true);
}
{
  // AC3 daily brake: gygg-platform's is $0.25.
  const dir = fresh();
  const go = (cents, at = NOW) => reserve({ repo: 'gygg-platform', ticket: 'G-1', cents, dir, now: clock(at), ceiling: '10' });
  go(10); go(10);
  t('AC3 passing the daily brake is refused naming it', go(10).refused, "$0.10 would pass gygg-platform's daily brake: $0.20 of $0.25 spent today (UTC)");
  t('AC3 a size that fits under the brake is still granted', !!go(5).id, true);
  t('the brake is per UTC day', !!go(10, NOW + 86_400_000).id, true);
  // AC3 monthly budget: $1 a month. $0.35 so far; $0.10 a day for six more days makes $0.95.
  for (let d = 2; d <= 7; d++) go(10, NOW + d * 86_400_000);
  t('AC3 passing the monthly budget is refused naming it', go(10, NOW + 8 * 86_400_000).refused, "$0.10 would pass gygg-platform's monthly budget: $0.95 of $1.00 spent this month");
  t('a new month starts at nothing', !!go(10, Date.parse('2027-01-02T00:00:00Z')).id, true); // fixture-date-ok: passed as the clock, not compared with the real one
}
{
  // AC3 machine ceiling: $0.15 across every repo on this computer.
  const dir = fresh();
  reserve({ repo: 'voicepa', ticket: 'V-1', cents: 10, dir, now: clock(NOW), ceiling: '0.15' });
  t('AC3 passing the machine ceiling is refused naming it', reserve({ repo: 'pr-ninja', ticket: 'P-1', cents: 10, dir, now: clock(NOW), ceiling: '0.15' }).refused, "$0.10 would pass this computer's monthly ceiling: $0.10 of $0.15 spent this month");
}

// AC5 to AC7: settle, expiry, freeze.
{
  const dir = fresh();
  const r = reserve({ repo: 'voicepa', ticket: 'V-2', cents: 10, dir, now: clock(NOW), ceiling: '10' });
  const s = settle({ id: r.id, cents: 3, dir, now: clock(NOW + 60_000) });
  t('AC5 a settle records the actual', `${s.counts} ${s.frozen}`, '3 false');
  t('AC5 the actual replaces the reserved amount', totals(readLedger(ledgerFile(dir)), NOW + 120_000).repos.voicepa.month, 3);
  t('a second settle is refused', /already settled/.test(settle({ id: r.id, cents: 4, dir, now: clock(NOW) }).error), true);
  t('an unknown id is refused', settle({ id: 'sp-nope', cents: 1, dir }).error, 'no reservation sp-nope in the ledger');

  const u = reserve({ repo: 'voicepa', ticket: 'V-3', cents: 9, dir, now: clock(NOW), ceiling: '10' });
  const later = NOW + UNSETTLED_MS + 1;
  const row = reservations(readLedger(ledgerFile(dir)), later).find((x) => x.id === u.id);
  t('AC6 unsettled past 30 minutes counts at its reserved size', `${row.state} ${row.counts}`, 'unsettled 9');
  settle({ id: u.id, cents: 1, dir, now: clock(later) });
  t('AC6 a late settle never lowers it', reservations(readLedger(ledgerFile(dir)), later).find((x) => x.id === u.id).counts, 9);

  const f = reserve({ repo: 'voicepa', ticket: 'V-4', cents: 4, dir, now: clock(NOW), ceiling: '10' });
  t('AC7 exactly 1.5 times its reservation does not freeze', settle({ id: f.id, cents: 6, dir, now: clock(NOW) }).frozen, false);
  const g = reserve({ repo: 'voicepa', ticket: 'V-5', cents: 4, dir, now: clock(NOW), ceiling: '10' });
  t('AC7 over 1.5 times its reservation freezes the repo', settle({ id: g.id, cents: 4 * FREEZE_RATIO + 0.1, dir, now: clock(NOW) }).frozen, true);
  t('AC7 a frozen repo is refused for the rest of the day', /voicepa is frozen for the rest of 2026-12-10/.test(reserve({ repo: 'voicepa', ticket: 'V-6', cents: 1, dir, now: clock(NOW + 3_600_000), ceiling: '10' }).refused), true);
  t('AC7 another repo is not frozen', !!reserve({ repo: 'pr-ninja', ticket: 'P-1', cents: 1, dir, now: clock(NOW), ceiling: '10' }).id, true);
  t('AC7 the freeze ends with the day', !!reserve({ repo: 'voicepa', ticket: 'V-6', cents: 1, dir, now: clock(NOW + 86_400_000), ceiling: '10' }).id, true);

  // AC10: the digest lines, and the page they go on. voicepa today: 3 + 9 (late) + 6 + 6.1 cents; the
  // month adds tomorrow's 1 cent.
  const lines = digestLines(readLedger(ledgerFile(dir)), NOW + 60_000);
  t('AC10 one line per repo with rows this month', j(lines), j([
    'pr-ninja: $0.01 of $12.00 this month; $0.01 of $3.00 today',
    'voicepa: $0.25 of $20.00 this month; $0.24 of $5.00 today (frozen today)',
  ]));
  const page = renderPage({ slot: '2026-12-10T17:00', since: null, groups: [], bin: '/b', leversPage: 'file:///l', spend: lines }); // fixture-date-ok: a slot label, read on no clock
  t('AC10 a page with nothing else still shows the spend lines', page.includes('## Spend on paid test calls\n\n- pr-ninja: $0.01 of $12.00 this month'), true);
  t('AC10 no ledger rows, no spend section', renderPage({ slot: '2026-12-10T17:00', since: null, groups: [], bin: '/b', leversPage: 'file:///l' }).includes('Spend'), false); // fixture-date-ok: a slot label, read on no clock
  t('AC10 last month\'s rows are not shown', j(digestLines(readLedger(ledgerFile(dir)), Date.parse('2027-01-05T00:00:00Z'))), '[]'); // fixture-date-ok: passed as the clock, not compared with the real one
}

// Fractional settlements add up exactly: twenty 0.8-cent calls are 16 cents, so 9 more meets forewatt's
// 25-cent brake exactly, and 10 more passes it.
{
  const dir = fresh();
  for (let i = 0; i < 20; i++) {
    const r = reserve({ repo: 'forewatt', ticket: 'F-1', cents: 1, dir, now: clock(NOW), ceiling: '10' });
    settle({ id: r.id, cents: 0.8, dir, now: clock(NOW) });
  }
  t('fractional settlements total exactly', totals(readLedger(ledgerFile(dir)), NOW).repos.forewatt.today, 16);
  t('a reservation over the exact remainder is refused', /would pass forewatt's daily brake/.test(reserve({ repo: 'forewatt', ticket: 'F-2', cents: 10, dir, now: clock(NOW), ceiling: '10' }).refused), true);
  t('a reservation meeting the brake exactly is granted', !!reserve({ repo: 'forewatt', ticket: 'F-2', cents: 9, dir, now: clock(NOW), ceiling: '10' }).id, true);
  const fine = reserve({ repo: 'voicepa', ticket: 'V-9', cents: 5, dir, now: clock(NOW), ceiling: '10' });
  t('a cost to a ten-thousandth of a cent is taken as given', settle({ id: fine.id, cents: 4.0001, dir, now: clock(NOW) }).counts, 4.0001);
  // AC5: a token-priced cost (1,234 tokens at $0.15 per million is 0.01851 cents) settles, rounded up.
  const tok = reserve({ repo: 'voicepa', ticket: 'V-10', cents: 1, dir, now: clock(NOW), ceiling: '10' });
  const tokSettled = settle({ id: tok.id, cents: 0.01851, dir, now: clock(NOW) });
  t('AC5 a cost finer than a ten-thousandth of a cent settles, rounded up', `${tokSettled.error ?? ''}${tokSettled.counts}`, '0.0186');
  t('AC5 the rounded-up actual replaces the reserved amount', reservations(readLedger(ledgerFile(dir)), NOW).find((x) => x.id === tok.id).counts, 0.0186);
  t('AC5 totals stay exact with it', totals(readLedger(ledgerFile(dir)), NOW).repos.voicepa.today, 4.0187);
  // AC7: an overrun given finer than a ten-thousandth of a cent still freezes the repo.
  const dir2 = fresh();
  const over = reserve({ repo: 'voicepa', ticket: 'V-11', cents: 4, dir: dir2, now: clock(NOW), ceiling: '10' });
  t('AC7 a fine-grained overrun settles and freezes', settle({ id: over.id, cents: 6.00001, dir: dir2, now: clock(NOW) }).frozen, true);
  t('AC7 the repo is frozen after it', /voicepa is frozen/.test(reserve({ repo: 'voicepa', ticket: 'V-12', cents: 1, dir: dir2, now: clock(NOW), ceiling: '10' }).refused), true);
  const lines2 = readLedger(ledgerFile(dir2));
  t('AC7 the freeze is written in the settle line itself, one write', j(lines2.filter((e) => e.kind !== 'reserve').map((e) => [e.kind, e.freeze?.repo, e.freeze?.day])), j([['settle', 'voicepa', '2026-12-10']]));
  t('AC7 a standalone freeze line is still read', frozenToday([{ kind: 'freeze', repo: 'pr-ninja', day: '2026-12-10' }], 'pr-ninja', NOW), true);
  // A finite cost too large to sum exactly is refused, never written (it would overflow to a null cost).
  const huge = reserve({ repo: 'pr-ninja', ticket: 'P-9', cents: 1, dir: dir2, now: clock(NOW), ceiling: '10' });
  t('a cost too large to record is refused', settle({ id: huge.id, cents: 2e304, dir: dir2, now: clock(NOW) }).error, 'the actual cost 2e+304 is too large to record');
  t('and leaves the reservation unsettled, so it can still be settled', settle({ id: huge.id, cents: 1, dir: dir2, now: clock(NOW) }).counts, 1);
}

// The CLI, and AC4: parallel reservers under one lock.
const run = (args, env) => new Promise((done) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => done({ code, out, err }));
});
{
  const dir = fresh();
  const env = { DESK_SPEND_DIR: dir, DESK_MACHINE: machine(dir, '10') };
  const ok = await run(['reserve', 'bigbenjoman__voicepa', 'V-1', '5'], env);
  if (ok.code !== 0) { console.log(`FAIL CLI reserve exited ${ok.code}: ${ok.err}`); process.exit(1); }
  t('CLI reserve prints the grant', `${ok.code} ${JSON.parse(ok.out).cents} ${JSON.parse(ok.out).repo}`, '0 5 voicepa');
  const no = await run(['reserve', 'voicepa', 'V-1', '50'], env);
  t('CLI a refusal exits REFUSED_EXIT naming the limit', `${no.code} ${no.err.trim()}`, `${REFUSED_EXIT} desk-spend: refused: $0.50 is over voicepa's per-call limit of $0.10`);
  const st = await run(['settle', JSON.parse(ok.out).id, '2.4'], env);
  t('CLI settle takes fractional cents', `${st.code} ${JSON.parse(st.out).counts}`, '0 2.4');
  const unset = await run(['reserve', 'voicepa', 'V-1', '1'], { DESK_SPEND_DIR: dir, DESK_MACHINE: machine(fresh(), null) });
  t('CLI an unset ceiling refuses', `${unset.code} ${/no `spend-ceiling-usd` row/.test(unset.err)}`, `${REFUSED_EXIT} true`);
  const status = await run(['status'], env);
  t('CLI status prints the digest lines', status.out.trim(), 'voicepa: $0.02 of $20.00 this month; $0.02 of $5.00 today');

  // AC4: $0.15 already spent today on forewatt ($0.25 brake), then two at once that together pass it.
  const dir2 = fresh();
  const env2 = { DESK_SPEND_DIR: dir2, DESK_MACHINE: machine(dir2, '10') };
  const today = new Date().toISOString();
  mkdirSync(dir2, { recursive: true });
  appendFileSync(ledgerFile(dir2), `${j({ kind: 'reserve', id: 'sp-seed', repo: 'forewatt', ticket: 'F-0', cents: 15, at: today })}\n`);
  const pair = await Promise.all([run(['reserve', 'forewatt', 'F-1', '10'], env2), run(['reserve', 'forewatt', 'F-2', '10'], env2)]);
  t('AC4 of two concurrent requests passing the brake, exactly one is granted', j(pair.map((r) => r.code).sort()), j([0, REFUSED_EXIT]));
  const dir3 = fresh();
  const env3 = { DESK_SPEND_DIR: dir3, DESK_MACHINE: machine(dir3, '10') };
  const many = await Promise.all(Array.from({ length: 8 }, (_, i) => run(['reserve', 'forewatt', `F-${i}`, '10'], env3)));
  t('AC4 eight parallel reservers on a $0.25 brake: exactly two granted', many.filter((r) => r.code === 0).length, 2);
  t('AC4 the ledger holds only the granted ones', readLedger(ledgerFile(dir3)).length, 2);
}

// AC8: a paid handler refused a reservation stops with one ask naming the budget, and is not run again.
// The pass reserves before the handler is given its key (host-actions.mjs spendLedger).
{
  const dir = fresh();
  const spendDir = join(dir, 'spend');
  const paid = {
    id: 'fixture-paid', capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'],
    params: { model: { type: 'string' }, max_tokens: { type: 'integer' }, purpose: { type: 'string' }, cents: { type: 'integer', min: 1, max: 100 } },
    run: () => ({ bin: 'node', args: [join(DESK_CODE, 'bin', 'desk-spend.mjs'), 'status', 'forewatt'], env: { DESK_SPEND_DIR: spendDir } }),
  };
  const reg = createRegistry([paid]);
  const hostDir = join(dir, 'host');
  const call = (head, cents) => handleRequest({ key: 'F-9', head, handler: 'fixture-paid', params: { model: 'm', max_tokens: 10, purpose: 'record', cents } },
    { enabled: ['fixture-paid'], dir: hostDir, registry: reg, smokeTier: ['m'], spend: spendLedger({ repo: 'forewatt', key: 'F-9', ceiling: '10', dir: spendDir }) });
  const r = call('h1', 50);
  t('AC8 a refused reservation comes back as a spend refusal naming the budget', `${r.ok} ${r.spend}`, "false $0.50 is over forewatt's per-call limit of $0.10");
  const log = readFileSync(logFile(hostDir), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('AC8 it is logged as spend-refused', `${log.length} ${log[0].outcome}`, '1 spend-refused');
  t('AC8 the run is recorded, so the pass never runs it again at that head', !!actionRecord(hostDir, 'F-9', 'h1', 'fixture-paid'), true);
  t('AC8 nothing was reserved', readLedger(ledgerFile(spendDir)).length, 0);
  const ok = call('h2', 5);
  t('a granted reservation runs as before', `${ok.ok} ${ok.spend ?? 'none'}`, 'true none');
  t('DS-1176 and its reservation is in the ledger before the call ran', readLedger(ledgerFile(spendDir)).map((e) => `${e.kind} ${e.ticket} ${e.cents}`).join(), 'reserve F-9 5');
  t('a failure that is not the ledger\'s is not a spend refusal', spendRefusal({ code: REFUSED_EXIT, err: 'something else' }), null);
  t('a refusal line on another exit code is not a spend refusal', spendRefusal({ code: 1, err: 'desk-spend: refused: x' }), null);
  t('AC8 the pass puts a refused reservation to the person as one ask naming the budget', hostActionAsk('fixture-paid', r), "host action fixture-paid stopped on the spend budget, so no paid call was made: $0.50 is over forewatt's per-call limit of $0.10");
  t('a failure that is not the ledger\'s is put to the person as a failure', hostActionAsk('fixture-paid', { ok: false, error: 'handler fixture-paid exited 1' }), 'host action fixture-paid did not run to the end: handler fixture-paid exited 1');
  t('a run that finished asks nothing', hostActionAsk('fixture-paid', ok), null);
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
