// Fingerprints recorded on code whose lever part is the same as today's, mapped to today's part-only
// fingerprint, so their tickets count again (levers-evaluate.mjs recount). A lever's fingerprint once
// hashed each of its code files whole, so an edit anywhere in a file changed it. For a lever with a part,
// every version of each of its files is read from the source checkout's git history. The versions whose
// part is today's (by its markers, or in a version from before them, with today's blocks found in it
// unchanged and in order) are combined with today's copy of each whole file, and each combination's
// hash, with each such file hashed whole or by its part, maps to today's part-only one. A lever with no
// part keeps the fingerprint it had.
//
// The map is machine-wide, as the fingerprints are of the code installed on this computer:
// ~/.desk-autopilot/levers/fp-map.json, { v, at, levers: { <lever>: { fp, from: [old fp] } } }.
//
//   import { fpMapFile, readFpMap, writeFpMap, mapFp, historyMap, changedCode } from './lever-fp-history.mjs'
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOME } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { REGISTRY, installedPath, codeFingerprint, hashWhole, hashPart, partBlocks, partText, partOf } from './lever-registry.mjs';

export const fpMapFile = (root = join(HOME, '.desk-autopilot')) => join(root, 'levers', 'fp-map.json');

// The map's levers, {} with none written or one that does not parse.
export function readFpMap(root) {
  try {
    const j = JSON.parse(readFileSync(fpMapFile(root), 'utf8'));
    return j?.levers && typeof j.levers === 'object' && !Array.isArray(j.levers) ? j.levers : {};
  } catch { return {}; }
}
export function writeFpMap(levers, { root, at }) {
  const file = fpMapFile(root);
  writeJsonAtomic(file, { v: 1, at, levers });
  return file;
}

// A fingerprint of `lever` recorded on a start or a pin, as the code it ran on reads today: the
// part-only fingerprint the map gives it, else as recorded.
export const mapFp = (map, lever, fp) => (fp && Array.isArray(map?.[lever]?.from) && map[lever].from.includes(fp) ? map[lever].fp : fp);

// Whether `text` holds each of `blocks` (arrays of lines) as consecutive lines, in order.
function hasBlocks(text, blocks) {
  const lines = String(text).split('\n');
  let at = 0;
  for (const b of blocks) {
    let found = -1;
    for (let i = at; i + b.length <= lines.length && found < 0; i++) if (b.every((l, k) => lines[i + k] === l)) found = i;
    if (found < 0) return false;
    at = found + b.length;
  }
  return true;
}

// git run in `checkout`, binary-safe. -> { ok, out: Buffer }
const gitIn = (checkout) => (args, input) => {
  const r = spawnSync('git', ['-C', checkout, ...args], { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'] });
  return { ok: r.status === 0, out: r.stdout ?? Buffer.alloc(0) };
};

// Every version of `path` any ref of the checkout has held, each once. -> [Buffer], or null when git
// cannot say.
function versionsOf(path, git) {
  const log = git(['log', '--all', '--full-history', '--format=%H', '--', path]);
  if (!log.ok) return null;
  const commits = log.out.toString('utf8').split('\n').filter(Boolean);
  if (!commits.length) return [];
  const check = git(['cat-file', '--batch-check'], commits.map((c) => `${c}:${path}\n`).join(''));
  if (!check.ok) return null;
  const blobs = [...new Set(check.out.toString('utf8').split('\n').map((l) => l.split(' ')).filter((p) => p[1] === 'blob').map((p) => p[0]))];
  if (!blobs.length) return [];
  const cat = git(['cat-file', '--batch'], blobs.map((b) => `${b}\n`).join(''));
  if (!cat.ok) return null;
  const out = [];
  let i = 0;
  while (i < cat.out.length) {
    const nl = cat.out.indexOf(10, i);
    if (nl < 0) break;
    const [, type, size] = cat.out.subarray(i, nl).toString('utf8').split(' ');
    const n = Number(size);
    if (type !== 'blob' || !Number.isInteger(n)) return null;
    out.push(cat.out.subarray(nl + 1, nl + 1 + n));
    i = nl + 1 + n + 1;
  }
  return out;
}

// Each lever with a part: today's part-only fingerprint and every whole-file fingerprint of a version
// whose own code was today's. `notes` names each lever that could not be mapped, and why.
//   -> { levers: { <lever>: { fp, from: [old fp] } }, notes: [text] }
export function historyMap({ checkout, registry = REGISTRY, resolve = installedPath, git = gitIn(checkout) }) {
  const levers = {};
  const notes = [];
  const read = (p) => { try { return readFileSync(resolve(p)); } catch { return null; } };
  const cache = new Map();
  const versions = (path) => { if (!cache.has(path)) cache.set(path, versionsOf(path, git)); return cache.get(path); };
  for (const [name, l] of Object.entries(registry)) {
    if (!l.code.some((c) => c.part)) continue;
    const now = codeFingerprint(l.code, read);
    if (!now.fp || now.missing.length) { notes.push(`${name}: today's code has no whole fingerprint (${now.missing.join(', ')} unreadable or unmarked), so nothing maps to it`); continue; }
    let unread = null;
    const choices = l.code.map((c) => {
      const today = read(c.path);
      if (!c.part) return [today];
      const ref = partBlocks(today.toString('utf8'), c.part);
      const want = partText(ref);
      const all = versions(c.path);
      if (!all) { unread = c.path; return [today]; }
      return all.filter((buf) => { const t = buf.toString('utf8'); const own = partBlocks(t, c.part); return own ? partText(own) === want : hasBlocks(t, ref); });
    });
    if (unread) { notes.push(`${name}: the git history of ${unread} cannot be read in ${checkout}, so nothing maps to it`); continue; }
    // Each combination in registry order, each file hashed whole, as fingerprints were taken before parts,
    // or by its part, as they were where this file had its part before another of the lever's did.
    const from = new Set();
    const walk = (i, h) => {
      if (i === choices.length) { from.add(h.digest('hex').slice(0, 16)); return; }
      const { path, part } = l.code[i];
      for (const body of choices[i]) walk(i + 1, hashWhole(h.copy(), path, body));
      if (part) walk(i + 1, hashPart(h.copy(), path, part, partOf(read(path).toString('utf8'), part)));
    };
    walk(0, createHash('sha256'));
    from.delete(now.fp);
    levers[name] = { fp: now.fp, from: [...from].sort() };
  }
  return { levers, notes };
}

// The code files of `lever` whose content differs between the code each of `fps` (fingerprints recorded
// on its tickets) was taken of and today's installed copy. Each fingerprint is looked for among the
// versions the checkout's git history holds, with every other file as today's: one file changed first,
// then two, and so on, each file with a part hashed as fingerprints are taken now (the part's text alone)
// and as they were before it had one (whole). A fingerprint no combination within `budget` hashes to
// stays null, as does every one of a lever the registry does not declare.
//   -> { <fp>: [path] | null }
export function changedCode({ checkout, lever, fps, registry = REGISTRY, resolve = installedPath, git = gitIn(checkout), budget = 20000 }) {
  const out = Object.fromEntries([...new Set(fps)].map((f) => [f, null]));
  const l = registry[lever];
  if (!l || !Object.keys(out).length) return out;
  const read = (p) => { try { return readFileSync(resolve(p)); } catch { return null; } };
  const today = l.code.map((c) => read(c.path));
  const all = l.code.map((c) => versionsOf(c.path, git) ?? []);
  // Each file's part of a hash under `scheme`, keyed so versions adding the same bytes are tried once: a
  // part's text (scheme 'part', where the entry has one) or the whole file. Null adds nothing, as a file
  // codeFingerprint cannot read adds nothing; a version with no such part cannot be one the lever ran.
  const contrib = (c, body, scheme) => {
    if (body == null) return { key: '', add: (h) => h };
    if (scheme === 'part' && c.part) {
      const text = partOf(body.toString('utf8'), c.part);
      return text == null ? null : { key: `p:${text}`, add: (h) => hashPart(h, c.path, c.part, text) };
    }
    return { key: `w:${createHash('sha256').update(body).digest('hex')}`, add: (h) => hashWhole(h, c.path, body) };
  };
  // Each file under each scheme it can have been hashed by: today's contribution, and its other versions'
  // once per distinct one. Null where today's copy has no such part.
  const sides = l.code.map((c, i) => Object.fromEntries((c.part ? ['part', 'whole'] : ['whole']).map((scheme) => {
    const now = contrib(c, today[i], scheme);
    if (!now) return [scheme, null];
    const seen = new Set([now.key]);
    return [scheme, { now, alts: all[i].map((b) => contrib(c, b, scheme)).filter((x) => x && !seen.has(x.key) && seen.add(x.key)) }];
  })));
  // Every choice of one scheme per file: a file can have had its part before another of the lever's did.
  const mixes = sides.reduce((ms, side) => ms.flatMap((m) => Object.values(side).filter(Boolean).map((s) => [...m, s])), [[]]);
  // Every set of `k` files, in registry order, each a choice of one of its other versions.
  const subsets = (k, from = 0) => (k === 0 ? [[]] : Array.from({ length: Math.max(0, l.code.length - from) }, (_, j) => from + j)
    .flatMap((i) => subsets(k - 1, i + 1).map((s) => [i, ...s])));
  let spent = 0;
  const open = () => Object.values(out).some((v) => v == null);
  for (let k = 1; k <= l.code.length && open() && spent < budget; k++) {
    for (const mix of mixes) {
      for (const set of subsets(k)) {
        const walk = (i, h) => {
          if (spent >= budget || !open()) return;
          if (i === l.code.length) {
            spent++;
            const fp = h.digest('hex').slice(0, 16);
            if (Object.hasOwn(out, fp) && out[fp] == null) out[fp] = set.map((j) => l.code[j].path);
            return;
          }
          if (!set.includes(i)) { walk(i + 1, mix[i].now.add(h)); return; }
          for (const a of mix[i].alts) walk(i + 1, a.add(h.copy()));
        };
        walk(0, createHash('sha256'));
      }
    }
  }
  return out;
}
