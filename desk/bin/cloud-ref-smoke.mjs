#!/usr/bin/env node
// The cloud ref smoke: `node ~/.claude/desk/bin/cloud-ref-smoke.mjs [--local] [--remote <url|path>] [--timeout <minutes>]`,
// run in the repo. It settles whether workers can fetch design snapshots from refs/desk/* on this repo's
// origin, and whether origin takes a 2 MB screenshot:
//   ref-push       a small tree pushed to refs/desk/test-<ts>
//   ref-shot-push  a 2 MB PNG pushed to refs/desk/test-<ts>-shot; a refusal is quoted
//   shots-push     the same PNG pushed to a desk-shots/ branch, as a cloud worker pushes PR screenshots
//   ref-fetch      a cloud session (with --local, a fresh repository here) fetches refs/desk/test-<ts>
//                  and reports its tree; where it cannot, the line names the fallback
//   cleanup        every ref and branch it pushed, deleted on origin; the probes as soon as they are
//                  pushed, the fetched ref once the fetch has reported
// --remote pushes to that URL or path instead of origin, and needs --local: a cloud session fetches only
// its own origin. Every object is built in a scratch repository, so the checkout is never written.
// Exit 0 only when the fetch worked and every push was accepted and deleted; 1 otherwise; 2 on a usage error.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { shotsRef } from './cloud-worker.mjs';

export const REF_SMOKE_FILE = '.desk-cloud-ref-smoke.json';
export const SHOT_BYTES = 2 * 1024 * 1024;
export const FALLBACK = 'fallback: keep each design on a short-lived orphan branch of its own instead of a refs/desk ref, pushed, fetched and deleted at the same point the ref would be, as desk-shots/<branch>/<ts> branches are for PR screenshots';

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

// A valid 1x1 PNG of exactly `bytes` bytes, padded with random bytes in a private ancillary chunk so no
// compression on the way shrinks it.
export function pngOf(bytes = SHOT_BYTES) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]));
  const idat = chunk('IDAT', deflateSync(Buffer.from([0, 0])));
  const iend = chunk('IEND', Buffer.alloc(0));
  const pad = chunk('deSk', randomBytes(Math.max(0, bytes - sig.length - ihdr.length - idat.length - iend.length - 12)));
  return Buffer.concat([sig, ihdr, pad, idat, iend]);
}

// The lines of a push's output that say why it was refused: the remote's own messages and git's
// rejection lines, without progress.
export function refusalOf(out) {
  return String(out ?? '').split(/[\r\n]+/).map((l) => l.trimEnd())
    .filter((l) => /^remote:\s*\S/.test(l) || /\[(remote )?rejected\]|^(error|fatal):/.test(l.trim()))
    .filter((l) => !/^remote:\s*(Resolving deltas|Counting objects|Compressing objects|Enumerating objects|Total \d)/.test(l));
}

// Whether the fetch worked, from what it reported (`fetched`, `tree`, `detail`) against the tree pushed.
//   -> { ok, detail }
export function refFetchVerdict(got, tree, where) {
  const first = (s) => String(s ?? '').split('\n')[0].trim();
  if (got?.fetched !== true) return { ok: false, detail: `${where} could not fetch the ref${first(got?.detail) ? `: ${first(got.detail)}` : ''}` };
  if (got.tree !== tree) return { ok: false, detail: `${where} fetched the ref, but reported its tree as ${first(got.tree) || 'nothing'}, not ${tree}` };
  return { ok: true, detail: `${where} fetched the ref and its tree matched` };
}

// The cloud session's whole brief: it reads nothing from this computer.
export function refSmokePrompt({ repo, base, branch, ref }) {
  return [
    `Check whether this cloud session can fetch a git ref outside refs/heads from ${repo}'s origin. Change no code and open no pull request. Nobody reads this session.`,
    '',
    `1. In the checkout, run \`git fetch --no-tags origin +${ref}:${ref}\`. If it fails, keep its last error line. Do not try another way (another remote or URL, gh, the API): the question is whether this session's own git can fetch it.`,
    `2. If it worked, run \`git rev-parse ${ref}^{tree}\` and keep the hash it prints.`,
    `3. Write \`${REF_SMOKE_FILE}\` at the checkout's root, as JSON: {"fetched": true | false, "tree": "<the hash, or empty>", "detail": "<the error line, or empty>"}.`,
    `4. Commit only that file on a new branch named exactly \`${branch}\`, cut from \`${base}\`, and push it to origin. Push nothing else.`,
  ].join('\n');
}

const git = (cwd, args, input) => {
  const r = spawnSync('git', args, { cwd, input, encoding: input == null || typeof input === 'string' ? 'utf8' : undefined, maxBuffer: 64 << 20 });
  const s = (b) => (b == null ? '' : String(b));
  return { ok: r.status === 0, stdout: s(r.stdout).trim(), out: `${s(r.stdout)}${s(r.stderr)}` };
};
const lastLine = (s) => String(s ?? '').trim().split('\n').pop()?.trim() ?? '';

// An orphan commit in scratch repository `dir` holding `files` ({ name: Buffer | string }). -> { tree, commit }
function commitOf(dir, files, ident, message) {
  const rows = Object.entries(files).map(([name, body]) => `100644 blob ${git(dir, ['hash-object', '-w', '--stdin'], body).stdout}\t${name}`);
  const tree = git(dir, ['mktree'], `${rows.join('\n')}\n`).stdout;
  const r = spawnSync('git', ['commit-tree', tree, '-m', message], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...ident } });
  return { tree, commit: (r.stdout ?? '').trim() };
}

// The checkout's git identity, so the scratch commits carry the person's own; a fixed one where it has none.
function identOf(root) {
  const name = git(root, ['config', 'user.name']).stdout || 'desk';
  const email = git(root, ['config', 'user.email']).stdout || 'desk@localhost';
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

const push = (dir, remote, commit, ref) => {
  const r = git(dir, ['push', '--no-verify', remote, `${commit}:${ref}`]);
  const why = r.ok ? [] : refusalOf(r.out);
  return { ok: r.ok, refusal: r.ok || why.length ? why : [lastLine(r.out) || 'git push failed with no message'] };
};

function fetchHere(remote, ref, tree) {
  const D = mkdtempSync(join(tmpdir(), 'desk-ref-fetch-'));
  try {
    git(D, ['init', '-q']);
    const got = git(D, ['fetch', '--no-tags', remote, `+${ref}:refs/desk/fetched`]);
    const report = got.ok ? { fetched: true, tree: git(D, ['rev-parse', 'refs/desk/fetched^{tree}']).stdout } : { fetched: false, detail: lastLine(got.out) };
    return refFetchVerdict(report, tree, 'a fresh repository here');
  } finally { rmSync(D, { recursive: true, force: true }); }
}

// Starts a cloud session that fetches `ref` and pushes its report to a scratch branch, which is read and
// deleted. -> { ok, detail, inconclusive } (inconclusive where no report came back)
async function fetchInCloud({ root, ref, tree, stamp, minutes, log }) {
  const { repoContext, loginEnv } = await import('./cloud-env.mjs');
  const W = await import('./cloud-worker.mjs');
  const { E, ghRepo } = await repoContext();
  const { env, who } = await loginEnv(E);
  const base = (() => { try { return E.configValue('default-branch'); } catch { return null; } })() ?? 'main';
  const branch = `desk/cloud-ref-smoke-${stamp}`;
  const got = W.startCloud(refSmokePrompt({ repo: ghRepo, base, branch, ref }), { env, name: `${ghRepo.split('/').pop()}-desk-cloud-ref-smoke`, mode: W.CLOUD_AUTO_MODE });
  if (got.error) return { ok: false, inconclusive: true, detail: `the cloud session did not start: ${got.error}` };
  log(`cloud session ${got.url}, as ${who}; waiting up to ${minutes} min for ${branch}`);
  const until = Date.now() + minutes * 60_000;
  while (!git(root, ['ls-remote', '--heads', 'origin', branch]).stdout) {
    if (Date.now() > until) return { ok: false, inconclusive: true, detail: `no ${branch} on origin after ${minutes} min: see ${got.url}` };
    spawnSync('sleep', ['20']);
  }
  const fetched = git(root, ['fetch', '--quiet', '--no-tags', 'origin', branch]);
  const text = fetched.ok ? git(root, ['show', `FETCH_HEAD:${REF_SMOKE_FILE}`]).stdout : '';
  const del = git(root, ['push', '--quiet', 'origin', '--delete', branch]);
  if (!del.ok) log(`could not delete ${branch} on origin: ${lastLine(del.out)}`);
  let report;
  try { report = JSON.parse(text); } catch (e) { return { ok: false, inconclusive: true, detail: `${REF_SMOKE_FILE} on ${branch} is not JSON (${e.message}): see ${got.url}` }; }
  return refFetchVerdict(report, tree, 'the cloud session');
}

const USAGE = 'usage: cloud-ref-smoke.mjs [--local] [--remote <url|path>] [--timeout <minutes>]';

export async function runRefSmoke(args = [], { log = console.log, cwd = process.cwd(), now = new Date() } = {}) {
  const local = args.includes('--local');
  const opt = (f) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1] ?? ''; };
  const remoteArg = opt('--remote');
  const minutes = opt('--timeout') === undefined ? 45 : Number(opt('--timeout'));
  if (remoteArg === '' || !(minutes > 0)) { log(USAGE); return 2; }
  if (remoteArg && !local) { log('cloud-ref-smoke: --remote needs --local, since a cloud session fetches only its own origin'); return 2; }
  const root = git(cwd, ['rev-parse', '--show-toplevel']).stdout || cwd;
  const remote = remoteArg ?? git(root, ['remote', 'get-url', 'origin']).stdout;
  if (!remote) { log('cloud-ref-smoke: no origin here: run it in the repo, or pass --local --remote <url|path>'); return 2; }

  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const ref = `refs/desk/test-${stamp}`;
  const shotRef = `${ref}-shot`;
  const shots = shotsRef('cloud-ref-smoke', stamp);
  const S = mkdtempSync(join(tmpdir(), 'desk-ref-smoke-'));
  const results = [];
  const say = (ok, name, text, quote = []) => { results.push(ok); log(`${ok ? 'ok  ' : 'FAIL'} ${name} — ${text}`); for (const l of quote) log(`       ${l}`); };
  const deleted = [];
  const drop = (r) => { const d = git(S, ['push', '--no-verify', remote, `:${r}`]); if (d.ok) deleted.push(r); return d.ok ? null : `${r} (${lastLine(d.out)})`; };
  const left = [];
  let p = { ok: false };
  try {
    git(S, ['init', '-q']);
    const ident = identOf(root);
    const small = commitOf(S, { 'README.md': `desk cloud ref smoke ${stamp}\n` }, ident, `desk cloud ref smoke ${stamp}`);
    const shot = commitOf(S, { 'shot.png': pngOf() }, ident, `desk cloud ref smoke ${stamp}: a 2 MB screenshot`);

    p = push(S, remote, small.commit, ref);
    say(p.ok, 'ref-push', p.ok ? `${ref} accepted` : `${ref} refused:`, p.refusal);
    for (const [name, target] of [['ref-shot-push', shotRef], ['shots-push', `refs/heads/${shots}`]]) {
      const q = push(S, remote, shot.commit, target);
      const shown = target.replace(/^refs\/heads\//, '');
      say(q.ok, name, q.ok ? `${shown} holding a 2 MB PNG accepted` : `${shown} holding a 2 MB PNG refused:`, q.refusal);
      if (q.ok) { const l = drop(target); if (l) left.push(l); }
    }

    const f = !p.ok ? { ok: false, detail: `not run, since ${ref} was not pushed` }
      : local ? fetchHere(remote, ref, small.tree) : await fetchInCloud({ root, ref, tree: small.tree, stamp, minutes, log });
    say(f.ok, 'ref-fetch', f.detail, f.ok || f.inconclusive ? [] : [FALLBACK]);
  } finally {
    // In `finally`, so a session that fails to start or a thrown error still leaves no ref on origin.
    if (p.ok) { const l = drop(ref); if (l) left.push(l); }
    rmSync(S, { recursive: true, force: true });
  }
  say(!left.length, 'cleanup', left.length ? `could not delete on origin: ${left.join(', ')}` : deleted.length ? `deleted on origin: ${deleted.join(', ')}` : 'nothing was pushed');
  const ok = results.every(Boolean);
  log(ok ? 'cloud ref smoke passed' : 'cloud ref smoke failed');
  return ok ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  runRefSmoke(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
