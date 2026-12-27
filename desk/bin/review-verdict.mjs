// desk-review's scripts as modules desk/bin reads, so desk and the review apply one rule: from this
// checkout's skills beside desk/bin, else the installed skills. `verdictModule` is its verdict.mjs, which
// desk reads a review's results and a ticket's Decisions by. Each is {} with neither, or where it cannot be
// loaded: a caller says what it does then.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { skillsDir } from './desk-env.mjs';

export async function reviewModule(file) {
  const path = [join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills'), skillsDir()]
    .map((d) => join(d, 'desk-review', 'bin', file)).find((f) => existsSync(f));
  try { return path ? await import(pathToFileURL(path).href) : {}; } catch { return {}; }
}
export const verdictModule = await reviewModule('verdict.mjs');
