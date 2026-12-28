// What the Models snapshots (models-store.mjs) and source catalogues (models-catalogue.mjs) share: how a
// value is checked, and how one owner's private files are written. A body goes in a file of its own that no
// later write touches, and a pointer names the one in force with its hash.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { withDirLock, writeTextAtomic } from './dir-lock.mjs';
import { modelsDir } from './usage-files.mjs';

// ---- values
// The reasons a field may be null.
export const MISSING = ['not_published', 'not_observed', 'not_applicable', 'not_licensed', 'unreadable', 'unresolved'];
// An owner's name, and a source's: each is a file name.
export const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// Whether `o` is an object with no field beyond `keys`.
export const within = (o, keys) => isObject(o) && Object.keys(o).every((k) => keys.includes(k));
export const text = (v) => typeof v === 'string' && v !== '' && v === v.trim();
export { isUtcTime as time } from './costs.mjs';
// What a source writes for a licence it does not name.
export const NO_LICENCE = /^(unknown|unlicen[sc]ed|none|n\/?a|tbc|tbd|todo|-|\?)$/i;
// Names that differ only in case, spaces, hyphens or underscores are one name.
export const nameKey = (v) => v.toLowerCase().replace(/[\s_-]+/g, ' ');
export const over = (t, now) => t != null && Date.parse(t) <= now;
// The site an address is on, or null for one that is no address.
export const site = (url) => { try { return new URL(url).hostname || null; } catch { return null; } };
export const isFable = (v) => /fable/i.test(String(v ?? ''));
// Who made a model: Claude's and OpenAI's by name whoever serves them, any other's as its provider, null
// for a bare name of neither.
export function makerOf(model) {
  const parts = String(model ?? '').toLowerCase().split('/');
  const name = parts.at(-1);
  if (/^(claude|opus|sonnet|haiku|fable)\b/.test(name)) return 'claude';
  if (/^(gpt|codex)\b/.test(name)) return 'codex';
  return parts.length > 1 && parts[0] ? parts[0] : null;
}
// Pounds for one of each currency, and the day the rate is of. The Models window only shows costs by it and ranks
// none; the shadow router (model-router-rank.mjs) sets a cost beside a value of time by it, and records its day.
export const FX = Object.freeze({ USD: Object.freeze({ gbp: 0.78, as_of: '2026-12-23' }) });

// ---- files
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const iso = (now) => new Date(now).toISOString();
const PRIVATE = { mode: 0o600, sync: true };

export function checkedDir(owner, usage) {
  if (!NAME.test(owner ?? '')) throw new Error('an owner is lower-case letters, digits and dashes');
  return modelsDir(owner, usage);
}
// The folder in an owner's that holds the catalogues, and the file in it saying what source `id`'s last refresh came to.
export const CATALOGUE = 'catalogue';
export const attemptPath = (dir, id) => join(dir, CATALOGUE, `${id}.attempt.json`);
// fn(dir) with the owner's folder and each of `subs` in it made, private to this user, and its writer lock held.
export function writing(owner, usage, subs, fn) {
  const dir = checkedDir(owner, usage);
  for (const d of [dir, ...subs.map((s) => join(dir, s))]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
  return withDirLock(join(dir, '.lock'), () => fn(dir));
}
export const writePrivate = (file, body) => writeTextAtomic(file, `${JSON.stringify(body)}\n`, PRIVATE);

// A kind of file is { sub, pointer }: the folder its bodies go in, and the file naming the one in force.
// Writes `body` as a file of its own that no later write touches.  -> { file, sha256 }
export function writePinned(dir, { sub }, n, body) {
  const data = `${JSON.stringify(body)}\n`;
  const hash = sha256(data);
  const file = `${sub}/${n}-${hash.slice(0, 16)}.json`;
  if (!existsSync(join(dir, file))) writeTextAtomic(join(dir, file), data, PRIVATE);
  return { file, sha256: hash };
}
// The last file read of each kind, kept parsed while a read finds the same bytes there, so a reader paging
// through a large one parses it once. Its readers share the body, so none may change it.
const lastRead = new Map();
export function readPinned(dir, { sub }, pin) {
  if (typeof pin?.file !== 'string' || pin.file !== `${sub}/${basename(pin.file)}`) throw new Error('its pointer names no file');
  const data = readFileSync(join(dir, pin.file));
  if (sha256(data) !== pin.sha256) throw new Error(`${pin.file} is not the file its pointer was written for`);
  const key = `${join(dir, pin.file)} ${pin.sha256}`;
  if (lastRead.get(sub)?.key !== key) lastRead.set(sub, { key, body: JSON.parse(data.toString('utf8')) });
  return lastRead.get(sub).body;
}
export const writePointer = (dir, { pointer }, body) => writePrivate(join(dir, pointer), body);
// What a kind's pointer names now: { state: 'absent' } with none ever written, `unreadable` with why where
// it or its file cannot be trusted, else `current` with both.
export function pinnedNow(dir, kind, owner) {
  const file = join(dir, kind.pointer);
  if (!existsSync(file)) return { state: 'absent' };
  try {
    const pin = JSON.parse(readFileSync(file, 'utf8'));
    if (pin?.v !== 1 || pin.owner !== owner) throw new Error(`${kind.pointer} is not ${owner}'s`);
    return { state: 'current', pin, body: readPinned(dir, kind, pin) };
  } catch (e) { return { state: 'unreadable', why: e.message }; }
}
