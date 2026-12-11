// Loaded with node --import by a suite that wants every file read under one folder slow: each read of a
// path under SLOW_FS_ROOT takes SLOW_FS_MS longer. A synchronous read blocks for that long, as a slow disk
// would; one that does not block answers that much later. Reads anywhere else, node's own module loading
// included, run as they do. A path is read as a string, a URL or a Buffer; a file descriptor is not slowed.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.SLOW_FS_ROOT ? resolve(process.env.SLOW_FS_ROOT) : null;
const ms = Number(process.env.SLOW_FS_MS ?? 0);
if (root && ms > 0) {
  const pathOf = (p) => (typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : null);
  const slow = (p) => { const s = pathOf(p); return s != null && resolve(s).startsWith(root); };
  const block = () => { const until = performance.now() + ms; while (performance.now() < until) { /* a slow disk */ } };
  const later = () => new Promise((res) => { setTimeout(res, ms); });
  const SYNC = ['readFileSync', 'statSync', 'lstatSync', 'existsSync', 'readdirSync', 'openSync', 'accessSync'];
  for (const name of SYNC) {
    const real = fs[name];
    fs[name] = function (p, ...rest) { if (slow(p)) block(); return real.call(this, p, ...rest); };
  }
  for (const name of ['readFile', 'stat', 'lstat', 'readdir', 'open', 'access']) {
    const real = fs.promises[name];
    fs.promises[name] = async function (p, ...rest) { if (slow(p)) await later(); return real.call(this, p, ...rest); };
    const cb = fs[name];
    fs[name] = function (p, ...rest) {
      if (!slow(p)) return cb.call(this, p, ...rest);
      setTimeout(() => cb.call(this, p, ...rest), ms);
      return undefined;
    };
  }
  syncBuiltinESMExports();
}
