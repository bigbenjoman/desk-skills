#!/usr/bin/env node
// The cloud environment a repo at Worker location `cloud` runs in, set up and smoke-tested before the
// row turns to `cloud` (desk-setup's *Cloud environment* step). claude.ai has no API to create or edit
// an environment, so this writes and prints what the person pastes, and checks what they made:
//   cloud-env.mjs script [--write]   the repo's setup script, from what the checkout holds, with the cloud
//                                    usage hook keyed to this computer's installer key (made on first use,
//                                    cloud-worker.mjs ensureUsageKey); --write also writes it to
//                                    cloud-setup.sh in the repo config's folder
//   cloud-env.mjs hosts              the hosts the repo's env files point at, and the variable names
//                                    (never values) the dev server and tests read, with §4 Database URL
//                                    variable's where config §3b "Cloud environment" provides `db`, and
//                                    the one value desk writes, DESK_CLOUD_ENV, where that row is set
//   cloud-env.mjs names <file>...    the variable names (never values) the env files assign, sorted, one
//                                    a line; a multi-line quoted value's lines are its own, not names
//   cloud-env.mjs default-env        whether each login desk starts cloud sessions on (the Subscription
//                                    login) saved a default environment with
//                                    /remote-env, and its id, which config §3b "Cloud environment" records; exit 1
//                                    naming any that did not
//   cloud-env.mjs first-start        the first `claude --cloud` start, under the repo's Subscription login, in the
//                                    environment config §3b "Cloud environment" names
//   cloud-env.mjs review [--pr]      whether the default branch's committed .claude/settings.json enables
//                                    the desk plugin, so cloud sessions self-review; --pr opens a PR that
//                                    enables it, on a branch of its own, never pushing the default branch
//   cloud-env.mjs smoke [--timeout <minutes>] [--model <model>] [--effort <level>]
//                                    the cloud smoke, also `node ~/.claude/desk/bin/cloud-smoke.mjs`: a
//                                    smoke session under that login, its results read from a scratch
//                                    branch that is then deleted; exit 0 only when every check passed.
//                                    It also reports whether the session took --model and --effort, and
//                                    its probe: variable names, ~/.claude, usage windows, and whether a
//                                    desk-usage/ branch push started any automation. The result is kept as
//                                    JSON in the repo's state folder
//
// Each desk repo has a claude.ai/code environment of its own, holding only its variables, and every
// session desk starts for it runs in that environment, the id config §3b "Cloud environment" names
// (cloud-worker.mjs environmentArgs): one environment shared by several repos let each repo's sessions read
// the others' secrets. So the script holds this repo's block alone, between guard lines. A block finds its
// checkout by searching for a clone whose origin names the repo: the setup script does not run in the
// checkout, and CLAUDE_PROJECT_DIR does not point at it. Toolchains are installed directly (n, the bun
// installer, uv), not through mise, which did not install the pins in the container. Each step is
// written only where its marker is in the repo, so a repo with none gets a no-op block. A step that
// fails says so and the script goes on: a failing setup script stops the session from starting at all,
// and the smoke session names what is missing.
import { NO_FILE_MENTIONS } from './claude-policy.mjs';
import { claudeHold } from './worker-policy.mjs';
import { rowOrUnset } from './config-schema.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { HOOK_PATH, KEYS_DIR, PAYLOAD_FILE, USAGE_REF_ROOT } from './cloud-usage-hook.mjs';
import { lockfileManager } from './test-scope.mjs';
import { CLOUD_ENV_VAR, CLOUD_MARKETPLACE_DIR, DESK_SOURCE_REPO, DOCKER_START, CLOUD_REVIEW_PLUGIN, defaultEnvironmentOf, deskReviewEnabled, deskReviewSettings, selfReviewOff } from './cloud-worker.mjs';

export const REGISTRY_MIRROR = 'https://mirror.gcr.io';
export const SMOKE_FILE = '.desk-cloud-smoke.json';
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'vendor', '.venv', 'venv', 'coverage']);
const COMPOSE = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const ENV_FILES = ['.env.example', '.env.sample', '.env.template', '.env.local.example', '.env', '.env.local', '.env.development', '.env.development.local', '.env.test'];

const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { const s = readText(p); if (s == null) return null; try { return JSON.parse(s); } catch { return null; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// The directories under `root` to `depth` levels, root first, skipping dependency and build folders.
function dirsOf(root, depth = 3) {
  const out = ['.'];
  const walk = (rel, d) => {
    if (d >= depth) return;
    let names = [];
    try { names = readdirSync(join(root, rel)).sort(); } catch { return; }
    for (const n of names) {
      if (SKIP_DIRS.has(n) || n.startsWith('.')) continue;
      const r = rel === '.' ? n : `${rel}/${n}`;
      if (isDir(join(root, r))) { out.push(r); walk(r, d + 1); }
    }
  };
  walk('.', 0);
  return out;
}

// A version out of a pin: `v20.11.0` -> 20.11.0, `>=20.10 <22` -> 20.10, `lts/iron` -> null.
export function versionOf(s) {
  const m = /(\d+(?:\.\d+){0,2})/.exec(String(s ?? ''));
  return m ? m[1] : null;
}

// What the setup script installs for the checkout at `root`:
//   { toolchain: [{ tool, version, from }], other: [{ tool, version, from }] (pins it does not install),
//     pm: { name, lock, install, exec } | null,
//     python: [{ dir, lock, install }], prisma: [dir], playwright: [dir], compose: [file] }
export function detect(root) {
  const dirs = dirsOf(root);
  const pkgs = dirs.map((d) => ({ dir: d, pkg: readJson(join(root, d, 'package.json')) })).filter((p) => p.pkg);
  const rootPkg = readJson(join(root, 'package.json'));
  const toolchain = [];
  const other = [];
  const pin = (tool, version, from) => { if (version && !toolchain.some((t) => t.tool === tool)) toolchain.push({ tool, version, from }); };

  // .tool-versions first, then the single-tool files, then package.json. A pin for any other tool
  // (go, ruby, terraform …) is kept in `other`: the script names it as not installed, and the smoke
  // checks it, rather than dropping it.
  for (const line of (readText(join(root, '.tool-versions')) ?? '').split('\n')) {
    const [name, ver] = line.replace(/#.*/, '').trim().split(/\s+/);
    if (!name) continue;
    const tool = { nodejs: 'node', node: 'node', bun: 'bun', python: 'python' }[name];
    if (tool) pin(tool, versionOf(ver), '.tool-versions');
    else if (!other.some((t) => t.tool === name)) other.push({ tool: name, version: ver ?? '', from: '.tool-versions' });
  }
  for (const f of ['.nvmrc', '.node-version']) pin('node', versionOf(readText(join(root, f))), f);
  pin('python', versionOf(readText(join(root, '.python-version'))), '.python-version');
  pin('node', versionOf(rootPkg?.engines?.node), 'package.json engines');
  pin('bun', versionOf(rootPkg?.engines?.bun), 'package.json engines');
  const [pmName, pmVer] = String(rootPkg?.packageManager ?? '').split('@');
  if (pmName === 'bun') pin('bun', versionOf(pmVer), 'package.json packageManager');

  // The package manager, from the root lockfile (test-scope.mjs owns which lockfile wins).
  const corepack = rootPkg?.packageManager ? `corepack enable && corepack prepare ${rootPkg.packageManager} --activate && ` : 'corepack enable && ';
  const classic = !pmVer || pmName !== 'yarn' || /^1\./.test(pmVer);
  const how = {
    pnpm: { install: `${corepack}pnpm install --frozen-lockfile`, exec: 'pnpm exec' },
    bun: { install: 'bun install --frozen-lockfile', exec: 'bunx' },
    yarn: { install: `${corepack}yarn install ${classic ? '--frozen-lockfile' : '--immutable'}`, exec: 'yarn' },
    npm: { install: 'npm ci', exec: 'npx' },
  };
  const found = lockfileManager(root);
  const pm = found ? { ...found, ...how[found.name] } : null;
  if (pm?.name === 'bun' && !toolchain.some((t) => t.tool === 'bun')) pin('bun', 'latest', pm.lock);

  // Python projects, wherever their lockfile is.
  const python = [];
  for (const d of dirs) {
    const at = (f) => existsSync(join(root, d, f));
    if (at('uv.lock')) python.push({ dir: d, lock: 'uv.lock', install: 'uv sync --frozen' });
    else if (at('poetry.lock')) python.push({ dir: d, lock: 'poetry.lock', install: 'pip install --quiet poetry && poetry install --no-interaction' });
    else if (at('Pipfile.lock')) python.push({ dir: d, lock: 'Pipfile.lock', install: 'pip install --quiet pipenv && pipenv sync --dev' });
  }

  const deps = (p) => ({ ...p.dependencies, ...p.devDependencies });
  const prisma = pkgs.filter((p) => 'prisma' in deps(p.pkg) || '@prisma/client' in deps(p.pkg)).map((p) => p.dir);
  const playwright = pkgs.filter((p) => '@playwright/test' in deps(p.pkg) || 'playwright' in deps(p.pkg)).map((p) => p.dir);
  const compose = dirs.filter((d) => d.split('/').length <= 2 || d === '.')
    .flatMap((d) => COMPOSE.filter((f) => existsSync(join(root, d, f))).map((f) => (d === '.' ? f : `${d}/${f}`)));
  return { toolchain, other, pm, python, prisma, playwright, compose };
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const inDir = (dir, cmd) => (dir === '.' ? cmd : `cd ${q(dir)} && ${cmd}`);

// The install commands for one pin, each a shell string.
function installOf({ tool, version }) {
  if (tool === 'node') {
    // A later session's PATH can find an image's node before n's, so every copy on PATH is linked to the pin.
    const pinned = `v${version}|v${version}.*`;
    return [
      'nbin="${N_PREFIX:-/usr/local}/bin"',
      `case "$(node -v 2>/dev/null)" in ${pinned}) echo "node $(node -v) already here" ;; *) { npm install -g n >/dev/null && n ${q(version)}; } || exit 1 ;; esac`,
      `case "$("$nbin/node" -v 2>/dev/null)" in ${pinned})`,
      '  for t in node npm npx corepack; do',
      '    [ -e "$nbin/$t" ] || continue',
      '    type -ap "$t" | while IFS= read -r b; do [ "$b" -ef "$nbin/$t" ] || ln -sf "$nbin/$t" "$b"; done',
      '  done',
      `  grep -qs '# desk: pinned node' ~/.bashrc || printf 'export PATH="%s:$PATH" # desk: pinned node\\n' "$nbin" >> ~/.bashrc ;;`,
      'esac',
      'hash -r',
      `case "$(node -v 2>/dev/null)" in ${pinned}) echo "node $(node -v) is first on PATH at $(command -v node)" ;; *) echo "node on PATH is $(node -v 2>/dev/null) at $(command -v node), not ${version}" >&2; exit 1 ;; esac`,
    ].join('\n');
  }
  if (tool === 'bun') {
    const tag = version === 'latest' ? '' : ` -s ${q(`bun-v${version}`)}`;
    return `curl -fsSL https://bun.sh/install | bash${tag} && ln -sf "$HOME/.bun/bin/bun" /usr/local/bin/bun && ln -sf "$HOME/.bun/bin/bun" /usr/local/bin/bunx`;
  }
  return `{ command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh; } && uv python install ${q(version)} && ln -sf "$(uv python find ${q(version)})" /usr/local/bin/python3`;
}

// The steps for what detect() found, in the order they run: [{ what, cmd }].
export function stepsOf(d) {
  const steps = d.toolchain.map((t) => ({ what: `${t.tool} ${t.version} (${t.from})`, cmd: installOf(t) }));
  for (const t of d.other ?? []) {
    steps.push({ what: `${t.tool} ${t.version} (${t.from}): not installed`, cmd: `echo ${q(`desk setup: ${t.tool} ${t.version} is pinned in ${t.from} but not installed: desk installs node, bun and python pins only. Add an install for it above this repo's block.`)} >&2` });
  }
  if (d.python.length && !d.toolchain.some((t) => t.tool === 'python')) {
    steps.push({ what: 'uv', cmd: 'command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh' });
  }
  if (d.pm) steps.push({ what: `${d.pm.name} install (${d.pm.lock})`, cmd: d.pm.install });
  for (const p of d.python) steps.push({ what: `python install (${p.dir === '.' ? '' : `${p.dir}/`}${p.lock})`, cmd: inDir(p.dir, p.install) });
  const exec = d.pm?.exec ?? 'npx';
  for (const dir of d.prisma) steps.push({ what: `prisma generate${dir === '.' ? '' : ` in ${dir}`}`, cmd: inDir(dir, `${exec} prisma generate`) });
  for (const dir of d.playwright) steps.push({ what: `Playwright browsers${dir === '.' ? '' : ` for ${dir}`}`, cmd: inDir(dir, `${exec} playwright install --with-deps chromium`) });
  if (d.compose.length) {
    steps.push({ what: `Docker registry mirror ${REGISTRY_MIRROR}`, cmd: dockerMirror() });
    for (const f of d.compose) steps.push({ what: `docker compose pull (${f})`, cmd: `docker compose -f ${q(f)} pull` });
  }
  return steps;
}

// Points dockerd at the registry mirror, so pulls from the shared egress are not refused with 429 by
// Docker Hub's anonymous limit, and restarts it once the mirror is new.
function dockerMirror() {
  return [
    'command -v docker >/dev/null || { echo "docker is not installed in this container"; exit 1; }',
    'mkdir -p /etc/docker',
    `if ! grep -qs ${q(REGISTRY_MIRROR)} /etc/docker/daemon.json; then`,
    `  if [ -s /etc/docker/daemon.json ]; then python3 -c 'import json,sys; p="/etc/docker/daemon.json"; d=json.load(open(p)); d.setdefault("registry-mirrors",[]).append(sys.argv[1]); json.dump(d,open(p,"w"),indent=2)' ${q(REGISTRY_MIRROR)}`,
    `  else printf '{"registry-mirrors": ["%s"]}\\n' ${q(REGISTRY_MIRROR)} > /etc/docker/daemon.json; fi`,
    '  service docker restart 2>/dev/null || systemctl restart docker 2>/dev/null || { pkill dockerd; (dockerd >/var/log/dockerd.log 2>&1 &); }',
    'fi',
    'for _ in 1 2 3 4 5 6 7 8 9 10; do docker info >/dev/null 2>&1 && break; sleep 2; done; docker info >/dev/null',
  ].join('\n');
}

const fnName = (ghRepo) => `desk_setup_${String(ghRepo).replace(/[^A-Za-z0-9]/g, '_')}`;
export const guardOpen = (ghRepo) => `# ---- desk: ${ghRepo} ----`;
export const guardClose = (ghRepo) => `# ---- end desk: ${ghRepo} ----`;

// One repo's block of the setup script, between its guard lines. With no steps it still finds the checkout
// and logs that it ran, which is how the cloud smoke knows its session is in this environment.
export function repoBlock(ghRepo, steps) {
  const fn = fnName(ghRepo);
  return [
    guardOpen(ghRepo),
    '# Generated by desk-setup (cloud-env.mjs script). Re-run it after the repo changes; edit nothing between the guards.',
    '# The checkout is found by search: the setup script does not run in it.',
    'desk_find_checkout() {',
    "  find / -maxdepth 5 \\( -path /proc -o -path /sys -o -path /dev -o -path /usr -o -name node_modules \\) -prune -o -type d -name .git -print 2>/dev/null |",
    '    while IFS= read -r g; do',
    '      case "$(git -C "${g%/.git}" remote get-url origin 2>/dev/null)" in *"$1"|*"$1.git"|*"$1/") echo "${g%/.git}"; break ;; esac',
    '    done',
    '}',
    'desk_step() { echo "desk setup: $1"; ( eval "$2" ) || echo "desk setup: FAILED: $1 (exit $?)" >&2; }',
    `${fn}() {`,
    `  local dir; dir="$(desk_find_checkout ${q(ghRepo)})"`,
    `  [ -n "$dir" ] || { echo "desk setup: no checkout of ${ghRepo} in this container, skipped"; return 0; }`,
    `  cd "$dir" || return 0`,
    `  # Its "desk setup:" lines also go to ${SETUP_LOG} in the checkout: they print before Claude starts, so a session reads them there.`,
    `  local log="$dir/${SETUP_LOG}"`,
    `  [ -d "$dir/.git" ] && : > "$log" && exec > >(tee >(grep --line-buffered '^desk setup:' >> "$log")) 2> >(tee >(grep --line-buffered '^desk setup:' >> "$log") >&2)`,
    `  echo "desk setup: ${ghRepo} in $dir"`,
    ...steps.map((s) => `  desk_step ${q(s.what)} ${q(s.cmd)}`),
    '}',
    `( ${fn} )`,
    guardClose(ghRepo),
  ].join('\n');
}

// Where the repo block copies its "desk setup:" lines, relative to the checkout: the setup script runs
// before Claude starts, so its output never reaches the session, and the checkout's .git is the one
// place both see that git never shows as a change.
export const SETUP_LOG = '.git/desk-setup.log';

// An environment's variables reach every session started in it, so each repo's environment is its own.
// Said wherever the person sets the environment up (the script's header, `hosts`).
export const OWN_VARS_NOTE = "Set only this repo's variables in this environment, and use it for no other desk repo: every variable set here reaches every session started in it.";

// The block that builds CLOUD_REVIEW_PLUGIN's marketplace at CLOUD_MARKETPLACE_DIR, the `directory`
// source a repo's `.claude/settings.json` names (cloud-worker.mjs deskReviewSettings). The same for every
// repo, under its own guards. A failed clone or
// build is said and the script goes on: the session then starts without desk-review. `commit` is the
// installed release's (installed.json): with a full one the block fetches and builds that commit, so the
// environment installs the release this computer runs; without one, the default branch's tip.
export const REVIEW_GUARD = `desk plugin ${CLOUD_REVIEW_PLUGIN}`;
export function reviewBlock(commit = null) {
  const dir = q(CLOUD_MARKETPLACE_DIR);
  const url = q(`https://github.com/${DESK_SOURCE_REPO}.git`);
  const pinned = /^[0-9a-f]{40}$/.test(String(commit ?? ''));
  const get = pinned
    ? `  { git init --quiet "$src/desk-skills" && git -C "$src/desk-skills" fetch --quiet --depth 1 ${url} ${commit} && git -C "$src/desk-skills" checkout --quiet FETCH_HEAD; } || { echo "desk setup: FAILED: could not fetch ${DESK_SOURCE_REPO} at ${commit.slice(0, 12)}, so no desk-review" >&2; return 0; }`
    : `  git clone --quiet --depth 1 ${url} "$src/desk-skills" || { echo "desk setup: FAILED: could not clone ${DESK_SOURCE_REPO}, so no desk-review" >&2; return 0; }`;
  return [
    guardOpen(REVIEW_GUARD),
    `# Builds the desk plugin at ${CLOUD_MARKETPLACE_DIR}, where a repo's .claude/settings.json enables it for cloud self-review${pinned ? `, from the installed desk release ${commit.slice(0, 12)}: each session desk starts rebuilds it from the release installed then, so this block need not be pasted again` : ''}.`,
    'desk_review_plugin() {',
    '  local src; src="$(mktemp -d)" || return 0',
    get,
    `  node "$src/desk-skills/desk/bin/plugin-build.mjs" ${dir} && echo "desk setup: desk plugin built at ${CLOUD_MARKETPLACE_DIR}" || echo "desk setup: FAILED: the desk plugin build, so no desk-review" >&2`,
    '}',
    '( desk_review_plugin )',
    guardClose(REVIEW_GUARD),
  ].join('\n');
}

// The block that installs the cloud usage hook (cloud-usage-hook.mjs): the hook's own source at
// HOOK_PATH, installer `installer`'s public key `pub` under KEYS_DIR, and a user-level Stop hook in
// $HOME/.claude/settings.json that runs it, added once. Under its installer's own guards, so the blocks of
// several people sharing one environment sit side by side: each session's brief names whose key its
// usage goes to. A step that fails is said and the script goes on: the session's usage is then missing.
export const usageGuard = (installer) => `desk usage hook ${installer}`;
const HOOK_SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'cloud-usage-hook.mjs');
export function usageBlock({ installer, pub }, source = readFileSync(HOOK_SOURCE, 'utf8')) {
  const cmd = `node ${HOOK_PATH}`;
  const merge = `const fs=require("fs"),f=process.argv[1],c=${JSON.stringify(cmd)};let s={};try{s=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}` // main-ok: a node -e script's first argument
    + 's.hooks=s.hooks||{};const st=s.hooks.Stop=s.hooks.Stop||[];'
    + 'if(!st.some((g)=>(g.hooks||[]).some((h)=>h.command===c)))st.push({hooks:[{type:"command",command:c,timeout:60}]});'
    + 'fs.mkdirSync(require("path").dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(s,null,2)+"\\n")';
  return [
    guardOpen(usageGuard(installer)),
    `# Installs desk's cloud usage hook: each desk session's usage, encrypted to installer ${installer}'s key, is pushed to a branch under desk-usage/${installer}/ when it stops.`,
    'desk_usage_hook() {',
    `  mkdir -p ${q(KEYS_DIR)} || { echo "desk setup: FAILED: could not make ${KEYS_DIR}, so no usage capture" >&2; return 0; }`,
    `  cat > ${q(HOOK_PATH)} <<'DESK_USAGE_HOOK_EOF'`,
    source.replace(/\n?$/, ''),
    'DESK_USAGE_HOOK_EOF',
    `  printf '%s\\n' ${q(JSON.stringify({ installer, public: pub }))} > ${q(`${KEYS_DIR}/${installer}.json`)}`,
    `  node -e ${q(merge)} "$HOME/.claude/settings.json" && echo "desk setup: cloud usage hook for installer ${installer}" || echo "desk setup: FAILED: the cloud usage hook in $HOME/.claude/settings.json, so no usage capture" >&2`,
    '}',
    '( desk_usage_hook )',
    guardClose(usageGuard(installer)),
  ].join('\n');
}

// The whole script for the checkout at `root` of `ghRepo`; `review` adds reviewBlock after the repo's,
// built from `desk`, the installed release's commit; `usage` ({ installer, pub }) adds usageBlock.
export function setupScript(root, ghRepo, { review = false, desk = null, usage = null } = {}) {
  return `#!/bin/bash\n# desk cloud environment setup for ${ghRepo}: paste it whole as the setup script of ${ghRepo}'s own environment; on a re-run replace each block between its guard lines, keeping another person's desk usage hook block.\n# ${OWN_VARS_NOTE}\n${repoBlock(ghRepo, stepsOf(detect(root)))}\n${review ? `${reviewBlock(desk)}\n` : ''}${usage ? `${usageBlock(usage)}\n` : ''}`;
}

// Whether cloud sessions in `ghRepo` self-review, read from `settingsText`, its default branch's
// committed `.claude/settings.json` (null where it has none), as `cloud-env.mjs review` prints it:
// { on, lines } where `lines` are `ON`, or `OFF <why>`, `NEED <what follows>` and `SETTINGS <the file
// to commit>`, the offer. `openPr` is the URL of an open PR from REVIEW_BRANCH, an earlier offer taken
// that has not merged: then the last line is `OPEN <url>` in place of the offer, so it is not made again.
export function reviewCheck(ghRepo, settingsText, openPr = null) {
  if (deskReviewEnabled(settingsText)) return { on: true, lines: [`ON ${ghRepo}'s .claude/settings.json enables ${CLOUD_REVIEW_PLUGIN}: cloud sessions review their own PRs`] };
  return {
    on: false,
    open: openPr || null,
    lines: [
      `OFF ${selfReviewOff(ghRepo)}${settingsText == null ? ' (it has no .claude/settings.json)' : ''}`,
      'NEED until it does, every cloud PR in it needs a local review try',
      openPr ? `OPEN ${openPr} enables it and is not merged yet: self-review starts once it merges, so it is not offered again`
        : `SETTINGS ${JSON.stringify(deskReviewSettings(settingsText))}`,
    ],
  };
}

// ---- each login's default environment -------------------------------------------------------------
// `claude --cloud` with no `--environment` starts in the environment `/remote-env` saved,
// `remote.defaultEnvironmentId` in the login's user settings.json; with none it runs in the
// Anthropic-hosted Default environment, which has none of the setup script. The claude.ai/code picker
// does not set it. A hosted `env_…` environment is reached only this way (cloud-worker.mjs
// environmentArgs), and this is where the person reads its id for config §3b "Cloud environment".
// `logins`: [{ role, who, settings: path to its settings.json, shell: the command that opens claude on
// it }], each login once. -> { ok, lines } where each line is `OK <who> (<role>) <id>` or `MISSING <who>
// (<role>) …`, naming the login, that its cloud sessions run in Default, and how to save one.
export function defaultEnvCheck(logins) {
  const lines = logins.map((l) => {
    const id = defaultEnvironmentOf(readText(l.settings));
    return id ? `OK ${l.who} (${l.role}): cloud sessions start in environment ${id}`
      : `MISSING ${l.who} (${l.role}): ${l.settings} has no remote.defaultEnvironmentId, so its cloud sessions will run in the Default environment, without the setup script: run \`${l.shell}\`, then /remote-env, and pick the environment holding it`;
  });
  return { ok: lines.every((l) => l.startsWith('OK ')), lines };
}

// ---- hosts and variable names ----------------------------------------------------------------------
// Whole-name matches only: `localhost.example.com` and `127.example.com` are real hosts to allow.
const LOCAL = /^(?:localhost|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|127(?:\.\d{1,3}){3}|.+\.local|.+\.localhost)$/;

// The env files to read: §4 Env files' items, then the usual names beside each package.json and at root.
export function envFilesOf(root, rowItems = []) {
  const files = new Set(rowItems.map((f) => String(f).trim()).filter((f) => f && f !== 'none'));
  for (const d of dirsOf(root)) {
    if (d !== '.' && !existsSync(join(root, d, 'package.json')) && !existsSync(join(root, d, 'pyproject.toml'))) continue;
    for (const f of ENV_FILES) if (existsSync(join(root, d, f))) files.add(d === '.' ? f : `${d}/${f}`);
  }
  return [...files].filter((f) => existsSync(join(root, f)));
}

// A Clerk publishable key names its frontend API host: pk_test_<base64 of "<host>$">.
export function clerkHost(value) {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const host = Buffer.from(m[1], 'base64').toString('utf8').replace(/\$$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : null;
}

// The index just past the quote that closes a value opened with `q`, searching `s` from `from`, or -1.
// A backslash skips the next character inside any of the three quotes: an escaped quote never closes
// the value, so a NAME= shaped line after it stays the value's rather than leaking out as a name.
const closeAt = (s, q, from) => {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === q) return i + 1;
  }
  return -1;
};

// An env file's assignments, in order: each `NAME=` (or `export NAME=`) line's name and raw value. A
// quoted value left open at the end of its line runs on to the line that closes it, and those lines
// are the value's (a PEM key's body, say), never names of their own. -> [{ name, raw }]
// `dotted` also takes a name with dots or hyphens (`stripe.secret`), as dotenv readers and
// env-secrets.mjs do.
export function envEntries(text, { dotted = false } = {}) {
  const name = dotted ? '[A-Za-z_][A-Za-z0-9_.-]*' : '[A-Za-z_][A-Za-z0-9_]*';
  const assign = new RegExp(`^\\s*(?:export\\s+)?(${name})\\s*=\\s*(.*)$`);
  const out = [];
  let open = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (open) {
      open.entry.raw += `\n${line}`;
      if (closeAt(line, open.q, 0) >= 0) open = null;
      continue;
    }
    const m = assign.exec(line);
    if (!m) continue;
    const entry = { name: m[1], raw: m[2] };
    out.push(entry);
    const q = /^["'`]/.exec(m[2])?.[0];
    if (q && closeAt(m[2], q, 1) < 0) open = { q, entry };
  }
  return out;
}

// From env file texts ({ file: text }): every variable name, and every non-local host a value points
// at with the names that point there. Values are read only to find hosts and are never returned.
//   -> { names: [name], hosts: [{ host, vars: [name] }] }
export function envHosts(texts) {
  const names = new Set();
  const hosts = new Map();
  const add = (host, name) => { host = host.toLowerCase(); if (LOCAL.test(host)) return; if (!hosts.has(host)) hosts.set(host, new Set()); hosts.get(host).add(name); };
  for (const text of Object.values(texts)) {
    for (const { name, raw } of envEntries(text)) {
      names.add(name);
      const value = raw.replace(/\s+#.*$/, '').trim().replace(/^(['"`])([\s\S]*)\1$/, '$2');
      for (const u of value.matchAll(/[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([A-Za-z0-9.-]+)/gi)) add(u[1], name);
      const ch = clerkHost(value);
      if (ch) add(ch, name);
      if (/^CLERK_SECRET_KEY$/.test(name) && value) add('api.clerk.com', name);
    }
  }
  return {
    names: [...names].sort(),
    hosts: [...hosts].map(([host, vars]) => ({ host, vars: [...vars].sort() })).sort((a, b) => a.host.localeCompare(b.host)),
  };
}

// The variables to set in the environment, from envHosts' `names`: those, with §4 Database URL variable's
// `dbVars` where config §3b "Cloud environment" (`env`, parseCloudEnv, or null) provides `db`, sorted and
// never CLOUD_ENV_VAR; and `set`, `CLOUD_ENV_VAR=<its name>`, the one value desk writes, which each
// cloud prompt's first step checks, or null with the row unset.
//   -> { names: [name], set: string | null }
export function cloudEnvVars({ names = [], env = null, dbVars = [] }) {
  const all = [...new Set([...names, ...(env?.db ? dbVars : [])])].filter((n) => n !== CLOUD_ENV_VAR).sort();
  return { names: all, set: env ? `${CLOUD_ENV_VAR}=${env.name}` : null };
}

// ---- the smoke session --------------------------------------------------------------------------
// The checks to ask for, each with what the session is to do, from the config rows (null or [] where a
// row is unset or `none`) and the detected toolchain. A check whose row is unset is not asked.
//   rows: { services, migrate, seed, dev, unit, e2e, signin } -> [{ name, how }]
export function smokeChecks(rows, toolchain = []) {
  const list = (v) => [].concat(v ?? []).filter((x) => x && String(x).trim() && String(x).trim() !== 'none');
  const code = (xs) => xs.map((x) => `\`${x}\``).join(', then ');
  const out = [{ name: 'environment', how: `Say which directory the checkout is in, and confirm the setup script ran: it printed before this session started, so copy every line of \`${SETUP_LOG}\` in the checkout into this check's \`setup\` list, which stays empty if that file is absent or empty. Fail this check if the list is empty or a line says FAILED, or if a dev server below cannot start for want of an unset variable; a variable that only an .env.example lists, and nothing here stops for, is no failure: leave it out.` }];
  out.push({ name: 'toolchain', how: toolchain.length ? `Check these versions answer: ${toolchain.map((t) => `${t.tool} ${t.version}`).join(', ')}.` : 'Report node, python and bun versions present; nothing is pinned.' });
  const r = Object.fromEntries(Object.entries(rows ?? {}).map(([k, v]) => [k, list(v)]));
  if (r.services?.length) out.push({ name: 'services', how: `${DOCKER_START} Then start these compose services and check each answers on its port: ${code(r.services)}.` });
  if (r.migrate?.length) out.push({ name: 'migrate', how: `Run ${code(r.migrate)}.` });
  if (r.seed?.length) out.push({ name: 'seed', how: `Run ${code(r.seed)}.` });
  if (r.dev?.length) out.push({ name: 'dev-server', how: `Start ${code(r.dev)} (an item \`dir: cmd\` runs cmd in dir), and check it answers an HTTP request; stop it after the browser test.` });
  if (r.unit?.length) out.push({ name: 'unit-test', how: `Run one test file, not the suite, with the runner ${code(r.unit)} uses.` });
  if (r.e2e?.length || r.signin?.length) {
    out.push({ name: 'browser-test', how: `Run one browser test that signs in${r.signin?.length ? ` as ${code(r.signin)}` : ''}${r.e2e?.length ? `, with the runner ${code(r.e2e)} uses` : ''}, against the dev server.` });
  }
  return out;
}

// The prefix of the branch the smoke's probe pushes, the usage hook's own, to see whether a push there
// starts any of the repo's automation.
export const USAGE_REF_PREFIX = USAGE_REF_ROOT;

// The probe commit, made as the usage hook makes its own (cloud-usage-hook.mjs runHook): no parent, and one
// file. GitHub reads a push's workflows from the pushed commit, so one cut from the base would start runs
// the hook's push does not.
export const PROBE_COMMIT = `git commit-tree "$(printf '100644 blob %s\\t${PAYLOAD_FILE}\\n' "$(echo probe | git hash-object -w --stdin)" | git mktree)" -m "desk usage"`;

// The probe the session runs before its checks, as the prompt asks for it: `ref` is the one ref it may
// push besides the results branch.
export function probeSteps({ ref }) {
  return [
    'Before the checks, run this probe, and record what it finds under "probe" in the results. Never write a variable\'s value anywhere.',
    `- \`ref\`: make a commit that is on no branch, with \`${PROBE_COMMIT}\`, and push it with \`git push origin <that commit>:${ref}\`. Record {"sha": "<the commit>", "pushed": true | false, "detail": "<the push's error in a line, if it failed>"}. Do not delete the ref.`,
    '- `env`: the names of every environment variable set in this session, as a sorted list of names only.',
    '- `claude_home`: {"exists": true | false, "settings": [<the name of each file directly in $HOME/.claude whose name starts with `settings`>]}.',
    '- `usage_windows`: run `claude -p "Reply with: ok" --model haiku --output-format stream-json --verbose` and list every key of `rate_limit_info.unifiedWindows`, and every `rate_limit_info.rateLimitType`, in its `rate_limit_event` lines. With none, record an empty list and "usage_detail": "<why, in a line>".',
  ];
}

// The smoke session's whole brief: it reads nothing from this computer. `ref` adds the probe.
export function smokePrompt({ repo, base, branch, checks, ref = null }) {
  return [
    `Smoke-test this cloud environment for ${repo}. Change no code and open no pull request. Nobody reads this session.`,
    '',
    ...(ref ? [...probeSteps({ ref }), ''] : []),
    'Run each check below in order, going on after one fails. For each, record a status: `pass` if it worked, otherwise `fail` with the error in a line.',
    '',
    ...checks.map((c, i) => `${i + 1}. \`${c.name}\`: ${c.how}`),
    '',
    `Then write the results to \`${SMOKE_FILE}\` at the checkout's root, as JSON: {"mode": "<permission mode>", "model": "<model id>",${ref ? ' "probe": {"ref": {…}, "env": […], "claude_home": {…}, "usage_windows": […]},' : ''} "checks": [{"name": "<check>", "status": "pass" | "fail", "detail": "<one line>"}]}, one entry per check above; the \`environment\` entry also has "setup": ["<each desk setup: line>"]. "mode" is the permission mode this session runs in, as your instructions or claude.ai/code show it: \`auto\`, \`acceptEdits\`, \`plan\` or \`default\`, or \`unknown\` if you cannot tell. "model" is the model id this session runs on, as your instructions name it, or \`unknown\`.`,
    `Commit only that file on a new branch named exactly \`${branch}\`, cut from \`${base}\`, and push it to origin. Push nothing else${ref ? ` but the probe's ${ref}` : ''}.`,
  ].join('\n');
}

// What the session wrote that the smoke reports besides its checks, read defensively: only names are
// kept (an env entry written as NAME=value keeps NAME), so no value reaches the result.
//   -> { model, env: [name], claude_home: { exists, settings: [file] }, usage_windows: [key], usage_detail, ref: { sha, pushed, detail } }
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WORD = /^[\w.-]+$/;
export function readProbe(text) {
  let got = null;
  try { got = JSON.parse(text); } catch { /* reported by smokeVerdict */ }
  const p = got?.probe && typeof got.probe === 'object' ? got.probe : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const names = (v, re, f = (x) => x) => [...new Set(list(v).map((x) => f(String(x)).trim()).filter((x) => re.test(x)))].sort();
  const line = (v) => (v == null || v === '' ? null : String(v).split('\n')[0]);
  const model = typeof got?.model === 'string' && got.model.trim() && got.model.trim() !== 'unknown' ? got.model.trim() : null;
  const r = p.ref && typeof p.ref === 'object' ? p.ref : {};
  return {
    model,
    env: names(p.env, NAME, (x) => x.split('=')[0]),
    claude_home: { exists: p.claude_home?.exists === true, settings: names(p.claude_home?.settings, WORD) },
    usage_windows: names(p.usage_windows, WORD),
    usage_detail: line(p.usage_detail),
    ref: { sha: /^[0-9a-f]{40}$/.test(String(r.sha ?? '')) ? r.sha : null, pushed: r.pushed === true, detail: line(r.detail) },
  };
}

// Each flag asked of the start, accepted or refused with the CLI's message, from startCloud's result.
//   asked: [[flag, value]] -> [{ flag, value, accepted, message }]
export function flagResults(asked, got) {
  return asked.filter(([, v]) => v).map(([flag, value]) => {
    const no = (got?.refused ?? []).find((x) => x.flag === flag);
    return { flag, value: String(value), accepted: !no && !got?.error, message: no?.message ?? (got?.error ? got.error : null) };
  });
}

// The probe ref on origin after the session pushed it: the workflow runs and deployments its commit
// has (the commit is on no other branch, so any it has came from that push), then the ref deleted from
// origin. Only `ref`, the name the smoke chose, is ever deleted. `sha` is the session's word for the
// commit, used where origin no longer has the ref.
//   -> { name, sha, on_origin, runs: [{ workflow, event, url }], deployments: [{ environment, url }],
//        started: true | false | null (unread), read_error, deleted: true | false | null (nothing to delete), delete_error, delete_with }
export function usageRefCheck({ repo, ref, sha = null, cwd, env = process.env }) {
  const run = (cmd, a) => spawnSync(cmd, a, { cwd, env, encoding: 'utf8' });
  const onOrigin = () => { const r = run('git', ['ls-remote', 'origin', ref]); return r.status === 0 ? r.stdout.trim().split(/\s+/)[0] || null : undefined; };
  const at = onOrigin();
  const head = at || sha;
  const out = { name: ref, sha: head ?? null, on_origin: !!at, runs: [], deployments: [], started: null, read_error: null, deleted: null, delete_error: null, delete_with: `git push origin --delete ${ref}` };
  if (head) {
    const json = (r, what) => { if (r.status !== 0) throw new Error(`${what}: ${(r.stderr || r.stdout || '').trim().split('\n')[0]}`); return JSON.parse(r.stdout || '[]'); };
    try {
      out.runs = json(run('gh', ['run', 'list', '--repo', repo, '--commit', head, '--limit', '100', '--json', 'workflowName,event,url']), 'gh run list')
        .map((x) => ({ workflow: x.workflowName ?? null, event: x.event ?? null, url: x.url ?? null }));
      out.deployments = json(run('gh', ['api', `repos/${repo}/deployments?sha=${head}`]), 'gh api deployments')
        .map((x) => ({ environment: x.environment ?? null, url: x.url ?? null }));
      out.started = out.runs.length + out.deployments.length > 0;
    } catch (e) { out.read_error = e.message; }
  }
  if (at) {
    const del = run('git', ['push', '--quiet', 'origin', '--delete', ref]);
    out.deleted = onOrigin() === null;
    if (!out.deleted) out.delete_error = (del.stderr || del.stdout || '').trim().split('\n').filter(Boolean).at(-1) ?? 'the ref is still on origin';
  } else if (at === undefined) {
    out.deleted = false;
    out.delete_error = 'could not read origin to see whether the ref is there';
  }
  return out;
}

// The ref check the smoke prints: one on origin, one the session says it pushed, or one it could not delete.
export const shownRef = (check, pushed = false) => (check.on_origin || pushed || check.deleted === false ? check : null);

// The smoke's lines on the flags, the model, the probe and the ref, from flagResults, readProbe and
// usageRefCheck (null where the session pushed nothing). `probe` is null where the session wrote no
// results, and then only the flags and the ref are reported. None of them fails the smoke.
export function probeLines({ flags = [], probe = null, ref = null }) {
  const out = [];
  const model = probe?.model ?? 'unknown (it did not say)';
  for (const f of flags) {
    out.push(f.accepted ? `ok   ${f.flag} ${f.value}: claude --cloud accepted it${f.flag === '--model' && probe ? `; the session reports running on ${model}` : ''}`
      : `NOTE ${f.flag} ${f.value}: claude --cloud refused it, so the session started without it: ${f.message}`);
  }
  if (probe) {
    if (!flags.some((f) => f.flag === '--model' && f.accepted)) out.push(`NOTE model: the session reports running on ${model}`);
    out.push(`PROBE env: ${probe.env.length} variable names: ${probe.env.join(' ') || '(none reported)'}`);
    out.push(`PROBE ~/.claude: ${probe.claude_home.exists ? `present, settings files: ${probe.claude_home.settings.join(' ') || '(none)'}` : 'absent'}`);
    out.push(`PROBE usage windows: ${probe.usage_windows.length ? probe.usage_windows.join(' ') : `none reported${probe.usage_detail ? ` (${probe.usage_detail})` : ''}`}`);
  }
  if (!ref) {
    if (probe) out.push(`NOTE ${USAGE_REF_PREFIX}: the session pushed no probe ref${probe.ref.detail ? ` (${probe.ref.detail})` : ''}`);
    return out;
  }
  const started = ref.started === null ? `could not read its workflow runs or deployments (${ref.read_error ?? 'origin has no commit for it'})`
    : ref.started ? `it started ${ref.runs.length} workflow run(s) and ${ref.deployments.length} deployment(s): ${[...ref.runs, ...ref.deployments].map((x) => x.url).filter(Boolean).join(' ')}`
      : 'it started no workflow run or deployment';
  out.push(`${ref.started === false ? 'ok  ' : 'NOTE'} ${ref.name}: ${started}`);
  if (ref.deleted === false) out.push(`NOTE ${ref.name} could not be deleted (${ref.delete_error}): delete it with \`${ref.delete_with}\``);
  else if (ref.deleted) out.push(`ok   ${ref.name} deleted from origin`);
  return out;
}

// The `environment` check with no "desk setup:" line in its `setup` list or its detail: the setup script
// did not run in the session, which happens when it started in the Default environment.
export const NO_SETUP_LINE = 'FAIL environment: no "desk setup:" line appeared in the session, so the setup script did not run there: the session most likely started in the Default environment (run cloud-env.mjs default-env)';
// A line counts only where it starts with the prefix: a detail saying it saw "no 'desk setup:' line" is not one.
const setupLines = (r) => [...(Array.isArray(r?.setup) ? r.setup : []), r?.detail].filter((l) => /^\s*["'`]?desk setup:/.test(String(l ?? '')));

// What the smoke session wrote, against the checks asked. Only `pass` passes: `fail`, any other status
// and a check the file lacks all fail it, and so does an `environment` check with no "desk setup:"
// line (NO_SETUP_LINE). The permission mode the session reported is `mode`, with `modeLine` saying it;
// it passes or fails nothing. -> { ok, lines: [string], mode, modeLine }
export function smokeVerdict(text, asked) {
  let got;
  try { got = JSON.parse(text); } catch (e) { return { ok: false, lines: [`${SMOKE_FILE} is not JSON (${e.message})`], mode: null, modeLine: smokeModeLine(null) }; }
  const mode = typeof got?.mode === 'string' && got.mode.trim() ? got.mode.trim() : null;
  const rows = Array.isArray(got?.checks) ? got.checks : [];
  const lines = asked.map((name) => {
    const r = rows.find((c) => c?.name === name);
    if (!r) return `FAIL ${name}: the session did not report it`;
    if (name === 'environment' && !setupLines(r).length) return NO_SETUP_LINE;
    const detail = r.detail ? ` — ${String(r.detail).split('\n')[0]}` : '';
    return r.status === 'pass' ? `ok   ${name}${detail}` : `FAIL ${name} (${r.status ?? 'no status'})${detail}`;
  });
  return { ok: lines.every((l) => l.startsWith('ok')), lines, mode, modeLine: smokeModeLine(mode) };
}

// The smoke's line on the permission mode its session ran in, started with `--permission-mode auto`.
export const MODE_DROPDOWN = 'pick Auto in the mode dropdown on the session\'s claude.ai/code page instead';
export function smokeModeLine(mode) {
  const m = mode?.toLowerCase();
  if (m === 'auto') return 'ok   permission-mode — auto: claude --cloud honours --permission-mode auto';
  if (!m || m === 'unknown') return 'NOTE permission-mode: the session did not say which mode it ran in; its claude.ai/code page shows it';
  return `NOTE permission-mode: the session ran in ${mode}, not auto, so claude --cloud ignores --permission-mode auto: ${MODE_DROPDOWN}`;
}

// ---- the commands ---------------------------------------------------------------------------------
async function repoContext() {
  const E = await import('./desk-env.mjs');
  const r = E.currentRepo();
  if (!r.ownerRepo) throw new Error('cloud-env: run this inside the repo (no GitHub origin here)');
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim() || process.cwd();
  return { E, ghRepo: r.ownerRepo, root, folder: E.repoConfigDir() };
}

// This repo's resolved Subscription (desk-env subscription), its login signed in. -> { L, r }
async function repoSubscription(E) {
  const L = await import('./logins.mjs');
  const r = E.thisRepoSubscription(L, L.readSubscriptions(E.subscriptionsPath()));
  // `go` is any endpoint subscription kind's row (logins.mjs repoSubscription), OpenCode Go's or another's.
  const kind = r.go ? L.KIND_LABEL[r.go.tool] ?? L.KIND_LABEL[L.GO] : null;
  if (r.go) throw new Error(`cloud-env: this repo codes on ${kind} subscription ${r.go.name}, and no cloud session runs on ${kind}: its tickets run on this computer`);
  if (!r.login) throw new Error(`cloud-env: ${r.from} names ${r.email}, which no login on this computer is signed in to; sign it in first`);
  return { L, r };
}

// The environment `claude` runs under for this repo: its Subscription login's.
async function loginEnv(E) {
  const { L, r } = await repoSubscription(E);
  return { env: L.loginEnv(r.login), who: r.email ?? 'the default login', configDir: r.login.configDir ?? null };
}

// The Claude logins desk starts this repo's cloud sessions on, from its resolved Subscription `r`: its
// login alone. -> [{ role, who, settings, shell }]
export function cloudLoginsOf(r, L) {
  const of = (l, role) => {
    const email = l.account ?? L.claudeAccount(l).email;
    return { role, who: `claude ${l.name}${email ? ` (${email})` : ''}`, settings: join(l.dir, 'settings.json'), shell: L.signInParts(l).shell };
  };
  return [of(r.login, 'Subscription login')];
}

const rowValues = (E, id) => { try { return E.configValues(id) ?? []; } catch { return []; } };
// The environment ids config §3b "Cloud environment" names, one per login, which the setup starts keep
// to (cloud-worker.mjs environmentArgs), [] where it names none. A row that does not parse throws: a start
// without its id would run in whatever environment the login saved.
const ownEnvIds = (E) => E.cloudEnvironment()?.ids ?? [];

// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  async script(args) {
    const { ghRepo, root, folder } = await repoContext();
    const { readInstalled } = await import('./installed.mjs');
    const { ensureUsageKey } = await import('./cloud-worker.mjs');
    const k = ensureUsageKey();
    const text = setupScript(root, ghRepo, { review: true, desk: readInstalled()?.commit ?? null, usage: { installer: k.installer, pub: k.public } });
    if (args.includes('--write')) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'cloud-setup.sh'), text);
      console.error(`wrote ${join(folder, 'cloud-setup.sh')}`);
    }
    process.stdout.write(text);
    return 0;
  },
  async names(args) {
    const names = new Set();
    for (const f of args) for (const { name } of envEntries(readText(f) ?? '')) names.add(name);
    for (const n of [...names].sort()) console.log(n);
    return 0;
  },
  async hosts() {
    const { E, root } = await repoContext();
    const files = envFilesOf(root, rowValues(E, 'env-files'));
    const found = envHosts(Object.fromEntries(files.map((f) => [f, readText(join(root, f))])));
    const W = await import('./cloud-worker.mjs');
    const or = (fn, none) => { try { return fn(); } catch { return none; } };
    const { names, set } = cloudEnvVars({ names: found.names, env: or(() => E.cloudEnvironment(), null), dbVars: or(() => W.dbVarNames(), []) });
    console.log(`FILES ${files.length ? files.join(' ') : '(none found)'}`);
    for (const h of found.hosts) console.log(`HOST ${h.host}\t${h.vars.join(' ')}`);
    if (set) console.log(`SET ${set}`);
    console.log(`VARS ${names.length ? names.join(' ') : '(none)'}`);
    console.log(`NOTE ${OWN_VARS_NOTE}`);
    return 0;
  },
  async 'first-start'() {
    if (claudeHold()) throw new Error(claudeHold());
    const { E, ghRepo } = await repoContext();
    const { env, who, configDir } = await loginEnv(E);
    const W = await import('./cloud-worker.mjs');
    const prompt = [...W.envCheck(E.cloudEnvironment()), `desk-setup's first cloud start for ${ghRepo}: reply "ok" and stop. Change nothing.`].join('\n');
    const name = `${ghRepo.split('/').pop()}-desk-first-start`;
    const ids = ownEnvIds(E);
    const envArgs = W.environmentArgs(ids, env);
    const modelArgs = ['--model', 'opus'];
    console.log(`starting claude --cloud as ${who}${ids.length ? ` in environment ${ids.join(' or ')}` : ''}`);
    // In Auto unless config §3b "Cloud sessions start in Auto" is off, as a ticket's session starts.
    const mode = W.cloudStartMode(rowOrUnset(() => E.configValue('cloud-auto-mode')));
    const modeArgs = mode ? ['--permission-mode', mode] : [];
    const refusedHint = `this Claude Code will not start a cloud session with --permission-mode ${mode}: update it (claude update), then run this again`;
    if (process.stdin.isTTY) {
      // Its output goes to the terminal, unread here, so a failed start names the one refusal that has a fix.
      const status = spawnSync('claude', ['--cloud', prompt, '--name', name, ...modelArgs, ...envArgs, ...modeArgs], { stdio: 'inherit', env: { ...env, ...NO_FILE_MENTIONS } }).status ?? 1;
      if (status && mode) console.log(`the start did not finish. If it refused ${modeArgs.join(' ')}, ${refusedHint}`);
      return status;
    }
    const got = W.startCloud(prompt, { env, name, mode, environment: ids });
    if (got.error) {
      console.log(`the start did not finish: ${got.error}`);
      if (got.modeRefused) { console.log(refusedHint); return 1; }
      if (got.environmentRefused && ids.some((x) => x.startsWith('env_'))) console.log(`this Claude Code takes only a self-hosted (ccpool_…) id on --environment: save ${ids.join(' or ')} (this login's copy) as the login's default instead (run ${configDir ? `CLAUDE_CONFIG_DIR=${q(configDir)} ` : ''}claude, then /remote-env, and pick it), with no other remote.defaultEnvironmentId in this checkout's .claude settings or your organization's managed ones, and desk starts it with no flag`);
      console.log(`run it in your own terminal and answer what it asks:\n  ${configDir ? `CLAUDE_CONFIG_DIR=${q(configDir)} ` : ''}claude --cloud ${q(prompt)}${[...modelArgs, ...envArgs].map((a) => ` ${q(a)}`).join('')}${modeArgs.map((a) => ` ${a}`).join('')}`);
      return 1;
    }
    console.log(`started: ${got.url}`);
    return 0;
  },
  async 'default-env'() {
    const { E } = await repoContext();
    const { L, r } = await repoSubscription(E);
    const v = defaultEnvCheck(cloudLoginsOf(r, L));
    for (const l of v.lines) console.log(l);
    return v.ok ? 0 : 1;
  },
  review: (args) => runReview(args),
  smoke: (args) => runSmoke(args),
};

async function main(cmd, args) {
  if (Object.hasOwn(SUBCOMMANDS, cmd)) return SUBCOMMANDS[cmd](args);
  console.error('usage: cloud-env.mjs script [--write] | hosts | names <file>... | default-env | first-start | review [--pr] | smoke [--timeout <minutes>] [--model <model>] [--effort <level>]');
  return 2;
}

// The cloud smoke (cloud-smoke.mjs, or `cloud-env.mjs smoke`): a smoke session under the repo's
// Subscription login, its results read from a scratch branch that is then deleted. -> exit code, 0
// only when every check passed.
export async function runSmoke(args = []) {
  const ctx = await repoContext();
  const { E, ghRepo, root } = ctx;
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? null : null; };
  const minutes = opt('--timeout') != null ? Number(opt('--timeout')) : 45;
  const asked = [['--model', opt('--model')], ['--effort', opt('--effort')]];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const branch = `desk/cloud-smoke-${stamp}`;
  const ref = `${USAGE_REF_PREFIX}smoke-${stamp}`;
  const d = detect(root);
  const checks = smokeChecks({
    services: rowValues(E, 'local-services'), migrate: rowValues(E, 'db-migrate-cmd'), seed: rowValues(E, 'seed-cmd'),
    dev: rowValues(E, 'dev-cmd'), unit: rowValues(E, 'test-cmd'), e2e: rowValues(E, 'e2e-cmd'), signin: rowValues(E, 'test-signin').filter((x) => !E.isNone(E.parseCommandItem(x).cmd)),
  }, [...d.toolchain, ...d.other]);
  const at = new Date().toISOString();
  const got = await cloudRoundTrip({ ctx, label: 'smoke', branch, file: SMOKE_FILE, minutes, flags: asked, prompt: (base) => smokePrompt({ repo: ghRepo, base, branch, checks, ref }) });
  if (!got.started) { console.log(`FAIL ${got.error}`); return 1; }
  const flags = flagResults(asked, got.started);
  const keep = (result) => {
    const file = smokeResultPath(E, stamp);
    try { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`); console.log(`result ${file}`); } catch (e) { console.log(`NOTE could not write the result file ${file}: ${e.message}`); }
  };
  const record = { at, repo: ghRepo, session: got.url, branch, flags };
  if (got.error) {
    console.log(`FAIL ${got.error}`);
    // The probe ref may be there even with no results: it is checked and deleted all the same.
    const refCheck = usageRefCheck({ repo: ghRepo, ref, cwd: root });
    for (const l of probeLines({ flags, ref: shownRef(refCheck) })) console.log(l);
    keep({ ...record, ok: false, checks: [`FAIL no ${branch} on origin after ${minutes} min`], ref: refCheck });
    return 1;
  }
  const v = smokeVerdict(got.text || 'null', checks.map((c) => c.name));
  const probe = readProbe(got.text || 'null');
  const refCheck = usageRefCheck({ repo: ghRepo, ref, sha: probe.ref.sha, cwd: root });
  for (const l of v.lines) console.log(l);
  console.log(v.modeLine);
  for (const l of probeLines({ flags, probe, ref: shownRef(refCheck, probe.ref.pushed) })) console.log(l);
  keep({ ...record, ok: v.ok, mode: v.mode, checks: v.lines, model: probe.model, probe: { env: probe.env, claude_home: probe.claude_home, usage_windows: probe.usage_windows, usage_detail: probe.usage_detail, push: probe.ref }, ref: refCheck });
  console.log(v.ok ? 'cloud smoke passed' : `cloud smoke failed: see ${got.url}`);
  return v.ok ? 0 : 1;
}

// One cloud session under the repo's Subscription login whose report is `file`, committed on scratch
// branch `branch` and pushed; the branch is read and deleted. `prompt(base, ghRepo)` is its brief, `label` names
// it (`<repo>-desk-cloud-<label>`), and `flags` are optional `[flag, value]` pairs for startCloud. Always
// started in Auto, whatever §3b "Cloud sessions start in Auto" says, so a smoke shows whether
// claude --cloud honours the flag before the row is relied on.
//   -> { text, url, started } once it reported, else { error, url, started }, `started` being
//      startCloud's result (null where the session did not start)
export async function cloudRoundTrip({ ctx, label, branch, file, minutes, prompt, flags = [], log = console.log }) {
  const { E, ghRepo, root } = ctx ?? await repoContext();
  const { env, who } = await loginEnv(E);
  const W = await import('./cloud-worker.mjs');
  const base = rowOrUnset(() => E.configValue('default-branch')) ?? 'main';
  const row = E.cloudEnvironment();
  const got = W.startCloud([...W.envCheck(row), prompt(base, ghRepo)].join('\n'), { env, name: `${ghRepo.split('/').pop()}-desk-cloud-${label}`, mode: W.CLOUD_AUTO_MODE, flags, environment: ownEnvIds(E) });
  if (got.error) return { error: `the ${label} session did not start${got.environmentRefused ? `: claude --cloud refused --environment ${ownEnvIds(E)[0]}, so the pass will keep every ticket on this computer` : ''}: ${got.error}`, url: null, started: null };
  log(`${label} session ${got.url}, as ${who}; waiting up to ${minutes} min for ${branch}`);
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  const until = Date.now() + minutes * 60_000;
  while (!git('ls-remote', '--heads', 'origin', branch).stdout.trim()) {
    if (Date.now() > until) return { error: `no ${branch} on origin after ${minutes} min: see ${got.url}${row ? ` (if it ends "wrong cloud environment", check the environment sets ${W.CLOUD_ENV_VAR}=${row.name}, is this login's default and was not archived)` : ''}`, url: got.url, started: got };
    spawnSync('sleep', ['20']);
  }
  const fetched = git('fetch', '--quiet', 'origin', branch);
  const text = fetched.status === 0 ? git('show', `FETCH_HEAD:${file}`).stdout : '';
  const del = git('push', '--quiet', 'origin', '--delete', branch);
  if (del.status !== 0) log(`could not delete ${branch} on origin: ${del.stderr.trim()}`);
  return { text, url: got.url, started: got };
}

// Where a smoke's result is kept: one JSON file a run, in the repo's state folder.
export const smokeResultPath = (E, stamp) => join(E.repoStateOf(E.stateDir()), 'cloud-smoke', `${stamp}.json`);

// The branch `review --pr` commits the settings on.
export const REVIEW_BRANCH = 'desk/enable-cloud-self-review';
// `cloud-env.mjs review [--pr]`: reviewCheck's lines for this repo's default branch, fetched first. With
// --pr and the plugin off, the settings are committed on REVIEW_BRANCH in a worktree of their own, cut
// from origin's default branch, pushed and opened as a PR: the default branch is never pushed. -> exit
// 0 where it is on or the PR opened, 1 where it is off, 2 where it could not be read or opened.
async function runReview(args) {
  const { E, ghRepo, root } = await repoContext();
  const base = rowOrUnset(() => E.configValue('default-branch')) ?? 'main';
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  if (git('fetch', '--quiet', 'origin', base).status !== 0) { console.log(`FAIL could not fetch origin/${base}`); return 2; }
  const shown = git('show', `origin/${base}:.claude/settings.json`);
  // An earlier `--pr` whose PR is still open: named, and nothing pushed again.
  const listed = spawnSync('gh', ['pr', 'list', '--repo', ghRepo, '--head', REVIEW_BRANCH, '--state', 'open', '--json', 'url', '-q', '.[0].url'], { cwd: root, encoding: 'utf8' });
  const check = reviewCheck(ghRepo, shown.status === 0 ? shown.stdout : null, listed.status === 0 ? listed.stdout.trim() : null);
  for (const l of check.lines) console.log(l);
  if (check.on || check.open || !args.includes('--pr')) return check.on || check.open ? 0 : 1;
  if (listed.status !== 0) { console.log(`FAIL could not read whether ${REVIEW_BRANCH} already has an open PR: ${(listed.stderr || '').trim()}`); return 2; }
  const wt = join(E.repoConfigDir(), 'enable-cloud-self-review');
  const run = (cmd, a, cwd = wt) => { const r = spawnSync(cmd, a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd} ${a[0]}: ${(r.stderr || r.stdout).trim()}`); return r.stdout.trim(); };
  try {
    run('git', ['worktree', 'add', '-B', REVIEW_BRANCH, wt, `origin/${base}`], root);
    mkdirSync(join(wt, '.claude'), { recursive: true });
    writeFileSync(join(wt, '.claude', 'settings.json'), deskReviewSettings(shown.status === 0 ? shown.stdout : null));
    run('git', ['add', '.claude/settings.json']);
    run('git', ['commit', '--quiet', '-m', `chore(cloud): enable ${CLOUD_REVIEW_PLUGIN} so cloud sessions self-review`]);
    // A branch left from an earlier offer whose PR was closed is replaced: it holds only this commit.
    run('git', ['push', '--quiet', '--force-with-lease', '-u', 'origin', `${REVIEW_BRANCH}:${REVIEW_BRANCH}`]);
    const gh = (a) => { const r = spawnSync('gh', a, { cwd: wt, encoding: 'utf8' }); return { ok: r.status === 0, out: (r.status === 0 ? r.stdout : r.stderr || r.stdout).trim() }; };
    const { made, note } = E.createLabelled(gh, ['pr', 'create', '--repo', ghRepo, '--base', base, '--head', REVIEW_BRANCH, '--draft',
      '--title', `chore(cloud): enable ${CLOUD_REVIEW_PLUGIN} for cloud self-review`,
      '--body', `Enables the desk plugin in this repo's committed \`.claude/settings.json\`, so a cloud session reviews its own PR with desk-review, instead of every cloud PR needing a local review try.\n\nThe marketplace is a \`directory\` source at \`${CLOUD_MARKETPLACE_DIR}\`, which the cloud environment's setup script builds (desk-setup's *Cloud environment* step), not a path on any one computer.`],
      E.ticketlessWaiver(), () => gh(['pr', 'list', '--repo', ghRepo, '--head', REVIEW_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url']));
    if (!made.ok) throw new Error(`gh pr create: ${made.out}`);
    console.log(`PR ${made.out}`);
    if (note) console.log(`note ${note}`);
    return 0;
  } catch (e) {
    console.log(`FAIL ${e.message}`);
    return 2;
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', wt], { cwd: root });
  }
}

export const runMain = (fn) => fn().then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });

if (isMain(import.meta.url, process.argv[1])) {
  runMain(() => main(process.argv[2], process.argv.slice(3)));
}
