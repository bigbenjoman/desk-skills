// @ts-check
// What desk-q audit reads for each place, and the `desk-q audit` command; desk-q-model.mjs re-exports
// all of it, and desk-q-audit.mjs holds the checks run on what it reads.
import { prStatusOf } from './batch-state.mjs';
import { orchestratorHolder } from './batches.mjs';
import { BEHAVIOURS } from './behaviours.mjs';
import { baseFixKey } from './desk-env.mjs';
import {
  auditViews,
  homeNeedsOf,
  logFresh,
  logWrittenAt,
  olderPasses,
  ranAtPass,
} from './desk-q-audit.mjs';
import { passCap } from './desk-q-cap.mjs';
import {
  costsJson,
  homeJson,
  repoJson,
  ticketJson,
  usageViewJson,
} from './desk-q-json.mjs';
import {
  VIEWS,
  baseFixes,
  byRepo,
  clock,
  cloudRunning,
  costsParts,
  daysParts,
  epicsParts,
  groupOf,
  hasBatch,
  liveSessions,
  loadOrRefuse,
  overviewParts,
  parkedBadge,
  registryRead,
  repoParts,
  repoPlace,
  resolveRepo,
  rowStage,
  shownRepos,
  startWait,
  textOf,
  ticketParts,
  ticketWaitsOnYou,
  timelineParts,
  usageLines,
  usageOf,
  usageParts,
  whatsNewParts,
  workersRunning,
} from './desk-q-model.mjs';
import { keysBroken } from './desk-q-open.mjs';
import {
  conflictSpent,
  prInConflict,
} from './fix-tries.mjs';
import { needsCount } from './needs-you.mjs';
import { runningHere } from './pass/shared.mjs';
import {
  newRows,
  readSeen,
  withValues,
} from './whats-new.mjs';

// ---- desk-q audit ------------------------------------------------------------------------------
// What desk-q-audit.mjs's checks read for one place (a repo, or one of its batches): every view it
// has rendered at `width` as plain lines, each view's JSON (a throw is a render break), and the figures
// the screens draw from. Each view renders as the interactive screen builds it (its usage lines pinned
// below, home's head as a terminal draws it), and the lines the screen adds around a view, its
// breadcrumb, tab line, parked note and pinned usage lines, are checked for width too. `liveSids` is
// the registry's session ids, null when it cannot be read. `ownBatch` holds only the batch whose id is
// the place's against its pass's line, as a pass auditing itself does.
export const AUDIT_WIDTH = 175;
export function auditInput(repos, place, { now = Date.now(), width = AUDIT_WIDTH, liveSids = null, homeChecks = true, ownBatch = false, keys = [] } = {}) {
  const renders = [], lines = [];
  const fail = (view, e) => { renders.push({ view, error: String(e?.message ?? e).split('\n')[0] }); return null; };
  const add = (view, ls) => { for (const l of ls) if (l != null) lines.push({ view, text: textOf(l) }); };
  const text = (view, fn) => {
    try {
      const p = fn();
      add(view, [...p.head, ...p.rows, ...p.foot]);
      return p;
    } catch (e) { return fail(view, e); }
  };
  const json = (view, fn) => { try { return JSON.parse(JSON.stringify(fn())); } catch (e) { return fail(`${view} JSON`, e); } };
  // The screen's own lines: the breadcrumb, the tab line with the parked note where it fits beside the
  // tabs (else on a line of its own), and the usage lines pinned above the keys.
  const tabs = VIEWS.map(([, label], i) => `${i + 1} ${label}`).join('  ');
  const chrome = (view, crumb, shown, fn) => {
    try {
      const note = shown.some((r) => !r.error && ticketWaitsOnYou(needsCount(r))) ? parkedBadge(false) : '';
      const own = note && tabs.length + 4 + note.length > width;
      add(view, [`${crumb} · ${clock(now)}`, own || !note ? tabs : `${tabs}    ${note}`, own ? note : null, ...fn()]);
    } catch (e) { fail(`${view} screen`, e); }
  };
  const homeShown = shownRepos(repos, false);
  const home = text('home', () => overviewParts(repos, { now, width, interactive: true, pinUsage: true }));
  chrome('home', 'desk-q', homeShown, () => usageLines(usageOf(repos, now, homeShown), { now }));
  // The Queue and the repo JSON whose figures are held against its rows (the counts check) classify the
  // place's needs once between them, as each view's header and sections do: needsCount reads the clock,
  // so two reads either side of a claim lapsing would set a check under one section and count it in another.
  let needs = null;
  try { needs = place.error ? null : needsCount(place); } catch { /* each view reads its own, and fails as it renders */ }
  const queue = text('queue', () => repoParts(place, { now, width, pinUsage: true, needs }));
  const own = place.q && !place.error ? [place] : [];
  chrome('queue', `desk-q › ${place.name}`, [place], () => (own.length ? usageLines(usageOf(repos, now, own), { now }) : []));
  /** @type {Array<[string, (repos: any, id: any, opts: any) => any]>} */
  const placeViews = [['timeline', timelineParts], ['days', daysParts], ['epics', epicsParts]];
  for (const [view, parts] of placeViews) text(view, () => parts(repos, place.id, { now, width, pinUsage: true }));
  text('costs', () => costsParts(repos, { now, width, pinUsage: true }));
  text('usage', () => usageParts(repos, { now, width }));
  text('whatsnew', () => { const s = readSeen(); return whatsNewParts(withValues(newRows(s)), { width, since: s.opened, all: withValues(BEHAVIOURS) }); });
  json('home', () => homeJson(repos, { now }));
  const repoJ = json('repo', () => repoJson(repos, place, { now, needs }));
  json('usage', () => usageViewJson(repos, { now }));
  json('costs', () => costsJson(repos, {}, { now }));
  const batches = place.batches ?? [place];
  const of = (x) => x.b ?? place;
  const all = [...(place.rows ?? []), ...(place.prs ?? [])];
  // Each queued ticket's own screen, as text and as JSON, from its batch.
  for (const x of all) {
    text(`ticket ${x.t.key}`, () => ticketParts(of(x), x.t.key, { now, width }));
    json(`ticket ${x.t.key}`, () => ticketJson(of(x), x.t.key, { now }));
  }
  // The counts line is the Queue's first head line, wrapped at its bars; home's row of this place
  // carries its cap as the Queue's head does.
  const queueHead = queue ? queue.head.map(textOf) : [];
  const homeRow = home?.rows.find((x) => x.id === place.id);
  return {
    repo: place.word, width, renders, lines, liveSids,
    queueRows: queue ? queue.rows.map(textOf) : null,
    repoJson: repoJ,
    workers: place.q ? { local: workersRunning(place), cloud: cloudRunning(place) } : null,
    // Each audited batch's local workers shown running, as they were when its own last pass wrote its line
    // (desk-q-audit.mjs ranAtPass), beside those that line counts: every batch of a repo's place, named
    // ones included. A pass audits only its own batch (`ownBatch`, desk-q audit --own-batch), so a
    // sibling batch's line, perhaps from a pass still spawning, is not held against it. A worker the line
    // names that has left the live queue since ended after it, so it counts too. The base conflict fix's
    // is held to a line that names workers alone.
    // Workers start only under the batch's orchestrator.lock (a pass, or queue.mjs stop): while another
    // process than the pass running this audit holds it, the live count may be ahead of or behind the
    // last pass's, so that figure is older than the one shown (`older`), and is not held against it.
    passRunning: batches.filter((b) => b.q && (!ownBatch || b.id === place.id)).map((b) => {
      const row = new Map(all.filter((x) => of(x) === b).map((x) => [x.t.key, x]));
      const by = b.passLine?.workers ?? null, tickets = Object.values(b.q.tickets ?? {});
      if (by && b.q.base_fix?.running && baseFixes(b)) {
        const fix = { key: baseFixKey(b.q.base ?? 'base'), state: 'running', running_at: b.q.base_fix.tries?.at(-1)?.at };
        tickets.push(fix);
        row.set(fix.key, { t: fix, k: 'running' });
      }
      const queued = new Set(tickets.map((t) => t.key));
      const ran = tickets.filter((t) => {
        const x = row.get(t.key);
        return ranAtPass(t, b.passLine, { running: x != null && groupOf(x.k) === 'running', finishing: x?.k === 'finishing', done: x?.st?.done === true,
          loggedAt: x?.k === 'finishing' ? logWrittenAt(b.stateDir, t.key) : null });
      }).length;
      const left = (by ?? []).filter((k) => !queued.has(k)).length;
      const holder = b.stateDir ? orchestratorHolder(b.stateDir) : null;
      const older = holder != null && holder !== process.ppid && holder !== process.pid;
      return { name: b.name, pass: by ? by.length : b.passLine?.running ?? null, older, shown: ran + left };
    }),
    // `finished`: the running tickets whose worker said it finished, which the screens show finishing
    // (holdContext `finished`) and count no worker for.
    batches: batches.filter((b) => b.q).map((b) => ({ tickets: Object.values(b.q.tickets ?? {}), base_fix: b.q.base_fix ?? null,
      fresh: new Set(Object.values(b.q.tickets ?? {}).filter((t) => runningHere(t) && logFresh(b.stateDir, t.key)).map((t) => t.key)),
      finished: new Set(Object.values(b.q.tickets ?? {}).filter((t) => t?.state === 'running' && rowStage(b.stateDir, t, null).done === true).map((t) => t.key)) })),
    ready: all.filter((x) => groupOf(x.k) === 'ready').map((x) => ({ key: x.t.key, wait: startWait(of(x), x.t), heldBy: of(x).passLine?.held_by ?? null })),
    finishing: all.filter((x) => x.k === 'finishing').map((x) => ({ key: x.t.key, fix: x.t.fix ?? null })),
    // Each PR in conflict with no conflict try left and none in flight, by the pass's own test
    // (fix-tries.mjs conflictSpent: both tries made, the repair cap reached, or a try already made at
    // its head): its group, the files its last conflict try named, and what shows it, its Queue row
    // (whose need column is cut short) and its own screen.
    spent: all.filter((x) => x.t.result?.pr && prInConflict(prStatusOf(x.t)) && conflictSpent(x.t.fix_tries, prStatusOf(x.t)?.head ?? null) && !(x.t.fix && !x.t.fix.finished))
      .map((x) => ({ key: x.t.key, pr: x.t.result.pr, group: groupOf(x.k),
        files: (x.t.fix_tries ?? []).filter((f) => f?.kind === 'conflict' && f.files?.length).at(-1)?.files ?? [],
        row: [...(queue ? queue.rows.map(textOf).filter((l) => l.includes(`#${x.t.result.pr} `)) : []),
          ...lines.filter((l) => l.view === `ticket ${x.t.key}`).map((l) => l.text)].join('\n') })),
    countsLine: place.q ? (queueHead[0] ?? null) : null,
    capLines: place.q ? [
      { view: 'queue', line: queueHead.find((l) => l.includes(' · cap ')) ?? queueHead.join(' / ') },
      ...(homeRow ? [{ view: 'home', line: textOf(homeRow) }] : []),
    ] : [],
    passCap: passCap(place), configCap: place.cap,
    // Home is every repo's, so one audit of several places checks it once.
    homeNeeds: home && homeChecks ? homeNeedsOf({ head: home.head.map(textOf), rows: home.rows.map(textOf), foot: home.foot.map(textOf) }) : null,
    // The machine's, so checked with home's checks: each outside program a key runs that cannot run (keysBroken).
    tools: homeChecks ? keys : [],
  };
}

// `desk-q audit [<repo>]`: each break on its own line, "<invariant>: <text>", and exit 1 on any; one
// clean line and exit 0 with none. With no repo, every place with a batch. An unread registry is said
// either way, on a line of its own after the breaks, which names no invariant (parseBreaks skips it).
// With --own-batch (a pass auditing itself), only the named batch's header is held against its pass's
// line; otherwise every batch of each place is held against its own.
export function auditCommand(argv, now) {
  const word = argv.filter((a) => !a.startsWith('--'))[1] ?? null;
  const ownBatch = argv.includes('--own-batch');
  const repos = loadOrRefuse(now, word);
  const places = word ? [repoPlace(repos, resolveRepo(repos, word).id)] : byRepo(repos.filter(hasBatch));
  // The same read the screens counted their running workers by (workerGone).
  const reg = registryRead();
  const liveSids = liveSessions();
  const keys = keysBroken();
  const out = [], notes = [];
  for (const [i, place] of places.entries()) {
    const input = auditInput(repos, place, { now, liveSids, homeChecks: i === 0, ownBatch, keys });
    const breaks = auditViews(input);
    out.push(...breaks.map((b) => `${b.invariant}: ${places.length > 1 ? `${place.word}: ` : ''}${b.text}`));
    notes.push(...olderPasses(input.passRunning));
  }
  const why = [...(liveSids ? [] : [`workers not checked: ${reg.why ?? 'the session registry did not read'}`]), ...notes].join('; ') || null;
  if (out.length) return { code: 1, text: [...out, ...(why ? [`desk-q audit: ${why}`] : [])].join('\n') };
  return { code: 0, text: `desk-q audit: ${places.map((p) => p.word).join(', ') || 'no batch'} clean${why ? ` (${why})` : ''}` };
}
