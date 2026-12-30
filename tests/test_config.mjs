// suite: config values (list items, trailing notes)
// layer: L2
// budget: 45 DS-1418 (36 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
// covers: desk/bin/ci-commands.mjs desk/bin/required-rules.mjs desk/bin/waiver-label.mjs
// Config value cells: one item per backtick span, except spans inside a trailing parenthesised note.
import {
  ciCheckLine,
  requiredCommands,
  uncoveredCommands,
} from '../desk/bin/ci-commands.mjs';
import {
  MACHINE_FALLBACK,
  ROWS,
  TYPES,
  checkRow,
  coverage,
  norm,
  onUnlessOff,
  ownCellPerm,
  parseLocalShare,
  parseRow,
  parseWorkerLocation,
  requiredFieldsByType,
  requiredFieldsIn,
} from '../desk/bin/config-schema.mjs';
import {
  CONFIG_ROWS,
  PATH_VARS,
  appGapLines,
  appPermissionGaps,
  cellItems,
  clerkSecretKeyIn,
  configRows,
  declaredRows,
  endpointModelWhy,
  isClerkDevKey,
  parseConfigFile,
} from '../desk/bin/desk-env.mjs';
import { waiverLabelsIn } from '../desk/bin/waiver-label.mjs';
import { scratch } from './scratch.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const items = (cell) => cellItems(cell).join(' | ');

t('a note with backticks adds no item', items('`ABC` (not `parent`)'), 'ABC');
t('a list keeps every span before the note', items('`A` `B, C` (two `items`)'), 'A | B, C');
t('a note without backticks', items('`ABC` (the main project)'), 'ABC');
t('nested parens in the note', items('`ABC` (not `x` (or `y`))'), 'ABC');
t('parens inside a span are value text', items('`P[0-9]+(-FIX)?` (planning `ids`)'), 'P[0-9]+(-FIX)?');
t('a span ending in a paren, no note', items('`foo (bar)`'), 'foo (bar)');
t('a mid-cell parenthesis is not trailing', items('`A` (x) `B`'), 'A | B');
t('a note-only cell is left whole', items('(`a`)'), 'a');
t('doubled display backticks', items('`` `A` `B` `` (see `C`)'), 'A | B');
t('no spans: the cell is the item', items('none (no tracker)'), 'none (no tracker)');
t('DS-844 AC3 a note holding a fenced example in runs of three backticks adds no item', items('`a` `b` (write ```evidence``` as ```` ```evidence ```` then `c`)'), 'a | b');
t('DS-844 AC3 an unclosed run in the note is text, not a span', items('`a` (one ``` here, `c`)'), 'a');
t('DS-844 a note inside the doubled display form adds no item', items('`` `ABC` (not `parent`) ``'), 'ABC');
t('DS-844 a none row copied in the doubled display form with its note is none alone', items('`` `none` (not `pr-evidence.yml`) ``'), 'none');
t('DS-844 only the one trailing note is stripped: a parenthesis before it keeps its items', items('`Lint` (CI build: `Build`) (names from GitHub)'), 'Lint | Build');
t('DS-844 a note after the doubled display form is the one note: a parenthesis inside keeps its items', items('`` `Lint` (CI build: `Build`) `` (names from GitHub)'), 'Lint | Build');
// #770: a note quoting a run of three or four backticks keeps the spans in step, as CommonMark reads them.
t('#770 a note quoting a fenced block adds no item', items('`none` (it carries a fenced ```` ```evidence ```` block, as `` `<file>.yml` ``)'), 'none');
t('#770 an unclosed run is plain text', items('`A` (a stray ``` here)'), 'A');

// The rows that are on unless `off`: gap place lists, the shared cause, the shadow review of cloud PRs.
t('issue-1981 AC2 DS-2057 AC6 DS-2056 AC7 only off is off', ['off', ' Off ', 'on', '', null, undefined, 'maybe'].map(onUnlessOff).join(), 'false,false,true,true,true,true,true');

// #770: every template row whose value starts `TODO`, answered `none` with the template's note kept,
// reads as `none` alone, as the pass's configValues does.
{
  const tpl = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk-config.md'), 'utf8');
  const bad = [];
  for (const line of tpl.split('\n')) {
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    const at = cells.findIndex((c, i) => i > 0 && c.startsWith('`TODO`'));
    if (at < 0) continue;
    const got = cellItems(cells[at].replace('`TODO`', '`none`'));
    if (got.length !== 1 || got[0] !== 'none') bad.push(`${cells[0]}: ${JSON.stringify(got)}`);
  }
  t('#770 every TODO row answered none, its note kept, reads none alone', bad.join(' / '), '');
}

// End to end: `desk-env list` on a §4 row that carries a note.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-env-cli.mjs');
const MODULE = join(ROOT, 'desk', 'bin', 'desk-env.mjs');
const T = scratch('desk-config-');
const cfg = join(T, 'config.md');
writeFileSync(cfg, '## 4. Tracker\n\n| Field | Value |\n|---|---|\n'
  + '| Other work id patterns | `BUG-[0-9]+` `P[0-9]+-M[0-9]+(-FIX)?-[0-9]+` (not `roadmap-fw-3xx`) |\n');
const out = execFileSync('node', [BIN, 'list', 'work-id-patterns'], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: cfg, DESK_MACHINE: join(T, 'none.md'), HOME: T } }).trim();
t('desk-env list skips the note', out.split('\n').join(' | '), 'BUG-[0-9]+ | P[0-9]+-M[0-9]+(-FIX)?-[0-9]+');

// The design rows, by key: §2's value column sits before its Notes column.
const design = join(T, 'design.md');
writeFileSync(design, '## 2. Paths on your machine\n\n| Field | Value | Notes |\n|---|---|---|\n'
  + '| Design canvases directory | `docs/design/` | committed, not `~/Downloads/` |\n\n'
  + '## 5. Conventions\n\n| Field | Value |\n|---|---|\n'
  + '| Breakpoints | `375` `768` `1024` `1280` `1920` (from `scripts/audit.ts:65`) |\n'
  + '| Design system | `src/styles/tokens.css` `DESIGN.md` |\n');
const env = { ...process.env, DESK_CONFIG: design, DESK_MACHINE: join(T, 'none.md'), HOME: T };
const run = (...a) => execFileSync('node', [BIN, ...a], { encoding: 'utf8', env }).trim().split('\n').join(' | ');
t('design-dir reads the value column', run('get', 'design-dir'), 'docs/design/');
t('breakpoints lists every width', run('list', 'breakpoints'), '375 | 768 | 1024 | 1280 | 1920');
t('design-system lists every file', run('list', 'design-system'), 'src/styles/tokens.css | DESIGN.md');
t('DS-1290 AC10 a config with no cloud-design-fetch row reads unknown', run('get', 'cloud-design-fetch'), 'unknown');
{
  const fetchRow = (v) => {
    const c = join(T, 'cloud-fetch.md');
    writeFileSync(c, `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Cloud sessions fetch design refs | \`unknown\` | \`${v}\` |\n`);
    return execFileSync('node', [BIN, 'get', 'cloud-design-fetch'], { encoding: 'utf8', env: { ...env, DESK_CONFIG: c } }).trim();
  };
  t('DS-1290 a set cloud-design-fetch row reads as set', [fetchRow('yes'), fetchRow('no'), fetchRow('unknown')].join(' '), 'yes no unknown');
  t('DS-1290 a cloud-design-fetch value other than yes or no reads unknown', [fetchRow('TODO'), fetchRow('maybe')].join(' '), 'unknown unknown');
}
{
  const roundRow = (v) => {
    const c = join(T, 'review-round.md');
    writeFileSync(c, `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Review tries: only on a change | \`report\` | \`${v}\` |\n`);
    return execFileSync('node', [BIN, 'get', 'review-round-change'], { encoding: 'utf8', env: { ...env, DESK_CONFIG: c } }).trim();
  };
  t('DS-1834 AC5 a set review-round-change row reads as set', ['off', 'report', 'on'].map(roundRow).join(' '), 'off report on');
  const tpl = readFileSync(join(ROOT, 'desk-config.md'), 'utf8').split('\n').find((l) => l.startsWith('| Review tries: only on a change |'));
  t('DS-1834 AC5 /desk-setup offers report first', tpl?.split('|')[2].trim(), '`report`');
}

// `none` stands alone: beside another item it is a note in backticks, refused rather than run.
const tool = join(T, 'tool.md');
writeFileSync(tool, '## 4. Toolchain\n\n| Field | Value |\n|---|---|\n'
  + '| Install | `none` — `./install.sh` installs to your machine |\n'
  + '| Unit tests | `none` (`./install.sh` is not a suite) |\n'
  + '| Lint | `none` |\n');
const toolEnv = { ...process.env, DESK_CONFIG: tool, DESK_MACHINE: join(T, 'none.md'), HOME: T };
const refused = (...a) => {
  try { execFileSync('node', [BIN, ...a], { encoding: 'utf8', env: toolEnv, stdio: 'pipe' }); return 'exit 0'; }
  catch (e) { return `exit ${e.status}: ${String(e.stderr).trim()}`; }
};
for (const sub of ['cmds', 'list']) {
  const r = refused(sub, 'install-cmd');
  t(`${sub} refuses a mixed none row`, /^exit 4: .*§4 "Install" mixes `none` with other items \(none \| \.\/install\.sh\).*move the note out of backticks/.test(r), true);
}
const plain = (...a) => execFileSync('node', [BIN, ...a], { encoding: 'utf8', env: toolEnv }).trim();
t('cmds prints nothing for a plain none', plain('cmds', 'lint-cmd'), '');
t('list prints a plain none', plain('list', 'lint-cmd'), 'none');
t('a backticked note in trailing parens is still one none', plain('cmds', 'test-cmd'), '');

// DS-1605 AC1: §4 Timezone tests holds one `<zone>: [<dir>: ]<command>` per zone; cmds prints ZONE, DIR, CMD.
const tzRow = ROWS.find((e) => e.id === 'tz-test-cmd');
t('DS-1605 AC1 Timezone tests is a §4 list row', `${tzRow?.section} ${tzRow?.kind} ${tzRow?.label}`, '4 list Timezone tests');
t('DS-1605 AC1 zone items parse, a directory included', JSON.stringify(checkRow(tzRow, ['UTC: pnpm jest', 'America/New_York: apps/web: pnpm jest --selectProjects ny']).value),
  JSON.stringify([{ zone: 'UTC', dir: '.', cmd: 'pnpm jest' }, { zone: 'America/New_York', dir: 'apps/web', cmd: 'pnpm jest --selectProjects ny' }]));
t('DS-1605 AC1 an unknown zone, a missing command or a bare command is refused',
  ['Mars/Olympus: pnpm jest', 'UTC:', 'pnpm jest', '../x: pnpm jest'].map((x) => checkRow(tzRow, [x]).errors.length).join(' '), '1 1 1 1');
const tzCfg = join(T, 'tz.md');
writeFileSync(tzCfg, '## 4. Toolchain\n\n| Field | Value |\n|---|---|\n| Timezone tests | `UTC: pnpm jest` `America/New_York: apps/web: pnpm jest` |\n');
const tzEnv = { ...process.env, DESK_CONFIG: tzCfg, DESK_MACHINE: join(T, 'none.md'), HOME: T };
t('DS-1605 AC1 cmds tz-test-cmd prints ZONE<TAB>DIR<TAB>CMD per item', execFileSync('node', [BIN, 'cmds', 'tz-test-cmd'], { encoding: 'utf8', env: tzEnv }),
  'UTC\t.\tpnpm jest\nAmerica/New_York\tapps/web\tpnpm jest\n');

// The shipped template with every TODO answered none: each row reads as none alone through `list`,
// as it does through `get`, though a note may hold backtick runs of any length.
const answered = join(T, 'answered-none.md');
writeFileSync(answered, readFileSync(join(ROOT, 'desk-config.md'), 'utf8').replaceAll('`TODO`', '`none`'));
const answeredEnv = { ...process.env, DESK_CONFIG: answered, DESK_MACHINE: join(T, 'none.md'), HOME: T };
const evidence = (() => {
  try { return `exit 0: ${execFileSync('node', [BIN, 'list', 'evidence-workflow'], { encoding: 'utf8', env: answeredEnv, stdio: 'pipe' }).trim()}`; }
  catch (e) { return `exit ${e.status}: ${String(e.stderr).trim()}`; }
})();
t('DS-844 AC1 the template Evidence workflow cell answered none lists none alone', evidence, 'exit 0: none');
// Which rows the template leaves TODO is read from a copy answered with a marker no reader treats as
// none or unset, so a row `get` misreads as anything but none is checked too, not skipped.
const marked = join(T, 'answered-marker.md');
writeFileSync(marked, readFileSync(join(ROOT, 'desk-config.md'), 'utf8').replaceAll('`TODO`', '`DS844ANSWER`'));
const readRows = (file, script) => execFileSync('node', ['--input-type=module', '-e', `
  import { CONFIG_ROWS, configValue, configValues } from ${JSON.stringify(MODULE)};
  ${script}`], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: file, DESK_MACHINE: join(T, 'none.md'), HOME: T } }).trim();
const todoRows = readRows(marked, `console.log(Object.keys(CONFIG_ROWS).filter((id) => !CONFIG_ROWS[id].table && configValue(id) === 'DS844ANSWER').join(' '));`).split(' ').filter(Boolean);
const todoCells = readFileSync(join(ROOT, 'desk-config.md'), 'utf8').split('\n').filter((l) => /^\|.*`TODO`/.test(l)).length;
t('DS-844 AC2 the template rows left TODO are found (at least half its TODO cells)', todoRows.length >= Math.ceil(todoCells / 2) && todoRows.length > 0, true);
const misread = readRows(answered, `
  const bad = [];
  for (const id of ${JSON.stringify(todoRows)}) {
    let got; try { got = [configValue(id), configValues(id)]; } catch (e) { got = e.message; }
    if (JSON.stringify(got) !== '["none",["none"]]') bad.push(id + ' = ' + JSON.stringify(got));
  }
  console.log(bad.join('; '));`);
t(`DS-844 AC2 every template row answered none (${todoRows.length} rows) reads none alone through get and list`, misread, '');

// A `none` beside another item, with no note, is still refused; `ids` names such a row as not readable.
const mixed = join(T, 'mixed.md');
writeFileSync(mixed, '## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Evidence workflow | `none` `pr-evidence.yml` |\n');
const mixedEnv = { ...process.env, DESK_CONFIG: mixed, DESK_MACHINE: join(T, 'none.md'), HOME: T };
const mixedList = (() => {
  try { execFileSync('node', [BIN, 'list', 'evidence-workflow'], { encoding: 'utf8', env: mixedEnv, stdio: 'pipe' }); return 'exit 0'; }
  catch (e) { return `exit ${e.status}: ${/mixes `none` with other items \(none \| pr-evidence\.yml\)/.test(String(e.stderr))}`; }
})();
t('DS-844 AC4 none beside pr-evidence.yml is still refused', mixedList, 'exit 4: true');
const idsLine = execFileSync('node', [BIN, 'ids'], { encoding: 'utf8', env: mixedEnv }).split('\n').find((l) => l.startsWith('get  evidence-workflow '));
t('DS-844 AC5 ids names a row get and list read differently as not readable', /= \(not readable: .*mixes `none`/.test(idsLine ?? ''), true);

// The worker rows: known ids, `no` when the row is missing, read by key when it is there.
const perms = join(T, 'perms.md');
writeFileSync(perms, '## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n'
  + '| `worker-screenshots` | Capture | `ask` | `yes` |\n| `worker-local-services` | Start | `ask` | `ask` |\n'
  + '| `jira-comment` | Comment | `yes` | `yes` |\n');
const perm = (id) => execFileSync('node', [BIN, 'perm', id], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: perms, DESK_MACHINE: join(T, 'none.md'), HOME: T } }).trim();
t('worker-dependency-install missing reads as no', perm('worker-dependency-install'), 'no');
t('worker-screenshots reads its row', perm('worker-screenshots'), 'yes');
t('worker-local-services reads its row', perm('worker-local-services'), 'ask');
t('AC2 jira-comment yes reads as yes', perm('jira-comment'), 'yes');
t('AC3 jira-comment missing reads as no', execFileSync('node', [BIN, 'perm', 'jira-comment'], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: tool, DESK_MACHINE: join(T, 'none.md'), HOME: T } }).trim(), 'no');

// Outside any repo there is no config: a permission is refused unread, never read as `no`.
const away = scratch('desk-norepo-');
const awayEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|GIT_)/.test(k)));
Object.assign(awayEnv, { HOME: away, DESK_CONFIG_ROOT: join(away, 'cfg'), DESK_MACHINE: join(away, 'none.md') });
const outside = (args) => {
  try { return { code: 0, out: execFileSync('node', args, { encoding: 'utf8', env: awayEnv, cwd: away, stdio: 'pipe' }).trim(), err: '' }; }
  catch (e) { return { code: e.status, out: String(e.stdout).trim(), err: String(e.stderr).trim() }; }
};
let o = outside([BIN, 'perm', 'jira-comment']);
t('AC1 perm outside a repo exits 3', o.code, 3);
t('AC1 and says no repo config was found', /no repo config found/.test(o.err), true);
t('AC1 and prints neither yes nor no', o.out, '');
o = outside(['--input-type=module', '-e', `import { permission } from ${JSON.stringify(MODULE)}; console.log(permission('jira-comment'));`]);
t('AC4 permission() with no config throws', o.code !== 0 && o.out === '', true);
t('AC4 and names the missing config', /no repo config found/.test(o.err), true);
rmSync(away, { recursive: true, force: true });

// `desk-env drift`: rows the template has that a config lacks, `ask` rows an unattended batch parks
// on, and a settings file that starts sessions in dontAsk.
const tpl = join(T, 'template.md');
const P3 = '## 3. Permissions\n\n### Git\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n';
const B3 = '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n';
const P2 = '## 2. Paths\n\n| Field | Value | Notes |\n|---|---|---|\n';
const P4 = '## 4. Tracker\n\n| Field | Value |\n|---|---|\n';
const rules = '## 3c. Harness rules\n\n| Rule | List | Owning rows | Added |\n|---|---|---|---|\n| `Bash(x)` | allow | `git-push` | 2026-10-21 |\n\n';
const row3 = (k, v) => `| \`${k}\` | cap | \`yes\` | \`${v}\` |\n`;
writeFileSync(tpl, `${P3}${['autopilot-workers', 'git-push', 'pr-ready', 'pr-merge-green', 'batch-base-push'].map((k) => row3(k, 'TODO')).join('')}\n`
  + `${B3}| Worker models | \`default\` | \`TODO\` |\n| Check-in times | \`08:00, 17:00\` | \`TODO\` |\n\n${rules}`
  + `${P2}| Primary repo root | \`TODO\` | |\n\n${P4}| Branch protection | \`TODO\` |\n`);
const repoDir = join(T, 'repo');
mkdirSync(join(repoDir, '.claude'), { recursive: true });
const conf = ({ omit = [], perms = {}, protection = 'ruleset main', b3 = true, b3rows = '' } = {}) => {
  const base = ['autopilot-workers', 'git-push', 'pr-ready', 'pr-merge-green', 'batch-base-push'];
  const keys = [...base, ...Object.keys(perms).filter((k) => !base.includes(k))].filter((k) => !omit.includes(k));
  return `${P3}${keys.map((k) => row3(k, perms[k] ?? 'yes')).join('')}\n`
    + `${B3}${b3 ? '| Worker models | `default` | `default` |\n' : ''}| Check-in times | \`08:00, 17:00\` | \`08:00\` |\n${b3rows}\n`
    + `${P2}| Primary repo root | \`${repoDir}\` | |\n\n${P4}| Branch protection | \`${protection}\` |\n`;
};
const driftEnv = (extra) => ({ ...process.env, DESK_CONFIG_TEMPLATE: tpl, DESK_MACHINE: join(T, 'none.md'), HOME: T, DESK_REPO_DIR: T, ...extra });
const drift = (body, ...args) => {
  const c = join(T, 'drift.md');
  writeFileSync(c, body);
  try { return { code: 0, out: execFileSync('node', [BIN, 'drift', ...args], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c }), stdio: 'pipe' }).trim() }; }
  catch (e) { return { code: e.status, out: String(e.stdout).trim(), err: String(e.stderr).trim() }; }
};

let d = drift(conf());
t('AC6 a config with no drift says so', d.out, 'no drift');
t('AC6 and exits 0', d.code, 0);
d = drift(conf({ omit: ['batch-base-push'], b3: false }));
t('AC3 a missing §3 row is named with its section', d.out.includes('MISSING  §3 batch-base-push'), true);
t('AC3 a missing §3b row is named with its section', d.out.includes('MISSING  §3b "Worker models"'), true);
t('AC3 only the missing rows are reported', d.out.split('\n').length, 2);
t('AC3 and exits 1', d.code, 1);
d = drift(conf({ perms: { 'pr-ready': 'ask' } }));
t('AC4 pr-ready at ask stalls an unattended batch', d.out.split('\n').length === 1 && d.out.startsWith('STALLS   §3 pr-ready is ask'), true);
t('AC4 and exits 1', d.code, 1);
t('AC4 a no is a decision, not a stall', drift(conf({ perms: { 'pr-ready': 'no' } })).out, 'no drift');
t('AC4 no workers, no stall', drift(conf({ perms: { 'autopilot-workers': 'no', 'pr-ready': 'ask', 'git-push': 'ask' } })).out, 'no drift');
t('pr-merge-green at ask stalls on a protected repo', /STALLS {3}§3 pr-merge-green/.test(drift(conf({ perms: { 'pr-merge-green': 'ask' } })).out), true);
t('AC2 pr-merge-green at ask is expected on an unprotected repo', drift(conf({ perms: { 'pr-merge-green': 'ask' }, protection: 'none' })).out, 'no drift');
writeFileSync(join(repoDir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'dontAsk' } }));
d = drift(conf());
t('AC5 a dontAsk settings file is named', d.out, `DONTASK  ${join(repoDir, '.claude', 'settings.local.json')}: defaultMode is dontAsk: the orchestrator cannot ask questions or run monitors`);
t('AC5 and exits 1', d.code, 1);
writeFileSync(join(repoDir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
t('another defaultMode is not drift', drift(conf()).out, 'no drift');

// DS-1135 the doctor names a §3 grant GitHub's own settings make inert, and lists each §3 row's asks.
const { githubGrantDrift, driftLines, askRows, askVolume } = await import('../desk/bin/desk-env.mjs');
const P0 = '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n\n';
let grantN = 0;
const grantCfg = (v, { repo = true } = {}) => { const c = join(T, `grant-${grantN++}.md`); writeFileSync(c, `${repo ? P0 : ''}${conf({ perms: { 'pr-auto-merge': v } })}`); return parseConfigFile(c); };
let ghReads = [];
const gh = (settings) => (repo) => { ghReads.push(repo); return settings; };
const autoOff = { allow_auto_merge: false };
const grantOut = (v, settings, opts) => driftLines({ missing: [], stalls: [], grants: githubGrantDrift(grantCfg(v, opts), gh(settings)) }).join('\n');
t('DS-1135 AC1 pr-auto-merge yes with auto-merge off in GitHub is one GRANT line naming both values', grantOut('yes', autoOff),
  "GRANT    §3 pr-auto-merge is yes, but auto-merge is off in acme/widgets's GitHub settings (allow_auto_merge false), so the grant does nothing: set the row to no, or turn auto-merge on in GitHub");
t('DS-1135 AC1 and it reads the repo §0 names', ghReads.join(), 'acme/widgets');
t('DS-1135 AC1 at ask it is inert too, and says ask', grantOut('ask', autoOff).startsWith('GRANT    §3 pr-auto-merge is ask, but auto-merge is off'), true);
t('DS-1135 AC1 auto-merge on in GitHub is not drift', grantOut('yes', { allow_auto_merge: true }), 'no drift');
t('DS-1135 AC1 settings gh cannot read are unknown, not off', grantOut('yes', null), 'no drift');
ghReads = [];
t('DS-1135 AC1 a row at no is not drift, and GitHub is not read', `${grantOut('no', autoOff)} ${ghReads.length}`, 'no drift 0');
t('DS-1135 AC1 with no §0 GitHub repo, GitHub is not read', `${grantOut('yes', autoOff, { repo: false })} ${ghReads.length}`, 'no drift 0');
// The command itself, reading GitHub through a gh first on PATH that answers repos/acme/widgets with
// the given body, or fails.
const ghDrift = (v, answer) => {
  const bin = join(T, `gh-${grantN++}`);
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nif [ "$1 $2" = "api repos/acme/widgets" ] && [ -n '${answer}' ]; then echo '${answer}'; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  const c = join(T, `grant-${grantN++}.md`);
  writeFileSync(c, `${P0}${conf({ perms: { 'pr-auto-merge': v } })}`);
  const r = spawnSync('node', [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c, PATH: `${bin}:${process.env.PATH}` }) });
  return { code: r.status, out: r.stdout.trim() };
};
d = ghDrift('yes', '{"allow_auto_merge":false}');
t('DS-1135 AC1 desk-env drift reads GitHub with gh and names the inert grant', d.out.startsWith('GRANT    §3 pr-auto-merge is yes, but auto-merge is off in acme/widgets'), true);
t('DS-1135 AC1 and exits 1', d.code, 1);
t('DS-1135 AC1 desk-env drift with auto-merge on in GitHub is not drift', ghDrift('yes', '{"allow_auto_merge":true}').out, 'no drift');
d = ghDrift('yes', '');
t('DS-1135 AC1 desk-env drift where gh fails is not drift, and exits 0', `${d.out} ${d.code}`, 'no drift 0');

// DS-2096 AC4: a check that runs on PRs, neither required by GitHub's rules nor advisory, is a NOTREQUIRED
// line. The rules are the shape GitHub gave for bigbenjoman/desk-skills on 2026-12-29.
{
  const { requiredByGitHub, requiredReader, notRequired, notRequiredLine } = await import('../desk/bin/required-rules.mjs');
  const RULES = [{ type: 'deletion' }, { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'tests' }] } }];
  const OFF = { protected: true, protection: { enabled: false, required_status_checks: { checks: [], contexts: [], enforcement_level: 'off' } } };
  const api = (rules, branch, seen = []) => (path) => { seen.push(path); const v = path.includes('/rules/') ? rules : branch; if (v instanceof Error) throw v; return v; };
  const read = (rules, branch) => JSON.stringify(requiredByGitHub('acme/widgets', 'main', api(rules, branch)));
  t('DS-2096 a ruleset\'s required checks are read', read(RULES, OFF), '{"names":["tests"]}');
  t('DS-2096 with classic protection\'s, each once', read(RULES, { protected: true, protection: { enabled: true, required_status_checks: { contexts: ['tests', 'lint'], checks: [{ context: 'lint' }] } } }), '{"names":["tests","lint"]}');
  t('DS-2096 an unprotected branch requires none', read([], { protected: false }), '{"names":[]}');
  t('DS-2096 AC6 a refused read, no list, or a protected branch that does not say how, is unread, never "none required"',
    [read(new Error('gh api: HTTP 502'), OFF), read({ message: 'x' }, OFF), read(RULES, { protected: true })].map((x) => Object.keys(JSON.parse(x)).join()).join(), 'unread,unread,unread');
  const seen = [], once = requiredReader('acme/widgets', api(RULES, OFF, seen));
  once('feat/a'); once('feat/a');
  t('DS-2096 a pass reads a branch\'s rules once', seen.join(), 'repos/acme/widgets/rules/branches/feat%2Fa?per_page=100,repos/acme/widgets/branches/feat%2Fa');

  const cfg = (rows) => { const c = join(T, `req-${grantN++}.md`); writeFileSync(c, `${P0}${conf()}${rows}`); return parseConfigFile(c); };
  const ran = (...names) => ({ required: () => ({ names: ['tests'] }), checks: () => names.map((n) => ({ name: n, workflow: n === 'e2e' ? 'Nightly' : null })) });
  const line = (parsed, reads) => { const x = notRequired(parsed, reads); return driftLines({ missing: [], stalls: [], optional: x && notRequiredLine(x) }).join('\n'); };
  t('DS-2096 AC4 drift names it', line(cfg('| Advisory checks | `Nightly` `docs` |\n'), ran('tests', 'Deploy preview', 'docs', 'e2e', 'Deploy preview')),
    'NOTREQUIRED "Deploy preview" runs on PRs, but GitHub\'s rules for main do not require it and §4 Advisory checks does not name it, so it holds a PR in draft and unmerged while red, an outage included: list it under §4 Advisory checks if it should not');
  t('DS-2096 AC4 one §4 Required checks names is named too, saying so', /^NOTREQUIRED "a", "b" run on PRs.*\(§4 Required checks names "b": take it out of that row first\)$/.test(line(cfg('| Required checks | `tests` `b` |\n'), ran('b', 'a'))), true);
  t('DS-2096 AC4 and one §4 Merge extra checks names, which advisory alone does not free', /\(§4 Merge extra checks names "a": take it out of that row first\)$/.test(line(cfg('| Merge extra checks | `a` |\n'), ran('a'))), true);
  t('DS-2096 AC4 every check required or advisory is no drift', line(cfg('| Advisory checks | `docs` |\n'), ran('tests', 'docs')), 'no drift');
  t('DS-2096 AC4 rules or checks GitHub does not give are unknown, not drift', [line(cfg(''), { ...ran('x'), required: () => ({ unread: 'x' }) }), line(cfg(''), { ...ran('x'), checks: () => { throw new Error('x'); } })].join(), 'no drift,no drift');

  // The command itself, through a gh first on PATH that answers the three reads.
  const bin = join(T, `gh-${grantN++}`), c = join(T, `req-${grantN++}.md`);
  mkdirSync(bin);
  const node = (name, conclusion = 'SUCCESS') => ({ __typename: 'CheckRun', name, conclusion, checkSuite: { workflowRun: { workflow: { name: 'ci' } } } });
  const prs = { data: { repository: { pullRequests: { nodes: [{ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [node('tests'), node('shard ${{ matrix.n }}', 'SKIPPED'), { __typename: 'StatusContext', context: 'Vercel' }] } } } }] } }, { commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }] } } } };
  for (const [f, v] of [['rules', RULES], ['branch', OFF], ['prs', prs]]) writeFileSync(join(bin, f), JSON.stringify(v));
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *rules/branches/main*) cat '${bin}/rules';;\n  *branches/main*) cat '${bin}/branch';;\n  *graphql*) cat >/dev/null; cat '${bin}/prs';;\n  *) exit 1;;\nesac\n`, { mode: 0o755 });
  writeFileSync(c, `${P0}${conf()}`);
  const r = spawnSync('node', [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c, PATH: `${bin}:${process.env.PATH}` }) });
  t('DS-2096 AC4 desk-env drift prints the line for what the latest PRs ran, a skipped check left out, and exits 1', `${r.stdout.trim().split(' runs on PRs')[0]} ${r.status}`, 'NOTREQUIRED "Vercel" 1');
}

t('DS-1135 AC3 a row at yes, no, never or unset asks nothing', ['yes', 'no', 'never', 'unset'].map((v) => askVolume(v, true)).join(' | '),
  'no asks: done without asking | no asks: never done | no asks: never done | no asks: reads as no, so never done');
t('DS-1135 AC3 a row at ask asks once per use, and stalls a worker only with autopilot-workers yes', `${askVolume('ask', true)} | ${askVolume('ask', false)}`,
  'one ask per use, each one stalling a worker until you answer | one ask per use');
t('DS-1135 AC3 a row at stop waits on each use', askVolume('stop', true), 'one stop per use: desk writes it up and waits for you');
t('DS-1135 AC3 branch-delete at merged deletes merged branches unasked', askVolume('merged', true), 'no asks: done without asking, for merged branches only');
const rowsCfg = join(T, 'rows.md');
writeFileSync(rowsCfg, conf({ perms: { 'batch-base-push': 'ask', 'pr-ready': 'TODO', 'autopilot-worker-mode': 'dontAsk + generated allow-list', 'branch-delete': 'merged' } }));
t('DS-1135 AC3 a TODO row is unset, a row\'s own extra value is kept, and a row holding no permission is left out', askRows(parseConfigFile(rowsCfg)).map((r) => `${r.key}=${r.value}`).join(' '),
  'autopilot-workers=yes git-push=yes pr-ready=unset pr-merge-green=yes batch-base-push=ask branch-delete=merged');
d = drift(conf({ perms: { 'batch-base-push': 'ask' } }), '--rows');
t('DS-1135 AC3 drift --rows lists every §3 row with its expected asks after the drift report', d.out, ['no drift',
  'ASKS     §3 autopilot-workers yes: no asks: done without asking',
  'ASKS     §3 git-push yes: no asks: done without asking',
  'ASKS     §3 pr-ready yes: no asks: done without asking',
  'ASKS     §3 pr-merge-green yes: no asks: done without asking',
  'ASKS     §3 batch-base-push ask: one ask per use, each one stalling a worker until you answer'].join('\n'));
t('DS-1135 AC3 the listing is not drift: it exits 0', d.code, 0);
t('DS-1135 AC3 without --rows there is no listing', drift(conf({ perms: { 'batch-base-push': 'ask' } })).out, 'no drift');

// DS-1176 AC8 the doctor warns where a repo's gateway test key has no provider-side budget, or one that
// would allow more than the repo's monthly budget in a month. The budget listing is stubbed.
{
  const { gatewayBudgetDrift, budgetLine, parseBudgetList, listGatewayBudgets, repoBudgetDrift } = await import('../desk/bin/desk-env.mjs');
  const j = JSON.stringify;
  const src = { keyFile: '~/k', apiKeyId: 'api_key_id_abc', teamId: 'team_1', tokenSecret: 'desk/vercel-token' };
  const budget = (o) => ({ scopeType: 'api-key', scopeId: 'abc', limitAmount: 5, refreshPeriod: 'monthly', active: true, archived: false, ...o });
  const lines = async (budgets, monthlyCents = 500, source = src) => (await gatewayBudgetDrift({ repo: 'ai-agents', source, monthlyCents, list: async () => budgets })).map(budgetLine).join('\n') || 'none';
  t('DS-1176 AC8 a key with no budget is warned of', await lines([budget({ scopeId: 'other' })]),
    "BUDGET   ai-agents's gateway test key api_key_id_abc has no provider-side budget, so only desk's ledger stops its spend: set one that allows at most $5.00 a month");
  t('DS-1176 AC8 an inactive or archived budget is no budget', (await lines([budget({ active: false }), budget({ archived: true })])).includes('has no provider-side budget'), true);
  t('DS-1176 AC8 a monthly budget within the repo\'s monthly budget is no finding', await lines([budget()]), 'none');
  t('DS-1176 AC8 a daily budget that allows more in a month is warned of', await lines([budget({ limitAmount: 1, refreshPeriod: 'daily' })]),
    "BUDGET   ai-agents's gateway test key api_key_id_abc has a daily budget of $1.00, which allows up to $31.00 in a month, over its monthly budget of $5.00: lower it");
  t('DS-1176 AC8 a weekly budget counts the six weeks a month can touch', (await lines([budget({ limitAmount: 1, refreshPeriod: 'weekly' })], 500)).includes('up to $6.00 in a month'), true);
  t('DS-1176 AC8 with several budgets on the key, the tightest one counts', await lines([budget({ limitAmount: 1, refreshPeriod: 'daily' }), budget({ limitAmount: 2 })]), 'none');
  t('DS-1176 AC8 a listing that fails leaves the budget unverified, naming why', (await gatewayBudgetDrift({ repo: 'ai-agents', source: src, monthlyCents: 500, list: async () => { throw new Error('the gateway budget list answered HTTP 403'); } })).map(budgetLine)[0],
    "BUDGET   ai-agents's gateway test key api_key_id_abc has an unverified provider-side budget: the gateway budget list answered HTTP 403");
  t('DS-1176 AC8 a source naming no key id is unverified too', (await lines([], 500, { keyFile: '~/k' })).includes('names no apiKeyId'), true);
  t('DS-1176 AC8 a repo with no gateway source is not checked', (await gatewayBudgetDrift({ repo: 'x', source: undefined, monthlyCents: 0, list: async () => { throw new Error('read'); } })).length, 0);

  // The real listing: one GET per page, its token resolved as the check runs, its body checked field by field.
  const calls = [];
  const pages = [{ budgets: [budget({ limitAmount: '3' })], nextCursor: 'c2' }, { budgets: [budget({ scopeId: 'z' })], nextCursor: null }];
  const fetch = async (url, init) => { calls.push([url, init.headers.Authorization]); return { ok: true, json: async () => pages[calls.length - 1] }; };
  const got = await listGatewayBudgets(src, { fetch, resolveSecret: (id) => (id === 'desk/vercel-token' ? { value: 'tok' } : { error: 'nope' }) });
  t('DS-1176 AC8 the listing reads every page of api-key budgets for the team, with the resolved token', j([got.map((b) => [b.scopeId, b.limitAmount]), calls.map(([u, a]) => [new URL(u).pathname, new URL(u).searchParams.get('scopeType'), new URL(u).searchParams.get('teamId'), new URL(u).searchParams.get('cursor'), a])]),
    j([[['abc', 3], ['z', 5]], [['/ai-gateway/budgets/list', 'api-key', 'team_1', null, 'Bearer tok'], ['/ai-gateway/budgets/list', 'api-key', 'team_1', 'c2', 'Bearer tok']]]));
  const err = async (p) => { try { await p; return 'no error'; } catch (e) { return e.message; } };
  t('DS-1176 AC8 a token that does not resolve reads nothing', await err(listGatewayBudgets(src, { fetch, resolveSecret: () => ({ error: 'AccessDenied' }) })), 'the Vercel token desk/vercel-token could not be resolved: AccessDenied');
  t('DS-1176 AC8 a source with no token secret reads nothing', (await err(listGatewayBudgets({ apiKeyId: 'x' }, { fetch }))).includes('names no tokenSecret'), true);
  t('DS-1176 AC8 a malformed budget is an error, not no budget', (() => { try { parseBudgetList({ budgets: [budget({ refreshPeriod: 'hourly' })] }); return 'read'; } catch (e) { return e.message; } })(), 'unexpected gateway budget list: refreshPeriod "hourly"');

  // drift itself: the repo's source is read from the spend sources on this computer.
  const spend = join(T, 'spend-ac8');
  mkdirSync(spend, { recursive: true });
  writeFileSync(join(spend, 'sources.json'), JSON.stringify({ widgets: { gateway: { keyFile: '~/k' } } }));
  const was = process.env.DESK_SPEND_DIR;
  process.env.DESK_SPEND_DIR = spend;
  const c = join(T, 'ac8.md');
  writeFileSync(c, `${P0}${conf()}`);
  try { t('DS-1176 AC8 drift checks the repo its config names, from its spend source', (await repoBudgetDrift(parseConfigFile(c))).map(budgetLine).join(), "BUDGET   widgets's gateway test key has an unverified provider-side budget: its gateway source names no apiKeyId"); }
  finally { if (was == null) delete process.env.DESK_SPEND_DIR; else process.env.DESK_SPEND_DIR = was; }
  const r = spawnSync(process.execPath, [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c, DESK_SPEND_DIR: spend, PATH: '/usr/bin:/bin' }) });
  t('DS-1176 AC8 desk-env drift prints the BUDGET line and exits 1', `${r.stdout.trim().split('\n').find((l) => l.startsWith('BUDGET')) ? 'BUDGET' : r.stdout + r.stderr} ${r.status}`, 'BUDGET 1');
}

// §4 Suite weight comes from the repo's committed settings (env.DESK_SUITE_WEIGHT in
// .claude/settings.json) over the config's row, and drift names a row that disagrees.
const settings = join(repoDir, '.claude', 'settings.json');
const weight = (body) => {
  const c = join(T, 'weight.md');
  writeFileSync(c, body);
  try { return execFileSync('node', [BIN, 'get', 'suite-weight'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c }), stdio: 'pipe' }).trim(); }
  catch (e) { return `exit ${e.status}`; }
};
const wrow = (v) => `${conf()}| Suite weight | \`${v}\` |\n`;
writeFileSync(settings, JSON.stringify({ env: { DESK_SUITE_WEIGHT: 'light' } }));
t('DS-939 AC1 the committed value reads where the config has no row', weight(conf()), 'light');
t('DS-939 AC1 and wins over a row that disagrees', weight(wrow('heavy')), 'light');
d = drift(wrow('heavy'));
t('DS-939 AC2 a row that disagrees is one drift line naming both values', d.out,
  `WEIGHT   §4 Suite weight is heavy in the config but light in the repo's committed settings (env.DESK_SUITE_WEIGHT in ${settings}), which win: set the row to light or remove it`);
t('DS-939 AC2 and exits 1', d.code, 1);
t('DS-939 AC3 a row that agrees is not drift', drift(wrow('light')).out, 'no drift');
t('DS-939 AC3 and no row is not drift', drift(conf()).out, 'no drift');
writeFileSync(settings, JSON.stringify({ env: { OTHER: 'x' } }));
t('DS-939 AC4 settings without the key read the row', weight(wrow('light')), 'light');
rmSync(settings);
t('DS-939 AC4 with nothing committed the row reads', weight(wrow('light')), 'light');
t('DS-939 AC4 and with no row either, heavy', weight(conf()), 'heavy');
t('DS-939 AC4 nothing committed is not drift', drift(wrow('heavy')).out, 'no drift');

// A §4 command item a worker's settings can never allow is a blocking line naming its row.
const compound = `bash -c 'bash tests/run.sh $(node tests/scope_sections.mjs --json)'`;
d = drift(`${conf()}| Related tests | \`${compound}\` |\n| Lint | \`pnpm lint\` \`rm -rf dist\` |\n`);
t('DS-395 AC4 a compound command item is named with its row', d.out.split('\n')[0],
  `UNLISTED §4 Lint item "rm -rf dist" starts with rm, which is never allow-listed: every worker is refused it`);
t('DS-395 AC4 and so is a compound one', d.out.split('\n')[1].startsWith(`UNLISTED §4 Related tests item "${compound}" is a compound or env-prefixed shell command`), true);
t('DS-395 AC4 only the items workers cannot run are reported', d.out.split('\n').length, 2);
t('DS-395 AC4 and exits 1', d.code, 1);

// A §4 Local services item the service-port type cannot read is named, where workers may start them.
const badService = 'INVALID  §4 Local services: "Typesense on port 8108" is not `<service> [:<port>]`';
d = drift(`${conf({ perms: { 'worker-local-services': 'yes' } })}| Local services | \`search: 8108\` \`mailpit\` \`Typesense on port 8108\` |\n`);
t('a Local services item with no service name is named, where workers start services', d.out, [badService,
  'UNLISTED §4 Local services item "Typesense on port 8108" is not `<service> [:<port>]`: every worker is refused it'].join('\n'));
// An item worker-settings refuses for what follows the name, not the name itself, is named UNLISTED too.
d = drift(`${conf({ perms: { 'worker-local-services': 'yes' } })}| Local services | \`search 8108\` |\n`);
t('DS-873 an item worker-settings refuses for its tail is UNLISTED, as worker-settings reads it', d.out.split('\n').includes(
  'UNLISTED §4 Local services item "search 8108" is not `<service> [:<port>]`: every worker is refused it'), true);
t('and `name: port` reads as its name', d.code, 1);
t('DS-395 AC4 a script run as bash <path>.sh is not drift', drift(`${conf()}| Related tests | \`bash tests/related.sh\` |\n`).out, 'no drift');

// DS-877: rows another row settles are schema data; drift names a set row that contradicts its rule,
// and `desk-env forced` lists the values setup writes unasked.
const JIRA_PERMS = ROWS.filter((e) => e.kind === 'perm' && e.id.startsWith('jira-')).map((e) => e.id);
d = drift(`${conf({ perms: { 'jira-create': 'yes' } })}| Tracker | \`none\` |\n`);
t('DS-877 AC1 a Jira permission set yes with Tracker none is one CONFLICT line naming the row, its value and the rule', d.out,
  'CONFLICT §3 jira-create is yes, but §4 Tracker is none, which settles it no: there is no Jira to act on');
t('DS-877 AC1 and exits 1', d.code, 1);
d = drift(`${conf({ perms: Object.fromEntries(JIRA_PERMS.map((k) => [k, 'no'])) })}| Tracker | \`none\` |\n`);
t(`DS-877 AC2 every Jira permission no with Tracker none is no conflict (${JIRA_PERMS.length} rows)`, d.out, 'no drift');
t('DS-877 an ask contradicts a rule that settles the row no', /^CONFLICT §3 jira-comment is ask,/.test(drift(`${conf({ perms: { 'jira-comment': 'ask' } })}| Tracker | \`none\` |\n`).out), true);
t('DS-877 Tracker jira settles nothing', drift(`${conf({ perms: { 'jira-create': 'yes' } })}| Tracker | \`jira\` |\n`).out, 'no drift');
const forced = (rows) => {
  const c = join(T, 'forced.md');
  writeFileSync(c, `${conf()}${rows}`);
  try { return { code: 0, out: execFileSync('node', [BIN, 'forced', '--json'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c }), stdio: 'pipe' }).trim() }; }
  catch (e) { return { code: e.status, out: String(e.stdout).trim() }; }
};
const forcedOf = (rows) => JSON.parse(forced(rows).out).map((f) => `${f.id}=${f.value} (${f.reason})`).join(' | ');
const noDb = '(there is no local database to act on)';
t('DS-877 AC3 Local database none forces each database row no with the reason, and nothing else',
  forcedOf('| Local database | `none` |\n'), `db-per-ticket=no ${noDb} | db-clone-staging=no ${noDb} | tests-shared-db=no ${noDb}`);
t('DS-877 AC4 Repo merge settings with auto-merge off force pr-auto-merge no with the reason',
  forcedOf('| Repo merge settings | `auto-merge off; delete_branch_on_merge on` |\n'), 'pr-auto-merge=no (gh pr merge --auto cannot arm where the repo has auto-merge off)');
t('DS-877 auto-merge allowed forces nothing, whatever else is off', forcedOf('| Repo merge settings | `auto-merge allowed; delete_branch_on_merge off` |\n'), '');
for (const text of ['auto-merge allowed and delete_branch_on_merge off', 'auto-merge on. delete_branch_on_merge off', 'auto-merge allowed']) {
  t(`DS-877 "${text}" forces nothing: another setting's off is not auto-merge's`, forcedOf(`| Repo merge settings | \`${text}\` |\n`), '');
}
for (const text of ['auto-merge allowed: no', 'allow_auto_merge: false', 'no auto-merge', 'Auto-merge is disabled, delete_branch_on_merge on']) {
  t(`DS-877 "${text}" forces pr-auto-merge no`, forcedOf(`| Repo merge settings | \`${text}\` |\n`), 'pr-auto-merge=no (gh pr merge --auto cannot arm where the repo has auto-merge off)');
}
t('DS-877 auto-merge off in its own item of several forces pr-auto-merge no',
  forcedOf('| Repo merge settings | `auto-merge off` `delete_branch_on_merge on` |\n'), 'pr-auto-merge=no (gh pr merge --auto cannot arm where the repo has auto-merge off)');
t('DS-877 Staging none with a local database forces the staging rows no, each with its own reason',
  forcedOf('| Local database | `postgres container x-postgres-1` |\n| Staging | `none` |\n'),
  'db-clone-staging=no (there is no staging to clone) | staging-write=no (there is no staging to write to)');
t('DS-877 a row two rules settle is listed once, by the first',
  forcedOf('| Local database | `none` |\n| Staging | `none` |\n').split(' | ').filter((f) => f.startsWith('db-clone-staging=')).join(' | '), `db-clone-staging=no ${noDb}`);
d = drift(`${conf({ perms: { 'db-clone-staging': 'yes' } })}| Local database | \`postgres container x-postgres-1\` |\n| Staging | \`none\` |\n`);
t('DS-877 db-clone-staging yes with Staging none is a CONFLICT', d.out,
  'CONFLICT §3 db-clone-staging is yes, but §4 Staging is none, which settles it no: there is no staging to clone');
const none = forced('| Local database | `postgres container x-postgres-1` |\n| Tracker | `jira` |\n');
t('DS-877 AC5 no forcing row set prints an empty list', none.out, '[]');
t('DS-877 AC5 and exits 0', none.code, 0);
const badRule = ROWS.filter((e) => e.forced && (!e.forced.length || e.forced.some((f) => !(ROWS.some((x) => x.id === f.row && x.kind !== 'perm') && (e.kind !== 'perm' || ['yes', 'ask', 'no'].includes(f.value)) && f.reason))));
t('DS-877 every forced rule names a declared §0-§5 row, a value its row takes and a reason', badRule.map((e) => e.id).join(' '), '');

// A set row whose value does not fit the type the schema declares for it is named INVALID, report-only.
d = drift(`${conf({ perms: { 'worker-local-services': 'no' } })}| Local services | \`Typesense on port 8108\` |\n`);
t('DS-871 AC1 a Local services item that is no `<service> [:<port>]` is INVALID, naming the row, the item and the form', d.out, badService);
t('DS-871 AC1 and exits 1', d.code, 1);
t('DS-871 AC2 `search: 8108` fits, so says nothing about Local services', drift(`${conf()}| Local services | \`search: 8108\` |\n`).out, 'no drift');
// DS-1724: §3b "Switch to the fallback login at %" is no longer a row desk reads; a config an older desk
// wrote with it set, even to a value it once refused, still checks clean.
t('DS-1724 a config still holding the retired fallback row has no drift from it', drift(conf({ b3rows: '| Switch to the fallback login at % | `100` | `abc` |\n' })).out, 'no drift');
d = drift(conf({ b3rows: '| Worker effort | `none` | `0=medium bogus=high` |\n' }));
t('DS-871 AC3 a Worker effort start desk does not know is INVALID, naming the row and that item',
  `${d.code} ${d.out.split('\n').length} ${d.out.startsWith('INVALID  §3b Worker effort is "0=medium bogus=high" — unknown start `bogus`;')}`, '1 1 true');
d = drift(`${conf()}| Evidence workflow | \`none\` \`pr-evidence.yml\` |\n`);
t('DS-871 AC4 an Evidence workflow cell mixing none with another item is INVALID', d.out,
  'INVALID  §4 Evidence workflow: `none` must stand alone, not beside other items (none | pr-evidence.yml)');
t('DS-871 AC4 and exits 1', d.code, 1);
t('DS-871 a single span holding none beside a lever is INVALID, as `desk-env levers` reads it',
  drift(conf({ b3rows: '| Phase 0 levers | `none` | `none, codex` |\n' })).out.startsWith('INVALID  §3b Phase 0 levers: `none` cannot sit beside another name'), true);
t('DS-871 none beside a lever across spans is INVALID, as the whole cell is read',
  drift(conf({ b3rows: '| Phase 0 levers | `none` | `none,` `effort` |\n' })).out.startsWith('INVALID  §3b Phase 0 levers: `none` cannot sit beside another name'), true);
d = drift(`${conf({ perms: { 'worker-local-services': 'yes' } })}| Local services | \`none\` \`search: 8108\` |\n| Pre-merge steps | \`none\` \`Migrate: run migration\` |\n`);
t('DS-871 a row its reader refuses for none beside other items is INVALID, not an abort', `${d.code}\n${d.out}`,
  '1\nINVALID  §4 Pre-merge steps: `none` must stand alone, not beside other items (none | Migrate: run migration)\nINVALID  §4 Local services: `none` must stand alone, not beside other items (none | search: 8108)');
d = drift(`${conf()}| Dev server | \`pnpm dev\` |\n| Lint | \`none\` \`pnpm lint\` |\n`);
t('DS-871 a worker command row with none beside a command is INVALID, not an abort, with a Dev server set', `${d.code} ${d.out}`,
  '1 INVALID  §4 Lint: `none` must stand alone, not beside other items (none | pnpm lint)');
t('DS-871 a §3 value that is no permission is INVALID', drift(conf({ perms: { 'git-push': 'maybe' } })).out.startsWith('INVALID  §3 git-push: "maybe" is not'), true);
// DS-1452: §3 opencode-go, one span per model as `<model> <eu|us> zero-retention`.
const goParse = (...items) => { const r = parseRow(ROWS.find((e) => e.id === 'opencode-go'), items); return r.error ?? JSON.stringify(r.value); };
t('DS-1452 AC2 a span names a model, its region and the zero-retention mark', goParse('kimi-k3.1-pro eu zero-retention', 'opencode-go/glm-5.3 US zero-retention'),
  '[{"model":"kimi-k3.1-pro","region":"eu"},{"model":"glm-5.3","region":"us"}]');
t('DS-1452 AC1 `no` names no model', goParse('no'), '[]');
t('DS-1452 AC4 a region other than eu or us is refused, naming the span', goParse('kimi-k3.1-pro eu zero-retention', 'glm-5.3 asia zero-retention'),
  'desk: config §3 opencode-go span `glm-5.3 asia zero-retention` has region `asia`, and only eu or us is allowed; — want `no`, or one span per model as `<model> <eu|us> zero-retention`, e.g. `kimi-k3.1-pro eu zero-retention`. Refusing to guess.');
t('DS-1452 AC5 a span without the zero-retention mark is refused, naming the span', /^desk: config §3 opencode-go span `kimi-k3\.1-pro eu` has no `zero-retention` mark/.test(goParse('kimi-k3.1-pro eu')), true);
t('DS-1452 a span with no region is refused, naming it', /^desk: config §3 opencode-go span `kimi-k3\.1-pro zero-retention` is not one model, its region and the mark/.test(goParse('kimi-k3.1-pro zero-retention')), true);
t('DS-1452 a bare `yes` is refused: the row names models', /span `yes` has no `zero-retention` mark/.test(goParse('yes')), true);
d = drift(conf({ perms: { 'opencode-go': 'kimi-k3.1-pro eu zero-retention` `glm-5.3 asia zero-retention' } }));
t('DS-1452 AC4 drift names the refused span of a set row, whichever span it is', `${d.code} ${d.out.startsWith('INVALID  §3 opencode-go')} ${d.out.includes('span `glm-5.3 asia zero-retention` has region `asia`')}`, '1 true true');
t('DS-1452 AC5 drift names a span without the mark', drift(conf({ perms: { 'opencode-go': 'kimi-k3.1-pro eu' } })).out.includes('span `kimi-k3.1-pro eu` has no `zero-retention` mark'), true);
t('DS-1452 AC2 a row of good spans is no drift', drift(conf({ perms: { 'opencode-go': 'kimi-k3.1-pro eu zero-retention` `glm-5.3 us zero-retention' } })).out, 'no drift');
t('DS-1452 AC1 the row at no is no drift', drift(conf({ perms: { 'opencode-go': 'no' } })).out, 'no drift');
// §3 vercel-token-pass takes the gateway's model ids, slashes and all; opencode-go still takes one word.
const tpParse = (...items) => { const r = parseRow(ROWS.find((e) => e.id === 'vercel-token-pass'), items); return r.error ?? JSON.stringify(r.value); };
t('DS-1767 a Token Pass span names a gateway model id, with or without its vercel-token-pass/', tpParse('zai/glm-5.3 us zero-retention', 'vercel-token-pass/moonshotai/kimi-k3.1-pro EU zero-retention'),
  '[{"model":"zai/glm-5.3","region":"us"},{"model":"moonshotai/kimi-k3.1-pro","region":"eu"}]');
t('DS-1767 a Token Pass span without the mark is refused, naming the row', /^desk: config §3 vercel-token-pass span `zai\/glm-5\.3 us` has no `zero-retention` mark/.test(tpParse('zai/glm-5.3 us')), true);
t('DS-1767 an empty path segment is refused', /is not one model, its region and the mark/.test(tpParse('zai//glm-5.3 us zero-retention')), true);
t('DS-1767 an OpenCode Go span still takes no slash', /is not one model, its region and the mark/.test(goParse('zai/glm-5.3 us zero-retention')), true);
{
  const tpConf = (perms) => { const c = join(T, `tp-${Object.keys(perms).length}.md`); writeFileSync(c, conf({ perms })); return parseConfigFile(c); };
  t('DS-1767 AC1 the row allows a Token Pass start on the model it names', endpointModelWhy('vercel-token-pass', 'vercel-token-pass/zai/glm-5.3', tpConf({ 'vercel-token-pass': 'zai/glm-5.3 us zero-retention' })), null);
  t('DS-1767 and with the row unset none starts', /names no Vercel Token Pass model/.test(endpointModelWhy('vercel-token-pass', 'vercel-token-pass/zai/glm-5.3', tpConf({})) ?? ''), true);
}
t('DS-871 AC5 every row unset or fitting its type is no drift',drift(`${conf({ b3rows: '| Worker effort | `none` | `0=medium 4b=high` |\n| Phase 0 levers | `none` | `codex` `effort` |\n| Promotion slice size (children) | `8` | `TODO` |\n' })}| Local services | \`search: 8108\` \`mailpit :8025\` |\n| Evidence workflow | \`pr-evidence.yml\` |\n| Merge method | \`squash\` |\n`).out, 'no drift');

// An app directory other command rows name, with a dev script and no Dev server item, is named NODEV.
mkdirSync(join(repoDir, 'apps/portal/apps/web'), { recursive: true });
mkdirSync(join(repoDir, 'apps/api'), { recursive: true });
writeFileSync(join(repoDir, 'apps/portal/apps/web/package.json'), JSON.stringify({ scripts: { dev: 'next dev', lint: 'eslint .' } }));
writeFileSync(join(repoDir, 'apps/api/package.json'), JSON.stringify({ scripts: { test: 'vitest' } }));
const rows4 = (dev) => `| Dev server | ${dev} |\n| Lint | \`bun run lint\` \`apps/portal/apps/web: bun run lint\` |\n| Related lint | \`none\` |\n| Typecheck | \`apps/portal/apps/web: bun run typecheck\` |\n| Unit tests | \`apps/api: bun run test\` |\n`;
d = drift(`${conf()}${rows4('`bun run --filter studia-web dev`')}`);
t('DS-437 AC1 a second app the other rows name is named NODEV with those rows', d.out,
  'NODEV    §4 Dev server has no item for apps/portal/apps/web, which §4 Typecheck, Lint name and whose package.json has a dev script: a worker on a ticket there cannot run its dev server');
t('DS-437 AC1 and exits 1', d.code, 1);
t('DS-437 AC1 an item for that directory clears it', drift(`${conf()}${rows4('`bun run --filter studia-web dev` `apps/portal/apps/web: bun run dev`')}`).out, 'no drift');
t('DS-437 AC1 a Dev server row of none is a decision, not drift', drift(`${conf()}${rows4('`none`')}`).out, 'no drift');
writeFileSync(join(repoDir, 'apps/portal/apps/web/package.json'), JSON.stringify({ name: 'portal-web', scripts: { dev: 'next dev' } }));
t('DS-437 AC1 a root item filtering to that package by name serves it', drift(`${conf()}${rows4('`bun run --filter portal-web dev`')}`).out, 'no drift');
t('DS-437 AC1 a root item filtering to that directory by path serves it', drift(`${conf()}${rows4('`pnpm --filter=./apps/portal/apps/web dev`')}`).out, 'no drift');
writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ scripts: { dev: 'turbo dev' } }));
t('DS-437 AC1 the root is never a gap, though its package.json has a dev script', drift(`${conf()}${rows4('`apps/portal/apps/web: bun run dev`')}`).out, 'no drift');
rmSync(join(repoDir, 'package.json'), { force: true });
rmSync(join(repoDir, 'apps'), { recursive: true, force: true });

// #1526 AC4: a Unit tests or Typecheck item starting Jest with no worker cap, or turbo run with no
// --concurrency, directly or through its package.json script, is named UNBOUND with its bounded form.
writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ scripts: { test: 'jest --ci', typecheck: 'turbo run typecheck', both: 'jest && eslint .' } }));
// The Jest config reads the JEST_WORKER_CAP `bun run both` falls back to, so that item is not NOCAP (#1946).
writeFileSync(join(repoDir, 'jest.config.js'), "module.exports = { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n");
const UNBOUND = (row, item, why, bounded) => `UNBOUND  §4 ${row} item "${item}" ${why}, so one locked run can take the whole machine: set it to \`${bounded}\``;
d = drift(`${conf()}| Unit tests | \`bun run test\` \`npm test\` |\n| Typecheck | \`bun run typecheck\` \`apps/web: turbo run typecheck\` |\n`);
t('#1526 AC4 each unbounded Unit tests and Typecheck item is named with its bounded form', d.out, [
  UNBOUND('Unit tests', 'bun run test', 'runs the test script, which starts Jest with no worker cap', 'bun run test --maxWorkers=4'),
  UNBOUND('Unit tests', 'npm test', 'runs the test script, which starts Jest with no worker cap', 'npm test -- --maxWorkers=4'),
  UNBOUND('Typecheck', 'bun run typecheck', 'runs the typecheck script, which starts turbo run with no --concurrency', 'bun run typecheck --concurrency=1'),
  UNBOUND('Typecheck', 'apps/web: turbo run typecheck', 'starts turbo run with no --concurrency', 'apps/web: turbo run typecheck --concurrency=1'),
].join('\n'));
t('#1526 AC4 and exits 1', d.code, 1);
t('#1526 AC4 items that bound themselves, or whose script is not one simple command, are not drift',
  drift(`${conf()}| Unit tests | \`bun run test --maxWorkers=2\` \`bun run both\` |\n| Typecheck | \`turbo run typecheck --concurrency=2\` |\n`).out, 'no drift');
rmSync(join(repoDir, 'package.json'), { force: true });
rmSync(join(repoDir, 'jest.config.js'), { force: true });

// #1946 AC1: a Unit tests item taking the JEST_WORKER_CAP fallback where turbo's strict env mode or the
// Jest config keeps it from Jest is named NOCAP, once per file, with what to add to it.
{
  const pk = (dir, p) => { mkdirSync(join(repoDir, dir), { recursive: true }); writeFileSync(join(repoDir, dir, 'package.json'), JSON.stringify(p)); };
  pk('.', { workspaces: ['pkgs/*'], scripts: { test: 'turbo run test' } });
  pk('pkgs/web', { name: 'web', scripts: { test: 'jest' } });
  pk('pkgs/docs', { name: 'docs', scripts: { test: 'node check.js' } });
  writeFileSync(join(repoDir, 'turbo.json'), JSON.stringify({ tasks: { test: { env: ['CI'] } } }));
  writeFileSync(join(repoDir, 'pkgs/web/jest.config.js'), "module.exports = { maxWorkers: '50%' };\n");
  const NOCAP = (file, why, add) => `NOCAP    §4 Unit tests item "turbo run test --concurrency=1" sets JEST_WORKER_CAP, the test cap, as not every task the turbo run names is a script that starts Jest or Vitest as one simple command, but it will not reach Jest: ${why}: add ${add} to ${file}`;
  // The item bounds its own turbo run, so NOCAP is all drift prints and alone makes it exit 1.
  d = drift(`${conf()}| Unit tests | \`turbo run test --concurrency=1\` |\n`);
  t('#1946 AC1 turbo stripping the variable and a Jest config not reading it are each named NOCAP', d.out, [
    NOCAP('turbo.json', 'turbo runs the test task in strict env mode and turbo.json passes it no JEST_WORKER_CAP', '"JEST_WORKER_CAP" to tasks["test"].passThroughEnv'),
    NOCAP('pkgs/web/jest.config.js', 'pkgs/web/jest.config.js does not read JEST_WORKER_CAP', "maxWorkers: process.env.JEST_WORKER_CAP ?? '50%'"),
  ].join('\n'));
  t('#1946 AC1 and exits 1', d.code, 1);
  writeFileSync(join(repoDir, 'turbo.json'), JSON.stringify({ globalPassThroughEnv: ['JEST_WORKER_CAP'], tasks: { test: {} } }));
  writeFileSync(join(repoDir, 'pkgs/web/jest.config.js'), "module.exports = { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n");
  d = drift(`${conf()}| Unit tests | \`turbo run test --concurrency=1\` |\n`);
  t('#1946 AC3 with both in place no NOCAP is named', d.out, 'no drift');
  for (const f of ['turbo.json', 'package.json', 'pkgs']) rmSync(join(repoDir, f), { recursive: true, force: true });
}

// #1539 AC3: a §2 handoff row that the median start-up share of the last 10 worker sessions on its
// window already reaches is named STARTUP, with that share. The hook's state stamps each session's start.
{
  const home = join(T, 'startup-desk');
  const hs = join(home, 'handoff');
  mkdirSync(hs, { recursive: true });
  const wt = `${repoDir}-worktrees`;
  const st = (id, used, window, at, root) => writeFileSync(join(hs, `${id}.json`), JSON.stringify({ arm: { pct: 20, window }, start: { used, window, at, root } }));
  st('old', 20_000, 200_000, 1, `${wt}/X-0`);
  for (let i = 1; i <= 10; i += 1) st(`s${i}`, [42_000, 44_000, 46_000][i % 3], 200_000, 100 + i, i % 2 ? repoDir : `${wt}/X-${i}`);
  st('elsewhere', 190_000, 200_000, 500, join(T, 'elsewhere'));
  st('big', 150_000, 1_000_000, 50, repoDir);
  const startup = (rows) => {
    const c = join(T, 'drift-startup.md');
    writeFileSync(c, conf().replace(`| Primary repo root | \`${repoDir}\` | |\n`, `$&${rows}`));
    try { return { code: 0, out: execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c, DESK_HOME: home }), stdio: 'pipe' }).trim() }; }
    catch (e) { return { code: e.status, out: String(e.stdout).trim() }; }
  };
  d = startup('| Handoff at context % | `20` | |\n');
  t('#1539 AC3 a row at 20 under a 22% median start-up of this repo\'s last 10 sessions is named, with the share', `${d.code} ${d.out}`,
    '1 STARTUP  §2 Handoff at context % is 20, but a fresh session\'s start-up already uses 22% of its 200,000-token window (the median of its last 10 sessions), so its sessions hand off as soon as they start: set it above 22');
  t('#1539 AC3 a row above the median start-up is no drift', startup('| Handoff at context % | `25` | |\n').out, 'no drift');
  t('#1539 AC3 the 1M row is read against the 1M window\'s sessions, and one the start-up reaches is named',
    startup('| Handoff at context % | `25` | |\n| Handoff at context % on a 1M window | `15` | |\n').out,
    'STARTUP  §2 Handoff at context % on a 1M window is 15, but a fresh session\'s start-up already uses 15% of its 1,000,000-token window (the median of its last 1 session), so its sessions hand off as soon as they start: set it above 15');
  t('#1539 AC3 a row of 0 hands off never, so is no drift', startup('| Handoff at context % | `0` | |\n').out, 'no drift');
}

// One app's setup gaps, each §4 row it lacks with the value to add, in one call.
mkdirSync(join(repoDir, 'apps/portal'), { recursive: true });
writeFileSync(join(repoDir, 'apps/portal/package.json'), JSON.stringify({ name: 'portal', scripts: { dev: 'next dev' } }));
for (const f of ['.env.local', '.env', '.env.example']) writeFileSync(join(repoDir, 'apps/portal', f), '');
const appRows = (dev, env, signin = '`apps/portal: portal-dev@example.test`') => `${conf()}| Package manager | \`pnpm\` |\n| Dev server | ${dev} |\n| Env files | ${env} |\n${signin == null ? '' : `| Test sign-in | ${signin} |\n`}`;
const NOSIGNIN = (dir, value) => `NOSIGNIN §4 Test sign-in has no item for ${dir}, which a worker runs for screenshots: add \`${value}<email of an existing development user who holds the app's grant>\`, never a password (\`none\` where no app needs signing in to)`;
d = drift(appRows('`apps/web: pnpm dev`', '`apps/web/.env.local`', null), '--app', 'apps/portal');
t('DS-571 AC1 an app missing from Dev server, Env files and Test sign-in gets every row, each with its value', d.out, [
  'NODEV    §4 Dev server has no item for apps/portal, whose package.json has a dev script: add `apps/portal: pnpm run dev`',
  'NOENV    §4 Env files has no item under apps/portal, whose primary checkout holds .env, .env.local: add `apps/portal/.env` `apps/portal/.env.local`',
  NOSIGNIN('apps/portal', 'apps/portal: '),
].join('\n'));
t('DS-571 AC1 and exits 1', d.code, 1);
d = drift(appRows('`apps/web: pnpm dev` `apps/portal: pnpm dev`', '`apps/web/.env.local`'), '--app', 'apps/portal');
t('DS-571 AC2 an app missing only from Env files gets that row only', d.out,
  'NOENV    §4 Env files has no item under apps/portal, whose primary checkout holds .env, .env.local: add `apps/portal/.env` `apps/portal/.env.local`');
t('DS-571 an app with every row has no gaps', drift(appRows('`pnpm --filter portal dev`', '`apps/portal/.env.local`'), '--app', './apps/portal/').out, 'no setup gaps for ./apps/portal/');
t('a row of none is a decision, not a gap', drift(appRows('`none`', '`none`'), '--app', 'apps/portal').out, 'no setup gaps for apps/portal');
// DS-804: an app with a Dev server item needs a Test sign-in item for it.
const both = ['`apps/web: pnpm dev` `apps/portal: pnpm dev`', '`apps/web/.env.local` `apps/portal/.env.local`'];
d = drift(appRows(...both, null), '--app', 'apps/portal');
t('DS-804 AC3 an app with a Dev server item and the Test sign-in row unset is named NOSIGNIN, and nothing else', d.out, NOSIGNIN('apps/portal', 'apps/portal: '));
t('DS-804 AC3 and exits 1', d.code, 1);
t('DS-804 AC3 an item for another app only still names this one', drift(appRows(...both, '`apps/web: web-dev@example.test`'), '--app', 'apps/portal').out, NOSIGNIN('apps/portal', 'apps/portal: '));
t('DS-804 AC3 a Test sign-in row of none is a decision, not a gap', drift(appRows(...both, '`none`'), '--app', 'apps/portal').out, 'no setup gaps for apps/portal');
t('DS-804 AC2 an app whose items sit second in each row is not named missing from them', drift(appRows(...both, '`apps/web: web-dev@example.test` `apps/portal: portal-dev@example.test`'), '--app', 'apps/portal').out, 'no setup gaps for apps/portal');
t('DS-1232 AC3 an app whose Test sign-in item is none is no sign-in gap', drift(appRows(...both, '`apps/web: web-dev@example.test` `apps/portal: none`'), '--app', 'apps/portal').out, 'no setup gaps for apps/portal');
t('DS-804 AC3 the root app\'s item is a bare email', drift(appRows('`pnpm dev`', '`.env.local`', '`apps/web: web-dev@example.test`'), '--app', '.').out, NOSIGNIN('.', ''));
t('DS-804 AC3 an app with no Dev server item is no sign-in gap', drift(appRows('`apps/web: pnpm dev`', '`apps/portal/.env.local`', null), '--app', 'apps/api').out, 'no setup gaps for apps/api');
rmSync(join(repoDir, 'apps'), { recursive: true, force: true });
t('no env files in the checkout proposes none', drift(appRows('`none`', '`apps/web/.env.local`'), '--app', 'apps/portal').out, 'no setup gaps for apps/portal');
t('DS-804 a Test sign-in item that is not an email is INVALID', drift(`${conf()}| Test sign-in | \`apps/portal: hunter2\` |\n`).out,
  'INVALID  §4 Test sign-in: "apps/portal: hunter2" is not `[<app dir>: ]<email>` or `<app dir>: none`');
t('DS-1232 AC3 drift does not call an app\'s Test sign-in item of none INVALID', drift(`${conf()}| Test sign-in | \`dev@example.test\` \`apps/portal/apps/web: none\` |\n`).out.includes('Test sign-in'), false);

// DS-1026: the app's Test sign-in user is read from Clerk for the permissions §4 Test sign-in
// permissions names, with a stubbed Clerk users response.
{
  mkdirSync(join(repoDir, 'apps/portal'), { recursive: true });
  const envOf = (key) => writeFileSync(join(repoDir, 'apps/portal/.env.local'), `NEXT_PUBLIC_APP=portal\nCLERK_SECRET_KEY="${key}"\n`);
  const permRows = (perms) => `| Env files | \`apps/portal/.env.local\` |\n| Test sign-in | \`apps/portal: portal-dev@example.test\` |\n${perms == null ? '' : `| Test sign-in permissions | ${perms} |\n`}`;
  let n = 0;
  const cfg = (perms) => { const c = join(T, `perm-${n++}.md`); writeFileSync(c, `${conf()}${permRows(perms)}`); return parseConfigFile(c); };
  const calls = [];
  const clerk = (res) => async (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    if (res instanceof Error) throw res;
    return { ok: (res.status ?? 200) < 400, status: res.status ?? 200, json: async () => res.body };
  };
  const holding = (services) => ({ body: [{ id: 'user_1', public_metadata: { services } }] });
  const run = async (perms, res, dir = 'apps/portal') => appGapLines(await appPermissionGaps(cfg(perms), repoDir, dir, { fetch: clerk(res) }), dir).join('\n');
  const NEED = '`apps/portal: HELP_ARTICLES, ADMIN`';
  const PERMREAD = (why, need = 'HELP_ARTICLES, ADMIN') => `PERMREAD §4 Test sign-in user portal-dev@example.test for apps/portal: could not read its Clerk permissions (${why}), so whether it holds ${need} is unknown`;
  envOf('sk_test_abc');
  t('DS-1026 AC1 a user holding only ADMIN where HELP_ARTICLES is needed is named NOPERM with the user, the app and the permission', await run(NEED, holding(['ADMIN'])),
    'NOPERM   §4 Test sign-in user portal-dev@example.test for apps/portal lacks HELP_ARTICLES in its Clerk public_metadata.services, which §4 Test sign-in permissions names: a worker signed in as it cannot see the pages that need it');
  t('DS-1026 AC1 the user is looked up by its email with the app\'s development key', JSON.stringify(calls.at(-1)),
    JSON.stringify({ url: 'https://api.clerk.com/v1/users?email_address=portal-dev%40example.test', auth: 'Bearer sk_test_abc' }));
  t('DS-1026 AC1 each missing permission is named', (await run('`apps/portal: HELP_ARTICLES, BILLING, ADMIN`', holding(['ADMIN']))).includes(' lacks HELP_ARTICLES, BILLING in its Clerk'), true);
  t('DS-1026 AC1 a user with no services holds none of them', (await run(NEED, { body: [{ id: 'user_1', public_metadata: {} }] })).includes(' lacks HELP_ARTICLES, ADMIN in its Clerk'), true);
  t('DS-1026 AC2 a user holding every permission named has no finding', await run(NEED, holding(['ADMIN', 'HELP_ARTICLES', 'BILLING'])), 'no setup gaps for apps/portal');
  t('DS-1026 AC2 services as an object of flags count where set', await run(NEED, holding({ ADMIN: true, HELP_ARTICLES: true, BILLING: false })), 'no setup gaps for apps/portal');
  const before = calls.length;
  t('DS-1026 AC3 the row unset is no finding', await run(null, holding([])), 'no setup gaps for apps/portal');
  t('DS-1026 AC3 the row none is no finding', await run('`none`', holding([])), 'no setup gaps for apps/portal');
  t('DS-1026 AC3 a row naming another app only is no finding for this one', await run('`apps/web: HELP_ARTICLES`', holding([])), 'no setup gaps for apps/portal');
  t('DS-1026 AC3 and none of them calls Clerk', calls.length, before);
  envOf('sk_live_abc');
  t('DS-1026 AC4 a key that is not a development one reads nothing and says so', await run(NEED, holding(['ADMIN'])),
    PERMREAD('apps/portal/.env.local\'s CLERK_SECRET_KEY is not a development instance\'s (sk_test_), so desk read nothing'));
  t('DS-1026 AC4 and calls no Clerk', calls.length, before);
  t('DS-1026 AC4 drift --app prints it and exits 1', JSON.stringify(drift(`${conf()}${permRows(NEED)}`, '--app', 'apps/portal')),
    JSON.stringify({ code: 1, out: PERMREAD('apps/portal/.env.local\'s CLERK_SECRET_KEY is not a development instance\'s (sk_test_), so desk read nothing'), err: '' }));
  envOf('sk_test_abc');
  t('DS-1026 AC5 Clerk unreachable is could not read, not lacks', await run(NEED, new Error('fetch failed')), PERMREAD('Clerk could not be reached: fetch failed'));
  t('DS-1026 AC5 Clerk refusing is could not read', await run(NEED, { status: 401, body: {} }), PERMREAD('Clerk answered 401'));
  t('DS-1026 AC5 no such user is could not read', await run(NEED, { body: [] }), PERMREAD('Clerk has no user with that email'));
  const SHAPE = PERMREAD('its public_metadata.services is neither a list of names nor an object of flags');
  t('DS-1026 AC5 services as a string is could not read, not lacks', await run(NEED, holding('ADMIN')), SHAPE);
  t('DS-1026 AC5 services as a list of objects is could not read, not lacks', await run(NEED, holding([{ name: 'ADMIN' }])), SHAPE);
  t('DS-1026 AC1 an item written ./apps/portal/ is the app\'s', (await run('`./apps/portal/: HELP_ARTICLES`', holding(['ADMIN']))).includes(' lacks HELP_ARTICLES in its Clerk'), true);
  envOf('sk_test_abc\u0001');
  t('DS-1026 AC4 a key holding a control character is not a development key, and is never printed', await run(NEED, holding(['ADMIN'])),
    PERMREAD('apps/portal/.env.local\'s CLERK_SECRET_KEY is not a development instance\'s (sk_test_), so desk read nothing'));
  envOf('sk_test_abc');
  // the reading desk-pr's sign-in capture recipe imports, so drift and the capture agree on a file
  t('DS-1026 the key is read through export, quotes and a trailing comment', JSON.stringify(['export CLERK_SECRET_KEY=sk_test_a', "CLERK_SECRET_KEY='sk_test_b'", 'CLERK_SECRET_KEY=sk_test_c # dev', 'OTHER=1'].map(clerkSecretKeyIn)),
    JSON.stringify(['sk_test_a', 'sk_test_b', 'sk_test_c', null]));
  t('DS-1026 only an sk_test_ key is a development one', JSON.stringify(['sk_test_abc', 'sk_live_abc', '', null].map(isClerkDevKey)), JSON.stringify([true, false, false, false]));
  writeFileSync(join(repoDir, 'apps/portal/.env.local'), 'NEXT_PUBLIC_APP=portal\n');
  t('DS-1026 no env file under the app holding the key is could not read', await run(NEED, holding(['ADMIN'])),
    PERMREAD('no §4 Env files item under apps/portal holds a CLERK_SECRET_KEY in the primary checkout'));
  t('DS-1026 a permissions item that is not names is INVALID', drift(`${conf()}| Test sign-in permissions | \`apps/portal: help articles\` |\n`).out,
    'INVALID  §4 Test sign-in permissions: "apps/portal: help articles" is not `[<app dir>: ]<PERMISSION>[, <PERMISSION>…]`');
  rmSync(join(repoDir, 'apps'), { recursive: true, force: true });
}

// A §4 Pre-merge steps item keyed to a job of several steps is named JOBKEY, with the step it is for.
mkdirSync(join(repoDir, '.github/workflows'), { recursive: true });
writeFileSync(join(repoDir, '.github/workflows/ci.yml'), [
  'name: CI', 'on: [pull_request]', 'jobs:', '  fast:', '    name: Fast checks', '    runs-on: ubuntu-latest', '    steps:',
  '      - uses: actions/checkout@v4', '      - name: Lint', '        run: |', '          name: not a step', '          pnpm lint',
  '      - name: Diff Sanity Scan', '        run: bash scripts/scan.sh', '      - name: "Migration Staging Ack"', '        with:', '          name: not a step either',
  '  e2e:', '    runs-on: ubuntu-latest', '    steps:', '    - name: Playwright', '      run: pnpm e2e',
  '  types:', '    name: Typecheck', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4', '      - name: Typecheck', '        run: pnpm tsc', ''].join('\n'));
const pre = (items) => `${conf()}| Pre-merge steps | ${items} |\n`;
d = drift(pre('`Fast checks: apply the PR\'s migrations to the staging schema first`'));
t('DS-567 AC4 an item keyed to a job of several steps proposes the step it is for', d.out,
  'JOBKEY   §4 Pre-merge steps item "Fast checks" names a job of 4 steps, so desk guesses from its words which failed step is yours: name the step instead: "Migration Staging Ack: apply the PR\'s migrations to the staging schema first"');
t('DS-567 AC4 and exits 1', d.code, 1);
t('DS-567 AC4 with no step that fits, it lists the named ones', drift(pre('`Fast checks: ask Dana to approve it`')).out,
  'JOBKEY   §4 Pre-merge steps item "Fast checks" names a job of 4 steps, so desk guesses from its words which failed step is yours: name the step it is for instead, one of "Lint", "Diff Sanity Scan", "Migration Staging Ack"');
t('DS-567 AC4 an item keyed to the step is not drift', drift(pre('`Migration Staging Ack: apply the PR\'s migrations to staging first`')).out, 'no drift');
t('DS-567 AC4 an item keyed to a job of one step is not drift', drift(pre('`e2e: re-run it once staging is up`')).out, 'no drift');
t('DS-567 AC4 an item named after a step its job shares a name with is keyed to the step', drift(pre('`Typecheck: fix the type errors`')).out, 'no drift');
t('DS-567 AC4 a row of none is not drift', drift(pre('`none`')).out, 'no drift');
rmSync(join(repoDir, '.github'), { recursive: true, force: true });

// A label the repo's review gate or CLAUDE.md names in place of a ticket key is named WAIVER while §4
// Ticketless PR label is `none`.
{
  const gate = join(repoDir, '.github/workflows/review-gate.yml');
  const md = join(repoDir, 'CLAUDE.md');
  const wf = (...run) => { mkdirSync(join(repoDir, '.github/workflows'), { recursive: true }); writeFileSync(gate, ['name: Review gate', 'on: [pull_request]', 'jobs:', '  gate:', '    runs-on: ubuntu-latest', '    steps:', '      - run: |', ...run.map((l) => `          ${l}`), ''].join('\n')); };
  const row = (v, more = '') => `${conf()}| Ticketless PR label | \`${v}\` |\n${more}`;
  const line = (label, file) => `WAIVER   §4 Ticketless PR label is none, but ${file} names \`${label}\` as a label that waives the ticket key, so a PR desk opens with no key fails that gate: set the row to \`${label}\``;
  const GATE = '.github/workflows/review-gate.yml';
  wf('echo "::error::No Jira key found. Add one, or apply the \'no-jira\' label"');
  d = drift(row('none'));
  t('DS-1596 AC1 a review gate naming a waiver label, with the row none, is a gap naming the row and the label', d.out, line('no-jira', GATE));
  t('DS-1596 AC1 and exits 1', d.code, 1);
  t('DS-1596 AC3 with the row set there is no gap', drift(row('no-jira')).out, 'no drift');
  t('DS-1596 AC3 nor with it set to another label', drift(row('chore')).out, 'no drift');
  t('DS-1596 with Tracker none there is no key to waive', drift(row('none', '| Tracker | `none` |\n')).out, 'no drift');
  writeFileSync(md, 'Every PR title carries a key. A PR with none\ntakes the `no-ticket` label.\n');
  t('DS-1596 AC1 each label found is named with its file', drift(row('none')).out,
    `WAIVER   §4 Ticketless PR label is none, but ${GATE} names \`no-jira\` and CLAUDE.md names \`no-ticket\` as a label that waives the ticket key, so a PR desk opens with no key fails that gate: set the row to \`no-jira\` or \`no-ticket\``);
  rmSync(gate);
  t('DS-1596 AC1 CLAUDE.md alone is read', drift(row('none')).out, line('no-ticket', 'CLAUDE.md'));
  writeFileSync(md, 'Every PR title carries a Jira key. Add the `run-e2e` label to run the browser tests.\n');
  wf('echo "No Jira key found. Add one"', 'echo "apply the \'deploy-preview\' label for a preview"');
  t('DS-1596 AC3 a gate naming no waiver label is no gap', drift(row('none')).out, 'no drift');
  rmSync(gate); rmSync(md);
  t('DS-1596 AC3 nor is a repo with neither file', drift(row('none')).out, 'no drift');
  const found = (text, prose) => waiverLabelsIn(text, { prose }).join(' ') || 'none';
  for (const [text, want, prose] of [
    ["if: ${{ !contains(github.event.pull_request.labels.*.name, 'no-jira') }}", 'no-jira'],
    ["if: ${{ !contains(github.event.pull_request.labels.*.name, 'skip-e2e') }}", 'none'],
    ['echo "Missing ticket key. Add one, or apply the \'internal\' label"', 'internal'],
    ['The `internal` label waives\nthe ticket key.', 'internal', true],
    ['PRs labelled `chore` are exempt from the ticket check.', 'chore', true],
    ['PRs with no ticket get the `needs-ticket` label.', 'none', true],
    ['Never apply the `no-jira` label.', 'none', true],
    ['- Titles need a ticket key\n- Add the `docs` label or use `skip-e2e`', 'none', true],
    ['run: node check-label.mjs --no-jira ./no-jira-label.txt', 'none'],
    ["echo \"skip-ticket=${{ contains(github.event.pull_request.labels.*.name, 'chore') }}\" >> $GITHUB_OUTPUT", 'none'],
    ["SKIP_JIRA=\"${{ contains(github.event.pull_request.labels.*.name, 'no-jira') }}\"", 'no-jira'],
    ['if [ "$SKIP_JIRA" != true ] && [ "${SKIP_TICKET}" != true ]; then echo "label missing"; fi', 'none'],
  ]) t(`DS-1596 ${JSON.stringify(text)} names ${want}`, found(text, prose), want);
}

// A command a required check runs that no §4 row workers run covers is named CICHECK, proposed for §4 Lint.
{
  const wf = (...lines) => { mkdirSync(join(repoDir, '.github/workflows'), { recursive: true }); writeFileSync(join(repoDir, '.github/workflows/tests.yml'), `${lines.join('\n')}\n`); };
  const job = (id, steps, ...keys) => [`  ${id}:`, ...keys.map((k) => `    ${k}`), '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4', ...steps.map((s) => `      ${s}`)];
  const head = ['name: tests', 'on: [pull_request]', 'jobs:'];
  const rows = (lint, check = 'plan', more = '') => `${conf()}| Required checks | \`${check}\` |\n| Lint | ${lint} |\n${more}`;
  const line = (cmd, step, jobName = 'plan', check = 'plan', tail = '') => `CICHECK  required check "${check}" runs \`${cmd}\` (step "${step}" of job "${jobName}"), which no §4 Lint, Typecheck, Unit tests or Pre-push checks item runs, so a worker can push code that fails it: add \`${cmd}\` to §4 Lint${tail}`;
  const STATIC = ['- name: Static checks', '  run: node tests/static_checks.mjs'];
  wf(...head, ...job('plan', STATIC));
  d = drift(rows('`none`'));
  t('DS-1546 AC3 a required check\'s command with Lint none is proposed for Lint, naming its step', d.out, line('node tests/static_checks.mjs', 'Static checks'));
  t('DS-1546 AC3 and exits 1', d.code, 1);
  t('DS-1546 AC3 with Lint that command it is not', drift(rows('`node tests/static_checks.mjs`')).out, 'no drift');
  // The lines drift prints, read in this process.
  const lines = (...args) => { const c = join(T, 'cicheck.md'); writeFileSync(c, rows(...args)); return uncoveredCommands(parseConfigFile(c), repoDir).map(ciCheckLine).join('\n') || 'none'; };
  for (const row of ['Typecheck', 'Unit tests', 'Pre-push checks']) {
    t(`DS-1546 AC1 ${row} running it covers it`, lines('`none`', 'plan', `| ${row} | \`node tests/static_checks.mjs\` |\n`), 'none');
  }
  t('DS-1546 AC1 a row that is not one workers run before a push does not', lines('`none`', 'plan', '| Build | `node tests/static_checks.mjs` |\n'), line('node tests/static_checks.mjs', 'Static checks'));
  t('DS-1546 AC1 a check that is not required is not read', lines('`none`', 'other'), 'none');
  t('DS-1546 AC1 the same command in another directory is not covered', lines('`apps/api: node tests/static_checks.mjs`'), line('node tests/static_checks.mjs', 'Static checks'));
  wf(...head, ...job('plan', STATIC), ...job('tests', ['- run: echo ok'], 'needs: [plan]'));
  t('DS-1546 AC1 a job the required one needs counts as its', lines('`none`', 'tests'), line('node tests/static_checks.mjs', 'Static checks', 'plan', 'tests'));
  wf(...head, ...job('plan', ['- run: pnpm install', '- name: Two', '  run: |', '    # both', '    pnpm lint', '    echo done >> $GITHUB_STEP_SUMMARY', '    pnpm format:check', '- name: Api', '  working-directory: ./apps/api', '  run: uv run ruff check .', '- name: Npx', '  run: npx eslint .']));
  t('DS-1546 each plain command is named, in its directory, and one workers are refused says so', lines('`none`'), [
    line('pnpm lint', 'Two'), line('pnpm format:check', 'Two'), line('apps/api: uv run ruff check .', 'Api'),
    line('npx eslint .', 'Npx', 'plan', 'plan', ', as a script run as `bash <path>.sh`, since it starts with npx, which is never allow-listed'),
  ].join('\n'));
  t('DS-1546 a row running it through another runner covers it', lines('`pnpm lint` `pnpm format:check` `apps/api: uv run ruff check .` `pnpm exec eslint .`'), 'none');
  writeFileSync(join(repoDir, 'lint.sh'), 'set -euo pipefail\ncd "$(dirname "$0")"\nnpx eslint .\n');
  t('DS-1546 a row\'s shell script covers what it runs', lines('`pnpm lint` `pnpm format:check` `apps/api: uv run ruff check .` `bash lint.sh`'), 'none');
  rmSync(join(repoDir, 'lint.sh'), { force: true });
  wf(...head, ...job('plan', ['- name: Web', '  run: cd apps/web && pnpm lint', '- name: Back', '  run: |', '    cd apps', '    cd ..', '    pnpm types', '- name: Away', '  run: cd "$RUNNER_TEMP" && pnpm away', '- name: Choice', '  run: |', '    echo "first; then"', '    pnpm first', '    if [ -f x ]; then', '    pnpm choice', '    fi', '- name: Quoted', '  run: |', '    node -e "', '    pnpm quoted', '    "', '- run: echo "a && pnpm echoed"']));
  t('DS-1546 a cd is followed, and no command that may not run is read', lines('`none`'), [line('apps/web: pnpm lint', 'Web'), line('pnpm types', 'Back'), line('pnpm first', 'Choice')].join('\n'));
  // A quoted `&&` chain is text handed to the command holding it: none of its pieces is a command of the step's.
  const asScript = ', as a script run as `bash <path>.sh`, since it is a compound or env-prefixed shell command';
  const NIX = 'nix develop --command bash -c "cd apps/web && pnpm lint && pnpm test"';
  const SINGLE = "sh -c 'cd apps/api && pnpm a && pnpm b && pnpm c'";
  wf(...head, ...job('plan', ['- name: Nix', `  run: ${NIX}`, '- name: Single', `  run: ${SINGLE}`, '- run: echo "run a && pnpm b && c"', '- run: echo "never closed && pnpm open && c',
    '- name: Outside', '  run: cd apps/web && node x.mjs --when "a && b && c" && pnpm after']));
  t('DS-1546 a quoted chain of three or more commands stays whole, and a chain outside quotes is still split', lines('`none`'), [
    line(NIX, 'Nix', 'plan', 'plan', asScript), line(SINGLE, 'Single', 'plan', 'plan', asScript),
    line('apps/web: node x.mjs --when "a && b && c"', 'Outside', 'plan', 'plan', asScript), line('apps/web: pnpm after', 'Outside'),
  ].join('\n'));
  t('DS-1546 a row running a command a quoted chain holds does not cover the chain', lines('`pnpm lint` `apps/web: pnpm lint` `pnpm a` `pnpm b`').split('\n').slice(0, 2).join('\n'),
    [line(NIX, 'Nix', 'plan', 'plan', asScript), line(SINGLE, 'Single', 'plan', 'plan', asScript)].join('\n'));
  wf(...head, ...job('plan', ['- name: Root', '  run: eslint .']));
  writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ scripts: { check: 'bash -c "cd apps/web && eslint . && node x.mjs"' } }));
  t('DS-1546 a row\'s package.json script running a quoted chain does not cover a command inside it', lines('`npm run check`'), line('eslint .', 'Root'));
  rmSync(join(repoDir, 'package.json'), { force: true });
  writeFileSync(join(repoDir, 'lint.sh'), 'bash -c "cd apps/web && eslint . && node x.mjs"\necho "never closed && eslint . && c\n');
  t('DS-1546 nor does a row\'s shell script running one', lines('`bash lint.sh`'), line('eslint .', 'Root'));
  rmSync(join(repoDir, 'lint.sh'), { force: true });
  wf(...head, ...job('plan', ['- name: Scan for secrets', '  run: pnpm lint:secrets']));
  t('DS-1546 a step that only names secrets is read', lines('`none`'), line('pnpm lint:secrets', 'Scan for secrets'));
  wf(...head, ...job('plan', ['- name: Make', '  run: make ci', '- name: Migrations', '  run: pnpm run check:migrations']));
  t('DS-1546 a target or script named like a setup word is still named', lines('`none`'), [line('make ci', 'Make'), line('pnpm run check:migrations', 'Migrations')].join('\n'));
  for (const [row, cmd] of [['tsc --noEmit', 'tsc --noEmit -p tsconfig.test.json'], ['eslint .', 'eslint . --max-warnings 0'], ['pnpm vitest run', 'pnpm vitest run --coverage']]) {
    wf(...head, ...job('plan', ['- name: Check', `  run: ${cmd}`]));
    t(`DS-1546 AC1 a row running ${row} does not cover ${cmd}`, lines(`\`${row}\``), line(cmd, 'Check'));
    t(`DS-1546 AC1 a row running ${cmd} does`, lines(`\`${cmd}\``), 'none');
  }
  wf(...head, ...job('plan', ['- run: eslint . --format stylish --color', '- run: CI=true FORCE_COLOR=1 ruff check . --output-format=github']));
  t('DS-1546 AC1 an option or variable that only changes how it runs or prints does not count', lines('`eslint .` `ruff check .`'), 'none');
  wf(...head, ...job('plan', ['- name: Env','  run: NODE_ENV=test node x.mjs', '- name: Quoted', '  run: env A="b c" D=e node y.mjs', '- run: NODE_ENV=production pnpm install', '- run: NODE_ENV=test']));
  t('DS-1546 AC1 a command with variables set before it is named, and one only setting up is not', lines('`none`'),
    [line('NODE_ENV=test node x.mjs', 'Env', 'plan', 'plan', asScript), line('env A="b c" D=e node y.mjs', 'Quoted', 'plan', 'plan', asScript.replace(/is a compound.*$/, 'starts with env, which is never allow-listed'))].join('\n'));
  t('DS-1546 AC1 a row running it without them does not cover it', lines('`node x.mjs` `node y.mjs`').split('\n').length, 2);
  writeFileSync(join(repoDir, 'lint.sh'), 'NODE_ENV=test node x.mjs\nA="b c" D=e node y.mjs\n');
  t('DS-1546 AC1 the script a row runs with them does', lines('`bash lint.sh`'), 'none');
  rmSync(join(repoDir, 'lint.sh'), { force: true });
  writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ scripts: { check: 'eslint . && node x.mjs' } }));
  wf(...head, ...job('plan', ['- run: NODE_ENV=test npm run check']));
  t('DS-1546 AC1 a script\'s commands run with the variables set before it', lines('`eslint .` `node x.mjs`').includes('CICHECK'), true);
  rmSync(join(repoDir, 'package.json'), { force: true });
  wf(...head, ...job('plan', ['- run: NODE_ENV=test pnpm test:db --bail']));
  t('DS-1546 AC1 an Integration tests command needs services whatever CI adds to it', lines('`none`', 'plan', '| Integration tests | `pnpm test:db` |\n'), 'none');
  wf(...head, ...job('plan', ['- run: pnpm vitest run']));
  t('DS-1546 a row running it with a worker cap covers it', lines('`none`', 'plan', '| Unit tests | `pnpm vitest run --maxWorkers=2` |\n'), 'none');
  t('DS-1546 a row running it with options of its own does not', lines('`none`', 'plan', '| Unit tests | `pnpm vitest run --project web --coverage` |\n').includes('CICHECK'), true);
  writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ scripts: { check: 'node tests/static_checks.mjs && pnpm run types', types: 'tsc -p .' } }));
  wf(...head, ...job('plan', [...STATIC, '- run: npm run types']));
  t('DS-1546 a row\'s package.json script covers what it runs', lines('`npm run check`'), 'none');
  rmSync(join(repoDir, 'package.json'), { force: true });
  for (const cond of ['success() || failure()', '${{ !cancelled() }}', "(github.event_name == 'push' || github.event_name == 'pull_request') && always()"]) {
    wf(...head, ...job('plan', [...STATIC, `  if: ${cond}`]));
    t(`DS-1546 AC1 a step run on a pull request is read: ${cond}`, lines('`none`'), line('node tests/static_checks.mjs', 'Static checks'));
  }
  const quiet = (what, ...body) => { wf(...head, ...body); t(`DS-1546 AC1 ${what} is not proposed`, lines('`none`'), 'none'); };
  for (const cond of ["github.event_name != 'pull_request'", "github.ref_name == 'main'", "startsWith(github.ref, 'refs/tags/')", 'false', "${{ (success() || always()) && github.event_name == 'push' }}"]) {
    quiet(`a step with ${cond}`, ...job('plan', [...STATIC, `  if: ${cond}`]));
  }
  quiet('a step handed a secret', ...job('plan', [...STATIC, '  env:', '    TOKEN: ${{ secrets.NPM_TOKEN }}']));
  quiet('a step in a job handed one', ...job('plan', STATIC, 'env:', '  TOKEN: ${{ secrets.NPM_TOKEN }}'));
  quiet('a step handed a value of the run\'s', ...job('plan', [...STATIC, '  env:', '    EVENT: ${{ github.event_name }}']));
  quiet('a step in a job with services', ...job('plan', STATIC, 'services:', '  db:', '    image: postgres:16'));
  quiet('a step after one that starts services', ...job('plan', ['- run: docker compose up -d', ...STATIC]));
  quiet('a step that needs a database or a browser', ...job('plan', ['- run: pnpm prisma migrate deploy', '- run: pnpm playwright test']));
  quiet('a command reading a variable, an expression or a merge commit\'s parent', ...job('plan', ['- run: node a.mjs "$RUNNER_TEMP"', '- run: node b.mjs ${{ matrix.x }}', '- run: node c.mjs --base HEAD^1']));
  quiet('setting the job up', ...job('plan', ['- run: npm ci', '- run: yarn --frozen-lockfile', '- run: python -m pip install ruff', '- run: node --version', '- run: git fetch origin']));
  quiet('a step that cannot fail the check', ...job('plan', [...STATIC, '  continue-on-error: true', '- if: failure()', '  run: node why.mjs']));
  quiet('a step no pull request runs', ...job('plan', ["- if: github.event_name == 'push'", '  run: node record.mjs']));
  wf('name: nightly', 'on:', '  schedule:', "    - cron: '0 0 * * *'", 'jobs:', ...job('plan', STATIC));
  t('DS-1546 AC1 a workflow no pull request or push runs is not read', lines('`none`'), 'none');
  wf('name: deploy', 'on:', '  push:', '    branches: [main]', 'jobs:', ...job('plan', STATIC));
  t('DS-1546 AC1 a workflow only a push to main runs is not read', lines('`none`'), 'none');
  wf(...head, ...job('plan', ['- run: pnpm test:db']));
  t('DS-1546 AC1 an Integration tests command needs services', lines('`none`', 'plan', '| Integration tests | `pnpm test:db` |\n'), 'none');
  wf(...head, '  call:', '    uses: ./.github/workflows/lint.yml', ...job('plan', ['- run: echo ok'], 'needs: call'));
  writeFileSync(join(repoDir, '.github/workflows/lint.yml'), `${['on: workflow_call', 'defaults:', '  run:', '    working-directory: apps/web', 'jobs:', ...job('eslint', ['- name: Lint', '  run: pnpm lint']), ...job('slow', ['- name: Slow', '  run: pnpm slow'])].join('\n')}\n`);
  const called = (check) => [line('apps/web: pnpm lint', 'Lint', 'eslint', check), line('apps/web: pnpm slow', 'Slow', 'slow', check)];
  t('DS-1546 AC1 a workflow a needed job calls is read, in its default directory', lines('`none`'), called('plan').join('\n'));
  t('DS-1546 AC1 a required check named after a called job reads that job alone', lines('`none`', 'call / eslint'), called('call / eslint')[0]);
  rmSync(join(repoDir, '.github'), { recursive: true, force: true });
  t('DS-1546 desk\'s own required check has its static checks read from the job it needs',
    requiredCommands(['tests'], join(dirname(fileURLToPath(import.meta.url)), '..')).map((c) => c.cmd).join(' | '), 'node tests/static_checks.mjs');
}

// --all: every repo under DESK_CONFIG_ROOT, by slug.
const croot = join(T, 'cfgroot');
for (const [slug, body] of [['acme__clean', conf()], ['acme__stale', conf({ omit: ['git-push'] })]]) {
  mkdirSync(join(croot, 'repos', slug), { recursive: true });
  writeFileSync(join(croot, 'repos', slug, 'config.md'), body);
}
const all = (extra) => {
  try { return { code: 0, out: execFileSync('node', [BIN, 'drift', '--all'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG_ROOT: croot, ...extra }), stdio: 'pipe' }).trim() }; }
  catch (e) { return { code: e.status, out: String(e.stdout).trim() }; }
};
d = all();
t('AC7 each repo is reported by slug', d.out, '== acme__clean\n  no drift\n== acme__stale\n  MISSING  §3 git-push: the template has this row, the config does not');
t('AC7 any drift exits 1', d.code, 1);
rmSync(join(croot, 'repos', 'acme__stale'), { recursive: true });
t('AC7 no drift anywhere exits 0', all().code, 0);
mkdirSync(join(croot, 'repos', 'acme__typo'), { recursive: true });
writeFileSync(join(croot, 'repos', 'acme__typo', 'config.md'), `${conf()}| Local services | \`Typesense on port 8108\` |\n`);
d = all();
t('DS-871 AC6 the INVALID line is under the slug of the repo with the invalid row only', `${d.code}\n${d.out}`, `1\n== acme__clean\n  no drift\n== acme__typo\n  ${badService}`);
rmSync(join(croot, 'repos', 'acme__typo'), { recursive: true });

// `desk-env add-row`: a row drift names MISSING, copied from the template with the person's answer.
const added = join(T, 'add.md');
const addRow = (body, ...args) => {
  if (body != null) writeFileSync(added, body);
  try { return { code: 0, out: execFileSync('node', [BIN, 'add-row', ...args], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: added }), stdio: 'pipe' }).trim(), file: readFileSync(added, 'utf8') }; }
  catch (e) { return { code: e.status, out: String(e.stdout).trim(), err: String(e.stderr).trim(), file: readFileSync(added, 'utf8') }; }
};
const permOf = (id) => execFileSync('node', [BIN, 'perm', id], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: added }) }).trim();
const lineOf = (file, key) => file.split('\n').findIndex((l) => l.includes(`\`${key}\``));
let a = addRow(conf({ omit: ['pr-ready', 'batch-base-push'] }), '3', 'pr-ready', 'yes', '--note', 'set 2026-11-01 by you in /desk-update');
t('DS-389 AC2 the answer is written as the template row, its note after it', a.out.split('\n')[0], 'ADDED §3 pr-ready: | `pr-ready` | cap | `yes` | `yes` (set 2026-11-01 by you in /desk-update) |');
t('DS-389 AC2 and desk-env perm reads it back', `${a.out.split('\n')[1]} | ${permOf('pr-ready')}`, 'perm pr-ready = yes | yes');
t('DS-389 AC2 it sits where the template has it, after git-push', lineOf(a.file, 'pr-ready'), lineOf(a.file, 'git-push') + 1);
a = addRow(null, '3', 'batch-base-push', 'no');
t('DS-389 AC2 the last row of its table goes after the nearest row above it', `${a.code} ${lineOf(a.file, 'batch-base-push')}`, `0 ${lineOf(a.file, 'pr-merge-green') + 1}`);
t('DS-389 AC4 with every template row, drift names none, so nothing is asked', drift(a.file).out, 'no drift');
const before = a.file;
a = addRow(null, '3', 'git-push', 'no');
t('DS-389 a row the config has is refused, never overwritten', `${a.code} ${/already has §3 git-push/.test(a.err)} ${a.file === before}`, '4 true true');
a = addRow(conf({ omit: ['pr-ready'] }), '3', 'pr-ready', 'yse');
t('DS-389 a §3 answer that is not yes, ask or no is refused', `${a.code} ${/takes yes, ask or no/.test(a.err)} ${lineOf(a.file, 'pr-ready')}`, '4 true -1');
a = addRow(null, '3', 'no-such-row', 'yes');
t('DS-389 a row the template does not have is refused', `${a.code} ${/no §3 row "no-such-row"/.test(a.err)}`, '4 true');
a = addRow(conf({ b3: false }), '3b', 'Worker models', 'default');
t('DS-389 a §3b row is added by its name, before the row below it', `${a.code} ${a.file.split('\n').findIndex((l) => l.startsWith('| Worker models'))} ${a.file.split('\n').findIndex((l) => l.startsWith('| Check-in times'))}`,
  `0 ${a.file.split('\n').findIndex((l) => l.startsWith('| Check-in times')) - 1} ${a.file.split('\n').findIndex((l) => l.startsWith('| Check-in times'))}`);
t('DS-389 and drift no longer names it', drift(a.file).out, 'no drift');
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const c = join(T, 'gate.md');
  writeFileSync(c, `${P4}| Pre-push checks | \`none\` |\n`);
  const run = (...args) => { try { return { code: 0, out: execFileSync('node', [BIN, 'add-row', ...args], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }).trim() }; } catch (e) { return { code: e.status, err: String(e.stderr).trim() }; } };
  const w = run('4', 'Local gate attestation', 'web = pnpm --filter web test', 'python = apps/data/scripts/test-like-ci.sh', '--note', 'set by you');
  t('local gate: add-row writes a list row one span per value', w.out, 'ADDED §4 Local gate attestation: | Local gate attestation | `web = pnpm --filter web test` `python = apps/data/scripts/test-like-ci.sh` (set by you) |');
  const items = execFileSync('node', [BIN, 'list', 'local-gate'], { encoding: 'utf8', env: realEnv(c) }).trim().split('\n');
  t('local gate: and desk-env reads both items back', items.join(' | '), 'web = pnpm --filter web test | python = apps/data/scripts/test-like-ci.sh');
  const v = run('4', 'Merge method', 'merge', 'squash');
  t('local gate: a value row given two values is refused', `${v.code} ${/takes one value, not 2/.test(v.err ?? '')}`, '4 true');
}

// DS-1532: a §3 row whose schema names its own cell parser (opencode-go's model spans) is read by
// `show --rows` and `get --json`, and written by add-row, as that parser reads it, never as yes/ask/no.
// Every such key needs a valid multi-value sample here, so a new one is walked too.
{
  const SAMPLES = {
    'opencode-go': { valid: ['kimi-k3.1-pro eu zero-retention', 'minimax-m4 eu zero-retention', 'glm-5.4 us zero-retention'], bad: 'kimi-k3.1-pro eu' },
    'vercel-token-pass': { valid: ['zai/glm-5.3 us zero-retention', 'moonshotai/kimi-k3.1-pro eu zero-retention'], bad: 'zai/glm-5.3 us' }, // DS-1767
  };
  const own = ROWS.filter(ownCellPerm);
  t('DS-1532 AC3 opencode-go is a §3 row with its own cell parser', own.some((e) => e.id === 'opencode-go'), true);
  t('DS-1532 AC3 every such row has a multi-value sample here', own.filter((e) => !(SAMPLES[e.id]?.valid.length > 1)).map((e) => e.id).join(', '), '');
  const tplText = readFileSync(join(ROOT, 'desk-config.md'), 'utf8');
  const c = join(T, 'own-cell.md');
  const env = driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const run = (...args) => { const r = spawnSync('node', [BIN, ...args], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
  for (const e of own) {
    const { valid, bad } = SAMPLES[e.id] ?? { valid: [] };
    const fresh = () => writeFileSync(c, tplText.split('\n').filter((l) => !l.startsWith(`| \`${e.id}\` |`)).join('\n'));
    const enforced = checkRow(e, valid);
    t(`DS-1532 AC3 ${e.id}: the enforcing reader takes the sample`, `${enforced.errors.length} ${Array.isArray(enforced.value)}`, '0 true');
    fresh();
    const w = run('add-row', '3', e.id, ...valid, '--note', 'set by you');
    const shown = `§3 ${e.label} (${e.id}) = ${valid.join(' · ')}`;
    t(`DS-1532 AC2 ${e.id}: add-row writes every value, one span each, and reads every span back`, `${w.code}\n${w.out}`,
      `0\nADDED §3 ${e.label}: ${tplText.split('\n').find((l) => l.startsWith(`| \`${e.id}\` |`)).replace(/`TODO` \|$/, `${valid.map((x) => `\`${x}\``).join(' ')} (set by you) |`)}\n${shown}`);
    t(`DS-1532 AC1 ${e.id}: show --rows prints each span, not the yes/ask/no fallback`, run('show', '--rows', e.id).out, shown);
    const row = JSON.parse(run('get', '--json', e.id).out).rows[e.id];
    t(`DS-1532 AC3 ${e.id}: get --json agrees with the enforcing reader`, JSON.stringify({ value: row.value, items: row.items, parsed: row.parsed, errors: row.errors }),
      JSON.stringify({ value: valid[0], items: valid, parsed: enforced.value, errors: [] }));
    fresh();
    const r = run('add-row', '3', e.id, valid[0], bad);
    const said = checkRow(e, [bad]).errors[0]?.error.replace(/^desk(-env)?: /, '');
    t(`DS-1532 AC2 ${e.id}: a value its parser refuses is refused with that parser's message, and nothing is written`,
      `${r.code} ${!!said && r.err.includes(said)} ${/takes yes, ask or no|takes one value/.test(r.err)} ${readFileSync(c, 'utf8').includes(`| \`${e.id}\` |`)}`, '4 true false false');
    // `row set` (DS-1502) checks and writes the row by the same parser, on a row the config has.
    const seeded = run('add-row', '3', e.id, valid[0]).code;
    const s = run('row', 'set', e.id, ...valid);
    t(`DS-1532 ${e.id}: row set writes every value its parser takes, one span each, over the row the config has`,
      `${seeded} ${s.code} ${s.out.endsWith(`: \`${valid[0]}\` -> ${valid.map((x) => `\`${x}\``).join(' ')} (previous copy: ${c}.bak)`)} ${run('show', '--rows', e.id).out}`, `0 0 true ${shown}`);
    const before = readFileSync(c, 'utf8');
    const sb = run('row', 'set', e.id, valid[0], bad);
    t(`DS-1532 ${e.id}: row set refuses a value its parser refuses with that parser's message, and writes nothing`,
      `${sb.code} ${!!said && sb.err.includes(said)} ${/is not `yes`/.test(sb.err)} ${readFileSync(c, 'utf8') === before}`, '4 true false true');
  }
}

// DS-1502 AC3: `desk-env row set` changes a row the config has, checked against the row's form first and
// keeping the previous copy, and adds one the config lacks from the template.
{
  const f = join(T, 'set.md');
  const set = (env, ...args) => { try { return { code: 0, out: execFileSync('node', [BIN, 'row', 'set', ...args], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: f, ...env }), stdio: 'pipe' }).trim() }; } catch (e) { return { code: e.status, err: String(e.stderr).trim() }; } };
  const perm = (id) => execFileSync('node', [BIN, 'perm', id], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: f }) }).trim();
  writeFileSync(f, conf({ omit: ['pr-ready'] }));
  const was = readFileSync(f, 'utf8');
  let s = set({}, 'git-push', 'ask');
  t('DS-1502 AC3 row set changes a §3 row and prints the value read back from the file, with the backup',
    `${s.code} ${/^SET §3 git-push: `\w+` -> `ask` \(previous copy: .*set\.md\.bak\)$/.test(s.out)} ${perm('git-push')}`, '0 true ask');
  t('DS-1502 AC3 the previous copy is the config as it was', readFileSync(`${f}.bak`, 'utf8') === was, true);
  const now = readFileSync(f, 'utf8');
  s = set({}, 'git-push', 'maybe');
  t('DS-1502 AC3 a value the row\'s form refuses is refused naming the form, and nothing is written',
    `${s.code} ${/nothing written: §3 git-push: "maybe" is not `yes`.* or `no`/.test(s.err)} ${readFileSync(f, 'utf8') === now}`, '4 true true');
  s = set({}, 'git-push', 'ask');
  t('DS-1502 AC3 the value the row already holds writes nothing', `${s.code} ${s.out}`, '0 UNCHANGED §3 git-push: already `ask`. Nothing written.');
  s = set({}, 'pr-ready', 'yes');
  t('DS-1502 AC3 a row the config lacks is added from the template, and read back',
    `${s.code} ${/^SET §3 pr-ready: \(no row\) -> `yes`/.test(s.out)} ${perm('pr-ready')} ${readFileSync(`${f}.bak`, 'utf8') === now}`, '0 true yes true');
  s = set({}, 'default-branch', 'main', 'trunk');
  t('DS-1502 AC3 a value row given two values is refused', `${s.code} ${/takes one value, not 2/.test(s.err)}`, '4 true');
  s = set({}, 'handoff-pct', 'lots');
  t('DS-1502 AC3 a whole-number row refuses a word', `${s.code} ${/nothing written: §2 Handoff at context %: "lots" is not/.test(s.err)}`, '4 true');
  s = set({}, 'no-such-row', 'x');
  t('DS-1502 AC3 a row desk does not know is refused', `${s.code} ${/no config row "no-such-row"/.test(s.err)}`, '4 true');
  s = set({ DESK_AUTOPILOT_WORKER: '1' }, 'git-push', 'yes');
  t('DS-1502 a worker is refused row set, and nothing is written', `${s.code} ${/refused in an autopilot worker/.test(s.err)} ${perm('git-push')}`, '4 true ask');
  // DS-1800 AC5: §4 Health fixes, as /desk-setup records it, refuses a fix that raises privileges.
  const before = readFileSync(f, 'utf8');
  s = set({}, 'health-fixes', 'database: sudo docker start acme-pg');
  t('DS-1800 AC5 row set refuses a health fix that needs sudo, and writes nothing',
    `${s.code} ${/nothing written: §4 Health fixes: .*raises privileges/.test(s.err)} ${readFileSync(f, 'utf8') === before}`, '4 true true');
}

// DS-1800: §4 Health fixes items, `<check id>: <command>`, each check once, none raising privileges.
{
  const row = ROWS.find((e) => e.id === 'health-fixes');
  t('DS-1800 Health fixes is a §4 list row', `${row?.section} ${row?.kind} ${row?.label}`, '4 list Health fixes');
  t('DS-1800 AC1 items parse to a check and its command', JSON.stringify(checkRow(row, ['database: orb start', 'disk: ./scripts/free.sh --yes']).value),
    JSON.stringify([{ check: 'database', command: 'orb start' }, { check: 'disk', command: './scripts/free.sh --yes' }]));
  t('DS-1800 none is none', JSON.stringify(checkRow(row, ['none']).value), '["none"]');
  const refused = (items) => checkRow(row, items).errors.length;
  t('DS-1800 AC5 a fix raising privileges is refused, however it is written',
    [['database: sudo docker start x'], ['database: /usr/bin/sudo orb start'], ['database: orb start && sudo docker start x'], ['database: doas x'], ['database: su -c x'], ['database: (pkexec x)'], ["database: sh -c 'sudo docker start x'"], ['database: bash -c "/usr/bin/sudo orb start"']].map(refused).join(' '), '1 1 1 1 1 1 1 1');
  t('DS-1800 a word holding sudo is no sudo', refused(['database: ./scripts/pseudo-start.sh --sudoers-free']), 0);
  t('DS-1800 an unknown check, a missing command, a check named twice or the browser check (it holds no spawn) is refused',
    [['network: x'], ['database:'], ['database: a', 'database: b'], ['browser: x']].map(refused).join(' '), '1 1 1 1');
  const { parseHealthFixes } = await import('../desk/bin/config-schema.mjs');
  t('DS-1800 a refused item is left out of the fixes the pass runs', JSON.stringify(parseHealthFixes(['database: sudo x', 'disk: df']).fixes), JSON.stringify([{ check: 'disk', command: 'df' }]));
}

// DS-1381: a row whose whole table the config lacks brings the template's subsection with it, the
// table's other rows left out, before the next template heading the config has.
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const tplText = readFileSync(join(ROOT, 'desk-config.md'), 'utf8');
  const cut = (text, heading) => { const ls = text.split('\n'); const s = ls.indexOf(heading); const e = ls.findIndex((l, i) => i > s && /^##/.test(l)); return [...ls.slice(0, s), ...ls.slice(e)].join('\n'); };
  const between = (text, from, to) => { const ls = text.split('\n'); return ls.slice(ls.indexOf(from), ls.indexOf(to)).join('\n'); };
  const c = join(T, 'standing.md');
  const run = (...args) => { try { return { code: 0, out: execFileSync('node', [BIN, 'add-row', ...args], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }).trim() }; } catch (e) { return { code: e.status, err: String(e.stderr).trim() }; } };
  const driftOut = () => { try { return execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }); } catch (e) { return String(e.stdout); } };
  const heads = () => readFileSync(c, 'utf8').split('\n').filter((l) => l === '### Standing answers').length;
  const at = (key) => readFileSync(c, 'utf8').split('\n').findIndex((l) => l.startsWith(`| \`${key}\` |`));
  // The template's subsection with only standing-merge left in its table, set to yes (x).
  const want = between(tplText, '### Standing answers', '### Local and shared state').split('\n')
    .filter((l) => !/^\| `standing-/.test(l) || l.startsWith('| `standing-merge` |'))
    .map((l) => (l.startsWith('| `standing-merge` |') ? l.replace(/`TODO` \|$/, '`yes` (x) |') : l)).join('\n');
  t('DS-1381 the fixture template has a Standing answers table with a TODO standing-merge', want.includes('| `ask` | `yes` (x) |'), true);
  writeFileSync(c, cut(tplText, '### Standing answers'));
  t('DS-1381 the fixture config has no Standing answers heading', heads(), 0);
  const w = run('3', 'standing-merge', 'yes', '--note', 'x');
  t('DS-1381 AC1 add-row exits 0 and prints ADDED', `${w.code} ${(w.out ?? w.err).split('\n')[0].startsWith('ADDED §3 standing-merge: ')}`, '0 true');
  t('DS-1381 AC1 the config holds the template\'s heading, intro, header and trailing prose with that one row, before Local and shared state',
    between(readFileSync(c, 'utf8'), '### Standing answers', '### Local and shared state'), want);
  t('DS-1381 AC1 desk-env perm reads it back', execFileSync('node', [BIN, 'perm', 'standing-merge'], { encoding: 'utf8', env: realEnv(c) }).trim(), 'yes');
  const d = driftOut();
  t('DS-1381 AC3 drift names no line for standing-merge', d.includes('standing-merge'), false);
  t('DS-1381 AC3 drift still names each standing row not yet added', ['undraft', 'base-push', 'ci-rerun', 'upload', 'prod-deploy', 'prod-migration'].every((k) => d.includes(`MISSING  §3 standing-${k}:`)), true);
  const u = run('3', 'standing-undraft', 'yes');
  t('DS-1381 AC2 the next row goes in the same table, after standing-merge', `${u.code} ${at('standing-undraft') - at('standing-merge')}`, '0 1');
  t('DS-1381 AC2 the config still has exactly one Standing answers heading', heads(), 1);
  const rest = [['base-push', 'yes'], ['ci-rerun', 'yes'], ['upload', 'yes'], ['prod-deploy', 'ask'], ['prod-migration', 'ask']].map(([k, v]) => run('3', `standing-${k}`, v).code);
  t('DS-1381 with all seven standing rows answered, drift prints no drift', `${rest.join(' ')} ${heads()} ${driftOut().trim()}`, '0 0 0 0 0 1 no drift');
  // AC4: with the template's next heading missing too, it goes before the one after that, not at the end.
  writeFileSync(c, cut(cut(tplText, '### Standing answers'), '### Local and shared state'));
  const n = run('3', 'standing-merge', 'yes', '--note', 'x');
  t('DS-1381 AC4 with no Local and shared state heading it goes before Not configurable', `${n.code} ${between(readFileSync(c, 'utf8'), '### Standing answers', '### Not configurable')}`, `0 ${want}`);
  writeFileSync(c, readFileSync(c, 'utf8').replace(/### Standing answers[^]*?(?=### Not configurable)/, '### Standing answers\n\n'));
  const e = run('3', 'standing-undraft', 'yes');
  t('DS-1381 a config with the heading but no row of its table is refused, never given a second heading', `${e.code} ${heads()}`, '4 1');
}

// DS-568 AC4: a config with no §4 Person-step labels row is named MISSING against the real template, so
// /desk-setup asks for it (its step 1 says to, writing none when given none), and none reads as no labels.
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const c = join(T, 'steps.md');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n`);
  let out = '';
  try { out = execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }); } catch (e) { out = String(e.stdout); }
  t('DS-568 AC4 a config with no Person-step labels row has it named MISSING', out.includes('MISSING  §4 "Person-step labels"'), true);
  const setup = readFileSync(join(ROOT, 'skills/desk-setup/references/step-1-detect.md'), 'utf8');
  t('DS-568 AC4 /desk-setup asks for the row, writing none when given none', /\*\*Person-step labels\.\*\* Ask [^]*?with none named, or with Tracker `none`, write `none`/.test(setup), true);
  const w = execFileSync('node', [BIN, 'add-row', '4', 'Person-step labels', 'none'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' });
  t('DS-568 AC4 an answer of none is written as the row', `${w.startsWith('ADDED §4')} ${readFileSync(c, 'utf8').includes('| Person-step labels | `none` |')}`, 'true true');
  const read = execFileSync('node', ['--input-type=module', '-e', `import { personStepLabels } from ${JSON.stringify(MODULE)}; console.log(JSON.stringify(personStepLabels()));`], { encoding: 'utf8', env: realEnv(c) }).trim();
  t('DS-568 AC3 a row of none names no labels', read, '[]');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Person-step labels | \`ben-step\` \`Operator-Task\` |\n`);
  t('DS-568 AC1 each label is read, lowercased', execFileSync('node', ['--input-type=module', '-e', `import { personStepLabels } from ${JSON.stringify(MODULE)}; console.log(JSON.stringify(personStepLabels()));`], { encoding: 'utf8', env: realEnv(c) }).trim(), '["ben-step","operator-task"]');
}

// A config with no §4 Person-input labels row has it named MISSING, an answer of none is written as
// the row, and none reads as no labels.
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const inputs = (c) => execFileSync('node', ['--input-type=module', '-e', `import { personInputLabels } from ${JSON.stringify(MODULE)}; console.log(JSON.stringify(personInputLabels()));`], { encoding: 'utf8', env: realEnv(c) }).trim();
  const c = join(T, 'inputs.md');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Person-step labels | \`ben-step\` |\n`);
  let out = '';
  try { out = execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }); } catch (e) { out = String(e.stdout); }
  t('DS-682 AC10 a config with no Person-input labels row has it named MISSING', out.includes('MISSING  §4 "Person-input labels"'), true);
  t('DS-682 AC10 with the row unset, no input labels are read', inputs(c), '[]');
  const w = execFileSync('node', [BIN, 'add-row', '4', 'Person-input labels', 'none'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' });
  t('DS-682 AC10 an answer of none is written as the row, and reads as no labels', `${w.startsWith('ADDED §4')} ${readFileSync(c, 'utf8').includes('| Person-input labels | `none` |')} ${inputs(c)}`, 'true true []');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Person-input labels | \`Ben-Input\` |\n`);
  t('DS-682 AC2 each input label is read, lowercased', inputs(c), '["ben-input"]');
}

// DS-1317: §4 Priorities only you set of none names no priority (a Jira value called None is not one),
// as desk-jira's cfg_list reads it; each value is read lowercased.
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const top = (c) => execFileSync('node', ['--input-type=module', '-e', `import { userOnlyPriorities } from ${JSON.stringify(MODULE)}; console.log(JSON.stringify(userOnlyPriorities()));`], { encoding: 'utf8', env: realEnv(c) }).trim();
  const c = join(T, 'user-only.md');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Priorities only you set | \`none\` |\n`);
  t('DS-1317 a Priorities only you set row of none names no priority', top(c), '[]');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Priorities only you set | \`P0\` \`Highest\` |\n`);
  t('DS-1317 each priority only the person sets is read, lowercased', top(c), '["p0","highest"]');
  writeFileSync(c, `${P4}| Labels | \`any\` |\n| Priorities only you set | \`none\` \`P2\` |\n`);
  let refused = '';
  try { top(c); } catch (e) { refused = String(e.stderr); }
  t('DS-1317 a row that cannot be read throws, never reading as no priority', /mixes `none` with other items/.test(refused), true);
}

// DS-689 AC5: a config with no §4 Append-only paths row has it named MISSING, /desk-setup asks for it
// suggesting none, and an answer of none is written as the row.
{
  const realEnv = (c) => driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') });
  const c = join(T, 'append-only.md');
  writeFileSync(c, `${P4}| Incidental paths | \`none\` |\n`);
  let out = '';
  try { out = execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' }); } catch (e) { out = String(e.stdout); }
  t('DS-689 AC5 a config with no Append-only paths row has it named MISSING', out.includes('MISSING  §4 "Append-only paths"'), true);
  const detect = readFileSync(join(ROOT, 'skills', 'desk-setup', 'references', 'step-1-detect.md'), 'utf8');
  t('DS-689 AC5 /desk-setup asks for the row, suggesting none', /\*\*Append-only paths\.\*\* Ask [^]*?suggesting `none`/.test(detect), true);
  const w = execFileSync('node', [BIN, 'add-row', '4', 'Append-only paths', 'none'], { encoding: 'utf8', env: realEnv(c), stdio: 'pipe' });
  t('DS-689 AC5 an answer of none is written as the row', `${w.startsWith('ADDED §4')} ${readFileSync(c, 'utf8').includes('| Append-only paths | `none` |')}`, 'true true');
}

// The shipped template compared with itself: every row it declares is found, the ledger is not a row.
const self = execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md'), DESK_CONFIG: join(ROOT, 'desk-config.md') }) }).trim();
t('the template has no drift against itself', self, 'no drift');

// The Recommended column agrees between the setup interview and the template, on every shared key.
const recommended = (path, header) => {
  const out = {};
  let inTable = false;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.startsWith('|')) { inTable = false; continue; }
    if (line.startsWith('| Key |')) { inTable = line.startsWith(header); continue; }
    const m = /^\| `([a-z0-9-]+)` \|/.exec(line);
    if (!inTable || !m) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    out[m[1]] = cells[header.split('|').length - 3]?.replace(/`/g, '').split(/[\s(]/)[0];
  }
  return out;
};
const fromRows = recommended(join(ROOT, 'skills', 'desk-setup', 'references', 'permission-rows.md'), '| Key | Recommended |');
const fromTpl = recommended(join(ROOT, 'desk-config.md'), '| Key | Capability | Recommended |');
const shared = Object.keys(fromRows).filter((k) => k in fromTpl);
t('permission-rows.md and desk-config.md share the §3 keys', shared.length > 40, true);
t('their Recommended values agree', shared.filter((k) => fromRows[k] !== fromTpl[k]).map((k) => `${k} ${fromRows[k]}/${fromTpl[k]}`).join(', '), '');
for (const k of ['git-force-with-lease', 'worktree-remove', 'pr-ready', 'pr-merge-green', 'autopilot-merge', 'jira-close']) {
  t(`AC1 ${k} is recommended yes`, `${fromRows[k]}/${fromTpl[k]}`, 'yes/yes');
}

// Rows for opening and commenting on a GitHub issue in the repo: recommended ask, offered by setup
// (permission-rows.md) with the harness rule each grants and a reach that says it is any repo, read by
// desk-env by key, and named as missing from a config that predates them.
const rowsText = readFileSync(join(ROOT, 'skills', 'desk-setup', 'references', 'permission-rows.md'), 'utf8');
const { PERMISSION_KEYS } = await import('../desk/bin/desk-env.mjs');
for (const [k, rule] of [['gh-issue-create', 'Bash(gh issue create *)'], ['gh-issue-comment', 'Bash(gh issue comment *)']]) {
  t(`#810 ${k} is recommended ask in both`, `${fromRows[k]}/${fromTpl[k]}`, 'ask/ask');
  t(`#810 ${k} grants ${rule} when set to yes`, rowsText.split('\n').some((l) => l.startsWith(`| \`${k}\` |`) && l.includes(`\`${rule}\``)), true);
  t(`#810 desk-env reads ${k} by its key`, PERMISSION_KEYS[k], k);
  t(`#810 ${k}'s reach says the rule reaches any repo`, rowsText.split('\n').some((l) => l.startsWith(`| \`${k}\` |`) && l.includes('_Reach_: the rule') && l.includes('**any**')), true);
}
{
  const c = join(T, 'drift-810.md');
  writeFileSync(c, conf());
  let out = '';
  try { out = execFileSync('node', [BIN, 'drift'], { encoding: 'utf8', env: driftEnv({ DESK_CONFIG: c, DESK_CONFIG_TEMPLATE: join(ROOT, 'desk-config.md') }), stdio: 'pipe' }); } catch (e) { out = String(e.stdout); }
  t('#810 a config without the rows has them named as missing', ['gh-issue-create', 'gh-issue-comment'].every((k) => out.includes(`MISSING  §3 ${k}`)), true);
}

// §1 Git author name / email, which spawn-worker.sh exports as GIT_AUTHOR_* and GIT_COMMITTER_*:
// `Name <email>` or `Name` / `email` prints NAME<TAB>EMAIL; unset or `none` exits 3; anything else 4.
const gitAuthor = (cell) => {
  const f = join(T, 'author.md');
  writeFileSync(f, `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Git author name / email | ${cell} |\n`);
  try { return execFileSync('node', [BIN, 'git-author'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, DESK_CONFIG: f, DESK_MACHINE: join(T, 'none.md'), HOME: T } }).replace(/\t/g, ' | ').trim(); }
  catch (e) { return `exit ${e.status}`; }
};
t('git-author reads Name <email>, past its note', gitAuthor('`Ben Lavender <ben@example.com>` (50 of 50 recent commits)'), 'Ben Lavender | ben@example.com');
t('git-author reads Name / email as two spans', gitAuthor('`Ben Lavender` / `ben@example.com`'), 'Ben Lavender | ben@example.com');
t('git-author keeps an apostrophe in the name', gitAuthor("`Pat O'Neil <pat@example.com>`"), "Pat O'Neil | pat@example.com");
t('git-author TODO is unset', gitAuthor('`TODO` (must match what your commits in this repo already use)'), 'exit 3');
t('git-author blank is unset', gitAuthor(''), 'exit 3');
t('git-author none is unset', gitAuthor('`none`'), 'exit 3');
t('git-author with no email is refused', gitAuthor('`Ben Lavender`'), 'exit 4');
t('git-author with no name is refused', gitAuthor('`<ben@example.com>`'), 'exit 4');
// #750: outside a configured repo `paths` prints the machine paths, reports the per-repo ones unset
// and still exits 4; `paths --machine` prints only the machine paths.
{
  const none = { ...process.env, DESK_CONFIG: '', DESK_REPO_DIR: T, DESK_REPO_ROOT: '', DESK_MACHINE: join(T, 'none.md'), HOME: T };
  delete none.DESK_CONFIG; delete none.DESK_REPO_ROOT; delete none.DESK_SKILLS_DIR;
  const r = spawnSync('node', [BIN, 'paths'], { encoding: 'utf8', env: none });
  const machine = ['DESK_HOME', 'DESK_BIN', 'DESK_RUN_BIN', 'DESK_SKILLS_DIR', 'DESK_LOCK_DIR', 'DESK_IS_WSL'];
  t('DS-858 AC5 paths outside a configured repo still exits 4', r.status, 4);
  t('DS-858 AC4 paths there prints every machine path with its value', machine.every((k) => new RegExp(`^${k}='[^']+'$`, 'm').test(r.stdout)), true);
  t('DS-858 AC4 DESK_SKILLS_DIR is the default under HOME', r.stdout.includes(`DESK_SKILLS_DIR='${join(T, '.agents', 'skills')}'`), true);
  const perRepo = ['DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_SLUG', 'DESK_DEFAULT_BRANCH', 'DESK_STATE', 'DESK_DEV_PORT'];
  t('DS-858 AC5 each per-repo path is reported unset, none given a value', perRepo.every((k) => r.stdout.includes(`# ${k} unset: no repo config`) && !r.stdout.includes(`${k}=`)), true);
  t('DS-858 AC5 paths there says no repo config was found', /no repo config found/.test(r.stderr), true);
  const m = execFileSync('node', [BIN, 'paths', '--machine'], { encoding: 'utf8', env: none });
  t('#750 paths --machine prints the machine paths there', ['DESK_HOME', 'DESK_BIN', 'DESK_SKILLS_DIR', 'DESK_LOCK_DIR'].every((k) => m.includes(`${k}=`)) && !m.includes('DESK_REPO_ROOT='), true);
  const c = join(T, 'paths.md');
  writeFileSync(c, `${P2}| Primary repo root | \`${repoDir}\` | |\n`);
  const inRepo = spawnSync('node', [BIN, 'paths'], { encoding: 'utf8', env: { ...none, DESK_CONFIG: c, DESK_REPO_OVERRIDE: 'acme/widgets' } });
  t('DS-858 AC6 paths inside a configured repo exits 0', inRepo.status, 0);
  t('DS-858 AC6 and prints every path with a value', PATH_VARS.every((k) => new RegExp(`^${k}='[^']+'$`, 'm').test(inRepo.stdout)) && !inRepo.stdout.includes('unset'), true);
  t('DS-858 AC6 DESK_REPO_ROOT is the configured root', inRepo.stdout.includes(`DESK_REPO_ROOT='${repoDir}'`), true);
}
// #746: a skill reads the config's rows through `desk-env show`: headings and tables, not the prose,
// and not the §3c rule ledger unless asked for by name.
{
  const text = '# Desk config\n\nIntro prose.\n\n---\n\n## Rules for the agent reading this file\n\n5. **The Recommended column is not this user\'s answer.**\n\n---\n\n## 1. You\n\nProse about you.\n\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n\n'
    + '## 3. Permissions\n\n### Git\n\nWhy these matter.\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `git-push` | push | `ask` | `yes` |\n\n'
    + '```bash\n| not | a row |\n```\n\n## 3c. Harness rules written by setup\n\nLedger prose.\n\n| Rule | List | Owning rows | Added |\n|---|---|---|---|\n| `Bash(x)` | allow | `git-push` | 2026-10-21 |\n';
  const all = configRows(text);
  t('#746 show keeps the headings and table rows', ['# Desk config', '## 1. You', '| GitHub handle | `me` |', '### Git', '| `git-push` | push | `ask` | `yes` |'].every((l) => all.split('\n').includes(l)), true);
  t('#746 and leaves out the prose and a fenced block', /prose|Why these|not \| a row/i.test(all), false);
  t('#746 and the §3c ledger', /3c|Bash\(x\)/.test(all), false);
  t('#746 the rules for the agent reading it are printed whole, prose and all', all.includes("## Rules for the agent reading this file\n\n5. **The Recommended column is not this user's answer.**"), true);
  t('#746 but not when a section is named', configRows(text, ['1']).includes('Rules for the agent'), false);
  t('#746 a named section is printed alone', configRows(text, ['1']), '## 1. You\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |');
  t('DS-875 AC4 §3c is never printed, even when named', /3c|Bash\(x\)|Ledger/.test(configRows(text, ['§3c', '3', '1', 'rules'])), false);
  t('DS-875 AC4 `rules` names the rules for the agent, prose and all', configRows(text, ['rules', '1']).startsWith("## Rules for the agent reading this file\n\n5. **The Recommended column is not this user's answer.**\n\n## 1. You"), true);
  const showEnv = { ...process.env, DESK_CONFIG: join(T, 'show.md'), DESK_MACHINE: join(T, 'none.md'), HOME: T };
  writeFileSync(join(T, 'show.md'), text);
  t('#746 desk-env show prints the same', execFileSync('node', [BIN, 'show', 'rules', '3'], { encoding: 'utf8', env: showEnv }).trim(), configRows(text, ['rules', '3']));
  const showRun = (args, env = showEnv) => spawnSync('node', [BIN, 'show', ...args], { encoding: 'utf8', env });
  t('#746 with no config it exits 3', showRun([], { ...showEnv, DESK_CONFIG: join(T, 'missing.md') }).status, 3);
  t('DS-875 AC4 desk-env show 3c exits 2 and prints no ledger', (({ status, stdout }) => `${status} ${/Bash\(x\)/.test(stdout)}`)(showRun(['3', '§3c'])), '2 false');
  t('DS-875 an unknown section exits 2, naming it', (({ status, stderr }) => `${status} ${/"9"/.test(stderr)}`)(showRun(['9'])), '2 true');
  t('DS-875 AC4 every section show prints leaves the ledger out', /Bash\(x\)|3c/.test(showRun([]).stdout), false);
  // issue-1533: `show --rows` prints only the named rows, one line each, and names an unset one.
  const help = `(${'help text a reader of this row needs and the checkout does not. '.repeat(40)})`;
  writeFileSync(join(T, 'rows.md'), ['## 1. You', '| Field | Value |', '|---|---|', '| Name | `Pat Example` |', '| Short form colleagues use | `TODO` |', '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `read-calendar` | read | `yes` | `yes` |', '',
    '## 4. Project', '| Field | Value |', '|---|---|', '| Check-out destination | `#team` (where the post goes) |', `| Check builds | \`none\` ${help} |`,
    '| No longer on the team | `Ana` `Bo` |', ''].join('\n'));
  const rowsRun = showRun(['--rows', 'name', 'short-name', 'read-calendar', 'read-slack-own', 'checkout-destination', 'former-members'], { ...showEnv, DESK_CONFIG: join(T, 'rows.md') });
  t('issue-1533 AC1 show --rows prints the named rows alone, one line each', `${rowsRun.status}\n${rowsRun.stdout}`, ['0',
    '§1 Name (name) = Pat Example',
    '§1 Short form colleagues use (short-name) = UNSET',
    '§3 read-calendar (read-calendar) = yes',
    '§3 read-slack-own (read-slack-own) = UNSET (reads as no)',
    '§4 Check-out destination (checkout-destination) = #team',
    '§4 No longer on the team (former-members) = Ana · Bo', ''].join('\n'));
  t('issue-1533 an unknown id exits 2, naming it', (({ status, stderr }) => `${status} ${/"nope"/.test(stderr)}`)(showRun(['--rows', 'name', 'nope'])), '2 true');
  t('issue-1533 no id exits 2', showRun(['--rows']).status, 2);
  t('issue-1533 with no config it exits 3', showRun(['--rows', 'name'], { ...showEnv, DESK_CONFIG: join(T, 'missing.md') }).status, 3);
}
// The schema (config-schema.mjs) against the shipped template, both ways, and the id tables desk-env
// derives from it against the literals they replaced.
{
  const tpl = readFileSync(join(ROOT, 'desk-config.md'), 'utf8');
  const named = (list) => list.map(({ section, label }) => `§${section} ${label}`).join(' / ');
  const cov = coverage(declaredRows(tpl));
  t('DS-867 AC1 every row the template declares in §0 to §5 has a schema entry with its section and label', named(cov.missing), '');
  t('DS-867 AC2 every schema entry names a row or table the template declares', named(cov.extra), '');
  const declared = declaredRows(tpl);
  t('DS-867 AC1 the §3c ledger and the review asks are not declared rows', declared.rows.some((r) => r.section === '3c' || /^(todo|rule)$/i.test(r.label)), false);
  t('DS-867 AC1 the §0 to §5 rows are all read', ['0', '1', '2', '3', '3b', '4', '5'].every((s) => declared.rows.some((r) => r.section === s)), true);
  const added = tpl.replace('| Slack channels |', '| Pager rota | `TODO` |\n| Slack channels |');
  t('DS-867 AC3 a template row the schema lacks is named by section and label', named(coverage(declaredRows(added)).missing), '§4 Pager rota');
  t('DS-867 AC3 so is a removed one, from the schema side', named(coverage(declaredRows(tpl.replace(/^\| Slack channels \|.*\n/m, ''))).extra), '§4 Slack channels');
  t('DS-867 every schema id is unique', ROWS.length - new Set(ROWS.map((e) => e.id)).size, 0);
  t('DS-867 every entry has a known kind and section', ROWS.filter((e) => !['value', 'list', 'perm', 'table'].includes(e.kind) || !['0', '1', '2', '3', '3b', '4', '5'].includes(e.section)).map((e) => e.id).join(' '), '');

  // AC4: the literals desk-env held before the schema, as `id|section|row`, `|table` marking a table id.
  const BEFORE_ROWS = [
    'gh-repo|0|GitHub repo', 'default-branch|0|Default branch', 'repo-description|0|One-line description', 'github-handle|1|GitHub handle',
    'jira-email|1|Jira email', 'jira-display-name|1|Jira display name', 'jira-account-id|1|Jira account id', 'git-author|1|Git author name / email',
    'name|1|Name', 'repo-root|2|Primary repo root', 'worktrees-dir|2|Worktrees directory', 'handoff-dir|2|Handoff directory',
    'backups-dir|2|Backups directory', 'design-dir|2|Design canvases directory', 'wsl|2|Running on WSL?', 'browser-profile|2|Signed-in browser profile',
    'handoff-pct|2|Handoff at context %', 'handoff-pct-1m|2|Handoff at context % on a 1M window', 'tracker|4|Tracker', 'jira-site|4|Jira site',
    'jira-project|4|Jira project', 'ticket-pattern|4|Ticket key pattern', 'in-progress-state|4|In-progress state', 'review-state|4|Review state',
    'done-state|4|Done state', 'jira-priority|4|Priority', 'jira-other-fields|4|Other fields', 'jira-required-fields|4|Required fields',
    'jira-size-field|4|Size field', 'jira-priority-user-only|4|Priorities only you set', 'jira-cloudid|4|Jira cloudId', 'labels|4|Labels',
    'person-step-labels|4|Person-step labels', 'person-input-labels|4|Person-input labels', 'required-checks|4|Required checks',
    'work-id-patterns|4|Other work id patterns', 'merge-holds|4|Merge holds', 'incidental-paths|4|Incidental paths',
    'append-only-paths|4|Append-only paths', 'merge-method|4|Merge method', 'local-review|4|Local review command',
    'clean-verdict|4|Clean review verdict', 'review-account|4|Review account', 'gate-reviewers|4|Gate reviewers', 'review-bar|4|Review bar',
    'review-experts|4|Review domain experts', 'agents-sync|4|Project subagents sync', 'package-manager|4|Package manager',
    'command-prefix|4|Command prefix', 'install-cmd|4|Install', 'dev-cmd|4|Dev server', 'typecheck-cmd|4|Typecheck', 'lint-cmd|4|Lint',
    'baseline-checks|4|Baseline checks', 'test-cmd|4|Unit tests', 'related-test-cmd|4|Related tests', 'suite-weight|4|Suite weight',
    'e2e-cmd|4|E2E tests', 'storybook-cmd|4|Storybook', 'build-cmd|4|Build', 'codegen-cmd|4|Codegen', 'integration-cmd|4|Integration tests',
    'acceptance-specs|4|Acceptance specs', 'pre-push-checks|4|Pre-push checks', 'merged-tree-check-cmd|4|Merged-tree check',
    'pr-description-checks|4|PR-description checks', 'seed-cmd|4|Seed', 'db-url-var|4|Database URL variable', 'db-migrate-cmd|4|Database migrate',
    'branch-protection|4|Branch protection', 'advisory-checks|4|Advisory checks', 'flaky-checks|4|Known flaky checks', 'state-checks|4|State checks',
    "operator-checks|4|Checks workers can't fix", 'check-builds|4|Check builds', 'live-reads|4|Live reads', 'host-actions|4|Host actions', 'pre-merge-steps|4|Pre-merge steps',
    'evidence-workflow|4|Evidence workflow', 'worker-workflows|4|Worker workflows', 'worker-read-repos|4|Worker read-only repos',
    'worker-measure-cmds|4|Worker measuring commands', 'repo-merge-settings|4|Repo merge settings', 'vercel|4|Vercel',
    'staging-bypass|4|Staging bypass token location', 'slack-channels|4|Slack channels', 'review-asks|4|What review here consistently asks for|table',
    'code-reviewer|4|Code reviewer', 'product-owner|4|Product owner', 'repo-instructions|5|Repo instructions',
    'subagents-without-asking|3b|Subagents that may run without asking', 'test-cap|3b|Test worker cap under the test lock',
    'spawn-gate|3b|Spawn gate (available memory)', 'park-after|3b|Park an unanswered question after (minutes)',
    'resume-killed|3b|Resume a killed worker (times)', 'disk-floor|3b|Free disk floor (GB)', 'promotion-slice|3b|Promotion slice size (children)',
    'claim-release|3b|Release idle claims after (hours)', 'usage-pacing|3b|Usage pacing headroom (points)', 'subscription|3b|Subscription',
    'checkin-times|3b|Check-in times', 'intake-query|3b|Intake query', 'file-budget|3b|Per-file collision budget',
    'triage-concurrency|3b|Triage concurrency', 'maintenance-window|3b|Maintenance window', 'maintenance-drain|3b|Maintenance drain limit (minutes)',
    'env-files|4|Env files', 'local-db|4|Local database', 'local-services|4|Local services', 'staging|4|Staging', 'promotion-ref|4|Promotion ref',
    'checkout-destination|4|Check-out destination', 'ai-attribution|5|AI attribution', 'branch-names|5|Branch names', 'pr-title|5|PR title',
    'breakpoints|5|Breakpoints', 'themes|5|Themes', 'design-system|5|Design system', 'dev-port|3b|Preferred dev-server port',
    'concurrency|3b|Autopilot worker concurrency', 'memory-ceiling|3b|Memory ceiling for parallel work (GB)',
    'worker-budget|3b|Autopilot per-worker budget (USD)', 'batch-budget|3b|Autopilot batch budget (USD)', 'worker-models|3b|Worker models',
    'worker-location|3b|Worker location', 'borrow-idle|3b|Borrow idle workers', 'batches-run-by|3b|Batches run by',
    'status-table|3b|Orchestrator status table', 'levers|3b|Phase 0 levers', 'worker-effort|3b|Worker effort', 'codex-models|3b|Codex review',
  ];
  const BEFORE_PERMS = ('read-own-work read-local-git read-others read-slack-public read-figma read-vercel read-confluence read-transcripts '
    + 'read-calendar read-slack-own jira-assign-self jira-comment jira-create jira-edit jira-transition jira-close-own-merged jira-close '
    + 'jira-route jira-others git-commit git-push git-force-with-lease pr-open pr-edit pr-images pr-self-review-comment pr-review-others '
    + 'pr-reply pr-request-review pr-ready pr-auto-merge pr-merge-green merge-feedback-first pr-update-branch pr-conflict-unreviewed '
    + 'pr-conflict-reviewed ci-rerun codex-review ci-protection gh-close-linked-issue gh-issue-create gh-issue-comment autopilot-workers '
    + 'autopilot-worker-mode autopilot-merge merge-hold-routine batch-base-push autopilot-judgement autopilot-reclaim machine-reboot '
    + 'worker-dependency-install worker-screenshots worker-local-services worker-web-read worker-workflow-dispatch db-per-ticket '
    + 'db-clone-staging staging-write local-reindex tests-shared-db worktree-remove branch-delete server-stop skills-edit vercel-env '
    + 'slack-draft slack-send merge-bypass others-prs product-calls legal-content').split(' ');
  // Rows the schema gained after it replaced those literals, each named with its ticket, so a row
  // lost or renamed still fails while a deliberate addition is recorded here.
  const ADDED_ROWS = [
    'test-signin|4|Test sign-in', // DS-804
    'env-placeholders|4|Env placeholder prefixes', // DS-1801
    'generated-files|4|Generated files', // DS-1814
    'tz-test-cmd|4|Timezone tests', // DS-1605
    'health-fixes|4|Health fixes', // DS-1800
    'roadmap-page|4|Roadmap page', // DS-1698
    'other-names|0|Other names', // DS-805
    'harm-swap-growth|3b|Swap growth that holds spawns (GB)', // DS-848
    'harm-tmpfs|3b|tmpfs /tmp size that holds spawns (GB)', // DS-848
    'harm-vmmem|3b|WSL VM share of its grant that holds spawns (%)', // DS-848
    'jira-field-defaults|4|Field defaults',
    'jira-domain-field|4|Domain field', // DS-1613
    'proposal-labels|4|Priority proposal labels',
    'preview-db|4|Preview database', // DS-550
    'plan-first-wait|3b|Plan-first wait before needs-you (hours)', // issue-1384
    'colleague-reminder|3b|Remind a colleague after (working days)', // DS-2020
    'slot-candidates|3b|Propose candidates for a free slot', // #1394
    'admit-candidates|3b|Admit candidates for a free slot', // #1710
    'checkout-worklogs|3b|Check-out work logs', // #1646
    'checkout-still-running|3b|Check-out: still running (minutes)', // DS-1509
    'checkout-section-share|3b|Check-out section share (%)', // DS-1511
    'light-lock-slots|3b|Light lock slots',
    'test-signin-permissions|4|Test sign-in permissions', // DS-1026
    'cloud-sessions|3b|Cloud sessions at once', // #1564
    'worker-memory|3b|Worker memory weight (GB)', // issue-1523
    'queue-priority|3b|Queue order: priority', // #1624
    'priority-hold-max-h|3b|Queue order: priority hold limit (hours)', // DS-1180
    'sweep-files|3b|Sweep: files in scope', // DS-1193
    'sweep-wait-max-h|3b|Sweep: wait limit (hours)', // DS-1193
    'expedite-label|3b|Expedite label', // DS-208
    'placed-order|3b|Queue order: placed tickets', // #1625
    'move-threshold|3b|Queue order: move threshold', // #1625
    'clears-when-max-hours|3b|Show a park a pass checks after (hours)',
    'cloud-env|3b|Cloud environment',
    'pushed-cloud|3b|Cloud for pushed handoffs and fix tries', // #1964
    'cloud-auto-mode|3b|Cloud sessions start in Auto', // #1976
    'stale-check-paths|4|Stale-check paths', // DS-1055
    'overlap-holds|3b|Overlap holds', // DS-1031
    'epic-sibling-sync|3b|Epic sibling sync', // DS-1142
    'outage-reruns-max|3b|Outage re-runs per run', // DS-1183
    'merge-extra-checks|4|Merge extra checks', // DS-1188
    'base-checks|4|Base checks', // DS-1184
    'revert-first|3b|Revert first on a red post-merge lane', // DS-1187
    'promotion-owner|3b|Promotion owner', // DS-1151
    'promotion-lag-cap|3b|Promotion lag cap (hours)', // DS-1151
    'promotion-merge|3b|Promotion merge', // DS-1152
    'done-when|4|Done when', // DS-1166
    'handoff-requeue|3b|Requeue an unstarted handoff', // DS-1185
    'stall-sentinel|3b|Stall sentinel', // DS-1182
    'stall-hours|3b|Stall hours', // DS-1182
    'triage-rules-first|3b|Triage rules first', // DS-1136
    "file-claim-release-hours|3b|Release a parked ticket's file claims after (hours)", // DS-1161
    'test-run-deadline|4|Test run deadline (minutes)', // DS-1173
    'related-large-runs|4|Large related runs',
    'related-lint-cmd|4|Related lint', // DS-1644
    'full-lint|4|Full lint before push', // DS-1644
    'shadow-review|3b|Shadow review of cloud PRs', // issue-1981
    'shadow-hold-limit|3b|Shadow review hold limit', // DS-1516
    'conflict-carry|3b|Carry P2s after a conflict', // DS-2055
    'batch-priority|3b|Batch priority', // #1938
    'main-deploys-prod|4|Main deploys production', // DS-1121
    'ask-gate|3b|Ask gate', // DS-1101
    'ticketless-label|4|Ticketless PR label', // DS-1212
    'production|4|Production', // DS-1165: post-merge reads it
    'sentry-anomaly-rule|3b|Sentry anomaly rule', // DS-210
    'investigations-per-day|3b|Investigations per day', // DS-210
    'investigator-labels|3b|Investigator labels', // DS-210
    'sentry-org|4|Sentry org', // DS-210
    'sentry-projects|4|Sentry projects', // DS-210
    'sentry-environment|4|Sentry environment', // DS-210
    'sentry-token-file|4|Sentry token file', // DS-210
    ...['auto-reconcile|3b|Reconcile typed waits', 'reconcile-done-merged|3b|Reconcile: Done and merged', 'reconcile-person-step|3b|Reconcile: your finished steps',
      'reconcile-landed-hold|3b|Reconcile: landed blockers', 'reconcile-typed-clears|3b|Reconcile: prose waits on one ticket', 'reconcile-retry|3b|Reconcile: retry failed tickets'], // DS-1106
    'reconcile-put-off-cleared|3b|Reconcile: cleared put-offs', // DS-1111
    'dependabot-merge|4|Dependabot merge', // DS-1155
    'codex-risky-paths|3b|Codex risky paths',
    'promotion-cmd|4|Promotion command', // DS-1164
    'promotion-standing-item|4|Promotion: standing item', // DS-1164
    'cloud-idle-nudge|3b|Nudge an idle cloud session after (minutes)', // issue-1974
    'cloud-design-fetch|3b|Cloud sessions fetch design refs', // DS-1290
    'stall-restart|3b|Restart a hung worker', // DS-1105
    'progress-run-aware|3b|Progress clock pauses for test runs', // DS-1653
    'smoke-tier|4|Smoke tier', // DS-1176
    'local-gate|4|Local gate attestation',
    'feature-main-first|3b|Feature main first', // DS-1194
    'refactor-labels|4|Refactor labels', // DS-1194
    'aws-watch-home|4|AWS fallback watch home',
    'gate-advance|3b|Phase gate advance', // DS-1189
    'settle-release-landed|3b|Settle: release landed holds', 'settle-close-superseded|3b|Settle: close superseded PRs',
    'settle-drop-worktree|3b|Settle: remove finished worktrees', // DS-1116
    'triage-semantic-checker|4|Triage semantic checker', // DS-1175
    'decider-judgement-only|3b|Decider: judgement items only', // DS-1174
    'settle-link-mirror|3b|Settle: mirror Blocked by lines', // DS-1118
    'settle-base-format|3b|Settle: format and codegen on a red base', 'format-cmd|4|Format', 'fix-checks|4|Checks a format or codegen run fixes', // DS-1117
    'wait-graph-dead-roots|3b|Wait graph: dead roots', // DS-1140
    'reconcile-keyed-waits|3b|Reconcile: waits on landed work', // DS-1109
    'settle-adopt-pr|3b|Settle: adopt the containing PR', // DS-1119
    'apply-recorded-answers|3b|Apply recorded answers', // DS-1120
    'auto-unblock|3b|Auto-unblock', "unblock-base-move|3b|Unblock: move to the blocker's base", // DS-1138
    'settle-sweep-redo|3b|Settle: rebuild conflicting sweeps', // DS-1197
    'review-round-change|3b|Review tries: only on a change',
    'infra-owner|4|Infra and security owner', 'designer|4|Designer', // DS-1458: route-step.mjs reads them
    'push-notify|3b|Push notification when a batch needs you', // DS-1517: release-watch.mjs rollbackPush reads it
    'deploy-workflow|4|Deploy workflow', // DS-1507: desk-checkout's GitHub collector reads it
    'recheck-base|4|Re-check on a newer base', // DS-1527: the merge driver's re-check reads it
    'fix-repeat-stop|3b|Stop a repeated fix try', // DS-1833: the fix tries step reads it
    'gap-places|3b|Review: gap place lists', // the undraft and fix tries steps read it
    'fix-shared-cause|3b|Shared cause in a second repair', // the fix brief reads it
    'second-rerun-skip|3b|Skip a second rerun that would repeat', // DS-2059: second-rerun.mjs reads it
    'fix-try-wake|3b|Fix try: wake its batch', // the end of a pass reads it
    'route-hold|3b|Hold a refused route', // DS-2053: pass/route-holds-run.mjs reads it
    'unblock-pass|3b|Unblock pass', 'unblock-idle-passes|3b|Unblock pass: idle passes',
    'unblock-held-tickets|3b|Unblock pass: tickets held', 'unblock-held-hours|3b|Unblock pass: hours held', // DS-1810
    'independent-activity|3b|Independent activity during a hold',
    'unblock-daily-tries|3b|Unblock pass: tries a day', // DS-1813
    'unblock-dependabot|3b|Unblock: untended Dependabot PRs', // DS-1816: dependabot.mjs untendedMode reads it
    'lever-time-test|3b|Lever time test', // levers-evaluate.mjs reads it
    'no-access-envs|4|Environments you cannot reach', 'staging-owner|4|Staging owner', 'production-owner|4|Production owner', // DS-1861: step-owner.mjs reads them
  ];
  const ADDED_PERMS = ['worker-preview-db', 'gh-issue-edit', 'accept-review-gaps', 'gh-issue-close', 'desk-file-findings', 'sentry-read', 'investigator-run', // DS-550, #1383, #1434, #1709, #1592, DS-210, DS-210
    'standing-merge', 'standing-undraft', 'standing-base-push', 'standing-ci-rerun', 'standing-upload', 'standing-prod-deploy', 'standing-prod-migration', // DS-1158
    'pr-close-superseded', 'opencode-go', // DS-1452
    'vercel-token-pass', // DS-1767
    'ask-peer-sessions']; // DS-1510
  const sorted = (a) => [...a].sort().join('\n');
  const rowsNow = Object.entries(CONFIG_ROWS).map(([id, r]) => [id, r.section, r.row, ...(r.table ? ['table'] : [])].join('|'));
  t('DS-867 AC4 CONFIG_ROWS holds exactly the ids, sections and rows it held, and the ones added since', sorted(rowsNow), sorted([...BEFORE_ROWS, ...ADDED_ROWS]));
  t('DS-867 AC4 and nothing else on any entry', Object.values(CONFIG_ROWS).filter((r) => Object.keys(r).some((k) => !['section', 'row', 'table'].includes(k))).length, 0);
  t('DS-867 AC4 PERMISSION_KEYS holds exactly the ids and keys it held, and the ones added since', sorted(Object.entries(PERMISSION_KEYS).map(([id, k]) => `${id}=${k}`)), sorted([...BEFORE_PERMS, ...ADDED_PERMS].map((k) => `${k}=${k}`)));
  t('DS-867 AC4 both stay frozen', Object.isFrozen(CONFIG_ROWS) && Object.isFrozen(PERMISSION_KEYS), true);
}

// Every schema entry's type, example and default, and the template's Recommended column, parse by the
// row's type; each type parses a good item and refuses a bad one, fatal only where the reader throws.
{
  const errs = (pairs) => pairs.filter(([, r]) => r.error).map(([id, r]) => `${id}: ${r.error}`).join(' / ');
  t('DS-868 every entry names a known type and has an example', ROWS.filter((e) => !TYPES[e.type] || e.example == null).map((e) => e.id).join(' '), '');
  t('DS-868 AC1 every entry\'s example parses by its type', errs(ROWS.map((e) => [e.id, parseRow(e, e.example)])), '');
  t('DS-868 every default parses by its type', errs(ROWS.filter((e) => 'default' in e).map((e) => [e.id, parseRow(e, e.default)])), '');

  // The template's Recommended cells, by section and row label.
  const recs = [];
  let section = null, col = -1, inTable = false;
  for (const line of readFileSync(join(ROOT, 'desk-config.md'), 'utf8').split('\n')) {
    const h = /^##\s+(\d+[a-z]?)\.\s/.exec(line);
    if (h) section = h[1];
    if (!line.startsWith('|')) { inTable = false; continue; }
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    if (!inTable) { inTable = true; col = cells.findIndex((c) => /^recommended$/i.test(c)); continue; }
    if (col < 0 || /^-+$/.test(cells[0]) || !cells[col]) continue;
    recs.push({ section, label: cells[0], cell: cells[col] });
  }
  t('DS-868 AC2 the template\'s Recommended cells are found in §3 and §3b', ['3', '3b'].every((s) => recs.filter((r) => r.section === s).length > 20), true);
  const entryOf = (r) => ROWS.find((e) => e.section === r.section && norm(e.label) === norm(r.label));
  t('DS-868 AC2 every row with a Recommended value has a schema entry', recs.filter((r) => !entryOf(r)).map((r) => r.label).join(' / '), '');
  t('DS-868 AC2 every Recommended value parses by its row\'s type', errs(recs.filter(entryOf).map((r) => [entryOf(r).id, parseRow(entryOf(r), cellItems(r.cell))])), '');

  // One good and one bad item per type: [type, good, bad or null where nothing is refused, fatal].
  const CASES = [
    ['text', 'anything at all', null], ['perm', 'ask', 'maybe', false], ['perm-merged', 'merged', 'gone', false],
    ['perm-tap', 'tap', 'tapped', false], ['perm-prod', 'ask', 'yes', false], // DS-1158
    ['whole', '4', 'four', false], ['whole-or-none', 'none', '-1', false], ['sentry-rule', 'is:unresolved; events >= 1; users >= 1', 'is:unresolved', false], ['promotion-slice', '5', '11', false],
    ['number', '1.5', 'soon', false], ['number-or-off', 'off', 'on', false], ['gb', '16', '0', false], ['port', '3228', '70000', false],
    ['subagent-cap', 'no cap', 'lots', false], ['concurrency', '2 / 3', 'two', false], ['times', '08:00, 17:00', 'morning', false],
    ['yes-no', 'no', 'maybe', false], ['yes-no-unknown', 'unknown', 'maybe', false],['on-off', 'on', 'yes', false], ['tracker', 'none', 'linear', false],
    ['merge-method', 'rebase', 'squash-merge', false], ['suite-weight', 'heavy', 'medium', false], ['related-large-runs', 'ci', 'remote', false], ['full-lint', 'ci', 'remote', false],['status-table', 'quiet', 'loud', false], ['queue-priority', 'strict', 'high', false],
    ['placed-order', 'move-and-say', 'move', false], ['overlap-holds', 'start', 'starts', false], ['lever-time-test', 'balanced', 'loose', false],['done-when', 'production', 'deploy', false], ['off-shadow-on', 'shadow', 'dry-run', false], ['off-dry-on', 'dry', 'shadow', false], // DS-1189
    ['off-report-on', 'report', 'shadow', false], // DS-1833
    ['environment', 'staging', 'preview', false], // DS-1861
    ['batches-run-by', 'session', 'cron', false], ['batch-priority', 'high', 'urgent', false], ['ai-attribution', 'allowed', 'sometimes', false], ['dependabot-merge', 'minor', 'major', false], ['regex', 'KAN-[0-9]+', 'KAN-[0-9', false],
    ['command', 'apps/api: uv run pytest', null], ['test-signin', 'apps/portal: dev@example.test', 'apps/portal: hunter2', false], ['signin-permissions', 'apps/portal: HELP_ARTICLES, ADMIN', 'apps/portal: help articles', false],['preview-db', 'delete: neonctl branches delete {db}', 'delete: x {name}', false], ['service-port', 'search: 8108', 'Typesense on port 8108', false],
    ['required-fields', 'Bug: customfield_1', 'customfield_1', false], ['field-defaults', 'customfield_1 = from parent', 'customfield_1', false], ['lever', 'codex, effort', 'turbo', false],
    ['budget', '25', '25 USD', true], ['worker-models', 'default', 'fast', true], ['worker-effort', 'task=low', '4b=extreme', true],
    ['worker-location', 'cloud', 'remote', true], ['cloud-env', 'widgets: db browser services:redis', 'widgets: gpu', true], ['codex-review', 'timeout=60', 'timeout=soon', true], ['codex-risky-paths', 'src/billing/**', '/etc/x', true],
    ['opencode-go', 'kimi-k3.1-pro us zero-retention', 'kimi-k3.1-pro us', true], // DS-1452
    ['vercel-token-pass', 'zai/glm-5.3 us zero-retention', 'zai/glm-5.3 us', true], // DS-1767
    ['spawn-gate', 'start work > 8 GiB', null], ['file-budget', '2', 'two', false],
    ['git-author', 'Pat <pat@example.com>', 'Pat', true], ['review-account', 'none', 'agent pullbot', true],
    ['gate-reviewers', 'agent-pullbot', 'agent pullbot', true],
    ['flaky-check', 'e2e: e2e/** playwright.config.ts', 'e2e:', false], ['state-check', 'Review gate: approval', 'Review gate: external', false],
    ['operator-check', 'Flows image: ./build.sh', 'Flows image', false], ['live-read', 'gateway-models: ./fetch.sh', 'gateway/models: ./fetch.sh', false],
    ['host-action', 'none', './fetch.sh staging', false],
    ['fix-check', 'Codegen drift: codegen', 'Format: lint', false], // DS-1117
    ['merge-hold', 'package.json#scripts: changes CI', 'package.json#scripts: changes CI; desk runs: ./ci.sh', false],
    ['gate-suite', 'python = apps/data: ./t.sh', 'pnpm test', false],
    ['tz-command', 'America/New_York: apps/web: pnpm jest', 'pnpm jest', false],
    ['health-fix', 'database: orb start', 'database: sudo orb start', false], // DS-1800
  ];
  t('DS-869 a merge-hold item parses to parseHolds\' hold', JSON.stringify(TYPES['merge-hold'].parse('package.json#scripts: changes CI').value),
    JSON.stringify({ glob: 'package.json#scripts', path: 'package.json', key: 'scripts', why: 'changes CI', handler: null, refused: null }));
  t('DS-1157 AC2 a merge-hold item carrying command text is refused when config is read, naming it and the handler-id form',
    /^`package\.json#scripts: changes CI; desk runs: \.\/ci\.sh` carries command text.*desk checks: <handler id>/.test(TYPES['merge-hold'].parse('package.json#scripts: changes CI; desk runs: ./ci.sh').error ?? ''), true);
  t('DS-869 the Merge holds row declares the merge-hold type', ROWS.find((e) => e.id === 'merge-holds').type, 'merge-hold');
  t('DS-868 every type has a parse case', Object.keys(TYPES).filter((n) => !CASES.some(([c]) => c === n)).join(' '), '');
  for (const [name, good, badItem, fatal] of CASES) {
    const type = TYPES[name];
    let r;
    try { r = type.parse(good); } catch (e) { r = { error: `threw ${e.message}` }; }
    t(`DS-868 ${name} parses "${good}"`, r.error ?? 'ok', 'ok');
    if (badItem == null) continue;
    try { r = type.parse(badItem); } catch (e) { r = { error: `threw ${e.message}`, threw: true }; }
    t(`DS-868 ${name} refuses "${badItem}" without throwing, ${fatal ? '' : 'not '}fatal`, `${!!r.error && !r.threw} ${r.fatal}`, `true ${fatal}`);
  }
  const paidRead = (item) => TYPES['live-read'].parse(item);
  t('DS-574 AC5 a paid Live reads entry with both caps is written', JSON.stringify(paidRead('gateway-chat [£0.10/call, £2/day]: ./chat.sh').value?.caps), '{"call":0.1,"day":2}');
  t('DS-574 AC5 one missing its daily cap is refused, saying both are needed', paidRead('gateway-chat [£0.10/call]: ./chat.sh').error?.includes('a paid call takes both caps'), true);
  t('DS-574 AC5 one missing its per-call cap is refused', !!paidRead('gateway-chat [£2/day]: ./chat.sh').error, true);
  t('DS-574 AC5 an empty bracket is refused', !!paidRead('gateway-chat []: ./chat.sh').error, true);
  const svc = TYPES['service-port'].parse('Typesense on port 8108');
  t('DS-868 AC3 the service-port error names the form <service> [:<port>]', svc.error?.includes('`<service> [:<port>]`'), true);
  t('DS-868 AC3 the decision: a service with no port parses', JSON.stringify(TYPES['service-port'].parse('mailpit').value), '{"service":"mailpit","port":null}');
  t('DS-868 AC4 Worker location "remote" is a fatal error, as its reader throws on it', TYPES['worker-location'].parse('remote').fatal, true);
  // DS-1456: `cloud local=<n>%` reads as cloud with a local share of n.
  const loc = (raw) => { try { return `${parseWorkerLocation(raw)} ${parseLocalShare(raw)}`; } catch (e) { return e.message; } };
  t('DS-1456 AC1 `cloud local=25%` reads as cloud with a local share of 25', loc('cloud local=25%'), 'cloud 25');
  t('DS-1456 AC1 the row type takes it', TYPES['worker-location'].parse('cloud local=25%').value, 'cloud');
  t('DS-1456 AC3 `cloud` and `local` carry no share', [loc('cloud'), loc('local')].join(), 'cloud 0,local 0');
  for (const bad of ['cloud local=0%', 'cloud local=100%', 'cloud local=x', 'local local=25%', 'cloud local=25']) {
    const m = loc(bad);
    t(`DS-1456 AC2 \`${bad}\` is refused, naming the row and the accepted forms`,
      m.includes('config §3b "Worker location"') && m.includes('`local`, `cloud`, or `cloud local=<1 to 99>%`'), true);
    t(`DS-1456 AC2 \`${bad}\` is a fatal row error`, TYPES['worker-location'].parse(bad).fatal, true);
  }
  t('DS-868 AC4 the service-port error is not fatal, as its reader warns', svc.fatal, false);
  const list = ROWS.find((e) => e.id === 'evidence-workflow');
  t('DS-868 none beside another item in a list row is fatal, as configValues refuses it', parseRow(list, ['none', 'pr-evidence.yml']).fatal, true);
  t('DS-868 a lone none is a list row\'s value', JSON.stringify(parseRow(list, ['none']).value), '["none"]');

  // A row whose reader reads every span is parsed whole, as the reader reads it.
  const row = (id) => ROWS.find((e) => e.id === id);
  t('DS-868 Worker effort named twice across spans is fatal, as its reader throws', parseRow(row('worker-effort'), ['0=low', '0=high']).fatal, true);
  t('DS-868 Codex review named twice across spans is fatal, as its reader throws', parseRow(row('codex-models'), ['timeout=60', 'timeout=90']).fatal, true);
  t('DS-868 a collision budget of two spans is refused, not fatal, as its reader reads it as 1', parseRow(row('file-budget'), ['2', 'serial: x']).fatal, false);
  t('DS-868 Git author as two spans parses', JSON.stringify(parseRow(row('git-author'), ['Pat', 'pat@example.com']).value), '{"name":"Pat","email":"pat@example.com"}');
  t('DS-868 Check-in times reads as the digest does', [parseRow(row('checkin-times'), ['08:00', '17:00']).error ?? 'ok', parseRow(row('checkin-times'), '08:00 17:00').error ?? 'ok', !!parseRow(row('checkin-times'), '25:00').error].join(' '), 'ok ok true');
  t('DS-871 Phase 0 levers is checked whole, its value still one entry per span', [JSON.stringify(parseRow(row('levers'), ['codex', 'effort']).value),
    JSON.stringify(parseRow(row('levers'), ['none']).value), !!parseRow(row('levers'), ['none,', 'effort']).error].join(' '), '[["codex"],["effort"]] ["none"] true');
  t('DS-868 a default is only where the reader has one fixed value', ['memory-ceiling', 'handoff-pct-1m'].filter((id) => 'default' in row(id)).join(' '), '');

  // The machine profile fallback desk-env reads.
  t('DS-868 MACHINE_FALLBACK is the four machine rows', JSON.stringify(MACHINE_FALLBACK), '{"concurrency":"autopilot-concurrency","memory-ceiling":"memory-ceiling-gb","test-cap":"test-cap","light-lock-slots":"light-lock-slots"}');
}

// `desk-env get --json`: typed rows with where each value came from, its default and its type errors.
{
  const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|GIT_)/.test(k)));
  const jenv = (cfg, extra = {}) => ({ ...bare, HOME: T, DESK_CONFIG_ROOT: join(T, 'cfg-870'), DESK_MACHINE: join(T, 'none.md'), DESK_CONFIG: cfg, ...extra });
  const node = (env, args, cwd = T) => spawnSync('node', [BIN, ...args], { encoding: 'utf8', env, cwd });
  const getJson = (env, ...a) => {
    const r = node(env, ['get', '--json', ...a]);
    let json = null; try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
    return { code: r.status, json, out: r.stdout, err: r.stderr.trim() };
  };
  const c = join(T, 'json.md');
  writeFileSync(c, `${P4}| Tracker | \`jira\` |\n| Required checks | \`Lint\` \`Unit tests\` |\n| Local services | \`Typesense on port 8108\` |\n`
    + `| Append-only paths | \`TODO\` |\n| Production | \`https://example.com\` |\n\n${B3}| Autopilot worker concurrency | \`2 / 3\` | \`TODO\` |\n`);
  let r = getJson(jenv(c), 'tracker', 'required-checks');
  const tr = r.json?.rows?.tracker, rc = r.json?.rows?.['required-checks'];
  t('DS-870 AC1 prints one JSON object and exits 0', `${r.code} ${!!r.json}`, '0 true');
  t('DS-870 AC1 Tracker reads jira, set, from the repo', JSON.stringify([tr?.value, tr?.set, tr?.source]), '["jira",true,"repo"]');
  t('DS-870 AC1 Required checks gives both checks as items, set, from the repo', JSON.stringify([rc?.items, rc?.set, rc?.source]), '[["Lint","Unit tests"],true,"repo"]');
  r = getJson(jenv(c), 'local-services');
  const ls = r.json?.rows?.['local-services'];
  t('DS-870 AC2 a row with a type error prints the JSON and exits 4', `${r.code} ${!!r.json}`, '4 true');
  t('DS-870 AC2 the error names the item and the form the type expects', ls?.errors?.length === 1 && ls.errors[0].item === 'Typesense on port 8108' && ls.errors[0].error.includes('`<service> [:<port>]`'), true);
  writeFileSync(join(T, 'machine-870.md'), '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
  const cc = getJson(jenv(c, { DESK_MACHINE: join(T, 'machine-870.md') }), 'concurrency').json?.rows?.concurrency;
  t('DS-870 AC3 a TODO row the machine profile sets reads the profile, source machine', JSON.stringify([cc?.value, cc?.set, cc?.source]), '["5 / 10",true,"machine"]');
  r = getJson(jenv(c), '--section', '4');
  const four = ROWS.filter((e) => e.section === '4').map((e) => e.id);
  t('DS-870 AC4 --section 4 gives every §4 row the schema declares, and only those', JSON.stringify(Object.keys(r.json?.rows ?? {})), JSON.stringify(four));
  t('DS-870 AC4 the §4 rows no script reads yet are among them', ROWS.some((e) => e.section === '4' && e.unread && !CONFIG_ROWS[e.id]) && four.every((id) => r.json?.rows?.[id]), true);
  t('DS-870 AC4 and every row it gives is a §4 row', Object.values(r.json?.rows ?? {}).every((x) => x.section === '4'), true);
  const prod = r.json?.rows?.production;
  t('DS-870 AC4 an unread row reads its repo value, set, from the repo', JSON.stringify([prod?.value, prod?.items, prod?.set, prod?.source]), '["https://example.com",["https://example.com"],true,"repo"]');
  r = getJson(jenv(c), '--section', '3c');
  t('DS-870 AC5 --section 3c exits 2 and prints no rows', `${r.code} ${r.out === ''}`, '2 true');
  t('DS-870 AC5 saying the ledger is read by desk-setup alone', /§3c.*\/desk-setup alone/.test(r.err), true);
  r = getJson(jenv(c), 'tracker', 'no-such-row');
  t('DS-870 AC6 an unknown id exits 2 naming it', `${r.code} ${r.out === ''} ${r.err.includes('"no-such-row"')}`, '2 true true');
  const nowhere = scratch('desk-norepo-870-');
  r = node({ ...bare, HOME: nowhere, DESK_CONFIG_ROOT: join(nowhere, 'cfg'), DESK_MACHINE: join(nowhere, 'none.md') }, ['get', '--json', 'tracker'], nowhere);
  t('DS-870 AC7 outside any configured repo it exits 3, printing nothing', `${r.status} ${r.stdout === ''}`, '3 true');
  r = node({ ...bare, HOME: nowhere, DESK_CONFIG_ROOT: join(nowhere, 'cfg'), DESK_MACHINE: join(nowhere, 'none.md') }, ['get', '--json', '--where', 'tracker'], nowhere);
  let wj = null; try { wj = JSON.parse(r.stdout); } catch { /* not JSON */ }
  t('DS-933 --where outside any repo still prints where, with no rows, and exits 3', JSON.stringify([r.status, wj?.where?.slug, wj?.where?.exists, wj?.rows]), '[3,"",false,{}]');
  rmSync(nowhere, { recursive: true, force: true });
  {
    const env = jenv(c);
    const w = Object.fromEntries(node(env, ['where']).stdout.trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^'|'$/g, '')]; }));
    const g = getJson(env, '--where', 'tracker');
    t('DS-933 --where gives what where prints, beside the rows', JSON.stringify([g.code, g.json?.where, g.json?.rows?.tracker?.value]),
      JSON.stringify([0, { slug: w.SLUG, gh_repo: w.GH_REPO, config: w.CONFIG, creds: w.CREDS, exists: w.EXISTS === 'yes' }, 'jira']));
    t('DS-933 without --where there is no where', 'where' in (getJson(env, 'tracker').json ?? { where: 1 }), false);
    const rules = ['Story, bug : customfield_1, customfield_2', 'task:customfield_3 customfield_1,customfield_3', 'Évolution: f4', 'BUG: customfield_5', 'no rule here'];
    const by = requiredFieldsByType(rules);
    t('DS-933 requiredFieldsByType gives one key per type case-blind, as first written', JSON.stringify(Object.keys(by.need)), '["Story","bug","task","Évolution"]');
    t('DS-933 and each key holds what requiredFieldsIn gives that type', Object.entries(by.need).every(([ty, need]) => JSON.stringify(need) === JSON.stringify(requiredFieldsIn(rules, ty).need)) && JSON.stringify(by.need.bug), '["customfield_1","customfield_2","customfield_5"]');
    t('DS-933 with the malformed items requiredFieldsIn names', JSON.stringify(by.malformed), JSON.stringify(requiredFieldsIn(rules, null).malformed));
    t('DS-933 --where without jira-required-fields gives no required_fields', 'required_fields' in (getJson(env, '--where', 'tracker').json ?? { required_fields: 1 }), false);
  }
  writeFileSync(c, `${P4}| Local services | \`TODO\` |\n| Append-only paths | \`TODO\` |\n`);
  r = getJson(jenv(c), 'local-services', 'append-only-paths');
  const fields = (x) => JSON.stringify([x?.set, x?.source, x?.value, x?.items, x?.default]);
  t('DS-870 AC11 an unset row is not set, source unset, with a null value', fields(r.json?.rows?.['local-services']), '[false,"unset",null,null,null]');
  t('DS-870 AC11 the schema default is reported in its own field, never as the value', fields(r.json?.rows?.['append-only-paths']), '[false,"unset",null,null,["none"]]');

  // `desk-env unset`: the rows that still need an answer, which install.sh counts.
  {
    const u = join(T, 'unset-874.md');
    writeFileSync(u, '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | `TODO` |\n| Name | `Pat` |\n| Pronouns (optional) | `TODO` (a note) |\n\n'
      + '## 2. Paths\n\n| Field | Value | Notes |\n|---|---|---|\n| Worktrees directory | `~/wt` | not `TODO` |\n| Primary repo root | `~/r` (not `TODO`) | x |\n| Handoff at context % | `TODO` | |\n\n'
      + `${B3}| Autopilot worker concurrency | \`2 / 3\` | \`TODO\` |\n| Memory ceiling for parallel work (GB) | \`16\` | \`TODO\` |\n`
      + '| Test worker cap under the test lock | `4` | `TODO` |\n| Triage concurrency | `1` | `3` (left `TODO` it is 1) |\n| Intake query | `none` | `TODO` |\n| Not a schema row | `x` | `TODO` |\n\n'
      + '## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `pr-open` | Open a PR | `yes` | `TODO` |\n| `git-push` | Push | `yes` | `yes` |\n');
    const unsetJson = (extra) => {
      const x = node(jenv(u, extra), ['unset', '--json']);
      let j = null; try { j = JSON.parse(x.stdout); } catch { /* not JSON */ }
      return { code: x.status, j };
    };
    const listed = (x) => (x.j?.rows ?? []).map((e) => `${e.section}|${e.label}`).join(' / ');
    let u1 = unsetJson();
    t('DS-874 AC4 unset --json lists the rows with no value of their own, none from the machine profile and no default, each with section and label',
      `${u1.code} ${listed(u1)}`, '0 1|GitHub handle / 1|Pronouns (optional) / 3|pr-open / 3b|Autopilot worker concurrency / 3b|Memory ceiling for parallel work (GB) / 3b|Test worker cap under the test lock');
    t('DS-874 AC4 it names the config it read', u1.j?.config, u);
    writeFileSync(join(T, 'machine-874.md'), '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `4 / 8` | x |\n| memory-ceiling-gb | `24` | x |\n| test-cap | `3` | x |\n');
    u1 = unsetJson({ DESK_MACHINE: join(T, 'machine-874.md') });
    t('DS-874 AC4 a machine profile that sets the three machine rows answers them', listed(u1), '1|GitHub handle / 1|Pronouns (optional) / 3|pr-open');
    t('DS-874 AC4 each row carries its id', (u1.j?.rows ?? []).map((e) => e.id).join(' '), 'github-handle pronouns pr-open');
    writeFileSync(join(T, 'machine-874b.md'), '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| test-cap | `3` | x |\n');
    u1 = unsetJson({ DESK_MACHINE: join(T, 'machine-874b.md') });
    t('DS-874 AC4 a machine row the profile does not set still counts, its schema default aside', listed(u1).includes('3b|Autopilot worker concurrency') && !listed(u1).includes('Test worker cap'), true);
    const plain = node(jenv(u), ['unset']);
    t('DS-874 plain unset prints one §<section> TAB <label> line per row', plain.stdout.split('\n')[0], '§1\tGitHub handle');
    const none = node(jenv(join(T, 'absent-874.md')), ['unset', '--json']);
    t('DS-874 with no config it exits 3, printing nothing', `${none.status} ${none.stdout === ''}`, '3 true');
  }

  // Where something other than the row gives the value, its type is checked on that value, not the row.
  const label = (id) => ROWS.find((e) => e.id === id).label;
  const root = join(T, 'root-870');
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({ env: { DESK_SUITE_WEIGHT: 'medium' } }));
  writeFileSync(c, `## 0. Rows\n\n| Field | Value |\n|---|---|\n| ${label('default-branch')} | \`main\` |\n\n## 2. Rows\n\n| Field | Value |\n|---|---|\n| ${label('repo-root')} | \`${root}\` |\n\n`
    + `${P4}| ${label('suite-weight')} | \`light\` |\n\n${B3}| ${label('memory-ceiling')} | \`16\` | \`32\` |\n`);
  writeFileSync(join(T, 'machine-870.md'), '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| memory-ceiling-gb | `16` | x |\n');
  r = getJson(jenv(c, { DESK_MACHINE: join(T, 'machine-870.md'), DESK_DEFAULT_BRANCH: 'release' }), 'default-branch', 'memory-ceiling', 'suite-weight');
  const read = (x) => JSON.stringify([x?.value, x?.source, x?.parsed, x?.errors?.map((e) => e.item)]);
  t('DS-870 a DESK_DEFAULT_BRANCH over the row is the value parsed, source environment', read(r.json?.rows?.['default-branch']), '["release","environment","release",[]]');
  t('DS-870 a memory ceiling the machine caps is the cap parsed, source machine', read(r.json?.rows?.['memory-ceiling']), '["16","machine",16,[]]');
  t('DS-870 a committed suite weight over the row is the value checked, so a bad one errors and exits 4', `${r.code} ${read(r.json?.rows?.['suite-weight'])}`, '4 ["medium","repo",null,["medium"]]');

  // The parity sweeps: a config holding every row desk-env reads, each set to TODO, its example or none,
  // read through `get --json` and through `desk-env config`, which snapshots every get, list and perm
  // read in one process. A snapshot value is `=` and what the read printed, `!` where it exits 3, and
  // empty where it threw.
  const snapshot = (env) => {
    const out = {};
    for (const m of node(env, ['config']).stdout.matchAll(/_DESK_([GLPU])_(\w+)='((?:[^']|'\\'')*)'/g)) out[`${m[1]} ${m[2].replaceAll('_', '-')}`] = m[3].replaceAll("'\\''", "'");
    return out;
  };
  const span = (v) => [].concat(v).map((x) => `\`${x}\``).join(' ');
  const valueRows = ROWS.filter((e) => CONFIG_ROWS[e.id]);
  // The rows the schema marks unread are template rows too, but plain get and list refuse them as unknown
  // (the schema keeps them out of CONFIG_ROWS, and this ticket leaves get and list as they are), so they
  // have no printed value to match. AC8 and AC9 cover them as that: get and list refuse each one, and
  // get --json reads each through the same configValueFrom and configValuesIn as the rows get serves.
  const unreadRows = ROWS.filter((e) => e.kind !== 'perm' && e.unread);
  t('DS-870 AC8/AC9 every template row but the permissions is swept, served or unread', valueRows.length + unreadRows.length, ROWS.filter((e) => e.kind !== 'perm').length);
  const sweptRows = [...valueRows, ...unreadRows];
  const configOf = (pick) => [...new Set(sweptRows.map((e) => e.section))].map((s) => {
    const es = sweptRows.filter((e) => e.section === s);
    const rows = es.filter((e) => e.kind !== 'table').map((e) => `| ${e.label} | ${span(pick(e))} |`);
    const tables = es.filter((e) => e.kind === 'table').map((e) => `\n### ${e.label}\n\n| Ask | Detail |\n|---|---|\n`
      + [].concat(pick(e)).map((x) => { const [a, ...d] = String(x).split(': '); return `| \`${a}\` | ${d.length ? `\`${d.join(': ')}\`` : ''} |`; }).join('\n'));
    return `## ${s}. Rows\n\n| Field | Value |\n|---|---|\n${rows.join('\n')}\n${tables.join('\n')}\n`;
  }).join('\n');
  for (const [name, pick] of [['TODO', () => 'TODO'], ['its example', (e) => e.example], ['none', () => 'none']]) {
    const f = join(T, `sweep-${name.replace(/\W/g, '')}.md`);
    writeFileSync(f, configOf(pick));
    const env = jenv(f);
    const json = getJson(env, ...valueRows.map((e) => e.id)).json?.rows ?? {};
    const snap = snapshot(env);
    const db = node(env, ['get', 'default-branch']);
    snap['G default-branch'] = db.status === 3 ? '!' : `=${db.stdout}`;
    const getBad = [], listBad = [];
    for (const e of valueRows) {
      const j = json[e.id], g = snap[`G ${e.id}`], l = snap[`L ${e.id}`];
      if (!j || (g === '!' ? j.value !== null || j.set : g !== `=${j.value}\n`)) getBad.push(`${e.id}: get ${JSON.stringify(g)}, json ${JSON.stringify(j && [j.value, j.set])}`);
      const listed = l === '!' ? j?.items === null : l === '' ? j?.items === null && j.errors.some((x) => x.fatal) : l === `=${(j?.items ?? []).map((x) => `${x}\n`).join('')}` && j?.items !== null;
      if (!listed) listBad.push(`${e.id}: list ${JSON.stringify(l)}, json ${JSON.stringify(j && [j.items, j.errors])}`);
    }
    t(`DS-870 AC8 every row set to ${name} reads through get --json as through get (${valueRows.length} rows)`, getBad.join(' / '), '');
    t(`DS-870 AC9 every row set to ${name} reads through get --json as through list`, listBad.join(' / '), '');
    // An unread row: get and list refuse it, and get --json reads the cell as a served row's would read.
    const uj = getJson(env, ...unreadRows.map((e) => e.id)).json?.rows ?? {};
    const unreadBad = [];
    for (const e of unreadRows) {
      // As get and list print a path, `~` is the sweep's HOME (T).
      const cell = name === 'TODO' ? null : [].concat(pick(e)).map((x) => String(x).replace(/^~(?=\/|$)/, T));
      const want = JSON.stringify([cell?.[0] ?? null, cell, cell !== null]);
      const j = uj[e.id], got = JSON.stringify(j && [j.value, j.items, j.set]);
      const refused = ['get', 'list'].every((cmd) => { const x = node(env, [cmd, e.id]); return x.status !== 0 && x.stdout === '' && x.stderr.includes(`unknown config id "${e.id}"`); });
      if (got !== want || !refused) unreadBad.push(`${e.id}: json ${got}, want ${want}, get and list refuse it ${refused}`);
    }
    t(`DS-870 AC8/AC9 every unread row set to ${name} is refused by get and list, and read by get --json (${unreadRows.length} rows)`, unreadBad.join(' / '), '');
  }
  const permRows = ROWS.filter((e) => e.kind === 'perm');
  for (const v of ['yes', 'no', 'TODO']) {
    const f = join(T, `perms-${v}.md`);
    writeFileSync(f, `## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n${permRows.map((e) => `| \`${e.id}\` | c | \`yes\` | \`${v}\` |`).join('\n')}\n`);
    const env = jenv(f);
    const json = getJson(env, '--section', '3').json?.rows ?? {};
    const snap = snapshot(env);
    const bad = permRows.filter((e) => {
      const j = json[e.id];
      return !j || snap[`P ${e.id}`] !== `=${j.value}\n` || (snap[`U ${e.id}`] === '!') === j.set;
    }).map((e) => `${e.id}: perm ${JSON.stringify(snap[`P ${e.id}`])} unset ${snap[`U ${e.id}`] === '!'}, json ${JSON.stringify(json[e.id] && [json[e.id].value, json[e.id].set])}`);
    t(`DS-870 AC10 every permission set to ${v} reads through get --json as through perm (${permRows.length} keys)`, bad.join(' / '), '');
  }
}

rmSync(T, { recursive: true, force: true });

console.log(fails ? `${fails} FAILED` : 'config: all checks passed');
process.exit(fails ? 1 : 0);
