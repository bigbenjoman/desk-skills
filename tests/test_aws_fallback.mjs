// suite: aws fallback (the watchdog that turns a repo's AWS fallback on, the overflow check that sends CI to AWS, and desk-ci's off and status)
// layer: L2
// covers: desk/bin/aws-fallback.mjs .github/workflows/aws-fallback-watch.yml .github/workflows/ci-overflow.yml .github/desk-ci.yml
// The watchdog, the overflow check, off and status in-process against fixtures of the contents,
// variables, runs and jobs API, then `desk-ci.mjs aws-fallback` end to end against a fake gh.
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { watch, off, status, watchHome, watchedRepos, queuedAws, onAws, fallbackIssue, appTokenVar, badReply, RETRY_MS, FALLBACK_VAR, WATCHED_VAR, STUCK_MS, HOME_REPO,
  overflow, overflowQueue, awsMinutes, capOf, capIssue, OVERFLOW_VAR, STATE_VAR, OVERFLOW_WAIT_MS, OVERFLOW_MIN_QUEUED, DRAIN_MS, BOOT_MS, DEFAULT_CAP, OVERFLOW_WORKFLOWS, OVERFLOW_POLLS } from '../desk/bin/aws-fallback.mjs';
import { parseCiConfig, ghCall } from '../desk/bin/desk-ci.mjs';
import { parseWorkflow, jobSteps, mapping, checkNameOf, unquote } from '../desk/bin/workflow-yaml.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-11-21T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60e3).toISOString();
const b64 = (s) => Buffer.from(s).toString('base64');
const LABELS = 'aws-runner-labels: [acme-linux-arm64]\n';
const job = (id, run, min, more = {}) => ({ id, run_id: run, name: `job ${id}`, status: 'queued', labels: ['acme-linux-arm64'], created_at: ago(min), html_url: `https://x/job/${id}`, ...more });

// A fake `gh api`: GET answers from `routes` by path (a function throws), writes are recorded and
// answered from `writes` by "<METHOD> <path>". A missing GET is a 404.
function fakeApi(routes, writes = {}) {
  const calls = [];
  const api = (path, { method = 'GET', body } = {}) => {
    calls.push(body === undefined ? `${method} ${path}` : `${method} ${path} ${JSON.stringify(body)}`);
    const key = method === 'GET' ? path : `${method} ${path}`;
    const r = method === 'GET' ? routes[key] : writes[key];
    if (typeof r === 'function') return r();
    if (r === undefined && method === 'GET') { const e = new Error(`gh api -X GET ${path}: Not Found (HTTP 404)`); e.status = 404; throw e; }
    return r ?? null;
  };
  return { api, calls, writes: () => calls.filter((c) => !c.startsWith('GET ')) };
}
const repoRoutes = (repo, { config = LABELS, variable = null, queued = [], inProgress = [], jobs = {}, runStatus = 'completed' } = {}) => ({
  ...(config == null ? {} : { [`repos/${repo}/contents/.github/desk-ci.yml`]: { content: b64(config) } }),
  ...(variable == null ? {} : { [`repos/${repo}/actions/variables/${FALLBACK_VAR}`]: variable }),
  [`repos/${repo}/actions/runs?status=queued&per_page=100`]: { workflow_runs: queued.map((id) => ({ id })) },
  [`repos/${repo}/actions/runs?status=in_progress&per_page=100`]: { workflow_runs: inProgress.map((id) => ({ id })) },
  ...Object.fromEntries(Object.entries(jobs).map(([id, js]) => [`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`, { jobs: js }])),
  ...Object.fromEntries([...queued, ...inProgress].map((id) => [`repos/${repo}/actions/runs/${id}`, { id, status: runStatus }])),
});
const ENV = { [WATCHED_VAR]: 'acme/app', FALLBACK_TOKEN: 'tok', [appTokenVar('acme')]: 'app-acme', GITHUB_REPOSITORY: 'acme/desk-skills' };
const ISSUE_WRITES = { 'POST repos/acme/desk-skills/issues': { number: 7 } };
// The desk-skills issues opened since a fallback variable's updated_at.
const issuesSince = (at, issues, page = 1) => ({ [`repos/acme/desk-skills/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}&since=${encodeURIComponent(at)}`]: issues });
// `tokens` records each call's "<token> <METHOD> <path>".
const runWatch = (routes, env = ENV, writes = ISSUE_WRITES, issueRoutes = {}) => {
  const f = fakeApi(routes, writes);
  const issues = fakeApi(issueRoutes, writes);
  const log = [];
  const tokens = [];
  const sleeps = [];
  const apiFor = (token) => (path, opts = {}) => { tokens.push(`${token} ${opts.method ?? 'GET'} ${path}`); return f.api(path, opts); };
  const code = watch({ env, apiFor, issueApi: issues.api, now: NOW, sleep: (ms) => sleeps.push(ms), log: (l) => log.push(l) });
  return { code, log, tokens, sleeps, writes: f.writes(), issues: issues.writes() };
};

// ---- the pure parts ----------------------------------------------------------------------------
t('the watched list: owner/name each once, the rest named', watchedRepos(' acme/app, acme/app,acme/api  nope '), { repos: ['acme/app', 'acme/api'], bad: ['nope'] });
t('an empty watched list', watchedRepos(undefined), { repos: [], bad: [] });
t('a declared label, and its -on-demand twin, are on AWS', [onAws(['self-hosted', 'acme-linux-arm64'], ['acme-linux-arm64']), onAws(['acme-linux-arm64-on-demand'], ['acme-linux-arm64']), onAws(['ubuntu-latest'], ['acme-linux-arm64'])], [true, true, false]);
t('labels match as ci-lint matches them: any case, spaces trimmed', [onAws([' ACME-Linux-ARM64 '], ['acme-linux-arm64']), onAws(['acme-linux-arm64'], ['Acme-Linux-Arm64'])], [true, true]);
const q = queuedAws([job(1, 10, 5), job(2, 11, 20), job(3, 12, 30), job(4, 13, 40, { labels: ['ubuntu-latest'] }), job(5, 14, 50, { status: 'in_progress' })], ['acme-linux-arm64'], NOW);
t('the oldest job queued on AWS over 15 minutes, and every run with a job queued on AWS', [q.oldest.id, q.runs], [3, [10, 11, 12]]);
t('15 minutes exactly is not over', queuedAws([job(1, 10, STUCK_MS / 60e3)], ['acme-linux-arm64'], NOW).oldest, null);

// ---- AC1: a job queued on an AWS label for over 15 minutes -------------------------------------
const stuckRoutes = repoRoutes('acme/app', { queued: [20], inProgress: [21], jobs: { 20: [job(1, 20, 25)], 21: [job(2, 21, 3), job(3, 21, 3, { status: 'completed', labels: ['ubuntu-latest'] })] } });
const a1 = runWatch(stuckRoutes);
t('AC1 the fallback is turned on, then each run with a queued AWS job is cancelled and only its cancelled jobs re-run', a1.writes, [
  `POST repos/acme/app/actions/variables {"name":"${FALLBACK_VAR}","value":"on"}`,
  'POST repos/acme/app/actions/runs/20/cancel', 'POST repos/acme/app/actions/runs/20/rerun-failed-jobs',
  'POST repos/acme/app/actions/runs/21/cancel', 'POST repos/acme/app/actions/runs/21/rerun-failed-jobs',
]);
const issue = a1.issues.length === 1 ? JSON.parse(a1.issues[0].replace(/^POST \S+ /, '')) : {};
t('AC1 one issue in desk-skills', [a1.issues.length, a1.issues[0]?.split(' ')[1]], [1, 'repos/acme/desk-skills/issues']);
t('AC1 the issue names the repo, the time and the oldest queued job', [issue.title, issue.body?.includes(`turned its AWS fallback on at ${new Date(NOW).toISOString()}`), issue.body?.includes(`**job 1** on acme-linux-arm64, queued since ${ago(25)}: https://x/job/1`)], ['AWS fallback on for acme/app', true, true]);
t('AC1 the issue opens before any run is restarted, and the run passes', [a1.code, a1.log.indexOf('acme/app: opened issue #7') < a1.log.findIndex((l) => /run 20 cancelled/.test(l))], [0, true]);
const noIssue = runWatch(stuckRoutes, ENV, { 'POST repos/acme/desk-skills/issues': () => { throw new Error('Validation Failed (HTTP 422)'); } });
t('AC1 an issue that cannot open: the runs are still restarted, and the run fails', [noIssue.writes.includes('POST repos/acme/app/actions/runs/20/rerun-failed-jobs'), noIssue.code, noIssue.log.includes('acme/app: could not open its issue: Validation Failed (HTTP 422)')], [true, 1, true]);
const patched = runWatch({ ...stuckRoutes, [`repos/acme/app/actions/variables/${FALLBACK_VAR}`]: { value: 'off', updated_at: ago(600) } });
t('AC1 a variable set to something else is updated, not created', patched.writes[0], `PATCH repos/acme/app/actions/variables/${FALLBACK_VAR} {"name":"${FALLBACK_VAR}","value":"on"}`);
let polls = 0;
const slow = runWatch({ ...stuckRoutes, 'repos/acme/app/actions/runs/20': () => ({ status: ++polls > 2 ? 'completed' : 'in_progress' }) });
t('AC1 a run is re-run only once its cancel has finished', [polls, slow.writes.includes('POST repos/acme/app/actions/runs/20/rerun-failed-jobs')], [3, true]);
const stuckRun = runWatch({ ...stuckRoutes, 'repos/acme/app/actions/runs/20': { status: 'in_progress' } });
t('AC1 a run that never finishes cancelling is not re-run, the issue names it in a comment, and the run fails', [stuckRun.writes.includes('POST repos/acme/app/actions/runs/20/rerun-failed-jobs'), stuckRun.issues, stuckRun.code], [false, [
  stuckRun.issues[0], 'POST repos/acme/desk-skills/issues/7/comments {"body":"Not re-run (the cancel or the re-run failed, or the cancel had not finished; the watchdog\'s log says which): 20. Cancel and re-run them by hand."}',
], 1]);

// ---- AC2: every AWS job started within 15 minutes ---------------------------------------------
const a2 = runWatch(repoRoutes('acme/app', { queued: [20], jobs: { 20: [job(1, 20, 10), job(2, 20, 40, { status: 'in_progress' })] } }));
t('AC2 nothing is written and no issue opens', [a2.writes, a2.issues, a2.code], [[], [], 0]);
t('AC2 the log says so', a2.log, ['acme/app: unchanged, no job queued on acme-linux-arm64 for over 15 minutes']);

// ---- AC3: the fallback is on already -----------------------------------------------------------
const onRoutes = { ...stuckRoutes, [`repos/acme/app/actions/variables/${FALLBACK_VAR}`]: { value: 'on', updated_at: ago(30) } };
const opened = (min, title = 'AWS fallback on for acme/app') => [{ number: 7, title, created_at: ago(min) }];
const a3 = runWatch(onRoutes, ENV, ISSUE_WRITES, issuesSince(ago(30), opened(29)));
t('AC3 it stays on: nothing written, no second issue', [a3.writes, a3.issues, a3.code], [[], [], 0]);
t('AC3 the log says since when', a3.log, [`acme/app: AWS fallback on since ${ago(30)}, left on`]);
for (const [why, issues] of [['no issue opened since it went on', []], ['only an older issue, or one for another repo', [...opened(40), ...opened(20, 'AWS fallback on for acme/api')]]]) {
  const missing = runWatch(onRoutes, ENV, ISSUE_WRITES, issuesSince(ago(30), issues));
  const body = missing.issues.length === 1 ? JSON.parse(missing.issues[0].replace(/^POST \S+ /, '')) : {};
  t(`AC3 on already, ${why}: still left on, and one issue opens saying since when`, [missing.writes, missing.issues.length, body.title, body.body?.includes(`on since ${ago(30)}`), missing.code], [[], 1, 'AWS fallback on for acme/app', true, 0]);
}
const busy = Array.from({ length: 100 }, (_, i) => ({ number: 100 + i, title: `PR ${i}`, pull_request: {}, created_at: ago(1) }));
const paged = runWatch(onRoutes, ENV, ISSUE_WRITES, { ...issuesSince(ago(30), busy), ...issuesSince(ago(30), opened(29), 2) });
t('AC3 on already, its issue on the second page of a busy repo: no second issue', [paged.issues, paged.code], [[], 0]);
const unread = runWatch(onRoutes);
t('AC3 on already, the issues cannot be read: nothing opened or written, and the run fails', [unread.writes, unread.issues, unread.code], [[], [], 1]);

// ---- AC5: no AWS runner labels declared --------------------------------------------------------
for (const [label, config] of [['no aws-runner-labels key', 'hosted-workflows: [release.yml]\n'], ['only a bare self-hosted label', 'aws-runner-labels: [self-hosted]\n']]) {
  const a5 = runWatch(repoRoutes('acme/app', { config, queued: [20], jobs: { 20: [job(1, 20, 60, { labels: ['self-hosted'] })] } }));
  t(`AC5 ${label}: never changed`, [a5.writes, a5.issues, a5.code, a5.log], [[], [], 0, ['acme/app: unchanged, its .github/desk-ci.yml declares no aws-runner-labels']]);
}

// ---- AC6: the declared labels cannot be read ---------------------------------------------------
const a6 = runWatch({ ...stuckRoutes, ...repoRoutes('acme/api', { config: null, queued: [30], jobs: { 30: [job(9, 30, 60)] } }) }, { ...ENV, [WATCHED_VAR]: 'acme/api,acme/app' });
t('AC6 no file: that repo is unchanged, the next one is still watched', [a6.writes.some((w) => w.includes('acme/api')), a6.writes.some((w) => w.includes('acme/app'))], [false, true]);
t('AC6 the log names the repo and the error, and the run fails', [/^acme\/api: unchanged, cannot read its \.github\/desk-ci\.yml: .*HTTP 404/.test(a6.log[0]), a6.code], [true, 1]);
const apiErr = () => { const e = new Error('gh api -X GET repos/acme/app/contents/.github/desk-ci.yml: Server Error (HTTP 502)'); e.status = 502; throw e; };
const a6b = runWatch({ ...stuckRoutes, 'repos/acme/app/contents/.github/desk-ci.yml': apiErr });
t('AC6 an API error: unchanged, named in the log', [a6b.writes, a6b.issues, a6b.code, /^acme\/app: unchanged, cannot read its .*HTTP 502/.test(a6b.log[0])], [[], [], 1, true]);
const a6c = runWatch({ ...stuckRoutes, 'repos/acme/app/actions/runs?status=queued&per_page=100': apiErr });
t('AC6 an API error reading the runs: unchanged, named in the log', [a6c.writes, a6c.code, /^acme\/app: unchanged, .*HTTP 502/.test(a6c.log[0])], [[], 1, true]);

// ---- a reply GitHub cut short or answered with a 5xx -------------------------------------------
const JOBS20 = 'repos/acme/app/actions/runs/20/jobs?filter=latest&per_page=100';
const jobReads = (r, repo = 'acme/app', run = 20) => r.tokens.filter((c) => c.endsWith(` GET repos/${repo}/actions/runs/${run}/jobs?filter=latest&per_page=100`)).length;
// gh's own words for a body cut short (Go's encoding/json), and ghCall's JSON.parse's.
const cutShort = (path) => () => { throw new Error(`gh api -X GET ${path}: unexpected end of JSON input`); };
const unparsed = (path) => () => { throw new Error(`gh api -X GET ${path}: Unexpected end of JSON input`); };
const http = (code, path) => () => { const e = new Error(`gh api -X GET ${path}: Server Error (HTTP ${code})`); e.status = code; throw e; };
const failsThen = (times, fail, ok) => { let n = 0; return () => (n++ < times ? fail() : ok); };
const once = runWatch({ ...stuckRoutes, [JOBS20]: failsThen(1, cutShort(JOBS20), { jobs: [job(1, 20, 25)] }) });
t('DS-1571 AC1 a jobs reply cut short is read again, and the run goes on as if it had been whole', [jobReads(once), once.sleeps, once.writes[0], once.code], [2, [RETRY_MS], `POST repos/acme/app/actions/variables {"name":"${FALLBACK_VAR}","value":"on"}`, 0]);
const twice = runWatch({ ...stuckRoutes, [JOBS20]: failsThen(2, http(502, JOBS20), { jobs: [job(1, 20, 25)] }) });
t('DS-1571 AC1 a 502 is read again up to twice, each wait longer', [jobReads(twice), twice.sleeps, twice.code], [3, [RETRY_MS, 2 * RETRY_MS], 0]);
for (const [why, fail] of [['cut short', cutShort(JOBS20)], ['not JSON to ghCall', unparsed(JOBS20)], ['a 502', http(502, JOBS20)], ['a 503', http(503, JOBS20)]]) {
  const r = runWatch({ ...stuckRoutes, [JOBS20]: fail });
  t(`DS-1571 AC2 a jobs read still ${why} after its retries: three tries, the repo unchecked naming the run, nothing written, and the run passes`, [jobReads(r), r.writes, r.issues, r.code, /^acme\/app: unchecked, run 20's jobs unreadable after 3 tries, fallback unchanged: /.test(r.log[0])], [3, [], [], 0, true]);
}
const notFound = runWatch({ ...stuckRoutes, [JOBS20]: http(404, JOBS20) });
t('DS-1571 a jobs read GitHub refused (a 404) is not tried again, and still fails the run', [jobReads(notFound), notFound.sleeps, notFound.code, /^acme\/app: unchanged, .*HTTP 404/.test(notFound.log[0])], [1, [], 1, true]);
const badCfg = runWatch({ ...stuckRoutes, [JOBS20]: cutShort(JOBS20) }, { ...ENV, [WATCHED_VAR]: 'nope,acme/app' });
t('DS-1571 AC3 a config error still fails the run when a jobs read is unchecked', [badCfg.code, badCfg.log[0]], [1, `nope: not an owner/name in ${WATCHED_VAR}, skipped`]);
const noFallbackTok = runWatch({ ...stuckRoutes, [JOBS20]: cutShort(JOBS20) }, { ...ENV, FALLBACK_TOKEN: '' });
t('DS-1571 AC3 a missing token still fails the run', noFallbackTok.code, 1);
const API30 = 'repos/acme/api/actions/runs/30/jobs?filter=latest&per_page=100';
const mixed = runWatch({ ...stuckRoutes, ...repoRoutes('acme/api', { queued: [30], jobs: { 30: [job(9, 30, 60)] } }), [API30]: http(502, API30) }, { ...ENV, [WATCHED_VAR]: 'acme/api,acme/app' });
t('DS-1571 AC4 another repo\'s jobs reads failing: the stuck repo\'s fallback still turns on, the other is unchanged, and the run passes', [
  mixed.writes.some((w) => w.includes('acme/api')), mixed.writes[0], mixed.code,
], [false, `POST repos/acme/app/actions/variables {"name":"${FALLBACK_VAR}","value":"on"}`, 0]);
t('DS-1571 what counts as a bad reply', [
  badReply(Object.assign(new Error('x: Server Error (HTTP 500)'), { status: 500 })), badReply(new Error('x: invalid character \'<\' looking for beginning of value')),
  badReply(Object.assign(new Error('x: Not Found (HTTP 404)'), { status: 404 })), badReply(Object.assign(new Error('x: Problems parsing JSON (HTTP 400)'), { status: 400 })), badReply(new Error('x: connection refused')),
  badReply(new Error('x: Unexpected token \'<\', "<html>" is not valid JSON')), badReply(new Error('x: Unexpected non-whitespace character after JSON at position 2')),
], [true, true, false, false, false, true, true]);
const JSONREPO = 'repos/acme/json/actions/runs/20/jobs?filter=latest&per_page=100';
const refused = runWatch({ ...repoRoutes('acme/json', { queued: [20] }), [JSONREPO]: () => { throw new Error(`gh api -X GET ${JSONREPO}: connection refused`); } }, { ...ENV, [WATCHED_VAR]: 'acme/json' });
t('DS-1571 a repo named json: a refused connection is not a bad reply, is read once and still fails the run', [jobReads(refused, 'acme/json'), refused.code, /^acme\/json: unchanged, .*connection refused/.test(refused.log[0])], [1, 1, true]);

// ---- the watched list and the token ------------------------------------------------------------
const none = runWatch(stuckRoutes, { ...ENV, [WATCHED_VAR]: '' });
t('no repos watched: nothing read, the run passes', [none.writes, none.code, none.log], [[], 0, [`no repos watched: ${WATCHED_VAR} is empty`]]);
const noTok = runWatch(stuckRoutes, { ...ENV, FALLBACK_TOKEN: '' });
t('no token: nothing changed, the run fails naming the secret', [noTok.writes, noTok.code, /DESK_AWS_FALLBACK_TOKEN/.test(noTok.log[0])], [[], 1, true]);

// ---- the App's read tokens, one per owner ------------------------------------------------------
t('an owner\'s token variable', [appTokenVar('Sophos-Education'), appTokenVar('bigbenjoman')], ['APP_TOKEN_SOPHOS_EDUCATION', 'APP_TOKEN_BIGBENJOMAN']);
t('every read of a watched repo uses its owner\'s App token, and every write the fallback token', [
  a1.tokens.filter((c) => / GET /.test(c)).every((c) => c.startsWith('app-acme ')),
  a1.tokens.filter((c) => !/ GET /.test(c)).every((c) => c.startsWith('tok ')),
  a1.tokens.some((c) => c === `app-acme GET repos/acme/app/actions/variables/${FALLBACK_VAR}`),
  a1.tokens.some((c) => c === 'app-acme GET repos/acme/app/actions/runs/20'),
], [true, true, true, true]);
const twoOwners = { ...stuckRoutes, ...repoRoutes('other/api', { queued: [30], jobs: { 30: [job(9, 30, 60)] } }) };
const noInstall = runWatch(twoOwners, { ...ENV, [WATCHED_VAR]: 'other/api,acme/app' });
t('an owner with no App token: its repo is logged unchecked and never read, the others still are, and the run fails', [
  noInstall.log[0], noInstall.tokens.some((c) => c.includes('other/api')), noInstall.writes.some((w) => w.includes('acme/app')), noInstall.code,
], ['other/api: unchecked, no GitHub App token for other in APP_TOKEN_OTHER: the App is not installed on other, or the workflow did not mint its token', false, true, 1]);
const perOwner = runWatch(twoOwners, { ...ENV, [WATCHED_VAR]: 'other/api,acme/app', [appTokenVar('other')]: 'app-other' });
const readsOf = (owner) => perOwner.tokens.filter((c) => c.includes(` GET repos/${owner}/`));
t('two owners: each repo is read, and only with its own owner\'s token', [
  readsOf('other').length > 0 && readsOf('other').every((c) => c.startsWith('app-other ')),
  readsOf('acme').length > 0 && readsOf('acme').every((c) => c.startsWith('app-acme ')),
], [true, true]);
const unminted = runWatch(twoOwners, { [WATCHED_VAR]: 'other/api,acme/app', FALLBACK_TOKEN: 'tok', GITHUB_REPOSITORY: 'acme/desk-skills' });
t('no App token minted: every repo logged unchecked, nothing read or written, and the run fails', [
  unminted.log.every((l) => /^\S+: unchecked, no GitHub App token/.test(l)), unminted.log.length, unminted.tokens, unminted.code,
], [true, 2, [], 1]);
const steps = parseWorkflow(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/aws-fallback-watch.yml'), 'utf8')).jobs.flatMap(jobSteps);
const mints = steps.filter((s) => s.uses?.value.startsWith('actions/create-github-app-token@')).map((s) => ({ id: s.id?.value, with: mapping(s.with?.block ?? []) }));
const watchEnv = mapping(steps.find((s) => s.run?.value === 'node desk/bin/aws-fallback.mjs watch')?.env?.block ?? []);
t('the workflow mints one App token per owner from the App secrets, and hands each to the watchdog step as its owner\'s token', [
  mints.map((m) => m.with.owner?.value),
  mints.every((m) => m.with['app-id']?.value === '${{ secrets.DESK_GH_APP_ID }}' && m.with['private-key']?.value === '${{ secrets.DESK_GH_APP_PRIVATE_KEY }}'),
  mints.every((m) => watchEnv[appTokenVar(m.with.owner?.value ?? '')]?.value === `\${{ steps.${m.id}.outputs.token }}`),
  watchEnv.FALLBACK_TOKEN?.value,
], [['bigbenjoman', 'Sophos-Education'], true, true, '${{ secrets.DESK_AWS_FALLBACK_TOKEN }}']);
const wf = parseWorkflow(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/aws-fallback-watch.yml'), 'utf8'));
const on = mapping(wf.on.block);
const called = mapping(on.workflow_call?.block ?? []);
const checkout = steps.find((s) => s.uses?.value.startsWith('actions/checkout@'));
t('DS-1374 AC1/AC2 the watch has no schedule here, keeps its dispatch, and is callable with the three secrets and the watched repos as an input', [
  Object.keys(on),
  Object.entries(mapping(called.secrets?.block ?? [])).map(([k, v]) => [k, mapping(v.block).required?.value]),
  Object.keys(mapping(called.inputs?.block ?? [])),
  watchEnv[WATCHED_VAR]?.value,
  mapping(checkout?.with?.block ?? []).repository?.value,
], [
  ['workflow_dispatch', 'workflow_call'],
  [['DESK_GH_APP_ID', 'true'], ['DESK_GH_APP_PRIVATE_KEY', 'true'], ['DESK_AWS_FALLBACK_TOKEN', 'true']],
  ['watched-repos'],
  '${{ inputs.watched-repos || vars.DESK_AWS_WATCHED_REPOS }}',
  'bigbenjoman/desk-skills',
]);

// ---- AC4: off ---------------------------------------------------------------------------------
let present = true;
const offApi = fakeApi({ [`repos/acme/app/actions/variables/${FALLBACK_VAR}`]: () => { if (present) return { value: 'on', updated_at: ago(30) }; const e = new Error('Not Found (HTTP 404)'); e.status = 404; throw e; } },
  { [`DELETE repos/acme/app/actions/variables/${FALLBACK_VAR}`]: () => { present = false; return null; } });
const offLog = [];
t('AC4 off deletes the variable and reads it back off', [off({ api: offApi.api, repo: 'acme/app', log: (l) => offLog.push(l) }), offApi.writes(), offLog], [0, [`DELETE repos/acme/app/actions/variables/${FALLBACK_VAR}`], ['acme/app: AWS fallback off, read back: its next runs queue for its AWS runners']]);
const offAgain = [];
t('AC4 off when already off writes nothing', [off({ api: offApi.api, repo: 'acme/app', log: (l) => offAgain.push(l) }), offAgain], [0, [`acme/app: AWS fallback already off (no ${FALLBACK_VAR} variable)`]]);

// ---- AC7: status ------------------------------------------------------------------------------
const statusRoutes = {
  [`repos/acme/desk-skills/actions/variables/${WATCHED_VAR}`]: { value: 'acme/app,acme/api' },
  [`repos/acme/app/actions/variables/${FALLBACK_VAR}`]: { value: 'on', updated_at: '2026-11-21T10:00:00Z' },
  'repos/acme/desk-skills/actions/workflows/aws-fallback-watch.yml/runs?per_page=1': { workflow_runs: [{ created_at: '2026-11-21T11:50:00Z', conclusion: 'success', html_url: 'https://x/run/1' }] },
};
const st = [];
t('AC7 status: every watched repo, on since when or off, and the last watchdog run', [status({ api: fakeApi(statusRoutes).api, repos: [], home: 'acme/desk-skills', log: (l) => st.push(l) }), st], [0, [
  'acme/app: AWS fallback on since 2026-11-21T10:00:00Z', 'acme/api: AWS fallback off', 'watchdog last ran 2026-11-21T11:50:00Z (success): https://x/run/1',
]]);
const st2 = [];
status({ api: fakeApi({}).api, repos: ['acme/app'], home: 'acme/desk-skills', log: (l) => st2.push(l) });
t('AC7 status of one repo, before the watchdog has ever run', st2.at(-1), 'cannot read the watchdog\'s runs on acme/desk-skills: gh api -X GET repos/acme/desk-skills/actions/workflows/aws-fallback-watch.yml/runs?per_page=1: Not Found (HTTP 404)');
const st3 = [];
status({ api: fakeApi({ [`repos/${HOME_REPO}/actions/workflows/aws-fallback-watch.yml/runs?per_page=1`]: { workflow_runs: [{ created_at: '2026-12-19T17:00:00Z', conclusion: 'success', html_url: 'https://x/run/2' }] } }).api, repos: ['acme/app'], home: HOME_REPO, log: (l) => st3.push(l) });
t('status of the home with no schedule says its last run was by hand and names the row to set, and no other home\'s does', [st3.slice(-2), st.concat(st2).some((l) => l.includes('dispatched by hand'))], [[
  'watchdog last ran 2026-12-19T17:00:00Z (success): https://x/run/2',
  'bigbenjoman/desk-skills runs the watchdog only when dispatched by hand: set §4 AWS fallback watch home to the repo that runs it on a schedule, to read that repo\'s',
], false]);
t('DS-1373 AC3 the watchdog\'s home is §4 AWS fallback watch home where it is set', watchHome(() => 'acme/ops'), 'acme/ops');
t('DS-1373 AC4 with no home set, or no config to read, it is desk-skills', [watchHome(() => null), watchHome(() => ''), watchHome(() => { throw new Error('no config'); })], Array(3).fill('bigbenjoman/desk-skills'));
t('the default home is the schema row\'s default, the one place it is written', HOME_REPO, 'bigbenjoman/desk-skills');
t('DS-1373 a home that is not owner/name is refused, not guessed', (() => { try { return watchHome(() => 'acme'); } catch (e) { return e.message; } })(), '§4 AWS fallback watch home wants owner/name, not acme');
t('the issue body tells how to turn it off', fallbackIssue({ repo: 'acme/app', at: 'T', job: job(1, 2, 3), runs: [2] }).body.includes('desk-ci.mjs aws-fallback off --repo acme/app'), true);

// ---- DS-1403: the overflow check ---------------------------------------------------------------
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OWN = 'acme/desk-skills';
const AWS = 'studia-linux-arm64-4cpu';
const SINCE = '2026-11-20';
const hostedJob = (id, run, min, more = {}) => job(id, run, min, { labels: ['ubuntu-latest'], ...more });
const awsJob = (id, run, startedMin, endedMin, more = {}) => ({ id, run_id: run, name: `aws ${id}`, status: endedMin == null ? 'in_progress' : 'completed', labels: [AWS],
  created_at: ago(startedMin + 1), started_at: ago(startedMin), completed_at: endedMin == null ? null : ago(endedMin), ...more });
const wfRuns = (wf) => `repos/${OWN}/actions/workflows/${wf}/runs?created=%3E%3D${SINCE}&per_page=100&page=1`;
// live: { <run id>: { path, jobs } } queued or in progress; day: { <workflow file>: [runs] } with
// `jobs` beside each run for its filter=all read.
const ovRoutes = ({ vars = {}, live = {}, day = {} } = {}) => {
  const r = {};
  for (const [name, v] of Object.entries(vars)) r[`repos/${OWN}/actions/variables/${name}`] = typeof v === 'string' ? { value: v, updated_at: ago(60) } : v;
  const liveRuns = Object.entries(live).map(([id, x]) => ({ id: Number(id), path: `.github/workflows/${x.path ?? 'tests.yml'}`, status: x.jobs.some((j) => j.status === 'in_progress') ? 'in_progress' : 'queued', jobs: x.jobs }));
  r[`repos/${OWN}/actions/runs?status=queued&per_page=100`] = { workflow_runs: liveRuns.filter((x) => x.status === 'queued') };
  r[`repos/${OWN}/actions/runs?status=in_progress&per_page=100`] = { workflow_runs: liveRuns.filter((x) => x.status === 'in_progress') };
  for (const x of liveRuns) { r[`repos/${OWN}/actions/runs/${x.id}/jobs?filter=latest&per_page=100`] = { jobs: x.jobs }; r[`repos/${OWN}/actions/runs/${x.id}`] = { id: x.id, status: 'completed' }; }
  for (const wf of [...OVERFLOW_WORKFLOWS, 'ci-overflow.yml']) {
    const runs = day[wf] ?? [];
    r[wfRuns(wf)] = { workflow_runs: runs.map(({ jobs: _, ...run }) => run) };
    for (const run of runs) r[`repos/${OWN}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=1`] = { jobs: run.jobs ?? [], total_count: (run.jobs ?? []).length };
  }
  return r;
};
const OV_ENV = { GITHUB_REPOSITORY: OWN, OVERFLOW_TOKEN: 'ov' };
const OV_WRITES = { [`POST repos/${OWN}/issues`]: { number: 9 } };
const runOverflow = (routes, { env = OV_ENV, writes = OV_WRITES, aws = [AWS], now = NOW } = {}) => {
  const f = fakeApi(routes, writes);
  const issues = fakeApi({}, writes);
  const log = [];
  const tokens = [];
  const write = (path, opts = {}) => { tokens.push(`ov ${opts.method ?? 'GET'} ${path}`); return f.api(path, opts); };
  const read = (path, opts = {}) => { tokens.push(`gh ${opts.method ?? 'GET'} ${path}`); return f.api(path, opts); };
  const code = overflow({ env, read, write, issueApi: issues.api, aws, now, sleep: () => {}, log: (l) => log.push(l) });
  const all = f.writes();
  const state = all.filter((w) => w.includes(STATE_VAR)).map((w) => JSON.parse(JSON.parse(w.replace(/^\S+ \S+ /, '')).value)).at(-1) ?? null;
  return { code, log, tokens, writes: all.filter((w) => !w.includes(STATE_VAR)), state, issues: issues.writes(), reads: f.calls.filter((c) => c.startsWith('GET ')) };
};
const queue = (n, oldestMin, run = 40) => Array.from({ length: n }, (_, i) => hostedJob(100 + i, run, i === 0 ? oldestMin : 1));
const ON = `POST repos/${OWN}/actions/variables {"name":"${OVERFLOW_VAR}","value":"on"}`;
const OFF = `DELETE repos/${OWN}/actions/variables/${OVERFLOW_VAR}`;

t('DS-1403 the thresholds are the ticket\'s', [OVERFLOW_WAIT_MS / 60e3, OVERFLOW_MIN_QUEUED, DRAIN_MS / 60e3, DEFAULT_CAP], [10, 6, 30, 10000]);

// AC4: a hosted job queued over 10 minutes with at least 6 queued turns overflow on and restarts the queued runs.
const a4 = runOverflow(ovRoutes({ live: {
  40: { jobs: queue(6, 11) },
  41: { jobs: [hostedJob(201, 41, 2)], path: 'base-tests.yml' },
  42: { jobs: [hostedJob(202, 42, 2), { ...hostedJob(203, 42, 20), status: 'in_progress' }] },
  43: { jobs: [hostedJob(204, 43, 2)], path: 'behaviour-change.yml' },
} }));
t('DS-1403 AC4 overflow turns on, then only the tests.yml and base-tests.yml runs with nothing started are cancelled and re-run', a4.writes, [
  ON, `POST repos/${OWN}/actions/runs/40/cancel`, `POST repos/${OWN}/actions/runs/40/rerun-failed-jobs`,
  `POST repos/${OWN}/actions/runs/41/cancel`, `POST repos/${OWN}/actions/runs/41/rerun-failed-jobs`,
]);
t('DS-1403 AC4 the run passes, says why, and opens no issue', [a4.code, a4.issues, /overflow turned on: 9 hosted jobs queued, job 100 since/.test(a4.log[0])], [0, [], true]);
t('DS-1403 AC4 runs and jobs are read with GH_TOKEN, the variables and every write with the overflow token', [
  a4.tokens.filter((c) => / GET repos\/[^ ]+\/actions\/variables\//.test(c)).every((c) => c.startsWith('ov ')),
  a4.tokens.filter((c) => / GET /.test(c) && !/variables/.test(c)).every((c) => c.startsWith('gh ')),
  a4.tokens.filter((c) => !/ GET /.test(c)).every((c) => c.startsWith('ov ')),
], [true, true, true]);
t('DS-1403 AC4 a variable already set to something else is updated, not created',
  runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'off' }, live: { 40: { jobs: queue(6, 11) } } })).writes[0], `PATCH repos/${OWN}/actions/variables/${OVERFLOW_VAR} {"name":"${OVERFLOW_VAR}","value":"on"}`);
for (const [why, jobs] of [
  ['5 queued', queue(5, 30)],
  ['the oldest queued 10 minutes exactly', queue(6, OVERFLOW_WAIT_MS / 60e3)],
  ['macOS jobs, which queue on their own limit', queue(6, 30).map((j) => ({ ...j, labels: ['macos-latest'] }))],
  ['jobs queued on the AWS label', queue(6, 30).map((j) => ({ ...j, labels: [AWS] }))],
]) {
  const r = runOverflow(ovRoutes({ live: { 40: { jobs } } }));
  t(`DS-1403 AC4 ${why}: overflow stays off`, [r.writes, r.code, /^acme\/desk-skills: overflow off: /.test(r.log[0])], [[], 0, true]);
}

// AC4: a run cancelled but not finished within the poll (its always() tests job still running) is
// saved, and each later check re-runs it once it has finished cancelled.
const unfinished = runOverflow({ ...ovRoutes({ live: { 40: { jobs: queue(6, 11) } } }), [`repos/${OWN}/actions/runs/40`]: { id: 40, status: 'in_progress' } });
t('DS-1403 AC4 a cancel not finished in time: no re-run yet, the run saved, and the check passes',
  [unfinished.writes, unfinished.state?.pending, unfinished.code, unfinished.log.some((l) => /run\(s\) 40 not re-run yet/.test(l))], [[ON, `POST repos/${OWN}/actions/runs/40/cancel`], [40], 0, true]);
// A check its job's timeout ends mid-loop: every run it is about to cancel is already saved, and the
// cancel waits across all its runs are capped well inside that timeout.
{
  const ids = Array.from({ length: 12 }, (_, i) => 50 + i);
  const live = Object.fromEntries(ids.map((id) => [id, { jobs: queue(6, 11, id) }]));
  const routes = ovRoutes({ live });
  for (const id of ids) routes[`repos/${OWN}/actions/runs/${id}`] = { id, status: 'in_progress' };
  const f = fakeApi(routes, OV_WRITES);
  let sleeps = 0;
  const order = [];
  // A variable is created by a POST to actions/variables, so its name is only in the body.
  const api = (path, opts = {}) => { if (opts.method) order.push(`${opts.method} ${path} ${JSON.stringify(opts.body ?? null)}`); return f.api(path, opts); };
  const code = overflow({ env: OV_ENV, read: api, write: api, issueApi: fakeApi({}, OV_WRITES).api, aws: [AWS], now: NOW, sleep: () => { sleeps++; }, log: () => {} });
  const firstCancel = order.findIndex((w) => w.includes('/cancel '));
  const preSave = order.findIndex((w) => w.includes(STATE_VAR));
  const states = f.writes().filter((w) => w.includes(STATE_VAR)).map((w) => JSON.parse(JSON.parse(w.replace(/^\S+ \S+ /, '')).value).pending);
  t('DS-1403 AC4 every run to cancel is saved before the first cancel, so a check its timeout ends still leaves them for the next',
    [preSave > -1 && preSave < firstCancel, states[0]], [true, ids]);
  t('DS-1403 AC4 the cancel waits across all its runs are capped at OVERFLOW_POLLS polls, inside the job timeout',
    [sleeps, OVERFLOW_POLLS * 3 < 10 * 60, order.filter((w) => w.includes('/cancel ')).length, states.at(-1), code], [OVERFLOW_POLLS, true, 12, ids, 0]);
  t('DS-1403 AC4 the state is created once, then updated', order.filter((w) => w.includes(STATE_VAR)).map((w) => w.split(' ')[0]), ['POST', 'PATCH']);
}
const RERUN = `POST repos/${OWN}/actions/runs/40/rerun-failed-jobs`;
const pendingState = JSON.stringify({ day: '2026-11-21', runs: {}, drained: null, pending: [40] });
const later = (run, newest = 40) => runOverflow({
  ...ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: pendingState } }),
  [`repos/${OWN}/actions/runs/40`]: run,
  [`repos/${OWN}/actions/workflows/7/runs?branch=feat%2Fx&event=pull_request&per_page=1`]: { workflow_runs: [{ id: newest }] },
});
const done = { id: 40, status: 'completed', conclusion: 'cancelled', workflow_id: 7, head_branch: 'feat/x', event: 'pull_request' };
const l1 = later(done);
t('DS-1403 AC4 the next check: finished cancelled, so its cancelled jobs re-run and it is dropped', [l1.writes, l1.state?.pending, l1.code], [[RERUN], [], 0]);
const l2 = later({ ...done, status: 'in_progress' });
t('DS-1403 AC4 the next check: still finishing, so kept for the one after', [l2.writes, l2.state?.pending], [[], [40]]);
const l3 = later(done, 41);
t('DS-1403 AC4 a newer run on its branch has replaced it: not re-run, which would cancel that one', [l3.writes, l3.state?.pending, /run 41 has replaced it/.test(l3.log[0])], [[], [], true]);
const l4 = later({ ...done, conclusion: 'success' });
t('DS-1403 AC4 re-run by someone else and finished: dropped', [l4.writes, l4.state?.pending], [[], []]);
const l5 = later(apiErr);
t('DS-1403 AC4 its read fails: kept, and the check fails', [l5.writes, l5.state?.pending, l5.code], [[], [40], 1]);
const l6 = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: pendingState } }));
t('DS-1403 AC4 a saved run that is gone: dropped', [l6.writes, l6.state?.pending, l6.code], [[], [], 0]);

// AC5: overflow on, and no job queued over BOOT_MS for 30 minutes, turns it off.
const drainedAt = (min) => JSON.stringify({ day: '2026-11-21', runs: {}, drained: ago(min) });
const booting = { 50: { jobs: [{ ...hostedJob(301, 50, BOOT_MS / 60e3 - 1), labels: [AWS] }] } };
const a5 = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: drainedAt(31) }, live: booting }));
t('DS-1403 AC5 drained for over 30 minutes (an AWS job booting does not count): overflow turns off', [a5.writes, a5.code, a5.issues], [[OFF], 0, []]);
t('DS-1403 AC5 the log says since when', a5.log[0].startsWith(`acme/desk-skills: overflow turned off: no job queued over 3 minutes since ${ago(31)}`), true);
const a5b = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: drainedAt(10) } }));
t('DS-1403 AC5 drained for 10 minutes: left on, keeping since when', [a5b.writes, a5b.state?.drained], [[], ago(10)]);
const a5c = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on' } }));
t('DS-1403 AC5 first drained check: left on, and the time recorded', [a5c.writes, a5c.state?.drained], [[], new Date(NOW).toISOString()]);
const a5d = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: drainedAt(40) }, live: { 50: { jobs: [{ ...hostedJob(301, 50, BOOT_MS / 60e3 + 1), labels: [AWS] }] } } }));
t('DS-1403 AC5 a job queued over 3 minutes: left on, and the drained time cleared', [a5d.writes, a5d.state?.drained, /left on: a job is queued/.test(a5d.log[0])], [[], null, true]);
const a5e = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: JSON.stringify({ day: '2026-11-20', runs: { 7: '1:5' }, drained: ago(40) }) } }));
t('DS-1403 AC5 the state of another day still carries the drained time, not its minutes', [a5e.writes, a5e.state?.runs], [[OFF], {}]);

// AC6: the day's AWS minutes over the cap turn overflow off and open an issue.
const busyDay = { 'tests.yml': [{ id: 60, status: 'completed', run_attempt: 1, jobs: [awsJob(1, 60, 200, 20), awsJob(2, 60, 150, 50)] }] };
const a6o = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on' }, day: busyDay, live: { 40: { jobs: queue(6, 30) } } }), { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '250' } });
const capBody = a6o.issues.length === 1 ? JSON.parse(a6o.issues[0].replace(/^POST \S+ /, '')) : {};
t('DS-1403 AC6 over the cap (280 of 250 minutes): overflow off and one issue, even with jobs queued', [a6o.writes, a6o.issues.length, a6o.issues[0]?.split(' ')[1], a6o.code], [[OFF], 1, `repos/${OWN}/issues`, 0]);
t('DS-1403 AC6 the issue names the day, the minutes and the cap', [capBody.title, capBody.body?.includes('ran 280 minutes on its AWS runners on 2026-11-21 (UTC), over the cap of 250')], ['CI overflow off for acme/desk-skills: over the daily AWS cap on 2026-11-21', true]);
const a6u = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on' }, day: busyDay }), { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '300' } });
t('DS-1403 AC6 under the cap: left on, no issue', [a6u.writes, a6u.issues], [[], []]);
const a6t = runOverflow(ovRoutes({ day: busyDay, live: { 40: { jobs: queue(6, 30) } } }), { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '250' } });
t('DS-1403 AC6 over the cap and off: a queue does not turn it on, and no second issue opens', [a6t.writes, a6t.issues, /not turned on: .* over the cap/.test(a6t.log[0])], [[], [], true]);
const a6f = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on' }, day: busyDay }), { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '250' }, writes: { [`POST repos/${OWN}/issues`]: () => { throw new Error('Validation Failed (HTTP 422)'); } } });
t('DS-1403 AC6 an issue that cannot open: still off, and the run fails', [a6f.writes, a6f.code], [[OFF], 1]);
t('DS-1403 AC6 the cap: the default when unset or not a positive number', [capOf(undefined), capOf(''), capOf('abc'), capOf('-5'), capOf(' 2500 ')], [DEFAULT_CAP, DEFAULT_CAP, DEFAULT_CAP, DEFAULT_CAP, 2500]);
t('DS-1403 AC6 the issue says a ci:aws pull request still runs on AWS', capIssue({ repo: OWN, day: 'D', minutes: 1, cap: 1 }).body.includes('`ci:aws` still runs on AWS'), true);

// The AWS minutes: each job once, inside the day, to now when still running; a completed run read once per attempt.
const from = Date.parse('2026-11-21T00:00:00Z');
t('DS-1403 minutes: AWS jobs only, each id once, clipped to the day and to now', awsMinutes([
  awsJob(1, 9, 30, 10), awsJob(1, 9, 30, 10), awsJob(2, 9, 5, null), hostedJob(3, 9, 0, { started_at: ago(60), completed_at: ago(0) }),
  awsJob(4, 9, 13 * 60, 11 * 60), { ...awsJob(5, 9, 0, 0), started_at: null },
], [AWS], from, NOW), 20 + 5 + 60);
const cached = JSON.stringify({ day: '2026-11-21', runs: { 60: '1:280', 61: '1:3' }, drained: null });
const cday = { 'tests.yml': [{ id: 60, status: 'completed', run_attempt: 1, jobs: [] }, { id: 61, status: 'completed', run_attempt: 2, jobs: [awsJob(7, 61, 30, 20), awsJob(8, 61, 10, 5)] }, { id: 62, status: 'in_progress', run_attempt: 1, jobs: [awsJob(9, 62, 4, null)] }],
  'ci-overflow.yml': [{ id: 63, status: 'completed', jobs: [awsJob(10, 63, 2, 1)] }] };
const cr = runOverflow(ovRoutes({ vars: { [OVERFLOW_VAR]: 'on', [STATE_VAR]: cached }, day: cday }), { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '298' } });
t('DS-1403 minutes: a cached run is not read again, a re-run and a running one are', ['60', '61', '62', '63'].map((id) => cr.reads.some((c) => c.includes(`runs/${id}/jobs?filter=all`))), [false, true, true, true]);
t('DS-1403 minutes: the cache keeps completed runs by attempt, never a running one', cr.state?.runs, { 60: '1:280', 61: '2:15', 63: '1:1' });
t('DS-1403 minutes: 280 + 15 + 4 + 1 = 300 is over a cap of 298, with the check\'s own runs counted', cr.writes, [OFF]);
const many = Array.from({ length: 101 }, (_, i) => awsJob(1000 + i, 64, 3, 1));
const twoPages = runOverflow({ ...ovRoutes({ vars: { [OVERFLOW_VAR]: 'on' }, day: { 'tests.yml': [{ id: 64, status: 'completed', run_attempt: 1 }] } }),
  [`repos/${OWN}/actions/runs/64/jobs?filter=all&per_page=100&page=1`]: { jobs: many.slice(0, 100), total_count: 101 },
  [`repos/${OWN}/actions/runs/64/jobs?filter=all&per_page=100&page=2`]: { jobs: many.slice(100), total_count: 101 } }, { env: { ...OV_ENV, DESK_CI_OVERFLOW_CAP: '201' } });
t('DS-1403 minutes: a run of over 100 jobs is read page by page (101 x 2 = 202, over a cap of 201)', [twoPages.state?.runs, twoPages.writes], [{ 64: '1:202' }, [OFF]]);

// The rest: no token, no labels, the fallback on, an unreadable repo.
t('DS-1403 no overflow token: nothing read or written, the run fails naming the secret', (() => { const r = runOverflow(ovRoutes(), { env: { GITHUB_REPOSITORY: OWN } }); return [r.tokens, r.code, /DESK_CI_OVERFLOW_TOKEN/.test(r.log[0])]; })(), [[], 1, true]);
t('DS-1403 no AWS label declared: nothing to overflow to, and the run fails', (() => { const r = runOverflow(ovRoutes(), { aws: [] }); return [r.tokens, r.code]; })(), [[], 1]);
const fb = runOverflow(ovRoutes({ vars: { [FALLBACK_VAR]: 'on', [OVERFLOW_VAR]: 'on' }, live: { 40: { jobs: queue(6, 30) } } }));
t('DS-1403 the AWS fallback on: nothing changes', [fb.writes, fb.state, fb.code], [[], null, 0]);
const fbp = runOverflow({ ...ovRoutes({ vars: { [FALLBACK_VAR]: 'on', [OVERFLOW_VAR]: 'on', [STATE_VAR]: pendingState }, live: { 40: { jobs: queue(6, 30) } } }),
  [`repos/${OWN}/actions/runs/40`]: done,
  [`repos/${OWN}/actions/workflows/7/runs?branch=feat%2Fx&event=pull_request&per_page=1`]: { workflow_runs: [{ id: 40 }] } });
t('DS-1403 the AWS fallback on: a run an earlier check cancelled is still re-run, and nothing else changes', [fbp.writes, fbp.state?.pending, fbp.code], [[RERUN], [], 0]);
const broken = runOverflow({ ...ovRoutes({ live: { 40: { jobs: queue(6, 30) } } }), [`repos/${OWN}/actions/runs?status=queued&per_page=100`]: apiErr });
t('DS-1403 a read that fails: nothing written, and the run fails', [broken.writes, broken.state, broken.code], [[], null, 1]);
t('DS-1403 the state is saved on every check that read the repo', [a4.state?.day, a6u.state?.day], ['2026-11-21', '2026-11-21']);

// AC3: every job of tests.yml and base-tests.yml carries the one runs-on expression, pinned here as
// reviewed. Only GitHub evaluates it, so which runner each kind of run lands on is checked on a live
// run labelled ci:aws, not by a second evaluator here.
const ADMIT = "${{ github.actor == 'dependabot[bot]' && 'ubuntu-latest' || vars.DESK_AWS_FALLBACK != 'on' && github.event.pull_request.user.login != 'dependabot[bot]' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && (vars.DESK_CI_OVERFLOW == 'on' || contains(github.event.pull_request.labels.*.name, 'ci:aws')) && 'studia-linux-arm64-4cpu' || 'ubuntu-latest' }}";
const ownWf = (f) => parseWorkflow(readFileSync(join(ROOT, '.github/workflows', f), 'utf8'));
const runsOn = (j) => unquote(j.keys['runs-on']?.value ?? '');
const ciJobs = ['tests.yml', 'base-tests.yml'].flatMap((f) => ownWf(f).jobs.filter((j) => j.keys['runs-on']).map((j) => ({ f, j })));
const exprs = [...new Set(ciJobs.map(({ j }) => runsOn(j)))];
t('DS-1403 AC3 every job in tests.yml and base-tests.yml has the one runs-on expression', [ciJobs.length, exprs.length], [7, 1]);
t('DS-1403 AC3 job names are unchanged, so the required tests check is the same', ciJobs.map(({ j }) => checkNameOf(j)).join(' | '), 'plan | types | shard ${{ matrix.shard }}/${{ matrix.of }} | bash 3.2 shard ${{ matrix.shard }}/${{ matrix.of }} | tests | record main | base gate');
const ownAws = parseCiConfig(readFileSync(join(ROOT, '.github/desk-ci.yml'), 'utf8')).awsLabels;
t('DS-1403 desk-ci.yml declares the AWS label the expression picks', ownAws, [AWS]);
t('DS-1403 AC3 the expression is the reviewed admission rule: hosted for Dependabot, a fork or the fallback on; AWS on overflow or ci:aws', exprs[0], ADMIT);
t('DS-1403 AC3 the rule reads the variables the check writes', [ADMIT.includes(`vars.${OVERFLOW_VAR} == 'on'`), ADMIT.includes(`vars.${FALLBACK_VAR} != 'on'`), ADMIT.includes(`'${AWS}'`)], [true, true, true]);

// AC7: the check is scheduled on the AWS label, gated until the runners take this repo's jobs.
const ov = ownWf('ci-overflow.yml');
const ovJob = ov.jobs[0];
const ovStep = jobSteps(ovJob).find((s) => s.run?.value === 'node desk/bin/aws-fallback.mjs overflow');
const ovEnv = mapping(ovStep?.env?.block ?? []);
t('DS-1403 AC7 every 10 minutes and by hand', [Object.keys(mapping(ov.on.block)), /\*\/10 \* \* \* \*/.test(mapping(ov.on.block).schedule?.block?.[0]?.text ?? '')], [['schedule', 'workflow_dispatch'], true]);
t('DS-1403 AC7 it runs on the declared AWS label, outside the hosted pool (hosted for Dependabot, which the schedule never is, and while the fallback is on and the label is not serving)', runsOn(ovJob), `\${{ github.actor == 'dependabot[bot]' && 'ubuntu-latest' || vars.${FALLBACK_VAR} == 'on' && 'ubuntu-latest' || '${AWS}' }}`);
t('DS-1403 AC7 only while DESK_CI_OVERFLOW_WATCH is on', unquote(ovJob.keys.if?.value ?? ''), "vars.DESK_CI_OVERFLOW_WATCH == 'on'");
t('DS-1403 AC7 the check gets GH_TOKEN, its own repo-scoped write token and the cap', [ovEnv.GH_TOKEN?.value, ovEnv.OVERFLOW_TOKEN?.value, ovEnv.DESK_CI_OVERFLOW_CAP?.value],
  ['${{ github.token }}', '${{ secrets.DESK_CI_OVERFLOW_TOKEN }}', '${{ vars.DESK_CI_OVERFLOW_CAP }}']);
t('DS-1403 the restart list is the workflows whose runs-on reads overflow', OVERFLOW_WORKFLOWS, ['tests.yml', 'base-tests.yml']);
t('DS-1403 a queue read: the oldest, the count, and nothing drained while a job waits past boot', (() => { const q = overflowQueue([{ run: { id: 1, path: '.github/workflows/tests.yml@refs/heads/main' }, jobs: queue(6, 12, 1) }], [AWS], NOW); return [q.oldest.id, q.queued, q.trigger, q.restart, q.drained]; })(), [100, 6, true, [1], false]);
t('DS-1403 BOOT_MS is three minutes', BOOT_MS / 60e3, 3);

// ---- desk-ci.mjs aws-fallback, end to end against a fake gh ------------------------------------
const T = scratch('aws-fallback-');
try {
  const BIN = join(T, 'bin');
  mkdirSync(BIN);
  const LOG = join(T, 'gh.log');
  writeFileSync(join(BIN, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "${LOG}"
case "$*" in
  *"-X DELETE"*) exit 0 ;;
  *"actions/variables/${FALLBACK_VAR}"*) echo '{"value":"on","updated_at":"2026-11-21T10:00:00Z"}' ;;
  *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const DESK_CI = join(dirname(fileURLToPath(import.meta.url)), '../desk/bin/desk-ci.mjs');
  const cli = (...args) => spawnSync(process.execPath, [DESK_CI, 'aws-fallback', ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${BIN}:${process.env.PATH}` } });
  const s = cli('status', '--repo', 'acme/app');
  t('desk-ci.mjs aws-fallback status prints the repo, and fails on the unreadable watchdog runs', [s.status, s.stdout.split('\n')[0]], [1, 'acme/app: AWS fallback on since 2026-11-21T10:00:00Z']);
  // This gh answers `on` after the delete too, so off must say it is not off.
  const o = cli('off', '--repo', 'acme/app');
  t('desk-ci.mjs aws-fallback off deletes the variable', readFileSync(LOG, 'utf8').includes(`api -H Accept: application/vnd.github+json -X DELETE repos/acme/app/actions/variables/${FALLBACK_VAR}`), true);
  t('and, reading it back still on, says it is not off and fails', [o.status, /not off/.test(o.stdout)], [1, true]);
  const ROWS = join(T, 'rows.json');
  writeFileSync(ROWS, JSON.stringify({ 'aws-watch-home': 'acme/ops' }));
  spawnSync(process.execPath, [DESK_CI, 'aws-fallback', 'status', '--repo', 'acme/app'], { encoding: 'utf8', env: { ...process.env, PATH: `${BIN}:${process.env.PATH}`, DESK_CONFIG_FILE: ROWS } });
  t('DS-1373 AC3 desk-ci.mjs aws-fallback status reads the watchdog\'s runs in the configured home', readFileSync(LOG, 'utf8').includes('repos/acme/ops/actions/workflows/aws-fallback-watch.yml/runs?per_page=1'), true);
  t('desk-ci.mjs aws-fallback off wants --repo', cli('off').status, 2);
  t('desk-ci.mjs aws-fallback with no subcommand prints the usage', [cli().status, /aws-fallback off --repo/.test(cli().stderr)], [2, true]);
  // ghCall's own errors from a fake gh: a body cut short, gh failing to read one, a 502 and a 404.
  const BAD = join(T, 'badbin');
  mkdirSync(BAD);
  writeFileSync(join(BAD, 'gh'), `#!/bin/sh
case "$*" in
  *cut) printf '{"jobs":[{"id":1' ;;
  *go) echo 'unexpected end of JSON input' >&2; exit 1 ;;
  *502) echo 'gh: Server Error (HTTP 502)' >&2; exit 1 ;;
  *) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${BAD}:${path}`;
  const ghErr = (p) => { try { ghCall(p); return null; } catch (e) { return e; } };
  try {
    t('DS-1571 ghCall\'s errors for a body cut short, one gh could not read, and a 502 are bad replies; a 404 is not', ['x/cut', 'x/go', 'x/502', 'x/404'].map((p) => badReply(ghErr(p))), [true, true, true, false]);
  } finally { process.env.PATH = path; }
} finally { rmSync(T, { recursive: true, force: true }); }

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
