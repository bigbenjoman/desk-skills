// suite: desk-ci (classify placement, ci-lint secret safety)
// layer: L2
// desk-ci.mjs on fixture workflows: each hosted trigger places its job hosted and cites its line,
// a job with none is placed self-hosted, and ci-lint fails a self-hostable job that receives a
// secret, an environment or id-token, or whose runs-on has no Dependabot branch.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, lint, parseCiConfig } from '../desk/bin/desk-ci.mjs';
import { parseWorkflow, mapping, checkNameOf, unquote, jobSteps, keyOf, blockAfter } from '../desk/bin/workflow-yaml.mjs';
import { runsOnReady } from '../desk/bin/gate.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const placed = (yml, o) => classify(yml, o).map((r) => `${r.job}=${r.placement}@${r.line}`).join(' ');
const linted = (yml, o) => lint(yml, o).map((r) => `${r.job}@${r.line}`).join(' ');

const SELF = "runs-on: ${{ github.actor == 'dependabot[bot]' && 'ubuntu-latest' || 'self-hosted' }}";
const wf = (jobs, head = '') => `name: ci\non: [push]\n${head}jobs:\n${jobs}`;

// GITHUB_TOKEN only: nothing hosted, nothing to lint.
const tokenOnly = wf(`  test:
    ${SELF}
    steps:
      - uses: actions/checkout@v4
      - run: gh pr list
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`);
t('GITHUB_TOKEN only is self-hosted at the job line', placed(tokenOnly), 'test=self-hosted@4');
t('GITHUB_TOKEN only lints clean', linted(tokenOnly), '');

// A job secret.
const jobSecret = wf(`  e2e:
    ${SELF}
    steps:
      - run: npm test
        env:
          API_KEY: \${{ secrets.API_KEY }} # a comment
`);
t('job secret is hosted at its line', placed(jobSecret), 'e2e=hosted@9');
t('job secret reason names it', classify(jobSecret)[0].why, 'secret API_KEY');
t('job secret on a self-hostable job fails lint', linted(jobSecret), 'e2e@9');

// A secret in a run body, on a line the shell reads as a comment: GitHub still expands it.
const runBody = wf(`  build:
    runs-on: self-hosted
    steps:
      - run: |
          # token: \${{ secrets.NPM_TOKEN }}
          npm ci
`);
t('secret inside a run block scalar comment is hosted', placed(runBody), 'build=hosted@8');

// A workflow-level env secret is inherited by every job.
const wfEnv = wf(`  a:
    ${SELF}
    steps: [{ run: 'true' }]
  b:
    runs-on: ubuntu-latest
    steps: [{ run: 'true' }]
`, 'env:\n  SENTRY_DSN: ${{ secrets.SENTRY_DSN }}\n');
t('workflow-level env secret places every job hosted at the env line', placed(wfEnv), 'a=hosted@4 b=hosted@4');
t('inherited reason says so', classify(wfEnv)[0].why, 'secret SENTRY_DSN (inherited workflow-level env)');
t('inherited env secret fails lint only for the self-hostable job', linted(wfEnv), 'a@4');

// An environment.
const env = wf(`  deploy:
    ${SELF}
    environment: production
    steps: [{ run: 'true' }]
`);
t('environment is hosted at its line', placed(env), 'deploy=hosted@6');
t('environment on a self-hostable job fails lint', linted(env), 'deploy@6');

// id-token, job-level and inherited, and a job permissions block that overrides the workflow's.
const idToken = wf(`  oidc:
    ${SELF}
    permissions:
      contents: read
      id-token: write
    steps: [{ run: 'true' }]
  plain:
    ${SELF}
    steps: [{ run: 'true' }]
  scoped:
    ${SELF}
    permissions: { contents: read }
    steps: [{ run: 'true' }]
`, 'permissions:\n  id-token: write\n');
t('id-token job and inherited, job permissions override', placed(idToken), 'oidc=hosted@10 plain=hosted@4 scoped=self-hosted@15');
t('id-token fails lint where it reaches a self-hostable job', linted(idToken), 'plain@4 oidc@10');

// Dependabot branch missing.
const noDependabot = wf(`  unit:
    runs-on: [self-hosted, linux, arm64]
    steps: [{ run: 'true' }]
  matrixed:
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
    runs-on: \${{ matrix.os }}
    steps: [{ run: 'true' }]
  custom:
    strategy:
      matrix:
        include:
          - runner: [self-hosted, macOS]
    runs-on: \${{ matrix.runner }}
    steps: [{ run: 'true' }]
  dynamic:
    runs-on: \${{ vars.RUNNER }}
    steps: [{ run: 'true' }]
`);
t('runs-on with no Dependabot branch fails lint; hosted-only matrix does not', linted(noDependabot), 'unit@5 custom@18 dynamic@21');
t('a job with no hosted trigger is self-hosted whatever runs-on says today', placed(noDependabot), 'unit=self-hosted@4 matrixed=self-hosted@7 custom=self-hosted@13 dynamic=self-hosted@20');

// A postgis service image has no arm64 build.
const postgis = wf(`  integration:
    ${SELF}
    services:
      db:
        image: postgis/postgis:16-3.4
        ports: ['5432:5432']
    steps: [{ run: 'true' }]
`);
t('postgis image is hosted at the image line', placed(postgis), 'integration=hosted@8');
t('postgis reason', classify(postgis)[0].why, 'image postgis/postgis:16-3.4 has no arm64 build');
t('an image alone is not a lint finding', linted(postgis), '');

// A build parity job, by name and by vercel build.
const parity = wf(`  parity:
    name: Vercel parity build
    ${SELF}
    steps: [{ run: 'true' }]
  prod:
    ${SELF}
    steps:
      - run: npx vercel build --prod
`);
t('build parity job is hosted', placed(parity), 'parity=hosted@5 prod=hosted@11');

// A staging URL and a third-party service.
const outside = wf(`  smoke:
    ${SELF}
    steps:
      - run: npx playwright test
        env:
          BASE_URL: https://staging.example.com
  cov:
    ${SELF}
    steps:
      - uses: codecov/codecov-action@v4
  local:
    ${SELF}
    steps:
      - run: curl -fsS http://localhost:3000/health
`);
t('staging URL and service action are hosted, localhost is not', placed(outside), 'smoke=hosted@9 cov=hosted@13 local=self-hosted@14');

// A reusable workflow call: a local one with no secrets is self-hosted (its jobs are placed in its
// own file); one handing over secrets, or one from outside the repo, is hosted.
const reusable = wf(`  call:
    uses: ./.github/workflows/build.yml
  callsecrets:
    uses: ./.github/workflows/deploy.yml
    secrets: inherit
  remote:
    uses: acme/shared/.github/workflows/ci.yml@v1
`);
t('reusable calls', placed(reusable), 'call=self-hosted@5 callsecrets=hosted@8 remote=hosted@10');

// A matrix include written as a flow mapping still reaches runs-on.
const flowInclude = wf(`  legs:
    strategy:
      matrix:
        os: [ubuntu-latest]
        include:
          - { os: self-hosted, node: 20 }
    runs-on: \${{ matrix.os }}
    env:
      T: \${{ secrets.DEPLOY }}
    steps: [{ run: 'true' }]
`);
t('flow-mapping include makes runs-on self-hostable', linted(flowInclude), 'legs@10 legs@12');

// A YAML alias can carry a secret env in from another job.
const alias = wf(`  h:
    runs-on: ubuntu-latest
    env: &shared
      T: \${{ secrets.DEPLOY }}
    steps: [{ run: 'true' }]
  a:
    ${SELF}
    env: *shared
    steps: [{ run: 'true' }]
`);
t('alias job is hosted at the alias line', placed(alias), 'h=hosted@7 a=hosted@11');
t('alias on a self-hostable job fails lint', linted(alias), 'a@11');

// The Dependabot branch must pick a hosted runner, written either way round.
const dependabot = wf(`  inverted:
    runs-on: \${{ github.actor == 'dependabot[bot]' && 'self-hosted' || 'ubuntu-latest' }}
    steps: [{ run: 'true' }]
  negated:
    runs-on: \${{ github.actor != 'dependabot[bot]' && 'self-hosted' || 'ubuntu-latest' }}
    steps: [{ run: 'true' }]
  json:
    runs-on: \${{ fromJSON(github.actor == 'dependabot[bot]' && '["ubuntu-24.04"]' || '["self-hosted","linux"]') }}
    steps: [{ run: 'true' }]
`);
t('a Dependabot branch to self-hosted fails; != and fromJSON forms pass', linted(dependabot), 'inverted@5');

// This repo's own workflows: hosted, or the AWS label its .github/desk-ci.yml declares (DS-1403's
// overflow), so nothing to lint, read with that file or without it.
const ownWf = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows', f), 'utf8');
const own = ownWf('tests.yml');
t('own workflow classifies', placed(own), 'plan=self-hosted@40 types=self-hosted@157 shard=self-hosted@177 bash32_shard=self-hosted@243 tests=self-hosted@292 record=self-hosted@354');
t('own workflow lints clean', linted(own), '');
{
  const cfg = parseCiConfig(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/desk-ci.yml'), 'utf8'));
  const files = ['tests.yml', 'base-tests.yml', 'ci-overflow.yml', 'aws-fallback-watch.yml', 'behaviour-change.yml', 'ci-main-red.yml', 'nightly-macos.yml'];
  t('DS-1403 own desk-ci.yml: one AWS label, no finding, every other workflow kept hosted', `${cfg.awsLabels} ${cfg.findings.length} ${cfg.hostedWorkflows.join(',')}`,
    'studia-linux-arm64-4cpu 0 aws-fallback-watch.yml,behaviour-change.yml,ci-main-red.yml,nightly-macos.yml');
  t('DS-1403 every own workflow lints clean with its AWS label declared', files.map((f) => linted(ownWf(f), { awsLabels: cfg.awsLabels, hostedWorkflow: cfg.hostedWorkflows.includes(f) })).join(''), '');
}

// The bash 3.2 shards start straight after the plan, which runs the bash 3.2 check and builds bash 3.2
// for them; the check fails nothing in the plan, and the tests job fails on it by name.
{
  const { jobs } = parseWorkflow(own);
  const job = (id) => jobs.find((j) => j.id === id);
  const needs = (id) => (job(id).keys.needs?.value ?? '').replace(/[[\]\s]/g, '');
  const step = (id, name) => jobSteps(job(id)).find((s) => unquote(s.name?.value ?? '') === name);
  const outputs = mapping(job('plan').keys.outputs.block);
  const check = step('plan', 'Shell scripts under bash 3.2');
  const aggregate = step('tests', 'Every shard passed');
  t('AC1 the bash 3.2 shards need only the plan', needs('bash32_shard'), 'plan');
  t('AC1 no job but the plan, the type check, the shards and the aggregate', jobs.map((j) => j.id).join(' '), 'plan types shard bash32_shard tests record');
  t('AC1 the plan builds bash 3.2 only when it plans bash 3.2 shards', step('plan', 'Build bash 3.2 for the shards')?.if?.value, "steps.bash32.outputs.matrix != ''");
  t('AC3 a failed shared build fails nothing in the plan', step('plan', 'Build bash 3.2 for the shards')?.['continue-on-error']?.value, 'true');
  t('AC3 each bash 3.2 shard still builds or restores its own, on its PATH', jobSteps(job('bash32_shard')).filter((s) => s.uses?.value === './.github/actions/bash32').map((s) => s.with?.block?.length ?? 0).join(), '0');
  const env = mapping(check.env.block);
  t('AC2 the check runs on every change', check.if?.value, undefined);
  t('AC2 over the chosen shells', env.SHELLS?.value, '${{ steps.scope.outputs.shells }}');
  t('AC5 parsing in Docker only with bash 3.2 shards planned', env.PARSE?.value, "${{ steps.bash32.outputs.matrix != '' }}");
  t('AC4 the check fails nothing in the plan, and is a plan output', `${check?.['continue-on-error']?.value} ${outputs.bash32_check?.value}`, 'true ${{ steps.bash32_check.outcome }}');
  t('AC4 the aggregate reads it and fails naming it', `${mapping(aggregate.env.block).BASH32?.value} ${/\[ "\$BASH32" = success \][^\n]*bash 3\.2 check[^\n]*bad=1/.test(aggregate.run.block.map((l) => l.text).join('\n'))}`,
    '${{ needs.plan.outputs.bash32_check }} true');
  t('AC4 the aggregate needs the plan', needs('tests'), 'plan,types,shard,bash32_shard');
  t('DS-1347 the aggregate fails naming a type check that did not pass', `${mapping(aggregate.env.block).TYPES?.value} ${/\[ "\$TYPES" = success \][^\n]*type check[^\n]*bad=1/.test(aggregate.run.block.map((l) => l.text).join('\n'))}`,
    '${{ needs.types.result }} true');
}
t('own nightly, red-main and base workflows lint clean', linted(ownWf('nightly-macos.yml')) + linted(ownWf('ci-main-red.yml')) + linted(ownWf('base-tests.yml')), '');

// The feature-base run: a push to feat/** calls tests.yml, so each of its checks reports as
// `<caller job> / <called job>` and none is the required `tests`.
{
  const base = parseWorkflow(ownWf('base-tests.yml')), called = parseWorkflow(own);
  const push = mapping(base.on.block).push;
  t('AC1 the base workflow runs on each push to feat/** and on no other event', `${Object.keys(mapping(base.on.block)).join()} ${push && mapping(push.block).branches?.value}`, "push ['feat/**']");
  t('AC1 a gate job, then one job calling tests.yml', base.jobs.map((j) => `${j.id}=${unquote(j.keys.uses?.value ?? '')}`).join(' '), 'gate= base=./.github/workflows/tests.yml');
  t('AC1 tests.yml accepts the call', 'workflow_call' in mapping(called.on.block), true);
  const suite = base.jobs.find((j) => j.id === 'base');
  const checks = [suite].flatMap((j) => called.jobs.map((c) => `${checkNameOf(j)} / ${checkNameOf(c)}`));
  t('AC2 none of its checks is the required tests, and its suite reports as base tests / tests', `${checks.includes('tests')} ${checks.includes('base tests / tests')} ${base.jobs.map(checkNameOf).includes('tests')}`, 'false true false');
  // The plan's scope step, its script run with a stub node that prints the command it was given.
  const steps = jobSteps(called.jobs.find((j) => j.id === 'plan'));
  const scope = steps.find((s) => s.id?.value === 'scope');
  const stub = scratch('desk-ci-stub-');
  writeFileSync(join(stub, 'node'), '#!/bin/sh\necho "node $*"\n', { mode: 0o755 });
  const planFor = (REF) => execFileSync('bash', ['-c', scope.run.block.map((l) => l.text).join('\n')], { env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, EVENT: 'push', REF }, encoding: 'utf8' }).trim();
  t('DS-1364 a push plans its suites with --push and the pushed ref', planFor('refs/heads/feat/x'), 'node tests/scope_sections.mjs --push refs/heads/feat/x --github-output');
  t('DS-1364 the scope step is given the pushed ref', mapping(scope.env.block).REF?.value, '${{ github.ref }}');
  // The checkout's fetch-depth expression, evaluated for a pull request, a push to main and one to a feature base.
  const depth = mapping(steps.find((s) => unquote(s.uses?.value ?? '').startsWith('actions/checkout')).with.block)['fetch-depth'].value;
  const depthFor = (event, ref) => new Function(`return (${depth.replace(/^\$\{\{|\}\}$/g, '').replace(/github\.event_name/g, JSON.stringify(event)).replace(/github\.ref/g, JSON.stringify(ref))});`)();
  t('DS-1364 a push to a feature base checks out full history, others two commits', [['pull_request', 'refs/pull/1/merge'], ['push', 'refs/heads/main'], ['push', 'refs/heads/feat/x']].map(([e, r]) => depthFor(e, r)).join(' '), '2 2 0');
  // GitHub keeps one run going and one pending per concurrency group, a newer push replacing
  // the pending one; cancel-in-progress false lets the started one finish.
  const group = base.concurrency && mapping(base.concurrency.block);
  t('DS-1358 AC1 one group per base, and a started run is never cancelled', `${unquote(group?.group?.value ?? '')} ${group?.['cancel-in-progress']?.value}`, 'base-tests-${{ github.ref }} false');
  const calledGroup = called.concurrency && mapping(called.concurrency.block);
  t('DS-1358 AC2 the group is keyed on the pushed ref alone, not shared with tests.yml\'s', /github\.ref\b/.test(group?.group?.value ?? '') && !/run_id|sha|event_name/.test(group?.group?.value ?? '') && unquote(calledGroup?.group?.value ?? '') !== unquote(group?.group?.value ?? ''), true);
}

// DS-1359: tests.yml's concurrency, evaluated for each kind of run. GitHub keeps one run in progress and
// one waiting per group, and a run joining it replaces the waiting one; cancel-in-progress also cancels
// the one in progress. The expressions are evaluated as GitHub does: == and != ignore case on strings,
// && and || return an operand, and null renders as an empty string. Anything else they use throws.
{
  const wfl = parseWorkflow(own).lines;
  const at = wfl.findIndex((l) => l.indent === 0 && keyOf(l)?.key === 'concurrency');
  const conc = mapping(blockAfter(wfl, at));
  const expr = (src, github) => {
    const toks = src.match(/'(?:[^']|'')*'|[\w.-]+|==|!=|&&|\|\||[()!]|\S/g) ?? [];
    let i = 0;
    const eq = (a, b) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const primary = () => {
      const tk = toks[i++];
      if (tk === '(') { const v = or(); if (toks[i++] !== ')') throw new Error(`unclosed ( in ${src}`); return v; }
      if (tk === '!') return !primary();
      if (tk?.startsWith("'")) return tk.slice(1, -1).replace(/''/g, "'");
      if (!/^github(\.[\w-]+)*$/.test(tk ?? '')) throw new Error(`unexpected ${tk} in ${src}`);
      return tk.split('.').slice(1).reduce((o, k) => o?.[k], github) ?? null;
    };
    const cmp = () => {
      const a = primary();
      if (toks[i] !== '==' && toks[i] !== '!=') return a;
      const op = toks[i++];
      return eq(a, primary()) === (op === '==');
    };
    const and = () => { let v = cmp(); while (toks[i] === '&&') { i++; const r = cmp(); if (v) v = r; } return v; };
    const or = () => { let v = and(); while (toks[i] === '||') { i++; const r = and(); if (!v) v = r; } return v; };
    const v = or();
    if (i !== toks.length) throw new Error(`unexpected ${toks[i]} in ${src}`);
    return v;
  };
  const value = (k, github) => unquote(conc[k]?.value ?? '').replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_, e) => String(expr(e, github) ?? ''));
  const of = (github) => `${value('group', github)} cancel=${value('cancel-in-progress', github)}`;
  const push = (ref, run) => ({ event_name: 'push', ref, run_id: run, event: {} });
  const pr = (n, run) => ({ event_name: 'pull_request', ref: `refs/pull/${n}/merge`, run_id: run, event: { pull_request: { number: n } } });
  t('DS-1359 AC1 every push to main joins one group that never cancels the run in progress',
    [of(push('refs/heads/main', 101)), of(push('refs/heads/main', 102)), of(push('refs/heads/main', 103))].join(' | '),
    'tests-main cancel=false | tests-main cancel=false | tests-main cancel=false');
  t('DS-1359 AC2 a pull request keeps its own group, which cancels the run on its old head',
    [of(pr(7, 201)), of(pr(7, 202)), of(pr(8, 203))].join(' | '), 'tests-7 cancel=true | tests-7 cancel=true | tests-8 cancel=true');
  t('DS-1359 a feature base push calling tests.yml keeps a group of its own', of(push('refs/heads/feat/DS-1305-x', 301)), 'tests-301 cancel=false');
}

// A draft PR runs no job, so `tests` reads skipped; marking it ready runs them. The condition is true on a
// push and a workflow_call, which carry no pull_request, so main and a feature base run every job.
{
  const called = parseWorkflow(own);
  const on = mapping(called.on.block);
  const types = String(mapping(on.pull_request?.block ?? []).types?.value ?? '').replace(/[[\]\s]/g, '').split(',').sort().join(' ');
  t('DS-1367 AC2 AC4 tests.yml runs on a PR marked ready as well as each push to it', types, 'opened ready_for_review reopened synchronize');
  t('DS-1367 AC5 tests.yml still runs on a push to main and as a call', `${mapping(on.push?.block ?? []).branches?.value} ${'workflow_call' in on}`, '[main] true');
  const ifs = Object.fromEntries(called.jobs.map((j) => [j.id, j.keys.if?.value ?? '']));
  const DRAFT = 'github.event.pull_request.draft != true';
  t('DS-1367 AC1 plan, which every other job needs, is skipped on a draft', ifs.plan, DRAFT);
  t('DS-1367 AC1 the tests aggregate, which runs always, is skipped on a draft', ifs.tests, `always() && ${DRAFT}`);
  t('DS-1367 AC1 the type check, which needs nothing, is skipped on a draft', ifs.types, DRAFT);
  t('DS-1367 AC1 every other job waits on plan', called.jobs.filter((j) => j.id !== 'plan' && j.id !== 'types').every((j) => /\bplan\b/.test(String(j.keys.needs?.value ?? ''))), true);
  // The merge driver holds a draft-era skip only where marking ready reruns its check (gate.mjs runsOnReady).
  const wfs = ['tests.yml', 'behaviour-change.yml'].map((f) => ({ file: `.github/workflows/${f}`, text: ownWf(f) }));
  // No runId, so a check no workflow read reports would read false: true means its workflow was found.
  const onReady = (name) => runsOnReady({ name, status: 'completed', conclusion: 'skipped', runId: null }, wfs);
  t('DS-1367 AC3 the merge driver reads tests and behaviour change as rerun on marking ready', `${onReady('tests')} ${onReady('behaviour change')}`, 'true true');
}

// The gate decides whether the pushed feat/** branch is a batch base before the suite runs (main's
// #2284, which replaced DS-1366's guard). Its step, run as the runner runs it (bash -e -o pipefail)
// against a stub gh that answers the two PR reads from the environment: PRs into the branch (INTO, a
// count) and open PRs from it (HEADS, "<base>\t<title>" lines, from the second read on when HEADS_LATE
// is set), FAIL failing them.
{
  const base = parseWorkflow(ownWf('base-tests.yml'));
  const suite = base.jobs.find((j) => j.id === 'base');
  // Fail safe: the suite is skipped only on the gate's explicit false, never when the gate failed or
  // answered nothing.
  t('the suite needs the gate and runs unless it answered false', `${suite.keys.needs?.value} ${unquote(suite.keys.if?.value ?? '')}`,
    "gate ${{ !cancelled() && needs.gate.outputs.run != 'false' }}");
  t('DS-1366 AC2 the suite check keeps its name', checkNameOf(suite), 'base tests');
  const gate = base.jobs.find((j) => j.id === 'gate');
  const body = (jobSteps(gate).find((s) => s.id?.value === 'decide')?.run?.block ?? []).map((l) => l.text).join('\n');
  const dir = scratch('desk-base-gate-');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/bash
case "$*" in
  *state=all*) [ -n "$FAIL" ] && exit 1; echo "\${INTO:-0}" ;;
  *state=open*) n=$(cat "$CALLS" 2>/dev/null || echo 0); echo $((n + 1)) > "$CALLS"
    { [ -z "$HEADS_LATE" ] || [ "$n" -ge 1 ]; } && [ -n "$HEADS" ] && printf '%b\\n' "$HEADS"; exit 0 ;;
esac
`, { mode: 0o755 });
  let runs = 0;
  const decide = (env) => {
    const out = join(dir, `out${++runs}`);
    writeFileSync(out, '');
    const log = execFileSync('bash', ['-e', '-o', 'pipefail', '-c', body], { encoding: 'utf8', env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GITHUB_OUTPUT: out, CALLS: join(dir, `calls${runs}`),
      REPO: 'acme/w', OWNER: 'acme', BRANCH: 'feat/DS-9-x', DEFAULT: 'main', CREATED: 'false', WAIT: '0', ...env } });
    return `${readFileSync(out, 'utf8').trim()} ${log.trim().split('\n').pop().replace(/^feat\/DS-9-x: /, '')}`;
  };
  t('a branch some PR merges into is a batch base: the suite runs', decide({ INTO: '1', HEADS: 'main\\tDS-9: promote feat/DS-9-x to main' }),
    'run=true the suite runs: a PR merges into it, so it is a batch base');
  t('a ticket branch whose open PR goes into a feature base skips the suite', decide({ HEADS: 'feat/DS-1-base\\tfeat(x): DS-9 a thing' }),
    'run=false no suite: it is a ticket branch: its open PR runs tests, and no PR merges into it');
  t('a ticket branch whose open PR goes into main skips the suite', decide({ HEADS: 'main\\tfix(y): DS-9 another' }),
    'run=false no suite: it is a ticket branch: its open PR runs tests, and no PR merges into it');
  t('a base with only its promotion PR open still runs the suite', decide({ HEADS: 'main\\tDS-9: promote feat/DS-9-x to main' }),
    'run=true the suite runs: its open PR into main is a promotion ("DS-9: promote feat/DS-9-x to main")');
  t('a base whose promotion PR has the ticketless title (no key) still runs the suite', decide({ HEADS: 'main\\tfeat: promote feat/DS-9-x to main' }),
    'run=true the suite runs: its open PR into main is a promotion ("feat: promote feat/DS-9-x to main")');
  t('a branch with no PR at all runs the suite', decide({}), 'run=true the suite runs: no open PR is from it, so it may be a batch base');
  t('a PR read that fails runs the suite', decide({ FAIL: '1' }), 'run=true the suite runs: the PRs into it could not be read');
  t('a branch just created is read again, and a ticket PR opened meanwhile skips the suite',
    decide({ CREATED: 'true', HEADS_LATE: '1', HEADS: 'main\\tfeat(z): DS-9 z' }), 'run=false no suite: it is a ticket branch: its open PR runs tests, and no PR merges into it');
  t('an existing branch with no open PR is not read again', decide({ HEADS_LATE: '1', HEADS: 'main\\tfeat(z): DS-9 z' }),
    'run=true the suite runs: no open PR is from it, so it may be a batch base');
}

// A repo's declared AWS runner labels (.github/desk-ci.yml) are its cloud runners: a job that can
// land only on one of them, or on a GitHub-hosted label, may receive a secret.
const VPA = { awsLabels: ['voicepa-linux-arm64', 'voicepa-linux-arm64-8cpu'] };
const secretJob = (runsOn) => wf(`  j:
    runs-on: ${runsOn}
    steps:
      - run: npm test
        env:
          DATABASE_URL: \${{ secrets.DATABASE_URL }}
`);
const awsList = '[self-hosted, voicepa-linux-arm64]';
t('AC1 a secret on a declared AWS label lints clean', linted(secretJob(awsList), VPA), '');
t('AC2 a choice of a declared AWS label or a hosted one lints clean',
  linted(secretJob(`\${{ github.event_name == 'pull_request' && 'ubuntu-latest' || fromJSON('["self-hosted","voicepa-linux-arm64"]') }}`), VPA), '');
t('AC3 the same job with nothing declared is reported as today', linted(secretJob(awsList)), 'j@5 j@9');
t('AC3 the finding text is unchanged', lint(secretJob(awsList))[1].problem, 'can run self-hosted but receives secret DATABASE_URL');
t('AC4 a choice that can pick bare self-hosted is reported',
  linted(secretJob(`\${{ vars.X == 'on' && 'self-hosted' || fromJSON('["self-hosted","voicepa-linux-arm64"]') }}`), VPA), 'j@5 j@9');
t('AC4 an undeclared self-hosted label is reported', linted(secretJob('[self-hosted, voicepa-linux-amd64]'), VPA), 'j@5 j@9');
t('AC5 a label from vars is reported', linted(secretJob('${{ vars.RUNNER }}'), VPA), 'j@5 j@9');
t('AC5 a label built from inputs is reported',
  linted(secretJob(`\${{ fromJSON(format('["self-hosted","{0}"]', inputs.label)) }}`), VPA), 'j@5 j@9');
t('AC6 a declared label with an undeclared one is reported', linted(secretJob('[self-hosted, voicepa-linux-arm64, gpu]'), VPA), 'j@5 j@9');
t('a runner group is reported whatever is declared', linted(secretJob('\n      group: aws\n      labels: [voicepa-linux-arm64]'), VPA), 'j@5 j@11');
t('environment and id-token on a declared AWS label lint clean', linted(wf(`  d:
    runs-on: [self-hosted, voicepa-linux-arm64]
    environment: production
    permissions:
      id-token: write
    steps: [{ run: 'true' }]
`), VPA), '');

// AC7: the bare self-hosted label and a GitHub-hosted one are not AWS runner labels.
const cfg = parseCiConfig('# AWS runners\naws-runner-labels: [voicepa-linux-arm64, self-hosted]\nhosted-workflows:\n  - .github/workflows/release.yml\n  - "nightly.yml"\n');
t('AC7 config names the bad label and its line', cfg.findings.map((f) => `${f.line} ${f.problem}`).join('; '), '2 self-hosted is the bare self-hosted label, not an AWS runner label');
t('AC7 the bad label is not declared', cfg.awsLabels.join(','), 'voicepa-linux-arm64');
t('hosted-workflows are read by file name', cfg.hostedWorkflows.join(','), 'release.yml,nightly.yml');
t('AC7 a GitHub-hosted label in a block list', parseCiConfig('aws-runner-labels:\n  - ubuntu-24.04-arm\n').findings.map((f) => `${f.line} ${f.problem}`).join(''), '2 ubuntu-24.04-arm is a GitHub-hosted label, not an AWS runner label');

// AC8: classify names the declared AWS label a job runs on today.
t('AC8 placed by its secret, on an AWS label today', classify(secretJob(awsList), VPA)[0].why, 'secret DATABASE_URL, which the AWS runners take (runs-on today: AWS runner voicepa-linux-arm64)');
const noSecret = wf(`  unit:
    runs-on: [self-hosted, voicepa-linux-arm64]
    steps: [{ run: 'true' }]
`);
t('AC8 aws, on an AWS label today', classify(noSecret, VPA)[0].why, 'no hosted trigger (runs-on today: AWS runner voicepa-linux-arm64)');
t('AC9 with nothing declared, classify reads as today', classify(noSecret)[0].why, 'no hosted trigger (runs-on today: [self-hosted, voicepa-linux-arm64])');

// AC10: the runs-on forms Voice PA, PR Ninja and Forewatt use, each with its labels declared.
const fallback = (label) => `\${{ fromJSON(((github.event.pull_request && github.event.pull_request.head.repo.full_name != github.repository) || vars.DESK_AWS_FALLBACK == 'on') && '"ubuntu-latest"' || format('["self-hosted","${label}{0}"]', fromJSON(github.run_attempt) >= 3 && '-on-demand' || '')) }}`;
t('AC10 Voice PA ci.yml:141', linted(secretJob(fallback('voicepa-linux-arm64')), VPA), '');
t('AC10 Voice PA 8cpu', linted(secretJob(fallback('voicepa-linux-arm64-8cpu')), VPA), '');
t('AC10 Voice PA names both labels it runs on today', classify(secretJob(fallback('voicepa-linux-arm64')), VPA)[0].why,
  'secret DATABASE_URL, which the AWS runners take (runs-on today: AWS runner voicepa-linux-arm64, voicepa-linux-arm64-on-demand)');
t('AC10 Voice PA with nothing declared is reported', linted(secretJob(fallback('voicepa-linux-arm64'))), 'j@5 j@9');
const PRN = { awsLabels: ['prninja-linux-arm64'] };
t('AC10 PR Ninja validate-prs.yml:62', linted(secretJob(`\${{ vars.DESK_AWS_FALLBACK == 'on' && 'ubuntu-latest' || fromJSON(format('["self-hosted","prninja-linux-arm64{0}"]', fromJSON(github.run_attempt) >= 3 && '-on-demand' || '')) }}`), PRN), '');
t('AC10 PR Ninja on its on-demand label', linted(secretJob(`\${{ vars.DESK_AWS_FALLBACK == 'on' && 'ubuntu-latest' || fromJSON('["self-hosted","prninja-linux-arm64-on-demand"]') }}`), PRN), '');
const FW = { awsLabels: ['forewatt-linux-arm64', 'forewatt-linux-arm64-8cpu', 'forewatt-linux-arm64-on-demand'] };
t('Forewatt api-ci.yml:20', linted(secretJob(fallback('forewatt-linux-arm64')), FW), '');
const smoke = (label) => wf(`  smoke:
    strategy:
      matrix:
        label: [forewatt-linux-arm64, ${label}]
    runs-on: [self-hosted, "\${{ matrix.label }}\${{ fromJSON(github.run_attempt) >= 3 && '-on-demand' || '' }}"]
    environment: ci-runners
    steps: [{ run: 'true' }]
`);
t('Forewatt ci-runners-smoke.yml:78, matrix label plus suffix', linted(smoke('forewatt-linux-arm64-8cpu'), FW), '');
t('a matrix label the repo has not declared is reported', linted(smoke('forewatt-linux-x64'), FW), 'smoke@8 smoke@9');
t('a vars value in the label itself is still a label source',
  linted(secretJob(`\${{ fromJSON(format('["self-hosted","voicepa-linux-arm64{0}"]', vars.SUFFIX)) }}`), VPA), 'j@5 j@9');
const inlineMatrix = (matrix) => wf(`  m:
    strategy:
      matrix: ${matrix}
    runs-on: \${{ matrix.label }}
    steps:
      - run: npm test
        env:
          DATABASE_URL: \${{ secrets.DATABASE_URL }}
`);
t('an inline matrix axis is one leg per value, so its bare self-hosted leg is reported',
  linted(inlineMatrix('{ label: [self-hosted, voicepa-linux-arm64] }'), VPA), 'm@7 m@11');
t('a quoted bracket in a sibling axis does not hide the runner axis',
  linted(inlineMatrix(`{ note: ['a[b'], label: [self-hosted, voicepa-linux-arm64] }`), VPA), 'm@7 m@11');
t('an inline include entry is one label set', linted(inlineMatrix('{ include: [{ label: [self-hosted, voicepa-linux-arm64] }] }'), VPA), '');
// A computed include can add any label, so a static axis beside it does not settle where the job runs.
const computedInc = (include) => wf(`  m:
    strategy:
      matrix:
        label: [voicepa-linux-arm64]
        include: ${include}
    runs-on: \${{ matrix.label }}
    steps:
      - run: npm test
        env:
          DATABASE_URL: \${{ secrets.DATABASE_URL }}
`);
const fromNeeds = '${{ fromJSON(needs.prepare.outputs.extra) }}';
t('a computed include beside a declared axis is reported', linted(computedInc(fromNeeds), VPA), 'm@9 m@13');
t('a computed include finding names the secret', lint(computedInc(fromNeeds), VPA).at(-1).problem, 'can run self-hosted but receives secret DATABASE_URL');
t('a computed include item in a flow list is reported', linted(computedInc(`[${fromNeeds}]`), VPA), 'm@9 m@13');
t('a computed include item in a block list is reported', linted(computedInc(`\n          - ${fromNeeds}`), VPA), 'm@10 m@14');
t('a quoted computed include is reported', linted(computedInc(`'${fromNeeds}'`), VPA), 'm@9 m@13');
t('a quoted computed include item in a flow list is reported', linted(computedInc(`["${fromNeeds}"]`), VPA), 'm@9 m@13');
t('a quoted computed include item in a block list is reported', linted(computedInc(`\n          - "${fromNeeds}"`), VPA), 'm@10 m@14');
t('a computed include on the line after its key is reported', linted(computedInc(`\n          ${fromNeeds}`), VPA), 'm@10 m@14');
t('a computed include written as a block scalar is reported', linted(computedInc(`>-\n          ${fromNeeds}`), VPA), 'm@10 m@14');
t('a computed include in a flow matrix over several lines is reported',
  linted(inlineMatrix(`{\n        include: "${fromNeeds}",\n        label: [voicepa-linux-arm64]\n      }`), VPA), 'm@10 m@14');
t('a computed include in a flow matrix that opens below its key is reported',
  linted(inlineMatrix(`\n        { label: [voicepa-linux-arm64],\n          include: "${fromNeeds}" }`), VPA), 'm@9 m@13');
t('a computed include in a flow matrix continued at its key\'s own indent is reported',
  linted(inlineMatrix(`{ label: [voicepa-linux-arm64],\n      include: "${fromNeeds}" }`), VPA), 'm@8 m@12');
t('a computed include item in a flow list below its key is reported', linted(computedInc(`\n          [ "${fromNeeds}" ]`), VPA), 'm@10 m@14');
const aliased = (include) => wf(`  a:
    strategy:
      matrix:
        label: [ubuntu-latest]
        include: &extra [{ label: self-hosted }]
    runs-on: \${{ matrix.label }}
    steps: [{ run: 'true' }]
${computedInc(include).split('\n').slice(3).join('\n')}`);
t('an include written as a YAML alias is reported', linted(aliased('*extra'), VPA), 'a@9 m@15 m@16 m@20');
t('an include item written as a YAML alias is reported', linted(aliased('\n          - *extra'), VPA), 'a@9 m@16 m@17 m@21');
t('an include entry merged in with a YAML merge key is reported', linted(aliased('\n          - <<: *extra'), VPA), 'a@9 m@16 m@17 m@21');
t('a * in a quoted matrix value is not an alias',
  linted(computedInc('[]').replace('include: []', `note: ['see *details', "and *more"]`), VPA), '');
t('a hosted-workflows job with a quoted * and no labels declared lints clean',
  linted(computedInc('[]').replace('include: []', `note: ['see *details']`).replace('[voicepa-linux-arm64]', '[ubuntu-latest]'), { hostedWorkflow: true }), '');
t('an alias between two plain values with apostrophes is still an alias',
  linted(aliased(`*extra\n        note: [don't, won't]`).replace('label: [voicepa-linux-arm64]', "pre: [it's]\n        label: [voicepa-linux-arm64]"), VPA), 'a@9 m@16 m@18 m@22');
t('an alias after a plain value with a quote inside it is still an alias',
  linted(aliased(`*extra\n        note: ['stable']`).replace('label: [voicepa-linux-arm64]', "pre: [it's the '90s]\n        label: [voicepa-linux-arm64]"), VPA), 'a@9 m@16 m@18 m@22');
t('an alias after a compact quoted key in a flow matrix is reported',
  lint(inlineMatrix('{ label: [ubuntu-latest], "include":*extra }').replace('  m:', `  a:
    strategy:
      matrix:
        include: &extra [{ label: self-hosted }]
    runs-on: ubuntu-latest
    steps: [{ run: 'true' }]
  m:`), { hostedWorkflow: true }).some((r) => r.job === 'm' && /hosted-workflows/.test(r.problem)), true);
const hostedInc = computedInc(fromNeeds).replace('[voicepa-linux-arm64]', '[ubuntu-latest]');
t('AC9 with nothing declared, a computed include is read as before', linted(hostedInc), '');
t('with labels declared, a computed include beside a hosted axis is reported', linted(hostedInc, VPA), 'm@9 m@13');
t('a computed include in an inline matrix is reported',
  linted(inlineMatrix(`{ label: [voicepa-linux-arm64], include: "${fromNeeds}" }`), VPA), 'm@7 m@11');
t('an include field inside an inline axis value is not the matrix\'s',
  linted(inlineMatrix(`{ label: [ubuntu-latest], cfg: [{ include: "${fromNeeds}" }] }`)), '');
t('an include field inside a block axis value is not the matrix\'s', linted(wf(`  m:
    strategy:
      matrix:
        os: [ubuntu-latest]
        cfg:
          - include: ${fromNeeds}
    runs-on: \${{ matrix.os }}
    steps:
      - run: npm test
        env:
          DATABASE_URL: \${{ secrets.DATABASE_URL }}
`)), '');
t('a static include beside a declared axis lints clean', linted(computedInc('[{ label: voicepa-linux-arm64-8cpu }]'), VPA), '');
t('a computed exclude only removes, so it lints clean', linted(computedInc('[]').replace('include: []', `exclude: ${fromNeeds}`), VPA), '');

// A flow list may run on over several lines, its closing bracket at the key's own indent.
const multiline = (labels) => secretJob(`[\n${labels.map((l) => `      ${l}`).join(',\n')}\n    ]`);
t('a runs-on list over several lines on a hosted label lints clean', linted(multiline(['ubuntu-latest'])) + linted(multiline(['ubuntu-latest']), VPA), '');
t('a runs-on list over several lines on a declared label lints clean', linted(multiline(['self-hosted', 'voicepa-linux-arm64']), VPA), '');
const multiCfg = parseCiConfig('aws-runner-labels: [\n  voicepa-linux-arm64,\n  self-hosted\n]\nhosted-workflows: [\n  release.yml\n]\n');
t('a config list over several lines is read whole', `${multiCfg.awsLabels} ${multiCfg.hostedWorkflows} ${multiCfg.findings.length}`, 'voicepa-linux-arm64 release.yml 1');
t('a config list continued at the key\'s own indent is read whole', parseCiConfig('hosted-workflows: [release.yml,\nnightly.yml]\n').hostedWorkflows.join(','), 'release.yml,nightly.yml');

// AC9: with no AWS labels declared, an expression reads as it always has: a quoted literal counts.
const tagged = secretJob(`\${{ startsWith(github.ref, 'refs/tags') && 'macos-latest' || 'ubuntu-latest' }}`);
t('AC9 a quoted literal in an expression is a label when nothing is declared', linted(tagged), 'j@5 j@9');
t('the same expression with labels declared picks only hosted labels', linted(tagged, VPA), '');

// AC13: the Dependabot branch is needed only where runs-on can pick an undeclared self-hosted label.
t('AC13 no Dependabot branch on a declared AWS label', linted(noSecret, VPA), '');
t('AC13 still needed on an undeclared label', linted(noSecret), 'unit@5');
t('a Dependabot branch to a declared AWS label passes',
  linted(wf(`  u:\n    runs-on: \${{ github.actor == 'dependabot[bot]' && 'voicepa-linux-arm64' || 'self-hosted' }}\n    steps: [{ run: 'true' }]\n`), VPA), '');

// AC11 and AC12: a workflow kept on GitHub-hosted runners.
const keptHosted = wf(`  ok:
    runs-on: ubuntu-latest
    steps: [{ run: 'true' }]
  aws:
    runs-on: [self-hosted, voicepa-linux-arm64]
    steps: [{ run: 'true' }]
  call:
    uses: ./.github/workflows/build.yml
`);
const HOSTED = { ...VPA, hostedWorkflow: true };
t('AC11 a hosted workflow job that can leave GitHub-hosted runners is a finding', linted(keptHosted, HOSTED), 'aws@8');
t('AC11 the finding names the config', lint(keptHosted, HOSTED)[0].problem, 'is in a workflow listed under hosted-workflows in .github/desk-ci.yml but runs-on can pick a runner that is not GitHub-hosted');
t('AC12 every job of a hosted workflow is placed hosted', placed(keptHosted, HOSTED), 'ok=hosted@4 aws=hosted@7 call=hosted@10');
t('AC12 the reason is hosted-workflows', classify(keptHosted, HOSTED)[0].why, 'hosted-workflows (.github/desk-ci.yml)');

// Placement on a repo's AWS runners: every job goes aws, except one kept hosted by name or needing x64.
const VPA_X64 = { ...VPA, x64Labels: ['voicepa-linux-x64'], awsLabels: [...VPA.awsLabels, 'voicepa-linux-x64'] };
t('placement AC1 a secret-bearing job is aws at the secret line', placed(secretJob(awsList), VPA), 'j=aws@9');
t('placement AC1 the reason names the secret', classify(secretJob('ubuntu-latest'), VPA)[0].why, 'secret DATABASE_URL, which the AWS runners take');
const prodDeploy = wf(`  deploy:
    runs-on: ubuntu-latest
    environment: production
    permissions:
      id-token: write
    steps: [{ run: 'true' }]
`);
t('placement AC2 a production deploy with id-token is aws', placed(prodDeploy, VPA), 'deploy=aws@6');
t('placement AC3 an image with no arm64 build stays hosted at the image line', placed(postgis, VPA), 'integration=hosted@8');
t('placement AC3 the reason names the image and the arm64 runners', classify(postgis, VPA)[0].why,
  'needs x64: image postgis/postgis:16-3.4 has no arm64 build, and the repo\'s AWS runners are arm64');
t('placement AC4 x64 parity stays hosted with no x64 label', placed(parity, VPA), 'parity=hosted@5 prod=hosted@11');
t('placement AC4 the reason says it needs x64', classify(parity, VPA)[0].why,
  'needs x64: production x64 build parity (name: Vercel parity build), and the repo\'s AWS runners are arm64');
t('placement AC4 with an x64 label declared, parity is aws', placed(parity, VPA_X64), 'parity=aws@5 prod=aws@11');
t('placement AC4 on the x64 label', classify(parity, VPA_X64)[1].why, 'needs x64: production x64 build parity (vercel build), on AWS x64 runner voicepa-linux-x64');
t('placement AC5 a job with no hosted trigger is aws, one that can pick macOS hosted', placed(noDependabot, VPA), 'unit=aws@4 matrixed=hosted@11 custom=hosted@18 dynamic=aws@20');
t('placement a macOS leg needs macOS', classify(noDependabot, VPA)[1].why, 'needs macOS or Windows: runs-on macos-latest, and the repo\'s AWS runners are Linux');
t('placement a self-hosted macOS label needs macOS too', classify(noDependabot, VPA_X64)[2].why, 'needs macOS or Windows: runs-on macOS, and the repo\'s AWS runners are Linux');
const parityCalls = wf(`  production-build:
    uses: acme/shared/.github/workflows/build.yml@v1
  prod-build:
    uses: ./.github/workflows/build.yml
`);
t('placement a reusable call named like parity is placed as a call, not on an x64 label', placed(parityCalls, VPA_X64), 'production-build=hosted@5 prod-build=aws@7');
t('placement a local call named like parity is placed in its own file', classify(parityCalls, VPA_X64)[1].why, 'calls ./.github/workflows/build.yml: no hosted trigger here; its own jobs are placed in that file');
t('placement AC5 reasons that kept a job hosted no longer do', placed(outside, VPA) + ' ' + placed(alias, VPA), 'smoke=aws@9 cov=aws@13 local=aws@14 h=aws@7 a=aws@11');
t('placement a local reusable call is aws, an outside one hosted', placed(reusable, VPA), 'call=aws@5 callsecrets=aws@8 remote=hosted@10');
t('placement AC6 a hosted workflow stays hosted', placed(keptHosted, { ...HOSTED, x64Labels: [] }), 'ok=hosted@4 aws=hosted@7 call=hosted@10');
t('placement AC8 with no labels declared, placement is as before', placed(postgis) + ' ' + placed(parity) + ' ' + placed(noDependabot),
  'integration=hosted@8 parity=hosted@5 prod=hosted@11 unit=self-hosted@4 matrixed=self-hosted@7 custom=self-hosted@13 dynamic=self-hosted@20');
const x64Cfg = parseCiConfig('aws-runner-labels: [voicepa-linux-arm64]\naws-x64-runner-labels:\n  - voicepa-linux-x64\n  - ubuntu-latest\n');
t('aws-x64-runner-labels are AWS labels and x64', `${x64Cfg.awsLabels.join(',')} | ${x64Cfg.x64Labels.join(',')}`, 'voicepa-linux-arm64,voicepa-linux-x64 | voicepa-linux-x64');
t('a GitHub-hosted label under aws-x64-runner-labels is a finding', x64Cfg.findings.map((f) => `${f.job}:${f.line} ${f.problem}`).join(''), 'aws-x64-runner-labels:4 ubuntu-latest is a GitHub-hosted label, not an AWS runner label');
t('a secret on an x64 label lints clean', linted(secretJob('[self-hosted, voicepa-linux-x64]'), x64Cfg), '');

// The CLI reads .github/desk-ci.yml from the repo holding the workflows.
const repo = scratch('desk-ci-repo-');
try {
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/ci.yml'), secretJob(awsList));
  writeFileSync(join(repo, '.github/workflows/release.yml'), keptHosted);
  const bin = join(dirname(fileURLToPath(import.meta.url)), '../desk/bin/desk-ci.mjs');
  const run = (cmd) => { try { return { status: 0, out: execFileSync(process.execPath, [bin, cmd], { cwd: repo, encoding: 'utf8' }) }; } catch (e) { return { status: e.status, out: String(e.stdout) }; } };
  const before = run('ci-lint');
  t('AC9 with no desk-ci.yml the CLI reports as today', before.out.split('\n').filter((l) => / {2}j {2}/.test(l)).length, 2);
  writeFileSync(join(repo, '.github/desk-ci.yml'), 'aws-runner-labels: [voicepa-linux-arm64, ubuntu-latest]\nhosted-workflows: [release.yml]\n');
  const after = run('ci-lint');
  t('cli ci-lint names the config label and the hosted-workflows job, nothing for the AWS job', after.out.trim().split('\n').join(' | '),
    '.github/desk-ci.yml:1  aws-runner-labels  ubuntu-latest is a GitHub-hosted label, not an AWS runner label | .github/workflows/release.yml:8  aws  is in a workflow listed under hosted-workflows in .github/desk-ci.yml but runs-on can pick a runner that is not GitHub-hosted | summary: findings=2');
  t('cli ci-lint fails on those', after.status, 1);
  const cls = run('classify').out.trim().split('\n');
  t('cli classify names the AWS label', cls[0], '.github/workflows/ci.yml:9  j  aws  secret DATABASE_URL, which the AWS runners take (runs-on today: AWS runner voicepa-linux-arm64)');
  t('cli classify places the hosted workflow', cls[2], '.github/workflows/release.yml:7  aws  hosted  hosted-workflows (.github/desk-ci.yml) (runs-on today: AWS runner voicepa-linux-arm64)');
  t('placement AC7 the summary counts hosted and aws', cls.at(-1), 'summary: jobs=4 hosted=3 aws=1');
} finally { rmSync(repo, { recursive: true, force: true }); }

// The CLI over a directory: classify lines and summary, ci-lint exit status.
const dir = scratch('desk-ci-');
try {
  writeFileSync(join(dir, 'a.yml'), jobSecret);
  writeFileSync(join(dir, 'b.yaml'), tokenOnly);
  writeFileSync(join(dir, 'notes.txt'), 'not a workflow');
  const bin = join(dirname(fileURLToPath(import.meta.url)), '../desk/bin/desk-ci.mjs');
  const out = execFileSync(process.execPath, [bin, 'classify', dir], { encoding: 'utf8' }).trim().split('\n');
  t('cli classify cites file:line', out[0], `${join(dir, 'a.yml')}:9  e2e  hosted  secret API_KEY`);
  t('cli classify summary', out.at(-1), 'summary: jobs=2 hosted=1 self-hosted=1');
  let status = 0; let lintOut = '';
  try { lintOut = execFileSync(process.execPath, [bin, 'ci-lint', dir], { encoding: 'utf8' }); }
  catch (e) { status = e.status; lintOut = String(e.stdout); }
  t('cli ci-lint fails on a finding', status, 1);
  t('cli ci-lint names job and line', lintOut.split('\n')[0].startsWith(`${join(dir, 'a.yml')}:9  e2e  can run self-hosted but receives secret API_KEY`), true);
  let clean = 0;
  try { execFileSync(process.execPath, [bin, 'ci-lint', join(dir, 'b.yaml')], { encoding: 'utf8' }); } catch (e) { clean = e.status; }
  t('cli ci-lint passes a clean workflow', clean, 0);
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
