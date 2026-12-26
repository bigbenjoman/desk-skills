// Graduation: a new behaviour setting of the registry (behaviours.mjs, `isNew: true`, default off) that
// has read on for GRADUATE_DAYS on an early machine, with no `serious` desk-skills issue whose body names
// it, gets a pull request flipping its default to on. The PR carries the `behaviour-change` label and a
// CHANGELOG.md line, as the behaviour-change check wants, and its body names the evidence. A machine or
// repo that set the setting where it lives keeps that value: only the unset default moves.
//
// Each early machine records, in <desk home>/behaviour-on.json, the day each new setting first read on
// there and the day it last did:
//   { "host": "<hostname>", "settings": { "<setting>": { "since": "YYYY-MM-DD", "last": "YYYY-MM-DD" } } }
// A setting read off, or a machine off the early channel, loses its entry. Every configured repo's
// supervisor tick runs `daily`, which acts once a local day per computer (whichever repo's tick comes
// first, under a machine-wide lock): it records, and on an early machine opens the flip PR of each
// setting due, from desk's own checkout (install.sh's source-checkout) to its origin. The tick logs each
// PR opened in the decision log, so the check-in digest lists it. /desk-update's `check` records too.
//
//   node graduation.mjs record                        record what each new setting reads here today
//   node graduation.mjs check --repo <owner/name> [--json]
//                                                     record, then list each setting due (GRADUATE) and
//                                                     each one on here but not yet due (HELD); exit 3
//                                                     when the serious issues cannot be read
//   node graduation.mjs daily [--json] [--root <checkout>] [--repo <owner/name>] [--day YYYY-MM-DD]
//                                                     once a day per computer: record, then open each due
//                                                     flip; --root and --repo default to desk's own
//                                                     checkout and its origin, --day to today
//   node graduation.mjs open <setting> --root <desk-skills checkout> --repo <owner/name> [--dry-run]
//                                                     the flip committed on feat/graduate-<setting>, cut
//                                                     from origin/main in a worktree of its own; then,
//                                                     without --dry-run, pushed and opened as a PR
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEHAVIOURS, registryProblems } from './behaviours.mjs';
import { CHANGELOG_PATH, LABEL, REGISTRY_PATH, rowsOf } from './behaviour-change.mjs';
import { deskHome, machineBehaviour, ownerRepoFromUrl, releaseChannel, sourceCheckout } from './desk-env.mjs';
import { BEGIN, END } from './pr-body.mjs';
import { tryLockFile, unlockFile, writeJsonAtomic } from './dir-lock.mjs';
import { localDay } from './machine.mjs';

export const GRADUATE_DAYS = 7;
export const SERIOUS = 'serious';
export const onRecordFile = () => join(deskHome(), 'behaviour-on.json');

export function readRecord(file = onRecordFile()) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ }
  return { host: typeof j?.host === 'string' ? j.host : null, settings: j?.settings && typeof j.settings === 'object' ? j.settings : {} };
}

// The record after today's reading. `values` maps each new setting to what it reads here; only an early
// machine keeps entries. -> record
export function observe(record, values, { channel, day, host }) {
  if (channel !== 'early') return { host, settings: {} };
  const settings = {};
  for (const [name, value] of Object.entries(values)) {
    if (value !== 'on') continue;
    const was = record.settings?.[name];
    settings[name] = { since: was?.since ?? day, last: day };
  }
  return { host, settings };
}

// Whole days from one YYYY-MM-DD to another.
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// The serious issues whose body contains `name` anywhere (job-tokens-induced holds job-tokens: an issue
// that may be about it holds it). `issues` as gh issue list --json number,body,labels,url gives them.
export function seriousNaming(issues, name) {
  return issues.filter((i) => (i.labels ?? []).some((l) => (l?.name ?? l) === SERIOUS) && String(i.body ?? '').includes(name));
}

// Which new settings are due: on here since GRADUATE_DAYS or more ago and still on today, with no serious
// issue naming them. -> { due: [{ name, since, days, row }], held: [{ name, why }] }
export function graduation(record, issues, { day, rows = BEHAVIOURS } = {}) {
  const due = [], held = [];
  for (const row of rows.filter((r) => r.isNew && r.default === 'off')) {
    const e = record.settings?.[row.name];
    if (!e) continue;
    const days = daysBetween(e.since, day);
    const serious = seriousNaming(issues, row.name);
    if (e.last !== day) held.push({ name: row.name, why: `not read on today (last on ${e.last})` });
    else if (serious.length) held.push({ name: row.name, why: `serious ${serious.length === 1 ? 'issue' : 'issues'} ${serious.map((i) => `#${i.number}`).join(', ')} ${serious.length === 1 ? 'names' : 'name'} it` });
    else if (days < GRADUATE_DAYS) held.push({ name: row.name, why: `on for ${days} of ${GRADUATE_DAYS} days, since ${e.since}` });
    else due.push({ name: row.name, since: e.since, days, row });
  }
  return { due, held };
}

// The registry's text with `name`'s row on by default and no longer new. Throws where the row is not a
// new one written as the registry writes its rows.
export function flipRegistry(text, name) {
  const at = text.indexOf(`{ name: '${name}',`);
  if (at < 0) throw new Error(`${REGISTRY_PATH} has no row named ${name}`);
  const end = text.indexOf('}', at);
  const row = text.slice(at, end);
  if (!row.includes("default: 'off'") || !row.includes('isNew: true')) throw new Error(`${name} is not a new setting that ships off in ${REGISTRY_PATH}`);
  return text.slice(0, at) + row.replace("default: 'off'", "default: 'on'").replace('isNew: true', 'isNew: false') + text.slice(end);
}

export const changelogLine = (row, day) => `- ${day} \`${row.name}\`: now on by default, after ${GRADUATE_DAYS} days on an early machine; ${row.what}. A machine or repo that sets it off keeps it off.`;
// CHANGELOG.md with `line` as its newest entry: above the first entry, else at the end.
export function addChangelog(text, line) {
  const lines = String(text ?? '').replace(/\n+$/, '').split('\n');
  const i = lines.findIndex((l) => /^\s*[-*]\s+\S/.test(l));
  if (i < 0) return `${lines.join('\n')}\n\n${line}\n`;
  return `${[...lines.slice(0, i), line, ...lines.slice(i)].join('\n')}\n`;
}

export const branchFor = (name) => `feat/graduate-${name}`;
export const prTitle = (name) => `feat(behaviours): ${name} on by default`;
// The body opens and closes with desk-pr's fence, so the pass reads the PR as a desk PR no ticket owns
// and the merge driver merges it once green and clean-reviewed, as any other (pass/ticketless-prs.mjs).
export function prBody(c, { host, repo, day }) {
  return [
    BEGIN,
    `Graduates \`${c.name}\` from opt-in to on by default: ${c.row.what}.`,
    '',
    '## Evidence',
    '',
    `- On since ${c.since} (${c.days} days, ${GRADUATE_DAYS} needed) on ${host ?? 'this machine'}, an early-channel machine, and still on on ${day} (\`<desk home>/behaviour-on.json\`).`,
    `- No issue labelled \`${SERIOUS}\` in ${repo}, open or closed, names \`${c.name}\` in its body.`,
    '',
    '## What changes',
    '',
    `- \`${REGISTRY_PATH}\`: \`${c.name}\` reads \`default: 'on'\` and \`isNew: false\`.`,
    `- \`${CHANGELOG_PATH}\`: one line for it.`,
    '- A machine or repo that set it where it lives keeps that value, so one that pinned it off stays off. A stable machine that left it unset reads on from its next update.',
    END,
  ].join('\n');
}

const git = (root, args, opts = {}) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });

// The flip as a branch of `root`, made in a temporary worktree from origin/<base>; pushed and opened as a
// PR unless `dryRun`. A branch left by an earlier open is picked up: one only here (a dry run, or a push
// that failed) is made again; one on origin with no PR (gh pr create failed) gets its PR. Only a PR, open
// or closed, stops it. -> { code, lines }
export async function openFlip(name, { root, repo, base = 'main', dryRun = false, day = localDay(), record = readRecord(), issues = [], gh = 'gh' }) {
  const out = [];
  if (git(root, ['status', '--porcelain']).trim()) return { code: 1, lines: [`${root} has uncommitted changes: commit or set them aside first. Nothing made.`] };
  git(root, ['fetch', '-q', 'origin']);
  const branch = branchFor(name);
  const text = git(root, ['show', `origin/${base}:${REGISTRY_PATH}`]);
  const now = await rowsOf(text);
  const c = graduation(record, issues, { day, rows: now }).due.find((d) => d.name === name);
  if (!c) return { code: 1, lines: [`${name} is not due on origin/${base}: graduation.mjs check lists what is. Nothing made.`] };
  const body = prBody(c, { host: record.host, repo, day });
  if (git(root, ['ls-remote', '--heads', 'origin', branch]).trim() !== '') {
    const prs = JSON.parse(execFileSync(gh, ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--json', 'url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) || '[]');
    if (prs.length) return { code: 1, lines: [`${branch} already has a PR, ${prs[0].url}: that is the one to merge. Nothing made.`] };
    if (dryRun) return { code: 0, lines: [`${branch} is on origin with no PR; not opened (--dry-run). The PR body would be:`, '', body] };
    return { code: 0, lines: [`${branch} is on origin with no PR, so its PR is opened from it`, `opened ${createPr(gh, { repo, base, branch, name, body })}`] };
  }
  const local = (() => { try { git(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]); return true; } catch { return false; } })();
  if (local) {
    // Only the open's own leftover goes: one commit past origin/<base>, its flip, touching the registry
    // and CHANGELOG alone, holding exactly what the open writes on that commit's parent (on any day).
    // Anything else on it, a hand edit to that commit included, is someone's work, and stays.
    const ahead = git(root, ['rev-list', `origin/${base}..${branch}`]).trim().split('\n').filter(Boolean);
    const ours = ahead.length === 1 && git(root, ['log', '-1', '--format=%s', ahead[0]]).trim() === prTitle(name)
      && git(root, ['show', '--name-only', '--format=', ahead[0]]).trim().split('\n').sort().join(' ') === [CHANGELOG_PATH, REGISTRY_PATH].sort().join(' ')
      && await ownFlip(root, ahead[0], name);
    if (!ours) return { code: 1, lines: [`${branch} is here with commits the open did not make: push it, or delete it yourself if it is not wanted. Nothing made.`] };
    git(root, ['branch', '-D', branch]);
    out.push(`${branch} was only here, left by an earlier open: made again`);
  }
  const flipped = flipRegistry(text, name);
  const after = await rowsOf(flipped);
  const row = after.find((r) => r.name === name);
  const bad = registryProblems(after);
  if (row?.default !== 'on' || row?.isNew !== false || bad.length) return { code: 1, lines: [`the flipped registry does not read: ${bad.join('; ') || `${name} reads default ${row?.default}, isNew ${row?.isNew}`}. Nothing made.`] };
  const tmp = mkdtempSync(join(tmpdir(), 'desk-graduate-'));
  let made = false;
  try {
    git(root, ['worktree', 'add', '-q', '-b', branch, tmp, `origin/${base}`]);
    writeFileSync(join(tmp, REGISTRY_PATH), flipped);
    const log = join(tmp, CHANGELOG_PATH);
    writeFileSync(log, addChangelog(existsSync(log) ? readFileSync(log, 'utf8') : '# Changelog\n', changelogLine(c.row, day)));
    git(tmp, ['add', REGISTRY_PATH, CHANGELOG_PATH]);
    git(tmp, ['commit', '-q', '-m', prTitle(name)]);
    made = true;
    out.push(`committed ${prTitle(name)} on ${branch}`);
  } finally {
    try { git(root, ['worktree', 'remove', '--force', tmp]); } catch { rmSync(tmp, { recursive: true, force: true }); }
    // A commit that failed leaves no half-made branch behind.
    if (!made) try { git(root, ['branch', '-D', branch]); } catch { /* never made */ }
  }
  if (dryRun) return { code: 0, lines: [...out, `not pushed (--dry-run). The PR body would be:`, '', body] };
  git(root, ['push', '-q', '-u', 'origin', branch]);
  out.push(`pushed ${branch}`);
  out.push(`opened ${createPr(gh, { repo, base, branch, name, body })}`);
  return { code: 0, lines: out };
}

// Whether commit `sha` holds exactly the flip of `name` the open writes on its parent: the registry flipped
// and CHANGELOG.md with that one line added, its day the only thing free.
export async function ownFlip(root, sha, name) {
  const at = (rev, path) => { try { return git(root, ['show', `${rev}:${path}`]); } catch { return null; } };
  const reg = at(sha, REGISTRY_PATH), log = at(sha, CHANGELOG_PATH), parentReg = at(`${sha}^`, REGISTRY_PATH);
  if (reg === null || log === null || parentReg === null) return false;
  let flipped, row;
  try { flipped = flipRegistry(parentReg, name); row = (await rowsOf(parentReg)).find((r) => r.name === name); } catch { return false; }
  if (!row || reg !== flipped) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const day = log.match(new RegExp(`^- (\\d{4}-\\d{2}-\\d{2}) \`${esc}\`: now on by default`, 'm'))?.[1];
  if (!day) return false;
  return log === addChangelog(at(`${sha}^`, CHANGELOG_PATH) ?? '# Changelog\n', changelogLine(row, day));
}

const createPr = (gh, { repo, base, branch, name, body }) => execFileSync(gh, ['pr', 'create', '--repo', repo, '--base', base, '--head', branch, '--title', prTitle(name), '--label', LABEL, '--body', body],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The serious issues of `repo`, open and closed, or { error }.
export function seriousIssues(repo, gh = 'gh') {
  try {
    return { issues: JSON.parse(execFileSync(gh, ['issue', 'list', '--repo', repo, '--label', SERIOUS, '--state', 'all', '--limit', '1000', '--json', 'number,body,labels,url'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) };
  } catch (e) { return { error: String(e.stderr || e.message).trim().split('\n').at(-1) }; }
}

// Today's reading of every new setting on this machine, written to the record. -> record
export function recordToday({ file = onRecordFile(), day = localDay() } = {}) {
  const values = Object.fromEntries(BEHAVIOURS.filter((r) => r.isNew).map((r) => [r.name, machineBehaviour(r.name).value]));
  const next = observe(readRecord(file), values, { channel: releaseChannel().channel, day, host: hostname() });
  writeJsonAtomic(file, next);
  return next;
}

// ---- the daily run
export const dailyFile = () => join(deskHome(), 'graduation-daily.json');
const dailyLock = () => join(deskHome(), 'graduation-daily.lock');
// Whether this computer's daily run has gone on `day`.
export function dailyDone(day = localDay(), file = dailyFile()) {
  try { return JSON.parse(readFileSync(file, 'utf8'))?.day === day; } catch { return false; }
}
// The owner/name a checkout's origin names, or null.
export function originRepo(root) {
  try { return ownerRepoFromUrl(git(root, ['remote', 'get-url', 'origin'])); } catch { return null; }
}

// One day's graduation on this computer: record what each new setting reads, then, on an early machine,
// open the flip PR of each one due. -> { day, channel, lines, opened: [{ name, url, since, days }] }
export async function daily({ day = localDay(), root = sourceCheckout(), repo = null, file = onRecordFile(), gh = 'gh' } = {}) {
  const record = recordToday({ file, day });
  const channel = releaseChannel().channel;
  const out = { day, channel, lines: [], opened: [] };
  const say = (l) => out.lines.push(l);
  if (channel !== 'early') { say('this computer is not on the early channel, so it records nothing and nothing graduates from it'); return out; }
  const on = Object.keys(record.settings);
  say(`${on.length} new setting${on.length === 1 ? '' : 's'} on here: ${on.join(', ') || 'none'}`);
  if (!on.length) return out;
  if (!root || !existsSync(root)) { say('no desk-skills checkout is recorded (install.sh source-checkout), so no flip PR is opened'); return out; }
  const to = repo ?? originRepo(root);
  if (!to) { say(`${root}'s origin names no owner/name, so no flip PR is opened`); return out; }
  const s = seriousIssues(to, gh);
  if (s.error) { say(`the serious issues of ${to} could not be read (${s.error}), so nothing graduates today`); return out; }
  const g = graduation(record, s.issues, { day });
  for (const h of g.held) say(`HELD ${h.name}: ${h.why}`);
  for (const d of g.due) {
    try {
      const r = await openFlip(d.name, { root, repo: to, day, record, issues: s.issues, gh });
      for (const l of r.lines) say(`GRADUATE ${d.name}: ${l}`);
      const url = r.code === 0 ? r.lines.find((l) => l.startsWith('opened '))?.slice('opened '.length) : null;
      if (url) out.opened.push({ name: d.name, url, since: d.since, days: d.days });
    } catch (e) { say(`GRADUATE ${d.name}: the flip PR could not be opened: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`); }
  }
  return out;
}

// `daily` once a day per computer, under a machine-wide lock: -> { ran, ...daily } or { ran: false, lines }.
export async function dailyOnce(opts = {}) {
  const day = opts.day ?? localDay();
  if (dailyDone(day)) return { ran: false, lines: [`graduation already ran here on ${day}`] };
  if (tryLockFile(dailyLock()) !== true) return { ran: false, lines: ['another graduation run holds the lock'] };
  try {
    if (dailyDone(day)) return { ran: false, lines: [`graduation already ran here on ${day}`] };
    const r = await daily({ ...opts, day });
    writeJsonAtomic(dailyFile(), { day, at: new Date().toISOString() });
    return { ran: true, ...r };
  } finally { unlockFile(dailyLock()); }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = () => { console.error('usage: graduation.mjs record | daily [--json] [--root <checkout>] [--repo <owner/name>] [--day YYYY-MM-DD] | check --repo <owner/name> [--json] | open <setting> --root <checkout> --repo <owner/name> [--dry-run]'); process.exit(2); };
// What each subcommand runs, given its arguments, a reader of its flags and today.
export const SUBCOMMANDS = {
  record({ day }) {
    const r = recordToday({ day });
    const n = Object.keys(r.settings).length;
    console.log(releaseChannel().channel !== 'early' ? 'this computer is not on the early channel, so it records nothing for graduation'
      : `${n} new setting${n === 1 ? '' : 's'} on here: ${Object.keys(r.settings).join(', ') || 'none'}`);
  },
  async daily({ argv, flag, day }) {
    const at = flag('--day') ?? day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) usage();
    try {
      const r = await dailyOnce({ day: at, ...(flag('--root') ? { root: flag('--root') } : {}), repo: flag('--repo') });
      console.log(argv.includes('--json') ? JSON.stringify(r) : r.lines.join('\n'));
    } catch (e) { console.error(`graduation: ${String(e.stderr || e.message).trim()}`); process.exit(1); }
  },
  check({ argv, flag, day }) {
    const repo = flag('--repo');
    if (!repo) usage();
    const record = recordToday({ day });
    const channel = releaseChannel().channel;
    const s = seriousIssues(repo);
    if (s.error) { console.error(`the serious issues of ${repo} could not be read (${s.error}), so nothing is listed as due`); process.exit(3); }
    const g = graduation(record, s.issues, { day });
    if (argv.includes('--json')) console.log(JSON.stringify({ channel, host: record.host, day, due: g.due.map(({ row, ...d }) => d), held: g.held }, null, 2));
    else if (channel !== 'early') console.log('this computer is not on the early channel, so nothing graduates from it');
    else if (!g.due.length && !g.held.length) console.log('no new setting is on here, so nothing graduates from this computer');
    else for (const l of [...g.due.map((d) => `GRADUATE  ${d.name}  on since ${d.since} (${d.days} days) on ${record.host}; no serious issue names it`), ...g.held.map((h) => `HELD      ${h.name}  ${h.why}`)]) console.log(l);
  },
  async open({ argv, flag, day }) {
    const [name] = argv;
    if (!name || name.startsWith('--')) usage();
    const root = flag('--root'), repo = flag('--repo');
    if (!root || !repo) usage();
    const s = seriousIssues(repo);
    if (s.error) { console.error(`the serious issues of ${repo} could not be read (${s.error}), so nothing is made`); process.exit(3); }
    try {
      const r = await openFlip(name, { root, repo, dryRun: argv.includes('--dry-run'), day, record: recordToday({ day }), issues: s.issues });
      (r.code ? console.error : console.log)(r.lines.join('\n'));
      process.exit(r.code);
    } catch (e) { console.error(`graduation: ${String(e.stderr || e.message).trim()}`); process.exit(1); }
  },
};
if (isMain) {
  const [cmd, ...argv] = process.argv.slice(2);
  const flag = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] ?? null : null; };
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)({ argv, flag, day: localDay() });
}
