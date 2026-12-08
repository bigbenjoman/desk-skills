// Usage & costs' Subscriptions tab (/usage/subscriptions, DS-1274's E1, E2, E3 and E5): every subscription
// in one table numbered as desk-q numbers it, with a row menu that makes one the coding or reviews default
// (a toast says what moved, with Undo for 10 s), a repo table whose menus pin either role, and a banner
// while the coding default is at a limit. It reads GET /api/subscriptions and writes through
// POST /api/subscriptions/<n>/role and PUT /api/repos/<slug>/coding|reviews, which run desk-env.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { Button, dayTime, resultOf, WriteButton } from './system.jsx';
import { plural, listed } from './words.js';

const UNDO_MS = 10_000;
const BADGE = { all: 'bg-done-bg text-done ring-done-bd', some: 'bg-background text-foreground ring-border', out: 'bg-fail-bg text-fail ring-fail-bd', wait: 'bg-needs-bg text-needs ring-needs-bd' };
const Badge = ({ tone, children, ...rest }) => (
  <span {...rest} className={`inline-flex h-5 items-center rounded-full px-2 text-[11.5px] font-medium whitespace-nowrap ring-1 ring-inset ${BADGE[tone]}`}>{children}</span>
);

// "Claude Ultra", "Codex", "Go Plus" or "Go": the plan as desk-q's PLAN column names it.
export function planOf(s) {
  if (s.kind === 'codex') return 'Codex';
  if (s.kind === 'opencode-go') return !s.plan ? 'Go' : /^go\b/i.test(s.plan) ? s.plan : `Go ${s.plan}`;
  return !s.plan ? 'Claude' : /^claude\b/i.test(s.plan) ? s.plan : `Claude ${s.plan}`;
}
// "#6 Go Plus": what messages call a subscription.
export const tagOf = (s) => `#${s.n} ${planOf(s)}`;
const nameOf = (s) => s.account ?? s.name;
const who = (s) => ({ kind: s.kind, name: s.name });
const goShort = (m) => String(m).replace(/^opencode-go\//, '');

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A window's reset as a limit cell shows it: a time today, a weekday within the week, else the date.
function resetOf(at, now) {
  const d = new Date(at);
  const days = Math.floor((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return dayTime(at).split(' ')[1];
  return days < 7 ? dayTime(at) : `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]}`;
}
const WINDOWS = [['5 hour', 'five_hour'], ['7 day', 'seven_day'], ['Month', 'monthly']];

// The role a row holds, as a badge: all repos where it is the default, "n repos" where repos pin it, else a dash.
function RoleCell({ s, role }) {
  if (s[role] === 'default') return <Badge tone="all" data-role={role}>All repos</Badge>;
  const pins = s[`${role}_repos`] ?? [];
  return pins.length ? <Badge tone="some" data-role={role}>{pins.length === 1 ? '1 repo' : `${pins.length} repos`}</Badge> : <span className="text-muted-fg">—</span>;
}

function LimitCell({ s, k, now }) {
  const r = s.reading;
  const w = r?.[k] ?? null;
  if (!w) return <td className="px-3 text-muted-fg">{r?.none?.includes(k) ? 'n/a' : 'no data'}</td>;
  return (
    <td className="px-3 whitespace-nowrap tabular-nums" data-window={k}>
      <b className={`font-semibold ${w.pct >= 90 || s.limit?.type === k ? 'text-needs' : ''}`}>{`${w.pct}%`}</b>
      {w.resets_at != null && <>{' '}<span className="ml-1 text-muted-fg">{resetOf(w.resets_at, now)}</span></>}
    </td>
  );
}

// A menu laid under its button: Escape or a click elsewhere closes it, and its items are menuitems.
function Menu({ label, button, children, align = 'left', className = '' }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  return (
    <div ref={box} className={`relative inline-block ${className}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center rounded-md border border-transparent focus-visible:outline-2">{button}</button>
      {open && (
        <div role="menu" aria-label={label} onClick={() => setOpen(false)}
          className={`absolute z-20 mt-1 flex min-w-[260px] flex-col rounded-lg border border-border bg-popover py-1 text-[13px] shadow-lg ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {children}
        </div>
      )}
    </div>
  );
}
function Item({ children, hint, disabled = false, checked = false, onClick, title }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} title={title} onClick={onClick}
      className="flex h-8 items-center gap-6 px-3 text-left hover:bg-muted disabled:text-muted-fg disabled:hover:bg-transparent">
      <span className="flex-1">{children}</span>
      {hint && <span className="text-muted-fg">{hint}</span>}
      {checked && <span aria-label="current">✓</span>}
    </button>
  );
}

// A row's ⋯ menu: make it the coding or the reviews default. A signed-out subscription's items are off,
// each saying why; any refusal desk-env gives (a role a kind cannot hold) shows in the toast as written.
function RowMenu({ s, rows, use }) {
  const codingNow = rows.find((x) => x.coding === 'default');
  const reviewsNow = rows.find((x) => x.reviews === 'default');
  const why = s.signed_out ? `${nameOf(s)} is signed out: sign it in again first.` : undefined;
  const item = (role, label, now) => (
    <Item disabled={!!why || s[role] === 'default'} title={why} hint={s[role] === 'default' ? 'already the default' : now ? `replaces ${tagOf(now)}` : undefined} onClick={() => use(s, role)}>{label}</Item>
  );
  return (
    <Menu label={`${tagOf(s)} actions`} align="right" button={<span aria-hidden="true" className="grid size-7 place-items-center text-[16px] leading-none text-muted-fg">⋯</span>}>
      <div className="px-3 py-1.5 text-xs text-muted-fg">{`${tagOf(s)} · ${nameOf(s)}`}</div>
      {item('coding', 'Use for coding', codingNow)}
      {item('reviews', 'Use for reviews', reviewsNow)}
      {why && <div className="px-3 py-1.5 text-xs text-muted-fg">{why}</div>}
    </Menu>
  );
}

const roleLine = (rows, role) => rows.find((x) => x[role] === 'default');

function SubRow({ s, rows, now, use }) {
  return (
    <tr className="h-11 border-t border-border" data-sub-row={s.n}>
      <td className="px-3 text-muted-fg tabular-nums">{s.n}</td>
      <td className="px-3 font-medium">{nameOf(s)}</td>
      <td className="px-3">{planOf(s)}</td>
      <td className="px-3 text-muted-fg" data-model="">{s.kind === 'opencode-go' ? (s.model ? goShort(s.model) : 'not set') : 'n/a'}</td>
      <td className="px-3"><RoleCell s={s} role="coding" /></td>
      <td className="px-3"><RoleCell s={s} role="reviews" /></td>
      {s.signed_out ? (
        <td colSpan={4} className="px-3" data-signed-out="">
          <span className="inline-flex items-center gap-3"><Badge tone="out">Signed out</Badge><span className="text-muted-fg">desk won't use it until you sign it back in</span></span>
        </td>
      ) : (
        <>
          {WINDOWS.map(([, k]) => <LimitCell key={k} s={s} k={k} now={now} />)}
          <td className="px-3 tabular-nums">{s.workers && (s.workers.local || s.workers.cloud) ? s.workers.local + s.workers.cloud : ''}</td>
        </>
      )}
      <td className="w-10 px-2 text-right"><RowMenu s={s} rows={rows} use={use} /></td>
    </tr>
  );
}

// The select of one role in the repo table: its cell reads "Default · #6 Go Plus" or "Pinned · #4 Codex",
// and its menu pins the repo to any subscription (a signed-out one is listed, off) or back to the default.
function PinMenu({ repo, role, rows, pin }) {
  const def = roleLine(rows, role);
  const pinned = repo[`${role}_pinned`];
  const on = rows.find((x) => x.n === repo[role]) ?? null;
  const heading = `${repo.name} ${role === 'coding' ? 'codes' : 'is reviewed'} on`;
  const text = `${pinned ? 'Pinned' : 'Default'} · ${on ? tagOf(on) : 'none'}`;
  return (
    <Menu label={`${repo.name} ${role === 'coding' ? 'codes on' : 'reviewed by'}`}
      button={(
        <span className={`inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 ${pinned ? 'font-medium' : 'text-muted-fg'}`} data-pin={role}>
          <span>{text}</span>
          <Icon name="chevron-down" size={13} />
        </span>
      )}>
      <div className="px-3 py-1.5 text-xs text-muted-fg">{heading}</div>
      <Item checked={!pinned} onClick={() => pin(repo, role, 'default')}>{def ? `Default: ${tagOf(def)}` : 'Default'}</Item>
      <div className="my-1 border-t border-border" />
      {rows.map((s) => {
        const w = s.reading?.seven_day ?? s.reading?.monthly ?? s.reading?.five_hour ?? null;
        const hint = s.signed_out ? 'signed out' : w ? `${s.reading?.seven_day ? '7d ' : s.reading?.monthly ? 'month ' : '5h '}${w.pct}%` : 'no data';
        return <Item key={s.n} disabled={s.signed_out} checked={pinned && s.n === repo[role]} hint={hint} onClick={() => pin(repo, role, s)}>{`Pin to ${tagOf(s)}`}</Item>;
      })}
    </Menu>
  );
}

// Dismissed after 10 s; Undo runs `undo` once.
function UndoToast({ toast, onDismiss }) {
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(onDismiss, UNDO_MS);
    return () => clearTimeout(t);
  }, [toast]);
  if (!toast) return null;
  return (
    <div role="status" data-toast="" className="fixed right-4 bottom-4 z-30 flex max-w-[520px] items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 text-[13.5px] shadow-lg">
      <span className={toast.failed ? 'text-fail' : 'text-done'} aria-hidden="true">{toast.failed ? '✕' : '✓'}</span>
      <span className="flex-1">{toast.text}</span>
      {toast.undo && <Button variant="outline" onClick={toast.undo}>Undo</Button>}
      <Button variant="ghost" aria-label="Dismiss" onClick={onDismiss}>Dismiss</Button>
    </div>
  );
}

// GET /api/subscriptions, read again when `rev` (the change stream's) moves or `reload` is called.
// { read, down, why }: `down` is a server that did not answer; `why` desk's own refusal text.
export function useSubscriptions(get, rev, shown = true) {
  const [state, setState] = useState({ read: null, down: false, why: null });
  const seq = useRef(0);
  // The window's `get` may be a new function each draw, so the latest is kept apart from what re-reads.
  const getRef = useRef(get);
  getRef.current = get;
  const load = useCallback(async () => {
    const mine = ++seq.current;
    let next;
    try {
      const r = await getRef.current('/api/subscriptions');
      const body = await r.json();
      next = r.ok && Array.isArray(body?.subscriptions) ? { read: body, down: false, why: null }
        : { read: null, down: false, why: body?.error?.message ?? `Desk's server answered ${r.status}. See the server log.` };
    } catch { next = { read: null, down: true, why: null }; }
    if (mine === seq.current) setState((was) => ({ ...next, read: next.read ?? (next.down ? null : was.read) }));
  }, []);
  useEffect(() => { if (shown) load(); }, [load, rev, shown]);
  return { ...state, reload: load };
}

async function send(get, method, url, body) {
  try {
    const r = await get(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let json = null;
    const copy = r.clone?.() ?? r;
    const res = await resultOf(r);
    try { json = await copy.json(); } catch { /* not JSON */ }
    return { ...res, body: json };
  } catch {
    return { phase: 'failed', message: "Desk couldn't reach its server, so nothing changed. Try again once it's back.", body: null };
  }
}

// The coding default's limit: the amber banner names it, the repos waiting on it and when it lifts.
function LimitBanner({ rows, repos, repoNames, readyOf, now, use, onPin }) {
  const cs = rows.find((x) => x.coding === 'default' && x.limit);
  if (!cs) return null;
  const waiting = repos.filter((r) => r.coding === cs.n);
  const names = waiting.map((r) => repoNames.get(r.slug) ?? r.slug);
  const kind = { five_hour: '5-hour', seven_day: '7-day', monthly: 'monthly' }[cs.limit.type] ?? null;
  const until = cs.limit.at != null ? resetOf(cs.limit.at, now) : null;
  const ready = waiting.reduce((n, r) => n + (readyOf.get(r.slug) ?? 0), 0);
  const other = rows.find((x) => x.kind === 'opencode-go' && x.n !== cs.n && !x.limit && !x.signed_out);
  return (
    <div role="alert" data-limit-banner={cs.n} className="flex items-center gap-3 border-b border-needs-bd bg-needs-bg px-5 py-3 text-[13px]">
      <span className="text-needs"><Icon name="triangle-alert" size={15} /></span>
      <p className="flex-1">
        <b className="font-semibold">{`${tagOf(cs)} has used its ${kind ? `${kind} ` : ''}allowance.`}</b>
        {` ${names.length ? `${listed(names)} wait${names.length === 1 ? 's' : ''}` : 'Nothing waits on it'}${until ? ` until ${until}` : ''}${ready ? `, with ${plural(ready, 'ticket')} ready` : ''}. desk won't move ${names.length === 1 ? 'it' : 'them'} to another subscription.`}
      </p>
      <Button variant="outline" onClick={onPin}>Pin a repo elsewhere</Button>
      {other && <WriteButton variant="outline" onClick={() => use(other, 'coding')}>{`Use ${tagOf(other)} for coding`}</WriteButton>}
    </div>
  );
}

export function SubscriptionsTab({ get, rev, snapshot, onAdd, now = Date.now() }) {
  const { read, down, why, reload } = useSubscriptions(get, rev);
  const [toast, setToast] = useState(null);
  const [asking, setAsking] = useState(false);
  const rows = read?.subscriptions ?? [];
  const repos = read?.repos ?? [];
  const repoNames = new Map((snapshot?.subscriptions?.repos ?? []).map((r) => [r.slug, r.name]));
  const nameOfRepo = (r) => repoNames.get(r.slug) ?? String(r.slug).replace(/^.*__/, '');

  // Make `s` the default of `role`. The answer's `was` is the default before, and Undo makes it so again.
  const use = async (s, role) => {
    const r = await send(get, 'POST', `/api/subscriptions/${s.n}/role`, { role, ...who(s) });
    if (r.phase !== 'done') { setToast({ failed: true, text: `Couldn't change ${role === 'coding' ? 'coding' : 'reviews'}: ${r.message}` }); return; }
    const was = r.body?.was ? { ...r.body.was, tag: tagOf(rows.find((x) => x.n === r.body.was.n) ?? r.body.was) } : null;
    const workers = role === 'coding' && was?.workers ? (was.workers.local ?? 0) + (was.workers.cloud ?? 0) : 0;
    const text = role === 'coding' ? `Coding now uses ${tagOf(s)}.${workers ? ` ${plural(workers, 'worker')} finish${workers === 1 ? 'es' : ''} on ${was.tag}.` : ''}`
      : `Reviews now use ${tagOf(s)}.`;
    const undo = was && (async () => {
      setToast(null);
      const u = await send(get, 'POST', `/api/subscriptions/${was.n}/role`, { role, kind: was.kind, name: was.name });
      if (u.phase !== 'done') setToast({ failed: true, text: `Couldn't put ${was.tag} back: ${u.message}` });
      reload();
    });
    setToast({ text, undo });
    reload();
  };
  // Pin `repo`'s `role` to `to` (a subscription row), or back to the default.
  const pin = async (repo, role, to) => {
    const body = to === 'default' ? { subscription: 'default' } : { subscription: to.n, ...who(to) };
    const r = await send(get, 'PUT', `/api/repos/${encodeURIComponent(repo.slug)}/${role}`, body);
    if (r.phase !== 'done') { setToast({ failed: true, text: `Couldn't pin ${nameOfRepo(repo)}: ${r.message}` }); return; }
    setToast({ text: to === 'default' ? `${nameOfRepo(repo)} ${role === 'coding' ? 'codes' : 'is reviewed'} on the default again.` : `${nameOfRepo(repo)} ${role === 'coding' ? 'codes' : 'is reviewed'} on ${tagOf(to)}.` });
    reload();
  };

  if (down) {
    return (
      <div className="max-w-[1180px] p-5">
        <div role="alert" data-server-down="" className="flex items-center gap-3 rounded-lg border border-border p-4 text-[13px]">
          <div className="flex-1"><b className="font-semibold">Desk can't reach its local server</b>
            <p className="text-muted-fg">The subscriptions can't be read until it answers. Your queues are safe: workers keep running without it.</p></div>
          <Button variant="primary" onClick={reload}>Try now</Button>
        </div>
      </div>
    );
  }
  if (!read) {
    return (
      <div className="max-w-[1180px] p-5">
        {why ? <p role="alert" data-subs-error="" className="rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]">{`desk couldn't read this computer's subscriptions: ${why}`}</p>
          : <p className="text-[13px] text-muted-fg">Reading the subscriptions…</p>}
      </div>
    );
  }
  const coding = roleLine(rows, 'coding');
  const reviews = roleLine(rows, 'reviews');
  const workers = rows.reduce((n, s) => n + (s.workers ? (s.workers.local ?? 0) + (s.workers.cloud ?? 0) : 0), 0);
  return (
    <>
      <LimitBanner rows={rows} repos={repos} repoNames={repoNames} readyOf={new Map((snapshot?.subscriptions?.repos ?? []).map((r) => [r.slug, r.ready]))} now={now} use={use}
        onPin={() => document.getElementById('repos-pins')?.scrollIntoView?.({ block: 'start' })} />
      <div className="flex max-w-[1180px] flex-col gap-6 p-5">
        {read.errors?.length > 0 && (
          <p role="alert" className="rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]" data-subs-error="">{`desk couldn't read all of the subscriptions file: ${read.errors.join('; ')}`}</p>
        )}
        <section aria-labelledby="subs-title" className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="subs-title" className="text-[15px] font-semibold tracking-tight">Subscriptions</h2>
            <span className="text-[13px] text-muted-fg" data-roles="">
              {`Coding uses ${coding ? tagOf(coding) : 'none'} · Reviews use ${reviews ? tagOf(reviews) : 'none'}`}
              {workers ? ` · ${plural(workers, 'worker')} running` : ''}
            </span>
            <Button variant="outline" className="ml-auto" onClick={onAdd}>+ Add subscription</Button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead className="bg-subtle text-left text-xs text-muted-fg">
                <tr className="h-9">
                  {['#', 'Subscription', 'Plan', 'Model', 'Coding', 'Reviews', '5 hour', '7 day', 'Month', 'Workers'].map((h) => <th key={h} className="px-3 font-medium">{h}</th>)}
                  <th className="w-10"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>{rows.map((s) => <SubRow key={s.n} s={s} rows={rows} now={now} use={use} />)}</tbody>
            </table>
          </div>
        </section>
        <section aria-labelledby="repos-pins" className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <h2 id="repos-pins" className="text-[15px] font-semibold tracking-tight">Repos</h2>
            <span className="text-[13px] text-muted-fg">Each repo uses the defaults unless you pin it to a subscription</span>
          </div>
          <div className="overflow-hidden rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead className="bg-subtle text-left text-xs text-muted-fg">
                <tr className="h-9"><th className="px-3 font-medium">Repo</th><th className="px-3 font-medium">Codes on</th><th className="px-3 font-medium">Reviewed by</th>
                  <th className="px-3 text-right font-medium">Workers</th><th className="px-3 text-right font-medium">Ready</th></tr>
              </thead>
              <tbody>
                {repos.map((r) => {
                  const sr = (snapshot?.subscriptions?.repos ?? []).find((x) => x.slug === r.slug);
                  const waits = rows.find((x) => x.n === r.coding && x.limit);
                  return (
                    <tr key={r.slug} className="h-11 border-t border-border" data-repo-row={nameOfRepo(r)}>
                      <td className="px-3 font-medium">{nameOfRepo(r)}</td>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <PinMenu repo={{ ...r, name: nameOfRepo(r) }} role="coding" rows={rows} pin={pin} />
                          {waits && waits.limit.at != null && <Badge tone="wait">{`Waits until ${resetOf(waits.limit.at, now)}`}</Badge>}
                        </span>
                      </td>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <PinMenu repo={{ ...r, name: nameOfRepo(r) }} role="reviews" rows={rows} pin={pin} />
                          {r.same_reviewer && <Badge tone="wait">Same reviewer</Badge>}
                        </span>
                      </td>
                      <td className="px-3 text-right tabular-nums">{sr?.workers ?? 0}</td>
                      <td className="px-3 text-right tabular-nums">{sr?.ready ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!repos.length && <p className="text-[13px] text-muted-fg">No repo is set up on this computer yet.</p>}
          <p className="text-[12.5px] text-muted-fg">New workers start on a pin from the next pass; running ones finish where they are.</p>
        </section>
      </div>
      <UndoToast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
