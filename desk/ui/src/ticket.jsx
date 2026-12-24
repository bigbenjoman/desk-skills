// The ticket page (screen-spec §6.1-6.7, drawn as the approved Dispatch board), at
// /t/<repo>/<KEY>[/live|/pr|/jira|/cost]: the header, then the Overview (its state line first), Live,
// PR & CI, Jira or Cost tab. Read only. The ticket comes from the server's
// queue reader, the PR from its GitHub read and the Jira ticket from its desk-jira read (desk-ui.mjs), so
// no GitHub or Jira credential reaches the window.
import { useEffect, useRef, useState } from 'react';
import { AsOf, Hold, isStale, ResourceStamp, Unanswered } from './loading.jsx';
import { StartPanel, startsOn } from './conversations.jsx';
import { CostTab } from './costs.jsx';
import { useRead } from './fetch-json.js';
import { readAgain, ticketUrl } from './resources.js';
import { usePreload } from './preload.js';
import { Icon } from './icons.jsx';
import { BTN, TABLE, TABLE_BOX, Tag, TD, TextLink, TH, TITLE } from './boards.jsx';
import { TicketLink, typing } from './frame.jsx';
import { inboxItemPath, ticketAt, ticketPath, workerPath } from './routes.js';
import { useKept } from './kept.js';
import { BUTTON, clock, dayClock } from './system.jsx';
import { GateBlock, isJiraWrite } from './gate.jsx';
import { WorkerLive } from './workers.jsx';
import { listed, stageName } from './words.js';

export const NO_FILES = 'No files listed. The worker decides scope.';
export const NO_PR = 'No PR yet. The worker opens one at stage 7/9 (PR).';
const FILES_SHOWN = 20;
const REASON_LINES = 5;

// Each state's glyph, word and colour (§1.3). The Queue draws its rows' states from these too.
export const STATE = {
  running: ['●', 'running', 'run'], finishing: ['●', 'running', 'run'], ready: ['○', 'ready', 'ready'], queued: ['○', 'ready', 'ready'],
  merging: ['▸', 'merging', 'merge'], checks: ['▸', 'on checks', 'merge'], waiting: ['·', 'waiting', 'wait'], needs: ['◆', 'needs you', 'needs'], stuck: ['◆', 'needs you', 'needs'],
  failed: ['✕', 'failed', 'fail'], done: ['✓', 'done', 'done'], follow: ['▹', 'check', 'wait'], fyi: ['·', 'fyi', 'wait'], putoff: ['◇', 'put off', 'wait'],
};
// One whose step is someone else's (the server's `owner`, desk-q-owner.mjs) waits on them, whatever its state.
export const stateOf = (t) => (t.owner ? ['·', `waiting on ${t.owner}`, 'wait'] : STATE[t.state] ?? STATE[t.group] ?? ['·', t.state ?? 'unknown', 'wait']);
export const TEXT = { run: 'text-run', ready: 'text-ready', merge: 'text-merge', wait: 'text-wait', needs: 'text-needs', fail: 'text-fail', done: 'text-done' };
// Where a ticket is in its work, as the Queue and the Overview say it: its worker's last stage (a marker, or
// a bare stage number), or the step its state means. Null where neither is known.
const STEP = { ready: 'Queued', waiting: 'Queued', queued: 'Triage', merging: 'Merge', checks: 'Merge', done: 'Complete' };
export function stageOf(t) {
  if (STEP[t.state]) return STEP[t.state];
  const label = t.stage?.label ?? (typeof t.stage === 'object' ? null : t.stage);
  return label == null || label === '' ? null : /^\d+$/.test(label) ? `Stage ${label}` : capital(stageName(label));
}

const capital = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// A ticket's state as a tag: green for one that can go or is done, amber for one held on the person, red for
// one that failed, plain otherwise.
export const TAG_TONE = { ready: 'good', done: 'good', needs: 'warn', fail: 'fail' };
export function StateTag({ t, ...data }) {
  const [, word, tone] = stateOf(t);
  return <Tag tone={TAG_TONE[tone]} {...data}>{capital(word)}</Tag>;
}
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
const stageText = (s) => (s ? `stage ${stageName(s.label)}${s.at ? ` since ${clock(s.at)}` : ''}` : 'stage not reported yet');

// The state line: whether the ticket moves without Ben, as { lead, rest, tone } (§6.1).
export function stateLine(t) {
  const tone = stateOf(t)[2];
  const pr = t.pr?.number != null ? `#${t.pr.number}` : null;
  // `owner_need` is the Queue's words for the step, which end with why it is theirs.
  if (t.owner) return { tone, lead: `Waiting on ${t.owner}:`, rest: sentence(t.owner_need ?? 'the next step is theirs') };
  // The server's word (desk-q-model.mjs stoppedBy) that only resuming passes moves it.
  if (t.stopped) {
    return { tone, lead: 'Will not move until passes resume.', rest: t.hold?.text ? sentence(capital(t.hold.text)) : '' };
  }
  switch (t.state) {
    case 'running': return { tone, lead: 'Moves without you:', rest: `a worker is on it, ${stageText(t.stage)}.` };
    case 'finishing': return { tone, lead: 'Moves without you:', rest: 'its worker finished, and the next pass records it.' };
    case 'queued': return { tone, lead: 'Moves without you:', rest: 'it is being triaged.' };
    // With the worker count at 0 no worker frees up, so only raising it starts the ticket (startWait).
    case 'ready': return t.passes?.workers === 0
      ? { tone, lead: 'Will not start until the worker count is raised:', rest: 'workers are set to 0.' }
      : { tone, lead: 'Starts when a worker is free.', rest: t.wait ? sentence(capital(t.wait)) : '' };
    case 'waiting': {
      // Its step was handed to another person (desk-q-model.mjs routedText), and no pass moves it until they answer.
      if (t.routed) return { tone, lead: 'Not yours:', rest: sentence(t.routed) };
      const b = t.behind ?? [];
      const rest = b.length ? `behind ${listed(b.map((x) => `${x.key}${x.state ? ` (${[x.owner ? stateOf(x)[1] : x.state, x.stage && `stage ${x.stage}`].filter(Boolean).join(', ')})` : ''}`))}.`
        : t.hold?.text ? sentence(t.hold.text) : 'it waits for the next pass.';
      return { tone, lead: 'Moves by itself:', rest };
    }
    case 'merging': {
      if (t.pr?.draft) return { tone, lead: 'Merges by itself once green:', rest: `${pr} is draft and comes out of draft at the next pass.` };
      return { tone, lead: 'Merges by itself once green:', rest: sentence(`${pr}${t.pr?.need ? `: ${t.pr.need.replaceAll(' · ', ', ')}` : ''}`) };
    }
    // A draft whose red checks name no file it changes, waiting on their one rerun (desk-q-model.mjs draftNeed).
    case 'checks': return { tone, lead: 'Merges by itself once green:', rest: sentence(`${pr}${t.pr?.need ? `: ${t.pr.need.replaceAll(' · ', ', ')}` : ' waits on its red checks’ one rerun'}`) };
    case 'failed': return { tone, lead: 'Stopped:', rest: `${sentence(t.failed_why ?? 'its worker stopped')} Requeue or drop it in Inbox.` };
    case 'done': return t.merged_at && pr ? { tone, lead: `Merged at ${clock(t.merged_at)} as ${pr}.`, rest: '' } : { tone, lead: 'Done.', rest: '' };
    default:
      if (t.question) return { tone, lead: 'Needs your answer:', rest: t.question };
      if (t.open_questions > 0) return { tone, lead: 'Needs your answer:', rest: `triage left ${t.open_questions} question${t.open_questions === 1 ? '' : 's'} open.` };
      return { tone, lead: 'Needs you:', rest: sentence(t.hold?.text ?? t.pr?.need ?? 'it waits for you') };
  }
}

const external = (url) => () => window.desk?.openExternal?.(url);
const BTN_PRIMARY = `inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[13px] font-medium hover:opacity-90 ${BUTTON.primary}`;
const SMALL = 'text-[12.5px]';

// The header, the same on every tab. `queue` opens the ticket's Queue, where that screen exists.
function Header({ t, tab, go, base, api, answer, converse, queue = null }) {
  // The open tab's own read is stamped at the tab strip's end, its section header.
  const stamp = !api ? null : tab === 'pr' ? (t.pr || t.unread) && <ResourceStamp url={`${api}/pr`} source="GitHub" />
    : tab === 'jira' ? <ResourceStamp url={`${api}/jira`} source="Jira" /> : null;
  const tone = stateOf(t)[2];
  const meta = [t.type, t.size && `size ${t.size}`, t.lane && t.lane !== '?' && `lane ${t.lane}`, t.pos != null && t.places != null && `position ${t.pos} of ${t.places}`].filter(Boolean).join(' · ');
  const tabs = [['overview', 'Overview', base], ['live', 'Live', `${base}/live`], ['pr', 'PR & CI', `${base}/pr`], ['jira', 'Jira', `${base}/jira`], ['cost', 'Cost', `${base}/cost`]];
  return (
    <header className="flex flex-col gap-2.5 px-5 pt-4 min-[1200px]:pt-5">
      <div className="flex items-center gap-4">
        <h1 className={`${TITLE} [&_*]:font-sans [&_*]:font-semibold`}><TicketLink ticket={t.key} browse={t.jira_browse} /></h1><ResourceStamp url={api} />
      </div>
      {/* One line whether or not the meta is read: it truncates rather than wrap, so it never moves the title under it. */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-2.5 text-[13px]">
        {queue ? <TextLink className="shrink-0" title={`Open ${t.repo}'s Queue`} onClick={queue}>{t.repo}</TextLink> : <span className="shrink-0">{t.repo}</span>}
        <span aria-hidden="true" className="text-muted-fg">/</span><span aria-current="page" className="shrink-0">{t.key}</span>
        {meta && <span className="min-w-0 truncate text-xs text-muted-fg">{meta}</span>}
      </nav>
      {/* As tall as its buttons whether or not they are drawn yet. */}
      <div data-key-row="" className="flex min-h-8 flex-wrap items-center gap-2.5">
        {(t.title || t.unread) && <h2 className="m-0 max-w-[110ch] min-w-0 text-[17px] leading-6 font-semibold tracking-tight">{t.unread ? <Hold pending={t.pending} className="h-5 w-96">—</Hold> : t.title}</h2>}
        {t.unread ? <Hold pending={t.pending} className="h-5 w-16">—</Hold> : <StateTag t={t} data-state={t.state} />}
        <span className="ml-auto flex shrink-0 gap-2">
          {t.unread && <Hold pending={t.pending} className="h-8 w-32" />}
          {answer && tone === 'needs' && t.in_inbox !== false && <button type="button" className={BTN} onClick={answer}>Answer in Inbox</button>}
          {t.pr?.url && <button type="button" className={BTN} onClick={external(t.pr.url)}>Open PR #{t.pr.number} <Icon name="arrow-up-right" size={12} /></button>}
          {t.jira_browse && <button type="button" className={BTN} onClick={external(`${t.jira_browse}${t.key}`)}>Open in Jira <Icon name="arrow-up-right" size={12} /></button>}
          {converse && <button type="button" title="Open conversation · o" className={tone === 'needs' ? BTN_PRIMARY : BTN} onClick={converse}>Open conversation</button>}
        </span>
      </div>
      <nav aria-label="Ticket" className="flex gap-6 border-b border-border text-[13px] font-medium">
        {tabs.map(([id, label, to]) => (
          <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => go(to)}
            className={`-mb-px border-b-2 py-2.5 whitespace-nowrap ${tab === id ? 'border-primary text-focus' : 'border-transparent text-muted-fg hover:text-foreground'}`}>{label}</button>
        ))}
        {stamp && <span className="ml-auto py-2.5 font-normal">{stamp}</span>}
      </nav>
    </header>
  );
}

// Where the ticket stands, the Overview's first row: its Queue, stage and status, and whether it moves
// without the person (stateLine).
function Standing({ t, queue }) {
  const line = stateLine(t);
  const held = (w, text) => (t.unread ? <Hold pending={t.pending} className={`h-5 ${w}`}>—</Hold> : text);
  return (
    <div className={TABLE_BOX}>
      <table className={TABLE}>
        <thead><tr>{['Queue', 'Stage', 'Status', 'Reason'].map((c) => <th key={c} scope="col" className={TH}>{c}</th>)}</tr></thead>
        <tbody>
          <tr className="align-top">
            <td className={`${TD} whitespace-nowrap`}>{queue ? <TextLink onClick={queue}>{t.repo}</TextLink> : t.repo}</td>
            <td className={`${TD} whitespace-nowrap`} data-stage="">{held('w-20', stageOf(t) ?? '–')}</td>
            <td className={TD}>{held('w-16', <StateTag t={t} />)}</td>
            <td className={`${TD} w-[60%]`}><p data-state-line="" className="m-0 leading-5">{held('w-64', <><b className="font-semibold">{line.lead}</b>{line.rest ? ` ${line.rest}` : ''}</>)}</p></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Card({ title, children, side = null }) {
  return (
    <section className="rounded-lg border border-border bg-card">
      <h2 className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-[13px] font-semibold">{title}{side}</h2>
      <div className="px-4 py-3 text-[13px] leading-5">{children}</div>
    </section>
  );
}
const Facts = ({ rows, w = 'grid-cols-[96px_1fr]' }) => (
  <dl className={`m-0 grid gap-x-3 gap-y-1.5 ${w}`}>
    {rows.map(([dt, dd]) => [<dt key={`${dt}t`} className="text-muted-fg">{dt}</dt>, <dd key={`${dt}d`} className="m-0 min-w-0 break-words">{dd ?? <span className="text-muted-fg">—</span>}</dd>])}
  </dl>
);
const keys = (list, t, go) => (list.length
  ? list.map((k, i) => <span key={k}>{i ? ', ' : ''}<TicketLink ticket={k} browse={t.jira_browse} open={go ? () => go(ticketPath(t.repo, k)) : null} /></span>) : null);

function Reason({ lane, text }) {
  const [all, setAll] = useState(false);
  const lines = text.split('\n');
  const long = lines.length > REASON_LINES || text.length > REASON_LINES * 120;
  return (
    <Card title={`Why lane ${lane}`}>
      <p className={`m-0 text-[13.5px] leading-[21px] whitespace-pre-wrap ${long && !all ? 'line-clamp-5' : ''}`}>{text}</p>
      {long && <TextLink data-place="reason" className={`${SMALL} mt-1.5`} onClick={() => setAll((x) => !x)}>{all ? 'Show less' : 'Show all'}</TextLink>}
    </Card>
  );
}

function Files({ files }) {
  const [all, setAll] = useKept('files-expanded', false);
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  return (
    <Card title={<>Files in scope <span className="font-normal text-muted-fg">· {files.length}</span></>}>
      {files.length === 0 ? <p className="m-0 text-muted-fg">{NO_FILES}</p> : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 font-mono text-[12.5px]">
          {shown.map((f) => <li key={f} className="break-all">{f}</li>)}
          {files.length > shown.length && <li><TextLink data-place="files" className={SMALL} onClick={() => setAll(true)}>Show {files.length - shown.length} more</TextLink></li>}
        </ul>
      )}
    </Card>
  );
}

export function Overview({ t, go = null, queue = null, routes = {} }) {
  return (
    <div className="flex flex-col gap-3.5 p-5">
      <Standing t={t} queue={queue} />
      {routes.decisions && <TextLink className="self-start text-[13px]" onClick={() => go('/decisions')}>Review routing decisions<span aria-hidden="true"> →</span></TextLink>}
      {routes.workers && t.state === 'running' && (
        <div className="rounded-lg border border-border bg-subtle px-4 py-3.5 text-[13px]">
          <TextLink onClick={() => go(workerPath(t.repo, t.key))}>Inspect worker<span aria-hidden="true"> →</span></TextLink>
        </div>
      )}
      {!t.unread && <Details t={t} go={go} />}
    </div>
  );
}

// What is under the board's own rows: the schedule, the lane, the files, what it collides with and its worker.
function Details({ t, go }) {
  const w = t.worker ?? {};
  const model = [w.model, w.effort && w.effort !== 'default' && `effort ${w.effort}`].filter(Boolean).join(' · ') || null;
  const schedule = t.schedule ?? [];
  return (
    <div className="grid gap-5 min-[1200px]:grid-cols-[2fr_1fr]">
      <div className="flex min-w-0 flex-col gap-4">
        <Card title={<><Icon name="calendar" size={14} />Schedule</>}>
          {schedule.length ? (
            <Facts w="grid-cols-[72px_1fr]" rows={schedule.filter((f) => f.label !== 'Based on').map((f) => [f.label, <>{f.text}{f.note && <span className="text-muted-fg">, {f.note}</span>}</>])} />
          ) : <p className="m-0 text-muted-fg">No schedule: it has a PR, so it ships when that merges.</p>}
          {schedule.filter((f) => f.label === 'Based on').map((f) => <p key="based" className="mt-2 mb-0 text-[12.5px] text-muted-fg">Based on {f.text}</p>)}
        </Card>
        {t.lane_reason && <Reason lane={t.lane} text={t.lane_reason} />}
        <div className="grid gap-4 min-[1200px]:grid-cols-2">
          <Files files={t.files ?? []} />
          <Card title="Collisions and blockers">
            <Facts w="grid-cols-[112px_1fr]" rows={[['Never runs with', keys(t.collides ?? [], t, go)], ['Blocks', keys(t.blocks ?? [], t, go)],
              ['Waits for', keys((t.behind ?? []).map((b) => b.key), t, go)]]} />
          </Card>
        </div>
      </div>
      <div className="self-start">
        <Card title="Worker">
          <Facts w="grid-cols-[88px_1fr]" rows={[
            ['Branch', w.branch && <span className="font-mono text-xs">{w.branch}</span>],
            ['Worktree', w.worktree && <span className="font-mono text-xs">{w.worktree}</span>],
            ['Port', w.port && <span className="font-mono">{w.port}</span>],
            ['Subscription', w.subscription],
            ['Model', model],
            ['Session', w.session_id && <span className="font-mono text-xs">{w.session_id}</span>],
            ['Log', w.log && <span className="font-mono text-xs">{w.log}</span>],
          ]} />
        </Card>
      </div>
    </div>
  );
}

const STATUS = { passed: ['✓', 'text-done'], failed: ['✕', 'text-fail'], running: ['◷', 'text-run'], queued: ['○', 'text-muted-fg'] };
const took = (s) => (s == null ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);
const VERDICT = { ok: 'border-done-bd bg-done-bg', done: 'border-done-bd bg-done-bg', warn: 'border-needs-bd bg-needs-bg', err: 'border-fail-bd bg-fail-bg', person: 'border-border bg-subtle', info: 'border-border bg-subtle' };
// "Ready to merge: all 14 …": the words before the first colon lead, bold.
function Verdict({ v, refresh }) {
  const at = v.text.indexOf(': ');
  return (
    <div data-verdict={v.tone} className={`flex items-start gap-3 rounded-lg border px-4 py-3.5 text-[13.5px] leading-5 ${VERDICT[v.tone] ?? VERDICT.info}`}>
      <p className="m-0 grow">{at > 0 ? <><b className="font-semibold">{v.text.slice(0, at + 1)}</b>{v.text.slice(at + 1)}</> : <b className="font-semibold">{v.text}</b>}</p>
      <button type="button" className="shrink-0 text-xs text-muted-fg underline" onClick={refresh}>Refresh</button>
    </div>
  );
}

function JobLog({ get, base, job }) {
  const [log, refresh] = useRead(get, `${base}/pr/jobs/${job}/log`,
    (m) => ({ error: m === null ? "The server didn't answer, so the job log can't be read." : m || "The job log can't be read." }), []);
  if (!log) return <Hold className="h-20 w-full" />;
  if (log.error) return <Unanswered error={log.error} retry={refresh} />;
  return (
    <div className="flex flex-col gap-1">
      <AsOf at={log.as_of} stale={isStale(log.as_of)}><span>· the last {log.lines.length} lines</span></AsOf>
      <pre data-job-log={job} className="m-0 max-h-80 overflow-auto rounded-md bg-subtle p-2.5 font-mono text-xs leading-5 whitespace-pre-wrap">{log.lines.join('\n')}</pre>
    </div>
  );
}

function Checks({ checks, get, base }) {
  const [open, setOpen] = useState(null);
  if (!checks.length) return <p className="m-0 text-[13px] text-muted-fg">No checks have reported on this PR yet.</p>;
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead><tr className="text-left text-xs text-muted-fg">{['', 'Check', 'Kind', 'Status', 'Duration', 'Runner', ''].map((h, i) => <th key={i} className="border-b border-border px-3 py-2 font-medium">{h}</th>)}</tr></thead>
      <tbody>
        {checks.map((c, i) => {
          const [glyph, cls] = STATUS[c.status] ?? ['·', 'text-muted-fg'];
          const id = `${c.name} ${i}`;
          const can = c.status === 'failed' && c.job_id;
          return [
            <tr key={id} data-check={c.status} className="border-b border-faint">
              <td className={`px-3 py-2 ${cls}`} aria-hidden="true">{glyph}</td>
              <td className="px-3 py-2">{can ? <TextLink aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)} className={SMALL}>{c.name}</TextLink> : c.name}</td>
              <td className="px-3 py-2 text-muted-fg">{c.kind ?? ''}</td>
              <td className={`px-3 py-2 ${cls}`}>{c.status}</td>
              <td className="px-3 py-2 font-mono text-xs">{took(c.duration_s)}</td>
              <td className="px-3 py-2 font-mono text-xs text-muted-fg">{c.runner ?? ''}</td>
              <td className="px-3 py-2">{c.url && <TextLink className={`${SMALL} inline-flex items-center gap-0.5 text-muted-fg`} onClick={external(c.url)} title={`Open ${c.name}'s job on GitHub`}>Job <Icon name="arrow-up-right" size={12} /></TextLink>}</td>
            </tr>,
            open === id && <tr key={`${id} log`}><td /><td colSpan={6} className="px-3 pb-3"><JobLog get={get} base={base} job={c.job_id} /></td></tr>,
          ];
        })}
      </tbody>
    </table>
  );
}

export function PrTab({ t, get, base }) {
  const [read, refresh] = useRead(get, t.pr ? `${base}/pr` : null,
    (m) => ({ error: m === null ? "The server didn't answer, so the PR can't be read." : m || "The PR can't be read." }), [t.pr?.number]);
  if (!t.pr) return <div className="p-5"><p data-pr-state="none" className="m-0 text-sm text-muted-fg">{NO_PR}</p></div>;
  const pr = read?.pr;
  return (
    <div className="flex min-w-0 flex-col gap-4 p-5">
      {read?.error && <Unanswered error={read.error} retry={refresh} />}
      {read?.note && <p role="status" className="m-0 rounded-md border border-needs-bd bg-needs-bg px-3 py-2 text-[13px]">{read.note}</p>}
      {read?.verdict && <Verdict v={read.verdict} refresh={refresh} />}
      <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-4 py-3.5">
        <div className="flex items-center gap-2">
          <span className="font-mono font-semibold">#{t.pr.number}</span>
          <span className="min-w-0 grow truncate font-medium">{pr?.title ?? ''}</span>
          <button type="button" className={BTN} onClick={external(pr?.url || t.pr.url)}>Open on GitHub <Icon name="arrow-up-right" size={12} /></button>
        </div>
        {pr && (
          <p className="m-0 text-[12.5px] text-muted-fg">
            {[pr.state && capital(pr.state.toLowerCase()), `draft ${pr.draft ? 'yes' : 'no'}`, pr.review && `review ${pr.review}`,
              pr.approvals != null && `${pr.approvals} approval${pr.approvals === 1 ? '' : 's'}`, pr.merge_state && `mergeable ${pr.merge_state}`,
              pr.head && `head ${pr.head.slice(0, 8)}`, pr.branch && pr.base && `${pr.branch} → ${pr.base}`].filter(Boolean).join(' · ')}
          </p>
        )}
      </section>
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        {read?.checks ? <Checks checks={read.checks} get={get} base={base} /> : !read?.error && <Hold className="m-4 h-9 w-96" />}
      </section>
    </div>
  );
}

const DESC_LONG = 1500;
// The server's sanitised HTML (desk-ui-jira.mjs sanitiseHtml); a link in it opens in the browser.
const followLink = (e) => {
  const a = e.target.closest?.('a');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href) window.desk?.openExternal?.(href);
};
const HTML = 'min-w-0 break-words text-[13px] leading-5 [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_code]:font-mono [&_code]:text-xs '
  + '[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_h4]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_pre]:my-1.5 [&_pre]:overflow-auto [&_pre]:rounded-md '
  + '[&_pre]:bg-subtle [&_pre]:p-2.5 [&_pre]:font-mono [&_pre]:text-xs [&_table]:border-collapse [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_ul]:list-disc [&_ul]:pl-5';
const Html = ({ html, className = '' }) => <div className={`${HTML} ${className}`} onClick={followLink} dangerouslySetInnerHTML={{ __html: html }} />;

function Description({ html }) {
  const [all, setAll] = useState(false);
  if (!html.trim()) return <p className="m-0 text-[13px] text-muted-fg">No description.</p>;
  const long = html.length > DESC_LONG;
  return (
    <div data-jira-description="">
      <Html html={html} className={long && !all ? 'max-h-60 overflow-hidden' : ''} />
      {long && <TextLink data-place="description" className={`${SMALL} mt-1.5`} onClick={() => setAll((x) => !x)}>{all ? 'Show less' : 'Show all'}</TextLink>}
    </div>
  );
}

// The Jira write a parked worker waits for the person to approve: a park holds one.
function PendingWrite({ approve }) {
  if (!isJiraWrite(approve)) return null;
  return (
    <div data-jira-writes="1" className="flex flex-col gap-2 rounded-lg border border-needs-bd bg-needs-bg px-4 py-3 text-[13px]">
      <b className="font-semibold">1 Jira write waits for your approval</b>
      <GateBlock approve={approve} />
    </div>
  );
}

function JiraIssue({ issue, refresh }) {
  const rest = [issue.priority && `Priority ${issue.priority}`, issue.assignee ? `Assignee ${issue.assignee}` : 'Unassigned'].filter(Boolean).join(' · ');
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="font-mono font-semibold">{issue.key}</span>
        {issue.type && <span className="text-muted-fg">· {issue.type} ·</span>}
        {issue.status && <span data-jira-status="" className="rounded-full border border-border px-2 text-xs leading-5 font-medium">{issue.status}</span>}
        <span className="text-muted-fg">· {rest}</span>
        <button type="button" className="ml-auto shrink-0 text-xs text-muted-fg underline" onClick={refresh}>Refresh</button>
      </div>
      {issue.summary && <h2 className="m-0 text-sm font-semibold">{issue.summary}</h2>}
      <Description html={issue.description_html} />
      <div className="border-t border-border" />
      {issue.comments.length ? (
        <ul aria-label="Comments" className="m-0 flex list-none flex-col gap-3 p-0">
          {issue.comments.map((c, i) => (
            <li key={i} data-jira-comment="" className="flex flex-col gap-0.5">
              <span className="text-[13px]"><b className="font-semibold">{c.author}</b>{c.at && <span className="text-muted-fg"> {dayClock(c.at, '')}</span>}</span>
              <Html html={c.html} />
            </li>
          ))}
          {issue.comments_total > issue.comments.length && <li className="text-xs text-muted-fg">The last {issue.comments.length} of {issue.comments_total} comments. Open in Jira for the rest.</li>}
        </ul>
      ) : <p className="m-0 text-[13px] text-muted-fg">No comments yet.</p>}
    </section>
  );
}

function JiraTab({ t, get, base, answer }) {
  const [read, refresh] = useRead(get, `${base}/jira`, (m) => ({ state: 'error',
    text: m === null ? `The server didn't answer, so ${t.key} can't be read from Jira.` : m || `${t.key} can't be read from Jira.` }), [t.key]);
  const url = read?.issue?.url ?? (t.jira_browse ? `${t.jira_browse}${t.key}` : null);
  const approve = answer && isJiraWrite(t.approve);
  return (
    <div className="flex min-w-0 flex-col gap-4 p-5" data-jira-state={read?.state ?? 'loading'}>
      {!read && <Hold className="h-9 w-full" />}
      {read?.state === 'none' && (
        <p className="m-0 text-[13px] text-muted-fg">{read.text}{read.issue && <>{' '}<TextLink className={`${SMALL} inline-flex items-center gap-0.5`} onClick={external(read.issue.url)}>Open issue #{read.issue.number} <Icon name="arrow-up-right" size={12} /></TextLink></>}</p>
      )}
      {(read?.state === 'auth' || read?.state === 'error') && (
        // A refused token reads no differently again until /desk-setup adds one, so only Jira's silence offers Try again.
        <Unanswered error={read.text} retry={read.state === 'error' ? refresh : undefined} />
      )}
      {read?.state === 'ok' && <JiraIssue issue={read.issue} refresh={refresh} />}
      <PendingWrite approve={t.approve} />
      {(approve || (url && read?.state !== 'none')) && (
        <span className="flex gap-2">
          {approve && <button type="button" className={BTN} onClick={answer}>Approve in Inbox</button>}
          {url && read?.state !== 'none' && <button type="button" className={BTN} onClick={external(url)}>Open in Jira <Icon name="arrow-up-right" size={12} /></button>}
        </span>
      )}
    </div>
  );
}

const TABS = ['overview', 'live', 'pr', 'jira', 'cost'];
// /t/<repo>/<KEY>[/live|/pr|/jira|/cost]: <repo> is the snapshot's repos[].name. Live is the Workers
// screen's live view of its worker (workers.jsx WorkerLive), under this header; Cost its rounds in the
// token log (costs.jsx CostTab).
export function TicketPage({ path, go, snapshot, routes = {}, get = (u, o) => fetch(u, o), Events = globalThis.EventSource }) {
  const { repo: name = '', key = '', tab = 'overview' } = ticketAt(path) ?? {};
  const repo = (snapshot?.repos ?? []).find((r) => r.name === name);
  const api = repo ? ticketUrl(repo.slug, key) : null;
  const [read, , kept] = useRead(get, api, (m) => ({ error: m === null ? "The server didn't answer." : m || `desk can't read ${key}.` }), [key, snapshot?.at], { keep: true });
  // Moved to another ticket, the page last drawn stays, inert, until the new ticket's read answers.
  const last = useRef(null);
  const here = !kept && read?.key === key && repo ? { t: read, name, key, api, slug: repo.slug } : null;
  if (here) last.current = here;
  const p = here ?? (kept ? last.current : null);
  const t = p?.t ?? read;
  // Open conversation (the header's button, or o) opens the Start sheet on this ticket beside the page,
  // once the Conversations route exists; Keep reading or Esc closes it, and another ticket starts shut.
  const [starting, setStarting] = useState(false);
  const can = !!(routes.conversations && repo && here && startsOn(key));
  useEffect(() => { setStarting(false); }, [name, key]);
  useEffect(() => {
    if (!can) return undefined;
    const press = (e) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === 'o') { e.preventDefault(); setStarting(true); }
      else if (e.key === 'Escape' && starting) { e.preventDefault(); setStarting(false); }
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [can, starting]);
  // Once the page is here, its PR tab's last-known checks, and a red check's log, are preloaded from
  // what the server holds and the GitHub mirror (preload.js), whichever tab is open: on the PR tab they
  // are drawn while its own read waits on GitHub.
  usePreload(get, here ? [ticketPath(name, key)] : [], snapshot);
  if (!repo) return <p className="p-5 text-sm text-muted-fg">No repo named {name} is set up in desk.</p>;
  const queue = routes.repos ? () => go(`/repos/${p?.slug ?? repo.slug}`) : null;
  if (!p) {
    const unread = { key, repo: name, unread: true, pending: !t?.error };
    return <div className="flex min-h-full flex-col">
      <Header api={api} t={unread} tab={tab} go={go} base={ticketPath(name, key)} queue={queue} />
      {t?.error ? <div className="p-5"><Unanswered error={t.error} retry={() => readAgain(api)} /></div>
        : tab === 'overview' ? <Overview t={unread} queue={queue} />
          : <div className="p-5"><Hold className="h-9 w-full" /></div>}
    </div>;
  }
  const base = ticketPath(p.name, p.key);
  // Opens this ticket's item in the Inbox, drawn only once the Inbox route exists.
  const answer = routes.inbox && here ? () => go(inboxItemPath(repo.slug, key)) : null;
  return (
    <div className="flex min-h-full" inert={!here || undefined} aria-busy={!here || undefined}>
      <div className="flex min-w-0 grow flex-col">
        <Header api={p.api} t={t} tab={TABS.includes(tab) ? tab : 'overview'} go={go} base={base} answer={answer} converse={can ? () => setStarting(true) : null} queue={queue} />
        {tab === 'pr' ? <PrTab t={t} get={get} base={p.api} />
          : tab === 'jira' ? <JiraTab t={t} get={get} base={p.api} answer={answer} />
            : tab === 'cost' ? <CostTab ticket={p.key} get={get} base={p.api} />
            : tab === 'live' ? <WorkerLive key={`${p.slug}/${p.key}`} embedded slug={p.slug} repo={p.name} ticket={p.key} title={t.title} get={get} go={go} Events={Events} />
              : <Overview t={t} go={go} queue={queue} routes={routes} />}
      </div>
      {can && starting && <StartPanel slug={repo.slug} ticket={key} snapshot={snapshot} get={get} go={go} onClose={() => setStarting(false)} />}
    </div>
  );
}
