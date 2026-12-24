// The pieces the approved workspace boards share: a pane's heading, its repo tabs, the search and filter
// over a table, the table itself, a state's tag and a link in the boards' own ink.
import { Component, createRef } from 'react';
import { HeadLine } from './loading.jsx';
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

// The repos a pane has tabs for: the snapshot's, then any only its rows or its path name.
export const repoNames = (snapshot, rows = [], current = null) =>
  [...new Set([...(snapshot?.repos ?? []).map((r) => r.name), ...rows.map((r) => r.repo), current].filter(Boolean))];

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

// The words and the group a table is narrowed to, kept with the visit under `key`.
export function useFilter(key) {
  const [f, setF] = useKept(key, { text: '', group: '' });
  const has = (words) => { const t = f.text.trim().toLowerCase(); return !t || words.filter(Boolean).join(' ').toLowerCase().includes(t); };
  return { ...f, on: !!(f.text.trim() || f.group), set: (more) => setF((was) => ({ ...was, ...more })), clear: () => setF({ text: '', group: '' }),
    keeps: (words, group) => has(words) && (!f.group || f.group === group) };
}

// `groups` are the ones the rows are in now; the one chosen stays listed when its last row has gone.
export function Filters({ noun, by, filter, groups, n }) {
  const listed = [...new Set([...groups, filter.group].filter(Boolean))].sort();
  const field = 'h-8 rounded-md border border-border bg-background text-[13px]';
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <input type="search" aria-label={`Search ${noun}`} placeholder={`Search ${noun}`} data-place="search" value={filter.text} onChange={(e) => filter.set({ text: e.target.value })} className={`${field} w-42 px-2.5`} />
      <select aria-label={`Filter ${noun} by ${by}`} data-place="filter" value={filter.group} onChange={(e) => filter.set({ group: e.target.value })} className={`${field} max-w-48 pr-7 pl-2.5 font-medium`}>
        <option value="">All</option>
        {listed.map((g) => <option key={g} value={g}>{g}</option>)}
      </select>
      <span role="status" data-results="" className="ml-auto text-xs text-muted-fg tabular-nums">{n == null ? '' : plural(n, 'result')}</span>
    </div>
  );
}

export const NoMatches = ({ clear }) => <p data-no-matches="" className="m-0 text-[13px] text-muted-fg">No matches. <TextLink onClick={clear}>Clear filters</TextLink></p>;

// Its content drawn afresh together whenever `by` changes, so no row is seen to move, with focus and the
// table's sideways scroll put back where they were.
export class Afresh extends Component {
  box = createRef();
  sideways() { return this.box.current.querySelector('[data-sideways]'); }
  getSnapshotBeforeUpdate(was) {
    return was.by === this.props.by ? null : { place: focusPlace(this.box.current), left: this.sideways()?.scrollLeft };
  }
  componentDidUpdate(_props, _state, kept) {
    if (!kept) return;
    if (kept.left && this.sideways()) this.sideways().scrollLeft = kept.left;
    if (kept.place) refocus(this.box.current, kept.place);
  }
  render() {
    const { by, children, ...rest } = this.props;
    return <div ref={this.box} className="shrink-0"><div key={by} {...rest}>{children}</div></div>;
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
