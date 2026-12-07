#!/usr/bin/env node
// The one live read of a PR before a write to it: run with DESK_GH_CONFIRM=1, so desk's gh wrapper
// sends it whatever the machine's budget holds and the GitHub call log marks its line `confirm: true`
// (gh-calls.mjs). A verdict the gate reached on the GitHub mirror's copy (mirror/reads.mjs) is never
// merged on that copy alone: this read gives the head the merge is pinned to.
//
//   node gh-confirm.mjs merge <PR> <sha> [--ticket <key>] [--repo <owner/name>]
//     before the merge driver merges PR at <sha> (the head its gate read): one live read, then
//       exit 0  `ok\t<head>`       open at <sha>: merge pinned to it
//       exit 1  `merged\t<line>`   GitHub already shows it merged: recorded in the merge log as
//                                  merge-log.mjs outside records it, and not merged again
//       exit 3  `moved\t<head>`    open at another head: not merged on a verdict for <sha>
//       exit 4  `unread\t<why>`    the read failed
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { recordOutside } from './merge-log.mjs';

export const CONFIRM_ENV = Object.freeze({ DESK_GH_CONFIRM: '1' });

// gh with `args` as a confirming read. -> { status, stdout, stderr }
export const confirmRead = (args, { run = spawnSync, env = process.env } = {}) =>
  run('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, env: { ...env, ...CONFIRM_ENV } });

// The PR as GitHub has it now, read once as a confirming read: { state, merged, head, login }, `login`
// the merger GitHub names (null for none); null when it could not be read.
export function confirmPr(repo, pr, opts = {}) {
  const r = confirmRead(['pr', 'view', String(pr), '--repo', repo, '--json', 'state,headRefOid,mergedBy'], opts);
  if (r?.status !== 0) return null;
  try {
    const v = JSON.parse(r.stdout);
    return { state: v.state ?? null, merged: v.state === 'MERGED', head: v.headRefOid ? String(v.headRefOid) : null, login: v.mergedBy?.login ? String(v.mergedBy.login) : null };
  } catch { return null; }
}

const sameHead = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

// What the merge driver does with PR at `sha`, from one confirming read. -> { code, line }
export function beforeMerge({ repo, pr, sha, ticket = null, read = confirmPr, path }) {
  const g = read(repo, pr);
  if (!g) return { code: 4, line: `unread\tGitHub could not be read for PR #${pr}` };
  if (g.merged) {
    const o = recordOutside({ repo, pr, sha, ticket, read: () => g, ...(path ? { path } : {}) });
    return { code: 1, line: `merged\t${o.line}` };
  }
  if (!sameHead(g.head, sha)) return { code: 3, line: `moved\t${g.head ?? 'none'}` };
  return { code: 0, line: `ok\t${g.head}` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const a = process.argv.slice(2);
  const flag = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1] ?? null; };
  const [cmd, pr, sha] = a;
  if (cmd !== 'merge' || !/^[1-9]\d*$/.test(pr ?? '') || !/^[0-9a-f]{7,40}$/.test(sha ?? '')) {
    console.error('usage: gh-confirm.mjs merge <PR> <sha> [--ticket <key>] [--repo <owner/name>]');
    process.exit(2);
  }
  let repo = flag('--repo');
  try { repo ??= E.ghRepo(); } catch (e) { console.error(`gh-confirm: no --repo, and §0 GitHub repo could not be read (${e.message})`); process.exit(2); }
  const r = beforeMerge({ repo, pr, sha, ticket: flag('--ticket') });
  console.log(r.line);
  process.exitCode = r.code;
}
