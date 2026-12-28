// suite: offline runners (whether a §4 Required check needs a stuck job, by its workflow's needs: chain)
// layer: L1
import { requiredNeeds, runnerWait, runsAfter } from '../desk/bin/offline-runners.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const CI = '.github/workflows/ci.yml', CALLED = '.github/workflows/suite.yml';
const workflows = [
  { file: CI, text: `on: pull_request
jobs:
  build:
    runs-on: [self-hosted, mac]
  shard:
    name: shard \${{ matrix.n }}
    needs: build
    runs-on: ubuntu-latest
  gate:
    name: CI gate
    needs:
      - shard
    if: always()
    runs-on: ubuntu-latest
  vera:
    name: VERA walks the preview
    runs-on: [self-hosted, vera]
  suite:
    uses: ./.github/workflows/suite.yml
  after:
    needs: [suite]
    runs-on: ubuntu-latest
  away:
    uses: other/repo/.github/workflows/x.yml@v1
  legs:
    strategy:
      matrix:
        on: [a, b]
    uses: ./.github/workflows/suite.yml
  image:
    name: Build image
    runs-on: [self-hosted, mac]
  app:
    name: Build \${{ matrix.app }}
    needs: image
    runs-on: ubuntu-latest
` },
  { file: CALLED, text: `on: workflow_call
jobs:
  setup:
    runs-on: [self-hosted, mac]
  tests:
    needs: setup
    runs-on: ubuntu-latest
  extra:
    runs-on: [self-hosted, vera]
` },
];
const needs = (job, required, file = CI) => String(requiredNeeds(job, file, required, workflows));

t('AC3 the required check itself', needs('CI gate', ['CI gate']), 'true');
t('AC3 a job two needs: above the required one', needs('build', ['CI gate']), 'true');
t('AC3 a required matrix leg after the stuck job', needs('build', ['shard 2']), 'true');
t('AC1 a job nothing required waits on', needs('VERA walks the preview', ['CI gate']), 'false');
t('AC1 a job after the required one does not hold it', needs('CI gate', ['build']), 'false');
t('AC1 one leg of a matrix does not hold another', needs('shard 1', ['shard 2']), 'false');
t('AC3 a job in a called workflow the required one there needs', needs('suite / setup', ['suite / tests']), 'true');
t('AC1 one in it that nothing required needs', needs('suite / extra', ['suite / tests']), 'false');
t('AC3 a job in it that a job after its caller waits on', needs('suite / extra', ['after']), 'true');
t('AC3 a job in a matrix leg of a called workflow the required one in that leg needs', needs('legs (a) / setup', ['legs (a) / tests']), 'true');
t('AC1 one the required one in another leg does not need', needs('legs (a) / setup', ['legs (b) / tests']), 'false');
t("AC3 a job whose name fits a later job's expression too", needs('Build image', ['Build web']), 'true');
t('a gate job runs after the job two needs: above it, and not after one it does not need', `${runsAfter('build', 'CI gate', CI, workflows)} ${runsAfter('VERA walks the preview', 'CI gate', CI, workflows)} ${runsAfter('build', 'CI gate', CI, [])}`, 'true false false');
{
  const file = '.github/workflows/apps.yml';
  const apps = [{ file, text: 'on: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n  build:\n    runs-on: [self-hosted, mac]\n  e2e:\n    name: ${{ matrix.app }}\n    needs: build\n    runs-on: ubuntu-latest\n  check:\n    name: check ${{ matrix.app }}\n    needs: build\n    runs-on: ubuntu-latest\n' }];
  t('AC3 a later job whose name is all expression may be the required check', String(requiredNeeds('build', file, ['lint'], apps)), 'true');
  t('a failed check is not taken as one that ran after the job for that', runsAfter('build', 'lint', file, apps), false);
  t('one that only such a later job can report is', runsAfter('build', 'check web', file, apps), true);
}
{
  // Workflows with the same two job names, `test` needing `build` in some of them only.
  const wf = (file, name, needsBuild) => ({ file: `.github/workflows/${file}`, text: `${name ? `name: ${name}\n` : ''}on: pull_request\njobs:\n  build:\n    runs-on: [self-hosted, mac]\n  test:\n${needsBuild ? '    needs: build\n' : ''}    runs-on: ubuntu-latest\n` });
  const after = (workflow, files) => runsAfter('build', 'test', workflow, files);
  const two = [wf('ci.yml', 'CI', false), wf('release.yml', 'Release', true)];
  t("a check is read by its own run's workflow alone", `${after('CI', two)} ${after('Release', two)}`, 'false true');
  t('by its path only where the file has no name', `${after('.github/workflows/x.yml', [...two, wf('x.yml', null, true)])} ${after('.github/workflows/release.yml', two)}`, 'true false');
  t('a workflow not known, or not among the files, is in doubt', `${after(null, two)} ${after('Nightly', two)}`, 'false false');
  t('of two files with one name, both must say so', `${after('CI', [two[0], wf('b.yml', 'CI', true)])} ${after('CI', [wf('a.yml', 'CI', true), wf('b.yml', 'CI', true)])}`, 'false true');
  t('a workflow it calls is still read', runsAfter('suite / setup', 'suite / tests', CI, workflows), true);
}
{
  const file = '.github/workflows/apps.yml';
  const apps = [{ file, text: 'on: pull_request\njobs:\n  app:\n    name: Build ${{ matrix.app }}\n    runs-on: ubuntu-latest\n  image:\n    name: Build ${{ matrix.image }} image\n    runs-on: [self-hosted, mac]\n  lint:\n    needs: app\n    runs-on: ubuntu-latest\n' }];
  t('an offline job whose name fits two jobs is in doubt, though the check needs one of them', runsAfter('Build web image', 'lint', file, apps), false);
  t('AC3 the health check still counts it as needed', String(requiredNeeds('Build web image', file, ['lint'], apps)), 'true');
}
t('AC3 the path as GitHub writes it with a ref', needs('build', ['CI gate'], `${CI}@refs/heads/main`), 'true');
t('AC3 a workflow file not read is unknown', needs('build', ['CI gate'], '.github/workflows/gone.yml'), 'null');
t('AC3 a job not in the file is unknown', needs('renamed', ['CI gate']), 'null');
t("AC3 a required check beside it in another repo's workflow is unknown", needs('away / a', ['away / b']), 'null');
t("AC1 one there that nothing required is beside", needs('away / a', ['CI gate']), 'false');

const job = { labels: ['self-hosted', 'Vera'], created_at: 'X', runner_name: null };
const runner = (status, labels = ['self-hosted', 'vera', 'linux']) => ({ status, labels });
const wait = (j, runners) => JSON.stringify(runnerWait(j, runners));
t('a job no online runner takes is offline', wait(job, [runner('offline'), runner('online', ['self-hosted'])]), '{"labels":"self-hosted, vera","since":"X","offline":true,"registered":true,"ran":false}');
t('so is one no registered runner takes', wait(job, [runner('online', ['self-hosted'])]), '{"labels":"self-hosted, vera","since":"X","offline":true,"registered":false,"ran":false}');
t('one an online runner takes is not', wait({ ...job, runner_name: 'v1' }, [runner('online')]), '{"labels":"self-hosted, vera","since":"X","offline":false,"registered":true,"ran":true}');
t('a GitHub-hosted job, or runners not read, say nothing', `${wait({ ...job, labels: ['ubuntu-latest'] }, [])} ${wait(job, null)}`, 'null null');

console.log(`offline runners: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
