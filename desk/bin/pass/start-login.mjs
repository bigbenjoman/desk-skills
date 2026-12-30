// The login a worker starts on and the preflight that proves it can run: pass.mjs calls these before
// every start. Each takes the pass context (pass/ctx.mjs) first, and reads from it the pass's logins:
//   inherits       no subscriptions file and the repo follows the default: workers take the pass's login
//   ownLogin       the pass's own login; `repoSub` the repo's subscription (desk-env thisRepoSubscription)
//   repoGo         for a repo that codes on an OpenCode Go subscription, its start gate (go-usage.mjs goStartGate),
//                  and `goStanding(go, check)` how it stands by OpenCode's `check` (worker-endpoint.mjs
//                  subscriptionStanding), or null
//   subs           the subscriptions file as read, so a start line names its subscription (subTitle)
//   health         this pass's health check (health.mjs); `checkLogin(login)` a login's sign-in state
//   personStall    reports a stall the person must clear
//   loginChecks    each Claude login's check, by its folder, once a pass; `noLoginWhy` the stall said for the repo's
// and, for the preflight, `shOut`, `bin`, `main` and `models` (§3b Worker models), and for a limit it
// meets, `logPreflight`, `onRepoLogin`, `probeOnce`, `loginReading` (a login's newest usage reading),
// `usageHold` and `usageStop`.
import { nativeModel, routeMoved, startRefusal, vendorRoute, HOLD } from '../worker-policy.mjs';
import { repoSlug } from '../desk-env.mjs';
import { refusedIn } from '../health.mjs';
import { loginStop, slowHold, slowWhy } from '../codex-holds.mjs';
import { codexReading } from '../codex-usage.mjs';
import { GO, KIND_LABEL, aKind, accountOf, goModelCommand, loginUnusable, numbered, signInCommand, subTitle } from '../logins.mjs';
import { VERCEL_TOKEN_PASS, isEndpointKind, servesModel } from '../endpoint-subscriptions.mjs';
import { subVendor, vendorKind } from '../machine.mjs';
import { limitName } from '../usage-limit.mjs';
import { modelCap, rememberModelLimit, safeWorkerModel, workerModel } from '../worker-model.mjs';
import { turnBack } from './ctx.mjs';
import { everyCheckFailed } from './env-outage.mjs';
import { after, startCall } from './start-lane.mjs';
import { withReading } from './hold-reading.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The variables a spawn on the login in `dir` takes.
export const loginVars = (ctx, dir) => (dir === ctx.ownLogin.configDir ? {} : { AUTOPILOT_LOGIN_DIR: dir ?? '' });
// A start line's name for the Claude login it runs on, by number and plan (` on #1 Claude Ultra`), or
// nothing where the subscriptions file does not list it.
export function onSubscription(ctx, login) {
  const s = ctx.subs && login ? numbered(ctx.subs).find((x) => x.tool === 'claude' && x.dir === login.dir) : null;
  return s ? ` on ${subTitle(s)}` : '';
}
// The login a new session starts on, the repo's subscription, as { login, email, vars, row, line }: its
// account where known, the variables its spawn takes, its queue field and its report text. Null, with the stall said once, when
// the subscription names no login here, or one set off, or its login is signed out: nothing falls back
// to another, and never to a second Claude login.
// A login that could not be checked goes on to its preflight, which says what is wrong with it.
// A cloud session starts on it too.
export function repoLogin(ctx) {
  if (ctx.inherits) return { login: ctx.ownLogin, email: ctx.ownLogin.account ?? null, vars: {}, row: 'login=null', line: '' };
  const sub = ctx.repoSub;
  if (sub.go) return goPick(ctx);
  if (sub.codex) return codexPick(ctx);
  const login = sub.login;
  if (!login && sub.off) {
    const slug = repoSlug();
    noLogin(ctx, `${slug}: ${sub.from} names ${sub.email}, which is off (claude ${sub.off.name}), so nothing new starts for ${slug}; it never falls back to another. ${sub.fix === 'the row' ? `Move ${slug} to another subscription with desk-env subscription set <slug> <default|email>` : `Change ${sub.fix}`}, or set ${sub.off.name} unused (desk-env logins set claude ${sub.off.name} unused)`, { onPurpose: true });
    return null;
  }
  if (!login) {
    noLogin(ctx, `${sub.from} names ${sub.email}, which is not one of this computer's subscriptions, so nothing new starts for this repo; it never falls back to another. Sign that account in and add it in desk-q view 6 (Usage), or change ${sub.fix}`);
    return null;
  }
  const gate = loginGate(ctx, login);
  const email = sub.email ?? gate.email;
  if (gate.why) {
    noLogin(ctx, `this repo's subscription${email ? ` ${email}` : ''} (login ${login.name}, ${login.folder}) ${gate.is}, so nothing new starts for this repo; it never falls back to another${gate.fix}`);
    return null;
  }
  return claudePick(ctx, login, email);
}
const claudePick = (ctx, login, email) => ({ login, email, vars: loginVars(ctx, login.configDir), row: `login=${JSON.stringify({ name: login.name, config_dir: login.configDir, email })}`, line: ` login=${login.name}${onSubscription(ctx, login)}` });
// A repo that codes on an endpoint subscription (`ctx.repoGo`, go-usage.mjs goStartGate), OpenCode Go
// or any other kind in endpoint-subscriptions.mjs's table: its new sessions run claude on that kind's
// endpoint with that subscription's model and key file (spawn-worker.sh AUTOPILOT_GO_KEY, which carries
// any kind's key), keeping the pass's own login for everything else. Its row records the subscription,
// so a resume stays on it whatever the coding default becomes. At a limit of its own, new work waits
// for it; with its key refused or missing, the person is told. Neither moves the work, but for a repo
// pinned to Token Pass with its credit used up (movedPick; `ctx.pinStays` is why what waits does).
function goPick(ctx, gate = ctx.repoGo) {
  const { sub, why, kind } = gate;
  const label = subTitle(sub);
  const slug = repoSlug();
  const tool = sub.tool ?? GO;
  if (!servesModel(tool, sub.model)) {
    noLogin(ctx, `${slug} codes on ${label}, which codes with ${sub.model ? `${sub.model}, not ${aKind(tool)} model` : 'no model yet'}, so nothing new starts for ${slug}; it never moves to another subscription. Choose one: ${goModelCommand(sub.n)}`);
    return null;
  }
  if (kind === 'limit') {
    subscriptionWait(ctx, `new work waits for ${label}, which is ${why}; ${waitsOn(ctx, {})}`, goHold(gate));
    return null;
  }
  if (why) {
    noLogin(ctx, `${slug} codes on ${label}, which has ${why}, so nothing new starts for ${slug}; it never moves to another subscription. Put a working ${KIND_LABEL[tool] ?? tool} API key in ${sub.folder}, open to you only (chmod 600)`);
    return null;
  }
  const email = sub.account ?? null;
  const go = { n: sub.n, name: sub.name, key_file: sub.dir, model: sub.model, label };
  return { login: ctx.ownLogin, email, go, goCheck: gate.check, vars: { AUTOPILOT_MODEL: sub.model, AUTOPILOT_GO_KEY: sub.dir },
    row: `login=${JSON.stringify({ name: ctx.ownLogin.name, config_dir: ctx.ownLogin.configDir ?? null, email, go })}`, line: ` on ${label}` };
}
// A repo pinned to code on a Codex subscription: a fresh ticket's worker is `codex exec` on that
// subscription's login (spawn-worker.sh AUTOPILOT_CODEX_HOME, codex-worker.mjs), keeping the pass's own
// login for everything else. Set off or signed out, the person is told; at its limit, new work waits
// for its reset. None of them moves the work to another subscription.
// `moved`: the start is a Token Pass pin's (movedPick).
function codexPick(ctx, raw = ctx.repoSub.codex, moved = null) {
  const sub = (ctx.subs ? numbered(ctx.subs).find((x) => x.tool === 'codex' && x.dir === raw.dir) : null) ?? raw;
  const label = sub.n ? subTitle(sub) : `Codex ${sub.name}`;
  const slug = repoSlug();
  const never = 'it never moves to another subscription';
  if (sub.rule === 'off') {
    noLogin(ctx, `${slug} codes on ${label}, which is off, so nothing new starts for ${slug}; ${never}. Set it unused (desk-env logins set codex ${sub.name} unused), or move ${slug} to another subscription`, { onPurpose: true });
    return null;
  }
  const stop = codexStop(ctx, sub);
  if (stop) {
    if (stop.kind === 'signed-out') noLogin(ctx, `${slug} codes on ${label}, which ${stop.is}, so nothing new starts for ${slug}; ${never}. Sign it in, in another terminal: ${signInCommand(sub)}`);
    else if (stop.kind === 'limit') subscriptionWait(ctx, `new work waits for ${label}, which ${stop.is}; ${waitsOn(ctx, { moved })}`, codexHold(sub, stop.reading));
    else subscriptionWait(ctx, `new work waits: ${label} ${stop.is}; ${waitsOn(ctx, { moved })}`);
    return null;
  }
  const model = (ctx.nativeModel ?? nativeModel)(sub.dir);
  if (!model) { noLogin(ctx, `${slug}: ${HOLD}`); return null; }
  return codexStart(ctx, sub, label, model);
}
// What keeps Codex subscription `sub` from a start now, `is` in words that follow its label.
//   -> { kind: 'signed-out' | 'limit' | 'slow', is, reading (a limit's) } | null
function codexStop(ctx, sub) {
  if (ctx.checkLogin(sub)?.state === 'signed out') return { kind: 'signed-out', is: 'is signed out' };
  const reading = (ctx.codexReading ?? codexReading)(sub);
  if (reading.until && reading.until * 1000 > Date.now()) return { kind: 'limit', is: `is at its usage limit until ${new Date(reading.until * 1000).toISOString()}`, reading };
  const held = slowHold(sub.dir);
  return held ? { kind: 'slow', is: slowWhy(held) } : null;
}
// The pick that starts a session on Codex subscription `sub`, whose login codes with `model`. No Claude model:
// codex-worker.mjs sets Codex's own, so a drawn endpoint model never reaches it. Its subscription's stable name goes on the
// attempt's start record (AUTOPILOT_CODEX_SUB).
function codexStart(ctx, sub, label, model) {
  const codex = { n: sub.n ?? null, name: sub.name, folder: sub.dir, label };
  return { login: ctx.ownLogin, email: accountOf(sub), codex, vars: { AUTOPILOT_MODEL: model, AUTOPILOT_CODEX_HOME: sub.dir, AUTOPILOT_CODEX_SUB: sub.name },
    row: `login=${JSON.stringify({ name: ctx.ownLogin.name, config_dir: ctx.ownLogin.configDir ?? null, email: accountOf(sub), codex })}`, line: ` on ${label} (codex exec)` };
}
// The pick that starts a review repair on Codex for the model router (pass/router-trial-run.mjs), in a repo that codes on
// Claude: this computer's Codex subscription, where config §3 allows it and its login codes with `model`. What keeps it from
// a start is only said, as the repair then starts another way: it holds up no other work.   -> { pick } | { why }
export function routerCodexPick(ctx, model) {
  const sub = (ctx.vendorRoute ?? vendorRoute)('codex')?.codex;
  if (!sub) return { why: 'no Codex subscription here may code for this repo (config §3 codex-review)' };
  const label = subTitle(sub), own = (ctx.nativeModel ?? nativeModel)(sub.dir), pick = codexStart(ctx, sub, label, model);
  if (own !== model) return { why: `${label} codes with ${own ?? 'no model desk can verify'}, not ${model}` };
  if (loginStop(sub.dir)?.kind === 'mismatch') return { why: `${label} is blocked until a person clears it, as a call on it reported another model or provider` };
  const stop = codexStop(ctx, sub);
  if (stop) return { why: `${label} ${stop.is}` };
  const pool = poolWhy(ctx, pick);
  return pool ? { why: pool } : { pick };
}
// New coding work while the repo's Claude subscription is at its usage limit and the fallback order
// (pass/limit-chain.mjs) names a vendor usable now: always null, as an exhausted quota never supplies an
// alternate route (worker-policy.mjs), whichever vendor, Codex or an endpoint provider, the order names.
export function chainPick() {
  return null;
}
// New coding work of a repo pinned to Token Pass, its credit used up, on the vendor the order moved it to
// (`moved`, pass/limit-chain-run.mjs chainAfter): that vendor's own pick, its start line naming what it
// left and when that resets, which `moved` on the pick keeps for a wait of its own.
export function movedPick(ctx, moved) {
  const pick = moved.vendor === 'codex' ? codexPick(ctx, moved.sub, moved.from) : goPick(ctx, moved.gate);
  return pick && { ...pick, moved: moved.from, line: `${pick.line} (moved from ${moved.from})` };
}
// A later session of ticket `key`, which started on another subscription than its repo codes on now
// (pass/limit-chain-run.mjs laterStart): that subscription's own pick by its start gate, whatever the coding
// default or a Token Pass pin's credit is now. While it refuses a start, that ticket alone waits, with the reason.
export function recordedPick(ctx, gate, key) {
  if (gate.login) return recordedLogin(ctx, gate, key);
  const label = gate.label ?? subTitle(gate.sub);
  if (gate.kind === 'limit') { recordedWait(ctx, key, `waits for ${label}, which is ${gate.why}`, goHold(gate)); return null; }
  if (gate.why) return recordedRefused(ctx, key, label, gate);
  const pick = goPick(ctx, gate);
  return pick && whereStarted(pick, key);
}
const whereStarted = (pick, key) => ({ ...pick, recorded: key, line: `${pick.line} (where its ticket started)` });
// The same on a Claude login, by its gate (loginGate).
function recordedLogin(ctx, { login, label, why, email }, key) {
  if (why) return recordedRefused(ctx, key, label, { why: `${label} ${why}`, kind: 'start' });
  return whereStarted(claudePick(ctx, login, email), key);
}
// Whether Claude login `login`, the repo's or one a ticket started on, takes a new session. Its sign-in is
// checked once a pass.
//   -> { why: what keeps it from a start, `is` then `fix`, or null, is, fix: '' where there is none, email: the
//        account it is on, where known }
export function loginGate(ctx, login) {
  ctx.loginChecks ??= new Map();
  if (!ctx.loginChecks.has(login.dir)) ctx.loginChecks.set(login.dir, ctx.checkLogin(login));
  const check = ctx.loginChecks.get(login.dir), no = loginUnusable(login, check);
  const email = login.account ?? check.email ?? null;
  const signIn = (how) => `. Sign it ${how}, in another terminal: ${signInCommand(login)}`;
  const refused = no ? null : refusedOf(ctx, login);
  const [is, fix] = no?.kind === 'signed out' ? ['is signed out', signIn('in')]
    : no ? [`is signed in to ${no.live} instead`, signIn(`back in to ${login.account}`)]
      : refused ? [`failed its health check, ${refused}`, ''] : [null, ''];
  return { why: is && is + fix, is, fix, email };
}
// A later session its recorded subscription `label` refuses until a person puts that right.   -> null
function recordedRefused(ctx, key, label, { why: is, kind }) {
  const why = `its next session runs on ${label}, where it started, which ${kind === 'start' ? 'cannot start it' : 'refuses its key'}: ${is}`;
  turnBack(ctx, key, `no login could start a new session: ${why}`);
  ctx.personStall(`${key}: ${why}; it waits until that is put right`);
  return null;
}
// Whether the start of `key` whose output is `out` was refused by the start check while the repo's coding
// subscription is no longer the one this pass read as it began: said, and `key` waits for the next pass, which
// starts it on the new one. The caller leaves it as it was, nothing failed, parked or spent.
export function defaultMoved(ctx, key, out) {
  const refused = startRefusal(out);
  if (!refused?.startsWith(HOLD) || !routeMoved(ctx.repoSub)) return false;
  const why = `the subscription this repo codes on changed after this pass planned its start (${refused})`;
  turnBack(ctx, key, why);
  ctx.sayWait('rerun', `${key}: ${why}; it stays ready, and the next pass starts it on the new one`);
  return true;
}
// The wait of a later session at its recorded provider's limit (`hold`, goHold's), a hold set on purpose for
// its ticket alone.   -> its line
function recordedWait(ctx, key, why, hold) {
  const line = `${repoSlug()}: ${key}'s next session ${why}; its ticket started there and finishes there`;
  turnBack(ctx, key, `the usage limit was met this pass: its next session ${why}`);
  ctx.heldBy(key, (ctx.loginHeld ??= line));
  recordHold(ctx, hold);
  ctx.sayWait('usage-reset', line);
  return line;
}
// A start on pick `p` that its own subscription's limit (`hold`) holds: `why` follows "waits".  -> the wait's line
const pickWait = (ctx, p, why, hold) => (p.recorded ? recordedWait(ctx, p.recorded, `waits${why}`, hold) : subscriptionWait(ctx, `new work waits${why}; ${waitsOn(ctx, p)}`, hold));
// What new work waiting on pick `p`'s own limit does next.
const waitsOn = (ctx, p) => (p.moved ? `it moved there from ${p.moved}, and the next pass tries the fallback order again` : ctx.pinStays ?? 'it never moves to another subscription');
// New work that waits for its subscription's reset (an OpenCode Go or Codex one), or for a hold on a Codex
// login after slow starts to lift (no `hold`), said once a pass as a wait, not a stall. Either is a hold
// set on purpose (`ctx.loginHeld`, below), and `hold` (goHold's, codexHold's) is the usage limit waited
// for. The pass's decision record reads which it was (`ctx.subscriptionHolds`, `ctx.slowStartWait`).
//   -> the wait's line
function subscriptionWait(ctx, why, hold = null) {
  if (!ctx.noLoginWhy) {
    ctx.noLoginWhy = `${repoSlug()}: ${why}`;
    ctx.loginHeld = ctx.noLoginWhy;
    if (hold) recordHold(ctx, hold);
    else ctx.slowStartWait = true;
    ctx.sayWait(hold ? 'usage-reset' : 'timer', `${ctx.noLoginWhy}. Resumes carry on where they started`);
  }
  return ctx.noLoginWhy;
}
// The limits this pass met that hold a start and are not the batch's own usage hold (`ctx.usageHold`), the
// first on each subscription, for its decision record alone (pass/soonest-limit.mjs picks the one it names).
function recordHold(ctx, hold) {
  const on = (h) => `${h.vendor ?? 'claude'} ${h.login?.name}`;
  ctx.subscriptionHolds ??= [];
  if (!ctx.subscriptionHolds.some((h) => on(h) === on(hold))) ctx.subscriptionHolds.push({ ...hold, seen: Date.now() });
}
// The hold of an endpoint or Codex subscription at its limit, in the shape pass/hold-reading.mjs holdUsage
// reads: a Go one from how it stood when read (go-usage.mjs goStanding), a Token Pass one from its credit's
// reset, a monthly limit with no reading, a Codex one from codexReading's answer (a refused preflight's is
// read then).
function goHold({ sub, window = null, resetsAt = null, claude = null }) {
  const vendor = subVendor(sub);
  return { vendor, login: sub, type: window ?? (vendor === VERCEL_TOKEN_PASS.kind ? 'monthly' : null), resetsAt, reading: claude };
}
// Why a session on endpoint subscription `go` cannot resume now by its provider's `check`, that subscription
// at a limit of its own, recorded as a hold; or null, as for a refused or missing key, which is no hold.
// A Token Pass one's check says its limit itself (worker-endpoint.mjs endpointResumeWhy).
export function goResumeHeld(ctx, go, check = null) {
  if (['refused', 'missing'].includes(check?.state)) return null;
  if (check?.state === 'limit') { recordHold(ctx, goHold({ sub: go, resetsAt: check.resetsAt })); return `${go.label} is ${check.why}`; }
  const now = ctx.goStanding?.(go, check);
  if (!now?.why) return null;
  recordHold(ctx, goHold({ ...now, sub: go }));
  return now.why;
}
// The hold of Go subscription `go` whose own preflight was refused: OpenCode names no window, so it carries
// the repo's subscription's last reading this pass (goWaitWhy's), or none where `go` is another.
const goRefused = (ctx, go) => goHold({ ...(ctx.repoGo?.sub?.dir === go.key_file ? ctx.repoGo : {}), sub: go });
const codexHold = (sub, { until, claude }) => ({ vendor: 'codex', login: sub, type: null, resetsAt: until ?? null, reading: claude ?? null });
// A blind audit or shadow review reviews on its own fixed model, so on a repo that codes on an OpenCode
// Go or Codex subscription it starts on the pass's own login, as everything but that repo's coding does,
// never on the subscription's model and key or its Codex login. `reviewPick` is its first pick;
// `reviewOf` reads a pick limitPreflight moved it to, and `reviewVars` the variables its preflight takes,
// the same way. A Codex worker only edits files, so work that commits and pushes (a base fix try, a fix
// try, a round resumed at a later stage) takes the pass's own login on a Codex repo: `taskPick`.
const ownPick = (ctx) => ({ login: ctx.ownLogin, email: ctx.ownLogin.account ?? null, vars: {}, row: 'login=null', line: '' });
export const reviewPick = (ctx) => (ctx.repoSub?.go || ctx.repoSub?.codex ? ownPick(ctx) : repoLogin(ctx));
export const reviewOf = (ctx, pick) => (pick?.go || pick?.codex ? ownPick(ctx) : pick);
export const reviewVars = (vars) => (vars?.AUTOPILOT_GO_KEY || vars?.AUTOPILOT_CODEX_HOME ? {} : vars);
export const taskPick = (ctx) => repoLogin(ctx);
// The Claude login taskPick starts such work on now, read without checking it (no health or sign-in
// read, no stall said): the pass's own on a Codex repo, else the repo's Claude login (REPO_LOGIN, the
// pass's own where the repo inherits it), null where the repo codes on Go or its Claude default is off.
export const taskLogin = (ctx) => (ctx.repoSub?.codex ? ctx.ownLogin : ctx.REPO_LOGIN) ?? null;
// Starts, retries and later stages use the configured route. A legacy Fable try cannot start.
export const startPick = (ctx, { fable = false } = {}) => fable ? null : repoLogin(ctx);
// The login a session started from an interrupted Codex build's checkpoint runs on (checkpoint.mjs). A
// Codex worker starts only a build from Stage 0, so on a Codex repo it is the pass's own login, and only
// where the owner's approval names that login; any other pick is refused at the start.
export const checkpointPick = (ctx, checkpoint) => (ctx.repoSub?.codex && checkpoint?.approved?.to && checkpoint.approved.to === ctx.ownLogin.name ? ownPick(ctx) : repoLogin(ctx));
// The login a local start runs on once resumeRound has said at which stage it starts: a round asked for
// as a later stage (startPick `later`) on a Codex repo took the pass's own login, and one sent back to
// Stage 0 (`stage` null: its worktree not kept, or its resume file refused) is a fresh build, which is
// the Codex subscription's, never Claude's, so it is picked from the repo's subscription again (null,
// with its stall or wait said, while that login cannot start one). A fix try (`fixing`) keeps its own.
// A start the order moved off Token Pass (movedPick) is new work only: one that resumes at a later stage
// after all is the pinned subscription's. So is one picked where its ticket started (recordedPick) that
// starts over at Stage 0: it is new work again.
export function freshPick(ctx, pick, { stage, fixing = false }) {
  if ((pick?.moved && stage) || (pick?.recorded && !stage && !fixing)) return repoLogin(ctx);
  if (!ctx.repoSub?.codex || pick?.codex || stage || fixing) return pick;
  return repoLogin(ctx);
}
// Why no cloud session may start for this repo, or null: one that codes on an endpoint subscription of
// any kind (`repoGo`, go-usage.mjs goStartGate) or a Codex one (`repoSub.codex`), since a cloud session
// is claude on the pass's login, which would take the work off that subscription. Its cloud-eligible
// tickets run here instead, where they start there.   -> { why } | null
export function subscriptionCloudGap(repoSub, repoGo) {
  if (repoGo) return { why: `this repo codes on ${subTitle(repoGo.sub)}, and no cloud session runs on ${KIND_LABEL[repoGo.sub?.tool] ?? KIND_LABEL[GO]}` };
  const c = repoSub?.codex;
  return c ? { why: `this repo codes on ${c.n ? subTitle(c) : `Codex ${c.name}`}, and no cloud session runs on Codex` } : null;
}
// Why no new session can start for this repo, said once a pass as a stall for the person. `onPurpose`: the
// login was set off by the person (desk-env logins set), so the first reason also goes in `ctx.loginHeld`,
// which the pass records (its `login_held`) for the promised-flow checks to read as a hold set on purpose
// (promises.mjs spawnHeld). Signed out, signed in to another account, a failed health check, or a missing
// key or model is an accident: it records no hold.
export function noLogin(ctx, why, { onPurpose = false } = {}) {
  if (ctx.noLoginWhy) return;
  ctx.noLoginWhy = why;
  if (onPurpose) ctx.loginHeld = why;
  ctx.personStall(`${why}. Resumes carry on on their own logins`);
}
// Why a session cannot resume on its login, or null. A login that could not be checked goes on to its
// preflight, which says what is wrong with it.
export function signedOut(ctx, login) {
  const refused = refusedOf(ctx, login);
  if (refused) return `its login ${login.name} (${login.folder}) failed its health check, ${refused}, so its session was not resumed`;
  if ((ctx.inherits && login.dir === ctx.ownLogin.dir) || ctx.checkLogin(login).state !== 'signed out') return null;
  return `its login ${login.name} (${login.folder}) is signed out, so its session was not resumed. Sign it in, in another terminal: ${signInCommand(login)}`;
}
// Why this pass's health check found the API refusing a real call on `login`, or null. Its own health
// item names the login and its fix, pushed once.
export function refusedOf(ctx, login) { return refusedIn(ctx.health, login, ctx.ownLogin); }

// Prove the generated permissions behave before committing a worker to a ticket: `failure` is null on
// a pass, else what failed. §3b Worker models' finder and text models are proved too, on every
// preflight, so a value the CLI rejects stops the ticket before any worker of it runs. `cost` is the
// preflight call's { usd, turns }, each null when it reported none, and `skipped` when spawn-worker.sh
// made no call because a pass on the same fingerprint stands.
// `drawnFinder`, the finder-model lever's drawn alias, is proved on its own line beside the row's.
// `drawnOnly`: every failure was a model a lever drew (spawn-worker.sh's drawn-only line).
// `haikuFallback`: why checks the preflight lever ran on Haiku ran again on the worker's model, or null.
// For a start the spawn loop overlaps with others (start-lane.mjs), a promise of that.
export function preflight(ctx, key, wt, workerEnv, drawnFinder = null) {
  if (workerEnv.AUTOPILOT_CODEX_HOME || workerEnv.AUTOPILOT_GO_KEY) return preflightOnce(ctx, key, wt, workerEnv, drawnFinder);
  workerEnv.AUTOPILOT_MODEL = safeWorkerModel(workerEnv.AUTOPILOT_MODEL);
  const login = Object.hasOwn(workerEnv, 'AUTOPILOT_LOGIN_DIR') ? { dir: workerEnv.AUTOPILOT_LOGIN_DIR || join(homedir(), '.claude') } : ctx.ownLogin;
  const model = workerModel(workerEnv.AUTOPILOT_MODEL, ctx.modelLimits, login);
  if (!model) return { failure: 'Opus is at its weekly limit', limit: true,
    limitDetails: modelCap(workerEnv.AUTOPILOT_MODEL, ctx.modelLimits, login),
    cost: { usd: null, turns: null, skipped: true } };
  workerEnv.AUTOPILOT_MODEL = model;
  return after(preflightOnce(ctx, key, wt, workerEnv, drawnFinder), (pre) => {
    if (!pre.limitDetails) return pre;
    rememberModelLimit(ctx, pre.limitDetails, login);
    const next = workerModel(workerEnv.AUTOPILOT_MODEL, ctx.modelLimits, login);
    if (!next || next === workerEnv.AUTOPILOT_MODEL) return pre;
    workerEnv.AUTOPILOT_MODEL = next;
    return after(preflight(ctx, key, wt, workerEnv, drawnFinder), (retried) => ({ ...retried, cost: sumCosts(pre.cost, retried.cost) }));
  });
}
// What two preflights of one start cost together, as preflightCost gives each: a sum is null where either part is not known.
export function sumCosts(a, b) {
  const sum = (x, y) => (x == null || y == null ? null : x + y);
  return a.skipped ? b : b.skipped ? a : { usd: sum(a.usd, b.usd), turns: sum(a.turns, b.turns), skipped: false };
}

function preflightOnce(ctx, key, wt, workerEnv, drawnFinder) {
  const { models } = ctx;
  const env = { ...workerEnv, AUTOPILOT_FINDER_MODEL: models.finder ?? '', AUTOPILOT_FINDER_DRAWN: drawnFinder ?? '', AUTOPILOT_TEXT_MODEL: models.text ?? '' };
  return after(startCall(ctx, key, 'preflight', 'bash', [join(ctx.bin, 'spawn-worker.sh'), key, wt, 'preflight'], {
    cwd: ctx.main,
    env: { ...process.env, ...env, AUTOPILOT_PREFLIGHT: '1' },
  }), (ran) => preflightResult(ran.out));
}
// What a preflight's output `pre` says it cost: { usd, turns, skipped }.
export function preflightCost(pre) {
  const m = /\[preflight\] cost=(\S+) turns=(\S+)/.exec(pre);
  const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  return { usd: num(m?.[1]), turns: num(m?.[2]), skipped: /^\[preflight\] skipped/m.test(pre) };
}
function preflightResult(pre) {
  const cost = preflightCost(pre);
  // A failure after the checks fell back from Haiku says so, so the ticket's failure record keeps it.
  const failure = /\[preflight\] pass/.test(pre) ? null : `${pre.split('\n').filter((l) => /FAIL|!!|^\[preflight\] haiku-fallback:/.test(l)).join('\n') || pre.slice(-300)}\n${preflightNote(cost)}`;
  // A call refused at the usage limit (spawn-worker.sh says so): nothing about the worker failed.
  const limitLine = failure ? /^\[preflight\] usage-limit: (.*)$/m.exec(pre) : null;
  // A Codex subscription the preflight found signed out (codex-worker.mjs): the ticket waits for it.
  const signedOutLine = failure ? /^\[preflight\] signed-out: (.*)$/m.exec(pre) : null;
  // One held after slow starts (codex-holds.mjs), which lifts by itself: the ticket waits for that.
  const heldLine = failure ? /^\[preflight\] held: (.*)$/m.exec(pre) : null;
  let limitDetails = null;
  try { limitDetails = JSON.parse(/^\[preflight\] limit-json: (.*)$/m.exec(pre)?.[1] ?? 'null'); } catch { /* older worker */ }
  // `allFailed`: every check failed, as when the claude start itself refused to run, and `said` the CLI's
  // first line where no check answered (pass/env-outage.mjs).
  return { failure, cost, limit: !!failure && /^\[preflight\] usage-limit/m.test(pre), limitWhy: limitLine?.[1].trim() ?? null, limitDetails,
    signedOutWhy: signedOutLine?.[1].trim() ?? null, heldWhy: heldLine?.[1].trim() ?? null, drawnOnly: !!failure && /^\[preflight\] drawn-only/m.test(pre), allFailed: !!failure && !/^\[preflight\] drawn-only/m.test(pre) && everyCheckFailed(pre),
    said: failure ? /^\[preflight\] said: (.*)$/m.exec(pre)?.[1].trim() || null : null,
    haikuFallback: /^\[preflight\] haiku-fallback: (.*)$/m.exec(pre)?.[1].trim() ?? null };
}
// A resume its OpenCode Go subscription refused at its limit: that ticket waits, as a hold set on purpose
// (start-local.mjs records the same wait where the limit shows before the preflight). Other new work may
// run on another login, so `ctx.noLoginWhy` stays unset and a signed-out login is still said.
export function goResumeHitLimit(ctx, t, cost, go, why = null) {
  ctx.logPreflight(t.key, cost, { resume: true });
  const wait = `waits for ${go.label}, whose preflight was refused at its usage limit (${why ?? 'no reason given'})`;
  turnBack(ctx, t.key, `the usage limit was met this pass: its session ${wait}`);
  ctx.heldBy(t.key, (ctx.loginHeld ??= `${repoSlug()}: ${t.key}: ${wait}`));
  recordHold(ctx, goRefused(ctx, go));
  ctx.sayWait('usage-reset', `${t.key}: ${wait}`);
}
// A preflight the usage limit refused on the repo's login holds the batch: the ticket keeps its place
// and state, and nothing else spawns or preflights this pass. The probe names the limit where it can.
// A resume refused on another login, the one its session started on, waits for that login alone.
// Nothing moves to another Claude login. With `go`, a new session's own OpenCode Go subscription refused
// it (`why`), and the pass's new work waits for that reset; a resume's refusal is goResumeHitLimit's.
// `resume` is logPreflight's.
export function preflightHitLimit(ctx, t, cost, login, limit = null, go = null, why = null, { resume = false } = {}) {
  if (go) {
    ctx.logPreflight(t.key, cost);
    subscriptionWait(ctx, `${t.key}: waits for ${go.label}, whose preflight was refused at its usage limit (${why ?? 'no reason given'})`, goRefused(ctx, go));
    return;
  }
  const { report } = ctx;
  ctx.logPreflight(t.key, cost, { resume });
  if (!ctx.onRepoLogin(login)) {
    recordHold(ctx, withReading({ type: limit?.type ?? null, resetsAt: limit?.resetsAt ?? null, login }, ctx.loginReading));
    report.paused.push(`${t.key}: its preflight was refused at ${limitName(limit?.type)} on its own login ${login.name}, so it waits for that login; this repo's subscription is another, and the batch goes on`);
    // Its first words are what promise-holds.mjs reads as a usage limit.
    turnBack(ctx, t.key, `the usage limit was met this pass: its preflight was refused at ${limitName(limit?.type)} on its own login ${login.name}, which it waits for`);
    return;
  }
  const l = (limit?.type !== 'unknown' ? limit : null) ?? ctx.probeOnce(login).limit ?? limit ?? { type: 'unknown', resetsAt: null };
  rememberModelLimit(ctx, l, login);
  ctx.usageHold ??= { type: l.type, resetsAt: l.resetsAt, preflight: t.key };
  ctx.usageHold.preflight ??= t.key;
  ctx.usageHold.login ??= login;
  if (ctx.loginReading) ctx.usageHold = withReading(ctx.usageHold, ctx.loginReading);
  ctx.usageStop = true;
  report.stalled.push(`${t.key}: its preflight was refused at ${limitName(ctx.usageHold.type)} — not failed, and nothing else spawns until the limit lifts`);
}
// A new session's preflight on the login new work starts on, for a ticket's start, a handoff and a
// review worker (a blind audit, a shadow review) alike: refused at the usage limit, it holds the batch
// as a usage hold (preflightHitLimit) and waits for that login's reset, never moving to another Claude
// login. `run(vars)` runs the preflight with a login's spawn variables.
// -> { pre, pick, wait, noLogin }: the preflight and the login it ran on, and why the session waits
// (null unless the usage limit refused it), naming the login that holds it.
// A login whose shared account another computer owns starts nothing (poolWhy): `pool` true, with no
// preflight run, and only that session waits, with that as its reason for the why-idle line (turnBack). So
// does one on a held route (route-holds-run.mjs routeWhy, through `ctx.routeWhy`): `route` true. `model` is
// the one it starts on where the login's variables name none, as a hold may be of one model.
// Where `run` gives a promise, so does this.
export function limitPreflight(ctx, key, pick, run, model = null) {
  const pool = poolWhy(ctx, pick);
  if (pool) turnBack(ctx, key, pool);
  if (pool) return { pre: NOT_RUN, pick, wait: pool, pool: true };
  const held = ctx.routeWhy?.(key, { AUTOPILOT_MODEL: model, ...pick.vars });
  if (held) return { pre: NOT_RUN, pick, wait: held, route: true };
  const goWhy = goWaitWhy(ctx, pick);
  if (goWhy) return { pre: NOT_RUN, pick, wait: goWhy };
  return after(run(pick.vars), (pre) => limitOf(ctx, key, pick, pre));
}
// limitPreflight's answer once its preflight gave `pre`.
function limitOf(ctx, key, pick, pre) {
  // A Codex coding start refused at its subscription's limit waits for that subscription: no Claude
  // login's limit is probed, and new work never moves to another subscription.
  // So does a start the fallback order sent to OpenCode Go: its limit is Go's, never Claude's.
  if (pre.limit && pick.go) return { pre, pick, wait: pickWait(ctx, pick, ` for ${pick.go.label}, whose preflight was refused at its usage limit (${pre.limitWhy ?? 'no reason given'})`, goRefused(ctx, pick.go)) };
  if (pre.limit && pick.codex) return { pre, pick, wait: subscriptionWait(ctx, `new work waits for ${pick.codex.label}, whose preflight was refused at its usage limit (${pre.limitWhy ?? 'no reason given'}); ${waitsOn(ctx, pick)}`,
    codexHold(pick.codex, (ctx.codexReading ?? codexReading)({ dir: pick.codex.folder }))) };
  const resting = heldWait(ctx, pre, pick);
  if (resting) return { pre, pick, wait: resting };
  // One its preflight found signed out waits for a sign-in, as codexPick's does, the person told.
  if (pre.signedOutWhy && pick.codex) {
    noLogin(ctx, `${repoSlug()}: nothing new starts: ${pre.signedOutWhy}`);
    turnBack(ctx, key, `no login could start a new session: ${pre.signedOutWhy}`);
    return { pre, pick, wait: null, noLogin: true };
  }
  if (!pre.limit) return { pre, pick, wait: null };
  preflightHitLimit(ctx, { key }, pre.cost, pick.login, pre.limitDetails);
  return { pre, pick, wait: `its preflight was refused at ${limitName(pre.limitDetails?.type)} on login ${pick.login.name}` };
}
// Why no session may start on `pick` ({ login, email, go, codex }, a pick or a session's own login): another
// computer owns the account it spends (pool-owner.mjs, through `ctx.poolHeld(sub)`), or null. A Go session
// recorded with no email spends the account of the subscription with its key file, whichever endpoint
// provider's that is.
export function poolWhy(ctx, { login, email = null, go = null, codex = null }) {
  const goSub = () => {
    const row = (ctx.subs ? numbered(ctx.subs).find((x) => isEndpointKind(x.tool) && x.dir === go.key_file) : null) ?? null;
    return { tool: row?.tool ?? vendorKind(subVendor(go)), name: go.name, dir: go.key_file, account: email ?? row?.account ?? null };
  };
  const sub = go ? goSub() : codex ? { tool: 'codex', name: codex.name, dir: codex.folder }
    : { ...login, account: email ?? login.account ?? null };
  return ctx.poolHeld?.(sub) ?? null;
}
// A Codex start whose preflight met a hold after slow starts, begun since codexPick read none: new work
// waits for it to lift, with nothing failed.   -> why it waits, or null
export const heldWait = (ctx, pre, pick) => (pre.heldWhy && pick?.codex ? subscriptionWait(ctx, `new work waits: ${pre.heldWhy}; ${waitsOn(ctx, pick)}`) : null);
// A preflight not run, as preflight's result.
const NOT_RUN = Object.freeze({ failure: null, cost: Object.freeze({ usd: null, turns: null, skipped: true }), limit: false, drawnOnly: false });
// A start uses the gate's OpenCode check before its preflight, or the current ledger where that
// check carries no usage. At its limit the start waits for the
// reset, as goPick's would, with nothing failed, and the rest of the pass's new work waits too. One off the
// repo's own subscription (`moved`, `recorded`) leaves that one's gate (`ctx.repoGo`) as it was.
//   -> why it waits, or null
export function goWaitWhy(ctx, pick) {
  const now = pick?.go ? ctx.goStanding?.(pick.go, pick.goCheck) : null;
  if (!now) return null;
  if (!pick.moved && !pick.recorded) ctx.repoGo = { ...ctx.repoGo, ...now, kind: now.why ? 'limit' : null };
  return now.why ? pickWait(ctx, pick, `, as ${now.why}`, goHold({ ...now, sub: pick.go })) : null;
}
export const preflightNote = ({ usd, turns, skipped }) => (skipped ? 'preflight skipped on a matching fingerprint'
  : `preflight ${usd == null ? 'cost unknown' : `$${usd.toFixed(2)}`}, ${turns == null ? 'turns unknown' : `${turns} turn(s)`}`);
