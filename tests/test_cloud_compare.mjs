// suite: cloud vs local (a cloud session's token record, desk-q cloud-vs-local)
// layer: L1
// covers: desk/bin/cloud-compare.mjs desk/bin/worker-cost.mjs desk/bin/cloud-worker.mjs desk/bin/phase0-report.mjs
// A ticket's per-ticket row records where it ran and its tokens by kind with the model, a cloud
// session's as unread with the reason, the record a session's end wrote read back; and the Cloud vs
// local comparison on fixture rows, a cloud ticket with unreadable usage among them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ticketRows } from '../desk/bin/phase0-report.mjs';
import { recordEnded, CLOUD_TOKENS_UNKNOWN, CLOUD_USAGE_WHY } from '../desk/bin/cloud-worker.mjs';
import { logTokenUse, noTokens, tokenRecord, NO_RESULT_WHY, NO_RUN_WHY } from '../desk/bin/worker-cost.mjs';
import * as C from '../desk/bin/cloud-compare.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-01T12:00:00Z');
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
const S = scratch('desk-cloud-compare-');
mkdirSync(join(S, 'logs'), { recursive: true });
const log = (name, ...lines) => writeFileSync(join(S, 'logs', name), `${lines.join('\n')}\n`);
const say = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const result = (modelUsage) => JSON.stringify({ type: 'result', is_error: false, duration_ms: 1000, total_cost_usd: 1, modelUsage });
const OPUS = { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 1000, cacheCreationInputTokens: 200 };
const HAIKU = { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };

// ---- AC1: one log's tokens by kind, and a ticket's record ---------------------------------------
const one = logTokenUse(result({ 'claude-opus-5-5': OPUS, 'claude-haiku-5-5': HAIKU }));
t('AC1 a log\'s tokens by kind: fresh input apart from cache reads and writes', [one.input, one.output, one.cache_read, one.cache_write], [110, 55, 1000, 200]);
t('AC1 a log with no result event has no reading', logTokenUse(say('AUTOPILOT_STAGE: 3/9 implement')), null);
t('AC1 a ticket\'s record names the model that ran most of its tokens', tokenRecord([one, one]),
  { input: 220, output: 110, cache_read: 2000, cache_write: 400, model: 'claude-opus-5-5', why: null });
t('AC1 a run with no result event leaves every figure null with the reason, never 0', tokenRecord([one, null]),
  { input: null, output: null, cache_read: null, cache_write: null, model: null, why: NO_RESULT_WHY });
t('AC1 a cloud session\'s record is the same shape, each figure null with the reason', noTokens(CLOUD_USAGE_WHY),
  { input: null, output: null, cache_read: null, cache_write: null, model: null, why: CLOUD_USAGE_WHY });

// ---- AC1: the record a session's end wrote (pass.mjs; test_pass_spawns.sh checks the pass writes it) --
// Its reason differs from the fallback's, so the row is seen to read it rather than fall back.
const ENDED = noTokens(`${CLOUD_USAGE_WHY} (as it ended)`);
recordEnded(S, [{ key: 'C-1', session: 'session_c1', name: 'widgets-ticket-C-1', url: 'https://claude.ai/code/session_c1', branch: 'feat/C-1', head: null, at: iso(1), via: 'none', writer: null, unclaimed: null, usage: ENDED }], NOW);

// ---- fixture batch: three local tickets, two cloud, one pinned to the cloud that never started, one never started --
log('L-1.log', say('AUTOPILOT_STAGE: 3/9 implement'), result({ 'claude-opus-5-5': OPUS, 'claude-haiku-5-5': HAIKU }));
log('L-2.log', say('AUTOPILOT_PARK: which price?'), result({ 'claude-opus-5-5': OPUS }));
log('L-3.log', say('AUTOPILOT_STAGE: 3/9 implement'));
const queue = join(S, 'queue.json');
const cloud = (n, o = {}) => ({ session: `session_c${n}`, url: `https://claude.ai/code/session_c${n}`, started: iso(2), ...o });
writeFileSync(queue, JSON.stringify({ tickets: {
  'L-1': { key: 'L-1', state: 'done', added_at: iso(3), merged_at: iso(1), branch: 'feat/L-1', fix_tries: [{ try: 1, kind: 'checks', at: iso(2) }] },
  'L-2': { key: 'L-2', state: 'parked', added_at: iso(3), branch: 'feat/L-2' },
  'L-3': { key: 'L-3', state: 'done', added_at: iso(2), merged_at: iso(1), branch: 'feat/L-3' },
  'C-1': { key: 'C-1', state: 'done', location: 'cloud', added_at: iso(3), merged_at: iso(2), branch: 'feat/C-1', cloud: cloud(1, { pr_at: iso(2) }) },
  'C-2': { key: 'C-2', state: 'running', location: 'cloud', added_at: iso(2), branch: 'feat/C-2', cloud: cloud(2) },
  'Q-1': { key: 'Q-1', state: 'queued', added_at: iso(1) },
  'P-1': { key: 'P-1', state: 'queued', location: 'cloud', added_at: iso(1) },
  'O-1': { key: 'O-1', state: 'done', added_at: iso(30), merged_at: iso(29) },
} }));
const got = ticketRows({ queue, state: S, slug: 'acme__widgets', since: NOW - 7 * DAY, until: NOW });
const row = (k) => got.rows.find((r) => r.key === k);
t('the window holds the tickets admitted in it', got.rows.map((r) => r.key).sort(), ['C-1', 'C-2', 'L-1', 'L-2', 'L-3', 'P-1', 'Q-1']);
t('AC1 a local row records where it ran and its tokens with the model', [row('L-1').location, row('L-1').tokens],
  ['local', { input: 110, output: 55, cache_read: 1000, cache_write: 200, model: 'claude-opus-5-5', why: null }]);
t('AC1 a cloud row records its tokens as unread, from the record its end wrote', [row('C-1').location, row('C-1').tokens], ['cloud', ENDED]);
t('AC1 a running cloud row, not yet ended, says the same', [row('C-2').location, row('C-2').tokens], ['cloud', noTokens(CLOUD_USAGE_WHY)]);
t('a ticket pinned to the cloud that never started has no run', [row('P-1').location, row('P-1').runs, row('P-1').tokens.why], ['cloud', 0, NO_RUN_WHY]);
t('AC1 a local run with no result event says why its tokens are null', row('L-3').tokens.why, NO_RESULT_WHY);
t('AC1 a ticket no worker ran says so', row('Q-1').tokens.why, NO_RUN_WHY);

// ---- AC2: the comparison ---------------------------------------------------------------------
// The ledger has C-2 parked since its admission, and L-1 parked before it, which is not this round's.
const events = [{ type: 'parked', key: 'C-2', at: iso(1) }, { type: 'parked', key: 'L-1', at: iso(10) }, { type: 'spawned', key: 'L-3', at: iso(1) }];
const parked = C.ledgerParked(events, got.rows);
t('AC2 a park the ledger has since the ticket\'s admission counts, one before it does not', [...parked], ['C-2']);
const res = C.compare([{ slug: 'acme__widgets', rows: got.rows, parked, ledger: true }]);
const fig = (l) => res[0].figures.find((f) => f.location === l);
t('AC2 one row per location, tickets that never started (one pinned to the cloud) left out', res[0].figures.map((f) => [f.location, f.started]), [['cloud', 2], ['local', 3]]);
t('AC2 local: merged, tokens over those read (1 of 2), median hours, fix tries, park rate',
  [fig('local').merged, fig('local').tokens, fig('local').admit_to_merge_h, Math.round(fig('local').fix_tries * 100), Math.round(fig('local').park_rate * 100)],
  [2, { per: 1365, read: 1, of: 2 }, 36, 33, 33]);
t('AC2 AC3 cloud: tokens unread, never 0, beside its other figures',
  [fig('cloud').merged, fig('cloud').tokens, fig('cloud').admit_to_merge_h, fig('cloud').fix_tries, fig('cloud').park_rate],
  [1, { per: null, read: 0, of: 1 }, 24, 0, 0.5]);
t('AC2 the tokens cell', [C.tokensCell(fig('cloud')), C.tokensCell(fig('local'))], [CLOUD_TOKENS_UNKNOWN, '1k (1 of 2)']);
const bare = C.compare([{ slug: 'acme__widgets', rows: got.rows }])[0].figures;
t('AC2 with no ticket ledger a cloud park rate is partial, a local one is not', bare.map((f) => [f.location, f.park_rate_partial]), [['cloud', true], ['local', false]]);
t('AC2 a partial park rate is marked in the table', C.compareText([{ slug: 'acme__widgets', figures: bare }], { days: 7, until: NOW }).split('\n')[3].trim().endsWith(`0% ${C.PARTIAL}`), true);
t('AC2 a repo with nothing started has no row', C.compare([{ slug: 'acme__gadgets', rows: [row('Q-1')] }]), []);

const text = C.compareText(res, { days: 7, until: NOW }).split('\n');
t('AC2 the table heads its columns', /REPO\s+WHERE\s+STARTED\s+MERGED\s+TOKENS \/ MERGED\s+ADMIT TO MERGE\s+FIX TRIES \/ TICKET\s+PARK RATE/.test(text[2]), true);
t('AC2 a row per location per repo', text.slice(3, 5).map((l) => l.trim().split(/\s{2,}/)),
  [['widgets', 'cloud', '2', '1', 'unknown (cloud)', '24.0h', '0.00', '50%'], ['widgets', 'local', '3', '2', '1k (1 of 2)', '36.0h', '0.33', '33%']]);
t('AC3 the notes say why a cloud ticket\'s tokens are unknown', text.some((l) => l.includes(CLOUD_USAGE_WHY)), true);
t('AC2 nothing started says so', C.compareText([], { days: 7, until: NOW }).includes('no ticket admitted in the window has started'), true);

// ---- the command ------------------------------------------------------------------------------
t('the window is 7 days unless --days says', [C.parseArgs([]), C.parseArgs(['--days', '30', '--json'])], [{ days: 7, json: false }, { days: 30, json: true }]);
t('a bad argument is a usage error', [C.parseArgs(['--days', '0']), C.parseArgs(['--days']), C.parseArgs(['x'])], [null, null, null]);
const outs = [];
let asked = null;
const read = (w) => { asked = w; return { repos: [{ slug: 'acme__widgets', rows: got.rows, parked, ledger: true }], unread: [] }; };
t('the command prints the table', [C.cli([], { out: (s) => outs.push(s), now: NOW, read }), outs[0].split('\n')[0].startsWith('Cloud vs local: tickets admitted in the 7 day(s)')], [0, true]);
t('it reads the window it was given', asked, { since: NOW - 7 * DAY, until: NOW });
C.cli(['--json', '--days', '3'], { out: (s) => outs.push(s), now: NOW, read });
const json = JSON.parse(outs[1]);
t('--json carries the figures, a cloud ticket\'s tokens null', [json.days, json.repos[0].figures[0].location, json.repos[0].figures[0].tokens.per], [3, 'cloud', null]);
t('a usage error exits 2', C.cli(['--nope'], { out: () => {}, err: () => {}, now: NOW, read }), 2);

console.log(fails ? `${fails} FAILED` : 'all checks passed');
process.exit(fails ? 1 : 0);
