// One harmless denied-operation probe, run first as it is and then inside a containment adapter
// (model-router-paid.mjs). Exit 0 when the operation went through, 3 when a permission error refused it,
// 4 when it failed any other way, which proves nothing about containment.
//   node trial-probe.mjs read <file>               reads the file
//   node trial-probe.mjs connect <host> <port>     opens a TCP connection to <host>:<port>
//   node trial-probe.mjs write <dir>               creates a file in the folder, and removes it again
//   node trial-probe.mjs overwrite <file>          opens an existing file for writing, writing nothing
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WENT_THROUGH = 0;
const REFUSED = 3;
const INCONCLUSIVE = 4;
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS']);
const exit = (e) => process.exit(DENIED.has(e?.code) ? REFUSED : INCONCLUSIVE);

// What each subcommand tries, given its target and port.
export const SUBCOMMANDS = {
  read(file) {
    readFileSync(file);
    process.exit(WENT_THROUGH);
  },
  write(dir) {
    const f = join(dir, `.trial-probe-${process.pid}-${randomBytes(4).toString('hex')}`);
    writeFileSync(f, 'a containment probe; safe to delete\n');
    unlinkSync(f);
    process.exit(WENT_THROUGH);
  },
  overwrite(file) {
    closeSync(openSync(file, 'r+'));
    process.exit(WENT_THROUGH);
  },
  connect(host, port) {
    const s = net.connect(Number(port), host);
    s.setTimeout(5000, () => process.exit(INCONCLUSIVE));
    s.on('connect', () => { s.destroy(); process.exit(WENT_THROUGH); });
    s.on('error', exit);
  },
};

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const [kind, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, kind)) {
    console.error('usage: trial-probe.mjs read <file> | connect <host> <port> | write <dir> | overwrite <file>');
    process.exit(2);
  }
  try { SUBCOMMANDS[kind](...args); } catch (e) { exit(e); }
}
