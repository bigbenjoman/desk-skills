// The supervisor's check of a Codex worker's patch (codex-worker.mjs leaves its changes uncommitted in
// the ticket's worktree), and the texts it publishes the patch with. pass.mjs publishCodexPatch runs the
// check, then commits, runs the repo's pre-push checks, pushes and opens the draft PR (or pushes to the
// PR a review fix-up is for) and makes the tracker steps, as a Claude worker's Stage 7 and 8 would.
//
// The check refuses a path a Claude worker's settings deny it (worker-settings.mjs): the worktree's git
// metadata and its `.claude/` folder (the harness write-protects it), a product env file (its dotenv
// names, env-secrets.mjs, and §4 Env files), and anything outside the worktree, which a patch can only
// reach by a link: desk state, credentials and another ticket's worktree are all outside it.
import { execFileSync } from 'node:child_process';
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { envFileRels } from './desk-lines.mjs';
import { isEnvFileName } from './env-secrets.mjs';

const gitOut = (wt, ...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Every path the patch changes, added, deleted or untracked, relative to the worktree (a rename as its
// two sides). Ignored files are not part of it: a commit never takes them.
export function patchPaths(wt, read = () => gitOut(wt, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames')) {
  return read().split('\0').filter(Boolean).map((e) => e.slice(3)).filter(Boolean);
}

const inside = (root, p) => p === root || p.startsWith(`${root}${sep}`);
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// Why path `rel` of the patch in `wt` is one a Claude worker could not have written, or null.
export function deniedWhy(wt, rel, { envFiles = [] } = {}) {
  const parts = rel.split('/');
  if (parts[0] === '.git') return "the worktree's git metadata";
  if (parts[0] === '.claude') return "the worktree's .claude/ folder, which a worker may not write";
  if (isEnvFileName(basename(rel)) || envFileRels(envFiles).includes(rel)) return 'an env file, which a worker may not read or write';
  const root = real(wt) ?? resolve(wt);
  const abs = join(wt, rel);
  const parent = real(dirname(abs));
  if (parent && !inside(root, parent)) return `under a link that leads outside the worktree, to ${parent}`;
  let st = null;
  try { st = lstatSync(abs); } catch { return null; }
  if (!st.isSymbolicLink()) return null;
  const to = resolve(dirname(abs), readlinkSync(abs));
  const lands = real(to) ?? to;
  return inside(root, lands) ? null : `a link to ${to}, outside the worktree`;
}

// The check: -> { kind: 'empty' } | { kind: 'denied', denied: [{ path, why }] } | { kind: 'ok', paths }
export function checkPatch(wt, { envFiles = [], paths = patchPaths(wt) } = {}) {
  if (!paths.length) return { kind: 'empty' };
  const denied = paths.map((path) => ({ path, why: deniedWhy(wt, path, { envFiles }) })).filter((d) => d.why);
  return denied.length ? { kind: 'denied', denied } : { kind: 'ok', paths };
}

// The subscription that coded it, by number and plan: "Codex subscription #4 (plan: pro)".
export function codedBy(rec) {
  const n = rec?.n != null ? `#${rec.n}` : rec?.subscription ?? 'unnumbered';
  return `Codex subscription ${n} (plan: ${rec?.plan || 'not recorded'})`;
}

// A ticket's PR title from its tracker text (desk-jira get's `type :` and `summary :` lines) or its
// ticket file's first heading: `fix: <KEY> <summary>` for a bug, else `feat: <KEY> <summary>`.
export function titleFrom(key, text) {
  const s = String(text ?? '');
  const field = (name) => new RegExp(`^${name}\\s*:\\s*(.+)$`, 'mi').exec(s)?.[1]?.trim() ?? null;
  const summary = field('summary') ?? /^#\s+(.+)$/m.exec(s)?.[1]?.replace(new RegExp(`^${key}\\b[\\s:—-]*`), '').trim() ?? '';
  const type = /bug/i.test(field('type') ?? '') ? 'fix' : 'feat';
  return `${type}: ${key} ${summary || 'Codex build'}`.trim().slice(0, 200);
}

// The commit message: the PR's title, and the subscription that coded it.
export const commitMessage = (title, rec) => `${title}\n\nCoded by ${codedBy(rec)} with codex exec; checked, committed and pushed by the desk supervisor.\n`;
export const fixCommitMessage = (key, pr, rec) => `fix: ${key} review fix-up on PR #${pr}\n\nCoded by ${codedBy(rec)} with codex exec; checked, committed and pushed by the desk supervisor.\n`;

// The draft PR's body (§5 PR body: intro, Changes, Testing), from codex's final message.
export function prBody({ key, rec, final, paths }) {
  const said = String(final ?? '').trim() || '(codex left no final message)';
  return [`${key}, coded by ${codedBy(rec)} with codex exec in its sandbox. The desk supervisor checked the patch (no path a worker may not write), committed it, ran the repo's pre-push checks and opened this draft.`,
    '', '### Changes', '', ...paths.map((p) => `- \`${p}\``), '',
    '### Testing', '', "Codex's final message, as it wrote it (what it changed, the tests it ran and their results):", '',
    ...said.split('\n').map((l) => `> ${l}`), ''].join('\n');
}

// The failing command in scripts/desk/pre-push.sh's output (`pre-push: FAIL  <cmd> (…)`), or null.
export function prePushFailure(out) {
  const m = /^pre-push: FAIL {2}(.+?)(?: \(in (\S+)\))? \(\d+s, exit \d+\)$/m.exec(String(out ?? ''));
  return m ? (m[2] ? `${m[1]} (in ${m[2]})` : m[1]) : null;
}

const NOT_REACHED = 'Not reached: the commit, push, PR, review and Jira steps';
const firstLines = (text, max = 600) => { const s = String(text ?? '').trim().replace(/\s+/g, ' '); return s.length > max ? `${s.slice(0, max)}…` : s; };

// The park questions the check and the publish end in.
export const emptyQuestion = (key, final) => `${key}: its Codex worker finished with no changes, so nothing was committed or pushed. Codex's final message: ${firstLines(final) || '(none)'}. ${NOT_REACHED}`;
export const deniedQuestion = (key, denied) => `${key}: its Codex patch touches ${denied.length === 1 ? 'a path' : 'paths'} a worker may not write, so nothing was committed or pushed: ${denied.map((d) => `${d.path} (${d.why})`).join('; ')}. ${NOT_REACHED}`;
export const prePushQuestion = (key, cmd, sha) => `${key}: its Codex patch is committed at ${String(sha).slice(0, 12)}, but the repo's pre-push check \`${cmd}\` failed, so nothing was pushed. Not reached: the push, PR, review and Jira steps`;
