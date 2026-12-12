// Private keys for the key scanner's suites, generated as a suite runs: a PEM body that parses as a
// private key is never committed (test_key_scan.mjs checks every tracked file).
import { generateKeyPairSync } from 'node:crypto';

export const rsaKey = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
export const ecKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
export const edKey = () => generateKeyPairSync('ed25519').privateKey;
export const pemOf = (key, type, extra = {}) => key.export({ type, format: 'pem', ...extra }).trim();

// An Ed25519 key as ssh-keygen writes it, with no passphrase: wrapped at 70 characters, not 64. A long
// `comment` makes a key of many lines, as an RSA key of 8192 bits is, without the wait to generate one.
export function opensshPem(key = edKey(), comment = 'test') {
  const { x, d } = key.export({ format: 'jwk' });
  const uint = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const field = (v) => { const b = Buffer.from(v); return Buffer.concat([uint(b.length), b]); };
  const pub = Buffer.from(x, 'base64url');
  const secret = Buffer.concat([Buffer.from(d, 'base64url'), pub]);
  const part = Buffer.concat([uint(7), uint(7), field('ssh-ed25519'), field(pub), field(secret), field(comment)]);
  const padding = Buffer.from(Array.from({ length: (8 - (part.length % 8)) % 8 }, (_, i) => i + 1));
  const whole = Buffer.concat([Buffer.from('openssh-key-v1\0'), field('none'), field('none'), field(''), uint(1),
    field(Buffer.concat([field('ssh-ed25519'), field(pub)])), field(Buffer.concat([part, padding]))]);
  const name = 'OPENSSH PRIVATE KEY-----';
  return `-----BEGIN ${name}\n${whole.toString('base64').replace(/.{70}(?=.)/g, '$&\n')}\n-----END ${name}`;
}
