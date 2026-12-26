// Workers (screen-spec §7), as its approved boards draw it: the table of running workers at /workers, one
// repo's at /workers/<repo>, and one worker's live view at /workers/<repo>/<KEY>, which is also the
// ticket page's Live tab. The running workers come from GET
// /api/workers, and their logs from the server's worker stream (GET /api/events?watch=…,
// desk-ui-worker.mjs), which reads a log only while a window watches it. A tool result's body is read
// only when its card is opened (GET …/tickets/<KEY>/log?at=). The one write is Stop (§7.2 Actions):
// POST …/tickets/<KEY>/stop, which runs queue.mjs stop <KEY> through the server's write path.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Hold, Unanswered } from './loading.jsx';
import { Afresh, BoardHead, BoardTable, CELL, Filters, GUTTER, NoMatches, RepoLink, RepoTabs, ROW, Tag, TextLink, useFilter, useRepoNames } from './boards.jsx';
import { StartPanel, startsOn } from './conversations.jsx';
import { Icon } from './icons.jsx';
import { Button, WriteButton, clock } from './system.jsx';
import { resetOf, windowWord } from './usage-figures.js';
import { decoded, listed, ms, plural, runningSplit, stageName } from './words.js';
import { rememberAnswer, savedBody, ticketUrl, useSaved } from './resources.js';
import { ticketPath, workerPath } from './routes.js';
import { ROUTING } from './routing.js';

export const NO_LOG_YET = 'Preflight: getting the worktree and subscription ready. The log starts when the worker does.';
const STAGE_NOTE = "desk-ticket's stages. The PR opens at 7/9. Merging comes after, from the merge driver, not the worker.";
// A worker is shown as maybe stuck once its log has not grown for STUCK_PASSES passes and nothing has
// happened in it for STUCK_MS (§7.1).
const STUCK_MS = 10 * 60 * 1000;
const STUCK_PASSES = 2;
const OUTPUT_LINES = 8;
const KEEP = 2000;
const REFRESH_MS = 15_000;

// desk-ticket's stages, as its SKILL.md numbers them (§7.2), with what the hero line says a worker in each is doing.
const STAGES = [['0', 'Triage', 'Triaging'], ['1', 'Branch', 'Branching'], ['2', 'Understand', 'Understanding'], ['3', 'Implement', 'Implementing'],
  ['4', 'Verify', 'Verifying'], ['4b', 'Self-review', 'Self-reviewing'], ['5', 'Evidence', 'Gathering evidence'], ['6', 'Hygiene', 'Tidying up'],
  ['7', 'PR', 'Opening the PR'], ['8', 'Jira', 'Updating Jira'], ['9', 'Cleanup', 'Cleaning up']];
// "4/9 verify" -> "4"; "4b/9 self-review" -> "4b".
const stageId = (label) => { const m = /^\s*(\d+b?)\s*\//i.exec(String(label ?? '')); return m ? m[1].toLowerCase() : null; };
const stageAt = (label) => STAGES.findIndex(([id]) => id === stageId(label));

// "15m", "2h 14m", "3h 02m".
const took = (ms) => {
  const m = Math.max(0, Math.floor(ms / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
// "4 s ago", "3 min ago".
const ago = (ms) => (ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))} s ago` : `${Math.floor(ms / 60_000)} min ago`);
// A model id as a word: "claude-opus-5-5" -> "opus".
const modelWord = (m) => {
  if (!m || m === 'default') return null;
  const w = /(opus|sonnet|haiku|fable)/i.exec(m);
  return w ? w[1].toLowerCase() : /codex|gpt/i.test(m) ? 'codex' : m;
};

function useNow(every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t); }, [every]);
  return now;
}

// ---- one log, as the stream builds it ----

// `seq` numbers every event kept, and `arrived` counts the ones that add to the stream (all but a
// call's output, which fills in its card): both only grow, though only the last KEEP events are kept.
const EMPTY = { events: [], rounds: [], round: 1, roundAt: null, seq: 0, arrived: 0, lastAt: null, logAt: null, model: null, effort: null, session: null, stage: null, stages: {},
  progress: {}, error: null, waiting: false, backfilled: false };
// `s` with event `e` applied.
function apply(s, e) {
  const at = ms(e.at);
  const lastAt = at != null && (s.lastAt == null || at > s.lastAt) ? at : s.lastAt;
  const arrived = s.arrived + (e.kind === 'output' ? 0 : 1);
  const push = (x = e) => ({ events: [...s.events, { ...x, seq: s.seq + 1 }].slice(-KEEP), seq: s.seq + 1, arrived });
  switch (e.kind) {
    case 'rotated': return { ...s, lastAt, waiting: false, rounds: [...s.rounds, { round: s.round, events: s.events }], round: e.round, roundAt: e.at ?? null, events: [{ ...e, seq: s.seq + 1 }], seq: s.seq + 1, arrived };
    case 'error': return { ...s, error: e };
    case 'waiting': return { ...s, waiting: true };
    case 'init': return { ...s, lastAt, model: e.model ?? s.model, session: e.session ?? s.session };
    case 'rate': return { ...s, lastAt };
    case 'progress': return { ...s, lastAt, progress: { ...s.progress, [e.id]: e.elapsed_s } };
    case 'spawn': return { ...s, ...push(), lastAt, waiting: false, error: null, effort: e.effort && e.effort !== 'default' ? e.effort : s.effort, session: e.session ?? s.session };
    case 'stage': return { ...s, ...push(), lastAt, waiting: false, stage: { label: e.label, at: e.at ?? null }, stages: { ...s.stages, [stageId(e.label)]: e.at ?? null } };
    default: return { ...s, ...push(), lastAt, waiting: false, error: e.kind === 'output' || e.kind === 'tool' ? null : s.error };
  }
}

// A backfill as the log it starts: its events from the round the first of them is in, which is the
// round the log is on less the rotations among them.
const backfilled = (d) => {
  const evs = d.events ?? [];
  const round = Math.max(1, (d.round ?? 1) - evs.filter((e) => e.kind === 'rotated').length);
  return { ...evs.reduce(apply, { ...EMPTY, round, logAt: ms(d.log_at) }), backfilled: true };
};

// The stream of the logs `ids` ("<slug>/<KEY>") name: { [id]: log }.
function useWorkerStream(ids, Events) {
  const [logs, setLogs] = useState({});
  const watch = ids.join(',');
  useEffect(() => {
    if (!watch || !Events) return undefined;
    const es = new Events(`/api/events?watch=${watch.split(',').map(encodeURIComponent).join(',')}`);
    const on = (fn) => (m) => {
      let d;
      try { d = JSON.parse(m.data); } catch { return; }
      if (typeof d?.key !== 'string') return;
      setLogs((was) => ({ ...was, [d.key]: fn(was[d.key] ?? EMPTY, d) }));
    };
    es.addEventListener('backfill', on((_, d) => backfilled(d)));
    es.addEventListener('worker', on((s, d) => apply(s, d)));
    return () => es.close();
  }, [watch, Events]);
  return logs;
}

// GET /api/workers, read again every REFRESH_MS, when `running` (the snapshot's worker counts) moves and on `reload()`:
// { read, reload }. With `given`, the caller's read is used and nothing is fetched. The answer is held
// with the window's other reads (resources.js), so the screen opened again, or a new window, draws the
// last one until the server's next.
function useWorkers(get, running, given = null) {
  const held = useSaved(WORKERS);
  const [own, setRead] = useState(null);
  const [again, setAgain] = useState(0);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  useEffect(() => {
    if (given) return undefined;
    let live = true;
    const load = async () => {
      try {
        const r = await get(WORKERS);
        const body = await r.json();
        if (!live) return;
        if (r.ok) { rememberAnswer(WORKERS, r, body); setRead(null); } else setRead({ error: body?.error?.message ?? "desk can't read its workers." });
      } catch { if (live) setRead((was) => was ?? (savedBody(WORKERS) ? null : { error: "The server didn't answer, so the workers can't be read." })); }
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(t); };
  }, [get, running, !!given, again]);
  return { read: given ?? own ?? held, reload };
}
const WORKERS = '/api/workers';

// ---- stopping a worker (§7.2 Actions) ----

const UNREACHED = "Desk couldn't reach its server, so nothing was stopped. Try again once it's back.";
// The stop's result as the window shows it: { tone, title, out, state, note, held, at, stage }. Which
// one is decided by the exit code and the ticket's state read just before the command and just after
// (the server's `before` and `after`), never by the output's wording. `res` is the route's body, or
// null when the server was not reached.
export function stopOutcome(key, res) {
  if (!res) return { tone: 'warn', title: UNREACHED, out: '', state: null, note: null, held: false };
  if (!Number.isInteger(res.exit)) return { tone: 'warn', title: res.error?.message ?? 'Desk could not run the stop.', out: '', state: null, note: null, held: false };
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.replace(/\s+$/, '');
  const { before, after } = res;
  const held = !!after?.held;
  const base = { out, held, at: after?.at ?? null, stage: after?.stage ?? null };
  if (res.exit === 0 && held) {
    return { ...base, tone: 'ok', title: `Stopped at ${after.at ? clock(after.at) : clock(Date.now())}. ${key} is held.`, state: null, note: "It's in Needs you. Answer it with start to resume." };
  }
  if (res.exit === 2) return { ...base, tone: 'warn', title: `${key} is no longer in the queue`, state: null, note: 'It may have finished. The Workers list is current.' };
  // Held, or exit 0: the command ended the worker, whatever went wrong after.
  if (held || res.exit === 0) {
    return { ...base, tone: 'warn', title: `${key}'s worker has ended, but not cleanly`,
      state: held ? '◆ held' : `now ${after?.state ?? 'not readable'}`, note: 'Any uncommitted work is still in its worktree.' };
  }
  // Changed but not held: a pass may have finished it first, or the stop ended it as the queue moved.
  if (!after || after.state !== before?.state) {
    return { ...base, tone: 'warn', title: `${key} changed while the stop ran`, state: `now ${after?.state ?? 'not readable'}`,
      note: 'Its worker may have ended already. If it did, any uncommitted work is still in its worktree.' };
  }
  return { ...base, tone: 'warn', title: `queue.mjs stop ${res.exit === 11 ? 'refused' : 'failed'} (exit ${res.exit})`, state: null,
    note: 'Nothing was changed. The Workers list is current.' };
}

// One worker's stop: { phase: 'idle' | 'confirm' | 'busy', result, ask, cancel, stop, clear }. `done(result)`
// hears each result.
function useStop(w, get, done) {
  const [phase, setPhase] = useState('idle');
  const [result, setResult] = useState(null);
  const clear = useCallback(() => { setResult(null); setPhase('idle'); }, []);
  const ask = () => { setResult(null); setPhase('confirm'); };
  const cancel = () => setPhase('idle');
  const stop = async () => {
    setPhase('busy');
    let o;
    try {
      const r = await get(`${ticketUrl(w.slug, w.key)}/stop`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      let body = null;
      try { body = await r.json(); } catch { /* no body */ }
      o = stopOutcome(w.key, body ?? { error: { message: `The server answered ${r.status} with nothing Desk could read, so whether it stopped is not known. The Workers list is current.` } });
    } catch { o = stopOutcome(w.key, null); }
    setResult(o);
    setPhase('idle');
    done?.(o);
  };
  return { phase, result, ask, cancel, stop, clear };
}

// The inline two-step confirm, the busy line and the result, under the button that opened it.
function StopPanel({ w, s, back }) {
  const keep = useRef(null);
  useEffect(() => { if (s.phase === 'confirm') keep.current?.focus(); }, [s.phase]);
  const cancel = () => { s.cancel(); back?.current?.focus(); };
  if (s.phase === 'confirm') {
    return (
      <div role="group" aria-label={`Stop ${w.key}`} data-stop-confirm="" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }}
        className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-3 text-[13px] leading-[19px]">
        <p className="m-0 font-semibold">Stop {w.key} and hold it?</p>
        <p className="m-0 text-muted-fg">Ends its worker, commits any uncommitted work on its branch and holds {w.key}. Nothing is lost: answer its held item with start and a new worker picks up on the same branch.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" ref={keep} onClick={cancel}>Keep running</Button>
          <WriteButton variant="destructive" onClick={s.stop}>Stop and hold</WriteButton>
          <span className="text-xs text-muted-fg">Esc keeps it running.</span>
        </div>
        <p className="m-0 text-xs text-muted-fg">Runs: <code className="font-mono">queue.mjs stop {w.key}</code></p>
      </div>
    );
  }
  if (s.phase === 'busy') return <p role="status" className="m-0 text-[12.5px] text-muted-fg">Committing its work. The stream stays open until the worker ends.</p>;
  const r = s.result;
  if (!r) return null;
  return (
    <div role={r.tone === 'ok' ? 'status' : 'alert'} data-stop-result={r.tone}
      className={`flex flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-[13px] leading-[19px] ${r.tone === 'ok' ? 'border-done-bd bg-done-bg' : 'border-needs-bd bg-needs-bg'}`}>
      <p className="m-0 font-semibold">{r.title}</p>
      {r.out && <pre data-stop-out="" className="m-0 font-mono text-xs whitespace-pre-wrap break-words">{r.out}</pre>}
      {r.state && <p className="m-0">{r.state}</p>}
      {r.note && <p className="m-0">{r.note}</p>}
    </div>
  );
}

// The trigger: `Stop…` on a row,`Stop worker…` in the live view; while the stop runs, `Stopping <KEY>…`.
function StopButton({ w, s, label, variant, trigger }) {
  if (s.phase === 'busy') return <Button variant={variant} disabled aria-busy="true">Stopping {w.key}…</Button>;
  return <WriteButton variant={variant} ref={trigger} aria-expanded={s.phase === 'confirm'} onClick={s.phase === 'confirm' ? s.cancel : s.ask}>{label}</WriteButton>;
}
// A held worker's state line: "held by you at 10:14 · 4/9 Verify".
const heldLine = (o, label) => [`held by you${o.at ? ` at ${clock(o.at)}` : ''}`, (o.stage ?? label) && stageName(o.stage ?? label)].filter(Boolean).join(' · ');

// When a worker last did anything: the newest of its log's mtime and the events read from it.
const lastOf = (w, log) => Math.max(ms(w?.log_at) ?? 0, log?.logAt ?? 0, log?.lastAt ?? 0) || null;
// The stage a worker is at, as its row and its live view both read it: the log's latest, else the list's.
const stageLabel = (w, log) => log?.stage?.label ?? w?.stage?.label ?? null;
// A worker paused at a usage limit (its `usage_paused`), as its row and its live view word it: { limit, resumes, by }.
// "5-hour limit", "resumes 16:10", "at 16:10"; a reset on another day "resumes Sun 21:00", "on Sun 21:00",
// and a week or more away "resumes 05 Dec 21:00"; with no reset time "resumes when the limit lifts", and
// a window Desk can't name is the "usage limit".
function pauseWords(p, now) {
  const at = ms(p.resets_at);
  // resetOf says a bare time for a reset today, a weekday with it within the week, and then the date alone.
  const day = at == null ? null : resetOf(at, now);
  const text = day == null || day.includes(':') ? day : `${day} ${clock(at)}`;
  const when = text == null ? null : [text.includes(' ') ? 'on' : 'at', text];
  return { limit: `${windowWord(p.type) ?? 'usage'} limit`, resumes: `resumes ${when ? when[1] : 'when the limit lifts'}`, by: when ? when.join(' ') : 'when the limit lifts' };
}
// "Paused on the 5-hour limit of ben@studia.example. It resumes by itself at 16:10 and picks up where it left off."
const pauseNote = (w, now) => {
  const s = pauseWords(w.usage_paused, now);
  return `Paused on the ${s.limit}${w.subscription ? ` of ${w.subscription}` : ''}. It resumes by itself ${s.by} and picks up where it left off.`;
};

// Whether it may be stuck (§7.1): no activity for STUCK_MS and a log that has not grown for STUCK_PASSES
// passes. A worker paused at a usage limit is waiting, not stuck.
const stuckFor = (w, log, now) => {
  if (w?.usage_paused) return null;
  const last = lastOf(w, log);
  return (w?.idle_passes ?? 0) >= STUCK_PASSES && last != null && now - last > STUCK_MS ? now - last : null;
};

// ---- the list ----

const NOT_REPORTED = 'Not reported yet';
const GHOST = 'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium hover:bg-muted';
const OUTLINE = 'inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted';

// Two lines of a cell, each cut to its column with the whole text in a tooltip, so every row is as tall as
// every other and a longer or shorter value moves nothing.
const Two = ({ sub, title, children }) => (
  <div title={title} className="min-w-0">
    <div className="flex h-5 items-center gap-1.5"><span className="min-w-0 truncate">{children}</span></div>
    <div className="h-[18px] truncate text-xs leading-[18px] text-muted-fg tabular-nums">{sub}</div>
  </div>
);

// What a worker last showed: held, paused, maybe stuck, or how long ago it last did anything. Each opens
// with its own mark, all one width.
function Signal({ w, log, now, label, held, stuck }) {
  const mark = 'inline-flex w-3 shrink-0 justify-center';
  if (held) return <Two sub={<span data-state-line="">{heldLine(held, label)}</span>} title={heldLine(held, label)}><span className="font-medium text-needs">◆ held</span></Two>;
  if (w.usage_paused) {
    const s = pauseWords(w.usage_paused, now);
    return (
      <div data-state-line="" data-pause-note={pauseNote(w, now)} title={pauseNote(w, now)} className="min-w-0">
        <div className="flex h-5 items-center gap-1.5"><span className={`${mark} text-muted-fg`} role="img" aria-label="paused"><Icon name="pause" size={12} /></span>
          <span className="min-w-0 truncate"><span className="font-medium">Paused</span> · {s.limit}</span></div>
        <span className="sr-only"> · </span>
        <div className="h-[18px] truncate text-xs leading-[18px] text-muted-fg">{s.resumes}</div>
      </div>
    );
  }
  if (stuck != null) {
    const quiet = `No activity for ${Math.floor(stuck / 60000)} min`;
    return <Two sub={quiet} title={`${quiet}. It may be stuck.`}><span className="inline-flex items-center gap-1.5 font-medium text-needs"><span className={mark}><Icon name="hourglass" size={12} /></span>May be stuck</span></Two>;
  }
  const last = lastOf(w, log);
  return <Two sub={null}><span className={`${mark} mr-1.5 text-run`} role="img" aria-label="running">●</span><span className="tabular-nums">{last != null ? ago(now - last) : 'No signal yet'}</span></Two>;
}

// In a narrow window the ticket's title gives room to the stage and to when a pause ends.
const COLS = [{ name: 'Worker', w: 9 }, { name: 'Repository', w: 11 }, { name: 'Ticket', w: 23, narrow: 17 }, { name: 'Stage', w: 14, narrow: 15 },
  { name: 'Signal', w: 20, narrow: 23 }, { name: 'Executor', w: 13, narrow: 14 }, { name: 'Actions', w: 10, narrow: 11, hidden: true }];

// `held` is the stop that held this worker, while the window has seen no newer run of it; `stopped` hears
// each stop's result.
function Row({ w, log, now, open, openTicket, repoLink, get, held, stopped }) {
  const label = stageLabel(w, log);
  const since = ms(log?.stage?.at) ?? ms(w.stage?.at);
  const start = ms(w.spawned_at);
  const stuck = held ? null : stuckFor(w, log, now);
  const s = useStop(w, get, stopped);
  const trigger = useRef(null);
  const title = w.title ?? 'Title not reported';
  const model = [modelWord(log?.model) ?? modelWord(w.model) ?? 'Model unknown', log?.effort ?? w.effort ?? 'effort unknown'].join(' · ');
  const subscription = w.subscription ?? 'Subscription unknown';
  return (
    <tbody data-worker={w.key} data-stuck={stuck != null ? '' : undefined} data-held={held ? '' : undefined} data-paused={!held && w.usage_paused ? '' : undefined}>
      <tr onClick={open} className={`h-16 cursor-pointer hover:bg-subtle ${ROW}`}>
        <th scope="row" className={`${CELL} truncate text-left font-normal`}><TextLink onClick={open} title={`Open ${w.key}'s live view`}>{w.key}</TextLink></th>
        <td className={`${CELL} truncate`}>{repoLink}</td>
        <td className={CELL}>
          <Two title={title} sub={start != null ? `${took(now - start)} total` : 'Start not reported'}>
            {openTicket ? <TextLink className="max-w-full truncate" onClick={openTicket}>{title}</TextLink> : title}
          </Two>
        </td>
        <td className={CELL}><Two title={label ? stageName(label) : NOT_REPORTED} sub={since != null ? `${took(now - since)} in stage` : label ? 'Start not reported' : null}><span data-stage="">{label ? stageName(label) : NOT_REPORTED}</span></Two></td>
        <td className={CELL} key={held ? 'held' : w.usage_paused ? 'paused' : stuck != null ? 'stuck' : 'live'} data-signal=""><Signal w={w} log={log} now={now} label={label} held={held} stuck={stuck} /></td>
        <td className={CELL}><Two title={`${model} · ${subscription}`} sub={subscription}>{model}</Two></td>
        {/* A worker that may be stuck has no Stop here: Look closer opens the live view, whose Stop is the place to stop it (§7.1). */}
        <td className={`${CELL} text-right`} onClick={(e) => e.stopPropagation()}>
          {stuck != null ? <TextLink onClick={open}>Look closer</TextLink> : !held && !w.base_fix && <StopButton w={w} s={s} label="Stop…" variant="ghost" trigger={trigger} />}
        </td>
      </tr>
      {(s.phase !== 'idle' || s.result) && <tr><td colSpan={COLS.length} className="px-2.5 pb-3"><StopPanel w={w} s={s} back={trigger} /></td></tr>}
    </tbody>
  );
}

// "No worker is running. 17 tickets are ready in desk-skills, and the next pass is at 10:11." (§7.3)
export function idleLine(read) {
  const ready = (read?.ready ?? []).filter((r) => r.count > 0);
  if (!ready.length) return 'No worker is running. Nothing is ready to start.';
  const [first, ...rest] = ready;
  const where = [`${plural(first.count, 'ticket')} ${first.count === 1 ? 'is' : 'are'} ready in ${first.repo}`, ...rest.map((r) => `${r.count} in ${r.repo}`)];
  return `No worker is running. ${listed(where)}${read.next_pass_at ? `, and the next pass is at ${clock(read.next_pass_at)}` : ''}.`;
}

// "7 running · machine cap 30 · 27.5 GiB free"; with workers paused at a usage limit, "3 running · 24 paused · …".
// `workers` is the list read, counted where the snapshot has no figure yet.
function headerLine(m, workers) {
  const running = m?.running ?? workers.length;
  const paused = Math.min(running, m?.paused ?? workers.filter((w) => w.usage_paused).length);
  return [runningSplit(running, paused, `${running} running`), m && `machine cap ${m.cap ?? 'unknown'}`, m?.avail_gib != null && `${Number(m.avail_gib).toFixed(1)} GiB free`].filter(Boolean).join(' · ');
}

const idOf = (w) => `${w.slug}/${w.key}`;

// The stop `o` that held a worker, while it is still the run the stop ended: { ...o } or null. `listedW` is
// the worker as the list has it now. Once the list has dropped it (`o.gone`), a listed worker is a new run:
// spawned_at is kept across restarts, so it cannot tell them apart.
const heldOf = (o, listedW) => (o?.held && !(listedW && o.gone) ? o : null);
// Marks each stop whose worker the list `read` no longer has as gone, and returns the ids of those listed
// again after being gone, each a new run: (stops, read) -> { gone: [ids], back: [ids] }.
function stopsMoved(stops, read) {
  if (!Array.isArray(read?.workers)) return { gone: [], back: [] };
  const ids = new Set(read.workers.map(idOf));
  const all = Object.entries(stops).filter(([, o]) => o);
  return { gone: all.filter(([id, o]) => !ids.has(id) && !o.gone).map(([id]) => id), back: all.filter(([id, o]) => ids.has(id) && o.gone).map(([id]) => id) };
}

// The rows held for a list not read yet: as many as the snapshot says are running, within reason.
const HELD_ROWS = 12;

// Every repo's workers, or only `repo`'s.
function List({ read, repo, snapshot, sized, go, get, reload, routes, Events }) {
  const now = useNow();
  const filter = useFilter('workers-filter');
  // Each stop this window ran, by worker id: { w, gone, ...its result }. A worker its stop held keeps its
  // row, shown held, once the list no longer has it; one listed again is a new run, with a fresh row (`runs`).
  const [stops, setStops] = useState({});
  const [runs, setRuns] = useState({});
  const listed = read?.workers ?? [];
  useEffect(() => {
    const { gone, back } = stopsMoved(stops, read);
    if (!gone.length && !back.length) return;
    setStops((was) => {
      const next = { ...was };
      for (const id of gone) if (next[id]) next[id] = { ...next[id], gone: true };
      for (const id of back) delete next[id];
      return next;
    });
    if (back.length) setRuns((was) => Object.fromEntries([...Object.entries(was), ...back.map((id) => [id, (was[id] ?? 0) + 1])]));
  }, [read, stops]);
  const workers = [...listed, ...Object.values(stops).filter((o) => o.held).map((o) => o.w).filter((w) => !listed.some((x) => idOf(x) === idOf(w)))];
  const logs = useWorkerStream(listed.map(idOf), Events);
  const stopped = (w) => (o) => { setStops((was) => ({ ...was, [idOf(w)]: { ...o, w } })); reload?.(); };
  const inRepo = workers.filter((w) => !repo || w.repo === repo);
  const stageOf = (w) => { const label = stageLabel(w, logs[idOf(w)]); return label ? stageName(label) : NOT_REPORTED; };
  const shown = inRepo.filter((w) => filter.keeps([w.key, w.repo, w.title, stageOf(w), w.model, w.subscription], stageOf(w)));
  const machine = snapshot?.machine;
  const expected = Math.min(HELD_ROWS, (repo ? snapshot?.repos?.find((r) => r.name === repo)?.running : machine?.running) ?? 0);
  const free = machine?.avail_gib == null ? null : `${Number(machine.avail_gib).toFixed(1)} GiB`;
  const repos = useRepoNames(snapshot, listed, repo, sized);
  const idle = !read || read.error || inRepo.length ? null : workers.length ? `No worker is running in ${repo}.` : idleLine(read);
  return (
    <div className="flex min-h-full flex-col">
      <BoardHead title="Workers" line={headerLine(machine, listed)} url="/api/workers" retry={reload ?? undefined} data-header-line="" />
      <div className={`flex grow flex-col gap-4 pb-6 ${GUTTER}`}>
        <RepoTabs label="Workers by repository" all="All workers" base="/workers" repos={repos} current={repo} go={go} />
        <Filters noun="workers" by="stage" filter={filter} groups={inRepo.map(stageOf)} n={read && !read.error ? shown.length : null} />
        {read?.error && <Unanswered error={read.error} retry={reload ?? undefined} />}
        {!read && !expected && <Hold className="h-9 w-full" />}
        {idle && <p key={idle} data-idle="" className="m-0 rounded-lg border border-border bg-card p-4 text-center text-[13.5px] text-muted-fg">{idle}</p>}
        {inRepo.length > 0 && !shown.length && <NoMatches clear={filter.clear} />}
        {(shown.length > 0 || (!read && expected > 0)) && (
          <BoardTable label="Workers" cols={COLS}>
            {!read && <tbody data-held-rows="">{Array.from({ length: expected }, (_, i) => <tr key={i} className={`h-16 ${ROW}`}><td colSpan={COLS.length} className={CELL}><Hold className="h-5 w-full" /></td></tr>)}</tbody>}
            {shown.map((w) => <Row key={`${idOf(w)}#${runs[idOf(w)] ?? 0}`} w={w} log={logs[idOf(w)]} now={now} open={() => go(workerPath(w.repo, w.key))} get={get}
              repoLink={<RepoLink name={w.repo} snapshot={snapshot} routes={routes} go={go} />} openTicket={routes.ticket && !w.base_fix ? () => go(ticketPath(w.repo, w.key)) : null}
              held={heldOf(stops[idOf(w)], listed.find((x) => idOf(x) === idOf(w)))} stopped={stopped(w)} />)}
          </BoardTable>
        )}
        {/* Under rows not read yet it would be pushed down as they arrive, and its links move with the figure
            before them: it waits for both reads, and is drawn afresh when either changes. */}
        {read && sized && (
          <Afresh by={`${read.error} ${shown.length} ${idle} ${free}`}>
            <p data-capacity="" className="m-0 text-[13px] text-muted-fg">
              Running counts describe this snapshot. {free ? `Host headroom is ${free}.` : 'Host headroom is unknown.'}
              {routes.health && <> <TextLink data-place="capacity" onClick={() => go('/health')}>Check capacity →</TextLink></>}
              {routes.models && <> <TextLink data-place="routing" onClick={() => go(ROUTING)}>See what each ticket waits for →</TextLink></>}
            </p>
          </Afresh>
        )}
      </div>
    </div>
  );
}

// ---- one worker ----

function Stages({ label, times }) {
  const cur = stageAt(label);
  return (
    <ol aria-label="Stages" className="m-0 flex list-none items-start gap-1 p-0">
      {STAGES.map(([id, name], i) => {
        const state = cur < 0 ? 'f' : i < cur ? 'd' : i === cur ? 'c' : 'f';
        return (
          <li key={id} data-stage={id} aria-current={state === 'c' ? 'step' : undefined} className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
            <i className={`block h-[5px] rounded-sm ${state === 'f' ? 'bg-border' : 'bg-focus'}`} />
            {/* A stage newly done gains a mark before its name, so its name is drawn afresh. */}
            <span key={state} title={`${id} ${name}`} className={`truncate ${state === 'f' ? 'text-muted-fg' : 'font-medium'}`}>{state === 'd' ? '✓ ' : ''}{id} {name}</span>
            <span className="font-mono text-[11px] text-muted-fg">{times[id] ? clock(times[id]) : ' '}</span>
          </li>
        );
      })}
    </ol>
  );
}

// What happened to a worker, oldest first: its start, then each stage it reported with the time it took.
// `at` is null for a stage whose start was not reported.
function eventsOf(w, label, times, now, held) {
  const start = ms(w?.spawned_at);
  const rows = STAGES.flatMap(([id, name]) => (ms(times[id]) != null ? [{ id, at: ms(times[id]), name: `${id}/9 ${name}` }] : []));
  if (start != null) rows.push({ id: 'spawned', at: start, name: 'Spawned', said: [w.port ? `port ${w.port}` : 'port unknown', w.subscription ?? 'subscription unknown'].join(' · ') });
  rows.sort((a, b) => a.at - b.at);
  const cur = stageId(label);
  if (cur && ms(times[cur]) == null) rows.push({ id: cur, at: null, name: stageName(label), said: 'Start not reported' });
  return rows.map((r, i) => {
    if (r.said) return r;
    const next = rows.slice(i + 1).find((x) => x.at != null);
    return { ...r, said: next ? `${took(next.at - r.at)} in stage` : w && !held ? `${took(now - r.at)} so far${w.usage_paused ? ', paused now' : ''}` : 'Last stage reported' };
  });
}

const EVENT_COLS = [{ name: 'Time', w: 22 }, { name: 'Event', w: 37 }, { name: 'Evidence', w: 41 }];
// The events in a box of one height, kept at the newest, so one that arrives moves nothing under it.
function EventTable({ rows, pending }) {
  const box = useRef(null);
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [rows.length]);
  return (
    <BoardTable label="Events" cols={EVENT_COLS} ref={box} role="region" aria-label="Worker events" tabIndex={0} data-events="" className="h-44 overflow-y-auto">
      {/* A stage read later can stand between two rows, so new rows are drawn afresh. */}
      <tbody key={rows.map((r) => r.id).join()}>
        {rows.map((r) => (
          <tr key={r.id} className={ROW} data-event={r.id}>
            <td className={`${CELL} tabular-nums`}>{r.at != null ? clock(r.at) : 'Not reported'}</td>
            <td className={CELL}>{r.name}</td>
            <td className={`${CELL} truncate tabular-nums`} title={r.said}>{r.said}</td>
          </tr>
        ))}
        {!rows.length && <tr className={ROW}><td colSpan={EVENT_COLS.length} className={`${CELL} text-muted-fg`}>{pending ? <Hold className="h-5 w-full" /> : 'No events reported yet'}</td></tr>}
      </tbody>
    </BoardTable>
  );
}

const TOOL_ICON = { Bash: 'square-terminal', Edit: 'pencil', MultiEdit: 'pencil', Write: 'pencil', NotebookEdit: 'pencil', Agent: 'bot', Task: 'bot',
  Read: 'file-text', Grep: 'search', Glob: 'search', WebSearch: 'search' };

// One tool call's card: its name and input, then its result's body once opened, read from the server.
// Memoised: the stream keeps up to KEEP events and re-renders on each one and every second, and a
// kept event, its output and `base`/`get` keep their identity, so only the cards that changed render.
const ToolCard = memo(function ToolCard({ e, out, running, base, get }) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(null);
  const [all, setAll] = useState(false);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !body && out) read();
  };
  const reread = () => { setBody(null); read(); };
  const read = async () => {
    try {
      const r = await get(`${base}/log?at=${out.offset}&round=${out.round ?? 1}`);
      const b = await r.json();
      setBody(r.ok ? { text: (b.results ?? []).find((x) => x.id === e.id)?.text ?? b.results?.[0]?.text ?? '', truncated: b.results?.some((x) => x.truncated) }
        : { error: b?.error?.message ?? "The output can't be read." });
    } catch { setBody({ error: "The server didn't answer, so the output can't be read." }); }
  };
  const lines = body?.text != null ? body.text.split('\n') : [];
  const shown = all ? lines : lines.slice(0, OUTPUT_LINES);
  return (
    <div data-tool={e.name} className="rounded-lg border border-border bg-card text-[13px]">
      <button type="button" aria-expanded={out ? open : undefined} disabled={!out} onClick={toggle}
        className="flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[12.5px] font-medium enabled:hover:bg-muted">
        <span className="text-muted-fg"><Icon name={TOOL_ICON[e.name] ?? 'square-terminal'} size={14} /></span>
        {e.name}<span className="min-w-0 truncate font-normal text-muted-fg">{e.summary}</span>
        {/* These end at the right, or follow words cut to fit, so they are drawn afresh as the result arrives. */}
        {e.added != null && <span key={`added ${!!out}`} className="text-done">+{e.added}</span>}
        {e.removed != null && <span key={`removed ${!!out}`} className="text-fail">−{e.removed}</span>}
        <span className="grow" />
        {out ? <span key="result" className={out.error ? 'text-fail' : 'text-done'}>{out.error ? '✕' : '✓'} {plural(out.lines, 'line')}</span> : running && <span key="running" className="text-muted-fg">running</span>}
        {out && <Icon name="chevron-right" size={14} className={`text-muted-fg ${open ? 'rotate-90' : ''}`} />}
      </button>
      {open && (
        <div data-output="" className="rounded-b-lg border-t border-border bg-subtle px-3 py-2 font-mono text-xs leading-[18px] text-muted-fg">
          {!body ? <Hold className="h-3 w-[60%]" /> : body.error ? <Unanswered error={body.error} retry={reread} /> : (
            <>
              <pre className="m-0 whitespace-pre-wrap break-words">{shown.join('\n')}</pre>
              {lines.length > shown.length && <button type="button" className="mt-1 text-foreground underline-offset-2 hover:underline" onClick={() => setAll(true)}>Show {plural(lines.length - shown.length, 'more line')}</button>}
              {all && body.truncated && <p className="m-0 mt-1">The rest is in the log file.</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
});

const Divider =({ children }) => (
  <div data-marker="" className="flex items-center gap-2.5 text-xs text-muted-fg before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{children}</div>
);

// The divider a round starts with, offering every round before it, whether this window saw it or the
// server reads it from its kept log.
function RoundDivider({ round, at, w, shownRounds, showRound }) {
  const before = Array.from({ length: Math.max(0, round - 1) }, (_, i) => i + 1);
  return (
    <Divider>
      Round {round}{w?.fix_try != null ? ` · fix try ${w.fix_try}` : ''}{at ? ` started ${clock(at)}` : ''}
      {before.map((n) => <span key={n}> · <button type="button" data-place={`round-${n}`} className="underline" aria-expanded={shownRounds.has(n)} onClick={() => showRound(n)}>{shownRounds.has(n) ? 'Hide' : 'Show'} round {n}</button></span>)}
    </Divider>
  );
}

// The cards of one round's events.
function Cards({ events, w, base, get, thinking, shownRounds, showRound }) {
  const outs = useMemo(() => new Map(events.filter((e) => e.kind === 'output').map((e) => [e.id, e])), [events]);
  const lastTool = events.findLast?.((e) => e.kind === 'tool');
  return events.map((e) => {
    const k = e.seq;
    switch (e.kind) {
      case 'text': return <p key={k} className="m-0 text-sm leading-[22px] whitespace-pre-wrap">{e.text}</p>;
      case 'thinking': return thinking ? <p key={k} data-thinking="" className="m-0 text-[13px] leading-5 text-muted-fg italic whitespace-pre-wrap">{e.text}</p> : null;
      case 'tool': return <ToolCard key={k} e={e} out={outs.get(e.id)} running={e === lastTool && !outs.get(e.id)} base={base} get={get} />;
      case 'tools': return <div key={k} data-tools="" className="px-3 font-mono text-xs text-muted-fg">▸ +{plural(e.n, 'tool call')}{e.names?.length ? ` (${e.names.join(', ')})` : ''}</div>;
      // A divider is centred, so one that says more of its worker once the list is read is drawn afresh.
      case 'spawn': return <Divider key={`${k} ${w?.port} ${w?.subscription}`}>{[`Spawned${e.at ? ` ${clock(e.at)}` : ''}`, w?.port && `port ${w.port}`, w?.subscription].filter(Boolean).join(' · ')}</Divider>;
      case 'preflight': return <Divider key={k}>Preflight{e.at ? ` ${clock(e.at)}` : ''}</Divider>;
      case 'stage': return <Divider key={k}>Stage {stageName(e.label)}{e.at ? ` · ${clock(e.at)}` : ''}</Divider>;
      case 'rotated': return <RoundDivider key={`${k} ${w?.fix_try}`} round={e.round} at={e.at} w={w} shownRounds={shownRounds} showRound={showRound} />;
      case 'result': return (
        <div key={k} data-result="" className={`rounded-lg border px-4 py-3 text-[13px] ${e.ok ? 'border-done-bd bg-done-bg' : 'border-fail-bd bg-fail-bg'}`}>
          {e.ok ? '✓ Finished' : '✕ Ended with an error'}{e.duration_ms != null ? ` in ${took(e.duration_ms)}` : ''}{e.cost_usd != null ? ` · $${Number(e.cost_usd).toFixed(2)} notional` : ''}
        </div>
      );
      default: return null;
    }
  });
}

// What the worker is doing now, for the hero line: { lead, rest }.
function nowLine(log, label, now) {
  const st = STAGES[stageAt(label)];
  const lead = st ? st[2] : 'Working';
  const evs = (log?.events ?? []).filter((e) => !e.limit);
  const lastTool = evs.findLast?.((e) => e.kind === 'tool');
  const done = lastTool && evs.some((e) => e.kind === 'output' && e.id === lastTool.id);
  const last = evs.findLast?.((e) => e.kind === 'text' || e.kind === 'tool');
  if (last?.kind === 'tool' && !done) {
    const at = ms(last.at);
    const p = log.progress?.[last.id];
    const secs = p != null ? p : at != null ? (now - at) / 1000 : null;
    return { lead, rest: `running ${last.name === 'Bash' ? last.summary : `${last.name} ${last.summary}`}${secs != null ? ` (${took(secs * 1000) === '0m' ? `${Math.floor(secs)}s` : took(secs * 1000)})` : ''}` };
  }
  if (last?.kind === 'text') return { lead, rest: last.text.split('\n').find((l) => l.trim()) ?? '' };
  return { lead, rest: 'between steps' };
}

// Is it stuck? (§7.2): { verdict, tone }.
function stuckVerdict(w, log, now) {
  if (w?.usage_paused) {
    const s = pauseWords(w.usage_paused, now);
    return { text: `Paused · ${s.limit} · ${s.resumes}`, tone: 'text-muted-fg', icon: 'pause' };
  }
  const stuck = stuckFor(w, log, now);
  if (stuck != null) return { text: `May be stuck: no activity for ${Math.floor(stuck / 60000)} min, ${plural(w.idle_passes, 'idle pass')}.`, tone: 'text-needs', icon: 'hourglass' };
  const last = lastOf(w, log);
  if ((w?.idle_passes ?? 0) > 0 || (last != null && now - last > 2 * 60 * 1000)) return { text: 'Slow but working.', tone: 'text-foreground', icon: 'hourglass' };
  return { text: 'Working.', tone: 'text-done', icon: 'circle-check' };
}

function Facts({ rows }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
      {rows.map(([dt, dd]) => [<dt key={`${dt}t`} className="text-muted-fg">{dt}</dt>, <dd key={`${dt}d`} className="m-0 min-w-0 truncate tabular-nums">{dd}</dd>])}
    </dl>
  );
}

// One worker's live view: the stage stepper, what it is doing, its stream and its facts. `embedded` is
// the ticket page's Live tab, under the ticket's own header.
// `converse`, where given, is Open conversation about this worker, `openTicket` opens its ticket's page and
// `health` the Health screen.
export function WorkerLive({ slug, repo, ticket, get, go, Events, embedded = false, title = null, workers = null, reload = null, converse = null, openTicket = null, health = null }) {
  const now = useNow();
  const own = useWorkers(get, 0, workers);
  const read = own.read;
  const listedW = (read?.workers ?? []).find((x) => x.slug === slug && x.key === ticket) ?? null;
  // The stop this view ran: { w, gone, ...its result }. The worker it held keeps its facts, shown held,
  // until the list has it again as a new run, which clears the stop and its result.
  const [stop, setStop] = useState(null);
  const held = heldOf(stop, listedW);
  const w = listedW ?? (held ? stop.w : null);
  const s = useStop(w ?? { slug, key: ticket }, get, (o) => { setStop({ ...o, w }); (reload ?? own.reload)(); });
  const { clear } = s;
  useEffect(() => {
    if (!stop) return;
    const { gone, back } = stopsMoved({ [`${slug}/${ticket}`]: stop }, read);
    if (gone.length) setStop((was) => (was ? { ...was, gone: true } : was));
    if (back.length) { setStop(null); clear(); }
  }, [read, stop, clear]);
  const trigger = useRef(null);
  const id = `${slug}/${ticket}`;
  const logs = useWorkerStream(slug ? [id] : [], Events);
  const log = logs[id];
  const base = ticketUrl(slug, ticket);
  const label = stageLabel(w, log);
  const times = { ...(w?.stage?.label ? { [stageId(w.stage.label)]: w.stage.at } : {}), ...(log?.stages ?? {}) };
  const [thinking, setThinking] = useState(false);
  const [follow, setFollow] = useState(true);
  const [seen, setSeen] = useState(0);
  const [shownRounds, setShownRounds] = useState(() => new Set());
  // Earlier rounds this window did not see, read from the server: { [n]: { events } | { error } | { reading } }.
  const [fetched, setFetched] = useState({});
  const box = useRef(null);
  const arrived = log?.arrived ?? 0;
  // Follow keeps the newest event in view; scrolling up, or the Follow button, turns it off.
  useLayoutEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight; }, [follow, arrived]);
  const stopFollowing = useCallback(() => { setFollow(false); setSeen(arrived); }, [arrived]);
  const onScroll = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const bottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    if (!bottom && follow) stopFollowing(); else if (bottom && !follow) setFollow(true);
  }, [follow, stopFollowing]);
  const fresh = follow ? 0 : Math.max(0, arrived - seen);
  const rounds = log?.rounds ?? [];
  const inMemory = (n) => rounds.find((r) => r.round === n && r.events.length) ?? null;
  // Every shown round neither in memory nor read yet is read, so one a reconnect's backfill drops from
  // memory is read too.
  useEffect(() => {
    const want = [...shownRounds].filter((n) => !fetched[n] && !rounds.some((r) => r.round === n && r.events.length));
    if (!want.length) return;
    setFetched((f) => ({ ...f, ...Object.fromEntries(want.map((n) => [n, { reading: true }])) }));
    for (const n of want) {
      (async () => {
        let got;
        try {
          const r = await get(`${base}/rounds/${n}`);
          const b = await r.json();
          got = r.ok ? { events: (b.events ?? []).map((e, i) => ({ ...e, seq: `r${n}.${i}` })) } : { error: b?.error?.message ?? `Round ${n} can't be read.` };
        } catch { got = { error: `The server didn't answer, so round ${n} can't be read.` }; }
        setFetched((f) => ({ ...f, [n]: got }));
      })();
    }
  }, [shownRounds, rounds, fetched, get, base]);
  const showRound = (n) => {
    // Opening a round whose read failed reads it again.
    if (!shownRounds.has(n) && fetched[n]?.error) setFetched((f) => { const g = { ...f }; delete g[n]; return g; });
    setShownRounds((was) => { const s = new Set(was); if (s.has(n)) s.delete(n); else s.add(n); return s; });
  };
  const err = log?.error;
  const doing = !err && log?.backfilled && !log.waiting ? nowLine(log, label, now) : null;
  const paused = w?.usage_paused && !held ? pauseNote(w, now) : null;
  const verdict = stuckVerdict(w, log, now);
  const last = lastOf(w, log);
  const canStop = !!w && !held && !w.base_fix;
  // A fact of the worker's own, a dash until the list is read or where it has no such worker.
  const fact = (v) => (w ? v ?? 'Unknown' : '—');
  const cardProps = { w, base, get, thinking, shownRounds, showRound };

  return (
    <div className="flex min-h-full flex-col">
      {!embedded && <BoardHead title="Workers" line={null} url="/api/workers" retry={reload ?? own.reload} />}
      <div className={`flex flex-col gap-3.5 pb-6 ${embedded ? 'pt-4' : ''} ${GUTTER}`}>
        {!embedded && <nav aria-label="Breadcrumb" className="flex"><TextLink onClick={() => go(`/workers/${encodeURIComponent(repo)}`)}>← {repo} workers</TextLink></nav>}
        {/* As tall as its buttons whether or not it has any, so ones the list brings move nothing under it. */}
        <div data-worker-head="" className="flex min-h-7 flex-wrap items-start gap-x-2.5 gap-y-2">
          {!embedded && (
            <div className="flex min-h-7 flex-wrap items-center gap-2.5">
              <h2 className="m-0 text-[13px] font-medium">{openTicket && !w?.base_fix ? <TextLink data-place="ticket" title={`Open ${ticket}'s page`} onClick={openTicket}>{ticket}</TextLink> : ticket}</h2>
              {held ? <span data-state-line="" className="text-[13px]"><Tag tone="warn">◆ held</Tag> <span className="text-needs">{heldLine(held, label)}</span></span>
                : w?.usage_paused ? <Tag data-worker-state="">Paused</Tag>
                  : w ? <Tag data-worker-state="">Running</Tag> : read && <Tag data-worker-state="">{read.error ? 'Unknown' : 'Not running'}</Tag>}
            </div>
          )}
          {(w && !w.base_fix) || s.result || converse ? (
            // They end at the right, so Stop's room is held until the list is read, and they are drawn afresh where it has no Stop.
            <Afresh by={!read || canStop} className={`max-w-full ${embedded ? '' : 'ml-auto'}`}><section aria-label="Actions" className={`flex min-w-0 flex-col gap-2 ${embedded ? '' : 'items-end'}`}>
              {embedded && held && <p data-state-line="" className="m-0 text-[13px] font-medium text-needs">◆ held <span className="font-normal">{heldLine(held, label)}</span></p>}
              <div className="flex flex-wrap items-center gap-2">
                {converse && <button type="button" className={OUTLINE} onClick={converse}>Open conversation about this worker</button>}
                {canStop && <StopButton w={w} s={s} label="Stop worker…" variant="outline" trigger={trigger} />}
                {!read && <Button variant="outline" disabled aria-hidden="true" data-held-stop="" className="invisible">Stop worker…</Button>}
              </div>
              <div data-stop-panel="" className="max-w-[640px] empty:hidden"><StopPanel w={w ?? { slug, key: ticket }} s={s} back={trigger} /></div>
            </section></Afresh>
          ) : null}
        </div>
        <section aria-label="Stage" className="flex flex-col gap-3 rounded-lg border border-border bg-subtle px-4 py-3.5">
          <h2 data-stage-title="" className="m-0 truncate text-[17px] leading-6 font-semibold tracking-tight" title={w?.title ?? title ?? undefined}>{[label ? stageName(label) : 'Stage not reported yet', w?.title ?? title].filter(Boolean).join(' · ')}</h2>
          <Stages label={label} times={times} />
          <p className="m-0 text-xs text-muted-fg">{STAGE_NOTE}</p>
          {/* One line, its room held whether or not there is anything to say yet, so what is under it stays put. */}
          <div data-hero-room="" className="h-9">
            {paused ? <p key="paused" data-hero="" data-pause-note="" title={paused} className="m-0 truncate rounded-md bg-needs-bg px-3.5 py-2 text-[13px] leading-5 text-needs">{paused}</p>
              : doing && <p key={doing.lead} data-hero="" title={`${doing.lead}: ${doing.rest}`} className="m-0 truncate py-2 text-[13px] leading-5"><b className="font-semibold">{doing.lead}:</b> {doing.rest}</p>}
          </div>
        </section>
        <EventTable rows={eventsOf(w, label, times, now, held)} pending={!read && !log?.backfilled} />
        <section aria-label="Live log" className="relative flex min-h-0 flex-col rounded-lg border border-border bg-card">
          <div className="flex items-center gap-2 rounded-t-lg border-b border-border bg-subtle px-2.5 py-1.5">
            <button type="button" aria-pressed={follow} className={follow ? `${OUTLINE} bg-secondary` : OUTLINE} onClick={() => (follow ? stopFollowing() : setFollow(true))}><Icon name="arrow-down-to-line" size={14} />Follow</button>
            <button type="button" data-place="thinking" aria-pressed={thinking} className={GHOST} onClick={() => setThinking((t) => !t)}>{thinking ? 'Hide thinking' : 'Show thinking'}</button>
          </div>
          <div aria-live="polite" className="sr-only">{label ? `Stage ${stageName(label)}. ` : ''}{verdict.text}</div>
          {/* One height, read or not, so its events move nothing under it. */}
          <div ref={box} data-stream="" onScroll={onScroll} className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3.5 py-3.5" style={{ height: embedded ? '70vh' : '50vh' }}>
            {err ? (
              <div role="alert" className="flex items-start gap-2 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px]">
                <Icon name="file-x" size={14} className="mt-0.5" />
                <div className="flex min-w-0 grow flex-col gap-1.5">
                  <span>Can't read {err.file} ({err.reason}). Open it in Terminal:</span>
                  <code className="rounded-md bg-background px-2 py-1 font-mono text-xs select-all">tail -f {err.path}</code>
                </div>
              </div>
            ) : !log?.backfilled ? <span data-log-pending="" className="block"><Hold className="h-9 w-full" /></span>
              : log.waiting && !log.events.length ? (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-4 py-3.5 text-[13.5px]">
                  <span>{NO_LOG_YET}</span><Hold className="h-3 w-[70%]" /><Hold className="h-3 w-[45%]" />
                </div>
              ) : (
                <>
                  {[...shownRounds].sort((a, b) => a - b).map((n) => {
                    const got = inMemory(n) ?? fetched[n];
                    return (
                      <div key={`round${n}`} data-round={n} className="flex flex-col gap-3 opacity-80">
                        <Divider>Round {n}</Divider>
                        {got?.events ? <Cards events={got.events} {...cardProps} />
                          : got?.error ? <Unanswered error={got.error} retry={() => setFetched((f) => { const g = { ...f }; delete g[n]; return g; })} />
                            : <span data-round-pending={n} className="block"><Hold className="h-9 w-full" /></span>}
                      </div>
                    );
                  })}
                  {/* The round's own divider once the kept events no longer start with it. */}
                  {log.round > 1 && !log.events.some((e) => e.kind === 'rotated') && <RoundDivider key={`${w?.fix_try}`} round={log.round} at={log.roundAt} w={w} shownRounds={shownRounds} showRound={showRound} />}
                  <Cards events={log.events} {...cardProps} />
                </>
              )}
          </div>
          {fresh > 0 && (
            <button type="button" data-place="latest" className={`${OUTLINE} absolute bottom-4 left-1/2 -translate-x-1/2 shadow-sm`} onClick={() => setFollow(true)}>Jump to latest ↓ ({fresh} new)</button>
          )}
        </section>
        <section aria-labelledby={`stuck-${id}`} className="flex flex-col gap-2.5 rounded-lg border border-border bg-subtle px-4 py-3.5">
          <h3 id={`stuck-${id}`} className="m-0 text-sm font-semibold">Is it stuck?</h3>
          <p data-verdict="" className={`m-0 flex items-center gap-1.5 text-[13px] font-medium ${verdict.tone}`}><Icon name={verdict.icon} size={14} />{verdict.text}</p>
          {/* Fixed columns, so a fact that arrives late moves none beside it. */}
          <div className="grid grid-cols-2 gap-x-8 gap-y-2">
            <Facts rows={[
              ['Last activity', last != null ? ago(now - last) : 'None yet'], ['Idle passes', fact(w?.idle_passes)],
              ['Model', [modelWord(log?.model) ?? modelWord(w?.model) ?? 'Unknown', `effort ${log?.effort ?? w?.effort ?? 'unknown'}`].join(' · ')],
              ['Subscription', fact(w?.subscription)],
            ]} />
            <Facts rows={[
              ['Port', <span className="font-mono">{fact(w?.port)}</span>],
              ['Session', <span className="font-mono text-xs">{log?.session ?? 'Not reported yet'}</span>],
              ['Log', <span className="font-mono text-xs" title={w?.log ?? undefined}>{fact(w?.log)}</span>],
            ]} />
          </div>
          {health && <div><TextLink data-place="health" onClick={health}>Check health →</TextLink></div>}
        </section>
      </div>
    </div>
  );
}

// /workers, /workers/<repo> and /workers/<repo>/<KEY>: <repo> is the snapshot's repos[].name. A worker's view opens the
// Start sheet on its ticket beside it (Open conversation about this worker), once the Conversations
// route exists; forking the worker's own session is the conversation transcript's to add.
export function Workers({ path, go, snapshot, sized = snapshot != null, routes = {}, get = (u, o) => fetch(u, o), Events = globalThis.EventSource }) {
  const [, , name, key] = path.split('/').map(decoded);
  // Read again as a worker starts, ends, pauses at a usage limit or resumes from one.
  const { read, reload } = useWorkers(get, `${snapshot?.machine?.running ?? ''}/${snapshot?.machine?.paused ?? ''}`);
  const [starting, setStarting] = useState(null);
  if (name && key) {
    const repo = (snapshot?.repos ?? []).find((r) => r.name === name);
    if (!repo) return <p className="p-5 text-sm text-muted-fg">No repo named {name} is set up in desk.</p>;
    const id = `${repo.slug}/${key}`;
    const converse = routes.conversations && startsOn(key) ? () => setStarting(id) : null;
    // Keyed by worker, so another worker's live view starts with none of this one's rounds or reads.
    return (
      <div className="flex min-h-full">
        <div className="flex min-w-0 grow flex-col">
          <WorkerLive key={id} slug={repo.slug} repo={name} ticket={key} get={get} go={go} Events={Events} workers={read} reload={reload} converse={converse} openTicket={routes.ticket ? () => go(ticketPath(name, key)) : null} health={routes.health ? () => go('/health') : null} />
        </div>
        {converse && starting === id && <StartPanel slug={repo.slug} ticket={key} snapshot={snapshot} get={get} go={go} onClose={() => setStarting(null)} />}
      </div>
    );
  }
  return <List read={read} repo={name || null} snapshot={snapshot} sized={sized} go={go} get={get} reload={reload} routes={routes} Events={Events} />;
}
