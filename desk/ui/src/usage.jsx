// Usage & costs (approved boards v3 `usage`, `usage/usage` and `usage/bills`): three tabs over the readers desk
// has, and a page for each subscription. Subscriptions (/usage/subscriptions, subscriptions-tab.jsx) holds every
// control on a plan with /usage/subscriptions/<n> (account.jsx); Usage (/usage) is how full each allowance is
// (allowance-windows.jsx) and what workers spent in tokens; Bills (/usage/bills) this month's charges.
// Subscriptions are read from GET /api/subscriptions, again when the snapshot's `subscriptions` move and every
// 30 s, so the pace moves with the clock; tokens and charges from GET /api/costs (costs.jsx).
import { useRef, useState } from 'react';
import { AccountPage } from './account.jsx';
import { AllowanceWindows } from './allowance-windows.jsx';
import { Afresh, GUTTER, TextLink } from './boards.jsx';
import { Hold, repoCount, ResourceStamp } from './loading.jsx';
import { accountPath, LIST, SubscriptionsTab, SubsUnread, useSubscriptions } from './subscriptions-tab.jsx';
import { BillsTab, Budgets, ByCaller, TokensCard, TopTickets, useCallers, useCosts } from './costs.jsx';
import { ticketPath } from './routes.js';
import { postJson } from './subscription-writes.jsx';
import { probeStamp, useNow } from './usage-figures.js';
import { chainOf, fallbackLine } from './fallback-order.jsx';

// The window's own fetch is one function, so a read keyed on `get` is not re-run by every draw.
const plainFetch = (u, o) => fetch(u, o);

const TABS = [['subscriptions', 'Subscriptions', '/usage/subscriptions'], ['usage', 'Usage', '/usage'], ['bills', 'Bills', '/usage/bills']];
const accountAt = (path) => /^\/usage\/subscriptions\/([1-9]\d{0,3})$/.exec(path)?.[1] ?? null;

function Tabs({ tab, page, go }) {
  return (
    <nav aria-label="Usage & costs" className={`flex shrink-0 gap-6 overflow-x-auto border-b border-border max-[1199px]:mx-4 mx-6`}>
      {TABS.map(([id, label, to]) => (
        // A subscription's own page is under Subscriptions, whose tab goes back to the list.
        <button key={id} type="button" data-place={`tab-${id}`} aria-current={tab !== id ? undefined : page ? 'true' : 'page'} onClick={() => go(to)}
          className={`-mb-px shrink-0 border-b-2 py-2.5 text-[13px] font-medium whitespace-nowrap ${tab === id ? 'border-primary text-focus' : 'border-transparent text-muted-fg hover:text-foreground'}`}>{label}</button>
      ))}
    </nav>
  );
}

// `get` is the window's fetch, through which every read and subscription write go. `sized` is whether the
// snapshot is in, or known not to be coming (App.jsx).
export function Usage({ snapshot, sized = snapshot != null, path = '/usage', go = () => {}, get = plainFetch, routes = {} }) {
  const now = useNow();
  const subs = snapshot?.subscriptions ?? null;
  const chain = chainOf(snapshot);
  const account = accountAt(path);
  const tab = path === '/usage/bills' ? 'bills' : path.startsWith('/usage/subscriptions') ? 'subscriptions' : 'usage';
  const [answer, reload] = useSubscriptions(get, tab === 'usage' ? LIST : null, subs, now);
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
  // What a subscription's own page did as it closed, which the list says.
  const [note, setNote] = useState(null);
  const write = async (body) => {
    const r = await postJson(get, '/api/logins', body);
    // Out of the list, its number is the next one's, so its page has nothing left to show.
    if (body.op === 'remove' && r.phase === 'done') { setNote(`${body.name} is out of desk's list. Its folder and sign-in stay on this computer.`); go('/usage/subscriptions'); }
    return r;
  };
  const stamp = subs && !subs.error ? probeStamp(subs, now) : null;
  const models = !!routes.models;
  const rows = Array.isArray(answer?.subscriptions) ? answer.subscriptions : null;
  // What workers spent, from the token log: drawn whether or not the subscriptions could be read, once what is
  // over it has its height, and drawn afresh whenever that height changes. So is the link under the windows.
  const over = !answer ? null : rows ? `rows ${rows.map((s) => `${s.n}:${s.pool}:${s.reading?.none?.length}`).join()}` : 'failed';
  const spend = sized && over && (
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
  const about = `Each row is a distinct limit, and logins on one account share theirs. ${fallbackLine(chain, now) ?? 'desk never switches subscriptions on its own.'}`;
  return (
    <main className="flex flex-col">
      <header className={`flex min-h-14 shrink-0 items-center gap-3 pt-3 ${GUTTER}`}>
        {/* In a narrow window the read stamp's room gives way to the probe's stamp, never the title, and its own words
            are cut to what is left, so they move nothing. How much it gives turns on the probe's words, so new words
            draw both afresh. */}
        <h1 className="m-0 shrink-0 text-2xl leading-[34px] font-semibold tracking-tight whitespace-nowrap">Usage &amp; costs</h1><ResourceStamp key={`read ${stamp?.text}`} cut className="min-w-0 shrink!" url={`/api/costs?days=${days}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`} />
        {stamp && tab === 'usage' && <span key={stamp.text} className={`ml-auto shrink-0 text-xs whitespace-nowrap tabular-nums ${stamp.stale ? 'text-needs' : 'text-muted-fg'}`} data-stamp="">{stamp.text}</span>}
      </header>
      <Tabs tab={tab} page={!!account} go={go} />
      {account ? <AccountPage key={account} n={account} get={get} subs={subs} now={now} write={write} go={go} models={models} />
        : tab === 'subscriptions' ? <SubscriptionsTab get={get} snapshot={snapshot} sized={sized} now={now} go={go} models={models} note={note} noted={() => setNote(null)} />
          : tab === 'bills' ? <BillsTab read={costs} get={get} refresh={refreshCosts} /> : (
            <div className={`flex flex-col gap-6 py-4.5 ${GUTTER}`}>
              <section aria-labelledby="allowance-windows" className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <h2 id="allowance-windows" className="m-0 text-[17px] font-semibold tracking-tight">Allowance windows</h2>
                  {/* Held at two lines, so where new work goes can change and move nothing under it. */}
                  <p className="m-0 line-clamp-2 h-[2lh] text-[13px] text-muted-fg" title={about} data-about="">{about}</p>
                </div>
                {rows ? <AllowanceWindows rows={rows} now={now} open={(n) => go(accountPath(n))} />
                  : answer ? <SubsUnread answer={answer} reload={reload} /> : <Hold className="h-40 w-full" />}
                {models && over && <Afresh by={over} className="flex"><TextLink data-place="routes" className="text-[13px]" onClick={() => go('/models')}>Review route eligibility →</TextLink></Afresh>}
              </section>
              {spend}
            </div>
          )}
    </main>
  );
}
