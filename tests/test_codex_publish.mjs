// suite: codex publish: the supervisor checks a Codex worker's patch and publishes it as a Claude worker's branch
// layer: L1
// covers: desk/bin/codex-publish.mjs desk/bin/pass/tracker-steps.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPatch, codedBy, commitMessage, deniedQuestion, emptyQuestion, fixCommitMessage, prBody, prePushFailure, prePushQuestion, titleFrom } from '../desk/bin/codex-publish.mjs';
import { codexMark, cloudMark, decideTrackerSteps } from '../desk/bin/pass/tracker-steps.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const dir = realpathSync(scratch('codex-publish-test-'));
const git = (wt, ...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// A worktree with one committed file, and a sibling folder standing in for another ticket's worktree.
function tree(name) {
  const wt = join(dir, name);
  mkdirSync(join(wt, 'src'), { recursive: true });
  git(dir, 'init', '-q', wt);
  writeFileSync(join(wt, 'src', 'a.txt'), 'a\n');
  git(wt, 'add', '-A');
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'init');
  return wt;
}
const other = join(dir, 'other-ticket');
mkdirSync(other);

// ---- AC1: an allowed patch ------------------------------------------------------------------------
{
  const wt = tree('allowed');
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  mkdirSync(join(wt, 'tests'));
  writeFileSync(join(wt, 'tests', 'a.test.mjs'), 'x\n');
  writeFileSync(join(wt, '.env.example'), 'KEY=\n');
  symlinkSync('src/a.txt', join(wt, 'inside-link'));
  const c = checkPatch(wt);
  t('AC1 a patch inside the worktree is allowed, every changed and new path listed', `${c.kind} ${j([...c.paths].sort())}`, `ok ${j(['.env.example', 'inside-link', 'src/a.txt', 'tests/a.test.mjs'])}`);
}

// ---- AC2: a denied path ---------------------------------------------------------------------------
{
  const wt = tree('denied');
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  writeFileSync(join(wt, '.env'), 'SECRET=1\n');
  mkdirSync(join(wt, 'apps', 'web'), { recursive: true });
  writeFileSync(join(wt, 'apps', 'web', '.env.local'), 'X=1\n');
  writeFileSync(join(wt, 'config.secrets'), 'X=1\n');
  mkdirSync(join(wt, '.claude'));
  writeFileSync(join(wt, '.claude', 'settings.json'), '{}\n');
  symlinkSync(other, join(wt, 'to-other'));
  symlinkSync('/etc/hosts', join(wt, 'to-etc'));
  const c = checkPatch(wt, { envFiles: ['config.secrets'] });
  const why = Object.fromEntries((c.denied ?? []).map((d) => [d.path, d.why]));
  t('AC2 a denied patch names each path, and only those', `${c.kind} ${j(Object.keys(why).sort())}`,
    `denied ${j(['.claude/settings.json', '.env', 'apps/web/.env.local', 'config.secrets', 'to-etc', 'to-other'])}`);
  t('AC2 an env file is named as one', why['.env'], 'an env file, which a worker may not read or write');
  t('AC2 a §4 Env files path is too', why['config.secrets'], 'an env file, which a worker may not read or write');
  t('AC2 the worktree\'s .claude/ folder is denied', why['.claude/settings.json'], "the worktree's .claude/ folder, which a worker may not write");
  t('AC2 a link into another ticket\'s worktree is denied, naming where it leads', why['to-other'], `a link to ${other}, outside the worktree`);
  const q = deniedQuestion('DS-9', c.denied);
  t('AC2 the park names each path and that nothing was pushed', [/^DS-9: its Codex patch touches paths a worker may not write, so nothing was committed or pushed: /.test(q), q.includes('to-other (a link to'), q.includes('.env (an env file'), /Not reached: the commit, push, PR, review and Jira steps$/.test(q)].join(' '), 'true true true true');
  t('AC2 the check commits nothing', git(wt, 'rev-list', '--count', 'HEAD').trim(), '1');
}

// ---- AC3: an empty patch --------------------------------------------------------------------------
{
  const wt = tree('empty');
  t('AC3 no changes is an empty patch', checkPatch(wt).kind, 'empty');
  const q = emptyQuestion('DS-9', 'I could not find the file the ticket names.\n\nNothing changed.');
  t('AC3 the park carries the worker\'s final message', q, "DS-9: its Codex worker finished with no changes, so nothing was committed or pushed. Codex's final message: I could not find the file the ticket names. Nothing changed.. Not reached: the commit, push, PR, review and Jira steps");
  t('AC3 a missing final message is said', /Codex's final message: \(none\)/.test(emptyQuestion('DS-9', '')), true);
}

// ---- AC4: the subscription by number and plan ------------------------------------------------------
{
  const rec = { n: 4, plan: 'pro', subscription: '#4 Codex pro' };
  t('AC4 the subscription is named by number and plan', codedBy(rec), 'Codex subscription #4 (plan: pro)');
  t('AC4 the commit names it', commitMessage('feat: DS-9 Add a thing', rec).split('\n').slice(0, 3).join(' | '), 'feat: DS-9 Add a thing |  | Coded by Codex subscription #4 (plan: pro) with codex exec; checked, committed and pushed by the desk supervisor.');
  t('AC4 a fix-up commit names it too', fixCommitMessage('DS-9', 12, rec).split('\n')[0], 'fix: DS-9 review fix-up on PR #12');
  t('AC4 ... with the subscription', fixCommitMessage('DS-9', 12, rec).includes('Codex subscription #4 (plan: pro)'), true);
  const body = prBody({ key: 'DS-9', rec, final: 'Changed src/a.txt.\nRan tests: 3 passed.', paths: ['src/a.txt'] });
  t('AC4 the PR body names it in its first line', body.split('\n')[0].startsWith('DS-9, coded by Codex subscription #4 (plan: pro) with codex exec'), true);
  t('the PR body keeps §5 PR body\'s sections, the final message quoted', [body.includes('### Changes\n\n- `src/a.txt`'), body.includes('### Testing'), body.includes('> Ran tests: 3 passed.')].join(' '), 'true true true');
  t('an unrecorded plan is said, not guessed', codedBy({ n: 5 }), 'Codex subscription #5 (plan: not recorded)');
  t('the PR title is the ticket\'s type and summary', titleFrom('DS-9', 'key      : DS-9\ntype     : Story\nsummary  : workers: publish a patch\n'), 'feat: DS-9 workers: publish a patch');
  t('a bug\'s is a fix', titleFrom('DS-9', 'type     : Bug\nsummary  : the pass crashes\n'), 'fix: DS-9 the pass crashes');
  t('a ticket file\'s heading gives it with no tracker', titleFrom('issue-12', '# issue-12\n\nSource: x\n'), 'feat: issue-12 Codex build');
}

// ---- AC5: a failing pre-push check -----------------------------------------------------------------
{
  const out = 'pre-push: ok    bash tests/lint.sh (3s)\npre-push: FAIL  bash tests/run.sh tests/test_x.mjs (in apps/api) (40s, exit 1)\nboom\npre-push: push stopped.';
  t('AC5 the failing command is read from pre-push.sh\'s output', prePushFailure(out), 'bash tests/run.sh tests/test_x.mjs (in apps/api)');
  t('AC5 at the root too', prePushFailure('pre-push: FAIL  pnpm typecheck (12s, exit 2)\n'), 'pnpm typecheck');
  t('AC5 output naming no failing check reads as none', prePushFailure('pre-push: checks passed in 3s'), null);
  t('AC5 the park names the command and that nothing was pushed', prePushQuestion('DS-9', 'pnpm typecheck', 'abcdef0123456789'), "DS-9: its Codex patch is committed at abcdef012345, but the repo's pre-push check `pnpm typecheck` failed, so nothing was pushed. Not reached: the push, PR, review and Jira steps");
}

// ---- AC1: the tracker steps a published Codex PR is due ---------------------------------------------
// Runs decideTrackerSteps, answering each read and write as `answers` says. -> the actions it yielded.
function steps(tickets, s = {}, answers = {}) {
  const snap = { tickets, dry: false, tracker: new Set(Object.keys(tickets)), repo: 'acme/web', comment: 'yes', commentRow: 'jira-comment', move: 'yes', moveRow: 'jira-transition',
    review: 'none', done: 'Done', inProgress: 'In Progress', now: '2026-12-06T00:00:00Z', ...s };
  const g = decideTrackerSteps(snap);
  const out = [];
  let r = g.next();
  while (!r.done) {
    out.push(r.value);
    const a = r.value.type;
    r = g.next(a === 'post-once' ? { ok: true, posted: true } : a === 'status' ? { ok: true, status: answers.status ?? 'To Do' }
      : a === 'transitions' ? { ok: true, list: [{ id: '21', to: 'In Progress' }, { id: '31', to: 'In Review' }] } : a === 'transition' ? { ok: true } : undefined);
  }
  return out;
}
{
  const codex = { key: 'DS-9', tracker_steps: 'due', tracker_by: 'codex', codex_built: { n: 4, plan: 'pro' }, result: { pr: 12 } };
  const a = steps({ 'DS-9': codex });
  const post = a.find((x) => x.type === 'post-once');
  t('AC1 the PR-link comment names the subscription', post?.body, `PR #12, opened by the desk supervisor from a patch coded by Codex subscription #4 (plan: pro): https://github.com/acme/web/pull/12 ${codexMark('DS-9')}`);
  t('AC1 with §4 Review state none, the ticket moves to the in-progress state', a.find((x) => x.type === 'transition')?.id, '21');
  t('AC1 already in progress, it is not moved', steps({ 'DS-9': codex }, {}, { status: 'In Progress' }).some((x) => x.type === 'transition'), false);
  t('AC1 with a Review state, it moves there, as a Claude worker\'s Stage 8 does', steps({ 'DS-9': codex }, { review: 'In Review' }).find((x) => x.type === 'transition')?.id, '31');
  const cloud = steps({ 'DS-8': { key: 'DS-8', tracker_steps: 'due', result: { pr: 11 } } });
  t('a cloud PR keeps its own comment and makes no move with Review state none', `${cloud.find((x) => x.type === 'post-once')?.mark === cloudMark('DS-8')} ${cloud.some((x) => x.type === 'transition')}`, 'true false');
}

console.log(fails ? `${fails} FAILED` : 'all codex publish checks passed');
process.exit(fails ? 1 : 0);
