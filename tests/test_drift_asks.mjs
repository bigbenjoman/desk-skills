// suite: drift asks (the config rows a release added that a repo's config lacks: desk sets those it can, and asks the rest)
// layer: L1
// covers: desk/bin/drift-asks.mjs desk/bin/narrowed-rows.mjs
import { scratch } from './scratch.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('drift-asks-');
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_AUTOPILOT_STATE', 'DESK_QUEUE', 'DESK_CONFIG', 'DESK_BATCH']) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_CONFIG_TEMPLATE: join(T, 'template.md') });
const perms = (rows) => `## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n${rows.map(([k, v]) => `| \`${k}\` | x | \`ask\` | ${v} |`).join('\n')}\n`;
const table = (rows) => `## 4. Checks\n| Field | Value |\n|---|---|\n${rows.map(([k, v]) => `| ${k} | ${v} |`).join('\n')}\n`;
const repo = join(T, 'repo');
const cfgPath = (slug) => join(T, 'cfg', 'repos', slug, 'config.md');
const config = (slug, { perm = [['autopilot-workers', '`yes`']], rows }) => {
  mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true });
  writeFileSync(cfgPath(slug), `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n${perms(perm)}\n${table(rows)}`);
};
writeFileSync(join(T, 'template.md'), `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | TODO |\n\n${perms([['autopilot-workers', 'TODO'], ['worker-preview-db', 'TODO']])}\n${table([['Dev server', 'TODO'], ['Test sign-in', 'TODO'], ['Preview database', 'TODO'], ['Staging', 'TODO']])}`);
mkdirSync(join(repo, 'prisma'), { recursive: true });
writeFileSync(join(repo, 'prisma', 'seed.ts'), "await db.user.create({ data: { email: 'maya.dev@acme.test', role: 'admin' } });\n");
mkdirSync(join(repo, 'node_modules', 'x'), { recursive: true });
writeFileSync(join(repo, 'node_modules', 'x', 'seed.js'), "'skip@nowhere.test'\n");

const D = await import('../desk/bin/drift-asks.mjs');
const { readAsks } = await import('../desk/bin/asks.mjs');
const E = await import('../desk/bin/desk-env.mjs');
const decisions = (slug) => { const p = join(E.batchPaths(slug).state, 'decisions.jsonl'); return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };

t('#1361 a seed file names the user it creates', JSON.stringify(D.seededUser(repo)), JSON.stringify({ email: 'maya.dev@acme.test', file: 'prisma/seed.ts' }));
t('#1361 a repo with no seed file names none', D.seededUser(join(T, 'cfg')), null);

// What desk takes itself, and what it leaves to the person.
const m = (section, label) => ({ section, label });
t('#1363 a §3 permission the config lacks is taken as no, which it already reads as', D.considered(m('3', 'worker-preview-db'))?.value, 'no');
t('#1363 a row whose template default already applies is taken as that default', D.considered(m('4', '"Preview database"'))?.value, 'none');
t('#1363 Test sign-in is taken as the seeded user, for the one app', D.considered(m('4', '"Test sign-in"'), { root: repo, devDirs: ['apps/web'] })?.value, 'apps/web: maya.dev@acme.test');
t('#1363 with two apps, which user for which is the person\'s', D.considered(m('4', '"Test sign-in"'), { root: repo, devDirs: ['apps/web', 'apps/admin'] }), null);
t('#1363 a row with no default and nothing to read is the person\'s', D.considered(m('4', '"Staging"'), { root: repo }), null);
t('#1363 a §3 row never or stop is not taken', D.considered(m('3', 'legal-content')), null);
t('#1363 a row the machine profile fills while it is absent is left absent, neither set nor asked', JSON.stringify(D.considered(m('3b', '"Autopilot worker concurrency"'))), JSON.stringify({ leave: true }));

config('acme__lacks', { rows: [['Dev server', '`npm run dev`']] });
config('acme__full', { perm: [['autopilot-workers', '`yes`'], ['worker-preview-db', '`no`']], rows: [['Dev server', '`npm run dev`'], ['Test sign-in', '`dev@acme.test`'], ['Preview database', '`none`'], ['Staging', '`none`']] });
const lines = D.recordDriftAsks({ short: 'abc12345' });
t('#1363 desk sets the rows it can, and puts only the rest to the person, one line each',
  lines.join('\n'), 'acme__lacks had 3 config row(s) desk set itself, each noted as desk\'s and in the check-in digest (§3 worker-preview-db = no; §4 "Test sign-in" = maya.dev@acme.test; §4 "Preview database" = none)\n'
  + 'acme__lacks lacks 1 config row(s) this release has that need the person (§4 "Staging"), now on its needs-you list as ask:1');
const text = readFileSync(cfgPath('acme__lacks'), 'utf8');
t('#1363 each row desk set is noted as desk\'s, with why', /\| Test sign-in \| `maya\.dev@acme\.test` \(set by desk: a development user prisma\/seed\.ts creates; /.test(text) && /\| `worker-preview-db` \| x \| `ask` \| `no` \(set by desk: a §3 row the config lacks already reads as no/.test(text), true);
const ds = decisions('acme__lacks');
t('#1363 each is a taken decision the check-in digest lists, saying how to change it', `${ds.length} ${ds.every((d) => d.ticket === 'config' && d.category === 'engineering' && d.options.at(-1) === 'ask the person' && d.question.includes('To change it, edit the row in'))} ${ds.map((d) => d.chose).join(',')}`, '3 true no,maya.dev@acme.test,none');
const asks = readAsks(E.batchPaths('acme__lacks').state);
t('#1363 the ask names only the row that needs the person, and points at /desk-setup\'s choices, not a typed value',
  asks.length === 1 && asks[0].text === 'config drift: desk abc12345 added a config row this repo\'s config lacks that need you: §4 "Staging". Run /desk-setup in the repo: it puts each to you as a choice, its recommendation first', true);
t('DS-1389 AC2 a row that is not a standing row names its options too, and what desk does while unanswered',
  `${asks[0].recommendation} | ${asks[0].if_silent}`, '§4 "Staging": set it to /desk-setup\'s recommendation (recommended): desk reads that value for the row from then on; or leave it: desk keeps reading it as unset, as it did before this release | nothing changes: an unset row reads as it did before this release');
t('#1361 it records the rows it waits on', JSON.stringify([asks[0]?.settles, asks[0]?.rows]), JSON.stringify(['drift', ['§4 "Staging"']]));
t('#1361 a repo with nothing missing gets no ask and no decision', `${readAsks(E.batchPaths('acme__full').state).length} ${decisions('acme__full').length}`, '0 0');

D.recordDriftAsks({ short: 'def67890' });
t('#1361 a later install with the same rows missing keeps the ask as it was, and sets nothing again', `${JSON.stringify(readAsks(E.batchPaths('acme__lacks').state).map((a) => a.id))} ${decisions('acme__lacks').length}`, '[1] 3');
config('acme__lacks', { rows: [['Dev server', '`npm run dev`'], ['Test sign-in', '`dev@acme.test`'], ['Preview database', '`none`'], ['Staging', '`none`']], perm: [['autopilot-workers', '`yes`'], ['worker-preview-db', '`no`']] });
t('#1361 once the config has the rows, the next install drops the ask', `${D.recordDriftAsks({}).filter((l) => l.startsWith('acme__lacks')).length} ${readAsks(E.batchPaths('acme__lacks').state).length}`, '0 0');

// DS-1135 AC2: an earlier release's drift ask that named a row whose value is now the current default
// is collected again without it: desk sets that row, and the ask names only the rows still the person's.
const { addAsk } = await import('../desk/bin/asks.mjs');
config('acme__older', { rows: [['Dev server', '`npm run dev`'], ['Test sign-in', '`dev@acme.test`']], perm: [['autopilot-workers', '`yes`'], ['worker-preview-db', '`no`']] });
addAsk(E.batchPaths('acme__older').state, 'config drift: desk 0ld added 2 config rows', Date.now(), { rows: ['§4 "Preview database"', '§4 "Staging"'], settles: 'drift' });
const older = D.recordDriftAsks({ short: 'abc12345' }).filter((l) => l.startsWith('acme__older'));
const olderAsks = readAsks(E.batchPaths('acme__older').state);
t('DS-1135 AC2 the row at its current default is set by desk, not asked', older[0], 'acme__older had 1 config row(s) desk set itself, each noted as desk\'s and in the check-in digest (§4 "Preview database" = none)');
t('DS-1135 AC2 and the ask that named it is replaced by one naming only the rest', JSON.stringify(olderAsks.map((a) => a.rows)), JSON.stringify([['§4 "Staging"']]));

// A row the config refuses (no table for it to sit in) goes to the person instead.
mkdirSync(join(T, 'cfg', 'repos', 'acme__notable'), { recursive: true });
writeFileSync(cfgPath('acme__notable'), `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n${table([['Dev server', '`npm run dev`'], ['Test sign-in', '`dev@acme.test`'], ['Preview database', '`none`'], ['Staging', '`none`']])}`);
const nt = D.recordDriftAsks({});
t('DS-1389 AC4 a row whose template section the config lacks is written, the section added before §4',
  `${nt.some((l) => l.startsWith('acme__notable had 2 config row(s) desk set itself') && l.includes('§3 worker-preview-db = no'))} ${/\| Primary repo root[^\n]*\n\n## 3\. Permissions\n\n\| Key \| Capability \| Recommended \| Your setting \|\n\|---\|---\|---\|---\|\n\| `autopilot-workers` [^\n]*\n\| `worker-preview-db` [^\n]*\n\n## 4\. Checks/.test(readFileSync(cfgPath('acme__notable'), 'utf8'))} ${readAsks(E.batchPaths('acme__notable').state).length}`, 'true true 0');
const refused = D.takeRows(join(T, 'no-such-config.md'), [{ m: m('3', 'worker-preview-db'), value: 'no', why: 'x' }], { slug: 'acme__none', state: join(T, 'none-state') });
t('#1363 a row desk could not write is put to the person with the rest', `${refused.done.length} ${refused.failed.map((f) => f.m.label).join()}`, '0 worker-preview-db');

// A decision log that cannot be written is named: the row stays set, but the digest cannot list it.
config('acme__nolog', { rows: [['Dev server', '`npm run dev`'], ['Test sign-in', '`dev@acme.test`'], ['Staging', '`none`']], perm: [['autopilot-workers', '`yes`'], ['worker-preview-db', '`no`']] });
mkdirSync(join(E.batchPaths('acme__nolog').state, 'decisions.jsonl'), { recursive: true });
const nl = D.recordDriftAsks({}).filter((l) => l.startsWith('acme__nolog'));
t('#1363 a row whose decision could not be logged is named, and not said to be in the digest',
  `${nl[0]} | ${nl[1]?.startsWith('acme__nolog\'s decision log could not be written for §4 "Preview database" (')}`, 'acme__nolog had 1 config row(s) desk set itself, each noted as desk\'s (§4 "Preview database" = none) | true');

// One repo's unreadable asks file leaves the next repo's ask recorded.
config('acme__a1', { rows: [['Dev server', '`npm run dev`']] });
config('acme__a2', { rows: [['Dev server', '`npm run dev`']] });
mkdirSync(E.batchPaths('acme__a1').state, { recursive: true });
writeFileSync(join(E.batchPaths('acme__a1').state, 'asks.json'), '{not json');
const broken = D.recordDriftAsks({});
t('#1361 a repo whose asks cannot be written is named, and the next repo still gets its ask',
  `${broken.some((l) => l.startsWith("acme__a1's drift could not be checked or recorded"))} ${readAsks(E.batchPaths('acme__a2').state).length}`, 'true 1');

// #1714 §4 Stale-check paths: `none` (what desk did before the row existed) in every case, set by desk
// and reported, never asked; where the branch need not be up to date, the note names the candidates.
const locked = join(T, 'locked'), bare = join(T, 'bare');
mkdirSync(join(locked, 'prisma'), { recursive: true });
writeFileSync(join(locked, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
writeFileSync(join(locked, 'prisma', 'schema.prisma'), 'model User { id Int @id }\n');
mkdirSync(bare, { recursive: true });
const stale = m('4', '"Stale-check paths"');
const upd = D.considered(stale, { root: locked, upToDate: () => true });
t('#1714 up to date required: none, candidates not named', `${upd?.value} ${/must be up to date/.test(upd?.why)} ${/pnpm-lock/.test(upd?.why)}`, 'none true false');
const nob = D.considered(stale, { root: bare, upToDate: () => false });
t('#1714 not up to date, no candidate files: none, saying none exist', `${nob?.value} ${/has none of the files step 1 would propose/.test(nob?.why)}`, 'none true');
const nol = D.considered(stale, { root: locked, upToDate: () => false });
t('#1714 not up to date, candidates exist: none, naming them', `${nol?.value} ${/this repo has pnpm-lock\.yaml, prisma\/schema\.prisma, which you can list/.test(nol?.why)}`, 'none true');
t('#1714 protection unreadable reads as not up to date: candidates named', /pnpm-lock\.yaml/.test(D.considered(stale, { root: locked })?.why), true);

// Where up to date is read: a ruleset's strict policy, classic protection's strict, else neither.
const fake = ({ rules = [], classic, branch }) => (path) => {
  if (path === 'repos/o/r') return { default_branch: 'main' };
  if (path.startsWith('repos/o/r/rules/branches/main')) return rules;
  if (path === 'repos/o/r/branches/main/protection/required_status_checks') { if (classic instanceof Error) throw classic; return classic; }
  if (path === 'repos/o/r/branches/main' && branch) return branch;
  throw new Error(`unexpected ${path}`);
};
const httpErr = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
const rsc = (strict) => ({ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: strict, required_status_checks: [] } });
t('#1714 a ruleset with strict_required_status_checks_policy true is up to date', D.liveUpToDate('o/r', fake({ rules: [rsc(true)], classic: httpErr(404) })), true);
const notFound = (message) => Object.assign(httpErr(404), { body: { message } });

t('#1714 classic protection strict is up to date', D.liveUpToDate('o/r', fake({ rules: [rsc(false)], classic: { strict: true } })), true);
t('#1714 classic protection not strict is not', D.liveUpToDate('o/r', fake({ classic: { strict: false } })), false);
t('#1714 classic protection unreadable (403) is unknown', D.liveUpToDate('o/r', fake({ rules: [rsc(false)], classic: httpErr(403) })), null);
t('#1714 a ruleset with it false and no classic protection ("Branch not protected") is not up to date', D.liveUpToDate('o/r', fake({ rules: [rsc(false)], classic: notFound('Branch not protected') })), false);
t('#1714 a 404 saying "Required status checks not enabled" is not up to date', D.liveUpToDate('o/r', fake({ classic: notFound('Required status checks not enabled') })), false);
t('#1714 a bare 404 (a token without admin rights on a protected branch) is unknown, not false', D.liveUpToDate('o/r', fake({ classic: notFound('Not Found') })), null);
const onBranch = (enabled, level) => ({ protected: true, protection: { enabled, required_status_checks: { enforcement_level: level, contexts: [], checks: [] } } });
t('DS-1790 a bare 404 on a branch a ruleset protects without strict, classic protection disabled, is not up to date',
  D.liveUpToDate('o/r', fake({ rules: [rsc(false)], classic: notFound('Not Found'), branch: onBranch(false, 'off') })), false);
t('DS-1790 a 403 where the branch shows classic required checks off is not up to date', D.liveUpToDate('o/r', fake({ classic: httpErr(403), branch: onBranch(true, 'off') })), false);
t('DS-1790 a bare 404 where the branch shows classic required checks enforced stays unknown', D.liveUpToDate('o/r', fake({ classic: notFound('Not Found'), branch: onBranch(true, 'everyone') })), null);
t('#1714 the config row, as /desk-setup writes it', ['1 approval; up to date required', 'none', '1 approval; need not be up to date', '1 approval', 'TODO'].map(D.rowUpToDate).join(','), 'true,false,false,,');
t('#1714 free-text rows: a negation after "up to date", and one about approvals only',
  ['1 approval; up to date: no', 'no approvals required and up to date required', 'up to date not required', 'must be up to date', 'up-to-date: off', 'CHANGES_REQUESTED does not block, up to date required'].map(D.rowUpToDate).join(','), 'false,true,false,true,false,true');

// End to end: each case writes the row and reports it, with no needs-you item.
const staleTpl = join(T, 'stale-template.md');
writeFileSync(staleTpl, `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | TODO |\n\n${table([['Dev server', 'TODO'], ['Stale-check paths', 'TODO']])}`);
const staleCase = (slug, root, up) => {
  mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true });
  writeFileSync(cfgPath(slug), `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n${table([['Dev server', '`npm run dev`']])}`);
  const out = D.recordDriftAsks({ short: 'a37a0c8c', template: staleTpl, repos: [{ slug, config: cfgPath(slug), ghRepo: 'o/r' }], upToDate: () => up });
  return { out, row: /\| Stale-check paths \| `none` \(set by desk: ([^\n]*)\) \|/.exec(readFileSync(cfgPath(slug), 'utf8'))?.[1] ?? '', asks: readAsks(E.batchPaths(slug).state).length };
};
for (const [slug, root, up, named] of [['acme__strict', locked, true, false], ['acme__bare', bare, false, false], ['acme__locked', locked, false, true]]) {
  const r = staleCase(slug, root, up);
  t(`#1714 ${slug}: Stale-check paths written as none, one FYI line, no ask${named ? ', candidates named in the FYI line and the note' : ', no candidates in the FYI line'}`,
    `${r.out.length} ${r.out[0]?.startsWith(`${slug} had 1 config row(s) desk set itself`) && r.out[0].includes('§4 "Stale-check paths" = none')} ${r.row !== ''} ${/pnpm-lock\.yaml, prisma\/schema\.prisma/.test(r.row)} ${/§4 "Stale-check paths" = none \(candidates pnpm-lock\.yaml, prisma\/schema\.prisma: list them with \/desk-setup/.test(r.out[0])} ${/candidates/.test(r.out[0])} ${r.asks}`,
    `1 true true ${named} ${named} ${named} 0`);
}
t('#1714 the FYI line with candidates, as install.sh prints it', staleCase('acme__locked2', locked, false).out[0],
  'acme__locked2 had 1 config row(s) desk set itself, each noted as desk\'s and in the check-in digest (§4 "Stale-check paths" = none (candidates pnpm-lock.yaml, prisma/schema.prisma: list them with /desk-setup to update a PR when the base changes them))');

// DS-1389 §3 standing rows: the value that keeps what desk does now, from the rows each reads while unset.
const realTpl = readFileSync(new URL('../desk-config.md', import.meta.url), 'utf8');
const tplRow = (k) => realTpl.split('\n').find((l) => l.startsWith(`| \`${k}\` |`));
const LEGACY = ['autopilot-merge', 'pr-merge-green', 'pr-ready', 'batch-base-push', 'ci-rerun', 'pr-images'];
const STANDING = ['standing-merge', 'standing-undraft', 'standing-base-push', 'standing-ci-rerun', 'standing-upload', 'standing-prod-deploy', 'standing-prod-migration'];
const standTpl = join(T, 'standing-template.md');
const head3 = '## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n';
writeFileSync(standTpl, `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | TODO |\n\n${head3}${LEGACY.map(tplRow).join('\n')}\n\n`
  + `### Standing answers\n\nOne row per routine action class desk takes.\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n${STANDING.map(tplRow).join('\n')}\n\nUnset, a class reads the rows it read before.\n\n${table([['Dev server', 'TODO']])}`);
const standCfg = (slug, legacy) => {
  mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true });
  writeFileSync(cfgPath(slug), `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n${head3}${LEGACY.map((k) => tplRow(k).replace(/\| `TODO` \|$/, `| \`${legacy[k] ?? 'yes'}\` |`)).join('\n')}\n\n${table([['Dev server', '`npm run dev`']])}`);
  return D.recordDriftAsks({ short: 'ab67995d', template: standTpl, repos: [{ slug, config: cfgPath(slug), ghRepo: 'o/r' }], upToDate: () => null });
};
const setting = (slug, k) => new RegExp(`\\| \`${k}\` \\|[^\\n]*\\| \`(\\w+)\` \\(set by desk: what desk does now`).exec(readFileSync(cfgPath(slug), 'utf8'))?.[1] ?? null;

const allYes = standCfg('acme__yes', {});
t('DS-1389 AC3 legacy rows all yes: desk writes each standing row to what it does now, and asks nothing',
  `${STANDING.map((k) => setting('acme__yes', k)).join(',')} ${readAsks(E.batchPaths('acme__yes').state).length} ${allYes.length}`, 'yes,yes,yes,yes,yes,ask,ask 0 1');
const sa = (slug, cls) => E.repoStandingAnswer(slug, cls, join(T, 'cfg'));
t('DS-1389 AC3 and every class answers as it did, now from its row', ['merge', 'undraft', 'base-push', 'ci-rerun', 'upload', 'prod-deploy'].map((c) => `${sa('acme__yes', c).answer}/${sa('acme__yes', c).by}`).join(','),
  'yes/row,yes/row,yes/row,yes/row,yes/row,ask/row');
t('DS-1389 AC4 the Standing answers table is added after the §3 table above it, its heading and prose with it',
  /`pr-images` [^\n]*\n\n### Standing answers\n\nOne row per routine action class desk takes\.\n\n\| Key \| Capability \| Recommended \| Your setting \|\n\|---\|---\|---\|---\|\n\| `standing-merge` /.test(readFileSync(cfgPath('acme__yes'), 'utf8')), true);
t('DS-1389 AC4 and drift then finds nothing missing', E.configDrift({ config: cfgPath('acme__yes'), template: standTpl }).missing.length, 0);

standCfg('acme__mixed', { 'pr-merge-green': 'ask', 'ci-rerun': 'no', 'batch-base-push': 'ask' });
t('DS-1389 AC3 an ask or no that restates what desk does is written too', ['standing-undraft', 'standing-base-push', 'standing-ci-rerun', 'standing-upload'].map((k) => setting('acme__mixed', k)).join(','), 'yes,ask,no,yes');
const mixed = readAsks(E.batchPaths('acme__mixed').state);
t('DS-1389 AC1 merge at ask is not written: at the row, ask would stop desk merging a batch approved at Stage 3', `${setting('acme__mixed', 'standing-merge')} ${JSON.stringify(mixed.map((a) => a.rows))}`, 'null [["§3 standing-merge"]]');
const line = E.driftLines({ missing: E.configDrift({ config: cfgPath('acme__mixed'), template: standTpl }).missing, stalls: [] })[0];
t('DS-1389 AC1 drift recommends the value that keeps what desk does, the template\'s as the alternative', line,
  'MISSING  §3 standing-merge: the template has this row, the config does not; recommended tap, which keeps what desk does now (config §3 pr-merge-green is "ask", so desk merges a batch\'s green PRs only once you approve the batch at Stage 3; tap keeps that as one item per batch, pinned to the heads it shows); the template\'s ask is the alternative');
const c = mixed[0] ?? {};
t('DS-1389 AC2 the item says what each option changes, recommended first', c.recommendation,
  '§3 standing-merge: tap (recommended, keeps what desk does now: config §3 pr-merge-green is "ask", so desk merges a batch\'s green PRs only once you approve the batch at Stage 3; tap keeps that as one item per batch, pinned to the heads it shows): desk will raise one item when it is due and merge a batch\'s green PRs only as far as you approve there; ask (the template\'s): each time desk would merge a batch\'s green PRs, it waits for you');
t('DS-1389 AC2 and what desk does while it is unanswered', `${c.if_silent} | ${c.blocked} | ${!!c.why_you}`,
  'nothing changes: an unset standing row reads the rows it replaces (or ask, for a production class) | nothing desk does today: the row stays unset | true');
const { checkItem } = await import('../desk/bin/needs-you-contract.mjs');
t('DS-1389 AC2 its contract is whole, so the list notes nothing it leaves out', checkItem(c).ok, true);
t('DS-1389 a standing row is never taken as no by the least-privilege rule', D.considered(m('3', 'standing-undraft')), null);

// An ask an earlier release raised for the same rows is kept, and takes the contract.
const st = E.batchPaths('acme__mixed').state;
writeFileSync(join(st, 'asks.json'), JSON.stringify({ next: 32, asks: [{ id: 31, text: 'config drift: desk ab67995d added 1 config row', at: new Date().toISOString(), settles: 'drift', rows: ['§3 standing-merge'] }] }));
D.recordDriftAsks({ short: 'b0b0b0b0', template: standTpl, repos: [{ slug: 'acme__mixed', config: cfgPath('acme__mixed'), ghRepo: 'o/r' }], upToDate: () => null });
const k31 = readAsks(st);
t('DS-1389 AC2 an earlier ask for the same rows keeps its id and now says it', `${k31.map((a) => a.id).join()} ${checkItem(k31[0]).ok}`, '31 true');

// DS-1962: an answered drift ask settles its rows until the template's text for one changes.
{
  const { answerAsk, answeredAsks } = await import('../desk/bin/asks.mjs');
  const tpl = join(T, 'answered-template.md');
  const template = (rows) => writeFileSync(tpl, `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | TODO |\n\n${table([['Dev server', 'TODO'], ...rows])}`);
  const slug = 'acme__answered', S = E.batchPaths(slug).state;
  const cfg = (rows = []) => config(slug, { rows: [['Dev server', '`npm run dev`'], ...rows] });
  const install = (short) => D.recordDriftAsks({ short, template: tpl, repos: [{ slug, config: cfgPath(slug), ghRepo: 'o/r' }], upToDate: () => null });
  const total = () => JSON.stringify([readAsks(S).length, answeredAsks(S).length]);
  const leave = (id) => answerAsk(S, id, { chose: 'leave it unset' });
  const PREFIXES = 'what a made-up value starts with';

  template([['Labels', `\`dummy\` (${PREFIXES})`]]);
  cfg();
  install('rel00001');
  leave(1);
  const later = [install('rel00002'), install('rel00003')].map((l) => l.join());
  t('DS-1962 AC1 AC3 answered, then two later releases with the row still missing: one ask in total', `${total()} ${later[0] === later[1] && later[0]}`, '[0,1] no configured repo lacks a config row this release has that you have not answered');

  for (let i = 0; i < 60; i++) leave(addAsk(S, `another ask ${i}`).id);
  install('rel00004');
  t('DS-1962 AC1 the answer outlasts the limit on the answers kept', `${answeredAsks(S).some((a) => a.settles === 'drift')} ${readAsks(S).length}`, 'false 0');

  template([['Labels', `\`changeme\` (${PREFIXES})`]]);
  install('rel00005');
  const again = readAsks(S);
  t('DS-1962 AC2 the row\'s recommended value changed: one new ask, naming what changed', `${again.length} ${again[0]?.text}`,
    '1 config drift: desk rel00005 changed a config row you answered before, which this repo\'s config still lacks: §4 "Labels" said "`dummy`", now says "`changeme`". Run /desk-setup in the repo: it puts each to you as a choice, its recommendation first');
  install('rel00006');
  t('DS-1962 AC2 a later release with no further change keeps that ask', readAsks(S).map((a) => a.id).join(), String(again[0]?.id));
  template([['Labels', `\`changeme\` (${PREFIXES}, in any case)`]]);
  install('rel00007');
  t('DS-1962 AC2 changed again while that ask is open: still one ask, naming the whole change since the answer', `${readAsks(S).length} ${/said "`dummy` .* starts with\)", now says "`changeme` .* in any case\)"\. Run/.test(readAsks(S)[0]?.text)}`, '1 true');
  leave(readAsks(S)[0].id);
  install('rel00008');
  t('DS-1962 AC2 answered again, it is settled as it now reads', readAsks(S).length, 0);

  template([['Labels', `\`changeme\` (${PREFIXES}, in any case)`], ['Staging', 'TODO']]);
  install('rel00009');
  t('DS-1962 a new row beside a settled one is asked alone', JSON.stringify(readAsks(S).map((a) => a.rows)), JSON.stringify([['§4 "Staging"']]));
  cfg([['Labels', '`none`'], ['Staging', '`none`']]);
  install('rel00010');
  cfg([['Staging', '`none`']]);
  install('rel00011');
  t('DS-1962 a settled row that was set and then removed is asked again', JSON.stringify(readAsks(S).map((a) => a.rows)), JSON.stringify([['§4 "Labels"']]));

  // An ask answered before desk kept row texts, with one for the same row raised since.
  const row = '§4 "Labels"';
  writeFileSync(join(S, 'asks.json'), JSON.stringify({ next: 3, asks: [{ id: 2, text: 'config drift: b', at: new Date().toISOString(), settles: 'drift', rows: [row] }],
    answered: [{ id: 1, text: 'config drift: a', settles: 'drift', rows: [row], chose: 'Leave it unset', by: 'person', answered_at: new Date().toISOString() }] }));
  install('rel00012');
  t('DS-1962 AC1 an answer from before row texts were kept settles its row too', total(), '[0,1]');
  template([['Labels', `\`changeme\` (${PREFIXES})`]]);
  install('rel00013');
  t('DS-1962 AC2 and a change after that is asked, naming what the row no longer says', `${readAsks(S).length} ${readAsks(S)[0]?.text.includes(`${row} said "with, in any case)", now says "with)"`)}`, '1 true');
  t('DS-1962 words only added or only taken out are said as that', [D.changeOf('| a | b |', '| a | x b |'), D.changeOf('| a | x b |', '| a | b |')].join(' / '), 'now also says "x" / no longer says "x"');
}

// DS-2013: the standing rows an earlier release filled in at `no` over older rows at yes, asked once for the repo.
{
  const NR = await import('../desk/bin/narrowed-rows.mjs');
  const slug = 'acme__narrowed', S = E.batchPaths(slug).state, path = cfgPath(slug);
  const OLD = `set by desk: ${NR.READS_AS_NO}, so this widens nothing workers may do; set it to yes to grant it`;
  t('DS-2013 the note read is the one desk writes on a §3 row it fills in at no', `set by desk: ${D.considered(m('3', 'worker-preview-db')).why}`, OLD);
  // `standing`: { <row>: [value, note] }.
  const write = (standing, legacy = {}) => {
    mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true });
    const row = (k, v, note) => tplRow(k).replace(/\| `TODO` \|$/, `| \`${v}\`${note ? ` (${note})` : ''} |`);
    writeFileSync(path, `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n${head3}${LEGACY.map((k) => row(k, legacy[k] ?? 'yes')).join('\n')}\n${Object.entries(standing).map(([k, [v, note]]) => row(k, v, note)).join('\n')}\n`);
  };
  const cell = (k) => E.rowCell(path, k);
  const pass = () => NR.askNarrowed({ slug, config: path, state: S });
  const open = () => readAsks(S).filter((a) => a.settles === 'standing');
  const three = { 'standing-undraft': ['no', OLD], 'standing-ci-rerun': ['no', OLD], 'standing-upload': ['no', OLD] };
  const NOW = Date.parse('2026-12-20T10:00:00Z');

  write({ ...three, 'standing-base-push': ['no', 'set 2026-12-05 by you in /desk-setup'], 'standing-merge': ['no'], 'standing-prod-deploy': ['no', OLD] });
  const HEAD = 'a'.repeat(40);
  mkdirSync(S, { recursive: true });
  writeFileSync(join(S, 'outage-hold.json'), JSON.stringify({ 'Deploy preview': { prs: [277, 279], since: '2026-12-15T09:00:00.000Z', seen: [277, 279].map((pr) => ({ pr, head: HEAD, run: '1' })) } }));
  mkdirSync(join(E.batchPaths(slug).queue, '..'), { recursive: true });
  // The drafts the pass leaves to the person under each row, each record's call as undraft.mjs makes it with
  // all three rows at no.
  const { undraftCall } = await import('../desk/bin/undraft.mjs');
  const check = (name, conclusion, runId) => ({ name, status: 'completed', conclusion, ...(runId ? { runId } : {}) });
  const clean = { author: { login: 'ben' }, commit: { oid: HEAD }, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${HEAD} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->\nclean` };
  const draft = (pr, { checks = [check('tests', 'success', '1')], body = '', more = {}, cfg = {}, ps = {} } = {}) => {
    const u = undraftCall({ key: `N-${pr}`, ...more }, { number: pr, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body, reviews: [clean], checks },
      { perm: 'no', permKey: 'standing-undraft', rerun: 'no', upload: 'no', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], missingShots: () => [], shotDir: '/shots', ...cfg });
    return [`N-${pr}`, { key: `N-${pr}`, state: 'done', result: { pr }, pr_status: { pr, state: 'OPEN', isDraft: true, checks, ...ps }, undraft: u, ...more }];
  };
  const shot = '_drag a.png_';
  const drafts = [
    draft(281),
    draft(282, { body: shot, more: { images_reported: true } }),
    draft(283, { checks: [check('tests', 'success', '1'), check('Image', 'failure', '2')], cfg: { builds: [{ name: 'Image', command: 'make it' }] } }),
    draft(284, { checks: [check('tests', 'skipped')] }),
    draft(285, { body: shot, more: { images_uploaded: true } }),
    draft(286, { body: shot, ps: { state: 'MERGED' } }),
    draft(287, { body: shot }),
    draft(288, { checks: [check('tests', 'cancelled', '11')] }),
    draft(289, { checks: [check('tests', 'cancelled')] }),
    // A cancelled check beside a red §4 State check: that one reads the review, so desk re-runs the other (DS-2012).
    draft(290, { checks: [check('tests', 'cancelled', '12'), check('approvals', 'failure', '13')], cfg: { stateChecks: [{ name: 'approvals' }] } }),
    // Two cancelled checks, one with no run: desk re-runs the one that has it.
    draft(291, { checks: [check('tests', 'cancelled', '14'), check('lint', 'cancelled')] }),
    // Cells an evidence run left, whose files desk holds.
    draft(292, { body: `${shot}\n\n\`\`\`evidence\n{}\n\`\`\``, cfg: { evidence: { workflow: 'pr-evidence.yml' }, evidenceRun: () => ({ state: 'done', conclusion: 'success', runId: '7', url: null, cells: 2 }) } }),
  ];
  t('DS-2013 every one of those drafts is left to the person', drafts.map(([, x]) => x.undraft.call).join(), drafts.map(() => 'person').join());
  t('DS-2013 each record names the class whose row alone holds it, or none', drafts.map(([, x]) => `${x.result.pr}:${x.undraft.held_by ?? '-'}`).join(' '),
    '281:undraft 282:upload 283:ci-rerun 284:undraft 285:- 286:upload 287:upload 288:ci-rerun 289:- 290:ci-rerun 291:ci-rerun 292:upload');
  t('DS-2013 a cancelled check whose reruns are spent waits on no row', draft(293, { checks: [check('tests', 'cancelled', '15')], cfg: { reruns: () => 2 } })[1].undraft.held_by, undefined);
  const queued = (list) => writeFileSync(E.batchPaths(slug).queue, JSON.stringify({ version: 1, batch: 'b', tickets: Object.fromEntries(list) }));
  // Drafts the person held (DS-2019): one until a PR that has merged, which only the row keeps, and one still theirs.
  const heldDraft = (pr, more) => { const [key, x] = draft(pr); return [key, { ...x, undraft: { call: 'held', why: 'put back to draft', pr, ...more } }]; };
  queued([...drafts, heldDraft(294, { held_by: 'undraft' }), heldDraft(295, {})]);
  const before = readFileSync(path, 'utf8');
  const said = pass();
  const ask = open()[0] ?? {};
  t('DS-2013 AC1 one item for the repo lists every such row', `${open().length} ${JSON.stringify(ask.rows)} ${said.length}`, `1 ${JSON.stringify(['standing-undraft', 'standing-ci-rerun', 'standing-upload'])} 1`);
  t('DS-2013 AC1 saying what each has stopped', [/standing-undraft at no, though your pr-ready is yes: it stopped desk taking reviewed PRs out of draft, which #281, #284 and #294 wait on now;/, /standing-ci-rerun at no, though your ci-rerun is yes: it stopped desk re-running cancelled or flaky checks, which #277, #279, #283, #288, #290 and #291 wait on now, the first since 2026-12-15;/, /standing-upload at no, though your pr-images is yes: it stopped desk uploading screenshots to PRs, which #282, #287 and #292 wait on now\./].map((x) => x.test(ask.text)).join(), 'true,true,true');
  t('DS-2013 AC1 and it recommends restoring them, never by itself', `${ask.recommended} ${ask.options} ${!!ask.never_default} ${checkItem(ask).ok}`, 'restore restore,keep true true');
  t('DS-2013 AC4 a row the person set, one with no note and a production row are not listed', ['standing-base-push', 'standing-merge', 'standing-prod-deploy'].filter((k) => ask.text.includes(k)).join(), '');
  rmSync(join(S, 'outage-hold.json'));
  queued([]);
  pass(); pass();
  t('DS-2013 AC1 with no PR recorded as waiting it names none, and never says none waits', /waits? on|no open PR/.test(open()[0].text), false);
  t('DS-2013 AC5 with no answer, later passes keep the one ask, as it now reads, and change no row', `${open().map((a) => a.id)} ${open()[0].text.includes('#277')} ${readFileSync(path, 'utf8') === before}`, `${ask.id} false true`);

  const { answerAsk } = await import('../desk/bin/asks.mjs');
  const answer = (chose) => { const id = open()[0].id, out = NR.answerNarrowed({ slug, state: S, id, chose, now: NOW }); answerAsk(S, id, { chose, at: NOW }); return out; };
  t('DS-2013 an answer that is neither option writes nothing', (() => { try { NR.answerNarrowed({ slug, state: S, id: open()[0].id, chose: 'yes' }); return 'taken'; } catch { return String(readFileSync(path, 'utf8') === before); } })(), 'true');
  const refused = (o, worker) => {
    const was = process.env.DESK_AUTOPILOT_WORKER;
    if (worker) process.env.DESK_AUTOPILOT_WORKER = '1'; else delete process.env.DESK_AUTOPILOT_WORKER;
    try { NR.answerNarrowed({ slug, state: S, id: open()[0].id, chose: 'restore', ...o }); return 'taken'; } catch (e) { return `${/only the person/.test(e.message)} ${readFileSync(path, 'utf8') === before}`; } finally {
      if (was === undefined) delete process.env.DESK_AUTOPILOT_WORKER; else process.env.DESK_AUTOPILOT_WORKER = was;
    }
  };
  t('DS-2013 neither the decider nor a worker answers it: no row is written', `${refused({ by: 'decider' }, false)} ${refused({}, true)}`, 'true true true true');
  delete process.env.DESK_AUTOPILOT_WORKER;
  answer('restore');
  t('DS-2013 AC2 restore: each row takes its older row\'s value, its note naming the answer and its date', Object.keys(three).map(cell).join(' | '),
    '`yes` (set 2026-12-20 by you on needs-you: restored, as pr-ready is yes) | `yes` (set 2026-12-20 by you on needs-you: restored, as ci-rerun is yes) | `yes` (set 2026-12-20 by you on needs-you: restored, as pr-images is yes)');
  t('DS-2013 AC2 desk then does each, and no other row moved', `${['undraft', 'ci-rerun', 'upload', 'base-push', 'prod-deploy'].map((c) => sa(slug, c).answer)} ${readFileSync(path, 'utf8').split('\n').filter((l, i) => l !== before.split('\n')[i]).length}`, 'yes,yes,yes,no,no 3');
  t('DS-2013 AC2 and nothing is asked again', `${pass().length} ${open().length}`, '0 0');

  write(three);
  pass();
  answer('keep');
  t('DS-2013 AC3 keep: the rows stay at no, their notes saying the person chose it', Object.keys(three).map(cell)[1], '`no` (set 2026-12-20 by you on needs-you: kept at no, though ci-rerun is yes)');
  t('DS-2013 AC3 and the item does not come back', `${pass().length} ${open().length}`, '0 0');

  write({ 'standing-ci-rerun': ['no', OLD] }, { 'ci-rerun': 'no' });
  t('DS-2013 a row that narrows nothing is not asked', `${pass().length} ${open().length}`, '0 0');
  write(three);
  pass();
  write({ ...three, 'standing-upload': ['ask', 'mine'] });
  answer('restore');
  t('DS-2013 a row changed by hand since it was listed is left as it is', `${cell('standing-upload')} ${cell('standing-undraft').startsWith('`yes`')}`, '`ask` (mine) true');
  write(three);
  pass();
  write({});
  t('DS-2013 once no listed row is left at desk\'s no, a pass drops the ask', `${pass()[0]?.includes('dropped')} ${open().length}`, 'true 0');
  t('DS-2013 merge stands over two older rows, and is asked only while both are yes', (() => { write({ 'standing-merge': ['no', OLD] }); const both = NR.narrowedRows(path).length; write({ 'standing-merge': ['no', OLD] }, { 'pr-merge-green': 'no' }); return `${both} ${NR.narrowedRows(path).length}`; })(), '1 0');
}

// DS-2015: a row that unset does something its default does not is never written as that default.
{
  const { ROWS } = await import('../desk/bin/config-schema.mjs');
  const head = (rows) => `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | \`${repo}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${rows.map(([label, v]) => `| ${label} | x | ${v} |`).join('\n')}\n`;
  const tpl = join(T, 'unset-template.md'), HOURS = 'Stall hours';
  const template = (labels) => writeFileSync(tpl, head([[HOURS, 'TODO'], ...labels.map((l) => [l, 'TODO'])]));
  const install = (slug, rows, short = 'cafe0001') => {
    if (rows) { mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true }); writeFileSync(cfgPath(slug), head([[HOURS, '`3`'], ...rows])); }
    return D.recordDriftAsks({ short, template: tpl, repos: [{ slug, config: cfgPath(slug), ghRepo: 'o/r' }], upToDate: () => null });
  };
  const cell = (slug, label) => readFileSync(cfgPath(slug), 'utf8').split('\n').find((l) => l.startsWith(`| ${label} |`))?.split(' | ')[2].replace(/ \|$/, '') ?? null;
  const PASS = 'Unblock pass', APPLIES = "the template's default, which already applies while the row is unset", FILLED = `\`off\` (set by desk: ${APPLIES})`;
  const NONE = 'no configured repo lacks a config row this release has that you have not answered';

  template([PASS]);
  const none = install('acme__pass', []);
  t('DS-2015 AC1 a missing Unblock pass is written report, noted as keeping the message and adding would-do lines',
    /^`report` \(set by desk: it keeps the message that nothing is running, .* adds would-do lines to supervisor\.log/.test(cell('acme__pass', PASS)), true);
  t('DS-2015 AC1 and is said and logged as desk\'s', `${none.length} ${none[0].includes('(§3b "Unblock pass" = report)')} ${decisions('acme__pass').map((d) => `${d.chose} ${d.category}`).join()}`, '1 true report engineering');

  // Every row the schema marks, and none of them said to be at its default already.
  const marked = ROWS.filter((r) => r.whenMissing);
  t('DS-2015 AC2 the rows marked as differing while unset', marked.map((r) => r.id).join(),
    'default-branch,merge-feedback-first,ci-protection,batch-base-push,accept-review-gaps,machine-reboot,batches-run-by,subscription,unblock-pass,suite-weight');
  // Those left out, in each one's own section, of a config that has only another row there.
  {
    const out = marked.filter((r) => r.whenMissing.leave), slug = 'acme__leftout';
    const TITLE = { 0: 'This repo', 3: 'Permissions', '3b': 'Cost and autonomy', 4: 'Tracker, tools and team' };
    const file = (rows) => Object.entries(TITLE).map(([s, title]) => `## ${s}. ${title}\n${s === '3' ? '| Key | Capability | Recommended | Your setting |\n|---|---|---|---|' : '| Field | Recommended | Your setting |\n|---|---|---|'}\n`
      + [{ section: s, label: s === '3' ? 'git-push' : 'Anchor' }, ...rows.filter((r) => r.section === s)].map((r) => (s === '3' ? `| \`${r.label}\` | x | x | \`yes\` |` : `| ${r.label} | x | \`x\` |`)).join('\n')).join('\n\n') + '\n';
    const sections = join(T, 'sections-template.md');
    writeFileSync(sections, file(out));
    mkdirSync(join(T, 'cfg', 'repos', slug), { recursive: true });
    writeFileSync(cfgPath(slug), file([]));
    const before = readFileSync(cfgPath(slug), 'utf8');
    t('DS-2015 AC2 the config lacks each row left out', E.configDrift({ config: cfgPath(slug), root: null, template: sections }).missing.length, out.length);
    const said = D.recordDriftAsks({ short: 'cafe0001', template: sections, repos: [{ slug, config: cfgPath(slug), ghRepo: 'o/r' }], upToDate: () => null });
    t('DS-2015 AC2 none of them is written, said or asked', `${readFileSync(cfgPath(slug), 'utf8') === before} ${said.join()} ${readAsks(E.batchPaths(slug).state).length}`, `true ${NONE} 0`);
    t('DS-2015 AC2 so review feedback still holds a merge', E.repoPermissionOrUnset(slug, 'merge-feedback-first', join(T, 'cfg')), null);
  }
  template(marked.filter((r) => r.section === '3b').map((r) => r.label));
  const all = install('acme__marked', []);
  t('DS-2015 AC2 none is written its default, or said to have it already',
    `${marked.filter((r) => r.section === '3b' && cell('acme__marked', r.label)?.startsWith(`\`${r.default}\``)).length} ${readFileSync(cfgPath('acme__marked'), 'utf8').includes(APPLIES)} ${decisions('acme__marked').some((d) => d.question.includes(APPLIES))}`, '0 false false');
  t('DS-2015 AC2 Batches run by, whose unset reading is the computer\'s, is left out and not asked', `${cell('acme__marked', 'Batches run by')} ${all.length} ${readAsks(E.batchPaths('acme__marked').state).length}`, 'null 1 0');

  // A behaviour row unset reads the machine profile, so it is left out where that sets it.
  template(['Borrow idle workers']);
  writeFileSync(join(T, 'cfg', 'machine.md'), '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| borrow-idle | `on` | x |\n');
  E.forgetMachineProfile();
  t('DS-2015 the profile the next check rests on reads', E.machineBehaviour('borrow-idle').value, 'on');
  install('acme__behaviour', []);
  t('DS-2015 AC2 a behaviour row this computer turns on is left out', cell('acme__behaviour', 'Borrow idle workers'), null);

  // What an earlier install wrote wrongly is put right, once; anything a person set or touched stays.
  template([PASS]);
  const fixed = install('acme__filled', [[PASS, FILLED]], 'cafe0002');
  t('DS-2015 AC3 an off with desk\'s own note becomes report', cell('acme__filled', PASS), cell('acme__pass', PASS));
  t('DS-2015 AC3 and the install says so', fixed.join('\n'), 'acme__filled had 1 config row(s) desk set itself, each noted as desk\'s and in the check-in digest (§3b "Unblock pass" = report, was off)');
  const d = decisions('acme__filled');
  t('DS-2015 AC3 and it is logged as a decision desk took, with off as the other choice', `${d.length} ${d[0]?.source} ${d[0]?.chose} ${d[0]?.options.join()} ${/An earlier desk release set it to off, saying that changed nothing, which was wrong, and desk cafe0002 set it to report \(/.test(d[0]?.question)}`, '1 drift report report,off true');
  t('DS-2015 AC3 the next install finds nothing to change', `${install('acme__filled', null, 'cafe0003').join()} ${decisions('acme__filled').length}`, `${NONE} 1`);
  for (const [why, own] of [['with no note', '`off`'], ['with a note of theirs', '`off` (set 2026-12-26 by you in /desk-setup)'], ['over desk\'s note on report', cell('acme__pass', PASS).replace('`report`', '`off`')]]) {
    t(`DS-2015 AC4 an off a person set, ${why}, stays`, `${install('acme__own', [[PASS, own]]).join()} ${cell('acme__own', PASS) === own}`, `${NONE} true`);
  }

  const SAME = ['Stall sentinel', 'Unblock pass: idle passes', 'Requeue an unstarted handoff'];
  template(SAME);
  install('acme__same', []);
  t('DS-2015 AC5 a row whose default is what desk does while it is unset is filled as before',
    SAME.map((l) => cell('acme__same', l)).join(' '), ['shadow', '2', 'off'].map((v) => `\`${v}\` (set by desk: ${APPLIES})`).join(' '));
}

// One ask for every repo, and the rows desk sets itself rather than asking about.
{
  const { answerAsk, removeAsk, settledNow } = await import('../desk/bin/asks.mjs');
  const tpl = join(T, 'many-template.md');
  const OWN = '`kimi-k3.1-pro eu zero-retention` (its own form)';
  const template = (perm = [['opencode-go', OWN]], rows = []) => writeFileSync(tpl, `## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | TODO |\n\n${perms([['autopilot-workers', 'TODO'], ...perm])}\n${table([['Dev server', 'TODO'], ...rows])}`);
  const set = (slug, { perm = [], rows = [] } = {}) => config(slug, { perm: [['autopilot-workers', '`yes`'], ...perm], rows: [['Dev server', '`npm run dev`'], ...rows] });
  const S = (slug) => E.batchPaths(slug).state;
  const install = (short, slugs) => D.recordDriftAsks({ short, template: tpl, repos: slugs.map((slug) => ({ slug, config: cfgPath(slug), ghRepo: 'o/r' })), upToDate: () => null });
  const recheck = (slug) => D.recheckDrift({ slug, state: S(slug), config: cfgPath(slug), template: tpl });
  const open = (slugs) => slugs.flatMap((s) => readAsks(S(s)).map((a) => ({ on: s, ...a })));
  const GO = '§3 opencode-go';

  const PREFIX_ROW = ['Env placeholder prefixes', '`dummy` `placeholder` `test_`'];
  template([], [PREFIX_ROW, ['Related lint', 'TODO'], ['Timezone tests', 'TODO'], ['Format', 'TODO']]);
  set('many__rows');
  const out = install('rel10001', ['many__rows']);
  const written = readFileSync(cfgPath('many__rows'), 'utf8');
  t('DS-1998 AC1 a default of several values is written, each its own item, noted as desk\'s, and nothing is asked',
    `${/\| Env placeholder prefixes \| `dummy` `placeholder` `test_` \(set by desk: /.test(written)} ${out[0]?.includes('§4 "Env placeholder prefixes" = dummy, placeholder, test_')} ${out.length} ${open(['many__rows']).length}`, 'true true 1 0');
  const turnOn = (row) => decisions('many__rows').find((d) => d.question.includes(`"${row}"`));
  t('DS-1998 AC2 Related lint, Timezone tests and Format are written as none, and the digest says how to turn each on',
    ['Related lint', 'Timezone tests', 'Format'].map((r) => `${new RegExp(`\\| ${r} \\| \`none\` \\(set by desk: `).test(written)}/${turnOn(r)?.chose}/${/to turn it on, set it to /.test(turnOn(r)?.question)}`).join(' '), Array(3).fill('true/none/true').join(' '));
  t('DS-1998 AC2 a repo whose Lint runs a whole-package ESLint is told the Related lint item to set',
    /set it to pnpm exec eslint --max-warnings=0, which lints only the changed files/.test(D.considered(m('4', '"Related lint"'), { relatedLint: ['pnpm exec eslint --max-warnings=0'] })?.why), true);

  // Three repos lacking one §3 row with its own value form.
  const three = ['tri__api', 'tri__ops', 'tri__web'];
  template();
  three.forEach((s) => set(s));
  const line = install('rel10002', three);
  const first = open(three);
  t('DS-1998 AC3 three repos lacking the same row: one item, on the first, naming the row and the three', JSON.stringify(first.map((a) => [a.on, a.text])), JSON.stringify([['tri__api',
    'config drift: desk rel10002 added a config row these repos\' configs lack that need you: §3 opencode-go (api, ops, web). Run /desk-setup in each repo: it puts each to you as a choice, its recommendation first; an answer here covers every repo named']]));
  t('DS-1998 AC3 the install says it in one line', line.join('\n'), `3 repo(s) lack 1 config row(s) this release has that need the person (tri__api: ${GO}; tri__ops: ${GO}; tri__web: ${GO}), now one item on tri__api's needs-you list as ask:1`);
  t('DS-1998 its options are said once, and its contract is whole', `${first[0].recommendation.split('set it to /desk-setup').length - 1} ${checkItem(first[0]).ok}`, '1 true');
  t('DS-1998 AC6 the row is written to none of the configs', three.some((s) => readFileSync(cfgPath(s), 'utf8').includes('opencode-go')), false);
  install('rel10003', three);
  t('DS-1998 AC3 a later install keeps the one item as it was', JSON.stringify(open(three).map((a) => [a.on, a.id, a.text === first[0].text])), '[["tri__api",1,true]]');

  // One repo gets the row, seen by its own pass, by the pass of the repo holding the item, and by an install.
  const has = { perm: [['opencode-go', '`no`']] };
  t('DS-1998 AC5 with nothing changed, a pass says and changes nothing', `${recheck('tri__ops').length} ${open(three)[0].text === first[0].text}`, '0 true');
  set('tri__ops', has);
  const said = recheck('tri__ops');
  t('DS-1998 AC5 once one has the row, its own pass takes it off the item, which keeps its id and names the other two',
    `${said.join()} | ${JSON.stringify(open(three).map((a) => [a.on, a.id, a.repos]))} ${open(three)[0].text.includes('rel10002 added a config row these repos\' configs lack that need you: §3 opencode-go (api, web). ')}`,
    `needs-you: ask 1 on api's list no longer asks about ${GO} for ops: the config now has it | ${JSON.stringify([['tri__api', 1, { tri__api: [GO], tri__web: [GO] }]])} true`);
  set('tri__api', has);
  recheck('tri__api');
  t('DS-1998 AC5 the repo holding the item gets the row: the item stays, naming the one left', JSON.stringify(open(three).map((a) => [a.on, a.id, a.text])),
    JSON.stringify([['tri__api', 1, 'config drift: desk rel10002 added a config row web\'s config lacks that need you: §3 opencode-go (web). Run /desk-setup in web: it puts each to you as a choice, its recommendation first']]));
  install('rel10004', three);
  t('DS-1998 AC5 and the next install keeps it so', JSON.stringify(open(three).map((a) => [a.on, a.id, Object.keys(a.repos)])), '[["tri__api",1,["tri__web"]]]');
  set('tri__web', has);
  t('DS-1998 AC5 once none lacks it, the item goes', `${recheck('tri__api').join()} ${open(three).length}`, `needs-you: ask 1 dropped, as the config now has the rows it named (${GO}) 0`);

  // Answered once, settled in each.
  three.forEach((s) => set(s));
  install('rel10005', three);
  answerAsk(S('tri__api'), open(three)[0].id, { chose: 'leave it unset' });
  const after = install('rel10006', three);
  t('DS-1998 AC4 answered once, no later release asks about the row in any of the three', `${open(three).length} ${after.join()}`, '0 no configured repo lacks a config row this release has that you have not answered');
  t('DS-1998 AC4 nor where only one of them is checked', three.map((s) => install('rel10007', [s])[0].startsWith('no configured repo')).join(), 'true,true,true');
  set('tri__new');
  install('rel10008', [...three, 'tri__new']);
  t('DS-1998 a repo that never had an answer is asked about alone', JSON.stringify(open([...three, 'tri__new']).map((a) => [a.on, a.repos])), JSON.stringify([['tri__new', { tri__new: [GO] }]]));
  template([['opencode-go', `${OWN.replace('its own form', 'a new form')}`]]);
  install('rel10009', [...three, 'tri__new']);
  t('DS-1998 the template\'s text changed: one item, naming the change where it was answered and the row where it was not',
    `${open([...three, 'tri__new']).length} ${open(['tri__api'])[0]?.text.split('. Run')[0]}`,
    '1 config drift: desk rel10009 added a config row these repos\' configs lack that need you: §3 opencode-go (new). It also changed a config row you answered before, which these repos\' configs still lack: §3 opencode-go (api, ops, web) said "(its own", now says "(a new"');

  // A repo's file that cannot be written leaves the item open rather than half answered.
  const id = open(['tri__api'])[0].id, webAsks = join(S('tri__web'), 'asks.json'), webWas = readFileSync(webAsks, 'utf8');
  writeFileSync(webAsks, '{not json');
  let refusal = null;
  try { answerAsk(S('tri__api'), id, { chose: 'leave it unset' }); } catch (e) { refusal = e.message; }
  t('DS-1998 AC4 an answer one named repo cannot take is refused, and the item stays', `${refusal?.includes(webAsks)} ${open(['tri__api']).length}`, 'true 1');
  t('DS-1998 AC4 and it settles the row in none of the others', settledNow(S('tri__ops'))[GO]?.includes('(its own form)'), true);

  // A repo that cannot be read keeps its rows on the item, whoever else leaves it.
  const all = [...three, 'tri__new'];
  const named = () => JSON.stringify(open(all).map((a) => [a.on, a.id, Object.keys(a.repos).sort()]));
  install('rel10012', all);
  t('DS-1998 an install that cannot read one repo keeps it on the item', named(), JSON.stringify([['tri__api', id, [...all].sort()]]));
  ['tri__api', 'tri__ops', 'tri__new'].forEach((s) => set(s, has));
  install('rel10013', all);
  t('DS-1998 and keeps the item for it alone once the rest have the row', named(), JSON.stringify([['tri__api', id, ['tri__web']]]));
  writeFileSync(webAsks, webWas);
  set('tri__api');
  install('rel10014', all);
  const both = open(all)[0].id;
  set('tri__api', has);
  rmSync(cfgPath('tri__web'));
  mkdirSync(cfgPath('tri__web'));
  const kept = recheck('tri__api');
  t('DS-1998 a pass that cannot read one repo\'s config keeps it on the item, says so, and takes the other off', `${named()} ${kept[0]?.startsWith(`needs-you: ask ${both} keeps ${GO} for web, whose config could not be read (`)} ${kept[1]}`,
    `${JSON.stringify([['tri__api', both, ['tri__web']]])} true needs-you: ask ${both} no longer asks about ${GO} for api: the config now has it`);
  rmSync(cfgPath('tri__web'), { recursive: true });
  set('tri__web');
  removeAsk(S('tri__api'), both);
  install('rel10015', all);
  t('DS-1998 AC4 the item marked done settles its row as an answer does', open(all).length, 0);

  // Items an earlier release raised, one per repo.
  template();
  const old = ['old__api', 'old__ops', 'old__web'];
  for (const s of old) {
    set(s);
    addAsk(S(s), `config drift: desk 11090db4 added a config row this repo's config lacks that need you: ${GO}. Run /desk-setup in the repo`, Date.now(), { rows: [GO], rowText: { [GO]: 'x' }, settles: 'drift' });
  }
  install('rel10010', old);
  t('DS-1998 AC7 items from an earlier release, one per repo, are replaced by one', JSON.stringify(open(old).map((a) => [a.on, Object.keys(a.repos)])), JSON.stringify([['old__api', old]]));

  // One release, two rows, each with the repos that lack it.
  template([['opencode-go', OWN]], [['Staging', 'TODO']]);
  const mix = ['mix__api', 'mix__web'];
  set('mix__api', has);
  set('mix__web');
  install('rel10011', mix);
  t('DS-1998 rows lacked by different repos share the one item, each naming its own', `${open(mix).length} ${open(mix)[0].text.split('need you: ')[1].split('. Run')[0]}`, '1 §4 "Staging" (api, web); §3 opencode-go (web)');
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
