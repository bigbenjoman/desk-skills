// suite: pr-body (a PR body edit that swaps only desk's section, with no shell redirection)
// layer: L2
// covers: desk/bin/pr-body.mjs
// pr-body.mjs swap reads the live body and writes it, with desk's section swapped for a file's text, to
// a file; write reads the live body again and edits the PR only while everything outside desk's markers
// is unchanged. A fake gh on PATH serves the live body from a file and records what `pr edit` was sent.
// Scratch directory only.
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { swapSection, splitBody } from '../desk/bin/pr-body.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'desk', 'bin', 'pr-body.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-pr-body-');
const live = join(T, 'live.md'), edited = join(T, 'edited.md'), args = join(T, 'args.log');
// gh pr view prints the live body as JSON; gh pr edit --body-file - saves stdin and its arguments.
writeFileSync(join(T, 'gh'), `#!/bin/sh
case "$2" in
  view) node -e 'process.stdout.write(JSON.stringify({ body: require("fs").readFileSync(process.argv[1], "utf8") }))' "${live}" ;;
  edit) printf '%s\\n' "$@" > "${args}"; cat > "${edited}" ;;
esac
`);
chmodSync(join(T, 'gh'), 0o755);
const run = (...a) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...a], { encoding: 'utf8', cwd: T, env: { ...process.env, PATH: `${T}:${process.env.PATH}` } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

const BEFORE = '| Preview | https://preview.example/42 |\n\n';
const AFTER = '\n\n<!-- coverage-bot -->\nCoverage: 91% (+0.2)\n';
const OLD = '\nFixes the thing.\n\n### Testing\n- [ ] old step\n';
const BODY = `${BEFORE}<!-- desk-pr: body -->${OLD}<!-- desk-pr: end -->${AFTER}`;
const NEW = 'Fixes the thing.\n\n### Testing\n- [x] ran the suite after the fix\n';

// AC4: text inside and outside the markers; only the marked part changes.
writeFileSync(live, BODY);
writeFileSync(join(T, 'section.md'), NEW);
let r = run('swap', '42', join(T, 'section.md'), join(T, 'body.md'), '--repo', 'acme/web');
t('AC1 swap succeeds', r.status, 0);
const swapped = readFileSync(join(T, 'body.md'), 'utf8');
const parts = splitBody(swapped);
t('AC4 the text before the markers is unchanged, byte for byte', parts.before, BEFORE);
t('AC4 the text after the markers is unchanged, byte for byte', parts.after, AFTER);
t('AC4 the marked part is the section file\'s text', parts.inside, `\n${NEW}`);
t('AC4 the old Testing line is gone', swapped.includes('old step'), false);
r = run('write', '42', join(T, 'body.md'), '--repo', 'acme/web');
t('AC1 write succeeds', r.status, 0);
t('AC1 the PR gets the swapped body', readFileSync(edited, 'utf8'), swapped);
t('AC1 through gh pr edit with the body on stdin', readFileSync(args, 'utf8').trim().split('\n'), ['pr', 'edit', '42', '--repo', 'acme/web', '--body-file', '-']);

// A section file that carries desk's markers itself has them dropped, not doubled.
t('AC1 a section file with its own markers is not nested', swapSection(BODY, `<!-- desk-pr: body -->\n${NEW}<!-- desk-pr: end -->\n`).body, swapped);

// opening.md step 4: CI wrote outside the markers between the swap and the write.
rmSync(edited, { force: true });
writeFileSync(live, BODY.replace('91%', '92%'));
r = run('write', '42', join(T, 'body.md'), '--repo', 'acme/web');
t('AC1 a body changed outside the markers since the swap is not written', [r.status, existsSync(edited)], [3, false]);
t('AC1 and it says to swap again', r.err.includes('run swap again'), true);

// opening.md step 2: no markers, or a marker missing or repeated, is not guessed at.
for (const [name, body] of [['no markers', 'A body someone wrote by hand.\n'], ['a missing end', '<!-- desk-pr: body -->\nx\n'],
  ['a repeated begin', '<!-- desk-pr: body -->\n<!-- desk-pr: body -->\nx\n<!-- desk-pr: end -->'], ['the end first', '<!-- desk-pr: end -->\n<!-- desk-pr: body -->']]) {
  writeFileSync(live, body);
  rmSync(join(T, 'out.md'), { force: true });
  r = run('swap', '42', join(T, 'section.md'), join(T, 'out.md'));
  t(`AC1 ${name}: refused with exit 2 and no file written`, [r.status, existsSync(join(T, 'out.md'))], [2, false]);
}
t('AC1 a PR number that is not one is a usage error', run('swap', 'x', 'a', 'b').status, 1);

process.exit(fails ? 1 : 0);
