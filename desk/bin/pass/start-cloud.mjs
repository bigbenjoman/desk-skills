// Starting and steering a cloud worker: a ticket's first cloud session, a fix try sent to its session or
// started in a new one, and giving up on a session. pass.mjs calls these from its spawn loop and its
// cloud PR steps. Each takes the pass context (pass/ctx.mjs) first and reads from it, at the call, the
// pass's state and helpers by their pass.mjs names (STATE, DRY and MAIN as its state, dry and main).
import { readTriage } from '../batch-state.mjs';
import { claudeHold } from '../worker-policy.mjs';
import {
  CLOUD_NO_EFFORT,
  CLOUD_NO_ENV_FLAG,
  NO_OWN_ENV,
  carryGone,
  cliNamesEnvironment,
  cloudFixMsg,
  cloudFixPrompt,
  cloudFixWait,
  cloudName,
  cloudPrompt,
  cloudSendEnded,
  cloudSetupRows,
  cloudStartMode,
  deskReviewEnabled,
  deskTarget,
  handOver,
  readEnded,
  readPending,
  readUsageKey,
  relayFor,
  sendCloud,
  shotsRef,
  startCloud,
  writerId,
} from '../cloud-worker.mjs';
import { prWords } from '../competing-pr.mjs';
import { onUnlessOff, rowOrUnset } from '../config-schema.mjs';
import {
  canonicalUrl,
  claudeDesignLinks,
  copiesOf,
  designDir as deskDesignDir,
  designSection,
  plainText,
  refsFor,
  trackedIn,
  tracksOn,
  usesNoBoard,
} from '../desk-design.mjs';
import {
  SHARED_CAUSE,
  sharedCauseBrief,
} from '../fix-tries.mjs';
import {
  branchCommits,
  handoffSpent,
  readHandoff,
  renderHandoff,
} from '../handoff.mjs';
import { readInstalled } from '../installed.mjs';
import { lfsInUse } from '../lfs.mjs';
import {
  cloudStartPark,
  loginEnv,
} from '../logins.mjs';
import {
  UNOBSERVED,
  launchAttempt,
} from '../model-router-evidence.mjs';
import { ticketNeeds } from '../ticket-needs.mjs';
import { ticketText } from '../ticket-text.mjs';
import { wallTime } from '../worker-cost.mjs';
import { turnBack } from './ctx.mjs';
import {
  toHandoff,
  toResume,
} from './eligibility.mjs';
import { tryLabel } from './fix-tries.mjs';
import {
  cloudPrHere,
  effortDrawn,
  reviewOnlyTry,
  runningBack,
} from './shared.mjs';
import {
  refreshDelivered,
  refreshTicketFile,
} from './start-local.mjs';
import {
  onSubscription,
  subscriptionCloudGap,
} from './start-login.mjs';
import {
  existsSync,
  readFileSync,
} from 'node:fs';
import {
  join,
  posix,
} from 'node:path';

// A ticket plan-batch placed in the cloud starts as one `claude --cloud` session, with no worktree,
// preflight or local worker. The session reads nothing from this computer, the tracker included, so
// its prompt carries the ticket's text. It starts on the login a local worker would (repoLogin), named
// in the spawn line and kept in `cloud.login`. A start that fails parks with the CLI's error, and one
// that does not answer with the one-time command to run on that login: it is never run locally instead
// without asking.
export function cloudTicketText(ctx, key) {
  const { state: STATE, shOut } = ctx;
  return ticketText(STATE, key, (args) => shOut('desk-jira', args));
}
// The designs ticket <text> links that are published on design refs, as cloudPrompt's designStep takes
// them: {designs: [{folder, ref, keep?}], dir}, none where the repo saves none or origin cannot be read.
// A folder holding a design saved on the base <ref> (its source.json tracked) is left out: the session's
// clone reads it from there, and unpacking over it would change tracked files. A folder tracking only
// other files (a hand-written README.md) names them as `keep`, which the session's unpack leaves out.
// <dir> is §2 Design canvases directory. `missing` lists each artifact the ticket links (bar a Design
// section link it uses no board from) that neither a design ref nor a copy tracked on <ref> covers: a
// snapshot or an untracked folder on this computer is no copy a cloud session can read. `error` is why
// the links could not be read at all. Either keeps the ticket off the cloud (spawnCloud).
export function publishedLinks(root, text, ref, { dir: given, key = null } = {}) {
  let dir = given ?? null;
  // A repo that saves no designs (§2 Design canvases directory `none`) has no copy to fetch, so nothing
  // here keeps its tickets off the cloud.
  if (!dir) { try { dir = deskDesignDir(); } catch { return { designs: [], dir: null, missing: [], error: null }; } }
  try {
    const refs = refsFor(text, root, dir);
    const section = designSection(plainText(text));
    const inSection = new Set(claudeDesignLinks(section).map(canonicalUrl));
    const copies = copiesOf(text, { root, dir, ref, refs }).filter((c) => !(inSection.has(canonicalUrl(c.url)) && usesNoBoard(section, c.url, key)));
    const onBase = (c) => !!c.copy && tracksOn(root, ref, posix.join(c.copy, 'source.json'));
    const designs = copies.filter((c) => c.ref && !onBase(c))
      .map((c) => {
        const keep = trackedIn(root, ref, c.copy);
        return { folder: c.ref.split('/').pop(), ref: c.ref, ...(keep.length ? { keep } : {}) };
      });
    const missing = [...new Set(copies.filter((c) => !c.ref && !onBase(c)).map((c) => c.url))];
    return { designs: [...new Map(designs.map((d) => [d.ref, d])).values()], dir, missing, error: null };
  } catch (e) { return { designs: [], dir, missing: [], error: e.message || String(e) }; }
}
// Ticket `key`'s cloud start handed back to this computer for `why`: its reason where no local worker
// takes it this pass.
const handedBack = (ctx, key, why) => turnBack(ctx, key, `not started in the cloud, since ${why}, so it waits to start on this computer`);
// A ticket whose design a cloud session could not read goes back to waiting, placed on this computer,
// where the local spawn unpacks its design or parks for it (spawn-loop.mjs).
function designLocal(ctx, t, why) {
  const { q, report } = ctx;
  const at = new Date().toISOString();
  q('set', t.key, 'state=triaged', 'stage=null', 'location=auto', `requeued_at=${at}`,
    `start_place=${JSON.stringify({ where: 'local', why, at })}`);
  handedBack(ctx, t.key, why);
  report.advanced.push(`${t.key}: not started in the cloud, since ${why}. It runs on this computer instead`);
}
// The commit author a cloud session is told and its PR is checked against: §1 Git author, else the
// repo's git user.name and user.email (what a local commit here is authored as), else null. A malformed
// §1 row is left out, as a local worker refuses it, and the repo's config is not read in its place.
export function cloudAuthor(ctx) {
  const { E, sh, main: MAIN } = ctx;
  try {
    const a = E.gitAuthor();
    if (a) return a;
  } catch { return null; }
  const get = (k) => sh('git', ['-C', MAIN, 'config', '--get', k], { tolerant: true }).trim();
  const name = get('user.name');
  const email = get('user.email');
  return name && email ? { name, email } : null;
}
// The repo's §1 and §5 commit and PR rules a cloud session is told (cloud-worker.mjs cloudPrompt): it reads
// no config. A row unset, `none` or unreadable is left out.
function cloudRules(ctx) {
  const { E } = ctx;
  const set = (v) => (v == null || E.isNone(v) ? null : String(v).trim() || null);
  let prBody = null;
  try { prBody = set(E.declaredValue('pr-body')); } catch { /* unread */ }
  return {
    author: cloudAuthor(ctx),
    prTitle: set(E.configValue('pr-title')),
    prBody,
    mergeMethod: set(E.configValue('merge-method')),
    noAttribution: E.attributionForbidden(E.configValue('ai-attribution')),
  };
}
// The review rows a cloud session's desk-review reads from DESK_CONFIG_FILE (desk-review's own
// `desk-env get` and `list` calls), each as this repo's config holds it; a row unset or unreadable is
// left out, and reads as unset there. The review account is not passed: it names a login on this
// computer, and the session posts as its own.
const CLOUD_REVIEW_VALUES = ['review-bar', 'review-asks', 'clean-verdict', 'tracker', 'ticket-pattern'];
const CLOUD_REVIEW_LISTS = ['review-experts', 'required-checks', 'work-id-patterns'];
function cloudReviewRows(ctx) {
  const { E } = ctx;
  const out = {};
  const read = (id, f) => { try { const v = f(id); if (v != null && !(Array.isArray(v) && !v.length)) out[id] = v; } catch { /* unread */ } };
  for (const id of CLOUD_REVIEW_VALUES) read(id, E.configValue);
  for (const id of CLOUD_REVIEW_LISTS) read(id, E.configValues);
  return out;
}
// The review a cloud session runs at its pushed head (cloud-worker.mjs cloudPrompt's `review`):
// set where the base branch the session clones enables the desk plugin in `.claude/settings.json`,
// else null, and the brief is as before. `post` is this repo's §3 `pr-self-review-comment` read as
// `yes`: DESK_CONFIG_FILE carries no §3 row, so the brief tells the session whether to post. `ask` reads
// as no, since nobody answers a cloud session.
// The default branch's committed `.claude/settings.json`, as a cloud session clones it ('' with none).
// A missing file is an answer (self-review off), so git's does-not-exist error is not printed;
// any other failure still prints git's error, and reads as off.
export function cloudSettings(ctx) {
  const { shOut, main: MAIN, DEFAULT_BRANCH } = ctx;
  const r = shOut('git', ['-C', MAIN, 'show', `origin/${DEFAULT_BRANCH}:.claude/settings.json`]);
  if (r.ok) return r.out;
  if (!/does not exist in|exists on disk, but not in/.test(r.out)) process.stderr.write(`${r.out}\n`);
  return '';
}
function cloudReview(ctx) {
  const { E } = ctx;
  if (!deskReviewEnabled(cloudSettings(ctx))) return null;
  let post = false;
  try { post = E.permission('pr-self-review-comment') === 'yes'; } catch { /* unread: no */ }
  return { config: cloudReviewRows(ctx), post };
}
// Ticket `t` back to waiting, placed on this computer for `why` (start_place local, so placement never
// sends it to the cloud again), where a local worker takes it.
function placedLocal(ctx, t, why) {
  const at = new Date().toISOString();
  ctx.q('set', t.key, 'state=triaged', 'stage=null', 'location=auto', `requeued_at=${at}`, `start_place=${JSON.stringify({ where: 'local', why, at })}`);
}
// Why no cloud session may start for this repo whatever its login, or null: it codes on a subscription
// no cloud session runs on (subscriptionCloudGap), or no installed release is one a session could be
// brought to (deskTarget). Its cloud-eligible tickets run here instead.   -> { why } | null
export function repoCloudGap(repoSub, repoGo) {
  const { why } = deskTarget(readInstalled());
  return subscriptionCloudGap(repoSub, repoGo) ?? (why ? { why } : null);
}
// Why no session of this repo may start in the cloud, or null: config §3b "Cloud environment" names no
// environment id of its own (NO_OWN_ENV), another repo at `cloud` names the same one (as plan-batch
// refuses), the installed CLI cannot pass one (CLOUD_NO_ENV_FLAG), or this pass's start in it was refused
// (ctx.cloudEnvRefused). Read once a pass, as no answer changes within it.
function noOwnEnvironment(ctx, env) {
  if (!env?.id) return NO_OWN_ENV;
  if (ctx.cloudEnvRefused) return ctx.cloudEnvRefused;
  if (!ctx.cloudEnvShared) { try { ctx.cloudEnvShared = ctx.E.cloudEnvSharers(env.ids, { self: ctx.GH_REPO }); } catch { ctx.cloudEnvShared = []; } }
  if (ctx.cloudEnvShared.length) return `cloud environment ${env.ids.join(' or ')} is ${ctx.cloudEnvShared.join(' and ')}'s too (config §3b "Cloud environment"), and each repo needs one of its own`;
  ctx.cliNamesEnv ??= cliNamesEnvironment();
  return ctx.cliNamesEnv ? null : CLOUD_NO_ENV_FLAG;
}
// With `handoff`, the session takes over ticket `t`'s handoff (decideSpawn's cloud-handoff): it checks
// out the ticket's pushed branch and carries on from the handoff briefing, which its prompt carries.
export function spawnCloud(ctx, t, pick, { handoff = false } = {}) {
  const { E, state: STATE, dry: DRY, main: MAIN, DEFAULT_BRANCH, GH_REPO, PASS_AT, q, report, leverFor, handoffStart, sayWait, recordRunning, keepMergedPr, lateCloudPush, fixStarted, runningKeys, cloudKeys, reviewKeys, actedOn } = ctx;
  // Its first words are what the cloud cap reads as a failed start (cloud-cap.mjs START_FAILED).
  const park = (why) => {
    const line = `cloud worker did not start — ${why}. It is not run here instead: requeue it to try the cloud again (queue.mjs requeue ${t.key}), ` +
      `or run it on this computer with queue.mjs local ${t.key}, then queue.mjs requeue ${t.key}`;
    q('park', t.key, '--act', 'requeue', line);
    report.parked.push(`${t.key}: ${line}`);
  };
  // Placed before the effort lever went on for it, or with a malformed row: the plan keeps these local
  // now. The lever is the ticket's pin's (leverFor), or an arm of its trial the pin carries (effortDrawn).
  if (leverFor('effort', t) || effortDrawn(t)) {
    try { E.parseWorkerEffort(E.configValues('worker-effort')); } catch (e) { park(e.message); return; }
    park(CLOUD_NO_EFFORT); return;
  }
  // Config §3b "Cloud environment": with one, the session checks it runs there, and starts what its
  // triage record says verifying it needs (cloud-worker.mjs servicesSection).
  let cloudEnvRow;
  try { cloudEnvRow = E.cloudEnvironment(); } catch (e) { park(e.message); return; }
  // A fix try on its PR whose session is gone (cloudFixRoute 'new'): the new session works the PR's
  // branch, and the ticket keeps pr_at, so it stays on that PR, with the try out to it in `cloud.fix`.
  const f = cloudPrHere(t) && t.fix && !t.fix.finished ? t.fix : null;
  // A session starts only in the repo's own environment. Kept out of the cloud for `why`, a first session
  // waits here (placedLocal); a handoff or a fix try on its cloud PR is pinned here, `back` putting back
  // what recordRunning wrote, so a local worker carries it on from its pushed branch (fromCloudPr).
  const notInCloud = (why, back = []) => {
    handedBack(ctx, t.key, why);
    if (!f && !handoff) {
      placedLocal(ctx, t, why);
      report.advanced.push(`${t.key}: not started in the cloud: ${why}. It runs on this computer instead`);
      return;
    }
    const at = new Date().toISOString();
    q('set', t.key, ...back.filter((p) => !/^(location|pinned)=/.test(p)), 'location=local', `start_place=${JSON.stringify({ where: 'local', why, at })}`);
    report.advanced.push(`${t.key}: ${f ? `its ${tryLabel(f)} on PR #${f.pr}` : 'its handoff'} not started in the cloud: ${why}. ` +
      `Pinned to this computer (queue.mjs set ${t.key} location=auto clears that), where a local worker carries it on`);
  };
  // Nor does one start that its brief could not bring to the installed release (deskTarget).
  const desk = deskTarget(readInstalled());
  const noCloud = noOwnEnvironment(ctx, cloudEnvRow) ?? ctx.cloudModeRefused?.why ?? desk.why;
  if (noCloud) {
    if (DRY) { handedBack(ctx, t.key, noCloud); report.advanced.push(`${t.key} (dry run: not started in the cloud: ${noCloud})`); return; }
    notInCloud(noCloud);
    return;
  }
  if (!DRY && claudeHold()) { park(claudeHold()); return; }
  // A handoff whose briefing cannot be read parks as a local one does (spawnHandoff), its handoff cleared.
  let handedOn = null;
  if (handoff) {
    const { stage, refused } = handoffStart(t);
    if (refused?.wait) { sayWait(refused.cause, `${t.key}: ${refused.wait}; the handoff waits for the next pass`); return; }
    if (refused) { q('set', t.key, 'handoff=null'); q('park', t.key, '--act', 'requeue', refused); report.parked.push(`${t.key}: ${refused}`); return; }
    // A cloud session pushes and opens its PR with no way to park, so one whose ticket another author's open
    // PR names goes to a worker here, whose briefing parks it, and one that could not be searched waits.
    const competing = ctx.competingFor(t);
    if (competing.failed != null) { sayWait('rerun', `${t.key}: the open PRs naming it could not be searched (${competing.failed}), which is not proof there is none; the handoff waits for the next pass`); return; }
    if (competing.theirs.length) {
      const why = `${prWords(competing.theirs)} already ${competing.theirs.length > 1 ? 'name' : 'names'} it`;
      if (DRY) { handedBack(ctx, t.key, why); report.advanced.push(`${t.key} (dry run: not started in the cloud: ${why})`); return; }
      notInCloud(why);
      return;
    }
    handedOn = renderHandoff({ key: t.key, stage, data: readHandoff(STATE, t.key).data, branch: t.branch, worktree: 'origin', base: `origin/${DEFAULT_BRANCH}`,
      commits: branchCommits(t.worktree, `origin/${DEFAULT_BRANCH}`), pr: null, competing });
  }
  const refreshed = refreshTicketFile(ctx, t);
  let text;
  try { text = cloudTicketText(ctx, t.key); } catch (e) { park(`its ticket text could not be read (${e.message})`); return; }
  let needs = null;
  try { needs = cloudEnvRow ? ticketNeeds(readTriage(STATE, t.key)) : null; } catch { needs = ticketNeeds(null); }
  if (DRY) { report.spawned.push(`${t.key} (dry run: no cloud session started)`); ctx.cloudSpawned += 1; return; }
  const { login, email } = pick;
  const as = `login ${login.name}`;
  const who = `${email ? `${email} (${as})` : as}${onSubscription(ctx, login)}`;
  const tests = E.configValues('test-cmd') ?? [];
  const started = new Date().toISOString();
  const head = f ? cloudFixHead(ctx, t) : null;
  if (head && !head.head) {
    sayWait('rerun', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} was not started in a new cloud session, since the PR's head could not be read (${head.why}), and its push is told from it. It stays queued; the next pass tries again`);
    return;
  }
  // A new session has heard nothing, so its brief relays every answer and note on the ticket.
  const relay = f ? cloudRelay(ctx, t, null, started) : null;
  // A new session on the PR writes as the login that opened it, so its PR comments count as replies to
  // its try (cloudFixReply) as the session it replaces did.
  // A session it replaces may still push: the new one leases its pushes against the head it starts from,
  // and claims each naming `claim`, its own id, while the ids of the sessions given up on before it are
  // carried on (`gone_claims`), so a claim one of those posts later is no writer's (abandonedPushed).
  const claim = f && t.cloud?.abandoned_at ? writerId() : null;
  const gone = f ? carryGone(t.cloud) : [];
  const onPr = f ? { pr_at: t.cloud?.pr_at ?? PASS_AT, fix: cloudFixOut(f, started, head.head), relayed: relay.relayed, ...(t.cloud?.opener ? { opener: t.cloud.opener } : {}),
    ...(t.cloud?.local_pr ? { local_pr: true } : {}),
    ...(claim ? { claim } : {}), ...(gone.length ? { gone_claims: gone } : {}) } : {};
  // Recorded running before the session starts, which cannot be taken back. A start that fails parks,
  // which moves it off running. `cloud` holds `started` from here, so a refused write of the session
  // below still leaves a running ticket the pass watches for its PR (advanceCloud) rather than skips.
  // A first session's screenshots arrive on shotsRef and go to the default screenshot directory
  // (fetchCloudShots), so what an earlier round recorded of its upload is cleared, as a local spawn
  // clears it. A fix try keeps its PR's: it is done on its push, with no screenshots fetched.
  // A first session reads each design it links from a design ref or the base; one it could not read
  // (only a snapshot here, or links unreadable) starts locally instead of building with no design.
  const links = f ? { designs: [], dir: null, missing: [], error: null } : publishedLinks(MAIN, text, `origin/${DEFAULT_BRANCH}`, { key: t.key });
  if (links.error) { designLocal(ctx, t, `the designs it links could not be read for a cloud session (${links.error})`); return; }
  if (links.missing.length) { designLocal(ctx, t, `no design ref or copy on ${DEFAULT_BRANCH} holds ${links.missing.join(', ')}, which it links, so a cloud session could not read it`); return; }
  const running = ['stage=cloud', 'location=cloud', `cloud=${JSON.stringify({ started, desk: desk.commit, ...onPr })}`, 'session_id=null', 'port=null', 'result=null', ...keepMergedPr(t), 'draft_pr=null', 'spawn_failed=null',
    ...(handoff ? ['handoff=null', ...handoffSpent(t.handoff_stage)] : []),
    ...(f ? [] : ['images_uploaded=null', 'images_reported=null', 'images_dir=null'])];
  if (!recordRunning(t.key, running, 'no cloud session was started')) return;
  const name = cloudName(GH_REPO, t.key);
  // As spawn-worker.sh does with AUTOPILOT_LOGIN_DIR: unset, the pass is on that login already.
  const env = 'AUTOPILOT_LOGIN_DIR' in pick.vars ? loginEnv(login) : process.env;
  const shots = shotsRef(t.branch, started);
  const setup = cloudEnvRow ? cloudSetupRows() : null;
  const lfs = lfsInUse(MAIN, `origin/${DEFAULT_BRANCH}`);
  const { designs, dir: designDir } = links;
  const prompt = f ? cloudFixPrompt({ key: t.key, repo: GH_REPO, pr: f.pr, branch: t.branch, fix: f, rules: cloudRules(ctx), text, desk: desk.commit, env: cloudEnvRow, needs, setup, relay, head: claim ? head.head : null, claim, lfs, usage: readUsageKey()?.installer ?? null, cause: causeLines(ctx, t) })
    : cloudPrompt({ key: t.key, repo: GH_REPO, base: DEFAULT_BRANCH, branch: t.branch, text, tests: E.isNone(tests) ? [] : tests, rules: cloudRules(ctx), review: cloudReview(ctx),
      desk: desk.commit, env: cloudEnvRow, needs, setup, shots, handoff: handedOn, lfs, designs, designDir, usage: readUsageKey()?.installer ?? null });
  const mode = cloudStartMode(rowOrUnset(() => E.configValue('cloud-auto-mode')));
  // Its route evidence, as the spawn loop records a start's (model-router-evidence.mjs): no init event of a
  // cloud session reaches this computer, so the model it ran on is unobserved.
  const launch = launchAttempt(STATE, t, { kind: f ? 'fix' : handoff ? 'resumed' : 'fresh', path: 'cloud', configured: '', drawn: '', effective: UNOBSERVED });
  const s = startCloud(prompt, { name, env, cwd: MAIN, mode, environment: cloudEnvRow.ids });
  launch.end(s.error ? 'spawn_refused' : 'spawned', { pick, session: s.error ? null : s.session });
  if (s.error) {
    q('set', t.key, `cloud=${t.cloud ? JSON.stringify(t.cloud) : 'null'}`);
    // The CLI refused the repo's environment: never started without it. This ticket runs here, and so does
    // every other this pass would start in the cloud.
    if (s.environmentRefused) {
      ctx.cloudEnvRefused = `claude --cloud refused --environment ${cloudEnvRow.id} (${s.error})`;
      notInCloud(ctx.cloudEnvRefused, runningBack(t, running));
      return;
    }
    // The CLI refused the Auto permission mode (startCloud's `modeRefused`): never started without it, since
    // that session would open in Accept edits and wait on its first prompt (DS-1220). It runs here as an
    // environment refusal does: a first session waits here, a handoff goes back as it was (its
    // handoff_stage and screenshot fields kept) pinned here, so a local worker starts it at that stage
    // (start-local.mjs spawnHandoff), never from Stage 0. So does every other this pass would start in the
    // cloud (ctx.cloudModeRefused, read below and by pass.mjs cloudGap).
    if (s.modeRefused) {
      ctx.cloudModeRefused = { why: s.error, fix: null };
      notInCloud(`${s.error}, and a session without it would open in Accept edits`, runningBack(t, running));
      return;
    }
    const why = cloudStartPark(s, { who, login, checkout: MAIN });
    // An environment outage (pass/env-outage.mjs): not parked as a question, but put back as it was, so
    // it starts again, a handoff from its stage, once a probe start succeeds.
    if (ctx.envOutage(t.key, { said: s.error, stage: handoff ? String(t.handoff_stage ?? '') || null : null })) { q('set', t.key, ...runningBack(t, running)); return; }
    park(why);
    return;
  }
  // Only once the new writer runs, so a start that failed or was refused keeps the head the session it
  // replaces was given up at for the next try. `t.cloud` is still that session's here, and the write
  // below records the new one without it.
  if (f) lateCloudPush(t, head.head, { strip: false, writer: { kind: 'cloud', session: s.session, pr: f.pr, started, ...(claim ? { claim } : {}) } });
  // config_dir is kept so the retry follow-up (advanceCloud) reaches the session on the same login.
  // `desk` is the release its brief brings it to, which a later fix try sent to it and its PR's
  // desk-commit line are compared with. `shots` is the ref a first session's prompt told it to push its
  // screenshots to, which advanceCloud fetches (a fix try's prompt names none), and `env` the environment
  // it was told to check it runs in, which a stall report names.
  q('set', t.key, `cloud=${JSON.stringify({ session: s.session, url: s.url, name, started, desk: desk.commit, ...onPr, login: { name: login.name, email, config_dir: login.configDir ?? null },
    ...(cloudEnvRow ? { env: cloudEnvRow.name } : {}), ...(!f && cloudEnvRow && needs?.browser ? { shots } : {}) })}`, ...fixStarted(t));
  if (!t.spawned_at) q('set', t.key, `spawned_at=${started}`);
  refreshDelivered(ctx, t, refreshed);
  const what = f ? ` (${tryLabel(f)} on PR #${f.pr}, ${t.cloud?.local_pr ? 'from its pushed branch' : 'its own session gone'}${deskMoved(t.cloud?.desk, desk.commit)}${relayLabel(relay)})`
    : handoff ? ` (its handoff, from its pushed branch ${t.branch})` : '';
  report.spawned.push(`${t.key} in a cloud session on ${who}: ${s.url}${what}${refreshed.line}`);
  ctx.cloudSpawned += 1;
  runningKeys.add(t.key);
  cloudKeys.add(t.key);
  if (reviewOnlyTry(t)) reviewKeys.add(t.key);
  actedOn(t);
}

// The record of fix try `f` out to a cloud session (`cloud.fix`), sent at `at`: advanceCloud reads its PR
// for a head past `head`, the PR's head read just before the send (cloudFixHead), so only a push after
// it counts as the session's.
function cloudFixOut(f, at, head) {
  return { try: f.try ?? null, of: f.of ?? null, kind: f.kind, pr: f.pr, head, sent_at: at };
}

// The shared-cause section ticket `t`'s fix try carries, as a local worker's brief does (start-local.mjs
// writeBrief), [] with config §3b "Shared cause in a second repair" off.
const causeLines = (ctx, t) => (onUnlessOff(ctx.E.configValue(SHARED_CAUSE)) ? sharedCauseBrief(t) : []);

// Whether ticket `t`'s PR branch has an abandoned session still on watch (lateCloudPush), so whoever
// writes it now must lease and claim its pushes (cloud-worker.mjs cloudFixMsg `lease`).
function guardedBranch(ctx, t) {
  const { state: STATE } = ctx;
  try { return [...readEnded(STATE).values()].some((e) => e.key === t.key && e.writer && !e.pushed_at && !e.error); } catch { return true; }
}

// What a fix try sent to ticket `t`'s cloud session at `at` relays (cloud-worker.mjs relayFor): the answers in
// its briefing and the batch notes on it, since `relayed`, what earlier sends carried (null: everything).
// A file that cannot be read relays nothing from it.
function cloudRelay(ctx, t, relayed, at) {
  const { state: STATE } = ctx;
  const read = (p) => { try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return ''; } };
  return relayFor({ brief: read(join(STATE, 'briefings', `${t.key}.md`)), notesTxt: read(join(STATE, 'batch-notes.md')), key: t.key, relayed, now: at });
}
// ", with N answers and M notes recorded since", for the report, or ''.
const relayLabel = (r) => {
  const parts = [r?.answers?.length && `${r.answers.length} answer(s)`, r?.notes?.length && `${r.notes.length} note(s)`].filter(Boolean);
  return parts.length ? `, with ${parts.join(' and ')} recorded for it` : '';
};

// ", its desk moved from release A to B" for the report, or '' where the session before was on B too or
// its release was not recorded.
const deskMoved = (was, now) => (was && was !== now ? `, its desk moved from release ${was.slice(0, 12)} to ${now.slice(0, 12)}` : ''); // cut-ok: a sha

// The head now of the PR ticket `t`'s fix try is on, read fresh before the try goes out to a cloud session:
// -> { head } or { why }. Neither the try's own head (drafted when its findings were read) nor a later read
// can stand in for it: a push between the two would be taken for the session's, or missed.
export function cloudFixHead(ctx, t) {
  const { shOut, GH_REPO, UNREADS } = ctx;
  const pr = t.fix.pr;
  const got = shOut('gh', ['pr', 'view', String(pr), '--repo', GH_REPO, '--json', 'headRefOid'], { fresh: true });
  let head = null;
  try { head = got.ok ? JSON.parse(got.out)?.headRefOid ?? null : null; } catch { head = null; }
  if (head) { UNREADS.got({ key: t.key, pr }); return { head }; }
  const why = got.ok ? 'no head in its reply' : (got.out.split('\n').pop() || 'gh failed');
  UNREADS.note({ key: t.key, pr, type: 'pr-next' }, why);
  return { why };
}

// Records ticket `t`'s cloud session abandoned (`cloud.abandoned_at`, and `why` as `send_error` where a
// send failed), with no fix try out to it, and hands it to the repo's finished-session list, where
// needs-you asks the person to archive it: nothing here can end a cloud session (queue.mjs stopCloud).
// `sets` go in the same write. `head`, given where the session was sent a fix try first (its window
// passed, or the send failed), is its PR's head as it was given up on (`abandoned_head`), which a new
// writer's start reads it against (lateCloudPush), and marks it `abandoned_after_send`, which lets a
// conflict try start elsewhere without the archive (pass/shared.mjs cloudArchiveWait).
//   -> what was done, for the report
export function abandonCloud(ctx, t, why, sets = [], head = null) {
  const { q } = ctx;
  const c = t.cloud ?? {};
  const at = new Date().toISOString();
  const { fix: _f, ...rest } = c;
  const cloud = { ...rest, abandoned_at: at, ...(why ? { send_error: why } : {}), ...(head ? { abandoned_head: head, abandoned_after_send: true } : {}) };
  q('set', t.key, `cloud=${JSON.stringify(cloud)}`, ...sets);
  t.cloud = cloud;
  return listForArchive(ctx, t, at);
}

// Puts ticket `t`'s abandoned cloud session on the repo's finished-session list, where needs-you asks the
// person to archive it (cloud-worker.mjs handOver, which keeps each session once). Run on every pass a fix
// try waits on that session, so a hand-over that failed is tried again: the wait clears only once the
// person archives it from that list. -> what was done, for the report
export function listForArchive(ctx, t, at = new Date().toISOString()) {
  const { state: STATE } = ctx;
  const c = t.cloud ?? {};
  const where = c.url ?? c.session ?? '(its session URL was not recorded)';
  if (!c.session || !c.url) return `its cloud session ${where} is recorded abandoned`;
  try {
    if (!readPending(STATE).some((d) => d.session === c.session)) handOver(STATE, [{ key: t.key, session: c.session, name: c.name ?? null, url: c.url, at }]);
    return `its cloud session ${where} is recorded abandoned, and needs-you asks you to archive it`;
  } catch (e) {
    return `its cloud session ${where} is recorded abandoned, but could not be put on needs-you's archive list (${e.message}); the next pass tries again`;
  }
}

// A fix try on a cloud PR sent to the ticket's own session (cloudFixRoute 'send'): the try is recorded
// running in the cloud, out to that session (`cloud.fix`), and advanceCloud reads its PR for the push.
// A send that says the session has ended (cloud-worker.mjs cloudSendEnded), or that keeps failing past a
// sent try's window, records the session abandoned, and the ticket stays queued, so the next pass routes
// the try to a new cloud session, or to a local worker as placement says. Any other failed send leaves
// the try queued for the next pass to send again.
export function sendCloudFix(ctx, t) {
  const { dry: DRY, state: STATE, q, report, sayWait, recordRunning, keepMergedPr, cloudEnv, cloudOn, cloudLoginPast, cloudEtaOf, fixStarted, runningKeys, cloudKeys, actedOn } = ctx;
  const c = t.cloud ?? {};
  const f = t.fix;
  const where = c.url ?? c.session;
  if (DRY) { report.spawned.push(`${t.key} (dry run: its ${tryLabel(f)} on PR #${f.pr} not sent to cloud session ${where})`); return; }
  // A session on a login at its limit, while new work runs on another, is sent nothing until that login's
  // reset: the try stays queued for its own session, never handed to a writer on another Claude login,
  // which would carry the work around the limit.
  const past = cloudLoginPast(c);
  if (past) {
    sayWait('usage-reset', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} was not sent to its cloud session ${where}, since its ${past}. It stays queued for that session until the limit lifts`);
    return;
  }
  // A session behind the installed release is brought to it by this send (cloudFixMsg `desk`). With no
  // release it can be brought to, nothing is sent: it may be live, so no local writer takes its PR either.
  const desk = deskTarget(readInstalled());
  if (desk.why) {
    sayWait('step', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} was not sent to its cloud session ${where}, since ${desk.why}. It stays queued; the next pass tries again`);
    return;
  }
  if (claudeHold()) {
    sayWait('step', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} waits for its cloud session's adapter to be qualified (${claudeHold()}); its existing session is kept`);
    return;
  }
  const behind = c.desk !== desk.commit;
  // Recorded running before the send, which cannot be taken back: a refused write sends nothing. What
  // the session's first round left (a scrub, an unfinished PR's follow-ups, a retry) does not carry over.
  const head = cloudFixHead(ctx, t);
  if (!head.head) {
    sayWait('rerun', `${t.key}: its ${tryLabel(f)} was not sent to cloud session ${where}, since PR #${f.pr}'s head could not be read (${head.why}), and a push is told from it. It stays queued; the next pass tries again`);
    return;
  }
  const at = new Date().toISOString();
  // Where an abandoned session on this PR is still watched (lateCloudPush), the session claims its pushes
  // naming its own id (writerId), kept on its record from the first send that names one, so its claims
  // are told from a session given up on (abandonedPushed), and are no writer's once it is given up on too.
  const claim = guardedBranch(ctx, t) ? (c.claim ??= writerId()) : null;
  const { scrubbed: _s, unfinished: _u, retried_at: _r, send_failed_at: _sf, send_error: _se, ...round } = c;
  // What was recorded for the ticket and not yet sent goes with the try, and is recorded with it; a send that
  // fails puts `cloud` back as it was, so what it carried goes again on the next.
  const relay = cloudRelay(ctx, t, c.relayed ?? null, at);
  if (!recordRunning(t.key, ['stage=cloud', `cloud=${JSON.stringify({ ...round, desk: desk.commit, fix: cloudFixOut(f, at, head.head), relayed: relay.relayed })}`, 'session_id=null', 'port=null', 'result=null', ...keepMergedPr(t), 'spawn_failed=null'],
    `its ${tryLabel(f)} was not sent to cloud session ${where}`)) return;
  const launch = launchAttempt(STATE, t, { kind: 'fix', path: 'cloud', configured: '', drawn: '', effective: UNOBSERVED });
  // There, the session is told again to lease against the head read now and claim its pushes, so a later
  // try's push is not taken for that one's.
  const sent = sendCloud(c.session, cloudFixMsg({ pr: f.pr, branch: t.branch, fix: f, rules: cloudRules(ctx), relay, lease: claim ? head.head : null, claim, desk: behind ? desk.commit : null, cause: causeLines(ctx, t) }), { env: cloudEnv(c) });
  launch.end(sent.error ? 'spawn_refused' : 'spawned', { session: sent.error ? null : c.session });
  if (sent.error) {
    // Back to queued as it was, its try unstarted.
    const back = ['state=triaged', `stage=${t.stage ?? 'null'}`, `result=${t.result ? JSON.stringify(t.result) : 'null'}`];
    // Only a send that says the session is gone, or one failing past the window a sent try is given
    // (cloudFixWait) from the first failure, counts the session abandoned. Any other failure (no answer
    // in time, a CLI that did not run) may have reached a live session, which would then race a new
    // writer: the try stays queued, unsent, and the next pass sends it again.
    const first = c.send_failed_at ?? at;
    const given = cloudFixWait(cloudEtaOf(t));
    const failing = Date.now() - Date.parse(first);
    if (!cloudSendEnded(sent.error) && !(failing > given)) {
      q('set', t.key, ...back, `cloud=${JSON.stringify({ ...c, send_failed_at: first, send_error: sent.error })}`);
      t.cloud = { ...c, send_failed_at: first, send_error: sent.error };
      sayWait('rerun', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} could not be sent to its cloud session ${where}${cloudOn(c)} (${sent.error}), which does not say the session has ended. It stays queued and is sent again next pass; ` +
        `sends failing for ${wallTime(given)} from the first (${first}) count the session gone`);
      return;
    }
    const why = cloudSendEnded(sent.error) ? sent.error : `${sent.error}; sends have failed for ${wallTime(failing)}, past the ${wallTime(given)} a sent fix is given`;
    const done = abandonCloud(ctx, t, why, back, head.head);
    sayWait('rerun', `${t.key}: its ${tryLabel(f)} on PR #${f.pr} could not be sent to its cloud session${cloudOn(c)} (${why}): ${done}. The next pass starts the try in a new cloud session, or a local worker where placement says local`);
    return;
  }
  if (fixStarted(t).length) q('set', t.key, ...fixStarted(t));
  // A conflict try is sent to its live session even as a resume or handoff (cloudFixRoute): the session
  // is its writer now, so the local round it would have resumed is not started after it.
  const local = [...(toResume(t) ? ['resume=null'] : []), ...(toHandoff(t) ? ['handoff=null'] : [])];
  if (local.length) q('set', t.key, ...local);
  report.spawned.push(`${t.key}: ${tryLabel(f)} on PR #${f.pr} sent to its cloud session ${where}${cloudOn(c)}${deskMoved(c.desk, desk.commit)}${relayLabel(relay)}`);
  runningKeys.add(t.key);
  cloudKeys.add(t.key);
  actedOn(t);
}
