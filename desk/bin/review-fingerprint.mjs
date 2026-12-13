#!/usr/bin/env node
// What one review round is about to read, fingerprinted as the round starts, so a round that re-reads
// exactly what an earlier round on its PR read can be counted (duplicate-rounds.mjs). It only records:
// nothing decides whether to review from it.
//
//   node review-fingerprint.mjs --results <results file> --base <base branch> --seats <role,role,...>
//                               [--pr <n>] [--ticket <KEY>] [--since <sha>]
//
// Run in the reviewed tree, before any seat is dispatched. It writes the fingerprint beside the round's
// results file, as desk-review-results-<run>.fingerprint.json, which verdict.mjs --findings puts on the
// round's AUTOPILOT_FINDINGS line and the pass records on the round's row (findings.mjs, which holds the
// version, the hash and its check). The inputs, each kept beside the hash:
//
//   head, base, base_sha   the reviewed commit, the base's name and origin/<base>'s commit
//   since                  the commit the round's range starts at: --since, a later round's from
//                          review-range.mjs, else the merge base with the base, the whole branch's start
//   pr, sha, merge, review, auto, title, queued, checks
//                          the PR's state, read by the program the merge driver compares before it reuses a
//                          gate verdict (merge-driver-lib.sh PR_STATE_JQ); null with no PR.
//                          updatedAt is no part of it there or here: it moves with every posted review
//   body                   the PR's description, which every seat reads as its intent, hashed; null with no PR
//   ticket                 the ticket's summary and description, hashed; null with no ticket
//   seats                  the roles dispatched, sorted
//   rubric                 the review instructions, hashed: desk-review's SKILL.md and references, the
//                          review bar at the reviewed commit and the repo's learned bar
//
// An input that should be there and cannot be read leaves no fingerprint, never a null: exit 1 saying
// why, and the round counts as unknown. Exit 2 on a usage error.
import { existsSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { fingerprintOf } from './findings.mjs';
import { inputsHash } from './not-now.mjs';
import { learnedPath } from './review-misses.mjs';
import { ticketText } from './triage-inputs.mjs';

const textHash = (text) => inputsHash({ text });

const ran = (cmd, args, input) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 60_000, input });
  if (r.status === 0) return r.stdout;
  throw new Error(`${cmd} ${args.slice(0, 2).join(' ')}: ${String(r.stderr ?? '').trim().split('\n').pop() || r.error?.message || `exited ${r.status}`}`); // cut-ok: a list
};

// `script` run with merge-driver-lib.sh sourced, whose own state fields and state program are used here.
const withLib = (script, input) => ran('bash', ['-c', `. "$0" && ${script}`, join(dirname(fileURLToPath(import.meta.url)), 'merge-driver-lib.sh')], input);
// A PR (gh's --json shape) as merge-driver.sh pr_state keys it, its check list hashed.
function prState(p) {
  const { checks, ...rest } = JSON.parse(withLib('jq -c "$PR_STATE_JQ pr_state"', JSON.stringify(p)));
  return { ...rest, checks: inputsHash({ list: checks }) };
}
const NO_PR = { sha: null, merge: null, review: null, auto: null, title: null, queued: null, checks: null };

// The round's inputs. `view` is the PR as gh gives it, or null with none open; `ticket` the ticket's text,
// or null with none; `rubric` the review instructions as [name, text] pairs.
export function roundInputs({ head, base, baseSha, since, view = null, ticket = null, seats, rubric }) {
  return {
    ...(view ? prState(view) : { ...NO_PR, base }), pr: view?.number ?? null, body: view ? textHash(view.body) : null, head, base_sha: baseSha, since,
    ticket: ticket == null ? null : textHash(ticket), seats: [...new Set(seats)].sort(), rubric: inputsHash(Object.fromEntries(rubric)),
  };
}

// The fingerprint's file for a round's results file, or null for a file not named as one.
export function fingerprintFile(results) {
  const m = /^(desk-review-results-[A-Za-z0-9-]+)\.json$/.exec(basename(String(results ?? '')));
  return m ? join(dirname(results), `${m[1]}.fingerprint.json`) : null;
}

// The instructions a round reads, as [name, text] pairs. The bar is the one at the reviewed commit; a
// repo that has none there is reviewed against desk-review's own, which its references already hold.
function rubricNow(head) {
  const skill = join(E.skillsDir(), 'desk-review');
  const files = ['SKILL.md', ...readdirSync(join(skill, 'references')).filter((f) => f.endsWith('.md')).map((f) => `references/${f}`)];
  const out = files.map((f) => [f, readFileSync(join(skill, f), 'utf8')]);
  const bar = E.barPaths(String(E.configValue('review-bar') ?? '').trim()).find((p) => ran('git', ['ls-tree', '--full-tree', '--name-only', head, '--', p]).trim());
  if (bar) out.push(['bar', ran('git', ['show', `${head}:${bar}`])]);
  const learned = learnedPath(E.repoStateOf(E.stateDir()));
  if (existsSync(learned)) out.push(['learned', readFileSync(learned, 'utf8')]);
  return out;
}

function ticketNow(key) {
  // A key that is no ticket's (a red base's repair, a blind audit) has no text for the round to read.
  const kind = key ? E.ticketKind(key) : { ok: false };
  if (!kind.ok || ['base', 'base-red', 'audit'].includes(kind.kind)) return null;
  const { text, why } = ticketText(key);
  if (why) throw new Error(`ticket ${key}: ${why}`);
  return text;
}

function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? '' : null; };
  const out = fingerprintFile(opt('--results'));
  const base = opt('--base');
  const seats = (opt('--seats') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const pr = opt('--pr');
  if (!out || !base || !seats.length || (pr != null && !/^[1-9]\d*$/.test(pr))) {
    console.error('usage: review-fingerprint.mjs --results <desk-review-results-<run>.json> --base <base branch> --seats <role,role,...> [--pr <n>] [--ticket <KEY>] [--since <sha>]');
    return 2;
  }
  const started = new Date().toISOString();
  try {
    const head = ran('git', ['rev-parse', 'HEAD']).trim();
    const commit = (ref) => ran('git', ['rev-parse', '--verify', `${ref}^{commit}`]).trim();
    const baseSha = commit(`origin/${base}`);
    const from = opt('--since');
    const since = from == null ? ran('git', ['merge-base', baseSha, head]).trim() : commit(from);
    const fields = () => withLib('echo "$PR_STATE_FIELDS"').trim().split(',').filter((f) => f !== 'updatedAt');
    const view = pr == null ? null : JSON.parse(ran('gh', ['pr', 'view', pr, '--repo', E.ghRepo(), '--json', ['number', 'title', 'body', 'baseRefName', ...fields()].join(',')]));
    const f = fingerprintOf(roundInputs({ head, base, baseSha, since, view, ticket: ticketNow(opt('--ticket')), seats, rubric: rubricNow(head) }), started);
    writeFileSync(out, `${JSON.stringify(f)}\n`);
    console.log(`fingerprint v${f.v} ${f.hash} written to ${out}`);
    return 0;
  } catch (e) {
    // One left by an earlier try of this run would speak for inputs this one could not read.
    try { unlinkSync(out); } catch { /* none there */ }
    console.error(`review-fingerprint: no fingerprint for this round (${String(e?.message ?? e).split('\n')[0]})`);
    return 1;
  }
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) process.exitCode = main(process.argv.slice(2));
