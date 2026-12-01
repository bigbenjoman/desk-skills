// readRegister as desk/bin/not-now.mjs had it on main at 7be04dc3e, before DS-1110, verbatim but for
// taking the register's path rather than its state folder. Older releases keep running this while a
// new one rolls out, so a register the new code migrates must still read as ok here.
import { readFileSync, existsSync } from 'node:fs';

export function readRegisterBeforeDs1110(path) {
  if (!existsSync(path)) return { ok: true, entries: new Map() };
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { return { ok: false, why: `${path} could not be read (${e.code ?? e.message})` }; }
  const entries = new Map();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let e;
    try { e = JSON.parse(lines[i]); } catch { return { ok: false, why: `${path} line ${i + 1} is not JSON` }; }
    if (!e?.key) return { ok: false, why: `${path} line ${i + 1} has no key` };
    if (e.cleared) entries.delete(e.key);
    else entries.set(e.key, e);
  }
  return { ok: true, entries };
}
