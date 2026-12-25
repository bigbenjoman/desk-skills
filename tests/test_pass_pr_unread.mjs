// suite: pass phase: a PR no pass can read (its spell, and the one needs-you item it becomes)
// layer: L2
// covers: desk/bin/pass/pr-unread.mjs desk/bin/desk-q-waits.mjs desk/bin/unblock-asks.mjs desk/bin/needs-you.mjs
// The decision over plain tickets, then one repo's queue holding the record it writes, listed by
// needs-you's own collect. Scratch HOME only; nothing reads GitHub.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('pr-unread-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'CLAUDE_CODE_SESSION_ID' || k === 'CLAUDE_CONFIG_DIR') delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_PLATFORM: 'none', DESK_LOCK_DIR: join(T, 'locks') });
const { UNREAD_LIMIT_MS, decideUnread, prUnreads } = await import(join(BIN, 'pass', 'pr-unread.mjs'));

const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();
const AT = ago(0);
const done = (pr, more = {}) => ({ key: `K-${pr}`, state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: true, head: `h${pr}`, checks: [] }, ...more });
// One pass over ticket `x`, whose read failed for `why` (undefined: it was read): what was set, and what was said.
function pass(x, why, { dry = false, unread = [], held = () => null } = {}) {
  const u = prUnreads(held);
  if (why !== undefined) u.note(x.result.pr, why);
  const acts = [...decideUnread({ tickets: { [x.key]: x }, why: u.why, unread: new Set(unread), dry, at: AT })];
  const field = acts.find((a) => a.type === 'set')?.fields[0];
  return { rec: field === undefined ? undefined : JSON.parse(field.slice('pr_unread='.length)), out: acts.filter((a) => a.type === 'out').length, waits: acts.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => a.line) };
}

const spell = (pr, ms, more = {}) => ({ pr, since: ago(ms), why: 'HTTP 502', ...more });
t('the first pass that cannot read a PR records since when and why, and says it once', pass(done(7), 'gh: x\nHTTP 502'), { rec: { pr: 7, since: AT, why: 'HTTP 502' }, out: 1, waits: [] });
t('a later pass inside the hour writes and says nothing', pass(done(7, { pr_unread: spell(7, 20 * 60000) }), 'HTTP 502'), { out: 0, waits: [] });
const past = pass(done(7, { pr_unread: spell(7, UNREAD_LIMIT_MS) }), 'HTTP 504');
t('AC3 at the hour it is the person\'s, with the read\'s reason now', [past.rec, past.waits.length, /HTTP 504/.test(past.waits[0])], [{ ...spell(7, UNREAD_LIMIT_MS), why: 'HTTP 504', asked: AT }, 1, true]);
t('AC3 once asked, its record is not reworded, so the item stays the same one', pass(done(7, { pr_unread: past.rec }), 'HTTP 500').rec, undefined);
t('the first read of it drops the record', pass(done(7, { pr_unread: past.rec })).rec, null);
t('a PR never unread is left alone', pass(done(7)), { out: 0, waits: [] });
t('a read held back for GitHub\'s budget neither starts, ages nor ends a spell', [pass(done(7), 'x', { held: () => 'resets at 10:00' }).rec, pass(done(7, { pr_unread: spell(7, UNREAD_LIMIT_MS) }), 'x', { held: () => 'resets at 10:00' }).rec, pass(done(7, { pr_unread: spell(7, 1000) }), undefined, { unread: [7] }).rec], [undefined, undefined, undefined]);
t('another PR on the ticket starts afresh', pass(done(8, { pr_unread: past.rec }), 'HTTP 502').rec, { pr: 8, since: AT, why: 'HTTP 502' });
t('a merged PR, or a requeued ticket, keeps none', [pass(done(7, { pr_unread: past.rec, pr_status: { pr: 7, state: 'MERGED' } }), 'x').rec, pass(done(7, { pr_unread: past.rec, state: 'queued' }), 'x').rec], [null, null]);
t('a dry run writes nothing', pass(done(7), 'x', { dry: true }).rec, undefined);

// ---- what the person sees ----------------------------------------------------------------------------------
const SLUG = 'acme__w';
const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
write(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 5` | x |\n');
write(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/w\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'checkout')}\` |\n`);
// `wait` moves by itself, so before the hour none of these is the person's.
const waiting = { undraft: { call: 'wait', why: 'checks still running (tests)', pr: 7, at: ago(3 * UNREAD_LIMIT_MS) } };
const tickets = { 'K-7': done(7, { ...waiting, pr_unread: past.rec }), 'K-9': done(9, { undraft: { ...waiting.undraft, pr: 9 }, pr_unread: spell(9, 60000) }) };
const QUEUE = join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json');
write(QUEUE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: Object.fromEntries(Object.entries(tickets).map(([k, x]) => [k, { added_at: ago(9 * UNREAD_LIMIT_MS), ...x }])) }));
write(join(process.env.HOME, '.desk-autopilot', SLUG, 'orchestrators', 'q.json'), JSON.stringify({ queue: QUEUE, batch: 'w', pid: 1, at: ago(60000) }));
const { collect } = await import(join(BIN, 'needs-you.mjs'));
const { prNeed } = await import(join(BIN, 'desk-q-model.mjs'));
const { prAsk } = await import(join(BIN, 'unblock-asks.mjs'));
const items = collect({ now: NOW }).items.filter((i) => /^K-/.test(i.t.key));
t('AC3 needs-you lists the PR unread past the hour once, and not the one still inside it', items.map((i) => [i.t.key, i.kind, i.since]), [['K-7', 'pr', NOW - UNREAD_LIMIT_MS]]);
t('AC3 with the read\'s reason and the command that shows it', [/^PR #7 has not been read by any pass since .* UTC, so nothing moves it on: HTTP 504\./.test(items[0]?.need), items[0]?.need.includes('gh pr view 7 --repo acme/w'), items[0]?.actions[0][0]], [true, true, 'done']);
const need = prNeed({ tickets }, tickets['K-7'], undefined, NOW);
t('the unblock map asks for that one PR to be settled', prAsk('#7', tickets['K-7'], need.why).action, 'settle #7: no pass can read it: HTTP 504');
t('a draft the person holds stays their hold', prNeed({ tickets }, { ...tickets['K-7'], undraft: { call: 'held', pr: 7 } }, undefined, NOW).why.code, 'held');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
