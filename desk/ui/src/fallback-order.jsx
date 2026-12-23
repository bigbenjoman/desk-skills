// Where new coding work goes when Claude is full: the When Claude is full
// section of the Subscriptions tab (a Fall back switch, Claude fixed first, then each vendor with a Use
// checkbox and up and down buttons, each change in a toast with Undo), the verdict card while Claude is
// full, the blue and amber app banners and the Usage tab's line. It reads the snapshot's `fallback_chain`
// (desk-q-json, fallback-chain.mjs fallbackChain) and writes through PUT /api/fallback, which runs the
// same machine setting as `desk-env subscription fallback`.
import { useEffect, useRef, useState } from 'react';
import { useWritesBlocked } from './connection.jsx';
import { Icon } from './icons.jsx';
import { Button, Switch } from './system.jsx';
import { resetOf, running, tagOf, windowWord } from './usage-figures.js';
import { listed, plural } from './words.js';

const VENDORS = ['go', 'codex'];
const VENDOR_NAME = { claude: 'Claude', go: 'OpenCode Go', codex: 'Codex' };
const NOTE = { go: 'Codes, commits and pushes as Claude does.', codex: 'Edits only: desk commits and opens the PR.' };
// The subscription kind each vendor's rows have, and back.
const KIND = { claude: 'claude', go: 'opencode-go', codex: 'codex' };
export const vendorOfKind = (kind) => Object.keys(KIND).find((v) => KIND[v] === kind) ?? null;

// The snapshot's chain, or null on a server that sends none.
export const chainOf = (snapshot) => {
  const c = snapshot?.fallback_chain;
  return c && typeof c === 'object' && Array.isArray(c.order) ? c : null;
};
const stateOf = (chain) => chain?.state ?? {};
// The vendors in use, in order.
const orderOf = (chain) => chain.order.filter((v) => VENDORS.includes(v));
// The vendor new coding work goes to now, or null while it goes to Claude.
export const activeVendor = (chain) => (chain?.on && VENDORS.includes(stateOf(chain).active) ? stateOf(chain).active : null);
// Every vendor in the order is full, as well as Claude: { vendor, at } of the first back, or null.
export const holdOf = (chain) => (chain?.on && stateOf(chain).hold ? stateOf(chain).hold.first_back ?? { vendor: null, at: null } : null);
const ms = (at) => (at == null ? null : typeof at === 'number' ? at : Date.parse(at) || null);

// The subscription row (GET /api/subscriptions) a vendor's work runs on: the one the chain names, for a
// vendor in the order (`vendors`) or not (`unused`), both from logins.mjs fallbackSubscription; Claude's is
// its coding default. A chain that names none (an older server) falls back to the vendor's first row not set off.
function rowOf(rows, vendor, chain) {
  if (vendor === 'claude') return rows.find((r) => r.kind === 'claude' && r.coding === 'default') ?? rows.find((r) => r.kind === 'claude') ?? null;
  const named = [...(chain?.vendors ?? []), ...(chain?.unused ?? [])].find((x) => x.vendor === vendor);
  const said = named?.subscription?.n;
  if (said != null && rows.some((r) => r.n === said)) return rows.find((r) => r.n === said);
  return rows.find((r) => r.kind === KIND[vendor] && r.rule !== 'off') ?? null;
}
// "#6 OpenCode Go · kimi-k3.1-pro", "#4 Codex Plus", "#1 Claude Max": what this section calls a vendor's subscription.
function nameOf(rows, vendor, chain) {
  const r = rowOf(rows, vendor, chain);
  if (!r) return VENDOR_NAME[vendor];
  if (vendor === 'go') return `#${r.n} OpenCode Go${r.model_label && r.model_label !== 'not set' ? ` · ${r.model_label}` : ''}`;
  return tagOf(r);
}
const pct = (w) => (w ? `${w.pct}%` : null);
function usageOf(r) {
  const parts = [['5 hour', r?.reading?.five_hour], ['7 day', r?.reading?.seven_day]].filter(([, w]) => w).map(([k, w]) => `${k} ${pct(w)}`);
  return parts.join(' · ');
}
// When a vendor's limit lifts, as epoch ms, or null.
function backAt(chain, rows, vendor) {
  if (vendor === 'claude') return ms(stateOf(chain).claude_back_at) ?? ms(rowOf(rows, 'claude', chain)?.limit?.at);
  return ms(rowOf(rows, vendor, chain)?.limit?.at);
}
const at = (t, now) => (t == null ? null : resetOf(t, now));

// PUT /api/fallback: { ok, chain } or { ok: false, message } with desk's own refusal text, the
// server's { error: { code, message } } as every route gives it.
async function putFallback(get, body) {
  try {
    const r = await get('/api/fallback', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let b = null;
    try { b = await r.json(); } catch { /* not JSON */ }
    // A write that took answers its chain, or null where the server could not read it back.
    if (r.ok) return { ok: true, chain: b?.fallback_chain ?? null };
    const e = b?.error;
    return { ok: false, message: (typeof e === 'string' ? e : e?.message) || `Desk's server answered ${r.status}. See the server log.` };
  } catch {
    return { ok: false, message: "Desk couldn't reach its server, so nothing changed. Try again once it's back." };
  }
}

const thenList = (order) => order.map((v) => VENDOR_NAME[v]).join(', then ');
const orderText = (order) => (order.length ? `Claude, then ${thenList(order)}` : 'Claude only');

// The chain the section draws: the snapshot's, or the one the last write answered until the snapshot moves.
export function useChain(snapshot) {
  const from = chainOf(snapshot);
  const [wrote, setWrote] = useState(null);
  useEffect(() => { setWrote(null); }, [from]);
  return [wrote ?? from, setWrote];
}

// The When Claude is full section. `say` shows a toast ({ text, failed?, onUndo? }), or with null clears it.
export function FallbackOrder({ chain, rows, now, get, say, onChain }) {
  const writesBlocked = useWritesBlocked();
  // One write at a time: each next order is made from the one the last write answered.
  const [busy, setBusy] = useState(false);
  // A write, Undo's included, starts only while none is in flight. Every hook sits above the early return
  // below: the chain comes and goes with the snapshot, and a hook after it would break React's hook order.
  const flying = useRef(false);
  const blocked = writesBlocked ?? (busy ? 'Saving the last change…' : null);
  if (!chain) return null;
  const order = orderOf(chain);
  const shown = [...order, ...VENDORS.filter((v) => !order.includes(v))];
  const vendor = (v) => (chain.vendors ?? []).find((x) => x.vendor === v) ?? null;
  const claude = rowOf(rows, 'claude', chain);
  const claudeWeek = claude?.reading?.seven_day;
  const claudeBack = backAt(chain, rows, 'claude') ?? claudeWeek?.resets_at ?? null;

  // Write `body`; the toast says `text`, and Undo writes `undo` back. A write clears the toast whose Undo it would race.
  const put = async (body) => {
    if (flying.current) return null;
    flying.current = true;
    setBusy(true);
    say(null);
    try {
      const r = await putFallback(get, body);
      // A write that took but could not read its chain back is drawn as written until the snapshot moves.
      if (r.ok) onChain(r.chain ?? { ...chain, ...body });
      return r;
    } finally { flying.current = false; setBusy(false); }
  };
  const write = async (body, text, undo) => {
    const r = await put(body);
    if (!r) return;
    if (!r.ok) { say({ failed: true, text: `Couldn't change the fallback order: ${r.message}` }); return; }
    say({
      text,
      onUndo: async () => {
        const u = await put(undo);
        if (!u) return;
        if (!u.ok) { say({ failed: true, text: `Couldn't undo: ${u.message}` }); return; }
        say({ text: 'Put back as it was.' });
      },
    });
  };
  const flip = () => write({ on: !chain.on },
    chain.on ? 'Fall back is off. When Claude is full, its repos wait for the reset.'
      : `Fall back is on. When Claude is full, new coding work moves to ${order.length ? listed(order.map((v) => VENDOR_NAME[v])) : 'nothing yet: tick Use on a subscription'}.`,
    { on: chain.on });
  const move = (i, d) => {
    const next = order.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    write({ order: next }, `${VENDOR_NAME[order[i]]} moved ${d < 0 ? 'up' : 'down'}. The order is ${orderText(next)}.`, { order });
  };
  const use = (v) => {
    const next = order.includes(v) ? order.filter((x) => x !== v) : [...order, v];
    write({ order: next }, order.includes(v) ? `desk won't fall back to ${VENDOR_NAME[v]}. The order is ${orderText(next)}.`
      : `desk falls back to ${VENDOR_NAME[v]} again. The order is ${orderText(next)}.`, { order });
  };
  const grid = 'grid grid-cols-[32px_minmax(0,1fr)_180px_80px_100px] items-center gap-3 px-4 py-3';
  return (
    <section aria-labelledby="fallback-title" className="flex flex-col gap-3" data-fallback-order="">
      <div className="flex items-start gap-4">
        <div className="flex flex-1 flex-col gap-1">
          <h2 id="fallback-title" className="text-[15px] font-semibold tracking-tight">When Claude is full</h2>
          <p className="max-w-[68ch] text-[13px] leading-5 text-muted-fg">New coding work moves down this list, one step at a time, until a subscription has room. It goes back to Claude as soon as Claude resets. Commits, pushes, reviews and resumed sessions always wait for Claude.</p>
        </div>
        <span className="inline-flex min-h-11 items-center gap-2.5 text-[13px] font-medium whitespace-nowrap" title={blocked ?? undefined}>
          <span aria-hidden="true">Fall back</span>
          <Switch on={!!chain.on} locked={!!blocked} label="Fall back when Claude is full" onFlip={flip} />
        </span>
      </div>
      {chain.problem && <p role="alert" className="rounded-md border border-needs-bd bg-needs-bg px-3 py-2 text-[13px]" data-fallback-problem="">{`desk reads the order as ${orderText(order)}: ${chain.problem}`}</p>}
      {chain.on ? (
        <ol className="overflow-hidden rounded-lg border border-border text-[13px]" data-fallback-list="">
          <li className={`${grid} bg-subtle`} data-fallback-row="claude">
            <span className="font-mono font-semibold text-muted-fg">1</span>
            <span className="flex min-w-0 flex-col gap-0.5"><span className="truncate text-[14px] font-medium">{nameOf(rows, 'claude', chain)}</span><span className="text-[12.5px] text-muted-fg">The coding default. Always first.</span></span>
            <span className="text-[12.5px] text-muted-fg tabular-nums">{[claudeWeek && `7 day ${pct(claudeWeek)}`, claudeBack != null && `resets ${at(claudeBack, now)}`].filter(Boolean).join(' · ')}</span>
            <span />
            <span className="justify-self-end text-xs text-muted-fg">Fixed</span>
          </li>
          {shown.map((v) => {
            const i = order.indexOf(v);
            const inUse = i >= 0;
            const x = vendor(v);
            const name = nameOf(rows, v, chain);
            const skip = inUse && x && !x.usable && x.why ? `Skipped for now: ${x.why}` : null;
            return (
              <li key={v} className={`${grid} border-t border-border`} data-fallback-row={v}>
                <span className="font-mono font-semibold">{inUse ? i + 2 : '–'}</span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={`truncate text-[14px] font-medium ${inUse ? '' : 'opacity-45'}`}>{name}</span>
                  <span className="text-[12.5px] text-muted-fg">{NOTE[v]}</span>
                  {/* Its place is kept while it says nothing, so what it comes to say moves no row under it. */}
                  <span className="h-5 truncate text-[12.5px]" title={skip ?? undefined}>
                    {inUse && x?.usable && x.checked === false && <span className="text-muted-fg" data-unchecked="">Sign-in is checked when Claude is full.</span>}
                    {skip && <span className="text-needs" data-skip="">{skip}</span>}
                  </span>
                </span>
                <span className="text-[12.5px] text-muted-fg tabular-nums">{usageOf(rowOf(rows, v, chain))}</span>
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2" title={blocked ?? undefined}>
                  <input type="checkbox" checked={inUse} disabled={!!blocked} onChange={() => use(v)} aria-label={`Use ${name}`} className="size-4 accent-foreground" />
                  <span aria-hidden="true">Use</span>
                </label>
                <span className="flex gap-1 justify-self-end">
                  <ArrowButton icon="chevron-up" label={`Move ${name} up`} disabled={!!blocked || !inUse || i === 0} onClick={() => move(i, -1)} />
                  <ArrowButton icon="chevron-down" label={`Move ${name} down`} disabled={!!blocked || !inUse || i === order.length - 1} onClick={() => move(i, 1)} />
                </span>
              </li>
            );
          })}
          <li className="grid grid-cols-[32px_1fr] items-center gap-3 border-t border-border px-4 py-3 text-muted-fg">
            <span className="font-mono font-semibold">{order.length + 2}</span>
            <span>All full: work waits for the first one in use to reset.</span>
          </li>
        </ol>
      ) : (
        <p className="rounded-lg border border-dashed border-input p-4 text-[13px] leading-5 text-muted-fg" data-fallback-off="">Off. When Claude is full, its repos wait for the reset. Turn this on to keep coding on OpenCode Go or Codex meanwhile.</p>
      )}
      <p className="max-w-[80ch] text-[12.5px] leading-[18px] text-muted-fg">One subscription per vendor: each kind's default is used. desk never switches to a second Claude, Codex or OpenCode account to get past a limit, as each vendor's terms forbid it. Codex edits only; desk commits and opens the PR for it.</p>
    </section>
  );
}

function ArrowButton({ icon, label, disabled, onClick }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="inline-flex size-11 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-muted disabled:opacity-35 disabled:hover:bg-transparent">
      <Icon name={icon} size={16} />
    </button>
  );
}

// Boards 2 and 3: the verdict card while Claude is full and work moved, or while every subscription in
// the order is full too. Null otherwise.
export function FallbackVerdict({ chain, rows, now, onOrder }) {
  const active = activeVendor(chain);
  const hold = holdOf(chain);
  if (!active && !hold) return null;
  const order = orderOf(chain);
  const claude = rowOf(rows, 'claude', chain);
  const claudeBack = backAt(chain, rows, 'claude');
  const kind = windowWord(claude?.limit?.type);
  if (hold) {
    return (
      <section aria-labelledby="verdict-title" className="flex flex-col gap-3 rounded-lg border border-border p-5" data-verdict="hold">
        <h2 id="verdict-title" className="text-xl font-semibold tracking-tight">{`Claude${order.length ? ` and every subscription in the order are` : ' is'} full. Nothing new starts until one resets.`}</h2>
        <ol className="overflow-hidden rounded-lg border border-border text-[13px]">
          {['claude', ...order].map((v, i) => {
            const t = backAt(chain, rows, v);
            const first = hold.vendor === v;
            const kind = v === 'claude' ? null : windowWord(rowOf(rows, v, chain)?.limit?.type);
            return (
              <li key={v} className={`grid grid-cols-[32px_minmax(0,1fr)_25rem] items-center gap-3 px-4 py-3 ${i ? 'border-t border-border' : ''}`} data-hold-row={v}>
                <span className="font-mono font-semibold">{i + 1}</span>
                <span className="truncate font-medium" title={nameOf(rows, v, chain)}>{nameOf(rows, v, chain)}</span>
                {/* Its column fits "Full · 5-hour window, back when its limit lifts · first back" on one line. */}
                <span className="whitespace-nowrap text-needs"><b className="font-semibold">Full</b>{` · ${kind ? `${kind} window, ` : ''}back ${at(first && hold.at != null ? ms(hold.at) : t, now) ?? 'when its limit lifts'}${first ? ' · first back' : ''}`}</span>
              </li>
            );
          })}
        </ol>
        <p className="max-w-[76ch] text-[13px] leading-5 text-muted-fg">Paused workers keep their place and carry on, on whichever subscription in the order has room first. desk doesn't use any other account to get past these limits.</p>
        <div className="flex gap-2"><Button variant="outline" onClick={onOrder}>Change the order</Button></div>
      </section>
    );
  }
  const row = rowOf(rows, active, chain);
  const name = nameOf(rows, active, chain);
  const workers = running(row?.workers);
  const skipped = (stateOf(chain).skipped ?? []).filter((s) => VENDORS.includes(s.vendor));
  const next = order.slice(order.indexOf(active) + 1)[0] ?? null;
  const week = row?.reading?.seven_day;
  const chips = order.map((v, i) => {
    const here = v === active;
    const passed = i < order.indexOf(active);
    const word = here ? `in use${week ? ` · 7 day ${pct(week)}` : ''}`
      : passed ? (skipped.some((s) => s.vendor === v) ? 'skipped' : 'full') : `next if ${VENDOR_NAME[active]} fills`;
    return { v, here, passed, text: `${i + 2} ${VENDOR_NAME[v]} · ${word}` };
  });
  const title = `${nameOf(rows, 'claude', chain)} has used its ${kind ? `${kind} ` : ''}allowance. New coding work is on ${name} ${claudeBack != null ? `until ${at(claudeBack, now)}` : 'until Claude resets'}.`;
  // Why a vendor was skipped comes last: it is the longest part, and its own row below says it too.
  const note = [workers ? `${plural(workers, 'worker')} running on ${VENDOR_NAME[active]}.` : null,
    'Commits, reviews and resumes wait for Claude.',
    next ? null : `If ${VENDOR_NAME[active]} fills too, new work waits for the first reset.`,
    ...skipped.map((s) => `${VENDOR_NAME[s.vendor]} was skipped: ${s.why}.`)].filter(Boolean).join(' ');
  // The title and the note keep the height of their longest usual words, so new ones move nothing under them.
  return (
    <section aria-labelledby="verdict-title" className="flex flex-col gap-3 rounded-lg border border-border p-5" data-verdict="active">
      <h2 id="verdict-title" className="line-clamp-2 h-[2lh] text-xl font-semibold tracking-tight" title={title}>{title}</h2>
      {/* Each chip starts where the one before it ends, so new words in any draw them all afresh. */}
      <ol key={chips.map((c) => c.text).join()} className="flex flex-wrap items-center gap-2 text-[13px]" aria-label="Fallback order">
        <li className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-muted-fg line-through">1 Claude · full</li>
        {chips.map(({ v, here, passed, text }) => [
          <li key={`${v} to`} aria-hidden="true" className="text-faint">→</li>,
          <li key={v} data-chip={v}
            className={`inline-flex h-7 items-center rounded-md px-2.5 ${here ? 'border border-run-bd bg-run-bg font-semibold text-run' : passed ? 'bg-muted text-muted-fg line-through' : 'border border-border'}`}>
            {text}
          </li>,
        ])}
      </ol>
      <p className="line-clamp-3 h-[3lh] max-w-[72ch] text-[14px] leading-[21px] text-muted-fg" title={note} data-verdict-note="">{note}</p>
      <div className="flex gap-2"><Button variant="outline" onClick={onOrder}>Change the order</Button></div>
    </section>
  );
}

// The app banner (boards 2 and 3), or null: blue while new coding work runs on a fallback vendor, amber
// while every subscription in the order is full. `waiting` is the snapshot's subscriptions.waiting.
export function fallbackBanner({ chain, waiting = [], now, action }) {
  const active = activeVendor(chain);
  const hold = holdOf(chain);
  if (hold) {
    const order = orderOf(chain);
    const names = ['claude', ...order].map((v) => VENDOR_NAME[v]);
    const repos = [...new Set(waiting.flatMap((w) => w.repos ?? []).map((r) => r.name))];
    const ready = waiting.flatMap((w) => w.repos ?? []).reduce((n, r) => n + (r.ready ?? 0), 0);
    // "at 14:00 today" or "on Fri 09:00".
    const when = (t) => (new Date(t).toDateString() === new Date(now).toDateString() ? `at ${at(t, now)} today` : `on ${at(t, now)}`);
    const claudeBack = ms(stateOf(chain).claude_back_at);
    const first = hold.vendor ? `${VENDOR_NAME[hold.vendor]} is back first${hold.at != null ? `, ${when(ms(hold.at))}` : ''}${hold.vendor !== 'claude' && claudeBack != null ? `, then Claude ${when(claudeBack)}` : ''}.` : '';
    return {
      id: 'fallback hold', tone: 'warn', glyph: <Icon name="clock" />,
      body: <><b className="font-semibold">{`${names.length > 2 ? `${listed(names)} are all` : names.length === 2 ? `${listed(names)} are both` : 'Claude is'} full.`}</b>
        {` ${repos.length ? `${plural(repos.length, 'repo')} wait${repos.length === 1 ? 's' : ''}${ready ? `, with ${plural(ready, 'ticket')} ready` : ''}. ` : ''}${first}`}</>,
      action,
    };
  }
  if (active) {
    const back = ms(stateOf(chain).claude_back_at);
    return {
      id: `fallback ${active}`, tone: 'run', glyph: <Icon name="arrow-right-left" />,
      body: <><b className="font-semibold">{`Claude is full${back != null ? ` until ${at(back, now)}` : ''}.`}</b>
        {` Repos that code on Claude start new work on ${VENDOR_NAME[active]} meanwhile. Pinned repos stay put. Commits, reviews and resumes wait for Claude.`}</>,
      action,
    };
  }
  return null;
}

// The Usage tab's one line on where new coding work goes when Claude is full.
export function fallbackLine(chain, now) {
  if (!chain) return null;
  const order = orderOf(chain);
  const active = activeVendor(chain);
  if (holdOf(chain)) return `Claude${order.length ? ' and every subscription in the fallback order are' : ' is'} full, so new coding work waits for the first reset.`;
  if (active) {
    const back = ms(stateOf(chain).claude_back_at);
    return `Claude is full, so new coding work runs on ${VENDOR_NAME[active]} until ${back != null ? at(back, now) : 'Claude resets'}.`;
  }
  if (!chain.on || !order.length) return 'When Claude is full, its repos wait for the reset.';
  return `When Claude is full, new coding work moves to ${thenList(order)}.`;
}

// A repo's line under its Codes on cell while new coding work runs on a fallback vendor: where it codes
// now and until when, or that pinned repos stay put. Null when the chain does not touch it.
// The repos table's note while new coding work runs on a fallback vendor, or null.
export const codesOnNote = (chain) => (activeVendor(chain) ? `When Claude resets, new work goes back to it. A worker already on ${VENDOR_NAME[activeVendor(chain)]} finishes its stage there.` : null);

export function codesOnLine({ chain, rows, repo, codesOn, now }) {
  const active = activeVendor(chain);
  if (!active) return null;
  if (repo.coding_pinned) return "Pinned repos don't fall back";
  if (codesOn !== 'claude') return null;
  const back = ms(stateOf(chain).claude_back_at);
  const r = rowOf(rows, active, chain);
  return `Fallback: ${r ? `#${r.n} ` : ''}${VENDOR_NAME[active]} ${back != null ? `until ${at(back, now)}` : 'until Claude resets'}, then ${nameOf(rows, 'claude', chain)}`;
}
