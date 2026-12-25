// The repo state's design-refs.jsonl: what design-refs.mjs did with each design ref, and the tracked copies
// a worker's worktree setup found shadowing one. design-refs.mjs's top lists the kinds of line. It imports
// nothing of desk's: desk-design.mjs's command line writes to it, and design-refs.mjs imports desk-design.mjs,
// so a command importing design-refs.mjs would wait on itself.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FILE = 'design-refs.jsonl';

export const append = (state, recs) => { if (!recs.length) return; mkdirSync(state, { recursive: true }); appendFileSync(join(state, FILE), recs.map((x) => `${JSON.stringify(x)}\n`).join('')); };

export function readLog(state) {
  try { return readFileSync(join(state, FILE), 'utf8').split('\n').flatMap((l) => { try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } }); }
  catch { return []; }
}

// The copies a worker's worktree setup found the base tracking where a design ref differs from them
// (desk-design.mjs prepare's `shadowed`: [{path, ref, sha, tree}]), each logged in <state>/FILE once per
// mismatch: one repo, folder, ref and tracked copy (its tree) is one line, however many workers meet it.
// -> the records written now.
export function recordShadows(state, { repo, base, shadows, now = Date.now() }) {
  const id = (x) => [x.repo, x.path, x.ref, x.tree].join('\t');
  const seen = new Set(readLog(state).filter((r) => r.kind === 'shadow').map(id));
  const at = new Date(now).toISOString();
  const recs = [];
  for (const s of shadows) {
    const r = { kind: 'shadow', repo, path: s.path, ref: s.ref, sha: s.sha, tree: s.tree, base, at };
    if (seen.has(id(r))) continue;
    seen.add(id(r));
    recs.push(r);
  }
  append(state, recs);
  return recs;
}
