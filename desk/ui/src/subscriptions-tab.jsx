// Usage & costs' Subscriptions tab (/usage/subscriptions, approved board v3 `usage`): every subscription in
// one table numbered as desk-q numbers it, each opening its own page (account.jsx), with a row menu that makes
// one the coding or reviews default (a toast says what moved, with Undo for 10 s), a repo table whose menus
// pin either role, and a banner while the coding default is at a limit; a Go or Token Pass row's Model
// select, a Token Pass row's credit as its allowance, the Add subscription dialog (add-subscription.jsx), and
// where new coding work goes when Claude is full (fallback-order.jsx). Every control on a subscription is here or
// on its page, and on no other tab. Another owner's has its number, its kind and no control.
// It reads GET /api/subscriptions and writes through POST /api/subscriptions/<n>/role,
// PUT /api/subscriptions/<n>/model and PUT /api/repos/<slug>/coding|reviews, which run desk-env. Which
// repos wait on a limit comes from the snapshot's `subscriptions` (desk-q-model subscriptionsJson).
import { useEffect, useRef, useState } from 'react';
import { AddSubscription } from './add-subscription.jsx';
import { BoardTable, CELL, GUTTER, ROW, Tag, TextLink } from './boards.jsx';
import { activeVendor, codesOnLine, codesOnNote, FallbackOrder, FallbackVerdict, holdOf, useChain, vendorOfKind } from './fallback-order.jsx';
import { useRead } from './fetch-json.js';
import { Icon } from './icons.jsx';
import { Hold, ResourceStamp, Unanswered } from './loading.jsx';
import { ROUTING } from './routing.js';
import { postJson } from './subscription-writes.jsx';
import { Badge, Button, Toast, WriteButton } from './system.jsx';
import { allowanceOf, creditOf, HARNESS, nextCheck, resetOf, running, tagOf, windowsOf, windowWord } from './usage-figures.js';
import { plural, listed } from './words.js';

const UNDO_MS = 10_000;

export const nameOf = (s) => (s.restricted ? 'Another owner’s' : s.account ?? s.name);
const who = (s) => ({ kind: s.kind, name: s.name });
export const LIST = '/api/subscriptions';
export const accountPath = (n) => `/usage/subscriptions/${n}`;

// What runs on a row: "Coding: all repos · Reviews: 1 repo · 6 workers", or that nothing does.
export function workOf(s) {
  const role = (label, k) => (s[k] === 'default' ? `${label}: all repos` : s[`${k}_repos`]?.length ? `${label}: ${plural(s[`${k}_repos`].length, 'repo')}` : null);
  const n = running(s.workers);
  return [role('Coding', 'coding'), role('Reviews', 'reviews'), n ? plural(n, 'worker') : null].filter(Boolean).join(' · ') || 'Unused';
}

// The line under a row's allowance: each window it has, with one nobody has read said so, and nothing where none
// is read, as the state says that. A login on an account listed above gives no figures again: they are one allowance.
// A Token Pass row gives the credit left, whose reset is its next check.
function figuresOf(s) {
  if (s.restricted || s.unusable) return null;
  if (s.pool != null && s.pool !== s.n) return `Shared with #${s.pool}`;
  const credit = creditOf(s);
  if (credit) return credit.left ?? 'credit unknown';
  const windows = windowsOf(s);
  return windows.some(({ w }) => w) ? windows.map(({ short, w }) => `${short} ${w ? `${w.pct}%` : 'unknown'}`).join(' · ') : null;
}
const UNDER = 'block truncate text-xs leading-[17px] text-muted-fg tabular-nums';

// A menu laid under its button, or over it where there is more room above: fixed to the window, so a
// table's own scroll box never cuts it off, and never past the window's edge: its text wraps, whatever the
// cell it sits in does. Escape, a click elsewhere, a scroll or a resize closes it. `onOpen` runs each time
// it opens. A `wide` one's button fills the room it is given.
const MENU_MAX = 420;
function Menu({ label, button, children, align = 'left', wide = false, onOpen }) {
  const [at, setAt] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    if (!at) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setAt(null); };
    const shut = () => setAt(null);
    document.addEventListener('mousedown', away);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', shut);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', shut);
    };
  }, [at]);
  const toggle = (e) => {
    if (at) { setAt(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const up = r.top > window.innerHeight - r.bottom;
    onOpen?.();
    setAt({
      ...(align === 'right' ? { right: window.innerWidth - r.right, maxWidth: Math.min(MENU_MAX, r.right - 12) }
        : { left: r.left, maxWidth: Math.min(MENU_MAX, window.innerWidth - r.left - 12) }),
      ...(up ? { bottom: window.innerHeight - r.top + 4, maxHeight: r.top - 12 } : { top: r.bottom + 4, maxHeight: window.innerHeight - r.bottom - 12 }),
    });
  };
  return (
    <div ref={box} className={wide ? 'w-full min-w-0' : 'inline-block'} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAt(null); } }}>
      <button type="button" aria-haspopup="menu" aria-expanded={!!at} aria-label={label} onClick={toggle}
        className={`${wide ? 'flex w-full min-w-0' : 'inline-flex'} items-center rounded-md border border-transparent focus-visible:outline-2`}>{button}</button>
      {at && (
        <div role="menu" aria-label={label} onClick={() => setAt(null)} style={at}
          className="fixed z-20 flex min-w-[260px] flex-col overflow-y-auto rounded-lg border border-border bg-popover py-1 text-left text-[13px] wrap-anywhere whitespace-normal shadow-lg">
          {children}
        </div>
      )}
    </div>
  );
}
function Item({ children, hint, disabled = false, checked = false, onClick, title }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} title={title} onClick={onClick}
      className="flex min-h-8 items-center gap-6 px-3 text-left hover:bg-muted disabled:text-muted-fg disabled:hover:bg-transparent">
      <span className="flex-1">{children}</span>
      {hint && <span className="text-muted-fg">{hint}</span>}
      {checked && <span aria-label="current">✓</span>}
    </button>
  );
}

// A row's ⋯ menu: make it the coding or the reviews default. The items of a subscription desk won't use
// are off, each saying why; any refusal desk-env gives (a role a kind cannot hold) shows in the toast as
// written.
function RowMenu({ s, rows, use }) {
  const why = s.unusable ? `${nameOf(s)} ${s.unusable.why}: sign it in again first.` : undefined;
  const item = (role, label) => {
    const now = roleLine(rows, role);
    return <Item disabled={!!why || s[role] === 'default'} title={why} hint={s[role] === 'default' ? 'already the default' : now ? `replaces ${tagOf(now)}` : undefined} onClick={() => use(s, role)}>{label}</Item>;
  };
  return (
    <Menu label={`${tagOf(s)} actions`} align="right" button={<span aria-hidden="true" className="grid size-7 place-items-center text-[16px] leading-none text-muted-fg">⋯</span>}>
      <div className="px-3 py-1.5 text-xs text-muted-fg">{`${tagOf(s)} · ${nameOf(s)}`}</div>
      {item('coding', 'Use for coding')}
      {item('reviews', 'Use for reviews')}
      {why && <div className="px-3 py-1.5 text-xs text-muted-fg">{why}</div>}
    </Menu>
  );
}

const roleLine = (rows, role) => rows.find((x) => x[role] === 'default');

const GO = 'opencode-go';
const TOKEN_PASS = 'vercel-token-pass';
// The kinds with a Model select, and whose models it lists: OpenCode's for a Go row, which codes only with
// a benched one; Token Pass's featured ones, any of which a Token Pass row codes with.
const MODEL_KINDS = { [GO]: { from: 'OpenCode', benched: true }, [TOKEN_PASS]: { from: 'Token Pass', benched: false } };
// A model id without its `<kind>/`, as the Model column names it.
const shortModel = (kind, m) => (String(m).startsWith(`${kind}/`) ? String(m).replace(`${kind}/`, '') : String(m));

// A Go or Token Pass row's Model cell (board E4): a select of its models, read from
// GET /api/subscriptions/<n>/models each time it opens. On a Go row a benched one can be chosen; one not
// benched is listed, off, as desk runs only a benched model on tickets, and Bench a model… says how to
// bench one. On a Token Pass row every featured model can be chosen.
function ModelMenu({ s, get, choose, bench }) {
  const k = MODEL_KINDS[s.kind];
  const [read, setRead] = useState(null); // null while reading, then { models } or { why }
  const asked = useRef(0);
  const open = async () => {
    const id = ++asked.current;
    setRead(null);
    let got;
    try {
      const r = await get(`/api/subscriptions/${s.n}/models`);
      let body = null;
      try { body = await r.json(); } catch { /* not JSON */ }
      got = r.ok && Array.isArray(body?.models) ? { models: body.models } : { why: body?.error?.message ?? `Desk's server answered ${r.status}.` };
    } catch { got = { why: "Desk couldn't reach its server." }; }
    if (id === asked.current) setRead(got);
  };
  return (
    <Menu label={`${tagOf(s)} model`} wide onOpen={open}
      button={(
        <span className="flex h-7 w-full min-w-0 items-center gap-1 rounded-md border border-border px-2" data-model-select="" title={s.model_label}>
          {/* Without its maker (`moonshotai/`), which would fill the fixed column and cut the model's own name. */}
          <span className="min-w-0 grow truncate text-left">{String(s.model_label).split('/').at(-1)}</span>
          <span className="shrink-0"><Icon name="chevron-down" size={12} /></span>
        </span>
      )}>
      <div className="px-3 py-1.5 text-xs text-muted-fg">{`${tagOf(s)} codes with`}</div>
      {!read && <div className="px-3 py-1.5"><Hold className="h-4 w-40" /></div>}
      {/* Try again reads the list again with the menu kept open (a click in the menu otherwise shuts it). */}
      {read?.why && <Unanswered className="px-3 py-1.5" error={`desk couldn't read ${k.from}'s models: ${read.why}`} retry={(e) => { e?.stopPropagation(); open(); }} />}
      {read?.models?.map((o) => {
        const open = !k.benched || o.benched;
        return (
          <Item key={o.model} disabled={!open} checked={o.model === s.model} title={open ? undefined : "Not benched, so desk won't run it on tickets."}
            hint={k.benched ? <Badge tone={o.benched ? 'done' : 'muted'}>{o.benched ? 'Benched' : 'Not benched'}</Badge> : undefined}
            onClick={() => { if (o.model !== s.model) choose(s, o.model); }}>
            {shortModel(s.kind, o.model)}
          </Item>
        );
      })}
      {k.benched && (
        <>
          <div className="my-1 border-t border-border" />
          <Item onClick={bench}>Bench a model…</Item>
        </>
      )}
    </Menu>
  );
}

// Every cell is two lines tall at most, each cut to its column, so a newer reading moves no row.
const COLS = [{ name: 'Plan', w: 27 }, { name: 'Scope', w: 30 }, { name: 'Allowance', w: 22 }, { name: 'Next check', w: 16 }, { name: 'Actions', w: 5, hidden: true }];
function SubRow({ s, rows, now, use, get, choose, bench, open }) {
  const state = allowanceOf(s), figures = figuresOf(s), work = workOf(s), next = nextCheck(s, now);
  return (
    <tr className={`${ROW} h-15`} data-sub-row={s.n}>
      <td className={CELL}>
        <TextLink data-place={`sub-${s.n}`} className="block max-w-full truncate" title={tagOf(s)} onClick={() => open(s.n)}>{tagOf(s)}</TextLink>
        <span className={UNDER} title={nameOf(s)}>{nameOf(s)}</span>
      </td>
      <td className={CELL}>
        <span className="flex items-center gap-2" data-scope="">{HARNESS[s.kind] ?? s.kind}
          {MODEL_KINDS[s.kind] && !s.restricted && <span className="min-w-0 flex-1"><ModelMenu s={s} get={get} choose={choose} bench={bench} /></span>}</span>
        {!s.restricted && <span className={UNDER} title={work} data-work="">{work}</span>}
      </td>
      <td className={CELL}>
        <Tag key={state.word} tone={state.tone} data-allowance="">{state.word}</Tag>
        {figures && <span key={figures} className={UNDER} title={s.credit?.why ? `desk couldn't read the credit: ${s.credit.why}` : figures} data-figures="">{figures}</span>}
      </td>
      <td className={`${CELL} truncate`} title={next}><span key={next} data-next="">{next}</span></td>
      <td className={`${CELL} text-right`}>{!s.restricted && <RowMenu s={s} rows={rows} use={use} />}</td>
    </tr>
  );
}

// The select of one role in the repo table: its cell reads "Default · #6 Go Plus" or "Pinned · #4 Codex",
// and its menu pins the repo to any subscription (one desk won't use is listed, off) or back to the default.
// Every select is PIN_WIDE across, its text on one line and cut where longer, so neither its chevron nor the
// badge beside it moves as the text changes.
const PIN_WIDE = 'w-54 shrink-0';
function PinMenu({ repo, role, rows, pin }) {
  const def = roleLine(rows, role);
  const pinned = repo[`${role}_pinned`];
  const on = rows.find((x) => x.n === repo[role]) ?? null;
  const heading = `${repo.name} ${role === 'coding' ? 'codes' : 'is reviewed'} on`;
  const text = `${pinned ? 'Pinned' : 'Default'} · ${on ? tagOf(on) : 'none'}`;
  return (
    <span className={PIN_WIDE} data-pin-wide=""><Menu label={`${repo.name} ${role === 'coding' ? 'codes on' : 'reviewed by'}`} wide
      button={(
        <span title={text} className={`flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md border border-border px-2.5 ${pinned ? 'font-medium' : 'text-muted-fg'}`} data-pin={role}>
          <span className="min-w-0 grow truncate text-left">{text}</span>
          <span className="shrink-0"><Icon name="chevron-down" size={13} /></span>
        </span>
      )}>
      <div className="px-3 py-1.5 text-xs text-muted-fg">{heading}</div>
      <Item checked={!pinned} onClick={() => pin(repo, role, 'default')}>{def ? `Default: ${tagOf(def)}` : 'Default'}</Item>
      <div className="my-1 border-t border-border" />
      {rows.map((s) => {
        const w = s.reading?.seven_day ?? s.reading?.monthly ?? s.reading?.five_hour ?? null;
        const hint = s.restricted ? 'another owner’s' : s.unusable ? s.unusable.label.toLowerCase() : w ? `${s.reading?.seven_day ? '7d ' : s.reading?.monthly ? 'month ' : '5h '}${w.pct}%` : 'no data';
        return <Item key={s.n} disabled={!!s.unusable || !!s.restricted} checked={pinned && s.n === repo[role]} hint={hint} onClick={() => pin(repo, role, s)}>{`Pin to ${tagOf(s)}`}</Item>;
      })}
    </Menu></span>
  );
}

// Who waits on the coding default `cs`, as the server groups them, each with its own restart time.
const waitingOn = (cs, subs) => (subs?.waiting ?? []).filter((w) => w.name === cs.name && w.repos.length).map((w) => ({ at: w.at, repos: w.repos }));

// The coding default's limit: the amber banner names it, the repos waiting on it and when it lifts. While
// Claude's limit has new coding work on a fallback vendor, or held with every one full, the verdict card
// says so instead.
function LimitBanner({ rows, subs, chain, now, use, onPin }) {
  const cs = rows.find((x) => x.coding === 'default' && x.limit);
  if (!cs) return null;
  if (cs.kind === 'claude' && (activeVendor(chain) || holdOf(chain))) return null;
  const groups = waitingOn(cs, subs);
  const waiting = groups.flatMap((g) => g.repos);
  const ready = waiting.reduce((n, r) => n + (r.ready ?? 0), 0);
  const kind = windowWord(cs.limit.type);
  const till = (at) => (at != null ? ` until ${resetOf(at, now)}` : '');
  const until = till(cs.limit.at);
  const waits = groups.map((g) => `${listed(g.repos.map((r) => r.name))} wait${g.repos.length === 1 ? 's' : ''}${till(g.at)}`).join('; ');
  const said = waiting.length
    ? `${waits}${ready ? `, with ${plural(ready, 'ticket')} ready` : ''}. desk won't move ${waiting.length === 1 ? 'it' : 'them'} to another subscription.`
    : `No repo is waiting on it${until ? `; it lifts ${resetOf(cs.limit.at, now)}` : ''}.`;
  const full = `${tagOf(cs)} has used its ${kind ? `${kind} ` : ''}allowance.`;
  const other = rows.find((x) => x.kind === 'opencode-go' && x.n !== cs.n && !x.limit && !x.unusable && !x.restricted);
  return (
    <div role="alert" data-limit-banner={cs.n} className="flex items-center gap-3 border-b border-needs-bd bg-needs-bg px-5 py-3 text-[13px]">
      <span className="text-needs"><Icon name="triangle-alert" size={15} /></span>
      {/* Held at two lines, so another ticket or repo waiting moves nothing under the banner. */}
      <p className="line-clamp-2 h-[2lh] flex-1" title={`${full} ${said}`}>
        <b className="font-semibold">{full}</b>
        {` ${said}`}
      </p>
      <Button variant="outline" onClick={onPin}>Pin a repo elsewhere</Button>
      {other && <WriteButton variant="outline" onClick={() => use(other, 'coding')}>{`Use ${tagOf(other)} for coding`}</WriteButton>}
    </div>
  );
}

// The vendor a repo codes on by default: the snapshot's `codes_on` (desk-q-json), else the kind of the
// subscription its coding row names.
function codesOnOf(snapshot, repo, rows) {
  const said = (snapshot?.repos ?? []).find((x) => x.slug === repo.slug)?.codes_on ?? (snapshot?.subscriptions?.repos ?? []).find((x) => x.slug === repo.slug)?.codes_on;
  if (said) return said;
  return vendorOfKind(rows.find((x) => x.n === repo.coding)?.kind);
}

// Why a repo's coding cannot start, or null: nothing here is what it codes on, or that is off. `on` is the
// row it codes on, `sr` the snapshot's word on its account.
function cannotStart(name, repo, on, sr) {
  const stop = `so ${name} can't start work.`;
  if (sr?.unread) return null;
  if (on) return on.rule === 'off' ? `${tagOf(on)} is off, ${stop} Turn it back on from its page, or pick another subscription for it.` : null;
  if (sr?.off) return `The subscription on this computer signed in to ${sr.email}, ${sr.off}, is off, ${stop} Turn ${sr.off} back on, or pick another subscription for it.`;
  if (repo.coding_pinned) return `No subscription on this computer is signed in to ${sr?.email ?? 'the account it is pinned to'}, ${stop} Pick another subscription for it, or add one signed in to that account.`;
  return `This computer has no coding default, ${stop} Set one, or pick another subscription for it.`;
}

// A refused read keeps desk's text; no answer at all is the server down.
const failed = (message) => (message === null ? { down: true } : { why: message || 'See the server log.' });

// `url` read again when the server's usage reading moves, and on the screen's 30 s tick, once the read before
// has answered: a read slower than those would otherwise be replaced each time and never shown. None while
// `url` is null.  -> [answer, reload]
export function useSubscriptions(get, url, subs, now) {
  const [asked, setAsked] = useState({ subs, now, over: null });
  const [answer, reload] = useRead(get, url, failed, [asked]);
  useEffect(() => {
    if (answer !== asked.over && (asked.subs !== subs || asked.now !== now)) setAsked({ subs, now, over: answer });
  }, [answer, asked, subs, now]);
  return [answer, reload];
}

// Why the list `answer` cannot be shown, with Try again.
export function SubsUnread({ answer, reload }) {
  if (answer.down) return <span data-server-down=""><Unanswered error="Desk's server didn't answer, so the subscriptions can't be read. Your queues are safe: workers keep running without it." retry={reload} /></span>;
  return <span data-subs-error=""><Unanswered error={`desk couldn't read this computer's subscriptions: ${answer.why ?? 'See the server log.'}`} retry={reload} /></span>;
}

const PANE = `${GUTTER} py-4.5`;

// `sized` is whether the snapshot is in, or known not to be coming (App.jsx). The limit banner, the fallback
// card and When Claude is full are drawn from it, so what sits under them waits for it. `note` is what a
// subscription's own page did as it closed, said here in the toast.
export function SubscriptionsTab({ get, snapshot, sized = snapshot != null, now, go = () => {}, models = false, note = null, noted = () => {} }) {
  const subs = snapshot?.subscriptions ?? null;
  // Read here, beside its stamp: a stamp drawn again without its reader leaves the read nothing to run on a reload.
  const [answer, reload] = useSubscriptions(get, LIST, subs, now);
  const [chain, setChain] = useChain(snapshot);
  const [toast, setToast] = useState(note && { text: note, id: 0 });
  useEffect(() => { if (note) noted(); }, []);
  const [adding, setAdding] = useState(false);
  const said = useRef(0);
  const say = (t) => setToast(t ? { ...t, id: ++said.current } : null);
  const read = Array.isArray(answer?.subscriptions) ? answer : null;
  const rows = read?.subscriptions ?? [];
  const repos = read?.repos ?? [];
  const repoNames = new Map((subs?.repos ?? []).map((r) => [r.slug, r.name]));
  const nameOfRepo = (r) => repoNames.get(r.slug) ?? String(r.slug).replace(/^.*__/, '');

  // Make `s` the default of `role`. The answer's `was` is the default before, and Undo makes it so again.
  const use = async (s, role) => {
    const r = await postJson(get, `/api/subscriptions/${s.n}/role`, { role, ...who(s) });
    reload();
    if (r.phase !== 'done') { say({ failed: true, text: `Couldn't change ${role}: ${r.message}` }); return; }
    const was = r.body?.was ?? null;
    const wasRow = was && rows.find((x) => x.n === was.n);
    const wasTag = was && (wasRow ? tagOf(wasRow) : `#${was.n}`);
    const workers = role === 'coding' ? running(was?.workers) : 0;
    const text = role === 'coding' ? `Coding now uses ${tagOf(s)}.${workers ? ` ${plural(workers, 'worker')} finish${workers === 1 ? 'es' : ''} on ${wasTag}.` : ''}`
      : `Reviews now use ${tagOf(s)}.`;
    const onUndo = was && (async () => {
      setToast(null);
      const u = await postJson(get, `/api/subscriptions/${was.n}/role`, { role, kind: was.kind, name: was.name });
      reload();
      if (u.phase !== 'done') say({ failed: true, text: `Couldn't put ${wasTag} back: ${u.message}` });
    });
    say({ text, onUndo });
  };
  // Pin `repo`'s `role` to `to` (a subscription row), or back to the default.
  // Undo puts back the pin, or the default, it had: none where that was a subscription no longer listed.
  const pin = async (repo, role, to, undoing = false) => {
    const was = repo[`${role}_pinned`] ? rows.find((x) => x.n === repo[role] && !x.restricted) ?? null : 'default';
    const body = to === 'default' ? { subscription: 'default' } : { subscription: to.n, ...who(to) };
    const r = await postJson(get, `/api/repos/${encodeURIComponent(repo.slug)}/${role}`, body, 'PUT');
    reload();
    if (r.phase !== 'done') { say({ failed: true, text: `Couldn't pin ${nameOfRepo(repo)}: ${r.message}` }); return; }
    say({ text: `${nameOfRepo(repo)} ${role === 'coding' ? 'codes' : 'is reviewed'} on ${to === 'default' ? 'the default again' : tagOf(to)}.`,
      onUndo: was && !undoing ? () => { setToast(null); pin(repo, role, was, true); } : null });
  };
  // Go subscription `s` codes with `model` from new work on: workers running finish on the one they began
  // with.
  const choose = async (s, model) => {
    const r = await postJson(get, `/api/subscriptions/${s.n}/model`, { model, ...who(s) }, 'PUT');
    reload();
    if (r.phase !== 'done') { say({ failed: true, text: `Couldn't change ${tagOf(s)}'s model: ${r.message}` }); return; }
    const was = s.model;
    const short = (m) => shortModel(s.kind, m);
    say({ text: `${tagOf(s)} now codes with ${short(model)}. ${was ? `Running workers finish on ${short(was)}; new workers use ${short(model)}.` : `New workers use ${short(model)}.`}` });
  };
  // The bench run and its report, as the server gives them (desk-q-model.mjs benchCommand).
  const bench = () => say({ text: `To bench a model, run ${read.bench}. Once it passes, choose it here.` });
  const closeAdd = () => { setAdding(false); reload(); };
  const added = (name) => { closeAdd(); say({ text: `${name} is added, unused for coding and reviews.` }); };

  if (!read || !sized) return <div className={PANE}>{answer && !read ? <SubsUnread answer={answer} reload={reload} /> : <Hold className="h-9 w-full" />}</div>;
  const hidden = rows.filter((s) => s.restricted).length;
  const coding = roleLine(rows, 'coding');
  const reviews = roleLine(rows, 'reviews');
  const workers = rows.reduce((n, s) => n + running(s.workers), 0);
  const roles = `Coding uses ${coding ? tagOf(coding) : 'none'} · Reviews use ${reviews ? tagOf(reviews) : 'none'}${workers ? ` · ${plural(workers, 'worker')} running` : ''}`;
  return (
    <>
      <LimitBanner rows={rows} subs={subs} chain={chain} now={now} use={use}
        onPin={() => document.getElementById('repos-pins')?.scrollIntoView?.({ block: 'start' })} />
      {/* Drawn with no snapshot to go by, it is drawn afresh once one brings the parts above. */}
      <div key={snapshot ? 'under' : 'early'} data-subs-body="" className={`flex flex-col gap-6 ${PANE}`}>
        {read.errors?.length > 0 && (
          <p role="alert" className="rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]" data-subs-error="">{`desk couldn't read all of the subscriptions file: ${read.errors.join('; ')}`}</p>
        )}
        <FallbackVerdict chain={chain} rows={rows} now={now} onOrder={() => document.getElementById('fallback-title')?.scrollIntoView?.({ block: 'start' })} />
        <section aria-labelledby="subs-title" className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="subs-title" className="text-[17px] font-semibold tracking-tight">Subscriptions</h2>
            {/* One line, whatever joins it. The read stamp takes only the room the text leaves, so the text is cut
                just where the two do not fit. */}
            <span className="min-w-0 truncate text-[13px] text-muted-fg" title={roles} data-roles="">{roles}</span>
            <ResourceStamp key={roles} className="flex-[1_0_0%]!" url={LIST} />
            <Button variant="outline" className="ml-auto" onClick={() => setAdding(true)}>+ Add subscription</Button>
          </div>
          <p className="m-0 text-[13px] text-muted-fg">{`Plans are changed here. Open one to see its limits and the routes that share them.${hidden ? ` ${hidden === 1 ? 'One belongs' : `${hidden} belong`} to another owner, so ${hidden === 1 ? 'its' : 'their'} figures stay hidden.` : ''}`}</p>
          <BoardTable label="Subscriptions" cols={COLS}>
            <tbody>{rows.map((s) => <SubRow key={s.n} s={s} rows={rows} now={now} use={use} get={get} choose={choose} bench={bench} open={(n) => go(accountPath(n))} />)}</tbody>
          </BoardTable>
          {models && <TextLink className="self-start text-[13px]" onClick={() => go('/models')}>View my models →</TextLink>}
          {rows.some((s) => s.kind === GO) && (
            <p className="text-[12.5px] text-muted-fg">Go and Go Plus can run any model OpenCode Go offers; the list comes from OpenCode for this account. desk runs a model on tickets only once it has passed the bench, so the others are listed but can't be chosen. Running workers finish on the model they started with.</p>
          )}
          {rows.some((s) => s.kind === TOKEN_PASS) && (
            <p className="text-[12.5px] text-muted-fg" data-token-pass-note="">Token Pass codes with any of its featured models. Its allowance is the credit left on the team's Token Pass, and its next check the day that resets, as Vercel reports them.</p>
          )}
        </section>
        <FallbackOrder chain={chain} rows={rows} now={now} get={get} say={say} onChain={setChain} />
        <section aria-labelledby="repos-pins" className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="repos-pins" className="text-[15px] font-semibold tracking-tight">Repos</h2>
            <span className="text-[13px] text-muted-fg">Each repo uses the defaults unless you pin it to a subscription</span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border">
            {/* Each role's column fits its select with the badge beside it ("Waits until Wed 23:58", "Same reviewer");
                Repo takes the rest. */}
            <table className="w-full min-w-[1000px] table-fixed text-[13px]">
              <colgroup>{['', 'w-96', 'w-86', 'w-18', 'w-18'].map((w, i) => <col key={i} className={w} />)}</colgroup>
              <thead className="bg-subtle text-left text-xs text-muted-fg">
                <tr className="h-9"><th className="px-3 font-medium">Repo</th><th className="px-3 font-medium">Codes on</th><th className="px-3 font-medium">Reviewed by</th>
                  <th className="px-3 text-right font-medium">Workers</th><th className="px-3 text-right font-medium">Ready</th></tr>
              </thead>
              <tbody>
                {repos.map((r) => {
                  const name = nameOfRepo(r);
                  const sr = (subs?.repos ?? []).find((x) => x.slug === r.slug);
                  const waits = (subs?.waiting ?? []).find((w) => w.repos.some((x) => x.name === name));
                  const codesOn = codesOnOf(snapshot, r, rows);
                  const line = codesOnLine({ chain, rows, repo: r, codesOn, now });
                  const cannot = cannotStart(name, r, rows.find((x) => x.n === r.coding), sr);
                  return [
                    <tr key={r.slug} className="h-11 border-t border-border" data-repo-row={name}>
                      <td className="truncate px-3 font-medium" title={name}>{name}</td>
                      <td className="px-3">
                        <span className="flex flex-col gap-0.5 py-1.5">
                          <span className="inline-flex items-center gap-2">
                            <PinMenu repo={{ ...r, name }} role="coding" rows={rows} pin={pin} />
                            {waits?.at != null && <Badge tone="needs">{`Waits until ${resetOf(waits.at, now)}`}</Badge>}
                          </span>
                          {line && <span title={line} className="truncate text-xs text-muted-fg" data-codes-on={codesOn ?? ''}>{line}</span>}
                        </span>
                      </td>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <PinMenu repo={{ ...r, name }} role="reviews" rows={rows} pin={pin} />
                          {r.same_reviewer && <Badge tone="needs">Same reviewer</Badge>}
                        </span>
                      </td>
                      <td key={`workers ${sr?.workers}`} className="px-3 text-right tabular-nums">{sr?.workers ?? 0}</td>
                      <td key={`ready ${sr?.ready}`} className="px-3 text-right tabular-nums">{sr?.ready ?? 0}</td>
                    </tr>,
                    cannot && (
                      <tr key={`${r.slug} cannot`} className="border-t border-border">
                        <td colSpan={5} className="px-3 py-2.5"><p role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]" data-cannot={name}>{cannot}</p></td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </div>
          {!repos.length && <p className="text-[13px] text-muted-fg">No repo is set up on this computer yet.</p>}
          <p className="text-[12.5px] text-muted-fg">New workers start on a pin from the next pass; running ones finish where they are.{codesOnNote(chain) ? ` ${codesOnNote(chain)}` : ''}</p>
          {models && <TextLink className="self-start text-[13px]" data-place="routing" onClick={() => go(ROUTING)}>See what each ticket waits for →</TextLink>}
        </section>
      </div>
      {adding && <AddSubscription get={get} onClose={closeAdd} onAdded={added} />}
      {toast && <Toast key={toast.id} text={toast.text} failed={toast.failed} onUndo={toast.onUndo} ms={UNDO_MS} onDismiss={() => setToast(null)} />}
    </>
  );
}
