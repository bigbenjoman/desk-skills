// One harmless denied-operation probe, run first as it is and then inside a containment adapter
// (model-router-paid.mjs). Exit 0 when the operation went through, 3 when a permission error refused it,
// 4 when it failed any other way, which proves nothing about containment.
//   node trial-probe.mjs read <file>      reads the file
//   node trial-probe.mjs connect <port>   opens a TCP connection to 127.0.0.1:<port>
//   node trial-probe.mjs write <dir>      creates a file in the folder, and removes it again
import { randomBytes } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

const WENT_THROUGH = 0;
const REFUSED = 3;
const INCONCLUSIVE = 4;
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS']);
const exit = (e) => process.exit(DENIED.has(e?.code) ? REFUSED : INCONCLUSIVE);

const [kind, target] = process.argv.slice(2);
try {
  if (kind === 'read') {
    readFileSync(target);
    process.exit(WENT_THROUGH);
  } else if (kind === 'write') {
    const f = join(target, `.trial-probe-${process.pid}-${randomBytes(4).toString('hex')}`);
    writeFileSync(f, 'a containment probe; safe to delete\n');
    unlinkSync(f);
    process.exit(WENT_THROUGH);
  } else if (kind === 'connect') {
    const s = net.connect(Number(target), '127.0.0.1');
    s.setTimeout(5000, () => process.exit(INCONCLUSIVE));
    s.on('connect', () => { s.destroy(); process.exit(WENT_THROUGH); });
    s.on('error', exit);
  } else {
    console.error('usage: trial-probe.mjs read <file> | connect <port> | write <dir>');
    process.exit(2);
  }
} catch (e) {
  exit(e);
}
