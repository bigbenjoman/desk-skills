// The pass's source, as { path under desk/bin: text }. Reads files only, and is a module of its own so a
// suite that starts no process (layer L1) can import it: static_checks.mjs starts git (base_checks.mjs).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const passSource = (root) => {
  const bin = join(root, 'desk/bin');
  const files = ['pass.mjs', ...readdirSync(join(bin, 'pass')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `pass/${f}`)];
  return Object.fromEntries(files.map((f) => [f, readFileSync(join(bin, f), 'utf8')]));
};
