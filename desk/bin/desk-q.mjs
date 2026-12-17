#!/usr/bin/env node
// desk-q: every autopilot queue on this computer, from the files alone. It reads the repo configs,
// each repo's queue.json, its orchestrator heartbeats and its triage records. Repos are found on
// disk every run, so a newly set-up repo appears with no change here.
//
//   desk-q [--plain] [--all]             one line per batch: live first, then quiet ones that need you
//   desk-q [--plain] <repo>              that repo's unfinished tickets grouped by state, each group in spawn order
//   desk-q [--plain] <repo> show <KEY>   one ticket in full
//   desk-q ships [<repo>]                the Timeline: a bar per unfinished ticket from when it starts
//                                        to when it ships (`when` too), and in one repo with an epic, a bar
//                                        per epic first; with --plain, one line per ticket, then one per
//                                        epic with children in the queue
//   desk-q <repo> days, desk-q days      By day: the tickets grouped by the day they ship
//   desk-q costs                         every name's charge this month, from the cost cache, each repo's
//                                        Claude and Codex use at list prices, and each subscription's fee
//   desk-q costs <repo>                  one repo's (or name's) charge this month by supplier
//   desk-q cloud-vs-local [--days <n>] [--json]
//                                        Cloud vs local: per repo, the tickets admitted in the last n days
//                                        (7) that ran in the cloud against those a local worker ran: merged,
//                                        tokens per merged ticket, admission to merge, fix tries, park rate
//                                        (cloud-compare.mjs)
//   desk-q <repo> up|down|top|bottom <KEY>   move a ticket in the spawn order (queue.mjs move)
//   desk-q <repo> move <KEY> <n>         put it at position n of the unfinished tickets
//   desk-q <repo> workers <n>            the batch's worker count (queue.mjs set-batch), up to the cap
//   desk-q <repo> supervisor [on|off]    the repo's supervisor: its status, or install or uninstall it
//   desk-q <repo> supervisor install     run-by.mjs ensure: the supervisor installed and loaded where it is
//                                        not, then this computer's GitHub mirror; on failure, the retry
//   desk-q <repo> claim <item> <who>     a check after merge claimed (needs-you.mjs claim) for the session
//                                        of that id, or with none here, for the person of that name
//   desk-q <repo> set <row> <value>...   one row of the repo's config changed or added (desk-env row set),
//                                        checked against its form, the previous copy kept
//   desk-q machine set <key>=<value>...  values in this computer's machine profile (desk-env machine set)
//   desk-q resolve <repo> <id> <option> ["<text>"]
//                                        a needs-you item answered: the option by its number in
//                                        needs-you.mjs list or its name, recorded by needs-you.mjs record
//   desk-q levers                        opens the Levers page in the browser, rebuilt first when it is
//                                        over 10 minutes old (levers-refresh.mjs); with --plain, prints
//                                        home's Levers line and the page's path
//   desk-q parks [<repo>] [--days=<n>]   each repo's parks in the last 7 days (or n) by cause, with
//                                        their count and hours stuck, and what the human-capability
//                                        ones lacked; plain text, in a terminal too
//   desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>]
//                                        the view as JSON: its figures, each input's age, and its plain
//                                        lines; home carries the Levers line's figures from view.json
//   desk-q audit [<repo>]                renders every view, as JSON and as text at 175 columns, and
//                                        checks what they show against the queue, passes.jsonl and the
//                                        session registry (desk-q-audit.mjs): one line per break, exit 1
//                                        on any; each pass runs it for its repo, with --own-batch,
//                                        which holds only that batch's header against its pass's line
//   desk-q whats-new [--plain]           What's new as plain text: the behaviour settings shipped since the
//                                        view was last opened, each with what it does and whether it is on
//                                        here; it records nothing (whats-new.mjs)
//   desk-q whats-new on <setting>        turns one on in this computer's machine profile, keeping the
//                                        previous copy, reads it back and marks it seen
//   desk-q delta <repo> [--session <id>] one line per change since this caller's last call: a ticket
//                                        parked, a new needs-you item, a PR turned red or green, a batch
//                                        gone idle; nothing when nothing changed (desk-q-delta.mjs)
//   desk-q gate-report [--baseline <from>..<to>] --current <from>..<to> [--cycle <s>] [--json]
//                                        the Gate 0 to 1 report: test lock wait by caller class and
//                                        repo, false NOT PROGRESSING flags, and the gate line (gate-report.mjs)
//   desk-q --profile <view>              builds a view as the shell would (home, a repo, show, ships,
//                                        days, --json ...) under the CPU profiler and prints its time
//                                        and its slowest functions in place of it (desk-q-profile.mjs)
//
// A view printed to a shell starts no process while it builds: the commands it asks (git, launchctl,
// the session registry) run in the background, all at once, and it is built again once they land
// (build-memo.mjs settle). The screen draws from the answers it holds, and draws again as fresh ones land.
//
// A repo is named by its short name or any unique prefix of it, which is its standing batch; a named
// batch (an epic's) has a row of its own and is named `<repo>:<name>`. In a terminal, without --plain,
// the same views open full-screen, with arrow keys, Enter and Esc, ←→, Tab or 1–7 for a place's Queue,
// Timeline, By day and Epics, Costs on home and on a repo, Usage, every Claude and Codex login on this
// computer, and What's new, the behaviour settings shipped since it was last opened over every setting and its value, and clicks on the breadcrumb, the tabs, the rows and home's Levers line (as v, which opens
// the Levers page); piped output gets the plain text. On a repo's or an epic's Queue, or a ticket's
// screen, n resolves the selected needs-you item, as enter or a click on a Needs you row of a Queue does: its options as needs-you.mjs list gives them,
// numbered, or for an open question a line to type the answer in (tab between the two; a digit typed on it while empty picks that option), recorded by
// needs-you.mjs record as /desk-needs-you records it, as resolve typed after : is.
// The only queue writes are the move and workers commands, each a queue.mjs command against the queue
// of the repo named, resolve's needs-you.mjs record, and the ticket keys on a Queue or a ticket's screen:
// r requeue, p park, u resume (release or requeue), x drop, m move to another batch (transfer), e set
// a field, each queue.mjs run in the repo's checkout, and i on a repo's Queue, intake.mjs admit. Usage changes a login's rule or removes it with desk-env's logins set and remove,
// and adds one by showing its sign-in command and waiting until it is signed in; a Codex login's folder is made then, with the label it is listed
// under; f uses the Claude coding default fully until its weekly reset, or ends that, with desk-env's machine set. What's new's o switches a setting on or off with
// desk-env's machine set, or on a repo's row with desk-env's repo set, each keeping the file's previous
// copy, and reads it back. The supervisor command runs that repo's supervisor.mjs install, uninstall or
// status, or with install run-by.mjs ensure, and changes no config row or approval. claim (k on a Queue's
// check after merge) is needs-you.mjs claim; set and machine set (e on What's new starts one) are
// desk-env row set and machine set, each keeping the file's previous copy and printing what it read back. The other writes are a repo's <state>/eta.jsonl,
// which gains a ticket's first ship estimate the first time a live batch's forecast dates it,
// delta's own record of what each caller last saw (<state>/delta/), and desk-q-start.mjs's record of
// each view's last frame and the commands it asked (~/.desk-autopilot/machine/desk-q-start.json).
//
// This file is the full-screen view and the command line. Everything else, the views, their JSON and the
// one-shot commands, is desk-q-model.mjs, which loads no terminal code; this file re-exports it.
import { describeCrash } from './batch-state.mjs';
import {
  BEHAVIOURS,
  behaviourOf,
} from './behaviours.mjs';
import {
  askedKeys,
  freshFiles,
  holdReads,
  newBuild,
  oneBuild,
  prefetch,
  readsLanded,
  readsOut,
  releaseReads,
  settleRead,
  staleReads,
  unheld,
} from './build-memo.mjs';
import { addingFolder } from './claude-logins.mjs';
import { startRefresh } from './cost-cache.mjs';
import { readCosts } from './costs.mjs';
import { fallbackChain, newestFallbackState } from './fallback-chain.mjs';
import {
  availableGiB,
  costsPath,
  releaseDirOf,
  rereadChangedMachineProfile,
  setVendorFallback,
  subscriptionsPath,
} from './desk-env.mjs';
import {
  KEY_W,
  helpLines,
} from './desk-q-actions.mjs';
import {
  ADD_KINDS,
  BAND,
  BOLD,
  DIM,
  DROP_IN,
  DROP_W,
  FAINT,
  GREY,
  LABEL,
  LOCAL_KINDS,
  OPT_BOLD,
  OPT_GOOD,
  OPT_GREY,
  OPT_ON,
  REREAD_MS,
  R_ROLE,
  SELECT_BG,
  STATE_SGR,
  SUPPLIER_BILL,
  SUPPLIER_LABEL,
  UNDERLINE,
  U_NAME,
  Usage,
  VIEWS,
  YOU_BOLD,
  ZOOMS,
  accountOf,
  addingName,
  andList,
  apply,
  auditCommand,
  benchCommand,
  checkFlags,
  checkGoKeys,
  checkKey,
  checkoutOf,
  costCheck,
  costNameOf,
  costsParts,
  couldNotOpen,
  countOf,
  cut,
  cutSegs,
  daysParts,
  dim,
  epicIn,
  epicShort,
  epicsParts,
  forecastOf,
  forgetLogins,
  freeTextAction,
  goChecks,
  goNameRefusal,
  goShort,
  hhmm,
  isCommand,
  isWrite,
  itemFor,
  jiraBrowseOf,
  keysBroken,
  leversDue,
  loadOrRefuse,
  logPath,
  loginLabel,
  macosWaitLines,
  needsList,
  needsText,
  nextNumber,
  noSupervisor,
  numberOf,
  openLeversPage,
  overviewParts,
  parkedBadge,
  pickKeys,
  prToOpen,
  printable,
  probesDue,
  readHidden,
  recordArgs,
  recordSaid,
  repoParts,
  repoPlace,
  resolvePlan,
  resolveRepo,
  run,
  sameAccountAs,
  scopeWord,
  segLine,
  serverProbesLogin,
  settledRun,
  settles,
  shownRepos,
  shownState,
  spawnHoldLines,
  staleReleaseLines,
  stateStamp,
  stateStampAsync,
  stillNumbered,
  supervisorState,
  supplierPageParts,
  supplierParts,
  systemCopier,
  systemOpener,
  takesText,
  target,
  ticketParts,
  ticketWaitsOnYou,
  timelineParts,
  usageLines,
  usageOf,
  orderEditor,
  orderKey,
  orderSaved,
  usageParts,
  verbOf,
  whatsNewCommand,
  whatsNewParts,
  withOthers,
  wrap,
  writeHidden,
} from './desk-q-model.mjs';
import {
  profileLines,
  profileOf,
} from './desk-q-profile.mjs';
import {
  admitRun,
  deskEnvLogins,
  deskEnvRun,
  deskEnvSubscription,
  migrationSaid,
  needsYouRun,
  queueRunBg,
  rebuildLevers,
  restartInstalled,
} from './desk-q-run.mjs';
import { serverModel } from './desk-q-server.mjs';
import {
  ENTER_SCREEN,
  LEAVE_SCREEN,
  READING,
  leaveScreen,
  readsKey,
  saveFrame,
  saveReads,
  savedReads,
  viewKey,
} from './desk-q-start.mjs';
import {
  TICKET_FIELDS,
  TICKET_KEYS,
  admitArgs,
  admitEnv,
  fieldBack,
  moveTargetsOf,
  readBack,
  resumeArgs,
  setPair,
} from './desk-q-ticket-acts.mjs';
import { schedulerFresh } from './desk-ui-probes.mjs';
import * as Full from './full-use.mjs';
import {
  checkGoKey,
  goSubscriptions,
} from './go-usage.mjs';
import {
  currentRelease,
  readInstalled,
} from './installed.mjs';
import {
  pageState,
  serveLevers,
} from './levers-refresh.mjs';
import {
  CODES_ON,
  GO,
  KIND_LABEL,
  REVIEWS_ON,
  addWrite,
  defaultLogin,
  dropNewFolder,
  goKeyPath,
  goKeysFolder,
  goModelCommand,
  login as makeLogin,
  multiAccount,
  needsPinMigration,
  nextLoginFolder,
  readSubscriptions,
  signInParts,
  tilde,
} from './logins.mjs';
import { notify } from './notify.mjs';
import {
  findStalls,
  pushStalls,
} from './repo-stall.mjs';
import {
  PROBE_EVERY_MS,
  probe,
} from './usage-probe.mjs';
import {
  detailText,
  markOpened,
  newRows,
  readSeen,
  switchArgs,
  switchResult,
  switchTo,
  withValues,
} from './whats-new.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {
  basename,
  dirname,
} from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

export * from './desk-q-model.mjs';
export { LEAVE_SCREEN };

// ---- the interactive screen --------------------------------------------------------------------

export const REFRESH_MS = 2000;
// Held reads landing within this long of each other bring one reread and draw.
const LANDED_MS = 50;
// How often an open screen keeps the frame it opened on for the next start, besides as it closes.
const FRAME_SAVE_MS = 60 * 1000;
// The most screens an open desk-q keeps for a move back to them, and the views of a place built
// before they are asked for.
const SCREENS_KEPT = 64;
const WARM_VIEWS = new Set(['queue', 'timeline', 'days', 'epics']);
const LOG_LINES = 40;
const MOVE_KEYS = 'shift+↑↓ move · t top · b bottom · + − workers';
// The keys that move between views, places and rows (with no shift, which reorders).
const MOVE_NAMES = new Set(['tab', 'left', 'right', 'up', 'down', 'return', 'enter', 'escape']);
// Off Usage, the keys that change only what a view shows: the Timeline, help, parked dates, the scale,
// details, every repo, and a ticket's folds.
const SHOW_KEYS = new Set(['w', '?', 'c', 'z', 'd', 'a', 'y', 'f']);
const RESOLVE_KEY = 'n resolve';
// The most of an admit's progress lines the message shows at once.
const ADMIT_LINES = 6;
// A row under Needs you on a Queue, a ticket or an item that is not one. Enter resolves it.
const resolvable = (x) => x?.needs === true;
// The question before the supervisor goes off, in the terminal's own text colour with its keys bold.
const confirmLine = (q) => segLine([[`${q}  `, null], ['y', BOLD], [' / ', null], ['n', BOLD]]);
export const askLine = (name) => confirmLine(`Turn off the supervisor for ${name}? Running workers finish.`);
const ESC = '\x1b[';
// OSC 0: the tab and window title, "desk-q" or "desk-q › <repo>", printable text only.
export const titleSeq = (repo) => `\x1b]0;desk-q${repo ? ` › ${printable(String(repo))}` : ''}\x07`;
const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const PARTIAL_MS = 30;
const REVERSE = '7';
const VIEW_KEYS = '←→ or 1–7 view';
export const REORDER_HERE = 'Reorder on the Queue view (press 1). The dates follow.';
// An epic's Queue hides the tickets a move steps past, so the order is set on the repo's.
export const REORDER_IN_REPO = "Reorder on the repo's Queue (esc, then 1). The dates follow.";
export const NO_EPICS_HERE = "An epic has no Epics view: you're already in one.";
export const NO_COSTS_HERE = "An epic has no Costs view: its repo's is esc, then 5.";
export const NO_USAGE_HERE = 'An epic has no Usage view: every login is on esc, then 6.';
export const NO_WHATS_NEW_HERE = "An epic has no What's new view: it is on esc, then 7.";
export const onlyCosts = (name) => `${name} isn't set up in desk here, so it has only Costs.`;

function jiraUrlFor(slug, key) {
  const browse = jiraBrowseOf(slug);
  return browse ? `${browse}${key}` : null;
}

// The release folder this desk-q runs from, so one left open across an install reads as old, a
// reinstall of the same commit into a new folder included. One run from a checkout, outside any
// release folder, has none and never reads as old.
const HERE = dirname(fileURLToPath(import.meta.url));
export const startedRelease = (bin = HERE) => { const dir = releaseDirOf(bin); return dir ? basename(dir) : null; };
// The installed commit (else the installed folder's name) while ~/.claude/desk resolves to another
// release folder than `started`, else null.
export function newerRelease(started) {
  const now = started ? currentRelease() : null;
  return now && now !== started ? (readInstalled()?.commit ?? now) : null;
}
// The account check is rerun this often while Usage is shown, and while a login is being added, this
// often whatever is shown, so a sign-in shows well within a minute.
const CHECK_EVERY_MS = 60_000;
const ADD_CHECK_MS = 10_000;
// The longest name a new Codex or OpenCode Go subscription can be given: the name column's width.
const LABEL_MAX = U_NAME - 1;

// What undoes each code that sets more than a colour; a colour alone is undone by 39, and a dimmed
// colour by 22;39.
const OFF = { [BOLD]: '22', [FAINT]: '22', [REVERSE]: '27', [UNDERLINE]: '24', [YOU_BOLD]: '22;39', [BAND]: '22;27;39', [OPT_ON]: '49', [OPT_BOLD]: '22;49', [OPT_GREY]: '39;49', [OPT_GOOD]: '39;49' };
// Under NO_COLOR, grey is drawn faint, bold magenta bold and the band reversed.
const NO_COLOR_AS = { [GREY]: FAINT, [YOU_BOLD]: BOLD, [BAND]: REVERSE };

// A row cut to `w` columns as `cut` would, `›` in its first column when selected, then each coloured
// run wrapped in its SGR code. Each code is undone on its own (22 or 39), so a selected row's
// background holds across the runs, and its erase to the end of the line (ESC [K, which the
// terminal fills with the current background) carries the tint across the full width.
// NO_COLOR drops the colours and keeps bold, faint, reverse and underline, and selects in reverse video.
// A line with an `href` makes its underlined run an OSC 8 hyperlink to it.
function paint(x, w, selected) {
  const plain = !!process.env.NO_COLOR;
  let segs = (x.segs ?? [[x.line, null]]).map(([s, k]) => [s, k]);
  if (selected) segs[0][0] = `›${segs[0][0].slice(1)}`;
  if (x.line.length > w) segs = cutSegs(segs, w);
  const out = segs.map(([s, k0]) => {
    const k = plain ? NO_COLOR_AS[k0] ?? k0 : k0;
    const run = k && s && !(plain && ![BOLD, FAINT, REVERSE, UNDERLINE].includes(k)) ? `${ESC}${k}m${s}${ESC}${OFF[k] ?? (k.startsWith(`${FAINT};`) ? '22;39' : '39')}m` : s;
    return x.href && k0 === UNDERLINE && s ? `\x1b]8;;${x.href}\x07${run}\x1b]8;;\x07` : run;
  }).join('');
  if (!selected) return out;
  return plain ? `${ESC}7m${out}${ESC}27m` : `${ESC}${SELECT_BG}m${out}${ESC}K${ESC}49m`;
}
// A line already erased to its end in the selection's tint; another erase would clear the tint.
const tinted = (l) => l.endsWith(`${ESC}K${ESC}49m`);
// A screen row a command too wide for the terminal runs on into (draw).
const SPILL = Symbol('spill');

// A row the selection can land on: a heading row has no id.
const pickable = (x) => x?.id != null;
// The next selectable row from `i` in direction `d` (1 or -1), or null with none that way.
function step(rows, i, d) {
  for (let j = i + d; j >= 0 && j < rows.length; j += d) if (pickable(rows[j])) return j;
  return null;
}

// A keys line, each key bold: "↑↓ select · enter open · q quit". One wider than the terminal goes on
// two, "move" (select, open, view, back, scroll) then "act" (the rest), each breaking between keys
// rather than losing the last ones.
const KEY = /^(←→ or 1–7|\+ −|1 2 3|\S+) (.+)$/;
const MOVES_ON = new RegExp(`^(select|choose|open(?! the bill|${Object.values(SUPPLIER_BILL).map((t) => ` ${t}`).join('|')})|view|back|scroll)\\b`);
function keyLines(s, w) {
  const items = s.split(' · ').map((k) => { const m = KEY.exec(k); return m ? [m[1], m[2]] : [k, '']; });
  const text = (list) => list.map(([k, d]) => (d ? `${k} ${d}` : k)).join(' · ');
  const line = (lead, list) => segLine([[lead, DIM], ...list.flatMap(([k, d], i) => [...(i ? [[' · ', null]] : []), [k, BOLD], [d ? ` ${d}` : '', null]])]);
  if (text(items).length <= w) return [line('', items)];
  return [['move  ', items.filter(([, d]) => MOVES_ON.test(d))], ['act   ', items.filter(([, d]) => !MOVES_ON.test(d))]].flatMap(([lead, list]) => {
    const out = [];
    let cur = [];
    for (const it of list) {
      if (cur.length && lead.length + text([...cur, it]).length > w) { out.push(line(out.length ? ' '.repeat(lead.length) : lead, cur)); cur = []; }
      cur.push(it);
    }
    if (cur.length) out.push(line(out.length ? ' '.repeat(lead.length) : lead, cur));
    return out;
  });
}

// The ? screen: every action desk-q takes (desk-q-actions.mjs), grouped by what it acts on, each key bold.
function helpScreen(w) {
  const foot = helpLines(w).map((l) => (l.blank ? '' : l.heading ? segLine([[l.heading, BOLD]])
    : segLine([['  ', null], [l.key.padEnd(KEY_W), BOLD], ['  ', null], [l.does, null]])));
  return { badge: '', head: [dim('Every action desk-q takes, by what it acts on.'), ''], rows: [], foot, keys: '↑↓ scroll · ? or esc close · q quit' };
}

// Labels joined by `sep`, each with the columns it covers (from, up to end), so a click's column
// finds its label.
function spans(parts, sep) {
  let at = 0;
  return parts.map((p, i) => { const from = at + (i ? sep.length : 0); at = from + p.label.length; return { ...p, from, end: at }; });
}

// A Timeline or By day view names its place by repo, or every repo, as the screen does.
// A name's Costs are its repo's place, or with no repo in desk a place of their own.
const placeOf = (v) => (v.kind === 'timeline' || v.kind === 'days'
  ? { place: v.slug ? { kind: 'repo', slug: v.slug } : { kind: 'overview', all: false }, tab: v.kind }
  : v.kind === 'costs' ? { place: v.slug ? { kind: 'repo', slug: v.slug } : v.name ? { kind: 'cost', name: v.name } : { kind: 'overview', all: false }, tab: 'costs' }
    : { place: v, tab: null });

// logins.mjs addWrite, which desk-ui's add uses too.
export { addWrite };

// The full-screen view is a place (every repo, a repo, an epic, a ticket) and, for every place but a
// ticket, a view of it: Queue, Timeline, By day or Epics. Tab, 1–4, w and a click on the tab line change the view
// and keep the place; Enter, Esc and a click on the breadcrumb change the place and keep the view.
// ↑↓ select, : takes a command, q quits, and R, while desk is installed at another release than the one
// it started on, starts it again on that one. Redraws every REFRESH_MS, rereading the queues when their
// files changed (stateStamp) or REREAD_MS has passed, keeping the selection on the same repo or ticket.
export function interactive({
  input = process.stdin, output = process.stdout, start = { kind: 'overview', all: false },
  opener = systemOpener, exit = (c) => process.exit(c), refreshMs = REFRESH_MS, clock = Date.now,
  probeMs = PROBE_EVERY_MS, probeWith = probe, costWith = startRefresh, loginsWith = deskEnvLogins, copier = (text) => systemCopier(text, output),
  addCheckMs = ADD_CHECK_MS, subscriptionWith = deskEnvSubscription, leversWith = rebuildLevers, needsYouWith = needsYouRun, word = null,
  served = null, serverWith = serverModel, serverProbes = schedulerFresh,
  queueWith = queueRunBg, admitWith = admitRun,
  restart = () => restartInstalled(process.argv.slice(2)), goKeyWith = checkGoKey, keysCheck = keysBroken,
  leversServe = opener === systemOpener && process.env.TERM_PROGRAM === 'vscode' ? serveLevers : null,
  holdsReads = false, entered = false, frameKey = null,
} = {}) {
  // `holdsReads`: no draw starts a process; each slow read answers from what it last read and is read
  // again in the background (build-memo.mjs), and the screen is read and drawn again as one lands.
  // `entered`: desk-q-launch.mjs entered the screen already. `frameKey`: the view the screen opened on,
  // whose last frame is kept for the next start (desk-q-start.mjs), with the commands it asked.
  if (holdsReads) holdReads({ landed: () => landedSoon() });
  // What a process this screen starts writes (subscriptions.md, a config row, the machine profile, a
  // usage reading, the Levers page) reaches nothing a build holds: build-memo.mjs drops a file from its
  // index only on a write this process makes, and a reread made while the process ran read the file from
  // before its write. So the callback of every such process is wrapped, here and nowhere else, to read
  // everything again as the process ends (`ended`, rereadAll), before it says what the process did and
  // draws: that draw, and every key after it, builds from the disk as the process left it. desk-env's
  // logins and subscription commands, its machine and repo settings (deskEnvWith), the Levers refresh
  // and the usage probe go through it. needs-you's list writes nothing, and its record rereads for
  // itself (recordAnswer).
  // The fallback chain (chainNow) is read again after any of them too: it reads the subscriptions.
  const ended = (cb) => (...a) => { chainRead = null; rereadAll(); return cb(...a); };
  const endsReread = (run) => (args, cb) => run(args, ended(cb));
  loginsWith = endsReread(loginsWith);
  subscriptionWith = endsReread(subscriptionWith);
  const deskEnvWith = endsReread(deskEnvRun);
  // The release it started on, and the installed one while that differs (withRelease), which R restarts on.
  const started = startedRelease();
  let newer = null;
  // Started on a repo (`desk-q <repo>`, scopeWord), the screen loads only that repo, as run() does,
  // while it shows that repo's own queue, timeline, days, epics or tickets. Anywhere else, and a workers
  // change, read every repo, so the first move there loads every repo (with reads held, on the turn after
  // that move's frame: widen), and so does every reread after.
  // Once loaded, the scope is the repo's slug, which names its standing batch (always listed) whichever
  // named batches come and go. A scoped reread that still fails reads every repo, which says what is gone.
  let scope = word;
  const load = () => {
    if (scope == null) return loadOrRefuse(clock());
    try { return loadOrRefuse(clock(), scope); } catch { scope = null; return loadOrRefuse(clock()); }
  };
  // `lastRead`: the state stamp and the time of the last reread that did not fail, null after one that
  // did. The stamp is taken first, so a write made during the reread brings the next. `avail`, Home's
  // free memory, is sampled with each reread: on macOS a sample runs vm_stat, which an idle tick must not.
  // `listed`: `repos` is a listing of desk-ui's, not read from the files, which a change made on the
  // screen rereads even while the server answers. `filesRead` once the files have been read at all.
  let lastRead = null, avail, listed = false, filesRead = false;
  // `screens`: the screen last built for each place and view (draw), as { screen, crumbs, built };
  // `built` counts the rereads, ticks and changes, so a kept screen built before the last is built again.
  // `reread` from a reload until the next key, so a draw after a change that reread already refreshes nothing.
  // `widening` from a scoped screen's first draw outside its repo's own views, with reads held, until
  // every repo is read (draw, widen).
  const screens = new Map();
  let built = 0, reread = false, widening = false;
  const reload = (stamp = stateStamp()) => {
    built += 1;
    reread = true;
    lastRead = null; filesRead = true;
    const out = load();
    listed = false;
    avail = availableGiB();
    lastRead = { stamp, at: clock() };
    if (scope == null) widening = false;
    return out;
  };
  // `servedAt`: the date of desk-ui's listing (`served`, desk-q-server.mjs) the screen opened on and
  // refreshes from, every repo's; null once it reads the files, which it then does for good.
  let servedAt = scope == null && served ? served.at : null;
  let asking = false;
  let repos = servedAt != null ? served.repos : reload();
  if (servedAt != null) { listed = true; avail = availableGiB(); }
  if (scope != null) scope = repos[0].slug;
  // With reads held, every held answer marked stale and every held file and the queues read again, now:
  // after a write this process did not make (`ended`). A reread that fails leaves `lastRead` null, so
  // the next tick rereads and says why.
  function rereadAll() {
    if (!holdsReads || done) return;
    staleReads();
    try { repos = newBuild(reload); } catch { /* the next tick's reread says why */ }
  }
  // Checked once as it starts: each outside program a key runs that cannot run here, shown in red on Home.
  const broken = opener === systemOpener ? keysCheck() : null;
  // In VS Code, the Levers pages' http origin once serveLevers listens, for the link and v (null till then:
  // no link); elsewhere undefined, and both use the file.
  let leversAt = leversServe ? null : undefined, leversServer = null;
  leversServe?.().then(({ server, origin }) => {
    if (done) { server?.close(); return; }
    leversServer = server;
    leversAt = origin;
    draw();
  }, () => {});
  const inScope = () => view?.slug != null && !['costs', 'usage', 'whatsnew'].includes(tab) && repos.some((x) => x.id === view.slug);
  // Every repo read now, where the screen holds only its own (scope). With reads held, a draw outside
  // the repo's own views reads them on the turn after its frame instead (draw, `widening` until they are
  // read); until then only a change that needs every repo (`always`: a workers change, a command for
  // another repo) reads them here.
  function widen(always = false) {
    if (widening ? !always : (scope == null || (!always && inScope()))) return;
    scope = null;
    repos = reload();
  }
  // On a screen too tall to fit, `scroll` is its first line shown when it has no rows to select,
  // and how far past the selection it shows when it has.
  // `tab`: the view, one of VIEWS, kept across every change of place.
  // `checkin`: tickets waiting on the user are dated as if answered at the next check-in (c).
  // `zoom`: the Timeline's scale, z cycling it; back to auto whenever the place changes.
  // `layout`: where the last draw put the breadcrumb, the tabs and the rows, for a click to find them.
  // `ask`: a change waiting on y or n, shown in place of the keys; nothing else acts until it is answered.
  // `unfold`: what a, y and f show in full on a ticket's page; folded again whenever the place changes.
  // `details`: Home's notes show their raw detail under them (d).
  // `screen`, `crumbs`: what the last build made, which a frame writes without reading anything.
  // `reading`, `held`: an input read is being handled, and the frame it will write when it ends.
  let title = null, view = null, tab = 'queue', sel = 0, selId = null, scroll = null, msg = '', cmd = null, ask = null, screen = null, crumbs = [], done = false, timer = null, probeTimer = null, checkin = false, zoom = 'auto', layout = null;
  let unfold = new Set(), reading = false, held = null, details = false;
  // `help`: the ? screen, every action desk-q takes, is shown over the place until ? or esc closes it;
  // `helpWas`, the selection and scroll under it, put back when it closes.
  let help = false, helpWas = null;
  // `landTimer`: a reread and draw due once held reads land (landedSoon). `home0`, `tab0`: the place and
  // view the screen opened on; `startFrame` the last frame drawn of them; `readsKept` once the reads of
  // a first draw with none out are kept.
  // `frameSavedAt`: when `startFrame` was last kept.
  let landTimer = null, home0 = null, tab0 = null, startFrame = null, readsKept = false, frameSavedAt = 0;
  // Usage's account check: `checked` the last one's logins by checkKey, at `checkedAt`; `checking` while
  // one runs. `saving` while a rule change or removal runs, `saveGen` counting the saves begun, and
  // `recheck` once a check that overlapped a save was dropped; `undo`, what u puts back; `refused`
  // ({ id, text }), why c or r could not use a row the file does not list, which that row shows.
  let checked = null, checkedAt = null, checking = false, saving = false, saveGen = 0, recheck = false, undo = null, refused = null;
  // Adding a subscription: `picking` ({ kind, name }) while its kind and name are chosen, then `adding`
  // (as isAdding describes) until the check finds it signed in, or its OpenCode Go key accepted, or esc
  // stops it, the check rerun by `addTimer`; `goChecking` while a Go key check runs. `selBeforeAdd`, the
  // row selected when a was pressed, is selected again when esc cancels the picking.
  let picking = null, adding = null, addTimer = null, goChecking = false, selBeforeAdd = null;
  // A repo's subscription dropdown, open: { slug, at }, `at` the option ↑↓ is on (null: the ✓ one).
  let drop = null;
  // What a role menu says until the account check has answered: it offers no login it has not seen signed in.
  const CHECKING = 'Checking which subscriptions are signed in…';
  // A Go subscription's model menu, open: { id, n, name, model, sub, at, models, error }, `models` null
  // while OpenCode's list is read (desk-q-model.mjs modelMenu).
  let menu = null, menuId = 0;
  // The fallback order editor o opens on Usage (DS-1724): desk-q-model.mjs orderEditor's { on, items, at }.
  let order = null;
  const CHAIN_EVERY_MS = 5000;
  // A needs-you item being resolved: { word, key, phase, item, action, text, question }. `phase` is
  // loading (its options being read), pick (the options strip), text (a line to type `action`'s text
  // in) or recording; `question` an open question, whose answer line opens first.
  let resolving = null;
  // A ticket action under way: { kind, slug, key, phase, ... }. `kind` is park, set, move or admit while
  // its strip or line is open, then the queue.mjs subcommand running; `phase` pick (a numbered strip of `options`), text (a line to type `text` in, `label` before
  // it) or running (its queue.mjs command). `admitting` ({ head, lines }) while an admit runs, which
  // leaves every other key free.
  let acting = null, admitting = null;
  // While the Levers page rebuilds before it opens.
  let leversBusy = false;
  // What's new's rows, fixed the first time it is shown: `since`, the day it was opened before, and the
  // names listed then. Opening it records today, so the next session lists only what ships after.
  let news = null;
  const stack = [];
  const width = () => Math.max(20, output.columns || 80);
  const height = () => Math.max(5, output.rows || 24);
  // A place's `slug` is its batch row's id: the repo's slug for its standing batch.
  const repoOf = (slug) => repos.find((r) => r.id === slug);
  const hasTabs = () => ['overview', 'repo', 'epic', 'cost', 'supplier'].includes(view.kind);
  const tabOk = (id) => (view.kind === 'cost' || (view.kind === 'supplier' && !view.slug) ? id === 'costs' : view.kind !== 'epic' || !['epics', 'costs', 'usage', 'whatsnew'].includes(id));
  // The supplier screen: Costs on a repo's place or a name's own.
  const bySupplier = () => tab === 'costs' && ['repo', 'cost'].includes(view.kind);
  const costName = () => (view.kind === 'cost' ? view.name : costNameOf(readCosts(costsPath()), repoOf(view.slug)?.slug));
  // A view the new place lacks gives way to its nearest: Costs, Usage and What's new to the Queue, Epics
  // to the Timeline.
  const keepTab = () => { if (!tabOk(tab)) tab = ['costs', 'usage', 'whatsnew'].includes(tab) ? 'queue' : 'timeline'; };
  const epicFacts = () => { const r = repoOf(view.slug); return r?.q ? forecastOf(r, { now: clock(), checkin }) : null; };
  // The parked note is shown while any ticket in view waits on the user, or c is on: a check after merge
  // has no date for c to set, so it never shows the note.
  const badge = (rs) => (checkin || rs.some((r) => ticketWaitsOnYou(countOf(r))) ? parkedBadge(checkin) : '');

  // The breadcrumb's parts, each with the place a click on it goes to; the last is where you are.
  function crumbParts() {
    const r = view.slug ? repoOf(view.slug) : null;
    const parts = [{ label: 'desk-q', to: { kind: 'overview', all: false } }];
    // A repo's Costs sit under home's: "desk-q › costs › voicepa".
    if (bySupplier()) return spans([...parts, { label: 'costs', to: { kind: 'costs' } }, { label: view.kind === 'cost' ? view.name : r?.name ?? view.slug, to: null }], ' › ');
    // A supplier's screen sits under its name's: "desk-q › costs › voicepa › GitHub".
    if (view.kind === 'supplier') {
      return spans([...parts, { label: 'costs', to: { kind: 'costs' } }, { label: view.slug ? r?.name ?? view.slug : view.name, to: { kind: 'costs', name: view.name, slug: view.slug } },
        { label: SUPPLIER_LABEL[view.supplier], to: null }], ' › ');
    }
    if (view.slug) parts.push({ label: r?.name ?? view.slug, to: { kind: 'repo', slug: view.slug } });
    if (view.epic) parts.push({ label: cut(epicShort(epicFacts()?.epics?.[view.epic] ?? { key: view.epic }), 40), to: { kind: 'epic', slug: view.slug, epic: view.epic } });
    if (view.key) parts.push({ label: view.key, to: { kind: 'ticket', slug: view.slug, key: view.key, ...(view.epic ? { epic: view.epic } : {}) } });
    if (view.kind === 'log') parts.push({ label: 'log', to: null });
    if (view.kind === 'overview' && tab === 'costs') parts.push({ label: 'costs', to: null });
    return spans(parts, ' › ');
  }

  // "1 Queue  2 Timeline  3 By day  4 Epics", the view shown in reverse video and one this place
  // lacks dimmed.
  const tabParts = () => spans(VIEWS.map(([id, label], i) => ({ label: `${i + 1} ${label}`, id })), '  ');

  function build() {
    const now = clock();
    const w = width();
    const r = view.slug ? repoOf(view.slug) : null;
    const esc = view.kind === 'overview' ? '' : 'esc back · ';
    const cmdKeys = `: command · ? help · ${esc}q quit`;
    if (help) return helpScreen(w);
    if (view.slug && !r) return { head: ['That repo is no longer set up here.'], rows: [], foot: [], keys: cmdKeys };
    keepTab();
    if (tab === 'usage' && hasTabs()) {
      if (!checking && (checkedAt == null || now - checkedAt >= CHECK_EVERY_MS)) checkSoon();
      const s = usageParts(repos, { now, width: w, checked, adding, picking, drop, menu, refused, selected: selId, fallback: chainNow(now), order: adding || picking ? null : order });
      // While a name is typed every printable key is the name's.
      if (picking) return { badge: '', ...s, keys: picking.kind ? 'type a name · enter add · esc cancel' : '1 2 3 choose a kind · enter add · esc cancel' };
      if (adding?.tool === GO) return { badge: '', ...s, keys: '1 2 3 choose a kind · y copy the path · esc stop adding' };
      if (adding) return { badge: '', ...s, keys: `↑↓ select · ${VIEW_KEYS} · y copy command · esc stop adding · : command · q quit` };
      if (s.menu) return { badge: '', ...s, keys: '↑↓ choose · enter code with this model · esc close · q quit' };
      if (order) return { badge: '', ...s, keys: '↑↓ choose · shift+↑↓ move · space on or off · enter save · esc cancel' };
      // The digits pick while it is open, so only ←→ change view.
      if (s.drop) return { badge: '', ...s, keys: `↑↓ choose · ←→ view · ${pickKeys(s.drop)} pick · enter save · esc close · q quit` };
      const x = s.rows.find((row) => row.id != null && row.id === selId) ?? s.rows.find((row) => row.id != null);
      if (x?.repo) return { badge: '', ...s, keys: `↑↓ select · ${VIEW_KEYS} · enter or c change coding · r change reviewer · o order · a add${undo ? ' · u undo' : ''} · ${cmdKeys}` };
      const copy = x?.fix ? ' · y copy command' : '';
      const model = x?.sub?.tool === GO ? 'm model · ' : Full.keyHint(x?.sub);
      return { badge: '', ...s, keys: `↑↓ select · ${VIEW_KEYS} · ${s.rows.length ? `c use for coding · r use for reviews · ${model}` : ''}o order · a add${s.rows.length ? ` · x remove${copy}` : ''}${undo ? ' · u undo' : ''} · ${cmdKeys}` };
    }
    if (tab === 'whatsnew' && hasTabs()) {
      if (!news) {
        const s = readSeen();
        news = { since: s.opened, names: newRows(s).map((r) => r.name) };
        try { markOpened(); } catch (e) { msg = `Could not record that What's new was opened: ${describeCrash(e)}`; }
      }
      const s = whatsNewParts(withValues(news.names.map((n) => behaviourOf(n)).filter(Boolean)), { width: w, since: news.since, all: withValues(BEHAVIOURS) });
      return { badge: '', ...s, keys: `↑↓ select · ${VIEW_KEYS} · ${s.rows.some(pickable) ? 'o switch on or off · e set a value · enter details · ' : ''}${cmdKeys}` };
    }
    // The Claude usage line is pinned above the keys, not in the header: every repo shown on home,
    // one repo's own, or none for a repo with no batch.
    const claude = (shown) => (shown ? { usage: usageLines(usageOf(repos, now, shown), { now, solid: !process.env.NO_COLOR }) } : {});
    const own = r?.q && !r.error ? [r] : null;
    if (view.kind === 'epic' && !epicIn(r, epicFacts(), view.epic)) return { head: [`${view.epic} has no unfinished tickets in ${r.name}'s queue.`], rows: [], foot: [], keys: cmdKeys };
    // Costs carry the Claude usage line but none of home's batch lines.
    if (bySupplier()) {
      const s = supplierParts(repos, costName(), { now, pinUsage: true, width: w, label: r?.repo, slug: view.kind === 'cost' ? null : view.slug });
      return { badge: '', ...s, ...claude(shownRepos(repos, false)), keys: `↑↓ select · ${s.rows.length ? 'enter open · ' : ''}${VIEW_KEYS} · o open the bill · ${cmdKeys}` };
    }
    if (view.kind === 'supplier') return { badge: '', ...supplierPageParts(repos, view.name, view.supplier, { now, width: w }), ...claude(shownRepos(repos, false)), keys: `${VIEW_KEYS} · o open ${SUPPLIER_BILL[view.supplier]} · ${cmdKeys}` };
    if (tab === 'costs') return { badge: '', ...costsParts(repos, { now, pinUsage: true, width: w }), ...claude(shownRepos(repos, false)), keys: `↑↓ select · enter open · ${VIEW_KEYS} · o open the bill · ${cmdKeys}` };
    if (tab !== 'queue' && hasTabs()) {
      const tl = tab === 'timeline';
      const opts = { now, width: w, checkin, zoom, epic: view.epic ?? null, pinUsage: true };
      const parts = tl ? timelineParts : tab === 'days' ? daysParts : epicsParts;
      const rp = view.kind === 'repo' ? repoPlace(repos, view.slug) : r;
      return { badge: badge(rp ? [rp] : repos), ...parts(repos, view.slug ?? null, opts), ...claude(rp ? (rp.q && !rp.error ? [rp] : null) : shownRepos(repos, false)),
        keys: `↑↓ select · enter open · ${VIEW_KEYS} · ${tl ? 'z scale · ' : ''}c parked dates · ${cmdKeys}` };
    }
    if (view.kind === 'overview') {
      // Home's parked note goes in its notes, not on the tab line, where a 100-column terminal cuts it.
      return { badge: '', ...overviewParts(repos, { all: view.all, now, avail, interactive: true, checkin, width: w, badge: badge(repos), pinUsage: true, hidden: readHidden(now), details, broken, leversAt }), ...claude(shownRepos(repos, view.all)),
        keys: `↑↓ select · enter open · ${VIEW_KEYS} · a ${view.all ? 'hide repos with no batch' : 'all repos'} · c parked dates · s supervisor · v levers · h hide warnings for a day · H show all warnings · d details · ${cmdKeys}` };
    }
    if (view.kind === 'repo') {
      const rp = repoPlace(repos, view.slug);
      const mid = `${VIEW_KEYS} · ${rp.q ? `${MOVE_KEYS} · c parked dates · ` : ''}`;
      return { badge: badge([rp]), ...repoParts(rp, { now, width: w, checkin, pinUsage: true }), ...claude(rp.q && !rp.error ? [rp] : null),
        keys: `↑↓ select · enter open · ${mid}${RESOLVE_KEY} · ${cmdKeys}`, needsKeys: `enter resolve · ↑↓ select · ${mid}${cmdKeys}` };
    }
    if (view.kind === 'epic') return { badge: badge([r]), ...repoParts(r, { now, width: w, checkin, epic: view.epic, pinUsage: true }), ...claude(own),
      keys: `↑↓ select · enter open · ${VIEW_KEYS} · c parked dates · ${RESOLVE_KEY} · ${cmdKeys}`, needsKeys: `enter resolve · ↑↓ select · ${VIEW_KEYS} · c parked dates · ${cmdKeys}` };
    if (!r.q?.tickets?.[view.key]) return { head: [`${view.key} is no longer in ${r.name}'s queue.`], rows: [], foot: [], keys: cmdKeys };
    if (view.kind === 'log') {
      const p = logPath(r, view.key);
      const lines = readFileSync(p, 'utf8').split('\n');
      if (lines.at(-1) === '') lines.pop();
      const last = lines.slice(-LOG_LINES).map(printable);
      const k = shownState(r.q, r.q.tickets[view.key], r.ctx);
      return { head: [segLine([[view.key, BOLD], ['  ', null], [LABEL[k], STATE_SGR[k] ?? null]]), dim(`Last ${last.length} lines of ${p}`), ''], rows: [], foot: last, keys: '↑↓ scroll · esc back · q quit', bottom: true };
    }
    const jira = jiraUrlFor(r.slug, view.key);
    const s = ticketParts(r, view.key, { width: w, jiraUrl: jira, now, checkin, open: unfold });
    const pr = prToOpen(r, view.key, selId);
    const fold = [['a', 'blockers'], ['y', 'why lane'], ['f', 'files']].filter(([k]) => s.can[k]).map(([k, d]) => `${k} ${unfold.has(k) ? `fold ${d}` : d} · `).join('');
    const keys = `${s.rows.some(pickable) ? '↑↓ select a blocker · enter open it · ' : ''}${fold}${MOVE_KEYS} · l log · ${jira ? 'o Jira · ' : ''}${pr ? `g open #${pr.pr} · ` : ''}c parked dates · ${RESOLVE_KEY} · ${cmdKeys}`;
    return { badge: badge([r]), ...s, keys };
  }

  // Builds the screen from the files and reads held since the last refresh, then writes it.
  // One build, joined by the refresh's reread where it made one (build-memo.mjs). A build reads no file
  // a refresh read: each refresh (reload) reads the batches' per-ticket files once and holds them for
  // every build until the next. `fresh`, after anything that may have changed a file and with no
  // refresh since the key, also refreshes on the next turn (refreshSoon), off the key's path, and draws
  // again. `moved`, with reads held, a move to a place and view already built, draws the screen last
  // built there without building, then builds it again once the input is handled where anything was
  // reread since (`built`).
  function draw(fresh = true, moved = false) {
    if (fresh) { built += 1; if (holdsReads && !reread) refreshSoon(); }
    const key = moved && holdsReads ? screenKey() : null;
    const hit = key != null ? screens.get(key) : null;
    if (hit) {
      ({ screen, crumbs } = hit);
      show();
      if (hit.built !== built) setImmediate(() => { if (!done && screenKey() === key) draw(false); });
      return;
    }
    // A screen started on one repo holds only that repo, and this place is outside it (home, Costs,
    // Usage, What's new): nothing held can draw it. With reads held it builds nothing on the key's path:
    // it draws the place's breadcrumb and tabs and that it is reading, as a start with no saved frame
    // does, and every repo is read, and the place built, on the next turn (refreshSoon). The selection
    // the key set is kept for that build. The ? screen needs no repo, so it draws as ever.
    if (holdsReads && !help && (widening || scope != null) && !inScope()) {
      if (!widening) { widening = true; scope = null; refreshSoon(); }
      const was = { sel, selId, scroll };
      screen = readingScreen();
      crumbs = crumbParts();
      show();
      ({ sel, selId, scroll } = was);
      return;
    }
    oneBuild(() => {
      if (done) return;
      try { widen(); } catch (e) { msg = `Could not reread the queues: ${describeCrash(e)}`; }
      try { screen = build(); } catch (e) { screen = { head: [`Could not draw this screen: ${describeCrash(e)}`], rows: [], foot: [], keys: 'esc back · q quit' }; }
      screen = withRelease(screen);
      crumbs = crumbParts();
      keep(screenKey(), screen, crumbs);
      show();
    });
    warm();
  }
  // A refresh on the next turn: every held file read again by the reread (reload), and the screen
  // drawn from it. One at a time. A listing of desk-ui's is kept, as a landing keeps it (landedSoon):
  // only free memory is sampled again, and a change made on the screen has already reread the files.
  let refreshing = false;
  function refreshSoon() {
    if (refreshing) return;
    refreshing = true;
    setImmediate(() => {
      refreshing = false;
      if (done) return;
      oneBuild(() => {
        freshFiles();
        try { if (listed) avail = availableGiB(); else repos = reload(); } catch (e) { msg = `Could not reread the queues: ${describeCrash(e)}`; }
        draw(false);
      });
    });
  }
  // What `widening` draws of a place: that it is reading (desk-q-start.mjs READING), and the keys that
  // need no row.
  const readingScreen = () => ({ badge: '', head: [dim(READING)], rows: [], foot: [],
    keys: `${hasTabs() ? `${VIEW_KEYS} · ` : ''}: command · ? help · ${view.kind === 'overview' ? '' : 'esc back · '}q quit` });
  const keep = (k, s, c) => { if (k == null || !holdsReads) return; if (screens.size >= SCREENS_KEPT) screens.clear(); screens.set(k, { screen: s, crumbs: c, built }); };
  // With reads held, the place's other views of WARM_VIEWS, each built once while the screen waits on
  // nothing, one a turn so a key pressed meanwhile is read between them, and kept, so a change of view
  // draws at once.
  let warming = false;
  function warm() {
    if (!holdsReads || warming || widening || done || !hasTabs() || screenKey() == null) return;
    const id = VIEWS.map(([v]) => v).find((v) => WARM_VIEWS.has(v) && v !== tab && tabOk(v) && !screens.has(screenKey(v)));
    if (!id) return;
    warming = true;
    setImmediate(() => {
      warming = false;
      if (done || widening || !hasTabs() || screenKey() == null || !tabOk(id) || screens.has(screenKey(id))) return;
      const was = tab;
      tab = id;
      try { oneBuild(() => keep(screenKey(), withRelease(build()), crumbParts())); } catch { /* built when it is shown */ } finally { tab = was; }
      warm();
    });
  }
  function show() {
    const t = titleSeq(view.slug ? repoOf(view.slug)?.name ?? view.slug : null);
    if (t !== title) output.write(title = t);
    frame();
  }
  // What a screen's build reads besides the files, as a key to the screens kept in `screens`; null
  // where a build does more than draw (Usage asks for its account check, What's new records it was
  // opened) or something is open over the screen. A ticket's keys name its selected blocker's PR.
  const screenKey = (t = tab) => (help || cmd != null || ask || picking || adding || drop || menu || resolving || (hasTabs() && ['usage', 'whatsnew'].includes(t)) ? null
    : JSON.stringify([view, t, checkin, zoom, details, [...unfold], width(), view.kind === 'ticket' ? selId : null]));
  const redraw = () => draw(false);

  // While desk is installed at another release than this desk-q's, has waited on macOS behind main past MACOS_WAIT_NOTICE_MS,
  // or a timed spawn hold holds new workers, every screen says so: before the head's first blank line, else at its end, each build.
  function withRelease(s) {
    try { newer = newerRelease(started); } catch { newer = null; }
    const wait = [...macosWaitLines({ width: width() }), ...spawnHoldLines({ width: width() })];
    if (!newer && !wait.length) return s;
    const head = [...s.head], at = head.indexOf('');
    head.splice(at < 0 ? head.length : at, 0, ...(newer ? staleReleaseLines(newer, { width: width() }) : []), ...wait);
    return { ...s, head };
  }

  // Writes the screen last built, reading nothing: all a change of selection, window or command line
  // needs. Within one input read only the last frame is written (onData).
  function frame() {
    if (done) return;
    const { rows } = screen;
    if (selId != null) { const i = rows.findIndex((x) => x.id === selId); if (i >= 0) sel = i; }
    sel = Math.max(0, Math.min(sel, rows.length - 1));
    // A heading is never selected: the selection goes on to the row below it, else the one above.
    if (rows[sel] && !pickable(rows[sel])) sel = step(rows, sel, 1) ?? step(rows, sel, -1) ?? sel;
    selId = rows[sel]?.id ?? null;
    const w = width(), h = height();
    const fit = (l) => (typeof l === 'string' ? cut(l, w) : paint(l, w, false));
    // The breadcrumb and the tab line stay at the top while the rest scrolls. A ticket has no tab
    // line, so its parked note follows the breadcrumb. The breadcrumb's last part, where you are, is
    // bold and the parts above it dim.
    const crumbLine = segLine([...crumbs.flatMap((p, i) => [...(i ? [[' › ', DIM]] : []), [p.label, i === crumbs.length - 1 ? BOLD : DIM]]), [' · ', DIM], [hhmm(clock()), null]]);
    const pinned = [];
    if (hasTabs()) {
      const segs = tabParts().flatMap((p, i) => [...(i ? [['  ', null]] : []), [p.label, p.id === tab ? REVERSE : tabOk(p.id) ? null : DIM]]);
      // A parked note too long to follow the tabs goes on its own line below them, so its key is kept.
      const tabsWide = segs.map((s) => s[0]).join('').length;
      const own = screen.badge && tabsWide + 4 + screen.badge.length > w;
      if (screen.badge && !own) segs.push([`    ${screen.badge}`, null]);
      pinned.push(fit(crumbLine), paint({ segs, line: segs.map((s) => s[0]).join('') }, w, false), ...(own ? [fit(screen.badge)] : []));
    } else pinned.push(fit(screen.badge ? segLine([...crumbLine.segs, [`    ${screen.badge}`, null]]) : crumbLine));
    // A command to copy (`whole`) wider than the terminal is not cut: it runs on into the rows below,
    // which the terminal wraps it onto, so a copy takes it whole. Each row it runs on to is a SPILL.
    const lay = (l) => {
      if (!l?.whole || l.line.length <= w) return [fit(l)];
      const n = Math.ceil(l.line.length / w);
      return [{ full: paint(l, Infinity, false), cut: fit(l), n }, ...Array(n - 1).fill(SPILL)];
    };
    const head = [];
    let leversAt = null;
    for (const l of screen.head) { if (l?.link === 'levers') leversAt = 1 + head.length; head.push(...lay(l)); }
    const body = ['', ...head, ...rows.map((x, i) => paint(x, w, i === sel && pickable(x))), ...screen.foot.flatMap(lay)];
    // A message can be longer than the line (a refused raise says what raising the cap takes). The
    // usage lines stay put above it and the keys, a blank line above them.
    // A message's lines are split at `\n`, each wrapped under its own indent.
    const said = String(msg ?? '').split('\n').flatMap((p) => { const lead = /^ */.exec(p)[0]; return wrap(p, w - lead.length).map((l) => lead + l); });
    const status = [...(screen.usage ? ['', ...screen.usage.map(fit)] : []), ...[...said, ...(ask ? [ask.line ?? askLine(ask.name)] : cmd != null ? [`:${cmd}`] : resolveLine(w) ?? actLine(w) ?? keyLines(screen.needsKeys && resolvable(rows[sel]) ? screen.needsKeys : screen.keys, w))].filter(Boolean).map(fit)];
    const room = Math.max(1, h - status.length - pinned.length);
    const first = 1 + head.length;
    let top = 0;
    if (body.length > room) {
      const max = body.length - room;
      const clamp = (n) => Math.max(0, Math.min(max, n));
      if (rows.length) {
        // Centred on the selection; `scroll` is how far ↓ on the last row has read on past it.
        const base = clamp(first + sel - Math.floor(room / 2));
        top = clamp(base + (scroll ?? 0));
        scroll = top - base;
      } else top = scroll = clamp(scroll ?? (screen.bottom ? max : 0));
      // The open order editor is in the head: shown from the top, whichever row is selected.
      if (order && usageTab()) top = 0;
    } else if (rows.length) scroll = 0;
    const shown = body.slice(top, top + room);
    while (shown.length < room) shown.push('');
    // `levers`: the screen line the Levers line is drawn on, null while it is not shown.
    layout = { pinned: pinned.length, top, room, first, rows: rows.length,
      levers: leversAt != null && leversAt >= top && leversAt < top + room ? pinned.length + leversAt - top : null };
    // A whole line is written in full only where every row it runs on to is shown, else cut; a SPILL
    // whose line scrolled off is a blank row.
    const out = [];
    for (let i = 0; i < shown.length; i++) {
      const l = shown[i];
      if (l === SPILL) out.push('');
      else if (typeof l === 'object') {
        const runOn = shown.slice(i + 1, i + l.n);
        const whole = runOn.length === l.n - 1 && runOn.every((s) => s === SPILL);
        out.push(whole ? l.full : l.cut);
        if (whole) i += l.n - 1;
      } else out.push(l);
    }
    const text = `${ESC}H${[...pinned, ...out, ...status].map((l) => (tinted(l) ? l : `${l}${ESC}K`)).join('\r\n')}${ESC}J`;
    if (reading) held = text; else output.write(text);
    // The ? screen leaves view and tab as they were, and is never the frame a start opens on.
    if (frameKey && !help && view === home0 && tab === tab0) startFrame = { text, cols: w, rows: h };
    if (frameKey && holdsReads && !readsKept && !readsOut()) { readsKept = true; saveReads(readsKey(frameKey, !filesRead), askedKeys()); }
    // Kept while the screen is open too, so a start after one that was killed still opens on it.
    if (startFrame && (readsKept || !holdsReads) && Date.now() - frameSavedAt >= FRAME_SAVE_MS) {
      frameSavedAt = Date.now();
      saveFrame(frameKey, startFrame.cols, startFrame.rows, startFrame.text);
    }
  }

  // Held reads have landed: the screen is read and drawn again, once for every landing in LANDED_MS.
  // A listing of desk-ui's holds what the server read, so over one only free memory is sampled again.
  function landedSoon() {
    if (done || landTimer) return;
    landTimer = setTimeout(() => {
      landTimer = null;
      if (done) return;
      oneBuild(() => {
        try { if (listed) avail = availableGiB(); else repos = reload(); } catch (e) { msg = `Could not reread the queues: ${describeCrash(e)}`; }
        draw(false);
      });
    }, LANDED_MS);
  }

  // A new place pushes the one you were on, so Esc comes back to it with its selection; the view
  // stays whatever it is. A Timeline or By day row opening a repo opens that repo's same view, and an
  // Epics row opens its epic's Timeline.
  function go(v) {
    const p = placeOf(v);
    stack.push({ view, sel, selId, tab });
    view = p.place; if (p.tab) tab = p.tab;
    keepTab();
    sel = 0; selId = null; scroll = null; msg = ''; zoom = 'auto'; unfold = new Set(); drop = null; menu = null; order = null;
  }
  // The selection comes back only to the view it was made on: another view's rows are other rows.
  // Up from a repo's Costs, home's Costs select that repo's row.
  function back() {
    const p = stack.pop();
    const name = bySupplier() ? costName() : null;
    if (p) { view = p.view; keepTab(); if (p.tab === tab) ({ sel, selId } = p); else { sel = 0; selId = null; } }
    if (name && view.kind === 'overview' && tab === 'costs') { sel = 0; selId = `cost ${name}`; }
    scroll = null; msg = ''; zoom = 'auto'; unfold = new Set(); drop = null; menu = null; order = null;
  }
  // A place reached directly (the command line, :, the breadcrumb) gets the places above it to Esc to.
  function goPlace(v) {
    const p = placeOf(v);
    if (p.tab) tab = p.tab;
    stack.length = 0;
    const up = (u) => stack.push({ view: u, sel: 0, selId: null, tab });
    const { kind, slug, epic, key } = p.place;
    if (kind !== 'overview') up({ kind: 'overview', all: false });
    if (['epic', 'ticket', 'log'].includes(kind)) up({ kind: 'repo', slug });
    if (epic && kind !== 'epic') up({ kind: 'epic', slug, epic });
    if (kind === 'log') up({ kind: 'ticket', slug, key, ...(epic ? { epic } : {}) });
    view = p.place; sel = 0; selId = null; scroll = null; msg = ''; zoom = 'auto'; unfold = new Set(); drop = null; menu = null; order = null;
    keepTab();
  }
  // A view this place lacks leaves the view as it is and says why. A supplier's screen is Costs: another
  // view is its name's place's.
  function setTab(id) {
    if (!tabOk(id)) { msg = ['cost', 'supplier'].includes(view.kind) ? onlyCosts(view.name) : id === 'costs' ? NO_COSTS_HERE : id === 'usage' ? NO_USAGE_HERE : id === 'whatsnew' ? NO_WHATS_NEW_HERE : NO_EPICS_HERE; return; }
    if (view.kind === 'supplier') { if (id !== 'costs') { back(); setTab(id); } return; }
    tab = id; sel = 0; selId = null; scroll = null; msg = ''; undo = null; refused = null; drop = null; menu = null; order = null;
  }

  // ---- Usage's keys ----
  const usageTab = () => hasTabs() && tab === 'usage';
  // The account check a Usage build found due, started on the turn after that build, never inside it: a
  // build starts no process. `checking` from now, so no build or timer before then asks for another.
  function checkSoon() {
    checking = true;
    setImmediate(() => { if (done) checking = false; else checkLogins(); });
  }
  // A check that overlapped a save read the subscriptions file from before it, so its result is dropped
  // and a fresh check runs once the save is done: now, or when it ends (saveEnded).
  function checkLogins() {
    checking = true;
    const stale = saving, gen = saveGen;
    if (!stale) recheck = false;
    loginsWith(['check', '--json'], (r) => {
      checking = false;
      if (stale || gen !== saveGen) {
        if (saving) recheck = true;
        else if (!done) checkLogins();
        return;
      }
      checkedAt = clock();
      try { checked = new Map(JSON.parse(r.out).logins.map((l) => [checkKey(l.tool, l.configDir), l])); } catch { checked = null; }
      if (checked && msg === CHECKING) msg = '';
      if (!done && adding && adding.tool !== GO) addChecked();
      if (!done) settleAccounts();
      if (!done && usageTab()) draw();
    });
  }
  // After a check, an old file is migrated to account pins, and then each signed-in folder no account is
  // pinned to yet is pinned, unused, as desk-env logins migrate and pin do. Each is tried once a
  // session, so one that fails is not retried on every check; the check after it shows the result. A
  // session that has added a login migrates nothing: the folder it added is the add flow's.
  const tried = new Set();
  function settleAccounts() {
    if (saving || !checked) return;
    let subs;
    try { subs = readSubscriptions(subscriptionsPath()); } catch { return; }
    if (subs.errors.length) return;
    const pin = [...checked.values()].find((l) => l.tool === 'claude' && l.pinnable && !tried.has(`pin ${l.name}`));
    const args = needsPinMigration(subs) ? (tried.has('migrate') ? null : ['migrate']) : pin ? ['pin', 'claude', pin.name] : null;
    if (!args) return;
    tried.add(args[0] === 'migrate' ? 'migrate' : `pin ${pin.name}`);
    saveStarted();
    loginsWith(args, (r) => {
      forgetLogins();
      // A migration (or a pin that moved ~/.claude to Removed) shows what it printed in the terminal.
      const said = migrationSaid(r);
      if (said.length) msg = said.join('\n');
      saveEnded(true);
    });
  }
  const saveStarted = () => { saving = true; saveGen++; };
  // A save is done: a check dropped for overlapping it runs now, as does one the caller wants (`again`).
  function saveEnded(again = false) {
    saving = false;
    if ((again || recheck) && !done && !checking) checkLogins();
  }

  // ---- adding a login ----
  // The next folder for a login of `tool`, its row waiting on standby and the check rerun until it is
  // signed in. A Codex login's folder is made now, holding its label; a Claude one is made by its sign-in.
  // With no Claude account pinned and ~/.claude signed in, the first folder is for ~/.claude's account
  // and the next one for the new account.
  function startAdding(tool, name = null) {
    const subs = readSubscriptions(subscriptionsPath());
    const email = tool === 'claude' && !multiAccount(subs) ? accountOf(defaultLogin('claude')).email?.toLowerCase() ?? null : null;
    let f;
    try { f = addingFolder(tool, subs, { label: name, count: email ? 0 : undefined }); } catch (e) { msg = `Could not make the new login's folder: ${describeCrash(e)}`; return; }
    const folder = (x) => makeLogin({ tool, name: x.name, folder: x.dir, rule: 'standby', source: 'found' });
    adding = { tool, login: folder(f), label: name };
    if (email) adding.first = { email, next: folder(nextLoginFolder(tool, { ...subs, logins: [...subs.logins, adding.login] }, 0)) };
    tried.add('migrate');
    selId = 'adding';
    msg = `esc cancels adding ${addingName(adding)}.`;
    clearInterval(addTimer);
    addTimer = setInterval(() => { if (!done && adding && !checking && !saving) checkLogins(); }, addCheckMs);
    if (!checking) checkLogins();
  }
  const stopAdding = () => { clearInterval(addTimer); addTimer = null; adding = null; };
  // The check found the folder being added. The first add's folder for the current account is pinned to
  // whatever it signed in to. Otherwise, signed in, it is listed unused (addWrite: one the file already
  // lists, as a Claude folder settleAccounts pinned, is left as it is);
  // signed in to an account already listed, it keeps waiting and the panel says so. Anything else waits
  // for the next check, as does a save while another is running.
  function addChecked() {
    const a = adding;
    const c = checked?.get(checkKey(a.tool, a.login.configDir));
    if (a.first) {
      if (!saving && c?.liveEmail && ['signed in', 'not set up'].includes(c.state)) pinFirst(a, c.liveEmail.toLowerCase());
      return;
    }
    const taken = sameAccountAs(c) ? c.liveEmail?.toLowerCase() ?? null : null;
    if (taken !== (a.taken ?? null)) adding = { ...a, taken };
    if (c?.state === 'signed in') {
      const write = addWrite(a.tool, a.login.name, c);
      if (write && saving) return;
      stopAdding();
      selId = `login ${checkKey(a.tool, a.login.configDir)}`;
      const said = `${c.email ?? a.label ?? 'The new account'} is added, unused. Press ${a.tool === 'codex' ? 'r on it to use it for reviews' : 'c on it to use it for coding'}.`;
      if (!write) msg = said;
      else saveLogin(write, said, null);
    }
  }
  // The current account's folder is signed in: pinning it starts multi-account mode, ~/.claude going to
  // the Removed table, and the folder takes over as the default where ~/.claude was it (logins.mjs
  // pinLogin). Then the add waits for the new account.
  function pinFirst(a, email) {
    saveStarted();
    msg = 'Saving…';
    const fail = (r) => { stopAdding(); msg = notSaved(r); saveEnded(); if (!done) draw(); };
    const next = (r) => {
      forgetLogins();
      adding = { tool: a.tool, login: a.first.next, label: null };
      selId = 'adding';
      // The pin moved ~/.claude to Removed: what that migration printed comes first.
      msg = [...migrationSaid(r), `${email} signs in for desk through ${a.login.folder}. esc stops adding the new account.`].join('\n');
      saveEnded(true);
      if (!done) draw();
    };
    loginsWith(['pin', 'claude', a.login.name], (r) => (r.code !== 0 ? fail(r) : next(r)));
  }
  // esc while waiting: the row goes, and so does the folder desk made for it while it holds only its
  // label. A folder the sign-in began is removed from the rules instead, so it is not found again.
  // An OpenCode Go subscription being added is written only once its key is accepted, so esc writes
  // nothing; a key file saved meanwhile stays on disk, and the line says so.
  function stopWaiting() {
    if (saving) { msg = 'Still saving the last change.'; return; }
    const a = adding;
    stopAdding();
    selId = null;
    const name = addingName(a);
    if (a.tool === GO) { msg = `Cancelled: ${name} is not added.${existsSync(a.login.dir) ? ` Its key file ${a.login.folder} is left on disk.` : ''}`; return; }
    if (!existsSync(a.login.dir) || dropNewFolder(a.login.dir)) { msg = `Cancelled: ${name} is not added.`; return; }
    saveLogin(['remove', a.tool, a.login.name], `Cancelled: ${name} is not added. Its folder ${a.login.folder} is left as it is.`, null);
  }
  // a: a new row, its kind and name chosen under the table (pickKey).
  function addKey() {
    if (adding) { msg = `Still waiting for ${addingName(adding)}${adding.tool === GO ? '\'s key' : ' to be signed in'}: esc cancels adding it.`; return; }
    if (saving) { msg = 'Still saving the last change.'; return; }
    picking = { kind: null, name: '' };
    selBeforeAdd = selId;
    selId = 'adding';
    msg = '';
  }
  // A kind picked: Claude starts at once, as it names itself by its email; Codex and OpenCode Go take a
  // name first. While an OpenCode Go key is awaited, 1 or 2 drops it for that kind, but not while it saves.
  function chooseKind(kind, name = '') {
    if (adding?.tool === GO) {
      if (kind === GO) return;
      if (saving) { msg = 'Still saving the last change.'; return; }
      stopAdding();
    }
    if (kind === 'claude') { picking = null; return startAdding('claude'); }
    if (name) { picking = null; return kind === GO ? startGo(name) : startAdding('codex', name); }
    picking = { kind, name: '' };
    msg = '';
  }
  // The keys while the kind and name are chosen: 1 2 3 pick the kind until one is picked, enter adds,
  // esc cancels, and anything else printable is the name's, a name's leading digit included.
  function pickKey(str, key) {
    const p = picking;
    if (key.name === 'escape') { picking = null; selId = selBeforeAdd; msg = ''; return draw(); }
    if (/^[123]$/.test(str ?? '') && !p.kind) { chooseKind(ADD_KINDS[Number(str) - 1]); return draw(); }
    if (key.name === 'return' || key.name === 'enter') {
      const name = p.name.trim();
      if (!p.kind) msg = 'Press 1, 2 or 3 to choose its kind first, or esc to cancel.';
      else if (!name) msg = 'Type a name first, or esc to cancel.';
      else if (p.kind === GO && goNameRefusal(name)) msg = goNameRefusal(name);
      else chooseKind(p.kind, name);
      return draw();
    }
    if (key.name === 'backspace') picking = { ...p, name: p.name.slice(0, -1) };
    else if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ' && p.name.length < LABEL_MAX) picking = { ...p, name: p.name + str };
    return draw();
  }
  // OpenCode Go subscription `name`: its row waits while its key file is checked with OpenCode now and
  // every addCheckMs; desk-env subscription add writes it once OpenCode accepts the key. The keys' folder
  // is made here, open to you only, so the path step 2 gives can be saved to on a first add.
  function startGo(name) {
    const dir = goKeyPath(name);
    try { mkdirSync(goKeysFolder(), { recursive: true, mode: 0o700 }); } catch { /* the check says what it finds */ }
    adding = { tool: GO, login: { tool: GO, name, dir, folder: tilde(dir) }, label: name, n: nextNumber(), key: null, keyWhy: null, checkedAt: null, exists: false };
    selId = 'adding';
    msg = '';
    clearInterval(addTimer);
    addTimer = setInterval(() => { if (!done && adding?.tool === GO && !goChecking && !saving) checkGoAdd(); }, addCheckMs);
    checkGoAdd();
  }
  function checkGoAdd() {
    const a = adding;
    goChecking = true;
    Promise.resolve().then(() => goKeyWith(a.login)).catch((e) => ({ state: 'error', why: describeCrash(e) })).then((c) => {
      goChecking = false;
      if (done || adding?.tool !== GO || adding.login.dir !== a.login.dir) return;
      // Kept, so the row it is saved as shows the windows OpenCode's answer gave at once.
      goChecks.set(a.login.dir, c);
      adding = { ...adding, key: c.state, keyWhy: c.why ?? null, checkedAt: clock(), exists: existsSync(a.login.dir) };
      if (c.state === 'accepted' && !saving) saveGo(adding);
      if (usageTab()) draw();
    });
  }
  // On each probe tick, every saved OpenCode Go subscription's key is checked again (checkGoKeys), so its
  // row shows OpenCode's windows as they are now. One still running skips the tick.
  let goUsageChecking = false;
  function goUsageCheck() {
    if (goUsageChecking) return;
    let subs = [];
    try { subs = goSubscriptions(); } catch { return; }
    if (!subs.length) return;
    goUsageChecking = true;
    checkGoKeys(subs, goKeyWith).finally(() => { goUsageChecking = false; if (!done && usageTab()) draw(); });
  }
  function saveGo(a) {
    saveStarted();
    msg = 'Saving…';
    subscriptionWith(['add', GO, a.label], (r) => {
      if (adding?.tool === GO && adding.login.dir === a.login.dir) stopAdding();
      if (r.code === 0) {
        selId = `sub ${GO} ${a.login.dir}`;
        // The number desk-env gave it ("#5 opencode-go work-kimi: added…"): another add or removal during
        // the wait moves it off the one the panel showed.
        const n = /^#(\d+) /m.exec(r.out ?? '')?.[1] ?? null;
        msg = `${a.label} is added, unused for coding and reviews.${CODES_ON.includes(GO) ? ` To code with it, give it a benched model (${goModelCommand(n)}), then press c on it.` : ''}`;
      } else msg = notSaved(r);
      saveEnded();
      if (!done) draw();
    });
  }
  // desk-env's reason for refusing a write: the last line it printed, without its command's prefix.
  const whyNot = (r) => (r.err || r.out || '').trim().split('\n').filter(Boolean).at(-1)?.replace(/^(logins|desk-env subscription set): /, '') ?? `desk-env exited ${r.code}`;
  const notSaved = (r) => `Not saved: ${whyNot(r)}`;
  // A desk-env write `args` through `run` (deskEnvWith unless named): Saving… until it ends, then the
  // footer says `said(r)` of its result.
  function saveWith(args, said, run = deskEnvWith) {
    saveStarted();
    msg = 'Saving…';
    run(args, (r) => { msg = said(r); saveEnded(); if (!done) draw(); });
  }
  // A login made the default, given a rule or removed, then the footer says what changed (`said`,
  // `\n` between its lines) and u puts back `then`: { args, said }, the desk-env logins command that
  // undoes it and what the footer says once it has.
  // `run` is the desk-env command it goes through, logins unless named; an undo names its own.
  function saveLogin(args, said, then, run = loginsWith) {
    saveWith(args, (r) => { if (r.code !== 0) return notSaved(r); undo = then; refused = null; return said; }, run);
  }
  // enter, c or r on a repo row, or a click on its CODES ON or REVIEWED BY cell: that role's menu opens under it.
  function openDrop(x, role = 'coding') {
    if (saving) { msg = 'Still saving the last change.'; return; }
    drop = { slug: x.repo.slug, role, at: null, pick: null };
    msg = checked ? '' : CHECKING;
  }
  // An option picked from the open role menu (`d`, the screen's): the repo's coding or reviews pin written
  // by subscription number, u putting back what it was. The option already ✓ closes the menu and writes
  // nothing; "Add a subscription…" starts adding one instead.
  function pickOption(d, i) {
    const o = d.options[i];
    if (!o) return;
    drop = null;
    msg = '';
    if (o.add) return addKey();
    if (o.current) return;
    const coding = d.role === 'coding';
    // A number another terminal has since given to another subscription is not written to.
    if (o.sub && !stillNumbered(o.sub)) { msg = `The subscriptions changed since this screen was drawn, so ${o.label.replace(/^Pin to /, '')} was not chosen. Look again, then choose it.`; return; }
    // A pin no number names, or desk-env would refuse now, can't be written again, so it can't be undone.
    const lost = d.pin == null;
    const undoes = lost ? `No undo: ${d.was ?? 'its old pin'} ${d.why}.` : 'u undoes.';
    const then = coding ? 'New workers start there from its next pass; its running workers stay where they are.'
      : 'New reviews start there from its next pass; reviews already running stay where they are.';
    const who = `${d.name}${coding ? '' : "'s reviewer"}`;
    const to = o.value === 'default' ? `follows the default${d.def ? `, ${d.def}` : ''}` : `is pinned to ${o.label.replace(/^Pin to /, '')}`;
    const said = `✓ ${who} ${to}. ${undoes}\n  ${then}`;
    const back = lost ? null : { args: ['set', d.slug, d.role, d.pin], run: subscriptionWith, check: d.wasSub ? () => stillNumbered(d.wasSub) : null,
      said: `${who} ${d.pin === 'default' ? 'follows the default again' : `is pinned to ${d.was ?? `#${d.pin}`} again`}.` };
    saveLogin(['set', d.slug, d.role, o.value], said, back, subscriptionWith);
  }
  // The keys while a dropdown is open: 1-N pick, ↑↓ move, enter saves, esc closes, q quits, and a change
  // of view closes it. -> true when the key was the dropdown's.
  function dropKey(str, key) {
    const d = screen?.drop;
    if (!d) { drop = null; return false; }
    if (/^[1-9]$/.test(str ?? '')) { if (Number(str) <= d.options.length) pickOption(d, Number(str) - 1); return true; }
    // enter before any move keeps the ✓ choice, as picking it does.
    return listKey(str, key, { from: d.at ?? d.mark, count: d.options.length, move: (at) => { drop = { ...drop, at, pick: d.options[at]?.value ?? null }; },
      choose: () => { if (d.at == null) drop = null; else pickOption(d, d.at); }, close: () => { drop = null; } });
  }
  // The keys an open list of options shares (the dropdown, the model menu): ↑↓ `move` from option `from`
  // of `count`, enter chooses, esc closes, and ←→, tab, q and R (while it restarts) close it and go on
  // to do what they do. -> true when the key was the list's.
  function listKey(str, key, { from, count, move, choose, close }) {
    if (key.name === 'up' || key.name === 'down') { if (count) move(Math.max(0, Math.min(count - 1, from + (key.name === 'up' ? -1 : 1)))); return true; }
    if (key.name === 'return' || key.name === 'enter') { choose(); return true; }
    if (key.name === 'escape') { close(); return true; }
    if (['left', 'right', 'tab'].includes(key.name) || str === 'q' || (str === 'R' && newer)) { close(); return false; }
    return true;
  }
  // c or r: the selected subscription becomes the coding or reviews default at once (desk-env subscription
  // default), the old one unused. The repos that follow the default move with it from their next worker;
  // the old default's running workers finish there. A kind desk can't do that work on yet, a subscription
  // desk won't use, or the default itself is refused with why, and nothing is written. A found folder the
  // file does not list is listed first (registerThenUse), and a refusal there is said on its row too.
  function useFor(role, x) {
    const s = x.sub, coding = role === 'coding';
    const Role = coding ? 'Coding' : 'Reviews';
    refused = null;
    if (coding ? s.codes : s.reviews) { msg = `${Role} already ${coding ? 'uses' : 'use'} ${s.name}.`; return; }
    if (!(coding ? CODES_ON : REVIEWS_ON).includes(s.tool)) { msg = `${s.name} can't be chosen for ${role}: desk can't ${coding ? 'code' : 'review'} on ${KIND_LABEL[s.tool]} yet.`; return; }
    if (s.no && s.n == null) { refuse(role, x, 'desk won\'t use it until it is signed in again', x.fix ? ' y copies the command that signs it in.' : ''); return; }
    if (s.no) { msg = `${s.name} can't be chosen for ${role}: desk won't use it until it is signed in again.${x.fix ? ' y copies the command that signs it in.' : ''}`; return; }
    const was = screen?.defaults?.[role] ?? null;
    // A count desk does not keep (a Codex row's workers) is left out rather than read as 0. A row's count
    // is of its coding workers, so reviews name none: a Claude reviewer's would read as reviews.
    const counts = !coding ? [] : [s.running != null ? `${s.running} worker${s.running === 1 ? '' : 's'} started on it` : null,
      was?.running != null ? `${was.running} ${was.running === 1 ? 'is' : 'are'} finishing on ${was.name}` : null].filter(Boolean);
    const said = `✓ ${Role} now ${coding ? 'uses' : 'use'} ${s.name}.${counts.length ? ` ${counts.join('; ')}.` : ''} u undoes.`;
    // A number another terminal has since given to another subscription is not written to.
    if (s.n != null && !stillNumbered(s)) { msg = `The subscriptions changed since this screen was drawn, so ${s.name} was not chosen. Look again, then press ${coding ? 'c' : 'r'}.`; return; }
    // The undo goes by number too, so desk-env still refuses an old default since turned off or signed
    // out, and checks first that the number is still the old default's.
    const back = was && { args: was.n != null ? ['default', role, String(was.n)] : ['default', was.tool, was.login.name], run: was.n != null ? subscriptionWith : loginsWith,
      check: was.n != null ? () => stillNumbered(was) : null, said: `${Role} ${coding ? 'uses' : 'use'} ${was.name} again.` };
    if (s.n != null) saveLogin(['default', role, String(s.n)], said, back, subscriptionWith);
    else registerThenUse(role, x, said, back);
  }
  // c or r on a found folder the file does not list: it has no number yet, so it is listed unused first
  // (desk-env logins set), then made the role's default by the number that gives it. A listing refused
  // writes nothing else, and the row says why.
  function registerThenUse(role, x, said, back) {
    const s = x.sub;
    saveStarted();
    msg = 'Saving…';
    const end = () => { saveEnded(true); if (!done) draw(); };
    loginsWith(['set', s.tool, s.login.name, 'unused'], (r) => {
      forgetLogins();
      if (r.code !== 0) { refuse(role, x, whyNot(r)); end(); return; }
      const n = numberOf(s.tool, s.login.dir);
      if (n == null) { refuse(role, x, 'it is listed now, unused, but the subscriptions file gives it no number', ' Look again, then press it again.'); end(); return; }
      subscriptionWith(['default', role, String(n)], (d) => {
        if (d.code === 0) { undo = back; msg = said; }
        else refuse(role, x, whyNot(d), ' It is listed now, unused.');
        end();
      });
    });
  }
  // Why c or r could not use row `x`, on its line and in the footer (`more` after the footer's reason).
  function refuse(role, x, reason, more = '') {
    const why = reason.replace(/\.$/, '');
    refused = { id: x.id, text: `can't use for ${role}: ${why}` };
    msg = `Can't use ${x.sub.name} for ${role}: ${why}.${more}`;
  }
  // m: a Go row's model menu opens under it, listing the models OpenCode offers its account (desk-env
  // subscription models), read in the background. Any other kind takes no model, and says so.
  function openModels(x) {
    const s = x.sub;
    if (s.tool !== GO) { msg = `Only OpenCode Go subscriptions take a model. ${s.name} is a ${KIND_LABEL[s.tool]} subscription.`; return; }
    if (saving) { msg = 'Still saving the last change.'; return; }
    if (s.n == null) return;
    const id = ++menuId;
    menu = { id, n: s.n, name: s.name, model: s.model, sub: s, at: null, models: null, error: false };
    msg = '';
    subscriptionWith(['models', String(s.n), '--json'], (r) => {
      if (done || menu?.id !== id) return;
      let models = null;
      try { if (r.code === 0) models = JSON.parse(r.out).models; } catch { /* read as unreadable below */ }
      menu = Array.isArray(models) ? { ...menu, models } : { ...menu, error: true };
      draw();
    });
  }
  // A model menu option chosen (`m`, the screen's): a benched model becomes the subscription's (desk-env
  // subscription model), u putting the old one back; one not benched changes nothing and the menu stays
  // open; Bench a model… shows the bench run; the ✓ one closes the menu.
  function chooseModel(m, i) {
    const o = m.options[i];
    if (!o) return;
    if (o.bench) { menu = null; msg = `To bench a model, run ${benchCommand()}. Once it has a result, choose it here with m.`; return; }
    if (o.current) { menu = null; msg = ''; return; }
    if (!o.benched) { msg = `${o.label} is not benched, so desk won't run it on tickets. Bench it first: ${benchCommand(o.model)}`; return; }
    menu = null;
    if (!stillNumbered(m.sub)) { msg = `The subscriptions changed since this screen was drawn, so ${m.name}'s model was not changed. Look again, then press m.`; return; }
    const old = m.model ? goShort(m.model) : null;
    const said = `✓ ${m.name} now codes with ${o.label}. Running workers finish on ${old ?? 'the model they started with'}; new workers use ${o.label}.${old ? ' u undoes.' : ''}`;
    const back = old ? { args: ['model', String(m.n), m.model], run: subscriptionWith, check: () => stillNumbered(m.sub), said: `${m.name} codes with ${old} again.` } : null;
    saveLogin(['model', String(m.n), o.model], said, back, subscriptionWith);
  }
  // The keys while the model menu is open: ↑↓ move, enter chooses, esc closes, q quits, and a change of
  // view closes it. -> true when the key was the menu's.
  // The vendor fallback as the pass reads it (fallback-chain.mjs), with the pass's newest fallback state
  // over every batch's state folder, or null where it cannot be read. Read again at most every few
  // seconds, as each key draws Usage again, and at once after o saves.
  let chainRead = null;
  function chainNow(now) {
    if (chainRead && now - chainRead.at < CHAIN_EVERY_MS && now >= chainRead.at) return chainRead.chain;
    let chain = null;
    try { rereadChangedMachineProfile(); } catch { /* read as last read */ }
    try { chain = fallbackChain({ state: newestFallbackState(withOthers(repos).flatMap((x) => (x.batches ?? [x]).map((b) => b.stateDir))), now }); } catch { /* unreadable: no chain line */ }
    chainRead = { at: now, chain };
    return chain;
  }
  // o on Usage: the order editor opens on the chain as it stands.
  function openOrder() {
    if (saving) { msg = 'Still saving the last change.'; return; }
    drop = null; menu = null; msg = '';
    chainRead = null;
    const chain = chainNow(clock());
    if (!chain) { msg = 'The fallback setting could not be read, so it cannot be changed here. desk-env subscription fallback says why.'; return; }
    order = orderEditor(chain);
    order.from = orderSaved(order);
  }
  // The fallback rows written as desk-env subscription fallback writes them (desk-env.mjs
  // setVendorFallback): `args` [{ on, order }], answered as a desk-env run is.
  const fallbackWith = endsReread((args, cb) => {
    let r;
    chainRead = null;
    try { r = setVendorFallback(args[0]); } catch (e) { r = { refused: describeCrash(e) }; }
    cb(r.refused ? { code: 1, err: r.refused.replace(/^desk-env subscription fallback: /, '') } : { code: 0 });
  });
  const fallbackSaid = ({ on, order: o }) => (!on ? 'Fallback is off. When Claude is full, its repos wait for the reset.'
    : !o.length ? 'Fallback is on, but no vendor is in use. When Claude is full, its repos wait for the reset.'
      : `When Claude is full, new coding work now goes to ${o.map((v) => ({ go: 'OpenCode Go', codex: 'Codex' })[v]).join(', then ')}, then waits.`);
  // A key while the editor is open: true where it was the editor's. ←→, tab and q close it and go on to
  // do what they do anywhere, as the other Usage menus' do (listKey).
  function orderInput(str, key) {
    if (['left', 'right', 'tab'].includes(key.name) || str === 'q' || (str === 'R' && newer)) { order = null; msg = ''; return false; }
    const k = orderKey(order, str, key);
    if (k === 'close') { order = null; msg = ''; return true; }
    if (k !== 'save') return true;
    const next = orderSaved(order), from = order.from;
    order = null;
    // Compared with, and undone to, the setting as it stands now, read afresh: another terminal or the
    // Desk app may have changed it while the editor was open.
    chainRead = null;
    const now = chainNow(clock());
    if (!now) { msg = 'Not saved: the fallback setting could not be read. desk-env subscription fallback says why.'; return true; }
    const was = orderSaved(orderEditor(now));
    // A value desk could not read is written again as read, so enter clears the warning.
    // Untouched, it writes nothing, so a change made elsewhere while it was open stands.
    const same = (a, b) => a.on === b.on && a.order.join() === b.order.join();
    if (!now.problem && (same(next, from) || same(next, was))) { msg = 'Nothing changed.'; return true; }
    saveLogin([next], `✓ ${fallbackSaid(next)} u undoes.`, { args: [was], said: `✓ Back as it was. ${fallbackSaid(was)}`, run: fallbackWith }, fallbackWith);
    return true;
  }
  function menuKey(str, key) {
    const m = screen?.menu;
    if (!m) { menu = null; return false; }
    return listKey(str, key, { from: m.at, count: m.options.length, move: (at) => { menu = { ...menu, at }; },
      choose: () => chooseModel(m, m.at), close: () => { menu = null; msg = ''; } });
  }
  // x: the login removed from this computer's subscriptions once y confirms it, unless it is the default or
  // a repo runs on it. An OpenCode Go subscription goes by its number (desk-env subscription remove), which
  // refuses one that holds a role and keeps its key file.
  function removeKey(x) {
    const name = x.sub?.name ?? loginLabel(x.login);
    if (x.sub?.tool === GO) {
      if (x.sub.n == null) return;
    } else {
      const l = x.login, label = loginLabel(l);
      if (x.use?.isDefault) { msg = `${label} is the ${l.tool === 'codex' ? 'reviews' : 'coding'} default. Choose another for ${l.tool === 'codex' ? 'reviews with r' : 'coding with c'} first.`; return; }
      const on = x.use?.pinned ?? [];
      if (on.length) { msg = `${label} runs ${andList(on)}. Move ${andList(on)} to another subscription first.`; return; }
    }
    msg = '';
    ask = { line: confirmLine(`Remove ${name} from this computer's subscriptions?`), run: () => removeNow(x) };
  }
  function removeNow(x) {
    if (saving) { msg = 'Still saving the last change.'; return; }
    if (x.sub?.tool === GO) {
      if (!stillNumbered(x.sub)) { msg = `The subscriptions changed since this screen was drawn, so ${x.sub.name} was not removed. Look again, then press x.`; return; }
      const kept = existsSync(x.sub.login.dir) ? ` Its key file ${x.sub.login.folder} is kept on disk.` : '';
      saveLogin(['remove', String(x.sub.n)], `${x.sub.name} is removed from this computer's subscriptions.${kept}`, null, subscriptionWith);
      return;
    }
    const l = x.login, label = loginLabel(l);
    const back = l.rule ? { args: ['set', l.tool, l.name, l.rule === 'off' ? 'off' : 'unused'], said: `${label} is back, ${l.rule === 'off' ? 'off' : 'unused'}.` } : null;
    saveLogin(['remove', l.tool, l.name], `${label} is removed from the rules for this computer. Its folder and sign-in are left as they are.${back ? ' u undoes.' : ''}`, back);
  }
  function usageKey(k, x) {
    if (saving) { msg = 'Still saving the last change.'; return; }
    if (k === 'u') {
      if (!undo) { msg = 'Nothing to undo.'; return; }
      if (undo.check && !undo.check()) { undo = null; msg = 'The subscriptions changed since, so there is nothing to undo here. Choose again with c or r.'; return; }
      return saveLogin(undo.args, undo.said, null, undo.run);
    }
    if (k === 'y' && adding?.tool === GO) {
      const path = adding.login.folder;
      try { copier(path); msg = `Copied the path ${path}. Save the key there on its own, or esc to cancel adding ${adding.label}.`; }
      catch (e) { msg = `Could not copy the path (${describeCrash(e)}). Save the key in ${path}.`; }
      return;
    }
    if (k === 'y' && adding) {
      const { shell } = signInParts(adding.login);
      try { copier(shell); msg = `Copied. Paste it in a new terminal tab, or esc to cancel adding ${addingName(adding)}.`; }
      catch (e) { msg = `Could not copy the command (${describeCrash(e)}). Run it in another terminal: ${shell}`; }
      return;
    }
    if (!x?.login) return;
    const l = x.login, label = loginLabel(l);
    if (k === 'y') {
      if (!x.fix) { msg = `${label} is signed in, so there is no sign-in command to copy.`; return; }
      const { shell, then } = signInParts(l);
      try { copier(shell); msg = `Copied the sign-in command: ${shell}. Run it in another terminal${then ? `, then ${then}` : ''}.`; }
      catch (e) { msg = `Could not copy the sign-in command (${describeCrash(e)}). Run it in another terminal: ${shell}`; }
      return;
    }
    if (k === 'c' || k === 'r') useFor(k === 'c' ? 'coding' : 'reviews', x);
    if (k === 'f') ((c) => (c.msg ? (msg = c.msg) : saveWith(Full.setArgs(c), (r) => Full.saved(c, r, notSaved))))(Full.keyCall(x.sub));
    if (k === 'x') removeKey(x);
  }

  // ---- What's new's keys ----
  const newsTab = () => hasTabs() && tab === 'whatsnew';
  // o: the selected setting switched on or off, on its own row in the machine profile by desk-env machine
  // set, on a repo's row under it in that repo's config by desk-env repo set, each keeping the previous
  // copy; then read back from the file and marked seen (whats-new.mjs switchResult).
  function switchKey(x) {
    const r = x?.setting;
    if (!r) return;
    if (saving) { msg = 'Still saving the last change.'; return; }
    const slug = x.repo?.slug ?? null;
    const want = switchTo(r, x.repo);
    saveWith(switchArgs(r.name, want, slug), (res) => { try { return switchResult(r.name, want, res, { slug }).said; } catch (e) { return `Not turned ${want}: ${describeCrash(e)}`; } });
  }
  // e: the command that sets the selected setting, typed after : for the person to finish with its value:
  // on a repo's row under the setting, or on a repo's screen, a repo setting's row in that repo's config,
  // else this computer's machine profile.
  function editLine(x) {
    const r = x?.setting;
    if (!r) return null;
    const name = !r.configRow ? null : x.repo ? repoOf(x.repo.slug)?.repo ?? x.repo.repo : view.kind === 'repo' ? repoOf(view.slug)?.repo : null;
    return name ? `${name} set ${r.name} ` : `machine set ${r.name}=`;
  }
  // k on a check after merge: the claim command, typed after : for the person to add the session or person.
  function claimLine(x) {
    if (!x?.item?.startsWith('follow:')) { msg = 'Select a check after merge first: k claims it for a session or a person.'; return null; }
    return `${x.word} claim ${x.item} `;
  }
  const startCmd = (line) => { cmd = line; msg = ''; return frame(); };

  // ---- resolving a needs-you item ----
  // n reads the selected item's options from needs-you.mjs list --json, then opens the options strip,
  // or for an open question the answer line first; tab switches between the two. The choice is recorded
  // by needs-you.mjs record, and the queues are reread so the screen shows what it did.
  const resolveOpen = () => ['pick', 'text'].includes(resolving?.phase);
  // `orOpen`, from enter on a Needs you ticket row, is where it goes instead when the item has no options.
  function resolveKey(rows, orOpen = null) {
    const x = view.kind === 'ticket' ? null : rows[sel];
    const key = view.kind === 'ticket' ? view.key : x?.item ?? x?.id;
    if (!key) { msg = 'Select a row under Needs you first.'; return; }
    startResolve({ word: x?.word ?? repoOf(x?.open?.slug ?? view.slug)?.word, key, orOpen });
  }
  const resolvesHere = () => ['repo', 'epic'].includes(view.kind) && tab === 'queue';
  // `pick` and `text` come from a resolve typed after :, which records without opening the strip
  // unless the option needs text it was not given.
  function startResolve({ word, key, pick = null, text = '', orOpen = null }) {
    if (!word && orOpen) return go(orOpen);
    if (resolving) { msg = resolving.phase === 'recording' ? 'Still recording the last answer.' : `Still reading ${resolving.key}'s options.`; return; }
    if (!word) { msg = `${key} is in no batch desk-q can name, so it has nothing to resolve here.`; return; }
    resolving = { word, key, phase: 'loading' };
    msg = `Reading ${key}'s options…`;
    needsYouWith(['list', '--json', '--no-settle', word], (res) => {
      if (done) return;
      try {
        const list = needsList(word, res);
        if (pick != null) {
          const p = resolvePlan(list, { word, key, pick, text });
          if (!p.needsText) return recordAnswer(p.args);
          resolving = { word, key, phase: 'text', item: p.item, action: p.action, text: '', question: false };
          msg = `${p.item.key}: ${p.item.question}`;
          return draw();
        }
        const item = itemFor(list, key, word);
        if (!item) {
          resolving = null;
          if (orOpen) { go(orOpen); return draw(); }
          msg = `${key} is not on the needs-you list, so it has no options to pick. One put off with not-now still takes :resolve ${word} ${key} drop.`;
          return draw();
        }
        const free = freeTextAction(item);
        resolving = { word, key, item, phase: free ? 'text' : 'pick', action: free, text: '', question: !!free };
        msg = `${item.key}: ${item.question}`;
      } catch (e) { resolving = null; msg = e instanceof Usage ? e.message : describeCrash(e); }
      draw();
    });
  }
  function recordAnswer(args) {
    resolving = { ...resolving, phase: 'recording' };
    msg = 'Recording…';
    needsYouWith(args, (res) => {
      resolving = null;
      if (done) return;
      msg = recordSaid(res);
      staleReads();
      try { repos = newBuild(reload); } catch (e) { msg = `${msg}\nCould not reread the queues: ${describeCrash(e)}`; }
      draw();
    });
    frame();
  }
  // The keys while the strip or the answer line is open: digits pick, enter records, esc cancels. An
  // empty answer line takes a digit naming an option as that pick; once it holds text, digits are typed.
  function resolveInput(str, key) {
    const s = resolving;
    if (key.name === 'escape') { resolving = null; msg = ''; return; }
    if (key.name === 'tab') {
      if (s.question) resolving = s.phase === 'pick' ? { ...s, phase: 'text', action: freeTextAction(s.item), text: '' } : { ...s, phase: 'pick' };
      return;
    }
    const a = /^[1-9]$/.test(str ?? '') ? s.item.actions[Number(str) - 1]?.action : null;
    if (s.phase === 'pick' || (a && s.question && !s.text)) {
      if (!a) return;
      // An option's own text line is named for it; only the question's free-text option is its answer line.
      if (takesText(a)) resolving = { ...s, phase: 'text', action: a, text: '', question: s.question && a === freeTextAction(s.item) };
      else recordAnswer(recordArgs(s.item.batch, s.item.key, a));
      return;
    }
    if (key.name === 'return' || key.name === 'enter') {
      if (needsText(s.action) && !s.text.trim()) { msg = `${s.item.key}: ${s.item.question}\nType the ${s.question ? 'answer' : 'text'} first, or esc to cancel.`; return; }
      recordAnswer(recordArgs(s.item.batch, s.item.key, s.action, s.text));
      return;
    }
    if (key.name === 'backspace') resolving = { ...s, text: s.text.slice(0, -1) };
    else if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') resolving = { ...s, text: s.text + str };
  }
  // The strip or the answer line, in place of the keys, or null while neither is open. A line typed past
  // the width shows its end.
  function resolveLine(w) {
    const s = resolving;
    if (s?.phase === 'pick') {
      const opts = s.item.actions.flatMap((a, i) => [...(i ? [[' · ', null]] : []), [String(i + 1), BOLD], [` ${a.action}${a.recommended ? ' (recommended)' : ''}`, null]]);
      // Each option on a line of its own above the strip, saying what it does.
      const says = s.item.actions.filter((a) => a.why ?? a.note).map((a) => segLine([[`  ${s.item.actions.indexOf(a) + 1} ${a.action}: `, BOLD], [a.why ?? a.note, null]]));
      return [...says, segLine([[`${s.item.key}: `, BOLD], ...opts, [`  ${s.question ? 'tab answer · ' : ''}esc cancel`, DIM]])];
    }
    if (s?.phase !== 'text') return null;
    const label = `${s.question ? 'answer' : verbOf(s.action)}: `, hint = `  enter record · ${s.question ? 'tab options · ' : ''}esc cancel`;
    const room = Math.max(10, w - label.length - hint.length - 1);
    const typed = s.text.length >= room ? `…${s.text.slice(-(room - 1))}` : s.text;
    return [segLine([[label, BOLD], [`${typed}_`, null], [hint, DIM]])];
  }

  // ---- acting on a ticket ----
  // r requeues, p parks (with the question typed), u resumes (a capacity hold released, a park requeued),
  // x drops and m moves to another batch of the repo (each confirmed first), e sets a field; i on a repo's
  // Queue admits tickets. Each runs desk's own command, then the queues are reread and the ticket read back.
  const actOpen = () => ['pick', 'text'].includes(acting?.phase);
  const actsHere = () => resolvesHere() || view.kind === 'ticket';
  // The selected ticket, as a move takes it: on a Queue the ticket row selected, on a ticket's screen that
  // ticket. -> { r, key, t }, or null with the message saying why.
  function selectedTicket(rows) {
    const r = repoOf(view.kind === 'ticket' ? view.slug : rows[sel]?.open?.slug ?? view.slug);
    const key = view.kind === 'ticket' ? view.key : rows[sel]?.item ? null : rows[sel]?.id;
    const t = key ? r?.q?.tickets?.[key] : null;
    if (!t) { msg = 'Select a ticket row first.'; return null; }
    return { r, key, t };
  }
  function ticketKey(str, rows) {
    if (acting) { msg = `Still running ${acting.kind} on ${acting.key}.`; return; }
    const s = selectedTicket(rows);
    if (!s) return;
    const { r, key, t } = s;
    msg = '';
    if (str === 'r') runTicket(r, ['requeue', key], key);
    else if (str === 'u') { try { runTicket(r, resumeArgs(t), key); } catch (e) { msg = e.message; } }
    else if (str === 'p') acting = { kind: 'park', slug: r.id, key, phase: 'text', label: `${key}'s question: `, text: '' };
    else if (str === 'e') acting = { kind: 'set', slug: r.id, key, phase: 'pick', options: TICKET_FIELDS.map((f) => ({ label: f, value: f })) };
    else if (str === 'x') ask = { line: confirmLine(`Drop ${key} from ${r.name}?`), run: () => runTicket(r, ['drop', key], key) };
    else if (str === 'm') {
      const ts = moveTargetsOf(repos, r);
      if (!ts.length) msg = `No other batch is running in ${r.repo}, so ${key} has nowhere to move.`;
      else acting = { kind: 'move', slug: r.id, key, phase: 'pick', options: ts.map((x) => ({ label: x.label, value: x })) };
    }
  }
  // queue.mjs `args` on batch `r` for ticket `key`, in the background, in the repo's checkout as
  // needs-you runs it. Once it ends the queues are reread and the message says what it printed, then
  // `after(said)`: by default the ticket read back in `slug`.
  function runTicket(r, args, key, { slug = r.id, after = (said) => readBack(repos, slug, key, said) } = {}) {
    let at;
    try { at = checkoutOf(r, `${args[0]} ${key}`); } catch (e) { acting = null; msg = e instanceof Usage ? e.message : describeCrash(e); return; }
    acting = { kind: args[0], key, phase: 'running' };
    msg = `${args[0]} ${key}…`;
    queueWith(r, args, at, (res) => {
      acting = null;
      if (done) return;
      const said = [res.out, res.err].map((x) => String(x ?? '').trim().replace(/^queue: /, '')).filter(Boolean).join('\n');
      staleReads();
      try { repos = newBuild(reload); } catch (e) { msg = `${said}\nCould not reread the queues: ${describeCrash(e)}`; return draw(); }
      msg = res.code === 0 ? after(said) : said || `queue.mjs ${args[0]} exited ${res.code} and said nothing.`;
      draw();
    });
    frame();
  }
  // A move, once confirmed: queue.mjs transfer. On the ticket's own screen, that screen follows the
  // ticket to its new batch.
  function moveTo(r, key, dest) {
    runTicket(r, ['transfer', key, dest.to], key, { slug: dest.id, after: (said) => {
      if (view.kind === 'ticket' && view.key === key && repoOf(dest.id)?.q?.tickets?.[key]) view = { ...view, slug: dest.id };
      return readBack(repos, dest.id, key, said);
    } });
  }
  function startAdmit() {
    if (admitting) { msg = `Still admitting into ${admitting.name}.`; return; }
    if (acting) { msg = `Still running ${acting.kind} on ${acting.key}.`; return; }
    const r = repoOf(view.slug);
    if (!r) return;
    acting = { kind: 'admit', slug: r.id, key: r.name, phase: 'text', label: 'admit: ', text: '', front: false };
    msg = '';
  }
  // intake.mjs admit in the background: each line it prints shows as it comes, the last ADMIT_LINES of
  // them, and once it ends the queues are reread.
  function runAdmit(r, args) {
    const checkout = checkoutOf(r, 'admit tickets');
    const at = { ...checkout, env: admitEnv(r, checkout) };
    acting = null;
    const head = `Admitting ${args.slice(1).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--into').join(' ')} into ${r.name}${args.includes('--front') ? ', to the front' : ''}…`;
    admitting = { name: r.name, head, lines: [] };
    msg = head;
    admitWith(args, at, (line) => {
      if (done || !admitting) return;
      admitting.lines.push(printable(line));
      msg = [head, ...admitting.lines.slice(-ADMIT_LINES)].join('\n');
      draw();
    }, (res) => {
      const lines = admitting?.lines ?? [];
      admitting = null;
      if (done) return;
      staleReads();
      try { repos = newBuild(reload); } catch { /* the next tick rereads */ }
      const err = String(res.err ?? '').trim();
      msg = [`${res.code === 0 ? 'Admitted' : `intake.mjs admit exited ${res.code}`}: ${r.name}`, ...lines.slice(-ADMIT_LINES), ...(err ? [printable(err)] : [])].join('\n');
      draw();
    });
  }
  // The keys while a strip or line is open: digits pick, enter runs, esc cancels; on admit's line tab
  // turns "to the front" on and off.
  function actInput(str, key) {
    const a = acting;
    if (key.name === 'escape') { acting = null; msg = ''; return; }
    if (a.phase === 'pick') {
      const o = /^[1-9]$/.test(str ?? '') ? a.options[Number(str) - 1] : null;
      if (!o) return;
      if (a.kind === 'set') { acting = { ...a, phase: 'text', label: 'set ', text: `${o.value}=` }; return; }
      acting = null;
      const r = repoOf(a.slug);
      if (r) ask = { line: confirmLine(`Move ${a.key} from ${r.name} to ${o.value.label}?`), run: () => moveTo(r, a.key, o.value) };
      return;
    }
    if (a.kind === 'admit' && key.name === 'tab') { acting = { ...a, front: !a.front }; return; }
    if (key.name === 'return' || key.name === 'enter') return submitAct(a);
    if (key.name === 'backspace') acting = { ...a, text: a.text.slice(0, -1) };
    else if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') acting = { ...a, text: a.text + str };
  }
  // Enter on a line: a refusal leaves the line open to fix.
  function submitAct(a) {
    const r = repoOf(a.slug);
    if (!r) { acting = null; msg = 'That batch is no longer listed here.'; return; }
    try {
      if (a.kind === 'park') {
        if (!a.text.trim()) { msg = `Type the question ${a.key} waits on first, or esc to cancel.`; return; }
        runTicket(r, ['park', a.key, a.text.trim()], a.key);
      } else if (a.kind === 'set') {
        const pair = setPair(a.text);
        runTicket(r, ['set', a.key, pair], a.key, { after: (said) => [said, fieldBack(repos, a.slug, a.key, pair.slice(0, pair.indexOf('=')))].filter(Boolean).join('\n') });
      } else if (a.kind === 'admit') runAdmit(r, admitArgs(a.text, r, a.front));
    } catch (e) { msg = e instanceof Usage ? e.message : describeCrash(e); }
  }
  // The strip or the line, in place of the keys, or null while neither is open.
  function actLine(w) {
    const a = acting;
    if (a?.phase === 'pick') {
      const opts = a.options.flatMap((o, i) => [...(i ? [[' · ', null]] : []), [String(i + 1), BOLD], [` ${o.label}`, null]]);
      return [segLine([[`${a.key}: ${a.kind === 'set' ? 'set which field? ' : 'move to '}`, BOLD], ...opts, ['  esc cancel', DIM]])];
    }
    if (a?.phase !== 'text') return null;
    const hint = `  enter ${a.kind === 'admit' ? 'admit' : a.kind} · ${a.kind === 'admit' ? `tab to the front: ${a.front ? 'on' : 'off'} · ` : ''}esc cancel`;
    const room = Math.max(10, w - a.label.length - hint.length - 1);
    const typed = a.text.length >= room ? `…${a.text.slice(-(room - 1))}` : a.text;
    return [segLine([[a.label, BOLD], [`${typed}_`, null], [hint, DIM]])];
  }

  // A left click on the breadcrumb goes to that place, on the tab line to that view, on home's Levers
  // line opens the Levers page as v does, on a row selects and opens it. The wheel moves the selection as the arrows do.
  function onMouse(b, x, y) {
    if (done || !layout || cmd != null || picking || ask || resolveOpen() || actOpen()) return;
    if (b === 64 || b === 65) return onKey(undefined, { name: b === 64 ? 'up' : 'down' });
    // A click leaves the open order editor alone; the wheel moves its choice, as ↑↓ do.
    if (help || order) return;
    if ((b & ~(4 | 8 | 16)) !== 0) return;
    const col = x - 1, line = y - 1;
    const hit = (parts) => parts.find((p) => col >= p.from && col < p.end);
    if (line === 0) {
      const parts = crumbParts(), p = hit(parts);
      if (!p || p === parts.at(-1) || !p.to) return;
      goPlace(p.to);
    } else if (line === 1 && hasTabs()) {
      const p = hit(tabParts());
      if (!p) return;
      setTab(p.id);
    } else if (line === layout.levers) {
      drop = null; menu = null; order = null;
      openLevers();
    } else {
      const i = line - layout.pinned + layout.top - layout.first;
      if (line < layout.pinned || line >= layout.pinned + layout.room || i < 0 || i >= layout.rows) return;
      // With a dropdown open, a click on an option picks it and one anywhere else closes it.
      if (drop && screen.drop && screen.rows[i]?.opt != null && col >= DROP_IN && col < DROP_IN + DROP_W + 2) { pickOption(screen.drop, screen.rows[i].opt); return draw(); }
      if (drop) drop = null;
      // With the model menu open, a click on a model chooses it as enter does, and one anywhere else closes it.
      if (menu && screen.menu && screen.rows[i]?.mopt != null) { chooseModel(screen.menu, screen.rows[i].mopt); return draw(); }
      menu = null;
      if (!pickable(screen.rows[i])) return draw();
      sel = i; selId = screen.rows[i]?.id ?? null;
      const o = screen.rows[i]?.open;
      if (resolvesHere() && resolvable(screen.rows[i])) resolveKey(screen.rows, o);
      else if (o) go(o);
      else if (usageTab() && screen.rows[i].repo && !adding && col >= DROP_IN && col < DROP_IN + 2 * R_ROLE) openDrop(screen.rows[i], col < DROP_IN + R_ROLE ? 'coding' : 'reviews');
    }
    draw(false, true);
  }

  // Mouse reports are taken out of the input before readline reads it for keys, which would
  // otherwise split one into stray keypresses. A read ending in what may be the start of one (ESC,
  // ESC [, ESC [ < …) waits for the next read; with none within PARTIAL_MS it goes on to readline
  // as keys, so a lone Esc still arrives, as Esc at once rather than after readline's own wait for
  // the rest of a sequence. However many events one read holds, it writes one frame.
  const keys = new PassThrough();
  let partial = '', flush = null;
  function oneFrame(fn) {
    reading = true;
    try { fn(); } finally {
      reading = false;
      if (held != null && !done) output.write(held);
      held = null;
    }
  }
  function onData(chunk) {
    clearTimeout(flush);
    let s = partial + String(chunk);
    const cutAt = s.search(/\x1b(\[(<[\d;]*)?)?$/);
    partial = cutAt >= 0 ? s.slice(cutAt) : '';
    if (cutAt >= 0) s = s.slice(0, cutAt);
    const clicks = [];
    s = s.replace(MOUSE, (_, b, x, y, m) => { if (m === 'M') clicks.push([Number(b), Number(x), Number(y)]); return ''; });
    oneFrame(() => {
      if (s) keys.write(s);
      for (const c of clicks) onMouse(...c);
    });
    if (partial) {
      flush = setTimeout(() => {
        const p = partial;
        partial = '';
        if (done) return;
        if (p === '\x1b') oneFrame(() => onKey(undefined, { sequence: p, name: 'escape', ctrl: false, meta: false, shift: false }));
        else keys.write(p);
      }, PARTIAL_MS);
    }
  }

  // Leaves the screen, then `then` (exit, or restart on the installed release) with the code.
  function finish(code, then = exit) {
    if (done) return;
    done = true;
    clearInterval(timer);
    clearInterval(probeTimer);
    clearInterval(addTimer);
    clearTimeout(flush);
    leversServer?.close();
    clearTimeout(landTimer);
    if (startFrame) saveFrame(frameKey, startFrame.cols, startFrame.rows, startFrame.text);
    if (holdsReads) releaseReads();
    input.removeListener('data', onData);
    keys.removeListener('keypress', onKey);
    output.removeListener?.('resize', redraw);
    if (input.isTTY) input.setRawMode(false);
    input.pause?.();
    output.write(LEAVE_SCREEN);
    then(code);
  }

  // Opens the Levers page, rebuilding it first (leversWith, in the background) when it is due; the
  // message says what happened. desk-q stays open.
  function openLevers() {
    const p = pageState({ now: clock() });
    if (!leversDue(p)) { msg = openLeversPage(p, opener, undefined, leversAt); return; }
    if (leversBusy) { msg = 'Still updating Levers…'; return; }
    leversBusy = true;
    msg = 'Updating Levers…';
    leversWith(ended(() => {
      leversBusy = false;
      if (done) return;
      msg = openLeversPage(pageState({ now: clock() }), opener, p.builtAt, leversAt);
      draw();
    }));
  }

  // A change, then the queues reread so the screen shows it; the message stays until the next view.
  function act(v) {
    try { widen(v.kind === 'workers'); msg = unheld(() => apply(repos, v)); } catch (e) { msg = e instanceof Usage ? e.message : describeCrash(e); }
    staleReads();
    try { repos = newBuild(reload); } catch (e) { msg = `${msg} Could not reread the queues: ${describeCrash(e)}`; }
  }

  function runCommand(line) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    try {
      checkFlags(words);
      // A command for another repo, or for every repo, reads every repo.
      const w = scopeWord(words);
      const here = () => { try { return resolveRepo(repos, w) != null; } catch { return false; } };
      if ((scope != null || widening) && (w == null || !here())) widen(true);
      const v = target(repos, words);
      if (v.kind === 'supervisor' || LOCAL_KINDS.includes(v.kind)) act(v);
      else if (v.kind === 'levers') openLevers();
      else if (v.kind === 'parks') msg = `Parks by cause prints as text: run desk-q ${words.join(' ')} in a shell.`;
      else if (v.kind === 'resolve') startResolve(v);
      else if (isWrite(v)) {
        // A change typed anywhere lands on that repo's Queue, with the moved ticket selected.
        if (!(view.kind === 'repo' && view.slug === v.slug && tab === 'queue')) { goPlace({ kind: 'repo', slug: v.slug }); tab = 'queue'; }
        if (v.key) selId = v.key;
        act(v);
      } else if (v.kind === 'overview' && view.kind === 'overview') { view = { ...view, all: v.all }; msg = ''; } else goPlace(v);
    } catch (e) { msg = e instanceof Usage ? e.message : describeCrash(e); }
  }

  function onKey(str, key = {}) {
    if (done) return;
    reread = false;
    if (key.ctrl && key.name === 'c') return finish(130);
    const rows = screen?.rows ?? [];
    if (cmd != null) {
      if (key.name === 'return' || key.name === 'enter') { const line = cmd; cmd = null; runCommand(line); return draw(); }
      if (key.name === 'escape') cmd = null;
      else if (key.name === 'backspace') cmd = cmd.slice(0, -1);
      else if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') cmd += str;
      return frame();
    }
    // The ? screen takes only its own keys: ↑↓ scroll it, ? or esc close it, q quits.
    if (help) {
      if (str === '?' || key.name === 'escape') { help = false; ({ sel, selId, scroll } = helpWas); msg = ''; }
      else if (str === 'q') return finish(0);
      else if (key.name === 'up' || key.name === 'down') { scroll = (scroll ?? 0) + (key.name === 'up' ? -1 : 1); return frame(); }
      else return;
      return draw(false, true);
    }
    if (picking && usageTab()) return pickKey(str, key);
    if (adding?.tool === GO && usageTab() && /^[123]$/.test(str ?? '')) { chooseKind(ADD_KINDS[Number(str) - 1], adding.label); return draw(); }
    if (resolveOpen()) { resolveInput(str, key); return frame(); }
    if (actOpen()) { actInput(str, key); return frame(); }
    if (ask) {
      if (str === 'y') { const a = ask; ask = null; if (a.run) a.run(); else act(a.v); }
      else if (str === 'n' || key.name === 'escape') { ask = null; msg = ''; }
      else return;
      return draw();
    }
    if (drop && usageTab() && dropKey(str, key)) return draw();
    if (menu && usageTab() && menuKey(str, key)) return draw();
    if (order && usageTab() && orderInput(str, key)) return draw();
    // On a repo's Queue the selected ticket moves within its own batch; on a ticket's screen, that
    // ticket. On a Timeline or By day nothing moves: the order is set on the Queue, and the dates follow.
    const queueView = (view.kind === 'repo' && tab === 'queue') || view.kind === 'ticket';
    const batchSlug = view.kind === 'repo' ? rows[sel]?.open?.slug ?? view.slug : view.slug;
    const moveVerb = key.shift && key.name === 'up' ? 'up' : key.shift && key.name === 'down' ? 'down' : str === 't' ? 'top' : str === 'b' ? 'bottom' : null;
    const viewNo = VIEWS.findIndex((_, i) => str === String(i + 1));
    // A move between views, places and rows, or a key that only changes what the view shows, changes
    // no file, so its screen builds from the held files, or is the one last built there.
    const moves = !moveVerb && (MOVE_NAMES.has(key.name) || viewNo >= 0 || (!usageTab() && SHOW_KEYS.has(str)));
    if (hasTabs() && key.name === 'tab') {
      const ok = VIEWS.filter(([id]) => tabOk(id));
      const i = ok.findIndex(([id]) => id === tab);
      setTab(ok[(i + (key.shift ? -1 : 1) + ok.length) % ok.length][0]);
    } else if (hasTabs() && (key.name === 'left' || key.name === 'right')) {
      // ← and → follow the tab bar and stop at its ends; Tab wraps.
      const ok = VIEWS.filter(([id]) => tabOk(id));
      const next = ok[ok.findIndex(([id]) => id === tab) + (key.name === 'left' ? -1 : 1)];
      if (next) setTab(next[0]);
    } else if (hasTabs() && viewNo >= 0) setTab(VIEWS[viewNo][0]);
    else if (hasTabs() && str === 'w') setTab('timeline');
    else if (view.kind === 'epic' && moveVerb) msg = REORDER_IN_REPO;
    else if (hasTabs() && tab !== 'queue' && moveVerb) msg = REORDER_HERE;
    else if (queueView && moveVerb) {
      // A Needs you row that is not a ticket (a step, an ask, a check after merge) has no place to move.
      const k = view.kind === 'ticket' ? view.key : rows[sel]?.item ? null : rows[sel]?.id;
      if (k && repoOf(batchSlug)?.q) act({ kind: 'move', slug: batchSlug, key: k, verb: moveVerb });
    } else if (queueView && (str === '+' || str === '-')) {
      const r = repoOf(batchSlug);
      if (r?.q) act({ kind: 'workers', slug: r.id, n: String(r.workers + (str === '+' ? 1 : -1)) });
      else msg = `${r?.name ?? view.slug} has no batch yet.`;
    } else if (key.name === 'up' || key.name === 'down') {
      const was = selId;
      if (!rows.length) scroll = (scroll ?? 0) + (key.name === 'up' ? -1 : 1);
      else if (key.name === 'up' && scroll > 0) scroll -= 1;
      else if (key.name === 'down' && step(rows, sel, 1) == null) scroll = (scroll ?? 0) + 1;
      else { sel = step(rows, sel, key.name === 'up' ? -1 : 1) ?? sel; selId = rows[sel]?.id ?? null; }
      // A ticket's keys name the PR of its selected blocker, and Usage's whether the selected login has a
      // sign-in command to copy, so a new selection there is a new screen: on a ticket one kept by its
      // selected blocker (screenKey), so a blocker seen before draws at once.
      return (view.kind === 'ticket' || usageTab()) && selId !== was ? draw(false, view.kind === 'ticket') : frame();
    } else if (usageTab() && (['x', 'u', 'y'].includes(str) || ((['c', 'r'].includes(str) || (str === 'f' && !adding)) && rows[sel]?.sub))) usageKey(str, rows[sel]);
    else if (usageTab() && str === 'm' && rows[sel]?.sub && !adding) openModels(rows[sel]);
    else if (usageTab() && str === 'a') addKey(rows[sel]);
    else if (usageTab() && str === 'o' && !adding && !picking) openOrder();
    else if (usageTab() && (key.name === 'return' || key.name === 'enter' || str === 'c' || str === 'r') && rows[sel]?.repo && !adding) openDrop(rows[sel], str === 'r' ? 'reviews' : 'coding');
    else if (newsTab() && str === 'o') switchKey(rows[sel]);
    else if (newsTab() && str === 'e') { const c = editLine(rows[sel]); if (c) return startCmd(c); }
    else if (str === 'k' && resolvesHere()) { const c = claimLine(rows[sel]); if (c) return startCmd(c); }
    else if (str === 's' && view.kind === 'repo' && tab === 'queue') act({ kind: 'supervisor', slug: repoOf(view.slug)?.slug ?? view.slug, op: 'install' });
    else if (newsTab() && (key.name === 'return' || key.name === 'enter')) { if (rows[sel]?.setting) msg = detailText(rows[sel].setting); }
    else if ((key.name === 'return' || key.name === 'enter') && resolvesHere() && resolvable(rows[sel])) resolveKey(rows, rows[sel].open);
    else if (key.name === 'return' || key.name === 'enter') { const o = rows[sel]?.open; if (o) go(o); }
    else if (str === 'n' && (resolvesHere() || view.kind === 'ticket')) resolveKey(rows);
    else if (actsHere() && TICKET_KEYS.has(str)) ticketKey(str, rows);
    else if (str === 'i' && view.kind === 'repo' && tab === 'queue') startAdmit();
    else if (key.name === 'escape' && adding && usageTab()) stopWaiting();
    else if (key.name === 'escape') back();
    else if (str === 'q') return finish(0);
    // R, not r, restarts: r is Usage's reviews key, and a restart is rare and announced by its banner.
    else if (str === 'R' && newer) return finish(0, () => restart());
    else if (str === ':') { cmd = ''; msg = ''; return frame(); }
    else if (str === '?') { helpWas = { sel, selId, scroll }; help = true; scroll = 0; msg = ''; }
    else if (str === 'a' && view.kind === 'overview' && tab === 'queue') view = { ...view, all: !view.all };
    else if (['a', 'y', 'f'].includes(str) && view.kind === 'ticket' && screen?.can?.[str]) { if (!unfold.delete(str)) unfold.add(str); msg = ''; }
    else if (str === 's' && view.kind === 'overview' && tab === 'queue') {
      // Turning off asks first; turning on does not. The supervisor is the repo's: its standing batch's row.
      const r = repoOf(repoOf(rows[sel]?.id)?.slug);
      if (!r) return;
      const v = { kind: 'supervisor', slug: r.slug };
      let state = null;
      if (noSupervisor()) msg = noSupervisor();
      else { try { ({ state } = unheld(() => supervisorState(r))); } catch (e) { msg = e instanceof Usage ? e.message : describeCrash(e); } }
      if (state === 'loaded') { ask = { name: r.repo, v: { ...v, op: 'off' } }; msg = ''; }
      else if (state) act({ ...v, op: 'on' });
    }
    else if (str === 'v' && view.kind === 'overview' && tab === 'queue') openLevers();
    else if ((str === 'h' || str === 'H') && view.kind === 'overview' && tab === 'queue') {
      // h hides the ▲ notes on Home now, keeping when each already hidden was; H shows every one again.
      const at = Date.now(), hidden = readHidden(at), keys = screen?.warnings ?? [];
      const fresh = keys.filter((k) => !hidden.has(k));
      if (str === 'h' && !fresh.length) msg = 'No warnings to hide.';
      else if (str === 'H' && !keys.some((k) => hidden.has(k))) msg = 'No warnings are hidden.';
      else {
        try { writeHidden(str === 'H' ? new Map() : new Map([...hidden, ...fresh.map((k) => [k, at])])); msg = ''; }
        catch (e) { msg = `Could not save the hidden warnings: ${describeCrash(e)}`; }
      }
    }
    else if (str === 'd' && view.kind === 'overview' && tab === 'queue') {
      // d shows each note's raw detail under it, and d again hides it.
      if (!details && !screen?.detailed) msg = 'No note on Home has details to show.';
      else { details = !details; msg = ''; }
    }
    else if (str === 'z' && hasTabs() && tab === 'timeline') { zoom = ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length]; msg = ''; }
    else if (str === 'c' && view.kind !== 'log') {
      checkin = !checkin;
      msg = checkin ? 'Tickets that need your answer are now dated as if answered at the next check-in (08:00 or 17:00).' : 'Tickets that need your answer have no date until you answer them.';
    }
    else if (str === 'l' && view.kind === 'ticket') {
      const r = repoOf(view.slug);
      if (r && existsSync(logPath(r, view.key))) go({ ...view, kind: 'log' });
      else msg = `${view.key} has no log yet.`;
    } else if (str === 'o' && (bySupplier() || (view.kind === 'overview' && tab === 'costs'))) {
      const x = rows[sel];
      if (!x?.bill) msg = x ? `No billing page to open for ${x.id.replace(/^(cost|supplier) /, '')}.` : 'No row to open the bill of.';
      else { try { opener(x.bill); msg = `Opened ${x.bill}`; } catch (e) { msg = couldNotOpen(x.bill, e); } }
    } else if (str === 'o' && view.kind === 'supplier') {
      const url = screen?.bill;
      if (!url) msg = `No ${SUPPLIER_BILL[view.supplier]} page to open for ${view.name}.`;
      else { try { opener(url); msg = `Opened ${url}`; } catch (e) { msg = couldNotOpen(url, e); } }
    } else if (str === 'o' && view.kind === 'ticket') {
      const url = jiraUrlFor(repoOf(view.slug)?.slug ?? view.slug, view.key);
      if (!url) msg = `No Jira site in ${repoOf(view.slug)?.name ?? view.slug}'s config, so there is nothing to open.`;
      else { try { opener(url); msg = `Opened ${url}`; } catch (e) { msg = couldNotOpen(url, e); } }
    } else if (str === 'g' && view.kind === 'ticket') {
      const r = repoOf(view.slug);
      const pr = r ? prToOpen(r, view.key, selId) : null;
      if (!pr) msg = `${view.key} has no PR in CI to open.`;
      else { try { opener(pr.url); msg = `Opened ${pr.url}`; } catch (e) { msg = couldNotOpen(pr.url, e); } }
    } else return;
    draw(!moves, moves);
  }

  goPlace(start);
  home0 = view; tab0 = tab;
  // A sequence cut short reaches readline only once onData has waited PARTIAL_MS for the rest of it,
  // so readline waits no longer than that again before taking what it has.
  emitKeypressEvents(keys, { escapeCodeTimeout: PARTIAL_MS });
  if (input.isTTY) input.setRawMode(true);
  keys.on('keypress', onKey);
  input.on('data', onData);
  input.resume?.();
  output.on?.('resize', redraw);
  if (!entered) output.write(ENTER_SCREEN);
  // Every tick redraws, as one build; the queues are reread only once the state stamp has changed, a
  // listing is all the screen holds, or REREAD_MS has passed, so a heartbeat ageing past LIVE_MS or a
  // countdown still moves. A reread, and a newer listing from the server, marks the held reads stale, so
  // each is read again in the background as the build asks it. The stamp is taken without blocking, one
  // at a time, so keys pressed while it is read are drawn at once.
  let stamping = false;
  const tick = (stamp) => oneBuild(() => {
    built += 1;
    try {
      if (stamp instanceof Error) throw stamp;
      if (listed || lastRead == null || stamp !== lastRead.stamp || clock() - lastRead.at >= REREAD_MS) { staleReads(); repos = reload(stamp); }
    } catch (e) { msg = `Could not reread the queues: ${describeCrash(e)}`; }
    draw(false);
  });
  const fileTick = () => {
    if (stamping) return;
    stamping = true;
    stateStampAsync().catch((e) => e).then((stamp) => { stamping = false; if (!done) tick(stamp); });
  };
  // Read from the server, a tick asks it for any newer listing, one ask at a time; a server that has
  // stopped or will not answer in time hands the screen to the files.
  const servedTick = () => {
    if (asking) return;
    asking = true;
    serverWith({ since: servedAt }).catch(() => null).then((got) => oneBuild(() => {
      asking = false;
      if (done) return;
      built += 1;
      if (got?.repos) { staleReads(); repos = got.repos; listed = true; servedAt = got.at; avail = availableGiB(); }
      else if (!got?.same) { servedAt = null; fileTick(); }
      draw(false);
    }));
  };
  timer = setInterval(() => {
    if (servedAt != null && scope == null) servedTick();
    else fileTick();
  }, refreshMs);
  // Only while this screen is open: the usage probe, for each login no worker keeps fresh (probesDue),
  // and the cost cache's reading, workers or not. While desk-ui's server runs its probe loop (its
  // heartbeat fresh, serverProbes) the server makes them and this screen shows the readings it writes,
  // but for a login the server's probes leave out (serverProbesLogin): a folder only this screen's
  // CLAUDE_CONFIG_DIR names, or one with no rule found under the logins folder. The server, started
  // without CLAUDE_CONFIG_DIR, never probes those. With the heartbeat stale or gone, this screen probes by itself.
  probeTimer = setInterval(() => {
    const now = clock();
    // One at a time: the probe's start lock refuses a second caller in the same moment.
    const due = probesDue(repos, { now }).filter((p) => !serverProbes(now) || !serverProbesLogin(p.login));
    (async () => { for (const p of due) await probeWith({ now, ...p, done: ended(() => { if (!done) draw(); }) }).catch(() => {}); })();
    costCheck(costWith, now);
    goUsageCheck();
  }, probeMs);
  // Opened on Costs, the check runs at once rather than at the timer's first tick.
  if (start?.kind === 'costs') costCheck(costWith, clock());
  draw();
  return { finish };
}

// The longest a screen opening waits for the commands its view last asked before its first build,
// with its last frame already drawn; with none drawn, the wait ends FIRST_FRAME_MS after the process
// started, leaving the first build time to draw within 300 ms of the start.
const FIRST_READS_MS = 1500, FIRST_FRAME_MS = 200;
// How long after an open screen's first draw it looks for a stopped repo to push.
const STALLS_AFTER_MS = 3000;

// Every repo is read from desk-ui's server while it answers (desk-q-server.mjs); with one repo named,
// or no server, from the files (null).
const servedFor = async (argv) => (argv.includes('--help') || scopeWord(argv) != null ? null : serverModel());

// `desk-q --profile <view>`: the view built as from a shell, under the CPU profiler, and its slowest
// functions in place of the view. `home` names home; any other words are the view's as typed.
async function profileCommand(argv) {
  const words = argv.filter((a) => a !== '--profile');
  const view = argv.includes('--json') || words.filter((a) => !a.startsWith('--'))[0]?.toLowerCase() !== 'home' ? words : words.filter((a) => a.toLowerCase() !== 'home');
  if (!settles(view)) throw new Usage(`--profile builds a view that writes nothing: home, a repo, a ticket (<repo> show <KEY>), ships, days or --json home|repo|ticket|usage, not "${view.join(' ')}".`);
  const p = await profileOf(async () => settledRun(view, { repos: (await servedFor(view))?.repos }));
  return profileLines(`desk-q ${view.join(' ') || 'home'}`, p).join('\n');
}

// desk-q's command line. `early`, once desk-q-launch.mjs has entered the screen and drawn the frame
// this view last showed (`saved`) or that it is reading, hands the screen over from the launcher
// (desk-q-start.mjs enterEarly).
export async function main(argv = process.argv.slice(2), { early = null, saved = early != null } = {}) {
  // Run under node, a terminal that names its tabs by process would say "node".
  process.title = 'desk-q';
  const cmd = argv[0];
  // `desk-q rollback <commit>`: the release watch's rollback, on demand (release-watch.mjs). It reads no queue.
  if (cmd === 'rollback') {
    try {
      const [m, w] = await Promise.all([import('./maintenance.mjs'), import('./release-watch.mjs')]);
      const r = w.manualRollback(argv.slice(1), { dir: m.maintDir(), src: m.releaseSource() });
      (r.code === 2 ? console.error : console.log)(r.text);
      process.exit(r.code);
    } catch (e) { console.error(`desk-q rollback: ${e.message}`); process.exit(1); }
  }
  // `desk-q gate-report`: the Gate 0 to 1 report (gate-report.mjs). It reads no queue.
  if (cmd === 'gate-report') {
    try { process.exitCode = (await import('./gate-report.mjs')).cli(argv.slice(1)); } catch (e) { console.error(`desk-q gate-report: ${e.message}`); process.exitCode = 1; }
    return;
  }
  // `desk-q cloud-vs-local`: cloud and local tickets compared per repo (cloud-compare.mjs). It writes nothing.
  if (cmd === 'cloud-vs-local') {
    try { process.exitCode = (await import('./cloud-compare.mjs')).cli(argv.slice(1)); } catch (e) { console.error(`desk-q cloud-vs-local: ${e.message}`); process.exitCode = 1; }
    return;
  }
  // `desk-q whats-new`: What's new as plain text, and its opt-in (whatsNewCommand). It reads no queue.
  if (cmd === 'whats-new') {
    try {
      const r = whatsNewCommand(argv.slice(1));
      (r.code ? console.error : console.log)(r.text);
      process.exitCode = r.code;
    } catch (e) { console.error(`desk-q whats-new: ${describeCrash(e)}`); process.exitCode = 1; }
    return;
  }
  if (cmd === 'audit') {
    try {
      const r = oneBuild(() => auditCommand(argv, Date.now()));
      console.log(r.text);
      process.exitCode = r.code;
    } catch (e) { console.error(e instanceof Usage ? e.message : `desk-q audit: ${describeCrash(e)}`); process.exitCode = 2; }
    return;
  }
  // `desk-q delta <repo>`: only what changed since this caller's last call (desk-q-delta.mjs); nothing
  // else is printed, so an unchanged queue prints nothing.
  if (cmd === 'delta') {
    try {
      const d = await import('./desk-q-delta.mjs');
      const r = oneBuild(() => d.deltaCommand(argv));
      if (r.text) console.log(r.text);
      process.exitCode = r.code;
    } catch (e) { console.error(e instanceof Usage ? e.message : `desk-q delta: ${describeCrash(e)}`); process.exitCode = 2; }
    return;
  }
  let ui = null;
  // A screen the launcher entered is left before anything is printed, once.
  let entered = early != null;
  const handOver = () => { early?.(); early = null; };
  const leave = () => { handOver(); if (entered) { leaveScreen(); entered = false; } };
  try {
    if (argv.includes('--profile')) { console.log(await profileCommand(argv)); return; }
    const served = await servedFor(argv);
    // A repo stopped with nobody told is pushed from here too (repo-stall.mjs), once for the
    // machine, so it reaches the person though no supervisor ticks. Best effort: the view comes first,
    // so an open screen pushes it once its first screen is drawn. There its reads are held, so it waits
    // for its own to land, and pushes nothing while one is unanswered: a supervisor not yet asked would
    // read as not loaded, and drop a stall already pushed from the record.
    // With desk-ui's server answering, whether a repo's supervisor is loaded is read from its listing
    // (each batch's run.agent), so desk-q starts no launchctl or systemctl of its own.
    const stalls = async () => {
      if (argv.includes('--help')) return;
      try {
        const loadedOf = served ? (slug) => (served.repos ?? []).some((r) => r.slug === slug && r.run?.agent === 'loaded') : undefined;
        const { value: found, complete } = await settleRead(() => findStalls(loadedOf ? { loadedOf } : {}));
        if (!complete) return;
        pushStalls(found, (fresh) => {
          const n = notify('desk: work has stopped', fresh.map((f) => f.need).join(' · '));
          return n.via && !n.error ? fresh.map((f) => f.key) : [];
        });
      } catch { /* the stall shows on needs-you all the same */ }
    };
    // A terminal on both ends gets the screen; anything piped, --plain and a change typed in the
    // shell get the plain output.
    const word = scopeWord(argv);
    const screenWanted = process.stdin.isTTY && process.stdout.isTTY && !['--plain', '--help', '--json'].some((f) => argv.includes(f));
    if (!screenWanted) await stalls();
    if (screenWanted) {
      checkFlags(argv);
      // The screen holds its slow reads (build-memo.mjs): the commands its view asked last time start
      // now, and with its last frame drawn its first build waits a moment for them, so it opens on them
      // rather than half read.
      const key = viewKey(argv);
      holdReads();
      prefetch(savedReads(readsKey(key, served != null)));
      const waitMs = entered && saved ? FIRST_READS_MS : Math.max(0, FIRST_FRAME_MS - process.uptime() * 1000);
      await Promise.race([readsLanded(), new Promise((res) => { setTimeout(res, waitMs).unref(); })]);
      // From here the screen reads its own keys and signals.
      handOver();
      // The screen's first load, its own reload and its first draw are one build (build-memo.mjs).
      ui = oneBuild(() => {
        const start = target(served?.repos ?? loadOrRefuse(Date.now(), word), argv);
        return start && !isCommand(start) ? interactive({ start, word, served, holdsReads: true, entered, frameKey: key }) : null;
      });
      if (!ui) releaseReads();
    }
    if (ui) {
      process.on('SIGTERM', () => ui.finish(143));
      process.on('SIGHUP', () => ui.finish(129));
      setTimeout(stalls, STALLS_AFTER_MS).unref();
    } else {
      leave();
      if (screenWanted) await stalls();
      // Plain text says the same first, while this desk-q's release is not the installed one.
      const notes = !['--json', '--help'].some((f) => argv.includes(f));
      const newer = notes ? newerRelease(startedRelease()) : null;
      const wait = notes ? [...macosWaitLines(), ...spawnHoldLines()] : [];
      const out = await (settles(argv) ? settledRun : run)(argv, { repos: served?.repos, columns: process.stdout.columns ?? null });
      console.log([...(newer ? staleReleaseLines(newer, { plain: true }).map((l) => l.line) : []), ...wait.map((l) => l.line), out].join('\n'));
    }
  } catch (e) {
    if (!ui) leave();
    console.error(e instanceof Usage ? e.message : describeCrash(e)); process.exit(1);
  }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
// Not awaited at the top level: rollback's imports reach back into this module, which must finish loading first.
if (isMain) main();
