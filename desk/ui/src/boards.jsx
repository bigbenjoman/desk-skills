// The pieces the approved workspace boards share: a pane's heading, its repo tabs, the search and filter
// over a table, the table itself, a state's tag and a link in the boards' own ink.
import { Component, createRef, useEffect, useRef } from 'react';
import { HeadLine, Hold } from './loading.jsx';
import { focusPlace, refocus } from './history.jsx';
import { useKept } from './kept.js';
import { plural } from './words.js';

// The room every board keeps at its sides, less in a narrow window.
export const GUTTER = 'px-6 max-[1199px]:px-4';
// `--focus` is the boards' accent: ink on light, yellow on dark.
const LINK = 'rounded-sm text-left font-medium text-focus hover:underline';

// A pane's title with its line of figures and its read's stamp (HeadLine).
export function BoardHead({ title, line, url, retry, ...data }) {
  return (
    <header className={`flex min-h-16 shrink-0 items-center gap-3 pt-2 ${GUTTER}`}>
      <h1 className="m-0 text-2xl font-bold tracking-tight">{title}</h1>
      <HeadLine line={line} url={url} retry={retry} {...data} />
    </header>
  );
}

export function TextLink({ className = '', onClick, ...props }) {
  return <button type="button" {...props} onClick={(e) => { e.stopPropagation(); onClick?.(e); }} className={`${LINK} ${className}`} />;
}

const TAG = { good: 'border-transparent bg-done-bg text-done', warn: 'border-transparent bg-needs-bg text-needs', fail: 'border-transparent bg-fail-bg text-fail', neutral: 'border-border bg-subtle text-muted-fg' };
// A state in words: its colour only repeats them.
export function Tag({ tone = 'neutral', children, ...rest }) {
  return <span {...rest} className={`inline-block rounded-md border px-1.5 py-px text-xs font-medium whitespace-nowrap ${TAG[tone]}`}>{children}</span>;
}

// The amber or cream block a board opens with: what stands out, then what it means.
export function Callout({ tone = 'warn', children, ...rest }) {
  return <div {...rest} className={`rounded-lg px-4 py-3.5 text-[13px] leading-5 ${tone === 'warn' ? 'bg-needs-bg text-needs' : 'bg-sidebar-accent text-foreground'}`}>{children}</div>;
}

// `rows` in the order the window already shows them (`was`, the ids drawn last), new ones after them. The
// server lists repos, and each repo's batches, by newest pass, then by what needs you, so a changed count
// would otherwise move the rows; each window starts from the server's own order.
const ownId = (r) => r.id;
export function keptOrder(rows, was, idOf = ownId) {
  const at = new Map(was.map((id, i) => [id, i]));
  const place = (r) => at.get(idOf(r)) ?? was.length;
  return [...rows].sort((a, b) => place(a) - place(b));
}
export function useKeptOrder(rows, idOf = ownId) {
  const was = useRef([]);
  const out = keptOrder(rows, was.current, idOf);
  useEffect(() => { was.current = out.map(idOf); });
  return out;
}

// The repos a pane has tabs for: the snapshot's, then any only its rows or its path name. None until the
// snapshot is in or known not to be coming (`sized`), since its repos go before the others.
export function useRepoNames(snapshot, rows = [], current = null, sized = snapshot != null) {
  const names = sized ? [...(snapshot?.repos ?? []).map((r) => r.name), ...rows.map((r) => r.repo), current] : [];
  return useKeptOrder([...new Set(names.filter(Boolean))], (name) => name);
}

// A row's repo, which opens its Queue where the snapshot has one.
export function RepoLink({ name, snapshot, routes, go }) {
  const id = routes?.repos ? (snapshot?.repos ?? []).find((r) => r.name === name)?.id : null;
  return id ? <TextLink className="max-w-full truncate" title={name} onClick={() => go?.(`/repos/${encodeURIComponent(id)}`)}>{name}</TextLink> : <span className="font-medium" title={name}>{name}</span>;
}

// Every row, then one repo's at a time. Each tab is a path, so the repo chosen lasts through a refresh, a
// step back and a reload.
export function RepoTabs({ label, all, base, repos, current, go }) {
  const tab = (name, text, to) => {
    const on = name === current;
    return (
      <button key={name ?? ''} type="button" data-place={`repo-${name ?? ''}`} aria-current={on ? 'page' : undefined} onClick={() => go?.(to)}
        className={`-mb-px shrink-0 border-b-2 py-2.5 text-[13px] font-medium whitespace-nowrap ${on ? 'border-primary text-focus' : 'border-transparent text-muted-fg hover:text-foreground'}`}>{text}</button>
    );
  };
  return (
    <nav aria-label={label} className="flex shrink-0 gap-6 overflow-x-auto border-b border-border">
      {tab(null, all, base)}
      {repos.map((name) => tab(name, name, `${base}/${encodeURIComponent(name)}`))}
    </nav>
  );
}

// Whether `text` is in a row's `words`, whatever the case. Nothing typed matches every row.
export const matches = (text, words) => { const t = text.trim().toLowerCase(); return !t || words.filter(Boolean).join(' ').toLowerCase().includes(t); };

// The words and the group a table is narrowed to, kept with the visit under `key`.
export function useFilter(key) {
  const [f, setF] = useKept(key, { text: '', group: '' });
  return { ...f, on: !!(f.text.trim() || f.group), set: (more) => setF((was) => ({ ...was, ...more })), clear: () => setF({ text: '', group: '' }),
    keeps: (words, group) => matches(f.text, words) && (!f.group || f.group === group) };
}

export const FIELD = 'h-8 rounded-md border border-border bg-background text-[13px]';
export function Search({ label, value, onChange }) {
  return <input type="search" aria-label={label} placeholder={label} data-place="search" value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} w-42 px-2.5`} />;
}
// How many rows are left, or nothing where `n` is null: the rows are not read yet. Its words end at the right
// of room held for them, and a new count is drawn afresh there, so none is seen to move.
export const Results = ({ n }) => <span role="status" data-results="" className="ml-auto min-w-[12ch] text-right text-xs whitespace-nowrap text-muted-fg tabular-nums"><span key={n}>{n == null ? '' : plural(n, 'result')}</span></span>;

// `groups` are the ones the rows are in now; the one chosen stays listed when its last row has gone.
export function Filters({ noun, by, filter, groups, n }) {
  const listed = [...new Set([...groups, filter.group].filter(Boolean))].sort();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Search label={`Search ${noun}`} value={filter.text} onChange={(text) => filter.set({ text })} />
      <select aria-label={`Filter ${noun} by ${by}`} data-place="filter" value={filter.group} onChange={(e) => filter.set({ group: e.target.value })} className={`${FIELD} max-w-48 pr-7 pl-2.5 font-medium`}>
        <option value="">All</option>
        {listed.map((g) => <option key={g} value={g}>{g}</option>)}
      </select>
      <Results n={n} />
    </div>
  );
}

export const NoMatches = ({ clear }) => <p data-no-matches="" className="m-0 text-[13px] text-muted-fg">No matches. <TextLink onClick={clear}>Clear filters</TextLink></p>;

// Its content drawn afresh together whenever `by` changes, so no row is seen to move, with focus, the caret in
// a text field and each table's sideways scroll put back where they were. A table is known by its data-sideways.
export class Afresh extends Component {
  box = createRef();
  tables() { return [...this.box.current.querySelectorAll('[data-sideways]')]; }
  getSnapshotBeforeUpdate(was) {
    if (was.by === this.props.by) return null;
    const { selectionStart, selectionEnd } = document.activeElement ?? {};
    return { place: focusPlace(this.box.current), caret: selectionStart == null ? null : [selectionStart, selectionEnd], left: new Map(this.tables().map((el) => [el.dataset.sideways, el.scrollLeft])) };
  }
  componentDidUpdate(_props, _state, kept) {
    if (!kept) return;
    for (const el of this.tables()) el.scrollLeft = kept.left.get(el.dataset.sideways) ?? 0;
    if (!kept.place) return;
    refocus(this.box.current, kept.place);
    if (kept.caret) document.activeElement.setSelectionRange?.(...kept.caret);
  }
  render() {
    const { by, children, className = '', ...rest } = this.props;
    // The outer element outlives each drawing, so it has no box of its own to move.
    return <div ref={this.box} className="contents"><div key={by} className={`shrink-0 ${className}`} {...rest}>{children}</div></div>;
  }
}

// A table whose columns are a fixed share of its width, so no value that arrives, grows or goes moves
// another column. `cols`: { name, w, narrow, hidden }, `narrow` the share in a window 1050 px or less.
// The rest is given to the box it scrolls in.
export function BoardTable({ label, cols, children, className = '', ...rest }) {
  return (
    <div data-sideways="" {...rest} className={`shrink-0 overflow-x-auto rounded-lg border border-border bg-card ${className}`}>
      <table aria-label={label} className="w-full min-w-[720px] table-fixed border-collapse text-[13px]">
        <colgroup>{cols.map(({ name, w, narrow = w }) => <col key={name} style={{ '--w': `${w}%`, '--narrow': `${narrow}%` }} className="w-(--w) max-[1050px]:w-(--narrow)" />)}</colgroup>
        <thead className="sticky top-0">
          <tr className="bg-subtle text-left text-xs text-muted-fg">
            {cols.map(({ name, hidden }) => <th key={name} scope="col" className="px-2.5 py-2.5 font-medium max-[1050px]:px-[7px]">{hidden ? <span className="sr-only">{name}</span> : name}</th>)}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}
export const CELL = 'px-2.5 py-3 align-middle max-[1050px]:px-[7px]';
export const ROW = 'border-t border-border';

// Repos, the Queue and the ticket page: the page's padding, its title and its outline button.
export const PAGE = `flex min-h-full flex-col pt-4 pb-6 min-[1200px]:pt-5 ${GUTTER}`;
export const TITLE = 'm-0 text-2xl leading-[34px] font-semibold tracking-tight';
export const BTN = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-[13px] font-medium hover:bg-muted';

// Their table, for rows as wide as their words: its cells draw the rules, since a collapsed table takes no
// rounded corner, and nothing clips it, so a header can stick and a card can open past its edge.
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
