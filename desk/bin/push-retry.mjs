#!/usr/bin/env node
// A worker's push, retried while GitHub answers with a 5xx. A worker's Bash call stops at ten
// minutes, so one run stays inside that and a second run, `--more`, carries on with the long waits:
//   node push-retry.mjs [--more] [-u | --set-upstream | --force-with-lease[=<branch>:<sha>]] origin <branch>
// Exit 0 pushed; 75 GitHub still answers 5xx; 76 the preview-build slot is taken; 77 the repository's
// rules or hooks turned it down (it prints the park, naming the rule's message and each file); anything else is
// git's own refusal, never retried.
// Each run takes the preview-build slot first (desk-env preview-slot: a push starts a preview build
// where §4 Vercel names a team, and builds on a shared builder kill each other), waiting for none: a
// wait here would come out of the one ten-minute call a slow push needs. The slot is labelled with the
// branch's open PR, `<owner/repo>#<n>`, or `<owner/repo>@<branch>` before one exists, so a unit a wait
// or an earlier push of this PR already holds is renewed rather than waited behind. Taken by another
// build, it exits 76 naming that wait, to run in a call of its own, before this same push again. A
// push that fails gives back a unit it placed, since it started no build, and keeps one it only
// renewed, which may cover a build still running, or one another taker renewed meanwhile; one that
// succeeds renews it from then, so it covers the build however long the push took.
// Before the branch push, where config §4 Local gate attestation is set, it posts the `desk/local-gate`
// status for the suites the head's tree passed in full (local-gate.mjs attest), on the commit pushed
// first to a ref no workflow runs on, so CI finds it when the branch push starts its run; any failure
// there is said and the push goes ahead. A repo with the row `none` or unset does exactly as before.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describeCond } from './clears-when.mjs';
import { previewLabel } from './desk-env.mjs';
import { branchOpenPr } from './preview-slot.mjs';
import { attest as gateAttest, after as gateAfter } from './local-gate.mjs';

export const TRANSIENT_EXIT = 75;
const FIRST_WAITS = [30, 60, 120, 240];
const MORE_WAITS = [240, 240];
// No wait starts that, with a try as long as the last one after it, would end past this: a slow
// pre-push hook stays inside the Bash call's ten minutes.
const RUN_LIMIT_S = 570;
export const SLOT_BUSY_EXIT = 76;
// The wait run in its own call before a push the slot refused: inside the ten minutes with room to spare.
const SLOT_WAIT_S = 540;

const REASON = '(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)';
// Only the lines git and the remote write: a failing pre-push check can print anything.
const GIT_5XX = [
  new RegExp(`^\\s*! \\[remote rejected\\].*\\((?:(?:HTTP )?5\\d\\d\\b[^)]*|${REASON})\\)\\s*$`, 'i'),
  /^(?:fatal|error): .*(?:RPC failed; HTTP 5\d\d\b|The requested URL returned error: 5\d\d\b)/i,
  new RegExp(`^remote: .*\\b${REASON}`, 'i'),
];
const HOOK_FAILED = /^pre-push: FAIL\b.*$/m;

// Did this refused push fail on a server error, rather than on a check, a rule or the branch's history?
export function transientPush(out) {
  const s = String(out ?? '');
  return !HOOK_FAILED.test(s) && s.split('\n').some((l) => GIT_5XX.some((re) => re.test(l)));
}

// A pre-push hook that could not run its checks, rather than one a check failed: what it lacked, as
// `turbo` (command not found), `DATABASE_URL` (environment variable not set) or `node_modules`
// (packages not installed), or null. A shell names a
// missing command in one of three forms: bash `turbo: command not found`, dash `sh: 1: turbo: not
// found`, zsh `zsh: command not found: turbo`.
const NOT_FOUND = [
  /^\s*(?:\S+: )*(?:line \d+: )?([^\s:]+): command not found\s*$/m,
  /^\s*\S+: \d+: ([^\s:]+): not found\s*$/m,
  /^\s*\S+: command not found: (\S+)\s*$/m,
];
// pnpm's warning before it runs a script whose packages were never installed. It comes before every
// script there, a check that ran and failed on the code included, so on its own it proves nothing:
// it is an environment failure only beside node's own error for a package it could not load. A path
// node could not load ('./x', '/abs/x.js', 'file:…') is the code's own missing file: a failing check.
const NO_PACKAGES = /\bnode_modules missing\b/;
const NOT_LOADED = /\bCannot find (?:module|package) '([^']+)'/g;
const isPackage = (spec) => !/^(?:\.{1,2}(?:[/\\]|$)|[/\\]|[A-Za-z]:[/\\]|file:)/.test(spec);
const packageNotLoaded = (s) => [...s.matchAll(NOT_LOADED)].some((m) => isPackage(m[1]));
// An environment variable the hook's check needs and the worktree's env files do not set: Prisma's
// forms for one unset and one blank (a base worktree's §4 Database URL variables are blanked), and a
// shell's `set -u`.
const NO_ENV_VAR = [
  /\bCannot resolve environment variable: ([A-Za-z_][A-Za-z0-9_]*)/,
  /\bEnvironment variable not found: ([A-Za-z_][A-Za-z0-9_]*)/,
  /\benvironment variable `([A-Za-z_][A-Za-z0-9_]*)` resolved to an empty string/i,
  /^\s*(?:\S+: )*(?:line \d+: )?([A-Za-z_][A-Za-z0-9_]*): (?:unbound variable|parameter not set)\s*$/m,
];
export function hookEnvFailure(out) {
  const s = String(out ?? '');
  if (!HOOK_FAILED.test(s)) return null;
  for (const re of NOT_FOUND) {
    const m = re.exec(s);
    if (m) return `\`${m[1]}\` (command not found)`;
  }
  for (const re of NO_ENV_VAR) {
    const m = re.exec(s);
    if (m) return `\`${m[1]}\` (environment variable not set)`;
  }
  return NO_PACKAGES.test(s) && packageNotLoaded(s) ? '`node_modules` (packages not installed)' : null;
}

// The line a refused push is quoted by: a hook's FAIL line where its check failed, which names the
// check, and otherwise git's or the remote's first line.
export function refusalLine(out) {
  const s = String(out ?? '').replace(/^To .*$/m, '');
  const failed = HOOK_FAILED.exec(s)?.[0];
  const env = hookEnvFailure(s);
  if (env) return `the pre-push hook could not run its checks here: ${env}, an environment failure, not a failing check (${failed.trim()})`;
  return (failed ?? s.split('\n').map((l) => l.trim()).find(Boolean) ?? '').trim();
}

// A push the repository's own rules refused: a ruleset (GH013), the size limit (GH001), branch
// protection or another pre-receive check. No retry gets one through, so the worker parks once
// with the remote's message and each file it names. → { reason, lines, files } or null. `reason` is
// git's bracketed one; `lines` the remote's own, its `remote:` and `error:` prefixes and trace ids cut.
const RULE_REJECTED = /^\s*! \[remote rejected\] \S+ -> \S+ \(([^)]*(?:hook declined|rule|declined)[^)]*)\)\s*$/i;
const REMOTE = /^remote:(?: (.*))?$/;
const BIG_FILE = /^File (\S+) is [\d.]+ [KMG]B; this exceeds/;
const PATH_FIELD = /^(?:-\s*)?path: (\S+?)(?::\d+)?$/i;
const VIOLATIONS = /^Found \d+ (?:violations?|paths?|files?):?$/i;
export function ruleRefusal(out) {
  const s = String(out ?? '');
  if (HOOK_FAILED.test(s) || transientPush(s)) return null;
  const all = s.split('\n');
  const reason = all.map((l) => RULE_REJECTED.exec(l)?.[1]).find(Boolean);
  if (!reason) return null;
  const said = all.map((l) => REMOTE.exec(l)).filter(Boolean).map((m) => m[1] ?? '');
  const lines = said.map((l) => l.trim().replace(/^error: /, '')).filter((l) => l && !/^Trace: /.test(l));
  const files = [];
  const add = (f) => { if (f && !files.includes(f)) files.push(f); };
  let listing = false;
  for (const raw of said) {
    const l = raw.trim().replace(/^error: /, '');
    const big = BIG_FILE.exec(l)?.[1] ?? PATH_FIELD.exec(l)?.[1];
    if (big) { add(big); continue; }
    if (VIOLATIONS.test(l)) { listing = true; continue; }
    // A rule's list: its indented entries, up to the next rule (`- …`) or an unindented line.
    if (listing && l && (!/^\s/.test(raw) || l.startsWith('- '))) listing = false;
    if (listing && l) add(l.split(/\s+/)[0]);
  }
  return { reason, lines: lines.length ? lines : [reason], files };
}

// The park a rule refusal records: the remote's message, then each file it names. Its lead is how the
// pass knows the park (ruleParked): a push it must not make again, whatever the remote's lines say.
const RULE_PARK_LEAD = "the repository's rules turned down the push of";
export function ruleParkLine(refusal, branch) {
  const files = refusal.files.length ? `; file${refusal.files.length > 1 ? 's' : ''}: ${refusal.files.join(', ')}` : '';
  return `AUTOPILOT_PARK: ${RULE_PARK_LEAD} ${branch}, so it was not retried: ${refusal.lines.join(' / ')}${files}`;
}
export const ruleParked = (question) => String(question ?? '').replace(/’/g, "'").toLowerCase().includes(RULE_PARK_LEAD);
export const RULE_EXIT = 77;

// A push that never got an answer: no network, or a remote that could not be reached. A 4xx is an
// answer, and so is git's "Could not read from remote", which also follows a revoked SSH key.
const UNREACHED = /^(?:ssh: |fatal: (?:unable to access (?!.*The requested URL returned error)|the remote end hung up))/m;
const HTTP_4XX = /RPC failed; HTTP 4\d\d\b/;
export function unreachedPush(out) {
  const s = String(out ?? '');
  return !HOOK_FAILED.test(s) && !HTTP_4XX.test(s) && UNREACHED.test(s);
}

const PINNED = /^--force-with-lease=([^:]+):([0-9a-f]{40})$/;

// {more, push} from the CLI's arguments, or null for any other shape: this runs only the pushes a
// worker's settings allow.
export function parseArgs(argv) {
  const a = [...argv];
  const more = a[0] === '--more';
  if (more) a.shift();
  const flag = ['-u', '--set-upstream', '--force-with-lease'].includes(a[0]) || PINNED.test(a[0] ?? '') ? [a.shift()] : [];
  if (a.length !== 2 || a[0] !== 'origin' || !a[1] || a[1].startsWith('-') || a[1].startsWith('+')) return null;
  const pinned = PINNED.exec(flag[0] ?? '');
  if (pinned && pinned[1] !== a[1]) return null;
  return { more, push: ['push', ...flag, ...a] };
}

// The condition a park on this push records. A lease push names the SHA it may overwrite, since a
// pass makes the push long after, when origin's tracking ref may have moved onto someone else's commit.
function parkCond(push, git) {
  const branch = push.at(-1);
  const lease = push[1] === '--force-with-lease'
    ? git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]).out.trim()
    : PINNED.exec(push[1])?.[2];
  return describeCond({ kind: 'push-ok', branch, ...(/^[0-9a-f]{40}$/.test(lease ?? '') ? { lease } : {}) });
}

// git(args) → {status, out}; sleep(ms), now() and say(line) as the CLI gives them. → the exit code.
// slot.take() → { id, renewed, expires } of the preview-build lease taken, or renewed where its label
// already held it (none where there is nothing to take), { busy } naming who holds it, or { why } it
// could not be read; slot.give(id, expires) releases one unless another taker renewed it since, and
// slot.keep(id) renews it for the build. gate.before() runs once the slot is settled and before the
// first try (the local gate attestation), gate.after() once the tries end; neither may throw.
// The label this push's slot takes (desk-env previewLabel), naming the repo: the lease store is the
// machine's, so two repos' branches of one name never hand each other a slot.
export const slotLabel = (branch, repo = '', pr = null) => previewLabel(repo, { pr, branch });
// The exit-76 wait holds the slot under the push's label with this after it, so the push that follows
// swaps it for a unit of its own, which it gives back if it fails, rather than renewing it as a build's.
export const WAIT_SUFFIX = ' (wait)';
export async function pushWithRetry({ more, push }, { git, sleep, now, say, slot = null, gate = null }) {
  const waits = more ? MORE_WAITS : FIRST_WAITS;
  const began = now();
  const held = slot ? slot.take() : {};
  if (held.busy) {
    say(`push-retry: the preview-build slot is taken (${held.busy}), so nothing was pushed. Run this in a call of its own, with the same ten-minute timeout: desk-env preview-slot --wait ${SLOT_WAIT_S} '${held.label ?? slotLabel(push.at(-1))}${WAIT_SUFFIX}'. It waits for that build and holds the slot for this push; then run this same push again: node ${process.argv[1]} ${push.slice(1).join(' ')}. If the wait exits 75 (still taken), run it again.`);
    return SLOT_BUSY_EXIT;
  }
  if (held.why) say(`push-retry: ${held.why}: pushing anyway`);
  const gated = gate ? await gate.before() : null;
  const code = await tryPush({ more, push, waits, began }, { git, sleep, now, say });
  if (gate) gate.after(gated);
  if (held.id && code === 0) slot.keep(held.id);
  else if (held.id && !held.renewed) slot.give(held.id, held.expires);
  return code;
}
async function tryPush({ more, push, waits, began }, { git, sleep, now, say }) {
  for (let tries = 1; ; tries += 1) {
    const tried = now();
    const r = git(push);
    if (r.status === 0) return 0;
    if (!transientPush(r.out)) {
      if (hookEnvFailure(r.out)) say(`push-retry: ${refusalLine(r.out)}`);
      const rule = ruleRefusal(r.out);
      if (rule) {
        say(`push-retry: the repository's rules turned this push down (${rule.reason}). No retry gets it through: fix the file or the rule. Park once, with:`);
        say(ruleParkLine(rule, push.at(-1)));
        return RULE_EXIT;
      }
      return r.status || 1;
    }
    const secs = waits[tries - 1];
    const spent = Math.round((now() - began) / 1000);
    const last = Math.round((now() - tried) / 1000);
    if (secs == null || spent + secs + last > RUN_LIMIT_S) {
      // A first run cut short by slow tries waits out its limit, so the --more run's first try is
      // past ten minutes however long a try takes. Its waits may not fit: only a wait here can.
      const rest = !more && secs != null ? Math.max(0, RUN_LIMIT_S - spent) : 0;
      if (rest) {
        say(`push-retry: GitHub answered 5xx on try ${tries}, and another try would not fit this run: waiting ${rest}s before it ends`);
        await sleep(rest * 1000);
      }
      const again = ['node', process.argv[1], '--more', ...push.slice(1)].join(' ');
      say(more
        ? `push-retry: GitHub still answers 5xx after ${tries} tries in ${spent}s. Park with AUTOPILOT_PARK_CLEARS_WHEN: ${parkCond(push, git)}`
        : `push-retry: GitHub still answers 5xx after ${tries} tries in ${spent + rest}s. Run this next, with the same ten-minute timeout: ${again}`);
      return TRANSIENT_EXIT;
    }
    say(`push-retry: GitHub answered 5xx on try ${tries}, trying again in ${secs}s`);
    await sleep(secs * 1000);
  }
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error('usage: push-retry.mjs [--slot <lease id>|none] [--more] [-u | --set-upstream | --force-with-lease[=<branch>:<sha>]] origin <branch>');
    process.exit(2);
  }
  const git = (a) => {
    const r = spawnSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    process.stdout.write(r.stdout ?? '');
    process.stderr.write(r.stderr ?? '');
    return { status: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const deskEnv = (a) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'desk-env-cli.mjs'), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const branch = args.push.at(-1);
  const repo = /^GH_REPO='([^']*)'/m.exec(deskEnv(['where']).stdout ?? '')?.[1] ?? '';
  // The branch's open PR, whose number its unit carries once the PR exists; none read, the branch's label.
  const gh = (cmd, a) => { const r = spawnSync(cmd, a, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] }); return r.status === 0 ? r.stdout : null; };
  const label = slotLabel(branch, repo, repo ? branchOpenPr(repo, branch, gh) : null);
  const say = (l) => console.error(l);
  const gate = { before: () => gateAttest({ branch, repo, say }), after: (r) => gateAfter(r, { say }) };
  const leases = () => (deskEnv(['lease', 'list', '--json']).stdout ?? '').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const slot = {
    take: () => {
      // The slot an exit-76 wait held for this push is swapped for the push's own unit.
      const waited = leases().find((l) => l.kind === 'preview-build' && l.label === `${label}${WAIT_SUFFIX}`);
      if (waited) deskEnv(['lease', 'release', waited.id]);
      const r = deskEnv(['preview-slot', '--wait', '0', label]);
      if (r.status === 0) {
        const id = (r.stdout ?? '').split('\n').find((l) => /^L-\w+$/.test(l.trim()))?.trim() ?? null;
        return { id, renewed: /^renewed /m.test(r.stderr ?? ''), expires: id && leases().find((l) => l.id === id)?.expires };
      }
      const said = `${r.stderr ?? ''}${r.stdout ?? ''}`.trim().split('\n').pop() || `exit ${r.status}`;
      return r.status === 3 ? { busy: said, label } : { why: `the preview-build slot was not taken (${said})` };
    },
    give: (id, expires) => { deskEnv(['lease', 'release', id, ...(expires ? ['--if-expires', expires] : [])]); },
    keep: (id) => {
      const l = leases().find((x) => x.id === id);
      if (l) deskEnv(['lease', 'renew', id, 'preview-build', l.key, '--ttl', String(l.ttl), '--no-owner']);
    },
  };
  process.exitCode = await pushWithRetry(args, { git, sleep: (ms) => wait(ms), now: Date.now, say, slot, gate });
}
