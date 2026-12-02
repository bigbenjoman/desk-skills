// suite: cloud ref smoke (whether a worker can fetch a refs/desk ref, and origin takes a 2 MB screenshot)
// layer: L2
// covers: desk/bin/cloud-ref-smoke.mjs
// cloud-ref-smoke.mjs's local mode against scratch bare repositories: one that serves everything, one
// that hides refs/desk from fetches (a proxy allowing only refs/heads), and one whose pre-receive hook
// refuses a file over 1 MB; each leaves no ref behind. Plus the PNG it pushes, the refusal lines it
// quotes, the fetch verdict, the cloud session's brief and its usage errors. Scratch directories only.
import { chmodSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pngOf, refusalOf, refFetchVerdict, refSmokePrompt, runRefSmoke, FALLBACK, REF_SMOKE_FILE, SHOT_BYTES } from '../desk/bin/cloud-ref-smoke.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const S = scratch('desk-cloud-ref-smoke-');
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const bare = (name) => { const d = join(S, name); git(S, 'init', '-q', '--bare', d); return d; };
const refsOf = (d) => git(d, 'for-each-ref', '--format=%(refname)').stdout.trim();
const now = new Date('2026-12-02T10:15:30Z');
const run = async (args) => { const lines = []; const code = await runRefSmoke(args, { log: (l) => lines.push(l), cwd: S, now }); return { code, out: lines.join('\n'), lines }; };
const REF = 'refs/desk/test-20261202101530';
const SHOTS = 'desk-shots/cloud-ref-smoke/20261202101530';

// ---- the PNG ---------------------------------------------------------------------------------------
const png = pngOf();
t('the screenshot is exactly 2 MB', png.length, SHOT_BYTES);
t('it is a PNG: signature first, IEND last', [png.subarray(0, 8).toString('hex'), png.subarray(-8, -4).toString('ascii')], ['89504e470d0a1a0a', 'IEND']);
t('a smaller size is honoured too', pngOf(4096).length, 4096);

// ---- AC1: an origin that serves refs/desk ------------------------------------------------------------
const open = bare('open.git');
let r = await run(['--local', '--remote', open]);
t('AC1 every check passes, exit 0', r.code, 0);
t('AC1 it pushed the ref and the fresh repository fetched its tree', [r.out.includes(`ok   ref-push — ${REF} accepted`), r.out.includes('ok   ref-fetch — a fresh repository here fetched the ref and its tree matched')], [true, true]);
t('AC3 AC4 both 2 MB pushes were accepted', [r.out.includes(`ok   ref-shot-push — ${REF}-shot holding a 2 MB PNG accepted`), r.out.includes(`ok   shots-push — ${SHOTS} holding a 2 MB PNG accepted`)], [true, true]);
t('AC1 the ref and both probes are deleted afterwards, and said', [refsOf(open), r.out.includes(`ok   cleanup — deleted on origin: ${REF}-shot, refs/heads/${SHOTS}, ${REF}`)], ['', true]);
t('no fallback is named when the fetch works', r.out.includes(FALLBACK), false);
t('the last line is the verdict', r.lines.at(-1), 'cloud ref smoke passed');

// ---- AC2: an origin that will not serve refs/desk -----------------------------------------------------
const hidden = bare('hidden.git');
git(hidden, 'config', 'uploadpack.hideRefs', 'refs/desk');
r = await run(['--local', '--remote', hidden]);
t('AC2 the fetch fails, exit 1', [r.code, /^FAIL ref-fetch — a fresh repository here could not fetch the ref: .+/m.test(r.out)], [1, true]);
t('AC2 it names the orphan-branch fallback under the failed fetch', r.lines[r.lines.findIndex((l) => l.startsWith('FAIL ref-fetch')) + 1], `       ${FALLBACK}`);
t('AC2 the fallback is a short-lived orphan branch per design, deleted where the ref would be, as desk-shots/ is', /orphan branch of its own/.test(FALLBACK) && /deleted at the same point the ref would be/.test(FALLBACK) && FALLBACK.includes('desk-shots/'), true);
t('AC1 the ref is still deleted afterwards', refsOf(hidden), '');

// ---- AC3, AC4: an origin with a file-size limit --------------------------------------------------------
const limited = bare('limited.git');
const hook = join(limited, 'hooks', 'pre-receive');
writeFileSync(hook, [
  '#!/usr/bin/env bash',
  'while read -r old new ref; do',
  '  [ "$new" = 0000000000000000000000000000000000000000 ] && continue',
  '  if git ls-tree -r -l "$new" | awk \'$4 > 1048576 { found = 1 } END { exit !found }\'; then',
  '    echo "error: GH001: $ref holds a file over the 1 MB limit"; exit 1',
  '  fi',
  'done',
].join('\n') + '\n');
chmodSync(hook, 0o755);
r = await run(['--local', '--remote', limited]);
t('AC3 the ref holding a 2 MB PNG is refused, exit 1', [r.code, r.out.includes(`FAIL ref-shot-push — ${REF}-shot holding a 2 MB PNG refused:`)], [1, true]);
t('AC3 the refusal message is quoted', r.out.includes(`       remote: error: GH001: ${REF}-shot holds a file over the 1 MB limit`), true);
t('AC4 the desk-shots/ branch holding it is refused, its message quoted', [r.out.includes(`FAIL shots-push — ${SHOTS} holding a 2 MB PNG refused:`), r.out.includes(`       remote: error: GH001: refs/heads/${SHOTS} holds a file over the 1 MB limit`)], [true, true]);
t('the small ref still goes through and is fetched, then deleted', [r.out.includes(`ok   ref-push — ${REF} accepted`), r.out.includes('ok   ref-fetch'), refsOf(limited)], [true, true, '']);
t('only what was pushed is deleted', r.out.includes(`ok   cleanup — deleted on origin: ${REF}\n`), true);

// ---- the refusal lines -------------------------------------------------------------------------------
t('refusalOf keeps the remote messages and rejections, not progress', refusalOf([
  'Enumerating objects: 3, done.', 'remote: Resolving deltas: 100% (1/1)\rremote: Resolving deltas: 100% (1/1), done.',
  'remote: error: GH013: Repository rule violations found', 'remote: ', 'To github.com:acme/web.git',
  ' ! [remote rejected] abc -> refs/desk/test-1 (push declined due to repository rule violations)', 'error: failed to push some refs to \'github.com:acme/web.git\'',
].join('\n')), ['remote: error: GH013: Repository rule violations found', ' ! [remote rejected] abc -> refs/desk/test-1 (push declined due to repository rule violations)', 'error: failed to push some refs to \'github.com:acme/web.git\'']);

// ---- the fetch verdict and the cloud brief -----------------------------------------------------------------
t('a fetch whose tree differs fails, naming both', refFetchVerdict({ fetched: true, tree: 'aaa' }, 'bbb', 'the cloud session'), { ok: false, detail: 'the cloud session fetched the ref, but reported its tree as aaa, not bbb' });
t('a refused fetch carries its error line', refFetchVerdict({ fetched: false, detail: "fatal: couldn't find remote ref refs/desk/test-1\nmore" }, 'bbb', 'the cloud session'), { ok: false, detail: "the cloud session could not fetch the ref: fatal: couldn't find remote ref refs/desk/test-1" });
const brief = refSmokePrompt({ repo: 'acme/web', base: 'main', branch: 'desk/cloud-ref-smoke-1', ref: REF });
t('the cloud brief fetches the ref with its own git, and reports on the scratch branch only', [brief.includes(`git fetch --no-tags origin +${REF}:${REF}`), brief.includes(`git rev-parse ${REF}^{tree}`), brief.includes(REF_SMOKE_FILE), brief.includes('`desk/cloud-ref-smoke-1`, cut from `main`'), brief.includes('Push nothing else'), brief.includes('open no pull request')], [true, true, true, true, true, true]);

// ---- usage -----------------------------------------------------------------------------------------------
r = await run(['--remote', open]);
t('--remote without --local is refused: a cloud session fetches only its own origin', [r.code, r.out], [2, 'cloud-ref-smoke: --remote needs --local, since a cloud session fetches only its own origin']);
t('--timeout must be a positive number', (await run(['--timeout', 'soon'])).code, 2);
t('nothing was pushed by a usage error', refsOf(open), '');

// ---- the entry point -----------------------------------------------------------------------------------
const bin = join(dirname(fileURLToPath(import.meta.url)), '../desk/bin/cloud-ref-smoke.mjs');
const p = spawnSync(process.execPath, [bin, '--local', '--remote', open], { cwd: S, encoding: 'utf8' });
t('cloud-ref-smoke.mjs runs the smoke from the command line', [p.status, p.stdout.trim().split('\n').at(-1), refsOf(open)], [0, 'cloud ref smoke passed', '']);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
