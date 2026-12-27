// suite: Usage & costs' first read after desk-ui starts: many worker logs with no line in the token log, what it adds them up to, and what else the server answers meanwhile
// layer: L2
// covers: desk/bin/desk-ui-costs.mjs desk/bin/desk-ui.mjs desk/bin/token-log.mjs
// `desk-ui.mjs serve` runs in a process of its own over a throwaway HOME (desk_ui_serve.mjs). One repo's
// LOGS worker logs are one file under many names, each its own ticket's round, so what they come to is
// known and reading them all takes well over ANSWER_MS.
import { linkSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { world } from './desk_q_setup.mjs';
import { serveUi } from './desk_ui_serve.mjs';

const LOGS = 140, PADDING = 2000, PROBE_MS = 50, ANSWER_MS = 1000;
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const W = world();
const SLUG = 'acme__desk-skills', MODEL = 'claude-opus-5-5', SESSION = 's-1';
const logs = join(W.env.HOME, '.desk-autopilot', SLUG, 'logs');
mkdirSync(logs, { recursive: true });
const j = (o) => `${JSON.stringify(o)}\n`;
const roundLog = (padding) => j({ type: 'desk_spawn', session: SESSION, stage: '0', model: 'default', effort: 'high', at: new Date().toISOString() })
  + j({ type: 'system', subtype: 'init', session_id: SESSION, model: MODEL, cwd: '/w' })
  + j({ type: 'assistant', message: { id: 'm-1', model: MODEL, content: [{ type: 'text', text: 'Reading the queue before the next step. '.repeat(20) }] } }).repeat(padding)
  + j({ type: 'result', subtype: 'success', session_id: SESSION, duration_ms: 1000, total_cost_usd: 0.5,
    modelUsage: { [MODEL]: { inputTokens: 7, cacheCreationInputTokens: 90, cacheReadInputTokens: 900, outputTokens: 3 } } });
writeFileSync(join(logs, 'C-0.log'), roundLog(PADDING));
for (let i = 1; i < LOGS; i++) linkSync(join(logs, 'C-0.log'), join(logs, `C-${i}.log`));
// A log that names no session, as it cannot be read at all.
writeFileSync(join(logs, 'N-1.log.round1.gz'), 'not gzip');
// A log the token log has a line for, newer than it: its session is read, and its text not yet.
const AT = new Date(Date.now() - 60_000), known = join(logs, 'K-1.log.round1.gz'), zipped = gzipSync(roundLog(1));
writeFileSync(known, zipped);
utimesSync(known, AT, AT);
const costs = join(W.env.HOME, '.desk-autopilot', 'costs');
mkdirSync(costs, { recursive: true });
writeFileSync(join(costs, 'tokens.jsonl'), j({ v: 1, at: new Date().toISOString(), repo: SLUG, batch: null, ticket: 'K-1', session: SESSION, round: 1, caller: 'worker', model: MODEL,
  tokens: { cache_read: 900, cache_write: 90, input: 7, output: 3 }, usd: 0.5, preflight_usd: 0, ms: 1000 }));

const timed = async (server) => { const from = performance.now(), { status } = await server.get('/api/health'); return { status, ms: Math.round(performance.now() - from) }; };
// The slowest Health read is the first after a start, which starts its reader thread. What it takes on this
// machine with no Costs read is timed on a server of its own: where that alone is over half ANSWER_MS, as on a
// slow runner, the wait allowed beside Costs is twice it.
const other = await serveUi(world()), alone = (await timed(other)).ms;
await other.stop();
const ALLOWED_MS = Math.max(ANSWER_MS, 2 * alone);

const ui = await serveUi(W);
const health = () => timed(ui);
const read = async (path) => { const r = await ui.get(path); return { status: r.status, ...JSON.parse(r.text) }; };
const from = performance.now();
let took = null;
const first = read('/api/costs?days=14').then((r) => { took = Math.round(performance.now() - from); return r; });
const beside = [];
while (took === null) {
  beside.push(await health());
  await new Promise((r) => { setTimeout(r, PROBE_MS); });
}
const c = await first;
const worst = Math.max(...beside.map((h) => h.ms));
console.log(`     the first Costs read took ${took} ms, and the slowest of the ${beside.length} Health reads beside it ${worst} ms; a first Health read with no Costs read took ${alone} ms`);
t(`AC1 every Health read made during the first Costs read is answered within ${ALLOWED_MS} ms`, [beside.every((h) => h.status === 200), worst <= ALLOWED_MS || `${worst} ms`], [true, true]);
t('that read outlasts the wait allowed, so one that held Health would fail it', took > ALLOWED_MS || `${took} ms`, true);
const all = LOGS + 1;
t('AC2 it adds up every log\'s tokens and dollars', [c.status, c.tokens.total.rounds, c.tokens.total.unknown, c.tokens.total.tokens, c.tokens.total.usd],
  [200, all, 0, { cache_read: 900 * all, cache_write: 90 * all, input: 7 * all, output: 3 * all }, 0.5 * all]);
const ticket = await read(`/api/repos/${SLUG}/tickets/C-5/cost`);
t('a ticket\'s Cost tab counts its round the same', [ticket.status, ticket.key, ticket.rounds.map((r) => [r.round, r.total, r.usd])], [200, 'C-5', [[1, 1000, 0.5]]]);

// The line goes and the log is cut short under the same size and time, so its text is read now and fails.
writeFileSync(join(costs, 'tokens.jsonl'), '');
writeFileSync(known, Buffer.alloc(zipped.length));
utimesSync(known, AT, AT);
const again = await read('/api/costs?days=14');
t('AC4 a log whose session is known and whose text cannot be read is an unknown round, and one that names no session is left out',
  [again.status, again.tokens.total.rounds, again.tokens.total.unknown, again.tokens.total.total], [200, all, 1, 1000 * LOGS]);
t('the server wrote no error', [ui.ended(), ui.err()], [null, '']);
await ui.stop();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
