// The health watchdog: before a pass spawns, check that this machine is still signed in to what the
// workers need and has disk to write to. Without it an expired sign-in or a full disk shows up only
// as workers failing one by one.
//
// Each check, and when it is required:
//   gh       `gh auth status --active`            always; at most hourly once it passes or meets the limit,
//                                                 while gh's login is unchanged; any failure every run
//                                                 (GH_LOGIN_TTL_MS, ghKept). The
//                                                 limit's reset, and the line's
//                                                 GitHub budget note, come from the machine's budget
//                                                 figure while the mirror row is on and holds one
//                                                 (budgetFigure), else from `gh api rate_limit`
//   jira     `desk-jira whoami`                   where §4 Tracker is jira
//   claude   `claude auth status`                 always; and in the folder of the Claude default and of
//                                                 the login this repo's Subscription row pins, where the
//                                                 subscriptions file lists it in its own folder, told
//                                                 with its sign-in command but never holding a spawn.
//                                                 A listed login whose folder does not exist is a row
//                                                 with nothing behind it, not a sign-out: named in the
//                                                 health line's notes and pushed once per machine.
//                                                 Each login whose sign-in passes also makes one real
//                                                 call (usage-probe.mjs probeNow), as a sign-in the API
//                                                 refuses (401, 403, a Cloudflare page) still passes
//                                                 `claude auth status`. A refused call fails the login;
//                                                 a passing one is not made again for 15 minutes, and
//                                                 any other outcome (a usage limit, no answer) passes
//                                                 unkept, for the pacing and stall checks to judge
//   codex    `codex login status`                 unless config §3 codex-review is no (it catches a
//                                                 sign-out, not a seat out of usage: only a real call does)
//   browser  the browser profile's saved GitHub login (github-signin.mjs), unless §3 pr-images is no.
//            It holds no spawn: only screenshot uploads need it, and the machine's upload queue runs
//            none with that login while it fails (upload-queue.mjs signedIn). It is one item for the
//            machine per login, however many repos and batches find it (browserSignins): told by the
//            first slot to find it, or one taking over from a slot whose state folder is gone, and gone
//            once a slot checking that login, not reusing an earlier pass's results, finds it passing.
//            With no X display for the sign-in window (x-display.mjs), its fix is the display's
//   disk     free space on the worktrees disk, against config §3b "Free disk floor (GB)" (default 20)
//   database `docker exec <container> pg_isready`  where §4 Local database is `postgres container <name>`
//                                                 and setup-worktree.sh makes a per-ticket database in it
//                                                 (§3 db-per-ticket yes, §4 Database URL variable names one),
//                                                 with `docker ps` beside it: one that times out names
//                                                 the engine as the cause ("Docker not responding:
//                                                 restart OrbStack", from `docker context show`).
//                                                 Failing a second run in a row with the engine
//                                                 answering, the container is started (`docker start`)
//                                                 and pg_isready asked again until it answers, at most
//                                                 twice a local calendar day (shared by the repo's
//                                                 batches), never on a dry run; past that it stays held,
//                                                 and its one item (`health:<slug>:database`) says so.
//                                                 Before that, on any failing run: where `docker ps`
//                                                 fails without hanging (the docker CLI missing, the
//                                                 daemon down) on WSL, Docker Desktop is started through
//                                                 Windows interop (notify.mjs windowsTool, so a moved
//                                                 automount root still finds it), in the tray, unless
//                                                 tasklist.exe shows it running, and `docker ps` asked
//                                                 again until it answers, at most ENGINE_STARTS_PER_DAY
//                                                 times a local day; then, with the engine answering, the
//                                                 §4 Local services are started (`docker compose up -d
//                                                 --no-recreate --no-deps`, the main checkout's compose
//                                                 file). What it tried, and how that went, is the
//                                                 result's `tried`, named in the line, stall and push
//   reviewer `gh api user` as the account desk    where §4 Gate reviewers names logins: the login read
//            posts verdicts from (§4 Review       must be one of them. It never holds a spawn: failing,
//            account's gh config directory, else  it holds review and fix tries on PRs red only on a
//            the default gh login)                §4 State check of kind verdict (pass.mjs), told as one
//                                                 item for the repo, a mismatch or a sign-in. A login
//                                                 read is not read again that local day as that account
//   runner   the repo's queued Actions jobs and   a job queued 15 minutes or more for a self-hosted
//            its self-hosted runners (`gh api     runner (labels other than GitHub-hosted images) while no
//            repos/{r}/actions/runners`)          online runner carries every label it asks for: one item
//                                                 for the repo naming the runner (`health:<slug>:runner`)
//                                                 where a §4 Required check needs that job, by name or by
//                                                 its workflow's needs: chain (requiredWaits), or where
//                                                 that cannot be read. It holds no spawn: every batch's
//                                                 merge driver merges nothing while the repo's runner.json
//                                                 records it, and the first run finding no such job clears
//                                                 it. A runner no required check needs pauses nothing.
//                                                 Where GitHub refuses the runner list (403 or 404), a job
//                                                 queued 30 minutes while no runner is seen on a job with
//                                                 its labels reads as that runner offline: the same item,
//                                                 or, where no required check needs it, one that pauses
//                                                 no merge (`health:<slug>:runner-waiting`)
//                                                 Both are kept there as `offline`, which needs-you lists,
//                                                 one item per runner. A read that fails
//                                                 keeps it for up to RUNNER_HOLD_MS from its last good read
//                                                 The Actions read itself is stored in runner.json and used
//                                                 by every batch of the repo for RUN_LIST_TTL_MS (10 min),
//                                                 one pass reading while the others wait; it reads the jobs
//                                                 of the oldest QUEUED_RUNS_READ (5) waiting runs. Each run
//                                                 list is also stored alone as it answers (run-lists.mjs),
//                                                 so a later read failing costs it no second read
//   deploy   the default branch's latest run of   one that failed is one item per workflow and head commit
//            each workflow whose name or file     (`health:<slug>:deploy:<workflow id>:<sha>`) carrying the
//            says deploy                          follow-up ticket's draft, queued for filing: its summary,
//                                                 priority (filingPriority), workflow and run. Holds nothing
//   mirror   the GitHub mirror's last cycle        while its daemon runs and is on: a note naming the App token
//            (mirror/store.mjs app.json)          as unavailable, or each repo read on the gh login and why
//                                                 (mirrorAppNotes); while it reads a relay queue but
//                                                 polls, a note saying why (mirrorEventsNotes); and this repo's snapshot failing
//            (mirror/store.mjs <slug>/repo.json)  30 minutes or more in a row: one item
//                                                 (`health:<slug>:mirror-snapshot`, mirrorSnapshotItem)
//                                                 naming the repo, its last error, failure count and next
//                                                 try, cleared by the first snapshot that answers. Holds nothing
//            (mirror/store.mjs mirror.json)       while the machine profile row github-mirror is on: its
//                                                 last heartbeat over 10 minutes old, or none, is red,
//                                                 one item naming its age (`health:<slug>:mirror`,
//                                                 mirrorHeartbeatItem). Holds nothing
//   merge    the repo's merge driver's sweep      failing 30 minutes or more in a row: one item
//   list     list (merge-driver-repo.sh,          (`health:<slug>:merge-list`, mergeListItem) naming
//            <repo state>/merge-list-failing.json) the repo, gh's last error and the failure count,
//                                                 cleared by the first list that answers. Holds nothing
//
// A check that does not answer within 20 seconds has failed, "timed out". A remote check that times
// out or cannot reach its host is a network failure: it is run once more, 5 seconds later, before it
// counts. The results are kept in <state>/health.json and, while every check passes, reused for 15
// minutes, so a pass every few minutes does not run them each time; a failing run is not reused.
//
// A pass holds every new spawn while a required check other than the browser fails (`holding`), but
// not for gh whose only failure is a used-up API rate limit, told in the health line with its reset time,
// nor for a remote check whose host answers with a server error (5xx): that one is run again only after
// 5, 15 and 45 minutes (then three times longer each time, up to a day), and told as one item for the
// repo (`health:<slug>:server-error`) only once the third retry has failed too. A
// remote check is told to the person (a stall line and a push) only once it has failed on two runs in
// a row, as a blip clears by itself; the local ones (browser, disk, database) on the first. Every remote check failing together, with at
// least one of them not reaching its host, is the network, one item (`health:<slug>:network`) with no
// sign-in fix, so a CLI that words a dropped connection in a way NETWORK misses does not push its
// sign-in; only when every one of them is a refused sign-in are they the sign-ins. A network failure
// of one check names its connection, not its sign-in. Otherwise one entry per failing check
// (`health:<slug>:<id>`); whoever sends the pass's pushes sends a key once, so a check that stays
// failing is not pushed again, and one that recovers and fails again is.
//
// A check failing in a way that holds spawns, where config §4 Health fixes names a command for it
// (`<check id>: <command>`, healthFixes), has that command run once for its failure streak, in the main
// checkout and never on a dry run, and is then checked again (DS-1800), the database until it answers,
// as after desk's own restart. Passing, it holds nothing and
// the health line says `fixed:`; failing, what desk ran is in its `tried`, named in its stall and push
// and kept while the streak lasts. The run is kept in health.json's `fix_runs` ({ <id>: { since, at,
// command, ok, passed, tried } }), so a later run of the same streak runs nothing, in any batch of the
// repo (standingFix). Batches' passes can overlap, so a fix is run under one lock for the repo (fixLock)
// and recorded before it is let go, and a pass that finds another ran it, or saw the check pass, since its
// own checks began checks again before it runs anything. A fix run, and each check's last pass (`ok_at`), is
// dated when the check answered, not when its health run began, and Claude's pass when the API took its real
// call, which may be an earlier run's. The check passing
// ends the streak, and the next failure runs it again. A hold past 2 hours is told again at each
// check-in by repo-stall.mjs, with its age and fix.
//
// With the machine profile row github-budget-hold on (off when unset), the GitHub budget holds new
// spawns too (`budgetHold`, read afresh on every run): while the machine's core or GraphQL figure is
// below the reserve github-reserve keeps (with that row off, used up) and resets over 10 minutes from
// now, until that reset. No figure read (the mirror off, or no answer since the reset) holds nothing.
// The hold names the reading that set its figure, and is kept in <repo state>/github-budget-hold.json
// (budgetHoldFile) after that reading has gone. A red base's repair still starts (pass/eligibility.mjs).
//
// AUTOPILOT_HEALTH_CHECKS=off skips them (the report says so); DESK_FREE_DISK_GB stands in for the
// free-disk figure, DESK_HEALTH_TIMEOUT_MS for the 20 seconds and DESK_HEALTH_RETRY_MS for the 5,
// in tests.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listBatches } from './batches.mjs';
import { callLogin } from './call-login.mjs';
import * as E from './desk-env.mjs';
import { localDay, parseDfAvailableGB } from './machine.mjs';
import { isDir, loginEnv, readSubscriptions, repoSubscription, signInCommand } from './logins.mjs';
import { inUse, loginKey, loginOf, workLoginDirs } from './claude-logins.mjs';
import { cutText } from './cut-text.mjs';
import { parsedFile } from './parse-cache.mjs';
import { probeNow } from './usage-probe.mjs';
import { accountEnv } from './review-post.mjs';
import { signedIn, SIGNIN_CMD } from './upload-queue.mjs';
import { sessionFile } from './find-playwright.mjs';
import { findDisplay } from './x-display.mjs';
import { FAILED } from './post-merge.mjs';
import { highestFilable, priorityOf } from './candidates.mjs';
import { tryLock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { daemonRunning, HELD_MS, mirrorOn, mirrorRoot, readApp, readMirror, readRepo, snapshotFailing } from './mirror/store.mjs';
import { figure, logConflict, readBudget, readingText, reserveShare, SHOWN, SPAWN_HOLD_BEHAVIOUR, spawnHold } from './gh-budget.mjs';
import { identityOf } from './gh-calls.mjs';
import { SERVER_ERROR } from './clears-when.mjs';
import { BUDGET_EXIT } from './gh-budget.mjs';
import { automountRoot, isWsl, windowsTool } from './notify.mjs';
import { launchWindowsProgram } from './wsl-tools.mjs';
import { parseHealthFixes } from './config-schema.mjs';
import { RUN_LIST_TTL_MS, readRunnerRecord, runListPath, runnerFile, runPrs, storedRunList, storeRunList, updateRunnerRecord } from './run-lists.mjs';
import { lowered, missingRunners, requiredNeeds, runnerBusy, runnerFits, runnerOnline, selfHosted, UNLISTED_WAIT_MS } from './offline-runners.mjs';
import { readWorkflows, utcMinute, workflowsCache } from './gate.mjs';

export const HEALTH_TTL_MS = 15 * 60 * 1000;
export const CHECK_TIMEOUT_MS = 20 * 1000;
export const RETRY_DELAY_MS = 5 * 1000;
// A real call starts a whole `claude -p` session, so it gets longer than a status command.
export const CALL_TIMEOUT_MS = 60 * 1000;
export const DEFAULT_DISK_FLOOR_GB = 20;
const FLOOR_ROW = E.CONFIG_ROWS['disk-floor'].row;

export const CHECKS = Object.freeze([
  { id: 'gh', name: 'GitHub CLI', cmd: ['gh', 'auth', 'status', '--active'], fix: 'gh auth login', run: 'gh auth login' },
  { id: 'jira', name: 'Jira', cmd: ['desk-jira', 'whoami'], fix: 'renew the Jira API token with /desk-setup' },
  { id: 'claude', name: 'Claude', cmd: ['claude', 'auth', 'status'], fix: 'claude auth login', run: 'claude auth login' },
  { id: 'codex', name: 'Codex', cmd: ['codex', 'login', 'status'], fix: 'codex login', run: 'codex login' },
  { id: 'browser', name: 'browser profile', fix: `${SIGNIN_CMD}, in a terminal on this machine's screen`, run: SIGNIN_CMD },
  { id: 'disk', name: 'free disk' },
  { id: 'database', name: 'local database' },
]);
// `run`: the one command that fixes a check's sign-in, which the Health screen offers to copy
// (desk-ui-health.mjs). A check with none is fixed by what its `fix` says.
const byId = Object.fromEntries(CHECKS.map((c) => [c.id, c]));
export const checkName = (id) => byId[id]?.name ?? id;
const isRemote = (id) => Boolean(byId[id]?.cmd);
// Failing, these hold no spawn.
export const HOLDS_NO_SPAWN = new Set(['browser']);

// What a failed command's output says when the host could not be reached, as against a refused sign-in.
// It is read over the whole output: a CLI often prints the connection error above a closing hint.
const NETWORK = /timed? ?out|timeout|could not resolve|couldn't resolve|no such host|name resolution|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|network is unreachable|connection (refused|reset)|error connecting|failed to connect|unable to connect|could not connect|could not reach|internet connection|dial tcp|offline/i;
// A host that answered with a server error (clears-when.mjs SERVER_ERROR): reached, and no sign-in.
// Read before NETWORK, as a 504's "Gateway Timeout" is the host's answer, not a lost connection.
const failureKind = (out) => (SERVER_ERROR.test(out ?? '') ? 'server' : NETWORK.test(out ?? '') ? 'network' : 'auth');
// A server error is tried again after 5, 15 and 45 minutes, then three times longer each time up to a
// day, and told as one item for the repo once the third retry has failed too. It holds no spawn.
const SERVER_BACKOFF_MS = Object.freeze([5, 15, 45].map((m) => m * 60 * 1000));
const SERVER_BACKOFF_CAP_MS = 24 * 60 * 60 * 1000;
// How many tries that ladder has before it is told: a park waiting on GitHub backs off along it too
// (pass.mjs clearsWhenOf), and goes to the person once it is spent.
export const SERVER_BACKOFF_STEPS = SERVER_BACKOFF_MS.length;
// How long after its `n`th failing try in a row a server error is tried again.
export const serverDelay = (n) => Math.min(SERVER_BACKOFF_MS[n - 1] ?? SERVER_BACKOFF_MS.at(-1) * 3 ** (n - SERVER_BACKOFF_MS.length), SERVER_BACKOFF_CAP_MS);
const serverTold = (b) => (b?.n ?? 0) > SERVER_BACKOFF_MS.length;
// What `gh auth status` says when the token is signed in but its API limit is used up ("HTTP 403: API
// rate limit exceeded for user ID …"). That is no sign-out: it is told with its reset time and holds no spawn.
// A 401 or bad credentials beside it is a sign-out. The check reads only the active account (`--active`),
// the one desk uses, so another account's error cannot stand in for it. install.sh's gh check applies
// the same rule to the same read: change both together.
const GH_LIMIT = /rate limit exceeded/i;
const GH_SIGNED_OUT = /HTTP 401|bad credentials/i;
const ghLimited = (out) => GH_LIMIT.test(out) && !GH_SIGNED_OUT.test(out);
// A read GitHub refuses this account: 403, or 404 for what it may not see. A rate limit's 403 is not one.
const ghRefused = (out) => /\bHTTP 40[34]\b/.test(out) && !/rate limit/i.test(out);
// The GitHub login check is not run again for an hour after it last checked the login (health.json
// `gh_at`), while gh's login (identityOf, `gh_identity`) is unchanged: signing in again shows at once.
// Only a pass or a used-up limit is kept, neither of which holds a spawn. Any failure is run again on
// the next run as before: a sign-out holds spawns, so signing in again must show on the next pass,
// and a run that never reached GitHub (no gh, no connection, a server error) checked nothing.
export const GH_LOGIN_TTL_MS = 60 * 60 * 1000;
const ghLoginAge = (prev, now) => now - Date.parse(prev?.gh_at ?? '');
function ghKept(prev, now, identity) {
  const r = prev?.results?.gh;
  const age = ghLoginAge(prev, now);
  if (!r || !(age >= 0 && age < GH_LOGIN_TTL_MS) || prev.gh_identity !== identity) return false;
  return r.ok === true || r.kind === 'limit';
}
// A gh older than `--active` (Ubuntu 24.04's 2.45) refuses the flag, which is no sign-out: there the
// check reads every account, as it did before the flag. install.sh falls back the same way.
const GH_NO_ACTIVE = /unknown flag: --active/;
const GH_ALL_ACCOUNTS = ['gh', 'auth', 'status'];
// When the token's core API limit resets, as an ISO time, or null. The rate_limit endpoint answers
// while the limit is used up. `cmdEnv`: the account's environment, where it is not gh as it stands.
const RATE_LIMIT_CMD = ['gh', 'api', 'rate_limit', '--jq', '.resources.core.reset'];
const resetIso = (out) => {
  const at = Number(String(out ?? '').trim() || NaN);
  return Number.isFinite(at) && at > 0 ? new Date(at * 1000).toISOString() : null;
};
// A machine profile that does not read leaves the mirror off here.
const mirrorIsOn = () => { try { return mirrorOn(); } catch { return false; } };
// The machine's budget figure (gh-budget.mjs) for `resource`'s bucket of whose token `cmdEnv` carries,
// read from disk alone while the mirror is on: { remaining, limit, reset, age_s, ... }, or null (the
// mirror off, or no answer read since the bucket's last reset), when the rate limit is read instead.
export function budgetFigure(cmdEnv = process.env, { resource = 'core', root = mirrorRoot(), now = Date.now() } = {}) {
  if (!mirrorIsOn()) return null;
  try { return figure(readBudget(root)[identityOf(cmdEnv)]?.[resource], now); } catch { return null; }
}
// Whether the machine profile's github-budget-hold row is on (off when unset, or a profile that does not read).
export const budgetHoldOn = () => { try { return E.machineBehaviour(SPAWN_HOLD_BEHAVIOUR).value === 'on'; } catch { return false; } };
// The budget hold on new worker spawns (gh-budget.mjs spawnHold), from the machine's core and GraphQL
// figures for `cmdEnv`'s token, against the reserve the github-reserve row keeps (none while it is off,
// when only an empty bucket holds): { resource, remaining, limit, kept, reset (s), until (ISO), text },
// `text` the line saying so, or null where the row is off, nothing is low, or no figure reads
// (budgetFigure: the mirror off, or no answer read), when spawns go as without the row. `text` names
// the reading that set the figure, and a later reading of another record that disagrees (gh-budget.mjs
// holdReadings). With `state` (a batch's), the hold is kept in its repo's state (budgetHoldFile), where
// it stays after its readings leave budget.json, and a disagreement is logged to budget.log once.
export const budgetHoldFile = (state) => join(E.repoStateOf(state), 'github-budget-hold.json');
export function budgetHold(cmdEnv = process.env, { root = mirrorRoot(), now = Date.now(), state = null } = {}) {
  if (!budgetHoldOn()) return null;
  const figs = Object.fromEntries(SHOWN.map((resource) => [resource, budgetFigure(cmdEnv, { resource, root, now })]));
  const share = (() => { try { return reserveShare(E.machineBehaviour); } catch { return 0; } })();
  const h = spawnHold(figs, { share, now });
  if (!h) return null;
  const until = new Date(h.reset * 1000).toISOString();
  const name = h.resource === 'graphql' ? 'GraphQL' : h.resource;
  const from = h.reading ? `, from the reading of ${readingText(h.reading)}` : '';
  const against = h.conflict ? `; a later reading of another record has ${readingText(h.conflict)}` : '';
  const held = { ...h, until, text: `the GitHub budget holds new spawns until its reset at ${until}: ${name} has ${h.remaining} of ${h.limit} left, ${h.kept ? `under the ${h.kept} kept in reserve` : 'used up'}${from}${against} (machine profile row ${SPAWN_HOLD_BEHAVIOUR})` };
  if (state) {
    const identity = (() => { try { return identityOf(cmdEnv); } catch { return null; } })();
    try { mkdirSync(dirname(budgetHoldFile(state)), { recursive: true }); writeJsonAtomic(budgetHoldFile(state),{ at: new Date(now).toISOString(), identity, ...held }); } catch { /* kept at the next pass */ }
    if (identity) logConflict(identity, h, { root, now });
  }
  return held;
}
async function ghLimitReset(timeoutMs, cmdEnv, now = Date.now()) {
  const f = budgetFigure(cmdEnv ?? process.env, { now });
  if (f) return new Date(f.reset * 1000).toISOString();
  const r = await runCommand(RATE_LIMIT_CMD, timeoutMs, cmdEnv, true);
  return r.ok ? resetIso(r.out) : null;
}
// The same read, made at once, for a caller that cannot wait on a promise (pass.mjs harvest). A worker's
// gh command may have used up GraphQL's limit (gh pr …) rather than core's, so this waits for the later.
const PARK_RATE_LIMIT_CMD = ['gh', 'api', 'rate_limit', '--jq', '[.resources.core.reset, .resources.graphql.reset] | max'];
export function ghLimitResetNow() {
  const figs = ['core', 'graphql'].map((resource) => budgetFigure(process.env, { resource }));
  if (figs.every(Boolean)) return new Date(Math.max(...figs.map((f) => f.reset)) * 1000).toISOString();
  const r = spawnSync(PARK_RATE_LIMIT_CMD[0], PARK_RATE_LIMIT_CMD.slice(1), { encoding: 'utf8', timeout: CHECK_TIMEOUT_MS });
  return r.status === 0 ? resetIso(r.stdout) : null;
}

export const healthFile = (state) => join(state, 'health.json');
// One marker file per listed Claude login whose folder is missing, shared by every repo and batch on
// the machine. It holds the state folder of the slot that pushes the login, and goes once the folder
// exists.
const missingLoginsDir = () => join(E.HOME, '.desk-autopilot', 'health-missing-logins');

// Whether the slot at `state` is the one on the machine that tells what the marker `file` stands for:
// the first to find it, or the one taking over from a slot whose state folder is gone. body(prev) is
// what the marker holds, from the text it held (null when new), and owner(text) reads back the state
// folder it names. The owner lists the push on every pass, so the supervisor's own once-per-key record
// sends it once and retries a failed send; no other slot lists it. A marker it cannot read or write is
// told anyway, as a push repeated beats one never sent.
function claimsMarker(file, state, { body, owner }) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body(null), { flag: 'wx' });
    return true;
  } catch (e) { if (e.code !== 'EEXIST') return true; }
  let prev;
  try { prev = readFileSync(file, 'utf8'); } catch { return true; }
  const by = owner(prev);
  if (by && by !== state && existsSync(by)) return false;
  const next = body(prev);
  if (next !== prev) { try { writeFileSync(file, next); } catch { /* told anyway */ } }
  return true;
}
const pushesMissing = (dir, l, state) => claimsMarker(join(dir, loginKey(l)), state, { body: () => `${state}\n`, owner: (t) => t.trim() });

// Drops the marker of every login no longer missing, so a folder that goes missing again is pushed again.
function clearFound(dir, missing) {
  const keep = new Set(missing.map(loginKey));
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) if (!keep.has(n)) { try { unlinkSync(join(dir, n)); } catch { /* another pass took it */ } }
}

// Whether setup-worktree.sh makes a per-ticket database, by its rules: `container` is the Postgres
// container §4 Local database names (DESK_PG_CONTAINER stands in for the name it gives), or null;
// `none` is why no per-ticket database is made, or null when one is, so a container that does not
// answer fails every new worktree. plan-batch.mjs reads it too.
export function perTicketDb(env = process.env) {
  const raw = String(E.configValue('local-db') ?? '').trim();
  const m = /^postgres\s+container\s+([A-Za-z0-9_.-]+)$/i.exec(raw);
  const container = m ? env.DESK_PG_CONTAINER || m[1] : null;
  const why = (none) => ({ container, none });
  if (!raw || E.isNone(raw)) return why(`config §4 Local database is ${raw ? 'none' : 'unset'}`);
  if (!m) return why(`config §4 Local database is "${raw}", which is not \`postgres container <name>\``);
  if (E.permission('db-per-ticket') !== 'yes') return why(`config §3 ${E.permissionKey('db-per-ticket')} is ${E.permission('db-per-ticket')}`);
  const vars = [].concat(E.configValues('db-url-var') ?? []).filter((v) => !E.isNone(v) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(E.parseCommandItem(v).cmd));
  return why(vars.length ? null : 'config §4 Database URL variable names none');
}

// Why a check is not required here, or null when it is.
export function notRequired(id) {
  if (id === 'database') return perTicketDb().none;
  const off = (perm) => ['no', 'never'].includes(E.permission(perm));
  if (id === 'jira') {
    const t = (E.configValue('tracker') ?? '').trim().toLowerCase();
    return t === 'jira' ? null : `§4 Tracker is "${t || 'unset'}"`;
  }
  if (id === 'codex' && off('codex-review')) return `config §3 ${E.permissionKey('codex-review')} is "${E.permission('codex-review')}"`;
  // The upload class decides it (standing.mjs): its standing row where set, else pr-images.
  if (id === 'browser' && E.classPerm('upload') === 'no') return `config §3 ${E.classKey('upload')} is "${E.standingAnswer('upload').answer}"`;
  return null;
}

// Config §3b "Free disk floor (GB)": a whole number of GB, `none`/`0` for no floor, unset is 20.
export function diskFloor(raw = E.configValue('disk-floor')) {
  if (raw == null) return { gb: DEFAULT_DISK_FLOOR_GB };
  if (E.isNone(raw)) return { gb: 0 };
  const v = String(raw).trim();
  if (/^\d+$/.test(v)) return { gb: Number(v) };
  return { bad: `config §3b "${FLOOR_ROW}" is "${raw}" — want a whole number of GB` };
}

// One command, failed on a non-zero exit, a missing binary or no answer within the timeout. `keepOut`
// returns a passing command's output; otherwise none is kept, as health.json holds what is returned.
function runCommand([cmd, ...args], timeoutMs, cmdEnv = undefined, keepOut = false, cwd = undefined) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child;
    // Its own process group, so a timeout kills whatever it started too: a grandchild left holding the
    // pipes would keep the pass from exiting.
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...(cmdEnv ? { env: cmdEnv } : {}), ...(cwd ? { cwd } : {}) }); } catch (e) { finish({ ok: false, why: e.message }); return; }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      child.stdout.destroy(); child.stderr.destroy(); child.unref();
      finish({ ok: false, why: 'timed out', kind: 'network' });
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => finish({ ok: false, why: e.code === 'ENOENT' ? `${cmd} not found` : e.message, kind: e.code === 'ENOENT' ? 'auth' : failureKind(e.message) }));
    child.on('close', (code, signal) => {
      if (code === 0) finish(keepOut ? { ok: true, out: out.trim() } : { ok: true });
      const last = out.trim().split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
      // A read desk's gh wrapper held for an empty budget (exit BUDGET_EXIT) is the API limit used up, as
      // GitHub's own refusal is: never a sign-in.
      finish({ ok: false, why: `${last ? `${cutText(last, 160)}; ` : ''}exited ${code ?? signal}`, kind: failureKind(out), ...(ghLimited(out) || (cmd === 'gh' && code === BUDGET_EXIT) ? { limited: true } : {}), ...(GH_NO_ACTIVE.test(out) ? { noActive: true } : {}), ...(keepOut && ghRefused(out) ? { denied: true } : {}) });
    });
  });
}

// `file` is the login's session file, resolved before it is read, so a file that does not parse is
// still the item of that login, which signing it in clears.
function browserCheck() {
  let file = null;
  try {
    const profile = E.browserProfile();
    file = sessionFile(profile);
    const s = signedIn({ profile });
    return s.ok ? { ok: true, file: s.file } : { ok: false, why: s.why, file: s.file };
  } catch (e) { return { ok: false, why: file ? `the GitHub login in ${file} could not be read (${e.message})` : e.message, file }; }
}

// How the person signs the profile in: the display the sign-in window lacks comes before the sign-in.
function signinFix() {
  const d = findDisplay({ background: true });
  return d.ok ? byId.browser.fix : `the sign-in window has no X display (${d.why}), so first ${d.fix}`;
}

// The machine's browser sign-in items, one per saved GitHub login (its session file, `file`) found
// failing: { id, at, why, state, slug, file }, the slot that tells it and since when. One goes once a
// slot checking that login finds it passing; a repo with its own §2 profile has its own login.
export const SIGNIN_KEY = 'health:browser-signin';
export const SIGNIN_STALL = /^health: browser profile failed: /;
const signinDir = () => join(E.HOME, '.desk-autopilot', 'health-browser-signin');
export const signinId = (file) => createHash('sha1').update(String(file ?? '')).digest('hex').slice(0, 12);
const signinFile = (file) => join(signinDir(), `${signinId(file)}.json`);
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
// Parsed once while no record changes, comes or goes (parse-cache.mjs); each read takes its own copies.
export function browserSignins() {
  const dir = signinDir();
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  return parsedFile('browser signins', [dir, ...names.map((n) => join(dir, n))], () => names.flatMap((n) => {
    let rec = null;
    try { rec = parse(readFileSync(join(dir, n), 'utf8')); } catch { /* another slot took it */ }
    return rec ? [{ ...rec, id: n.slice(0, -'.json'.length) }] : [];
  })).map((r) => ({ ...r }));
}
// Whether the slot at `state` tells the sign-in item of the login in `file` (claimsMarker).
const tellsSignin = (state, slug, why, now, file) => claimsMarker(signinFile(file), state, {
  owner: (t) => parse(t)?.state,
  body: (t) => `${JSON.stringify({ at: (t && parse(t)?.at) || new Date(now).toISOString(), why, state, slug, file })}\n`,
});
const clearSignin = (file) => { try { unlinkSync(signinFile(file)); } catch { /* none, or another slot took it */ } };

function diskCheck(env) {
  const floor = diskFloor();
  if (floor.bad) return { ok: false, why: floor.bad };
  let path;
  try { path = E.worktreesDir(); } catch { path = E.stateDir(); }
  while (path && !existsSync(path)) path = path.replace(/\/[^/]*$/, '');
  path ||= '/';
  let gb;
  if (env.DESK_FREE_DISK_GB != null && env.DESK_FREE_DISK_GB !== '') gb = Number(env.DESK_FREE_DISK_GB);
  else {
    const r = spawnSync('df', ['-k', path], { encoding: 'utf8', timeout: CHECK_TIMEOUT_MS });
    gb = r.status === 0 ? parseDfAvailableGB(r.stdout) : 'unknown';
  }
  if (!Number.isFinite(gb)) return { ok: false, why: `could not read the free space on ${path}` };
  if (gb < floor.gb) return { ok: false, why: `${gb} GB free on ${path}, under the ${floor.gb} GB floor (config §3b "${FLOOR_ROW}")`, gb, floor: floor.gb, path };
  return { ok: true, gb, floor: floor.gb, path };
}

// `mayRestart`: this run failing would be the database's DB_RESTART_AFTER-th in a row, with a restart
// left today. `now` is the run's clock, which a mirror budget figure is judged by.
// `remedy.engine`: Docker Desktop may be started this run (engineStartsOn, never on a dry run);
// `remedy.services`: the §4 Local services may be started (never on a dry run);
// `remedy.started`: a §4 Health fixes command has just succeeded, so the database is given time to answer.
async function runCheck(id, env, timeoutMs, retryMs, mayRestart = false, now = Date.now(), remedy = {}) {
  if (id === 'browser') return browserCheck();
  if (id === 'disk') return diskCheck(env);
  // Local: no host to be unreachable, so never retried and never part of the network verdict.
  // `docker ps` runs beside it, so an engine that has stopped answering is named as the cause; both end
  // at the timeout, so a hung engine costs the pass one timeout, not two.
  if (id === 'database') {
    const [first, engine] = await Promise.all([runCommand(dbCmd(env), timeoutMs), runCommand(DOCKER_PROBE, timeoutMs)]);
    let r = first;
    delete r.kind;
    if (!r.ok && !engine.ok && engine.why === 'timed out') r.engine = await engineName(timeoutMs);
    // The container this repo checked, kept so a reader with another repo's config (the Health screen)
    // names the right one in the fix.
    const container = perTicketDb(env).container;
    const tried = [];
    const again = async () => { const x = await runCommand(dbCmd(env), timeoutMs); delete x.kind; return x; };
    // The remedy first: an engine that is down (not hung) on WSL is Docker Desktop not running.
    let engineUp = engine.ok;
    if (!r.ok && !engine.ok && engine.why !== 'timed out' && remedy.engine) {
      const e = await startEngine(env, timeoutMs, retryMs, engine.why);
      if (e) {
        tried.push(e.tried);
        engineUp = e.ok;
        if (e.ok) r = await again();
      }
    }
    if (!r.ok && engineUp && remedy.services) {
      const sv = await startServices(env, timeoutMs);
      if (sv) {
        tried.push(sv.tried);
        if (sv.ok) r = await again();
      }
    }
    const withTried = (x) => (tried.length ? { ...x, tried } : x);
    const named = (x) => { const y = withTried(x); return y.ok ? y : { ...y, container }; };
    // A container just started runs before its Postgres takes connections. A hung engine stays named.
    const untilReady = async () => {
      const { engine: hung } = r;
      for (let i = 0; !r.ok && i < DB_READY_POLLS; i++) {
        await new Promise((res) => setTimeout(res, retryMs));
        r = await again();
      }
      if (!r.ok && hung) r.engine = hung;
    };
    if (remedy.started) await untilReady();
    // Only an engine that answers can start the container.
    if (r.ok || !engineUp || !mayRestart) return named(r);
    const started = await runCommand(['docker', 'start', container], timeoutMs);
    if (started.ok) await untilReady();
    // A restart that brought it back is named by the health line's own note.
    if (!r.ok) tried.push(started.ok ? `desk started the container ${container} (docker start), and pg_isready still failed` : `docker start ${container} failed: ${started.why}`);
    return named({ ...r, restart: started.ok ? 'started' : `docker start failed: ${started.why}` });
  }
  // Both tries go through this, so a limit the retry meets is still a limit, not a sign-out.
  const attempt = async () => {
    let r = await runCommand(byId[id].cmd, timeoutMs);
    if (id === 'gh' && r.noActive) r = await runCommand(GH_ALL_ACCOUNTS, timeoutMs);
    delete r.noActive;
    if (id === 'gh' && r.limited) { delete r.limited; return { ...r, kind: 'limit', reset: await ghLimitReset(timeoutMs, undefined, now) }; }
    delete r.limited;
    return r;
  };
  const r = await attempt();
  if (r.ok || r.kind !== 'network') return r;
  await new Promise((res) => setTimeout(res, retryMs));
  return { ...(await attempt()), retried: true };
}

// The reviewer check: null where §4 Gate reviewers names no logins. Otherwise { ok, kind, why, login,
// gate, who, fix }: `kind` is `mismatch` (the login read is not on the row), `config` (a row that does
// not read), the sign-in's `auth` or `network` failure of `gh api user` as that account, or `limit`
// (its GitHub API limit used up, with `reset`), which is noted and never told.
// A login read on the local day `today` as the same account (`kept`, the last run's result, with its
// `read_day`) is not read again that day: it is judged against the gate as it reads now. Only a read
// the gate counted is kept, and only while gh's identity for that account (identityOf) is unchanged: a
// mismatch holds review and fix tries, so switching gh to an account the gate counts shows at once.
const REVIEWER_CMD =['gh', 'api', 'user', '--jq', '.login'];
async function reviewerCheck(env, timeoutMs, retryMs, { kept = null, today = null, now = Date.now() } = {}) {
  let gate, acct;
  try { gate = E.gateReviewers(); } catch (e) { return { ok: false, kind: 'config', why: e.message, fix: 'correct §4 Gate reviewers with /desk-update' }; }
  if (!gate) return null;
  try { acct = E.reviewAccount(); } catch (e) { return { ok: false, kind: 'config', gate, why: e.message, fix: 'correct §4 Review account with /desk-update' }; }
  const who = acct ? `${acct.login} (GH_CONFIG_DIR=${acct.dir})` : 'your default gh login';
  // As review-post.mjs posts: the account's config directory with no token, else gh as it stands.
  const cmdEnv = acct ? accountEnv(acct, env) : undefined;
  const run = () => runCommand(REVIEWER_CMD, timeoutMs, cmdEnv, true);
  const identity = identityOf(cmdEnv ?? env);
  const reuse = !!today && kept?.ok === true && kept.read_day === today && kept.who === who && kept.identity === identity && !!kept.login;
  let r = reuse ? { ok: true, out: kept.login } : await run();
  const read = { read_day: reuse ? kept.read_day : today, identity, ...(reuse ? { kept: true } : {}) };
  if (!r.ok && r.kind === 'network') { await new Promise((res) => setTimeout(res, retryMs)); r = { ...(await run()), retried: true }; }
  // The account's API limit used up is no sign-in: noted, never told, and it clears at its reset.
  if (!r.ok && r.limited) return { ok: false, kind: 'limit', gate, who, why: `gh api user as ${who}: the GitHub API limit is used up`, reset: await ghLimitReset(timeoutMs, cmdEnv, now) };
  if (!r.ok) {
    const fix = r.kind === 'network' ? "check this machine's connection to GitHub; it is not reaching it, which is not a sign-in"
      : r.kind === 'server' ? 'none needed: GitHub answered with a server error, which is not a sign-in, and a later pass reads it again'
      : acct ? `sign it in, in another terminal: GH_CONFIG_DIR=${acct.dir} gh auth login` : 'gh auth login';
    return { ok: false, kind: r.kind ?? 'auth', gate, who, why: `gh api user as ${who} failed: ${r.why}`, fix };
  }
  const login = String(r.out ?? '').split('\n')[0].trim();
  if (gate.some((g) => g.toLowerCase() === login.toLowerCase())) return { ok: true, gate, login, who, ...read };
  return { ok: false, kind: 'mismatch', gate, login, who, ...read,
    why: `the review gate counts ${gate.join(', ')}; desk posts verdicts as ${login || '(no login read)'}`,
    fix: `set §4 Review account to ${gate.length === 1 ? gate[0] : `one of ${gate.join(', ')}`} with its gh config directory, or add ${login || 'that login'} to the gate's reviewer list and to §4 Gate reviewers` };
}

// ---- the repo's self-hosted runners and deploy workflows, read through the Actions API ------------
const RUNNER_WAIT_MS = 15 * 60 * 1000;
const RUNNER_MAX_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
// How long a missing runner, last read at `checked`, still pauses merges while no later read succeeds
// (the checks off, or the Actions API refusing): past it the pause lapses rather than holding for good.
export const RUNNER_HOLD_MS = 2 * HEALTH_TTL_MS;
const PAGE = 100;
// The oldest unfinished runs whose jobs are read, queued before in-progress and JOB_READS_AT_ONCE at a
// time, so a long queue costs a bounded number of calls.
const QUEUED_RUNS_READ = 5;
const JOB_READS_AT_ONCE = 5;
// How many more runs in progress are read for a runner at work, where GitHub refuses the runner list.
const RUNNING_RUNS_READ = 20;
const DEPLOY_WORKFLOW = /deploy/i;
// How long a deploy read (deployCheck, at its `checked`) is used again rather than read.
export const DEPLOY_TTL_MS = 10 * 60 * 1000;
// While the runner check fails, how long the checks' last run stands before a pass runs them again.
export const RUNNER_RERUN_MS = 10 * 60 * 1000;
// The repo-wide record of the runner check, beside every batch's state, which each batch's merge
// driver reads (merge-driver.sh), so one batch's finding pauses them all. Its `read` is the last
// Actions read, which every batch of the repo uses for RUN_LIST_TTL_MS rather than reading again.
const readRunnerFile = (state) => readRunnerRecord(runnerFile(state));
// A stored read and a batch's finding never overwrite each other (run-lists.mjs updateRunnerRecord).
const updateRunnerFile = (state, change) => updateRunnerRecord(runnerFile(state), change);
// Held while one pass reads the Actions API, so a pass starting meanwhile waits for its read.
const runnerReadLock = (state) => `${runnerFile(state)}.reading`;
const RUNNER_READ_WAIT_MS = 2 * 60 * 1000;
const uniqueSets = (sets) => [...new Map(sets.map((l) => [l.join(), l])).values()];
async function ghRead(path, timeoutMs) {
  const r = await runCommand(['gh', 'api', path], timeoutMs, undefined, true);
  const name = path.split('?')[0];
  if (!r.ok) return { why: `gh api ${name} failed: ${r.why}`, ...(r.denied ? { denied: true } : {}) };
  try { return { v: JSON.parse(r.out || '{}') }; } catch { return { why: `gh api ${name} did not answer JSON` }; }
}
const unreadCut = (read, eligible) => ({ ok: null, why: `read the jobs of only the oldest ${read} of ${eligible} runs waiting ${RUNNER_WAIT_MS / 60000} minutes or more` });
const queuedAt = (x) => Date.parse(x?.created_at ?? x?.started_at ?? '');
const staleRun = (run, now) => now - queuedAt(run) > RUNNER_MAX_WAIT_MS;
// The label sets a held missing-runner record waits on: its `blocked`, or for an older record with one
// stuck job its `labels`; null otherwise, which keeps a cut read unread, and for one that pauses no merge.
const heldSets = (rec) => {
  if (rec?.pauses === false) return null;
  if (Array.isArray(rec?.blocked) && rec.blocked.length) return rec.blocked;
  return rec?.waiting === 1 && Array.isArray(rec.labels) ? [rec.labels] : null;
};

// The runs whose jobs a read at `now` reads: the oldest QUEUED_RUNS_READ of those that have waited
// RUNNER_WAIT_MS and at most RUNNER_MAX_WAIT_MS, queued before in-progress.
const choose = (runs, now) => runs.filter((r) => !staleRun(r, now) && now - queuedAt(r) >= RUNNER_WAIT_MS)
  .sort((a, b) => (b.queued === true) - (a.queued === true) || queuedAt(a) - queuedAt(b)).slice(0, QUEUED_RUNS_READ); // cut-ok: a list

// What a self-hosted job keeps of its run: its id, workflow file, head commit and the PRs it is for.
const runOf = (run) => ({ run: run.id, path: run.path ?? null, sha: run.head_sha ?? null, prs: runPrs(run) });

// The self-hosted jobs of `runs` queued and kept by `keep`, JOB_READS_AT_ONCE runs at a time, and the
// labels of each one a runner is on. -> { jobs, running } or { why } where a read failed.
async function readJobs(repo, runs, keep, timeoutMs) {
  const jobs = [], running = [];
  for (let i = 0; i < runs.length; i += JOB_READS_AT_ONCE) {
    const batch = runs.slice(i, i + JOB_READS_AT_ONCE);
    const read = await Promise.all(batch.map((run) => ghRead(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=${PAGE}`, timeoutMs)));
    const failed = read.find((j) => j.why);
    if (failed) return { why: failed.why };
    read.forEach((j, n) => {
      for (const job of [].concat(j.v.jobs ?? [])) {
        const labels = lowered(job.labels);
        if (job.status === 'in_progress' && job.runner_name && selfHosted(labels)) running.push(labels);
        if (job.status === 'queued' && keep(job) && selfHosted(labels)) {
          jobs.push({ name: job.name, labels, created_at: job.created_at ?? null, started_at: job.started_at ?? null, html_url: job.html_url ?? null, workflow: batch[n].name ?? job.workflow_name ?? null, ...runOf(batch[n]) });
        }
      }
    });
  }
  return { jobs, running };
}
// The Actions read `read` with the repo's `runners` on it, or { why } where a read failed. Where GitHub
// refuses that list, `unlisted` says why and runnerCheck judges the runners by the jobs instead, so up to
// RUNNING_RUNS_READ runs in progress are read too, those of the queued jobs' workflows first: a runner on
// a job of one is up.
async function withRunners(repo, read, keep, timeoutMs) {
  const rr = await ghRead(`repos/${repo}/actions/runners?per_page=${PAGE}`, timeoutMs);
  if (!rr.why) return { ...read, runners: [].concat(rr.v.runners ?? []).map((r) => ({ name: r.name, status: r.status, labels: lowered(r.labels) })) };
  if (!rr.denied) return { why: rr.why };
  const paths = new Set(read.jobs.map((j) => j.path));
  const more = read.runs.filter((r) => !r.queued && !read.jobsOf.includes(r.id) && !staleRun(r, Date.parse(read.at)))
    .sort((a, b) => paths.has(b.path) - paths.has(a.path)).slice(0, RUNNING_RUNS_READ); // cut-ok: a list
  const { jobs, running, why } = await readJobs(repo, more, keep, timeoutMs);
  if (why) return { why };
  return { ...withJobs(read, more, jobs, running), unlisted: rr.why };
}
const withJobs = (read, runs, jobs, running) => ({ ...read, jobsOf: [...read.jobsOf, ...runs.map((r) => r.id)], jobs: [...read.jobs, ...jobs], running: [...read.running ?? [], ...running] });

// One read of the repo's Actions, kept for up to ttlMs, so it holds every unfinished run and
// self-hosted queued job that will have waited RUNNER_WAIT_MS within that time: `runs` ({ id, name,
// created_at, queued }), `jobsOf` the ids of the runs whose jobs were read (those a read now chooses,
// then the next to wait, up to QUEUED_RUNS_READ), `jobs` those jobs, `running` the labels of each job there
// a self-hosted runner is on, and the runners, read whenever a job was kept or a run was left unread
// (withRunners). Each pass applies the wait with its own clock (runnerCheck).
// -> { at, runs, jobsOf, jobs, running, runners, unlisted } or { why } where a read failed.
// The read is dated by its oldest run list, as a list may be one stored by an earlier pass (run-lists.mjs).
async function readActions(repo, state, now, timeoutMs, ttlMs) {
  const soon = (x) => now + ttlMs - queuedAt(x) >= RUNNER_WAIT_MS;
  // A run is in progress once any of its jobs started, while a later job still waits for its runner.
  // A queued run has a job waiting by definition, so queued runs are read before in-progress ones.
  const candidates = [];
  let at = now;
  for (const status of ['queued', 'in_progress']) {
    const runs = await runList(repo, status, state, now, timeoutMs, ttlMs);
    if (runs.why) return { why: runs.why };
    at = Math.min(at, runs.at);
    candidates.push(...runs.runs.filter(soon).map((r) => ({ ...r, queued: status === 'queued' }))
      .sort((a, b) => queuedAt(a) - queuedAt(b)));
  }
  const eligible = candidates.filter((r) => !staleRun(r, now));
  const old = choose(eligible, now);
  for (const r of eligible.filter((x) => !old.includes(x))) if (old.length < QUEUED_RUNS_READ) old.push(r);
  const { jobs, running, why } = await readJobs(repo, old, soon, timeoutMs);
  if (why) return { why };
  // Keep skipped runs so each batch can name them when it uses this read.
  const runs = candidates.map((r) => ({ id: r.id, name: r.name ?? null, created_at: new Date(queuedAt(r)).toISOString(), queued: r.queued, path: r.path ?? null, head_sha: r.head_sha ?? null, prs: runPrs(r) }));
  const read = { at: new Date(at).toISOString(), runs, jobsOf: old.map((r) => r.id), jobs, running, runners: null };
  return jobs.length || eligible.length > old.length ? withRunners(repo, read, soon, timeoutMs) : read;
}

// The repo's run list of `status`: the one stored under ttlMs ago, else read and stored at once, so a
// read after it that fails (a jobs or runners read) does not cost this list a second read.
// -> { at (ms), runs } or { why }.
async function runList(repo, status, state, now, timeoutMs, ttlMs) {
  const file = runnerFile(state);
  const stored = storedRunList(file, status, { now, perPage: PAGE, ttlMs });
  if (stored) return stored;
  const r = await ghRead(runListPath(repo, status, PAGE), timeoutMs);
  if (r.why) return { why: r.why };
  const runs = [].concat(r.v.workflow_runs ?? []);
  if (ttlMs > 0) storeRunList(file, status, runs, { now, perPage: PAGE });
  return { at: now, runs };
}

// The runs a read at `now` would choose whose jobs the stored read did not read: a run that has come
// to wait since it was made. Its jobs are read onto the stored read (topUp), not the whole read again.
const unreadChosen = (read, now) => choose(read.runs, now).filter((run) => !read.jobsOf.includes(run.id));
async function topUp(repo, read, runs, timeoutMs, ttlMs) {
  const keep = (x) => Date.parse(read.at) + ttlMs - queuedAt(x) >= RUNNER_WAIT_MS;
  const { jobs, running, why } = await readJobs(repo, runs, keep, timeoutMs);
  if (why) return { why };
  const next = withJobs(read, runs, jobs, running);
  return read.runners === null && !read.unlisted && jobs.length ? withRunners(repo, next, keep, timeoutMs) : next;
}

// A stored read is fresh while under ttlMs old and whole; a missing or unreadable one is read again.
// One stamped a little after this pass's clock was read by a pass that started later, and is fresh.
const freshRead = (rec, now, ttlMs) => {
  const r = rec?.read;
  const age = now - Date.parse(r?.at ?? '');
  return Math.abs(age) < ttlMs && Array.isArray(r.runs) && Array.isArray(r.jobsOf) && Array.isArray(r.jobs) && (r.runners === null || Array.isArray(r.runners)) ? r : null;
};
const pause = (ms) => new Promise((res) => setTimeout(res, ms));

// The repo's Actions read, shared by every batch of the repo on this machine: the stored one while
// fresh with every chosen run's jobs read, otherwise one pass under runnerReadLock reads the jobs it
// lacks, or the whole read once stale, and a pass finding the lock held waits for that and uses it. A
// failed read is not stored, so the next pass reads again. ttlMs 0 reads every time.
async function sharedRead(repo, state, now, timeoutMs, ttlMs) {
  if (!(ttlMs > 0)) return readActions(repo, state, now, timeoutMs, ttlMs);
  const lockDir = runnerReadLock(state);
  const until = Date.now() + RUNNER_READ_WAIT_MS;
  const usable = (r) => (r && !unreadChosen(r, now).length ? r : null);
  for (;;) {
    const stored = usable(freshRead(readRunnerFile(state), now, ttlMs));
    if (stored) return stored;
    if (tryLock(lockDir, { maxAgeMs: RUNNER_READ_WAIT_MS }) === true) {
      try {
        const fresh = freshRead(readRunnerFile(state), now, ttlMs);
        if (usable(fresh)) return fresh;
        const read = fresh ? await topUp(repo, fresh, unreadChosen(fresh, now), timeoutMs, ttlMs) : await readActions(repo, state, now, timeoutMs, ttlMs);
        if (!read.why) updateRunnerFile(state, (rec) => ({ ...(rec ?? {}), read }));
        return read;
      } finally { unlock(lockDir); }
    }
    if (Date.now() >= until) return readActions(repo, state, now, timeoutMs, ttlMs);
    await pause(200);
  }
}

// -> (job) => whether a §4 Required check needs that stuck job: its own name or its workflow's needs:
// chain, read at its run's commit (offline-runners.mjs requiredNeeds). True where the row or the workflow
// cannot be read, so an outage nobody can place still pauses the repo. Each commit's workflows are read
// once, and every read together takes timeoutMs at most.
function requiredWaits(repo, timeoutMs) {
  let required = null;
  try { required = E.configValues('required-checks'); } catch { /* unread: any job may be needed */ }
  if (!required) return () => true;
  const names = [].concat(required).filter((c) => !E.isNone(c));
  const until = Date.now() + timeoutMs, read = new Map();
  const run = (args) => {
    const left = until - Date.now();
    if (left <= 0) throw new Error('out of time');
    return execFileSync('gh', args, { encoding: 'utf8', timeout: left, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
  };
  const workflows = (sha) => {
    if (!read.has(sha)) read.set(sha, readWorkflows({ repo, ref: sha, run, cache: workflowsCache(E.cacheDir) }));
    return read.get(sha);
  };
  return (job) => {
    if (!names.length) return false;
    if (names.includes(job.name) || !job.sha || !job.path) return true;
    try { return requiredNeeds(job.name, job.path, names, workflows(job.sha)) ?? true; } catch { return true; }
  };
}

const waitingJob = (j) => ({ job: j.name, workflow: j.workflow, run: j.run ?? null, prs: j.prs ?? [], since: new Date(queuedAt(j)).toISOString() });
// The stuck jobs' runners, one per label set as offline-runners.mjs missingRunners reads them back, each
// since the first job found waiting on it: a set in `was`, the last read's, keeps its earlier time.
function missingSets(stuck, was, namesOf) {
  const sets = new Map();
  for (const j of stuck) sets.set(j.labels.join(', '), [...(sets.get(j.labels.join(', ')) ?? []), j]);
  return [...sets].map(([labels, jobs]) => {
    const waiting = jobs.map(waitingJob);
    const since = [...waiting.map((w) => w.since), was.find((x) => x.labels === labels)?.since].filter(Boolean).sort()[0];
    return { labels, required: jobs.some((j) => j.needed), ...namesOf(jobs[0].labels), since, jobs: waiting };
  });
}

// A job queued RUNNER_WAIT_MS or longer for a self-hosted runner while no online runner carries every
// label it asks for. -> { ok: true }, { ok: null, why } where a read failed, or, where a §4 Required
// check needs such a job (requiredWaits), { ok: false, runner, labels, job, workflow, url, since,
// waiting, why }: `runner` names the runners that would take it, or says none is registered. Each also
// carries `offline`, every missing runner whether or not a required check needs it (missingSets), with
// `offline_at`, where the read found one.
// `held` is every label set still pausing merges (heldSets): this batch's last good read's, and the
// repo-wide runner.json's, which any batch may have written. The Actions read is the repo's shared one
// (sharedRead, given as `read`), so each batch decides on the same read with its own held sets.
// `checked` is when the Actions read it decided on was made, which a stored read keeps.
// It reads workflow files with calls that block, so it runs once every other check has answered.
// Where GitHub refuses the runner list (`read.unlisted`), a job's runner is offline once the job has been
// queued `unlistedWait` ms and no runner is on a job with its labels. That fails the check whether or not
// a required check needs the job, with `pauses: false` where none does. With no such job it is unknown,
// and `cleared`, which drops the last finding, where the same read with a runner list
// would be ok.
function runnerCheck(repo, now, timeoutMs, held, { state, read, unlistedWait = UNLISTED_WAIT_MS }) {
  if (read.why) return { ok: null, why: read.why };
  const { unlisted } = read;
  // The wait is this pass's: the runs and jobs that have waited RUNNER_WAIT_MS by now.
  const waited = (x) => now - queuedAt(x) >= RUNNER_WAIT_MS;
  const skipped = read.runs.filter((r) => staleRun(r, now));
  const eligible = read.runs.filter((r) => !staleRun(r, now) && waited(r));
  const readOf = eligible.filter((r) => read.jobsOf.includes(r.id)).length;
  const jobs = read.jobs.filter(waited);
  const cut = eligible.length > readOf;
  const checked = read.at;
  const fine = { ok: true, checked, ...(skipped.length ? { why: `skipped runs queued over ${RUNNER_MAX_WAIT_MS / 86400000} days: ${skipped.map((r) => r.id).join(', ')}` } : {}) };
  const was = missingRunners(state, { maxAgeMs: RUNNER_HOLD_MS, now });
  const quiet = unlisted ? { ok: null, why: unlisted, checked, cleared: true } : fine;
  if (!jobs.length && !(cut && held)) return cut ? { ...unreadCut(readOf, eligible.length), checked } : quiet;
  const runners = read.runners ?? [];
  const online = (labels) => (unlisted ? runnerBusy(read.running, labels) : runnerOnline(runners, labels));
  const needed = requiredWaits(repo, timeoutMs);
  const waitingJobs = jobs.filter((job) => !online(job.labels) && (!unlisted || now - queuedAt(job) >= unlistedWait)).sort((a, b) => queuedAt(a) - queuedAt(b))
    .map((j) => ({ ...j, needed: needed(j) }));
  const namesOf = (labels) => {
    if (unlisted) return { runner: "desk cannot list the repo's runners", names: [] };
    const named = runners.filter((r) => runnerFits(r, labels));
    return { runner: named.length ? named.map((r) => `${r.name} (${r.status})`).join(', ') : `no runner registered on ${repo} with those labels`, names: named.map((r) => r.name) };
  };
  const missing = missingSets(waitingJobs, was, namesOf);
  // A runner past the cut is not known to be back, so a cut read keeps the ones it did not find. One that
  // found none leaves the record as it is, to lapse with its last good read as the pause does.
  const kept = cut ? was.filter((x) => !missing.some((m) => m.labels === x.labels) && !online(x.labels.split(', '))) : [];
  // The runs past the cut may wait on any of them, so each names how many there are and the PRs they are for.
  const past = eligible.filter((r) => !read.jobsOf.includes(r.id));
  const unread = past.length ? { unread: { runs: past.length, prs: [...new Set(past.flatMap((r) => r.prs ?? []))] } } : {};
  const offline = missing.length ? { offline: [...missing, ...kept].map(({ unread: _, ...x }) => ({ ...x, ...unread })), offline_at: checked } : {};
  const needing = waitingJobs.filter((j) => j.needed);
  // The held sets a cut read cannot show to be over: their jobs may sit past the cut.
  const still = cut ? (held ?? []).filter((set) => !unlisted || !online(set)) : [];
  const pauses = needing.length > 0;
  const stuck = unlisted && !pauses && !still.length ? waitingJobs : needing;
  // Runs past the cut may hold the stuck job, so a cut read that found none is unread, never ok (an ok
  // would lift a merge pause those jobs still need), unless every held outage's runner is back online.
  if (!stuck.length) return { ...(!cut || (held && held.every(online)) ? quiet : { ...unreadCut(readOf, eligible.length), checked }), ...offline };
  const job = stuck[0];
  const { runner, names } = namesOf(job.labels);
  const more = stuck.length > 1 ? `; ${stuck.length - 1} more job(s) wait the same way` : '';
  // Every distinct label set a stuck job waits on, so a later cut read lifts the pause only once each has a runner.
  // A cut read also keeps every held set: its job may sit past the cut, so only a full read drops one.
  const blocked = uniqueSets([...stuck.map((j) => j.labels), ...still]);
  const same = waitingJobs.filter((j) => j.labels.join() === job.labels.join());
  const byJobs = [`none has taken it: ${same.length} job(s) queued for that runner, the oldest since ${utcMinute(queuedAt(same[0]))}, so it reads as offline (desk cannot list the repo's runners: ${unlisted})`,
    ...(waitingJobs.length > same.length ? [`${waitingJobs.length - same.length} job(s) wait for other runners`] : []), ...(past.length ? [`${past.length} more waiting run(s) had their jobs left unread`] : [])].join('; ');
  return {
    ok: false, ...(pauses ? {} : { pauses }), ...(unlisted ? { unlisted } : {}), checked, ...offline, runner, names, labels: job.labels, blocked, job: job.name, workflow: job.workflow, url: job.html_url ?? null, since: new Date(queuedAt(job)).toISOString(), waiting: stuck.length,
    why: `job "${job.name}"${job.workflow ? ` of ${job.workflow}` : ''} has waited ${Math.floor((now - queuedAt(job)) / 60000)} min for a self-hosted runner labelled ${job.labels.join(', ')}, and ${unlisted ? byJobs : `none is online: ${runner}${more}`}`,
  };
}

// The priority a ticket desk files for the person sits at: the first §4 Priority below the top one that
// is not among §4 Priorities only you set, or null where the row lists none.
function filingPriority() {
  try {
    return highestFilable(priorityOf(E.configValues('jira-priority')).names, E.userOnlyPriorities(), 1);
  } catch { return null; }
}

// The default branch's latest completed run of each workflow whose name or file says deploy, kept where
// it failed. -> { ok, checked, failed: [{ workflow, id, sha, url, conclusion }] }, or { ok: null, why } where the read failed.
async function deployCheck(repo, branch, timeoutMs, now = Date.now()) {
  const r = await ghRead(`repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=${PAGE}`, timeoutMs);
  if (r.why) return { ok: null, why: r.why };
  const latest = new Map();
  for (const run of [].concat(r.v.workflow_runs ?? []).filter((x) => x.event !== 'pull_request')) {
    const was = latest.get(run.workflow_id);
    if (!was || Date.parse(run.created_at) > Date.parse(was.created_at)) latest.set(run.workflow_id, run);
  }
  const failed = [...latest.values()].filter((x) => DEPLOY_WORKFLOW.test(`${x.name ?? ''} ${x.path ?? ''}`) && FAILED.has(x.conclusion))
    .map((x) => ({ workflow: x.name ?? x.path, id: x.workflow_id, sha: x.head_sha, url: x.html_url, conclusion: x.conclusion }));
  return { ok: !failed.length, checked: new Date(now).toISOString(), failed };
}

// The follow-up ticket a failed deploy run is queued to be filed as.
function deployDraft(branch, d) {
  return { summary: `Deploy failing on ${branch}: ${d.workflow} at ${String(d.sha).slice(0, 9)}`, priority: filingPriority(), workflow: d.workflow, run: d.url, sha: d.sha };
}

export function readRecord(state) {
  try { return JSON.parse(readFileSync(healthFile(state), 'utf8')); } catch { return null; }
}
// readRecord's answer for a reader that changes nothing, parsed again only once health.json changes
// (parse-cache.mjs). Shared by every caller: read it, never change it.
export const seenRecord = (state) => parsedFile('health record', healthFile(state), () => readRecord(state));
// The checks a batch's last health run recorded as failing, by id: none recorded is none failing.
export const failingChecks = (state) => (seenRecord(state)?.failing ?? []).filter((id) => typeof id === 'string');

// The real call of a login whose sign-in passed: the one made under HEALTH_TTL_MS ago, kept in
// health.json's `calls` under `key`, or a new one. -> { refused: { status, why } | null, kept: { at } | null,
// taken }, `at` and `taken` when the API answered, `taken` null where it refused the call or gave no answer.
function realCall(key, login, env, prev, now) {
  const was = prev?.calls?.[key]?.at;
  const age = was ? now - Date.parse(was) : Infinity;
  if (age >= 0 && age < HEALTH_TTL_MS) return { refused: null, kept: { at: was }, taken: was };
  const p = probeNow({ login, env, timeoutMs: CALL_TIMEOUT_MS });
  const at = new Date().toISOString();
  return { refused: p.refused ?? null, kept: p.ok ? { at } : null, taken: p.ok || p.limit ? at : null };
}

// §4 Health fixes as the pass runs them: the items the row's grammar takes (config-schema.mjs
// parseHealthFixes), a refused one (sudo, a check named twice) never; none where the row is unset,
// `none` or unreadable. Each runs in the main checkout, else where the pass runs.
export function healthFixes() {
  try { return parseHealthFixes([].concat(E.configValues('health-fixes') ?? [])).fixes; } catch { return []; }
}
// The §4 Health fixes run that stands for check `id`'s failure streak, from the health.json records `recs`
// of the repo's batches, as the machine they check is one: the newest that did not clear it, unless the check
// has passed in any of them since (`ok_at`, when it last did), which ended the streak.
export function standingFix(recs, id) {
  const f = recs.map((r) => r?.fix_runs?.[id]).filter((x) => x && !x.passed).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return f && !passedSince(recs, id, f.at) ? f : null;
}
const passedSince = (recs, id, at) => recs.some((r) => Date.parse(r?.ok_at?.[id] ?? '') > Date.parse(at));
const repoRecords = (state, slug) => {
  let states = [];
  try { states = listBatches(slug).map((b) => b.state); } catch { /* this batch's alone */ }
  return [...new Set([state, ...states])].map(readRecord);
};
// When the records `recs` say check `id` last passed and its fix last ran, each batch's.
const fixMarks = (recs, id) => new Set(recs.flatMap((r) => [r?.fix_runs?.[id]?.at, r?.ok_at?.[id]]).filter(Boolean));
// The lock a pass holds while it runs check `id`'s fix, in the repo's own state folder, taken without
// blocking this run's other work: true, or false once `waitMs` has passed.
const fixLock = (state, id) => join(E.repoStateOf(state), `health-fix-${id}.lock.d`);
async function takeFixLock(dir, waitMs) {
  const until = Date.now() + waitMs;
  while (tryLock(dir) !== true) {
    if (Date.now() >= until) return false;
    await new Promise((r) => { setTimeout(r, 200); });
  }
  return true;
}
const fixCwd = () => { try { const root = E.repoRoot(); return root && existsSync(root) ? root : undefined; } catch { return undefined; } };

const REFUSED_ELSE = "if the call is still refused once signed in, the API is turning away this machine's connection (a Cloudflare page says so), which no sign-in fixes";
const dbCmd = (env = process.env) => ['docker', 'exec', perTicketDb(env).container, 'pg_isready'];
const DOCKER_PROBE = ['docker', 'ps', '-q'];
// A stopped container is started on the database check's second failing run in a row, the streak a
// remote check is told at, at most twice a local calendar day; pg_isready is then asked again up to
// four times, the retry delay apart, as it is after a §4 Health fixes command. A dry-run pass starts nothing.
const DB_RESTART_AFTER = 2;
const DB_RESTARTS_PER_DAY = 2;
const DB_READY_POLLS = 4;
// The day's restarts, { day, at }, in the repo's own state folder: every batch's pass checks the one
// container, so they share its allowance.
const restartsFile = (state) => join(E.repoStateOf(state), 'db-restarts.json');
// The times an allowance was used on local day `day`, from its { day, at } file, and its use now added.
function usedOn(file, day) {
  try {
    const r = JSON.parse(readFileSync(file, 'utf8'));
    return r?.day === day && Array.isArray(r.at) ? r.at : [];
  } catch { return []; }
}
function useOne(file, day, used, now) {
  const at = [...used, new Date(now).toISOString()];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ day, at })}\n`);
  return at;
}
const restartsOn = (state, day) => usedOn(restartsFile(state), day);
// Docker Desktop, started on WSL where `docker ps` fails without hanging (no docker CLI, which Docker
// Desktop's WSL integration provides, or no daemon), at most ENGINE_STARTS_PER_DAY times a local day
// for the repo, then `docker ps` asked every retry delay up to ENGINE_POLLS times. It is started in the
// tray (-Autostart, as Windows starts it at sign-in), so no dashboard window comes forward; where
// Windows' process list (tasklist.exe) shows it running already, it is not started again, and desk
// only waits for its daemon (DS-1497). That wait counts against the day's starts as a start does.
// Where tasklist.exe cannot tell (not found, or failing), it is not started either: a start while it
// runs brings its window forward (DS-1520). It is started only through wsl-tools.mjs
// launchWindowsProgram, which refuses any process but desk's own pass or supervisor run from the
// installed release (a test, a worker, a worktree's code) and logs each launch and refusal; a refused
// start is said, and docker is not waited for.
// -> null off WSL, else { ok, tried }: ok once docker answers, tried what was done and how it went.
const ENGINE_STARTS_PER_DAY = 3;
const ENGINE_POLLS = 12;
const DESKTOP_EXE = 'Docker Desktop.exe';
const engineStartsFile = (state) => join(E.repoStateOf(state), 'engine-starts.json');
export const engineStartsOn = (state, day) => usedOn(engineStartsFile(state), day);
// Whether Docker Desktop.exe is in Windows' process list: true or false from tasklist.exe's CSV (a
// row whose image name is it, or none), null where tasklist.exe is not found or fails, which does
// not start it (startEngine). A row is matched, not tasklist's "no tasks" message, which Windows words per locale.
export async function desktopRunning(env, timeoutMs) {
  const tl = windowsTool('tasklist.exe', { env });
  if (!tl) return null;
  const r = await runCommand([tl, '/FI', `IMAGENAME eq ${DESKTOP_EXE}`, '/FO', 'CSV', '/NH'], timeoutMs, undefined, true);
  if (!r.ok) return null;
  return String(r.out ?? '').split(/\r?\n/).some((l) => l.trim().toLowerCase().startsWith(`"${DESKTOP_EXE.toLowerCase()}",`));
}
export async function startEngine(env, timeoutMs, retryMs, why) {
  if (!isWsl(env)) return null;
  const exe = windowsTool(DESKTOP_EXE, { env });
  if (!exe) return { ok: false, tried: `docker did not answer (${why}), and Docker Desktop.exe was not found under ${automountRoot(env)}c/ to start it` };
  const running = await desktopRunning(env, timeoutMs);
  if (running === false) {
    const l = launchWindowsProgram(exe, ['-Autostart'], { caller: 'health.mjs startEngine', reason: `docker did not answer (${why}) and tasklist.exe does not list ${DESKTOP_EXE}` });
    if (!l.started) return { ok: false, tried: `docker did not answer (${why}); desk did not start Docker Desktop (${exe}): ${l.why}` };
  }
  let probe = { ok: false, why };
  let i = 0;
  for (; i < ENGINE_POLLS && !probe.ok; i++) {
    await new Promise((res) => setTimeout(res, retryMs));
    probe = await runCommand(DOCKER_PROBE, timeoutMs);
  }
  const did = running
    ? `Docker Desktop (${exe}) was already running (tasklist.exe shows it), so desk did not start it again and waited for its daemon`
    : running === null
    ? `desk could not tell from Windows' process list (tasklist.exe not found or failing) whether Docker Desktop (${exe}) runs, so it did not start it and waited for its daemon`
    : `desk started Docker Desktop (${exe}) in the tray (-Autostart) through Windows interop`;
  return probe.ok
    ? { ok: true, tried: `docker did not answer (${why}), so ${did}, and docker answered after ${i} check(s)` }
    : { ok: false, tried: `docker did not answer (${why}), so ${did}, and docker still did not answer after ${i} check(s) (${probe.why})` };
}
// The §4 Local services, started in the main checkout's compose project, as a worker may start them
// (worker-settings.mjs): -> null where the row names none, else { ok, tried }.
async function startServices(env, timeoutMs) {
  let services = [];
  try { services = E.localServiceNames(E.configValues('local-services')).services; } catch { /* row unreadable: none to start */ }
  if (!services.length) return null;
  let root = null;
  try { root = E.repoRoot(); } catch { /* §2 Primary repo root unset */ }
  const { files } = E.composeStack(root);
  if (!files) return { ok: false, tried: `the §4 Local services (${services.join(', ')}) were not started: the main checkout has no compose file desk can name` };
  const r = await runCommand(['docker', 'compose', ...files.flatMap((f) => ['-f', f]), 'up', '-d', '--no-recreate', '--no-deps', ...services], timeoutMs * 3);
  return r.ok ? { ok: true, tried: `desk started the §4 Local services (${services.join(', ')})` }
    : { ok: false, tried: `desk could not start the §4 Local services (${services.join(', ')}): ${r.why}` };
}

// The engine behind a hung `docker ps`, named from the current context, which docker reads locally
// without asking the engine: OrbStack for its own context, else the context's name.
async function engineName(timeoutMs) {
  const r = await runCommand(['docker', 'context', 'show'], timeoutMs, undefined, true);
  const ctx = r.ok ? String(r.out ?? '').split('\n')[0].trim() : '';
  // The `default` context names no engine of its own.
  return !ctx || ctx === 'default' ? 'Docker' : /^orbstack$/i.test(ctx) ? 'OrbStack' : ctx;
}
const notResponding = (r) => `Docker not responding: restart ${r.engine}`;
// `which` names the database container(s) where the caller knows better than this repo's config (the
// Health screen, one row for several repos).
export const fixOf = (id, r, which) => {
  if (id === 'disk') return `free space on ${r.path ?? 'the worktrees disk'}`;
  if (id === 'database' && r.engine) return `${notResponding(r)} (docker ps timed out); the queued tickets spawn on the first pass it answers`;
  const container = () => which ?? `the container ${r.container ?? perTicketDb().container}`;
  if (id === 'database' && r.capped) return `start Docker and ${container()}; desk restarted it ${DB_RESTARTS_PER_DAY} times today, its limit, and restarts it again no sooner than tomorrow; the queued tickets spawn on the first pass it answers`;
  if (id === 'database') return `start Docker and ${container()}; the queued tickets spawn on the first pass it answers`;
  if (r.kind === 'network') return `check this machine's connection to ${byId[id].name}; it is not reaching it, which is not a sign-in`;
  if (r.kind === 'server') return `none needed: ${byId[id].name} answered with a server error, which is not a sign-in, and a later pass checks it again`;
  if (r.refused) return `${byId[id].fix}; ${REFUSED_ELSE}`;
  return byId[id].fix;
};
const label = (id) => {
  const cmd = id === 'database' ? dbCmd() : byId[id].cmd;
  return `${byId[id].name}${cmd ? ` (${cmd.join(' ')})` : ''}`;
};

// What desk tried for a failing check (its remedy), in one sentence, or ''.
export const triedOf = (r) => (Array.isArray(r?.tried) && r.tried.length ? `Desk tried: ${r.tried.join('; ')}.` : '');
const stallOf = (id, r) => `health: ${label(id)} failed: ${r.why} — ${triedOf(r) ? `${triedOf(r)} ` : ''}fix: ${fixOf(id, r)}; no new worker starts until it passes`;
const pushOf = (slug, id, r) => ({ key: `health:${slug}:${id}`, text: `desk ${slug}: the ${byId[id].name} check is failing (${r.why}), so no new worker starts.${triedOf(r) ? ` ${triedOf(r)}` : ''} Fix: ${fixOf(id, r)}` });

// A local check found failing outside the checks, as worktree setup not reaching Postgres: recorded
// as failing in <state>/health.json, so the next pass runs the checks afresh rather than reusing a
// passing run, and returned as this pass's health line, stall and push, so the hold starts now.
export function markFailed(id, why, { state = E.stateDir(), slug = E.repoSlug(), now = Date.now() } = {}) {
  const prev = readRecord(state) ?? {};
  const r = { ok: false, why };
  const failing = [...new Set([...(prev.failing ?? []), id])];
  const streak = { ...(prev.streak ?? {}), [id]: { kind: 'auth', n: (prev.streak?.[id]?.n ?? 0) + 1 } };
  const at = new Date(now).toISOString();
  const since = { ...(prev.since ?? {}), [id]: prev.since?.[id] ?? at };
  const holding = [...new Set([...(prev.holding ?? []), id])];
  const fixes = { ...(prev.fixes ?? {}), [id]: fixOf(id, r) };
  // The others failing already keep their count: this is no run of theirs.
  const runs = { ...Object.fromEntries(Object.entries(prev.failing_runs ?? {}).filter(([f]) => failing.includes(f) || (f === 'reviewer' && prev.reviewer?.ok === false))), ...failingRuns(prev, [id], now) };
  mkdirSync(state, { recursive: true });
  writeFileSync(healthFile(state), `${JSON.stringify({ ...prev, at, results: { ...(prev.results ?? {}), [id]: r }, failing, holding, since, fixes, streak, failing_runs: runs }, null, 2)}\n`);
  return {
    line: `health: ${failing.length} check(s) failing — ${failing.join(', ')} — holding new spawns (${id} failed during worktree setup)`,
    stall: stallOf(id, r),
    push: pushOf(slug, id, r),
  };
}

// How many runs in a row each failing check has failed, whatever its kind, and since when, by check id:
// { <id>: { n, since } }, kept in health.json's `failing_runs` for the Health screen. Unlike the
// streak, it counts the checks that hold no spawn (the browser) too. A check in `skipped` (a server
// error waiting on its backoff) did not run, so it keeps its count.
function failingRuns(prev, failing, now, skipped = new Set()) {
  return Object.fromEntries(failing.map((id) => {
    const was = prev?.failing_runs?.[id];
    if (was && skipped.has(id)) return [id, was];
    return [id, { n: (was?.n ?? 0) + 1, since: was?.since ?? new Date(now).toISOString() }];
  }));
}

// How many runs in a row each failure has lasted, by check id (and `network` for every remote check
// failing together, one of them unreachable). A failure of another kind than last run's starts again at 1.
function nextStreak(prev, units) {
  const was = prev?.streak ?? Object.fromEntries((prev?.failing ?? []).map((id) => [id, { kind: prev.results?.[id]?.kind ?? 'auth', n: 1 }]));
  return Object.fromEntries(units.map(({ key, kind }) => [key, { kind, n: was[key]?.kind === kind ? was[key].n + 1 : 1 }]));
}

// The GitHub mirror's notes for the health line, read from its last cycle (mirror/mirror.mjs): the App
// token unavailable, so every mirror read spends the gh login's bucket, or each repo read on the gh login
// and why. None while no mirror daemon runs, or it is off. They hold nothing.
export function mirrorAppNotes({ root = mirrorRoot(), now = Date.now() } = {}) {
  const m = readMirror(root);
  if (!daemonRunning(m, { now }) || m.on === false) return [];
  const a = readApp(root);
  if (!a) return [];
  if (!a.available) return [`GitHub mirror: the App token is unavailable (${a.why ?? 'not yet read'}), so every mirror read uses the gh login`];
  const login = Object.entries(a.repos ?? {}).filter(([, r]) => r?.via === 'login');
  return login.length ? [`GitHub mirror: ${login.map(([repo, r]) => `${repo} reads on the gh login (${r.why ?? 'no App token'})`).join('; ')}`] : [];
}

// The GitHub mirror's relay note for the health line (mirror/events.mjs): while it reads a relay queue
// but polls, why. None while no mirror daemon runs, it is off, it reads no relay queue, or it is on
// the relay's events. It holds nothing.
export function mirrorEventsNotes({ root = mirrorRoot(), now = Date.now() } = {}) {
  const m = readMirror(root);
  if (!daemonRunning(m, { now }) || m.on === false || m.events?.mode !== 'polling') return [];
  return [`GitHub mirror: polling, not on relay events, since ${m.events.since ?? m.started_at} (${m.events.why ?? 'no reason recorded'})`];
}

// The GitHub mirror's item for this repo while its snapshot has failed for 30 minutes or
// more in a row (mirror/store.mjs snapshotFailing): { stall, push }, or null. None while no mirror
// daemon runs, or it is off; it clears on the first snapshot that answers. It holds nothing.
export function mirrorSnapshotItem(slug, { root = mirrorRoot(), now = Date.now() } = {}) {
  const m = readMirror(root);
  if (!daemonRunning(m, { now }) || m.on === false) return null;
  const r = readRepo(slug, root);
  const f = snapshotFailing(r, now);
  if (!f) return null;
  const what = `the GitHub mirror's snapshot of ${r.repo ?? slug} has failed ${f.failures} time${f.failures === 1 ? '' : 's'} in a row since ${f.since} (last: ${f.error}); it is tried again at ${f.next_try_at}, backing off up to 30 minutes`;
  return {
    stall: `health: ${what} — reads of its PRs from the mirror stay stale until one answers; nothing is held`,
    push: { key: `health:${slug}:mirror-snapshot`, text: `desk ${slug}: ${what}. Reads of its PRs from the mirror stay stale until a snapshot answers; nothing is held` },
  };
}

// The repo's merge driver's sweep list failing (merge-driver-repo.sh list_failed, which keeps
// <repo state>/merge-list-failing.json): one item while it has failed for MERGE_LIST_ALERT_MS or more in a
// row, naming the repo, gh's last error and the failure count: { stall, push }, or null. None once a list
// answers (the driver removes the record), nor from a record not written in MERGE_LIST_STALE_MS, which
// no running driver keeps. It holds nothing: the sweep's batches list their own PRs meanwhile.
export const MERGE_LIST_ALERT_MS = 30 * 60 * 1000;
export const MERGE_LIST_STALE_MS = 15 * 60 * 1000;
export const mergeListFile = (state) => join(E.repoStateOf(state), 'merge-list-failing.json');
export function mergeListItem(slug, state, { now = Date.now() } = {}) {
  let r;
  try { r = JSON.parse(readFileSync(mergeListFile(state), 'utf8')); } catch { return null; }
  const since = Date.parse(r?.since ?? ''), at = Date.parse(r?.at ?? '');
  if (!Number.isFinite(since) || !Number.isFinite(at) || now - since < MERGE_LIST_ALERT_MS || now - at > MERGE_LIST_STALE_MS) return null;
  const n = Number(r.failures) || 0;
  const what = `the merge driver could not list ${r.repo ?? slug}'s open PRs ${n} time${n === 1 ? '' : 's'} in a row since ${r.since} (last: ${r.error ?? 'no error text'})`;
  const then = 'each batch lists its own PRs meanwhile, unless GitHub\'s rate limit is spent, when nothing merges until it resets; the merge driver log has each failure';
  return {
    stall: `health: ${what} — ${then}`,
    push: { key: `health:${slug}:merge-list`, text: `desk ${slug}: ${what}. ${then[0].toUpperCase()}${then.slice(1)}` },
  };
}

// The GitHub mirror red while the machine profile has it on and its last heartbeat (mirror.json
// cycle_at) is over HELD_MS old, or it has never beaten: { note, stall, push } naming the heartbeat's
// age, or null. None while the mirror is off. It holds nothing.
export function mirrorHeartbeatItem(slug, { root = mirrorRoot(), now = Date.now() } = {}) {
  if (!mirrorIsOn()) return null;
  const at = readMirror(root)?.cycle_at;
  const age = now - Date.parse(at ?? '');
  if (age <= HELD_MS) return null;
  const what = Number.isFinite(age) ? `the GitHub mirror's last heartbeat was ${Math.round(age / 60000)} min ago (${at})` : 'the GitHub mirror has never beaten on this computer';
  const fix = 'start it again (node ~/.claude/desk/bin/mirror/mirror.mjs install)';
  return {
    note: `GitHub mirror red: ${what}`,
    stall: `health: ${what}, over ${HELD_MS / 60000} minutes — fix: ${fix}; reads from the mirror stay stale until it beats again; nothing is held`,
    push: { key: `health:${slug}:mirror`, text: `desk ${slug}: ${what}, so reads from the mirror stay stale. Fix: ${fix}; nothing is held` },
  };
}

// Run the checks, or reuse the last run's results while they all passed under 15 minutes ago, and
// say what a pass does with them: `failing` holds spawns, `line` is the report's one health line,
// `stalls` the lines naming each failure told to the person and its fix, `push` one entry for each,
// and `unconfirmed` the remote failures rechecked before they are told. `mayFix`: the only check ids whose
// §4 Health fixes command this run may run, every one without it. `fixedElsewhere`: the checks whose fix this
// run left out, as it had run already this streak, or another batch's pass was at it.
export async function health({ state = E.stateDir(), slug = E.repoSlug(), now = Date.now(), env = process.env, mayFix = null } = {}) {
  if (/^off$/i.test(env.AUTOPILOT_HEALTH_CHECKS ?? '')) {
    // The budget hold is the machine row's, not a check, so the switch leaves it standing.
    return { off: true, failing: [], holding: [], budgetHold: budgetHold(env, { now, state }), recovered: [], unconfirmed: [], stalls: [], push: [], reviewer: null, line: 'health: checks off (AUTOPILOT_HEALTH_CHECKS=off)' };
  }
  const reviewerWanted = (() => { try { return E.gateReviewers() != null; } catch { return true; } })();
  const skip = Object.fromEntries(CHECKS.map((c) => [c.id, notRequired(c.id)]).filter(([, why]) => why));
  const wanted = CHECKS.map((c) => c.id).filter((id) => !skip[id]);
  const prev = readRecord(state);
  const age = prev ? now - Date.parse(prev.at) : Infinity;
  // The Claude default and the login this repo is pinned to, where the file lists it in its own folder
  // (logins.mjs), checked as the default is: a subscription no work here runs on is not checked. A
  // listed row whose folder does not exist is a row to remove or sign in, told apart from the
  // sign-outs. A folder the file does not list counts only once signed in, so it is not told as signed out.
  const listed = (() => { try { return readSubscriptions(E.subscriptionsPath()).logins.filter((l) => l.tool === 'claude' && l.configDir && inUse(l)); } catch { return []; } })();
  const missing = listed.filter((l) => !isDir(l.dir));
  const pinned = (() => { try { return workLoginDirs((subs) => [E.thisRepoSubscription({ repoSubscription }, subs, env)]); } catch { return new Set(); } })();
  const others = listed.filter((l) => isDir(l.dir) && pinned.has(l.dir));
  // And the login the pass's own headless sessions start on, listed or not, where it is not this run's own
  // (null, covered by the `claude` check): one refused is held until this check passes (refusedSince).
  const session = (() => { try { return callLogin({ env, now, fixed: true }).login; } catch { return null; } })();
  if (session && isDir(session.dir) && !others.some((l) => l.dir === session.dir)) others.push(session);
  const reusedLogins = others.every((l) => prev?.logins?.[loginKey(l)]?.ok);
  const runnerRerun = env.DESK_HEALTH_RUNNER_RERUN_MS != null && Number(env.DESK_HEALTH_RUNNER_RERUN_MS) >= 0 ? Number(env.DESK_HEALTH_RUNNER_RERUN_MS) : RUNNER_RERUN_MS;
  const reused = age >= 0 && age < HEALTH_TTL_MS && wanted.every((id) => prev.results?.[id]?.ok) && reusedLogins
    && (reviewerWanted ? prev.reviewer?.ok === true : !prev.reviewer)
    // A missing runner pauses merges, so the checks run again once RUNNER_RERUN_MS has passed until it clears.
    && (prev.runner?.ok !== false || age < runnerRerun);
  const repo = (() => { try { return E.ghRepo(); } catch { return null; } })();
  // §0 Default branch, never defaultBranch(), which a named batch sets to its base.
  const branch = (() => { try { return E.configValue('default-branch') || 'main'; } catch { return null; } })();
  let results;
  let loginResults;
  let reviewer = null;
  let runner = null;
  let deploy = null;
  let at;
  // A missing runner is kept only while its last good read is under RUNNER_HOLD_MS old.
  const holdsRunner = (rec) => rec?.ok === false && now - Date.parse(rec.checked ?? '') < RUNNER_HOLD_MS;
  // The repo-wide record as this run's runner read found it, and whether that read answered.
  let shared = null;
  let runnerAnswered = false;
  // The missing runners this run's read named, which a read cut short gives with no answer on merges.
  let cutOffline = null;
  const calls = {};
  // When each check run now last answered. Batches' passes overlap, so which came first, one's check passing
  // or another's fix, is told by these times and never by when either run started.
  const answeredAt = {};
  // When the API took the real call that Claude's pass rests on, which may be an earlier run's.
  let callTaken = null;
  // The §4 Health fixes run for each check's current failure streak, and the checks whose fix ran now.
  const fixRuns = {};
  const fixedNow = [];
  const fixedElsewhere = [];
  // A server error whose retry is not yet due is not run again: its last result stands. So does the
  // GitHub login check's, while ghKept.
  let waiting = new Set();
  let ghKeptNow = false;
  // Since when check `id` has failed, from this batch's last record: null where it did not fail then, or
  // has passed in another of the repo's batches since.
  // `recs` is read again before each fix, `before` is as this run's checks began.
  const before = repoRecords(state, slug);
  let recs = before;
  const failedSince = (id) => (prev?.failing?.includes(id) && prev.since?.[id] && !passedSince(recs, id, prev.since[id]) ? prev.since[id] : null);
  // The database container's restarts on today's local date, and which failing run in a row this
  // would be for the database check.
  const today = localDay(new Date(now));
  const restarts = restartsOn(state, today);
  const dbRun = (prev?.streak?.database?.n ?? (prev?.failing?.includes('database') ? 1 : 0)) + 1;
  const restartDue = dbRun >= DB_RESTART_AFTER && !env.AUTOPILOT_DRY_RUN;
  let restartedNow = false;
  const engineStarts = engineStartsOn(state, today);
  const remedy = { engine: !env.AUTOPILOT_DRY_RUN && engineStarts.length < ENGINE_STARTS_PER_DAY, services: !env.AUTOPILOT_DRY_RUN };
  if (reused) {
    ({ results, at, logins: loginResults = {} } = prev);
    reviewer = reviewerWanted ? prev.reviewer : null;
    runner = prev.runner ?? null;
    deploy = prev.deploy ?? null;
  } else {
    const timeoutMs = Number(env.DESK_HEALTH_TIMEOUT_MS) > 0 ? Number(env.DESK_HEALTH_TIMEOUT_MS) : CHECK_TIMEOUT_MS;
    const retryMs = env.DESK_HEALTH_RETRY_MS != null && Number(env.DESK_HEALTH_RETRY_MS) >= 0 ? Number(env.DESK_HEALTH_RETRY_MS) : RETRY_DELAY_MS;
    const runnerTtl = env.DESK_RUNNER_READ_TTL_MS != null && Number(env.DESK_RUNNER_READ_TTL_MS) >= 0 ? Number(env.DESK_RUNNER_READ_TTL_MS) : RUN_LIST_TTL_MS;
    waiting = new Set(wanted.filter((id) => prev?.results?.[id]?.kind === 'server' && now < Date.parse(prev.backoff?.[id]?.next ?? '')));
    if (wanted.includes('gh') && ghKept(prev, now, identityOf(env))) { waiting.add('gh'); ghKeptNow = true; }
    const due = wanted.filter((id) => !waiting.has(id));
    const heldRunner = holdsRunner(prev?.runner) ? prev.runner : null;
    // A cut read keeps the sets every batch holds, not just this one's: the pause it may lift is the
    // repo-wide runner.json, which another batch's read may have written.
    shared = readRunnerFile(state);
    const heldBoth = [...(heldSets(heldRunner) ?? []), ...(holdsRunner(shared) ? heldSets(shared) ?? [] : [])];
    const held = heldBoth.length ? uniqueSets(heldBoth) : null;
    const deployAge = now - Date.parse(prev?.deploy?.checked ?? '');
    const deployKept = deployAge >= 0 && deployAge < DEPLOY_TTL_MS ? prev.deploy : null;
    const noteAnswer = (id) => (r) => { answeredAt[id] = new Date().toISOString(); return r; };
    const [ran, ranLogins, ranReviewer, actions, ranDeploy] = await Promise.all([
      Promise.all(due.map((id) => runCheck(id, env, timeoutMs, retryMs, id === 'database' && restartDue && restarts.length < DB_RESTARTS_PER_DAY, now, remedy).then(noteAnswer(id)))),
      Promise.all(others.map((l) => runCommand(byId.claude.cmd, timeoutMs, loginEnv(l, env)))),
      reviewerWanted ? reviewerCheck(env, timeoutMs, retryMs, { kept: prev?.reviewer, today, now }) : null,
      repo ? sharedRead(repo, state, now, timeoutMs, runnerTtl) : null,
      repo && branch && !deployKept ? deployCheck(repo, branch, timeoutMs, now) : null,
    ]);
    const unlistedWait = env.DESK_RUNNER_UNLISTED_WAIT_MS != null && Number(env.DESK_RUNNER_UNLISTED_WAIT_MS) >= 0 ? Number(env.DESK_RUNNER_UNLISTED_WAIT_MS) : UNLISTED_WAIT_MS;
    const ranRunner = actions ? runnerCheck(repo, now, timeoutMs, held, { state, read: actions, unlistedWait }) : null;
    // A read that failed says nothing new: the last failure found stands, with the read's error beside it.
    const keepLast = (r, was) => (r?.ok === null && was?.ok === false ? { ...was, unread: r.why } : r);
    runnerAnswered = !!ranRunner && (ranRunner.ok !== null || ranRunner.cleared === true);
    runner = runnerAnswered ? ranRunner : keepLast(ranRunner, heldRunner);
    if (ranRunner?.offline) cutOffline = { offline: ranRunner.offline, offline_at: ranRunner.offline_at };
    deploy = deployKept ?? keepLast(ranDeploy, prev?.deploy);
    results = Object.fromEntries(wanted.map((id) => [id, waiting.has(id) ? prev.results[id] : ran[due.indexOf(id)]]));
    const db = results.database;
    if (db?.tried?.some((t) => t.includes('Docker Desktop ('))) useOne(engineStartsFile(state), today, engineStarts, now);
    // Past the day's allowance, any failing run is capped, the first of a new outage too, so its one
    // item says so.
    if (db?.restart) {
      restarts.splice(0, restarts.length, ...useOne(restartsFile(state), today, restarts, now));
      restartedNow = true;
    } else if (db && !db.ok && !db.engine && restarts.length >= DB_RESTARTS_PER_DAY) db.capped = true;
    // What desk tried stays named while the check keeps failing, though the day's allowance is used up
    // and this run tried nothing.
    const was = prev?.results?.database;
    if (db && !db.ok && !db.tried?.length && was?.ok === false && was.tried?.length) results.database = { ...db, tried: was.tried };
    loginResults = Object.fromEntries(others.map((l, i) => [loginKey(l), ranLogins[i]]));
    // Once the rest have answered, as a real call waits on its session and would hold their timers.
    const real = (key, login, r, last = prev) => {
      if (!r?.ok) return r;
      const c = realCall(key, login, env, last, now);
      if (c.kept) calls[key] = c.kept;
      if (key === 'claude') { callTaken = c.taken; noteAnswer(key)(); }
      return c.refused ? { ok: false, why: `a real call was refused: ${c.refused.why}`, kind: 'auth', refused: c.refused.status ?? 'login' } : r;
    };
    const own = (() => { try { return loginOf(env.CLAUDE_CONFIG_DIR); } catch { return null; } })();
    results.claude = real('claude', own, results.claude);
    for (const l of others) loginResults[loginKey(l)] = real(`login:${loginKey(l)}`, l, loginResults[loginKey(l)]);
    // §4 Health fixes: a check failing this run in a way that holds spawns, with a fix the row names,
    // has it run once for its failure streak (every failing run since it last passed), never on a dry run,
    // and is then checked again. A later failing run of the same streak finds it in `fix_runs` and runs
    // nothing.
    const iso = new Date(now).toISOString();
    // Checked again as the first run was: Claude's sign-in through a real call too (made afresh, as one
    // kept from before the failure says nothing of it), and a failing database still capped where it was. The
    // container restart this run made stays on the database's result, which the health line reads.
    const checkAgain = async (id, r, started) => {
      const ran = await runCheck(id, env, timeoutMs, retryMs, false, now, { started }).then(noteAnswer(id));
      return id === 'claude' ? real('claude', own, ran, null)
        : id === 'database' ? { ...ran, ...(!ran.ok && r.capped ? { capped: true } : {}), ...(r.restart ? { restart: r.restart } : {}) } : ran;
    };
    const noFix = (id) => waiting.has(id) || HOLDS_NO_SPAWN.has(id) || ['limit', 'server'].includes(results[id].kind);
    // Whether check `id`'s fix has run this streak, by the records as they are now. The run is kept on every
    // failing run, one that may run no fix included (a dry run, a server error, a used-up limit): dropped
    // there, the next run would run the fix again. One that cleared its check ended its streak, so a failure
    // after it is a new one. What it did stays named while the check keeps failing.
    const ranAlready = (id) => {
      recs = repoRecords(state, slug);
      const was = standingFix(recs, id), r = results[id];
      if (!was) return false;
      fixRuns[id] = was;
      fixedElsewhere.push(id);
      if (!noFix(id) && was.tried && !r.tried?.includes(was.tried)) results[id] = { ...r, tried: [...(r.tried ?? []), was.tried] };
      return true;
    };
    for (const { check: id, command } of healthFixes()) {
      if (!results[id] || results[id].ok) continue;
      if (ranAlready(id) || noFix(id) || env.AUTOPILOT_DRY_RUN || (mayFix && !mayFix.includes(id))) continue;
      const lock = fixLock(state, id);
      // The wait is longer than a fix and its check take. Past it, the next run here finds what that pass did.
      if (!(await takeFixLock(lock, timeoutMs * 10))) { fixedElsewhere.push(id); continue; }
      try {
        if (ranAlready(id)) continue;
        // Another batch's pass cleared it, or saw it pass, since this run's checks began, so this run's
        // failure may be over: only one that fails now has a fix run.
        const had = fixMarks(before, id);
        if ([...fixMarks(recs, id)].some((mark) => !had.has(mark))) {
          const { tried } = results[id];
          results[id] = { ...(await checkAgain(id, results[id], true)), ...(tried?.length ? { tried } : {}) };
          if (results[id].ok) fixedElsewhere.push(id);
          if (results[id].ok || noFix(id)) continue;
        }
        const r = results[id], streakSince = failedSince(id) ?? iso;
        const f = await runCommand(['/bin/sh', '-c', command], timeoutMs * 3, undefined, false, fixCwd());
        const again = await checkAgain(id, r, f.ok);
        const tried = `desk ran its §4 Health fixes command (${command})${f.ok ? '' : `, which failed (${f.why})`}, and the check ${again.ok ? 'passed' : `still failed (${again.why})`}`;
        // A fix that cleared it is the line's `fixed:` note, below, not one more thing desk tried.
        results[id] = again.ok ? { ...again, ...(r.tried?.length ? { tried: r.tried } : {}) } : { ...again, tried: [...(r.tried ?? []), tried] };
        // Dated when the check after it answered, so a pass seen before then never reads as one since the fix.
        fixRuns[id] = { since: streakSince, at: answeredAt[id], command, ok: f.ok, ...(f.ok ? {} : { why: f.why }), passed: again.ok, tried };
        fixedNow.push(id);
        // Recorded while the lock is held, not only with the rest of this run below, so the pass that takes
        // it next sees it.
        writeJsonAtomic(healthFile(state), { ...prev, fix_runs: { ...prev?.fix_runs, ...fixRuns } });
      } finally { unlock(lock); }
    }
    reviewer = ranReviewer;
    at = new Date(now).toISOString();
  }
  // The reviewer check holds no spawn. A connection failure is told once it has lasted two runs, as a
  // remote check's is; a mismatch, a row that does not read or a refused sign-in at once.
  const reviewerOut = reviewer && !reviewer.ok ? reviewer : null;
  const reviewerStreak = reused ? prev.reviewer_streak ?? {}
    : nextStreak({ streak: prev?.reviewer_streak ?? {} }, reviewerOut ? [{ key: 'reviewer', kind: reviewerOut.kind }] : []);
  const reviewerTold = !!reviewerOut && reviewerOut.kind !== 'limit' && (!['network', 'server'].includes(reviewerOut.kind) || reviewerStreak.reviewer?.n >= 2);
  const failing = wanted.filter((id) => !results[id].ok);
  // A used-up GitHub API limit holds no spawn and is no sign-in item: it clears by itself at its reset.
  const limited = failing.filter((id) => results[id].kind === 'limit');
  // Nor does a server error, which is tried again on its backoff: `backoff` holds { n, since, next } by
  // check, n its failing tries in a row.
  const serverIds = failing.filter((id) => results[id].kind === 'server');
  const backoff = reused ? prev.backoff ?? {} : Object.fromEntries(serverIds.map((id) => {
    const was = prev?.backoff?.[id];
    if (waiting.has(id)) return [id, was];
    const n = (prev?.results?.[id]?.kind === 'server' ? was?.n ?? 0 : 0) + 1;
    return [id, { n, since: n > 1 && was?.since ? was.since : at, next: new Date(now + serverDelay(n)).toISOString() }];
  }));
  const holding = failing.filter((id) => !HOLDS_NO_SPAWN.has(id) && !limited.includes(id) && !serverIds.includes(id));
  const remote = wanted.filter(isRemote);
  const network = remote.length > 1 && remote.every((id) => !results[id].ok) && remote.some((id) => results[id].kind === 'network');
  // The browser is told as the machine's one sign-in item for its login, below, not as this slot's.
  const units = [
    ...(network ? [{ key: 'network', kind: 'network', ids: remote }] : []),
    ...holding.filter((id) => !(network && isRemote(id))).map((id) => ({ key: id, kind: results[id].kind ?? 'auth', ids: [id] })),
  ];
  const browserOut = wanted.includes('browser') && !results.browser.ok ? results.browser : null;
  let tellsBrowser = false;
  if (browserOut) tellsBrowser = tellsSignin(state, slug, browserOut.why, now, browserOut.file);
  // Only a check run now clears the item, and only its own login's: a reused pass predates any failure
  // another slot has found since.
  // One whose profile could not be resolved names no login, so any login passing clears it.
  else if (wanted.includes('browser') && !reused && results.browser.file) { clearSignin(results.browser.file); clearSignin(null); }
  const streak = reused ? prev.streak ?? {} : nextStreak(prev, units);
  // A call the API refused is an answer, not a blip, so it is told at once.
  const told = (u) => !isRemote(u.ids[0]) || results[u.key]?.refused || (streak[u.key]?.n ?? 1) >= 2;
  const unconfirmed = units.filter((u) => !told(u)).map((u) => u.key);
  // Recovery is news only from a fresh run: a reused one is the run that reported the failure.
  const recovered = reused ? [] : [...(prev?.failing ?? []).filter((id) => byId[id] && !failing.includes(id)),
    ...(prev?.reviewer && !prev.reviewer.ok && !reviewerOut ? ['reviewer'] : [])];
  // Another login failing holds no spawn: a pass starts no worker on it. It is told with its
  // sign-in command once signed out or refused by the API, and a connection failure or server error
  // once it has lasted two runs, with no sign-in command. A refused one is also kept out of new work (refusedIn: pass.mjs repoLogin, the decider).
  const loginsOut = others.filter((l) => !loginResults[loginKey(l)]?.ok);
  const loginStreak = reused ? prev.login_streak ?? {}
    : nextStreak({ streak: prev?.login_streak ?? {} }, loginsOut.map((l) => ({ key: loginKey(l), kind: loginResults[loginKey(l)].kind ?? 'auth' })));
  const loginTold = loginsOut.filter((l) => !['network', 'server'].includes(loginResults[loginKey(l)].kind) || loginStreak[loginKey(l)]?.n >= 2);
  if (!reused) {
    mkdirSync(state, { recursive: true });
    const kept = others.length ? { logins: loginResults, login_streak: loginStreak } : {};
    const rev = reviewer ? { reviewer: { ...reviewer, told: reviewerTold }, ...(reviewerOut ? { reviewer_streak: reviewerStreak } : {}) } : {};
    const answered = Object.keys(calls).length ? { calls } : {};
    const backingOff = serverIds.length ? { backoff } : {};
    const fixed = Object.keys(fixRuns).length ? { fix_runs: fixRuns } : {};
    const actions = { ...(runner ? { runner } : {}), ...(deploy ? { deploy } : {}) };
    // The reviewer holds no spawn and is in no `failing`, but the Health screen shows its runs too.
    const runs = failingRuns(prev, reviewerOut ? [...failing, 'reviewer'] : failing, now, waiting);
    // When the GitHub login check last ran, which ghKept reads.
    const gh = !wanted.includes('gh') ? {} : waiting.has('gh') ? { gh_at: prev?.gh_at, gh_identity: prev?.gh_identity } : { gh_at: at, gh_identity: identityOf(env) };
    // Since when each check holding spawns has failed, and its fix, for needs-you's item (repo-stall.mjs).
    const since = Object.fromEntries(holding.map((id) => [id, failedSince(id) ?? at]));
    // When each check last passed, kept through the failures after it, as a check not run now keeps its own.
    // Claude's pass is as old as its real call: one kept from an earlier run, or left unanswered, does not
    // show that a refusal another batch met since is over.
    const passedAt = (id) => (results[id].ok && !waiting.has(id) ? (id === 'claude' ? callTaken : answeredAt[id]) : null);
    const okAt = Object.fromEntries(wanted.map((id) => [id, passedAt(id) ?? prev?.ok_at?.[id]]).filter(([, t]) => t));
    const fixes = Object.fromEntries(holding.map((id) => [id, fixOf(id, results[id])]));
    writeJsonAtomic(healthFile(state), { at, results, failing, holding, since, ok_at: okAt, fixes, streak, failing_runs: runs, ...gh, ...kept, ...rev, ...answered, ...backingOff, ...fixed, ...actions });
    // Only a read that answered goes to the repo-wide record, and never over a later batch's read: a
    // failed read leaves the last answer, which the merge driver stops honouring RUNNER_HOLD_MS after it.
    if (runnerAnswered) {
      updateRunnerFile(state, (was) => {
        // Never over a finding from a later read. A pause another batch wrote while this read ran
        // (a write this run did not see) is one it never weighed: a read that pauses nothing leaves it
        // for that batch's next read to lift, and a missing runner keeps its label sets beside its own.
        if (Date.parse(was?.checked ?? '') > Date.parse(runner.checked)) return null;
        const newer = holdsRunner(was) && was.pauses !== false && (was.at !== shared?.at || was.checked !== shared?.checked);
        if (newer && (runner.ok !== false || runner.pauses === false)) return null;
        const blocked = newer ? { blocked: uniqueSets([...runner.blocked ?? [], ...heldSets(was) ?? []]) } : {};
        // The stored Actions read is kept beside the finding, for every batch's next check.
        return { at, ...runner, ...blocked, ...(was?.read ? { read: was.read } : {}), ...(was?.lists ? { lists: was.lists } : {}) };
      });
    } else if (cutOffline) {
      updateRunnerFile(state, (was) => (Date.parse(was?.offline_at ?? '') > Date.parse(cutOffline.offline_at) ? null : { ...(was ?? {}), ...cutOffline }));
    }
  }

  const when = reused ? `checked ${Math.round(age / 60000)} min ago, reused` : 'checked now';
  const notes = [when];
  if (ghKeptNow) notes.push(`GitHub login checked ${Math.round(ghLoginAge(prev, now) / 60000)} min ago, kept for up to an hour`);
  if (reviewer?.kept) notes.push(`reviewer login ${reviewer.login} read today, kept until tomorrow`);
  const budget = budgetFigure(env, { now });
  if (budget) notes.push(`GitHub budget: core ${budget.remaining} of ${budget.limit} left, resets at ${new Date(budget.reset * 1000).toISOString()} (from the mirror, ${budget.age_s}s old)`);
  // Read on every run, never reused: it is a disk read, and a hold lifts at its reset.
  const budgetHeld = budgetHold(env, { now, state });
  if (budgetHeld) notes.push(budgetHeld.text);
  const heartbeat = mirrorHeartbeatItem(slug, { now });
  if (heartbeat) notes.push(heartbeat.note);
  if (failing.includes('database') && results.database.engine) notes.push(notResponding(results.database));
  const container = perTicketDb(env).container;
  if (restartedNow) {
    const how = results.database.restart === 'started' ? `started the container ${container}` : `could not start the container ${container} (${results.database.restart})`;
    notes.push(`${how}, restart ${restarts.length} of ${DB_RESTARTS_PER_DAY} today${results.database.ok ? '' : '; it is not answering yet'}`);
  }
  if (!reused && triedOf(results.database)) notes.push(triedOf(results.database).replace(/\.$/, ''));
  const capped = failing.includes('database') && results.database.capped;
  if (capped) notes.push(`the container ${container} was restarted ${DB_RESTARTS_PER_DAY} times today, its limit, so it is not restarted again until tomorrow`);
  // A configured fix that cleared its check is logged here, as nothing else names it once it passes; one
  // that did not is named in the check's `tried` (the database's above), and in its stall and push.
  for (const id of fixedNow) {
    const fr = fixRuns[id];
    if (fr.passed) notes.push(`fixed: ${byId[id].name}, by its §4 Health fixes command (${fr.command}), so it holds no spawn`);
    else if (id !== 'database') notes.push(`${byId[id].name}: ${triedOf(results[id]).replace(/^Desk tried: |\.$/g, '')}; not run again until the check passes and fails anew`);
  }
  if (recovered.length) notes.push(`recovered: ${recovered.join(', ')}`);
  const rechecking = [...unconfirmed, ...(reviewerOut && !reviewerTold && reviewerOut.kind !== 'limit' ? ['reviewer'] : [])];
  if (rechecking.length) notes.push(`rechecking before telling you: ${rechecking.join(', ')}`);
  const limitNote = (name, reset) => `${name}: the GitHub API rate limit is used up, not a sign-in${reset ? `; it resets at ${reset}` : ''}`;
  for (const id of limited) notes.push(`${limitNote(byId[id].name, results[id].reset)}; not holding spawns`);
  for (const id of serverIds) notes.push(`${byId[id].name}: a server error, not a sign-in (try ${backoff[id].n}${waiting.has(id) ? ', not due again yet' : ''}); tried again at ${backoff[id].next}; not holding spawns`);
  if (reviewerOut?.kind === 'limit') notes.push(`${limitNote('reviewer', reviewerOut.reset)}; not holding review or fix tries`);
  if (reviewerTold) notes.push(`reviewer failing, holding review and fix tries on PRs red only on a verdict state check, not spawns`);
  if (browserOut) notes.push(`browser failing, not holding spawns: every repo's screenshot uploads with that login wait in the machine's upload queue${tellsBrowser ? '' : `, told once for the machine by ${browserSignins().find((s) => s.id === signinId(browserOut.file))?.slug ?? 'another slot'}'s pass`}`);
  // A repo with no Postgres container has no database to check, so it is not named as skipped.
  const skipped = Object.entries(skip).filter(([id]) => id !== 'database' || perTicketDb(env).container).map(([id, why]) => `${byId[id].name} (${why})`);
  if (skipped.length) notes.push(`not required: ${skipped.join(', ')}`);
  const refusedOut = loginsOut.filter((l) => loginResults[loginKey(l)].refused);
  const signedOutOrUnreached = loginsOut.filter((l) => !refusedOut.includes(l));
  if (signedOutOrUnreached.length) notes.push(`claude login${signedOutOrUnreached.length > 1 ? 's' : ''} ${signedOutOrUnreached.map((l) => l.name).join(', ')} failing, not holding spawns`);
  if (refusedOut.length) notes.push(`claude login${refusedOut.length > 1 ? 's' : ''} ${refusedOut.map((l) => l.name).join(', ')} refused by the API, no new worker or decider starts on ${refusedOut.length > 1 ? 'them' : 'it'}`);
  // The default is removed only once another login is the default.
  const missingFix = (l) => `${l.stored === 'default' ? 'make another login the default (desk-env logins default claude <name>) and then ' : ''}remove its row (desk-env logins remove claude ${l.name}) or sign it in (${signInCommand(l)})`;
  for (const l of missing) notes.push(`claude login ${l.name} listed at ${l.folder}, which does not exist: ${missingFix(l)}`);
  if (runner?.ok === false && runner.pauses !== false) notes.push('a self-hosted runner is missing: merges in this repo paused, not holding spawns');
  for (const x of (runner?.offline ?? []).filter((o) => !o.required)) notes.push(`no online self-hosted runner labelled ${x.labels} (${x.runner}), which no §4 Required check needs: only the PRs waiting on it hold`);
  for (const [what, r] of [['runner', runner], ['deploy', deploy]]) {
    const why = r?.ok === null ? r.why : r?.unread;
    if (why) notes.push(`${what} check could not read the repo's Actions (${why})${r.unread ? '; keeping its last result' : ''}`);
  }
  notes.push(...mirrorAppNotes({ now }), ...mirrorEventsNotes({ now }));
  const line = !failing.length ? `health: all checks pass (${notes.join('; ')})`
    : `health: ${failing.length} check(s) failing — ${failing.join(', ')}${network ? ', every remote check: the network' : ''} — ${holding.length ? 'holding new spawns' : 'not holding spawns'} (${notes.join('; ')})`;
  const shown = units.filter(told);
  const stalls = shown.map((u) => (u.key === 'network'
    ? `health: every remote check failed (${u.ids.map((id) => `${id}: ${results[id].why}`).join('; ')}) — this machine looks offline, not signed out: check its network connection; no new worker starts until they pass`
    : stallOf(u.key, results[u.key])));
  const push = shown.map((u) => (u.key === 'network'
    ? { key: `health:${slug}:network`, text: `desk ${slug}: every remote check is failing (${u.ids.join(', ')}), so this machine looks offline rather than signed out, and no new worker starts. Fix: check its network connection` }
    : pushOf(slug, u.key, results[u.key])));
  // Server errors outlasting their retries are one item for the repo, however many checks meet them;
  // under the network item where that is told.
  const serverOut = network ? [] : serverIds.filter((id) => serverTold(backoff[id]));
  if (serverOut.length) {
    const names = serverOut.map((id) => byId[id].name).join(', ');
    const since = serverOut.map((id) => backoff[id].since).sort()[0];
    const next = serverOut.map((id) => backoff[id].next).sort()[0];
    const whys = serverOut.map((id) => `${id}: ${results[id].why}`).join('; ');
    stalls.push(`health: ${names} answered with a server error since ${since}, through retries 5, 15 and 45 minutes apart (${whys}) — not a sign-in; tried again at ${next}; new workers still start`);
    push.push({ key: `health:${slug}:server-error`, text: `desk ${slug}: ${names} has answered with a server error since ${since}, through retries 5, 15 and 45 minutes apart (${whys}). It is not a sign-in: desk tries again at ${next}, and new workers still start` });
  }
  for (const l of loginTold) {
    const r = loginResults[loginKey(l)];
    const out = r.kind === 'network' ? `could not reach Claude (${r.why})` : r.kind === 'server' ? `got a server error from Claude, not a sign-in (${r.why})`
      : r.refused ? `is refused by the Claude API (${r.why})` : `is signed out (${r.why})`;
    const fix = r.kind === 'network' ? "check this machine's connection to Claude"
      : r.kind === 'server' ? 'none needed: a later pass checks it again'
      : `sign it in, in another terminal: ${signInCommand(l)}${r.refused ? `; ${REFUSED_ELSE}` : ''}`;
    stalls.push(`health: Claude login ${l.name} (${l.folder}) ${out} — ${fix}; ${r.refused ? 'no new worker or decider starts on it' : 'spawns are not held for it'}`);
    push.push({ key: `health:${slug}:claude:${loginKey(l)}`, text: `desk ${slug}: Claude login ${l.name} ${out}. Fix: ${fix}` });
  }
  if (tellsBrowser) {
    const fix = signinFix();
    stalls.push(`health: ${label('browser')} failed: ${browserOut.why} — fix: ${fix}; every repo's screenshot uploads with that login wait in the machine's upload queue until it passes, and new workers still start`);
    push.push({ key: `${SIGNIN_KEY}:${signinId(browserOut.file)}`, text: `desk: the browser profile's GitHub login is not signed in (${browserOut.why}), so every repo's screenshot uploads with that login wait in the machine's upload queue; workers still start. Fix: ${fix}` });
  }
  const missingDir = missingLoginsDir();
  clearFound(missingDir, missing);
  for (const l of missing.filter((m) => pushesMissing(missingDir, m, state))) {
    push.push({ key: `health:claude-missing:${loginKey(l)}`, text: `desk: Claude login ${l.name} is listed at ${l.folder}, which does not exist, so no worker uses it. Fix: ${missingFix(l)}` });
  }
  let held = null;
  if (reviewerTold) {
    held = reviewerItem(slug, reviewerOut);
    const words = `${HELD_WORDS}${reviewerOut.kind === 'mismatch' ? MISMATCH_WORDS : ''}`;
    stalls.push(`health: reviewer: ${reviewerOut.why} — fix: ${reviewerOut.fix}; ${words}`);
    push.push({ key: held.key, text: `desk ${slug}: ${held.signin ? `the account desk posts review verdicts from cannot be read (${reviewerOut.why})` : reviewerOut.why}, so ${words}. Fix: ${reviewerOut.fix}` });
  }
  if (runner?.ok === false) {
    const fix = runner.names?.length ? `bring ${runner.names.join(' or ')} back online`
      : runner.unlisted ? `bring the runner labelled ${runner.labels.join(', ')} back online` : `register a runner labelled ${runner.labels.join(', ')} on ${repo}`;
    const pauses = runner.pauses !== false;
    stalls.push(`health: self-hosted runner: ${runner.why} — fix: ${fix}; ${pauses ? 'merges in this repo pause until a check finds one online' : 'only the PRs waiting on it hold'}, and new workers still start`);
    // Each state has its own key, so a pause that starts after the other was told is pushed too.
    push.push({ key: `health:${slug}:runner${pauses ? '' : '-waiting'}`, text: `desk ${slug}: ${runner.why}, so ${pauses ? `merges in this repo are paused. Fix: ${fix}; merges resume on the first health check that finds one online` : `the PRs waiting on it hold. Fix: ${fix}`}` });
  }
  for (const d of deploy?.ok === false ? deploy.failed : []) {
    const draft = deployDraft(branch, d);
    const what = `the deploy workflow "${d.workflow}" ended ${d.conclusion} on ${branch} at ${String(d.sha).slice(0, 9)} (${d.url})`;
    const ticket = `"${draft.summary}"${draft.priority ? ` at ${draft.priority}` : ''}, naming the workflow and run`;
    stalls.push(`health: ${what} — a follow-up ticket is queued for filing: ${ticket}`);
    push.push({ key: `health:${slug}:deploy:${d.id}:${d.sha}`, text: `desk ${slug}: ${what}. Follow-up ticket to file: ${ticket}`, draft });
  }
  for (const item of [heartbeat, mirrorSnapshotItem(slug, { now }), mergeListItem(slug, state, { now })].filter(Boolean)) {
    stalls.push(item.stall);
    push.push(item.push);
  }
  return { off: false, reused, at, results, failing, holding, budgetHold: budgetHeld, recovered, unconfirmed, fixedElsewhere, notRequired: skip, line, stalls, push, reviewer: held, logins: loginResults, runner, deploy };
}

// The check of health run `rec` that covers `login`: { result, call }, `call` its real call's key in
// `calls`, or null. A login checked on its own is judged by that result; the caller's login (`own`, or a
// null `login`) by the `claude` check's, which ran on it; any other was not called.
function coveringCheck(rec, login, own) {
  const key = login && loginKey(login);
  if (key && rec?.logins?.[key]) return { result: rec.logins[key], call: `login:${key}` };
  return (!login || (own && login.dir === own.dir)) && rec?.results?.claude ? { result: rec.results.claude, call: 'claude' } : null;
}
// Why a health run (`rec`: health()'s result or its health.json record) found the API refusing a real
// call on `login` (coveringCheck), or null. A pass starts no new worker on that login, and the
// supervisor no decider.
export function refusedIn(rec, login, own) {
  const r = coveringCheck(rec, login, own)?.result;
  return r && !r.ok && r.refused ? r.why : null;
}
// The same, read from the last health run at `state`.
export const refusedLogin = (state, login, own) => refusedIn(seenRecord(state), login, own);

// The logins a session of this repo's found refused, by config folder: { <dir>: { at, why } }.
const refusedFile = (state) => join(E.repoStateOf(state), 'refused-logins.json');
const readRefused = (state) => { try { return JSON.parse(readFileSync(refusedFile(state), 'utf8')) ?? {}; } catch { return {}; } };
// Records that a session on the login at `dir` was refused at `at` (ISO), saying `why`.
export function noteRefused(state, dir, { at, why }) {
  mkdirSync(dirname(refusedFile(state)), { recursive: true });
  writeJsonAtomic(refusedFile(state), { ...readRefused(state), [dir]: { at, why } });
}
// The last refusal noted for a login (noteRefused), { at, why }, while no real call of its health check at
// `state` has answered since, or null. A login no health check covers is never held by a note, as nothing
// would lift it. `own` is the caller's login, which a null `login` is.
export function refusedSince(state, login, own) {
  const note = readRefused(state)[(login ?? own).dir];
  if (!note || /^off$/i.test(process.env.AUTOPILOT_HEALTH_CHECKS ?? '')) return null;
  const rec = seenRecord(state);
  const check = coveringCheck(rec, login, own);
  return !check || Date.parse(rec.calls?.[check.call]?.at) > Date.parse(note.at) ? null : note;
}

const HELD_WORDS = 'no PR red only on a §4 State check of kind verdict gets a review or fix try until it passes, except a fix for a review at its head with findings, and build workers still start';
// A mismatch still lets through the review the merge driver needs (pass/fix-tries.mjs heldReview): it
// counts desk's verdict though the gate does not.
export const MISMATCH_WORDS = ', except the review a head with no clean verdict needs, which the merge driver counts though the gate does not';
// The repo item a failing reviewer check is told as, and that holds a PR's tries: a sign-in failure is
// a sign-in item of its own, not a mismatch. { key, signin, why, fix, ... the check's result }.
export function reviewerItem(slug, r) {
  const signin = r.kind === 'auth' || r.kind === 'network' || r.kind === 'server';
  return { ...r, signin, key: `health:${slug}:${signin ? 'reviewer-signin' : 'reviewer'}` };
}
// The reviewer check as the last health run at `state` recorded it: null where it recorded none, or
// the slug's §4 Gate reviewers no longer names logins. { at, item }: `item` is the told failure's
// repo item, else null.
export function reviewerRecord(state, slug) {
  const rec = seenRecord(state);
  const r = rec?.reviewer;
  if (!r) return null;
  try { if (E.repoGateReviewers(slug) == null) return null; } catch { /* a row that does not read is still told */ }
  return { at: rec.at, item: !r.ok && r.told ? reviewerItem(slug, r) : null };
}
