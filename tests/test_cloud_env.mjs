// suite: cloud environment (desk-setup's Cloud environment step: setup script, hosts, smoke)
// layer: L2
// covers: desk/bin/cloud-env.mjs desk/bin/cloud-smoke.mjs desk/bin/cloud-worker.mjs skills/desk-setup/references/step-1-cloud-env.md
// cloud-env.mjs on scratch checkouts: the setup script for a repo with each marker and with none, the
// script running (a failing step, no checkout found, and a no-op block), the hosts and variable names
// from env files, the smoke checks from §4 rows, the smoke verdict, and cloud-smoke.mjs running the
// smoke. Scratch directories only.
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { detect, stepsOf, setupScript, repoBlock, guardOpen, guardClose, envHosts, envFilesOf, clerkHost, smokeChecks, smokePrompt, smokeVerdict, MODE_DROPDOWN, versionOf, REGISTRY_MIRROR, SMOKE_FILE, OWN_VARS_NOTE, cloudEnvVars, reviewBlock, reviewCheck, REVIEW_GUARD, NO_SETUP_LINE, SETUP_LOG, defaultEnvCheck, cloudLoginsOf, PROBE_COMMIT, USAGE_REF_PREFIX, readProbe, flagResults, probeLines, usageRefCheck, shownRef } from '../desk/bin/cloud-env.mjs';
import { CLOUD_ENV_VAR, DOCKER_START, defaultEnvironmentOf, startCloud } from '../desk/bin/cloud-worker.mjs';
import { parseCloudEnv } from '../desk/bin/config-schema.mjs';
import { HOLD } from '../desk/bin/worker-policy.mjs';
import { scratch } from './scratch.mjs';

const fixtureHook = new URL('./cloud-fixture-hook.mjs', import.meta.url).href;
const qualifiedFixtureEnv = (env, stub) => ({ ...env, DESK_TEST_CLOUD_STUB: stub, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${fixtureHook}` });

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const S = scratch('desk-cloud-env-');
let n = 0;
const repo = (files) => {
  const root = join(S, `r${n++}`);
  mkdirSync(root, { recursive: true });
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), typeof body === 'string' ? body : JSON.stringify(body)); }
  return root;
};
const whats = (root) => stepsOf(detect(root)).map((s) => s.what);

// ---- no markers: a script with no steps -------------------------------------------------------------------
const bare = repo({ 'README.md': '# hi\n' });
t('AC6 a repo with no markers has no steps', whats(bare), []);
const bareScript = setupScript(bare, 'acme/bare');
t('AC6 its script is a block with no steps between its guards', bareScript.includes(`${guardOpen('acme/bare')}\n`) && bareScript.includes(guardClose('acme/bare')) && !/^  desk_step /m.test(bareScript), true);
// Its checkout search is stubbed, as it would walk this computer.
const bareCo = join(S, 'bare-checkout'); mkdirSync(join(bareCo, '.git'), { recursive: true });
let r = spawnSync('bash', ['-c', `${bareScript.replace(/desk_find_checkout\(\) \{[\s\S]*?\n\}/, `desk_find_checkout() { echo ${bareCo}; }`)}\nsleep 0.3`], { encoding: 'utf8' });
t('DS-1916 it runs clean and still logs that it ran, so its smoke can pass', [r.status, r.stdout.trim(), r.stderr, readFileSync(join(bareCo, SETUP_LOG), 'utf8').trim()], [0, `desk setup: acme/bare in ${bareCo}`, '', `desk setup: acme/bare in ${bareCo}`]);
// DS-1480 AC4: each repo has an environment of its own, so the script is this repo's alone.
const head = bareScript.split('\n').slice(0, 3);
t('DS-1480 AC4 the script header names the repo\'s own environment and says to keep its variables to it',
  [head.includes(`# ${OWN_VARS_NOTE}`), head[1].includes("acme/bare's own environment"), /use it for no other desk repo/.test(OWN_VARS_NOTE)], [true, true, true]);
t('DS-1480 AC4 the header no longer says variables reach every desk repo\'s sessions, nor to paste several repos\' blocks', /every desk repo|one after another|serves every/.test(head.join('\n')), false);
const both = setupScript(bare, 'acme/bare', { review: true });
t('DS-1480 AC4 the script holds only that repo\'s block (and the desk plugin block)', (both.match(/^# ---- desk: .* ----$/gm) ?? []), [guardOpen('acme/bare'), guardOpen(REVIEW_GUARD)]);
const withUsage = setupScript(bare, 'acme/bare', { review: true, usage: { installer: 'ab12', pub: 'k' } }).split('\n')[1];
t('DS-1480 a re-run replaces only the script\'s own guarded blocks, keeping another person\'s usage hook block', [/replace each block between its guard lines/.test(withUsage), /keeping another person's desk usage hook block/.test(withUsage)], [true, true]);

// ---- toolchain pins ------------------------------------------------------------------------------
t('versionOf reads a range and a v-prefix', [versionOf('>=20.10 <22'), versionOf('v18.19.0\n'), versionOf('lts/iron')], ['20.10', '18.19.0', null]);
const tv = detect(repo({ '.tool-versions': 'nodejs 20.11.0\nbun 1.1.8\npython 3.12.1\nterraform 1.6.0\n' }));
t('AC1 .tool-versions pins node, bun and python', tv.toolchain,
  [{ tool: 'node', version: '20.11.0', from: '.tool-versions' }, { tool: 'bun', version: '1.1.8', from: '.tool-versions' }, { tool: 'python', version: '3.12.1', from: '.tool-versions' }]);
t('AC1 any other .tool-versions pin is kept, not dropped', tv.other, [{ tool: 'terraform', version: '1.6.0', from: '.tool-versions' }]);
const tfStep = stepsOf(tv).find((s) => s.what.startsWith('terraform'));
r = spawnSync('bash', ['-c', tfStep.cmd], { encoding: 'utf8' });
t('AC1 its step says it is not installed and why', [tfStep.what, r.status, r.stderr.includes('terraform 1.6.0 is pinned in .tool-versions but not installed: desk installs node, bun and python pins only')],
  ['terraform 1.6.0 (.tool-versions): not installed', 0, true]);
t('AC5 the smoke checks the other pin too', smokeChecks({}, [...tv.toolchain, ...tv.other])[1].how.includes('terraform 1.6.0'), true);
t('AC1 .nvmrc pins node', detect(repo({ '.nvmrc': 'v22\n' })).toolchain, [{ tool: 'node', version: '22', from: '.nvmrc' }]);
t('AC1 package.json engines pins node when no file does', detect(repo({ 'package.json': { engines: { node: '>=20.10' } } })).toolchain, [{ tool: 'node', version: '20.10', from: 'package.json engines' }]);
t('AC1 .tool-versions wins over .nvmrc', detect(repo({ '.tool-versions': 'nodejs 20.1.0\n', '.nvmrc': '18' })).toolchain[0].version, '20.1.0');
const nodeStep = stepsOf(detect(repo({ '.nvmrc': '20' })))[0].cmd;
t('AC1 node is installed directly with n, not through mise', nodeStep.includes('n \'20\'') && !nodeStep.includes('mise'), true);
// The PATH holds only scratch directories, so the step's links touch no real node.
{
  const box = join(S, 'node-path');
  const dir = (d) => { mkdirSync(join(box, d), { recursive: true }); return join(box, d); };
  const exe = (d, name, body) => { writeFileSync(join(dir(d), name), `#!/bin/sh\n${body}\n`); chmodSync(join(box, d, name), 0o755); };
  exe('image', 'node', 'echo v18.19.0');
  exe('tools', 'npm', 'exit 0');
  exe('tools', 'n', `/bin/mkdir -p "$N_PREFIX/bin" && printf '#!/bin/sh\\necho v20.11.0\\n' > "$N_PREFIX/bin/node" && /bin/chmod 755 "$N_PREFIX/bin/node"`);
  for (const tool of ['ln', 'grep']) symlinkSync(spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim(), join(dir('sys'), tool));
  const env = { HOME: dir('home'), N_PREFIX: join(box, 'n'), PATH: ['image', 'tools', 'n/bin', 'sys'].map((d) => join(box, d)).join(':') };
  r = spawnSync('/bin/bash', ['-c', nodeStep], { encoding: 'utf8', env });
  t('issue-1909 AC1 the node step installs with n and says node 20 is first on PATH', [r.status, r.stdout.includes('node v20.11.0 is first on PATH')], [0, true]);
  r = spawnSync('/bin/bash', ['-c', 'node -v'], { encoding: 'utf8', env });
  t('issue-1909 AC1 a later shell on the same PATH finds the pinned node, not the image\'s', r.stdout.trim(), 'v20.11.0');
  exe('other', 'node', 'echo v16.0.0');
  r = spawnSync('/bin/bash', ['-c', '. ~/.bashrc; node -v'], { encoding: 'utf8', env: { ...env, PATH: `${join(box, 'other')}:${env.PATH}` } });
  t('issue-1909 AC1 a session reading ~/.bashrc finds it first even ahead of a node the setup run never saw', r.stdout.trim(), 'v20.11.0');
  r = spawnSync('/bin/bash', ['-c', nodeStep], { encoding: 'utf8', env });
  t('issue-1909 AC1 a second run adds no second ~/.bashrc entry', [r.status, readFileSync(join(box, 'home', '.bashrc'), 'utf8').split('desk: pinned node').length - 1], [0, 1]);
  exe('tools', 'n', 'exit 0');
  for (const p of ['image/node', 'n']) rmSync(join(box, p), { recursive: true });
  exe('image', 'node', 'echo v18.19.0');
  r = spawnSync('/bin/bash', ['-c', nodeStep], { encoding: 'utf8', env });
  t('issue-1909 AC1 a step that leaves another node first on PATH exits non-zero and names it', [r.status, r.stderr.includes('node on PATH is v18.19.0')], [1, true]);
}

// ---- package manager ------------------------------------------------------------------------------
t('AC1 pnpm-lock.yaml installs with pnpm, frozen', whats(repo({ 'package.json': { packageManager: 'pnpm@9.1.0' }, 'pnpm-lock.yaml': '' })), ['pnpm install (pnpm-lock.yaml)']);
t('AC1 pnpm activates the pinned packageManager', stepsOf(detect(repo({ 'package.json': { packageManager: 'pnpm@9.1.0' }, 'pnpm-lock.yaml': '' })))[0].cmd,
  'corepack enable && corepack prepare pnpm@9.1.0 --activate && pnpm install --frozen-lockfile');
t('AC1 package-lock.json installs with npm ci', stepsOf(detect(repo({ 'package.json': {}, 'package-lock.json': '{}' })))[0].cmd, 'npm ci');
t('AC1 yarn berry installs --immutable', stepsOf(detect(repo({ 'package.json': { packageManager: 'yarn@4.1.0' }, 'yarn.lock': '' })))[0].cmd.endsWith('yarn install --immutable'), true);
t('AC1 yarn.lock beside bun.lock is yarn, as test-scope.mjs reads it', detect(repo({ 'package.json': {}, 'yarn.lock': '', 'bun.lock': '' })).pm.name, 'yarn');
t('AC1 bun.lock installs bun first, then bun install', whats(repo({ 'package.json': {}, 'bun.lock': '' })), ['bun latest (bun.lock)', 'bun install (bun.lock)']);
t('AC1 a uv.lock in a subfolder installs there, after uv', whats(repo({ 'apps/api/uv.lock': '', 'apps/api/pyproject.toml': '' })), ['uv', 'python install (apps/api/uv.lock)']);

// ---- ORM, Playwright, compose -------------------------------------------------------------------
const mono = repo({
  'package.json': { packageManager: 'pnpm@9.1.0' }, 'pnpm-lock.yaml': '',
  'packages/db/package.json': { dependencies: { '@prisma/client': '5' }, devDependencies: { prisma: '5' } },
  'apps/web/package.json': { devDependencies: { '@playwright/test': '1.48' } },
  'docker-compose.yml': 'services: {}\n',
  'node_modules/x/package.json': { dependencies: { prisma: '1' } },
});
t('AC1 a monorepo gets install, prisma generate where prisma is, Playwright where it is, and compose', whats(mono), [
  'pnpm install (pnpm-lock.yaml)', 'prisma generate in packages/db', 'Playwright browsers for apps/web',
  `Docker registry mirror ${REGISTRY_MIRROR}`, 'docker compose pull (docker-compose.yml)']);
const monoSteps = stepsOf(detect(mono));
t('AC1 prisma generate runs through the package manager in its folder', monoSteps[1].cmd, "cd 'packages/db' && pnpm exec prisma generate");
t('AC1 the Playwright step installs chromium with its deps', monoSteps[2].cmd, "cd 'apps/web' && pnpm exec playwright install --with-deps chromium");
t('AC1 the registry mirror is mirror.gcr.io in daemon.json', monoSteps[3].cmd.includes('mirror.gcr.io') && monoSteps[3].cmd.includes('/etc/docker/daemon.json'), true);

// ---- the script runs ------------------------------------------------------------------------------
const monoScript = setupScript(mono, 'acme/mono');
r = spawnSync('bash', ['-n', '-c', monoScript], { encoding: 'utf8' });
t('AC1 the generated script is valid bash', [r.status, r.stderr], [0, '']);
t('AC1 the checkout is found by searching for its origin, not assumed', monoScript.includes('desk_find_checkout') && monoScript.includes('remote get-url origin') && !monoScript.includes('CLAUDE_PROJECT_DIR'), true);
const joined = `${monoScript}\n${repoBlock('acme/other', [{ what: 'say hi', cmd: 'echo hi' }])}\n`;
r = spawnSync('bash', ['-n', '-c', joined], { encoding: 'utf8' });
t('AC2 two repos\' blocks joined under their guards are valid bash', [r.status, joined.split('# ---- desk: ').length - 1], [0, 2]);
// The checkout search is stubbed: once to find a folder, where a failing step does not stop the
// script, and once to find nothing, where the block skips without running a step.
const fake = repoBlock('nobody-owns/this-repo-xyz', [{ what: 'never', cmd: 'exit 1' }]);
const stub = (body) => fake.replace(/desk_find_checkout\(\) \{[\s\S]*?\n\}/, `desk_find_checkout() { ${body} }`);
const failing = stub('echo /tmp;').replace("desk_step 'never' 'exit 1'", "desk_step 'never' 'exit 1'\n  desk_step 'after' 'echo went-on'");
r = spawnSync('bash', ['-c', failing], { encoding: 'utf8' });
t('AC1 a failing step is named and the script goes on', [r.status, r.stderr.includes('FAILED: never'), r.stdout.includes('went-on')], [0, true, true]);
// The setup lines print before Claude starts, so the block also copies them to SETUP_LOG in the checkout.
{
  const co = join(S, 'logged-checkout'); mkdirSync(join(co, '.git'), { recursive: true });
  const logged = stub(`echo ${co};`).replace("desk_step 'never' 'exit 1'", "desk_step 'never' 'exit 1'\n  desk_step 'after' 'echo went-on'");
  r = spawnSync('bash', ['-c', `${logged}\nsleep 0.3`], { encoding: 'utf8' });
  const log = readFileSync(join(co, SETUP_LOG), 'utf8').trim().split('\n');
  t('cloud-smoke AC1 the block writes its "desk setup:" lines, a failure included, to the checkout\'s setup log and nothing else',
    [r.status, log.includes(`desk setup: nobody-owns/this-repo-xyz in ${co}`), log.some((l) => l.startsWith('desk setup: FAILED: never')), log.includes('went-on'), r.stdout.includes('went-on')], [0, true, true, false, true]);
  r = spawnSync('bash', ['-c', `${logged}\nsleep 0.3`], { encoding: 'utf8' });
  t('cloud-smoke AC1 a re-run starts the log afresh', readFileSync(join(co, SETUP_LOG), 'utf8').trim().split('\n').filter((l) => l.includes(' in ')).length, 1);
  r = spawnSync('bash', ['-c', stub('echo /tmp;')], { encoding: 'utf8' });
  t('cloud-smoke AC1 a folder with no .git still runs its steps and writes no log', [r.status, r.stderr.includes('FAILED: never'), r.stderr.includes('No such file')], [0, true, false]);
}
r = spawnSync('bash', ['-c', stub('true;')], { encoding: 'utf8' });
t('AC1 a block with no checkout of its repo skips, says so, and exits 0',
  [r.status, r.stdout.trim(), r.stderr], [0, 'desk setup: no checkout of nobody-owns/this-repo-xyz in this container, skipped', '']);

// ---- cloud self-review (issue-1857) ------------------------------------------------------------------
const off = reviewCheck('acme/web', null);
t('issue-1857 AC1 a repo with no settings file: off, says cloud PRs need a local review try, and offers the file',
  [off.on, off.lines[0], off.lines[1], off.lines[2].startsWith('SETTINGS ')],
  [false, "OFF cloud self-review is off: acme/web's .claude/settings.json doesn't enable desk@desk-skills (it has no .claude/settings.json)", 'NEED until it does, every cloud PR in it needs a local review try', true]);
const offered = JSON.parse(JSON.parse(off.lines[2].slice('SETTINGS '.length)));
t('issue-1857 AC1 AC2 the offer is the extraKnownMarketplaces source at the container path and the enabledPlugins entry', offered,
  { extraKnownMarketplaces: { 'desk-skills': { source: { source: 'directory', path: '/opt/desk-skills-marketplace' } } }, enabledPlugins: { 'desk@desk-skills': true } });
t('issue-1857 AC1 a file that has it off is off, with no "no file" note', reviewCheck('acme/web', '{"enabledPlugins":{}}').lines[0].endsWith('enable desk@desk-skills'), true);
t('issue-1857 AC1 a file that enables it: on, no offer', [reviewCheck('acme/web', JSON.stringify(offered)).on, reviewCheck('acme/web', JSON.stringify(offered)).lines.length], [true, 1]);
const pending = reviewCheck('acme/web', null, 'https://github.com/acme/web/pull/7');
t('issue-1857 AC1 with an earlier offer\'s PR still open: named, and not offered again', [pending.on, pending.open, pending.lines.length, pending.lines[2], pending.lines.some((l) => l.startsWith('SETTINGS '))],
  [false, 'https://github.com/acme/web/pull/7', 3, 'OPEN https://github.com/acme/web/pull/7 enables it and is not merged yet: self-review starts once it merges, so it is not offered again', false]);
t('issue-1857 AC1 an empty PR lookup is no open PR: the offer stands', [reviewCheck('acme/web', null, '').open, reviewCheck('acme/web', null, '').lines[2].startsWith('SETTINGS ')], [null, true]);
const rb = reviewBlock();
r = spawnSync('bash', ['-n', '-c', rb], { encoding: 'utf8' });
t('issue-1857 AC2 the setup script builds the plugin at that path, from the public repo, as valid bash',
  [r.status, rb.includes("plugin-build.mjs\" '/opt/desk-skills-marketplace'"), rb.includes('https://github.com/bigbenjoman/desk-skills.git'), rb.startsWith(guardOpen(REVIEW_GUARD))], [0, true, true, true]);
t('issue-1857 AC2 the block is added only when asked, after the repo\'s', [setupScript(bare, 'acme/bare').includes(rb), setupScript(bare, 'acme/bare', { review: true }).endsWith(`${guardClose('acme/bare')}\n${rb}\n`)], [false, true]);
r = spawnSync('bash', ['-c', rb.replace(/git clone [^|]*\|\|/, 'false ||')], { encoding: 'utf8' });
t('issue-1857 AC2 a clone that fails is said and the script goes on', [r.status, r.stderr.includes('FAILED: could not clone')], [0, true]);
// DS-1372 AC1: with the installed release's commit, the setup builds the plugin from that commit, not the default branch's tip.
{
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const pin = reviewBlock(head);
  t('DS-1372 AC1 a pinned block fetches the installed commit, as valid bash, and clones nothing', [spawnSync('bash', ['-n', '-c', pin]).status, pin.includes(`fetch --quiet --depth 1 'https://github.com/bigbenjoman/desk-skills.git' ${head}`), pin.includes('git clone'), setupScript(bare, 'acme/bare', { review: true, desk: head }).includes(pin)], [0, true, false, true]);
  t('DS-1372 AC1 a commit that is not a full one keeps the default branch\'s tip', [reviewBlock('release-2026-11'), reviewBlock(head.slice(0, 12))].every((b) => b === rb), true);
  const out = join(S, 'ds1372-market');
  const src = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  r = spawnSync('bash', ['-c', pin.replace("'https://github.com/bigbenjoman/desk-skills.git'", `'file://${src}'`).replace("'/opt/desk-skills-marketplace'", `'${out}'`)], { encoding: 'utf8' });
  let v = null; try { v = JSON.parse(readFileSync(join(out, 'desk', '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { /* not built */ }
  t('DS-1372 AC1 AC4 run, the block builds the plugin at the installed commit with plugin-build.mjs', [r.status, v], [0, `0.0.0-${head.slice(0, 12)}`]);
}

// ---- hosts and variable names ----------------------------------------------------------------------
const pk = `pk_test_${Buffer.from('noted-ox-12.clerk.accounts.dev$').toString('base64')}`;
t('AC3 a Clerk publishable key names its frontend host', clerkHost(pk), 'noted-ox-12.clerk.accounts.dev');
const eh = envHosts({
  '.env.example': `DATABASE_URL=postgres://u:p@localhost:5432/db\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${pk}\nCLERK_SECRET_KEY=sk_test_abc\nexport SENTRY_DSN="https://key@o1.ingest.sentry.io/2"\n# COMMENTED=https://nope.example\n`,
  'apps/web/.env.local': 'API_URL=https://api.acme.dev/v1 # prod\nEMPTY=\n',
});
t('AC3 the hosts env values point at, local ones left out', eh.hosts.map((h) => h.host), ['api.acme.dev', 'api.clerk.com', 'noted-ox-12.clerk.accounts.dev', 'o1.ingest.sentry.io']);
const look = envHosts({ '.env': 'A=https://localhost.example.com\nB=http://127.example.com/x\nC=http://127.0.0.1:3000\nD=http://0.0.0.0:80\nE=http://api.local\nF=http://host.docker.internal:5432\nG=http://localhost:3000\n' });
t('AC3 a lookalike of a local name is a real host; true local names are left out', look.hosts.map((h) => h.host), ['127.example.com', 'localhost.example.com']);
t('AC3 each host names the variables that point there', eh.hosts.find((h) => h.host === 'api.clerk.com').vars, ['CLERK_SECRET_KEY']);
t('AC3 every variable name, and no value', [eh.names, JSON.stringify(eh).includes('sk_test_abc'), JSON.stringify(eh).includes('u:p')],
  [['API_URL', 'CLERK_SECRET_KEY', 'DATABASE_URL', 'EMPTY', 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'SENTRY_DSN'], false, false]);
// issue-1904: a quoted value left open on its line runs on until its closing quote, and none of those
// lines is a name: here a dummy PEM key whose body has lines shaped like NAME=, one with an escaped
// quote, and single-quoted and backtick values that open, run on and close.
const pem = '"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC=AKcwggSjAgEAAoIBAQC\n  export FAKE_EXPORT=dGVzdA\nAbCdEfGhIjKlMnOpQrStUvW=\n-----END PRIVATE KEY-----"';
const pemEnv = `# keys\nAPP_URL=https://app.acme.dev\nPRIVATE_KEY=${pem}\nAFTER_KEY=1\nESCAPED="a \\" quote\nINSIDE_ESCAPED=x\nstill open"\nSINGLE='line one\nINSIDE_SINGLE=y\n'\nTICKS=\`one\nINSIDE_TICKS=z\`\nexport LAST="closed on its line"\n`;
const pemNames = ['AFTER_KEY', 'APP_URL', 'ESCAPED', 'LAST', 'PRIVATE_KEY', 'SINGLE', 'TICKS'];
t('issue-1904 AC1 AC2 the names are the assignments\' only, nothing from inside a multi-line quoted value', envHosts({ '.env': pemEnv }).names, pemNames);
t('issue-1904 AC1 a CRLF file reads the same', envHosts({ '.env': pemEnv.replace(/\n/g, '\r\n') }).names, pemNames);
// An escaped single quote or backtick does not close its value either, so the NAME= line after it stays
// the value's.
const escEnv = `SQ='open \\' still open\nLEAK_SQ=1\n'\nBT=\`open \\\` still open\nLEAK_BT=2\n\`\nTAIL=3\n`;
t('issue-1904 AC1 an escaped single quote or backtick leaves its multi-line value open', envHosts({ '.env': escEnv }).names, ['BT', 'SQ', 'TAIL']);
t('issue-1904 AC1 a value\'s hosts are still read',envHosts({ '.env': pemEnv }).hosts, [{ host: 'app.acme.dev', vars: ['APP_URL'] }]);
// AC3: `cloud-env.mjs hosts` in a checkout with that .env: its VARS line lists only the real names.
const pemRepo = repo({ 'package.json': {}, '.env': pemEnv });
spawnSync('git', ['init', '-q'], { cwd: pemRepo });
spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/pem.git'], { cwd: pemRepo });
const pemEnvVars = { ...process.env, HOME: pemRepo };
for (const k of Object.keys(pemEnvVars)) if (k.startsWith('DESK_')) delete pemEnvVars[k];
r = spawnSync(process.execPath, [join(dirname(new URL(import.meta.url).pathname), '../desk/bin/cloud-env.mjs'), 'hosts'], { cwd: pemRepo, encoding: 'utf8', env: pemEnvVars });
const varsLine = r.stdout.split('\n').find((l) => l.startsWith('VARS '));
t('issue-1904 AC3 hosts\' VARS lists only the real names, nothing from inside the key', [r.status, varsLine], [0, `VARS ${pemNames.join(' ')}`]);
t('issue-1904 AC3 no part of the key is printed', /MIIE|AbCd|dGVzdA|FAKE_EXPORT|INSIDE_/.test(r.stdout + r.stderr), false);
// AC1: `cloud-env.mjs names <file>...`, desk-setup's reader of the env files' DB variable names, the same.
r = spawnSync(process.execPath, [join(dirname(new URL(import.meta.url).pathname), '../desk/bin/cloud-env.mjs'), 'names', join(pemRepo, '.env')], { encoding: 'utf8', env: pemEnvVars });
t('issue-1904 AC1 names lists only the real names, one a line, nothing from inside the key', [r.status, r.stdout], [0, `${pemNames.join('\n')}\n`]);

const envRepo = repo({ '.env.example': 'A=1\n', 'apps/web/package.json': {}, 'apps/web/.env.local': 'B=2\n', 'docs/.env': 'C=3\n', 'custom/vars.env': 'D=4\n' });
t('AC3 env files: the row\'s, then the usual names at root and beside a package.json', envFilesOf(envRepo, ['custom/vars.env', 'missing.env']), ['custom/vars.env', '.env.example', 'apps/web/.env.local']);

// ---- the smoke session -----------------------------------------------------------------------------
const checks = smokeChecks({ services: ['postgres :5432'], migrate: ['pnpm db:migrate'], seed: ['none'], dev: ['apps/web: pnpm dev'], unit: ['pnpm test'], e2e: ['pnpm e2e'], signin: ['apps/web: dev@example.test'] },
  [{ tool: 'node', version: '20', from: '.nvmrc' }]);
t('AC5 the smoke checks follow the §4 rows, an unset or none row not asked', checks.map((c) => c.name), ['environment', 'toolchain', 'services', 'migrate', 'dev-server', 'unit-test', 'browser-test']);
t('issue-1909 AC2 the smoke starts the Docker daemon when docker info fails, before the services', checks[2].how.startsWith(`${DOCKER_START} Then start these compose services`), true);
t('AC5 the browser test signs in as the §4 Test sign-in user', checks.at(-1).how.includes('dev@example.test'), true);
const prompt = smokePrompt({ repo: 'acme/mono', base: 'main', branch: 'desk/cloud-smoke-1', checks });
t('AC5 the prompt sends the results to the scratch branch, and only that file', prompt.includes('`desk/cloud-smoke-1`') && prompt.includes(SMOKE_FILE) && prompt.includes('open no pull request'), true);
const asked = checks.map((c) => c.name);
const all = (status) => JSON.stringify({ checks: asked.map((name) => ({ name, status, detail: 'd', ...(name === 'environment' ? { setup: ['desk setup: acme/mono in /home/user/mono'] } : {}) })) });
t('AC5 every check passing passes', smokeVerdict(all('pass'), asked).ok, true);
t('AC5 a fail fails, and is named', (() => { const o = JSON.parse(all('pass')); o.checks[3].status = 'fail'; const v = smokeVerdict(JSON.stringify(o), asked); return [v.ok, v.lines[3]]; })(), [false, 'FAIL migrate (fail) — d']);
t('AC5 any status but pass fails (skip, missing)', [smokeVerdict(all('skip'), asked).ok, smokeVerdict(JSON.stringify({ checks: [{ name: 'environment' }] }), asked).ok], [false, false]);
t('AC5 a check the file lacks fails', smokeVerdict(JSON.stringify({ checks: [] }), ['environment']).lines, ['FAIL environment: the session did not report it']);
t('AC5 a file that is not JSON fails', smokeVerdict('nope', asked).ok, false);
// #1976 AC2: the session reports the permission mode it ran in, read rather than assumed; it gates nothing.
const moded = (mode) => { const o = JSON.parse(all('pass')); if (mode !== undefined) o.mode = mode; return smokeVerdict(JSON.stringify(o), asked); };
t('#1976 AC2 the prompt asks the session for its permission mode', prompt.includes('"mode": "<permission mode>"') && prompt.includes('`auto`, `acceptEdits`'), true);
t('#1976 AC2 a session in Auto reads as auto, and passes', [moded('auto').mode, moded('auto').ok, moded('auto').modeLine.startsWith('ok   permission-mode — auto')], ['auto', true, true]);
t('#1976 AC2 Auto in any case reads as auto', moded(' Auto ').modeLine.startsWith('ok   permission-mode — auto'), true);
t('#1976 AC3 one in another mode is named, the flag called ignored and the dropdown named, and still passes', [moded('acceptEdits').ok, moded('acceptEdits').modeLine], [true, `NOTE permission-mode: the session ran in acceptEdits, not auto, so claude --cloud ignores --permission-mode auto: ${MODE_DROPDOWN}`]);
t('#1976 AC2 one that did not say, or said unknown, is not called ignored', [moded(undefined).mode, moded(undefined).modeLine, moded('unknown').modeLine.includes('ignores')], [null, 'NOTE permission-mode: the session did not say which mode it ran in; its claude.ai/code page shows it', false]);
t('#1976 AC3 the dropdown line names claude.ai/code', MODE_DROPDOWN.includes('mode dropdown') && MODE_DROPDOWN.includes('claude.ai/code'), true);
// issue-1905 AC3: a session that saw no "desk setup:" line ran without the setup script (the Default
// environment), so its environment check fails even where the session called it a pass.
const noSetup = (setup, detail = 'checkout in /home/user/mono') => smokeVerdict(JSON.stringify({ checks: [{ name: 'environment', status: 'pass', detail, ...(setup ? { setup } : {}) }] }), ['environment']);
t('issue-1905 AC3 an environment pass with no "desk setup:" line fails the environment check, not ok', [noSetup([]).ok, noSetup([]).lines], [false, [NO_SETUP_LINE]]);
t('issue-1905 AC3 so is one with no setup list at all, or only other lines in it', [noSetup(null).lines[0], noSetup(['node v22.1.0']).lines[0]], [NO_SETUP_LINE, NO_SETUP_LINE]);
t('issue-1905 AC3 its line names the Default environment and the check to run', NO_SETUP_LINE.startsWith('FAIL environment: no "desk setup:" line') && NO_SETUP_LINE.includes('Default environment') && NO_SETUP_LINE.includes('default-env'), true);
t('issue-1905 AC3 a "desk setup:" line in the list, or in the detail, passes', [noSetup(['desk setup: acme/mono in /x']).ok, noSetup(null, 'desk setup: acme/mono in /x').ok], [true, true]);
t('cloud-smoke AC2 a detail that says it saw no "desk setup:" line is not one', [noSetup(null, "setup script printed no 'desk setup:' lines").lines, noSetup(null, "no 'desk setup:' output was visible").lines], [[NO_SETUP_LINE], [NO_SETUP_LINE]]);
t('cloud-smoke AC3 the environment check reads the setup log and fails on no variable an .env.example alone lists', [checks[0].how.includes(SETUP_LOG), /only an \.env\.example lists/.test(checks[0].how), checks[0].how.includes('says FAILED')], [true, true, true]);
t('issue-1905 AC3 the prompt asks for the setup lines in the environment entry', checks[0].how.includes('`setup` list') && prompt.includes('"setup": ["<each desk setup: line>"]'), true);

// ---- issue-1905 AC2: each cloud login's saved default environment --------------------------------
const loginDir = (name, settings) => { const d = join(S, 'logins', name); mkdirSync(d, { recursive: true }); if (settings != null) writeFileSync(join(d, 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings)); return d; };
const asLogin = (dir, role, who) => ({ role, who, settings: join(dir, 'settings.json'), shell: `CLAUDE_CONFIG_DIR=${dir} claude` });
t('issue-1905 AC2 defaultEnvironmentOf reads remote.defaultEnvironmentId',
  [defaultEnvironmentOf('{"remote":{"defaultEnvironmentId":"env_01abc"}}'), defaultEnvironmentOf('{"remote":{}}'), defaultEnvironmentOf('{"remote":{"defaultEnvironmentId":" "}}'), defaultEnvironmentOf('not json'), defaultEnvironmentOf(null)],
  ['env_01abc', null, null, null, null]);
const saved = loginDir('studia', { model: 'x', remote: { defaultEnvironmentId: 'env_01studia' } });
const unsaved = loginDir('gmail', { model: 'x' });
const noFile = loginDir('fresh', null);
const envCheck = defaultEnvCheck([asLogin(saved, 'Subscription login', 'claude studia'), asLogin(unsaved, 'Subscription login', 'claude gmail'), asLogin(noFile, 'Subscription login', 'claude fresh')]);
t('issue-1905 AC2 a login that saved one is OK, with its id', envCheck.lines[0], 'OK claude studia (Subscription login): cloud sessions start in environment env_01studia');
t('issue-1905 AC2 a login without one is named, saying its cloud sessions run in Default, and how to save one',
  [envCheck.ok, envCheck.lines[1].startsWith('MISSING claude gmail (Subscription login): '), envCheck.lines[1].includes('will run in the Default environment'), envCheck.lines[1].includes(`CLAUDE_CONFIG_DIR=${unsaved} claude\`, then /remote-env`)],
  [false, true, true, true]);
t('issue-1905 AC2 a login with no settings.json is missing too', envCheck.lines[2].startsWith('MISSING claude fresh (Subscription login): '), true);
t('issue-1905 AC2 every login saved: ok', defaultEnvCheck([asLogin(saved, 'Subscription login', 'claude studia')]).ok, true);
const fakeL = { claudeAccount: () => ({ email: null }), signInParts: (l) => ({ shell: `claude-${l.name}` }) };
const sub = { name: 'studia', dir: saved, account: 'a@x.com' };
t('DS-1724 a Subscription lists its login alone: desk starts no cloud session on a second Claude login',
  cloudLoginsOf({ login: sub }, fakeL).map((l) => [l.role, l.who, l.settings, l.shell]),
  [['Subscription login', 'claude studia (a@x.com)', join(saved, 'settings.json'), 'claude-studia']]);
// cloud-smoke.mjs is the smoke's own entry point: in a checkout with no GitHub origin it stops at the
// repo lookup, before any login or cloud start, with runSmoke's message and exit 1.
const noOrigin = repo({ 'README.md': '' });
spawnSync('git', ['init', '-q'], { cwd: noOrigin });
const env = { ...process.env, HOME: noOrigin };
for (const k of Object.keys(env)) if (k.startsWith('DESK_')) delete env[k];
r = spawnSync(process.execPath, [join(dirname(new URL(import.meta.url).pathname), '../desk/bin/cloud-smoke.mjs')], { cwd: noOrigin, encoding: 'utf8', env });
t('AC5 cloud-smoke.mjs runs the smoke (no origin: it says so and exits 1)', [r.status, r.stderr.trim()], [1, 'cloud-env: run this inside the repo (no GitHub origin here)']);

// ---- DS-1220: the smoke and desk-setup's first start open their session in Auto mode ---------------
// A stub claude first on PATH records its arguments and prints the recorded start (or, refusing, the
// mode refusal); the checkout's origin is a local bare repo, so the smoke finds no results branch and,
// at --timeout 0, stops at once.
{
  const FIXC = join(dirname(new URL(import.meta.url).pathname), 'fixtures/cloud');
  const bin = join(S, 'mode-bin');
  mkdirSync(bin, { recursive: true });
  const argsFile = join(S, 'mode-args.txt');
  const stub = (out) => { writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n${out}\n`); chmodSync(join(bin, 'claude'), 0o755); };
  const bare = join(S, 'mode-origin.git');
  spawnSync('git', ['init', '-q', '--bare', bare]);
  const modeRepo = repo({ 'README.md': '' });
  spawnSync('git', ['init', '-q'], { cwd: modeRepo });
  spawnSync('git', ['remote', 'add', 'origin', bare], { cwd: modeRepo });
  // One Claude login, the default ~/.claude, which the repo's Subscription follows.
  const subsFile = join(S, 'mode-subscriptions.md');
  writeFileSync(subsFile, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n');
  mkdirSync(join(modeRepo, '.claude'), { recursive: true });
  const keep = { DESK_REPO_OVERRIDE: 'acme/mode', DESK_SUBSCRIPTION: 'default', DESK_SUBSCRIPTIONS: subsFile };
  const modeEnv = { ...process.env, HOME: modeRepo, PATH: `${bin}:${process.env.PATH}` };
  for (const k of Object.keys(modeEnv)) if (k.startsWith('DESK_') || k === 'CLAUDE_CONFIG_DIR') delete modeEnv[k];
  Object.assign(modeEnv, keep);
  const binDir = join(dirname(new URL(import.meta.url).pathname), '../desk/bin');
  const run = (file, args, qualified = true) => { rmSync(argsFile, { force: true }); const res = spawnSync(process.execPath, [join(binDir, file), ...args], { cwd: modeRepo, encoding: 'utf8', env: qualified ? qualifiedFixtureEnv(modeEnv, join(bin, 'claude')) : modeEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }); let a = []; try { a = readFileSync(argsFile, 'utf8').split('\n').slice(0, -1); } catch { /* not run */ } return { ...res, args: a }; };
  stub(`cat "${join(FIXC, 'created.txt')}"`);
  const heldSmoke = run('cloud-smoke.mjs', ['--timeout', '0'], false);
  t('DS-1856 unqualified smoke stops before the CLI', [heldSmoke.status, heldSmoke.args, heldSmoke.stdout.trim()], [1, [], `FAIL the smoke session did not start: ${HOLD}`]);
  const heldFirst = run('cloud-env.mjs', ['first-start'], false);
  t('DS-1856 unqualified first start stops before the CLI', [heldFirst.status, heldFirst.args, heldFirst.stderr.includes(HOLD)], [1, [], true]);
  const smoke = run('cloud-smoke.mjs', ['--timeout', '0']);
  t('DS-1220 AC2 the smoke session starts with --permission-mode auto', [smoke.args.slice(-2), smoke.stdout.includes('smoke session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj')], [['--permission-mode', 'auto'], true]);
  const first = run('cloud-env.mjs', ['first-start']);
  t('DS-1220 AC3 desk-setup\'s first start passes it too', [first.status, first.args.slice(-2), first.stdout.includes('started: https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj')], [0, ['--permission-mode', 'auto'], true]);
  // DS-1916: from the config row to the start's arguments, for each kind of id and a row that does not parse.
  const rowDir = join(modeRepo, '.config', 'desk', 'repos', 'acme__mode');
  mkdirSync(rowDir, { recursive: true });
  const row = (v) => writeFileSync(join(rowDir, 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/mode\` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Cloud environment | \`none\` | \`${v}\` |\n`);
  row('mode (ccpool_01W)');
  const pool = run('cloud-env.mjs', ['first-start']);
  t('DS-1916 AC2 a ccpool_ id in the row is passed on --environment', [pool.status, pool.args.slice(-6)], [0, ['--model', 'opus', '--environment', 'ccpool_01W', '--permission-mode', 'auto']]);
  t('DS-1916 the first start has its session check the environment it is in', pool.args.some((a) => a.includes(`printenv ${CLOUD_ENV_VAR}`)), true);
  row('mode (env_01M)');
  const loginSettings = join(modeRepo, '.claude', 'settings.json');
  writeFileSync(loginSettings, JSON.stringify({ remote: { defaultEnvironmentId: 'env_01M' } }));
  t('DS-1916 AC1 the saved env_ id in the row starts with no --environment and on Opus', run('cloud-env.mjs', ['first-start']).args.slice(-4), ['--model', 'opus', '--permission-mode', 'auto']);
  const checked = run('cloud-smoke.mjs', ['--timeout', '0']);
  t('DS-1916 the smoke has its session check the environment before anything it runs there, and says what a stop means',
    [checked.args[1].startsWith('Before anything else, check you are in the `mode` cloud environment'), checked.stdout.includes('if it ends "wrong cloud environment"')], [true, true]);
  rmSync(loginSettings);
  row('mode (staging)');
  const badRow = run('cloud-env.mjs', ['first-start']);
  const badSmoke = run('cloud-smoke.mjs', ['--timeout', '0']);
  t('DS-1916 a row that does not parse starts nothing, rather than a session in the login\'s own default', [badRow.status, badRow.args, badSmoke.status, badSmoke.args], [1, [], 1, []]);
  rmSync(rowDir, { recursive: true });
  stub(`cat "${join(FIXC, 'mode-refused.txt')}" >&2\nexit 1`);
  const smokeNo = run('cloud-smoke.mjs', ['--timeout', '0']);
  t('DS-1220 AC4 a smoke the CLI refuses the mode on fails naming the flag', [smokeNo.status, smokeNo.stdout.trim()], [1, "FAIL the smoke session did not start: claude --cloud refused --permission-mode auto: error: unknown option '--permission-mode' (exit 1)"]);
  const firstNo = run('cloud-env.mjs', ['first-start']);
  t('DS-1220 AC4 so does the first start, saying to update Claude Code rather than run it without the mode', [firstNo.status, firstNo.stdout.includes("refused --permission-mode auto: error: unknown option '--permission-mode'"), firstNo.stdout.includes('claude update'), firstNo.stdout.includes('run it in your own terminal')], [1, true, true, false]);
}

// ---- config §3b "Cloud environment" in `hosts`: its setup script and variable names ---------------
const fileNames = envHosts({ '.env': '# c\nDATABASE_URL=postgres://secret@db.example.com/x\nexport CLERK_SECRET_KEY="sk_live_x"\nNOT A VAR\n' }).names;
const proposed = cloudEnvVars({ names: fileNames, env: parseCloudEnv('widgets: db browser'), dbVars: ['DATABASE_URL', 'DIRECT_URL'] });
t('issue-1550 AC5 the environment\'s name is the one value desk writes', proposed.set, `${CLOUD_ENV_VAR}=widgets`);
t('issue-1550 AC5 the names are the env files\' with §4 Database URL variable\'s added, sorted', proposed.names, ['CLERK_SECRET_KEY', 'DATABASE_URL', 'DIRECT_URL']);
t('issue-1550 AC5 no value from an env file is ever proposed', /secret|sk_live/.test(JSON.stringify(proposed)), false);
t('issue-1550 AC5 without db, the database variables are not added', cloudEnvVars({ names: [], env: parseCloudEnv('w: browser'), dbVars: ['DATABASE_URL'] }), { names: [], set: `${CLOUD_ENV_VAR}=w` });
t('issue-1550 AC3 with the row unset, hosts lists the env files\' names as before', cloudEnvVars({ names: ['B', 'A', CLOUD_ENV_VAR], env: null, dbVars: ['DATABASE_URL'] }), { names: ['A', 'B'], set: null });

// ---- DS-1444: --model and --effort, and the probe -------------------------------------------------
{
  const FIX = join(dirname(new URL(import.meta.url).pathname), 'fixtures', 'cloud');
  const fake = (name, body) => { const dir = join(S, name); mkdirSync(dir); const p = join(dir, 'claude'); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p; };
  const asked = [['--model', 'opus'], ['--effort', 'high']];
  const argvFile = join(S, 'ds1444-argv.txt');
  const refusing = (flag) => fake(`claude-no${flag}`, `for a in "$@"; do [ "$a" = ${flag} ] && { echo "error: unknown option '${flag}'" >&2; exit 1; }; done\nshift 2\nprintf '%s|' "$@" > "${argvFile}"\ncat "${join(FIX, 'created.txt')}"`);
  const start = (claude) => {
    rmSync(argvFile, { force: true });
    const options = { claude, name: 'x-desk-cloud-smoke', mode: 'auto', flags: asked, timeout: 30_000 };
    const held = startCloud('smoke', options);
    t('DS-1856 unqualified cloud start refuses before running the CLI', [held.error, (() => { try { readFileSync(argvFile); return true; } catch { return false; } })()], [HOLD, false]);
    const code = `import { startCloud } from ${JSON.stringify(new URL('../desk/bin/cloud-worker.mjs', import.meta.url).href)}; console.log(JSON.stringify(startCloud('smoke', ${JSON.stringify(options)})));`;
    const env = qualifiedFixtureEnv({ ...process.env, PATH: `${dirname(claude)}:${process.env.PATH}` }, claude);
    const got = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 60_000 }));
    let argv = null; try { argv = readFileSync(argvFile, 'utf8'); } catch { /* not started */ }
    return { got, argv, flags: flagResults(asked, got) };
  };
  const all = start(fake('claude-takes-all', `shift 2\nprintf '%s|' "$@" > "${argvFile}"\ncat "${join(FIX, 'created.txt')}"`));
  t('DS-1444 AC1 a session that takes both flags starts with them, then the mode', all.argv, '--name|x-desk-cloud-smoke|--model|opus|--effort|high|--permission-mode|auto|');
  t('DS-1444 AC1 both are recorded as accepted', all.flags.map((f) => [f.flag, f.value, f.accepted, f.message]), [['--model', 'opus', true, null], ['--effort', 'high', true, null]]);
  const noEffort = start(refusing('--effort'));
  t('DS-1444 AC2 a refused --effort starts again without it, keeping the model and the mode', [noEffort.got.session, noEffort.argv, noEffort.got.modeRefused], ['session_01Vy49H7Z4T3CSgAhSxsuhqj', '--name|x-desk-cloud-smoke|--model|opus|--permission-mode|auto|', undefined]);
  t('DS-1444 AC2 --effort is recorded as refused with the CLI\'s message, --model as accepted', noEffort.flags.map((f) => [f.flag, f.accepted, f.accepted || f.message.includes("error: unknown option '--effort'")]), [['--model', true, true], ['--effort', false, true]]);
  const noModel = start(refusing('--model'));
  t('DS-1444 AC1 a refused --model is recorded as refused and the session starts with --effort', [noModel.argv, noModel.flags.map((f) => f.accepted)], ['--name|x-desk-cloud-smoke|--effort|high|--permission-mode|auto|', [false, true]]);
  const vague = start(fake('claude-vague', `for a in "$@"; do [ "$a" = --effort ] && { echo 'Error: bad request' >&2; exit 1; }; done\nshift 2\nprintf '%s|' "$@" > "${argvFile}"\ncat "${join(FIX, 'created.txt')}"`));
  t('DS-1220 DS-1444 AC2 a refusal naming no flag drops them all but never the mode, and records each', [vague.argv, vague.flags.map((f) => f.accepted), vague.got.modeRefused], ['--name|x-desk-cloud-smoke|--permission-mode|auto|', [false, false], undefined]);
  t('DS-1444 AC1 a flag not asked is not passed or reported', flagResults([['--model', null], ['--effort', 'low']], {}).map((f) => f.flag), ['--effort']);

  const ref = `${USAGE_REF_PREFIX}smoke-1`;
  const p = smokePrompt({ repo: 'acme/mono', base: 'main', branch: 'desk/cloud-smoke-1', checks, ref });
  t('DS-1444 AC3 AC4 the prompt asks for the probe before the checks, names the ref and asks for the model', [p.indexOf('run this probe') < p.indexOf('1. `environment`'), p.includes(`git push origin <that commit>:${ref}`), p.includes('"model": "<model id>"'), p.includes('Never write a variable\'s value'), p.includes(`Push nothing else but the probe's ${ref}`)], [true, true, true, true, true]);
  t('DS-1444 a prompt with no ref asks for no probe', smokePrompt({ repo: 'a/b', base: 'main', branch: 'b', checks }).includes('probe'), false);
  const sha = 'a'.repeat(40);
  const probe = readProbe(JSON.stringify({ model: 'claude-opus-5-5', probe: { env: ['PATH', 'HOME=/root', 'SECRET_TOKEN=sk-live-123', 'bad name', 'PATH'], claude_home: { exists: true, settings: ['settings.json', 'settings.local.json'] }, usage_windows: ['seven_day', 'five_hour'], ref: { sha, pushed: true } }, checks: [] }));
  t('DS-1444 AC3 the probe keeps variable names only, never a value', [probe.env, JSON.stringify(probe).includes('sk-live') || JSON.stringify(probe).includes('/root')], [['HOME', 'PATH', 'SECRET_TOKEN'], false]);
  t('DS-1444 AC3 it keeps ~/.claude, its settings files, every usage window key and the model', [probe.claude_home, probe.usage_windows, probe.model, probe.ref], [{ exists: true, settings: ['settings.json', 'settings.local.json'] }, ['five_hour', 'seven_day'], 'claude-opus-5-5', { sha, pushed: true, detail: null }]);
  t('DS-1444 AC3 results with no probe read as nothing reported', readProbe('nope'), { model: null, env: [], claude_home: { exists: false, settings: [] }, usage_windows: [], usage_detail: null, ref: { sha: null, pushed: false, detail: null } });
  const lines = probeLines({ flags: noEffort.flags, probe });
  t('DS-1444 AC1 AC2 AC3 the lines: model accepted with the model run on, effort refused with the message, the probe', [lines[0], lines[1].startsWith("NOTE --effort high: claude --cloud refused it, so the session started without it: error: unknown option '--effort'"), lines.slice(2, 5)],
    ['ok   --model opus: claude --cloud accepted it; the session reports running on claude-opus-5-5', true, ['PROBE env: 3 variable names: HOME PATH SECRET_TOKEN', 'PROBE ~/.claude: present, settings files: settings.json settings.local.json', 'PROBE usage windows: five_hour seven_day']]);

  // A scratch origin the probe ref is pushed to, and a stub gh: `run list` lists one run for the ref's commit.
  const origin = join(S, 'ds1444-origin.git');
  const work = join(S, 'ds1444-work');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } }).trim();
  mkdirSync(work, { recursive: true });
  g(S, 'init', '-q', '--bare', origin);
  g(work, 'init', '-q');
  g(work, 'remote', 'add', 'origin', origin);
  g(work, 'commit', '-q', '--allow-empty', '-m', 'base');
  // The commit the prompt has the session make: the hook's shape, so a push of it starts what the hook's would.
  t('DS-2098 AC4 the probe pushes a branch, the usage hook\'s kind', [USAGE_REF_PREFIX, p.includes(`\`${PROBE_COMMIT}\``)], ['refs/heads/desk-usage/', true]);
  const commit = execFileSync('bash', ['-c', PROBE_COMMIT], { cwd: work, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } }).trim();
  t('DS-2098 AC4 its commit has no parent and holds the payload file alone', [g(work, 'rev-list', '--count', commit), g(work, 'ls-tree', '-r', '--name-only', commit)], ['1', 'usage.bin']);
  const ghBin = join(S, 'ds1444-bin');
  mkdirSync(ghBin, { recursive: true });
  const ghLog = join(S, 'ds1444-gh.txt');
  writeFileSync(join(ghBin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${ghLog}"\ncase "$1 $2" in\n  "run list") echo '[{"workflowName":"CI","event":"push","url":"https://github.com/acme/mono/actions/runs/9"}]' ;;\n  *) echo '[]' ;;\nesac\n`);
  chmodSync(join(ghBin, 'gh'), 0o755);
  const ghEnv = { ...process.env, PATH: `${ghBin}:${process.env.PATH}` };
  g(work, 'push', '-q', 'origin', `${commit}:${ref}`);
  const checked = usageRefCheck({ repo: 'acme/mono', ref, sha: commit, cwd: work, env: ghEnv });
  t('DS-1444 AC4 a workflow run for the ref\'s commit is recorded as started', [checked.started, checked.runs, checked.deployments], [true, [{ workflow: 'CI', event: 'push', url: 'https://github.com/acme/mono/actions/runs/9' }], []]);
  t('DS-1444 AC4 the runs are read for the ref\'s commit', readFileSync(ghLog, 'utf8').includes(`run list --repo acme/mono --commit ${commit}`), true);
  t('DS-1444 AC4 and the ref is deleted from origin', [checked.deleted, g(work, 'ls-remote', 'origin', ref)], [true, '']);
  t('DS-1444 AC4 its line names the run, and another says the ref was deleted', probeLines({ probe, ref: checked }).slice(-2), [`NOTE ${ref}: it started 1 workflow run(s) and 0 deployment(s): https://github.com/acme/mono/actions/runs/9`, `ok   ${ref} deleted from origin`]);
  writeFileSync(join(ghBin, 'gh'), '#!/bin/sh\necho \'[]\'\n');
  g(work, 'push', '-q', 'origin', `${commit}:${ref}`);
  const quiet = usageRefCheck({ repo: 'acme/mono', ref, sha: commit, cwd: work, env: ghEnv });
  t('DS-1444 AC4 a ref that started nothing says so', [quiet.started, probeLines({ probe, ref: quiet }).at(-2)], [false, `ok   ${ref}: it started no workflow run or deployment`]);
  // AC5: an origin that refuses the delete.
  g(work, 'push', '-q', 'origin', `${commit}:${ref}`);
  writeFileSync(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "deletes are not allowed here" >&2\nexit 1\n');
  chmodSync(join(origin, 'hooks', 'pre-receive'), 0o755);
  const stuck = usageRefCheck({ repo: 'acme/mono', ref, sha: commit, cwd: work, env: ghEnv });
  t('DS-1444 AC5 a ref that cannot be deleted is recorded so, naming it and how to delete it', [stuck.deleted, !!stuck.delete_error, stuck.delete_with, g(work, 'ls-remote', 'origin', ref).endsWith(ref)], [false, true, `git push origin --delete ${ref}`, true]);
  t('DS-1444 AC5 and the smoke\'s line names the ref to delete', probeLines({ probe, ref: stuck }).at(-1).startsWith(`NOTE ${ref} could not be deleted (`) && probeLines({ probe, ref: stuck }).at(-1).endsWith(`delete it with \`git push origin --delete ${ref}\``), true);
  t('DS-1444 AC4 a session that pushed no ref is said, and nothing is deleted', probeLines({ probe: readProbe(JSON.stringify({ probe: { ref: { pushed: false, detail: 'remote: Permission denied' } } })) }).at(-1), `NOTE ${USAGE_REF_PREFIX}: the session pushed no probe ref (remote: Permission denied)`);
  // AC5: an origin that cannot be read, as when the smoke times out offline: the ref is still named to delete.
  g(work, 'remote', 'set-url', 'origin', join(S, 'ds1444-no-such-origin.git'));
  const unread = usageRefCheck({ repo: 'acme/mono', ref, cwd: work, env: ghEnv });
  t('DS-1444 AC5 an unreadable origin is shown, not dropped, even where the session said nothing was pushed', [unread.on_origin, unread.deleted, shownRef(unread) === unread, shownRef(quiet), shownRef({ on_origin: false, deleted: null }, false)], [false, false, true, quiet, null]);
  t('DS-1444 AC5 and its line names the ref to delete', probeLines({ ref: shownRef(unread) }).at(-1), `NOTE ${ref} could not be deleted (could not read origin to see whether the ref is there): delete it with \`git push origin --delete ${ref}\``);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
