// One subscription's page (/usage/subscriptions/<n>), from GET /api/subscriptions/<n>: its allowance once, however
// many routes and logins draw on it, then those routes by name, and a Claude login's default, off and remove
// (subscription-writes.jsx). Another owner's is refused by the server, and the page says so and shows nothing of it.
import { useEffect, useRef } from 'react';
import { BoardTable, CELL, GUTTER, ROW, Tag, TextLink } from './boards.jsx';
import { useRead } from './fetch-json.js';
import { Hold, Unanswered } from './loading.jsx';
import { harnessName, nameAt } from './models-catalogue.js';
import { nameOf, workOf } from './subscriptions-tab.jsx';
import { CardActions } from './subscription-writes.jsx';
import { WindowRows, WINDOW_COLS } from './allowance-windows.jsx';
import { allowanceOf, HARNESS, tagOf } from './usage-figures.js';
import { listed, plural } from './words.js';

const LIST = '/usage/subscriptions';
const STATE = { ready: ['Ready', 'good'], held: ['Held', 'warn'], retired: ['Retired', 'neutral'], prohibited: ['Never used', 'neutral'] };
const ROUTE_COLS = [{ name: 'Model', w: 30 }, { name: 'Runs in', w: 18 }, { name: 'Invocation path', w: 36 }, { name: 'State', w: 16 }];
// Why there are no routes to list, by the Models snapshot's state.
const NO_ROUTES = {
  unreadable: 'Desk can’t read its model catalogue, so it can’t say which routes draw on this plan.',
  owner_unset: 'Desk doesn’t know whose models to show. Write the owner’s name in ~/.config/desk/models-owner.',
};
const noRoutes = (state) => NO_ROUTES[state] ?? 'The model catalogue lists no route on this plan yet.';

const failed = (message, code) => ({ why: message, code: message === null ? 'down' : code });

// What the page says where there is no subscription to show.
function Closed({ title, children }) {
  return (
    <section className="rounded-lg border border-border bg-subtle px-5 py-10 text-center" data-account-closed="">
      <h2 tabIndex={-1} data-account-title="" className="m-0 mb-1.5 text-[17px] font-semibold tracking-tight outline-none">{title}</h2>
      <p className="mx-auto my-0 max-w-[52ch] text-[13px] text-muted-fg">{children}</p>
    </section>
  );
}

// The page of the row `s`; `subs` is the snapshot's word on the Claude logins, which their controls go by.
function Account({ s, subs, now, write, go, models }) {
  const state = allowanceOf(s);
  const claude = s.kind === 'claude' ? (subs?.claude ?? []).find((x) => x.name === s.name) ?? null : null;
  const routes = s.routes ?? [];
  const others = s.shared_with ?? [];
  const sharers = [routes.length ? plural(routes.length, 'route') : null, others.length ? `${others.length === 1 ? 'login' : 'logins'} ${listed(others.map((n) => `#${n}`))}` : null].filter(Boolean);
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2.5"><h2 tabIndex={-1} data-account-title="" className="m-0 text-[17px] font-semibold tracking-tight outline-none">{tagOf(s)}</h2><Tag tone={state.tone}>{state.word}</Tag></div>
        <p className="m-0 truncate text-[13px] text-muted-fg" title={nameOf(s)}>{`${nameOf(s)} · ${HARNESS[s.kind] ?? s.kind} · ${workOf(s)}`}</p>
      </div>
      <section aria-labelledby="account-capacity" className="flex flex-col gap-2">
        <h3 id="account-capacity" className="m-0 text-sm font-semibold">Allowance</h3>
        <p className="m-0 text-[13px] text-muted-fg">{sharers.length ? `One allowance, shared by ${listed(sharers)}.` : 'Each row is a distinct limit.'}</p>
        <BoardTable label="Allowance" cols={WINDOW_COLS.slice(1)}><tbody data-capacity=""><WindowRows s={s} now={now} /></tbody></BoardTable>
      </section>
      <section aria-labelledby="account-routes" className="flex flex-col gap-2">
        <h3 id="account-routes" className="m-0 text-sm font-semibold">Routes on this plan</h3>
        {routes.length ? (
          <BoardTable label="Routes on this plan" cols={ROUTE_COLS}>
            <tbody>{routes.map((r) => {
              const [word, tone] = STATE[r.state] ?? STATE.held;
              const name = nameAt(r, r);
              return (
                <tr key={r.id} className={ROW} data-route={r.id}>
                  <td className={`${CELL} truncate font-medium`} title={name}>{name}</td>
                  <td className={`${CELL} truncate`}>{harnessName(r.harness)}</td>
                  <td className={`${CELL} font-mono text-xs break-all`}>{r.path}</td>
                  <td className={CELL}><Tag tone={tone}>{word}</Tag></td>
                </tr>
              );
            })}</tbody>
          </BoardTable>
        ) : <p className="m-0 text-[13px] text-muted-fg" data-no-routes="">{noRoutes(s.routes_state)}</p>}
        {models && <TextLink className="self-start text-[13px]" onClick={() => go('/models')}>View my models →</TextLink>}
      </section>
      {claude && (
        <section aria-labelledby="account-manage" className="flex flex-col gap-2">
          <h3 id="account-manage" className="m-0 text-sm font-semibold">Manage</h3>
          <div className="max-w-[560px]"><CardActions s={claude} subs={subs} write={write} /></div>
        </section>
      )}
    </>
  );
}

// `n` is the number in the path, and `write` runs one POST /api/logins body.
export function AccountPage({ n, get, subs, now, write, go, models }) {
  const [answer, reload, , fresh] = useRead(get, `/api/subscriptions/${n}`, failed, [subs]);
  const row = answer && answer.n != null ? answer : null;
  // The subscription this page opened on: numbers follow the file's order, so one removed gives its number to the next.
  // The answer the window held may be the one before a renumbering, so only the server's says which it is.
  const opened = useRef(null);
  if (row && fresh && opened.current == null) opened.current = `${row.kind} ${row.name}`;
  const moved = row && opened.current != null && opened.current !== `${row.kind} ${row.name}`;
  // Whoever opened the page by a link in the table is put at its title, once it has one.
  const box = useRef(null);
  const ready = !!answer;
  useEffect(() => { if (ready && (document.activeElement === document.body || document.activeElement == null)) box.current?.querySelector('[data-account-title]')?.focus({ preventScroll: true }); }, [ready]);
  let body;
  if (!answer) body = <Hold className="h-40 w-full" />;
  else if (moved) body = <Closed title={`#${n} is another subscription now`}>The subscriptions were renumbered while this page was open. Open the one you want from the list.</Closed>;
  else if (row) body = <Account s={row} subs={subs} now={now} write={async (b) => { const r = await write(b); reload(); return r; }} go={go} models={models} />;
  else if (answer.code === 'restricted') body = <Closed title="This subscription belongs to another owner">Desk shows none of its figures, account or routes here, and changes nothing on it. Its owner can open it from their own Desk.</Closed>;
  else if (answer.code === 'no_subscription') body = <Closed title={`There is no subscription #${n}`}>It may have been removed. The list shows every subscription on this computer.</Closed>;
  else body = <Unanswered error={answer.code === 'down' ? "Desk's server didn't answer, so this subscription can't be read." : `desk couldn't read this subscription: ${answer.why || 'See the server log.'}`} retry={reload} />;
  return (
    <div ref={box} data-account={n} className={`flex flex-col gap-6 ${GUTTER} py-4.5`}>
      <TextLink className="self-start text-[13px]" data-place="account-back" onClick={() => go(LIST)}>← All subscriptions</TextLink>
      {body}
    </div>
  );
}
