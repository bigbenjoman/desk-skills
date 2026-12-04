// What work cost, from the server's token log and cost cache reads (desk-ui.mjs): a ticket's Cost tab
// (screen-spec §6.7), the Usage tab's tokens by day and top tickets (§11.1) and the Bills tab (§11.2).
// The figures are token-log.mjs's and desk-q-model.mjs billsJson's; this file only words and draws them.
import { useRead } from './fetch-json.js';
import { TicketLink } from './frame.jsx';
import { Icon } from './icons.jsx';

export const UNKNOWN_TIP = "This run ended without a result line, so its cost wasn't recorded.";
export const NO_HISTORY = 'Token history starts once workers finish. None have since desk was updated.';
const KINDS = [['cache_read', 'cache read', 'var(--c1)'], ['cache_write', 'cache write', 'var(--c2)'], ['input', 'input', 'var(--c3)'], ['output', 'output', 'var(--c4)']];

// 4.2M, 0.31M, then plain counts under ten thousand.
export function mtok(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${(n / 1e6).toFixed(2)}M`;
  return Math.round(n).toLocaleString('en-US');
}
// As worker-cost.mjs writes them: $11.40, and wall time 2h 04m or 3m 05s.
export const money = (n) => `$${n.toFixed(2)}`;
export function wall(ms) {
  const s = Math.round(ms / 1000);
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const two = (x) => String(x).padStart(2, '0');
  return h ? `${h}h ${two(m)}m` : `${m}m ${two(sec)}s`;
}
const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
const kindsLine = (t) => KINDS.map(([k, label]) => `${mtok(t[k])} ${label}`).join(' · ');
// claude-opus-5-5 reads opus.
const modelName = (m) => (m ? (/opus|sonnet|haiku/i.exec(m)?.[0].toLowerCase() ?? m) : '—');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const Unknown = ({ muted = false }) => (
  <span title={UNKNOWN_TIP} data-unknown="" className={`cursor-help underline decoration-dotted underline-offset-3 ${muted ? 'text-muted-fg' : ''}`}>unknown</span>
);
const Stat = ({ label, children }) => (
  <div className="flex flex-col"><span className="text-xs text-muted-fg">{label}</span><span className="text-2xl font-semibold tracking-tight tabular-nums">{children}</span></div>
);

// The ticket's Cost tab: its rounds' totals, then one row per round, an unrecorded one unknown.
export function CostTab({ ticket, get, base }) {
  const [read] = useRead(get, `${base}/cost`, (m) => ({ error: m === null ? `The server didn't answer, so ${ticket}'s cost can't be read.` : m || `${ticket}'s cost can't be read.` }), [ticket]);
  if (!read) return <p role="status" className="m-0 p-5 text-[13px] text-muted-fg">Reading {ticket}'s cost…</p>;
  if (read.error) return <div className="p-5"><p role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2 text-[13px]">{read.error}</p></div>;
  if (!read.rounds.length) {
    return <div className="p-5"><p data-cost-state="none" className="m-0 text-sm text-muted-fg">No rounds recorded yet. A round's cost is recorded when its worker finishes.</p></div>;
  }
  const t = read.total;
  const known = t.rounds - t.unknown;
  const line = known ? `Tokens ${mtok(t.total)} (${kindsLine(t.tokens)}) · Notional ${money(t.usd)} · Wall ${wall(t.ms)}` : 'Tokens unknown · Notional unknown · Wall unknown';
  return (
    <div className="flex max-w-[860px] min-w-0 flex-col gap-3.5 p-5">
      <div role="group" aria-label={line} data-cost-totals={line} className="flex gap-7">
        <Stat label="Tokens">{known ? mtok(t.total) : <Unknown />}</Stat>
        <Stat label="Notional">{known ? money(t.usd) : <Unknown />}</Stat>
        <Stat label="Wall">{known ? wall(t.ms) : <Unknown />}</Stat>
      </div>
      {known > 0 && <p className="m-0 text-[12.5px] text-muted-fg">{kindsLine(t.tokens)}</p>}
      {t.unknown > 0 && known > 0 && <p className="m-0 text-[12.5px] text-muted-fg">{`${plural(t.unknown, 'round')} of ${t.rounds} ended without a result line, so the totals leave ${t.unknown === 1 ? 'it' : 'them'} out.`}</p>}
      <div className="overflow-hidden rounded-lg border border-border">
        <table className="w-full text-[12.5px]">
          <thead className="bg-subtle text-left text-xs text-muted-fg">
            <tr className="h-9">{['Round', 'Model', 'Tokens', 'Cache hit', 'Notional', 'Wall'].map((h, i) => <th key={h} className={`px-3 font-medium ${i > 1 ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {read.rounds.map((r) => (
              <tr key={r.session} data-round={r.round} className="h-9 border-t border-border">
                <td className="px-3">Round {r.round}</td>
                <td className="px-3">{modelName(r.model)}</td>
                <td className="px-3 text-right tabular-nums" title={r.tokens ? kindsLine(r.tokens) : undefined}>{r.tokens ? mtok(r.total) : <Unknown />}</td>
                <td className="px-3 text-right tabular-nums">{r.tokens ? pct(r.hit) : '—'}</td>
                <td className="px-3 text-right tabular-nums">{r.usd == null ? <Unknown muted /> : money(r.usd)}</td>
                <td className="px-3 text-right tabular-nums">{r.ms == null ? '—' : wall(r.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// What a card says when the costs answer came back without its part (and with no error to show).
const UNREADABLE = "Costs can't be read.";

// The costs read Usage & costs draws from: [read, refresh] for `days` and one repo's slug or all.
export const useCosts = (get, days, repo) => useRead(get, `/api/costs?days=${days}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`,
  (m, was) => ({ ...(was ?? {}), error: m === null ? "The server didn't answer, so costs can't be read." : m || UNREADABLE }), []);

// Stacked bars by day in the four token kinds, with cache hit % as a line on the right axis.
function Chart({ days }) {
  const W = 636, H = 230, L = 44, R = 40, T = 12, B = 28;
  const pw = W - L - R, ph = H - T - B, n = days.length, bw = (pw / n) * 0.62;
  const top = Math.max(...days.map((d) => d.total), 1);
  const step = [1e4, 1e5, 1e6, 5e6, 1e7, 2.5e7, 5e7, 1e8, 2.5e8, 5e8, 1e9].find((s) => s * 4 >= top) ?? 1e9;
  const max = step * 4;
  const y = (v) => T + ph - (v / max) * ph;
  const cx = (i) => L + (pw / n) * (i + 0.5);
  const hits = days.map((d, i) => (d.hit == null ? null : `${cx(i)},${T + ph - d.hit * ph}`)).filter(Boolean);
  const label = days.map((d) => `${d.day} ${mtok(d.total)}`).join(', ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Tokens by day: ${label}`} className="block h-auto w-full font-mono text-[10.5px]" data-chart="">
      {[0, 1, 2, 3, 4].map((k) => (
        <g key={k}>
          <line x1={L} x2={W - R} y1={y(k * step)} y2={y(k * step)} stroke="var(--border)" strokeWidth="1" />
          <text x={L - 8} y={y(k * step) + 3.5} textAnchor="end" fill="var(--muted-fg)">{k ? mtok(k * step) : '0'}</text>
        </g>
      ))}
      {[0, 50, 100].map((v) => <text key={v} x={W - R + 8} y={T + ph - (v / 100) * ph + 3.5} fill="var(--muted-fg)">{v}%</text>)}
      {days.map((d, i) => {
        let acc = 0;
        return (
          <g key={d.day} data-day={d.day}>
            <title>{`${d.day}: ${mtok(d.total)} tokens${d.unknown ? `, ${plural(d.unknown, 'round')} unknown` : ''}`}</title>
            {KINDS.map(([k, , fill]) => {
              const y0 = y(acc), y1 = y(acc + d.tokens[k]);
              acc += d.tokens[k];
              return <rect key={k} x={cx(i) - bw / 2} y={y1} width={bw} height={Math.max(0, y0 - y1)} fill={fill} />;
            })}
            <text x={cx(i)} y={H - 10} textAnchor="middle" fill="var(--muted-fg)">{Number(d.day.slice(8))}</text>
          </g>
        );
      })}
      {hits.length > 1 && <polyline points={hits.join(' ')} fill="none" stroke="var(--foreground)" strokeWidth="1.75" strokeLinejoin="round" />}
    </svg>
  );
}

const SEG = 'h-7 px-2.5 text-[12.5px] font-medium';
function Seg({ value, options, onChange, label }) {
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex overflow-hidden rounded-md border border-border">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`${SEG} ${value === v ? 'bg-muted text-foreground' : 'bg-background text-muted-fg hover:text-foreground'}`}>{text}</button>
      ))}
    </span>
  );
}

// Usage's tokens by day for a window and a repo (or all), with the window's totals above the bars.
export function TokensCard({ read, days, setDays, repo, setRepo, repos }) {
  const tk = read?.tokens;
  const t = tk?.total;
  const shown = repo ? (repos.find((r) => r.slug === repo)?.name ?? repo) : 'all repos';
  return (
    <section aria-labelledby="tokens-by-day" className="rounded-lg border border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 id="tokens-by-day" className="text-[13px] font-semibold">Tokens by day</h2>
        <span className="text-[12.5px] text-muted-fg">{`· last ${days} days · ${shown}`}</span>
        <span className="ml-auto flex items-center gap-2">
          <label className="sr-only" htmlFor="tokens-repo">Repo</label>
          <select id="tokens-repo" value={repo ?? ''} onChange={(e) => setRepo(e.target.value || null)} className="h-7 rounded-md border border-border bg-background px-2 text-[12.5px]">
            <option value="">All repos</option>
            {repos.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
          </select>
          <Seg label="Window" value={days} onChange={setDays} options={[[7, '7 days'], [14, '14 days']]} />
        </span>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3 text-[13px]">
        {!read ? <div aria-busy="true" aria-label="Loading" className="h-[230px] animate-pulse rounded-md bg-muted" />
          : !tk ? <p role="alert" className="m-0 rounded-md border border-fail-bd bg-fail-bg px-3 py-2">{read.error ?? UNREADABLE}</p>
            : tk.empty ? <p data-tokens-state="empty" className="m-0 py-6 text-center text-muted-fg">{NO_HISTORY}</p>
              : (
                <>
                  <p className="m-0" data-tokens-total="">
                    {`Tokens ${mtok(t.total)} · Notional ${money(t.usd)} · ${plural(t.rounds, 'round')}`}
                    {t.unknown > 0 && <span className="text-muted-fg">{` · ${t.unknown} unknown, not counted`}</span>}
                  </p>
                  {t.rounds ? <Chart days={tk.by_day} /> : <p className="m-0 py-6 text-center text-muted-fg">{`No worker finished in ${shown} in the last ${days} days.`}</p>}
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-fg">
                    {KINDS.map(([k, label, fill]) => <span key={k} className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="block size-2.5 rounded-xs" style={{ background: fill }} />{label}</span>)}
                    <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="block h-0.5 w-3.5 bg-foreground" />cache hit % (right axis)</span>
                  </div>
                </>
              )}
      </div>
    </section>
  );
}

// The window's tickets by tokens, highest first; one with an unrecorded run reads unknown. A key opens
// its ticket page only where the server found it in a batch (`open`), so an archived one never 404s.
export function TopTickets({ read, repos, open }) {
  const top = read?.tokens?.top;
  if (!top || read.tokens.empty) return null;
  const repoOf = (slug) => repos.find((r) => r.slug === slug) ?? null;
  return (
    <section aria-labelledby="top-tickets" className="rounded-lg border border-border">
      <h2 id="top-tickets" className="border-b border-border px-4 py-2.5 text-[13px] font-semibold">Top tickets by tokens</h2>
      {!top.length ? <p className="m-0 px-4 py-3 text-[13px] text-muted-fg">No ticket in this window.</p> : (
        <table className="w-full text-[12.5px]">
          <tbody>
            {top.map((x) => (
              <tr key={`${x.repo} ${x.ticket}`} data-top={x.ticket} className="h-8 border-t border-border first:border-t-0">
                <td className="px-4">
                  <TicketLink ticket={x.ticket} browse={repoOf(x.repo)?.jira_browse} open={x.open && repoOf(x.repo) && open ? () => open(repoOf(x.repo).name, x.ticket) : null} />
                </td>
                <td className="px-2 text-right tabular-nums">{x.total == null ? <Unknown /> : mtok(x.total)}</td>
                <td className="px-2 text-right tabular-nums">{x.usd == null ? <Unknown muted /> : money(x.usd)}</td>
                <td className="px-4 text-muted-fg">{plural(x.rounds, 'round')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// The Bills tab: this month's charges as desk-q's Costs screen has them, and which supplier's figures
// are old. Try again on the stale alert is the cost follow-up's, so it is not drawn.
export function BillsTab({ read }) {
  if (!read) return <div aria-busy="true" aria-label="Loading" className="m-5 h-40 animate-pulse rounded-md bg-muted" />;
  const b = read.infra;
  if (!b) return <p role="alert" className="m-5 rounded-md border border-fail-bd bg-fail-bg px-3 py-2.5 text-[13px]">{read.error ?? UNREADABLE}</p>;
  if (b.state !== 'ok') return <p className="p-5 text-[13px] text-muted-fg" data-bills-state={b.state}>{b.text}</p>;
  const cut = b.header.indexOf(' in ');
  return (
    <div className="flex max-w-[900px] flex-col gap-3 p-5">
      <h2 className="m-0 flex flex-wrap items-baseline gap-x-1 text-[13px] font-normal text-muted-fg" data-bills-header="">
        <span className="text-[22px] font-semibold tracking-tight text-foreground tabular-nums">{b.header.slice(0, cut)}</span>{b.header.slice(cut)}
      </h2>
      {b.stale.map((s) => (
        <div key={s.supplier} role="status" data-stale={s.supplier} className="flex items-start gap-2 rounded-md border border-needs-bd bg-needs-bg px-3 py-2.5 text-[13px]">
          <span className="mt-px text-needs"><Icon name="triangle-alert" size={14} /></span><span>{s.text}</span>
        </div>
      ))}
      <div className="overflow-hidden rounded-lg border border-border">
        <table className="w-full text-[13px]">
          <thead className="bg-subtle text-left text-xs text-muted-fg">
            <tr className="h-9"><th className="w-[200px] px-3 font-medium">Repo</th><th className="w-[120px] px-3 text-right font-medium">Charged</th><th className="px-3 font-medium">Notes</th></tr>
          </thead>
          <tbody>
            {b.rows.map((r) => (
              <tr key={r.name} data-bill={r.name} className="h-9 border-t border-border">
                <td className="px-3">{r.name}</td>
                <td className={`px-3 text-right tabular-nums ${r.total == null ? 'text-muted-fg' : ''}`}>{r.total == null ? '–' : usd(r.total)}</td>
                <td className={`px-3 ${r.stale ? 'text-needs' : 'text-muted-fg'}`}>{r.note ?? ''}</td>
              </tr>
            ))}
            <tr className="h-9 border-t border-border font-semibold" data-bill="total">
              <td className="px-3">total</td><td className="px-3 text-right tabular-nums">{usd(b.total)}</td>
              <td className="px-3 font-normal text-muted-fg">{b.total_note ?? ''}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
// As desk-q's Costs screen writes a charge: $1,234.56.
const usd = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
