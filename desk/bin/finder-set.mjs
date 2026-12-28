#!/usr/bin/env node
// Builds a finder eval file (finder-eval.mjs, evals/finders/README.md) from this repo's merged PRs and the
// reviews desk posted on them.
//
//   node finder-set.mjs --out <evals/finders/x.json> [--prs <n>]     (default: the 200 newest merged PRs)
//
// Run it in the checkout the eval will use: every commit it records is one that checkout holds, in full. It
// reads GitHub and git, and writes only --out.
//
//   flagged  a PR with a posted desk review counting P0s or P1s, every one confirmed by refutation
//            (`unrefuted=0`) and named on its checks line at a file:line the reviewed commit holds. The first
//            such review gives the head and the known findings, each titled with what the review says of it.
//   clean    a PR no posted review found a P0 or P1 on, at its first review that finished: as many as are flagged
//   misses   a PR in review-misses.jsonl, at the head whose clean verdict was wrong, with each missed finding
//            whose text gives a P0 or P1 and a file:line that head holds
// The known list is what desk confirmed then, never every bug there was.
//
// The base is where the head left the branch it merged into, as that branch stood just before the merge. A PR
// whose commits or findings cannot be placed is left out, and named with why in the output and in the file's
// `left_out`. A PR's description is its body's first paragraph: what follows describes the PR as merged, its
// known findings fixed and its reviews clean.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { SEVERE, git as gitIn } from './finder-eval.mjs';
import { firstAt, reviewChecks, reviewFindings } from './fix-tries.mjs';
import { loginIn } from './gate.mjs';
import { readMisses } from './review-misses.mjs';
import { parseVerdict } from './undraft.mjs';

const USAGE = 'usage: finder-set.mjs --out <file.json> [--prs <n>]';
const PASS_RULE = { min_recall: 0.8, max_false_positive_share: 0.2 };

function parseArgs(argv) {
  const o = { out: null, prs: '200' };
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--out', '--prs'].includes(argv[i])) throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    o[argv[i].slice(2)] = argv[i + 1];
  }
  if (!o.out) throw new Error(`--out is required\n${USAGE}`);
  if (!/^[1-9]\d*$/.test(o.prs)) throw new Error(`--prs must be a positive whole number, not ${o.prs}`);
  return o;
}

// The full base and head of PR `p` reviewed at `sha`. Throws, saying which, where one is not in the checkout.
function commitsOf(p, sha, git) {
  const full = (ref, what) => {
    const r = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
    if (r.status !== 0) throw new Error(`${what} ${ref} is not in this checkout`);
    return r.stdout.trim();
  };
  const head = full(sha, 'its reviewed commit');
  const merge = full(p.mergeCommit?.oid, 'its merge commit');
  const base = git('merge-base', `${merge}^1`, head).stdout.trim();
  if (!base || base === head) throw new Error(`its reviewed commit ${head} has no change of its own against the branch it merged into`);
  return { base, head };
}

// The first file:line `text` names, as { file, line }, or null where `head` holds no such line.
function placeOf(text, head, git) {
  const m = /^(?:\.\/)?(.+):(\d+)$/.exec(firstAt(text) ?? '');
  if (!m) return null;
  const file = m[1], line = Number(m[2]);
  const blob = git('cat-file', 'blob', `${head}:${file}`);
  return blob.status === 0 && line >= 1 && line <= blob.stdout.replace(/\n$/, '').split('\n').length ? { file, line } : null;
}

// What a review says of one of its findings (reviewFindings), without its severity, place and markup; '' where
// it gives only those.
function claimOf({ text, claim }) {
  const at = firstAt(text), tidy = (s) => s.replace(/^(?:-\d+)?`?[\s*:·—-]*/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return tidy(text.slice(text.indexOf(at) + at.length)) || tidy(claim ?? '');
}

// One review's P0s and P1s as `known` entries, from its checks line. Throws, saying why, unless every one is
// confirmed, placed and described.
function knownOf({ verdict, body }, head, git) {
  if (verdict.unrefuted !== '0') throw new Error('its review left a finding unrefuted');
  const found = (reviewChecks(body) ?? []).filter((c) => SEVERE.includes(c.severity));
  const listed = SEVERE.map((s) => found.filter((c) => c.severity === s).length).join(' and '), counted = `${verdict.p0} and ${verdict.p1}`;
  if (listed !== counted) throw new Error(`its review counts ${counted} P0s and P1s, and its checks line lists ${listed}`);
  const said = reviewFindings(body, SEVERE);
  return found.map((c, i) => {
    const at = placeOf(c.where ?? '', head, git);
    if (!at) throw new Error(`its review's finding at ${c.where} is at no line of ${head}`);
    // Findings of one severity at one place are told apart by their order.
    const nth = found.slice(0, i).filter((x) => x.severity === c.severity && x.where === c.where).length;
    const mine = said.filter((f) => f.sev === c.severity && firstAt(f.text) === firstAt(c.where))[nth];
    const title = mine ? claimOf(mine) : '';
    if (!title) throw new Error(`its review does not say what its finding at ${c.where} is`);
    return { id: `k${i + 1}`, severity: c.severity, ...at, title };
  });
}

const intro = (body) => String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/^#{1,6}\s/m)[0].trim().split(/\r?\n\s*\n/)[0];
const entry = (p, commits, known, more = {}) => ({ id: `pr-${p.number}`, pr: p.number, title: p.title, description: intro(p.body), ...commits, ...more, known });
const severe = (v) => Number(v.p0) + Number(v.p1);

// The eval file's PRs from merged PRs `prs` (gh's JSON, newest first) and review-misses entries `misses`.
//   -> { prs: [entry], leftOut: [{ pr, why }] }
function buildSet(prs, misses, { git, logins }) {
  const flagged = [], candidates = [], clean = [], missed = [], leftOut = [];
  const missing = misses.filter((e) => e.misses?.length);
  const tried = (list, pr, make) => { try { list.push(make()); return null; } catch (e) { return { pr, why: e.message }; } };
  for (const p of prs) {
    const reviews = p.reviews.filter((r) => loginIn(r.author?.login, logins)).map((r) => ({ verdict: parseVerdict(r.body), body: r.body })).filter((r) => r.verdict);
    const found = reviews.filter((r) => severe(r.verdict) > 0);
    const done = reviews.find((r) => r.verdict.partial === '0' && r.verdict.unrefuted === '0');
    if (!found.length) { if (done && !missing.some((e) => Number(e.pr) === p.number)) candidates.push([p, done]); continue; }
    let why = null;
    for (const r of found) {
      const failed = tried(flagged, p.number, () => { const at = commitsOf(p, r.verdict.sha, git); return entry(p, at, knownOf(r, at.head, git)); });
      if (!failed) { why = null; break; }
      why ??= failed;
    }
    if (why) leftOut.push(why);
  }
  for (const [p, r] of candidates) {
    if (clean.length === flagged.length) break;
    const why = tried(clean, p.number, () => entry(p, commitsOf(p, r.verdict.sha, git), []));
    if (why) leftOut.push(why);
  }
  for (const e of missing) {
    const why = tried(missed, Number(e.pr), () => {
      const p = prs.find((x) => x.number === Number(e.pr));
      if (!p) throw new Error('its review missed a finding, and it is not among the merged PRs read');
      const at = commitsOf(p, e.misses[0].head, git);
      const known = e.misses.filter((m) => m.head === e.misses[0].head).flatMap((m) => {
        const severity = /\bP[01]\b/.exec(m.text)?.[0], place = severity && placeOf(m.text, at.head, git);
        return place ? [{ severity, ...place, title: m.text.replace(/\s+/g, ' ').trim() }] : [];
      }).map((k, i) => ({ id: `m${i + 1}`, ...k }));
      if (!known.length) throw new Error('none of the findings its review missed gives a P0 or P1 and a line at its head');
      return { ...entry(p, at, known, { slice: 'misses' }), id: `pr-${p.number}-miss` };
    });
    if (why) leftOut.push(why);
  }
  return { prs: [...flagged, ...clean, ...missed], leftOut };
}

// The eval file's text, one PR a line, so a rebuilt set diffs by PR.
const render = ({ prs, leftOut }, seed) => {
  const rows = (list) => (list.length ? `[\n${list.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
  return `{\n  "pass_rule": ${JSON.stringify(PASS_RULE)},\n  "seed": ${JSON.stringify(seed)},\n  "left_out": ${rows(leftOut)},\n  "prs": ${rows(prs)}\n}\n`;
};

function main(argv) {
  const o = parseArgs(argv);
  const repo = E.ghRepo(), logins = E.verdictLogins();
  if (!logins) throw new Error('config §1 GitHub handle is not set, so no review can be told to be desk\'s');
  const r = spawnSync('gh', ['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', o.prs, '--json', 'number,title,body,mergeCommit,reviews'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`could not read ${repo}'s merged PRs: ${r.error?.message ?? r.stderr.trim()}`);
  const set = buildSet(JSON.parse(r.stdout), readMisses(E.repoStateOf(E.stateDir())), { git: (...a) => gitIn(process.cwd(), ...a), logins });
  for (const l of set.leftOut) console.log(`left out: #${l.pr}: ${l.why}`);
  const n = (f) => set.prs.filter(f).length;
  const flagged = n((p) => p.known.length && !p.slice), clean = n((p) => !p.known.length);
  if (!flagged || !clean) throw new Error(`nothing written: a set needs a PR with a known P0 or P1 and a clean one (found ${flagged} and ${clean})`);
  writeFileSync(o.out, render(set, basename(o.out, '.json')));
  console.log(`${o.out}: ${flagged} PRs with a known P0 or P1, ${clean} clean, ${n((p) => p.slice)} in the misses slice, ${set.leftOut.length} left out`);
}

if (isMain(import.meta.url, process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (e) {
    console.error(`finder-set: ${e.message}`);
    process.exit(2);
  }
}
