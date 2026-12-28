// Settings · Behaviour (docs/design/DS-2081): every on/off setting of desk's behaviour registry. A repo setting
// has one switch for all repos, or for the one Show names, with each repo's own inside its row; a machine setting
// is this computer's. A switch runs desk-env through the server (PUT /api/settings/behaviours/…), and what shows
// afterwards is what the server read back.
import { useRef, useState } from 'react';
import { useRead, useWritesBlocked } from './connection.jsx';
import { Icon } from './icons.jsx';
import { Hold, ResourceStamp, useDelay } from './loading.jsx';
import { readAgain, replaceHeld } from './resources.js';
import { GROUP_TITLE, Radios, Saved, Unread, useSaved } from './settings-parts.jsx';
import { Button, Switch, Toast } from './system.jsx';
import { listed } from './words.js';

const VIEW_URL = '/api/settings/behaviours';
const UNDO_MS = 10_000;
// Above this many repos, a row's repo list has a search over it.
const FEW_REPOS = 8;
const FILTERS = ['All', 'On', 'Off', 'Changed'];
const DOWN = "Desk's server isn't answering";
const UNREAD = "Desk can't read this repo's config";
// The setting a change's id is for: `<name>` in the machine profile, `<name>@<slug>` in one repo's config and
// `<name>@` in every repo's.
const nameIn = (id) => id.split('@')[0];
// A setting's value as the server last read it, with no change still running: null where a repo's can't be read.
const stored = (s, slug = null) => (slug ? s.repos[slug] : s.value);
const BOX = 'rounded-md border border-input bg-background text-[13px] placeholder:text-muted-fg';
const LIST = 'flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-subtle';
const SMALL = 'text-[12.5px] leading-[18px]';
// A row's switch takes a press a little outside itself, inside its row.
const ROOMY = "z-1 after:absolute after:-inset-x-2 after:-inset-y-2.5 after:content-['']";

// One write: { ok, results, view, why }, `results` and `view` null where the server gave none.
async function put(get, path, body) {
  try {
    const r = await get(`${VIEW_URL}/${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const b = await r.json();
    return { ok: r.status === 200, results: b.results ?? null, view: b.view ?? null, why: b.error?.message ?? null };
  } catch {
    return { ok: false, results: null, view: null, why: "Desk couldn't reach its server." };
  }
}

// The settings as the server last read them, with each write still running shown as if it had taken. Writes go
// one after another, in the order they were asked for.
//   -> { data, failed, valueOf(setting, slug?), waiting(setting), write(setting, value, slugs?) -> put's answer }
function useBehaviours(get) {
  const read = useRead(get, VIEW_URL);
  const [asked, setAsked] = useState({});
  const line = useRef(Promise.resolve());
  const key = (name, slug) => (slug ? `${name}@${slug}` : name);
  const valueOf = (s, slug = null) => asked[key(s.name, slug)]?.value ?? stored(s, slug);
  const waiting = (s) => Object.keys(asked).some((k) => nameIn(k) === s.name);
  const write = (s, value, slugs = null) => {
    const keys = slugs ? slugs.map((slug) => key(s.name, slug)) : [s.name];
    const mark = {};
    setAsked((was) => ({ ...was, ...Object.fromEntries(keys.map((k) => [k, { value, mark }])) }));
    const job = line.current.then(async () => {
      const a = await put(get, `${s.name}/${slugs ? 'repos' : 'machine'}`, slugs ? { value, repos: slugs } : { value });
      if (a.view) await replaceHeld(VIEW_URL, a.view); else readAgain(VIEW_URL);
      // A later write of the same value is still running, so its own mark stays.
      setAsked((was) => Object.fromEntries(Object.entries(was).filter(([, v]) => v.mark !== mark)));
      return a;
    });
    line.current = job;
    return job;
  };
  return { data: read?.body ?? null, failed: !!read?.error, valueOf, waiting, write };
}

// Beside a setting whose change is still running after a second: one over many repos writes each in turn.
function Saving() {
  return useDelay(true, 1000) ? <span role="status" className="shrink-0 text-[12.5px] text-muted-fg">Saving…</span> : null;
}

// A setting's row: the switch changes it, and a press anywhere else on the row opens or closes its details.
// `saved` is the change just saved, { id, where } with every result in `notes`, and `refused` each one that was
// not, { id, why, text }.
function Row({ s, short, control, notes, saved, saving, refused, summary = null, open, onToggle, children }) {
  return (
    <div data-setting={s.name}>
      <div data-row-head="" onClick={(e) => { if (!e.target.closest('[data-control]')) onToggle(); }}
        className="group relative flex items-start gap-3 py-2.5 pr-2 pl-4 hover:bg-muted">
        <span data-control="" className="flex">{control}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-2"><span className="text-[13.5px]">{s.label}</span>{saved && <Saved of={notes} id={saved.id} where={saved.where} className="shrink-0" />}{saving && <Saving />}</span>
          <span className={`${SMALL} text-muted-fg`}>{short}</span>
          {refused.map((r) => <span key={r.id} role="alert" title={r.why ?? undefined} className={`${SMALL} text-fail`}><span aria-hidden="true">✕ </span>{r.text}</span>)}
        </span>
        {summary && <span data-summary="" className="shrink-0 text-[12.5px] leading-5 text-muted-fg tabular-nums">{summary}</span>}
        <button type="button" aria-expanded={open} aria-label={`Details of ${s.label}`} title="Details"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-fg group-hover:text-foreground hover:bg-muted">
          <Icon name="chevron-right" size={14} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
        </button>
      </div>
      {open && (
        <div data-details="" className="flex flex-col gap-3 border-t border-border bg-background px-4 pt-3 pb-3.5">
          <p className="max-w-[68ch] text-[13px]">{s.what}</p>
          {children}
        </div>
      )}
    </div>
  );
}

function Facts({ s, where, command }) {
  return (
    <dl className={`grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 ${SMALL} [&>dd]:[overflow-wrap:anywhere] [&>dt]:text-muted-fg`}>
      <dt>Setting</dt><dd className="font-mono">{s.name}</dd>
      <dt>Shipped</dt><dd>{s.shipped}, {s.default} by default</dd>
      <dt>Saved in</dt><dd>{where}</dd>
      <dt>From a shell</dt><dd className="font-mono">{command}</dd>
    </dl>
  );
}

// A repo setting's repos, each with its own switch, `cell(repo)` its switch's props.
function RepoList({ repos, cell }) {
  const [q, setQ] = useState('');
  const word = q.trim().toLowerCase();
  const shown = repos.filter((r) => r.name.toLowerCase().includes(word));
  return (
    <div className="flex flex-col gap-2">
      {repos.length > FEW_REPOS && <input type="search" aria-label="Find a repo" placeholder="Find a repo" value={q} onChange={(e) => setQ(e.target.value)} className={`${BOX} h-7.5 w-55 px-2.5`} />}
      <div role="group" aria-label="Repos" className="grid max-h-61 grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-x-4 overflow-y-auto p-0.5">
        {shown.map((r) => {
          const { unread, ...props } = cell(r);
          return (
            <div key={r.slug} data-repo={r.slug} className="flex h-8 items-center gap-2.5 text-[13px]">
              <Switch {...props} /><span className="min-w-0 truncate" title={r.name}>{r.name}</span>
              {unread && <span className="shrink-0 text-[12.5px] text-muted-fg">unread</span>}
            </div>
          );
        })}
      </div>
      {!shown.length && <span className="text-[13px] text-muted-fg">No repo matches.</span>}
    </div>
  );
}

function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading">
      {[4, 3].map((rows) => (
        <div key={rows} className="pb-5">
          <Hold className="mb-2 h-6 w-40" />
          <div className={LIST}>
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex gap-3 px-4 py-2.5"><Hold className="h-5 w-9 overflow-hidden rounded-full" /><span className="flex flex-1 flex-col gap-1.5"><Hold className="h-4 w-[38%]" /><Hold className="h-4 w-[64%]" /></span></div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function BehaviourSection({ get }) {
  const { data, failed, valueOf, waiting, write } = useBehaviours(get);
  const [notes, save, clearNotes] = useSaved();
  // The messages of all-repos changes, { name, text, failed, onUndo, onRetry }, the newest last and shown.
  const [toasts, setToasts] = useState([]);
  const [q, setQ] = useState('');
  const [show, setShow] = useState('All');
  const [scope, setScope] = useState('');
  const [open, setOpen] = useState({});
  const toast = toasts.at(-1);
  const locked = !!useWritesBlocked();
  const title = locked ? DOWN : undefined;

  const repos = data?.repos ?? [];
  const total = repos.length;
  const nameOf = (slug) => repos.find((r) => r.slug === slug)?.name ?? slug;
  // The one repo the page is about: the one Show names, or the only one there is.
  const one = total === 1 ? repos[0] : repos.find((r) => r.slug === scope) ?? null;
  // How many repos a setting is on in and how many could be read, their values from `of` (valueOf or stored).
  const counts = (s, of = valueOf) => { const vs = repos.map((r) => of(s, r.slug)).filter((v) => v != null); return { on: vs.filter((v) => v === 'on').length, read: vs.length }; };
  const countText = (s, of) => {
    const { on, read } = counts(s, of);
    if (!read && total) return `Unread in all ${total}`;
    if (read < total) return `${on ? `On in ${on}` : `Off in ${read}`} of ${total}, ${total - read} unread`;
    return !on ? `Off in all ${total}` : on === total ? `On in all ${total}` : `On in ${on} of ${total}`;
  };

  // One switch flipped, in the machine profile or, with `slug`, in one repo's config.
  const set = (s, value, slug = null) => save(slug ? `${s.name}@${slug}` : s.name, write(s, value, slug ? [slug] : null).then((a) => a.ok || refusalOf(a.why, value)));
  const refusalOf = (why, want) => ({ why: why ?? 'The change was refused.', want });
  const flipped = (s, slug = null) => (valueOf(s, slug) === 'on' ? 'off' : 'on');
  const cell = (s, slug, label) => {
    const unread = valueOf(s, slug) == null;
    return { on: valueOf(s, slug) === 'on', locked: locked || unread, unread, title: title ?? (unread ? UNREAD : undefined), label, onFlip: () => set(s, flipped(s, slug), slug) };
  };

  // A change of a setting takes away its own last message and any that only said another saved: another's
  // failure stays, to be shown again after this one's.
  const dropToasts = (name, next = []) => setToasts((was) => [...was.filter((t) => t.failed && t.name !== name), ...next]);
  const say = (s, toast) => dropToasts(s.name, [{ name: s.name, ...toast }]);
  // `value` in every repo of `slugs`. `changed` holds the repos earlier tries of the same change wrote, for Undo.
  const setAll = async (s, value, slugs = repos.map((r) => r.slug), changed = []) => {
    dropToasts(s.name);
    clearNotes((id) => nameIn(id) === s.name);
    const { results, view, why } = await write(s, value, slugs);
    const wrote = [...changed, ...(results ?? []).filter((r) => r.ok && r.was != null).map((r) => r.slug)];
    const missed = results ? results.filter((r) => !r.ok).map((r) => r.slug) : slugs;
    if (!missed.length) {
      // A repo changed by itself between two tries may read another value again.
      const now = Object.values(view?.settings.find((x) => x.name === s.name)?.repos ?? {});
      const there = now.filter((v) => v === value).length;
      say(s, { text: `${s.label} is ${value} in ${there === now.length ? `all ${total}` : `${there} of ${total}`} repos.`, onUndo: wrote.length ? () => undo(s, value === 'on' ? 'off' : 'on', wrote) : null });
    } else if (!results || !wrote.length) save(`${s.name}@`, refusalOf(why, value));
    else say(s, { text: partly(total, missed), failed: true, onRetry: () => setAll(s, value, missed, wrote) });
  };
  // Only repos that read the other value were written, so each read `value` before.
  const undo = async (s, value, slugs, of = slugs.length) => {
    dropToasts(s.name);
    const { results } = await write(s, value, slugs);
    const missed = results ? results.filter((r) => !r.ok).map((r) => r.slug) : slugs;
    if (missed.length) say(s, { text: partly(of, missed), failed: true, onRetry: () => undo(s, value, missed, of) });
  };
  const partly = (of, missed) => `Saved in ${of - missed.length} of ${of} repos. Not saved in ${listed(missed.map(nameOf))}.`;

  // The refused changes of `s` that what is stored still differs from, each with what it left.
  const refusals = (s, mine) => mine.filter((n) => !n.ok).flatMap((n) => {
    const [, slug] = n.id.split('@');
    if ((slug === '' ? repos.map((r) => stored(s, r.slug)) : [stored(s, slug)]).every((v) => v === n.want)) return [];
    const still = slug === '' ? countText(s, stored).replace(/^./, (c) => c.toLowerCase())
      : slug ? `${stored(s, slug) ?? 'unread'}${one?.slug === slug ? '' : ` in ${nameOf(slug)}`}`
        : `${stored(s)}${s.repos ? ' for repos that leave it unset' : ''}`;
    return [{ id: n.id, why: n.why, text: `Not saved. It's still ${still}. Try again.` }];
  });

  const word = q.trim().toLowerCase();
  const values = (s) => (s.repos ? (one ? [one] : repos).map((r) => valueOf(s, r.slug)).filter((v) => v != null) : [valueOf(s)]);
  const picked = (s) => show === 'All' || (show === 'Changed' ? values(s).some((v) => v !== s.default) : values(s).includes(show.toLowerCase()));
  const notesOf = (s) => Object.values(notes).filter((n) => nameIn(n.id) === s.name);
  // A row whose change is running, or was just saved, stays to say so when the filter no longer takes it. A
  // refused one reads as it did before, so the filter takes it as it did.
  const busy = (s) => waiting(s) || notesOf(s).some((n) => n.ok);
  const list = (data?.settings ?? []).filter((s) => (!word || `${s.label}\n${s.short}\n${s.name}`.toLowerCase().includes(word)) && (picked(s) || busy(s)));
  const row = (s) => {
    const mine = notesOf(s), saved = mine.findLast((n) => n.ok), slug = saved?.id.split('@')[1];
    return { s, notes, saved: saved ? { id: saved.id, where: slug ? ` in ${nameOf(slug)}` : '' } : null, saving: waiting(s), refused: refusals(s, mine),
      open: !!open[s.name], onToggle: () => setOpen((was) => ({ ...was, [s.name]: !was[s.name] })) };
  };

  const repoRow = (s) => {
    const { on, read } = counts(s), all = read > 0 && on === read;
    const main = one ? <Switch {...cell(s, one.slug, `${s.label} in ${one.name}`)} className={ROOMY} />
      : <Switch role="checkbox" on={all ? true : on ? 'mixed' : false} locked={locked || !read} label={`${s.label} in all repos`} title={title ?? `Turn ${all ? 'off' : 'on'} in all ${total} repos`}
        className={ROOMY} onFlip={() => setAll(s, all ? 'off' : 'on')} />;
    return (
      <Row key={s.name} {...row(s)} short={s.short} control={main} summary={!one ? countText(s) : valueOf(s, one.slug) == null ? 'Unread' : null}>
        <RepoList repos={repos} cell={(r) => cell(s, r.slug, `${s.label} in ${r.name}`)} />
        <div className="flex items-start gap-3 rounded-md border border-border px-3 py-2.5">
          <Switch {...cell(s, null, `${s.label}, for repos that leave it unset`)} />
          <span className="flex flex-col"><span className="text-[13px]">For repos that leave this unset</span><span className={`${SMALL} text-muted-fg`}>Repos that set their own value keep it.</span></span>
        </div>
        <Facts s={s} where={`Each repo's desk config, ${s.configRow}`} command={`desk-env repo set <repo> ${s.name}=on|off`} />
      </Row>
    );
  };
  const machineRow = (s) => {
    const value = valueOf(s);
    return (
      <Row key={s.name} {...row(s)} short={value === 'shadow' && s.shadow ? `Shadow: ${s.shadow}.` : s.short} control={<Switch {...cell(s, null, s.label)} className={ROOMY} />}>
        {s.shadow && (
          <div className="flex flex-wrap items-center gap-3">
            <Radios label="Mode" options={['off', 'shadow', 'on']} value={value} locked={locked} title={title} onPick={(v) => { if (v !== value) set(s, v); }} />
            <span className="text-[12.5px] text-muted-fg">Shadow {s.shadow}.</span>
          </div>
        )}
        <Facts s={s} where="This computer's machine profile" command={`desk-env machine set ${s.name}=${flipped(s)}`} />
      </Row>
    );
  };

  const ofRepos = list.filter((s) => s.repos);
  const groups = (data?.groups ?? []).map((g) => ({ title: g, rows: list.filter((s) => s.group === g) })).filter((g) => g.rows.length);
  const none = word ? `No setting matches "${q.trim()}"${show === 'All' ? '.' : ` under ${show}.`}` : `No setting is ${show.toLowerCase()}.`;
  return (
    <>
      <header className="flex flex-col gap-0.5 pb-4">
        <span className="flex items-center"><h1 className="text-2xl font-semibold tracking-tight">Behaviour</h1><ResourceStamp url={VIEW_URL} className="ml-auto justify-end" /></span>
        <p className="text-[13px] text-muted-fg">How desk works in each repo and on this computer. A switch saves as you flip it.</p>
      </header>
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <label className="relative flex flex-[1_1_240px] items-center text-muted-fg">
          <Icon name="search" size={14} className="absolute left-2.5" />
          <input type="search" aria-label="Find a setting" placeholder="Find a setting" value={q} onChange={(e) => setQ(e.target.value)} className={`${BOX} h-8.5 w-full pr-2.5 pl-8 text-foreground`} />
        </label>
        <Radios label="Show" options={FILTERS} value={show} onPick={setShow} />
      </div>
      {!data ? (failed ? <Unread url={VIEW_URL} /> : <Loading />) : (
        <>
          {!list.length && (
            <div className="flex items-center gap-3 rounded-md border border-border bg-subtle px-3 py-2.5 text-[13px]">
              <span role="status" className="flex-1">{none}</span>
              <Button onClick={() => { setQ(''); setShow('All'); setScope(''); }}>Show all settings</Button>
            </div>
          )}
          {ofRepos.length > 0 && (
            <section aria-labelledby="behaviour-repos" className="pb-7">
              <div className="flex min-h-7.5 items-center gap-3 pb-2">
                <h2 id="behaviour-repos" className={`flex-1 ${GROUP_TITLE}`}>In your repos</h2>
                {total > 1 && (
                  <label className="flex items-center gap-2 text-[13px] text-muted-fg">Show
                    <select value={one?.slug ?? ''} onChange={(e) => setScope(e.target.value)} className={`${BOX} h-7.5 max-w-55 px-2 text-foreground`}>
                      <option value="">All {total} repos</option>
                      {repos.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
                    </select>
                  </label>
                )}
              </div>
              <div className={LIST}>{ofRepos.map(repoRow)}</div>
            </section>
          )}
          {groups.length > 0 && (
            <section aria-labelledby="behaviour-machine">
              <h2 id="behaviour-machine" className={`pb-2 ${GROUP_TITLE}`}>On this computer</h2>
              {groups.map((g) => (
                <div key={g.title} role="group" aria-label={g.title} className="pb-4">
                  <h3 className="pb-1.5 text-xs font-medium text-muted-fg">{g.title}</h3>
                  <div className={LIST}>{g.rows.map(machineRow)}</div>
                </div>
              ))}
            </section>
          )}
          {list.length > 0 && <p className={`pb-2 ${SMALL} text-muted-fg`}>Each change keeps the file's previous copy as .bak.</p>}
        </>
      )}
      <Toast text={toast?.text} failed={toast?.failed} ms={toast?.failed ? 0 : UNDO_MS} onUndo={toast?.onUndo} onRetry={toast?.onRetry} onDismiss={() => setToasts((was) => was.slice(0, -1))} />
    </>
  );
}
