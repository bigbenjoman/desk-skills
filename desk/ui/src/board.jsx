// The parts the approved Dispatch boards share: the page's padding, a strip of figures, a status tag, a
// search field with its count, and a bordered table. Colours and radii are theme.css's tokens.
import { Hold } from './loading.jsx';

export const PAGE = 'flex min-h-full flex-col px-4 pt-4 pb-6 min-[1200px]:px-6 min-[1200px]:pt-5';
export const TITLE = 'm-0 text-2xl leading-[34px] font-semibold tracking-tight';
// A link's words: ink on light, yellow on dark, as the boards draw them.
export const LINK = 'rounded-sm font-medium text-focus underline-offset-3 hover:underline';
export const BTN = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-[13px] font-medium hover:bg-muted';
export const FIELD = 'h-8 rounded-md border border-border bg-background px-2.5 text-[13px]';

// A bordered table. Its cells draw the rules, since a collapsed table takes no rounded corner, and nothing
// clips it, so a header can stick and a card can open past its edge.
export const TABLE_BOX = 'rounded-lg border border-border bg-card';
export const TABLE = 'w-full border-separate border-spacing-0 text-[13px] [&_td]:border-b [&_td]:border-border [&>tbody:last-child>tr:last-child>*]:border-b-0';
export const TH = 'border-b border-border bg-subtle px-2 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-fg first:rounded-tl-lg last:rounded-tr-lg min-[1080px]:px-2.5';
export const TD = 'px-2 py-3 min-[1080px]:px-2.5';

// A strip of figures, each { id, label, value, sub }. A figure not read yet holds its place, one that can't be read is a dash.
export function Summary({ items, pending = false, unread = false, ...data }) {
  return (
    <dl {...data} className="m-0 flex rounded-lg border border-border bg-card py-4">
      {items.map((x) => (
        <div key={x.id} data-figure={x.id} className="flex min-w-0 flex-1 flex-col-reverse justify-end border-r border-border px-3 last:border-r-0 min-[1080px]:px-5">
          <dt className="text-xs leading-[18px] text-muted-fg">{x.label}{x.sub && <span className="block">{x.sub}</span>}</dt>
          <dd className="m-0 text-[23px] leading-[34px] font-semibold tracking-tight tabular-nums">{unread ? <Hold pending={pending} className="h-6 w-10">—</Hold> : x.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// A status as a word in a tag: green for one that can go or is done, amber for one held on the person, red
// for one that failed, plain otherwise.
const TAG = { good: 'border-done-bg bg-done-bg text-done', warn: 'border-needs-bg bg-needs-bg text-needs', bad: 'border-fail-bg bg-fail-bg text-fail', plain: 'border-border bg-subtle text-muted-fg' };
const KIND = { ready: 'good', done: 'good', needs: 'warn', fail: 'bad' };
export function Tag({ word, tone, ...data }) {
  return <span {...data} className={`inline-block rounded-[5px] border px-1.5 text-xs leading-5 font-medium whitespace-nowrap ${TAG[KIND[tone] ?? 'plain']}`}>{word}</span>;
}

export function Search({ label, value, onChange, ...rest }) {
  return <input type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} {...rest} className={`${FIELD} w-42 placeholder:text-muted-fg`} />;
}
export const Results = ({ n }) => <span aria-live="polite" data-results="" className="text-xs whitespace-nowrap text-muted-fg tabular-nums">{n} result{n === 1 ? '' : 's'}</span>;
export function NoMatches({ clear }) {
  return <p data-no-matches="" className="m-0 flex items-center gap-2.5 text-[13px] text-muted-fg">No matches. <button type="button" className={BTN} onClick={clear}>Clear filters</button></p>;
}
// Whether `text` is in any of `parts`, whatever the case. Nothing typed matches everything.
export const matches = (text, parts) => {
  const want = text.trim().toLowerCase();
  return !want || parts.some((p) => String(p ?? '').toLowerCase().includes(want));
};
