// suite: desk findings as a command (`step` and `file` finish, nothing they load imports desk-findings.mjs back, a silent model call says how it ended)
// layer: L2
// covers: desk/bin/desk-findings.mjs desk/bin/findings-log.mjs desk/bin/review-misses.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addFindings, findingEntry } from '../desk/bin/findings-log.mjs';
import { runModel } from '../desk/bin/review-misses.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const F1 = { what: 'the pass parked a running worker as wedged while its suite waited on the test lock', evidence: ['ABC-1', 'desk/bin/pass/advance.mjs:180'], fix: 'read the lock wait before the stall check' };
const FINDINGS = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-findings.mjs');

// DS-1236 AC1: run as a command, `step` and `file` finish and print, with no unsettled top-level await.
// DS-1236 AC2: as `step` runs, no module desk-findings.mjs loads, statically or by import(), imports it back.
{
  const T = scratch('desk-findings-cli-');
  const cfg = join(T, 'config', 'repos', 'acme__widgets', 'config.md');
  mkdirSync(dirname(cfg), { recursive: true });
  mkdirSync(join(T, 'state'));
  writeFileSync(cfg, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `desk-file-findings` | File findings | `ask` | `yes` |', ''].join('\n'));
  const env = { ...process.env, HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_REPO_OVERRIDE: 'acme/widgets',
    DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_SOURCE_CHECKOUT: join(T, 'no-checkout') };
  // Node records each module it resolves, with the module that asked for it, as it loads them.
  const hook = join(T, 'trace-hook.mjs'), trace = join(T, 'trace.jsonl');
  writeFileSync(hook, `import { registerHooks } from 'node:module';\nimport { appendFileSync } from 'node:fs';\n` +
    `registerHooks({ resolve(s, c, next) { const r = next(s, c); appendFileSync(${JSON.stringify(trace)}, JSON.stringify([c.parentURL ?? null, r.url]) + '\\n'); return r; } });\n`);
  const cli = (...args) => spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, FINDINGS, ...args], { cwd: T, env, encoding: 'utf8', timeout: 30_000 });
  const ran = (r) => [r.status, r.signal, r.stdout.trim(), /unsettled top-level await/.test(r.stderr)];
  // One finding waits, so the step is due and loads its live deps; with no source checkout it files nothing.
  addFindings([findingEntry({ finding: F1, source: 'pass', ticket: null })], join(T, 'state'));
  const none = 'desk findings: 1 waiting, but desk records no source checkout with an origin to file them in';
  t('DS-1236 AC1 `step` finishes and prints its JSON', j(ran(cli('step'))), j([0, null, j({ lines: [none] }), false]));
  const edges = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const self = pathToFileURL(FINDINGS).href, parent = new Map();
  for (const [p, u] of edges) if (p && !parent.has(u)) parent.set(u, p);
  const back = edges.find(([p, u]) => p && u === self);
  const chain = (u) => { const c = []; for (let x = u; x && x !== self && c.length < 50; x = parent.get(x)) c.unshift(x.split('/').pop()); return ['desk-findings.mjs', ...c, 'desk-findings.mjs'].join(' -> '); };
  t('DS-1236 AC2 `step` loaded its live deps', ['review-misses.mjs', 'decider.mjs', 'asks.mjs'].map((m) => edges.some(([, u]) => u.endsWith(`/desk/bin/${m}`))).join(), 'true,true,true');
  t('DS-1236 AC2 no module desk-findings.mjs loads imports it back', back ? chain(back[0]) : null, null);
  t('DS-1236 AC1 `file` finishes and prints its line', j(ran(cli('file'))), j([0, null, none, false]));
}

// DS-1236 AC3: a model call that prints nothing hands `failed` its exit code and stderr; test_desk_findings.mjs
// checks that the filing run records and shows them.
{
  const claude = join(scratch('desk-findings-claude-'), 'claude');
  writeFileSync(claude, '#!/bin/sh\necho "API error: overloaded" >&2\necho "second line" >&2\nexit 3\n', { mode: 0o755 });
  let how = null;
  const out = runModel('p', { claude, raw: true, login: () => ({ env: process.env }), failed: (f) => { how = f; } });
  t('DS-1236 AC3 runModel says how a call that printed nothing ended', j([out, how?.status, how?.signal, how?.stderr]), j([null, 3, null, 'API error: overloaded\nsecond line\n']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
