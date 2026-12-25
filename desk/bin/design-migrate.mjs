#!/usr/bin/env node
// Moves the design folders a repo tracks onto the design ref store, so its branches stop carrying
// them. `desk-design migrate` runs it:
//   node design-migrate.mjs
// Every folder under the design directory on the default branch, on each live batch base and on each
// docs/design-* and desk-shots/* branch on origin is listed with the branch it came from. A folder
// whose tickets (its source.json's tickets list) all finished more than RETIRE_DAYS ago, none reverted
// or requeued, and no open ticket in Jira linking its artifact (a search that fails keeps it), is
// retired: deleted, with no ref. Every other folder is published to
// refs/desk/designs/<FOLDER>, one commit per distinct copy, oldest version first, so a branch's newer
// copy is the ref's newest commit; a copy the ref already holds is not published again. Each published
// ref is then confirmed on origin with ls-remote and its copy rendered offline. One PR per branch
// (the default branch, each live batch base) deletes the retired and confirmed folders and adds the
// design directory to .gitignore; a re-run updates that PR. An open docs/design-* PR whose folders are
// all on refs is closed naming them, and each docs/design-* or desk-shots/* branch with no open PR is
// listed for deletion, or as holding an unpublished design. A folder that is not confirmed stays
// tracked, with the reason printed, and so does one a branch's code reads (its path named outside the
// design directory, not in a comment or a prose file), on that branch, naming the file and line. A copy
// saved before save copied its support.js and /_blob/ assets is first completed with them from its
// artifact's snapshot under the state folder, which a session reads with the Artifact tool; one whose
// source.json names no Claude Design artifact, or whose snapshot lacks them, stays tracked saying so.
// Nothing at all happens when the repo's visibility cannot be read.
// Every rendered screenshot the keep rule leaves off a ref is printed, then their total size.
// With a Jira tracker, each folder confirmed on its ref, and each design ref origin already held for a
// design no branch tracks, then has its hand-off put on every unfinished ticket its source.json lists
// (design-backfill.mjs), through this checkout's desk-jira and under its config §3 jira-edit and
// jira-others; each ticket it could not write is printed with its reason, and filed as one needs-you item.
// Exit 0 once migrated, 3 when the visibility could not be read, origin could not be reached or a
// delete PR was not opened, which the summary line names with its reason.
//   node design-migrate.mjs --all
// Migrates every repo desk is configured for on this machine (each config under
// ~/.config/desk/repos/), each in a child process in its config's §2 Primary repo root with nothing of
// the repo it started in, so each reads its own design directory and Jira site. First it checks a
// browser can render, and stops naming the install command, touching no repo, when none can (exit 6).
// Prints each repo's migrate, then one summary line per repo: the folders published, left tracked
// (each with its reason, a delete PR that could not be opened among them), deleted and the tickets its
// hand-off wrote and could not write; nothing to
// migrate; or why it was not migrated (an unreadable config, no repo root, a missing one, a root holding
// another repo's checkout, or its migrate failing, which leaves the other repos migrated). Exit 0 when
// every repo migrated or had nothing to, 3 when any was not migrated or left a delete PR unopened.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addAsk } from './asks.mjs';
import { backfill } from './design-backfill.mjs';
import { DESIGN_REFS, NET_TIMEOUT, UNRECORDED_TRAILER, canonicalUrl, checkCopy, collect, compareVersions, designDir, fillCopy, gitErr, gitJson, gitOut as git, gitRaw, isArtifactUrl, keptFiles, render, restoreBinaries, safeId, snapshotReader, treeOf, unpackTree, withTempIndex } from './desk-design.mjs';
import { clipText } from './cut-text.mjs';
import { childRepoEnv, configFileRoot, configuredRepos } from './desk-env.mjs';
import { factLineNumbers } from './jira-field-repairs.mjs';
import { checkItem } from './needs-you-contract.mjs';
import { revertedPr, WATCH_DAYS } from './post-merge.mjs';
import { jiraFinish, jiraProjects, linkingSearch } from './design-refs.mjs';
import { lastLine } from './ticket-fill.mjs';

// A design retires on the window the design ref sweep deletes its ref on: post-merge.mjs's revert window.
export const RETIRE_DAYS = WATCH_DAYS;
// The branch each delete PR comes from is this followed by the branch it deletes from, so a re-run on
// any machine finds the PR already open.
export const MIGRATE_BRANCH = 'desk-design-migrate/';
const RANK = { default: 0, base: 1, docs: 2, shots: 3 };
const DAY = 86_400_000;

const tryGit = (root, args, o) => { try { return git(root, args, o); } catch { return null; } };
const short = (sha) => String(sha ?? '').slice(0, 7);
export const sizeOf = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : bytes >= 1e3 ? `${(bytes / 1e3).toFixed(1)} kB` : `${bytes} B`);
const withTemp = (prefix, fn) => {
  const tmp = mkdtempSync(join(tmpdir(), prefix));
  try { return fn(tmp); } finally { rmSync(tmp, { recursive: true, force: true }); }
};
const withTempAsync = async (prefix, fn) => {
  const tmp = mkdtempSync(join(tmpdir(), prefix));
  try { return await fn(tmp); } finally { rmSync(tmp, { recursive: true, force: true }); }
};

// The folders directly under <dir> at <rev>: [{name, tree}].
export function foldersOn(root, rev, dir) {
  const out = tryGit(root, ['ls-tree', '-d', rev, '--', `${dir}/`]);
  if (!out) return [];
  return out.split('\n').map((l) => {
    const [head, path] = l.split('\t');
    return { name: path.slice(dir.length + 1), tree: head.split(' ')[2] };
  }).filter((f) => f.name && !f.name.includes('/'));
}

const sourceIn = (root, rev) => gitJson(root, `${rev}:source.json`);

// What migrate does with a folder, from its copies' source.json records and each ticket's state
// (`ticket(key)` -> {state: 'finished', at} | {state: 'open' | 'unknown', why}): retire it when every
// ticket finished more than RETIRE_DAYS before `now`, else publish it. -> {action, why}
// Every copy counts: one with no source.json, or one listing no tickets, cannot show its design is done.
export function classify(sources, ticket, now) {
  if (!sources.length || sources.every((s) => !s)) return { action: 'publish', why: 'it has no source.json' };
  if (sources.some((s) => !s)) return { action: 'publish', why: 'a copy of it has no source.json' };
  const keysOf = (s) => (Array.isArray(s.tickets) ? s.tickets : []).map((t) => t?.key).filter((k) => typeof k === 'string' && k);
  if (sources.some((s) => !keysOf(s).length)) return { action: 'publish', why: sources.length > 1 ? 'one copy\'s source.json lists no tickets' : 'its source.json lists no tickets' };
  const keys = [...new Set(sources.flatMap(keysOf))];
  const states = keys.map((key) => ({ key, ...ticket(key) }));
  const unread = states.filter((s) => s.state !== 'finished' && s.state !== 'open');
  if (unread.length) return { action: 'publish', why: unread.map((s) => s.why ?? `Jira could not return ${s.key}`).join('; ') };
  const open = states.filter((s) => s.state === 'open');
  if (open.length) return { action: 'publish', why: open.map((s) => s.why ?? `${s.key} is not finished`).join('; ') };
  const recent = states.filter((s) => !(Date.parse(s.at) <= now - RETIRE_DAYS * DAY));
  if (recent.length) return { action: 'publish', why: `${recent.map((s) => s.key).join(', ')} finished within ${RETIRE_DAYS} days` };
  return { action: 'retire', why: `every ticket it served (${keys.join(', ')}) finished more than ${RETIRE_DAYS} days ago` };
}

// Prose and ignore files name paths without reading them.
const PROSE = /(\.(md|mdx|markdown|rst|adoc|txt)|(^|\/)\.git(ignore|attributes))$/i;
const COMMENT_LINE = /^\s*(\/\/|#|\*|\/\*|<!--)/;
const COMMENT_BEFORE = /(^|\s)(\/\/|#|\/\*|<!--)/;
// The first line on <rev> outside <dir>/ that names <dir>/<name> as a path, in a code, test, script or
// workflow file and not in a comment: deleting the folder would break what reads it. A search that fails
// counts as a reader, so the folder stays. -> {file, line} | {error} | null
export function readerOf(root, rev, dir, name) {
  const esc = (s) => s.replace(/[.[\]()*+?^${}|\\]/g, '\\$&');
  const pattern = `(^|[^A-Za-z0-9_.-])${esc(dir)}/${esc(name)}([^A-Za-z0-9_.-]|$)`;
  let out;
  try { out = gitRaw(root, ['-c', 'color.grep=never', 'grep', '-I', '-n', '-z', '-E', '-e', pattern, rev, '--', '.', `:(exclude)${dir}/`]); }
  catch (e) { if (e?.status === 1) return null; return { error: gitErr(e) }; }
  const re = new RegExp(pattern);
  for (const hit of out.split('\n')) {
    const [path, line, text = ''] = hit.split('\0');
    const file = path?.startsWith(`${rev}:`) ? path.slice(rev.length + 1) : path;
    // A block comment opened and closed on the line is blanked, keeping the path's place in the text; a
    // '/*' inside a word, as in a glob string, opens none.
    const code = text.replace(/(^|\s)\/\*.*?\*\//g, (c) => ' '.repeat(c.length));
    const at = code.search(re);
    if (!file || !line || PROSE.test(file) || at < 0 || COMMENT_LINE.test(code) || COMMENT_BEFORE.test(code.slice(0, at + 1))) continue;
    return { file, line: Number(line) };
  }
  return null;
}

// A commit on <base> with the paths <files> removed, built in a temporary index so no checkout is touched.
// `also(env)` changes that index further. -> its sha.
export function removeCommit(root, base, files, message, also = () => {}) {
  return withTempIndex((env) => {
    git(root, ['read-tree', base], { env });
    if (files.length) gitRaw(root, ['update-index', '--force-remove', '-z', '--stdin'], { env, input: `${files.join('\0')}\0` });
    also(env);
    const tree = git(root, ['write-tree'], { env });
    return git(root, ['commit-tree', tree, '-p', base, '-m', message]);
  });
}
// The same that deletes each <dir>/<name>/ and has .gitignore ignore <dir>/. -> its sha.
export function deleteCommit(root, base, dir, names, message) {
  const files = gitRaw(root, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', base, '--', ...names.map((n) => `${dir}/${n}/`)]).split('\0').filter(Boolean);
  return removeCommit(root, base, files, message, (env) => {
    let ignore = '';
    try { ignore = gitRaw(root, ['show', `${base}:.gitignore`]); } catch { /* none yet */ }
    const d = dir.replace(/^\/+|\/+$/g, '');
    if (!ignore.split('\n').map((l) => l.trim()).some((l) => [d, `${d}/`, `/${d}`, `/${d}/`].includes(l))) {
      const text = `${ignore}${ignore && !ignore.endsWith('\n') ? '\n' : ''}/${d}/\n`;
      const sha = git(root, ['hash-object', '-w', '--stdin'], { input: text });
      git(root, ['update-index', '--add', '--cacheinfo', `100644,${sha},.gitignore`], { env });
    }
  });
}

// GitHub refuses a PR description longer than this many characters.
export const BODY_LIMIT = 65_536;
const LINE_MAX = 300;
const oneLine = (s) => clipText(String(s ?? '').split('\n')[0], LINE_MAX);

// The delete PR's description: one line per folder, each kept folder's brief reason, and folders past
// what fits under BODY_LIMIT counted rather than listed (migrate's output lists every one in full).
function prBody({ target, dir, deleted, kept, release }) {
  const head = `Deletes the design folders \`${target}\` tracks that are now on origin's design refs (\`${DESIGN_REFS}<FOLDER>\`), or whose tickets all finished long ago, and adds \`${dir}/\` to \`.gitignore\`. desk reads a design from its ref, and \`desk-design fetch\` unpacks it into \`${dir}/\`, which git now ignores.`;
  const tail = ['', '## Before this merges',
    release
      ? `The first desk release that reads design refs is \`${release}\`.`
      : 'No desk release reads design refs yet, so this cannot merge until one does.',
    'Everyone who runs desk on this repo runs `/desk-update` before this merges: a desk older than that release reads designs only from the branch, and finds none once they are deleted.'];
  const sections = [
    ['## Deleted', deleted.map((d) => `- \`${dir}/${d.name}/\`: ${oneLine(d.why)}`)],
    ...(kept.length ? [['## Left tracked', kept.map((k) => `- \`${dir}/${k.name}/\`: ${oneLine(k.brief ?? k.why)}`)]] : []),
  ];
  const more = (n) => `- and ${n} more folder(s), listed in desk-design migrate's output`;
  let room = BODY_LIMIT - 1 - [head, ...tail].join('\n').length - sections.reduce((n, [h, items]) => n + 2 + h.length + 1 + more(items.length).length, 0);
  const lines = [head];
  for (const [h, items] of sections) {
    lines.push('', h);
    let i = 0;
    for (; i < items.length && items[i].length + 1 <= room; i++) { lines.push(items[i]); room -= items[i].length + 1; }
    if (i < items.length) lines.push(more(items.length - i));
  }
  lines.push(...tail);
  return `${lines.join('\n')}\n`;
}

// Completes a copy (`c` its branch and source.json) unpacked at `at` whose only missing files are a
// support.js or /_blob/ assets, reading them through `artifact`. Returns why it could not, or null when
// it was completed or lacks nothing of that kind.
function completeCopy(at, c, artifact) {
  let shape;
  try { shape = collect(at); } catch { return null; }
  if (!shape.lacks.length || shape.alsoMissing) return null;
  const what = shape.lacks.map((l) => l.runtime ?? `asset ${l.asset}`).join(', ');
  const url = c.source?.url;
  if (!url || !isArtifactUrl(url)) return `${c.branch}'s copy lacks ${what}, which only its artifact serves, and its source.json names no Claude Design artifact to read them from`;
  let got;
  try { got = artifact(url, { runtime: shape.lacks.some((l) => l.runtime), assets: shape.lacks.filter((l) => l.asset).map((l) => l.asset) }); }
  catch (e) { got = { ok: false, why: String(e?.message ?? e).split('\n')[0] }; }
  if (!got?.ok) return `${c.branch}'s copy lacks ${what}, and reading them from ${url} failed: ${got?.why ?? 'no answer'}`;
  fillCopy(at, got);
  return null;
}

// Migrates <root>'s design folders. `ticket(key)` gives a ticket's state (classify), `check(dir)` renders
// a published copy (checkCopy's {ok, why}), `gh` is {openPrs(), create({base, head, title, body}),
// edit(n, {title, body}), close(n, comment)}, `release` names the first desk release that reads design
// refs (or null). `backfill(designs, say)`, where given, puts each design's hand-off on its tickets
// (design-backfill.mjs) for every folder confirmed on its ref and every design ref origin holds that no
// branch tracks, and its result is `backfill`; nothing it finds changes what is deleted. `linking(url)`
// (design-refs.mjs linkingSearch's {ok, issues} | {ok: false, why}), where given, is asked before a
// folder retires; null with no Jira tracker, when no search runs. `state` is the repo's state folder,
// whose snapshots restore the binaries a copy committed before design refs left out (restoreBinaries).
// `artifact(url, {runtime, assets})` (desk-design.mjs snapshotReader's {ok, runtime, assets} | {ok: false,
// why}), where given, supplies what a copy saved before save copied them lacks: its support.js and its
// /_blob/ assets, which only the artifact serves. The copy is published completed (fillCopy).
// -> {state: 'done' | 'visibility' | 'offline', lines, ...}
export async function migrate({ root, dir, remote = 'origin', defaultBranch, bases = [], visibility, ticket, check, gh, release = null, backfill = null, linking = null, artifact = null, state = null, now = Date.now() }) {
  const lines = [];
  const say = (l) => lines.push(l);
  // `held`: a folder published or retired that a branch keeps tracked all the same, {name, branch, why}.
  // `unopened`: a delete PR that could not be pushed or opened, {base, deleted, why}.
  const out = { lines, dir, folders: 0, published: [], retired: [], kept: [], held: [], unopened: [], prs: [], closed: [], branches: { delete: [], hold: [] }, dropped: { files: [], bytes: 0 } };
  if (!['private', 'internal', 'public'].includes(visibility)) {
    say('not migrated: could not read whether the repo is public or private (gh signed out, or the read failed), so nothing was published, deleted or opened, and every design folder stays tracked');
    return { ...out, state: 'visibility' };
  }
  let heads;
  try {
    heads = git(root, ['ls-remote', '--heads', remote], { timeout: NET_TIMEOUT }).split('\n').filter(Boolean)
      .map((l) => l.split('\t')[1]?.replace(/^refs\/heads\//, '')).filter(Boolean);
  } catch (e) {
    say(`not migrated: could not reach ${remote} (${gitErr(e)}), so nothing was published or deleted, and every design folder stays tracked`);
    return { ...out, state: 'offline' };
  }
  const sources = [
    { branch: defaultBranch, kind: 'default' },
    ...[...new Set(bases)].filter((b) => b && b !== defaultBranch).map((branch) => ({ branch, kind: 'base' })),
    ...heads.filter((h) => h.startsWith('docs/design-')).sort().map((branch) => ({ branch, kind: 'docs' })),
    ...heads.filter((h) => h.startsWith('desk-shots/')).sort().map((branch) => ({ branch, kind: 'shots' })),
  ].filter((s) => heads.includes(s.branch));
  const tracking = (b) => `refs/remotes/${remote}/${b}`;
  try {
    git(root, ['fetch', '-q', '--no-tags', remote, ...sources.map((s) => `+refs/heads/${s.branch}:${tracking(s.branch)}`), `+${DESIGN_REFS}*:${DESIGN_REFS}*`], { timeout: NET_TIMEOUT * 5 });
  } catch (e) {
    say(`not migrated: could not fetch from ${remote} (${gitErr(e)}), so nothing was published or deleted, and every design folder stays tracked`);
    return { ...out, state: 'offline' };
  }
  const onRemote = new Map((tryGit(root, ['ls-remote', remote, `${DESIGN_REFS}*`], { timeout: NET_TIMEOUT }) ?? '').split('\n').filter(Boolean)
    .map((l) => { const [sha, ref] = l.split('\t'); return [ref.slice(DESIGN_REFS.length), sha]; }));

  // Every folder, with each branch's copy.
  const folders = new Map();
  for (const s of sources) {
    for (const f of foldersOn(root, tracking(s.branch), dir)) {
      if (!folders.has(f.name)) folders.set(f.name, { name: f.name, copies: [] });
      folders.get(f.name).copies.push({ ...s, tree: f.tree, source: sourceIn(root, f.tree) });
    }
  }
  if (!folders.size) say(`none: no branch on ${remote} tracks a design folder under ${dir}/`);
  const names = [...folders.keys()].sort();
  out.folders = names.length;
  for (const name of names) {
    const f = folders.get(name);
    Object.assign(f, classify(f.copies.map((c) => c.source), ticket, now));
    // A ticket can use a design it is not listed on (desk matches by artifact URL), so before a folder
    // retires, Jira is searched for an open ticket linking it, as the design ref sweep does before a ref
    // goes: one found, or a search that fails, publishes it instead.
    if (f.action === 'retire' && linking) {
      const urls = [...new Set(f.copies.map((c) => c.source?.url).filter(Boolean))];
      for (const url of urls) {
        let l;
        try { l = linking(url); } catch (e) { l = { ok: false, why: gitErr(e) }; }
        if (!l?.ok) { Object.assign(f, { action: 'publish', why: `${f.why}, but the Jira search for tickets linking ${url} failed (${l?.why ?? 'no answer'})` }); break; }
        const open = (l.issues ?? []).map((i) => i.key).filter(Boolean).sort();
        if (open.length) { Object.assign(f, { action: 'publish', why: `${f.why}, but ${open.join(', ')} link${open.length === 1 ? 's' : ''} ${url} and ${open.length === 1 ? 'is' : 'are'} not Done` }); break; }
      }
    }
    say(`folder: ${dir}/${name}/ from ${f.copies.map((c) => c.branch).join(', ')}: ${f.action === 'retire' ? 'retire' : 'publish'}, as ${f.why}`);
  }

  const dropped = new Set();
  for (const name of names) {
    const f = folders.get(name);
    if (f.action === 'retire') { f.ok = true; f.done = `${f.why}, so no ref was published`; out.retired.push(name); continue; }
    const refName = `${DESIGN_REFS}${name}`;
    const start = onRemote.get(name) ?? null;
    let tip = start;
    const keep = (why, brief = why) => { f.ok = false; f.kept = why; f.brief = brief; out.kept.push({ name, why }); say(`kept: ${dir}/${name}/ stays tracked: ${why}`); };
    // desk fetches a design only by a name it accepts, so a folder named otherwise would be published
    // where nothing could fetch it back.
    if (!safeId(name)) { keep(`desk cannot fetch a design named ${name} (a name is letters, digits, '.', '_' and '-', starting with a letter or digit)`); continue; }
    // Distinct copies, oldest version first; a tie goes to the default branch, then a base, then a branch.
    const copies = [...new Map(f.copies.map((c) => [c.tree, c])).values()]
      .sort((a, b) => compareVersions(a.source, b.source) || RANK[a.kind] - RANK[b.kind]);
    let failed = null;
    // What the keep rule leaves of each copy, by its tree: every branch holding that tree shares it.
    const keptOf = new Map();
    // Why a copy lacking files only its artifact serves could not be completed, by its tree.
    const unfilledOf = new Map();
    // The newest recorded version on the ref (its source.json) and its tree: a copy with no source.json
    // is kept in the history but never left as the tip, which readers find a design by.
    let held = start ? sourceIn(root, start) : null;
    let heldTree = held ? git(root, ['rev-parse', `${start}^{tree}`]) : null;
    for (const c of copies) {
      let kept;
      try {
        kept = withTemp('desk-design-migrate-', (tmp) => {
          const at = join(tmp, name);
          unpackTree(root, c.tree, at);
          // A copy committed with the .gitignore an earlier save wrote lacks the binaries it lists:
          // restored from the repo state's snapshot, or the copy is not read and the folder is kept.
          restoreBinaries(at, { state });
          // A copy lacking files only its artifact serves is published completed, or not at all: an
          // incomplete one could land on top of a copy an earlier run completed. Its branch keeps it.
          const unfilled = artifact ? completeCopy(at, c, artifact) : null;
          if (unfilled) return { unfilled };
          for (const d of keptFiles(at).dropped) {
            const p = `${dir}/${name}/${d}`;
            if (dropped.has(p)) continue;
            dropped.add(p);
            out.dropped.bytes += statSync(join(at, d)).size;
            say(`dropped: ${p} (from ${c.branch}: a rendered screenshot or its record, which the ref does not keep)`);
          }
          return treeOf(root, at).tree;
        });
      } catch (e) { failed = `could not read ${c.branch}'s copy (${String(e?.message ?? e).split('\n')[0]})`; break; }
      if (kept?.unfilled) { unfilledOf.set(c.tree, kept.unfilled); continue; }
      if (!kept) { failed = `the keep rule leaves no file of ${c.branch}'s copy to publish`; break; }
      keptOf.set(c.tree, kept);
      const history = tip ? git(root, ['log', '--format=%T', tip]).split('\n') : [];
      if (history.includes(kept)) continue;
      if (held?.url && c.source?.url && canonicalUrl(held.url) !== canonicalUrl(c.source.url)) { failed = `${refName} already holds ${held.url}, another design`; break; }
      // A version newer than this copy, saved since, stays the newest.
      if (held && c.source && compareVersions(held, c.source) > 0) continue;
      // A copy with no source.json cannot show its design is done: its commit carries the trailer the
      // design ref sweep reads, in the history every later version keeps, to keep the ref.
      tip = git(root, ['commit-tree', kept, ...(tip ? ['-p', tip] : []), '-m', `design: ${name}, migrated from ${c.branch}${c.source?.url ? `\n\n${c.source.url}` : `\n\n${UNRECORDED_TRAILER}`}`]);
      if (c.source) { held = c.source; heldTree = kept; }
    }
    for (const c of f.copies) { c.kept = keptOf.get(c.tree) ?? null; c.unfilled = unfilledOf.get(c.tree) ?? null; }
    // A copy skipped for want of its files still belongs to its own design: one of another keeps the
    // folder, as publishing it would have, so its tickets never take this design's hand-off.
    const other = held?.url && f.copies.find((c) => c.unfilled && c.source?.url && canonicalUrl(c.source.url) !== canonicalUrl(held.url));
    if (!failed && other) failed = `${refName} would hold ${held.url}, but ${other.branch}'s copy is ${other.source.url}, another design`;
    if (failed) { keep(failed); continue; }
    if (!tip) { keep([...new Set(unfilledOf.values())].join('; ')); continue; }
    // A copy with no source.json landed last: the tip is that copy with the recorded source.json added,
    // so the branch's copy is still the newest while readers can find the design by its URL.
    if (tip !== start && heldTree && !sourceIn(root, tip)) {
      const record = gitRaw(root, ['ls-tree', '-z', heldTree, 'source.json']).split('\0')[0];
      const entries = gitRaw(root, ['ls-tree', '-z', tip]).split('\0').filter((l) => l && l.split('\t')[1] !== 'source.json');
      const tree = git(root, ['mktree', '-z'], { input: `${[...entries, record].join('\0')}\0` });
      tip = git(root, ['commit-tree', tree, '-p', tip, '-m', `design: ${name}, its source.json (version ${held.version ?? '?'}) added${held.url ? `\n\n${held.url}` : ''}`]);
    }
    // Every copy's tickets on the tip's source.json: the hand-off, cleanup and the ref sweep read only the
    // tip's, so a ticket listed only on an older copy would get no hand-off and could lose the ref.
    const tipSource = tip ? sourceIn(root, tip) : null;
    if (tipSource) {
      const keyOf = (x) => (typeof x === 'string' ? x : x?.key);
      const listed = (s) => (Array.isArray(s?.tickets) ? s.tickets : []);
      const have = new Set(listed(tipSource).map(keyOf).filter(Boolean));
      const extra = [];
      for (const s of [start ? sourceIn(root, start) : null, ...f.copies.map((c) => c.source)]) {
        for (const x of listed(s)) { const k = keyOf(x); if (k && !have.has(k)) { have.add(k); extra.push(x); } }
      }
      if (extra.length) {
        const blob = git(root, ['hash-object', '-w', '--stdin'], { input: `${JSON.stringify({ ...tipSource, tickets: [...listed(tipSource), ...extra] }, null, 2)}\n` });
        const entries = gitRaw(root, ['ls-tree', '-z', tip]).split('\0').filter((l) => l && l.split('\t')[1] !== 'source.json');
        const tree = git(root, ['mktree', '-z'], { input: `${[...entries, `100644 blob ${blob}\tsource.json`].join('\0')}\0` });
        tip = git(root, ['commit-tree', tree, '-p', tip, '-m', `design: ${name}, every copy's tickets on its source.json (${extra.map(keyOf).join(', ')})${tipSource.url ? `\n\n${tipSource.url}` : ''}`]);
      }
    }
    if (tip !== start) {
      try { gitRaw(root, ['push', '-q', '--no-verify', remote, `${tip}:${refName}`], { timeout: NET_TIMEOUT }); }
      catch (e) { keep(`could not push ${refName} to ${remote} (${gitErr(e)})`); continue; }
      gitRaw(root, ['update-ref', refName, tip]);
      say(`published: ${refName} on ${remote} (${short(tip)}${start ? `, after ${short(start)}` : ', its first version'})`);
      out.published.push(name);
    } else say(`unchanged: ${refName} on ${remote} already holds every copy (${short(tip)})`);
    // Confirmed: origin shows the ref at the commit published, and that copy renders with nothing missing.
    let seen = null;
    try { seen = git(root, ['ls-remote', remote, refName], { timeout: NET_TIMEOUT }).split(/\s/)[0] || null; } catch (e) { keep(`could not read ${refName} back from ${remote} (${gitErr(e)})`); continue; }
    if (seen !== tip) { keep(`${remote} shows ${refName} at ${short(seen) || 'nothing'}, not the ${short(tip)} published`); continue; }
    let r;
    try { r = await withTempAsync('desk-design-check-', async (tmp) => { const at = join(tmp, name); unpackTree(root, tip, at); return check(at); }); }
    catch (e) { r = { ok: false, why: e?.code === 6 ? `no browser to render the published copy with (${String(e.message).split('\n')[0]})` : String(e?.message ?? e).split('\n')[0] }; }
    // An earlier run may have published the copy that could not be completed now: say why it was not.
    if (!r?.ok) {
      const at = `the published copy at ${short(tip)} does not render`;
      keep([`${at}: ${r?.why ?? 'unknown failure'}`, ...new Set(unfilledOf.values())].join('; '), r?.missing?.length ? `${at}: ${r.missing.length} file(s) missing` : undefined);
      continue;
    }
    f.ok = true; f.tip = tip; f.history = git(root, ['log', '--format=%T', tip]).split('\n');
    f.done = `on \`${refName}\` at ${short(tip)}, which renders offline with nothing missing`;
  }
  out.dropped.files = [...dropped];
  if (dropped.size) say(`dropped in total: ${dropped.size} file(s), ${sizeOf(out.dropped.bytes)}, rendered screenshots and their records that desk-design render draws on demand`);

  // A branch's copy is safe to delete once its folder retired, or once the confirmed ref's history
  // holds that very copy: a copy passed over for a newer version on the ref is not on it.
  const copyOf = (f, branch) => f.copies.find((c) => c.branch === branch);
  const onRef = (f, c) => f.action === 'retire' || !!(f.ok && f.history && c.kept && f.history.includes(c.kept));
  const notOn = (f, c) => c.unfilled ?? (f.ok ? `${c.branch}'s copy is not on ${DESIGN_REFS}${f.name}, which holds a newer version saved since, so deleting it would lose that copy` : f.kept);
  const briefOf = (f, c) => (f.ok ? notOn(f, c) : f.brief ?? f.kept);

  // One delete PR per branch the code merges into.
  let open = null;
  const openPrs = () => (open ??= gh.openPrs() ?? []);
  for (const target of sources.filter((s) => s.kind === 'default' || s.kind === 'base')) {
    const here = names.map((n) => folders.get(n)).filter((f) => copyOf(f, target.branch));
    // A folder code on the branch reads stays, or deleting it would break that code once merged.
    const readers = new Map(here.filter((f) => onRef(f, copyOf(f, target.branch)))
      .map((f) => [f.name, readerOf(root, tracking(target.branch), dir, f.name)]));
    const read = (f) => readers.get(f.name);
    const deleted = here.filter((f) => onRef(f, copyOf(f, target.branch)) && !read(f)).map((f) => ({ name: f.name, why: f.done }));
    const kept = here.filter((f) => !onRef(f, copyOf(f, target.branch)) || read(f)).map((f) => ({
      name: f.name,
      why: !read(f) ? notOn(f, copyOf(f, target.branch))
        : read(f).error ? `could not search ${target.branch} for code reading it (${read(f).error}), so it stays until a run can`
          : `\`${read(f).file}:${read(f).line}\` on ${target.branch} reads it, so deleting it would break that file`,
      brief: !read(f) ? briefOf(f, copyOf(f, target.branch)) : read(f).error ? `could not search ${target.branch} for code reading it` : undefined,
    }));
    for (const k of kept) {
      if (!folders.get(k.name).ok) continue;
      say(`kept: ${dir}/${k.name}/ stays tracked on ${target.branch}: ${k.why}`);
      out.held.push({ name: k.name, branch: target.branch, why: k.why });
    }
    const head = `${MIGRATE_BRANCH}${target.branch}`;
    if (!deleted.length) {
      if (here.length) say(`no PR: nothing ${target.branch} tracks is safe to delete yet`);
      // A PR an earlier run opened would delete what is no longer safe to: close it.
      const stale = openPrs().find((p) => p.headRefName === head && p.baseRefName === target.branch);
      if (stale) {
        try {
          gh.close(stale.number, `desk-design migrate ran again and found nothing ${target.branch} tracks that is safe to delete yet, so this PR no longer applies. A later run opens a new one.`);
          say(`closed: #${stale.number} (${head} into ${target.branch}): nothing on ${target.branch} is safe to delete now`);
          out.closed.push(stale.number);
        } catch (e) { say(`not closed: #${stale.number} (${head}): ${String(e?.message ?? e).split('\n')[0]}`); }
      }
      continue;
    }
    const title = `chore(design): move ${target.branch}'s design folders to design refs`;
    const body = prBody({ target: target.branch, dir, deleted, kept, release });
    const sha = deleteCommit(root, tracking(target.branch), dir, deleted.map((d) => d.name), `${title}\n\n${deleted.map((d) => `${dir}/${d.name}/`).join('\n')}`);
    try { gitRaw(root, ['push', '-q', '--no-verify', '--force', remote, `${sha}:refs/heads/${head}`], { timeout: NET_TIMEOUT }); }
    catch (e) {
      const why = `could not push ${head} to ${remote} (${gitErr(e)})`;
      say(`no PR: ${why}, so ${target.branch} keeps every folder`);
      out.unopened.push({ base: target.branch, deleted: deleted.map((d) => d.name), why });
      continue;
    }
    const pr = openPrs().find((p) => p.headRefName === head && p.baseRefName === target.branch);
    try {
      if (pr) { gh.edit(pr.number, { title, body }); say(`updated: #${pr.number} (${head} into ${target.branch}) now deletes ${deleted.length} folder(s)`); }
      const number = pr ? pr.number : gh.create({ base: target.branch, head, title, body });
      if (!pr) say(`opened: ${number ? `#${number}` : 'a PR'} (${head} into ${target.branch}) deleting ${deleted.length} folder(s)`);
      out.prs.push({ number, base: target.branch, updated: !!pr, deleted: deleted.map((d) => d.name) });
    } catch (e) {
      const why = String(e?.message ?? e).split('\n')[0];
      say(`no PR: ${why}; ${head} is pushed, so a re-run opens or updates it`);
      out.unopened.push({ base: target.branch, deleted: deleted.map((d) => d.name), why, ...(pr ? { pr: pr.number } : {}) });
      continue;
    }
    for (const d of deleted) say(`  delete: ${dir}/${d.name}/`);
  }

  // A docs/design-* or desk-shots/* branch is safe to delete once each folder on it is on a ref, or on
  // the default branch with the same content.
  const onDefault = new Map(folders.size ? [...folders.values()].flatMap((f) => f.copies.filter((c) => c.kind === 'default').map((c) => [f.name, c.tree])) : []);
  // `own`: the branch's copy differs from the default branch's, so it is the branch's own design.
  const safe = (branch) => names.map((n) => folders.get(n)).filter((f) => copyOf(f, branch)).map((f) => {
    const c = copyOf(f, branch);
    const own = onDefault.get(f.name) !== c.tree;
    return { name: f.name, own, ok: !own || onRef(f, c) };
  });
  for (const s of sources.filter((x) => x.kind === 'docs')) {
    const pr = openPrs().find((p) => p.headRefName === s.branch);
    const on = safe(s.branch);
    // Closed once every folder on it is safe and at least one was published to a ref, its own copy or
    // the default branch's same one.
    const pub = on.filter((x) => folders.get(x.name).tip);
    if (!pr || !pub.length || !on.every((x) => x.ok)) continue;
    const refs = pub.map((x) => `${DESIGN_REFS}${x.name}`).join(', ');
    // A PR changing anything outside the design directory still has that to merge: it stays open.
    const base = heads.includes(pr.baseRefName) ? pr.baseRefName : defaultBranch;
    let changed = null;
    try {
      if (base !== s.branch && !sources.some((x) => x.branch === base)) git(root, ['fetch', '-q', '--no-tags', remote, `+refs/heads/${base}:${tracking(base)}`], { timeout: NET_TIMEOUT });
      const since = git(root, ['merge-base', tracking(base), tracking(s.branch)]);
      changed = gitRaw(root, ['diff', '--name-only', '-z', since, tracking(s.branch)]).split('\0').filter(Boolean);
    } catch (e) { say(`not closed: #${pr.number} (${s.branch}): its changes could not be read (${gitErr(e)}), though its design is on ${refs}`); continue; }
    const outside = changed.filter((p) => !p.startsWith(`${dir}/`));
    if (outside.length) { say(`not closed: #${pr.number} (${s.branch}): its design is on ${refs}, but it also changes ${outside.length} file(s) outside ${dir}/ (${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ', …' : ''}), left to merge`); continue; }
    try { gh.close(pr.number, `desk-design migrate published this design to ${refs} on origin, where desk reads it: \`desk-design fetch ${pub.map((x) => x.name).join(' ')}\` unpacks it. Nothing on this branch is left to merge.`); }
    catch (e) { say(`not closed: #${pr.number} (${s.branch}): ${String(e?.message ?? e).split('\n')[0]}`); continue; }
    say(`closed: #${pr.number} (${s.branch}): its design is on ${refs}`);
    out.closed.push(pr.number);
    pr.closedNow = true;
  }
  for (const s of sources.filter((x) => x.kind === 'docs' || x.kind === 'shots')) {
    if (openPrs().some((p) => p.headRefName === s.branch && !p.closedNow)) continue;
    const held = safe(s.branch).filter((x) => !x.ok).map((x) => `${dir}/${x.name}/`);
    if (held.length) { out.branches.hold.push(s.branch); say(`branch: ${s.branch} holds an unpublished design (${held.join(', ')}): keep it`); }
    else { out.branches.delete.push(s.branch); say(`branch: ${s.branch} can be deleted: every design on it is on a ref or on ${defaultBranch}`); }
  }

  // Each design's hand-off on its tickets: the folders confirmed on their refs, then the refs origin
  // already held for designs no branch tracks (a repo migrated before), which the fetch above brought in.
  if (backfill) {
    const designs = [
      ...names.map((n) => folders.get(n)).filter((f) => f.tip).map((f) => ({ name: f.name, ref: `${DESIGN_REFS}${f.name}`, tip: f.tip, copies: f.copies.map((c) => ({ branch: c.branch, tree: c.tree })) })),
      ...[...onRemote.keys()].filter((n) => !folders.has(n) && safeId(n)).sort().map((n) => ({ name: n, ref: `${DESIGN_REFS}${n}`, tip: onRemote.get(n), copies: [] })),
    ];
    try { out.backfill = await backfill(designs, say); }
    catch (e) { say(`hand-off: not written (${String(e?.message ?? e).split('\n')[0]})`); out.backfill = { written: [], skipped: [], failed: [], error: String(e?.message ?? e) }; }
  }

  const unopened = out.unopened.map((u) => `${u.pr ? `#${u.pr} ` : ''}${MIGRATE_BRANCH}${u.base} into ${u.base} ${u.pr ? 'not updated' : 'not opened'} (${u.why})`);
  say(`migrated: ${out.published.length} published, ${out.retired.length} retired, ${out.kept.length} left tracked, ${out.prs.length} delete PR(s)${unopened.length ? `, ${unopened.length} not opened or updated: ${unopened.join('; ')}` : ''}${out.backfill ? `, ${handoffs(out.backfill)}` : ''}`);
  say('clone: with the designs off the branches, new clones and CI can skip old file versions: git clone --filter=blob:none <repo> downloads a file\'s content only when it is checked out');
  return { ...out, state: 'done' };
}

// A single-repo run's exit: 0 once migrated with every delete PR opened, else 3.
export const exitOf = (r) => (r.state === 'done' && !r.unopened?.length ? 0 : 3);

// ---- --all: every repo desk is configured for on this machine --------------------------------------

// The environment a child migrating the repo at <root> runs with: every pin to the repo the command
// started in left out (its dir, config, Jira, git directory, state paths and design directory), so the
// child's own checkout decides its config, design directory and Jira site.
export const repoEnv = (root, env = process.env) => childRepoEnv(root, { env, drop: ['DESK_DESIGN_DIR'] });

// The repos desk is configured for here: [{name, root, why?}], root each config's §2 Primary repo root,
// or null where it names none, or where the config cannot be read (`why` says so).
export function configuredRoots(list = configuredRepos(undefined, { tolerant: true })) {
  return list.map((r) => {
    let root = null, why;
    try { if (r.unreadable) throw new Error(r.unreadable); root = configFileRoot(r.config); }
    catch (e) { why = `its config ${r.config} could not be read (${String(e?.message ?? e).split('\n')[0]})`; }
    return { name: r.ghRepo ?? r.slug, root: root ? root.replace(/\/+$/, '') : null, ...(why ? { why } : {}) };
  });
}

// Runs `node <script> --json --expect <repo.name>` in <repo.root> with repoEnv. -> {code, out, err}
export const childRun = (script = fileURLToPath(import.meta.url), env = process.env) => (repo) => {
  const r = spawnSync(process.execPath, [script, '--json', '--expect', repo.name], { cwd: repo.root, env: repoEnv(repo.root, env), encoding: 'utf8', maxBuffer: 256 << 20 });
  return { code: r.status, out: r.stdout ?? '', err: `${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
};

const listOr = (xs) => (xs.length ? xs.join('; ') : 'none');

// The tickets a run's hand-off wrote and could not write (design-backfill.mjs's result), in words.
export function handoffs(b) {
  const written = b.written?.length ?? 0;
  const failed = [...new Set((b.failed ?? []).map((f) => f.key))];
  return `hand-offs: ${written} ticket(s) written${failed.length ? `, not written to ${failed.join(', ')}` : ''}${b.error ? `, stopped (${b.error.split('\n')[0]})` : ''}`;
}

// One repo's summary line, from its migrate result. -> {ok, line}
export function summaryOf(name, r) {
  if (r.state === 'nodir') return { ok: true, line: `${name}: nothing to migrate: ${r.why}` };
  if (r.state !== 'done') return { ok: false, line: `${name}: failed: ${r.lines?.at(-1) ?? `migrate ended ${r.state}`}` };
  const hand = r.backfill ? `; ${handoffs(r.backfill)}` : '';
  if (!r.folders) return { ok: true, line: `${name}: nothing to migrate: no branch on origin tracks a design folder under ${r.dir}/, so nothing was pushed or opened${hand}` };
  const unopened = r.unopened ?? [];
  const tracked = [...r.kept.map((k) => `${k.name} (${k.why})`), ...r.held.map((k) => `${k.name} on ${k.branch} (${k.why})`),
    ...unopened.map((u) => `${u.deleted.join(', ')} on ${u.base} (its delete PR ${u.pr ? `#${u.pr} was not updated` : 'was not opened'}: ${u.why})`)];
  const deleted = r.prs.map((p) => `${p.deleted.join(', ')} in ${p.number ? `#${p.number}` : 'a PR'} into ${p.base}`);
  // A folder pushed but not confirmed (its copy does not render, or origin shows another commit) is
  // left tracked, its reason saying so, and not counted as published.
  const failed = new Set(r.kept.map((k) => k.name));
  const published = r.published.filter((n) => !failed.has(n));
  return { ok: !unopened.length, line: `${name}: published: ${published.join(', ') || 'none'}; left tracked: ${listOr(tracked)}; deleted: ${listOr(deleted)}${hand}` };
}

// Migrates each repo in turn with `run(repo)` (childRun's {code, out, err}), once `browser()` (a
// reason no browser can render, or null) finds one. A repo with no root, or a missing one, is not run,
// and one whose migrate fails leaves the rest to run. `say` prints. -> {state: 'done' | 'failed' |
// 'browser' | 'none', results: [{name, ok, line}]}
export async function migrateAll({ repos, browser, run, install, say = console.log }) {
  if (!repos.length) { say('none: desk is configured for no repo on this machine, so there is nothing to migrate'); return { state: 'none', results: [] }; }
  const missing = await browser();
  if (missing) {
    say(`not migrated: no browser to render the published designs with (${missing}). Install it with ${install}, then run desk-design migrate --all again. No repo was touched: nothing was published, deleted or opened`);
    return { state: 'browser', results: [] };
  }
  const results = [];
  for (const repo of repos) {
    const { name } = repo;
    if (repo.why) { results.push({ name, ok: false, line: `${name}: not migrated: ${repo.why}` }); continue; }
    if (!repo.root) { results.push({ name, ok: false, line: `${name}: not migrated: its config names no repo root (§2 Primary repo root): run /desk-setup in its checkout` }); continue; }
    if (!existsSync(repo.root)) { results.push({ name, ok: false, line: `${name}: not migrated: its repo root ${repo.root} is missing (§2 Primary repo root)` }); continue; }
    say(`== ${name} (${repo.root})`);
    let r = null, err = null;
    try {
      const c = await run(repo);
      try { r = JSON.parse(c.out); } catch { r = null; }
      if (!r || typeof r !== 'object') err = String(c.err ?? '').split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? `its migrate exited ${c.code} with no result`;
    } catch (e) { err = String(e?.message ?? e).split('\n')[0]; }
    for (const l of r?.lines ?? []) say(`  ${l}`);
    if (!r) { say(`  failed: ${err}`); results.push({ name, ok: false, line: `${name}: failed: ${err}` }); continue; }
    results.push({ name, ...summaryOf(name, r) });
  }
  say('summary:');
  for (const x of results) say(`  ${x.line}`);
  return { state: results.every((x) => x.ok) ? 'done' : 'failed', results };
}

// Why no browser can render here, or null once Chromium launched and closed.
async function browserMissing() {
  const { findPlaywright, importPlaywright } = await import('./find-playwright.mjs');
  const found = findPlaywright();
  if (!found.entry) return `playwright not found (tried: ${found.tried.join(', ')})`;
  try {
    const b = await (await importPlaywright(found)).chromium.launch();
    await b.close();
    return null;
  } catch (e) { return String(e?.message ?? e).split('\n').find((l) => l.trim())?.trim() ?? 'Chromium would not start'; }
}

// ---- the live reads the CLI gives migrate ------------------------------------------------------------

const ghJson = (args) => {
  const r = spawnSync('gh', args, { encoding: 'utf8' });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
};

// A ticket's Jira fields, or null. desk-jira runs in this process's checkout, so it reads that repo's
// Jira site: --all runs each repo's migrate in its own root for this.
export const jiraFields = (key) => {
  const r = spawnSync('desk-jira', ['get', key, '--json'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout)?.fields ?? null; } catch { return null; }
};

// The repo's merged PRs are listed once, by state rather than a GitHub search (whose limit is far
// tighter), and every key gets the whole list: ticketState's own key match picks the key's PRs, so no
// second matcher drops one it would count. Migrate runs by hand, so it reads the whole history up to
// `limit`: a key the list does not name reads as no PR, and Jira alone would then finish the ticket
// with no promotion or revert check. A list that reached `limit` may be cut short, and gh orders it by
// creation, so it can hold a key's old merge and miss a later one: every key is then null (unknown) and
// its folder is kept. `read(limit)` throws when GitHub cannot list them.
export const MERGED_LIMIT = 20000;
export function mergedReader(read, limit = MERGED_LIMIT) {
  let list;
  return () => {
    if (list === undefined) { try { list = read(limit); } catch { list = null; } }
    return Array.isArray(list) && list.length < limit ? list : null;
  };
}

// A ticket's state: finished when its PR merged into the default branch, or (an epic child merged into
// its batch's base) when the epic's promotion took it there, or Done in Jira with no PR to merge. A PR
// merged while Jira shows the ticket not done is a requeue, and one reverted on the default branch
// since, its own PR or its promotion's, is not finished either. `promoted(key)` -> {at, pr} | null.
export function ticketState({ root, repo, defaultBranch, remote = 'origin', jira, prs, promoted }) {
  const cache = new Map();
  return (key) => {
    if (cache.has(key)) return cache.get(key);
    const r = (() => {
      const fields = jira(key);
      if (!fields?.status) return { state: 'unknown', why: `Jira could not return ${key}` };
      const done = fields.status.statusCategory?.key === 'done';
      const merged = prs(key);
      if (merged === null) return { state: 'unknown', why: `GitHub could not list ${key}'s PRs` };
      const keyRe = new RegExp(`(^|[^A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(?![0-9])`);
      const own = merged.filter((p) => keyRe.test(`${p.title ?? ''} ${p.headRefName ?? ''}`));
      const toDefault = own.filter((p) => p.baseRefName === defaultBranch).map((p) => p.mergedAt).filter(Boolean).sort();
      let at = toDefault.at(-1) ?? null;
      const nums = own.map((p) => `#${p.number}`);
      if (!at && own.length) {
        const promo = promoted(key);
        if (!promo?.at) return { state: 'open', why: `${key} merged into ${own[0].baseRefName}, which has not been promoted to ${defaultBranch}` };
        // A revert of the promotion names its PR, not the key: one the batch does not name cannot be checked.
        if (promo.pr == null) return { state: 'unknown', why: `${key} reached ${defaultBranch} in a promotion its batch does not name, so a revert of it cannot be checked` };
        at = promo.at;
        nums.push(`#${promo.pr}`);
      }
      if (at) {
        if (!done) return { state: 'open', why: `${key} was requeued: its PR merged, but Jira shows it ${fields.status.name}` };
        // A revert is read as the design ref sweep reads it (post-merge revertedPr): by the PR it names.
        const log = tryGit(root, ['log', `refs/remotes/${remote}/${defaultBranch}`, `--since=${at}`, '--grep=^Revert "', '--format=%s']);
        if (log === null) return { state: 'unknown', why: `${defaultBranch} could not be read for a revert of ${key}` };
        const ours = new Set(nums.map((n) => Number(n.slice(1))));
        if (log.split('\n').some((s) => ours.has(revertedPr(s)))) return { state: 'open', why: `${key} was reverted on ${defaultBranch}` };
        return { state: 'finished', at };
      }
      if (done) {
        const f = jiraFinish(key, { fields });
        return f.at ? { state: 'finished', at: f.at } : { state: 'unknown', why: f.why };
      }
      return { state: 'open', why: `${key} is ${fields.status.name}` };
    })();
    cache.set(key, r);
    return r;
  };
}



// The backfill migrate runs, writing through desk-jira in this checkout, so to this repo's own Jira site
// (--all runs each repo's migrate in its own root), under this repo's config §3 jira-edit and
// jira-others. Null where the repo's tracker is not Jira: there is no ticket to hand a design to.
function handoffWriter({ E, root, repo, slug, ticket, chromium }) {
  if (String(E.configValue('tracker') ?? '').trim().split(/\s+/)[0].toLowerCase() !== 'jira') return null;
  const perm = (key) => { try { return E.permission(key); } catch { return null; } };
  const desk = (args) => spawnSync('desk-jira', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  const jira = {
    read: jiraFields,
    edit: (key, text) => withTemp('desk-design-handoff-', (tmp) => {
      const file = join(tmp, `${key}.wiki`);
      writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
      const r = desk(['edit', key, `description=@${file}`]);
      if (r.status !== 0) throw new Error(`desk-jira edit failed (${lastLine(r)})`);
    }),
    facts: (text) => withTemp('desk-design-handoff-', (tmp) => {
      const file = join(tmp, 'description.wiki');
      writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
      const r = desk(['facts', file]);
      if (r.status !== 0) throw new Error(`desk-jira facts failed (${lastLine(r)})`);
      return factLineNumbers(r.stdout);
    }),
    comment: (key, text) => { const r = desk(['comment', key, text]); if (r.status !== 0) throw new Error(`desk-jira comment failed (${lastLine(r)})`); },
    attach: (key, files) => { const r = desk(['attach', key, ...files]); if (r.status !== 0) throw new Error(`desk-jira attach failed (${lastLine(r)})`); },
  };
  const fileAsk = (a) => {
    const c = checkItem({ blocked: a.blocked, why_you: a.why, recommendation: a.recommendation, if_silent: a.ifSilent });
    if (!c.ok) throw new Error(c.line);
    const { id, added } = addAsk(E.batchPaths(slug).state, a.text, Date.now(), { contract: c.contract });
    return `needs-you: ask:${id} ${added ? 'recorded' : 'already recorded'}: ${a.text}`;
  };
  return (designs, say) => backfill({
    root, repo, designs, ticket, jira, say, fileAsk,
    perms: { edit: perm('jira-edit'), others: perm('jira-others') }, me: E.personOf(), projects: jiraProjects(E.configValues('jira-project')),
    // The repo's state, whose snapshots restore what a folder committed before design refs left out.
    renderDir: (at) => render(at, { chromium, state: E.batchPaths(slug).state }),
  });
}

// The first commit on the desk checkout's main branch that reads design refs, or null when none does.
function firstRefsRelease(from) {
  if (!from) return null;
  for (const main of ['origin/main', 'main']) {
    const out = tryGit(from, ['log', '--first-parent', '--reverse', '--format=%h', main,`-S${DESIGN_REFS}`, '--', 'desk/bin/desk-design.mjs']);
    if (out) return out.split('\n')[0];
  }
  return null;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

// Writes to stdout, resolving once written: a pipe's write is asynchronous, and process.exit before it
// drains cuts the output short (the --json result --all parses, at 64 KB).
export const writeOut = (text) => new Promise((res) => process.stdout.write(text, res));

if (isMain) {
  const args = process.argv.slice(2);
  // --expect <owner/name>: the repo --all means to migrate here, refused when the checkout is another.
  const at = args.indexOf('--expect');
  const expect = at >= 0 ? args.splice(at, 2)[1] : null;
  const unknown = args.filter((a) => !['--all', '--json'].includes(a));
  if (unknown.length || (at >= 0 && !expect)) { console.error(`desk-design: usage: desk-design migrate [--all] (unknown: ${unknown.join(' ') || '--expect'})`); process.exit(2); }
  const json = args.includes('--json');
  try {
    const E = await import('./desk-env.mjs');
    let installed = null;
    try { installed = JSON.parse(readFileSync(join(E.deskHome(), 'installed.json'), 'utf8')); } catch { /* no install recorded */ }
    if (args.includes('--all')) {
      const install = installed?.from ? `\`cd ${installed.from} && ./install.sh\`` : 'desk-skills\' `./install.sh`';
      let written = Promise.resolve();
      const say = (l) => { written = writeOut(`${l}\n`); };
      const r = await migrateAll({ repos: configuredRoots(), browser: browserMissing, run: childRun(), install, say });
      await written;
      process.exit(r.state === 'browser' ? 6 : r.state === 'failed' ? 3 : 0);
    }
    const { listBatches, allBatches } = await import('./batches.mjs');
    const { readQueue, promotedAt, promotionPr } = await import('./batch-state.mjs');
    const { everyTicket } = await import('./queue-store.mjs');
    let root;
    try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { console.error('desk-design: not inside a git checkout: run migrate from a checkout of the repo'); process.exit(2); }
    const repo = E.ghRepo();
    const slug = E.repoSlug();
    if (expect && String(repo ?? '').toLowerCase() !== expect.toLowerCase() && slug !== expect) {
      console.error(`desk-design: ${root} is a checkout of ${repo ?? slug}, not ${expect}: its config's §2 Primary repo root names another repo's checkout, so nothing was migrated`);
      process.exit(2);
    }
    let dir;
    try { dir = designDir(); } catch (e) {
      // A repo that saves no design canvases has none to migrate.
      if (json && /is none/.test(e.message)) { await writeOut(`${JSON.stringify({ state: 'nodir', why: e.message })}\n`); process.exit(0); }
      throw e;
    }
    let settings = null;
    try { settings = E.ghRepoSettings(repo); } catch { /* unreadable: migrate changes nothing */ }
    const visibility = settings?.visibility ? String(settings.visibility).toLowerCase() : settings?.private === true ? 'private' : settings?.private === false ? 'public' : null;
    const head = tryGit(root, ['ls-remote', '--symref', 'origin', 'HEAD'], { timeout: NET_TIMEOUT })?.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1];
    const defaultBranch = head ?? E.defaultBranch();
    const queues = (list) => list.flatMap((b) => { try { return [readQueue(b.queue)]; } catch { return []; } });
    const bases = queues(listBatches(slug)).map((q) => q?.base).filter((b) => typeof b === 'string' && b && b !== defaultBranch);
    let all = null;
    const promoted = (key) => {
      all ??= queues(allBatches(slug));
      for (const q of all) {
        const t = everyTicket(q)[key];
        const at = t ? promotedAt(q, t) : null;
        if (at) return { at, pr: promotionPr(q, t)?.pr ?? q.promotion?.pr ?? null };
      }
      return null;
    };
    const jira = jiraFields;
    const { ghMergedList } = await import('./desk-q-eta.mjs');
    const prs = mergedReader((limit) => ghMergedList(repo, { limit, fields: 'number,mergedAt,baseRefName,headRefName,title' }));
    const gh = {
      openPrs: () => ghJson(['pr', 'list', '--repo', repo, '--state', 'open', '--json', 'number,headRefName,baseRefName', '--limit', '500']),
      create: ({ base, head: h, title, body }) => {
        const r = spawnSync('gh', ['pr', 'create', '--repo', repo, '--draft', '--base', base, '--head', h, '--title', title, '--body-file', '-'], { encoding: 'utf8', input: body });
        if (r.status !== 0) throw new Error(`gh pr create failed: ${String(r.stderr).trim()}`);
        return Number(r.stdout.trim().match(/\/pull\/(\d+)/)?.[1]) || null;
      },
      edit: (n, { title, body }) => {
        const r = spawnSync('gh', ['pr', 'edit', String(n), '--repo', repo, '--title', title, '--body-file', '-'], { encoding: 'utf8', input: body });
        if (r.status !== 0) throw new Error(`gh pr edit ${n} failed: ${String(r.stderr).trim()}`);
      },
      close: (n, comment) => {
        const r = spawnSync('gh', ['pr', 'close', String(n), '--repo', repo, '--comment', comment], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`gh pr close ${n} failed: ${String(r.stderr).trim()}`);
      },
    };
    const { findPlaywright, importPlaywright } = await import('./find-playwright.mjs');
    const chromium = { launch: async (...a) => {
      const found = findPlaywright();
      if (!found.entry) { const e = new Error(`playwright not found (tried: ${found.tried.join(', ')}): re-run desk-skills' ./install.sh`); e.code = 6; throw e; }
      return (await importPlaywright(found)).chromium.launch(...a);
    } };
    const ticket = ticketState({ root, repo, defaultBranch, jira, prs, promoted });
    const r = await migrate({
      root, dir, defaultBranch, bases, visibility, ticket, state: E.batchPaths(slug).state, artifact: snapshotReader(E.batchPaths(slug).state),
      check: (at) => checkCopy(at, { chromium }), gh, release: firstRefsRelease(installed?.from),
      backfill: handoffWriter({ E, root, repo, slug, ticket, chromium }),
      linking: String(E.configValue('tracker') ?? '').trim().split(/\s+/)[0].toLowerCase() === 'jira'
        ? linkingSearch({ cwd: root, env: process.env }, jiraProjects(E.configValues('jira-project'))) : null,
    });
    await writeOut(json ? `${JSON.stringify(r)}\n` : r.lines.map((l) => `${l}\n`).join(''));
    process.exit(exitOf(r));
  } catch (e) {
    console.error(`desk-design: ${e.message}`);
    process.exit(typeof e.code === 'number' ? e.code : 2);
  }
}
