// Workers (screen-spec §7): the grid of running workers at /workers, and one worker's live view at
// /workers/<repo>/<KEY>, which is also the ticket page's Live tab. The running workers come from GET
// /api/workers, and their logs from the server's worker stream (GET /api/events?watch=…,
// desk-ui-worker.mjs), which reads a log only while a window watches it. A tool result's body is read
// only when its card is opened (GET …/tickets/<KEY>/log?at=). The one write is Stop (§7.2 Actions):
// POST …/tickets/<KEY>/stop, which runs queue.mjs stop <KEY> through the server's write path.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Hold, ResourceStamp, Unanswered } from './loading.jsx';
import { StartPanel, startsOn } from './conversations.jsx';
import { Icon } from './icons.jsx';
import { Button, WriteButton, clock } from './system.jsx';
import { resetOf, windowWord } from './usage-figures.js';
import { listed, plural, runningSplit, stageName } from './words.js';
import { rememberAnswer, savedBody, useSaved } from './resources.js';

export const NO_LOG_YET = 'Preflight: getting the worktree and subscription ready. The log starts when the worker does.';
const STAGE_NOTE = "desk-ticket's stages. The PR opens at 7/9. Merging comes after, from the merge driver, not the worker.";
// A worker is shown as maybe stuck once its log has not grown for STUCK_PASSES passes and nothing has
// happened in it for STUCK_MS (§7.1).
const STUCK_MS = 10 * 60 * 1000;
const STUCK_PASSES = 2;
const TLOG_LINES = 4;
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
const ms = (iso) => { const t = Date.parse(iso ?? ''); return Number.isNaN(t) ? null : t; };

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
      const r = await get(`/api/repos/${encodeURIComponent(w.slug)}/tickets/${encodeURIComponent(w.key)}/stop`, {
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

// The trigger: `Stop…` on a tile, `Stop worker…` in the live view; while the stop runs, `Stopping <KEY>…`.
function StopButton({ w, s, label, variant, trigger }) {
  if (s.phase === 'busy') return <Button variant={variant} disabled aria-busy="true">Stopping {w.key}…</Button>;
  return <WriteButton variant={variant} ref={trigger} aria-expanded={s.phase === 'confirm'} onClick={s.phase === 'confirm' ? s.cancel : s.ask}>{label}</WriteButton>;
}
// A held worker's state line: "held by you at 10:14 · 4/9 Verify".
const heldLine = (o, label) => [`held by you${o.at ? ` at ${clock(o.at)}` : ''}`, (o.stage ?? label) && stageName(o.stage ?? label)].filter(Boolean).join(' · ');

// When a worker last did anything: the newest of its log's mtime and the events read from it.
const lastOf = (w, log) => Math.max(ms(w?.log_at) ?? 0, log?.logAt ?? 0, log?.lastAt ?? 0) || null;
// A worker paused at a usage limit (its `usage_paused`), as its card words it: { limit, resumes, by }.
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
const modelLine = (w, log) => [modelWord(log?.model) ?? modelWord(w?.model), log?.effort ?? w?.effort, w?.subscription].filter(Boolean).join(' · ');

// ---- the grid ----

// A stepper of desk-ticket's ten numbered stages, the current one solid.
function Mini({ label }) {
  const n = Number.parseInt(String(label ?? ''), 10);
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-0.5">
      {Array.from({ length: 10 }, (_, i) => <i key={i} className={`block h-1.5 w-1 rounded-[1px] ${i < n ? 'bg-run opacity-55' : i === n ? 'bg-run' : 'bg-border'}`} />)}
    </span>
  );
}

// The last few lines of activity, as the tile's mono log draws them: [class, text]. The usage limit's
// own message and the results that end a session at it are left out: the card says a pause in its own words.
function tlog(log, n = TLOG_LINES) {
  const out = [];
  for (const e of log?.events ?? []) {
    if (e.limit) continue;
    if (e.kind === 'tool') out.push(['tool', `▸ ${e.name}  ${e.summary}`]);
    else if (e.kind === 'tools') out.push(['tool', `▸ +${plural(e.n, 'tool call')}`]);
    else if (e.kind === 'output') out.push([e.error ? 'err' : 'ok', `  ${e.error ? '✕' : '✓'} ${plural(e.lines, 'line')} of output`]);
    else if (e.kind === 'text') out.push(['say', e.text.split('\n').find((l) => l.trim()) ?? '']);
    else if (e.kind === 'preflight') out.push(['', 'desk_preflight']);
    else if (e.kind === 'spawn') out.push(['', `desk_spawn  stage ${e.stage ?? '?'}${modelWord(e.model) ? ` · ${modelWord(e.model)}` : ''}`]);
    else if (e.kind === 'result') out.push([e.ok ? 'ok' : 'err', e.ok ? '✓ finished' : '✕ ended with an error']);
  }
  return out.slice(-n);
}
const TLOG = { tool: 'text-foreground', ok: 'text-done', err: 'text-fail', say: 'font-sans text-[12.5px] text-foreground', '': '' };
// A paused tile keeps this many lines from before the limit, in the box's own muted colour, above its pause note.
const PAUSED_LINES = 2;
const TLOG_PAUSED = { say: 'font-sans text-[12.5px]' };
const GHOST = 'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium hover:bg-muted';
const OUTLINE = 'inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted';

// `held` is the stop that held this worker, while the window has seen no newer run of it; `stopped` hears
// each stop's result.
function Tile({ w, log, now, open, get, held, stopped }) {
  const label = log?.stage?.label ?? w.stage?.label;
  const since = ms(log?.stage?.at) ?? ms(w.stage?.at);
  const start = ms(w.spawned_at);
  const stuck = held ? null : stuckFor(w, log, now);
  const last = lastOf(w, log);
  // Paused at a usage limit: the same tile, with a pause glyph and its limit and resume time for the live marks.
  const paused = !held && w.usage_paused ? w.usage_paused : null;
  const pausedText = paused ? ` · ${pauseWords(paused, now).limit} · ${pauseWords(paused, now).resumes}` : '';
  const lines = tlog(log, paused ? PAUSED_LINES : TLOG_LINES);
  const s = useStop(w, get, stopped);
  const trigger = useRef(null);
  // A stuck tile has no Stop of its own: Look closer opens the live view, whose Stop is the place to stop it (§7.1).
  const canStop = !held && !w.base_fix && stuck == null;
  return (
    <article data-worker={w.key} data-stuck={stuck != null ? '' : undefined} data-held={held ? '' : undefined} data-paused={paused ? '' : undefined}
      className={`flex min-w-0 flex-col gap-2.5 rounded-lg border bg-card px-4 py-3.5 ${stuck != null ? 'border-needs-bd shadow-[0_0_0_1px_var(--color-needs-bd)]' : 'border-border'}`}>
      <div className="flex items-center gap-2">
        {/* The running and paused marks take the same width, so a pause leaves the key where it is, and each is drawn
            afresh, as they differ in height. */}
        {held ? <span key="held" className="text-needs" aria-label="held">◆ held</span>
          : paused ? <span key="paused" className="flex w-3 shrink-0 justify-center text-muted-fg" role="img" aria-label="paused"><Icon name="pause" size={12} /></span>
            : <span key="running" className="flex w-3 shrink-0 justify-center text-run" aria-label="running">●</span>}
        <span className="shrink-0 font-mono font-semibold">{w.key}</span>
        <span className="max-w-[40%] shrink-0 truncate text-[12.5px] text-muted-fg" title={w.repo}>{w.repo}</span>
        {/* The stage ends the line and is cut where there is no room, so a longer or shorter one moves nothing. */}
        <Mini label={label} />
        <span className="min-w-0 truncate text-[12.5px]">{label ? stageName(label) : 'stage not reported yet'}</span>
      </div>
      <div className="-mt-1 text-xs text-muted-fg tabular-nums">
        {[since != null && `${took(now - since)} in stage`, start != null && `${took(now - start)} total`].filter(Boolean).join(' · ')}
      </div>
      {/* Held at TLOG_LINES lines of 18 px, plus the box's 18 px of padding and border, so a log arriving moves no tile.
          A pause note keeps to the two lines PAUSED_LINES leaves it, with room held above it for lines not read yet. */}
      <div data-tlog="" style={{ minHeight: TLOG_LINES * 18 + 18 }} className="flex flex-col rounded-md border border-faint bg-subtle px-2.5 py-2 font-mono text-xs leading-[18px] text-muted-fg">
        {lines.length ? lines.map(([cls, text], i) => <div key={i} className={`truncate whitespace-pre ${(paused ? TLOG_PAUSED : TLOG)[cls] ?? ''}`}>{text}</div>)
          : !paused && <div className="font-sans text-[12.5px]">{log?.error ? `Can't read ${log.error.file} (${log.error.reason}).` : log?.backfilled ? 'Nothing logged yet.' : <span data-log-pending="" className="block"><Hold className="h-3 w-[70%]" /></span>}</div>}
        {paused && <div data-pause-note="" title={pauseNote(w, now)} style={{ marginTop: (PAUSED_LINES - lines.length) * 18 }} className="line-clamp-2 font-sans text-[12.5px]">{pauseNote(w, now)}</div>}
      </div>
      {/* Each form of the last line opens with its own mark, so each is drawn afresh in the other's place. */}
      {held ? (
        <div key="held" className="flex items-center gap-1.5 text-xs">
          <span data-state-line="" className="text-needs">{heldLine(held, label)}</span>
          <span className="grow" /><button type="button" className={GHOST} onClick={open}>Open</button>
        </div>
      ) : stuck != null ? (
        <div key="stuck" className="flex items-center gap-1.5 text-[12.5px] text-needs">
          {/* Two lines of it are no taller than the button beside them, so a longer time that wraps grows no tile. */}
          <Icon name="hourglass" size={14} /><span key={Math.floor(stuck / 60000)} className="min-w-0 leading-[14px]">{`No activity for ${Math.floor(stuck / 60000)} min. It may be stuck.`}</span>
          <span className="grow" /><button type="button" className={OUTLINE} onClick={open}>Look closer</button>
        </div>
      ) : (
        <div key={paused ? 'paused' : 'live'} className="flex items-center gap-1.5 text-xs">
          {paused ? (
            <>
              <span className="flex shrink-0 text-muted-fg" aria-hidden="true"><Icon name="pause" size={12} /></span>
              <span data-state-line="" className="shrink-0 text-muted-fg"><span className="font-medium text-foreground">Paused</span>{pausedText}</span>
            </>
          ) : (
            <>
              <span className="size-[7px] shrink-0 rounded-full bg-done" aria-hidden="true" />
              {/* As wide as "last activity 1440 min ago", so a newer time leaves the model where it is. */}
              <span className="min-w-36 shrink-0 whitespace-nowrap text-done tabular-nums">{last != null ? `last activity ${ago(now - last)}` : 'no activity yet'}</span>
            </>
          )}
          {/* Drawn afresh as a pause's words before it change. */}
          <span key={`model${pausedText}`} className="min-w-0 grow truncate text-muted-fg">{modelLine(w, log) && <>· {modelLine(w, log)}</>}</span>
          {canStop && <StopButton w={w} s={s} label="Stop…" variant="ghost" trigger={trigger} />}
          <button type="button" className={GHOST} onClick={open}>Open</button>
        </div>
      )}
      <StopPanel w={w} s={s} back={trigger} />
    </article>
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
  return [runningSplit(running, paused, `${running} running`), m?.cap != null && `machine cap ${m.cap}`, m?.avail_gib != null && `${Number(m.avail_gib).toFixed(1)} GiB free`].filter(Boolean).join(' · ');
}

const workerPath = (w) => `/workers/${encodeURIComponent(w.repo)}/${encodeURIComponent(w.key)}`;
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

function Grid({ read, snapshot, go, get, reload, Events }) {
  const now = useNow();
  // Each stop this window ran, by worker id: { w, gone, ...its result }. A worker its stop held keeps its
  // tile, shown held, once the list no longer has it; one listed again is a new run, with a fresh tile (`runs`).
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
  return (
    <div className="flex min-h-full flex-col">
      <header className="flex min-h-14 items-center gap-3 border-b border-border px-5">
        <h1 className="m-0 text-lg font-semibold tracking-tight">Workers</h1><ResourceStamp url="/api/workers" retry={reload ?? undefined} />
        <span data-header-line="" className="text-[13px] text-muted-fg tabular-nums">{headerLine(snapshot?.machine, listed)}</span>
      </header>
      <div className="flex grow flex-col gap-4 p-5">
        {read?.error && <Unanswered error={read.error} retry={reload ?? undefined} />}
        {!read && <Hold className="h-9 w-full" />}
        {read && !read.error && !workers.length && <p data-idle="" className="m-0 rounded-lg border border-border bg-card p-4 text-center text-[13.5px] text-muted-fg">{idleLine(read)}</p>}
        {workers.length > 0 && (
          <div className="grid content-start gap-4 grid-cols-2 min-[1400px]:grid-cols-3">
            {workers.map((w) => <Tile key={`${idOf(w)}#${runs[idOf(w)] ?? 0}`} w={w} log={logs[idOf(w)]} now={now} open={() => go(workerPath(w))} get={get}
              held={heldOf(stops[idOf(w)], listed.find((x) => idOf(x) === idOf(w)))} stopped={stopped(w)} />)}
          </div>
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
            <i className={`block h-1 rounded-sm ${state === 'd' ? 'bg-run opacity-50' : state === 'c' ? 'bg-run' : 'bg-border'}`} />
            <span className={`truncate ${state === 'f' ? 'text-muted-fg' : 'font-medium'}`}>{state === 'd' ? '✓ ' : ''}{id} {name}</span>
            <span className="font-mono text-[11px] text-muted-fg">{times[id] ? clock(times[id]) : ' '}</span>
          </li>
        );
      })}
    </ol>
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
        {e.added != null && <span className="text-done">+{e.added}</span>}
        {e.removed != null && <span className="text-fail">−{e.removed}</span>}
        <span className="grow" />
        {out ? <span className={out.error ? 'text-fail' : 'text-done'}>{out.error ? '✕' : '✓'} {plural(out.lines, 'line')}</span> : running && <span className="text-muted-fg">running</span>}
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
      {before.map((n) => <span key={n}> · <button type="button" className="underline" aria-expanded={shownRounds.has(n)} onClick={() => showRound(n)}>{shownRounds.has(n) ? 'Hide' : 'Show'} round {n}</button></span>)}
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
      case 'spawn': return <Divider key={k}>{[`Spawned${e.at ? ` ${clock(e.at)}` : ''}`, w?.port && `port ${w.port}`, w?.subscription].filter(Boolean).join(' · ')}</Divider>;
      case 'preflight': return <Divider key={k}>Preflight{e.at ? ` ${clock(e.at)}` : ''}</Divider>;
      case 'stage': return <Divider key={k}>Stage {stageName(e.label)}{e.at ? ` · ${clock(e.at)}` : ''}</Divider>;
      case 'rotated': return <RoundDivider key={k} round={e.round} at={e.at} w={w} shownRounds={shownRounds} showRound={showRound} />;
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
      {rows.filter(([, v]) => v != null && v !== '').map(([dt, dd]) => [<dt key={`${dt}t`} className="text-muted-fg">{dt}</dt>, <dd key={`${dt}d`} className="m-0 min-w-0 truncate tabular-nums">{dd}</dd>])}
    </dl>
  );
}

// One worker's live view: the stage stepper, what it is doing, its stream and its facts. `embedded` is
// the ticket page's Live tab, under the ticket's own header.
// `converse`, where given, is Open conversation about this worker.
export function WorkerLive({ slug, repo, ticket, get, go, Events, embedded = false, title = null, workers = null, reload = null, converse = null }) {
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
  const base = `/api/repos/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticket)}`;
  const label = log?.stage?.label ?? w?.stage?.label ?? null;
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
  const hero = nowLine(log, label, now);
  const verdict = stuckVerdict(w, log, now);
  const last = lastOf(w, log);
  const err = log?.error;
  const cardProps = { w, base, get, thinking, shownRounds, showRound };

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex flex-col gap-2.5 border-b border-border px-5 pt-4 pb-3.5">
        {!embedded && (
          <>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12.5px] text-muted-fg">
              <button type="button" className="hover:text-foreground" onClick={() => go('/workers')}>Workers</button><Icon name="chevron-right" size={12} /><b className="font-medium text-foreground">{ticket}</b>
            </nav>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono text-xl font-semibold">{ticket}</span>
              {held ? <span data-state-line="" className="text-[13px] font-medium text-needs">◆ held <span className="font-normal">{heldLine(held, label)}</span></span>
                : w?.usage_paused ? <span className="flex items-center gap-1 text-[13px] font-medium text-muted-fg"><Icon name="pause" size={12} />paused</span>
                  : w ? <span className="text-[13px] font-medium text-run"><span aria-hidden="true">●</span> running</span> : read && <span className="text-[13px] text-muted-fg">not running</span>}
              <span className="text-[13px] text-muted-fg">{[repo, w?.title ?? title].filter(Boolean).join(' · ')}</span>
            </div>
          </>
        )}
        <Stages label={label} times={times} />
        <p className="-mt-1 mb-0 text-xs text-muted-fg">{STAGE_NOTE}</p>
        {w?.usage_paused && !held ? <p data-hero="" data-pause-note="" className="m-0 rounded-r-md border-l-3 border-l-border bg-subtle px-3.5 py-2 text-[15px] leading-6 text-muted-fg">{pauseNote(w, now)}</p>
          : !err && log?.backfilled && !log.waiting && (
            <p data-hero="" className="m-0 rounded-r-md border-l-3 border-l-run bg-run-bg px-3.5 py-2 text-[15px] leading-6"><b className="font-semibold">{hero.lead}:</b> {hero.rest}</p>
          )}
      </header>
      <div className="grid min-h-0 grow grid-cols-[1fr_340px]">
        <section className="relative flex min-h-0 flex-col gap-3 border-r border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <button type="button" aria-pressed={follow} className={follow ? `${OUTLINE} bg-secondary` : OUTLINE} onClick={() => (follow ? stopFollowing() : setFollow(true))}><Icon name="arrow-down-to-line" size={14} />Follow</button>
            <button type="button" aria-pressed={thinking} className={GHOST} onClick={() => setThinking((t) => !t)}>{thinking ? 'Hide thinking' : 'Show thinking'}</button>
          </div>
          <div aria-live="polite" className="sr-only">{label ? `Stage ${stageName(label)}. ` : ''}{verdict.text}</div>
          <div ref={box} data-stream="" onScroll={onScroll} className="flex min-h-0 grow flex-col gap-3 overflow-y-auto" style={{ maxHeight: embedded ? '70vh' : undefined }}>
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
                  {log.round > 1 && !log.events.some((e) => e.kind === 'rotated') && <RoundDivider round={log.round} at={log.roundAt} w={w} shownRounds={shownRounds} showRound={showRound} />}
                  <Cards events={log.events} {...cardProps} />
                </>
              )}
          </div>
          {fresh > 0 && (
            <button type="button" className={`${OUTLINE} absolute bottom-4 left-1/2 -translate-x-1/2 shadow-sm`} onClick={() => setFollow(true)}>Jump to latest ↓ ({fresh} new)</button>
          )}
        </section>
        <aside className="flex flex-col gap-3.5 px-5 py-4">
          <section className="rounded-lg border border-border bg-card">
            <h2 className="m-0 border-b border-border px-4 py-2.5 text-[13px] font-semibold">Is it stuck?</h2>
            <div className="flex flex-col gap-2 px-4 py-3">
              <p data-verdict="" className={`m-0 flex items-center gap-1.5 text-[15px] font-semibold ${verdict.tone}`}><Icon name={verdict.icon} />{verdict.text}</p>
              <Facts rows={[['Last activity', last != null ? ago(now - last) : 'none yet'], ['Idle passes', w ? String(w.idle_passes) : null]]} />
            </div>
          </section>
          <section className="rounded-lg border border-border bg-card px-4 py-3">
            <Facts rows={[
              ['Model', [modelWord(log?.model) ?? modelWord(w?.model), (log?.effort ?? w?.effort) && `effort ${log?.effort ?? w?.effort}`].filter(Boolean).join(' · ') || null],
              ['Subscription', w?.subscription], ['Port', w?.port && <span className="font-mono">{w.port}</span>],
              ['Session', log?.session && <span className="font-mono text-xs">{log.session}</span>],
              ['Log', w?.log && <span className="font-mono text-xs" title={w.log}>{w.log}</span>],
            ]} />
          </section>
          {(w && !w.base_fix) || s.result || converse ? (
            <section aria-label="Actions" className="flex flex-col gap-2">
              {embedded && held && <p data-state-line="" className="m-0 text-[13px] font-medium text-needs">◆ held <span className="font-normal">{heldLine(held, label)}</span></p>}
              {converse && <div><button type="button" className={OUTLINE} onClick={converse}>Open conversation about this worker</button></div>}
              {w && !held && !w.base_fix && <div><StopButton w={w} s={s} label="Stop worker…" variant="outline" trigger={trigger} /></div>}
              <StopPanel w={w ?? { slug, key: ticket }} s={s} back={trigger} />
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

// /workers and /workers/<repo>/<KEY>: <repo> is the snapshot's repos[].name. A worker's view opens the
// Start sheet on its ticket beside it (Open conversation about this worker), once the Conversations
// route exists; forking the worker's own session is the conversation transcript's to add.
export function Workers({ path, go, snapshot, routes = {}, get = (u, o) => fetch(u, o), Events = globalThis.EventSource }) {
  const [, , name, key] = path.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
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
          <WorkerLive key={id} slug={repo.slug} repo={name} ticket={key} get={get} go={go} Events={Events} workers={read} reload={reload} converse={converse} />
        </div>
        {converse && starting === id && <StartPanel slug={repo.slug} ticket={key} snapshot={snapshot} get={get} go={go} onClose={() => setStarting(null)} />}
      </div>
    );
  }
  return <Grid read={read} snapshot={snapshot} go={go} get={get} reload={reload} Events={Events} />;
}
