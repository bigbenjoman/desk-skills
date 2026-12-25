// The unblock pass's repair of a design folder the default branch still tracks where a design ref has a
// different copy (unblock-acts.mjs): a reader of the branch gets the old copy. One PR, from a branch of its
// own, removes every such copy found; nothing is ever pushed to the default branch, and no checkout is
// touched. What one PR removes is not asked for again while the branch still tracks that same copy, whether
// the PR is open or was closed. A push or a PR that failed is tried again RETRY_MS later. The copy is cleared
// once the default branch no longer has it.
//
//   designCopies({ slug, past, main, now })  -> { records, todo }, as unblock-acts.mjs tierOne takes them. A
//              line of it carries `tree`, the tracked copy's, and `pr` once there is one
//
// What is found is read from the main checkout's refs as last fetched, and read again from origin before
// anything is pushed. A copy is left, as a failed line naming why, where it is a newer version than the ref's
// or another design, or where code on the branch reads it, and all are where config §3 does not grant git-push
// and pr-open.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { foldersOn, readerOf } from './design-migrate.mjs';
import { DESIGN_REFS, NET_TIMEOUT, canonicalUrl, compareVersions, designDir, fetchDesignRefs, gitErr, gitJson, gitOut, gitRaw, safeId, shadowingFiles, treeWithout } from './desk-design.mjs';
import * as E from './desk-env.mjs';
import { BEGIN, END } from './pr-body.mjs';
import { gitStop } from './remote-git.mjs';
import { entry, print } from './unblock-entry.mjs';

const BRANCH = 'desk-unblock/design-copies-';
const PERMS = ['git-push', 'pr-open'];
const RETRY_MS = 60 * 60 * 1000;

const rootOf = (slug, name) => `design-copy:${slug}:${name}`;
// What a try at copy `c` rests on: why it is left, or how many tries at it failed RETRY_MS ago or more.
const inputsOf = (c, kept, tries = 0) => print('design-copy', c.name, c.tree, kept ?? tries);
const short = (sha) => String(sha).slice(0, 7); // cut-ok: a sha

// Why the copy at `tree` is not desk's to remove, or null.
function keptWhy({ main, rev, dir, name, tree, ref }) {
  const mine = gitJson(main, `${tree}:source.json`), theirs = gitJson(main, `${ref}:source.json`);
  if (mine?.url && theirs?.url && canonicalUrl(mine.url) !== canonicalUrl(theirs.url)) return `it holds ${mine.url}, and ${ref} holds another design, ${theirs.url}`;
  if (mine && !theirs) return `${ref} records no version to compare it with`;
  if (mine && compareVersions(mine, theirs) > 0) return `it is version ${mine.version}, newer than the ${theirs.version} on ${ref}: publish it first (desk-design publish ${dir}/${name})`;
  const reader = readerOf(main, rev, dir, name);
  if (reader) return reader.error ? `the branch could not be searched for code reading it (${reader.error})` : `${reader.file}:${reader.line} reads it`;
  const held = PERMS.find((p) => E.permission(p) !== 'yes');
  return held ? `config §3 ${held} is "${E.permission(held)}"` : null;
}

// The copies `rev` tracks that hide a design ref, [{ name, path, ref, sha, tree, files, unheld }], but for
// those `skip(name, tree)` says to leave out.
function copiesOn({ main, rev, dir, skip = () => false }) {
  const refs = new Map(gitOut(main, ['for-each-ref', '--format=%(refname) %(objectname)', DESIGN_REFS]).split('\n').filter(Boolean).map((l) => { const [ref, sha] = l.split(' '); return [ref.slice(DESIGN_REFS.length), { ref, sha }]; }));
  return foldersOn(main, rev, dir).filter((f) => safeId(f.name) && refs.has(f.name) && !skip(f.name, f.tree)).flatMap(({ name, tree }) => {
    const { ref, sha } = refs.get(name), hidden = tree === gitOut(main, ['rev-parse', `${ref}^{tree}`]) ? null : shadowingFiles(main, ref, tree);
    return hidden ? [{ name, path: `${dir}/${name}/`, ref, sha, tree, ...hidden }] : [];
  });
}

export function designCopies({ slug, past, main, now = Date.now() }) {
  const none = { records: [], todo: [] };
  let dir = null;
  try { dir = designDir(); } catch { /* §2 Design canvases directory is none */ }
  if (!main || !dir || gitStop()) return none;
  const branch = E.configValue('default-branch') || 'main', rev = `refs/remotes/origin/${branch}`;
  const opened = new Map(past.filter((e) => e.kind === 'design-copy' && ['opened', 'cleared'].includes(e.result)).map((e) => [e.root, e]));
  const asked = (name, tree) => { const e = opened.get(rootOf(slug, name)); return e?.result === 'opened' && e.tree === tree; };
  let found, tracked;
  try {
    tracked = new Map(foldersOn(main, rev, dir).map((f) => [rootOf(slug, f.name), f.tree]));
    gitRaw(main, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
    found = copiesOn({ main, rev, dir, skip: asked });
  } catch { return none; } // a checkout git cannot read is looked at again on the next tick
  const records = [...opened.values()].filter((e) => e.result === 'opened' && tracked.get(e.root) !== e.tree).map(({ at: _, mode: _m, tick: _t, ...e }) => ({ ...e, result: 'cleared', detail: `${branch} no longer tracks that copy` }));
  if (!found.length) return { records, todo: [] };
  const entries = found.map((c) => {
    const root = rootOf(slug, c.name), kept = keptWhy({ main, rev, dir, ...c });
    const tries = past.filter((e) => e.root === root && e.result === 'failed' && e.tree === c.tree && now - Date.parse(e.at) >= RETRY_MS).length;
    return entry({ root, kind: 'design-copy', key: `design ${c.name}`, action: `open a PR removing ${c.path} from ${branch}, which hides the copy on ${c.ref}`, tree: c.tree, inputs: inputsOf(c, kept, tries) });
  });
  return { records, todo: [{ entries, run: (es) => openPr(es, { slug, main, rev, dir, branch }) }] };
}

const list = (files) => `${files.slice(0, 5).map((f) => `\`${f}\``).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;
function bodyOf(copies, { branch }) {
  const lines = copies.map((c) => `- \`${c.path}\` (${c.files.length} file(s)): \`${c.ref}\` has the design's newest copy, at ${short(c.sha)}${c.unheld.length ? `. No version of the ref has ${list(c.unheld)}; git history keeps ${c.unheld.length === 1 ? 'it' : 'them'}` : ''}`);
  return [BEGIN, `Removes the design copies \`${branch}\` still tracks where a design ref has a different one. A reader of the branch gets the old copy, so its designs render wrong or not at all.`, '',
    '### Changes', ...lines, '', '### Testing', 'Not run: desk\'s unblock pass opened this PR from the design refs on origin. It only deletes the files above.', END, ''].join('\n');
}

// Opens the PR for the copies `es` name, from origin as it is now: `es` with what came of each, or null where
// origin cannot be reached, for the next tick to try again.
function openPr(es, { slug, main, rev, dir, branch }) {
  if (!fetchDesignRefs(main).ok) return null;
  try { gitRaw(main, ['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${branch}:${rev}`], { timeout: NET_TIMEOUT }); } catch { return null; }
  const now = new Map(copiesOn({ main, rev, dir }).map((c) => [rootOf(slug, c.name), c]));
  const mine = es.flatMap((e) => (now.has(e.root) ? [{ e, c: now.get(e.root) }] : [])).map((x) => ({ ...x, kept: keptWhy({ main, rev, dir, ...x.c }) }));
  const left = mine.filter((x) => x.kept).map(({ e, c, kept }) => ({ ...e, tree: c.tree, inputs: inputsOf(c, kept), result: 'failed', detail: kept }));
  const copies = mine.filter((x) => !x.kept);
  if (!copies.length) return left;
  const done = (fields) => [...copies.map(({ e, c }) => ({ ...e, tree: c.tree, ...fields })), ...left];
  const cs = copies.map((x) => x.c), head = `${BRANCH}${print(branch, cs.map((c) => [c.name, c.tree]))}`;
  const title = E.ticketlessTitle(`remove ${cs.length === 1 ? 'a design copy that hides its' : `${cs.length} design copies that hide their`} design ref${cs.length === 1 ? '' : 's'}`, { type: 'chore' });
  try {
    // One pushed by a step that ended before its PR opened is used as it is: its name says what it removes.
    if (!gitOut(main, ['ls-remote', '--heads', 'origin', `refs/heads/${head}`], { timeout: NET_TIMEOUT })) {
      const tree = treeWithout(main, rev, new Set(cs.flatMap((c) => c.files.map((f) => `${c.path}${f}`))));
      const sha = gitOut(main, ['commit-tree', tree, '-p', rev, '-m', `${title}\n\n${cs.map((c) => c.path).join('\n')}`]);
      gitRaw(main, ['push', '-q', '--no-verify', 'origin', `${sha}:refs/heads/${head}`], { timeout: NET_TIMEOUT });
    }
  } catch (e) { return done({ result: 'failed', detail: `${head} could not be pushed: ${gitErr(e)}` }); }
  const pr = createPr({ main, branch, head, title, body: bodyOf(cs, { branch }) });
  return done(pr.n ? { result: 'opened', pr: pr.n, detail: `PR #${pr.n}` } : { result: 'failed', detail: `${head} is pushed, but its PR did not open: ${pr.why}` });
}

// Ready for review, as the merge driver looks at no draft that no ticket owns. -> { n } or { why }. A PR
// already open from `head` is that PR: gh refuses a second one naming it.
function createPr({ main, branch, head, title, body }) {
  const run = (args) => {
    const r = spawnSync('gh', args, { cwd: main, encoding: 'utf8', input: body, timeout: NET_TIMEOUT });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`;
    return { ok: r.status === 0 || /already exists:?\s+https:\S+\/pull\/\d+/.test(out), out };
  };
  const create = ['pr', 'create', '--repo', E.ghRepo(), '--base', branch, '--head', head, '--title', title, '--body-file', '-'];
  const { made } = E.createLabelled(run, create, E.ticketlessWaiver(), () => run(create));
  const n = Number(/\/pull\/(\d+)/.exec(made.out)?.[1]);
  return made.ok && n ? { n } : { why: made.out.trim().split('\n').pop() || 'gh printed nothing' };
}
