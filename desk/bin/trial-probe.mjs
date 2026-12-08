// One harmless denied-operation probe, run first as it is and then inside a containment adapter
// (model-router-paid.mjs). Exit 0 when the operation went through, 3 when a permission error refused it,
// 4 when it failed any other way, which proves nothing about containment.
//   node trial-probe.mjs read <file>               reads the file
//   node trial-probe.mjs connect <host> <port>     opens a TCP connection to <host>:<port>
//   node trial-probe.mjs write <dir>               creates a file in the folder, and removes it again
//   node trial-probe.mjs overwrite <file>          opens an existing file for writing, writing nothing
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

const WENT_THROUGH = 0;
const REFUSED = 3;
const INCONCLUSIVE = 4;
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS']);
const exit = (e) => process.exit(DENIED.has(e?.code) ? REFUSED : INCONCLUSIVE);

const [kind, target, port] = process.argv.slice(2);
try {
  if (kind === 'read') {
    readFileSync(target);
    process.exit(WENT_THROUGH);
  } else if (kind === 'write') {
    const f = join(target, `.trial-probe-${process.pid}-${randomBytes(4).toString('hex')}`);
    writeFileSync(f, 'a containment probe; safe to delete\n');
    unlinkSync(f);
    process.exit(WENT_THROUGH);
  } else if (kind === 'overwrite') {
    closeSync(openSync(target, 'r+'));
    process.exit(WENT_THROUGH);
  } else if (kind === 'connect') {
    const s = net.connect(Number(port), target);
    s.setTimeout(5000, () => process.exit(INCONCLUSIVE));
    s.on('connect', () => { s.destroy(); process.exit(WENT_THROUGH); });
    s.on('error', exit);
  } else {
    console.error('usage: trial-probe.mjs read <file> | connect <host> <port> | write <dir> | overwrite <file>');
    process.exit(2);
  }
} catch (e) {
  exit(e);
}
