// desk-ui's Levers reads, running nothing (desk-ui.mjs routes them):
//   GET /api/levers/<page>   one Levers page, from its slice under ~/.desk-autopilot/levers/view/: <page> is
//        overview, levers, trends, trends-<repo> (levers-slices.mjs repoId), changes (page 1), changes-<n> or
//        lever-<name>. The body is
//        { page, kind, slice, tab, title, crumb, body, generated_at, tz, age, built, banner, levers, counts,
//        stamp_class, sub, kept?, failed? }:
//        the slice as written, the page's parts as levers-page.mjs pageParts draws them for the static page
//        (so the two never disagree), and its header as deskHead words it now. A slice that is missing or
//        can't be read answers with the last good copy this server read and `kept: { reason }`; with none,
//        503 and the reason, coded `unbuilt` only while no build has been written, `failed` when the first
//        build failed, else `unread`. A lever or repo the view does not have, or a Changes page past its last,
//        is 404.
//        A build whose desk-q line reads broken (an input line it couldn't read) answers with the last good
//        copy too, while this server holds one. `failed` is then the window's banner sentence for it, as it
//        is for a failed build build.json records from the last hour.
//   inboxItems()             the Inbox's lever items: each lever's or pair's card in view.json's waiting panel
//        with a `levers decide` choice, as an Inbox item { id, key, kind: 'lever', repo, question, since,
//        actions: [], lever, text, asks, checks, choices, commands, everywhere }: `asks` each question open on
//        it ({ at, text }, newest first), `checks` its latest check in lines (levers-page.mjs checkLines),
//        `choices` the `levers decide` ones, `commands` the rest, to copy ({ title, does, command }), and
//        `everywhere` the repos `off` would run in when it is offered for more than this one.
//   GET /api/levers/ops      the Repos screen's Merge time and parking folds, from view.json's merge_stages
//        and stuck_time panels: { generated_at, merge: { line, stages, rows, note } | null,
//        parked: { line, weeks } | null }, each figure already in words.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { autopilotRoot, leversDir } from './levers-view.mjs';
import { checkLines, choiceWords, decides, deskHead, failureNote, pageParts, plural } from './levers-page.mjs';
import { inputOf } from './levers-refresh.mjs';
import { repoId, repoNames } from './levers-slices.mjs';
import { KEPT_STATES, TESTING_STATES } from './lever-registry.mjs';
import { STAGES, fmt } from './merge-stages.mjs';
import { causeName, fmtHours } from './stuck-time.mjs';
import { cached } from './desk-ui-timing.mjs';

const PAGE = /^(?:(overview|levers|trends)|changes(?:-([1-9]\d{0,3}))?|lever-([A-Za-z0-9][A-Za-z0-9_-]{0,63})|trends-([A-Za-z0-9._-]{1,140}))$/;
const LAST_CHANGES = 5;
const TIMES = ['', 'once', 'twice'];

// What stopped a build, as the window's banner says it: the input line it couldn't read, named by its
// file and the repo whose state holds it (levers-refresh.mjs inputOf), or the failure's own words.
export function failedWords(error, repos = [], root = autopilotRoot()) {
  const at = inputOf(error, repos, root);
  if (!at) return `${String(error?.message ?? 'The build stopped with no result').replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, '.')}`;
  const file = `${at.file}${at.repo ? ` in ${at.repo}` : ''}`;
  return at.line ? `Line ${at.line} of ${file} can’t be read.` : `${file} can’t be read.`;
}
const failedSentence = (why, shown) => `Couldn’t rebuild Levers. ${why} Showing the last good build, from ${shown}.`;

// The reads one server holds. `dir` is where the Levers build writes (levers-view.mjs leversDir), `now` the clock.
export function makeLevers({ dir = () => leversDir(), now = Date.now } = {}) {
  const good = new Map(); // page -> { body, view }: the last answer read whole
  const parsed = new Map(); // file -> { key, value }: a file parsed again only once it changes
  const read = (file) => {
    const st = statSync(file);
    const key = `${st.mtimeMs}:${st.size}`;
    const had = parsed.get(file);
    if (had?.key === key) return had.value;
    cached(false); // a hit is the route's to claim (ops), as the Inbox and a page read more than this
    const value = JSON.parse(readFileSync(file, 'utf8'));
    parsed.set(file, { key, value });
    return value;
  };
  const failedOf = (d) => { try { return JSON.parse(readFileSync(join(d, 'build.json'), 'utf8')).failed ?? null; } catch { return null; } };
  // The Changes slices from page 1, as many as hold the Overview's last five.
  const changesFrom = (vd) => {
    const out = [];
    for (let n = 1, seen = 0; seen < LAST_CHANGES; n += 1) {
      let p;
      try { p = read(join(vd, `changes-${n}.json`)); } catch { break; }
      out.push(p);
      seen += p.days.reduce((k, x) => k + x.entries.length, 0);
    }
    return out;
  };
  const headOf = (view, failed) => deskHead(view, { now: now(), failed: failed ? failureNote(failed, view.tz ?? 'UTC') : null });
  // The page's header, with the window's sentence for a failed build while the static banner names it.
  const withFailed = (view, failed) => {
    const head = headOf(view, failed);
    return { ...head, ...(head.banner_kind === 'failed' ? { failed: failedSentence(failedWords(failed.error ?? { message: failed.where }, view.repos), head.built) } : {}) };
  };

  // -> { status, json }
  function page(name) {
    const m = PAGE.exec(String(name));
    if (!m) return { status: 404, json: { error: { code: 'not_found', message: 'No such Levers page.' } } };
    const kind = m[1] ?? (m[3] ? 'lever' : m[4] ? 'trends' : 'changes');
    const file = kind === 'changes' ? `changes-${m[2] ?? 1}.json` : `${name}.json`;
    const d = dir();
    const vd = join(d, 'view');
    const failed = failedOf(d);
    let view = null;
    try {
      view = read(join(d, 'view.json'));
      // A build that couldn't read an input leaves the last good copy on screen, saying what it couldn't read.
      const had = view.line?.state === 'broken' ? good.get(name) : null;
      if (had) {
        const head = headOf(had.view, failed);
        return { status: 200, json: { ...had.body, ...head, failed: failedSentence(failedWords(view.line.error, view.repos), head.built) } };
      }
      const slice = read(join(vd, file));
      const changes = kind === 'overview' ? changesFrom(vd) : kind === 'changes' ? [slice] : [];
      const body = { page: name, kind, slice, ...pageParts(kind, slice, { view, changes }), generated_at: slice.generated_at ?? view.generated_at, tz: view.tz ?? 'UTC' };
      if (view.line?.state !== 'broken') good.set(name, { body, view });
      return { status: 200, json: { ...body, ...withFailed(view, failed) } };
    } catch (e) {
      // With a build read, a lever it doesn't list or a Changes page past its last is a page that isn't there.
      if (view && kind === 'lever' && !(view.panels?.board?.levers ?? []).some((l) => l.lever === m[3])) {
        return { status: 404, json: { error: { code: 'not_found', message: `desk has no lever named ${m[3]}.` } } };
      }
      if (view && m[4] && !repoNames(view).some((r) => repoId(r) === m[4])) {
        return { status: 404, json: { error: { code: 'not_found', message: `desk has no repo named ${m[4].replace('__', '/')}.` } } };
      }
      if (view && kind === 'changes' && m[2] && e.code === 'ENOENT') {
        return { status: 404, json: { error: { code: 'not_found', message: `desk has no page ${m[2]} of changes.` } } };
      }
      const what = e.code === 'ENOENT' ? `${view ? file : 'view.json'} isn’t there` : `${view ? file : 'view.json'} couldn’t be read (${e.message})`;
      const kept = good.get(name);
      if (kept) return { status: 200, json: { ...kept.body, ...withFailed(kept.view, failed), kept: { reason: `${what}, so this is the last copy desk read.` } } };
      // Only a build never written is a first build to wait for; one that failed says why.
      if (!view && e.code === 'ENOENT' && failed) {
        const f = failureNote(failed, 'UTC');
        return { status: 503, json: { error: { code: 'failed', message: `Levers couldn’t build: ${f.why}` } } };
      }
      return { status: 503, json: { error: { code: !view && e.code === 'ENOENT' ? 'unbuilt' : 'unread', message: `${what}, and desk has no earlier copy to show.` } } };
    }
  }

  // A hit while view.json is the copy already parsed: nothing else is read.
  function ops() {
    cached(true);
    try {
      const view = read(join(dir(), 'view.json'));
      return { status: 200, json: { generated_at: view.generated_at, merge: mergeFold(view.panels?.merge_stages), parked: parkedFold(view.panels?.stuck_time) } };
    } catch (e) {
      cached(false);
      return { status: 503, json: { error: { code: e.code === 'ENOENT' ? 'unbuilt' : 'unread', message: e.code === 'ENOENT' ? 'Levers hasn’t been built yet, so there are no merge times to show.' : `view.json couldn’t be read (${e.message}).` } } };
    }
  }

  // The Inbox's lever items, from the build's waiting panel; none while no build reads.
  function inboxItems() {
    let view;
    try { view = read(join(dir(), 'view.json')); } catch { return []; }
    const cells = new Map((view.panels?.board?.levers ?? []).map((l) => [l.lever, l.cells ?? []]));
    const on = new Set([...TESTING_STATES, ...KEPT_STATES]);
    return (view.panels?.waiting?.items ?? []).flatMap((i) => {
      const choices = (i.choices ?? []).filter((c) => decides(c.command));
      const name = i.pair ?? i.lever;
      if (i.kind !== 'lever' || !name || !choices.length) return [];
      // Off everywhere: this repo and every other the lever is on in, each its own override.
      const others = i.pair || !choices.some((c) => c.choice === 'off') ? []
        : (cells.get(i.lever) ?? []).filter((c) => c.repo !== i.repo && on.has(c.state)).map((c) => c.repo);
      const n = Number(i.reverts) || 0;
      const question = i.pair ? `${name} in ${i.repo} needs your decision`
        : i.turned_off ? `${name} was turned off${n > 1 ? ` ${TIMES[n] ?? `${n} times`}` : ''} in ${i.repo} and is paused until you decide`
          : `${name} in ${i.repo} needs your decision`;
      // Named by when its oldest open question was asked: another question on the lever joins the item, and
      // one asked once these are answered is a new item.
      const since = i.since ?? i.at ?? null;
      return [{ id: `lever:${i.repo}:${name}:${since ?? ''}`, key: name, kind: 'lever', repo: i.repo, question, since, actions: [],
        lever: name, pair: !!i.pair, text: i.text ?? null, asks: (i.asks ?? [i]).map((q) => ({ at: q.at ?? null, text: q.text ?? null })), checks: checkLines(i, view.tz ?? 'UTC'),
        choices, commands: (i.choices ?? []).filter((c) => !decides(c.command)).map((c) => ({ ...choiceWords(name, i, c.choice), command: c.command })),
        everywhere: others.length ? [i.repo, ...others] : null }];
    });
  }

  return { page, ops, inboxItems };
}

// Merge time by stage: a row per repo, each stage's median and the time 3 in 4 PRs beat. A stage no PR
// reached in any repo (an outside reviewer nobody waited on) is left out, and the note says so.
const STAGE_HEAD = { desk: 'desk’s work', undraft: 'Out of draft', external_wait: 'Outside review wait', external_rereviews: 'Outside re-reviews', merge: 'Merge' };
export function mergeFold(panel) {
  const repos = [...(panel?.repos ?? [])].sort((a, b) => b.prs - a.prs);
  if (!repos.length) return null;
  const stages = STAGES.filter((k) => repos.some((r) => r.stages?.[k]?.n));
  const top = repos[0];
  const lead = top.stages?.desk?.n ? `${top.name}: desk’s own work takes ${fmt(top.stages.desk.median)} at the median, over ${plural(top.prs, 'merged PR')}`
    : `${top.name}: ${plural(top.prs, 'merged PR')}, with no stage read yet`;
  const left = STAGES.filter((k) => k.startsWith('external') && !stages.includes(k));
  const outage = repos.reduce((n, r) => n + (r.outage ?? 0), 0);
  const note = ['Each cell is the median, then (in grey) the time 3 in 4 PRs beat.',
    ...(left.length === 2 ? ['No PR waited on an outside reviewer, so that stage is left out.'] : []),
    ...(outage ? [`${plural(outage, 'outside review wait')} inside a reviewer outage ${outage === 1 ? 'is' : 'are'} left out of the medians.`] : [])].join(' ');
  return {
    line: lead, stages: stages.map((k) => ({ key: k, label: STAGE_HEAD[k] })), note,
    rows: repos.map((r) => ({ repo: r.name, prs: r.prs, cells: stages.map((k) => (r.stages?.[k]?.n ? { median: fmt(r.stages[k].median), p75: fmt(r.stages[k].p75) } : null)) })),
  };
}

// Time parked by cause this week: per repo, the stalls and the deliberate holds, most hours first.
export function parkedFold(panel) {
  const weeks = (panel?.repos ?? []).map((r) => ({ repo: r.name, w: r.weeks?.[0] })).filter((x) => x.w?.tickets).sort((a, b) => b.w.hours - a.w.hours);
  if (!weeks.length) return null;
  const { repo, w } = weeks[0];
  const held = w.groups?.held?.hours ?? 0;
  const pct = w.hours ? Math.round((held / w.hours) * 100) : 0;
  const line = `${repo} this week: ${fmtHours(w.hours)} parked over ${plural(w.tickets, 'ticket')}${held ? `, ${pct}% of it held on purpose` : ''}`;
  const rows = (causes) => causes.map((c) => ({ cause: causeName(c.cause), hours: fmtHours(c.hours), tickets: c.tickets }));
  return {
    line,
    weeks: weeks.map(({ repo: name, w: x }) => ({
      repo: name, head: `${name} · week ${x.week} · ${fmtHours(x.hours)} over ${plural(x.tickets, 'ticket')}`,
      groups: x.groups
        ? [{ label: `Stalled · ${fmtHours(x.groups.stalled.hours)} over ${plural(x.groups.stalled.tickets, 'ticket')}`, rows: rows(x.groups.stalled.causes), empty: 'No stalls this week' },
          ...(x.groups.held.causes.length ? [{ label: `Waiting on purpose · ${fmtHours(x.groups.held.hours)} over ${plural(x.groups.held.tickets, 'ticket')}`, rows: rows(x.groups.held.causes) }] : [])]
        : [{ label: null, rows: rows(x.causes ?? []) }],
    })),
  };
}
