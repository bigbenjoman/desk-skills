// suite: pass child reads (the pass's kept PR reads, as the scripts it starts take them)
// layer: L1
// covers: desk/bin/pass/child-reads.mjs
// A fake GitHub answering the change read, a PR view and the PR lists. No process starts: `run` is a stub.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-child-reads-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
const { CHILD_ENV, childEnv, childReads } = await import('../desk/bin/pass/child-reads.mjs');
const { keptIn } = await import('../desk/bin/pass/pr-changes.mjs');

const REPO = 'acme/widgets';
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const prs = { 7: { number: 7, title: 'fix: A-7', state: 'OPEN', branch: 'b7', at: ago(90) }, 8: { number: 8, title: 'fix: A-8', state: 'MERGED', branch: 'b8', at: ago(80) } };
const calls = [];
const run = (args) => {
  if (args[0] === 'api') {
    const rows = Object.values(prs).map((p) => ({ number: p.number, title: p.title, state: p.state === 'OPEN' ? 'open' : 'closed', updated_at: p.at, created_at: p.at, merged_at: p.state === 'MERGED' ? p.at : null,
      user: { login: 'me', type: 'User' }, head: { ref: p.branch, sha: 's', repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } } }));
    return { status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: "x"\r\n\r\n${JSON.stringify(rows)}` };
  }
  calls.push(args.slice(0, 3).join(' '));
  if (args[1] === 'view') {
    const p = prs[args[2]];
    return p ? { status: 0, stdout: `${JSON.stringify({ state: p.state, mergedAt: p.state === 'MERGED' ? p.at : null })}\n` } : { status: 1, stdout: '', stderr: 'GraphQL: no such PR\n' };
  }
  const state = args[args.indexOf('--state') + 1].toUpperCase();
  return { status: 0, stdout: JSON.stringify(Object.values(prs).filter((p) => p.state === state).map((p) => ({ number: p.number, title: p.title, headRefName: p.branch, state: p.state }))) };
};
const took = () => calls.splice(0);
const dir = join(T, 'cache');
const none = { written: () => ({ all: false, prs: [], branches: [] }) };
const child = (kept = none) => childReads(() => REPO, { env: childEnv(dir, kept), run });

t('a pass that keeps no reads adds nothing to a script\'s environment', [childEnv(null, none), childEnv(dir, null)], [{}, {}]);
t('a script no pass started, or given something else, has no kept reads', [{}, { [CHILD_ENV]: '' }, { [CHILD_ENV]: '1' }, { [CHILD_ENV]: '{}' }].map((env) => childReads(() => REPO, { env, run })), [null, null, null, null]);
t('one script\'s view of a PR is read', [child().view(7, 'state,mergedAt'), took()], [{ state: 'OPEN', mergedAt: null }, ['pr view 7']]);
t('and the next script\'s, the PR unchanged, is not', [child().view(7, 'state,mergedAt'), took()], [{ state: 'OPEN', mergedAt: null }, []]);
{
  const args = ['pr', 'view', '7', '--repo', REPO, '--json', 'state,mergedAt'];
  let ran = 0;
  keptIn(dir, REPO, { run }).through(args, () => { ran++; return '{}'; });
  t('nor is the pass\'s own', ran, 0);
}
t('a PR the pass wrote to is read live, and another is not', [child({ written: () => ({ all: false, prs: [7], branches: [] }) }).view(7, 'state,mergedAt').state, took()], ['OPEN', ['pr view 7']]);
{
  const open = child().inState(REPO, 'open').map((p) => p.number);
  t('the open PRs are listed by the first script to need them', [open, took()], [[7], ['pr list --repo']]);
  t('and by no later one', [child().inState(REPO, 'open').map((p) => p.number), took()], [[7], []]);
}
{
  const args = ['pr', 'list', '--repo', REPO, '--state', 'merged', '--head', 'b8', '--json', 'number,mergedAt'];
  child().gh(args);
  child().gh(args);
  t('a branch\'s list is made once', took(), ['pr list --repo']);
}
prs[7] = { ...prs[7], state: 'MERGED', at: new Date().toISOString() };
t('a PR changed since is read again, and leaves the open list', [child().view(7, 'state,mergedAt').state, child().inState(REPO, 'open'), took()], ['MERGED', [], ['pr view 7']]);
{
  let threw = null;
  try { child().view(99, 'state,mergedAt'); } catch (e) { threw = e.message; }
  t('a PR that cannot be read throws, saying why, and a command that fails gives null', [threw, child().gh(['pr', 'view', '99', '--repo', REPO, '--json', 'state'])], ['gh pr view 99: GraphQL: no such PR', null]);
}
{
  // Reads the pass had open before a script ran keep what that script added when the pass keeps its own.
  const pass = keptIn(dir, REPO, { run });
  pass.through(['pr', 'view', '8', '--repo', REPO, '--json', 'state'], () => '{"state":"MERGED"}');
  prs[9] = { number: 9, title: 'fix: A-9', state: 'OPEN', branch: 'b9', at: ago(70) };
  child().view(9, 'state,mergedAt');
  took();
  pass.through(['pr', 'list', '--repo', REPO, '--head', 'b5', '--json', 'number'], () => '[]');
  child().view(9, 'state,mergedAt');
  t('what a script kept while the pass ran is still there after the pass keeps a read of its own', took(), []);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
