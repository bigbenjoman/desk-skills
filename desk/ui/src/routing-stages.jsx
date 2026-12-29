// The shadow router's recommendation for every stage ahead of a ticket, beside what ran (GET /api/decisions?of=stages),
// for Routing & capacity (routing.jsx). The two are never one line: each has its own label and its own evidence. A
// ticket's latest record is the server's word (`latest`), and every other is listed as an earlier one.
import { useState } from 'react';
import { Unanswered } from './loading.jsx';
import { readText } from './models-catalogue.js';
import { BTN, Sub, Tag } from './models-parts.jsx';
import { readAgain } from './resources.js';
import { ACTIVITY, executedOf, lookAgain, ruledOut, stageText, stopped } from './routing.js';
import { plural, short } from './words.js';

// The records listed before the rest are asked for.
const FIRST = 10;

export const DETAILS = 'text-[13px] [&>summary]:cursor-pointer [&>summary]:font-medium';
export const NotAStart = () => <Tag word="Not a start" tone="plain" />;
export const Route = ({ id }) => <code className="font-mono text-[12px] break-all">{id}</code>;

// What the router recommended: its route, Desk's own software with the `route` it would turn to, or `hold`.
export const Recommended = ({ software, route, hold }) => (software ? <>Desk’s own software{route && <>, then <Route id={route} /> if it needs a model</>}</> : route ? <Route id={route} /> : hold);

// What ran: its route where the session named it, else that it is not known, with why.
export function Executed({ of }) {
  const { route, word, text } = executedOf(of);
  return <>{route ? <Route id={route} /> : word}<Sub>{text}</Sub></>;
}

const Facts = ({ rows }) => (
  <dl className="mt-3 mb-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs leading-[17px]">
    {rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-fg">{k}</dt><dd className="m-0 break-words">{v}</dd></div>)}
  </dl>
);
const Half = ({ name, ticket, tag = null, children }) => (
  <section aria-label={`${name} for ${ticket}`} className="min-w-0 rounded-lg border border-border px-4 py-3.5">
    <h3 className="m-0 mb-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold">{name}{tag}</h3>{children}
  </section>
);

function Stage({ d }) {
  const out = d.rejections, software = d.route === 'software';
  return (
    <li data-activity={d.activity} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
      <span className="block text-muted-fg">{ACTIVITY[d.activity] ?? d.activity}</span>
      <Recommended software={software} route={software ? d.escalation : d.route} hold="Hold" />
      {!d.route && d.next_check && <Sub>{lookAgain(d.next_check)}</Sub>}
      {out.length > 0 && (
        <details className="text-xs leading-[17px] text-muted-fg [&>summary]:cursor-pointer">
          <summary>{plural(out.length, 'route')} ruled out<span className="sr-only"> for {ACTIVITY[d.activity] ?? d.activity}</span></summary>
          <ul className="mt-1 mb-0 flex list-none flex-col gap-1 p-0">{out.map((r) => <li key={r.route}>{r.route === 'software' ? 'Desk’s own software' : <Route id={r.route} />}: {ruledOut(r)}</li>)}</ul>
        </details>
      )}
    </li>
  );
}

function Record({ r }) {
  return (
    <details data-record={r.id} data-latest={r.latest} className={`${DETAILS} rounded-lg border border-border px-4 py-3`}>
      <summary>{r.ticket} · {stageText(r)} <span className="font-normal text-muted-fg">· {r.latest ? 'latest' : 'earlier'}, pass of {readText(r.pass_at)}{r.head && ` · commit ${short(r.head)}`}</span></summary>
      <div className="mt-3 grid items-start gap-3.5 min-[1200px]:grid-cols-2">
        <Half name="Executed" ticket={r.ticket}>
          <Executed of={r} />
          <Facts rows={[['Attempt', r.attempt && short(r.attempt)], ['Began', r.ran?.started_at && readText(r.ran.started_at)], ['Ended', r.ran?.ended_at && readText(r.ran.ended_at)], ['Repo', r.repo]]} />
        </Half>
        <Half name="Shadow recommendation" ticket={r.ticket} tag={<NotAStart />}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">{r.decisions.map((d) => <Stage key={d.activity} d={d} />)}</ul>
          <Facts rows={[['Judged at', r.head ? `commit ${short(r.head)}` : 'no commit recorded'], ['Facts read', r.facts_at && `${readText(r.facts_at)}, after the pass`], ['Policy', r.policy_digest && short(r.policy_digest)]]} />
        </Half>
      </div>
    </details>
  );
}

function Records({ rows, noun }) {
  const [all, setAll] = useState(false), shown = all ? rows : rows.slice(0, FIRST);
  return (
    <div className="flex flex-col gap-2">
      {shown.map((r) => <Record key={r.id} r={r} />)}
      {rows.length > shown.length && <button type="button" className={`${BTN} self-start`} onClick={() => setAll(true)}>Show all {rows.length} {noun}</button>}
    </div>
  );
}

// Said wherever a record is shown while nothing new is being recorded, so an old one is never taken for a new run.
export const Stopped = ({ observer, at }) => (stopped(observer) ? (
  <p data-stopped="" className="mt-2 mb-3 rounded-lg bg-needs-bg px-4 py-3 text-needs">{observer === 'off' ? 'The shadow router is off' : 'The shadow router’s settings can’t be used'}, so it is recording nothing new.{at && ` What is here was recorded before, the last on ${readText(at)}.`}</p>
) : null);

// Each repo the router is on for and has recorded nothing of for a day though workers started. A server from before
// `silent` says nothing of it.
export const Silent = ({ repos = [] }) => repos.map((r) => (
  <p key={r.repo} data-silent={r.repo} className="mt-0 mb-3 rounded-lg bg-needs-bg px-4 py-3 text-[13px] text-needs break-words">
    The shadow router has recorded nothing for {r.repo} since {readText(r.since)}, though workers have started. {r.error ? `Last error, ${readText(r.error_at)}: ${r.error}` : 'No error was recorded.'}
  </p>
));

export function Stages({ read, url, none }) {
  const body = read?.body, rows = body?.items ?? [], latest = rows.filter((r) => r.latest), earlier = rows.filter((r) => !r.latest);
  return (
    <details data-stages="" className={`${DETAILS} mt-6`}>
      <summary>Shadow decisions by stage · {latest.length ? plural(latest.length, 'ticket') : 'none'}</summary>
      <Stopped observer={body?.observer} at={body?.asOf} />
      {read?.error ? <Unanswered className="mt-2" error={read.error} retry={() => readAgain(url)} /> : (
        <p className="mt-2 mb-3 text-muted-fg">{rows.length ? `What ran, beside what the shadow router would have picked for each stage ahead. No worker ran on a recommendation below because of it.${body.total > rows.length ? ` The newest ${rows.length} of ${body.total} are here.` : ''}` : none}</p>
      )}
      {latest.length > 0 && <Records rows={latest} noun="tickets" />}
      {earlier.length > 0 && (
        <details data-earlier="" className={`${DETAILS} mt-3`}>
          <summary>Earlier decisions · {earlier.length}</summary>
          <p className="mt-2 mb-3 text-muted-fg">Each was for an older pass, attempt or commit than its ticket’s latest.</p>
          <Records rows={earlier} noun="earlier decisions" />
        </details>
      )}
    </details>
  );
}
