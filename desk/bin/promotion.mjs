// The daily promotion window: going to production is asked once a day, in the last check-in slot,
// as one question per repo covering everything merged to the default branch since config §4
// "Promotion ref", with a staging-check page listing what each PR leaves a person to look at. A
// merged fix for a production breakage is asked at once (urgentPromotion). A "go" on that question is
// recorded in the batch notes, and the repo's own promotion steps are the person's.
// With config §4 "Promotion: standing item" on, a repo has one standing item instead, answerable any
// time, whose go runs §4 Promotion command for exactly the commit it showed (standingPromotion, goPromote).
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as E from './desk-env.mjs';
import { execGit } from './remote-git.mjs';
import { parseCommandItem } from './config-schema.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { firstLine } from './ship-times.mjs';
import { prodTake } from './merge-lease.mjs';
import { release as releaseLease } from './leases.mjs';
import { END as DESK_PR_END } from './pr-body.mjs';

// The prod lease a promotion holds while §4 Promotion command runs: the prod-deploy class, refused at
// `no` (a `yes` config refuses reads as `no`), and the person's go is its approval. The command runs
// synchronously, so the lease is taken for an hour rather than renewed. -> { ok, release } or { ok: false, why }.
const PROMOTE_LEASE_S = 3600;
export function prodHold({ slug, repo, by }) {
  let r;
  try {
    // The promoted repo's own row (`slug`), never the config of the session that answered the go.
    const answer = slug ? E.repoStandingAnswer(slug, 'prod-deploy') : E.standingAnswer('prod-deploy');
    r = prodTake({ cls: 'prod-deploy', answer, approved: true, worker: false,
      repo, by, pid: process.pid, ttl: PROMOTE_LEASE_S, wait: 0, env: E });
  } catch (e) { return { ok: false, why: e.message }; }
  if (r.code !== 0 || !r.lease) return { ok: false, why: r.why };
  return { ok: true, release: () => { try { releaseLease(r.lease, process.pid, { env: E }); } catch { /* it lapses at its TTL */ } } };
}

// A PR title or body line that starts this way is a fix for a live production breakage.
export const PRODUCTION_BROKEN = /^\s*production broken\b/i;
const FULL_SHA = /^[0-9a-f]{40}$/;

// The check-in slot that carries the promotion question: the day's last.
export const promotionSlot = (times, slotId) => !!slotId && slotId.slice(11) === [...times].sort().at(-1);

// The §4 row, as desk-env reads it (null when unset): {ref} or {why} when there is nothing to promote
// from. A remote branch must be a production branch by desk's one test of that.
export function promotionRef(raw) {
  if (raw == null) return { why: 'config §4 "Promotion ref" is unset' };
  if (E.isNone(raw)) return { why: 'config §4 "Promotion ref" is none' };
  const ref = String(raw).trim();
  const branch = /^origin\/(.+)$/.exec(ref)?.[1];
  if (branch && !E.PRODUCTION_BRANCH.test(branch)) return { why: `config §4 "Promotion ref" \`${ref}\` is not a production branch (production, prod or release)` };
  return { ref };
}

// `git log --first-parent --format=%H%x09%s` lines, oldest first, as {prs, loose}: the PR numbers
// merged (a merge commit reads "Merge pull request #N from …", a squash "<title> (#N)") and every
// commit naming no PR, as a rebase merge or a direct push lands.
export function rangeCommits(log) {
  const prs = [];
  const loose = [];
  for (const line of String(log ?? '').split('\n').filter(Boolean).reverse()) {
    const [sha, ...rest] = line.split('\t');
    const subject = rest.join('\t');
    const n = /^Merge pull request #(\d+)\b/.exec(subject)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subject)?.[1];
    if (!n) loose.push({ sha, subject });
    else if (!prs.includes(Number(n))) prs.push(Number(n));
  }
  return { prs, loose };
}

// What a PR body's Testing section leaves to a person: its unchecked task items (desk-pr).
export function personSteps(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const from = lines.findIndex((l) => /^#{2,3}\s+Testing\b/i.test(l.trim()));
  if (from < 0) return [];
  const steps = [];
  for (const l of lines.slice(from + 1)) {
    if (/^#{1,3}\s/.test(l.trim()) || l.trim() === DESK_PR_END) break;
    const m = /^\s*[-*]\s+\[ \]\s+(.+)$/.exec(l);
    if (m) steps.push(m[1].trim());
  }
  return steps;
}

export const isProductionBroken = (pr) => [pr.title, ...String(pr.body ?? '').split(/\r?\n/)].some((l) => PRODUCTION_BROKEN.test(l ?? ''));

// The staging-check page, as markdown. A PR whose body could not be read is never filed under
// "Nothing to look at": nobody knows what it leaves.
export function renderStagingPage({ slug, ref, range, prs, loose = [], staging }) {
  const where = staging?.length && !E.isNone(staging) ? staging : null;
  const tag = (p) => (p.broken ? ' (production broken)' : '');
  const link = (p) => `[#${p.number} ${p.title}](${p.url})`;
  const look = prs.filter((p) => !p.unread && p.steps.length);
  const nothing = prs.filter((p) => !p.unread && !p.steps.length);
  const unread = prs.filter((p) => p.unread);
  const lines = [`# Staging check: ${slug}`, '',
    `${prs.length} PR(s)${loose.length ? ` and ${loose.length} commit(s) with no PR` : ''} merged since \`${ref}\`, \`${range.from.slice(0, 7)}..${range.to.slice(0, 7)}\`. ` + // cut-ok: a sha
    `Check them on ${where ? where.map((s) => `\`${s}\``).join(', ') : 'staging (config §4 "Staging" is unset)'}.`, ''];
  if (look.length) {
    lines.push('## To look at', '');
    for (const p of look) {
      lines.push(`### ${link(p)}${tag(p)}`, '');
      for (const s of p.steps) lines.push(`- [ ] ${s}`);
      lines.push('');
    }
  }
  if (unread.length) {
    lines.push('## Not read', '', 'Their PR bodies could not be read: check each one\'s Testing section by hand.', '');
    for (const p of unread) lines.push(`- [ ] ${link(p)}`);
    lines.push('');
  }
  if (loose.length) {
    lines.push('## Commits with no PR', '');
    for (const c of loose) lines.push(`- [ ] \`${c.sha.slice(0, 7)}\` ${c.subject}`);
    lines.push('');
  }
  if (nothing.length) {
    lines.push('## Nothing to look at', '', 'Their Testing sections leave no steps to a person.', '');
    for (const p of nothing) lines.push(`- ${link(p)}${tag(p)}`);
    lines.push('');
  }
  return lines.join('\n');
}

const run = (cmd, args) => execGit(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The range from the Promotion ref to the default branch, fetched first: {ref, from, to, log, fetched},
// or {why} when the ref is unset or either end does not resolve.
function readRange({ root, def, ref: raw, exec }) {
  const r = promotionRef(raw);
  if (r.why) return { why: r.why };
  const git = (...a) => exec('git', ['-C', root, ...a]);
  let fetched = true;
  try { git('fetch', '-q', 'origin'); } catch { fetched = false; }
  let from, to, log;
  try {
    from = git('rev-parse', '--verify', `${r.ref}^{commit}`);
    to = git('rev-parse', '--verify', `origin/${def}^{commit}`);
    log = git('log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`);
  } catch (e) {
    return { why: `config §4 "Promotion ref" \`${r.ref}\` or \`origin/${def}\` does not resolve in ${root}: ${firstLine(e)}` };
  }
  if (!FULL_SHA.test(from) || !FULL_SHA.test(to)) return { why: `could not read the range ${r.ref}..origin/${def} in ${root}` };
  return { ref: r.ref, from, to, log, fetched };
}

// One repo's promotion: {why} when it has no Promotion ref or the range cannot be read, {empty: true}
// when nothing landed since it, else {range, prs, loose, fetched, page}. `exec` runs git and gh. A pass
// gives `kept(repo, args, read)` (pass.mjs keptBody), which answers a PR's view from an earlier pass's read
// while the PR is unchanged, and else from `read(args)`.
export function promotionFor({ slug, root, ghRepo, def, ref: raw, staging, exec = run, kept = (_repo, args, read) => read(args) }) {
  const rr = readRange({ root, def, ref: raw, exec });
  if (rr.why) return { why: rr.why };
  const r = { ref: rr.ref };
  const { from, to, log, fetched } = rr;
  const c = rangeCommits(log);
  if (!c.prs.length && !c.loose.length) return { empty: true };
  const prs = c.prs.map((n) => {
    let v = null;
    try { v = JSON.parse(kept(ghRepo, ['pr', 'view', String(n), '--repo', ghRepo, '--json', 'number,title,url,body'], (args) => exec('gh', args))); } catch { /* listed as not read */ }
    if (!v?.url) return { number: n, title: '(not read)', url: `https://github.com/${ghRepo}/pull/${n}`, steps: [], broken: false, unread: true };
    return { number: n, title: v.title, url: v.url, steps: personSteps(v.body), broken: isProductionBroken(v), unread: false };
  });
  const range = { from, to };
  return { range, prs, loose: c.loose, fetched, page: renderStagingPage({ slug, ref: r.ref, range, prs, loose: c.loose, staging }) };
}

// A repo's promotion inputs from its own config, for the digest, which reads every repo's.
export function promotionInputs(slug) {
  const v = (id) => E.repoConfigValue(slug, id);
  return { slug, root: E.repoDirs(slug).root, ghRepo: v('gh-repo'), def: v('default-branch') ?? 'main', ref: v('promotion-ref'), staging: E.repoConfigValues(slug, 'staging') };
}

const stateFile = (state) => join(state, 'promotion.json');
export const readPromotionState = (state) => { try { return JSON.parse(readFileSync(stateFile(state), 'utf8')); } catch { return {}; } };
// Under a lock and written whole, as the pass and a person's go both write it. `change` is the fields to
// set, or a function of the state as read under the lock that returns them.
const updatePromotionState = (state, change) => {
  mkdirSync(state, { recursive: true });
  return withDirLock(join(state, 'promotion.lock'), () => {
    const s = readPromotionState(state);
    writeJsonAtomic(stateFile(state), { ...s, ...(typeof change === 'function' ? change(s) : change) });
  });
};

// Writes a promotion's page beside the digest's and returns its question.
export function promotionQuestion({ slug, p, dir, name }) {
  const page = join(dir, `${name}-${slug}-staging.md`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(page, p.page);
  const range = `${p.range.from.slice(0, 12)}..${p.range.to.slice(0, 12)}`; // cut-ok: a sha
  return { key: `promotion:${slug}:${p.range.to}`, range, page, count: p.prs.length + p.loose.length };
}

// The range a question offered, so a "go" given with short SHAs is written out in full. The evening
// question covers any urgent one still carried, so that one stops being pushed.
export const recordOffered = (state, range) => updatePromotionState(state, { offered: range, urgent_push: null });

// A "go" for a range: recorded in the batch notes. Promoting is the repo's own process, run by the
// person as today.
export function approve({ slug, state, range, by, now = new Date() }) {
  const m = /^([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})$/.exec(String(range ?? ''));
  if (!m) return { ok: false, why: `'${range}' is not a <from>..<to> commit range` };
  const offered = readPromotionState(state).offered;
  const to = offered?.to?.startsWith(m[2]) ? offered.to : m[2];
  const from = offered?.from?.startsWith(m[1]) ? offered.from : m[1];
  appendFileSync(join(state, 'batch-notes.md'), `- [promotion] ${now.toISOString()} ${by} approved promoting ${slug} \`${from}..${to}\` to production. Run this repo's own promotion steps; skills never deploy production.\n`);
  updatePromotionState(state, { urgent_push: null });
  return { ok: true, from, to };
}

// Pushed between check-ins: the promotion question for a range holding a merged production-broken
// fix. The range is read only when `merged` (the batch's merged PR numbers) holds one no pass has
// read, so a quiet pass makes no network call. A PR is read once its body was read, or once a fetched
// range does not hold it (it merged into a batch base); anything else is read again next pass. The
// push is carried on every pass until the evening question or a "go", as the digest's is, so a
// notification that failed goes out again. Returns {push, page} or null.
export function urgentPromotion({ inputs, state, dir, merged = [], now = new Date(), exec = run, kept }) {
  if (promotionRef(inputs.ref).why) return null;
  const s = readPromotionState(state);
  const carried = s.urgent_push ? { push: s.urgent_push, page: null } : null;
  const read = s.seen ?? [];
  const unread = merged.filter((n) => !read.includes(n));
  if (!unread.length) return carried;
  const p = promotionFor({ ...inputs, exec, kept });
  if (p.why) return carried;
  const prs = p.prs ?? [];
  const inRange = new Set(prs.filter((x) => !x.unread).map((x) => x.number));
  const notInRange = (n) => !prs.some((x) => x.number === n);
  updatePromotionState(state, { seen: [...read, ...unread.filter((n) => inRange.has(n) || (p.fetched && notInRange(n)))] });
  const pushed = s.urgent ?? [];
  const fresh = prs.filter((x) => x.broken && !pushed.includes(x.number));
  if (!fresh.length) return carried;
  const q = promotionQuestion({ slug: inputs.slug, p, dir, name: `urgent-${now.toISOString().slice(0, 16).replace(/:/g, '')}` });
  const push = { key: `${q.key}:urgent`, text: `${inputs.slug}: production-broken fix ${fresh.map((x) => `#${x.number}`).join(', ')} merged; promote ${q.range} (${q.count} change(s)) now? ${q.page}` };
  updatePromotionState(state, { urgent: [...pushed, ...fresh.map((x) => x.number)], offered: p.range, urgent_push: push });
  return { push, page: q.page };
}

// ---- the standing item -----------------------------------------------------------------------------
// While config §4 "Promotion: standing item" is on, each pass of the standing batch records what one
// standing item offers (`standing` in promotion.json): the default branch's tip while it is ahead of the
// Promotion ref and green, else nothing. A "go" on it records the repo, the SHA it showed, the target
// (the Promotion ref), who and when (`approvals`), then runs §4 Promotion command for exactly that SHA
// and target. A go is used once and only for its own target. Its SHA must still be on the default
// branch and green when the command would run; otherwise nothing runs and `refused` says why until it is
// cleared or a later go is recorded.
export const STANDING_ROW = 'promotion-standing-item';
export const standingOn = (raw) => String(raw ?? '').trim().replace(/^`|`$/g, '').toLowerCase() === 'on';

// A check run that ends this way passes, as branch protection counts a skipped one.
const PASSED = new Set(['success', 'skipped']);

// Whether commit `sha` is green on GitHub: every latest check run on it completed and passed, its
// combined commit status (where it has any statuses) is success, and at least one check passed.
// -> {green: true} or {green: false, why}.
export function shaGreen({ ghRepo, sha, exec = run }) {
  const at = sha.slice(0, 12);
  let runs, status;
  try {
    runs = String(exec('gh', ['api', '--paginate', `repos/${ghRepo}/commits/${sha}/check-runs?filter=latest&per_page=100`, '--jq', '.check_runs[] | [.name, .status, (.conclusion // "")] | @tsv']) ?? '')
      .split('\n').filter(Boolean).map((l) => { const [name, st, conclusion] = l.split('\t'); return { name, status: st, conclusion }; });
    status = JSON.parse(exec('gh', ['api', `repos/${ghRepo}/commits/${sha}/status`, '--jq', '{state, total_count}']));
  } catch (e) {
    return { green: false, why: `the checks on ${at} could not be read: ${firstLine(e)}` };
  }
  const open = runs.filter((c) => c.status !== 'completed');
  if (open.length) return { green: false, why: `${open.map((c) => `"${c.name}"`).join(', ')} still running on ${at}` };
  const bad = runs.filter((c) => !PASSED.has(c.conclusion));
  if (bad.length) return { green: false, why: `${bad.map((c) => `"${c.name}" ${c.conclusion || 'without a conclusion'}`).join(', ')} on ${at}` };
  const statuses = Number(status?.total_count) || 0;
  if (statuses && status.state !== 'success') return { green: false, why: `its commit status is ${status.state} on ${at}` };
  if (!statuses && !runs.some((c) => c.conclusion === 'success')) return { green: false, why: `no check has passed on ${at}` };
  return { green: true };
}

// A pass's read of the standing item: writes `standing` (or null) and returns {standing, line}, `line`
// saying why there is no item where that is worth a line in the pass output.
export function standingPromotion({ inputs, state, now = new Date(), exec = run }) {
  const set = (standing, line = null) => { updatePromotionState(state, { standing }); return { standing, line }; };
  const rr = readRange({ ...inputs, exec });
  if (rr.why) return set(null, `promotion: no standing item: ${rr.why}`);
  const c = rangeCommits(rr.log);
  if (!c.prs.length && !c.loose.length) return set(null);
  const g = shaGreen({ ghRepo: inputs.ghRepo, sha: rr.to, exec });
  if (!g.green) return set(null, `promotion: no standing item while ${inputs.def} is not green: ${g.why}`);
  let oldest = null;
  try {
    const dates = String(exec('git', ['-C', inputs.root, 'log', '--first-parent', '--format=%cI', `${rr.from}..${rr.to}`]) ?? '').split('\n').filter(Boolean);
    oldest = dates.at(-1) ?? null;
  } catch { /* the item says no age */ }
  return set({ sha: rr.to, from: rr.from, target: rr.ref, prs: c.prs.length, loose: c.loose.length, oldest_at: oldest, at: now.toISOString() });
}

// The standing item's words: "Promote: 3 PRs, oldest 26 h, main 0123456789ab to origin/production".
export function standingText(s, def = 'main', now = Date.now()) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const what = [s.prs || !s.loose ? n(s.prs, 'PR', 'PRs') : null, s.loose ? n(s.loose, 'commit with no PR', 'commits with no PR') : null].filter(Boolean).join(' and ');
  const t = Date.parse(s.oldest_at ?? '');
  const age = Number.isFinite(t) ? `, oldest ${Math.max(0, Math.floor((now - t) / 3600000))} h` : '';
  return `Promote: ${what}${age}, ${def} ${s.sha.slice(0, 12)} to ${s.target}`;
}

// Whether a go for this SHA and target already ran, so its standing item is answered.
export const promotedAlready = (s, st) => (s.approvals ?? []).some((a) => a.sha === st.sha && a.target === st.target && a.promoted_at);

// Records a go: {id, repo, sha, target, by, at}, appended to `approvals`, and clears any refusal. The id
// tells apart two gos one person gave for one SHA within the same millisecond.
export function recordGo({ slug, state, sha, target, by, now = new Date() }) {
  if (!FULL_SHA.test(String(sha ?? ''))) return { ok: false, why: `'${sha}' is not a full commit SHA` };
  if (!String(target ?? '').trim()) return { ok: false, why: 'a go needs the target it promotes to' };
  const go = { id: randomUUID(), repo: slug, sha, target, by, at: now.toISOString() };
  updatePromotionState(state, (s) => ({ approvals: [...(s.approvals ?? []), go], refused: null }));
  return { ok: true, go };
}

// A command item with `{sha}` and `{target}` filled; with no `{sha}` the SHA goes last, as an argument.
// Both go in as written, so they read the same inside the command's own quotes or outside them: the SHA is
// hex, and a target with anything but letters, digits, `.`, `_`, `/` or `-` is refused. -> {dir, cmd} or {why}.
const PLAIN_TARGET = /^[A-Za-z0-9._/-]+$/;
export function promotionCommand(raw, { sha, target }) {
  if (raw == null || /^TODO\b/.test(String(raw).trim())) return { why: 'config §4 "Promotion command" is unset' };
  if (E.isNone(raw)) return { why: 'config §4 "Promotion command" is none' };
  if (!FULL_SHA.test(String(sha ?? ''))) return { why: `'${sha}' is not a full commit SHA` };
  if (!PLAIN_TARGET.test(String(target ?? ''))) return { why: `the target '${target}' holds a character a command could read as shell syntax` };
  const { dir, cmd } = parseCommandItem(raw);
  const filled = cmd.replaceAll('{sha}', sha).replaceAll('{target}', target);
  return { dir, cmd: cmd.includes('{sha}') ? filled : `${filled} ${sha}` };
}

const RUN_MS = 30 * 60 * 1000;
const runShell = (cmd, cwd) => execFileSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_MS });

// Runs one unused go for `target`: `go` where the caller names the one it recorded, else the newest.
// Its SHA must still be on the default branch and green, and the command must fill; otherwise it is
// refused, with `refused` recorded and the go spent. Only then, just before the command starts, is the
// go claimed (`started_at`) under the state's lock, so two answers never run one go twice, and the claim
// times the command itself. Nor do two gos for one SHA and target run: while another is running (claimed
// less than the command's timeout ago, and not yet ended) or has promoted it, this go is dropped
// (`dropped_at`) and nothing runs. Another target's go is never used. `now` fixes the clock (tests).
// -> {ok, sha, out} or {ok: false, why}.
const sameGo = (x) => (a) => (x.id || a.id ? a.id === x.id
  : a.sha === x.sha && a.at === x.at && a.target === x.target && a.by === x.by);
export function promoteApproved({ inputs, state, target, go: want = null, cmd: raw, now = null, exec = run, shell = runShell, prod = prodHold }) {
  const time = () => now ?? new Date();
  const unused = (a) => a.repo === inputs.slug && a.target === target && !a.promoted_at && !a.refused_at && !a.started_at && !a.dropped_at;
  const busy = (x) => (a) => a.repo === x.repo && a.sha === x.sha && a.target === x.target && !a.refused_at
    && (a.promoted_at || (a.started_at && time() - Date.parse(a.started_at) < RUN_MS + 60000));
  const pick = (list) => {
    const i = want ? list.findIndex(sameGo(want)) : list.findLastIndex(unused);
    return i < 0 || !unused(list[i]) ? -1 : i;
  };
  // Under the lock: the go dropped where another holds its SHA and target, else claimed where `claim`.
  // -> {go, taken} (both null where no unused go is left).
  const take = (claim) => {
    let go = null, taken = null;
    updatePromotionState(state, (s) => {
      const list = s.approvals ?? [];
      const i = pick(list);
      if (i < 0) return {};
      taken = list.find(busy(list[i])) ?? null;
      if (taken) return { approvals: list.map((a, j) => (j === i ? { ...a, dropped_at: time().toISOString() } : a)) };
      go = list[i];
      return claim ? { approvals: list.map((a, j) => (j === i ? { ...a, started_at: time().toISOString() } : a)) } : {};
    });
    return { go, taken };
  };
  const held = (taken) => ({ ok: false, why: taken.promoted_at ? `${taken.sha.slice(0, 12)} was already promoted to ${target} on ${taken.by}'s go at ${taken.promoted_at}` : `${taken.sha.slice(0, 12)} is already being promoted to ${target} on ${taken.by}'s go, started ${taken.started_at}` });
  const none = { ok: false, why: `no unused go is recorded for ${inputs.slug} to ${target}` };
  const first = take(false);
  if (first.taken) return held(first.taken);
  const go = first.go;
  if (!go) return none;
  const spend = (mark) => updatePromotionState(state, (s) => ({
    approvals: (s.approvals ?? []).map((a) => (sameGo(go)(a) ? { ...a, ...mark } : a)),
    ...(mark.refused_at ? { refused: { sha: go.sha, target, why: mark.why, at: mark.refused_at } } : {}),
  }));
  const refuse = (why) => { spend({ refused_at: time().toISOString(), why }); return { ok: false, why }; };
  const at = go.sha.slice(0, 12);
  const git = (...a) => exec('git', ['-C', inputs.root, ...a]);
  try { git('fetch', '-q', 'origin'); } catch { /* judged on the refs as they are */ }
  try { git('merge-base', '--is-ancestor', go.sha, `origin/${inputs.def}`); } catch {
    return refuse(`${at} is no longer on origin/${inputs.def}`);
  }
  const g = shaGreen({ ghRepo: inputs.ghRepo, sha: go.sha, exec });
  if (!g.green) return refuse(`${at} is no longer green: ${g.why}`);
  const c = promotionCommand(raw, { sha: go.sha, target });
  if (c.why) return refuse(c.why);
  // The claim: another answer may have claimed this go, or another go for this SHA, since the read above.
  want = go;
  const claimed = take(true);
  if (claimed.taken) return held(claimed.taken);
  if (!claimed.go) return none;
  // A production deploy runs only holding the prod lease, one at a time per repo. Not taken (held
  // elsewhere, or standing-prod-deploy no), the claim is undone and the go kept for another try.
  const hold = prod({ slug: inputs.slug, repo: inputs.ghRepo, by: go.by ?? 'promotion' });
  if (!hold.ok) {
    updatePromotionState(state, (s) => ({ approvals: (s.approvals ?? []).map((a) => { if (!sameGo(go)(a)) return a; const { started_at: _, ...rest } = a; return rest; }) }));
    return { ok: false, why: `the prod lease was not taken, so nothing ran and the go is kept: ${hold.why}` };
  }
  try {
    let out;
    try { out = shell(c.cmd, join(inputs.root, c.dir)); } catch (e) {
      return refuse(`§4 Promotion command \`${c.cmd}\` failed: ${firstLine(e)}`);
    }
    spend({ promoted_at: time().toISOString() });
    return { ok: true, sha: go.sha, target, out: String(out ?? '').trim() };
  } finally { hold.release(); }
}

// A go on the standing item, as the session the person answered in runs it: the go recorded for the
// SHA and target the item showed, then that go promoted. Nothing is recorded where the Promotion ref
// is no longer the target the item showed. -> {ok, line}.
export function goPromote({ inputs, state, sha, target, cmd, by, now = null, exec = run, shell = runShell, prod = prodHold }) {
  const r = promotionRef(inputs.ref);
  if (r.why) return { ok: false, line: `nothing recorded: ${r.why}` };
  if (target != null && target !== r.ref) return { ok: false, line: `nothing recorded: the item showed ${target} as the target, and config §4 "Promotion ref" is now ${r.ref}. The next pass lists the item again for ${r.ref}.` };
  const g = recordGo({ slug: inputs.slug, state, sha, target: r.ref, by, now: now ?? new Date() });
  if (!g.ok) return { ok: false, line: `nothing recorded: ${g.why}` };
  const p = promoteApproved({ inputs, state, target: r.ref, go: g.go, cmd, now, exec, shell, prod });
  if (!p.ok) return { ok: false, line: `go recorded for ${sha.slice(0, 12)} to ${r.ref} by ${by}, and the promotion was refused: ${p.why}` };
  return { ok: true, line: `go recorded for ${p.sha.slice(0, 12)} to ${r.ref} by ${by}, and §4 Promotion command promoted exactly that commit.${p.out ? ` It printed: ${p.out.split('\n').slice(-3).join(' / ')}` : ''}` };
}

// Clears a refusal once the person has read it.
export const clearRefused = (state) => updatePromotionState(state, { refused: null });
