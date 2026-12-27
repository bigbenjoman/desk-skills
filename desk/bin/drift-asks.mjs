#!/usr/bin/env node
// The config rows a desk release added that the configured repos' configs lack, put on needs-you as one
// ask for them all, so a release installed mid-batch (install.sh, run by hand or by maintenance.mjs's
// auto-release) does not go unnoticed until a ticket parks on a missing row. install.sh runs it last:
//   node drift-asks.mjs [<installed commit>]   for each configured repo: write each row `desk-env drift`
//                                              calls MISSING that desk can set itself (considered), noted
//                                              and logged as desk's decision, and correct one an earlier
//                                              install set wrongly (wrongFills); the rest, which need the
//                                              person, go on needs-you as one ask, each row with the repos
//                                              that lack it, in the file of the first repo it names
// The ask carries its rows and repos (`rows`, `repos`, settles 'drift'). A repo that gets a row leaves the
// ask, which goes once none is left (recheckDrift, each pass, and the next install); a row or a repo it did
// not ask about makes a new one. Answered or done, it settles its rows in every repo it names (asks.mjs
// answerAsk, removeAsk): one still missing is asked again only once the template's text for it changes.
import {
  addAsk,
  readAsks,
  reviseDrift,
  settleDrift,
  settledNow,
  settledRows,
} from './asks.mjs';
import {
  ROWS,
  isNone,
  parseCommandItem,
} from './config-schema.mjs';
import { clipText } from './cut-text.mjs';
import {
  appendDecisions,
  decisionEntry,
} from './decisions.mjs';
import { ghCall } from './desk-ci.mjs';
import * as E from './desk-env.mjs';
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import {
  join,
  relative,
} from 'node:path';
import { isMain } from './is-main.mjs';

const DRIFT_PREFIX = 'config drift:';
const SEED_EXT = /\.(ts|js|mjs|cjs|sql|json|ya?ml|rb|py|exs?)$/;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'vendor', 'coverage', '.turbo']);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

// The first user a seed file of the repo at `root` creates, as { email, file } (file relative to
// root), or null: a file whose name has "seed" in it, or one under a seeds directory, up to four
// levels down. Only a recommendation: the person confirms the user holds the grant its pages need.
export function seededUser(root, depth = 4) {
  if (!root || !existsSync(root)) return null;
  const walk = (dir, d, seedDir) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return null; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isFile() && SEED_EXT.test(e.name) && (seedDir || /seed/i.test(e.name))) {
        let text = '';
        try { if (statSync(p).size < 1 << 20) text = readFileSync(p, 'utf8'); } catch { /* unreadable: none */ }
        const m = EMAIL.exec(text);
        if (m) return { email: m[0], file: relative(root, p) };
      }
    }
    if (d <= 0) return null;
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const hit = walk(join(dir, e.name), d - 1, seedDir || /^seeds?$/i.test(e.name));
      if (hit) return hit;
    }
    return null;
  };
  return walk(root, depth, false);
}

// The schema row a MISSING entry names: a §3 row by its key, any other by its label.
const schemaOf = (m) => {
  const label = m.label.replace(/^"(.*)"$/, '$1');
  return ROWS.find((r) => r.section === m.section && (r.kind === 'perm' ? r.id === label : r.label === label)) ?? null;
};
const rowName = (m) => m.label.replace(/^"(.*)"$/, '$1');
const rowRef = (m) => `§${m.section} ${m.label}`;

// The files /desk-setup step 1 proposes for §4 Stale-check paths (step-1-detect.md): the lockfiles,
// and a schema the build generates code from.
export const STALE_CANDIDATES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'uv.lock', 'prisma/schema.prisma'];
const staleCandidates = (root) => (root && existsSync(root) ? STALE_CANDIDATES.filter((f) => existsSync(join(root, f))) : []);

// Whether GitHub repo `ghRepo`'s `branch` (its default branch where none is given) must be up to date
// to merge: true where its classic
// protection's required status checks are `strict` or a ruleset's required_status_checks rule has
// `strict_required_status_checks_policy`, false where neither does, null where it cannot be read
// (no gh, no access). Classic protection needs admin rights, and GitHub answers 404 both for an
// unprotected branch and for a token that cannot see it, so only its "Branch not protected" (or
// "Required status checks not enabled") message reads as false, as desk-ci.mjs readClassic does.
// Any other refusal falls back to the branch itself, which any reader may see: classic protection
// disabled there, or its required status checks off, cannot require it either.
export function liveUpToDate(ghRepo, api = ghCall, branch = null) {
  if (!ghRepo) return null;
  try {
    const def = branch || api(`repos/${ghRepo}`)?.default_branch;
    if (!def) return null;
    const b = encodeURIComponent(def);
    const rules = api(`repos/${ghRepo}/rules/branches/${b}?per_page=100`) ?? [];
    if (rules.some((r) => r.type === 'required_status_checks' && r.parameters?.strict_required_status_checks_policy === true)) return true;
    try { return api(`repos/${ghRepo}/branches/${b}/protection/required_status_checks`)?.strict === true; } catch (e) {
      const msg = String(e?.body?.message ?? e?.message ?? '');
      if (e?.status === 404 && /branch not protected|required status checks not enabled/i.test(msg)) return false;
      const p = api(`repos/${ghRepo}/branches/${b}`)?.protection;
      return p?.enabled === false || p?.required_status_checks?.enforcement_level === 'off' ? false : null;
    }
  } catch { return null; }
}

// The same, from the config's §4 Branch protection row as /desk-setup wrote it (free text): true where
// it says the branch must be up to date, false where it says it need not or is `none`, null unset or
// silent on it. Only the clause naming "up to date" counts (clauses split at ; , and "and"), so a
// negation about approvals elsewhere in the row does not flip it.
const NEGATED = /\b(not|no|never|needn't|off|false|optional)\b/i;
export function rowUpToDate(text) {
  if (text == null || /^todo\b/i.test(String(text).trim())) return null;
  const s = [].concat(text).join(' ');
  if (isNone(s)) return false;
  const clauses = s.split(/[;,]|\band\b/i).filter((c) => /up[ -]to[ -]date/i.test(c));
  if (!clauses.length) return null;
  return !clauses.some((c) => NEGATED.test(c));
}

// Why desk writes a row its default, noted in the config beside it. Installed configs hold these words, and
// wrongFills finds a row by them, so they stay as they are.
const DEFAULT_APPLIES = "the template's default, which already applies while the row is unset";
const byDesk = (why) => `set by desk: ${why}`;

// The rows of `config` an earlier install wrote their default with that note, where the default does not
// apply while the row is unset: each { m, value, why, was }, `value` what the schema gives in its place. A
// cell a person has changed since, its value or its note, is theirs.
function wrongFills(config) {
  return ROWS.filter((r) => r.whenMissing?.value && E.rowCell(config, r.id) === E.settingCell([r.default], byDesk(DEFAULT_APPLIES)))
    .map((r) => ({ m: { section: r.section, label: `"${r.label}"` }, ...r.whenMissing, was: r.default }));
}

// The §4 command rows `none` leaves as they read while unset: what desk does without each, and how to turn
// it on. `related` is the §4 Related lint items to propose (desk-env wholeLintRuns).
const COMMAND_ROWS = {
  'related-lint-cmd': (related) => ({ kept: "a worker's self-check runs §4 Lint in full",
    on: related.length ? `set it to ${related.join(' and ')}, which lints only the changed files` : 'set it to the linter command that takes the files to lint as arguments, e.g. pnpm exec eslint --max-warnings=0' }),
  'tz-test-cmd': () => ({ kept: 'a worker reports a criterion about a time zone as not verifiable here',
    on: 'set it to one item for each time zone the tests run under, e.g. America/New_York: pnpm jest' }),
  'format-cmd': () => ({ kept: 'desk runs no formatter after a base merge',
    on: "set it to the command that rewrites files to the formatter's style, e.g. pnpm prettier --write ." }),
};

// The value desk takes for MISSING row `m` itself, as { value, why }, { leave: true } for a row whose
// absence is right (it falls back to the machine profile), or null where it needs the person:
// - a §3 standing row whose value restates what desk does while it is unset (desk-env standingKeep):
//   that value, so a release's new row neither widens nor narrows what desk does;
// - a row that unset does something its default, or a §3 row's `no`, does not (config-schema.mjs
//   whenMissing, or an on/off behaviour row this machine's profile or release channel sets): what the
//   schema gives for it, or left out;
// - any other §3 permission: `no`, which a row the config lacks already reads as, so nothing is widened;
// - any other row with a default, which already applies while it is unset: that default, an array where it
//   holds several values;
// - §4 Related lint, Timezone tests and Format: `none`, which each reads as while unset, saying how to turn it on;
// - §4 Test sign-in: a user the repo's seed files create, for its one app (devDirs, the §4 Dev server
//   items' directories, '.' for the root). An email a seed file creates is read, not guessed.
// - §4 Stale-check paths: `none`, what desk did before the row existed, in every case; where the branch
//   need not be up to date (upToDate() is not true) and step 1's candidate files exist, the reason
//   names them, so turning them on stays the person's choice.
// A value that widens what workers may do, spends, or names a person is never one of these.
export function considered(m, { root = null, devDirs = [], upToDate = () => null, relatedLint = [] } = {}) {
  const r = schemaOf(m);
  if (!r) return null;
  // A §3 standing row (desk-env standingKeep): the value that restates what its unset row reads, which
  // changes nothing; one that would change something is the person's, never the template's `ask`.
  if (m.keep) return m.keep.restates ? { value: m.keep.value, why: `what desk does now (${m.keep.why}), so this changes nothing; set it to change that` } : null;
  if (r.id.startsWith('standing-')) return null;
  if (r.whenMissing) return r.whenMissing;
  if (r.kind === 'perm') return r.type === 'perm' && r.example === 'yes'
    ? { value: 'no', why: 'a §3 row the config lacks already reads as no, so this widens nothing workers may do; set it to yes to grant it' } : null;
  // A row with a machine-profile fallback reads the profile while it is absent, not its default: absent
  // is its right state, so it is neither set nor asked.
  if (r.machine || (r.behaviour && E.machineBehaviour(r.id).value !== r.default)) return { leave: true };
  if (r.id === 'stale-check-paths') {
    const kept = 'what desk did before the row existed: a green PR merges as it stands';
    if (upToDate() === true) return { value: 'none', why: `the branch must be up to date, so GitHub already holds a PR whose base moved; ${kept}` };
    const c = staleCandidates(root);
    return c.length
      ? { value: 'none', why: `${kept}; this repo has ${c.join(', ')}, which you can list so a PR is updated when the base changes ${c.length === 1 ? 'it' : 'one'} (/desk-setup)`,
        fyi: `candidates ${c.join(', ')}: list them with /desk-setup to update a PR when the base changes them` }
      : { value: 'none', why: `${kept}; this repo has none of the files step 1 would propose (${STALE_CANDIDATES.join(', ')})` };
  }
  if (COMMAND_ROWS[r.id]) {
    const { kept, on } = COMMAND_ROWS[r.id](relatedLint);
    return { value: 'none', why: `what the row reads as while unset: ${kept}; to turn it on, ${on}` };
  }
  const d = r.default == null ? [] : [].concat(r.default).map(String);
  if (d.length) return { value: d.length === 1 ? d[0] : d, why: DEFAULT_APPLIES };
  if (r.id === 'test-signin' && devDirs.length <= 1) {
    const u = seededUser(root);
    const dir = devDirs[0] && devDirs[0] !== '.' ? devDirs[0] : null;
    if (u) return { value: dir ? `${dir}: ${u.email}` : u.email, why: `a development user ${u.file} creates; change it if that user lacks the grant its signed-in pages need` };
  }
  return null;
}

// The directories repo `slug`'s §4 Dev server items run in ('.' for the root), [] with none.
export function devDirsOf(slug, cfgRoot = null) {
  try { return devDirsIn(E.repoConfigValues(slug, 'dev-cmd', ...(cfgRoot ? [cfgRoot] : []))); } catch { return []; }
}
// The same, from the row's items as read.
export const devDirsIn = (dev) => (!dev || isNone(dev) ? [] : [...new Set(dev.map((x) => parseCommandItem(x).dir || '.'))]);

// Writes `taken` ({ m, value, why }) into `config`, each row noted as desk's with its reason, and logs
// each as a taken decision in the repo's state, so the check-in digest lists it with how to change it.
// One with `was` is a row the config has, at a value an earlier install wrote (wrongFills), and is replaced.
// -> { done: the rows written, as "§<section> <row> = <value>", with ", was <was>" on one replaced and
//    " (<fyi>)" where the row's considered value carries a note for the person (§4 Stale-check paths'
//    candidates), failed: [{ m, why, was }] the config refused, which go to the person instead where the
//    row is missing, unlogged: the rows written whose decision could not be logged }
export function takeRows(config, taken, { slug, state, short = null, template } = {}) {
  const done = [], failed = [], unlogged = [];
  for (const { m, value, why, fyi, was } of taken) {
    const said = [].concat(value).join(', ');
    try {
      const row = { config, row: rowName(m), value, note: byDesk(why), ...(template ? { template } : {}) };
      if (was) E.setConfigRow(row); else E.addTemplateRow({ ...row, section: m.section });
    } catch (e) { failed.push({ m, why: String(e?.message ?? e), was }); continue; }
    done.push(`${rowRef(m)} = ${said}${was ? `, was ${was}` : ''}${fyi ? ` (${fyi})` : ''}`);
    const by = short ? `desk ${short}` : 'A desk release';
    const how = was ? `An earlier desk release set it to ${was}, saying that changed nothing, which was wrong, and ${short ? by : 'a later one'} set it to ${said}` : `${by} added the row, and desk set it`;
    try {
      appendDecisions([decisionEntry({
        decision: { question: `What should config ${rowRef(m)} be? ${how} (${why}). To change it, edit the row in ${config} or run /desk-setup.`,
          options: [said, was ?? 'ask the person'], chose: said, category: 'engineering' },
        ticket: 'config', run: short, repo: slug, pr: null, source: 'drift',
      })], state);
    } catch (e) {
      // The row stays written, noted as desk's in the config; the line names it, as the digest cannot.
      unlogged.push(`${rowRef(m)} (${String(e?.message ?? e).split('\n')[0]})`);
    }
  }
  return { done, failed, unlogged };
}

// One repo's drift: the rows desk takes itself (`taken`, each { m, value, why }, wrongFills' first) and the
// rest (`left`).
function driftRows(config, { root = null, template, devDirs = [], upToDate } = {}) {
  const { missing, wholeLint } = E.configDrift({ config, root, ...(template ? { template } : {}) });
  const taken = wrongFills(config), left = [];
  for (const m of missing) {
    const c = considered(m, { root, devDirs, relatedLint: wholeLint.map((w) => w.related), ...(upToDate ? { upToDate } : {}) });
    if (c?.leave) continue;
    if (c) taken.push({ m, ...c }); else left.push(m);
  }
  return { taken, left };
}

// A MISSING row's template text, by which a later release's change to it is told.
const rowText = (m, template) => (E.templateRowLine({ section: m.section, row: rowName(m), ...(template ? { template } : {}) }) ?? '').replace(/\s+/g, ' ');

// What changed between two texts of a row: the words between their common start and end.
const SAID_MAX = 200;
export function changeOf(was, now) {
  const a = was.split(' '), b = now.split(' ');
  while (a.length && b.length && a[0] === b[0]) { a.shift(); b.shift(); }
  while (a.length && b.length && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
  const said = (ws) => `"${clipText(ws.join(' '), SAID_MAX)}"`;
  if (!a.length) return `now also says ${said(b)}`;
  return b.length ? `said ${said(a)}, now says ${said(b)}` : `no longer says ${said(a)}`;
}

// What a standing row's answer has desk do, for `what` (its capability, as the template names it).
const DOES = {
  yes: (w) => `desk will ${w} itself, listing each under Taken for you`,
  tap: (w) => `desk will raise one item when it is due and ${w} only as far as you approve there`,
  ask: (w) => `each time desk would ${w}, it waits for you`,
  no: (w) => `desk will never ${w}`,
};
const lower = (w) => (w ? w[0].toLowerCase() + w.slice(1) : 'take it');
// A standing row's options, each with what taking it changes: the value that keeps what desk does now
// first (recommended), the template's after it.
const standingOptions = (m) => {
  const k = m.keep, w = lower(k.what);
  const alt = k.template && k.template !== k.value && DOES[k.template] ? `; ${k.template} (the template's): ${DOES[k.template](w)}` : '';
  return `§3 ${m.label}: ${k.value} (recommended, keeps what desk does now: ${k.why}): ${DOES[k.value]?.(w) ?? `desk reads it as ${k.value}`}${alt}`;
};

// Any other row's options, each with what taking it changes.
const otherOptions = (m) => `${rowRef(m)}: set it to /desk-setup's recommendation (recommended): desk reads that value for the row from then on; or leave it: desk keeps reading it as unset, as it did before this release`;

const optionsOf = (m) => (m.keep ? standingOptions(m) : otherOptions(m));

// The one ask for `repos` ([{ slug, missing, settled }], each with a MISSING row that needs the person):
// { text, rows, repos, rowText, contract }. `texts` is each row's template text now, and a repo's `settled`
// the rows an earlier answer settled there: a row in it is asked again, naming the change. `home` is the
// repo whose list it is on and `names` says each repo's name; every row names the repos that lack it, unless
// the home repo is the only one. Its contract (needs-you-contract.mjs) says what each option changes and
// what desk does while unanswered.
function askFor(repos, { short, texts, home, names }) {
  const lacks = [...Map.groupBy(repos.flatMap((r) => r.missing.map((m) => ({ r, m }))), ({ m }) => rowRef(m))];
  const rows = lacks.map(([ref]) => ref);
  const one = repos.length === 1, solo = one && repos[0].slug === home;
  const nameOf = (ls) => ls.map(({ r }) => names(r.slug)).join(', ');
  const forRepos = (ls) => (solo ? '' : ` (${nameOf(ls)})`);
  const config = solo ? "this repo's config" : one ? `${names(repos[0].slug)}'s config` : "these repos' configs";
  const lack = one ? 'lacks' : 'lack';
  const added = [], changed = [];
  for (const [ref, ls] of lacks) {
    const fresh = ls.filter(({ r }) => !(ref in r.settled));
    if (fresh.length) added.push(`${ref}${forRepos(fresh)}`);
    const again = [...Map.groupBy(ls.filter(({ r }) => ref in r.settled), ({ r }) => changeOf(r.settled[ref], texts[ref]))];
    if (again.length) changed.push(again.map(([change, at]) => `${ref}${forRepos(at)} ${change}`).join('; '));
  }
  const count = (rs) => (rs.length === 1 ? 'a config row' : `${rs.length} config rows`);
  const did = [
    ...(added.length ? [`added ${count(added)} ${config} ${lack} that need you: ${added.join('; ')}`] : []),
    ...(changed.length ? [`changed ${count(changed)} you answered before, which ${config} still ${lack}: ${changed.join('; ')}`] : []),
  ];
  const text = `${DRIFT_PREFIX} desk${short ? ` ${short}` : ''} ${did.join('. It also ')}. Run /desk-setup in ${solo ? 'the repo' : one ? names(repos[0].slug) : 'each repo'}: it puts each to you as a choice, its recommendation first${one ? '' : '; an answer here covers every repo named'}`;
  const isStanding = ([, ls]) => ls.some(({ m }) => m.keep);
  const standing = lacks.filter(isStanding), other = lacks.filter((l) => !isStanding(l));
  // A row's options, once where they read the same in every repo that lacks it, else per repo.
  const options = ([, ls]) => {
    const by = [...Map.groupBy(ls, ({ m }) => optionsOf(m))];
    return by.length === 1 ? by[0][0] : by.map(([words, at]) => `${nameOf(at)}: ${words}`).join('. ');
  };
  const contract = {
    blocked: `nothing desk does today: ${rows.length === 1 ? 'the row stays' : 'the rows stay'} unset`,
    why_you: standing.length
      ? `${standing.length === 1 ? 'this standing row changes' : 'these standing rows change'} what desk does on its own once set, so the value is yours${other.length ? `; ${other.map(([ref]) => ref).join(', ')} ${other.length === 1 ? 'has' : 'have'} no value desk can read or restate` : ''}`
      : 'desk cannot read or restate a value for them',
    recommendation: [...standing, ...other].map(options).join('. '),
    if_silent: `nothing changes: ${standing.length ? `an unset standing row reads the rows it replaces (or ask, for a production class)${other.length ? ', and ' : ''}` : ''}${other.length ? 'an unset row reads as it did before this release' : ''}`,
  };
  return { text, rows, repos: Object.fromEntries(repos.map((r) => [r.slug, r.missing.map(rowRef)])), rowText: Object.fromEntries(rows.map((r) => [r, texts[r]])), contract };
}

const isDrift = (x) => x.settles === 'drift' && Array.isArray(x.rows);
// The rows drift ask `x` on `slug`'s list names for each repo: one with no `repos` names that repo's own.
const reposOf = (x, slug) => x.repos ?? { [slug]: x.rows };
// The release a drift ask's text names, so its text rewritten later still names the one that raised it.
const releaseOf = (x) => /^config drift: desk (\S+) (?:added|changed) /.exec(x.text)?.[1] ?? null;
const namesFor = (slugs) => { const shown = E.shownNames(slugs); return (slug) => shown[slugs.indexOf(slug)] ?? E.shortName(slug); };

// The rows settled in a repo's file, none where it cannot be read: a row is then worded as added, not changed.
const settledOrNone = (state) => { try { return settledNow(state); } catch { return {}; } };
// The rows `refs` an ask already names for a repo that cannot be read now, as askFor takes them.
const heldRows = (slug, state, refs) => ({ slug, settled: settledOrNone(state),
  missing: refs.map((ref) => { const [, section, label] = /^§(\S+) (.*)$/s.exec(ref); return { section, label }; }) });

// Puts the one ask for `found` ([{ slug, state, missing, settled, texts }], each repo checked) on needs-you.
// A repo in `unread` ([{ slug, state }], one that could not be checked) keeps the rows an old ask names for it.
// An ask already on a list of `homes` ([{ slug, state }]) that covers every row and repo of it, and asked
// about each changed row as it now reads, takes it under its own id, so the person's not-now holds; else it
// is new, on the first repo it names. Every other drift ask naming a checked repo goes.   -> its line, or null
function placeAsk(found, unread, homes, { short, template }) {
  const checked = new Set(found.map((r) => r.slug));
  const old = homes.flatMap((h) => readAsks(h.state).filter(isDrift).map((ask) => ({ h, ask, named: reposOf(ask, h.slug) })))
    .filter((o) => Object.keys(o.named).some((s) => checked.has(s)));
  const held = unread.map(({ slug, state }) => heldRows(slug, state, [...new Set(old.flatMap((o) => o.named[slug] ?? []))]));
  const repos = [...found, ...held].filter((r) => r.missing.length);
  const heldTexts = held.flatMap((r) => r.missing).map((m) => [rowRef(m), old.map((o) => o.ask.row_text?.[rowRef(m)]).find(Boolean) ?? rowText(m, template)]);
  const texts = Object.assign(Object.fromEntries(heldTexts), ...found.map((r) => r.texts));
  const covers = (o) => repos.every((r) => r.missing.map(rowRef).every((ref) => o.named[r.slug]?.includes(ref)
    && (!(ref in r.settled) || o.ask.row_text?.[ref] === texts[ref])));
  let at = null, a = null;
  if (repos.length) {
    const kept = old.find(covers), home = kept?.h ?? repos[0];
    a = askFor(repos, { short: kept ? releaseOf(kept.ask) : short, texts, home: home.slug, names: namesFor(homes.map((h) => h.slug)) });
    at = { home, id: kept && reviseDrift(home.state, kept.ask.id, a) ? kept.ask.id
      : addAsk(home.state, a.text, Date.now(), { rows: a.rows, rowText: a.rowText, repos: a.repos, settles: 'drift', contract: a.contract }).id };
  }
  for (const o of old) if (o.h.state !== at?.home.state || o.ask.id !== at.id) settleDrift(o.h.state, (x) => x.id === o.ask.id);
  if (!a) return null;
  return repos.length === 1 && at.home.slug === repos[0].slug
    ? `${at.home.slug} lacks ${a.rows.length} config row(s) this release has that need the person (${a.rows.join(', ')}), now on its needs-you list as ask:${at.id}`
    : `${repos.length} repo(s) lack ${a.rows.length} config row(s) this release has that need the person (${repos.map((r) => `${r.slug}: ${a.repos[r.slug].join(', ')}`).join('; ')}), now one item on ${at.home.slug}'s needs-you list as ask:${at.id}`;
}

// The drift asks on repo `slug`'s list (`state`, its `config`), and those on another configured repo's that
// name it, each reread against the config of every repo it names: a row a config now has, or a repo no
// longer configured, leaves the ask, and one left naming nothing goes. A repo whose config cannot be read
// keeps its rows on it.   -> one line per ask changed, and per repo not read
export function recheckDrift({ slug, state, config, template }) {
  const configured = E.configuredRepos();
  const own = { slug: slug ?? '', state, config };
  const repos = [own, ...configured.filter((r) => r.slug !== slug).map((r) => ({ slug: r.slug, config: r.config, state: E.batchPaths(r.slug).state }))];
  const names = namesFor(configured.map((r) => r.slug));
  const missingIn = new Map(), lines = [];
  // The rows of `rows` repo `s`'s config still lacks.
  const lacking = (r, rows) => {
    if (!missingIn.has(r)) missingIn.set(r, E.configDrift({ config: r.config, ...(template ? { template } : {}) }).missing);
    return missingIn.get(r).filter((m) => rows.includes(rowRef(m)));
  };
  for (const h of repos) {
    for (const ask of readAsks(h.state).filter((x) => isDrift(x) && (h === own || own.slug in reposOf(x, h.slug)))) {
      const left = [], gone = [];
      for (const [s, rows] of Object.entries(reposOf(ask, h.slug))) {
        const r = repos.find((x) => x.slug === s);
        let missing = [];
        try { if (r) missing = lacking(r, rows); } catch (e) {
          left.push(heldRows(s, r.state, rows));
          lines.push(`needs-you: ask ${ask.id} keeps ${rows.join(', ')} for ${s ? names(s) : 'this repo'}, whose config could not be read (${String(e?.message ?? e).split('\n')[0]})`);
          continue;
        }
        if (missing.length) left.push({ slug: s, missing, settled: settledOrNone(r.state) });
        const refs = missing.map(rowRef), set = rows.filter((x) => !refs.includes(x));
        if (set.length) gone.push(`${set.join(', ')} for ${s ? names(s) : 'this repo'}`);
      }
      if (!gone.length) continue;
      const which = `ask ${ask.id}${h === own ? '' : ` on ${names(h.slug)}'s list`}`;
      if (!left.length) {
        if (settleDrift(h.state, (x) => x.id === ask.id).length) lines.push(`needs-you: ${which} dropped, as the config now has the rows it named (${ask.rows.join(', ')})`);
        continue;
      }
      const texts = Object.fromEntries(left.flatMap((r) => r.missing.map((m) => [rowRef(m), ask.row_text?.[rowRef(m)] ?? rowText(m, template)])));
      if (reviseDrift(h.state, ask.id, askFor(left, { short: releaseOf(ask), texts, home: h.slug, names }))) lines.push(`needs-you: ${which} no longer asks about ${gone.join('; ')}: the config now has it`);
    }
  }
  return lines;
}

// For each configured repo, sets the rows desk can; then replaces the drift asks with the one current ask for
// them all (none where nothing is missing). -> one line per repo desk set rows in and one for the ask, or
// one that says none has any drift.
// `upToDate(ghRepo, slug)` says whether the repo's branch must be up to date (true, false or null),
// read only for a repo that lacks §4 Stale-check paths: GitHub's protection, else the config's
// §4 Branch protection row (which /desk-setup wrote from it, so it can be stale).
const upToDateOf = (cfgRoot) => (ghRepo, slug) => liveUpToDate(ghRepo)
  ?? rowUpToDate((() => { try { return E.repoConfigValue(slug, 'branch-protection', ...(cfgRoot ? [cfgRoot] : [])); } catch { return null; } })());
export function recordDriftAsks({ short = null, repos = E.configuredRepos(), template, cfgRoot = null, upToDate = upToDateOf(cfgRoot) } = {}) {
  const lines = [], found = [], unread = [];
  for (const { slug, config, ghRepo = slug.replace('__', '/') } of repos) {
    if (!existsSync(config)) continue;
    // Each repo on its own: a config or an asks file one cannot read leaves the others asked about.
    try {
      const root = (() => { try { return E.configFileRoot(config); } catch { return null; } })();
      const state = E.batchPaths(slug).state;
      let known;
      const drift = driftRows(config, { root, template, devDirs: devDirsOf(slug, cfgRoot), upToDate: () => (known === undefined ? (known = upToDate(ghRepo, slug)) : known) });
      const { done: set, failed, unlogged } = drift.taken.length ? takeRows(config, drift.taken, { slug, state, short, template }) : { done: [], failed: [], unlogged: [] };
      if (set.length) lines.push(`${slug} had ${set.length} config row(s) desk set itself, each noted as desk's${unlogged.length ? '' : ' and in the check-in digest'} (${set.join('; ')})`);
      if (unlogged.length) lines.push(`${slug}'s decision log could not be written for ${unlogged.join('; ')}: the check-in digest does not list ${unlogged.length === 1 ? 'it' : 'them'}`);
      for (const f of failed.filter((x) => x.was)) lines.push(`${slug}'s ${rowRef(f.m)} is still ${f.was}, which an earlier install set by mistake: it could not be changed (${f.why.split('\n')[0]})`);
      // A missing row desk could not write goes to the person with the rest.
      const rest = [...drift.left, ...failed.filter((x) => !x.was).map((f) => f.m)];
      const texts = Object.fromEntries(rest.map((m) => [rowRef(m), rowText(m, template)]));
      const settled = settledRows(state, texts);
      // A row whose text is as it was answered is settled, and left out.
      found.push({ slug, state, settled, texts, missing: rest.filter((m) => settled[rowRef(m)] !== texts[rowRef(m)]) });
    } catch (e) {
      unread.push({ slug, state: E.batchPaths(slug).state });
      lines.push(`${slug}'s drift could not be checked or recorded (${String(e?.message ?? e).split('\n')[0]})`);
    }
  }
  try {
    const line = placeAsk(found, unread, repos.map(({ slug }) => ({ slug, state: E.batchPaths(slug).state })), { short, template });
    if (line) lines.push(line);
  } catch (e) { lines.push(`the config rows that need the person could not be put on needs-you (${String(e?.message ?? e).split('\n')[0]})`); }
  return lines.length ? lines : ['no configured repo lacks a config row this release has that you have not answered'];
}

if (isMain(import.meta.url, process.argv[1])) {
  const commit = process.argv[2];
  for (const l of recordDriftAsks({ short: commit ? commit.slice(0, 8) : null })) console.log(l);
}
