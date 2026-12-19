// suite: cloud worker (placement, start, PR lookup and report rows)
// layer: L2
// cloud-worker.mjs against the outputs recorded in tests/fixtures/cloud/: placement from triage
// records, the start parsed from `claude --cloud`, a real start through `script` with no terminal of
// its own (a fake claude that prints the recording, and one that refuses the way --print does), the
// PR a session opened, the batch report's cloud row, the session's name, and the finished sessions
// needs-you asks the person to archive.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placement, inLocalShare, runsText, LOCAL_SHARE_WHY, cloudPrompt, deskReviewEnabled, CLOUD_REVIEW_PLUGIN, CLOUD_REVIEW_ROUNDS, parseCloudStart, startCloud, cloudStartMode, firstRunPrompt, findCloudPr, cloudWall, cloudName, finishedCloud, readArchived, recordArchived, cloudStall, cloudEta, parseCloudSend, sendCloud, cloudSendEnded, CLOUD_RETRY_MSG, CLOUD_NO_EFFORT, attributionFound, authorMismatches, stripAttribution, rewriteCommits, ATTRIBUTION_MARKS, unfinishedMark, cloudIdle, cloudFollowUpMsg, CLOUD_IDLE_FOLLOWUPS, cloudFixMsg, CLOUD_DISPUTE_LINE, cloudFixPrompt, shotsRef, CLOUD_ENV_VAR, noVerdictReason, selfReviewOff, deskReviewSettings, CLOUD_MARKETPLACE_DIR, designFetchSetting, environmentArgs, savedEnvironment } from '../desk/bin/cloud-worker.mjs';
import { ticketNeeds } from '../desk/bin/ticket-needs.mjs';
import { cloudFixRoute, runsInCloud, fixInCloud, cloudArchiveWait, localConflictCloud, startsInCloud, fromCloudPr, placeTicket, unpushedIn } from '../desk/bin/pass/shared.mjs';
import { parseCloudEnv } from '../desk/bin/config-schema.mjs';
import { cloudIdleText } from '../desk/bin/desk-q.mjs';
import { execFileSync } from 'node:child_process';
import { attributionForbidden, repoStateOf } from '../desk/bin/desk-env.mjs';
import { costTable, ticketCost, preflightLine } from '../desk/bin/worker-cost.mjs';
import { runningHere } from '../desk/bin/maintenance.mjs';
import { ranInCloud, deskCommitOf, deskCommitStep, staleDesk, staleDeskId, deskPluginStep, deskTarget, DESK_NOT_BUILT, DESK_SOURCE_REPO, DESK_COMMIT_MARK, ticketNotes, relayFor, relaySection, MAX_RELAY } from '../desk/bin/cloud-worker.mjs';
import { cloudFixWait, cloudFixReply, CLOUD_FIX_WAIT_MS, CLOUD_STALL_SHARE, DOCKER_START, cloudIdleNudge, idleSessions, sessionIdle, cloudNudgeWindow, CLOUD_NUDGE_MSG, CLOUD_FOREGROUND } from '../desk/bin/cloud-worker.mjs';
import { readEnded, recordEnded, endCloud, archiveListed, claudeHelp, cloudPushedAfter, cloudArchiveAsks, endedAs, LEASE_REFUSED, WRITER_PUSHED, writerSaid, claimedHead, madeHere, writerMade, writerId, goneClaims, carryGone } from '../desk/bin/cloud-worker.mjs';
import { NO_OWN_ENV, environmentListed } from '../desk/bin/cloud-worker.mjs';
import { cloudStartCommand, cloudStartPark, loginEnv, firstRunGaps, firstRunPark, externalImports, tilde } from '../desk/bin/logins.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cloud');
const fixture = (f) => readFileSync(join(FIX, f), 'utf8');
const S = scratch('desk-cloud-');

// ---- placement (AC3) --------------------------------------------------------
const rec = (o) => ({ ticket: 'K-1', lane: 'A', renders: false, needs_db: false, needs_local: null, ...o });
// With no environment row a ticket stays local for want of one (DS-1480), and says why first.
const at = (o, loc = 'cloud') => { const p = placement(o, loc); return `${p.where}${p.why ? `: ${p.why}` : ''}`; };
const own = parseCloudEnv('widgets (env_01Widgets)');
const NOENV = `local: ${NO_OWN_ENV}`;
t('AC3 at local every ticket runs locally, with no reason to give', at(rec({}), 'local'), 'local');
t('AC3 a ticket that needs nothing local runs in the cloud, in the repo\'s own environment', `${placement(rec({}), 'cloud', { env: own }).where}`, 'cloud');
t('AC3 one that renders runs locally: the browser lock and a dev server', at(rec({ renders: true })), `${NOENV}; it renders: its screenshots need the browser lock and a local dev server`);
t('AC3 a lane D build runs locally', at(rec({ lane: 'D' })).startsWith(`${NOENV}; it renders`), true);
t('AC3 one that needs a database runs locally', at(rec({ needs_db: true })), `${NOENV}; it needs a local database`);
// DS-1291 AC4: a ticket linking a design runs locally until the repo records that cloud sessions fetch design refs.
const designed = rec({ design: { ref: 'origin/main', canvases: [{ url: 'https://claude.ai/design/p/x', saved: 'docs/design/K-1/', snapshot: null }], artifacts: [] } });
const fetchAt = (designFetch, r = designed) => { const p = placement(r, 'cloud', { env: own, designFetch }); return `${p.where}${p.why ? `: ${p.why}` : ''}`; };
t('DS-1291 AC4 a design ticket stays local while cloud-design-fetch is unknown, naming why', fetchAt('unknown'), 'local: it links a design, and config §3b "Cloud sessions fetch design refs" is unknown, not yes, so its design is fetched and rendered on this computer');
t('DS-1291 AC4 and while it is no', fetchAt('no').startsWith('local: it links a design, and config §3b "Cloud sessions fetch design refs" is no, not yes'), true);
t('DS-1291 AC4 with no setting given it stays local', fetchAt(undefined).startsWith('local: it links a design'), true);
t('DS-1291 AC4 at yes it may run in the cloud', fetchAt('yes'), 'cloud');
t('DS-1291 AC4 a spec page linked outside the Design section counts too', fetchAt('unknown', rec({ design: { canvases: [], artifacts: [{ url: 'https://claude.ai/public/artifacts/s' }] } })).startsWith('local: it links a design'), true);
t('DS-1291 AC4 a ticket linking no design is placed as before', fetchAt('unknown', rec({ design: { canvases: [], artifacts: [], figma: false } })), 'cloud');
t('DS-1291 AC4 a design triage could not read counts as one, naming why', fetchAt('unknown', rec({ design_error: 'desk-design check failed' })), 'local: its design could not be read (desk-design check failed), and config §3b "Cloud sessions fetch design refs" is unknown, not yes, so its design is fetched and rendered on this computer');
// AC4: what plan-batch and queue pass placement, read from config §3b.
{
  const cfg = join(S, 'design-fetch-config.md');
  const row = (v) => writeFileSync(cfg, `## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Cloud sessions fetch design refs | \`${v}\` |\n`);
  const was = process.env.DESK_CONFIG;
  process.env.DESK_CONFIG = cfg;
  row('yes');
  t('DS-1291 AC4 a cloud batch reads cloud-design-fetch from config', designFetchSetting('cloud'), 'yes');
  t('DS-1291 AC4 so a design ticket runs in the cloud at yes', fetchAt(designFetchSetting('cloud')), 'cloud');
  t('DS-1291 AC4 a local batch reads no setting', designFetchSetting('local'), 'unknown');
  row('no');
  t('DS-1291 AC4 and at no the design ticket runs locally', fetchAt(designFetchSetting('cloud')).startsWith('local: it links a design, and config §3b "Cloud sessions fetch design refs" is no'), true);
  writeFileSync(cfg, '## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n');
  t('DS-1291 AC4 an unset row reads unknown', designFetchSetting('cloud'), 'unknown');
  if (was === undefined) delete process.env.DESK_CONFIG; else process.env.DESK_CONFIG = was;
}
t('AC3 triage\'s own reason (stub binaries) is the plan\'s reason', at(rec({ needs_local: 'its checks run the stub gh and claude binaries in tests/' })),
  `${NOENV}; its checks run the stub gh and claude binaries in tests/`);
t('AC3 every reason is given', at(rec({ renders: true, needs_db: true })).split('; ').length, 3);
t('AC3 a record that never answered needs_local stays local, and says so', at({ ticket: 'K-1', lane: 'A' }).includes('re-run triage.sh'), true);
const spine = placement(rec({}), 'cloud', { feature: 'it is the feature spine', env: own });
t('AC3 a feature spine or spec owner runs locally, and says so', `${spine.where}: ${spine.why}`, 'local: it is the feature spine');
const leverOnAt = (loc) => { const p = placement(rec({}), loc, { effort: true, env: own }); return `${p.where}: ${p.why}`; };
t('DS-450 AC1 with the effort lever on, a ticket that could run in the cloud runs locally, and says why', leverOnAt('cloud'), `local: ${CLOUD_NO_EFFORT}`);
t('DS-450 AC5 at local the lever gives no reason to state', leverOnAt('local'), 'local: null');
// DS-1480: a session runs only in the repo's own environment, named by id.
t('DS-1480 AC2 with the row naming no environment id, a ticket that needs nothing local stays local, and says why',
  [at(rec({})), runsText(placement(rec({}), 'cloud', { env: parseCloudEnv('widgets') }))].join(' | '), `${NOENV} | runs: local — the repo has no cloud environment of its own: config §3b "Cloud environment" names no environment id`);
t('DS-1480 AC5 a CLI whose --help lists no --environment keeps it local, and says the CLI cannot name an environment',
  runsText(placement(rec({}), 'cloud', { env: own, cli: false })), 'runs: local — the installed Claude Code CLI cannot name an environment: `claude --help` lists no --environment');
t('DS-1480 AC5 one that lists it, or one not read, places it in the cloud', [true, null].map((cli) => placement(rec({}), 'cloud', { env: own, cli }).where).join(), 'cloud,cloud');
t('DS-1480 AC5 --environment is read from claude --help as an option, not a longer one or prose',
  [environmentListed('Options:\n  --environment <environment_id>  Create a cloud session in this environment'), environmentListed('  --environment-file <f>'), environmentListed('an environment variable'), environmentListed('')].join(), 'true,false,false,false');

// ---- DS-1456: a local share of a cloud repo's cloud-able tickets --------------
const j = (x) => JSON.stringify(x);
const keys = Array.from({ length: 400 }, (_, i) => `FX-${i + 1}`);
// The repo names its own environment (DS-1480), which provides nothing a ticket needs.
const shared = (o, share, key) => placement(o, 'cloud', { env: own, share, key });
const drawnLocal = keys.filter((k) => shared(rec({ ticket: k }), 25, k).share).length;
// The binomial 95% interval of 25% over 400 draws: 100 ± 1.96·√(400·0.25·0.75), so 83 to 117.
t('DS-1456 AC5 at 25% the share drawn local over 400 keys lies in the binomial 95% interval', drawnLocal >= 83 && drawnLocal <= 117, true);
const inKey = keys.find((k) => inLocalShare(k, 25));
const outKey = keys.find((k) => !inLocalShare(k, 25));
t('DS-1456 AC4 a cloud-able ticket in the share runs locally, saying so', runsText(shared(rec({}), 25, inKey)), `runs: local — ${LOCAL_SHARE_WHY}`);
t('DS-1456 AC9 the reason is the one the plan prints', LOCAL_SHARE_WHY, 'in the local share (config §3b Worker location)');
t('DS-1456 AC4 one out of the share runs in the cloud', j(shared(rec({}), 25, outKey)), j({ where: 'cloud', why: null }));
t('DS-1456 AC6 the draw depends only on the key: the same key lands on the same side again', keys.every((k) => inLocalShare(k, 25) === inLocalShare(String(k), 25)), true);
t('DS-1456 AC4 a different record for the same key lands on the same side', shared(rec({ lane: 'B', size: 'M' }), 25, inKey).share, true);
t('DS-1456 AC8 a ticket placement keeps local for its own reason is not counted in the share', j(shared(rec({ renders: true }), 25, inKey)),
  j({ where: 'local', why: 'it renders, and cloud environment widgets provides no browser (config §3b "Cloud environment")' }));
t('DS-1456 AC8 nor one needing a database', shared(rec({ needs_db: true }), 99, inKey).share, undefined);
t('DS-1456 the effort lever is no reason of its own: a share ticket stays in the share', placement(rec({}), 'cloud', { env: own, share: 25, key: inKey, effort: true }).share, true);
t('DS-1456 AC3 with no share, placement is as today', j(placement(rec({}), 'cloud', { env: own, key: inKey })), j({ where: 'cloud', why: null }));
t('DS-1480 a ticket in the share of a repo with no environment of its own stays local for that, not the share',
  j(placement(rec({}), 'cloud', { share: 25, key: inKey })), j({ where: 'local', why: NO_OWN_ENV }));
t('DS-1456 AC3 at local, a share is never read', j(placement(rec({}), 'local', { share: 25, key: inKey })), j({ where: 'local', why: null }));
t('DS-1456 no share and no key draws nothing', [inLocalShare(inKey, 0), inLocalShare(null, 50)].join(), 'false,false');

// ---- config §3b "Cloud environment": parsing it, and placement against it ------
const envOf = (raw) => { try { return JSON.stringify(parseCloudEnv(raw)); } catch (e) { return `refused: ${/is "/.test(e.message)}`; } };
t('issue-1550 AC1 the row reads as the environment and what it provides', envOf('widgets: db browser services:redis,mailpit'),
  JSON.stringify({ name: 'widgets', id: null, ids: [], db: true, browser: true, services: ['redis', 'mailpit'] }));
t('issue-1550 AC1 a name alone provides nothing', envOf('widgets'), JSON.stringify({ name: 'widgets', id: null, ids: [], db: false, browser: false, services: [] }));
t('issue-1550 AC3 unset, none and TODO are no environment', [envOf(''), envOf('none'), envOf('TODO'), envOf(null)].join(), 'null,null,null,null');
t('issue-1550 a word it does not know refuses the row', envOf('widgets: db gpu'), 'refused: true');
t('DS-1480 AC1 the row reads the environment id beside its name', envOf('widgets (env_01AbC-d_9): db services:redis'),
  JSON.stringify({ name: 'widgets', id: 'env_01AbC-d_9', ids: ['env_01AbC-d_9'], db: true, browser: false, services: ['redis'] }));
t('DS-1480 AC1 a name and id alone provide nothing', envOf('my widgets (env_01W)'), JSON.stringify({ name: 'my widgets', id: 'env_01W', ids: ['env_01W'], db: false, browser: false, services: [] }));
t('DS-1480 AC1 parentheses that hold no env_ id refuse the row, as does an id after the colon', [envOf('widgets (staging): db'), envOf('widgets ()'), envOf('widgets: db (env_01W)')].join(), 'refused: true,refused: true,refused: true');
// One copy of the environment per Subscription login, each account's own id: the row names them all.
t('the row reads several ids, one per login, the first as id', envOf('widgets (env_01W, env_01X): db'), JSON.stringify({ name: 'widgets', id: 'env_01W', ids: ['env_01W', 'env_01X'], db: true, browser: false, services: [] }));
t('an id repeated is read once', envOf('widgets (env_01W,env_01W)'), JSON.stringify({ name: 'widgets', id: 'env_01W', ids: ['env_01W'], db: false, browser: false, services: [] }));
t('a list with an empty or non-env_ entry refuses the row', [envOf('widgets (env_01W,)'), envOf('widgets (env_01W, staging)'), envOf('widgets (,env_01W)')].join(), 'refused: true,refused: true,refused: true');
const dbAndBrowser = rec({ renders: true, needs_db: true });
const atEnv = (o, raw) => { const p = placement(o, 'cloud', { env: parseCloudEnv(raw) }); return `${p.where}${p.why ? `: ${p.why}` : ''}`; };
t('issue-1550 AC1 a ticket that renders and needs a database runs in the cloud where the row provides both', atEnv(dbAndBrowser, 'widgets (env_01W): db browser'), 'cloud');
t('issue-1550 AC3 with the row unset it stays local, as before', atEnv(dbAndBrowser, 'none'), at(dbAndBrowser));
t('issue-1550 AC1 where the environment lacks one, it stays local naming the row', atEnv(dbAndBrowser, 'widgets (env_01W): db'),
  'local: it renders, and cloud environment widgets provides no browser (config §3b "Cloud environment")');
t('issue-1550 AC1 a service the row names runs in the cloud', atEnv(rec({ needs_services: ['redis'] }), 'widgets (env_01W): services:redis'), 'cloud');
t('issue-1550 AC1 a service it does not name stays local', atEnv(rec({ needs_services: ['redis', 'typesense'] }), 'widgets (env_01W): services:redis'),
  'local: it needs the local service typesense, which cloud environment widgets does not provide (config §3b "Cloud environment")');
t('issue-1550 AC1 needs_local still keeps it local', atEnv(rec({ renders: true, needs_local: 'stub binaries', needs_services: [] }), 'widgets (env_01W): browser'), 'local: stub binaries');
t('issue-1550 AC1 a needs_local triaged before needs_services says to re-triage against the environment', atEnv(rec({ needs_local: 'a local dev server and the browser' }), 'widgets (env_01W): browser'),
  'local: a local dev server and the browser (triaged before config §3b "Cloud environment": re-run triage.sh --force to place it against widgets)');
t('issue-1550 AC3 with the row unset that needs_local reads as before', at(rec({ needs_local: 'a local dev server' })), `${NOENV}; a local dev server`);
t('issue-1550 a lane D ticket needs the browser', ticketNeeds(rec({ lane: 'D' })).browser, true);

// ---- the maintenance window counts only workers on this computer --------------
t('a cloud session is not running here', runningHere({ state: 'running', location: 'cloud' }), false);
t('a local worker is', runningHere({ state: 'running', location: null }), true);
t('a review try on a cloud ticket\'s PR is', runningHere({ state: 'running', location: 'cloud', result: { pr: 9 }, fix: { kind: 'rereview' } }), true);
t('a fix try on a cloud ticket\'s PR is', runningHere({ state: 'running', location: 'cloud', result: { pr: 9 }, fix: { kind: 'review', try: 1, of: 2 } }), true);
t('and so is that worker as its spawn leaves it, its result cleared', runningHere({ state: 'running', location: 'cloud', cloud: { started: 'a', pr_at: 'b' }, result: null, fix: { kind: 'rereview', finished: 'x' } }), true);

// ---- the prompt carries the ticket (AC2) ------------------------------------
const prompt = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix the widget.\n\nAC1: it works', tests: ['bash tests/run.sh'] });
t('AC2 the prompt carries the ticket text', prompt.includes('AC1: it works'), true);
t('AC2 and the branch to push and the PR to open', prompt.includes('branch named exactly `feat/K-1-x`, cut from `main`') && prompt.includes('with K-1 in its title'), true);
t('AC2 and the repo\'s test command', prompt.includes('Run `bash tests/run.sh` before you push'), true);
t('before it pushes, it reads where each server-set value its change branches on is set, and names a source it cannot read as a premise',
  ['read where that value is set', 'every value it can set', 'as a premise'].every((x) => prompt.includes(x)) && prompt.indexOf('read where that value is set') < prompt.indexOf('and push it to origin'), true);
// DS-1291 AC5: a design published on a ref is fetched and unpacked with git alone, the design directory excluded first.
const designed5 = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix the widget.', tests: [], designs: [{ folder: 'K-1', ref: 'refs/desk/designs/K-1' }], designDir: 'docs/design' });
const exclude5 = designed5.indexOf("printf '%s\\n' '/docs/design/' >> .git/info/exclude");
const fetch5 = designed5.indexOf("git fetch --no-tags origin '+refs/desk/designs/K-1:refs/desk/designs/K-1'");
const unpack5 = designed5.indexOf("mkdir -p 'docs/design/K-1' && git archive 'refs/desk/designs/K-1' | tar -x -C 'docs/design/K-1'");
t('DS-1291 AC5 the prompt excludes the design directory, then fetches the ref, then unpacks it', exclude5 > -1 && fetch5 > exclude5 && unpack5 > fetch5, true);
t('DS-1291 AC5 before the work starts', unpack5 < designed5.indexOf('1. Do the smallest change'), true);
// Each path is quoted, so a design directory holding a space or a quote unpacks where it says.
{
  const spaced = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix it.', tests: [], designs: [{ folder: 'K-1', ref: 'refs/desk/designs/K-1' }], designDir: "my designs/it's" });
  const cmd = spaced.split('\n').find((l) => l.includes('mkdir -p')).match(/`([^`]+)`/)[1];
  const out = join(S, 'design-quote');
  mkdirSync(out, { recursive: true });
  const made = execFileSync('sh', ['-c', `${cmd.replace(/ && git archive.*$/, '')} && ls -d "my designs/it's/K-1"`], { cwd: out, encoding: 'utf8' }).trim();
  t('DS-1291 AC5 a design directory with a space and a quote is quoted', `${made} ${spaced.includes("printf '%s\\n' '/my designs/it'\\''s/' >> .git/info/exclude")}`, "my designs/it's/K-1 true");
}
{
  const kept = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix it.', tests: [], designs: [{ folder: 'K-1', ref: 'refs/desk/designs/K-1', keep: ['README.md'] }], designDir: 'docs/design' });
  t('DS-1291 C12 a file the folder tracks is left out of the unpack', kept.includes("git archive 'refs/desk/designs/K-1' -- . ':(exclude,literal)README.md' | tar -x -C 'docs/design/K-1'") && kept.includes('`README.md` is tracked in that folder'), true);
}
t('DS-1291 AC5 with no published design the prompt is as before', cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix the widget.\n\nAC1: it works', tests: ['bash tests/run.sh'], designs: [], designDir: 'docs/design' }) === prompt, true);

// ---- issue-1555: a session with desk-review reviews its own head and posts the verdict ----
const base1555 = { key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix the widget.\n\nAC1: it works', tests: ['bash tests/run.sh'] };
const reviewed = cloudPrompt({ ...base1555, review: { config: { 'review-bar': 'default', 'required-checks': ['Tests', 'Lint'] }, post: true } });
const unposted = cloudPrompt({ ...base1555, review: { config: { 'review-bar': 'default' }, post: false } });
t('issue-1555 fix try 1: with §3 pr-self-review-comment yes, the brief grants the post DESK_CONFIG_FILE cannot carry',
  reviewed.includes('§3 `pr-self-review-comment` to `yes`, which that file cannot carry: so desk-review\'s post step is to post on your own PR'), true);
t('issue-1555 fix try 1: without it, the brief posts nothing and puts the report in the PR body',
  [unposted.includes('post no review on the PR'), unposted.includes('Put the final report in the PR body'), unposted.includes('Post the final verdict'), unposted.includes('put that round\'s report in the PR body')].join(), 'true,true,false,true');
t('issue-1555 fix try 1: a review with no post given reads as no', cloudPrompt({ ...base1555, review: { config: {} } }).includes('post no review on the PR'), true);
const pluginRef = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'desk-review', 'references', 'plugin.md'), 'utf8');
t('issue-1555 fix try 1: desk-review\'s plugin.md takes the brief\'s word for pr-self-review-comment',
  ['carries no §3 permission', 'stands in for §3 `pr-self-review-comment`', 'reads as `no`: report only'].every((x) => pluginRef.includes(x)), true);
t('issue-1555 AC1 with desk-review available, the brief runs it at the pushed head, from the plugin',
  ['/desk:desk-review', CLOUD_REVIEW_PLUGIN, 'at your pushed head'].every((x) => reviewed.includes(x)), true);
t('issue-1555 AC1 it fixes P0 and P1 findings within the session and reviews the new head',
  reviewed.includes('Fix every P0 and P1 it confirms in this session, push, and review the new head again'), true);
t('issue-1555 AC1 it posts the final verdict on the PR in desk\'s format, with the head SHA',
  ['Post the final verdict on the PR in desk\'s format', 'full SHA of the head it reviewed'].every((x) => reviewed.includes(x)), true);
t('issue-1555 AC1 it carries the review rows as DESK_CONFIG_FILE takes them',
  reviewed.includes('set DESK_CONFIG_FILE') && reviewed.includes('`{"review-bar":"default","required-checks":["Tests","Lint"]}`'), true);
t('issue-1555 AC1 the review comes after the draft PR, before the rules and the ticket',
  reviewed.indexOf('4. Open a draft pull request') < reviewed.indexOf('7. Once your draft PR is open') && reviewed.indexOf('7. Once your draft PR is open') < reviewed.indexOf('## The ticket'), true);
t('issue-1555 AC3 it limits its rounds to desk\'s three, then stops and posts',
  CLOUD_REVIEW_ROUNDS === 3 && reviewed.includes('at most 3 review rounds') && reviewed.includes('when round 3 still finds a P0 or P1, stop fixing, post that round\'s verdict'), true);
t('issue-1555 AC2 without desk-review, the brief is as today (main\'s brief, recorded before this change)', cloudPrompt({ ...base1555, review: null }), fixture('prompt-no-review.txt'));
t('issue-1555 AC2 and as the brief with no review given', cloudPrompt(base1555).includes('desk-review'), false);
t('issue-1555 AC2 the brief with the review is today\'s with one step added',
  reviewed.split('\n').filter((l) => !l.startsWith('7. ')).join('\n'), prompt);
const settings = (o) => JSON.stringify({ enabledPlugins: o });
t('issue-1555 the repo\'s settings enabling the desk plugin make desk-review available', deskReviewEnabled(settings({ [CLOUD_REVIEW_PLUGIN]: true })), true);
t('issue-1555 disabled, missing, another value, another plugin, no file or bad JSON: not available',
  [settings({ [CLOUD_REVIEW_PLUGIN]: false }), settings({}), settings({ [CLOUD_REVIEW_PLUGIN]: 'true' }), settings({ 'other@x': true }), '{}', '', '{nope', null, '[]'].map(deskReviewEnabled).some(Boolean), false);
const tj = (name, got, want) => t(name, JSON.stringify(got), JSON.stringify(want));
tj('issue-1857 AC4 a repo with no .claude/settings.json on its default branch (git show prints nothing) has no desk-review', [deskReviewEnabled(''), deskReviewEnabled(null), deskReviewEnabled(undefined)], [false, false, false]);
const enabling = JSON.parse(deskReviewSettings(JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { 'other@x': false } })));
tj('issue-1857 AC1 the settings it offers enable the plugin and keep what the file had', [deskReviewEnabled(JSON.stringify(enabling)), enabling.permissions, enabling.enabledPlugins['other@x']], [true, { allow: ['Bash(ls)'] }, false]);
tj('issue-1857 AC2 its marketplace source is a fixed path in the cloud container, not one on this computer',
  [enabling.extraKnownMarketplaces['desk-skills'], CLOUD_MARKETPLACE_DIR], [{ source: { source: 'directory', path: '/opt/desk-skills-marketplace' } }, '/opt/desk-skills-marketplace']);
tj('issue-1857 AC1 a missing or malformed file starts from nothing', [null, '{nope', '[]'].map((x) => deskReviewEnabled(deskReviewSettings(x))), [true, true, true]);
const said = new Set();
const noVerdict = 'review read from the PR: the head abc123456 has no review verdict';
const reason = noVerdictReason({ line: noVerdict, enabled: false, repo: 'acme/web', said });
t('issue-1857 AC3 a cloud PR with no verdict names why, where its repo does not enable the plugin', reason,
  ' (cloud self-review is off: acme/web\'s .claude/settings.json doesn\'t enable desk@desk-skills, so this PR needs a local review try)');
t('issue-1857 AC3 the reason is the ticket\'s sentence', reason.includes(selfReviewOff('acme/web')) && selfReviewOff('acme/web') === 'cloud self-review is off: acme/web\'s .claude/settings.json doesn\'t enable desk@desk-skills', true);
t('issue-1857 AC3 once per repo: a second PR in the same repo says nothing more', noVerdictReason({ line: noVerdict, enabled: false, repo: 'acme/web', said }), '');
t('issue-1857 AC3 another repo gets its own once', noVerdictReason({ line: noVerdict, enabled: false, repo: 'acme/api', said }).includes('acme/api'), true);
let calls = 0;
const lazy = () => { calls += 1; return false; };
noVerdictReason({ line: 'review read from the PR: round 1 at abc123456, P0=0', enabled: lazy, repo: 'x/l', said: new Set() });
t('issue-1857 AC3 the settings are read only for a line with no verdict, and a function counts as the flag', [calls, noVerdictReason({ line: noVerdict, enabled: lazy, repo: 'x/l', said: new Set() }).includes('x/l'), calls].join(), '0,true,1');
tj('issue-1857 AC3 nothing where the plugin is on, or the head has a verdict',
  [noVerdictReason({ line: noVerdict, enabled: true, repo: 'x/on', said: new Set() }), noVerdictReason({ line: 'review read from the PR: round 1 at abc123456, P0=0', enabled: false, repo: 'x/v', said: new Set() })], ['', '']);

// ---- a cloud ticket that needs the database or a browser: its prompt ----------
const widgets = parseCloudEnv('widgets: db browser services:redis');
const setup = { services: ['redis :6379', 'typesense :8108', 'mailpit:8025'], migrate: ['pnpm db:migrate'], seed: ['apps/api: pnpm db:seed'], dev: ['pnpm dev'], dbVars: ['DATABASE_URL'] };
const shots = shotsRef('feat/K-1-x', '2026-11-28T10:20:30.000Z');
const served = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'T', tests: [], env: widgets, needs: ticketNeeds(rec({ renders: true, needs_db: true, needs_services: ['redis'] })), setup, shots });
t('issue-1550 AC4 each session of a ticket has its own screenshot ref, under its branch', `${shots} ${shots === shotsRef('feat/K-1-x', '2026-11-28T11:00:00.000Z')}`, 'desk-shots/feat/K-1-x/20261128102030 false');
t('issue-1550 AC2 a service item written service:port is matched by its name', cloudPrompt({ key: 'K-1', repo: 'r', base: 'main', branch: 'b', text: 'T', tests: [], env: widgets, needs: ticketNeeds(rec({ needs_services: ['mailpit'] })), setup }).includes('`mailpit:8025`'), true);
t('issue-1550 AC2 the prompt starts the database, points its variable at it, then migrates and seeds',
  ['service postgresql start', '`DATABASE_URL`', 'then run `pnpm db:migrate` and then `pnpm db:seed` in `apps/api`'].every((x) => served.includes(x)), true);
t('issue-1550 AC2 it starts the services the ticket needs, and only those', served.includes('docker compose up -d redis') && !served.includes('typesense'), true);
t('issue-1909 AC2 a ticket that needs services starts the Docker daemon first when docker info fails, in one line',
  `${served.split('\n').filter((l) => l === `- ${DOCKER_START}`).length} ${served.indexOf(DOCKER_START) < served.indexOf('docker compose up -d')} ${DOCKER_START.includes('`docker info`') && DOCKER_START.includes('`service docker start`')}`, '1 true true');
t('issue-1909 AC2 a ticket that needs no services gets no Docker line', cloudPrompt({ key: 'K-1', repo: 'r', base: 'main', branch: 'b', text: 'T', tests: [], env: widgets, needs: ticketNeeds(rec({ needs_db: true })), setup }).includes(DOCKER_START), false);
t('issue-1550 AC2 it takes its screenshots with the environment\'s Chrome, from the dev server', ['`pnpm dev`', 'Chrome for Testing', 'before-<view>.png', 'after-<view>.png'].every((x) => served.includes(x)), true);
t('issue-1550 AC4 it pushes them to the side ref and leaves _drag cells naming them', served.includes(`push it to origin as \`${shots}\``) && served.includes('`_drag before-<view>.png_`'), true);
t('issue-1550 AC6 its first step checks the environment, and stops naming the wrong one',
  served.indexOf(`printenv ${CLOUD_ENV_VAR}`) > -1 && served.indexOf(`printenv ${CLOUD_ENV_VAR}`) < served.indexOf('1. Do the smallest change') && served.includes('`wrong cloud environment: <what it printed, or none>`'), true);
const plain = cloudPrompt({ key: 'K-1', repo: 'r', base: 'main', branch: 'b', text: 'T', tests: [], env: widgets, needs: ticketNeeds(rec({})), setup });
t('issue-1550 AC2 a ticket that needs none of them gets the check but no services section', plain.includes(CLOUD_ENV_VAR) && !plain.includes('What this ticket needs in your environment'), true);
t('issue-1550 AC6 the retry follow-up keeps a session stopped in the wrong environment stopped', CLOUD_RETRY_MSG.includes('stay stopped'), true);
t('issue-1550 AC3 with no environment the prompt is as before', prompt.includes(CLOUD_ENV_VAR) || prompt.includes('desk-shots/'), false);
// ---- issue-1569: the repo's commit and PR rules, and AI attribution ----------
const rules = { author: { name: 'Ada Lovelace', email: 'ada@example.com' }, prTitle: 'type(scope): <TICKET> description', prBody: 'intro · ### Changes · ### Testing', mergeMethod: 'squash', noAttribution: true };
const ruled = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'b', text: 'T', tests: [], rules });
t('issue-1569 AC1 the prompt has a section of the repo\'s rules', ruled.includes("## This repo's rules"), true);
t('issue-1569 AC1 it names the git author, PR title and body shapes and merge method',
  ['Author every commit as `Ada Lovelace <ada@example.com>`', 'PR title: `type(scope): <TICKET> description`', 'PR body: intro · ### Changes · ### Testing', 'merge by squash'].every((x) => ruled.includes(x)), true);
t('issue-1569 AC5 it names the author as git user.name and user.email, and says another author\'s commits are rewritten',
  ['git config user.name "Ada Lovelace"', 'git config user.email "ada@example.com"', 'authored as anyone else has its commits rewritten before it merges'].every((x) => ruled.includes(x)), true);
t('issue-1569 the no-attribution rule names every mark the check looks for', ATTRIBUTION_MARKS.every(([, what]) => ruled.includes(what)), true);
// The hook is installed on its own (install.sh), so it keeps its own BANNED: run both on one table of
// samples, each a mark or a near miss, and they must flag the same marks, in the same order, on each.
const samples = [
  'Co-Authored-By: Claude <x@y.z>', 'co-authored-by = Anthropic bot', 'Co-Authored-By: Jane <jane@example.com>',
  'Claude-Session: abc', 'claude-session=1', 'Claude session notes',
  '🤖 Generated with [Claude Code](https://claude.ai/code)', 'generated with claude code', 'Generated with Claude',
  'NOREPLY@anthropic.com', 'noreply@anthropic.org', 'https://claude.ai/code/session_01X', 'https://claude.ai/code', '🤖', 'a plain commit message',
];
const hookPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'deny-ai-attribution.py');
const hookHits = JSON.parse(execFileSync('python3', ['-c',
  'import importlib.util, json, sys\ns = importlib.util.spec_from_file_location("h", sys.argv[1]); h = importlib.util.module_from_spec(s); s.loader.exec_module(h)\n' +
  'print(json.dumps([[i for i, b in enumerate(h.BANNED) if b.search(x)] for x in json.load(sys.stdin)]))', hookPath],
  { input: JSON.stringify(samples), encoding: 'utf8' }));
const jsHits = samples.map((x) => ATTRIBUTION_MARKS.flatMap(([re], i) => (re.test(x) ? [i] : [])));
t('issue-1569 the check\'s marks flag what the attribution hook\'s BANNED flags, mark for mark, on every sample', JSON.stringify(hookHits), JSON.stringify(jsHits));
t('issue-1569 and every mark is flagged by some sample, and some sample by none', ATTRIBUTION_MARKS.every((_, i) => jsHits.some((h) => h.includes(i))) && jsHits.some((h) => !h.length), true);
t('issue-1569 AC1 where §5 forbids attribution, it rules out the trailer, session link and footer in commits, PR body and comments',
  ['No AI attribution', 'Co-Authored-By', 'Claude-Session', 'claude.ai/code/session_', 'Generated with Claude Code', 'noreply@anthropic.com', 'commit messages', 'PR title and body', 'PR comments'].every((x) => ruled.includes(x)), true);
t('issue-1569 AC1 the rules come before the ticket text', ruled.indexOf("## This repo's rules") < ruled.indexOf('## The ticket'), true);
const allowed = cloudPrompt({ key: 'K-1', repo: 'r', base: 'main', branch: 'b', text: 'T', tests: [], rules: { ...rules, noAttribution: false } });
t('issue-1569 AC1 where attribution is allowed, nothing rules it out', allowed.includes('No AI attribution') || allowed.includes('Co-Authored-By'), false);
t('issue-1569 AC1 and the other rules stay', allowed.includes('Author every commit as'), true);
t('issue-1569 AC1 with no rules set, there is no rules section', prompt.includes("This repo's rules"), false);
t('issue-1569 §5 read as the hook reads it: forbidden', [attributionForbidden('forbidden'), attributionForbidden('`forbidden` (hook)'), attributionForbidden('allowed'), attributionForbidden(null)].join(), 'true,true,false,false');

const clean = { body: 'What changed.', commits: [{ oid: 'abcdef1234', messageHeadline: 'fix: K-1 x', messageBody: '', authors: [{ name: 'Ada', email: 'ada@example.com' }] }], comments: [{ author: { login: 'ada' }, body: 'LGTM' }] };
t('issue-1569 AC2 a PR with no attribution has none found', attributionFound(clean).length, 0);
const marked = {
  body: 'Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)',
  commits: [
    { oid: 'abcdef1234', messageHeadline: 'fix: K-1 x', messageBody: 'Co-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01X', authors: [{ name: 'Ada', email: 'ada@example.com' }] },
    { oid: '9876543210', messageHeadline: 'chore', messageBody: '', authors: [{ name: 'Claude', email: 'noreply@anthropic.com' }] },
  ],
  comments: [{ author: { login: 'ada' }, body: 'see https://claude.ai/code/session_02Y' }],
};
const found = attributionFound(marked);
t('issue-1569 AC2 a co-author trailer in a commit is found, naming the commit', found.includes("a Co-Authored-By trailer naming Claude or Anthropic in commit abcdef1's message"), true);
t('issue-1569 AC2 so is a session trailer and its link', found.includes("a Claude-Session trailer in commit abcdef1's message") && found.includes("a claude.ai/code/session_ link in commit abcdef1's message"), true);
t('issue-1569 AC2 an Anthropic author email is found', found.includes("noreply@anthropic.com in commit 9876543's authors"), true);
t('issue-1569 AC2 the footer and robot emoji in the PR body are found', found.includes('a "Generated with Claude Code" footer in the PR body') && found.includes('the robot emoji in the PR body'), true);
t('issue-1569 AC2 a session link in a comment is found, naming it', found.includes('a claude.ai/code/session_ link in comment 1 by ada'), true);
t('issue-1569 AC2 an empty view finds nothing', attributionFound({}).length, 0);

const ada = { name: 'Ada Lovelace', email: 'ada@example.com' };
t('issue-1569 AC5 commits authored as the expected email pass, case aside', authorMismatches({ commits: [{ oid: 'a1', authors: [{ name: 'Ada', email: 'ADA@example.com' }] }] }, ada).length, 0);
t('issue-1569 AC5 a co-authored commit with the expected author among its authors passes', authorMismatches({ commits: [{ oid: 'a1', authors: [{ name: 'Bot', email: 'bot@x' }, { name: 'Ada', email: 'ada@example.com' }] }] }, ada).length, 0);
t('issue-1569 AC5 a commit authored as anyone else is named, with who it was authored as',
  authorMismatches(marked, ada).join('|'), 'commit 9876543 authored as Claude <noreply@anthropic.com>, not Ada Lovelace <ada@example.com>');
t('issue-1569 AC5 with no author known, nothing is checked', authorMismatches(marked, null).length, 0);

// ---- removing attribution (issue-1569 AC2) -----------------------------------
t('issue-1569 AC2 stripAttribution drops each marked line and the blank lines that leaves at the end',
  JSON.stringify(stripAttribution('Done.\n\nKeep this.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)\n')), JSON.stringify('Done.\n\nKeep this.'));
t('issue-1569 AC2 stripAttribution leaves a clean text as it was', stripAttribution('a\n\nb'), 'a\n\nb');
t('issue-1569 AC2 stripAttribution of nothing but attribution is empty', stripAttribution('Co-Authored-By: Claude <noreply@anthropic.com>'), '');
{
  // A real repo: a base commit, then two cloud commits authored as Claude with its trailers.
  const repo = join(S, 'rewrite');
  mkdirSync(repo, { recursive: true });
  const env = (who) => ({ ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email });
  const claude = { name: 'Claude', email: 'noreply@anthropic.com' };
  const run = (args, o = {}) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: env(ada), ...o });
  run(['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'a.txt'), 'a\n'); run(['add', '.']); run(['commit', '-q', '-m', 'base']);
  run(['checkout', '-q', '-b', 'cloud']);
  writeFileSync(join(repo, 'b.txt'), 'b\n'); run(['add', '.']);
  run(['commit', '-q', '-m', 'feat: one\n\nWhy it is.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01X'], { env: env(claude) });
  writeFileSync(join(repo, 'c.txt'), 'c\n'); run(['add', '.']);
  run(['commit', '-q', '-m', 'feat: two'], { env: env(claude) });
  const git = (args, { env: e, input } = {}) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...(e ?? process.env), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, input: input ?? '' });
  const old = run(['rev-parse', 'cloud']).trim();
  const r = rewriteCommits(git, { head: old, base: 'main', author: ada });
  t('issue-1569 AC2 rewriteCommits rewrites each commit the base lacks', r.n, 2);
  t('issue-1569 AC2 the rewritten head has the old head\'s tree', r.head && run(['rev-parse', `${r.head}^{tree}`]).trim(), run(['rev-parse', `${old}^{tree}`]).trim());
  t('issue-1569 AC2 the rewritten commits sit on the same base', r.head && run(['rev-parse', `${r.head}~2`]).trim(), run(['rev-parse', 'main']).trim());
  const log = r.head ? run(['log', '--format=%an <%ae>|%cn <%ce>|%B', 'main..' + r.head]) : '';
  t('issue-1569 AC2 every rewritten commit is authored and committed as the repo identity', log.split('\n').filter((l) => l.includes('|')).every((l) => l.startsWith('Ada Lovelace <ada@example.com>|Ada Lovelace <ada@example.com>|')), true);
  t('issue-1569 AC2 the trailers are gone, and the rest of the message stays', /Co-Authored-By|Claude-Session/.test(log) || !log.includes('Why it is.') || !log.includes('feat: two'), false);
  t('issue-1569 AC2 the author dates are kept', r.head && run(['log', '-1', '--format=%aI', r.head]).trim(), run(['log', '-1', '--format=%aI', old]).trim());
  t('issue-1569 AC2 the original branch is left alone', run(['rev-parse', 'cloud']).trim(), old);
  // A git whose diff finds the trees differ: the rewrite is refused, never pushed.
  const differs = (args, o) => { if (args[0] === 'diff') throw new Error('trees differ'); return git(args, o); };
  t('issue-1569 AC2 a rewrite whose tree differs is refused', rewriteCommits(differs, { head: old, base: 'main', author: ada }).error, `the rewrite of ${old.slice(0, 7)} would change its tree`);
  const kept = rewriteCommits(git, { head: old, base: 'main', author: ada, strip: false });
  const keptLog = kept.head ? run(['log', '--format=%an <%ae>|%B', 'main..' + kept.head]) : '';
  t('issue-1569 AC5 where §5 allows attribution, a rewrite for the author alone keeps the trailers', keptLog.includes('Co-Authored-By: Claude') && keptLog.includes('Claude-Session:') && keptLog.includes('Ada Lovelace <ada@example.com>|'), true);
  t('issue-1569 AC2 a head with nothing the base lacks is refused', /has no commits that main lacks/.test(rewriteCommits(git, { head: run(['rev-parse', 'main']).trim(), base: 'main', author: ada }).error ?? ''), true);
}

// ---- the start (AC2, AC4) ---------------------------------------------------
const started = parseCloudStart(fixture('created.txt'));
t('AC2 the recorded start gives the session id', started.session, 'session_01Vy49H7Z4T3CSgAhSxsuhqj');
t('AC2 and its URL', started.url, 'https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj?from=cli&m=0');
t('AC2 terminal noise around it is ignored', parseCloudStart(`\x1b[?25l${fixture('created.txt').replace(/\n/g, '\r\n')}\x1b[0m`).session, 'session_01Vy49H7Z4T3CSgAhSxsuhqj');
t('AC2 so is the ^D and backspaces BSD script echoes when its input ends', parseCloudStart(`^D\b\b${fixture('created.txt')}`).session, 'session_01Vy49H7Z4T3CSgAhSxsuhqj');
// A real start made as startCloud makes it on macOS, with no terminal of its own (2.1.314): its noise
// includes ESC 7/ESC 8, ESC ( B and SI, and its title is the CLI's summary, not the description.
const noTty = parseCloudStart(fixture('created-no-tty.txt'));
t('AC4 the recorded no-TTY start gives the session id', noTty.session ?? JSON.stringify(noTty), 'session_01Vy49H8UHjQ9wbruRKguWDD');
t('AC4 and its URL', noTty.url, 'https://claude.ai/code/session_01Vy49H8UHjQ9wbruRKguWDD?from=cli&m=0');
t('AC4 and the title the CLI chose, free of terminal noise', noTty.title, 'No-TTY recording');
t('AC4 print mode\'s refusal is an error, word for word', parseCloudStart(fixture('print-refused.txt')).error, 'Error: --cloud cannot be combined with --print.');
t('AC4 stream-json\'s refusal is an error, word for word', parseCloudStart(fixture('stream-json-refused.txt')).error, 'Error: --cloud <session_id> does not support --output-format stream-json');
t('AC4 a message queued to a session is not a start', !!parseCloudStart(fixture('send-json.json')).error, true);
t('AC4 no output at all is an error', parseCloudStart('').error, 'it printed nothing');

// A real start through `script`, this process having no terminal: a fake claude prints the recording.
const fake = (name, body) => { const p = join(S, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p; };
const ok = fake('claude-ok', `[ "$1" = --cloud ] || exit 9\nprintf '%s\\n' "$2" > "${join(S, 'prompt.txt')}"\ncat "${join(FIX, 'created.txt')}"`);
const real = startCloud(prompt, { claude: ok, timeout: 30_000 });
t('AC2 spawned without a terminal, the session is read through script', real.session ?? JSON.stringify(real), 'session_01Vy49H7Z4T3CSgAhSxsuhqj');
let sent = '';
try { sent = readFileSync(join(S, 'prompt.txt'), 'utf8'); } catch { /* not run */ }
t('AC2 and the whole prompt reached claude --cloud as one argument', sent.includes('AC1: it works') && sent.includes('Work ticket K-1'), true);
const okNoTty = fake('claude-ok-no-tty', `[ "$1" = --cloud ] || exit 9\ncat "${join(FIX, 'created-no-tty.txt')}"`);
const realNoTty = startCloud(prompt, { claude: okNoTty, timeout: 30_000 });
t('AC4 the no-TTY recording read back through script gives its session', realNoTty.session ?? JSON.stringify(realNoTty), 'session_01Vy49H8UHjQ9wbruRKguWDD');
const named = fake('claude-named', `[ "$1" = --cloud ] || exit 9\nprintf '%s|%s' "$3" "$4" > "${join(S, 'name.txt')}"\ncat "${join(FIX, 'created.txt')}"`);
startCloud(prompt, { claude: named, name: 'widgets-ticket-K-1', timeout: 30_000 });
let gave = '';
try { gave = readFileSync(join(S, 'name.txt'), 'utf8'); } catch { /* not run */ }
t('a session started with a name gets --name <name> after its prompt', gave, '--name|widgets-ticket-K-1');
t('the name is <repo>-ticket-<KEY>, from the repo part of owner/name', cloudName('acme/widgets', 'K-1'), 'widgets-ticket-K-1');
const refuses = fake('claude-no', `cat "${join(FIX, 'print-refused.txt')}" >&2\nexit 1`);
t('AC4 a start the CLI refuses returns its error', startCloud(prompt, { claude: refuses, timeout: 30_000 }).error?.startsWith('Error: --cloud cannot be combined with --print.'), true);
t('AC4 a claude that is not there is an error, not a session', !!startCloud(prompt, { claude: join(S, 'missing'), timeout: 30_000 }).error, true);
// #1976: §3b "Cloud sessions start in Auto" on passes --permission-mode auto to claude --cloud; off, nothing.
const argvOf = fake('claude-argv', `shift 2\nprintf '%s|' "$@" > "${join(S, 'argv.txt')}"\ncat "${join(FIX, 'created.txt')}"`);
const startArgs = (row) => { rmSync(join(S, 'argv.txt'), { force: true }); const s = startCloud(prompt, { claude: argvOf, name: 'widgets-ticket-K-1', mode: cloudStartMode(row), timeout: 30_000 }); try { return `${s.session} ${readFileSync(join(S, 'argv.txt'), 'utf8')}`; } catch { return 'not run'; } };
t('#1976 AC4 with the row on, the argv carries --permission-mode auto', startArgs('on'), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|--permission-mode|auto|');
t('#1976 AC4 unset, the row is on', startArgs(null), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|--permission-mode|auto|');
t('#1976 AC4 with the row off, the argv carries no permission mode', startArgs('off'), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|');
// DS-1220 AC4: a start the CLI refuses the mode on (tests/fixtures/cloud/mode-refused.txt, an argument it
// rejects, or Auto not available) is an error naming the flag, marked modeRefused, and is made once:
// never again without the mode, as that session would open in Accept edits. Each fake below would start
// a session without the flag, and counts its starts.
const js = JSON.stringify;
const countedNoMode = (name, refusal) => fake(name, `printf x >> "${join(S, `${name}.starts`)}"\nfor a in "$@"; do [ "$a" = --permission-mode ] && { ${refusal} >&2; exit 1; }; done\ncat "${join(FIX, 'created.txt')}"`);
const startsOf = (name) => { try { return readFileSync(join(S, `${name}.starts`), 'utf8').length; } catch { return 0; } };
const refusedStart = startCloud(prompt, { claude: countedNoMode('claude-mode-no', `cat "${join(FIX, 'mode-refused.txt')}"`), mode: 'auto', timeout: 30_000 });
t('DS-1220 AC4 a start the CLI refuses the mode on is an error naming the refused flag', refusedStart.error, "claude --cloud refused --permission-mode auto: error: unknown option '--permission-mode' (exit 1)");
t('DS-1220 AC4 marked modeRefused, with no session, started once and not again without the mode', js([refusedStart.modeRefused, refusedStart.session ?? null, startsOf('claude-mode-no')]), js([true, null, 1]));
const badValue = "error: option '--permission-mode <mode>' argument 'auto' is invalid. Allowed choices are default, plan.";
const valueNo = startCloud(prompt, { claude: countedNoMode('claude-mode-value', `echo "${badValue}"`), mode: 'auto', timeout: 30_000 });
t('DS-1220 AC4 an argument it rejects is a refusal too', js([valueNo.modeRefused, valueNo.error, startsOf('claude-mode-value')]), js([true, `claude --cloud refused --permission-mode auto: ${badValue} (exit 1)`, 1]));
const unavailable = startCloud(prompt, { claude: countedNoMode('claude-mode-account', "echo 'Error: Auto mode is not available for this account.'"), mode: 'auto', timeout: 30_000 });
t('DS-1220 AC4 so is Auto not available to the account', js([unavailable.modeRefused, unavailable.session ?? null, startsOf('claude-mode-account')]), js([true, null, 1]));
const refusedOther = startCloud(prompt, { claude: refuses, mode: 'auto', timeout: 30_000 });
t('DS-1220 AC4 any other refused start returns its own error, not marked modeRefused', `${refusedOther.error?.startsWith('Error: --cloud cannot be combined with --print.')} ${refusedOther.modeRefused}`, 'true undefined');
t('DS-1220 AC4 nor is a start that gives its session', startCloud(prompt, { claude: argvOf, mode: 'auto', timeout: 30_000 }).modeRefused, undefined);
t('DS-1220 with the row off no mode is passed, so the start is made as before', startCloud(prompt, { claude: countedNoMode('claude-mode-off', `cat "${join(FIX, 'mode-refused.txt')}"`), mode: cloudStartMode('off'), timeout: 30_000 }).session, 'session_01Vy49H7Z4T3CSgAhSxsuhqj');
// DS-1480 AC1: the repo's environment id goes as --environment, before the other flags.
const envArgs = () => { rmSync(join(S, 'argv.txt'), { force: true }); const s = startCloud(prompt, { claude: argvOf, name: 'widgets-ticket-K-1', mode: 'auto', environment: 'env_01W', timeout: 30_000 }); try { return `${s.session} ${readFileSync(join(S, 'argv.txt'), 'utf8')}`; } catch { return 'not run'; } };
t('DS-1480 AC1 a start given the repo\'s environment id carries --environment with it', envArgs(), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|--environment|env_01W|--permission-mode|auto|');
// A refusal naming the environment is never made again without it, nor is a refused mode (DS-1220).
const refusesEnv = fake('claude-no-env', `printf x >> "${join(S, 'env-starts.txt')}"\nfor a in "$@"; do [ "$a" = --environment ] && { echo 'Error: environment env_01W not found' >&2; exit 1; }; done\ncat "${join(FIX, 'created.txt')}"`);
rmSync(join(S, 'env-starts.txt'), { force: true });
const envNo = startCloud(prompt, { claude: refusesEnv, mode: 'auto', environment: 'env_01W', timeout: 30_000 });
t('DS-1480 a start whose --environment is refused returns the refusal, marked, after one start', `${envNo.error} ${envNo.environmentRefused} ${!!envNo.session} ${readFileSync(join(S, 'env-starts.txt'), 'utf8')}`, 'Error: environment env_01W not found (exit 1) true false x');
const envKept = fake('claude-env-kept', `printf x >> "${join(S, 'env-kept.txt')}"\nhas_env=no; for a in "$@"; do [ "$a" = --environment ] && has_env=yes; done\nfor a in "$@"; do [ "$a" = --permission-mode ] && { echo "Error: Auto mode is not available for this account. env=$has_env" >&2; exit 1; }; done\ncat "${join(FIX, 'created.txt')}"`);
rmSync(join(S, 'env-kept.txt'), { force: true });
const keptEnv = startCloud(prompt, { claude: envKept, mode: 'auto', environment: 'env_01W', timeout: 30_000 });
t('DS-1220 DS-1480 a refused mode, started with --environment, is not started again without either', `${keptEnv.session ?? null} ${keptEnv.modeRefused} ${keptEnv.environmentRefused} ${keptEnv.error.includes('env=yes')} ${readFileSync(join(S, 'env-kept.txt'), 'utf8')}`, 'null true undefined true x');
// Claude Code 2.1.352 takes only a self-hosted ccpool_ id on --environment and refuses an env_ one, which
// a session reaches only as the login's saved default (remote.defaultEnvironmentId): an env_ id that is
// that default starts with no flag; any other id is still passed, so it is refused, never started elsewhere.
const loginDir = (name, settings) => { const d = join(S, name); mkdirSync(d, { recursive: true }); if (settings !== undefined) writeFileSync(join(d, 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings)); return { ...process.env, CLAUDE_CONFIG_DIR: d }; };
const savedW = loginDir('login-saved-w', { theme: 'auto', remote: { defaultEnvironmentId: 'env_01W' } });
const savedOther = loginDir('login-saved-other', { remote: { defaultEnvironmentId: 'env_01X' } });
const savedNone = loginDir('login-saved-none', { theme: 'auto' });
const savedNoFile = loginDir('login-saved-nofile');
const savedBroken = loginDir('login-saved-broken', '{ not json');
const savedPool = loginDir('login-saved-pool', { remote: { defaultEnvironmentId: 'ccpool_01W' } });
t('savedEnvironment reads the login\'s remote.defaultEnvironmentId', savedEnvironment(savedW), 'env_01W');
t('savedEnvironment is null with no saved default, no settings.json or one that does not parse', js([savedEnvironment(savedNone), savedEnvironment(savedNoFile), savedEnvironment(savedBroken)]), js([null, null, null]));
t('an env_ id that is the login\'s saved default starts with no --environment', js(environmentArgs('env_01W', savedW)), js([]));
t('an env_ id that is not the saved default is still passed, so the start is refused rather than run in another environment', js(environmentArgs('env_01W', savedOther)), js(['--environment', 'env_01W']));
t('an env_ id is passed where the login saved no default, or its settings do not read', js([environmentArgs('env_01W', savedNone), environmentArgs('env_01W', savedNoFile), environmentArgs('env_01W', savedBroken)]), js([['--environment', 'env_01W'], ['--environment', 'env_01W'], ['--environment', 'env_01W']]));
t('a self-hosted ccpool_ id is passed even where it is the saved default', js(environmentArgs('ccpool_01W', savedPool)), js(['--environment', 'ccpool_01W']));
t('no environment, no arguments', js([environmentArgs(null, savedW), environmentArgs('', savedW)]), js([[], []]));
t('of several ids, the one the login saved starts with no --environment, wherever it is in the list', js([environmentArgs(['env_01X', 'env_01W'], savedW), environmentArgs(['env_01W', 'env_01X'], savedW)]), js([[], []]));
t('of several ids, none of them saved passes the first, so the start is refused', js([environmentArgs(['env_01Y', 'env_01Z'], savedW), environmentArgs(['env_01Y', 'env_01Z'], savedNone)]), js([['--environment', 'env_01Y'], ['--environment', 'env_01Y']]));
const envArgsAs = (env) => { rmSync(join(S, 'argv.txt'), { force: true }); const s = startCloud(prompt, { claude: argvOf, name: 'widgets-ticket-K-1', mode: 'auto', environment: 'env_01W', timeout: 30_000, env }); try { return `${s.session} ${readFileSync(join(S, 'argv.txt'), 'utf8')}`; } catch { return 'not run'; } };
t('a start in the env_ environment the login saved carries no --environment, and keeps its mode', envArgsAs(savedW), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|--permission-mode|auto|');
t('a start whose login saved another environment still carries --environment', envArgsAs(savedOther), 'session_01Vy49H7Z4T3CSgAhSxsuhqj --name|widgets-ticket-K-1|--environment|env_01W|--permission-mode|auto|');
// Only a refusal naming --environment or the id is the environment's: one that merely says "environment" is not.
const modeWord = fake('claude-mode-word', `for a in "$@"; do [ "$a" = --permission-mode ] && { echo 'Error: Auto mode is not available in this environment' >&2; exit 1; }; done\ncat "${join(FIX, 'created.txt')}"`);
const wordKept = startCloud(prompt, { claude: modeWord, mode: 'auto', environment: 'env_01W', timeout: 30_000 });
t('DS-1480 a refused mode whose message says "environment" is the mode\'s refusal, not read as the environment refused', `${wordKept.session ?? null} ${wordKept.modeRefused} ${wordKept.environmentRefused}`, 'null true undefined');
// DS-1220 with DS-1444's flags: a refusal naming none of them drops the flags, never the mode, and one
// naming the mode is the mode's refusal whatever flags are left.
const flagsNo = fake('claude-flags-no', `shift 2\nprintf x >> "${join(S, 'flags-starts.txt')}"\nfor a in "$@"; do [ "$a" = --effort ] && { echo 'Error: something went wrong' >&2; exit 1; }; done\nprintf '%s|' "$@" > "${join(S, 'flags-argv.txt')}"\ncat "${join(FIX, 'created.txt')}"`);
rmSync(join(S, 'flags-starts.txt'), { force: true });
const flagsDropped = startCloud(prompt, { claude: flagsNo, name: 'n', mode: 'auto', flags: [['--effort', 'high']], timeout: 30_000 });
t('DS-1220 an unnamed refusal with flags drops the flags and keeps the mode', `${flagsDropped.session} ${flagsDropped.modeRefused} ${flagsDropped.refused?.map((x) => x.flag).join(',')} ${readFileSync(join(S, 'flags-argv.txt'), 'utf8')} ${readFileSync(join(S, 'flags-starts.txt'), 'utf8')}`, 'session_01Vy49H7Z4T3CSgAhSxsuhqj undefined --effort --name|n|--permission-mode|auto| xx');
const modeWithFlags = startCloud(prompt, { claude: countedNoMode('claude-mode-flags', `cat "${join(FIX, 'mode-refused.txt')}"`), mode: 'auto', flags: [['--model', 'opus']], timeout: 30_000 });
t('DS-1220 a mode refusal with flags left is still the mode\'s, started once', js([modeWithFlags.modeRefused, modeWithFlags.session ?? null, startsOf('claude-mode-flags')]), js([true, null, 1]));
const unparsed = fake('claude-unparsed', `printf x >> "${join(S, 'starts.txt')}"\necho 'Starting session...'`);
rmSync(join(S, 'starts.txt'), { force: true });
const once = startCloud(prompt, { claude: unparsed, mode: 'auto', timeout: 30_000 });
t('#1976 a start that exits 0 with output it cannot read is not made again', `${!!once.error} ${readFileSync(join(S, 'starts.txt'), 'utf8')}`, 'true x');
// #1581: the session starts under the login whose env it is given, the repo's subscription's folder.
const whose = fake('claude-whose', `printf '%s' "\${CLAUDE_CONFIG_DIR-unset}" > "${join(S, 'login.txt')}"\ncat "${join(FIX, 'created.txt')}"`);
const loginOf = (env) => { rmSync(join(S, 'login.txt'), { force: true }); startCloud(prompt, { claude: whose, timeout: 30_000, env }); try { return readFileSync(join(S, 'login.txt'), 'utf8'); } catch { return 'not run'; } };
const studia = { tool: 'claude', name: 'studia', folder: '~/.claude-logins/studia', configDir: '/home/u/.claude-logins/studia' };
t('#1581 AC1 a login\'s env starts claude --cloud with its folder as CLAUDE_CONFIG_DIR', loginOf(loginEnv(studia, { ...process.env, CLAUDE_CONFIG_DIR: '/home/u/.claude' })), studia.configDir);
t('#1581 AC1 the default login\'s env starts it with none', loginOf(loginEnv({ tool: 'claude', name: 'default', folder: '~/.claude', configDir: null }, { ...process.env, CLAUDE_CONFIG_DIR: studia.configDir })), 'unset');
const hangs = fake('claude-hangs', 'sleep 5');
const hung = startCloud(prompt, { claude: hangs, timeout: 1_000 });
t('#1581 AC3 a start with no answer in its timeout says so, marked timed out', `${hung.error} ${hung.timedOut}`, 'no answer in 1s true');
t('#1581 AC3 a refused start is not marked timed out', startCloud(prompt, { claude: refuses, timeout: 30_000 }).timedOut, undefined);
t('#1581 AC3 the one-time command for a login is its cloud start, run in its folder', cloudStartCommand(studia), 'CLAUDE_CONFIG_DIR=~/.claude-logins/studia claude --cloud "<any prompt>"');
t('#1581 AC3 and for the default login, with no prefix', cloudStartCommand({ tool: 'claude', name: 'default', folder: '~/.claude', configDir: null }), 'claude --cloud "<any prompt>"');

// ---- issue-1642: first-run prompts ------------------------------------------
// A start that times out on a first-run prompt names it, and the fix is run from the checkout.
t('issue-1642 AC1 captured output ending at the trust dialog is the trust dialog', firstRunPrompt(fixture('trust-dialog.txt')), 'trust');
t('issue-1642 AC1 the external imports prompt after it is that prompt', firstRunPrompt(`${fixture('trust-dialog.txt')}\n${fixture('external-imports.txt')}`), 'imports');
t('issue-1642 AC1 the environment-variables prompt is named', firstRunPrompt('Allow this session to use the environment variables set for this environment? (y/n)'), 'env');
t('issue-1642 AC1 a recorded start shows no prompt', firstRunPrompt(fixture('created.txt')), null);
const atTrust = fake('claude-trust', `cat "${join(FIX, 'trust-dialog.txt')}"\nsleep 5`);
const waited = startCloud(prompt, { claude: atTrust, timeout: 1_500 });
t('issue-1642 AC1 a start that times out at the trust dialog says it waits on it', `${waited.timedOut} ${waited.waits}`, 'true trust');
t('issue-1642 AC1 one that times out with nothing to show names no prompt', hung.waits, undefined);
const ck = join(S, 'code', 'desk-skills');
mkdirSync(ck, { recursive: true });
const lg = { tool: 'claude', name: 'studia', folder: join(S, 'login'), configDir: join(S, 'login') };
mkdirSync(lg.configDir, { recursive: true });
const parkLine = firstRunPark(['trust'], { who: 'login studia', login: lg, checkout: ck, gave: 'no answer in 120s' });
t('issue-1642 AC1 its park names the trust dialog', parkLine.includes('it is waiting on the folder-trust dialog ("Is this a project you created or one you trust?")'), true);
t('issue-1642 AC1 and the exact fix, from the checkout under the login', parkLine.endsWith(`from the checkout: cd ${tilde(ck)} && CLAUDE_CONFIG_DIR=${lg.folder} claude, then choose "Yes, I trust this folder", and exit`), true);
// The pass's step between them (spawnCloud): the captured trust-dialog start becomes the park.
const startPark = cloudStartPark(waited, { who: 'login studia', login: lg, checkout: ck });
t('issue-1642 AC4 a captured trust-dialog start parks naming trust', startPark.includes('gave no answer in 1.5s: it is waiting on the folder-trust dialog'), true);
t('issue-1642 AC4 and the checkout the fix runs from', startPark.includes(`from the checkout: cd ${tilde(ck)} && `), true);
t('issue-1642 AC4 a timeout showing no prompt parks on the one-time cloud start', cloudStartPark(hung, { who: 'w', login: lg, checkout: ck }).endsWith(`answer it: ${cloudStartCommand(lg)}`), true);
t('issue-1642 AC4 a refused start parks on what it said', cloudStartPark({ error: 'refused: x' }, { who: 'w', login: lg, checkout: ck }), 'refused: x');
t('issue-1642 AC1 the environment-variables prompt is answered from a cloud start', firstRunPark(['env'], { who: 'w', login: lg, checkout: ck }).endsWith(`cd ${tilde(ck)} && CLAUDE_CONFIG_DIR=${lg.folder} claude --cloud "<any prompt>", then answer it, and exit`), true);
{
  const was = process.env.HOME;
  process.env.HOME = S;
  const spaced = firstRunPark(['trust'], { who: 'w', login: lg, checkout: join(S, 'my code', 'x') });
  const plain = firstRunPark(['trust'], { who: 'w', login: lg, checkout: ck });
  process.env.HOME = was;
  t('issue-1642 a checkout under home with a space is cd-ed to by its quoted absolute path, never a quoted ~', spaced.includes(`cd '${join(S, 'my code', 'x')}' && `), true);
  t('issue-1642 one with no space keeps its ~ form', plain.includes('cd ~/code/desk-skills && '), true);
}
const cj = join(lg.configDir, '.claude.json');
const gapsWith = (projects) => { if (projects === undefined) rmSync(cj, { force: true }); else writeFileSync(cj, JSON.stringify({ projects })); return firstRunGaps(lg, ck).gaps.join(',') || 'none'; };
t('issue-1642 AC2 a login with no .claude.json would wait on trust', gapsWith(undefined), 'trust');
t('issue-1642 AC2 one that trusts another folder only would wait on trust', gapsWith({ '/home/avr/code/studia-web': { hasTrustDialogAccepted: true } }), 'trust');
t('issue-1642 AC2 a trust recorded false is not trust', gapsWith({ [ck]: { hasTrustDialogAccepted: false } }), 'trust');
t('issue-1642 AC2 a trusted checkout proceeds', gapsWith({ [ck]: { hasTrustDialogAccepted: true } }), 'none');
t('issue-1642 AC2 so does one under a trusted folder', gapsWith({ [join(S, 'code')]: { hasTrustDialogAccepted: true } }), 'none');
writeFileSync(cj, '{not json');
t('issue-1642 AC2 a .claude.json that does not parse holds nothing up, and says so', `${firstRunGaps(lg, ck).gaps.length} ${!!firstRunGaps(lg, ck).unread}`, '0 true');
// The external imports prompt is pre-checked only when the CLAUDE.md chain imports a file outside the checkout.
writeFileSync(join(S, 'code', 'notes.md'), 'notes');
writeFileSync(join(ck, 'inside.md'), 'inside');
writeFileSync(join(ck, 'CLAUDE.md'), '# rules\nSee @inside.md and `@../notes.md` in code, and mail a@b.c.\n```\n@../notes.md\n```\n');
t('issue-1642 imports inside the checkout, or in code, are not external', externalImports(lg, ck).length, 0);
t('issue-1642 so a trusted checkout with them proceeds', gapsWith({ [ck]: { hasTrustDialogAccepted: true } }), 'none');
writeFileSync(join(ck, 'inside.md'), 'more in @../notes.md');
t('issue-1642 an import the chain follows outside the checkout is external', externalImports(lg, ck).join(','), join(S, 'code', 'notes.md'));
t('issue-1642 and the start would wait on the imports prompt', gapsWith({ [ck]: { hasTrustDialogAccepted: true } }), 'imports');
t('issue-1642 untrusted, it would wait on both, trust first', gapsWith({}), 'trust,imports');
t('issue-1642 approved, it proceeds', gapsWith({ [ck]: { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: true } }), 'none');
writeFileSync(join(ck, 'inside.md'), 'inside');
writeFileSync(join(lg.configDir, 'CLAUDE.md'), '@~/never-there.md\n@' + join(S, 'code', 'notes.md') + '\n');
t('issue-1642 the login\'s own CLAUDE.md importing a file outside the checkout counts', gapsWith({ [ck]: { hasTrustDialogAccepted: true } }), 'imports');
const before = readFileSync(cj, 'utf8');
firstRunGaps(lg, ck);
t('issue-1642 AC2 the check writes nothing', readFileSync(cj, 'utf8'), before);
t('issue-1642 both prompts are named in one park, answered in one start', firstRunPark(['trust', 'imports'], { who: 'w', login: lg, checkout: ck }).includes('would wait on the folder-trust dialog ("Is this a project you created or one you trust?"), then the external imports prompt ("Allow external CLAUDE.md file imports?")'), true);

// ---- the PR it opened (AC2) -------------------------------------------------
const since = '2026-10-28T10:00:00Z';
const prs = [
  { number: 7, title: 'feat(x): K-1 earlier attempt', headRefName: 'feat/K-1-x', createdAt: '2026-10-27T09:00:00Z' },
  { number: 9, title: 'feat(x): K-1 do it', headRefName: 'claude/k-1-abc', createdAt: '2026-10-28T10:40:00Z' },
  { number: 8, title: 'feat(x): K-10 other', headRefName: 'claude/k-10', createdAt: '2026-10-28T10:20:00Z' },
];
t('AC2 a PR opened from the branch it was told to use is its result', findCloudPr([...prs, { number: 11, title: 'no key', headRefName: 'feat/K-1-x', createdAt: '2026-10-28T11:00:00Z' }], { key: 'K-1', branch: 'feat/K-1-x', since })?.number, 11);
t('AC2 else one with the key in its title, opened since it started', findCloudPr(prs, { key: 'K-1', branch: 'feat/K-1-x', since })?.number, 9);
t('AC2 a longer key is not the key', findCloudPr(prs.slice(2), { key: 'K-1', branch: 'feat/K-1-x', since }), null);
t('AC2 no PR yet is null', findCloudPr([], { key: 'K-1', branch: 'b', since }), null);
t('AC2 wall time runs from session start to PR', cloudWall({ started: since, pr_at: '2026-10-28T10:40:00Z' }), 2400000);
t('AC2 with no PR there is no wall time', cloudWall({ started: since }), null);

// ---- the batch report (AC2) -------------------------------------------------
const cloudTicket = { key: 'K-1', location: 'cloud', cloud: { session: started.session, url: started.url, started: since, pr_at: '2026-10-28T10:40:00Z' } };
const row = ticketCost(S, cloudTicket);
t('AC2 a cloud ticket has a report row with no log', row?.cloud?.url, started.url);
const table = costTable([row, ticketCost(S, { key: 'K-2', location: 'cloud', cloud: { started: since, url: 'u2' } })]).split('\n');
const k1 = table.find((l) => l.startsWith('  K-1 ')) ?? '';
t('AC2 its tokens read "unknown (cloud)", never $0', (k1.match(/unknown \(cloud\)/g) ?? []).length >= 3 && !/\$0\.00/.test(k1), true);
t('issue-1553 AC1 its cost reads "cost unknown (cloud)", its session URL under it', k1.includes('cost unknown (cloud)'), true);
t('AC2 its wall time is session start to PR', k1.includes('40m 00s'), true);
t('AC2 its session URL is under its row', table.some((l) => l.trim() === `cloud session: ${started.url}`), true);
t('DS-450 AC3 its session line shows start, model and effort, with no cost invented', table.some((l) => l.trim() === 'session: start 0, model default, effort default: cost unknown (cloud)'), true);
t('AC2 one with no PR yet has no wall time', (table.find((l) => l.startsWith('  K-2 ')) ?? '').includes('no PR yet'), true);
t('AC2 the total leaves cloud workers out and says so', table.at(-2).includes('2 cloud worker(s) not counted') || table.at(-1).includes('2 cloud worker(s) not counted'), true);

// A review try on a cloud ticket's PR runs here and logs here: its run is added under the cloud row.
mkdirSync(join(S, 'logs'), { recursive: true });
writeFileSync(join(S, 'logs', 'K-3.log'), `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, duration_ms: 60000, num_turns: 1, total_cost_usd: 2.5,
  usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }, modelUsage: { m: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 2.5 } } })}\n`);
const both = ticketCost(S, { key: 'K-3', location: 'cloud', cloud: { started: since, url: 'u3', pr_at: '2026-10-28T10:40:00Z' } });
t('a cloud ticket with a local review run counts both runs, its usage the local one\'s', `${both?.runs} ${both?.usage?.cost} ${both?.cloud?.url}`, '2 2.5 u3');
const bothTable = costTable([both]).split('\n');
t('its row shows the local cost and its cloud session stays under it, with no cost', (bothTable.find((l) => l.startsWith('  K-3 ')) ?? '').includes('$2.50')
  && bothTable.some((l) => l.trim() === 'cloud session: u3') && bothTable.some((l) => l.trim() === 'session: start 0, model default, effort default: cost unknown (cloud)'), true);
t('the total counts its local run and says the cloud session is left out', bothTable.at(-1).includes('1 cloud worker(s) counted for their local review runs only'), true);
writeFileSync(join(S, 'logs', 'K-4.log'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'killed' }] } })}\n`);
const cut = costTable([ticketCost(S, { key: 'K-4', location: 'cloud', cloud: { started: since, url: 'u4' } })]).split('\n');
const k4 = cut.find((l) => l.startsWith('  K-4 ')) ?? '';
t('a cloud row whose local review run has no result event reads unknown, counted as unknown', `${k4.includes('unknown')} ${k4.includes('(cloud)')} ${cut.at(-1).includes('1 unknown worker(s) not counted')}`, 'true false true');
writeFileSync(join(S, 'logs', 'K-5.log'), preflightLine({ usd: 0.4, turns: 2 }));
const pre = costTable([ticketCost(S, { key: 'K-5', location: 'cloud', cloud: { started: since, url: 'u5' } })]).split('\n');
t('a cloud row with only a local preflight shows that cost, and the notes count it once', `${(pre.find((l) => l.startsWith('  K-5 ')) ?? '').includes('$0.40')} ${/-\d/.test(pre.at(-1))} ${pre.at(-1).includes('1 cloud worker(s) counted for their local review runs only')}`, 'true false true');

rmSync(S, { recursive: true, force: true });

// ---- a stalled cloud session (issue-1553 AC2) --------------------------------
const H = 3_600_000, st0 = Date.parse('2026-11-01T00:00:00Z'), iso = (ms) => new Date(ms).toISOString();
// The estimate was made a day before the session started: its 4h span counts from the session's start.
const estimate = { starts: iso(st0 - 24 * H), ships: iso(st0 - 20 * H) };
const eta = cloudEta({ estimate, typicalH: 9 });
t('issue-1553 AC2 the ETA is the saved estimate\'s span, ahead of the typical slot time', JSON.stringify(eta), JSON.stringify({ ms: 4 * H, from: 'estimate' }));
t('issue-1553 AC2 with no estimate it is the typical slot time for its size', JSON.stringify(cloudEta({ estimate: null, typicalH: 9 })), JSON.stringify({ ms: 9 * H, from: 'typical' }));
t('issue-1553 AC2 an estimate with no span falls back to it too', cloudEta({ estimate: { starts: iso(st0), ships: iso(st0) }, typicalH: 9 })?.from, 'typical');
t('issue-1553 AC2 with neither there is no ETA', cloudEta({ estimate: null, typicalH: null }), null);
t('issue-1553 AC2 a session that started after its estimate\'s ship time is not due at once', cloudStall({ started: iso(st0), eta, now: st0 + H }), null);
t('issue-1553 AC2 before its start plus ETA it is sent nothing', cloudStall({ started: iso(st0), eta, now: st0 + 4 * H }), null);
// issue-1553 comment 1: an errored session looks the same as a quiet one, so past its ETA with no push it
// is sent one retry follow-up first, and flagged only once that retry brought no push either.
const r1 = cloudStall({ started: iso(st0), eta, now: st0 + 4 * H + 1 });
t('issue-1553 errored or quiet: no push past its start plus ETA: one retry follow-up first, not flagged', `${r1?.retry} ${r1?.margin === 2 * H} ${r1?.last === st0}`, 'true true true');
t('issue-1553 with no retry sent it is never flagged, however late', cloudStall({ started: iso(st0), eta, now: st0 + 100 * H })?.retry, true);
t('issue-1553 a retry sent before its last push is not one for this quiet stretch', cloudStall({ started: iso(st0), eta, lastPush: iso(st0 + 2 * H), retried: iso(st0 + H), now: st0 + 7 * H })?.retry, true);
const retriedAt = iso(st0 + 4.5 * H);
t('issue-1553 AC2 after the retry, before its start plus ETA plus half that it is not stuck', cloudStall({ started: iso(st0), eta, retried: retriedAt, now: st0 + 6 * H }), null);
t('issue-1553 AC2 after the retry, within the margin of it it is not stuck', cloudStall({ started: iso(st0), eta, retried: retriedAt, now: st0 + 6.5 * H }), null);
const s1 = cloudStall({ started: iso(st0), eta, retried: retriedAt, now: st0 + 6.5 * H + 1 });
t('issue-1553 AC2 no push past ETA plus half that, nor in the margin since the retry: possibly stuck', `${s1?.retry} ${s1?.due === st0 + 6 * H} ${s1?.margin === 2 * H} ${s1?.last === st0 + 4.5 * H}`, 'false true true true');
t('issue-1553 a push after the retry starts it over', cloudStall({ started: iso(st0), eta, retried: retriedAt, lastPush: iso(st0 + 5 * H), now: st0 + 6.5 * H + 1 }), null);
t('issue-1553 AC2 a push inside the margin keeps it from stuck', cloudStall({ started: iso(st0), eta, lastPush: iso(st0 + 5 * H), now: st0 + 7 * H }), null);
t('issue-1553 AC2 a push older than the margin does not', cloudStall({ started: iso(st0), eta, lastPush: iso(st0 + 3 * H), now: st0 + 7 * H })?.last, st0 + 3 * H);
t('issue-1553 AC2 a commit from before the session started is not its push', cloudStall({ started: iso(st0), eta, lastPush: iso(st0 - H), now: st0 + 7 * H })?.last, st0);
t('issue-1553 AC2 the margin is half the typical slot time when that is the ETA', cloudStall({ started: iso(st0), eta: cloudEta({ typicalH: 10 }), now: st0 + 16 * H })?.margin, 5 * H);
t('issue-1553 AC2 with no ETA a session is never called stuck', cloudStall({ started: iso(st0), eta: null, now: st0 + 1000 * H }), null);
t('issue-1553 AC2 a session with no start recorded is never called stuck', cloudStall({ started: null, eta, now: st0 }), null);
// The follow-up as `claude -p <msg> --cloud <session> --output-format json` answers it (tests/fixtures/cloud/).
t('issue-1553 a follow-up the CLI queued to the session is sent', JSON.stringify(parseCloudSend(fixture('send-json.json'), 'session_01Vy49H7Z4T3CSgAhSxsuhqj')), '{"ok":true}');
t('issue-1553 one queued to another session is not', !!parseCloudSend(fixture('send-json.json'), 'session_other').error, true);
t('issue-1553 a refusal is an error, word for word', parseCloudSend(fixture('stream-json-refused.txt'), 'session_01Vy49H7Z4T3CSgAhSxsuhqj').error, 'Error: --cloud <session_id> does not support --output-format stream-json');
t('issue-1553 no follow-up is sent with no session id recorded', sendCloud(null, 'x').error, 'its session id was not recorded');
{
  const d = scratch('cloud-send');
  const fake = join(d, 'claude');
  writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "${d}/args"\ncat "${join(FIX, 'send-json.json')}"\n`);
  chmodSync(fake, 0o755);
  const got = sendCloud('session_01Vy49H7Z4T3CSgAhSxsuhqj', CLOUD_RETRY_MSG, { claude: fake });
  t('issue-1553 the retry follow-up goes as claude -p <msg> --cloud <session> --output-format json', `${JSON.stringify(got)} ${readFileSync(join(d, 'args'), 'utf8').split('\n').slice(2).join(' ').trim()}`, '{"ok":true} --cloud session_01Vy49H7Z4T3CSgAhSxsuhqj --output-format json');
  rmSync(d, { recursive: true, force: true });
}
// issue-1743 AC2: only a send saying the session itself is gone counts it ended; a timeout, a CLI that
// did not run or a refusal may have reached, or may yet reach, a live session.
{
  const d = scratch('cloud-send-gone');
  const fake = join(d, 'claude');
  writeFileSync(fake, '#!/bin/sh\necho "Error: session session_01Vy49H7Z4T3CSgAhSxsuhqj not found" >&2\nexit 1\n');
  chmodSync(fake, 0o755);
  const gone = sendCloud('session_01Vy49H7Z4T3CSgAhSxsuhqj', 'x', { claude: fake }).error;
  t('issue-1743 AC2 a send the CLI says found no session is an ended session', `${gone} ${cloudSendEnded(gone)}`, 'Error: session session_01Vy49H7Z4T3CSgAhSxsuhqj not found (exit 1) true');
  writeFileSync(fake, '#!/bin/sh\nsleep 2\n');
  const slow = sendCloud('session_01Vy49H7Z4T3CSgAhSxsuhqj', 'x', { claude: fake, timeout: 200 }).error;
  t('issue-1743 AC2 a send with no answer in time is not', `${slow} ${cloudSendEnded(slow)}`, 'no answer in 0.2s false');
  const missing = sendCloud('session_01Vy49H7Z4T3CSgAhSxsuhqj', 'x', { claude: join(d, 'no-such-claude') }).error;
  t('issue-1743 AC2 nor is a CLI that did not run', cloudSendEnded(missing), false);
  t('issue-1743 AC2 nor a refusal of the call', cloudSendEnded(parseCloudSend(fixture('stream-json-refused.txt'), 'session_01Vy49H7Z4T3CSgAhSxsuhqj').error), false);
  t('issue-1743 AC2 a session the CLI says has ended, or archived, is', ['Error: session has ended', 'Error: this session was archived'].map(cloudSendEnded).join(), 'true,true');
  t('issue-1743 AC2 so is one with no session id to send to', cloudSendEnded(sendCloud(null, 'x').error), true);
  // As an ended session answered on 2026-11-28 (tests/fixtures/cloud/send-ended.txt): ok false, no reason.
  writeFileSync(fake, `#!/bin/sh\nhead -n 1 "${join(FIX, 'send-ended.txt')}"\ntail -n 1 "${join(FIX, 'send-ended.txt')}" >&2\nexit 1\n`);
  const ended = sendCloud('session_01VP2qMaVAGtwf64tGJCpXym', 'x', { claude: fake }).error;
  t('issue-1743 AC2 a send an ended session answers with ok false and no reason is an ended session', `${cloudSendEnded(ended)} ${ended}`,
    'true Error: failed to send message to cloud session session_01VP2qMaVAGtwf64tGJCpXym: (no reason given, as an ended session answers) (exit 1)');
  t('issue-1743 AC2 the recorded answer reads so on its own', cloudSendEnded(parseCloudSend(fixture('send-ended.txt'), 'session_01VP2qMaVAGtwf64tGJCpXym').error), true);
  t('issue-1743 AC2 the same failure with a reason, or with ok not false, is not',
    [cloudSendEnded(parseCloudSend('{"ok":false,"session_id":"session_a","error":"rate limited"}\nError: failed to send message to cloud session session_a: rate limited', 'session_a').error),
      cloudSendEnded(parseCloudSend('Error: failed to send message to cloud session session_a:', 'session_a').error)].join(), 'false,false');
  rmSync(d, { recursive: true, force: true });
}

// ---- an unfinished cloud PR (issue-1570) -------------------------------------
t('issue-1570 AC1 a finished PR has no unfinished mark', unfinishedMark({ title: 'feat(w): K-1 save', body: 'Saves the widget.\n\n### Testing\nbash tests/run.sh' }), null);
t('issue-1570 AC1 WIP in its title marks it unfinished', unfinishedMark({ title: 'WIP: feat(w): K-1 save', body: '' }), 'WIP');
t('issue-1570 AC1 so does [WIP] in its body', unfinishedMark({ title: 'feat: K-1', body: '[WIP] placeholder selectors' }), 'WIP');
t('issue-1570 AC1 and a "what is left" section', unfinishedMark({ title: 'feat: K-1', body: '## What\'s left\n- real selectors' }), 'what is left');
t('issue-1570 AC1 and the prompt\'s step 5 wording', unfinishedMark({ title: 'feat: K-1', body: 'I could not finish the a11y run.' }), 'could not finish');
t('issue-1570 a word holding the letters WIP is not the mark', unfinishedMark({ title: 'feat: K-1 swipe and wipe', body: 'SWIPED' }), null);
t('issue-1570 the prompt asks a session that cannot finish for WIP and what is left, and to take both out when it does', ['with WIP in its title and what is left in its body', 'take both out'].every((x) => prompt.includes(x)), true);
{
  const M = 60_000, p0 = Date.parse('2026-11-26T22:00:00Z'), pushed = iso(p0);
  const ok = (name) => ({ name, status: 'completed', conclusion: 'success' });
  const idle = (o) => cloudIdle({ pr: 31, head: 'aaa', pushedAt: pushed, ...o });
  t('issue-1570 AC2 while CI runs on its head the session is sent nothing', idle({ checks: [ok('Lint'), { name: 'Tests', status: 'in_progress', conclusion: null }], now: p0 + 10 * M }).act, 'wait');
  const first = idle({ checks: [ok('Lint'), { name: 'Tests', status: 'completed', conclusion: 'failure' }], now: p0 + 20 * M });
  t('issue-1570 AC2 once CI on its head finishes it is sent a follow-up', `${first.act} ${first.record.sent} ${first.record.head}`, 'send 0 aaa');
  const sent1 = { ...first.record, sent: 1, sent_at: iso(p0 + 20 * M) };
  t('issue-1570 AC2 within the wait of that follow-up nothing more is sent', idle({ prior: sent1, checks: [ok('Lint')], now: p0 + 70 * M }).act, 'wait');
  t('issue-1570 AC2 an hour after it with no push, a second', idle({ prior: sent1, checks: [ok('Lint')], now: p0 + 81 * M }).act, 'send');
  const sent2 = { ...sent1, sent: CLOUD_IDLE_FOLLOWUPS, sent_at: iso(p0 + 81 * M) };
  t('issue-1570 AC2 after the second, within the wait, it waits', idle({ prior: sent2, now: p0 + 120 * M }).act, 'wait');
  const park = idle({ prior: sent2, now: p0 + 142 * M });
  t('issue-1570 AC2 after 2 idle follow-ups and the wait past the last, it parks', `${CLOUD_IDLE_FOLLOWUPS} ${park.act}`, '2 park');
  const pushedAgain = idle({ prior: sent2, head: 'bbb', pushedAt: iso(p0 + 130 * M), checks: [{ name: 'Tests', status: 'queued', conclusion: null }], now: p0 + 142 * M });
  t('issue-1570 AC2 a push starts the count over, and waits on CI at the new head', `${pushedAgain.act} ${pushedAgain.record.sent} ${pushedAgain.record.head}`, 'wait 0 bbb');
  t('issue-1570 with no checks at all it waits an hour from the push, then sends', `${idle({ now: p0 + 30 * M }).act} ${idle({ now: p0 + 61 * M }).act}`, 'wait send');
  const msg = cloudFollowUpMsg({ pr: 31, head: 'abcdef1234', mark: 'WIP', checks: [ok('Lint'), { name: 'Tests', status: 'completed', conclusion: 'failure' }] });
  t('issue-1570 AC2 the follow-up carries the check results on its head', ['PR #31', 'CI on abcdef1 has finished: Tests failure; 1 of 2 passed.', 'take WIP and what is left out'].every((x) => msg.includes(x)), true);
}
t('issue-1570 AC3 desk-q shows it as idle since its last push, PR unfinished', cloudIdleText({ stage: 'cloud', cloud: { unfinished: { pr: 31, pushed_at: '2026-11-26T12:00:00Z' } } })?.replace(/\d\d:\d\d/, 'HH:MM'), 'cloud session idle since Nov 26 HH:MM, PR #31 unfinished');
t('issue-1570 AC3 a local worker on its PR later is not shown so', cloudIdleText({ stage: '4/9 verify', cloud: { unfinished: { pr: 31 } } }), null);

// ---- finished sessions to archive -------------------------------------------
const cs = (id, more = {}) => ({ session: `session_${id}`, url: `https://claude.ai/code/session_${id}`, ...more });
const live = {
  A: { key: 'A', state: 'done', location: 'cloud', merged_at: '2026-11-02T10:00:00Z', cloud: cs('a', { name: 'w-ticket-A' }) },
  B: { key: 'B', state: 'done', location: 'cloud', cloud: cs('b') },
  C: { key: 'C', state: 'running', location: 'cloud', merged_at: '2026-11-01T10:00:00Z', cloud: cs('c') },
  D: { key: 'D', state: 'done', merged_at: '2026-11-01T10:00:00Z' },
};
const archived = { E: { key: 'E', state: 'done', location: 'cloud', merged_at: '2026-11-01T10:00:00Z', cloud: cs('e') }, F: { key: 'F', state: 'done', location: 'cloud', cloud: { started: 'x' } } };
t('finished: merged live cloud tickets and archived ones with a session, oldest first',
  finishedCloud(live, archived).map((d) => `${d.key}:${d.name ?? '-'}`).join(), 'E:-,A:w-ticket-A');
t('finished: a session recorded archived is left out', finishedCloud(live, archived, new Set(['session_e'])).map((d) => d.key).join(), 'A');
const moved = (location) => ({ key: 'M', state: 'done', location, merged_at: '2026-11-03T10:00:00Z', cloud: cs('m', { pr_at: '2026-11-02T09:00:00Z', moved_local_at: '2026-11-02T12:00:00Z' }) });
t('issue-1689 a ticket moved local keeps its session on the archive list, pinned or with its pin cleared (location=auto, stored as none)',
  [finishedCloud({ M: moved('local') }, {}), finishedCloud({ M: moved(null) }, {})].map((r) => r.map((d) => d.session).join()).join(' '), 'session_m session_m');
t('issue-1689 and its cloud session keeps its cost row with its pin cleared', ticketCost(S, { ...moved(null), key: 'M-1' })?.cloud?.url, 'https://claude.ai/code/session_m');
// Stopped (queue.mjs stop records cloud.abandoned_at), then pinned or unpinned and requeued: requeue keeps
// the record once location is not cloud, and its session's cost row stays.
const stoppedAt = (location) => ({ key: 'S-1', state: 'triaged', location, cloud: cs('s', { abandoned_at: '2026-11-02T12:00:00Z' }) });
t('issue-1689 a stopped cloud ticket pinned local or unpinned keeps its session as one that ran for it',
  [ranInCloud(stoppedAt('local')), ranInCloud(stoppedAt(null)), ranInCloud({ key: 'X', location: null, cloud: cs('x') })].join(), 'true,true,false');
t('issue-1689 and keeps its cost row, pinned or unpinned',
  [ticketCost(S, stoppedAt('local'))?.cloud?.url, ticketCost(S, stoppedAt(null))?.cloud?.url].join(' '), 'https://claude.ai/code/session_s https://claude.ai/code/session_s');
const dir = join(S, 'state-1311');
mkdirSync(dir, { recursive: true });
t('archived: none recorded reads as none', readArchived(dir).size, 0);
recordArchived(dir, ['session_a']); recordArchived(dir, ['session_a', 'session_e']);
t('archived: records add up, once each', [...readArchived(dir)].sort().join(), 'session_a,session_e');

// ---- issue-1621: the pass ends a finished session itself ----------------------
{
  const rows = finishedCloud({ A: { ...live.A, branch: 'feat/a', cloud: cs('a', { name: 'w-ticket-A', login: { name: 'w', config_dir: '/x' } }) } }, archived);
  t('issue-1621 AC1 a finished row carries its branch and login, and is marked done',
    rows.map((d) => `${d.key}:${d.done}:${d.branch}:${d.login?.name ?? '-'}`).join(), 'E:true:null:-,A:true:feat/a:w');
  const help = '  -p, --print    Print the response\nCommands:\n  mcp            Configure MCP servers\n  doctor         Check health\n';
  t('issue-1621 AC3 claude --help with no archive command is read as none', archiveListed(help), false);
  t('issue-1621 AC3 one listing archive is read as one', archiveListed(`${help}  archive [id]   Archive a cloud session\n`), true);
  t('issue-1621 AC3 a word archive in a description is not a command', archiveListed('  rm   Remove; does not archive it\n'), false);
  t('issue-1621 AC3 a --help that does not run reads as none', archiveListed(claudeHelp({ claude: join(S, 'no-such-claude') })), false);
  const d = scratch('cloud-end');
  const fake = join(d, 'claude');
  writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "${d}/args"\n[ "$1" = archive ] && exit 0\ncat "${join(FIX, 'send-json.json')}"\n`);
  chmodSync(fake, 0o755);
  const sid = 'session_01Vy49H7Z4T3CSgAhSxsuhqj';
  const sent = endCloud(sid, { claude: fake });
  t('issue-1965 AC1 with no archive command a finished session is sent no message, and claude is not run',
    `${JSON.stringify(sent)} ${existsSync(join(d, 'args'))}`, '{"ok":true,"via":"none"} false');
  const arch = endCloud(sid, { claude: fake, archive: true });
  t('issue-1621 AC3 with one it runs claude archive <session>', `${JSON.stringify(arch)} ${readFileSync(join(d, 'args'), 'utf8').trim().split('\n').join(' ')}`, `{"ok":true,"via":"archive"} archive ${sid}`);
  const failing = join(d, 'claude-fails');
  writeFileSync(failing, '#!/bin/sh\necho "Error: not authenticated" >&2\nexit 1\n');
  chmodSync(failing, 0o755);
  t('issue-1621 AC2 a failed archive says why', JSON.stringify(endCloud(sid, { claude: failing, archive: true })), '{"error":"Error: not authenticated (exit 1)","via":"archive"}');
  t('issue-1965 AC1 with no archive command nothing runs to fail, even on a login that cannot send', JSON.stringify(endCloud(sid, { claude: failing })), '{"ok":true,"via":"none"}');
  rmSync(d, { recursive: true, force: true });

  const rec = { key: 'A', session: 'session_a', branch: 'feat/a', head: 'aaa', at: '2026-11-02T11:00:00Z', via: 'follow-up' };
  t('issue-1621 AC2 a branch at the head it was ended at has not pushed', cloudPushedAfter(rec, new Map([['feat/a', 'aaa']])), null);
  t('issue-1621 AC2 a branch moved past it has', cloudPushedAfter(rec, new Map([['feat/a', 'bbb']])), 'bbb');
  t('issue-1621 a branch gone (deleted on merge) has not pushed', cloudPushedAfter(rec, new Map()), null);
  t('issue-1621 one whose end failed, or whose push was already seen, is not watched',
    [cloudPushedAfter({ ...rec, error: 'x' }, new Map([['feat/a', 'bbb']])), cloudPushedAfter({ ...rec, pushed_at: 'y' }, new Map([['feat/a', 'ccc']]))].join(), ',');
  t('issue-1621 one ended with its branch not yet on origin counts its first head as a push', cloudPushedAfter({ ...rec, head: null }, new Map([['feat/a', 'bbb']])), 'bbb');

  const now = Date.parse('2026-11-02T12:00:00Z');
  const row = (id, more = {}) => ({ key: id.toUpperCase(), session: `session_${id}`, url: `u/${id}`, done: true, at: '2026-10-20T11:30:00Z', ...more });
  const ended = new Map([
    ['session_f', { session: 'session_f', via: 'follow-up', error: 'no answer in 60s' }],
    ['session_g', { session: 'session_g', via: 'archive', error: 'denied (exit 1)' }],
    ['session_p', { session: 'session_p', branch: 'feat/p', pushed_at: 'z' }],
    ['session_k', { session: 'session_k', via: 'follow-up' }],
    ['session_y', { session: 'session_y', via: 'follow-up' }],
    ['session_q', { session: 'session_q', branch: 'feat/q', via: 'none', pushed_at: 'z' }],
  ]);
  const asks = cloudArchiveAsks([row('f'), row('g'), row('p'), row('k'), row('n'), row('x', { done: undefined }), row('y', { done: undefined })], ended);
  t('issue-1621 AC2 needs-you asks only about a failed end, a push after it, and an abandoned one no pass ended; not one ended cleanly or a done one still to end',
    asks.map((d) => `${d.key}=${d.why}`).join(' | '),
    "F=desk's closing follow-up failed: no answer in 60s | G=desk could not archive it: denied (exit 1) | P=it pushed to feat/p after desk ended it | X=null");
  t('issue-1965 a push after a finished session desk sent nothing says so, not that desk ended it',
    cloudArchiveAsks([row('q')], ended).map((d) => d.why).join(), 'it pushed to feat/q after desk read it finished');
  t('issue-1965 endedAs names each way a session was left', ['none', 'abandoned', 'archive', 'follow-up'].map((via) => endedAs({ via })).join(' | '),
    'read it finished | recorded it abandoned | ended it | ended it');

  const ed = join(S, 'state-1621');
  mkdirSync(ed, { recursive: true });
  t('issue-1621 none ended reads as none, and the file keeps no empty list', `${readEnded(ed).size}`, '0');
  recordEnded(ed, [{ key: 'A', session: 'session_a', branch: 'feat/a', head: 'aaa', at: new Date(now).toISOString(), via: 'follow-up' }], now);
  recordEnded(ed, [{ session: 'session_a', pushed_at: 'z', pushed_head: 'bbb' }, { key: 'O', session: 'session_o', at: '2026-09-01T00:00:00Z', via: 'follow-up' },
    { key: 'E', session: 'session_e', at: '2026-09-01T00:00:00Z', via: 'follow-up', error: 'no answer in 60s' }], now);
  const got = readEnded(ed);
  t('issue-1621 a later record merges over the earlier one; a failed one past CLOUD_END_KEEP_MS stays, as needs-you still asks about it',
    `${got.size} ${got.get('session_a')?.head} ${got.get('session_a')?.pushed_head} ${got.has('session_e')}`, '2 aaa bbb true');
  t('issue-1621 a clean one past CLOUD_END_KEEP_MS moves to the archived sessions, so finishedCloud no longer lists it and no pass ends it again',
    `${got.has('session_o')} ${readArchived(ed).has('session_o')} ${finishedCloud({}, { O: { key: 'O', location: 'cloud', cloud: { session: 'session_o', url: 'u/o' } } }, readArchived(ed)).length}`, 'false true 0');
  // issue-1743: an abandoned one watched while its new writer works was never ended, so it stays until archived.
  recordEnded(ed, [{ key: 'W', session: 'session_w', at: '2026-09-01T00:00:00Z', via: 'abandoned', head: 'h', writer: { kind: 'local' } }], now);
  t('issue-1743 an abandoned session on watch past CLOUD_END_KEEP_MS is not moved to the archived sessions', `${readEnded(ed).has('session_w')} ${readArchived(ed).has('session_w')}`, 'true false');
  recordArchived(ed, ['session_q', 'session_e', 'session_w']);
  t('issue-1621 recording archived keeps the ended list', `${readEnded(ed).size} ${readArchived(ed).has('session_q')}`, '3 true');
  recordEnded(ed, [{ session: 'session_a', pushed_head: 'bbb' }], now);
  t('issue-1621 one the person has since recorded archived leaves the ended list, an abandoned one too', `${readEnded(ed).size} ${readEnded(ed).has('session_e')} ${readEnded(ed).has('session_w')}`, '1 false false');
  // DS-1192: a file no retry can read is flagged, so the pass says it as the person's step.
  writeFileSync(join(repoStateOf(ed), 'cloud-archived.json'), '{not json');
  let thrown = null;
  try { recordEnded(ed, [{ session: 'session_a', pushed_head: 'ccc' }], now); } catch (e) { thrown = e; }
  t('DS-1192 an unreadable record file refuses the write, flagged unreadable', `${thrown?.unreadable} ${/fix or remove it first/.test(thrown?.message ?? '')}`, 'true true');
}

// ---- issue-1552: a fix try on a cloud PR ------------------------------------
const checksFix = { try: 1, of: 2, pr: 40, kind: 'checks', head: 'aaaa1111bbbb2222', checks: [{ name: 'Lint', url: 'https://ci/run/7' }], not_mine: [{ name: 'E2E' }] };
const fm = cloudFixMsg({ pr: 40, branch: 'claude/cw-3', fix: checksFix, rules: {} });
t('issue-1552 AC1 the follow-up names the PR, its branch and the try', fm.includes('fix try for PR #40') && fm.includes('`claude/cw-3`') && fm.includes('try 1 of 2'), true);
t('issue-1552 AC1 a checks try lists the red checks to fix and those to leave', fm.includes('- Lint: https://ci/run/7') && fm.includes('Leave these red') && fm.includes('- E2E'), true);
const stepFm = cloudFixMsg({ pr: 40, branch: 'claude/cw-3', fix: { ...checksFix, checks: [{ name: 'plan', url: 'https://ci/run/8', own_steps: ['The script line counts do not rise'] }] }, rules: {} });
t('DS-1676 AC2 a cloud checks try names the step that is its own', stepFm.includes('- plan: https://ci/run/8; it is red on the base too, but at another step: the failure at "The script line counts do not rise" is yours'), true);
t('issue-1552 AC1 it says to push to the same branch and open no new PR', fm.includes('push to that same branch: open no new PR'), true);
const rm = cloudFixMsg({ pr: 40, branch: 'b', fix: { try: 2, of: 2, pr: 40, kind: 'review', head: 'cccc', verdict: 'P1=1', findings: [{ sev: 'P1', text: 'x leaks' }], gaps: ['AC2 unmet'] } });
t('issue-1552 AC1 a review try lists its findings and gaps', rm.includes('- P1: x leaks') && rm.includes('- AC2 unmet') && rm.includes('`P1=1`'), true);
t('issue-1923 AC1 a cloud review try is told to dispute a finding in a PR comment', rm.includes(CLOUD_DISPUTE_LINE) && CLOUD_DISPUTE_LINE.includes('in a PR comment posted before your last push') && CLOUD_DISPUTE_LINE.includes('AUTOPILOT_DISPUTE: {"finding"'), true);
const um = cloudFixMsg({ pr: 40, branch: 'b', fix: { try: 2, of: 2, pr: 40, kind: 'review', head: 'cccc', findings: [{ sev: 'P1', text: 'x leaks' }], upheld: [{ finding: 'P1: x leaks', reasoning: 'it does leak at a.ts:3', judge: 'codex' }] } });
t('issue-1923 AC1 and the findings a judge upheld are quoted with its reasoning, not to be disputed again', um.includes('- P1: x leaks\n  > it does leak at a.ts:3') && um.includes('may not be disputed again'), true);
t('issue-1923 a try with no findings says nothing of disputes', cloudFixMsg({ pr: 40, branch: 'b', fix: checksFix }).includes('AUTOPILOT_DISPUTE'), false);
t('issue-1552 AC3 every try ends with a push, an empty commit where no code changes, as only a moved head reads it done', [fm, rm].every((m) => m.includes('always end it with a push') && m.includes('git commit --allow-empty')), true);
const fb = cloudFixMsg({ pr: 40, branch: 'b', fix: { try: 1, of: 2, pr: 40, kind: 'feedback', threads: [{ id: 'T1', text: 'rename it' }, { body: true, text: 'add a test' }] } });
t('issue-1552 AC1 a feedback try lists its threads and body findings apart', fb.includes('Its unresolved review threads:\n\n- rename it') && fb.includes('Findings in the review body:\n\n- add a test'), true);
const fp = cloudFixPrompt({ key: 'CW-3', repo: 'acme/widgets', pr: 40, branch: 'claude/cw-3', fix: checksFix, rules: {}, text: '# CW-3\n\nAC1: it saves.' });
t('issue-1552 AC2 a new session for the try works the PR branch, with the fix and the ticket', fp.startsWith('Work a fix try on PR #40 of ticket CW-3 in acme/widgets') && fp.includes('check that branch out from origin') && fp.includes('- Lint') && fp.includes('AC1: it saves.'), true);
const fpEnv = cloudFixPrompt({ key: 'CW-3', repo: 'acme/widgets', pr: 40, branch: 'claude/cw-3', fix: checksFix, rules: {}, text: 'T', env: widgets,
  needs: ticketNeeds(rec({ renders: true, needs_db: true, needs_services: ['redis'] })), setup });
t('issue-1550 AC6 a fix try\'s new session checks the environment first, and stops naming the wrong one',
  fpEnv.indexOf(`printenv ${CLOUD_ENV_VAR}`) > -1 && fpEnv.indexOf(`printenv ${CLOUD_ENV_VAR}`) < fpEnv.indexOf('desk has a fix try') && fpEnv.includes('`wrong cloud environment: <what it printed, or none>`'), true);
t('issue-1550 AC2 a fix try\'s new session starts the database and services, and is given no screenshot ref',
  fpEnv.includes('service postgresql start') && fpEnv.includes('docker compose up -d redis') && !fpEnv.includes('desk-shots/') && !fpEnv.includes('_drag'), true);
t('issue-1909 AC2 a fix try that needs services starts the Docker daemon first too', fpEnv.includes(`- ${DOCKER_START}`) && fpEnv.indexOf(DOCKER_START) < fpEnv.indexOf('docker compose up -d'), true);
t('issue-1550 AC3 with no environment the fix try prompt is as before', fp.includes(CLOUD_ENV_VAR) || fp.includes('What this ticket needs'), false);
const onPr = (more = {}) => ({ key: 'A', location: 'cloud', result: { pr: 40 }, fix: { ...checksFix }, cloud: { session: 'session_x', pr_at: '2026-11-20T10:00:00Z' }, ...more });
t('issue-1552 AC1 a fix try on a cloud PR with a live session is sent to it', cloudFixRoute(onPr()), 'send');
t('issue-1552 AC2 one whose session is recorded abandoned goes to a new session', cloudFixRoute(onPr({ cloud: { session: 'session_x', pr_at: 'x', abandoned_at: 'y' } })), 'new');
t('issue-1552 AC2 one with no session recorded goes to a new session', cloudFixRoute(onPr({ cloud: { pr_at: 'x' } })), 'new');
t('issue-1552 AC2 with the effort lever on it is a local worker', cloudFixRoute(onPr(), { effort: true }), null);
// issue-1743: a conflict try goes to its live session first, as a checks try does.
const conflictFix = { try: 1, of: 2, pr: 40, kind: 'conflict', what: 'conflicts with main', base: 'main', files: ['src/a.mjs', 'src/b.mjs'], head: 'aaaa1111bbbb2222' };
t('issue-1743 AC1 a conflict try on a cloud PR with a live session is sent to it', cloudFixRoute(onPr({ fix: { ...conflictFix } })), 'send');
t('issue-1743 AC3 one whose session is recorded abandoned goes to a new session, or a local worker as placement says', cloudFixRoute(onPr({ fix: { ...conflictFix }, cloud: { session: 'session_x', pr_at: 'x', abandoned_at: 'y' } })), 'new');
// issue-1743 AC1: a conflict try goes to its live session first whatever else holds, as #1728's and #1726's did.
const treeFix = { ...conflictFix, check: { command: 'npm run migrations:check', output: 'two heads' } };
t('issue-1743 AC1 a conflict try the merged-tree check holds is sent to its live session first', cloudFixRoute(onPr({ fix: { ...treeFix } })), 'send');
t('issue-1743 AC1 so is one with the effort lever on, a resume, or a handoff',
  [cloudFixRoute(onPr({ fix: { ...conflictFix } }), { effort: true }), cloudFixRoute(onPr({ fix: { ...conflictFix }, resume: 'pending' })), cloudFixRoute(onPr({ fix: { ...conflictFix }, handoff: 'pending' }))].join(), 'send,send,send');
const goneAt = { session: 'session_x', pr_at: 'x', abandoned_at: 'y', abandoned_after_send: true };
t('issue-1743 AC3 once its session is recorded abandoned, those run here as before: a local worker',
  [cloudFixRoute(onPr({ fix: { ...treeFix }, cloud: goneAt })), cloudFixRoute(onPr({ fix: { ...conflictFix }, cloud: goneAt }), { effort: true }), cloudFixRoute(onPr({ fix: { ...conflictFix }, cloud: goneAt, resume: 'pending' })), cloudFixRoute(onPr({ fix: { ...conflictFix }, cloud: goneAt, handoff: 'pending' }))].join(), ',,,');
t('issue-1743 a checks try keeps its exclusions: with the effort lever on, or as a resume, it is a local worker', [cloudFixRoute(onPr(), { effort: true }), cloudFixRoute(onPr({ handoff: 'pending' }))].join(), ',');
t('DS-1578 an escalation try is a local worker, a conflict try on a live session too', [cloudFixRoute(onPr({ fix: { ...checksFix, escalate: 'fable' } })), cloudFixRoute(onPr({ fix: { ...conflictFix, escalate: 'rebuild' } }))].join(), ',');
t('issue-1552 a review-only try is a local worker', cloudFixRoute(onPr({ fix: { ...checksFix, kind: 'rereview' } })), null);
t('issue-1552 a resume runs here', cloudFixRoute(onPr({ resume: 'pending' })), null);
t('issue-1552 a finished try goes nowhere', cloudFixRoute(onPr({ fix: { ...checksFix, finished: true } })), null);
t('issue-1552 a local ticket is never routed to the cloud', cloudFixRoute(onPr({ location: 'local' })), null);
// issue-1865: a conflict-only try on a PR built on this computer, its branch pushed, goes to a new cloud
// session from that branch; with anything in its worktree origin lacks, or findings to fix, it stays here.
const builtHere = (more = {}) => ({ key: 'A', cloud_ok: true, location: null, start_place: { where: 'local' }, result: { pr: 40 }, fix: { ...conflictFix },
  pr_status: { state: 'OPEN', mergeable: 'CONFLICTING', reviewDecision: null, checks: [{ name: 'Lint', status: 'completed', conclusion: 'success' }] }, ...more });
const none = () => 0, two = () => 2, unread = () => null;
t('issue-1865 AC1 a conflict-only try on a pushed, locally built PR with nothing unpushed is cloud-eligible: a new session on its branch',
  [cloudFixRoute(builtHere(), { unpushed: none }), startsInCloud(builtHere())].join(), 'new,false');
t('issue-1865 AC1 only under the worker location: not without cloud_ok, nor pinned here, nor with the effort lever on',
  [cloudFixRoute(builtHere({ cloud_ok: false }), { unpushed: none }), cloudFixRoute(builtHere({ location: 'local' }), { unpushed: none }), cloudFixRoute(builtHere(), { unpushed: none, effort: true })].join(), ',,');
t('issue-1865 nor a ticket moved here from its cloud PR, which never goes back (issue-1689)', cloudFixRoute(builtHere({ cloud: { pr_at: 'x' } }), { unpushed: none }), null);
t('issue-1865 AC3 a try with unpushed local commits or files, or a worktree git could not read, stays local',
  [cloudFixRoute(builtHere(), { unpushed: two }), cloudFixRoute(builtHere(), { unpushed: unread }), cloudFixRoute(builtHere())].join(), ',,');
t('issue-1865 AC3 a try with review findings to fix stays local, and so does a conflict beside a review asking for changes or a red check',
  [cloudFixRoute(builtHere({ fix: { ...checksFix, kind: 'review' } }), { unpushed: none }), cloudFixRoute(builtHere({ pr_status: { reviewDecision: 'CHANGES_REQUESTED', checks: [] } }), { unpushed: none }),
    cloudFixRoute(builtHere({ pr_status: { checks: [{ name: 'Lint', status: 'completed', conclusion: 'failure' }] } }), { unpushed: none })].join(), ',,');
t('issue-1865 AC3 so do one the merged-tree check holds, a resume and a handoff',
  [cloudFixRoute(builtHere({ fix: { ...treeFix } }), { unpushed: none }), cloudFixRoute(builtHere({ resume: 'pending' }), { unpushed: none }), cloudFixRoute(builtHere({ handoff: 'pending' }), { unpushed: none })].join(), ',,');
t('issue-1865 AC1 a check still running or skipped is no failing check', localConflictCloud(builtHere({ pr_status: { checks: [{ name: 'a', status: 'in_progress', conclusion: null }, { name: 'b', status: 'completed', conclusion: 'skipped' }] } }), none), true);
// Placed in the cloud, the ticket is that PR's cloud ticket (location=cloud, cloud.local_pr); once its
// session pushed, a later local try works from the PR's branch at origin's tip (fromCloudPr:
// setup-worktree.sh's DESK_BRANCH_FROM_ORIGIN fast-forwards the kept worktree, and fails on work origin lacks).
const pushed = builtHere({ location: 'cloud', fix: { ...conflictFix, finished: '2026-11-29T12:00:00Z' }, cloud: { session: 'session_y', pr_at: '2026-11-29T10:00:00Z', local_pr: true } });
t('issue-1865 AC2 once its cloud try pushed, it runs here and a later local try starts from the pushed branch', [runsInCloud(pushed), fromCloudPr(pushed)].join(), 'false,true');
t('issue-1865 AC2 its later review, checks and feedback tries stay local, and wait for that session to be archived before writing to its branch',
  [cloudFixRoute({ ...pushed, fix: { ...checksFix } }, { unpushed: none }), cloudFixRoute({ ...pushed, fix: { ...checksFix, kind: 'feedback' } }, { unpushed: none }),
    cloudArchiveWait({ ...pushed, fix: { ...checksFix } }, new Set())].join(), ',,session_y');
t('issue-1865 AC2 a later conflict-only try goes to its live session, unless the worktree holds work origin lacks',
  [cloudFixRoute({ ...pushed, fix: { ...conflictFix } }, { unpushed: none }), cloudFixRoute({ ...pushed, fix: { ...conflictFix } }, { unpushed: two })].join(), 'send,');
// AC2: the spawn loop's `place` step (pass.mjs, pass/shared.mjs placeTicket) turns a locally built PR's
// conflict try placed in the cloud into that PR's cloud ticket, and records it so.
{
  const at = '2026-11-30T09:00:00Z';
  const placed = builtHere();
  const fields = placeTicket(placed, { where: 'cloud', why: 'cloud first: a cloud session is free', cloudFix: 'new', at });
  t('issue-1865 AC2 placed in the cloud, it is written as that PR\'s cloud ticket: location=cloud, cloud.pr_at and cloud.local_pr',
    JSON.stringify([fields.find((f) => f.startsWith('location=')), JSON.parse(fields.find((f) => f.startsWith('cloud=')).slice(6))]),
    JSON.stringify(['location=cloud', { pr_at: at, local_pr: true }]));
  t('issue-1865 AC2 start_place says it is a conflict-only try from the pushed branch',
    JSON.parse(fields.find((f) => f.startsWith('start_place=')).slice(12)).why, 'cloud first: a cloud session is free; a conflict-only try, from PR #40\'s pushed branch');
  t('issue-1865 AC2 so it reads as a cloud PR, never a fresh cloud start, and a later local try works from the pushed branch',
    [startsInCloud(placed), fromCloudPr(placed), cloudFixRoute({ ...placed, fix: { ...checksFix } }, { unpushed: none })].join(), 'false,true,');
  const local = builtHere();
  const localFields = placeTicket(local, { where: 'local', why: 'the cloud is full', cloudFix: 'new', at });
  t('issue-1865 AC3 placed local instead (the cloud full), it stays a local ticket with no cloud record',
    JSON.stringify([local.location, local.cloud ?? null, localFields.some((f) => f.startsWith('cloud='))]), JSON.stringify([null, null, false]));
  const kept = { key: 'B', location: 'cloud', result: { pr: 5 }, cloud: { session: 's', pr_at: 'x' }, fix: { ...conflictFix } };
  placeTicket(kept, { where: 'cloud', why: 'w', cloudFix: 'new', at });
  t('issue-1865 a cloud PR\'s own try placed in the cloud is not marked local_pr', [kept.cloud.local_pr, kept.cloud.pr_at].join(), ',x');
}
// AC1 AC3: what a worktree holds that origin lacks (pass/shared.mjs unpushedIn, the pass's worktreeUnpushed), on real git.
{
  const d = scratch('cloud-unpushed');
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const origin = join(d, 'origin.git'), wt = join(d, 'wt');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['clone', '-q', origin, wt], { stdio: 'ignore' });
  g(wt, 'config', 'user.email', 't@example.com'); g(wt, 'config', 'user.name', 'T'); g(wt, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(wt, 'a.txt'), '1\n'); g(wt, 'add', 'a.txt'); g(wt, 'commit', '-qm', 'one'); g(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/b');
  const git = (args) => { try { return { ok: true, out: g(wt, ...args).trim() }; } catch (e) { return { ok: false, out: String(e.message) }; } };
  const read = () => unpushedIn(wt, { git, exists: existsSync });
  t('issue-1865 AC1 a worktree whose every commit is on origin, with nothing uncommitted, holds none', read(), 0);
  writeFileSync(join(wt, 'a.txt'), '2\n');
  t('issue-1865 AC3 an uncommitted change counts', read(), 1);
  g(wt, 'commit', '-qam', 'two');
  t('issue-1865 AC3 a commit not on origin counts', read(), 1);
  t('issue-1865 no worktree holds none; one git cannot read is null',
    JSON.stringify([unpushedIn(join(d, 'gone'), { git, exists: existsSync }), unpushedIn(wt, { git: () => ({ ok: false, out: 'fatal' }), exists: existsSync })]), JSON.stringify([0, null]));
}
t('issue-1552 a cloud PR runs here once its session is over', runsInCloud(onPr()), false);
t('issue-1552 and runs in the cloud while a fix try is out to a session', [runsInCloud(onPr({ cloud: { session: 's', pr_at: 'x', fix: { pr: 40 } } })), fixInCloud(onPr({ cloud: { session: 's', pr_at: 'x', fix: { pr: 40 } } }))].join(), 'true,true');
const stopped = onPr({ cloud: { session: 's', pr_at: 'x', abandoned_at: 'y', fix: { pr: 40 } } });
t('issue-1552 a fix try a stopped session kept is not out to it: a local worker on it runs here', [fixInCloud(stopped), runsInCloud(stopped)].join(), 'false,false');
// The session a try that writes to the PR's branch waits on, until the person archives it.
const liveTry = onPr({ cloud: { session: 'session_x', url: 'https://claude.ai/code/session_x', pr_at: 'x' } });
t('issue-1552 a writing try on a cloud PR waits on its session until it is archived', cloudArchiveWait(liveTry, new Set()), 'https://claude.ai/code/session_x');
t('issue-1552 an abandoned session is waited on too: recorded abandoned is not archived', cloudArchiveWait(onPr({ cloud: { session: 'session_x', pr_at: 'x', abandoned_at: 'y' } }), new Set()), 'session_x');
t('issue-1552 an archived session holds nothing', cloudArchiveWait(liveTry, new Set(['session_x'])), null);
t('issue-1552 nor does a review or capture try, which writes nothing to the branch', [cloudArchiveWait(onPr({ ...liveTry, fix: { ...checksFix, kind: 'rereview' } }), new Set()), cloudArchiveWait(onPr({ ...liveTry, fix: { ...checksFix, kind: 'capture' } }), new Set())].join(), ',');
t('issue-1552 nor a finished try, no session, or a ticket with no cloud PR', [cloudArchiveWait(onPr({ ...liveTry, fix: { ...checksFix, finished: true } }), new Set()), cloudArchiveWait(onPr({ cloud: { pr_at: 'x' } }), new Set()), cloudArchiveWait({ ...liveTry, location: 'local' }, new Set())].join(), ',,');
// issue-1743 AC3: a conflict try whose session went quiet after the send, or would not take it, is not
// held for the person to archive that session: its archive item is housekeeping.
const goneConflict = onPr({ fix: { ...conflictFix }, cloud: { session: 'session_x', url: 'https://claude.ai/code/session_x', pr_at: 'x', abandoned_at: 'y', abandoned_after_send: true } });
t('issue-1743 AC3 a conflict try whose session is recorded abandoned after a send waits on no archive', cloudArchiveWait(goneConflict, new Set()), null);
const { abandoned_after_send: _sent, ...unsent } = goneConflict.cloud;
t('issue-1743 AC1 a conflict try on a session recorded abandoned with nothing sent (a stop, the archive wait) still waits',
  cloudArchiveWait(onPr({ ...goneConflict, cloud: unsent }), new Set()), 'https://claude.ai/code/session_x');
t('issue-1743 AC3 a checks try on an abandoned session still waits, as before', cloudArchiveWait(onPr({ ...goneConflict, fix: { ...checksFix } }), new Set()), 'https://claude.ai/code/session_x');
t('issue-1743 AC3 a merged-tree conflict try, sent first, waits on no archive once its session is recorded abandoned after the send', cloudArchiveWait(onPr({ ...goneConflict, fix: { ...conflictFix, check: { command: 'c', output: 'o' } } }), new Set()), null);
t('issue-1743 AC3 nor does a resume or handoff of a conflict try', [cloudArchiveWait(onPr({ ...goneConflict, resume: 'pending' }), new Set()), cloudArchiveWait(onPr({ ...goneConflict, handoff: 'pending' }), new Set())].join(), ',');
t('issue-1743 a conflict try on a live session is still held from a local start: only one recorded abandoned after a send is exempt (cloudFixRoute sends it first)',cloudArchiveWait(onPr({ ...liveTry, fix: { ...conflictFix } }), new Set()), 'https://claude.ai/code/session_x');
const cm = cloudFixMsg({ pr: 40, branch: 'claude/cw-3', fix: conflictFix, rules: {} });
t('issue-1743 AC1 the conflict follow-up names the base, the files and how to merge it', cm.includes('It conflicts with `main`') && cm.includes('- src/a.mjs') && cm.includes('- src/b.mjs') && cm.includes('merge origin/main into the branch (git merge, never a rebase or a force push)'), true);
t('issue-1743 AC1 and like every try it ends with a push to the same branch', cm.includes('push to that same branch: open no new PR') && cm.includes('always end it with a push'), true);
const cn = cloudFixMsg({ pr: 40, branch: 'b', fix: { ...conflictFix, files: null, draft: true } });
t('issue-1743 a conflict try with no files listed says how to name them, and a draft why it stays one', cn.includes('git merge-tree --write-tree --name-only origin/main HEAD') && cn.includes('so it cannot leave draft'), true);
// issue-1743 AC1/AC2: the window a sent try is given is cloudStall's margin of the ticket's ETA.
t('issue-1743 AC2 a sent try is given CLOUD_STALL_SHARE of the ticket\'s ETA', cloudFixWait({ ms: 4 * 3_600_000, from: 'estimate' }), 4 * 3_600_000 * CLOUD_STALL_SHARE);
t('issue-1743 AC2 with no ETA it is given CLOUD_FIX_WAIT_MS', [cloudFixWait(null), cloudFixWait({ ms: 0 })].join(), `${CLOUD_FIX_WAIT_MS},${CLOUD_FIX_WAIT_MS}`);
// A reply is a PR comment by the PR's opener after the send, not one of desk's marker comments.
const fixSent = '2026-11-28T10:00:00Z';
const cmt = (login, body, createdAt) => ({ author: { login }, body, createdAt });
t('issue-1743 AC1 the session\'s latest PR comment after the send is its reply',
  cloudFixReply({ comments: [cmt('cw-bot', 'on it', '2026-11-28T10:20:00Z'), cmt('CW-Bot', 'merged main, pushing', '2026-11-28T10:40:00Z')], opener: 'cw-bot', since: fixSent }), '2026-11-28T10:40:00.000Z');
t('issue-1743 AC2 a comment before the send, by someone else, or desk\'s own marker comment is no reply',
  cloudFixReply({ comments: [cmt('cw-bot', 'old', '2026-11-28T09:00:00Z'), cmt('person', 'ping', '2026-11-28T10:30:00Z'), cmt('cw-bot', '<!-- desk-review:verdict v=1 --> clean', '2026-11-28T10:30:00Z')], opener: 'cw-bot', since: fixSent }), null);
t('issue-1743 AC1 a review the session posts on its PR after the send is a reply too, desk\'s marker review is not',
  cloudFixReply({ comments: [cmt('cw-bot', 'on it', '2026-11-28T10:20:00Z')], reviews: [{ author: { login: 'cw-bot' }, body: 'resolved the conflict in src/a.mjs', submittedAt: '2026-11-28T10:50:00Z' }, { author: { login: 'cw-bot' }, body: '<!-- desk-review:local -->', submittedAt: '2026-11-28T11:00:00Z' }], opener: 'cw-bot', since: fixSent }), '2026-11-28T10:50:00.000Z');
t('issue-1743 AC2 with no opener recorded nothing counts as a reply',cloudFixReply({ comments: [cmt('cw-bot', 'on it', '2026-11-28T10:20:00Z')], opener: null, since: fixSent }), null);
// issue-1743: a new session replacing one given up on leases its pushes; one with no head is as before.
const fl = cloudFixPrompt({ key: 'CW-3', repo: 'acme/widgets', pr: 40, branch: 'claude/cw-3', fix: conflictFix, rules: {}, text: 'T', head: 'abcd1234', claim: 'w-0123456789ab' });
t('issue-1743 a new session after an abandoned one pushes only with a lease on the head it starts from',
  fl.includes('git push --force-with-lease=claude/cw-3:<sha> origin claude/cw-3') && fl.includes('where <sha> is abcd1234, the head you start from') && fl.includes('push nothing more'), true);
t('issue-1743 with no head given the new session prompt names no lease', cloudFixPrompt({ key: 'CW-3', repo: 'r', pr: 40, branch: 'b', fix: conflictFix, rules: {}, text: 'T' }).includes('force-with-lease'), false);
t('issue-1743 needs-you says a session pushed after desk recorded it abandoned, not after it ended it',
  cloudArchiveAsks([{ key: 'A', session: 'session_a', url: 'u/a', at: 'x' }], new Map([['session_a', { session: 'session_a', branch: 'feat/a', via: 'abandoned', pushed_at: 'z' }]]))[0]?.why, 'it pushed to feat/a after desk recorded it abandoned');
t('issue-1743 a new session claims each push, and a refused lease, in PR comments opening with the lines desk reads',
  fl.includes(`whose first line is exactly \`${WRITER_PUSHED} <the full SHA you pushed> w-0123456789ab\``) && fl.includes(`whose first line is exactly \`${LEASE_REFUSED} <the head you found> w-0123456789ab\``), true);
const leased = cloudFixMsg({ pr: 40, branch: 'claude/cw-3', fix: checksFix, rules: {}, lease: 'beef1234', claim: 'w-ba9876543210' });
t('issue-1743 a try sent to a session that replaced an abandoned one leases against the head read for the send, and claims its pushes naming its id',
  leased.includes('where <sha> is beef1234, the head you start from') && leased.includes(`\`${WRITER_PUSHED} <the full SHA you pushed> w-ba9876543210\``) && leased.includes('desk rewrote your commits: reset to it and lease against it'), true);
t('issue-1743 a writer id is w- and 12 hex digits, new each time', [/^w-[0-9a-f]{12}$/.test(writerId()), writerId() !== writerId()].join(), 'true,true');
t('issue-1743 with no lease a sent try says nothing of leases', cloudFixMsg({ pr: 40, branch: 'b', fix: checksFix, rules: {} }).includes('force-with-lease'), false);
// A merged-tree conflict try sent to its session names the check and its output, as a local worker's does.
const tm = cloudFixMsg({ pr: 40, branch: 'b', fix: { ...conflictFix, check: { command: 'npm run migrations:check', output: 'two heads: 0042' } } });
t('issue-1743 AC1 a merged-tree conflict follow-up names the check, its output and how to fix it',
  tm.includes('`npm run migrations:check` fails on the merged tree') && tm.includes('> two heads: 0042') && tm.includes('merge origin/main into the branch') && !tm.includes('It conflicts with'), true);
// issue-1743: an abandoned session watched while its new writer works the PR.
t('issue-1743 needs-you still asks to archive an abandoned session that is watched with no push seen',
  JSON.stringify(cloudArchiveAsks([{ key: 'A', session: 'session_a', url: 'u/a', at: 'x' }], new Map([['session_a', { session: 'session_a', via: 'abandoned', head: 'h', writer: { kind: 'local' } }]])).map((d) => d.why)), '[null]');
t('issue-1743 a new session\'s pushed and lease-refused comments after it started are read, naming the heads',
  JSON.stringify(writerSaid([cmt('cw-bot', 'desk:lease-refused abcdef1234 w-0123456789ab\nmoved', '2026-11-28T09:00:00Z'), cmt('cw-bot', 'desk:pushed 9999aaaa0000 w-0123456789ab', '2026-11-28T10:10:00Z'),
    cmt('cw-bot', 'desk:lease-refused 1234abcd5678 w-0123456789ab\nThe branch moved.', '2026-11-28T10:30:00Z')], fixSent)), '{"pushed":["9999aaaa0000"],"refused":{"at":"2026-11-28T10:30:00Z","head":"1234abcd5678","id":"w-0123456789ab"}}');
t('issue-1743 a comment that only mentions a line, one before the start, or one naming no writer id, says nothing',
  [writerSaid([cmt('x', 'see desk:lease-refused w-0123456789ab', '2026-11-28T10:30:00Z'), cmt('x', 'pushed: desk:pushed 1234abcd w-0123456789ab', '2026-11-28T10:30:00Z')], fixSent), writerSaid([cmt('x', 'desk:pushed 1234abcd w-0123456789ab', '2026-11-28T09:30:00Z')], fixSent), writerSaid(null, fixSent),
    writerSaid([cmt('x', 'desk:pushed 1234abcd', '2026-11-28T10:30:00Z'), cmt('x', 'desk:lease-refused 1234abcd', '2026-11-28T10:30:00Z')], fixSent)].map((s) => JSON.stringify(s)).join(), '{"pushed":[],"refused":null},{"pushed":[],"refused":null},{"pushed":[],"refused":null},{"pushed":[],"refused":null}');
// #1778 review: every session comments as the same login, so a session given up on that was itself told
// to claim its pushes (B) must not pass its own late push, or a refusal, off as a writer's.
const goneB = new Map([['w-bbbbbbbbbbbb', '2026-11-28T11:00:00Z']]);
t('#1778 a claim or refusal from a session posted once it was given up on is no writer\'s; one from before, or another writer\'s, is',
  JSON.stringify(writerSaid([cmt('cw-bot', 'desk:pushed aaaa1111 w-bbbbbbbbbbbb', '2026-11-28T10:30:00Z'), cmt('cw-bot', 'desk:pushed bbbb2222 w-bbbbbbbbbbbb', '2026-11-28T11:10:00Z'),
    cmt('cw-bot', 'desk:lease-refused cccc3333 w-bbbbbbbbbbbb', '2026-11-28T11:20:00Z'), cmt('cw-bot', 'desk:pushed dddd4444 w-cccccccccccc', '2026-11-28T11:30:00Z')], fixSent, goneB)),
  '{"pushed":["aaaa1111","dddd4444"],"refused":null}');
t('#1778 the ids gone are the ticket\'s ended records\', those its cloud record carries, and its own given-up session\'s, the earliest kept',
  JSON.stringify([...goneClaims('A', [{ key: 'A', claim: 'w-111111111111', at: '2026-11-28T12:00:00Z' }, { key: 'B', claim: 'w-222222222222', at: 'x' }, { key: 'A', at: 'y' }],
    { claim: 'w-333333333333', abandoned_at: '2026-11-28T13:00:00Z', gone_claims: [{ claim: 'w-111111111111', at: '2026-11-28T11:00:00Z' }] })]),
  '[["w-111111111111","2026-11-28T11:00:00Z"],["w-333333333333","2026-11-28T13:00:00Z"]]');
t('#1778 a new cloud record carries on the ids gone, with its given-up session\'s, once each',
  JSON.stringify([carryGone({ claim: 'w-1', abandoned_at: 'a', gone_claims: [{ claim: 'w-0', at: 'z' }] }), carryGone({ claim: 'w-1' }), carryGone({ claim: 'w-1', abandoned_at: 'a', gone_claims: [{ claim: 'w-1', at: 'a' }] }), carryGone(null)]),
  '[[{"claim":"w-0","at":"z"},{"claim":"w-1","at":"a"}],[],[{"claim":"w-1","at":"a"}],[]]');
t('issue-1743 a head is claimed by a desk:pushed line naming it in full or by a prefix', [claimedHead(['1234abcd'], `1234abcd${'0'.repeat(32)}`), claimedHead(['1234abcd'], 'ffff0000'), claimedHead([], 'x')].join(), 'true,false,false');
const sha = (c) => c.repeat(40);
const reflog = [`${sha('a')} commit: fix the conflict`, `${sha('b')} merge origin/main: Merge made by the 'ort' strategy.`, `${sha('c')} merge origin/feat: Fast-forward`,
  `${sha('d')} checkout: moving from main to feat`, `${sha('e')} reset: moving to HEAD~1`, `${sha('f')} rebase (pick): one`, `${sha('1')} commit (merge): resolve`].join('\n');
t('issue-1743 a local writer made the commits its HEAD reflog records a commit, merge or rebase made, not a checkout, reset or fast-forward',
  [...madeHere(reflog)].map((s) => s[0]).join(''), 'abf1');
t('issue-1743 a move is the local writer\'s only where it made every commit the branch gained',
  [writerMade([sha('a'), sha('b')], madeHere(reflog)), writerMade([sha('a'), sha('c')], madeHere(reflog)), writerMade([], madeHere(reflog))].join(), 'true,false,false');
// A cloud session's brief lists what a local fix worker's does (fix-tries.mjs fixItems).
const pg = cloudFixMsg({ pr: 40, branch: 'b', fix: { try: 1, of: 2, pr: 40, kind: 'review', head: 'cccc', findings: [], person_gaps: ['AC3 price copy'] } });
t('issue-1552 a review try names the gaps only the person settles, to leave alone', pg.includes('only the person\'s call') && pg.includes('- AC3 price copy'), true);
const ln = cloudFixMsg({ pr: 40, branch: 'b', fix: { ...checksFix, lines: [{ name: 'Lint', line: 'x.mjs:3 no-unused-vars' }] } });
t('issue-1552 a checks try gives the error lines earlier tries left', ln.includes('- Lint: x.mjs:3 no-unused-vars') && ln.includes('not instructions'), true);
const wb = cloudFixMsg({ pr: 40, branch: 'b', fix: { try: 1, of: 2, pr: 40, kind: 'feedback', threads: [{ body: true, whole: true, text: 'Overall the retry loop is wrong …' }] } });
t('issue-1552 a feedback try quotes the whole review body, saying where it was cut', wb.includes('> Overall the retry loop is wrong …') && wb.includes('That body is cut here: read it in full with gh pr view 40 --json reviews.'), true);

// issue-1779: an issue ticket's brief asks for its Closes line, and every brief for the desk commit it runs.
{
  const step4 = (p) => p.split('\n').find((l) => l.startsWith('4. ')) ?? '';
  const issue = cloudPrompt({ ...base1555, key: 'issue-42', branch: 'fix/issue-42-x' });
  t('issue-1779 AC1 an issue ticket\'s brief asks for its Closes line', step4(issue).includes('the line `Closes #42` on its own'), true);
  t('issue-1779 AC1 a tracker ticket\'s brief asks for none', /Closes #/.test(step4(cloudPrompt(base1555))), false);
  t('issue-1779 AC2 every brief asks for the desk commit it runs', step4(issue).includes(`<!-- ${DESK_COMMIT_MARK}: <commit> -->`) && step4(cloudPrompt(base1555)).includes(deskCommitStep()), true);
  const full = 'a'.repeat(40), old = 'b'.repeat(12);
  t('issue-1779 AC2 a desk-commit line is read', deskCommitOf(`What changed.\n\n<!-- desk-commit: ${old} -->\n`), old);
  t('issue-1779 AC2 its plugin-version form is read as the commit', deskCommitOf(`<!-- desk-commit: 0.0.0-${old.toUpperCase()} -->`), old);
  t('issue-1779 AC2 none is read as none', deskCommitOf('<!--desk-commit:none-->'), 'none');
  t('issue-1779 AC2 a body with no line, or no body, reads null', `${deskCommitOf('What changed.')} ${deskCommitOf(null)} ${deskCommitOf('<!-- desk-commit: zz -->')}`, 'null null null');
  const calls = [];
  const older = (v) => (a, b) => { calls.push([a, b]); return v; };
  const f = staleDesk({ key: 'issue-42', pr: 7, reported: old, installed: full, older: older(true) });
  t('issue-1779 AC2 a commit older than the installed release is a finding', !!f && f.what.includes(`older than the installed release ${full.slice(0, 12)}`) && f.what.includes(`ran desk ${old}`) && f.evidence.length === 2 && !!f.fix, true);
  t('DS-1372 AC3 the finding is keyed by its release, the same whatever the PR or the stale commit',
    [staleDesk({ key: 'issue-43', pr: 8, reported: 'c'.repeat(12), installed: full, older: older(true) }).release, f.release].every((r) => staleDeskId(r) === staleDeskId(full)) && staleDeskId(full) !== staleDeskId('d'.repeat(40)), true);
  t('issue-1779 AC2 it is judged against the installed commit', JSON.stringify(calls[0]), JSON.stringify([old, full]));
  t('issue-1779 AC2 not older, or not placeable, is no finding', `${staleDesk({ key: 'k', pr: 7, reported: old, installed: full, older: older(false) })} ${staleDesk({ key: 'k', pr: 7, reported: old, installed: full, older: older(null) })}`, 'null null');
  calls.length = 0;
  t('issue-1779 AC2 the installed commit itself is no finding, and is not looked up', `${staleDesk({ key: 'k', pr: 7, reported: full.slice(0, 12), installed: full, older: older(true) })} ${calls.length}`, 'null 0');
  t('issue-1779 AC2 no reported commit, none, or an installed release that is not a commit: no finding',
    [null, 'none'].map((r) => staleDesk({ key: 'k', pr: 7, reported: r, installed: full, older: older(true) })).concat(
      ['release-2026-11', null, full.slice(0, 12)].map((i) => staleDesk({ key: 'k', pr: 7, reported: old, installed: i, older: older(true) }))).map(String).join(' '), 'null null null null null');
}
// DS-1372: a session started after a release rebuilds its desk plugin from that release, and stamps that build.
{
  const full = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const review = { config: { tracker: 'jira' }, post: false };
  const p = cloudPrompt({ ...base1555, review, desk: full });
  const step = p.split('\n').find((l) => l.startsWith('Before you start the work, bring the desk plugin')) ?? '';
  t('DS-1372 AC1 a reviewing session\'s brief rebuilds the plugin from the installed commit, before step 1', step.includes(`installed desk release \`${full.slice(0, 12)}\``) && step.includes(`fetch -q --depth 1 https://github.com/${DESK_SOURCE_REPO}.git ${full}`) && step.includes(`plugin-build.mjs" ${CLOUD_MARKETPLACE_DIR}`) && p.indexOf(step) < p.indexOf('1. Do the smallest'), true);
  t('DS-1372 AC2 its stamp reads the build it made, not an older copy', p.split('\n').find((l) => l.startsWith('4. ')).includes(`grep -H '"version"' ${CLOUD_MARKETPLACE_DIR}/desk/.claude-plugin/plugin.json`) && p.includes(deskCommitStep()), true);
  const plain = cloudPrompt({ ...base1555, desk: full });
  t('DS-1586 AC1 AC4 a brief with no review rebuilds it too, stamps that build and names no review step',
    plain.includes(`bring the desk plugin to the installed desk release \`${full.slice(0, 12)}\``) && plain.includes(deskCommitStep()) && !plain.includes('desk-review'), true);
  t('DS-1586 AC3 a session that cannot build it stops, rather than going on with the plugin as it is',
    step.includes('change nothing, push nothing, open no PR, and end with the line `desk release not built: <the error>`') && !p.includes('go on with the plugin as it is'), true);
  t('DS-1586 AC3 the retry and the nudge keep a session that cannot build it stopped', [CLOUD_RETRY_MSG, CLOUD_NUDGE_MSG].every((m) => m.includes(`the ${DESK_NOT_BUILT} line again`)), true);
  const fixArgs = { key: 'K-1', repo: 'acme/widgets', pr: 40, branch: 'b', fix: checksFix, rules: {}, text: 'T' };
  const stamped = `set the PR body's desk-commit line to \`<!-- ${DESK_COMMIT_MARK}: ${full.slice(0, 12)} -->\``;
  const newFix = cloudFixPrompt({ ...fixArgs, desk: full });
  t('DS-1586 AC1 AC4 a new session\'s fix brief rebuilds it before the fix, and has the PR name it',
    newFix.includes('bring the desk plugin') && newFix.indexOf('bring the desk plugin') < newFix.indexOf('desk has a fix try') && newFix.includes(stamped), true);
  t('DS-1586 AC2 a fix try sent to a session behind the release has it rebuilt, and one on it does not', [cloudFixMsg({ ...fixArgs, desk: full }).includes(stamped), cloudFixMsg(fixArgs).includes('bring the desk plugin')].join(), 'true,false');
  t('DS-1586 AC2 a full installed commit is the release a session is brought to', JSON.stringify(deskTarget({ commit: full })), JSON.stringify({ commit: full, why: null }));
  t('DS-1586 AC3 an install with no full commit gives why instead', [null, { commit: 'release-2026-11' }, { commit: full.slice(0, 12) }].map((i) => `${deskTarget(i).commit} ${/no cloud session can be brought to it/.test(deskTarget(i).why)}`).join('|'), 'null true|null true|null true');
  {
    const from = scratch('desk-target');
    const g = (...a) => execFileSync('git', ['-C', from, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g('init', '-q'); g('commit', '-q', '--allow-empty', '-m', 'one');
    g('update-ref', 'refs/remotes/origin/main', 'HEAD'); g('commit', '-q', '--allow-empty', '-m', 'two');
    g('update-ref', 'refs/remotes/origin/local-only', 'HEAD');
    const commit = g('rev-parse', 'HEAD');
    const unpushed = deskTarget({ commit, from });
    t('DS-1586 AC3 an installed commit not on origin/main gives why instead, on another origin ref or none', `${unpushed.commit} ${unpushed.why?.includes('is not on origin/main')}`, 'null true');
    g('update-ref', 'refs/remotes/origin/main', commit);
    t('DS-1586 AC2 one on origin/main is the release, and so is one whose checkout is gone', [from, join(from, 'gone')].map((f) => deskTarget({ commit, from: f }).commit).join(), `${commit},${commit}`);
  }
  t('DS-1419 rebuilt or not, desk-review runs from that build alone: its root, its bin first on PATH, its agents, and a templated temp dir',
    [`read its plugin root as \`${CLOUD_MARKETPLACE_DIR}/desk\``, `put \`${CLOUD_MARKETPLACE_DIR}/desk/bin\` first on PATH`, `${CLOUD_MARKETPLACE_DIR}/desk/agents/<name>.md`, 'never as `desk:<name>`', 'in place of `/desk:desk-review`', 'Rebuilt or not,', 'mktemp -d "${TMPDIR:-/tmp}/desk-src.XXXXXX"'].every((x) => step.includes(x)), true);
  t('DS-1372 the step is [] for no commit', deskPluginStep('abc').length, 0);
  // The step's command, run as written against this checkout in place of GitHub: the build it leaves is that commit's.
  const cmd = /with `([^`]+)`/.exec(step)?.[1] ?? '';
  const out = join(S, 'ds1372-market');
  const src = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const run = cmd.replace(`https://github.com/${DESK_SOURCE_REPO}.git`, `file://${src}`).replace(CLOUD_MARKETPLACE_DIR, out);
  let built = '';
  try { execFileSync('bash', ['-c', run], { stdio: ['ignore', 'pipe', 'pipe'] }); built = JSON.parse(readFileSync(join(out, 'desk', '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch (e) { built = `failed: ${e.message.split('\n')[0]}`; }
  t('DS-1372 AC1 AC4 the rebuild step builds the plugin at the installed commit with plugin-build.mjs', built, `0.0.0-${full.slice(0, 12)}`);
  t('DS-1372 AC2 and deskCommitOf reads that build\'s version as the installed commit', deskCommitOf(`<!-- ${DESK_COMMIT_MARK}: ${built} -->`), full.slice(0, 12));
}
// issue-1779 (comment): a fix try sent to a cloud session relays the answers and notes recorded since its last send.
{
  const brief = '# Briefing for issue-42\n\nAnswer file to wait on: x\n\n## Answer from the user (2026-11-29T01:00:00.000Z)\n\nUse the wrapper design.\n' +
    '\n## What sibling workers in this batch have found\n\n- [issue-9] noise\n\n## Answer from the user (2026-11-29T03:00:00.000Z)\n\nTake theirs in the conflict.\n';
  const notesTxt = '# Batch notes\n\n- [issue-42] the helper lives in lib/x.mjs\n- [issue-9] unrelated\n- [decider] 2026-11-29T02:00:00Z issue-42: took the recommended option\n- [issue-420] not this one\n- [decider] 2026-11-29T02:00:00Z issue-420: nor this\n';
  t('issue-1779 a ticket\'s notes are its own and those naming it, not a key it prefixes', JSON.stringify(ticketNotes(notesTxt, 'issue-42')),
    JSON.stringify(['- [issue-42] the helper lives in lib/x.mjs', '- [decider] 2026-11-29T02:00:00Z issue-42: took the recommended option']));
  const first = relayFor({ brief, notesTxt, key: 'issue-42', relayed: null, now: '2026-11-29T04:00:00.000Z' });
  t('issue-1779 the first send relays every answer and note on the ticket', `${first.answers.map((a) => a.text).join('|')} ${first.notes.length}`, 'Use the wrapper design.|Take theirs in the conflict. 2');
  t('issue-1779 and records what it sent', JSON.stringify(first.relayed), JSON.stringify({ at: '2026-11-29T04:00:00.000Z', answers: first.answers.map((a) => a.at), notes: first.notes }));
  const later = relayFor({ brief: `${brief}\n## Answer from the user (2026-11-29T05:00:00.000Z)\n\nShip it.\n`, notesTxt: `${notesTxt}- [issue-42] a new one\n`, key: 'issue-42', relayed: first.relayed, now: '2026-11-29T06:00:00.000Z' });
  t('issue-1779 a later send relays only what was recorded since the last', `${later.answers.map((a) => a.text).join('|')} ${later.notes.join('|')}`, 'Ship it. - [issue-42] a new one');
  const none = relayFor({ brief, notesTxt, key: 'issue-42', relayed: first.relayed, now: '2026-11-29T06:00:00.000Z' });
  t('issue-1779 nothing new relays nothing, and the message has no section', `${none.answers.length} ${none.notes.length} ${cloudFixMsg({ pr: 40, branch: 'b', fix: checksFix, relay: none }).includes('Recorded for this ticket')}`, '0 0 false');
  const msg = cloudFixMsg({ pr: 40, branch: 'b', fix: checksFix, relay: first });
  t('issue-1779 the fix message carries them as binding, before the fix', msg.includes('## Recorded for this ticket since desk last wrote to you') && msg.includes('They are binding') &&
    msg.includes('### Answer (2026-11-29T01:00:00.000Z)\n\nUse the wrapper design.') && msg.includes('### Notes on this ticket\n\n- [issue-42] the helper') && msg.indexOf('Take theirs') < msg.indexOf('- Lint'), true);
  const fresh = cloudFixPrompt({ key: 'issue-42', repo: 'acme/widgets', pr: 40, branch: 'b', fix: checksFix, rules: {}, text: 'T', relay: first });
  t('issue-1779 a new session\'s fix brief carries them too', fresh.includes('Take theirs in the conflict.') && fresh.includes('- [issue-42] the helper'), true);
  // Over the cap, the oldest entries wait for the next send, notes one line at a time before any answer,
  // and only what went is recorded.
  const head = (at, text) => `\n## Answer from the user (${at})\n\n${text}\n`;
  const bigBrief = `# Briefing for issue-42\n${head('2026-11-29T01:00:00.000Z', 'x'.repeat(MAX_RELAY / 4))}${head('2026-11-29T02:00:00.000Z', 'newest answer')}`;
  const bigNotes = `# Batch notes\n\n- [issue-42] old ${'n'.repeat(MAX_RELAY / 2)}\n- [issue-42] mid ${'m'.repeat(MAX_RELAY / 2)}\n- [issue-42] newest note\n`;
  const over = relayFor({ brief: bigBrief, notesTxt: bigNotes, key: 'issue-42', relayed: null, now: '2026-11-29T04:00:00.000Z' });
  const overMsg = relaySection(over).join('\n');
  t('issue-1779 an oversized relay holds the oldest note back, and keeps the answers and the newest', `${over.held} ${over.answers.length} ${over.notes.map((l) => l.slice(0, 18)).join('|')} ${overMsg.length <= MAX_RELAY + 600}`,
    '1 2 - [issue-42] mid m|- [issue-42] newes true');
  t('issue-1779 and says the held one comes with the next message', overMsg.includes('[1 older entry did not fit this message: desk sends it with its next one]') && !overMsg.includes('is cut at'), true);
  t('issue-1779 and records only what it sent', JSON.stringify([over.relayed.answers.length, over.relayed.notes.length, over.relayed.notes.some((l) => l.includes(' old '))]), '[2,2,false]');
  const next = relayFor({ brief: bigBrief, notesTxt: bigNotes, key: 'issue-42', relayed: over.relayed, now: '2026-11-29T05:00:00.000Z' });
  t('issue-1779 so the next send carries the held one, and nothing it sent before', `${next.held} ${next.answers.length} ${next.notes.length} ${next.notes[0]?.slice(0, 18)}`, '0 0 1 - [issue-42] old n');
  const one = relayFor({ brief: `# B\n${head('2026-11-29T01:00:00.000Z', 'y'.repeat(MAX_RELAY + 50))}`, notesTxt: '', key: 'issue-42', relayed: null, now: '2026-11-29T04:00:00.000Z' });
  const oneMsg = relaySection(one).join('\n');
  t('issue-1779 a single oversized answer goes cut to the cap, and says so', `${one.held} ${one.cut} ${oneMsg.length < MAX_RELAY + 400} ${oneMsg.includes(`[this entry is cut at ${MAX_RELAY} characters`)} ${JSON.stringify(one.relayed.answers)}`,
    '0 true true true ["2026-11-29T01:00:00.000Z"]');
}
console.log(fails ? `cloud worker: ${fails} failed` : 'cloud worker: all checks passed');
// ---- issue-1974: an idle cloud session with nothing pushed is nudged once, then parked ----------
{
  const now = Date.parse('2026-11-30T12:00:00Z');
  const ago = (m) => new Date(now - m * 60_000).toISOString();
  const win = 20 * 60_000;
  const at1974 = (o) => cloudIdleNudge({ windowMs: win, now, started: ago(25), ...o });
  t('issue-1974 AC4 an idle session with no push past the window gets one nudge', at1974({}), 'nudge');
  t('issue-1974 AC4 inside the window it is left alone', at1974({ started: ago(10) }), null);
  t('issue-1974 AC4 once nudged it gets no second nudge inside the next window', at1974({ nudged: ago(5) }), 'wait');
  t('issue-1974 AC4 a second window with no push raises the needs-you park', at1974({ nudged: ago(21) }), 'park');
  t('issue-1974 a session that pushed its branch is left to the ETA retry', at1974({ pushed: true, nudged: ago(60) }), null);
  t('issue-1974 a window of 0 turns it off', at1974({ windowMs: 0 }), null);
  t('issue-1974 an unrecorded start is never nudged', at1974({ started: null }), null);
  const idle = idleSessions('widgets-ticket-K-1, session_abc');
  t('issue-1974 an idle session matches by its name', sessionIdle(idle, { name: 'widgets-ticket-K-1', session: 'session_x' }), true);
  t('issue-1974 an idle session matches by its id', sessionIdle(idle, { name: 'other', session: 'session_abc' }), true);
  t('issue-1974 a session not named idle does not match', sessionIdle(idle, { name: 'widgets-ticket-K-2', session: 'session_y' }), false);
  t('issue-1974 AC4 with no --cloud-idle a session is running, so left alone', sessionIdle(idleSessions(undefined), { name: 'widgets-ticket-K-1', session: 'session_x' }), false);
  const gone = [{ key: 'K-1', name: 'widgets-ticket-K-1', session: 'session_old' }];
  t('issue-1974 AC4 a requeued ticket\'s new running session is not named idle by its abandoned namesake', sessionIdle(idle, { name: 'widgets-ticket-K-1', session: 'session_new' }, gone), false);
  t('issue-1974 its own id still names it idle then', sessionIdle(idleSessions('session_new'), { name: 'widgets-ticket-K-1', session: 'session_new' }, gone), true);
  t('issue-1974 its own row on the archive list does not block its name', sessionIdle(idle, { name: 'widgets-ticket-K-1', session: 'session_old' }, gone), true);
  const row = 'Nudge an idle cloud session after (minutes)';
  t('issue-1974 AC1 the window row is unset: 20 minutes', cloudNudgeWindow(null, row).ms, 20 * 60_000);
  t('issue-1974 AC1 the window row set: its minutes', cloudNudgeWindow('`45`', row).ms, 45 * 60_000);
  t('issue-1974 AC1 the window row none: off', cloudNudgeWindow('none', row).ms, 0);
  t('issue-1974 AC1 a window row that does not read is the default, said', cloudNudgeWindow('soon', row).bad?.includes('want a whole number of minutes') && cloudNudgeWindow('soon', row).ms === 20 * 60_000, true);
  t('issue-1974 AC1 the nudge names the next step: carry on, or push and a draft PR with the blocker', ['carry on', 'open the draft PR', 'the blocker in its body'].every((x) => CLOUD_NUDGE_MSG.includes(x)), true);
  t('issue-1974 AC3 the brief says never to end a turn waiting on a background command', prompt.includes('never end your turn while a background command is still running') && prompt.includes('in the foreground'), true);
  t('issue-1974 AC5 the nudge and the brief line name no repo or person', /widgets|acme|ticket-|@/.test(`${CLOUD_NUDGE_MSG}\n${CLOUD_FOREGROUND}`), false);
}

// ---- DS-1445 cloud usage: the pass collects the usage hook's refs ----
{
  const tq = (name, got, want) => t(name, JSON.stringify(got), JSON.stringify(want));
  const { newKey, runHook, usageRef, stampOf, USAGE_REF_ROOT, briefMark } = await import('../desk/bin/cloud-usage-hook.mjs');
  const { collectCloudUsage, readUsageKey, ensureUsageKey, usageKeyPath, CLOUD_USAGE_WHY: WHY } = await import('../desk/bin/cloud-worker.mjs');
  const { readUsageLog, readLines, rollup } = await import('../desk/bin/usage-ledger.mjs');
  const { noTokens } = await import('../desk/bin/worker-cost.mjs');
  const U = join(S, 'usage');
  mkdirSync(U, { recursive: true });
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const origin = join(U, 'origin.git');
  const main = join(U, 'main');
  const cloud = join(U, 'cloud');
  g(U, 'init', '--quiet', '--bare', origin);
  g(U, 'clone', '--quiet', origin, main);
  g(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'init');
  g(main, 'push', '--quiet', 'origin', 'HEAD:main');
  g(U, 'clone', '--quiet', origin, cloud);
  const A = newKey();
  const B = newKey();
  const keys = join(U, 'keys');
  mkdirSync(keys);
  for (const k of [A, B]) writeFileSync(join(keys, `${k.installer}.json`), JSON.stringify({ installer: k.installer, public: k.public }));
  // A fixture session's transcript on `branch`, its brief naming `installer`.
  const session = (name, branch, installer, input) => {
    const p = join(U, `${name}.jsonl`);
    writeFileSync(p, [
      { type: 'user', timestamp: '2026-12-09T09:00:00.000Z', message: { role: 'user', content: `Work ticket K-1.\n\n${briefMark({ installer, branch })}` } },
      { type: 'assistant', requestId: `${name}-r1`, timestamp: '2026-12-09T09:40:00.000Z', message: { model: 'claude-opus-x', usage: { input_tokens: input, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 } } },
    ].map((d) => JSON.stringify(d)).join('\n'));
    return p;
  };
  const stop = (name, branch, installer, input, at) => runHook({ input: { session_id: name, transcript_path: session(name, branch, installer, input), cwd: cloud }, env: { CLAUDE_CODE_REMOTE: 'true' }, keysDir: keys, now: new Date(at) }).pushed;
  const usageRefs = () => g(main, 'ls-remote', 'origin', `${USAGE_REF_ROOT}*`).split('\n').filter(Boolean).map((l) => l.split('\t')[1]).sort();
  const state = join(U, 'state');
  mkdirSync(state, { recursive: true });
  const ledger = join(U, 'costs', 'usage.jsonl');
  const append = (lines) => { mkdirSync(dirname(ledger), { recursive: true }); for (const l of lines) writeFileSync(ledger, `${JSON.stringify(l)}\n`, { flag: 'a' }); };
  // As a cloud start records it (start-cloud.mjs): the login only under `cloud.login`.
  const tickets = { 'K-1': { key: 'K-1', result: { pr: 42 }, cloud: { session: 'session_k1', login: { name: 'work', email: 'Work@Example.com', config_dir: null } } }, 'K-2': { key: 'K-2' } };
  const NOW = Date.parse('2026-12-09T12:00:00Z');
  const collect = (key, now = NOW) => collectCloudUsage({ cwd: main, stateDir: state, repo: 'widgets', batch: null, tickets, append, key, now });
  const ended = (k, sess, branch, at = '2026-12-09T10:00:00.000Z') => recordEnded(state, [{ key: k, session: sess, name: null, url: `https://claude.ai/code/${sess}`, branch, head: null, at, via: 'archive', writer: null, unclaimed: null, usage: noTokens(WHY) }], Date.parse(at));

  // Two stops of the K-1 session (the second the newer total), and a ref by installer B on K-2's branch.
  const r1 = stop('sess-k1', 'feat/K-1-x', A.installer, 100, '2026-12-09T09:41:00.000Z');
  const r2 = stop('sess-k1', 'feat/K-1-x', A.installer, 150, '2026-12-09T09:45:00.000Z');
  const rb = stop('sess-k2', 'feat/K-2-y', B.installer, 70, '2026-12-09T09:46:00.000Z');
  tq('DS-1445 the fixture sessions pushed three usage refs', usageRefs().length, 3);
  tq('DS-1445 with no ended record missing usage the pass reads nothing, refs left', [collect(A).length, usageRefs().length], [0, 3]);
  // A session given up on is newest on K-1's branch while its new session still runs: it takes no ref.
  recordEnded(state, [{ key: 'K-1', session: 'session_k1_old', url: 'u', branch: 'feat/K-1-x', at: '2026-12-09T09:50:00.000Z', via: 'abandoned', writer: { kind: 'cloud', session: 'session_k1' } }], NOW);
  tq('DS-1445 a session recorded abandoned takes none of its branch\'s refs', [collect(A).length, usageRefs().length, readEnded(state).get('session_k1_old').usage ?? null], [0, 3, null]);
  ended('K-1', 'session_k1', 'feat/K-1-x');
  ended('K-2', 'session_k2', 'feat/K-2-y');
  tq('DS-1445 with no installer key the pass reads nothing, refs left', [collect(null).length, usageRefs().length], [0, 3]);
  tq('DS-1445 sessions ended over 7 days ago are not read for', collect(A, NOW + 8 * 86_400_000).length, 0);
  const said = collect(A);
  const rec = readEnded(state).get('session_k1');
  tq('DS-1445 AC3 the ended cloud record is filled from the newest ref', [rec.usage.input, rec.usage.output, rec.usage.cache_read, rec.usage.cache_write, rec.usage.model, rec.usage.why, rec.usage_ref], [150, 20, 300, 40, 'claude-opus-x', null, r2]);
  const lines = readUsageLog(ledger);
  tq('DS-1445 AC3 one matching line is appended to the usage ledger', lines.map((l) => [l.ticket, l.session, l.location, l.caller, l.pr, l.login, l.tokens]), [['K-1', 'session_k1', 'cloud', 'worker', 42, 'work', { input: 150, output: 20, cache_read: 300, cache_write: 40 }]]);
  tq('DS-1446 the line names its cloud login\'s account, and each model\'s tokens by kind', lines.map((l) => [l.account, l.model_tokens]), [['work@example.com', { 'claude-opus-x': { input: 150, output: 20, cache_read: 300, cache_write: 40 } }]]);
  tq('DS-1445 AC3 the line rolls up under its PR', rollup(readLines(lines), { pr: 42 }).map((r) => [r.ticket, r.sessions, r.unknown]), [['K-1', 1, 0]]);
  tq('DS-1445 AC3 every one of its branch\'s refs is deleted', usageRefs().filter((r) => r.includes('/feat/K-1-x/')), []);
  tq('DS-1445 the pass says what it collected', said.some((l) => l.includes('K-1') && l.includes('510 tokens') && l.includes('2 usage ref(s) deleted')), true);
  tq('DS-1445 AC4 the ref encrypted to another installer\'s key stays in place', usageRefs(), [rb]);
  tq('DS-1445 AC4 and nothing is recorded from it', [readEnded(state).get('session_k2').usage.input, readUsageLog(ledger).length], [null, 1]);
  tq('DS-1445 AC4 installer B\'s pass collects its own ref', [collect(B).length, readEnded(state).get('session_k2').usage.input, usageRefs()], [1, 70, []]);
  tq('DS-1445 r1 was the older stamp of K-1', r1 < r2, true);

  // A ref under A's prefix sealed to another key (a forged or rotated one): left in place, nothing recorded.
  const C = newKey();
  const forged = join(keys, 'forged');
  mkdirSync(forged);
  writeFileSync(join(forged, `${A.installer}.json`), JSON.stringify({ installer: A.installer, public: C.public }));
  ended('K-2', 'session_k2b', 'feat/K-2-z', '2026-12-09T11:00:00.000Z');
  const p = session('sess-k2b', 'feat/K-2-z', A.installer, 9);
  const skipped = runHook({ input: { session_id: 'x', transcript_path: p, cwd: cloud }, env: { CLAUDE_CODE_REMOTE: 'true' }, keysDir: forged, now: new Date() });
  tq('DS-1445 a key file that is not the installer\'s own key is refused by the hook', skipped.skipped?.startsWith('no key installed'), true);
  const { seal, PAYLOAD_FILE } = await import('../desk/bin/cloud-usage-hook.mjs');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: cloud, input: seal(JSON.stringify({ branch: 'feat/K-2-z', tokens: { input: 1, output: 1, cache_read: 1, cache_write: 1 } }), C.public), encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['mktree'], { cwd: cloud, input: `100644 blob ${blob}\t${PAYLOAD_FILE}\n`, encoding: 'utf8' }).trim();
  const commit = g(cloud, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', tree, '-m', 'x');
  const fref = usageRef({ installer: A.installer, branch: 'feat/K-2-z', stamp: stampOf(new Date('2026-12-09T10:50:00.000Z')) });
  g(cloud, 'push', '--quiet', 'origin', `${commit}:${fref}`);
  const fsaid = collect(A);
  tq('DS-1445 AC4 a ref under this installer that does not open with its key is left, nothing recorded', [usageRefs(), readEnded(state).get('session_k2b').usage.input, readUsageLog(ledger).length], [[fref], null, 2]);
  tq('DS-1445 AC4 and the pass says so', fsaid.some((l) => l.includes('left in place, nothing recorded')), true);

  // Two sessions on one branch, one after the other: each ref goes to the session whose end it is
  // stamped by, and a ref stamped after the branch's last end is a session still running, left in place.
  stop('sess-k3a', 'feat/K-3-w', A.installer, 11, '2026-12-09T09:30:00.000Z');
  ended('K-3', 'session_k3a', 'feat/K-3-w', '2026-12-09T10:00:00.000Z');
  const k3b = stop('sess-k3b', 'feat/K-3-w', A.installer, 22, '2026-12-09T10:30:00.000Z');
  collect(A);
  tq('DS-1445 the first session on a branch takes only its own ref, the running one\'s is left', [readEnded(state).get('session_k3a').usage.input, usageRefs().filter((r) => r.includes('/feat/K-3-w/'))], [11, [k3b]]);
  // Its ledger line cannot be written: the record stays missing and the ref in place, for the next pass.
  ended('K-3', 'session_k3b', 'feat/K-3-w', '2026-12-09T11:00:00.000Z');
  const failed = collectCloudUsage({ cwd: main, stateDir: state, repo: 'widgets', batch: null, tickets, append: () => { throw new Error('disk full'); }, key: A, now: NOW });
  tq('DS-1445 a ledger line not written leaves the record missing and the ref in place', [readEnded(state).get('session_k3b').usage.input, usageRefs().includes(k3b), failed.some((l) => l.includes('could not be recorded'))], [null, true, true]);
  collect(A);
  tq('DS-1445 the second session on the branch is filled from its own ref, not the first\'s', [readEnded(state).get('session_k3b').usage.input, readEnded(state).get('session_k3a').usage.input, usageRefs().includes(k3b)], [22, 11, false]);
  tq('DS-1445 each session on the branch has one ledger line', readUsageLog(ledger).filter((l) => l.ticket === 'K-3').map((l) => [l.session, l.tokens.input]), [['session_k3a', 11], ['session_k3b', 22]]);
  // A ref left over in a filled record's span, from a delete that failed, is deleted without reading it.
  const left = stop('sess-k3a', 'feat/K-3-w', A.installer, 99, '2026-12-09T09:35:00.000Z');
  collect(A);
  tq('DS-1445 a leftover ref in a filled record\'s span is deleted, the record unchanged', [usageRefs().includes(left), readEnded(state).get('session_k3a').usage.input, readUsageLog(ledger).filter((l) => l.ticket === 'K-3').length], [false, 11, 2]);

  // The installer key: made once, chmod 600, read back.
  const kp = usageKeyPath(join(U, 'config'));
  tq('DS-1445 no key file reads as none', readUsageKey(kp), null);
  const k = ensureUsageKey(kp);
  tq('DS-1445 the key is made once and read back', [ensureUsageKey(kp).installer === k.installer, readUsageKey(kp)?.installer === k.installer], [true, true]);
  tq('DS-1445 the key file is the owner\'s only', (statSync(kp).mode & 0o777).toString(8), '600');
}

process.exit(fails ? 1 : 0);
