// suite: what desk lints on a batch base, and the memory it reserves first
// layer: L2
// covers: desk/bin/mem-lease.mjs desk/bin/baseline.mjs
// The base gate's and the baseline's lint plans on fixture diffs, a related lint merged into an earlier
// record, and reserveForLint against a scratch lease store with a real process as the worker holding memory.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = typeof got === 'string' ? got : JSON.stringify(got); const w = typeof want === 'string' ? want : JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const S = scratch('base-lint-');
Object.assign(process.env, { HOME: S, DESK_CONFIG: join(S, 'none.md'), DESK_MACHINE: join(S, 'none-machine.md') });
const { activeBaseline, baselineLint, changesIn, deferBaseline, gateLint, lintsAny, readBaseline, recordBaseline, summary } = await import('../desk/bin/baseline.mjs');
const { parseNameStatus } = await import('../desk/bin/test-scope.mjs');
const { psRows } = await import('../desk/bin/desk-env.mjs');
const { list, tryAcquire } = await import('../desk/bin/leases.mjs');
const { releaseLint, reserveForLint } = await import('../desk/bin/mem-lease.mjs');

const WEB = 'apps/web';
const relatedItems = [{ dir: WEB, cmd: 'npx eslint' }];
const fullItems = [{ dir: WEB, cmd: 'npm run lint' }];
const diff = (...ls) => parseNameStatus(ls.join('\n'));

// ---- the base gate ----
const gate = (changes, items = { relatedItems, fullItems }) => gateLint({ changes, ...items }).items.map((i) => i.run).join(' ; ');
t('AC2 the gate runs Related lint on the files the batch changed', gate(diff('M\tapps/web/src/a.ts', 'A\tapps/web/src/b.ts')), 'npx eslint src/a.ts src/b.ts');
t('AC3 with Related lint unset it runs Lint in full', gate(diff('M\tapps/web/src/a.ts'), { relatedItems: [], fullItems }), 'npm run lint');
t('AC3 even where the batch changed nothing', gate([], { relatedItems: [], fullItems }), 'npm run lint');
t('AC4 a lockfile runs Lint in full', gate(diff('M\tapps/web/src/a.ts', 'M\tpackage-lock.json')), 'npm run lint');
t('AC4 a lint config runs Lint in full', gate(diff('M\tapps/web/eslint.config.mjs')), 'npm run lint');
t('changes git cannot say run Lint in full, never nothing', gate(null), 'npm run lint');
t('more files than one command line takes run Lint in full', gate(Array.from({ length: 4000 }, (_, i) => ({ status: 'M', path: `apps/web/src/a-long-directory-name/file-${i}.ts` }))), 'npm run lint');

// ---- the baseline ----
const eslint = (root, files) => {
  const all = Object.entries(files);
  const n = all.reduce((x, [, rules]) => x + rules.length, 0);
  return { code: n ? 1 : 0, out: n ? `${all.map(([f, rules]) => `${root}/${f}\n${rules.map((r) => `  1:1  error  bad ${r}  ${r}`).join('\n')}`).join('\n\n')}\n\n✖ ${n} problems (${n} errors, 0 warnings)\n` : '' };
};
const state = join(S, 'state');
const ran = [];
const record = (o, answer) => recordBaseline({ stateDir: state, root: '/base', base: 'feat/x', items: { lint: o.items ?? fullItems }, ...o,
  run: ({ cmd }) => { ran.push(cmd); return answer(cmd); } });
const at = (c) => c.repeat(40);
const prior = record({ sha: at('a') }, () => eslint('/base', { 'apps/web/src/a.ts': ['one', 'two'], 'apps/web/src/gone.ts': ['three'], 'apps/web/src/old.ts': ['four'], 'apps/web/src/kept.ts': ['five'] }));
const plan = (changes, more = {}) => baselineLint({ prior, base: 'feat/x', changes, relatedItems, fullItems, ...more });
const how = (p) => p.items.map((i) => (i.was ? `related: ${i.runs.join(' ; ')}` : `full: ${i.cmd}`)).join(' | ');
const changed = diff('M\tapps/web/src/a.ts', 'D\tapps/web/src/gone.ts', 'R090\tapps/web/src/old.ts\tapps/web/src/new.ts');
t('AC2 the baseline lints only the files changed since its record', how(plan(changed)), 'related: npx eslint src/a.ts src/new.ts');
t('AC3 with Related lint unset it lints in full', how(plan(changed, { relatedItems: [] })), 'full: npm run lint');
t('AC4 a lockfile lints in full', how(plan(diff('M\tyarn.lock'))), 'full: npm run lint');
t('AC4 a deleted lint config lints in full', how(plan(diff('D\tapps/web/.eslintrc.json'))), 'full: npm run lint');
t('with no earlier record it lints in full', how(plan(changed, { prior: null })), 'full: npm run lint');
t('so it does on a record of another base', how(plan(changed, { base: 'feat/y' })), 'full: npm run lint');
t('and one it could not read', how(plan(changed, { prior: { ...prior, checks: { lint: [{ ...fullItems[0], ok: false, why: 'x' }] } } })), 'full: npm run lint');
t('and where git cannot say what changed', how(plan(null)), 'full: npm run lint');
t('two Lint items in one directory lint in full, as a related lint cannot tell their errors apart',
  how(plan(changed, { relatedItems: [...relatedItems, { dir: WEB, cmd: 'npx stylelint' }], fullItems: [...fullItems, { dir: WEB, cmd: 'npm run lint:css' }] })), 'full: npm run lint | full: npm run lint:css');
{
  const root = { dir: '.', cmd: 'npm run lint:all' };
  const both = { ...prior, checks: { lint: [prior.checks.lint[0], { ...root, ok: true, tool: 'eslint', count: 0, errors: {} }] } };
  t('a root Lint item over a file a deeper directory lints runs in full',
    how(plan(changed, { prior: both, relatedItems: [...relatedItems, { dir: '.', cmd: 'npx eslint' }], fullItems: [...fullItems, root] })), 'related: npx eslint src/a.ts src/new.ts | full: npm run lint:all');
}
t('a base with only documents changed runs no lint', [lintsAny(plan(diff('M\tapps/web/README.md'))), lintsAny(plan(changed)), lintsAny(plan(null))], [false, true, true]);

ran.length = 0;
const merged = record({ sha: at('b'), lint: plan(changed) }, () => eslint('/base', { 'apps/web/src/a.ts': ['two'], 'apps/web/src/new.ts': ['four', 'six'] }));
t('AC2 and runs that alone', ran, ['npx eslint src/a.ts src/new.ts']);
t('AC2 the untouched files keep their errors, a deleted or renamed one\'s go, and the changed ones are read again', Object.keys(merged.checks.lint[0].errors).map((k) => k.split('\t').slice(0, 2).join(' ')).sort(),
  ['apps/web/src/a.ts two', 'apps/web/src/kept.ts five', 'apps/web/src/new.ts four', 'apps/web/src/new.ts six']);
t('the report says how it was read', summary(merged), 'lint 4 error(s) (linted again only where files changed since aaaaaaaaaaaa)');
ran.length = 0;
const fell = record({ sha: at('c'), lint: plan(changed) }, (cmd) => (cmd.startsWith('npx') ? { out: 'Oops', code: 2 } : eslint('/base', { 'apps/web/src/z.ts': ['one'] })));
t('a related lint that cannot be read falls back to Lint in full', [ran, fell.checks.lint[0].count], [['npx eslint src/a.ts src/new.ts', 'npm run lint'], 1]);

deferBaseline({ stateDir: state, sha: at('d'), why: 'held' });
const active = activeBaseline({ setting: 'on', base: 'feat/x', stateDir: state });
t('a deferred record is compared with by no worker', active, { on: false, why: 'feat/x has moved to dddddddddddd, and its record there waits for memory' });
t('and keeps its errors for the related lint that follows', [readBaseline(state).sha, readBaseline(state).checks.lint[0].count], [at('c'), 1]);
record({ sha: at('d'), lint: plan(changed) }, () => eslint('/base', {}));
t('the next record ends the deferral', activeBaseline({ setting: 'on', base: 'feat/x', stateDir: state }).on, true);
deferBaseline({ stateDir: join(S, 'empty'), sha: at('d'), why: 'held' });
t('deferring with nothing recorded writes nothing', readBaseline(join(S, 'empty')), null);

{
  const repo = join(S, 'repo');
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'ignore' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  g('commit', '-q', '--allow-empty', '-m', 'one');
  writeFileSync(join(repo, 'é.ts'), '1\n'); g('add', '.'); g('commit', '-qm', 'two');
  t('changesIn names a file as it is, unquoted', changesIn(repo, 'HEAD~1', 'HEAD'), [{ status: 'A', path: 'é.ts' }]);
  t('changesIn is null, not empty, where git fails', changesIn(repo, 'nowhere', 'HEAD'), null);
}

// ---- the memory it waits for ----
const envIn = (mode, ceiling = '10') => ({ machineValue: (k) => (k === 'lease-kinds' ? `mem=${mode}` : k === 'memory-ceiling-gb' ? ceiling : null), testLockSlots: () => 1, psRows });
const worker = spawn('sleep', ['300'], { stdio: 'ignore' });
let n = 0;
// A fresh store whose only holder is a worker holding `units`.
const store = (units) => {
  process.env.DESK_LEASE_DIR = join(S, `leases-${n++}`);
  if (units) tryAcquire({ kind: 'mem', key: 'worker T-1', units, ttl: 3600, label: 'acme/shop standing T-1', pid: worker.pid, final: true }, { env: envIn('on'), mode: 'on' });
};
const said = [];
const reserve = (env, o = {}) => { said.length = 0; return reserveForLint({ env, cap: 1, label: 'acme/shop base lint on feat/x', say: (l) => said.push(l), ...o }); };
const events = () => readFileSync(join(process.env.DESK_LEASE_DIR, 'leases.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event);
const held = () => list({ env: envIn('on') }).filter((l) => l.key === 'base lint').map((l) => l.units);
try {
  store(2);
  let r = reserve(envIn('on'), { weight: 2, wait: 0.1 });
  t('AC1 at a worker cap of 1, a lint waits for the one worker, whatever weight the repo gives one', !!r.refused && r.id === undefined, true);
  t('AC1 its wait names who holds the budget', said.length === 1 && said[0].startsWith('acme/shop base lint on feat/x waits for 10G of the 10G memory ceiling: ') && said[0].includes(`acme/shop standing T-1 (pid ${worker.pid}, `), true);
  t('AC1 and so does giving up', r.refused.includes('gave up after 0.1s waiting') && r.refused.includes('acme/shop standing T-1'), true);
  r = reserve(envIn('on'), { cap: 5, weight: 2 });
  t('AC1 at a higher cap it runs beside a worker, reserving its share', [!!r.id, held(), said], [true, [2], []]);
  releaseLint({ env: envIn('on'), id: r.id });
  t('and gives it back', held(), []);

  store(10);
  r = reserve(envIn('shadow'));
  t('in shadow it runs at once, saying it would have waited and on whom', [!!r.id, said.length === 1 && said[0].includes('would have waited') && said[0].includes('acme/shop standing T-1')], [true, true]);
  t('and the lease log has the would-refuse', events().includes('would-refuse'), true);
  store(10);
  t('off, it runs as before and reserves nothing', [reserve(envIn('off')), said], [{}, []]);
  t('with no memory ceiling, the same', [reserve(envIn('on', null)), said], [{}, []]);
  store(0);
  tryAcquire({ kind: 'mem', key: 'x', units: 1, ttl: 60, label: 'x', pid: worker.pid, final: true }, { env: envIn('on'), mode: 'on' });
  writeFileSync(join(process.env.DESK_LEASE_DIR, 'leases.json'), '{not json');
  t('an unreadable store never stops the lint, and is said', [reserve(envIn('on')), said.length === 1 && said[0].includes('leases were unreadable')], [{}, true]);
} finally { worker.kill(); }

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
