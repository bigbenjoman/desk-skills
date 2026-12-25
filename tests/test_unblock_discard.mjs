// suite: unblock pass, worktrees frozen by generated files and design copies that hide a ref (DS-1814)
// layer: L2
// covers: desk/bin/unblock-generated.mjs desk/bin/unblock-designs.mjs desk/bin/unblock-entry.mjs
// The step runs from its command line over a real clone of a local bare origin, with a stand-in gh, under a
// throwaway HOME, DESK_HOME and config root. Nothing touches your real ~/.claude, state or GitHub.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lock, unlock } from '../desk/bin/dir-lock.mjs';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-discard-');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'),
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
for (const k of ['DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH', 'DESK_STATE', 'DESK_SLUG', 'DESK_REPO_ROOT', 'DESK_DESIGN_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_GH_REPO']) delete process.env[k];
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const git = (r, ...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };

const SLUG = 'acme__quarry', now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString();
const queueDir = join(process.env.DESK_HOME, 'repos', SLUG), state = join(process.env.HOME, '.desk-autopilot', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
const origin = join(T, 'origin.git'), main = join(T, 'quarry'), trees = join(T, 'quarry-worktrees'), base = join(trees, 'base-feat-E'), wt = join(trees, 'K-1');
for (const d of [queueDir, state, conf, trees]) mkdirSync(d, { recursive: true });
const DIR = 'docs/design', source = (name, version) => JSON.stringify({ url: `https://claude.ai/design/p/${name}`, version, tickets: [] });

execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
execFileSync('git', ['clone', '-q', origin, main], { stdio: 'ignore' });
put(join(main, 'gen/api.js'), 'one\n');
put(join(main, 'gen/gone.js'), 'gone\n');
put(join(main, 'src/app.js'), 'app\n');
git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', 'first'); git(main, 'push', '-q', 'origin', 'main');
git(main, 'worktree', 'add', '-q', '--detach', base, 'origin/main');
git(main, 'worktree', 'add', '-q', '-b', 'feat/K-1', wt, 'origin/main');
git(wt, 'push', '-q', 'origin', 'feat/K-1');

const config = ({ mode = 'on', globs = '`gen/**`', perm = 'yes' } = {}) => writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/quarry\` |\n| Default branch | \`main\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${main}\` |\n| Worktrees directory | \`${trees}\` |\n| Design canvases directory | \`${DIR}\` |\n\n## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`git-push\` | \`yes\` |\n| \`pr-open\` | \`${perm}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Your setting |\n|---|---|\n| Unblock pass | \`${mode}\` |\n\n## 4. Services\n\n| Field | Value |\n|---|---|\n${globs ? `| Generated files | ${globs} |\n` : ''}`);
const queue = (batch, tickets = {}) => writeFileSync(join(queueDir, 'queue.json'), JSON.stringify({ version: 1, batch: 'b1', supervised: true, base: 'feat/E', ...batch, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, added_at: ago(9), ...v }])) }));
const stuck = (since = ago(5)) => ({ base_sync_stuck: { since, base: 'feat/E', source: 'main', behind: 9, frozen: 1, path: base, why: `the base worktree ${base} has uncommitted changes: commit or discard them there` } });
const READY = { 'R-1': { state: 'triaged' } };
const run = (cmd, ...args) => {
  const r = spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', cmd), ...args], { cwd: main, encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/quarry' } });
  try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
};
const step = () => run('unblock-pass.mjs', 'step');
const file = join(state, 'unblock-ledger.jsonl'), diffs = join(state, 'unblock-diffs');
const did = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.result) : []);
const saved = () => (existsSync(diffs) ? readdirSync(diffs) : []);
const dirty = (d) => git(d, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
const reset = () => { for (const f of [file, diffs, join(process.env.HOME, '.desk-autopilot', 'unblock')]) rmSync(f, { recursive: true, force: true }); };
const clean = (d) => { git(d, 'reset', '-q', '--hard'); git(d, 'clean', '-fdq'); };
// One file changed, one deleted, one staged and one the branch does not track, all generated.
const regenerate = (d) => { put(join(d, 'gen/api.js'), 'two\n'); rmSync(join(d, 'gen/gone.js')); put(join(d, 'gen/staged.js'), 'staged\n'); git(d, 'add', 'gen/staged.js'); put(join(d, 'gen/new dir/né*.js'), 'new\n'); };

// ---- the base worktree
regenerate(base);
config({ mode: 'report' }); queue(stuck(), READY);
const was = dirty(base);
const said = step();
t('at report it is only said', [said.lines?.some((l) => l.startsWith('would do: save the diff of 4 generated file(s) in the base worktree of feat/E')), dirty(base), did(), saved()], [true, was, [], []]);
reset();
for (const [why, globs] of [['a changed file no glob matches', '`gen/**`'], ['no row', null], ['a row of `none`', '`none`'], ['a glob of wildcards alone', '`**`']]) {
  config({ globs });
  if (globs === '`gen/**`') put(join(base, 'src/app.js'), 'mine\n');
  const before = dirty(base);
  step();
  t(`AC2 with ${why}, nothing is discarded or saved`, [JSON.stringify(dirty(base)) === JSON.stringify(before), did(), saved()], [true, [], []]);
  t(`AC2 with ${why}, the freeze is on Needs you`, /the base sync of feat\/E failed, so 1 ticket ready to spawn is/.test(run('unblock-pass.mjs', 'push').push?.text ?? ''), true);
  git(base, 'checkout', '-q', '--', 'src/app.js');
}
config();
queue({ ...stuck(), base_fix: { running: 'sid', tries: [] } }, READY);
step();
t('a base worktree a fix try works in is left alone', [dirty(base).length, did()], [4, []]);
queue(stuck(), READY);
writeFileSync(join(state, 'orchestrator.lock'), JSON.stringify({ pid: process.pid, since: new Date().toISOString() }));
t('while a pass holds the batch it waits', [step().lines?.includes('1 more repair(s) wait for the next tick'), dirty(base).length, did()], [true, 4, []]);
rmSync(join(state, 'orchestrator.lock'));
const syncing = join(state, 'base-feat-E.sync.lock.d');
lock(syncing, { waitMs: 0 });
t('while the merge driver syncs the base it waits', [step().lines?.includes('1 more repair(s) wait for the next tick'), dirty(base).length, did()], [true, 4, []]);
unlock(syncing);
const user = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd: base, stdio: 'ignore' });
step();
t('while someone works in the worktree it is left alone', [dirty(base).length, did()], [4, []]);
await new Promise((done) => { user.on('exit', done); user.kill('SIGKILL'); });
step();
t('AC1 the base worktree is clean again', [dirty(base), readFileSync(join(base, 'gen/api.js'), 'utf8')], [[], 'one\n']);
t('AC1 the ledger has it once, with the ticket it frees', did().map((e) => [e.result, e.root, e.frees.startable, e.detail]), [['cleared', `base:${SLUG}:standing`, ['R-1'], 'discarded gen/api.js, gen/gone.js, gen/staged.js and 1 more']]);
const [patch] = saved().map((f) => join(diffs, f));
git(base, 'apply', patch);
t('AC1 and the saved diff puts every change back', [readFileSync(join(base, 'gen/api.js'), 'utf8'), existsSync(join(base, 'gen/gone.js')), readFileSync(join(base, 'gen/staged.js'), 'utf8'), readFileSync(join(base, 'gen/new dir/né*.js'), 'utf8')], ['two\n', false, 'staged\n', 'new\n']);
clean(base);

// AC4: the map lists it, with the diff.
const { unblockLines } = await import('../desk/bin/unblock-view.mjs');
const { renderMap } = await import('../desk/bin/unblock-page.mjs');
const map = run('desk-q.mjs', '--json', 'unblock', SLUG);
t('AC4 the already-cleared entry carries the saved diff', map.cleared?.map((c) => [c.kind, c.diff]), [['base', patch]]);
t('AC4 the map\'s lines name it', unblockLines(map).at(-1).includes(`diff saved in ${patch}`), true);
t('AC4 and its page links to it', renderMap(map, { at: new Date().toISOString(), links: { pr: () => null, ticket: () => null, inbox: () => null } }).includes(`<a href="${pathToFileURL(patch).href}">Saved diff</a>`), true);

// The same file frozen again later is a new freeze; the same freeze is not taken twice.
put(join(base, 'gen/api.js'), 'three\n');
queue(stuck(ago(1)), READY);
step(); step();
t('a later freeze by the same file is cleared too, once', [dirty(base), did().length, saved().length], [[], 2, 2]);
put(join(base, 'gen/api.js'), 'four\n');
step();
t('so is one by the same file while the sync is still stuck since then', [dirty(base), did().length, saved().length], [[], 3, 3]);
// One file staged and then changed again, one staged and then put back as HEAD has it.
put(join(base, 'gen/api.js'), 'five\n'); put(join(base, 'gen/gone.js'), 'back\n'); git(base, 'add', 'gen');
put(join(base, 'gen/api.js'), 'six\n'); put(join(base, 'gen/gone.js'), 'gone\n');
step();
const stagedPatch = saved().filter((f) => f.endsWith('-staged.patch')).map((f) => join(diffs, f));
t('AC1 what was staged is saved beside the diff, and named', [dirty(base), stagedPatch.length, did().at(-1).detail.includes(stagedPatch[0]), /\+six/.test(readFileSync(did().at(-1).diff, 'utf8'))], [[], 1, true, true]);
git(base, 'apply', stagedPatch[0]);
t('AC1 and its patch puts the staged versions back', [readFileSync(join(base, 'gen/api.js'), 'utf8'), readFileSync(join(base, 'gen/gone.js'), 'utf8')], ['five\n', 'back\n']);
clean(base);

// ---- a ticket's worktree
reset();
const held = { 'K-1': { state: 'triaged', branch: 'feat/K-1', worktree: wt, worktree_busy: { at: ago(3), why: `its worktree ${wt} has uncommitted changes (gen/api.js)` } } };
const busy = () => JSON.parse(readFileSync(join(queueDir, 'queue.json'), 'utf8')).tickets['K-1'].worktree_busy ?? null;
put(join(wt, 'gen/api.js'), 'two\n'); put(join(wt, 'src/app.js'), 'mine\n'); put(join(wt, 'notes.txt'), 'mine\n');
queue({}, held);
step();
t('AC2 a ticket\'s worktree with a change of its own is left, and stays with the person', [dirty(wt).length, did(), saved(), run('desk-q.mjs', '--json', 'unblock', SLUG).roots?.map((r) => r.action)], [3, [], [], ["free K-1's worktree"]]);
git(wt, 'checkout', '-q', '--', 'src/app.js');
step();
t('AC1 with only generated changes its tracked files are put back, and an untracked one, which holds nothing, is left', [dirty(wt), did().map((e) => [e.result, e.key, e.frees.startable]), saved().length], [['?? notes.txt'], [['cleared', 'K-1', ['K-1']]], 1]);
t('AC4 its hold is dropped, and the map lists it once', [busy(), run('desk-q.mjs', '--json', 'unblock', SLUG).cleared?.map((c) => [c.key, !!c.diff])], [null, [['K-1', true]]]);
reset();
put(join(wt, 'src/app.js'), 'commit\n'); git(wt, 'commit', '-qam', 'unpushed'); put(join(wt, 'gen/api.js'), 'two\n');
queue({}, held);
step();
t('one whose branch is also not pushed stays held, and is not said to be freed', [busy() != null, did().map((e) => [e.result, e.frees.startable, /still held: its branch feat\/K-1 is 1 commit/.test(e.detail)])], [true, [['cleared', [], true]]]);

// ---- design copies that hide a ref
reset();
queue({}, {});
const calls = join(T, 'gh.calls'), fakes = join(T, 'fakes');
mkdirSync(fakes);
writeFileSync(join(fakes, 'gh'), `#!/bin/sh\necho "$@" >> "${calls}"\ncat > "${T}/gh.body"\n[ -e "${T}/gh.down" ] && { echo 'HTTP 502' >&2; exit 1; }\necho https://github.com/acme/quarry/pull/41\n`, { mode: 0o755 });
process.env.PATH = `${fakes}:${process.env.PATH}`;
const ghCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
const design = (name, version, extra = {}) => { const d = join(main, DIR, name); if (version) put(join(d, 'source.json'), source(name, version)); put(join(d, 'board.html'), `<p>${version}</p>`); for (const [f, s] of Object.entries(extra)) put(join(d, f), s); };
// Publishes the folder as it stands to its design ref, on origin and here.
const publish = (name) => { git(main, 'add', '-f', `${DIR}/${name}`); const tree = git(main, 'write-tree', `--prefix=${DIR}/${name}/`), sha = git(main, 'commit-tree', tree, '-m', name); git(main, 'push', '-q', 'origin', `${sha}:refs/desk/designs/${name}`); git(main, 'update-ref', `refs/desk/designs/${name}`, sha); };
// D-OLD tracks an older copy, D-SAME the ref's own, D-NEW a newer one, D-READ one code reads, D-PART only a
// stale board beside a README of its own, and D-ONLY has no ref.
for (const n of ['D-OLD', 'D-SAME', 'D-READ', 'D-PART']) { design(n, '2'); publish(n); }
design('D-NEW', '1'); publish('D-NEW');
rmSync(join(main, DIR), { recursive: true });
design('D-OLD', '1', { 'extra.txt': 'x' }); design('D-SAME', '2'); design('D-NEW', '3'); design('D-READ', '1'); design('D-ONLY', '1');
put(join(main, DIR, 'D-PART', 'board.html'), '<p>old</p>'); put(join(main, DIR, 'D-PART', 'README.md'), 'by hand\n');
put(join(main, 'src/app.js'), `read('${DIR}/D-READ/board.html')\n`);
git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', 'designs'); git(main, 'push', '-q', 'origin', 'main');
const tip = () => git(main, 'ls-remote', 'origin', 'refs/heads/main'), at = tip(), heads = () => git(main, 'ls-remote', '--heads', 'origin', 'desk-unblock/*').split('\n').filter(Boolean).map((l) => l.split('refs/heads/')[1]);
const copies = () => did().filter((e) => e.kind === 'design-copy').map((e) => `${e.result} ${e.key} ${e.pr ?? ''}`.trim()).sort();

config({ mode: 'report' });
t('AC3 at report no branch is pushed and no PR opened', [step().lines?.filter((l) => l.startsWith('would do: open a PR removing')).length, heads(), ghCalls(), copies()], [4, [], [], []]);
reset();
config({ perm: 'ask' });
step();
t('AC3 nor where config §3 does not grant it, which is said', [heads(), ghCalls(), did().some((e) => e.detail === 'config §3 pr-open is "ask"')], [[], [], true]);
config();
put(join(T, 'gh.down'), '');
step(); step();
t('AC3 a PR GitHub refused is not tried again on the next tick', [ghCalls().length, copies().filter((c) => c.startsWith('opened')), did().filter((e) => e.detail?.endsWith('its PR did not open: HTTP 502')).length], [1, [], 2]);
rmSync(join(T, 'gh.down')); rmSync(calls);
writeFileSync(file, readFileSync(file, 'utf8').trim().split('\n').map((l) => { const e = JSON.parse(l); return `${JSON.stringify({ ...e, at: new Date(Date.parse(e.at) - 2 * 3600000).toISOString() })}\n`; }).join(''));
step();
t('AC3 one PR is opened for the copies that hide a ref, and one newer or read by code is left', copies().slice(-2), ['opened design D-OLD 41', 'opened design D-PART 41']);
const reasons = did().filter((e) => e.result === 'failed').map((e) => e.detail);
t('AC3 a copy left is named with why', [reasons.some((d) => d.startsWith('it is version 3, newer than the 1 on refs/desk/designs/D-NEW')), reasons.includes('src/app.js:1 reads it')], [true, true]);
const [head] = heads(), args = ghCalls();
t('AC3 the PR is into the default branch from a branch of its own, and the default branch is not pushed to', [heads().length, args.length, args[0].startsWith(`pr create --repo acme/quarry --base main --head ${head} --title `), tip() === at], [1, 1, true, true]);
git(main, 'fetch', '-q', 'origin');
t('AC3 the branch removes those copies alone, and keeps a README the ref does not hold', git(main, 'diff', '--name-status', 'origin/main', `origin/${head}`).split('\n'), ['board.html', 'extra.txt', 'source.json'].map((f) => `D\t${DIR}/D-OLD/${f}`).concat(`D\t${DIR}/D-PART/board.html`));
t('AC3 the PR says what the ref does not hold', readFileSync(join(T, 'gh.body'), 'utf8').includes('No version of the ref has `extra.txt`'), true);
t('AC3 no checkout is touched', dirty(main), []);
step();
t('AC3 the next tick opens no second PR', [ghCalls().length, copies().filter((c) => c.startsWith('opened')).length], [1, 2]);
git(main, 'push', '-q', 'origin', `origin/${head}:refs/heads/main`); git(main, 'fetch', '-q', 'origin');
step(); step();
t('once the default branch has it, each copy is cleared once', copies().filter((c) => c.startsWith('cleared')), ['cleared design D-OLD 41', 'cleared design D-PART 41']);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
