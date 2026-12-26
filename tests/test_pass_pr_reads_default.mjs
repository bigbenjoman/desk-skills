// suite: pass-pr-reads-default (the reads of a pass's steps that ask for nothing: kept while a PR is unchanged)
// layer: L3
// budget: 60 DS-1915 (three whole passes of the real pass.mjs, two running a real admit; 20 CPU s on an M5 Pro, 2026-12-24)
// covers: desk/bin/pass.mjs desk/bin/gate.mjs desk/bin/pass/liveness.mjs desk/bin/pass/pr-read.mjs desk/bin/pass/pr-changes.mjs desk/bin/pass/undraft-run.mjs
// DS-1915: a step has to ask for a live read, not for a kept one. Two steps that ask for neither, each tried
// again every pass: a fix ticket for a failed evidence run whose admit, in a script, a usage limit cuts off;
// and a finished worker's screenshots its log does not name, while the session registry cannot be read, so
// its PR's body is asked for each time. Then gate.mjs held, which a pass asks again while a PR's files
// cannot be read. And one read that must be live: a PR's body after an upload crashed. The world is pass_reads_setup.mjs's: nothing touches GitHub.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, NOW, T, W, batchAt, envSays, gitEnv, iso, jiraBug, jiraConfig, pass, prReads, repo, stub, triageLimited, view, views } from './pass_reads_setup.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const E = await import('../desk/bin/evidence.mjs');
const { childEnv } = await import('../desk/bin/pass/child-reads.mjs');
const { PROVEN_MS } = await import('../desk/bin/pass/pr-changes.mjs');

const CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0', WF = 'pr-evidence.yml', AT = iso(NOW - 86400000);
const cfg = jiraConfig('config-defaults.md', `| Evidence workflow | \`${WF}\` |\n| Clean review verdict | \`${CLEAN}\` |\n`);
const world = { ...batchAt('defaults', ['triage', 'images/J-51']), config: cfg };
const st = world.state;

// J-50's draft: reviewed clean, its evidence run ended with its cells still there.
const head = 'e'.repeat(40), runs = join(st, 'evidence-runs');
E.recordDispatch(runs, 46, head, { workflow: WF, out: 'https://github.com/acme/widgets/actions/runs/900', cells: 2, at: AT });
E.writeFixes(runs, { [E.failureKey(WF, E.firstErrorLine(''))]: { workflow: WF, fix: 'J-93', at: AT, admitted: false, admit_error: 'x', prs: {} } });
writeFileSync(join(views, '46.json'), JSON.stringify({ ...view(46, { draft: true }), headRefOid: head, checked: true,
  reviews: [{ id: 'R46', author: { login: 'me' }, authorAssociation: 'OWNER', state: 'COMMENTED', submittedAt: iso(NOW - 3600000), commit: { oid: head },
    body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${head} ${CLEAN} vendor=codex-cross round=1 -->\nclean` }],
  body: '| before | after |\n|---|---|\n| _drag a.png_ | _drag b.png_ |\n\n```evidence\nx\n```\n' }));
jiraBug(st, 'J-93');
const triaged = triageLimited(st, 'exit 1');
// J-51's worker finished on PR 53, whose body has no cell for the screenshot it left.
writeFileSync(join(views, '53.json'), JSON.stringify(view(53)));
writeFileSync(join(st, 'images', 'J-51', 'shot.png'), 'x');
writeFileSync(join(st, 'logs', 'J-51.log'), `${JSON.stringify({ type: 'desk_spawn', session: 'sid-51', stage: '7', at: iso(NOW - 3600000) })}\n${JSON.stringify({ type: 'result', subtype: 'success', result: 'AUTOPILOT_DONE: pr=53 jira=none' })}\n`);
writeFileSync(world.q, JSON.stringify({ version: 1, batch: 'defaults', supervised: true, tickets: {
  'J-50': { key: 'J-50', state: 'done', branch: 'b46', result: { pr: 46 } },
  'J-51': { key: 'J-51', state: 'running', branch: 'b53', session_id: 'sid-51', pid: 999999, spawned_at: iso(NOW - 3600000), result: { pr: 53 } },
} }));
const now = () => JSON.parse(readFileSync(world.q, 'utf8')).tickets;

const one = pass(world);
const tried = triaged(); // the admit's triage, and one call the first pass alone makes
t('the first pass tried the evidence fix\'s admit, which the usage limit cut off, and left the finished worker for a registry it can read',
  [one.ended, tried > 0, /J-93 was filed to fix it for the repo but not admitted/.test(now()['J-50'].undraft?.why) || now()['J-50'].undraft, now()['J-51'].state], [true, true, true, 'running']);
t('AC2 it and the admit\'s script read the open PR list once, and no list or view twice',
  [prReads(one).filter((l) => /^pr list .*--state open --limit/.test(l)).length, new Set(prReads(one)).size === prReads(one).length], [1, true]);
t('it read the body of the worker\'s PR', prReads(one).filter((l) => l.startsWith('pr view 53 ') && l.endsWith('--json body')).length, 1);
const two = pass(world);
t('AC1 AC2 the next pass tries both again, and with no PR changed makes no gh pr view and no gh pr list', [two.ended, triaged() - tried, now()['J-51'].state, prReads(two)], [true, 1, 'running', []]);

writeFileSync(join(views, '54.json'), JSON.stringify(view(54)));
const log = join(st, 'gate.log');
// `gate.mjs held 54` with `env` added: the head it gives, and the PR views it made.
const held = (env) => {
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [join(BIN, 'gate.mjs'), 'held', '54', '--repo', 'acme/widgets'], { encoding: 'utf8', cwd: repo,
    env: { ...gitEnv, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_MIRROR_DIR: join(T, 'no-mirror'), DESK_MACHINE: join(W, 'no-machine.md'), GH_LOG: log, ...env } });
  return [r.status === 0 ? JSON.parse(r.stdout).head : r.stderr, readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('pr view')).length];
};
const asPass = childEnv(envSays(cfg, 'E.cacheDir()'), { written: () => ({ all: false, prs: [], branches: [] }) });
t('AC1 gate.mjs held, started by a pass, views an unchanged PR once however often it is asked, and run by hand reads GitHub',
  [held(asPass), held(asPass), held({})], [['h54', 1], ['h54', 0], ['h54', 1]]);

// J-52's upload crashed once, and the one tried again fills a cell and crashes, all within one pass. The
// uploader edits the body in a process of its own, which the pass is not told of: read from the copy kept
// moments before, the cell it filled would not show, and the run would spend the last try.
{
  const up = { ...batchAt('crashed', ['images/J-52']), config: cfg }, file = join(views, '55.json');
  writeFileSync(join(up.state, 'images', 'J-52', 'a.png'), 'x');
  writeFileSync(file, JSON.stringify({ ...view(55, { draft: true }), body: '| before | after |\n|---|---|\n| _drag a.png_ | _drag b.png_ |\n' }));
  gitEnv.DESK_BROWSER_PROFILE = join(T, 'profile');
  writeFileSync(`${gitEnv.DESK_BROWSER_PROFILE}.github-session.json`, JSON.stringify({ user: 't', cookies: [{ name: 'user_session', domain: 'github.com', expires: Math.floor(NOW / 1000) + 86400 }], origins: [] }));
  const uploader = join(T, 'uploader.cjs'), ran = join(T, 'uploaded');
  writeFileSync(uploader, `const fs = require('fs');
if (process.argv.includes('--selftest')) { console.log('[upload] selftest: ok'); process.exit(0); }
const v = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ ...v, body: v.body.replace('_drag a.png_', '![a](u)'), updatedAt: new Date().toISOString() }));
fs.appendFileSync(${JSON.stringify(ran)}, 'x');
console.error('Error: page closed');
process.exit(1);
`);
  writeFileSync(join(stub, 'node'), `#!/bin/sh\ncase "$1" in */upload-images.mjs) shift; exec '${process.execPath}' '${uploader}' "$@" ;; esac\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  writeFileSync(up.q, JSON.stringify({ version: 1, batch: 'crashed', supervised: true, tickets: {
    'J-52': { key: 'J-52', state: 'done', branch: 'b55', result: { pr: 55 }, upload_crash: { pr: 55, dir: join(up.state, 'images', 'J-52'), tries: 1, log: 'x' } } } }));
  const began = Date.now(), r = pass(up), took = Date.now() - began;
  const { tries, filled } = JSON.parse(readFileSync(up.q, 'utf8')).tickets['J-52'].upload_crash ?? {};
  t('an upload that fills a cell and crashes, its PR read moments before, spends no try',
    [r.ended, existsSync(ran) && readFileSync(ran, 'utf8'), took < PROVEN_MS, { tries, filled }], [true, 'x', true, { tries: 1, filled: 1 }]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
