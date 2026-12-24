// Settings (screen-spec §9.1-9.3, 9.5, 9.6, 9.8), route /settings/<section>: Notifications and App (the
// app's own preferences, the one place a choice is saved here), Subscriptions, each repo's desk setup and the
// Desk install, all read only. A repo's setup changes through /desk-setup and a subscription in Usage
// & costs; nothing here runs a desk command.
import { Fragment, useEffect, useRef, useState } from 'react';
import { Hold, repoCount, ResourceStamp, Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';
import { DENSITIES, PLACES, SWITCH, THEMES, usePrefsContext } from './color-scheme.js';
import { useRead as useServerRead } from './connection.jsx';
import { fullName } from './frame.jsx';
import { Button, clock, dayClock as day, Switch } from './system.jsx';
import { plural, short } from './words.js';

const SAVED_MS = 2000;
const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

// One read of a settings route: { data, failed }, read again when `url` changes (connection.jsx useRead).
function useRead(get, url) {
  const read = useServerRead(get, url);
  return { data: read?.body ?? null, failed: !!read?.error };
}

const COULD_NOT = "Desk's server didn't answer.";
// A section whose read went unanswered with nothing kept: a dash and the inline error line, with Try again.
const Unread = ({ url }) => <Unanswered error={COULD_NOT} retry={() => readAgain(url)} />;
function Skeleton({ rows = 3 }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => <Hold key={i} className="h-9 w-full" />)}
    </div>
  );
}
function Header({ title, sub, url }) {
  return (
    <header className="flex flex-col gap-0.5 pb-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{url && <ResourceStamp url={url} />}
      {sub && <p className="text-[13px] text-muted-fg">{sub}</p>}
    </header>
  );
}
const GROUP_TITLE = 'pb-2 text-[17px] leading-6 font-semibold tracking-tight';
function Group({ title, children }) {
  return (
    <section aria-label={title} className="flex flex-col pb-5">
      <h2 className={GROUP_TITLE}>{title}</h2>
      <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-subtle">{children}</div>
    </section>
  );
}
const Note = ({ children, tone = 'muted' }) => (
  <p role={tone === 'fail' ? 'alert' : undefined} className={`rounded-md border px-3 py-2 text-[13px] ${tone === 'fail' ? 'border-fail-bd bg-fail-bg' : 'border-border bg-subtle'}`}>{children}</p>
);

// What the last change came to: { id, ok }, the control's id with `Saved` for 2 s once the file has it, or
// `Not saved` until the next change where it was refused. -> [result, save(id, ok-promise)]
function useSaved() {
  const [saved, setSaved] = useState(null);
  const timer = useRef(null);
  const last = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = async (id, pending) => {
    clearTimeout(timer.current);
    setSaved(null);
    const n = ++last.current;
    const ok = !!(await pending);
    if (n !== last.current) return; // a later change says its own
    setSaved({ id, ok });
    if (ok) timer.current = setTimeout(() => setSaved(null), SAVED_MS);
  };
  return [saved, save];
}
function Saved({ of, id, className = 'ml-auto shrink-0' }) {
  if (of?.id !== id) return null;
  return of.ok ? <span role="status" className={`${className} flex items-center gap-1 text-[12.5px] text-done`}><span aria-hidden="true">✓</span>Saved</span>
    : <span role="alert" className={`${className} flex items-center gap-1 text-[12.5px] text-fail`}><span aria-hidden="true">✕</span>Not saved. Try again.</span>;
}

// ---- App ------------------------------------------------------------------------------------------

// A choice of one, saved at once.
function Choice({ label, value, options, onPick, names = {} }) {
  const [saved, save] = useSaved();
  const pick = (v) => { if (v !== value) save(label, onPick(v)); };
  const id = `pref-${label.toLowerCase().replaceAll(' ', '-')}`;
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <span id={id} className="w-32 text-[13px] font-medium">{label}</span>
      <div role="radiogroup" aria-labelledby={id} className="inline-flex rounded-md border border-border bg-muted p-0.5">
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={o === value} onClick={() => pick(o)}
            className={`h-7 rounded-[5px] px-3 text-[13px] ${o === value ? 'bg-background font-medium shadow-sm' : 'text-muted-fg hover:text-foreground'}`}>{names[o] ?? cap(o)}</button>
        ))}
      </div>
      <Saved of={saved} id={label} className="" />
    </div>
  );
}
function AppSection({ go }) {
  const { prefs, setPref } = usePrefsContext();
  return (
    <>
      <Header title="App" sub="This window's own display preferences, saved on this Mac. No desk command runs." />
      <Group title="Appearance">
        <Choice label="Theme" value={prefs.theme} options={THEMES} onPick={(v) => setPref('theme', v)} />
        <Choice label="Density" value={prefs.density} options={DENSITIES} onPick={(v) => setPref('density', v)} />
      </Group>
      <Group title="On this Mac">
        <Choice label="Open at login" value={prefs.openAtLogin} options={SWITCH} onPick={(v) => setPref('openAtLogin', v)} />
        <Choice label="Show dock badge" value={prefs.dockBadge} options={SWITCH} onPick={(v) => setPref('dockBadge', v)} />
      </Group>
      <Group title="Conversations">
        <Choice label="Default place for conversations" value={prefs.conversations} options={PLACES} names={{ iterm: 'iTerm' }}
          onPick={(v) => setPref('conversations', v)} />
      </Group>
      <section aria-label="Worker restrictions" className="pb-5">
        <h2 className={GROUP_TITLE}>Worker restrictions</h2>
        <p className="pb-2 text-[13px] text-muted-fg">Fable is excluded across all worker routes. Nothing in this window can change that.</p>
        <a href="/levers/levers" onClick={(e) => { e.preventDefault(); go('/levers/levers'); }} className="text-[13px] font-medium text-focus hover:underline">View controls <span aria-hidden="true">→</span></a>
      </section>
    </>
  );
}

// ---- Notifications --------------------------------------------------------------------------------

// The Tell me when list (screen-spec §9.2), in its order: `kind` as the supervisor names it.
export const TELL_ME = [
  { kind: 'production', label: 'Production breaks', note: "Always on: this is the one that can't wait.", locked: true },
  { kind: 'digest', label: 'A check-in digest is ready (08:00, 17:00)' },
  { kind: 'health', label: 'A health check fails' },
  { kind: 'refused', label: 'A pass is refused' },
  { kind: 'driver', label: 'The merge driver fails twice' },
  { kind: 'needs', label: 'Something new needs me', note: 'Off by default: the dock badge already shows the count.' },
];
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
const QUIET_DEFAULT = { from: '19:00', to: '08:00' };
const SENDERS = [
  { id: 'desk', label: "Desk app when it's open, the supervisor when it isn't", recommended: true },
  { id: 'supervisor', label: 'Always the supervisor' },
];

function Hour({ label, value, onPick }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onPick(e.target.value)}
      className="h-7.5 rounded-md border border-input bg-background px-2 text-[13px]">
      {HOURS.map((h) => <option key={h} value={h}>{h}</option>)}
    </select>
  );
}

// `repos` is the repo list and `held` how many rows hold its place until it is read, as the nav's do. What
// follows Mute a repo waits until the repos are `counted`, and is drawn afresh when their number changes.
function NotificationsSection({ repos, held, counted }) {
  const { prefs, setPref } = usePrefsContext();
  const n = prefs.notifications;
  const [saved, save] = useSaved();
  const change = (id, next) => save(id, setPref('notifications', { ...n, ...next }));
  const flip = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  return (
    <>
      <Header title="Notifications" sub="Saved on this Mac, where the supervisor reads them too. No desk command runs." />
      <Group title="Tell me when">
        {TELL_ME.map((t) => {
          const on = t.locked || !n.off.includes(t.kind);
          return (
            <div key={t.kind} data-kind={t.kind} className="flex items-start gap-3 px-4 py-2.5">
              <Switch on={on} locked={t.locked} label={t.label} note={t.note && `tell-${t.kind}`} onFlip={() => change(`tell:${t.kind}`, { off: flip(n.off, t.kind) })} />
              <span className="flex min-w-0 flex-col">
                <span className="text-[13.5px]">{t.label}</span>
                {t.note && <span id={`tell-${t.kind}`} className="text-[12.5px] text-muted-fg">{t.note}</span>}
              </span>
              <Saved of={saved} id={`tell:${t.kind}`} />
            </div>
          );
        })}
      </Group>
      <Group title="Quiet hours">
        <div className="flex items-start gap-3 px-4 py-2.5">
          <Switch on={!!n.quiet} label="Quiet hours" onFlip={() => change('quiet', { quiet: n.quiet ? null : QUIET_DEFAULT })} />
          <span className="flex min-w-0 flex-col">
            <span className="text-[13.5px]">Quiet hours</span>
            <span className="text-[12.5px] text-muted-fg">Production breaks still notify during quiet hours.</span>
          </span>
          {n.quiet && (
            <span className="ml-auto flex shrink-0 items-center gap-2 text-[13px]">
              <Hour label="Quiet from" value={n.quiet.from} onPick={(v) => change('quiet', { quiet: { ...n.quiet, from: v } })} />
              <span className="text-muted-fg">to</span>
              <Hour label="Quiet until" value={n.quiet.to} onPick={(v) => change('quiet', { quiet: { ...n.quiet, to: v } })} />
            </span>
          )}
          <Saved of={saved} id="quiet" />
        </div>
      </Group>
      {(counted || held > 0) && <Group title="Mute a repo">
        {Array.from({ length: held }, (_, i) => <div key={i} data-mute-held="" className="flex px-4 py-2.5"><Hold className="mt-px h-5 w-48" /></div>)}
        {repos.length === 0 && !held && <p className="px-4 py-2.5 text-[13px] text-muted-fg">No repo is set up on this computer yet.</p>}
        {repos.map((r) => (
          <div key={r.slug} data-mute={r.slug} className="flex items-center gap-3 px-4 py-2.5">
            <Switch on={n.muted.includes(r.slug)} label={`Mute ${r.name}`} onFlip={() => change(`mute:${r.slug}`, { muted: flip(n.muted, r.slug) })} />
            <span className="text-[13.5px]">{r.name}</span>
            <Saved of={saved} id={`mute:${r.slug}`} />
          </div>
        ))}
      </Group>}
      {counted && <Fragment key={repos.length}><p className="-mt-3 pb-5 text-[12.5px] text-muted-fg">A muted repo sends no notifications, except when production breaks.</p>
      <section aria-label="Who sends notifications" className="flex flex-col gap-2 pb-5">
        <div className="flex items-center"><h2 id="notify-sender" className="text-[17px] leading-6 font-semibold tracking-tight">Who sends notifications</h2><Saved of={saved} id="sender" /></div>
        <div role="radiogroup" aria-labelledby="notify-sender" className="flex flex-col gap-2">
          {SENDERS.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={n.sender === s.id}
              onClick={() => { if (n.sender !== s.id) change('sender', { sender: s.id }); }}
              className={`flex items-start gap-3 rounded-lg border bg-subtle px-3 py-2 text-left ${n.sender === s.id ? 'border-foreground' : 'border-border hover:bg-muted'}`}>
              <span aria-hidden="true" className={`mt-0.5 size-4 shrink-0 rounded-full border ${n.sender === s.id ? 'border-4 border-foreground' : 'border-input'}`} />
              <span className="flex flex-col">
                <span className="flex items-center gap-2 text-[13.5px] font-medium">{s.label}
                  {s.recommended && <span className={`${BADGE} text-muted-fg ring-border`}>Recommended</span>}
                </span>
                {s.recommended && <span className="text-[12.5px] text-muted-fg">One sender at a time, so you never get the same alert twice.</span>}
              </span>
            </button>
          ))}
        </div>
      </section></Fragment>}
    </>
  );
}

// ---- Subscriptions --------------------------------------------------------------------------------

const BADGE = 'inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11.5px] font-medium ring-1 ring-inset';
const badgeTone = (b) => (b === 'Default' ? 'bg-done-bg text-done ring-done-bd' : b === 'Off' ? 'bg-muted text-muted-fg ring-border' : b.startsWith('Pinned') ? 'bg-run-bg text-run ring-run-bd' : 'text-muted-fg ring-border');
function SubscriptionsSection({ get, go, routes }) {
  const { data, failed } = useRead(get, '/api/settings/subscriptions');
  const file = data?.file ?? '~/.config/desk/subscriptions.md';
  const open = routes?.usage ? () => go('/usage/subscriptions') : null;
  return (
    <>
      <Header url="/api/settings/subscriptions" title="Subscriptions" sub={`This computer · ${file} · read only here`} />
      <div className="flex items-center gap-3 pb-4">
        <p className="text-[13px]">Make a default, pin a repo or add a subscription in Usage & costs, next to each subscription's limits.</p>
        <Button onClick={open ?? undefined} disabled={!open} title={open ? undefined : "Usage & costs isn't in this version of Desk yet."}>Open Subscriptions</Button>
      </div>
      {failed ? <Unread url="/api/settings/subscriptions" /> : !data ? <Skeleton /> : data.error ? <Note tone="fail">{data.error}</Note> : (
        <>
          <Group title="On this computer">
            {data.rows.length === 0 && <p className="px-4 py-3 text-[13px] text-muted-fg">No subscription is set up on this computer yet.</p>}
            {data.rows.map((r) => (
              <div key={`${r.tool} ${r.name ?? r.email}`} data-subscription={r.email} className="flex items-center gap-3 px-4 py-2.5">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13.5px] font-medium">{r.email}</span>
                  <span className="truncate text-[12.5px] text-muted-fg">{[r.badge === 'Default' ? r.note : r.tool, r.name === 'default' ? null : r.name, r.plan].filter(Boolean).join(' · ')}</span>
                </span>
                {r.badge === 'Off' && <span className="text-[12.5px] text-muted-fg">{r.note}</span>}
                <span key={r.badge} className={`ml-auto ${BADGE} ${badgeTone(r.badge)}`} data-badge="">{r.badge}</span>
              </div>
            ))}
          </Group>
          {data.pinned.length > 0 && (
            <Group title="Pinned repos">
              {data.pinned.map((line) => <p key={line} className="px-4 py-2.5 text-[13px]">{line}</p>)}
            </Group>
          )}
        </>
      )}
    </>
  );
}

// ---- a repo's desk setup --------------------------------------------------------------------------

function RepoSection({ get, slug, name }) {
  const { data, failed } = useRead(get, `/api/settings/repos/${encodeURIComponent(slug)}`);
  const groups = data?.rows ? [...new Set(data.rows.map((r) => r.group))] : [];
  return (
    <>
      <Header url={`/api/settings/repos/${encodeURIComponent(slug)}`} title={name} sub={`${fullName(slug)} · read only here`} />
      {failed ? <Unread url={`/api/settings/repos/${encodeURIComponent(slug)}`} /> : !data ? <Skeleton rows={5} /> : data.error ? <Note tone="fail">{data.error}</Note> : (
        <>
          <div className="pb-4"><Note>{`These come from ${name}'s desk setup. To change them, run /desk-setup: it checks each change with you before saving.`}</Note></div>
          {groups.map((g) => (
            <Group key={g} title={g}>
              {data.rows.filter((r) => r.group === g).map((r) => (
                <div key={r.id} data-row={r.id} className="grid grid-cols-[160px_minmax(0,180px)_1fr] items-baseline gap-3 px-4 py-2.5 text-[13px]">
                  <span className="font-medium">{r.label}</span>
                  <span className={r.set ? 'truncate font-mono text-[12.5px]' : 'font-medium text-needs'} title={r.value}>{r.value}</span>
                  <span className="text-muted-fg">{r.meaning}</span>
                </div>
              ))}
            </Group>
          ))}
        </>
      )}
    </>
  );
}

// ---- Desk install ---------------------------------------------------------------------------------

const CHECK_WORD = { success: '✓ tests passed', pending: '· tests running', failure: '✕ tests failed' };
const STATE_TONE = { '✓': 'text-done', '✕': 'text-fail', '◌': 'text-muted-fg', '·': 'text-foreground', '●': 'text-run' };
function InstallSection({ get }) {
  const { data, failed } = useRead(get, '/api/settings/install');
  const sub = data ? [`This computer${data.checkout ? ` · installed from ${data.checkout}` : ''}`, data.checked_at ? `Checked GitHub ${clock(data.checked_at)}` : null].filter(Boolean).join(' · ') : 'This computer';
  const u = data?.updates;
  return (
    <>
      <Header url="/api/settings/install" title="Desk install" sub={sub} />
      {failed ? <Unread url="/api/settings/install" /> : !data ? <Skeleton rows={4} /> : (
        <>
          <Group title="Desk">
            <div className="flex gap-3 px-4 py-2.5 text-[13px]">
              <span className="w-28 font-medium">Installed</span>
              <span>{data.installed ? <><span className="font-mono text-[12.5px]">{short(data.installed.commit)}</span>{data.installed.at ? ` · installed ${day(data.installed.at)}` : ''}</> : 'No install recorded yet.'}</span>
            </div>
            <div className="flex gap-3 px-4 py-2.5 text-[13px]">
              <span className="w-28 font-medium">GitHub main</span>
              <span>{data.main ? <><span className="font-mono text-[12.5px]">{short(data.main.commit)}</span>{[data.main.ahead && `${plural(data.main.ahead, 'commit')} ahead`, CHECK_WORD[data.main.check]].filter(Boolean).map((t) => ` · ${t}`).join('')}</> : 'Not fetched yet.'}</span>
            </div>
            <p data-state-line="" className={`px-4 py-2.5 text-[13px] ${STATE_TONE[data.state.glyph] ?? ''}`}>{data.state.text}</p>
          </Group>
          <p className="-mt-3 pb-5 text-[12.5px] text-muted-fg">desk checks GitHub main about every 5 minutes and installs it by itself once main's tests check passes. It waits while a worker is opening a PR, and while a maintenance window is open.</p>
          <Group title="Skills & plugins">
            <p className="px-4 py-2.5 text-[13px]">
              {!u ? 'Not checked yet. desk checks for skill and plugin updates every 6 hours.'
                : u.count === 0 && u.partial ? `No updates found, but part of the check couldn't be read · checked ${day(u.at)}. desk tries again in 6 hours.`
                  : u.count === 0 ? `All up to date · checked ${day(u.at)}.`
                    : `${plural(u.count, 'update')} available · ${u.names.join(' · ')} · checked ${day(u.at)}.${u.partial ? " Part of the check couldn't be read." : ''} desk doesn't install these by itself.`}
            </p>
          </Group>
        </>
      )}
    </>
  );
}

// ---- the screen -----------------------------------------------------------------------------------

// The section `path` opens: { id, slug? }. /settings alone is App.
export function sectionOf(path) {
  const rest = path.replace(/^\/settings\/?/, '');
  const m = /^repos\/([^/]+)$/.exec(rest);
  if (m) { try { return { id: 'repo', slug: decodeURIComponent(m[1]) }; } catch { return { id: 'app' }; } }
  return { id: ['notifications', 'app', 'subscriptions', 'install'].includes(rest) ? rest : 'app' };
}

function NavItem({ on, onClick, children, badge = null, place }) {
  return (
    <li>
      <button type="button" data-place={place} onClick={onClick} aria-current={on ? 'page' : undefined}
        className={`flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] whitespace-nowrap hover:bg-muted ${on ? 'bg-muted font-medium' : ''}`}>
        <span className="min-w-0 truncate">{children}</span>
        {badge && <span key={badge} data-badge="install" className="ml-auto rounded-full bg-needs-bg px-1.5 text-[11px] font-medium text-needs ring-1 ring-inset ring-needs-bd">{badge}</span>}
      </button>
    </li>
  );
}

// `path` is /settings/<section>; `go` opens another; `get` is the window's fetch.
export function Settings({ path, go, get, routes, snapshot = null }) {
  const s = sectionOf(path);
  const list = useRead(get, '/api/settings/repos');
  const repos = list.data ?? [];
  // What sits under the repos is drawn once the list is read or has failed, and afresh when a later read
  // changes how many there are. The snapshot can't size it: a repo whose setup was never finished is in
  // the list alone.
  const counted = !!(list.data || list.failed);
  // Until then, a row is held for each repo the snapshot does name.
  const held = counted ? 0 : repoCount(snapshot);
  // The skill and plugin updates the server counted (/api/meta), for Desk install's badge only (§9.6):
  // no banner and no Inbox item.
  const updates = useRead(get, '/api/meta').data?.updates;
  const n = updates?.count ?? 0;
  const repo = s.id === 'repo' ? repos.find((r) => r.slug === s.slug) ?? { slug: s.slug, name: s.slug } : null;
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Settings" className="flex w-50 shrink-0 flex-col gap-px overflow-y-auto border-r border-border px-2 py-3">
        <ul className="flex flex-col gap-px">
          <NavItem on={s.id === 'notifications'} onClick={() => go('/settings/notifications')}>Notifications</NavItem>
          <NavItem on={s.id === 'app'} onClick={() => go('/settings/app')}>App</NavItem>
          <NavItem on={s.id === 'subscriptions'} onClick={() => go('/settings/subscriptions')}>Subscriptions</NavItem>
        </ul>
        <div className="px-2.5 pt-3 pb-1 text-xs font-medium text-muted-fg" id="settings-repos">Repos</div>
        <ul aria-labelledby="settings-repos" className="flex flex-col gap-px">
          {repos.map((r) => <NavItem key={r.slug} on={s.id === 'repo' && s.slug === r.slug} onClick={() => go(`/settings/repos/${encodeURIComponent(r.slug)}`)}>{r.name}</NavItem>)}
          {Array.from({ length: held }, (_, i) => <li key={i} data-repo-held="" className="flex h-8"><Hold className="w-full" /></li>)}
        </ul>
        {counted && <ul key={repos.length} className="mt-3 flex flex-col gap-px">
          <NavItem place="/settings/install" on={s.id === 'install'} onClick={() => go('/settings/install')} badge={n > 0 ? plural(n, 'update') : null}>Desk install</NavItem>
        </ul>}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="max-w-160">
          {s.id === 'notifications' && <NotificationsSection repos={repos} held={held} counted={counted} />}
          {s.id === 'app' && <AppSection go={go} />}
          {s.id === 'subscriptions' && <SubscriptionsSection get={get} go={go} routes={routes} />}
          {s.id === 'repo' && <RepoSection key={repo.slug} get={get} slug={repo.slug} name={repo.name} />}
          {s.id === 'install' && <InstallSection get={get} />}
        </div>
      </div>
    </div>
  );
}
