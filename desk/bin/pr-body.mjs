#!/usr/bin/env node
// Edits an open PR's body from the live copy, changing only desk's section, with no shell redirection
// (a worker's settings refuse `> file`). desk-pr references/opening.md, "Editing the body later".
//   pr-body.mjs swap <pr> <section file> <out file> [--repo <owner/name>]
//     reads the live body, puts the section file's text between `<!-- desk-pr: body -->` and
//     `<!-- desk-pr: end -->`, and writes the whole body to <out file> for the PR-description checks.
//     <out file> must be inside the checkout it runs in, not under a .git or .claude directory and not
//     a symlink: a worker's settings bound its file writes by path, and cannot see this one.
//   pr-body.mjs write <pr> <body file> [--repo <owner/name>]
//     reads the live body again and, where everything outside the markers still matches <body file>,
//     writes <body file> as the PR's body (`gh pr edit --body-file -`). Otherwise exit 3: swap again.
// Exit 0 done, 1 usage or an out file it may not write, 2 a body this cannot edit (no markers, a missing or repeated one), 3 the live
// body changed outside desk's section since the swap, 4 gh failed.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEGIN = '<!-- desk-pr: body -->';
export const END = '<!-- desk-pr: end -->';

const count = (s, m) => s.split(m).length - 1;

// { before, inside, after } around desk's markers, or { error } when there is not exactly one of each,
// begin first.
export function splitBody(body) {
  const b = count(body, BEGIN), e = count(body, END);
  if (!b && !e) return { error: 'the body has no desk markers: edit it in place (opening.md, "No markers")' };
  if (b !== 1 || e !== 1) return { error: `the body has ${b} "${BEGIN}" and ${e} "${END}": one of each is needed` };
  const i = body.indexOf(BEGIN), j = body.indexOf(END);
  if (j < i) return { error: `"${END}" comes before "${BEGIN}"` };
  return { before: body.slice(0, i), inside: body.slice(i + BEGIN.length, j), after: body.slice(j + END.length) };
}

// The section file's text, its own markers dropped when it carries both around the section.
export function sectionText(text) {
  const parts = splitBody(text);
  if (!parts.error) return parts.inside.replace(/^\n/, '').replace(/\n$/, '');
  if (count(text, BEGIN) || count(text, END)) return { error: `the section file ${parts.error.replace(/^the body /, '')}` };
  return text.replace(/\n+$/, '');
}

// `body` with desk's section replaced by `text`, everything outside the markers kept byte for byte.
export function swapSection(body, text) {
  const parts = splitBody(body);
  if (parts.error) return parts;
  const section = sectionText(text);
  if (section.error) return section;
  return { body: `${parts.before}${BEGIN}\n${section}\n${END}${parts.after}` };
}

// Whether `a` and `b` hold the same text outside desk's markers.
export const sameOutside = (a, b) => {
  const x = splitBody(a), y = splitBody(b);
  return !x.error && !y.error && x.before === y.before && x.after === y.after;
};

// Why swap may not write `file`, with `top` the checkout's root, or null when it may.
export function outRefusal(file, top) {
  let dir;
  try { dir = realpathSync(dirname(resolve(file))); } catch { return `${file}: its directory does not exist`; }
  try { if (lstatSync(file).isSymbolicLink()) return `${file} is a symlink: write the body to a plain file`; } catch { /* a new file */ }
  const rel = relative(realpathSync(top), join(dir, basename(file)));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `${file} is outside this checkout (${top}): write the body file inside it`;
  const under = rel.split(sep).find((s) => s === '.git' || s === '.claude');
  if (under) return `${file} is under a ${under} directory: write the body file elsewhere in the checkout`;
  return null;
}

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
const repoArgs = (repo) => (repo ? ['--repo', repo] : []);
const liveBody = (pr, repo) => JSON.parse(gh(['pr', 'view', pr, ...repoArgs(repo), '--json', 'body'])).body ?? '';

// Each subcommand: how many files it takes, `refuse` why it may not run on them (before GitHub is read),
// and what it runs given the PR, its files and its live body. -> exit code
export const SUBCOMMANDS = {
  swap: { files: 2,
    refuse([, out]) {
      let top;
      try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
      catch { return 'swap runs inside a git checkout, and writes the body file there'; }
      return outRefusal(out, top);
    },
    run({ pr, files, live }) {
      const out = swapSection(live, readFileSync(files[0], 'utf8'));
      if (out.error) { console.error(`pr-body: ${out.error}`); return 2; }
      writeFileSync(files[1], out.body);
      console.log(`pr-body: PR #${pr}'s live body with desk's section swapped is in ${files[1]}: run the PR-description checks on it, then pr-body.mjs write ${pr} ${files[1]}`);
      return 0;
    } },
  write: { files: 1,
    run({ pr, repo, files, live }) {
      const body = readFileSync(files[0], 'utf8');
      const mine = splitBody(body);
      if (mine.error) { console.error(`pr-body: ${files[0]}: ${mine.error}`); return 2; }
      const theirs = splitBody(live);
      if (theirs.error) { console.error(`pr-body: PR #${pr}'s live body: ${theirs.error}`); return 2; }
      if (!sameOutside(body, live)) { console.error(`pr-body: PR #${pr}'s body changed outside desk's section since the swap (CI or a bot wrote): run swap again`); return 3; }
      try { gh(['pr', 'edit', pr, ...repoArgs(repo), '--body-file', '-'], body); } catch (e) { console.error(`pr-body: gh pr edit ${pr} failed: ${String(e.stderr || e.message).trim()}`); return 4; }
      console.log(`pr-body: PR #${pr}'s body updated; only desk's section changed`);
      return 0;
    } },
};

function main(argv) {
  const args = [...argv];
  let repo = null;
  const r = args.indexOf('--repo');
  if (r >= 0) { repo = args[r + 1]; args.splice(r, 2); }
  const [cmd, pr, ...files] = args;
  const usage = () => { console.error('usage: pr-body.mjs swap <pr> <section file> <out file> [--repo <owner/name>]\n       pr-body.mjs write <pr> <body file> [--repo <owner/name>]'); return 1; };
  if (!/^[1-9]\d*$/.test(pr ?? '') || (r >= 0 && !repo)) return usage();
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || files.length !== SUBCOMMANDS[cmd].files) return usage();
  const why = SUBCOMMANDS[cmd].refuse?.(files);
  if (why) { console.error(`pr-body: ${why}`); return 1; }
  let live;
  try { live = liveBody(pr, repo); } catch (e) { console.error(`pr-body: gh pr view ${pr} failed: ${String(e.stderr || e.message).trim()}`); return 4; }
  return SUBCOMMANDS[cmd].run({ pr, repo, files, live });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) process.exitCode = main(process.argv.slice(2));
