// What work cost, from the server's token log and cost cache reads (desk-ui.mjs): a ticket's Cost tab
// (screen-spec §6.7), the Usage tab's tokens by day and top tickets (§11.1) and the Bills tab (§11.2).
// The figures are token-log.mjs's and desk-q-model.mjs billsJson's; this file only words and draws them.
import { useRef, useState } from 'react';
import { Afresh, BoardTable, CELL, GUTTER, ROW, Summary } from './boards.jsx';
import { Field, Hold, PaneHead, ResourceStamp, Unanswered } from './loading.jsx';
import { useRead } from './fetch-json.js';
import { TicketLink } from './frame.jsx';
import { Icon } from './icons.jsx';
import { postJson } from './subscription-writes.jsx';
import { clock, WriteButton } from './system.jsx';
import { level } from './usage-figures.js';

export const UNKNOWN_TIP = "This run ended without a result line, so its cost wasn't recorded.";
export const UNPRICED_TIP = "This Codex run's cost isn't known.";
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

// What is left of the unknown rounds in a total: what the Codex ones that left a patch cost.
const exceptCost = (n) => (n ? ` except the cost of ${plural(n, 'Codex round')}` : '');

const Unknown = ({ muted = false, tip = UNKNOWN_TIP }) => (
  <span title={tip} data-unknown="" className={`cursor-help underline decoration-dotted underline-offset-3 ${muted ? 'text-muted-fg' : ''}`}>unknown</span>
);
// A total, or with no value a dash (held while pending): an unanswered read's error goes once under the row.
const Stat = ({ label, children, pending = false, missing = false }) => (
  <div className="flex w-32 shrink-0 flex-col"><span className="text-xs text-muted-fg">{label}</span><span className="text-2xl font-semibold tracking-tight tabular-nums"><Field value={pending || missing ? null : children} pending={pending} width="100%" /></span></div>
);

// The ticket's Cost tab: its rounds' totals, then one row per round, an unrecorded one unknown.
export function CostTab(props) {
  return <div className="flex min-h-full flex-col">
    <PaneHead title="Cost"><ResourceStamp url={`${props.base}/cost`} /></PaneHead>
    <CostBody {...props} />
  </div>;
}

function CostBody({ ticket, get, base }) {
  const [read, refresh] = useRead(get, `${base}/cost`, (m) => ({ error: m === null ? `The server didn't answer, so ${ticket}'s cost can't be read.` : m || `${ticket}'s cost can't be read.` }), [ticket]);
  if (!read || read.error) return <div className="flex max-w-[860px] flex-col gap-3.5 p-5">
    <div className="flex gap-7">{['Tokens', 'Notional', 'Wall'].map((label) => <Stat key={label} label={label} pending={!read} missing={!!read} />)}</div>
    {read && <Unanswered error={read.error} retry={refresh} />}
  </div>;
  if (!read.rounds.length) {
    return <div className="p-5"><p data-cost-state="none" className="m-0 text-sm text-muted-fg">No rounds recorded yet. A round's cost is recorded when its worker finishes.</p></div>;
  }
  const t = read.total;
  const { unpriced = 0, usd_only = 0 } = t;
  const known = t.rounds - t.unknown;
  const priced = known - unpriced + usd_only;
  const line = `Tokens ${known ? `${mtok(t.total)} (${kindsLine(t.tokens)})` : 'unknown'} · Notional ${priced ? money(t.usd) : 'unknown'} · Wall ${known ? wall(t.ms) : 'unknown'}`;
  return (
    <div className="flex max-w-[860px] min-w-0 flex-col gap-3.5 p-5">
      <div role="group" aria-label={line} data-cost-totals={line} className="flex gap-7">
        <Stat label="Tokens">{known ? mtok(t.total) : <Unknown />}</Stat>
        <Stat label="Notional">{priced ? money(t.usd) : <Unknown tip={unpriced ? UNPRICED_TIP : UNKNOWN_TIP} />}</Stat>
        <Stat label="Wall">{known ? wall(t.ms) : <Unknown />}</Stat>
      </div>
      {known > 0 && <p className="m-0 text-[12.5px] text-muted-fg">{kindsLine(t.tokens)}</p>}
      {t.unknown > 0 && (known > 0 || usd_only > 0) && <p className="m-0 text-[12.5px] text-muted-fg">{`${plural(t.unknown, 'round')} of ${t.rounds} ended without a result line, so the totals leave ${t.unknown === 1 ? 'it' : 'them'} out${exceptCost(usd_only)}.`}</p>}
      {unpriced > 0 && priced > 0 && <p className="m-0 text-[12.5px] text-muted-fg">{`${plural(unpriced, 'Codex round')} of ${t.rounds} ${unpriced === 1 ? 'has' : 'have'} no known cost, so Notional leaves ${unpriced === 1 ? 'it' : 'them'} out.`}</p>}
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
                <td className="px-3 text-right tabular-nums">{r.usd == null ? <Unknown muted tip={r.tokens ? UNPRICED_TIP : UNKNOWN_TIP} /> : money(r.usd)}</td>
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

// The costs read Usage & costs draws from: [read, refresh, kept] for `days` and one repo's slug or all;
// another range or repo keeps the last figures (kept) until its own answer.
export const useCosts = (get, days, repo) => useRead(get, `/api/costs?days=${days}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`,
  (m) => ({ error: m === null ? "The server didn't answer, so costs can't be read." : m || UNREADABLE }), [], { keep: true });

// Every caller's tokens for `days` (desk-ui.mjs GET /api/costs/callers), none while `on` is false.
export const useCallers = (get, days, on) => useRead(get, on ? `/api/costs/callers?days=${days}` : null,
  (m) => ({ error: m === null ? "The server didn't answer, so the callers can't be read." : m || "The callers can't be read." }), [], { keep: true });

// The tokens chart's stacks for each split: [key, label, fill], and a day's tokens for one key.
const CALLER_SERIES = [['worker', 'worker', 'var(--c4)'], ['triage', 'triage', 'var(--c1)'], ['decider', 'decider', 'var(--muted-fg)'],
  ['probe', 'probe', 'var(--border)'], ['interactive', 'interactive', 'var(--c2)'], ['subagent', 'subagent', 'var(--c3)'], ['other', 'other', 'var(--muted)']];
const MODEL_FILL = { opus: 'var(--c4)', sonnet: 'var(--c3)', haiku: 'var(--c2)', other: 'var(--c1)' };
const KIND_PART = (d, k) => d.tokens[k];
const CALLER_PART = (d, k) => d.callers[k] ?? 0;
const MODEL_PART = (d, k) => d.models?.[k] ?? 0;
// The model groups the window's days hold, opus, sonnet, haiku and other first.
function modelSeries(days) {
  const seen = new Set(days.flatMap((d) => Object.keys(d.models ?? {})));
  const order = Object.keys(MODEL_FILL);
  return [...seen].sort((a, b) => ((order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)) || a.localeCompare(b))
    .map((m) => [m, m, MODEL_FILL[m] ?? 'var(--muted-fg)']);
}

// The chart's own width and height, which its hold keeps the proportions of.
const CHART_W = 636, CHART_H = 230;
// Stacked bars by day in `series` (the four token kinds unless given), with cache hit % as a line on the right axis.
function Chart({ days, series = KINDS, part = KIND_PART }) {
  const W = CHART_W, H = CHART_H, L = 44, R = 40, T = 12, B = 28;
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
            {series.map(([k, , fill]) => {
              const y0 = y(acc), y1 = y(acc + part(d, k));
              acc += part(d, k);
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

const Skeleton = ({ h }) => <Hold className={`block w-full ${h}`} />;
// The tokens card's body always has the same three parts, so the cards under it stay put: the total's line,
// the chart at its proportions and the legend's line. ChartHold is them while its read is out, NoChart a
// message in the chart's place, and BlankChart that message with no total or legend to show.
const PLOT = { aspectRatio: `${CHART_W} / ${CHART_H}` };
const ChartHold = () => <><Hold className="h-[1lh] w-64" /><Hold className="w-full" style={PLOT} /><Hold className="h-4 w-80" /></>;
const NoChart = ({ children }) => <div data-no-chart="" style={PLOT} className="flex w-full items-center justify-center text-center text-muted-fg">{children}</div>;
const BlankChart = ({ children }) => <><div className="h-[1lh]" /><NoChart>{children}</NoChart><div className="h-4" /></>;
// A card's part with nothing to show: a dash and the inline error line, with Try again where a read could help.
const Failed = ({ children, retry }) => <Unanswered error={children} retry={retry} />;
function Legend({ series }) {
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-fg" data-legend="">
      {series.map(([k, label, fill]) => <span key={k} className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="block size-2.5 rounded-xs" style={{ background: fill }} />{label}</span>)}
      <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="block h-0.5 w-3.5 bg-foreground" />cache hit % (right axis)</span>
    </div>
  );
}

// Usage's tokens by day for a window, split by `view`: the token kinds for a repo (or all), every
// caller from the session transcripts (`callers`, all repos), or the model each worker round ran on.
// `days` and `repo` are the choice the controls show; `drawn` ({ days, repo }) and `callersDays` the range
// and repo the figures on screen were read for, which differ while a new choice's read is out.
export function TokensCard({ read, callers, days, setDays, repo, setRepo, repos, view = 'repo', setView = () => {}, drawn = { days, repo }, callersDays = days, retry, retryCallers }) {
  const tk = read?.tokens;
  const t = tk?.total;
  const byCaller = view === 'caller';
  const shown = drawn.repo && !byCaller ? (repos.find((r) => r.slug === drawn.repo)?.name ?? drawn.repo) : 'all repos';
  const shownDays = byCaller ? callersDays : drawn.days;
  let body;
  if (byCaller) {
    const series = CALLER_SERIES.filter(([k]) => k !== 'other' || callers?.callers?.some((c) => c.caller === 'other'));
    body = !callers ? <ChartHold />
      : !callers.by_day ? <BlankChart><Failed retry={retryCallers}>{callers.error ?? "The callers can't be read."}</Failed></BlankChart>
        : (
          <>
            <p className="m-0" data-tokens-total="">{`Tokens ${mtok(callers.total)} · every caller, from the session transcripts`}</p>
            {callers.total ? <Chart days={callers.by_day} series={series} part={CALLER_PART} /> : <NoChart>{`No session in the last ${callersDays} days.`}</NoChart>}
            <Legend series={series} />
          </>
        );
  } else {
    const series = view === 'model' && tk && !tk.empty ? modelSeries(tk.by_day) : KINDS;
    const unknown = t?.unknown > 0 ? ` · ${t.unknown} unknown, not counted${exceptCost(t.usd_only)}` : '';
    const unpriced = t?.unpriced > 0 ? ` · ${plural(t.unpriced, 'Codex round')} with no known cost` : '';
    const total = t && `Tokens ${mtok(t.total)} · Notional ${money(t.usd)} · ${plural(t.rounds, 'round')}`;
    body = !read ? <ChartHold />
      : !tk ? <BlankChart><Failed retry={retry}>{read.error ?? UNREADABLE}</Failed></BlankChart>
        : tk.empty ? <BlankChart><p data-tokens-state="empty" className="m-0">{NO_HISTORY}</p></BlankChart>
          : (
            <>
              {/* One line, as its hold is, cut in a narrow window (its title has the rest). */}
              <p key={`${t.total} ${t.usd} ${t.rounds}`} className="m-0 truncate" title={`${total}${unknown}${unpriced}`} data-tokens-total="">
                {total}
                {unknown && <span className="text-muted-fg">{unknown}</span>}
                {unpriced && <span className="text-muted-fg">{unpriced}</span>}
              </p>
              {t.rounds ? <Chart days={tk.by_day} series={series} part={view === 'model' ? MODEL_PART : KIND_PART} />
                : <NoChart>{`No worker finished in ${shown} in the last ${drawn.days} days.`}</NoChart>}
              <Legend series={series} />
            </>
          );
  }
  return (
    <section aria-labelledby="tokens-by-day" className="min-w-0 rounded-lg border border-border">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <h2 id="tokens-by-day" className="text-[13px] font-semibold">Tokens by day</h2>
        <span className="text-[12.5px] text-muted-fg">{`· last ${shownDays} days · ${shown}`}</span>
        <span className="ml-auto flex items-center gap-2">
          {!byCaller && (
            <>
              <label className="sr-only" htmlFor="tokens-repo">Repo</label>
              <select id="tokens-repo" value={repo ?? ''} onChange={(e) => setRepo(e.target.value || null)} className="h-7 rounded-md border border-border bg-background px-2 text-[12.5px]">
                <option value="">All repos</option>
                {repos.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
              </select>
            </>
          )}
          <Seg label="Split by" value={view} onChange={setView} options={[['repo', 'Repo'], ['caller', 'Caller'], ['model', 'Model']]} />
          <Seg label="Window" value={days} onChange={setDays} options={[[7, '7 days'], [14, '14 days']]} />
        </span>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3 text-[13px]">{body}</div>
    </section>
  );
}

// A card of table rows, 2rem each, keeps the height of the most rows the server lists, read or not and
// however few it lists, so the cards under it stay put. RowsHold is its body while unread, less its padding.
const rowsTall = (rows) => ({ minHeight: `${rows * 2}rem` });
const RowsHold = ({ rows }) => <Hold className="block w-full" style={{ height: `${rows * 2 - 2}rem` }} />;

// The window's tokens by caller, every repo's, with each caller's cache hit and share of the total.
export function ByCaller({ read, days, retry }) {
  return (
    <section aria-labelledby="by-caller" className="rounded-lg border border-border">
      <div className="flex items-baseline gap-2 border-b border-border px-4 py-2.5">
        <h2 id="by-caller" className="text-[13px] font-semibold">By caller</h2>
        <span className="text-[12.5px] text-muted-fg">{`· last ${days} days · all repos`}</span>
      </div>
      <div data-caller-body="" style={rowsTall(CALLER_SERIES.length)}>
      {!read ? <div className="p-4"><RowsHold rows={CALLER_SERIES.length} /></div>
        : !read.callers ? <div className="p-4"><Failed retry={retry}>{read.error ?? "The callers can't be read."}</Failed></div>
          : (
            // Fixed columns, and a row or figure drawn afresh once its rank or value changes, as Top tickets' are.
            <table className="w-full table-fixed text-[12.5px]">
              <colgroup><col className="w-24" /><col className="w-[4.5rem]" /><col /><col className="w-20" /></colgroup>
              <thead className="sr-only"><tr><th>Caller</th><th>Tokens</th><th>Share</th><th>Cache hit</th></tr></thead>
              <tbody>
                {read.callers.map((c, i) => (
                  <tr key={`${i} ${c.caller}`} data-caller={c.caller} className="h-8 border-t border-border first:border-t-0">
                    <td className="pl-4">{c.caller}</td>
                    <td key={`total ${c.total}`} className="px-2 text-right tabular-nums">{mtok(c.total)}</td>
                    <td className="px-2">
                      <span className="flex items-center gap-2">
                        <span role="meter" aria-label={`${c.caller} share`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={c.share ?? 0}
                          className="relative block h-1.5 grow overflow-hidden rounded-full bg-muted">
                          <span className="absolute inset-y-0 left-0 rounded-full bg-run" style={{ width: `${c.share ?? 0}%` }} />
                        </span>
                        <span key={c.share} className="w-9 text-right tabular-nums">{c.share == null ? '—' : `${c.share}%`}</span>
                      </span>
                    </td>
                    <td key={`hit ${c.hit}`} className="pr-4 text-right text-muted-fg tabular-nums whitespace-nowrap">{`hit ${pct(c.hit)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>
    </section>
  );
}

const BUDGET_FILL = { done: 'bg-done', needs: 'bg-needs-solid', fail: 'bg-fail' };
const BUDGET_TEXT = { done: '', needs: 'text-needs', fail: 'text-fail' };
const dollarsOf = (n) => (Number.isInteger(n) ? `$${n}` : money(n));
// Each repo's batch budget and how much of it its current batch has used, toned as the usage meters
// are. A budget changes only through /desk-setup, so a repo with none says where to add one. `read` is
// the costs read, whose `budgets` is null where the server couldn't read desk's state.
// Until the costs are read, a row's place is held for each of the `held` repos the snapshot names.
// Every row is at least as tall as one with a meter (its line, the gap and the meter), as its hold is. It
// is a style, not a class: theme.css's own min-height on a hold wins over a class's.
const BUDGET_ROW = { minHeight: 'calc(1lh + 0.625rem)' };
// The body, padding included, as tall as `held` rows, and never shorter than a failed read's message on three
// lines, so neither an answer nor a failure moves what is under it.
const budgetsTall = (held) => ({ minHeight: `max(5.5rem, calc(${held} * (1lh + 1.375rem) + 0.75rem))` });
export function Budgets({ read, retry, held = 0 }) {
  const rows = read?.budgets;
  return (
    <section aria-labelledby="budgets" className="rounded-lg border border-border">
      <h2 id="budgets" className="border-b border-border px-4 py-2.5 text-[13px] font-semibold">Budgets</h2>
      <div data-budgets-body="" style={budgetsTall(held)} className="flex flex-col gap-3 px-4 py-3 text-[12.5px]">
        {!read ? (held ? Array.from({ length: held }, (_, i) => <Hold key={i} className="w-full" style={BUDGET_ROW} />) : <Skeleton h="h-16" />)
          : rows === undefined ? <Failed retry={retry}>{read.error ?? UNREADABLE}</Failed>
          : rows === null ? <Failed>desk's state can't be read, so the budgets can't be shown. See the server log.</Failed>
            : !rows.length ? <p className="m-0 text-muted-fg">No repo is set up on this computer yet.</p>
              : rows.map((b) => {
                // One line each, cut where it is longer (its title has the rest), as tall as its hold.
                if (b.error) return <p key={b.slug} data-budget={b.name} title={`its budget can't be read: ${b.error}`} className="m-0 truncate" style={BUDGET_ROW}><span className="font-medium">{b.name}</span><span className="text-fail">{` · its budget can't be read: ${b.error}`}</span></p>;
                if (b.budget_usd == null) return <p key={b.slug} data-budget={b.name} title={`${b.name} · No budget set. Add one with /desk-setup.`} className="m-0 truncate" style={BUDGET_ROW}><span className="font-medium">{b.name}</span><span className="text-muted-fg"> · No budget set. Add one with /desk-setup.</span></p>;
                const tone = level(b.used, false).tone;
                return (
                  <div key={b.slug} data-budget={b.name} className="flex flex-col gap-1">
                    {/* Drawn afresh with new figures: where the name is cut, their width says where it ends. */}
                    <span key={`${b.budget_usd} ${b.used}`} data-budget-line="" className="flex items-baseline whitespace-pre">
                      <span className="min-w-0 truncate" title={b.name}>{b.name}</span><span className="shrink-0">{` · per batch ${dollarsOf(b.budget_usd)} · `}<span className={BUDGET_TEXT[tone]}>{`used ${b.used}%`}</span></span>
                    </span>
                    <span role="meter" aria-label={`${b.name} budget used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, b.used)}
                      className="relative block h-1.5 overflow-hidden rounded-full bg-muted">
                      <span className={`absolute inset-y-0 left-0 rounded-full ${BUDGET_FILL[tone]}`} style={{ width: `${Math.min(100, b.used)}%` }} />
                    </span>
                  </div>
                );
              })}
      </div>
    </section>
  );
}

// The window's tickets by tokens, highest first; one with an unrecorded run reads unknown. A key opens
// its ticket page only where the server found it in a batch (`open`), so an archived one never 404s.
// The server lists at most TOP_ROWS, and with none, or no answer, the card stays and says so.
const TOP_ROWS = 10;
export function TopTickets({ read, repos, open, retry }) {
  const top = read?.tokens?.top;
  const repoOf = (slug) => repos.find((r) => r.slug === slug) ?? null;
  return (
    <section aria-labelledby="top-tickets" className="rounded-lg border border-border">
      <h2 id="top-tickets" className="border-b border-border px-4 py-2.5 text-[13px] font-semibold">Top tickets by tokens</h2>
      <div data-top-body="" style={rowsTall(TOP_ROWS)}>
      {!read ? <div className="p-4" data-top-held=""><RowsHold rows={TOP_ROWS} /></div>
        : !top ? <div className="p-4"><Failed retry={retry}>{read.error ?? UNREADABLE}</Failed></div>
        : !top.length ? <p className="m-0 px-4 py-3 text-[13px] text-muted-fg">No ticket in this window.</p> : (
        // Fixed columns, and a row or figure drawn afresh once its rank or value changes, so newer figures
        // over a saved copy move none of the rows that stay.
        <table className="w-full table-fixed text-[12.5px]">
          <colgroup><col /><col className="w-[4.5rem]" /><col className="w-20" /><col className="w-[5.75rem]" /></colgroup>
          <tbody>
            {top.map((x, i) => (
              <tr key={`${i} ${x.repo} ${x.ticket}`} data-top={x.ticket} className="h-8 border-t border-border first:border-t-0">
                <td className="pl-4">
                  <TicketLink ticket={x.ticket} browse={repoOf(x.repo)?.jira_browse} open={x.open && repoOf(x.repo) && open ? () => open(repoOf(x.repo).name, x.ticket) : null} />
                </td>
                <td key={`total ${x.total}`} className="px-2 text-right tabular-nums">{x.total == null ? <Unknown /> : mtok(x.total)}</td>
                <td key={`usd ${x.usd}`} className="px-2 text-right tabular-nums">{x.usd == null ? <Unknown muted tip={x.total == null ? UNKNOWN_TIP : UNPRICED_TIP} /> : money(x.usd)}</td>
                <td className="pr-4 pl-2 whitespace-nowrap text-muted-fg">{plural(x.rounds, 'round')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </div>
    </section>
  );
}

// Try again on a stale supplier: [tries, tryAgain]. tryAgain(supplier) runs cost-cache's refresh for it
// (desk-ui.mjs POST /api/costs/refresh), then reads the costs again with `refresh`; tries[supplier] is
// { phase: 'busy' | 'done' | 'failed', at, result, message }, busy until the costs read after it lands.
function useTryAgain(get, refresh, read) {
  const [tries, setTries] = useState({});
  const shown = useRef(read);
  shown.current = read;
  const tryAgain = async (supplier) => {
    setTries((t) => ({ ...t, [supplier]: { phase: 'busy' } }));
    const r = await postJson(get, '/api/costs/refresh', { supplier });
    setTries((t) => ({ ...t, [supplier]: { phase: r.phase === 'done' ? 'done' : 'failed', at: r.body?.at ?? null, result: r.body?.result ?? null, message: r.message, before: shown.current } }));
    refresh();
  };
  // A try whose costs read has not come back yet is still running.
  const now = Object.fromEntries(Object.entries(tries).map(([s, t]) => [s, t.before === read ? { ...t, phase: 'busy' } : t]));
  return [now, tryAgain];
}

// What a Try again that read nothing new says: cost-cache's reason where it read nothing, else that the
// supplier still didn't answer (and why, where cost-cache says), so the last good figures stand. With
// no try on this screen, `tried` is the stale alert's last failed reading.
const NO_ANSWER = "didn't answer: ";
function triedLine(tried, label) {
  const at = tried.at ? `Tried again at ${clock(tried.at)}. ` : '';
  if (tried.phase === 'failed') return `${at}Desk couldn't run the reading: ${tried.message}`;
  const why = tried.result?.startsWith(NO_ANSWER) ? ` (${tried.result.slice(NO_ANSWER.length)})` : '';
  if (tried.result && tried.result !== 'read' && !why) return `${at}Nothing was read: ${tried.result}.`;
  return `${at}${label} still didn't answer${why}, so the figures below are the last good ones.`;
}

// A bill nobody has read: never $0.00, and never a share worked out without it.
const UnknownBill = () => <span data-unknown="" className="text-muted-fg">Unknown</span>;
// A sum with a bill of it unread says what is known so far, and with nothing known it is unknown.
const charge = (total, unread, sofar = '') => (total == null || (unread && total === 0) ? <UnknownBill /> : `${usd(total)}${unread ? sofar : ''}`);
const BILL_COLS = [{ name: 'Cost centre', w: 24 }, { name: 'Share', w: 12 }, { name: 'Charged', w: 18 }, { name: 'Notes', w: 46 }];

// The Bills tab (approved board v3 `usage/bills`): this month's charges as desk-q's Costs screen has them, in the
// currency they are billed in, which supplier's figures are old with Try again on each, and the rows charged
// $0.00 folded into one that lists them when pressed.
export function BillsTab({ read, get = null, refresh = () => {} }) {
  const [tries, tryAgain] = useTryAgain(get, refresh, read);
  const [zeros, setZeros] = useState(false);
  const alone = `flex flex-col gap-4 py-4.5 ${GUTTER}`;
  if (!read) return <div className={alone}><Hold className="h-40 w-full" /></div>;
  const b = read.infra;
  if (!b) return <div className={alone}><Unanswered error={read.error ?? UNREADABLE} retry={refresh} /></div>;
  if (b.state !== 'ok') {
    return (
      <div className={alone} data-bills-state={b.state}>
        <h2 className="m-0 text-[17px] font-semibold tracking-tight">Bills</h2>
        {b.state === 'unread' && <Summary items={[{ id: 'total', label: 'Charged', value: <UnknownBill /> }]} data-bills-summary="" />}
        <p className="m-0 text-[13px] text-muted-fg">{b.text}</p>
      </div>
    );
  }
  const labelOf = (s) => b.suppliers?.find((x) => x.supplier === s)?.label ?? s;
  const staleNow = new Set(b.stale.map((s) => s.supplier));
  // A try whose supplier is no longer stale: its new figures where it read, else why it did not.
  const settled = Object.entries(tries).filter(([s, t]) => t.phase !== 'busy' && !staleNow.has(s));
  const zero = b.rows.filter((r) => r.total === 0 && !r.unread && r.name !== 'shared');
  const rows = zeros ? b.rows : b.rows.filter((r) => !zero.includes(r));
  // A share is of the whole month's charge, so with one bill unread no share can be told, and the total is a floor.
  // A row on a free plan, or whose bill was read and charged it nothing of its own, has no share and hides none.
  const bare = (r) => r.free || r.uncharged;
  const unread = b.rows.filter((r) => r.unread || (r.total == null && !bare(r))).length;
  const share = (r) => (bare(r) ? '–' : unread || r.total == null ? <UnknownBill /> : b.total > 0 ? `${Math.round((r.total / b.total) * 100)}%` : '0%');
  const figures = [{ id: 'total', label: unread ? 'Charged so far' : 'Charged', sub: unread ? `${plural(unread, 'bill')} not read` : null, value: charge(b.total, unread) },
    ...(b.suppliers ?? []).map((s) => ({ id: s.supplier, label: s.label, sub: s.unread && s.total ? 'So far' : null, value: charge(s.total, s.unread) }))];
  // The words that say how tall each part is: when a newer read changes one, all of it is drawn afresh.
  const words = JSON.stringify([figures.map((f) => [f.label, f.sub]), b.stale, b.rows.map((r) => r.note), b.total_note, zero.length]);
  return (
    <div className={`py-4.5 ${GUTTER}`}><Afresh by={words} className="flex flex-col gap-4">
      <h2 className="m-0 text-[17px] font-semibold tracking-tight" data-bills-header="">{`Bills${b.month ? ` · ${b.month}` : ''}`}</h2>
      {/* Drawn afresh with new figures, so none is seen to move. */}
      <Summary key={b.header} items={figures} data-bills-summary="" />
      {settled.map(([s, t]) => (t.phase === 'done' && t.result === 'read' && t.at ? (
        <p key={s} role="status" data-refreshed={s} className="m-0 inline-flex items-center gap-1.5 text-[12.5px] text-muted-fg">
          <span className="text-done"><Icon name="circle-check" size={13} /></span>{`${labelOf(s)} read at ${clock(t.at)}. The figures below are its new ones.`}
        </p>
      ) : (
        <p key={s} role="status" data-tried={s} className="m-0 text-[12.5px] text-muted-fg">{triedLine(t, labelOf(s))}</p>
      )))}
      {b.stale.map((s) => {
        const busy = tries[s.supplier]?.phase === 'busy';
        const t = tries[s.supplier] ?? (s.tried_at ? { phase: 'done', at: s.tried_at } : null);
        return (
          <div key={s.supplier} role="status" data-stale={s.supplier} className="flex items-start gap-2 rounded-md border border-needs-bd bg-needs-bg px-3 py-2.5 text-[13px]">
            <span className="mt-px text-needs"><Icon name="triangle-alert" size={14} /></span>
            <span className="flex grow flex-col gap-0.5">
              <span>{s.text}</span>
              {t && !busy && <span className="text-[12.5px] text-muted-fg" data-tried={s.supplier}>{triedLine(t, labelOf(s.supplier))}</span>}
            </span>
            {get && (
              <WriteButton variant="outline" disabled={busy} aria-busy={busy || undefined} onClick={() => tryAgain(s.supplier)} className="gap-1.5">
                {busy && <Hold className="size-3" />}Try again
              </WriteButton>
            )}
          </div>
        );
      })}
      <BoardTable label="Bills by cost centre" cols={BILL_COLS}>
        <tbody>
          {/* By charge, highest first: a row whose place changes is drawn afresh there. */}
          {rows.map((r, i) => (
            <tr key={`${i} ${r.name}`} data-bill={r.name} className={ROW}>
              <td className={`${CELL} truncate`} title={r.name}>{r.name}</td>
              <td key={`share ${b.total} ${r.total}`} className={`${CELL} tabular-nums`}>{share(r)}</td>
              <td key={`charged ${r.total}`} className={`${CELL} tabular-nums`}>{r.free ? 'Free plan' : r.uncharged ? '–' : charge(r.total, r.unread, ' so far')}</td>
              <td className={`${CELL} ${r.stale ? 'text-needs' : 'text-muted-fg'}`}>{r.note ?? ''}</td>
            </tr>
          ))}
          <tr className={`${ROW} font-semibold`} data-bill="total">
            <td className={CELL}>{unread ? 'Total so far' : 'Total'}</td><td className={CELL} /><td key={b.total} className={`${CELL} tabular-nums`}>{charge(b.total, unread)}</td>
            <td className={`${CELL} font-normal text-muted-fg`}>{b.total_note ?? ''}</td>
          </tr>
        </tbody>
      </BoardTable>
      {zero.length > 0 && (
        <button type="button" aria-expanded={zeros} onClick={() => setZeros((z) => !z)} data-zeros="" data-place="zeros"
          className="inline-flex items-center gap-1 self-start text-[12.5px] text-muted-fg hover:text-foreground">
          <Icon name={zeros ? 'chevron-down' : 'chevron-right'} size={13} />
          {`${zeros ? 'Hide' : 'Show'} ${plural(zero.length, 'project')} at $0.00`}
        </button>
      )}
    </Afresh></div>
  );
}
// As desk-q's Costs screen writes a charge: $1,234.56.
const usd = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
