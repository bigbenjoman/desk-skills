#!/usr/bin/env node
// desk-ui: the desk app's local server, bound to 127.0.0.1:4823 and kept alive by launchd
// (com.desk-skills.ui). It answers only a Desk window that signed in to it; stopped, desk behaves as
// it always has.
//   node desk-ui.mjs serve       run the server (what launchd runs). Exits 2 when DESK_UI_HOST names
//                                any address but 127.0.0.1, 3 when the port is taken
//   node desk-ui.mjs install     write ~/.config/desk/ui-token (chmod 600) if missing, refuse when
//                                another process holds the port, then load the launchd job and wait
//                                for it to answer (install.sh runs this on macOS)
//   node desk-ui.mjs uninstall   unload the launchd job and remove its plist; nothing else changes
//   node desk-ui.mjs bench       replay Desk's journeys against the running server and print how long
//                                each took (desk-ui-bench.mjs)
//
// Every GET and HEAD answer carries Server-Timing: compute;dur=<ms>, cache;desc="hit"|"miss", the time
// the server took to start it and whether a read it already held answered it (desk-ui-timing.mjs).
// Every request must name Host 127.0.0.1:4823 or localhost:4823; a request carrying an Origin, and
// every request that is not GET or HEAD, must come from http://127.0.0.1:4823. No response carries a
// CORS header. POST /api/auth/exchange {token} trades the token file's token for an HttpOnly,
// SameSite=Strict session cookie and a per-load token; every other /api route needs both, the
// per-load token in the X-Desk-Load header. Sessions live in memory, so a restart signs everyone out.
// {token, measure: true} is the app opened to be measured, whose sign-in ends no other window's.
// GET /api/events is the change stream (desk-ui-events.mjs), under the same guard, and refused as a
// POST is unless it carries the app's Origin (Desk.app adds it to its window's stream request);
// /api/snapshot reads the same model and revision, with `inbox` (the Inbox's held list figures) once one is held. A WebSocket upgrade is refused: 403 from any Origin but the app's, 404
// from it, since no route takes one yet.
// GET /api/model is desk-q's: the listing the model was read from (desk-q-model.mjs modelWire), signed
// with `Authorization: Bearer <the token file's token>` and no Origin or session cookie (desk-q-server.mjs).
// Every other GET, from a signed-in window, is a file of the app build install.sh made
// (~/.claude/desk/ui/dist, desk-app.mjs install-ui); / is its index.html.
// DESK_UI_TEST_PORT moves the port, read only when HOME is not this user's own home (a test HOME).
//
// Usage probes: serve runs the usage probe loop (desk-ui-probes.mjs) for as long as it runs, whether or
// not a window is open, writing its heartbeat to ~/.desk-autopilot/ui/scheduler.json. A desk-q screen
// open beside it sees the heartbeat fresh and leaves the probes to the server; with the server stopped,
// desk-q probes by itself. Each probe's end rebuilds the change stream's model, whose home event carries the
// Usage & costs screen's figures (desk-q-model subscriptionsJson).
//
// Writes: every POST below runs one of desk's own commands, from WRITES, through execFile with no
// shell and an argv built here; the server never writes desk's files itself. Writes for one repo run
// one at a time, in the order they arrived; another repo's do not wait. Each command's exit maps to
// the status (0 200, 10 202, 11 409, anything else 500), and the body is { exit, stdout, stderr }.
// Every command run is appended to ~/.desk-autopilot/ui/audit.jsonl with its free text redacted.
//   POST /api/repos/<slug>/tickets/<KEY>/record {action, text?, batch?, confirm?}   needs-you.mjs record <batch> <KEY> <action> [text]
//                                 a base-push item's approve grants the whole batch, so it needs confirm,
//                                 the repo's name as typed; anything else is 400 and runs nothing
//   POST /api/repos/<slug>/tickets/<KEY>/answer {text, approve?, digest?}  answer.mjs <KEY> [--approve] <text>
//                                 an approval sends digest, the SHA-256 (hex) of the exact text it approves, so
//                                 a text of any length fits the body cap; one the park no longer holds is 409
//                                 and runs nothing
//   POST /api/repos/<slug>/batch/approve {grant, confirm, batch}  queue.mjs set-batch approved.<grant>=true on that
//                                 batch's queue (batch as needs-you names it); grant is merge, confirm the
//                                 repo's name as typed: any other is 400 and runs nothing. A merge grant the
//                                 config does not let the batch take, or one it has already, is 409
//   POST /api/repos/<slug>/tickets/<KEY>/stop {}   queue.mjs stop <KEY> on the batch holding it, in the
//                                 repo's checkout, only while that batch records <KEY> running (409 and
//                                 nothing runs otherwise). The body adds `before` and `after`, the ticket's
//                                 { state, held, stage, at } read just before the command and just after
//   POST /api/repos/<id>/move {key, to, batch?}   queue.mjs move <KEY> <to> on the batch of the Queue <id>
//                                 holding <KEY>, to a position from 1 or `last` within that batch; `batch`
//                                 (null for the standing one), when sent, must be it. The body adds `row`, <KEY>'s
//                                 Queue row read after a move that took, and `lock`, true when queue.mjs
//                                 refused because another process (a pass) held the queue's lock
//   POST /api/repos/<id>/workers {n}              queue.mjs set-batch concurrency=<n> concurrency_by=user on
//                                 the Queue <id>'s own batch, as desk-q <repo> workers <n> does; n above the
//                                 repo's cap is 400 and runs nothing. The body adds n, running (its workers
//                                 running now), room (how many more this machine could start) and next_pass_at
//   POST /api/repos/<slug>/supervisor {on, confirm?}  supervisor.mjs install (on) or uninstall, in the repo's
//                                 checkout; turning it off needs confirm, the repo's name as typed
//   POST /api/repos/<slug>/tickets/<KEY>/undo-not-now {}          not-now.mjs clear --key <entry>, in that batch's
//                                 state: the newest entry the not-now register holds for <KEY>, put off in
//                                 the last UNDO_MS; none is 400 and runs nothing
//   POST /api/repos/<slug>/tickets/<KEY>/bring-back {batch?, entry_key?}  not-now.mjs clear --key <entry> for the
//                                 item the Inbox lists as put off under <KEY> (put_off_items), however long ago:
//                                 asked again from now on. `batch` and `entry_key`, the item's own as the list
//                                 gives them, find its entry in the register; none is 400 and runs nothing
//   POST /api/repos/<slug>/levers {op, lever, choice?}  levers.mjs decide <repo> <lever> <choice> (op decide)
//                                 or levers.mjs undo <repo> <lever> (op undo); levers' refusal (exit 2,
//                                 nothing written) is 409. One that took tells the change stream at once
//   POST /api/asks {seen, action, text?}   ask-groups.mjs answer --seen <seen> <action> [text]: one answer
//                                 recorded on every member of the Inbox's group <seen> (its `asks`), in the lane
//                                 of each repo it is about. One any member refused is 409, as is a group that asks
//                                 anything else by now; its lines say what was recorded
//   POST /api/levers/rebuild {}   levers-view.mjs build, one at a time across the machine: 200 on exit 0,
//                                 else 500. One that took tells the change stream at once
// Subscription writes (Usage & costs, screen-spec §11.4) run desk-env, one at a time across the machine;
// desk-env's refusal (exit 1 or 4, nothing changed) is 409 with its text as written. One that took tells
// the change stream at once.
//   POST /api/logins {op, tool, name, rule?}       desk-env logins set <tool> <name> <unused|off>,
//                                 logins default <tool> <name> or logins remove <tool> <name>
//   POST /api/logins {op: 'add', tool: 'claude'}   opens Terminal on the next login folder's sign-in
//     or {op: 'add', tool: 'codex', name}         command (logins.mjs signInParts), through osascript with the command as its
//                                 one argument: { name, folder, command, then, opened, wait_ms }; a Codex
//                                 folder is made first, holding `name` as its label (desk-q's add)
//   POST /api/logins {op: 'check', tool, name}     desk-env logins check --json: { state: waiting | signed-in
//                                 | failed }; signed in, the folder is added as unused (logins pin claude
//                                 <name> where the file pins accounts, else logins set <tool> … unused
//                                 while the file does not list it); failed after
//                                 ADD_WAIT_MS, on the same account as another login, or with desk's output
// Every subscription by its number (desk-env subscription list): GET /api/subscriptions is the list
// --json, each row with its usage (reading, workers, limit), each repo's coding and reviews, and
// `bench`, the run that benches a Go model (desk-q-model benchCommand);
// GET /api/subscriptions/<n> is one row, an OpenCode Go one with `key` ({state, label}: checkGoKey's
// state, and waiting for key, ready, key refused or key not checked) and `key_file`, each with `shared_with`,
// the other numbers on its account, and the `routes` that draw on it (desk-ui-models.mjs planRoutes). `pool` is
// the first number on a row's account, so rows that share one allowance share it. A row of another owner's
// (subscription-owners.mjs) has its number and kind, `restricted` and nothing else, and reading or
// writing it by number is 403 `restricted`; a write's output that names one is left out (ownWords). Whose a row is
// is read on both sides of each wait, and one that either reading says is theirs is restricted (ownersOverTime). GET
// /api/subscriptions/<n>/models is desk-env subscription models <n> --json. A read desk-env refuses is 409
// with its text, an unknown number 404 `no_subscription`. A write naming a subscription by number also names it as read,
// {kind, name}, and changes nothing (409) once that number is another subscription's.
//   POST /api/subscriptions/<n>/role {role}       desk-env subscription default <coding|reviews> <n>; the body
//                                 adds `was`, the role's default before and the workers finishing on it
//   PUT  /api/subscriptions/<n>/model {model}     desk-env subscription model <n> <model>
//   PUT  /api/repos/<slug>/coding|reviews {subscription}   desk-env subscription set <slug> <role> <n|default>
//   PUT  /api/fallback {on?, order?}           the vendor fallback (desk-env subscription fallback's rows,
//                                 written in this process): 200 { fallback_chain }, 400 { error: { code:
//                                 'refused', message } } as the command words a refusal; refused (403) in a worker
//   POST /api/subscriptions {kind: 'opencode-go', name}    desk-env subscription add opencode-go <name>; the
//                                 body adds its number `n` and `key_file`, where its key goes
//   POST /api/subscriptions/key-file {kind: 'vercel-token-pass', name}   where a Token Pass key goes before
//                                 its add (`key_file`), and the command that makes one (`key_command`),
//                                 then {kind: 'vercel-token-pass', name} to POST /api/subscriptions,
//                                 which desk-env refuses, adding nothing, until Vercel takes the key
// <slug> is the snapshot's repos[].slug; <repo> is that repo's name, as needs-you names it. For record,
// undo-not-now and bring-back <KEY> is needs-you's item key (a ticket key, usage-limit, step:…), which
// needs-you must list for the repo (bring-back with no entry_key: among its put_off_items); for answer it is
// a ticket key.
// DESK_UI_TEST_BIN names the folder those commands run from, read only under a test HOME.
//
// The ticket page: GET /api/repos/<slug>/tickets/<KEY> is desk-q-model.mjs ticketPageJson, from the batch
// of <slug> holding the ticket. GET …/<KEY>/pr is its PR as GitHub has it now (desk-ui-ticket.mjs), read
// with this computer's gh and cached for 60 s, or the last pass's copy when gh does not answer, its verdict
// desk-q-model.mjs prVerdictJson's; GET …/<KEY>/pr/jobs/<id>/log is the last 40 lines of one of its checks' job logs.
// GET …/<KEY>/jira is the ticket as Jira has it now (desk-ui-jira.mjs), read with desk-jira in the repo's
// checkout and cached for 30 s, its HTML sanitised here; or why it can't be (no Jira site, a refused token).
// GET …/<KEY>/cost is its rounds in the token log (token-log.mjs ticketRounds), for the Cost tab.
// A read with X-Desk-Preload: 1 is the window preloading (desk-ui-preload.mjs): only the ticket, the pages
// of several (GET /api/repos/<slug>/tickets?keys=<KEY>,<KEY>, which only a preload may ask), its PR, a job
// log already held, a Queue, or the Inbox list held (no needs-you run), with no gh; 403 preload_off while
// desk-ui-cache is off, 429 past its CPU budget.
//
// Usage & costs: GET /api/costs?days=7|14&repo=<slug> is { tokens, infra, budgets }: the token log's window
// (token-log.mjs tokensView, each top ticket's `open` saying whether its ticket page resolves), this month's charges (desk-q-model.mjs billsJson),
// both read from disk, and each repo's batch budget and its current batch's spend (budgetRows).
// GET /api/costs/callers?days=7|14 is every caller's tokens from the session transcripts (cache-report.mjs callerView).
//   POST /api/costs/refresh {supplier}   cost-cache.mjs refresh --supplier <supplier> [--force], the Bills
//                                 tab's Try again: one at a time across the machine, forced except for AWS
//
// The Repos screen: GET /api/repos is { repos, no_batch, not_set_up }: desk-q's home view's rows with
// --all, the repos set up with no batch, and each folder under the config root's repos/ with no config.md
// ([{ slug, name }]). GET /api/repos/<id> is one repo's Queue (desk-q-model.mjs queuePageJson), <id> the
// snapshot's repos[].id or a named batch's <slug>:<batch>; an id no repo or batch has is a 404.
//
// The Inbox: GET /api/inbox is the held copy of needs-you.mjs list --json --mirror, which writes nothing
// and reads GitHub only from the mirror: answered at once from the list last read (saved to disk, so a
// restart answers with it too), read again one child at a time behind the request (inboxState), with
// `grants` ({ <batch as needs-you names it>: { merge: 'config' | 'batch' | 'ask' | 'off' } }: whether its
// green PRs merge by the config, by the batch's grant, could on a grant, or never), each action the record
// route takes only with the repo's name typed marked confirm: 'typed', and
// `settled_at` (the last settling list's time), `github` (what the last check of GitHub found:
// { ok } or { ok: false, reason: 'down' | 'signin', detail }), `next_pass_at` / `next_checkin_at`, and
// `recorded`: the answers needs-you's records log holds from the last RECORDED_MS, wherever they were
// recorded ({ at, batch, key, action, line }, at most MAX_RECORDED, newest last). The items end with the
// levers waiting on a decision in the last Levers build (desk-ui-levers.mjs inboxItems), which needs-you
// does not list. The items put off are apart from them, in `put_off_items` (bring-back takes one back).
// `asks` is the same items as the groups one answer covers (ask-groups.mjs inboxAsks), null where they could not be read.
// ?settle=1 first checks GitHub, then, while it answers, runs the settling list, live: at most once a
// minute, and a request while one runs gets that one's answer.
// A record (POST …/record) reads the one item it answers again first (needs-you.mjs list --item); one the
// held list (or the one before it) shows that no batch lists any more is answered exit 0 with `already: 'settled'`,
// recording nothing (a conversation's record, exit 10); a config gap's done goes on to the record, which arms its parks.
//
// Health and Decisions (desk-ui-health.mjs), both read from what the passes recorded, running nothing:
//   GET /api/health                 { at, rows, failing, moving, total, heaps }: each check's row from every
//                                   repo's newest health.json, a `memory` row once the server's resident
//                                   memory has been over its 600 MB budget for over 5 minutes
//                                   (desk-ui-timing.mjs memoryWatch), then desk's own row. `heaps` is the main
//                                   thread's heap and each reader thread's (desk-ui-offthread.mjs heapSizes),
//                                   as they are when the answer is sent
//   GET /api/decisions?since=<ISO>  { since, checkin, items }: the calls taken since `since`, else since
//                                   the latest check-in, newest first; a `since` that is no ISO time is 400
//
// Health's Restart Desk (desk-ui-restart.mjs), which restarts this server's own launchd job and nothing else:
//   GET /api/restart                { server_mb, turns, refused, failed }: this server's resident memory now, how
//                                   many conversations have a turn running, why a restart would be refused now
//                                   ({ code, message }) or null, and why the last one asked for failed, or null
//   POST /api/restart {lose_turns?}  202, then launchctl kickstart -k once that is answered. 409, restarting
//                                   nothing, while a write command runs (`writing`), while a turn runs unless
//                                   lose_turns is true (`turn`), or where launchd does not run this server
//                                   (`job`). Once accepted, every other write is 503 until it is done or failed.
//
// Models (desk-ui-models.mjs, which gives each one's parameters and answer), a page at a time, running nothing:
//   GET /api/models, /api/models/<id>, /api/compare?ids=, /api/performance, /api/policy,
//   /api/sources, /api/decisions?of=routing and ?of=stages: { v, rev, asOf, stale, state, items, next, total }. A parameter a read does not
//   take is 400, another owner or an unknown id 404, a cursor the list has moved past 409. A session is
//   answered MODELS_PER_S of them in any second and 429 past it. `models.changed` on the change stream says
//   a new revision is in force, or a source of it was read or refused.
//
// Levers (desk-ui-levers.mjs), read from the slices the Levers build writes, running nothing:
//   GET /api/levers/<page>          one Levers page (overview, levers, trends, trends-<repo>, changes,
//                                   changes-<n>, lever-<name>): its slice, the parts the static page draws from it and
//                                   its age; an unreadable slice answers with the last good copy and why
//   GET /api/levers/ops             the Repos screen's merge time by stage and time parked by cause
//
// The unblock map (desk-ui-unblock.mjs): GET /api/unblock/<slug> is what one repo's map says, from the view its page
// was last drawn from; a map that is due is rebuilt behind the read (unblock-refresh.mjs).
//   POST /api/unblock/<slug>/refresh {}   unblock-refresh.mjs --force behind a 202 of that read, one build at a time:
//                                 a press while one runs builds once more after it.
//
// First run: GET /api/setup is { installed, checkout, repos, found }: whether desk's commands are
// installed, the checkout install.sh last ran from (~-relative), how many repos are configured, and,
// while installed with none configured, the git repos directly under ~/studia ([{ name, path }]).
//   POST /api/terminal {folder}   opens Terminal running /desk-setup in ~/studia/<folder>, through
//                                 osascript with the folder as its one argument. Only a folder setup
//                                 lists as found, and no other field: anything else is 400 and runs nothing.
//
// Conversations (desk-ui-sessions.mjs): a Claude conversation about a repo or one of its tickets, on the
// repo's subscription, seeded with quoted text as data, never counted as a queue worker.
//   POST /api/sessions {purpose, repo, ticket?, mode?, login?}   starts one: purpose park, ticket or blank,
//        repo a slug, mode chat, login another subscription's email for this conversation only, taken
//        only while the repo's own is at its limit (409 otherwise). Any other field (a prompt, flags, a
//        command) is 400 and starts nothing. 429 when the repo's subscription is at its usage limit and
//        no login is named, or at the broker's own limits. One about a ticket runs in its worktree, where
//        the pass then spawns no worker, unless a worker or another process works there: then in a fresh
//        clone of it, removed once the conversation ends. With no worktree, in the repo's checkout.
//   GET /api/sessions                      { items }: every conversation, open and ended
//   GET /api/sessions/start?repo=<slug>[&ticket=<KEY>]   what a start would do now, read with nothing
//        claimed: { folder, copy, copies, branch, busy, worker, parked, startable }, `startable` the names
//        of the subscriptions a start may name as `login` (signed in here, not off). `folder` is where it runs: the
//        worktree, or the checkout. With `copy` it runs in a fresh clone of the worktree, on `branch`,
//        made under `copies` and removed once it ends, and `folder` names the repo's checkout; `busy`
//        says who works in the worktree (worker, process or conversation); `worker` that the ticket's worker runs.
//   POST /api/sessions/<id>/messages {text}  the person's next message; resumes one a restart ended
//   POST /api/sessions/<id>/interrupt {}     stops the turn running (409 when none is)
//   POST /api/sessions/<id>/handoff {target?: terminal}   opens Terminal running `claude --resume <its
//        session id>` in its folder on its login, through osascript with the command as its one argument;
//        once it opened, the conversation's child stops and it is ended here. -> { command, handedOffAt }
//   POST /api/sessions/<id>/record {text}   records its ticket's answer with the record route's command,
//        needs-you.mjs record <batch> <KEY> answer|resume <text> (whichever the ticket offers: a park's
//        is resume), answered as that route answers (exit and output, 200/202/409 by exit). On exit 0 it
//        is read-only from then on (`recorded`: { at, by, line, message, resumesAt }, resumesAt the next
//        pass of the batch holding the ticket, or null where `message` is the MESSAGE line a live session
//        running that batch must be passed to requeue it), its child stopped and every later message refused (409
//        read_only), because the worker resumes in its folder. A session that runs that record itself,
//        successfully, is read-only the same way once its turn ends.
//   POST /api/sessions/<id>/permission {requestId, decision: allow|deny}   answers the permission card
//        `requestId` (a `permission_request` frame): allow runs that one call once, deny refuses it; 409
//        when it was already answered or withdrawn. Audited with the tool's name, never its input.
//   DELETE /api/sessions/<id>               ends it; its transcript is kept
//   GET /api/events?session=<id>            its transcript as a stream, under /api/events' guard: a
//        `backfill` event ({ item, quotes, frames }: what this server drew of it), then a `frame` event
//        for each frame as it comes (desk-ui-frames.mjs, desk-ui-sessions.mjs)
//
// Workers (screen-spec §7, desk-ui-worker.mjs): the running workers and their logs, read only; a worker
// is stopped through the stop write above.
//   GET /api/workers   { workers, ready, next_pass_at }: each worker running here as the queue holds it
//        (a ticket in a cloud session is not one), and each batch's running base conflict fix
//        ({ slug, repo, key, title, stage, spawned_at, model, effort, subscription, idle_passes, usage_paused,
//        fix_try, log_at, log, port, base_fix }), longest running first; a base conflict fix has base_fix
//        true and is no ticket, so nothing stops it here; `log_at` is its log's mtime, from a stat that
//        never reads the log. `usage_paused` is { type, resets_at } for a worker paused at a usage limit
//        (resets_at an ISO time, null where the limit gives none), else null. `ready` is each repo's
//        ready tickets ({ slug, repo, count }).
//   GET /api/events?watch=<slug>/<KEY>[,…]   that worker log stream in place of the change stream, under
//        the change stream's Origin rule: at most MAX_WATCH logs, each a ticket a batch of <slug> holds.
//   GET /api/repos/<slug>/tickets/<KEY>/log?at=<offset>&round=<n>   one tool result's body (capped at
//        BODY_MAX), from the log line at that byte offset, which the stream's `output` event names; a
//        round the log has moved on from is read from the file rotateRound kept it in.
//   GET /api/repos/<slug>/tickets/<KEY>/rounds/<n>   { round, events }: an earlier round's events (its
//        last part), for the stream's Show round <n>. A running base conflict fix's log is read by its
//        id (desk-env baseFixKey) on these routes and the stream, as GET /api/workers lists it.
//
// Terminals (desk-ui-terminals.mjs): held by the pty daemon (desk-ptyd.mjs, launchd com.desk-skills.ptyd),
// so they outlive this server. server.terminals.openSkill({ repo, skill, ticket? }) opens /<skill>
// [ticket] in the ticket's worktree on the repo's subscription; attach answers with the last 256 KB.
// GET /api/meta's features.ptyd is false while no daemon answers: Desk then has no terminals.
//   GET /api/terminals   { available, items: [{ id, skill, ticket, repo, cwd, state, code, startedAt }] }
//   POST /api/terminals {repo, skill, ticket?, login?, cols?, rows?, place?}   openSkill: 201 { id, sessionId,
//        pid, cwd, subscription }, or with place `terminal` { command } once Terminal opened it there
//   POST /api/terminals/<id>/stdin {data}   keystrokes, as text; /resize {cols, rows}; /kill {}   all 202
//   GET /api/events?terminal=<id>   its output as a stream, under /api/events' guard: `backfill`
//        ({ scrollback, state, code }), then `data` ({ data }, base64), `exit` and `gone`
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { cutText } from './cut-text.mjs';
import { uiLogFile } from './desk-app.mjs';
import * as E from './desk-env.mjs';
import { gateListsIn } from './config-schema.mjs';
import { frame, loadOffThread, makeFeed, openStream } from './desk-ui-events.mjs';
import { collect, heapSizes, offThread } from './desk-ui-offthread.mjs';
import { serverScheduler } from './desk-ui-probes.mjs';
import { PANE_TTL_MS, TICK_TTL_MS, makePaneCache, paneAnswer, sendPane } from './desk-ui-cache.mjs';
import { makeRestart } from './desk-ui-restart.mjs';
import { cached, memoryWatch, timeReads } from './desk-ui-timing.mjs';
import { ID as SESSION_ID, arrivalPath, arrivedPid, claimLock, dropHold, heldBy, makeBroker, recordOfOutput, registryPath, seedOf, shellWord, shownArgs, writeHold } from './desk-ui-sessions.mjs';
import { alive, isHeld, tryLock, unlock, writeTextAtomic } from './dir-lock.mjs';
import { parsePs, runPs } from './ps-rows.mjs';
import { runningHere } from './pass/shared.mjs';
import { dirUsers, processCwdsAsync, usersText } from './suite-wait.mjs';
import { execOut, makePrReader, NOT_HELD, prQuote } from './desk-ui-ticket.mjs';
import { isPreload, makePreloader, OVER_BUDGET, PAGES_MAX, preloadable, preloadOn } from './desk-ui-preload.mjs';
import { jiraQuote, makeJiraReader } from './desk-ui-jira.mjs';
import * as S from './desk-ui-settings.mjs';
import { behaviourOf, ON_OFF } from './behaviours.mjs';
import { makeWorkerStreams, resultBody, roundEvents } from './desk-ui-worker.mjs';
import { priorityOf } from './candidates.mjs';
import { makeTerminals } from './desk-ui-terminals.mjs';
import { SIZE, repoOfDir, socketPath as ptydSocket } from './desk-ptyd.mjs';
import { AGENTS, oldCode, readInstalled, runningVersion } from './installed.mjs';
import * as Owners from './subscription-owners.mjs';
import { GO, claudeAccount, goKeysFolder, goNameWhy, keyPath, keysFolder, loginEnv, readSubscriptions, repoSubscription, tilde, toolLogins } from './logins.mjs';
import { loginOf } from './claude-logins.mjs';
import { VERCEL_TOKEN_PASS, isEndpointKind, planLabel, testHome, withoutProvider } from './endpoint-subscriptions.mjs';
import { SCOPED_KEY_COMMAND } from './token-pass-usage.mjs';
import { claimWorktree } from './claims.mjs';
import { SUPPLIERS } from './costs.mjs';
import { limitName, resetText } from './usage-limit.mjs';
import { agentLoaded, launchctl, launchdDomain as domain, loadAgent, platform, supervisorSaid, supervisorState, undoInstall, unloadAgent } from './run-by.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 4823;
const HOST = '127.0.0.1';
const LABEL = 'com.desk-skills.ui';
const COOKIE = 'desk_ui';
const LOAD_HEADER = 'x-desk-load';
const SESSION_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 32;
// Copies of the app opened to be measured (desk-app-check.mjs) sign in beside those, so they sign no window out.
const MAX_MEASURING = 4;
const MAX_BODY = 4096;
const MODELS_READ = /^\/api\/(?:models(?:\/[^/]+)?|compare|performance|policy|sources)$/;
const MODELS_PER_S = 30;
// The longest /api/snapshot waits on a rebuild of a model it already holds, leaving room under 2 s to answer.
const SNAPSHOT_WAIT_MS = 1500;
const MEMORY_SAMPLE_MS = 30 * 1000;
// How long a Models reader's thread is kept with nothing to read.
const MODELS_IDLE_MS = 2 * 60 * 1000;

export function port() {
  const p = Number(process.env.DESK_UI_TEST_PORT);
  return testHome() && Number.isInteger(p) && p > 0 && p < 65536 ? p : PORT;
}
const tokenFile = () => join(E.deskConfigRoot(), 'ui-token');
const plistFile = () => join(AGENTS, `${LABEL}.plist`);
const logDir = () => join(E.HOME, '.desk-autopilot', 'ui');
const version = () => { try { return runningVersion() ?? 'unknown'; } catch { return 'unknown'; } };

// ---- the request guard -----------------------------------------------------------------------

const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; frame-ancestors 'none'";
export const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY', 'Content-Security-Policy': CSP };

const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));
// Every desk_ui value the request carries: another 127.0.0.1 port can set one with a longer Path, which
// the browser sends first.
function cookiesOf(req) {
  const out = [];
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) out.push(part.slice(i + 1).trim());
  }
  return out;
}
export const readToken = () => { try { return readFileSync(tokenFile(), 'utf8').trim() || null; } catch { return null; } };
// The token a terminal reader (desk-q) sends as `Authorization: Bearer <token>`, or null for none.
const MAX_BEARER = 256;
const bearerOf = (req) => { const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? '')); return m && m[1].length <= MAX_BEARER ? m[1] : null; };

// ---- writes ----------------------------------------------------------------------------------

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
// A needs-you item key: printable, starting with a letter or digit (never a flag or a path), and
// still only one the repo's list holds.
const ITEM_KEY = /^[A-Za-z0-9][^\p{Cc}]{0,199}$/u;
// needs-you's verbs, a session ask's own choices (ask-defaults.mjs OPTION: Plan2, A), and review
// feedback's `hand <login>` (feedback-options.mjs); the item must still offer it.
const VERB = /^(?:[A-Za-z][A-Za-z0-9-]{0,39}|hand [A-Za-z0-9][A-Za-z0-9_-]{0,38})$/;
// How recent a put-off undo-not-now takes back: the Inbox's toast offers it for 10 s.
const UNDO_MS = 2 * 60 * 1000;
const RECORDED_MS = 6 * 60 * 60 * 1000;
// A date and time with its zone, as toISOString writes one; anything Date.parse cannot read is refused too.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_TIME = { test: (s) => ISO.test(s) && Number.isFinite(Date.parse(s)) };
const MAX_RECORDED = 200;
// Taken with an argument of their own that this route does not send: their own routes add them.
const NOT_HERE = new Set(['override', 'move']);
// answer.mjs reads a leading argument equal to one of these as its flag, so such text is refused.
const ANSWER_FLAGS = new Set(['--approve', '--all', '--taken']);
const MAX_TEXT = 2000;
// The most worker logs one window's stream follows: the Workers grid watches every running worker.
const MAX_WATCH = 40;
// Room for any text MAX_TEXT allows: one UTF-16 unit is at most 6 bytes of JSON (a \u escape).
const MAX_WRITE_BODY = 6 * MAX_TEXT + 1024;
const WRITE_TIMEOUT_MS = 5 * 60 * 1000;
const READ_TIMEOUT_MS = 60 * 1000;
// How often the Subscriptions tab's sign-in check (desk-env logins check) is run again.
const SIGNIN_EVERY_MS = 60 * 1000;
// How long queue.mjs stop waits for a running pass (its DESK_STOP_PASS_WAIT_MS) before refusing: well
// inside WRITE_TIMEOUT_MS, so a stop behind a long pass answers with its own refusal, not a timeout.
const STOP_PASS_WAIT_MS = 2 * 60 * 1000;
const WRITES = { record: 'needs-you.mjs', answer: 'answer.mjs', 'undo-not-now': 'not-now.mjs', 'bring-back': 'not-now.mjs' };
// The batch-wide approvals the batch route sets (queue.mjs set-batch approved.<grant>=true). Only merge,
// which mergeGrantState checks first; a base push's grant is needs-you's record, below.
const GRANTS = new Set(['merge']);
const GRANT_FIELDS = new Set(['grant', 'confirm', 'batch']);
// An answer that grants its whole batch, and so needs the repo's name typed: a base push's approve.
const grantsBatch = (item, action) => item.kind === 'base-push' && action === 'approve';
// A batch's merge grant, as the Inbox offers it (desk-env.mjs mergeGrantState).
const mergeGrantState = (r) => E.mergeGrantState(r.q, (id) => E.repoPermissionOrUnset(r.slug, id));
// The repo's name typed as confirm, for a write that grants a whole batch; anything else is refused.
const typedRefusal = (confirm, repo, what) => (confirm === repo ? null
  : { refuse: [400, 'confirm', `${what} in ${repo}'s batch, so it needs ${repo} typed exactly to confirm. Nothing ran.`] });
const STATUS = { 0: 200, 10: 202, 11: 409 };
// desk-env's subscription writes refuse with exit 1 or 4 (a DeskConfigError) and leave every file as it
// was, so those are 409, shown as written; a usage error (2) or anything else is 500.
const MOVE_FIELDS = new Set(['key', 'to', 'batch']);
const WORKERS_FIELDS = new Set(['n']);
const SUPERVISOR_FIELDS = new Set(['on', 'confirm']);
// queue.mjs's refusal when another process held the queue's lock past its wait (queue.mjs lock()).
const LOCK_HELD = /\bthe queue is locked by pid\b/;
const SUB_STATUS = { 0: 200, 1: 409, 4: 409 };
const LOGIN_FIELDS = new Set(['op', 'tool', 'name', 'rule']);
// The rules Desk sets: off, and unused to turn one back on. The default has its own op.
const LOGIN_RULES = new Set(['unused', 'off']);
const LOGIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Every subscription write runs in this one lane: a pin and a turn off of the same subscription must not
// pass each other, as desk refuses one against the other.
const SUBS_LANE = ':subscriptions';
const FALLBACK_FIELDS = new Set(['on', 'order']);
const BEHAVIOUR_FIELDS = new Set(['value']);
const BEHAVIOUR_REPO_FIELDS = new Set(['value', 'repos']);
// The numbered subscriptions' routes. A number, a name and a model only ever reach desk-env as one
// argument each, and none may read as a flag; desk-env decides whether each is one it takes.
const SUB_N = /^[1-9]\d{0,3}$/;
const GO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SUB_ROLES = new Set(['coding', 'reviews']);
// A write naming a subscription by number names it as read too ({kind, name}): see byNumber.
const ROLE_FIELDS = new Set(['role', 'kind', 'name']);
const MODEL_FIELDS = new Set(['model', 'kind', 'name']);
const PIN_FIELDS = new Set(['subscription', 'kind', 'name']);
const ADD_FIELDS = new Set(['kind', 'name']);
// A Token Pass key is saved before its subscription is added: desk-env adds one only once Vercel takes it.
const TOKEN_PASS = VERCEL_TOKEN_PASS.kind;
// What the window says of an OpenCode Go key, by its state as go-usage.mjs checkGoKey names it.
const KEY_LABEL = { missing: 'waiting for key', accepted: 'ready', refused: 'key refused', error: 'key not checked' };
// How long an added subscription's sign-in is waited for (screen-spec §11.4, the canvas's 10 min).
export const ADD_WAIT_MS = 10 * 60 * 1000;
// Try again on the Bills tab reads one supplier again (cost-cache.mjs refresh --supplier), one reading
// at a time across the machine. Forced, so a supplier read under an hour ago is read anyway, except AWS:
// each Cost Explorer request is billed, so it keeps cost-cache's own once-a-day rule.
const COSTS_LANE = ':costs';
const COST_FIELDS = new Set(['supplier']);
// A lever decision or undo (levers.mjs): a lever, or a pair as <a>+<b>, and a choice as the item offers it.
const LEVER_FIELDS = new Set(['op', 'lever', 'choice']);
const LEVER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}(\+[A-Za-z0-9][A-Za-z0-9_-]{0,63})?$/;
// A choice is a lever's value as the registry names it, which may hold a slash (opencode-go/kimi-k3.1-pro)
// or a plus (narrow+small); levers checks it against the registry itself. It goes to levers as one argument,
// never through a shell.
const CHOICE = /^[A-Za-z0-9][A-Za-z0-9.+_/-]{0,79}$/;
// levers exits 0 once recorded (or with nothing to undo), 2 on a refusal that wrote nothing.
const LEVER_STATUS = { 0: 200, 2: 409 };
// The Levers rebuild runs one at a time across the machine.
const LEVERS_LANE = ':levers';
const ASK_FIELDS = new Set(['seen', 'action', 'text']);
const ASKS_LANE = ':asks';
// The By caller split reads every session transcript, which takes seconds: once per window this often.
const CALLERS_MS = 5 * 60 * 1000;
const binDir =() => (testHome() && process.env.DESK_UI_TEST_BIN) || HERE;

// Each repo's batch budget and what its current batch has spent, as the pass weighs them (desk-env
// batchBudgetOf; spent is its tickets' cost): the live batch whose pass ran last, else the last to run,
// the standing batch (batch null) included. `all` is loadRepos's batches; `raw(slug)` is the budget
// with no queue's own.
//   -> [{ slug, name, batch, budget_usd, spent_usd, used } | { slug, name, budget_usd: null } | { slug, name, error }]
export function budgetRows(all, raw = (slug) => E.batchBudgetRaw(slug)) {
  const slugs = [...new Set(all.map((r) => r.slug))];
  return slugs.map((slug) => {
    const own = all.filter((r) => r.slug === slug);
    const name = own[0].name;
    const last = (r) => Number(r.last) || 0;
    const cur = own.filter((r) => r.q).sort((a, b) => Number(!!b.live) - Number(!!a.live) || last(b) - last(a))[0] ?? null;
    let b;
    try { const { raw: v, label } = E.batchBudgetOf(cur?.q, () => raw(slug) ?? 'none'); b = E.parseBudget(v, label); } catch (e) { return { slug, name, error: e.message.replace(/^desk: /, '') }; }
    if (b.off) return { slug, name, budget_usd: null };
    const spent = Object.values(cur?.q?.tickets ?? {}).reduce((n, t) => n + (Number(t?.cost) || 0), 0);
    return { slug, name, batch: cur?.batch ?? null, budget_usd: b.usd, spent_usd: spent, used: Math.round((100 * spent) / b.usd) };
  });
}
const auditFile = () => join(logDir(), 'audit.jsonl');

// A desk command at `file`, through no shell: { exit, stdout, stderr }, exit null when it did not exit with a code.
const run = (file, args, { cwd, env }, timeout = WRITE_TIMEOUT_MS) => execOut(process.execPath, [file, ...args], { cwd, env, timeout, maxBuffer: 1 << 20 });

function audit(route, argv, exit, more = {}) {
  try {
    mkdirSync(logDir(), { recursive: true });
    appendFileSync(auditFile(), `${JSON.stringify({ at: new Date().toISOString(), route, argv, exit, ...more })}\n`, { mode: 0o600 });
  } catch (e) { console.error(`desk-ui: audit: ${e.message}`); }
}

// ---- the Inbox -------------------------------------------------------------------------------

const SETTLE_EVERY_MS = 60 * 1000;
// A held list a read finds this old is read again behind it; a refresh that failed is not tried again
// by itself for INBOX_RETRY_MS.
const INBOX_STALE_MS = 10 * 60 * 1000;
const INBOX_RETRY_MS = 60 * 1000;
const inboxFile = () => join(logDir(), 'inbox.json');
const PROBE_TIMEOUT_MS = 20 * 1000;
// What a failed gh call says about GitHub: its sign-in gone, or GitHub not answering.
export function githubState(stderr) {
  const text = String(stderr ?? '');
  if (/HTTP 401|Bad credentials|gh auth login|not logged in|token .*invalid/i.test(text)) return { ok: false, reason: 'signin', detail: null };
  const http = /HTTP (\d{3})/.exec(text);
  const line = cutText(text.trim().split('\n')[0], 120);
  return { ok: false, reason: 'down', detail: http ? `gh: HTTP ${http[1]}` : `gh: ${line || 'no answer'}` };
}
// The earliest next check-in across the repos, each at its own §3b Check-in times (the default where unset
// or unread), as ms, or null.
async function nextCheckinOf(slugs, now) {
  const { repoCheckinTimes, DEFAULT_TIMES } = await import('./digest.mjs');
  const { nextCheckin } = await import('./ask-defaults.mjs');
  const ats = [...new Set(slugs)].map((s) => nextCheckin(repoCheckinTimes(s), new Date(now))).filter(Boolean).map(Number);
  if (!slugs.length) ats.push(Number(nextCheckin(DEFAULT_TIMES, new Date(now))));
  return ats.length ? Math.min(...ats) : null;
}
// One cheap GitHub read (rate_limit counts against no limit): { ok: true }, or githubState's answer.
const probeGitHub = () => new Promise((resolve) => {
  execFile('gh', ['api', 'rate_limit', '--silent'], { shell: false, timeout: PROBE_TIMEOUT_MS, encoding: 'utf8' },
    (err, _out, stderr) => resolve(err ? githubState(stderr || err.message) : { ok: true }));
});

// ---- the app build ---------------------------------------------------------------------------

const appDir = () => join(E.deskHome(), 'ui', 'dist');
export const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8' };
// A file of the installed build for a request path (/ is its index.html), or null: only a file of a
// known type inside the build, never a dot name, a directory or a link that leads out of it.
function appFile(path) {
  let rel;
  try { rel = decodeURIComponent(path === '/' ? '/index.html' : path).slice(1); } catch { return null; }
  if (!rel || /[\\\0]/.test(rel) || rel.split('/').some((seg) => !seg || seg.startsWith('.'))) return null;
  const type = TYPES[extname(rel).toLowerCase()];
  if (!type) return null;
  try {
    const root = realpathSync(appDir());
    const real = realpathSync(join(root, rel));
    if (!real.startsWith(`${root}${sep}`) || !statSync(real).isFile()) return null;
    return { body: readFileSync(real), type };
  } catch { return null; }
}

// ---- first run -------------------------------------------------------------------------------

// desk's commands as install.sh installs them: the desk-env command on PATH and the scripts it runs.
const deskInstalled = () => existsSync(join(E.HOME, '.local', 'bin', 'desk-env')) && existsSync(join(E.binDir(), 'desk-env.mjs'));
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// The git repos directly under ~/studia: each folder (not a link) holding a .git, by name.
function gitRepos(root = join(E.HOME, 'studia')) {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter((d) => d.isDirectory() && FOLDER.test(d.name) && existsSync(join(root, d.name, '.git')))
    .map((d) => ({ name: d.name, path: join(root, d.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
// The repos the first run offers, and the only folders /api/terminal opens: none once desk is missing
// or any repo is configured.
const firstRun = (installed = deskInstalled(), repos = E.configuredRepos().length) => (installed && !repos ? gitRepos() : []);
// The folders under the config root's repos/ with no config.md: a setup begun and never finished.
// -> [{ slug, name }], `name` the repo's part of its slug.
function notSetUp() {
  let slugs = [];
  try { slugs = readdirSync(join(E.deskConfigRoot(), 'repos'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
  return slugs.filter((s) => E.SAFE_ID.test(s) && !existsSync(join(E.deskConfigRoot(), 'repos', s, 'config.md')))
    .map((slug) => ({ slug, name: E.shortName(slug) }));
}
function setup() {
  const installed = deskInstalled();
  const from = readInstalled()?.from;
  const repos = E.configuredRepos().length;
  const found = firstRun(installed, repos).map((r) => ({ name: r.name, path: tilde(r.path) }));
  return { installed, checkout: typeof from === 'string' && from ? tilde(from) : null, repos, found };
}

// osascript's arguments for a Terminal window running /desk-setup in `dir`: the folder is the script's
// one argument, quoted for the shell by AppleScript itself, never spliced into the script's text.
export const terminalArgs = (dir) => [
  ...['on run argv', 'tell application "Terminal"', 'activate',
    'do script "cd " & quoted form of (item 1 of argv) & " && claude /desk-setup"', 'end tell', 'end run'].flatMap((l) => ['-e', l]),
  dir];
// -> its exit code, null when it did not exit with one.
const osascript = (args) => new Promise((resolve) => {
  execFile('osascript', args, { shell: false, timeout: 30_000 }, (err) => resolve(err ? (Number.isInteger(err.code) ? err.code : null) : 0));
});
const openTerminal = (dir) => osascript(terminalArgs(dir));
// Terminal running a new subscription's sign-in command, which the server built (logins.mjs signInParts)
// from the folder it chose: the command is osascript's one argument, never part of the script.
export const signInArgs = (command) => [
  ...['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'].flatMap((l) => ['-e', l]),
  command];
const openSignIn = (command) => osascript(signInArgs(command));

// ---- conversations ---------------------------------------------------------------------------

const START_FIELDS = new Set(['purpose', 'repo', 'ticket', 'mode', 'login']);
const FOLDER_FIELDS = new Set(['folder']);
const PURPOSES = new Set(['park', 'ticket', 'blank']);
const SKILL = /^desk-[a-z][a-z0-9-]{0,40}$/;
const TERMINAL_ID = /^[a-f0-9]{16}$/;
const TERMINAL_FIELDS = new Set(['repo', 'skill', 'ticket', 'login', 'cols', 'rows', 'place']);
// A keystroke batch or a paste: at most 3 bytes a character stays under the daemon's 64 KB write.
const MAX_STDIN = 16_000;
const MAX_STDIN_BODY = 128 * 1024;
// openSkill's refusal codes (its own checks and the daemon's) as HTTP statuses; chooseLogin's carry their own.
const OPEN_STATUS = { place: 400, skill: 400, ticket: 400, login: 400, repo: 400, argv: 400, cwd: 400, env: 400,
  checkout: 409, running: 409, busy: 409, limit: 429, unavailable: 503, claude: 503 };
const TERMINAL_STATUS = { not_found: 404, exited: 409, data: 400, unavailable: 503 };
// How long a skill opened in Terminal holds its worktree (its hold record, desk-ui-sessions.mjs writeHold)
// while Terminal's shell has not got there, and how often this server looks for it to drop the record.
const ARRIVE_MS = 10 * 60 * 1000;
const ARRIVE_POLL_MS = 1000;
const EMAIL = /^[^\s@`]{1,128}@[^\s@`]{1,128}\.[^\s@`]{1,63}$/;
const MAX_MESSAGE = 16000;
const MAX_MESSAGE_BODY = 6 * MAX_MESSAGE + 1024;
const sessionsFile = () => registryPath(E.HOME);
const copiesDir = () => join(logDir(), 'copies');
const possessive = (name) => (name.endsWith('s') ? `${name}'` : `${name}'s`);

// `ticket`'s worktree in the repo `slug`, or null when it has none (no ticket, or no folder there).
function ticketWorktree(slug, ticket) {
  const dir = ticket ? E.repoDirs(slug).worktrees : null;
  const wt = dir ? join(dir, ticket) : null;
  return wt && existsSync(wt) ? wt : null;
}

// Who works in `ticket`'s worktree `wt` now, other than this server: its queue worker while it runs on
// this computer or is recorded running in `wt` (a cloud ticket the pass placed here keeps its cloud
// location until its worker has started), or any process whose working directory it is.
// -> { kind: 'worker' | 'process', text } | null, the machine's working directories read without blocking.
async function worktreeUser(wt, ticket, batches) {
  const worker = (t) => runningHere(t) || (t?.state === 'running' && t.worktree === wt);
  if (batches.some((b) => worker(b.q?.tickets?.[ticket]))) return { kind: 'worker', text: `${ticket}'s worker is running in its worktree` };
  const hold = heldBy(E.HOME, wt);
  if (hold) return { kind: 'process', text: hold.why };
  const users = dirUsers(wt, [process.pid], await processCwdsAsync()) ?? [];
  return users.length ? { kind: 'process', text: `its worktree is the working directory of ${usersText(users)}` } : null;
}

// Whether `wt`'s claim lock is held now, read without taking it: by the pass starting a worker there, or
// by another conversation's start.
const claimHeld = (wt) => isHeld(claimLock(E.HOME, wt));

// The queue record of `ticket` while desk has it parked on a question, or undefined.
const parkedTicket = (ticket, batches) =>
  batches.map((b) => b.q?.tickets?.[ticket]).find((x) => x?.state === 'parked' && typeof x.park?.question === 'string');

// Whether a conversation may put its child in `ticket`'s worktree `wt` now, read from the queue as it is
// (`batchesNow()`) under the worktree's claim lock, which the pass takes to record a worker running
// there (claimLock). -> { why } when it may not; else { release }, the lock held until `release()`, called
// once the conversation's entry is saved, which then holds the worktree against the pass.
async function worktreeClaim(wt, ticket, batchesNow) {
  const lock = claimLock(E.HOME, wt);
  let got;
  try { got = tryLock(lock); } catch (e) { return { why: `its worktree's claim lock could not be taken (${e.message})` }; }
  if (got !== true) return { why: `the pass is starting ${ticket}'s worker in its worktree` };
  let why;
  try { why = (await worktreeUser(wt, ticket, await batchesNow()))?.text; } catch (e) { why = `desk's queue could not be read (${e.message})`; }
  if (why) { unlock(lock); return { why }; }
  return { release: () => unlock(lock) };
}

// Where a conversation about `ticket` runs: its worktree, which the conversation then holds against the
// pass, when one exists and nobody works in it; a fresh clone of it when somebody does; with no ticket
// or no worktree, the repo's checkout. -> { cwd, copy?, release? } | { error }, `release` as worktreeClaim's
async function conversationFolder({ slug, ticket, batchesNow, checkout, inFolder }) {
  const wt = ticketWorktree(slug, ticket);
  if (!wt) return { cwd: checkout };
  if (!inFolder(wt)) {
    const claim = await worktreeClaim(wt, ticket, batchesNow);
    if (claim.release) return { cwd: wt, release: claim.release };
  }
  const copy = join(copiesDir(), `${ticket}-${randomBytes(6).toString('hex')}`);
  mkdirSync(copiesDir(), { recursive: true, mode: 0o700 });
  const git = (argv) => new Promise((resolve) => {
    execFile(argv[0], argv.slice(1), { shell: false, timeout: READ_TIMEOUT_MS }, (err, stdout) => resolve({ exit: err ? (Number.isInteger(err.code) ? err.code : null) : 0, out: String(stdout ?? '').trim() }));
  });
  const failed = (what, exit) => {
    rmSync(copy, { recursive: true, force: true });
    return { error: `Could not copy ${ticket}'s worktree for this conversation (${what} exited ${exit ?? 'without a code'}), so nothing started.` };
  };
  // A clone's origin is the folder it was cloned from, which names no repo, so desk commands in the copy
  // would find no config: it takes the worktree's own origin, as desk-env currentRepo reads it. Read
  // before the clone, so a worktree removed meanwhile fails the clone rather than leave a copy with none.
  const url = (await git(['git', '-C', wt, 'remote', 'get-url', 'origin'])).out;
  const clone = ['git', 'clone', '--quiet', '--shared', wt, copy];
  const cloned = await git(clone);
  audit('/api/sessions', clone, cloned.exit, { repo: slug, ticket });
  if (cloned.exit !== 0) return failed('git clone', cloned.exit);
  if (url) {
    const setUrl = ['git', '-C', copy, 'remote', 'set-url', 'origin', url];
    const set = await git(setUrl);
    // The audit log never holds a credential an https origin carries in its user part.
    audit('/api/sessions', [...setUrl.slice(0, -1), url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1<redacted>@')], set.exit, { repo: slug, ticket });
    if (set.exit !== 0) return failed('git remote set-url', set.exit);
  }
  return { cwd: copy, copy };
}

// The quotes a conversation is seeded with: for a ticket desk parked, its park question as written.
// -> [{ source, text }]
function parkSeed({ ticket, batches }) {
  if (!ticket) return [];
  const t = parkedTicket(ticket, batches);
  return t ? [{ source: 'desk park', text: t.park.question }] : [];
}

// ---- Settings (screen-spec §9, desk-ui-settings.mjs) --------------------------------------------
//   GET  /api/settings/repos                 [{ slug, name }]: every repo folder under the config root,
//                                            with or without its config.md
//   GET  /api/settings/repos/<slug>          repoSettings: its rows, or why they can't be read
//   GET  /api/settings/subscriptions         subscriptionsView, read only
//   GET  /api/settings/install               installView, with the skill and plugin updates counted
//                                            at most every 6 h in the background (skills-upstream)
//   GET  /api/settings/behaviours            behavioursView: every on/off setting and its values, read afresh
//   PUT  /api/settings/behaviours/<name>/machine {value}         desk-env machine set <name>=<value>
//   PUT  /api/settings/behaviours/<name>/repos {value, repos}    desk-env repo set in each repo named by slug
//                                            that reads another value
//                                            Both answer { results: [{ slug, was, ok, said }], view }, view as the GET
//                                            reads it after them: 200 once every write took, else 409 (500 where
//                                            desk-env failed rather than refused) with the first refusal as `error`
//   POST /api/settings/install-log           opens the app build's log (desk-ui-build.log) on the Mac;
//                                            nothing else, so the request carries nothing
// The `server` event, on the change stream, and /api/meta carry appState: { app: { build, failed },
// installed, restartRequired }. The event is sent when install.sh moves one of them, with `released`
// ({ from, commits }) when the installed commit moved forward on main, and `restarting` when this server is stopped
// while the installed commit is not the one it runs.
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*__[A-Za-z0-9._-]+$/;
const repoFolders = (root = E.deskConfigRoot()) => {
  let slugs;
  try { slugs = readdirSync(join(root, 'repos')).filter((s) => SLUG.test(s)).sort(); } catch { return []; }
  const names = E.shownNames(slugs);
  return slugs.map((slug, i) => ({ slug, name: names[i] }));
};
const CHECK_EVERY_MS = 60 * 1000;
const openFile = (file) => new Promise((resolve) => {
  execFile('open', [file], { shell: false, timeout: 30_000 }, (err) => resolve(err ? (Number.isInteger(err.code) ? err.code : null) : 0));
});

// `events` passes options to the change stream's feed (makeFeed): the tests' clock and intervals.
// `terminal(dir)` opens Terminal for /api/terminal (openTerminal), `signin(command)` for an added
// subscription's sign-in (openSignIn), `handoff(command)` for a conversation handed off to Terminal
// (openSignIn, which runs any one command there), and `github()` checks GitHub before
// the Inbox settles (probeGitHub); the tests pass stubs. `settings` holds Settings' stand-ins:
// `check(src, sha)` for main's tests check (releaseCheck), `updates()` for the skill and plugin count
// (readUpdates), `open(file)` for the install log (openFile), `appEveryMs` for the app build's watch and
// `running()` for the desk commit this server runs (runningVersion).
// `chat` passes the conversations' options: `seed(about)` -> the quotes (ticketSeed), `now`, `checkMs`.
// `pr` passes options to the ticket page's PR reader (makePrReader): the tests' gh stub and clock; `jira`
// the same to its Jira reader (makeJiraReader): a desk-jira stub and clock.
// `workers` passes options to the worker log streams (makeWorkerStreams): the tests' rate and poll.
// `ptyd` names the pty daemon's socket (desk-ptyd.mjs socketPath).
// `memory` passes options to the server's memory watch (desk-ui-timing.mjs memoryWatch): the tests' `rss()`,
// and `everyMs` between samples.
// `preload` passes options to the preloader (desk-ui-preload.mjs makePreloader): the tests' `loader` in
// place of the low-priority child, and `budget`. `needsYou.run(file, args, opts, timeout)` stands in for
// the needs-you list child, for a test that counts them. `restart` passes options to Restart Desk
// (desk-ui-restart.mjs makeRestart): the tests' `goneMs`.
export function makeServer({ restart: restartOptions = {}, p = port(), log = (line) => console.log(line), events = {}, terminal = openTerminal, signin = openSignIn, handoff = openSignIn, github = probeGitHub, chat = {}, pr = {}, jira = {}, settings = {}, workers = {}, ptyd = ptydSocket(), memory = {}, panes = {}, preload = {}, needsYou = {} } = {}) {
  const origin = `http://${HOST}:${p}`;
  const hosts = new Set([`${HOST}:${p}`, `localhost:${p}`]);
  const sessions = new Map(); // session id -> { load, measure, expires }
  const lanes = new Map(); // repo slug -> the end of its last queued write
  // Names this run of the server on every response, so Desk.app can tell a restart (which signed
  // everyone out) from the same server refusing it again. It grants nothing.
  const boot = randomBytes(8).toString('hex');
  const clock = events.now ?? Date.now; // the feed's, which dates each model it reads
  // The server's own resident memory, sampled every MEMORY_SAMPLE_MS and on each Health read. The feed's
  // Health badge counts its warning too, and rebuilds when the warning starts or clears.
  const mem = memoryWatch({ now: clock, ...memory });
  // Each model's needs-you count can start a refresh of the Inbox's held list.
  const paneCache = makePaneCache({ now: clock, ...panes, inv: (data) => feed.announce('inv', data) });
  const feed = makeFeed({ memory: () => mem.over(), ...events, onChange: (repo) => { paneCache.invalidate(repo === 'machine' ? null : repo); events.onChange?.(repo); }, onModel: (m) => { events.onModel?.(m); sawNeedsYou(m?.body?.needs_you?.count); } });
  // The warning starts on the clock, between samples, so each sample compares it with the last one's.
  let memWarned = false;
  const sampleMemory = () => { collect(); mem.sample(); const warned = !!mem.over(); if (warned !== memWarned) { memWarned = warned; feed.changed(); } };
  const memTimer = setInterval(sampleMemory, memory.everyMs ?? MEMORY_SAMPLE_MS);
  memTimer.unref();
  // The Levers reads (desk-ui-levers.mjs), loaded with the first one: they import the Levers build.
  let levers = null;
  const leversOf = async () => (levers ??= (await import('./desk-ui-levers.mjs')).makeLevers({ now: clock }));
  const leversRead = async (page) => {
    const l = await leversOf();
    return page === 'ops' ? l.ops() : l.page(page);
  };
  // The unblock map's reads (desk-ui-unblock.mjs), loaded with the first one: they import desk-q's JSON views.
  let maps = null;
  const mapsOf = async () => (maps ??= (await import('./desk-ui-unblock.mjs')).makeUnblock({ now: clock, rebuild: async ({ force }) => {
    const args = force ? ['--force'] : [], r = await run(join(binDir(), 'unblock-refresh.mjs'), args, { env: E.otherRepoEnv() });
    if (force) audit('/api/unblock/refresh', ['unblock-refresh.mjs', ...args], r.exit);
    if (r.exit !== 0) throw new Error(`unblock-refresh exited ${r.exit}: ${cutText(r.stderr.trim(), 300)}`);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  } }));
  const prs = makePrReader(pr);
  const preloader = makePreloader(preload);
  const streams = makeWorkerStreams({ tilde, ...workers });
  const jiras = makeJiraReader(jira);
  const seed = chat.seed ?? ticketSeed;
  // A conversation's child runs in its repo's checkout on its subscription's login folder, with no
  // API key, so it is billed to that subscription.
  // One that ran in its ticket's worktree starts again there only while nobody else works in it.
  const broker = makeBroker({ file: sessionsFile(), now: chat.now, checkMs: chat.checkMs,
    envOf: (e) => ({ ...loginEnv({ tool: 'claude', configDir: e.configDir }, E.otherRepoEnv()), DESK_REPO_DIR: e.cwd, DESK_REPO_ROOT: e.cwd }),
    busy: async (e, claim) => {
      const dir = e.ticket && !e.copy ? E.repoDirs(e.slug).worktrees : null;
      if (!dir || e.cwd !== join(dir, e.ticket)) return null;
      const held = await worktreeClaim(e.cwd, e.ticket, async () => (await loadAll()).all.filter((r) => r.slug === e.slug));
      if (held.why) return held.why;
      try { claim(); } finally { held.release(); }
      return null;
    },
    // The session recorded its ticket's answer itself: the Inbox reads needs-you again, and the panel
    // says when the worker resumes.
    onRecorded: async (e) => {
      feed.changed();
      return ticketPassAt((await loadAll()).all.filter((r) => r.slug === e.slug), e.ticket);
    } });
  // The terminals live in the pty daemon, so they outlast this server; it only asks for them.
  const terminals = makeTerminals({ socket: ptyd });
  const restart = makeRestart({ target: `${domain()}/${LABEL}`, jobPid, rss: () => mem.sample(), settling: () => !!inboxState.settling,
    turns: () => broker.list().filter((c) => c.state === 'running' || c.state === 'starting').length,
    audit: (argv, exit, more) => audit('/api/restart', argv, exit, more), ...restartOptions });

  const mutations = new WeakMap();
  const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
    const text = Buffer.isBuffer(body) ? body : type.startsWith('application/json') ? JSON.stringify(body) : String(body);
    // Invalidate before returning a write, independently of when its filesystem event arrives.
    if (mutations.has(res)) { paneCache.invalidate(mutations.get(res)); mutations.delete(res); }
    res.writeHead(status, { ...BASE_HEADERS, 'X-Desk-Boot': boot, 'Content-Type': type, 'Content-Length': Buffer.byteLength(text), ...extra });
    res.end(text);
  };
  const refuse = (res, status, code, message) => send(res, status, { error: { code, message } });

  function session(req) {
    const sids = cookiesOf(req).slice(0, 8); // cut-ok: a list
    if (!sids.length) return null;
    for (const [id, s] of sessions) {
      if (s.expires <= Date.now()) { sessions.delete(id); continue; }
      if (sids.some((sid) => same(id, sid))) return s;
    }
    return null;
  }
  function signIn(measure) {
    const alike = [...sessions].filter(([, s]) => s.measure === measure);
    if (alike.length >= (measure ? MAX_MEASURING : MAX_SESSIONS)) sessions.delete(alike[0][0]);
    const id = randomBytes(32).toString('hex'), load = randomBytes(32).toString('hex');
    sessions.set(id, { load, measure, expires: Date.now() + SESSION_MS });
    return { id, load };
  }

  // Read afresh, as the machine profile is not watched. The revision moves with desk's state, not with
  // the clock or free memory, and is the change stream's. A rebuild still running after SNAPSHOT_WAIT_MS
  // is not waited out (so it answers within 2 s): the model already read is answered, with its
  // time in `at`, and the rebuild's changes reach the window as events after that revision.
  async function snapshot() {
    const m = await feed.current({ fresh: true, within: SNAPSHOT_WAIT_MS });
    if (!m) throw new Error('no read model');
    const inbox = await inboxFigures();
    const s = feed.snapshot();
    return inbox ? { ...s, inbox } : s;
  }

  // desk-q's listing (desk-q-model.mjs modelWire), read again once its `at` is REREAD_MS old. With ?at=
  // naming the one the reader holds, an unchanged listing is only { v, at, same: true }: a rebuild that
  // changed nothing in it keeps its `at` for up to REREAD_MS (keepWire), while m.at, when it was read,
  // moves. A reread that fails leaves the feed holding the old read, which is refused once m.at is
  // REREAD_MS old, so desk-q reads the files instead. A held listing under REREAD_MS old is answered at
  // once, never behind a rebuild in flight (no request waits behind the snapshot's); an
  // older one waits on its reread for SNAPSHOT_WAIT_MS at most, as /api/snapshot does.
  async function model(res, query) {
    try {
      const { REREAD_MS } = await import('./desk-q-model.mjs');
      let m = feed.held;
      if (!m) m = await feed.current();
      else if (clock() - (m.wire?.at ?? m.at) > REREAD_MS) m = await feed.current({ fresh: true, within: SNAPSHOT_WAIT_MS });
      else cached(true); // the held listing, answered with no reread (desk-ui-timing.mjs)
      if (!m?.wire) throw new Error('no read model');
      if (clock() - m.at > REREAD_MS) throw new Error('the read model could not be read again');
      return send(res, 200, query.has('at') && Number(query.get('at')) === m.wire.at ? { v: m.wire.v, at: m.wire.at, same: true } : m.wire);
    } catch (e) { console.error(`desk-ui: model: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  function readBody(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  // `job` runs once every earlier write for the same repo has finished, however it ended.
  function inLane(slug, job) {
    const run = (lanes.get(slug) ?? Promise.resolve()).then(job);
    const end = run.then(() => {}, () => {});
    lanes.set(slug, end);
    end.then(() => { if (lanes.get(slug) === end) lanes.delete(slug); });
    return run;
  }

  // loadRepos's listing, read in a worker thread (desk-ui-events.mjs loadOffThread); with `health`
  // (healthJson's options), also /api/health's answer, which asks git and ps, read there from the same listing.
  const loadAll = (now = Date.now(), health = null) => loadOffThread(now, { health });

  // What a write runs, from desk's state read in its turn: { args, shown, at } or { refuse }.
  // The item's actions are needs-you's own list (--no-settle writes nothing), run as a child so its
  // GitHub reads stall no other repo's write. The record names the batch whose item offers the action,
  // so needs-you records it there and not against an archived copy elsewhere.
  // `batch`, where sent, is the item's own batch as the list names it: two batches can list one key
  // (each held on the usage limit lists usage-limit), and the answer goes to the one shown.
  // `action` may be a list, the first the item offers taken (a conversation's answer is an answer to a
  // triage or plan question, and a resume of a park).
  // Only that item is read (--item). One the Inbox's held list shows that no batch lists any more was
  // settled elsewhere since the list was read: { already: 'settled', say }, answered as a record that
  // took with nothing run.
  async function planRecord(repo, key, { action: wanted, text, batch, confirm }) {
    const at = { env: E.otherRepoEnv() };
    const listed = await run(join(HERE, 'needs-you.mjs'), ['list', '--json', '--no-settle', '--item', key, repo], at, READ_TIMEOUT_MS);
    let all;
    try { all = JSON.parse(listed.stdout).items.filter((i) => i.key === key); } catch { all = null; }
    if (listed.exit !== 0 || !all) throw new Error(`needs-you list ${repo} exited ${listed.exit}: ${cutText(listed.stderr.trim(), 300)}`);
    const actions = [wanted].flat();
    // The held list, or the one before it, which a window may still show.
    const held = [heldInbox()?.list, inboxState.before].flatMap((l) => l?.items ?? [])
      .find((i) => i.key === key && i.repo === repo && (batch === undefined || i.batch === batch));
    // A config row set since the list was read no longer groups its parks into the item, and needs-you's
    // record still finds them and arms them on done (recordRepoItem), so done goes on to the record.
    const lateDone = !all.length && held && /^(?:gap|unset):/.test(key) && actions.includes('done') && held.actions.some((a) => a.action === 'done');
    const settled = `${repo} ${key} was already settled elsewhere, so nothing was recorded.`;
    if (!all.length && held && !lateDone) return { already: 'settled', say: settled };
    const items = all.length ? all.filter((i) => batch === undefined || i.batch === batch) : lateDone ? [{ ...held, actions: [{ action: 'done' }] }] : [];
    const offered = [...new Set(items.flatMap((i) => i.actions.map((a) => a.action)))];
    const action = actions.find((a) => offered.includes(a));
    const item = action && items.find((i) => i.actions.some((a) => a.action === action));
    if (!item) return { refuse: [400, 'action', `${repo} ${key} does not offer ${actions.join(' or ')}${offered.length ? ` (it offers ${offered.join(', ')})` : ': nothing there needs you'}.`] };
    // needs-you records a base push's approve for every later pass of the batch.
    const grants = grantsBatch(item, action);
    if (grants) { const no = typedRefusal(confirm, repo, 'Approving the base push lets every later sync run without asking'); if (no) return no; }
    if (!grants && confirm !== undefined) return { refuse: [400, 'confirm', 'Only an answer that grants a whole batch is confirmed by typing. Nothing ran.'] };
    const free = text === undefined ? [] : [text];
    // A late done that finds no parks left to arm was settled outright.
    const readBack = lateDone ? async (ran) => (ran.exit === 11 && /does not count it as needing you/.test(ran.stdout) ? { exit: 0, stdout: `${settled}\n`, already: 'settled' } : {}) : undefined;
    return { args: ['record', item.batch, key, action, ...free], shown: ['record', item.batch, key, action, ...free.map(() => '<redacted>')], at, ...(readBack ? { readBack } : {}) };
  }
  // The batch holding the ticket is batches.mjs's batchHolding, which prefers a live copy to an archived one.
  async function planAnswer(Q, batches, slug, repo, key, { text, approve, digest: seen }) {
    const B = await import('./batches.mjs');
    let held;
    try { held = B.batchHolding(key, slug); } catch (e) { return { refuse: [409, 'ticket', e.message] }; }
    const r = held && batches.find((b) => b.queuePath === held.queue);
    if (!r?.q) return { refuse: [400, 'ticket', `${key} is in no batch of ${repo}.`] };
    const t = r.q.tickets[key];
    // What answer.mjs answers: a parked ticket's question or a triage question still open.
    if (!(t.state === 'parked' || (t.open_questions ?? 0) > 0)) return { refuse: [400, 'answer', `${repo} ${key} has no question to answer.`] };
    const { approveOf } = await import('./batch-state.mjs');
    const awaiting = approve ? approveOf(t) : null;
    if (approve && !awaiting) return { refuse: [400, 'approve', `${repo} ${key} has no write awaiting approval.`] };
    // An approval is of the text the window showed: a park re-written since is read again, not approved.
    if (approve && createHash('sha256').update(awaiting.body).digest('hex') !== seen) return { refuse: [409, 'approve', `${repo} ${key}'s text awaiting approval changed since it was shown. Read the new text, then approve it.`] };
    let at;
    try { at = Q.checkoutOf(r, 'answer it'); } catch (e) { return { refuse: [409, 'checkout', e.message] }; }
    const flag = approve ? ['--approve'] : [];
    return { args: [key, ...flag, text], shown: [key, ...flag, '<redacted>'],
      at: { cwd: at.cwd, env: { ...at.env, DESK_AUTOPILOT_STATE: r.stateDir, DESK_QUEUE: r.queuePath } } };
  }

  // The registers needs-you puts a repo's items off into: its batches', and desk's own for machine-level
  // items such as the screenshot uploader's page.
  const registerDirs = (batches) => [...new Set([...batches.map((r) => r.stateDir).filter(Boolean), E.deskHome()])];
  // A not-now entry is cleared in the register that holds it, by the key the register keeps it under.
  const clearEntry = (entryKey, stateDir) => ({ args: ['clear', '--key', entryKey], shown: ['clear', '--key', entryKey],
    at: { env: { ...E.otherRepoEnv(), DESK_AUTOPILOT_STATE: stateDir } } });

  // The newest entry for the key, in the registers in `dirs`, that still puts it off and that `takes`
  // takes, given the entry and its age: { e, stateDir }, or null.
  async function newestPutOff(dirs, key, takes) {
    const { readRegister, expired } = await import('./not-now.mjs');
    const now = clock();
    let best = null;
    for (const dir of dirs) {
      const reg = readRegister(dir);
      if (!reg.ok) continue;
      for (const e of reg.entries.values()) {
        const at = Date.parse(e.at);
        if (e.ticket !== key || e.dismissed || e.claim || expired(e, now) || !takes(e, now - at)) continue;
        if (!best || at > best.at) best = { at, e, stateDir: dir };
      }
    }
    return best;
  }

  // The newest not-now entry for the key across the repo's registers, put off in the last UNDO_MS.
  async function planUndo(batches, repo, key) {
    const best = await newestPutOff(registerDirs(batches), key, (_e, age) => age <= UNDO_MS);
    if (!best) return { refuse: [400, 'undo', `${repo} ${key} has nothing put off in the last ${UNDO_MS / 60000} minutes to take back.`] };
    return clearEntry(best.e.key, best.stateDir);
  }

  // The register entry that puts the item off is cleared, however old. The Inbox sends the item's `batch`
  // and `entry_key` as its list gives them, and they find the entry in the register itself. The item is
  // never looked for in a second list: one read for this repo alone can name it by another batch, or read
  // another batch's record of it, and so not hold what the Inbox shows. Two batches can put off one key
  // (base-push), each its own item, so `batch` says whose register it is: a named batch's own, or, where it
  // is the repo's name (needs-you-put-off.mjs offBatch), the standing batch's or desk's home. An entry that
  // has ended or was dropped is refused.
  // With no `entry_key`, it is the item put off last of those this repo's list has under the key, so a key
  // whose item is asked again, its old entry left behind, is refused.
  async function planBringBack(batches, repo, key, { batch, entry_key: entry }) {
    const none = { refuse: [400, 'bring-back', `Nothing is put off for ${key} in ${repo}, so there is nothing to bring back.`] };
    if (entry !== undefined) {
      const { standingDir } = await import('./needs-you-shared.mjs');
      const named = batches.find((b) => b.batch != null && b.word === batch);
      const dirs = batch === undefined ? registerDirs(batches) : named ? [named.stateDir] : batch === repo ? [standingDir(batches[0]), E.deskHome()] : [];
      const best = await newestPutOff(dirs, key, (e) => e.key === entry);
      return best ? { ...clearEntry(entry, best.stateDir), relist: true } : none;
    }
    const listed = await run(join(HERE, 'needs-you.mjs'), ['list', '--json', '--no-settle', '--item', key, repo], { env: E.otherRepoEnv() }, READ_TIMEOUT_MS);
    let off;
    try { off = JSON.parse(listed.stdout).put_off_items.filter((i) => i.key === key && i.entry_key && (batch === undefined || i.batch === batch)); } catch { off = null; }
    if (listed.exit !== 0 || !off) throw new Error(`needs-you list ${repo} exited ${listed.exit}: ${cutText(listed.stderr.trim(), 300)}`);
    const { readRegister } = await import('./not-now.mjs');
    const held = (row) => registerDirs(batches).find((dir) => { const reg = readRegister(dir); return reg.ok && reg.entries.get(row.entry_key)?.at === row.put_off_at; });
    const [best] = off.map((row) => ({ row, stateDir: held(row) })).filter((x) => x.stateDir)
      .sort((a, b) => Date.parse(b.row.put_off_at) - Date.parse(a.row.put_off_at));
    return best ? { ...clearEntry(best.row.entry_key, best.stateDir), relist: true } : none;
  }

  async function write(req, res, path, kind, slugPart, keyPart) {
    const body = await jsonOnly(req, res, '', null, MAX_WRITE_BODY);
    if (!body) return;
    let slug, key;
    try { slug = decodeURIComponent(slugPart); key = decodeURIComponent(keyPart); }
    catch { return refuse(res, 400, 'body', 'Send the request as JSON.'); }
    if (!(kind === 'answer' ? KEY : ITEM_KEY).test(key)) return refuse(res, 400, 'ticket', kind === 'answer' ? 'That is not a ticket key.' : 'That is not a needs-you item key.');
    if (kind === 'undo-not-now' && Object.keys(body).length) return refuse(res, 400, 'body', 'Send {} and nothing else.');
    if (kind === 'bring-back' && !Object.entries(body).every(([k, v]) => ['batch', 'entry_key'].includes(k) && typeof v === 'string' && v.length <= 200)) return refuse(res, 400, 'body', 'Send the item\'s batch and entry_key as the list names them, and nothing else.');
    const { text } = body;
    if (text !== undefined && (typeof text !== 'string' || text.length > MAX_TEXT)) return refuse(res, 400, 'text', `The text must be a string of at most ${MAX_TEXT} characters.`);
    if (kind === 'record' && (typeof body.action !== 'string' || !VERB.test(body.action) || NOT_HERE.has(body.action))) return refuse(res, 400, 'action', 'That action is not one this route records.');
    if (kind === 'record' && body.batch !== undefined && (typeof body.batch !== 'string' || body.batch.length > 200)) return refuse(res, 400, 'batch', 'The batch must be the item\'s batch as the list names it.');
    if (body.confirm !== undefined && (kind !== 'record' || typeof body.confirm !== 'string' || body.confirm.length > 200)) return refuse(res, 400, 'confirm', 'Only a record that grants a whole batch takes confirm, the repo\'s name as typed.');
    if (kind === 'answer') {
      if (typeof text !== 'string' || !text.trim()) return refuse(res, 400, 'text', 'An answer needs its text.');
      if (ANSWER_FLAGS.has(text)) return refuse(res, 400, 'text', 'That text reads as one of answer.mjs\'s flags.');
      if (body.approve !== undefined && typeof body.approve !== 'boolean') return refuse(res, 400, 'approve', 'approve is true or false.');
      if (body.approve && !(typeof body.digest === 'string' && /^[0-9a-f]{64}$/.test(body.digest))) return refuse(res, 400, 'digest', 'An approval sends digest, the SHA-256 (hex) of the exact text it approves.');
      if (!body.approve && body.digest !== undefined) return refuse(res, 400, 'digest', 'Only an approval takes digest, the hash of the text it approves.');
    }
    return runPlanned(res, path, slug, kind, WRITES[kind], ({ Q, batches, repo }) => (kind === 'record' ? planRecord(repo, key, body)
      : kind === 'undo-not-now' ? planUndo(batches, repo, key) : kind === 'bring-back' ? planBringBack(batches, repo, key, body) : planAnswer(Q, batches, slug, repo, key, body)));
  }

  // One write in the repo's lane: `plan` reads desk's state in its turn and gives { args, shown, at,
  // extra?, readBack?, changed?, relist? } to run `file` with, { refuse }, or { already } for a write
  // already made, answered as one that took with nothing run. The command's exit is the status; every
  // run is audited. readBack(ran)'s fields join the body; with `changed`, a write that took tells the
  // change stream at once; with `relist`, the next Inbox read answers from a list read after it.
  async function runPlanned(res, path, slug, label, file, plan) {
    let done;
    try {
      const first = await loadAll();
      if (!first.all.some((r) => r.slug === slug)) return refuse(res, 400, 'repo', 'That is not a configured repo.');
      done = await inLane(slug, async () => {
        // Read again in its turn: a write ahead of this one may have changed what the ticket offers.
        const { Q, all } = await loadAll();
        const batches = all.filter((r) => r.slug === slug);
        // needs-you names a repo by its name, the standing batch's.
        const repo = (batches.find((r) => r.batch == null) ?? batches[0]).repo;
        const p = await plan({ Q, all, batches, repo });
        if (p.refuse) return p;
        if (p.already) return { ran: { exit: p.exit ?? 0, stdout: p.say ? `${p.say}\n` : '', stderr: '', already: p.already } };
        const ran = await run(join(binDir(), file), p.args, p.at);
        audit(path, [file, ...p.shown], ran.exit, p.extra);
        if (p.changed && ran.exit === 0) feed.changed();
        if (p.relist && ran.exit === 0) relistInbox();
        return { ran: p.readBack ? { ...ran, ...(await p.readBack(ran)) } : ran, statuses: p.statuses };
      });
    } catch (e) { console.error(`desk-ui: ${label}: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    if (done.refuse) return refuse(res, ...done.refuse);
    return send(res, (done.statuses ?? STATUS)[done.ran.exit] ?? 500, done.ran);
  }

  // POST /api/repos/<slug>/levers {op, lever, choice?}: levers decide <repo> <lever> <choice>, or levers
  // undo <repo> <lever>, in the repo's lane. levers checks the lever and choice itself; its refusal (exit 2,
  // nothing written) is 409 with its words as written.
  async function leverWrite(req, res, path, slugPart, query) {
    const body = await jsonOnly(req, res, query, LEVER_FIELDS);
    if (!body) return;
    let slug;
    try { slug = decodeURIComponent(slugPart); } catch { return refuse(res, 400, 'repo', 'That is not a configured repo.'); }
    const { op, lever, choice } = body;
    if (op !== 'decide' && op !== 'undo') return refuse(res, 400, 'op', 'op is decide or undo.');
    if (typeof lever !== 'string' || !LEVER.test(lever)) return refuse(res, 400, 'lever', "lever is a lever's name, as Levers shows it.");
    if (op === 'undo' && lever.includes('+')) return refuse(res, 400, 'lever', 'levers undo takes one lever: a call on a pair is changed by deciding it again.');
    if (op === 'decide' ? !(typeof choice === 'string' && CHOICE.test(choice)) : choice !== undefined) {
      return refuse(res, 400, 'choice', op === 'decide' ? 'A decision names its choice, as the Inbox offers it.' : 'An undo takes no choice.');
    }
    return runPlanned(res, path, slug, 'levers', 'levers.mjs', ({ repo }) => {
      const args = op === 'decide' ? ['decide', repo, lever, choice] : ['undo', repo, lever];
      return { args, shown: args, at: { env: E.otherRepoEnv() }, changed: true, statuses: LEVER_STATUS };
    });
  }

  // POST /api/asks {seen, action, text?}: ask-groups answer, in its own lane and then each lane of the repos the
  // held list's group is about, so no write to one of them runs beside it. The command checks the group and the
  // action against a list it builds then. Even a refused one may have recorded some members, so the list is
  // always read again.
  async function answerAsk(req, res, path, query) {
    const body = await jsonOnly(req, res, query, ASK_FIELDS, MAX_WRITE_BODY);
    if (!body) return;
    const { seen, action, text } = body;
    if (typeof seen !== 'string' || !/^[0-9a-f]{16}$/.test(seen)) return refuse(res, 400, 'seen', 'seen is the group\'s code, as the Inbox lists it.');
    if (typeof action !== 'string' || !VERB.test(action) || NOT_HERE.has(action)) return refuse(res, 400, 'action', 'That action is not one this route records.');
    if (text !== undefined && (typeof text !== 'string' || text.length > MAX_TEXT)) return refuse(res, 400, 'text', `The text must be a string of at most ${MAX_TEXT} characters.`);
    const free = text?.trim() ? [text] : [];
    const group = [heldInbox()?.list, inboxState.before].flatMap((l) => l?.asks ?? []).find((g) => g.seen === seen);
    const ran = async () => {
      const r = await run(join(binDir(), 'ask-groups.mjs'), ['answer', '--seen', seen, action, ...free], { env: E.otherRepoEnv() });
      audit(path, ['ask-groups.mjs', 'answer', '--seen', seen, action, ...free.map(() => '<redacted>')], r.exit);
      feed.changed();
      relistInbox();
      return r;
    };
    // Always taken in one order, so two groups about the same repos never wait on each other.
    const slugs = [ASKS_LANE, ...new Set((group?.members ?? []).flatMap((m) => m.repos))].sort();
    try {
      const r = await slugs.reduceRight((job, slug) => () => inLane(slug, job), ran)();
      return send(res, STATUS[r.exit] ?? 500, r);
    } catch (e) { console.error(`desk-ui: asks: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
  }

  // POST /api/levers/rebuild {}: levers-view build, one at a time across the machine (the build takes
  // its own machine-wide lock too). A build that took tells the change stream at once.
  async function rebuildLevers(req, res, path, query) {
    const body = await jsonOnly(req, res, query, new Set());
    if (!body) return;
    let ran;
    try {
      ran = await inLane(LEVERS_LANE, async () => {
        const r = await run(join(binDir(), 'levers-view.mjs'), ['build'], { env: E.otherRepoEnv() });
        audit(path, ['levers-view.mjs', 'build'], r.exit);
        if (r.exit === 0) feed.changed();
        return r;
      });
    } catch (e) { console.error(`desk-ui: levers rebuild: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    return send(res, ran.exit === 0 ? 200 : 500, ran);
  }

  // POST /api/unblock/<slug>/refresh {}: a new unblock map, built behind the answer (desk-ui-unblock.mjs refresh).
  async function refreshMap(req, res, slugPart, query) {
    const body = await jsonOnly(req, res, query, new Set());
    if (!body) return undefined;
    const slug = queueId(slugPart)?.id;
    if (!slug) return refuse(res, 400, 'repo', 'That is not a repo.');
    try {
      const r = (await mapsOf()).refresh(slug);
      return send(res, r.status, r.json);
    } catch (e) { console.error(`desk-ui: unblock map: ${e.message}`); return refuse(res, 500, 'read', 'Could not refresh the unblock map; see the server log.'); }
  }

  // A write run on one batch's queue and state, from outside any repo's checkout.
  const batchEnv = (r) => ({ env: { ...E.otherRepoEnv(), DESK_QUEUE: r.queuePath, DESK_AUTOPILOT_STATE: r.stateDir } });

  // POST …/batch/approve: a grant for one batch, only once the repo's name is typed as confirm. The
  // window's own check is not trusted: the typed text is checked here, against desk's state read in turn.
  async function grantBatch(req, res, path, slugPart, query) {
    const body = await jsonOnly(req, res, query, GRANT_FIELDS);
    if (!body) return;
    let slug;
    try { slug = decodeURIComponent(slugPart); } catch { return refuse(res, 400, 'repo', 'That is not a configured repo.'); }
    const { grant, confirm, batch } = body;
    if (typeof grant !== 'string' || !GRANTS.has(grant)) return refuse(res, 400, 'grant', `grant is one of ${[...GRANTS].join(', ')}.`);
    if (typeof confirm !== 'string' || confirm.length > 200) return refuse(res, 400, 'confirm', 'confirm is the repo\'s name, as typed.');
    if (typeof batch !== 'string' || batch.length > 200) return refuse(res, 400, 'batch', 'The batch must be the batch as the Inbox names it.');
    return runPlanned(res, path, slug, 'grant', 'queue.mjs', ({ batches, repo }) => {
      const no = typedRefusal(confirm, repo, 'This lets desk merge every green PR');
      if (no) return no;
      const r = batches.find((b) => b.word === batch);
      if (!r) return { refuse: [400, 'batch', `${repo} has no batch ${batch}.`] };
      if (!r.q) return { refuse: [409, 'batch', `${r.name}'s queue could not be read, so nothing ran.`] };
      const { state, why } = mergeGrantState(r);
      if (state !== 'ask') return { refuse: [409, 'grant', state === 'off' ? `A batch grant would not let desk merge here: ${why}. Nothing ran.` : `${r.name} merges its green PRs already: ${why}. Nothing ran.`] };
      const args = ['set-batch', `approved.${grant}=true`];
      return { args, shown: args, at: batchEnv(r), extra: { batch: r.word } };
    });
  }

  // ---- subscription writes (screen-spec §11.4, desktop-architecture §4.3) ----
  // One desk-env command in the subscriptions lane. A refusal (SUB_STATUS) is desk's own text, sent as
  // written; a write that took tells the change stream at once, so every screen shows it within a second.
  // deskEnvRun runs in a turn of the lane already; deskEnvWrite takes one.
  const deskEnvRun = async (path, args) => {
    const r = await run(join(binDir(), 'desk-env.mjs'), args, { env: E.otherRepoEnv() });
    audit(path, ['desk-env.mjs', ...args], r.exit);
    if (r.exit === 0) feed.changed();
    return r;
  };
  const deskEnvWrite = (path, args) => inLane(SUBS_LANE, () => deskEnvRun(path, args));
  // A desk-env read, parsed: { ran, json }, json null unless it exited 0 printing JSON.
  const deskEnvJson = async (args) => {
    const ran = await run(join(binDir(), 'desk-env.mjs'), args, { env: E.otherRepoEnv() }, READ_TIMEOUT_MS);
    let json = null;
    if (ran.exit === 0) try { json = JSON.parse(ran.stdout); } catch { /* not JSON */ }
    return { ran, json };
  };
  // `owners` is read before the write, which can take a subscription out of the file, and again after it.
  async function runDeskEnv(res, path, args) {
    let ran, owners;
    try { owners = Owners.ownersOverTime(); ran = await deskEnvWrite(path, args); owners.again(); } catch (e) { console.error(`desk-ui: ${args.slice(0, 2).join(' ')}: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    return send(res, SUB_STATUS[ran.exit] ?? 500, Owners.ownWords(ran, owners));
  }

  // ---- every subscription, numbered (Usage & costs' Subscriptions tab) ----
  // desk-env subscription list --json, read in the subscriptions lane, as the list moves a repo's
  // config pin into the file; each row joined with its usage (desk-q-model subscriptionUsageJson). Each
  // OpenCode Go key is checked first (desk-q-model checkGoKeys), so a Go row reads OpenCode's own windows.
  // Whose each row is is read before the list, after it and after the wait on OpenCode (ownersOverTime), and
  // body() judges the rows by every reading so far, a caller's own `owners.again()` included.
  //   -> { body(), owners, goSubs, checks: Map(key file -> this read's check) } | { refuse }
  // The account check (desk-env logins check --json), run in the background and read again once a minute,
  // so a read never waits on the CLIs it calls. Until a check has answered every login reads as usable, as
  // desk-q's Usage does. -> the check's logins, or null
  const loginCheck = { at: -Infinity, logins: null, running: false };
  const checkSaid = (list) => JSON.stringify((list ?? []).map((l) => [l.tool, l.name, l.state, l.why, l.liveEmail]));
  function loginsNow() {
    if (!loginCheck.running && clock() - loginCheck.at >= SIGNIN_EVERY_MS) {
      loginCheck.running = true;
      loginCheck.at = clock();
      run(join(binDir(), 'desk-env.mjs'), ['logins', 'check', '--json'], { env: E.otherRepoEnv() }, READ_TIMEOUT_MS).then((r) => {
        let list = null;
        try { list = JSON.parse(r.stdout).logins; } catch { /* not JSON */ }
        if (r.exit === 0 && Array.isArray(list)) {
          const was = checkSaid(loginCheck.logins);
          loginCheck.logins = list;
          if (checkSaid(list) !== was) feed.changed();
        }
      }).catch((e) => console.error(`desk-ui: logins check: ${e.message}`)).finally(() => { loginCheck.running = false; });
    }
    return loginCheck.logins;
  }
  async function subscriptionsRead() {
    // First read in the lane's turn, as a row a write ahead of this one adds is no disagreement.
    let owners = null;
    const { ran, json } = await inLane(SUBS_LANE, () => { owners = Owners.ownersOverTime(); return deskEnvJson(['subscription', 'list', '--json']); });
    owners.again();
    if (!json) return { refuse: deskRefusal(ran, owners) };
    const logins = loginsNow();
    const G = await import('./go-usage.mjs');
    const { Q, all } = await loadAll();
    const goSubs = G.goSubscriptions();
    const checks = await Q.checkGoKeys(goSubs, G.checkGoKey);
    const checked = logins && new Map(logins.map((l) => [Q.checkKey(l.tool, l.configDir), l]));
    // Joined by kind and name: the numbers move where a row left the file since the list was read.
    const use = new Map(Q.subscriptionUsageJson(all, { now: clock(), checked }).map(({ n, kind, name, ...u }) => [`${kind} ${name}`, u]));
    // A Claude or Codex login whose folder is gone has no usage row, and desk cannot use it. An endpoint
    // subscription missing from this read's usage rows is not signed out: it has its PLAN and MODEL words,
    // and a Token Pass one its credit (desk-env's `credit`) in place of the Month window, with no 5 hour or
    // 7 day window, shaped as desk-q's own credit rows are (desk-q-endpoints.mjs creditJson).
    const EP = await import('./desk-q-endpoints.mjs');
    const endpoint = (s) => {
      const json = { unusable: null, plan_label: planLabel(s.kind, s.plan), model_label: s.model ? withoutProvider(s.kind, s.model) : 'not set', reading: null };
      return !s.credit ? json : EP.creditJson({ tool: s.kind, model: s.model },
        { ...json, reading: { none: ['five_hour', 'seven_day', 'monthly'], why: s.credit.why ?? null, five_hour: null, seven_day: null, monthly: null } });
    };
    const gone = (s) => ({ reading: null, workers: null, limit: null, model_label: 'n/a',
      ...(isEndpointKind(s.kind) ? endpoint(s) : { plan_label: s.kind === 'codex' ? 'Codex' : 'Claude', unusable: { label: 'Signed out', why: 'is signed out' } }) });
    owners.again();
    const body = () => {
      const pools = owners.pools(json.subscriptions);
      const rows = json.subscriptions.map((s) => (owners.theirs(s) ? Owners.restrictedRow(s)
        : { ...s, ...Owners.ownUnusable(use.get(`${s.kind} ${s.name}`) ?? gone(s), owners), pool: pools.get(s.n) }));
      // A limit met on one login is met on every login of its account.
      for (const r of rows) r.limit ??= rows.find((x) => x.pool === r.pool && x.limit)?.limit ?? null;
      return { file: tilde(json.file), exists: json.exists, errors: Owners.ownErrors(json.errors, owners), subscriptions: rows, repos: json.repos, bench: Q.benchCommand() };
    };
    return { body, owners, goSubs, checks };
  }
  // desk-env's refusal of a read (exit 1 or 4: its text, 409, naming no other owner's), or a failure (500).
  // `owners` is read on both sides of it (ownersOverTime).
  const deskRefusal = (ran, owners) => {
    if (SUB_STATUS[ran.exit] !== 409) { console.error(`desk-ui: desk-env exited ${ran.exit}: ${cutText(ran.stderr.trim(), 300)}`); return [500, 'read', "Could not run desk's command; see the server log."]; }
    const said = Owners.ownWords(ran, owners);
    return [409, 'subscription', (said.stderr || said.stdout).trim()];
  };
  // A number the list does not hold is `no_subscription`, apart from a list that could not be read (`subscription`).
  const numberOf = (res, part) => { if (SUB_N.test(part)) return part; refuse(res, 404, 'no_subscription', `There is no subscription #${cutText(String(part), 20)}.`); return null; };
  // The refusal of another owner's subscription, number `n` (subscription-owners.mjs).
  const notYours = (n) => [403, 'restricted', `Subscription #${n} ${Owners.RESTRICTED_WHY}`];
  // The subscription a write names by number, as its body names it read: { kind, name }, or null.
  const whoOf = (body) => (typeof body.kind === 'string' && typeof body.name === 'string' && body.kind.length <= 100 && body.name.length <= 100 ? { kind: body.kind, name: body.name } : null);
  const WHO_SAID = "kind and name are the subscription's, as GET /api/subscriptions lists it at that number.";
  // A write naming a subscription by number. Numbers follow the file's order, so a subscription removed
  // renumbers the ones after it: the write runs, in the lane, only while <n> is still the subscription the
  // caller read there (desk-q's stillNumbered). A number the list lacks goes to desk-env, which refuses it
  // in its own words.   -> { ran, list } | { refuse }
  const byNumber = (path, n, who, args) => inLane(SUBS_LANE, async () => {
    const owners = Owners.ownersOverTime();
    const { ran, json } = await deskEnvJson(['subscription', 'list', '--json']);
    owners.again();
    if (!json) return { refuse: deskRefusal(ran, owners) };
    const s = json.subscriptions.find((x) => x.n === Number(n));
    if (s && owners.theirs(s)) return { refuse: notYours(n) };
    if (s && (s.kind !== who.kind || s.name !== who.name)) return { refuse: [409, 'changed', `The subscriptions changed: #${n} is now ${s.kind} ${s.name}, not ${who.kind} ${who.name}, so nothing was changed. Read them again.`] };
    const wrote = await deskEnvRun(path, args);
    return { ran: Owners.ownWords(wrote, owners.again()), list: json, owners };
  });
  // byNumber, answering its refusal or failure itself.   -> { ran, list } | null when answered
  async function runByNumber(res, path, n, who, args) {
    let done;
    try { done = await byNumber(path, n, who, args); } catch (e) { console.error(`desk-ui: ${args.slice(0, 2).join(' ')}: ${e.message}`); refuse(res, 500, 'read', "Could not run desk's command; see the server log."); return null; }
    if (done.refuse) { refuse(res, ...done.refuse); return null; }
    return done;
  }

  const planRoutes = offThread(new URL('./desk-ui-models.mjs', import.meta.url), 'planRoutes', { idleMs: MODELS_IDLE_MS });
  // GET /api/subscriptions and GET /api/subscriptions/<n>. One OpenCode Go subscription carries `key`,
  // its key as OpenCode judges it now (go-usage.mjs checkGoKey), and `key_file`.
  async function subscriptionsGet(res, part) {
    const n = part === undefined ? null : numberOf(res, part);
    if (part !== undefined && !n) return;
    let r;
    try { r = await subscriptionsRead(); } catch (e) { console.error(`desk-ui: subscriptions: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    if (r.refuse) return refuse(res, ...r.refuse);
    if (!n) return send(res, 200, r.body());
    let rows = r.body().subscriptions;
    const rowNow = () => rows.find((s) => s.n === Number(n));
    let row = rowNow();
    if (!row) return refuse(res, 404, 'no_subscription', `There is no subscription #${n}: the subscriptions are #1 to #${rows.length}.`);
    if (row.restricted) return refuse(res, ...notYours(n));
    let drawn;
    try { drawn = await planRoutes(row.kind, row.name, clock()); } catch (e) { console.error(`desk-ui: routes: ${e.message}`); drawn = { routes_state: 'unreadable', routes: [] }; }
    // That was a wait too, so this row and those that share its allowance are judged again.
    try { r.owners.again(); } catch (e) { console.error(`desk-ui: subscriptions: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    rows = r.body().subscriptions;
    row = rowNow();
    if (row.restricted) return refuse(res, ...notYours(n));
    Object.assign(row, { shared_with: rows.filter((s) => s.pool === row.pool && s.n !== row.n).map((s) => s.n), ...drawn });
    if (row.kind !== GO) return send(res, 200, row);
    const sub = r.goSubs.find((s) => s.n === row.n && s.name === row.name);
    if (!sub) return refuse(res, 409, 'subscription', `#${n} changed while it was read. Read it again.`);
    const c = r.checks.get(sub.dir);
    const state = KEY_LABEL[c.state] ? c.state : 'error';
    return send(res, 200, { ...row, key: { state, label: KEY_LABEL[state], why: c.why ?? null }, key_file: tilde(sub.dir) });
  }

  // GET /api/subscriptions/<n>/models: desk-env subscription models <n> --json, each model OpenCode offers
  // the Go subscription, benched or not.
  async function modelsGet(res, part) {
    const n = numberOf(res, part);
    if (!n) return;
    let r, owners;
    try {
      owners = Owners.ownersOverTime();
      if (owners.numbered(Number(n))) return refuse(res, ...notYours(n));
    } catch (e) { console.error(`desk-ui: models: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    // A row that leaves the file while the command runs can put another owner's at <n>.
    try { r = await deskEnvJson(['subscription', 'models', n, '--json']); owners.again(); } catch (e) { console.error(`desk-ui: models: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    if (owners.numbered(Number(n))) return refuse(res, ...notYours(n));
    return r.json ? send(res, 200, r.json) : refuse(res, ...deskRefusal(r.ran, owners));
  }

  // POST /api/subscriptions {kind: 'opencode-go', name}: desk-env subscription add opencode-go <name>. The
  // answer adds its number and the key file its key goes in, whose folder is made here, open to you only,
  // as desk-q's add makes it (desk-q.mjs startGo). {kind: 'vercel-token-pass', name} is desk-env subscription
  // add vercel-token-pass <name>, once its key is saved where POST /api/subscriptions/key-file said: desk-env
  // adds it only once Vercel takes the key as a Token Pass-scoped one with a pass active, and otherwise
  // refuses (409) saying why, adding nothing. A Claude subscription is added through POST /api/logins.
  async function addSubscription(req, res, path, query) {
    const body = await jsonOnly(req, res, query, ADD_FIELDS);
    if (!body) return;
    const { kind, name } = body;
    if (kind !== GO && kind !== TOKEN_PASS) return refuse(res, 400, 'kind', `kind is ${GO} or ${TOKEN_PASS}: a Claude subscription is added by signing it in (POST /api/logins), and so is a Codex one.`);
    if (typeof name !== 'string' || !GO_NAME.test(name)) return refuse(res, 400, 'name', 'name is letters, digits, dots, dashes and underscores, starting with a letter or digit.');
    let ran;
    try {
      const owners = Owners.ownersOverTime();
      if (owners.reaches(kind, name)) return refuse(res, 403, 'restricted', `This subscription ${Owners.RESTRICTED_WHY}`);
      const wrote = await deskEnvWrite(path, ['subscription', 'add', kind, name]);
      ran = Owners.ownWords(wrote, owners.again());
    } catch (e) { console.error(`desk-ui: add: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    let more = {};
    if (ran.exit === 0) {
      if (kind === GO) try { mkdirSync(goKeysFolder(), { recursive: true, mode: 0o700 }); } catch (e) { console.error(`desk-ui: add: ${e.message}`); }
      const s = (await import('./go-usage.mjs')).endpointSubscriptions().find((x) => x.tool === kind && x.name === name);
      more = { n: s?.n ?? null, key_file: s ? tilde(s.dir) : null };
    }
    return send(res, SUB_STATUS[ran.exit] ?? 500, { ...ran, ...more });
  }

  // POST /api/subscriptions/key-file {kind: 'vercel-token-pass', name}: where the key of a Token Pass
  // subscription added under `name` goes, before it is added, with its folder made here, open to you only,
  // and the command that makes a Token Pass-scoped key. A name desk-env's add would refuse (taken, or its
  // file another subscription's) is refused now (409), and so is another owner's (403), as its add is.
  async function keyFile(req, res, query) {
    const body = await jsonOnly(req, res, query, ADD_FIELDS);
    if (!body) return;
    const { kind, name } = body;
    if (kind !== TOKEN_PASS) return refuse(res, 400, 'kind', `kind is ${TOKEN_PASS}: an OpenCode Go subscription's key file comes with its add (POST /api/subscriptions).`);
    if (typeof name !== 'string' || !GO_NAME.test(name)) return refuse(res, 400, 'name', 'name is letters, digits, dots, dashes and underscores, starting with a letter or digit.');
    let why;
    try {
      const subs = readSubscriptions(E.subscriptionsPath()), owners = Owners.subscriptionOwners({ subs });
      // goNameWhy matches a name whatever its case, and gives the one listed.
      const taken = goNameWhy(subs, name, kind);
      if (owners.reaches(kind, name) || owners.mayName(taken)) return refuse(res, 403, 'restricted', `This subscription ${Owners.RESTRICTED_WHY}`);
      why = subs.errors.length ? `desk can't read ${tilde(E.subscriptionsPath())}: ${Owners.ownErrors(subs.errors, owners).join('; ')} Fix those rows first.` : taken;
    } catch (e) { console.error(`desk-ui: key file: ${e.message}`); return refuse(res, 500, 'read', "Could not read this computer's subscriptions; see the server log."); }
    if (why) return refuse(res, 409, 'name', `${why}.`);
    try { mkdirSync(keysFolder(kind), { recursive: true, mode: 0o700 }); } catch (e) { console.error(`desk-ui: key file: ${e.message}`); }
    return send(res, 200, { kind, name, key_file: tilde(keyPath(kind, name)), key_command: SCOPED_KEY_COMMAND });
  }

  // POST /api/subscriptions/<n>/role {role, kind, name}: desk-env subscription default <role> <n>. The
  // answer adds `was`, the role's default before; for coding, with the workers running on it, which finish
  // there: only new work moves. A row's count is of its coding workers, so a reviews change names none.
  // null where <n> was the default already, or the change did not take.
  async function setRole(req, res, path, part, query) {
    const n = numberOf(res, part);
    if (!n) return;
    const body = await jsonOnly(req, res, query, ROLE_FIELDS);
    if (!body) return;
    const { role } = body;
    if (typeof role !== 'string' || !SUB_ROLES.has(role)) return refuse(res, 400, 'role', 'role is coding or reviews.');
    const who = whoOf(body);
    if (!who) return refuse(res, 400, 'name', WHO_SAID);
    const done = await runByNumber(res, path, n, who, ['subscription', 'default', role, n]);
    if (!done) return;
    const old = done.list.subscriptions.find((s) => s[role] === 'default' && s.n !== Number(n)) ?? null;
    let was = null;
    if (done.ran.exit === 0 && old) {
      let workers = null;
      if (role === 'coding') try {
        const { Q, all } = await loadAll();
        workers = Q.subscriptionUsageJson(all, { now: clock() }).find((u) => u.kind === old.kind && u.name === old.name)?.workers ?? null;
      } catch (e) { console.error(`desk-ui: role: workers: ${e.message}`); }
      // Where whose it is cannot be read again after that load, it is not named.
      let theirs = true;
      try { theirs = done.owners.again().theirs(old); } catch (e) { console.error(`desk-ui: role: ${e.message}`); }
      if (!theirs) was = { n: old.n, kind: old.kind, name: old.name, workers };
    }
    return send(res, SUB_STATUS[done.ran.exit] ?? 500, { ...Owners.ownWords(done.ran, done.owners), was });
  }

  // PUT /api/subscriptions/<n>/model {model, kind, name}: desk-env subscription model <n> <model>, which
  // takes only a benched OpenCode Go model.
  async function setModel(req, res, path, part, query) {
    const n = numberOf(res, part);
    if (!n) return;
    const body = await jsonOnly(req, res, query, MODEL_FIELDS);
    if (!body) return;
    const { model } = body;
    if (typeof model !== 'string' || !MODEL_ID.test(model)) return refuse(res, 400, 'model', 'model is a model id, as GET /api/subscriptions/<n>/models lists it.');
    const who = whoOf(body);
    if (!who) return refuse(res, 400, 'name', WHO_SAID);
    const done = await runByNumber(res, path, n, who, ['subscription', 'model', n, model]);
    if (!done) return;
    return send(res, SUB_STATUS[done.ran.exit] ?? 500, done.ran);
  }

  // PUT /api/repos/<slug>/coding|reviews {subscription: <n>, kind, name} or {subscription: 'default'}:
  // desk-env subscription set <slug> <role> <n|default>. <slug> is the repo's slug, or its name where one
  // repo has it: desk-env resolves it, and refuses an unknown or ambiguous one in its own words.
  async function setRepoPin(req, res, path, slugPart, role, query) {
    const body = await jsonOnly(req, res, query, PIN_FIELDS);
    if (!body) return;
    let repo;
    try { repo = decodeURIComponent(slugPart); } catch { repo = null; }
    if (!repo || !REPO_NAME.test(repo)) return refuse(res, 400, 'repo', 'That is not a configured repo.');
    if (body.subscription === 'default') return runDeskEnv(res, path, ['subscription', 'set', repo, role, 'default']);
    const to = Number.isInteger(body.subscription) && SUB_N.test(String(body.subscription)) ? String(body.subscription) : null;
    if (!to) return refuse(res, 400, 'subscription', 'subscription is a subscription\'s number, or default.');
    const who = whoOf(body);
    if (!who) return refuse(res, 400, 'name', WHO_SAID);
    const done = await runByNumber(res, path, to, who, ['subscription', 'set', repo, role, to]);
    if (!done) return;
    return send(res, SUB_STATUS[done.ran.exit] ?? 500, done.ran);
  }

  // PUT /api/fallback {on?, order?}: the vendor fallback's two machine rows, written as desk-env
  // subscription fallback writes them (desk-env.mjs setVendorFallback), `on` a boolean and `order` the
  // vendors in turn ([] for none). Only the fields sent change: an order alone keeps on/off. 200 is
  // { fallback_chain } as written; a refusal is 400 { error: { code: 'refused', message } } in the
  // command's own words, and nothing is written.
  // Refused in an autopilot worker, as the command is.
  async function setFallback(req, res, path, query) {
    if (process.env.DESK_AUTOPILOT_WORKER === '1' && E.WORKER_DENIED_WRITES.includes('subscription fallback')) {
      return refuse(res, 403, 'worker', "Refused in an autopilot worker: this change is the user's to confirm.");
    }
    const body = await jsonOnly(req, res, query, FALLBACK_FIELDS);
    if (!body) return;
    const { on, order } = body;
    if (on === undefined && order === undefined) return refuse(res, 400, 'fields', 'Send on, order, or both: nothing changed.');
    if (on !== undefined && typeof on !== 'boolean') return refuse(res, 400, 'on', 'on is true or false: nothing changed.');
    if (order !== undefined && (!Array.isArray(order) || order.length > 8 || order.some((v) => typeof v !== 'string' || v.length > 40))) {
      return refuse(res, 400, 'order', 'order is a list of vendors, go and codex, in turn: nothing changed.');
    }
    let done;
    try {
      done = await inLane(SUBS_LANE, () => {
        const r = E.setVendorFallback({ on, order: order?.map((v) => v.trim().toLowerCase()) });
        audit(path, ['setVendorFallback', JSON.stringify({ on, order })], r.refused ? 4 : 0);
        return r;
      });
    } catch (e) { console.error(`desk-ui: fallback: ${e.message}`); return refuse(res, 500, 'write', "Could not write this computer's settings; see the server log."); }
    if (done.refused) return refuse(res, 400, 'refused', done.refused.replace(E.FALLBACK_REFUSED_PREFIX, ''));
    feed.changed();
    let chain = null;
    try { const owners = Owners.ownersOverTime(), { Q, all } = await loadAll(); chain = Owners.ownChain(Q.fallbackChainJson(all), owners.again()); } catch (e) { console.error(`desk-ui: fallback: ${e.message}`); }
    return send(res, 200, { fallback_chain: chain });
  }

  // POST /api/logins {op, tool, name, rule?}: desk-env logins set|default|remove claude <name> [rule];
  // {op: 'add', tool: 'claude'} or {op: 'add', tool: 'codex', name} opens Terminal on a new folder's sign-in, and {op: 'check', tool, name} reads
  // whether it has signed in, adding it as unused once it has.
  async function loginWrite(req, res, path, query) {
    const body = await jsonOnly(req, res, query, LOGIN_FIELDS);
    if (!body) return;
    const { op, tool, name, rule } = body;
    if (op === 'add') return addLogin(res, path, body);
    if (op === 'check') return checkAdded(res, path, body);
    if (!['set', 'default', 'remove'].includes(op)) return refuse(res, 400, 'op', 'op is set, default, remove, add or check.');
    if (tool !== 'claude') return refuse(res, 400, 'tool', 'Desk changes Claude subscriptions. Change a Codex one in desk-q view 6 (Usage).');
    if (typeof name !== 'string' || !LOGIN_NAME.test(name)) return refuse(res, 400, 'name', "name is a subscription's name, as Usage & costs lists it.");
    if (op === 'set' ? !(typeof rule === 'string' && LOGIN_RULES.has(rule)) : rule !== undefined) {
      return refuse(res, 400, 'rule', op === 'set' ? 'rule is unused or off.' : `Only set takes a rule, not ${op}.`);
    }
    let shut;
    try { shut = Owners.subscriptionOwners().reaches(tool, name); } catch (e) { console.error(`desk-ui: logins: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    if (shut) return refuse(res, 403, 'restricted', `This subscription ${Owners.RESTRICTED_WHY}`);
    return runDeskEnv(res, path, ['logins', op, tool, name, ...(op === 'set' ? [rule] : [])]);
  }

  // The sign-in being added for each tool, by tool: { tool, name, dir, folder, at }. One at a time per
  // tool: a new add of that tool replaces it. Folders are numbered per tool, so a Claude add and a Codex
  // add can both be login-2, and a check names its tool as well as its folder. {tool: 'claude'} names
  // itself by its email; {tool: 'codex', name} takes the name as its label, as desk-q's add does.
  const adding = new Map();
  async function addLogin(res, path, { tool, name, rule }) {
    if (tool !== 'claude' && tool !== 'codex') return refuse(res, 400, 'tool', 'Desk adds Claude and Codex subscriptions by signing in. Add an OpenCode Go one with its key.');
    if (rule !== undefined) return refuse(res, 400, 'body', 'An add takes no rule: it is added unused.');
    if (tool === 'claude' && name !== undefined) return refuse(res, 400, 'body', 'Send {op: "add", tool: "claude"} and nothing else: desk names the new folder.');
    if (tool === 'codex' && !(typeof name === 'string' && LOGIN_NAME.test(name))) return refuse(res, 400, 'name', 'name is letters, digits, dots, dashes and underscores, starting with a letter or digit.');
    const L = await import('./logins.mjs');
    let subs, errors;
    try { subs = L.readSubscriptions(E.subscriptionsPath()); errors = Owners.ownErrors(subs.errors, Owners.subscriptionOwners({ subs })); } catch (e) { console.error(`desk-ui: add: ${e.message}`); return refuse(res, 500, 'read', "Could not read this computer's subscriptions; see the server log."); }
    if (errors.length) return refuse(res, 409, 'subscriptions', `desk can't read ${L.tilde(E.subscriptionsPath())}: ${errors.join('; ')} Fix those rows first.`);
    // The folder desk-q's add takes (claude-logins.mjs addingFolder). A Claude sign-in makes its folder;
    // a Codex one is made now, holding its label.
    const { addingFolder } = await import('./claude-logins.mjs');
    let f;
    try { f = addingFolder(tool, subs, { label: tool === 'codex' ? name : null }); } catch (e) { console.error(`desk-ui: add: ${e.message}`); return refuse(res, 500, 'folder', "Could not make the new subscription's folder; see the server log."); }
    const login = L.login({ tool, name: f.name, folder: f.dir, rule: L.STORED_RULES.unused, source: 'found' });
    const parts = L.signInParts(login);
    const exit = await signin(parts.shell);
    audit(path, ['osascript', '<sign-in>', login.folder], exit);
    adding.set(tool, { tool, name: f.name, dir: f.dir, folder: login.folder, at: clock() });
    return send(res, 200, { name: f.name, folder: login.folder, command: parts.shell, then: parts.then, opened: exit === 0, wait_ms: ADD_WAIT_MS });
  }

  // { state: 'waiting' | 'signed-in' | 'failed', … }. Waiting until the folder is signed in, for at most
  // ADD_WAIT_MS; signed in, it is added as unused: pinned to its account where the file pins accounts
  // (logins pin, as desk-q does), else listed unused while the file does not list it (logins.mjs addWrite).
  // Signed in to another owner's account, `same_as` and `email` are null: neither login nor account is named.
  async function checkAdded(res, path, { name, tool, rule }) {
    if (rule !== undefined) return refuse(res, 400, 'body', 'Send {op: "check", tool, name} and nothing else.');
    if (tool !== 'claude' && tool !== 'codex') return refuse(res, 400, 'tool', 'tool is claude or codex, as the add named it.');
    const a = adding.get(tool);
    if (!a || name !== a.name) return refuse(res, 400, 'name', 'No sign-in is being added under that name. Press Add subscription again.');
    // Only this attempt is ended: an add made while its check ran has replaced it, and stays.
    const end = () => { if (adding.get(tool) === a) adding.delete(tool); };
    const base = { name: a.name, folder: a.folder };
    let owners, checked;
    try {
      owners = Owners.ownersOverTime();
      // --folder lists the new folder whatever its check found, so a check that errors is shown, not waited on.
      checked = await run(join(binDir(), 'desk-env.mjs'), ['logins', 'check', '--json', '--folder', a.name], { env: E.otherRepoEnv() }, READ_TIMEOUT_MS);
      owners.again();
    } catch (e) { console.error(`desk-ui: add: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    let list = null;
    try { list = JSON.parse(checked.stdout).logins; } catch { /* not JSON */ }
    if (checked.exit !== 0 || !Array.isArray(list)) {
      end();
      const { exit, stdout, stderr } = Owners.ownWords(checked, owners);
      return send(res, 200, { ...base, state: 'failed', why: 'check', exit, stdout, stderr });
    }
    const l = list.find((x) => x.tool === a.tool && x.configDir === a.dir);
    const signedIn = l && (l.state === 'signed in' || (l.state === 'not set up' && l.liveEmail));
    if (!signedIn) {
      if (l?.state === 'error') { end(); return send(res, 200, { ...base, state: 'failed', why: 'error', stderr: l.why ?? '' }); }
      if (clock() - a.at >= ADD_WAIT_MS) { end(); return send(res, 200, { ...base, state: 'failed', why: 'timeout' }); }
      return send(res, 200, { ...base, state: 'waiting', since: a.at });
    }
    // desk-env names no login a Codex sign-in shares its account with, nor a removed one, so that is asked here.
    const onTheirs = owners.onTheirs(a.tool, a.dir, l.liveEmail ?? l.email);
    if (l.sameAs || onTheirs) {
      end();
      const theirs = onTheirs || owners.hides(a.tool, l.sameAs);
      return send(res, 200, { ...base, state: 'failed', why: 'same', email: theirs ? null : l.liveEmail ?? l.email, same_as: theirs ? null : l.sameAs });
    }
    const { addWrite } = await import('./logins.mjs');
    const listed = l.pinnable ? null : addWrite(a.tool, l.name, l);
    const write = l.pinnable ? ['logins', 'pin', a.tool, l.name] : listed ? ['logins', ...listed] : null;
    end();
    const done = { ...base, email: l.liveEmail ?? l.email, plan: l.plan ?? null, ran: write ? ['desk-env', ...write].join(' ') : null };
    if (!write) { feed.changed(); return send(res, 200, { ...done, state: 'signed-in' }); }
    let ran;
    try { const wrote = await deskEnvWrite(path, write); ran = Owners.ownWords(wrote, owners.again()); } catch (e) { console.error(`desk-ui: add: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    // Judged again after the write, as their snapshot may have come to record the account meanwhile.
    if (owners.onTheirs(a.tool, a.dir, l.liveEmail ?? l.email)) Object.assign(done, { email: null, plan: null });
    if (ran.exit !== 0) return send(res, 200, { ...done, state: 'failed', why: 'write', exit: ran.exit, stdout: ran.stdout, stderr: ran.stderr });
    return send(res, 200, { ...done, state: 'signed-in' });
  }

  // POST …/tickets/<KEY>/stop {}: queue.mjs stop <KEY> on the batch holding it, only while that batch
  // records it running; anything else runs nothing. The ticket's state is read in its turn before the
  // command and again after it, so the window tells a refusal from a stop that ended its worker but not
  // cleanly by state, never by the command's wording.
  async function stopWorker(req, res, path, slugPart, keyPart, query) {
    const body = await jsonOnly(req, res, query, null);
    if (!body) return;
    if (Object.keys(body).length) return refuse(res, 400, 'body', 'Send {} and nothing else.');
    let slug, key;
    try { slug = decodeURIComponent(slugPart); key = decodeURIComponent(keyPart); } catch { return refuse(res, 400, 'ticket', 'That is not a ticket key.'); }
    if (!E.SAFE_ID.test(key) || key.includes('..') || key.startsWith('-')) return refuse(res, 400, 'ticket', 'That is not a ticket key.');
    return runPlanned(res, path, slug, 'stop', 'queue.mjs', async ({ Q, all, batches, repo }) => {
      const h = await holding(all, slug, key);
      if (h.refuse) return { refuse: h.refuse[0] === 404 ? [409, 'running', `${key} is not running in ${repo}, so nothing was stopped.`] : h.refuse };
      const r = h.r;
      const t = r.q.tickets[key];
      if (t?.state !== 'running' || !r.stateDir || !r.queuePath) return { refuse: [409, 'running', `${key} is not running in ${repo}${t ? ` (it is ${t.state})` : ''}, so nothing was stopped.`] };
      let at;
      try { at = Q.checkoutOf(r, `stop ${key}`); } catch (e) { return { refuse: [409, 'checkout', e.message] }; }
      const { stoppedHold } = await import('./batch-state.mjs');
      const stateOf = (x) => (x ? { state: x.state, held: stoppedHold(x), stage: x.last_round?.stage ?? x.stage ?? null, at: x.park?.since ?? x.updated_at ?? null } : { state: null, held: false, stage: null, at: null });
      const before = stateOf(t);
      // Read back from the queue file itself, as the command left it.
      const after = () => { try { return stateOf(JSON.parse(readFileSync(r.queuePath, 'utf8')).tickets?.[key]); } catch { return null; } };
      // A pass running now is waited for, but only so long that the command answers before the write's own timeout.
      // Never name the read-back `then`: plan() is awaited, and a thenable would never settle.
      return { args: ['stop', key], shown: ['stop', key], extra: { batch: r.word ?? null },
        at: { cwd: at.cwd, env: { ...at.env, DESK_QUEUE: r.queuePath, DESK_AUTOPILOT_STATE: r.stateDir, DESK_STOP_PASS_WAIT_MS: String(STOP_PASS_WAIT_MS) } },
        readBack: () => ({ before, after: after() }) };
    });
  }

  // The Queue writes name a Queue by its id: the repo's slug for its standing batch, or <slug>:<batch>.
  // -> { id, slug } or null for one that is not an id at all.
  const queueId = (idPart) => {
    let id;
    try { id = decodeURIComponent(idPart); } catch { return null; }
    return id && id.length <= 300 ? { id, slug: id.split(':')[0] } : null;
  };
  // One Queue as the page shows it, read again after a write: what it says about the change, with what
  // the Queue's workers control sets (its own batch's worker count, cap and workers running, which on a
  // repo's merged row are not the row's totals; null with no batch). Both are built in loadAll's worker
  // thread (desk-ui-events.mjs queueView), as their needs count asks git and their slots ask ps.
  // `home` also gives the Repos screen's part of home at the same time (homeView). -> { all, page, controls, home }
  const queueNow = async (id, now = clock(), { home = false, load = loadOffThread } = {}) => {
    const got = await load(now, { queue: { id, at: now }, home: home ? now : null });
    return { all: got.all, page: got.queue?.page ?? null, controls: got.queue?.controls ?? null, home: got.home };
  };

  // POST /api/repos/<id>/move {key, to, batch?}: queue.mjs move on the batch holding <KEY>. A position
  // counts within that batch, so `batch` (the batch of the row it was dropped on, null for the standing
  // one) must be it. A refusal because a pass held the queue's lock is told apart from any other by
  // queue.mjs's own words, as `lock`.
  async function moveTicket(req, res, path, idPart, query) {
    const body = await jsonOnly(req, res, query, MOVE_FIELDS);
    if (!body) return;
    const q = queueId(idPart);
    if (!q) return refuse(res, 400, 'repo', 'That is not a repo.');
    const { key, to, batch } = body;
    if (typeof key !== 'string' || !E.SAFE_ID.test(key) || key.includes('..') || key.startsWith('-')) return refuse(res, 400, 'ticket', 'That is not a ticket key.');
    if (!(to === 'last' || (Number.isInteger(to) && to >= 1 && to <= 100000))) return refuse(res, 400, 'to', 'to is a position from 1, or last.');
    if (!(batch === undefined || batch === null || (typeof batch === 'string' && batch.length <= 200))) return refuse(res, 400, 'batch', 'batch is the batch of the row it was dropped on, or null.');
    return runPlanned(res, path, q.slug, 'move', 'queue.mjs', async ({ all }) => {
      const place = all.find((r) => r.id === q.id && r.slug === q.slug);
      if (!place) return { refuse: [404, 'repo', 'That is not a configured repo or batch.'] };
      const h = await holding(all, q.slug, key);
      if (h.refuse) return { refuse: h.refuse[0] === 404 ? [409, 'ticket', `${key} is in no batch of ${place.repo ?? place.name}, so nothing moved.`] : h.refuse };
      const { r } = h;
      if (place.batch != null && r !== place) return { refuse: [409, 'ticket', `${key} is not in ${place.name}, so nothing moved.`] };
      if (batch !== undefined && (r.batch ?? null) !== batch) return { refuse: [409, 'batch', `${key} is in another batch, whose places are counted apart, so nothing moved.`] };
      const args = ['move', key, String(to)];
      return { args, shown: args, extra: { batch: r.word ?? null }, at: batchEnv(r), changed: true,
        readBack: async (ran) => (ran.exit === 0
          ? { row: (await queueNow(q.id)).page?.rows.find((x) => x.key === key && !x.kind) ?? null, lock: false }
          : { lock: LOCK_HELD.test(ran.stderr) }) };
    });
  }

  // POST /api/repos/<id>/workers {n}: the Queue's own batch's worker count, as desk-q's workers command
  // sets it. Above the repo's cap is refused here, as desk-q refuses it; above the machine's room goes
  // ahead, and the answer says how many could start.
  async function setWorkers(req, res, path, idPart, query) {
    const body = await jsonOnly(req, res, query, WORKERS_FIELDS);
    if (!body) return;
    const q = queueId(idPart);
    if (!q) return refuse(res, 400, 'repo', 'That is not a repo.');
    const { n } = body;
    if (!(Number.isInteger(n) && n >= 0 && n <= 1000)) return refuse(res, 400, 'n', 'n is a whole number of workers from 0.');
    return runPlanned(res, path, q.slug, 'workers', 'queue.mjs', ({ all }) => {
      const r = all.find((b) => b.id === q.id && b.slug === q.slug);
      if (!r) return { refuse: [404, 'repo', 'That is not a configured repo or batch.'] };
      if (!r.q) return { refuse: [409, 'batch', `${r.name} has no batch yet, so it has no workers to set.`] };
      if (n > r.cap) return { refuse: [400, 'n', `${r.cap} is this repo's cap. Change the cap in /desk-setup.`] };
      const args = ['set-batch', `concurrency=${n}`, 'concurrency_by=user'];
      return { args, shown: args, extra: { batch: r.word ?? null }, at: batchEnv(r), changed: true,
        readBack: async (ran) => {
          if (ran.exit !== 0) return {};
          const now = clock();
          const { all: after, controls: c, home } = await queueNow(q.id, now, { home: true });
          // The batch whose count was set: its workers, and its own next pass, not a sibling batch's.
          const own = after.filter((b) => b.id === q.id);
          return { n, running: c?.running ?? 0, room: home.room, next_pass_at: nextPassAt(own, now) };
        } };
    });
  }

  // POST /api/repos/<slug>/supervisor {on, confirm?}: supervisor.mjs install or uninstall in the repo's
  // checkout, as desk-q's supervisor on and off run it: on reads the agent's status first, so one
  // loaded is left as it is, and a failed install from none is taken away (run-by.mjs undoInstall).
  // install itself picks the interval. Off stops every pass, so it needs the repo's name typed,
  // checked here against desk's state read in turn.
  async function setSupervisor(req, res, path, slugPart, query) {
    const body = await jsonOnly(req, res, query, SUPERVISOR_FIELDS);
    if (!body) return;
    let slug;
    try { slug = decodeURIComponent(slugPart); } catch { return refuse(res, 400, 'repo', 'That is not a configured repo.'); }
    const { on, confirm } = body;
    if (typeof on !== 'boolean') return refuse(res, 400, 'on', 'on is true or false.');
    if (on && confirm !== undefined) return refuse(res, 400, 'confirm', 'Turning the supervisor on needs no typing.');
    if (!on && (typeof confirm !== 'string' || confirm.length > 200)) return refuse(res, 400, 'confirm', 'confirm is the repo\'s name, as typed.');
    return runPlanned(res, path, slug, 'supervisor', 'supervisor.mjs', async ({ Q, batches, repo }) => {
      if (!on) { const no = typedRefusal(confirm, repo, 'Turning off the supervisor stops every pass'); if (no) return no; }
      const r = batches.find((b) => b.batch == null) ?? batches[0];
      let at;
      try { at = Q.checkoutOf(r, 'run its supervisor'); } catch (e) { return { refuse: [409, 'checkout', e.message] }; }
      const spot = { cwd: at.cwd, env: { ...at.env, DESK_AUTOPILOT_STATE: r.stateDir, DESK_QUEUE: r.queuePath } };
      if (!on) return { args: ['uninstall'], shown: ['uninstall'], changed: true, at: spot };
      const sup = (args) => run(join(binDir(), 'supervisor.mjs'), args, spot);
      const st = await sup(['status']);
      audit(path, ['supervisor.mjs', 'status'], st.exit);
      const was = supervisorState(() => ({ out: supervisorSaid(st.stdout), err: supervisorSaid(st.stderr).join(' ') || `exited ${st.exit}` }));
      if (!was.state) return { refuse: [409, 'supervisor', `Could not read ${repo}'s supervisor status: ${was.err}. Nothing changed.`] };
      if (was.state === 'loaded') return { already: `The supervisor for ${repo} is already on, a pass every ${was.every}s.` };
      const args = ['install'];
      return { args, shown: args, changed: true, at: spot,
        readBack: async (ran) => {
          if (!undoInstall(was, ran.exit)) return {};
          const undo = await sup(['uninstall']);
          audit(path, ['supervisor.mjs', 'uninstall'], undo.exit);
          return { undone: undo.exit === 0 };
        } };
    });
  }

  // A repo's required, advisory and known flaky checks (§4), by name, as the PR & CI tab labels them.
  async function checkKinds(slug) {
    const G = await import('./gate.mjs');
    const flaky = () => { try { return (E.repoConfigValues(slug, 'flaky-checks') ?? []).filter((v) => !E.isNone(v)); } catch { return []; } };
    return { ...gateListsIn((id) => E.repoConfigValues(slug, id)), flaky: G.parseFlaky(flaky()).flaky.map((f) => f.name) };
  }

  // The ticket page's reads: the ticket, its PR, one of its PR's job logs, or its Jira ticket (`sub`, `job`).
  // What the ticket page's tabs read ticket `key` of `slug` with: { t, recorded, verdict, repo }, or
  // { refuse }. The conversation seed (ticketSeed) reads through the same. `page` is the ticket's page
  // (desk-q-model.mjs ticketPageJson), built with the listing in loadAll's worker thread
  // (desk-ui-events.mjs ticketView), as its wait, forecast and port lease ask ps.
  async function ticketContext(Q, all, slug, key, page) {
    const h = await holding(all, slug, key);
    if (h.refuse) return h;
    const r = h.r;
    const t = page;
    if (!t) return { refuse: [404, 'ticket', `${key} is in no batch of ${nameOf(all, slug)}.`] };
    const { prStatusOf } = await import('./batch-state.mjs');
    const q = r.q.tickets[key];
    // A ticket on a fix try keeps the copy the pass recorded while it was done.
    const recorded = t.pr && q.pr_status?.pr === t.pr.number ? (prStatusOf(q) ?? q.pr_status) : null;
    const verdict = (ps) => Q.prVerdictJson(r, key, ps, { now: Date.now() });
    const tracker = String(E.repoConfigValue(slug, 'tracker') ?? '').trim().split(/\s/)[0].toLowerCase();
    const repo = { name: t.repo, tracker, gh: Q.ghRepoOf(r), priority: priorityOf(E.repoConfigValues(slug, 'jira-priority')).field, at: () => Q.checkoutOf(r, `read ${key} from Jira`) };
    return { t, recorded, verdict, repo };
  }

  // The quotes a conversation on a ticket is seeded with: its park question as written, where desk
  // parked it, then the ticket as the Jira tab and its PR as the PR & CI tab read them now, through
  // the same readers and caches. A tab that cannot read gives no quote. -> [{ source, text }]
  async function ticketSeed({ slug, ticket, batches, Q, all, page = null }) {
    const quotes = parkSeed({ ticket, batches });
    if (!ticket) return quotes;
    const c = await ticketContext(Q, all, slug, ticket, page);
    if (c.refuse) return quotes;
    const [jira, pr] = await Promise.all([jiras.read(c.t, c.repo), c.t.pr ? prs.pr(c.t, await checkKinds(slug), c.recorded, c.verdict) : null]);
    if (jira.body?.state === 'ok') quotes.push({ source: `jira ${jira.body.issue.key}`, text: jiraQuote(jira.body.issue) });
    if (pr?.body?.pr) quotes.push({ source: `github PR #${pr.body.pr.number}`, text: prQuote(pr.body) });
    return quotes;
  }

  // `preload`: a preload's model read (desk-ui-preload.mjs load, in the low-priority child), its PR and
  // job log only what is held or the mirror's, with no gh.
  async function ticketRead(res, slugPart, keyPart, sub, job, { preload = false } = {}) {
    let slug, key;
    try { slug = decodeURIComponent(slugPart); key = decodeURIComponent(keyPart); } catch { return refuse(res, 400, 'ticket', 'That is not a ticket key.'); }
    // Any id a queue admits (desk-env.mjs SAFE_ID), a lowercase base-red- one included.
    if (!E.SAFE_ID.test(key) || key.includes('..')) return refuse(res, 400, 'ticket', 'That is not a ticket key.');
    let c;
    try {
      const now = Date.now();
      const { Q, all, ticket } = await (preload || loadOffThread)(now, { ticket: { slug, key, at: now } });
      c = await ticketContext(Q, all, slug, key, ticket?.page ?? null);
      if (c.refuse) return refuse(res, ...c.refuse);
    } catch (e) { if (e.refuse) return refuse(res, ...e.refuse); console.error(`desk-ui: ticket: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    const { t, recorded, verdict, repo } = c;
    if (!sub) return send(res, 200, t);
    const out = sub === 'jira' ? await jiras.read(t, repo)
      : job === undefined ? await prs.pr(t, await checkKinds(slug), recorded, verdict, { preload }) : await prs.log(t, job, recorded, { preload });
    return send(res, out.status, out.body);
  }

  // The pages of the tickets a preload names in `keys`, comma-separated, from one model read: { pages: {
  // <key>: as GET …/tickets/<KEY> answers it } }, leaving out a ticket that read refuses.
  async function ticketPagesRead(res, slugPart, query) {
    let slug;
    try { slug = decodeURIComponent(slugPart); } catch { return refuse(res, 400, 'repo', 'That is not a repo.'); }
    const keys = [...new Set((query.get('keys') ?? '').split(','))];
    if (keys.length > PAGES_MAX || !keys.every((k) => E.SAFE_ID.test(k) && !k.includes('..'))) return refuse(res, 400, 'ticket', `Name up to ${PAGES_MAX} ticket keys.`);
    try {
      return send(res, 200, { pages: await preloader.pages({ slug, keys, at: Date.now() }, () => !res.destroyed) });
    } catch (e) { if (e.refuse) return refuse(res, ...e.refuse); console.error(`desk-ui: tickets: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  // The Repos screen: every repo as home lists it with --all, the repos set up with no batch yet, and the
  // folders under the config root's repos/ that hold no config.md, whose setup was never finished.
  // Home is built in loadAll's worker thread (desk-ui-events.mjs homeView): its needs count asks git and
  // its slots ask ps.
  async function reposRead(res) {
    try {
      const { home } = await loadOffThread(Date.now(), { home: clock() });
      return send(res, 200, { repos: home.repos, no_batch: home.no_batch, not_set_up: notSetUp() });
    } catch (e) { console.error(`desk-ui: repos: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }
  // One repo's or named batch's Queue (desk-q-model.mjs queuePageJson): <id> is the snapshot's repos[].id
  // or one of its batches[].id (<slug>:<batch>).
  async function queueRead(res, idPart, { preload = false } = {}) {
    // Only ever compared with the loaded repos' and batches' ids, which desk made (a remote-less repo's
    // slug may hold a space), so any id no repo has is a 404 rather than a pattern's 400.
    const id = queueId(idPart)?.id;
    if (!id) return refuse(res, 400, 'repo', 'That is not a repo.');
    try {
      // One time for the load and the page, so the header's done figure (loadRepos) and the Done rows
      // (queuePageJson) judge "today" at the same instant.
      const { page, controls } = await queueNow(id, clock(), { load: preload || loadOffThread });
      if (!page) return refuse(res, 404, 'repo', 'That is not a configured repo or batch.');
      return send(res, 200, { ...page, controls });
    } catch (e) { if (e.refuse) return refuse(res, ...e.refuse); console.error(`desk-ui: queue: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  // Terminal for one folder setup lists as found, sent as {folder: <its name>} and nothing else.
  async function openFolder(req, res, query) {
    const body = await jsonOnly(req, res, query, FOLDER_FIELDS);
    if (!body) return;
    const repo = typeof body.folder === 'string' && FOLDER.test(body.folder) ? firstRun().find((r) => r.name === body.folder) : null;
    if (!repo) return refuse(res, 400, 'folder', 'That is not one of the git repos under ~/studia.');
    const exit = await terminal(repo.path);
    audit('/api/terminal', ['osascript', '<desk-setup>', tilde(repo.path)], exit);
    if (exit === 0) return send(res, 200, { opened: repo.name });
    console.error(`desk-ui: terminal: osascript exited ${exit} for ${tilde(repo.path)}`);
    return refuse(res, 500, 'terminal', "Terminal didn't open. See the server log.");
  }

  // needs-you's list as data, from a child so its reads stall no other request, one child at a time:
  // `settle` runs the settling list, which reads GitHub live and records what has shipped; otherwise the
  // list reads GitHub only from the mirror (--mirror) and writes nothing.
  let lists = Promise.resolve();
  async function needsYouList(settle) {
    const args = ['list', '--json', '--asks', ...(settle ? [] : ['--mirror'])];
    const ran = lists.then(() => (needsYou.run ?? run)(join(HERE, 'needs-you.mjs'), args, { env: E.otherRepoEnv() }, READ_TIMEOUT_MS));
    lists = ran.then(() => {}, () => {});
    const listed = await ran;
    if (listed.exit !== 0) throw new Error(`needs-you list exited ${listed.exit}: ${cutText(listed.stderr.trim(), 300)}`);
    return JSON.parse(listed.stdout);
  }
  // The Inbox's list, held between requests and saved to inboxFile, so a read after a restart answers at
  // once from the list saved before it. `count` is the snapshot's needs-you count when it was read: once
  // the feed's moves from it, one refresh reads it again (sawNeedsYou), as a read does once it is
  // INBOX_STALE_MS old. A refresh asked for while one runs is that one; a count that moved while it ran
  // reads once more after it. Each list held is told to the change stream as `inbox` (inboxFigures).
  // `before` is the list held before this one: a window may still show it until it reads the new one.
  // `relist` is set from a write the held list predates until a refresh has read the list after it.
  const inboxState = { settling: null, settledAt: null, lastSettle: -Infinity, github: null, held: undefined, before: null, refreshing: null, again: false, relist: false, count: null, failedAt: -Infinity, retry: null };
  const behind = (h) => inboxState.relist || (inboxState.count != null && h.count !== inboxState.count);
  function heldInbox() {
    if (inboxState.held === undefined) {
      inboxState.held = null;
      try {
        const saved = JSON.parse(readFileSync(inboxFile(), 'utf8'));
        if (saved?.v === 1 && Array.isArray(saved.list?.items)) inboxState.held = { list: saved.list, count: saved.count ?? null };
      } catch { /* none saved yet, or unreadable: read afresh */ }
    }
    return inboxState.held;
  }
  function holdInbox(list, count) {
    inboxState.before = heldInbox()?.list ?? null;
    inboxState.held = { list, count };
    try { writeTextAtomic(inboxFile(), JSON.stringify({ v: 1, count, list }), { mode: 0o600 }); }
    catch (e) { console.error(`desk-ui: inbox: the list was not saved: ${e.message}`); }
    inboxFigures().then((f) => { if (f) feed.announce('inbox', f); }, () => {});
  }
  // What the title bar's badge counts once the list is held: the items the Inbox shows (levers included),
  // the time the list was read, and the snapshot's needs-you count it was read at.
  async function inboxFigures() {
    const h = heldInbox();
    if (!h) return null;
    let levers = 0;
    try { levers = (await leversOf()).inboxItems().length; } catch { /* the badge counts needs-you's items */ }
    return { at: h.list.generated_at, count: (h.list.count ?? 0) + levers, needs_you: h.count };
  }
  function refreshInbox() {
    inboxState.refreshing ??= (async () => {
      try {
        do {
          inboxState.again = false;
          const count = inboxState.count;
          holdInbox(await needsYouList(false), count);
        } while (inboxState.again);
        inboxState.relist = false;
        return inboxState.held.list;
      } catch (e) { inboxState.failedAt = clock(); throw e; }
    })().finally(() => { inboxState.refreshing = null; });
    return inboxState.refreshing;
  }
  // A refresh that runs behind the read asking for it, or none while one runs: its failure is logged.
  // Within INBOX_RETRY_MS of a failed one it waits that out on one timer, then reads again only if the
  // held list is still behind the feed's count or a write (or none is held).
  function refreshBehind() {
    if (inboxState.refreshing) return;
    const wait = inboxState.failedAt + INBOX_RETRY_MS - clock();
    if (wait > 0) {
      inboxState.retry ??= setTimeout(() => {
        inboxState.retry = null;
        const h = heldInbox();
        if (!h || behind(h)) refreshBehind();
      }, wait);
      inboxState.retry.unref?.();
      return;
    }
    refreshInbox().catch((e) => { console.error(`desk-ui: inbox: ${e.message}`); refreshBehind(); });
  }
  // The feed's needs-you count, as each model is read.
  function sawNeedsYou(count) {
    if (count == null || count === inboxState.count) return;
    inboxState.count = count;
    const h = heldInbox();
    if (!h || h.count === count) return;
    if (inboxState.refreshing) inboxState.again = true;
    else refreshBehind();
  }
  // A write changed what the list says without having to move the feed's count: read it again now.
  function relistInbox() {
    inboxState.relist = true;
    if (inboxState.refreshing) inboxState.again = true;
    else refreshBehind();
  }
  // The settling list only once GitHub answers, as its reads of GitHub fail silently.
  function settleInbox() {
    inboxState.settling ??= (async () => {
      const gh = await github();
      inboxState.github = gh;
      if (!gh.ok) return { ...(heldInbox()?.list ?? await refreshInbox()), settled: false, settled_lines: [] };
      inboxState.lastSettle = clock();
      const count = inboxState.count;
      const list = await needsYouList(true);
      inboxState.settledAt = list.generated_at;
      holdInbox(list, count);
      return list;
    })().finally(() => { inboxState.settling = null; });
    return inboxState.settling;
  }
  // `preload`, a preload's model read (desk-ui-preload.mjs load): only the list already held, starting no
  // needs-you list; with no list held, or one a write left behind (`relist`), not_held.
  async function inbox(res, query, { preload = false } = {}) {
    try {
      const want = query.get('settle') === '1';
      let list;
      if (preload) {
        const h = heldInbox();
        if (!h || inboxState.relist) return send(res, NOT_HELD.status, NOT_HELD.body);
        list = { ...h.list, settled: false, settled_lines: [] };
      } else if (want && (inboxState.settling || clock() - inboxState.lastSettle >= SETTLE_EVERY_MS)) list = await settleInbox();
      else {
        // A list a write left behind is waited for; one that cannot be read leaves the held one answering.
        if (inboxState.relist && inboxState.refreshing) await inboxState.refreshing.catch(() => {});
        const h = heldInbox();
        if (!h) list = await refreshInbox();
        else {
          list = { ...h.list, settled: false, settled_lines: [] };
          const old = !(clock() - Date.parse(h.list.generated_at) < INBOX_STALE_MS);
          if (old || behind(h)) refreshBehind();
        }
      }
      const { all } = await (preload ? preload(clock()) : loadAll());
      const now = clock();
      const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
      const { readRecords } = await import('./needs-you.mjs');
      const recorded = readRecords({ since: now - RECORDED_MS }).slice(-MAX_RECORDED)
        .map(({ at, batch, key, action, line }) => ({ at, batch, key, action, line }));
      const grants = {};
      for (const r of all) {
        if (!r.q || r.error) continue;
        try { grants[r.word] = { merge: mergeGrantState(r).state }; } catch { /* a grant that cannot be read is offered nowhere */ }
      }
      // An action the record route takes only with the repo's name typed says so, as confirm: 'typed'.
      // Another person's step, or an item a session can take, is not the person's to act on, so the Inbox leaves it out, as its count does.
      const items = (list.items ?? []).filter((i) => !i.theirs && !i.for_session).map((i) => ({ ...i, actions: (i.actions ?? []).map((a) => (grantsBatch(i, a.action) ? { ...a, confirm: 'typed' } : a)) }));
      // The levers waiting on Ben, from the last Levers build: needs-you neither lists nor counts them.
      let leverItems = [];
      try { leverItems = (await leversOf()).inboxItems(); } catch (e) { console.error(`desk-ui: inbox: levers: ${e.message}`); }
      items.push(...leverItems);
      return send(res, 200, { ...list, items, count: (list.count ?? 0) + leverItems.length, grants, settled_at: inboxState.settledAt, github: inboxState.github,
        next_pass_at: nextPassAt(all, now), next_checkin_at: iso(await nextCheckinOf(all.map((r) => r.slug), now)), recorded });
    } catch (e) { if (e.refuse) return refuse(res, ...e.refuse); console.error(`desk-ui: inbox: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  // GET /api/health and GET /api/decisions[?since=<ISO>].
  async function healthRead(res, path, query) {
    const since = query.get('since');
    if (since !== null && !ISO_TIME.test(since)) return refuse(res, 400, 'since', 'since is an ISO time, as 2026-11-28T08:00:00.000Z.');
    try {
      const H = await import('./desk-ui-health.mjs');
      const now = clock();
      if (path === '/api/health') sampleMemory();
      const { all, health } = await loadAll(undefined, path === '/api/health' ? { now, memory: mem.over(), restart: `launchctl kickstart -k ${domain()}/${LABEL}` } : null);
      return send(res, 200, health ?? H.decisionsJson(all, { since: since && new Date(since).toISOString(), now }));
    } catch (e) { console.error(`desk-ui: ${path.slice(5)}: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  // Health's held answer with the heaps as they are now (desk-ui-offthread.mjs heapSizes), less the garbage of
  // the reads made here since it was held. Its ETag is the held answer's, so a reader whose Health is otherwise
  // unchanged is still told so.
  function withHeaps(answer) {
    if (answer.status !== 200) return answer;
    collect();
    const body = Buffer.from(JSON.stringify({ ...JSON.parse(answer.body), heaps: heapSizes() }));
    return { ...answer, headers: { ...answer.headers, 'Content-Length': body.length }, body };
  }

  // The Models reads, each made in a worker thread: a full snapshot takes long enough to check to hold up
  // every other request. What desk's own runs came to, for Compare or My performance, is read from a month of them,
  // so those reads have a thread to themselves.
  const [modelsRead, resultsRead] = ['modelsRead', 'resultsRead'].map((label) => offThread(new URL('./desk-ui-models.mjs', import.meta.url), 'modelsRead', { idleMs: MODELS_IDLE_MS, label }));
  async function modelsAnswer(res, path, query) {
    try {
      const { body, refuse: no } = await (path === '/api/performance' || new URLSearchParams(query).get('basis') === 'desk' ? resultsRead : modelsRead)(path, query, clock());
      return no ? refuse(res, ...no) : send(res, 200, body);
    } catch (e) { console.error(`desk-ui: models: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }
  // Whether session `s` has had MODELS_PER_S reads in the last second. One refused is not counted.
  function tooMany(s) {
    const now = clock();
    s.reads = (s.reads ?? []).filter((at) => at > now - 1000 && at <= now);
    return s.reads.length >= MODELS_PER_S || !s.reads.push(now);
  }

  // A JSON object body with no query, holding only the fields `allowed` names (any, with `allowed`
  // null): -> the object, or null once refused.
  async function jsonOnly(req, res, query, allowed, max = MAX_BODY) {
    if (query) { refuse(res, 400, 'fields', 'Send the request in the body, with no query.'); return null; }
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) { refuse(res, 415, 'content_type', 'JSON only.'); return null; }
    let body;
    try { body = JSON.parse(await readBody(req, max)); } catch { refuse(res, 400, 'body', 'Send the request as JSON.'); return null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { refuse(res, 400, 'body', 'Send the request as a JSON object.'); return null; }
    const extra = allowed ? Object.keys(body).filter((k) => !allowed.has(k)) : [];
    if (extra.length) { refuse(res, 400, 'fields', `This takes only ${[...allowed].join(', ')}: nothing else is read, so nothing was started.`); return null; }
    return body;
  }

  // `login`'s usage limit as the Usage screen reads it (a batch's hold, or a full window), as the reason
  // nothing starts on it, or null.
  const heldReason = (Q, all, login, who) => {
    const h = Q.loginLimit(all, login, clock());
    return h ? `${who} is at ${limitName(h.type)}${h.at != null ? ` until ${resetText(h.at)}` : ''}` : null;
  };

  // The login a Claude run for `slug` (named `name`) starts on: the repo's own subscription (§3b
  // Subscription), as its workers start on it, with no subscriptions file and the row at default the
  // login the server itself runs as; `other`, an email, only once the repo's own is at its limit.
  // `what` names the run in a refusal. -> { login, email } | { refuse: [status, code, message] }
  function chooseLogin(Q, all, slug, name, other, what) {
    const subs = readSubscriptions(E.subscriptionsPath());
    const own = loginOf(process.env.CLAUDE_CONFIG_DIR);
    const sub = repoSubscription(subs, { value: E.repoConfigValue(slug, 'subscription'), source: 'row' });
    const mine = !subs.exists && sub.source === 'default' ? own : sub.login;
    // Signed out is fixed by signing in, not by another subscription (screen-spec 8.3), so it refuses
    // whatever the request names.
    if (!mine) return { refuse: [409, 'subscription', `${possessive(name)} subscription, ${sub.email ?? 'the default'}, is not signed in to any login here, so nothing started. Sign it in, then try again.`] };
    const mineHeld = heldReason(Q, all, mine, `${possessive(name)} subscription${sub.email ? `, ${sub.email},` : ''}`);
    if (other === undefined) {
      if (mineHeld) return { refuse: [429, 'usage_limit', `${mineHeld}, so nothing started. Name another subscription for this ${what} to start it there.`] };
      return { login: mine, email: sub.email ?? null };
    }
    const o = repoSubscription(subs, { value: other, source: 'request' });
    if (!o.login) return { refuse: [400, 'login', `${other} is not one of this computer's subscriptions.`] };
    if (!mineHeld) return { refuse: [409, 'subscription', `${possessive(name)} own subscription has room, so a ${what} runs on it: another is named only once it is at its limit. Nothing started.`] };
    const held = heldReason(Q, all, o.login, o.email);
    if (held) return { refuse: [429, 'usage_limit', `${held}, so nothing started.`] };
    return { login: o.login, email: o.email };
  }

  // The Claude subscriptions a start may name as `login`, by name: those chooseLogin resolves, signed in
  // here and not set off. null when the subscriptions file cannot be read.
  function startableLogins() {
    try {
      const subs = readSubscriptions(E.subscriptionsPath());
      return toolLogins('claude', subs).filter((l) => {
        const email = l.account ?? claudeAccount(l).email;
        return !!email && repoSubscription(subs, { value: email, source: 'request' }).login?.dir === l.dir;
      }).map((l) => l.name);
    } catch (e) { console.error(`desk-ui: sessions: ${e.message}`); return null; }
  }

  // Opens `/<skill> [ticket]` in a terminal the pty daemon hosts, on the repo's subscription: in the
  // ticket's worktree (the one the queue recorded, else <§2 Worktrees directory>/<ticket>) where it has
  // one, else the repo's checkout;
  // refused while a worker runs the ticket. The argv is built here; the daemon checks it again.
  // `o` is { repo: slug, skill, ticket?, login?, cols?, rows?, place? }. -> the daemon's answer ({ ok, id,
  // sessionId, pid } plus cwd and subscription) or { ok: false, error: { code, message } }. With place
  // `terminal` the same command opens in Terminal instead: -> { ok, command } once osascript ran it.
  // A refused open: its code, message and, where the check that refused it set one, its HTTP status.
  const refused = (code, message, status) => ({ ok: false, error: { code, message, ...(status ? { status } : {}) } });
  async function openSkill(o = {}) {
    const { repo: slug, skill, ticket, login: other, cols, rows, place = 'desk' } = o;
    if (place !== 'desk' && place !== 'terminal') return refused('place', 'place is desk or terminal.');
    if (typeof skill !== 'string' || !SKILL.test(skill)) return refused('skill', 'skill is a desk skill\'s name.');
    if (ticket !== undefined && (typeof ticket !== 'string' || !KEY.test(ticket))) return refused('ticket', 'ticket is a ticket key.');
    if (other !== undefined && (typeof other !== 'string' || !EMAIL.test(other))) return refused('login', 'login is the email of one of this computer\'s subscriptions.');
    const { Q, all } = await loadAll();
    const batches = typeof slug === 'string' ? all.filter((r) => r.slug === slug) : [];
    if (!batches.length) return refused('repo', 'That is not a configured repo.');
    const main = batches.find((r) => r.batch == null) ?? batches[0];
    let root;
    try { root = Q.checkoutOf(main, `open ${skill} in`).cwd; } catch (e) { return refused('checkout', e.message); }
    let cwd = root, release = null, hold = null;
    if (ticket) {
      if (batches.some((b) => b.q?.tickets?.[ticket]?.state === 'running')) return refused('running', `A worker is running ${ticket} in its worktree, so nothing opened: wait for it to finish.`);
      const rec = batches.map((b) => b.q?.tickets?.[ticket]).find(Boolean);
      cwd = claimWorktree({ ...rec, key: ticket }, E.repoDirs(slug).worktrees) ?? root;
      // The Start sheet offers no copy for a skill (startPlan's `copy`), so a worktree in use refuses it,
      // by startPlan's own test, under the claim lock until the skill has started.
      if (cwd !== root) {
        if (broker.inFolder(cwd)) return refused('busy', `${ticket}'s worktree is in use by a conversation, so nothing opened. Try again once it is free.`);
        const claim = await worktreeClaim(cwd, ticket, async () => (await loadAll()).all.filter((r) => r.slug === slug));
        if (claim.why) return refused('busy', `${ticket}'s worktree can't be used now: ${claim.why}. Nothing opened; try again once it is free.`);
        release = claim.release;
        // Terminal's shell reaches the worktree only once its rc files have run, however long that is:
        // a hold record, written under the claim lock, holds the worktree until it does (watchArrival).
        if (place === 'terminal') {
          try {
            hold = writeHold(E.HOME, cwd, { until: Date.now() + ARRIVE_MS, why: `/${skill} ${ticket} was opened in Terminal, whose shell has not reached the worktree yet` });
          } catch (e) {
            release();
            return refused('busy', `${ticket}'s worktree could not be held for Terminal (${e.message}), so nothing opened.`);
          }
        }
      }
    }
    // The claim holds until the skill has started: the pty's claude works in the worktree at once, which
    // the pass's check under the lock (pass.mjs recordUnlessTalk userHold) then sees; Terminal's shell is
    // held for by its hold record, which the pass reads too, until it gets there.
    try {
      const r = await startSkill({ slug, skill, ticket, other, cols, rows, place, Q, all, main, root, cwd, hold });
      if (hold) { if (r.ok) watchArrival(cwd, hold); else dropHold(E.HOME, cwd, hold); }
      return r;
    } catch (e) {
      if (hold) dropHold(E.HOME, cwd, hold);
      throw e;
    } finally { release?.(); }
  }
  // Drops `dir`'s hold record `token` once the Terminal shell it was written for works in `dir`: the
  // shell writes its own pid to the hold's arrival file after its cd (startSkill), and the record is
  // dropped only while that pid's working directory is in `dir`, so the shell then holds it by itself.
  // No other process in the worktree (a git helper, an editor) ends the hold. Stops when the record has
  // ended or been replaced. A server that stops first leaves the record to end at its `until`.
  // The machine's working directories are read without blocking (lsof runs over every process), one read at a time.
  function watchArrival(dir, token) {
    let reading = false;
    const timer = setInterval(async () => {
      if (reading) return undefined;
      if (heldBy(E.HOME, dir)?.token !== token) { dropHold(E.HOME, dir, token); return clearInterval(timer); }
      const pid = arrivedPid(E.HOME, dir, token);
      if (!pid) return undefined;
      reading = true;
      const there = await processCwdsAsync().finally(() => { reading = false; });
      if (heldBy(E.HOME, dir)?.token !== token || !(dirUsers(dir, [process.pid], there) ?? []).some((p) => p.pid === pid)) return undefined;
      dropHold(E.HOME, dir, token);
      return clearInterval(timer);
    }, ARRIVE_POLL_MS);
    timer.unref?.();
  }
  // openSkill once the folder is settled (and, for a worktree, claimed): the login, then the start.
  // With `hold` (a Terminal open's hold token), Terminal's command reports its shell's arrival.
  async function startSkill({ slug, skill, ticket, other, cols, rows, place, Q, all, main, root, cwd, hold = null }) {
    const chosen = chooseLogin(Q, all, slug, main.repo, other, 'terminal');
    if (chosen.refuse) return refused(chosen.refuse[1], chosen.refuse[2], chosen.refuse[0]);
    const argv = ['claude', `/${skill}${ticket ? ` ${ticket}` : ''}`];
    // DESK_REPO_ROOT stays the primary checkout, as a worker's does, even when claude runs in a worktree.
    const env = { DESK_REPO_DIR: cwd, DESK_REPO_ROOT: root, ...(chosen.login.configDir ? { CLAUDE_CONFIG_DIR: chosen.login.configDir } : {}) };
    if (place === 'terminal') {
      const arrive = hold ? [`printf %s $$ > ${shellWord(arrivalPath(E.HOME, cwd, hold))} &&`] : [];
      const command = [`cd ${shellWord(cwd)} &&`, ...arrive, ...Object.entries(env).map(([k, v]) => `${k}=${shellWord(v)}`), 'claude', shellWord(argv[1])].join(' ');
      const exit = await handoff(command);
      audit('terminal', ['osascript', '<skill>', command], exit, { repo: slug, ticket: ticket ?? null, subscription: chosen.email });
      return exit === 0 ? { ok: true, command, cwd: tilde(cwd), subscription: chosen.email } : refused('osascript', "Terminal didn't open. See the server log.");
    }
    const r = await terminals.open({ argv, cwd, env, cols, rows });
    audit('terminal', argv, r.ok ? 'started' : null, { repo: slug, ticket: ticket ?? null, subscription: chosen.email, id: r.id ?? null, refused: r.ok ? null : r.error?.code ?? null });
    return r.ok ? { ...r, cwd: tilde(cwd), subscription: chosen.email } : r;
  }

  // A terminal as GET /api/terminals lists it: the skill and ticket its prompt names (none for a resume).
  function terminalItem(t) {
    const m = /^\/(desk-[a-z][a-z0-9-]*)(?: (\S+))?/.exec(t.argv?.at(-1) ?? '');
    return { id: t.id, skill: m?.[1] ?? null, ticket: m?.[2] && KEY.test(m[2]) ? m[2] : null, repo: repoOfDir(t.cwd)?.slug ?? null,
      cwd: tilde(t.cwd), state: t.state, code: t.code ?? null, startedAt: t.startedAt };
  }
  // GET /api/terminals: { available, items }, available false (and no items) while no daemon answers.
  async function terminalsRead(res) {
    const r = await terminals.list();
    if (!r.ok) return send(res, 200, { available: false, items: [] });
    try { return send(res, 200, { available: true, items: r.items.map(terminalItem) }); } catch (e) { console.error(`desk-ui: terminals: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }
  // POST /api/terminals: openSkill, with the daemon's or the check's refusal as its HTTP status.
  async function terminalStart(req, res, query) {
    const body = await jsonOnly(req, res, query, TERMINAL_FIELDS);
    if (!body) return undefined;
    if ([body.cols, body.rows].some((n) => n !== undefined && !Number.isInteger(n))) return refuse(res, 400, 'size', 'cols and rows are whole numbers.');
    let r;
    try { r = await openSkill(body); } catch (e) { console.error(`desk-ui: terminals: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    if (!r.ok) return refuse(res, r.error.status ?? OPEN_STATUS[r.error.code] ?? 500, r.error.code, r.error.message);
    const { ok: _ok, ...out } = r;
    return send(res, 201, out);
  }
  // POST /api/terminals/<id>/stdin {data}, /resize {cols, rows}, and /kill {}, the Start sheet's Cancel start.
  async function terminalRoute(req, res, method, id, sub, query) {
    if (!TERMINAL_ID.test(id)) return refuse(res, 404, 'not_found', 'No such terminal.');
    if (sub !== 'stdin' && sub !== 'resize' && sub !== 'kill') return refuse(res, 404, 'not_found', 'No such route.');
    if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
    let r;
    if (sub === 'kill') {
      if (!(await jsonOnly(req, res, query, new Set()))) return undefined;
      r = await terminals.kill(id);
    } else if (sub === 'stdin') {
      const body = await jsonOnly(req, res, query, new Set(['data']), MAX_STDIN_BODY);
      if (!body) return undefined;
      if (typeof body.data !== 'string' || !body.data || body.data.length > MAX_STDIN) return refuse(res, 400, 'data', `data is text of 1 to ${MAX_STDIN} characters.`);
      r = await terminals.write(id, body.data);
    } else {
      const body = await jsonOnly(req, res, query, new Set(['cols', 'rows']));
      if (!body) return undefined;
      const { cols, rows } = body;
      const fits = (n, [lo, hi]) => Number.isInteger(n) && n >= lo && n <= hi;
      if (!fits(cols, SIZE.cols) || !fits(rows, SIZE.rows)) return refuse(res, 400, 'size', `cols is ${SIZE.cols[0]} to ${SIZE.cols[1]} and rows ${SIZE.rows[0]} to ${SIZE.rows[1]}.`);
      r = await terminals.resize(id, cols, rows);
    }
    if (!r.ok) return refuse(res, TERMINAL_STATUS[r.error?.code] ?? 500, r.error?.code ?? 'terminal', r.error?.message ?? 'The pty daemon refused it.');
    return send(res, 202, { ok: true });
  }
  // GET /api/events?terminal=<id>: a `backfill` event ({ scrollback, state, code }, the last 256 KB as
  // base64), then `data` ({ data }), `exit` ({ code, signal }) and `gone` once the daemon goes.
  async function terminalStream(res, id) {
    if (!TERMINAL_ID.test(id)) return refuse(res, 404, 'not_found', 'No such terminal.');
    let open = false, ended = false;
    const early = [];
    const put = (f, last) => { if (ended) return; res.write(f); if (last) { ended = true; res.end(); } };
    const on = (ev) => {
      const f = ev.ev === 'data' ? frame('data', { data: ev.data }) : ev.ev === 'exit' ? frame('exit', { code: ev.code ?? null, signal: ev.signal ?? null }) : frame('gone', {});
      if (open) put(f, ev.ev === 'gone'); else early.push([f, ev.ev === 'gone']);
    };
    res.on('close', () => { ended = true; terminals.detach(id, on); });
    const r = await terminals.attach(id, on);
    if (!r.ok) return refuse(res, TERMINAL_STATUS[r.error?.code] ?? 503,r.error?.code ?? 'unavailable', r.error?.code === 'not_found' ? 'No such terminal.' : r.error?.message);
    openStream(res, { ...BASE_HEADERS, 'X-Desk-Boot': boot });
    put(frame('backfill', { scrollback: r.scrollback ?? '', state: r.state ?? null, code: r.code ?? null }));
    open = true;
    for (const [f, last] of early) put(f, last);
    return undefined;
  }

  // The repo `slug` as a conversation about it reads it: its queue batches, its checkout and its name.
  // With `ticket`, `page` is also that ticket's page (ticketView), for the seed. -> { Q, all, batches, at,
  // name, page } | { refuse }
  async function repoState(slug, ticket = null) {
    try {
      const now = Date.now();
      const { Q, all, ticket: tv } = await loadOffThread(now, { ticket: ticket && typeof slug === 'string' ? { slug, key: ticket, at: now } : null });
      const page = tv?.page ?? null;
      const batches = typeof slug === 'string' ? all.filter((r) => r.slug === slug) : [];
      if (!batches.length) return { refuse: [400, 'repo', 'That is not a configured repo.'] };
      const main = batches.find((r) => r.batch == null) ?? batches[0];
      try { return { Q, all, batches, at: Q.checkoutOf(main, 'talk about it'), name: main.repo, page }; } catch (e) { return { refuse: [409, 'checkout', e.message] }; }
    } catch (e) { console.error(`desk-ui: sessions: ${e.message}`); return { refuse: [500, 'read', "Could not read desk's state; see the server log."] }; }
  }

  // POST /api/sessions: what the conversation is about, checked; the subscription it runs on; then the broker.
  async function startConversation(req, res, query) {
    const body = await jsonOnly(req, res, query, START_FIELDS);
    if (!body) return;
    const { purpose, repo: slug, ticket, mode, login: other } = body;
    if (!PURPOSES.has(purpose)) return refuse(res, 400, 'purpose', 'purpose is park, ticket or blank.');
    if (mode !== undefined && mode !== 'chat') return refuse(res, 400, 'mode', 'mode is chat.');
    if (purpose === 'blank' ? ticket !== undefined : (typeof ticket !== 'string' || !KEY.test(ticket))) {
      return refuse(res, 400, 'ticket', purpose === 'blank' ? 'A blank conversation names no ticket.' : 'ticket is a ticket key.');
    }
    if (other !== undefined && (typeof other !== 'string' || !EMAIL.test(other))) return refuse(res, 400, 'login', 'login is the email of one of this computer\'s subscriptions.');
    const loaded = await repoState(slug, ticket ?? null);
    if (loaded.refuse) return refuse(res, ...loaded.refuse);
    const { Q, all, at, batches, name, page } = loaded;
    // A conversation about a park is one whose ticket is parked now: the Start sheet chose the purpose from
    // a plan it read when it opened, and the park may have been answered since. Its question is kept as
    // `park`, which recording its answer requires (recordFromChat).
    const park = ticket ? parkedTicket(ticket, batches)?.park.question : undefined;
    if (purpose === 'park' && park === undefined) {
      return refuse(res, 409, 'park', `${ticket} is not parked any more, so there is no question to talk about. See what it needs now in the Inbox.`);
    }
    const chosen = chooseLogin(Q, all, slug, name, other, 'conversation');
    if (chosen.refuse) return refuse(res, ...chosen.refuse);
    const { login, email } = chosen;

    let quotes;
    try { quotes = await seed({ slug, repo: name, ticket, purpose, batches, Q, all, page }); } catch (e) { console.error(`desk-ui: sessions: seed: ${e.message}`); quotes = []; }
    const no = broker.room();
    if (no) return refuse(res, ...no);
    const folder = await conversationFolder({ slug, ticket, checkout: at.cwd, inFolder: broker.inFolder,
      batchesNow: async () => (await loadAll()).all.filter((r) => r.slug === slug) });
    if (folder.error) return refuse(res, 500, 'folder', folder.error);
    let started;
    try {
      started = await broker.start({ purpose, slug, repo: name, ticket, subscription: email, configDir: login.configDir ?? null, cwd: folder.cwd, copy: folder.copy,
        park,
        ...seedOf({ repo: name, ticket, purpose }, quotes) });
    } finally { folder.release?.(); }
    if (started.refuse) {
      if (folder.copy) rmSync(folder.copy, { recursive: true, force: true });
      return refuse(res, ...started.refuse);
    }
    const e = started.entry;
    audit('/api/sessions', ['claude', ...shownArgs(e)], started.error ? null : 'started',
      { purpose, repo: slug, ticket: ticket ?? null, subscription: email, id: e.id });
    if (started.error) { console.error(`desk-ui: sessions: claude did not start: ${started.error.message}`); return refuse(res, 500, 'start', 'Claude did not start. See the server log.'); }
    return send(res, 201, { id: e.id, sessionId: e.sessionId, subscription: email, cwd: tilde(e.cwd), state: e.state });
  }

  // GET /api/sessions/start: where a conversation about `ticket` would start, by conversationFolder's
  // rules (ticketWorktree, worktreeUser, the claim lock) read without taking the lock, and whether its
  // worker runs; the Start sheet shows it.
  async function startPlan(res, query) {
    const q = new URLSearchParams(query);
    const slug = q.get('repo');
    const ticket = q.get('ticket') ?? undefined;
    if (ticket !== undefined && !KEY.test(ticket)) return refuse(res, 400, 'ticket', 'ticket is a ticket key.');
    const loaded = await repoState(slug);
    if (loaded.refuse) return refuse(res, ...loaded.refuse);
    const { at, batches } = loaded;
    const worker = !!ticket && batches.some((b) => b.q?.tickets?.[ticket]?.state === 'running');
    const plan = { folder: tilde(at.cwd), copy: false, copies: null, branch: null, busy: null, worker, parked: !!ticket && !!parkedTicket(ticket, batches), startable: startableLogins() };
    const wt = ticketWorktree(slug, ticket);
    if (!wt) return send(res, 200, plan);
    const busy = broker.inFolder(wt) ? 'conversation' : (await worktreeUser(wt, ticket, batches))?.kind ?? (claimHeld(wt) ? 'worker' : null);
    if (!busy) return send(res, 200, { ...plan, folder: tilde(wt) });
    const head = await execOut('git', ['-C', wt, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: READ_TIMEOUT_MS });
    return send(res, 200, { ...plan, copy: true, copies: tilde(copiesDir()), busy, branch: head.exit === 0 ? head.stdout.trim() || null : null });
  }

  // POST /api/sessions/<id>/record: the conversation's ticket's answer, recorded with the record route's
  // own command (needs-you.mjs record <batch> <KEY> answer|resume <text>) in the repo's write lane. Exit 0 marks
  // the conversation recorded and ends it, as the worker resumes in its folder; any other exit leaves it
  // live, and the command's output is answered as written.
  async function recordFromChat(res, path, id, text) {
    const held = broker.holdForRecord(id);
    if (held.refuse) return refuse(res, ...held.refuse);
    const e = broker.find(id);
    let rec = null;
    try {
      return await runPlanned(res, path, e.slug, 'record', WRITES.record, async ({ repo, batches }) => {
        // A conversation in a copy holds no worktree, so its ticket can resume while it is open, then park
        // again or reach a PR: its answer is to the park it started on, and to nothing that came after it.
        // A conversation about a park with no question kept answers nothing, so it records nothing.
        if ((e.purpose === 'park' || e.park) && (!e.park || parkedTicket(e.ticket, batches)?.park.question !== e.park)) {
          return { refuse: [409, 'park', `${e.ticket} is no longer parked on the question this conversation started on, so this answer was not recorded. See what it needs now in the Inbox.`] };
        }
        const p = await planRecord(repo, e.ticket, { action: ['answer', 'resume'], text });
        if (p.refuse) return p;
        // Settled elsewhere since the list was read: said as a record that changed nothing (exit 10).
        if (p.already) return { ...p, exit: 10 };
        return { ...p, changed: true, extra: { id },
          readBack: async (ran) => {
            if (ran.exit !== 0) return {};
            rec = recordOfOutput(ran.stdout, ticketPassAt(batches, e.ticket));
            return { recorded: held.done(rec) };
          } };
      });
    } finally { if (!rec) held.done(null); }
  }

  async function sessionRoute(req, res, method, id, sub, query) {
    if (!SESSION_ID.test(id) || !broker.find(id)) return refuse(res, 404, 'not_found', 'No such conversation.');
    if (sub === 'messages') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      const body = await jsonOnly(req, res, query, new Set(['text']), MAX_MESSAGE_BODY);
      if (!body) return;
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_MESSAGE) return refuse(res, 400, 'text', `A message is text of at most ${MAX_MESSAGE} characters.`);
      const [status, out] = await broker.send(id, body.text);
      return send(res, status, out);
    }
    if (sub === 'interrupt') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      if (!(await jsonOnly(req, res, query, new Set()))) return;
      const [status, out] = broker.interrupt(id);
      return send(res, status, out);
    }
    if (sub === 'permission') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      const body = await jsonOnly(req, res, query, new Set(['requestId', 'decision']));
      if (!body) return;
      if (typeof body.requestId !== 'string' || !/^[a-f0-9]{16}$/.test(body.requestId)) return refuse(res, 400, 'requestId', 'requestId names a permission card.');
      if (body.decision !== 'allow' && body.decision !== 'deny') return refuse(res, 400, 'decision', 'decision is allow or deny.');
      const [status, out] = broker.answer(id, body.requestId, body.decision);
      if (status === 200) audit(`/api/sessions/${id}/permission`, ['permission', out.decision, out.tool], 0, { id });
      return send(res, status, out);
    }
    if (sub === 'handoff') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      const body = await jsonOnly(req, res, query, new Set(['target']));
      if (!body) return;
      if (body.target !== undefined && body.target !== 'terminal') return refuse(res, 400, 'target', 'target is terminal.');
      const [status, out] = await broker.handoff(id, handoff);
      if (out.command) audit(`/api/sessions/${id}/handoff`, ['osascript', '<handoff>', out.command], out.exit ?? null, { id });
      const { exit, ...shown } = out;
      return send(res, status, shown);
    }
    if (sub === 'record') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      const body = await jsonOnly(req, res, query, new Set(['text']), MAX_WRITE_BODY);
      if (!body) return;
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_TEXT) return refuse(res, 400, 'text', `An answer is text of at most ${MAX_TEXT} characters.`);
      return recordFromChat(res, `/api/sessions/${id}/record`, id, body.text);
    }
    if (sub !== undefined) return refuse(res, 404, 'not_found', 'No such route.');
    if (method !== 'DELETE') return refuse(res, 405, 'method', 'DELETE only.');
    if (!broker.end(id)) return refuse(res, 409, 'handing_off', 'This conversation is being handed off to Terminal.');
    return send(res, 200, { id, state: 'ended' });
  }

  // ---- Settings ----
  const { check = null, updates = S.readUpdates, open = openFile, appEveryMs = 2000, running = version } = settings;
  const appNow = (a = S.appState()) => ({ ...a, restartRequired: oldCode(running(), { commit: a.installed }) });
  let appWas = S.appState();
  let appCounting = false; // one move is counted and announced at a time, in the order they happened
  const releasedMerges = offThread(new URL('./installed.mjs', import.meta.url), 'releasedMerges', { idleMs: MODELS_IDLE_MS });
  const appWatch = setInterval(async () => {
    if (appCounting) return; // a move made meanwhile is seen on the next tick, from the one counted
    const next = S.appState();
    if (JSON.stringify(next) === JSON.stringify(appWas)) return;
    const was = appWas;
    appWas = next;
    appCounting = true;
    try {
      // A release is the installed commit moving forward along origin/main, as the release watch reads
      // one (installed.mjs forwardOnMain, its git asked in a worker thread): a move back (a rollback), off
      // main or one it can't count is no release, so the window shows no toast for it. The event names
      // the state counted (`next`), not one read after the count, which a later install may have moved.
      const from = readInstalled()?.from;
      const commits = next.installed && was.installed && next.installed !== was.installed && typeof from === 'string' && from && existsSync(from)
        ? await releasedMerges(from, was.installed, next.installed).catch(() => null) : null;
      feed.announce('server', { ...appNow(next), ...(commits > 0 ? { released: { from: was.installed, commits } } : {}) });
    } finally { appCounting = false; }
  }, appEveryMs);
  appWatch.unref?.();
  // The skill and plugin updates, counted in the background at most every UPDATES_EVERY_MS.
  const upd = { value: null, at: -Infinity, running: null };
  const updatesNow = () => {
    if (!upd.running && clock() - upd.at >= S.UPDATES_EVERY_MS) {
      upd.at = clock();
      upd.running = Promise.resolve().then(updates).then((v) => { if (v) upd.value = v; }, (e) => console.error(`desk-ui: updates: ${e.message}`))
        .finally(() => { upd.running = null; });
    }
    return upd.value;
  };
  // main's tests check on one commit, read again at most once a minute and never on the request's own
  // thread: gh can take up to a minute. A commit's first read is waited on; after that the last answer
  // stands while the next one is read in the background. Each read resolves to its own commit's answer,
  // so a request waiting on one commit never takes the answer of another that replaced it meanwhile.
  const checked = { sha: null, at: -Infinity, value: null, running: null };
  const checkOf = (src, sha, real) => {
    if (checked.sha !== sha) Object.assign(checked, { sha, at: -Infinity, value: null, running: null });
    if (!checked.running && clock() - checked.at >= CHECK_EVERY_MS) {
      checked.at = clock();
      const p = Promise.resolve().then(() => (check ?? real)(src, sha))
        .catch((e) => ({ error: String(e?.message ?? e).split('\n')[0] }))
        .then((v) => {
          if (checked.running === p) Object.assign(checked, { value: v, running: null });
          return v;
        });
      checked.running = p;
    }
    return checked.value ?? checked.running;
  };
  async function behaviourWrite(req, res, path, name, where, query) {
    const body = await jsonOnly(req, res, query, where === 'repos' ? BEHAVIOUR_REPO_FIELDS : BEHAVIOUR_FIELDS, MAX_WRITE_BODY);
    if (!body) return;
    const row = behaviourOf(name);
    if (!row) return refuse(res, 404, 'setting', 'That is not a behaviour setting.');
    if (where === 'repos' && row.where !== 'repo') return refuse(res, 400, 'setting', `${name} is this computer's setting, not a repo's.`);
    const takes = row.shadow ? ['off', 'shadow', 'on'] : ON_OFF;
    if (!takes.includes(body.value)) return refuse(res, 400, 'value', `value is ${takes.join(' or ')}.`);
    let slugs = null;
    if (where === 'repos') {
      const all = E.configuredRepos(undefined, { tolerant: true }).map((r) => r.slug);
      slugs = body.repos;
      if (!Array.isArray(slugs) || !slugs.length || !slugs.every((s) => all.includes(s))) return refuse(res, 400, 'repos', 'repos is a list of configured repos, by slug.');
    }
    let ran, view;
    try {
      // A repo's lane is taken inside this one, and nothing holding a repo's lane waits for this one.
      [ran, view] = await inLane(SUBS_LANE, async () => [await S.setBehaviour(name, body.value, slugs, (args) => deskEnvRun(path, args), inLane), S.behavioursView()]);
    } catch (e) { console.error(`desk-ui: ${name}: ${e.message}`); return refuse(res, 500, 'write', "Could not run desk's command; see the server log."); }
    const failed = ran.filter((r) => !r.ok);
    const status = !failed.length ? 200 : failed.every((r) => r.exit === 0 || SUB_STATUS[r.exit]) ? 409 : 500;
    return send(res, status, { results: ran.map(({ exit, ...r }) => r), view, ...(failed.length ? { error: { code: 'refused', message: failed[0].said } } : {}) });
  }
  async function settingsRoute(req, res, path, method, query) {
    const fail = (what, e) => { console.error(`desk-ui: settings ${what}: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); };
    const b = path.match(/^\/api\/settings\/behaviours\/([a-z0-9-]+)\/(machine|repos)$/);
    if (b) return method === 'PUT' ? behaviourWrite(req, res, path, b[1], b[2], query) : refuse(res, 405, 'method', 'PUT only.');
    if (path === '/api/settings/install-log') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      if (query) return refuse(res, 400, 'body', 'This route takes nothing.');
      const file = uiLogFile();
      if (!existsSync(file)) return refuse(res, 404, 'log', "There's no install log yet.");
      const exit = await open(file);
      audit(path, ['open', tilde(file)], exit);
      return exit === 0 ? send(res, 200, { opened: tilde(file) }) : refuse(res, 500, 'open', "The install log didn't open. See the server log.");
    }
    if (method !== 'GET' && method !== 'HEAD') return refuse(res, 405, 'method', 'GET only.');
    try {
      if (path === '/api/settings/repos') return send(res, 200, repoFolders());
      const r = path.match(/^\/api\/settings\/repos\/([^/]+)$/);
      if (r) {
        let slug;
        try { slug = decodeURIComponent(r[1]); } catch { slug = null; }
        if (!slug || !repoFolders().some((x) => x.slug === slug)) return refuse(res, 404, 'repo', 'That is not a repo desk is set up for.');
        return send(res, 200, S.repoSettings(slug));
      }
      if (path === '/api/settings/behaviours') return send(res, 200, S.behavioursView());
      if (path === '/api/settings/subscriptions') return send(res, 200, await S.readSubscriptionsView(clock()));
      if (path === '/api/settings/install') {
        return send(res, 200, await S.installView({ check: checkOf, updates: updatesNow() }));
      }
    } catch (e) { return fail(path, e); }
    return refuse(res, 404, 'not_found', 'No such route.');
  }

  // ---- Workers ----
  const logOf = (r, key) => join(r.stateDir, 'logs', `${key}.log`);
  // The repo name the snapshot shows for `slug` (its standing batch's), which the window's routes use.
  const nameOf = (all, slug) => { const b = all.filter((r) => r.slug === slug); return (b.find((r) => r.batch == null) ?? b[0])?.name ?? slug; };
  // The batch of `slug` holding `key`: { r }, or { refuse }.
  async function holding(all, slug, key) {
    const batches = all.filter((r) => r.slug === slug);
    if (!batches.length) return { refuse: [404, 'repo', 'That is not a configured repo.'] };
    const { holdersOf } = await import('./batches.mjs');
    const held = holdersOf(batches.map((b) => ({ b, q: b.q ?? {} })), key);
    if (held.length > 1) return { refuse: [409, 'ticket', `${key} is in more than one batch of ${nameOf(all, slug)}.`] };
    if (!held.length) return { refuse: [404, 'ticket', `${key} is in no batch of ${nameOf(all, slug)}.`] };
    return { r: held[0] };
  }
  // The id a batch's running base conflict fix runs as, its log's name (desk-env baseFixKey), or null.
  // Running as desk-q-model counts it (baseFixes): its session still live where the registry is read.
  const baseFixOf = (r) => (r.q?.base_fix?.running && (r.baseFixLive ?? true) ? E.baseFixKey(r.q.base ?? 'base') : null);
  // The batch of `slug` whose worker log `key` is: the one holding the ticket, or the one whose base fix
  // it is, running or finished, as its log stays readable once the pass clears it. -> { r } with a
  // state folder, or { refuse }.
  async function logHolder(all, slug, key) {
    const fix = all.find((r) => r.slug === slug && r.stateDir && r.q && E.baseFixKey(r.q.base ?? 'base') === key);
    if (fix) return { r: fix };
    const h = await holding(all, slug, key);
    return h.r && !h.r.stateDir ? { refuse: [404, 'ticket', `${key} has no worker log in ${nameOf(all, slug)}.`] } : h;
  }
  // When the next pass of any live batch is due, or null.
  const nextPassAt = (all, now) => {
    const passes = all.filter((r) => r.live && Number.isFinite(Number(r.next)) && Number(r.next) > now).map((r) => Number(r.next));
    return passes.length ? new Date(Math.min(...passes)).toISOString() : null;
  };
  // When the next pass of the batch holding ticket `key`, of a repo's batches, is due, or null.
  const ticketPassAt = (batches, key) => nextPassAt(batches.filter((r) => r.q?.tickets?.[key]), clock());

  // GET /api/costs?days=7|14&repo=<slug>: Usage & costs' tokens, from the token log for the `days`
  // 24-hour days to now (token-log.mjs tokensView, the window phase0-report --days reads), with the
  // rounds it lacks read from each repo's batches' worker logs, for one repo
  // or all; and `infra`, the Bills tab's charges from the cost cache (desk-q-model.mjs billsJson).
  // The worker logs are read in a thread, which the ticket's Cost tab shares.
  const costsWork = offThread(new URL('./desk-ui-costs.mjs', import.meta.url), 'costsWork');
  async function costsRead(res, params) {
    const days = Number(params.get('days') ?? 14);
    if (![7, 14].includes(days)) return refuse(res, 400, 'days', 'days is 7 or 14.');
    const repo = params.get('repo') || null;
    if (repo != null && !E.SAFE_ID.test(repo)) return refuse(res, 400, 'repo', 'That is not a repo.');
    try {
      const { billsJson } = await import('./desk-q-model.mjs');
      const now = clock();
      // Every repo desk holds, so one the token log has no line for is still read from its logs.
      let repos = [];
      try { repos = [...new Set((await loadAll()).all.map((r) => r.slug))]; } catch { /* the token log's repos alone */ }
      const tokens = await costsWork('window', { repo, days, now, repos });
      tokens.top = await withPages(tokens.top);
      return send(res, 200, { tokens, infra: billsJson({ now }), budgets: await budgetsRead() });
    } catch (e) { console.error(`desk-ui: costs: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's costs; see the server log."); }
  }
  // Each repo's budget row (budgetRows), or null when desk's state can't be read.
  async function budgetsRead() {
    try { return budgetRows((await loadAll()).all); } catch (e) { console.error(`desk-ui: costs: budgets: ${e.message}`); return null; }
  }

  // GET /api/costs/callers?days=7|14: every caller's tokens by day and over the window, from every
  // session transcript (cache-report.mjs --json, through its saved index, so only bytes written since the
  // last read are parsed), read in a child so the server never waits on it, at most once per CALLERS_MS
  // for each window and only when asked for; a read already running is shared.
  const callers = new Map(); // days -> { at, read: Promise<{ status, body }>, done }
  async function callersRead(res, params) {
    const days = Number(params.get('days') ?? 14);
    if (![7, 14].includes(days)) return refuse(res, 400, 'days', 'days is 7 or 14.');
    const had = callers.get(days);
    const fresh = !had || clock() - had.at >= CALLERS_MS;
    cached(!fresh && had.done); // a read still running is shared, but not yet held
    if (fresh) {
      const read = run(join(binDir(), 'cache-report.mjs'), ['--json', '--days', String(days)], { env: E.otherRepoEnv() }, READ_TIMEOUT_MS).then((r) => {
        try { if (r.exit === 0) return { status: 200, body: JSON.parse(r.stdout) }; } catch { /* not JSON */ }
        console.error(`desk-ui: callers: cache-report exited ${r.exit}: ${cutText(r.stderr.trim(), 300)}`);
        callers.delete(days);
        return { status: 500, body: { error: { code: 'read', message: "Could not read the session transcripts; see the server log." } } };
      });
      const entry = { at: clock(), read, done: false };
      read.then(() => { entry.done = true; });
      callers.set(days, entry);
    }
    const { status, body } = await callers.get(days).read;
    return send(res, status, body);
  }

  // POST /api/costs/refresh {supplier}: cost-cache.mjs refresh --supplier <supplier>, forced except for
  // AWS, in the costs lane. The answer adds `at`, when it ended, and `result`, what cost-cache said of
  // that supplier ('read', or "didn't answer: <why>" where the reading failed and the last good figures stay).
  async function refreshCosts(req, res, path, query) {
    const body = await jsonOnly(req, res, query, COST_FIELDS);
    if (!body) return;
    const { supplier } = body;
    if (typeof supplier !== 'string' || !SUPPLIERS.includes(supplier)) return refuse(res, 400, 'supplier', `supplier is one of ${SUPPLIERS.join(', ')}.`);
    const args = ['refresh', '--supplier', supplier, ...(supplier === 'aws' ? [] : ['--force'])];
    let ran;
    try {
      ran = await inLane(COSTS_LANE, async () => {
        const r = await run(join(binDir(), 'cost-cache.mjs'), args, { env: E.otherRepoEnv() });
        audit(path, ['cost-cache.mjs', ...args], r.exit);
        return r;
      });
    } catch (e) { console.error(`desk-ui: cost refresh: ${e.message}`); return refuse(res, 500, 'read', "Could not run desk's command; see the server log."); }
    let result = null;
    try { result = JSON.parse(ran.stdout)[supplier] ?? null; } catch { /* not JSON */ }
    return send(res, ran.exit === 0 ? 200 : 500, { ...ran, result, at: new Date(clock()).toISOString() });
  }

  // Each top ticket with `open`: whether its ticket page resolves (holding, as ticketRead finds it).
  // A ticket whose batch was archived, or a snapshot that cannot be read, has none.
  async function withPages(top) {
    try {
      const { all } = await loadAll();
      return await Promise.all(top.map(async (t) => ({ ...t, open: Boolean((await holding(all, t.repo, t.ticket)).r) })));
    } catch (e) {
      console.error(`desk-ui: costs: which tickets have a page: ${e.message}`);
      return top.map((t) => ({ ...t, open: false }));
    }
  }

  // GET /api/repos/<slug>/tickets/<KEY>/cost: the ticket's Cost tab, its rounds in the token log and
  // those its worker logs add, as Usage & costs counts them.
  async function ticketCostRead(res, slugPart, keyPart) {
    let slug, key;
    try { slug = decodeURIComponent(slugPart); key = decodeURIComponent(keyPart); } catch { return refuse(res, 400, 'ticket', 'That is not a ticket key.'); }
    if (!E.SAFE_ID.test(key) || key.includes('..') || !E.SAFE_ID.test(slug)) return refuse(res, 400, 'ticket', 'That is not a ticket key.');
    try {
      return send(res, 200, { key, ...await costsWork('ticket', { repo: slug, ticket: key }) });
    } catch (e) { console.error(`desk-ui: cost: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's costs; see the server log."); }
  }

  async function workersList(res) {
    try {
      const { Q, all } = await loadAll();
      const { pausedOnLimit, runsInCloud } = await import('./pass/shared.mjs');
      const now = clock();
      // A worker paused at a usage limit: which limit, and when it lifts where the limit says (epoch seconds).
      const pauseOf = (t) => {
        if (!pausedOnLimit(t)) return null;
        const s = Number(t.usage_paused.resets_at);
        return { type: t.usage_paused.type ?? null, resets_at: t.usage_paused.resets_at != null && Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null };
      };
      const list = [];
      const ready = new Map();
      const logAtOf = (r, key) => { try { return statSync(logOf(r, key)).mtime.toISOString(); } catch { return null; } };
      for (const r of all) {
        if (!r.q || r.error) continue;
        for (const x of r.rows ?? []) {
          // The Queue's Ready group: an untriaged (queued) ticket is ready too (desk-q-model GROUP_OF).
          if (x.k === 'ready' || x.k === 'queued') ready.set(r.slug, (ready.get(r.slug) ?? 0) + 1);
          // A ticket in a cloud session holds no worker here and writes no log here (machineRunning).
          if (x.k !== 'running' || runsInCloud(x.t)) continue;
          const t = x.t, key = t.key;
          const fix = t.fix ?? null;
          list.push({ slug: r.slug, repo: nameOf(all, r.slug), key, title: Q.triageOf(r, key)?.summary ?? null,
            stage: x.st?.label ? { label: x.st.label, at: Q.isoOrNull(x.st.at) } : null, spawned_at: Q.isoOrNull(t.spawned_at),
            model: t.model && t.model !== 'default' ? t.model : null, effort: t.effort ?? null,
            subscription: t.login?.email ?? Q.subscriptionEmail(r.slug), idle_passes: Number(t.idle_passes) || 0, usage_paused: pauseOf(t),
            fix_try: fix && Number.isInteger(Number(fix.try)) ? Number(fix.try) : null,
            log_at: logAtOf(r, key), log: tilde(logOf(r, key)), port: t.port ?? null, base_fix: false });
        }
        // A batch's base conflict fix holds a worker too, and the header counts it (machineRunning).
        const fixKey = r.stateDir ? baseFixOf(r) : null;
        if (fixKey) {
          const bf = r.q.base_fix, last = bf.tries?.at(-1) ?? {};
          list.push({ slug: r.slug, repo: nameOf(all, r.slug), key: fixKey, title: `Base conflict fix for ${r.q.base ?? 'the base'}`, stage: null,
            spawned_at: Q.isoOrNull(last.at), model: null, effort: null, subscription: Q.subscriptionEmail(r.slug), idle_passes: Number(bf.idle_passes) || 0,
            fix_try: Number.isInteger(Number(last.try)) ? Number(last.try) : null, log_at: logAtOf(r, fixKey), log: tilde(logOf(r, fixKey)), port: bf.port ?? null, base_fix: true });
        }
      }
      list.sort((a, b) => (Date.parse(a.spawned_at ?? '') || now) - (Date.parse(b.spawned_at ?? '') || now));
      return send(res, 200, { workers: list, ready: [...ready].map(([slug, count]) => ({ slug, repo: nameOf(all, slug), count })),
        next_pass_at: nextPassAt(all, now) });
    } catch (e) { console.error(`desk-ui: workers: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
  }

  // GET /api/events?watch=…: the worker logs named, each "<slug>/<KEY>".
  async function workerStream(req, res, raw) {
    const ids = String(raw).split(',').filter(Boolean);
    if (!ids.length || ids.length > MAX_WATCH) return refuse(res, 400, 'watch', `Watch from 1 to ${MAX_WATCH} workers, each as <repo slug>/<KEY>.`);
    const watches = [];
    try {
      const { all } = await loadAll();
      for (const id of new Set(ids)) {
        const m = /^([^/]+)\/([^/]+)$/.exec(id);
        if (!m || !SLUG.test(m[1]) || !E.SAFE_ID.test(m[2]) || m[2].includes('..')) return refuse(res, 400, 'watch', `${cutText(id, 80)} is not <repo slug>/<KEY>.`);
        const h = await logHolder(all, m[1], m[2]);
        if (h.refuse) return refuse(res, ...h.refuse);
        watches.push({ key: id, file: logOf(h.r, m[2]) });
      }
    } catch (e) { console.error(`desk-ui: workers: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
    return streams.subscribe(res, watches, { ...BASE_HEADERS, 'X-Desk-Boot': boot });
  }

  // The worker log of <slug>/<KEY> from a route's parts: its path, or null once refused.
  async function workerLogFile(res, slugPart, keyPart) {
    let slug, key;
    try { slug = decodeURIComponent(slugPart); key = decodeURIComponent(keyPart); } catch { refuse(res, 400, 'ticket', 'That is not a ticket key.'); return null; }
    if (!E.SAFE_ID.test(key) || key.includes('..')) { refuse(res, 400, 'ticket', 'That is not a ticket key.'); return null; }
    try {
      const { all } = await loadAll();
      const h = await logHolder(all, slug, key);
      if (h.refuse) { refuse(res, ...h.refuse); return null; }
      return logOf(h.r, key);
    } catch (e) { console.error(`desk-ui: log: ${e.message}`); refuse(res, 500, 'read', "Could not read desk's state; see the server log."); return null; }
  }
  const sendOut = (res, out) => (out.status === 200 ? send(res, 200, out.body) : refuse(res, out.status, 'log', out.message));

  // GET …/<KEY>/log?at=<offset>&round=<n>: one tool result's body, from an earlier round's kept log
  // once the log has moved on.
  async function logRead(res, slugPart, keyPart, query) {
    const at = query.get('at'), round = query.get('round');
    if (!/^\d{1,15}$/.test(at ?? '') || (round != null && !/^\d{1,6}$/.test(round))) return refuse(res, 400, 'at', 'at is the byte offset a stream event named, and round its round.');
    const file = await workerLogFile(res, slugPart, keyPart);
    return file && sendOut(res, resultBody(file, Number(at), round == null ? null : Number(round)));
  }
  // GET …/<KEY>/rounds/<n>: an earlier round's events, as the stream sent them.
  async function roundRead(res, slugPart, keyPart, n) {
    const file = await workerLogFile(res, slugPart, keyPart);
    return file && sendOut(res, roundEvents(file, Number(n)));
  }

  // The restart runs once its answer has gone, as it ends the process answering.
  async function restartDesk(req, res, query) {
    const body = await jsonOnly(req, res, query, new Set(['lose_turns']));
    if (!body) return;
    if (body.lose_turns !== undefined && typeof body.lose_turns !== 'boolean') return refuse(res, 400, 'lose_turns', 'lose_turns is true or false.');
    const no = restart.ask(body.lose_turns === true);
    if (no) return refuse(res, ...no);
    send(res, 202, { restarting: true });
    if (res.closed) restart.run(); else res.once('close', restart.run);
  }

  async function handle(req, res) {
    const [path, query = ''] = String(req.url ?? '/').split('?');
    const method = req.method ?? 'GET';
    if (!hosts.has(String(req.headers.host ?? ''))) return refuse(res, 403, 'host', 'This server answers only 127.0.0.1 and localhost on its own port.');
    const from = req.headers.origin;
    const reading = method === 'GET' || method === 'HEAD';
    if ((from !== undefined || !reading) && from !== origin) return refuse(res, 403, 'origin', `Requests must come from ${origin}.`);
    if (method === 'OPTIONS') return refuse(res, 405, 'method', 'Not allowed.');

    if (path === '/api/auth/exchange') {
      if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return refuse(res, 415, 'content_type', 'JSON only.');
      let given = null;
      try { given = JSON.parse(await readBody(req)); } catch { return refuse(res, 400, 'body', 'Send {"token": "..."} as JSON.'); }
      const want = readToken();
      if (!want || !same(String(given?.token ?? ''), want)) return refuse(res, 401, 'unauthorized', 'Not signed in.');
      const s = signIn(given.measure === true);
      return send(res, 200, { loadToken: s.load }, undefined,
        { 'Set-Cookie': `${COOKIE}=${s.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
    }

    // A terminal reader's own credential: the token file's token itself, never with an Origin (a browser
    // sends one) or a session cookie as well, so it signs nobody in and evicts no window's session.
    if (path === '/api/model' && req.headers.authorization !== undefined) {
      if (from !== undefined) return refuse(res, 403, 'origin', 'A bearer token is for a terminal reader, which sends no Origin.');
      if (cookiesOf(req).length) return refuse(res, 400, 'credentials', 'Send a bearer token or a session cookie, not both.');
      if (method !== 'GET') return refuse(res, 405, 'method', 'GET only.');
      const want = readToken(), got = bearerOf(req);
      if (!want || !got || !same(got, want)) return refuse(res, 401, 'unauthorized', 'Not signed in.');
      return model(res, new URLSearchParams(query));
    }

    const s = session(req);
    if (path.startsWith('/api/')) {
      if (!s || !same(String(req.headers[LOAD_HEADER] ?? ''), s.load)) return refuse(res, 401, 'unauthorized', 'Not signed in.');
      if (path === '/api/restart') return reading ? send(res, 200, restart.state()) : method === 'POST' ? restartDesk(req, res, query) : refuse(res, 405, 'method', 'GET or POST only.');
      if (!reading) {
        if (restart.closed()) return refuse(res, 503, 'restarting', 'Desk is restarting, so nothing ran. Try again once it is back.');
        restart.began(req); // until its handler ends (createServer below), whether or not the window waits for it
        const repo = path.match(/^\/api\/(?:settings\/)?repos\/([^/]+)/)?.[1];
        const conversation = path.match(/^\/api\/sessions\/([^/]+)/)?.[1];
        mutations.set(res, repo ? queueId(repo)?.slug ?? null : broker.find(conversation)?.slug ?? null);
      }
      // A preload (desk-ui-preload.mjs) reads only what `preloadable` admits, only while this machine's
      // desk-ui-cache setting is on and preloads are inside their CPU budget. `pre` is the model read it
      // makes, dropped once the window closes this request; false for any other request.
      const pre = isPreload(req) && ((now, opts) => preloader.load(now, opts, () => !res.destroyed));
      if (pre) {
        if (!preloadable(path, method, query)) return refuse(res, 403, 'preload', 'A preload reads only a ticket, its PR, a job log already held, a Queue, or the Inbox list held.');
        if (!preloadOn()) return refuse(res, 403, 'preload_off', "Preloading is off on this computer: its desk-ui-cache setting isn't on.");
        if (preloader.over()) return refuse(res, ...OVER_BUDGET);
        // Its read, still running once the window closes it, holds back no other.
        res.once('close', preloader.next);
      }
      // The CPU this process spends until a preload is answered is charged to that budget too: an upper
      // bound, as it holds whatever else the server did meanwhile.
      const cpuFrom = pre ? process.cpuUsage() : null;
      const charged = (answer) => (pre ? Promise.resolve(answer).finally(() => preloader.charge(cpuFrom)) : answer);
      // `keep`: a pane asking git about refs, ps, or files outside the watched roots is held only to the
      // next tick (desk-ui-cache.mjs TICK_TTL_MS); the rest until their clock expiry (PANE_TTL_MS). A
      // preload's answer is offered to the cache rather than read through it, so no window's read waits on it.
      const pane = (read, repo = null, keep = PANE_TTL_MS, sent = (answer) => answer) => (pre ? paneCache.offer : paneCache.read)(path + (query ? `?${query}` : ''), repo, () => paneAnswer(read), { keep }).then((answer) => sendPane(req, res, sent(answer)));
      const w = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)\/(record|answer|undo-not-now|bring-back)$/);
      if (w) return method === 'POST' ? write(req, res, path, w[3], w[1], w[2]) : refuse(res, 405, 'method', 'POST only.');
      const st = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)\/stop$/);
      if (st) return method === 'POST' ? stopWorker(req, res, path, st[1], st[2], query) : refuse(res, 405, 'method', 'POST only.');
      const g = path.match(/^\/api\/repos\/([^/]+)\/batch\/approve$/);
      if (g) return method === 'POST' ? grantBatch(req, res, path, g[1], query) : refuse(res, 405, 'method', 'POST only.');
      const qw = path.match(/^\/api\/repos\/([^/]+)\/(move|workers|supervisor)$/);
      if (qw) {
        if (method !== 'POST') return refuse(res, 405, 'method', 'POST only.');
        return (qw[2] === 'move' ? moveTicket : qw[2] === 'workers' ? setWorkers : setSupervisor)(req, res, path, qw[1], query);
      }
      const rp = path.match(/^\/api\/repos\/([^/]+)\/(coding|reviews)$/);
      if (rp) return method === 'PUT' ? setRepoPin(req, res, path, rp[1], rp[2], query) : refuse(res, 405, 'method', 'PUT only.');
      if (path === '/api/subscriptions') {
        if (method === 'POST') return addSubscription(req, res, path, query);
        return reading ? subscriptionsGet(res) : refuse(res, 405, 'method', 'GET or POST only.');
      }
      if (path === '/api/subscriptions/key-file') return method === 'POST' ? keyFile(req, res, query) : refuse(res, 405, 'method', 'POST only.');
      const sn =path.match(/^\/api\/subscriptions\/([^/]+)(?:\/(role|model|models))?$/);
      if (sn) {
        const [, n, what] = sn;
        if (!what) return reading ? subscriptionsGet(res, n) : refuse(res, 405, 'method', 'GET only.');
        if (what === 'models') return reading ? modelsGet(res, n) : refuse(res, 405, 'method', 'GET only.');
        if (what === 'role') return method === 'POST' ? setRole(req, res, path, n, query) : refuse(res, 405, 'method', 'POST only.');
        return method === 'PUT' ? setModel(req, res, path, n, query) : refuse(res, 405, 'method', 'PUT only.');
      }
      if (path === '/api/fallback') return method === 'PUT' ? setFallback(req, res, path, query) : refuse(res, 405, 'method', 'PUT only.');
      if (path === '/api/logins') return method === 'POST' ? loginWrite(req, res, path, query) : refuse(res, 405, 'method', 'POST only.');
      if (path === '/api/terminal') return method === 'POST' ? openFolder(req, res, query) : refuse(res, 405, 'method', 'POST only.');
      if (path === '/api/costs/refresh') return method === 'POST' ? refreshCosts(req, res, path, query) : refuse(res, 405, 'method', 'POST only.');
      const lw = path.match(/^\/api\/repos\/([^/]+)\/levers$/);
      if (lw) return method === 'POST' ? leverWrite(req, res, path, lw[1], query) : refuse(res, 405, 'method', 'POST only.');
      if (path === '/api/asks') return method === 'POST' ? answerAsk(req, res, path, query) : refuse(res, 405, 'method', 'POST only.');
      if (path === '/api/levers/rebuild') return method === 'POST' ? rebuildLevers(req, res, path, query) : refuse(res, 405, 'method', 'POST only.');
      const ur = path.match(/^\/api\/unblock\/([^/]+)\/refresh$/);
      if (ur) return method === 'POST' ? refreshMap(req, res, ur[1], query) : refuse(res, 405, 'method', 'POST only.');
      if (path === '/api/sessions') {
        if (method === 'POST') return startConversation(req, res, query);
        if (method === 'GET') return send(res, 200, { items: broker.list() });
        return refuse(res, 405, 'method', 'GET or POST only.');
      }
      if (path === '/api/sessions/start') return method === 'GET' ? startPlan(res, query) : refuse(res, 405, 'method', 'GET only.');
      const c = path.match(/^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/);
      if (c) return sessionRoute(req, res, method, c[1], c[2], query);
      if (path === '/api/terminals') {
        if (method === 'POST') return terminalStart(req, res, query);
        if (method === 'GET') return terminalsRead(res);
        return refuse(res, 405, 'method', 'GET or POST only.');
      }
      const tm = path.match(/^\/api\/terminals\/([^/]+)\/([^/]+)$/);
      if (tm) return terminalRoute(req, res, method, tm[1], tm[2], query);
      if (path === '/api/settings' || path.startsWith('/api/settings/')) return settingsRoute(req, res, path, method, query);
      if (!reading) return refuse(res, 405, 'method', 'Not allowed.');
      const lg = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)\/log$/);
      if (lg) return logRead(res, lg[1], lg[2], new URLSearchParams(query));
      const rd = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)\/rounds\/(\d{1,6})$/);
      if (rd) return roundRead(res, rd[1], rd[2], rd[3]);
      const ct = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)\/cost$/);
      if (ct) return ticketCostRead(res, ct[1], ct[2]);
      if (path === '/api/costs') return costsRead(res, new URLSearchParams(query));
      if (path === '/api/costs/callers') return callersRead(res, new URLSearchParams(query));
      const tk = path.match(/^\/api\/repos\/([^/]+)\/tickets\/([^/]+)(?:\/(pr)(?:\/jobs\/(\d{1,20})\/log)?|\/(jira))?$/);
      if (tk?.[5]) return ticketRead(res, tk[1], tk[2], 'jira');
      if (tk) return charged(!tk[3] ? pane((out) => ticketRead(out, tk[1], tk[2], undefined, undefined, { preload: pre }), decodeURIComponent(tk[1])) : ticketRead(res, tk[1], tk[2], tk[3], tk[4], { preload: pre }));
      const tks = pre && path.match(/^\/api\/repos\/([^/]+)\/tickets$/);
      if (tks) return charged(ticketPagesRead(res, tks[1], new URLSearchParams(query)));
      if (path === '/api/repos') return pane((out) => reposRead(out), null, TICK_TTL_MS); // home's needs count asks git, its slots ps
      const qu = path.match(/^\/api\/repos\/([^/]+)$/);
      if (qu) return charged(pane((out) => queueRead(out, qu[1], { preload: pre }), queueId(qu[1])?.slug ?? null));
      if (path === '/api/workers') return pane((out) => workersList(out), null, TICK_TTL_MS); // the codex registry and ps
      if (path === '/api/setup') {
        try { return send(res, 200, setup()); } catch (e) { console.error(`desk-ui: setup: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
      }
      if (path === '/api/inbox') return charged(inbox(res, new URLSearchParams(query), { preload: pre }));
      if (MODELS_READ.test(path) || (path === '/api/decisions' && new URLSearchParams(query).has('of'))) {
        if (tooMany(s)) return send(res, 429, { error: { code: 'rate_limit', message: `At most ${MODELS_PER_S} Models reads a second. Try again in a second.` } }, undefined, { 'Retry-After': '1' });
        return pane((out) => modelsAnswer(out, path, query), null, TICK_TTL_MS); // the subscriptions file is outside the watched roots
      }
      // Health's desk row asks git for the source checkout's main and reads installed.json, outside the
      // watched roots; Decisions reads only the state roots.
      if (path === '/api/health') return pane((out) => healthRead(out, path, new URLSearchParams(query)), null, TICK_TTL_MS, withHeaps);
      if (path === '/api/decisions') return pane((out) => healthRead(out, path, new URLSearchParams(query)));
      const lv = path.match(/^\/api\/levers\/([^/]+)$/);
      if (lv) {
        try {
          const r = await leversRead(lv[1]);
          return send(res, r.status, r.json);
        } catch (e) { console.error(`desk-ui: levers: ${e.message}`); return refuse(res, 500, 'read', "Could not read the Levers pages; see the server log."); }
      }
      const um = path.match(/^\/api\/unblock\/([^/]+)$/);
      if (um) {
        const slug = queueId(um[1])?.id;
        if (!slug) return refuse(res, 400, 'repo', 'That is not a repo.');
        try {
          const r = (await mapsOf()).read(slug);
          return send(res, r.status, r.json);
        } catch (e) { console.error(`desk-ui: unblock map: ${e.message}`); return refuse(res, 500, 'read', 'Could not read the unblock map; see the server log.'); }
      }
      if (path === '/api/snapshot') {
        try { return send(res, 200, await snapshot()); } catch (e) { console.error(`desk-ui: snapshot: ${e.message}`); return refuse(res, 500, 'read', "Could not read desk's state; see the server log."); }
      }
      if (path === '/api/events') {
        if (method !== 'GET') return refuse(res, 405, 'method', 'GET only.');
        // As strictly as a POST (the ticket's ruling): the app's Origin, never none or null. A
        // same-origin GET carries none, so Desk.app adds it to its own window's stream request.
        if (from !== origin) return refuse(res, 403, 'origin', `Requests must come from ${origin}.`);
        const watching = new URLSearchParams(query).get('watch');
        if (watching != null) return workerStream(req, res, watching);
        const talking = new URLSearchParams(query).get('session');
        if (talking != null) {
          if (!SESSION_ID.test(talking) || !broker.subscribe(talking, res, { ...BASE_HEADERS, 'X-Desk-Boot': boot })) return refuse(res, 404, 'not_found', 'No such conversation.');
          return undefined;
        }
        const term = new URLSearchParams(query).get('terminal');
        if (term != null) return terminalStream(res, term);
        const opened = await feed.subscribe(req, res, { headers: { ...BASE_HEADERS, 'X-Desk-Boot': boot }, query: new URLSearchParams(query) });
        return opened || refuse(res, 500, 'read', "Could not read desk's state; see the server log.");
      }
      if (path === '/api/meta') {
        updatesNow();
        return send(res, 200, { version: version(), nodeVersion: process.version, shell: 'electron', port: p, ...appNow(), updates: upd.value, features: { ptyd: await terminals.available() } });
      }
      return refuse(res, 404, 'not_found', 'No such route.');
    }
    if (!s) return send(res, 401, 'Not signed in. Open Desk.app.\n', 'text/plain; charset=utf-8');
    if (!reading) return refuse(res, 405, 'method', 'Not allowed.');
    // The app build install.sh made, read from disk on every request, so a new build shows on the
    // window's next reload.
    const file = appFile(path);
    if (file) return send(res, 200, file.body, file.type);
    if (path === '/') return send(res, 200, `<!doctype html><meta charset="utf-8"><title>desk-ui</title><p>desk-ui ${version()}: no app build is installed.</p>\n`, 'text/html; charset=utf-8');
    return refuse(res, 404, 'not_found', 'No such route.');
  }

  // One line per request: method, path and status only, never a header, a query or a body.
  const server = createServer((req, res) => {
    res.on('finish', () => log(`${new Date().toISOString()} ${req.method} ${cutText(String(req.url ?? '').split('?')[0], 200)} ${res.statusCode}`));
    timeReads(req, res, () => handle(req, res)).catch(() => { if (!res.headersSent) refuse(res, 500, 'internal', 'Something went wrong.'); else res.destroy(); })
      .finally(() => restart.ended(req));
  });
  // A browser always sends Origin on an upgrade, so one without the app's is refused like a POST.
  server.on('upgrade', (req, socket) => {
    const ok = hosts.has(String(req.headers.host ?? '')) && req.headers.origin === origin;
    const status = ok ? '404 Not Found' : '403 Forbidden';
    log(`${new Date().toISOString()} UPGRADE ${cutText(String(req.url ?? '').split('?')[0], 200)} ${cutText(status, 3)}`);
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\nX-Desk-Boot: ${boot}\r\n\r\n`);
  });
  server.on('close', () => { clearInterval(appWatch); clearInterval(memTimer); feed.stop(); broker.stop(); streams.stop(); terminals.stop(); preloader.stop(); });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  feed.start();
  server.panes = paneCache;
  server.feed = feed;
  server.sessions = broker;
  server.workers = streams;
  // Before the streams end: a stop while the installed commit is not the one this server runs is
  // install.sh restarting it after an update, which the window says while it reconnects.
  server.restarting = () => { const a = appNow(); if (a.restartRequired) feed.announce('server', { ...a, restarting: true }); };
  // The tests wait on the background count of skill and plugin updates.
  server.updates = () => upd.running ?? Promise.resolve();
  server.terminals = { ...terminals, openSkill };
  return server;
}

// ---- the port --------------------------------------------------------------------------------

// The server binds 127.0.0.1 only, so that is the address a clash is probed on.
const portTaken = (p = port()) => E.probePort(p, HOST, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const takenMessage = (p) => `desk-ui: port ${p} on ${HOST} is in use by another process, so the server is not running. Its launchd job is loaded and starts it once port ${p} frees; it never moves to another port.`;
// A configured repo whose dev-server and worker ports reach this one.
const claimOn = (p) => { try { return E.portClashes({ port: p, last: p }, E.repoPortClaims())[0] ?? null; } catch { return null; } };
const claimMessage = (p, c) => `desk-ui: port ${p} is inside ${c.slug}'s dev-server ports (${c.port}-${c.last}), so the server was not started. It never moves to another port: move that repo's §3b Preferred dev-server port with /desk-setup, then run install.sh again.`;

async function serve() {
  const host = process.env.DESK_UI_HOST ?? HOST;
  if (host !== HOST) { console.error(`desk-ui: refusing to bind ${host}: the server binds ${HOST} only.`); process.exit(2); }
  const p = port();
  if (await portTaken(p)) { console.error(`desk-ui: port ${p} on ${HOST} is in use by another process; not serving.`); process.exit(3); }
  // Checked on every start, not only at install: a repo's ports can move onto 4823 after it.
  const claim = claimOn(p);
  if (claim) { console.error(claimMessage(p, claim)); process.exit(3); }
  delete process.env.MallocLargeCache; // this process's own, read as it started: not for what it starts
  const server = makeServer({ p });
  server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `desk-ui: port ${p} on ${HOST} is in use by another process; not serving.` : `desk-ui: ${e.message}`); process.exit(3); });
  server.listen(p, HOST, () => console.log(`${new Date().toISOString()} desk-ui ${version()} listening on http://${HOST}:${p}`));
  // The first model is read now, off the thread, so the first window's snapshot has one to answer from
  // rather than waiting out a whole build.
  server.feed.current().catch((e) => console.error(`desk-ui: events: ${e.message}`));
  // Open change streams never end by themselves, so they are ended (each closes its connection), while
  // a write in flight is let finish, so its command's result is answered and audited.
  // The usage probe loop runs for as long as the server does, a window open or not (desk-ui-probes.mjs).
  const probes = await serverScheduler({ changed: () => server.feed.changed() });
  probes.start();
  const stop = () => { server.restarting(); probes.stop(); server.feed.stop(); server.sessions.stop(); server.workers.stop(); server.terminals.stop(); server.close(() => process.exit(0)); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

// ---- launchd ---------------------------------------------------------------------------------

const loaded = () => agentLoaded(LABEL);
// The pid launchd runs the job's server as; null when the job is not loaded or not running.
const jobPid = () => { const m = /^\s*pid = (\d+)\s*$/m.exec(launchctl('print', `${domain()}/${LABEL}`).stdout ?? ''); return m ? Number(m[1]) : null; };
// Whether `pid` runs a desk-ui server, read from its command line, since a pid can be reused.
const isDeskUi = (pid) => { const r = runPs('args=', {}, { pids: [pid], timeout: 5000 }); return r.status === 0 && parsePs(r.stdout, 'args=').some((row) => /desk-ui\.mjs serve\b/.test(row.args)); };
// How long a stopped server may take to exit: its stop handler waits for requests in flight, and a
// model build can hold its event loop for seconds. DESK_UI_TEST_STOP_MS shortens it under a test HOME.
const stopMs = () => { const n = Number(process.env.DESK_UI_TEST_STOP_MS); return testHome() && n > 0 ? n : 20_000; };
async function exited(pid, ms) {
  for (const end = Date.now() + ms; alive(pid) && Date.now() < end;) await sleep(200);
  return !alive(pid);
}
// Waits for the server `pid` to exit, and past stopMs kills it if, and only if, it is desk-ui's.
async function stopOld(pid) {
  if (!pid || await exited(pid, stopMs())) return;
  if (!isDeskUi(pid)) return;
  console.log(`desk-ui: the old server (pid ${pid}) had not stopped after ${stopMs() / 1000} s; killing it`);
  try { process.kill(pid, 'SIGKILL'); } catch { /* exited meanwhile */ }
  await exited(pid, 5000);
}

// The token file: 32 random bytes, readable only by this user. An existing one is kept.
function ensureToken() {
  const f = tokenFile();
  mkdirSync(dirname(f), { recursive: true });
  if (!existsSync(f)) { writeFileSync(f, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' }); return 'written'; }
  if ((statSync(f).mode & 0o777) !== 0o600) chmodSync(f, 0o600);
  return 'kept';
}

// How launchd runs the server, for its memory. Answers of several MB cross from the worker threads all day,
// and macOS keeps freed blocks that size unless its large cache is off; node's young generation is capped as
// the threads' is.
export const JOB = { nodeArgs: ['--max-semi-space-size=8'], vars: { MallocLargeCache: '0' } };

async function install() {
  if (platform() !== 'darwin') { console.log('desk-ui: skipped: the server runs under macOS launchd only'); return 0; }
  const made = ensureToken();
  const p = port();
  // Ours is stopped first, and waited for, so whatever still answers on the port is another process.
  if (loaded()) {
    const old = jobPid();
    launchctl('bootout', `${domain()}/${LABEL}`);
    await stopOld(old);
  }
  let taken = await portTaken(p);
  for (let i = 0; taken && i < 10; i++) { await sleep(300); taken = await portTaken(p); }
  const claim = claimOn(p);
  if (claim && !taken) { console.error(claimMessage(p, claim)); return 3; }
  const r = loadAgent(LABEL, plistFile(), { script: 'desk-ui.mjs', log: join(logDir(), 'server.log'), reload: true, ...JOB });
  if (r.error) { console.error(`desk-ui: ${r.error}`); return 1; }
  // Loaded all the same, so launchd starts the server once the port frees. serve() also refuses a
  // claimed port, so a claim is named too: the server starts only once that repo moves off it.
  if (taken) { console.error(takenMessage(p)); if (claim) console.error(claimMessage(p, claim)); return 3; }
  for (let i = 0; i < 50; i++) {
    if (await portTaken(p)) { console.log(`desk-ui: ${LABEL} loaded and answering on http://${HOST}:${p} (token ${made}: ${tokenFile().replace(E.HOME, '~')})`); return 0; }
    await sleep(200);
  }
  console.error(`desk-ui: ${LABEL} is loaded but nothing answers on ${HOST}:${p} yet; see ${join(logDir(), 'server.log')}`);
  return 1;
}

function uninstall() {
  const u = unloadAgent(LABEL, plistFile());
  if (!u.ok) { console.error(`desk-ui: ${u.error}`); return 1; }
  console.log(u.removed ? `desk-ui: removed ${LABEL}; the server no longer runs` : `desk-ui: ${LABEL} was not installed`);
  return 0;
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  async serve() { await serve(); },
  async install() { process.exit(await install()); },
  async uninstall() { process.exit(uninstall()); },
  async bench(args) { process.exit(await (await import('./desk-ui-bench.mjs')).main(args, { port: port(), token: readToken, label: LABEL, domain })); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: desk-ui.mjs serve | install | uninstall | bench'); process.exit(2); }
  await SUBCOMMANDS[cmd](args);
}
