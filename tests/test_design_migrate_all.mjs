// suite: desk-design migrate --all (every configured repo, each with its own config)
// layer: L2
// design-migrate.mjs --all: each configured repo migrated in its own root, a summary line per repo,
// repos with no root, a missing root or a failing migrate leaving the rest migrated, no browser
// touching no repo, and the keep rule on what migrate publishes. The child for each repo is run with
// a probe that reads what the real child reads (design directory, Jira site), started from either
// repo; the repos migrated in-process use local bare remotes. Jira, GitHub and the render are
// stand-ins. Scratch git repos only.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childRun, configuredRoots, migrate, migrateAll, repoEnv, summaryOf } from '../desk/bin/design-migrate.mjs';
import { configuredRepos } from '../desk/bin/desk-env.mjs';
import { scratch } from './scratch.mjs';

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-design-migrate-all-');
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const git = (r, ...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const NOW = Date.parse('2026-12-09T00:00:00Z');
const PNG = (n = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n - 8, 1)]);
const src = (name, extra = {}) => JSON.stringify({ url: `https://claude.ai/design/p/${name}`, version: '1', dir: 'x', tickets: [{ key: 'DS-1', boards: [] }], ...extra });

// A clone of a fresh bare origin, its default branch main holding `files` (path -> content).
const repo = (name, files) => {
  const origin = join(T, `${name}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const r = join(T, name);
  execFileSync('git', ['clone', '-q', origin, r], { stdio: 'ignore' });
  put(join(r, 'README.md'), 'x\n');
  for (const [p, s] of Object.entries(files)) put(join(r, p), s);
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'init'); git(r, 'push', '-q', 'origin', 'main');
  return r;
};
const fakeGh = () => ({ openPrs: () => [], create: () => 7, edit: () => {}, close: () => {} });
const ticket = () => ({ state: 'open', why: 'DS-1 is In Progress' });
const check = (at) => (at.endsWith('BAD') ? { ok: false, why: 'missing app.css (from board.html)' } : { ok: true });

// ---- the keep rule on what migrate publishes (AC6-AC8) ----
const K = 'docs/design/KEEP';
const ONE = repo('one', {
  [`${K}/source.json`]: src('KEEP', { screens: { images: [{ file: 'render-out.png' }] } }),
  [`${K}/board.html`]: [
    '<img srcset="screens/srcset-img.png 2x">',
    '<video poster="screens/poster-img.jpg"></video>',
    '<dc-import src="card.html" image="screens/import-img.webp"></dc-import>',
    '<script type="text/babel">const A = () => <img src={"png/jsx-img.png"} />;</script>',
    '<link rel="stylesheet" href="styles.css"><script src="app.js"></script>',
  ].join('\n'),
  [`${K}/app.js`]: 'const hero = "screenshots/js-img.png";\n',
  [`${K}/styles.css`]: '@font-face { src: url(fonts/brand.woff2); } .a { background: url(screens/css-img.png); }\n',
  [`${K}/canvas.json`]: JSON.stringify({ boards: [{ name: 'home', width: 1280, file: 'board.html', thumb: 'screens/canvasjson-img.png' }] }),
  [`${K}/fonts/brand.woff2`]: 'wOF2font',
  [`${K}/data.json`]: '{"a":1}',
  [`${K}/spec.md`]: '# written spec\n',
  [`${K}/card.html`]: '<p>card</p>',
  [`${K}/screens/srcset-img.png`]: PNG(),
  [`${K}/screens/poster-img.jpg`]: Buffer.from([0xff, 0xd8, 0xff, 0, 1, 2]),
  [`${K}/screens/import-img.webp`]: 'RIFF....WEBPdata',
  [`${K}/png/jsx-img.png`]: PNG(),
  [`${K}/screenshots/js-img.png`]: PNG(),
  [`${K}/screens/css-img.png`]: PNG(),
  [`${K}/screens/canvasjson-img.png`]: PNG(),
  [`${K}/deep/big-img.png`]: PNG(3_000_000),
  [`${K}/screens/unnamed-shot.png`]: PNG(1000),
  [`${K}/png/stale-old.png`]: PNG(2000),
  [`${K}/render-out.png`]: PNG(3000),
  'docs/design/BAD/source.json': src('BAD'),
  'docs/design/BAD/board.html': '<link rel="stylesheet" href="app.css">',
});
const PUB = repo('pub', { 'docs/design/PUBD/source.json': src('PUBD'), 'docs/design/PUBD/board.html': '<p>pub</p>' });
const NONE = repo('none', { 'src/index.js': '1;\n' });
const pushes = (r) => git(r, 'ls-remote', 'origin').split('\n').filter(Boolean).length;
const nonePushes = pushes(NONE);

const visibility = { one: 'private', pub: 'public', none: 'private' };
const ran = [];
// Each repo migrated in-process, as its child would: its own root, with its own visibility.
const inProcess = async (r) => {
  ran.push(r.name);
  if (r.name === 'acme/boom') return { code: 2, out: '', err: 'desk-design: not inside a git checkout: run migrate from a checkout of the repo\n' };
  if (r.name === 'acme/throws') throw new Error('spawnSync node ENOENT');
  const res = await migrate({ root: r.root, dir: 'docs/design', defaultBranch: 'main', visibility: visibility[r.name.split('/')[1]], ticket, check, gh: fakeGh(), now: NOW });
  return { code: 0, out: JSON.stringify(res), err: '' };
};
// The failing repos run first, so the ones after them show a failure does not stop the run.
const repos = [
  { name: 'acme/boom', root: T },
  { name: 'acme/noroot', root: null },
  { name: 'acme/one', root: ONE },
  { name: 'acme/throws', root: T },
  { name: 'acme/gone', root: join(T, 'gone') },
  { name: 'acme/pub', root: PUB },
  { name: 'acme/none', root: NONE },
];

// AC9: no browser stops the run before any repo.
const said0 = [];
const r0 = await migrateAll({ repos, browser: async () => 'playwright not found (tried: x)', run: inProcess, install: '`./install.sh`', say: (l) => said0.push(l) });
t('AC9 no browser: stops before any repo is run', `${r0.state} ${ran.length} ${git(ONE, 'ls-remote', 'origin', 'refs/desk/designs/*') === ''}`, 'browser 0 true');
t('AC9 no browser: names the install command and that nothing was touched', /install it with `\.\/install\.sh`.*nothing was published, deleted or opened/i.test(said0.join('\n')), true);

const said = [];
const all = await migrateAll({ repos, browser: async () => null, run: inProcess, install: 'x', say: (l) => said.push(l) });
const line = (name) => all.results.find((x) => x.name === name)?.line ?? '';
const out = said.join('\n');
const tree = (r, name) => git(r, 'ls-tree', '-r', '--name-only', `refs/desk/designs/${name}`).split('\n');

t('AC1: every repo with a root is run, in order', ran.join(' '), 'acme/boom acme/one acme/throws acme/pub acme/none');
t('AC1: a line names the folders published, left tracked with the reason, and deleted', line('acme/one'),
  'acme/one: published: KEEP; left tracked: BAD (the published copy at ' + git(ONE, 'rev-parse', '--short=7', 'refs/desk/designs/BAD') + ' does not render: missing app.css (from board.html)); deleted: KEEP in #7 into main');
t('AC1: each repo\'s own migrate lines are printed under it', out.includes('== acme/one (') && out.includes('  folder: docs/design/KEEP/ from main: publish'), true);
t('AC3: a public repo is migrated like the others', `${line('acme/pub')} ${git(PUB, 'ls-remote', 'origin', 'refs/desk/designs/PUBD') !== ''}`, 'acme/pub: published: PUBD; left tracked: none; deleted: PUBD in #7 into main true');
t('AC4: a repo with no design folder has nothing to migrate, and nothing is pushed', `${line('acme/none')} ${pushes(NONE) === nonePushes}`,
  'acme/none: nothing to migrate: no branch on origin tracks a design folder under docs/design/, so nothing was pushed or opened true');
t('AC5: a config with no repo root is named', line('acme/noroot'), 'acme/noroot: not migrated: its config names no repo root (§2 Primary repo root): run /desk-setup in its checkout');
t('AC5: a missing repo root is named', line('acme/gone'), `acme/gone: not migrated: its repo root ${join(T, 'gone')} is missing (§2 Primary repo root)`);
t('AC10: a failing repo is named with its error, the others migrated', `${line('acme/boom')} | ${all.state}`, 'acme/boom: failed: desk-design: not inside a git checkout: run migrate from a checkout of the repo | failed');
t('AC10: a repo whose run throws is named with its error', line('acme/throws'), 'acme/throws: failed: spawnSync node ENOENT');
t('AC1: the summary block lists every repo', said.slice(said.indexOf('summary:') + 1).length, repos.length);

const kept = tree(ONE, 'KEEP');
t('AC6: scripts, styles, fonts, JSON and specs are on the ref', ['app.js', 'styles.css', 'fonts/brand.woff2', 'data.json', 'spec.md', 'canvas.json', 'board.html', 'card.html', 'source.json'].every((f) => kept.includes(f)), true);
for (const [how, f] of [['srcset', 'screens/srcset-img.png'], ['a video poster', 'screens/poster-img.jpg'], ['a dc-import prop', 'screens/import-img.webp'], ['a text/babel JSX string', 'png/jsx-img.png'],
  ['a JS string', 'screenshots/js-img.png'], ['CSS', 'screens/css-img.png'], ['canvas.json', 'screens/canvasjson-img.png'], ['nothing, outside a screens folder, 3 MB', 'deep/big-img.png']]) {
  t(`AC7: an image named by ${how} is on the ref`, kept.includes(f), true);
}
for (const f of ['screens/unnamed-shot.png', 'png/stale-old.png', 'render-out.png']) {
  t(`AC8: ${f} is not on the ref, and is printed`, `${kept.includes(f)} ${out.includes(`dropped: docs/design/KEEP/${f} `)}`, 'false true');
}
t('AC8: the dropped total is printed', out.includes('dropped in total: 3 file(s), 6.0 kB'), true);

// summaryOf: a migrate that stopped (visibility unreadable) is a failure naming why.
t('AC10: a migrate that stops is named with its reason', summaryOf('acme/x', { state: 'visibility', lines: ['not migrated: could not read whether the repo is public or private'] }).line,
  'acme/x: failed: not migrated: could not read whether the repo is public or private');
t('a repo whose config saves no designs has nothing to migrate', summaryOf('acme/y', { state: 'nodir', why: 'none here' }).line, 'acme/y: nothing to migrate: none here');

// A delete PR that could not be opened leaves its folders tracked, and the repo is not counted migrated.
const FAILPR = repo('failpr', { 'docs/design/PUBD/source.json': src('PUBD'), 'docs/design/PUBD/board.html': '<p>pub</p>' });
const rf = await migrate({ root: FAILPR, dir: 'docs/design', defaultBranch: 'main', visibility: 'private', ticket, check, now: NOW,
  gh: { ...fakeGh(), create: () => { throw new Error('gh pr create failed: HTTP 502'); } } });
const sf = summaryOf('acme/failpr', rf);
t('a delete PR that could not be opened is named, and the repo is not counted migrated', `${sf.ok} ${sf.line}`,
  'false acme/failpr: published: PUBD; left tracked: PUBD on main (its delete PR was not opened: gh pr create failed: HTTP 502); deleted: none');

// ---- AC2: each repo's child reads its own config, wherever --all starts ----
const CFG = join(T, 'cfg');
const conf = (slug, root, dir, site) => put(join(CFG, 'repos', slug, 'config.md'), [
  '## 0. Repo', '', '| Field | Value |', '|---|---|', `| GitHub repo | \`${slug.replace('__', '/')}\` |`, '',
  '## 2. Paths', '', '| Field | Value |', '|---|---|', ...(root ? [`| Primary repo root | \`${root}\` |`] : []), `| Design canvases directory | \`${dir}\` |`, '',
  '## 4. Tracker', '', '| Field | Value |', '|---|---|', `| Jira site | \`${site}\` |`, '',
].join('\n'));
const site = (name) => { const r = join(T, name); mkdirSync(r); git(r, 'init', '-q', '-b', 'main'); git(r, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`); return r; };
const A = site('site-a'); const B = site('site-b');
conf('acme__site-a', A, 'design/a', 'a.atlassian.net');
conf('acme__site-b', B, 'canvases/b', 'b.atlassian.net');
conf('acme__site-c', null, 'docs/design', 'c.atlassian.net');
const roots = configuredRoots(configuredRepos(CFG));
t('AC2: each configured repo gets its config\'s repo root', roots.map((r) => `${r.name}=${r.root === A ? 'A' : r.root === B ? 'B' : r.root}`).join(' '), 'acme/site-a=A acme/site-b=B acme/site-c=null');

// A fake desk-jira that answers with the Jira site of the checkout it runs in, and a probe reading
// what migrate's child reads: its design directory and a ticket's Jira fields.
const FAKE = join(T, 'fakebin');
put(join(T, 'fake-jira.mjs'), `const E = await import(${JSON.stringify(join(BIN, 'desk-env.mjs'))});\nconsole.log(JSON.stringify({ fields: { site: E.configValue('jira-site') } }));\n`);
put(join(FAKE, 'desk-jira'), `#!/bin/sh\nexec node ${JSON.stringify(join(T, 'fake-jira.mjs'))} "$@"\n`);
chmodSync(join(FAKE, 'desk-jira'), 0o755);
const PROBE = join(T, 'probe.mjs');
put(PROBE, [
  `const { designDir } = await import(${JSON.stringify(join(BIN, 'desk-design.mjs'))});`,
  `const { jiraFields } = await import(${JSON.stringify(join(BIN, 'design-migrate.mjs'))});`,
  'console.log(JSON.stringify({ cwd: process.cwd(), dir: designDir(), site: jiraFields(\'DS-1\')?.site }));',
].join('\n'));
// The parent pinned to repo A in every way a desk process can be.
const pinned = (from) => ({ ...process.env, PATH: `${FAKE}:${process.env.PATH}`, DESK_CONFIG_ROOT: CFG, DESK_REPO_DIR: from, DESK_REPO_ROOT: from, DESK_CONFIG: join(CFG, 'repos', 'acme__site-a', 'config.md'),
  DESK_DESIGN_DIR: 'pinned/dir', JIRA_SITE: 'pinned.atlassian.net', DESK_SLUG: 'acme__site-a', DESK_STATE: join(T, 'state') });
for (const [from, label] of [[A, 'A'], [B, 'B']]) {
  process.chdir(from);
  const got = roots.filter((r) => r.root).map((r) => { const c = childRun(PROBE, pinned(from))(r); try { const j = JSON.parse(c.out); return `${j.cwd === r.root || j.cwd.endsWith(r.root.split('/').pop())} ${j.dir} ${j.site}`; } catch { return `no result: ${c.err.trim()}`; } }).join(' | ');
  t(`AC2: started from ${label}, each repo reads its own design directory and Jira site`, got, 'true design/a a.atlassian.net | true canvases/b b.atlassian.net');
}
const env = repoEnv(B, pinned(A));
t('AC2: the child keeps no pin to the repo --all started in', ['DESK_CONFIG', 'DESK_DESIGN_DIR', 'JIRA_SITE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_ROOT'].filter((k) => k in env).join(',') || 'none', 'none');
t('AC2: the child is pointed at its own root', env.DESK_REPO_DIR, B);

// A config's repo root holding another repo's checkout is refused before anything is migrated there.
const wrong = childRun(join(BIN, 'design-migrate.mjs'), pinned(A))({ name: 'acme/site-b', root: A });
t('AC5: a repo root holding another repo\'s checkout is refused, nothing migrated', `${wrong.code} ${/is a checkout of acme\/site-a, not acme\/site-b/.test(wrong.err)}`, '2 true');

// One unreadable config is named, and the other repos are still listed and migrated.
mkdirSync(join(CFG, 'repos', 'acme__site-d', 'config.md'), { recursive: true });
const roots2 = configuredRoots(configuredRepos(CFG, { tolerant: true }));
const D = roots2.find((r) => r.name === 'acme/site-d');
t('AC5: an unreadable config leaves the other repos listed', `${roots2.length} ${D?.root}`, '4 null');
const wr = await migrateAll({ repos: [D], browser: async () => null, run: inProcess, install: 'x', say: () => {} });
t('AC5: an unreadable config is named in its line', /^acme\/site-d: not migrated: its config \S+config\.md could not be read \(/.test(wr.results[0]?.line ?? ''), true);

// A child's result larger than a pipe's buffer reaches the parent whole, though the child exits at once.
const BIG = join(T, 'big.mjs');
put(BIG, [
  `const { writeOut } = await import(${JSON.stringify(join(BIN, 'design-migrate.mjs'))});`,
  `await writeOut(JSON.stringify({ state: 'done', lines: Array.from({ length: 4000 }, (_, i) => 'dropped: docs/design/X/screens/' + i + '.png (a rendered screenshot)') }) + '\\n');`,
  'process.exit(0);',
].join('\n'));
const big = childRun(BIG, pinned(A))({ root: A });
let bigLines = 0;
try { bigLines = JSON.parse(big.out).lines.length; } catch { /* truncated */ }
t('a child result over 64 KB reaches --all whole', `${big.out.length > 65_536} ${bigLines}`, 'true 4000');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
