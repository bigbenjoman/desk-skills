// Conversations (screen-spec §8.1, §8.4), route /conversations: every conversation, live first, then
// those ended today, then earlier ones. /conversations/start/<slug>/<KEY> is the Start sheet for a ticket,
// /conversations/<id> one conversation. A conversation runs on its repo's subscription and takes no
// worker slot; only while that subscription is at its limit does the sheet offer another, for that one
// conversation (POST /api/sessions login), and the repo's own Subscription row never changes here.
import { useEffect, useState } from 'react';
import { usePrefsContext } from './color-scheme.js';
import { waited } from './frame.jsx';
import { conversationPath, ticketPath } from './routes.js';
import { Button, WriteButton, clock, dayClock, dayTime } from './system.jsx';
import { useNow } from './usage-figures.js';

// A repo's name as the copy owns it: desk-skills’ subscription, studia-web’s subscription.
const owns = (name) => (name.endsWith('s') ? `${name}’` : `${name}’s`);
const WINDOW_SHORT = { five_hour: '5h', seven_day: '7d' };
// How long until `at`: 1d 22h, 5h 3m, 12m.
const untilText = (at, now) => waited(new Date(now).toISOString(), at);
const LIST_REFRESH_MS = 15000;

// The repo `slug` and the Claude subscription it runs on, from the snapshot's `subscriptions`
// (desk-q-model subscriptionsJson): { name, repo, sub, others }. `sub` is null where no subscription
// here is the one its row names; `others` are every other Claude subscription.
export function repoSubscription(snapshot, slug) {
  const subs = snapshot?.subscriptions;
  const repo = subs?.repos?.find((r) => r.slug === slug) ?? null;
  const name = snapshot?.repos?.find((r) => r.slug === slug)?.name ?? repo?.name ?? slug.split('__').pop();
  const sub = repo?.on ? subs?.claude?.find((s) => s.name === repo.on) ?? null : null;
  return { name, repo, sub, others: (subs?.claude ?? []).filter((s) => s !== sub) };
}

// A subscription's 7-day use as the sheet writes it, 100 while a limit holds it, or null unread.
const weekPct = (s) => (s?.limit ? 100 : s?.reading?.seven_day?.pct ?? null);
// A limit whose window desk could not tell (type `unknown`) names no window and no share.
const usedText = (s) => (s?.limit ? (WINDOW_SHORT[s.limit.type] ? `${WINDOW_SHORT[s.limit.type]} 100%` : 'window not known')
  : weekPct(s) == null ? '7d not read' : `7d ${weekPct(s)}%`);

// The subscriptions the at-limit sheet offers, recommended first: each not off, not at a limit of its
// own and, where the server said which a start may name (`startable`, names), one of those, the least
// used first; then the ones it cannot pick, each with why.
export function offered(others, startable = null) {
  const signedOut = (s) => Array.isArray(startable) && !startable.includes(s.name);
  const can = (s) => !s.off && !s.limit && !signedOut(s);
  const free = others.filter(can).sort((a, b) => (weekPct(a) ?? 101) - (weekPct(b) ?? 101));
  return [...free.map((s, i) => ({ s, ok: true, recommended: i === 0 })), ...others.filter((s) => !can(s)).map((s) => ({ s, ok: false, signedOut: signedOut(s) }))];
}

const PLACE = { desk: 'desk', terminal: 'terminal', iterm: 'terminal' };
const OPEN_IN = [{ id: 'desk', label: 'Desk (chat)' }, { id: 'terminal', label: 'Terminal' }, { id: 'phone', label: 'Phone' }];
const TAG = 'inline-flex h-5 items-center rounded-full px-2 text-[11.5px] font-medium text-muted-fg ring-1 ring-inset ring-border';

function RadioCard({ on, disabled = false, title, aside, recommended = false, children, onPick }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-disabled={disabled || undefined} onClick={disabled ? undefined : onPick}
      className={`flex items-start gap-3 rounded-lg border px-3 py-2 text-left ${on ? 'border-foreground' : 'border-border'} ${disabled ? 'cursor-not-allowed opacity-55' : on ? '' : 'hover:bg-subtle'}`}>
      <span aria-hidden="true" className={`mt-0.5 size-4 shrink-0 rounded-full border ${on ? 'border-4 border-foreground' : 'border-input'}`} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">{title}
          {recommended && <span className={TAG}>Recommended</span>}
          {aside && <span className="text-[12.5px] font-normal text-muted-fg">{aside}</span>}
        </span>
        <span className="text-[12.5px] text-muted-fg">{children}</span>
      </span>
    </button>
  );
}

// Where the conversation runs, from GET /api/sessions/start: the worktree, or why it starts in a copy.
function whereText(plan) {
  if (!plan.copy) return null;
  const who = { worker: 'A worker is', process: 'Another program is', conversation: 'Another conversation is' }[plan.busy] ?? 'Something is';
  return `${who} using this folder, so the conversation starts in a fresh copy: ${plan.folder}${plan.branch ? ` (${plan.branch})` : ''}.`;
}

// The Start sheet (§8.1): inline beside what it is about, never a dialog. `slug` and `ticket` say what
// the conversation is about; `onClose` is Keep reading, which starts nothing; `onStarted(conversation)`
// follows a start.
export function StartSheet({ slug, ticket, snapshot, get, onClose, onStarted }) {
  const now = useNow();
  const { prefs } = usePrefsContext();
  const [plan, setPlan] = useState(null);
  const [planFailed, setPlanFailed] = useState(false);
  const [openIn, setOpenIn] = useState(() => PLACE[prefs.conversations] ?? 'desk');
  const [pick, setPick] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const { name, repo, sub, others } = repoSubscription(snapshot, slug);
  const limit = sub?.limit ?? null;
  const choices = limit ? offered(others, plan?.startable) : [];
  // A pick the sheet can no longer offer (the plan, read since, says it is not signed in) falls back.
  const pickable = pick === 'wait' || choices.some((c) => c.ok && c.s.name === pick);
  const chosen = pickable ? pick : choices.find((c) => c.recommended)?.s.name ?? 'wait';
  const other = limit && chosen !== 'wait' ? others.find((s) => s.name === chosen) ?? null : null;
  const resetAt = limit?.at != null ? dayTime(limit.at) : null;
  const cap = snapshot?.machine?.cap;

  useEffect(() => { setOpenIn(PLACE[prefs.conversations] ?? 'desk'); }, [prefs.conversations]);
  useEffect(() => {
    let live = true;
    setPlan(null); setPlanFailed(false);
    (async () => {
      try {
        const r = await get(`/api/sessions/start?repo=${encodeURIComponent(slug)}${ticket ? `&ticket=${encodeURIComponent(ticket)}` : ''}`);
        if (r.status !== 200) throw new Error(String(r.status));
        const data = await r.json();
        if (live) setPlan(data);
      } catch { if (live) setPlanFailed(true); }
    })();
    return () => { live = false; };
  }, [get, slug, ticket]);

  const start = async () => {
    setBusy(true); setError(null);
    const body = { purpose: ticket ? (plan?.parked ? 'park' : 'ticket') : 'blank', repo: slug, ...(ticket ? { ticket } : {}), mode: 'chat', ...(other ? { login: other.email } : {}) };
    try {
      const r = await get('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => null);
      if (r.status === 201 && out?.id) { onStarted?.(out); return; }
      setError(out?.error?.message ?? `Desk's server didn't start it (${r.status}). Try again.`);
    } catch { setError("Desk's server didn't answer, so nothing started. Try again."); }
    setBusy(false);
  };

  const where = plan ? whereText(plan) : null;
  const folder = (
    <>
      <dt className="text-muted-fg">Folder</dt>
      <dd>
        <span data-where="">
          {plan ? (where ?? <span className="font-mono text-[12px]">{plan.folder}</span>)
            : planFailed ? <span className="text-muted-fg">Couldn't read where it runs from Desk's server.</span>
              : <span aria-busy="true" className="block h-4 w-48 animate-pulse rounded bg-muted" />}
        </span>
        {plan?.copy && plan.copies && (
          <span className="block text-[12.5px] text-muted-fg" data-copies="">{`The copy is made in ${plan.copies} and removed when the conversation ends.`}</span>
        )}
      </dd>
    </>
  );
  const waiting = limit && chosen === 'wait';
  const desk = openIn === 'desk';
  const runs = other ?? sub;
  // Start from: fresh, and while the ticket's worker runs, its session shown but not offered. The
  // at-limit sheet shows it only then, and otherwise the board's one line.
  const startFrom = (
    <div className="flex flex-col gap-2">
      <span id="start-from" className="text-xs font-medium text-muted-fg">Start from</span>
      <div role="radiogroup" aria-labelledby="start-from" className="flex flex-col gap-2">
        <RadioCard on title="Fresh, with the ticket's briefing" recommended>{`Starts clean with ${ticket}'s briefing${plan?.parked ? ' and the question it parked on' : ''}.`}</RadioCard>
        {plan?.worker && (
          <RadioCard on={false} disabled title="Continue the worker's session">The worker is still running. You can start fresh or wait until it stops.</RadioCard>
        )}
      </div>
    </div>
  );
  const openInRow = (
    <>
      <dt className="text-muted-fg">Open in</dt>
      <dd>
        <span role="radiogroup" aria-label="Open in" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          {OPEN_IN.map((o) => (
            <button key={o.id} type="button" role="radio" aria-checked={openIn === o.id} onClick={() => setOpenIn(o.id)}
              className={`h-6 rounded-[5px] px-2.5 text-[12.5px] ${openIn === o.id ? 'bg-background font-medium shadow-sm' : 'text-muted-fg hover:text-foreground'}`}>{o.label}</button>
          ))}
        </span>
      </dd>
    </>
  );
  const notes = (
    <>
      <p className="text-[12.5px] text-muted-fg" data-capacity="">
        {`Not counted in the machine's ${cap != null ? `${cap} ` : ''}worker slots.${runs ? ` Uses ${runs.name}'s usage window.` : ''}`}
      </p>
      {!desk && <p className="text-[12.5px] text-muted-fg" data-open-in="">Desk starts conversations in its own chat for now. Choose Desk (chat) to start this one.</p>}
    </>
  );
  const label = busy ? 'Starting…' : other ? `Start on ${other.email ?? other.label}` : waiting ? `Start after ${resetAt ?? 'the reset'}` : 'Start conversation';

  return (
    <section aria-labelledby="start-title" className="flex w-full max-w-[560px] flex-col gap-3.5 p-5" data-start-sheet="">
      <h2 id="start-title" className="text-base font-semibold tracking-tight">Start a conversation about {ticket ?? name}</h2>
      {limit ? (
        <>
          <div role="note" className="flex flex-col gap-0.5 rounded-md border border-needs-bd bg-needs-bg px-3 py-2 text-[13px]" data-limit="">
            <span className="font-medium">{`${owns(name)} subscription is at its limit`}</span>
            <span>{[sub.name, sub.email ?? sub.label, usedText(sub), limit.at != null ? `resets ${resetAt}, in ${untilText(limit.at, now)}` : null].filter(Boolean).join(' · ')}.</span>
          </div>
          <div className="flex flex-col gap-2">
            <span id="run-on" className="text-xs font-medium text-muted-fg">Run this conversation on</span>
            <div role="radiogroup" aria-labelledby="run-on" className="flex flex-col gap-2">
              {choices.map(({ s, ok, recommended, signedOut }) => (
                <RadioCard key={s.name} on={chosen === s.name} disabled={!ok} recommended={recommended} onPick={() => setPick(s.name)}
                  title={`${s.name} · ${s.email ?? s.label}`} aside={s.off ? 'off' : signedOut ? 'not signed in' : usedText(s)}>
                  {s.off ? 'Off: desk won’t pick it for new work.'
                    : s.limit ? `At its limit too${s.limit.at != null ? `, until ${dayTime(s.limit.at)}` : ''}.`
                      : signedOut ? 'Not signed in on this computer.'
                      : `This conversation only. ${name} stays on ${repo?.source === 'default' ? 'the default' : sub.name}, and its workers still wait for ${resetAt ?? 'its limit to lift'}.`}
                </RadioCard>
              ))}
              <RadioCard on={chosen === 'wait'} title="Wait for the reset" onPick={() => setPick('wait')}>
                {`Start on ${owns(name)} subscription after ${resetAt ?? 'its limit lifts'}.`}
              </RadioCard>
            </div>
          </div>
          {plan?.worker && startFrom}
          <dl className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
            {!plan?.worker && <><dt className="text-muted-fg">Start from</dt><dd>Fresh, with the ticket's briefing</dd></>}
            {folder}
            {openInRow}
          </dl>
          <p className="text-[12.5px] text-muted-fg">{`${owns(name)} pin doesn’t change. To move the whole repo, use Usage & costs.`}</p>
          {notes}
        </>
      ) : (
        <>
          {ticket && startFrom}
          <dl className="grid grid-cols-[76px_1fr] items-center gap-x-3 gap-y-1.5 text-[13px]">
            {folder}
            <dt className="text-muted-fg">Runs on</dt>
            <dd data-runs-on="">
              {sub ? <>{`${sub.name} · ${sub.email ?? sub.label}`}<span className="text-muted-fg">{` · ${owns(name)} subscription · ${usedText(sub)}`}</span></>
                : `${repo?.email && !repo.unread ? `${repo.email} · ` : ''}${owns(name)} subscription`}
            </dd>
            {openInRow}
          </dl>
          {weekPct(sub) > 85 && <p className="text-[12.5px] text-needs">{`This subscription is at ${weekPct(sub)}% of its 7-day window.`}</p>}
          {notes}
        </>
      )}
      {error && <p role="alert" className="rounded-md border border-fail-bd bg-fail-bg px-3 py-2 text-[13px]">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Keep reading</Button>
        <WriteButton variant="primary" disabled={busy || waiting || !desk || (!plan && !planFailed)} onClick={start}>{label}</WriteButton>
      </div>
    </section>
  );
}

// Whether the Start sheet can open on `ticket`: none (a conversation about the repo) or a tracker key, the
// only kind the server's start routes read (desk-ui.mjs KEY). A GitHub issue or slug ticket has none yet.
export const startsOn = (ticket) => ticket == null || /^[A-Z][A-Z0-9]+-\d+$/.test(ticket);

// The Start sheet as the right-side panel (§8): beside an Inbox item, a ticket page or a worker, so what
// the conversation is about stays in view. Keep reading closes it; a start opens the conversation.
export function StartPanel({ slug, ticket, snapshot, get, go, onClose }) {
  return (
    <aside data-start-panel="" className="flex w-[560px] shrink-0 flex-col overflow-auto border-l border-border bg-background">
      <StartSheet key={`${slug}/${ticket ?? ''}`} slug={slug} ticket={ticket} snapshot={snapshot} get={get} onClose={onClose}
        onStarted={(c) => go(conversationPath(c.id))} />
    </aside>
  );
}

// ---- the list ------------------------------------------------------------------------------------

const STATE = { starting: 'Starting…', waiting: 'Your turn', running: 'Working…', interrupted: 'Interrupted', exited: 'Stopped' };
const endOf = (c) => Date.parse(c.endedAt ?? c.lastActiveAt);

// The conversations in the list's order: live (newest started first), ended today, then earlier
// (each newest ended first). -> { live, today, earlier }
export function grouped(items, now = Date.now()) {
  const day = new Date(now).toDateString();
  const ended = items.filter((c) => c.state === 'ended').sort((a, b) => endOf(b) - endOf(a));
  return {
    live: items.filter((c) => c.state !== 'ended').sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)),
    today: ended.filter((c) => new Date(endOf(c)).toDateString() === day),
    earlier: ended.filter((c) => new Date(endOf(c)).toDateString() !== day),
  };
}

function Row({ c, name, on, now, onOpen }) {
  const live = c.state !== 'ended';
  const parts = [c.ticket ?? name, ...(c.ticket ? [name] : []), live ? STATE[c.state] ?? c.state : `ended ${dayClock(endOf(c), '')}`, ...(live ? [waited(c.startedAt, now)] : [])];
  return (
    <li>
      <button type="button" onClick={onOpen} aria-current={on ? 'true' : undefined} data-conversation={c.id}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] ${on ? 'bg-muted' : 'hover:bg-subtle'}`}>
        <span aria-hidden="true" className={live ? 'text-run' : 'text-muted-fg'}>{live ? '●' : '✓'}</span>
        <span className="truncate">{parts.join(' · ')}</span>
      </button>
    </li>
  );
}

// The routes under /conversations: { start: { slug, ticket } } or { id } or {}.
export function conversationAt(path) {
  const [, , a, b, c] = path.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  if (a === 'start' && b) return { start: { slug: b, ticket: c || undefined } };
  return a ? { id: a } : {};
}

// Every conversation, read when the route changes and again every LIST_REFRESH_MS while the screen is
// open, so one the broker ends moves out of Live.
function useSessions(get, path) {
  const [state, setState] = useState({ items: null, failed: false });
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const r = await get('/api/sessions');
        if (r.status !== 200) throw new Error(String(r.status));
        const data = await r.json();
        if (live) setState({ items: Array.isArray(data?.items) ? data.items : [], failed: false });
      } catch { if (live) setState((s) => ({ ...s, failed: true })); }
    };
    read();
    const timer = setInterval(read, LIST_REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, [get, path]);
  return state;
}

export function Conversations({ path, go, snapshot, get, routes }) {
  const now = useNow();
  const at = conversationAt(path);
  const { items, failed } = useSessions(get, path);
  const nameOf = (slug) => repoSubscription(snapshot, slug ?? '').name;
  const g = grouped(items ?? [], now);
  const shown = at.id ? (items ?? []).find((c) => c.id === at.id) ?? null : null;
  const close = () => {
    const s = at.start;
    go(s?.ticket && routes?.ticket ? ticketPath(nameOf(s.slug), s.ticket) : '/conversations');
  };
  const section = (title, list) => list.length > 0 && (
    <section aria-label={title} className="flex flex-col">
      <h2 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-fg">{title}</h2>
      <ul>{list.map((c) => <Row key={c.id} c={c} name={nameOf(c.repo)} on={c.id === at.id} now={now} onOpen={() => go(conversationPath(c.id))} />)}</ul>
    </section>
  );
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Conversations" className="flex w-80 shrink-0 flex-col overflow-auto border-r border-border">
        {items == null && !failed && <div aria-busy="true" aria-label="Loading" className="m-3 h-9 animate-pulse rounded-md bg-muted" />}
        {failed && <p role="alert" className="m-3 text-[13px] text-muted-fg">Couldn't read conversations from Desk's server. It tries again every few seconds.</p>}
        {items?.length === 0 && <p className="m-3 text-[13px] text-muted-fg">No conversations yet.</p>}
        {section('Live', g.live)}
        {section('Ended today', g.today)}
        {section('Earlier', g.earlier)}
      </nav>
      <div className="flex min-w-0 flex-1 overflow-auto">
        {at.start && (
          <StartSheet key={`${at.start.slug}/${at.start.ticket ?? ''}`} slug={at.start.slug} ticket={at.start.ticket} snapshot={snapshot} get={get}
            onClose={close} onStarted={(c) => go(conversationPath(c.id))} />
        )}
        {shown && (
          <section aria-label={shown.ticket ?? nameOf(shown.repo)} className="flex flex-col gap-1 p-5 text-[13px]">
            <h2 className="text-base font-semibold tracking-tight">{[shown.ticket, nameOf(shown.repo)].filter(Boolean).join(' · ')}</h2>
            <p className="text-muted-fg">
              {[shown.state === 'ended' ? `Ended ${dayClock(endOf(shown))}` : STATE[shown.state] ?? shown.state, `started ${clock(Date.parse(shown.startedAt))}`,
                shown.subscription ? `on ${shown.subscription}` : null].filter(Boolean).join(' · ')}
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
