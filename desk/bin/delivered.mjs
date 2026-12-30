// Whether a ticket's criteria are already met by code merged PRs put on the base: triage's `delivery`
// claims (one per acceptance criterion: { criterion, file, pr, test }), each checked against git before
// a covered ticket's question may say "already delivered" (batch-state.mjs coveredWhy).
import { spawnSync } from 'node:child_process';
import { coverageOf } from './batch-state.mjs';
import { clipText } from './cut-text.mjs';
import { isTestPath, prOf, ticketOf } from './desk-changes.mjs';
import { criteria } from './ticket-refresh.mjs';

const str = (s) => (typeof s === 'string' ? s.trim() : '');
const pathOf = (s) => str(s).replace(/^\.\/+|\/+$/g, '');
const git = (args) => {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20 });
  return r.status === 0 ? r.stdout : null;
};
// Whether repo path `p`, as a model wrote it, is a file or directory on `base`.
export const onBase = (base, p, run = git) => !!pathOf(p) && run(['cat-file', '-e', `${base}:${pathOf(p)}`]) !== null;

// How many criteria the ticket's Acceptance criteria section lists, its comments and parent left out;
// 0 where it lists none as items.
export const criteriaCount = (text) => criteria(String(text ?? '').split(/^## (?:Comments|Parent)\b/m)[0])
  .filter((l) => /^(?:[#*-]|\d+[.)])\s+/.test(l)).length;

// PR `n` as `base` holds it: { ticket, files }, the ticket key its branch or title carries (null: none)
// and the files it changed, or null where no commit on the base landed it.
function landed(n, { base, pattern, run }) {
  const log = run(['log', base, '--fixed-strings', `--grep=#${n}`, '--format=%H%x1f%s%x1f%b%x1e']);
  for (const c of String(log ?? '').split('\x1e')) {
    const [sha, subject, body] = c.trim().split('\x1f');
    const pr = subject ? prOf(subject, body) : null;
    if (pr?.pr !== n) continue;
    const files = run(['diff', '--name-only', '--no-renames', '-z', `${sha}^1`, sha]);
    if (files !== null) return { ticket: ticketOf(pattern, pr.branch, pr.title), files: new Set(files.split('\0').filter(Boolean)) };
  }
  return null;
}

// Record `r`'s delivery: { by: [{ ticket, pr, files }], untested: [criterion] }, or null where any
// criterion of the ticket (`text`) is unclaimed, or its claim does not hold: the file is on `base`, is
// no test (nor in a place `existing_coverage` names) and was changed by the PR, which landed on `base`.
// `pattern` is §4 Ticket key pattern.
export function deliveredOf(r, { base, text = '', pattern = null, run = git }) {
  const claims = Array.isArray(r?.delivery) ? r.delivery : [];
  const named = new Set(claims.map((c) => str(c?.criterion)).filter(Boolean));
  if (!claims.length || named.size !== claims.length || claims.length < criteriaCount(text)) return null;
  const suites = coverageOf(r).map((c) => pathOf(c.path));
  const isTest = (f) => isTestPath(f) || suites.some((s) => f === s || f.startsWith(`${s}/`));
  const prs = new Map();
  const untested = [];
  for (const c of claims) {
    const file = pathOf(c.file);
    const n = Number(String(c.pr ?? '').replace(/^#/, ''));
    if (!Number.isInteger(n) || n <= 0 || isTest(file) || !onBase(base, file, run)) return null;
    if (!prs.has(n)) prs.set(n, { ...landed(n, { base, pattern, run }), named: new Set() });
    const pr = prs.get(n);
    if (!pr.files?.has(file)) return null;
    pr.named.add(file);
    if (!onBase(base, c.test, run)) untested.push(clipText(str(c.criterion), 120));
  }
  return { by: [...prs].map(([pr, p]) => ({ ticket: p.ticket, pr, files: [...p.named] })), untested };
}
