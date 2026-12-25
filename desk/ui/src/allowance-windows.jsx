// The allowance windows table (approved board v3 `usage/usage`): a row for each distinct limit, with what was
// last reported of it and what desk does about it. The Usage tab lists every allowance here, and a
// subscription's own page (account.jsx) its one. It only reads: the Subscriptions tab holds every control.
import { BoardTable, CELL, ROW, TextLink } from './boards.jsx';
import { byPool, creditOf, decisionOf, HARNESS, level, resetOf, tagOf, windowsOf } from './usage-figures.js';

export const WINDOW_COLS = [{ name: 'Account', w: 28 }, { name: 'Window', w: 16 }, { name: 'Reported', w: 26 }, { name: 'Decision', w: 30 }];

// What was read of a window: its share, then its reset. One nobody has read is unknown, never 0%.
function Reported({ w, now }) {
  if (!w) return <span data-reported="">Unknown</span>;
  return (
    <span key={`${w.pct} ${w.resets_at}`} data-reported="" className="tabular-nums">
      <b className={`font-semibold ${level(w.pct, false).tone === 'done' ? '' : 'text-needs'}`}>{`${w.pct}%`}</b>
      {w.resets_at != null && <span className="text-muted-fg">{` resets ${resetOf(w.resets_at, now)}`}</span>}
    </span>
  );
}
// The same of a Token Pass's credit `c` (usage-figures.js creditOf): the dollars left, then the day they reset.
function CreditReported({ c }) {
  return (
    <span key={`${c.left} ${c.day}`} data-reported="" data-credit="" className="tabular-nums" title={c.why ? `desk couldn't read the credit: ${c.why}` : undefined}>
      {c.left ? <b className={`font-semibold ${c.state === 'room' ? '' : 'text-needs'}`}>{c.left}</b> : 'Unknown'}
      {c.day && <span className="text-muted-fg">{` resets ${c.day}`}</span>}
    </span>
  );
}

// The rows of one allowance.`account(i)`, where given, is the first cell of its row `i`.
export function WindowRows({ s, now, account = null }) {
  const windows = windowsOf(s), credit = creditOf(s);
  const rows = windows.length ? windows : [{ k: 'none', label: 'Not reported', w: null }];
  return rows.map((x, i) => {
    const decision = s.restricted ? 'Belongs to another owner' : decisionOf(s, x, now);
    return (
      <tr key={x.k} className={ROW} data-window={`${s.n} ${x.k}`}>
        {account && <td className={`${CELL} truncate`}>{account(i)}</td>}
        <td className={CELL}>{s.restricted ? 'Not shown' : x.label}</td>
        <td className={`${CELL} truncate`}>{s.restricted ? 'Not shown' : credit && x.k === 'monthly' ? <CreditReported c={credit} /> : <Reported w={x.w} now={now} />}</td>
        <td className={`${CELL} truncate`} title={decision}><span key={decision} data-decision="">{decision}</span></td>
      </tr>
    );
  });
}

// Every allowance of `rows` (GET /api/subscriptions), each once: logins on one account are named together.
// `open(n)` opens a subscription's page.
export function AllowanceWindows({ rows, now, open }) {
  return (
    <BoardTable label="Allowance windows" cols={WINDOW_COLS}>
      <tbody>
        {byPool(rows).map(({ s, all }) => {
          const name = all.length > 1 ? `${all.map((x) => `#${x.n}`).join(', ')} ${s.plan_label}` : tagOf(s);
          const title = s.restricted ? 'Belongs to another owner' : [...new Set(all.map((x) => x.account ?? x.name))].join(', ');
          return <WindowRows key={s.n} s={s} now={now} account={(i) => (i ? <span title={title}>{name}</span>
            : <TextLink data-place={`window-${s.n}`} className="max-w-full truncate" title={title} onClick={() => open(s.n)}>{name}</TextLink>)} />;
        })}
        {!rows.length && <tr className={ROW}><td colSpan={4} className={`${CELL} text-muted-fg`}>{`No subscription is set up on this computer yet. Add a ${HARNESS.claude}, ${HARNESS.codex}, ${HARNESS['opencode-go']} or ${HARNESS['vercel-token-pass']} one on the Subscriptions tab.`}</td></tr>}
      </tbody>
    </BoardTable>
  );
}
