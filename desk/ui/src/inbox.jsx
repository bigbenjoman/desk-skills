// The Inbox (screen-spec §4): every needs-you item in needs-you's order, each question word for word
// beside its evidence, worked from the keyboard. An answer runs needs-you's own record command through
// desk-ui's record route, the exact command shown under the options as "Runs: …" (and copyable for
// Terminal); e puts the item off at once, with ⌘Z to take it back for 10 s. The items one answer settles
// are one card, by the root that holds the tickets and the action it takes (asks.jsx), above the rest, and
// that answer is recorded on every one through desk-ui's asks route. Of the rest, items needs-you gives one
// cause are answered as a group, one record per checked member in turn; drop takes an inline confirm. A
// park holding a Jira or GitHub write is approved as written (answer.mjs --approve through the answer
// route), and a grant for a whole batch (a base push's approve, merging every green PR) goes only once the
// repo's name is typed. A lever item (from the last Levers build) is answered with levers decide and
// undone with levers undo, through desk-ui's levers route (lever-decision.jsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Afresh, keptOrder, useRepoNames } from './boards.jsx';
import { Icon } from './icons.jsx';
import { AsOf, Hold, isStale, useDelay } from './loading.jsx';
import { useNow } from './usage-figures.js';
import { COMPACT_BELOW, ExternalLink, fullName, Kbd, TicketLink, typing, useWidth, waited } from './frame.jsx';
import { Button, clock, Command, resultOf, TypedConfirm, useCopy, WriteButton } from './system.jsx';
import { GateBlock, writeWords } from './gate.jsx';
import { DRAFT, draftSent, keep, keptList, useKept } from './kept.js';
import { useWritesBlocked } from './connection.jsx';
import { ticketPath } from './routes.js';
import { client, INBOX_KEY, rememberAnswer, ticketUrl, useSaved } from './resources.js';
import { usePreload } from './preload.js';
import { AnswerHelp, Blank, MAX_ANSWER, messageOf, SessionMessage, StartPanel, startsOn } from './conversations.jsx';
import { decideCommand, LeverDetail, runLever, undoCommand } from './lever-decision.jsx';
import { AskCard, AskDetail, askLead } from './asks.jsx';
import { capital } from './words.js';

export const KIND_TIPS = {
  parked: 'A worker stopped to ask you something.',
  session: 'Only an interactive session can do this.',
  spine: "The epic's shared plan needs a decision.",
  plan: 'A plan needs your approval before work starts.',
  triage: 'A new ticket needs sizing or a lane.',
  held: 'Started only when you say so.',
  stopped: 'A worker stopped and needs requeue or drop.',
  handoff: 'A handed-off ticket that no pass starts again.',
  pr: 'A pull request needs a person, often to merge.',
  worktree: "The ticket's folder is in use by something else.",
  'base-push': 'Pushing to the base branch needs your approval.',
  config: "The repo's desk setup is missing a value.",
  templates: 'A PR or ticket template is missing.',
  unset: 'A setting desk needs is unset.',
  reviewer: 'A review gate needs a reviewer.',
  step: 'A step in "your steps" is waiting on you.',
  lever: 'A lever desk is testing needs your decision.',
};
// needs-you says which of an item's actions record refuses without text (needs_text).
const needsText = (item, action) => !!item.actions.find((a) => a.action === action)?.needs_text;
const TEXT_ASKS = { move: 'Which batch should it move to?', promote: 'Which priority should it get?',
  pin: 'Which subscription should it run on? Type default, or its email.', reply: 'What should the reply say?' };
const textAsk = (action) => TEXT_ASKS[action.split(' ')[0]] ?? 'What should the worker do?';
// needs-you as desk-needs-you runs it: installed under ~/.claude/desk/bin, with no command on PATH.
const NEEDS_YOU = ['node', '~/.claude/desk/bin/needs-you.mjs'];
const SETTLE_EVERY_MS = 60 * 1000;
const SORTS = { oldest: 'Oldest first', held: 'Most held behind', repo: 'Repo' };

// An argument as the shell reads it back: bare when it is plain, else in single quotes, inside which
// neither sh nor zsh expands anything (zsh's history expansion of ! included). A leading = is quoted too,
// as zsh expands =word to that command's path.
export const shellArg = (s) => (/^[\w.,:/@%+-][\w.,:/@%+=-]*$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
// The record command for one answer, or null while the text it needs is missing.
export function recordCommand(item, action, text = '') {
  const typed = text.trim();
  if (needsText(item, action) && !typed) return null;
  return [...NEEDS_YOU, ...['record', item.batch, item.key, ...action.split(' '), ...(typed ? [text] : [])].map(shellArg)].join(' ');
}

// Actions the record route does not take here: override and move name an argument of their own, and a
// drop records here only after its two-step confirm, and an action the server marks confirm: 'typed' only
// with the repo's name typed (optionsOf). The first two stay copy-only.
const recordsHere = (item, action) => !['override', 'move'].includes(action.split(' ')[0]);
const isDrop = (item, o) => o?.run === 'record' && o.action === 'drop' && recordsHere(item, 'drop');

// A parked write's approval: answer.mjs --approve, with an answer that adds nothing to the text approved.
const ANSWER_MJS = ['node', '~/.claude/desk/bin/answer.mjs'];
const APPROVED = 'Approved. Post it exactly as shown.';
// The SHA-256 (hex) of the text approved, which the answer route checks against the park's own. The
// window is only ever served from 127.0.0.1, a secure context, so crypto.subtle is there.
const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');
const approveCommand = (item) => [...ANSWER_MJS, ...[item.key, '--approve', APPROVED].map(shellArg)].join(' ');
// A batch grant's command, run on the item's batch queue.
const grantCommand = (grant) => `node ~/.claude/desk/bin/queue.mjs set-batch approved.${grant}=true`;
// A green PR desk may not merge, in a batch whose merge a grant would allow (the list's grants).
const grantsMerge = (item, grants) => item.kind === 'pr' && /:pr-green:$/.test(item.cause ?? '') && grants?.[item.batch]?.merge === 'ask';
const COPY_ONLY = "Desk can't record this one yet. Copy the needs-you command and run it in Terminal.";
// A PR only a person merges: the answer is to merge it on GitHub, then say done. Not one with a step
// before its merge, which needs-you recommends (fix its feedback, resume its red checks).
const MERGE_HOLD = /merge it on GitHub|only a person merges/i;
// Nor one whose clean review Codex never read, which GitHub's merge button does not hold: its question gives
// the command that does.
const NO_CODEX = /ran with no Codex seat|once Codex has read its head/i;
const mergeHold = (item) => item.kind === 'pr' && !NO_CODEX.test(item.question) && item.pr != null && item.actions.some((a) => a.action === 'done')
  && !item.actions.some((a) => a.recommended && a.action !== 'done') && MERGE_HOLD.test(item.question);
const ANSWERS = new Set(['answer', 'resume']);
// needs-you record's words for an answer it took as an instruction to run elsewhere, recording nothing:
// admit and plan-first's open ("nothing recorded."), and a session item's open ("not requeued (…").
const NOTHING_RECORDED = /(^|: )(nothing recorded\.|not requeued \()/;
// A noted item's done records nothing either: "<repo> <key>: noted: …; done records nothing."
const NOTED_DONE = /^\S+ \S+: noted: .*; done records nothing\.$/;
// A put-off needs-you keeps listing while tickets wait behind it: recorded, and still to answer here.
const STILL_LISTED = /It is still listed while/;
const UNDO_MS = 10_000;
const READ_MS = 1000;

// The detail's answer cards: needs-you's actions, each run through record, except a PR merge hold's
// (opening the PR comes first). An action the server marks confirm: 'typed' (a base push's approve),
// and a merge grant for the batch, each ask for the repo's name typed first.
function optionsOf(item, gh, grants) {
  const base = item.actions.map((a) => (a.confirm === 'typed'
    ? { ...a, id: a.action, label: 'approve for this batch', run: 'record', grant: 'base_push' }
    : { ...a, id: a.action, label: a.action, run: 'record', ...(item.kind === 'ask' ? { ask: 'What is your answer?' } : {}) }));
  if (mergeHold(item)) {
    const done = base.find((o) => o.action === 'done');
    const grant = grantsMerge(item, grants) ? [{ id: 'grant-merge', label: 'grant merging for this batch', run: 'grant', grant: 'merge', recommended: false, needs_text: false, note: null,
      why: `Desk merges this PR and every other green PR in ${item.repo}'s batch, now and for the rest of the batch. Asks you to type ${item.repo} first.` }] : [];
    return [
      { id: 'open-pr', label: 'Open PR to merge', run: 'open', url: gh ? `https://github.com/${gh}/pull/${item.pr}` : null, recommended: true, needs_text: false, note: null,
        why: 'Merge it on GitHub, then come back and choose "done". Desk checks the PR before it records.' },
      { ...done, label: 'done: I merged it', recommended: false, why: null, note: null },
      ...grant,
      ...base.filter((o) => o !== done).map((o) => ({ ...o, recommended: false })),
    ];
  }
  return base;
}

// The typed confirmation's words for a batch grant (screen-spec §4.4 state 14). `greens` is how many green
// PRs in the item's batch wait for a merge now.
function confirmCopy(item, o, greens) {
  if (o.grant === 'merge') {
    return { title: `Let desk merge every green PR in ${item.repo}'s batch?`, body: `${greens} PR${greens === 1 ? '' : 's'} now, and any that turn green later in this batch.`,
      keep: 'Keep asking each time', confirm: 'Grant for this batch', runs: grantCommand('merge') };
  }
  return { title: `Let ${item.repo}'s batch push its base without asking?`,
    body: 'The next pass merges the default branch into this batch\'s base and pushes it. Every later sync in this batch then runs without asking, until the batch ends. Config §3 stays "ask" for every other batch.',
    keep: 'Keep asking each time', confirm: 'Approve for this batch', runs: recordCommand(item, o.action) };
}

// The primary button's words for the chosen card.
function primaryLabel(item, o, nextCheckin) {
  const key = item.ticket ?? item.key;
  if (!o) return 'Record answer';
  if (o.run === 'open') return `Open #${item.pr} on GitHub`;
  if (o.run === 'grant') return 'Grant merging for this batch…';
  if (o.grant === 'base_push') return 'Approve for this batch…';
  const verb = o.action.split(' ')[0];
  if (ANSWERS.has(verb)) return `Send answer to ${key}`;
  if (verb === 'start') return `Start ${key}`;
  if (verb === 'requeue') return `Requeue ${key}`;
  if (isDrop(item, o)) return `Drop ${key}…`;
  if (verb === 'not-now') return nextCheckin ? `Put off until ${clock(nextCheckin)}` : `Put off ${key}`;
  return `Record "${o.action}"`;
}

const recordLines = (stdout) => String(stdout ?? '').split('\n').filter((l) => l && !l.startsWith('MESSAGE ')).join('\n');

// How long an item has waited, and whether that is past 3 days (amber) or 7 (red).
export const hoursOf = (item) => (item.since ? (Date.now() - Date.parse(item.since)) / 3_600_000 : (item.waited_s ?? 0) / 3600);
const oldestOf = (items) => items.reduce((a, b) => (hoursOf(b) > hoursOf(a) ? b : a));
export const ageTone = (h) => (h >= 7 * 24 ? 'text-fail' : h >= 3 * 24 ? 'text-needs' : 'text-muted-fg');
export const waitedText = (item) => (item.since ? waited(item.since) : item.waited_s != null ? waited(new Date(Date.now() - item.waited_s * 1000).toISOString()) : '');
// The Inbox's order: production broken first, then the list's own.
export const brokenFirst = (items) => [...items.filter((i) => i.production_broken), ...items.filter((i) => !i.production_broken)];

// A repo's snapshot row, by the name needs-you gives it.
const repoOf = (snapshot, name) => (snapshot?.repos ?? []).find((r) => r.name === name) ?? null;
const ghRepo = (r) => (r?.slug ? fullName(r.slug) : null);

// Ticket keys, PR numbers and commit SHAs in a question, each a link by the link rule (§1.6).
const TOKENS = /(PR #\d+|#\d+\b|\b[A-Z][A-Z0-9]+-\d+\b|(?<![\w./-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![\w/-]))/g;
function Linked({ text, repo }) {
  const gh = ghRepo(repo);
  return String(text).split(TOKENS).map((part, i) => {
    if (i % 2 === 0) return part;
    const pr = /#(\d+)$/.exec(part);
    if (pr) return <ExternalLink key={i} text={part} url={gh ? `https://github.com/${gh}/pull/${pr[1]}` : null} where="GitHub" />;
    if (/^[A-Z]/.test(part)) return <TicketLink key={i} ticket={part} browse={repo?.jira_browse ?? null} />;
    return <ExternalLink key={i} text={part} url={gh ? `https://github.com/${gh}/commit/${part}` : null} where="GitHub" />;
  });
}


function Kind({ kind }) {
  return (
    <span title={KIND_TIPS[kind] ?? undefined}
      className="inline-flex h-[18px] shrink-0 items-center rounded px-[5px] font-mono text-[11px] leading-none font-medium text-muted-fg bg-muted">{kind}</span>
  );
}
function Ring() {
  return <Hold className="size-3" />;
}
const Bar = ({ w = '100%', h = 12 }) => <Hold className="block" style={{ width: w, height: h }} />;

// A row's accessible name: its key and the first line of its need. macOS reads a listbox option as
// untitled static text, so each row is a named button that computer use and VoiceOver can press.
const rowName = (item) => `${item.ticket ?? item.key}: ${String(item.question ?? '').split('\n')[0]}`;

const offDate = (at) => at ? new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'when its inputs change';
const offDay = (at) => at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '—';
// One put-off item, a quiet 36 px row under the cards: ◇ · key · kind · question · repo · the day it comes
// back. In a compact window its kind and repo go on a second line under the question, in the same height.
function PutOffRow({ item, on, tab, compact, pad, select, rowRef }) {
  const question = 'truncate text-muted-fg';
  return (
    <li className="flex shrink-0 flex-col">
      <div role="button" aria-label={rowName(item)} aria-current={on || undefined} ref={rowRef} tabIndex={tab ? 0 : -1} data-item={item.id} onClick={select}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } }}
        className={`relative flex h-9 cursor-default items-center gap-2 border-b border-faint text-[13px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--focus)] ${pad}
          ${on ? 'bg-muted before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground' : 'hover:bg-muted/55'}`}>
        <span aria-hidden="true" className="w-3 text-center text-muted-fg">◇</span>
        <span className="shrink-0 font-mono text-[12.5px] font-medium">{item.ticket ?? item.key}</span>
        {!compact && <Kind kind={item.kind} />}
        {compact ? (
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={`${question} leading-4`}>{item.question}</span>
            <span className="truncate text-[11px] leading-[14px] text-muted-fg" data-kind-repo="">{item.kind} · {item.repo}</span>
          </span>
        ) : <span className={`min-w-0 flex-1 ${question}`}>{item.question}</span>}
        {!compact && <span className="shrink-0 text-xs text-muted-fg" data-repo="">{item.repo}</span>}
        <span data-back="" className="w-[62px] shrink-0 text-right font-mono text-xs font-medium text-muted-fg tabular-nums">{offDay(item.until)}</span>
      </div>
    </li>
  );
}

// A card's heading and the text under it: the question's first sentence where it is a short one, else its
// first line. Together they are the whole question.
export function headline(question) {
  const text = String(question ?? '').trim();
  const [, head, rest] = /^([^\n]{12,90}?[.?!])\s+(\S[\s\S]*)$/.exec(text) ?? /^([^\n]*)\n\s*([\s\S]*)$/.exec(text) ?? [null, text, ''];
  return { head, rest };
}

// The items marked read, by question (questionKey), kept on this computer only: a mark changes nothing in
// needs-you, so the item stays listed and still waits. The newest READ_MAX are kept.
const READ = 'desk:inbox-read';
const READ_MAX = 500;
function useReadMarks() {
  const [read, setRead] = useState(() => new Set(keptList(READ)));
  const toggle = (item) => {
    const next = new Set(read);
    if (!next.delete(questionKey(item))) next.add(questionKey(item));
    keep('localStorage', READ, JSON.stringify([...next].slice(-READ_MAX)));
    setRead(next);
  };
  return [(item) => read.has(questionKey(item)), toggle];
}

// One item's card: New or Read · repo · key · PR · kind · held behind · waited, its question, and the ways
// on from it. The card's text is one button, which opens the item; its own buttons follow it.
function Card({ item, on, read, toggleRead, select, converse, health, rowRef }) {
  const { head, rest } = headline(item.question);
  const key = item.ticket ?? item.key;
  const broken = item.production_broken;
  return (
    <li data-card={item.id} className={`relative flex shrink-0 flex-col rounded-lg border ${broken ? 'border-fail-bd bg-fail-bg' : on ? 'border-foreground bg-background' : 'border-border bg-background'}
      ${on ? 'shadow-[0_0_0_1px_var(--foreground)]' : ''}`}>
      <div role="button" aria-label={rowName(item)} aria-current={on || undefined} ref={rowRef} tabIndex={on ? 0 : -1} data-item={item.id} onClick={select}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } }}
        className={`flex cursor-default flex-col gap-2 rounded-lg px-4 pt-3.5 pb-3 outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:shadow-[inset_0_0_0_2px_var(--focus)] ${broken ? 'bg-fail-bg' : ''}`}>
        <span className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 pr-30 text-[13px] font-medium">
          {broken && <span aria-hidden="true" className="font-semibold text-fail">!</span>}
          <span data-read={read ? 'read' : 'new'} className="inline-flex h-5.5 items-center rounded border border-border bg-subtle px-1.5 text-xs font-medium text-muted-fg">{read ? 'Read' : 'New'}</span>
          <span data-repo="">{item.repo}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono text-[12.5px]">{key}</span>
          {item.pr != null && <span className="font-mono text-xs text-muted-fg">#{item.pr}</span>}
          <Kind kind={item.kind} />
          {item.behind > 0 && <span className="font-mono text-xs text-muted-fg" title={`${item.behind} held behind it`}>⧗ {item.behind}</span>}
          <span data-waited="" title="How long it has waited" className={`font-mono text-xs tabular-nums ${ageTone(hoursOf(item))}`}>{waitedText(item)}</span>
        </span>
        <span className="line-clamp-2 text-[17px] leading-6 font-semibold tracking-tight break-words">{head}</span>
        {rest && <span className="line-clamp-2 text-[13px] leading-5 break-words text-muted-fg">{rest}</span>}
      </div>
      <Button variant="outline" className="absolute top-3.5 right-4" aria-label={`Mark as ${read ? 'unread' : 'read'}: ${key}`} onClick={toggleRead}>Mark as {read ? 'unread' : 'read'}</Button>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5">
        <Button variant="primary" aria-label={`Review ${item.ticket ? 'ticket' : 'item'}: ${key}`} onClick={select}>Review {item.ticket ? 'ticket' : 'item'}</Button>
        {converse && <Button variant="outline" aria-label={`Open conversation: ${key}`} onClick={converse}>Open conversation</Button>}
        {health && <Button variant="ghost" className="ml-auto px-0! hover:bg-transparent! hover:underline" aria-label={`Health →: ${key}`} onClick={health}>Health →</Button>}
      </div>
    </li>
  );
}

function Alert({ icon = '!', children, action }) {
  return (
    <div role="alert" className="flex gap-2.5 rounded-lg border border-needs-bd bg-needs-bg px-3.5 py-3 text-[13px] leading-[19px]">
      <span aria-hidden="true" className="font-semibold text-needs">{icon}</span>
      <div className="flex min-w-0 grow flex-col gap-2">{children}</div>
      {action}
    </div>
  );
}

// A put-off item's detail, as the board "Inbox: viewing put-off items" draws it.
function PutOffDetail({ item, result, bringBack }) {
  return (
    <article aria-label={`${item.key} detail`} className="flex min-h-0 flex-col gap-3.5 overflow-auto p-5">
      <div className="flex items-center gap-2" data-off-head="">
        <span aria-hidden="true" className="text-muted-fg">◇</span>
        <span className="font-mono text-sm font-medium">{item.ticket ?? item.key}</span>
        <Kind kind={item.kind} />
        <span className="ml-auto text-xs text-muted-fg">{item.repo}</span>
      </div>
      <h2 className="text-[15px] leading-[22px] font-medium break-words whitespace-pre-wrap">{item.question}</h2>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-subtle px-3.5 py-3" data-off-panel="">
        <p className="text-[13px] leading-[19px] text-muted-fg">Put off {offDate(item.put_off_at)}. Comes back {offDate(item.until)}, or sooner if its inputs change.</p>
        {['failed', 'refused'].includes(result?.phase) && <Alert>{result.message}</Alert>}
        <div><WriteButton variant="primary" aria-keyshortcuts="e" disabled={result?.phase === 'busy'} onClick={() => bringBack(item)}>Bring back<span aria-hidden="true" className="ml-2"><Kbd>E</Kbd></span></WriteButton></div>
      </div>
    </article>
  );
}

function Select({ label, value, onChange, options, className = '' }) {
  return (
    <label className="inline-flex items-center">
      <span className="sr-only">{label}</span>
      <select data-place={`filter-${label}`} value={value} onChange={(e) => onChange(e.target.value)}
        className={`h-8 rounded-md border border-border bg-background pr-7 pl-2.5 text-[13px] font-medium ${className}`}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

// The Inbox's tabs: every item, then one repo's, each with how many it holds. `repos` is [name, count]. A
// count keeps room for three digits, read or not, so one that arrives or grows moves no tab after it.
function RepoTabs({ value, onChange, repos }) {
  const tab = (name, label, count = null) => (
    <button key={name} type="button" data-place={`filter-repo-${name}`} aria-current={value === name || undefined} onClick={() => onChange(name)}
      className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 py-2.5 text-[13px] font-medium focus-visible:-outline-offset-2 ${value === name ? 'border-primary text-foreground' : 'border-transparent text-muted-fg hover:text-foreground'}`}>
      {label}{count}
    </button>
  );
  return (
    <nav aria-label="Repos" className="flex gap-6 overflow-x-auto border-b border-border whitespace-nowrap">
      {tab('', 'All items')}
      {repos.map(([name, n]) => tab(name, name, <> <span data-count="" className="min-w-[3ch] text-left font-normal text-muted-fg tabular-nums">{n}</span></>))}
    </nav>
  );
}

// The detail's tabs: in Compact every tab after the third sits under More.
const COMPACT_TABS = 3;
export function Tabs({ tabs, compact, first = tabs[0]?.id, picked }) {
  const [on, setOnRaw] = useState(first);
  const setOn = (id) => { setOnRaw(id); picked?.(id); };
  const [more, setMore] = useState(false);
  const shown = compact && tabs.length > COMPACT_TABS ? tabs.slice(0, COMPACT_TABS) : tabs;
  const rest = tabs.filter((t) => !shown.includes(t));
  const cur = tabs.find((t) => t.id === on) ?? tabs[0];
  const tab = (t) => (
    <button key={t.id} type="button" role="tab" data-place={`tab-${t.id}`} aria-selected={cur.id === t.id} onClick={() => { setOn(t.id); setMore(false); }}
      className={`-mb-px h-8 border-b-2 px-2.5 text-[13px] font-medium ${cur.id === t.id ? 'border-foreground text-foreground' : 'border-transparent text-muted-fg'}`}>{t.label}</button>
  );
  return (
    <div className="flex flex-col gap-2.5">
      <div role="tablist" className="relative flex items-end gap-1 border-b border-border">
        {shown.map(tab)}
        {rest.length > 0 && (
          <span className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((x) => !x)}
              className={`-mb-px h-8 border-b-2 px-2.5 text-[13px] font-medium ${rest.includes(cur) ? 'border-foreground text-foreground' : 'border-transparent text-muted-fg'}`}>More ▾</button>
            {more && (
              <div role="menu" className="absolute top-9 left-0 z-10 flex min-w-40 flex-col rounded-md border border-border bg-popover p-1 shadow-md">
                {rest.map((t) => <button key={t.id} type="button" role="menuitem" onClick={() => { setOn(t.id); setMore(false); }} className="rounded px-2 py-1.5 text-left text-[13px] hover:bg-muted">{t.label}</button>)}
              </div>
            )}
          </span>
        )}
      </div>
      <div role="tabpanel" className="text-[13px] text-muted-fg">{cur.body}</div>
    </div>
  );
}

function CopyCommand({ command, why }) {
  const [copied, copy] = useCopy();
  return (
    <span className="inline-flex" title={command ? undefined : why}>
      <button type="button" disabled={!command} onClick={() => copy(command)}
        className="text-[12.5px] font-medium text-foreground underline decoration-ring underline-offset-2 disabled:text-muted-fg disabled:no-underline">
        {copied ? 'Copied' : 'Copy needs-you command'}
      </button>
    </span>
  );
}

function DetailSkeleton() {
  return (
    <div aria-busy="true" data-skeleton="detail" className="flex flex-col">
      <div className="flex flex-col gap-2 border-b border-border px-5 pt-3.5 pb-3"><Bar w="60%" /><Bar w="85%" h={16} /></div>
      <div className="flex flex-col gap-4 px-5 py-4">
        <Bar w="30%" h={10} />
        <div className="flex flex-col gap-2">{['100%', '96%', '92%', '60%'].map((w) => <Bar key={w} w={w} h={14} />)}</div>
        {[1, 2, 3].map((n) => (
          <div key={n} className="flex gap-2.5 rounded-lg border border-border p-3"><Bar w="16px" h={16} /><div className="flex grow flex-col gap-1.5"><Bar w="40%" /><Bar w="80%" h={10} /></div></div>
        ))}
      </div>
    </div>
  );
}

// The note under the action bar for a record that leaves the question open: exit 10 (nothing changed),
// a put-off needs-you still lists (kept), exit 11 (needs-you refused it), or any other failure, each
// with what the command or the server said.
// Any other phase shows nothing here.
const OUTCOMES = new Set(['nothing', 'kept', 'refused', 'failed']);
function Outcome({ result, again }) {
  if (!result || !OUTCOMES.has(result.phase)) return null;
  if (result.phase === 'nothing' || result.phase === 'kept') {
    return (
      <div role="status" data-outcome={result.phase} className="flex flex-col gap-1.5 rounded-lg border border-border bg-subtle px-3.5 py-3 text-[13px] leading-[19px]">
        <span className="font-semibold">{result.phase === 'kept' ? 'Recorded, and still listed:' : 'Nothing changed:'}</span>
        <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.out}</pre>
      </div>
    );
  }
  const refused = result.phase === 'refused';
  return (
    <div role="alert" data-outcome={result.phase} className="flex gap-2.5 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px] leading-[19px]">
      <span aria-hidden="true" className="font-semibold text-fail">×</span>
      <div className="flex min-w-0 grow flex-col gap-1.5">
        <span className="font-semibold">{refused ? "Desk didn't record that" : "Desk couldn't record that"}{result.posts ? '. Nothing was posted.' : ''}</span>
        <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.out || result.message}</pre>
        <div className="mt-1"><Button variant="outline" onClick={again}>Choose another answer</Button></div>
      </div>
    </div>
  );
}

// The next item, as a recorded or vanished item's detail offers it, with j.
function NextCard({ next }) {
  return (
    <div data-next="" className="flex flex-col gap-1.5 rounded-lg border border-border px-3.5 py-3">
      <span className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Next:</span>
      {next ? (
        <div className="flex items-center gap-2 text-[13px]">
          <span aria-hidden="true" className="text-needs">◆</span>
          <span className="font-mono font-medium">{next.ticket ?? next.key}</span>
          <span className="min-w-0 flex-1 truncate">{String(next.question).split('\n')[0]}</span>
          <Kbd>j</Kbd>
        </div>
      ) : <span className="text-[13px] text-muted-fg">Nothing else needs you right now.</span>}
    </div>
  );
}

// What the detail shows once Desk recorded the item (exit 0): the question collapses to what was sent.
function Recorded({ item, result, next, nextPass }) {
  const key = item.ticket ?? item.key;
  const at = clock(result.at);
  const answer = ANSWERS.has(result.action.split(' ')[0]);
  const dropped = result.action === 'drop';
  const message = messageOf(result.out);
  const lines = recordLines(result.out);
  if (result.already === 'settled') {
    return (
      <div className="flex flex-col gap-3" data-recorded="" data-settled="">
        <div role="status" className="flex gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
          <span aria-hidden="true" className="font-semibold text-done">✓</span>
          <span className="font-semibold">{key} was already settled elsewhere, so there was nothing to record.</span>
        </div>
        <NextCard next={next} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-recorded="">
      <div role="status" className="flex gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
        <span aria-hidden="true" className="font-semibold text-done">✓</span>
        <div className="flex flex-col">
          <span className="font-semibold">{answer ? `Answer sent to ${key} at ${at}.`
            : dropped ? `Dropped ${key} at ${at}. Its worktree was removed. /desk-admit brings it back.`
              : `Recorded: ${result.action} for ${key} at ${at}.`}</span>
          {answer && <span>{nextPass ? `The worker picks it up at the next pass (${clock(nextPass)}).` : 'The worker picks it up at the next pass.'}</span>}
        </div>
      </div>
      {lines && <pre data-record-line="" className="m-0 rounded-md border border-border bg-subtle px-3 py-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">{lines}</pre>}
      {message && <SessionMessage message={message} />}
      <NextCard next={next} />
      <p className="text-[12.5px] text-muted-fg">Desk doesn't move on by itself, so you read each question before you answer it.</p>
    </div>
  );
}

// What the detail shows once an approval went through (exit 0): the question and the text approved stay,
// read only, with what happens next and the command's own lines, which say the ticket stays parked.
function Approved({ item, result, next }) {
  const lines = recordLines(result.out);
  return (
    <div className="flex flex-col gap-3" data-approved="">
      <div role="status" className="flex gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
        <span aria-hidden="true" className="font-semibold text-done">✓</span>
        <span><span className="font-semibold">Approved at {clock(result.at)}.</span>
          {item.approve ? ' The worker posts exactly this text at its next pass.' : ''}</span>
      </div>
      {lines && <pre data-record-line="" className="m-0 rounded-md border border-border bg-subtle px-3 py-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">{lines}</pre>}
      <NextCard next={next} />
    </div>
  );
}

// A batch grant that went through: what it set, as the command said it.
function Granted({ item, result }) {
  return (
    <div role="status" data-granted="" className="flex flex-col gap-1.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
      <span className="font-semibold"><span aria-hidden="true" className="mr-2 text-done">✓</span>Merging granted for {item.repo}'s batch at {clock(result.at)}.</span>
      {result.out && <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{result.out}</pre>}
    </div>
  );
}

// An item a refresh dropped while it was open, that Desk did not record: answered in Terminal or
// another window (its line in needs-you's records log), or settled by itself.
function Gone({ gone, next, step }) {
  const key = gone.item.ticket ?? gone.item.key;
  return (
    <div data-gone="" className="flex flex-col items-start gap-3 p-7">
      <p className="flex items-center gap-2 text-[15px] font-semibold">
        <span aria-hidden="true" className="text-done">✓</span>
        {gone.entry ? `${key} was answered elsewhere at ${clock(gone.entry.at)}.` : `${key} left the list at ${clock(gone.at)}.`}
      </p>
      {gone.entry?.line
        ? <pre className="m-0 w-full rounded-md border border-border bg-subtle px-3 py-2 font-mono text-[12.5px] break-words whitespace-pre-wrap">{gone.entry.line}</pre>
        : <p className="text-[13px] text-muted-fg">needs-you no longer lists it: it was answered elsewhere or settled by itself.</p>}
      {next && <Button variant="outline" onClick={() => step(1)} aria-label="Next item (j)" title="Next item · j">Next item <span className="ml-1.5"><Kbd>j</Kbd></span></Button>}
    </div>
  );
}

// A question's own key for its kept answer: an item parked again with a new question starts empty. A lever's
// item is named by its oldest question, so any asked since are part of its key.
const questionKey = (item) => {
  let h = 0;
  const since = (item.asks ?? []).slice(0, -1).map((q) => q.at).join(' ');
  for (const c of `${item.question ?? ''}${since}`) h = (Math.imul(h, 31) + c.codePointAt(0)) | 0;
  return `${item.id}:${(h >>> 0).toString(36)}`;
};

// A detail's keys, and the hint beside its answer: ⏎ presses (except on a button, link or text field), and while
// not `blocked` a number key chooses its card; `more` takes any other key. A press answers (`act`, or `why` it
// cannot, as the hint) only once the question has been read, which is a second after it opened and once it is
// `seen`; before that it says so, after `unread` has run. While `closed` it does nothing.
export function useAnswerKeys({ act, why, closed, seen = true, unread, options, setChosen, blocked, more }) {
  const [hint, setHint] = useState(null);
  const opened = useRef(Date.now());
  const choose = (id) => { setChosen(id); setHint(null); };
  const press = () => {
    if (closed) return;
    if (Date.now() - opened.current < READ_MS || !seen) { unread?.(); setHint('Read the question first, then press ⏎.'); return; }
    setHint(why);
    act();
  };
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Enter') {
        const t = e.target, tag = t?.tagName ?? '';
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || t?.isContentEditable) return;
        if (/^(BUTTON|A|TEXTAREA|SELECT)$/.test(tag) || (tag === 'INPUT' && t.type !== 'radio')) return;
        e.preventDefault();
        press();
        return;
      }
      if (blocked || typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const n = /^[1-9]$/.test(e.key) ? options.find((x) => x.n === Number(e.key)) : null;
      if (n) { e.preventDefault(); choose(n.id); }
      more?.(e);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return { hint, setHint, choose, press };
}

// One answer card: its radio, label, Recommended, number key and why, and the text its action asks for
// once chosen (⌘⏎ presses from it). `name` names the radio group; `free` is the text field's placeholder
// where the action names none of its own.
export function AnswerCard({ c, on, name, choose, text, setText, press, field, free }) {
  return (
    <label className={`flex cursor-default gap-3 rounded-lg border bg-background px-3 py-2.5 ${on ? 'border-foreground shadow-[0_0_0_1px_var(--foreground)]' : 'border-border'}`}>
      <input type="radio" name={`answer ${name}`} value={c.id} checked={on} onChange={choose} className="mt-0.5 size-4 accent-foreground" />
      <div className="flex min-w-0 grow flex-col">
        <span className="flex items-center gap-2 text-[13.5px] font-medium">
          {c.run === 'open' ? <span aria-hidden="true" className="text-muted-fg">↗</span> : null}
          {c.label}
          {c.recommended && <span className="rounded-md border border-border px-1.5 text-[11px] font-medium text-foreground">Recommended</span>}
          <span className="ml-auto">{c.n != null && <Kbd>{c.n}</Kbd>}</span>
        </span>
        {(c.why ?? c.note) && <span className="mt-0.5 text-[13px] leading-[18px] text-muted-fg">{c.why ?? c.note}</span>}
        {on && c.needs_text && (
          <span className="mt-2.5 flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground" id={`text-${name}`}>{c.ask ?? textAsk(c.action)}</span>
            <textarea ref={field} data-place="answer-text" aria-labelledby={`text-${name}`} value={text} maxLength={MAX_ANSWER} rows={3}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.currentTarget.blur();
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); press(); }
              }}
              placeholder={TEXT_ASKS[c.action.split(' ')[0]] ? (c.note ?? '') : free}
              className="rounded-md border border-input bg-background px-2.5 py-2 text-[13px]" />
            <AnswerHelp length={text.length} />
          </span>
        )}
      </div>
    </label>
  );
}

// A drop's second step, in place of the action bar: Keep is focused (Detail's Esc keeps it too).
function DropConfirm({ name, busy, keep, drop }) {
  const keepRef = useRef(null);
  useEffect(() => { keepRef.current?.focus(); }, []);
  return (
    <div role="group" aria-label={`Confirm dropping ${name}`} data-confirm="drop"
      className="mt-1 flex flex-col gap-2.5 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px] leading-[19px]">
      <p>Drop {name}? This deletes it from the batch and removes its worktree. It can't be undone. To bring it back, run /desk-admit.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button ref={keepRef} variant="outline" disabled={busy} onClick={keep}>Keep {name}</Button>
        <WriteButton variant="destructive" disabled={busy} aria-busy={busy || undefined} onClick={drop}>
          {busy ? <><Ring /><span className="ml-1.5">Dropping {name}…</span></> : `Drop ${name}`}
        </WriteButton>
      </div>
    </div>
  );
}

function Detail({ item, snapshot, compact, step, result, record, approve, grant, grants, greens, next, nextPass, nextCheckin, converse, openTicket }) {
  const [chosen, setChosenRaw] = useKept(`inbox:chosen:${questionKey(item)}`, null);
  const [confirm, setConfirm] = useState(false);
  const [text, setText] = useKept(`${DRAFT}${questionKey(item)}`, '');
  const setChosen = (id) => { setChosenRaw(id); setConfirm(false); };
  // A park holding a write is approved as written, unless answered instead.
  const [instead, setInstead] = useState(false);
  // The option whose typed confirmation is open.
  const [asking, setAsking] = useState(null);
  const [focusOptions, setFocusOptions] = useState(false);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  const blocked = useWritesBlocked();
  const field = useRef(null);
  const question = useRef(null);
  const article = useRef(null);
  const repo = repoOf(snapshot, item.repo);
  const gh = ghRepo(repo);
  const ticket = item.ticket;
  const jira = ticket && repo?.jira_browse ? `${repo.jira_browse}${ticket}` : null;
  // A number key only chooses: drop's selects it, and the drop itself waits for the confirm.
  const options = optionsOf(item, gh, grants).map((o, i) => ({ ...o, n: i + 1 }));
  const recommended = options.some((o) => o.recommended);
  const o = options.find((x) => x.id === chosen) ?? null;
  const busy = result?.phase === 'busy';
  const done = result?.phase === 'done';
  // A recorded answer is sent: a reload from the confirmation brings none of it back.
  useEffect(() => { if (done) { setChosen(null); setText(''); } }, [done, setChosen, setText]);
  const gate = !!item.approve && !instead;
  const approved = done && result.approving;

  useEffect(() => {
    if (!focusOptions) return;
    setFocusOptions(false);
    const radios = [...(article.current?.querySelectorAll('input[type="radio"]') ?? [])];
    (radios.find((r) => r.checked) ?? radios[0])?.focus();
  }, [focusOptions]);

  // What the item says, which sets where each part under its question stands: when the list read again says
  // something new, they are drawn afresh. The answer chosen, its text and the tab picked are kept outside it.
  const says = JSON.stringify([item.question, item.note, item.approve, item.actions, item.pr, grants, gh, jira, !!converse, nextCheckin]);
  const tabOn = useRef(undefined);
  const wait = waitedText(item);
  // The question counts as read once any of it has been on screen.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !question.current) return undefined;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); });
    io.observe(question.current);
    return () => io.disconnect();
  }, [says]);

  const typed = o?.needs_text ? text : '';
  const command = gate ? null : o?.run === 'record' ? recordCommand(item, o.action, typed) : null;
  const unfound = `Desk can't find ${item.repo} among its repos, so it can't record this.`;
  // The keyboard's answer stops where the buttons do: writes are off for all but opening the PR.
  const why = blocked && (gate || o?.run !== 'open') ? blocked
    : gate ? (!repo?.slug ? unfound : null)
    : !o ? 'Choose an answer first.'
      : o.needs_text && !text.trim() ? 'Say what to do first.'
        : o.run === 'record' && !recordsHere(item, o.action) ? COPY_ONLY
          : (o.run === 'record' || o.run === 'grant') && !repo?.slug ? unfound
            : o.run === 'open' && !o.url ? `${item.repo} has no GitHub repo set, so Desk can't open the PR.` : null;
  const act = () => {
    if (why || busy || done || confirm) return;
    if (gate) { approve(item); return; }
    if (!o) return;
    if (o.run === 'open') window.desk?.openExternal?.(o.url);
    else if (o.grant) setAsking(o);
    else if (isDrop(item, o)) setConfirm(true);
    else record(item, o, o.needs_text ? text : undefined);
  };
  // Keep, or Esc: nothing is dropped, and the focus goes back to the drop card.
  const keep = () => {
    setConfirm(false);
    requestAnimationFrame(() => article.current?.querySelector('input[type="radio"][value="drop"]')?.focus());
  };
  const drop = () => { if (!busy) record(item, o, undefined).finally(() => setConfirm(false)); };
  // Back to the options, which a park holding a write shows only once it is answered instead.
  const again = () => { setInstead(true); setFocusOptions(true); };

  // While a typed confirmation is open, its own keys are the only ones; a park's write takes no number key.
  const { hint, setHint, choose, press } = useAnswerKeys({ act, why, closed: busy || done || confirm || !!asking, seen, unread: () => question.current?.scrollIntoView?.({ block: 'nearest' }),
    options, setChosen, blocked: busy || confirm || gate || !!asking,
    more: (e) => { if (!asking && e.key === 'a' && field.current) { e.preventDefault(); field.current.focus(); } } });
  // Esc during the confirm keeps the ticket wherever the focus is, before the Inbox reads it as leaving.
  useEffect(() => {
    if (!confirm) return undefined;
    const esc = (e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); keep(); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  });
  const decisions =item.actions.filter((a) => a.action.startsWith('override ') && a.note);
  const tabs = [
    { id: 'pr', label: 'PR & CI', body: item.pr != null
      ? <p><ExternalLink text={`PR #${item.pr}`} url={gh ? `https://github.com/${gh}/pull/${item.pr}` : null} where="GitHub" /> · ⌘-click to open it on GitHub.</p>
      : <p>{ticket ?? item.key} has no pull request yet.</p> },
    { id: 'jira', label: 'Jira', body: jira
      ? <p><TicketLink ticket={ticket} browse={repo.jira_browse} /> · ⌘-click to open it in Jira.</p>
      : <p>{ticket ? `${item.repo} has no Jira site set, so ${ticket} has no Jira page here.` : 'This item is not a ticket.'}</p> },
    { id: 'decisions', label: decisions.length ? `Decisions (${decisions.length})` : 'Decisions', body: decisions.length
      ? <ul className="flex flex-col gap-1">{decisions.map((d) => <li key={d.action}>{d.note}</li>)}</ul>
      : <p>No decisions taken on {ticket ?? item.key} that you can override.</p> },
  ];

  return (
    <article ref={article} aria-label={`${item.key} detail`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1.5 border-b border-border px-5 pt-3.5 pb-3">
        {/* Two lines whatever it says, so a wait or a held count that arrives moves nothing under it. */}
        <div className="flex items-start gap-2 text-[12.5px] whitespace-nowrap text-muted-fg">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`shrink-0 font-mono text-[13px] font-semibold ${item.production_broken ? 'text-fail' : 'text-needs'}`}>
                {item.production_broken ? '!' : '◆'} {ticket ? <TicketLink ticket={ticket} browse={repo?.jira_browse ?? null} open={openTicket} /> : item.key}
              </span>
              <Kind kind={item.kind} />
              <span className="min-w-0 truncate" title={item.repo}>{item.repo}</span>
            </div>
            <div className="flex items-center gap-2">
              <span>waited {wait}</span>
              {item.behind > 0 && <span key={wait}>· ⧗ {item.behind} behind</span>}
            </div>
          </div>
          <button type="button" aria-label="Previous item (k)" title="Previous item · k" onClick={() => step(-1)} className="flex size-7 items-center justify-center rounded-md hover:bg-muted">‹</button>
          <button type="button" aria-label="Next item (j)" title="Next item · j" onClick={() => step(1)} className="flex size-7 items-center justify-center rounded-md hover:bg-muted">›</button>
        </div>
      </header>
      <div className={`min-h-0 flex-1 overflow-auto py-4 ${compact ? 'px-4' : 'px-5'}`}><Afresh by={says} className="flex flex-col gap-4">
        {done && !approved ? <Recorded item={item} result={result} next={next} nextPass={nextPass} /> : <>
        <section className="flex flex-col gap-2" aria-labelledby="needs-answer">
          <span id="needs-answer" className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Needs your answer</span>
          <div ref={question} data-question="" className="max-w-[60ch] rounded-r-md border-l-[3px] border-needs-solid bg-needs-bg py-3 pr-4 pl-[15px] text-[15px] leading-6 break-words whitespace-pre-wrap">
            <Linked text={item.question} repo={repo} />{item.note ? <> <Linked text={item.note} repo={repo} /></> : null}
          </div>
        </section>
        {item.approve && <GateBlock approve={item.approve} locked={busy && gate} />}
        {approved ? <Approved item={item} result={result} next={next} /> : gate ? (
        <section className="flex flex-col gap-2" aria-label="Approve the exact text">
          <div className="mt-1 flex flex-wrap items-center gap-3" data-actions="">
            <span className="inline-flex" title={busy ? undefined : (why ?? undefined)}>
              <WriteButton variant="primary" disabled={!!why || busy} aria-busy={busy || undefined} onClick={act}>
                {busy ? <><Ring /><span className="ml-1.5">Approving…</span></> : <>Approve this {writeWords(item.approve)}<span className="ml-2"><Kbd>⏎</Kbd></span></>}
              </WriteButton>
            </span>
            <Button variant="outline" disabled={busy} onClick={() => { setInstead(true); setHint(null); }}>Answer instead…</Button>
          </div>
          {hint && <p role="status" data-hint="" className="text-[12.5px] text-needs">{hint}</p>}
          <div data-runs="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={approveCommand(item)}>Runs: {approveCommand(item)}</div>
          <Outcome result={result} again={again} />
        </section>
        ) : (
        <section className="flex flex-col gap-2" aria-labelledby="your-answer">
          <span id="your-answer" className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Your answer</span>
          {!recommended && <p className="text-[13px] text-muted-fg">No recommendation: this needs something only you know.</p>}
          <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
          <div role="radiogroup" aria-labelledby="your-answer" className={`flex flex-col gap-2 ${busy ? 'opacity-60' : ''}`}>
            {options.map((c) => (
              <AnswerCard key={c.id} c={c} on={chosen === c.id} name={item.id} choose={() => choose(c.id)}
                text={text} setText={setText} press={press} field={field} free="Say what to do, in the worker's terms. It's passed on word for word." />
            ))}
          </div>
          </fieldset>
          {confirm && isDrop(item, o) ? <DropConfirm name={ticket ?? item.key} busy={busy} keep={keep} drop={drop} /> : (
          <div className="mt-1 flex flex-wrap items-center gap-3" data-actions="">
            <span className="inline-flex" title={busy ? undefined : (why ?? undefined)}>
              {o?.run === 'open'
                ? <Button variant="primary" data-place="answer" disabled={!!why} onClick={act}>{primaryLabel(item, o, nextCheckin)}{o.run === 'open' && <span aria-hidden="true" className="ml-1">↗</span>}<span className="ml-2"><Kbd>⏎</Kbd></span></Button>
                : <WriteButton variant="primary" data-place="answer" disabled={!!why || busy} aria-busy={busy || undefined} onClick={act}>
                  {busy ? <><Ring /><span className="ml-1.5">{result.approving ? 'Approving…' : result.granting ? 'Granting…' : ANSWERS.has(result.action.split(' ')[0]) ? 'Sending answer…' : 'Recording…'}</span></> : <>{primaryLabel(item, o, nextCheckin)}<span className="ml-2"><Kbd>⏎</Kbd></span></>}
                </WriteButton>}
            </span>
            <CopyCommand command={command} why={why ?? (o && o.run !== 'record' ? 'This answer runs no needs-you command.' : 'Choose an answer first.')} />
            {item.approve && <Button variant="outline" disabled={busy} onClick={() => { setInstead(false); setHint(null); }}>Approve the text instead</Button>}
          </div>)}
          {hint && <p role="status" data-hint="" className="text-[12.5px] text-needs">{hint}</p>}
          {command && <div data-runs="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={command}>Runs: {command}</div>}
          {o?.run === 'grant' && <div data-runs="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg">Runs: {grantCommand(o.grant)} (on {item.repo}'s batch)</div>}
          {o?.run === 'open' && o.url && <div data-opens="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg">Opens: {o.url}</div>}
          <Outcome result={result} again={again} />
          {result?.phase === 'granted' && <Granted item={item} result={result} />}
        </section>)}</>}
        <div className="flex flex-wrap gap-1.5 text-[12.5px]">
          {converse && <Button variant="outline" onClick={converse}>Open conversation<span className="ml-2"><Kbd>o</Kbd></span></Button>}
          {item.pr != null && <span className="inline-flex h-7 items-center rounded-md border border-border px-2"><ExternalLink text={`PR #${item.pr}`} url={gh ? `https://github.com/${gh}/pull/${item.pr}` : null} where="GitHub" /></span>}
          {jira && <span className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2"><TicketLink ticket={ticket} browse={repo.jira_browse} /> in Jira</span>}
        </div>
        <Tabs key={item.id} tabs={tabs} compact={compact} first={tabOn.current} picked={(id) => { tabOn.current = id; }} />
      </Afresh></div>
      {asking && <TypedConfirm {...confirmCopy(item, asking, greens)} word={item.repo} onClose={() => setAsking(null)}
        onConfirm={(typed) => {
          const x = asking;
          setAsking(null);
          if (x.run === 'grant') grant(item, x.grant, typed);
          else record(item, x, undefined, typed);
        }} />}
    </article>
  );
}

// ---- cause groups ------------------------------------------------------------------------------

const GROUP = 'group:';
const ASK = 'ask:';
// The question an ask group is marked read by (questionKey): what it asks, so one that asks anything else is new.
const askItem = (ask) => ({ id: ASK + ask.seen, question: ask.title });
// The text a cause names, by the key needs-you builds (<slug>:<kind>:<what>), where it reads as words.
const CAUSE_WORDS = { approval: (w) => w, 'pr-gate': (w) => w, 'pr-hold': (w) => w, 'person-step': (w) => w,
  outside: (w) => `Held by ${w.split('|').join(', ')}, outside the batch.` };
// The question a group shares: its members' own where they all ask the same, else what the cause names,
// else the oldest member's.
function groupQuestion(cause, members) {
  if (new Set(members.map((m) => m.question)).size === 1) return members[0].question;
  const [, kind = '', ...rest] = String(cause).split(':');
  const words = CAUSE_WORDS[kind]?.(rest.join(':'));
  return words || oldestOf(members).question;
}
// The answers a group offers: those every member's own detail offers and records here, in the first
// member's order. Drop is never one: it is one ticket's, behind its own confirm.
function groupOptions(members) {
  const offers = members.map((m) => new Set(optionsOf(m, null).filter((o) => o.run === 'record').map((o) => o.action)));
  return members[0].actions
    .filter((a) => a.action.split(' ')[0] !== 'drop' && members.every((m, i) => {
      const own = m.actions.find((x) => x.action === a.action);
      return offers[i].has(a.action) && recordsHere(m, a.action) && own?.confirm !== 'typed';
    }))
    .map((a) => {
      const all = members.map((m) => m.actions.find((x) => x.action === a.action));
      const same = (k) => (all.every((x) => x[k] === a[k]) ? a[k] : null);
      return { ...a, id: a.action, label: a.action, run: 'record', recommended: all.every((x) => x.recommended), why: same('why'), note: same('note'),
        needs_text: all.some((x) => x.needs_text) };
    });
}
const noun = (members) => (members.every((m) => m.kind === 'pr') ? 'PRs' : 'items');
const keyOf = (i) => i.ticket ?? i.key;

// A member's mark once its record has run: ✓ recorded, ✕ refused or failed, – nothing changed.
function Mark({ res }) {
  if (!res) return <span aria-hidden="true" className="w-4" />;
  if (res.phase === 'done' || res.phase === 'kept') return <span className="w-4 text-center font-semibold text-done" aria-label="recorded">✓</span>;
  if (res.phase === 'nothing') return <span className="w-4 text-center text-muted-fg" aria-label="nothing changed">–</span>;
  return <span className="w-4 text-center font-semibold text-fail" aria-label="not recorded">✕</span>;
}

// One row of the group's list: ☑ key #PR, a chevron that shows its own question word for word, and its mark.
function Member({ m, repo, on, toggle, open, expand, res, locked }) {
  const key = keyOf(m);
  // A record a live session's batch must be told of: its MESSAGE line, as the single item's view shows it.
  const message = res && ['done', 'kept', 'nothing'].includes(res.phase) ? messageOf(res.out) : null;
  return (
    <li data-member={m.id} className="flex flex-col border-b border-faint py-1.5 last:border-b-0">
      <div className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={on} disabled={locked} onChange={toggle} aria-label={`Include ${key}`} className="size-4 accent-foreground" />
        <span className="font-mono text-[12.5px] font-medium">{key}</span>
        {m.pr != null && <span className="font-mono text-xs text-muted-fg">#{m.pr}</span>}
        <span className="min-w-0 flex-1 truncate text-muted-fg">{String(m.question).split('\n')[0]}</span>
        <Mark res={res} />
        <button type="button" data-place={`question-${key}`} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${key}'s question`} onClick={expand}
          className="flex size-6 items-center justify-center rounded-md text-muted-fg hover:bg-muted">{open ? '▾' : '▸'}</button>
      </div>
      {open && (
        <div data-member-question="" className="mt-1.5 ml-6 max-w-[60ch] rounded-r-md border-l-[3px] border-border bg-subtle py-2 pr-3 pl-3 text-[13px] leading-5 break-words whitespace-pre-wrap">
          <Linked text={m.question} repo={repo} />{m.note ? <> <Linked text={m.note} repo={repo} /></> : null}
        </div>
      )}
      {res && ['refused', 'failed'].includes(res.phase) && (
        <pre data-refusal="" className="m-0 mt-1.5 ml-6 font-mono text-[12.5px] break-words whitespace-pre-wrap text-fail">{res.out || res.message}</pre>
      )}
      {message && <div className="mt-1.5 ml-6"><SessionMessage message={message} /></div>}
    </li>
  );
}

// The group answer (screen-spec §4.4 state 6): the shared cause as the question, every member listed and
// checked, the answers they all offer, and one record per checked member, in turn, stopping at the first
// refusal. `run` is this group's apply, from the Inbox: { members, action, status, phase, at }.
function GroupDetail({ cause, members, snapshot, compact, run, apply }) {
  const [out, setOut] = useState(() => new Set());
  const [shownQ, setShownQ] = useState(() => new Set());
  const [chosen, setChosen] = useState(null);
  const [text, setText] = useState('');
  const busy = run?.phase === 'busy';
  const list = run ? run.members : members;
  const repo = repoOf(snapshot, list[0].repo);
  const options = groupOptions(list).map((o, i) => ({ ...o, n: i + 1 }));
  const o = options.find((x) => x.id === chosen) ?? null;
  const picked = members.filter((m) => !out.has(m.id));
  const blocked = useWritesBlocked();
  const why = blocked ? blocked
    : !o ? 'Choose an answer first.'
    : !picked.length ? 'Check at least one to answer.'
      : o.needs_text && !text.trim() ? 'Say what to do first.'
        : !repo?.slug ? `Desk can't find ${list[0].repo} among its repos, so it can't record this.` : null;
  const first = o && picked[0] ? recordCommand(picked[0], o.action, o.needs_text ? text : '') : null;
  // One apply per opening: once it has run, nothing here records again (Apply to all starts over).
  const go = () => { if (!why && !run) apply(cause, picked, o, o.needs_text ? text : undefined); };
  const { hint, choose, press } = useAnswerKeys({ act: go, why, closed: !!run, options, setChosen, blocked: !!run });
  const flip = (set, id) => set((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const ran = run ? run.members.filter((m) => run.status[m.id]) : [];
  const recorded = ran.filter((m) => ['done', 'kept'].includes(run.status[m.id].phase));
  const stopped = run && run.phase === 'over' ? ran.find((m) => ['refused', 'failed'].includes(run.status[m.id].phase)) : null;
  const left = stopped ? run.members.slice(run.members.indexOf(stopped)) : [];
  const n = list.length;
  // As in Detail: members that say something new are drawn afresh, and what Ben has set here is kept outside.
  const says = JSON.stringify(list.map((m) => [m.id, m.question, m.note, m.pr, m.actions]));

  return (
    <article aria-label={`${n} ${noun(list)} with one cause`} className="flex min-h-0 flex-1 flex-col" data-group-detail={cause}>
      <header key={`${n} ${noun(list)}`} className="flex shrink-0 items-center gap-2 border-b border-border px-5 pt-3.5 pb-3 text-[12.5px] whitespace-nowrap text-muted-fg">
        <span className="font-mono text-[13px] font-semibold text-needs">◆ {n} {noun(list)}</span>
        <span>·</span><span>{list[0].repo}</span><span>·</span><span>oldest {waitedText(oldestOf(list))}</span>
      </header>
      <div className={`min-h-0 flex-1 overflow-auto py-4 ${compact ? 'px-4' : 'px-5'}`}><Afresh by={says} className="flex flex-col gap-4">
        <section className="flex flex-col gap-2" aria-labelledby="group-needs">
          <span id="group-needs" className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Needs your answer · same cause</span>
          <div data-question="" className="max-w-[60ch] rounded-r-md border-l-[3px] border-needs-solid bg-needs-bg py-3 pr-4 pl-[15px] text-[15px] leading-6 break-words whitespace-pre-wrap">
            <Linked text={groupQuestion(cause, list)} repo={repo} />
          </div>
        </section>
        <section className="flex flex-col gap-1" aria-labelledby="group-members">
          <span id="group-members" className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Answer goes to · {run ? run.members.length : picked.length} of {n}</span>
          <ul aria-labelledby="group-members" className="flex flex-col">
            {list.map((m) => (
              <Member key={m.id} m={m} repo={repo} on={run ? true : !out.has(m.id)} toggle={() => flip(setOut, m.id)} locked={!!run}
                open={shownQ.has(m.id)} expand={() => flip(setShownQ, m.id)} res={run?.status[m.id]} />
            ))}
          </ul>
        </section>
        {!run && (
          <section className="flex flex-col gap-2" aria-labelledby="group-answer">
            <span id="group-answer" className="text-[11px] font-semibold tracking-[.07em] text-muted-fg uppercase">Your answer</span>
            {!options.length && <p className="text-[13px] text-muted-fg">These have no answer in common that Desk records. Open each one to answer it.</p>}
            <div role="radiogroup" aria-labelledby="group-answer" className="flex flex-col gap-2">
              {options.map((c) => (
                <AnswerCard key={c.id} c={c} on={chosen === c.id} name={cause} choose={() => choose(c.id)}
                  text={text} setText={setText} press={press} free="Say what to do, in the worker's terms. Each one gets it word for word." />
              ))}
            </div>
          </section>
        )}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3" data-actions="">
            <span className="inline-flex" title={busy || run ? undefined : (why ?? undefined)}>
              <WriteButton variant="primary" data-place="answer" disabled={!!run || !!why} aria-busy={busy || undefined} onClick={go}>
                {busy ? <><Ring /><span className="ml-1.5">Recording {Math.min(ran.length + 1, run.members.length)} of {run.members.length}…</span></>
                  : run ? `Recorded "${run.action}" for ${recorded.length}`
                    : <>{o ? `Record "${o.action}" for ${picked.length}` : `Record for ${picked.length}`}<span className="ml-2"><Kbd>⏎</Kbd></span></>}
              </WriteButton>
            </span>
          </div>
          {hint && !run && <p role="status" data-hint="" className="text-[12.5px] text-needs">{hint}</p>}
          {first && !run && <div data-runs="" className="truncate font-mono text-[11.5px] leading-4 text-muted-fg" title={first}>
            Runs: {first}{picked.length > 1 ? `, then the same for the other ${picked.length - 1}, one after another` : ''}</div>}
          {busy && <p role="status" className="text-[13px]">Recording {Math.min(ran.length + 1, run.members.length)} of {run.members.length}…</p>}
          {run?.phase === 'over' && !stopped && (
            <div role="status" data-group-outcome="done" className="flex gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
              <span aria-hidden="true" className="font-semibold text-done">✓</span>
              <span className="font-semibold">Recorded "{run.action}" for {recorded.length} at {clock(run.at)}.</span>
            </div>
          )}
          {stopped && (
            <div role="alert" data-group-outcome="stopped" className="flex gap-2.5 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px] leading-[19px]">
              <span aria-hidden="true" className="font-semibold text-fail">×</span>
              <div className="flex min-w-0 grow flex-col gap-1.5">
                <span className="font-semibold">{recorded.length} recorded, {left.length} not applied</span>
                <span>Desk stopped at {keyOf(stopped)}, which was refused:</span>
                <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{run.status[stopped.id].out || run.status[stopped.id].message}</pre>
                <span data-not-applied="">Not applied: {left.map(keyOf).join(', ')}</span>
              </div>
            </div>
          )}
        </div>
      </Afresh></div>
    </article>
  );
}

// The list's entry for a group, a named group in the list: ▼ cause · 9 PRs · repo · oldest 1d, and
// Apply to all 9, then its members' rows while it is open.
function GroupRow({ cause, members, open, toggle, apply, showRepo, children }) {
  const oldest = oldestOf(members);
  const need = String(groupQuestion(cause, members)).split('\n')[0];
  const line = `${need} · ${members.length} ${noun(members)}${showRepo ? ` · ${members[0].repo}` : ''} · oldest ${waitedText(oldest)}`;
  return (
    <li data-group={cause} className="flex shrink-0 flex-col">
      <div role="group" aria-label={line} className="flex flex-col gap-3.5">
        <div className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-subtle py-1.5 pr-4 pl-4 text-[13px]">
          <button type="button" aria-expanded={open} onClick={toggle} aria-label={`${open ? 'Collapse' : 'Expand'} the group: ${need}`}
            className="flex w-3 items-center justify-center text-muted-fg">{open ? '▼' : '▶'}</button>
          <span className="min-w-0 flex-1 truncate font-medium">{line}</span>
          <Button variant="secondary" onClick={apply} aria-label={`Apply to all ${members.length}: ${need}`}>Apply to all {members.length}</Button>
        </div>
        {open && <ul data-members="" className="flex flex-col gap-3.5 pl-5">{children}</ul>}
      </div>
    </li>
  );
}

// The Inbox's one stamp, in its header: what the list was read as of ("◌" once it is past its freshness
// window), whether GitHub answered, and Check now; "Asking GitHub…" after 3 s with no list held. The list
// is read here, not by a query of the window's, so its Try again is this screen's own read (`retry`).
// GitHub's silence takes no Try again here: the alert under the header already offers it (Try again, or
// Check again once signed in), and two links for one read would be one too many. Its words end at the right,
// before the filters, so each form is keyed: it is drawn afresh, never moved. The one with Check now changes
// form by itself as the list ages, so there Afresh keeps the focus.
function Stamp({ data, checking, check, pending, kept, retry }) {
  const slow = useDelay(pending && !data, 3000);
  const now = useNow(1000);
  if (checking) return <span key="checking" className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-fg" role="status"><Ring />Checking GitHub and Jira…</span>;
  if (!data) return slow ? <span key="asking" role="status" className="text-xs whitespace-nowrap text-muted-fg">Asking GitHub…</span> : null;
  const gh = data.github;
  const at = gh && !gh.ok ? (data.settled_at ?? data.generated_at) : data.generated_at;
  if (kept) return <span key="kept" role="status"><AsOf at={at} source="Desk" failed retry={retry} /></span>;
  if (gh && !gh.ok) return <span key={`github ${gh.reason}`} role="status"><AsOf at={at} source="GitHub" failed why={gh.reason === 'signin' ? 'GitHub sign-in expired' : undefined} /></span>;
  return (
    <Afresh key="read" by={isStale(at, now)}><span role="status"><AsOf at={at} stale={isStale(at, now)}>
      <span aria-hidden="true">·</span><button type="button" onClick={check} className="text-foreground underline decoration-ring underline-offset-2">Check now</button>
    </AsOf></span></Afresh>
  );
}

const LINK = 'font-medium text-foreground underline decoration-ring underline-offset-2';

// "7 workers are running. The next pass is at 10:11, and the next check-in is at 17:00."
export function quietLine(running, nextPass, nextCheckin) {
  const w = running ? `${running} worker${running === 1 ? ' is' : 's are'} running.` : 'No workers are running.';
  const pass = nextPass ? `the next pass is at ${clock(nextPass)}` : null;
  const checkin = nextCheckin ? `the next check-in is at ${clock(nextCheckin)}` : null;
  const then = [pass, checkin].filter(Boolean).join(', and ');
  return then ? `${w} ${capital(then)}.` : w;
}

// The toast after e: the item put off, with Undo (⌘Z) and a bar that drains over the 10 s it is offered.
function PutOff({ toast, undo }) {
  const [full, setFull] = useState(true);
  useEffect(() => { const t = setTimeout(() => setFull(false), 0); return () => clearTimeout(t); }, [toast.id]);
  return (
    <div role="status" data-toast="" className="fixed right-4 bottom-4 flex flex-col overflow-hidden rounded-lg border border-border bg-popover text-[13.5px] shadow-lg">
      <div className="flex items-center gap-3 px-4 py-3">
        <span>{toast.error ?? toast.note ?? `${toast.key} put off until the next check-in.`}</span>
        {!toast.error && !toast.note && <Button variant="outline" onClick={undo} disabled={toast.undoing}>Undo (⌘Z)</Button>}
      </div>
      <span aria-hidden="true" className="h-0.5 bg-muted-fg transition-[width] ease-linear motion-reduce:transition-none"
        style={{ width: full ? '100%' : '0%', transitionDuration: `${UNDO_MS}ms` }} />
    </div>
  );
}

// The notice for answers that failed once Ben had moved on from them: never the item put back under
// the cursor, only a way to it.
function LateFailures({ ids, review }) {
  if (!ids.length) return null;
  return (
    <div role="status" data-late-failure="" className="fixed bottom-4 left-4 flex items-center gap-2 rounded-lg border border-fail-bd bg-popover px-4 py-3 text-[13.5px] shadow-lg">
      <span aria-hidden="true" className="font-semibold text-fail">×</span>
      <span>{ids.length === 1 ? "1 answer didn't go through" : `${ids.length} answers didn't go through`} ·</span>
      <button type="button" onClick={review} className={LINK}>Review</button>
    </div>
  );
}

// `get` is the window's fetch, `snapshot` the live one: a change to its needs-you figures, or a new list
// the server holds (its `inbox`), reads the list again. `go` opens another screen, and `path` is the route it was opened on: /inbox/<item id>
// (Desk.app's popover) opens that item, /inbox/repo/<name> (a Repos needs-you cell) the list filtered
// to that repo. `routes` holds the screens that exist: a link to one is drawn only once it does.
export function Inbox({ get, snapshot, sized = snapshot != null, go, path = '/inbox', routes = {} }) {
  // The list is held with the window's other reads (resources.js): the screen opened again, a new window
  // or the popover draws the last one until the server's next.
  const data = useSaved(INBOX_KEY);
  // The list is the window's kept copy, given while the server could not be reached (rememberAnswer).
  const keptCopy = data && client.getQueryData([INBOX_KEY])?.kept;
  const [results, setResults] = useState({});
  const [offOpen, setOffOpen] = useState(false);
  const offItems = data?.put_off_items ?? [];
  const [toast, setToast] = useState(null);
  const [gone, setGone] = useState(null);
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  // Whether this screen's own read has answered or failed: a saved list may predate an item a link names.
  const [readHere, setReadHere] = useState(false);
  // Kept across a reload for a new app (§2.5): the item open, the filters and the sort.
  const [sel, setSel] = useKept('inbox:sel', null);
  const [repoF, setRepoF] = useKept('inbox:repo', '');
  const [kindF, setKindF] = useKept('inbox:kind', '');
  const [sort, setSort] = useKept('inbox:sort', 'oldest');
  const [filtersOpen, setFiltersOpen] = useKept('inbox:filters-open', false);
  const [groupRun, setGroupRun] = useState(null);
  const [folded, setFolded] = useState({});
  // The Start sheet, open as a panel beside the open item's detail (o).
  const [starting, setStarting] = useState(false);
  const compact = useWidth() < COMPACT_BELOW;
  const [isRead, toggleRead] = useReadMarks();
  const blocked = useWritesBlocked();
  const busy = useRef(false);
  const lastSettle = useRef(-Infinity);
  const rows = useRef(new Map());
  const picked = useRef(sel != null); // an item kept across a reload stays open

  const load = useCallback(async (settle) => {
    // A press while a check runs is that check; one within a minute of the last reads the list only.
    // The minute runs from a check GitHub answered, as the server's does: after a failed one, Try again checks again.
    if (settle && busy.current) return;
    const settling = settle && Date.now() - lastSettle.current >= SETTLE_EVERY_MS;
    const started = Date.now();
    if (settling) { busy.current = true; setChecking(true); }
    try {
      const r = await get(`/api/inbox?settle=${settling ? 1 : 0}`);
      if (r.status !== 200) throw new Error(String(r.status));
      const body = await r.json();
      if (settling && body.github?.ok) lastSettle.current = started;
      rememberAnswer(INBOX_KEY, r, body);
      setFailed(false);
      return body;
    } catch { setFailed(true); return null; }
    finally { setReadHere(true); if (settling) { busy.current = false; setChecking(false); } }
  }, [get]);

  // A new Levers build can add or answer a lever item, so it reads the list again too.
  const figures = JSON.stringify([snapshot?.needs_you, (snapshot?.repos ?? []).map((r) => [r.slug, r.needs_you, r.production_broken]), snapshot?.levers?.built?.as_of, snapshot?.inbox?.at]);
  useEffect(() => { load(false); }, [load, figures]);

  // An item Desk recorded leaves the list at once, before needs-you's next read drops it. Once a read
  // has dropped it (`left`), a later read that lists it again is a new question, and it shows.
  const items = useMemo(() => (data?.items ?? []).filter((i) => !(results[i.id]?.phase === 'done' && !results[i.id].left)), [data, results]);
  const sorted = useMemo(() => {
    let out = items.filter((i) => (!repoF || i.repo === repoF) && (!kindF || i.kind === kindF));
    if (sort === 'held') out = [...out].sort((a, b) => (b.behind ?? 0) - (a.behind ?? 0));
    if (sort === 'repo') out = [...out].sort((a, b) => a.repo.localeCompare(b.repo));
    return brokenFirst(out);
  }, [items, repoF, kindF, sort]);
  // While the pointer is over the list, a refresh keeps the rows where they were drawn.
  const [pointer, setPointer] = useState(false);
  const drawn = useRef([]);
  const shown = useMemo(() => (pointer ? keptOrder(sorted, drawn.current) : sorted), [sorted, pointer]);
  useEffect(() => { drawn.current = shown.map((i) => i.id); }, [shown]);
  const broken = shown.filter((i) => i.production_broken);
  // The groups one answer settles, in the server's order. Narrowed to one kind, the list is that kind's items instead.
  // One answered here stays, where it was, once the server's next list has dropped it.
  const [askRuns, setAskRuns] = useState({});
  const asks = useMemo(() => {
    const out = [...(data?.asks ?? [])];
    for (const r of Object.values(askRuns)) if (r.phase === 'done' && !out.some((a) => a.seen === r.ask.seen)) out.splice(r.at_index, 0, r.ask);
    const slug = repoF && repoOf(snapshot, repoF)?.slug;
    return kindF ? [] : out.filter((a) => !repoF || a.members.some((m) => m.repos.includes(slug)));
  }, [data, askRuns, repoF, kindF, snapshot]);
  const isListed = (id) => items.some((i) => i.id === id);
  // The one item a group of one stands for, which is answered in its own detail; null for any other group.
  const loneItem = (a) => (a.members.length === 1 && a.members[0].items.length === 1 ? (data?.items ?? []).find((i) => i.id === a.members[0].items[0]) ?? null : null);
  // The action a group has been answered with: here, on its item, or before this list was read.
  const askedAs = (a) => {
    const lone = loneItem(a), own = lone && results[lone.id];
    return (askRuns[a.seen]?.phase === 'done' ? askRuns[a.seen].action : null) ?? (own?.phase === 'done' && !own.left ? own.action : null) ?? a.answered?.action ?? null;
  };
  // An item its group's card stands for has no card of its own, but where it says production is broken. A group the
  // server no longer lists stands for none: an item of it still listed is still asked.
  const covered = new Set((kindF ? [] : data?.asks ?? []).flatMap((a) => a.members.flatMap((m) => m.items)));
  const rest = shown.filter((i) => !i.production_broken && !covered.has(i.id));
  // Items needs-you gives one cause, two or more, sit together at their first member's place: open when
  // five or fewer, folded when more, until Ben turns them.
  const groups = useMemo(() => {
    const by = new Map();
    for (const i of rest) if (i.cause) by.set(i.cause, [...(by.get(i.cause) ?? []), i]);
    return new Map([...by].filter(([, m]) => m.length > 1));
  }, [shown, asks]);
  const isOpen = (cause) => folded[cause] ?? groups.get(cause).length <= 5;
  const visible = [...broken, ...rest].filter((i) => i.production_broken || !(groups.has(i.cause) && !isOpen(i.cause)));
  // What j and k walk: the cards as drawn, a group by the item or the detail its card opens.
  const askSel = (a) => { const lone = loneItem(a); return lone && isListed(lone.id) ? lone.id : ASK + a.seen; };
  const cards = [...broken, ...asks.filter((a) => !askedAs(a)).map((a) => ({ id: askSel(a), holds: [ASK + a.seen, ...a.members.flatMap((m) => m.items)] })), ...visible.filter((i) => !i.production_broken)]
    .filter((c, n, all) => all.findIndex((x) => x.id === c.id) === n);
  // The items j and k reach from the open one, two each way, the nearest first: each one's ticket page and
  // PR are preloaded (preload.js), so j or k lands on an item whose ticket is already held. The detail
  // itself draws from the list, which is held already.
  const openAt = visible.findIndex((i) => i.id === sel);
  const near = openAt < 0 ? [] : [1, -1, 2, -2].map((n) => visible[openAt + n]).filter((i) => i?.ticket && i.repo);
  usePreload(get, near.map((i) => ticketPath(i.repo, i.ticket)), snapshot);

  // The detail opens by itself on a production-broken item, or on the only item; otherwise Ben picks.
  // A refresh that drops the open item Desk did not record: it was answered elsewhere (or settled by
  // itself), which the detail says, with needs-you's records log line where it has one.
  // This and the links below select before the list is painted, so it is never seen at full width and then
  // narrowed. They run in this order, so what a link opens is never undone here.
  const before = useRef([]);
  const beforeAt = useRef(null);
  useLayoutEffect(() => {
    if (!data) return;
    const all = data.items ?? [];
    const listed = new Set(all.map((i) => i.id));
    // A recorded item a read no longer lists has left; one listed again after that is asked afresh.
    setResults((r) => {
      let changed = false;
      const out = { ...r };
      for (const [id, x] of Object.entries(r)) {
        if (x.phase !== 'done') continue;
        if (!listed.has(id) && !x.left) { out[id] = { ...x, left: true }; changed = true; }
        else if (listed.has(id) && x.left) { delete out[id]; changed = true; }
      }
      return changed ? out : r;
    });
    // And so for a group answered here: one listed unanswered, or again once a read has dropped it, is asked afresh.
    const asked = new Map((data.asks ?? []).map((a) => [a.seen, !!a.answered]));
    setAskRuns((r) => {
      let changed = false;
      const out = { ...r };
      for (const [seen, x] of Object.entries(r)) {
        if (x.phase !== 'done') continue;
        if (!asked.has(seen) && !x.left) { out[seen] = { ...x, left: true }; changed = true; }
        else if (asked.has(seen) && (x.left || !asked.get(seen))) { delete out[seen]; changed = true; }
      }
      return changed ? out : r;
    });
    // Desk's own record (sent, or still sending) is not "elsewhere"; one it was refused or failed is,
    // but for a lever answer some of whose repos it recorded: that spent the item, and the detail keeps
    // each repo's result and the retry of the rest. A group's detail stays open: its members come and go.
    const own = ['done', 'busy'].includes(results[sel]?.phase) || !!results[sel]?.runs?.some((x) => x.phase === 'done');
    // An ask group that now asks something else is another group, so its detail closes; one answered here stays.
    if (sel?.startsWith(ASK) && !askRuns[sel.slice(ASK.length)] && !(data.asks ?? []).some((a) => ASK + a.seen === sel)) setSel(null);
    if (sel && !sel.startsWith(GROUP) && !sel.startsWith(ASK) && !listed.has(sel) && !offItems.some((i) => i.id === sel) && !own) {
      const was = before.current.find((i) => i.id === sel);
      if (was) {
        // Only a record made since the last read that still listed it answered this question.
        const since = Date.parse(beforeAt.current ?? '') || -Infinity;
        const entry = [...(data.recorded ?? [])].reverse().find((e) => e.key === was.key && (e.batch === was.batch || !e.batch) && Date.parse(e.at) > since) ?? null;
        setGone({ id: sel, item: was, entry, at: data.generated_at ?? new Date().toISOString(), next: nextOf(sel, before.current.filter((i) => listed.has(i.id) || i.id === sel)) });
      }
      setSel(null);
    }
    before.current = shownOf(all);
    beforeAt.current = data.generated_at ?? new Date().toISOString();
    if (picked.current) return;
    const first = items.find((i) => i.production_broken) ?? (items.length === 1 ? items[0] : null);
    if (first) { setSel(first.id); picked.current = true; }
  }, [data]);
  // A failed bring-back whose item is in neither list has nothing left to open, so no late notice offers
  // it. It runs on `results` too: the failure can come back after the read that dropped the item.
  useEffect(() => {
    if (!data) return;
    const listed = new Set([...(data.items ?? []), ...offItems].map((i) => i.id));
    const ended = ([id, x]) => x.bringing && ['failed', 'refused'].includes(x.phase) && !listed.has(id);
    setResults((r) => (Object.entries(r).some(ended) ? Object.fromEntries(Object.entries(r).filter((e) => !ended(e))) : r));
  }, [data, results]);

  // The list as shown, for an item list: the same filters and order as `shown`.
  function shownOf(list) {
    const ids = new Set(list.map((i) => i.id));
    return shown.filter((i) => ids.has(i.id)).concat(list.filter((i) => !shown.some((s) => s.id === i.id)));
  }
  // The item after `id` in `list`, else the one before it, else null.
  function nextOf(id, list = shown) {
    const at = list.findIndex((i) => i.id === id);
    if (at < 0) return list[0] ?? null;
    return list[at + 1] ?? list[at - 1] ?? null;
  }

  const select = (id, focus = false) => {
    picked.current = true;
    setGone(null);
    setOffAsk(null);
    setSel(id);
    // A put-off item opened again is stepped from where it is listed, not from where it was put off.
    setResults((r) => (r[id]?.late || r[id]?.phase === 'done' ? { ...r, [id]: { ...r[id], late: false, next: null } } : r));
    if (id?.startsWith(ASK)) setAskRuns((r) => { const seen = id.slice(ASK.length); return r[seen]?.late ? { ...r, [seen]: { ...r[seen], late: false } } : r; });
    if (focus) requestAnimationFrame(() => rows.current.get(id)?.focus());
  };
  // /inbox/<item id>, the popover's row, opens that item, then the route goes back to the Inbox's own.
  useLayoutEffect(() => {
    const m = /^\/inbox\/([^/]+)$/.exec(path ?? '');
    if (!m) return;
    let id = null;
    try { id = decodeURIComponent(m[1]); } catch { id = null; }
    go?.('/inbox', { replace: true });
    if (!id) return;
    select(id, true);
    // The popover read the list afresh; this window's copy may predate the item (a red main moves no
    // snapshot figure, so nothing re-read it), so read again and the selection resolves once it lists it.
    if (data && !data.items?.some((i) => i.id === id)) load(false);
  }, [path]);
  // /inbox/repo/<name>, a Repos needs-you cell, shows only that repo's items.
  useLayoutEffect(() => {
    const m = /^\/inbox\/repo\/([^/]+)$/.exec(path ?? '');
    if (!m) return;
    let repo = null;
    try { repo = decodeURIComponent(m[1]); } catch { repo = null; }
    go?.('/inbox', { replace: true });
    if (repo) { setRepoF(repo); setKindF(''); }
  }, [path]);
  // /inbox/root/<id>, the unblock map's Answer in Inbox, opens the group that holds that root, waiting for this
  // screen's own read as a ticket's link does.
  useLayoutEffect(() => {
    const m = /^\/inbox\/root\/([^/]+)$/.exec(path ?? '');
    if (!m || !data) return;
    let id = null;
    try { id = decodeURIComponent(m[1]); } catch { /* opens nothing */ }
    const ask = (data.asks ?? []).find((a) => a.members.some((x) => x.id === id));
    if (!ask && id && !readHere) return;
    if (ask) { setRepoF(''); setKindF(''); select(askSel(ask), true); }
    go?.('/inbox', { replace: true });
  }, [path, data, readHere]);
  // /inbox/<repo>/<KEY>/<kind>, a desk:// link or a clicked notification's route, opens that ticket's
  // item once the list is read: a production break first, then one of that kind, then any of the
  // ticket's. <repo> is the repo's slug or its name. A saved list without the item may predate it, so
  // the route waits for this screen's own read before it gives up.
  useLayoutEffect(() => {
    const m = /^\/inbox\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path ?? '');
    if (!m || !data) return;
    let repo, key;
    try { repo = decodeURIComponent(m[1]); key = decodeURIComponent(m[2]); } catch { go?.('/inbox', { replace: true }); return; }
    const hits = items.filter((i) => (i.ticket ?? i.key) === key && (i.repo === repo || repo.endsWith(`__${i.repo}`)));
    const hit = hits.find((i) => i.production_broken) ?? hits.find((i) => i.kind === m[3]) ?? hits[0];
    if (!hit && !readHere) return;
    if (hit) { setRepoF(''); setKindF(''); select(hit.id, true); }
    go?.('/inbox', { replace: true });
  }, [path, data, readHere]);
  // j and k walk the list, then the put-off items beneath it while they are shown.
  const step = (by) => {
    const walk = offOpen ? [...cards, ...offItems] : cards;
    if (!walk.length) return;
    // From an item that just left the list, j goes to the one that was after it.
    const after = results[sel]?.phase === 'done' ? results[sel].next : gone ? gone.next : undefined;
    if (by > 0 && after && visible.some((i) => i.id === after.id)) return select(after.id, true);
    // One of a group's items, opened on its own, is stepped from the group's card.
    const own = walk.findIndex((i) => i.id === sel), at = own >= 0 ? own : walk.findIndex((i) => i.holds?.includes(sel));
    const next = walk[at < 0 ? (by > 0 ? 0 : walk.length - 1) : Math.min(walk.length - 1, Math.max(0, at + by))];
    select(next.id, true);
  };
  // The item opened stays in view as its detail takes room beside the list and the cards re-wrap. Not as the
  // screen mounts: history puts back the scroll it was left at.
  const drawnSel = useRef(sel);
  useEffect(() => {
    if (drawnSel.current === sel) return;
    drawnSel.current = sel;
    rows.current.get(sel)?.scrollIntoView?.({ block: 'nearest' });
  }, [sel]);
  // Apply to all: the group's detail, its member list first; a finished apply of it starts over.
  const openGroup = (cause) => {
    setGroupRun((g) => (g && g.cause === cause && g.phase !== 'busy' ? null : g));
    select(GROUP + cause);
  };

  // One write through a route under the item's repo: `busy` shows while it runs, then its result, which
  // `after` reads first; `failed` is what nothing was, had the server not been reached. `body` may be a
  // promise, awaited once `busy` shows; any other body is sent at once.
  // A failure that comes back once Ben has moved on from its item is `late`, until he opens it again.
  const selNow = useRef(sel);
  selNow.current = sel;
  const post = async (item, route, body, busy, failed, after = (res) => res) => {
    const slug = repoOf(snapshot, item.repo)?.slug;
    const next = nextOf(item.id);
    setResults((r) => ({ ...r, [item.id]: { phase: 'busy', ...busy, item } }));
    let res;
    // e puts an item off with no button to be disabled, so a write that is off stops here too.
    if (blocked) res = { phase: 'failed', out: '', message: blocked };
    else try {
      const r = await get(`/api/repos/${encodeURIComponent(slug)}/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body instanceof Promise ? await body : body),
      });
      res = after(await resultOf(r));
    } catch { res = { phase: 'failed', out: '', message: `Desk couldn't reach its server, so nothing was ${failed}. Try again once it's back.` }; }
    const late = ['failed', 'refused'].includes(res.phase) && selNow.current !== item.id && selNow.current !== GROUP + item.cause;
    setResults((r) => ({ ...r, [item.id]: { ...r[item.id], ...res, late, at: new Date().toISOString(), next } }));
    return res;
  };
  const ticketRoute = (item, what) => `tickets/${encodeURIComponent(item.key)}/${what}`;
  // `confirm`, the repo's name as typed, goes with an answer that grants the whole batch.
  const record = async (item, option, text, confirm) => {
    const approving = confirm !== undefined;
    const sent = await post(item, ticketRoute(item, 'record'),
      { action: option.action, ...(text === undefined ? {} : { text }), batch: item.batch, ...(approving ? { confirm } : {}) },
      { action: option.action, approving }, 'recorded', (res) => {
        // An item settled elsewhere since the list was read: nothing recorded, and nothing left to answer.
        if (res.phase === 'done' && res.already === 'settled') return res;
        // An instruction (admit, a plan-first start) exits 0 having recorded nothing: the item stays.
        const first = res.out.split('\n')[0];
        if (res.phase === 'done' && (NOTHING_RECORDED.test(first) || (option.action === 'done' && NOTED_DONE.test(first)))) return { ...res, phase: 'nothing' };
        if (res.phase === 'done' && STILL_LISTED.test(res.out)) return { ...res, phase: 'kept' };
        return res;
      });
    if (sent.phase === 'done') draftSent(questionKey(item));
    return sent;
  };
  // A park's write, approved as written: answer.mjs --approve through the answer route, with the hash of
  // the text shown, which the server refuses once the park holds another. The hash, not the text, so a
  // write of any length fits the route's body cap. Refused for that, the list is read again, so the
  // detail shows the park's new text before anyone approves it.
  const approve = (item) => post(item, ticketRoute(item, 'answer'),
    sha256(String(item.approve.body ?? '')).then((digest) => ({ text: APPROVED, approve: true, digest })),
    { action: 'approve', approving: true, posts: true }, 'approved', (res) => {
      if (res.code === 'approve') load(false);
      return res;
    });
  // A grant for the item's whole batch, once its repo's name was typed. The item stays listed: its PR
  // leaves once desk has merged it.
  const grant = (item, what, confirm) => post(item, 'batch/approve', { grant: what, confirm, batch: item.batch },
    { action: `grant ${what}`, granting: true }, 'granted', (res) => (res.phase === 'done' ? { ...res, phase: 'granted' } : res));
  // A group apply: the record for each checked member, one after another, stopping at the first one
  // refused or failed, so the rest stay unanswered. Each member gets its text only where its action takes it.
  const applyGroup = async (cause, members, option, text) => {
    if (groupRun?.phase === 'busy') return;
    setGroupRun({ cause, action: option.action, members, status: {}, phase: 'busy', at: null });
    for (const m of members) {
      const own = m.actions.find((a) => a.action === option.action);
      const res = await record(m, option, own?.needs_text ? text : undefined);
      setGroupRun((g) => ({ ...g, status: { ...g.status, [m.id]: res } }));
      if (res.phase === 'refused' || res.phase === 'failed') break;
    }
    setGroupRun((g) => ({ ...g, phase: 'over', at: new Date().toISOString() }));
  };
  // A group's answer, sent once: ask-groups records it on every member, and refuses it where the group has come to
  // ask anything else. The list is read again whatever came of it, as a refused one may have recorded some, and one
  // recorded that this read still lists unanswered is `kept`: needs-you took the words, and still asks.
  const answerAsk = async (ask, action, text = '') => {
    if (askRuns[ask.seen]?.phase === 'busy') return;
    const at_index = Math.max(0, (data?.asks ?? []).findIndex((a) => a.seen === ask.seen));
    const put = (more) => setAskRuns((r) => ({ ...r, [ask.seen]: { ask, action, text, at_index, ...more } }));
    put({ phase: 'busy' });
    let res;
    if (blocked) res = { phase: 'failed', out: '', message: blocked };
    else try {
      res = await resultOf(await get('/api/asks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: ask.seen, action, ...(text.trim() ? { text } : {}) }) }));
    } catch { res = { phase: 'failed', out: '', message: "Desk couldn't reach its server, so nothing was recorded. Try again once it's back." }; }
    // A failure is said in the group's detail, which opens by itself only where nothing else is open: from anything
    // else, whose answer may be half typed, it is `late`.
    const at = new Date().toISOString(), own = ASK + ask.seen, late = res.phase !== 'done' && selNow.current != null && selNow.current !== own;
    put({ ...res, late, at });
    if (res.phase !== 'done' && !late) select(own);
    // This read is the one that says what the answer left, over any begun before it was recorded.
    const read = await load(false), listed = read?.asks?.find((a) => a.seen === ask.seen);
    if (res.phase === 'done' && read) put({ ...res, phase: listed && !listed.answered ? 'kept' : 'done', at });
  };
  // Not now from a group's card: at once, or in its detail where it takes the name of who owns it meanwhile.
  const [offAsk, setOffAsk] = useState(null);
  const askNotNow = (ask, lone) => {
    if (ask.put_off.needs_owner) { select(ASK + ask.seen); setOffAsk({ seen: ask.seen }); }
    else if (lone && isListed(lone.id)) putOff(lone);
    else answerAsk(ask, 'not-now');
  };
  // A lever item's answer: levers decide in each repo the option names, one after another, each with its
  // own result. It is recorded once every repo's run is; until then the item stays, and running the same
  // option again runs only the repos not yet recorded, keeping each ✓.
  const decideLever = async (item, option) => {
    const was = results[item.id];
    if (was?.phase === 'busy') return;
    const next = nextOf(item.id);
    const kept = was?.phase === 'failed' && was.option?.id === option.id ? (was.runs ?? []).filter((x) => x.phase === 'done') : [];
    const runs = [...kept];
    const order = (xs) => [...xs].sort((a, b) => option.repos.indexOf(a.repo) - option.repos.indexOf(b.repo));
    setResults((r) => ({ ...r, [item.id]: { phase: 'busy', item, option, runs: order(runs) } }));
    for (const repo of option.repos.filter((x) => !kept.some((k) => k.repo === x))) {
      const res = await runLever(get, snapshot, repo, { op: 'decide', lever: item.lever, choice: option.choice });
      runs.push({ repo, command: decideCommand(repo, item.lever, option.choice), ...res });
      setResults((r) => ({ ...r, [item.id]: { ...r[item.id], runs: order(runs) } }));
    }
    const all = runs.every((x) => x.phase === 'done');
    setResults((r) => ({ ...r, [item.id]: { ...r[item.id], phase: all ? 'done' : 'failed', at: new Date().toISOString(), next } }));
  };
  const undoLever = async (item) => {
    const command = undoCommand(item.repo, item.lever);
    setResults((r) => ({ ...r, [item.id]: { ...r[item.id], undo: { phase: 'busy', command } } }));
    const res = await runLever(get, snapshot, item.repo, { op: 'undo', lever: item.lever });
    setResults((r) => ({ ...r, [item.id]: { ...r[item.id], ...(res.phase === 'done' ? { phase: 'undone' } : {}), undo: { command, ...res } } }));
  };
  // e: put the open item off at once, with 10 s to take it back.
  const putOff = async (item) => {
    const o = item.actions.find((a) => a.action === 'not-now');
    if (!o || results[item.id]?.phase === 'busy' || results[item.id]?.phase === 'done') return;
    const res = await record(item, { ...o, id: o.action }, undefined);
    const key = item.ticket ?? item.key;
    // Settled elsewhere: nothing was put off, so there is nothing to take back.
    if (res.already === 'settled') setToast({ id: item.id, key, item, until: Date.now() + UNDO_MS, note: `${key} was already settled elsewhere, so there was nothing to put off.` });
    else if (res.phase === 'done' || res.phase === 'kept') setToast({ id: item.id, key, item, until: Date.now() + UNDO_MS });
  };
  // Two batches can each put off one key, so the item's own batch and entry say which. The result is marked
  // `bringing`: it is for the put-off detail alone, never an answer to the item's question.
  const bringBack = async (item) => {
    if (results[item.id]?.phase === 'busy') return;
    const res = await post(item, ticketRoute(item, 'bring-back'), { batch: item.batch, entry_key: item.entry_key }, { bringing: true }, 'brought back');
    if (res.phase !== 'done') return;
    setResults((r) => { const { [item.id]: _, ...rest } = r; return rest; });
    // The toast from putting it off has nothing left to undo.
    setToast((t) => (t?.id === item.id ? null : t));
    await load(false);
  };
  const undo = async () => {
    const t = toast;
    if (!t || t.undoing || t.error || t.note || results[t.id]?.phase === 'busy') return;
    setToast({ ...t, undoing: true });
    const slug = repoOf(snapshot, t.item.repo)?.slug;
    let failed = blocked;
    if (!failed) try {
      const r = await get(`${ticketUrl(slug, t.item.key)}/undo-not-now`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (r.status !== 200) failed = (await resultOf(r)).message;
    } catch { failed = "Desk couldn't reach its server."; }
    if (failed) { setToast({ ...t, error: `Desk couldn't take that back: ${failed}`, until: Date.now() + UNDO_MS }); return; }
    setResults((r) => { const { [t.id]: _, ...rest } = r; return rest; });
    setToast(null);
    select(t.id);
    load(false);
  };
  useEffect(() => {
    if (!toast) return undefined;
    const left = toast.until - Date.now();
    const timer = setTimeout(() => setToast(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const key = (e) => {
      if (e.key === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !typing(e) && toast && !toast.error) { e.preventDefault(); undo(); return; }
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'k') { e.preventDefault(); step(e.key === 'j' ? 1 : -1); }
      else if (e.key === 'r') { e.preventDefault(); load(true); }
      else if (e.key === 'e' && current) { e.preventDefault(); offItems.some((i) => i.id === current.id) ? bringBack(current) : putOff(current); }
      else if (e.key === 'o' && converse) { e.preventDefault(); converse(); }
      else if (e.key === 'Escape' && panel) { e.preventDefault(); setStarting(false); }
      else if (e.key === 'Escape' && results[sel]?.phase !== 'busy' && !(groupRun?.phase === 'busy' && sel === GROUP + groupRun.cause)) { setSel(null); setGone(null); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const repoNames = useRepoNames({ repos: (snapshot?.repos ?? []).filter((r) => !r.error) }, items, null, sized);
  const count = (f) => items.filter(f).length;
  const filters = (
    <>
      {/* One width whatever kinds and counts it lists, so new ones move nothing beside it. */}
      <Select label="Kind" className="w-44" value={kindF} onChange={setKindF} options={[['', 'All kinds'], ...[...new Set(items.map((i) => i.kind))].map((k) => [k, `${k} ${count((i) => i.kind === k)}`])]} />
      <Select label="Sort" value={sort} onChange={setSort} options={Object.entries(SORTS)} />
    </>
  );
  const active = [kindF && ['kind', kindF, () => setKindF('')], sort !== 'oldest' && ['sort', SORTS[sort], () => setSort('oldest')]].filter(Boolean);
  const clear = () => { setRepoF(''); setKindF(''); setSort('oldest'); };
  const oldest = items.reduce((m, i) => (!m || hoursOf(i) > hoursOf(m) ? i : m), null);
  // An answered item stays open from its result; one being brought back does not, as a put-off item has no
  // `actions` for Detail to draw.
  const current = offItems.find((i) => i.id === sel) ?? items.find((i) => i.id === sel) ?? (results[sel]?.bringing ? null : results[sel]?.item) ?? null;
  const gh = data?.github;
  // Open conversation (o) opens the Start sheet on the open item, beside its detail, once the
  // Conversations route exists; it follows the item j and k open, and closes with Keep reading or Esc.
  const currentSlug = current ? repoOf(snapshot, current.repo)?.slug ?? null : null;
  const converses = (i) => !!(routes.conversations && repoOf(snapshot, i.repo)?.slug && startsOn(i.ticket));
  const converse = current && converses(current) ? () => setStarting(true) : null;
  const panel = starting && converse ? current : null;
  useEffect(() => { if (!converse && starting) setStarting(false); }, [converse, starting]);

  const rowRef = (id) => (el) => { if (el) rows.current.set(id, el); else rows.current.delete(id); };
  const rowOf = (i) => (
    <Card key={i.id} item={i} on={i.id === sel} read={isRead(i)} toggleRead={() => toggleRead(i)} select={() => select(i.id)}
      converse={converses(i) ? () => { select(i.id); setStarting(true); } : null} health={routes.health ? () => go?.('/health') : null}
      rowRef={rowRef(i.id)} />
  );
  // Tab goes from the put-off line to its open item, or to the first when none of them is.
  const offTab = offItems.find((i) => i.id === sel) ?? offItems[0];
  // The rest of the list, each group drawn once, at its first member's place.
  const restRows = rest.flatMap((i) => {
    const members = groups.get(i.cause);
    if (!members) return [rowOf(i)];
    if (members[0] !== i) return [];
    const open = isOpen(i.cause);
    return [<GroupRow key={GROUP + i.cause} cause={i.cause} members={members} open={open} showRepo={!repoF}
      toggle={() => setFolded((f) => ({ ...f, [i.cause]: !open }))} apply={() => openGroup(i.cause)}>
      {open ? members.map(rowOf) : null}
    </GroupRow>];
  });
  const groupCause = sel?.startsWith(GROUP) ? sel.slice(GROUP.length) : null;
  // The members its row counts: shown, and not production-broken. An open group stays open while one is
  // left, so what Ben has typed stays too.
  const groupMembers = groupCause ? shown.filter((i) => i.cause === groupCause && !i.production_broken) : [];
  const groupRunOf = groupCause && groupRun?.cause === groupCause ? groupRun : null;
  // One still being sent, or whose answer was refused, stays open with what each member said, though the list now asks something else.
  const askRun = sel?.startsWith(ASK) ? askRuns[sel.slice(ASK.length)] ?? null : null, askHere = sel?.startsWith(ASK) ? asks.find((a) => ASK + a.seen === sel) ?? null : null;
  const askOpen = askHere ?? (['busy', 'refused', 'failed', 'nothing'].includes(askRun?.phase) ? askRun.ask : null);
  const repoName = (slug) => (snapshot?.repos ?? []).find((r) => r.slug === slug)?.name ?? slug.split('__').at(-1);
  const askRows = asks.map((a) => {
    const lone = loneItem(a), id = askSel(a), marks = askItem(a);
    return <AskCard key={ASK + a.seen} ask={a} name={repoName} on={sel === id || sel === ASK + a.seen} read={isRead(marks)} toggleRead={() => toggleRead(marks)} answered={askedAs(a)} kept={askRuns[a.seen]?.phase === 'kept'} busy={askRuns[a.seen]?.phase === 'busy'}
      select={() => select(id)} notNow={() => askNotNow(a, lone)} go={go} rowRef={rowRef(id)} />;
  });
  const lateIds = [...Object.entries(results), ...Object.entries(askRuns).map(([seen, r]) => [ASK + seen, r])].filter(([id, r]) => r.late && id !== sel).map(([id]) => id);

  const readList = () => { if (!data) setFailed(false); load(false); };
  // Beside the list only while there is something to show in it: at rest the cards have the whole width.
  const detailed = !data ? !failed && (!!sel || /^\/inbox\/(?!repo\/)/.test(path))
    : !!(current || gone || askOpen || groupRunOf || (groupCause && groupMembers.length));
  const pad = compact ? 'px-4' : 'px-6';

  // What sets where each card stands: a list read again that says something new is drawn afresh together,
  // as an empty one's centred lines are. How long an item has waited ends its line, so it moves nothing. A group
  // counts whole: `seen` leaves out its price, its recommendation and whether it is answered.
  const listSays = JSON.stringify([(data?.items ?? []).map((i) => [i.id, i.cause, i.question, i.pr, i.behind, i.production_broken]), (data?.asks ?? []).map((a) => [a, a.members.flatMap((m) => m.repos.map(repoName))]), data?.put_off,
    items.length ? null : [snapshot?.machine?.running, data?.next_pass_at, data?.next_checkin_at, snapshot?.decisions?.count]]);
  let list;
  if (!data && !failed) {
    list = <ul aria-busy="true" aria-label="Loading the needs-you list" data-skeleton="list" className={`flex flex-col gap-3.5 pb-6 ${pad}`}>
      {Array.from({ length: 4 }, (_, n) => <li key={n} className="flex h-40 shrink-0 flex-col gap-4 rounded-lg border border-border p-4"><Bar w="220px" /><Bar w={`${40 + ((n * 17) % 40)}%`} h={18} /><Bar w="70%" /><Bar w="190px" h={28} /></li>)}
    </ul>;
  } else if (!data) {
    list = <Blank alert title="The Inbox couldn't be read" action="Try again" onAction={readList}>Desk couldn't read needs-you's list, so anything waiting on you isn't shown. The server log says why.</Blank>;
  } else if (!items.length && !asks.length) {
    list = (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center" data-empty="">
        <span aria-hidden="true" className="text-[28px] text-done">✓</span>
        <h2 className="text-lg font-semibold tracking-tight">Nothing needs you</h2>
        <p className="max-w-[40ch] text-[13.5px] leading-[21px] text-muted-fg">{quietLine(snapshot?.machine?.running ?? 0, data.next_pass_at, data.next_checkin_at)}</p>
        {(routes.workers || routes.decisions) && (
          <p className="flex gap-4 text-[13.5px]" data-empty-links="">
            {routes.workers && <button type="button" onClick={() => go?.('/workers')} className={LINK}>See workers</button>}
            {routes.decisions && <button type="button" data-place="/decisions" onClick={() => go?.('/decisions')} className={LINK}>
              See decisions taken{Number.isSafeInteger(snapshot?.decisions?.count) ? ` (${snapshot.decisions.count})` : ''}
            </button>}
          </p>
        )}
      </div>
    );
  } else if (!shown.length && !asks.length) {
    const others = items.length;
    list = (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-10 text-center" data-filtered-empty="">
        <p className="font-semibold">{repoF ? `No items in ${repoF} match these filters.` : 'No items match these filters.'}</p>
        <p className="text-[13px] text-muted-fg">{others} other{others === 1 ? ' needs' : 's need'} you.</p>
        <Button variant="outline" onClick={clear}>Clear filters</Button>
      </div>
    );
  } else {
    list = (
      <ul aria-label="Needs you" className={`flex flex-col gap-3.5 pb-5 ${pad}`} onMouseEnter={() => setPointer(true)} onMouseLeave={() => setPointer(false)}>
        {broken.length > 0 && <li role="presentation" className="flex items-center gap-2 text-xs font-medium text-fail"><span aria-hidden="true">!</span>Production broken · {broken.length}</li>}
        {broken.map((i) => rowOf(i))}
        {asks.length > 0 && <li role="presentation" data-ask-lead="" className="text-[13px] text-muted-fg">{askLead(asks, askedAs)}</li>}
        {askRows}
        {asks.length > 0 && <li role="presentation" className="text-[13px] text-muted-fg">Your answer is recorded on every ticket in the group. Desk never takes a production, money or credential step without your answer here.</li>}
        {asks.length > 0 && restRows.length > 0 && <li role="presentation" className="mt-1.5 text-[13px] font-medium">Also waiting on you</li>}
        {restRows}
      </ul>
    );
  }

  return (
    <main className="flex h-full min-h-0 flex-col" aria-label="Inbox">
      <div className={`flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 pt-4 pb-2 ${pad}`}>
        <h1 className="text-2xl font-bold tracking-tight whitespace-nowrap">Inbox</h1>
        {items.length > 0 && <span className="text-[13px] whitespace-nowrap text-muted-fg tabular-nums">{items.length} need{items.length === 1 ? 's' : ''} you · oldest {waitedText(oldest)}</span>}
        <span className="flex-1" />
        {/* Its end stands against the filters, which are drawn only beside a list with items. */}
        <Stamp key={items.length > 0} data={data} checking={checking} check={() => load(true)} pending={!readHere} kept={!!keptCopy} retry={() => load(false)} />
        {data && items.length > 0 && (compact
          ? <Button variant="outline" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((x) => !x)}>Filter</Button>
          : filters)}
      </div>
      {compact && filtersOpen && <div className={`flex shrink-0 flex-wrap gap-2 py-2 ${pad}`} data-filters="">{filters}</div>}
      {/* With no list to narrow, the tabs' room stays, so what is under them keeps its place. */}
      <div className={`mb-4.5 shrink-0 ${pad}`}>
        {(data ? items.length > 0 : !failed) ? <RepoTabs value={repoF} onChange={setRepoF} repos={repoNames.map((n) => [n, data ? count((i) => i.repo === n) : null])} />
          : <div aria-hidden="true" data-tabs-room="" className="border-b border-transparent"><div className="border-b-2 border-transparent py-2.5 text-[13px]">&nbsp;</div></div>}
      </div>
      {active.length > 0 && (
        <div className={`-mt-2 flex shrink-0 items-center gap-1.5 pb-3 text-xs ${pad}`}>
          <span className="mr-1 text-muted-fg">Showing</span>
          {active.map(([id, label, off]) => (
            <button key={id} type="button" onClick={off} aria-label={`Remove the ${label} filter`} className="inline-flex h-6 items-center gap-1 rounded-full border border-border px-2 font-medium">{label} ×</button>
          ))}
        </div>
      )}
      {data && (failed || (gh && !gh.ok)) && (
        <div className={`shrink-0 pb-3.5 ${pad}`}>
          {failed ? (
            <Alert action={<Button variant="outline" onClick={readList}>Try again</Button>}>
              Showing the last list. Desk couldn't read needs-you's list again; see the server log.
            </Alert>
          ) : gh.reason === 'signin' ? (
            <Alert>
              <p className="font-semibold">GitHub sign-in has expired, so PR items can't be checked.</p>
              <Command text="gh auth login" />
              <div><Button variant="outline" onClick={() => load(true)}>Check again</Button></div>
            </Alert>
          ) : (
            <Alert action={<Button variant="outline" onClick={() => load(true)}>Try again</Button>}>
              Showing the last list. GitHub isn't answering ({gh.detail}), so new PR items may be missing.
            </Alert>
          )}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {/* The Start sheet takes the list's room, so the item's question stays in view beside it. */}
        {!panel && (
        <div className={`flex min-h-0 flex-col overflow-auto ${!detailed ? 'min-w-0 flex-1' : compact ? 'w-100 shrink-0' : 'min-w-110 flex-1'}`} data-list=""><Afresh by={listSays} className="flex grow flex-col">
          {list}
          {shown.length > 0 && !detailed && <p className={`shrink-0 pb-4 text-[13px] text-muted-fg ${pad}`}>Choose an item to read its question, or press <Kbd>j</Kbd> to open the first.</p>}
          {data?.put_off > 0 && <>
            <button type="button" aria-expanded={offOpen} aria-controls="put-off-items" onClick={() => setOffOpen((x) => !x)} className={`mb-2 flex h-[30px] shrink-0 items-center gap-2 text-xs font-medium text-muted-fg ${pad}`}>
              <Icon name="chevron-right" size={12} className={`[stroke-width:2.25] transition-transform duration-150 ease-[cubic-bezier(.2,0,0,1)] motion-reduce:transition-none ${offOpen ? 'rotate-90' : ''}`} />Put off · {data.put_off}
            </button>
            <ul id="put-off-items" aria-label="Put off items" hidden={!offOpen}>
              {offOpen && offItems.map((i) => <PutOffRow key={i.id} item={i} on={i.id === sel} tab={i === offTab} compact={compact} pad={pad} select={() => select(i.id)} rowRef={rowRef(i.id)} />)}
            </ul>
          </>}
        </Afresh></div>
        )}
        {detailed && (
          <div className={`flex min-h-0 flex-col overflow-hidden border-t border-border ${panel ? 'min-w-0 flex-1' : `border-l ${compact ? 'min-w-0 flex-1' : 'w-130 shrink-0'}`}`} data-detail="">
            {!data ? <DetailSkeleton />
              : askOpen ? <AskDetail key={sel} ask={askOpen} compact={compact} answered={askedAs(askOpen)} result={askRun} changed={!(data.asks ?? []).some((a) => a.seen === askOpen.seen)} off={offAsk?.seen === askOpen.seen ? offAsk : null}
                send={(action, text) => answerAsk(askOpen, action, text)} open={(id) => select(id, true)} has={isListed} />
              : groupCause && (groupRunOf || groupMembers.length) ? <GroupDetail key={sel} cause={groupCause} members={groupMembers} snapshot={snapshot} compact={compact}
                run={groupRunOf} apply={applyGroup} />
              : current && offItems.some((i) => i.id === current.id) ? <PutOffDetail key={current.id} item={current} result={results[current.id]?.bringing ? results[current.id] : null} bringBack={bringBack} />
              : current?.kind === 'lever' && current.choices ? <LeverDetail key={current.id} item={current} result={results[current.id] ?? null}
                decide={decideLever} undo={undoLever} go={go} />
              : current ? <Detail key={current.id} item={current} snapshot={snapshot} compact={compact} step={step}
                result={results[current.id]?.bringing ? null : results[current.id] ?? null} record={record} approve={approve} grant={grant} grants={data.grants}
                greens={items.filter((i) => i.batch === current.batch && i.cause === current.cause && current.cause != null).length}
                next={results[current.id]?.next ?? null}
                nextPass={data.next_pass_at} nextCheckin={data.next_checkin_at} converse={converse}
                openTicket={routes.ticket && current.ticket ? () => go(ticketPath(current.repo, current.ticket)) : null} />
                : <Gone gone={gone} next={gone.next && items.some((i) => i.id === gone.next.id) ? gone.next : (items[0] ?? null)} step={step} />}
          </div>
        )}
        {panel && <StartPanel key={`${currentSlug}/${panel.ticket ?? ''}`} item={panel.id} slug={currentSlug} ticket={panel.ticket ?? undefined} kind={panel.kind} snapshot={snapshot} get={get} go={go} onClose={() => setStarting(false)} />}
      </div>
      {toast && <PutOff key={toast.id + (toast.error ? ':error' : '')} toast={toast} undo={undo} />}
      <LateFailures ids={lateIds} review={() => select(lateIds[0], true)} />
    </main>
  );
}
