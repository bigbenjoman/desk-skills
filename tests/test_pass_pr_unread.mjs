// suite: pass phase: a PR no pass can read (its spell, and the one needs-you item it becomes)
// layer: L1
// covers: desk/bin/pass/pr-unread.mjs desk/bin/needs-you.mjs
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
const { BATCH_PR, UNREAD_LIMIT_MS, decideUnread, prUnreads } = await import(join(BIN, 'pass', 'pr-unread.mjs'));

const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();
const AT = ago(0);
const done = (pr, more = {}) => ({ key: `K-${pr}`, state: 'done', lane: 'A', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: true, head: `h${pr}`, checks: [] }, ...more });
// One pass over ticket `x`, whose read of PR `pr` failed for `why` (undefined: none failed). `rec` is what
// was written, 'dropped' for a record cleared and 'untouched' for none written; `read` is whether the PR's
// status was read, `other` another ticket's read in the same pass, `open` the PRs on the pass's open-PR
// list (null: the list could not be read), and `promotion` the queue's.
function pass(x, why, { pr = x?.result?.pr, type = 'read-pr', read = why === undefined, other = false, open = [pr], promotion = null, dry = false, held = () => null } = {}) {
  const u = prUnreads(held);
  if (read) u.got({ key: x?.key, pr });
  if (why !== undefined) u.note({ key: x?.key ?? BATCH_PR, pr, type }, why);
  if (other) u.note({ key: 'K-other', pr: 99, type: 'read-pr' }, 'x');
  const acts = [...decideUnread({ ...u, tickets: x ? { [x.key]: x } : {}, promotion, openPrs: () => open?.map((number) => ({ number })) ?? null, dry, at: AT })];
  const field = acts.find((a) => /^set/.test(a.type))?.fields[0];
  const rec = field === undefined ? 'untouched' : JSON.parse(field.slice(field.indexOf('=') + 1)) ?? 'dropped';
  return { rec, out: acts.filter((a) => a.type === 'out').map((a) => a.line), waits: acts.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => a.line) };
}

const spell = (pr, ms, more = {}) => ({ pr, since: ago(ms), why: 'HTTP 502', ...more });
const first = pass(done(7), 'gh: x\nHTTP 502');
t('the first pass that cannot read a PR records since when and why, and says it once', [first.rec, first.out.length, /#7 \(K-7\) was not read this pass: HTTP 502;/.test(first.out[0]), first.waits], [{ pr: 7, since: AT, why: 'HTTP 502' }, 1, true, []]);
t('a later pass inside the hour writes and says nothing', pass(done(7, { pr_unread: spell(7, 20 * 60000) }), 'HTTP 502'), { rec: 'untouched', out: [], waits: [] });
const past = pass(done(7, { pr_unread: spell(7, UNREAD_LIMIT_MS) }), 'HTTP 504');
t('AC3 at the hour it is the person\'s, with the read\'s reason now', [past.rec, past.waits.length, /HTTP 504/.test(past.waits[0])], [{ ...spell(7, UNREAD_LIMIT_MS), why: 'HTTP 504', asked: AT }, 1, true]);
t('AC3 once asked, its record is not reworded, so the item stays the same one', pass(done(7, { pr_unread: past.rec }), 'HTTP 500').rec, 'untouched');
t('the first read of it drops the record', pass(done(7, { pr_unread: past.rec })).rec, 'dropped');
t('a PR never unread is left alone', pass(done(7)), { rec: 'untouched', out: [], waits: [] });
t('another PR on the ticket starts afresh', pass(done(8, { pr_unread: past.rec }), 'HTTP 502').rec, { pr: 8, since: AT, why: 'HTTP 502' });
t('a dry run writes nothing', pass(done(7), 'x', { dry: true }).rec, 'untouched');

// ---- which tickets -------------------------------------------------------------------------------------------
const status = (pr, state) => ({ pr_status: { pr, state } });
t('AC3 a PR whose status was never read has its spell too', pass(done(7, { pr_status: null }), 'HTTP 502').rec.pr, 7);
t('AC3 so has one whose ticket still holds an earlier PR\'s status, closed or merged', ['CLOSED', 'MERGED'].map((s) => pass(done(7, status(6, s)), 'HTTP 502').rec.pr), [7, 7]);
t('AC3 so has the open PR of a ticket that is not done', pass({ key: 'K-7', state: 'parked' }, 'HTTP 502', { pr: 7 }).rec.pr, 7);
t('a PR known merged or closed keeps none, though a later read of it fails', ['CLOSED', 'MERGED'].map((s) => pass(done(7, { pr_unread: past.rec, ...status(7, s) }), 'x').rec), ['dropped', 'dropped']);
t('one closed to start its CI, and still to reopen, does', pass(done(7, { reopening: 7, ...status(7, 'CLOSED') }), 'HTTP 502').rec.pr, 7);
const merged = { merged_at: ago(5000), pr_status: { pr: 7, state: 'OPEN', at: ago(9000) } };
t('AC3 a reworked ticket\'s open PR has one, though its first PR merged', [pass(done(7, { ...merged, merged_pr: 6 }), 'HTTP 502').rec.pr, pass(done(7, { ...merged, ...status(6, 'MERGED') }), 'HTTP 502').rec.pr], [7, 7]);
t('a ticket recorded merged on that PR keeps none', pass(done(7, { ...merged, pr_unread: past.rec }), 'x').rec, 'dropped');
const promo = (more) => ({ promotion: { pr: 5, ...more }, pr: 5 });
t('AC3 the batch\'s own promotion or epic PR has one, kept on its promotion', [pass(null, 'HTTP 502', promo()).rec, pass(null, 'x', promo({ merged_at: AT })).rec], [{ pr: 5, since: AT, why: 'HTTP 502' }, 'untouched']);

// ---- a pass that did not read the PR -------------------------------------------------------------------------
const waits = (state, more = {}) => ({ key: 'K-7', state, pr_unread: past.rec, ...more });
const unread = (x, o = {}) => pass(x, undefined, { pr: 7, read: false, ...o }).rec;
t('AC3 a record outlives a pass that read nothing of its PR, still open or on a list that could not be read', ['parked', 'queued', 'triaged'].flatMap((s) => [unread(waits(s)), unread(waits(s), { open: null })]), Array(6).fill('untouched'));
t('AC3 so does one on a done ticket\'s own PR beside its closed one', unread(waits('done', { result: { pr: 6 }, ...status(6, 'CLOSED') })), 'untouched');
t('a PR no longer open drops it', unread(waits('parked'), { open: [] }), 'dropped');
t('and so does a worker taking the ticket', unread(waits('running')), 'dropped');
const inCloud = { location: 'cloud', cloud: { session: 's', pr_at: AT, fix: { pr: 7 } } };
t('AC3 but not a cloud session, whose PR the pass still reads: only a read that answers ends it', [unread(waits('running', inCloud)), unread(waits('running', inCloud), { read: true })], ['untouched', 'dropped']);
t('AC3 a cloud session\'s PR, or one a fix try is queued on, is the person\'s at the hour', [{ state: 'running', ...inCloud }, { state: 'triaged', fix: { pr: 7 } }]
  .map((x) => { const p = pass({ key: 'K-7', ...x, pr_unread: spell(7, UNREAD_LIMIT_MS) }, 'HTTP 504', { pr: 7 }); return [p.rec.asked, p.waits.length]; }), [[AT, 1], [AT, 1]]);
t('but a finished one whose PR is not read yet has its spell', pass({ key: 'K-7', state: 'running' }, 'HTTP 502', { pr: 7, type: 'pr-conflict' }).rec.pr, 7);
t('a failed read before one that answered counts for nothing, and a draft\'s or a fix try\'s next one after it does', [['read-pr', 'got'], ['got', 'read-pr'], ['got', 'pr-view'], ['got', 'pr-next']].map((order) => {
  const u = prUnreads(() => null);
  for (const o of order) if (o === 'got') u.got({ key: 'K-7', pr: 7 }); else u.note({ key: 'K-7', pr: 7, type: o }, 'x');
  return u.notes.size;
}), [0, 0, 1, 1]);

// ---- a step's later reads (`next`) ---------------------------------------------------------------------------
// The notes kept after a status read that answered and then `steps`, each [action type, its failure's reason or null].
const later = (steps, a = { key: 'K-7', pr: 7 }) => {
  const u = prUnreads(() => null);
  u.got(a);
  const gave = steps.map(([type, why]) => u.next({ ...a, type }, (unread) => { if (why) unread(why); return why ? null : 'answer'; }));
  return { u, gave, notes: [...u.notes].map(([key, x]) => [key, x.pr, x.why]) };
};
t('a later read that fails is noted with its reason, and what it gave handed back', (({ gave, notes }) => [gave, notes])(later([['events', 'gh: x\nHTTP 502']])), [[null], [['K-7', 7, 'HTTP 502']]]);
t('one that answers notes nothing, whatever it answered', (({ gave, notes }) => [gave, notes])(later([['ready', null]])), [['answer'], []]);
t('the same read answering later in the pass takes its failure back, and another read does not', [later([['feedback', 'x'], ['feedback', null]]).notes, later([['events', 'x'], ['ready', null]]).notes], [[], [['K-7', 7, 'x']]]);
t('one that says it failed and then throws is noted, and its error still thrown', (() => {
  const u = prUnreads(() => null);
  let threw = null;
  try { u.next({ key: 'K-7', pr: 7, type: 'accepting' }, (unread) => { unread('HTTP 502'); throw new Error('no answer'); }); } catch (e) { threw = e.message; }
  return [threw, u.notes.get('K-7')?.why];
})(), ['no answer', 'HTTP 502']);
t('a status read that answers after it leaves its failure noted, until that same read answers', (() => {
  const { u } = later([['accepting', 'HTTP 502']]);
  u.got({ key: 'K-7', pr: 7 });
  const kept = u.notes.get('K-7')?.why;
  u.next({ key: 'K-7', pr: 7, type: 'accepting' }, () => 'answer');
  return [kept, u.notes.size];
})(), ['HTTP 502', 0]);
t('an action with no ticket is the batch\'s own PR', later([['feedback', 'HTTP 502']], { pr: 5 }).notes, [[BATCH_PR, 5, 'HTTP 502']]);
const nextPass = (x, why) => [...decideUnread({ ...later([['events', why]]).u, tickets: { 'K-7': x }, promotion: null, openPrs: () => [{ number: 7 }], dry: false, at: AT })].filter((a) => /^set/.test(a.type)).map((a) => a.fields[0]);
t('at the hour a later read still failing is the person\'s, and the pass where it answers drops the record',
  [JSON.parse(nextPass(done(7, { pr_unread: spell(7, UNREAD_LIMIT_MS) }), 'HTTP 504')[0].slice('pr_unread='.length)), nextPass(done(7, { pr_unread: past.rec }), null)], [{ ...spell(7, UNREAD_LIMIT_MS), why: 'HTTP 504', asked: AT }, ['pr_unread=null']]);

// ---- a pass GitHub's budget holds ----------------------------------------------------------------------------
const held = () => 'GitHub reads are held until 10:00';
t('a read the budget holds starts no spell', pass(done(7), 'x', { held }).rec, 'untouched');
t('nor ages one', pass(done(7, { pr_unread: spell(7, UNREAD_LIMIT_MS) }), 'x', { held }).rec, 'untouched');
t('nor ends one, where another ticket\'s read was the one held', pass(done(7, { pr_unread: spell(7, 1000) }), undefined, { read: false, other: true, held }).rec, 'untouched');
t('but a PR read before the hold drops its record', pass(done(7, { pr_unread: spell(7, 1000) }), undefined, { other: true, held }).rec, 'dropped');
t('and so does a ticket now on another PR', pass(done(8, { pr_unread: spell(7, 1000) }), 'x', { held }).rec, 'dropped');
t('a held draft is said, as the undraft step no longer says it', pass(done(7), 'x', { type: 'pr-view', held }).out, ['undraft: GitHub reads are held until 10:00, so 1 draft(s) were left unread, not failed (#7); the next pass reads them']);
t('a held status read is left to the PR status step to say', pass(done(7), 'x', { held }).out, []);

// ---- what the person sees ----------------------------------------------------------------------------------
const SLUG = 'acme__w';
const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
write(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 5` | x |\n');
write(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/w\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'checkout')}\` |\n`);
// `wait` moves by itself, so none of these tickets is the person's for anything but the unread PR.
const asked = (pr, more = {}) => done(pr, { undraft: { call: 'wait', why: 'checks still running (tests)', pr, at: ago(3 * UNREAD_LIMIT_MS) }, pr_unread: { ...past.rec, pr }, ...more });
const tickets = {
  'K-7': asked(7), 'K-70': { ...asked(7), key: 'K-70' }, 'K-9': asked(9, { pr_unread: spell(9, 60000) }), 'K-10': asked(10, { pr_status: null }),
  'K-11': asked(11, status(3, 'CLOSED')), 'K-12': asked(12, { gate_hold: { head: 'h12' } }), 'K-13': asked(13, status(13, 'MERGED')),
};
const QUEUE = join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json');
write(QUEUE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, promotion: { pr: 20, pr_unread: { ...past.rec, pr: 20 } }, tickets: Object.fromEntries(Object.entries(tickets).map(([k, x]) => [k, { added_at: ago(9 * UNREAD_LIMIT_MS), ...x }])) }));
write(join(process.env.HOME, '.desk-autopilot', SLUG, 'orchestrators', 'q.json'), JSON.stringify({ queue: QUEUE, batch: 'w', pid: 1, at: ago(60000) }));
const { collect } = await import(join(BIN, 'needs-you.mjs'));
const items = collect({ now: NOW }).items.filter((i) => i.kind === 'pr-unread');
t('AC3 needs-you lists each PR unread past the hour once: with no status, an earlier PR\'s, or held at its gate too, but not one inside the hour, merged or on a second ticket',
  items.map((i) => [i.t.key, i.pr, i.since]).sort((a, b) => a[1] - b[1]), [7, 10, 11, 12, 20].map((n) => [`pr-unread:${n === 20 ? BATCH_PR : `K-${n}`}`, n, NOW - UNREAD_LIMIT_MS]));
const seven = items.find((i) => i.pr === 7);
t('AC3 with the read\'s reason and the command that shows it', [/^PR #7 \(K-7\) has not been read by any pass since .*Z, so nothing moves it on: HTTP 504\./.test(seven?.need), seven?.need.includes('gh pr view 7 --repo acme/w'), seven?.actions.map((a) => a[0])], [true, true, ['done', 'not-now']]);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
