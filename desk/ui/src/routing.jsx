// Routing & capacity (/models/routing, the approved v3 boards "routing", "incident", "corrected", "idle" and "empty"):
// why each waiting ticket has not started, how each subscription stands, and what the shadow router would have picked
// beside what ran.
// The holds are the last passes' own (the snapshot, routing.js); the policy and the shadow picks are read from GET
// /api/policy and /api/decisions, of=routing for the new builds and of=stages for every stage (routing-stages.jsx). It
// explains and links: nothing here starts a worker, changes an account or turns routing on, and whatever is disputed,
// proposed or a shadow pick says that it is not a start.
import { useRead } from './connection.jsx';
import { useKept } from './kept.js';
import { readText } from './models-catalogue.js';
import { BTN, CELL, chosen, GROUP, Notice, Placeholder, Sub, Table, Tag, Th } from './models-parts.jsx';
import { ticketPath, workerPath } from './routes.js';
import { eventText, graphText, holdText, lastPass, passedOver, pickText, poolsOf, shadowsOf, stageText, standing, stateOf, stopped, taskPick, TASKS, taskText, ticketsOf } from './routing.js';
import { DETAILS, Executed, NotAStart, Recommended, Route, Silent, Stages, Stopped } from './routing-stages.jsx';
import { plural, short } from './words.js';

// The shadow picks listed, newest first.
const SHADOWS = 10;

// What the page reads while it is `on`, for `owner` (undefined until the window knows): { policy, shadow, stages, urls },
// read again as a new pass is recorded, since the router looks at what passes started.
export function useRouting(get, on, again, owner, snapshot) {
  const query = owner ? `owner=${encodeURIComponent(owner)}` : '', ready = on && owner !== undefined, key = `${again} ${lastPass(snapshot)}`;
  const of = (what, limit) => `/api/decisions?of=${what}&limit=${limit}${query && `&${query}`}`;
  const urls = ready ? [`/api/policy${query && `?${query}`}`, of('routing', 200), of('stages', 50)] : [null, null, null];
  const policy = useRead(get, urls[0], key, "desk can't read the shadow router's policy.");
  const shadow = useRead(get, urls[1], key, "desk can't read the shadow router's decisions.");
  const stages = useRead(get, urls[2], key, "desk can't read the shadow router's decisions by stage.");
  return { policy, shadow, stages, urls };
}

const H2 = 'm-0 text-[17px] font-semibold tracking-tight';
const Link = ({ to, go, children, className = 'font-medium text-focus underline-offset-2 hover:underline', ...rest }) => <a href={to} onClick={(e) => { e.preventDefault(); go(to); }} className={className} {...rest}>{children}</a>;

const CALL = { none: 'bg-subtle', busy: 'bg-needs-bg text-needs', held: 'bg-needs-bg text-needs', eligible: 'bg-needs-bg text-needs' };
const Standing = ({ s }) => (
  <div data-standing={s.kind} className={`mb-4 rounded-lg px-4 py-3.5 text-[13px] ${CALL[s.kind]}`}><b className="block font-semibold">{s.title}</b>{s.body}</div>
);

function Pool({ p }) {
  return (
    <li data-pool={p.id} className="rounded-lg border border-border px-4 py-3.5 text-[13px]">
      <h3 className="m-0 flex flex-wrap items-center gap-2 text-[13px] font-semibold">{p.name}<Tag {...p.status} /></h3>
      {p.account && <Sub>{p.account}</Sub>}
      <p className="mt-1.5 mb-0 text-muted-fg">{p.text}</p>
      {p.dispute && (
        <details className={`${DETAILS} mt-2`}>
          <summary>Compare readings</summary>
          <div className="mt-2 flex flex-col gap-1.5">
            <span><NotAStart /></span>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {[['Hold', p.dispute.hold], ['The pass read', p.dispute.pass], ['Latest reading', `${p.dispute.latest}${p.dispute.at ? `, ${readText(p.dispute.at)}` : ''}`]].map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-fg">{k}</dt><dd className="m-0">{v}</dd></div>)}
            </dl>
            <p className="m-0 text-muted-fg">Desk keeps this subscription held until a pass reads it again. Room in one reading starts nothing.</p>
          </div>
        </details>
      )}
    </li>
  );
}

// ---- the task decisions ----------------------------------------------------------------------------------
// What the policy never gives a model or a start, whatever the queue holds.
const FIXED = {
  before: [['Fable · any worker', 'Blocked by design', 'Never eligible', 'Reject aliases and implicit defaults'], ['Ready graph', 'Software', 'No model', 'Reconcile dependencies and leases']],
  after: [['Third-party CLI', 'Off', 'Reject', 'Claude subscription terms disputed'], ['Paid API', 'Off', 'Reject', 'No approved budget']],
};
const Row = ({ name, cells, note = null, children }) => (
  <tr data-task={name}><th scope="row" className={`${CELL} text-left font-normal`}>{name}</th><td className={CELL}>{cells[0]}{note && <Sub>{note}</Sub>}</td><td className={CELL}>{children ?? cells[1]}</td><td className={CELL}>{cells[2]}</td></tr>
);

// The router's own recommendation in a task's row: whose it was, and when once the router is no longer `on`.
function Picked({ p, on }) {
  const of = `for ${p.ticket ?? 'a start'}${on ? '' : `, recorded ${readText(p.at)}`}, not a start`;
  return <><Recommended software={p.software} route={p.route} hold="No eligible route" /><Sub>Shadow {p.route || p.software ? 'pick' : 'hold'} {of}</Sub></>;
}

function Decisions({ tickets, graph, picked, on }) {
  const fixed = (rows) => rows.map(([name, ...cells]) => <Row key={name} name={name} cells={cells} note={name === 'Ready graph' ? graph : null} />);
  return (
    <Table label="Task decisions" min="min-w-[720px]">
      <thead><tr><Th width="18%">Task</Th><Th width="24%">Reported / executed</Th><Th width="31%">Shadow recommendation</Th><Th width="27%">Decision gate</Th></tr></thead>
      <tbody>
        {fixed(FIXED.before)}
        {TASKS.map((k) => (
          <Row key={k.id} name={k.name} cells={[taskText(tickets.filter((a) => a.task === k.id)), k.rule, k.gate]}>
            {picked[k.id] && <Picked p={picked[k.id]} on={on} />}
          </Row>
        ))}
        {fixed(FIXED.after)}
      </tbody>
    </Table>
  );
}

function Waiting({ tickets, now, go }) {
  const [stage, setStage] = useKept('routing-stage', 'all');
  const shown = tickets.filter((a) => stage === 'all' || a.task === stage), of = [['all', 'All stages'], ...TASKS.map((k) => [k.id, k.name])];
  return (
    <section aria-labelledby="routing-tickets" className="mt-6">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <h2 id="routing-tickets" className={`${H2} mr-auto`}>What each ticket waits for</h2>
        <span role="status" data-count="" className="text-[13px] text-muted-fg">{plural(shown.length, 'ticket')}</span>
        <div role="group" aria-label="Stage" className={GROUP}>{of.map(([id, label]) => <button key={id} type="button" aria-pressed={stage === id} onClick={() => setStage(id)} className={chosen(stage === id)}>{label}</button>)}</div>
      </div>
      {!shown.length ? <p data-none="" className="m-0 rounded-lg border border-border px-4 py-3.5 text-[13px] text-muted-fg">{tickets.length ? `The last pass considered no ticket at this stage: ${of.find(([id]) => id === stage)[1]}.` : 'The last pass considered no ticket.'}</p> : (
        <Table label="Waiting tickets" min="min-w-[820px]">
          <thead><tr><Th width="15%">Ticket</Th><Th width="13%">Next stage</Th><Th width="30%">Hold</Th><Th width="24%">Passed over</Th><Th width="18%">Next event</Th></tr></thead>
          <tbody>{shown.map((a) => {
            const running = a.state === 'running', over = passedOver(a), next = eventText(a, now);
            return (
              <tr key={`${a.repo} ${a.key}`} data-ticket={a.key}>
                <th scope="row" className={`${CELL} text-left align-top font-medium`}><Link to={(running ? workerPath : ticketPath)(a.repo, a.key)} go={go}>{a.key}</Link><Sub>{a.repo}</Sub></th>
                <td className={`${CELL} align-top`}>{stageText(a)}</td>
                <td className={`${CELL} align-top`}><Tag {...stateOf(a)} /> {holdText(a)}{a.evidence?.at && !running && <Sub>{a.evidence.from === 'usage-reading' ? 'Allowance read' : 'Pass of'} {readText(a.evidence.at)}</Sub>}</td>
                <td className={`${CELL} align-top`}>{over.length ? over.map((x) => <div key={x}>{x}</div>) : running ? '–' : 'None recorded'}</td>
                <td className={`${CELL} align-top`}>{next.what}{next.when && <Sub>{next.when}</Sub>}</td>
              </tr>
            );
          })}</tbody>
        </Table>
      )}
    </section>
  );
}

// ---- the shadow router -----------------------------------------------------------------------------------
const NO_SHADOW = {
  absent: 'None recorded: the repos that are yours aren’t matched to your models yet.', owner_unset: 'None shown: Desk doesn’t know whose models these are.',
  reversed: 'None shown: the match between your repos and your models was rolled back.', unreadable: 'None shown: the match between your repos and your models can’t be read.',
};
const noneText = (read) => (!read ? 'Reading the shadow router’s decisions…' : read.error ? 'Not read.' : NO_SHADOW[read.body.state] ?? 'None recorded yet.');
function Shadow({ read, picks }) {
  const cell = `${CELL} align-top`;
  return (
    <details data-shadow="" className={`${DETAILS} mt-3`}>
      <summary>Shadow decisions for new builds · {picks.length || 'none'}</summary>
      <Stopped observer={read?.body?.observer} at={read?.body?.asOf} />
      <p className="mt-2 mb-3 text-muted-fg">{picks.length ? 'Worked out after each worker had already started on its configured route. No worker ran on a pick below because of it.' : noneText(read)}</p>
      {picks.length > 0 && (
        <Table label="Shadow decisions" min="min-w-[900px]">
          <thead><tr><Th width="16%">Ticket</Th><Th width="21%" sub="What the start was set to">Configured route</Th><Th width="21%" sub="What its session ran on">Executed</Th><Th width="21%" sub="Not a start">Pick by order</Th><Th width="21%" sub="Not a start">Pick by assessment</Th></tr></thead>
          <tbody>{picks.slice(0, SHADOWS).map((d) => (
            <tr key={d.id} data-shadow-of={d.id}>
              <th scope="row" className={`${cell} text-left font-medium`}>{d.ticket ?? 'No ticket'}<Sub>{readText(d.start_at ?? d.at)}</Sub><NotAStart /></th>
              <td className={cell}>{d.fallback ? <Route id={d.fallback} /> : 'Not recorded'}</td>
              <td className={cell}><Executed of={{ attempt: d.id, ran: d.ran }} /></td>
              {[d.control, d.jev].map((p, i) => <td key={i} className={cell}>{p?.route ? <Route id={p.route} /> : 'No route'}<Sub>{pickText(p)}</Sub></td>)}
            </tr>
          ))}</tbody>
        </Table>
      )}
    </details>
  );
}

const PLACES = [['Workers', '/workers'], ['Health', '/health'], ['Decisions', '/decisions'], ['Levers', '/levers'], ['Repos', '/repos'], ['Usage', '/usage']];
function policyText(read, on) {
  if (!read) return 'Reading the policy…';
  if (read.error || read.body.state === 'unreadable') return 'Shadow policy can’t be read';
  return read.body.state === 'current' && read.body.rev ? `Policy ${short(read.body.rev)} · shadow ${on ? 'only' : 'router off'}` : 'No shadow policy set';
}

// How far a live trial of the router has got, on review repairs alone.
const trialText = ({ state, finished, needed, spent_usd: spent, limit_usd: limit }) => `Router trial ${state} · ${finished} of ${plural(needed, 'pair')} finished · $${spent.toFixed(2)} spent${limit == null ? '' : ` of $${limit.toFixed(2)}`}`;

export function Routing({ snapshot, page: { policy, shadow, stages, urls }, now, go }) {
  const subs = snapshot.subscriptions;
  if (!subs) return <Placeholder text="Loading the last pass…" bars={[86, 72, 90, 78]} />;
  if (subs.error) return <Notice data-state="unreadable" title="Desk can’t read this Mac’s subscriptions">So it can’t say what holds each ticket. Check the subscriptions file in Usage & costs: {subs.error}</Notice>;
  const at = lastPass(snapshot), tickets = ticketsOf(snapshot), pools = poolsOf(snapshot, now), picks = shadowsOf(shadow?.body);
  const on = !stopped((stages?.body ?? shadow?.body)?.observer);
  const picked = Object.fromEntries(TASKS.map((k) => [k.id, taskPick(k.id, stages?.body?.items ?? [], picks)]));
  return (
    <>
      <h2 className={`${H2} mb-3`}>{at ? `Last pass · ${readText(at)}` : 'No pass recorded yet'}</h2>
      <Standing s={standing(snapshot, now)} />
      {pools.length > 0 && <ul aria-label="Subscriptions" className="m-0 mb-6 grid list-none items-start grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3.5 p-0">{pools.map((p) => <Pool key={p.id} p={p} />)}</ul>}
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1"><h2 className={H2}>Task decisions</h2><span data-policy="" className="text-[13px] text-muted-fg">{policyText(policy, on)} · paid overflow off</span></div>
      {policy?.body?.trial && <p data-trial="" className="mt-0 mb-3 text-[13px] text-muted-fg">{trialText(policy.body.trial)}</p>}
      <Silent repos={(stages?.body ?? shadow?.body)?.silent} />
      <Decisions tickets={tickets} graph={graphText(snapshot)} picked={picked} on={on} />
      <p className="mt-3 mb-0 text-xs leading-[17px] text-muted-fg">A recommendation that names a ticket is the shadow router’s own; the others are the policy’s proposed rules. None of them starts a worker.</p>
      <Waiting tickets={tickets} now={now} go={go} />
      <Stages read={stages} url={urls[2]} none={noneText(stages)} />
      <Shadow read={shadow} picks={picks} />
      <nav aria-label="Related screens" className="mt-6 flex flex-wrap gap-2.5">{PLACES.map(([label, to]) => <Link key={to} to={to} go={go} className={`${BTN} no-underline`}>{label}</Link>)}</nav>
    </>
  );
}
