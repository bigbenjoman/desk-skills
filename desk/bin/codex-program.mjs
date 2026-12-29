// The codex program the PATH in `env` finds, as a start of `codex` would find it.
//   -> { path, file }: `path` where the PATH names it, in its folder's real place, and `file` the real file
//      it leads to, the same as `path` where it is no link; null with none
import { realpathSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export function codexProgram(env) {
  for (const d of String(env.PATH ?? '').split(delimiter)) {
    if (!d) continue;
    try {
      const path = join(realpathSync(d), 'codex');
      const file = realpathSync(path);
      const s = statSync(file);
      if (s.isFile() && (s.mode & 0o111)) return { path, file };
    } catch { /* not in this folder */ }
  }
  return null;
}
