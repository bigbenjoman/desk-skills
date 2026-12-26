// The Inbox's groups: what one answer settles, a card per action, the one that frees the most first (needs-you's list
// `asks`, ask-groups.mjs inboxAsks). A group's answer is sent once, and ask-groups records it on every member; one
// that is a single item of the list is answered in that item's own detail.
import { useEffect, useRef, useState } from 'react';
import { Afresh, TextLink } from './boards.jsx';
import { useWritesBlocked } from './connection.jsx';
import { Kbd } from './frame.jsx';
import { AnswerCard, shellArg, useAnswerKeys } from './inbox.jsx';
import { mapPath } from './routes.js';
import { Button, clock, WriteButton } from './system.jsx';
import { capital, counted, plural, TICKET_KEY } from './words.js';

// What choosing each answer does, under its name, and what to ask for where it takes words.
const DOES = {
  done: ['You have done it. Desk carries on from there.', 'What did you see?'],
  approve: ['Desk goes ahead with every one.', null],
  waiting: ['Someone else has it now. Each stays open until they are done.', 'Who is it with?'],
  answer: ['Every one gets your words exactly as you write them.', 'What is your answer?'],
  resume: ['Every one gets your words exactly as you write them.', 'What is your answer?'],
  requeue: ['Each goes back to a worker.', null],
  start: ['Each starts once a worker is free.', null],
  reject: ['Each is turned down.', null],
  'not-now': ['Put off with an owner named, as other tickets wait behind it.', 'Who owns it while it is put off?'],
};
// The same for who owns production, which is kept as a setting and sent to no ticket.
const NAMES_OWNER = ['Desk keeps the name as this repo\'s production owner. It runs nothing.', 'Who owns production? Write "me" or a name.'];
const doesOf = (ask, verb) => (ask.act === 'prod-owner' && verb === 'answer' ? NAMES_OWNER : DOES[verb]);
const command = (ask, verb, text) => ['node', '~/.claude/desk/bin/ask-groups.mjs', ...['answer', '--seen', ask.seen, verb, ...(text.trim() ? [text] : [])].map(shellArg)].join(' ');

// The members as a count: "all 4 tickets", or the one by its key.
const everyone = ({ act, members }) => (act === 'prod-owner' ? 'the production owner setting' : members.length === 1 ? members[0].key : `all ${members.length} ${members.every((m) => TICKET_KEY.test(m.key)) ? 'tickets' : 'asks'}`);
export const askSaid = (ask, action) => `${action === 'not-now' ? 'Put off on' : 'Recorded on'} ${everyone(ask)}.`;

// The one line over the groups: how many answers are left and what they cover.
export function askLead(asks, answered) {
  const left = asks.filter((a) => !answered(a)), n = left.length, tickets = left.reduce((sum, a) => sum + a.tickets, 0);
  if (!n) return 'No answers left.';
  if (n < asks.length) return `${counted(n)} answer${n === 1 ? '' : 's'} left, covering ${plural(tickets, 'ticket')}.`;
  return `${counted(n)} answer${n === 1 ? ' covers' : 's cover'} ${plural(tickets, 'ticket')}.${n > 1 ? ' The one that frees the most comes first.' : ''}`;
}

// One group's card, as the approved board draws it: what it frees, what it asks, what desk recommends, and the ways
// on. `answered` is the action it has been answered with, else null; `kept` that an answer was recorded and it is
// still listed.
export function AskCard({ ask, name, on, read, answered, kept = false, busy = false, toggleRead, select, notNow, go, rowRef }) {
  const said = ask.members.slice(0, 3), more = ask.members.length - said.length, one = ask.members.length === 1;
  const root = ask.members.find((m) => m.map), repos = [...new Set(ask.members.flatMap((m) => m.repos))];
  return (
    <li data-ask={ask.seen} aria-label={ask.title} className={`relative flex shrink-0 items-start gap-2.5 rounded-lg border bg-background px-4 py-3.5 ${on ? 'border-foreground shadow-[0_0_0_1px_var(--foreground)]' : 'border-border'}`}>
      <div className="w-12 shrink-0" data-tickets=""><span className="block text-[26px] leading-[1.1] font-semibold tracking-tight tabular-nums">{ask.tickets}</span><span className="text-xs text-muted-fg">{ask.tickets === 1 ? 'ticket' : 'tickets'}</span></div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-h-7 items-center gap-2 text-[13px] font-medium">
          <span data-read={read ? 'read' : 'new'} className="inline-flex h-5.5 shrink-0 items-center rounded border border-border bg-subtle px-1.5 text-xs text-muted-fg">{answered ? 'Answered' : read ? 'Read' : 'New'}</span>
          <span className="min-w-0 truncate">{repos.map((slug, i) => <span key={slug}>{i > 0 && ', '}<TextLink onClick={() => go?.(`/repos/${encodeURIComponent(slug)}`)}>{name(slug)}</TextLink></span>)}</span>
          <Button variant="outline" className="ml-auto" aria-label={`Mark as ${read ? 'unread' : 'read'}: ${ask.title}`} onClick={toggleRead}>Mark as {read ? 'unread' : 'read'}</Button>
        </div>
        <h2 className="m-0 text-[17px] leading-6 font-semibold tracking-tight break-words">{ask.title}</h2>
        {answered ? <p role="status" className="m-0 text-[13px]">{askSaid(ask, answered)}</p> : <>
          <div className="text-[13px] leading-5 break-words text-muted-fg">
            {one ? <p className="m-0 line-clamp-3">{ask.members[0].detail}</p> : said.map((m) => <p key={m.id} className="m-0 line-clamp-1"><span className="font-mono text-xs">{m.label}</span>: {m.detail}</p>)}
            {more > 0 && <p className="m-0">and {more} more</p>}
          </div>
          {ask.price && <p className="m-0 text-[13px] leading-5"><b className="font-semibold">Price:</b> {ask.price}</p>}
          <p className="m-0 text-[13px] leading-5 break-words"><b className="font-semibold">Recommended:</b> {capital(ask.recommendation)}</p>
          {kept && <p role="status" className="m-0 text-[13px] leading-5">Your answer is recorded, and this is still listed.</p>}
        </>}
        <div className="flex flex-wrap items-center gap-2">
          {!answered && <>
            <Button ref={rowRef} variant="primary" data-ask-open="" aria-label={`Review and answer: ${ask.title}`} onClick={select}>Review and answer</Button>
            {ask.put_off && <WriteButton variant="outline" disabled={busy} aria-label={`Not now: ${ask.title}`} onClick={notNow}>Not now</WriteButton>}
          </>}
          {root && <TextLink className={answered ? 'text-[13px]' : 'ml-auto text-[13px]'} aria-label={`See it on the map: ${ask.title}`} onClick={() => go?.(mapPath(root.map, root.id))}>See it on the map<span aria-hidden="true"> →</span></TextLink>}
        </div>
      </div>
    </li>
  );
}

// A group's detail: every member with its own question, then the one answer they all take. `result` is the last
// answer sent, { phase, action, text, out, message, at }; `open(id)` shows one member's own item. `changed` is
// whether the list no longer has this group, so it takes no answer; `off`, new each time, is Not now chosen on its card.
export function AskDetail({ ask, compact, answered, result, changed = false, off = null, send, open, has }) {
  const [chosen, setChosen] = useState(ask.recommended);
  const [text, setText] = useState('');
  useEffect(() => { if (off) setChosen('not-now'); }, [off]);
  const field = useRef(null), blocked = useWritesBlocked();
  const busy = result?.phase === 'busy', failed = ['refused', 'failed', 'nothing'].includes(result?.phase) ? result : null, n = ask.members.length;
  const options = [...ask.answers, ...(ask.put_off?.needs_owner ? [{ verb: 'not-now', needs_text: true, hint: null }] : [])].map((a, i) => ({ id: a.verb, action: a.verb, label: a.verb, run: 'record', n: i + 1, recommended: a.verb === ask.recommended, needs_text: a.needs_text,
    why: doesOf(ask, a.verb)?.[0] ?? null, note: a.hint, ask: doesOf(ask, a.verb)?.[1] ?? undefined }));
  const o = options.find((x) => x.id === chosen) ?? null, words = o?.needs_text ? text : '';
  const why = blocked ?? (!o ? 'Choose an answer first.' : o.needs_text && !text.trim() ? 'Write your answer first.' : null);
  const closed = busy || changed || !!answered, go = () => { if (!why && !closed) send(o.action, words); };
  const { hint, choose, press } = useAnswerKeys({ act: go, why, closed, options, setChosen, blocked: closed });
  // What the list says of it, which sets where each part stands: when that changes, they are drawn afresh.
  const says = JSON.stringify([ask, changed, ask.members.map((m) => m.items.some(has))]);
  const LABEL = 'text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase';
  return (
    <article aria-label={`${ask.title} detail`} data-ask-detail={ask.seen} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-5 pt-3.5 pb-3 text-[12.5px] text-muted-fg">
        <span className="min-w-0 truncate text-[13px] font-semibold text-needs">◆ {ask.title}</span><span key={ask.tickets} className="ml-auto shrink-0">frees {plural(ask.tickets, 'ticket')}</span>
      </header>
      <div className={`min-h-0 flex-1 overflow-auto py-4 ${compact ? 'px-4' : 'px-5'}`}><Afresh by={says} className="flex flex-col gap-4">
        <section className="flex flex-col gap-1" aria-labelledby="ask-members">
          <span id="ask-members" className={LABEL}>Your answer goes to {everyone(ask)}</span>
          <ul aria-labelledby="ask-members" className="flex flex-col">
            {ask.members.map((m) => {
              const item = m.items.find(has);
              return (
                <li key={m.id} data-member={m.key} className="flex items-start gap-3 border-b border-faint py-2 text-[13px] leading-5 last:border-b-0">
                  <div className="min-w-0 flex-1"><span className="font-mono text-[12.5px] font-medium">{m.label}</span><p className="m-0 break-words whitespace-pre-wrap text-muted-fg">{m.detail}</p>
                    {m.answered && !answered && <p className="m-0 text-xs text-done">✓ You answered {m.answered.action} at {clock(m.answered.at)}.</p>}</div>
                  {item && !answered && <Button variant="outline" aria-label={`Open ${m.key} on its own`} onClick={() => open(item)}>Open</Button>}
                </li>
              );
            })}
          </ul>
        </section>
        {answered ? (
          <div role="status" data-ask-answered="" className="flex flex-col gap-1.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
            <span className="font-semibold"><span aria-hidden="true" className="mr-2 text-done">✓</span>{askSaid(ask, answered)}</span>
            {result?.out && <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.out}</pre>}
          </div>
        ) : (
          <section className="flex flex-col gap-2" aria-labelledby="ask-answer">
            <span id="ask-answer" className={LABEL}>Your answer</span>
            {ask.price && <p className="m-0 text-[13px] leading-5"><b className="font-semibold">Price:</b> {ask.price}</p>}
            <p className="m-0 text-[13px] leading-5 break-words"><b className="font-semibold">Recommended:</b> {capital(ask.recommendation)}</p>
            {result?.phase === 'kept' && (
              <div role="status" data-ask-kept="" className="flex flex-col gap-1.5 rounded-lg border border-border bg-subtle px-3.5 py-3 text-[13px] leading-[19px]">
                <span className="font-semibold">Your answer is recorded, and this is still listed:</span>
                <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.out}</pre>
              </div>
            )}
            {changed ? <p data-ask-changed="" className="m-0 text-[13px] text-muted-fg">The list has changed since you answered. Anything still waiting on you is on it as it is now.</p> : !options.length ? <p className="m-0 text-[13px] text-muted-fg">No one answer settles {n === 1 ? 'this' : 'all of these'} from here. {ask.members.some((m) => m.items.some(has)) ? 'Open each one to answer it.' : 'Desk takes it off the list once it sees it done.'}</p> : <>
              <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
                <div role="radiogroup" aria-labelledby="ask-answer" className={`flex flex-col gap-2 ${busy ? 'opacity-60' : ''}`}>
                  {options.map((c) => <AnswerCard key={c.id} c={c} on={chosen === c.id} name={ask.seen} choose={() => choose(c.id)} text={text} setText={setText} press={press} field={field} free={c.note ? capital(c.note) : ''} />)}
                </div>
              </fieldset>
              <div className="mt-1 flex flex-wrap items-center gap-3" data-actions="">
                <span className="inline-flex" title={busy ? undefined : why ?? undefined}>
                  <WriteButton variant="primary" data-place="answer" disabled={!!why || busy} aria-busy={busy || undefined} onClick={go}>
                    {busy ? `Recording on ${everyone(ask)}…` : <>{o ? `Record "${o.label}" on ${everyone(ask)}` : `Record on ${everyone(ask)}`}<span className="ml-2"><Kbd>⏎</Kbd></span></>}
                  </WriteButton>
                </span>
              </div>
              {hint && <p role="status" data-hint="" className="m-0 text-[12.5px] text-needs">{hint}</p>}
              {o && <div data-runs="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={command(ask, o.action, words)}>Runs: {command(ask, o.action, words)}</div>}
            </>}
            {failed && (
              <div role="alert" data-ask-failed="" className="flex flex-col gap-1.5 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px] leading-[19px]">
                <span className="font-semibold"><span aria-hidden="true" className="mr-2 text-fail">×</span>Desk didn't record that on every one. Each line says what happened:</span>
                <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{failed.out || failed.message}</pre>
                {changed && failed.text?.trim() && <p className="m-0 break-words whitespace-pre-wrap">You wrote: {failed.text}</p>}
              </div>
            )}
          </section>
        )}
      </Afresh></div>
    </article>
  );
}
