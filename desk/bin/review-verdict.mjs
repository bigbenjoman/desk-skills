// desk-review's verdict.mjs, as a module desk/bin reads a review's results and a ticket's Decisions by, so
// desk and the review apply one rule: from this checkout's skills beside desk/bin, else the installed
// skills. `verdictModule` is {} with neither, or where it cannot be loaded: a caller says what it does then.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { skillsDir } from './desk-env.mjs';

const path = [join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills'), skillsDir()]
  .map((d) => join(d, 'desk-review', 'bin', 'verdict.mjs')).find((f) => existsSync(f));
let found = {};
try { if (path) found = await import(pathToFileURL(path).href); } catch { /* {} */ }
export const verdictModule = found;
