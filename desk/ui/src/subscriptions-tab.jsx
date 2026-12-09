// Usage & costs' Subscriptions tab (/usage/subscriptions): every subscription in one table numbered as
// desk-q numbers it, with a row menu that makes one the coding or reviews default (a toast says what
// moved, with Undo for 10 s), a repo table whose menus pin either role, and a banner while the coding
// default is at a limit. It reads GET /api/subscriptions and writes through
// POST /api/subscriptions/<n>/role and PUT /api/repos/<slug>/coding|reviews, which run desk-env. Which
// repos wait on a limit comes from the snapshot's `subscriptions` (desk-q-model subscriptionsJson).
import { useEffect, useRef, useState } from 'react';
import { useRead } from './fetch-json.js';
import { Icon } from './icons.jsx';
import { postJson } from './subscription-writes.jsx';
import { Badge, Button, dayTime, Toast, WriteButton } from './system.jsx';
import { windowWord } from './usage-figures.js';
import { plural, listed } from './words.js';

const UNDO_MS = 10_000;

// "#6 Go Plus": what messages call a subscription.
const tagOf = (s) => `#${s.n} ${s.plan_label ?? s.kind}`;
const nameOf = (s) => s.account ?? s.name;
const who = (s) => ({ kind: s.kind, name: s.name });
const running = (w) => (w ? (w.local ?? 0) + (w.cloud ?? 0) : 0);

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
  if (s[role] === 'default') return <Badge tone="done" data-role={role}>All repos</Badge>;
  const pins = s[`${role}_repos`] ?? [];
  return pins.length ? <Badge tone="outline" data-role={role}>{plural(pins.length, 'repo')}</Badge> : <span className="text-muted-fg">—</span>;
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

// A menu laid under its button, or over it where there is more room above: fixed to the window, so a
// table's own scroll box never cuts it off. Escape, a click elsewhere, a scroll or a resize closes it.
function Menu({ label, button, children, align = 'left' }) {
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
    setAt({
      ...(align === 'right' ? { right: window.innerWidth - r.right } : { left: r.left }),
      ...(up ? { bottom: window.innerHeight - r.top + 4, maxHeight: r.top - 12 } : { top: r.bottom + 4, maxHeight: window.innerHeight - r.bottom - 12 }),
    });
  };
  return (
    <div ref={box} className="inline-block" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAt(null); } }}>
      <button type="button" aria-haspopup="menu" aria-expanded={!!at} aria-label={label} onClick={toggle}
        className="inline-flex items-center rounded-md border border-transparent focus-visible:outline-2">{button}</button>
      {at && (
        <div role="menu" aria-label={label} onClick={() => setAt(null)} style={at}
          className="fixed z-20 flex min-w-[260px] flex-col overflow-y-auto rounded-lg border border-border bg-popover py-1 text-left text-[13px] shadow-lg">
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

function SubRow({ s, rows, now, use }) {
  return (
    <tr className="h-11 border-t border-border" data-sub-row={s.n}>
      <td className="px-3 text-muted-fg tabular-nums">{s.n}</td>
      <td className="px-3 font-medium">{nameOf(s)}</td>
      <td className="px-3">{s.plan_label}</td>
      <td className="px-3 text-muted-fg" data-model="">{s.model_label}</td>
      <td className="px-3"><RoleCell s={s} role="coding" /></td>
      <td className="px-3"><RoleCell s={s} role="reviews" /></td>
      {s.unusable ? (
        <td colSpan={4} className="px-3" data-unusable="">
          <span className="inline-flex items-center gap-3"><Badge tone="fail">{s.unusable.label}</Badge><span className="text-muted-fg">desk won't use it until you sign it back in</span></span>
        </td>
      ) : (
        <>
          {WINDOWS.map(([, k]) => <LimitCell key={k} s={s} k={k} now={now} />)}
          <td className="px-3 tabular-nums">{running(s.workers) || ''}</td>
        </>
      )}
      <td className="w-10 px-2 text-right"><RowMenu s={s} rows={rows} use={use} /></td>
    </tr>
  );
}

// The select of one role in the repo table: its cell reads "Default · #6 Go Plus" or "Pinned · #4 Codex",
// and its menu pins the repo to any subscription (one desk won't use is listed, off) or back to the default.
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
        const hint = s.unusable ? s.unusable.label.toLowerCase() : w ? `${s.reading?.seven_day ? '7d ' : s.reading?.monthly ? 'month ' : '5h '}${w.pct}%` : 'no data';
        return <Item key={s.n} disabled={!!s.unusable} checked={pinned && s.n === repo[role]} hint={hint} onClick={() => pin(repo, role, s)}>{`Pin to ${tagOf(s)}`}</Item>;
      })}
    </Menu>
  );
}

// Who waits on the coding default `cs`, as the server groups them, each with its own restart time: the
// repos its limit holds, and those moved to Claude's fallback that wait because that is full too.
function waitingOn(cs, subs) {
  const moved = new Set((subs?.repos ?? []).filter((r) => r.on_fallback).map((r) => r.name));
  return (subs?.waiting ?? []).map((w) => ({ at: w.at, repos: w.name === cs.name ? w.repos : w.name === subs.fallback?.name && cs.kind === 'claude' ? w.repos.filter((r) => moved.has(r.name)) : [] }))
    .filter((w) => w.repos.length);
}

// The coding default's limit: the amber banner names it, the repos waiting on it and when it lifts.
function LimitBanner({ rows, subs, now, use, onPin }) {
  const cs = rows.find((x) => x.coding === 'default' && x.limit);
  if (!cs) return null;
  const groups = waitingOn(cs, subs);
  const waiting = groups.flatMap((g) => g.repos);
  const ready = waiting.reduce((n, r) => n + (r.ready ?? 0), 0);
  const kind = windowWord(cs.limit.type);
  const till = (at) => (at != null ? ` until ${resetOf(at, now)}` : '');
  const until = till(cs.limit.at);
  const fallback = cs.kind === 'claude' && subs?.fallback?.active ? subs.fallback.email : null;
  const waits = groups.map((g) => `${listed(g.repos.map((r) => r.name))} wait${g.repos.length === 1 ? 's' : ''}${till(g.at)}`).join('; ');
  const said = waiting.length
    ? `${waits}${ready ? `, with ${plural(ready, 'ticket')} ready` : ''}. desk won't move ${waiting.length === 1 ? 'it' : 'them'} to another subscription.`
    : fallback ? `New work starts on ${fallback}, the fallback,${until || ' until the limit lifts'}.`
      : `No repo is waiting on it${until ? `; it lifts ${resetOf(cs.limit.at, now)}` : ''}.`;
  const other = rows.find((x) => x.kind === 'opencode-go' && x.n !== cs.n && !x.limit && !x.unusable);
  return (
    <div role="alert" data-limit-banner={cs.n} className="flex items-center gap-3 border-b border-needs-bd bg-needs-bg px-5 py-3 text-[13px]">
      <span className="text-needs"><Icon name="triangle-alert" size={15} /></span>
      <p className="flex-1">
        <b className="font-semibold">{`${tagOf(cs)} has used its ${kind ? `${kind} ` : ''}allowance.`}</b>
        {` ${said}`}
      </p>
      <Button variant="outline" onClick={onPin}>Pin a repo elsewhere</Button>
      {other && <WriteButton variant="outline" onClick={() => use(other, 'coding')}>{`Use ${tagOf(other)} for coding`}</WriteButton>}
    </div>
  );
}

// A refused read keeps desk's text; no answer at all is the server down.
const failed = (message) => (message === null ? { down: true } : { why: message || 'See the server log.' });

export function SubscriptionsTab({ get, snapshot, onAdd, now }) {
  const subs = snapshot?.subscriptions ?? null;
  // Read again when the server's usage reading moves, and on the screen's 30 s tick, once the read before
  // has answered: a read slower than those would otherwise be replaced each time and never shown.
  const [asked, setAsked] = useState({ subs, now, over: null });
  const [answer, reload] = useRead(get, '/api/subscriptions', failed, [asked]);
  useEffect(() => {
    if (answer !== asked.over && (asked.subs !== subs || asked.now !== now)) setAsked({ subs, now, over: answer });
  }, [answer, asked, subs, now]);
  const [toast, setToast] = useState(null);
  const said = useRef(0);
  const say = (t) => setToast({ ...t, id: ++said.current });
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
  const pin = async (repo, role, to) => {
    const body = to === 'default' ? { subscription: 'default' } : { subscription: to.n, ...who(to) };
    const r = await postJson(get, `/api/repos/${encodeURIComponent(repo.slug)}/${role}`, body, 'PUT');
    reload();
    if (r.phase !== 'done') { say({ failed: true, text: `Couldn't pin ${nameOfRepo(repo)}: ${r.message}` }); return; }
    say({ text: `${nameOfRepo(repo)} ${role === 'coding' ? 'codes' : 'is reviewed'} on ${to === 'default' ? 'the default again' : tagOf(to)}.` });
  };

  if (answer?.down) {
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
        {answer ? <p role="alert" data-subs-error="" className="rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]">{`desk couldn't read this computer's subscriptions: ${answer.why ?? 'See the server log.'}`}</p>
          : <p className="text-[13px] text-muted-fg">Reading the subscriptions…</p>}
      </div>
    );
  }
  const coding = roleLine(rows, 'coding');
  const reviews = roleLine(rows, 'reviews');
  const workers = rows.reduce((n, s) => n + running(s.workers), 0);
  return (
    <>
      <LimitBanner rows={rows} subs={subs} now={now} use={use}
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
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-[13px]">
              <thead className="bg-subtle text-left text-xs text-muted-fg">
                <tr className="h-9"><th className="px-3 font-medium">Repo</th><th className="px-3 font-medium">Codes on</th><th className="px-3 font-medium">Reviewed by</th>
                  <th className="px-3 text-right font-medium">Workers</th><th className="px-3 text-right font-medium">Ready</th></tr>
              </thead>
              <tbody>
                {repos.map((r) => {
                  const name = nameOfRepo(r);
                  const sr = (subs?.repos ?? []).find((x) => x.slug === r.slug);
                  const waits = (subs?.waiting ?? []).find((w) => w.repos.some((x) => x.name === name));
                  return (
                    <tr key={r.slug} className="h-11 border-t border-border" data-repo-row={name}>
                      <td className="px-3 font-medium">{name}</td>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <PinMenu repo={{ ...r, name }} role="coding" rows={rows} pin={pin} />
                          {waits?.at != null && <Badge tone="needs">{`Waits until ${resetOf(waits.at, now)}`}</Badge>}
                        </span>
                      </td>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <PinMenu repo={{ ...r, name }} role="reviews" rows={rows} pin={pin} />
                          {r.same_reviewer && <Badge tone="needs">Same reviewer</Badge>}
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
      {toast && <Toast key={toast.id} text={toast.text} failed={toast.failed} onUndo={toast.onUndo} ms={UNDO_MS} onDismiss={() => setToast(null)} />}
    </>
  );
}
