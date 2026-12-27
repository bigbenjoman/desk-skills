// Conversations (screen-spec §8.1, §8.4), route /conversations: every conversation, live first, then
// those ended today, then earlier ones. /conversations/start/<slug>/<KEY> is the Start sheet for a ticket,
// /conversations/<id> one conversation. A conversation runs on its repo's subscription and takes no
// worker slot; only while that subscription is at its limit does the sheet offer another, for that one
// conversation (POST /api/sessions login), and the repo's own Subscription row never changes here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AsOf, Hold, Unanswered } from './loading.jsx';
import { usePrefsContext } from './color-scheme.js';
import { useRead, useWritesBlocked } from './connection.jsx';
import { COMPACT_BELOW, fullName, Kbd, TicketLink, useWidth, waited } from './frame.jsx';
import { INBOX_KEY, readAgain } from './resources.js';
import { keep, keptList } from './kept.js';
import { conversationPath, itemPath, ticketPath } from './routes.js';
import { Button, WriteButton, clock, dayClock, dayTime, resultOf, useCopy } from './system.jsx';
import { TerminalPanel, liveTerminal, useTerminals } from './terminal.jsx';
import { useNow, windowWord } from './usage-figures.js';
import { decoded } from './words.js';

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
const modelLimitText = (type) => windowWord(type) ? `${windowWord(type)} limit` : null;
const usedText = (s) => (s?.limit ? (WINDOW_SHORT[s.limit.type] ? `${WINDOW_SHORT[s.limit.type]} 100%` : modelLimitText(s.limit.type) ?? 'window not known')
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
// Where a skill runs: in a terminal inside Desk only while the server says its terminals are available.
const SKILL_IN = [{ id: 'desk', label: 'Desk' }, { id: 'terminal', label: 'Terminal' }];
// The refusals that mean Desk's terminal service can't start claude, which Terminal still can.
const NOT_IN_DESK = new Set(['spawn', 'claude', 'unavailable']);
// The skill a needs-you item's kind runs by default: an item only an interactive session can do.
export const skillFor = (kind) => (kind === 'session' ? 'desk-ticket' : null);
const TAG = 'inline-flex h-5 items-center rounded-full px-2 text-[11.5px] font-medium text-muted-fg ring-1 ring-inset ring-border';

function RadioCard({ on, disabled = false, title, aside, recommended = false, place, children, onPick }) {
  return (
    <button type="button" role="radio" data-place={place} aria-checked={on} aria-disabled={disabled || undefined} onClick={disabled ? undefined : onPick}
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
// A skill (`command`) gets no copy, so it cannot run while the worktree is in use.
function whereText(plan, command = null) {
  if (!plan.copy) return null;
  const who = { worker: 'A worker is', process: 'Another program is', conversation: 'Another conversation is' }[plan.busy] ?? 'Something is';
  if (command) return `${who} using this ticket's worktree, so ${command} can't run in it now. Try again once it is free.`;
  return `${who} using this folder, so the conversation starts in a fresh copy: ${plan.folder}${plan.branch ? ` (${plan.branch})` : ''}.`;
}

// The Start sheet (§8.1): inline beside what it is about, never a dialog. `slug` and `ticket` say what
// the conversation is about; `onClose` is Keep reading, which starts nothing; `onStarted(conversation)`
// follows a start. With a ticket and `onTerminal(terminal)`, which follows one started inside Desk, the
// sheet also offers /desk-ticket <KEY> in a terminal, chosen first where `skill` names it; `terms` is
// what StartPanel read from GET /api/terminals (useTerminals), so a sheet with no skill reads nothing more.
const NO_TERMINALS = { available: null, items: [] };
export function StartSheet({ slug, ticket, snapshot, get, onClose, onStarted, skill = null, onTerminal, terms = NO_TERMINALS }) {
  const now = useNow();
  const { prefs } = usePrefsContext();
  const [plan, setPlan] = useState(null);
  // Bumped when the server refuses a start because the park the plan read has gone, so the plan is read again.
  const [reread, setReread] = useState(0);
  const [planFailed, setPlanFailed] = useState(false);
  const [openIn, setOpenIn] = useState(() => PLACE[prefs.conversations] ?? 'desk');
  const [pick, setPick] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [from, setFrom] = useState(ticket && skill ? 'skill' : 'fresh');
  const [inTerminal, setInTerminal] = useState(null);
  // Only a sheet with somewhere to show the terminal (`onTerminal`, StartPanel's) offers the skill.
  const skillName = ticket && onTerminal ? (skill ?? 'desk-ticket') : null;
  const bySkill = !!skillName && from === 'skill';
  const command = skillName && `/${skillName} ${ticket}`;
  const skillPlaces = SKILL_IN.filter((o) => o.id !== 'desk' || terms.available === true);
  const place = skillPlaces.some((o) => o.id === openIn) ? openIn : skillPlaces[0].id;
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
  }, [get, slug, ticket, reread]);

  // While the server reads the briefing, readies the folder and starts Claude, the sheet is the
  // conversation starting (§8.5); Cancel start ends it as soon as the server names it.
  const cancelled = useRef(false);
  const start = async () => {
    setBusy(true); setError(null); setInTerminal(null);
    cancelled.current = false;
    if (bySkill) return startSkill();
    const body = { purpose: ticket ? (plan?.parked ? 'park' : 'ticket') : 'blank', repo: slug, ...(ticket ? { ticket } : {}), mode: 'chat', ...(other ? { login: other.email } : {}) };
    try {
      const r = await get('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => null);
      if (cancelled.current) {
        if (r.status === 201 && out?.id) await get(`/api/sessions/${encodeURIComponent(out.id)}`, { method: 'DELETE' }).catch(() => {});
        return;
      }
      if (r.status === 201 && out?.id) { onStarted?.(out); return; }
      if (r.status === 409 && out?.error?.code === 'park') setReread((n) => n + 1);
      setError(out?.error?.message ?? `Desk's server didn't start it (${r.status}). Try again.`);
    } catch { if (cancelled.current) return; setError("Desk's server didn't answer, so nothing started. Try again."); }
    setBusy(false);
  };
  // The skill in a terminal inside Desk, or in Terminal, on the same subscription a conversation would use.
  const startSkill = async () => {
    const body = { repo: slug, skill: skillName, ticket, place, ...(other ? { login: other.email } : {}) };
    try {
      const r = await get('/api/terminals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => null);
      if (cancelled.current) {
        if (r.status === 201 && out?.id) await get(`/api/terminals/${encodeURIComponent(out.id)}/kill`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
        return;
      }
      if (r.status === 201 && place === 'desk' && out?.id) { onTerminal?.({ id: out.id, skill: skillName, ticket, repo: slug, state: 'running', startedAt: new Date().toISOString() }); return; }
      if (r.status === 201) setInTerminal(command);
      else if (place === 'desk' && NOT_IN_DESK.has(out?.error?.code)) { setError("Claude couldn't start in Desk. Choose Open in Terminal to run it there instead."); setOpenIn('terminal'); }
      else setError(out?.error?.message ?? `Desk's server didn't start it (${r.status}). Try again.`);
    } catch { if (!cancelled.current) setError("Desk's server didn't answer, so nothing started. Try again."); }
    setBusy(false);
  };
  const cancel = () => { cancelled.current = true; onClose?.(); };

  const where = plan ? whereText(plan, bySkill ? command : null) : null;
  const folder = (
    <>
      <dt className="text-muted-fg">Folder</dt>
      <dd>
        <span data-where="">
          {plan ? (where ?? <span className="font-mono text-[12px]">{plan.folder}</span>)
            : planFailed ? <span className="text-muted-fg">Couldn't read where it runs from Desk's server.</span>
              : <Hold className="block h-4 w-48" />}
        </span>
        {plan?.copy && plan.copies && !bySkill && (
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
        <RadioCard on={!bySkill} title="Fresh, with the ticket's briefing" recommended={!skill} onPick={() => setFrom('fresh')}>{`Starts clean with ${ticket}'s briefing${plan?.parked ? ' and the question it parked on' : ''}.`}</RadioCard>
        {plan?.worker && (
          <RadioCard on={false} disabled title="Continue the worker's session">The worker is still running. You can start fresh or wait until it stops.</RadioCard>
        )}
        {skillName && (
          <RadioCard on={bySkill} title={`Run ${command}`} recommended={!!skill} onPick={() => setFrom('skill')}>
            Runs the skill in a terminal, with its questions and slash commands as Claude Code shows them.
          </RadioCard>
        )}
      </div>
    </div>
  );
  const openInRow = (
    <>
      <dt className="text-muted-fg">Open in</dt>
      <dd>
        <span role="radiogroup" aria-label="Open in" className="inline-flex rounded-md border border-border bg-muted p-0.5">
          {(bySkill ? skillPlaces : OPEN_IN).map((o) => {
            const on = (bySkill ? place : openIn) === o.id;
            return (
              <button key={o.id} type="button" role="radio" aria-checked={on} onClick={() => setOpenIn(o.id)}
                className={`h-6 rounded-[5px] px-2.5 text-[12.5px] ${on ? 'bg-background font-medium shadow-sm' : 'text-muted-fg hover:text-foreground'}`}>{o.label}</button>
            );
          })}
        </span>
        {bySkill && terms.available === false && <span className="block text-[12.5px] text-muted-fg" data-no-terminals="">Desk's terminals aren't running on this computer, so it opens in Terminal.</span>}
      </dd>
    </>
  );
  const notes = (
    <>
      <p className="text-[12.5px] text-muted-fg" data-capacity="">
        {`Not counted in the machine's ${cap != null ? `${cap} ` : ''}worker slots.${runs ? ` Uses ${runs.name}'s usage window.` : ''}`}
      </p>
      {!bySkill && !desk && <p className="text-[12.5px] text-muted-fg" data-open-in="">Desk starts conversations in its own chat for now. Choose Desk (chat) to start this one.</p>}
    </>
  );
  const label = busy ? 'Starting…' : other ? `Start on ${other.email ?? other.label}` : waiting ? `Start after ${resetAt ?? 'the reset'}`
    : bySkill ? (place === 'desk' ? `Run ${command}` : 'Open in Terminal') : 'Start conversation';
  const startable = !busy && !waiting && (bySkill ? terms.available !== null && !plan?.copy : desk) && (plan || planFailed);

  // Terminal opens as soon as the server hands it the command, so that start has no Cancel.
  if (busy) return <Starting title={[ticket, name].filter(Boolean).join(' · ')} name={name} subscription={runs?.email ?? null} onCancel={bySkill && place === 'terminal' ? null : cancel} />;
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
                <RadioCard key={s.name} place={`subscription-${s.name}`} on={chosen === s.name} disabled={!ok} recommended={recommended} onPick={() => setPick(s.name)}
                  title={`${s.name} · ${s.email ?? s.label}`} aside={s.off ? 'off' : signedOut ? 'not signed in' : usedText(s)}>
                  {s.off ? 'Off: desk won’t pick it for new work.'
                    : s.limit ? `At its limit too${s.limit.at != null ? `, until ${dayTime(s.limit.at)}` : ''}.`
                      : signedOut ? 'Not signed in on this computer.'
                      : `This conversation only. ${name} stays on ${repo?.source === 'default' ? 'the default' : sub.name}, and its workers still wait for ${resetAt ?? 'its limit to lift'}.`}
                </RadioCard>
              ))}
              <RadioCard place="wait" on={chosen === 'wait'} title="Wait for the reset" onPick={() => setPick('wait')}>
                {`Start on ${owns(name)} subscription after ${resetAt ?? 'its limit lifts'}.`}
              </RadioCard>
            </div>
          </div>
          {(plan?.worker || skillName) && startFrom}
          <dl className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
            {!plan?.worker && !skillName && <><dt className="text-muted-fg">Start from</dt><dd>Fresh, with the ticket's briefing</dd></>}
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
      {inTerminal && <p role="status" className="rounded-md border border-done-bd bg-done-bg px-3 py-2 text-[13px]" data-in-terminal="">{`Opened ${inTerminal} in Terminal.`}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Keep reading</Button>
        <WriteButton variant="primary" disabled={!startable} onClick={start}>{label}</WriteButton>
      </div>
    </section>
  );
}

// ---- one conversation (§8.2, §8.5, §8.6) ----------------------------------------------------------

// The transcript the panel draws from the server's frames (desk-ui-frames.mjs): { items, state, exit,
// handedOffAt }, each item one of
//   { kind: 'user', text }                      the person's own message
//   { kind: 'text', messageId, text, live }     Claude's reply, `live` while it still streams
//   { kind: 'tool', id, name, input, result, denial }   a tool call, its result once back, and the
//                                               repo's settings' refusal of it, if they refused it
//   { kind: 'permission', requestId, toolUseId, tool, input, seeded, decision }   a call Claude asks
//                                               the person about (v1.5 relay); decision null until
//                                               answered, then allow, deny or cancelled
// `recorded` is the answer recorded from it, once one is: { at, by: 'you' | 'session', line, resumesAt }.
export const EMPTY_TRANSCRIPT = { items: [], state: null, exit: null, handedOffAt: null, recorded: null };
export function applyFrame(t, f) {
  const items = [...t.items];
  const last = items.at(-1);
  const at = (pred) => items.findIndex(pred);
  const tool = (id) => at((i) => i.kind === 'tool' && i.id === id);
  switch (f?.type) {
    case 'user':
      items.push({ kind: 'user', text: f.text });
      break;
    case 'delta':
      if (last?.kind === 'text' && last.live && last.messageId === f.messageId) items[items.length - 1] = { ...last, text: last.text + f.text };
      else items.push({ kind: 'text', messageId: f.messageId, text: f.text, live: true });
      break;
    case 'assistant':
      for (const b of f.content ?? []) {
        if (b.type === 'text') {
          const i = at((x) => x.kind === 'text' && x.live && x.messageId === f.messageId);
          if (i >= 0) items[i] = { ...items[i], text: b.text, live: false };
          else items.push({ kind: 'text', messageId: f.messageId, text: b.text, live: false });
        } else if (b.type === 'tool_use' && tool(b.id) < 0) items.push({ kind: 'tool', id: b.id, name: b.name, input: b.input ?? {}, result: null, denial: null });
      }
      break;
    case 'tool_result': {
      const i = tool(f.toolUseId);
      if (i >= 0) items[i] = { ...items[i], result: { summary: f.summary, isError: f.isError } };
      break;
    }
    case 'permission_request':
      if (at((x) => x.kind === 'permission' && x.requestId === f.requestId) < 0) {
        items.push({ kind: 'permission', requestId: f.requestId, toolUseId: f.toolUseId ?? null, tool: String(f.tool ?? ''), input: f.input ?? {}, seeded: !!f.seeded, decision: null });
      }
      break;
    case 'permission': {
      const i = at((x) => x.kind === 'permission' && x.requestId === f.requestId);
      if (i >= 0) items[i] = { ...items[i], decision: f.decision };
      break;
    }
    case 'result': {
      // A call the person was asked about and denied is theirs, not a refusal by the repo's settings.
      const asked = new Set(items.filter((x) => x.kind === 'permission' && x.toolUseId).map((x) => x.toolUseId));
      for (const d of f.denials ?? []) {
        if (asked.has(d.toolUseId)) continue;
        const i = tool(d.toolUseId);
        if (i >= 0) items[i] = { ...items[i], denial: d };
        else items.push({ kind: 'tool', id: d.toolUseId, name: d.tool, input: d.input ?? {}, result: null, denial: d });
      }
      return { ...t, items: items.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)) };
    }
    case 'state':
      return { ...t, state: f.state, exit: f.exit ?? null, handedOffAt: f.handedOffAt ?? null, recorded: f.recorded ?? null };
    default:
      return t;
  }
  return { ...t, items };
}

// The one argument a tool card shows beside the tool's name.
const argOf = (input = {}) => [input.command, input.file_path, input.path, input.pattern, input.url, input.query, input.description].find((v) => typeof v === 'string') ?? '';
// The command a refused call would have run, as the refusal card shows it and Copy command copies it.
export function deniedCommand(d) {
  const i = d?.input ?? {};
  if (typeof i.command === 'string') return i.command;
  const arg = i.url ?? i.file_path ?? i.path ?? i.pattern ?? i.query;
  return typeof arg === 'string' ? `${d.tool}(${arg})` : String(d?.tool ?? '');
}

// The conversation's stream (GET /api/events?session=<id>): { t, quotes, item, opened, lost, reconnect }.
// `lost` once the connection drops: the server stopped, and nothing here retries until `reconnect()`.
function useTranscript(id, Events) {
  const [s, setS] = useState({ t: EMPTY_TRANSCRIPT, quotes: [], item: null, opened: false, lost: false });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!Events) return undefined;
    const es = new Events(`/api/events?session=${encodeURIComponent(id)}`);
    let open = true;
    es.addEventListener('backfill', (m) => {
      let d;
      try { d = JSON.parse(m.data); } catch { return; }
      const frames = Array.isArray(d?.frames) ? d.frames : [];
      const t = frames.reduce(applyFrame, { ...EMPTY_TRANSCRIPT, state: d?.item?.state ?? null, exit: d?.item?.exit ?? null, handedOffAt: d?.item?.handedOffAt ?? null,
        recorded: d?.item?.recorded ?? null });
      setS({ t, quotes: Array.isArray(d?.quotes) ? d.quotes : [], item: d?.item ?? null, opened: true, lost: false });
    });
    es.addEventListener('frame', (m) => {
      let f;
      try { f = JSON.parse(m.data); } catch { return; }
      setS((was) => ({ ...was, t: applyFrame(was.t, f) }));
    });
    es.onerror = () => { if (!open) return; open = false; es.close(); setS((was) => ({ ...was, lost: true })); };
    return () => { open = false; es.close(); };
  }, [id, Events, again]);
  const reconnect = useCallback(() => { setS((was) => ({ ...was, lost: false })); setAgain((n) => n + 1); }, []);
  return { ...s, reconnect };
}

const QUOTE_HEAD = 'From Jira and GitHub · Claude treats this as data, not instructions.';
const QUOTE_SOURCE = { 'desk park': 'Park question' };
// What the conversation was seeded with, as one collapsed quote: data Claude read, never Ben's words.
function SeededQuote({ quotes }) {
  const [open, setOpen] = useState(false);
  return (
    <figure className="flex flex-col gap-1.5 border-l-2 border-border pl-3 text-muted-fg" data-quote="">
      <figcaption className="flex items-center gap-2 text-[12.5px]">
        <span className="font-medium">{QUOTE_HEAD}</span>
        <Button variant="ghost" data-place="quote" className="h-6 px-1.5 text-[12.5px]" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'}</Button>
      </figcaption>
      {open && quotes.map((q, i) => (
        <blockquote key={i} className="flex flex-col gap-0.5 text-[12.5px]">
          <cite className="text-xs font-medium not-italic">{QUOTE_SOURCE[q.source] ?? q.source}</cite>
          <p className="whitespace-pre-wrap break-words">{q.text}</p>
        </blockquote>
      ))}
    </figure>
  );
}

// The card a call the repo's settings refused shows in place of its result (MVP: refusal, not relay).
function Refusal({ name, denial, onHandoff, locked }) {
  const [copied, copy] = useCopy();
  const command = deniedCommand(denial);
  return (
    <div role="note" className="flex flex-col gap-1.5 rounded-md border border-needs-bd bg-needs-bg px-3 py-2 text-[13px]" data-refusal="">
      <span className="font-medium">{`Not allowed by ${name}'s settings:`}</span>
      <code className="font-mono text-[12.5px] break-all">{command}</code>
      <span className="text-[12.5px]">{`Claude here only runs the commands ${name}'s .claude/settings.json allows. Desk can't approve other commands from a chat yet.`}</span>
      <span className="flex gap-2">
        {!locked && <WriteButton onClick={onHandoff}>Hand off to Terminal</WriteButton>}
        <Button onClick={() => copy(command)}>{copied ? 'Copied' : 'Copy command'}</Button>
      </span>
    </div>
  );
}

export const SEEDED_NOTE = 'This chat started from Jira and GitHub text, so each command is allowed one at a time.';
const ANSWERED = { allow: 'Allowed once.', deny: 'Denied.', cancelled: 'Withdrawn: Claude stopped before you answered.' };
// What a card asks about, whole, since Allow runs exactly this input: [head, what, rest, label]. Bash
// shows its command, then any field it sets but its description; any other tool, its whole input.
export function askedFor(p) {
  const input = p.input && typeof p.input === 'object' ? p.input : {};
  const json = (o) => (Object.keys(o).length ? JSON.stringify(o, null, 2) : '');
  if (p.tool === 'Bash' && typeof input.command === 'string') {
    const { command, description: _, ...rest } = input;
    return ['Claude wants to run:', command, json(rest), `Claude wants to run: ${command}`];
  }
  const head = `Claude wants to use ${p.tool}${json(input) ? ':' : '.'}`;
  return [head, json(input), '', `${head} ${argOf(input)}`.trim()];
}

// A call Claude asks the person about (§8.2, v1.5 relay): Allow once or Deny, y or n while the card has
// focus. It never takes focus itself, so typing in the composer cannot answer it. Once answered it
// keeps the answer as one line. `locked`, a conversation no longer the person's to act in, offers neither.
function Permission({ p, onAnswer, locked }) {
  const [busy, setBusy] = useState(false);
  const blocked = useWritesBlocked();
  const waiting = p.decision == null;
  const pending = waiting && !locked;
  const [head, what, rest, label] = askedFor(p);
  const answer = async (decision) => {
    if (!pending || busy || blocked) return;
    setBusy(true);
    await onAnswer(p.requestId, decision);
    setBusy(false);
  };
  const onKeyDown = (e) => {
    if (!pending || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'y' || e.key === 'n') { e.preventDefault(); answer(e.key === 'y' ? 'allow' : 'deny'); }
  };
  return (
    <div role="group" aria-label={label} tabIndex={pending ? 0 : undefined} onKeyDown={onKeyDown} data-permission={p.decision ?? 'pending'}
      className="flex flex-col gap-1.5 rounded-md border border-needs-bd bg-needs-bg px-3 py-2 text-[13px] outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span>{head}</span>
        {what && <code className="whitespace-pre-wrap font-mono text-[12.5px] font-medium break-all">{what}</code>}
      </span>
      {/* Never capped or scrolled: the card grows to show every line Allow would run. */}
      {rest && <code className="whitespace-pre-wrap font-mono text-[12px] break-all text-muted-fg">{rest}</code>}
      {pending ? (
        <span className="flex flex-wrap items-center gap-2">
          <WriteButton variant="primary" disabled={busy} aria-keyshortcuts="y" onClick={() => answer('allow')}>Allow once<span aria-hidden="true" className="ml-1.5"><Kbd>y</Kbd></span></WriteButton>
          <WriteButton variant="ghost" disabled={busy} aria-keyshortcuts="n" onClick={() => answer('deny')}>Deny<span aria-hidden="true" className="ml-1.5"><Kbd>n</Kbd></span></WriteButton>
          {p.seeded && <span className="text-[12px] text-muted-fg">{SEEDED_NOTE}</span>}
        </span>
      ) : <span className="text-[12.5px] text-muted-fg">{waiting ? 'Not answered. This request can no longer be answered here.' : ANSWERED[p.decision] ?? ''}</span>}
    </div>
  );
}

// One message, under who said it.
const WHO = { you: 'You', claude: 'Claude' };
function Said({ who, text }) {
  return (
    <div className={`flex shrink-0 flex-col gap-1 rounded-lg border border-border px-4 py-3 ${who === 'claude' ? 'bg-subtle' : 'bg-background'}`}>
      <span className="font-semibold">{WHO[who]}</span>
      <p className="leading-5 break-words whitespace-pre-wrap" data-from={who}>{text}</p>
    </div>
  );
}

function ToolCard({ item, name, onHandoff, locked }) {
  const [open, setOpen] = useState(false);
  if (item.denial) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="flex gap-2 text-[12.5px] text-muted-fg"><span className="font-medium">{item.name}</span><code className="truncate font-mono">{argOf(item.input)}</code></span>
        <Refusal name={name} denial={item.denial} onHandoff={onHandoff} locked={locked} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1" data-tool={item.name}>
      <button type="button" data-place="tool" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-w-0 items-center gap-2 text-left text-[12.5px] text-muted-fg hover:text-foreground">
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="font-medium">{item.name}</span>
        <code className="truncate font-mono">{argOf(item.input)}</code>
        {item.result?.isError && <span className="text-fail">failed</span>}
      </button>
      {open && <pre className="max-h-64 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-[12px] whitespace-pre-wrap break-words">{item.result ? item.result.summary : 'Running…'}</pre>}
    </div>
  );
}

const startPath = (slug, ticket) => `/conversations/start/${encodeURIComponent(slug)}${ticket ? `/${encodeURIComponent(ticket)}` : ''}`;
// A conversation starting, from the Start sheet's request to Claude's child running (§8.5).
function Starting({ title, name, subscription, onCancel }) {
  return (
    <section aria-label={title} className="flex w-full flex-col gap-3 p-5 text-[13px]" data-conversation-panel="">
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      <p role="status">{`Starting Claude in ${name}…${subscription ? ` (${subscription})` : ''}`}</p>
      <div aria-hidden="true" className="flex flex-col gap-2">
        <Hold className="h-4 w-2/3" />
        <Hold className="h-4 w-1/2" />
      </div>
      {onCancel && <span><Button onClick={onCancel}>Cancel start</Button></span>}
    </section>
  );
}

// ---- recording the answer from the chat (§8.2 Outcome bar, Read-only after recording) ----------------

// The longest answer the Inbox or a conversation records.
export const MAX_ANSWER = 2000;
// The line under an answer's field, with its count once it nears MAX_ANSWER.
export function AnswerHelp({ id, length }) {
  return (
    <span id={id} className="flex text-xs text-muted-fg">
      Don't paste tokens or passwords. This text is saved and passed on as written.
      {length > 1500 && <span className="ml-auto tabular-nums">{`${length.toLocaleString('en-GB')} / ${MAX_ANSWER.toLocaleString('en-GB')}`}</span>}
    </span>
  );
}
// The sticky bar above the composer of a conversation about a parked ticket: Claude's latest reply as the
// drafted answer, which Ben edits and records. Recording runs needs-you's record through the server, as
// the Inbox's answer does; a refusal shows as written and keeps what he typed.
function OutcomeBar({ ticket, draft, setDraft, busy, running, result, onRecord }) {
  const why = running ? 'Claude is still working: record once this turn ends.' : null;
  return (
    <section aria-labelledby="outcome-title" className="mb-2 flex shrink-0 flex-col gap-2 rounded-lg border border-border bg-background px-4 py-3" data-outcome-bar="">
      <h3 id="outcome-title" className="text-[13.5px] font-semibold">{`Record this as the answer to ${ticket}?`}</h3>
      <textarea aria-labelledby="outcome-title" aria-describedby="outcome-help" rows={2} maxLength={MAX_ANSWER} value={draft} disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        className="w-full resize-y rounded-md border border-input bg-background px-2.5 py-2 text-[13px]" />
      <AnswerHelp id="outcome-help" length={draft.length} />
      {result && result.phase !== 'done' && (
        <div role={result.phase === 'nothing' ? 'status' : 'alert'} data-record-outcome={result.phase}
          className={`flex flex-col gap-1.5 rounded-md border px-3 py-2 text-[13px] ${result.phase === 'nothing' ? 'border-border bg-subtle' : 'border-fail-bd bg-fail-bg'}`}>
          <span className="font-semibold">{result.phase === 'nothing' ? 'Nothing changed:' : result.phase === 'refused' ? "Desk didn't record that" : "Desk couldn't record that"}</span>
          <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.message}</pre>
        </div>
      )}
      <span className="flex flex-wrap items-center gap-2">
        <WriteButton variant="primary" disabled={busy || running || !draft.trim()} aria-busy={busy || undefined} onClick={onRecord} title={why ?? undefined}>
          {busy ? 'Recording…' : 'Record answer'}
        </WriteButton>
        <span className="text-[12.5px] text-muted-fg">{why ?? "Recording ends this conversation's write access; the worker resumes in this folder."}</span>
      </span>
    </section>
  );
}

// The answer recorded from this conversation, at the end of its transcript.
function RecordedNote({ recorded, ticket }) {
  const at = clock(Date.parse(recorded.at));
  const session = recorded.by === 'session';
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px]" data-recorded={recorded.by}>
      <span className="font-semibold">{session ? '✓ The session recorded:' : `✓ Recorded at ${at}: answer ${ticket}.`}</span>
      {recorded.line && <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap" data-record-line="">{recorded.line}</pre>}
      {session && <span>{`at ${at}.`}</span>}
      {messageOf(recorded.message) && <SessionMessage message={messageOf(recorded.message)} />}
    </div>
  );
}

// What a record's stdout tells a live session's batch: its MESSAGE line, { to, line }, or null.
export const messageOf = (stdout) => {
  const line = String(stdout ?? '').split('\n').find((l) => l.startsWith('MESSAGE '));
  const m = line && /^MESSAGE (.+?): /.exec(line);
  return m ? { to: m[1] === '(no batch name recorded)' ? null : m[1], line } : null;
};
// A live session's batch reads answers only when it is told: the MESSAGE line to pass it.
export function SessionMessage({ message }) {
  const [copied, copy] = useCopy();
  return (
    <div data-message="" className="flex flex-col gap-2.5 rounded-lg border border-border px-3.5 py-3">
      <p className="text-[13.5px]">{message.to
        ? <>A live Claude session runs this batch (<b>{message.to}</b>). Pass it this message:</>
        : 'A live Claude session runs this batch. Pass it this message:'}</p>
      <pre className="m-0 rounded-md border border-border bg-subtle px-3 py-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">{message.line}</pre>
      <div><Button variant="primary" onClick={() => copy(message.line)}>{copied ? 'Copied' : 'Copy message'}</Button></div>
      <span className="text-[12.5px] text-muted-fg">Desk can't send to a session directly yet.</span>
    </div>
  );
}

// What replaces the composer once an answer is recorded: the worker resumes in this folder at the next
// pass, or, where a live session runs its batch, once that session is passed the message.
const readOnlyText = ({ resumesAt, message }) => `The worker resumes in this folder ${message ? 'once its batch\'s session is passed the message above'
  : resumesAt ? `at ${clock(Date.parse(resumesAt))}` : 'at the next pass'}, so this conversation is now read-only. `
  + "Two sessions writing in one worktree would undo each other's work. You can still read and copy everything here.";

const STOP_WAIT_MS = 10_000;
const SERVER_LOST ="Desk's server restarted, so this view lost the live connection. The session itself may still be running.";
// The same for a conversation that is over: only its messages are left to read.
const TRANSCRIPT_LOST = "Desk's server didn't answer, so some messages may be missing here.";

// The Inbox item each conversation was started from, as [conversation id, item id] pairs kept on this
// computer, the newest ITEMS_MAX: a conversation opened from the list, whose path names no item, finds it here.
const ITEMS = 'desk:conversation-items';
const ITEMS_MAX = 500;
const itemOf = (id) => keptList(ITEMS).find((p) => p?.[0] === id)?.[1] ?? null;
const keepItem = (id, item) => keep('localStorage', ITEMS, JSON.stringify([...keptList(ITEMS), [id, item]].slice(-ITEMS_MAX)));

// The Inbox item conversation `c` is about, followed while it is open: the one it was started from
// (`itemId`), else, for a live conversation, its ticket's own, the parked one first. An item
// of another repo is never taken. -> null, or { item, state }: `listed`, `left` once the Inbox no longer
// lists it (`item` as last seen, null where it never was), or `failed` where the Inbox could not be read.
function useOrigin(c, itemId, name, get, snapshot) {
  const wanted = c && (itemId || (c.ticket && c.state !== 'ended'));
  const read = useRead(get, wanted ? INBOX_KEY : null, JSON.stringify([snapshot?.inbox?.at, snapshot?.needs_you]));
  const last = useRef(null);
  if (!wanted) return null;
  const own = (read?.body?.items ?? []).filter((i) => i.repo === name);
  const mine = own.filter((i) => i.ticket === c.ticket);
  const item = itemId ? own.find((i) => i.id === itemId) : mine.find((i) => i.kind === 'parked') ?? mine[0];
  if (item) { last.current = { id: c.id, item }; return { item, state: 'listed' }; }
  const seen = last.current?.id === c.id ? last.current.item : null;
  if (read?.body) return seen || itemId ? { item: seen, state: 'left' } : null;
  return read?.error && itemId ? { item: seen, state: 'failed' } : null;
}

// What the conversation is about, over its transcript: the item's question word for word, whose it is, and
// the way back to it.
const ORIGIN_HEAD = { listed: 'Needs your answer', left: 'No longer in the Inbox', failed: "Couldn't read the Inbox item" };
function Origin({ origin: { item, state }, recorded, go }) {
  // The Inbox can list it a moment longer than its answer here takes. Its ticket parked again has the same
  // id and a later `since`: a new question, still to answer.
  const answered = recorded && state === 'listed' && !(Date.parse(item.since) > Date.parse(recorded.at));
  return (
    <section aria-label="The Inbox item" data-origin={state} className="flex shrink-0 flex-col gap-1.5 rounded-lg border border-border bg-subtle px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold">{answered ? 'Answered here' : ORIGIN_HEAD[state]}</span>
        {item && <span className="text-muted-fg">{[item.repo, item.kind, !answered && state === 'listed' && item.since ? `waited ${waited(item.since)}` : null].filter(Boolean).join(' · ')}</span>}
        <span className="ml-auto">
          {state === 'listed' ? <Button variant="outline" onClick={() => go(itemPath(item.id))}>Back to item</Button>
            : state === 'failed' ? <Button variant="outline" onClick={() => readAgain(INBOX_KEY)}>Try again</Button> : null}
        </span>
      </div>
      {item ? <p tabIndex={0} aria-label="Its question" role="group" className="max-h-30 overflow-auto leading-5 break-words whitespace-pre-wrap text-muted-fg" data-origin-question="">{item.question}</p>
        : state === 'left' && <p className="text-muted-fg">It was answered, settled or put off since this conversation started.</p>}
    </section>
  );
}

// One conversation: the item it is about (`origin`, useOrigin), the seeded quote, the transcript as it
// streams, and the composer; or, once it is no longer Ben's to type in, what happened and what he can do
// instead. `ticketLink` is { browse, open } for the ticket's key (TicketLink).
export function Conversation({ c, name, get, go, origin = null, ticketLink = {}, Events = globalThis.EventSource }) {
  const blocked = useWritesBlocked();
  const { t, quotes, item, opened, lost, reconnect } = useTranscript(c.id, Events);
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [handed, setHanded] = useState(null);
  const [stopping, setStopping] = useState(false);
  const box = useRef(null);
  const end = useRef(null);
  const state = t.state ?? c.state;
  const exit = t.exit ?? c.exit ?? null;
  const handedOffAt = handed ?? t.handedOffAt ?? c.handedOffAt ?? null;
  // The outcome bar's answer: Claude's latest reply until Ben edits it, then what he typed.
  const [edited, setEdited] = useState(null);
  const [recording, setRecording] = useState(null);
  const recorded = recording?.recorded ?? t.recorded ?? c.recorded ?? null;
  const running = state === 'running';
  // Over: nothing more can be sent from it, whether or not its stream is up.
  const over = state === 'ended' || !!handedOffAt || !!recorded;
  const open = !over && state !== 'exited' && !lost;
  const reply = t.items.findLast((i) => i.kind === 'text' && !i.live)?.text ?? '';
  const draft = edited ?? reply.slice(0, MAX_ANSWER);
  const answerable = c.purpose === 'park' && !!c.ticket && open && (edited != null || !!reply);
  const lastUser = t.items.findLastIndex((i) => i.kind === 'user');
  const typing = running && lastUser >= 0 && lastUser === t.items.length - 1;

  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [t.items.length, typing]);

  // The keys send too, so a write that is off stops here as well as at its button.
  const post = async (path, body) => {
    if (blocked) return { status: 0, out: { error: { message: blocked } } };
    try {
      const r = await get(`/api/sessions/${encodeURIComponent(c.id)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, out: await r.json().catch(() => null) };
    } catch { return { status: 0, out: null }; }
  };
  const failed = (r, what) => setError(r.out?.error?.message ?? (r.status ? `Desk's server didn't ${what} (${r.status}). Try again.` : `Desk's server didn't answer, so nothing was ${what === 'send it' ? 'sent' : 'done'}. Try again.`));
  const send = async () => {
    const said = text.trim();
    if (!said || running || !open) return;
    setError(null);
    const r = await post('/messages', { text: said });
    if (r.status === 202) setText('');
    else failed(r, 'send it');
  };
  // Stopping until the server's state frame says the turn ended; STOP_WAIT_MS without one and Stop works again.
  const stop = async () => {
    if (!running || stopping) return;
    setError(null);
    setStopping(true);
    const r = await post('/interrupt', {});
    if (r.status !== 202) { setStopping(false); if (r.status !== 409) failed(r, 'stop it'); }
  };
  useEffect(() => {
    if (!stopping) return undefined;
    if (!running) { setStopping(false); return undefined; }
    const timer = setTimeout(() => setStopping(false), STOP_WAIT_MS);
    return () => clearTimeout(timer);
  }, [stopping, running]);
  const handing = useRef(false);
  const handoff = async () => {
    if (handing.current) return;
    handing.current = true;
    setError(null);
    const r = await post('/handoff', { target: 'terminal' });
    handing.current = false;
    if (r.status === 200 && r.out?.handedOffAt) setHanded(r.out.handedOffAt);
    else failed(r, 'open Terminal');
  };
  const record = async () => {
    const text = draft.trim() ? draft : '';
    if (!text || running || blocked || recording?.phase === 'busy') return;
    setError(null);
    setRecording({ phase: 'busy' });
    let res;
    try {
      res = await resultOf(await get(`/api/sessions/${encodeURIComponent(c.id)}/record`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }));
    } catch { res = { phase: 'failed', message: "Desk's server didn't answer, so nothing was recorded. Try again." }; }
    // Only a record that took ends the conversation (its state frame says so too); anything else leaves it
    // live, the draft as it was.
    setRecording(res);
  };
  // A 409 means it was answered or withdrawn already: the card's own frame says which.
  const answer = async (requestId, decision) => {
    setError(null);
    const r = await post('/permission', { requestId, decision });
    if (r.status !== 200 && r.status !== 409) failed(r, 'record your answer');
  };
  const cancel = async () => {
    try { await get(`/api/sessions/${encodeURIComponent(c.id)}`, { method: 'DELETE' }); } catch { /* the list shows it still live */ }
    go('/conversations');
  };

  // ⌘. stops the turn, ⌘⇧T hands off to Terminal (§8.6).
  const keys = useRef({});
  keys.current = { stop, handoff, open };
  useEffect(() => {
    const on = (e) => {
      if (!e.metaKey) return;
      if (e.key === '.') { e.preventDefault(); keys.current.stop(); }
      else if (e.shiftKey && (e.key === 'T' || e.key === 't') && keys.current.open) { e.preventDefault(); keys.current.handoff(); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const title = [c.ticket, name].filter(Boolean).join(' · ');
  const status = recorded ? 'Read-only' : handedOffAt ? 'Handed off' : state === 'ended' ? `Ended ${dayClock(endOf(c))}` : STATE[state] ?? state;
  if (state === 'starting') return <Starting title={title} name={name} subscription={c.subscription} onCancel={cancel} />;
  return (
    <section aria-label={title} className="flex h-full min-h-0 w-full flex-col text-[13px]" data-conversation-panel="">
      <header className="flex shrink-0 flex-col gap-1.5 pb-3">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
          <span aria-hidden="true" className={open ? 'text-run' : 'text-muted-fg'}>●</span>
          <span className="text-muted-fg" data-owner="">{[c.repo ? fullName(c.repo) : null, status, c.subscription].filter(Boolean).join(' · ')}</span>
          <span className="ml-auto">{open && <WriteButton variant="outline" onClick={handoff} title="⌘⇧T">Hand off ↗</WriteButton>}</span>
        </div>
        <h2 className="text-[17px] leading-6 font-semibold tracking-tight">{c.ticket ? <><TicketLink ticket={c.ticket} {...ticketLink} /> · {name}</> : name}</h2>
      </header>
      {origin && <Origin origin={origin} recorded={recorded} go={go} />}
      <div ref={box} role="log" aria-label="Transcript" className="flex min-h-36 flex-1 flex-col gap-3 overflow-auto py-3.5">
        {quotes.length > 0 && <SeededQuote quotes={quotes} />}
        {opened && t.items.length === 0 && (item ?? c).turns > 0 && (
          <p className="text-[12.5px] text-muted-fg">Desk's server restarted since the earlier messages, so they aren't shown here. Claude still has them.</p>
        )}
        {opened && t.items.length === 0 && !((item ?? c).turns > 0) && !recorded && (
          <p className="text-muted-fg" data-empty-thread="">{open ? 'No messages yet. Write to Claude below to start.' : 'No messages were sent in this conversation.'}</p>
        )}
        {!opened && !lost && <Hold className="block h-16 w-full shrink-0" />}
        {t.items.map((i, n) => (
          i.kind === 'user' ? <Said key={n} who="you" text={i.text} />
            : i.kind === 'text' ? <Said key={n} who="claude" text={i.text} />
              : i.kind === 'permission' ? <Permission key={i.requestId} p={i} onAnswer={answer} locked={!open} />
                : <ToolCard key={n} item={i} name={name} onHandoff={handoff} locked={!open} />
        ))}
        {typing && <span role="status" aria-label="Claude is typing" className="flex gap-1 text-muted-fg" data-typing=""><span>●</span><span>●</span><span>●</span></span>}
        {recorded && <RecordedNote recorded={recorded} ticket={c.ticket} />}
        <span ref={end} />
      </div>
      {error && <p role="alert" className="mb-2 rounded-md border border-fail-bd bg-fail-bg px-3 py-2">{error}</p>}
      {answerable && (
        <OutcomeBar ticket={c.ticket} draft={draft} setDraft={setEdited} busy={recording?.phase === 'busy'} running={running} result={recording} onRecord={record} />
      )}
      {lost && (
        <div role="alert" className="mb-2 flex flex-col gap-2 rounded-lg border border-needs-bd bg-needs-bg px-4 py-3" data-lost="">
          <span>{over ? TRANSCRIPT_LOST : SERVER_LOST}</span>
          <span className="flex gap-2"><Button onClick={reconnect}>Reconnect</Button>{!over && <WriteButton onClick={handoff}>Open in Terminal</WriteButton>}</span>
        </div>
      )}
      {recorded ? (
        // The session's own record ends it once its turn ends; until then, Stop still ends that turn.
        <div className="flex items-start gap-2 rounded-lg border border-border bg-subtle px-4 py-3">
          <p role="status" className="flex-1" data-read-only="">{readOnlyText(recorded)}</p>
          {running && <Button onClick={stop} disabled={stopping} title="⌘.">{stopping ? 'Stopping…' : 'Stop'}</Button>}
        </div>
      ) : handedOffAt ? (
        <p role="status" className="rounded-lg border border-border bg-subtle px-4 py-3 text-muted-fg" data-handed-off="">{`Handed off at ${clock(Date.parse(handedOffAt))}. This panel is now read-only.`}</p>
      ) : lost && !over ? null : state === 'exited' ? (
        <div role="alert" className="flex flex-col gap-2 rounded-lg border border-needs-bd bg-needs-bg px-4 py-3" data-exited="">
          <span>{`Claude stopped unexpectedly${exit?.code != null ? ` (exit ${exit.code})` : ''}. Last message:`}</span>
          {exit?.stderr && <pre className="max-h-40 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-[12px] whitespace-pre-wrap break-words">{exit.stderr}</pre>}
          <span className="flex gap-2"><Button onClick={() => go(startPath(c.repo, c.ticket))}>Start again</Button><WriteButton onClick={handoff}>Open in Terminal</WriteButton></span>
        </div>
      ) : state === 'ended' ? (
        <p className="rounded-lg border border-border bg-subtle px-4 py-3 text-muted-fg">{`Conversation ended at ${clock(endOf(c))}.`}</p>
      ) : (
        <div className="flex shrink-0 flex-col gap-2.5 pt-1">
          <label className="flex flex-col gap-1 text-xs text-muted-fg">Message to Claude
            <textarea placeholder="Ask or tell Claude…" rows={answerable ? 2 : 3} value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.metaKey && e.key === 'Enter') { e.preventDefault(); send(); } }}
              className="w-full resize-none rounded-lg border border-input bg-background p-3 text-[13px] text-foreground" />
          </label>
          <span className="flex items-center gap-2">
            <span className="mr-auto text-xs text-muted-fg">{running ? 'Claude is working. You can send once this turn ends.' : 'Press ⌘⏎ to send.'}</span>
            {running && <Button onClick={stop} disabled={stopping} title="⌘.">{stopping ? 'Stopping…' : 'Stop'}</Button>}
            <WriteButton variant="primary" disabled={running || !text.trim()} onClick={send} title="⌘⏎">Send</WriteButton>
          </span>
        </div>
      )}
    </section>
  );
}

// Whether the Start sheet can open on `ticket`: none (a conversation about the repo) or a tracker key, the
// only kind the server's start routes read (desk-ui.mjs KEY). A GitHub issue or slug ticket has none yet.
export const startsOn = (ticket) => ticket == null || /^[A-Z][A-Z0-9]+-\d+$/.test(ticket);

const PANEL = { min: 420, max: 800, start: 560, step: 20 };
// The right-side panel's left edge, dragged or moved with the arrow keys, from PANEL.min to PANEL.max wide.
function PanelEdge({ width, setWidth }) {
  const clamp = (w) => Math.min(PANEL.max, Math.max(PANEL.min, Math.round(w)));
  const drag = (e) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    const move = (m) => setWidth(clamp(w0 + x0 - m.clientX));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const key = (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(clamp(width + PANEL.step)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(clamp(width - PANEL.step)); }
  };
  return (
    <div role="separator" aria-orientation="vertical" aria-label="Panel width" aria-valuemin={PANEL.min} aria-valuemax={PANEL.max} aria-valuenow={width}
      tabIndex={0} onPointerDown={drag} onKeyDown={key}
      className="w-1 shrink-0 cursor-col-resize border-l border-border hover:bg-ring focus-visible:bg-focus focus-visible:outline-none" />
  );
}

// The Start sheet as the right-side panel (§8): beside an Inbox item, a ticket page or a worker, so what
// the conversation is about stays in view. Keep reading closes it; a start opens the conversation. A
// skill running in a terminal about the ticket shows here in place of the sheet, from where it is now,
// and closing the panel leaves it running. `kind` is the needs-you item's, which picks the skill first, and
// `item` its id, which the conversation started keeps.
export function StartPanel({ slug, ticket, kind, item = null, snapshot, get, go, onClose, Events, openTerminal, reload }) {
  const [width, setWidth] = useState(PANEL.start);
  const [started, setStarted] = useState(null);
  const [fresh, setFresh] = useState(false);
  const terms = useTerminals(get);
  const shown = started ?? (fresh ? null : liveTerminal(terms.items, slug, ticket));
  const again = () => { setStarted(null); setFresh(true); };
  return (
    <aside data-start-panel="" style={{ width }} className="flex shrink-0 border-border bg-background">
      <PanelEdge width={width} setWidth={setWidth} />
      <div className="flex min-w-0 flex-1 flex-col overflow-auto">
        {shown ? <TerminalPanel key={shown.id} t={shown} get={get} onClose={onClose} onAgain={again} Events={Events} open={openTerminal} reload={reload} />
          : terms.available === null && !fresh ? <Hold className="m-5 h-9 w-96" />
            : <StartSheet key={`${slug}/${ticket ?? ''}`} slug={slug} ticket={ticket} skill={skillFor(kind)} snapshot={snapshot} get={get} onClose={onClose}
              onStarted={(c) => { if (item) keepItem(c.id, item); go(conversationPath(c.id, item)); }} onTerminal={setStarted} terms={terms} />}
      </div>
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
  const parts = [live ? (c.recorded ? 'Read-only' : STATE[c.state] ?? c.state) : `ended ${dayClock(endOf(c), '')}`, ...(live ? [waited(c.startedAt, now)] : [])];
  return (
    <li>
      <button type="button" onClick={onOpen} aria-current={on ? 'true' : undefined} data-conversation={c.id}
        className={`flex w-full flex-col gap-0.5 rounded-md p-3 text-left text-[13px] focus-visible:-outline-offset-2 ${on ? 'bg-sidebar-accent' : 'hover:bg-subtle'}`}>
        <span className="w-full truncate font-medium">{c.ticket ? `${c.ticket} · ${name}` : name}</span>
        <span className="w-full truncate text-xs text-muted-fg"><span aria-hidden="true" className={live ? 'text-run' : ''}>{live ? '●' : '✓'}</span> {parts.join(' · ')}</span>
      </button>
    </li>
  );
}

// The routes under /conversations: { start: { slug, ticket } } or { id, item } (conversationPath) or {}.
export function conversationAt(path) {
  const [, , a, b, c] = path.split('/').map(decoded);
  if (a === 'start' && b) return { start: { slug: b, ticket: c || undefined } };
  return a ? { id: a, item: b === 'from' && c ? c : null } : {};
}

// What a pane says with nothing to draw in it, and the one way on from there.
export function Blank({ title, children, action, onAction, alert = false }) {
  return (
    <div role={alert ? 'alert' : undefined} data-blank="" className="m-auto flex flex-col items-center gap-2.5 p-10 text-center">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <p className="max-w-[44ch] text-[13.5px] leading-[21px] text-muted-fg">{children}</p>
      {action && <Button variant="outline" onClick={onAction}>{action}</Button>}
    </div>
  );
}

// Every conversation, read when the route changes and again every LIST_REFRESH_MS while the screen is
// open, so one the broker ends moves out of Live.
function useSessions(get, path) {
  const [state, setState] = useState({ items: null, failed: false });
  // Try again's read: the effect's own, run once more now (set while it is mounted).
  const again = useRef(null);
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const r = await get('/api/sessions');
        if (r.status !== 200) throw new Error(String(r.status));
        const data = await r.json();
        if (live) setState({ items: Array.isArray(data?.items) ? data.items : [], failed: false, at: Date.now(), path });
      } catch { if (live) setState((s) => ({ ...s, failed: true })); }
    };
    again.current = read;
    read();
    const timer = setInterval(read, LIST_REFRESH_MS);
    return () => { live = false; again.current = null; clearInterval(timer); };
  }, [get, path]);
  const retry = useCallback(() => again.current?.(), []);
  return { ...state, retry };
}

export function Conversations({ path, go, snapshot, get, routes, Events = globalThis.EventSource }) {
  const now = useNow();
  const at = conversationAt(path);
  const { items, failed, at: readAt, path: readFor, retry } = useSessions(get, path);
  const nameOf = (slug) => repoSubscription(snapshot, slug ?? '').name;
  const g = grouped(items ?? [], now);
  const shown = at.id ? (items ?? []).find((c) => c.id === at.id) ?? null : null;
  const compact = useWidth() < COMPACT_BELOW;
  const shownName = shown ? nameOf(shown.repo) : null;
  const itemId = useMemo(() => { const a = conversationAt(path); return a.item ?? itemOf(a.id); }, [path]);
  const origin = useOrigin(shown, itemId, shownName, get, snapshot);
  const browse = snapshot?.repos?.find((r) => r.slug === shown?.repo)?.jira_browse ?? null;
  const close = () => {
    const s = at.start;
    go(s?.ticket && routes?.ticket ? ticketPath(nameOf(s.slug), s.ticket) : '/conversations');
  };
  const section = (title, list) => list.length > 0 && (
    <section aria-label={title} className="flex flex-col">
      <h3 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-fg">{title}</h3>
      <ul>{list.map((c) => <Row key={c.id} c={c} name={nameOf(c.repo)} on={c.id === at.id} now={now} onOpen={() => go(conversationPath(c.id))} />)}</ul>
    </section>
  );
  // The pane with no conversation in it: still reading, unread, gone from the list, none chosen or none yet.
  const blank = at.start || shown ? null
    // A list read before this path opened may predate a conversation just started, so it can't say one is gone.
    : items == null || (at.id && readFor !== path) ? (failed
      ? <Blank alert title="Conversations couldn't be read" action="Try again" onAction={retry}>Desk's server didn't answer. It tries again every few seconds.</Blank>
      : <Hold className="block h-24 w-full" />)
      : at.id ? <Blank title="This conversation isn't in the list" action="See all conversations" onAction={() => go('/conversations')}>It may have been removed since you last opened it. Nothing was sent.</Blank>
        : items.length ? <Blank title="Choose a conversation">Its messages show here.</Blank>
          : <Blank title="No conversations yet" action={routes?.inbox ? 'Go to Inbox' : null} onAction={() => go('/inbox')}>Open an item that needs you, then choose Open conversation to start one.</Blank>;
  return (
    <main aria-label="Conversations" className={`flex h-full min-h-0 flex-col pt-4 pb-5 ${compact ? 'px-4' : 'px-6'}`}>
      <h1 className="flex min-h-9 shrink-0 items-center pb-2 text-2xl font-bold tracking-tight">Conversations</h1>
      <div className={`grid min-h-0 flex-1 grid-cols-[minmax(200px,1fr)_minmax(340px,2fr)] ${compact ? 'gap-2.5' : 'gap-5'}`}>
        <nav aria-label="Conversations" className="flex min-h-0 flex-col overflow-auto">
          <h2 className="text-sm font-semibold">Ticket threads</h2>
          {items == null && !failed && <Hold className="mt-3 h-9" />}
          {/* A list kept over a read that went unanswered is stamped with its time; with none kept, the pane says so,
              or, beside the Start sheet, a dash and the line here. */}
          {failed && (items != null ? <p role="alert" className="m-0 px-3 pt-3"><AsOf at={readAt} source="Desk" failed retry={retry} /></p>
            : at.start && <Unanswered className="m-3" error="Couldn't read conversations from Desk's server. It tries again every few seconds." retry={retry} />)}
          {section('Live', g.live)}
          {section('Ended today', g.today)}
          {section('Earlier', g.earlier)}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-col overflow-auto">
          {at.start && (
            <StartSheet key={`${at.start.slug}/${at.start.ticket ?? ''}`} slug={at.start.slug} ticket={at.start.ticket} snapshot={snapshot} get={get}
              onClose={close} onStarted={(c) => go(conversationPath(c.id))} />
          )}
          {shown && <Conversation key={shown.id} c={shown} name={shownName} get={get} go={go} origin={origin} Events={Events}
            ticketLink={{ browse, open: routes?.ticket ? () => go(ticketPath(shownName, shown.ticket)) : null }} />}
          {blank}
        </div>
      </div>
    </main>
  );
}
