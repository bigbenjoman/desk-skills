// The Queue's writes (screen-spec §5.3, §5.5, §9.4), each one of desk's own commands run by the server
// (desk-ui.mjs): a move (queue.mjs move), the workers count (queue.mjs set-batch, as desk-q's workers
// command) and the supervisor (supervisor.mjs install | uninstall). Only a move is drawn before desk
// answers, and goes back to its place when desk refuses it; the others wait for the command's exit.
import { useEffect, useRef, useState } from 'react';
import { readsStarted } from './connection.jsx';
import { Icon } from './icons.jsx';
import { postJson } from './subscription-writes.jsx';
import { Button, clock, TypedConfirm, WriteButton } from './system.jsx';
import { plural } from './words.js';

// A queue lock refusal is tried again after RETRY_MS, RETRIES times, before Try again is offered.
export const RETRY_MS = 3000;
export const RETRIES = 2;
// How long the line saying where a moved ticket went stays under the header.
export const MOVED_MS = 4000;
// How long the workers stepper waits after the last click before it sets the count.
export const STAGE_MS = 1500;
export const KEEP_PLACE = 'Running tickets keep their place';

// What desk said when it refused (postJson's message), without the command's own name before it.
const refusalOf = (res) => res.message.replace(/^(queue|supervisor): /, '');

// Where a move put the ticket, from its row read after it, and why it may still not start sooner.
export function movedText(key, row) {
  const at = row?.pos ? `${key} is now ${row.pos === 1 ? 'first' : `at position ${row.pos}`}.` : `${key} moved.`;
  const waits = row?.holders?.length ? `${row.holders.join(', ')} (collides)` : row?.behind?.length ? row.behind.join(', ') : null;
  if (!waits) return at;
  return `${at} It still waits for ${waits}${/\d/.test(row.starts ?? '') ? `, so it starts at ${row.starts}` : ''}.`;
}

// A move to `to` (a position, or 'last', counted in the batch of `row`, the row moved or dropped on),
// drawn at once: { pending, note, alert, move, busy }. A refusal puts the row back; one because a pass
// held the queue lock is tried again RETRIES times first. One that took stays drawn where it went
// (`settled`) until the queue's `rows` are read again, or MOVED_MS passes, so the old order and its old
// places are never shown or moved from in between.
export function useMove(get, id, rows) {
  const [pending, setPending] = useState(null);
  const [note, setNote] = useState(null);
  const [alert, setAlert] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const timers = useRef([]);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; timers.current.forEach(clearTimeout); }, []);
  const later = (fn, ms) => { timers.current.push(setTimeout(fn, ms)); };
  useEffect(() => { setPending((p) => (p?.settled ? null : p)); }, [rows]);
  const move = async (key, to, row, tries = 0) => {
    setWaiting(false); setAlert(null); setNote(null);
    setPending({ key, to });
    const res = await postJson(get, `/api/repos/${encodeURIComponent(id)}/move`, { key, to, batch: row?.batch ?? null });
    if (!live.current) return;
    if (res.phase === 'done') {
      const done = { key, to, settled: true };
      setPending(done);
      later(() => setPending((p) => (p === done ? null : p)), MOVED_MS);
      const text = movedText(key, res.body?.row);
      setNote(text);
      later(() => setNote((n) => (n === text ? null : n)), MOVED_MS);
      return;
    }
    setPending(null);
    if (res.body?.lock && tries < RETRIES) {
      setWaiting(true);
      setAlert({ text: `Couldn't move ${key}: a pass holds the queue lock. Trying again in ${RETRY_MS / 1000} s.` });
      later(() => move(key, to, row, tries + 1), RETRY_MS);
      return;
    }
    const why = res.body?.lock ? 'a pass holds the queue lock.' : refusalOf(res);
    setAlert({ text: `Couldn't move ${key}: ${why}`, again: () => move(key, to, row) });
  };
  return { pending, note, alert, move, busy: !!pending || waiting };
}

// Rows as drawn while a move is pending: the moved one among its group's rows of its own batch, where
// queue.mjs move puts it (taken out of the order, then put in at `to`, so up and down alike).
export function placed(rows, pending) {
  const i = pending ? rows.findIndex((x) => x.key === pending.key && !x.kind) : -1;
  if (i < 0) return rows;
  const moved = rows[i];
  const rest = rows.filter((_, j) => j !== i);
  const peers = rest.filter((x) => !x.kind && x.group === moved.group && x.pos != null && (x.batch ?? null) === (moved.batch ?? null));
  const before = pending.to === 'last' ? null : peers.find((x) => (x.pos > moved.pos ? x.pos - 1 : x.pos) >= pending.to);
  const at = before ? rest.indexOf(before) : peers.length ? rest.indexOf(peers.at(-1)) + 1 : i;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

// The workers line under the header once desk has set the count.
export function workersSet({ n, running = 0, room = null, next_pass_at: next = null }) {
  const more = n - running;
  if (more <= 0) return `Workers set to ${n}.`;
  if (room != null && more > room) return `Workers set to ${n}. The machine has room for ${plural(room, 'more worker')}, so only ${room} can start.`;
  return `Workers set to ${n}. Up to ${more} more start at the next pass${next ? ` (${clock(next)})` : ''}.`;
}

// The width the stepper keeps with a cap of two digits, which its place takes while the queue is unread.
export const WORKERS_ROOM = 'min-w-44';

// The workers stepper (§5.5): each click stages a count, set STAGE_MS after the last or on Enter. 0 is a
// pause, asked in place first. Above the repo's cap + is off.
export function Workers({ get, id, controls, readAt }) {
  const { workers: current, cap } = controls;
  const [staged, setStaged] = useState(null);
  const [phase, setPhase] = useState(null);
  const timer = useRef(null);
  const live = useRef(true);
  // How many reads had gone out when desk answered that it set the count.
  const setAt = useRef(0);
  useEffect(() => () => { live.current = false; clearTimeout(timer.current); }, []);
  // A count set stays shown until a queue read that went out after it lands, then that read's count
  // shows, whatever it is: a count another writer set since is the one the next click builds on. A read
  // already on its way when desk answered may predate the write, so it does not count.
  useEffect(() => {
    if (phase?.kind === 'set' && staged != null && (staged === current || readAt > setAt.current)) setStaged(null);
  }, [current, readAt, staged, phase]);
  const value = staged ?? current;
  const send = async (n) => {
    setPhase({ kind: 'setting', text: `Setting workers to ${n}…` });
    const res = await postJson(get, `/api/repos/${encodeURIComponent(id)}/workers`, { n });
    if (!live.current) return;
    if (res.phase === 'done') { setAt.current = readsStarted(); setPhase({ kind: 'set', text: workersSet({ ...res.body, n }) }); return; }
    setStaged(null);
    setPhase({ kind: 'failed', text: `Couldn't set workers to ${n}: ${refusalOf(res)}` });
  };
  const apply = (n) => {
    clearTimeout(timer.current);
    if (n === current) { setStaged(null); setPhase(null); return; }
    if (n === 0) { setPhase({ kind: 'confirm' }); return; }
    send(n);
  };
  const stage = (n) => {
    setStaged(n); setPhase(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => apply(n), STAGE_MS);
  };
  const setting = phase?.kind === 'setting' || phase?.kind === 'confirm';
  const atCap = value >= cap;
  const step = (by, label, icon, off, why) => (
    <span className="inline-flex" title={why ?? undefined}>
      <WriteButton variant="ghost" aria-label={label} disabled={off || setting} onClick={() => stage(value + by)} className="w-7 justify-center px-0">
        <Icon name={icon} size={14} />
      </WriteButton>
    </span>
  );
  return (
    <div className={`flex flex-col items-end gap-1 ${WORKERS_ROOM}`} data-workers="">
      <div role="group" aria-label="Workers" className="flex items-center gap-1.5 text-[13px]"
        onKeyDown={(e) => { if (e.key === 'Enter' && staged != null) { e.preventDefault(); apply(value); } }}>
        <span className="text-muted-fg">Workers</span>
        <span className="inline-flex items-center rounded-md border border-border">
          {step(-1, 'Fewer workers', 'minus', value <= 0)}
          <output className="min-w-6 text-center font-medium tabular-nums" aria-live="polite">{value}</output>
          {step(1, 'More workers', 'plus', atCap, atCap ? `${cap} is this repo's cap. Change the cap in /desk-setup.` : null)}
        </span>
        {/* Room for two digits: the group ends at the right, so a wider cap would move it. */}
        <span className="text-muted-fg tabular-nums">of <span data-cap="" className="inline-block min-w-[2ch]">{cap}</span></span>
      </div>
      {phase?.kind === 'confirm' && (
        <div className="flex items-center gap-2 text-[12.5px]" data-confirm="workers">
          <span>Set workers to 0? Running workers finish; nothing new starts.</span>
          <WriteButton variant="primary" onClick={() => send(0)}>Pause new work</WriteButton>
          <Button variant="outline" onClick={() => { setStaged(null); setPhase(null); }}>Keep {current}</Button>
        </div>
      )}
      {phase && phase.kind !== 'confirm' && (
        <p role={phase.kind === 'failed' ? 'alert' : 'status'} data-workers-note=""
          className={`m-0 text-[12.5px] ${phase.kind === 'failed' ? 'text-fail' : 'text-muted-fg'}`}>{phase.text}</p>
      )}
    </div>
  );
}

// Turning the supervisor off or on (§9.4): off only once the repo's name is typed, on with no typing.
// { phase, ask, confirm, on }: `ask` opens the typed confirmation, which `confirm` draws. done(on) is told
// once the command has turned it on or off.
export function useSupervisor(get, slug, repo, needsYou, done = () => {}) {
  const [asking, setAsking] = useState(false);
  const [phase, setPhase] = useState(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const send = async (on, typed) => {
    setPhase({ kind: 'running', text: on ? 'Turning the supervisor on…' : 'Turning the supervisor off…' });
    const res = await postJson(get, `/api/repos/${encodeURIComponent(slug)}/supervisor`, on ? { on } : { on, confirm: typed });
    if (!live.current) return;
    if (res.phase === 'done') { setPhase({ kind: 'done', on, text: on ? 'Supervisor on. The first pass runs within 3 min.' : null }); done(on); return; }
    setPhase({ kind: 'failed', text: `Couldn't turn the supervisor ${on ? 'on' : 'off'}: ${refusalOf(res)}` });
  };
  const waiting = needsYou ? ` ${needsYou === 1 ? '1 item already waits' : `${needsYou} items already wait`} for you here.` : '';
  const confirm = asking ? (
    <TypedConfirm title={`Turn off the supervisor for ${repo}?`} word={repo} keep="Keep it running" confirm="Turn off supervisor"
      body={`No passes will run for ${repo}. Running workers finish, but nothing new starts and no one checks PRs until you turn it back on. A merge driver it started keeps merging green PRs until it is stopped.${waiting}`}
      runs="node ~/.claude/desk/bin/supervisor.mjs uninstall" onClose={() => setAsking(false)}
      onConfirm={(typed) => { setAsking(false); send(false, typed); }} />
  ) : null;
  return { phase, ask: () => setAsking(true), confirm, on: () => send(true) };
}

// A row's drag handle, shown on hover or focus, or "Moving…" while its move runs.
export function GripCell({ movable, moving, busy, onDragStart, onDragEnd }) {
  if (moving) return <span className="font-sans text-[11px] text-run">Moving…</span>;
  if (!movable) return null;
  return (
    <span draggable={!busy} onDragStart={onDragStart} onDragEnd={onDragEnd} aria-hidden="true" data-grip=""
      className={`mr-1 inline-flex text-muted-fg opacity-0 group-hover:opacity-100 group-focus:opacity-100 ${busy ? 'cursor-wait' : 'cursor-grab'}`}>
      <Icon name="grip-vertical" size={12} />
    </span>
  );
}
