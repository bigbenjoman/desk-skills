// suite: pass ended cloud sessions: a finished session ended once and watched, and a push from one desk gave up on, through a fake context
// layer: L1
// covers: desk/bin/pass/cloud-ended-run.mjs
import { CLOUD_CLAIM_GRACE_MS, CLOUD_USAGE_WHY, readEnded, recordEnded } from '../desk/bin/cloud-worker.mjs';
import { relativeImports } from '../desk/bin/import-closure.mjs';
import { abandonedPushed, endFinishedCloud, lateCloudPush } from '../desk/bin/pass/cloud-ended-run.mjs';
import { passSource } from './pass_source.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-cloud-ended-');
let n = 0;
const [OLD, NEW, OTHER] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
const ID = 'w-0123456789ab';
const URL1 = 'https://claude.ai/code/session_01';
const ls = (heads) => Object.entries(heads).map(([b, sha]) => `${sha}\trefs/heads/${b}`).join('\n');

// The context pass.mjs builds, with every process and queue write stubbed and recorded: `heads` is what
// origin's branches answer (null: unread), `comments` the PR's, `git` each other git command's by name.
const fake = ({ tickets = {}, heads = {}, comments = [], git = {}, help = '', end = {}, dry = false, state = join(T, `state-${++n}`) } = {}) => {
  mkdirSync(state, { recursive: true });
  const rec = { q: [], calls: [], waits: [], ends: [], helps: 0 };
  const ctx = {
    state, dry, main: '/main', QUEUE_FILE: join(state, 'queue.json'), DEFAULT_BRANCH: 'main', GH_REPO: 'acme/widgets',
    E: { batchName: () => null },
    queue: () => ({ tickets }),
    report: { advanced: [], stalled: [], quiet: [] },
    q: (...args) => { rec.q.push(args); return ''; },
    shOut: (cmd, args) => {
      rec.calls.push([cmd, ...args]);
      if (cmd === 'gh') return comments ? { ok: true, out: j({ comments }) } : { ok: false, out: 'HTTP 502' };
      if (args[2] === 'ls-remote') return heads ? { ok: true, out: ls(heads) } : { ok: false, out: 'fatal: no route' };
      return git[args[2]] ?? { ok: false, out: '' };
    },
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    lastLine: (s) => String(s ?? '').trim().split('\n').pop(),
    cloudEnv: ({ login }) => ({ LOGIN: login?.name ?? null }),
    claudeHelp: () => { rec.helps++; return help; },
    endCloud: (session, opts) => { rec.ends.push([session, opts.archive, opts.env.LOGIN]); return { ok: true, via: opts.archive ? 'archive' : 'none', ...end }; },
  };
  return { ctx, rec, ended: () => readEnded(state) };
};
const done = (more = {}) => ({ key: 'K-1', state: 'done', location: 'cloud', branch: 'feat/k-1', merged_at: ago(HOUR), cloud: { session: 'session_01', name: 'w-K-1', url: URL1, login: { name: 'work' }, claim: ID }, ...more });

// ---- a finished session is ended once ---------------------------------------------------------------
{
  const f = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': OLD } });
  endFinishedCloud(f.ctx);
  const e = f.ended().get('session_01');
  t('DS-2050 AC2 a finished session is ended on its own login', j(f.rec.ends), j([['session_01', false, 'work']]));
  t('DS-2050 AC2 and recorded with its branch\'s head on origin, its writer id and its usage as unread',
    j([e.key, e.name, e.url, e.branch, e.head, e.via, e.claim, e.usage.why, e.writer, 'error' in e]), j(['K-1', 'w-K-1', URL1, 'feat/k-1', OLD, 'none', ID, CLOUD_USAGE_WHY, null, false]));
  t('DS-2050 AC2 and the report says so', j(f.ctx.report), j({ advanced: [`K-1: cloud session ${URL1} is finished: sent no message, as a session with nothing left to do needs no stop; a push to feat/k-1 after it goes on needs-you`], stalled: [], quiet: [] }));
  t('DS-2050 AC2 origin\'s branches are the one thing read', j(f.rec.calls), j([['git', '-C', '/main', 'ls-remote', '--heads', 'origin']]));

  const again = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': OLD }, state: f.ctx.state });
  endFinishedCloud(again.ctx);
  t('DS-2050 AC2 the next pass ends it no second time, and says nothing', j([again.rec.ends, again.rec.helps, again.ctx.report]), j([[], 0, { advanced: [], stalled: [], quiet: [] }]));

  const moved = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': NEW }, state: f.ctx.state });
  endFinishedCloud(moved.ctx);
  t('DS-2050 AC2 a push after its end is reported', j(moved.ctx.report.stalled), j([`K-1: cloud session ${URL1} pushed feat/k-1 to bbbbbbb after desk read it finished at ${e.at}: needs-you asks you to archive it`]));
  t('DS-2050 AC2 and recorded', j([moved.ended().get('session_01').pushed_head, !!moved.ended().get('session_01').pushed_at]), j([NEW, true]));
  t('DS-2050 AC2 no queue write is made for any of it', f.rec.q.length + again.rec.q.length + moved.rec.q.length, 0);
}
{
  const HELP = 'Commands:\n  archive <session>  Archive a session\n';
  const f = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': OLD }, help: HELP });
  endFinishedCloud(f.ctx);
  t('DS-2050 AC2 where the CLI lists an archive command, it is archived with it', j([f.rec.ends[0][1], f.ended().get('session_01').via, f.ctx.report.advanced[0].includes('ended, archived with claude archive')]), j([true, 'archive', true]));
  const bad = fake({ tickets: { 'K-1': done() }, heads: {}, help: HELP, end: { ok: undefined, error: 'not authenticated' } });
  endFinishedCloud(bad.ctx);
  t('DS-2050 AC2 an end that fails is recorded and reported', j([bad.ended().get('session_01').error, bad.ctx.report.stalled, bad.ctx.report.advanced]),
    j(['not authenticated', [`K-1: cloud session ${URL1} could not be ended (claude archive: not authenticated): needs-you asks you to archive it`], []]));
}
{
  const f = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': OLD }, dry: true });
  endFinishedCloud(f.ctx);
  t('DS-2050 AC2 a dry run ends and records nothing', j([f.rec.ends, f.rec.helps, f.ended().size, f.ctx.report.advanced]), j([[], 0, 0, [`K-1: cloud session ${URL1} is finished (dry run: not ended)`]]));
  const unread = fake({ tickets: { 'K-1': done() }, heads: null });
  endFinishedCloud(unread.ctx);
  t('DS-2050 AC2 with origin unread it waits for the next pass', j([unread.rec.ends, unread.rec.waits]), j([[], [['rerun', 'cloud sessions: 1 to end and 0 to watch wait for the next pass, as origin\'s branches could not be read (fatal: no route)']]]));
  const none = fake({ tickets: { 'K-1': done({ state: 'running', merged_at: null }) } });
  endFinishedCloud(none.ctx);
  t('DS-2050 AC2 with none finished or watched, nothing is read', none.rec.calls.length, 0);
  const broken = fake({ tickets: { 'K-1': done() }, heads: { 'feat/k-1': OLD } });
  writeFileSync(join(broken.ctx.state, 'cloud-archived.json'), '{ not json');
  endFinishedCloud(broken.ctx);
  t('DS-2050 AC2 a record file that cannot be read is the person\'s step', j([broken.rec.waits.length, broken.rec.waits[0][0], broken.rec.waits[0][1].startsWith('cloud sessions: what was ended could not be recorded (')]), j([1, 'step', true]));
}

// ---- a late push from a session given up on ---------------------------------------------------------
const GAVE_UP = ago(2 * HOUR);
const gone = (more = {}) => ({ key: 'K-2', state: 'running', branch: 'feat/k-2', cloud: { session: 'session_02', name: 'w-K-2', url: 'https://claude.ai/code/session_02', claim: ID, abandoned_at: GAVE_UP, abandoned_head: OLD }, ...more });
const URL2 = gone().cloud.url;
{
  const f = fake(), tk = gone();
  lateCloudPush(f.ctx, tk, NEW, { writer: { kind: 'local', worktree: '/wt', started: ago(0) } });
  const { abandoned_head: _, ...rest } = gone().cloud;
  t('DS-2050 AC2 a late push drops the head the session was given up at, in one queue write', j(f.rec.q), j([['set', 'K-2', `cloud=${j(rest)}`]]));
  t('DS-2050 AC2 and on the ticket in hand', j(tk.cloud), j(rest));
  t('DS-2050 AC2 the late push is reported', j(f.ctx.report.stalled), j([`K-2: cloud session ${URL2} pushed feat/k-2 to bbbbbbb after desk recorded it abandoned at ${GAVE_UP}; the new writer starts from that head, and needs-you asks you to archive the session`]));
  const e = f.ended().get('session_02');
  t('DS-2050 AC2 and recorded on its ended record', j([e.via, e.at, e.head, e.pushed_head, !!e.pushed_at, e.claim]), j(['abandoned', GAVE_UP, OLD, NEW, true, ID]));

  const kept = fake(), still = gone();
  lateCloudPush(kept.ctx, still, NEW, { strip: false });
  t('DS-2050 AC2 with strip off the queue is left to the caller', j([kept.rec.q, still.cloud.abandoned_head]), j([[], OLD]));
  const dry = fake({ dry: true });
  lateCloudPush(dry.ctx, gone(), NEW);
  t('DS-2050 AC2 a dry run says it and records nothing', j([dry.rec.q, dry.ended().size, dry.ctx.report.stalled[0].endsWith('(dry run: nothing recorded)')]), j([[], 0, true]));
  const never = fake();
  lateCloudPush(never.ctx, gone({ cloud: { session: 'session_02', url: URL2 } }), NEW);
  t('DS-2050 AC2 a session not given up on is left alone', j([never.rec.q, never.ctx.report.stalled, never.ended().size]), j([[], [], 0]));
  const broken = fake();
  writeFileSync(join(broken.ctx.state, 'cloud-archived.json'), '{ not json');
  lateCloudPush(broken.ctx, gone(), NEW);
  t('DS-2050 AC2 a push that could not be recorded is the person\'s step', j(broken.rec.waits.map(([c, l]) => [c, l.includes('after it was recorded abandoned could not be recorded')])), j([['step', true]]));
}

// With no push yet it is watched while its new writer works, and each later move of the branch told apart.
const watching = (writer, more = {}) => {
  const tk = gone();
  const f = fake({ tickets: { 'K-2': tk }, heads: { 'feat/k-2': NEW }, ...more });
  lateCloudPush(f.ctx, tk, OLD, { writer });
  return { ...f, row: () => f.ended().get('session_02') };
};
const CLOUD_WRITER = { kind: 'cloud', session: 'session_03', pr: 7, started: ago(HOUR) };
const comment = (body) => ({ body, createdAt: ago(60_000) });
const NEXT_ID = 'w-ba9876543210';
{
  const f = watching(CLOUD_WRITER);
  t('DS-2050 AC2 with no push yet it is put on watch, naming its new writer', j([f.row().head, f.row().writer, f.row().pushed_at ?? null, f.ctx.report.stalled]), j([OLD, CLOUD_WRITER, null, []]));
  endFinishedCloud(f.ctx);
  t('DS-2050 AC2 a move no writer has claimed is recorded as unclaimed and said quietly', j([f.row().unclaimed.head, f.row().pushed_at ?? null, f.ctx.report.quiet.length, f.ctx.report.stalled.length]), j([NEW, null, 1, 0]));
  recordEnded(f.ctx.state, [{ ...f.row(), unclaimed: { head: NEW, at: ago(CLOUD_CLAIM_GRACE_MS + 60_000) } }]);
  endFinishedCloud(f.ctx);
  t('DS-2050 AC2 unclaimed past the grace, it is the abandoned session\'s push', j([f.row().pushed_head, f.ctx.report.stalled]),
    j([NEW, [`K-2: cloud session ${URL2} pushed feat/k-2 to bbbbbbb after desk recorded it abandoned at ${GAVE_UP}, while its new writer worked the PR: needs-you asks you to archive it`]]));

  const claimed = watching(CLOUD_WRITER, { comments: [comment(`desk:pushed ${NEW} ${NEXT_ID}`)] });
  endFinishedCloud(claimed.ctx);
  t('DS-2050 AC2 a move the new session claims is its own, and the watch goes on from there', j([claimed.row().head, claimed.row().pushed_at ?? null, claimed.ctx.report.stalled]), j([NEW, null, []]));
  const unread = watching(CLOUD_WRITER, { comments: null });
  endFinishedCloud(unread.ctx);
  t('DS-2050 AC2 with the PR\'s comments unread it is read again next pass', j([unread.row().head, unread.ctx.report.quiet]), j([OLD, [`K-2: cloud session ${URL2}, recorded abandoned, may have pushed feat/k-2 to bbbbbbb: PR #7's comments could not be read (HTTP 502); read again next pass`]]));
  t('DS-2050 AC2 no session is ended for a ticket still running', f.rec.ends.length + claimed.rec.ends.length + unread.rec.ends.length, 0);
}
{
  // The ticket finishes with its session on watch and a move not told apart: ended only once it is.
  const tk = done({ key: 'K-2', branch: 'feat/k-2', cloud: gone().cloud, result: { pr: 7 } });
  const f = fake({ tickets: { 'K-2': tk }, heads: { 'feat/k-2': NEW } });
  recordEnded(f.ctx.state, [{ key: 'K-2', session: 'session_02', url: URL2, branch: 'feat/k-2', at: GAVE_UP, via: 'abandoned', head: OLD, writer: CLOUD_WRITER }]);
  endFinishedCloud(f.ctx);
  t('DS-2050 AC2 a finished session whose watched move is not told apart yet is not ended', j([f.rec.ends, f.ctx.report.quiet.at(-1)]), j([[], `K-2: cloud session ${URL2} is finished, and is ended once the move of feat/k-2 read above is told apart`]));
}

// ---- whose push a move is ---------------------------------------------------------------------------
{
  const wt = join(T, 'wt');
  mkdirSync(wt, { recursive: true });
  const e = { key: 'K-2', session: 'session_02', branch: 'feat/k-2', head: OLD, claim: ID, at: GAVE_UP, writer: { kind: 'local', worktree: wt, started: ago(HOUR) } };
  const git = (made) => ({ 'cat-file': { ok: true, out: '' }, 'rev-list': { ok: true, out: `${NEW}\n` }, reflog: { ok: true, out: `${made} commit: fix\n` } });
  const pushed = (opts, tk = {}, row = e) => abandonedPushed(fake(opts).ctx, row, NEW, tk);
  t('DS-2050 AC2 commits made in the local writer\'s worktree are the writer\'s', j(pushed({ git: git(NEW) })), j({ writer: true }));
  t('DS-2050 AC2 one made elsewhere is unclaimed', pushed({ git: git(OTHER) }).unclaimed?.head, NEW);
  t('DS-2050 AC2 a worktree git cannot read is waited on', j(pushed({ git: { ...git(NEW), reflog: { ok: false, out: 'fatal: bad' } } })), j({ wait: `the worktree ${wt} could not be read (fatal: bad)` }));
  t('DS-2050 AC2 the pass\'s own rewrite is a writer\'s', j(pushed({}, { pass_rewrite: { sha: NEW } })), j({ writer: true }));
  const cloud = { ...e, writer: CLOUD_WRITER };
  t('DS-2050 AC2 a refused lease is the abandoned session\'s push', j(pushed({ comments: [comment(`desk:lease-refused ${NEW} ${NEXT_ID}`)] }, {}, cloud)), j({ pushed: true, head: NEW }));
  t('DS-2050 AC2 a claim by the session given up on is no writer\'s', pushed({ comments: [comment(`desk:pushed ${NEW} ${ID}`)] }, {}, cloud).unclaimed?.head, NEW);
}

// ---- the modules' imports ---------------------------------------------------------------------------
{
  const src = passSource(join(dirname(fileURLToPath(import.meta.url)), '..'));
  const importers = (file) => Object.entries(src).filter(([f, text]) => relativeImports(f, text).includes(file)).map(([f]) => f);
  t('DS-2050 AC5 no module under desk/bin/pass/ imports pass.mjs', j(importers('pass.mjs')), j([]));
  t('DS-2050 AC1 pass.mjs imports the new module', importers('pass/cloud-ended-run.mjs').includes('pass.mjs'), true);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
