// Usage & costs (screen-spec §11.1-11.4), at /usage and /usage/bills: how full each subscription's
// windows are, what workers spent in tokens by day and by ticket, which subscription each repo runs on,
// which repos wait for a reset, and on the Bills tab this month's charges. Every subscription write
// (pin, default, off, add, remove) lives here too, through desk-env (subscription-writes.jsx).
// Subscriptions are read from the snapshot's `subscriptions` (desk-q-model subscriptionsJson), which the
// server's probe loop keeps fresh, drawn again every 30 s so the stamp and the pace move with the clock;
// tokens and charges from GET /api/costs (costs.jsx).
import { useRef, useState } from 'react';
import { repoCount, ResourceStamp } from './loading.jsx';
import { AddSubscription } from './add-subscription.jsx';
import { SubscriptionsTab } from './subscriptions-tab.jsx';
import { BillsTab, Budgets, ByCaller, TokensCard, TopTickets, useCallers, useCosts } from './costs.jsx';
import { Icon } from './icons.jsx';
import { TextLink } from './boards.jsx';
import { ticketPath } from './routes.js';
import { ROUTING } from './routing.js';
import { Badge, Button, dayTime } from './system.jsx';
import { CardActions, PickResult, postJson, RepoMenu, useRepoPicks } from './subscription-writes.jsx';
import { defaultSub, level, paceOf, probeStamp, useNow, weekLimit, windowWord } from './usage-figures.js';
import { chainOf, fallbackLine } from './fallback-order.jsx';
import { listed } from './words.js';

const FILL = { done: 'bg-done', needs: 'bg-needs-solid', fail: 'bg-fail' };
const TEXT = { done: 'text-done', needs: 'text-needs', fail: 'text-fail' };
// The window's own fetch is one function, so a read keyed on `get` is not re-run by every draw.
const plainFetch = (u, o) => fetch(u, o);

// A window's bar. `full` draws the limit's red pattern across all of it.
function Bar({ label, pct, tone, full = false, projection = null, className = 'h-1.5' }) {
  const shown = full ? 100 : Math.min(100, Math.max(0, pct ?? 0));
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={full ? 100 : (pct ?? 0)}
      className={`relative block overflow-hidden rounded-full ${full ? 'bg-fail-bg' : 'bg-muted'} ${className}`}>
      <span className={`absolute inset-y-0 left-0 rounded-full ${full ? '' : FILL[tone]}`} data-fill=""
        style={{ width: `${shown}%`, ...(full ? { background: 'repeating-linear-gradient(135deg, var(--fail) 0 6px, color-mix(in srgb, var(--fail) 75%, transparent) 6px 10px)' } : {}) }} />
      {projection != null && !full && (
        <span aria-hidden="true" className="absolute inset-y-0 border-y border-r border-dashed border-needs-bd bg-needs-bg"
          style={{ left: `${shown}%`, width: `${Math.max(0, projection - shown)}%` }} />
      )}
    </span>
  );
}

// One window's line on a card: its label, bar, use and reset. The reset's column fits "resets Wed 23:58", so
// neither a first reading nor a newer one moves the bar and the figure beside it.
function Meter({ label, w, off = false, tight = false, now }) {
  if (!w) {
    return (
      <div className="grid grid-cols-[28px_1fr_40px_6.75rem] items-center gap-2 text-[12.5px]">
        <span className="text-muted-fg">{label}</span><Bar label={`${label} not read`} pct={0} tone="done" />
        <b className="text-right font-medium text-muted-fg">—</b><span className="text-muted-fg">not read</span>
      </div>
    );
  }
  const l = level(w.pct, tight);
  return (
    <div className={`grid grid-cols-[28px_1fr_40px_6.75rem] items-center gap-2 text-[12.5px] ${off ? 'opacity-55' : ''}`}>
      <span className="text-muted-fg">{label}</span><Bar label={`${label} ${w.pct}%`} pct={w.pct} tone={l.tone} full={tight} />
      <b key={w.pct} className={`text-right font-medium tabular-nums ${l.tone === 'done' ? '' : TEXT[l.tone]}`}>{w.pct}%</b>
      <span className="text-muted-fg tabular-nums">resets {resetText(w.resets_at, now)}</span>
    </div>
  );
}

// A reset today reads as its time, a later one with its weekday.
const resetText = (ms, now) => (new Date(ms).toDateString() === new Date(now).toDateString() ? dayTime(ms).split(' ')[1] : dayTime(ms));

const pctText = (pct) => (pct == null ? '—' : `${pct}%`);
// A share in a line of text, as wide at one digit as at "100%", so a newer reading moves nothing after it.
const Pct = ({ pct }) => <span className="inline-block min-w-[4.5ch] tabular-nums">{pctText(pct)}</span>;

function Hero({ subs, chain, now }) {
  const def = defaultSub(subs);
  if (!def) {
    const off = (subs.claude ?? []).find((s) => s.is_default && s.off) ?? null;
    return (
      <section className="rounded-lg border border-border p-4 text-[13px] text-muted-fg" data-hero="">
        {off ? `This computer's default Claude subscription, ${off.email ?? off.label}, is off, so repos that aren't pinned can't start work.`
          : "No Claude subscription is set as this computer's default yet."}
      </section>
    );
  }
  const week = def.reading?.seven_day ?? null;
  const limit = weekLimit(def);
  const codex = (subs.codex ?? []).find((s) => s.is_default && !s.off) ?? null;
  const others = (subs.claude ?? []).filter((s) => s !== def && !s.off && s.pinned.length);
  const email = def.email ?? def.label;
  const pct = limit ? 100 : week?.pct ?? null;
  const l = level(pct ?? 0, !!limit);
  const pace = limit ? null : paceOf(week, now);
  const resets = limit?.at ?? week?.resets_at ?? null;
  const projected = pace && week ? 100 : null;
  return (
    <section aria-label="Claude default" className="flex flex-col gap-3 rounded-lg border border-border p-4" data-hero="">
      <div className="flex items-baseline gap-2.5">
        {/* Its figures sit inside the line, so a newer one draws the line afresh. */}
        <h2 key={`${pct} ${resets}`} className="text-[14px] font-semibold" data-hero-line="">
          {`Claude ${email} (default) · 7d ${pctText(pct)}${resets != null ? ` · resets ${dayTime(resets)}` : ''}`}
        </h2>
        {pct != null && <Badge key={`badge ${pct} ${resets}`} tone={l.tone}>{l.word}</Badge>}
      </div>
      {pct == null ? (
        // As tall as the figure and the bar it waits for, so the first reading moves nothing under the hero.
        <p className="min-h-19 text-[13px] text-muted-fg">No 7-day reading yet. The server reads it every few minutes while it runs.</p>
      ) : (
        <>
          <div key={pct} className="flex items-baseline gap-2.5">
            <span className="text-5xl leading-[52px] font-semibold tracking-tighter tabular-nums">{pctText(pct)}</span>
            {pace && <span className="text-[13.5px] text-muted-fg" data-pace="">{`At this pace: 100% ${dayTime(pace.at)}, ${pace.hours} h before reset.`}</span>}
          </div>
          <Bar label={`7-day window ${pct}%`} pct={pct} tone={l.tone} full={!!limit} projection={projected} className="h-3" />
          {limit && (
            <p className="text-[13.5px]" data-limit="">
              {chain?.on ? `Limit reached. It resets ${limit.at != null ? dayTime(limit.at) : 'once its limit lifts'}.`
                : `Limit reached. Repos on ${email} wait until ${limit.at != null ? dayTime(limit.at) : 'its limit lifts'}. desk doesn't move them.`}
            </p>
          )}
        </>
      )}
      {/* Each starts where the one before it ends, so new words in any draw the line afresh. */}
      <div key={[!!codex, ...others.map((s) => `${s.name} ${badgeText(s)}`)].join()} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3 text-[13px] whitespace-nowrap">
        <Secondary label="5h window" w={def.reading?.five_hour} tight={def.limit?.type === 'five_hour'} now={now} />
        {codex && <Secondary label="Codex 7d" w={codex.reading?.seven_day} tight={false} now={now} />}
        {others.map((s) => (
          <span key={s.name} className="text-muted-fg">
            {`${s.email ?? s.label} · ${badgeText(s)} · 7d `}<Pct pct={s.reading?.seven_day?.pct} />
          </span>
        ))}
      </div>
    </section>
  );
}

// A window not read yet takes the room of one that is, so its first reading wraps nothing onto another line.
function Secondary({ label, w, tight, now }) {
  if (!w) return <span key="unread" className="inline-flex items-center gap-2 text-muted-fg"><span>{label}</span><span className="min-w-[calc(72px+0.5rem+4.5ch+0.5rem+7rem)]">not read</span></span>;
  const l = level(w.pct, tight);
  return (
    <span className="inline-flex items-center gap-2">
      <span>{label}</span>
      <span className="w-[72px]"><Bar label={`${label} ${w.pct}%`} pct={w.pct} tone={l.tone} full={tight} /></span>
      <b className="font-semibold"><Pct pct={w.pct} /></b>
      <span className="min-w-28 text-muted-fg tabular-nums">resets {resetText(w.resets_at, now)}</span>
    </span>
  );
}

// A subscription's badge: the server's, by the one rule Settings uses too (desk-ui-settings badgeOf,
// screen-spec §9.5). Only its tone and icon are the screen's. A server that still says Fallback reads
// as Unused.
const badgeText = (s) => (s.badge === 'Fallback' ? 'Unused' : s.badge);
function RuleBadge({ s }) {
  const b = badgeText(s);
  if (b === 'Default') return <Badge tone="primary">{b}</Badge>;
  if (b.startsWith('Pinned')) return <Badge tone="outline"><Icon name="pin" size={11} />{b}</Badge>;
  return <Badge tone="muted">{b}</Badge>;
}

// A card's line under its windows: what runs on it.
function cardNote(s, codex, subs) {
  if (codex) return s.is_default && !s.off ? "Every Codex review in every repo runs on this computer's default Codex subscription." : 'Codex reviews run on the default, not here.';
  if (s.off) return "Off: desk won't pick it for new work.";
  if (s.pinned.length) return `Pinned by ${listed(s.pinned)}`;
  return s.is_default ? "Repos that aren't pinned run here." : 'No repo runs on it.';
}

function SubCard({ s, codex = false, subs, now, write }) {
  const off = s.off;
  const tight = (k) => s.limit?.type === k;
  const note = cardNote(s, codex, subs);
  return (
    <article aria-label={s.email ?? s.label} data-sub={s.name}
      className={`flex flex-col gap-3 rounded-lg border p-4 ${s.is_default && !s.off ? 'border-ring' : 'border-border'}`}>
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate font-semibold">{s.email ?? s.label}</span>
          <span className="truncate text-[12.5px] text-muted-fg">{[s.name, s.plan, s.folder].filter(Boolean).join(' · ')}</span>
        </div>
        <span key={badgeText(s)} className="ml-auto" data-rule=""><RuleBadge s={s} /></span>
      </div>
      <div className="flex flex-col gap-1.5">
        <Meter label="5h" w={s.reading?.five_hour} off={off} tight={tight('five_hour')} now={now} />
        <Meter label="7d" w={s.reading?.seven_day} off={off} tight={tight('seven_day')} now={now} />
      </div>
      {/* Held at two lines, so another pinned repo moves nothing under it. */}
      <p className="line-clamp-2 h-[2lh] text-[12.5px] leading-[18px] text-muted-fg" title={note} data-note="">{note}</p>
      {!codex && <CardActions s={s} subs={subs} write={write} />}
    </article>
  );
}

// A repo's "Runs on" cell: the default, the account it is pinned to, or an account no subscription here
// has; a dash when its Subscription row could not be read, so nothing is known about it.
function RunsOn({ r }) {
  if (r.unread) return <span className="text-muted-fg" data-unread="">—</span>;
  if (r.source === 'default') return <span className={r.known ? '' : 'text-fail'}>{`Default (${r.email ?? 'not set'})`}</span>;
  if (!r.known) return <span className="inline-flex items-center gap-1.5 text-fail"><Icon name="pin" size={13} />{r.email}</span>;
  return <span className="inline-flex items-center gap-1.5"><Icon name="pin" size={13} />{r.email}</span>;
}

// Each repo's "Runs on" cell is its subscription menu (`picks`, useRepoPicks), and a pick's result
// shows under its row; `onAdd` opens the Add subscription dialog.
function ReposTable({ subs, picks, onAdd }) {
  const def = defaultSub(subs);
  const defaultOff = (subs.claude ?? []).some((s) => s.is_default && s.off);
  const byName =new Map((subs.claude ?? []).map((s) => [s.name, s]));
  const waitOf = new Map((subs.waiting ?? []).flatMap((w) => w.repos.map((r) => [r.name, w])));
  const rows = [];
  for (const r of subs.repos ?? []) {
    const s = r.source === 'default' ? def : r.on ? byName.get(r.on) : null;
    const w = waitOf.get(r.name) ?? null;
    const week = s?.reading?.seven_day ?? null;
    const pct = w?.type === 'seven_day' || weekLimit(s) ? 100 : week?.pct ?? null;
    const tone = pct == null ? null : level(pct, false).tone;
    const cannot = !r.known && !r.unread;
    const now_ = cannot ? <span className="font-medium text-fail">✕ can't start work</span>
      : w ? <span className="text-needs">{`⧗ waits for the reset${r.ready ? '' : ' · 0 ready'}`}</span>
        : r.workers ? <span className="text-run">{`● ${r.workers} running`}</span>
          : <span className="text-muted-fg">nothing running</span>;
    rows.push(
      <tr key={r.slug} className="h-10 border-t border-border" data-repo={r.name}>
        <td className="px-3 font-medium">{r.name}</td>
        <td className="px-3"><RepoMenu r={r} subs={subs} pick={(to) => picks.pick(r, to)} onAdd={onAdd}><RunsOn r={r} /></RepoMenu></td>
        <td key={`share ${pct}`} className={`px-3 text-right tabular-nums ${tone && tone !== 'done' ? TEXT[tone] : pct == null ? 'text-muted-fg' : ''}`}>{pctText(pct)}</td>
        <td className="px-3">{now_}</td>
      </tr>,
    );
    const picked = picks.results[r.slug];
    if (picked) {
      rows.push(
        <tr key={`${r.slug} picked`} className="border-t border-border">
          <td colSpan={4} className="px-3 py-2" data-picked={r.name}>
            <PickResult res={picked} undo={picked.phase === 'done' && !picked.undoing ? () => picks.undo(r.slug) : null} />
          </td>
        </tr>,
      );
    }
    if (w && r.ready) {
      rows.push(
        <tr key={`${r.slug} wait`} className="border-t border-border bg-needs-bg">
          <td colSpan={4} className="px-3 py-2 text-[13px]">
            <span className="inline-flex items-center gap-2" data-wait={r.name}>
              <span className="text-needs"><Icon name="hourglass" size={14} /></span>
              {`${r.name} waits for ${w.email}'s ${windowWord(w.type) ? `${windowWord(w.type)} reset` : 'usage limit to lift'} · ${r.ready} ready · starts ${w.at != null ? dayTime(w.at) : 'once its limit lifts'}`}
            </span>
          </td>
        </tr>,
      );
    }
    if (cannot) {
      rows.push(
        <tr key={`${r.slug} unknown`} className="border-t border-border">
          <td colSpan={4} className="px-3 py-2.5">
            <div role="alert" className="flex items-start gap-2 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]" data-unknown={r.name}>
              <span className="mt-px text-fail"><Icon name="circle-x" size={14} /></span>
              <span>{r.source === 'default'
                ? (defaultOff
                  ? `✕ This computer's default Claude subscription is off, so ${r.name} can't start work. Turn it back on, or pick another subscription for it.`
                  : `✕ This computer has no default Claude subscription, so ${r.name} can't start work. Set one, or pick another subscription for it.`)
                : r.off
                ? `✕ The subscription on this computer signed in to ${r.email}, ${r.off}, is off, so ${r.name} can't start work. Turn ${r.off} back on, or pick another subscription for it.`
                : `✕ No subscription on this computer is signed in to ${r.email}, so ${r.name} can't start work. Pick another subscription for it, or add one signed in to that account.`}</span>
              {r.source !== 'default' && !r.off && <Button variant="outline" className="ml-auto" onClick={onAdd}>Add subscription</Button>}
            </div>
          </td>
        </tr>,
      );
    }
  }
  if (!rows.length) return <p className="text-[13px] text-muted-fg">No repo is set up on this computer yet.</p>;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <table className="w-full table-fixed text-[13px] wrap-anywhere">
        <thead className="bg-subtle text-left text-xs text-muted-fg">
          <tr className="h-9"><th className="w-[200px] px-3 font-medium">Repo</th><th className="px-3 font-medium">Runs on</th>
            <th className="w-[130px] px-3 text-right font-medium">Its 7-day window</th><th className="w-[230px] px-3 font-medium">Now</th></tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

// `held` is for a line whose words change: it keeps two lines' height, and what does not fit is in its tooltip.
function SectionHead({ id, title, held = false, children }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 id={id} className="text-[15px] font-semibold tracking-tight">{title}</h2>
      {children && <p className={`text-[13px] text-muted-fg ${held ? 'line-clamp-2 h-[2lh]' : ''}`} title={held ? children : undefined}>{children}</p>}
    </div>
  );
}

const TABS = [['subscriptions', 'Subscriptions', '/usage/subscriptions'], ['usage', 'Usage', '/usage'], ['bills', 'Bills', '/usage/bills']];

// `get` is the window's fetch, through which the costs read and every subscription write go. `sized` is
// whether the hero has its size, so what sits under it can be drawn (App.jsx).
export function Usage({ snapshot, sized = snapshot != null, path = '/usage', go = () => {}, get = plainFetch }) {
  const now = useNow();
  const subs = snapshot?.subscriptions ?? null;
  const chain = chainOf(snapshot);
  const tab = path === '/usage/bills' ? 'bills' : path === '/usage/subscriptions' ? 'subscriptions' : 'usage';
  const [days, setDays] = useState(14);
  const [repo, setRepo] = useState(null);
  const [view, setView] = useState('repo');
  const [costs, refreshCosts, costsKept] = useCosts(get, days, repo);
  // The transcripts are read only while the Usage tab shows: Usage stays mounted on Bills.
  const [callers, refreshCallers, callersKept] = useCallers(get, days, tab === 'usage');
  // While another range or repo is read, the figures kept on screen are labelled with the range and repo
  // they were read for, not the ones just chosen.
  const costsFor = useRef({ days, repo });
  if (!costsKept) costsFor.current = { days, repo };
  const callersFor = useRef(days);
  if (!callersKept) callersFor.current = days;
  const repos = snapshot?.repos ?? [];
  const picks = useRepoPicks(get, tab === 'usage');
  const [adding, setAdding] = useState(false);
  const write = (body) => postJson(get, '/api/logins', body);
  const onAdd = () => setAdding(true);
  const stamp = subs && !subs.error ? probeStamp(subs, now) : null;
  // What workers spent, from the token log: drawn whether or not the subscriptions have been read, once the
  // hero over it has its size. Drawn with no snapshot to go by, it is drawn afresh once one brings the hero.
  // Likewise as what is over it turns from a waiting line or an error to the hero, or back: each has its own height.
  const over = !subs ? `waiting ${!!snapshot}` : subs.error ?? 'hero';
  const spend = sized && (
    <div key={over} data-spend="" className="grid items-start gap-4 min-[1100px]:grid-cols-[1fr_360px]">
      <TokensCard read={costs} callers={callers} days={days} setDays={setDays} repo={repo} setRepo={setRepo} repos={repos} view={view} setView={setView}
        drawn={costsFor.current} callersDays={callersFor.current} retry={refreshCosts} retryCallers={refreshCallers} />
      <div className="flex min-w-0 flex-col gap-4">
        <TopTickets read={costs} retry={refreshCosts} repos={repos} open={(name, key) => go(ticketPath(name, key))} />
        <ByCaller read={callers} days={callersFor.current} retry={refreshCallers} />
        <Budgets read={costs} retry={refreshCosts} held={repoCount(snapshot)} />
      </div>
    </div>
  );
  return (
    <main className="flex flex-col">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-5">
        {/* In a narrow window the read stamp's room gives way to the probe's stamp, never the title, and its own words
            are cut to what is left, so they move nothing. How much it gives turns on the probe's words, so new words
            draw both afresh. */}
        <h1 className="shrink-0 text-lg font-semibold tracking-tight whitespace-nowrap">Usage &amp; costs</h1><ResourceStamp key={`read ${stamp?.text}`} cut className="min-w-0 shrink!" url={`/api/costs?days=${days}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`} />
        {stamp && tab === 'usage' && <span key={stamp.text} className={`shrink-0 text-[13px] whitespace-nowrap tabular-nums ${stamp.stale ? 'text-needs' : 'text-muted-fg'}`} data-stamp="">{stamp.text}</span>}
        <nav aria-label="Usage & costs" className="ml-auto flex shrink-0 gap-1 rounded-md bg-muted p-0.5 text-[13px]">
          {TABS.map(([id, label, to]) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => go(to)}
              className={`h-7 rounded-sm px-3 font-medium ${tab === id ? 'bg-background text-foreground shadow-xs' : 'text-muted-fg hover:text-foreground'}`}>{label}</button>
          ))}
        </nav>
      </div>
      {tab === 'subscriptions' ? <SubscriptionsTab get={get} snapshot={snapshot} sized={sized} now={now} />
        : tab === 'bills' ? <BillsTab read={costs} get={get} refresh={refreshCosts} /> : !subs || subs.error ? (
        <div className="flex max-w-[1180px] flex-col gap-6 p-5">
          {!subs ? <p key="waiting" className="m-0 text-[13px] text-muted-fg">Waiting for the server's first usage reading.</p> : (
            <p key="failed" role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]" data-subs-error="">
              {`desk couldn't read this computer's subscriptions: ${subs.error}`}
            </p>
          )}
          {spend}
        </div>
      ) : (
        <div className="flex max-w-[1180px] flex-col gap-6 p-5">
          <Hero subs={subs} chain={chain} now={now} />
          {spend}
          <section aria-labelledby="subscriptions" className="flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <SectionHead id="subscriptions" title="Subscriptions" held>
                {`Each repo runs on this computer's default, or on the one it's pinned to. ${fallbackLine(chain, now) ?? 'desk never switches subscriptions on its own.'}`}
              </SectionHead>
              <Button variant="primary" className="ml-auto" onClick={onAdd}>Add subscription</Button>
            </div>
            <span className="text-xs font-medium text-muted-fg">{`Claude · ${subs.claude.length}`}</span>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">{subs.claude.map((s) => <SubCard key={s.name} s={s} subs={subs} now={now} write={write} />)}</div>
            {subs.codex.length > 0 && (
              <>
                <span className="mt-2 text-xs font-medium text-muted-fg">{`Codex · ${subs.codex.length}`}</span>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">{subs.codex.map((s) => <SubCard key={s.name} s={s} codex subs={subs} now={now} />)}</div>
              </>
            )}
          </section>
          <section aria-labelledby="repos-on-subs" className="flex flex-col gap-3">
            <SectionHead id="repos-on-subs" title="Repos on subscriptions">Each repo and the subscription its new workers start on.</SectionHead>
            <ReposTable subs={subs} picks={picks} onAdd={onAdd} />
            <p className="text-[12.5px] text-muted-fg" data-footer="">{chain?.on ? 'Pinning a waiting repo elsewhere is your choice, from its menu.' : "desk doesn't move a waiting repo to another subscription. Pinning it elsewhere is your choice, from its menu."}</p>
            <p className="m-0 text-[13px]"><TextLink data-place="routing" onClick={() => go(ROUTING)}>See what each ticket waits for →</TextLink></p>
          </section>
        </div>
      )}
      {adding && <AddSubscription get={get} onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />}
    </main>
  );
}
